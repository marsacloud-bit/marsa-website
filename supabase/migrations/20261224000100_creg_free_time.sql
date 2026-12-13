-- =====================================================================
-- 20261224000100_creg_free_time — owner ج8 phase 2 (new-tx-flow-redesign-2026-12-01.md §ج8 item 2 + «قواعد»): the free days
-- of each shipping line in the settings, the last free day of each container from the ACTUAL discharge time, the agent's
-- confirmation next to it, the extension terms next to the original deadline, and a server reader for «سجل الحاويات».
--   1. settings (status_labels; the codes are checked by triggers against these rows, never by CHECK lists):
--        free_time_start_event (discharge, gate_out) · free_time_kind (combined, detention, demurrage) ·
--        agent_confirm_kind (written, verbal, portal) · discharge_source (agent_notice, port_system, eir, other) ·
--        extension_type (free, paid) · report_kind containers_register.
--   2. public.free_time_rules — one rule per shipping agent (a party of kind shipping_agent) [+ port, + container type, + kind]:
--        free_days 0..365, counts_discharge_day, start_event, source_text + seen_on (REQUIRED: where the number came from and
--        when it was seen), valid_from / valid_to, is_active (hidden, never deleted). Seeded EMPTY: no number from the owner's
--        study is in this file. Staff of the org read it (no money in it); the org owner writes it through
--        save_free_time_rule / set_free_time_rule_active with a reason. Two active rules for the same agent / port / type /
--        kind over overlapping dates are refused (MRS_INVALID rule_overlap).
--   3. public.container_free_time — one row per container (staff of the branch read, never a portal client; written only by
--        the RPCs; audited): the actual discharge time (+ source, document), the rule used and its frozen snapshot, the
--        computed last free day, the agent's date (+ kind of confirmation, document, note), the PLAN date = the earlier of
--        the two while the agent's date is not confirmed in writing (lfd_conflict: shown yellow), the agent's date once it is
--        confirmed in writing (the computed date stays shown next to it), and
--        original_lfd = the first plan date, frozen by a trigger (only correct_container_lfd_original, admin + reason,
--        changes it). return_deadline of the container is NEVER written here (the staff press «اعتماد كموعد الإرجاع», which
--        calls the existing set_container_return).
--   4. extension terms: public.return_extension_terms (type free / paid + note per decided extension request; staff read)
--        and public.return_extension_charges (amount, currency, VAT rate, document; FINANCE readers only). The period is
--        the request's own current_deadline → decided_until. Ops sees type + period next to the original deadline; only
--        finance sees the amount.
--   5. organizations.settings.container_register_rules = {not_updated_hours: null | 1..2160 (null = use the empty_return
--        aging rule, as phase 1), escalation_hours: [72, 48, 24] (the owner's numbers, editable; used from phase 4),
--        alerts_from: null (the day the register's phase-4 alerts start; null = off, the owner turns them on)}:
--        app.creg_rules_defaults / app.creg_rules_check / app.creg_rules, public.get_creg_rules (staff),
--        public.set_creg_rules(p_org, p_rules, p_reason) (the org owner, reason) — the set_empty_return_rules pattern.
--   6. pure helpers: app.creg_day (Asia/Riyadh calendar day), app.creg_compute_lfd (start day + free days, − 1 when the
--        discharge day counts), app.creg_agent_of (the container's B/L agent, else the transaction's primary B/L agent),
--        app.creg_pick_rule (the most specific active rule valid on the start day; none → NULL = «لا قاعدة»).
--   7. RPCs: list_free_time_rules, save_free_time_rule, set_free_time_rule_active (rules); set_container_discharge,
--        recompute_container_lfd (only on a staff press: a rule change never silently moves old containers),
--        set_container_agent_lfd, correct_container_lfd_original, set_extension_terms, set_extension_charge,
--        tx_free_time (the transaction screen); containers_register (the register reader: branch scope, totals per tile,
--        filters status / tile / q / branch_id / limit / offset; LCL, Ro-Ro, air / land, drafts and cancelled excluded).
--   8. export: report 'containers_register' (keys status, tile, q, branch_id) — app.rpt_export_keys and the report_exports
--        CHECK re-created from 20261219000100 with lines marked «CR».
--   9. conversion: app.convert_delete_tables re-created from 20261222000100 with lines marked «CR» (+ the 4 tables: the rules
--        point to agent parties, which are deleted at a conversion, so they go with them); privileges.
-- SENDING / STAGES / DAFTRA: nothing here sends a message, moves a transaction stage or writes to Daftra / billing.
-- Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS + ADD, ON CONFLICT); re-running on itself leaves an
-- identical catalog; changes no existing row (new tables start empty).
-- Re-pasting 20261219000100 (export keys / report CHECK) or 20261222000100 (convert_delete_tables) after this file narrows
-- them again: re-paste this file straight after.
-- Down-path: re-create app.rpt_export_keys + the report_exports CHECK (20261219000100) and app.convert_delete_tables
--   (20261222000100) verbatim; DELETE FROM public.report_exports WHERE report = 'containers_register' first; DROP FUNCTION the
--   public RPCs of §7 and get_creg_rules / set_creg_rules, the app.creg_* helpers and trigger functions; DROP TABLE
--   public.return_extension_charges, public.return_extension_terms, public.container_free_time, public.free_time_rules;
--   UPDATE public.organizations SET settings = settings - 'container_register_rules' - 'container_register_rules_reason';
--   DELETE FROM public.status_labels WHERE domain IN ('free_time_start_event','free_time_kind','agent_confirm_kind',
--   'discharge_source','extension_type') OR (domain = 'report_kind' AND code = 'containers_register');
--   DELETE FROM public.schema_versions WHERE version = '20261224000100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261223000100') THEN
    RAISE EXCEPTION 'CREG FREE TIME preflight: apply remove_test_wording (20261223000100) first';
  END IF;
  IF to_regclass('public.return_extension_requests') IS NULL OR to_regclass('public.container_storage') IS NULL
     OR to_regprocedure('public.set_container_return(uuid,jsonb)') IS NULL OR to_regprocedure('app.empty_return_rules(uuid)') IS NULL
     OR to_regprocedure('app.status_aging_rules(uuid)') IS NULL OR to_regprocedure('app.g3_lock_tx(uuid,text[])') IS NULL THEN
    RAISE EXCEPTION 'CREG FREE TIME preflight: return_extension / storage_gate / legacy_reports objects missing';
  END IF;
END $pre$;

SELECT set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 1. settings (value lists: rows, not CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('free_time_start_event', 'discharge', 1, 'من وقت التفريغ', 'From discharge', false),
  ('free_time_start_event', 'gate_out', 2, 'من خروج الحاوية من الميناء', 'From gate-out', false),
  ('free_time_kind', 'combined', 1, 'أيام مجانية مجمّعة (أرضيات + استخدام)', 'Combined free time', false),
  ('free_time_kind', 'detention', 2, 'أيام استخدام الحاوية (خارج الميناء)', 'Detention (outside the port)', false),
  ('free_time_kind', 'demurrage', 3, 'أيام بقاء الحاوية في الميناء', 'Demurrage (in the port)', false),
  ('agent_confirm_kind', 'written', 1, 'تأكيد مكتوب', 'Written confirmation', false),
  ('agent_confirm_kind', 'verbal', 2, 'تأكيد شفهي', 'Verbal confirmation', false),
  ('agent_confirm_kind', 'portal', 3, 'من موقع الوكيل', 'From the agent''s portal', false),
  ('discharge_source', 'agent_notice', 1, 'إشعار الوكيل', 'Agent notice', false),
  ('discharge_source', 'port_system', 2, 'نظام الميناء', 'Port system', false),
  ('discharge_source', 'eir', 3, 'إيصال المعدات (EIR)', 'Equipment interchange receipt (EIR)', false),
  ('discharge_source', 'other', 4, 'مصدر آخر', 'Other source', false),
  ('extension_type', 'free', 1, 'تمديد مجاني', 'Free extension', false),
  ('extension_type', 'paid', 2, 'تمديد مدفوع', 'Paid extension', false),
  ('report_kind', 'containers_register', 14, 'سجل الحاويات', 'Containers register', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. the free-day rules of each shipping line (org settings, no money)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.free_time_rules (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  agent_party_id        uuid NOT NULL,
  line_label            text CHECK (char_length(line_label) <= 80),
  port_code             text REFERENCES public.customs_ports(code),
  container_type        text CHECK (container_type ~ '^[A-Za-z0-9]{2,10}$'),
  kind                  text NOT NULL,
  free_days             int NOT NULL CHECK (free_days BETWEEN 0 AND 365),
  counts_discharge_day  boolean NOT NULL,
  start_event           text NOT NULL,
  source_text           text NOT NULL CHECK (char_length(source_text) BETWEEN 3 AND 300),
  seen_on               date NOT NULL,
  valid_from            date,
  valid_to              date,
  is_active             boolean NOT NULL DEFAULT true,
  notes                 text CHECK (char_length(notes) <= 500),
  change_reason         text NOT NULL CHECK (char_length(change_reason) BETWEEN 1 AND 500),
  created_by            uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT free_time_rules_agent_fk FOREIGN KEY (agent_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT free_time_rules_valid_chk CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS free_time_rules_agent_idx ON public.free_time_rules (org_id, agent_party_id) WHERE is_active;
COMMENT ON TABLE public.free_time_rules IS 'owner ج8 phase 2 (20261224000100): free days per shipping agent (+ port, container type, kind) with the source and the date it was seen. Seeded empty; staff read; written only by save_free_time_rule / set_free_time_rule_active (org owner + reason); hidden (is_active), never deleted.';

-- definer: the code lists (status_labels) and the party kind are checked whoever writes; not callable directly
CREATE OR REPLACE FUNCTION app.tg_free_time_rules_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_code('free_time_kind', NEW.kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  IF NOT app.is_code('free_time_start_event', NEW.start_event) THEN PERFORM app.fail('MRS_INVALID', 'start_event'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.parties pa WHERE pa.id = NEW.agent_party_id AND pa.org_id = NEW.org_id
                    AND 'shipping_agent' = ANY (pa.kinds)) THEN
    PERFORM app.fail('MRS_INVALID', 'agent_party_id');
  END IF;
  NEW.line_label := nullif(btrim(coalesce(NEW.line_label, '')), '');
  NEW.source_text := btrim(NEW.source_text);
  NEW.notes := nullif(btrim(coalesce(NEW.notes, '')), '');
  NEW.container_type := nullif(btrim(coalesce(NEW.container_type, '')), '');
  -- one active rule per agent / port / type / kind on any day (serialised per org + agent so two saves cannot both pass)
  IF NEW.is_active THEN PERFORM pg_advisory_xact_lock(hashtext('creg_ftr:' || NEW.org_id || ':' || NEW.agent_party_id)); END IF;
  IF NEW.is_active AND EXISTS (
       SELECT 1 FROM public.free_time_rules r
        WHERE r.org_id = NEW.org_id AND r.id <> NEW.id AND r.is_active AND r.agent_party_id = NEW.agent_party_id
          AND r.port_code IS NOT DISTINCT FROM NEW.port_code AND r.container_type IS NOT DISTINCT FROM NEW.container_type
          AND r.kind = NEW.kind
          AND daterange(r.valid_from, r.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]')) THEN
    PERFORM app.fail('MRS_INVALID', 'rule_overlap');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ftr_before ON public.free_time_rules;
CREATE TRIGGER trg_ftr_before BEFORE INSERT OR UPDATE ON public.free_time_rules
  FOR EACH ROW EXECUTE FUNCTION app.tg_free_time_rules_before();

-- ---------------------------------------------------------------------
-- 3. the last free day of a container (staff only: clients read public.containers through RLS)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_free_time (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                     uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id             uuid NOT NULL,
  container_id               uuid NOT NULL,
  discharged_at              timestamptz,
  discharge_source           text,
  discharge_document_id      uuid,
  rule_id                    uuid,
  rule_snapshot              jsonb,
  computed_lfd               date,
  computed_at                timestamptz,
  computed_by                uuid,
  agent_lfd                  date,
  agent_confirm_kind         text,
  agent_confirm_document_id  uuid,
  agent_note                 text CHECK (char_length(agent_note) <= 500),
  agent_confirmed_by         uuid,
  agent_confirmed_at         timestamptz,
  plan_lfd                   date,
  lfd_conflict               boolean NOT NULL DEFAULT false,
  original_lfd               date,
  original_set_at            timestamptz,
  last_reason                text CHECK (char_length(last_reason) <= 500),
  created_by                 uuid,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_free_time_container_uniq UNIQUE (container_id),
  CONSTRAINT container_free_time_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_free_time_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_free_time_rule_fk FOREIGN KEY (rule_id, org_id) REFERENCES public.free_time_rules(id, org_id),
  CONSTRAINT container_free_time_ddoc_fk FOREIGN KEY (discharge_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT container_free_time_adoc_fk FOREIGN KEY (agent_confirm_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT container_free_time_agent_chk CHECK ((agent_lfd IS NULL) = (agent_confirm_kind IS NULL)
                                                  AND (agent_lfd IS NULL OR (agent_confirmed_by IS NOT NULL AND agent_confirmed_at IS NOT NULL))),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_free_time_tx_idx ON public.container_free_time (transaction_id);
COMMENT ON TABLE public.container_free_time IS 'owner ج8 phase 2 (20261224000100): the last free day of a container — actual discharge, rule snapshot, computed date, agent date, plan date (the earlier one), conflict flag, frozen original. Staff of the branch read (no money); written only by the RPCs; never writes containers.return_deadline.';
COMMENT ON COLUMN public.container_free_time.plan_lfd IS 'The date the office plans on (trigger): the agent''s date once confirmed in writing, else the earlier of computed_lfd and agent_lfd.';
COMMENT ON COLUMN public.container_free_time.lfd_conflict IS 'true = an agent date that differs from the computed date and is not confirmed in writing (shown yellow, planned on the earlier date, until a written confirmation).';
COMMENT ON COLUMN public.container_free_time.original_lfd IS 'The first plan date; frozen by trigger (changed only by correct_container_lfd_original, admin + reason).';

CREATE OR REPLACE FUNCTION app.tg_container_free_time_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.discharge_source IS NOT NULL AND NOT app.is_code('discharge_source', NEW.discharge_source) THEN
    PERFORM app.fail('MRS_INVALID', 'discharge_source');
  END IF;
  IF NEW.agent_confirm_kind IS NOT NULL AND NOT app.is_code('agent_confirm_kind', NEW.agent_confirm_kind) THEN
    PERFORM app.fail('MRS_INVALID', 'confirm_kind');
  END IF;
  NEW.agent_note := nullif(btrim(coalesce(NEW.agent_note, '')), '');
  -- the plan date: while the agent's date is not confirmed in writing, the earlier of the two (least() ignores NULL) and
  -- yellow (lfd_conflict); once the agent confirms in writing, the agent's written date (the computed one stays shown)
  NEW.plan_lfd := CASE WHEN NEW.agent_lfd IS NOT NULL AND NEW.agent_confirm_kind = 'written' THEN NEW.agent_lfd
                       ELSE least(NEW.computed_lfd, NEW.agent_lfd) END;
  -- a conflict = the agent's date differs from the computed one and is not confirmed in writing (same date → no yellow)
  NEW.lfd_conflict := NEW.agent_lfd IS NOT NULL AND NEW.agent_confirm_kind IS DISTINCT FROM 'written'
                      AND NEW.agent_lfd IS DISTINCT FROM NEW.computed_lfd;
  -- the original deadline: the first plan date, never overwritten (except by correct_container_lfd_original)
  IF TG_OP = 'UPDATE' AND OLD.original_lfd IS NOT NULL THEN
    IF NEW.original_lfd IS DISTINCT FROM OLD.original_lfd AND coalesce(current_setting('marsa.creg_lfd_correct', true), '') <> 'on' THEN
      PERFORM app.fail('MRS_IMMUTABLE', 'original_lfd');
    END IF;
    IF NEW.original_lfd IS DISTINCT FROM OLD.original_lfd THEN NEW.original_set_at := now(); END IF;
  ELSIF NEW.original_lfd IS NULL AND NEW.plan_lfd IS NOT NULL THEN
    NEW.original_lfd := NEW.plan_lfd;
    NEW.original_set_at := now();
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cft_before ON public.container_free_time;
CREATE TRIGGER trg_cft_before BEFORE INSERT OR UPDATE ON public.container_free_time
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_free_time_before();

-- ---------------------------------------------------------------------
-- 4. extension terms (type + period: staff) and charges (money: finance only)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.return_extension_terms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id  uuid NOT NULL,
  request_id      uuid NOT NULL,
  extension_type  text NOT NULL,
  note            text CHECK (char_length(note) <= 500),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT return_extension_terms_request_uniq UNIQUE (request_id),
  CONSTRAINT return_extension_terms_request_fk FOREIGN KEY (request_id, org_id) REFERENCES public.return_extension_requests(id, org_id) ON DELETE CASCADE,
  CONSTRAINT return_extension_terms_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.return_extension_terms IS 'owner ج8 phase 2 (20261224000100): the type (free / paid) of a decided empty-return extension; the period is the request''s current_deadline → decided_until. Staff of the branch read; written by set_extension_terms.';

CREATE TABLE IF NOT EXISTS public.return_extension_charges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id  uuid NOT NULL,
  request_id      uuid NOT NULL,
  amount          numeric(12,2) NOT NULL CHECK (amount >= 0 AND amount <= 10000000),
  currency        text NOT NULL DEFAULT 'SAR' CHECK (currency ~ '^[A-Z]{3}$'),
  vat_rate        numeric(5,2) CHECK (vat_rate BETWEEN 0 AND 100),
  document_id     uuid,
  note            text CHECK (char_length(note) <= 500),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT return_extension_charges_request_uniq UNIQUE (request_id),
  CONSTRAINT return_extension_charges_request_fk FOREIGN KEY (request_id, org_id) REFERENCES public.return_extension_requests(id, org_id) ON DELETE CASCADE,
  CONSTRAINT return_extension_charges_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT return_extension_charges_doc_fk FOREIGN KEY (document_id, org_id) REFERENCES public.documents(id, org_id),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.return_extension_charges IS 'owner ج8 phase 2 (20261224000100): the amount of a paid empty-return extension. FINANCE readers of the branch only; written by set_extension_charge (finance writers). Never pushed to Daftra.';

CREATE OR REPLACE FUNCTION app.tg_return_extension_terms_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_code('extension_type', NEW.extension_type) THEN PERFORM app.fail('MRS_INVALID', 'extension_type'); END IF;
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ret_before ON public.return_extension_terms;
CREATE TRIGGER trg_ret_before BEFORE INSERT OR UPDATE ON public.return_extension_terms
  FOR EACH ROW EXECUTE FUNCTION app.tg_return_extension_terms_before();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['free_time_rules','container_free_time','return_extension_terms','return_extension_charges'] LOOP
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
DROP TRIGGER IF EXISTS trg_guard ON public.free_time_rules;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.free_time_rules
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.container_free_time;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_free_time
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.return_extension_terms;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.return_extension_terms
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'request_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.return_extension_charges;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.return_extension_charges
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'request_id', 'created_by', 'created_at');

SELECT app.drop_policies(t) FROM unnest(ARRAY['free_time_rules','container_free_time','return_extension_terms','return_extension_charges']) t;
-- the rules: every staff member of the org reads them (no money); written only by the RPCs
CREATE POLICY free_time_rules_select ON public.free_time_rules FOR SELECT TO authenticated USING (app.is_staff(org_id));
-- the last free day: every staff member of the branch (ops included, not finance only); never a portal client
CREATE POLICY container_free_time_select ON public.container_free_time FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
CREATE POLICY return_extension_terms_select ON public.return_extension_terms FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
-- the money: finance readers of the branch only
CREATE POLICY return_extension_charges_select ON public.return_extension_charges FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.fin_read_roles()));

-- ---------------------------------------------------------------------
-- 5. the register settings: organizations.settings.container_register_rules
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.creg_rules_defaults() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT '{"not_updated_hours": null, "escalation_hours": [72, 48, 24], "alerts_from": null}'::jsonb
$$;
-- an override object {not_updated_hours?: null | 1..2160, escalation_hours?: [1..5 whole hours 1..720, strictly decreasing],
--   alerts_from?: null | 'YYYY-MM-DD'}
-- → the same object, or MRS_INVALID 'creg_rule'
CREATE OR REPLACE FUNCTION app.creg_rules_check(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE k text; v jsonb; n numeric; prev numeric; e jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p) LOOP
    IF NOT (app.creg_rules_defaults() ? k) THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
    IF k = 'alerts_from' THEN
      -- the cut-over day of the register's alerts (phase 4): null = the alerts are off; a day = only containers that left
      -- the port on or after it (so applying the migration never floods the alerts with old containers)
      CONTINUE WHEN jsonb_typeof(v) = 'null';
      IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
      BEGIN
        PERFORM (v #>> '{}')::date;
      EXCEPTION WHEN others THEN
        PERFORM app.fail('MRS_INVALID', 'creg_rule');
      END;
    ELSIF k = 'not_updated_hours' THEN
      CONTINUE WHEN jsonb_typeof(v) = 'null';
      IF jsonb_typeof(v) <> 'number' THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
      n := (v #>> '{}')::numeric;
      IF n <> trunc(n) OR n < 1 OR n > 2160 THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
    ELSE
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) NOT BETWEEN 1 AND 5 THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
      prev := NULL;
      FOR e IN SELECT x FROM jsonb_array_elements(v) x LOOP
        IF jsonb_typeof(e) <> 'number' THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
        n := (e #>> '{}')::numeric;
        IF n <> trunc(n) OR n < 1 OR n > 720 OR (prev IS NOT NULL AND n >= prev) THEN PERFORM app.fail('MRS_INVALID', 'creg_rule'); END IF;
        prev := n;
      END LOOP;
    END IF;
  END LOOP;
  RETURN p;
END $$;
-- the rules in force: the defaults overlaid with the valid stored values (an invalid stored value is ignored, never fails)
CREATE OR REPLACE FUNCTION app.creg_rules(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; r jsonb := app.creg_rules_defaults(); k text;
BEGIN
  SELECT o.settings -> 'container_register_rules' INTO v FROM public.organizations o WHERE o.id = p_org;
  IF v IS NULL OR jsonb_typeof(v) <> 'object' THEN RETURN r; END IF;
  FOR k IN SELECT jsonb_object_keys(v) LOOP
    BEGIN
      PERFORM app.creg_rules_check(jsonb_build_object(k, v -> k));
      r := r || jsonb_build_object(k, v -> k);
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END LOOP;
  RETURN r;
END $$;

-- get_creg_rules(p_org) — staff: {rules (in force), defaults, overrides (stored), can_edit}
CREATE OR REPLACE FUNCTION public.get_creg_rules(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_set jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  SELECT o.settings INTO v_set FROM public.organizations o WHERE o.id = p_org;
  RETURN jsonb_build_object('rules', app.creg_rules(p_org), 'defaults', app.creg_rules_defaults(),
    'overrides', CASE WHEN jsonb_typeof(v_set -> 'container_register_rules') = 'object' THEN v_set -> 'container_register_rules' ELSE '{}'::jsonb END,
    'can_edit', app.has_role(p_org, ARRAY['admin']) AND app.rpt_scope(p_org, ARRAY['admin']) IS NULL);
END $$;

-- set_creg_rules(p_org, p_rules, p_reason) — the org owner (org-wide admin): replaces the stored overrides ({} = defaults);
-- reason required (≤ 500). → get_creg_rules
CREATE OR REPLACE FUNCTION public.set_creg_rules(p_org uuid, p_rules jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, ARRAY['admin']) OR app.rpt_scope(p_org, ARRAY['admin']) IS NOT NULL THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
  END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  PERFORM app.creg_rules_check(coalesce(p_rules, '{}'::jsonb));
  UPDATE public.organizations o
     SET settings = jsonb_set(coalesce(o.settings, '{}'::jsonb), '{container_register_rules}', coalesce(p_rules, '{}'::jsonb))
                    || jsonb_build_object('container_register_rules_reason', left(v_reason, 500))
   WHERE o.id = p_org;
  RETURN public.get_creg_rules(p_org);
END $$;

-- ---------------------------------------------------------------------
-- 6. pure helpers
-- ---------------------------------------------------------------------
-- the Saudi calendar day of an instant (the alert queries use the same zone)
CREATE OR REPLACE FUNCTION app.creg_day(p_at timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (p_at AT TIME ZONE 'Asia/Riyadh')::date
$$;
-- the last free day: the start day + the free days, minus one when the start (discharge) day itself is a free day
-- (0 free days with the start day counted = the day before: no free day at all)
CREATE OR REPLACE FUNCTION app.creg_compute_lfd(p_start_day date, p_free_days int, p_counts_start_day boolean) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_start_day IS NULL OR p_free_days IS NULL OR p_counts_start_day IS NULL THEN NULL
              WHEN p_counts_start_day THEN p_start_day + p_free_days - 1
              ELSE p_start_day + p_free_days END
$$;
-- the shipping agent of a container: its own B/L's agent, else the agent of the transaction's primary B/L
CREATE OR REPLACE FUNCTION app.creg_agent_of(p_container uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT b.shipping_agent_id FROM public.containers c JOIN public.bills_of_lading b ON b.id = c.bl_id WHERE c.id = p_container),
    (SELECT b.shipping_agent_id FROM public.containers c JOIN public.transaction_bls tb ON tb.transaction_id = c.transaction_id AND tb.is_primary
       JOIN public.bills_of_lading b ON b.id = tb.bl_id WHERE c.id = p_container))
$$;
-- the start instant of a rule's count for a container (discharge = the actual discharge entered by staff; gate_out = the
-- container's gate-out, else its delivery); a start event added later without a mapping → NULL (no date, never a guess)
CREATE OR REPLACE FUNCTION app.creg_start_at(p_event text, p_discharged_at timestamptz, p_container uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE p_event
           WHEN 'discharge' THEN p_discharged_at
           WHEN 'gate_out' THEN (SELECT coalesce(c.gate_out_at, c.delivered_at) FROM public.containers c WHERE c.id = p_container)
         END
$$;
-- the rule for a container: the active rule of its agent valid on the start day (today when the start is unknown); the most
-- specific wins (a port over all ports, a container type over all types, combined → detention → demurrage, the latest valid_from,
-- the latest seen_on). None → NULL (shown «لا قاعدة»).
CREATE OR REPLACE FUNCTION app.creg_pick_rule(p_container uuid, p_discharged_at timestamptz) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id
    FROM public.containers c
    JOIN public.transactions t ON t.id = c.transaction_id
    JOIN public.free_time_rules r ON r.org_id = c.org_id AND r.is_active AND r.agent_party_id = app.creg_agent_of(c.id)
   WHERE c.id = p_container
     AND (r.port_code IS NULL OR r.port_code = t.port_code)
     AND (r.container_type IS NULL OR r.container_type = c.container_type)
     AND daterange(r.valid_from, r.valid_to, '[]') @> coalesce(app.creg_day(app.creg_start_at(r.start_event, p_discharged_at, c.id)), app.creg_day(now()))
   ORDER BY (r.port_code IS NOT NULL) DESC, (r.container_type IS NOT NULL) DESC,
            CASE r.kind WHEN 'combined' THEN 0 WHEN 'detention' THEN 1 WHEN 'demurrage' THEN 2 ELSE 3 END,
            r.valid_from DESC NULLS LAST, r.seen_on DESC, r.created_at DESC, r.id
   LIMIT 1
$$;
-- the frozen copy of a rule kept with a container's date (a later edit of the rule does not change it)
CREATE OR REPLACE FUNCTION app.creg_rule_json(p_rule uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.id, 'agent_party_id', r.agent_party_id,
           'agent_name_ar', pa.name_ar, 'agent_name_en', pa.name_en, 'line_label', r.line_label, 'port_code', r.port_code,
           'container_type', r.container_type, 'kind', r.kind, 'free_days', r.free_days, 'counts_discharge_day', r.counts_discharge_day,
           'start_event', r.start_event, 'source_text', r.source_text, 'seen_on', r.seen_on, 'valid_from', r.valid_from,
           'valid_to', r.valid_to, 'updated_at', r.updated_at)
    FROM public.free_time_rules r LEFT JOIN public.parties pa ON pa.id = r.agent_party_id
   WHERE r.id = p_rule
$$;
-- compute a container's date now: {rule_id, rule_snapshot, computed_lfd}
CREATE OR REPLACE FUNCTION app.creg_compute(p_container uuid, p_discharged_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_rule uuid := app.creg_pick_rule(p_container, p_discharged_at); r public.free_time_rules; v_start timestamptz;
BEGIN
  IF v_rule IS NULL THEN RETURN jsonb_build_object('rule_id', NULL, 'rule_snapshot', NULL, 'computed_lfd', NULL); END IF;
  SELECT * INTO r FROM public.free_time_rules x WHERE x.id = v_rule;
  v_start := app.creg_start_at(r.start_event, p_discharged_at, p_container);
  RETURN jsonb_build_object('rule_id', r.id,
    'rule_snapshot', app.creg_rule_json(r.id) || jsonb_build_object('start_at', v_start, 'start_day', app.creg_day(v_start)),
    'computed_lfd', app.creg_compute_lfd(app.creg_day(v_start), r.free_days, r.counts_discharge_day));
END $$;

-- one container's free-time answer (no row → the keys with nulls)
CREATE OR REPLACE FUNCTION app.creg_ft_json(f public.container_free_time) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'discharged_at', f.discharged_at, 'discharge_source', f.discharge_source, 'discharge_document_id', f.discharge_document_id,
    'computed_lfd', f.computed_lfd, 'computed_at', f.computed_at, 'rule', f.rule_snapshot,
    'agent_lfd', f.agent_lfd, 'agent_confirm_kind', f.agent_confirm_kind, 'agent_confirm_document_id', f.agent_confirm_document_id,
    'agent_note', f.agent_note, 'agent_confirmed_at', f.agent_confirmed_at,
    'agent_confirmed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = f.agent_confirmed_by),
    'plan_lfd', f.plan_lfd, 'lfd_conflict', coalesce(f.lfd_conflict, false), 'confirmed', f.agent_confirm_kind = 'written',
    'original_lfd', f.original_lfd, 'last_reason', f.last_reason, 'updated_at', f.updated_at)
$$;

-- the decided extensions of a container (type + period; never an amount): [{request_id, status, from, to, type, note, decided_at}]
CREATE OR REPLACE FUNCTION app.creg_extensions(p_container uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'status', r.status, 'from', r.current_deadline, 'to', r.decided_until,
                   'type', te.extension_type, 'note', te.note, 'decided_at', r.decided_at) ORDER BY r.decided_at, r.id), '[]'::jsonb)
    FROM public.return_extension_requests r
    LEFT JOIN public.return_extension_terms te ON te.request_id = r.id
   WHERE p_container = ANY (r.container_ids) AND r.status IN ('approved','partially_approved')
$$;

-- a container the caller may write (transport writers of its branch; transaction not cancelled) → the container row
CREATE OR REPLACE FUNCTION app.creg_lock_container(p_container uuid, p_roles text[]) RETURNS public.containers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers;
BEGIN
  SELECT * INTO v_c FROM public.containers c WHERE c.id = p_container;
  IF v_c.id IS NULL OR NOT app.has_tx_role(v_c.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'container'); END IF;
  PERFORM app.g3_lock_tx(v_c.transaction_id, p_roles);
  PERFORM 1 FROM public.container_free_time f WHERE f.container_id = v_c.id FOR UPDATE;
  RETURN v_c;
END $$;

-- ---------------------------------------------------------------------
-- 7. RPCs — the rules
-- ---------------------------------------------------------------------
-- list_free_time_rules(p_org, p_filters {agent_party_id?, include_inactive?}) — staff: {items, agents, can_edit}
CREATE OR REPLACE FUNCTION public.list_free_time_rules(p_org uuid, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filters, '{}'::jsonb); v_agent uuid; v_all boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['agent_party_id','include_inactive']);
  v_agent := app.puuid(f, 'agent_party_id');
  v_all := app.pbool(f, 'include_inactive');
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(app.creg_rule_json(r.id) || jsonb_build_object('is_active', r.is_active, 'notes', r.notes,
                                 'change_reason', r.change_reason, 'created_at', r.created_at)
                               ORDER BY r.is_active DESC, pa.name_ar, r.port_code NULLS FIRST, r.container_type NULLS FIRST, r.kind, r.valid_from NULLS FIRST)
                         FROM public.free_time_rules r JOIN public.parties pa ON pa.id = r.agent_party_id
                        WHERE r.org_id = p_org AND (v_all OR r.is_active) AND (v_agent IS NULL OR r.agent_party_id = v_agent)), '[]'::jsonb),
    'agents', coalesce((SELECT jsonb_agg(jsonb_build_object('id', pa.id, 'name_ar', pa.name_ar, 'name_en', pa.name_en) ORDER BY pa.name_ar)
                          FROM public.parties pa WHERE pa.org_id = p_org AND pa.is_active AND 'shipping_agent' = ANY (pa.kinds)), '[]'::jsonb),
    'can_edit', app.has_role(p_org, ARRAY['admin']) AND app.rpt_scope(p_org, ARRAY['admin']) IS NULL);
END $$;

-- save_free_time_rule(p_org, p_rule {id?, agent_party_id, line_label?, port_code?, container_type?, kind, free_days,
--   counts_discharge_day, start_event, source_text, seen_on, valid_from?, valid_to?, notes?}, p_reason) — the org owner.
--   A new rule without id; an edit replaces every field (containers already computed keep their snapshot). → the rule
CREATE OR REPLACE FUNCTION public.save_free_time_rule(p_org uuid, p_rule jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := p_rule; v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_id uuid; v_old public.free_time_rules;
  v_days numeric; v_port text; v_seen date;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, ARRAY['admin']) OR app.rpt_scope(p_org, ARRAY['admin']) IS NOT NULL THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
  END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['id','agent_party_id','line_label','port_code','container_type','kind','free_days',
                                 'counts_discharge_day','start_event','source_text','seen_on','valid_from','valid_to','notes']);
  v_id := app.puuid(p, 'id');
  IF v_id IS NOT NULL THEN
    SELECT * INTO v_old FROM public.free_time_rules r WHERE r.id = v_id AND r.org_id = p_org FOR UPDATE;
    IF v_old.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'rule'); END IF;
  END IF;
  IF app.puuid(p, 'agent_party_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'agent_party_id'); END IF;
  IF jsonb_typeof(p -> 'free_days') IS DISTINCT FROM 'number' THEN PERFORM app.fail('MRS_REQUIRED', 'free_days'); END IF;
  v_days := (p ->> 'free_days')::numeric;
  IF v_days <> trunc(v_days) OR v_days < 0 OR v_days > 365 THEN PERFORM app.fail('MRS_INVALID', 'free_days'); END IF;
  IF jsonb_typeof(p -> 'counts_discharge_day') IS DISTINCT FROM 'boolean' THEN PERFORM app.fail('MRS_REQUIRED', 'counts_discharge_day'); END IF;
  v_seen := app.pdate(p, 'seen_on');
  IF v_seen IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'seen_on'); END IF;
  IF v_seen > app.creg_day(now()) THEN PERFORM app.fail('MRS_INVALID', 'seen_on'); END IF;
  IF char_length(coalesce(app.ptext(p, 'source_text', 300, true), '')) < 3 THEN PERFORM app.fail('MRS_REQUIRED', 'source_text'); END IF;
  v_port := upper(app.ptext(p, 'port_code', 10));
  IF v_port IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customs_ports cp WHERE cp.code = v_port) THEN PERFORM app.fail('MRS_INVALID', 'port_code'); END IF;
  IF app.ptext(p, 'container_type', 10) IS NOT NULL AND app.ptext(p, 'container_type', 10) !~ '^[A-Za-z0-9]{2,10}$' THEN
    PERFORM app.fail('MRS_INVALID', 'container_type');
  END IF;
  IF app.ptext(p, 'kind', 40, true) IS NULL OR app.ptext(p, 'start_event', 40, true) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'kind'); END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.free_time_rules (org_id, agent_party_id, line_label, port_code, container_type, kind, free_days, counts_discharge_day,
                                       start_event, source_text, seen_on, valid_from, valid_to, notes, change_reason)
    VALUES (p_org, app.puuid(p, 'agent_party_id'), app.ptext(p, 'line_label', 80), v_port, app.ptext(p, 'container_type', 10),
            app.ptext(p, 'kind', 40), v_days::int, (p ->> 'counts_discharge_day')::boolean, app.ptext(p, 'start_event', 40),
            app.ptext(p, 'source_text', 300), v_seen, app.pdate(p, 'valid_from'), app.pdate(p, 'valid_to'), app.ptext(p, 'notes', 500), v_reason)
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.free_time_rules r
       SET agent_party_id = app.puuid(p, 'agent_party_id'), line_label = app.ptext(p, 'line_label', 80), port_code = v_port,
           container_type = app.ptext(p, 'container_type', 10), kind = app.ptext(p, 'kind', 40), free_days = v_days::int,
           counts_discharge_day = (p ->> 'counts_discharge_day')::boolean, start_event = app.ptext(p, 'start_event', 40),
           source_text = app.ptext(p, 'source_text', 300), seen_on = v_seen, valid_from = app.pdate(p, 'valid_from'),
           valid_to = app.pdate(p, 'valid_to'), notes = app.ptext(p, 'notes', 500), change_reason = v_reason
     WHERE r.id = v_id;
  END IF;
  RETURN app.creg_rule_json(v_id) || jsonb_build_object('is_active', (SELECT r.is_active FROM public.free_time_rules r WHERE r.id = v_id));
END $$;

-- set_free_time_rule_active(p_id, p_active, p_reason) — the org owner: hide (or show again) a rule; never deleted
CREATE OR REPLACE FUNCTION public.set_free_time_rule_active(p_id uuid, p_active boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.free_time_rules; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v FROM public.free_time_rules r WHERE r.id = p_id FOR UPDATE;
  IF v.id IS NULL OR NOT app.is_staff(v.org_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'rule'); END IF;
  IF NOT app.has_role(v.org_id, ARRAY['admin']) OR app.rpt_scope(v.org_id, ARRAY['admin']) IS NOT NULL THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
  END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_active IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'active'); END IF;
  UPDATE public.free_time_rules r SET is_active = p_active, change_reason = v_reason WHERE r.id = v.id;
  RETURN app.creg_rule_json(v.id) || jsonb_build_object('is_active', p_active);
END $$;

-- ---------------------------------------------------------------------
-- 7b. RPCs — a container's date (transport writers of the branch)
-- ---------------------------------------------------------------------
-- set_container_discharge(p_container, p {discharged_at, discharge_source?, document_id?}) — the actual discharge time (null
--   clears it); picks the rule, freezes its snapshot and computes the date (a staff press). → the free-time answer
CREATE OR REPLACE FUNCTION public.set_container_discharge(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_at timestamptz; v_src text; v_doc uuid; v_x jsonb; v_f public.container_free_time;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['discharged_at','discharge_source','document_id']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_at := app.pts(p, 'discharged_at');
  IF v_at IS NOT NULL AND v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'discharged_at'); END IF;
  v_src := app.ptext(p, 'discharge_source', 40);
  v_doc := app.puuid(p, 'document_id');
  PERFORM app.g3_check_document(v_c.transaction_id, v_doc, 'document_id');
  v_x := app.creg_compute(v_c.id, v_at);
  INSERT INTO public.container_free_time AS f (org_id, transaction_id, container_id, discharged_at, discharge_source, discharge_document_id,
                                               rule_id, rule_snapshot, computed_lfd, computed_at, computed_by)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, v_at, CASE WHEN v_at IS NULL THEN NULL ELSE v_src END, CASE WHEN v_at IS NULL THEN NULL ELSE v_doc END,
          (v_x ->> 'rule_id')::uuid, nullif(v_x -> 'rule_snapshot', 'null'::jsonb), (v_x ->> 'computed_lfd')::date, now(), auth.uid())
  ON CONFLICT (container_id) DO UPDATE
     SET discharged_at = EXCLUDED.discharged_at, discharge_source = EXCLUDED.discharge_source,
         discharge_document_id = EXCLUDED.discharge_document_id, rule_id = EXCLUDED.rule_id, rule_snapshot = EXCLUDED.rule_snapshot,
         computed_lfd = EXCLUDED.computed_lfd, computed_at = EXCLUDED.computed_at, computed_by = EXCLUDED.computed_by
  RETURNING * INTO v_f;
  RETURN app.creg_ft_json(v_f);
END $$;

-- recompute_container_lfd(p_container, p_reason) — after a rule change, only when staff press «إعادة الحساب» (reason kept)
CREATE OR REPLACE FUNCTION public.recompute_container_lfd(p_container uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_f public.container_free_time; v_x jsonb; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  SELECT * INTO v_f FROM public.container_free_time f WHERE f.container_id = v_c.id;
  v_x := app.creg_compute(v_c.id, v_f.discharged_at);
  INSERT INTO public.container_free_time AS f (org_id, transaction_id, container_id, rule_id, rule_snapshot, computed_lfd, computed_at, computed_by, last_reason)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, (v_x ->> 'rule_id')::uuid, nullif(v_x -> 'rule_snapshot', 'null'::jsonb),
          (v_x ->> 'computed_lfd')::date, now(), auth.uid(), v_reason)
  ON CONFLICT (container_id) DO UPDATE
     SET rule_id = EXCLUDED.rule_id, rule_snapshot = EXCLUDED.rule_snapshot, computed_lfd = EXCLUDED.computed_lfd,
         computed_at = EXCLUDED.computed_at, computed_by = EXCLUDED.computed_by, last_reason = EXCLUDED.last_reason
  RETURNING * INTO v_f;
  RETURN app.creg_ft_json(v_f);
END $$;

-- set_container_agent_lfd(p_container, p {agent_lfd, confirm_kind, document_id?, note?}) — the agent's date (null clears it)
CREATE OR REPLACE FUNCTION public.set_container_agent_lfd(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_f public.container_free_time; v_d date; v_kind text; v_doc uuid; v_note text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['agent_lfd','confirm_kind','document_id','note']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_d := app.pdate(p, 'agent_lfd');
  v_kind := app.ptext(p, 'confirm_kind', 40);
  v_doc := app.puuid(p, 'document_id');
  v_note := app.ptext(p, 'note', 500);
  IF v_d IS NOT NULL AND v_kind IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'confirm_kind'); END IF;
  IF v_d IS NULL THEN v_kind := NULL; v_doc := NULL; v_note := NULL; END IF;
  PERFORM app.g3_check_document(v_c.transaction_id, v_doc, 'document_id');
  INSERT INTO public.container_free_time AS f (org_id, transaction_id, container_id, agent_lfd, agent_confirm_kind, agent_confirm_document_id,
                                               agent_note, agent_confirmed_by, agent_confirmed_at)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, v_d, v_kind, v_doc, v_note,
          CASE WHEN v_d IS NULL THEN NULL ELSE auth.uid() END, CASE WHEN v_d IS NULL THEN NULL ELSE now() END)
  ON CONFLICT (container_id) DO UPDATE
     SET agent_lfd = EXCLUDED.agent_lfd, agent_confirm_kind = EXCLUDED.agent_confirm_kind,
         agent_confirm_document_id = EXCLUDED.agent_confirm_document_id, agent_note = EXCLUDED.agent_note,
         agent_confirmed_by = EXCLUDED.agent_confirmed_by, agent_confirmed_at = EXCLUDED.agent_confirmed_at
  RETURNING * INTO v_f;
  RETURN app.creg_ft_json(v_f);
