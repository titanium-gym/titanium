import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { extractionSchema, type ExtractedRow, MAX_IMPORT_ROWS } from "@/lib/schemas/import";
import { FEE_TIERS, IGNORED_IMPORT_FEE } from "@/lib/constants";

const DEFAULT_MODEL = "claude-opus-5-5";
// Server-side refusal fallback is only sent for models known to accept it.
const MODELS_WITH_FALLBACK = new Set(["claude-opus-5-5"]);
const REQUEST_TIMEOUT_MS = 100_000;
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
          full_name: { type: "string", description: "Nombre tal como aparece, con mayúsculas iniciales" },
          fee_amount: {
            anyOf: [{ type: "integer" }, { type: "null" }],
            description: "Importe pagado en euros tal como aparece; null si no se lee",
          },
          paid_at: {
            anyOf: [{ type: "string" }, { type: "null" }],
            description: "Fecha de pago convertida a yyyy-MM-dd; null si no se lee",
          },
          raw_text: { type: "string", description: "Texto literal de la línea, sin interpretar" },
          notes: { anyOf: [{ type: "string" }, { type: "null" }], description: "Cualquier anotación extra de la línea" },
          uncertain: {
            type: "boolean",
            description: "true si algún dato de la línea es ilegible o ambiguo",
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
    "Eres un asistente que transcribe notas manuscritas de un gimnasio.",
    "La imagen contiene una lista de pagos de socios. Cada línea tiene nombre y apellidos, fecha e importe.",
    "Los importes posibles son 30, 35 o 10 (bono). Devuelve el importe tal como aparece.",
    "Devuelve una fila por cada línea que registre un pago, en el mismo orden que en la hoja (de arriba abajo).",
    "Ignora títulos, totales, sumas y líneas tachadas enteras.",
    `Hoy es ${today}. Las fechas están escritas como dd/mm/aaaa (día primero); conviértelas a yyyy-MM-dd.`,
    "Si una fecha no lleva año, usa el año que la deje más cerca de hoy sin pasar de hoy, y marca uncertain = true.",
    "Si una línea usa comillas, \"idem\" o una raya para repetir la fecha o el importe de la línea de arriba, copia ese valor y explícalo en notes.",
    "Si una cifra está tachada y reescrita, usa el valor final, explícalo en notes y marca uncertain = true.",
    "No inventes datos: si algo no se lee, pon null y marca uncertain = true.",
    "Marca uncertain = true también si dudas entre dos lecturas de un nombre, una cifra o una fecha.",
  ].join("\n");
}

/** Normalise model output so the review form gets values it can show as-is. */
function sanitize(row: ExtractedRow): ExtractedRow {
  const feeOk = ([...FEE_TIERS, IGNORED_IMPORT_FEE] as number[]).includes(row.fee_amount ?? NaN);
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
            { type: "text", text: "Transcribe los pagos de esta hoja." },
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

  const text = message.content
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
