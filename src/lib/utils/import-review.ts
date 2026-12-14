import type { ExtractedRow, ImportRow } from "@/lib/schemas/import";
import { importRowSchema } from "@/lib/schemas/import";
import { IGNORED_IMPORT_FEE, type FeeTier } from "@/lib/constants";
import { differenceInDays, parseISO } from "date-fns";
import {
  correctionExpiry,
  formatDate,
  isImportCorrection,
  nextMonthSameDay,
  renewalExpiry,
} from "@/lib/utils/date";
import { findNameMatches } from "@/lib/utils/name-match";

export interface MemberRef {
  id: number;
  full_name: string;
  fee_amount: number;
  paid_at: string;
  expires_at: string;
}

/** create: new member · renew: new payment · correct: fixes the last payment's date. */
export type ReviewAction = "create" | "renew" | "correct";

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
  /** This payment is already recorded for the member (photo imported twice). */
  alreadyApplied: boolean;
  /** 10 € pass line: shown, never imported. */
  pass: boolean;
}

/** Notes are photographed weekly; older dates are likely misread. */
const OLD_DATE_DAYS = 45;

function asFee(value: number | null | undefined): FeeTier | null {
  return value === 30 || value === 35 ? value : null;
}

/** Expiry the row would get for its action. */
export function suggestedExpiry(
  action: ReviewAction,
  paidAt: string,
  member: MemberRef | undefined
): string {
  if (!paidAt) return "";
  if (action !== "create" && member) {
    if (member.paid_at === paidAt) return member.expires_at;
    // Renewals keep prepaid days, like bulk-renew.
    return action === "correct"
      ? correctionExpiry(member, paidAt)
      : renewalExpiry(member.expires_at, paidAt);
  }
  return nextMonthSameDay(paidAt);
}

/** Fills in what the review form can infer: matching member, fee and expiry. */
export function buildReviewRows(extracted: ExtractedRow[], members: readonly MemberRef[]): ReviewRow[] {
  return extracted.map((row, key) => {
    const matches = findNameMatches(row.full_name, members);
    const exact = matches.filter((m) => m.kind === "exact");
    // Only the name exactly as registered means renewal; a similar one is a
    // new member, flagged so a misspelling does not slip through.
    const chosen = exact.length === 1 ? exact[0] : undefined;
    const member = chosen?.member;
    const paidAt = row.paid_at ?? "";
    // A payment within days of the last one is that payment recorded twice.
    const action: ReviewAction =
      exact.length === 0
        ? "create"
        : member && paidAt && isImportCorrection(member.paid_at, paidAt)
          ? "correct"
          : "renew";
    const alreadyApplied = Boolean(member && paidAt && member.paid_at === paidAt);
    const pass = row.fee_amount === IGNORED_IMPORT_FEE;

    return {
      key,
      include: !alreadyApplied && !pass,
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
      alreadyApplied,
      pass,
    };
  });
}

/** Things the reviewer should double-check; none of them blocks saving. */
export function rowWarnings(
  row: ReviewRow,
  membersById: ReadonlyMap<number, MemberRef>,
  today: string
): string[] {
  const warnings: string[] = [];
  if (row.uncertain) warnings.push("Lectura dudosa");

  if (row.action === "create" && row.candidateIds.length > 0) {
    const names = row.candidateIds.map((id) => membersById.get(id)?.full_name).filter(Boolean);
    warnings.push(`Parecido a: ${names.join(", ")}`);
  }

  const member = row.action !== "create" && row.member_id !== null ? membersById.get(row.member_id) : undefined;
  if (member && row.fee_amount !== null && member.fee_amount !== row.fee_amount) {
    warnings.push(`Cuota cambia ${member.fee_amount} → ${row.fee_amount} €`);
  }
  if (member && row.action === "correct") {
    warnings.push(`Corrige el pago del ${formatDate(member.paid_at)}`);
  } else if (member && row.paid_at && isImportCorrection(member.paid_at, row.paid_at)) {
    warnings.push(`Segundo pago desde el ${formatDate(member.paid_at)}`);
  }

  if (row.paid_at) {
    const age = differenceInDays(parseISO(today), parseISO(row.paid_at));
    if (age < 0) warnings.push("Fecha futura");
    else if (age > OLD_DATE_DAYS) warnings.push("Fecha antigua");
  }
  return warnings;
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
        correction: row.action === "correct",
        fee_amount: row.fee_amount,
        paid_at: row.paid_at,
        expires_at: row.expires_at,
      };
}

/** Error to show for a row, or null when it can be imported. */
export function rowError(row: ReviewRow, rows: readonly ReviewRow[]): string | null {
  if (row.action !== "create") {
    if (row.member_id === null) return "Elige el socio";
    const dup = rows.some(
      (r) => r !== row && r.include && r.action !== "create" && r.member_id === row.member_id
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
