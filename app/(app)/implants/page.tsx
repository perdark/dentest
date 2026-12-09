import Link from "next/link";
import { Search, IdCard, ArrowUp, ArrowDown, ArrowUpDown, SlidersHorizontal, X } from "lucide-react";
import {
  implantCardNumbers,
  implantIndex,
  listDoctors,
  nextImplantNumbers,
  paperCardCount,
  type ImplantFilter,
  type ImplantSort,
} from "@/lib/queries";
import { isValidISODate } from "@/lib/dates";
import { NativeSelect } from "@/components/forms/native-select";
import { Label } from "@/components/ui/label";
import { formatIQD } from "@/lib/format";
import { formatDateShortY, todayISO } from "@/lib/dates";
import { CASE_STATUS_LABELS } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyValue } from "@/components/ui/empty-value";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { NewCard } from "./new-card";
import { PaperImport } from "./paper-import";

const STATUS_VARIANT: Record<
  string,
  "default" | "secondary" | "destructive" | "outline"
> = {
  open: "default",
  completed: "secondary",
  cancelled: "destructive",
  paper: "outline",
};

type Params = Record<string, string | undefined>;

const SORTS: ImplantSort[] = ["card", "seq", "account", "name", "date", "total", "paid", "remaining"];
const STATUSES = ["open", "completed", "cancelled", "paper"] as const;
const STATUS_TEXT: Record<string, string> = { ...CASE_STATUS_LABELS, paper: "ورقي" };

function posInt(v: string | undefined): number | undefined {
  const n = Number(v);
  return v && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Turns the URL into a filter, dropping anything malformed instead of failing. */
function readFilter(sp: Params): ImplantFilter {
  return {
    q: sp.q?.trim() || undefined,
    doctorId: posInt(sp.doctor),
    status: STATUSES.find((s) => s === sp.status),
    balance: sp.balance === "debt" || sp.balance === "paid" ? sp.balance : undefined,
    from: sp.from && isValidISODate(sp.from) ? sp.from : undefined,
    to: sp.to && isValidISODate(sp.to) ? sp.to : undefined,
    cardFrom: posInt(sp.cardFrom),
    cardTo: posInt(sp.cardTo),
    sort: SORTS.find((s) => s === sp.sort) ?? "card",
    dir: sp.dir === "desc" ? "desc" : "asc",
  };
}

function hrefWith(sp: Params, patch: Params): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...sp, ...patch })) if (v) p.set(k, v);
  const qs = p.toString();
  return qs ? `/implants?${qs}` : "/implants";
}

/** A column header that sorts by its key; a second click flips the direction. */
function SortHead({
  sp,
  f,
  k,
  children,
  className,
}: {
  sp: Params;
  f: ImplantFilter;
  k: ImplantSort;
  children: React.ReactNode;
  className?: string;
}) {
  const active = f.sort === k;
  const nextDir = active && f.dir === "asc" ? "desc" : "asc";
  const Icon = !active ? ArrowUpDown : f.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead className={className} aria-sort={active ? (f.dir === "asc" ? "ascending" : "descending") : undefined}>
      <Link
        href={hrefWith(sp, { sort: k, dir: nextDir })}
        scroll={false}
        className={`inline-flex min-h-11 items-center gap-1 hover:underline ${active ? "text-foreground font-semibold" : ""}`}
      >
        {children}
        <Icon className={`size-3.5 shrink-0 ${active ? "" : "opacity-40"}`} />
      </Link>
    </TableHead>
  );
}

