import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, sqlite } from "@/lib/db";
import {
  auditLog,
  cases,
  cashMovements,
  counters,
  expenses,
  monthlySettlements,
  payments,
  settings,
  xrayFilms,
  type Settings,
} from "@/lib/db/schema";

/** Read the single settings row, creating a bare one if missing. */
export function getSettings(): Settings {
  let row = db.select().from(settings).where(eq(settings.id, 1)).get();
  if (!row) {
    db.insert(settings).values({ id: 1 }).onConflictDoNothing().run();
    row = db.select().from(settings).where(eq(settings.id, 1)).get()!;
  }
  return row;
}

/** Atomically allocate the next value of a named counter. */
export const nextCounter = sqlite.transaction((name: string): number => {
  db.insert(counters).values({ name, value: 0 }).onConflictDoNothing().run();
  db.update(counters)
    .set({ value: sql`${counters.value} + 1` })
    .where(eq(counters.name, name))
    .run();
  return db.select().from(counters).where(eq(counters.name, name)).get()!.value;
}) as unknown as (name: string) => number;

/**
 * The last numbers of the clinic's paper implant register, before Zuha:
 * folder «825==مهند عامر عباس/321==تسلسل الحساب». The app continues the
 * paper's numbering, it does not start its own. [قرار العيادة 2026-12-06]
 */
export const PAPER_LAST_CARD_NO = 825;
export const PAPER_LAST_SEQ_NO = 321;

/**
 * The numbers a new implant card is offered: the largest in use + 1, never
 * below the paper register's last numbers — so the first card is 826 / 322
 * and a deleted card's number is offered again. Until 2026-12-05 they came
 * from a counter that started at 1, and the clinic wrote the real number into
 * the patient's name («فلان \ 843») because the card showed 33.
 */
export function nextImplantNumbers(): { implantCardNo: number; accountSeqNo: number } {
  const row = db
    .select({
      card: sql<number>`coalesce(max(${cases.implantCardNo}), 0)`,
      seq: sql<number>`coalesce(max(${cases.accountSeqNo}), 0)`,
    })
    .from(cases)
    .get();
  return {
    implantCardNo: Math.max(row?.card ?? 0, PAPER_LAST_CARD_NO) + 1,
    accountSeqNo: Math.max(row?.seq ?? 0, PAPER_LAST_SEQ_NO) + 1,
  };
}

/** True if a settlement for this period has been closed. */
export function isPeriodClosed(period: string): boolean {
  const row = db
    .select({ id: monthlySettlements.id })
    .from(monthlySettlements)
    .where(and(eq(monthlySettlements.period, period), eq(monthlySettlements.status, "closed")))
    .get();
  return !!row;
}

/** Demote any closed settlement in a period to "stale". [D4] */
export function markPeriodStale(period: string): void {
  db.update(monthlySettlements)
    .set({ status: "stale", updatedAt: Date.now() })
    .where(and(eq(monthlySettlements.period, period), eq(monthlySettlements.status, "closed")))
    .run();
}

export interface AuditEntry {
  entity: string;
  entityId?: number;
  action: "insert" | "update" | "delete";
  before?: unknown;
  after?: unknown;
  period?: string;
  note?: string;
  /**
   * Whether hitting a closed period should mark that month's settlement stale.
   * Defaults to true and must stay true for anything that moves clinic money.
   *
   * The one exception is lab entries: that money is tracked outside the payout
   * entirely, so a lab bill recorded late against a closed month changes no
   * doctor's share and must not ask the clinic to re-open a settled month.
   * The audit row is still written and still flagged `hitClosedPeriod`. [D4]
   */
  markStale?: boolean;
}

/**
 * Record an edit in the audit log; if it touches a closed period, flag it and
 * mark that period's settlement stale. Returns true if a closed period was hit.
 * [D4] Call from any payment/expense create/update/delete.
 */
