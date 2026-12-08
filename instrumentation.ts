/**
 * Runs once when the Next.js server boots. In the packaged clinic app this is
 * the only chance to migrate + seed the database, because there is no terminal
 * to run `npm run db:setup` on the clinic laptop. [packaging]
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureDatabase } = await import("./lib/db/bootstrap");
  ensureDatabase();
  // One time per database: the paper card number typed into a patient's name
  // («\ 843») becomes the card's number (lib/mutations.ts). After the
  // migrations and the pre-update snapshot; a failure must not stop the clinic.
  try {
    const { adoptPaperCardNumbers } = await import("./lib/mutations");
    adoptPaperCardNumbers();
  } catch (e) {
    console.error("paper card numbers not adopted:", e);
  }
  // The demo records the clinic worked on top of since 2026-08-15 (one time:
  // it clears the stamp it keys on). Only the packaged app — a developer's
  // `npm run db:demo` database and the demo bundle's sample clinic are left alone.
  if (process.env.ZUHA_APP_VERSION && process.env.ZUHA_DEMO_BUNDLE !== "1") {
    try {
      const { removeDemoLeftovers } = await import("./lib/mutations");
      removeDemoLeftovers();
    } catch (e) {
      console.error("demo leftovers not removed:", e);
    }
  }
  // Off-site copy to Telegram — a no-op unless the packaged app carries
  // cloud-backup.json (see lib/cloud-backup.ts).
  const { startCloudBackup } = await import("./lib/cloud-backup");
  startCloudBackup();
}
