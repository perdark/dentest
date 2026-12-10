import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, sqlite } from "@/lib/db";
import {
  patients,
  cases,
  payments,
  appointments,
  cashMovements,
  treatmentTypes,
  expenses,
  settings,
  doctors,
  auditLog,
  counters,
  monthlySettlements,
  labEntries,
  xrayFilms,
  caseTeeth,
  assistants,
  assistantSettlements,
  paperCards,
} from "@/lib/db/schema";
import { isValidToothCode, type Surface } from "@/lib/db/teeth";
import { recordEdit, nextImplantNumbers, PAPER_LAST_CARD_NO } from "@/lib/server-utils";
import { isValidISODate, isRecordableDate, monthOf, todayISO } from "@/lib/dates";
import { ORTHO_BUCKET, XRAY_BUCKET } from "@/lib/strings";
import { isPaymentPhrase, normalizeArabic } from "@/lib/arabic";

function atomicMutation<TArgs extends unknown[], TResult>(
  mutation: (...args: TArgs) => TResult,
): (...args: TArgs) => TResult {
  return sqlite.transaction(mutation) as unknown as (...args: TArgs) => TResult;
}

// ── Patients ────────────────────────────────────────────────────────────────
/**
 * The chronic-condition flags as the column stores them.
 *
 * An empty tick-list is stored as NULL, not as `[]`: "nothing recorded" and
 * "asked and clear" are the same thing to the clinic, and one representation
 * keeps every reader (chips, warnings, filters) on a single check.
 */
function serializeMedicalFlags(flags: string[] | undefined): string | null {
  return flags && flags.length > 0 ? JSON.stringify(flags) : null;
}

export const createPatient = atomicMutation((input: {
  fullName: string;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
  medicalFlags?: string[];
  medicalNotes?: string | null;
  doctorId?: number | null;
}): number => {
  const res = db
    .insert(patients)
    .values({
      fullName: input.fullName.trim(),
      phone: input.phone?.trim() || null,
      address: input.address?.trim() || null,
      notes: input.notes?.trim() || null,
      medicalFlags: serializeMedicalFlags(input.medicalFlags),
      medicalNotes: input.medicalNotes?.trim() || null,
      doctorId: input.doctorId ?? null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "patients", entityId: id, action: "insert", after: input });
  return id;
});

export const updatePatient = atomicMutation((
  id: number,
  fields: Partial<{
    fullName: string;
    phone: string | null;
    address: string | null;
    notes: string | null;
    medicalFlags: string[];
    medicalNotes: string | null;
    doctorId: number | null;
  }>,
): void => {
  const before = db.select().from(patients).where(eq(patients.id, id)).get();
  const { medicalFlags, ...rest } = fields;
  db.update(patients)
    .set(
      medicalFlags === undefined
        ? rest
        : { ...rest, medicalFlags: serializeMedicalFlags(medicalFlags) },
    )
    .where(eq(patients.id, id))
    .run();
  recordEdit({ entity: "patients", entityId: id, action: "update", before, after: fields });
});

/**
 * Match only an explicit exact name+phone identity; blank phones always create.
 *
 * The medical fields ride along only when a new record is created. A quick
 * walk-in form must never quietly overwrite the health history someone already
 * took the time to fill in on the patient's file.
 */
export const findOrCreatePatient = atomicMutation((input: {
  fullName: string;
  phone?: string | null;
  address?: string | null;
  medicalFlags?: string[];
  medicalNotes?: string | null;
}): number => {
  const name = input.fullName.trim();
  const phone = input.phone?.trim() || null;
  if (phone) {
    const existing = db
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.fullName, name), eq(patients.phone, phone)))
      .get();
    if (existing) return existing.id;
  }
  return createPatient(input);
});

// ── Treatment types ─────────────────────────────────────────────────────────
/**
 * أنواع العلاج تُكتب باليد في الدفتر اليومي (قرار العيادة 2026-08-19).
 *
 * الاسم الذي تكتبه السكرتيرة إمّا يطابق نوعاً موجوداً فيُستعمل، أو يكون جديداً
 * فيُضاف إلى القائمة ويُقترح في المرات القادمة. لا قائمة مغلقة يديرها أحد.
 *
 * The guard that makes this safe is the bucket: only a `normal` type can be
 * reached or created this way. Typing a name that already belongs to an
 * implant / ortho / X-ray type is refused with the same message the closed
 * select used to make impossible, so free text can never clone a specially
 * settled treatment into the normal bucket and bypass D9.
 */
export type TreatmentTypeFailure =
  | "empty_name"
  | "implant_record"
  | "ortho_record"
  | "xray_record"
  | "payment_record";

export type TreatmentTypeResult =
  | { ok: true; id: number; created: boolean }
  | { ok: false; reason: TreatmentTypeFailure };

export function treatmentTypeFailureMessage(reason: TreatmentTypeFailure): string {
  const messages = {
    empty_name: "اكتب اسم العلاج",
    implant_record: "تُفتح حالات الزراعة من سجل الزراعة لإكمال بيانات البطاقة",
    ortho_record: "تُفتح حالات التقويم من سجل التقويم لإكمال بيانات الحالة",
    xray_record: "تُسجَّل الأشعة من سجل الأشعة — دخلها للعيادة لا للطبيب",
    payment_record:
      "هذا مبلغ على حساب سابق وليس علاجاً — سجّله من «د. عدي ← توصيل مبلغ» أو «استلام مبلغ»",
  } satisfies Record<TreatmentTypeFailure, string>;
  return messages[reason];
}

/**
 * Other ways the clinic writes the names of the specially settled treatments,
 * in folded form (`normalizeArabic`). The registered names themselves —
 * «زراعة», «تقويم», the X-ray types — are matched without being listed here.
 * «زراعه» reached the normal bucket five times in October 2026 because only
 * the exact spelling was refused. [2026-10-28]
 */
const RESERVED_ALIASES: Record<string, "implant" | "ortho"> = {
  "زرعه": "implant",
  "زرع": "implant",
  "زراعات": "implant",
  "زرعات": "implant",
  "زراعه سن": "implant",
  "زراعه اسنان": "implant",
  "زراعه الاسنان": "implant",
  "تقويم اسنان": "ortho",
  "تقويم الاسنان": "ortho",
};

/** «  حشوة   مؤقتة » → «حشوة مؤقتة» — one written form per treatment. */
function normalizeTreatmentName(nameAr: string): string {
  return nameAr.trim().replace(/\s+/g, " ");
}

/**
 * Resolve a typed treatment name to a treatment type id, creating it if new.
 *
 * The lookup deliberately spans INACTIVE types too: a name that was switched
 * off must not come back as a second row with the same wording, which would
 * split one treatment's history across two ids. A retyped inactive normal type
 * is switched back on instead — the secretary typing it is the clinic using it.
 */
export const findOrCreateTreatmentType = atomicMutation((
  nameAr: string,
): TreatmentTypeResult => {
  const name = normalizeTreatmentName(nameAr);
  if (!name) return { ok: false, reason: "empty_name" };
  const folded = normalizeArabic(name);

  if (isPaymentPhrase(folded)) return { ok: false, reason: "payment_record" };

  // Matching is on the written name — what the secretary typed, folded so that
  // «زراعه» is «زراعة». No keyword sniffing for treatments: «تنظيف تقويمي» is
  // a perfectly ordinary treatment and must be allowed, while «تقويم» itself is
  // caught because it IS the row. The special buckets are checked first, so an
  // old normal row spelled like one of them («زراعه», created before this
  // guard) is refused too instead of being reused. [2026-10-28]
  const allTypes = db.select().from(treatmentTypes).all();
  const alias = RESERVED_ALIASES[folded];
  if (alias === "implant") return { ok: false, reason: "implant_record" };
  if (alias === "ortho") return { ok: false, reason: "ortho_record" };
  for (const t of allTypes) {
    if (t.settlementBucket === "normal" && !t.isImplant && !t.isOrtho) continue;
    if (normalizeArabic(t.nameAr) !== folded) continue;
    if (t.isImplant || t.settlementBucket === "implant") {
      return { ok: false, reason: "implant_record" };
    }
    if (t.isOrtho || t.settlementBucket === ORTHO_BUCKET) {
      return { ok: false, reason: "ortho_record" };
    }
    if (t.settlementBucket === XRAY_BUCKET) return { ok: false, reason: "xray_record" };
  }

  // The exact spelling wins; failing that, the same word spelled another way
  // («حشوه» for «حشوة») reuses the oldest row rather than adding a near twin.
  const existing =
    db
      .select()
      .from(treatmentTypes)
      .where(sql`lower(trim(${treatmentTypes.nameAr})) = lower(${name})`)
      .get() ??
    allTypes
      .filter((t) => normalizeArabic(t.nameAr) === folded)
      .sort((a, b) => a.id - b.id)[0];

  if (existing) {
    if (existing.isImplant || existing.settlementBucket === "implant") {
      return { ok: false, reason: "implant_record" };
    }
    if (existing.isOrtho || existing.settlementBucket === ORTHO_BUCKET) {
      return { ok: false, reason: "ortho_record" };
    }
    if (existing.settlementBucket === XRAY_BUCKET) {
      return { ok: false, reason: "xray_record" };
    }
    if (!existing.isActive) {
      db.update(treatmentTypes)
        .set({ isActive: true })
        .where(eq(treatmentTypes.id, existing.id))
        .run();
      recordEdit({
        entity: "treatment_types",
        entityId: existing.id,
        action: "update",
        before: { isActive: false },
        after: { isActive: true },
        note: "treatment retyped in the daily entry",
      });
    }
    return { ok: true, id: existing.id, created: false };
  }

  // `key` is an internal handle only (the seeded types own the readable ones).
  // The timestamp can repeat inside one millisecond, and the column is unique,
  // so the first free suffix is taken rather than risking a failed write.
  let key = `custom_${Date.now()}`;
  for (let n = 2; db.select({ id: treatmentTypes.id }).from(treatmentTypes).where(eq(treatmentTypes.key, key)).get(); n++) {
    key = `custom_${Date.now()}_${n}`;
  }

  const values = {
    key,
    nameAr: name,
    nameEn: name,
    settlementBucket: "normal" as const,
    isImplant: false,
    isOrtho: false,
    isActive: true,
    // After every seeded type: a typed name is newer than the clinic's staples,
    // and the suggestion list orders by real usage anyway.
    sortOrder: 100,
  };
  const res = db.insert(treatmentTypes).values(values).run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "treatment_types", entityId: id, action: "insert", after: values });
  return { ok: true, id, created: true };
});

// ── Cases ───────────────────────────────────────────────────────────────────
export interface NewCaseInput {
  patientId: number;
  doctorId: number;
  treatmentTypeId: number;
  openedDate: string; // YYYY-MM-DD
  listPrice: number;
  discount: number;
  totalPrice: number;
  device?: string | null;
  address?: string | null;
  labCost?: number;
  /** المقدمة المتفق عليها (التقويم) — تُسدَّد لاحقاً على دفعات. [2026-08-25] */
  downPaymentAgreed?: number;
  notes?: string | null;
  /** Implants only: typed to match the paper card; absent = next free. */
  implantCardNo?: number | null;
  accountSeqNo?: number | null;
  /** Implants only: «رقم الحساب» from the paper card, typed; never allocated. */
  accountNo?: number | null;
  /** Ordinary cases only: «الرقم» from the crowns notebook. [2026-12-10] */
  crownCardNo?: number | null;
}

export type TreatmentCourse = "implant" | "ortho" | "ordinary";

function treatmentCourse(treatmentTypeId: number): TreatmentCourse | null {
  const type = db
    .select({ isImplant: treatmentTypes.isImplant, isOrtho: treatmentTypes.isOrtho })
    .from(treatmentTypes)
    .where(eq(treatmentTypes.id, treatmentTypeId))
    .get();
  if (!type) return null;
  if (type.isImplant) return "implant";
  if (type.isOrtho) return "ortho";
  return "ordinary";
}

/**
 * حالة تقويم مفتوحة السعر — قرار العيادة 2026-08-19.
 *
 * التقويم لم يعد له «إجمالي متفق عليه»: تُفتح الحالة بمقدمة، ثم تُسعَّر كل جلسة
 * عند الزيارة. `totalPrice === 0` هو العلامة التي تميّز هذه الحالات، وهي أيضاً
 * ما يحمي الحالات القديمة: حالة تقويم قديمة لها إجمالي محفوظ تبقى محكومة بسقفها.
 *
 * The bucket is read from the treatment type rather than the `isOrtho` flag so
 * this sits on the same fact the settlement uses to split money per doctor.
 */
function isOpenEndedOrtho(treatmentTypeId: number, totalPrice: number): boolean {
  if (totalPrice !== 0) return false;
  const type = db
    .select({ bucket: treatmentTypes.settlementBucket })
    .from(treatmentTypes)
    .where(eq(treatmentTypes.id, treatmentTypeId))
    .get();
  return type?.bucket === ORTHO_BUCKET;
}

function validSeq(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}

