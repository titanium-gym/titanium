import type { ExtractedRow, ImportRow } from "@/lib/schemas/import";
import { importRowSchema } from "@/lib/schemas/import";
import { FEE_AMOUNTS, IGNORED_IMPORT_FEE, type FeeAmount } from "@/lib/constants";
import { differenceInDays, parseISO } from "date-fns";
import {
  correctionExpiry,
  formatDate,
  isImportCorrection,
  nextMonthSameDay,
  renewalExpiry,
} from "@/lib/utils/date";
import { convertFee, feeError, hasFeeRunning, isBono } from "@/lib/utils/fees";
import { findNameMatches, normalizeName } from "@/lib/utils/name-match";

export interface MemberRef {
  id: number;
  full_name: string;
  fee_amount: number;
  paid_at: string;
  expires_at: string | null;
}

/** Amounts the reviewer can pick: every fee and the bono, plus the old 10 € pass, which is never imported. */
export const REVIEW_AMOUNTS = [...FEE_AMOUNTS, IGNORED_IMPORT_FEE] as const;
export type ReviewAmount = (typeof REVIEW_AMOUNTS)[number];

/** One line of the photo as the reviewer edits it: only what the notes contain. */
export interface ReviewRow {
  key: number;
  include: boolean;
  full_name: string;
  paid_at: string;
  amount: ReviewAmount | null;
  raw_text: string;
  /** What the reader noted about the line (ditto marks, corrections…), in Spanish. */
  note: string | null;
  /** The model was unsure of something in this line. */
  uncertain: boolean;
  /** Picked by the reviewer when several members share the exact name. */
  member_id: number | null;
  /** The reviewer says a payment close to the last one is a second payment, not a correction. */
  newPayment: boolean;
}

export type Outcome =
  | "create" // new member
  | "renew" // new payment for an existing member
  | "correct" // fixes the date of the member's last payment
  | "pass" // 10 € pass: not imported
  | "applied" // payment already recorded: nothing to do
  | "error"; // cannot be imported until fixed

export interface Evaluation {
  outcome: Outcome;
  member: MemberRef | null;
  /** Members sharing the exact name, when the reviewer has to pick one. */
  homonyms: MemberRef[];
  /** The date is close enough to the last payment that it may be a correction. */
  canBeNewPayment: boolean;
  /** Empty when there is none: errors, ignored lines and bonos. */
  expires_at: string;
  errors: string[];
  warnings: string[];
}

/** Notes are photographed weekly; older dates are likely misread. */
const OLD_DATE_DAYS = 45;
/** Similar names listed in the warning; more would not fit on a phone line. */
const SIMILAR_SHOWN = 3;

function asAmount(value: number | null | undefined): ReviewAmount | null {
  return (REVIEW_AMOUNTS as readonly number[]).includes(value ?? NaN) ? (value as ReviewAmount) : null;
}

function isFee(amount: ReviewAmount | null): amount is FeeAmount {
  return amount !== null && (FEE_AMOUNTS as readonly number[]).includes(amount);
}

export function toReviewRows(extracted: ExtractedRow[]): ReviewRow[] {
  return extracted.map((row, key) => ({
    key,
    include: true,
    full_name: row.full_name,
    paid_at: row.paid_at ?? "",
    amount: asAmount(row.fee_amount),
    raw_text: row.raw_text,
    note: row.notes,
    uncertain: row.uncertain,
    member_id: null,
    newPayment: false,
  }));
}

function dateWarnings(paidAt: string, today: string): string[] {
  const age = differenceInDays(parseISO(today), parseISO(paidAt));
  if (age < 0) return ["Fecha futura"];
  if (age > OLD_DATE_DAYS) return ["Fecha antigua"];
  return [];
}

/**
 * What saving a row would do, from the name, date and amount alone: an exact
 * name match renews that member, anything else is a new member.
 */
