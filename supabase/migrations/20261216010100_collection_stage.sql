-- =====================================================================
-- 20261216010100_collection_stage — the owner's new transaction flow, phase 2 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §ج3-ب, approved by the owner on 2026-12-08): the seventh stage «متابعة التحصيل» and the stages from settings
--   1. a new internal stage 'collection' («متابعة التحصيل» / «Collection follow-up») between 'billed' and 'closed'
--      (status_labels: collection = sort 10, closed moves to 11). A transaction enters it BY HAND (finance roles, as 'billed')
--      after its invoice is sent to the client, and is closed BY HAND when collected (owner, 20 Nov 2026: «مغلقة» manual).
--   2. the stages come from the settings table: the fixed CHECK lists on transactions.operational_status and
--      document_requirements.required_for_stage are replaced by triggers that accept any status_labels code of the
--      domain operational_status (CLAUDE.md: stages are settings, not CHECK constraints). The codes themselves are unchanged.
--   3. owner steps: the default set ends with o_collection «متابعة التحصيل» = [collection, closed] instead of o_closed
--      «منتهية» = [closed]; o_empty is named «إرجاع الفارغ». Every saved set is moved the same way (the step that holds
--      'closed' also holds 'collection'); a closed transaction shows inside «متابعة التحصيل».
--   4. the functions that order or list stages know 'collection' (lines changed are marked «CS»; everything else is
--      byte-identical to the latest definition named above each one):
--        public.set_transaction_status — who may move into 'collection' (finance roles); passing over 'collection'
--          (billed → closed) is not a skip; moving back from 'collection' follows the normal rule
--        app.advance_tx_status        — never moves into 'collection' automatically (like under_billing / closed)
--        public.tx_lifecycle          — 'collection' is a manual next stage
--        public.public_track          — stage_total counts the stages instead of a fixed 10
--        public.cancel_transaction    — a transaction in 'collection' is billed: not cancelled here
--        public.allocate_invoice_line — an allocation on a 'collection' transaction is late, like billed / closed
--        app.att_reasons, app.li_quiet_tx — 'collection' counts as billed; app.li_tx_status — an imported «متابعة التحصيل»
--          row is imported as 'billed' (invoiced, as 'closed' rows already are)
--   Re-runnable (the triggers and steps are checked before they change). CREATE OR REPLACE keeps every function's
--   privileges (cancel_transaction's are restated at the end). Note: re-running 20261031000100_core_tenancy.sql resets 'closed' to sort 10;
--   re-paste this file straight after it.
--   Down-path: re-paste the functions from the files named above; UPDATE public.status_labels SET sort = 10 WHERE domain =
--   'operational_status' AND code = 'closed'; move transactions out of 'collection' first, then DELETE its status_labels
--   row; restore the CHECK constraints from 20261031000200 / 20261103000200; set the o_collection steps back to o_closed
--   [closed]; DELETE FROM public.schema_versions WHERE version = '20261216010100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261216009700')
     OR to_regclass('public.tx_stage_steps') IS NULL THEN
    RAISE EXCEPTION 'COLLECTION STAGE preflight: apply review26_followups (20261216009700) first';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216010100', 'collection_stage')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. the stage 'collection' between 'billed' and 'closed'
-- ---------------------------------------------------------------------
UPDATE public.status_labels SET sort = 11 WHERE domain = 'operational_status' AND code = 'closed' AND sort <> 11;
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible)
VALUES ('operational_status', 'collection', 10, 'متابعة التحصيل', 'Collection follow-up', true)
ON CONFLICT (domain, code) DO UPDATE
  SET sort = EXCLUDED.sort, label_ar = EXCLUDED.label_ar, label_en = EXCLUDED.label_en, client_visible = EXCLUDED.client_visible;

-- ---------------------------------------------------------------------
-- 2. the stages from settings: the fixed CHECK lists become triggers on status_labels
-- ---------------------------------------------------------------------
DO $chk$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.conrelid::regclass AS tbl, c.conname FROM pg_constraint c
            WHERE c.contype = 'c'
              AND ((c.conrelid = 'public.transactions'::regclass AND pg_get_constraintdef(c.oid) LIKE '%operational_status = ANY%')
                OR (c.conrelid = 'public.document_requirements'::regclass AND pg_get_constraintdef(c.oid) LIKE '%required_for_stage = ANY%')) LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $chk$;

-- definer rights: app.is_code is not granted to the API roles (the check must not depend on who writes)
CREATE OR REPLACE FUNCTION app.tg_operational_status_known() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'transactions' THEN
    IF NEW.operational_status IS NULL OR NOT app.is_code('operational_status', NEW.operational_status) THEN
      PERFORM app.fail('MRS_INVALID', 'operational_status');
    END IF;
  ELSIF NEW.required_for_stage IS NULL OR NEW.required_for_stage = 'new'
        OR NOT app.is_code('operational_status', NEW.required_for_stage) THEN
    PERFORM app.fail('MRS_INVALID', 'required_for_stage');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.tg_operational_status_known() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_status_known ON public.transactions;
CREATE TRIGGER trg_status_known BEFORE INSERT OR UPDATE OF operational_status ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION app.tg_operational_status_known();
DROP TRIGGER IF EXISTS trg_status_known ON public.document_requirements;
CREATE TRIGGER trg_status_known BEFORE INSERT OR UPDATE OF required_for_stage ON public.document_requirements
  FOR EACH ROW EXECUTE FUNCTION app.tg_operational_status_known();

-- ---------------------------------------------------------------------
-- 3. owner steps: o_collection «متابعة التحصيل» = [collection, closed]; «إرجاع الفارغ»
-- ---------------------------------------------------------------------

-- from 20261204000100_tx_stage_sets.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION app.default_stage_steps()
RETURNS TABLE (code text, label_ar text, label_en text, sort_order int, internal_codes text[])
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT v.code, v.label_ar, v.label_en, v.sort_order, v.internal_codes FROM (VALUES
    ('o_new',           'جديدة',                  'New',                     1, ARRAY['new','in_progress']),
    ('o_active',        'نشطة',                   'Active',                  2, ARRAY['customs_declaration']),
    ('o_opdone',        'منتهية تشغيليًا',         'Operationally complete',  3, ARRAY['appointment','transport']),
    ('o_empty',         'إرجاع الفارغ',           'Empty return',            4, ARRAY['empty_return']),            -- CS
    ('o_under_billing', 'تحت الفوترة',            'Under billing',           5, ARRAY['operationally_complete','under_billing']),
    ('o_billed',        'تمت الفوترة',            'Billed',                  6, ARRAY['billed']),
    ('o_collection',    'متابعة التحصيل',          'Collection follow-up',    7, ARRAY['collection','closed'])      -- CS
  ) AS v(code, label_ar, label_en, sort_order, internal_codes)
$$;


