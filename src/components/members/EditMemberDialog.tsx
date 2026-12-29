"use client";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { memberSchema, MemberInput } from "@/lib/schemas/member";
import type { Member } from "@/lib/supabase";
import type { FeeAmount } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { MemberFormFields } from "./MemberFormFields";
import { MemberPaymentHistory } from "./MemberPaymentHistory";

export function EditMemberDialog({
  member,
  onUpdated,
  size = "sm",
}: {
  member: Member;
  onUpdated: (member: Member) => void;
  /** "sm" (28px, desktop row) or "lg" (36px, mobile card — bigger tap target). */
  size?: "sm" | "lg";
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const form = useForm<MemberInput>({
    resolver: zodResolver(memberSchema),
    mode: "onBlur",
    defaultValues: {
      full_name: member.full_name,
      fee_amount: Number(member.fee_amount) as FeeAmount,
      paid_at: member.paid_at,
      expires_at: member.expires_at,
      notes: member.notes ?? "",
    },
  });

  // Reset form when member values change (e.g. after renew). Depends on the
  // values, not the object: AutoRefresh delivers new objects every minute and
  // must not wipe what the user is typing.
  const { full_name, fee_amount, paid_at, expires_at, notes } = member;
  useEffect(() => {
    form.reset({
      full_name,
      fee_amount: Number(fee_amount) as FeeAmount,
      paid_at,
      expires_at,
      notes: notes ?? "",
    });
  }, [full_name, fee_amount, paid_at, expires_at, notes, form]);

  async function onSubmit(values: MemberInput) {
    setLoading(true);
    try {
      const res = await fetch(`/api/members/${member.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast.error(typeof err?.error === "string" ? err.error : "Error al actualizar el socio");
        return;
      }
      const updated = await res.json();
      onUpdated(updated);
      toast.success("Socio actualizado correctamente");
      setOpen(false);
    } catch {
      toast.error("Error de conexión");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Editar ${member.full_name}`}
            className={
              size === "lg"
                ? "h-9 w-9 p-0 text-muted-foreground hover:text-foreground"
                : "h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            }
          >
            <Pencil className={size === "lg" ? "w-4 h-4" : "w-3.5 h-3.5"} />
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Editar socio</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <MemberFormFields form={form} autoExpiry={false} member={member} />
            <MemberPaymentHistory memberId={member.id} />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={loading}>
                {loading ? "Guardando…" : "Guardar cambios"}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