/** Create a case; allocate implant card + account numbers if it's an implant. */
export const createCase = atomicMutation((input: NewCaseInput): number => {
  // 🔴 Throws rather than returning a result: every caller already validates
  // the date it passes, so reaching here with a bad one is a bug in a new
  // caller, not a mistyped form. `recordEdit` below stamps the audit period
  // from this date and `createCaseWithPayment` hands it to the first payment,
  // so a case opened in 2099 takes its money out of the month's books with
  // it. [2026-09-22]
  if (!isRecordableDate(input.openedDate)) {
    throw new Error(`Case opened date is not recordable: ${input.openedDate}`);
  }
  const tt = db.select().from(treatmentTypes).where(eq(treatmentTypes.id, input.treatmentTypeId)).get();
  let implantCardNo: number | null = null;
  let accountSeqNo: number | null = null;
  if (tt?.isImplant) {
    // يكتبهما المستخدم ليطابقا الكارت الورقي؛ الغائب يأخذ «أكبر رقم + 1». [2026-12-05]
    const next = nextImplantNumbers();
    implantCardNo = validSeq(input.implantCardNo) ? input.implantCardNo : next.implantCardNo;
    accountSeqNo = validSeq(input.accountSeqNo) ? input.accountSeqNo : next.accountSeqNo;
  }
  // رقم دفتر الأغلفة: للحالة العادية وحدها، ولا يتكرّر. المستدعي يتحقق قبلها
  // ليعطي رسالة؛ الوصول إلى هنا برقم مأخوذ خطأ في المستدعي. [2026-12-10]
  const crownCardNo =
    tt && !tt.isImplant && !tt.isOrtho && validSeq(input.crownCardNo) ? input.crownCardNo : null;
  if (crownCardNo !== null && crownNumberOwner(crownCardNo) !== null) {
    throw new Error(`Crown card number already used: ${crownCardNo}`);
  }
  const res = db
    .insert(cases)
    .values({
      patientId: input.patientId,
      doctorId: input.doctorId,
      treatmentTypeId: input.treatmentTypeId,
      openedDate: input.openedDate,
      listPrice: input.listPrice,
      discount: input.discount,
      totalPrice: input.totalPrice,
      labCost: input.labCost ?? 0,
      downPaymentAgreed: input.downPaymentAgreed ?? 0,
      device: input.device ?? null,
      addressSnapshot: input.address ?? null,
      notes: input.notes ?? null,
      implantCardNo,
      accountSeqNo,
      accountNo: tt?.isImplant && validSeq(input.accountNo) ? input.accountNo : null,
      crownCardNo,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "cases", entityId: id, action: "insert", after: input, period: monthOf(input.openedDate) });
  return id;
});

/**
 * One time: give each implant card the paper number its patient's name
 * carries. Until 2026-12-05 the app numbered cards from 1, so the secretary
 * typed the clinic's number after a backslash — «فلان \ 843» on
 * card 33. Only numbers above the paper register (826+) are card numbers; a
 * smaller one («\ 736», «\ 481») is the patient's old card from before Zuha
 * and stays in the name. The number moves to the card and leaves the name.
 *
 * Runs once per database (marker row in `counters`): after it, a number typed
 * into a name is the clinic's business, not an instruction. A patient with no
 * implant card (a «\ 837» typed on a patient who has none) or more than one is left alone.
 * No money moves, so no period is passed and no month goes stale. [2026-12-06]
 */
const PAPER_ADOPTED_MARKER = "paper_card_numbers_adopted";

export function paperCardNumberIn(name: string): number | null {
  const ascii = name
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  const found = [...ascii.matchAll(/[\\/]\s*(\d+)/g)]
    .map((m) => Number(m[1]))
    .filter((n) => n > PAPER_LAST_CARD_NO);
  return found.length === 1 ? found[0] : null;
}

function stripPaperCardNumber(name: string, no: number): string {
  const digits = `(?:${String(no)}|${String(no).replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)))})`;
  return name
    .replace(new RegExp(`\\s*[\\\\/]\\s*${digits}(?!\\d)`), "")
    .replace(/\s+/g, " ")
    .trim();
}

export const adoptPaperCardNumbers = atomicMutation((): number => {
  const done = db.select().from(counters).where(eq(counters.name, PAPER_ADOPTED_MARKER)).get();
  if (done && done.value > 0) return 0;

  const rows = db
    .select({
      caseId: cases.id,
      cardNo: cases.implantCardNo,
      patientId: patients.id,
      fullName: patients.fullName,
    })
    .from(cases)
    .innerJoin(patients, eq(cases.patientId, patients.id))
    .where(sql`${cases.implantCardNo} is not null`)
    .all();
  const cardsPerPatient = new Map<number, number>();
  for (const r of rows) cardsPerPatient.set(r.patientId, (cardsPerPatient.get(r.patientId) ?? 0) + 1);

  let moved = 0;
  for (const r of rows) {
    const paper = paperCardNumberIn(r.fullName);
    if (paper == null || cardsPerPatient.get(r.patientId) !== 1) continue;
    if ((r.cardNo ?? 0) > PAPER_LAST_CARD_NO) continue;
    db.update(cases).set({ implantCardNo: paper, updatedAt: Date.now() }).where(eq(cases.id, r.caseId)).run();
    recordEdit({
      entity: "cases",
      entityId: r.caseId,
      action: "update",
      before: { implantCardNo: r.cardNo },
      after: { implantCardNo: paper },
      note: "رقم الكارت الورقي من اسم المريض",
    });
    const fullName = stripPaperCardNumber(r.fullName, paper);
    if (fullName && fullName !== r.fullName) {
      db.update(patients).set({ fullName }).where(eq(patients.id, r.patientId)).run();
      recordEdit({
        entity: "patients",
        entityId: r.patientId,
        action: "update",
        before: { fullName: r.fullName },
        after: { fullName },
        note: "رقم الكارت انتقل إلى بطاقة الزراعة",
      });
    }
    moved++;
  }

  db.insert(counters)
    .values({ name: PAPER_ADOPTED_MARKER, value: 1 })
    .onConflictDoUpdate({ target: counters.name, set: { value: 1 } })
    .run();
  return moved;
});

/**
 * One time: remove the demo records still in the clinic's database. The demo
 * was loaded on 2026-08-15 (`settings.demoDataAt`) and the clinic started
 * entering real work on top of it without «مسح السجلات» — so the invented
 * patients, cases, payments, appointments and cash movements that survived
 * were counted as the clinic's own. [قرار المالك 2026-12-08]
 *
 * A demo row is one created within the demo load (`seedDemoData` runs in one
 * transaction, minutes at most before it stamps `demoDataAt`). A demo patient
 * or case that real work was later attached to is kept, with everything on it.
 * Months that lose a payment are marked stale, like any edit to a closed month.
 * Returns what was removed, or null when there is no demo stamp.
 */
export const removeDemoLeftovers = atomicMutation((): Record<string, number> | null => {
  const at = db.select({ v: settings.demoDataAt }).from(settings).where(eq(settings.id, 1)).get()?.v;
  if (at == null) return null;
  const from = at - 10 * 60_000;
  const to = at + 1_000;
  const inDemo = (t: string) => `${t}.created_at between ${from} and ${to}`;
  const notDemo = (t: string) => `(${t}.created_at is null or ${t}.created_at not between ${from} and ${to})`;
  const run = (q: string) => sqlite.prepare(q).run().changes;
  const all = <T,>(q: string) => sqlite.prepare(q).all() as T[];

  // Demo cases nothing real hangs off, then demo patients likewise.
  run(`create temp table if not exists demo_cases (id integer primary key)`);
  run(`create temp table if not exists demo_patients (id integer primary key)`);
  run(`delete from demo_cases`);
  run(`delete from demo_patients`);
  run(`insert into demo_cases select c.id from cases c where ${inDemo("c")}
       and not exists (select 1 from payments p where p.case_id = c.id and ${notDemo("p")})
       and not exists (select 1 from case_teeth t where t.case_id = c.id and ${notDemo("t")})`);
  run(`insert into demo_patients select pa.id from patients pa where ${inDemo("pa")}
       and not exists (select 1 from cases c where c.patient_id = pa.id and c.id not in (select id from demo_cases))
       and not exists (select 1 from appointments a where a.patient_id = pa.id and ${notDemo("a")})
       and not exists (select 1 from lab_entries l where l.patient_id = pa.id and ${notDemo("l")})`);
  // A demo case kept because its patient is real stays too.
  run(`delete from demo_cases where id in (select c.id from cases c where c.patient_id not in (select id from demo_patients))`);

  const periods = all<{ m: string }>(
    `select distinct substr(paid_date, 1, 7) m from payments where case_id in (select id from demo_cases)
     union select distinct substr(move_date, 1, 7) from cash_movements cm where ${inDemo("cm")}`,
  ).map((r) => r.m);
  const removed = {
    payments: run(`delete from payments where case_id in (select id from demo_cases)`),
    caseTeeth: run(`delete from case_teeth where case_id in (select id from demo_cases)`),
    appointments: run(`delete from appointments where patient_id in (select id from demo_patients)`),
    cases: run(`delete from cases where id in (select id from demo_cases)`),
    patients: run(`delete from patients where id in (select id from demo_patients)`),
    cashMovements: run(`delete from cash_movements where ${inDemo("cash_movements")}`),
    labEntries: run(`delete from lab_entries where ${inDemo("lab_entries")} and patient_id is null`),
    xrayFilms: run(`delete from xray_films where ${inDemo("xray_films")}`),
    expenses: run(`delete from expenses where ${inDemo("expenses")}`),
  };
  run(`drop table demo_cases`);
  run(`drop table demo_patients`);

  for (const period of periods) {
    recordEdit({ entity: "settings", entityId: 1, action: "delete", period, note: "حذف بيانات التجربة من هذا الشهر" });
  }
  db.update(settings).set({ demoDataAt: null, updatedAt: Date.now() }).where(eq(settings.id, 1)).run();
  recordEdit({
    entity: "settings",
    entityId: 1,
    action: "delete",
    before: { demoDataAt: at },
    after: removed,
    note: "حذف بيانات التجربة المتبقية منذ 2026-08-15",
  });
  return removed;
});

// ── Paper implant register (سجل الزراعة الورقي) [2026-12-09] ────────────────
export interface PaperCardRow {
  no: number;
  name: string;
  seq?: number | null;
}

export interface PaperImportResult {
  imported: number;
  /** App cards given their paper number (and sequence when the paper had one). */
  fixed: { caseId: number; from: number | null; to: number; seq: number | null }[];
}

/** Names compared as the clinic writes them: folded, no spaces, ظ/ض and ؤ/و alike. */
function foldName(name: string): string {
  return normalizeArabic(name.replace(/[\\/].*$/, ""))
    .replace(/ظ/g, "ض")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, "");
}

/** Same person: equal, or one name is the other with more of the lineage written. */
function sameName(a: string, b: string): boolean {
  const x = foldName(a);
  const y = foldName(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(y) || y.startsWith(x);
}

/**
 * Load the clinic's paper implant register (cards 1–825, name and account
 * sequence only — the paper never held amounts) and give the app's cards that
 * still carry an app number their paper one. It comes from a file the owner
 * brings, not from the repo, which is public.
 *
 * An app card (number ≤ 825) is fixed only when the paper agrees by name:
 *  1. the number typed in the patient's name («فلان \ 676») is a paper card of
 *     the same name, or else
 *  2. exactly one paper card carries the patient's name.
 * The number must not be on another card already. A card the paper already
 * agrees with is left alone, so this can run again. A paper sequence replaces
 * an app-assigned one (equal to the old app card number). Nothing moves money.
 */
export const importPaperArchive = atomicMutation((rows: PaperCardRow[]): PaperImportResult => {
  const clean = new Map<number, { name: string; seq: number | null }>();
  for (const r of rows) {
    const no = Number(r.no);
    const name = String(r.name ?? "").trim().slice(0, 200);
    const seq = r.seq == null ? null : Number(r.seq);
    if (!Number.isSafeInteger(no) || no < 1 || no > PAPER_LAST_CARD_NO || !name) continue;
    clean.set(no, { name, seq: seq != null && Number.isSafeInteger(seq) && seq > 0 ? seq : null });
  }
  const now = Date.now();
  for (const [cardNo, v] of clean) {
    db.insert(paperCards)
      .values({ cardNo, name: v.name, seqNo: v.seq, importedAt: now })
      .onConflictDoUpdate({ target: paperCards.cardNo, set: { name: v.name, seqNo: v.seq, importedAt: now } })
      .run();
  }
  const paper = db.select().from(paperCards).all();
  const byNo = new Map(paper.map((p) => [p.cardNo, p]));

  const appCards = db
    .select({
      caseId: cases.id,
      cardNo: cases.implantCardNo,
      seqNo: cases.accountSeqNo,
      patientId: patients.id,
      fullName: patients.fullName,
    })
    .from(cases)
    .innerJoin(patients, eq(cases.patientId, patients.id))
    .where(sql`${cases.implantCardNo} is not null`)
    .orderBy(cases.implantCardNo, cases.id)
    .all();
  const used = new Map<number, number>();
  for (const c of appCards) if (c.cardNo != null) used.set(c.cardNo, (used.get(c.cardNo) ?? 0) + 1);

  const fixed: PaperImportResult["fixed"] = [];
  for (const c of appCards) {
    if (c.cardNo == null || c.cardNo > PAPER_LAST_CARD_NO) continue;
    const own = byNo.get(c.cardNo);
    if (own && sameName(own.name, c.fullName)) continue; // already its paper number
    const typed = [...c.fullName.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).matchAll(/[\\/]\s*(\d+)/g)]
      .map((m) => Number(m[1]))
      .filter((n) => n >= 1 && n <= PAPER_LAST_CARD_NO);
    let target = typed.map((n) => byNo.get(n)).find((p) => p && sameName(p.name, c.fullName));
    if (!target) {
      const named = paper.filter((p) => sameName(p.name, c.fullName));
      if (named.length === 1) target = named[0];
    }
    if (!target || (used.get(target.cardNo) ?? 0) > 0) continue;

    // An app-assigned sequence (equal to the old app card number) is not the
    // clinic's: the paper's replaces it, or it is cleared for the clerk to type.
    const appSeq = c.seqNo == null || c.seqNo === c.cardNo;
    const seq = appSeq ? target.seqNo : c.seqNo;
    db.update(cases)
      .set({ implantCardNo: target.cardNo, accountSeqNo: seq, updatedAt: now })
      .where(eq(cases.id, c.caseId))
      .run();
    recordEdit({
      entity: "cases",
      entityId: c.caseId,
      action: "update",
      before: { implantCardNo: c.cardNo, accountSeqNo: c.seqNo },
      after: { implantCardNo: target.cardNo, accountSeqNo: seq },
      note: "رقم الكارت من السجل الورقي",
    });
    used.set(c.cardNo, (used.get(c.cardNo) ?? 1) - 1);
    used.set(target.cardNo, 1);
    // The paper number now lives on the card; a «\ NNN» for it leaves the name.
    const stripped = c.fullName
      .replace(new RegExp(`\\s*[\\\\/]\\s*${target.cardNo}(?!\\d)`), "")
      .replace(/\s+/g, " ")
      .trim();
    if (stripped && stripped !== c.fullName) {
      db.update(patients).set({ fullName: stripped }).where(eq(patients.id, c.patientId)).run();
      recordEdit({
        entity: "patients",
        entityId: c.patientId,
        action: "update",
        before: { fullName: c.fullName },
        after: { fullName: stripped },
        note: "رقم الكارت انتقل إلى بطاقة الزراعة",
      });
    }
    fixed.push({ caseId: c.caseId, from: c.cardNo, to: target.cardNo, seq });
  }
  recordEdit({
    entity: "settings",
    entityId: 1,
    action: "insert",
    after: { paperCards: clean.size, fixed: fixed.length },
    note: "استيراد السجل الورقي للزراعة",
  });
  return { imported: clean.size, fixed };
});

