import { requireAuth } from "@/lib/require-auth";
import { extractRowsFromImage, PhotoImportError } from "@/lib/photo-import";
import { todayISO } from "@/lib/utils/date";
import { NextResponse } from "next/server";

// Under Vercel's 4.5 MB request body and the model's 5 MB per image once base64-encoded
// (3.5 MB * 4/3 ≈ 4.7 MB); the client downsizes photos to well below this first.
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// The model can take a while on a dense page; leaves room for one SDK retry (see photo-import.ts).
export const maxDuration = 300;

export async function POST(req: Request) {
  const session = await requireAuth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Invalid form data" }, { status: 400 });
  }

  const image = form.get("image");
  if (!(image instanceof File)) {
    return NextResponse.json({ error: "Falta la imagen" }, { status: 400 });
  }
  if (!ALLOWED_TYPES.has(image.type)) {
    return NextResponse.json({ error: "Formato no admitido (JPEG, PNG o WebP)" }, { status: 400 });
  }
  if (image.size === 0 || image.size > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: "La imagen supera el tamaño máximo (3,5 MB)" }, { status: 413 });
  }

  try {
    const rows = await extractRowsFromImage(
      { bytes: await image.arrayBuffer(), mimeType: image.type },
      todayISO()
    );
    return NextResponse.json({ rows });
  } catch (err) {
    if (err instanceof PhotoImportError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("Photo import: unexpected error", err);
    return NextResponse.json({ error: "No se pudo procesar la foto" }, { status: 500 });
  }
}
