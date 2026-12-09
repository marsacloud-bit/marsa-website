-- =====================================================================
-- 20261216011100_tx_stage_actions — the owner's new transaction flow, phase 3 (docs/owner/new-tx-flow-redesign-2026-12-01.md,
-- decisions approved by the owner on 2026-12-09): the per-stage checklists «إجراءات» of the transaction screen
--   1. public.tx_stage_actions: the checklist items of each owner step (settings, edited by the org admin only). An item is
--      keyed by a stable code and matched by transaction kind like the stage sets (operation / mode / transaction_type /
--      cargo_unit_type, NULL = any, the most specific active row of a code wins; hidden = true hides the code for that kind).
--      Each item holds 1..4 questions (answer kinds yes_no / office_client / original_telex), «done» and «stop» answers,
--      optional after / show_if chains, an optional depends_on another item's answer, red_after_days (default 3 in the seeds,
--      counted in Riyadh calendar days from the day the transaction reached the item's step), an optional receipt document
--      and an optional proof document kind (a non-voided document of that kind on the transaction completes the item).
--   2. public.tx_action_answers: one current answer per (transaction, item, question), written ONLY through
--      public.answer_tx_action (staff read through RLS; no INSERT / UPDATE / DELETE grant). Changing or clearing an answer
--      is audited (app.tg_audit); answers hanging on a changed one (after / depends_on) are cleared with it.
--      disbursement_id is reserved for the payments link of a later phase (nullable, no FK yet).
--   3. transactions.is_archive: server-set only (an API caller can neither set nor change it), true for every imported
--      transaction (import_run_id IS NOT NULL, backfilled). An archive transaction's incomplete items show
--      «غير موثّق — أرشيف» (status 'archive'), never late.
--   4. public.tx_actions(p_tx) (the checklist of one transaction, staff of its branch) and public.answer_tx_action(…)
--      (operations writers of its branch; idempotent with p_idem_key; a cancelled transaction is read-only).
--   5. seeds: import sea (9 items) and import air (7 items: no delivery-order link, no empty-return proof, the air waybill
--      without the telex question) for every existing org and, through trg_seed_tx_actions on organizations, for every new
--      org. Steps o_opdone / o_under_billing / o_collection have no manual items. Land / export: nothing seeded.
--   6. conversion (app.convert_keep_tables / app.convert_delete_tables re-created, lines changed are marked «SA»): the item
--      settings are kept, the answers are deleted with the transactions.
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, the seeds skip an org that has items, the backfill skips flagged rows).
--   tx_lifecycle / public_track / app.tg_transactions_li_guard are NOT re-created (the archive guard is its own trigger).
--   Down-path: DROP FUNCTION public.answer_tx_action(uuid, uuid, text, text, uuid, text, uuid), public.tx_actions(uuid) and the
--   app.tx_action* / app.seed_tx_stage_actions / app.tg_* helpers of this file; DROP TRIGGER trg_seed_tx_actions ON
--   public.organizations, trg_tx_archive ON public.transactions; DROP TABLE public.tx_action_answers, public.tx_stage_actions;
--   ALTER TABLE public.transactions DROP COLUMN is_archive; DELETE FROM public.status_labels WHERE domain = 'tx_action_answer';
--   re-create app.convert_keep_tables (20261210000100 body) and app.convert_delete_tables (20261206000100 body);
--   DELETE FROM public.schema_versions WHERE version = '20261216011100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261216010100')
     OR to_regprocedure('app.tx_steps_of(uuid)') IS NULL THEN
    RAISE EXCEPTION 'TX STAGE ACTIONS preflight: apply collection_stage (20261216010100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. answer kinds + their labels (status_labels, not hard-coded in the UI)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tx_action_answer_kinds() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT '{"yes_no": ["yes", "no"], "office_client": ["office", "client"], "original_telex": ["original", "telex"]}'::jsonb
$$;

INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('tx_action_answer', 'yes',      1, 'نعم',    'Yes',      false),
  ('tx_action_answer', 'no',       2, 'لا',     'No',       false),
  ('tx_action_answer', 'office',   3, 'المكتب', 'Office',   false),
  ('tx_action_answer', 'client',   4, 'العميل', 'Client',   false),
  ('tx_action_answer', 'original', 5, 'أصلية',  'Original', false),
  ('tx_action_answer', 'telex',    6, 'تلكس',   'Telex',    false)
ON CONFLICT (domain, code) DO NOTHING;

