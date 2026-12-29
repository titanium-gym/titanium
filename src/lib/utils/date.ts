import { addMonths, differenceInDays, endOfMonth, format, parseISO, startOfMonth } from "date-fns";
import { es } from "date-fns/locale";

const APP_TIME_ZONE = "Europe/Madrid";

/** Today in the gym's time zone (yyyy-MM-dd), so server (UTC) and browser agree. */
export function todayISO(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE }).format(new Date());
}

/** First and last day of the current month (yyyy-MM-dd). */
export function currentMonthRange(): { start: string; end: string } {
  const today = parseISO(todayISO());
  return {
    start: format(startOfMonth(today), "yyyy-MM-dd"),
    end: format(endOfMonth(today), "yyyy-MM-dd"),
  };
}

export function nextMonthSameDay(dateStr: string): string {
  try {
    return format(addMonths(parseISO(dateStr), 1), "yyyy-MM-dd");
  } catch {
    return "";
  }
}

/** New expiry after a renewal: extends from MAX(expires_at, today) to preserve prepaid time. */
export function renewalExpiry(expiresAt: string | null, today: string = todayISO()): string {
  return nextMonthSameDay(expiresAt !== null && expiresAt > today ? expiresAt : today);
}

/** expires_at is null for a bono. */
type PaymentDates = { paid_at: string; expires_at: string | null };

/** One of the two is a bono and the other a monthly fee. */
function changesKind(before: PaymentDates, after: PaymentDates): boolean {
  return (before.expires_at === null) !== (after.expires_at === null);
}

/**
 * An imported payment this close to the member's last one is the same payment
 * recorded twice (e.g. by hand on the 3rd, in the notes on the 5th), not a
 * second month: it corrects that payment instead of renewing again.
 */
export const IMPORT_CORRECTION_DAYS = 20;

export function isImportCorrection(lastPaidAt: string, paidAt: string): boolean {
  if (lastPaidAt === paidAt) return false;
  return Math.abs(differenceInDays(parseISO(paidAt), parseISO(lastPaidAt))) < IMPORT_CORRECTION_DAYS;
}

/**
 * Expiry after correcting the date of the member's last payment: a plain
 * expiry (paid + 1 month) moves with the date; one that carried prepaid days
 * did not come from the paid date, so it is kept.
 */
export function correctionExpiry(member: { paid_at: string; expires_at: string }, paidAt: string): string {
  return member.expires_at === nextMonthSameDay(member.paid_at)
    ? nextMonthSameDay(paidAt)
    : member.expires_at;
}

/**
 * A changed paid_at fixes a mistyped date, rather than recording a renewal, when
 * the date barely moves and the expiry does not gain a month. Anything else
 * counts as a new payment, so a real renewal is never overwritten. Switching
 * between bono and monthly fee is only a fix when the date stays the same.
 */
export function isPaymentDateCorrection(before: PaymentDates, after: PaymentDates): boolean {
  if (changesKind(before, after)) return before.paid_at === after.paid_at;
  const paidShift = Math.abs(differenceInDays(parseISO(after.paid_at), parseISO(before.paid_at)));
  if (before.expires_at === null || after.expires_at === null) return paidShift < 15;
  const expiryGain = differenceInDays(parseISO(after.expires_at), parseISO(before.expires_at));
  return paidShift < 15 && expiryGain < 28;
}

/**
 * Whether an edit touches the payment history: paid_at changed, the payment
 * became a bono or stopped being one, or the expiry gained a month on the same
 * paid_at (a second renewal on the same day).
 */
export function affectsPaymentHistory(before: PaymentDates, after: PaymentDates): boolean {
  return before.paid_at !== after.paid_at || changesKind(before, after) || !isPaymentDateCorrection(before, after);
}

export function formatDate(dateStr: string): string {
  try {
    return format(parseISO(dateStr), "dd/MM/yyyy", { locale: es });
  } catch {
    return dateStr;
  }
}
