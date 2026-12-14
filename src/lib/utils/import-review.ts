import type { ExtractedRow, ImportRow } from "@/lib/schemas/import";
import { importRowSchema } from "@/lib/schemas/import";
import type { FeeTier } from "@/lib/constants";
import { nextMonthSameDay, renewalExpiry } from "@/lib/utils/date";
import { findNameMatches, type MatchKind } from "@/lib/utils/name-match";

export interface MemberRef {
  id: number;
  full_name: string;
  fee_amount: number;
  paid_at: string;
  expires_at: string;
}

export type ReviewAction = "create" | "renew";

export interface ReviewRow {
  key: number;
  include: boolean;
  action: ReviewAction;
  member_id: number | null;
  full_name: string;
  fee_amount: FeeTier | null;
  paid_at: string;
  expires_at: string;
  notes: string;
  raw_text: string;
  /** The model was unsure of something in this line. */
  uncertain: boolean;
  /** Members the name may refer to, best first. */
  candidateIds: number[];
  matchKind: MatchKind | null;
  /** This payment is already recorded for the member (photo imported twice). */
  alreadyApplied: boolean;
}

function asFee(value: number | null | undefined): FeeTier | null {
  return value === 30 || value === 35 ? value : null;
}

/** Expiry the row would get: as a new member, or extending a renewal like bulk-renew. */
export function suggestedExpiry(
  action: ReviewAction,
  paidAt: string,
  member: MemberRef | undefined
): string {
  if (!paidAt) return "";
  if (action === "renew" && member) {
    if (member.paid_at === paidAt) return member.expires_at;
    return renewalExpiry(member.expires_at, paidAt);
  }
  return nextMonthSameDay(paidAt);
}

/** Fills in what the review form can infer: matching member, fee and expiry. */
export function buildReviewRows(extracted: ExtractedRow[], members: readonly MemberRef[]): ReviewRow[] {
  return extracted.map((row, key) => {
    const matches = findNameMatches(row.full_name, members);
    const exact = matches.filter((m) => m.kind === "exact");
    // Only a single unambiguous candidate is preselected.
    const chosen = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined;
    const action: ReviewAction = matches.length > 0 ? "renew" : "create";
    const member = chosen?.member;
    const paidAt = row.paid_at ?? "";
    const alreadyApplied = Boolean(member && paidAt && member.paid_at === paidAt);

    return {
      key,
      include: !alreadyApplied,
      action,
      member_id: member?.id ?? null,
      full_name: row.full_name,
      fee_amount: asFee(row.fee_amount) ?? asFee(member?.fee_amount),
      paid_at: paidAt,
      expires_at: suggestedExpiry(action, paidAt, member),
      notes: row.notes ?? "",
      raw_text: row.raw_text,
      uncertain: row.uncertain,
      candidateIds: matches.map((m) => m.member.id),
      matchKind: chosen?.kind ?? null,
      alreadyApplied,
    };
  });
}

export function toImportRow(row: ReviewRow): unknown {
  return row.action === "create"
    ? {
        action: "create",
        full_name: row.full_name.trim(),
        fee_amount: row.fee_amount,
        paid_at: row.paid_at,
        expires_at: row.expires_at,
        notes: row.notes.trim(),
      }
    : {
        action: "renew",
        member_id: row.member_id,
        fee_amount: row.fee_amount,
        paid_at: row.paid_at,
        expires_at: row.expires_at,
      };
}

/** Error to show for a row, or null when it can be imported. */
export function rowError(row: ReviewRow, rows: readonly ReviewRow[]): string | null {
  if (row.action === "renew") {
    if (row.member_id === null) return "Elige el socio";
    const dup = rows.some(
      (r) => r !== row && r.include && r.action === "renew" && r.member_id === row.member_id
    );
    if (dup) return "Socio repetido";
  }
  const result = importRowSchema.safeParse(toImportRow(row));
  if (result.success) return null;
  const issue = result.error.issues[0];
  const field = String(issue.path[0] ?? "");
  if (field === "fee_amount") return "Falta la cuota";
  if (field === "paid_at") return "Falta la fecha de pago";
  if (field === "full_name") return "Falta el nombre";
  return issue.message;
}

export function toImportPayload(rows: readonly ReviewRow[]): ImportRow[] {
  return rows.filter((r) => r.include).map((r) => importRowSchema.parse(toImportRow(r)));
}
