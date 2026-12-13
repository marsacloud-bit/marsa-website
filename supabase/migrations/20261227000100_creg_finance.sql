-- =====================================================================
-- 20261227000100_creg_finance — owner ج8 phase 5 (new-tx-flow-redesign-2026-12-01.md §ج8 item 5 + «قواعد»): the money side of
-- the empty containers — the shipping line's container-charge invoice checked BEFORE approval against the last free day, the
-- charge tiers of the line (per container type), the return date, the «تعذّر الرد» periods and the waivers; separate buckets
-- (port storage, line detention, temporary yard, paid extension, damage, extra trip) that are never merged; one claim per wrong
-- deduction, «قيد المراجعة» kept apart from «تحمّلها المكتب»; and the management numbers (daily open empties with an unknown place
-- / deadline, the weekly agent response time, the monthly cost borne by the office per returned container).
--   1. settings (status_labels; checked by triggers / RPCs against these rows, never by CHECK lists):
--        container_charge_bucket (port_storage, line_detention, temp_yard, paid_extension, damage, extra_trip) ·
--        charge_check_result (match, over, under, no_rule, incomplete, manual, soc) ·
--        container_claim_status (under_review «قيد المراجعة», borne_by_office «تحمّلها المكتب», recovered, rejected) ·
--        container_claim_reason (overcharge, cannot_return_days, waived, free_extension, not_ours, wrong_rate, other).
--   2. public.line_charge_tiers — the charge tiers of a shipping line (a shipping_agent party) [+ port, + container type, + kind]:
--        day from / to (day 1 = the first day after the last free day), net rate per day, currency, VAT rate, source_text +
--        seen_on (REQUIRED: where the number came from and when it was seen), valid_from / valid_to, is_active (hidden, never
--        deleted). Seeded EMPTY: no tariff of any line is in this file. FINANCE readers of the org read it (money); finance
--        approvers of the whole org write it through save_line_charge_tier / set_line_charge_tier_active with a reason.
--        Two active tiers of the same agent / port / type / kind whose days and validity overlap are refused (tier_overlap).
--   3. public.container_charge_checks — one row per supplier-invoice line × container (finance readers of the container's
--        branch; written only by the RPCs; audited): the bucket, the line's kind, what the invoice bills (days, period, net
--        amount), what the office expects (days, excluded days, net amount) with the whole basis kept as JSON (last free day +
--        its source, free extensions, the return date + its source, the «تعذّر الرد» periods, the paid-extension days, the
--        waived cases, the tiers used, SOC), the result, who checked and when. The invoice line keeps its own figures; the
--        link to the container is a manual pick (suggested from the line's container number). public.set_supplier_invoice_status
--        is NOT changed: the check WARNS before approval (rule 15 «التنبيه بدل المنع»); the screen asks for a note (also when the
--        check cannot be read). The summary recomputes each link (read only): a stored result that no longer holds is «stale».
--        An agent date that differs and is not confirmed in writing makes the result «incomplete» (reason lfd_unconfirmed).
--   4. public.container_claims — one claim per wrong deduction (finance readers of the branch; audited): invoice / line / check,
--        bucket, reason, amount, evidence (documents of the same transaction), the staff statements «أُرسلت» / «ردّ الوكيل», the
--        decision. under_review → recovered | rejected (finance writer + note) | borne_by_office (finance APPROVER + note + four
--        eyes, app.fin_four_eyes). A decided claim never changes. Totals are per status and per currency, never mixed.
--        The message to the agent is the phase-3 'agent_billing' draft (render only, nothing is sent from here).
--   5. readers: invoice_charge_check (an invoice's lines, links, suggestions, results, summary), container_costs (the buckets
--        of one container, each from its own records: demurrage_cases storage → port_storage, demurrage / detention →
--        line_detention, return_extension_charges → paid_extension, cost_adjustments repair → damage, the return-place change's
--        extra-trip reference → extra_trip, and the invoice lines linked here per bucket; a paid extension shared by several
--        containers shows this container's equal share, the whole amount in shared_total), list_line_charge_tiers,
--        list_container_claims, creg_metrics (counts for every staff member of the branch; money only for finance readers).
--   6. conversion: app.convert_delete_tables re-created from 20261226000100 with a line marked «CR5» (+ the 3 tables); privileges.
-- SENDING / STAGES / DAFTRA: nothing here sends a message, moves a transaction stage, writes public.containers or
-- public.supplier_invoices, or writes to Daftra / billing (no daftra_*, billing_intents, daftra-sync). «تحت الفوترة» / «مغلقة» stay
-- manual; the closing guard (containers_verified_chk + verify_empty_return_proof) is not touched.
-- Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS + ADD, ON CONFLICT); re-running on itself leaves an identical
-- catalog; changes no existing row (the new tables start empty).
-- Re-pasting 20261226000100 (convert_delete_tables) after this file narrows it again: re-paste this file straight after.
-- Down-path: re-create app.convert_delete_tables (20261226000100) verbatim; DROP FUNCTION the public RPCs and the app.cc_* helpers
--   / trigger functions of this file; DROP TABLE public.container_claims, public.container_charge_checks, public.line_charge_tiers;
--   DELETE FROM public.status_labels WHERE domain IN ('container_charge_bucket','charge_check_result','container_claim_status',
--   'container_claim_reason'); DELETE FROM public.schema_versions WHERE version = '20261227000100'.
--   No BEGIN/COMMIT (the SQL editor wraps the run).
-- =====================================================================

DO $guard$
BEGIN
  -- stops immediately if the Arabic text was pasted with the wrong encoding
  IF 'جديد' <> U&'\062C\062F\064A\062F' THEN
    RAISE EXCEPTION 'ENCODING ERROR: Arabic text was pasted incorrectly (not UTF-8). Nothing was changed.';
  END IF;
END $guard$;

DO $pre$
BEGIN
  IF to_regclass('public.schema_versions') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261226000100') THEN
    RAISE EXCEPTION 'CREG FINANCE preflight: apply creg_custody (20261226000100) first';
  END IF;
  IF to_regclass('public.supplier_invoices') IS NULL OR to_regclass('public.supplier_invoice_lines') IS NULL
     OR to_regclass('public.demurrage_cases') IS NULL OR to_regclass('public.cost_adjustments') IS NULL
     OR to_regclass('public.container_free_time') IS NULL OR to_regclass('public.container_cannot_return') IS NULL
     OR to_regclass('public.container_return_ops') IS NULL OR to_regclass('public.return_extension_charges') IS NULL
     OR to_regprocedure('app.fin_four_eyes(uuid,uuid)') IS NULL OR to_regprocedure('app.fin_lock_invoice(uuid,text[])') IS NULL
     OR to_regprocedure('app.creg_agent_of(uuid)') IS NULL OR to_regprocedure('app.creg_day(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'CREG FINANCE preflight: g4 costs / creg phase 2-4 objects missing';
  END IF;
END $pre$;

SELECT set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 1. settings (value lists: rows, not CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('container_charge_bucket', 'port_storage', 1, 'أرضيات الميناء', 'Port storage', false),
  ('container_charge_bucket', 'line_detention', 2, 'غرامة الخط (تأخير الحاوية)', 'Line detention / demurrage', false),
  ('container_charge_bucket', 'temp_yard', 3, 'الساحة المؤقتة', 'Temporary yard', false),
  ('container_charge_bucket', 'paid_extension', 4, 'تمديد مدفوع', 'Paid extension', false),
  ('container_charge_bucket', 'damage', 5, 'أضرار', 'Damage', false),
  ('container_charge_bucket', 'extra_trip', 6, 'رحلة إضافية', 'Extra trip', false),
  ('charge_check_result', 'match', 1, 'مطابقة', 'Matches', false),
  ('charge_check_result', 'over', 2, 'أعلى من المتوقع', 'Above the expected', false),
  ('charge_check_result', 'under', 3, 'أقل من المتوقع', 'Below the expected', false),
  ('charge_check_result', 'no_rule', 4, 'لا شريحة', 'No tier', false),
  ('charge_check_result', 'incomplete', 5, 'بيانات ناقصة', 'Data missing', false),
  ('charge_check_result', 'manual', 6, 'مراجعة يدوية', 'Manual review', false),
  ('charge_check_result', 'soc', 7, 'حاوية ملك الشاحن (مستبعدة)', 'Shipper-owned (excluded)', false),
  ('container_claim_status', 'under_review', 1, 'قيد المراجعة', 'Under review', false),
  ('container_claim_status', 'borne_by_office', 2, 'تحمّلها المكتب', 'Borne by the office', false),
  ('container_claim_status', 'recovered', 3, 'استُردّت', 'Recovered', false),
  ('container_claim_status', 'rejected', 4, 'أُلغيت (لم تكن خطأ)', 'Withdrawn (not a mistake)', false),
  ('container_claim_reason', 'overcharge', 1, 'مبلغ أعلى من الحساب', 'Billed above the calculation', false),
  ('container_claim_reason', 'cannot_return_days', 2, 'أيام «تعذّر الرد» محسوبة', '«Could not return» days billed', false),
  ('container_claim_reason', 'waived', 3, 'أيام معفاة محسوبة', 'Waived days billed', false),
  ('container_claim_reason', 'free_extension', 4, 'تمديد مجاني محسوب', 'Free extension billed', false),
  ('container_claim_reason', 'not_ours', 5, 'حاوية ليست لنا', 'Not our container', false),
  ('container_claim_reason', 'wrong_rate', 6, 'سعر شريحة خاطئ', 'Wrong tier rate', false),
  ('container_claim_reason', 'other', 9, 'سبب آخر', 'Other reason', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. the charge tiers of each shipping line (finance; seeded empty)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.line_charge_tiers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  agent_party_id  uuid NOT NULL,
  line_label      text CHECK (char_length(line_label) <= 80),
  port_code       text REFERENCES public.customs_ports(code),
  container_type  text CHECK (container_type ~ '^[A-Za-z0-9]{2,10}$'),
  kind            text NOT NULL,
  from_day        int NOT NULL CHECK (from_day BETWEEN 1 AND 3650),
  to_day          int CHECK (to_day BETWEEN 1 AND 3650),
  rate            numeric(12,2) NOT NULL CHECK (rate >= 0 AND rate <= 1000000),
  currency        text NOT NULL DEFAULT 'SAR' CHECK (currency ~ '^[A-Z]{3}$'),
  vat_rate        numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 100),
  source_text     text NOT NULL CHECK (char_length(source_text) BETWEEN 3 AND 300),
  seen_on         date NOT NULL,
  valid_from      date,
  valid_to        date,
  is_active       boolean NOT NULL DEFAULT true,
  notes           text CHECK (char_length(notes) <= 500),
  change_reason   text NOT NULL CHECK (char_length(change_reason) BETWEEN 1 AND 500),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT line_charge_tiers_agent_fk FOREIGN KEY (agent_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT line_charge_tiers_days_chk CHECK (to_day IS NULL OR to_day >= from_day),
  CONSTRAINT line_charge_tiers_valid_chk CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS line_charge_tiers_agent_idx ON public.line_charge_tiers (org_id, agent_party_id) WHERE is_active;
COMMENT ON TABLE public.line_charge_tiers IS 'owner ج8 phase 5 (20261227000100): the container-charge tiers of a shipping agent (+ port, container type, kind), day 1 = the first day after the last free day, net rate per day, with the source and the date it was seen. Seeded empty; FINANCE readers of the org read; written only by save_line_charge_tier / set_line_charge_tier_active (finance approvers of the whole org + reason); hidden (is_active), never deleted.';

CREATE OR REPLACE FUNCTION app.tg_line_charge_tiers_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_code('free_time_kind', NEW.kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.parties pa WHERE pa.id = NEW.agent_party_id AND pa.org_id = NEW.org_id
                    AND 'shipping_agent' = ANY (pa.kinds)) THEN
    PERFORM app.fail('MRS_INVALID', 'agent_party_id');
  END IF;
  NEW.line_label := nullif(btrim(coalesce(NEW.line_label, '')), '');
  NEW.source_text := btrim(NEW.source_text);
  NEW.notes := nullif(btrim(coalesce(NEW.notes, '')), '');
  NEW.container_type := nullif(btrim(coalesce(NEW.container_type, '')), '');
  -- one active tier per agent / port / type / kind for a given day number on any date (serialised per org + agent so two
  -- saves cannot both pass)
  IF NEW.is_active THEN PERFORM pg_advisory_xact_lock(hashtext('creg_lct:' || NEW.org_id || ':' || NEW.agent_party_id)); END IF;
  IF NEW.is_active AND EXISTS (
       SELECT 1 FROM public.line_charge_tiers r
        WHERE r.org_id = NEW.org_id AND r.id <> NEW.id AND r.is_active AND r.agent_party_id = NEW.agent_party_id
          AND r.port_code IS NOT DISTINCT FROM NEW.port_code AND r.container_type IS NOT DISTINCT FROM NEW.container_type
          AND r.kind = NEW.kind
          AND int4range(r.from_day, r.to_day, '[]') && int4range(NEW.from_day, NEW.to_day, '[]')
          AND daterange(r.valid_from, r.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]')) THEN
    PERFORM app.fail('MRS_INVALID', 'tier_overlap');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_lct_before ON public.line_charge_tiers;
CREATE TRIGGER trg_lct_before BEFORE INSERT OR UPDATE ON public.line_charge_tiers
  FOR EACH ROW EXECUTE FUNCTION app.tg_line_charge_tiers_before();

-- ---------------------------------------------------------------------
-- 3. the check of an invoice line against a container (finance; one row per line × container)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_charge_checks (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id       uuid NOT NULL,
  container_id         uuid NOT NULL,
  supplier_invoice_id  uuid NOT NULL,
  invoice_line_id      uuid NOT NULL,
  bucket               text NOT NULL,
  kind                 text,
  billed_days          int CHECK (billed_days BETWEEN 0 AND 3650),
  billed_from          date,
  billed_to            date,
  billed_amount        numeric(14,2) CHECK (billed_amount >= 0),
  expected_days        int,
  excluded_days        int,
  expected_amount      numeric(14,2),
  currency             text CHECK (currency ~ '^[A-Z]{3}$'),
  basis                jsonb,
  result               text,
  checked_by           uuid,
  checked_at           timestamptz,
  note                 text CHECK (char_length(note) <= 1000),
  is_active            boolean NOT NULL DEFAULT true,
  change_reason        text CHECK (char_length(change_reason) <= 500),
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_charge_checks_uniq UNIQUE (invoice_line_id, container_id),
  CONSTRAINT container_charge_checks_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_charge_checks_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_charge_checks_invoice_fk FOREIGN KEY (supplier_invoice_id, org_id) REFERENCES public.supplier_invoices(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_charge_checks_line_fk FOREIGN KEY (invoice_line_id, supplier_invoice_id)
    REFERENCES public.supplier_invoice_lines(id, supplier_invoice_id) ON DELETE CASCADE,
  CONSTRAINT container_charge_checks_period_chk CHECK (billed_to IS NULL OR billed_from IS NULL OR billed_to >= billed_from),
  CONSTRAINT container_charge_checks_checked_chk CHECK ((result IS NULL) = (checked_at IS NULL)),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_charge_checks_invoice_idx ON public.container_charge_checks (supplier_invoice_id);
CREATE INDEX IF NOT EXISTS container_charge_checks_container_idx ON public.container_charge_checks (container_id);
CREATE INDEX IF NOT EXISTS container_charge_checks_tx_idx ON public.container_charge_checks (transaction_id);
COMMENT ON TABLE public.container_charge_checks IS 'owner ج8 phase 5 (20261227000100): a supplier-invoice line linked to a container (bucket + kind) with what it bills and what the office expects (last free day, return date, «تعذّر الرد», waivers, tiers) and the result. FINANCE readers of the container''s branch; written only by the RPCs; audited. Never changes the invoice or its approval.';

CREATE OR REPLACE FUNCTION app.tg_container_charge_checks_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_code('container_charge_bucket', NEW.bucket) THEN PERFORM app.fail('MRS_INVALID', 'bucket'); END IF;
  IF NEW.kind IS NOT NULL AND NOT app.is_code('free_time_kind', NEW.kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  IF NEW.result IS NOT NULL AND NOT app.is_code('charge_check_result', NEW.result) THEN PERFORM app.fail('MRS_INVALID', 'result'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.id = NEW.invoice_line_id AND l.org_id = NEW.org_id) THEN
    PERFORM app.fail('MRS_INVALID', 'invoice_line_id');
  END IF;
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ccc_before ON public.container_charge_checks;
CREATE TRIGGER trg_ccc_before BEFORE INSERT OR UPDATE ON public.container_charge_checks
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_charge_checks_before();

-- ---------------------------------------------------------------------
-- 4. one claim per wrong deduction (finance)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_claims (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id         uuid NOT NULL,
  container_id           uuid NOT NULL,
  supplier_invoice_id    uuid NOT NULL,
  invoice_line_id        uuid,
  check_id               uuid,
  bucket                 text NOT NULL,
  reason                 text NOT NULL,
  amount                 numeric(14,2) NOT NULL CHECK (amount > 0 AND amount <= 100000000),
  currency               text NOT NULL DEFAULT 'SAR' CHECK (currency ~ '^[A-Z]{3}$'),
  evidence_document_ids  uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(evidence_document_ids) <= 20),
  note                   text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 1000),
  status                 text NOT NULL DEFAULT 'under_review',
  sent_at                timestamptz,
  sent_by                uuid,
  agent_answer           text CHECK (char_length(agent_answer) <= 1000),
  answered_at            timestamptz,
  decision_note          text CHECK (char_length(decision_note) <= 1000),
  decided_by             uuid,
  decided_at             timestamptz,
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_claims_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_claims_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_claims_invoice_fk FOREIGN KEY (supplier_invoice_id, org_id) REFERENCES public.supplier_invoices(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_claims_line_fk FOREIGN KEY (invoice_line_id, supplier_invoice_id)
    REFERENCES public.supplier_invoice_lines(id, supplier_invoice_id) ON DELETE CASCADE,
  CONSTRAINT container_claims_check_fk FOREIGN KEY (check_id, org_id) REFERENCES public.container_charge_checks(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_claims_decided_chk CHECK ((status = 'under_review') = (decided_at IS NULL)
                                                 AND (decided_at IS NULL) = (decided_by IS NULL)
                                                 AND (decided_at IS NULL OR decision_note IS NOT NULL)),
  CONSTRAINT container_claims_sent_chk CHECK ((sent_at IS NULL) = (sent_by IS NULL)),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_claims_tx_idx ON public.container_claims (transaction_id);
CREATE INDEX IF NOT EXISTS container_claims_status_idx ON public.container_claims (org_id, status);
CREATE INDEX IF NOT EXISTS container_claims_invoice_idx ON public.container_claims (supplier_invoice_id);
-- one open claim per check
CREATE UNIQUE INDEX IF NOT EXISTS container_claims_open_check_uidx ON public.container_claims (check_id)
  WHERE status = 'under_review' AND check_id IS NOT NULL;
COMMENT ON TABLE public.container_claims IS 'owner ج8 phase 5 (20261227000100): one claim per wrong deduction on a line''s container-charge invoice. under_review «قيد المراجعة» → recovered | rejected | borne_by_office «تحمّلها المكتب» (finance approver + note + four eyes). FINANCE readers of the branch; written only by the RPCs; audited; a decided claim never changes.';

CREATE OR REPLACE FUNCTION app.tg_container_claims_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status <> 'under_review' THEN PERFORM app.fail('MRS_IMMUTABLE', 'claim_decided'); END IF;
  IF NOT app.is_code('container_claim_status', NEW.status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  IF NOT app.is_code('container_charge_bucket', NEW.bucket) THEN PERFORM app.fail('MRS_INVALID', 'bucket'); END IF;
  IF NOT app.is_code('container_claim_reason', NEW.reason) THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  IF TG_OP = 'INSERT' OR NEW.evidence_document_ids IS DISTINCT FROM OLD.evidence_document_ids THEN
    IF array_position(NEW.evidence_document_ids, NULL) IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'evidence_document_ids'); END IF;
    FOREACH d IN ARRAY NEW.evidence_document_ids LOOP
      PERFORM app.g3_check_document(NEW.transaction_id, d, 'evidence_document_ids');
    END LOOP;
  END IF;
  NEW.note := btrim(NEW.note);
  NEW.agent_answer := nullif(btrim(coalesce(NEW.agent_answer, '')), '');
  NEW.decision_note := nullif(btrim(coalesce(NEW.decision_note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ccl_before ON public.container_claims;
CREATE TRIGGER trg_ccl_before BEFORE INSERT OR UPDATE ON public.container_claims
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_claims_before();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['line_charge_tiers','container_charge_checks','container_claims'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_touch BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_stamp ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_stamp BEFORE INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_stamp_creator()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_audit()', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS trg_guard ON public.line_charge_tiers;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.line_charge_tiers
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.container_charge_checks;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_charge_checks
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'supplier_invoice_id',
                                                     'invoice_line_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.container_claims;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_claims
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'supplier_invoice_id',
                                                     'invoice_line_id', 'check_id', 'bucket', 'reason', 'amount', 'currency',
                                                     'created_by', 'created_at');

SELECT app.drop_policies(t) FROM unnest(ARRAY['line_charge_tiers','container_charge_checks','container_claims']) t;
-- the tiers are money: finance readers of the org (any branch); never ops staff, never a portal client
CREATE POLICY line_charge_tiers_select ON public.line_charge_tiers FOR SELECT TO authenticated
  USING (app.has_role(org_id, app.fin_read_roles()));
-- the checks and the claims: finance readers of the container's branch
CREATE POLICY container_charge_checks_select ON public.container_charge_checks FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.fin_read_roles()));
CREATE POLICY container_claims_select ON public.container_claims FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.fin_read_roles()));

-- ---------------------------------------------------------------------
-- 5. helpers
-- ---------------------------------------------------------------------
-- a container number reduced to letters + digits (the invoice's spelling may carry spaces or dashes)
CREATE OR REPLACE FUNCTION app.cc_ctr_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT nullif(regexp_replace(upper(app.to_western(coalesce(p, ''))), '[^A-Z0-9]', '', 'g'), '')
$$;
-- the finance approver of the WHOLE org (tiers are org settings, like the free-day rules)
CREATE OR REPLACE FUNCTION app.cc_tier_editor(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_org IS NOT NULL AND app.has_role(p_org, app.fin_approve_roles()) AND app.rpt_scope(p_org, app.fin_approve_roles()) IS NULL
$$;
CREATE OR REPLACE FUNCTION app.cc_tier_json(r public.line_charge_tiers) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.id, 'agent_party_id', r.agent_party_id,
           'agent_name_ar', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = r.agent_party_id),
           'agent_name_en', (SELECT pa.name_en FROM public.parties pa WHERE pa.id = r.agent_party_id),
           'line_label', r.line_label, 'port_code', r.port_code, 'container_type', r.container_type, 'kind', r.kind,
           'from_day', r.from_day, 'to_day', r.to_day, 'rate', r.rate, 'currency', r.currency, 'vat_rate', r.vat_rate,
           'source_text', r.source_text, 'seen_on', r.seen_on, 'valid_from', r.valid_from, 'valid_to', r.valid_to,
           'is_active', r.is_active, 'notes', r.notes, 'change_reason', r.change_reason, 'updated_at', r.updated_at)
$$;
-- the tier for day number p_idx (1 = the first day after the last free day) on calendar day p_day: the most specific active
-- tier (a port over all ports, a container type over all types, the same kind over 'combined', the latest valid_from / seen_on)
CREATE OR REPLACE FUNCTION app.cc_tier_for(p_org uuid, p_agent uuid, p_port text, p_type text, p_kind text, p_idx int, p_day date)
RETURNS public.line_charge_tiers
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.* FROM public.line_charge_tiers r
   WHERE r.org_id = p_org AND r.is_active AND r.agent_party_id = p_agent
     AND (r.port_code IS NULL OR r.port_code = p_port) AND (r.container_type IS NULL OR r.container_type = p_type)
     AND (r.kind = p_kind OR r.kind = 'combined')
     AND p_idx >= r.from_day AND (r.to_day IS NULL OR p_idx <= r.to_day)
     AND daterange(r.valid_from, r.valid_to, '[]') @> p_day
   ORDER BY (r.port_code IS NOT NULL) DESC, (r.container_type IS NOT NULL) DESC, (r.kind = p_kind) DESC,
            r.valid_from DESC NULLS LAST, r.seen_on DESC, r.created_at DESC, r.id
   LIMIT 1
$$;

-- the expected charge of one link (pure read): {result, reasons, expected_days, excluded_days, expected_amount, currency,
-- billed_amount_used, basis}. Only the 'line_detention' bucket is calculated (tiers); the other buckets are 'manual' (each has
-- its own record, shown by container_costs). Day numbers count calendar days after the (free-extended) last free day: an
-- excluded day is not charged but does not move the later days to a lower tier.
CREATE OR REPLACE FUNCTION app.cc_compute(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.container_charge_checks; c public.containers; t public.transactions; l public.supplier_invoice_lines;
  si public.supplier_invoices; tr public.line_charge_tiers; rq record;
  v_soc boolean; v_billed numeric; v_lfd date; v_lfd_src text; v_orig date; v_conflict boolean; v_eff date; v_free jsonb := '[]'::jsonb;
  v_paid daterange[] := '{}'; v_paid_j jsonb := '[]'::jsonb; v_untyped int := 0; v_end date; v_end_src text; v_from date; v_to date;
  v_agent uuid; d date; v_ex_cr int := 0; v_ex_px int := 0; v_ex_w int := 0; v_days int := 0; v_amt numeric := 0; v_norule int := 0;
  v_curs text[] := '{}'; v_tiers jsonb := '{}'::jsonb; v_reasons text[] := '{}'; v_result text; v_cr jsonb; v_w jsonb; v_cur text;
BEGIN
  SELECT * INTO k FROM public.container_charge_checks x WHERE x.id = p_id;
  SELECT * INTO c FROM public.containers x WHERE x.id = k.container_id;
  SELECT * INTO t FROM public.transactions x WHERE x.id = k.transaction_id;
  SELECT * INTO l FROM public.supplier_invoice_lines x WHERE x.id = k.invoice_line_id;
  SELECT * INTO si FROM public.supplier_invoices x WHERE x.id = k.supplier_invoice_id;
  v_soc := coalesce((SELECT ro.shipper_owned FROM public.container_return_ops ro WHERE ro.container_id = c.id), false);
  -- the billed net amount: the link's own figure, else the whole line when it is linked to this container only
  v_billed := coalesce(k.billed_amount,
    CASE WHEN (SELECT count(*) FROM public.container_charge_checks x WHERE x.invoice_line_id = k.invoice_line_id AND x.is_active) = 1
         THEN l.net_amount END);
  IF v_soc THEN
    RETURN jsonb_build_object('result', 'soc', 'reasons', '[]'::jsonb, 'expected_days', NULL, 'excluded_days', NULL, 'expected_amount', NULL,
      'currency', si.currency, 'billed_amount_used', v_billed, 'basis', jsonb_build_object('soc', true));
  END IF;
  IF k.bucket <> 'line_detention' THEN
    RETURN jsonb_build_object('result', 'manual', 'reasons', '[]'::jsonb, 'expected_days', NULL, 'excluded_days', NULL, 'expected_amount', NULL,
      'currency', si.currency, 'billed_amount_used', v_billed, 'basis', jsonb_build_object('soc', false, 'bucket', k.bucket));
  END IF;
  -- the last free day: the plan date (phase 2), else the free_until of a demurrage / detention case
  SELECT f.plan_lfd, f.original_lfd, f.lfd_conflict INTO v_lfd, v_orig, v_conflict FROM public.container_free_time f WHERE f.container_id = c.id;
  IF v_lfd IS NOT NULL THEN
    v_lfd_src := 'plan_lfd';
    -- the agent's date differs and is not confirmed in writing: the figures are shown, the result stays «incomplete»
    IF coalesce(v_conflict, false) THEN v_reasons := v_reasons || 'lfd_unconfirmed'::text; END IF;
  ELSE
    -- the same clock as the line's kind (detention unless the line says demurrage), the earliest date (as the register)
    SELECT min(dc.free_until) INTO v_lfd FROM public.demurrage_cases dc
     WHERE dc.container_id = c.id AND dc.status <> 'void'
       AND (dc.kind = coalesce(k.kind, 'detention')
            OR (coalesce(k.kind, 'detention') NOT IN ('demurrage','detention') AND dc.kind IN ('demurrage','detention')));
    IF v_lfd IS NOT NULL THEN v_lfd_src := 'demurrage_case'; END IF;
  END IF;
  IF v_lfd IS NULL THEN v_reasons := v_reasons || 'no_lfd'::text; END IF;
  -- decided extensions: a free one moves the last free day; a paid one is its own bucket (its days are not line days)
  v_eff := v_lfd;
  FOR rq IN SELECT r.id, r.current_deadline, r.decided_until, te.extension_type
              FROM public.return_extension_requests r LEFT JOIN public.return_extension_terms te ON te.request_id = r.id
             WHERE c.id = ANY (r.container_ids) AND r.status IN ('approved','partially_approved') AND r.decided_until IS NOT NULL
             ORDER BY r.decided_until, r.id LOOP
    IF rq.extension_type = 'free' THEN
      v_eff := greatest(v_eff, rq.decided_until);
      v_free := v_free || jsonb_build_object('request_id', rq.id, 'from', rq.current_deadline, 'to', rq.decided_until);
    ELSIF rq.extension_type = 'paid' THEN
      v_paid := v_paid || daterange(rq.current_deadline + 1, rq.decided_until, '[]');
      v_paid_j := v_paid_j || jsonb_build_object('request_id', rq.id, 'from', rq.current_deadline + 1, 'to', rq.decided_until);
    ELSE
      v_untyped := v_untyped + 1;
    END IF;
  END LOOP;
  IF v_untyped > 0 THEN v_reasons := v_reasons || 'extension_type_missing'::text; END IF;
  -- the end: the verified return day, else the end of the invoice's period (charges still running)
  IF c.return_status = 'returned_verified' AND c.returned_at IS NOT NULL THEN
    v_end := app.creg_day(c.returned_at); v_end_src := 'verified_return';
  ELSIF k.billed_to IS NOT NULL THEN
    v_end := k.billed_to; v_end_src := 'invoice_period';
  ELSE
    v_reasons := v_reasons || 'not_returned'::text;
  END IF;
  IF v_billed IS NULL THEN v_reasons := v_reasons || 'no_billed_amount'::text; END IF;
  v_agent := app.creg_agent_of(c.id);
  IF v_agent IS NULL THEN v_reasons := v_reasons || 'no_agent'::text; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'from', app.creg_day(x.started_at), 'to', app.creg_day(coalesce(x.ended_at, now())),
                                               'open', x.ended_at IS NULL, 'reason', x.reason) ORDER BY x.started_at), '[]'::jsonb)
    INTO v_cr FROM public.container_cannot_return x WHERE x.container_id = c.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('case_id', x.id, 'from', x.free_until + 1, 'to', x.charged_until) ORDER BY x.free_until), '[]'::jsonb)
    INTO v_w FROM public.demurrage_cases x
   WHERE x.container_id = c.id AND x.status = 'waived' AND x.free_until IS NOT NULL AND x.charged_until IS NOT NULL;
  IF v_eff IS NOT NULL AND v_end IS NOT NULL THEN
    v_from := greatest(v_eff + 1, coalesce(k.billed_from, v_eff + 1));
    v_to := least(v_end, coalesce(k.billed_to, v_end));
    IF v_to - v_from > 3650 THEN PERFORM app.fail('MRS_INVALID', 'period'); END IF;
    d := v_from;
    WHILE d <= v_to LOOP
      IF EXISTS (SELECT 1 FROM public.container_cannot_return x WHERE x.container_id = c.id
                   AND app.creg_day(x.started_at) <= d AND d <= app.creg_day(coalesce(x.ended_at, now()))) THEN
        v_ex_cr := v_ex_cr + 1;
      ELSIF EXISTS (SELECT 1 FROM unnest(v_paid) pr WHERE pr @> d) THEN
        v_ex_px := v_ex_px + 1;
      ELSIF EXISTS (SELECT 1 FROM public.demurrage_cases x WHERE x.container_id = c.id AND x.status = 'waived'
                      AND x.free_until IS NOT NULL AND x.charged_until IS NOT NULL AND d > x.free_until AND d <= x.charged_until) THEN
        v_ex_w := v_ex_w + 1;
      ELSE
        tr := app.cc_tier_for(c.org_id, v_agent, t.port_code, c.container_type, coalesce(k.kind, 'detention'), d - v_eff, d);
        IF tr.id IS NULL THEN
          v_norule := v_norule + 1;
        ELSE
          v_days := v_days + 1;
          v_amt := v_amt + tr.rate;
          IF NOT (tr.currency = ANY (v_curs)) THEN v_curs := v_curs || tr.currency; END IF;
          v_tiers := jsonb_set(v_tiers, ARRAY[tr.id::text], jsonb_build_object('tier_id', tr.id, 'from_day', tr.from_day, 'to_day', tr.to_day,
            'rate', tr.rate, 'currency', tr.currency, 'source_text', tr.source_text, 'seen_on', tr.seen_on,
            'days', coalesce((v_tiers -> tr.id::text ->> 'days')::int, 0) + 1,
            'amount', coalesce((v_tiers -> tr.id::text ->> 'amount')::numeric, 0) + tr.rate));
        END IF;
      END IF;
      d := d + 1;
    END LOOP;
  END IF;
  v_cur := CASE WHEN cardinality(v_curs) = 1 THEN v_curs[1] ELSE si.currency END;
  IF cardinality(v_curs) > 1 OR v_cur <> si.currency THEN v_reasons := v_reasons || 'currency'::text; END IF;
  v_result := CASE WHEN v_norule > 0 THEN 'no_rule'
                   WHEN cardinality(v_reasons) > 0 THEN 'incomplete'
                   WHEN abs(v_billed - v_amt) < 0.005 THEN 'match'
                   WHEN v_billed > v_amt THEN 'over'
                   ELSE 'under' END;
  RETURN jsonb_build_object('result', v_result, 'reasons', to_jsonb(v_reasons),
    'expected_days', CASE WHEN v_from IS NULL THEN NULL ELSE v_days END,
    'excluded_days', CASE WHEN v_from IS NULL THEN NULL ELSE v_ex_cr + v_ex_px + v_ex_w END,
    'expected_amount', CASE WHEN v_from IS NULL OR v_norule > 0 THEN NULL ELSE round(v_amt, 2) END,
    'currency', v_cur, 'billed_amount_used', v_billed,
    'basis', jsonb_build_object('soc', false, 'lfd', v_lfd, 'lfd_source', v_lfd_src, 'original_lfd', v_orig, 'effective_lfd', v_eff,
      'free_extensions', v_free, 'paid_extensions', v_paid_j, 'untyped_extensions', v_untyped,
      'end_day', v_end, 'end_source', v_end_src, 'period_from', v_from, 'period_to', v_to,
      'days_without_tier', v_norule, 'excluded', jsonb_build_object('cannot_return', v_ex_cr, 'paid_extension', v_ex_px, 'waived', v_ex_w),
      'cannot_return_periods', v_cr, 'waivers', v_w,
      'tiers', coalesce((SELECT jsonb_agg(e.tv ORDER BY (e.tv ->> 'from_day')::int) FROM jsonb_each(v_tiers) e(tk, tv)), '[]'::jsonb),
      'agent_party_id', v_agent, 'container_type', c.container_type, 'port_code', t.port_code));
END $$;

-- the result a fresh computation would give now (read only; an error → 'incomplete'), to tell a stored result that no longer
-- holds (the free time, «تعذّر الرد», an extension or the return changed after the check)
CREATE OR REPLACE FUNCTION app.cc_live_result(p_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN app.cc_compute(p_id) ->> 'result';
EXCEPTION WHEN others THEN
  RETURN 'incomplete';
END $$;

CREATE OR REPLACE FUNCTION app.cc_check_json(k public.container_charge_checks) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', k.id, 'transaction_id', k.transaction_id, 'container_id', k.container_id,
    'container_no', (SELECT c.container_no FROM public.containers c WHERE c.id = k.container_id),
    'tx_ref', (SELECT t.ref FROM public.transactions t WHERE t.id = k.transaction_id),
    'supplier_invoice_id', k.supplier_invoice_id, 'invoice_line_id', k.invoice_line_id, 'bucket', k.bucket, 'kind', k.kind,
    'billed_days', k.billed_days, 'billed_from', k.billed_from, 'billed_to', k.billed_to, 'billed_amount', k.billed_amount,
    'expected_days', k.expected_days, 'excluded_days', k.excluded_days, 'expected_amount', k.expected_amount, 'currency', k.currency,
    'basis', k.basis, 'result', k.result, 'checked_at', k.checked_at,
    'checked_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = k.checked_by),
    'note', k.note, 'is_active', k.is_active, 'updated_at', k.updated_at,
    'open_claim_id', (SELECT x.id FROM public.container_claims x WHERE x.check_id = k.id AND x.status = 'under_review' LIMIT 1))
$$;

CREATE OR REPLACE FUNCTION app.cc_claim_json(x public.container_claims) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', x.id, 'transaction_id', x.transaction_id, 'container_id', x.container_id,
    'container_no', (SELECT c.container_no FROM public.containers c WHERE c.id = x.container_id),
    'tx_ref', (SELECT t.ref FROM public.transactions t WHERE t.id = x.transaction_id),
    'supplier_invoice_id', x.supplier_invoice_id,
    'invoice_number', (SELECT si.invoice_number FROM public.supplier_invoices si WHERE si.id = x.supplier_invoice_id),
    'supplier_name_ar', (SELECT pa.name_ar FROM public.supplier_invoices si JOIN public.parties pa ON pa.id = si.supplier_id WHERE si.id = x.supplier_invoice_id),
    'supplier_name_en', (SELECT pa.name_en FROM public.supplier_invoices si JOIN public.parties pa ON pa.id = si.supplier_id WHERE si.id = x.supplier_invoice_id),
    'invoice_line_id', x.invoice_line_id, 'check_id', x.check_id, 'bucket', x.bucket, 'reason', x.reason,
    'amount', x.amount, 'currency', x.currency, 'evidence_document_ids', to_jsonb(x.evidence_document_ids), 'note', x.note,
    'status', x.status, 'sent_at', x.sent_at, 'agent_answer', x.agent_answer, 'answered_at', x.answered_at,
    'decision_note', x.decision_note, 'decided_at', x.decided_at,
    'decided_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = x.decided_by),
    'created_by', x.created_by, 'created_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = x.created_by),
    'created_at', x.created_at, 'updated_at', x.updated_at)
$$;

-- totals per status and per currency (never one sum across statuses or currencies): {status: {currency: amount}}
CREATE OR REPLACE FUNCTION app.cc_claim_totals(p_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'under_review', coalesce((SELECT jsonb_object_agg(s.currency, s.amount) FROM (SELECT x.currency, sum(x.amount) amount FROM public.container_claims x
                     WHERE x.id = ANY (p_ids) AND x.status = 'under_review' GROUP BY x.currency) s), '{}'::jsonb),
    'borne_by_office', coalesce((SELECT jsonb_object_agg(s.currency, s.amount) FROM (SELECT x.currency, sum(x.amount) amount FROM public.container_claims x
                     WHERE x.id = ANY (p_ids) AND x.status = 'borne_by_office' GROUP BY x.currency) s), '{}'::jsonb),
    'recovered', coalesce((SELECT jsonb_object_agg(s.currency, s.amount) FROM (SELECT x.currency, sum(x.amount) amount FROM public.container_claims x
                     WHERE x.id = ANY (p_ids) AND x.status = 'recovered' GROUP BY x.currency) s), '{}'::jsonb),
    'rejected', coalesce((SELECT jsonb_object_agg(s.currency, s.amount) FROM (SELECT x.currency, sum(x.amount) amount FROM public.container_claims x
                     WHERE x.id = ANY (p_ids) AND x.status = 'rejected' GROUP BY x.currency) s), '{}'::jsonb))
$$;

-- an invoice line the caller may link (finance writers of the invoice's branch; the invoice not void) → the line
CREATE OR REPLACE FUNCTION app.cc_lock_line(p_line uuid) RETURNS public.supplier_invoice_lines
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_l public.supplier_invoice_lines; v_si public.supplier_invoices;
BEGIN
  SELECT * INTO v_l FROM public.supplier_invoice_lines l WHERE l.id = p_line;
  IF v_l.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'invoice_line'); END IF;
  v_si := app.fin_lock_invoice(v_l.supplier_invoice_id, app.fin_write_roles());
  IF v_si.status = 'void' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'invoice_void'); END IF;
  RETURN v_l;
END $$;

-- ---------------------------------------------------------------------
-- 6. RPCs — the tiers (finance)
-- ---------------------------------------------------------------------
-- list_line_charge_tiers(p_org, p_filters {agent_party_id?, include_inactive?}) — finance readers: {items, agents, can_edit}
CREATE OR REPLACE FUNCTION public.list_line_charge_tiers(p_org uuid, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filters, '{}'::jsonb); v_agent uuid; v_all boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.fin_org_read(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['agent_party_id','include_inactive']);
  v_agent := app.puuid(f, 'agent_party_id');
  v_all := app.pbool(f, 'include_inactive');
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(app.cc_tier_json(r) ORDER BY r.is_active DESC, pa.name_ar, r.port_code NULLS FIRST,
                                        r.container_type NULLS FIRST, r.kind, r.from_day, r.valid_from NULLS FIRST)
                         FROM public.line_charge_tiers r JOIN public.parties pa ON pa.id = r.agent_party_id
                        WHERE r.org_id = p_org AND (v_all OR r.is_active) AND (v_agent IS NULL OR r.agent_party_id = v_agent)), '[]'::jsonb),
    'agents', coalesce((SELECT jsonb_agg(jsonb_build_object('id', pa.id, 'name_ar', pa.name_ar, 'name_en', pa.name_en) ORDER BY pa.name_ar)
                          FROM public.parties pa WHERE pa.org_id = p_org AND pa.is_active AND 'shipping_agent' = ANY (pa.kinds)), '[]'::jsonb),
    'can_edit', app.cc_tier_editor(p_org));
