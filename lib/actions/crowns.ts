"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { patientById, caseRaw } from "@/lib/queries";
import {
  findOrCreatePatient,
  findOrCreateTreatmentType,
  treatmentTypeFailureMessage,
  createCaseWithPayment,
  crownNumberOwner,
  setCrownCardNo,
  crownNumberFailureMessage,
} from "@/lib/mutations";
import { normalizeDigits, parseAmount } from "@/lib/format";
import { isRecordableDate } from "@/lib/dates";
import { requireAuth } from "@/lib/auth";

/**
 * سجل الأغلفة. [2026-12-10] A crown card is an ordinary case — the doctor's
 * normal share, the normal settlement — that also carries «الرقم» from the
 * clinic's crowns notebook. Nothing here touches how money is counted.
 */
export type CrownFormState = { ok?: boolean; error?: string };

const optionalText = z.string().optional().default("");

/** Blank = undefined; anything that is not a positive whole number = "bad". */
function numberField(raw: string): number | undefined | "bad" {
  if (!raw.trim()) return undefined;
  const t = normalizeDigits(raw).trim();
  if (!/^\d+$/.test(t)) return "bad";
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : "bad";
}

function revalidateCrownScreens(patientId: number) {
  revalidatePath("/crowns");
  revalidatePath(`/patients/${patientId}`);
  revalidatePath("/patients");
  revalidatePath("/daily");
  revalidatePath("/debts");
  revalidatePath("/dashboard");
}

// ── كارت غلاف جديد ───────────────────────────────────────────────────────────
const createSchema = z.object({
  patientId: z.coerce.number().int().positive().optional(),
  fullName: z.string().trim().optional().default(""),
  phone: optionalText,
  work: z.string().trim().min(1, "اكتب العمل"),
  doctorId: z.coerce.number().int().positive("اختر الطبيب"),
  price: optionalText,
  paidNow: optionalText,
  crownCardNo: optionalText,
  date: optionalText,
});

export async function createCrownCard(
  _prev: CrownFormState,
  formData: FormData,
): Promise<CrownFormState> {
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

  const cardNo = numberField(d.crownCardNo);
  if (cardNo === "bad") return { error: crownNumberFailureMessage("invalid") };
  if (cardNo !== undefined && crownNumberOwner(cardNo) !== null) {
    return { error: crownNumberFailureMessage("taken") };
  }
  if (!d.date || !isRecordableDate(d.date)) {
    return { error: "التاريخ غير صحيح — لا يمكن تسجيل غلاف بتاريخ لاحق لليوم" };
  }

  // المبالغ تُحسب هنا — لا يُوثق بأي رقم محسوب في المتصفّح.
  const total = parseAmount(d.price);
  const paidNow = parseAmount(d.paidNow);
  if (total < 0 || paidNow < 0) return { error: "المبالغ يجب أن تكون موجبة" };
  if (paidNow > total) return { error: "الواصل أكبر من المبلغ الكامل" };

  // Last, because both can write: a new name becomes a treatment type, a new
  // patient a file. Nothing is created for a form that was going to fail.
  const treatment = findOrCreateTreatmentType(d.work);
  if (!treatment.ok) return { error: treatmentTypeFailureMessage(treatment.reason) };
  const patientId =
    d.patientId ?? findOrCreatePatient({ fullName: d.fullName, phone: d.phone || null });

  createCaseWithPayment({
    patientId,
    doctorId: d.doctorId,
    treatmentTypeId: treatment.id,
    openedDate: d.date,
    listPrice: total,
    discount: 0,
    totalPrice: total,
    crownCardNo: cardNo ?? null,
    firstPayment: paidNow > 0 ? { amount: paidNow, kind: "down_payment" } : undefined,
  });

  revalidateCrownScreens(patientId);
  return { ok: true };
}

// ── إعطاء رقم / تغييره ───────────────────────────────────────────────────────
const numberSchema = z.object({
  caseId: z.coerce.number().int().positive(),
  crownCardNo: optionalText,
});

export async function setCrownNumberAction(
  _prev: CrownFormState,
  formData: FormData,
): Promise<CrownFormState> {
  await requireAuth();
  const parsed = numberSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "حالة غير صالحة" };
  const no = numberField(parsed.data.crownCardNo);
  if (no === "bad") return { error: crownNumberFailureMessage("invalid") };
  const existing = caseRaw(parsed.data.caseId);
  if (!existing) return { error: crownNumberFailureMessage("not_found") };

  // فارغ = يُمسح الرقم ويرجع الغلاف «بلا رقم».
  const result = setCrownCardNo(parsed.data.caseId, no ?? null);
  if (!result.ok) return { error: crownNumberFailureMessage(result.reason) };

  revalidateCrownScreens(existing.patientId);
  return { ok: true };
}
