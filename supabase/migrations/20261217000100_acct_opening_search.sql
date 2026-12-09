-- =====================================================================
-- 20261217000100_acct_opening_search — the owner's new transaction flow, phase 4 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §«فاتورة التخليص», decisions approved by the owner on 2026-12-09): the automatic clearance draft is opened only when the
-- transaction becomes «نشطة», and only after a READ-ONLY search of the accounting program proved there is no invoice yet
-- (never a duplicate invoice); the program's display name comes from the connection setting
--   1. daftra_connections: provider ('daftra'), provider_label (display name, NULL = the i18n name), opening_mode
--      ('off' | 'search_only' | 'on', DEFAULT 'off'; every existing row is left at 'off'), legacy_ref_prefix (the old
--      system's invoice reference prefix: data, never seeded), opening_date_window_days (0..60, DEFAULT 10),
--      ref_lookup_verified_at / _by (the G5 "none" proof, stamped only by the owner after a probe showing po_number kept).
--      auto_draft_on_declaration stays as the derived, compatible flag (= opening_mode 'on'; kept in sync by a
--      trigger). opening_mode changes only through set_daftra_write_policy (owner, reason, audited).
--   2. public.daftra_opening_searches: one row per opening search of a transaction (state machine below; at most ONE live
--      search per transaction: a partial unique index on searching / candidates / incomplete). RLS: finance readers of the
--      transaction, SELECT only; audited; deleted with the transactions by the conversion.
--      daftra_invoice_candidates: + source 'opening_search', + search_id. billing_review_items: + kind 'opening_check'
--      («تحقق من الفاتورة»: candidates / incomplete / failed / client conflict).
--   3. trigger point: app.opening_eligible(tx) = not cancelled, not a draft, not archive, stage >= customs_declaration, a live
--      declaration. A DEFERRED constraint trigger on transactions (operational_status / is_draft: the move to «نشطة», the
--      approval of a draft transaction) and the narrowed declaration trigger (INSERT / status / number) call
--      app.daftra_opening_try. Archive transactions never auto-open. Owner SQL / imports (no JWT) never search. Any error
--      becomes a review item and never undoes the declaration or the approval.
--   4. app.daftra_opening_try: never inserts the draft directly. It records a search and queues ONE read-only invoice_lookup
--      job (options {mode:'opening', search_id}); app.daftra_apply_lookup → app.daftra_apply_opening applies the owner's
--      decision table to the worker's result (contract below): exactly one step-1 (reference) hit with the linked client →
--      linked automatically; any other hit → yellow candidates for staff (step 2 B/L / container, step 3 client + date, two or
--      more hits); a step-1 hit of another client → blocked; an incomplete / failed search → no draft; nothing found by a
--      complete search → the draft (mode 'on') or a dry-run record (mode 'search_only'). invoicePush keeps its own reference
--      check as the second barrier. Drafts only: the request guard and app.daftra_setting_block are unchanged.
--   5. RPCs: opening_create_after_review (approver: every candidate rejected → the draft), stamp_daftra_ref_lookup_verified
--      (owner), tx_invoice_status_bulk (finance readers: green / yellow / grey per transaction for the archive queue);
--      set_daftra_write_policy (+ opening_mode), save_daftra_connection (+ provider, provider_label, legacy_ref_prefix,
--      opening_date_window_days), retry_daftra_opening (re-runs the search), confirm_invoice_link (body moved to
--      app.daftra_link_invoice, shared with the automatic link), tx_billing (+ the search state), app.bill_job_context
--      (+ the opening lookup context), app.bill_conn_json, public.daftra_complete_job (a transaction job locks its
--      transaction first: the staff RPCs' lock order).
--
--   WORKER CONTRACT, invoice_lookup with options.mode = 'opening' (GET only; the kind stays read-only):
--     context (app.bill_job_context): transaction {id, ref, client_external_id, declaration_nos[], bl_numbers[], containers[],
--       cargo_unit_type, legacy_ref, declaration_date 'YYYY-MM-DD'|null}; lookup {mode:'opening', number:null, search_id,
--       refs:[≤ 5 {ref, kind:'ref'|'legacy_ref'}] (the ref, the old system's reference, the refs of earlier opening drafts),
--       declaration_date, window_days, max_keys:5, ref_lookup_verified, refs_incomplete (text|null: step 1 must then report
--       complete:false)};
--       connection.policy.ref_lookup_verified (every job: findInvoiceByReference may accept "none" from a complete po_number
--       filter result only when true).
--     result (outcome 'ok', effects): {transaction_id, search_id (= options.search_id), invoices:[≤ 50 invoice rows as for the
--       other lookup modes + match:{step:1|2|3, by, matched, where?}], steps:{"1":{complete:boolean, hits?:int, error?:text},
--       "2":{…}, "3":{…}}}. step 1 by 'ref' | 'legacy_ref' (matched = the reference found, compared case- and
--       whitespace-insensitively with the ref of that kind in lookup.refs, else the result is invalid); step 2 by 'bl' |
--       'container' | 'declaration' (where 'custom_field' | 'notes' | 'line' | 'reference'); step 3 by 'client_date' (invoice date within
--       window_days of declaration_date, same client). One row per invoice (the lowest step). complete = false when the
--       step could not prove "none" (reference_lookup_incomplete, a read budget exhausted, an error): no draft is opened.
--     Any other outcome, or an invalid result, leaves the search 'failed' (no draft) once the job is failed / dead.
--   SEARCH STATES: searching → linked | candidates | incomplete | none_created | none_dry_run | blocked | failed | closed;
--     superseded (a retry replaced it). candidates → linked (confirm_invoice_link) | none_created (opening_create_after_review)
--     | closed (another final intent). failed → searching (retry_billing_job of its job).
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, ON CONFLICT). The literal old-system prefix is never written here.
--   Down-path: DROP FUNCTION public.opening_create_after_review(uuid, text, uuid), public.stamp_daftra_ref_lookup_verified(uuid,
--   boolean, text), public.tx_invoice_status_bulk(uuid[]) and the app.opening_* / app.daftra_apply_opening /
--   app.daftra_link_invoice / app.daftra_opening_create / app.tg_* helpers of this file; DROP TRIGGER trg_daftra_opening_tx ON
--   public.transactions, trg_opening_tx_cancel ON public.transactions, trg_opening_job ON public.billing_sync_jobs, trg_opening_intent ON public.billing_intents,
--   trg_opening_mode_sync ON public.daftra_connections; re-create trg_daftra_opening, app.tg_daftra_opening,
--   app.daftra_opening_try, app.daftra_apply_lookup, public.confirm_invoice_link, public.set_daftra_write_policy,
--   public.retry_daftra_opening, public.tx_billing, public.save_daftra_connection, public.daftra_complete_job,
--   app.bill_conn_json (20261123000100 bodies), app.bill_job_context (20261205000100 body), app.convert_delete_tables
--   (20261216011100 body); ALTER TABLE public.daftra_invoice_candidates DROP COLUMN search_id (+ the source / kind CHECKs of
--   20261123000100); DROP TABLE public.daftra_opening_searches; ALTER TABLE public.daftra_connections DROP COLUMN provider,
--   provider_label, opening_mode, legacy_ref_prefix, opening_date_window_days, ref_lookup_verified_at, ref_lookup_verified_by;
--   DELETE FROM public.status_labels WHERE domain IN ('daftra_opening_state','daftra_opening_mode','daftra_match_by') OR
--   (domain = 'bill_review_kind' AND code = 'opening_check'); DELETE FROM public.schema_versions WHERE version = '20261217000100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261216011100')
     OR to_regprocedure('app.daftra_opening_try(uuid,text)') IS NULL
     OR to_regprocedure('app.daftra_apply_lookup(public.billing_sync_jobs,jsonb)') IS NULL
     OR to_regprocedure('public.confirm_invoice_link(uuid,jsonb,uuid)') IS NULL THEN
    RAISE EXCEPTION 'ACCT OPENING SEARCH preflight: apply tx_stage_actions (20261216011100) and legacy_daftra (20261123000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. labels (internal; {acct} = the accounting program's display name, filled by the UI from provider_label)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('bill_review_kind', 'opening_check', 9, 'تحقق من الفاتورة', 'Check the invoice', false),
  ('daftra_opening_mode', 'off', 1, 'متوقف', 'Off', false),
  ('daftra_opening_mode', 'search_only', 2, 'بحث فقط (لا يُكتب شيء في {acct})', 'Search only (nothing is written to {acct})', false),
  ('daftra_opening_mode', 'on', 3, 'بحث ثم مسودة عند عدم وجود فاتورة', 'Search, then a draft when no invoice exists', false),
  ('daftra_opening_state', 'searching', 1, 'جارٍ البحث عن فاتورة في {acct}', 'Searching {acct} for an invoice', false),
  ('daftra_opening_state', 'linked', 2, 'مرتبطة بفاتورة في {acct}', 'Linked to an invoice in {acct}', false),
  ('daftra_opening_state', 'candidates', 3, 'تحقق من الفاتورة: فواتير محتملة تنتظر التأكيد', 'Check the invoice: possible invoices wait for a confirmation', false),
  ('daftra_opening_state', 'incomplete', 4, 'تحقق من الفاتورة: لم يكتمل البحث في {acct}', 'Check the invoice: the search in {acct} was incomplete', false),
  ('daftra_opening_state', 'none_created', 5, 'لا فاتورة سابقة؛ طُلبت مسودة في {acct}', 'No earlier invoice; a draft was requested in {acct}', false),
  ('daftra_opening_state', 'none_dry_run', 6, 'بحث فقط: لا فاتورة سابقة، ولم يُرسل شيء', 'Search only: no earlier invoice, nothing was sent', false),
  ('daftra_opening_state', 'blocked', 7, 'متوقف: فاتورة لعميل آخر أو مانع قبل الإنشاء', 'Stopped: an invoice of another client or a blocker before the create', false),
  ('daftra_opening_state', 'failed', 8, 'تعذر البحث في {acct}؛ تحقق من الفاتورة', 'The search in {acct} failed; check the invoice', false),
  ('daftra_opening_state', 'superseded', 9, 'استُبدل ببحث أحدث', 'Replaced by a newer search', false),
  ('daftra_opening_state', 'closed', 10, 'أُغلق: رُبطت فاتورة أو أُنشئت يدويًا', 'Closed: an invoice was linked or created by hand', false),
  ('daftra_match_by', 'ref', 1, 'بمرجع المعاملة', 'By the transaction reference', false),
  ('daftra_match_by', 'legacy_ref', 2, 'بمرجع النظام القديم', 'By the old system reference', false),
  ('daftra_match_by', 'bl', 3, 'برقم البوليصة', 'By the B/L number', false),
  ('daftra_match_by', 'container', 4, 'برقم الحاوية', 'By the container number', false),
  ('daftra_match_by', 'declaration', 5, 'برقم البيان', 'By the declaration number', false),
  ('daftra_match_by', 'client_date', 6, 'العميل وتاريخ قريب — اقتراح', 'Same client, nearby date — a suggestion', false)
ON CONFLICT (domain, code) DO UPDATE
  SET sort = EXCLUDED.sort, label_ar = EXCLUDED.label_ar, label_en = EXCLUDED.label_en, client_visible = EXCLUDED.client_visible;

-- ---------------------------------------------------------------------
-- 2. the connection: program name, opening mode, legacy reference prefix, date window, the reference "none" proof
-- ---------------------------------------------------------------------
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'daftra';
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS provider_label text;
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS opening_mode text NOT NULL DEFAULT 'off';
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS legacy_ref_prefix text;
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS opening_date_window_days int NOT NULL DEFAULT 10;
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS ref_lookup_verified_at timestamptz;
ALTER TABLE public.daftra_connections ADD COLUMN IF NOT EXISTS ref_lookup_verified_by uuid;
ALTER TABLE public.daftra_connections DROP CONSTRAINT IF EXISTS daftra_connections_acct_chk;
ALTER TABLE public.daftra_connections ADD CONSTRAINT daftra_connections_acct_chk CHECK (
  provider ~ '^[a-z0-9_]{2,30}$' AND char_length(provider_label) BETWEEN 1 AND 60
  AND opening_mode IN ('off','search_only','on') AND legacy_ref_prefix ~ '^[A-Z]{2,6}-$'
  AND opening_date_window_days BETWEEN 0 AND 60);
COMMENT ON COLUMN public.daftra_connections.opening_mode IS '20261217000100: the automatic clearance draft when a transaction becomes «نشطة»: off (default) | search_only (the read-only search, automatic link and candidates; nothing is written) | on (search, then the draft when a complete search found nothing). Owner only (set_daftra_write_policy, reason, audited). auto_draft_on_declaration = (opening_mode = ''on'').';
COMMENT ON COLUMN public.daftra_connections.legacy_ref_prefix IS '20261217000100: the old system''s invoice reference prefix (<PREFIX>-<legacy ref>), searched as step 1 next to the transaction ref. Data, never seeded.';
COMMENT ON COLUMN public.daftra_connections.ref_lookup_verified_at IS '20261217000100: set only by stamp_daftra_ref_lookup_verified (owner) after a probe showed that the account keeps po_number on the platform''s invoices; the worker may then accept "none" from a complete po_number filter result. Cleared when the account changes.';

-- every row that exists before this file stays OFF (the new trigger point differs from the declaration hook): the owner
-- turns the mode on explicitly; a re-run leaves rows already switched by the owner alone
UPDATE public.daftra_connections c SET auto_draft_on_declaration = false
 WHERE c.opening_mode = 'off' AND c.auto_draft_on_declaration;

-- the derived flag follows the mode (a write of the legacy flag alone maps to on / off)
CREATE OR REPLACE FUNCTION app.tg_daftra_conn_opening_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.opening_mode IS DISTINCT FROM 'off' THEN NEW.auto_draft_on_declaration := (NEW.opening_mode = 'on');
    ELSIF NEW.auto_draft_on_declaration THEN NEW.opening_mode := 'on';
    END IF;
  ELSIF NEW.opening_mode IS DISTINCT FROM OLD.opening_mode THEN
    NEW.auto_draft_on_declaration := (NEW.opening_mode = 'on');
  ELSIF NEW.auto_draft_on_declaration IS DISTINCT FROM OLD.auto_draft_on_declaration THEN
    NEW.opening_mode := CASE WHEN NEW.auto_draft_on_declaration THEN 'on' ELSE 'off' END;
  END IF;
  -- the reference "none" proof rests on the current probe evidence: it is dropped when the connection is switched off /
  -- disconnected, or when a later probe no longer shows po_number kept (the owner stamps again after a good probe)
  IF TG_OP = 'UPDATE' AND NEW.ref_lookup_verified_at IS NOT NULL
     AND (NEW.status IN ('not_connected','disabled')
          OR (NEW.capabilities IS DISTINCT FROM OLD.capabilities
              AND (coalesce(NEW.capabilities #>> '{invoices.search_by_reference,supported}', 'false') <> 'true'
                   OR coalesce(NEW.capabilities #>> '{invoices.search_by_reference,evidence}', '') !~* 'po_number kept'))) THEN
    NEW.ref_lookup_verified_at := NULL;
    NEW.ref_lookup_verified_by := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_opening_mode_sync ON public.daftra_connections;
CREATE TRIGGER trg_opening_mode_sync BEFORE INSERT OR UPDATE ON public.daftra_connections
  FOR EACH ROW EXECUTE FUNCTION app.tg_daftra_conn_opening_mode();
-- no CHECK on the pair: opening_mode is the source of truth of every phase-4 path (owner SQL with triggers off can only
-- leave the legacy flag behind, never the mode)

-- ---------------------------------------------------------------------
-- 3. the search record (one live search per transaction)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.daftra_opening_searches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL,
  transaction_id   uuid NOT NULL,
  job_id           uuid,
  source           text NOT NULL CHECK (source IN ('activation','declaration','retry','archive_finish')),
  mode_at_start    text NOT NULL CHECK (mode_at_start IN ('search_only','on')),
  state            text NOT NULL DEFAULT 'searching' CHECK (state IN ('searching','linked','candidates','incomplete','none_created',
                                                                      'none_dry_run','blocked','failed','superseded','closed')),
  refs             jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(refs) = 'array' AND jsonb_array_length(refs) <= 5),
  steps            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(steps) = 'object' AND octet_length(steps::text) <= 8192),
  decision         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(decision) = 'object' AND octet_length(decision::text) <= 8192),
  candidate_count  int NOT NULL DEFAULT 0 CHECK (candidate_count BETWEEN 0 AND 50),
  intent_id        uuid,
  requested_by     uuid,
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at       timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daftra_opening_searches_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id),
  CONSTRAINT daftra_opening_searches_job_fk FOREIGN KEY (job_id, org_id) REFERENCES public.billing_sync_jobs(id, org_id),
  CONSTRAINT daftra_opening_searches_intent_fk FOREIGN KEY (intent_id, org_id) REFERENCES public.billing_intents(id, org_id),
  CONSTRAINT daftra_opening_searches_decided_chk CHECK ((state = 'searching') = (decided_at IS NULL)),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.daftra_opening_searches IS '20261217000100: the read-only search of the accounting program that precedes the automatic clearance draft (one live search per transaction: searching / candidates / incomplete). Written only by app.daftra_opening_try / app.daftra_apply_opening / the staff RPCs; finance readers of the transaction read it.';
CREATE UNIQUE INDEX IF NOT EXISTS daftra_opening_searches_live_uidx ON public.daftra_opening_searches (transaction_id)
  WHERE state IN ('searching','candidates','incomplete');
CREATE INDEX IF NOT EXISTS daftra_opening_searches_tx_idx ON public.daftra_opening_searches (transaction_id, created_at DESC);
CREATE INDEX IF NOT EXISTS daftra_opening_searches_job_idx ON public.daftra_opening_searches (job_id);

DROP TRIGGER IF EXISTS trg_touch ON public.daftra_opening_searches;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.daftra_opening_searches FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
DROP TRIGGER IF EXISTS trg_audit ON public.daftra_opening_searches;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.daftra_opening_searches FOR EACH ROW EXECUTE FUNCTION app.tg_audit();

ALTER TABLE public.daftra_opening_searches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.daftra_opening_searches FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.daftra_opening_searches TO authenticated;
DROP POLICY IF EXISTS daftra_opening_searches_select ON public.daftra_opening_searches;
CREATE POLICY daftra_opening_searches_select ON public.daftra_opening_searches FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.fin_read_roles()));

