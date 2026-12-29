"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, ChevronDown, Images, Loader2, Upload, ZoomIn, ZoomOut } from "lucide-react";
import type { Member } from "@/lib/supabase";
import type { ExtractedRow, ImportConflict } from "@/lib/schemas/import";
import { todayISO } from "@/lib/utils/date";
import {
  evaluateRows,
  isImportable,
  toImportPayload,
  toReviewRows,
  type Evaluation,
  type ReviewRow,
} from "@/lib/utils/import-review";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ReviewList, ReviewTable, rowState, type RowState } from "./ImportReview";

const MAX_SIDE = 2048;
const TABLE_MIN_WIDTH = 1024;
const JPEG_QUALITY = 0.85;

type Step = "select" | "reading" | "review" | "confirm" | "saving";

/** Downscale and re-encode as JPEG: keeps uploads small and strips EXIF (incl. location). */
async function prepareImage(file: File): Promise<{ blob: Blob; preview: string }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob"))), "image/jpeg", JPEG_QUALITY)
  );
  // data: URL, not blob:, because the CSP only allows data: images.
  return { blob, preview: canvas.toDataURL("image/jpeg", 0.7) };
}

interface ImportResult {
  created: Member[];
  updated: Member[];
  skipped: number[];
  failed: number[];
  conflicts: ImportConflict[];
}

type Filter = "review" | "all" | "renew" | "create" | "correct" | "skip";

const FILTERS: { id: Filter; label: string; dot?: string }[] = [
  { id: "review", label: "Revisar" },
  { id: "all", label: "Todas" },
  { id: "renew", label: "Renovaciones", dot: "bg-emerald-500" },
  { id: "create", label: "Altas", dot: "bg-sky-500" },
  { id: "correct", label: "Correcciones", dot: "bg-violet-500" },
  { id: "skip", label: "No se importan", dot: "bg-muted-foreground/50" },
];

