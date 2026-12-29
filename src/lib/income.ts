import { getSupabaseClient } from "@/lib/supabase";
import { currentMonthRange } from "@/lib/utils/date";
import { isBono } from "@/lib/utils/fees";

/** This month's payments: the single source for every "income this month" figure. */
export async function getCurrentMonthIncome() {
  const { start, end } = currentMonthRange();
  const { data, error } = await getSupabaseClient()
    .from("payments")
    .select("fee_amount")
    .gte("paid_at", start)
    .lte("paid_at", end);

  const payments = data ?? [];
  return {
    income: payments.reduce((sum, p) => sum + Number(p.fee_amount), 0),
    /** Monthly fees paid; bonos add income but are not renewals. */
    count: payments.filter((p) => !isBono(p.fee_amount)).length,
    error,
  };
}