END $$;

-- save_line_charge_tier(p_org, p_tier {id?, agent_party_id, line_label?, port_code?, container_type?, kind, from_day, to_day?,
--   rate, currency?, vat_rate?, source_text, seen_on, valid_from?, valid_to?, notes?}, p_reason) — finance approvers of the whole
--   org. A new tier without id; an edit replaces every field (stored checks keep their basis until finance re-checks). → the tier
CREATE OR REPLACE FUNCTION public.save_line_charge_tier(p_org uuid, p_tier jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := p_tier; v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_id uuid; v_old public.line_charge_tiers;
  v_from numeric; v_to numeric; v_rate numeric; v_vat numeric; v_port text; v_seen date; v_cur text; r public.line_charge_tiers;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF NOT app.cc_tier_editor(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'finance_approver_only'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['id','agent_party_id','line_label','port_code','container_type','kind','from_day','to_day','rate',
                                 'currency','vat_rate','source_text','seen_on','valid_from','valid_to','notes']);
  v_id := app.puuid(p, 'id');
  IF v_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.line_charge_tiers x WHERE x.id = v_id AND x.org_id = p_org FOR UPDATE;
    IF v_old.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'tier'); END IF;
  END IF;
  IF app.puuid(p, 'agent_party_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'agent_party_id'); END IF;
  IF app.ptext(p, 'kind', 40, true) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'kind'); END IF;
  v_from := app.pnum(p, 'from_day', 3650);
  IF v_from IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'from_day'); END IF;
  IF v_from <> trunc(v_from) OR v_from < 1 THEN PERFORM app.fail('MRS_INVALID', 'from_day'); END IF;
  v_to := app.pnum(p, 'to_day', 3650);
  IF v_to IS NOT NULL AND (v_to <> trunc(v_to) OR v_to < v_from) THEN PERFORM app.fail('MRS_INVALID', 'to_day'); END IF;
  v_rate := app.fin_money(p, 'rate');
  IF v_rate IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'rate'); END IF;
  IF v_rate > 1000000 THEN PERFORM app.fail('MRS_INVALID', 'rate'); END IF;
  v_vat := app.pnum(p, 'vat_rate', 100);
  v_cur := coalesce(app.fin_currency(p, 'currency'), 'SAR');
  v_seen := app.pdate(p, 'seen_on');
  IF v_seen IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'seen_on'); END IF;
  IF v_seen > app.creg_day(now()) THEN PERFORM app.fail('MRS_INVALID', 'seen_on'); END IF;
  IF char_length(coalesce(app.ptext(p, 'source_text', 300, true), '')) < 3 THEN PERFORM app.fail('MRS_REQUIRED', 'source_text'); END IF;
  v_port := upper(app.ptext(p, 'port_code', 10));
  IF v_port IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customs_ports cp WHERE cp.code = v_port) THEN PERFORM app.fail('MRS_INVALID', 'port_code'); END IF;
  IF app.ptext(p, 'container_type', 10) IS NOT NULL AND app.ptext(p, 'container_type', 10) !~ '^[A-Za-z0-9]{2,10}$' THEN
    PERFORM app.fail('MRS_INVALID', 'container_type');
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.line_charge_tiers (org_id, agent_party_id, line_label, port_code, container_type, kind, from_day, to_day, rate, currency,
                                         vat_rate, source_text, seen_on, valid_from, valid_to, notes, change_reason, created_by)
    VALUES (p_org, app.puuid(p, 'agent_party_id'), app.ptext(p, 'line_label', 80), v_port, app.ptext(p, 'container_type', 10),
            app.ptext(p, 'kind', 40), v_from::int, v_to::int, v_rate, v_cur, v_vat, app.ptext(p, 'source_text', 300), v_seen,
            app.pdate(p, 'valid_from'), app.pdate(p, 'valid_to'), app.ptext(p, 'notes', 500), v_reason, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.line_charge_tiers x
       SET agent_party_id = app.puuid(p, 'agent_party_id'), line_label = app.ptext(p, 'line_label', 80), port_code = v_port,
           container_type = app.ptext(p, 'container_type', 10), kind = app.ptext(p, 'kind', 40), from_day = v_from::int, to_day = v_to::int,
           rate = v_rate, currency = v_cur, vat_rate = v_vat, source_text = app.ptext(p, 'source_text', 300), seen_on = v_seen,
           valid_from = app.pdate(p, 'valid_from'), valid_to = app.pdate(p, 'valid_to'), notes = app.ptext(p, 'notes', 500),
           change_reason = v_reason
     WHERE x.id = v_id;
  END IF;
  SELECT * INTO r FROM public.line_charge_tiers x WHERE x.id = v_id;
  RETURN app.cc_tier_json(r);
END $$;

-- set_line_charge_tier_active(p_id, p_active, p_reason) — finance approvers of the whole org: hide (or show again); never deleted
CREATE OR REPLACE FUNCTION public.set_line_charge_tier_active(p_id uuid, p_active boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.line_charge_tiers; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v FROM public.line_charge_tiers x WHERE x.id = p_id FOR UPDATE;
  IF v.id IS NULL OR NOT app.has_role(v.org_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'tier'); END IF;
  IF NOT app.cc_tier_editor(v.org_id) THEN PERFORM app.fail('MRS_FORBIDDEN', 'finance_approver_only'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_active IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'active'); END IF;
  UPDATE public.line_charge_tiers x SET is_active = p_active, change_reason = v_reason WHERE x.id = v.id RETURNING * INTO v;
  RETURN app.cc_tier_json(v);
END $$;

-- ---------------------------------------------------------------------
-- 7. RPCs — the invoice check (finance)
-- ---------------------------------------------------------------------
-- link_invoice_line_container(p_line, p {container_id? | container_no?, bucket, kind? (line_detention: default 'detention'),
--   billed_days?, billed_from?, billed_to?, billed_amount?, note?}) — finance writers of the invoice's branch; the container of
--   the same org and readable for finance. Linking again updates the link and clears its result (check again). → the link
CREATE OR REPLACE FUNCTION public.link_invoice_line_container(p_line uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_l public.supplier_invoice_lines; v_c public.containers; v_key text; v_n int; v_bucket text; v_kind text; v_days numeric;
  k public.container_charge_checks;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_id','container_no','bucket','kind','billed_days','billed_from','billed_to','billed_amount','note']);
  v_l := app.cc_lock_line(p_line);
  IF app.puuid(p, 'container_id') IS NOT NULL THEN
    SELECT * INTO v_c FROM public.containers c WHERE c.id = app.puuid(p, 'container_id') AND c.org_id = v_l.org_id;
  ELSE
    v_key := app.cc_ctr_key(app.ptext(p, 'container_no', 20));
    IF v_key IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'container_id'); END IF;
    SELECT count(*)::int INTO v_n FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
     WHERE c.org_id = v_l.org_id AND app.cc_ctr_key(c.container_no) = v_key AND t.cancelled_at IS NULL;
    IF v_n > 1 THEN PERFORM app.fail('MRS_INVALID', 'container_ambiguous'); END IF;
    SELECT c.* INTO v_c FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
     WHERE c.org_id = v_l.org_id AND app.cc_ctr_key(c.container_no) = v_key AND t.cancelled_at IS NULL;
  END IF;
  IF v_c.id IS NULL OR NOT app.has_tx_role(v_c.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'container'); END IF;
  v_bucket := app.ptext(p, 'bucket', 40, true);
  IF NOT app.is_code('container_charge_bucket', v_bucket) THEN PERFORM app.fail('MRS_INVALID', 'bucket'); END IF;
  v_kind := app.ptext(p, 'kind', 40);
  IF v_bucket = 'line_detention' THEN v_kind := coalesce(v_kind, 'detention');
  ELSIF v_kind IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'kind');
  END IF;
  v_days := app.pnum(p, 'billed_days', 3650);
  IF v_days IS NOT NULL AND v_days <> trunc(v_days) THEN PERFORM app.fail('MRS_INVALID', 'billed_days'); END IF;
  INSERT INTO public.container_charge_checks (org_id, transaction_id, container_id, supplier_invoice_id, invoice_line_id, bucket, kind,
                                              billed_days, billed_from, billed_to, billed_amount, note, created_by)
  VALUES (v_l.org_id, v_c.transaction_id, v_c.id, v_l.supplier_invoice_id, v_l.id, v_bucket, v_kind, v_days::int,
          app.pdate(p, 'billed_from'), app.pdate(p, 'billed_to'), app.fin_money(p, 'billed_amount'), app.ptext(p, 'note', 1000), auth.uid())
  ON CONFLICT (invoice_line_id, container_id) DO UPDATE
     SET bucket = EXCLUDED.bucket, kind = EXCLUDED.kind, billed_days = EXCLUDED.billed_days, billed_from = EXCLUDED.billed_from,
         billed_to = EXCLUDED.billed_to, billed_amount = EXCLUDED.billed_amount, note = EXCLUDED.note, is_active = true,
         expected_days = NULL, excluded_days = NULL, expected_amount = NULL, currency = NULL, basis = NULL, result = NULL,
         checked_by = NULL, checked_at = NULL
  RETURNING * INTO k;
  RETURN app.cc_check_json(k);
END $$;

-- set_charge_link_active(p_id, p_active, p_reason) — finance writers of the invoice's branch: hide a wrong link (never deleted);
-- its result is cleared either way
CREATE OR REPLACE FUNCTION public.set_charge_link_active(p_id uuid, p_active boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.container_charge_checks; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO k FROM public.container_charge_checks x WHERE x.id = p_id;
  IF k.id IS NULL OR NOT app.has_tx_role(k.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'charge_check'); END IF;
  PERFORM app.cc_lock_line(k.invoice_line_id);
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_active IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'active'); END IF;
  UPDATE public.container_charge_checks x
     SET is_active = p_active, change_reason = v_reason, expected_days = NULL, excluded_days = NULL, expected_amount = NULL,
         currency = NULL, basis = NULL, result = NULL, checked_by = NULL, checked_at = NULL
   WHERE x.id = k.id RETURNING * INTO k;
  RETURN app.cc_check_json(k);
END $$;

-- invoice_charge_check(p_si) — finance readers of the invoice's branch: {invoice, lines [{…, links, suggestions}], summary,
--   can_write, can_approve}. summary.n_unchecked / n_over / n_no_rule tell the approve screen to ask for a note.
CREATE OR REPLACE FUNCTION public.invoice_charge_check(p_si uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE si public.supplier_invoices;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO si FROM public.supplier_invoices x WHERE x.id = p_si;
  IF si.id IS NULL OR NOT app.has_branch_role(si.org_id, si.branch_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'supplier_invoice'); END IF;
  RETURN jsonb_build_object(
    'invoice', jsonb_build_object('id', si.id, 'invoice_number', si.invoice_number, 'invoice_date', si.invoice_date, 'status', si.status,
      'currency', si.currency, 'subtotal', si.subtotal, 'total_amount', si.total_amount, 'branch_id', si.branch_id,
      'supplier_id', si.supplier_id,
      'supplier_name_ar', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = si.supplier_id),
      'supplier_name_en', (SELECT pa.name_en FROM public.parties pa WHERE pa.id = si.supplier_id)),
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'line_no', l.line_no, 'description', l.description,
        'net_amount', l.net_amount, 'quantity', l.quantity, 'container_no_hint', l.container_no_hint, 'review_status', l.review_status,
        'links', coalesce((SELECT jsonb_agg(app.cc_check_json(k) ORDER BY k.is_active DESC, k.created_at)
                             FROM public.container_charge_checks k WHERE k.invoice_line_id = l.id
                              AND app.has_tx_role(k.transaction_id, app.fin_read_roles())), '[]'::jsonb),
        'suggestions', coalesce((SELECT jsonb_agg(jsonb_build_object('container_id', c.id, 'container_no', c.container_no,
                                    'transaction_id', c.transaction_id, 'tx_ref', t.ref) ORDER BY c.container_no)
                                   FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
                                  WHERE c.org_id = si.org_id AND t.cancelled_at IS NULL AND l.container_no_hint IS NOT NULL
                                    AND app.cc_ctr_key(c.container_no) = app.cc_ctr_key(l.container_no_hint)
                                    AND app.has_tx_role(c.transaction_id, app.fin_read_roles())
                                    AND NOT EXISTS (SELECT 1 FROM public.container_charge_checks k WHERE k.invoice_line_id = l.id
                                                      AND k.container_id = c.id AND k.is_active)), '[]'::jsonb))
        ORDER BY l.line_no)
      FROM public.supplier_invoice_lines l WHERE l.supplier_invoice_id = si.id), '[]'::jsonb),
    -- the summary counts only the links the caller may read; a stored result that a fresh computation no longer gives counts
    -- as stale (needs a new «فحص»); needs_note covers every active link (a note always clears it)
    'summary', (SELECT jsonb_build_object('n_links', count(*)::int, 'n_unchecked', count(*) FILTER (WHERE k.result IS NULL)::int,
        'n_stale', count(*) FILTER (WHERE k.result IS NOT NULL AND k.result IS DISTINCT FROM k.live)::int,
        'n_match', count(*) FILTER (WHERE k.result = 'match')::int, 'n_over', count(*) FILTER (WHERE k.result = 'over')::int,
        'n_under', count(*) FILTER (WHERE k.result = 'under')::int, 'n_no_rule', count(*) FILTER (WHERE k.result = 'no_rule')::int,
        'n_incomplete', count(*) FILTER (WHERE k.result = 'incomplete')::int, 'n_manual', count(*) FILTER (WHERE k.result = 'manual')::int,
        'n_soc', count(*) FILTER (WHERE k.result = 'soc')::int,
        'needs_note', count(*) = 0 OR count(*) FILTER (WHERE k.result IS NULL OR k.result IN ('over','no_rule','incomplete')
                                                        OR k.result IS DISTINCT FROM k.live) > 0
                      OR EXISTS (SELECT 1 FROM public.container_charge_checks h WHERE h.supplier_invoice_id = si.id AND h.is_active
                                   AND NOT app.has_tx_role(h.transaction_id, app.fin_read_roles())
                                   AND (h.result IS NULL OR h.result IN ('over','no_rule','incomplete') OR h.result IS DISTINCT FROM app.cc_live_result(h.id))),
        'checked_at', max(k.checked_at))
      FROM (SELECT x.*, app.cc_live_result(x.id) AS live FROM public.container_charge_checks x
             WHERE x.supplier_invoice_id = si.id AND x.is_active AND app.has_tx_role(x.transaction_id, app.fin_read_roles())) k),
    'can_write', app.has_branch_role(si.org_id, si.branch_id, app.fin_write_roles()) AND si.status <> 'void',
    'can_approve', app.has_branch_role(si.org_id, si.branch_id, app.fin_approve_roles()));