-- the questions of an item: a JSON array of 1..4 objects (0..4 on a hidden row)
--   {key, label_ar, label_en?, kind, done:[values], stop?:[values], after?:<earlier key>, show_if?:<value of it>, pay_link?:bool}
CREATE OR REPLACE FUNCTION app.tx_action_questions_ok(p_q jsonb, p_hidden boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_kinds jsonb := app.tx_action_answer_kinds();
  v_seen jsonb := '{}'::jsonb;   -- key → kind of the questions before
  q jsonb; v_vals jsonb; v jsonb; k text;
BEGIN
  IF p_q IS NULL OR jsonb_typeof(p_q) <> 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_q) > 4 OR (jsonb_array_length(p_q) < 1 AND NOT coalesce(p_hidden, false)) THEN RETURN false; END IF;
  FOR q IN SELECT e FROM jsonb_array_elements(p_q) e LOOP
    IF jsonb_typeof(q) <> 'object' THEN RETURN false; END IF;
    FOR k IN SELECT jsonb_object_keys(q) LOOP
      IF k NOT IN ('key','label_ar','label_en','kind','done','stop','after','show_if','pay_link') THEN RETURN false; END IF;
    END LOOP;
    IF jsonb_typeof(q -> 'key') IS DISTINCT FROM 'string' OR (q ->> 'key') !~ '^[a-z][a-z0-9_]{0,19}$' OR v_seen ? (q ->> 'key') THEN RETURN false; END IF;
    IF jsonb_typeof(q -> 'label_ar') IS DISTINCT FROM 'string' OR char_length(btrim(q ->> 'label_ar')) NOT BETWEEN 1 AND 120 THEN RETURN false; END IF;
    IF q ? 'label_en' AND jsonb_typeof(q -> 'label_en') <> 'null'
       AND (jsonb_typeof(q -> 'label_en') <> 'string' OR char_length(q ->> 'label_en') > 120) THEN RETURN false; END IF;
    IF jsonb_typeof(q -> 'kind') IS DISTINCT FROM 'string' OR NOT v_kinds ? (q ->> 'kind') THEN RETURN false; END IF;
    v_vals := v_kinds -> (q ->> 'kind');
    -- done: at least one legal value; stop: legal values, none of them in done
    IF jsonb_typeof(q -> 'done') IS DISTINCT FROM 'array' OR jsonb_array_length(q -> 'done') < 1 THEN RETURN false; END IF;
    FOR v IN SELECT e FROM jsonb_array_elements(q -> 'done') e LOOP
      IF jsonb_typeof(v) <> 'string' OR NOT v_vals ? (v #>> '{}') THEN RETURN false; END IF;
    END LOOP;
    IF q ? 'stop' AND jsonb_typeof(q -> 'stop') <> 'null' THEN
      IF jsonb_typeof(q -> 'stop') <> 'array' THEN RETURN false; END IF;
      FOR v IN SELECT e FROM jsonb_array_elements(q -> 'stop') e LOOP
        IF jsonb_typeof(v) <> 'string' OR NOT v_vals ? (v #>> '{}') OR (q -> 'done') ? (v #>> '{}') THEN RETURN false; END IF;
      END LOOP;
    END IF;
    -- after: an earlier key, with show_if = a legal value of that question; no show_if without after
    IF q ? 'after' AND jsonb_typeof(q -> 'after') <> 'null' THEN
      IF jsonb_typeof(q -> 'after') <> 'string' OR NOT v_seen ? (q ->> 'after') THEN RETURN false; END IF;
      IF jsonb_typeof(q -> 'show_if') IS DISTINCT FROM 'string'
         OR NOT (v_kinds -> (v_seen ->> (q ->> 'after'))) ? (q ->> 'show_if') THEN RETURN false; END IF;
    ELSIF q ? 'show_if' AND jsonb_typeof(q -> 'show_if') <> 'null' THEN
      RETURN false;
    END IF;
    IF q ? 'pay_link' AND jsonb_typeof(q -> 'pay_link') NOT IN ('boolean','null') THEN RETURN false; END IF;
    v_seen := v_seen || jsonb_build_object(q ->> 'key', q ->> 'kind');
  END LOOP;
  RETURN true;
END $$;

-- depends_on: NULL or {action:<another item code>, question:<key>, value:<answer value>}
CREATE OR REPLACE FUNCTION app.tx_action_depends_ok(p_d jsonb, p_code text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_d IS NULL OR jsonb_typeof(p_d) = 'null' OR (
    jsonb_typeof(p_d) = 'object'
    AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(p_d) k WHERE k NOT IN ('action','question','value'))
    AND jsonb_typeof(p_d -> 'action') = 'string' AND (p_d ->> 'action') ~ '^[a-z][a-z0-9_]{1,39}$'
    AND (p_d ->> 'action') IS DISTINCT FROM p_code
    AND jsonb_typeof(p_d -> 'question') = 'string' AND (p_d ->> 'question') ~ '^[a-z][a-z0-9_]{0,19}$'
    AND jsonb_typeof(p_d -> 'value') = 'string'
    AND EXISTS (SELECT 1 FROM jsonb_each(app.tx_action_answer_kinds()) x WHERE x.value ? (p_d ->> 'value')))
$$;

-- ---------------------------------------------------------------------
-- 2. the checklist items (settings)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tx_stage_actions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  code             text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),           -- stable item key (per-kind rows override it)
  step_code        text NOT NULL CHECK (step_code ~ '^[a-z][a-z0-9_]{1,39}$'),      -- owner step (o_new …); absent step = not shown
  operation        text CHECK (operation ~ '^[a-z][a-z0-9_]{1,29}$'),               -- NULL = any
  mode             text CHECK (mode ~ '^[a-z][a-z0-9_]{1,29}$'),                    -- NULL = any
  transaction_type text CHECK (transaction_type ~ '^[a-z][a-z0-9_]{1,29}$'),        -- NULL = any
  cargo_unit_type  text CHECK (cargo_unit_type ~ '^[a-z][a-z0-9_]{1,29}$'),         -- NULL = any
  label_ar         text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 120),
  label_en         text CHECK (char_length(label_en) <= 120),
  sort_order       int NOT NULL DEFAULT 10 CHECK (sort_order BETWEEN 1 AND 999),
  questions        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(questions) = 'array'),
  depends_on       jsonb,
  red_after_days   int CHECK (red_after_days BETWEEN 1 AND 90),                     -- NULL = never late
  allows_receipt   boolean NOT NULL DEFAULT false,
  receipt_kind     text CHECK (receipt_kind = ANY (app.document_kinds())),
  proof_kind       text CHECK (proof_kind = ANY (app.document_kinds())),
  hidden           boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  note             text CHECK (char_length(note) <= 500),
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.tx_stage_actions IS 'Owner stages phase 3 (20261216011100): checklist items «إجراءات» of an owner step, per org and transaction kind (NULL criteria = any; the most specific active row of a code wins; hidden hides the code). Answers in tx_action_answers.';
CREATE UNIQUE INDEX IF NOT EXISTS tx_stage_actions_kind_uidx ON public.tx_stage_actions
  (org_id, code, coalesce(operation, ''), coalesce(mode, ''), coalesce(transaction_type, ''), coalesce(cargo_unit_type, '')) WHERE is_active;
CREATE INDEX IF NOT EXISTS tx_stage_actions_org_idx ON public.tx_stage_actions (org_id, step_code, sort_order);

