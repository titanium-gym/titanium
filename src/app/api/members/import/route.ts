import { requireAuth } from "@/lib/require-auth";
import { getSupabaseClient, type Member } from "@/lib/supabase";
import { importRequestSchema, type ImportRow } from "@/lib/schemas/import";
import { NextResponse } from "next/server";

type CreateRow = Extract<ImportRow, { action: "create" }>;
type RenewRow = Extract<ImportRow, { action: "renew" }>;

/**
 * Applies rows reviewed from a photo import in one request: new members are
 * created, existing ones renewed, and each gets its payment row, as in
 * POST /api/members and PUT /api/members/[id].
 */
export async function POST(req: Request) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = importRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const indexed = parsed.data.rows.map((row, index) => ({ row, index }));
  const creates = indexed.filter((r): r is { row: CreateRow; index: number } => r.row.action === "create");
  const renews = indexed.filter((r): r is { row: RenewRow; index: number } => r.row.action === "renew");

  const renewIds = renews.map((r) => r.row.member_id);
  if (new Set(renewIds).size !== renewIds.length) {
    return NextResponse.json({ error: "Un socio aparece más de una vez" }, { status: 400 });
  }

  const supabase = getSupabaseClient();
  const created: Member[] = [];
  const updated: Member[] = [];
  const skipped: number[] = [];
  const failed: number[] = [];

  // New members: one insert, so a failure leaves no half-created batch.
  if (creates.length > 0) {
    const { data, error } = await supabase
      .from("members")
      .insert(
        creates.map(({ row }) => ({
          full_name: row.full_name,
          fee_amount: row.fee_amount,
          paid_at: row.paid_at,
          expires_at: row.expires_at,
          notes: row.notes || null,
        }))
      )
      .select();
    if (error || !data) failed.push(...creates.map((c) => c.index));
    else created.push(...(data as Member[]));
  }

  if (renews.length > 0) {
    const { data: current, error: fetchErr } = await supabase
      .from("members")
      .select("id, paid_at, expires_at")
      .in("id", renewIds);

    if (fetchErr) {
      failed.push(...renews.map((r) => r.index));
    } else {
      const byId = new Map((current ?? []).map((m) => [Number(m.id), m]));
      const pending: typeof renews = [];
      for (const r of renews) {
        const member = byId.get(r.row.member_id);
        if (!member) failed.push(r.index);
        // Already applied (e.g. the same photo imported twice): no second payment.
        else if (member.paid_at === r.row.paid_at && member.expires_at === r.row.expires_at)
          skipped.push(r.index);
        else pending.push(r);
      }

      const results = await Promise.all(
        pending.map(({ row }) =>
          supabase
            .from("members")
            .update({ fee_amount: row.fee_amount, paid_at: row.paid_at, expires_at: row.expires_at })
            .eq("id", row.member_id)
            .select()
            .single()
        )
      );
      results.forEach((res, i) => {
        if (res.error || !res.data) failed.push(pending[i].index);
        else updated.push(res.data as Member);
      });
    }
  }

  // Payment history (best-effort, as in the other routes that set paid_at).
  const paid = [...created, ...updated];
  if (paid.length > 0) {
    await supabase.from("payments").insert(
      paid.map((m) => ({
        member_id: m.id,
        fee_amount: m.fee_amount,
        paid_at: m.paid_at,
        expires_at: m.expires_at,
      }))
    );
  }

  if (failed.length > 0 && paid.length === 0 && skipped.length === 0) {
    return NextResponse.json({ error: "No se pudo importar ningún socio", failed }, { status: 500 });
  }

  failed.sort((a, b) => a - b);
  return NextResponse.json(
    { created, updated, skipped, failed },
    { status: failed.length > 0 ? 207 : 200 }
  );
}
