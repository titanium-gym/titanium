"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Camera, CheckCircle2, Loader2 } from "lucide-react";
import type { Member } from "@/lib/supabase";
import type { ExtractedRow } from "@/lib/schemas/import";
import { FEE_TIERS, IGNORED_IMPORT_FEE, type FeeTier } from "@/lib/constants";
import { todayISO } from "@/lib/utils/date";
import {
  buildReviewRows,
  rowError,
  rowWarnings,
  type ReviewAction,
  suggestedExpiry,
  toImportPayload,
  type ReviewRow,
} from "@/lib/utils/import-review";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const ACTION_LABEL: Record<ReviewAction, string> = {
  create: "Alta nueva",
  renew: "Renovación",
  correct: "Corrección de pago",
};

const MAX_SIDE = 2048;
const JPEG_QUALITY = 0.85;

type Step = "select" | "reading" | "review" | "saving";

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
  return { blob, preview: canvas.toDataURL("image/jpeg", 0.6) };
}

interface ImportResult {
  created: Member[];
  updated: Member[];
  skipped: number[];
  failed: number[];
}

export function ImportPhotoDialog({
  members,
  onImported,
}: {
  members: Member[];
  onImported: (created: Member[], updated: Member[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("select");
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [preview, setPreview] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const membersById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const sortedMembers = useMemo(
    () => [...members].sort((a, b) => a.full_name.localeCompare(b.full_name, "es")),
    [members]
  );

  const errors = rows.map((r) => (r.include ? rowError(r, rows) : null));
  const today = todayISO();
  const warnings = rows.map((r) => rowWarnings(r, membersById, today));
  const count = (action: ReviewAction) => included.filter((r) => r.action === action).length;
  const included = rows.filter((r) => r.include);
  const invalidCount = errors.filter(Boolean).length;

  function reset() {
    setStep("select");
    setRows([]);
    setPreview(null);
    setZoom(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  function handleOpenChange(next: boolean) {
    if (step === "reading" || step === "saving") return;
    setOpen(next);
    if (!next) reset();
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
      setRows(buildReviewRows(extracted, members));
      setStep("review");
    } catch {
      toast.error("Error de conexión");
      reset();
    }
  }

  function updateRow(key: number, patch: Partial<ReviewRow>) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.key !== key) return r;
        const next = { ...r, ...patch };
        // Dates and member drive the expiry unless it is the field being edited.
        if (!("expires_at" in patch) && ("paid_at" in patch || "member_id" in patch || "action" in patch)) {
          const member = next.member_id !== null ? membersById.get(next.member_id) : undefined;
          next.expires_at = suggestedExpiry(next.action, next.paid_at, member);
        }
        if ("member_id" in patch && next.fee_amount === null && next.member_id !== null) {
          const fee = membersById.get(next.member_id)?.fee_amount;
          if (fee === 30 || fee === 35) next.fee_amount = fee;
        }
        return next;
      })
    );
  }

  async function handleSave() {
    if (invalidCount > 0 || included.length === 0) return;
    setStep("saving");
    try {
      const res = await fetch("/api/members/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows: toImportPayload(rows) }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<ImportResult> & { error?: string };
      if (!res.ok && res.status !== 207) {
        toast.error(typeof body.error === "string" ? body.error : "Error al importar");
        setStep("review");
        return;
      }
      const created = body.created ?? [];
      const updated = body.updated ?? [];
      onImported(created, updated);

      const parts = [
        created.length && `${created.length} altas`,
        updated.length && `${updated.length} renovaciones`,
        body.skipped?.length && `${body.skipped.length} ya registradas`,
      ].filter(Boolean);

      // Indices in the response refer to the included rows, in order.
      const failedKeys = new Set((body.failed ?? []).map((i) => included[i]?.key));
      if (failedKeys.size > 0) {
        toast.warning(`${parts.join(", ") || "Nada importado"}. ${failedKeys.size} filas fallaron: revísalas y vuelve a guardar.`);
        setRows((prev) => prev.filter((r) => !r.include || failedKeys.has(r.key)));
        setStep("review");
        return;
      }
      toast.success(`Importación completada: ${parts.join(", ")}`);
      setOpen(false);
      reset();
    } catch {
      toast.error("Error de conexión");
      setStep("review");
    }
  }

  const busy = step === "reading" || step === "saving";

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
          step === "review" || step === "saving"
            ? "sm:max-w-6xl max-h-[92vh] overflow-y-auto"
            : "sm:max-w-md"
        }
      >
        <DialogHeader>
          <DialogTitle>Importar pagos desde una foto</DialogTitle>
          <DialogDescription>
            {step === "review" || step === "saving"
              ? "Nada se guarda hasta que pulses Guardar. Revisa las filas en amarillo."
              : "Haz una foto de la hoja de pagos, bien iluminada y recta."}
          </DialogDescription>
        </DialogHeader>

        {(step === "select" || step === "reading") && (
          <div className="flex flex-col items-center gap-4 py-6">
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              aria-label="Foto de las notas"
              data-testid="import-photo-input"
              onChange={(e) => handleFile(e.target.files?.[0])}
              disabled={busy}
            />
            <Button onClick={() => fileInput.current?.click()} disabled={busy} size="lg">
              {step === "reading" ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Leyendo la foto…
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4 mr-2" />
                  Hacer o elegir foto
                </>
              )}
            </Button>
            {step === "reading" && (
              <p className="text-xs text-muted-foreground">Puede tardar hasta un minuto.</p>
            )}
          </div>
        )}

        {(step === "review" || step === "saving") && (
          <div className="space-y-4">
            {preview && (
              <button
                type="button"
                onClick={() => setZoom((z) => !z)}
                className="block w-full overflow-auto rounded-lg border border-border bg-muted/30"
                aria-label={zoom ? "Reducir foto" : "Ampliar foto"}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- local data: URL */}
                <img
                  src={preview}
                  alt="Foto de las notas"
                  className={zoom ? "max-w-none w-[200%]" : "mx-auto max-h-48 object-contain"}
                />
              </button>
            )}

            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm" data-testid="import-review-table">
                <thead className="bg-secondary/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="p-2 text-left font-medium">Incluir</th>
                    <th className="p-2 text-left font-medium">Leído</th>
                    <th className="p-2 text-left font-medium">Acción</th>
                    <th className="p-2 text-left font-medium">Socio</th>
                    <th className="p-2 text-left font-medium">Cuota</th>
                    <th className="p-2 text-left font-medium">Pago</th>
                    <th className="p-2 text-left font-medium">Vencimiento</th>
                    <th className="p-2 text-left font-medium">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => {
                    const error = errors[i];
                    const rowWarns = warnings[i];
                    const candidates = new Set(row.candidateIds);
                    return (
                      <tr
                        key={row.key}
                        data-testid="import-row"
                        className={
                          "border-t border-border align-top " +
                          (!row.include
                            ? "opacity-50"
                            : error
                              ? "bg-destructive/10"
                              : rowWarns.length > 0
                                ? "bg-yellow-500/10"
                                : "")
                        }
                      >
                        <td className="p-2">
                          <input
                            type="checkbox"
                            checked={row.include}
                            onChange={(e) => updateRow(row.key, { include: e.target.checked })}
                            aria-label={`Incluir ${row.full_name}`}
                            disabled={step === "saving" || row.pass}
                          />
                        </td>
                        <td className="p-2 max-w-48 text-xs text-muted-foreground break-words">
                          {row.raw_text}
                        </td>
                        <td className="p-2">
                          <NativeSelect
                            size="sm"
                            value={row.action}
                            onChange={(e) =>
                              updateRow(row.key, { action: e.target.value as ReviewRow["action"] })
                            }
                            aria-label="Acción"
                            disabled={step === "saving"}
                          >
                            <NativeSelectOption value="renew">Renovar</NativeSelectOption>
                            <NativeSelectOption value="correct">Corregir pago</NativeSelectOption>
                            <NativeSelectOption value="create">Alta</NativeSelectOption>
                          </NativeSelect>
                        </td>
                        <td className="p-2 min-w-52">
                          {row.action === "create" ? (
                            <Input
                              value={row.full_name}
                              onChange={(e) => updateRow(row.key, { full_name: e.target.value })}
                              className="h-7 text-sm"
                              aria-label="Nombre"
                              disabled={step === "saving"}
                            />
                          ) : (
                            <NativeSelect
                              size="sm"
                              className="w-full"
                              value={row.member_id ?? ""}
                              onChange={(e) =>
                                updateRow(row.key, {
                                  member_id: e.target.value ? Number(e.target.value) : null,
                                })
                              }
                              aria-label="Socio"
                              disabled={step === "saving"}
                            >
                              <NativeSelectOption value="">— Elegir socio —</NativeSelectOption>
                              {row.candidateIds.map((id) => (
                                <NativeSelectOption key={`c${id}`} value={id}>
                                  {membersById.get(id)?.full_name} ★
                                </NativeSelectOption>
                              ))}
                              {sortedMembers
                                .filter((m) => !candidates.has(m.id))
                                .map((m) => (
                                  <NativeSelectOption key={m.id} value={m.id}>
                                    {m.full_name}
                                  </NativeSelectOption>
                                ))}
                            </NativeSelect>
                          )}
                        </td>
                        <td className="p-2">
                          <NativeSelect
                            size="sm"
                            value={row.fee_amount ?? ""}
                            onChange={(e) =>
                              updateRow(row.key, {
                                fee_amount: e.target.value ? (Number(e.target.value) as FeeTier) : null,
                              })
                            }
                            aria-label="Cuota"
                            disabled={step === "saving"}
                          >
                            <NativeSelectOption value="">—</NativeSelectOption>
                            {FEE_TIERS.map((t) => (
                              <NativeSelectOption key={t} value={t}>
                                {t} €
                              </NativeSelectOption>
                            ))}
                          </NativeSelect>
                        </td>
                        <td className="p-2">
                          <Input
                            type="date"
                            value={row.paid_at}
                            onChange={(e) => updateRow(row.key, { paid_at: e.target.value })}
                            className="h-7 text-sm w-36"
                            aria-label="Fecha de pago"
                            disabled={step === "saving"}
                          />
                        </td>
                        <td className="p-2">
                          <Input
                            type="date"
                            value={row.expires_at}
                            onChange={(e) => updateRow(row.key, { expires_at: e.target.value })}
                            className="h-7 text-sm w-36"
                            aria-label="Fecha de vencimiento"
                            disabled={step === "saving"}
                          />
                        </td>
                        <td className="p-2 text-xs min-w-40" data-testid="import-row-status">
                          {row.pass ? (
                            <Badge variant="secondary">Bono {IGNORED_IMPORT_FEE} € · no se importa</Badge>
                          ) : !row.include ? (
                            row.alreadyApplied ? (
                              <Badge variant="secondary">Ya registrado</Badge>
                            ) : (
                              <span className="text-muted-foreground">Excluida</span>
                            )
                          ) : (
                            <div className="flex flex-col gap-1">
                              <span className="font-medium">
                                {ACTION_LABEL[row.action]}
                              </span>
                              {error && (
                                <span className="flex items-center gap-1 text-destructive">
                                  <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
                                  {error}
                                </span>
                              )}
                              {rowWarns.map((w) => (
                                <span key={w} className="text-yellow-600 dark:text-yellow-400">
                                  {w}
                                </span>
                              ))}
                              {!error && rowWarns.length === 0 && (
                                <CheckCircle2 className="w-4 h-4 text-green-600" aria-label="Correcta" />
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-xs text-muted-foreground">
                Se harán{" "}
                <strong className="text-foreground">{count("renew")} renovaciones</strong>,{" "}
                <strong className="text-foreground">{count("create")} altas</strong>
                {count("correct") > 0 && (
                  <>
                    {" "}y <strong className="text-foreground">{count("correct")} correcciones</strong>
                  </>
                )}{" "}
                ({included.length} de {rows.length} líneas)
                {invalidCount > 0 && (
                  <span className="text-destructive"> · {invalidCount} con errores</span>
                )}
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={busy}>
                  Cancelar
                </Button>
                <Button
                  onClick={handleSave}
                  disabled={busy || invalidCount > 0 || included.length === 0}
                >
                  {step === "saving" ? "Guardando…" : `Guardar ${included.length}`}
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