export const updateCaseMeta = atomicMutation((
  caseId: number,
  fields: Partial<{
    status: "open" | "completed" | "cancelled";
    listPrice: number;
    discount: number;
    totalPrice: number;
    device: string | null;
    addressSnapshot: string | null;
    labCost: number;
    downPaymentAgreed: number;
    hasComplaint: boolean;
    complaintNote: string | null;
    nextAppointment: string | null;
    notes: string | null;
    implantCardNo: number;
    accountSeqNo: number;
    /** null clears it: unlike the two allocated numbers it may be blank. */
    accountNo: number | null;
  }>,
  expectedCourse?: TreatmentCourse,
): boolean => {
  const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!before) return false;
  if (expectedCourse && treatmentCourse(before.treatmentTypeId) !== expectedCourse) {
    return false;
  }
  if (fields.implantCardNo !== undefined && !validSeq(fields.implantCardNo)) return false;
  if (fields.accountSeqNo !== undefined && !validSeq(fields.accountSeqNo)) return false;
  if (fields.accountNo != null && !validSeq(fields.accountNo)) return false;
  if (fields.totalPrice !== undefined) {
    const paid =
      db
        .select({ value: sql<number>`coalesce(sum(${payments.amount}), 0)` })
        .from(payments)
        .where(eq(payments.caseId, caseId))
        .get()?.value ?? 0;
    if (fields.totalPrice < Math.max(0, paid)) return false;
  }
  // المقدمة المتفق عليها لا تنزل تحت ما قُبض منها فعلاً، وإلا صار «المتبقي من
  // المقدمة» بالسالب وقرأته العيادة ديناً على نفسها. [2026-08-25]
  if (fields.downPaymentAgreed !== undefined) {
    if (!Number.isSafeInteger(fields.downPaymentAgreed) || fields.downPaymentAgreed < 0) {
      return false;
    }
    if (fields.downPaymentAgreed < downPaymentCollected(caseId)) return false;
  }
  db.update(cases).set({ ...fields, updatedAt: Date.now() }).where(eq(cases.id, caseId)).run();
  recordEdit({
    entity: "cases",
    entityId: caseId,
    action: "update",
    before,
    after: fields,
    period: before ? monthOf(before.openedDate) : undefined,
  });
  return true;
});

// ── Payments ────────────────────────────────────────────────────────────────
export interface NewPaymentInput {
  caseId: number;
  amount: number;
  kind?: "down_payment" | "session" | "refund" | "adjustment";
  paidDate: string;
  note?: string | null;
  expectedCourse?: TreatmentCourse;
  /**
   * Ortho only: the doctor who did this visit. Ortho is worked by the owner
   * and the ortho doctor together — the owner alone took every old down
   * payment and some sessions, the rest are hers at her %. Absent = the
   * case's doctor. Refused on any other course. [قرار العيادة 2026-11-04]
   */
  doctorId?: number;
}

/**
 * May `doctorId` be credited with a payment on an ortho case? Only a doctor
 * who does ortho — the select offers no one else, and the server says so too.
 * The doctor already on the payment stays allowed, so an edit that only fixes
 * the amount never fails on a doctor switched off since.
 */
function orthoPaymentDoctorAllowed(doctorId: number, current?: number): boolean {
  if (!Number.isSafeInteger(doctorId) || doctorId <= 0) return false;
  if (doctorId === current) return true;
  const d = db.select().from(doctors).where(eq(doctors.id, doctorId)).get();
  return !!d && d.isActive && d.doesOrtho;
}

/** ما قُبض فعلاً من المقدمة على هذه الحالة (المقدمة وحدها، لا الجلسات). */
function downPaymentCollected(caseId: number): number {
  return (
    db
      .select({ value: sql<number>`coalesce(sum(${payments.amount}), 0)` })
      .from(payments)
      .where(and(eq(payments.caseId, caseId), eq(payments.kind, "down_payment")))
      .get()?.value ?? 0
  );
}

export type PaymentFailure =
  | "not_found"
  | "case_cancelled"
  | "invalid_amount"
  | "invalid_date"
  | "future_date"
  | "wrong_course"
  | "invalid_doctor"
  | "exceeds_remaining"
  | "exceeds_down_payment"
  | "refund_exceeds_paid";

export type PaymentResult =
  | { ok: true; paymentId: number; amount: number; remaining: number }
  | { ok: false; reason: PaymentFailure };

export function paymentFailureMessage(reason: PaymentFailure): string {
  const messages = {
    not_found: "لم يتم العثور على الحالة.",
    case_cancelled: "لا يمكن إضافة دفعة على حالة ملغاة.",
    invalid_amount: "أدخل مبلغاً صحيحاً أكبر من صفر.",
    invalid_date: "التاريخ غير صحيح.",
    future_date: "لا يمكن تسجيل دفعة بتاريخ لاحق لليوم — تحقّق من السنة.",
    wrong_course: "الحالة لا تنتمي إلى سجل العلاج المطلوب.",
    invalid_doctor: "اختر طبيب تقويم صحيحاً.",
    exceeds_remaining: "المبلغ أكبر من الرصيد المتبقي.",
    exceeds_down_payment: "المبلغ أكبر من المتبقي من المقدمة المتفق عليها.",
    refund_exceeds_paid: "مبلغ الاسترجاع أكبر من صافي المبالغ المدفوعة.",
  } satisfies Record<PaymentFailure, string>;
  return messages[reason];
}