END $$;

-- correct_container_lfd_original(p_container, p_date, p_reason) — an admin of the branch corrects the frozen original date
CREATE OR REPLACE FUNCTION public.correct_container_lfd_original(p_container uuid, p_date date, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_f public.container_free_time; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_prev text := coalesce(current_setting('marsa.creg_lfd_correct', true), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_date IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'original_lfd'); END IF;
  v_c := app.creg_lock_container(p_container, ARRAY['admin']);
  SELECT * INTO v_f FROM public.container_free_time f WHERE f.container_id = v_c.id;
  IF v_f.id IS NULL OR v_f.original_lfd IS NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'no_original'); END IF;
  PERFORM set_config('marsa.creg_lfd_correct', 'on', true);
  UPDATE public.container_free_time f SET original_lfd = p_date, last_reason = v_reason WHERE f.id = v_f.id RETURNING * INTO v_f;
  PERFORM set_config('marsa.creg_lfd_correct', v_prev, true);
  RETURN app.creg_ft_json(v_f);
END $$;

-- set_extension_terms(p_request, p {extension_type, note?}) — transport writers; decided (approved / partially) requests only
CREATE OR REPLACE FUNCTION public.set_extension_terms(p_request uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_r public.return_extension_requests; v_t public.return_extension_terms;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['extension_type','note']);
  SELECT * INTO v_r FROM public.return_extension_requests r WHERE r.id = p_request;
  IF v_r.id IS NULL OR NOT app.has_tx_role(v_r.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'request'); END IF;
  PERFORM app.g3_lock_tx(v_r.transaction_id, app.transport_writer_roles());
  IF v_r.status NOT IN ('approved','partially_approved') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_r.status); END IF;
  INSERT INTO public.return_extension_terms AS te (org_id, transaction_id, request_id, extension_type, note)
  VALUES (v_r.org_id, v_r.transaction_id, v_r.id, app.ptext(p, 'extension_type', 40, true), app.ptext(p, 'note', 500))
  ON CONFLICT (request_id) DO UPDATE SET extension_type = EXCLUDED.extension_type, note = EXCLUDED.note
  RETURNING * INTO v_t;
  RETURN jsonb_build_object('request_id', v_r.id, 'type', v_t.extension_type, 'note', v_t.note, 'from', v_r.current_deadline, 'to', v_r.decided_until);
