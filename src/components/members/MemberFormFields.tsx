"use client";

import { useEffect, useRef } from "react";
import { UseFormReturn } from "react-hook-form";
import { MemberInput } from "@/lib/schemas/member";
import type { Member } from "@/lib/supabase";
import { BONO_FEE, type FeeAmount } from "@/lib/constants";
import { formatDate, nextMonthSameDay, todayISO } from "@/lib/utils/date";
import { convertFee, feeTiersFor, hasFeeRunning, isBono } from "@/lib/utils/fees";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

interface MemberFormFieldsProps {
  form: UseFormReturn<MemberInput>;
  /** When true, expires_at auto-updates when paid_at changes */
  autoExpiry?: boolean;
  /** The member being edited, if any. */
  member?: Member;
}

export function MemberFormFields({ form, autoExpiry = true, member }: MemberFormFieldsProps) {
  const paidAt = form.watch("paid_at");
  const bono = isBono(form.watch("fee_amount"));
  const wasBono = member !== undefined && member.expires_at === null;
  const feeRunning = member !== undefined && hasFeeRunning(member.expires_at, todayISO());
  // Leaving a bono starts a monthly fee, so its expiry follows the payment date.
  const followsPaidAt = !bono && (autoExpiry || wasBono);
  // Clearing a date input empties the field: keep the date the fee was chosen for.
  const lastPaidAt = useRef(paidAt);

  useEffect(() => {
    if (followsPaidAt && paidAt) {
      form.setValue("expires_at", nextMonthSameDay(paidAt), {
        shouldValidate: true,
      });
    }
  }, [paidAt, followsPaidAt, form]);

  function handlePaidAtChange(next: string) {
    const previous = form.getValues("paid_at") || lastPaidAt.current;
    const fee = form.getValues("fee_amount");
    if (previous) lastPaidAt.current = previous;
    // Same tier at the fee of the new date (30 → 35, 35 → 40 from 2027 on).
    if (fee && previous && next) {
      form.setValue("fee_amount", convertFee(fee, previous, next) as FeeAmount, { shouldValidate: true });
    }
    form.setValue("paid_at", next, { shouldDirty: true });
  }

  function handleBonoChange(checked: boolean) {
    form.clearErrors(["fee_amount", "paid_at", "expires_at"]);
    if (member && checked === wasBono) {
      // Back to what is stored: undo the changes the switch made.
      form.setValue("fee_amount", Number(member.fee_amount) as FeeAmount);
      form.setValue("paid_at", member.paid_at);
      form.setValue("expires_at", member.expires_at);
      return;
    }
    // On an existing member the switch is a payment made now, not on the old date.
    const date = member ? todayISO() : form.getValues("paid_at") || todayISO();
    form.setValue("paid_at", date);
    form.setValue("fee_amount", (checked ? BONO_FEE : undefined) as FeeAmount);
    form.setValue("expires_at", checked ? null : nextMonthSameDay(date));
  }

  return (
    <>
      <FormField
        control={form.control}
        name="full_name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Nombre completo *</FormLabel>
            <FormControl>
              <Input placeholder="Juan García López" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <div>
        <label className="flex w-fit items-center gap-2 text-sm font-medium">
          <Checkbox checked={bono} onCheckedChange={handleBonoChange} disabled={feeRunning} />
          Bono de {BONO_FEE} € (no caduca)
        </label>
        {feeRunning && (
          <p className="mt-1 text-xs text-muted-foreground">
            No disponible: tiene la cuota en vigor hasta el {formatDate(member!.expires_at!)}
          </p>
        )}
      </div>
      {!bono && <FormField
        control={form.control}
        name="fee_amount"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Cuota (€) *</FormLabel>
            <Select
              onValueChange={(v) => field.onChange(Number(v))}
              value={field.value?.toString() ?? null}
            >
              <FormControl>
                <SelectTrigger>
                  <SelectValue placeholder="Selecciona cuota" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {feeTiersFor(paidAt || todayISO()).map((t) => (
                  <SelectItem key={t} value={String(t)}>
                    {t} €
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />}
      <div className="grid grid-cols-2 gap-3">
        <FormField
          control={form.control}
          name="paid_at"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Fecha de pago *</FormLabel>
              <FormControl>
                <Input type="date" {...field} onChange={(e) => handlePaidAtChange(e.target.value)} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {!bono && <FormField
          control={form.control}
          name="expires_at"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Vencimiento</FormLabel>
              <FormControl>
                <Input type="date" {...field} value={field.value ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />}
      </div>
      <FormField
        control={form.control}
        name="notes"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Notas</FormLabel>
            <FormControl>
              <Textarea
                placeholder="Observaciones, notas de pago…"
                className="resize-none"
                rows={2}
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  );
}
