"use client";

import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type UsedNumber = {
  caseId: number;
  cardNo: number;
  seqNo: number | null;
  patientName: string;
};

/**
 * «رقم الكارت» و«تسلسل الحساب» — يُكتبان ليطابقا الكارت الورقي. [2026-12-05]
 * «رقم الحساب» رقم ثالث من الكارت الورقي، يُكتب باليد ولا يُقترح. [2026-12-06]
 * The clinic chose to allow a repeated number with a warning rather than a
 * refusal, so the warning is shown live here and nothing on the server blocks.
 */
export function SeqFields({
  idPrefix,
  defaultCardNo,
  defaultSeqNo,
  defaultAccountNo = null,
  used,
  caseId,
}: {
  idPrefix: string;
  defaultCardNo: number | null;
  defaultSeqNo: number | null;
  defaultAccountNo?: number | null;
  used: UsedNumber[];
  /** The card being edited — its own numbers are not a duplicate. */
  caseId?: number;
}) {
  const [card, setCard] = useState(defaultCardNo ? String(defaultCardNo) : "");
  const [seq, setSeq] = useState(defaultSeqNo ? String(defaultSeqNo) : "");
  const [account, setAccount] = useState(defaultAccountNo ? String(defaultAccountNo) : "");
  const others = used.filter((u) => u.caseId !== caseId);
  const cardClash = others.find((u) => card.trim() !== "" && u.cardNo === toNum(card));
  const seqClash = others.find((u) => seq.trim() !== "" && u.seqNo === toNum(seq));

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-cardNo`}>رقم الكارت</Label>
        <Input
          id={`${idPrefix}-cardNo`}
          name="implantCardNo"
          inputMode="numeric"
          value={card}
          onChange={(e) => setCard(e.target.value)}
          className="h-11 text-base tabular-nums"
        />
        {cardClash ? <Clash>الرقم مستخدم لبطاقة {cardClash.patientName}</Clash> : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-seqNo`}>تسلسل الحساب</Label>
        <Input
          id={`${idPrefix}-seqNo`}
          name="accountSeqNo"
          inputMode="numeric"
          value={seq}
          onChange={(e) => setSeq(e.target.value)}
          className="h-11 text-base tabular-nums"
        />
        {seqClash ? <Clash>التسلسل مستخدم لبطاقة {seqClash.patientName}</Clash> : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-accountNo`}>رقم الحساب</Label>
        <Input
          id={`${idPrefix}-accountNo`}
          name="accountNo"
          inputMode="numeric"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
          className="h-11 text-base tabular-nums"
        />
      </div>
    </>
  );
}

function Clash({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-1 text-sm text-amber-700 dark:text-amber-400">
      <TriangleAlert className="size-4 shrink-0" />
      {children}
    </p>
  );
}

function toNum(s: string): number {
  return Number(s.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
}
