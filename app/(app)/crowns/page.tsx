import Link from "next/link";
import { Crown, Search, X } from "lucide-react";
import { crownIndex, listDoctors, nextCrownNumber, normalTreatmentSuggestions } from "@/lib/queries";
import { isCrownWork } from "@/lib/arabic";
import { formatIQD } from "@/lib/format";
import { formatDateShortY, todayISO } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyValue } from "@/components/ui/empty-value";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { NewCrown } from "./new-crown";
import { CrownNumber } from "./crown-number";

/**
 * سجل الأغلفة — the crowns notebook as a screen, columns in the notebook's
 * order. A crown is ordinary work for the doctor's share; this is only the
 * register. [2026-12-10]
 */
export default async function CrownsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const sp = await searchParams;
  const q = sp.q?.trim() || undefined;
  const rows = crownIndex(q);
  const next = nextCrownNumber();
  const doctors = listDoctors({ activeOnly: true, does: "normal" }).map((d) => ({ id: d.id, name: d.name }));
  const suggestions = normalTreatmentSuggestions(200)
    .map((t) => t.nameAr)
    .filter(isCrownWork);
  const sumRemaining = rows.reduce((a, r) => a + Math.max(0, r.remaining), 0);
  const unnumbered = rows.filter((r) => r.crownCardNo == null).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Crown className="text-muted-foreground size-6 shrink-0" />
            سجل الأغلفة
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            الغلاف ينحسب للطبيب مثل الشغل العادي — هذا السجل للترتيب والمتابعة
          </p>
        </div>
        <div data-tour="crowns-add">
          <NewCrown doctors={doctors} today={todayISO()} next={next} suggestions={suggestions} />
        </div>
      </div>

      <form method="get" className="flex flex-wrap items-center gap-2">
        <Input
          name="q"
          defaultValue={q ?? ""}
          inputMode="search"
          placeholder="ابحث بالاسم أو العمل أو الرقم"
          className="h-11 max-w-xs"
        />
        <Button type="submit" variant="outline" className="h-11">
          <Search className="size-4" />
          بحث
        </Button>
        {q ? (
          <Button variant="ghost" className="h-11" nativeButton={false} render={<Link href="/crowns" />}>
            <X className="size-4" />
            مسح البحث
          </Button>
        ) : null}
      </form>

      {rows.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          <span className="tabular-nums">{rows.length}</span> غلاف
          {unnumbered > 0 ? <>{" "}(منها <span className="tabular-nums">{unnumbered}</span> بلا رقم)</> : null}
          {" · "}مجموع الباقي{" "}
          <span className="money text-foreground font-semibold tabular-nums">{formatIQD(sumRemaining)}</span>
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="text-muted-foreground rounded-xl border border-dashed p-8 text-center text-sm">
          {q ? "لا توجد أغلفة مطابقة لبحثك." : "لا توجد أغلفة بعد. سجّلي غلافاً جديداً للبدء."}
        </div>
      ) : (
        <div data-tour="crowns-list" className="rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>الرقم</TableHead>
                <TableHead>الاسم</TableHead>
                <TableHead className="hidden md:table-cell">العمل</TableHead>
                <TableHead className="hidden text-start sm:table-cell">المبلغ الكامل</TableHead>
                <TableHead className="text-start">الواصل</TableHead>
                <TableHead className="text-start">الباقي</TableHead>
                <TableHead className="hidden lg:table-cell">التاريخ</TableHead>
                <TableHead className="hidden xl:table-cell">الطبيب</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      {r.crownCardNo != null ? (
                        <span className="font-semibold tabular-nums">{r.crownCardNo}</span>
                      ) : (
                        <EmptyValue>بلا رقم</EmptyValue>
                      )}
                      <CrownNumber
                        caseId={r.id}
                        current={r.crownCardNo}
                        suggested={next}
                        patientName={r.patientName}
                      />
                    </span>
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/patients/${r.patientId}`}
                      className="text-primary inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                    >
                      {r.patientName}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{r.treatment}</TableCell>
                  <TableCell className="money hidden text-start tabular-nums sm:table-cell">
                    {formatIQD(r.totalPrice)}
                  </TableCell>
                  <TableCell className="money text-start tabular-nums">{formatIQD(r.paid)}</TableCell>
                  <TableCell className="money text-start text-lg font-bold tabular-nums">
                    {formatIQD(r.remaining)}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap lg:table-cell">
                    <span dir="ltr" className="tabular-nums">
                      {formatDateShortY(r.openedDate)}
                    </span>
                  </TableCell>
                  <TableCell className="hidden xl:table-cell">{r.doctorName}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
