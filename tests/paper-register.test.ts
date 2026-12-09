import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { eq } from "drizzle-orm";

// The paper implant register (cards 1–825) imported from the owner's file,
// and app cards given their paper number only when the name agrees. Made-up
// names: the repo is public. [2026-12-09]
const testDir = mkdtempSync(path.join(tmpdir(), "zuha-paper-"));
process.env.ZUHA_DB = path.join(testDir, "paper.db");

let dbClient: typeof import("@/lib/db/client");
let schema: typeof import("@/lib/db/schema");
let mutations: typeof import("@/lib/mutations");
let queries: typeof import("@/lib/queries");
let doctor: number;
let implant: number;

before(async () => {
  dbClient = await import("@/lib/db/client");
  schema = await import("@/lib/db/schema");
  mutations = await import("@/lib/mutations");
  queries = await import("@/lib/queries");
  migrate(dbClient.db, { migrationsFolder: path.resolve("drizzle") });
  doctor = Number(dbClient.db.insert(schema.doctors).values({ name: "د. المالك", isOwner: true, doesImplants: true }).run().lastInsertRowid);
  implant = Number(
    dbClient.db.insert(schema.treatmentTypes)
      .values({ key: "implant", nameAr: "زراعة", nameEn: "implant", settlementBucket: "implant", isImplant: true })
      .run().lastInsertRowid,
  );
});

after(() => {
  dbClient.sqlite.close();
  rmSync(testDir, { recursive: true, force: true });
});

const caseOf = (id: number) => dbClient.db.select().from(schema.cases).where(eq(schema.cases.id, id)).get()!;
const nameOf = (id: number) => dbClient.db.select().from(schema.patients).where(eq(schema.patients.id, id)).get()!.fullName;
function card(fullName: string, no: number) {
  const patientId = mutations.createPatient({ fullName });
  const caseId = mutations.createCase({
    patientId, doctorId: doctor, treatmentTypeId: implant, openedDate: "2026-11-02",
    listPrice: 500_000, discount: 0, totalPrice: 500_000, implantCardNo: no, accountSeqNo: no,
  });
  return { patientId, caseId };
}

test("app cards take their paper number only when the paper agrees by name", () => {
  const byName = card("كاظم جواد علي", 11); // no number typed: found by name
  const typed = card("سعاد كريم حسن \\ 676", 38); // typed old number, same name on paper
  const wrongTyped = card("هدى سالم \\ 610", 23); // 610 is someone else on paper
  const unknown = card("مريض غير موجود", 32);
  const already = card("نادية فاضل", 500); // already on its paper number
  const r = mutations.importPaperArchive([
    { no: 815, name: "كاظم جواد علي", seq: 309 },
    { no: 676, name: "سعاد كريم حسن", seq: null },
    { no: 610, name: "منى رحيم", seq: 63 },
    { no: 615, name: "هدي سالم" },
    { no: 500, name: "نادية فاضل", seq: 200 },
    { no: 1, name: "أول كارت" },
    { no: 900, name: "رقم خارج السجل الورقي" },
  ]);
  assert.equal(r.imported, 6, "card 900 is not a paper number");

  assert.equal(caseOf(byName.caseId).implantCardNo, 815);
  assert.equal(caseOf(byName.caseId).accountSeqNo, 309);
  assert.equal(caseOf(typed.caseId).implantCardNo, 676);
  assert.equal(caseOf(typed.caseId).accountSeqNo, null, "app sequence cleared, paper had none");
  assert.equal(nameOf(typed.patientId), "سعاد كريم حسن");
  // «\ 610» names someone else; the patient's own paper card (615) is unique by name.
  assert.equal(caseOf(wrongTyped.caseId).implantCardNo, 615);
  assert.equal(caseOf(unknown.caseId).implantCardNo, 32);
  assert.equal(caseOf(already.caseId).implantCardNo, 500);
  assert.equal(caseOf(already.caseId).accountSeqNo, 500, "a card the paper agrees with is not touched");

  assert.equal(mutations.importPaperArchive([{ no: 1, name: "أول كارت" }]).fixed.length, 0, "runs again safely");
});

test("the register runs from paper card 1 to the last app card", () => {
  const rows = queries.implantIndex({});
  assert.equal(rows[0].implantCardNo, 1);
  assert.equal(rows[0].paper, true);
  assert.equal(rows[0].remaining, 0);
  // A paper number an app card now carries is shown once, as the app card.
  assert.equal(rows.filter((x) => x.implantCardNo === 815).length, 1);
  assert.equal(rows.find((x) => x.implantCardNo === 815)!.paper, false);
  assert.ok(queries.implantIndex({ status: "paper" }).every((x) => x.paper));
  assert.ok(queries.implantIndex({ balance: "debt" }).every((x) => !x.paper));
  assert.equal(queries.implantIndex({ q: "منى" }).length, 1);
});

test("no paper card ever reaches the money", () => {
  const sumRemaining = queries.implantIndex({ status: "paper" }).reduce((a, r) => a + r.remaining, 0);
  assert.equal(sumRemaining, 0);
  // Card 826 (paper ends at 825); the made-up card above carries seq 500.
  assert.deepEqual(queries.nextImplantNumbers(), { implantCardNo: 826, accountSeqNo: 501 });
});
