"use client";

import { useActionState, useCallback, useState } from "react";
import { FileUp } from "lucide-react";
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
import { importPaperArchiveAction, type PaperImportState } from "@/lib/actions/implants";

/**
 * «استيراد السجل الورقي» — loads the clinic's paper implant register (cards
 * 1–825) from the file the owner sends, so «سجل الزراعة» runs from card 1 to
 * the last. Safe to run again with a corrected file. [2026-12-09]
 */
export function PaperImport({ loaded }: { loaded: number }) {
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState<PaperImportState, FormData>(importPaperArchiveAction, {});
  const close = useCallback(() => setOpen(false), []);
  useActionToast(state, (s) => s.message ?? "تم الاستيراد", close);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="outline" className="h-11">
            <FileUp className="size-4" />
            {loaded > 0 ? "تحديث السجل الورقي" : "استيراد السجل الورقي"}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>السجل الورقي للزراعة</DialogTitle>
          <DialogDescription>
            {loaded > 0
              ? `محمّل ${loaded} كارت ورقي. اختاري ملف أحدث إذا انطوكِ واحد.`
              : "اختاري ملف السجل الورقي اللي وصلك. الكارتات القديمة تطلع بالسجل كـ«ورقي» بلا مبالغ، والبطاقات اللي بيها رقم البرنامج تاخذ رقمها الورقي إذا الاسم يطابق."}
          </DialogDescription>
        </DialogHeader>
        <form action={formAction} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="paper-file">الملف</Label>
            <Input id="paper-file" name="file" type="file" accept=".json,application/json" className="h-11" required />
          </div>
          <FormError>{state.error}</FormError>
          <SubmitButton className="h-11 w-full">استيراد</SubmitButton>
        </form>
      </DialogContent>
    </Dialog>
  );
}