END $$;

-- set_extension_charge(p_request, p {amount, currency?, vat_rate?, document_id?, note?}) — finance writers of the branch;
-- decided requests only; never pushed to Daftra
CREATE OR REPLACE FUNCTION public.set_extension_charge(p_request uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_r public.return_extension_requests; v_x public.return_extension_charges; v_amt numeric; v_vat numeric; v_cur text; v_doc uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['amount','currency','vat_rate','document_id','note']);
  SELECT * INTO v_r FROM public.return_extension_requests r WHERE r.id = p_request;
  IF v_r.id IS NULL OR NOT app.has_tx_role(v_r.transaction_id, app.fin_read_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'request'); END IF;
  PERFORM app.g3_lock_tx(v_r.transaction_id, app.fin_write_roles());
  IF v_r.status NOT IN ('approved','partially_approved') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_r.status); END IF;
  IF jsonb_typeof(p -> 'amount') NOT IN ('number','string') THEN PERFORM app.fail('MRS_REQUIRED', 'amount'); END IF;
  v_amt := app.pnum(p, 'amount', 10000000);
  IF v_amt IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'amount'); END IF;
  v_vat := app.pnum(p, 'vat_rate', 100);
  v_cur := upper(coalesce(app.ptext(p, 'currency', 3), 'SAR'));
  IF v_cur !~ '^[A-Z]{3}$' THEN PERFORM app.fail('MRS_INVALID', 'currency'); END IF;
  v_doc := app.puuid(p, 'document_id');
  PERFORM app.g3_check_document(v_r.transaction_id, v_doc, 'document_id');
  INSERT INTO public.return_extension_charges AS x (org_id, transaction_id, request_id, amount, currency, vat_rate, document_id, note)
  VALUES (v_r.org_id, v_r.transaction_id, v_r.id, round(v_amt, 2), v_cur, v_vat, v_doc, app.ptext(p, 'note', 500))
  ON CONFLICT (request_id) DO UPDATE SET amount = EXCLUDED.amount, currency = EXCLUDED.currency, vat_rate = EXCLUDED.vat_rate,
    document_id = EXCLUDED.document_id, note = EXCLUDED.note
  RETURNING * INTO v_x;
  RETURN jsonb_build_object('request_id', v_r.id, 'amount', v_x.amount, 'currency', v_x.currency, 'vat_rate', v_x.vat_rate,
                            'document_id', v_x.document_id, 'note', v_x.note);