-- a step may now hold one more code than before (11 internal stages): the size limit follows (was 1..10)
DO $card$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.tx_stage_steps'::regclass AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%cardinality(internal_codes)%'
              AND pg_get_constraintdef(c.oid) NOT LIKE '%<= 50%' LOOP
    EXECUTE format('ALTER TABLE public.tx_stage_steps DROP CONSTRAINT %I', r.conname);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = 'public.tx_stage_steps'::regclass AND c.conname = 'tx_stage_steps_codes_card_chk') THEN
    ALTER TABLE public.tx_stage_steps ADD CONSTRAINT tx_stage_steps_codes_card_chk CHECK (cardinality(internal_codes) >= 1 AND cardinality(internal_codes) <= 50);
  END IF;
END $card$;

-- every saved set: the default last step becomes o_collection; any other step holding 'closed' also holds 'collection'
UPDATE public.tx_stage_steps
   SET code = 'o_collection', label_ar = 'متابعة التحصيل', label_en = 'Collection follow-up', internal_codes = ARRAY['collection','closed']
 WHERE code = 'o_closed' AND internal_codes = ARRAY['closed']
   AND NOT EXISTS (SELECT 1 FROM public.tx_stage_steps o WHERE o.set_id = tx_stage_steps.set_id AND o.code = 'o_collection');
UPDATE public.tx_stage_steps s
   SET internal_codes = ARRAY['collection'] || s.internal_codes
 WHERE 'closed' = ANY (s.internal_codes) AND NOT 'collection' = ANY (s.internal_codes)
   AND NOT EXISTS (SELECT 1 FROM public.tx_stage_steps o WHERE o.set_id = s.set_id AND 'collection' = ANY (o.internal_codes));
UPDATE public.tx_stage_steps
   SET label_ar = 'إرجاع الفارغ', label_en = 'Empty return'
 WHERE code = 'o_empty' AND label_ar = 'إرجاع الحاوية الفارغة';

-- ---------------------------------------------------------------------
-- 4. the functions that order or list stages
-- ---------------------------------------------------------------------

-- from 20261103000200_g3_operations.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION public.set_transaction_status(
  p_transaction_id uuid, p_status text, p_note text DEFAULT NULL, p_idem_key uuid DEFAULT NULL,
  p_docs_override boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_from int; v_to int;
  v_roles text[];
  v_backward boolean;
  v_skip int;
  v_open int;
  v_ev bigint;
  v_replay jsonb;
  v_missing text[];
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_transaction_id FOR UPDATE;
  IF v_tx.id IS NULL OR NOT app.has_tx_role(v_tx.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND'); END IF;
  v_replay := app.idem_begin('set_transaction_status', p_idem_key,
    jsonb_build_object('transaction_id', p_transaction_id, 'status', p_status, 'note', p_note)
    || CASE WHEN coalesce(p_docs_override, false) THEN jsonb_build_object('docs_override', true) ELSE '{}'::jsonb END, v_tx.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_to := app.code_sort('operational_status', p_status);
  v_from := app.code_sort('operational_status', v_tx.operational_status);
  IF v_to IS NULL THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  IF v_to = v_from THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'same_status'); END IF;
  IF char_length(v_note) > 2000 THEN PERFORM app.fail('MRS_TOO_LONG', 'note'); END IF;
  v_backward := v_to < v_from;

  v_roles := CASE p_status
    WHEN 'new'                    THEN ARRAY['clearance_staff','operations_manager','branch_manager','supervisor','admin']
    WHEN 'in_progress'            THEN ARRAY['clearance_staff','operations_manager','branch_manager','supervisor','admin']
    WHEN 'customs_declaration'    THEN ARRAY['clearance_staff','operations_manager','branch_manager','supervisor','admin']
    WHEN 'appointment'            THEN app.transport_writer_roles()
    WHEN 'transport'              THEN app.transport_writer_roles()
    WHEN 'empty_return'           THEN app.transport_writer_roles()
    WHEN 'operationally_complete' THEN app.ops_writer_roles()
    WHEN 'under_billing'          THEN app.finance_roles()
    WHEN 'billed'                 THEN app.finance_roles()
    WHEN 'collection'             THEN app.finance_roles()                                   -- CS
    WHEN 'closed'                 THEN ARRAY['accounts_manager','supervisor','admin']
  END;
  IF v_backward THEN
    -- corrections never erase history: they add an event and need a reason + senior role
    IF v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED'); END IF;
    v_roles := CASE WHEN v_tx.operational_status = 'closed' THEN ARRAY['admin']
                    ELSE ARRAY['operations_manager','branch_manager','supervisor','admin'] END;
  END IF;
  -- operational completion needs per-container empty-return proof (or a documented waiver).
  -- Declared containers that were never registered count as "not returned" (no trivial pass with 0 rows).
  IF NOT v_backward AND v_to >= app.code_sort('operational_status', 'operationally_complete') THEN
    SELECT count(*) INTO v_open FROM public.containers c
     WHERE c.transaction_id = v_tx.id AND c.return_status NOT IN ('returned_verified','waived');
    v_open := greatest(v_open, coalesce(v_tx.container_count, 0)
                               - (SELECT count(*) FROM public.containers c WHERE c.transaction_id = v_tx.id));
    IF v_open > 0 THEN PERFORM app.fail('MRS_CONTAINERS_NOT_RETURNED', v_open::text); END IF;
  END IF;

  IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, v_roles) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;

  -- stage order: forward moves go one stage at a time. The empty-return stage may be passed over
  -- when the transaction has no containers. Any other skip is an exception: senior role + reason.
  IF NOT v_backward AND v_to - v_from > 1 THEN
    v_skip := v_to - v_from - 1;
    -- CS: «متابعة التحصيل» may be passed over (a transaction collected at once is closed straight from 'billed')
    IF v_from < app.code_sort('operational_status', 'collection') AND v_to > app.code_sort('operational_status', 'collection') THEN
      v_skip := v_skip - 1;
    END IF;
    IF v_from < app.code_sort('operational_status', 'empty_return') AND v_to > app.code_sort('operational_status', 'empty_return')
       AND coalesce(v_tx.container_count, 0) = 0
       AND NOT EXISTS (SELECT 1 FROM public.containers c WHERE c.transaction_id = v_tx.id) THEN
      v_skip := v_skip - 1;
    END IF;
    IF v_skip > 0 THEN
      IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, ARRAY['operations_manager','branch_manager','supervisor','admin']) THEN
        PERFORM app.fail('MRS_BAD_TRANSITION', 'stage_skip');
      END IF;
      IF v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED'); END IF;
    END IF;
  END IF;

  -- G3.10 document requirements: a forward move into (or past) a stage whose mandatory documents are
  -- missing / unreviewed is refused for this move only. Senior roles may override EXPLICITLY
  -- (p_docs_override) with the reason (p_note).
  IF NOT v_backward THEN
    SELECT array_agg(DISTINCT x.document_kind ORDER BY x.document_kind) INTO v_missing
      FROM app.tx_requirements(v_tx.id) x
     WHERE NOT x.is_optional AND x.status IN ('missing','unreviewed') AND x.stage_sort > v_from AND x.stage_sort <= v_to;
    IF v_missing IS NOT NULL THEN
      IF NOT coalesce(p_docs_override, false) THEN PERFORM app.fail('MRS_DOCS_MISSING', array_to_string(v_missing, ',')); END IF;
      IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.senior_ops_roles()) THEN
        PERFORM app.fail('MRS_FORBIDDEN', 'docs_override');
      END IF;
      IF v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'docs_override'); END IF;
    END IF;
  END IF;

  UPDATE public.transactions t SET operational_status = p_status, status_changed_at = now() WHERE t.id = v_tx.id;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, payload)
  VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_tx.operational_status, p_status, true, auth.uid(),
          jsonb_build_object('direction', CASE WHEN v_backward THEN 'backward' ELSE 'forward' END))
  RETURNING id INTO v_ev;
  IF v_note IS NOT NULL THEN
    -- the reason is internal; status events visible to clients carry no free text
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, note, visible_to_client, actor, payload)
    VALUES (v_tx.org_id, v_tx.id, 'note', v_note, false, auth.uid(), jsonb_build_object('for_event', v_ev));
  END IF;
  IF v_missing IS NOT NULL THEN
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, note, visible_to_client, actor, payload)
    VALUES (v_tx.org_id, v_tx.id, 'docs_override', v_tx.operational_status, p_status, v_note, false, auth.uid(),
            jsonb_build_object('for_event', v_ev, 'kinds', to_jsonb(v_missing)));
  END IF;
  RETURN app.idem_finish('set_transaction_status', p_idem_key,
    jsonb_build_object('transaction_id', v_tx.id, 'ref', v_tx.ref, 'from', v_tx.operational_status,
                       'to', p_status, 'event_id', v_ev, 'docs_override', to_jsonb(v_missing)));
