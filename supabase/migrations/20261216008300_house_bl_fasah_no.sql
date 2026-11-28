-- =====================================================================
-- 20261216008300_house_bl_fasah_no — the house B/L of a transaction and the client's Fasah importer number
--   (owner review 2026-11-26: the manual-entry form and the client file)
--   1. public.transactions.house_bl_number (nullable text): «البوليصة الفرعية (وسيط الشحن)» — the freight forwarder's
--      house B/L / HAWB beside the carrier's B/L (transactions.bl_number stays the reference, CLAUDE.md rule 1: two fields
--      per transaction). Normalised by app.tg_tx_house_bl_norm (trimmed, Arabic-Indic / Persian digits → 0-9, upper case, no
--      spaces; '' → NULL); 1..40 characters (transactions_house_bl_len_chk, a length check — no list of values). Not part
--      of the duplicate guard (the carrier B/L + container / chassis decide, as before).
--   2. public.clients.fasah_importer_no (nullable text): «رقم العميل في فسح» — the importer number Fasah prints beside the
--      Arabic name on the B/L and as «رقم المستورد» on the Fasah invoices (CLAUDE.md rule 12), kept per client (clients
--      are per org). Normalised by app.tg_clients_fasah_no_norm (trimmed, digits 0-9, upper case, no spaces; '' → NULL);
--      1..30 characters (clients_fasah_importer_no_len_chk). Not unique: a value typed twice is a warning for staff, never
--      a refusal (rule 15).
--   Who reads / writes: the existing RLS of both tables decides (RLS is already on; anon holds nothing). Both tables
--   hold FAIL-CLOSED column SELECT grants (20261031000700 / 20261105000100), so each new column is granted to
--   authenticated explicitly (SELECT); INSERT / UPDATE are table-level grants already, guarded by the policies.
--   Audit: both tables already carry trg_audit (app.tg_audit, every column of the row): a change of either value leaves
--   an audit_log row with the value before and after.
--   The screens (assets/js/admin.js + supa.js) detect a database without these columns and hide the fields, so saving
--   never breaks before this file is applied.
--   Re-runnable (ADD COLUMN IF NOT EXISTS, DROP … IF EXISTS + CREATE, CREATE OR REPLACE, ON CONFLICT); changes no row.
--   Down-path: DROP TRIGGER trg_house_bl_norm ON public.transactions; DROP TRIGGER trg_fasah_no_norm ON public.clients;
--   DROP FUNCTION app.tg_tx_house_bl_norm(), app.tg_clients_fasah_no_norm(); ALTER TABLE public.transactions DROP COLUMN
--   house_bl_number; ALTER TABLE public.clients DROP COLUMN fasah_importer_no (the values typed meanwhile are lost — take a
--   backup first); DELETE FROM public.schema_versions WHERE version = '20261216008300'.
--   No BEGIN/COMMIT (the SQL editor wraps the run).
-- =====================================================================

DO $pre$
BEGIN
  IF to_regclass('public.schema_versions') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261215000100') THEN
    RAISE EXCEPTION 'HOUSE BL / FASAH NO preflight: apply team_tiers first (schema_versions lacks 20261215000100)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'cargo_unit_type') THEN
    RAISE EXCEPTION 'HOUSE BL / FASAH NO preflight: legacy_core (20261117000100) missing';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216008300', 'house_bl_fasah_no')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. transactions.house_bl_number
-- ---------------------------------------------------------------------
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS house_bl_number text;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_house_bl_len_chk;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_house_bl_len_chk CHECK (char_length(house_bl_number) BETWEEN 1 AND 40);
COMMENT ON COLUMN public.transactions.house_bl_number IS
  'owner review 2026-11-26: the house B/L / HAWB of the freight forwarder («البوليصة الفرعية (وسيط الشحن)»); bl_number stays the carrier B/L. Upper case, no spaces, ≤ 40.';

-- SECURITY INVOKER on purpose: a pure normaliser of the row being written (translate / regexp only — no app.* helper,
-- which API roles may not execute). Arabic-Indic and Persian digits → 0-9.
CREATE OR REPLACE FUNCTION app.tg_tx_house_bl_norm() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.house_bl_number := nullif(upper(regexp_replace(translate(coalesce(NEW.house_bl_number, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
                                                       '[[:space:]]+', '', 'g')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_house_bl_norm ON public.transactions;
CREATE TRIGGER trg_house_bl_norm BEFORE INSERT OR UPDATE OF house_bl_number ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION app.tg_tx_house_bl_norm();

CREATE INDEX IF NOT EXISTS transactions_house_bl_idx ON public.transactions (org_id, house_bl_number) WHERE house_bl_number IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. clients.fasah_importer_no
-- ---------------------------------------------------------------------
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS fasah_importer_no text;
ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_fasah_importer_no_len_chk;
ALTER TABLE public.clients ADD CONSTRAINT clients_fasah_importer_no_len_chk CHECK (char_length(fasah_importer_no) BETWEEN 1 AND 30);
COMMENT ON COLUMN public.clients.fasah_importer_no IS
  'owner review 2026-11-26: «رقم العميل في فسح» (Fasah importer number, «رقم المستورد» on the Fasah invoices), per client of the org. Digits 0-9, upper case, no spaces, ≤ 30. Not unique.';

CREATE OR REPLACE FUNCTION app.tg_clients_fasah_no_norm() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.fasah_importer_no := nullif(upper(regexp_replace(translate(coalesce(NEW.fasah_importer_no, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
                                                         '[[:space:]]+', '', 'g')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fasah_no_norm ON public.clients;
CREATE TRIGGER trg_fasah_no_norm BEFORE INSERT OR UPDATE OF fasah_importer_no ON public.clients
  FOR EACH ROW EXECUTE FUNCTION app.tg_clients_fasah_no_norm();

CREATE INDEX IF NOT EXISTS clients_fasah_importer_no_idx ON public.clients (org_id, fasah_importer_no) WHERE fasah_importer_no IS NOT NULL;

-- ---------------------------------------------------------------------
-- 3. privileges (fail-closed column SELECT grants: each new column explicitly; anon nothing)
-- ---------------------------------------------------------------------
GRANT SELECT (house_bl_number) ON public.transactions TO authenticated;
GRANT SELECT (fasah_importer_no) ON public.clients TO authenticated;
REVOKE ALL ON public.transactions FROM anon;
REVOKE ALL ON public.clients FROM anon;
REVOKE ALL ON FUNCTION app.tg_tx_house_bl_norm(), app.tg_clients_fasah_no_norm() FROM PUBLIC, anon, authenticated;