-- candidates found by an opening search (match {step, by, matched, where, exact}); review items: «تحقق من الفاتورة»
ALTER TABLE public.daftra_invoice_candidates ADD COLUMN IF NOT EXISTS search_id uuid;
ALTER TABLE public.daftra_invoice_candidates DROP CONSTRAINT IF EXISTS daftra_invoice_candidates_search_fk;
ALTER TABLE public.daftra_invoice_candidates ADD CONSTRAINT daftra_invoice_candidates_search_fk
  FOREIGN KEY (search_id, org_id) REFERENCES public.daftra_opening_searches(id, org_id);
ALTER TABLE public.daftra_invoice_candidates DROP CONSTRAINT IF EXISTS daftra_invoice_candidates_source_check;
ALTER TABLE public.daftra_invoice_candidates ADD CONSTRAINT daftra_invoice_candidates_source_check
  CHECK (source IN ('lookup_number','lookup_composite','legacy_scan','opening_search'));
ALTER TABLE public.daftra_invoice_candidates DROP CONSTRAINT IF EXISTS daftra_invoice_candidates_search_chk;
ALTER TABLE public.daftra_invoice_candidates ADD CONSTRAINT daftra_invoice_candidates_search_chk
  CHECK ((source = 'opening_search') = (search_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS daftra_invoice_candidates_search_idx ON public.daftra_invoice_candidates (search_id) WHERE search_id IS NOT NULL;
ALTER TABLE public.billing_review_items DROP CONSTRAINT IF EXISTS billing_review_items_kind_check;
ALTER TABLE public.billing_review_items ADD CONSTRAINT billing_review_items_kind_check CHECK (kind IN
  ('late_charge','issued_mismatch','issued_cancelled','manual_in_daftra','date_mismatch','readback_mismatch','client_mismatch',
   'opening_blocked','opening_check'));

-- ---------------------------------------------------------------------
-- 4. helpers
-- ---------------------------------------------------------------------
-- the moment a transaction is «نشطة»: not cancelled, not a draft, not archive (p_archive: the future archive-finish RPC),
-- at customs_declaration or later, with a live declaration
CREATE OR REPLACE FUNCTION app.opening_eligible(p_tx uuid, p_archive boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT t.cancelled_at IS NULL AND NOT t.is_draft AND (NOT t.is_archive OR coalesce(p_archive, false))
       AND coalesce(app.code_sort('operational_status', t.operational_status), 0)
           >= app.code_sort('operational_status', 'customs_declaration')
       AND EXISTS (SELECT 1 FROM public.customs_declarations d
                    WHERE d.transaction_id = t.id AND d.status NOT IN ('cancelled','replaced'))
      FROM public.transactions t WHERE t.id = p_tx), false)
$$;

-- a reference compared case- and whitespace-insensitively
CREATE OR REPLACE FUNCTION app.opening_ref_norm(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT nullif(upper(regexp_replace(coalesce(p, ''), '\s+', '', 'g')), '')
$$;

-- the step-1 references of a transaction (≤ 5): its ref; the old system's reference (connection prefix + the legacy id of
-- the committed import row, as app.li_ref_txs reads it; transactions.legacy_ref when no import row exists); the references
-- of its earlier opening drafts (ref-R<n>: a draft still in the program after its intent was cancelled must be seen)
CREATE OR REPLACE FUNCTION app.opening_refs(p_tx uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH t AS (
    SELECT t.id, t.ref, c.legacy_ref_prefix pre,
           coalesce((SELECT nullif(btrim(o.normalized ->> 'legacy_id'), '')
                       FROM public.legacy_import_rows o JOIN public.legacy_import_runs ru ON ru.id = o.run_id
                      WHERE o.org_id = t.org_id AND o.target_id = t.id AND o.entity = 'transactions'
                        AND o.status = 'committed' AND ru.status = 'committed'
                      ORDER BY o.created_at DESC LIMIT 1),
                    nullif(btrim(coalesce(t.legacy_ref, '')), '')) lid
      FROM public.transactions t LEFT JOIN public.daftra_connections c ON c.org_id = t.org_id
     WHERE t.id = p_tx)
  SELECT jsonb_build_array(jsonb_build_object('ref', t.ref, 'kind', 'ref'))
         || CASE WHEN t.pre IS NOT NULL AND t.lid IS NOT NULL
                 THEN jsonb_build_array(jsonb_build_object('ref',
                        CASE WHEN upper(t.lid) LIKE t.pre || '%' THEN t.lid ELSE t.pre || t.lid END, 'kind', 'legacy_ref'))
                 ELSE '[]'::jsonb END
         || coalesce((SELECT jsonb_agg(jsonb_build_object('ref', x.r, 'kind', 'ref') ORDER BY x.rev DESC)
                        FROM (SELECT i.operational_ref r, max(i.revision) rev FROM public.billing_intents i
                               WHERE i.transaction_id = t.id AND i.origin = 'opening' AND i.operational_ref IS NOT NULL
                                 AND app.opening_ref_norm(i.operational_ref) IS DISTINCT FROM app.opening_ref_norm(t.ref)
                               GROUP BY i.operational_ref ORDER BY max(i.revision) DESC LIMIT 3) x), '[]'::jsonb)
    FROM t
$$;

-- the search as JSON (staff screens)
CREATE OR REPLACE FUNCTION app.opening_search_json(s public.daftra_opening_searches) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', s.id, 'state', s.state, 'source', s.source, 'mode_at_start', s.mode_at_start, 'refs', s.refs, 'steps', s.steps,
    'decision', s.decision, 'candidate_count', s.candidate_count, 'intent_id', s.intent_id, 'job_id', s.job_id,
    'job_status', (SELECT j.status FROM public.billing_sync_jobs j WHERE j.id = s.job_id),
    'created_at', s.created_at, 'decided_at', s.decided_at) END
$$;

-- closes the open «تحقق من الفاتورة» item of a transaction
CREATE OR REPLACE FUNCTION app.opening_check_resolve(p_tx uuid, p_resolution text, p_intent uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.billing_review_items r SET status = 'resolved', resolution = left(p_resolution, 40), resolved_intent_id = p_intent,
         resolved_by = auth.uid(), resolved_at = now()
   WHERE r.transaction_id = p_tx AND r.kind = 'opening_check' AND r.status = 'open' AND r.intent_id IS NULL AND r.charge_id IS NULL
$$;

-- ---------------------------------------------------------------------
-- 5. linking a found invoice (the body of confirm_invoice_link, shared with the automatic step-1 link)
-- ---------------------------------------------------------------------
-- links candidate p_cand to its transaction as a 'linked' intent (never edited by the platform: read-only pulls). The caller
-- holds the transaction lock and checked the roles / state. Raises MRS_DAFTRA_CLIENT_CONFLICT (another client),
-- MRS_REQUIRED client_link, MRS_INVALID external_id_taken / intent_taken. p_by NULL = the system (automatic link).
CREATE OR REPLACE FUNCTION app.daftra_link_invoice(p_cand uuid, p_note text, p_by uuid, p_auto boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.daftra_invoice_candidates; v_t public.transactions; v_cc text; v_other uuid; v_rev int; v_i public.billing_intents;
        v_cur text; v_job jsonb;
BEGIN
  SELECT * INTO v_c FROM public.daftra_invoice_candidates c WHERE c.id = p_cand FOR UPDATE;
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = v_c.transaction_id;
  -- the client is re-checked now (a link may have changed since the lookup)
  v_cc := app.daftra_client_check(v_t.id, v_c.remote_client_id);
  IF v_cc = 'conflict' THEN
    UPDATE public.daftra_invoice_candidates c SET state = 'blocked', client_check = 'conflict' WHERE c.id = v_c.id;
    PERFORM app.fail('MRS_DAFTRA_CLIENT_CONFLICT', 'client');
  END IF;
  IF v_cc = 'unlinked' THEN PERFORM app.fail('MRS_REQUIRED', 'client_link'); END IF;
  SELECT i.id INTO v_other FROM public.billing_intents i WHERE i.org_id = v_t.org_id AND i.external_invoice_id = v_c.external_invoice_id;
  IF v_other IS NOT NULL THEN PERFORM app.fin_fail('MRS_INVALID', 'external_id_taken', v_other::text); END IF;
  v_cur := coalesce(v_c.currency, 'SAR');
  SELECT i.id INTO v_other FROM public.billing_intents i WHERE i.transaction_id = v_t.id AND i.currency = v_cur AND i.purpose_key = 'F' AND i.status <> 'cancelled';
  IF v_other IS NOT NULL THEN PERFORM app.fin_fail('MRS_INVALID', 'intent_taken', v_other::text); END IF;
  SELECT count(*)::int + 1 INTO v_rev FROM public.billing_intents i WHERE i.transaction_id = v_t.id AND i.origin = 'linked';
  INSERT INTO public.billing_intents (org_id, transaction_id, client_id, purpose, purpose_key, currency, revision, operational_ref, origin,
    external_invoice_id, daftra_number, daftra_status, status, sync_state, remote_total, remote_client_id, invoice_date, note, created_by)
  VALUES (v_t.org_id, v_t.id, v_t.client_id, 'final', 'F', v_cur, v_rev, v_t.ref || '/L' || v_rev, 'linked',
    v_c.external_invoice_id, v_c.daftra_number, v_c.daftra_status, 'draft', 'synced', v_c.total, v_c.remote_client_id, v_c.invoice_date,
    left(coalesce(p_note, CASE WHEN p_auto THEN 'opening search: linked by reference ' ELSE 'linked Daftra invoice ' END
                          || coalesce(v_c.daftra_number, v_c.external_invoice_id)), 2000), p_by)
  RETURNING * INTO v_i;
  -- the found state: issued → issued (frozen, financial status / billed through the existing lifecycle), else a draft
  IF v_c.remote_state = 'issued' THEN
    PERFORM app.bill_mark_issued(v_i, jsonb_build_object('remote_totals', jsonb_build_object('total', v_c.total)));
  END IF;
  PERFORM app.bill_tx_financial(v_t.id);
  UPDATE public.daftra_invoice_candidates c SET state = 'linked', linked_intent_id = v_i.id, decided_by = p_by, decided_at = now(),
         note = p_note WHERE c.id = v_c.id;
  UPDATE public.daftra_invoice_candidates c SET state = 'superseded' WHERE c.transaction_id = v_t.id AND c.id <> v_c.id AND c.state IN ('open','review','blocked','partial');
  -- a read-only pull refreshes the full mirror (number, status, totals, payments)
  IF EXISTS (SELECT 1 FROM public.daftra_connections x WHERE x.org_id = v_t.org_id AND x.status = 'connected' AND x.sync_enabled) THEN
    v_job := app.bill_enqueue(v_t.org_id, 'invoice_pull', v_i.id, NULL, NULL, '{}'::jsonb, p_by);
  END IF;
  PERFORM app.bill_event(v_i.org_id, v_i.transaction_id, 'invoice_linked', 'billing_intent', v_i.id,
    jsonb_build_object('candidate_id', v_c.id, 'source', v_c.source, 'job_id', v_job -> 'id', 'auto', CASE WHEN p_auto THEN true END));
  RETURN jsonb_build_object('intent_id', v_i.id, 'job', v_job);
END $$;

-- the opening draft itself (the 20261123000100 create block): the blockers, then ONE intent (origin opening, ref = the
-- transaction ref, -R<n> after a cancelled opening) and its invoice_push job {opening:true}. Called only after a complete
-- search found nothing (mode 'on') or after staff rejected every candidate. Never raises for a business reason.
CREATE OR REPLACE FUNCTION app.daftra_opening_create(p_tx uuid, p_source text, p_search uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions; v_conn public.daftra_connections; v_d public.customs_declarations; v_c public.clients;
        v_l public.daftra_client_links; v_i public.billing_intents; v_rev int; v_ref text; v_block jsonb; v_job jsonb; v_reason text;
        v_det jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = p_tx FOR UPDATE;
  SELECT * INTO v_conn FROM public.daftra_connections c WHERE c.org_id = v_t.org_id;
  IF coalesce(v_conn.opening_mode, 'off') <> 'on' THEN RETURN jsonb_build_object('status', 'disabled'); END IF;
  SELECT * INTO v_i FROM public.billing_intents i
   WHERE i.transaction_id = v_t.id AND i.status <> 'cancelled' AND (i.origin = 'opening' OR i.purpose_key = 'F')
   ORDER BY (i.origin = 'opening') DESC, i.created_at LIMIT 1;
  IF v_i.id IS NOT NULL THEN RETURN jsonb_build_object('status', 'exists', 'intent_id', v_i.id); END IF;
  -- still «نشطة» now (a stage moved back, an archive flag, a cancellation while the search ran or candidates waited):
  -- nothing is opened (an archive transaction only through a search started by the archive finish)
  IF v_t.cancelled_at IS NULL AND NOT app.opening_eligible(v_t.id, p_source = 'archive_finish'
       OR EXISTS (SELECT 1 FROM public.daftra_opening_searches s WHERE s.id = p_search AND s.source = 'archive_finish')) THEN
    RETURN jsonb_build_object('status', 'blocked', 'reason', 'not_eligible');
  END IF;
  SELECT * INTO v_d FROM public.customs_declarations d
   WHERE d.transaction_id = v_t.id AND d.status NOT IN ('cancelled','replaced') ORDER BY d.created_at DESC, d.id DESC LIMIT 1;
  SELECT * INTO v_c FROM public.clients c WHERE c.id = v_t.client_id;
  SELECT * INTO v_l FROM public.daftra_client_links l WHERE l.org_id = v_t.org_id AND l.client_id = v_t.client_id AND l.status <> 'unlinked';
  v_reason := CASE WHEN v_t.cancelled_at IS NOT NULL THEN 'transaction'
                   WHEN v_d.id IS NULL THEN 'declaration_no'
                   WHEN NOT coalesce(v_c.is_active, false) THEN 'client_inactive'
                   WHEN v_l.id IS NULL OR v_l.status NOT IN ('linked','drift') OR v_l.external_id IS NULL THEN 'client_not_linked'
                   WHEN v_conn.status IS DISTINCT FROM 'connected' OR NOT v_conn.sync_enabled THEN 'not_connected' END;
  IF v_reason IS NULL THEN
    -- the gate of request_billing_push on a would-be intent (KSA account, mapped clearance product, required custom fields)
    v_i := NULL;
    v_i.id := '00000000-0000-0000-0000-000000000000'::uuid; v_i.org_id := v_t.org_id; v_i.transaction_id := v_t.id;
    v_i.client_id := v_t.client_id; v_i.origin := 'opening';
    v_block := app.daftra_push_block(v_i);
    IF v_block IS NOT NULL THEN
      v_reason := v_block ->> 'reason';
      v_det := jsonb_strip_nulls(jsonb_build_object('detail', v_block ->> 'detail', 'fields', v_block ->> 'hint'));
    END IF;
  END IF;
  IF v_reason IS NOT NULL THEN
    PERFORM app.daftra_review_open(v_t.org_id, v_t.id, NULL, 'opening_blocked',
      v_det || jsonb_strip_nulls(jsonb_build_object('reason', v_reason, 'source', p_source, 'declaration_id', v_d.id, 'search_id', p_search, 'at', now())));
    RETURN jsonb_build_object('status', 'blocked', 'reason', v_reason) || v_det;
  END IF;
  SELECT count(*)::int + 1 INTO v_rev FROM public.billing_intents i WHERE i.transaction_id = v_t.id AND i.origin = 'opening';
  v_ref := v_t.ref || CASE WHEN v_rev > 1 THEN '-R' || v_rev ELSE '' END;
  INSERT INTO public.billing_intents (org_id, transaction_id, client_id, purpose, purpose_key, currency, revision, operational_ref, origin, note, created_by)
  VALUES (v_t.org_id, v_t.id, v_t.client_id, 'final', 'F', 'SAR', v_rev, v_ref, 'opening', 'opening draft (' || p_source || ')', auth.uid())
  RETURNING * INTO v_i;
  v_job := app.bill_enqueue(v_i.org_id, 'invoice_push', v_i.id, NULL, NULL, jsonb_build_object('opening', true), auth.uid());
  UPDATE public.billing_intents i SET sync_state = 'pending' WHERE i.id = v_i.id;
  UPDATE public.billing_review_items r SET status = 'resolved', resolution = 'opening_requested', resolved_intent_id = v_i.id,
         resolved_by = auth.uid(), resolved_at = now()
   WHERE r.transaction_id = v_t.id AND r.kind = 'opening_blocked' AND r.status = 'open';
  PERFORM app.bill_event(v_i.org_id, v_i.transaction_id, 'opening_requested', 'billing_intent', v_i.id,
    jsonb_strip_nulls(jsonb_build_object('source', p_source, 'job_id', v_job -> 'id', 'declaration_id', v_d.id, 'search_id', p_search)));
  RETURN jsonb_build_object('status', 'queued', 'intent_id', v_i.id, 'job', v_job);
END $$;

-- ---------------------------------------------------------------------
-- 6. the opening request (20261123000100 body replaced): search first, never the draft directly
-- ---------------------------------------------------------------------
-- p_source 'activation' (the transaction became «نشطة») | 'declaration' (a declaration on an active transaction) |
-- 'retry' (staff: re-runs a decided / open search) | 'archive_finish' (the future archive RPC). → {status, …}:
--   disabled | skipped {reason} | exists {intent_id} | blocked {reason} | searching {search_id, job} |
--   <state of the live / last search> {search_id, existing:true}
-- A trigger source never re-runs a search that was already decided (only 'retry' does): one search per activation.
CREATE OR REPLACE FUNCTION app.daftra_opening_try(p_tx uuid, p_source text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions; v_conn public.daftra_connections; v_c public.clients; v_l public.daftra_client_links;
        v_i public.billing_intents; v_s public.daftra_opening_searches; v_mode text; v_reason text; v_job jsonb;
BEGIN
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = p_tx FOR UPDATE;
  IF v_t.id IS NULL OR v_t.cancelled_at IS NOT NULL THEN RETURN jsonb_build_object('status', 'skipped', 'reason', 'transaction'); END IF;
  SELECT * INTO v_conn FROM public.daftra_connections c WHERE c.org_id = v_t.org_id;
  v_mode := coalesce(v_conn.opening_mode, 'off');
  IF v_mode = 'off' THEN RETURN jsonb_build_object('status', 'disabled'); END IF;
  IF NOT app.opening_eligible(v_t.id, p_source = 'archive_finish') THEN
    RETURN jsonb_build_object('status', 'skipped', 'reason', 'not_eligible');
  END IF;
  -- one per transaction: an opening intent, or any live final intent, means there is nothing to open
  SELECT * INTO v_i FROM public.billing_intents i
   WHERE i.transaction_id = v_t.id AND i.status <> 'cancelled' AND (i.origin = 'opening' OR i.purpose_key = 'F')
   ORDER BY (i.origin = 'opening') DESC, i.created_at LIMIT 1;
  IF v_i.id IS NOT NULL THEN RETURN jsonb_build_object('status', 'exists', 'intent_id', v_i.id); END IF;
  -- the live search (one per transaction): returned as it is; a retry replaces a decided-but-open one (never a running one)
  SELECT * INTO v_s FROM public.daftra_opening_searches s
   WHERE s.transaction_id = v_t.id AND s.state IN ('searching','candidates','incomplete') FOR UPDATE;
  IF v_s.id IS NOT NULL THEN
    IF p_source <> 'retry' OR v_s.state = 'searching' THEN
      RETURN jsonb_build_object('status', v_s.state, 'search_id', v_s.id, 'existing', true);
    END IF;
    UPDATE public.daftra_opening_searches s SET state = 'superseded', decision = s.decision || jsonb_build_object('superseded_by', 'retry')
     WHERE s.id = v_s.id;
    UPDATE public.daftra_invoice_candidates c SET state = 'superseded'
     WHERE c.search_id = v_s.id AND c.state IN ('open','review','blocked','partial');
  ELSIF p_source IN ('activation','declaration') THEN
    SELECT * INTO v_s FROM public.daftra_opening_searches s
     WHERE s.transaction_id = v_t.id AND s.state <> 'superseded' ORDER BY s.created_at DESC, s.id DESC LIMIT 1;
    IF v_s.id IS NOT NULL THEN RETURN jsonb_build_object('status', v_s.state, 'search_id', v_s.id, 'existing', true); END IF;
  END IF;
  -- what the search itself needs: an active client linked to the accounting program, a connected org
  SELECT * INTO v_c FROM public.clients c WHERE c.id = v_t.client_id;
  SELECT * INTO v_l FROM public.daftra_client_links l WHERE l.org_id = v_t.org_id AND l.client_id = v_t.client_id AND l.status <> 'unlinked';
  v_reason := CASE WHEN NOT coalesce(v_c.is_active, false) THEN 'client_inactive'
                   WHEN v_l.id IS NULL OR v_l.status NOT IN ('linked','drift') OR v_l.external_id IS NULL THEN 'client_not_linked'
                   WHEN v_conn.status IS DISTINCT FROM 'connected' OR NOT v_conn.sync_enabled THEN 'not_connected' END;
  IF v_reason IS NOT NULL THEN
    PERFORM app.daftra_review_open(v_t.org_id, v_t.id, NULL, 'opening_blocked',
      jsonb_build_object('reason', v_reason, 'source', p_source, 'at', now()));
    RETURN jsonb_build_object('status', 'blocked', 'reason', v_reason);
  END IF;
  INSERT INTO public.daftra_opening_searches (org_id, transaction_id, source, mode_at_start, refs, requested_by)
  VALUES (v_t.org_id, v_t.id, p_source, v_mode, app.opening_refs(v_t.id), auth.uid())
  RETURNING * INTO v_s;
  -- its own job (the dedupe key names the search): a job of a replaced search is ignored when it completes
  v_job := app.daftra_enqueue(v_t.org_id, 'invoice_lookup', v_t.id, NULL, NULL, 'opening:' || v_s.id::text,
                              jsonb_build_object('mode', 'opening', 'search_id', v_s.id), auth.uid());
  UPDATE public.daftra_opening_searches s SET job_id = (v_job ->> 'id')::uuid WHERE s.id = v_s.id;
  UPDATE public.billing_review_items r SET status = 'resolved', resolution = 'search_requested', resolved_by = auth.uid(), resolved_at = now()
   WHERE r.transaction_id = v_t.id AND r.kind IN ('opening_blocked','opening_check') AND r.status = 'open' AND r.intent_id IS NULL AND r.charge_id IS NULL;
  PERFORM app.bill_event(v_t.org_id, v_t.id, 'opening_search', 'daftra_opening_search', v_s.id,
    jsonb_build_object('source', p_source, 'mode', v_mode, 'job_id', v_job -> 'id'));
  RETURN jsonb_build_object('status', 'searching', 'search_id', v_s.id, 'job', v_job);
END $$;

-- the shared trigger body: only user requests (JWT claims; owner SQL and imports never search), only when the mode is not
-- off; any error is kept as an 'opening_blocked' item (reason error) and never undoes the user's change (declaration,
-- approval, stage move). A deadlock / serialization failure of this work is not re-raised either (code busy).
CREATE OR REPLACE FUNCTION app.opening_hook(p_org uuid, p_tx uuid, p_source text, p_declaration uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_state text; v_msg text;
BEGIN
  IF NOT app.auto_lifecycle_on() THEN RETURN; END IF;
  IF coalesce((SELECT c.opening_mode FROM public.daftra_connections c WHERE c.org_id = p_org), 'off') = 'off' THEN RETURN; END IF;
  IF NOT app.opening_eligible(p_tx) THEN RETURN; END IF;
  BEGIN
    PERFORM app.daftra_opening_try(p_tx, p_source);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    BEGIN
      PERFORM app.daftra_review_open(p_org, p_tx, NULL, 'opening_blocked',
        jsonb_strip_nulls(jsonb_build_object('reason', 'error',
          'code', CASE WHEN v_state IN ('40P01','40001','55P03') THEN 'busy' ELSE left(app.bill_scrub_text(v_msg), 60) END,
          'source', p_source, 'declaration_id', p_declaration, 'at', now())));
    EXCEPTION WHEN OTHERS THEN
      NULL;     -- the user's change is never undone by the accounting hook (the search can be requested again by hand)
    END;
  END;
END $$;

-- (a) the transaction becomes «نشطة»: its stage reaches customs_declaration (app.advance_tx_status on the declaration,
--     set_transaction_status) or a draft transaction is approved (approve_transaction) — eligibility false → true
CREATE OR REPLACE FUNCTION app.tg_daftra_opening_tx() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.cancelled_at IS NOT NULL OR NEW.is_draft OR NEW.is_archive THEN RETURN NULL; END IF;
  IF coalesce(app.code_sort('operational_status', NEW.operational_status), 0) < app.code_sort('operational_status', 'customs_declaration') THEN
    RETURN NULL;
  END IF;
  -- it was not «نشطة» before this change: a draft, or before customs_declaration
  IF NOT (OLD.is_draft OR coalesce(app.code_sort('operational_status', OLD.operational_status), 0)
                          < app.code_sort('operational_status', 'customs_declaration')) THEN
    RETURN NULL;
  END IF;
  PERFORM app.opening_hook(NEW.org_id, NEW.id, 'activation', NULL);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_daftra_opening_tx ON public.transactions;
CREATE CONSTRAINT TRIGGER trg_daftra_opening_tx AFTER UPDATE OF operational_status, is_draft ON public.transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.operational_status IS DISTINCT FROM NEW.operational_status OR OLD.is_draft IS DISTINCT FROM NEW.is_draft)
  EXECUTE FUNCTION app.tg_daftra_opening_tx();

-- (b) a declaration added / its number or status changed on a transaction that is already «نشطة» (20261123000100 trigger
--     narrowed): deferred, so it runs at commit after the stage move; idempotent through app.daftra_opening_try
CREATE OR REPLACE FUNCTION app.tg_daftra_opening() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status IN ('cancelled','replaced') THEN RETURN NULL; END IF;
  PERFORM app.opening_hook(NEW.org_id, NEW.transaction_id, 'declaration', NEW.id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_daftra_opening ON public.customs_declarations;
CREATE CONSTRAINT TRIGGER trg_daftra_opening AFTER INSERT OR UPDATE OF status, declaration_no ON public.customs_declarations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.tg_daftra_opening();

-- ---------------------------------------------------------------------
-- 7. applying the worker's result (the owner's decision table)
-- ---------------------------------------------------------------------
-- one candidate row of an opening search (an older live candidate of the same invoice on the transaction is replaced)
CREATE OR REPLACE FUNCTION app.opening_candidate(j public.billing_sync_jobs, p_search uuid, h jsonb, p_state text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r jsonb := h -> 'r'; v_id uuid;
BEGIN
  UPDATE public.daftra_invoice_candidates c SET state = 'superseded'
   WHERE c.transaction_id = j.transaction_id AND c.external_invoice_id = r ->> 'external_invoice_id' AND c.state IN ('open','review','blocked','partial');
  INSERT INTO public.daftra_invoice_candidates (org_id, transaction_id, job_id, search_id, source, external_invoice_id, daftra_number, daftra_status,
    remote_state, invoice_date, currency, total, remote_client_id, client_name, po_number, fields, match, client_check, state)
  VALUES (j.org_id, j.transaction_id, j.id, p_search, 'opening_search', r ->> 'external_invoice_id', r ->> 'daftra_number', r ->> 'daftra_status',
    r ->> 'remote_state', (r ->> 'date')::date, r ->> 'currency', (r ->> 'total')::numeric, r ->> 'client_id', r ->> 'client_name',
    r ->> 'po_number', r -> 'fields', h -> 'm', h ->> 'cc', CASE WHEN h ->> 'cc' = 'conflict' THEN 'blocked' ELSE p_state END)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- invoice_lookup mode 'opening' ok (contract in the header): exactly one step-1 hit with the linked client, step 1 complete →
-- linked; a step-1 hit of another client → blocked; any other hit → candidates (step 2: one = open, several = review; step 3
-- and several step-1 hits: review), 'incomplete' instead when a step was not complete; a step-1 invoice already behind an
-- intent of the org → incomplete (a step-2 / step-3 one is dropped: another transaction's); nothing found: complete → the
-- draft (mode on, eligibility re-checked) / a dry-run record (search_only); not complete → incomplete. A search no longer
-- 'searching' (replaced, closed) ignores the result.
CREATE OR REPLACE FUNCTION app.daftra_apply_opening(j public.billing_sync_jobs, p_eff jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_s public.daftra_opening_searches; v_t public.transactions; v_mode text; x jsonb; r jsonb; m jsonb; v_step int; v_by text;
        v_hits jsonb := '{}'::jsonb; h jsonb; k text; v_steps jsonb; v_complete boolean := true; v_taken int := 0;
        v_s1 jsonb := '[]'::jsonb; v_s2 jsonb := '[]'::jsonb; v_s3 jsonb := '[]'::jsonb; v_state text; v_reason text;
        v_intent uuid; v_cand uuid; v_res jsonb; v_n int := 0; v_ok2 int; v_dec jsonb := '{}'::jsonb; v_code text; v_msg text;
        v_other int := 0; v_s1_complete boolean;
BEGIN
  IF app.puuid(p_eff, 'search_id') IS DISTINCT FROM (j.options ->> 'search_id')::uuid THEN PERFORM app.fail('MRS_INVALID', 'search_id'); END IF;
  SELECT * INTO v_s FROM public.daftra_opening_searches s WHERE s.id = (j.options ->> 'search_id')::uuid FOR UPDATE;
  IF v_s.id IS NULL OR v_s.transaction_id IS DISTINCT FROM j.transaction_id THEN PERFORM app.fail('MRS_INVALID', 'search_id'); END IF;
  -- the steps: {"1":{complete}, "2":{…}, "3":{…}}
  v_steps := p_eff -> 'steps';
  IF jsonb_typeof(v_steps) IS DISTINCT FROM 'object' THEN PERFORM app.fail('MRS_INVALID', 'steps'); END IF;
  FOREACH k IN ARRAY ARRAY['1','2','3'] LOOP
    IF jsonb_typeof(v_steps -> k) IS DISTINCT FROM 'object' OR jsonb_typeof(v_steps -> k -> 'complete') IS DISTINCT FROM 'boolean' THEN
      PERFORM app.fail('MRS_INVALID', 'steps');
    END IF;
    v_complete := v_complete AND (v_steps -> k ->> 'complete')::boolean;
  END LOOP;
  v_steps := (SELECT jsonb_object_agg(k2, jsonb_strip_nulls(jsonb_build_object(
                 'complete', v_steps -> k2 -> 'complete',
                 'hits', CASE WHEN jsonb_typeof(v_steps -> k2 -> 'hits') = 'number' THEN v_steps -> k2 -> 'hits' END,
                 'error', app.bill_rtext(v_steps -> k2, 'error', 60))))
                FROM unnest(ARRAY['1','2','3']) k2);
  -- the hits, one per invoice (the lowest step); a step-1 claim must name one of the references this search sent
  FOR x IN SELECT y FROM jsonb_array_elements(p_eff -> 'invoices') y LOOP
    r := app.daftra_invoice_row(x);
    CONTINUE WHEN r ->> 'external_invoice_id' IS NULL;
    m := x -> 'match';
    IF jsonb_typeof(m) IS DISTINCT FROM 'object' OR jsonb_typeof(m -> 'step') IS DISTINCT FROM 'number' THEN PERFORM app.fail('MRS_INVALID', 'match'); END IF;
    v_step := (m ->> 'step')::int;
    v_by := app.bill_rtext(m, 'by', 20);
    IF NOT ((v_step = 1 AND v_by IN ('ref','legacy_ref')) OR (v_step = 2 AND v_by IN ('bl','container','declaration'))
            OR (v_step = 3 AND v_by = 'client_date')) THEN
      PERFORM app.fail('MRS_INVALID', 'match');
    END IF;
    IF v_step = 1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_s.refs) e
                                   WHERE e ->> 'kind' = v_by AND app.opening_ref_norm(e ->> 'ref') = app.opening_ref_norm(m ->> 'matched')) THEN
      PERFORM app.fail('MRS_INVALID', 'match');
    END IF;
    m := jsonb_strip_nulls(jsonb_build_object('step', v_step, 'by', v_by, 'matched', app.bill_rtext(m, 'matched', 80),
                                              'where', app.bill_rtext(m, 'where', 20), 'exact', v_step = 1));
    IF NOT (v_hits ? (r ->> 'external_invoice_id')) OR (v_hits #>> ARRAY[r ->> 'external_invoice_id', 'm', 'step'])::int > v_step THEN
      v_hits := v_hits || jsonb_build_object(r ->> 'external_invoice_id', jsonb_build_object('r', r, 'm', m));
    END IF;
  END LOOP;
  IF v_s.state <> 'searching' THEN
    PERFORM app.bill_event(j.org_id, j.transaction_id, 'opening_stale', 'daftra_opening_search', v_s.id,
      jsonb_build_object('job_id', j.id, 'state', v_s.state));
    RETURN;
  END IF;
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = j.transaction_id FOR UPDATE;
  FOR k, h IN SELECT e.key, e.value FROM jsonb_each(v_hits) e LOOP
    -- an invoice already behind an intent of the org (another transaction, a cancelled intent) is never offered again.
    -- Carrying one of OUR references (step 1) it is a real conflict: the search cannot conclude. A B/L / container or
    -- client + date hit (steps 2 / 3) behind an intent belongs to another transaction: dropped, counted for information
    IF EXISTS (SELECT 1 FROM public.billing_intents i WHERE i.org_id = j.org_id AND i.external_invoice_id = k) THEN
      IF (h #>> '{m,step}')::int = 1 THEN v_taken := v_taken + 1; ELSE v_other := v_other + 1; END IF;
      CONTINUE;
    END IF;
    h := h || jsonb_build_object('cc', app.daftra_client_check(j.transaction_id, h #>> '{r,client_id}'));
    IF (h #>> '{m,step}')::int = 1 THEN v_s1 := v_s1 || jsonb_build_array(h);
    ELSIF (h #>> '{m,step}')::int = 2 THEN v_s2 := v_s2 || jsonb_build_array(h);
    ELSE v_s3 := v_s3 || jsonb_build_array(h);
    END IF;
  END LOOP;
  v_mode := coalesce((SELECT c.opening_mode FROM public.daftra_connections c WHERE c.org_id = j.org_id), 'off');
  -- an automatic link needs step 1 to have looked at everything (another reference of the transaction unchecked → review)
  v_s1_complete := (v_steps -> '1' ->> 'complete')::boolean;
  IF v_t.cancelled_at IS NOT NULL THEN
    v_state := 'closed'; v_reason := 'transaction';
  ELSIF jsonb_array_length(v_s1) = 1 AND v_s1 -> 0 ->> 'cc' = 'ok' AND v_s1 #>> '{0,r,remote_state}' IS DISTINCT FROM 'cancelled' AND v_taken = 0
        AND v_s1_complete THEN
    -- exactly one reference hit with the linked client: linked automatically (an issued invoice stays read-only)
    v_cand := app.opening_candidate(j, v_s.id, v_s1 -> 0, 'open');
    v_n := 1;
    BEGIN
      v_res := app.daftra_link_invoice(v_cand, NULL, NULL, true);
      v_state := 'linked'; v_reason := CASE WHEN v_s1 #>> '{0,m,by}' = 'legacy_ref' THEN 'legacy_ref' ELSE 'ref' END;
      v_intent := (v_res ->> 'intent_id')::uuid;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_code = RETURNED_SQLSTATE;
      IF v_code IN ('40P01','40001') THEN RAISE; END IF;
      -- the candidate stays for staff (confirm_invoice_link tells why)
      v_state := 'candidates'; v_reason := 'auto_link_failed';
      v_dec := jsonb_build_object('code', left(app.bill_scrub_text(v_msg), 60));
    END;
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(v_s1) e WHERE e ->> 'cc' = 'conflict') THEN
    FOR h IN SELECT e FROM jsonb_array_elements(v_s1) e LOOP PERFORM app.opening_candidate(j, v_s.id, h, 'review'); v_n := v_n + 1; END LOOP;
    v_state := 'blocked'; v_reason := 'client_conflict';
  ELSIF jsonb_array_length(v_s1) > 0 THEN
    FOR h IN SELECT e FROM jsonb_array_elements(v_s1) e LOOP PERFORM app.opening_candidate(j, v_s.id, h, 'review'); v_n := v_n + 1; END LOOP;
    -- an incomplete search keeps its candidates for staff but stays 'incomplete' (never a draft after review)
    v_state := CASE WHEN v_taken > 0 OR NOT v_complete THEN 'incomplete' ELSE 'candidates' END;
    v_reason := CASE WHEN v_taken > 0 THEN 'linked_elsewhere' WHEN NOT v_complete THEN 'search_incomplete'
                     WHEN jsonb_array_length(v_s1) > 1 THEN 'multiple_ref' ELSE 'ref_review' END;
  ELSIF jsonb_array_length(v_s2) + jsonb_array_length(v_s3) > 0 THEN
    SELECT count(*)::int INTO v_ok2 FROM jsonb_array_elements(v_s2) e WHERE e ->> 'cc' <> 'conflict';
    FOR h IN SELECT e FROM jsonb_array_elements(v_s2) e LOOP
      PERFORM app.opening_candidate(j, v_s.id, h, CASE WHEN v_ok2 = 1 THEN 'open' ELSE 'review' END); v_n := v_n + 1;
    END LOOP;
    FOR h IN SELECT e FROM jsonb_array_elements(v_s3) e LOOP PERFORM app.opening_candidate(j, v_s.id, h, 'review'); v_n := v_n + 1; END LOOP;
    v_state := CASE WHEN v_taken > 0 OR NOT v_complete THEN 'incomplete' ELSE 'candidates' END;
    v_reason := CASE WHEN v_taken > 0 THEN 'linked_elsewhere' WHEN NOT v_complete THEN 'search_incomplete'
                     WHEN jsonb_array_length(v_s2) > 0 THEN 'bl_container' ELSE 'client_date' END;
  ELSIF v_taken > 0 THEN
    v_state := 'incomplete'; v_reason := 'linked_elsewhere';
  ELSIF NOT v_complete THEN
    v_state := 'incomplete'; v_reason := 'search_incomplete';
  ELSIF v_mode = 'on' THEN
    -- a complete search found nothing: the draft (blockers re-checked now)
    v_res := app.daftra_opening_create(v_t.id, 'search', v_s.id);
    IF v_res ->> 'status' = 'queued' THEN
      v_state := 'none_created'; v_reason := 'none_found'; v_intent := (v_res ->> 'intent_id')::uuid;
    ELSIF v_res ->> 'status' = 'exists' THEN
      v_state := 'closed'; v_reason := 'intent_exists'; v_intent := (v_res ->> 'intent_id')::uuid;
    ELSE
      v_state := 'blocked'; v_reason := coalesce(v_res ->> 'reason', v_res ->> 'status');
    END IF;
  ELSE
    -- search only (or switched off meanwhile): nothing is sent, the result is kept
    v_state := 'none_dry_run'; v_reason := 'none_found'; v_dec := jsonb_build_object('mode', v_mode);
  END IF;
  -- the linked state may already have been written by the intent trigger (app.tg_opening_intent): same values
  UPDATE public.daftra_opening_searches s SET state = v_state, steps = v_steps, candidate_count = least(v_n, 50),
         intent_id = coalesce(v_intent, s.intent_id), decided_at = coalesce(s.decided_at, now()),
         decision = s.decision || v_dec || jsonb_build_object('reason', v_reason, 'taken', v_taken, 'taken_other', v_other, 'job_id', j.id)
   WHERE s.id = v_s.id;
  IF v_state IN ('candidates','incomplete') OR (v_state = 'blocked' AND v_reason = 'client_conflict') THEN
    PERFORM app.daftra_review_open(j.org_id, j.transaction_id, NULL, 'opening_check',
      jsonb_build_object('reason', CASE WHEN v_state = 'candidates' THEN 'candidates' WHEN v_state = 'blocked' THEN 'client_conflict'
                                        WHEN v_reason = 'linked_elsewhere' THEN 'linked_elsewhere' ELSE 'search_incomplete' END,
                         'search_id', v_s.id, 'candidates', v_n, 'at', now()));
  ELSIF v_state IN ('linked','none_created','closed') THEN
    PERFORM app.opening_check_resolve(j.transaction_id, CASE WHEN v_state = 'linked' THEN 'opening_linked' ELSE 'opening_' || v_state END, v_intent);
  END IF;
  PERFORM app.bill_event(j.org_id, j.transaction_id, 'opening_decided', 'daftra_opening_search', v_s.id,
    jsonb_build_object('state', v_state, 'reason', v_reason, 'candidates', v_n, 'job_id', j.id, 'intent_id', v_intent));
END $$;

-- a lookup job of an opening search that ends failed / dead / conflict leaves its search 'failed' (no draft) with a
-- «تحقق من الفاتورة» item; retry_billing_job of that job (failed / dead → queued) puts the search back to 'searching'
CREATE OR REPLACE FUNCTION app.tg_opening_job() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_s public.daftra_opening_searches;
BEGIN
  IF NEW.status IN ('failed','dead','conflict') THEN
    UPDATE public.daftra_opening_searches s SET state = 'failed', decided_at = now(),
           decision = s.decision || jsonb_strip_nulls(jsonb_build_object('reason', 'search_failed', 'code', NEW.last_error_code, 'job_id', NEW.id))
     WHERE s.job_id = NEW.id AND s.state = 'searching'
    RETURNING * INTO v_s;
    IF v_s.id IS NOT NULL THEN
      PERFORM app.daftra_review_open(v_s.org_id, v_s.transaction_id, NULL, 'opening_check',
        jsonb_strip_nulls(jsonb_build_object('reason', 'search_failed', 'search_id', v_s.id, 'code', NEW.last_error_code, 'at', now())));
    END IF;
  ELSIF NEW.status = 'queued' AND OLD.status IN ('failed','dead') THEN
    UPDATE public.daftra_opening_searches s SET state = 'searching', decided_at = NULL, decision = s.decision - 'reason' - 'code'
     WHERE s.job_id = NEW.id AND s.state = 'failed'
       AND NOT EXISTS (SELECT 1 FROM public.daftra_opening_searches o
                        WHERE o.transaction_id = s.transaction_id AND o.state IN ('searching','candidates','incomplete'))
       -- nothing to search for once a final intent exists (an invoice linked / a draft opened since the search failed)
       AND NOT EXISTS (SELECT 1 FROM public.billing_intents i
                        WHERE i.transaction_id = s.transaction_id AND i.status <> 'cancelled' AND (i.origin = 'opening' OR i.purpose_key = 'F'))
       AND NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = s.transaction_id AND t.cancelled_at IS NOT NULL)
    RETURNING * INTO v_s;
    IF v_s.id IS NOT NULL THEN PERFORM app.opening_check_resolve(v_s.transaction_id, 'search_retried', NULL); END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_opening_job ON public.billing_sync_jobs;
CREATE TRIGGER trg_opening_job AFTER UPDATE OF status ON public.billing_sync_jobs
  FOR EACH ROW WHEN (NEW.kind = 'invoice_lookup' AND NEW.options ->> 'mode' = 'opening' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_opening_job();

-- a final intent appearing by another path (a confirmed link, a manual intent) closes the live search of its transaction:
-- 'linked' for a linked invoice, 'closed' otherwise (the opening intent of the search itself is recorded by its caller)
CREATE OR REPLACE FUNCTION app.tg_opening_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_s public.daftra_opening_searches;
BEGIN
  UPDATE public.daftra_opening_searches s SET state = CASE WHEN NEW.origin = 'linked' THEN 'linked' ELSE 'closed' END,
         intent_id = NEW.id, decided_at = coalesce(s.decided_at, now()),
         decision = s.decision || jsonb_build_object('closed_by', 'intent', 'origin', NEW.origin)
   WHERE s.transaction_id = NEW.transaction_id AND s.state IN ('searching','candidates','incomplete')
  RETURNING * INTO v_s;
  IF v_s.id IS NOT NULL THEN
    IF NEW.origin <> 'linked' THEN
      UPDATE public.daftra_invoice_candidates c SET state = 'superseded' WHERE c.search_id = v_s.id AND c.state IN ('open','review','blocked','partial');
    END IF;
    PERFORM app.opening_check_resolve(NEW.transaction_id, CASE WHEN NEW.origin = 'linked' THEN 'opening_linked' ELSE 'intent_created' END, NEW.id);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_opening_intent ON public.billing_intents;
CREATE TRIGGER trg_opening_intent AFTER INSERT ON public.billing_intents
  FOR EACH ROW WHEN (NEW.purpose_key = 'F' AND NEW.status <> 'cancelled' AND NEW.origin <> 'opening')
  EXECUTE FUNCTION app.tg_opening_intent();

-- a cancelled transaction closes its live search (candidates superseded, the «تحقق من الفاتورة» item resolved); a job still
-- running finds the search no longer 'searching' and its result is ignored
CREATE OR REPLACE FUNCTION app.tg_opening_tx_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.daftra_invoice_candidates c SET state = 'superseded'
   WHERE c.state IN ('open','review','blocked','partial')
     AND c.search_id IN (SELECT s.id FROM public.daftra_opening_searches s
                          WHERE s.transaction_id = NEW.id AND s.state IN ('searching','candidates','incomplete'));
  UPDATE public.daftra_opening_searches s SET state = 'closed', decided_at = coalesce(s.decided_at, now()),
         decision = s.decision || jsonb_build_object('reason', 'transaction', 'closed_by', 'cancel')
   WHERE s.transaction_id = NEW.id AND s.state IN ('searching','candidates','incomplete');
  PERFORM app.opening_check_resolve(NEW.id, 'transaction_cancelled', NULL);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_opening_tx_cancel ON public.transactions;
CREATE TRIGGER trg_opening_tx_cancel AFTER UPDATE OF cancelled_at ON public.transactions
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_opening_tx_cancel();


-- ---------------------------------------------------------------------
-- 8. re-created functions (each names its source; the changed lines are marked «AO»)
-- ---------------------------------------------------------------------
-- from 20261123000100_legacy_daftra.sql (latest)
-- invoice_lookup ok: {transaction_id, invoices:[≤ 50]}: candidates for this transaction (a newer lookup supersedes the open ones).
-- number mode: the number matches; composite mode: the exact composite match only. A Daftra client other than the linked one =
-- blocked (hard block); more than one confirmable candidate = review (a human chooses).
-- AO: mode 'opening' (the search before the automatic clearance draft) → app.daftra_apply_opening
CREATE OR REPLACE FUNCTION app.daftra_apply_lookup(j public.billing_sync_jobs, p_eff jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE x jsonb; r jsonb; v_m jsonb; v_cc text; v_src text; v_n int := 0; v_mode text := coalesce(j.options ->> 'mode', 'number');
        v_num text := upper(regexp_replace(coalesce(j.options ->> 'number', ''), '[^A-Za-z0-9]', '', 'g')); v_part jsonb := '[]'::jsonb;
BEGIN
  IF app.puuid(p_eff, 'transaction_id') IS DISTINCT FROM j.transaction_id THEN PERFORM app.fail('MRS_INVALID', 'transaction_id'); END IF;
  IF jsonb_typeof(p_eff -> 'invoices') IS DISTINCT FROM 'array' OR jsonb_array_length(p_eff -> 'invoices') > 50 THEN PERFORM app.fail('MRS_INVALID', 'invoices'); END IF;
  IF v_mode = 'opening' THEN PERFORM app.daftra_apply_opening(j, p_eff); RETURN; END IF;                              -- AO
  v_src := CASE WHEN v_mode = 'composite' THEN 'lookup_composite' ELSE 'lookup_number' END;
  UPDATE public.daftra_invoice_candidates c SET state = 'superseded'
   WHERE c.transaction_id = j.transaction_id AND c.state IN ('open','review','blocked','partial') AND c.source IN ('lookup_number','lookup_composite');
  FOR x IN SELECT y FROM jsonb_array_elements(p_eff -> 'invoices') y LOOP
    r := app.daftra_invoice_row(x);
    CONTINUE WHEN r ->> 'external_invoice_id' IS NULL;
    -- an invoice already behind an intent of the org is never offered again
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.billing_intents i WHERE i.org_id = j.org_id AND i.external_invoice_id = r ->> 'external_invoice_id');
    v_m := app.daftra_invoice_match(j.transaction_id, r -> 'fields');
    IF v_mode = 'composite' THEN
      -- review (legacy findCompositeDaftraInvoiceForTransactionR12112_): two of the three keys equal = a partial hint (≤ 3,
      -- kept as 'partial' candidates showing what differs; never linkable — staff link by number)
      IF NOT (v_m ->> 'exact')::boolean THEN
        IF (CASE WHEN (v_m ->> 'declaration')::boolean THEN 1 ELSE 0 END + CASE WHEN (v_m ->> 'bl')::boolean THEN 1 ELSE 0 END
            + CASE WHEN (v_m ->> 'containers')::boolean THEN 1 ELSE 0 END) >= 2 THEN
          v_part := v_part || jsonb_build_array(jsonb_build_object('r', r, 'm', v_m));
        END IF;
        CONTINUE;
      END IF;
    ELSE
      CONTINUE WHEN v_num = '' OR upper(regexp_replace(coalesce(r ->> 'daftra_number', ''), '[^A-Za-z0-9]', '', 'g')) <> v_num;
    END IF;
    v_cc := app.daftra_client_check(j.transaction_id, r ->> 'client_id');
    INSERT INTO public.daftra_invoice_candidates (org_id, transaction_id, job_id, source, external_invoice_id, daftra_number, daftra_status,
      remote_state, invoice_date, currency, total, remote_client_id, client_name, po_number, fields, match, client_check, state)
    VALUES (j.org_id, j.transaction_id, j.id, v_src, r ->> 'external_invoice_id', r ->> 'daftra_number', r ->> 'daftra_status',
      r ->> 'remote_state', (r ->> 'date')::date, r ->> 'currency', (r ->> 'total')::numeric, r ->> 'client_id', r ->> 'client_name',
      r ->> 'po_number', r -> 'fields', v_m, v_cc, CASE WHEN v_cc = 'conflict' THEN 'blocked' ELSE 'open' END)
    ON CONFLICT (org_id, coalesce(transaction_id, '00000000-0000-0000-0000-000000000000'::uuid), external_invoice_id)
      WHERE state IN ('open','review','blocked') DO NOTHING;
  END LOOP;
  -- the partial hints (only when no exact match was found)
  IF NOT EXISTS (SELECT 1 FROM public.daftra_invoice_candidates c WHERE c.job_id = j.id) THEN
    FOR x IN SELECT y FROM jsonb_array_elements(v_part) WITH ORDINALITY q(y, o) WHERE o <= 3 LOOP
      r := x -> 'r';
      INSERT INTO public.daftra_invoice_candidates (org_id, transaction_id, job_id, source, external_invoice_id, daftra_number, daftra_status,
        remote_state, invoice_date, currency, total, remote_client_id, client_name, po_number, fields, match, client_check, state)
      VALUES (j.org_id, j.transaction_id, j.id, v_src, r ->> 'external_invoice_id', r ->> 'daftra_number', r ->> 'daftra_status',
        r ->> 'remote_state', (r ->> 'date')::date, r ->> 'currency', (r ->> 'total')::numeric, r ->> 'client_id', r ->> 'client_name',
        r ->> 'po_number', r -> 'fields', x -> 'm', app.daftra_client_check(j.transaction_id, r ->> 'client_id'), 'partial');
    END LOOP;
  END IF;
  SELECT count(*)::int INTO v_n FROM public.daftra_invoice_candidates c WHERE c.transaction_id = j.transaction_id AND c.job_id = j.id AND c.state = 'open';
  IF v_n > 1 THEN
    UPDATE public.daftra_invoice_candidates c SET state = 'review' WHERE c.transaction_id = j.transaction_id AND c.job_id = j.id AND c.state = 'open';
  END IF;
  PERFORM app.bill_event(j.org_id, j.transaction_id, 'invoice_lookup', 'billing_sync_job', j.id,
    jsonb_build_object('mode', v_mode, 'candidates', (SELECT count(*) FROM public.daftra_invoice_candidates c WHERE c.job_id = j.id)));
END $$;

-- from 20261123000100_legacy_daftra.sql (latest)
-- the connection as JSON (defaults when the org has no row yet: exists false); L7: + the KSA account check and the defaults
-- of the step-7 settings; AO: + the defaults of the 20261217000100 columns
CREATE OR REPLACE FUNCTION app.bill_conn_json(p_org uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT to_jsonb(c) || jsonb_build_object('exists', true, 'account_check', app.daftra_account_check(c))
       FROM public.daftra_connections c WHERE c.org_id = p_org),
    jsonb_build_object('id', NULL, 'org_id', p_org, 'mode', 'mock', 'status', 'not_connected', 'subdomain', NULL, 'sync_enabled', false,
      'capabilities', '{}'::jsonb, 'capabilities_checked_at', NULL, 'capabilities_source', NULL, 'last_check_at', NULL,
      'last_check_status', NULL, 'last_error_code', NULL, 'last_error_message', NULL, 'default_service_vat_rate', 15,
      'allowed_vat_rates', '[0, 15]'::jsonb, 'reimbursable_tax_code', 'out_of_scope', 'invoice_notes', NULL, 'exists', false,
      'allow_draft_update', false, 'allow_product_create', false, 'auto_draft_on_declaration', false,                -- L7
      'purchase_drafts_enabled', false, 'opening_item', 'item:customs_clearance', 'purchase_item', 'item:transportation_cost',
      'custom_field_map', '{}'::jsonb, 'account_profile', NULL,
      'provider', 'daftra', 'provider_label', NULL, 'opening_mode', 'off', 'legacy_ref_prefix', NULL,              -- AO
      'opening_date_window_days', 10, 'ref_lookup_verified_at', NULL, 'ref_lookup_verified_by', NULL,               -- AO
      'account_check', jsonb_build_object('ok', true, 'reason', NULL, 'enforced', false)))
$$;

-- from 20261205000100_service_item_price.sql (latest)
-- the job context; AO: connection.policy.ref_lookup_verified (every job); the transaction context + legacy_ref /
-- declaration_date; the opening lookup context (refs of the search, date window) — contract in the header of this file
CREATE OR REPLACE FUNCTION app.bill_job_context(j public.billing_sync_jobs, p_attempt uuid, p_prev text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ctx jsonb; v_conn jsonb := app.bill_conn_json(j.org_id); v_l public.daftra_client_links; v_it public.daftra_item_links;
        v_i public.billing_intents; v_t public.transactions; v_items jsonb := '[]'::jsonb; k text; v_r public.daftra_runs;
        v_p public.daftra_purchase_drafts; v_cl public.clients; v_open jsonb; v_sl public.daftra_supplier_links; v_keys jsonb;
        v_trip public.transport_trips; v_pdesc text; v_s public.daftra_opening_searches;                            -- AO
BEGIN
  v_ctx := jsonb_build_object(
    'job', jsonb_build_object('id', j.id, 'org_id', j.org_id, 'kind', j.kind, 'attempt_no', j.attempts, 'options', j.options,
                              'expected_hash', j.expected_hash, 'previous_status', p_prev),
    'attempt_id', p_attempt,
    'connection', jsonb_build_object('mode', v_conn ->> 'mode', 'status', v_conn ->> 'status', 'subdomain', v_conn -> 'subdomain',
                                     'capabilities', v_conn -> 'capabilities',
                                     'settings', jsonb_build_object('default_service_vat_rate', v_conn -> 'default_service_vat_rate',
                                                                    'allowed_vat_rates', v_conn -> 'allowed_vat_rates',
                                                                    'reimbursable_tax_code', v_conn -> 'reimbursable_tax_code',
                                                                    'invoice_notes', v_conn -> 'invoice_notes'),
                                     -- L7: what the worker must enforce before any write (and the request guard in daftra-live.js)
                                     'policy', jsonb_build_object('allow_draft_update', coalesce((v_conn ->> 'allow_draft_update')::boolean, false),
                                                                  'allow_product_create', coalesce((v_conn ->> 'allow_product_create')::boolean, false),
                                                                  'products', CASE WHEN coalesce((v_conn ->> 'allow_product_create')::boolean, false)
                                                                                   THEN 'create_missing' ELSE 'resolve_only' END,
                                                                  'ref_lookup_verified', (v_conn ->> 'ref_lookup_verified_at') IS NOT NULL),  -- AO
                                     'account', v_conn -> 'account_check',
                                     'custom_field_map', coalesce(v_conn -> 'custom_field_map', '{}'::jsonb),
                                     'today', to_char(app.rpt_today(), 'YYYY-MM-DD'), 'time_zone', 'Asia/Riyadh'));
  IF j.client_link_id IS NOT NULL THEN
    SELECT * INTO v_l FROM public.daftra_client_links l WHERE l.id = j.client_link_id;
    v_ctx := v_ctx || jsonb_build_object('client', app.bill_ctx_client(v_l));
  ELSIF j.item_link_id IS NOT NULL THEN
    SELECT * INTO v_it FROM public.daftra_item_links i WHERE i.id = j.item_link_id;
    v_ctx := v_ctx || jsonb_build_object('item', app.bill_ctx_item(v_it));
  ELSIF j.intent_id IS NOT NULL THEN
    SELECT * INTO v_i FROM public.billing_intents i WHERE i.id = j.intent_id;
    SELECT * INTO v_t FROM public.transactions t WHERE t.id = v_i.transaction_id;
    SELECT * INTO v_cl FROM public.clients c WHERE c.id = v_i.client_id;
    v_l := app.bill_ensure_client_link(v_i.org_id, v_i.client_id);
    FOR k IN SELECT DISTINCT l.item_key FROM public.billing_intent_lines l WHERE l.intent_id = v_i.id AND l.state <> 'removed'
             UNION SELECT v_conn ->> 'opening_item' WHERE v_i.origin = 'opening' ORDER BY 1 LOOP
      v_items := v_items || jsonb_build_array(app.bill_ctx_item(app.bill_ensure_item(v_i.org_id, k)));
    END LOOP;
    IF v_i.origin = 'opening' THEN                                                                                   -- L7
      -- 20261205000100: the opening line's price = the service item's default price (customs clearance 500 SAR by default)
      v_open := jsonb_build_object('item_key', v_conn ->> 'opening_item', 'description', '', 'quantity', 1,
                                   'unit_price', app.opening_unit_price(v_i.org_id, v_conn ->> 'opening_item'),
                                   'vat_rate', coalesce((v_conn ->> 'default_service_vat_rate')::numeric, 15));
    END IF;
    v_ctx := v_ctx || jsonb_build_object('intent', jsonb_build_object(
      'id', v_i.id, 'transaction_id', v_i.transaction_id, 'transaction_ref', v_t.ref, 'operational_ref', v_i.operational_ref,
      'currency', v_i.currency, 'purpose', v_i.purpose, 'status', v_i.status, 'sync_state', v_i.sync_state,
      'external_invoice_id', v_i.external_invoice_id, 'pushed_hash', v_i.pushed_hash, 'remote_version', v_i.remote_version,
      'invoice_date', to_char(coalesce(v_i.invoice_date, app.rpt_today()), 'YYYY-MM-DD'), 'notes', v_conn -> 'invoice_notes',   -- L7: Riyadh
      'origin', v_i.origin, 'po_number', v_i.operational_ref, 'daftra_url', v_i.daftra_url,                              -- L7
      'custom_fields', app.daftra_custom_fields(v_i.transaction_id), 'opening_line', v_open,
      'client', app.bill_ctx_client(v_l) || jsonb_build_object('active', coalesce(v_cl.is_active, false)), 'items', v_items,
      'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('line_id', l.id, 'line_ref', l.line_ref, 'state', l.state, 'pushed', l.pushed,
                                                             'remote_line_id', l.remote_line_id, 'item_key', l.item_key, 'description', l.description,
                                                             'quantity', l.quantity, 'unit_price', l.unit_price, 'vat_rate', l.vat_rate,
                                                             'net_amount', l.net_amount, 'vat_amount', l.vat_amount, 'total_amount', l.total_amount,
                                                             'daftra_description', l.daftra_description, 'manual_in_daftra', l.manual_in_daftra)   -- L7
                                          ORDER BY l.line_ref)
                           FROM public.billing_intent_lines l WHERE l.intent_id = v_i.id AND l.state <> 'removed'), '[]'::jsonb)));
  ELSIF j.run_id IS NOT NULL THEN                                                                                     -- L7
    SELECT * INTO v_r FROM public.daftra_runs r WHERE r.id = j.run_id;
    v_ctx := v_ctx || jsonb_build_object('run', jsonb_build_object('id', v_r.id, 'kind', v_r.kind, 'params', v_r.params,
      'cursor', coalesce(v_r.cursor, '{}'::jsonb), 'pages_done', v_r.pages,
      'page_size', coalesce((v_r.params ->> 'page_size')::int, 100), 'pages_per_job', coalesce((v_r.params ->> 'pages_per_job')::int, 5)));
    IF v_r.kind = 'product_match' THEN
      v_ctx := v_ctx || jsonb_build_object('products', coalesce((
        SELECT jsonb_agg(jsonb_build_object('item_key', i.item_key, 'link_id', i.id, 'remote_product_code', i.remote_product_code,
                                            'remote_code_norm', i.remote_code_norm, 'name_ar', i.name_ar) ORDER BY i.item_key)
          FROM public.daftra_item_links i
         WHERE i.org_id = j.org_id AND i.status <> 'retired'
           AND (jsonb_typeof(v_r.params -> 'item_keys') IS DISTINCT FROM 'array' OR v_r.params -> 'item_keys' ? i.item_key)), '[]'::jsonb));
    END IF;
  ELSIF j.transaction_id IS NOT NULL THEN                                                                             -- L7: invoice_lookup
    SELECT * INTO v_t FROM public.transactions t WHERE t.id = j.transaction_id;
    SELECT * INTO v_l FROM public.daftra_client_links l WHERE l.org_id = v_t.org_id AND l.client_id = v_t.client_id AND l.status <> 'unlinked';
    v_keys := app.daftra_tx_keys(v_t.id);
    v_ctx := v_ctx || jsonb_build_object('transaction', jsonb_build_object('id', v_t.id, 'ref', v_t.ref,
      'client_external_id', CASE WHEN v_l.status IN ('linked','drift') THEN v_l.external_id END,
      'declaration_nos', v_keys -> 'declaration_nos', 'bl_numbers', v_keys -> 'bl_numbers', 'containers', v_keys -> 'containers',
      'cargo_unit_type', v_keys -> 'cargo_unit_type',
      'legacy_ref', v_t.legacy_ref,                                                                                   -- AO
      'declaration_date', (SELECT to_char(d.declaration_date, 'YYYY-MM-DD') FROM public.customs_declarations d
                            WHERE d.transaction_id = v_t.id AND d.status NOT IN ('cancelled','replaced')
                            ORDER BY d.created_at DESC, d.id DESC LIMIT 1)),
      'lookup', jsonb_build_object('mode', j.options ->> 'mode', 'number', j.options ->> 'number'));
    IF j.options ->> 'mode' = 'opening' THEN                                                                          -- AO
      SELECT * INTO v_s FROM public.daftra_opening_searches s
       WHERE s.id = CASE WHEN j.options ->> 'search_id' ~* '^[0-9a-f-]{36}$' THEN (j.options ->> 'search_id')::uuid END;
      v_ctx := v_ctx || jsonb_build_object('lookup', jsonb_build_object('mode', 'opening', 'number', NULL, 'search_id', v_s.id,
        'refs', coalesce(v_s.refs, '[]'::jsonb), 'declaration_date', v_ctx #> '{transaction,declaration_date}',
        'window_days', coalesce((v_conn ->> 'opening_date_window_days')::int, 10), 'max_keys', 5,
        'ref_lookup_verified', (v_conn ->> 'ref_lookup_verified_at') IS NOT NULL,
        -- an imported transaction whose old-system reference could not be searched (no prefix on the connection): step 1
        -- cannot prove "none" (the worker reports it incomplete)
        'refs_incomplete', CASE WHEN nullif(btrim(coalesce(v_t.legacy_ref, '')), '') IS NOT NULL
                                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(v_s.refs, '[]'::jsonb)) e
                                                  WHERE e ->> 'kind' = 'legacy_ref')
                                THEN 'legacy_ref_unsearched' END));
    END IF;
  ELSIF j.purchase_id IS NOT NULL THEN                                                                                -- L7: purchase_push
    SELECT * INTO v_p FROM public.daftra_purchase_drafts p WHERE p.id = j.purchase_id;
    SELECT * INTO v_t FROM public.transactions t WHERE t.id = v_p.transaction_id;
    SELECT * INTO v_sl FROM public.daftra_supplier_links s WHERE s.id = v_p.supplier_link_id;
    SELECT * INTO v_it FROM public.daftra_item_links i WHERE i.org_id = v_p.org_id AND i.item_key = v_p.item_key AND i.status <> 'retired';
    -- review: the legacy line description (ensureMovementPurchaseDraftR12_): transaction | client | declaration | container |
    -- driver | appointment (TAS), the parts that exist, ≤ 900 characters
    SELECT * INTO v_trip FROM public.transport_trips r WHERE r.id = v_p.trip_id;
    v_pdesc := left(concat_ws(' | ',
      'المعاملة: ' || v_t.ref,
      'العميل: ' || (SELECT c.name_ar FROM public.clients c WHERE c.id = v_t.client_id),
      'البيان: ' || (SELECT d.declaration_no FROM public.customs_declarations d WHERE d.transaction_id = v_t.id AND d.status NOT IN ('cancelled','replaced')
                      ORDER BY d.created_at DESC, d.id DESC LIMIT 1),
      'الحاوية: ' || (SELECT k.container_no FROM public.containers k WHERE k.id = v_trip.container_id),
      'السائق: ' || (SELECT dr.full_name FROM public.drivers dr WHERE dr.id = v_trip.driver_id),
      'الموعد: ' || (SELECT app.norm_tas(pa.appointment_no) FROM public.port_appointments pa WHERE pa.id = v_trip.appointment_id)), 900);
    v_ctx := v_ctx || jsonb_build_object('purchase', jsonb_build_object('id', v_p.id, 'reference', v_p.reference, 'trip_id', v_p.trip_id,
      'transaction_id', v_p.transaction_id, 'transaction_ref', v_t.ref, 'supplier_external_id', v_sl.external_supplier_id,
      'supplier_name', v_sl.name, 'external_purchase_id', v_p.external_purchase_id, 'status', v_p.status,
      'invoice_date', to_char(coalesce(v_p.invoice_date, app.rpt_today()), 'YYYY-MM-DD'),
      'item', CASE WHEN v_it.id IS NOT NULL THEN app.bill_ctx_item(v_it) END,
      'lines', jsonb_build_array(jsonb_build_object('item_key', v_p.item_key, 'description', coalesce(nullif(v_pdesc, ''), v_t.ref), 'quantity', 1,
                                                    'unit_price', v_p.amount, 'vat_rate', 0)),
      'amount', v_p.amount, 'currency', v_p.currency, 'tax', 0));
  END IF;
  RETURN v_ctx;
END $$;

-- from 20261123000100_legacy_daftra.sql (latest)
-- daftra_complete_job(p_attempt, p_result) → {job_id, job_status, applied}
--   lock order = the staff RPCs' order: transaction → intent → attempt → job (no inversion, no deadlock)
--   L7: a purchase job locks transaction → purchase draft first, likewise
--   AO: a transaction job (invoice_lookup: the opening search may link / open the draft) locks its transaction first
CREATE OR REPLACE FUNCTION public.daftra_complete_job(p_attempt uuid, p_result jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_a public.billing_sync_attempts; v_j public.billing_sync_jobs; v_calls jsonb; v_res jsonb; v_err jsonb;
        v_msg text; v_det text; v_state text; v_code text; v_tx uuid; v_late text[];
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN PERFORM app.fail('MRS_FORBIDDEN', 'service_only'); END IF;
  SELECT * INTO v_a FROM public.billing_sync_attempts a WHERE a.id = p_attempt;
  IF v_a.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'attempt'); END IF;
  SELECT * INTO v_j FROM public.billing_sync_jobs j WHERE j.id = v_a.job_id;
  IF v_j.intent_id IS NOT NULL THEN
    SELECT i.transaction_id INTO v_tx FROM public.billing_intents i WHERE i.id = v_j.intent_id;
    PERFORM 1 FROM public.transactions t WHERE t.id = v_tx FOR UPDATE;
    PERFORM 1 FROM public.billing_intents i WHERE i.id = v_j.intent_id FOR UPDATE;
  ELSIF v_j.purchase_id IS NOT NULL THEN                                                                              -- L7
    SELECT p.transaction_id INTO v_tx FROM public.daftra_purchase_drafts p WHERE p.id = v_j.purchase_id;
    PERFORM 1 FROM public.transactions t WHERE t.id = v_tx FOR UPDATE;
    PERFORM 1 FROM public.daftra_purchase_drafts p WHERE p.id = v_j.purchase_id FOR UPDATE;
  ELSIF v_j.transaction_id IS NOT NULL THEN                                                                           -- AO
    v_tx := v_j.transaction_id;
    PERFORM 1 FROM public.transactions t WHERE t.id = v_tx FOR UPDATE;
  END IF;
  SELECT * INTO v_a FROM public.billing_sync_attempts a WHERE a.id = p_attempt FOR UPDATE;
  SELECT * INTO v_j FROM public.billing_sync_jobs j WHERE j.id = v_a.job_id FOR UPDATE;
  v_calls := app.bill_calls(CASE WHEN jsonb_typeof(p_result) = 'object' THEN p_result -> 'calls' END);
  IF v_a.outcome IS NOT NULL THEN
    -- already closed (abandoned after a lease expiry): history is never rewritten. A write the late worker reports as
    -- applied (or possibly applied) marks the intent «unknown», so the next push starts with the reference lookup
    -- (a duplicate becomes an external_in_use conflict, never silent); a billing event names the ops (no bodies).
    SELECT coalesce(array_agg(DISTINCT c ->> 'op' ORDER BY c ->> 'op'), '{}') INTO v_late FROM jsonb_array_elements(v_calls) c
     WHERE c ->> 'op' IN ('createClient','updateClient','createProduct','createDraftInvoice','updateDraftInvoice','createPurchaseDraft')
       AND coalesce(c ->> 'applied', 'no') IN ('yes','unknown');
    IF cardinality(v_late) > 0 AND v_j.intent_id IS NOT NULL THEN
      UPDATE public.billing_intents i SET sync_state = 'unknown', last_error_code = 'late_write',
             last_error_message = 'a worker wrote to Daftra after losing its lease: reconcile by reference'
       WHERE i.id = v_j.intent_id AND i.status IN ('open','draft');
      PERFORM app.bill_event(v_j.org_id, v_tx, 'late_write', 'billing_sync_job', v_j.id,
                             jsonb_build_object('attempt_id', v_a.id, 'ops', to_jsonb(v_late)));
    ELSIF cardinality(v_late) > 0 AND v_j.purchase_id IS NOT NULL THEN                                                 -- L7
      UPDATE public.daftra_purchase_drafts p SET sync_state = 'unknown', last_error_code = 'late_write'
       WHERE p.id = v_j.purchase_id AND p.status IN ('open','draft','failed');
      PERFORM app.bill_event(v_j.org_id, v_tx, 'late_write', 'billing_sync_job', v_j.id,
                             jsonb_build_object('attempt_id', v_a.id, 'ops', to_jsonb(v_late)));
    END IF;
    RETURN jsonb_build_object('job_id', v_j.id, 'job_status', v_j.status, 'applied', false, 'outcome', v_a.outcome,
                              'late_writes', to_jsonb(v_late));
  END IF;
  IF v_j.status <> 'running' OR v_j.locked_by IS DISTINCT FROM v_a.worker OR v_j.attempts <> v_a.attempt_no THEN
    UPDATE public.billing_sync_attempts a SET finished_at = clock_timestamp(), outcome = 'lease_lost', calls = v_calls,
           error = jsonb_build_object('kind', 'lease', 'code', 'lease_lost', 'message', 'the job is no longer held by this attempt')
     WHERE a.id = v_a.id;
    RETURN jsonb_build_object('job_id', v_j.id, 'job_status', v_j.status, 'applied', false, 'outcome', 'lease_lost');
  END IF;
  BEGIN
    v_res := app.bill_complete(v_j, v_a, p_result, v_calls);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_det = PG_EXCEPTION_DETAIL, v_state = RETURNED_SQLSTATE;
    -- a deadlock / serialization failure is not a validation error: re-raised (the attempt stays open; the worker's
    -- completion fails and the lease expiry turns the job «unknown», never «failed»)
    IF v_state IN ('40P01','40001') THEN RAISE; END IF;
    v_code := CASE WHEN v_msg LIKE 'MRS\_%' THEN left(v_msg, 60) ELSE 'MRS_INVALID' END;
    v_err := jsonb_build_object('kind', 'validation', 'code', v_code,
                                'message', left(app.bill_scrub_text(CASE WHEN v_msg LIKE 'MRS\_%' THEN coalesce(nullif(v_det, ''), v_msg) ELSE v_state || ' ' || v_msg END), 500));
    UPDATE public.billing_sync_attempts a SET finished_at = clock_timestamp(), outcome = 'failed', calls = v_calls, error = v_err WHERE a.id = v_a.id;
    UPDATE public.billing_sync_jobs j SET status = 'failed', finished_at = now(), locked_by = NULL, locked_until = NULL,
           last_error_kind = 'validation', last_error_code = v_code, last_error_message = v_err ->> 'message'
     WHERE j.id = v_j.id;
    IF v_j.intent_id IS NOT NULL THEN
      UPDATE public.billing_intents i SET sync_state = CASE WHEN v_j.kind = 'invoice_push' AND i.status IN ('open','draft')
                                                            THEN CASE WHEN app.bill_job_unreconciled(v_j.id) THEN 'unknown' ELSE 'error' END
                                                            ELSE i.sync_state END,
             last_error_code = v_code, last_error_message = v_err ->> 'message'
       WHERE i.id = v_j.intent_id AND i.status <> 'cancelled';
    ELSIF v_j.purchase_id IS NOT NULL THEN                                                                            -- L7
      UPDATE public.daftra_purchase_drafts p SET sync_state = CASE WHEN p.external_purchase_id IS NULL
                                                                        AND (p.sync_state IN ('unknown','in_flight') OR app.daftra_purchase_unreconciled(p.id))
                                                                   THEN 'unknown' ELSE 'error' END,
             last_error_code = v_code, last_error_message = v_err ->> 'message'
       WHERE p.id = v_j.purchase_id AND p.status <> 'cancelled';
    ELSIF v_j.run_id IS NOT NULL THEN
      UPDATE public.daftra_runs r SET status = 'failed', finished_at = now(), error_code = left(v_code, 60), error_message = v_err ->> 'message'
       WHERE r.id = v_j.run_id AND r.status IN ('queued','running');
    END IF;
    RETURN jsonb_build_object('job_id', v_j.id, 'job_status', 'failed', 'applied', false, 'outcome', 'failed', 'error', v_err);
  END;
  RETURN v_res;
END $$;

-- from 20261123000100_legacy_daftra.sql (latest)
-- tx_billing(p_tx) → {intents (+ lines), eligible_charges, review_items, financial_status, connection, can}
-- L7: + the opening-draft state, the invoice candidates, the purchase drafts, the write policy / account check
-- AO: connection + opening_mode / provider / provider_label / ref_lookup_verified; opening + mode, the latest search, the open
--     «تحقق من الفاتورة» item
CREATE OR REPLACE FUNCTION public.tx_billing(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions; v_conn public.daftra_connections;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  v_tx := app.fin_tx_read(p_tx);
  SELECT * INTO v_conn FROM public.daftra_connections c WHERE c.org_id = v_tx.org_id;
  RETURN jsonb_build_object(
    'transaction_id', v_tx.id, 'branch_id', v_tx.branch_id,
    -- job_status: the latest invoice job of the intent (UI: «في الانتظار — لم يُشغَّل العامل» while queued)
    'intents', coalesce((SELECT jsonb_agg(app.bill_intent_json(i) || jsonb_build_object('lines',
                           coalesce((SELECT jsonb_agg(app.bill_line_json(l) ORDER BY l.created_at, l.id) FROM public.billing_intent_lines l WHERE l.intent_id = i.id), '[]'::jsonb),
                           'job_status', (SELECT j.status FROM public.billing_sync_jobs j WHERE j.intent_id = i.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1),
                           'job_error', (SELECT j.last_error_code FROM public.billing_sync_jobs j WHERE j.intent_id = i.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1))
                           ORDER BY i.created_at) FROM public.billing_intents i WHERE i.transaction_id = v_tx.id), '[]'::jsonb),
    'eligible_charges', app.bill_eligible(v_tx.id, NULL),
    'review_items', coalesce((SELECT jsonb_agg(app.bill_review_json(r) ORDER BY r.created_at) FROM public.billing_review_items r
                               WHERE r.transaction_id = v_tx.id), '[]'::jsonb),
    'financial_status', v_tx.financial_status,
    'connection', jsonb_build_object('status', coalesce(v_conn.status, 'not_connected'), 'mode', coalesce(v_conn.mode, 'mock'),
                                     'sync_enabled', coalesce(v_conn.sync_enabled, false),
                                     'allow_draft_update', coalesce(v_conn.allow_draft_update, false),                -- L7
                                     'auto_draft_on_declaration', coalesce(v_conn.auto_draft_on_declaration, false),
                                     'purchase_drafts_enabled', coalesce(v_conn.purchase_drafts_enabled, false),
                                     'opening_mode', coalesce(v_conn.opening_mode, 'off'), 'provider', coalesce(v_conn.provider, 'daftra'),  -- AO
                                     'provider_label', v_conn.provider_label, 'ref_lookup_verified', v_conn.ref_lookup_verified_at IS NOT NULL,
                                     'account_check', CASE WHEN v_conn.id IS NOT NULL THEN app.daftra_account_check(v_conn) END),
    'opening', jsonb_build_object(                                                                                    -- L7
      'intent_id', (SELECT i.id FROM public.billing_intents i WHERE i.transaction_id = v_tx.id AND i.origin = 'opening' AND i.status <> 'cancelled'),
      'blocked', (SELECT r.details FROM public.billing_review_items r WHERE r.transaction_id = v_tx.id AND r.kind = 'opening_blocked' AND r.status = 'open'),
      'mode', coalesce(v_conn.opening_mode, 'off'),                                                                  -- AO
      'eligible', app.opening_eligible(v_tx.id),
      'search', (SELECT app.opening_search_json(s) FROM public.daftra_opening_searches s
                  WHERE s.transaction_id = v_tx.id AND s.state <> 'superseded' ORDER BY s.created_at DESC, s.id DESC LIMIT 1),
      'check', (SELECT r.details FROM public.billing_review_items r WHERE r.transaction_id = v_tx.id AND r.kind = 'opening_check' AND r.status = 'open')),
    'invoice_candidates', coalesce((SELECT jsonb_agg(app.daftra_candidate_json(c) ORDER BY c.created_at DESC)
                                      FROM public.daftra_invoice_candidates c WHERE c.transaction_id = v_tx.id AND c.state IN ('open','review','blocked','partial')), '[]'::jsonb),
    'purchase_drafts', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at) FROM public.daftra_purchase_drafts p WHERE p.transaction_id = v_tx.id), '[]'::jsonb),
    'stale', EXISTS (SELECT 1 FROM public.billing_intents i WHERE i.transaction_id = v_tx.id AND i.external_invoice_id IS NOT NULL
                       AND i.status IN ('draft','issued') AND (i.last_pulled_at IS NULL OR i.last_pulled_at < now() - interval '15 minutes')),
    'can', jsonb_build_object('write', app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.fin_write_roles()),
                              'approve', app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.fin_approve_roles())));