END $$;

-- check_line_charge_invoice(p_si) — finance writers of the invoice's branch: computes every active link and stores the result
-- (running it again gives the same figures). Writes nothing on the invoice or its lines. → invoice_charge_check
CREATE OR REPLACE FUNCTION public.check_line_charge_invoice(p_si uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE si public.supplier_invoices; k record; x jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  si := app.fin_lock_invoice(p_si, app.fin_write_roles());
  IF si.status = 'void' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'invoice_void'); END IF;
  FOR k IN SELECT c.id FROM public.container_charge_checks c WHERE c.supplier_invoice_id = si.id AND c.is_active
             AND app.has_tx_role(c.transaction_id, app.fin_read_roles()) ORDER BY c.id FOR UPDATE LOOP
    x := app.cc_compute(k.id);
    UPDATE public.container_charge_checks c
       SET result = x ->> 'result', expected_days = (x ->> 'expected_days')::int, excluded_days = (x ->> 'excluded_days')::int,
           expected_amount = (x ->> 'expected_amount')::numeric, currency = x ->> 'currency',
           basis = (x -> 'basis') || jsonb_build_object('reasons', x -> 'reasons', 'billed_amount_used', x -> 'billed_amount_used'),
           checked_by = auth.uid(), checked_at = now()
     WHERE c.id = k.id;
  END LOOP;
  PERFORM app.fin_event(si.org_id, (SELECT c.transaction_id FROM public.container_charge_checks c WHERE c.supplier_invoice_id = si.id
                                     AND c.is_active ORDER BY c.created_at LIMIT 1), 'charge_check', 'supplier_invoice', si.id);
  RETURN public.invoice_charge_check(si.id);
