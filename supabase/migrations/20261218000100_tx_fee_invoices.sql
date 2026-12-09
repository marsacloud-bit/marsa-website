-- =====================================================================
-- 20261218000100_tx_fee_invoices — the owner's new transaction flow, phase 5 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §ج3-ج «فواتير المعاملة وسداداتها», decisions approved by the owner on 2026-12-09): the fee invoices of a transaction (port,
-- discharge, extension, delivery order …) are read once on the transaction page, follow the checklist answers, and are listed
-- in a finance statement; the accountant records them in the payments register with one click (never automatically)
--   1. document kind 'fee_invoice' («فاتورة سداد»): app.document_kinds() re-created as a superset (the CHECKs read it at call
--      time), its label, the inbox lists (msg_sensitive_kinds, msg_category_doc_kinds freight_charges, the contact
--      authorization CHECK now reads app.document_kinds()).
--   2. public.tx_fee_types: the fee invoice types (settings, edited by the org admin only through RLS; no DELETE: deactivate).
--      action_code = the checklist item code (tx_stage_actions.code) whose answers feed the type; service_code = the
--      org_service_items code used to prefill the payment; default_party_id = the usual issuer; red_after_days (0..60,
--      DEFAULT 3) = days after which an unpaid invoice without a due date turns red. Seeded for every org (port / discharge /
--      extension / delivery_order / other), and through trg_seed_tx_fee_types for every new org.
--   3. public.tx_fee_invoices: one row per fee invoice of a transaction (business state; written ONLY by the RPCs below and by
--      the checklist trigger; staff of the transaction's branch read through RLS; audited; hidden, never deleted; optimistic
--      lock by version). status unpaid | paid | undocumented (archive, unknown payer) is a state machine; payer office | client
--      mirrors the office_client answer kind. The AI reading (ai_usage_id + read_fields) is stored on the row once confirmed
--      by staff: the caller's own 'ok' reading of the row's document (claimable + source sha256), immutable once set.
--   4. one entry, two places: an AFTER trigger on tx_action_answers (insert / value / document change / delete) keeps the row
--      of the item in step (app.fee_sync_answers): requested / exists = yes, a paid / payer answer or an attached file creates
--      (or adopts the reading's) row; paid + payer → paid; paid no / cleared → unpaid; an archive answer without payer →
--      undocumented; the item cleared / answered «no» → the row goes back to unpaid and a checklist-only row is hidden
--      ('checklist_cleared'); answered again → a newer reading row of the type is adopted, else the row comes back with its
--      state recomputed. A file on the paid / payer answer is the receipt, an invoice-kind file on another question the
--      invoice. Editing the row never rewrites the checklist answers. A row with a recorded payment keeps its payment state
--      (answers and save_tx_fee_invoice cannot change amount / numbers / status / payer under it); an answer never voids a
--      payment. save_tx_fee_invoice with no id fills the item's empty checklist row of the same type (one row per invoice);
--      a new row on an archive transaction defaults to undocumented.
--   5. mismatch (plain SQL, computed live): importer (read ≠ clients.fasah_importer_no), bl (read ∉ the transaction's B/Ls),
--      container (a read container ∉ the transaction's containers). Tone: red (unpaid and overdue: due date passed, or no due
--      date and older than red_after_days; never on an archive / cancelled transaction) > yellow (a mismatch) > green (paid +
--      proof: a receipt file or a recorded payment) ; grey = undocumented.
--   6. RPCs: save_tx_fee_invoice (operations writers of the branch), hide_tx_fee_invoice (operations or finance writers),
--      tx_fee_invoices (the rows of one transaction), get_tx_fee_invoice (one row + the machine reading),
--      list_tx_fee_invoices (finance readers: the statement, filters / period / totals), record_fee_invoice_payment (finance
--      writers: app.pay_record — the same checks as the payments register — then the payment id is linked to the row and to
--      the item's paid / payer answers, atomically). log_report_export / app.rpt_export_keys + the report_exports CHECK: the
--      report 'tx_fees' (finance gate).
--   7. conversion: the types are kept (configuration), the invoices deleted with the transactions.
--
--   JSON contract (app.fee_row): {id, transaction_id, tx_ref, branch_id, client_id, client_name, is_archive, tx_cancelled,
--     fee_type:{id, code, label_ar, label_en, service_code, default_party_id, red_after_days}, issuer_party_id, issuer_name
--     (typed name, else the party's name), invoice_no, payment_no, amount, vat_amount, invoice_date, due_date, date
--     (coalesce(invoice_date, the Riyadh creation day)), importer_no_read, bl_read, containers_read[], document_id, status,
--     payer, paid_at, receipt_document_id, has_proof, disbursement:{id, ref, status, review_status, movement_type,
--     paid_amount} | {linked:true} (non-finance) | null, linked_at, mismatch[], tone, source, action_id, action_code, note,
--     has_reading, hidden, hidden_at, hide_reason, can_record, version, created_at, updated_at}.
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, ON CONFLICT, the seed skips an org that has types).
--   Down-path: DROP FUNCTION public.save_tx_fee_invoice(uuid, jsonb, uuid, int, uuid), public.hide_tx_fee_invoice(uuid, int,
--   text), public.tx_fee_invoices(uuid), public.get_tx_fee_invoice(uuid), public.list_tx_fee_invoices(uuid, jsonb),
--   public.record_fee_invoice_payment(uuid, jsonb, uuid) and the app.fee_* / app.seed_tx_fee_types / app.tg_* helpers of this
--   file; DROP TRIGGER trg_fee_sync ON public.tx_action_answers, trg_seed_tx_fee_types ON public.organizations; DROP TABLE
--   public.tx_fee_invoices, public.tx_fee_types; re-create app.document_kinds (20261031000200 body), app.msg_sensitive_kinds /
--   app.msg_category_doc_kinds and the msg_contact_authorizations may_receive_kinds CHECK (20261107000100 bodies),
--   app.rpt_export_keys, public.log_report_export and the report_exports CHECK (20261124000100 bodies), app.convert_keep_tables
--   (20261216011100 body), app.convert_delete_tables (20261217000100 body); DELETE FROM public.status_labels WHERE domain IN
--   ('tx_fee_status','tx_fee_payer','tx_fee_source','tx_fee_tone','tx_fee_mismatch') OR (domain = 'document_kind' AND code =
--   'fee_invoice') OR (domain = 'report_kind' AND code = 'tx_fees'); DELETE FROM public.schema_versions WHERE version =
--   '20261218000100'. (Documents already stored with kind 'fee_invoice' must be re-classified first.)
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261217000100')
     OR to_regclass('public.tx_action_answers') IS NULL OR to_regprocedure('app.pay_record(jsonb,public.client_disbursements)') IS NULL THEN
    RAISE EXCEPTION 'TX FEE INVOICES preflight: apply tx_stage_actions (20261216011100) and acct_opening_search (20261217000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. the document kind «فاتورة سداد» + labels
-- ---------------------------------------------------------------------
-- from 20261031000200_operations.sql (latest), lines changed are marked «FEE» (a superset: nothing removed)
CREATE OR REPLACE FUNCTION app.document_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['bill_of_lading','commercial_invoice','packing_list','certificate_of_origin','saber_certificate',
               'customs_declaration','delivery_order','appointment','container_delivery_eir','empty_return_note',
               'empty_return_receipt','operator_invoice','government_doc','import_file',
               'fee_invoice',                                                                                -- FEE
               'other']
$$;

-- from 20261107000100_g6b_inbox.sql (latest), lines changed are marked «FEE»
CREATE OR REPLACE FUNCTION app.msg_sensitive_kinds() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['commercial_invoice','customs_declaration','bill_of_lading','certificate_of_origin','saber_certificate',
               'operator_invoice','government_doc','import_file','packing_list',
               'fee_invoice']                                                                                -- FEE
$$;

-- from 20261107000100_g6b_inbox.sql (latest), lines changed are marked «FEE»
CREATE OR REPLACE FUNCTION app.msg_category_doc_kinds(p_category text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_category WHEN 'telex_release' THEN ARRAY['bill_of_lading']
                         WHEN 'delivery_order' THEN ARRAY['bill_of_lading','delivery_order']
                         WHEN 'freight_charges' THEN ARRAY['operator_invoice','fee_invoice']                -- FEE
                         WHEN 'appointment' THEN ARRAY['appointment','container_delivery_eir']
                         WHEN 'empty_return' THEN ARRAY['empty_return_note','empty_return_receipt','container_delivery_eir']
                         ELSE '{}'::text[] END
$$;

-- a contact may be authorized to receive any document kind of the platform (the literal list of 20261107000100 did not
-- know the new kind): the CHECK now reads app.document_kinds()
ALTER TABLE public.msg_contact_authorizations DROP CONSTRAINT IF EXISTS msg_contact_authorizations_may_receive_kinds_check;
ALTER TABLE public.msg_contact_authorizations ADD CONSTRAINT msg_contact_authorizations_may_receive_kinds_check
  CHECK (may_receive_kinds <@ app.document_kinds());

INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('document_kind', 'fee_invoice', 12, 'فاتورة سداد (موانئ / تفريغ / تمديد / إذن تسليم)', 'Fee invoice (port / discharge / extension / DO)', false),
  ('tx_fee_status', 'unpaid', 1, 'غير مسددة', 'Unpaid', false),
  ('tx_fee_status', 'paid', 2, 'مسددة', 'Paid', false),
  ('tx_fee_status', 'undocumented', 3, 'غير موثّق — أرشيف', 'Undocumented — archive', false),
  ('tx_fee_payer', 'office', 1, 'المكتب', 'Office', false),
  ('tx_fee_payer', 'client', 2, 'العميل', 'Client', false),
  ('tx_fee_source', 'reading', 1, 'من القراءة', 'From the reading', false),
  ('tx_fee_source', 'manual', 2, 'يدوي', 'Manual', false),
  ('tx_fee_source', 'checklist', 3, 'من الإجراءات', 'From the checklist', false),
  ('tx_fee_source', 'archive', 4, 'أرشيف', 'Archive', false),
  ('tx_fee_tone', 'red', 1, 'متأخرة', 'Overdue', false),
  ('tx_fee_tone', 'yellow', 2, 'تختلف عن المعاملة', 'Differs from the transaction', false),
  ('tx_fee_tone', 'green', 3, 'مسددة ومعها إثبات', 'Paid with proof', false),
  ('tx_fee_tone', 'grey', 4, 'غير موثّق — أرشيف', 'Undocumented — archive', false),
  ('tx_fee_mismatch', 'importer', 1, 'رقم المستورد لا يطابق العميل', 'Importer number does not match the client', false),
  ('tx_fee_mismatch', 'bl', 2, 'البوليصة ليست في المعاملة', 'B/L is not on the transaction', false),
  ('tx_fee_mismatch', 'container', 3, 'حاوية ليست في المعاملة', 'Container is not on the transaction', false),
  ('report_kind', 'tx_fees', 12, 'فواتير المعاملات وسداداتها', 'Transaction fee invoices', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. the fee invoice types (settings)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tx_fee_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  code             text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  label_ar         text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 80),
  label_en         text CHECK (char_length(label_en) BETWEEN 1 AND 80),
  sort_order       int NOT NULL DEFAULT 10 CHECK (sort_order BETWEEN 1 AND 999),
  action_code      text CHECK (action_code ~ '^[a-z][a-z0-9_]{1,39}$'),        -- tx_stage_actions.code feeding this type
  service_code     text CHECK (char_length(service_code) BETWEEN 2 AND 40),   -- org_service_items.code (payment prefill)
  default_party_id uuid,                                                      -- the usual issuer
  red_after_days   int NOT NULL DEFAULT 3 CHECK (red_after_days BETWEEN 0 AND 60),
  operation        text CHECK (operation ~ '^[a-z][a-z0-9_]{1,29}$'),           -- NULL = any
  mode             text CHECK (mode ~ '^[a-z][a-z0-9_]{1,29}$'),                -- NULL = any
  transaction_type text CHECK (transaction_type ~ '^[a-z][a-z0-9_]{1,29}$'),    -- NULL = any
  hidden           boolean NOT NULL DEFAULT false,
  is_active        boolean NOT NULL DEFAULT true,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);
-- the usual issuer: a single-column FK with ON DELETE SET NULL, because the types are KEPT by a conversion while the parties
-- are deleted (app.convert_keep_tables / convert_delete_tables); the same-org rule is checked by trg_norm below
ALTER TABLE public.tx_fee_types DROP CONSTRAINT IF EXISTS tx_fee_types_party_fk;
ALTER TABLE public.tx_fee_types ADD CONSTRAINT tx_fee_types_party_fk FOREIGN KEY (default_party_id)
  REFERENCES public.parties(id) ON DELETE SET NULL;
COMMENT ON TABLE public.tx_fee_types IS 'Owner phase 5 (20261218000100): the fee invoice types of an org (settings: port / discharge / extension / delivery order …). action_code links a checklist item (tx_stage_actions.code), service_code the payment service item. Edited by the org admin; deactivate, never delete.';
CREATE UNIQUE INDEX IF NOT EXISTS tx_fee_types_code_uidx ON public.tx_fee_types (org_id, code) WHERE is_active;
CREATE INDEX IF NOT EXISTS tx_fee_types_org_idx ON public.tx_fee_types (org_id, sort_order);

CREATE OR REPLACE FUNCTION app.tg_tx_fee_types_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.code := lower(btrim(NEW.code));
  NEW.label_ar := btrim(NEW.label_ar);
  NEW.label_en := nullif(btrim(coalesce(NEW.label_en, '')), '');
  NEW.action_code := nullif(lower(btrim(coalesce(NEW.action_code, ''))), '');
  NEW.service_code := nullif(btrim(coalesce(NEW.service_code, '')), '');
  NEW.operation := nullif(lower(btrim(coalesce(NEW.operation, ''))), '');
  NEW.mode := nullif(lower(btrim(coalesce(NEW.mode, ''))), '');
  NEW.transaction_type := nullif(lower(btrim(coalesce(NEW.transaction_type, ''))), '');
  -- the service item must exist in the org (it prefills the payment; app.pay_record checks it is active at save time)
  IF NEW.service_code IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.service_code IS DISTINCT FROM OLD.service_code)
     AND NOT EXISTS (SELECT 1 FROM public.org_service_items s WHERE s.org_id = NEW.org_id AND s.code = NEW.service_code) THEN
    PERFORM app.fail('MRS_INVALID', 'service_code');
  END IF;
  -- the usual issuer: a party of the same org
  IF NEW.default_party_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.default_party_id IS DISTINCT FROM OLD.default_party_id)
     AND NOT EXISTS (SELECT 1 FROM public.parties pa WHERE pa.id = NEW.default_party_id AND pa.org_id = NEW.org_id) THEN
    PERFORM app.fail('MRS_INVALID', 'default_party_id');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_norm ON public.tx_fee_types;
CREATE TRIGGER trg_norm BEFORE INSERT OR UPDATE ON public.tx_fee_types FOR EACH ROW EXECUTE FUNCTION app.tg_tx_fee_types_before();
DROP TRIGGER IF EXISTS trg_touch ON public.tx_fee_types;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.tx_fee_types FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
DROP TRIGGER IF EXISTS trg_stamp ON public.tx_fee_types;
CREATE TRIGGER trg_stamp BEFORE INSERT ON public.tx_fee_types FOR EACH ROW EXECUTE FUNCTION app.tg_stamp_creator();
DROP TRIGGER IF EXISTS trg_guard ON public.tx_fee_types;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.tx_fee_types
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'code', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_audit ON public.tx_fee_types;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.tx_fee_types FOR EACH ROW EXECUTE FUNCTION app.tg_audit();

ALTER TABLE public.tx_fee_types ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tx_fee_types FROM PUBLIC, anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER, DELETE ON public.tx_fee_types FROM authenticated;
SELECT app.drop_policies('tx_fee_types');
CREATE POLICY tx_fee_types_select ON public.tx_fee_types FOR SELECT TO authenticated USING (app.is_staff(org_id));
CREATE POLICY tx_fee_types_insert ON public.tx_fee_types FOR INSERT TO authenticated
  WITH CHECK (app.has_role(org_id, ARRAY['admin']));
CREATE POLICY tx_fee_types_update ON public.tx_fee_types FOR UPDATE TO authenticated
  USING (app.has_role(org_id, ARRAY['admin'])) WITH CHECK (app.has_role(org_id, ARRAY['admin']));
GRANT SELECT, INSERT, UPDATE ON public.tx_fee_types TO authenticated;

-- ---------------------------------------------------------------------
-- 3. the fee invoices (business state; written only by the RPCs and the checklist trigger)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tx_fee_invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL,
  branch_id           uuid NOT NULL,
  transaction_id      uuid NOT NULL,
  fee_type_id         uuid NOT NULL,
  issuer_party_id     uuid,
  issuer_name         text CHECK (char_length(issuer_name) BETWEEN 1 AND 200),
  invoice_no          text CHECK (char_length(invoice_no) BETWEEN 1 AND 60),
  invoice_norm        text,
  payment_no          text CHECK (payment_no ~ '^[0-9]{1,30}$'),               -- SADAD bill no. (the payments register limit)
  amount              numeric(14,2) CHECK (amount > 0),                          -- SAR
  vat_amount          numeric(14,2) CHECK (vat_amount >= 0),
  invoice_date        date,
  due_date            date,
  importer_no_read    text CHECK (char_length(importer_no_read) BETWEEN 1 AND 30),
  bl_read             text CHECK (char_length(bl_read) BETWEEN 1 AND 40),
  containers_read     text[] NOT NULL DEFAULT '{}' CHECK (cardinality(containers_read) <= 50),
  document_id         uuid,
  status              text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid','undocumented')),
  payer               text CHECK (payer IN ('office','client')),
  paid_at             date,
  receipt_document_id uuid,
  source              text NOT NULL CHECK (source IN ('reading','manual','checklist','archive')),
  action_id           uuid,
  disbursement_id     uuid,
  linked_at           timestamptz,
  linked_by           uuid,
  ai_usage_id         uuid,
  read_fields         jsonb CHECK (jsonb_typeof(read_fields) = 'object' AND octet_length(read_fields::text) <= 16384),
  read_at             timestamptz,
  note                text CHECK (char_length(note) <= 500),
  hidden_at           timestamptz,
  hidden_by           uuid,
  hide_reason         text CHECK (char_length(hide_reason) BETWEEN 1 AND 300),
  version             int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tx_fee_invoices_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id),
  CONSTRAINT tx_fee_invoices_branch_fk FOREIGN KEY (branch_id, org_id) REFERENCES public.branches(id, org_id),
  CONSTRAINT tx_fee_invoices_type_fk FOREIGN KEY (fee_type_id, org_id) REFERENCES public.tx_fee_types(id, org_id),
  CONSTRAINT tx_fee_invoices_party_fk FOREIGN KEY (issuer_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT tx_fee_invoices_doc_fk FOREIGN KEY (document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT tx_fee_invoices_receipt_fk FOREIGN KEY (receipt_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT tx_fee_invoices_action_fk FOREIGN KEY (action_id, org_id) REFERENCES public.tx_stage_actions(id, org_id),
  CONSTRAINT tx_fee_invoices_disb_fk FOREIGN KEY (disbursement_id, org_id) REFERENCES public.client_disbursements(id, org_id),
  CONSTRAINT tx_fee_invoices_payer_chk CHECK ((status = 'paid') = (payer IS NOT NULL)),
  CONSTRAINT tx_fee_invoices_vat_chk CHECK (vat_amount IS NULL OR amount IS NULL OR vat_amount <= amount),
  CONSTRAINT tx_fee_invoices_ai_chk CHECK ((ai_usage_id IS NULL) = (read_fields IS NULL)),
  CONSTRAINT tx_fee_invoices_link_chk CHECK ((disbursement_id IS NULL) = (linked_at IS NULL)),
  CONSTRAINT tx_fee_invoices_hidden_chk CHECK ((hidden_at IS NULL) = (hide_reason IS NULL)),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.tx_fee_invoices IS 'Owner phase 5 (20261218000100): the fee invoices of a transaction (port / discharge / extension / delivery order …): read once, kept in step with the checklist answers, listed in the finance statement «فواتير المعاملات وسداداتها», linked to the payments register by record_fee_invoice_payment. Written only through the RPCs / the checklist trigger; hidden, never deleted.';
CREATE INDEX IF NOT EXISTS tx_fee_invoices_tx_idx ON public.tx_fee_invoices (org_id, transaction_id);
CREATE INDEX IF NOT EXISTS tx_fee_invoices_status_idx ON public.tx_fee_invoices (org_id, status, due_date) WHERE hidden_at IS NULL;
CREATE INDEX IF NOT EXISTS tx_fee_invoices_disb_idx ON public.tx_fee_invoices (disbursement_id) WHERE disbursement_id IS NOT NULL;
-- the same issuer (party, else typed name, else the type) + the same invoice number once among the live rows of the org
CREATE UNIQUE INDEX IF NOT EXISTS tx_fee_invoices_number_uidx ON public.tx_fee_invoices
  (org_id, coalesce(issuer_party_id::text, 'n:' || lower(issuer_name), 't:' || fee_type_id::text), invoice_norm)
  WHERE hidden_at IS NULL AND invoice_norm IS NOT NULL;
-- one checklist-fed row per item
CREATE UNIQUE INDEX IF NOT EXISTS tx_fee_invoices_action_uidx ON public.tx_fee_invoices (transaction_id, action_id)
  WHERE action_id IS NOT NULL AND hidden_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tx_fee_invoices_usage_uidx ON public.tx_fee_invoices (ai_usage_id) WHERE ai_usage_id IS NOT NULL;

-- the comparison form of a B/L / importer number: digits 0-9, upper case, no spaces or hyphens
CREATE OR REPLACE FUNCTION app.fee_ident_norm(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT nullif(upper(regexp_replace(app.to_western(coalesce(p, '')), '[[:space:]-]+', '', 'g')), '')
$$;

-- normalises and validates a row (definer rights: the AI usage ledger is not readable by the API roles)
CREATE OR REPLACE FUNCTION app.tg_tx_fee_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions; v_sha text; v_c text; v_arr text[] := '{}';
BEGIN
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = NEW.transaction_id;
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := coalesce(auth.uid(), NEW.created_by);
    NEW.created_at := now();
    NEW.version := 1;
    NEW.branch_id := coalesce(v_tx.branch_id, NEW.branch_id);       -- always the transaction's branch
  ELSE
    NEW.version := OLD.version + 1;
    NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
    -- the confirmed machine reading is immutable once stored
    IF OLD.ai_usage_id IS NOT NULL AND (NEW.ai_usage_id IS DISTINCT FROM OLD.ai_usage_id OR NEW.read_fields IS DISTINCT FROM OLD.read_fields) THEN
      PERFORM app.fail('MRS_INVALID', 'ai_usage_id');
    END IF;
    -- the reading belongs to the row's file: once stored, the file cannot be swapped for one that was not read
    IF OLD.ai_usage_id IS NOT NULL AND NEW.document_id IS DISTINCT FROM OLD.document_id THEN
      PERFORM app.fail('MRS_INVALID', 'document_id');
    END IF;
    IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
       OR NEW.org_id IS DISTINCT FROM OLD.org_id THEN
      PERFORM app.fail('MRS_INVALID', 'transaction');
    END IF;
  END IF;
  NEW.issuer_name := nullif(btrim(coalesce(NEW.issuer_name, '')), '');
  NEW.invoice_no := nullif(btrim(app.to_western(coalesce(NEW.invoice_no, ''))), '');
  NEW.invoice_norm := app.pay_inv_key(NEW.invoice_no);
  NEW.payment_no := nullif(regexp_replace(app.to_western(coalesce(NEW.payment_no, '')), '[[:space:]-]+', '', 'g'), '');
  NEW.importer_no_read := nullif(upper(regexp_replace(app.to_western(coalesce(NEW.importer_no_read, '')), '[[:space:]]+', '', 'g')), '');
  NEW.bl_read := nullif(upper(regexp_replace(app.to_western(coalesce(NEW.bl_read, '')), '[[:space:]]+', '', 'g')), '');
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.hide_reason := nullif(btrim(coalesce(NEW.hide_reason, '')), '');
  IF NEW.payment_no IS NOT NULL AND NEW.payment_no !~ '^[0-9]{1,30}$' THEN PERFORM app.fail('MRS_INVALID', 'payment_no'); END IF;
  -- containers: ISO 6346 form without spaces, upper case, each once
  FOREACH v_c IN ARRAY coalesce(NEW.containers_read, '{}') LOOP
    v_c := app.rpt_norm_container(v_c);
    CONTINUE WHEN v_c IS NULL;
    IF v_c !~ '^[A-Z]{4}[0-9]{7}$' THEN PERFORM app.fail('MRS_INVALID', 'containers_read'); END IF;
    IF NOT (v_c = ANY (v_arr)) THEN v_arr := v_arr || v_c; END IF;
  END LOOP;
  NEW.containers_read := v_arr;
  IF cardinality(NEW.containers_read) > 50 THEN PERFORM app.fail('MRS_INVALID', 'containers_read'); END IF;
  IF NEW.paid_at IS NOT NULL AND (NEW.paid_at > (now() AT TIME ZONE 'Asia/Riyadh')::date OR NEW.paid_at < DATE '2000-01-01') THEN
    PERFORM app.fail('MRS_INVALID', 'paid_at');
  END IF;
  -- the files: live documents of the same transaction
  IF NEW.document_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.document_id IS DISTINCT FROM OLD.document_id)
     AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = NEW.document_id AND d.org_id = NEW.org_id
                        AND d.transaction_id = NEW.transaction_id AND d.voided_at IS NULL) THEN
    PERFORM app.fail('MRS_INVALID', 'document_id');
  END IF;
  IF NEW.receipt_document_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.receipt_document_id IS DISTINCT FROM OLD.receipt_document_id)
     AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = NEW.receipt_document_id AND d.org_id = NEW.org_id
                        AND d.transaction_id = NEW.transaction_id AND d.voided_at IS NULL) THEN
    PERFORM app.fail('MRS_INVALID', 'receipt_document_id');
  END IF;
  -- the AI reading: with its data, on the row's document, the caller's own 'ok' reading of that very file
  IF NEW.ai_usage_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.ai_usage_id IS NULL) THEN
    SELECT d.sha256 INTO v_sha FROM public.documents d WHERE d.id = NEW.document_id;
    IF NEW.read_fields IS NULL OR NEW.document_id IS NULL OR NOT app.ai_usage_claimable(NEW.ai_usage_id, NEW.org_id)
       OR NOT app.ai_usage_source_ok(NEW.ai_usage_id, v_sha) THEN
      PERFORM app.fail('MRS_INVALID', 'ai_usage_id');
    END IF;
    NEW.read_at := now();
  END IF;
  IF NEW.ai_usage_id IS NULL AND NEW.read_fields IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'read_fields'); END IF;
  IF NEW.ai_usage_id IS NULL THEN NEW.read_at := NULL; END IF;
  IF NEW.status <> 'paid' THEN NEW.payer := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_norm ON public.tx_fee_invoices;