function insertPayment(
  input: NewPaymentInput & { doctorId: number },
  amount: number,
): number {
  const res = db
    .insert(payments)
    .values({
      caseId: input.caseId,
      doctorId: input.doctorId,
      amount,
      kind: input.kind ?? "session",
      paidDate: input.paidDate,
      note: input.note ?? null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({
    entity: "payments",
    entityId: id,
    action: "insert",
    after: {
      caseId: input.caseId,
      doctorId: input.doctorId,
      amount,
      kind: input.kind ?? "session",
      paidDate: input.paidDate,
      note: input.note ?? null,
    },
    period: monthOf(input.paidDate),
  });
  return id;
}

/**
 * Record one collection/refund with all case invariants inside one transaction.
 * The credited doctor is derived from the case — except on ortho, where each
 * visit names its own doctor (`input.doctorId`, checked here). [2026-11-04]
 */
export const recordCasePayment = sqlite.transaction(
  (input: NewPaymentInput): PaymentResult => {
    // صفر مقبول لـ«جلسة» وحدها: جلسة مجانية — المريض حضر والعيادة لم تأخذ
    // شيئاً. تُسجَّل سطراً بصفر كي تظهر في الدفتر وملف المريض، ولا تغيّر أي
    // مجموع ولا حصة. المقدمة والاسترجاع بصفر لا معنى لهما. [قرار العيادة 2026-10-22]
    const kindIn = input.kind ?? "session";
    const minAmount = kindIn === "session" ? 0 : 1;
    if (!Number.isSafeInteger(input.amount) || input.amount < minAmount) {
      return { ok: false, reason: "invalid_amount" };
    }
    if (!isValidISODate(input.paidDate)) {
      return { ok: false, reason: "invalid_date" };
    }
    // A payment cannot have happened tomorrow. Separated from the calendar
    // check so the message can name the real mistake — a mistyped year, which
    // is what this catches. See `isRecordableDate`. [2026-09-22]
    if (!isRecordableDate(input.paidDate)) {
      return { ok: false, reason: "future_date" };
    }

    const treatmentCase = db.select().from(cases).where(eq(cases.id, input.caseId)).get();
    if (!treatmentCase) return { ok: false, reason: "not_found" };
    if (
      input.expectedCourse &&
      treatmentCourse(treatmentCase.treatmentTypeId) !== input.expectedCourse
    ) {
      return { ok: false, reason: "wrong_course" };
    }
    let creditedDoctorId = treatmentCase.doctorId;
    if (input.doctorId !== undefined && input.doctorId !== treatmentCase.doctorId) {
      if (
        treatmentCourse(treatmentCase.treatmentTypeId) !== "ortho" ||
        !orthoPaymentDoctorAllowed(input.doctorId)
      ) {
        return { ok: false, reason: "invalid_doctor" };
      }
      creditedDoctorId = input.doctorId;
    }

    const paid =
      db
        .select({ value: sql<number>`coalesce(sum(${payments.amount}), 0)` })
        .from(payments)
        .where(eq(payments.caseId, input.caseId))
        .get()?.value ?? 0;
    const kind = input.kind ?? "session";

    if (kind === "refund") {
      if (input.amount > Math.max(0, paid)) {
        return { ok: false, reason: "refund_exceeds_paid" };
      }
    } else {
      // A finished treatment can still carry a balance the clinic is chasing —
      // "completed" means the dental work is done, not that the account is
      // settled. Only a cancelled case refuses money. [A4]
      if (treatmentCase.status === "cancelled") {
        return { ok: false, reason: "case_cancelled" };
      }
      // حالة التقويم المفتوحة لا سقف لها: كل جلسة بمبلغها، فلا «متبقٍ» يُتجاوز.
      // [2026-08-19] The refund guard above still applies to it in full.
      const openEndedOrtho = isOpenEndedOrtho(
        treatmentCase.treatmentTypeId,
        treatmentCase.totalPrice,
      );
      if (
        !openEndedOrtho &&
        input.amount > Math.max(0, treatmentCase.totalPrice - paid)
      ) {
        return { ok: false, reason: "exceeds_remaining" };
      }
      // المقدمة وحدها لها سقفها: هي مبلغ متفق عليه يُسدَّد على دفعات، فدفعة
      // مقدمة تتجاوز ما بقي منه ليست مقدمة — هي جلسة أُدخلت في الحقل الخطأ.
      // الجلسات تبقى بلا سقف. [قرار العيادة 2026-08-25]
      if (
        kind === "down_payment" &&
        openEndedOrtho &&
        treatmentCase.downPaymentAgreed > 0 &&
        input.amount >
          Math.max(0, treatmentCase.downPaymentAgreed - downPaymentCollected(input.caseId))
      ) {
        return { ok: false, reason: "exceeds_down_payment" };
      }
    }

    const amount = kind === "refund" ? -input.amount : input.amount;
    const paymentId = insertPayment(
      { ...input, doctorId: creditedDoctorId, kind },
      amount,
    );
    return {
      ok: true,
      paymentId,
      amount,
      remaining: treatmentCase.totalPrice - (paid + amount),
    };
  },
) as unknown as (input: NewPaymentInput) => PaymentResult;

/**
 * Remove a mis-entered payment line. This is the ONLY clean correction path:
 * a refund is a real event that nets against the doctor's commissionable base,
 * so it must not be used to undo a typo. The deleted row survives in full in
 * the audit log, and a closed period is marked stale. [A1]
 */
export const deletePayment = atomicMutation((id: number): boolean => {
  const before = db.select().from(payments).where(eq(payments.id, id)).get();
  if (!before) return false;
  db.delete(payments).where(eq(payments.id, id)).run();
  recordEdit({
    entity: "payments",
    entityId: id,
    action: "delete",
    before,
    period: monthOf(before.paidDate),
    note: "payment voided",
  });
  return true;
});

/** Open a case and record its first payment atomically. */
export const createCaseWithPayment = sqlite.transaction(
  (input: NewCaseInput & { firstPayment?: { amount: number; kind?: NewPaymentInput["kind"]; note?: string | null } }) => {
    if (input.firstPayment) {
      const kind = input.firstPayment.kind ?? "down_payment";
      // المقدمة على حالة تقويم مفتوحة السعر لا تُقاس بإجمالي — لا إجمالي أصلاً.
      // [2026-08-19] كل ما عداها يبقى محكوماً بسقف الحالة.
      const openEnded = isOpenEndedOrtho(input.treatmentTypeId, input.totalPrice);
      const agreedDown = input.downPaymentAgreed ?? 0;
      if (
        kind === "refund" ||
        !Number.isSafeInteger(input.firstPayment.amount) ||
        input.firstPayment.amount < 0 ||
        (!openEnded && input.firstPayment.amount > input.totalPrice) ||
        // أول دفعة على حالة تقويم هي دفعةٌ من المقدمة المتفق عليها، لا مبلغ حر.
        (openEnded &&
          kind === "down_payment" &&
          agreedDown > 0 &&
          input.firstPayment.amount > agreedDown)
      ) {
        throw new Error("Initial payment violates the case balance");
      }
    }
    const caseId = createCase(input);
    let paymentId: number | null = null;
    if (input.firstPayment && input.firstPayment.amount !== 0) {
      paymentId = insertPayment(
        {
          caseId,
          doctorId: input.doctorId,
          amount: input.firstPayment.amount,
          kind: input.firstPayment.kind ?? "down_payment",
          paidDate: input.openedDate,
          note: input.firstPayment.note ?? null,
        },
        input.firstPayment.amount,
      );
    }
    return { caseId, paymentId };
  },
) as unknown as (
  input: NewCaseInput & { firstPayment?: { amount: number; kind?: NewPaymentInput["kind"]; note?: string | null } },
) => { caseId: number; paymentId: number | null };

// ── X-ray films (سجل الأشعة) [D9] ───────────────────────────────────────────
/**
 * تسجيل صورة أشعة — بلا مريض وبلا دَين. [قرار العيادة 2026-08-25]
 *
 * الفيلم بيعٌ نقدي في لحظته: سعره هو ما دخل الصندوق بتاريخه، فلا دفعات ولا
 * متبقٍ. والنوع يجب أن يكون من دلو الأشعة — وإلا صار بابٌ خلفيّ يُسجَّل منه
 * علاج أسنان كدخل للعيادة خارج حصص الأطباء. [D9]
 */
export type XrayFilmFailure =
  | "invalid_date"
  | "future_date"
  | "invalid_price"
  | "not_xray_type";

export type XrayFilmResult =
  | { ok: true; filmId: number }
  | { ok: false; reason: XrayFilmFailure };

export function xrayFilmFailureMessage(reason: XrayFilmFailure): string {
  const messages = {
    invalid_date: "التاريخ غير صحيح.",
    future_date: "لا يمكن تسجيل فيلم بتاريخ لاحق لليوم — تحقّق من السنة.",
    invalid_price: "أدخل سعراً صحيحاً (صفر أو أكثر).",
    not_xray_type: "النوع المختار ليس نوع أشعة.",
  } satisfies Record<XrayFilmFailure, string>;
  return messages[reason];
}

export const recordXrayFilm = atomicMutation((input: {
  filmDate: string;
  treatmentTypeId: number;
  placement: "internal" | "external";
  price: number;
}): XrayFilmResult => {
  if (!isValidISODate(input.filmDate)) {
    return { ok: false, reason: "invalid_date" };
  }
  // X-ray money is the clinic's income (D9), so a film dated years ahead walks
  // out of the month's books exactly like a payment does. [2026-09-22]
  if (!isRecordableDate(input.filmDate)) {
    return { ok: false, reason: "future_date" };
  }
  if (!Number.isSafeInteger(input.price) || input.price < 0) {
    return { ok: false, reason: "invalid_price" };
  }
  const type = db
    .select({ bucket: treatmentTypes.settlementBucket })
    .from(treatmentTypes)
    .where(eq(treatmentTypes.id, input.treatmentTypeId))
    .get();
  if (!type || type.bucket !== XRAY_BUCKET) {
    return { ok: false, reason: "not_xray_type" };
  }

  const res = db
    .insert(xrayFilms)
    .values({
      filmDate: input.filmDate,
      treatmentTypeId: input.treatmentTypeId,
      placement: input.placement,
      price: input.price,
    })
    .run();
  const filmId = Number(res.lastInsertRowid);
  recordEdit({
    entity: "xray_films",
    entityId: filmId,
    action: "insert",
    after: input,
    period: monthOf(input.filmDate),
  });
  return { ok: true, filmId };
});

/** حذف صورة مُسجَّلة خطأً. السطر يبقى كاملاً في سجل التعديلات. */
export const deleteXrayFilm = atomicMutation((id: number): boolean => {
  const before = db.select().from(xrayFilms).where(eq(xrayFilms.id, id)).get();
  if (!before) return false;
  db.delete(xrayFilms).where(eq(xrayFilms.id, id)).run();
  recordEdit({
    entity: "xray_films",
    entityId: id,
    action: "delete",
    before,
    period: monthOf(before.filmDate),
    note: "xray film removed",
  });
  return true;
});

// ملاحظة: لم تعد الأشعة تُسجَّل «حالة» على مريض — انظر `recordXrayFilm` أعلاه
// و`docs/OWNER-NOTES.md` §14. الصفوف القديمة تبقى في قاعدة البيانات وتُقرأ في
// «دخل الأشعة» (`xrayIncomeForPeriod`)، ولا شيء ينشئ صفاً جديداً منها.

// ── Case teeth (مخطط الأسنان) ───────────────────────────────────────────────
// See docs/TOOTH-CHART-SPEC.md. The scope rules below are the reason this is a
// mutation and not an insert from a screen: SQLite CHECK constraints cannot
// express "exactly one of toothCode/arch, depending on scope", and a chart that
// stores an arch as 16 tooth rows silently destroys what the doctor said.

export type ToothMarkInput =
  | { scope: "tooth"; toothCode: number; surfaces?: Surface[]; spanId?: number; spanRole?: "abutment" | "pontic"; note?: string }
  | { scope: "arch"; arch: "upper" | "lower"; note?: string }
  | { scope: "mouth"; note?: string };

export type ToothMarkFailure =
  | "case_not_found"
  | "bad_tooth_code"
  | "duplicate_tooth"
  | "bad_surfaces";

export function toothMarkFailureMessage(reason: ToothMarkFailure): string {
  switch (reason) {
    case "case_not_found":
      return "الحالة غير موجودة.";
    case "bad_tooth_code":
      return "رقم السن غير صحيح.";
    case "duplicate_tooth":
      return "السن مُعلَّم مرتين في نفس الحالة.";
    case "bad_surfaces":
      return "سطح غير صحيح لهذا السن.";
  }
}

const VALID_SURFACES: readonly Surface[] = ["mesial", "distal", "facial", "oral", "occlusal"];

/**
 * Replace every mark on a case with `marks`. Replace-all, not append: the chart
 * is a picture of the case, and the screen always sends the whole picture, so a
 * de-selected tooth disappears without needing a separate delete path.
 *
 * Passing an empty array is legitimate and clears the chart — «تقويم» and
 * «تنظيف» have no tooth at all, and forcing one would make the clerk invent it.
 */
export const setCaseTeeth = atomicMutation(
  (caseId: number, marks: ToothMarkInput[]): { ok: true } | { ok: false; reason: ToothMarkFailure } => {
    const theCase = db.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!theCase) return { ok: false, reason: "case_not_found" };

    const seen = new Set<string>();
    for (const m of marks) {
      if (m.scope === "tooth") {
        if (!isValidToothCode(m.toothCode)) return { ok: false, reason: "bad_tooth_code" };
        if (m.surfaces) {
          if (m.surfaces.length === 0) return { ok: false, reason: "bad_surfaces" };
          for (const f of m.surfaces) {
            if (!VALID_SURFACES.includes(f)) return { ok: false, reason: "bad_surfaces" };
          }
        }
        // The same tooth may appear twice only if the faces differ (two separate
        // fillings on one tooth), so the identity is tooth + its face set.
        const key = `${m.toothCode}:${[...(m.surfaces ?? [])].sort().join(",")}`;
        if (seen.has(key)) return { ok: false, reason: "duplicate_tooth" };
        seen.add(key);
      }
    }

    const before = db.select().from(caseTeeth).where(eq(caseTeeth.caseId, caseId)).all();
    db.delete(caseTeeth).where(eq(caseTeeth.caseId, caseId)).run();

    for (const m of marks) {
      db.insert(caseTeeth)
        .values({
          caseId,
          scope: m.scope,
          toothCode: m.scope === "tooth" ? m.toothCode : null,
          arch: m.scope === "arch" ? m.arch : null,
          surfaces:
            m.scope === "tooth" && m.surfaces && m.surfaces.length > 0
              ? JSON.stringify(m.surfaces)
              : null,
          spanId: m.scope === "tooth" ? (m.spanId ?? null) : null,
          spanRole: m.scope === "tooth" ? (m.spanRole ?? null) : null,
          note: m.note ?? null,
        })
        .run();
    }

    recordEdit({
      entity: "case_teeth",
      entityId: caseId,
      action: "update",
      before,
      after: marks,
      period: monthOf(theCase.openedDate),
    });
    return { ok: true };
  },
);

/**
 * Open a case, take its first payment and chart its teeth — all or nothing.
 *
 * «إضافة علاج» on the patient file does the three in one save, and a chart the
 * mutations layer refuses (a duplicate tooth, a bad face) must not leave a case
 * and a payment behind without it: the clerk would fix the chart, save again,
 * and open the same treatment twice. The throw is what rolls the transaction
 * back; it never leaves this function.
 */
class ToothChartRejected extends Error {
  constructor(readonly reason: ToothMarkFailure) {
    super(reason);
  }
}

export function createCaseWithTeeth(
  input: Parameters<typeof createCaseWithPayment>[0] & { marks: ToothMarkInput[] },
): { ok: true; caseId: number } | { ok: false; reason: ToothMarkFailure } {
  const { marks, ...caseInput } = input;
  try {
    return atomicMutation(() => {
      const { caseId } = createCaseWithPayment(caseInput);
      if (marks.length > 0) {
        const teeth = setCaseTeeth(caseId, marks);
        if (!teeth.ok) throw new ToothChartRejected(teeth.reason);
      }
      return { ok: true as const, caseId };
    })();
  } catch (e) {
    if (e instanceof ToothChartRejected) return { ok: false, reason: e.reason };
    throw e;
  }
}

/**
 * علاج واحد يشترك فيه أكثر من طبيب — والسكرتيرة تقرّر القسمة. [2026-10-25]
 *
 * There is no "shared case" in the books: each doctor gets an ordinary case of
 * their own (same patient, same treatment, same day), with their own share of
 * the price and their own share of the first payment. Everything downstream —
 * the settlement (payments credit `case.doctorId`), balances, D4 staleness, the
 * audit log, implant numbering — therefore sees N normal cases and needs no
 * change. Each share goes through `createCaseWithPayment`, the same path a
 * single-doctor save takes, so a share that would be refused on its own is
 * refused here. All shares are written in ONE transaction: one bad share and
 * nothing is saved, so the clerk can never fix the form and save half of the
 * treatment twice.
 *
 * Totals are computed here (`listPrice - discount`), never taken from a form.
 * The chart, when given, is set on every share: each doctor's case is a full
 * record of the treatment on the patient's file.
 */
export type CaseShareInput = {
  doctorId: number;
  listPrice: number;
  discount?: number;
  paidNow: number;
};

export type SharedCaseFailure =
  | "no_shares"
  | "duplicate_doctor"
  | "invalid_amount"
  | "discount_exceeds_price"
  | "paid_exceeds_price"
  | ToothMarkFailure;

export function sharedCaseFailureMessage(reason: SharedCaseFailure): string {
  switch (reason) {
    case "no_shares":
      return "اختر الطبيب";
    case "duplicate_doctor":
      return "الطبيب نفسه مكرّر — اختر لكل سطر طبيباً مختلفاً";
    case "invalid_amount":
      return "المبالغ يجب أن تكون موجبة";
    case "discount_exceeds_price":
      return "الخصم أكبر من السعر";
    case "paid_exceeds_price":
      return "المدفوع من أحد الأطباء أكبر من حصته من السعر";
    default:
      return toothMarkFailureMessage(reason);
  }
}

class SharedCaseRejected extends Error {
  constructor(readonly reason: SharedCaseFailure) {
    super(reason);
  }
}

export function createSharedCases(
  input: Omit<NewCaseInput, "doctorId" | "listPrice" | "discount" | "totalPrice"> & {
    shares: CaseShareInput[];
    marks?: ToothMarkInput[];
  },
): { ok: true; caseIds: number[] } | { ok: false; reason: SharedCaseFailure } {
  const { shares, marks = [], ...common } = input;
  if (shares.length === 0) return { ok: false, reason: "no_shares" };
  const seen = new Set<number>();
  for (const s of shares) {
    if (seen.has(s.doctorId)) return { ok: false, reason: "duplicate_doctor" };
    seen.add(s.doctorId);
    const discount = s.discount ?? 0;
    if (
      !Number.isSafeInteger(s.doctorId) ||
      s.doctorId <= 0 ||
      ![s.listPrice, discount, s.paidNow].every((n) => Number.isSafeInteger(n) && n >= 0)
    ) {
      return { ok: false, reason: "invalid_amount" };
    }
    if (discount > s.listPrice) return { ok: false, reason: "discount_exceeds_price" };
    if (s.paidNow > s.listPrice - discount) return { ok: false, reason: "paid_exceeds_price" };
  }

  try {
    return atomicMutation(() => {
      const caseIds: number[] = [];
      for (const s of shares) {
        const discount = s.discount ?? 0;
        const { caseId } = createCaseWithPayment({
          ...common,
          doctorId: s.doctorId,
          listPrice: s.listPrice,
          discount,
          totalPrice: s.listPrice - discount,
          firstPayment: s.paidNow > 0 ? { amount: s.paidNow, kind: "down_payment" } : undefined,
        });
        if (marks.length > 0) {
          const teeth = setCaseTeeth(caseId, marks);
          if (!teeth.ok) throw new SharedCaseRejected(teeth.reason);
        }
        caseIds.push(caseId);
      }
      return { ok: true as const, caseIds };
    })();
  } catch (e) {
    if (e instanceof SharedCaseRejected) return { ok: false, reason: e.reason };
    throw e;
  }
}


// ── Appointments (السجل الرئيسي: اسم المراجع + موعده) [B1] ────────────────────
// Deliberately holds NO clinical detail — the clinic was explicit that this
// register is only "اسم المراجع وعلياته بيجاي". Money lives on the case.

export type AppointmentStatus = "booked" | "came" | "no_show";

export const createAppointment = atomicMutation((input: {
  patientId: number;
  doctorId?: number | null;
  apptDate: string; // YYYY-MM-DD
  apptTime?: string | null; // HH:MM
  note?: string | null;
}): number => {
  const res = db
    .insert(appointments)
    .values({
      patientId: input.patientId,
      doctorId: input.doctorId ?? null,
      apptDate: input.apptDate,
      apptTime: input.apptTime || null,
      note: input.note?.trim() || null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "appointments", entityId: id, action: "insert", after: input });
  return id;
});

/** Mark حضر / لم يحضر — the whole point of the register. */
export const setAppointmentStatus = atomicMutation((
  id: number,
  status: AppointmentStatus,
): boolean => {
  const before = db.select().from(appointments).where(eq(appointments.id, id)).get();
  if (!before) return false;
  db.update(appointments).set({ status }).where(eq(appointments.id, id)).run();
  recordEdit({
    entity: "appointments",
    entityId: id,
    action: "update",
    before,
    after: { status },
  });
  return true;
});

export const deleteAppointment = atomicMutation((id: number): boolean => {
  const before = db.select().from(appointments).where(eq(appointments.id, id)).get();
  if (!before) return false;
  db.delete(appointments).where(eq(appointments.id, id)).run();
  recordEdit({ entity: "appointments", entityId: id, action: "delete", before });
  return true;
});

// ── Cash movements (reserves / withdrawals / payouts / owner draws) [D8] ─────
export const recordCashMovement = atomicMutation((input: {
  moveDate: string;
  type: "reserve" | "withdrawal" | "owner_draw" | "payout" | "adjustment";
  amount: number; // signed: inflow +, outflow −
  note?: string | null;
  refTable?: string | null;
  refId?: number | null;
}): number => {
  const res = db
    .insert(cashMovements)
    .values({
      moveDate: input.moveDate,
      type: input.type,
      amount: input.amount,
      note: input.note ?? null,
      refTable: input.refTable ?? null,
      refId: input.refId ?? null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "cash_movements", entityId: id, action: "insert", after: input });
  return id;
});

// ── Expenses (سجل الصرفيات) — period-aware so closed-month edits go stale [D4] ─
export const addExpense = atomicMutation((input: {
  expenseDate: string;
  // Derived from the schema so the category list lives in exactly one place;
  // it was previously repeated here and drifted the moment a category was added.
  category: (typeof expenses.$inferInsert)["category"];
  amount: number;
  note?: string | null;
}): number => {
  const res = db
    .insert(expenses)
    .values({
      expenseDate: input.expenseDate,
      category: input.category,
      amount: input.amount,
      note: input.note ?? null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({
    entity: "expenses",
    entityId: id,
    action: "insert",
    after: input,
    period: monthOf(input.expenseDate),
  });
  return id;
});

export const deleteExpense = atomicMutation((id: number): void => {
  const before = db.select().from(expenses).where(eq(expenses.id, id)).get();
  if (!before) return;
  db.delete(expenses).where(eq(expenses.id, id)).run();
  recordEdit({
    entity: "expenses",
    entityId: id,
    action: "delete",
    before,
    period: monthOf(before.expenseDate),
  });
});

// ── Config writes (settings / doctors / prices) ─────────────────────────────
export const updateSettings = atomicMutation((
  fields: Partial<{
    clinicName: string;
    openingCashBalance: number;
    cashStartDate: string | null;
    cashReserveThreshold: number;
    labDeductedPerDoctor: boolean;
    pctAppliedAfterLab: boolean;
    defaultCommissionPct: number;
    staffSalaryMode: string;
    pinHash: string;
    demoDataAt: number | null;
  }>,
): void => {
  db.update(settings).set({ ...fields, updatedAt: Date.now() }).where(eq(settings.id, 1)).run();
  // Never log the PIN hash.
  const safe = { ...fields };
  delete safe.pinHash;
  recordEdit({ entity: "settings", entityId: 1, action: "update", after: safe });
});

export const updateDoctor = atomicMutation((
  id: number,
  fields: Partial<{
    name: string;
    commissionPct: number | null;
    isActive: boolean;
    doesOrtho: boolean;
    doesImplants: boolean;
    doesNormal: boolean;
    labName: string | null;
  }>,
): void => {
  const before = db.select().from(doctors).where(eq(doctors.id, id)).get();
  db.update(doctors).set(fields).where(eq(doctors.id, id)).run();
  recordEdit({ entity: "doctors", entityId: id, action: "update", before, after: fields });
});

/** Add a doctor. New doctors go last in the list; % may be set later. */
export const createDoctor = atomicMutation((input: {
  name: string;
  commissionPct?: number | null;
  doesOrtho?: boolean;
  doesImplants?: boolean;
  doesNormal?: boolean;
  labName?: string | null;
}): number => {
  const maxOrder =
    db.select({ v: sql<number>`coalesce(max(${doctors.sortOrder}), 0)` }).from(doctors).get()?.v ?? 0;
  const res = db
    .insert(doctors)
    .values({
      name: input.name.trim(),
      commissionPct: input.commissionPct ?? null,
      doesOrtho: input.doesOrtho ?? false,
      doesImplants: input.doesImplants ?? true,
      doesNormal: input.doesNormal ?? true,
      labName: input.labName?.trim() || null,
      sortOrder: maxOrder + 1,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({ entity: "doctors", entityId: id, action: "insert", after: input });
  return id;
});

/**
 * How many accounting records point at this doctor.
 *
 * ⚠️ Read this before offering to delete. `doctors.id` is referenced by five
 * tables — lab_entries, cases, payments, appointments, monthly_settlements —
 * and four of those columns are NOT NULL. A real DELETE either fails on the
 * foreign key or, worse, orphans money: a 500,000 case with no doctor, and a
 * settled month that can no longer be recomputed.
 */
export function doctorRefCounts(id: number): {
  cases: number;
  payments: number;
  appointments: number;
  labEntries: number;
  settlements: number;
  assistants: number;
  total: number;
} {
  // ⚠️ Five explicit queries rather than a generic helper: the table/column
  // types drizzle exposes differ per table, and a shared signature would need
  // `any`. Repetition is cheaper than losing type-checking on a delete guard.
  const n = (v: { n: number } | undefined) => v?.n ?? 0;
  const counts = {
    cases: n(db.select({ n: sql<number>`count(*)` }).from(cases).where(eq(cases.doctorId, id)).get()),
    payments: n(
      db.select({ n: sql<number>`count(*)` }).from(payments).where(eq(payments.doctorId, id)).get(),
    ),
    appointments: n(
      db
        .select({ n: sql<number>`count(*)` })
        .from(appointments)
        .where(eq(appointments.doctorId, id))
        .get(),
    ),
    labEntries: n(
      db.select({ n: sql<number>`count(*)` }).from(labEntries).where(eq(labEntries.doctorId, id)).get(),
    ),
    settlements: n(
      db
        .select({ n: sql<number>`count(*)` })
        .from(monthlySettlements)
        .where(eq(monthlySettlements.doctorId, id))
        .get(),
    ),
    assistants: n(
      db.select({ n: sql<number>`count(*)` }).from(assistants).where(eq(assistants.doctorId, id)).get(),
    ),
  };
  return { ...counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

/**
 * Delete a doctor **only if nothing references them**.
 *
 * The safe case this exists for: a name typed by mistake, or a doctor added
 * twice, before any work is booked against them. Anything else must be
 * deactivated instead (`updateDoctor({ isActive: false })`) — in a ledger the
 * past does not become untrue because someone left.
 *
 * ⚠️ Re-counts inside the mutation rather than trusting the caller's earlier
 * check: between rendering the button and pressing it, a case could have been
 * booked. `atomicMutation` wraps this in a transaction, so the count and the
 * delete cannot be split.
 */
export const deleteDoctor = atomicMutation((id: number): { ok: boolean; refs: number } => {
  const refs = doctorRefCounts(id).total;
  if (refs > 0) return { ok: false, refs };
  const before = db.select().from(doctors).where(eq(doctors.id, id)).get();
  db.delete(doctors).where(eq(doctors.id, id)).run();
  recordEdit({ entity: "doctors", entityId: id, action: "delete", before });
  return { ok: true, refs: 0 };
});

// ── المساعدون (أجرهم من حصة الطبيب) [2026-10-28] ────────────────────────────
export type AssistantInput = {
  name: string;
  doctorId: number;
  payMode: "salary" | "percent";
  /** IQD per month — salary mode only (stored 0 otherwise). */
  salary: number;
  /** 0-100 of the doctor's share — percent mode only (stored 0 otherwise). */
  pct: number;
  startDate: string;
  notes?: string | null;
};

export type AssistantFailure =
  | "not_found"
  | "empty_name"
  | "doctor_not_found"
  | "invalid_amount"
  | "invalid_pct"
  | "invalid_date"
  | "end_before_start"
  | "has_history";

export function assistantFailureMessage(reason: AssistantFailure): string {
  const messages = {
    not_found: "لم يتم العثور على المساعد؛ ربما حُذف.",
    empty_name: "اكتب اسم المساعد",
    doctor_not_found: "اختر الطبيب",
    invalid_amount: "اكتب الراتب الشهري — مبلغ أكبر من صفر",
    invalid_pct: "النسبة عدد صحيح من 1 إلى 100",
    invalid_date: "التاريخ غير صحيح",
    end_before_start: "تاريخ التوقف قبل تاريخ البدء",
    has_history: "للمساعد أشهر مُقفلة — أوقِفه بدل حذفه حتى يبقى سجلّه",
  } satisfies Record<AssistantFailure, string>;
  return messages[reason];
}

function validateAssistant(
  input: AssistantInput,
): { ok: true; values: Omit<AssistantInput, "notes"> & { notes: string | null } } | { ok: false; reason: AssistantFailure } {
  const name = input.name.trim();
  if (!name) return { ok: false, reason: "empty_name" };
  if (
    !Number.isSafeInteger(input.doctorId) ||
    !db.select({ id: doctors.id }).from(doctors).where(eq(doctors.id, input.doctorId)).get()
  ) {
    return { ok: false, reason: "doctor_not_found" };
  }
  if (!isValidISODate(input.startDate)) return { ok: false, reason: "invalid_date" };
  if (input.payMode === "salary") {
    if (!Number.isSafeInteger(input.salary) || input.salary <= 0) {
      return { ok: false, reason: "invalid_amount" };
    }
  } else if (!Number.isSafeInteger(input.pct) || input.pct < 1 || input.pct > 100) {
    return { ok: false, reason: "invalid_pct" };
  }
  return {
    ok: true,
    values: {
      name,
      doctorId: input.doctorId,
      payMode: input.payMode,
      salary: input.payMode === "salary" ? input.salary : 0,
      pct: input.payMode === "percent" ? input.pct : 0,
      startDate: input.startDate,
      notes: input.notes?.trim() || null,
    },
  };
}

/**
 * Add a doctor's assistant. Config, not money: nothing is paid until a month
 * is closed in «الحصيلة», so no period is stamped and nothing goes stale —
 * exactly like changing a doctor's own %.
 */
export const createAssistant = atomicMutation(
  (input: AssistantInput): { ok: true; id: number } | { ok: false; reason: AssistantFailure } => {
    const v = validateAssistant(input);
    if (!v.ok) return v;
    const res = db.insert(assistants).values(v.values).run();
    const id = Number(res.lastInsertRowid);
    recordEdit({ entity: "assistants", entityId: id, action: "insert", after: v.values });
    return { ok: true, id };
  },
);

/**
 * Edit an assistant's name, doctor, pay or start date. Closed months keep the
 * pay they were closed with; open months recompute with the new figures.
 */
export const updateAssistant = atomicMutation(
  (
    id: number,
    input: AssistantInput & { endDate?: string | null },
  ): { ok: true } | { ok: false; reason: AssistantFailure } => {
    const before = db.select().from(assistants).where(eq(assistants.id, id)).get();
    if (!before) return { ok: false, reason: "not_found" };
    const v = validateAssistant(input);
    if (!v.ok) return v;
    const endDate = input.endDate === undefined ? before.endDate : input.endDate;
    if (endDate !== null && !isValidISODate(endDate)) return { ok: false, reason: "invalid_date" };
    if (endDate !== null && endDate < v.values.startDate) {
      return { ok: false, reason: "end_before_start" };
    }
    const after = { ...v.values, endDate };
    db.update(assistants).set(after).where(eq(assistants.id, id)).run();
    recordEdit({ entity: "assistants", entityId: id, action: "update", before, after });
    return { ok: true };
  },
);

/**
 * «إيقاف» — the assistant stops counting after `endDate`'s month, or comes back
 * when `endDate` is null. Stopping rather than deleting keeps every month he
 * was paid for readable.
 */
export const setAssistantEnd = atomicMutation(
  (id: number, endDate: string | null): { ok: true } | { ok: false; reason: AssistantFailure } => {
    const before = db.select().from(assistants).where(eq(assistants.id, id)).get();
    if (!before) return { ok: false, reason: "not_found" };
    if (endDate !== null) {
      if (!isValidISODate(endDate)) return { ok: false, reason: "invalid_date" };
      if (endDate < before.startDate) return { ok: false, reason: "end_before_start" };
    }
    db.update(assistants).set({ endDate }).where(eq(assistants.id, id)).run();
    recordEdit({
      entity: "assistants",
      entityId: id,
      action: "update",
      before,
      after: { endDate },
      note: endDate ? "assistant stopped" : "assistant resumed",
    });
    return { ok: true };
  },
);

/** Delete an assistant added by mistake — refused once a month was closed with him. */
export const deleteAssistant = atomicMutation(
  (id: number): { ok: true } | { ok: false; reason: AssistantFailure } => {
    const before = db.select().from(assistants).where(eq(assistants.id, id)).get();
    if (!before) return { ok: false, reason: "not_found" };
    const history = db
      .select({ n: sql<number>`count(*)` })
      .from(assistantSettlements)
      .where(eq(assistantSettlements.assistantId, id))
      .get()?.n ?? 0;
    if (history > 0) return { ok: false, reason: "has_history" };
    db.delete(assistants).where(eq(assistants.id, id)).run();
    recordEdit({ entity: "assistants", entityId: id, action: "delete", before });
    return { ok: true };
  },
);

// ── مستحقات المختبر (تتبّع فقط) ──────────────────────────────────────────────
/**
 * Record what a doctor owes his lab, or a payment he made to it (negative).
 *
 * `markStale: false` is the whole point of this mutation existing separately:
 * lab money never enters a payout, so a bill written against an already-closed
 * month leaves every doctor's settled share exactly as it was. Re-opening a
 * closed month for it would be a false alarm. [D4, decision 2026-08-19]
 */
export const addLabEntry = atomicMutation((input: {
  doctorId: number;
  branch: "fixed" | "mobile";
  entryDate: string;
  amount: number;
  note?: string | null;
  patientId?: number | null;
}): number => {
  const res = db
    .insert(labEntries)
    .values({
      doctorId: input.doctorId,
      branch: input.branch,
      entryDate: input.entryDate,
      amount: input.amount,
      note: input.note?.trim() || null,
      patientId: input.patientId ?? null,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({
    entity: "lab_entries",
    entityId: id,
    action: "insert",
    after: input,
    period: input.entryDate.slice(0, 7),
    markStale: false,
  });
  return id;
});

/** Remove a lab entry. Same closed-period reasoning as `addLabEntry`. */
export const deleteLabEntry = atomicMutation((id: number): boolean => {
  const before = db.select().from(labEntries).where(eq(labEntries.id, id)).get();
  if (!before) return false;
  db.delete(labEntries).where(eq(labEntries.id, id)).run();
  recordEdit({
    entity: "lab_entries",
    entityId: id,
    action: "delete",
    before,
    period: before.entryDate.slice(0, 7),
    markStale: false,
  });
  return true;
});

// ── Corrections: edit or delete a record entered by mistake ─────────────────
/*
 * The clinic's complaint (2026-09-27): a patient, a case, a payment or an
 * appointment typed wrongly could not be fixed. These are the correction paths.
 *
 * Every one of them follows the rule `deletePayment` set [A1]: the row is
 * changed or removed outright (a correction is not a refund), the full "before"
 * survives in «سجل التعديلات», and a closed month the change touches is marked
 * stale [D4]. A row that moves from one month to another stamps BOTH months,
 * because both months' totals change.
 */

/** Audit one edit against every month it touches (old and new date). */
function recordEditAcrossMonths(
  entry: Omit<Parameters<typeof recordEdit>[0], "period">,
  oldDate: string,
  newDate: string,
): void {
  recordEdit({ ...entry, period: monthOf(oldDate) });
  if (monthOf(newDate) !== monthOf(oldDate)) {
    recordEdit({ ...entry, period: monthOf(newDate), note: "moved into this month" });
  }
}

function paidOnCase(caseId: number, excludePaymentId?: number): number {
  const where = excludePaymentId
    ? and(eq(payments.caseId, caseId), sql`${payments.id} <> ${excludePaymentId}`)
    : eq(payments.caseId, caseId);
  return (
    db
      .select({ value: sql<number>`coalesce(sum(${payments.amount}), 0)` })
      .from(payments)
      .where(where)
      .get()?.value ?? 0
  );
}

export type PaymentEditFailure =
  | "not_found"
  | "invalid_amount"
  | "invalid_date"
  | "future_date"
  | "exceeds_remaining"
  | "exceeds_down_payment"
  | "refund_exceeds_paid"
  | "below_refunds"
  | "invalid_doctor";

export function paymentEditFailureMessage(reason: PaymentEditFailure): string {
  const messages = {
    not_found: "لم يتم العثور على الدفعة؛ ربما حُذفت.",
    invalid_amount: "أدخل مبلغاً صحيحاً أكبر من صفر.",
    invalid_date: "التاريخ غير صحيح.",
    future_date: "لا يمكن أن يكون تاريخ الدفعة بعد اليوم — تحقّق من السنة.",
    exceeds_remaining: "المبلغ أكبر من إجمالي العلاج بعد احتساب باقي الدفعات.",
    exceeds_down_payment: "المبلغ أكبر من المقدمة المتفق عليها.",
    refund_exceeds_paid: "مبلغ الاسترجاع أكبر من صافي المبالغ المدفوعة.",
    below_refunds: "المبلغ أقل مما استُرجع من هذه الحالة — عدّل الاسترجاع أولاً.",
    invalid_doctor: "اختر طبيب تقويم صحيحاً.",
  } satisfies Record<PaymentEditFailure, string>;
  return messages[reason];
}

/**
 * Correct a payment's amount, date or note. `amount` is the magnitude as the
 * clerk types it; a refund keeps its negative sign. The kind is not editable —
 * a wrong kind is voided and re-entered. The credited doctor follows the case
 * (see `updateCaseRecord`), except on ortho, where each payment carries its
 * own doctor and `doctorId` corrects it. [2026-11-04]
 *
 * The same caps as `recordCasePayment` apply, measured against every OTHER
 * payment on the case, so an edit can never produce a balance a fresh entry
 * could not.
 */
export const updatePayment = sqlite.transaction(
  (
    id: number,
    input: { amount: number; paidDate: string; note: string | null; doctorId?: number },
  ): { ok: true } | { ok: false; reason: PaymentEditFailure } => {
    if (!Number.isSafeInteger(input.amount) || input.amount < 0) {
      return { ok: false, reason: "invalid_amount" };
    }
    if (!isValidISODate(input.paidDate)) return { ok: false, reason: "invalid_date" };
    if (!isRecordableDate(input.paidDate)) return { ok: false, reason: "future_date" };

    const before = db.select().from(payments).where(eq(payments.id, id)).get();
    if (!before) return { ok: false, reason: "not_found" };
    // صفر لـ«جلسة» فقط (جلسة مجانية)، كما في `recordCasePayment`.
    if (input.amount === 0 && before.kind !== "session") {
      return { ok: false, reason: "invalid_amount" };
    }
    const treatmentCase = db.select().from(cases).where(eq(cases.id, before.caseId)).get();
    if (!treatmentCase) return { ok: false, reason: "not_found" };
    const doctorChanged =
      input.doctorId !== undefined && input.doctorId !== before.doctorId;
    if (
      doctorChanged &&
      (treatmentCourse(treatmentCase.treatmentTypeId) !== "ortho" ||
        !orthoPaymentDoctorAllowed(input.doctorId!, before.doctorId))
    ) {
      return { ok: false, reason: "invalid_doctor" };
    }

    const others = paidOnCase(before.caseId, id);
    let amount: number;
    if (before.kind === "refund") {
      if (input.amount > Math.max(0, others)) return { ok: false, reason: "refund_exceeds_paid" };
      amount = -input.amount;
    } else {
      const openEndedOrtho = isOpenEndedOrtho(
        treatmentCase.treatmentTypeId,
        treatmentCase.totalPrice,
      );
      if (!openEndedOrtho && others + input.amount > treatmentCase.totalPrice) {
        return { ok: false, reason: "exceeds_remaining" };
      }
      if (
        before.kind === "down_payment" &&
        openEndedOrtho &&
        treatmentCase.downPaymentAgreed > 0 &&
        downPaymentCollected(before.caseId) - before.amount + input.amount >
          treatmentCase.downPaymentAgreed
      ) {
        return { ok: false, reason: "exceeds_down_payment" };
      }
      // Lowering a payment under what was already refunded would leave the
      // case with a negative net paid — money returned that never came in.
      if (others + input.amount < 0) return { ok: false, reason: "below_refunds" };
      amount = input.amount;
    }

    const after = {
      amount,
      paidDate: input.paidDate,
      note: input.note,
      ...(doctorChanged ? { doctorId: input.doctorId! } : {}),
    };
    db.update(payments).set(after).where(eq(payments.id, id)).run();
    recordEditAcrossMonths(
      { entity: "payments", entityId: id, action: "update", before, after, note: "payment corrected" },
      before.paidDate,
      input.paidDate,
    );
    return { ok: true };
  },
) as unknown as (
  id: number,
  input: { amount: number; paidDate: string; note: string | null; doctorId?: number },
) => { ok: true } | { ok: false; reason: PaymentEditFailure };

export type CaseEditFailure =
  | "not_found"
  | "not_ordinary"
  | "invalid_date"
  | "invalid_amount"
  | "below_paid"
  | "doctor_not_found";

export function caseEditFailureMessage(reason: CaseEditFailure): string {
  const messages = {
    not_found: "لم يتم العثور على الحالة؛ ربما حُذفت.",
    not_ordinary: "الزراعة والتقويم تُعدَّل من شاشتيهما.",
    invalid_date: "التاريخ غير صحيح — لا يمكن أن يكون بعد اليوم.",
    invalid_amount: "تحقّق من السعر والخصم.",
    below_paid: "الإجمالي أقل مما دُفع على هذه الحالة — عدّل الدفعات أو احذفها أولاً.",
    doctor_not_found: "اختر طبيباً صحيحاً.",
  } satisfies Record<CaseEditFailure, string>;
  return messages[reason];
}

/**
 * Re-credit a case's payments from one doctor to another. Each moved payment is
 * audited against its own month, so every closed month that counted it goes
 * stale [D4]. A payment deliberately credited to a third doctor stays put.
 * Returns how many payments moved and their net total.
 */
function moveCasePayments(
  caseId: number,
  fromDoctorId: number,
  toDoctorId: number,
  opts: { keepDownPayments?: boolean } = {},
): { count: number; total: number } {
  const moved = db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.caseId, caseId),
        eq(payments.doctorId, fromDoctorId),
        opts.keepDownPayments ? sql`${payments.kind} <> 'down_payment'` : undefined,
      ),
    )
    .all();
  for (const p of moved) {
    db.update(payments).set({ doctorId: toDoctorId }).where(eq(payments.id, p.id)).run();
    recordEdit({
      entity: "payments",
      entityId: p.id,
      action: "update",
      before: p,
      after: { doctorId: toDoctorId },
      period: monthOf(p.paidDate),
      note: "doctor corrected on the case",
    });
  }
  return { count: moved.length, total: moved.reduce((sum, p) => sum + p.amount, 0) };
}

export type ReassignDoctorFailure = "not_found" | "doctor_not_found" | "same_doctor";

export function reassignDoctorFailureMessage(reason: ReassignDoctorFailure): string {
  const messages = {
    not_found: "لم يتم العثور على الحالة؛ ربما حُذفت.",
    doctor_not_found: "اختر طبيباً صحيحاً.",
    same_doctor: "الحالة مسجّلة على هذا الطبيب أصلاً.",
  } satisfies Record<ReassignDoctorFailure, string>;
  return messages[reason];
}

/**
 * Move any case — implant card and ortho case included — to the doctor who
 * actually treats it, taking its payments with it. [2026-10-28]
 *
 * The ortho and implant screens had no way to correct the doctor: by
 * 2026-10-25, 46 of the clinic's 48 ortho cases sat on the owner (0%) while
 * their appointments were with the ortho doctor, so her % was never paid and
 * nothing on screen could fix it. The case keeps everything else — card
 * number, down payment, sessions, dates. The money follows the doctor exactly
 * as `updateCaseRecord` moves it for an ordinary case. [D2][D4]
 *
 * Ortho is the exception: its down payments stay on whoever took them, and
 * only the sessions move (see below). [2026-11-04]
 */
export const reassignCaseDoctor = sqlite.transaction(
  (
    caseId: number,
    doctorId: number,
  ):
    | { ok: true; moved: { count: number; total: number } }
    | { ok: false; reason: ReassignDoctorFailure } => {
    const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!before) return { ok: false, reason: "not_found" };
    if (!Number.isSafeInteger(doctorId) || doctorId <= 0) {
      return { ok: false, reason: "doctor_not_found" };
    }
    if (!db.select({ id: doctors.id }).from(doctors).where(eq(doctors.id, doctorId)).get()) {
      return { ok: false, reason: "doctor_not_found" };
    }
    if (before.doctorId === doctorId) return { ok: false, reason: "same_doctor" };

    db.update(cases).set({ doctorId, updatedAt: Date.now() }).where(eq(cases.id, caseId)).run();
    recordEdit({
      entity: "cases",
      entityId: caseId,
      action: "update",
      before,
      after: { doctorId },
      period: monthOf(before.openedDate),
      note: "doctor corrected on the case",
    });
    // Ortho down payments stay where they are: the owner took the old ones
    // alone, so moving a case to the ortho doctor must not hand her a share of
    // them — 100 of them (35.3M since 2021) sat on 46 such cases. Sessions
    // move; a session done by the owner alone is corrected on its own line.
    // [قرار العيادة 2026-11-04]
    const moved = moveCasePayments(caseId, before.doctorId, doctorId, {
      keepDownPayments: treatmentCourse(before.treatmentTypeId) === "ortho",
    });

    // The ortho «الموعد القادم» was booked under the case's doctor; it follows
    // the case so «المواعيد» shows the patient on the right doctor's day.
    if (before.nextAppointment && before.nextAppointment >= todayISO()) {
      const booked = db
        .select()
        .from(appointments)
        .where(
          and(
            eq(appointments.patientId, before.patientId),
            eq(appointments.apptDate, before.nextAppointment),
            eq(appointments.status, "booked"),
            eq(appointments.doctorId, before.doctorId),
          ),
        )
        .get();
      if (booked) {
        updateAppointment(booked.id, {
          doctorId,
          apptDate: booked.apptDate,
          apptTime: booked.apptTime,
          note: booked.note,
        });
      }
    }
    return { ok: true, moved };
  },
) as unknown as (
  caseId: number,
  doctorId: number,
) =>
  | { ok: true; moved: { count: number; total: number } }
  | { ok: false; reason: ReassignDoctorFailure };

function isOrdinaryType(treatmentTypeId: number): boolean {
  const type = db.select().from(treatmentTypes).where(eq(treatmentTypes.id, treatmentTypeId)).get();
  return (
    !!type &&
    !type.isImplant &&
    !type.isOrtho &&
    type.settlementBucket !== "implant" &&
    type.settlementBucket !== ORTHO_BUCKET &&
    type.settlementBucket !== XRAY_BUCKET
  );
}

/**
 * Correct an ordinary case: treatment, doctor, date, price. Implant cards and
 * ortho cases keep their own edit screens, which own their extra fields.
 *
 * A doctor chosen by mistake is a doctor wrongly credited: the case's payments
 * that were credited to the old doctor move with it, or the wrong doctor would
 * keep the share of work he never did [D2]. A payment deliberately credited to
 * a third doctor stays where it is.
 */
export const updateCaseRecord = sqlite.transaction(
  (
    caseId: number,
    input: {
      doctorId: number;
      treatmentTypeId: number;
      openedDate: string;
      listPrice: number;
      discount: number;
      notes: string | null;
    },
  ): { ok: true } | { ok: false; reason: CaseEditFailure } => {
    const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!before) return { ok: false, reason: "not_found" };
    if (!isOrdinaryType(before.treatmentTypeId) || !isOrdinaryType(input.treatmentTypeId)) {
      return { ok: false, reason: "not_ordinary" };
    }
    if (!isRecordableDate(input.openedDate)) return { ok: false, reason: "invalid_date" };
    if (
      !Number.isSafeInteger(input.listPrice) ||
      !Number.isSafeInteger(input.discount) ||
      input.listPrice < 0 ||
      input.discount < 0 ||
      input.discount > input.listPrice
    ) {
      return { ok: false, reason: "invalid_amount" };
    }
    const totalPrice = input.listPrice - input.discount;
    if (totalPrice < Math.max(0, paidOnCase(caseId))) return { ok: false, reason: "below_paid" };
    if (!db.select({ id: doctors.id }).from(doctors).where(eq(doctors.id, input.doctorId)).get()) {
      return { ok: false, reason: "doctor_not_found" };
    }

    const after = {
      doctorId: input.doctorId,
      treatmentTypeId: input.treatmentTypeId,
      openedDate: input.openedDate,
      listPrice: input.listPrice,
      discount: input.discount,
      totalPrice,
      notes: input.notes,
    };
    db.update(cases).set({ ...after, updatedAt: Date.now() }).where(eq(cases.id, caseId)).run();
    recordEditAcrossMonths(
      { entity: "cases", entityId: caseId, action: "update", before, after, note: "case corrected" },
      before.openedDate,
      input.openedDate,
    );

    if (input.doctorId !== before.doctorId) {
      moveCasePayments(caseId, before.doctorId, input.doctorId);
    }
    return { ok: true };
  },
) as unknown as (
  caseId: number,
  input: {
    doctorId: number;
    treatmentTypeId: number;
    openedDate: string;
    listPrice: number;
    discount: number;
    notes: string | null;
  },
) => { ok: true } | { ok: false; reason: CaseEditFailure };

/**
 * Delete a case with everything hanging off it: its payments and its tooth
 * marks. Each payment is audited against its own month, so every closed month
 * that counted it goes stale. An implant card number is not reused — the gap
 * in the sequence is the honest record that a card was opened and withdrawn.
 */
export const deleteCaseCascade = atomicMutation(
  (caseId: number): { payments: number; paymentsTotal: number } | null => {
    const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
    if (!before) return null;

    const pays = db.select().from(payments).where(eq(payments.caseId, caseId)).all();
    for (const p of pays) {
      db.delete(payments).where(eq(payments.id, p.id)).run();
      recordEdit({
        entity: "payments",
        entityId: p.id,
        action: "delete",
        before: p,
        period: monthOf(p.paidDate),
        note: "deleted with its case",
      });
    }
    const teeth = db.select().from(caseTeeth).where(eq(caseTeeth.caseId, caseId)).all();
    db.delete(caseTeeth).where(eq(caseTeeth.caseId, caseId)).run();
    db.delete(cases).where(eq(cases.id, caseId)).run();
    recordEdit({
      entity: "cases",
      entityId: caseId,
      action: "delete",
      before: { ...before, teeth },
      period: monthOf(before.openedDate),
      note: "case deleted",
    });
    return {
      payments: pays.length,
      paymentsTotal: pays.reduce((s, p) => s + p.amount, 0),
    };
  },
);

/**
 * Delete a patient and every record of theirs: cases (with payments and tooth
 * marks) and appointments. A lab entry that named the patient is lab money the
 * clinic still owes, so it is kept and only loses the link — and, like every
 * lab write, never marks a month stale (golden rule 4).
 */
export const deletePatientCascade = atomicMutation(
  (patientId: number): { cases: number; payments: number; appointments: number } | null => {
    const before = db.select().from(patients).where(eq(patients.id, patientId)).get();
    if (!before) return null;

    const caseIds = db
      .select({ id: cases.id })
      .from(cases)
      .where(eq(cases.patientId, patientId))
      .all();
    let paymentCount = 0;
    for (const c of caseIds) paymentCount += deleteCaseCascade(c.id)?.payments ?? 0;

    const appts = db.select().from(appointments).where(eq(appointments.patientId, patientId)).all();
    for (const a of appts) {
      db.delete(appointments).where(eq(appointments.id, a.id)).run();
      recordEdit({ entity: "appointments", entityId: a.id, action: "delete", before: a, note: "deleted with its patient" });
    }

    const labs = db.select().from(labEntries).where(eq(labEntries.patientId, patientId)).all();
    for (const l of labs) {
      db.update(labEntries).set({ patientId: null }).where(eq(labEntries.id, l.id)).run();
      recordEdit({
        entity: "lab_entries",
        entityId: l.id,
        action: "update",
        before: l,
        after: { patientId: null },
        period: l.entryDate.slice(0, 7),
        markStale: false,
        note: "patient deleted",
      });
    }

    db.delete(patients).where(eq(patients.id, patientId)).run();
    recordEdit({ entity: "patients", entityId: patientId, action: "delete", before, note: "patient deleted" });
    return { cases: caseIds.length, payments: paymentCount, appointments: appts.length };
  },
);

/** Correct an appointment's day, time, doctor or note. */
export const updateAppointment = atomicMutation((
  id: number,
  fields: { doctorId: number | null; apptDate: string; apptTime: string | null; note: string | null },
): boolean => {
  const before = db.select().from(appointments).where(eq(appointments.id, id)).get();
  if (!before) return false;
  db.update(appointments).set(fields).where(eq(appointments.id, id)).run();
  recordEdit({ entity: "appointments", entityId: id, action: "update", before, after: fields });
  return true;
});

// ── Implant card edit (one address, not two) ────────────────────────────────
/**
 * Edit an implant card. The address belongs to the PATIENT: it is written to
 * `patients.address`, which the patient file shows and every card of that
 * patient now reads first. Until 2026-09-27 the card kept its own copy in
 * `cases.address_snapshot`, edited only from here, so the file and the card
 * could name two different houses with nothing saying which was current.
 *
 * The snapshot is still written with the same value: a card whose patient has
 * no address falls back to it, and leaving the old value there would make a
 * cleared address reappear from the fallback.
 *
 * `address` undefined = leave both untouched. Everything happens in one
 * transaction, so a refused case edit (total below paid, wrong course) does
 * not leave the patient's address changed on its own.
 */
export const updateImplantCardRecord = atomicMutation((
  caseId: number,
  fields: Parameters<typeof updateCaseMeta>[1],
  address?: string | null,
): boolean => {
  const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!before) return false;
  const patch = address === undefined ? fields : { ...fields, addressSnapshot: address };
  if (!updateCaseMeta(caseId, patch, "implant")) return false;
  if (address !== undefined) {
    const patient = db
      .select({ address: patients.address })
      .from(patients)
      .where(eq(patients.id, before.patientId))
      .get();
    // لا سطر في «سجل التعديلات» لعنوان لم يتغيّر.
    if (patient && (patient.address ?? null) !== address) {
      updatePatient(before.patientId, { address });
    }
  }
  return true;
});

// ── Crowns notebook number (سجل الأغلفة) ────────────────────────────────────
/** The case that already carries this crowns-notebook number, if any. */
export function crownNumberOwner(no: number, exceptCaseId?: number): number | null {
  const row = db
    .select({ id: cases.id })
    .from(cases)
    .where(
      exceptCaseId === undefined
        ? eq(cases.crownCardNo, no)
        : and(eq(cases.crownCardNo, no), sql`${cases.id} <> ${exceptCaseId}`),
    )
    .get();
  return row?.id ?? null;
}

export type CrownNumberFailure = "not_found" | "not_ordinary" | "invalid" | "taken";

export function crownNumberFailureMessage(reason: CrownNumberFailure): string {
  const messages = {
    not_found: "الحالة غير موجودة",
    not_ordinary: "الزراعة والتقويم لهما سجلّهما — رقم الأغلفة للشغل العادي فقط",
    invalid: "الرقم يجب أن يكون رقماً موجباً",
    taken: "هذا الرقم مستعمل على غلاف آخر",
  } satisfies Record<CrownNumberFailure, string>;
  return messages[reason];
}

/**
 * Give an ordinary case its crowns-notebook number, change it, or clear it
 * (null). No money moves, so no period is passed and no month goes stale —
 * the change is still in «سجل التعديلات». [2026-12-10]
 */
export const setCrownCardNo = atomicMutation((
  caseId: number,
  no: number | null,
): { ok: true } | { ok: false; reason: CrownNumberFailure } => {
  const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!before) return { ok: false, reason: "not_found" };
  if (treatmentCourse(before.treatmentTypeId) !== "ordinary") {
    return { ok: false, reason: "not_ordinary" };
  }
  if (no !== null && !validSeq(no)) return { ok: false, reason: "invalid" };
  if (no !== null && crownNumberOwner(no, caseId) !== null) return { ok: false, reason: "taken" };
  if (before.crownCardNo === no) return { ok: true };
  db.update(cases).set({ crownCardNo: no }).where(eq(cases.id, caseId)).run();
  recordEdit({
    entity: "cases",
    entityId: caseId,
    action: "update",
    before: { crownCardNo: before.crownCardNo },
    after: { crownCardNo: no },
    note: "رقم الغلاف",
  });
  return { ok: true };
});

// ── Ortho next appointment → the appointments register ──────────────────────
/**
 * «الموعد القادم» on an ortho case, made a real booking.
 *
 * Until 2026-09-27 it lived only in `cases.next_appointment`, which neither
 * «المواعيد» nor the dashboard reads — the clinic set a date on the ortho file
 * and the patient never appeared in the day's list. Now the case field and a
 * booked row in `appointments` are written together.
 *
 * Changing the date MOVES the booking made for the old date instead of adding
 * a second one: a booked appointment for this patient on the old date is
 * re-dated. Only when the old date is still in the FUTURE, though — the common
 * flow is the patient sitting in the chair today while the next visit is set,
 * and today's row is the record that they came; moving it would erase it.
 * Clearing the date removes that future booking for the same reason it is
 * moved: it is the same appointment.
 *
 * Returns false when the case is missing or not an ortho case, or the date is
 * not a calendar day. A booking is in the future by definition, so this checks
 * `isValidISODate`, not `isRecordableDate` (golden rule 6's exception).
 */
export const setOrthoNextAppointment = atomicMutation((
  caseId: number,
  date: string | null,
): boolean => {
  if (date !== null && !isValidISODate(date)) return false;
  const before = db.select().from(cases).where(eq(cases.id, caseId)).get();
  if (!before || treatmentCourse(before.treatmentTypeId) !== "ortho") return false;
  const oldDate = before.nextAppointment;
  if (oldDate === date) return true;

  if (!updateCaseMeta(caseId, { nextAppointment: date }, "ortho")) return false;

  const bookedOn = (day: string) =>
    db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.patientId, before.patientId),
          eq(appointments.apptDate, day),
          eq(appointments.status, "booked"),
        ),
      )
      .get();
  const movable = oldDate && oldDate > todayISO() ? bookedOn(oldDate) : undefined;
  // موعد محجوز مسبقاً في «المواعيد» لليوم الجديد نفسه هو هذا الموعد — لا
  // يُحجز مرتين، والمنقول من التاريخ القديم يُحذف بدل أن يصير نسخة ثانية.
  const alreadyBooked = date !== null ? bookedOn(date) : undefined;

  if (date === null || alreadyBooked) {
    if (movable) deleteAppointment(movable.id);
  } else if (movable) {
    updateAppointment(movable.id, {
      doctorId: movable.doctorId,
      apptDate: date,
      apptTime: movable.apptTime,
      note: movable.note,
    });
  } else {
    createAppointment({
      patientId: before.patientId,
      doctorId: before.doctorId,
      apptDate: date,
    });
  }
  return true;
});