END $$;

-- container_costs(p_container) — finance readers of the container's branch: the buckets of one container, each from its own
--   records, never merged: {container, buckets [{bucket, items, totals {currency: amount}}], claims {items, totals}}
CREATE OR REPLACE FUNCTION public.container_costs(p_container uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c public.containers; v_items jsonb; v_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO c FROM public.containers x WHERE x.id = p_container;
  IF c.id IS NULL OR NOT app.has_tx_role(c.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'container'); END IF;
  IF NOT app.has_tx_role(c.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'finance'); END IF;
  WITH src AS (
    -- demurrage cases: storage → port storage; demurrage / detention → line detention (estimated net amount)
    SELECT CASE WHEN dc.kind = 'storage' THEN 'port_storage' ELSE 'line_detention' END AS bucket, 'demurrage_case' AS source, dc.id,
           dc.estimated_amount AS amount, dc.currency, dc.status, NULL::text AS ref, dc.free_until AS d_from, dc.charged_until AS d_to,
           NULL::numeric AS shared_total
      FROM public.demurrage_cases dc WHERE dc.container_id = c.id AND dc.status <> 'void'
    UNION ALL
    -- a paid extension (the amount is the request's: this container's equal share; the whole amount kept in shared_total)
    SELECT 'paid_extension', 'extension_charge', ch.id, round(ch.amount / greatest(cardinality(r.container_ids), 1), 2), ch.currency, r.status,
           cardinality(r.container_ids)::text, r.current_deadline, r.decided_until,
           CASE WHEN cardinality(r.container_ids) > 1 THEN ch.amount END
      FROM public.return_extension_charges ch JOIN public.return_extension_requests r ON r.id = ch.request_id
     WHERE c.id = ANY (r.container_ids)
    UNION ALL
    -- damage (repair fees)
    SELECT 'damage', 'cost_adjustment', ca.id, ca.amount, ca.currency, ca.status, NULL, NULL, NULL, NULL
      FROM public.cost_adjustments ca WHERE ca.container_id = c.id AND ca.kind = 'repair' AND ca.status <> 'rejected'
    UNION ALL
    -- an extra trip after a change of the return place (the reference only; its money is an invoice line linked here)
    SELECT 'extra_trip', 'return_change', rc.id, NULL, NULL, NULL, rc.extra_trip_ref, NULL, NULL, NULL
      FROM public.container_return_changes rc WHERE rc.container_id = c.id AND rc.extra_trip_ref IS NOT NULL
    UNION ALL
    -- the invoice lines linked to this container, per bucket (billed net amount)
    -- (the link's own amount, else the whole line when it is linked to this container only)
    SELECT k.bucket, 'invoice_line', k.id,
           coalesce(k.billed_amount, CASE WHEN (SELECT count(*) FROM public.container_charge_checks x
                                                 WHERE x.invoice_line_id = k.invoice_line_id AND x.is_active) = 1 THEN l.net_amount END),
           coalesce(k.currency, si.currency), k.result, si.invoice_number, k.billed_from, k.billed_to, NULL
      FROM public.container_charge_checks k JOIN public.supplier_invoices si ON si.id = k.supplier_invoice_id
      JOIN public.supplier_invoice_lines l ON l.id = k.invoice_line_id
     WHERE k.container_id = c.id AND k.is_active AND si.status <> 'void'
  ), b AS (
    SELECT s.bucket, jsonb_agg(jsonb_build_object('source', s.source, 'id', s.id, 'amount', s.amount, 'currency', s.currency,
             'status', s.status, 'ref', s.ref, 'from', s.d_from, 'to', s.d_to,
             'shared', s.shared_total IS NOT NULL, 'shared_total', s.shared_total) ORDER BY s.source, s.d_from NULLS LAST, s.id) AS items
      FROM src s GROUP BY s.bucket
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('bucket', l.code, 'label_ar', l.label_ar, 'label_en', l.label_en,
           'items', coalesce(b.items, '[]'::jsonb),
           'totals', coalesce((SELECT jsonb_object_agg(z.cur, z.amt) FROM (
              SELECT e ->> 'currency' cur, sum((e ->> 'amount')::numeric) amt FROM jsonb_array_elements(coalesce(b.items, '[]'::jsonb)) e
               WHERE e ->> 'amount' IS NOT NULL AND e ->> 'source' <> 'invoice_line' GROUP BY 1) z), '{}'::jsonb),
           'billed', coalesce((SELECT jsonb_object_agg(z.cur, z.amt) FROM (
              SELECT e ->> 'currency' cur, sum((e ->> 'amount')::numeric) amt FROM jsonb_array_elements(coalesce(b.items, '[]'::jsonb)) e
               WHERE e ->> 'amount' IS NOT NULL AND e ->> 'source' = 'invoice_line' GROUP BY 1) z), '{}'::jsonb))
           ORDER BY l.sort), '[]'::jsonb)
    INTO v_items
    FROM public.status_labels l LEFT JOIN b ON b.bucket = l.code
   WHERE l.domain = 'container_charge_bucket';
  SELECT coalesce(array_agg(x.id), '{}') INTO v_ids FROM public.container_claims x WHERE x.container_id = c.id;
  RETURN jsonb_build_object('container', jsonb_build_object('id', c.id, 'container_no', c.container_no, 'transaction_id', c.transaction_id,
      'return_status', c.return_status, 'returned_at', c.returned_at,
      'soc', coalesce((SELECT ro.shipper_owned FROM public.container_return_ops ro WHERE ro.container_id = c.id), false)),
    'buckets', v_items,
    'claims', jsonb_build_object('items', coalesce((SELECT jsonb_agg(app.cc_claim_json(x) ORDER BY x.created_at)
                                                      FROM public.container_claims x WHERE x.id = ANY (v_ids)), '[]'::jsonb),
                                 'totals', app.cc_claim_totals(v_ids)));
END $$;

-- ---------------------------------------------------------------------
-- 8. RPCs — the claims (finance)
-- ---------------------------------------------------------------------
-- open_container_claim(p {check_id? | (container_id, supplier_invoice_id, invoice_line_id?, bucket), reason, amount?, currency?,
--   evidence_document_ids?, note, idempotencyKey?}) — finance writers of the container's branch. From a check: the amount
--   defaults to billed − expected when the check is 'over'. One open claim per check. → the claim
CREATE OR REPLACE FUNCTION public.open_container_claim(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.container_charge_checks; v_c public.containers; si public.supplier_invoices; v_key uuid; v_replay jsonb;
  v_amount numeric; v_cur text; v_line uuid; v_bucket text; v_ids uuid[]; x public.container_claims;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['check_id','container_id','supplier_invoice_id','invoice_line_id','bucket','reason','amount','currency',
                                 'evidence_document_ids','note','idempotencyKey']);
  IF app.puuid(p, 'check_id') IS NOT NULL THEN
    SELECT * INTO k FROM public.container_charge_checks y WHERE y.id = app.puuid(p, 'check_id');
    IF k.id IS NULL OR NOT app.has_tx_role(k.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'charge_check'); END IF;
    IF NOT k.is_active THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'check_hidden'); END IF;
    SELECT * INTO v_c FROM public.containers y WHERE y.id = k.container_id;
    SELECT * INTO si FROM public.supplier_invoices y WHERE y.id = k.supplier_invoice_id;
    v_line := k.invoice_line_id; v_bucket := k.bucket;
  ELSE
    SELECT * INTO v_c FROM public.containers y WHERE y.id = app.puuid(p, 'container_id');
    IF v_c.id IS NULL OR NOT app.has_tx_role(v_c.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'container'); END IF;
    SELECT * INTO si FROM public.supplier_invoices y WHERE y.id = app.puuid(p, 'supplier_invoice_id') AND y.org_id = v_c.org_id;
    IF si.id IS NULL OR NOT app.has_branch_role(si.org_id, si.branch_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'supplier_invoice'); END IF;
    v_line := app.puuid(p, 'invoice_line_id');
    IF v_line IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.id = v_line AND l.supplier_invoice_id = si.id) THEN
      PERFORM app.fail('MRS_INVALID', 'invoice_line_id');
    END IF;
    v_bucket := app.ptext(p, 'bucket', 40, true);
  END IF;
  IF NOT app.has_tx_role(v_c.transaction_id, app.fin_write_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF si.status = 'void' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'invoice_void'); END IF;
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('open_container_claim', v_key, p - 'idempotencyKey', v_c.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_amount := app.fin_money(p, 'amount');
  IF v_amount IS NULL AND k.id IS NOT NULL AND k.result = 'over' THEN
    v_amount := coalesce(k.billed_amount, (k.basis ->> 'billed_amount_used')::numeric) - k.expected_amount;
  END IF;
  IF v_amount IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'amount'); END IF;
  IF v_amount <= 0 THEN PERFORM app.fail('MRS_INVALID', 'amount'); END IF;
  v_cur := coalesce(app.fin_currency(p, 'currency'), k.currency, si.currency);
  PERFORM app.fin_note(app.ptext(p, 'note', 1000), 'note', 1000);
  IF p ? 'evidence_document_ids' THEN
    IF jsonb_typeof(p -> 'evidence_document_ids') <> 'array' THEN PERFORM app.fail('MRS_INVALID', 'evidence_document_ids'); END IF;
    BEGIN
      SELECT coalesce(array_agg((e #>> '{}')::uuid), '{}') INTO v_ids FROM jsonb_array_elements(p -> 'evidence_document_ids') e;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app.fail('MRS_INVALID', 'evidence_document_ids');
    END;
  END IF;
  IF k.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.container_claims y WHERE y.check_id = k.id AND y.status = 'under_review') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'claim_open');
  END IF;
  INSERT INTO public.container_claims (org_id, transaction_id, container_id, supplier_invoice_id, invoice_line_id, check_id, bucket, reason,
                                       amount, currency, evidence_document_ids, note, created_by)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, si.id, v_line, k.id, v_bucket, app.ptext(p, 'reason', 40, true), v_amount, v_cur,
          coalesce(v_ids, '{}'), app.ptext(p, 'note', 1000), auth.uid())
  RETURNING * INTO x;
  PERFORM app.fin_event(x.org_id, x.transaction_id, 'claim_open', 'container_claim', x.id, NULL, 'under_review');
  RETURN app.idem_finish('open_container_claim', v_key, app.cc_claim_json(x));
