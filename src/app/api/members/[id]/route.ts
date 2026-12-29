import { requireAuth } from "@/lib/require-auth";
import { getSupabaseClient } from "@/lib/supabase";
import { memberUpdateSchema } from "@/lib/schemas/member";
import { affectsPaymentHistory, formatDate, isPaymentDateCorrection } from "@/lib/utils/date";
import { convertFee, feeError, hasFeeRunning, isBono } from "@/lib/utils/fees";
import { NextResponse } from "next/server";

const MEMBER_ID_RE = /^\d+$/;

function validateId(id: string) {
  if (!MEMBER_ID_RE.test(id))
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  return null;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const idError = validateId(id);
  if (idError) return idError;

  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("members")
    .select("id, full_name, fee_amount, paid_at, expires_at, notes, created_at, updated_at")
    .eq("id", id)
    .single();

  if (error) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(data);
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const idError = validateId(id);
  if (idError) return idError;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = memberUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  // Only pass fields that were actually provided — avoids no-op updates.
  const updateData: Record<string, unknown> = Object.fromEntries(
    Object.entries(parsed.data).filter(([, v]) => v !== undefined)
  );

  if (Object.keys(updateData).length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const supabase = getSupabaseClient();

  // Amount and dates depend on each other, so a partial update is checked
  // against the stored values. The edit form always sends paid_at: only a changed
  // date, a switch to or from bono, or a same-day renewal affects the history.
  let previous: { paid_at: string; expires_at: string | null } | null = null;
  const { fee_amount: nextFee, paid_at: nextPaidAt, expires_at: nextExpiresAt } = parsed.data;
  if (nextFee !== undefined || nextPaidAt !== undefined || nextExpiresAt !== undefined) {
    const { data: current, error: fetchError } = await supabase
      .from("members")
      .select("fee_amount, paid_at, expires_at")
      .eq("id", id)
      .single();
    if (fetchError || !current) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const paid_at = nextPaidAt ?? current.paid_at;
    // A renewal sent without amount keeps the member's tier, at the fee of its date.
    const fee_amount = nextFee ?? convertFee(current.fee_amount, current.paid_at, paid_at);
    const bono = isBono(fee_amount);
    const expires_at = bono ? null : nextExpiresAt === undefined ? current.expires_at : nextExpiresAt;

    const invalid = feeError(fee_amount, paid_at);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
    if (!bono && expires_at === null) {
      return NextResponse.json({ error: "La fecha de vencimiento es obligatoria" }, { status: 400 });
    }
    if (bono && hasFeeRunning(current.expires_at, paid_at)) {
      return NextResponse.json(
        { error: `Tiene la cuota en vigor hasta el ${formatDate(current.expires_at)}: no puede pasar a bono` },
        { status: 409 }
      );
    }

    const next = { paid_at, expires_at };
    if (affectsPaymentHistory(current, next)) previous = current;
    Object.assign(updateData, { fee_amount, expires_at });
  }

  const { data, error } = await supabase
    .from("members")
    .update(updateData)
    .eq("id", id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: "Failed to update member" }, { status: 500 });

  if (previous) {
    const payment = {
      member_id: Number(id),
      fee_amount: data.fee_amount,
      paid_at: data.paid_at,
      expires_at: data.expires_at,
    };

    // A date correction amends the payment it fixes; a renewal adds a new one.
    const { data: corrected } = isPaymentDateCorrection(previous, data)
      ? await supabase
          .from("payments")
          .select("id")
          .eq("member_id", payment.member_id)
          .eq("paid_at", previous.paid_at)
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null };

    if (corrected) {
      await supabase.from("payments").update(payment).eq("id", corrected.id);
    } else {
      await supabase.from("payments").insert(payment);
    }
  }

  return NextResponse.json(data);
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const idError = validateId(id);
  if (idError) return idError;

  const supabase = getSupabaseClient();
  const { error } = await supabase
    .from("members")
    .delete()
    .eq("id", id);

  if (error) return NextResponse.json({ error: "Failed to delete member" }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}

