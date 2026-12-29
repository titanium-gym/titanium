import { BONO_FEE, FEE_CHANGE_DATE, FEE_TIERS_FROM_2027, FEE_TIERS_UNTIL_2026 } from "@/lib/constants";

/** Monthly fees in force on the day of the payment (yyyy-MM-dd). */
export function feeTiersFor(paidAt: string): readonly number[] {
  return paidAt >= FEE_CHANGE_DATE ? FEE_TIERS_FROM_2027 : FEE_TIERS_UNTIL_2026;
}

export function isBono(fee: number | null | undefined): boolean {
  return Number(fee) === BONO_FEE;
}

/**
 * The same tier at another payment date: the low fee stays the low fee (30 → 35)
 * and the high one the high one (35 → 40). 35 alone is ambiguous, hence `from`.
 */
export function convertFee(fee: number, from: string, to: string): number {
  if (isBono(fee)) return BONO_FEE;
  const tier = feeTiersFor(from).indexOf(Number(fee));
  return tier === -1 ? fee : feeTiersFor(to)[tier];
}

/** Why an amount is not valid for its payment date, or null if it is. */
export function feeError(fee: number, paidAt: string): string | null {
  const tiers = feeTiersFor(paidAt);
  return isBono(fee) || tiers.includes(fee) ? null : `La cuota en esa fecha es de ${tiers.join(" o ")} €`;
}

/** A bono is for people without a monthly fee: whether that fee is still running on `date`. */
export function hasFeeRunning(expiresAt: string | null, date: string): boolean {
  return expiresAt !== null && expiresAt >= date;
}