END $$;

-- from 20261123000100_legacy_daftra.sql (latest)
-- save_daftra_connection(p_org, {mode, subdomain, sync_enabled, default_service_vat_rate, allowed_vat_rates, reimbursable_tax_code,
--   invoice_notes, auto_draft_on_declaration, purchase_drafts_enabled, opening_item, purchase_item}) — G5b body;
-- L7: + the step-7 settings (bill_admin). The write policy (allow_draft_update / allow_product_create) is NOT here: owner only
-- (set_daftra_write_policy). A mode / account change clears the account profile with the capabilities (a new probe).
-- AO: + provider ('daftra' only for now), provider_label (the display name, ≤ 60; NULL = the i18n name), legacy_ref_prefix
--     (<2..6 capital letters>-, NULL clears), opening_date_window_days (0..60); opening_mode is echoed unchanged only (owner:
--     set_daftra_write_policy); an account change clears the reference "none" proof (ref_lookup_verified_at)
CREATE OR REPLACE FUNCTION public.save_daftra_connection(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v public.daftra_connections; v_old public.daftra_connections; v_mode text; v_sub text; v_sync boolean; v_rate numeric;
        v_rates numeric[]; v_tax text; e jsonb; k text; v_txt text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.is_staff(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  IF NOT app.has_role(p_org, app.bill_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  PERFORM app.only_keys(p_payload, ARRAY['mode','subdomain','sync_enabled','default_service_vat_rate','allowed_vat_rates',
                                         'reimbursable_tax_code','invoice_notes',
                                         'auto_draft_on_declaration','purchase_drafts_enabled','opening_item','purchase_item',  -- L7
                                         'provider','provider_label','legacy_ref_prefix','opening_date_window_days','opening_mode']);  -- AO
  INSERT INTO public.daftra_connections (org_id, created_by, updated_by) VALUES (p_org, auth.uid(), auth.uid())
  ON CONFLICT (org_id) DO NOTHING;
  SELECT * INTO v_old FROM public.daftra_connections c WHERE c.org_id = p_org FOR UPDATE;
  v := v_old;
  IF p_payload ? 'mode' THEN
    v_mode := app.ptext(p_payload, 'mode', 20, true);
    -- G5b: 'live' = the real Daftra adapter (index.ts builds it for the one allowlisted org only)
    IF v_mode NOT IN ('mock','live_pending','live') THEN PERFORM app.fail('MRS_INVALID', 'mode'); END IF;
    v.mode := v_mode;
  END IF;
  IF p_payload ? 'subdomain' THEN
    v_sub := lower(app.ptext(p_payload, 'subdomain', 63));
    IF v_sub IS NOT NULL AND v_sub !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' THEN PERFORM app.fail('MRS_INVALID', 'subdomain'); END IF;
    -- one Daftra account per org (the other org is never named)
    IF v_sub IS NOT NULL AND EXISTS (SELECT 1 FROM public.daftra_connections c WHERE lower(c.subdomain) = v_sub AND c.org_id <> p_org) THEN
      PERFORM app.fail('MRS_INVALID', 'subdomain_taken');
    END IF;
    v.subdomain := v_sub;
  END IF;
  -- G5b: a live connection names its account
  IF v.mode = 'live' AND v.subdomain IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'subdomain'); END IF;
  IF p_payload ? 'sync_enabled' THEN
    IF jsonb_typeof(p_payload -> 'sync_enabled') <> 'boolean' THEN PERFORM app.fail('MRS_INVALID', 'sync_enabled'); END IF;
    v.sync_enabled := (p_payload ->> 'sync_enabled')::boolean;
  END IF;
  IF p_payload ? 'default_service_vat_rate' THEN
    IF jsonb_typeof(p_payload -> 'default_service_vat_rate') IN ('object','array','boolean') THEN PERFORM app.fail('MRS_INVALID', 'default_service_vat_rate'); END IF;
    v_rate := app.pnum(p_payload, 'default_service_vat_rate', 100);
    IF v_rate IS NULL OR v_rate <> round(v_rate, 2) THEN PERFORM app.fail('MRS_INVALID', 'default_service_vat_rate'); END IF;
    v.default_service_vat_rate := v_rate;
  END IF;
  IF p_payload ? 'allowed_vat_rates' THEN
    IF jsonb_typeof(p_payload -> 'allowed_vat_rates') <> 'array' OR jsonb_array_length(p_payload -> 'allowed_vat_rates') NOT BETWEEN 1 AND 10 THEN
      PERFORM app.fail('MRS_INVALID', 'allowed_vat_rates');
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_payload -> 'allowed_vat_rates') x LOOP
      IF jsonb_typeof(e) NOT IN ('number','string') OR (e #>> '{}') !~ '^[0-9]+(\.[0-9]{1,2})?$' OR (e #>> '{}')::numeric > 100 THEN
        PERFORM app.fail('MRS_INVALID', 'allowed_vat_rates');
      END IF;
    END LOOP;
    SELECT array_agg(DISTINCT (x #>> '{}')::numeric(5,2) ORDER BY (x #>> '{}')::numeric(5,2)) INTO v_rates
      FROM jsonb_array_elements(p_payload -> 'allowed_vat_rates') x;
    v.allowed_vat_rates := v_rates;
  END IF;
  IF NOT (v.default_service_vat_rate = ANY (v.allowed_vat_rates)) THEN PERFORM app.fail('MRS_INVALID', 'default_service_vat_rate'); END IF;
  IF p_payload ? 'reimbursable_tax_code' THEN
    v_tax := app.ptext(p_payload, 'reimbursable_tax_code', 20, true);
    IF NOT app.is_code('daftra_tax_code', v_tax) THEN PERFORM app.fail('MRS_INVALID', 'reimbursable_tax_code'); END IF;
    v.reimbursable_tax_code := v_tax;
  END IF;
  IF p_payload ? 'invoice_notes' THEN v.invoice_notes := app.ptext(p_payload, 'invoice_notes', 500); END IF;
  -- L7: the org settings of step 7 (both OFF by default)
  FOREACH k IN ARRAY ARRAY['auto_draft_on_declaration','purchase_drafts_enabled'] LOOP
    IF p_payload ? k AND jsonb_typeof(p_payload -> k) <> 'boolean' THEN PERFORM app.fail('MRS_INVALID', k); END IF;
  END LOOP;
  -- review: the two settings make Marsa WRITE to Daftra: OWNER ONLY with a reason (set_daftra_write_policy). Here they are
  -- accepted unchanged only (a full form may echo them); a change is refused for every role.
  FOREACH k IN ARRAY ARRAY['auto_draft_on_declaration','purchase_drafts_enabled'] LOOP
    IF p_payload ? k AND (p_payload ->> k)::boolean IS DISTINCT FROM
       coalesce(CASE k WHEN 'auto_draft_on_declaration' THEN v_old.auto_draft_on_declaration ELSE v_old.purchase_drafts_enabled END, false) THEN
      PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
    END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['opening_item','purchase_item'] LOOP
    IF p_payload ? k AND NOT coalesce(app.bill_check_item_key(app.ptext(p_payload, k, 60)), false) THEN PERFORM app.fail('MRS_INVALID', k); END IF;
  END LOOP;
  IF p_payload ? 'opening_item' THEN v.opening_item := app.ptext(p_payload, 'opening_item', 60, true); END IF;
  IF p_payload ? 'purchase_item' THEN v.purchase_item := app.ptext(p_payload, 'purchase_item', 60, true); END IF;
  -- AO: the program's name, the old system's reference prefix, the client + date window; the opening mode is the owner's
  IF p_payload ? 'opening_mode' AND app.ptext(p_payload, 'opening_mode', 20) IS DISTINCT FROM coalesce(v_old.opening_mode, 'off') THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
  END IF;
  IF p_payload ? 'provider' THEN
    IF coalesce(app.ptext(p_payload, 'provider', 30), '') <> 'daftra' THEN PERFORM app.fail('MRS_INVALID', 'provider'); END IF;
    v.provider := 'daftra';
  END IF;
  IF p_payload ? 'provider_label' THEN v.provider_label := app.ptext(p_payload, 'provider_label', 60); END IF;
  IF p_payload ? 'legacy_ref_prefix' THEN
    v_txt := upper(app.ptext(p_payload, 'legacy_ref_prefix', 7));
    IF v_txt IS NOT NULL AND v_txt !~ '^[A-Z]{2,6}-$' THEN PERFORM app.fail('MRS_INVALID', 'legacy_ref_prefix'); END IF;
    v.legacy_ref_prefix := v_txt;
  END IF;
  IF p_payload ? 'opening_date_window_days' THEN
    IF jsonb_typeof(p_payload -> 'opening_date_window_days') <> 'number' OR (p_payload ->> 'opening_date_window_days') !~ '^[0-9]{1,2}$'
       OR (p_payload ->> 'opening_date_window_days')::int > 60 THEN
      PERFORM app.fail('MRS_INVALID', 'opening_date_window_days');
    END IF;
    v.opening_date_window_days := (p_payload ->> 'opening_date_window_days')::int;
  END IF;
  -- status: a mode change forces a new probe; switching sync off / on toggles connected ⇄ disabled
  -- G5b: in live mode a subdomain change is another account: it forces a new probe too
  IF v.mode IS DISTINCT FROM v_old.mode OR (v.mode = 'live' AND v.subdomain IS DISTINCT FROM v_old.subdomain) THEN
    v.status := 'not_connected'; v.capabilities := '{}'::jsonb; v.capabilities_checked_at := NULL; v.capabilities_source := NULL;
    v.account_profile := NULL; v.account_checked_at := NULL;                                                            -- L7
  ELSIF v.sync_enabled IS DISTINCT FROM v_old.sync_enabled THEN
    IF NOT v.sync_enabled AND v_old.status = 'connected' THEN v.status := 'disabled';
    ELSIF v.sync_enabled AND v_old.status = 'disabled' THEN
      v.status := CASE WHEN v_old.last_check_status = 'ok' THEN 'connected' ELSE 'not_connected' END;
    END IF;
  END IF;
  IF v.mode <> 'mock' AND v.subdomain IS DISTINCT FROM v_old.subdomain THEN
    v.account_profile := NULL; v.account_checked_at := NULL;      -- review: another account (live_pending too): the KSA check is redone
  END IF;
  UPDATE public.daftra_connections c SET mode = v.mode, subdomain = v.subdomain, sync_enabled = v.sync_enabled,
         default_service_vat_rate = v.default_service_vat_rate, allowed_vat_rates = v.allowed_vat_rates,
         reimbursable_tax_code = v.reimbursable_tax_code, invoice_notes = v.invoice_notes, status = v.status,
         capabilities = v.capabilities, capabilities_checked_at = v.capabilities_checked_at, capabilities_source = v.capabilities_source,
         auto_draft_on_declaration = v.auto_draft_on_declaration, purchase_drafts_enabled = v.purchase_drafts_enabled,      -- L7
         opening_item = v.opening_item, purchase_item = v.purchase_item,
         provider = v.provider, provider_label = v.provider_label, legacy_ref_prefix = v.legacy_ref_prefix,                 -- AO
         opening_date_window_days = v.opening_date_window_days,
         ref_lookup_verified_at = CASE WHEN v.mode IS DISTINCT FROM v_old.mode OR v.subdomain IS DISTINCT FROM v_old.subdomain
                                       THEN NULL ELSE c.ref_lookup_verified_at END,
         ref_lookup_verified_by = CASE WHEN v.mode IS DISTINCT FROM v_old.mode OR v.subdomain IS DISTINCT FROM v_old.subdomain
                                       THEN NULL ELSE c.ref_lookup_verified_by END,
         account_profile = v.account_profile, account_checked_at = v.account_checked_at,
         target_changed_at = CASE WHEN v.mode IS DISTINCT FROM v_old.mode OR v.subdomain IS DISTINCT FROM v_old.subdomain
                                  THEN clock_timestamp() ELSE c.target_changed_at END,                                 -- review
         updated_by = auth.uid()
   WHERE c.id = v_old.id RETURNING * INTO v;
  RETURN app.bill_conn_json(p_org) || jsonb_build_object('from', v_old.status);
END $$;

-- from 20261123000100_legacy_daftra.sql (latest)
-- confirm_invoice_link(p_candidate, {confirm_number, choose_among_multiple?, note?}, p_idem_key) — approver of the transaction:
-- the visual confirmation (the Daftra number typed again) links the found Daftra invoice to the transaction as a 'linked'
-- intent (never edited by Marsa: read-only pulls). Another Daftra client = MRS_DAFTRA_CLIENT_CONFLICT (hard block); more than
-- one exact match needs choose_among_multiple + a note.
-- AO: the body after the checks moved to app.daftra_link_invoice; an opening-search candidate closes its search (trigger)
CREATE OR REPLACE FUNCTION public.confirm_invoice_link(p_candidate uuid, p_payload jsonb, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_c public.daftra_invoice_candidates; v_t public.transactions; v_replay jsonb;
        v_i public.billing_intents; v_note text; v_job jsonb; v_res jsonb;                                           -- AO
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_c FROM public.daftra_invoice_candidates c WHERE c.id = p_candidate;
  IF v_c.id IS NULL OR v_c.transaction_id IS NULL OR NOT app.has_tx_role(v_c.transaction_id, app.fin_read_roles()) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'candidate');
  END IF;
  v_t := app.g3_lock_tx(v_c.transaction_id, app.fin_approve_roles());
  PERFORM app.only_keys(p, ARRAY['confirm_number','choose_among_multiple','note']);
  v_replay := app.idem_begin('confirm_invoice_link', p_idem_key, jsonb_build_object('candidate', p_candidate, 'p', p), v_t.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO v_c FROM public.daftra_invoice_candidates c WHERE c.id = p_candidate FOR UPDATE;
  IF v_c.state = 'blocked' THEN PERFORM app.fail('MRS_DAFTRA_CLIENT_CONFLICT', 'client'); END IF;
  IF v_c.state NOT IN ('open','review') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_c.state); END IF;
  v_note := app.ptext(p, 'note', 2000);
  IF v_c.state = 'review' AND NOT coalesce(app.pbool(p, 'choose_among_multiple'), false) THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'review_required'); END IF;
  IF v_c.state = 'review' AND v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'note'); END IF;
  IF upper(regexp_replace(coalesce(app.ptext(p, 'confirm_number', 60), ''), '[^A-Za-z0-9]', '', 'g'))
     IS DISTINCT FROM upper(regexp_replace(coalesce(v_c.daftra_number, v_c.external_invoice_id), '[^A-Za-z0-9]', '', 'g')) THEN
    PERFORM app.fail('MRS_DAFTRA_CONFIRM_MISMATCH', 'confirm_number');
  END IF;
  -- AO: the link itself (client re-check, external id / final intent guards, the intent, the issued state, the pull) is
  -- app.daftra_link_invoice, shared with the automatic step-1 link of the opening search
  v_res := app.daftra_link_invoice(v_c.id, v_note, auth.uid(), false);
  v_job := v_res -> 'job';
  SELECT * INTO v_i FROM public.billing_intents i WHERE i.id = (v_res ->> 'intent_id')::uuid;
  RETURN app.idem_finish('confirm_invoice_link', p_idem_key, jsonb_build_object('intent', app.bill_intent_json(v_i),
    'candidate', (SELECT app.daftra_candidate_json(c) FROM public.daftra_invoice_candidates c WHERE c.id = v_c.id), 'job', v_job));
END $$;

-- ---------------------------------------------------------------------
-- 9. staff RPCs
-- ---------------------------------------------------------------------
-- set_daftra_write_policy(p_org, {allow_draft_update?, allow_product_create?, auto_draft_on_declaration?, purchase_drafts_enabled?,
-- opening_mode?}, p_reason) — OWNER ONLY (20261123000100 body + opening_mode 'off' | 'search_only' | 'on'; the legacy boolean
-- auto_draft_on_declaration maps to on / off and must agree with opening_mode when both are sent). Reason required; audited.
CREATE OR REPLACE FUNCTION public.set_daftra_write_policy(p_org uuid, p_payload jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_old public.daftra_connections; v public.daftra_connections; v_reason text; k text; v_mode text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.is_staff(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  IF NOT app.daftra_is_owner(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'owner_only'); END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_payload = '{}'::jsonb THEN PERFORM app.fail('MRS_REQUIRED', 'payload'); END IF;
  PERFORM app.only_keys(p_payload, ARRAY['allow_draft_update','allow_product_create','auto_draft_on_declaration','purchase_drafts_enabled','opening_mode']);
  FOREACH k IN ARRAY ARRAY['allow_draft_update','allow_product_create','auto_draft_on_declaration','purchase_drafts_enabled'] LOOP
    IF p_payload ? k AND jsonb_typeof(p_payload -> k) <> 'boolean' THEN PERFORM app.fail('MRS_INVALID', k); END IF;
  END LOOP;
  IF p_payload ? 'opening_mode' THEN
    IF jsonb_typeof(p_payload -> 'opening_mode') <> 'string' OR (p_payload ->> 'opening_mode') NOT IN ('off','search_only','on') THEN
      PERFORM app.fail('MRS_INVALID', 'opening_mode');
    END IF;
    v_mode := p_payload ->> 'opening_mode';
    IF p_payload ? 'auto_draft_on_declaration' AND (p_payload ->> 'auto_draft_on_declaration')::boolean IS DISTINCT FROM (v_mode = 'on') THEN
      PERFORM app.fail('MRS_INVALID', 'opening_mode');
    END IF;
  ELSIF p_payload ? 'auto_draft_on_declaration' THEN
    v_mode := CASE WHEN (p_payload ->> 'auto_draft_on_declaration')::boolean THEN 'on' ELSE 'off' END;
  END IF;
  v_reason := app.fin_note(p_reason, 'reason', 500);
  INSERT INTO public.daftra_connections (org_id, created_by, updated_by) VALUES (p_org, auth.uid(), auth.uid()) ON CONFLICT (org_id) DO NOTHING;
  SELECT * INTO v_old FROM public.daftra_connections c WHERE c.org_id = p_org FOR UPDATE;
  UPDATE public.daftra_connections c SET
    allow_draft_update = coalesce((p_payload ->> 'allow_draft_update')::boolean, c.allow_draft_update),
    allow_product_create = coalesce((p_payload ->> 'allow_product_create')::boolean, c.allow_product_create),
    opening_mode = coalesce(v_mode, c.opening_mode),
    auto_draft_on_declaration = coalesce(v_mode, c.opening_mode) = 'on',
    purchase_drafts_enabled = coalesce((p_payload ->> 'purchase_drafts_enabled')::boolean, c.purchase_drafts_enabled),
    policy_changed_by = auth.uid(), policy_changed_at = now(), policy_reason = v_reason, updated_by = auth.uid()
   WHERE c.id = v_old.id RETURNING * INTO v;
  RETURN app.bill_conn_json(p_org) || jsonb_build_object('from', jsonb_build_object('allow_draft_update', v_old.allow_draft_update,
                                                                                    'allow_product_create', v_old.allow_product_create,
                                                                                    'auto_draft_on_declaration', v_old.auto_draft_on_declaration,
                                                                                    'opening_mode', v_old.opening_mode,
                                                                                    'purchase_drafts_enabled', v_old.purchase_drafts_enabled));
END $$;

-- retry_daftra_opening(p_tx, p_idem_key) — finance writer of the transaction (20261123000100 body): an existing opening
-- intent re-queues its failed push job; otherwise the SEARCH runs again (a decided-but-open search is replaced; a running one
-- is returned). Mode off → MRS_BAD_TRANSITION opening_disabled; a transaction that is not «نشطة» → not_eligible.
CREATE OR REPLACE FUNCTION public.retry_daftra_opening(p_tx uuid, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions; v_replay jsonb; v_i public.billing_intents; v_j public.billing_sync_jobs; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  v_t := app.g3_lock_tx(p_tx, app.fin_write_roles());
  v_replay := app.idem_begin('retry_daftra_opening', p_idem_key, jsonb_build_object('transaction', p_tx), v_t.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF coalesce((SELECT c.opening_mode FROM public.daftra_connections c WHERE c.org_id = v_t.org_id), 'off') = 'off' THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'opening_disabled');
  END IF;
  SELECT * INTO v_i FROM public.billing_intents i WHERE i.transaction_id = v_t.id AND i.origin = 'opening' AND i.status <> 'cancelled';
  IF v_i.id IS NOT NULL THEN
    SELECT * INTO v_j FROM public.billing_sync_jobs j WHERE j.intent_id = v_i.id AND j.kind = 'invoice_push' ORDER BY j.created_at DESC, j.id DESC LIMIT 1;
    IF v_j.status IN ('failed','dead') THEN
      v_res := jsonb_build_object('status', 'retried', 'intent_id', v_i.id, 'job', public.retry_billing_job(v_j.id));
    ELSE
      v_res := jsonb_build_object('status', 'exists', 'intent_id', v_i.id, 'job_status', v_j.status);
    END IF;
  ELSE
    v_res := app.daftra_opening_try(v_t.id, 'retry');
    IF v_res ->> 'status' = 'skipped' THEN PERFORM app.fail('MRS_BAD_TRANSITION', coalesce(v_res ->> 'reason', 'not_eligible')); END IF;
  END IF;
  RETURN app.idem_finish('retry_daftra_opening', p_idem_key, v_res);
END $$;

-- opening_create_after_review(p_tx, p_reason, p_idem_key) — approver of the transaction: the open search found candidates and
-- staff rejected every one of them (no open / review / blocked candidate left on the transaction) → the opening draft
-- (mode on only). A search that is searching / incomplete / failed never leads to a draft: retry the search instead.
-- → {status: queued | blocked | exists, intent_id?, job?, search_id}
CREATE OR REPLACE FUNCTION public.opening_create_after_review(p_tx uuid, p_reason text, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions; v_replay jsonb; v_reason text; v_s public.daftra_opening_searches; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  v_t := app.g3_lock_tx(p_tx, app.fin_approve_roles());
  v_reason := app.fin_note(p_reason, 'reason', 500);
  v_replay := app.idem_begin('opening_create_after_review', p_idem_key, jsonb_build_object('transaction', p_tx, 'reason', v_reason), v_t.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF coalesce((SELECT c.opening_mode FROM public.daftra_connections c WHERE c.org_id = v_t.org_id), 'off') <> 'on' THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'opening_disabled');
  END IF;
  IF EXISTS (SELECT 1 FROM public.billing_intents i WHERE i.transaction_id = v_t.id AND i.status <> 'cancelled'
                AND (i.origin = 'opening' OR i.purpose_key = 'F')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'intent_exists');
  END IF;
  SELECT * INTO v_s FROM public.daftra_opening_searches s
   WHERE s.transaction_id = v_t.id AND s.state IN ('searching','candidates','incomplete') FOR UPDATE;
  IF v_s.id IS NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'no_search'); END IF;
  IF v_s.state <> 'candidates' THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_s.state); END IF;
  IF EXISTS (SELECT 1 FROM public.daftra_invoice_candidates c WHERE c.transaction_id = v_t.id AND c.state IN ('open','review','blocked')) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'candidates_open');
  END IF;
  v_res := app.daftra_opening_create(v_t.id, 'review', v_s.id);
  IF v_res ->> 'status' = 'queued' THEN
    UPDATE public.daftra_invoice_candidates c SET state = 'superseded' WHERE c.search_id = v_s.id AND c.state = 'partial';
    UPDATE public.daftra_opening_searches s SET state = 'none_created', intent_id = (v_res ->> 'intent_id')::uuid, decided_at = now(),
           decision = s.decision || jsonb_build_object('reason', 'created_after_review', 'reviewed_by', auth.uid(), 'note', v_reason)
     WHERE s.id = v_s.id;
    PERFORM app.opening_check_resolve(v_t.id, 'created_after_review', (v_res ->> 'intent_id')::uuid);
  END IF;
  PERFORM app.bill_event(v_t.org_id, v_t.id, 'opening_after_review', 'daftra_opening_search', v_s.id,
    jsonb_build_object('status', v_res ->> 'status', 'intent_id', v_res -> 'intent_id'));
  RETURN app.idem_finish('opening_create_after_review', p_idem_key, v_res || jsonb_build_object('search_id', v_s.id));
END $$;

-- stamp_daftra_ref_lookup_verified(p_org, p_verified, p_reason) — OWNER ONLY: true stamps the reference "none" proof
-- (daftra_connections.ref_lookup_verified_at) and needs a connected org whose last probe showed po_number kept on the
-- platform's invoices (capability invoices.search_by_reference supported, evidence «po_number kept»); false clears it.
-- Reason required; audited (policy_* columns + audit_log).
CREATE OR REPLACE FUNCTION public.stamp_daftra_ref_lookup_verified(p_org uuid, p_verified boolean, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_old public.daftra_connections; v_reason text; v_cap jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.is_staff(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  IF NOT app.daftra_is_owner(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'owner_only'); END IF;
  IF p_verified IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'verified'); END IF;
  v_reason := app.fin_note(p_reason, 'reason', 500);
  SELECT * INTO v_old FROM public.daftra_connections c WHERE c.org_id = p_org FOR UPDATE;
  IF v_old.id IS NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'not_connected'); END IF;
  IF p_verified THEN
    v_cap := v_old.capabilities -> 'invoices.search_by_reference';
    IF v_old.status IS DISTINCT FROM 'connected' OR v_old.capabilities_checked_at IS NULL
       OR coalesce(v_cap ->> 'supported', 'false') <> 'true' OR coalesce(v_cap ->> 'evidence', '') !~* 'po_number kept' THEN
      PERFORM app.fail('MRS_BAD_TRANSITION', 'probe_required');
    END IF;
  END IF;
  UPDATE public.daftra_connections c SET ref_lookup_verified_at = CASE WHEN p_verified THEN now() END,
         ref_lookup_verified_by = CASE WHEN p_verified THEN auth.uid() END,
         policy_changed_by = auth.uid(), policy_changed_at = now(), policy_reason = v_reason, updated_by = auth.uid()
   WHERE c.id = v_old.id;
  RETURN app.bill_conn_json(p_org) || jsonb_build_object('from', jsonb_build_object('ref_lookup_verified_at', v_old.ref_lookup_verified_at));
END $$;

-- tx_invoice_status_bulk(p_tx uuid[] ≤ 500) — finance readers: the invoice column of a list (archive queue), one entry per
-- readable transaction in the given order (others are left out):
--   {transaction_id, ref, status: green | yellow | grey, reason, daftra_number, intent_status, search_state}
--   green  = an issued intent with its external invoice id (reason issued);
--   yellow = an intent not issued yet (draft), a live candidate (candidates), or a search searching / candidates / incomplete /
--            blocked / failed (search_<state>);
--   grey   = none of these (none: no invoice; a draft opens at activation / approval).
CREATE OR REPLACE FUNCTION public.tx_invoice_status_bulk(p_tx uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_tx IS NULL OR cardinality(p_tx) > 500 THEN PERFORM app.fail('MRS_INVALID', 'transactions'); END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('transaction_id', t.id, 'ref', t.ref,
             'status', CASE WHEN iss.id IS NOT NULL THEN 'green'
                            WHEN dr.id IS NOT NULL OR cand.n > 0 OR s.state IN ('searching','candidates','incomplete','blocked','failed') THEN 'yellow'
                            ELSE 'grey' END,
             'reason', CASE WHEN iss.id IS NOT NULL THEN 'issued' WHEN dr.id IS NOT NULL THEN 'draft' WHEN cand.n > 0 THEN 'candidates'
                            WHEN s.state IN ('searching','candidates','incomplete','blocked','failed') THEN 'search_' || s.state ELSE 'none' END,
             'daftra_number', coalesce(iss.daftra_number, dr.daftra_number),
             'intent_status', coalesce(iss.status, dr.status),
             'search_state', s.state) ORDER BY x.o)
      FROM (SELECT DISTINCT ON (u.id) u.id, u.o FROM unnest(p_tx) WITH ORDINALITY u(id, o) WHERE u.id IS NOT NULL ORDER BY u.id, u.o) x
      JOIN public.transactions t ON t.id = x.id
      LEFT JOIN LATERAL (SELECT i.id, i.daftra_number, i.status FROM public.billing_intents i
                          WHERE i.transaction_id = t.id AND i.status = 'issued' AND i.external_invoice_id IS NOT NULL
                          ORDER BY i.created_at DESC, i.id DESC LIMIT 1) iss ON true
      LEFT JOIN LATERAL (SELECT i.id, i.daftra_number, i.status FROM public.billing_intents i
                          WHERE i.transaction_id = t.id AND i.status NOT IN ('issued','cancelled')
                          ORDER BY i.created_at DESC, i.id DESC LIMIT 1) dr ON true
      LEFT JOIN LATERAL (SELECT count(*)::int n FROM public.daftra_invoice_candidates c
                          WHERE c.transaction_id = t.id AND c.state IN ('open','review','blocked','partial')) cand ON true
      LEFT JOIN LATERAL (SELECT o.state FROM public.daftra_opening_searches o
                          WHERE o.transaction_id = t.id AND o.state <> 'superseded'
                          ORDER BY o.created_at DESC, o.id DESC LIMIT 1) s ON true
     WHERE app.has_tx_role(t.id, app.fin_read_roles())), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------
-- 10. conversion: the searches are deleted with the transactions
-- ---------------------------------------------------------------------
-- from 20261216011100_tx_stage_actions.sql (latest), lines changed are marked «AO»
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
-- 11. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--     restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tg_daftra_conn_opening_mode(), app.opening_eligible(uuid, boolean), app.opening_ref_norm(text),
  app.opening_refs(uuid), app.opening_search_json(public.daftra_opening_searches), app.opening_check_resolve(uuid, text, uuid),
  app.daftra_link_invoice(uuid, text, uuid, boolean), app.daftra_opening_create(uuid, text, uuid), app.opening_hook(uuid, uuid, text, uuid),
  app.tg_daftra_opening_tx(), app.opening_candidate(public.billing_sync_jobs, uuid, jsonb, text),
  app.daftra_apply_opening(public.billing_sync_jobs, jsonb), app.tg_opening_job(), app.tg_opening_intent(), app.tg_opening_tx_cancel(),
  app.daftra_opening_try(uuid, text), app.tg_daftra_opening(), app.daftra_apply_lookup(public.billing_sync_jobs, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION app.bill_conn_json(uuid), app.bill_job_context(public.billing_sync_jobs, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.daftra_complete_job(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.daftra_complete_job(uuid, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.tx_billing(uuid), public.save_daftra_connection(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tx_billing(uuid), public.save_daftra_connection(uuid, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.set_daftra_write_policy(uuid, jsonb, text), public.retry_daftra_opening(uuid, uuid),
  public.confirm_invoice_link(uuid, jsonb, uuid), public.opening_create_after_review(uuid, text, uuid),
  public.stamp_daftra_ref_lookup_verified(uuid, boolean, text), public.tx_invoice_status_bulk(uuid[])
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_daftra_write_policy(uuid, jsonb, text), public.retry_daftra_opening(uuid, uuid),
  public.confirm_invoice_link(uuid, jsonb, uuid), public.opening_create_after_review(uuid, text, uuid),
  public.stamp_daftra_ref_lookup_verified(uuid, boolean, text), public.tx_invoice_status_bulk(uuid[])
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261217000100', 'acct_opening_search')
ON CONFLICT (version) DO NOTHING;