END $$;

-- from 20261118000100_legacy_tx.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION app.advance_tx_status(p_tx uuid, p_target text, p_cause text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions; v_from int; v_to int; v_cap int; v_open int; v_code text;
BEGIN
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx FOR UPDATE;
  IF v_tx.id IS NULL THEN RETURN NULL; END IF;
  IF v_tx.cancelled_at IS NOT NULL OR v_tx.operational_status = 'closed' THEN RETURN v_tx.operational_status; END IF;
  v_from := app.code_sort('operational_status', v_tx.operational_status);
  v_to := app.code_sort('operational_status', p_target);
  IF v_to IS NULL OR p_target IN ('new','in_progress','under_billing','collection','closed') /* CS */ THEN RETURN v_tx.operational_status; END IF;
  IF p_target = 'billed' AND v_tx.operational_status <> 'under_billing' THEN RETURN v_tx.operational_status; END IF;
  IF v_to <= v_from THEN RETURN v_tx.operational_status; END IF;
  -- (review fix) no automatic move from before customs_declaration to past it without a live customs declaration: an
  -- appointment, a trip or a movement on a new / in-progress transaction that has no declaration leaves its stage alone (set_transaction_status keeps its
  -- role matrix and stage-skip rule for the manual path; the automatic path never jumps over customs)
  IF v_from < app.code_sort('operational_status', 'customs_declaration')
     AND v_to > app.code_sort('operational_status', 'customs_declaration')
     AND NOT EXISTS (SELECT 1 FROM public.customs_declarations d
                      WHERE d.transaction_id = v_tx.id AND d.status NOT IN ('cancelled','replaced')) THEN
    RETURN v_tx.operational_status;
  END IF;
  -- the container-return gate (identical to set_transaction_status)
  IF v_to >= app.code_sort('operational_status', 'operationally_complete') AND p_target <> 'billed' THEN
    SELECT count(*) INTO v_open FROM public.containers c
     WHERE c.transaction_id = v_tx.id AND c.return_status NOT IN ('returned_verified','waived');
    v_open := greatest(v_open, coalesce(v_tx.container_count, 0)
                               - (SELECT count(*) FROM public.containers c WHERE c.transaction_id = v_tx.id));
    IF v_open > 0 THEN v_to := least(v_to, app.code_sort('operational_status', 'empty_return')); END IF;
  END IF;
  -- the document gate: stop before the first stage ahead whose mandatory documents are missing / unreviewed
  SELECT min(x.stage_sort) - 1 INTO v_cap
    FROM app.tx_requirements(v_tx.id) x
   WHERE NOT x.is_optional AND x.status IN ('missing','unreviewed') AND x.stage_sort > v_from AND x.stage_sort <= v_to;
  IF v_cap IS NOT NULL THEN v_to := least(v_to, v_cap); END IF;
  IF v_to <= v_from THEN RETURN v_tx.operational_status; END IF;
  SELECT l.code INTO v_code FROM public.status_labels l WHERE l.domain = 'operational_status' AND l.sort = v_to;
  IF v_code IS NULL OR v_code IN ('under_billing','collection','closed') /* CS */ THEN RETURN v_tx.operational_status; END IF;
  UPDATE public.transactions t SET operational_status = v_code, status_changed_at = now() WHERE t.id = v_tx.id;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, payload)
  VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_tx.operational_status, v_code, true, auth.uid(),
          jsonb_build_object('direction', 'forward', 'auto', true, 'cause', p_cause));
  RETURN v_code;
END $$;