export default async function ImplantsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const sp = await searchParams;
  const f = readFilter(sp);
  const rows = implantIndex(f);
  const allDoctors = listDoctors({ does: "implant" });
  const doctors = allDoctors
    .filter((d) => d.isActive)
    .map((d) => ({ id: d.id, name: d.name }));
  const advancedOn = Boolean(f.doctorId || f.status || f.balance || f.from || f.to || f.cardFrom || f.cardTo);
  const anyFilter = advancedOn || Boolean(f.q);
  const sumRemaining = rows.reduce((a, r) => a + Math.max(0, r.remaining), 0);
  const paperShown = rows.filter((r) => r.paper).length;
  const paperLoaded = paperCardCount();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold"><IdCard className="text-muted-foreground size-6 shrink-0" />سجل الزراعة</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            اضغط على عنوان أي عمود للترتيب حسبه
          </p>
        </div>
        <div data-tour="implants-add" className="flex flex-wrap gap-2">
          <PaperImport loaded={paperLoaded} />
          <NewCard
            doctors={doctors}
            today={todayISO()}
            next={nextImplantNumbers()}
            used={implantCardNumbers()}
          />
        </div>
      </div>

      <form method="get" data-tour="implants-search" className="space-y-3">
        {/* الترتيب الحالي يبقى بعد البحث أو الفلترة. */}
        <input type="hidden" name="sort" value={f.sort} />
        <input type="hidden" name="dir" value={f.dir} />
        <div className="flex flex-wrap items-center gap-2">
          <Input
            name="q"
            defaultValue={f.q ?? ""}
            inputMode="search"
            placeholder="ابحث بالاسم أو رقم الكارت أو التسلسل أو رقم الحساب"
            className="h-11 max-w-xs"
          />
          <Button type="submit" variant="outline" className="h-11">
            <Search className="size-4" />
            بحث
          </Button>
          {anyFilter ? (
            <Button
              variant="ghost"
              className="h-11"
              nativeButton={false}
              render={<Link href={hrefWith({}, { sort: sp.sort, dir: sp.dir })} />}
            >
              <X className="size-4" />
              مسح الفلاتر
            </Button>
          ) : null}
        </div>

        <details open={advancedOn} className="group rounded-xl ring-1 ring-foreground/10">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-medium">
            <SlidersHorizontal className="text-muted-foreground size-4" />
            فلاتر متقدمة
            {advancedOn ? <Badge variant="secondary">مفعّلة</Badge> : null}
          </summary>
          <div className="grid grid-cols-1 gap-3 border-t p-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor="f-doctor">الطبيب</Label>
              <NativeSelect id="f-doctor" name="doctor" defaultValue={f.doctorId ?? ""}>
                <option value="">الكل</option>
                {allDoctors.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="f-status">الحالة</Label>
              <NativeSelect id="f-status" name="status" defaultValue={f.status ?? ""}>
                <option value="">الكل</option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>{STATUS_TEXT[s] ?? s}</option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="f-balance">الحساب</Label>
              <NativeSelect id="f-balance" name="balance" defaultValue={f.balance ?? ""}>
                <option value="">الكل</option>
                <option value="debt">عليه متبقي</option>
                <option value="paid">مسدَّد بالكامل</option>
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label>رقم الكارت</Label>
              <div className="flex items-center gap-2">
                <Input name="cardFrom" inputMode="numeric" placeholder="من" defaultValue={f.cardFrom ?? ""} className="h-11 tabular-nums" aria-label="رقم الكارت من" />
                <Input name="cardTo" inputMode="numeric" placeholder="إلى" defaultValue={f.cardTo ?? ""} className="h-11 tabular-nums" aria-label="رقم الكارت إلى" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="f-from">من تاريخ</Label>
              <Input id="f-from" name="from" type="date" defaultValue={f.from ?? ""} className="h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="f-to">إلى تاريخ</Label>
              <Input id="f-to" name="to" type="date" defaultValue={f.to ?? ""} className="h-11" />
            </div>
            <div className="flex items-end sm:col-span-2">
              <Button type="submit" className="h-11">تطبيق الفلاتر</Button>
            </div>
          </div>
        </details>
      </form>

      {rows.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          <span className="tabular-nums">{rows.length}</span> بطاقة
          {paperShown > 0 ? <>{" "}(منها <span className="tabular-nums">{paperShown}</span> ورقية)</> : null}
          {" · "}مجموع المتبقي <span className="money text-foreground font-semibold tabular-nums">{formatIQD(sumRemaining)}</span>
        </p>
      ) : null}

      {rows.length === 0 ? (
        <div className="text-muted-foreground rounded-xl border border-dashed p-8 text-center text-sm">
          {anyFilter
            ? "لا توجد بطاقات مطابقة لبحثك."
            : "لا توجد بطاقات زراعة بعد. أنشئ بطاقة جديدة للبدء."}
        </div>
      ) : (
        <div
          data-tour="implants-list"
          className="rounded-xl ring-1 ring-foreground/10"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <SortHead sp={sp} f={f} k="card">رقم الكارت</SortHead>
                <SortHead sp={sp} f={f} k="seq" className="hidden md:table-cell">تسلسل الحساب</SortHead>
                <SortHead sp={sp} f={f} k="account" className="hidden md:table-cell">رقم الحساب</SortHead>
                <SortHead sp={sp} f={f} k="name">المريض</SortHead>
                <TableHead className="hidden 2xl:table-cell">الطبيب</TableHead>
                <SortHead sp={sp} f={f} k="total" className="hidden text-start sm:table-cell">الإجمالي</SortHead>
                <SortHead sp={sp} f={f} k="paid" className="text-start">المدفوع</SortHead>
                <SortHead sp={sp} f={f} k="remaining" className="text-start">المتبقي</SortHead>
                <TableHead>الحالة</TableHead>
                <SortHead sp={sp} f={f} k="date" className="hidden lg:table-cell">التاريخ</SortHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} className={r.paper ? "text-muted-foreground" : undefined}>
                  <TableCell className="font-semibold tabular-nums">
                    {r.implantCardNo ?? <EmptyValue>بلا رقم</EmptyValue>}
                  </TableCell>
                  <TableCell className="hidden tabular-nums md:table-cell">
                    {r.accountSeqNo ?? <EmptyValue>—</EmptyValue>}
                  </TableCell>
                  <TableCell className="hidden tabular-nums md:table-cell">
                    {r.accountNo ?? <EmptyValue>—</EmptyValue>}
                  </TableCell>
                  <TableCell>
                    {r.paper ? (
                      <span className="inline-flex min-h-11 items-center">{r.patientName}</span>
                    ) : (
                      <Link
                        href={`/implants/${r.id}`}
                        className="text-primary inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                      >
                        {r.patientName}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="hidden 2xl:table-cell">{r.doctorName}</TableCell>
                  {/* الكارت الورقي بلا مبالغ: الدفتر القديم ما سجّلها. */}
                  <TableCell className="money hidden text-start tabular-nums sm:table-cell">
                    {r.paper ? <EmptyValue>—</EmptyValue> : formatIQD(r.totalPrice)}
                  </TableCell>
                  <TableCell className="money text-start tabular-nums">
                    {r.paper ? <EmptyValue>—</EmptyValue> : formatIQD(r.paid)}
                  </TableCell>
                  {/* «المتبقي» هو العمود الذي يُقرأ من هذا الجدول، فيكبر عن جيرانه. */}
                  <TableCell className="money text-start text-lg font-bold tabular-nums">
                    {r.paper ? <EmptyValue>—</EmptyValue> : formatIQD(r.remaining)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[r.status] ?? "outline"}>
                      {STATUS_TEXT[r.status] ?? r.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap lg:table-cell">
                    {r.paper ? null : (
                      <span dir="ltr" className="tabular-nums">
                        {formatDateShortY(r.openedDate)}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