function matchesFilter(filter: Filter, state: RowState, e: Evaluation): boolean {
  switch (filter) {
    case "all":
      return true;
    case "review":
      return state === "stale" || state === "error" || (e.warnings.length > 0 && ["renew", "create", "correct"].includes(state));
    case "skip":
      return state === "pass" || state === "applied" || state === "excluded";
    default:
      return state === filter;
  }
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function ImportPhotoDialog({
  members,
  onImported,
}: {
  members: Member[];
  onImported: (created: Member[], updated: Member[]) => void;
}) {
  // Photo beside the table needs room: phones and tablets get the compact list.
  const isMobile = useIsMobile(TABLE_MIN_WIDTH);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("select");
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [evaluations, setEvaluations] = useState<Evaluation[]>([]);
  const [dirty, setDirty] = useState<Set<number>>(new Set());
  const [filter, setFilter] = useState<Filter>("all");
  const [preview, setPreview] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(false);
  const [zoom, setZoom] = useState(false);
  // Shown inside the dialog: a toast would cover its action bar.
  const [notice, setNotice] = useState<string | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);

  // Android opens only the gallery for an image input, with no camera option, so
  // it gets our own menu. iPhones already show theirs. Only read once open: no SSR.
  const needsSourceMenu = open && /Android/i.test(navigator.userAgent);

  const states = rows.map((r, i) => rowState(r, evaluations[i], dirty.has(r.key)));
  const count = (state: RowState) => states.filter((s) => s === state).length;
  const filterCount = (f: Filter) => rows.filter((_, i) => matchesFilter(f, states[i], evaluations[i])).length;
  const visible = useMemo(
    () => new Set(rows.filter((_, i) => matchesFilter(filter, states[i], evaluations[i])).map((r) => r.key)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- states derive from these
    [rows, evaluations, dirty, filter]
  );
  const importable = rows.filter((r, i) => !dirty.has(r.key) && isImportable(r, evaluations[i]));
  const errorCount = count("error");
  const canImport = dirty.size === 0 && errorCount === 0 && importable.length > 0;

  const summary = [
    count("renew") && plural(count("renew"), "renovación", "renovaciones"),
    count("create") && plural(count("create"), "alta", "altas"),
    count("correct") && plural(count("correct"), "corrección", "correcciones"),
  ].filter(Boolean) as string[];

  function reset() {
    setStep("select");
    setRows([]);
    setEvaluations([]);
    setDirty(new Set());
    setFilter("all");
    setPreview(null);
    setShowPhoto(false);
    setZoom(false);
    setNotice(null);
    // Otherwise picking the same photo again would not fire a change event.
    for (const input of [cameraInput, galleryInput]) if (input.current) input.current.value = "";
  }

  function handleOpenChange(next: boolean) {
    if (step === "reading" || step === "saving") return;
    setOpen(next);
    if (!next) reset();
  }

  function check(nextRows: ReviewRow[] = rows) {
    setEvaluations(evaluateRows(nextRows, members, todayISO()));
    setDirty(new Set());
    setNotice(null);
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setStep("reading");
    try {
      let prepared;
      try {
        prepared = await prepareImage(file);
      } catch {
        toast.error("No se pudo abrir la imagen. Prueba con una foto JPEG o PNG.");
        reset();
        return;
      }
      setPreview(prepared.preview);

      const form = new FormData();
      form.append("image", prepared.blob, "notas.jpg");
      const res = await fetch("/api/members/import/extract", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof body?.error === "string" ? body.error : "No se pudo leer la foto");
        reset();
        return;
      }
      const extracted = (body.rows ?? []) as ExtractedRow[];
      if (extracted.length === 0) {
        toast.warning("No se ha encontrado ningún pago en la foto");
        reset();
        return;
      }
      const reviewRows = toReviewRows(extracted);
      setRows(reviewRows);
      check(reviewRows);
      setStep("review");
    } catch {
      toast.error("Error de conexión");
      reset();
    }
  }

  function updateRow(key: number, patch: Partial<ReviewRow>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setDirty((prev) => new Set(prev).add(key));
    if (step === "confirm") setStep("review");
  }

  async function handleSave() {
    if (!canImport) return;
    setStep("saving");
    try {
      const res = await fetch("/api/members/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: toImportPayload(rows, evaluations) }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<ImportResult> & { error?: string };
      if (!res.ok && res.status !== 207) {
        setNotice(`${typeof body.error === "string" ? body.error : "Error al importar"}. No se ha guardado nada.`);
        setStep("review");
        return;
      }
      const created = body.created ?? [];
      const updated = body.updated ?? [];
      const conflicts = body.conflicts ?? [];
      // Conflicts carry the member's current state, so the next check uses fresh data.
      onImported(created, [...updated, ...conflicts.map((c) => c.member)]);

      const parts = [
        created.length && plural(created.length, "alta", "altas"),
        updated.length && plural(updated.length, "renovación", "renovaciones"),
        body.skipped?.length && `${body.skipped.length} ya registradas`,
      ].filter(Boolean);

      // Indices in the response refer to the importable rows, in order.
      const keyOf = (i: number) => importable[i]?.key;
      const failedKeys = new Set((body.failed ?? []).map(keyOf));
      const conflictKeys = new Set(conflicts.map((c) => keyOf(c.index)));
      if (failedKeys.size > 0 || conflictKeys.size > 0) {
        const problems = [
          conflictKeys.size > 0 &&
            `${plural(conflictKeys.size, "línea ha cambiado", "líneas han cambiado")} desde la revisión (socio ya creado o modificado)`,
          failedKeys.size > 0 && plural(failedKeys.size, "línea falló", "líneas fallaron"),
        ].filter(Boolean);
        setNotice(`${parts.join(", ") || "Nada importado"}. ${problems.join("; ")}: pulsa Comprobar y vuelve a importar.`);
        const sent = new Set(importable.map((r) => r.key));
        const remaining = rows.filter((r) => !sent.has(r.key) || failedKeys.has(r.key) || conflictKeys.has(r.key));
        setRows(remaining);
        // Members changed: everything left needs a fresh check.
        setDirty(new Set(remaining.map((r) => r.key)));
        setFilter("all");
        setStep("review");
        return;
      }
      toast.success(`Importación completada: ${parts.join(", ")}`);
      setOpen(false);
      reset();
    } catch {
      // Retrying is safe: the server skips renewals already applied and refuses existing names.
      setNotice("Error de conexión. Vuelve a pulsar Importar: lo que ya se hubiera guardado no se duplica.");
      setStep("review");
    }
  }

  const reviewing = step === "review" || step === "confirm" || step === "saving";
  const busy = step === "reading" || step === "saving";

  const emptyFilter = visible.size === 0 && (
    <p className="py-10 text-center text-sm text-muted-foreground">
      {filter === "review" ? "Nada que revisar." : "No hay líneas en este filtro."}
    </p>
  );

  const uploadLabel = (
    <>
      <Upload className="w-4 h-4 mr-2" aria-hidden="true" />
      Subir foto
    </>
  );

  const photo = preview && (
    <div className={cn("overflow-auto rounded-lg border bg-muted/30", isMobile ? "max-h-72" : "flex-1")}>
      {/* eslint-disable-next-line @next/next/no-img-element -- local data: URL */}
      <img
        src={preview}
        alt="Foto de las notas"
        className={zoom ? "max-w-none w-[220%]" : "w-full h-auto"}
        onClick={() => setZoom((z) => !z)}
      />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button variant="outline">
            <Camera className="w-4 h-4 mr-1" />
            Importar foto
          </Button>
        }
      />
      <DialogContent
        className={
          reviewing
            ? "flex flex-col gap-0 p-0 max-w-none sm:max-w-none w-screen h-[100dvh] rounded-none md:w-[min(1400px,95vw)] md:h-[90vh] md:rounded-xl"
            : "sm:max-w-md"
        }
      >
        {!reviewing ? (
          <>
            <DialogHeader>
              <DialogTitle>Importar pagos desde una foto</DialogTitle>
              <DialogDescription>La hoja de pagos debe verse entera, bien iluminada y recta.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col items-center gap-4 py-6">
              {/* `capture` opens the camera directly; only used from the Android menu. */}
              <input
                ref={cameraInput}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                data-testid="import-camera-input"
                onChange={(e) => handleFile(e.target.files?.[0])}
                disabled={busy}
              />
              {/* Explicit types, not image/*: iPhones then convert HEIC photos to JPEG. */}
              <input
                ref={galleryInput}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                data-testid="import-photo-input"
                onChange={(e) => handleFile(e.target.files?.[0])}
                disabled={busy}
              />
              {step === "reading" ? (
                <>
                  <p className="flex items-center text-sm font-medium" role="status">
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
                    Leyendo la foto…
                  </p>
                  <p className="text-xs text-muted-foreground">Puede tardar uno o dos minutos.</p>
                </>
              ) : (
                <DropdownMenu>
                  {needsSourceMenu ? (
                    <DropdownMenuTrigger render={<Button className="h-12 w-full max-w-xs">{uploadLabel}</Button>} />
                  ) : (
                    <Button className="h-12 w-full max-w-xs" onClick={() => galleryInput.current?.click()}>
                      {uploadLabel}
                    </Button>
                  )}
                  <DropdownMenuContent>
                    <DropdownMenuItem className="h-11 text-base" onClick={() => cameraInput.current?.click()}>
                      <Camera aria-hidden="true" />
                      Hacer foto
                    </DropdownMenuItem>
                    <DropdownMenuItem className="h-11 text-base" onClick={() => galleryInput.current?.click()}>
                      <Images aria-hidden="true" />
                      Elegir de la galería
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </>
        ) : (
          <>
            <DialogHeader className="border-b px-4 pt-4 pb-3 md:px-5">
              <DialogTitle>Revisar importación</DialogTitle>
              <DialogDescription>
                {plural(rows.length, "línea leída", "líneas leídas")} · nada se guarda hasta confirmar
              </DialogDescription>
              {notice && (
                <p
                  role="alert"
                  data-testid="import-notice"
                  className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  {notice}
                </p>
              )}
              <div className="-mx-1 mt-2 flex gap-1.5 overflow-x-auto px-1 pb-0.5" role="group" aria-label="Filtrar líneas">
                {FILTERS.map((f) => {
                  const n = filterCount(f.id);
                  if (n === 0 && f.id !== "all" && f.id !== "review") return null;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setFilter(f.id)}
                      aria-pressed={filter === f.id}
                      className={cn(
                        "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs whitespace-nowrap",
                        filter === f.id ? "bg-foreground text-background border-foreground font-semibold" : "text-muted-foreground"
                      )}
                    >
                      {f.dot && <span className={cn("h-2 w-2 rounded-full", f.dot)} aria-hidden="true" />}
                      {f.label}
                      <b className="tabular-nums">{n}</b>
                    </button>
                  );
                })}
              </div>
            </DialogHeader>

            <div className={cn("min-h-0 flex-1", isMobile ? "overflow-y-auto p-3" : "grid grid-cols-[minmax(0,28%)_1fr] xl:grid-cols-[minmax(0,32%)_1fr]")}>
              {isMobile ? (
                <>
                  {preview && (
                    <div className="mb-3">
                      <button
                        type="button"
                        className="flex w-full items-center justify-between rounded-lg border px-3 py-2 text-sm text-muted-foreground"
                        onClick={() => setShowPhoto((v) => !v)}
                        aria-expanded={showPhoto}
                      >
                        <span className="flex items-center gap-2">
                          <Camera className="w-4 h-4" aria-hidden="true" /> {showPhoto ? "Ocultar foto" : "Ver foto original"}
                        </span>
                        <ChevronDown className={cn("w-4 h-4 transition-transform", showPhoto && "rotate-180")} aria-hidden="true" />
                      </button>
                      {showPhoto && <div className="mt-2">{photo}</div>}
                    </div>
                  )}
                  <ReviewList rows={rows} evaluations={evaluations} dirty={dirty} visible={visible} disabled={step === "saving"} onChange={updateRow} />
                  {emptyFilter}
                </>
              ) : (
                <>
                  <div className="flex min-h-0 flex-col gap-2 border-r p-4">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span className="flex items-center gap-1.5"><Camera className="w-3.5 h-3.5" aria-hidden="true" /> Foto original</span>
                      <button type="button" className="flex items-center gap-1 hover:text-foreground" onClick={() => setZoom((z) => !z)}>
                        {zoom ? <ZoomOut className="w-3.5 h-3.5" aria-hidden="true" /> : <ZoomIn className="w-3.5 h-3.5" aria-hidden="true" />}
                        {zoom ? "Reducir" : "Ampliar"}
                      </button>
                    </div>
                    {photo}
                  </div>
                  <div className="min-h-0 overflow-auto px-4 py-2">
                    <ReviewTable rows={rows} evaluations={evaluations} dirty={dirty} visible={visible} disabled={step === "saving"} onChange={updateRow} />
                    {emptyFilter}
                  </div>
                </>
              )}
            </div>

            <div className="border-t bg-card px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-5 md:py-3">
              <p className="mb-2 text-center text-xs text-muted-foreground md:text-left" data-testid="import-summary" aria-live="polite">
                {dirty.size > 0
                  ? "Has cambiado datos: pulsa Comprobar para ver el resultado."
                  : errorCount > 0
                    ? `${plural(errorCount, "línea tiene", "líneas tienen")} errores: corrígelas o desmárcalas.`
                    : step === "confirm"
                      ? `Se harán ${summary.join(", ")}. ¿Confirmas?`
                      : summary.length > 0
                        ? `Se harán ${summary.join(", ")}.`
                        : "No hay nada que importar."}
              </p>
              <div className="flex gap-2 md:justify-end">
                {step === "confirm" ? (
                  <>
                    <Button variant="outline" className="h-11 flex-1 md:h-9 md:flex-none" onClick={() => setStep("review")}>
                      Volver
                    </Button>
                    <Button className="h-11 flex-1 md:h-9 md:flex-none" onClick={handleSave}>
                      Confirmar
                    </Button>
                  </>
                ) : (
                  <>
                    <Button variant="outline" className="h-11 flex-1 md:h-9 md:flex-none" onClick={() => check()} disabled={busy}>
                      Comprobar
                    </Button>
                    <Button className="h-11 flex-1 md:h-9 md:flex-none" onClick={() => setStep("confirm")} disabled={busy || !canImport}>
                      {step === "saving" ? "Guardando…" : `Importar ${importable.length}`}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