CREATE TRIGGER trg_norm BEFORE INSERT OR UPDATE ON public.tx_fee_invoices FOR EACH ROW EXECUTE FUNCTION app.tg_tx_fee_before();
DROP TRIGGER IF EXISTS trg_touch ON public.tx_fee_invoices;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.tx_fee_invoices FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
DROP TRIGGER IF EXISTS trg_guard ON public.tx_fee_invoices;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.tx_fee_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'branch_id', 'transaction_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_audit ON public.tx_fee_invoices;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.tx_fee_invoices FOR EACH ROW EXECUTE FUNCTION app.tg_audit();

ALTER TABLE public.tx_fee_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tx_fee_invoices FROM PUBLIC, anon, authenticated;
SELECT app.drop_policies('tx_fee_invoices');
-- the staff of the transaction's branch (operations and finance) read; nobody writes through the API
CREATE POLICY tx_fee_invoices_select ON public.tx_fee_invoices FOR SELECT TO authenticated
  USING (app.has_branch_role(org_id, branch_id, app.staff_roles()));
GRANT SELECT ON public.tx_fee_invoices TO authenticated;

-- ---------------------------------------------------------------------
-- 4. helpers
-- ---------------------------------------------------------------------
-- the active, shown type fed by a checklist item code (the lowest sort first)
CREATE OR REPLACE FUNCTION app.fee_type_for(p_org uuid, p_action_code text) RETURNS public.tx_fee_types
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT ft.* FROM public.tx_fee_types ft
   WHERE ft.org_id = p_org AND ft.is_active AND NOT ft.hidden AND ft.action_code = p_action_code
   ORDER BY ft.sort_order, ft.created_at, ft.id LIMIT 1