-- trims / lower-cases and validates (definer rights: the validators are not granted to the API roles)
CREATE OR REPLACE FUNCTION app.tg_tx_stage_actions_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.code := lower(btrim(NEW.code));
  NEW.step_code := lower(btrim(NEW.step_code));
  NEW.label_ar := btrim(NEW.label_ar);
  NEW.label_en := nullif(btrim(coalesce(NEW.label_en, '')), '');
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.operation := nullif(lower(btrim(coalesce(NEW.operation, ''))), '');
  NEW.mode := nullif(lower(btrim(coalesce(NEW.mode, ''))), '');
  NEW.transaction_type := nullif(lower(btrim(coalesce(NEW.transaction_type, ''))), '');
  NEW.cargo_unit_type := nullif(lower(btrim(coalesce(NEW.cargo_unit_type, ''))), '');
  IF jsonb_typeof(NEW.depends_on) = 'null' THEN NEW.depends_on := NULL; END IF;
  IF NOT app.tx_action_questions_ok(NEW.questions, NEW.hidden) THEN PERFORM app.fail('MRS_INVALID', 'questions'); END IF;
  IF NOT app.tx_action_depends_ok(NEW.depends_on, NEW.code) THEN PERFORM app.fail('MRS_INVALID', 'depends_on'); END IF;
  -- an active row may not drop a question key that another active item's depends_on names (for an overlapping kind):
  -- that item would vanish for good and its answers be pruned
  IF NEW.is_active AND NOT NEW.hidden AND EXISTS (
       SELECT 1 FROM public.tx_stage_actions d
        WHERE d.org_id = NEW.org_id AND d.is_active AND d.id <> NEW.id
          AND d.depends_on ->> 'action' = NEW.code
          AND (d.operation IS NULL OR NEW.operation IS NULL OR d.operation = NEW.operation)
          AND (d.mode IS NULL OR NEW.mode IS NULL OR d.mode = NEW.mode)
          AND (d.transaction_type IS NULL OR NEW.transaction_type IS NULL OR d.transaction_type = NEW.transaction_type)
          AND (d.cargo_unit_type IS NULL OR NEW.cargo_unit_type IS NULL OR d.cargo_unit_type = NEW.cargo_unit_type)
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.questions) e WHERE e ->> 'key' = d.depends_on ->> 'question')) THEN
    PERFORM app.fail('MRS_INVALID', 'questions');
  END IF;
  IF NEW.allows_receipt AND NEW.receipt_kind IS NULL THEN NEW.receipt_kind := 'other'; END IF;
  IF NOT NEW.allows_receipt THEN NEW.receipt_kind := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_norm ON public.tx_stage_actions;
CREATE TRIGGER trg_norm BEFORE INSERT OR UPDATE ON public.tx_stage_actions
  FOR EACH ROW EXECUTE FUNCTION app.tg_tx_stage_actions_before();

-- ---------------------------------------------------------------------
-- 3. the answers (business state; written only by public.answer_tx_action)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tx_action_answers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL,
  transaction_id   uuid NOT NULL,
  action_id        uuid NOT NULL,
  question_key     text NOT NULL CHECK (question_key ~ '^[a-z][a-z0-9_]{0,19}$'),
  value            text NOT NULL CHECK (value ~ '^[a-z][a-z0-9_]{0,29}$'),
  document_id      uuid,
  note             text CHECK (char_length(note) <= 500),
  source           text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','archive')),
  disbursement_id  uuid,                                   -- reserved: the payments link of a later phase (no FK yet)
  answered_by      uuid NOT NULL,
  answered_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions (id, org_id),
  FOREIGN KEY (action_id, org_id) REFERENCES public.tx_stage_actions (id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (document_id, org_id) REFERENCES public.documents (id, org_id),
  UNIQUE (transaction_id, action_id, question_key)
);
COMMENT ON TABLE public.tx_action_answers IS 'Owner stages phase 3 (20261216011100): the current answer of each checklist question of a transaction (history in audit_log). Written only through public.answer_tx_action.';
CREATE INDEX IF NOT EXISTS tx_action_answers_action_idx ON public.tx_action_answers (action_id);
CREATE INDEX IF NOT EXISTS tx_action_answers_org_idx ON public.tx_action_answers (org_id);

-- generic triggers, RLS, grants
DROP TRIGGER IF EXISTS trg_touch ON public.tx_stage_actions;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.tx_stage_actions FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
DROP TRIGGER IF EXISTS trg_stamp ON public.tx_stage_actions;
CREATE TRIGGER trg_stamp BEFORE INSERT ON public.tx_stage_actions FOR EACH ROW EXECUTE FUNCTION app.tg_stamp_creator();
DROP TRIGGER IF EXISTS trg_guard ON public.tx_stage_actions;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.tx_stage_actions
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'code', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_audit ON public.tx_stage_actions;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.tx_stage_actions FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
DROP TRIGGER IF EXISTS trg_guard ON public.tx_action_answers;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.tx_action_answers
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'action_id', 'question_key');
DROP TRIGGER IF EXISTS trg_audit ON public.tx_action_answers;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.tx_action_answers FOR EACH ROW EXECUTE FUNCTION app.tg_audit();

ALTER TABLE public.tx_stage_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tx_action_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tx_stage_actions FROM anon;
REVOKE ALL ON public.tx_action_answers FROM anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER, DELETE ON public.tx_stage_actions FROM authenticated;
REVOKE ALL ON public.tx_action_answers FROM authenticated;
SELECT app.drop_policies(t) FROM unnest(ARRAY['tx_stage_actions','tx_action_answers']) t;
-- items: staff read; the org admin edits directly (no DELETE: deactivate with is_active)
CREATE POLICY tx_stage_actions_select ON public.tx_stage_actions FOR SELECT TO authenticated USING (app.is_staff(org_id));
CREATE POLICY tx_stage_actions_insert ON public.tx_stage_actions FOR INSERT TO authenticated
  WITH CHECK (app.has_role(org_id, ARRAY['admin']));
CREATE POLICY tx_stage_actions_update ON public.tx_stage_actions FOR UPDATE TO authenticated
  USING (app.has_role(org_id, ARRAY['admin'])) WITH CHECK (app.has_role(org_id, ARRAY['admin']));
GRANT SELECT, INSERT, UPDATE ON public.tx_stage_actions TO authenticated;
-- answers: the staff of the transaction's branch read; nobody writes through the API
CREATE POLICY tx_action_answers_select ON public.tx_action_answers FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
GRANT SELECT ON public.tx_action_answers TO authenticated;

-- ---------------------------------------------------------------------
-- 4. transactions.is_archive (server-set only; true for every imported transaction)
-- ---------------------------------------------------------------------
ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS is_archive boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.transactions.is_archive IS 'Archive transaction (20261216011100): entered after the fact (import_run_id set, or the archive upload flow); its incomplete checklist items are «غير موثّق — أرشيف», never late. Server-set only.';

