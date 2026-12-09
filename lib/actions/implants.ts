"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { listTreatmentTypes, patientById } from "@/lib/queries";
import {
  findOrCreatePatient,
  createCaseWithPayment,
  updatePatient,
  updateImplantCardRecord,
  importPaperArchive,
} from "@/lib/mutations";
import { normalizeDigits, parseAmount } from "@/lib/format";
import { todayISO, isRecordableDate } from "@/lib/dates";
import { requireAuth } from "@/lib/auth";

export type ImplantFormState = { ok?: boolean; error?: string };

const optionalText = z.string().optional().default("");

/** رقم الكارت / تسلسل الحساب: فارغ = undefined، وأي رقم غير موجب يُرفض. */
function seqField(raw: string): number | undefined | "bad" {
  if (!raw.trim()) return undefined;
  const t = normalizeDigits(raw).trim();
  if (!/^\d+$/.test(t)) return "bad";
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : "bad";
}

/**
 * «الجهاز» was dropped from the implant card — the clinic does not record an
 * implant system per case, so the field only ever collected blanks. The column
 * stays in the database so the few cards that do carry a value keep it; no
 * screen writes it any more.
 */

// ── إنشاء بطاقة زراعة جديدة ───────────────────────────────────────────────────
const createSchema = z.object({
  // Set when «مريض مسجّل» was picked; otherwise a new patient is made from
  // the name and phone typed on the card.
  patientId: z.coerce.number().int().positive().optional(),
  fullName: z.string().trim().optional().default(""),
  phone: optionalText,
  doctorId: z.coerce.number().int().positive("اختر الطبيب المعالج"),
  address: optionalText,
  price: optionalText,
  discount: optionalText,
  downPayment: optionalText,
  date: optionalText,
  implantCardNo: optionalText,
  accountSeqNo: optionalText,
  accountNo: optionalText,
});

export async function createImplantCard(
  _prev: ImplantFormState,
  formData: FormData,
): Promise<ImplantFormState> {
  await requireAuth();
  const parsed = createSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "تحقق من البيانات المُدخلة" };
  }
  const d = parsed.data;
  if (d.patientId !== undefined) {
    if (!patientById(d.patientId)) return { error: "المريض المختار غير موجود" };
  } else if (!d.fullName) {
    return { error: "اسم المريض مطلوب" };
  }

  const cardNo = seqField(d.implantCardNo);
  const seqNo = seqField(d.accountSeqNo);
  if (cardNo === "bad") return { error: "رقم الكارت يجب أن يكون رقماً موجباً" };
  if (seqNo === "bad") return { error: "تسلسل الحساب يجب أن يكون رقماً موجباً" };
  const accountNo = seqField(d.accountNo);
  if (accountNo === "bad") return { error: "رقم الحساب يجب أن يكون رقماً موجباً" };

  const implantType = listTreatmentTypes().find((t) => t.isImplant);
  if (!implantType) {
    return { error: "لم يتم العثور على نوع علاج الزراعة في النظام" };
  }

  // كل المبالغ تُحسب على الخادم — لا نثق بأي إجمالي من المتصفّح.
  const date = d.date && isRecordableDate(d.date) ? d.date : todayISO();
  const price = Math.max(0, parseAmount(d.price));
  const discount = Math.max(0, parseAmount(d.discount));
  const total = Math.max(0, price - discount);
  const downPayment = Math.max(0, parseAmount(d.downPayment));
  if (downPayment > total) {
    return { error: "الدفعة الأولى أكبر من إجمالي العلاج" };
  }

  const patientId =
    d.patientId ??
    findOrCreatePatient({
      fullName: d.fullName,
      phone: d.phone || null,
      address: d.address || null,
    });

  // العنوان يخصّ المريض لا البطاقة: مريض مسجّل بلا عنوان في ملفّه يأخذ العنوان
  // المكتوب هنا. عنوان موجود في الملف لا يُستبدل من نموذج سريع — تعديله من
  // «تعديل البطاقة» أو من ملف المريض. [2026-09-27]
  const address = d.address.trim();
  if (address && !patientById(patientId)?.address) {
    updatePatient(patientId, { address });
  }

  createCaseWithPayment({
    patientId,
    doctorId: d.doctorId,
    treatmentTypeId: implantType.id,
    openedDate: date,
    listPrice: price,
    discount,
    totalPrice: total,
    // يبقى على البطاقة أيضاً: سجلّ للعنوان يوم فُتحت. [2026-09-27]
    address: address || null,
    implantCardNo: cardNo,
    accountSeqNo: seqNo,
    accountNo: accountNo ?? null,
    firstPayment: { amount: downPayment, kind: "down_payment" },
  });

  revalidatePath("/implants");
  revalidatePath("/dashboard");
  revalidatePath(`/patients/${patientId}`);
  return { ok: true };
}

