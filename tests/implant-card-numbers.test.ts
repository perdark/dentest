import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";

// Implant cards continue the clinic's paper register (last card 825, last
// account sequence 321), and the paper number typed into a patient's name
// moves to the card once. [قرار العيادة 2026-12-06]
const testDir = mkdtempSync(path.join(tmpdir(), "zuha-card-numbers-"));
process.env.ZUHA_DB = path.join(testDir, "card-numbers.db");

let dbClient: typeof import("@/lib/db/client");
let schema: typeof import("@/lib/db/schema");
let mutations: typeof import("@/lib/mutations");
let utils: typeof import("@/lib/server-utils");
let doctor: number;
let implant: number;

before(async () => {
  dbClient = await import("@/lib/db/client");
  schema = await import("@/lib/db/schema");
  mutations = await import("@/lib/mutations");
  utils = await import("@/lib/server-utils");
  migrate(dbClient.db, { migrationsFolder: path.resolve("drizzle") });
  doctor = Number(
    dbClient.db.insert(schema.doctors).values({ name: "د. المالك", isOwner: true, doesImplants: true }).run()
      .lastInsertRowid,
  );
  implant = Number(
    dbClient.db
      .insert(schema.treatmentTypes)
      .values({ key: "implant", nameAr: "زراعة", nameEn: "implant", settlementBucket: "implant", isImplant: true })
      .run().lastInsertRowid,
  );
});

after(() => {
  dbClient.sqlite.close();
  rmSync(testDir, { recursive: true, force: true });
});

const patientOf = (id: number) =>
  dbClient.db.select().from(schema.patients).where(eq(schema.patients.id, id)).get()!;
const caseOf = (id: number) =>
  dbClient.db.select().from(schema.cases).where(eq(schema.cases.id, id)).get()!;

function card(fullName: string, implantCardNo?: number) {
  const patientId = mutations.createPatient({ fullName });
  const caseId = mutations.createCase({
    patientId,
    doctorId: doctor,
    treatmentTypeId: implant,
    openedDate: "2026-11-02",
    listPrice: 1_000_000,
    discount: 0,
    totalPrice: 1_000_000,
    implantCardNo,
    accountSeqNo: implantCardNo,
  });
  return { patientId, caseId };
}

test("reading the paper number out of a name", () => {
  assert.equal(mutations.paperCardNumberIn("مريض الكارت \\ 843"), 843);
  assert.equal(mutations.paperCardNumberIn("مريض بلا مسافة\\838"), 838);
  assert.equal(mutations.paperCardNumberIn("مريض برقمين \\ 736 \\ 848"), 848);
  assert.equal(mutations.paperCardNumberIn("زينب \\ ٨٤٥"), 845);
  // An old card from before Zuha is not a card number.
  assert.equal(mutations.paperCardNumberIn("مريض برقم قديم \\481"), null);
  assert.equal(mutations.paperCardNumberIn("بلا رقم"), null);
});

test("old cards take their paper number; the name loses it", () => {
  const a = card("مريض الكارت \\ 843", 33);
  const b = card("مريض برقمين \\ 736 \\ 848", 36);
  const c = card("مريض برقم قديم \\481", 40);
  const d = card("مريض بلا رقم", 12);
  // A patient with no implant card keeps the number in the name.
  const lone = mutations.createPatient({ fullName: "مريض بلا بطاقة\\ 837" });

  assert.equal(mutations.adoptPaperCardNumbers(), 2);

  assert.equal(caseOf(a.caseId).implantCardNo, 843);
  assert.equal(patientOf(a.patientId).fullName, "مريض الكارت");
  assert.equal(caseOf(b.caseId).implantCardNo, 848);
  assert.equal(patientOf(b.patientId).fullName, "مريض برقمين \\ 736");
  assert.equal(caseOf(c.caseId).implantCardNo, 40);
  assert.equal(patientOf(c.patientId).fullName, "مريض برقم قديم \\481");
  assert.equal(caseOf(d.caseId).implantCardNo, 12);
  assert.equal(patientOf(lone).fullName, "مريض بلا بطاقة\\ 837");
  // The seq is untouched — the clinic has no paper seq for these cards.
  assert.equal(caseOf(a.caseId).accountSeqNo, 33);

  const notes = dbClient.db.select().from(schema.auditLog).all().map((r) => r.note);
  assert.ok(notes.includes("رقم الكارت الورقي من اسم المريض"));
});

test("it runs once: a number typed into a name later is left alone", () => {
  const e = card("مريض جديد \\ 900", 50);
  assert.equal(mutations.adoptPaperCardNumbers(), 0);
  assert.equal(caseOf(e.caseId).implantCardNo, 50);
  assert.equal(patientOf(e.patientId).fullName, "مريض جديد \\ 900");
});

test("a new card continues after the largest card and never below the paper register", () => {
  // Largest card is 848, largest seq is 50 (< 321).
  assert.deepEqual(utils.nextImplantNumbers(), { implantCardNo: 849, accountSeqNo: 322 });
});

test("«رقم الحساب» is typed, never offered, and can be cleared", () => {
  const blank = card("بلا رقم حساب", 860);
  assert.equal(caseOf(blank.caseId).accountNo, null);

  const patientId = mutations.createPatient({ fullName: "برقم حساب" });
  const caseId = mutations.createCase({
    patientId,
    doctorId: doctor,
    treatmentTypeId: implant,
    openedDate: "2026-11-02",
    listPrice: 1_000_000,
    discount: 0,
    totalPrice: 1_000_000,
    accountNo: 1450,
  });
  assert.equal(caseOf(caseId).accountNo, 1450);
  // It does not move the other two numbers.
  assert.equal(caseOf(caseId).implantCardNo, 861);

  assert.equal(mutations.updateImplantCardRecord(caseId, { accountNo: 1451 }), true);
  assert.equal(caseOf(caseId).accountNo, 1451);
  assert.equal(mutations.updateImplantCardRecord(caseId, { accountNo: null }), true);
  assert.equal(caseOf(caseId).accountNo, null);
  assert.equal(mutations.updateImplantCardRecord(caseId, { accountNo: -3 }), false);
});
