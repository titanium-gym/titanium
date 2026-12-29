"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCheck,
  ChevronDown,
  CircleDashed,
  PencilLine,
  RefreshCw,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { BONO_FEE, IGNORED_IMPORT_FEE } from "@/lib/constants";
import { formatDate } from "@/lib/utils/date";
import {
  REVIEW_AMOUNTS,
  type Evaluation,
  type Outcome,
  type ReviewAmount,
  type ReviewRow,
} from "@/lib/utils/import-review";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

/** What a row shows: its evaluated outcome, or why it has none. */
export type RowState = Outcome | "excluded" | "stale";

interface StateStyle {
  label: string;
  icon: LucideIcon;
  /** Left bar colour. */
  bar: string;
  /** Badge / icon chip colours. */
  chip: string;
  muted?: boolean;
}

// Colour always comes with an icon and a label, so the state reads without it.
export const STATE_STYLE: Record<RowState, StateStyle> = {
  renew: { label: "Renovación", icon: RefreshCw, bar: "border-l-emerald-500", chip: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  create: { label: "Alta nueva", icon: UserPlus, bar: "border-l-sky-500", chip: "bg-sky-500/15 text-sky-600 dark:text-sky-400" },
  correct: { label: "Corrección", icon: PencilLine, bar: "border-l-violet-500", chip: "bg-violet-500/15 text-violet-600 dark:text-violet-400" },
  error: { label: "Error", icon: AlertTriangle, bar: "border-l-destructive", chip: "bg-destructive/15 text-destructive" },
  pass: { label: `${IGNORED_IMPORT_FEE} € · no se importa`, icon: Ban, bar: "border-l-muted-foreground/40", chip: "bg-muted text-muted-foreground", muted: true },
  applied: { label: "Ya registrado", icon: CheckCheck, bar: "border-l-muted-foreground/40", chip: "bg-muted text-muted-foreground", muted: true },
  excluded: { label: "Excluida", icon: Ban, bar: "border-l-muted-foreground/40", chip: "bg-muted text-muted-foreground", muted: true },
  stale: { label: "Sin comprobar", icon: CircleDashed, bar: "border-l-muted-foreground border-dashed", chip: "bg-muted text-foreground" },
};

export function rowState(row: ReviewRow, evaluation: Evaluation, dirty: boolean): RowState {
  if (dirty) return "stale";
  if (!row.include) return "excluded";
  return evaluation.outcome;
}

export interface ReviewViewProps {
  rows: ReviewRow[];
  evaluations: Evaluation[];
  dirty: ReadonlySet<number>;
  /** Keys shown under the active filter. */
  visible: ReadonlySet<number>;
  disabled: boolean;
  onChange: (key: number, patch: Partial<ReviewRow>) => void;
}

function StateBadge({ state, short }: { state: RowState; short?: boolean }) {
  const s = STATE_STYLE[state];
  const Icon = s.icon;
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap", s.chip)}
      data-testid="import-row-state"
      data-state={state}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {short && state === "pass" ? `${IGNORED_IMPORT_FEE} €` : s.label}
    </span>
  );
}

function Notes({ evaluation, state }: { evaluation: Evaluation; state: RowState }) {
  if (state === "stale" || state === "excluded") return null;
  return (
    <>
      {evaluation.errors.map((e) => (
        <p key={e} className="text-xs text-destructive mt-1">{e}</p>
      ))}
      {evaluation.warnings.map((w) => (
        <p key={w} className="text-xs text-amber-600 dark:text-amber-400 mt-1 flex gap-1">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
          {w}
        </p>
      ))}
    </>
  );
}

/** The reader's own remark on the line, shown whatever the check says. */
function ReaderNote({ row }: { row: ReviewRow }) {
  if (!row.note) return null;
  return (
    <p className="mt-1 text-xs text-muted-foreground" data-testid="import-row-note">
      Nota de lectura: {row.note}
    </p>
  );
}