// ── تعديل بيانات البطاقة ──────────────────────────────────────────────────────
const updateSchema = z.object({
  caseId: z.coerce.number().int().positive(),
  // الحقلان غائبان من النموذج أحياناً: «كلفة المختبر» تُخفى حين لا يُخصم
  // المختبر من حصة الطبيب. الغائب لا يُمسّ — قيمة مخفية لا تُصفَّر. [2026-09-27]
  address: z.string().optional(),
  labCost: z.string().optional(),
  // السعر الكلي قبل الخصم — الإجمالي مشتقّ منه على الخادم، لا يُرسَل من المتصفّح.
  price: optionalText,
  discount: optionalText,
  status: z.enum(["open", "completed", "cancelled"]),
  notes: optionalText,
  implantCardNo: optionalText,
  accountSeqNo: optionalText,
  accountNo: optionalText,
});

export async function updateImplantCard(
  _prev: ImplantFormState,
  formData: FormData,
): Promise<ImplantFormState> {
  await requireAuth();
  const parsed = updateSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "تحقق من البيانات المُدخلة" };
  }
  const d = parsed.data;

  // الإجمالي يُشتقّ دائماً من السعر والخصم حتى لا ينكسر
  // الثابت total = listPrice − discount عند التعديل. [A3]
  const price = Math.max(0, parseAmount(d.price));
  const discount = Math.max(0, parseAmount(d.discount));
  if (discount > price) {
    return { error: "الخصم أكبر من السعر الكلي" };
  }
  // فارغ في التعديل = لا يُمسّ الرقم المحفوظ.
  const cardNo = seqField(d.implantCardNo);
  const seqNo = seqField(d.accountSeqNo);
  if (cardNo === "bad") return { error: "رقم الكارت يجب أن يكون رقماً موجباً" };
  if (seqNo === "bad") return { error: "تسلسل الحساب يجب أن يكون رقماً موجباً" };
  // رقم الحساب يُكتب باليد وقد يكون فارغاً: الفارغ في التعديل يمسحه.
  const accountNo = seqField(d.accountNo);
  if (accountNo === "bad") return { error: "رقم الحساب يجب أن يكون رقماً موجباً" };

  // `device` is deliberately absent: updateCaseMeta patches only the keys it
  // is given, so an edit no longer blanks a value the screen cannot show.
  // The same holds for `labCost` when the field was hidden.
  // «العنوان» يُكتب في ملف المريض — انظر `updateImplantCardRecord`.
  const updated = updateImplantCardRecord(
    d.caseId,
    {
      ...(d.labCost !== undefined
        ? { labCost: Math.max(0, parseAmount(d.labCost)) }
        : {}),
      listPrice: price,
      discount,
      totalPrice: price - discount,
      status: d.status,
      notes: d.notes.trim() || null,
      ...(cardNo !== undefined ? { implantCardNo: cardNo } : {}),
      ...(seqNo !== undefined ? { accountSeqNo: seqNo } : {}),
      accountNo: accountNo ?? null,
    },
    d.address === undefined ? undefined : d.address.trim() || null,
  );
  if (!updated) {
    return { error: "تعذّر تحديث البطاقة؛ تحقق من النوع ومن أن الإجمالي لا يقل عن المدفوع" };
  }

  revalidatePath("/implants");
  revalidatePath(`/implants/${d.caseId}`);
  revalidatePath("/dashboard");
  // العنوان صار في ملف المريض.
  revalidatePath("/patients/[id]", "page");
  return { ok: true };
}

// ── Paper register import (سجل الزراعة الورقي) [2026-12-09] ─────────────────
export type PaperImportState = { ok?: boolean; error?: string; message?: string };

/**
 * The file the owner brings: a JSON array of { no, name, seq } built from the
 * clinic's «تسلسل الزراعه» folders. Read here, written by `importPaperArchive`.
 */
export async function importPaperArchiveAction(
  _prev: PaperImportState,
  formData: FormData,
): Promise<PaperImportState> {
  await requireAuth();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "اختاري ملف السجل الورقي" };
  if (file.size > 2_000_000) return { error: "الملف كبير — هذا مو ملف السجل الورقي" };
  let rows: unknown;
  try {
    rows = JSON.parse(await file.text());
  } catch {
    return { error: "الملف مو ملف السجل الورقي (ما ينقرا)" };
  }
  const parsed = z
    .array(z.object({ no: z.number(), name: z.string(), seq: z.number().nullable().optional() }))
    .safeParse(rows);
  if (!parsed.success || parsed.data.length === 0) return { error: "الملف مو ملف السجل الورقي" };
  const r = importPaperArchive(parsed.data);
  revalidatePath("/implants");
  return {
    ok: true,
    message: `انضافت ${r.imported} كارت ورقي، وتصلّح رقم ${r.fixed.length} بطاقة.`,
  };
}