-- from 20261204000100_tx_stage_sets.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION public.tx_lifecycle(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions; v_cur int; v_next text; v_open int; v_docs jsonb; v_pending jsonb;
        v_stages jsonb; v_set uuid; v_steps jsonb; v_set_json jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx;
  IF v_tx.id IS NULL OR NOT app.has_tx_role(v_tx.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  v_cur := app.code_sort('operational_status', v_tx.operational_status);
  IF v_tx.cancelled_at IS NULL THEN
    -- Ro-Ro: no TAS appointment and no empty return (legacy isRoRoTransaction_), so the stepper never points at them
    SELECT l.code INTO v_next FROM public.status_labels l
     WHERE l.domain = 'operational_status' AND l.sort > v_cur
       AND NOT (v_tx.cargo_unit_type = 'roro' AND l.code IN ('appointment','empty_return'))
     ORDER BY l.sort LIMIT 1;
  END IF;
  SELECT count(*) INTO v_open FROM public.containers c
   WHERE c.transaction_id = v_tx.id AND c.return_status NOT IN ('returned_verified','waived');
  v_open := greatest(v_open, coalesce(v_tx.container_count, 0) - (SELECT count(*) FROM public.containers c WHERE c.transaction_id = v_tx.id));
  SELECT coalesce(jsonb_agg(x.document_kind ORDER BY x.document_kind), '[]'::jsonb) INTO v_docs
    FROM app.tx_requirements(v_tx.id) x
   WHERE x.required_for_stage = v_next AND NOT x.is_optional AND x.status IN ('missing','unreviewed');
  SELECT coalesce(jsonb_agg(c.container_no ORDER BY c.container_no), '[]'::jsonb) INTO v_pending
    FROM public.containers c WHERE c.transaction_id = v_tx.id AND c.return_status NOT IN ('returned_verified','waived');
  SELECT jsonb_agg(jsonb_build_object(
      'code', l.code, 'sort', l.sort, 'label_ar', l.label_ar, 'label_en', l.label_en,
      'state', CASE WHEN l.sort = v_cur THEN 'current'
                    WHEN v_tx.cargo_unit_type = 'roro' AND l.code IN ('appointment','empty_return') AND e.created_at IS NULL
                      THEN 'skipped'
                    WHEN l.sort < v_cur THEN 'done' ELSE 'todo' END,
      'reached_at', e.created_at, 'auto', coalesce((e.payload ->> 'auto')::boolean, false), 'cause', e.payload ->> 'cause')
      ORDER BY l.sort) INTO v_stages
    FROM public.status_labels l
    LEFT JOIN LATERAL (SELECT x.created_at, x.payload FROM public.transaction_events x
                        WHERE x.transaction_id = v_tx.id AND x.event_type IN ('created','operational_status') AND x.to_status = l.code
                        ORDER BY x.created_at, x.id LIMIT 1) e ON true
   WHERE l.domain = 'operational_status';
  -- the owner steps: the applicable set (or the defaults), each step = its internal stages grouped
  v_set := app.tx_stage_set_for(v_tx.id);
  SELECT CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('id', s.id, 'name_ar', s.name_ar, 'name_en', s.name_en) END
    INTO v_set_json FROM public.tx_stage_sets s WHERE s.id = v_set;
  WITH st AS (
    SELECT e ->> 'code' AS code, e ->> 'state' AS state, (e ->> 'sort')::int AS sort, e ->> 'label_ar' AS label_ar,
           e ->> 'label_en' AS label_en, (e ->> 'reached_at')::timestamptz AS reached_at,
           coalesce((e ->> 'auto')::boolean, false) AS auto, e ->> 'cause' AS cause
      FROM jsonb_array_elements(coalesce(v_stages, '[]'::jsonb)) e
  ), def AS (
    SELECT x.code, x.label_ar, x.label_en, x.sort_order, x.internal_codes
      FROM public.tx_stage_steps x WHERE v_set IS NOT NULL AND x.set_id = v_set AND x.is_active
    UNION ALL
    SELECT d.code, d.label_ar, d.label_en, d.sort_order, d.internal_codes FROM app.default_stage_steps() d WHERE v_set IS NULL
  ), g AS (
    SELECT d.code, d.label_ar, d.label_en, d.sort_order, d.internal_codes,
           count(st.code) AS n,
           count(*) FILTER (WHERE st.state = 'current') AS n_cur,
           count(*) FILTER (WHERE st.state = 'done') AS n_done,
           count(*) FILTER (WHERE st.state = 'skipped') AS n_skip,
           min(st.reached_at) AS reached_at,
           (array_agg(st.code ORDER BY st.sort) FILTER (WHERE st.state = 'current'))[1] AS cur_code,
           (array_agg(st.label_ar ORDER BY st.sort) FILTER (WHERE st.state = 'current'))[1] AS cur_ar,
           (array_agg(st.label_en ORDER BY st.sort) FILTER (WHERE st.state = 'current'))[1] AS cur_en,
           (array_agg(st.auto ORDER BY st.sort DESC) FILTER (WHERE st.state IN ('current','done')))[1] AS auto,
           (array_agg(st.cause ORDER BY st.sort DESC) FILTER (WHERE st.state IN ('current','done')))[1] AS cause
      FROM def d LEFT JOIN st ON st.code = ANY (d.internal_codes)
     GROUP BY d.code, d.label_ar, d.label_en, d.sort_order, d.internal_codes
  )
  SELECT jsonb_agg(jsonb_build_object(
      'code', g.code, 'label_ar', g.label_ar, 'label_en', g.label_en, 'sort', g.sort_order, 'stages', to_jsonb(g.internal_codes),
      'state', CASE WHEN g.n_cur > 0 THEN 'current'
                    WHEN g.n = 0 THEN 'todo'
                    WHEN g.n_skip = g.n THEN 'skipped'
                    WHEN g.n_done > 0 AND g.n_done + g.n_skip = g.n THEN 'done'
                    ELSE 'todo' END,
      'detail', CASE WHEN g.n_cur > 0 AND g.n > 1 THEN jsonb_build_object('code', g.cur_code, 'label_ar', g.cur_ar, 'label_en', g.cur_en) END,
      'reached_at', g.reached_at, 'auto', coalesce(g.auto, false), 'cause', g.cause)
      ORDER BY g.sort_order, g.code) INTO v_steps
    FROM g;
  RETURN jsonb_build_object(
    'transaction_id', v_tx.id, 'ref', v_tx.ref, 'operational_status', v_tx.operational_status,
    'status_changed_at', v_tx.status_changed_at, 'cargo_unit_type', v_tx.cargo_unit_type,
    'transaction_type', v_tx.transaction_type, 'transport_mode', v_tx.transport_mode,
    'cancelled', v_tx.cancelled_at IS NOT NULL, 'cancelled_at', v_tx.cancelled_at,
    'stages', v_stages,
    'steps', coalesce(v_steps, '[]'::jsonb),
    'stage_set', v_set_json,
    'next', CASE WHEN v_next IS NULL THEN NULL ELSE jsonb_build_object(
        'code', v_next, 'manual', v_next IN ('in_progress','under_billing','collection','closed') /* CS */
                                  OR (v_next = 'operationally_complete'
                                      AND (coalesce(v_tx.cargo_unit_type, 'container') <> 'roro'
                                           OR EXISTS (SELECT 1 FROM public.customs_declarations d
                                                       WHERE d.transaction_id = v_tx.id AND d.status = 'released'))),
        'containers_not_returned', CASE WHEN app.code_sort('operational_status', v_next)
                                            >= app.code_sort('operational_status', 'operationally_complete') THEN v_open ELSE 0 END,
        'docs_missing', v_docs) END,
    'pending_containers', v_pending,
    'follow_up_required', jsonb_array_length(v_pending) > 0 AND v_cur >= app.code_sort('operational_status', 'transport'));
END $$;

-- from 20261203000100_draft_client_hidden.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION public.public_track(p_ref text, p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ref  text := upper(btrim(coalesce(p_ref, '')));
  v_tok  text := lower(btrim(coalesce(p_token, '')));
  v_hash text;
  v_req  public.service_requests;
  v_tx   public.transactions;
  v_res  jsonb;
  v_tl   jsonb;
  v_cl   public.status_labels;
BEGIN
  PERFORM app.antispam_gate('track', NULL);                                                          -- AS
  IF v_ref !~ '^[A-Z]{2,5}-[0-9]{4}-[0-9]{6,}$' OR v_tok !~ '^[0-9a-f]{64}$' THEN
    IF app.mfa_pending() THEN PERFORM app.fail('MRS_NOT_FOUND'); END IF;                             -- AS
    RETURN jsonb_build_object('not_found', true);                                                    -- AS
  END IF;
  v_hash := app.hash_token(v_tok);

  SELECT * INTO v_req FROM public.service_requests r WHERE r.ref = v_ref AND r.tracking_token_hash = v_hash LIMIT 1;
  IF v_req.id IS NOT NULL THEN
    SELECT * INTO v_tx FROM public.transactions t WHERE t.request_id = v_req.id AND NOT t.is_draft;          -- DRAFT HIDDEN
  ELSE
    SELECT * INTO v_tx FROM public.transactions t
     WHERE t.ref = v_ref AND t.tracking_token_hash = v_hash AND NOT t.is_draft LIMIT 1;                -- DRAFT HIDDEN
    IF v_tx.id IS NULL THEN
      IF app.mfa_pending() THEN PERFORM app.fail('MRS_NOT_FOUND'); END IF;                           -- AS
      RETURN jsonb_build_object('not_found', true);                                                  -- AS
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = coalesce(v_req.org_id, v_tx.org_id) AND o.is_active) THEN
    IF app.mfa_pending() THEN PERFORM app.fail('MRS_NOT_FOUND'); END IF;                             -- AS
    RETURN jsonb_build_object('not_found', true);                                                    -- AS
  END IF;

  v_res := jsonb_build_object('ref', v_ref, 'environment', app.deploy_environment());              -- ENV

  IF v_req.id IS NOT NULL THEN
    v_res := v_res || jsonb_build_object(
      'kind', 'request',
      'request', jsonb_build_object(
        'ref', v_req.ref, 'status', v_req.status,
        'status_label_ar', (SELECT s.label_ar FROM public.status_labels s WHERE s.domain = 'request_status' AND s.code = v_req.status),
        'status_label_en', (SELECT s.label_en FROM public.status_labels s WHERE s.domain = 'request_status' AND s.code = v_req.status),
        'direction', v_req.direction, 'mode', v_req.mode,
        'created_at', v_req.created_at, 'reviewed_at', v_req.reviewed_at));
  ELSE
    v_res := v_res || jsonb_build_object('kind', 'transaction');
  END IF;

  IF v_tx.id IS NOT NULL THEN
    SELECT * INTO v_cl FROM public.status_labels s WHERE s.domain = 'transaction_state' AND s.code = 'cancelled';     -- LEGACY TX
    SELECT coalesce(jsonb_agg(jsonb_build_object('status', e.to_status,
                                                 'label_ar', CASE WHEN e.payload ->> 'op' = 'cancelled' THEN v_cl.label_ar ELSE s.label_ar END,
                                                 'label_en', CASE WHEN e.payload ->> 'op' = 'cancelled' THEN v_cl.label_en ELSE s.label_en END,
                                                 'at', e.created_at) ORDER BY e.created_at, e.id), '[]'::jsonb)
      INTO v_tl
      FROM public.transaction_events e
      JOIN public.status_labels s ON s.domain = 'operational_status' AND s.code = e.to_status
     WHERE e.transaction_id = v_tx.id AND e.visible_to_client AND e.event_type IN ('created','operational_status');
    v_res := v_res || jsonb_build_object('transaction', jsonb_build_object(
      'ref', v_tx.ref,
      'operation', v_tx.operation, 'mode', v_tx.mode,
      'operational_status', v_tx.operational_status,
      'status_label_ar', CASE WHEN v_tx.cancelled_at IS NOT NULL THEN v_cl.label_ar
        ELSE (SELECT s.label_ar FROM public.status_labels s WHERE s.domain = 'operational_status' AND s.code = v_tx.operational_status) END,
      'status_label_en', CASE WHEN v_tx.cancelled_at IS NOT NULL THEN v_cl.label_en
        ELSE (SELECT s.label_en FROM public.status_labels s WHERE s.domain = 'operational_status' AND s.code = v_tx.operational_status) END,
      'stage_index', (SELECT s.sort FROM public.status_labels s WHERE s.domain = 'operational_status' AND s.code = v_tx.operational_status),
      'stage_total', (SELECT count(*) FROM public.status_labels s WHERE s.domain = 'operational_status'),   -- CS
      'cancelled', v_tx.cancelled_at IS NOT NULL, 'cancelled_at', v_tx.cancelled_at,                               -- LEGACY TX
      'status_changed_at', v_tx.status_changed_at,
      'containers', (SELECT jsonb_build_object(
                        'total', count(*),
                        'returned', count(*) FILTER (WHERE c.return_status IN ('returned_verified','waived')))
                     FROM public.containers c WHERE c.transaction_id = v_tx.id),
      'timeline', v_tl));
  END IF;
  RETURN v_res;
END $$;

-- from 20261123000100_legacy_daftra.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION public.cancel_transaction(p_tx uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '');
  v_ev bigint;
  v_at timestamptz := now();
  v_d public.customs_declarations; v_from text; v_nd int := 0;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  -- app.g3_lock_tx without its cancelled refusal (an already cancelled transaction gets its own reason below)
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx FOR UPDATE;
  IF v_tx.id IS NULL OR NOT app.has_tx_role(v_tx.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.ops_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF v_tx.cancelled_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'already_cancelled'); END IF;
  IF v_tx.operational_status = 'closed' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'closed'); END IF;
  IF v_tx.operational_status IN ('under_billing','billed','collection') /* CS */ OR v_tx.financial_status IN ('draft_pending','invoiced','settled') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'billed');
  END IF;
  IF app.code_sort('operational_status', v_tx.operational_status) > app.code_sort('operational_status', 'customs_declaration')
     AND NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.senior_ops_roles()) THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'role');
  END IF;
  -- L7: the Daftra guard (fail closed)
  IF EXISTS (SELECT 1 FROM public.billing_intents b WHERE b.transaction_id = v_tx.id AND b.status = 'issued') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'daftra_invoice_issued');
  END IF;
  IF EXISTS (SELECT 1 FROM public.billing_sync_jobs j
              WHERE j.status IN ('queued','running','unknown')
                AND (j.transaction_id = v_tx.id
                     OR j.intent_id IN (SELECT b.id FROM public.billing_intents b WHERE b.transaction_id = v_tx.id)
                     OR j.purchase_id IN (SELECT p.id FROM public.daftra_purchase_drafts p WHERE p.transaction_id = v_tx.id)))
     OR EXISTS (SELECT 1 FROM public.billing_intents b WHERE b.transaction_id = v_tx.id
                   AND (b.sync_state IN ('in_flight','unknown') OR app.bill_unreconciled(b.id))) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'daftra_sync_in_flight');
  END IF;
  IF EXISTS (SELECT 1 FROM public.daftra_purchase_drafts p WHERE p.transaction_id = v_tx.id AND p.status <> 'cancelled') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'daftra_purchase');
  END IF;
  IF EXISTS (SELECT 1 FROM public.billing_intents b WHERE b.transaction_id = v_tx.id AND b.status <> 'cancelled') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'billing_intent');
  END IF;
  IF EXISTS (SELECT 1 FROM public.client_charges c WHERE c.transaction_id = v_tx.id AND c.status = 'invoiced') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'invoiced_charge');
  END IF;
  IF EXISTS (SELECT 1 FROM public.client_charges c WHERE c.transaction_id = v_tx.id AND c.status IN ('draft','approved')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_charges');
  END IF;
  IF EXISTS (SELECT 1 FROM public.port_appointments a WHERE a.transaction_id = v_tx.id AND a.status IN ('requested','confirmed')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_appointments');
  END IF;
  IF EXISTS (SELECT 1 FROM public.transport_trips r WHERE r.transaction_id = v_tx.id AND r.status IN ('planned','dispatched','loaded')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_trips');
  END IF;
  IF EXISTS (SELECT 1 FROM public.operational_exceptions e WHERE e.transaction_id = v_tx.id AND e.status IN ('open','in_progress')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_exceptions');
  END IF;
  IF EXISTS (SELECT 1 FROM public.demurrage_cases k WHERE k.transaction_id = v_tx.id AND k.status = 'open') THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_demurrage');
  END IF;
  IF EXISTS (SELECT 1 FROM public.containers c WHERE c.transaction_id = v_tx.id
                AND c.return_status IN ('pending','evidence_submitted','disputed')
                AND (c.gate_out_at IS NOT NULL OR c.return_deadline IS NOT NULL)) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'open_returns');
  END IF;

  -- the active declarations go with the transaction (their mirror clears transactions.declaration_no before the freeze)
  FOR v_d IN SELECT * FROM public.customs_declarations d
              WHERE d.transaction_id = v_tx.id AND d.status NOT IN ('cancelled','replaced')
              ORDER BY d.created_at, d.id FOR UPDATE LOOP
    v_from := v_d.status;
    UPDATE public.customs_declarations d SET status = 'cancelled', cancelled_at = v_at, cancel_reason = v_reason
     WHERE d.id = v_d.id RETURNING * INTO v_d;
    PERFORM app.decl_event(v_d, 'cancelled', v_from, v_reason, jsonb_build_object('with_transaction', true));
    v_nd := v_nd + 1;
  END LOOP;
  -- L7: the open invoice candidates of the transaction are superseded (nothing can be linked to a cancelled transaction)
  UPDATE public.daftra_invoice_candidates c SET state = 'superseded', note = left('transaction cancelled', 2000)
   WHERE c.transaction_id = v_tx.id AND c.state IN ('open','review','blocked','partial');

  UPDATE public.transactions t
     SET operational_status = 'closed', status_changed_at = v_at,
         cancelled_at = v_at, cancelled_by = auth.uid(), cancel_reason = v_reason
   WHERE t.id = v_tx.id;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, payload)
  VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_tx.operational_status, 'closed', true, auth.uid(),
          jsonb_build_object('direction', 'forward', 'op', 'cancelled'))
  RETURNING id INTO v_ev;
  -- the reason is internal; status events visible to clients carry no free text
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, note, visible_to_client, actor, payload)
  VALUES (v_tx.org_id, v_tx.id, 'note', v_reason, false, auth.uid(), jsonb_build_object('for_event', v_ev, 'op', 'cancelled'));
  RETURN jsonb_build_object('transaction_id', v_tx.id, 'ref', v_tx.ref, 'from', v_tx.operational_status, 'to', 'closed',
                            'cancelled_at', v_at, 'event_id', v_ev, 'declarations_cancelled', v_nd);
