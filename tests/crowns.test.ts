import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

// سجل الأغلفة: a crown is an ordinary case with an optional notebook number.
// The register lists numbered crowns and unnumbered «تغليف» work; money is
// untouched. Made-up names: the repo is public. [2026-12-10]
const testDir = mkdtempSync(path.join(tmpdir(), "zuha-crowns-"));
process.env.ZUHA_DB = path.join(testDir, "crowns.db");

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
  doctor = Number(dbClient.db.insert(schema.doctors).values({ name: "د. تجربة", doesNormal: true }).run().lastInsertRowid);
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

function work(name: string) {
  const r = mutations.findOrCreateTreatmentType(name);
  assert.ok(r.ok);
  return r.id;
}

function open(fullName: string, treatmentTypeId: number, opts: { crownCardNo?: number; paid?: number } = {}) {
  const patientId = mutations.createPatient({ fullName });
  return mutations.createCaseWithPayment({
    patientId, doctorId: doctor, treatmentTypeId, openedDate: "2026-12-01",
    listPrice: 300_000, discount: 0, totalPrice: 300_000, crownCardNo: opts.crownCardNo,
    firstPayment: opts.paid ? { amount: opts.paid, kind: "down_payment" } : undefined,
  }).caseId;
}

test("the register: numbered crowns first, then «تغليف» work waiting for a number", () => {
  assert.equal(queries.nextCrownNumber(), null, "no guess before the first number");
  const oldWork = open("مريض أول", work("تغليفات"));
  open("مريض حشوة", work("حشوه ضوئيه"));
  open("مريض زراعة", implant, { crownCardNo: 77 });
  const numbered = open("مريض ثاني", work("غلاف زركون"), { crownCardNo: 140, paid: 100_000 });

  const rows = queries.crownIndex();
  assert.deepEqual(rows.map((r) => r.id), [numbered, oldWork]);
  assert.equal(rows[0].paid, 100_000);
  assert.equal(rows[0].remaining, 200_000);
  assert.equal(rows[1].crownCardNo, null);
  assert.equal(queries.nextCrownNumber(), 141);
  assert.deepEqual(queries.crownIndex("140").map((r) => r.id), [numbered]);
});

test("a crown number is given, refused when taken, refused on implants, and cleared", () => {
  const a = open("مريض ثالث", work("تغليف"));
  const used = queries.crownIndex().find((r) => r.crownCardNo === 140)!;
  assert.deepEqual(mutations.setCrownCardNo(a, 140), { ok: false, reason: "taken" });
  assert.deepEqual(mutations.setCrownCardNo(a, 141), { ok: true });
  assert.equal(queries.nextCrownNumber(), 142);
  assert.ok(used);

  const imp = open("مريض رابع", implant);
  assert.deepEqual(mutations.setCrownCardNo(imp, 150), { ok: false, reason: "not_ordinary" });

  assert.deepEqual(mutations.setCrownCardNo(a, null), { ok: true });
  assert.equal(queries.crownIndex().find((r) => r.id === a)?.crownCardNo, null, "still listed: it is «تغليف»");

  assert.throws(() => open("مريض خامس", work("تغليف"), { crownCardNo: 140 }), /already used/);
});
