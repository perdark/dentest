"use client";

import { useActionState, useCallback, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/forms/native-select";
import { SubmitButton } from "@/components/forms/submit-button";
import { useActionToast } from "@/components/forms/use-action-toast";
import { FormError } from "@/components/forms/form-error";
import { MoneySummary } from "@/components/forms/money-summary";
import { parseAmount } from "@/lib/format";
import { CASH_MOVE_LABELS } from "@/lib/strings";
import { addCashMovement, type CashState } from "@/lib/actions/cash";
import { EARLIEST_RECORD_DATE } from "@/lib/dates";

// «صرف حصة طبيب» يُسجَّل من شاشة الحصيلة، فلا يظهر هنا.
const MANUAL_TYPES = ["reserve", "withdrawal", "owner_draw", "adjustment"] as const;

export function CashForm({
  today,
  cashOnHand,
}: {
  today: string;
  cashOnHand: number;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [amount, setAmount] = useState("");
  const [direction, setDirection] = useState("out");
  const [state, formAction] = useActionState<CashState, FormData>(
    addCashMovement,
    {},
  );

  useActionToast(
    state,
    "تم حفظ الحركة النقدية",
    useCallback(() => {
      formRef.current?.reset();
      setAmount("");
      setDirection("out");
    }, []),
  );

  // معاينة فقط — الرصيد المعتمد يُشتق دائماً على الخادم. [D8]
  const signed = (direction === "out" ? -1 : 1) * parseAmount(amount);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Plus className="size-4" />
          حركة نقدية جديدة
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form ref={formRef} action={formAction} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="space-y-1.5">
              <Label htmlFor="cm-date">التاريخ</Label>
              <Input
                id="cm-date"
                name="moveDate"
                type="date"
                defaultValue={today}
                min={EARLIEST_RECORD_DATE}
                max={today}
                className="h-11"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cm-type">النوع</Label>
              <NativeSelect id="cm-type" name="type" defaultValue="reserve">
                {MANUAL_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {CASH_MOVE_LABELS[t]}
                  </option>
                ))}
              </NativeSelect>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cm-direction">الاتجاه</Label>
              <NativeSelect
                id="cm-direction"
                name="direction"
                value={direction}
                onChange={(e) => setDirection(e.target.value)}
              >
                <option value="out">خارج من الصندوق</option>
                <option value="in">داخل إلى الصندوق</option>
              </NativeSelect>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cm-amount">المبلغ (د.ع)</Label>
              <Input
                id="cm-amount"
                name="amount"
                inputMode="numeric"
                placeholder="0"
                required
                className="h-11 text-base tabular-nums"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="cm-note">ملاحظة (اختياري)</Label>
              <Input id="cm-note" name="note" className="h-11" autoComplete="off" />
            </div>
          </div>

          {parseAmount(amount) !== 0 ? (
            <MoneySummary
              figures={[
                { label: "نقد هذا الشهر", amount: cashOnHand },
                {
                  label: "نقد الشهر بعد الحركة",
                  amount: cashOnHand + signed,
                  emphasis: true,
                },
              ]}
            />
          ) : null}

          <FormError>{state.error}</FormError>

          <SubmitButton className="h-11 w-full sm:w-auto">حفظ الحركة</SubmitButton>
        </form>
      </CardContent>
    </Card>
  );
}
