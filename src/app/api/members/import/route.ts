import { requireAuth } from "@/lib/require-auth";
import { getSupabaseClient, type Member } from "@/lib/supabase";
import { importRequestSchema, type ImportConflict, type ImportRow } from "@/lib/schemas/import";
import { normalizeName } from "@/lib/utils/name-match";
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
  const newNames = creates.map((r) => normalizeName(r.row.full_name));
  if (new Set(newNames).size !== newNames.length) {
    return NextResponse.json({ error: "Un alta aparece más de una vez" }, { status: 400 });
  }

  const supabase = getSupabaseClient();
  const created: Member[] = [];
  const updated: Member[] = [];
  // member id -> paid_at of the payment row a correction amends
  const corrections = new Map<number, string>();
  const skipped: number[] = [];
  const failed: number[] = [];
  const conflicts: ImportConflict[] = [];

  // New members. The reviewer checked names against a list that may be stale,
  // so refuse any name that already exists; then one insert for the rest.
  if (creates.length > 0) {
    const { data: existing, error: listErr } = await supabase.from("members").select("*");
    if (listErr || !existing) {
      failed.push(...creates.map((c) => c.index));
    } else {
      const byName = new Map((existing as Member[]).map((m) => [normalizeName(m.full_name), m]));
      const toInsert: typeof creates = [];
      creates.forEach((c, i) => {
        const match = byName.get(newNames[i]);
        if (match) conflicts.push({ index: c.index, reason: "exists", member: match });
        else toInsert.push(c);
      });
      if (toInsert.length > 0) {
        const { data, error } = await supabase
          .from("members")
          .insert(
            toInsert.map(({ row }) => ({
              full_name: row.full_name,
              fee_amount: row.fee_amount,
              paid_at: row.paid_at,
              expires_at: row.expires_at,
              notes: row.notes || null,
            }))
          )
          .select();
        if (error || !data) failed.push(...toInsert.map((c) => c.index));
        else created.push(...(data as Member[]));
      }
    }
  }

  if (renews.length > 0) {
    const { data: current, error: fetchErr } = await supabase.from("members").select("*").in("id", renewIds);

    if (fetchErr) {
      failed.push(...renews.map((r) => r.index));
    } else {
      const byId = new Map(((current ?? []) as Member[]).map((m) => [Number(m.id), m]));
      const pending: typeof renews = [];
      for (const r of renews) {
        const member = byId.get(r.row.member_id);
        if (!member) failed.push(r.index);
        // Already applied (e.g. the same photo imported twice): no second payment.
        else if (member.paid_at === r.row.paid_at && member.expires_at === r.row.expires_at) skipped.push(r.index);
        // Changed since the reviewer checked it: the expiry or the correction may be wrong now.
        else if (member.paid_at !== r.row.seen.paid_at || member.expires_at !== r.row.seen.expires_at)
          conflicts.push({ index: r.index, reason: "changed", member });
        else pending.push(r);
      }

      // Conditional on the state checked above, so a change in between is not overwritten.
      const results = await Promise.all(
        pending.map(({ row }) => {
          const update = supabase
            .from("members")
            .update({ fee_amount: row.fee_amount, paid_at: row.paid_at, expires_at: row.expires_at })
            .eq("id", row.member_id)
            .eq("paid_at", row.seen.paid_at);
          // SQL "= NULL" matches nothing: a bono needs IS NULL.
          const unchanged =
            row.seen.expires_at === null
              ? update.is("expires_at", null)
              : update.eq("expires_at", row.seen.expires_at);
          return unchanged.select().maybeSingle();
        })
      );
      results.forEach((res, i) => {
        const { row, index } = pending[i];
        if (res.error) failed.push(index);
        else if (!res.data) conflicts.push({ index, reason: "changed", member: byId.get(row.member_id)! });
        else {
          updated.push(res.data as Member);
          if (row.correction) corrections.set(row.member_id, row.seen.paid_at);
        }
      });
    }
  }

  // Payment history (best-effort, as in the other routes that set paid_at).
  // A correction amends the payment it fixes, as PUT /api/members/[id] does.
  const toPayment = (m: Member) => ({
    member_id: m.id,
    fee_amount: m.fee_amount,
    paid_at: m.paid_at,
    expires_at: m.expires_at,
  });
  const paid = [...created, ...updated];
  const newPayments: Member[] = [];
  for (const m of paid) {
    const previousPaidAt = corrections.get(m.id);
    if (previousPaidAt === undefined) {
      newPayments.push(m);
      continue;
    }
    const { data: amended } = await supabase
      .from("payments")
      .select("id")
      .eq("member_id", m.id)
      .eq("paid_at", previousPaidAt)
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (amended) await supabase.from("payments").update(toPayment(m)).eq("id", amended.id);
    else newPayments.push(m);
  }
  if (newPayments.length > 0) {
    await supabase.from("payments").insert(newPayments.map(toPayment));
  }

  if (failed.length > 0 && paid.length === 0 && skipped.length === 0 && conflicts.length === 0) {
    return NextResponse.json({ error: "No se pudo importar ningún socio", failed }, { status: 500 });
  }

  failed.sort((a, b) => a - b);
  conflicts.sort((a, b) => a.index - b.index);
  return NextResponse.json(
    { created, updated, skipped, failed, conflicts },
    { status: failed.length > 0 || conflicts.length > 0 ? 207 : 200 }
  );
}