/**
 * Delete a cash movement typed by mistake. A doctor's payout is refused: it is
 * written by «الحصيلة» together with the month's «تم الصرف» mark, and deleting
 * the cash line alone would leave the month paid with no money having left.
 */
export const deleteCashMovement = atomicMutation(
  (id: number): "ok" | "not_found" | "payout" => {
    const before = db.select().from(cashMovements).where(eq(cashMovements.id, id)).get();
    if (!before) return "not_found";
    if (before.type === "payout" || before.refTable) return "payout";
    db.delete(cashMovements).where(eq(cashMovements.id, id)).run();
    recordEdit({ entity: "cash_movements", entityId: id, action: "delete", before });
    return "ok";
  },
);

// ── Wipe (demo data removal / start-over) ───────────────────────────────────

export interface WipeCounts {
  patients: number;
  cases: number;
  payments: number;
  appointments: number;
  expenses: number;
  cashMovements: number;
  settlements: number;
  xrayFilms: number;
  caseTeeth: number;
  labEntries: number;
  assistantSettlements: number;
}

/**
 * Delete every clinical and financial record, keeping the clinic's SETUP:
 * doctors, treatment types, prices, PIN and settings all survive.
 *
 * This is what removes the demo dataset, and it is deliberately the only path
 * that does — a wipe that tried to delete "just the demo rows" would need to
 * tell demo records from real ones, and any mistake there either strands fake
 * money in the clinic's books or deletes a real patient. Erasing everything and
 * keeping the setup is the one rule with no ambiguous cases.
 *
 * The audit log goes too: it is a log OF these records, and leaving fake
 * history behind would make سجل التعديلات lie. One entry describing the wipe is
 * written afterwards, so the empty log still explains itself.
 *
 * Counters reset so implant card numbers start at 1 again for the real clinic.
 */