-- runs after trg_li_guard (name order), so import_run_id is already the server's value
CREATE OR REPLACE FUNCTION app.tg_transactions_archive_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF app.is_api_caller() THEN
    IF TG_OP = 'INSERT' THEN NEW.is_archive := false; ELSE NEW.is_archive := OLD.is_archive; END IF;
  END IF;
  IF NEW.import_run_id IS NOT NULL THEN NEW.is_archive := true; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_tx_archive ON public.transactions;
CREATE TRIGGER trg_tx_archive BEFORE INSERT OR UPDATE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION app.tg_transactions_archive_guard();

-- backfill: the imported transactions (updated_at is left alone: a derived flag is not a change for the staleness alerts)
DO $bf$
BEGIN
  IF EXISTS (SELECT 1 FROM public.transactions t WHERE t.import_run_id IS NOT NULL AND NOT t.is_archive) THEN
    ALTER TABLE public.transactions DISABLE TRIGGER trg_touch;
    UPDATE public.transactions t SET is_archive = true WHERE t.import_run_id IS NOT NULL AND NOT t.is_archive;
    ALTER TABLE public.transactions ENABLE TRIGGER trg_touch;
  END IF;
END $bf$;

-- ---------------------------------------------------------------------
-- 5. resolution and state of the items of one transaction
-- ---------------------------------------------------------------------
-- the item rows that apply (per code the most specific active row; hidden codes dropped)
CREATE OR REPLACE FUNCTION app.tx_actions_for(p_tx uuid) RETURNS SETOF public.tx_stage_actions
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.* FROM (
    SELECT DISTINCT ON (a.code) a.*
      FROM public.transactions t
      JOIN public.tx_stage_actions a ON a.org_id = t.org_id AND a.is_active
     WHERE t.id = p_tx
       AND (a.operation IS NULL OR a.operation = t.operation)
       AND (a.mode IS NULL OR a.mode = t.mode)
       AND (a.transaction_type IS NULL OR a.transaction_type = coalesce(t.transaction_type, 'normal'))
       AND (a.cargo_unit_type IS NULL OR a.cargo_unit_type = coalesce(t.cargo_unit_type, 'container'))
     ORDER BY a.code, ((a.operation IS NOT NULL)::int + (a.mode IS NOT NULL)::int + (a.transaction_type IS NOT NULL)::int
                       + (a.cargo_unit_type IS NOT NULL)::int) DESC, a.created_at, a.id
  ) r WHERE NOT r.hidden
$$;