$$;

-- the live payment of a linked entry: a correction voids the entry and re-records it (corrected_by_id), so the chain is
-- followed to its newest entry; NULL when the last one is void without a correction (or nothing is linked)
CREATE OR REPLACE FUNCTION app.fee_live_disbursement(p_id uuid) RETURNS public.client_disbursements
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.client_disbursements; i int := 0;
BEGIN
  IF p_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO d FROM public.client_disbursements x WHERE x.id = p_id;
  WHILE d.id IS NOT NULL AND d.status = 'void' AND d.corrected_by_id IS NOT NULL AND i < 20 LOOP
    SELECT * INTO d FROM public.client_disbursements x WHERE x.id = d.corrected_by_id;
    i := i + 1;
  END LOOP;
  IF d.id IS NULL OR d.status <> 'recorded' THEN RETURN NULL; END IF;
  RETURN d;
END $$;

-- the identifiers read on the invoice that the transaction does not know: importer | bl | container
CREATE OR REPLACE FUNCTION app.fee_mismatch(f public.tx_fee_invoices) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN f.importer_no_read IS NOT NULL AND c.fasah_importer_no IS NOT NULL
              AND app.fee_ident_norm(f.importer_no_read) IS DISTINCT FROM app.fee_ident_norm(c.fasah_importer_no) THEN 'importer' END,
    CASE WHEN f.bl_read IS NOT NULL AND NOT (app.fee_ident_norm(f.bl_read) = ANY (array_remove(ARRAY[
              app.fee_ident_norm(t.bl_number), app.fee_ident_norm(t.house_bl_number)]
              || coalesce((SELECT array_agg(app.fee_ident_norm(b.bl_number)) FROM public.transaction_bls l
                             JOIN public.bills_of_lading b ON b.id = l.bl_id WHERE l.transaction_id = t.id), '{}'), NULL))) THEN 'bl' END,
    CASE WHEN EXISTS (SELECT 1 FROM unnest(f.containers_read) r(no)
                       WHERE NOT EXISTS (SELECT 1 FROM public.containers k WHERE k.transaction_id = t.id AND k.container_no = r.no)) THEN 'container' END
  ], NULL)
    FROM public.transactions t JOIN public.clients c ON c.id = t.client_id
   WHERE t.id = f.transaction_id
$$;

