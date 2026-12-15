"use client";

import { formatDateAr } from "@/lib/dates";

/**
 * A daily-page dialog opens on the date of the page being viewed, not on
 * today. Back-entering last week's notebook and then typing today's work
 * saved it under the old day — it never showed on today's page, so the
 * clinic typed it again and again. [2026-12-15] Shown under every date
 * field there: says the day it will be saved under, one click back to today.
 */
export function NotTodayNote({
  value,
  today,
  onToday,
}: {
  value: string;
  today: string;
  onToday: () => void;
}) {
  if (!value || value === today) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/60 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
    >
      <span>
        ⚠ ينحفظ بتاريخ {formatDateAr(value)} — مو اليوم ({formatDateAr(today)})
      </span>
      <button type="button" onClick={onToday} className="min-h-9 font-bold underline underline-offset-4">
        خلّيه اليوم
      </button>
    </div>
  );
}