END $$;

-- from 20261104000100_g4_costs.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION public.allocate_invoice_line(p_line uuid, p_targets jsonb, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_siid uuid; v_org uuid; v_si public.supplier_invoices; v_l public.supplier_invoice_lines; v_replay jsonb;
  e jsonb; v_ord bigint; v_txid uuid; v_tx public.transactions; v_mode text; v_n_amt int; v_n_pct int; v_pcts numeric[];
  v_sum_pct numeric; v_cents numeric[]; v_rem numeric; v_total_cents numeric; v_amount numeric; v_pct numeric;
  v_ct uuid; v_trip uuid; v_case uuid; v_acc uuid; v_acc_cur text; v_svc text; v_note text; v_a public.cost_allocations;
  v_rows jsonb := '[]'::jsonb; v_live numeric; v_noacc boolean; v_auto boolean; v_cand_n int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT l.supplier_invoice_id, l.org_id INTO v_siid, v_org FROM public.supplier_invoice_lines l WHERE l.id = p_line;
  IF v_siid IS NULL OR NOT app.fin_can_read_invoice(v_siid) THEN PERFORM app.fail('MRS_NOT_FOUND', 'line'); END IF;
  IF p_targets IS NULL OR jsonb_typeof(p_targets) <> 'array' OR jsonb_array_length(p_targets) = 0 THEN
    PERFORM app.fail('MRS_REQUIRED', 'targets');
  END IF;
  IF jsonb_array_length(p_targets) > 50 THEN PERFORM app.fail('MRS_TOO_LONG', 'targets'); END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_targets) x LOOP
    IF jsonb_typeof(e) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'targets'); END IF;
    PERFORM app.only_keys(e, ARRAY['transaction_id','container_id','trip_id','demurrage_case_id','accrual_id','amount','share_pct',
                                   'service_code','note','no_accrual']);
    IF app.puuid(e, 'transaction_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'transaction_id'); END IF;
  END LOOP;
  -- lock order: transactions (sorted) → invoice → line
  FOR v_txid IN SELECT DISTINCT (x ->> 'transaction_id')::uuid FROM jsonb_array_elements(p_targets) x ORDER BY 1 LOOP
    v_tx := app.g3_lock_tx(v_txid, app.fin_write_roles());
    IF v_tx.org_id <> v_org THEN PERFORM app.fail('MRS_INVALID', 'transaction_id'); END IF;
  END LOOP;
  v_si := app.fin_lock_invoice(v_siid, app.fin_write_roles());
  SELECT * INTO v_l FROM public.supplier_invoice_lines l WHERE l.id = p_line FOR UPDATE;
  v_replay := app.idem_begin('allocate_invoice_line', p_idem_key, jsonb_build_object('line', p_line, 'targets', p_targets), v_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM app.fin_invoice_editable(v_si);
  IF v_l.review_status <> 'ok' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'line_' || v_l.review_status); END IF;

  SELECT count(*) FILTER (WHERE x ? 'amount' AND x ->> 'amount' IS NOT NULL),
         count(*) FILTER (WHERE x ? 'share_pct' AND x ->> 'share_pct' IS NOT NULL)
    INTO v_n_amt, v_n_pct FROM jsonb_array_elements(p_targets) x;
  IF v_n_amt = jsonb_array_length(p_targets) AND v_n_pct = 0 THEN v_mode := 'amount';
  ELSIF v_n_pct = jsonb_array_length(p_targets) AND v_n_amt = 0 THEN v_mode := 'share';
  ELSE PERFORM app.fail('MRS_INVALID', 'targets'); END IF;
  IF v_mode = 'share' THEN
    SELECT array_agg(app.pnum(x, 'share_pct', 100) ORDER BY o) INTO v_pcts FROM jsonb_array_elements(p_targets) WITH ORDINALITY y(x, o);
    IF EXISTS (SELECT 1 FROM unnest(v_pcts) p WHERE p <= 0 OR p <> round(p, 4)) THEN PERFORM app.fail('MRS_INVALID', 'share_pct'); END IF;
    SELECT sum(p) INTO v_sum_pct FROM unnest(v_pcts) p;
    IF v_sum_pct > 100 THEN PERFORM app.fail('MRS_INVALID', 'share_pct'); END IF;
    -- largest remainder over cents
    v_total_cents := round(v_l.net_amount * 100 * v_sum_pct / 100);
    SELECT v_total_cents - sum(floor(v_l.net_amount * 100 * p / 100)) INTO v_rem FROM unnest(v_pcts) p;
    SELECT array_agg(c ORDER BY o) INTO v_cents FROM (
      SELECT b.o, b.fl + CASE WHEN b.rn <= v_rem THEN 1 ELSE 0 END AS c FROM (
        SELECT a.o, a.fl, row_number() OVER (ORDER BY a.fr DESC, a.o) AS rn FROM (
          SELECT u.o, floor(v_l.net_amount * 100 * u.p / 100) AS fl,
                 v_l.net_amount * 100 * u.p / 100 - floor(v_l.net_amount * 100 * u.p / 100) AS fr
            FROM unnest(v_pcts) WITH ORDINALITY u(p, o)) a) b) c;
  END IF;

  FOR e, v_ord IN SELECT x, o FROM jsonb_array_elements(p_targets) WITH ORDINALITY y(x, o) LOOP
    v_txid := app.puuid(e, 'transaction_id');
    SELECT * INTO v_tx FROM public.transactions t WHERE t.id = v_txid;
    v_ct := app.puuid(e, 'container_id');
    PERFORM app.g3_check_container(v_tx.id, v_ct);
    v_trip := app.puuid(e, 'trip_id');
    IF v_trip IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.transport_trips t WHERE t.id = v_trip AND t.transaction_id = v_tx.id) THEN
      PERFORM app.fail('MRS_INVALID', 'trip_id');
    END IF;
    v_case := app.puuid(e, 'demurrage_case_id');
    IF v_case IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.demurrage_cases c WHERE c.id = v_case AND c.transaction_id = v_tx.id) THEN
      PERFORM app.fail('MRS_INVALID', 'demurrage_case_id');
    END IF;
    v_acc := app.puuid(e, 'accrual_id');
    IF v_acc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cost_accruals x WHERE x.id = v_acc AND x.transaction_id = v_tx.id
                                                                             AND x.status <> 'void') THEN
      PERFORM app.fail('MRS_INVALID', 'accrual_id');
    END IF;
    v_svc := coalesce(app.ptext(e, 'service_code', 40), v_l.service_code);
    PERFORM app.fin_check_service(v_svc);
    v_noacc := coalesce(app.pbool(e, 'no_accrual'), false);
    v_auto := false;
    IF v_noacc AND (v_acc IS NOT NULL OR v_trip IS NOT NULL OR v_case IS NOT NULL) THEN PERFORM app.fail('MRS_INVALID', 'no_accrual'); END IF;
    IF v_si.doc_type = 'credit_note' THEN
      -- a credit note is not the matching document of a trip / case / expected cost: it only reduces transaction cost
      IF v_acc IS NOT NULL OR v_trip IS NOT NULL OR v_case IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'credit_note_link'); END IF;
    ELSE
      IF v_acc IS NULL AND (v_trip IS NOT NULL OR v_case IS NOT NULL) THEN v_acc := app.fin_live_accrual(v_trip, v_case); END IF;
      -- no trip / case / accrual named: the one open expected cost of the same supplier + currency (+ service) on that
      -- transaction is matched, so the invoice and the accrual are never both counted; several → the user picks
      -- (accrual_id) or states 'no_accrual': true
      IF v_acc IS NULL AND v_trip IS NULL AND v_case IS NULL AND NOT v_noacc THEN
        SELECT count(*)::int, (array_agg(x.id ORDER BY x.created_at, x.id))[1] INTO v_cand_n, v_acc
          FROM public.cost_accruals x
         WHERE x.transaction_id = v_tx.id AND x.status = 'open' AND x.supplier_id = v_si.supplier_id
           AND x.currency = v_si.currency AND (x.amount IS NULL OR x.amount > x.matched_amount)
           AND (x.service_code IS NULL OR v_svc IS NULL OR x.service_code = v_svc);
        IF v_cand_n > 1 THEN
          PERFORM app.fin_fail('MRS_REQUIRED', 'accrual_id',
            (SELECT string_agg(x.id::text, ',' ORDER BY x.created_at, x.id) FROM public.cost_accruals x
              WHERE x.transaction_id = v_tx.id AND x.status = 'open' AND x.supplier_id = v_si.supplier_id
                AND x.currency = v_si.currency AND (x.amount IS NULL OR x.amount > x.matched_amount)
                AND (x.service_code IS NULL OR v_svc IS NULL OR x.service_code = v_svc)));
        END IF;
        IF v_acc IS NOT NULL THEN
          v_auto := true;
          SELECT x.trip_id, x.demurrage_case_id, coalesce(v_ct, x.container_id) INTO v_trip, v_case, v_ct
            FROM public.cost_accruals x WHERE x.id = v_acc;
        END IF;
      END IF;
      -- the matched source is in the invoice currency (also with no live accrual)
      IF v_case IS NOT NULL AND (SELECT c.currency::text FROM public.demurrage_cases c WHERE c.id = v_case) IS DISTINCT FROM v_si.currency::text THEN
        PERFORM app.fail('MRS_INVALID', 'currency');
      END IF;
      IF v_trip IS NOT NULL AND (SELECT t.cost_currency::text FROM public.transport_trips t WHERE t.id = v_trip) IS DISTINCT FROM v_si.currency::text THEN
        PERFORM app.fail('MRS_INVALID', 'currency');
      END IF;
    END IF;
    IF v_acc IS NOT NULL THEN
      SELECT x.currency INTO v_acc_cur FROM public.cost_accruals x WHERE x.id = v_acc;
      IF v_acc_cur IS DISTINCT FROM v_si.currency::text THEN PERFORM app.fail('MRS_INVALID', 'currency'); END IF;
    END IF;
    v_note := app.ptext(e, 'note', 2000);
    IF v_mode = 'share' THEN
      v_pct := v_pcts[v_ord]; v_amount := v_cents[v_ord] / 100;
      IF v_amount <= 0 THEN PERFORM app.fail('MRS_INVALID', 'share_pct'); END IF;
    ELSE
      v_pct := NULL; v_amount := app.fin_money(e, 'amount');
      IF v_amount IS NULL OR v_amount <= 0 THEN PERFORM app.fail('MRS_INVALID', 'amount'); END IF;
    END IF;
    PERFORM app.fin_check_credit_target(v_si, v_tx.id, v_amount, NULL, true);
    INSERT INTO public.cost_allocations (org_id, supplier_invoice_id, line_id, transaction_id, container_id, trip_id, demurrage_case_id,
      accrual_id, amount, share_pct, service_code, is_late, note, created_by)
    VALUES (v_org, v_si.id, v_l.id, v_tx.id, v_ct, v_trip, v_case, v_acc, v_amount, v_pct, v_svc,
            v_tx.operational_status IN ('under_billing','billed','collection','closed') /* CS */, v_note, auth.uid())
    RETURNING * INTO v_a;
    PERFORM app.fin_event(v_org, v_tx.id, 'allocation_proposed', 'cost_allocation', v_a.id, NULL, 'proposed',
      jsonb_strip_nulls(jsonb_build_object('supplier_invoice_id', v_si.id, 'line_id', v_l.id, 'trip_id', v_trip,
                                           'demurrage_case_id', v_case, 'accrual_id', v_acc, 'container_id', v_ct)));
    v_rows := v_rows || jsonb_build_array(to_jsonb(v_a) || jsonb_build_object('auto_accrual', v_auto));
  END LOOP;
  SELECT coalesce(sum(a.amount), 0) INTO v_live FROM public.cost_allocations a WHERE a.line_id = v_l.id AND a.status IN ('proposed','approved');
  RETURN app.idem_finish('allocate_invoice_line', p_idem_key,
    jsonb_build_object('line_id', v_l.id, 'net_amount', v_l.net_amount, 'allocations', v_rows, 'remaining', v_l.net_amount - v_live));