END $$;

-- record_claim_progress(p_id, p {sent_at?, agent_answer?, answered_at?}) — finance writers: the staff statements «أُرسلت للوكيل»
--   (nothing is sent from here) and the agent's answer as read. Only while under review. → the claim
CREATE OR REPLACE FUNCTION public.record_claim_progress(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE x public.container_claims; v_sent timestamptz; v_ans text; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['sent_at','agent_answer','answered_at']);
  SELECT * INTO x FROM public.container_claims y WHERE y.id = p_id FOR UPDATE;
  IF x.id IS NULL OR NOT app.has_tx_role(x.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'claim'); END IF;
  IF NOT app.has_tx_role(x.transaction_id, app.fin_write_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF x.status <> 'under_review' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'claim_decided'); END IF;
  v_sent := app.pts(p, 'sent_at');
  v_ans := app.ptext(p, 'agent_answer', 1000);
  v_at := app.pts(p, 'answered_at');
  IF v_sent IS NULL AND v_ans IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'sent_at'); END IF;
  IF v_sent > now() + interval '1 hour' OR v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'date'); END IF;
  UPDATE public.container_claims y
     SET sent_at = coalesce(v_sent, y.sent_at), sent_by = CASE WHEN v_sent IS NOT NULL THEN auth.uid() ELSE y.sent_by END,
         agent_answer = coalesce(v_ans, y.agent_answer),
         answered_at = CASE WHEN v_ans IS NOT NULL THEN coalesce(v_at, now()) ELSE y.answered_at END
   WHERE y.id = x.id RETURNING * INTO x;
  RETURN app.cc_claim_json(x);