-- red (unpaid and overdue) > yellow (a mismatch) > green (paid + proof); grey = undocumented; none otherwise
CREATE OR REPLACE FUNCTION app.fee_tone(f public.tx_fee_invoices, p_today date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN f.status = 'undocumented' THEN 'grey'
    WHEN f.status = 'unpaid' AND NOT t.is_archive AND t.cancelled_at IS NULL
         AND ((f.due_date IS NOT NULL AND f.due_date < p_today)
              OR (f.due_date IS NULL AND p_today - (f.created_at AT TIME ZONE 'Asia/Riyadh')::date > ft.red_after_days)) THEN 'red'
    WHEN cardinality(app.fee_mismatch(f)) > 0 THEN 'yellow'
    WHEN f.status = 'paid' AND (f.receipt_document_id IS NOT NULL OR (app.fee_live_disbursement(f.disbursement_id)).id IS NOT NULL) THEN 'green'
    ELSE 'none' END
    FROM public.transactions t JOIN public.tx_fee_types ft ON ft.id = f.fee_type_id
   WHERE t.id = f.transaction_id
$$;

-- one row for the screens (the contract in the header)
CREATE OR REPLACE FUNCTION app.fee_row(f public.tx_fee_invoices) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  t public.transactions; c public.clients; ft public.tx_fee_types; d public.client_disbursements; v_party text; v_code text;
  v_fin boolean; v_fin_w boolean;
BEGIN
  IF f.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM public.transactions x WHERE x.id = f.transaction_id;
  SELECT * INTO c FROM public.clients x WHERE x.id = t.client_id;
  SELECT * INTO ft FROM public.tx_fee_types x WHERE x.id = f.fee_type_id;
  SELECT p.name_ar INTO v_party FROM public.parties p WHERE p.id = f.issuer_party_id;
  SELECT a.code INTO v_code FROM public.tx_stage_actions a WHERE a.id = f.action_id;
  d := app.fee_live_disbursement(f.disbursement_id);
  v_fin := app.has_branch_role(f.org_id, f.branch_id, app.fin_read_roles());
  v_fin_w := app.has_branch_role(f.org_id, f.branch_id, app.fin_write_roles());
  RETURN jsonb_build_object(
    'id', f.id, 'transaction_id', f.transaction_id, 'tx_ref', t.ref, 'branch_id', f.branch_id,
    'client_id', t.client_id, 'client_name', c.name_ar, 'is_archive', t.is_archive, 'tx_cancelled', t.cancelled_at IS NOT NULL,
    'fee_type', jsonb_build_object('id', ft.id, 'code', ft.code, 'label_ar', ft.label_ar, 'label_en', ft.label_en,
                                   'service_code', ft.service_code, 'default_party_id', ft.default_party_id, 'red_after_days', ft.red_after_days),
    'issuer_party_id', f.issuer_party_id, 'issuer_name', coalesce(f.issuer_name, v_party),
    'invoice_no', f.invoice_no, 'payment_no', f.payment_no, 'amount', f.amount, 'vat_amount', f.vat_amount,
    'invoice_date', f.invoice_date, 'due_date', f.due_date,
    'date', coalesce(f.invoice_date, (f.created_at AT TIME ZONE 'Asia/Riyadh')::date),
    'importer_no_read', f.importer_no_read, 'bl_read', f.bl_read, 'containers_read', to_jsonb(f.containers_read),
    'document_id', f.document_id, 'status', f.status, 'payer', f.payer, 'paid_at', f.paid_at,
    'receipt_document_id', f.receipt_document_id,
    'has_proof', f.receipt_document_id IS NOT NULL OR d.id IS NOT NULL,
    'disbursement', CASE WHEN f.disbursement_id IS NULL THEN NULL
                         WHEN NOT v_fin THEN jsonb_build_object('linked', d.id IS NOT NULL)
                         ELSE jsonb_build_object('id', coalesce(d.id, f.disbursement_id),
                                                 'ref', coalesce(d.ref, (SELECT x.ref FROM public.client_disbursements x WHERE x.id = f.disbursement_id)),
                                                 'status', coalesce(d.status, 'void'), 'review_status', d.review_status,
                                                 'movement_type', d.movement_type, 'paid_amount', d.paid_amount, 'linked', d.id IS NOT NULL) END,
    'linked_at', f.linked_at,
    'mismatch', to_jsonb(coalesce(app.fee_mismatch(f), '{}'::text[])),
    'tone', CASE WHEN f.hidden_at IS NOT NULL THEN 'none' ELSE app.fee_tone(f, v_today) END,
    'source', f.source, 'action_id', f.action_id, 'action_code', v_code, 'note', f.note, 'has_reading', f.ai_usage_id IS NOT NULL,
    'hidden', f.hidden_at IS NOT NULL, 'hidden_at', f.hidden_at, 'hide_reason', f.hide_reason,
    'can_record', v_fin_w AND f.hidden_at IS NULL AND f.status = 'paid' AND d.id IS NULL AND t.cancelled_at IS NULL,
    'version', f.version, 'created_at', f.created_at, 'updated_at', f.updated_at);
END $$;

-- the shared checklist → row logic (the answers trigger). p_key = the question whose answer changed.
CREATE OR REPLACE FUNCTION app.fee_sync_answers(p_tx uuid, p_action uuid, p_key text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tx public.transactions; a public.tx_stage_actions; v_type public.tx_fee_types; r public.tx_fee_invoices;
  v_ans jsonb; v_payer_key text; v_has_paid boolean; v_presence text; v_paid text; v_payer text; v_archive boolean;
  v_any_doc boolean; v_want boolean; v_drive boolean; v_live boolean; v_hide boolean; v_back boolean := false;
  v_adopt public.tx_fee_invoices; v_status text; v_new_payer text; v_paid_at date; v_doc uuid; v_rcpt uuid;
  x record;
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
BEGIN
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx;
  SELECT * INTO a FROM public.tx_stage_actions s WHERE s.id = p_action;
  IF v_tx.id IS NULL OR a.id IS NULL THEN RETURN; END IF;
  v_type := app.fee_type_for(v_tx.org_id, a.code);
  IF v_type.id IS NULL THEN RETURN; END IF;
  SELECT coalesce(jsonb_object_agg(x2.question_key, jsonb_build_object('value', x2.value, 'doc', x2.document_id, 'source', x2.source,
                                                                       'at', x2.answered_at)), '{}'::jsonb)
    INTO v_ans FROM public.tx_action_answers x2 WHERE x2.transaction_id = p_tx AND x2.action_id = p_action;
  SELECT e ->> 'key' INTO v_payer_key FROM jsonb_array_elements(a.questions) e WHERE e ->> 'kind' = 'office_client' LIMIT 1;
  v_has_paid := EXISTS (SELECT 1 FROM jsonb_array_elements(a.questions) e WHERE e ->> 'key' = 'paid');
  v_presence := coalesce(v_ans -> 'requested' ->> 'value', v_ans -> 'exists' ->> 'value');
  v_paid := v_ans -> 'paid' ->> 'value';
  v_payer := CASE WHEN v_payer_key IS NOT NULL THEN v_ans -> v_payer_key ->> 'value' END;
  v_archive := v_tx.is_archive OR EXISTS (SELECT 1 FROM jsonb_each(v_ans) e WHERE e.value ->> 'source' = 'archive');
  v_any_doc := EXISTS (SELECT 1 FROM jsonb_each(v_ans) e WHERE e.value ->> 'doc' IS NOT NULL);
  v_want := coalesce(v_presence, '') <> 'no' AND (v_presence = 'yes' OR v_paid IS NOT NULL OR v_payer IS NOT NULL OR v_any_doc);

  -- the row of this item (a live one first); a row hidden by staff stays hidden and is never re-created by the checklist
  SELECT * INTO r FROM public.tx_fee_invoices f WHERE f.transaction_id = p_tx AND f.action_id = p_action
   ORDER BY (f.hidden_at IS NULL) DESC, f.created_at DESC, f.id DESC LIMIT 1;
  IF r.id IS NOT NULL AND r.hidden_at IS NOT NULL AND r.hide_reason IS DISTINCT FROM 'checklist_cleared' THEN RETURN; END IF;

  IF NOT v_want THEN
    -- the item cleared (or answered «no»): the payment state no longer has an answer behind it, so a paid row of an item
    -- that asks «paid» goes back to unpaid (undocumented on an archive) unless a recorded payment is linked; then a row
    -- that only the checklist made is hidden, one with data is left visible
    IF r.id IS NOT NULL AND r.hidden_at IS NULL THEN
      v_live := (app.fee_live_disbursement(r.disbursement_id)).id IS NOT NULL;
      v_status := r.status; v_new_payer := r.payer; v_paid_at := r.paid_at;
      IF v_has_paid AND NOT v_live AND r.status = 'paid' THEN
        v_status := CASE WHEN v_archive THEN 'undocumented' ELSE 'unpaid' END; v_new_payer := NULL; v_paid_at := NULL;
      END IF;
      v_hide := r.source IN ('checklist','archive') AND r.ai_usage_id IS NULL AND r.disbursement_id IS NULL
                AND r.invoice_no IS NULL AND r.payment_no IS NULL AND r.amount IS NULL;
      IF v_hide OR (v_status, v_new_payer, v_paid_at) IS DISTINCT FROM (r.status, r.payer, r.paid_at) THEN
        UPDATE public.tx_fee_invoices f
           SET status = v_status, payer = v_new_payer, paid_at = v_paid_at,
               hidden_at = CASE WHEN v_hide THEN now() ELSE f.hidden_at END,
               hidden_by = CASE WHEN v_hide THEN auth.uid() ELSE f.hidden_by END,
               hide_reason = CASE WHEN v_hide THEN 'checklist_cleared' ELSE f.hide_reason END
         WHERE f.id = r.id;
      END IF;
    END IF;
    RETURN;
  END IF;

  IF r.id IS NULL OR r.hidden_at IS NOT NULL THEN
    -- the reading came first (or came while the item's own row was cleared): adopt the newest live row of the type on the
    -- transaction that no item feeds yet, rather than creating / bringing back a second row for the same invoice
    SELECT * INTO v_adopt FROM public.tx_fee_invoices f
     WHERE f.transaction_id = p_tx AND f.fee_type_id = v_type.id AND f.action_id IS NULL AND f.hidden_at IS NULL
     ORDER BY f.created_at DESC, f.id DESC LIMIT 1
     FOR UPDATE;
    IF v_adopt.id IS NOT NULL THEN
      UPDATE public.tx_fee_invoices f SET action_id = p_action WHERE f.id = v_adopt.id RETURNING * INTO r;
    END IF;
  END IF;
  IF r.id IS NULL THEN
    INSERT INTO public.tx_fee_invoices (org_id, branch_id, transaction_id, fee_type_id, issuer_party_id, status, source, action_id)
    VALUES (v_tx.org_id, v_tx.branch_id, p_tx, v_type.id, v_type.default_party_id,
            CASE WHEN v_archive THEN 'undocumented' ELSE 'unpaid' END, CASE WHEN v_archive THEN 'archive' ELSE 'checklist' END, p_action)
    RETURNING * INTO r;
  ELSIF r.hidden_at IS NOT NULL THEN
    UPDATE public.tx_fee_invoices f SET hidden_at = NULL, hidden_by = NULL, hide_reason = NULL WHERE f.id = r.id RETURNING * INTO r;
    v_back := true;                                    -- brought back: its payment state is recomputed from the answers
  END IF;

  -- the payment state follows the paid / payer answers (only when the item asks them and they were answered, just cleared,
  -- or the row was just brought back). A row with a recorded payment keeps its state: the payment would no longer match it
  -- (void or correct the payment in the payments register first)
  v_status := r.status; v_new_payer := r.payer; v_paid_at := r.paid_at;
  v_live := (app.fee_live_disbursement(r.disbursement_id)).id IS NOT NULL;
  v_drive := v_has_paid AND NOT v_live AND (v_back OR v_paid IS NOT NULL OR p_key = 'paid' OR p_key IS NOT DISTINCT FROM v_payer_key);
  IF v_drive THEN
    IF v_paid = 'yes' AND v_payer IN ('office','client') THEN
      v_status := 'paid'; v_new_payer := v_payer;
      v_paid_at := coalesce(CASE WHEN r.status = 'paid' THEN r.paid_at END,
                            least(((v_ans -> 'paid' ->> 'at')::timestamptz AT TIME ZONE 'Asia/Riyadh')::date, v_today));
    ELSIF v_paid = 'yes' THEN
      v_status := CASE WHEN v_archive THEN 'undocumented' ELSE 'unpaid' END; v_new_payer := NULL; v_paid_at := NULL;
    ELSE
      v_status := CASE WHEN v_archive AND v_paid IS NULL THEN 'undocumented' ELSE 'unpaid' END; v_new_payer := NULL; v_paid_at := NULL;
    END IF;
  END IF;

  -- the files of the item, routed by the question they were attached to: a file on the paid / payer (pay_link) answer is
  -- the payment receipt (phase 3 uploads it with the item's receipt kind, often 'operator_invoice'), unless the page
  -- classifier called it a fee invoice; a file on another question (requested / exists …) of an invoice kind is the
  -- invoice; any other file is the receipt. Each slot is filled once.
  v_doc := r.document_id; v_rcpt := r.receipt_document_id;
  FOR x IN SELECT d.id, d.classification AS cls, coalesce(d.classification, d.kind) AS k,
                  (e.key = 'paid' OR e.key IS NOT DISTINCT FROM v_payer_key
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.questions) q
                               WHERE q ->> 'key' = e.key AND coalesce((q ->> 'pay_link')::boolean, false))) AS is_pay
             FROM jsonb_each(v_ans) e
             JOIN public.documents d ON d.id = (e.value ->> 'doc')::uuid
            WHERE d.transaction_id = p_tx AND d.org_id = v_tx.org_id AND d.voided_at IS NULL
            ORDER BY (e.value ->> 'at')::timestamptz, d.id LOOP
    CONTINUE WHEN x.id = v_doc OR x.id = v_rcpt;
    IF v_doc IS NULL AND ((x.is_pay AND x.cls = 'fee_invoice') OR (NOT x.is_pay AND x.k IN ('fee_invoice','operator_invoice'))) THEN
      v_doc := x.id;
    ELSIF v_rcpt IS NULL THEN
      v_rcpt := x.id;
    END IF;
  END LOOP;

  IF (v_status, v_new_payer, v_paid_at, v_doc, v_rcpt) IS DISTINCT FROM (r.status, r.payer, r.paid_at, r.document_id, r.receipt_document_id) THEN
    UPDATE public.tx_fee_invoices f
       SET status = v_status, payer = v_new_payer, paid_at = v_paid_at, document_id = v_doc, receipt_document_id = v_rcpt
     WHERE f.id = r.id;
  END IF;
END $$;

-- the answers trigger: insert / a change of value or file / delete (an update of disbursement_id alone does not fire)
CREATE OR REPLACE FUNCTION app.tg_fee_from_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM app.fee_sync_answers(OLD.transaction_id, OLD.action_id, OLD.question_key);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.value IS NOT DISTINCT FROM OLD.value AND NEW.document_id IS NOT DISTINCT FROM OLD.document_id
     AND NEW.source IS NOT DISTINCT FROM OLD.source THEN
    RETURN NEW;
  END IF;
  PERFORM app.fee_sync_answers(NEW.transaction_id, NEW.action_id, NEW.question_key);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_fee_sync ON public.tx_action_answers;
CREATE TRIGGER trg_fee_sync AFTER INSERT OR UPDATE OF value, document_id, source OR DELETE ON public.tx_action_answers
  FOR EACH ROW EXECUTE FUNCTION app.tg_fee_from_answer();

-- the payload of save_tx_fee_invoice applied to a row (only the keys present change; a key sent as null clears it)
CREATE OR REPLACE FUNCTION app.fee_apply(f public.tx_fee_invoices, p jsonb, v_tx public.transactions) RETURNS public.tx_fee_invoices
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_type public.tx_fee_types; v_party public.parties; v_arr text[] := '{}'; e jsonb; v_vat numeric;
BEGIN
  IF p ? 'fee_type_id' OR p ? 'fee_type_code' THEN
    SELECT * INTO v_type FROM public.tx_fee_types ft
     WHERE ft.org_id = v_tx.org_id AND ft.is_active
       AND ((app.puuid(p, 'fee_type_id') IS NOT NULL AND ft.id = app.puuid(p, 'fee_type_id'))
            OR (app.puuid(p, 'fee_type_id') IS NULL AND ft.code = lower(app.ptext(p, 'fee_type_code', 30))));
    IF v_type.id IS NULL THEN PERFORM app.fail('MRS_INVALID', 'fee_type'); END IF;
    f.fee_type_id := v_type.id;
  END IF;
  IF p ? 'issuer_party_id' THEN
    IF app.puuid(p, 'issuer_party_id') IS NOT NULL THEN
      SELECT * INTO v_party FROM public.parties pa WHERE pa.id = app.puuid(p, 'issuer_party_id') AND pa.org_id = v_tx.org_id AND pa.is_active;
      IF v_party.id IS NULL THEN PERFORM app.fail('MRS_INVALID', 'issuer_party_id'); END IF;
    END IF;
    f.issuer_party_id := app.puuid(p, 'issuer_party_id');
  END IF;
  IF p ? 'issuer_name' THEN f.issuer_name := app.ptext(p, 'issuer_name', 200); END IF;
  IF p ? 'invoice_no' THEN f.invoice_no := app.ptext(p, 'invoice_no', 60); END IF;
  IF p ? 'payment_no' THEN f.payment_no := app.ptext(p, 'payment_no', 40); END IF;
  IF p ? 'amount' THEN
    f.amount := app.fin_money(p, 'amount');
    IF f.amount IS NOT NULL AND f.amount <= 0 THEN PERFORM app.fail('MRS_INVALID', 'amount'); END IF;
  END IF;
  IF p ? 'vat_amount' THEN f.vat_amount := app.fin_money(p, 'vat_amount'); END IF;
  IF f.vat_amount IS NOT NULL AND f.amount IS NOT NULL AND f.vat_amount > f.amount THEN PERFORM app.fail('MRS_INVALID', 'vat_amount'); END IF;
  IF p ? 'invoice_date' THEN f.invoice_date := app.pdate(p, 'invoice_date'); END IF;
  IF p ? 'due_date' THEN f.due_date := app.pdate(p, 'due_date'); END IF;
  IF p ? 'importer_no_read' THEN f.importer_no_read := app.ptext(p, 'importer_no_read', 30); END IF;
  IF p ? 'bl_read' THEN f.bl_read := app.ptext(p, 'bl_read', 40); END IF;
  IF p ? 'containers_read' THEN
    IF jsonb_typeof(p -> 'containers_read') = 'array' THEN
      IF jsonb_array_length(p -> 'containers_read') > 50 THEN PERFORM app.fail('MRS_INVALID', 'containers_read'); END IF;
      FOR e IN SELECT x FROM jsonb_array_elements(p -> 'containers_read') x LOOP
        IF jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') > 20 THEN PERFORM app.fail('MRS_INVALID', 'containers_read'); END IF;
        v_arr := v_arr || (e #>> '{}');
      END LOOP;
    ELSIF jsonb_typeof(p -> 'containers_read') <> 'null' THEN
      PERFORM app.fail('MRS_INVALID', 'containers_read');
    END IF;
    f.containers_read := v_arr;
  END IF;
  IF p ? 'document_id' THEN f.document_id := app.puuid(p, 'document_id'); END IF;
  IF p ? 'receipt_document_id' THEN f.receipt_document_id := app.puuid(p, 'receipt_document_id'); END IF;
  IF p ? 'status' THEN
    f.status := coalesce(app.ptext(p, 'status', 20), 'unpaid');
    IF f.status NOT IN ('unpaid','paid','undocumented') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
    IF f.status = 'undocumented' AND NOT v_tx.is_archive THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  END IF;
  IF p ? 'payer' THEN
    f.payer := app.ptext(p, 'payer', 10);
    IF f.payer IS NOT NULL AND f.payer NOT IN ('office','client') THEN PERFORM app.fail('MRS_INVALID', 'payer'); END IF;
  END IF;
  IF f.status = 'paid' AND f.payer IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'payer'); END IF;
  IF f.status <> 'paid' THEN f.payer := NULL; END IF;
  IF p ? 'paid_at' THEN f.paid_at := app.pdate(p, 'paid_at'); END IF;
  IF p ? 'note' THEN f.note := app.ptext(p, 'note', 500); END IF;
  RETURN f;
END $$;

-- ---------------------------------------------------------------------
-- 5. seeds (every org now, and every new org)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.seed_tx_fee_types(p_org uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org)
     OR EXISTS (SELECT 1 FROM public.tx_fee_types ft WHERE ft.org_id = p_org) THEN
    RETURN 0;
  END IF;
  INSERT INTO public.tx_fee_types (org_id, code, label_ar, label_en, sort_order, action_code, service_code, red_after_days)
  SELECT p_org, v.code, v.lar, v.len, v.srt, v.act,
         (SELECT s.code FROM public.org_service_items s WHERE s.org_id = p_org AND s.code = v.svc LIMIT 1), 3
    FROM (VALUES
      ('port',           'فاتورة الموانئ',      'Port invoice',           10, 'port_invoice',      'port_charges'),
      ('discharge',      'فاتورة التفريغ',      'Discharge invoice',      20, 'discharge_invoice', 'unloading_charges'),
      ('extension',      'فاتورة التمديد',      'Extension invoice',      30, 'extension_invoice', 'agent_fines_extension'),
      ('delivery_order', 'فاتورة إذن التسليم',  'Delivery order invoice', 40, 'do_invoice',        'delivery_order'),
      ('other',          'أخرى',                'Other',                  90, NULL,                NULL)
    ) AS v(code, lar, len, srt, act, svc);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- runs after trg_seed_service_items (name order), so the service codes of a new org exist
CREATE OR REPLACE FUNCTION app.tg_org_seed_tx_fee_types() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.seed_tx_fee_types(NEW.id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_seed_tx_fee_types ON public.organizations;
CREATE TRIGGER trg_seed_tx_fee_types AFTER INSERT ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION app.tg_org_seed_tx_fee_types();

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT o.id FROM public.organizations o ORDER BY o.created_at, o.id LOOP
    PERFORM app.seed_tx_fee_types(r.id);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 6. the RPCs
-- ---------------------------------------------------------------------
-- save_tx_fee_invoice(p_tx, {fee_type_id | fee_type_code, issuer_party_id?, issuer_name?, invoice_no?, payment_no?, amount?,
--   vat_amount?, invoice_date?, due_date?, importer_no_read?, bl_read?, containers_read?[], document_id?, status?, payer?,
--   paid_at?, receipt_document_id?, note?, ai_usage_id? + read_fields? (together), confirm_mismatch?}, p_id (NULL = new),
--   p_version (required with p_id), p_idem_key) → app.fee_row. Operations writers of the transaction's branch.
--   A mismatch never blocks the save (it is returned in mismatch[]). The checklist answers are never rewritten here.
CREATE OR REPLACE FUNCTION public.save_tx_fee_invoice(p_tx uuid, p_payload jsonb, p_id uuid DEFAULT NULL, p_version int DEFAULT NULL,
                                                      p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_tx public.transactions; v_replay jsonb; f public.tx_fee_invoices; v_old public.tx_fee_invoices; v_usage uuid; r record; v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  v_tx := app.g3_lock_tx(p_tx, app.ops_writer_roles());
  v_replay := app.idem_begin('save_tx_fee_invoice', p_idem_key,
    jsonb_build_object('transaction_id', p_tx, 'id', p_id, 'version', p_version, 'payload', p), v_tx.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM app.only_keys(p, ARRAY['fee_type_id','fee_type_code','issuer_party_id','issuer_name','invoice_no','payment_no','amount',
    'vat_amount','invoice_date','due_date','importer_no_read','bl_read','containers_read','document_id','status','payer','paid_at',
    'receipt_document_id','note','ai_usage_id','read_fields','confirm_mismatch']);
  IF p ? 'read_fields' AND jsonb_typeof(p -> 'read_fields') NOT IN ('object','null') THEN PERFORM app.fail('MRS_INVALID', 'read_fields'); END IF;
  v_usage := app.puuid(p, 'ai_usage_id');
  IF (v_usage IS NULL) <> (jsonb_typeof(p -> 'read_fields') IS DISTINCT FROM 'object') THEN PERFORM app.fail('MRS_INVALID', 'ai_usage_id'); END IF;

  IF p_id IS NULL THEN
    IF NOT (p ? 'fee_type_id' OR p ? 'fee_type_code') THEN PERFORM app.fail('MRS_REQUIRED', 'fee_type'); END IF;
    -- a new row on an archive transaction defaults to «undocumented» (the payer of a finished transaction is not known)
    f.org_id := v_tx.org_id; f.branch_id := v_tx.branch_id; f.transaction_id := v_tx.id;
    f.status := CASE WHEN v_tx.is_archive THEN 'undocumented' ELSE 'unpaid' END;
    f.containers_read := '{}';
    f := app.fee_apply(f, p, v_tx);
    -- one entry, one row: the checklist usually comes first (requested = yes creates an empty row of the item). A new
    -- invoice of the same type fills that row instead of adding a second one; the checklist's payment state wins unless
    -- the row is still unpaid. A row with invoice data, a reading or a recorded payment is never merged into.
    SELECT * INTO v_old FROM public.tx_fee_invoices x
     WHERE x.transaction_id = v_tx.id AND x.fee_type_id = f.fee_type_id AND x.action_id IS NOT NULL AND x.hidden_at IS NULL
       AND x.ai_usage_id IS NULL AND x.invoice_no IS NULL AND x.amount IS NULL
       AND (app.fee_live_disbursement(x.disbursement_id)).id IS NULL
     ORDER BY x.created_at DESC, x.id DESC LIMIT 1
     FOR UPDATE;
    IF v_old.id IS NOT NULL THEN
      v_id := v_old.id;
      f := app.fee_apply(v_old, CASE WHEN v_old.status <> 'unpaid' THEN p - 'status' - 'payer' - 'paid_at' ELSE p END, v_tx);
      IF v_usage IS NOT NULL THEN f.source := 'reading'; END IF;
      f.ai_usage_id := v_usage; f.read_fields := CASE WHEN v_usage IS NOT NULL THEN p -> 'read_fields' END;
    ELSE
      f.source := CASE WHEN v_usage IS NOT NULL THEN 'reading' ELSE 'manual' END;
      f.ai_usage_id := v_usage; f.read_fields := CASE WHEN v_usage IS NOT NULL THEN p -> 'read_fields' END;
    END IF;
  ELSE
    SELECT * INTO v_old FROM public.tx_fee_invoices x WHERE x.id = p_id AND x.transaction_id = v_tx.id FOR UPDATE;
    IF v_old.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'fee_invoice'); END IF;
    IF p_version IS NULL OR p_version <> v_old.version THEN PERFORM app.fin_fail('MRS_STALE', 'version', v_old.version::text); END IF;
    IF v_old.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'hidden'); END IF;
    IF v_usage IS NOT NULL AND v_old.ai_usage_id IS NOT NULL AND v_usage IS DISTINCT FROM v_old.ai_usage_id THEN
      PERFORM app.fail('MRS_INVALID', 'ai_usage_id');
    END IF;
    f := app.fee_apply(v_old, p, v_tx);
    -- a recorded payment was made from this row: what it was recorded from cannot change under it (void or correct the
    -- payment in the payments register first)
    IF (app.fee_live_disbursement(v_old.disbursement_id)).id IS NOT NULL
       AND (f.amount IS DISTINCT FROM v_old.amount OR app.pay_inv_key(f.invoice_no) IS DISTINCT FROM v_old.invoice_norm
            OR nullif(regexp_replace(app.to_western(coalesce(f.payment_no, '')), '[[:space:]-]+', '', 'g'), '') IS DISTINCT FROM v_old.payment_no
            OR f.status IS DISTINCT FROM v_old.status OR f.payer IS DISTINCT FROM v_old.payer
            OR f.fee_type_id IS DISTINCT FROM v_old.fee_type_id) THEN
      PERFORM app.fail('MRS_FEE_LINKED', 'disbursement');
    END IF;
    v_id := v_old.id;
    IF v_usage IS NOT NULL AND v_old.ai_usage_id IS NULL THEN
      f.ai_usage_id := v_usage; f.read_fields := p -> 'read_fields';
      IF f.source = 'manual' THEN f.source := 'reading'; END IF;
    END IF;
  END IF;

  -- the same issuer + invoice number on another live row → refused, citing that row's transaction when the caller sees it
  IF app.pay_inv_key(f.invoice_no) IS NOT NULL THEN
    SELECT t.ref, app.has_tx_role(t.id, app.staff_roles()) AS vis INTO r
      FROM public.tx_fee_invoices x JOIN public.transactions t ON t.id = x.transaction_id
     WHERE x.org_id = v_tx.org_id AND x.hidden_at IS NULL AND x.id IS DISTINCT FROM v_id
       AND x.invoice_norm = app.pay_inv_key(f.invoice_no)
       AND coalesce(x.issuer_party_id::text, 'n:' || lower(x.issuer_name), 't:' || x.fee_type_id::text)
         = coalesce(f.issuer_party_id::text, 'n:' || lower(nullif(btrim(coalesce(f.issuer_name, '')), '')), 't:' || f.fee_type_id::text)
     LIMIT 1;
    IF FOUND THEN PERFORM app.fin_fail('MRS_FEE_INVOICE_TAKEN', 'invoice_no', CASE WHEN r.vis THEN r.ref END); END IF;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.tx_fee_invoices (org_id, branch_id, transaction_id, fee_type_id, issuer_party_id, issuer_name, invoice_no,
      payment_no, amount, vat_amount, invoice_date, due_date, importer_no_read, bl_read, containers_read, document_id, status, payer,
      paid_at, receipt_document_id, source, ai_usage_id, read_fields, note)
    VALUES (f.org_id, f.branch_id, f.transaction_id, f.fee_type_id, f.issuer_party_id, f.issuer_name, f.invoice_no,
      f.payment_no, f.amount, f.vat_amount, f.invoice_date, f.due_date, f.importer_no_read, f.bl_read, f.containers_read, f.document_id,
      f.status, f.payer, f.paid_at, f.receipt_document_id, f.source, f.ai_usage_id, f.read_fields, f.note)
    RETURNING * INTO f;
  ELSE
    UPDATE public.tx_fee_invoices x SET fee_type_id = f.fee_type_id, issuer_party_id = f.issuer_party_id, issuer_name = f.issuer_name,
      invoice_no = f.invoice_no, payment_no = f.payment_no, amount = f.amount, vat_amount = f.vat_amount, invoice_date = f.invoice_date,
      due_date = f.due_date, importer_no_read = f.importer_no_read, bl_read = f.bl_read, containers_read = f.containers_read,
      document_id = f.document_id, status = f.status, payer = f.payer, paid_at = f.paid_at, receipt_document_id = f.receipt_document_id,
      source = f.source, ai_usage_id = f.ai_usage_id, read_fields = f.read_fields, note = f.note
     WHERE x.id = v_id RETURNING * INTO f;
  END IF;
  RETURN app.idem_finish('save_tx_fee_invoice', p_idem_key, app.fee_row(f));
END $$;

-- hide_tx_fee_invoice(p_id, p_version, p_reason) → app.fee_row. Operations or finance writers of the branch; refused while a
-- recorded payment is linked (MRS_FEE_LINKED: void the payment first).
CREATE OR REPLACE FUNCTION public.hide_tx_fee_invoice(p_id uuid, p_version int, p_reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.tx_fee_invoices; v_tx public.transactions; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO f FROM public.tx_fee_invoices x WHERE x.id = p_id;
  IF f.id IS NULL OR NOT app.has_branch_role(f.org_id, f.branch_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'fee_invoice'); END IF;
  v_tx := app.g3_lock_tx(f.transaction_id, app.ops_writer_roles() || app.fin_write_roles());
  SELECT * INTO f FROM public.tx_fee_invoices x WHERE x.id = p_id FOR UPDATE;
  IF p_version IS NULL OR p_version <> f.version THEN PERFORM app.fin_fail('MRS_STALE', 'version', f.version::text); END IF;
  IF f.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'hidden'); END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 300 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF (app.fee_live_disbursement(f.disbursement_id)).id IS NOT NULL THEN PERFORM app.fail('MRS_FEE_LINKED', 'disbursement'); END IF;
  UPDATE public.tx_fee_invoices x SET hidden_at = now(), hidden_by = auth.uid(), hide_reason = v_reason WHERE x.id = p_id RETURNING * INTO f;
  RETURN app.fee_row(f);
END $$;

-- tx_fee_invoices(p_tx) → {transaction_id, is_archive, cancelled, ident:{bls[], containers[], fasah_importer_no}, can_edit,
--   can_record, types:[{id, code, label_ar, label_en, service_code,
--   default_party_id, action_code, sort_order}], rows:[app.fee_row …]} (live rows, newest first). Staff of the branch.
CREATE OR REPLACE FUNCTION public.tx_fee_invoices(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = p_tx;
  IF v_tx.id IS NULL OR NOT app.has_tx_role(v_tx.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  RETURN jsonb_build_object(
    'transaction_id', v_tx.id, 'is_archive', v_tx.is_archive, 'cancelled', v_tx.cancelled_at IS NOT NULL,
    -- the transaction side of the identifier checks (= app.fee_mismatch), for the review form's live mirror
    'ident', jsonb_build_object(
      'bls', to_jsonb(array_remove(ARRAY[v_tx.bl_number, v_tx.house_bl_number]
                || coalesce((SELECT array_agg(b.bl_number ORDER BY b.bl_number) FROM public.transaction_bls l
                               JOIN public.bills_of_lading b ON b.id = l.bl_id WHERE l.transaction_id = v_tx.id), '{}'), NULL)),
      'containers', coalesce((SELECT jsonb_agg(k.container_no ORDER BY k.container_no) FROM public.containers k
                               WHERE k.transaction_id = v_tx.id), '[]'::jsonb),
      'fasah_importer_no', (SELECT c.fasah_importer_no FROM public.clients c WHERE c.id = v_tx.client_id)),
    'can_edit', v_tx.cancelled_at IS NULL AND app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.ops_writer_roles()),
    'can_record', v_tx.cancelled_at IS NULL AND app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.fin_write_roles()),
    'types', coalesce((SELECT jsonb_agg(jsonb_build_object('id', ft.id, 'code', ft.code, 'label_ar', ft.label_ar, 'label_en', ft.label_en,
                         'service_code', ft.service_code, 'default_party_id', ft.default_party_id, 'action_code', ft.action_code,
                         'sort_order', ft.sort_order) ORDER BY ft.sort_order, ft.code)
                         FROM public.tx_fee_types ft
                        WHERE ft.org_id = v_tx.org_id AND ft.is_active AND NOT ft.hidden
                          AND (ft.operation IS NULL OR ft.operation = v_tx.operation) AND (ft.mode IS NULL OR ft.mode = v_tx.mode)
                          AND (ft.transaction_type IS NULL OR ft.transaction_type = coalesce(v_tx.transaction_type, 'normal'))), '[]'::jsonb),
    'rows', coalesce((SELECT jsonb_agg(app.fee_row(f) ORDER BY f.created_at DESC, f.id DESC)
                        FROM public.tx_fee_invoices f WHERE f.transaction_id = v_tx.id AND f.hidden_at IS NULL), '[]'::jsonb));
END $$;

-- get_tx_fee_invoice(p_id) → app.fee_row + {ai_usage_id, read_fields, read_at, transaction:{bl_number, house_bl_number,
--   containers[], fasah_importer_no}} (the review form compares the reading with these). Staff of the branch.
CREATE OR REPLACE FUNCTION public.get_tx_fee_invoice(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.tx_fee_invoices; t public.transactions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO f FROM public.tx_fee_invoices x WHERE x.id = p_id;
  IF f.id IS NULL OR NOT app.has_branch_role(f.org_id, f.branch_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'fee_invoice'); END IF;
  SELECT * INTO t FROM public.transactions x WHERE x.id = f.transaction_id;
  RETURN app.fee_row(f) || jsonb_build_object('ai_usage_id', f.ai_usage_id, 'read_fields', f.read_fields, 'read_at', f.read_at,
    'transaction', jsonb_build_object('bl_number', t.bl_number, 'house_bl_number', t.house_bl_number,
      'containers', coalesce((SELECT jsonb_agg(k.container_no ORDER BY k.container_no) FROM public.containers k WHERE k.transaction_id = t.id), '[]'::jsonb),
      'fasah_importer_no', (SELECT c.fasah_importer_no FROM public.clients c WHERE c.id = t.client_id)));
END $$;

-- list_tx_fee_invoices(p_org, {q?, date_from?, date_to?, period? today|week|month (Riyadh; week = since Sunday), status?,
--   payer?, fee_type? (code), tone? red|yellow|green|grey|none, client_id?, transaction_id?, branch_id?, include_hidden?
--   (finance approvers), unrecorded? (paid, no recorded payment yet), limit? ≤ 500 (DEFAULT 100), offset?}) → {total, limit,
--   offset, today, date_from, date_to,
--   rows:[app.fee_row …], totals:{office_paid, client_paid, unpaid, count, undocumented_count, unrecorded_count, tones:{red, yellow, green, grey,
--   none}}} — the finance statement; rows of the caller's finance branches only; totals over the filtered live rows.
CREATE OR REPLACE FUNCTION public.list_tx_fee_invoices(p_org uuid, p_filters jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_filters, '{}'::jsonb);
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
  v_from date; v_to date; v_period text; v_limit int; v_offset int; v_q text; v_qc text; v_hidden boolean;
  v_status text; v_payer text; v_type text; v_tone text; v_client uuid; v_txid uuid; v_branch uuid;
  v_rows jsonb; v_totals jsonb; v_total int; v_unrec boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.fin_org_read(p_org);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(p, ARRAY['q','date_from','date_to','period','status','payer','fee_type','tone','client_id','transaction_id',
                                 'branch_id','include_hidden','limit','offset','col_filters','unrecorded']);
  v_period := app.ptext(p, 'period', 10);
  IF v_period IS NOT NULL AND v_period NOT IN ('today','week','month','all') THEN PERFORM app.fail('MRS_INVALID', 'period'); END IF;
  v_from := app.pdate(p, 'date_from'); v_to := app.pdate(p, 'date_to');
  IF v_period = 'today' THEN v_from := v_today; v_to := v_today;
  ELSIF v_period = 'week' THEN v_from := v_today - extract(dow FROM v_today)::int; v_to := v_today;
  ELSIF v_period = 'month' THEN v_from := date_trunc('month', v_today)::date; v_to := v_today;
  END IF;
  v_status := app.ptext(p, 'status', 20);
  IF v_status IS NOT NULL AND v_status NOT IN ('unpaid','paid','undocumented') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_payer := app.ptext(p, 'payer', 10);
  IF v_payer IS NOT NULL AND v_payer NOT IN ('office','client') THEN PERFORM app.fail('MRS_INVALID', 'payer'); END IF;
  v_type := lower(app.ptext(p, 'fee_type', 30));
  v_tone := app.ptext(p, 'tone', 10);
  IF v_tone IS NOT NULL AND v_tone NOT IN ('red','yellow','green','grey','none') THEN PERFORM app.fail('MRS_INVALID', 'tone'); END IF;
  v_client := app.puuid(p, 'client_id'); v_txid := app.puuid(p, 'transaction_id'); v_branch := app.puuid(p, 'branch_id');
  v_hidden := app.pbool(p, 'include_hidden');
  v_unrec := coalesce(app.pbool(p, 'unrecorded'), false);          -- paid rows not recorded in the payments register yet
  IF v_hidden AND NOT app.has_role(p_org, app.fin_approve_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'include_hidden'); END IF;
  v_limit := coalesce(app.pnum(p, 'limit', 500)::int, 100);
  v_offset := coalesce(app.pnum(p, 'offset', 1000000)::int, 0);
  IF v_limit < 1 THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  v_q := app.norm_name(app.ptext(p, 'q', 80));
  v_qc := app.rpt_norm_container(app.ptext(p, 'q', 80));

  WITH z AS (
    SELECT f AS f, CASE WHEN f.hidden_at IS NOT NULL THEN 'none' ELSE app.fee_tone(f, v_today) END AS tone,
           (f.status = 'paid' AND (app.fee_live_disbursement(f.disbursement_id)).id IS NULL) AS unrec,
           coalesce(f.invoice_date, (f.created_at AT TIME ZONE 'Asia/Riyadh')::date) AS d
      FROM public.tx_fee_invoices f
      JOIN public.transactions t ON t.id = f.transaction_id
      JOIN public.clients c ON c.id = t.client_id
      JOIN public.tx_fee_types ft ON ft.id = f.fee_type_id
      LEFT JOIN public.parties pa ON pa.id = f.issuer_party_id
     WHERE f.org_id = p_org
       AND app.has_branch_role(f.org_id, f.branch_id, app.fin_read_roles())
       AND (v_hidden OR f.hidden_at IS NULL)
       AND (v_from IS NULL OR coalesce(f.invoice_date, (f.created_at AT TIME ZONE 'Asia/Riyadh')::date) >= v_from)
       AND (v_to IS NULL OR coalesce(f.invoice_date, (f.created_at AT TIME ZONE 'Asia/Riyadh')::date) <= v_to)
       AND (v_status IS NULL OR f.status = v_status)
       AND (v_payer IS NULL OR f.payer = v_payer)
       AND (v_type IS NULL OR ft.code = v_type)
       AND (v_client IS NULL OR t.client_id = v_client)
       AND (v_txid IS NULL OR f.transaction_id = v_txid)
       AND (v_branch IS NULL OR f.branch_id = v_branch)
       AND (NOT v_unrec OR (f.status = 'paid' AND (app.fee_live_disbursement(f.disbursement_id)).id IS NULL))
       AND (v_q IS NULL
            OR app.norm_name(concat_ws(' ', t.ref, c.name_ar, c.name_en, f.issuer_name, pa.name_ar, f.invoice_no, f.payment_no, f.bl_read,
                                       t.bl_number, t.house_bl_number, ft.label_ar, ft.label_en)) LIKE '%' || v_q || '%'
            OR (v_qc IS NOT NULL AND (v_qc = ANY (f.containers_read)
                OR EXISTS (SELECT 1 FROM public.containers k WHERE k.transaction_id = t.id AND k.container_no = v_qc))))
  ), l AS (
    SELECT z.f, z.tone, z.unrec, row_number() OVER (ORDER BY z.d DESC, (z.f).created_at DESC, (z.f).id DESC)::int AS o
      FROM z WHERE v_tone IS NULL OR z.tone = v_tone
  )
  SELECT count(*)::int,
         jsonb_build_object(
           'count', count(*) FILTER (WHERE (l.f).hidden_at IS NULL),
           'office_paid', coalesce(sum((l.f).amount) FILTER (WHERE (l.f).hidden_at IS NULL AND (l.f).status = 'paid' AND (l.f).payer = 'office'), 0),
           'client_paid', coalesce(sum((l.f).amount) FILTER (WHERE (l.f).hidden_at IS NULL AND (l.f).status = 'paid' AND (l.f).payer = 'client'), 0),
           'unpaid', coalesce(sum((l.f).amount) FILTER (WHERE (l.f).hidden_at IS NULL AND (l.f).status = 'unpaid'), 0),
           'undocumented_count', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND (l.f).status = 'undocumented'),
           'unrecorded_count', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.unrec),
           'tones', jsonb_build_object(
             'red', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.tone = 'red'),
             'yellow', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.tone = 'yellow'),
             'green', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.tone = 'green'),
             'grey', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.tone = 'grey'),
             'none', count(*) FILTER (WHERE (l.f).hidden_at IS NULL AND l.tone = 'none'))),
         coalesce(jsonb_agg(app.fee_row(l.f) ORDER BY l.o) FILTER (WHERE l.o > v_offset AND l.o <= v_offset + v_limit), '[]'::jsonb)
    INTO v_total, v_totals, v_rows
    FROM l;
  RETURN jsonb_build_object('total', v_total, 'limit', v_limit, 'offset', v_offset, 'today', v_today,
                            'date_from', v_from, 'date_to', v_to, 'rows', v_rows, 'totals', v_totals);