END $$;

-- from 20261125000100_legacy_import.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION app.att_reasons(p_org uuid, p_tx uuid[], p_now timestamptz)
RETURNS TABLE (transaction_id uuid, branch_id uuid, ref text, reason text, level text, hours numeric, since timestamptz,
               subject_id uuid, container_id uuid, container_no text, effective_status text, warning_hours int, critical_hours int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH rules AS (SELECT app.status_aging_rules(p_org) ru),
  tx AS (
    SELECT t.id, t.branch_id, t.ref, coalesce(t.updated_at, t.created_at) last_at,
           CASE WHEN app.rpt_billed(t.id) THEN 'billed' ELSE t.operational_status END eff
      FROM public.transactions t
     WHERE t.org_id = p_org AND t.cancelled_at IS NULL AND (p_tx IS NULL OR t.id = ANY (p_tx))
       AND NOT app.li_quiet_tx(t.import_run_id, t.operational_status)),  -- LI: imported billed / closed rows stay quiet
  st AS (
    SELECT tx.*, (rules.ru -> tx.eff ->> 'warning_hours')::int w, (rules.ru -> tx.eff ->> 'critical_hours')::int c,
           (extract(epoch FROM (p_now - tx.last_at)) / 3600.0)::numeric h
      FROM tx CROSS JOIN rules
     WHERE jsonb_typeof(rules.ru -> tx.eff) = 'object'),
  ap AS (
    SELECT tx.id, tx.branch_id, tx.ref, tx.eff, a.id aid, a.container_id, a.appointment_at,
           (rules.ru -> 'appointment_not_updated' ->> 'warning_hours')::int w, (rules.ru -> 'appointment_not_updated' ->> 'critical_hours')::int c,
           (extract(epoch FROM (p_now - a.appointment_at)) / 3600.0)::numeric h
      FROM tx CROSS JOIN rules
      JOIN public.port_appointments a ON a.transaction_id = tx.id AND a.status NOT IN ('rescheduled','cancelled')
      LEFT JOIN public.transport_trips r ON r.id = (SELECT x.id FROM public.transport_trips x WHERE x.appointment_id = a.id
                                                      ORDER BY (x.status = 'cancelled'), x.created_at DESC, x.id LIMIT 1)
     WHERE jsonb_typeof(rules.ru -> 'appointment_not_updated') = 'object'
       AND tx.eff NOT IN ('under_billing','billed','collection','closed') /* CS */
       AND a.appointment_at IS NOT NULL AND a.appointment_at < p_now
       AND app.movement_status(a, r) IN ('registered','incomplete'))
  SELECT st.id, st.branch_id, st.ref, 'status_stale'::text, CASE WHEN st.h >= st.c THEN 'critical' ELSE 'warning' END,
         round(st.h, 1), st.last_at, NULL::uuid, NULL::uuid, NULL::text, st.eff, st.w, st.c
    FROM st WHERE st.h >= st.w
  UNION ALL
  SELECT ap.id, ap.branch_id, ap.ref, 'appointment_not_updated', CASE WHEN ap.h >= ap.c THEN 'critical' ELSE 'warning' END,
         round(ap.h, 1), ap.appointment_at, ap.aid, ap.container_id, k.container_no, ap.eff, ap.w, ap.c
    FROM ap LEFT JOIN public.containers k ON k.id = ap.container_id
   WHERE ap.h >= ap.w
  UNION ALL
  SELECT tx.id, tx.branch_id, tx.ref, 'empty_return_overdue', 'critical',
         round((extract(epoch FROM (p_now - app.rpt_ts(c.return_deadline + 1))) / 3600.0)::numeric, 1),
         app.rpt_ts(c.return_deadline + 1), c.id, c.id, c.container_no, tx.eff, NULL::int, NULL::int
    FROM tx JOIN public.containers c ON c.transaction_id = tx.id
   WHERE c.return_status = ANY (app.rpt_open_returns()) AND c.return_deadline IS NOT NULL AND c.returned_at IS NULL
     AND c.return_deadline < (p_now AT TIME ZONE 'Asia/Riyadh')::date
$$;

-- from 20261125000100_legacy_import.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION app.li_quiet_tx(p_run uuid, p_status text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_run IS NOT NULL AND p_status IN ('billed','collection','closed') /* CS */
$$;

-- from 20261125000100_legacy_import.sql (latest), lines changed are marked «CS»
CREATE OR REPLACE FUNCTION app.li_tx_status(p text) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN k IS NULL THEN NULL
    WHEN lower(btrim(p)) IN ('new','in_progress','customs_declaration','appointment','transport','empty_return','operationally_complete',
                             'under_billing','billed','closed') THEN lower(btrim(p))
    -- CS: an imported «متابعة التحصيل» / 'collection' row is a billed one (invoiced, like 'closed' rows are)
    WHEN lower(btrim(p)) = 'collection' OR position(app.li_key('متابعة التحصيل') IN k) > 0 THEN 'billed'
    WHEN k IN (app.li_key('جديد'), app.li_key('جديدة')) THEN 'new'
    WHEN k IN (app.li_key('نشطة'), app.li_key('نشط'), app.li_key('قيد العمل')) THEN 'active'
    WHEN position(app.li_key('تمت الفوترة') IN k) > 0 OR k = app.li_key('مفوترة') THEN 'billed'
    WHEN position(app.li_key('تحت الفوترة') IN k) > 0 THEN 'under_billing'
    WHEN position(app.li_key('منتهية تشغيليًا') IN k) > 0 OR position(app.li_key('منتهية تشغيليا') IN k) > 0 THEN 'operationally_complete'
    WHEN position(app.li_key('النقل') IN k) > 0 THEN 'transport'
    ELSE (SELECT l.code FROM public.status_labels l WHERE l.domain = 'operational_status' AND app.li_key(l.label_ar) = k LIMIT 1)
  END FROM (SELECT app.li_key(p) k) z
$$;


REVOKE ALL ON FUNCTION public.cancel_transaction(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_transaction(uuid, text) TO authenticated;
