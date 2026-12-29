import { requireAuth } from "@/lib/require-auth";
import { getSupabaseClient } from "@/lib/supabase";
import { NextResponse } from "next/server";
import { z } from "zod";
import { renewalExpiry, todayISO } from "@/lib/utils/date";
import { convertFee, isBono } from "@/lib/utils/fees";

const bulkRenewSchema = z.object({
  ids: z
    .array(z.string().regex(/^\d+$/, "Invalid id"))
    .min(1, "At least one id required")
    .max(200, "Too many ids"),
});

export async function POST(req: Request) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = bulkRenewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { ids } = parsed.data;
  const today = todayISO();
  const supabase = getSupabaseClient();

  // Current expires_at preserves prepaid time; fee and paid_at give the tier
  const { data: members, error: fetchErr } = await supabase
    .from("members")
    .select("id, fee_amount, paid_at, expires_at")
    .in("id", ids);

  if (fetchErr) return NextResponse.json({ error: "Failed to fetch members" }, { status: 500 });

  const targets = members ?? [];

  const updates = await Promise.all(
    targets.map((member) => {
      const fee_amount = convertFee(member.fee_amount, member.paid_at, today);
      // Renewing a bono records another one: still no expiry.
      const newExpiry = isBono(fee_amount) ? null : renewalExpiry(member.expires_at, today);
      return supabase
        .from("members")
        .update({ fee_amount, paid_at: today, expires_at: newExpiry })
        .eq("id", member.id)
        .select()
        .single();
    })
  );

  const renewed = updates.flatMap((u) => (u.error || !u.data ? [] : [u.data]));
  const failedIds = targets
    .filter((_, i) => updates[i].error || !updates[i].data)
    .map((m) => String(m.id));

  if (targets.length > 0 && renewed.length === 0) {
    return NextResponse.json({ error: "Failed to renew members" }, { status: 500 });
  }

  // Register payments in history (best-effort)
  if (renewed.length > 0) {
    await supabase.from("payments").insert(
      renewed.map((m) => ({
        member_id: m.id,
        fee_amount: m.fee_amount,
        paid_at: m.paid_at,
        expires_at: m.expires_at,
      }))
    );
  }

  // Partial success is reported per member: those renewed must not be retried,
  // or their expiry would be extended twice.
  return NextResponse.json(
    { updated: renewed, failedIds },
    { status: failedIds.length > 0 ? 207 : 200 }
  );
}