-- the owner steps of the transaction with their state and the day they were reached (the tx_lifecycle rules)
CREATE OR REPLACE FUNCTION app.tx_action_steps(p_tx uuid)
RETURNS TABLE (code text, label_ar text, label_en text, sort_order int, state text, reached_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH t AS (
    SELECT x.id, x.cargo_unit_type, app.code_sort('operational_status', x.operational_status) AS cur
      FROM public.transactions x WHERE x.id = p_tx
  ), st AS (
    SELECT l.code, l.sort,
           CASE WHEN l.sort = t.cur THEN 'current'
                WHEN t.cargo_unit_type = 'roro' AND l.code IN ('appointment','empty_return') AND e.created_at IS NULL THEN 'skipped'
                WHEN l.sort < t.cur THEN 'done' ELSE 'todo' END AS state,
           e.created_at AS reached_at
      FROM t CROSS JOIN public.status_labels l
      LEFT JOIN LATERAL (SELECT x.created_at FROM public.transaction_events x
                          WHERE x.transaction_id = t.id AND x.event_type IN ('created','operational_status') AND x.to_status = l.code
                          ORDER BY x.created_at, x.id LIMIT 1) e ON true
     WHERE l.domain = 'operational_status'
  ), g AS (
    SELECT d.code, d.label_ar, d.label_en, d.sort_order,
           count(st.code) AS n,
           count(*) FILTER (WHERE st.state = 'current') AS n_cur,
           count(*) FILTER (WHERE st.state = 'done') AS n_done,
           count(*) FILTER (WHERE st.state = 'skipped') AS n_skip,
           min(st.reached_at) AS reached_at
      FROM app.tx_steps_of(p_tx) d LEFT JOIN st ON st.code = ANY (d.internal_codes)
     GROUP BY d.code, d.label_ar, d.label_en, d.sort_order
  )
  SELECT g.code, g.label_ar, g.label_en, g.sort_order,
         CASE WHEN g.n_cur > 0 THEN 'current'
              WHEN g.n = 0 THEN 'todo'
              WHEN g.n_skip = g.n THEN 'skipped'
              WHEN g.n_done > 0 AND g.n_done + g.n_skip = g.n THEN 'done'
              ELSE 'todo' END,
         g.reached_at
    FROM g
$$;

-- every applicable item of the transaction (also the ones hidden by depends_on: "visible": false), with its status:
--   done    every visible question answered with a «done» value, or a «stop» answer, or the proof document exists
--   todo    the item's step is not reached (todo / skipped)
--   archive an archive transaction, incomplete (never late)
--   late    reached, incomplete, red_after_days set and (Riyadh today − the day the step was reached) ≥ red_after_days
--   open    reached and incomplete (a cancelled transaction is never late)
-- depends_on reads only the visible answer on the row applied to this transaction for that code (an answer left on a
-- row that no longer applies, e.g. after a mode change or a replaced row, never unlocks an item)
CREATE OR REPLACE FUNCTION app.tx_action_eval(p_tx uuid, p_now timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions;
  v_kinds jsonb := app.tx_action_answer_kinds();
  v_today date := (p_now AT TIME ZONE 'Asia/Riyadh')::date;
  v_steps jsonb; v_step jsonb;
  v_rows public.tx_stage_actions[]; v_n_rows int; i int;
  v_chosen jsonb := '{}'::jsonb;   -- code -> the applied row id
  v_qstate jsonb := '{}'::jsonb;   -- code -> {key: value} of the visible answered questions (evaluated items only)
  v_res jsonb := '{}'::jsonb;      -- position -> item json
  v_progress boolean; v_force boolean := false; v_dep text;
  a public.tx_stage_actions;
  q jsonb; v_ans jsonb; v_vis jsonb; v_qs jsonb; v_opts jsonb; v_aj jsonb; v_shown jsonb;
  v_visible boolean; v_item_vis boolean; v_stop boolean; v_n int; v_ok int; v_av text;
  v_proof uuid; v_status text; v_done_by text; v_days int; v_base timestamptz;
BEGIN
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx;
  IF v_tx.id IS NULL THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_object_agg(s.code, jsonb_build_object('state', s.state, 'reached_at', s.reached_at, 'sort', s.sort_order)), '{}'::jsonb)
    INTO v_steps FROM app.tx_action_steps(p_tx) s;
  -- the applied rows whose step is in the transaction's stage set, in display order
  SELECT coalesce(array_agg(x ORDER BY (v_steps -> x.step_code ->> 'sort')::int NULLS LAST, x.sort_order, x.code), '{}')
    INTO v_rows FROM app.tx_actions_for(p_tx) x WHERE v_steps ? x.step_code;
  v_n_rows := coalesce(array_length(v_rows, 1), 0);
  FOR i IN 1 .. v_n_rows LOOP
    v_chosen := v_chosen || jsonb_build_object(v_rows[i].code, v_rows[i].id);
  END LOOP;
  -- items are evaluated once the item they depend on is evaluated (passes until no progress; a cycle or a
  -- missing parent leaves the item hidden), so depends_on reads the applied row's visible answer only
  LOOP
    v_progress := false;
    FOR i IN 1 .. v_n_rows LOOP
      CONTINUE WHEN v_res ? i::text;
      a := v_rows[i];
      v_dep := a.depends_on ->> 'action';
      IF a.depends_on IS NULL THEN
        v_item_vis := true;
      ELSIF NOT v_chosen ? v_dep THEN
        v_item_vis := false;
      ELSIF v_qstate ? v_dep THEN
        v_item_vis := coalesce((v_qstate -> v_dep ->> (a.depends_on ->> 'question')) = (a.depends_on ->> 'value'), false);
      ELSIF v_force THEN
        v_item_vis := false;
      ELSE
        CONTINUE;
      END IF;
      v_step := v_steps -> a.step_code;
      SELECT coalesce(jsonb_object_agg(x.question_key, jsonb_build_object(
               'value', x.value, 'label_ar', l.label_ar, 'label_en', l.label_en, 'by', x.answered_by, 'by_name', p.full_name,
               'at', x.answered_at, 'document_id', x.document_id, 'note', x.note, 'source', x.source)), '{}'::jsonb)
        INTO v_ans
        FROM public.tx_action_answers x
        LEFT JOIN public.profiles p ON p.id = x.answered_by
        LEFT JOIN public.status_labels l ON l.domain = 'tx_action_answer' AND l.code = x.value
       WHERE x.transaction_id = p_tx AND x.action_id = a.id;
      v_vis := '{}'::jsonb; v_qs := '[]'::jsonb; v_shown := '{}'::jsonb; v_n := 0; v_ok := 0; v_stop := false;
      FOR q IN SELECT e FROM jsonb_array_elements(a.questions) WITH ORDINALITY z(e, k) ORDER BY z.k LOOP
        v_visible := v_item_vis AND (nullif(q ->> 'after', '') IS NULL
                     OR (coalesce((v_vis ->> (q ->> 'after'))::boolean, false)
                         AND coalesce((v_ans -> (q ->> 'after') ->> 'value') = (q ->> 'show_if'), false)));
        v_vis := v_vis || jsonb_build_object(q ->> 'key', v_visible);
        v_av := v_ans -> (q ->> 'key') ->> 'value';
        IF v_visible THEN
          v_n := v_n + 1;
          IF v_av IS NOT NULL THEN v_shown := v_shown || jsonb_build_object(q ->> 'key', v_av); END IF;
          IF v_av IS NOT NULL AND (q -> 'done') ? v_av THEN v_ok := v_ok + 1; END IF;
          IF v_av IS NOT NULL AND coalesce(q -> 'stop', '[]'::jsonb) ? v_av THEN v_stop := true; END IF;
        END IF;
        SELECT coalesce(jsonb_agg(jsonb_build_object('value', o.v, 'label_ar', coalesce(l.label_ar, o.v), 'label_en', coalesce(l.label_en, o.v))
                                  ORDER BY o.k), '[]'::jsonb)
          INTO v_opts
          FROM jsonb_array_elements_text(v_kinds -> (q ->> 'kind')) WITH ORDINALITY o(v, k)
          LEFT JOIN public.status_labels l ON l.domain = 'tx_action_answer' AND l.code = o.v;
        v_aj := v_ans -> (q ->> 'key');
        v_qs := v_qs || jsonb_build_array(jsonb_build_object(
          'key', q ->> 'key', 'label_ar', q ->> 'label_ar', 'label_en', q ->> 'label_en', 'kind', q ->> 'kind',
          'options', v_opts, 'done', q -> 'done', 'stop', coalesce(q -> 'stop', '[]'::jsonb),
          'after', q ->> 'after', 'show_if', q ->> 'show_if', 'pay_link', coalesce((q ->> 'pay_link')::boolean, false),
          'visible', v_visible, 'answer', v_aj));
      END LOOP;
      v_qstate := v_qstate || jsonb_build_object(a.code, v_shown);
      v_proof := NULL;
      IF a.proof_kind IS NOT NULL THEN
        SELECT d.id INTO v_proof FROM public.documents d
         WHERE d.transaction_id = p_tx AND d.org_id = v_tx.org_id AND d.voided_at IS NULL
           AND coalesce(d.classification, d.kind) = a.proof_kind
         ORDER BY d.uploaded_at, d.id LIMIT 1;
      END IF;
      v_done_by := CASE WHEN v_proof IS NOT NULL THEN 'document' WHEN v_stop THEN 'stop'
                        WHEN v_n > 0 AND v_ok = v_n THEN 'answers' END;
      v_base := coalesce((v_step ->> 'reached_at')::timestamptz,
                         CASE WHEN v_step ->> 'state' = 'current' THEN v_tx.status_changed_at END, v_tx.created_at);
      v_days := v_today - (v_base AT TIME ZONE 'Asia/Riyadh')::date;
      v_status := CASE WHEN v_done_by IS NOT NULL THEN 'done'
                       WHEN v_step ->> 'state' IN ('todo','skipped') THEN 'todo'
                       WHEN v_tx.is_archive THEN 'archive'
                       WHEN v_tx.cancelled_at IS NULL AND a.red_after_days IS NOT NULL AND v_days >= a.red_after_days THEN 'late'
                       ELSE 'open' END;
      v_res := v_res || jsonb_build_object(i::text, jsonb_build_object(
        'action_id', a.id, 'code', a.code, 'step_code', a.step_code, 'step_state', v_step ->> 'state',
        'label_ar', a.label_ar, 'label_en', a.label_en, 'sort', a.sort_order, 'note', a.note,
        'red_after_days', a.red_after_days, 'allows_receipt', a.allows_receipt, 'receipt_kind', a.receipt_kind,
        'proof_kind', a.proof_kind, 'visible', v_item_vis,
        'status', v_status, 'done_by', v_done_by,
        'days_open', CASE WHEN v_status IN ('open','late') THEN v_days END,
        'proof_document_id', v_proof, 'questions', v_qs));
      v_progress := true;
    END LOOP;
    EXIT WHEN (SELECT count(*) FROM jsonb_object_keys(v_res)) >= v_n_rows;
    IF NOT v_progress THEN v_force := true; END IF;
  END LOOP;
  RETURN (SELECT coalesce(jsonb_agg(v_res -> g::text ORDER BY g), '[]'::jsonb) FROM generate_series(1, v_n_rows) g);
END $$;

-- the whole checklist of a transaction (the shape of public.tx_actions)
CREATE OR REPLACE FUNCTION app.tx_actions_json(p_tx uuid, p_now timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions; v_steps jsonb; v_items jsonb;
BEGIN
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx;
  IF v_tx.id IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', s.code, 'label_ar', s.label_ar, 'label_en', s.label_en, 'sort', s.sort_order,
                                               'state', s.state, 'reached_at', s.reached_at) ORDER BY s.sort_order, s.code), '[]'::jsonb)
    INTO v_steps FROM app.tx_action_steps(p_tx) s;
  SELECT coalesce(jsonb_agg(e - 'visible' ORDER BY i), '[]'::jsonb) INTO v_items
    FROM jsonb_array_elements(app.tx_action_eval(p_tx, p_now)) WITH ORDINALITY z(e, i)
   WHERE (e ->> 'visible')::boolean;
  RETURN jsonb_build_object(
    'transaction_id', v_tx.id, 'is_archive', v_tx.is_archive, 'cancelled', v_tx.cancelled_at IS NOT NULL,
    'can_answer', v_tx.cancelled_at IS NULL AND app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.ops_writer_roles()),
    'today', (p_now AT TIME ZONE 'Asia/Riyadh')::date,
    'steps', v_steps, 'items', v_items);