END $$;

-- tx_free_time(p_tx) — staff of the transaction: {containers [{id, container_no, container_type, return_deadline, return_status,
--   agent {id, name_ar, name_en} | null, free_time, rule_now {id, …} | null, rule_changed, extensions [{…, charge?}]}],
--   can_write, can_correct, fin}
CREATE OR REPLACE FUNCTION public.tx_free_time(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions; v_fin boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = p_tx;
  IF v_t.id IS NULL OR NOT app.has_tx_role(v_t.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  v_fin := app.has_tx_role(v_t.id, app.fin_read_roles());
  RETURN jsonb_build_object(
    'containers', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'container_no', c.container_no, 'container_type', c.container_type,
               'return_deadline', c.return_deadline, 'return_status', c.return_status, 'gate_out_at', coalesce(c.gate_out_at, c.delivered_at),
               'agent', (SELECT jsonb_build_object('id', pa.id, 'name_ar', pa.name_ar, 'name_en', pa.name_en)
                           FROM public.parties pa WHERE pa.id = app.creg_agent_of(c.id)),
               'free_time', app.creg_ft_json(f),
               'rule_now', app.creg_rule_json(app.creg_pick_rule(c.id, f.discharged_at)),
               'rule_changed', f.id IS NOT NULL AND (f.rule_id IS DISTINCT FROM app.creg_pick_rule(c.id, f.discharged_at)
                                 OR (f.rule_id IS NOT NULL AND (SELECT r.updated_at FROM public.free_time_rules r WHERE r.id = f.rule_id) > f.computed_at)),
               'extensions', (SELECT coalesce(jsonb_agg(e || CASE WHEN v_fin THEN jsonb_build_object('charge',
                                         (SELECT jsonb_build_object('amount', x.amount, 'currency', x.currency, 'vat_rate', x.vat_rate)
                                            FROM public.return_extension_charges x WHERE x.request_id = (e ->> 'request_id')::uuid)) ELSE '{}'::jsonb END), '[]'::jsonb)
                                FROM jsonb_array_elements(app.creg_extensions(c.id)) e))
             ORDER BY c.container_no)
        FROM public.containers c LEFT JOIN public.container_free_time f ON f.container_id = c.id
       WHERE c.transaction_id = v_t.id), '[]'::jsonb),
    'can_write', v_t.cancelled_at IS NULL AND app.has_branch_role(v_t.org_id, v_t.branch_id, app.transport_writer_roles()),
    'can_correct', v_t.cancelled_at IS NULL AND app.has_branch_role(v_t.org_id, v_t.branch_id, ARRAY['admin']),
    'fin', v_fin,
    'fin_write', v_t.cancelled_at IS NULL AND app.has_branch_role(v_t.org_id, v_t.branch_id, app.fin_write_roles()));
