# HANDOFF — Zuha

## الآن  (updated 2026-12-15)
- **2.8.1 pushed + tagged by Claude 2026-12-15** (`ee8ed91`): yellow warning under every daily-dialog
  date field when it is not today, with «خلّيه اليوم». No migration.
- Clinic complaint: «سجلوا الخميس (12-10) بكل الطرق وما لكوهن» — probably implants. On a copy of the
  12-09 DB with 2.8.0, implant card / payment / «توصيل مبلغ» dated Thursday all save and show
  (daily, register, د. عدي). Prime suspect: the daily dialogs default to the VIEWED page's date,
  so work typed while an old day was open is saved under that day. Unconfirmed — needs their DB.
- Diagnose: `python3 -I ~/Desktop/clients/zuha/diagnose-day.py <db> 2026-12-10 <pre-update snapshot>`
  (entered-that-day rows saved under another date, audit deletes, rows gone vs snapshot).
- Visit checklist: `~/Desktop/clients/zuha/VISIT-2026-12-15.md`.
- 2.8.0 was published 2026-12-10 17:19 Baghdad (same day as the complaint).

## Before (2026-12-09)
- Branch: `batch-2026-08-19` at `05f9105`, pushed; tag `v2.7.0` pushed by the owner 2026-12-08.
- Live at the clinic: **2.7.0**, verified 2026-12-09 on their DB `zuha-2026-12-09T15-33-30-247Z.db`:
  update ran 2026-12-08 13:32 (14 migrations, demo removed once, 25 cards adopted incl. 851,
  Noor off, «د. زهراء», «زهى»). Months 7–11 per doctor identical to the dry-run reference; Dec
  differs only by new entries. Owner Nov = 18,530,000 (ortho 275,000 + 1,810,000).
- Reference data: the clinic's `zuha-2026-12-05T15-46-31-894Z.db` (in `~/Desktop/ZuhaFinish/`) +
  the owner's November notebook photo. Clinic says every doctor's account is right except د. عدي.
- Visit report (patient names, never in git): `~/Desktop/clients/zuha/VISIT-2026-12-08.md`.

### Done this session (all checked on a copy of the clinic DB, real browser at 1366px)
- Owner's card counts the clinic's whole ortho month (`ownerNotebookTotals`), as his notebook does.
  Nov ortho now matches the notebook to the dinar; no share or settlement figure changed.
- One-time on startup (`instrumentation.ts`): `adoptPaperCardNumbers` (card no. from «\ 826+» in the
  name, strip it) and `removeDemoLeftovers` (demo rows from 2026-08-15; skipped on the demo bundle).
- Implant cards continue the paper register: next 851 / seq 322 (`PAPER_LAST_*` in server-utils);
  new typed «رقم الحساب» (migration 0012).
- Migration 0013: «د. زهراء», clinic name «زهى», د. نور deactivated.
- Settings stripped to PIN / backup / restore / tour. All-time «النقد المتوفر» → «نقد هذا الشهر».
- Checks: tsc ✓ · `npm test` 18 suites ✓ · verify 36/36 ✓ · e2e ✗ not run (Playwright browser not
  installed on this laptop).

### 2.7.1 (committed 2026-12-09, push + tag by the owner)
- «توصيل مبلغ» can pay an implant card (it was offered only ordinary cases, so a delivery for an
  implant patient made a new line and the card kept its balance); it reads as delivery on his card.
- Paper implant register: «الزراعة ← استيراد السجل الورقي» loads cards 1–825 from a JSON file
  (`~/Desktop/clients/zuha/zuha-paper-register.json`, 823 cards, built from the zip; never in git).
  App cards ≤825 take their paper number only when the name agrees. Dry run on the 12-09 DB: 6 fixed
  (11→815/309, 12→615, 38→676, 40→481, 42→665/130, 43→391); 23 (duplicate بلقيس) and 32 left; register
  1–851 with gaps 383, 792, 837, 845; money unchanged.

### 2.8.0 (built 2026-12-10, not committed yet)
- «الأغلفة» page under الزراعة (`/crowns`): the crowns notebook's fields — الرقم، الاسم، العمل،
  المبلغ الكامل، الواصل، الباقي، التاريخ، الطبيب. A crown is an ORDINARY case (doctor's normal share,
  settlement untouched) with `cases.crown_card_no` (migration 0015). The register = numbered ordinary
  cases + every ordinary case whose work reads as crown work (`isCrownWork`: تغليف/غلاف/زركون…),
  unnumbered ones last with a «رقم» button. Next number = max + 1; none until the first is typed.
- On the 12-09 DB: 20 old «تغليف» cases show «بلا رقم». Checked at 1366px: new crown saved with
  its balance, a taken number refused, a number given to an old case. Tests: `test:crowns`.

### Next task
- Send the clinic the register file (WhatsApp) after 2.7.1 installs; they press the import button.
- د. عدي's missing 781,000 (needs his Nov notebook pages) and the زراعة/توصيل rule question.
- Card 851 was opened on 2.6.0 (seq 45, not 322) — fix its seq by hand from «تعديل البطاقة».

### (done 2026-12-09) — dry-run plan, kept for the next release
1. Copy it to the scratchpad and dry-run 2.7.0 on it (pattern: migrate + `adoptPaperCardNumbers` +
   `removeDemoLeftovers`, then `computeSettlement` per month and `ownerNotebookTotals(1, period)`).
   Acceptance: other doctors' monthly totals unchanged vs before the update; demo rows gone; Nov owner
   ortho = 275,000 + 1,810,000; cards 826–850 adopted; nothing real deleted.
2. Owner pushes + tags (he runs these himself):
   `git push origin batch-2026-08-19` then `git tag v2.7.0 && git push origin v2.7.0`
   → GitHub Actions builds `Zuha-2.7.0-win-x64-setup.exe` (~10 min) and publishes it.
   ⚠ Publishing = the clinic laptop auto-updates when online (installs on quit). Tag only after step 1.
3. At the clinic: backup from «الإعدادات», then update (auto, or run the setup.exe), then check the
   list in the visit report §6.

### Open — waiting on the clinic
- د. عدي Nov still **781,000** short of the notebook (18,530,000 vs 19,311,000): needs photos of his
  daily notebook pages for November, compared line by line.
- How his notebook splits «زراعة» vs «توصيل مبلغ» (two candidate rules in the visit report §4). Not built.
- Data the secretary fixes by hand: card 846 has no teeth (the 5 missing implants), card 833 on two
  patients, 837 has no card, 41 duplicate patients, implant money typed as normal work, Aug/Sep stale.

## Known traps
- **The repo is public.** Never commit patient names, clinic figures or visit notes. Tests use made-up
  names; reports go to `~/Desktop/clients/zuha/`. `lib/queries.ts:194` still has a real-looking name
  in a comment from before this session.
- Releases are tagged from `batch-2026-08-19`, not `master` (master is 25+ commits behind).
- Drizzle never re-runs a migration a DB already recorded — edit a migration only before it ships.
- `npm run e2e` needs `npx playwright install chromium` first on this laptop (~100 MB download).
- The NSIS installer cannot be built here (no wine); only the GitHub Actions workflow builds it.
- A scratch DB copy needs a test PIN set by hand (scrypt `salt:hash` in `settings.pin_hash`) to log in.
- Older history: `docs/handoff-archive/2026-09-22.md`.