export const wipeAllRecords = atomicMutation((note: string): WipeCounts => {
  const count = (rows: unknown[]) => rows.length;
  const removed: WipeCounts = {
    patients: count(db.select({ id: patients.id }).from(patients).all()),
    cases: count(db.select({ id: cases.id }).from(cases).all()),
    payments: count(db.select({ id: payments.id }).from(payments).all()),
    appointments: count(db.select({ id: appointments.id }).from(appointments).all()),
    expenses: count(db.select({ id: expenses.id }).from(expenses).all()),
    cashMovements: count(db.select({ id: cashMovements.id }).from(cashMovements).all()),
    settlements: count(db.select({ id: monthlySettlements.id }).from(monthlySettlements).all()),
    // الفيلم لا يرتبط بمريض، فلا تحذفه سلسلةُ الحذف تلقائياً — ولو بقي لبقي
    // دخل أشعة تجريبي في دفاتر العيادة الحقيقية إلى الأبد. [2026-08-25]
    xrayFilms: count(db.select({ id: xrayFilms.id }).from(xrayFilms).all()),
    // 🔴 مخطط الأسنان يشير إلى الحالة، والمفاتيح الأجنبية مفعّلة — فحذف الحالات
    // قبل حذف علاماتها كان يرمي «FOREIGN KEY constraint failed» ويُلغي المسح
    // كلّه. يكفي مخطط واحد محفوظ من `/cases/[id]/teeth` كي يتعطّل المسح، وهو
    // أول خطوة في إجراء التسليم. [2026-08-28]
    caseTeeth: count(db.select({ id: caseTeeth.id }).from(caseTeeth).all()),
    // 🔴 قيود المختبر كانت تنجو من المسح بصمت: لا شيء يشير إليها فلا ترمي
    // خطأً، فتبقى مستحقات مختبر تجريبية تظهر في «الأطباء» ودفتر المختبرات
    // كلها على أنها ديون حقيقية. نفس سبب حذف الأفلام أعلاه. [2026-08-28]
    labEntries: count(db.select({ id: labEntries.id }).from(labEntries).all()),
    // A month's frozen assistant pay is a money record like a doctor's row.
    // The assistants themselves are setup (who works for whom) and stay,
    // exactly like the doctors. [2026-10-28]
    assistantSettlements: count(
      db.select({ id: assistantSettlements.id }).from(assistantSettlements).all(),
    ),
  };

  // Children before parents — foreign keys are ON.
  db.delete(payments).run();
  db.delete(appointments).run();
  // case_teeth → cases, so it must go first or the whole wipe rolls back.
  db.delete(caseTeeth).run();
  db.delete(cases).run();
  // lab_entries → patients (optional column, unused by any form today) as well
  // as doctors, which survive. Before patients, so it stays safe if that column
  // is ever wired up.
  db.delete(labEntries).run();
  db.delete(patients).run();
  db.delete(expenses).run();
  db.delete(cashMovements).run();
  db.delete(monthlySettlements).run();
  db.delete(assistantSettlements).run();
  db.delete(xrayFilms).run();
  db.delete(auditLog).run();

  db.update(counters).set({ value: 0 }).run();
  db.update(settings).set({ demoDataAt: null, updatedAt: Date.now() }).where(eq(settings.id, 1)).run();

  recordEdit({ entity: "settings", entityId: 1, action: "delete", before: removed, note });
  return removed;
});

