import { z } from "zod";
import type { Member } from "@/lib/supabase";
import { FEE_AMOUNTS } from "@/lib/constants";
import { checkFeeAndDates } from "@/lib/schemas/member";
import { hasFeeRunning, isBono } from "@/lib/utils/fees";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z.string().regex(ISO_DATE_RE, "Formato de fecha inválido (yyyy-MM-dd)");
const feeAmount = z.literal(FEE_AMOUNTS, { error: "Importe no válido" });

/** Max rows accepted from one photo / one confirmed import. */
export const MAX_IMPORT_ROWS = 200;

/** One line read from the photo, as the model returns it (before review). */
export const extractedRowSchema = z.object({
  full_name: z.string().max(200),
  fee_amount: z.number().nullable(),
  paid_at: z.string().nullable(),
  raw_text: z.string().max(500),
  notes: z.string().max(500).nullable(),
  uncertain: z.boolean(),
});
export type ExtractedRow = z.infer<typeof extractedRowSchema>;

export const extractionSchema = z.object({
  rows: z.array(extractedRowSchema).max(MAX_IMPORT_ROWS),
});

const createRow = z.object({
  action: z.literal("create"),
  full_name: z.string().trim().min(1, "El nombre es obligatorio").max(200),
  fee_amount: feeAmount,
  paid_at: isoDate,
  expires_at: isoDate.nullable(),
  notes: z.string().max(500).optional().or(z.literal("")),
});

const renewRow = z.object({
  action: z.literal("renew"),
  member_id: z.number().int().positive(),
  /** Amends the member's last payment (same payment recorded twice) instead of adding one. */
  correction: z.boolean().default(false),
  /** Member state the reviewer checked against; the server refuses the row if it changed since. */
  seen: z.object({ paid_at: isoDate, expires_at: isoDate.nullable() }),
  fee_amount: feeAmount,
  paid_at: isoDate,
  expires_at: isoDate.nullable(),
});

export const importRowSchema = z
  .discriminatedUnion("action", [createRow, renewRow])
  .superRefine(checkFeeAndDates)
  // `seen` is compared with the stored member before saving, so it can be trusted here.
  .refine((r) => r.action !== "renew" || !isBono(r.fee_amount) || !hasFeeRunning(r.seen.expires_at, r.paid_at), {
    message: "Tiene la cuota en vigor: no puede pasar a bono",
    path: ["fee_amount"],
  })
  // A renewal never moves the last payment back; only a correction changes it to an earlier date.
  .refine((r) => r.action !== "renew" || r.correction || r.paid_at > r.seen.paid_at, {
    message: "Una renovación debe ser posterior al último pago",
    path: ["paid_at"],
  });
export type ImportRow = z.infer<typeof importRowSchema>;

export const importRequestSchema = z.object({
  rows: z.array(importRowSchema).min(1, "No hay filas que importar").max(MAX_IMPORT_ROWS),
});

/** A row not applied because the data changed after review; `member` is its current state. */
export interface ImportConflict {
  index: number;
  reason: "exists" | "changed";
  member: Member;
}
