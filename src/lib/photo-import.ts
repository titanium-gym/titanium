import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { extractionSchema, type ExtractedRow, MAX_IMPORT_ROWS } from "@/lib/schemas/import";
import { FEE_AMOUNTS, IGNORED_IMPORT_FEE } from "@/lib/constants";

const DEFAULT_MODEL = "claude-opus-5-5";
// Server-side refusal fallback is only sent for models known to accept it.
const MODELS_WITH_FALLBACK = new Set(["claude-opus-5-5"]);
// Two attempts (maxRetries: 1) must fit in the route's maxDuration of 300 s.
const REQUEST_TIMEOUT_MS = 140_000;
const MAX_TOKENS = 16_000;

export class PhotoImportError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export function isPhotoImportConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

// Structured outputs: every property required, optional ones nullable.
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          full_name: { type: "string", description: "Full name as written, in title case" },
          fee_amount: {
            anyOf: [{ type: "integer" }, { type: "null" }],
            description: "Amount paid in euros as written; null if unreadable",
          },
          paid_at: {
            anyOf: [{ type: "string" }, { type: "null" }],
            description: "Payment date as yyyy-MM-dd; null if unreadable",
          },
          raw_text: { type: "string", description: "Verbatim text of the line, uninterpreted" },
          notes: { anyOf: [{ type: "string" }, { type: "null" }], description: "Any extra annotation on the line, in Spanish" },
          uncertain: {
            type: "boolean",
            description: "true if any value on the line is unreadable or ambiguous",
          },
        },
        required: ["full_name", "fee_amount", "paid_at", "raw_text", "notes", "uncertain"],
        additionalProperties: false,
      },
    },
  },
  required: ["rows"],
  additionalProperties: false,
} as const;

function instructions(today: string): string {
  return [
    "You transcribe handwritten notes from a gym in Spain.",
    "The image is a list of member payments. Each line has a full name, a date and an amount.",
    "Possible amounts are 30, 35 or 40 (monthly fee), and 20 or 10 (a pass, \"bono\"). Return the amount as written.",
    "Return one row per line that records a payment, in the same order as on the sheet (top to bottom).",
    "Ignore titles, totals, sums and fully crossed-out lines.",
    `Today is ${today}. Dates are written dd/mm/yyyy (day first); convert them to yyyy-MM-dd.`,
    "If a date has no year, use the year that puts it closest to today without going past today, and set uncertain = true.",
    "If a line repeats the date or amount of the line above with ditto marks, \"idem\" or a dash, copy that value and say so in notes.",
    "If a figure is crossed out and rewritten, use the final value, say so in notes and set uncertain = true.",
    "Never make up data: if something is unreadable, return null and set uncertain = true.",
    "Also set uncertain = true if you hesitate between two readings of a name, a figure or a date.",
    "Keep names exactly as written, with their accents. Write notes in Spanish: the reviewer reads them.",
  ].join("\n");
}

/** Normalise model output so the review form gets values it can show as-is. */
function sanitize(row: ExtractedRow): ExtractedRow {
  const feeOk = ([...FEE_AMOUNTS, IGNORED_IMPORT_FEE] as number[]).includes(row.fee_amount ?? NaN);
  const dateOk = row.paid_at !== null && /^\d{4}-\d{2}-\d{2}$/.test(row.paid_at);
  return {
    ...row,
    full_name: row.full_name.trim(),
    fee_amount: feeOk ? row.fee_amount : null,
    paid_at: dateOk ? row.paid_at : null,
    notes: row.notes?.trim() || null,
    uncertain: row.uncertain || (row.fee_amount !== null && !feeOk) || (row.paid_at !== null && !dateOk),
  };
}

function providerError(err: unknown): PhotoImportError {
  if (err instanceof Anthropic.APIError) {
    // Log status only: the body may echo parts of the request.
    console.error("Photo import: provider error", err.status);
    if (err.status === 429 || err.status === 529) {
      return new PhotoImportError("Servicio de lectura saturado, prueba en un minuto", 503);
    }
    if (err.status === 401 || err.status === 403) {
      return new PhotoImportError("Clave del servicio de lectura no válida", 503);
    }
    return new PhotoImportError("Error del servicio de lectura", 502);
  }
  console.error("Photo import: request failed", err instanceof Error ? err.name : "unknown");
  return new PhotoImportError("No se pudo contactar con el servicio de lectura", 502);
}

type ImageMime = "image/jpeg" | "image/png" | "image/webp";

/**
 * Reads the payment lines in a photo of handwritten notes. Returns rows for a
 * person to review; nothing is written here.
 */
export async function extractRowsFromImage(
  image: { bytes: ArrayBuffer; mimeType: string },
  today: string
): Promise<ExtractedRow[]> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new PhotoImportError("Importación desde foto no configurada", 503);

  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const withFallback = MODELS_WITH_FALLBACK.has(model);
  const client = new Anthropic({ apiKey, timeout: REQUEST_TIMEOUT_MS, maxRetries: 1 });

  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await client.beta.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: RESPONSE_SCHEMA },
      },
      system: instructions(today),
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: image.mimeType as ImageMime,
                data: Buffer.from(image.bytes).toString("base64"),
              },
            },
            { type: "text", text: "Transcribe the payments on this sheet." },
          ],
        },
      ],
    });
  } catch (err) {
    throw providerError(err);
  }

  if (message.stop_reason !== "end_turn") {
    console.error("Photo import: unexpected stop reason", message.stop_reason);
    throw new PhotoImportError("No se pudo interpretar la foto", 502);
  }

  // After a refusal fallback, only the content after the last switch point is the answer.
  const lastSwitch = message.content.map((b) => b.type).lastIndexOf("fallback");
  const text = message.content
    .slice(lastSwitch + 1)
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.error("Photo import: unparseable output");
    throw new PhotoImportError("No se pudo interpretar la foto", 502);
  }

  const result = extractionSchema.safeParse(parsed);
  if (!result.success) {
    console.error("Photo import: output does not match schema");
    throw new PhotoImportError("No se pudo interpretar la foto", 502);
  }
  return result.data.rows
    .slice(0, MAX_IMPORT_ROWS)
    .map(sanitize)
    .filter((r) => r.full_name.length > 0);
}