export function recordEdit(e: AuditEntry): boolean {
  const closed = e.period ? isPeriodClosed(e.period) : false;
  db.insert(auditLog)
    .values({
      entity: e.entity,
      entityId: e.entityId,
      action: e.action,
      beforeJson: e.before === undefined ? null : JSON.stringify(e.before),
      afterJson: e.after === undefined ? null : JSON.stringify(e.after),
      period: e.period ?? null,
      hitClosedPeriod: closed,
      note: e.note ?? null,
    })
    .run();
  if (closed && e.period && e.markStale !== false) markPeriodStale(e.period);
  return closed;
}

/**
 * Cash on hand [D8] = opening balance + all payments (refunds are negative)
 * + كل أسعار أفلام الأشعة − all expenses + signed cash movements
 * (reserves/withdrawals/payouts are negative). Pure derivation; the system
 * never moves money itself.
 *
 * الفيلم ليس له سطر دفعة: هو بيع نقدي مدفوع بتاريخه، فسعره نقدٌ في الدرج تماماً
 * كأي دفعة. إغفاله هنا كان سيُظهر الصندوق أقلّ مما فيه كل يوم تُصوَّر فيه صورة.
 * [قرار العيادة 2026-08-25][D9]
 */
export function cashOnHand(): number {
  const s = getSettings();
  // «بداية حساب النقد»: the opening balance is the drawer on that morning, so
  // only records dated from that day on are added to it. Old payments typed in
  // from the paper notebooks are history, not cash in the drawer. [2026-10-28]
  const from = s.cashStartDate;
  const since = (column: typeof payments.paidDate | typeof xrayFilms.filmDate | typeof expenses.expenseDate | typeof cashMovements.moveDate) =>
    from ? sql`${column} >= ${from}` : sql`1 = 1`;
  const pay =
    db
      .select({ v: sql<number>`coalesce(sum(${payments.amount}),0)` })
      .from(payments)
      .where(since(payments.paidDate))
      .get()?.v ?? 0;
  const films =
    db
      .select({ v: sql<number>`coalesce(sum(${xrayFilms.price}),0)` })
      .from(xrayFilms)
      .where(since(xrayFilms.filmDate))
      .get()?.v ?? 0;
  const exp =
    db
      .select({ v: sql<number>`coalesce(sum(${expenses.amount}),0)` })
      .from(expenses)
      .where(since(expenses.expenseDate))
      .get()?.v ?? 0;
  const mov =
    db
      .select({ v: sql<number>`coalesce(sum(${cashMovements.amount}),0)` })
      .from(cashMovements)
      .where(since(cashMovements.moveDate))
      .get()?.v ?? 0;
  return s.openingCashBalance + pay + films - exp + mov;
}

/**
 * «نقد الشهر»: what came into the drawer in one month and what left it —
 * payments (refunds negative) + film prices − expenses + signed cash movements,
 * all dated in that month. The clinic empties the drawer itself, so a running
 * all-time balance («النقد المتوفر») only ever grew and meant nothing to them;
 * the month is the figure they count. [قرار المالك 2026-12-08]
 */
export function cashForPeriod(period: string): number {
  const inMonth = (column: typeof payments.paidDate | typeof xrayFilms.filmDate | typeof expenses.expenseDate | typeof cashMovements.moveDate) =>
    sql`substr(${column}, 1, 7) = ${period}`;
  const one = (q: { get: () => { v: number } | undefined }) => q.get()?.v ?? 0;
  const pay = one(db.select({ v: sql<number>`coalesce(sum(${payments.amount}),0)` }).from(payments).where(inMonth(payments.paidDate)));
  const films = one(db.select({ v: sql<number>`coalesce(sum(${xrayFilms.price}),0)` }).from(xrayFilms).where(inMonth(xrayFilms.filmDate)));
  const exp = one(db.select({ v: sql<number>`coalesce(sum(${expenses.amount}),0)` }).from(expenses).where(inMonth(expenses.expenseDate)));
  const mov = one(db.select({ v: sql<number>`coalesce(sum(${cashMovements.amount}),0)` }).from(cashMovements).where(inMonth(cashMovements.moveDate)));
  return pay + films - exp + mov;
}