// ── «د. عدي»: the owner's four notebook entries [قرار العيادة 2026-11-15] ────
/**
 * The owner's paper notebook had four kinds of line — عمل عادي · توصيل مبلغ ·
 * مقدمة تقويم · زراعة — and the clinic enters them in front of the patient
 * with a name and an amount. The program spread them over three screens, and
 * one had no door at all: money on a debt that lives only in the old paper
 * notebook. «توصيل مبلغ» is refused as a treatment name (it hid real balances),
 * and «استلام مبلغ» needs a case in the program, so the secretary was stuck.
 *
 * This composes the existing writes — nothing here prices or credits money in
 * a way those paths do not:
 *  - work      → a new ordinary case on the owner (`createCaseWithPayment`).
 *  - delivery  → onto a chosen ordinary case with a balance (`recordCasePayment`,
 *                credited to that case's doctor), or, with no case, ONE line
 *                «توصيل مبلغ» on the owner priced at exactly what was paid —
 *                it settles nothing else and never shows as owing.
 *  - ortho     → a down payment credited to the owner on the chosen open ortho
 *                case, or on a new open-ended one. A new case's own doctor is
 *                the clinic's other ortho doctor, so her sessions stay hers;
 *                the down payment is the owner's (2.5.1 rule, OWNER-NOTES §21).
 *  - implant   → a payment on the chosen implant card, or a new card priced at
 *                what was paid (its full price is corrected on the card).
 * One transaction: a refused payment leaves no half-made patient or case.
 */