END $$;

-- decide_container_claim(p_id, p {status: recovered | rejected | borne_by_office, note}) — recovered / rejected: finance writers
--   of the branch; borne_by_office «تحمّلها المكتب»: finance APPROVERS of the branch, not the one who opened it (admin excepted).
--   A note always. A decided claim never changes. → the claim
CREATE OR REPLACE FUNCTION public.decide_container_claim(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE x public.container_claims; v_status text; v_note text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['status','note']);
  SELECT * INTO x FROM public.container_claims y WHERE y.id = p_id FOR UPDATE;
  IF x.id IS NULL OR NOT app.has_tx_role(x.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'claim'); END IF;
  IF x.status <> 'under_review' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'claim_decided'); END IF;
  v_status := app.ptext(p, 'status', 40, true);
  IF v_status = 'under_review' OR NOT app.is_code('container_claim_status', v_status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_note := app.fin_note(app.ptext(p, 'note', 1000), 'note', 1000);
  IF v_status = 'borne_by_office' THEN
    IF NOT app.has_tx_role(x.transaction_id, app.fin_approve_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
    PERFORM app.fin_four_eyes(x.org_id, x.created_by);
  ELSIF NOT app.has_tx_role(x.transaction_id, app.fin_write_roles()) THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'role');
  END IF;
  UPDATE public.container_claims y SET status = v_status, decision_note = v_note, decided_by = auth.uid(), decided_at = now()
   WHERE y.id = x.id RETURNING * INTO x;
  PERFORM app.fin_event(x.org_id, x.transaction_id, 'claim_decide', 'container_claim', x.id, 'under_review', v_status);
  RETURN app.cc_claim_json(x);
END $$;

-- list_container_claims(p_org, p {status?, branch_id?, container_id?, supplier_invoice_id?, limit?, offset?}) — finance readers
--   (branch scope): {items, total, totals {under_review, borne_by_office, recovered, rejected: {currency: amount}}}
CREATE OR REPLACE FUNCTION public.list_container_claims(p_org uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p, '{}'::jsonb); v_status text; v_branch uuid; v_ids uuid[]; v_lim int; v_off int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.fin_org_read(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['status','branch_id','container_id','supplier_invoice_id','limit','offset']);
  v_status := app.ptext(f, 'status', 40);
  IF v_status IS NOT NULL AND NOT app.is_code('container_claim_status', v_status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_branch := app.puuid(f, 'branch_id');
  v_lim := coalesce(app.pnum(f, 'limit', 500)::int, 200);
  v_off := coalesce(app.pnum(f, 'offset', 1000000)::int, 0);
  SELECT coalesce(array_agg(x.id), '{}') INTO v_ids
    FROM public.container_claims x JOIN public.transactions t ON t.id = x.transaction_id
   WHERE x.org_id = p_org AND app.has_tx_role(x.transaction_id, app.fin_read_roles())
     AND (v_branch IS NULL OR t.branch_id = v_branch)
     AND (app.puuid(f, 'container_id') IS NULL OR x.container_id = app.puuid(f, 'container_id'))
     AND (app.puuid(f, 'supplier_invoice_id') IS NULL OR x.supplier_invoice_id = app.puuid(f, 'supplier_invoice_id'));
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(app.cc_claim_json(z) ORDER BY (z.status = 'under_review') DESC, z.created_at DESC, z.id)
                         FROM (SELECT y.id FROM public.container_claims y WHERE y.id = ANY (v_ids) AND (v_status IS NULL OR y.status = v_status)
                                ORDER BY (y.status = 'under_review') DESC, y.created_at DESC, y.id LIMIT v_lim OFFSET v_off) s
                         JOIN public.container_claims z ON z.id = s.id), '[]'::jsonb),
    'total', (SELECT count(*)::int FROM public.container_claims y WHERE y.id = ANY (v_ids) AND (v_status IS NULL OR y.status = v_status)),
    'totals', app.cc_claim_totals(v_ids),
    'can_write', app.has_role(p_org, app.fin_write_roles()), 'can_approve', app.has_role(p_org, app.fin_approve_roles()));
