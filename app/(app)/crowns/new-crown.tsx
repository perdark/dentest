"use client";

import { useActionState, useCallback, useRef, useState } from "react";
import { Plus } from "lucide-react";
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
import { NativeSelect } from "@/components/forms/native-select";
import { SubmitButton } from "@/components/forms/submit-button";
import { useActionToast } from "@/components/forms/use-action-toast";
import { FormError } from "@/components/forms/form-error";
import { MoneySummary } from "@/components/forms/money-summary";
import { PatientPicker } from "@/components/forms/patient-picker";
import { parseAmount } from "@/lib/format";
import { createCrownCard, type CrownFormState } from "@/lib/actions/crowns";
import { EARLIEST_RECORD_DATE } from "@/lib/dates";

/**
 * «غلاف جديد» — the crowns notebook's page, field for field: الاسم، العمل،
 * المبلغ الكامل، الواصل، (الباقي محسوب)، الرقم، التاريخ، الطبيب. [2026-12-10]
 */
export function NewCrown({
  doctors,
  today,
  next,
  suggestions,
}: {
  doctors: { id: number; name: string }[];
  today: string;
  /** أكبر رقم مستخدم + 1، أو null قبل أول رقم. */
  next: number | null;
  suggestions: string[];
}) {
  const [open, setOpen] = useState(false);
  // معاينة فقط — المبالغ تُحسب على الخادم.
  const [price, setPrice] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction] = useActionState<CrownFormState, FormData>(createCrownCard, {});

  const reset = useCallback(() => {
    setPrice("");
    setPaidNow("");
  }, []);

  useActionToast(
    state,
    "تم حفظ الغلاف",
    useCallback(() => {
      setOpen(false);
      formRef.current?.reset();
      reset();
    }, [reset]),
  );

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) reset();
  }

  const total = parseAmount(price);
  const remaining = total - parseAmount(paidNow);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <Button className="h-11">
            <Plus className="size-4" />
            غلاف جديد
          </Button>
        }
      />
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>غلاف جديد</DialogTitle>
          <DialogDescription>
            ينحسب للطبيب مثل أي شغل عادي. الباقي = المبلغ الكامل − الواصل.
          </DialogDescription>
        </DialogHeader>

        <form ref={formRef} action={formAction} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <PatientPicker idPrefix="cr">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="cr-fullName">الاسم</Label>
                    <Input id="cr-fullName" name="fullName" required className="h-11" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="cr-phone">الهاتف (اختياري)</Label>
                    <Input
                      id="cr-phone"
                      name="phone"
                      type="tel"
                      inputMode="tel"
                      dir="ltr"
                      autoComplete="off"
                      className="h-11 text-start"
                      placeholder="07XXXXXXXXX"
                    />
                  </div>
                </div>
              </PatientPicker>
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="cr-work">العمل</Label>
              <Input
                id="cr-work"
                name="work"
                list="cr-work-list"
                defaultValue="تغليف"
                required
                autoComplete="off"
                className="h-11"
              />
              <datalist id="cr-work-list">
                {suggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cr-price">المبلغ الكامل (د.ع)</Label>
              <Input
                id="cr-price"
                name="price"
                inputMode="numeric"
                placeholder="0"
                required
                className="h-11 text-base tabular-nums"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cr-paidNow">الواصل (د.ع)</Label>
              <Input
                id="cr-paidNow"
                name="paidNow"
                inputMode="numeric"
                placeholder="0"
                className="h-11 text-base tabular-nums"
                value={paidNow}
                onChange={(e) => setPaidNow(e.target.value)}
              />
            </div>

            {price !== "" ? (
              <div className="sm:col-span-2">
                <MoneySummary figures={[{ label: "الباقي", amount: remaining, emphasis: true }]} />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="cr-no">الرقم</Label>
              {/* The suggestion moves on after each save; a new key rebuilds the
                  field instead of changing an uncontrolled default under it. */}
              <Input
                key={next ?? "none"}
                id="cr-no"
                name="crownCardNo"
                inputMode="numeric"
                defaultValue={next ?? ""}
                placeholder={next === null ? "آخر رقم بالدفتر + 1" : undefined}
                className="h-11 text-base tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cr-date">التاريخ</Label>
              <Input
                id="cr-date"
                name="date"
                type="date"
                defaultValue={today}
                min={EARLIEST_RECORD_DATE}
                max={today}
                className="h-11"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="cr-doctorId">الطبيب</Label>
              <NativeSelect id="cr-doctorId" name="doctorId" defaultValue={doctors[0]?.id ?? ""} required>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>

          <FormError>{state.error}</FormError>

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" className="h-11" onClick={() => handleOpenChange(false)}>
              إلغاء
            </Button>
            <SubmitButton className="h-11">حفظ الغلاف</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