export type OwnerEntryKind = "work" | "delivery" | "ortho" | "implant";

export type OwnerEntryFailure =
  | "no_owner"
  | "invalid_amount"
  | "future_date"
  | "price_below_paid"
  | "bad_target"
  | "no_type"
  | TreatmentTypeFailure
  | PaymentFailure;

export interface OwnerEntryInput {
  kind: OwnerEntryKind;
  patient: { id: number } | { fullName: string; phone?: string | null };
  amount: number;
  date: string;
  /** work only */
  treatmentName?: string;
  /** work only: the agreed price when more than what is paid now. */
  price?: number;
  /** delivery / ortho / implant: the patient's case to pay into; absent = new. */
  caseId?: number;
  note?: string | null;
}

export type OwnerEntryResult =
  | { ok: true; caseId: number; patientId: number }
  | { ok: false; reason: OwnerEntryFailure };

class OwnerEntryAbort extends Error {
  constructor(readonly reason: OwnerEntryFailure) {
    super(reason);
  }
}

export const OWNER_DELIVERY_KEY = "old_debt";
export const OWNER_DELIVERY_NAME = "توصيل مبلغ";

/**
 * The treatment type a paper-notebook delivery is filed under. The clinic
 * already typed «توصيل مبلغ» by hand before the guard, so that row is reused
 * rather than split into a twin; only a database without one gets a new row.
 */
function deliveryTreatmentTypeId(): number {
  const all = db.select().from(treatmentTypes).all();
  const byKey = all.find((t) => t.key === OWNER_DELIVERY_KEY);
  if (byKey) return byKey.id;
  const folded = normalizeArabic(OWNER_DELIVERY_NAME);
  const byName = all
    .filter((t) => t.settlementBucket === "normal" && normalizeArabic(t.nameAr) === folded)
    .sort((a, b) => a.id - b.id)[0];
  if (byName) return byName.id;
  const res = db
    .insert(treatmentTypes)
    .values({
      key: OWNER_DELIVERY_KEY,
      nameAr: OWNER_DELIVERY_NAME,
      nameEn: "Old notebook payment",
      settlementBucket: "normal",
      isImplant: false,
      isOrtho: false,
      isActive: true,
      sortOrder: 100,
    })
    .run();
  const id = Number(res.lastInsertRowid);
  recordEdit({
    entity: "treatment_types",
    entityId: id,
    action: "insert",
    after: { key: OWNER_DELIVERY_KEY, nameAr: OWNER_DELIVERY_NAME },
  });
  return id;
}

function payOrAbort(input: NewPaymentInput): void {
  const r = recordCasePayment(input);
  if (!r.ok) throw new OwnerEntryAbort(r.reason);
}

const recordOwnerEntryTx = sqlite.transaction(
  (input: OwnerEntryInput): { caseId: number; patientId: number } => {
    const owner = db
      .select()
      .from(doctors)
      .where(and(eq(doctors.isOwner, true), eq(doctors.isActive, true)))
      .orderBy(doctors.sortOrder)
      .get();
    if (!owner) throw new OwnerEntryAbort("no_owner");

    const amount = input.amount;
    const minAmount = input.kind === "work" ? 0 : 1;
    if (!Number.isSafeInteger(amount) || amount < minAmount) {
      throw new OwnerEntryAbort("invalid_amount");
    }
    if (!isRecordableDate(input.date)) throw new OwnerEntryAbort("future_date");

    // A chosen case must be this patient's and of the course the button names.
    // A delivery may pay an ordinary case or an implant card. [2026-12-09]
    const course: TreatmentCourse | null =
      input.kind === "ortho" ? "ortho" : input.kind === "implant" ? "implant" : input.kind === "delivery" ? "ordinary" : null;
    const allowed: TreatmentCourse[] =
      input.kind === "delivery" ? ["ordinary", "implant"] : course ? [course] : [];
    let target: typeof cases.$inferSelect | undefined;
    if (input.caseId !== undefined) {
      if (input.kind === "work" || !("id" in input.patient)) {
        throw new OwnerEntryAbort("bad_target");
      }
      target = db.select().from(cases).where(eq(cases.id, input.caseId)).get();
      if (
        !target ||
        target.patientId !== input.patient.id ||
        target.status === "cancelled" ||
        !allowed.includes(treatmentCourse(target.treatmentTypeId) as TreatmentCourse)
      ) {
        throw new OwnerEntryAbort("bad_target");
      }
    }

    // Validated before the patient is written, so a refused form adds no one.
    let workTypeId: number | null = null;
    let price = amount;
    if (input.kind === "work") {
      price = input.price ?? amount;
      if (!Number.isSafeInteger(price) || price < amount) {
        throw new OwnerEntryAbort("price_below_paid");
      }
      const t = findOrCreateTreatmentType(input.treatmentName ?? "");
      if (!t.ok) throw new OwnerEntryAbort(t.reason);
      workTypeId = t.id;
    }

    const patientId =
      "id" in input.patient
        ? input.patient.id
        : findOrCreatePatient({
            fullName: input.patient.fullName,
            phone: input.patient.phone || null,
          });
    if ("id" in input.patient && !db.select({ id: patients.id }).from(patients).where(eq(patients.id, patientId)).get()) {
      throw new OwnerEntryAbort("bad_target");
    }
    const note = input.note?.trim() || null;

    if (target) {
      const targetCourse = treatmentCourse(target.treatmentTypeId);
      // A delivery onto an implant card is marked so the owner's notebook reads
      // it as «توصيل مبلغ», as he wrote it, not as a new implant (owner-notebook.ts).
      const deliveryOnCard = input.kind === "delivery" && targetCourse === "implant";
      payOrAbort({
        caseId: target.id,
        amount,
        kind: input.kind === "ortho" ? "down_payment" : "session",
        paidDate: input.date,
        note: deliveryOnCard ? [OWNER_DELIVERY_NAME, note].filter(Boolean).join(" — ") : note,
        expectedCourse: targetCourse ?? undefined,
        // Ortho names its visit's doctor; elsewhere the case's doctor is credited.
        doctorId: input.kind === "ortho" ? owner.id : undefined,
      });
      return { caseId: target.id, patientId };
    }

    const typeOf = (pred: (t: typeof treatmentTypes.$inferSelect) => boolean) => {
      const t = db.select().from(treatmentTypes).all().find(pred);
      if (!t) throw new OwnerEntryAbort("no_type");
      return t.id;
    };

    if (input.kind === "ortho") {
      const orthoDoctor =
        db
          .select()
          .from(doctors)
          .where(
            and(eq(doctors.isActive, true), eq(doctors.doesOrtho, true), eq(doctors.isOwner, false)),
          )
          .orderBy(doctors.sortOrder)
          .get() ?? owner;
      const caseId = createCase({
        patientId,
        doctorId: orthoDoctor.id,
        treatmentTypeId: typeOf((t) => t.isOrtho || t.settlementBucket === ORTHO_BUCKET),
        openedDate: input.date,
        listPrice: 0,
        discount: 0,
        totalPrice: 0,
        downPaymentAgreed: 0,
      });
      payOrAbort({
        caseId,
        amount,
        kind: "down_payment",
        paidDate: input.date,
        note,
        expectedCourse: "ortho",
        doctorId: owner.id,
      });
      return { caseId, patientId };
    }

    const treatmentTypeId =
      input.kind === "work"
        ? workTypeId!
        : input.kind === "delivery"
          ? deliveryTreatmentTypeId()
          : typeOf((t) => t.isImplant || t.settlementBucket === "implant");
    const { caseId } = createCaseWithPayment({
      patientId,
      doctorId: owner.id,
      treatmentTypeId,
      openedDate: input.date,
      listPrice: price,
      discount: 0,
      totalPrice: price,
      firstPayment:
        amount > 0
          ? { amount, kind: input.kind === "delivery" ? "session" : "down_payment", note }
          : undefined,
    });
    return { caseId, patientId };
  },
) as unknown as (input: OwnerEntryInput) => { caseId: number; patientId: number };

export function recordOwnerEntry(input: OwnerEntryInput): OwnerEntryResult {
  try {
    return { ok: true, ...recordOwnerEntryTx(input) };
  } catch (e) {
    if (e instanceof OwnerEntryAbort) return { ok: false, reason: e.reason };
    throw e;
  }
}

export function ownerEntryFailureMessage(reason: OwnerEntryFailure): string {
  switch (reason) {
    case "no_owner":
      return "لا يوجد طبيب مالك فعّال في «الأطباء».";
    case "invalid_amount":
      return "أدخل مبلغاً صحيحاً أكبر من صفر.";
    case "future_date":
      return "لا يمكن التسجيل بتاريخ لاحق لليوم — تحقّق من السنة.";
    case "price_below_paid":
      return "السعر أقل من المبلغ المدفوع.";
    case "bad_target":
      return "الحساب المختار لا يخص هذا المريض — اختره من جديد.";
    case "no_type":
      return "نوع العلاج غير مُهيّأ في النظام.";
    case "exceeds_remaining":
      return "المبلغ أكبر من المتبقي على هذا الحساب — عدّل سعره من شاشته أولاً.";
    case "exceeds_down_payment":
      return "المبلغ أكبر من المتبقي من المقدمة المتفق عليها — إذا هي جلسة، سجّلها من شاشة التقويم.";
    case "empty_name":
    case "implant_record":
    case "ortho_record":
    case "xray_record":
    case "payment_record":
      return treatmentTypeFailureMessage(reason);
    default:
      return paymentFailureMessage(reason);
  }
}