END $$;

-- ---------------------------------------------------------------------
-- 9. the management numbers
-- ---------------------------------------------------------------------
-- creg_metrics(p_org, p {branch_id?, week_end? (date, default today), month? ('YYYY-MM', default this month)}) — staff (branch
--   scope). daily: open empties out of the port (sea, not LCL / Ro-Ro / SOC), of which the place or the deadline is unknown;
--   weekly (week_end − 6 … week_end): the agent's response time (extension request sent → decided; a message statement to the
--   agent → the next agent answer), median + average hours, per agent; monthly: the returned containers and — finance readers
--   only, else null — the cost borne by the office (claims «تحمّلها المكتب» decided that month) per returned container, with the
--   claims still «قيد المراجعة» apart. Riyadh days throughout.
CREATE OR REPLACE FUNCTION public.creg_metrics(p_org uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p, '{}'::jsonb); v_scope uuid[]; v_fscope uuid[]; v_branch uuid; v_today date := app.creg_day(now());
  v_wend date; v_wfrom date; v_month text; v_mfrom date; v_mto date; v_fin boolean; v_daily jsonb; v_week jsonb; v_monthly jsonb;
  v_ret int; v_ret_fin int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['branch_id','week_end','month']);
  v_scope := app.rpt_scope(p_org, app.staff_roles());
  v_branch := app.puuid(f, 'branch_id');
  IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = v_branch AND b.org_id = p_org) THEN
    PERFORM app.fail('MRS_INVALID', 'branch_id');
  END IF;
  v_wend := coalesce(app.pdate(f, 'week_end'), v_today);
  v_wfrom := v_wend - 6;
  v_month := coalesce(app.ptext(f, 'month', 7), to_char(v_today, 'YYYY-MM'));
  IF v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN PERFORM app.fail('MRS_INVALID', 'month'); END IF;
  v_mfrom := (v_month || '-01')::date;
  v_mto := (v_mfrom + interval '1 month')::date - 1;
  v_fin := app.has_role(p_org, app.fin_read_roles());
  v_fscope := CASE WHEN v_fin THEN app.rpt_scope(p_org, app.fin_read_roles()) END;
  -- daily: the open empties out of the port (the register's scope)
  SELECT jsonb_build_object('as_of', v_today, 'open_empties', count(*)::int,
           'unknown_place', count(*) FILTER (WHERE c.return_yard_party_id IS NULL AND nullif(btrim(coalesce(c.return_location, '')), '') IS NULL)::int,
           'unknown_deadline', count(*) FILTER (WHERE c.return_deadline IS NULL AND ft.plan_lfd IS NULL)::int)
    INTO v_daily
    FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
    LEFT JOIN public.container_free_time ft ON ft.container_id = c.id
    LEFT JOIN public.container_return_ops ro ON ro.container_id = c.id
   WHERE c.org_id = p_org AND t.mode = 'sea' AND NOT coalesce(t.is_draft, false) AND t.cancelled_at IS NULL
     AND coalesce(t.cargo_unit_type, 'container') <> 'roro' AND c.container_type IS DISTINCT FROM 'LCL' AND NOT coalesce(ro.shipper_owned, false)
     AND c.return_status IN ('pending','evidence_submitted','disputed')
     AND (c.gate_out_at IS NOT NULL OR c.delivered_at IS NOT NULL OR c.operational_state IN ('gated_out','delivered'))
     AND (v_scope IS NULL OR t.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR t.branch_id = v_branch);
  -- weekly: the agent's response time
  WITH ext AS (
    SELECT r.agent_party_id AS agent, extract(epoch FROM (r.decided_at - r.sent_at)) / 3600.0 AS h
      FROM public.return_extension_requests r JOIN public.transactions t ON t.id = r.transaction_id
     WHERE r.org_id = p_org AND r.sent_at IS NOT NULL AND r.decided_at IS NOT NULL AND r.decided_at >= r.sent_at
       AND app.creg_day(r.decided_at) BETWEEN v_wfrom AND v_wend
       AND (v_scope IS NULL OR t.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR t.branch_id = v_branch)
  ), msg AS (
    SELECT app.creg_agent_of(a.container_id) AS agent,
           extract(epoch FROM (a.occurred_at - (SELECT max(m.occurred_at) FROM public.container_followups m
                                                 WHERE m.container_id = a.container_id AND m.kind = 'message_sent'
                                                   AND m.template_code LIKE 'agent\_%' AND m.occurred_at <= a.occurred_at))) / 3600.0 AS h
      FROM public.container_followups a JOIN public.transactions t ON t.id = a.transaction_id
     WHERE a.org_id = p_org AND a.kind = 'agent_answer' AND app.creg_day(a.occurred_at) BETWEEN v_wfrom AND v_wend
       AND (v_scope IS NULL OR t.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR t.branch_id = v_branch)
  ), allr AS (
    SELECT 'extension' AS src, e.agent, e.h FROM ext e
    UNION ALL SELECT 'message', m.agent, m.h FROM msg m WHERE m.h IS NOT NULL
  )
  SELECT jsonb_build_object('from', v_wfrom, 'to', v_wend,
    'extension', (SELECT jsonb_build_object('n', count(*)::int, 'median_hours', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x.h))::numeric, 1),
                                            'avg_hours', round(avg(x.h)::numeric, 1)) FROM allr x WHERE x.src = 'extension'),
    'messages', (SELECT jsonb_build_object('n', count(*)::int, 'median_hours', round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x.h))::numeric, 1),
                                           'avg_hours', round(avg(x.h)::numeric, 1)) FROM allr x WHERE x.src = 'message'),
    'by_agent', coalesce((SELECT jsonb_agg(jsonb_build_object('agent_party_id', g.agent, 'name_ar', pa.name_ar, 'name_en', pa.name_en,
                                    'n', g.n, 'median_hours', g.med) ORDER BY g.med DESC NULLS LAST, pa.name_ar)
                            FROM (SELECT x.agent, count(*)::int n, round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x.h))::numeric, 1) med
                                    FROM allr x GROUP BY x.agent) g LEFT JOIN public.parties pa ON pa.id = g.agent), '[]'::jsonb))
    INTO v_week;
  -- monthly: the returned containers; the cost borne by the office (finance readers only)
  SELECT count(*)::int, count(*) FILTER (WHERE v_fin AND (v_fscope IS NULL OR t.branch_id = ANY (v_fscope)))::int INTO v_ret, v_ret_fin
    FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
    LEFT JOIN public.container_return_ops ro ON ro.container_id = c.id
   WHERE c.org_id = p_org AND t.mode = 'sea' AND NOT coalesce(t.is_draft, false) AND t.cancelled_at IS NULL AND c.container_type IS DISTINCT FROM 'LCL'
     AND coalesce(t.cargo_unit_type, 'container') <> 'roro' AND NOT coalesce(ro.shipper_owned, false)
     AND c.return_status = 'returned_verified' AND app.creg_day(c.returned_at) BETWEEN v_mfrom AND v_mto
     AND (v_scope IS NULL OR t.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR t.branch_id = v_branch);
  v_monthly := jsonb_build_object('month', v_month, 'from', v_mfrom, 'to', v_mto, 'returned_containers', v_ret, 'fin', v_fin,
    'returned_containers_fin', CASE WHEN v_fin THEN v_ret_fin END,
    'borne', CASE WHEN v_fin THEN coalesce((SELECT jsonb_agg(jsonb_build_object('currency', s.currency, 'amount', s.amount, 'claims', s.n,
                                          'per_container', CASE WHEN v_ret_fin > 0 THEN round(s.amount / v_ret_fin, 2) END) ORDER BY s.currency)
              FROM (SELECT x.currency, sum(x.amount) amount, count(*)::int n FROM public.container_claims x JOIN public.transactions t ON t.id = x.transaction_id
                     WHERE x.org_id = p_org AND x.status = 'borne_by_office' AND app.creg_day(x.decided_at) BETWEEN v_mfrom AND v_mto
                       AND app.has_tx_role(x.transaction_id, app.fin_read_roles()) AND (v_branch IS NULL OR t.branch_id = v_branch)
                     GROUP BY x.currency) s), '[]'::jsonb) END,
    'under_review', CASE WHEN v_fin THEN coalesce((SELECT jsonb_agg(jsonb_build_object('currency', s.currency, 'amount', s.amount, 'claims', s.n) ORDER BY s.currency)
              FROM (SELECT x.currency, sum(x.amount) amount, count(*)::int n FROM public.container_claims x JOIN public.transactions t ON t.id = x.transaction_id
                     WHERE x.org_id = p_org AND x.status = 'under_review'
                       AND app.has_tx_role(x.transaction_id, app.fin_read_roles()) AND (v_branch IS NULL OR t.branch_id = v_branch)
                     GROUP BY x.currency) s), '[]'::jsonb) END);
  RETURN jsonb_build_object('daily', v_daily, 'weekly', v_week, 'monthly', v_monthly, 'fin', v_fin);