END $$;

-- ---------------------------------------------------------------------
-- 7c. the register reader (server side: branch scope, totals per tile, search, pages)
-- ---------------------------------------------------------------------
-- containers_register(p_org, p_filters {status open | closed | all (default open), tile?, q?, branch_id?, limit? ≤ 2000,
--   offset?}) — staff (branch scope through app.rpt_scope). Line containers only: sea transactions, not drafts, not
--   cancelled, not Ro-Ro, not LCL. → {items [row], total (after filters), totals {open, overdue, no_deadline, due_soon,
--   proof, rx, stale, lfd_conflict, no_lfd} (open rows of the scope + branch filter), truncated, today, lead_days, stale_hours,
--   stale_source ('setting' | 'aging' | null)}. Never an amount.
CREATE OR REPLACE FUNCTION public.containers_register(p_org uuid, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filters, '{}'::jsonb); v_scope uuid[]; v_branch uuid; v_status text; v_tile text; v_q text; v_qs text;
  v_lim int; v_off int; v_today date := app.creg_day(now()); v_lead int; v_hours int; v_src text; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['status','tile','q','branch_id','limit','offset']);
  v_scope := app.rpt_scope(p_org, app.staff_roles());
  v_branch := app.puuid(f, 'branch_id');
  IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = v_branch AND b.org_id = p_org) THEN
    PERFORM app.fail('MRS_INVALID', 'branch_id');
  END IF;
  v_status := coalesce(app.ptext(f, 'status', 10), 'open');
  IF v_status NOT IN ('open','closed','all') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_tile := app.ptext(f, 'tile', 20);
  IF v_tile IS NOT NULL AND v_tile NOT IN ('overdue','no_deadline','due_soon','proof','rx','stale','lfd_conflict','no_lfd') THEN
    PERFORM app.fail('MRS_INVALID', 'tile');
  END IF;
  v_q := app.ptext(f, 'q', 80);
  v_qs := CASE WHEN v_q IS NULL THEN NULL ELSE '%' || replace(app.norm_name(v_q), ' ', '') || '%' END;
  v_lim := coalesce(app.pnum(f, 'limit', 2000)::int, 2000);
  v_off := coalesce(app.pnum(f, 'offset', 1000000)::int, 0);
  IF v_lim < 1 THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  v_lead := (app.empty_return_rules(p_org) ->> 'lead_days')::int;
  v_hours := (app.creg_rules(p_org) ->> 'not_updated_hours')::int;
  v_src := CASE WHEN v_hours IS NOT NULL THEN 'setting' END;
  IF v_hours IS NULL THEN
    v_hours := (app.status_aging_rules(p_org) -> 'empty_return' ->> 'warning_hours')::int;
    v_src := CASE WHEN v_hours IS NOT NULL THEN 'aging' END;
  END IF;
  WITH base AS (
    SELECT c.*, t.ref AS t_ref, t.branch_id AS t_branch, t.client_id AS t_client, t.mode AS t_mode, t.operation AS t_operation,
           t.cargo_unit_type AS t_cargo, t.bl_number AS t_bl, t.house_bl_number AS t_house, t.operational_status AS t_status,
           t.status_changed_at AS t_changed, t.port_code AS t_port, cl.name_ar AS cl_ar, cl.name_en AS cl_en,
           y.name_ar AS y_ar, y.name_en AS y_en, ft AS ft_row, ft.id AS ft_id, ft.plan_lfd AS ft_plan, ft.lfd_conflict AS ft_conflict,
           ft.updated_at AS ft_updated,
           c.return_status IN ('pending','evidence_submitted','disputed') AS is_open,
           (c.gate_out_at IS NOT NULL OR c.delivered_at IS NOT NULL OR c.operational_state IN ('gated_out','delivered')) AS is_out,
           (SELECT jsonb_build_object('id', r.id, 'status', r.status, 'created_at', r.created_at, 'sent_at', r.sent_at)
              FROM public.return_extension_requests r
             WHERE c.id = ANY (r.container_ids) AND r.status IN ('draft','sent')
             ORDER BY (r.status = 'sent') DESC, r.created_at DESC LIMIT 1) AS rx,
           EXISTS (SELECT 1 FROM public.empty_return_proofs pr WHERE pr.container_id = c.id AND pr.status IN ('pending_review','unreadable')) AS has_proof
      FROM public.containers c
      JOIN public.transactions t ON t.id = c.transaction_id
      LEFT JOIN public.clients cl ON cl.id = t.client_id
      LEFT JOIN public.parties y ON y.id = c.return_yard_party_id
      LEFT JOIN public.container_free_time ft ON ft.container_id = c.id
     WHERE c.org_id = p_org AND t.org_id = p_org AND t.mode = 'sea' AND NOT coalesce(t.is_draft, false) AND t.cancelled_at IS NULL
       AND coalesce(t.cargo_unit_type, 'container') <> 'roro' AND c.container_type IS DISTINCT FROM 'LCL'
       AND (v_scope IS NULL OR t.branch_id = ANY (v_scope))
       AND (v_branch IS NULL OR t.branch_id = v_branch)
  ), flagged AS (
    SELECT b.*,
           (b.is_open AND b.return_deadline IS NOT NULL AND b.return_deadline < v_today) AS f_overdue,
           (b.return_status = 'pending' AND b.is_out AND b.return_deadline IS NULL AND b.returned_at IS NULL) AS f_no_deadline,
           (b.is_open AND b.return_deadline IS NOT NULL AND v_lead IS NOT NULL AND b.return_deadline >= v_today
              AND b.return_deadline <= v_today + v_lead) AS f_due_soon,
           (b.is_open AND (b.return_status = 'evidence_submitted' OR b.has_proof)) AS f_proof,
           (b.is_open AND b.rx IS NOT NULL) AS f_rx,
           (b.is_open AND v_hours IS NOT NULL
              AND (CASE WHEN v_src = 'setting' THEN (b.is_out OR b.t_status = 'empty_return') ELSE b.t_status = 'empty_return' END)
              AND now() - greatest(b.t_changed, b.updated_at, b.ft_updated) >= make_interval(hours => v_hours)) AS f_stale,
           (b.is_open AND coalesce(b.ft_conflict, false)) AS f_lfd_conflict,
           (b.is_open AND b.ft_plan IS NULL) AS f_no_lfd
      FROM base b
  ), shown AS (
    SELECT x.* FROM flagged x
     WHERE (v_status = 'all' OR (v_status = 'open' AND x.is_open) OR (v_status = 'closed' AND x.return_status IN ('returned_verified','waived')))
       AND (v_tile IS NULL OR (CASE v_tile WHEN 'overdue' THEN x.f_overdue WHEN 'no_deadline' THEN x.f_no_deadline
                                 WHEN 'due_soon' THEN x.f_due_soon WHEN 'proof' THEN x.f_proof WHEN 'rx' THEN x.f_rx
                                 WHEN 'stale' THEN x.f_stale WHEN 'lfd_conflict' THEN x.f_lfd_conflict WHEN 'no_lfd' THEN x.f_no_lfd END))
       AND (v_qs IS NULL OR replace(app.norm_name(concat_ws(' ', x.container_no, x.t_ref, x.t_bl, x.t_house, x.cl_ar, x.cl_en,
                                                             x.return_location, x.y_ar, x.y_en)), ' ', '') LIKE v_qs)
  ), page AS (
    SELECT s.* FROM shown s
     ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN s.f_overdue THEN 0 WHEN s.f_no_deadline THEN 1 WHEN s.f_stale THEN 2 ELSE 9 END,
              CASE WHEN v_status = 'closed' THEN s.returned_at END DESC NULLS LAST,
              s.return_deadline NULLS FIRST, s.container_no, s.id
     LIMIT v_lim OFFSET v_off
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', p.id, 'transaction_id', p.transaction_id, 'container_no', p.container_no, 'container_type', p.container_type,
        'size_type', p.size_type, 'bl_id', p.bl_id, 'operational_state', p.operational_state, 'gate_out_at', p.gate_out_at,
        'delivered_at', p.delivered_at, 'return_deadline', p.return_deadline, 'return_location', p.return_location,
        'return_yard_party_id', p.return_yard_party_id, 'return_status', p.return_status, 'returned_at', p.returned_at,
        'evidence_received_at', p.evidence_received_at, 'updated_at', p.updated_at, 'created_at', p.created_at,
        'transactions', jsonb_build_object('id', p.transaction_id, 'ref', p.t_ref, 'branch_id', p.t_branch, 'client_id', p.t_client,
            'mode', p.t_mode, 'operation', p.t_operation, 'cargo_unit_type', p.t_cargo, 'bl_number', p.t_bl, 'house_bl_number', p.t_house,
            'is_draft', false, 'cancelled_at', NULL, 'operational_status', p.t_status, 'status_changed_at', p.t_changed, 'port_code', p.t_port,
            'clients', CASE WHEN p.t_client IS NULL THEN NULL ELSE jsonb_build_object('name_ar', p.cl_ar, 'name_en', p.cl_en) END),
        'parties', CASE WHEN p.return_yard_party_id IS NULL THEN NULL ELSE jsonb_build_object('name_ar', p.y_ar, 'name_en', p.y_en) END,
        'empty_return_proofs', coalesce((SELECT jsonb_agg(jsonb_build_object('id', pr.id, 'status', pr.status, 'created_at', pr.created_at) ORDER BY pr.created_at)
                                           FROM public.empty_return_proofs pr WHERE pr.container_id = p.id), '[]'::jsonb),
        -- the container's own B/L, else the transaction's primary B/L (own = false)
        'bl', (SELECT jsonb_build_object('id', b.id, 'number', b.bl_number, 'own', p.bl_id IS NOT NULL, 'agent', CASE WHEN pa.id IS NULL THEN NULL
                        ELSE jsonb_build_object('id', pa.id, 'name_ar', pa.name_ar, 'name_en', pa.name_en) END)
                 FROM public.bills_of_lading b LEFT JOIN public.parties pa ON pa.id = b.shipping_agent_id
                WHERE b.id = coalesce(p.bl_id, (SELECT tb.bl_id FROM public.transaction_bls tb
                                                  WHERE tb.transaction_id = p.transaction_id AND tb.is_primary LIMIT 1))),
        'free_time', CASE WHEN p.ft_id IS NULL THEN NULL ELSE app.creg_ft_json(p.ft_row) END,
        'extensions', app.creg_extensions(p.id),
        'rx', p.rx,
        'flags', jsonb_build_object('overdue', p.f_overdue, 'no_deadline', p.f_no_deadline, 'due_soon', p.f_due_soon, 'proof', p.f_proof,
                                    'rx', p.f_rx, 'stale', p.f_stale, 'lfd_conflict', p.f_lfd_conflict, 'no_lfd', p.f_no_lfd))
        ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN p.f_overdue THEN 0 WHEN p.f_no_deadline THEN 1 WHEN p.f_stale THEN 2 ELSE 9 END,
                 CASE WHEN v_status = 'closed' THEN p.returned_at END DESC NULLS LAST,
                 p.return_deadline NULLS FIRST, p.container_no, p.id) FROM page p), '[]'::jsonb),
    'total', (SELECT count(*)::int FROM shown),
    'totals', (SELECT jsonb_build_object('open', count(*) FILTER (WHERE x.is_open)::int,
                 'overdue', count(*) FILTER (WHERE x.f_overdue)::int, 'no_deadline', count(*) FILTER (WHERE x.is_open AND x.f_no_deadline)::int,
                 'due_soon', count(*) FILTER (WHERE x.f_due_soon)::int, 'proof', count(*) FILTER (WHERE x.f_proof)::int,
                 'rx', count(*) FILTER (WHERE x.f_rx)::int, 'stale', count(*) FILTER (WHERE x.f_stale)::int,
                 'lfd_conflict', count(*) FILTER (WHERE x.f_lfd_conflict)::int, 'no_lfd', count(*) FILTER (WHERE x.f_no_lfd)::int)
                 FROM flagged x),
    'truncated', (SELECT count(*) FROM shown) > v_off + (SELECT count(*) FROM page),
    'today', v_today, 'lead_days', v_lead, 'stale_hours', v_hours, 'stale_source', v_src)
  INTO v_res;
  RETURN v_res;