END $$;

-- clears the answers that hang on a changed one: a question no longer shown (after / show_if) or an item hidden by
-- depends_on (repeated until nothing changes); items that no longer apply to the transaction are left alone
CREATE OR REPLACE FUNCTION app.tx_action_prune(p_tx uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_items jsonb; v_n int; v_total int := 0; i int := 0;
BEGIN
  LOOP
    i := i + 1;
    v_items := app.tx_action_eval(p_tx, now());
    DELETE FROM public.tx_action_answers x
     WHERE x.transaction_id = p_tx
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) it WHERE it ->> 'action_id' = x.action_id::text)
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) it, jsonb_array_elements(it -> 'questions') qq
                        WHERE it ->> 'action_id' = x.action_id::text AND qq ->> 'key' = x.question_key
                          AND (qq ->> 'visible')::boolean);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_total := v_total + v_n;
    EXIT WHEN v_n = 0 OR i >= 10;
  END LOOP;
  RETURN v_total;
END $$;

-- ---------------------------------------------------------------------
-- 6. the RPCs
-- ---------------------------------------------------------------------
-- the checklist of one transaction → {transaction_id, is_archive, cancelled, can_answer, today, steps:[…], items:[…]}
CREATE OR REPLACE FUNCTION public.tx_actions(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_tx IS NULL OR NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = p_tx)
     OR NOT app.has_tx_role(p_tx, app.staff_roles()) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'transaction');
  END IF;
  RETURN app.tx_actions_json(p_tx, now());
END $$;