END $$;

-- record_fee_invoice_payment(p_fee, p_payload (the record_payment_bundle form of ONE transaction: movement_type org_paid for
--   payer office | client_direct for payer client, service_item_id | service_code, paid_amount, paid_at, method, sadad_number …,
--   documents …; transaction_id defaults to the invoice's), p_idem_key) → {payment: app.pay_detail, fee: app.fee_row}.
--   Finance writers of the branch. The invoice must be paid (payer known) and have no recorded payment yet (a void one may be
--   replaced). app.pay_record runs every check of the payments register; then the payment is linked to the invoice and to the
--   item's paid / payer answers in the same transaction.
CREATE OR REPLACE FUNCTION public.record_fee_invoice_payment(p_fee uuid, p_payload jsonb, p_idem_key uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb); f public.tx_fee_invoices; v_tx public.transactions; v_replay jsonb; v_id uuid;
  v_d public.client_disbursements; v_null public.client_disbursements; v_mt text; v_keys text[];
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  SELECT * INTO f FROM public.tx_fee_invoices x WHERE x.id = p_fee;
  IF f.id IS NULL OR NOT app.has_branch_role(f.org_id, f.branch_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'fee_invoice'); END IF;
  v_tx := app.g3_lock_tx(f.transaction_id, app.fin_write_roles());
  SELECT * INTO f FROM public.tx_fee_invoices x WHERE x.id = p_fee FOR UPDATE;
  v_replay := app.idem_begin('record_fee_invoice_payment', p_idem_key, jsonb_build_object('fee', p_fee, 'payload', p - 'idempotencyKey'), v_tx.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF f.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'hidden'); END IF;
  IF f.status <> 'paid' OR f.payer IS NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'not_paid'); END IF;
  IF (app.fee_live_disbursement(f.disbursement_id)).id IS NOT NULL THEN PERFORM app.fail('MRS_FEE_LINKED', 'disbursement'); END IF;
  IF p ? 'allocations' OR coalesce(p ->> 'pattern', 'single') <> 'single' THEN PERFORM app.fail('MRS_INVALID', 'pattern'); END IF;
  IF p ? 'keep_documents' OR p ? 'remove_document_ids' THEN PERFORM app.fail('MRS_INVALID', 'keep_documents'); END IF;
  IF app.puuid(p, 'transaction_id') IS NULL THEN
    p := p || jsonb_build_object('transaction_id', f.transaction_id);
  ELSIF app.puuid(p, 'transaction_id') <> f.transaction_id THEN
    PERFORM app.fail('MRS_INVALID', 'transaction_id');
  END IF;
  v_mt := app.ptext(p, 'movement_type', 30);
  IF v_mt IS DISTINCT FROM (CASE f.payer WHEN 'office' THEN 'org_paid' WHEN 'client' THEN 'client_direct' END) THEN
    PERFORM app.fail('MRS_INVALID', 'movement_type');
  END IF;
  v_id := app.pay_record(p - 'idempotencyKey', v_null);
  SELECT * INTO v_d FROM public.client_disbursements d WHERE d.id = v_id;
  UPDATE public.tx_fee_invoices x SET disbursement_id = v_id, linked_at = now(), linked_by = auth.uid() WHERE x.id = f.id RETURNING * INTO f;
  -- the item's paid / payer answers carry the payment too (the column reserved by 20261216011100)
  IF f.action_id IS NOT NULL THEN
    SELECT coalesce(array_agg(e ->> 'key'), '{}') INTO v_keys FROM public.tx_stage_actions a, jsonb_array_elements(a.questions) e
     WHERE a.id = f.action_id AND (e ->> 'key' = 'paid' OR coalesce((e ->> 'pay_link')::boolean, false));
    UPDATE public.tx_action_answers x SET disbursement_id = v_id
     WHERE x.transaction_id = f.transaction_id AND x.action_id = f.action_id AND x.question_key = ANY (v_keys);
  END IF;
  RETURN app.idem_finish('record_fee_invoice_payment', p_idem_key, jsonb_build_object('payment', app.pay_detail(v_d), 'fee', app.fee_row(f)));
END $$;

-- ---------------------------------------------------------------------
-- 7. the export log: the report 'tx_fees' (finance gate)
-- ---------------------------------------------------------------------
-- the export (logged) filter keys of the statement
CREATE OR REPLACE FUNCTION app.fee_export_keys() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['q','date_from','date_to','period','status','payer','fee_type','tone','client_id','transaction_id','branch_id','col_filters',
               'unrecorded']
$$;

ALTER TABLE public.report_exports DROP CONSTRAINT IF EXISTS report_exports_report_check;
ALTER TABLE public.report_exports ADD CONSTRAINT report_exports_report_check
  CHECK (report IN ('search','transactions','containers','trips','margins','costs','fasah_sheet',
                    'movements','payments','tx_followup','fasah_recon','tx_fees'));

-- from 20261124000100_legacy_reports.sql (latest), lines changed are marked «FEE»
CREATE OR REPLACE FUNCTION app.rpt_export_keys(p_report text) RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT array(SELECT k FROM unnest(CASE p_report
      WHEN 'search' THEN app.rpt_search_keys()
      WHEN 'transactions' THEN app.rpt_search_keys()
      WHEN 'containers' THEN app.rpt_container_keys()
      WHEN 'trips' THEN app.rpt_trip_keys()
      WHEN 'margins' THEN ARRAY['branch_id','client_id','from','to','operational_status','level','currency']
      WHEN 'costs' THEN ARRAY['group_by','from','to','branch_id','client_id','supplier_id','service_code','level','currency','include_overhead']
      WHEN 'fasah_sheet' THEN ARRAY['transaction_id']
      WHEN 'movements' THEN app.rpt_mv_keys()                                                                         -- RPT
      WHEN 'payments' THEN app.rpt_pay_keys()                                                                         -- RPT
      WHEN 'tx_followup' THEN app.rpt_search_keys()                                                                   -- RPT
      WHEN 'fasah_recon' THEN ARRAY['months','port_codes','files','statuses','system_only']                                         -- RPT
      WHEN 'tx_fees' THEN app.fee_export_keys()                                                                       -- FEE
      ELSE ARRAY[]::text[] END) k WHERE k NOT IN ('limit','offset'))
$$;

-- from 20261124000100_legacy_reports.sql (latest), lines changed are marked «FEE»
CREATE OR REPLACE FUNCTION public.log_report_export(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb); v_report text; v_format text; v_f jsonb; v_rows numeric; k text; v jsonb;
  v_id uuid; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.only_keys(p, ARRAY['report','format','filters','row_count']);
  IF jsonb_typeof(p -> 'report') IS DISTINCT FROM 'string' OR NOT app.is_code('report_kind', p ->> 'report') THEN
    PERFORM app.fail('MRS_INVALID', 'report');
  END IF;
  IF jsonb_typeof(p -> 'format') IS DISTINCT FROM 'string' OR NOT app.is_code('export_format', p ->> 'format') THEN
    PERFORM app.fail('MRS_INVALID', 'format');
  END IF;
  v_report := p ->> 'report'; v_format := p ->> 'format';
  v_f := coalesce(nullif(p -> 'filters', 'null'::jsonb), '{}'::jsonb);
  -- the report's own gate
  PERFORM app.rpt_gate_staff(p_org);
  IF v_report IN ('margins','costs','payments','tx_fees') THEN PERFORM app.fin_org_read(p_org); END IF;             -- FEE tx_fees
  IF jsonb_typeof(v_f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  IF v_report = 'trips' AND lower(coalesce(v_f ->> 'include_finance', '')) IN ('true','1','on','yes')
     AND NOT app.has_role(p_org, app.trip_finance_roles()) THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'cost');
  END IF;
  IF v_report = 'movements' AND v_f ?| ARRAY['value_min','value_max','revenue_min','revenue_max']                     -- RPT
     AND NOT app.has_role(p_org, app.trip_finance_roles()) THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'cost');
  END IF;
  -- filters: keys of the report, scalar values / arrays of codes, text ≤ 80
  IF octet_length(v_f::text) > 4096 THEN PERFORM app.fail('MRS_TOO_LONG', 'filters'); END IF;
  FOR k, v IN SELECT * FROM jsonb_each(v_f) LOOP
    IF NOT (k = ANY (app.rpt_export_keys(v_report))) THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
    IF jsonb_typeof(v) = 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
    IF jsonb_typeof(v) = 'string' AND char_length(v #>> '{}') > 80 THEN PERFORM app.fail('MRS_TOO_LONG', 'filters'); END IF;
    IF jsonb_typeof(v) = 'array' THEN
      -- ≤ 20 values; a Fasah reconciliation's months / ports follow its ≤ 100 port-month scopes (report_fasah_scope)
      IF jsonb_array_length(v) > (CASE WHEN v_report = 'fasah_recon' AND k IN ('months','port_codes') THEN 100 ELSE 20 END)
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v) e WHERE jsonb_typeof(e) <> 'string') THEN
        PERFORM app.fail('MRS_INVALID', 'filters');
      END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(v) e WHERE char_length(e) > 80) THEN PERFORM app.fail('MRS_TOO_LONG', 'filters'); END IF;
    END IF;
  END LOOP;
  -- row count (G6a-8 caps)
  IF jsonb_typeof(p -> 'row_count') IS DISTINCT FROM 'number' THEN PERFORM app.fail('MRS_INVALID', 'export_rows'); END IF;
  v_rows := (p ->> 'row_count')::numeric;
  IF v_rows <> trunc(v_rows) OR v_rows < 0 OR v_rows > 10000 OR (v_format = 'print' AND v_rows > 2000) THEN
    PERFORM app.fail('MRS_INVALID', 'export_rows');
  END IF;
  INSERT INTO public.report_exports (org_id, actor, report, format, filters, row_count)
  VALUES (p_org, auth.uid(), v_report, v_format, v_f, v_rows::int)
  RETURNING id, created_at INTO v_id, v_at;
  RETURN jsonb_build_object('id', v_id, 'created_at', v_at);
