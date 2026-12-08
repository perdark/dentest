-- The ortho doctor's name is «زهراء», not «زهرة» — the clinic's correction, 2026-12-07.
-- Exact match only, so a name the clinic already edited by hand is left alone.
UPDATE `doctors` SET `name` = 'د. زهراء' WHERE `name` = 'د. زهرة';
--> statement-breakpoint
-- The clinic's name is «زهى»; the seeded default «عيادة الأسنان» read like a product sold to any clinic.
UPDATE `settings` SET `clinic_name` = 'زهى' WHERE `clinic_name` = 'عيادة الأسنان';
--> statement-breakpoint
-- د. نور no longer works at the clinic (owner, 2026-12-08). Deactivated, never deleted: her July 2026 work stays in the ledger and settlement.
UPDATE `doctors` SET `is_active` = 0 WHERE `name` = 'د. نور';