-- one answer (p_value NULL = clear it) → the tx_actions shape + item (the answered item, NULL if no longer shown) + cleared
CREATE OR REPLACE FUNCTION public.answer_tx_action(
  p_tx uuid, p_action uuid, p_question text, p_value text DEFAULT NULL, p_document_id uuid DEFAULT NULL,
  p_note text DEFAULT NULL, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions;
  v_value text := nullif(lower(btrim(coalesce(p_value, ''))), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_key text := btrim(coalesce(p_question, ''));
  v_replay jsonb; v_item jsonb; v_q jsonb; v_res jsonb; v_cleared int := 0; v_n int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx FOR UPDATE;
  IF v_tx.id IS NULL OR NOT app.has_tx_role(v_tx.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.ops_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF v_tx.cancelled_at IS NOT NULL THEN PERFORM app.fail('MRS_FORBIDDEN', 'cancelled'); END IF;
  v_replay := app.idem_begin('answer_tx_action', p_idem_key,
    jsonb_build_object('transaction_id', p_tx, 'action_id', p_action, 'question', p_question, 'value', p_value,
                       'document_id', p_document_id, 'note', p_note), v_tx.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF char_length(v_note) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'note'); END IF;
  -- the item must apply to the transaction and be shown; the question must exist
  SELECT e INTO v_item FROM jsonb_array_elements(app.tx_action_eval(p_tx, now())) e
   WHERE e ->> 'action_id' = p_action::text AND (e ->> 'visible')::boolean;
  IF v_item IS NULL THEN PERFORM app.fail('MRS_INVALID', 'action'); END IF;
  SELECT e INTO v_q FROM jsonb_array_elements(v_item -> 'questions') e WHERE e ->> 'key' = v_key;
  IF v_q IS NULL THEN PERFORM app.fail('MRS_INVALID', 'question'); END IF;
  IF v_value IS NULL THEN
    DELETE FROM public.tx_action_answers x WHERE x.transaction_id = p_tx AND x.action_id = p_action AND x.question_key = v_key;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_cleared := v_n;
  ELSE
    IF NOT (v_q ->> 'visible')::boolean THEN PERFORM app.fail('MRS_INVALID', 'question'); END IF;
    IF NOT (app.tx_action_answer_kinds() -> (v_q ->> 'kind')) ? v_value THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
    IF p_document_id IS NOT NULL AND (NOT (v_item ->> 'allows_receipt')::boolean OR NOT EXISTS (
         SELECT 1 FROM public.documents d WHERE d.id = p_document_id AND d.org_id = v_tx.org_id AND d.transaction_id = p_tx
            AND d.voided_at IS NULL)) THEN
      PERFORM app.fail('MRS_INVALID', 'document');
    END IF;
    INSERT INTO public.tx_action_answers AS x (org_id, transaction_id, action_id, question_key, value, document_id, note, source, answered_by)
    VALUES (v_tx.org_id, p_tx, p_action, v_key, v_value, p_document_id, v_note, 'staff', auth.uid())
    ON CONFLICT (transaction_id, action_id, question_key) DO UPDATE
      SET value = EXCLUDED.value, document_id = coalesce(EXCLUDED.document_id, x.document_id), note = coalesce(EXCLUDED.note, x.note),
          source = 'staff', answered_by = EXCLUDED.answered_by, answered_at = now();
  END IF;
  v_cleared := v_cleared + app.tx_action_prune(p_tx);
  v_res := app.tx_actions_json(p_tx, now());
  SELECT e INTO v_item FROM jsonb_array_elements(v_res -> 'items') e WHERE e ->> 'action_id' = p_action::text;
  v_res := v_res || jsonb_build_object('item', v_item, 'cleared', v_cleared);
  RETURN app.idem_finish('answer_tx_action', p_idem_key, v_res);
END $$;

-- ---------------------------------------------------------------------
-- 7. seeds (import sea / import air) for every org, now and when an org is created
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.seed_tx_stage_actions(p_org uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_n int;
  -- shared question sets
  q_paid jsonb := '[
    {"key": "requested", "label_ar": "هل طُلبت الفاتورة؟", "label_en": "Invoice requested?", "kind": "yes_no", "done": ["yes"]},
    {"key": "paid", "label_ar": "هل سُدّدت؟", "label_en": "Paid?", "kind": "yes_no", "done": ["yes"], "after": "requested", "show_if": "yes"},
    {"key": "payer", "label_ar": "من سدّد؟", "label_en": "Who paid?", "kind": "office_client", "done": ["office", "client"], "after": "paid", "show_if": "yes", "pay_link": true}
  ]';
BEGIN
  IF p_org IS NULL OR EXISTS (SELECT 1 FROM public.tx_stage_actions a WHERE a.org_id = p_org) THEN RETURN 0; END IF;
  INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, cargo_unit_type, label_ar, label_en, sort_order,
                                       questions, depends_on, red_after_days, allows_receipt, receipt_kind, proof_kind)
  SELECT p_org, v.code, v.step, 'import', v.mode, v.cut, v.lar, v.len, v.srt, v.qs::jsonb, v.dep::jsonb, 3, v.rcpt, v.rkind, v.proof
    FROM (VALUES
      -- import sea
      ('bl_release', 'o_new', 'sea', NULL, 'البوليصة', 'Bill of lading', 10,
       '[{"key": "type", "label_ar": "نوع البوليصة", "label_en": "B/L type", "kind": "original_telex", "done": ["original", "telex"]},
         {"key": "arrived", "label_ar": "هل وصلت البوليصة؟", "label_en": "Has the B/L arrived?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL),
      ('do_invoice', 'o_new', 'sea', NULL, 'فاتورة إذن التسليم', 'Delivery order invoice', 20, q_paid::text, NULL, true, 'operator_invoice', 'delivery_order'),
      ('do_bl_link', 'o_new', 'sea', NULL, 'ربط إذن التسليم بالبوليصة', 'Link the delivery order to the B/L', 30,
       '[{"key": "requested", "label_ar": "هل طُلب الربط؟", "label_en": "Link requested?", "kind": "yes_no", "done": ["yes"]},
         {"key": "linked", "label_ar": "هل تم الربط؟", "label_en": "Linked?", "kind": "yes_no", "done": ["yes"], "after": "requested", "show_if": "yes"}]',
       NULL, false, NULL, NULL),
      ('port_invoice', 'o_active', 'sea', NULL, 'فاتورة الموانئ', 'Ports invoice', 10, q_paid::text, NULL, true, 'operator_invoice', NULL),
      ('discharge_invoice', 'o_active', 'sea', NULL, 'فاتورة التفريغ', 'Discharge invoice', 20,
       '[{"key": "requested", "label_ar": "هل طُلبت الفاتورة؟", "label_en": "Invoice requested?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL),
      ('extension_invoice', 'o_active', 'sea', NULL, 'فاتورة التمديد', 'Extension invoice', 30,
       '[{"key": "exists", "label_ar": "هل يوجد تمديد؟", "label_en": "Is there an extension?", "kind": "yes_no", "done": ["yes"], "stop": ["no"]},
         {"key": "paid", "label_ar": "هل سُدّدت؟", "label_en": "Paid?", "kind": "yes_no", "done": ["yes"], "after": "exists", "show_if": "yes"},
         {"key": "payer", "label_ar": "من سدّد؟", "label_en": "Who paid?", "kind": "office_client", "done": ["office", "client"], "after": "paid", "show_if": "yes", "pay_link": true}]',
       NULL, true, 'operator_invoice', NULL),
      ('agent_reply', 'o_active', 'sea', NULL, 'رد الوكيل بعد سداد التمديد', 'Agent reply after the extension payment', 40,
       '[{"key": "arrived", "label_ar": "هل وصل رد الوكيل؟", "label_en": "Has the agent replied?", "kind": "yes_no", "done": ["yes"]}]',
       '{"action": "extension_invoice", "question": "paid", "value": "yes"}', false, NULL, NULL),
      ('empty_proof', 'o_empty', 'sea', 'container', 'إثبات تسليم الفارغ', 'Empty return proof', 10,
       '[{"key": "requested", "label_ar": "هل طُلب الإثبات؟", "label_en": "Proof requested?", "kind": "yes_no", "done": ["yes"]},
         {"key": "arrived", "label_ar": "هل وصل الإثبات؟", "label_en": "Proof received?", "kind": "yes_no", "done": ["yes"], "after": "requested", "show_if": "yes"}]',
       NULL, true, 'empty_return_receipt', 'empty_return_receipt'),
      ('send_bundle', 'o_billed', 'sea', NULL, 'دمج الملف وإرساله للعميل', 'Merge the file and send it to the client', 10,
       '[{"key": "merged", "label_ar": "هل دُمج الملف؟", "label_en": "File merged?", "kind": "yes_no", "done": ["yes"]},
         {"key": "sent", "label_ar": "هل أُرسل للعميل؟", "label_en": "Sent to the client?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL),
      -- import air: no delivery-order link, no empty-return proof; the air waybill has no telex question
      ('bl_release', 'o_new', 'air', NULL, 'البوليصة الجوية', 'Air waybill', 10,
       '[{"key": "arrived", "label_ar": "هل وصلت البوليصة الجوية؟", "label_en": "Has the air waybill arrived?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL),
      ('do_invoice', 'o_new', 'air', NULL, 'فاتورة إذن التسليم', 'Delivery order invoice', 20, q_paid::text, NULL, true, 'operator_invoice', 'delivery_order'),
      ('port_invoice', 'o_active', 'air', NULL, 'فاتورة الموانئ', 'Ports invoice', 10, q_paid::text, NULL, true, 'operator_invoice', NULL),
      ('discharge_invoice', 'o_active', 'air', NULL, 'فاتورة التفريغ', 'Discharge invoice', 20,
       '[{"key": "requested", "label_ar": "هل طُلبت الفاتورة؟", "label_en": "Invoice requested?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL),
      ('extension_invoice', 'o_active', 'air', NULL, 'فاتورة التمديد', 'Extension invoice', 30,
       '[{"key": "exists", "label_ar": "هل يوجد تمديد؟", "label_en": "Is there an extension?", "kind": "yes_no", "done": ["yes"], "stop": ["no"]},
         {"key": "paid", "label_ar": "هل سُدّدت؟", "label_en": "Paid?", "kind": "yes_no", "done": ["yes"], "after": "exists", "show_if": "yes"},
         {"key": "payer", "label_ar": "من سدّد؟", "label_en": "Who paid?", "kind": "office_client", "done": ["office", "client"], "after": "paid", "show_if": "yes", "pay_link": true}]',
       NULL, true, 'operator_invoice', NULL),
      ('agent_reply', 'o_active', 'air', NULL, 'رد الوكيل بعد سداد التمديد', 'Agent reply after the extension payment', 40,
       '[{"key": "arrived", "label_ar": "هل وصل رد الوكيل؟", "label_en": "Has the agent replied?", "kind": "yes_no", "done": ["yes"]}]',
       '{"action": "extension_invoice", "question": "paid", "value": "yes"}', false, NULL, NULL),
      ('send_bundle', 'o_billed', 'air', NULL, 'دمج الملف وإرساله للعميل', 'Merge the file and send it to the client', 10,
       '[{"key": "merged", "label_ar": "هل دُمج الملف؟", "label_en": "File merged?", "kind": "yes_no", "done": ["yes"]},
         {"key": "sent", "label_ar": "هل أُرسل للعميل؟", "label_en": "Sent to the client?", "kind": "yes_no", "done": ["yes"]}]',
       NULL, false, NULL, NULL)
    ) AS v(code, step, mode, cut, lar, len, srt, qs, dep, rcpt, rkind, proof);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- a new org gets the items once (every creation path: platform_create_org, the signup approval, seeds)
CREATE OR REPLACE FUNCTION app.tg_org_seed_tx_actions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.seed_tx_stage_actions(NEW.id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_seed_tx_actions ON public.organizations;
CREATE TRIGGER trg_seed_tx_actions AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION app.tg_org_seed_tx_actions();

-- existing orgs get the items once (an org that already has items is left alone)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT o.id FROM public.organizations o ORDER BY o.created_at, o.id LOOP
    PERFORM app.seed_tx_stage_actions(r.id);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 8. conversion: the item settings are kept, the answers deleted with the transactions
-- ---------------------------------------------------------------------
-- from 20261210000100_org_served_ports.sql (latest), lines changed are marked «SA»
CREATE OR REPLACE FUNCTION app.convert_keep_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    'public.branches', 'public.memberships', 'public.org_counters', 'public.org_usage_counters',
    'public.msg_channels', 'public.msg_settings', 'public.msg_auto_reply_policies', 'public.msg_templates',
    'public.msg_instructions', 'public.daftra_connections', 'public.daftra_item_links', 'public.document_requirements',
    'public.org_subscriptions', 'public.subscription_events', 'app.ai_settings',
    'public.org_service_items',                                                                         -- LEGACY
    'public.tx_stage_sets', 'public.tx_stage_steps',                                                    -- owner stages
    'public.storage_gate_ports',                                                                        -- storage gate (20261206000100)
    'app.ai_provider_keys',                                                                            -- AI keys (20261209000100): configuration, kept
    'public.org_served_ports',                                                                          -- served ports (20261210000100): configuration, kept
    'public.tx_stage_actions',                                                                          -- SA checklist items (20261216011100): configuration, kept
    -- append-only / log tables
    'public.audit_log', 'public.report_exports', 'app.ai_usage', 'public.operational_alert_runs', 'public.client_errors'
  ]::text[]
$$;

-- from 20261206000100_storage_gate.sql (latest), lines changed are marked «SA»
CREATE OR REPLACE FUNCTION app.convert_delete_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    -- intake / clients / access
    'public.service_requests', 'public.clients', 'public.client_aliases', 'public.client_users', 'public.invitations',
    'public.idempotency_keys', 'public.import_batches', 'public.import_rows', 'public.contact_messages',
    -- operations
    'public.tx_storage_overrides', 'public.container_storage',                                                    -- SG (20261206000100)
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
-- 9. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the conversion lists' privileges,
--    restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tx_action_questions_ok(jsonb, boolean), app.tx_action_depends_ok(jsonb, text),
  app.tg_tx_stage_actions_before(), app.tg_transactions_archive_guard(), app.tx_actions_for(uuid), app.tx_action_steps(uuid),
  app.tx_action_eval(uuid, timestamptz), app.tx_actions_json(uuid, timestamptz), app.tx_action_prune(uuid),
  app.seed_tx_stage_actions(uuid), app.tg_org_seed_tx_actions() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION app.tx_action_answer_kinds() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION app.convert_keep_tables(), app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tx_actions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tx_actions(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.answer_tx_action(uuid, uuid, text, text, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.answer_tx_action(uuid, uuid, text, text, uuid, text, uuid) TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216011100', 'tx_stage_actions')
ON CONFLICT (version) DO NOTHING;