export function evaluateRow(
  row: ReviewRow,
  members: readonly MemberRef[],
  today: string
): Evaluation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (row.uncertain) warnings.push("Lectura dudosa: compara con la foto");

  const name = row.full_name.trim();
  const matches = name ? findNameMatches(name, members) : [];
  const exact = matches.filter((m) => m.kind === "exact").map((m) => m.member);
  const homonyms = exact.length > 1 ? exact : [];
  const member =
    exact.length === 1 ? exact[0] : (homonyms.find((m) => m.id === row.member_id) ?? null);

  const base = { member, homonyms, canBeNewPayment: false, expires_at: "", errors, warnings };

  if (row.amount === IGNORED_IMPORT_FEE) return { ...base, outcome: "pass" };

  if (!name) errors.push("Falta el nombre");
  if (!row.paid_at) errors.push("Falta la fecha");
  if (!isFee(row.amount)) errors.push("Falta el importe");
  else if (row.paid_at) {
    const invalid = feeError(row.amount, row.paid_at);
    if (invalid) errors.push(invalid);
  }
  if (homonyms.length > 0 && !member) errors.push("Hay varios socios con este nombre: elige uno");
  if (row.paid_at) warnings.push(...dateWarnings(row.paid_at, today));
  if (errors.length > 0 || !isFee(row.amount)) return { ...base, outcome: "error" };
  const bono = isBono(row.amount);

  if (!member) {
    const similar = matches.filter((m) => m.kind === "partial").map((m) => m.member.full_name);
    if (similar.length > 0) {
      const shown = similar.slice(0, SIMILAR_SHOWN).join(", ");
      const more = similar.length - SIMILAR_SHOWN;
      warnings.push(`Parecido a: ${shown}${more > 0 ? ` y ${more} más` : ""}`);
    }
    return { ...base, outcome: "create", expires_at: bono ? "" : nextMonthSameDay(row.paid_at) };
  }

  if (member.paid_at === row.paid_at) {
    if (member.fee_amount !== row.amount) warnings.push(`Ya registrado con importe de ${member.fee_amount} €`);
    return { ...base, outcome: "applied", expires_at: member.expires_at ?? "" };
  }

  if (bono && member.expires_at && hasFeeRunning(member.expires_at, row.paid_at)) {
    errors.push(`Tiene la cuota en vigor hasta el ${formatDate(member.expires_at)}: no puede pasar a bono`);
    return { ...base, outcome: "error" };
  }

  // Only a later date can be a second payment: an earlier one would move paid_at back.
  const later = row.paid_at > member.paid_at;
  const close = isImportCorrection(member.paid_at, row.paid_at);

  // Several bonos in a month are normal, so one is never taken for a correction.
  if (later && (bono || member.expires_at === null)) {
    if (!bono) warnings.push("Pasa de bono a cuota");
    else if (member.expires_at !== null) warnings.push("Pasa de cuota a bono");
    else if (close) warnings.push(`Otro bono desde el ${formatDate(member.paid_at)}`);
    return { ...base, outcome: "renew", expires_at: bono ? "" : renewalExpiry(member.expires_at, row.paid_at) };
  }

  // The 2027 rise on its own is expected; only a change of tier is worth a warning.
  const expectedFee = convertFee(member.fee_amount, member.paid_at, row.paid_at);
  if (member.expires_at !== null && expectedFee !== row.amount) {
    warnings.push(`Cuota cambia ${member.fee_amount} → ${row.amount} €`);
  }
  if (member.expires_at !== null && close && !(later && row.newPayment)) {
    warnings.push(`Corrige el pago del ${formatDate(member.paid_at)}`);
    return {
      ...base,
      outcome: "correct",
      canBeNewPayment: later,
      expires_at: correctionExpiry({ paid_at: member.paid_at, expires_at: member.expires_at }, row.paid_at),
    };
  }
  if (!later) {
    // Probably already recorded in the history; renewing would add another month.
    errors.push(`Fecha anterior al último pago (${formatDate(member.paid_at)}): desmárcala o corrígela`);
    return { ...base, outcome: "error" };
  }
  if (close) warnings.push(`Segundo pago desde el ${formatDate(member.paid_at)}`);
  return {
    ...base,
    outcome: "renew",
    canBeNewPayment: close,
    // Keeps prepaid days, like bulk-renew.
    expires_at: renewalExpiry(member.expires_at, row.paid_at),
  };
}

/** Evaluates every row, then flags a member renewed by more than one included row. */
export function evaluateRows(
  rows: readonly ReviewRow[],
  members: readonly MemberRef[],
  today: string
): Evaluation[] {
  const evaluations = rows.map((r) => evaluateRow(r, members, today));
  const memberCount = new Map<number, number>();
  const newNameCount = new Map<string, number>();
  rows.forEach((r, i) => {
    const e = evaluations[i];
    if (!r.include) return;
    if ((e.outcome === "renew" || e.outcome === "correct") && e.member) {
      memberCount.set(e.member.id, (memberCount.get(e.member.id) ?? 0) + 1);
    } else if (e.outcome === "create") {
      const name = normalizeName(r.full_name);
      newNameCount.set(name, (newNameCount.get(name) ?? 0) + 1);
    }
  });
  return evaluations.map((e, i) => {
    const row = rows[i];
    if (!row.include) return e;
    const repeatedMember =
      (e.outcome === "renew" || e.outcome === "correct") && e.member && (memberCount.get(e.member.id) ?? 0) > 1;
    const repeatedNewName = e.outcome === "create" && (newNameCount.get(normalizeName(row.full_name)) ?? 0) > 1;
    if (repeatedMember) return { ...e, outcome: "error", errors: [...e.errors, "Socio repetido en otra línea"] };
    if (repeatedNewName) return { ...e, outcome: "error", errors: [...e.errors, "Alta repetida en otra línea"] };
    return e;
  });
}

/** Rows that will be sent: included, and with something to do. */
export function isImportable(row: ReviewRow, e: Evaluation): boolean {
  return row.include && (e.outcome === "create" || e.outcome === "renew" || e.outcome === "correct");
}

export function toImportPayload(rows: readonly ReviewRow[], evaluations: readonly Evaluation[]): ImportRow[] {
  return rows.flatMap((row, i) => {
    const e = evaluations[i];
    if (!isImportable(row, e)) return [];
    const common = { fee_amount: row.amount, paid_at: row.paid_at, expires_at: e.expires_at || null };
    const payload =
      e.outcome === "create"
        ? { action: "create", full_name: row.full_name.trim(), notes: "", ...common }
        : {
            action: "renew",
            member_id: e.member!.id,
            correction: e.outcome === "correct",
            seen: { paid_at: e.member!.paid_at, expires_at: e.member!.expires_at },
            ...common,
          };
    return [importRowSchema.parse(payload)];
  });
}
