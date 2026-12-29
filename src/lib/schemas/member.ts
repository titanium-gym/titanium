import { z } from "zod";
import { FEE_AMOUNTS } from "@/lib/constants";
import { feeError, isBono } from "@/lib/utils/fees";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const memberBaseSchema = z.object({
  full_name: z.string().min(1, "El nombre es obligatorio").max(200, "Máximo 200 caracteres"),
  fee_amount: z.literal(FEE_AMOUNTS, { error: "Selecciona una cuota válida" }),
  paid_at: z
    .string()
    .min(1, "La fecha de pago es obligatoria")
    .regex(ISO_DATE_RE, "Formato de fecha inválido (yyyy-MM-dd)"),
  /** Null only for a bono. */
  expires_at: z
    .string()
    .min(1, "La fecha de vencimiento es obligatoria")
    .regex(ISO_DATE_RE, "Formato de fecha inválido (yyyy-MM-dd)")
    .nullable(),
  notes: z.string().max(500, "Máximo 500 caracteres").optional().or(z.literal("")),
});

type FeeFields = { fee_amount?: number; paid_at?: string; expires_at?: string | null };

/** Rules between amount and dates. Checks only the fields present, so it also fits partial updates. */
export function checkFeeAndDates(data: FeeFields, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const { fee_amount, paid_at, expires_at } = data;

  if (fee_amount !== undefined && paid_at) {
    const error = feeError(fee_amount, paid_at);
    if (error) issue("fee_amount", error);
  }
  if (fee_amount !== undefined && expires_at !== undefined && isBono(fee_amount) !== (expires_at === null)) {
    issue("expires_at", isBono(fee_amount) ? "Un bono no tiene vencimiento" : "La fecha de vencimiento es obligatoria");
  }
  if (paid_at && expires_at && expires_at < paid_at) {
    issue("expires_at", "La fecha de vencimiento debe ser igual o posterior a la fecha de pago");
  }
}

export const memberSchema = memberBaseSchema.superRefine(checkFeeAndDates);

export const memberUpdateSchema = memberBaseSchema.partial().superRefine(checkFeeAndDates);

export type MemberInput = z.infer<typeof memberSchema>;
export type MemberUpdateInput = z.infer<typeof memberUpdateSchema>;