END $$;

-- ---------------------------------------------------------------------
-- 10. conversion: the three tables are deleted with the transactions / parties
-- ---------------------------------------------------------------------
-- from 20261226000100_creg_custody.sql (latest), lines changed are marked «CR5»
CREATE OR REPLACE FUNCTION app.convert_delete_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    -- intake / clients / access
    'public.service_requests', 'public.clients', 'public.client_aliases', 'public.client_users', 'public.invitations',
    'public.idempotency_keys', 'public.import_batches', 'public.import_rows', 'public.contact_messages',
    -- operations
    'public.tx_storage_overrides', 'public.container_storage',                                                    -- SG (20261206000100)
    'public.container_free_time', 'public.return_extension_terms', 'public.return_extension_charges',            -- CR (20261224000100)
    'public.free_time_rules',                                                                                     -- CR (20261224000100)
    'public.container_cannot_return', 'public.container_return_changes', 'public.container_followups',  -- (20261225000100) -- CR3
    'public.shift_handover_items', 'public.shift_handovers', 'public.temp_yard_recon', 'public.temp_yard_custody', 'public.container_return_ops', -- CR4
    'public.container_claims', 'public.container_charge_checks', 'public.line_charge_tiers',                     -- CR5
    'public.tx_fee_invoices',                                                                                     -- FEE (20261218000100)
    'public.archive_files', 'public.archive_groups', 'public.archive_batches',                                   -- AR (20261220000100)
    'public.tx_mail_parts', 'public.tx_mail_messages',                                                            -- EM (20261222000100)
    'public.inbox_items',                                                                                         -- IB (20261221000100)
    'public.tx_action_answers',                                                                                   -- SA (20261216011100)
    'public.transactions', 'public.transaction_events', 'public.transaction_bls', 'public.bills_of_lading',
    'public.customs_declarations', 'public.containers', 'public.documents', 'public.document_extractions',
    'public.document_matches',
    'public.doc_batches', 'public.doc_batch_documents', 'public.transaction_shipment_data',
    'public.shipment_invoice_items', 'public.shipment_packing_items',
    'public.declaration_approvals', 'public.declaration_items', 'public.hs_reference',
    'public.parties', 'public.party_ports',
    'public.drivers', 'public.trucks', 'public.transport_trips', 'public.port_appointments',
    'public.appointment_drafts', 'public.appointment_draft_cards', 'public.empty_return_proofs',
    'public.demurrage_cases', 'public.operational_exceptions', 'public.operational_alerts',
    -- costs (G4)
    'public.cost_accruals', 'public.cost_adjustments', 'public.cost_allocations', 'public.client_charges',
    'public.charge_collections', 'public.supplier_invoices', 'public.supplier_invoice_lines', 'public.supplier_payments',
    'public.finance_documents',
    'public.client_disbursements', 'public.disbursement_allocations', 'public.payment_documents',                -- PAY
    'public.client_custody_entries',                                                                              -- PAY
    -- billing (G5)
    'public.billing_intents', 'public.billing_intent_lines', 'public.billing_review_items', 'public.billing_sync_jobs',
    'public.billing_sync_attempts', 'public.daftra_client_links', 'public.daftra_mock_accounts',
    'public.daftra_runs', 'public.daftra_client_import_rows', 'public.daftra_invoice_candidates',                -- L7
    'public.daftra_supplier_links', 'public.daftra_purchase_drafts',                                              -- L7
    'public.daftra_opening_searches',                                                                             -- AO (20261217000100)
    -- inbox (G6b)
    'public.msg_threads', 'public.msg_messages', 'public.msg_message_events', 'public.msg_attachments',
    'public.msg_extractions', 'public.msg_summaries', 'public.msg_classifications', 'public.msg_ai_runs',
    'public.msg_replies', 'public.msg_reply_versions', 'public.msg_reply_approvals', 'public.msg_outbound',
    'public.msg_delivery_events', 'public.msg_jobs', 'public.msg_job_attempts', 'public.msg_thread_links',
    'public.msg_contacts', 'public.msg_contact_addresses', 'public.msg_contact_authorizations', 'public.msg_mock_mailboxes',
    -- legacy import (LI): staged rows, then the runs (transactions.import_run_id points to a run)
    'public.legacy_import_rows', 'public.legacy_import_runs',
    -- RX: empty-return extension requests
    'public.return_extension_requests'
  ]::text[]
$$;

-- ---------------------------------------------------------------------
-- 11. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created function's privileges,
--     restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tg_line_charge_tiers_before(), app.tg_container_charge_checks_before(), app.tg_container_claims_before(),
  app.cc_ctr_key(text), app.cc_tier_editor(uuid), app.cc_tier_json(public.line_charge_tiers),
  app.cc_tier_for(uuid, uuid, text, text, text, int, date), app.cc_compute(uuid), app.cc_live_result(uuid), app.cc_check_json(public.container_charge_checks),
  app.cc_claim_json(public.container_claims), app.cc_claim_totals(uuid[]), app.cc_lock_line(uuid), app.convert_delete_tables()
FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_line_charge_tiers(uuid, jsonb), public.save_line_charge_tier(uuid, jsonb, text),
  public.set_line_charge_tier_active(uuid, boolean, text), public.link_invoice_line_container(uuid, jsonb),
  public.set_charge_link_active(uuid, boolean, text), public.invoice_charge_check(uuid), public.check_line_charge_invoice(uuid),
  public.container_costs(uuid), public.open_container_claim(jsonb), public.record_claim_progress(uuid, jsonb),
  public.decide_container_claim(uuid, jsonb), public.list_container_claims(uuid, jsonb), public.creg_metrics(uuid, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_line_charge_tiers(uuid, jsonb), public.save_line_charge_tier(uuid, jsonb, text),
  public.set_line_charge_tier_active(uuid, boolean, text), public.link_invoice_line_container(uuid, jsonb),
  public.set_charge_link_active(uuid, boolean, text), public.invoice_charge_check(uuid), public.check_line_charge_invoice(uuid),
  public.container_costs(uuid), public.open_container_claim(jsonb), public.record_claim_progress(uuid, jsonb),
  public.decide_container_claim(uuid, jsonb), public.list_container_claims(uuid, jsonb), public.creg_metrics(uuid, jsonb)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261227000100', 'creg_finance')
ON CONFLICT (version) DO NOTHING;
