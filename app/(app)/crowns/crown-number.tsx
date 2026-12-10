"use client";

import { useActionState, useCallback, useState } from "react";
import { Hash, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SubmitButton } from "@/components/forms/submit-button";
import { useActionToast } from "@/components/forms/use-action-toast";
import { FormError } from "@/components/forms/form-error";
import { setCrownNumberAction, type CrownFormState } from "@/lib/actions/crowns";

/**
 * Give a crown its number from the notebook, or fix it. Blank clears it.
 * Opened from the number cell: «رقم» on an unnumbered row, a pencil on a
 * numbered one. [2026-12-10]
 */
export function CrownNumber({
  caseId,
  current,
  suggested,
  patientName,
}: {
  caseId: number;
  current: number | null;
  suggested: number | null;
  patientName: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState<CrownFormState, FormData>(setCrownNumberAction, {});
  const close = useCallback(() => setOpen(false), []);
  useActionToast(state, "تم حفظ الرقم", close);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          current === null ? (
            <Button variant="outline" size="sm" className="h-9">
              <Hash className="size-3.5" />
              رقم
            </Button>
          ) : (
            <Button variant="ghost" size="icon" className="size-9" aria-label={`تعديل رقم غلاف ${patientName}`}>
              <Pencil className="size-3.5" />
            </Button>
          )
        }
      />
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>رقم الغلاف</DialogTitle>
          <DialogDescription>{patientName} — اكتبي رقمه من دفتر الأغلفة. فارغ = بلا رقم.</DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="caseId" value={caseId} />
          <div className="space-y-1.5">
            <Label htmlFor={`crn-${caseId}`}>الرقم</Label>
            <Input
              key={`${current ?? ""}-${suggested ?? ""}`}
              id={`crn-${caseId}`}
              name="crownCardNo"
              inputMode="numeric"
              defaultValue={current ?? suggested ?? ""}
              className="h-11 text-base tabular-nums"
              autoFocus
            />
          </div>
          <FormError>{state.error}</FormError>
          <SubmitButton className="h-11 w-full">حفظ</SubmitButton>
        </form>
      </DialogContent>
    </Dialog>
  );
}
