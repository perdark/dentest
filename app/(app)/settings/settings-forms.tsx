"use client";

import { useActionState, useEffect, useRef, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  CircleQuestionMark,
  Database,
  RotateCcw,
} from "lucide-react";
import {
  changePin,
  backupDb,
  restoreBackup,
  cancelRestore,
  restartTutorial,
  type PinState,
  type SettingsState,
  type BackupFile,
  type RestoreState,
} from "@/lib/actions/settings";
import { formatNumber } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SubmitButton } from "@/components/forms/submit-button";
import { NativeSelect } from "@/components/forms/native-select";

function FormError({ state }: { state: SettingsState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-destructive text-sm">
      {state.error}
    </p>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${formatNumber(Math.round(bytes / 1024))} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} م.ب`;
}

// ── رمز الدخول ───────────────────────────────────────────────────────────────
function PinSection() {
  const [state, formAction] = useActionState<PinState, FormData>(changePin, {});
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.ok) {
      toast.success("تم تغيير رمز الدخول");
      formRef.current?.reset();
    }
  }, [state]);

  return (
    <form ref={formRef} action={formAction}>
      <Card data-tour="settings-pin">
        <CardHeader>
          <CardTitle>رمز الدخول</CardTitle>
          <CardDescription>غيّر رمز الدخول المشترك للعيادة.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="oldPin">الرمز الحالي</Label>
            <Input
              id="oldPin"
              name="oldPin"
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              className="h-11 text-center tracking-widest"
              placeholder="••••"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="newPin">الرمز الجديد</Label>
            <Input
              id="newPin"
              name="newPin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              className="h-11 text-center tracking-widest"
              placeholder="••••"
            />
            <p className="text-muted-foreground text-sm">4 أرقام على الأقل.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirmPin">تأكيد الرمز الجديد</Label>
            <Input
              id="confirmPin"
              name="confirmPin"
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              className="h-11 text-center tracking-widest"
              placeholder="••••"
            />
            <p className="text-muted-foreground text-sm">
              أعد كتابة الرمز الجديد. خطأ مطبعي هنا يعني فقدان الدخول إلى النظام.
            </p>
          </div>
          {state.error ? (
            <p role="alert" className="text-destructive text-sm">
              {state.error}
            </p>
          ) : null}
        </CardContent>
        <CardFooter>
          <SubmitButton pendingText="جارٍ التغيير…" className="h-11 w-full sm:ms-auto sm:w-auto">
            تغيير الرمز
          </SubmitButton>
        </CardFooter>
      </Card>
    </form>
  );
}

// ── النسخ الاحتياطي ──────────────────────────────────────────────────────────
function BackupSection({ backups }: { backups: BackupFile[] }) {
  const [pending, startTransition] = useTransition();

  function handleBackup() {
    startTransition(async () => {
      const res = await backupDb();
      if (res.ok) {
        toast.success("تم إنشاء النسخة الاحتياطية", { description: res.file });
      } else {
        toast.error("تعذّر إنشاء النسخة", { description: res.error });
      }
    });
  }

  return (
    <Card data-tour="settings-backup">
      <CardHeader>
        <CardTitle>النسخ الاحتياطي</CardTitle>
        <CardDescription>
          احفظ نسخة من قاعدة البيانات في مجلد <span dir="ltr">backups</span> داخل المشروع.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button
          type="button"
          onClick={handleBackup}
          disabled={pending}
          className="h-11 w-full sm:w-auto"
        >
          <Database className="size-4" />
          {pending ? "جارٍ النسخ…" : "نسخ قاعدة البيانات الآن"}
        </Button>

        {backups.length > 0 ? (
          <div className="space-y-2">
            <p className="text-muted-foreground text-sm font-medium">النسخ المحفوظة</p>
            <ul className="divide-y rounded-lg border">
              {backups.map((b) => (
                <li key={b.name} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="truncate font-mono text-sm" dir="ltr">
                    {b.name}
                  </span>
                  <span className="text-muted-foreground shrink-0 text-sm">
                    {formatBytes(b.size)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">لا توجد نسخ محفوظة بعد.</p>
        )}
      </CardContent>
    </Card>
  );
}

// ── الاستعادة ────────────────────────────────────────────────────────────────
/**
 * ⚠️ الاستعادة لا تحدث فوراً — تُجهَّز وتُطبَّق عند التشغيل القادم، لأن قاعدة
 * البيانات مفتوحة ما دام البرنامج يعمل. الشاشة تقول ذلك صراحةً: العيادة يجب أن
 * تعرف أن سجلاتها لم تتغيّر بعدُ، وأن الإغلاق وإعادة الفتح هما ما يُتمّان العمل.
 */
function RestoreSection({
  backups,
  pending,
}: {
  backups: BackupFile[];
  pending: string | null;
}) {
  const [state, action] = useActionState<RestoreState, FormData>(restoreBackup, {});
  const seen = useRef<RestoreState | null>(null);
  const [cancelling, startCancel] = useTransition();
  const router = useRouter();

  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok) toast.success("جُهِّزت الاستعادة", { description: state.message });
  }, [state]);

  function handleCancel() {
    startCancel(async () => {
      const res = await cancelRestore();
      if (res.ok) {
        toast.success("أُلغيت الاستعادة", { description: res.message });
        router.refresh();
      } else {
        toast.error("تعذّر الإلغاء", { description: res.error });
      }
    });
  }

  return (
    <Card data-tour="settings-restore">
      <CardHeader>
        <CardTitle>استعادة نسخة محفوظة</CardTitle>
        <CardDescription>
          إرجاع سجلات العيادة إلى ما كانت عليه يوم أُخذت النسخة.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {pending ? (
          <div className="border-primary/40 bg-primary/5 space-y-3 rounded-lg border p-3">
            <p className="text-base font-medium">استعادة بانتظار التشغيل القادم</p>
            <p className="text-muted-foreground text-sm">
              أغلق البرنامج الآن وافتحه من جديد لتُطبَّق. لن يتغيّر شيء قبل ذلك.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={handleCancel}
              disabled={cancelling}
              className="h-11 w-full sm:w-auto"
            >
              {cancelling ? "جارٍ الإلغاء…" : "إلغاء الاستعادة"}
            </Button>
          </div>
        ) : backups.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            لا توجد نسخ محفوظة بعد. خُذ نسخة من القسم أعلاه أولاً.
          </p>
        ) : (
          <form action={action} className="space-y-3 rounded-lg border p-3">
            <p className="text-muted-foreground text-sm">
              تُستبدل كل السجلات الحالية بما في النسخة المختارة.{" "}
              <strong>يُحفظ ما لديك الآن في نسخة جديدة تلقائياً</strong> قبل أي شيء،
              فالتراجع ممكن دائماً.
            </p>
            <div className="space-y-2">
              <Label htmlFor="restore-name">النسخة</Label>
              <NativeSelect id="restore-name" name="name" defaultValue={backups[0].name}>
                {backups.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name} — {formatBytes(b.size)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="restore-confirm">اكتب كلمة «استعادة» للتأكيد</Label>
              <Input
                id="restore-confirm"
                name="confirm"
                autoComplete="off"
                placeholder="استعادة"
                className="h-11 sm:max-w-48"
              />
            </div>
            <FormError state={state} />
            <SubmitButton className="h-11 w-full sm:w-auto">
              <RotateCcw className="size-4" />
              تجهيز الاستعادة
            </SubmitButton>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ── الشرح التعريفي ───────────────────────────────────────────────────────────
function TutorialSection() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // 🔴 كان الزر يمسح `localStorage` وحده، بينما الجولات المُشاهَدة صارت تُحفظ في
  // قاعدة البيانات (`settings.tours_seen`، انظر lib/tour-state.ts) — فكان يُعلن
  // «سيبدأ الشرح من جديد» ولا يتغيّر شيء. المسح الآن على الخادم.
  function restart() {
    startTransition(async () => {
      const res = await restartTutorial();
      if (!res.ok) {
        toast.error("تعذّرت إعادة الشرح", { description: res.error });
        return;
      }
      // الجولة تفتح وحدها فقط على نظام بلا سجلات (components/tour.tsx) — عيادة تعمل
      // لا تُقاطَع. فالرسالة تقول ما سيحدث فعلاً بدل وعدٍ لا يتحقق.
      toast.success(
        res.autoStart ? "سيبدأ الشرح من جديد" : "أُعيد ضبط الشرح",
        res.autoStart
          ? undefined
          : { description: "اضغط زر «؟» أعلى أي شاشة لبدء شرحها." },
      );
      router.push("/dashboard");
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>الشرح التعريفي</CardTitle>
        <CardDescription>
          جولة قصيرة تشرح كل شاشة. تبدأ وحدها أول مرة، ويمكن إعادتها في أي وقت — أو
          فتح «الدليل» من القائمة لقراءة الشرح كاملاً وطباعته.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          onClick={restart}
          disabled={pending}
          className="h-11"
        >
          <CircleQuestionMark className="size-4" />
          {pending ? "جارٍ الإعادة…" : "إعادة تشغيل الشرح"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11"
          nativeButton={false}
          render={<Link href="/help" />}
        >
          <BookOpen className="size-4" />
          فتح الدليل
        </Button>
      </CardContent>
    </Card>
  );
}

// ── البدء من جديد ────────────────────────────────────────────────────────────
export function SettingsForms({
  backups,
  pendingRestoreName,
}: {
  backups: BackupFile[];
  pendingRestoreName: string | null;
}) {
  return (
    <div className="space-y-6">
      {/* «الصندوق» (بداية حساب النقد والرصيد الافتتاحي) أُزيلت 2026-12-08: كانت
          تغذّي «النقد المتوفر» الكلّي، والعيادة تعدّ نقد الشهر فقط. [قرار المالك] */}
      {/* «إعدادات الحساب» و«البدء من جديد» أُزيلتا من الشاشة (2026-12-08): قواعد
          ثابتة لهذه العيادة تُعرض كأن البرنامج منتج عام، وزر مسح كل السجلات لا مكان
          له في برنامج شغّال. القيم باقية في القاعدة كما هي. [قرار المالك] */}
      <PinSection />
      <BackupSection backups={backups} />
      <RestoreSection backups={backups} pending={pendingRestoreName} />
      <TutorialSection />
    </div>
  );
}