END $$;

-- ---------------------------------------------------------------------
-- 8. conversion: the types are kept, the invoices deleted with the transactions
-- ---------------------------------------------------------------------
-- from 20261216011100_tx_stage_actions.sql (latest), lines changed are marked «FEE»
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
    'public.tx_fee_types',                                                                              -- FEE fee invoice types (20261218000100): configuration, kept
    -- append-only / log tables
    'public.audit_log', 'public.report_exports', 'app.ai_usage', 'public.operational_alert_runs', 'public.client_errors'
  ]::text[]
$$;

-- from 20261217000100_acct_opening_search.sql (latest), lines changed are marked «FEE»
CREATE OR REPLACE FUNCTION app.convert_delete_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    -- intake / clients / access
    'public.service_requests', 'public.clients', 'public.client_aliases', 'public.client_users', 'public.invitations',
    'public.idempotency_keys', 'public.import_batches', 'public.import_rows', 'public.contact_messages',
    -- operations
    'public.tx_storage_overrides', 'public.container_storage',                                                    -- SG (20261206000100)
    'public.tx_fee_invoices',                                                                                     -- FEE (20261218000100)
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
-- 9. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--    restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.fee_ident_norm(text), app.tg_tx_fee_types_before(), app.tg_tx_fee_before(),
  app.fee_type_for(uuid, text), app.fee_live_disbursement(uuid), app.fee_mismatch(public.tx_fee_invoices),
  app.fee_tone(public.tx_fee_invoices, date), app.fee_row(public.tx_fee_invoices), app.fee_sync_answers(uuid, uuid, text),
  app.tg_fee_from_answer(), app.fee_apply(public.tx_fee_invoices, jsonb, public.transactions), app.seed_tx_fee_types(uuid),
  app.tg_org_seed_tx_fee_types(), app.fee_export_keys()
FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.rpt_export_keys(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION app.convert_keep_tables(), app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.log_report_export(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_report_export(uuid, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.save_tx_fee_invoice(uuid, jsonb, uuid, int, uuid), public.hide_tx_fee_invoice(uuid, int, text),
  public.tx_fee_invoices(uuid), public.get_tx_fee_invoice(uuid), public.list_tx_fee_invoices(uuid, jsonb),
  public.record_fee_invoice_payment(uuid, jsonb, uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_tx_fee_invoice(uuid, jsonb, uuid, int, uuid), public.hide_tx_fee_invoice(uuid, int, text),
  public.tx_fee_invoices(uuid), public.get_tx_fee_invoice(uuid), public.list_tx_fee_invoices(uuid, jsonb),
  public.record_fee_invoice_payment(uuid, jsonb, uuid)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261218000100', 'tx_fee_invoices')
ON CONFLICT (version) DO NOTHING;
