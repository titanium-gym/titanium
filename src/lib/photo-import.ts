import "server-only";
import { extractionSchema, type ExtractedRow, MAX_IMPORT_ROWS } from "@/lib/schemas/import";
import { FEE_TIERS } from "@/lib/constants";

const OPENAI_URL = "https://api.openai.com/v1/responses";
const DEFAULT_MODEL = "gpt-5.4-mini";
const REQUEST_TIMEOUT_MS = 90_000;

export class PhotoImportError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export function isPhotoImportConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY);
}

// Strict structured outputs: every property required, optional ones nullable.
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
            type: ["integer", "null"],
            enum: [...FEE_TIERS, null],
            description: "Cuota pagada en euros; null si no aparece o no es 30 ni 35",
          },
          paid_at: {
            type: ["string", "null"],
            description: "Fecha de pago en formato yyyy-MM-dd; null si no aparece",
          },
          raw_text: { type: "string", description: "Texto literal de la línea, sin interpretar" },
          notes: { type: ["string", "null"], description: "Cualquier anotación extra de la línea" },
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
    "La imagen contiene una lista de pagos de cuotas de socios: normalmente nombre, cuota (30 o 35 €) y fecha de pago.",
    "Devuelve una fila por cada línea que registre un pago. Ignora títulos, totales, sumas y líneas tachadas.",
    `Hoy es ${today}. Las fechas están en formato día/mes español (d/m o d/m/aa).`,
    "Si falta el año, usa el año que haga que la fecha sea la más reciente que no sea posterior a hoy.",
    "No inventes datos: si algo no se lee, pon null y marca uncertain = true.",
    "Marca uncertain = true también si dudas entre dos lecturas de un nombre, una cifra o una fecha.",
  ].join("\n");
}

interface OpenAIResponse {
  status?: string;
  output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
}

function outputText(body: OpenAIResponse): string {
  return (body.output ?? [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
}

/** Normalise model output so the review form gets values it can show as-is. */
function sanitize(row: ExtractedRow): ExtractedRow {
  const feeOk = (FEE_TIERS as readonly number[]).includes(row.fee_amount ?? NaN);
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

/**
 * Reads the payment lines in a photo of handwritten notes. Returns rows for a
 * person to review; nothing is written here.
 */
export async function extractRowsFromImage(
  image: { bytes: ArrayBuffer; mimeType: string },
  today: string
): Promise<ExtractedRow[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new PhotoImportError("Importación desde foto no configurada", 503);

  const dataUrl = `data:${image.mimeType};base64,${Buffer.from(image.bytes).toString("base64")}`;

  let res: Response;
  try {
    res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || DEFAULT_MODEL,
        // Member names must not be kept for the provider's own use.
        store: false,
        instructions: instructions(today),
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: "Transcribe los pagos de esta hoja." },
              { type: "input_image", image_url: dataUrl, detail: "high" },
            ],
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "member_payments",
            strict: true,
            schema: RESPONSE_SCHEMA,
          },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("Photo import: request failed", err);
    throw new PhotoImportError("No se pudo contactar con el servicio de lectura", 502);
  }

  if (!res.ok) {
    // Log status only: the body may echo parts of the request.
    console.error("Photo import: provider error", res.status);
    if (res.status === 429) throw new PhotoImportError("Servicio de lectura saturado o sin saldo", 503);
    throw new PhotoImportError("Error del servicio de lectura", 502);
  }

  const body = (await res.json()) as OpenAIResponse;
  let parsed: unknown;
  try {
    parsed = JSON.parse(outputText(body));
  } catch {
    console.error("Photo import: unparseable output", body.status);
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