END $$;

-- ---------------------------------------------------------------------
-- 8. export: report 'containers_register'
-- ---------------------------------------------------------------------
ALTER TABLE public.report_exports DROP CONSTRAINT IF EXISTS report_exports_report_check;
ALTER TABLE public.report_exports ADD CONSTRAINT report_exports_report_check
  CHECK (report IN ('search','transactions','containers','trips','margins','costs','fasah_sheet',
                    'movements','payments','tx_followup','fasah_recon','tx_fees','transport_sheet',
                    'containers_register'));                                                                         -- CR

-- from 20261219000100_tx_transport.sql (latest), lines changed are marked «CR»
CREATE OR REPLACE FUNCTION app.rpt_export_keys(p_report text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT array(SELECT k FROM unnest(CASE p_report
      WHEN 'search' THEN app.rpt_search_keys()
      WHEN 'transactions' THEN app.rpt_search_keys()
      WHEN 'containers' THEN app.rpt_container_keys()
      WHEN 'trips' THEN app.rpt_trip_keys()
      WHEN 'margins' THEN ARRAY['branch_id','client_id','from','to','operational_status','level','currency']
      WHEN 'costs' THEN ARRAY['group_by','from','to','branch_id','client_id','supplier_id','service_code','level','currency','include_overhead']
      WHEN 'fasah_sheet' THEN ARRAY['transaction_id']
      WHEN 'movements' THEN app.rpt_mv_keys()
      WHEN 'payments' THEN app.rpt_pay_keys()
      WHEN 'tx_followup' THEN app.rpt_search_keys()
      WHEN 'fasah_recon' THEN ARRAY['months','port_codes','files','statuses','system_only']
      WHEN 'tx_fees' THEN app.fee_export_keys()
      WHEN 'transport_sheet' THEN app.tts_export_keys()                                                               -- TTS
      WHEN 'containers_register' THEN ARRAY['status','tile','q','branch_id']                                          -- CR
      ELSE ARRAY[]::text[] END) k WHERE k NOT IN ('limit','offset'))
$$;

-- ---------------------------------------------------------------------
-- 9. conversion: the four tables are deleted with the transactions / parties
-- ---------------------------------------------------------------------
-- from 20261222000100_tx_email_intake.sql (latest), lines changed are marked «CR»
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
-- 10. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--     restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tg_free_time_rules_before(), app.tg_container_free_time_before(), app.tg_return_extension_terms_before(),
  app.creg_rules_defaults(), app.creg_rules_check(jsonb), app.creg_rules(uuid), app.creg_day(timestamptz),
  app.creg_compute_lfd(date, int, boolean), app.creg_agent_of(uuid), app.creg_start_at(text, timestamptz, uuid),
  app.creg_pick_rule(uuid, timestamptz), app.creg_rule_json(uuid), app.creg_compute(uuid, timestamptz),
  app.creg_ft_json(public.container_free_time), app.creg_extensions(uuid), app.creg_lock_container(uuid, text[])
FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.rpt_export_keys(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_creg_rules(uuid), public.set_creg_rules(uuid, jsonb, text),
  public.list_free_time_rules(uuid, jsonb), public.save_free_time_rule(uuid, jsonb, text), public.set_free_time_rule_active(uuid, boolean, text),
  public.set_container_discharge(uuid, jsonb), public.recompute_container_lfd(uuid, text), public.set_container_agent_lfd(uuid, jsonb),
  public.correct_container_lfd_original(uuid, date, text), public.set_extension_terms(uuid, jsonb), public.set_extension_charge(uuid, jsonb),
  public.tx_free_time(uuid), public.containers_register(uuid, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_creg_rules(uuid), public.set_creg_rules(uuid, jsonb, text),
  public.list_free_time_rules(uuid, jsonb), public.save_free_time_rule(uuid, jsonb, text), public.set_free_time_rule_active(uuid, boolean, text),
  public.set_container_discharge(uuid, jsonb), public.recompute_container_lfd(uuid, text), public.set_container_agent_lfd(uuid, jsonb),
  public.correct_container_lfd_original(uuid, date, text), public.set_extension_terms(uuid, jsonb), public.set_extension_charge(uuid, jsonb),
  public.tx_free_time(uuid), public.containers_register(uuid, jsonb)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261224000100', 'creg_free_time')
ON CONFLICT (version) DO NOTHING;