function AmountSelect({ row, disabled, onChange, className }: { row: ReviewRow; disabled: boolean; onChange: ReviewViewProps["onChange"]; className?: string }) {
  return (
    <NativeSelect
      className={className}
      value={row.amount ?? ""}
      onChange={(e) =>
        onChange(row.key, { amount: e.target.value ? (Number(e.target.value) as ReviewAmount) : null })
      }
      aria-label="Importe"
      aria-invalid={row.amount === null}
      disabled={disabled}
    >
      <NativeSelectOption value="">—</NativeSelectOption>
      {REVIEW_AMOUNTS.map((a) => (
        <NativeSelectOption key={a} value={a}>
          {a === BONO_FEE ? `${a} € (bono)` : a === IGNORED_IMPORT_FEE ? `${a} € (no se importa)` : `${a} €`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** Controls only some rows need: pick among homonyms, and correction vs second payment. */
function RowExtras({ row, evaluation, disabled, onChange }: { row: ReviewRow; evaluation: Evaluation; disabled: boolean; onChange: ReviewViewProps["onChange"] }) {
  return (
    <>
      {evaluation.homonyms.length > 0 && (
        <NativeSelect
          className="w-full mt-2"
          value={row.member_id ?? ""}
          onChange={(e) => onChange(row.key, { member_id: e.target.value ? Number(e.target.value) : null })}
          aria-label="Socio"
          disabled={disabled}
        >
          <NativeSelectOption value="">— ¿Cuál de ellos? —</NativeSelectOption>
          {evaluation.homonyms.map((m) => (
            <NativeSelectOption key={m.id} value={m.id}>
              {m.full_name} · {m.expires_at ? `vence ${formatDate(m.expires_at)}` : "bono"}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {evaluation.canBeNewPayment && (
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={row.newPayment}
            onChange={(e) => onChange(row.key, { newPayment: e.target.checked })}
            disabled={disabled}
          />
          Es un pago nuevo, no una corrección
        </label>
      )}
    </>
  );
}

function IncludeToggle({
  row,
  disabled,
  onChange,
  compact = false,
}: {
  row: ReviewRow;
  disabled: boolean;
  onChange: ReviewViewProps["onChange"];
  /** Checkbox only; the column header names it. */
  compact?: boolean;
}) {
  return (
    <label className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", compact && "h-8 justify-center")}>
      <input
        type="checkbox"
        checked={row.include}
        onChange={(e) => onChange(row.key, { include: e.target.checked })}
        aria-label={`Importar ${row.full_name}`}
        disabled={disabled}
        className={cn(compact && "size-4")}
      />
      {!compact && "Importar"}
    </label>
  );
}

function shortDate(iso: string): string {
  return iso ? formatDate(iso).slice(0, 5) : "sin fecha";
}

/** Phone: one line per row, tap to edit. */
export function ReviewList({ rows, evaluations, dirty, visible, disabled, onChange }: ReviewViewProps) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="flex flex-col gap-2" data-testid="import-review-list">
      {rows.map((row, i) => {
        if (!visible.has(row.key)) return null;
        const e = evaluations[i];
        const state = rowState(row, e, dirty.has(row.key));
        const s = STATE_STYLE[state];
        const Icon = s.icon;
        const isOpen = open === row.key;
        const firstNote = state === "stale" ? "Pulsa Comprobar" : (e.errors[0] ?? e.warnings[0]);
        return (
          <li
            key={row.key}
            data-testid="import-row"
            className={cn(
              "rounded-lg border border-l-4 bg-card",
              s.bar,
              state === "error" && "bg-destructive/5",
              s.muted && !isOpen && "opacity-60"
            )}
          >
            <button
              type="button"
              className="flex w-full items-center gap-3 px-3 py-2.5 text-left"
              onClick={() => setOpen(isOpen ? null : row.key)}
              aria-expanded={isOpen}
            >
              <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md", s.chip)} title={s.label}>
                <Icon className="w-4 h-4" aria-label={s.label} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{row.full_name || "Sin nombre"}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {shortDate(row.paid_at)}
                  {e.expires_at && state !== "stale" && !s.muted && <> → vence {shortDate(e.expires_at)}</>}
                  {row.amount === BONO_FEE && state !== "stale" && !s.muted && <> · bono</>}
                  {s.muted && <> · {s.label}</>}
                  {firstNote && !s.muted && (
                    <>
                      {" · "}
                      <span className={state === "error" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}>
                        {firstNote}
                      </span>
                    </>
                  )}
                </span>
              </span>
              <span className="text-[15px] font-semibold tabular-nums">{row.amount !== null ? `${row.amount} €` : "—"}</span>
              <ChevronDown className={cn("w-4 h-4 text-muted-foreground transition-transform", isOpen && "rotate-180")} aria-hidden="true" />
            </button>

            {isOpen && (
              <div className="border-t px-3 pb-3 pt-2.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <StateBadge state={state} />
                  <IncludeToggle row={row} disabled={disabled} onChange={onChange} />
                </div>
                <Input
                  value={row.full_name}
                  onChange={(ev) => onChange(row.key, { full_name: ev.target.value })}
                  className="h-10 text-base"
                  aria-label="Nombre y apellidos"
                  disabled={disabled}
                />
                <div className="mt-2 grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-2">
                  <Input
                    type="date"
                    value={row.paid_at}
                    onChange={(ev) => onChange(row.key, { paid_at: ev.target.value })}
                    className="h-10 text-base"
                    aria-label="Fecha de pago"
                    disabled={disabled}
                  />
                  <AmountSelect row={row} disabled={disabled} onChange={onChange} className="w-full [&_select]:h-10 [&_select]:text-base" />
                </div>
                <RowExtras row={row} evaluation={e} disabled={disabled} onChange={onChange} />
                <Notes evaluation={e} state={state} />
                <ReaderNote row={row} />
                {state !== "stale" && e.expires_at && !s.muted && (
                  <p className="mt-1 text-xs text-muted-foreground">Vencimiento: {formatDate(e.expires_at)}</p>
                )}
                <p className="mt-2 text-xs text-muted-foreground">Leído: «{row.raw_text}»</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Desktop: every field editable in its row. */
export function ReviewTable({ rows, evaluations, dirty, visible, disabled, onChange }: ReviewViewProps) {
  return (
    <table className="w-full min-w-[660px] border-separate border-spacing-y-1.5 text-sm" data-testid="import-review-table">
      <thead>
        <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
          <th className="px-2 font-medium w-28">Resultado</th>
          <th className="px-2 font-medium min-w-44">Nombre y apellidos</th>
          <th className="px-2 font-medium w-36">Fecha</th>
          <th className="px-2 font-medium w-24">Importe</th>
          <th className="px-2 font-medium w-22">Vence</th>
          <th className="px-2 font-medium w-14 text-center">Importar</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => {
          if (!visible.has(row.key)) return null;
          const e = evaluations[i];
          const state = rowState(row, e, dirty.has(row.key));
          const s = STATE_STYLE[state];
          const cell = cn("border-y bg-card px-2 py-1.5 align-top", state === "error" && "bg-destructive/5");
          return (
            <tr key={row.key} data-testid="import-row" className={cn(s.muted && "opacity-60")} title={`Leído: «${row.raw_text}»`}>
              <td className={cn(cell, "rounded-l-lg border-l-4 pt-2.5", s.bar)}>
                <StateBadge state={state} short />
              </td>
              <td className={cell}>
                <Input
                  value={row.full_name}
                  onChange={(ev) => onChange(row.key, { full_name: ev.target.value })}
                  className="h-8"
                  aria-label="Nombre y apellidos"
                  disabled={disabled}
                />
                <RowExtras row={row} evaluation={e} disabled={disabled} onChange={onChange} />
                <Notes evaluation={e} state={state} />
                <ReaderNote row={row} />
              </td>
              <td className={cell}>
                <Input
                  type="date"
                  value={row.paid_at}
                  onChange={(ev) => onChange(row.key, { paid_at: ev.target.value })}
                  className="h-8"
                  aria-label="Fecha de pago"
                  disabled={disabled}
                />
              </td>
              <td className={cell}>
                <AmountSelect row={row} disabled={disabled} onChange={onChange} className="w-full" />
              </td>
              <td className={cn(cell, "pt-3 text-xs text-muted-foreground whitespace-nowrap")}>
                {state === "stale" || s.muted || !e.expires_at ? "—" : formatDate(e.expires_at)}
              </td>
              <td className={cn(cell, "rounded-r-lg border-r pt-2.5")}>
                <IncludeToggle row={row} disabled={disabled} onChange={onChange} compact />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
