-- =====================================================================
-- 20261221000100_tx_inbox_intake — the owner's new transaction flow, phase 8 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §ج5, step 1 of «ترتيب التنفيذ»): MANUAL intake into the same inbox, then the pipeline every source will use. Staff drop /
-- paste / share / pick files; each file is stored first, read once (the ai-extract 'archive' request: classify + read, the
-- Jeddah correction, the reuse of an earlier reading of the same bytes), linked to its transaction (container → B/L →
-- declaration → Fasah importer number, else «معاملة جديدة») and waits in «الوارد اليوم» until a staff member confirms it
-- with one click. Nothing is written to a transaction before that click; after it the EXISTING writers run (documents, the
-- draft document batch, the declaration approval, the appointment cards → the transport statement).
-- The shared e-mail is NOT connected by this migration (nor any mailbox, WhatsApp, Google Drive): the table only leaves
-- room for them (source from the settings, msg_attachment_id).
--   1. settings (status_labels, never CHECK lists): inbox_source (manual / email / whatsapp), inbox_via (how a file came
--      in), inbox_item_state, inbox_match_by, inbox_follow_up, inbox_new_tx_kinds (the kinds that may start a transaction).
--   2. table public.inbox_items (one row per received file, any source; RLS on, anon revoked, SELECT only through the
--      policy, written only by the RPCs below; trg_codes + trg_touch + trg_audit; the bytes counted once on stored_at).
--      The same bytes twice in an org (any source, any way): one live original (inbox_items_org_sha_uq); the second is a
--      'duplicate' pointer row (who sent it again, how), never uploaded nor read; bytes already a live document of the org
--      are a 'known' pointer row. documents_org_sha_idx for that lookup.
--   3. storage policies marsa_inbox_read / marsa_inbox_insert on storage.objects (bucket documents): an inbox file is read
--      by the staff who can read its row and uploaded once into the path its creator registered (within 24 h).
--   4. re-created (verbatim + lines marked «IB»): documents_path_chk (+ the inbox path of a confirmed inbox file:
--      source upload / email / whatsapp, source_ref inb:<id>, <org>/inbox/<id>/<name>), app.g7_tg_storage_enforced (the
--      bytes of an inbox file are counted once, on inbox_items), app.convert_delete_tables (+ inbox_items: test data at a
--      conversion). New: app.tg_documents_inbox_guard + trg_inbox_guard on documents (the inbox provenance is written only
--      by inbox_confirm, never by an API caller).
--   5. RPCs (staff who read messages read; the message triage roles write; the writers keep their own role checks):
--      inbox_register_files, inbox_mark_stored, inbox_claim, inbox_file_result, inbox_list, inbox_get, inbox_counts,
--      inbox_set_kind, inbox_confirm («تأكيد»), inbox_new_transaction («معاملة جديدة»), inbox_hide, inbox_retry.
--
--   inbox_confirm (the human confirmation; one database transaction): the item is locked and its version checked; the
--   transaction must be visible to the caller (triage role on its branch), live, of the org; the documents row (id = the
--   item id, at the inbox path, no bytes copied; the same bytes already a live document of that transaction → that row);
--   then, with mode 'apply', by kind (each writer in its own sub-block: a refusal never undoes the document and is
--   reported with a follow-up): B/L / commercial invoice / packing list → the transaction's draft document batch
--   (create_doc_batch + attach_doc_batch_document; approve_doc_batch stays a human step in the document batch screen);
--   a prepared customs declaration → get_declaration_review + approve_declaration_extraction (no B/L mismatch confirmed
--   here); an appointment card → save_appointment_draft + approve_appointment_draft (a full exit needs the transport party,
--   a review key the reading never holds: the card stays failed in the transaction's draft, follow-up appt_review; an
--   empty entry is skipped = approved); a fee /
--   operator invoice → document only, read and saved in the phase 5 fee section of the transaction; anything else →
--   document only. A reading linked to another transaction → document only (follow-up reading_elsewhere). Mode 'attach'
--   («حفظ كمرفق فقط») → document only. Then the reading is linked to the document, the item becomes 'confirmed' and
--   confirm_basis records the suggestion shown, the transaction chosen, the writers' results and the follow-up.
--
--   JSON contracts:
--     item (app.inbox_item_json): {id, org_id, branch_id, source, via, folder, name, mime, size_bytes, sha256, storage_path,
--       stored, state, display, dup_of, known{document_id, transaction_id, ref, visible}|null, kind, kind_source, page_types,
--       declaration_stage, extraction_id, numbers{containers[], bls[], declarations[]}, importer_no, meta, attempts,
--       last_error, doc_batch_id, transaction_id, tx_ref, document_id, confirmed_by, confirmed_by_name, confirmed_at,
--       confirm_basis, hidden, hidden_reason, created_by, created_by_name, created_at, updated_at, version,
--       suggestion (live states only: ready / attachment / failed / awaiting_tx)}
--       display: ready (one open visible transaction by container / B/L / declaration) | check (by the importer number:
--       confirm it) | choose (several, closed only, or nothing found) | new_tx («معاملة جديدة؟») | reading | awaiting_tx |
--       failed | duplicate | known | confirmed | hidden
--     suggestion (app.inbox_suggest): {transaction_id|null, match_by container|bl|declaration|importer|doc_batch|null, ref,
--       matched[], candidates[≤ 5 {transaction_id, ref, client_name, by, matched[], open, visible}], new}
--       (a transaction of a branch the caller cannot read: {transaction_id null, ref null, client_name null, visible false})
--     confirm result: {item, document_id, document_existing, results[{writer document|doc_batch|declaration|appointment,
--       status created|existing|attached|already|approved|skipped|failed, code?, doc_batch_id?}], follow_up
--       doc_batch_review|decl_review|appt_review|fee_read|reading_elsewhere|none, replayed?}
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS, ON CONFLICT).
--   Down-path: DROP FUNCTION the public.inbox_* RPCs and the app.inbox_* helpers, app.extraction_numbers(document_extractions),
--   app.tg_inbox_codes(), app.tg_documents_inbox_guard() (DROP TRIGGER trg_inbox_guard ON public.documents first);
--   DROP POLICY marsa_inbox_read, marsa_inbox_insert ON storage.objects; DROP TABLE public.inbox_items (void the confirmed
--   inbox documents first; the stored objects stay in the bucket: copy them out first); DROP INDEX
--   public.documents_org_sha_idx; re-create documents_path_chk, app.g7_tg_storage_enforced and app.convert_delete_tables
--   from 20261220000100; DELETE FROM public.status_labels WHERE domain LIKE 'inbox\_%'; DELETE FROM public.schema_versions
--   WHERE version = '20261221000100'.
--   No Edge Function change and no redeploy: the phase 7 ai-extract 'archive' request is used as it is.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261220000100')
     OR to_regclass('public.msg_attachments') IS NULL
     OR to_regprocedure('app.tts_keys(uuid,uuid[],text[])') IS NULL
     OR to_regprocedure('app.archive_client_resolve(uuid,text,text[])') IS NULL
     OR to_regprocedure('app.archive_code_ok(text,text)') IS NULL
     OR to_regprocedure('public.create_doc_batch(uuid,jsonb)') IS NULL
     OR to_regprocedure('public.attach_doc_batch_document(uuid,jsonb)') IS NULL
     OR to_regprocedure('public.get_declaration_review(uuid,uuid)') IS NULL
     OR to_regprocedure('public.approve_declaration_extraction(uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.save_appointment_draft(uuid,jsonb)') IS NULL
     OR to_regprocedure('public.approve_appointment_draft(uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'TX INBOX INTAKE preflight: apply tx_archive_entry (20261220000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. settings (labels; the codes are validated by a trigger against these rows, never by CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('inbox_source', 'manual', 1, 'يدوي', 'Manual', false),
  ('inbox_source', 'email', 2, 'إيميل', 'E-mail', false),
  ('inbox_source', 'whatsapp', 3, 'واتساب', 'WhatsApp', false),
  ('inbox_via', 'picker', 1, 'زر الإضافة', 'Add button', false),
  ('inbox_via', 'camera', 2, 'الكاميرا', 'Camera', false),
  ('inbox_via', 'drop', 3, 'سحب وإفلات', 'Drag and drop', false),
  ('inbox_via', 'folder', 4, 'مجلد', 'Folder', false),
  ('inbox_via', 'paste', 5, 'لصق', 'Paste', false),
  ('inbox_via', 'share', 6, 'مشاركة من الجوال', 'Shared from a phone', false),
  ('inbox_via', 'forward', 7, 'تحويل', 'Forwarded', false),
  ('inbox_item_state', 'registered', 1, 'مسجل', 'Registered', false),
  ('inbox_item_state', 'stored', 2, 'محفوظ', 'Stored', false),
  ('inbox_item_state', 'queued', 3, 'بانتظار القراءة', 'Waiting to be read', false),
  ('inbox_item_state', 'reading', 4, 'قيد القراءة', 'Being read', false),
  ('inbox_item_state', 'ready', 5, 'جاهز للتأكيد', 'Ready to confirm', false),
  ('inbox_item_state', 'attachment', 6, 'مرفق — بانتظار التأكيد', 'Attachment — waiting for confirmation', false),
  ('inbox_item_state', 'failed', 7, 'تعذرت القراءة', 'Reading failed', false),
  ('inbox_item_state', 'duplicate', 8, 'مكرر', 'Duplicate', false),
  ('inbox_item_state', 'known', 9, 'موجود في معاملة', 'Already in a transaction', false),
  ('inbox_item_state', 'awaiting_tx', 10, 'بانتظار إنشاء المعاملة', 'Waiting for the new transaction', false),
  ('inbox_item_state', 'confirmed', 11, 'أُكِّد', 'Confirmed', false),
  ('inbox_item_state', 'hidden', 12, 'مخفي', 'Hidden', false),
  ('inbox_match_by', 'container', 1, 'بالحاوية', 'By container', false),
  ('inbox_match_by', 'bl', 2, 'بالبوليصة', 'By B/L', false),
  ('inbox_match_by', 'declaration', 3, 'بالبيان', 'By declaration', false),
  ('inbox_match_by', 'importer', 4, 'برقم المستورد', 'By importer number', false),
  ('inbox_match_by', 'doc_batch', 5, 'من مسودة المعاملة الجديدة', 'From the new transaction draft', false),
  ('inbox_match_by', 'staff', 6, 'اختيار الموظف', 'Chosen by staff', false),
  ('inbox_follow_up', 'doc_batch_review', 1, 'راجع مستندات الشحنة في المعاملة', 'Review the shipping documents in the transaction', false),
  ('inbox_follow_up', 'decl_review', 2, 'راجع البيان في المعاملة', 'Review the declaration in the transaction', false),
  ('inbox_follow_up', 'appt_review', 3, 'راجع الموعد في المعاملة', 'Review the appointment in the transaction', false),
  ('inbox_follow_up', 'fee_read', 4, 'اقرأ فاتورة السداد في المعاملة', 'Read the fee invoice in the transaction', false),
  ('inbox_follow_up', 'reading_elsewhere', 5, 'القراءة محفوظة لمعاملة أخرى', 'The reading belongs to another transaction', false),
  ('inbox_follow_up', 'none', 6, 'لا شيء', 'Nothing', false),
  ('inbox_new_tx_kinds', 'bill_of_lading', 1, 'بوليصة الشحن', 'Bill of lading', false),
  ('inbox_new_tx_kinds', 'commercial_invoice', 2, 'الفاتورة التجارية', 'Commercial invoice', false),
  ('inbox_new_tx_kinds', 'packing_list', 3, 'بيان التعبئة', 'Packing list', false)
ON CONFLICT (domain, code) DO NOTHING;

-- the kinds that may start a new transaction (the setting)
CREATE OR REPLACE FUNCTION app.inbox_new_tx_kinds() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(l.code ORDER BY l.sort), '{}'::text[]) FROM public.status_labels l WHERE l.domain = 'inbox_new_tx_kinds'
$$;

-- the states still waiting for a staff decision (pending)
CREATE OR REPLACE FUNCTION app.inbox_pending_states() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['registered','stored','queued','reading','ready','attachment','failed','awaiting_tx']
$$;

-- ---------------------------------------------------------------------
-- 2. table
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inbox_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id          uuid NOT NULL REFERENCES public.branches(id),
  source             text NOT NULL DEFAULT 'manual',
  via                text,
  msg_attachment_id  uuid REFERENCES public.msg_attachments(id),
  folder             text CHECK (char_length(folder) <= 255),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  mime               text CHECK (char_length(mime) <= 100),
  size_bytes         bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path       text NOT NULL UNIQUE CHECK (char_length(storage_path) <= 512),
  stored_at          timestamptz,
  state              text NOT NULL DEFAULT 'registered',
  dup_of             uuid REFERENCES public.inbox_items(id),          -- the same bytes already in the inbox: a pointer (no object)
  known_document_id  uuid REFERENCES public.documents(id),            -- the same bytes already a live document: a pointer (no object)
  kind               text CHECK (kind IS NULL OR kind = ANY (app.document_kinds())),
  kind_source        text CHECK (kind_source IN ('ai','name','staff','reused')),
  page_types         jsonb CHECK (page_types IS NULL OR (jsonb_typeof(page_types) = 'array' AND jsonb_array_length(page_types) <= 200)),
  declaration_stage  text CHECK (declaration_stage IN ('prepared','final')),
  extraction_id      uuid REFERENCES public.document_extractions(id),
  usage_id           uuid,
  meta               jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(meta) = 'object' AND octet_length(meta::text) <= 20480),
  attempts           int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1000),
  last_error         text CHECK (char_length(last_error) <= 60),
  lease_by           uuid,
  lease_until        timestamptz,
  doc_batch_id       uuid REFERENCES public.doc_batches(id),
  transaction_id     uuid,
  document_id        uuid REFERENCES public.documents(id),
  confirmed_by       uuid,
  confirmed_at       timestamptz,
  confirm_basis      jsonb CHECK (confirm_basis IS NULL OR (jsonb_typeof(confirm_basis) = 'object' AND octet_length(confirm_basis::text) <= 20480)),
  hidden_by          uuid,
  hidden_at          timestamptz,
  hidden_reason      text CHECK (char_length(hidden_reason) <= 300),
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inbox_items_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id),
  CONSTRAINT inbox_items_path_chk CHECK (
    split_part(storage_path, '/', 1) = org_id::text
    AND split_part(storage_path, '/', 2) = 'inbox'
    AND split_part(storage_path, '/', 3) = id::text
    AND split_part(storage_path, '/', 4) <> ''
    AND split_part(storage_path, '/', 5) = ''
    AND storage_path NOT LIKE '%..%'),
  CONSTRAINT inbox_items_hidden_chk CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL)),
  CONSTRAINT inbox_items_lease_chk CHECK ((lease_by IS NULL) = (lease_until IS NULL)),
  CONSTRAINT inbox_items_confirm_chk CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)
                                           AND (document_id IS NULL OR transaction_id IS NOT NULL)),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.inbox_items IS 'Owner phase 8 (20261221000100) «الوارد اليوم»: one file received into the inbox from any source (manual today: who uploaded it and how; e-mail / WhatsApp later), stored at <org>/inbox/<id>/<name> before any reading, its kind, its reading (never read twice), the transaction suggested and, after the staff confirmation only, the transaction and documents row it went to. The same bytes twice are pointer rows (duplicate / known). Hidden, never deleted. Written only by the inbox_* RPCs; audited.';

-- never twice: one live original per bytes in an org (any source); duplicates / known / hidden rows are pointers. A
-- confirmed original leaves the slot: the same bytes again are then 'known' (its document), or a new original when that
-- document was voided / its transaction cancelled (the file can come back in)
CREATE UNIQUE INDEX IF NOT EXISTS inbox_items_org_sha_uq ON public.inbox_items (org_id, sha256)
  WHERE dup_of IS NULL AND known_document_id IS NULL AND hidden_at IS NULL AND state <> 'confirmed';
CREATE INDEX IF NOT EXISTS inbox_items_org_day_idx ON public.inbox_items (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inbox_items_org_state_idx ON public.inbox_items (org_id, state);
CREATE INDEX IF NOT EXISTS inbox_items_lease_idx ON public.inbox_items (org_id, state) WHERE state IN ('queued','reading');
CREATE INDEX IF NOT EXISTS inbox_items_tx_idx ON public.inbox_items (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inbox_items_batch_idx ON public.inbox_items (doc_batch_id) WHERE doc_batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS inbox_items_sha_idx ON public.inbox_items (org_id, sha256);
-- the "already a document" lookup of a registration
CREATE INDEX IF NOT EXISTS documents_org_sha_idx ON public.documents (org_id, sha256) WHERE voided_at IS NULL;

-- the codes come from the settings (status_labels), never from a CHECK list
CREATE OR REPLACE FUNCTION app.tg_inbox_codes() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT app.archive_code_ok('inbox_source', NEW.source) THEN PERFORM app.fail('MRS_INVALID', 'source'); END IF;
  IF NEW.via IS NOT NULL AND NOT app.archive_code_ok('inbox_via', NEW.via) THEN PERFORM app.fail('MRS_INVALID', 'via'); END IF;
  IF NOT app.archive_code_ok('inbox_item_state', NEW.state) THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_codes ON public.inbox_items;
CREATE TRIGGER trg_codes BEFORE INSERT OR UPDATE ON public.inbox_items FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_codes();
DROP TRIGGER IF EXISTS trg_touch ON public.inbox_items;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.inbox_items FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
ALTER TABLE public.inbox_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbox_items FROM anon;
REVOKE ALL ON public.inbox_items FROM authenticated;
GRANT SELECT ON public.inbox_items TO authenticated;
-- the business changes only (the lease churn of the reading queue is not a business change)
DROP TRIGGER IF EXISTS trg_audit ON public.inbox_items;
DROP TRIGGER IF EXISTS trg_audit_ins ON public.inbox_items;
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.inbox_items FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.inbox_items FOR EACH ROW
  WHEN (OLD.kind IS DISTINCT FROM NEW.kind OR OLD.transaction_id IS DISTINCT FROM NEW.transaction_id
        OR OLD.document_id IS DISTINCT FROM NEW.document_id OR OLD.hidden_at IS DISTINCT FROM NEW.hidden_at
        OR OLD.stored_at IS DISTINCT FROM NEW.stored_at OR OLD.doc_batch_id IS DISTINCT FROM NEW.doc_batch_id
        OR OLD.created_by IS DISTINCT FROM NEW.created_by
        OR (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('ready','attachment','failed','awaiting_tx','confirmed','hidden')))
  EXECUTE FUNCTION app.tg_audit();
-- the bytes of an inbox file are counted once, when its upload is confirmed (inbox_mark_stored sets stored_at); a pointer
-- row (duplicate / known) has no object and counts nothing. The documents row of a confirmed file is not counted again.
DROP TRIGGER IF EXISTS trg_g7_storage ON public.inbox_items;
CREATE TRIGGER trg_g7_storage BEFORE UPDATE OF stored_at ON public.inbox_items FOR EACH ROW
  WHEN (OLD.stored_at IS NULL AND NEW.stored_at IS NOT NULL AND NEW.dup_of IS NULL AND NEW.known_document_id IS NULL)
  EXECUTE FUNCTION app.g7_tg_storage_enforced();

-- read: the staff who read messages on the item's branch (a portal client never); role array spelled out (G6b rule:
-- app.msg_read_roles() is not executable by the API roles)
SELECT app.drop_policies('inbox_items');
CREATE POLICY inbox_items_select ON public.inbox_items FOR SELECT TO authenticated
  USING (app.has_branch_role(org_id, branch_id, ARRAY['clearance_staff','transport_staff','accountant','accounts_manager',
                                                      'operations_manager','branch_manager','supervisor','admin']));

-- ---------------------------------------------------------------------
-- 3. storage policies (bucket documents; no UPDATE / DELETE policy)
-- ---------------------------------------------------------------------
DO $st$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE WARNING 'INBOX: storage.objects missing — inbox storage policies not installed';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS marsa_inbox_read ON storage.objects;
  DROP POLICY IF EXISTS marsa_inbox_insert ON storage.objects;
  -- read: evaluated as the caller, so public.inbox_items RLS applies inside the EXISTS
  CREATE POLICY marsa_inbox_read ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.storage_path = storage.objects.name)
  );
  -- insert: only once, into the path of an inbox file the caller registered (within 24 h), never a pointer / hidden row
  CREATE POLICY marsa_inbox_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'documents'
    AND array_length(storage.foldername(name), 1) = 3
    AND EXISTS (SELECT 1 FROM public.inbox_items i
                WHERE i.storage_path = storage.objects.name
                  AND i.created_by = auth.uid()
                  AND i.stored_at IS NULL AND i.hidden_at IS NULL AND i.dup_of IS NULL AND i.known_document_id IS NULL
                  AND i.created_at > now() - interval '24 hours')
  );
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'INBOX: no privilege on storage.objects — inbox storage policies not installed';
END $st$;

-- ---------------------------------------------------------------------
-- 4. re-created objects (verbatim; changed lines marked «IB»)
-- ---------------------------------------------------------------------
-- documents_path_chk (20261220000100): + the inbox path of a confirmed inbox file (source upload / email / whatsapp,
-- source_ref inb:<id>)
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_path_chk;
ALTER TABLE public.documents ADD CONSTRAINT documents_path_chk CHECK (
    split_part(storage_path, '/', 1) = org_id::text
    AND ( (transaction_id IS NOT NULL AND split_part(storage_path, '/', 2) = transaction_id::text)
       OR (request_id IS NOT NULL AND split_part(storage_path, '/', 2) = 'r_' || request_id::text)
       OR (transaction_id IS NOT NULL AND source = 'import' AND source_ref = 'arc:' || id::text
           AND split_part(storage_path, '/', 2) ~ '^a_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
       OR (transaction_id IS NOT NULL AND source IN ('upload','email','whatsapp') AND source_ref = 'inb:' || id::text   -- IB
           AND split_part(storage_path, '/', 2) = 'inbox') )                                                              -- IB
    AND split_part(storage_path, '/', 3) = id::text
    AND split_part(storage_path, '/', 4) <> ''
    AND storage_path NOT LIKE '%..%'
  );

-- the documents source of an inbox source (manual → upload; the uploader is documents.uploaded_by)
CREATE OR REPLACE FUNCTION app.inbox_doc_source(p_source text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_source WHEN 'manual' THEN 'upload' WHEN 'email' THEN 'email' WHEN 'whatsapp' THEN 'whatsapp' END
$$;

-- the inbox provenance of a documents row (source_ref 'inb:<id>', the <org>/inbox/ path) is written only by inbox_confirm
-- (app.inbox_document, SECURITY DEFINER, while marsa.tx_inbox is on) for a stored, not yet confirmed inbox file at that
-- exact path: an API caller can never claim it (no uncounted bytes, no read of another file's bytes)
CREATE OR REPLACE FUNCTION app.tg_documents_inbox_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF coalesce(NEW.source_ref, '') LIKE 'inb:%' OR split_part(coalesce(NEW.storage_path, ''), '/', 2) = 'inbox' THEN
    -- an API caller is refused first (the checks below read tables and helpers it has no grant on)
    IF app.is_api_caller() THEN PERFORM app.fail('MRS_FORBIDDEN', 'inbox_document'); END IF;
    IF coalesce(current_setting('marsa.tx_inbox', true), '') <> 'on'
       OR NEW.source_ref IS DISTINCT FROM 'inb:' || NEW.id::text
       OR NOT EXISTS (SELECT 1 FROM public.inbox_items i
                       WHERE i.id = NEW.id AND i.org_id = NEW.org_id AND i.storage_path = NEW.storage_path
                         AND NEW.source IS NOT DISTINCT FROM app.inbox_doc_source(i.source)
                         AND i.stored_at IS NOT NULL AND i.document_id IS NULL AND i.hidden_at IS NULL
                         AND i.dup_of IS NULL AND i.known_document_id IS NULL) THEN
      PERFORM app.fail('MRS_FORBIDDEN', 'inbox_document');
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_inbox_guard ON public.documents;
CREATE TRIGGER trg_inbox_guard BEFORE INSERT ON public.documents FOR EACH ROW EXECUTE FUNCTION app.tg_documents_inbox_guard();

-- from 20261220000100_tx_archive_entry.sql (latest), lines changed are marked «IB»
CREATE OR REPLACE FUNCTION app.g7_tg_storage_enforced() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.g7_assert_active(NEW.org_id);
  IF TG_TABLE_NAME = 'documents' THEN                                                       -- AR
    -- an approved archive file: its bytes were counted on archive_files                    -- AR
    IF NEW.source = 'import' AND NEW.source_ref = 'arc:' || NEW.id::text                    -- AR
       AND EXISTS (SELECT 1 FROM public.archive_files f WHERE f.id = NEW.id AND f.org_id = NEW.org_id  -- AR
                     AND f.storage_path = NEW.storage_path AND f.stored_at IS NOT NULL AND f.document_id IS NULL) THEN  -- AR
      RETURN NEW;                                                                           -- AR
    END IF;                                                                                 -- AR
    -- a confirmed inbox file: its bytes were counted on inbox_items                       -- IB
    IF NEW.source_ref = 'inb:' || NEW.id::text                                              -- IB
       AND EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.id = NEW.id AND i.org_id = NEW.org_id  -- IB
                     AND i.storage_path = NEW.storage_path AND i.stored_at IS NOT NULL AND i.document_id IS NULL) THEN  -- IB
      RETURN NEW;                                                                           -- IB
    END IF;                                                                                 -- IB
  END IF;                                                                                   -- AR
  PERFORM app.g7_bump(NEW.org_id, 'storage_bytes', NEW.size_bytes, true);
  RETURN NEW;
END $$;

-- from 20261220000100_tx_archive_entry.sql (latest), lines changed are marked «IB»: the inbox rows are test data at a
-- conversion (deleted with the transactions)
CREATE OR REPLACE FUNCTION app.convert_delete_tables() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY[
    -- intake / clients / access
    'public.service_requests', 'public.clients', 'public.client_aliases', 'public.client_users', 'public.invitations',
    'public.idempotency_keys', 'public.import_batches', 'public.import_rows', 'public.contact_messages',
    -- operations
    'public.tx_storage_overrides', 'public.container_storage',                                                    -- SG (20261206000100)
    'public.tx_fee_invoices',                                                                                     -- FEE (20261218000100)
    'public.archive_files', 'public.archive_groups', 'public.archive_batches',                                   -- AR (20261220000100)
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
-- 5. helpers (app.*; revoked from every API role in §7)
-- ---------------------------------------------------------------------
-- an item for a read / a write: visible to the caller (the message read roles of its branch); p_write: the triage roles
CREATE OR REPLACE FUNCTION app.inbox_item_lock(p_item uuid, p_write boolean) RETURNS public.inbox_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO i FROM public.inbox_items x WHERE x.id = p_item;
  IF i.id IS NULL OR NOT app.has_branch_role(i.org_id, i.branch_id, app.msg_read_roles()) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'inbox_item');
  END IF;
  IF p_write THEN
    IF NOT app.has_branch_role(i.org_id, i.branch_id, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
    SELECT * INTO i FROM public.inbox_items x WHERE x.id = p_item FOR UPDATE;
  END IF;
  RETURN i;
END $$;

-- the branch of a registration: the one given (active, of the org, triage role there), else the caller's only triage
-- branch, else the org's only active branch (else MRS_REQUIRED branch_id)
CREATE OR REPLACE FUNCTION app.inbox_branch(p_org uuid, p_branch uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_branch uuid := p_branch;
BEGIN
  IF v_branch IS NULL THEN
    SELECT CASE WHEN count(DISTINCT m.branch_id) = 1 AND bool_and(m.branch_id IS NOT NULL) THEN min(m.branch_id::text)::uuid END INTO v_branch
      FROM public.memberships m WHERE m.user_id = auth.uid() AND m.org_id = p_org AND m.is_active AND m.role = ANY (app.msg_triage_roles());
  END IF;
  IF v_branch IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN min(x.id::text)::uuid END INTO v_branch FROM public.branches x WHERE x.org_id = p_org AND x.is_active;
  END IF;
  IF v_branch IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'branch_id'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches x WHERE x.id = v_branch AND x.org_id = p_org AND x.is_active) THEN
    PERFORM app.fail('MRS_INVALID', 'branch_id');
  END IF;
  IF NOT app.has_branch_role(p_org, v_branch, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'branch'); END IF;
  RETURN v_branch;
END $$;

-- an earlier reading of the same bytes in the org (never read twice) → {extraction_id, kind, declaration_stage, page_types,
-- meta} or NULL: an inbox item (classified / read), an archive file (read / reused / attachment), else the edge function's
-- own reuse rule (handler findReading: a full v3 AI reading of a read kind, never a quick one, an unlinked one first; a
-- customs declaration only from an archive reading, never a final one)
CREATE OR REPLACE FUNCTION app.inbox_prev_reading(p_org uuid, p_sha text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items; f public.archive_files; e public.document_extractions;
BEGIN
  SELECT * INTO i FROM public.inbox_items y
   WHERE y.org_id = p_org AND y.sha256 = p_sha AND y.kind IS NOT NULL AND y.kind_source IN ('ai','staff','reused')
     AND y.state IN ('ready','attachment','awaiting_tx','confirmed','hidden') AND y.dup_of IS NULL AND y.known_document_id IS NULL
     -- a read kind counts only with its live reading of that kind (a step-1 kind whose step 2 failed, or a staff kind
     -- never read, is no reading: the file is read again); a final declaration and the kinds that are not read need none
     AND (NOT (y.kind = ANY (app.archive_read_kinds())) OR coalesce(y.declaration_stage, '') = 'final'
          OR EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = y.extraction_id AND z.voided_at IS NULL AND z.doc_type = y.kind))
     AND (y.extraction_id IS NULL OR EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = y.extraction_id AND z.voided_at IS NULL))
   ORDER BY (y.extraction_id IS NOT NULL) DESC, y.created_at LIMIT 1;
  IF i.id IS NOT NULL THEN
    RETURN jsonb_build_object('extraction_id', i.extraction_id, 'kind', i.kind, 'declaration_stage', i.declaration_stage,
                              'page_types', i.page_types, 'meta', i.meta - 'numbers');
  END IF;
  SELECT * INTO f FROM public.archive_files y
   WHERE y.org_id = p_org AND y.sha256 = p_sha AND y.kind IS NOT NULL AND y.state IN ('read','reused','attachment')
     AND (NOT (y.kind = ANY (app.archive_read_kinds())) OR coalesce(y.declaration_stage, '') = 'final'
          OR EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = y.extraction_id AND z.voided_at IS NULL AND z.doc_type = y.kind))
     AND (y.extraction_id IS NULL OR EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = y.extraction_id AND z.voided_at IS NULL))
   ORDER BY (y.extraction_id IS NOT NULL) DESC, y.created_at LIMIT 1;
  IF f.id IS NOT NULL THEN
    RETURN jsonb_build_object('extraction_id', f.extraction_id, 'kind', f.kind, 'declaration_stage', f.declaration_stage,
                              'page_types', f.page_types, 'meta', f.meta);
  END IF;
  SELECT * INTO e FROM public.document_extractions z
   WHERE z.org_id = p_org AND z.source_sha256 = p_sha AND z.voided_at IS NULL AND z.doc_type = ANY (app.archive_read_kinds())
     AND coalesce(z.ai_detail ->> 'prompt_version', '') ~ '^ai-doc-v3' AND z.ai_usage_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(z.ai_detail -> 'warnings') = 'array'
                                                             THEN z.ai_detail -> 'warnings' ELSE '[]'::jsonb END) w
                      WHERE w ->> 'source' = 'server' AND w ->> 'code' = 'quick_reading')
     AND (z.doc_type <> 'customs_declaration' OR app.archive_reading_stage(z.ai_detail) IS NOT NULL)
     AND coalesce(app.archive_reading_stage(z.ai_detail), 'prepared') <> 'final'
   ORDER BY (z.transaction_id IS NULL) DESC, z.created_at DESC LIMIT 1;
  IF e.id IS NOT NULL THEN
    RETURN jsonb_build_object('extraction_id', e.id, 'kind', e.doc_type,
      'declaration_stage', CASE WHEN e.doc_type = 'customs_declaration' THEN nullif(app.archive_reading_stage(e.ai_detail), 'unknown') END,
      'page_types', NULL, 'meta', '{}'::jsonb);
  END IF;
  RETURN NULL;
END $$;

-- the numbers a reading carries (comparison forms): {containers[], bls[], declarations[]} (app.archive_file_numbers over a
-- reading row)
CREATE OR REPLACE FUNCTION app.extraction_numbers(e public.document_extractions) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ef jsonb; ad jsonb; v_c text[]; v_b text[]; v_d text[];
BEGIN
  IF e.id IS NULL OR e.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('containers', '[]'::jsonb, 'bls', '[]'::jsonb, 'declarations', '[]'::jsonb);
  END IF;
  ef := coalesce(e.extracted_fields, '{}'::jsonb);
  ad := coalesce(e.ai_detail, '{}'::jsonb);
  v_c := array(SELECT DISTINCT c FROM (
      SELECT app.rpt_norm_container(m[1]) c
        FROM regexp_matches(upper(app.to_western(coalesce(ef ->> 'container_numbers', ''))), '([A-Z]{4}[[:space:]-]?[0-9]{7})', 'g') m
      UNION ALL
      SELECT app.rpt_norm_container(x ->> 'container_number')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(ad -> 'containers') = 'array' THEN ad -> 'containers' ELSE '[]'::jsonb END) x
      UNION ALL
      SELECT app.rpt_norm_container(v) FROM unnest(ARRAY[ad #>> '{appointment,container_no}', ad #>> '{appointment,exit,container_number}',
                                                          ad #>> '{appointment,entry,container_number}']) v
    ) z WHERE c ~ '^[A-Z]{4}[0-9]{7}$' ORDER BY c);
  v_b := array(SELECT DISTINCT b FROM unnest(ARRAY[app.doc_bl_no(ef ->> 'bl_number'), app.doc_bl_no(ad #>> '{appointment,exit,bl_number}'),
                                                   app.doc_bl_no(ad #>> '{appointment,entry,bl_number}')]) b WHERE b IS NOT NULL ORDER BY b);
  v_d := array(SELECT DISTINCT d FROM unnest(ARRAY[app.norm_code(ef ->> 'declaration_number'), app.norm_code(ad #>> '{appointment,exit,declaration_number}'),
                                                   app.norm_code(ad #>> '{appointment,entry,declaration_number}')]) d WHERE d IS NOT NULL ORDER BY d);
  RETURN jsonb_build_object('containers', to_jsonb(v_c), 'bls', to_jsonb(v_b), 'declarations', to_jsonb(v_d));
END $$;

-- the container numbers in a file name (ISO 6346 with a valid check digit): the only numbers of a file that is not read
CREATE OR REPLACE FUNCTION app.inbox_name_numbers(p_name text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('containers', coalesce((SELECT jsonb_agg(c ORDER BY c) FROM (
      SELECT DISTINCT app.rpt_norm_container(m[1]) c
        FROM regexp_matches(upper(app.to_western(coalesce(p_name, ''))), '([A-Z]{4}[[:space:]_-]?[0-9]{7})', 'g') m) z
     WHERE c ~ '^[A-Z]{4}[0-9]{7}$' AND app.msg_iso6346_ok(c)), '[]'::jsonb),
    'bls', '[]'::jsonb, 'declarations', '[]'::jsonb)
$$;

-- the live reading of an item (NULL when none)
CREATE OR REPLACE FUNCTION app.inbox_ext(i public.inbox_items) RETURNS public.document_extractions
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.* FROM public.document_extractions e WHERE e.id = i.extraction_id AND e.org_id = i.org_id AND e.voided_at IS NULL
$$;

-- the numbers of an item: its reading, else the numbers saved with it, else its file name
CREATE OR REPLACE FUNCTION app.inbox_numbers(i public.inbox_items) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e public.document_extractions;
BEGIN
  e := app.inbox_ext(i);
  IF e.id IS NOT NULL THEN RETURN app.extraction_numbers(e); END IF;
  IF jsonb_typeof(i.meta -> 'numbers') = 'object' THEN RETURN i.meta -> 'numbers'; END IF;
  RETURN app.inbox_name_numbers(i.name);
END $$;

-- the Fasah importer number of an item (the reading's meta, else its fields)
CREATE OR REPLACE FUNCTION app.inbox_importer(i public.inbox_items) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(regexp_replace(app.to_western(coalesce(i.meta ->> 'importer_no',
           (SELECT e.extracted_fields ->> 'importer_no' FROM public.document_extractions e
             WHERE e.id = i.extraction_id AND e.voided_at IS NULL), '')), '[^0-9]', '', 'g'), '')
$$;

-- a ranked candidate list (open first, then newest) of transactions with the numbers they matched, as the caller may see
-- them (a transaction of a branch the caller cannot read is masked) → [{transaction_id, ref, client_name, by, matched[],
-- open, visible}]
CREATE OR REPLACE FUNCTION app.inbox_cands(p_org uuid, p_hits jsonb, p_by text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(CASE WHEN z.vis THEN jsonb_build_object('transaction_id', z.id, 'ref', z.ref, 'client_name', z.client_name,
                                                                    'by', p_by, 'matched', z.matched, 'open', z.open, 'visible', true)
                                 ELSE jsonb_build_object('transaction_id', NULL, 'ref', NULL, 'client_name', NULL, 'by', p_by,
                                                         'matched', '[]'::jsonb, 'open', z.open, 'visible', false) END
                            ORDER BY z.open DESC, z.created_at DESC, z.id), '[]'::jsonb)
    FROM (SELECT t.id, t.ref, t.created_at, (SELECT c.name_ar FROM public.clients c WHERE c.id = t.client_id) client_name,
                 (t.cancelled_at IS NULL AND t.operational_status <> 'closed' AND NOT t.is_archive) open,
                 app.has_branch_role(p_org, t.branch_id, app.msg_read_roles()) vis,
                 coalesce(h.x -> 'matched', '[]'::jsonb) matched
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_hits) = 'array' THEN p_hits ELSE '[]'::jsonb END) h(x)
            JOIN public.transactions t ON t.id = (h.x ->> 'tx')::uuid AND t.org_id = p_org AND t.cancelled_at IS NULL) z
$$;

-- the transaction suggestion of a file (spec J5: container → B/L → declaration → the Fasah importer number, else a new
-- transaction for the kinds that may start one) → {transaction_id, match_by, ref, matched[], candidates[≤ 5], new}.
-- At each level: exactly one open transaction (not cancelled, not closed, not an archive entry) that the caller can read →
-- suggested; several open → candidates, no suggestion; closed only → kept as candidates and the next level is tried (a
-- container / B/L number can repeat over time, DEC-02: a new shipment must still be able to start a new transaction).
-- Nothing open found → new = true for the kinds that may start a transaction (the closed candidates are still listed).
CREATE OR REPLACE FUNCTION app.inbox_suggest(p_org uuid, p_numbers jsonb, p_importer text, p_kind text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_level text; v_key text; v_nos text[]; v_hits jsonb; v_c jsonb; v_open jsonb; v_cl jsonb; v_client uuid; v_top jsonb;
  v_closed jsonb := '[]'::jsonb;
BEGIN
  FOREACH v_level IN ARRAY ARRAY['container','bl','declaration'] LOOP
    v_key := CASE v_level WHEN 'container' THEN 'containers' WHEN 'bl' THEN 'bls' ELSE 'declarations' END;
    v_nos := array(SELECT DISTINCT x FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_numbers -> v_key) = 'array'
                                                                         THEN p_numbers -> v_key ELSE '[]'::jsonb END) x
                    WHERE btrim(x) <> '');
    CONTINUE WHEN cardinality(v_nos) = 0;
    SELECT jsonb_agg(jsonb_build_object('tx', k.tx_id, 'matched', k.m)) INTO v_hits
      FROM (SELECT y.tx_id, jsonb_agg(DISTINCT y.no) m FROM app.tts_keys(p_org, NULL, v_nos) y WHERE y.kind = v_level GROUP BY y.tx_id) k;
    CONTINUE WHEN v_hits IS NULL;
    v_c := app.inbox_cands(p_org, v_hits, v_level);
    CONTINUE WHEN jsonb_array_length(v_c) = 0;
    v_open := coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_c) x WHERE (x ->> 'open')::boolean), '[]'::jsonb);
    IF jsonb_array_length(v_open) = 0 THEN
      -- closed only (IB-fix): listed, and the next level is tried
      v_closed := v_closed || coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_c) x
                                         WHERE NOT (v_closed @> jsonb_build_array(x))), '[]'::jsonb);
      CONTINUE;
    END IF;
    v_top := CASE WHEN jsonb_array_length(v_open) = 1 AND (v_open -> 0 ->> 'visible')::boolean THEN v_open -> 0 END;
    RETURN jsonb_build_object('transaction_id', v_top ->> 'transaction_id', 'match_by', CASE WHEN v_top IS NOT NULL THEN v_level END,
      'ref', v_top ->> 'ref', 'matched', coalesce(v_top -> 'matched', '[]'::jsonb),
      'candidates', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(v_c) WITH ORDINALITY u(x, o) WHERE o <= 5),
      'new', false);
  END LOOP;
  -- the Fasah importer number: exactly one active client, then its open transactions (suggested, to be checked)
  IF p_importer IS NOT NULL THEN
    v_cl := app.archive_client_resolve(p_org, p_importer, NULL);
    IF v_cl ->> 'method' = 'fasah' THEN
      v_client := (v_cl ->> 'chosen')::uuid;
      SELECT jsonb_agg(jsonb_build_object('tx', t.id, 'matched', jsonb_build_array(p_importer))) INTO v_hits
        FROM public.transactions t
       WHERE t.org_id = p_org AND t.client_id = v_client AND t.cancelled_at IS NULL AND t.operational_status <> 'closed' AND NOT t.is_archive;
      IF v_hits IS NOT NULL THEN
        v_c := app.inbox_cands(p_org, v_hits, 'importer');
        v_top := CASE WHEN jsonb_array_length(v_c) = 1 AND (v_c -> 0 ->> 'visible')::boolean THEN v_c -> 0 END;
        RETURN jsonb_build_object('transaction_id', v_top ->> 'transaction_id', 'match_by', CASE WHEN v_top IS NOT NULL THEN 'importer' END,
          'ref', v_top ->> 'ref', 'matched', coalesce(v_top -> 'matched', '[]'::jsonb),
          'candidates', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(v_c) WITH ORDINALITY u(x, o) WHERE o <= 5),
          'new', false);
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('transaction_id', NULL, 'match_by', NULL, 'ref', NULL, 'matched', '[]'::jsonb,
    'candidates', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(v_closed) WITH ORDINALITY u(x, o) WHERE o <= 5),
    'new', coalesce(p_kind = ANY (app.inbox_new_tx_kinds()), false));
END $$;

-- the live suggestion of an item (ready / attachment / failed: by its numbers; awaiting_tx: the transaction its draft
-- document batch became)
CREATE OR REPLACE FUNCTION app.inbox_item_suggestion(i public.inbox_items) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tx public.transactions;
BEGIN
  -- a draft batch that was discarded (or archived without a transaction) releases its items: suggested by their numbers
  -- again, so they can be confirmed / hidden like any read item
  IF i.state = 'awaiting_tx' AND NOT EXISTS (SELECT 1 FROM public.doc_batches b WHERE b.id = i.doc_batch_id
                                                AND (b.status IN ('draft','approved') OR b.transaction_id IS NOT NULL)) THEN
    RETURN app.inbox_suggest(i.org_id, app.inbox_numbers(i), app.inbox_importer(i), i.kind) || jsonb_build_object('released', true);
  END IF;
  IF i.state = 'awaiting_tx' THEN
    SELECT t.* INTO v_tx FROM public.doc_batches b JOIN public.transactions t ON t.id = b.transaction_id
     WHERE b.id = i.doc_batch_id AND t.cancelled_at IS NULL;
    IF v_tx.id IS NULL THEN
      RETURN jsonb_build_object('transaction_id', NULL, 'match_by', NULL, 'ref', NULL, 'matched', '[]'::jsonb, 'candidates', '[]'::jsonb, 'new', false);
    END IF;
    IF NOT app.has_branch_role(i.org_id, v_tx.branch_id, app.msg_read_roles()) THEN
      RETURN jsonb_build_object('transaction_id', NULL, 'match_by', NULL, 'ref', NULL, 'matched', '[]'::jsonb,
        'candidates', jsonb_build_array(jsonb_build_object('transaction_id', NULL, 'ref', NULL, 'client_name', NULL, 'by', 'doc_batch',
                                                           'matched', '[]'::jsonb, 'open', true, 'visible', false)), 'new', false);
    END IF;
    RETURN jsonb_build_object('transaction_id', v_tx.id, 'match_by', 'doc_batch', 'ref', v_tx.ref, 'matched', '[]'::jsonb,
      'candidates', app.inbox_cands(i.org_id, jsonb_build_array(jsonb_build_object('tx', v_tx.id)), 'doc_batch'), 'new', false);
  END IF;
  IF i.state IN ('ready','attachment','failed') THEN
    RETURN app.inbox_suggest(i.org_id, app.inbox_numbers(i), app.inbox_importer(i), i.kind);
  END IF;
  RETURN NULL;
END $$;

-- an item as JSON (the contract in the header); p_live: + the live suggestion and the display word
CREATE OR REPLACE FUNCTION app.inbox_item_json(i public.inbox_items, p_live boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sug jsonb := NULL; v_disp text; v_known jsonb := NULL; d record; v_txvis boolean := true; v_newtx boolean := false;
  v_basis jsonb := i.confirm_basis;
BEGIN
  IF i.known_document_id IS NOT NULL THEN
    SELECT x.id, x.transaction_id, t.ref, t.branch_id INTO d FROM public.documents x LEFT JOIN public.transactions t ON t.id = x.transaction_id
     WHERE x.id = i.known_document_id;
    v_known := CASE WHEN d.transaction_id IS NOT NULL AND app.has_branch_role(i.org_id, d.branch_id, app.msg_read_roles())
                    THEN jsonb_build_object('document_id', d.id, 'transaction_id', d.transaction_id, 'ref', d.ref, 'visible', true)
                    ELSE jsonb_build_object('document_id', NULL, 'transaction_id', NULL, 'ref', NULL, 'visible', false) END;
  END IF;
  IF p_live THEN v_sug := app.inbox_item_suggestion(i); END IF;
  v_disp := CASE
    WHEN i.hidden_at IS NOT NULL THEN 'hidden'
    WHEN i.state = 'confirmed' THEN 'confirmed'
    WHEN i.state = 'duplicate' THEN 'duplicate'
    WHEN i.state = 'known' THEN 'known'
    -- an upload that never finished (no object an hour later): not «being read»; staff hide it or add the file again
    WHEN i.state = 'registered' AND i.stored_at IS NULL AND i.created_at < now() - interval '1 hour' THEN 'not_stored'
    WHEN i.state IN ('registered','stored','queued','reading') THEN 'reading'
    WHEN i.state = 'failed' THEN 'failed'
    WHEN i.state = 'awaiting_tx' AND NOT coalesce((v_sug ->> 'released')::boolean, false)
      THEN CASE WHEN v_sug ->> 'transaction_id' IS NOT NULL THEN 'ready' ELSE 'awaiting_tx' END
    WHEN v_sug IS NULL THEN 'choose'
    WHEN v_sug ->> 'transaction_id' IS NOT NULL AND v_sug ->> 'match_by' IN ('container','bl','declaration') THEN 'ready'
    WHEN v_sug ->> 'transaction_id' IS NOT NULL THEN 'check'
    WHEN coalesce((v_sug ->> 'new')::boolean, false) THEN 'new_tx'
    WHEN jsonb_array_length(coalesce(v_sug -> 'candidates', '[]'::jsonb)) > 0 THEN 'choose'
    ELSE 'choose' END;
  -- «معاملة جديدة» is offered from the server's rule (the setting inbox_new_tx_kinds + a reading of that kind not linked
  -- elsewhere: the checks of inbox_new_transaction), never from a client list
  v_newtx := p_live AND i.hidden_at IS NULL AND v_disp IN ('ready','check','choose','new_tx')
    AND (i.state = 'ready' OR (i.state = 'awaiting_tx' AND coalesce((v_sug ->> 'released')::boolean, false)))
    AND coalesce(i.kind, '') = ANY (app.inbox_new_tx_kinds())
    AND EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = i.extraction_id AND z.org_id = i.org_id AND z.voided_at IS NULL
                   AND z.doc_type = i.kind AND z.transaction_id IS NULL);
  -- the confirmed transaction is shown only to those who can read its branch (as 'known' and the candidates)
  IF i.transaction_id IS NOT NULL THEN
    SELECT app.has_branch_role(i.org_id, t.branch_id, app.msg_read_roles()) INTO v_txvis FROM public.transactions t WHERE t.id = i.transaction_id;
    v_txvis := coalesce(v_txvis, false);
    IF NOT v_txvis AND v_basis IS NOT NULL THEN
      v_basis := v_basis || jsonb_build_object('chosen_tx', NULL, 'suggested_tx', NULL,
        'results', coalesce((SELECT jsonb_agg(r - 'doc_batch_id' - 'appointment_draft_id') FROM jsonb_array_elements(
                     CASE WHEN jsonb_typeof(v_basis -> 'results') = 'array' THEN v_basis -> 'results' ELSE '[]'::jsonb END) r), '[]'::jsonb));
    END IF;
  END IF;
  RETURN jsonb_build_object('id', i.id, 'org_id', i.org_id, 'branch_id', i.branch_id, 'source', i.source, 'via', i.via,
    'folder', i.folder, 'name', i.name, 'mime', i.mime, 'size_bytes', i.size_bytes, 'sha256', i.sha256, 'storage_path', i.storage_path,
    'stored', i.stored_at IS NOT NULL, 'state', i.state, 'display', v_disp, 'dup_of', i.dup_of, 'known', v_known,
    'kind', i.kind, 'kind_source', i.kind_source, 'page_types', i.page_types, 'declaration_stage', i.declaration_stage,
    'extraction_id', i.extraction_id, 'numbers', app.inbox_numbers(i), 'importer_no', app.inbox_importer(i), 'meta', i.meta,
    'attempts', i.attempts, 'last_error', i.last_error, 'doc_batch_id', i.doc_batch_id,
    'transaction_id', CASE WHEN v_txvis THEN i.transaction_id END, 'tx_visible', v_txvis,
    'tx_ref', CASE WHEN v_txvis THEN (SELECT t.ref FROM public.transactions t WHERE t.id = i.transaction_id) END,
    'document_id', CASE WHEN v_txvis THEN i.document_id END, 'can_new_tx', v_newtx,
    'confirmed_by', i.confirmed_by, 'confirmed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = i.confirmed_by),
    'confirmed_at', i.confirmed_at, 'confirm_basis', v_basis, 'hidden', i.hidden_at IS NOT NULL, 'hidden_reason', i.hidden_reason,
    'created_by', i.created_by, 'created_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = i.created_by),
    'created_at', i.created_at, 'updated_at', i.updated_at, 'version', app.inbox_version(i), 'suggestion', v_sug);
END $$;

-- the version of an item (its updated_at in microseconds; inbox_confirm / inbox_new_transaction check it)
CREATE OR REPLACE FUNCTION app.inbox_version(i public.inbox_items) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (floor(extract(epoch FROM i.updated_at) * 1000000))::bigint::text
$$;

-- the storage left before a registration: app.archive_storage_room with the inbox files registered and not yet stored
CREATE OR REPLACE FUNCTION app.inbox_storage_room(p_org uuid, p_add bigint) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_pending bigint;
BEGIN
  SELECT coalesce(sum(i.size_bytes), 0) INTO v_pending FROM public.inbox_items i
   WHERE i.org_id = p_org AND i.stored_at IS NULL AND i.hidden_at IS NULL AND i.dup_of IS NULL AND i.known_document_id IS NULL
     AND i.created_at > now() - interval '24 hours';
  PERFORM app.archive_storage_room(p_org, v_pending + coalesce(p_add, 0));
END $$;

-- the documents row of a confirmed item on a transaction (id = the item id, at the inbox path; no bytes copied; internal;
-- confirmed by the caller; uploaded_by = the person who uploaded a manual file). The same bytes already a live document of
-- that transaction → that row → {document_id, existing}
CREATE OR REPLACE FUNCTION app.inbox_document(i public.inbox_items, p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_doc uuid;
BEGIN
  SELECT d.id INTO v_doc FROM public.documents d
   WHERE d.org_id = i.org_id AND d.transaction_id = p_tx AND d.sha256 = i.sha256 AND d.voided_at IS NULL LIMIT 1;
  IF v_doc IS NOT NULL THEN RETURN jsonb_build_object('document_id', v_doc, 'existing', true); END IF;
  PERFORM set_config('marsa.tx_inbox', 'on', true);
  INSERT INTO public.documents (id, org_id, transaction_id, kind, classification, classification_status, classified_by, classified_at,
                                storage_bucket, storage_path, sha256, original_name, mime_type, size_bytes, source, source_ref,
                                visibility, uploaded_by)
  VALUES (i.id, i.org_id, p_tx, coalesce(i.kind, 'other'), coalesce(i.kind, 'other'), 'confirmed', auth.uid(), now(),
          'documents', i.storage_path, i.sha256, i.name, left(i.mime, 120), i.size_bytes, app.inbox_doc_source(i.source), 'inb:' || i.id::text,
          'internal', CASE WHEN i.source = 'manual' THEN i.created_by ELSE auth.uid() END);
  PERFORM set_config('marsa.tx_inbox', '', true);
  RETURN jsonb_build_object('document_id', i.id, 'existing', false);
END $$;

-- the reading of a confirmed item is linked to its document (only an unlinked reading, or one already on that transaction)
CREATE OR REPLACE FUNCTION app.inbox_link_reading(p_item uuid, p_tx uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.document_extractions e SET transaction_id = p_tx, document_id = i.document_id
    FROM public.inbox_items i
   WHERE i.id = p_item AND i.document_id IS NOT NULL AND e.id = i.extraction_id AND e.document_id IS NULL
     AND e.voided_at IS NULL AND (e.transaction_id IS NULL OR e.transaction_id = p_tx);
END $$;

-- the reading-queue progress of the items the caller can read
CREATE OR REPLACE FUNCTION app.inbox_progress(p_org uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('queued', count(*) FILTER (WHERE i.state = 'queued'), 'reading', count(*) FILTER (WHERE i.state = 'reading'),
    'ready', count(*) FILTER (WHERE i.state IN ('ready','attachment')), 'failed', count(*) FILTER (WHERE i.state = 'failed'),
    'daily_remaining', app.ai_daily_remaining(p_org))
    FROM public.inbox_items i
   WHERE i.org_id = p_org AND i.hidden_at IS NULL AND app.has_branch_role(i.org_id, i.branch_id, app.msg_read_roles())
$$;

-- ---------------------------------------------------------------------
-- 6. RPCs
-- ---------------------------------------------------------------------
-- inbox_register_files(p_org, {branch_id?, via, files: [1..200 {client_key, folder?, name, mime?, size, sha256, kind_hint?}]})
-- — a triage role of the branch. Before any upload, per file (one lock per bytes: two callers never race to a raw unique
-- error): (a) the same bytes in the inbox whose upload never finished (no object yet) → that row again (the upload
-- resumes), handed over to the caller when another person registered it or its upload window (24 h, the storage insert
-- policy) has passed: a duplicate never points at a file that was never stored (files are never lost); (b) the same bytes
-- already in the inbox (stored, not confirmed) → a 'duplicate' pointer row (who sent it again and how); (c) the same bytes
-- already a live document of a live transaction → a 'known' pointer row (the transaction shown only when the caller can
-- read it); (b) and (c) are never uploaded nor read; (d) else a new 'registered' row, with an earlier reading of the same
-- bytes reused (no AI). kind_hint (from the file name) only for a kind that is not read.
-- → [{client_key, item_id, storage_path, state, stored, dup_of, again, known{document_id, transaction_id, ref, visible}|null,
--    reused{kind, extraction_id}|null}]
CREATE OR REPLACE FUNCTION public.inbox_register_files(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_branch uuid; v_via text; x jsonb; v_out jsonb := '[]'::jsonb; v_sha text;
  v_name text; v_folder text; v_size numeric; v_hint text; v_mime text; v_ck text; i public.inbox_items; o public.inbox_items;
  v_id uuid; v_prev jsonb; v_again boolean; v_doc uuid; v_state text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['branch_id','via','files']);
  v_branch := app.inbox_branch(p_org, app.puuid(p, 'branch_id'));
  v_via := app.ptext(p, 'via', 20);
  IF v_via IS NOT NULL AND NOT app.archive_code_ok('inbox_via', v_via) THEN PERFORM app.fail('MRS_INVALID', 'via'); END IF;
  IF jsonb_typeof(p -> 'files') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'files') NOT BETWEEN 1 AND 200 THEN
    PERFORM app.fail('MRS_INVALID', 'files');
  END IF;
  -- the per-bytes locks, taken up front in one order (two batches sharing files never deadlock)
  PERFORM pg_advisory_xact_lock(hashtextextended('inbox:' || p_org::text || ':' || z.s, 0))
     FROM (SELECT DISTINCT lower(y ->> 'sha256') s FROM jsonb_array_elements(p -> 'files') y
            WHERE jsonb_typeof(y) = 'object' AND y ? 'sha256' ORDER BY 1) z;
  FOR x IN SELECT y FROM jsonb_array_elements(p -> 'files') y LOOP
    IF jsonb_typeof(x) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'files'); END IF;
    PERFORM app.only_keys(x, ARRAY['client_key','folder','name','mime','size','sha256','kind_hint']);
    v_ck := app.ptext(x, 'client_key', 100);
    v_folder := app.ptext(x, 'folder', 255);
    v_name := app.ptext(x, 'name', 255, true);
    v_mime := app.ptext(x, 'mime', 100);
    v_size := app.pnum(x, 'size', 26214400);
    IF v_size IS NULL OR v_size < 1 OR v_size <> trunc(v_size) THEN PERFORM app.fail('MRS_INVALID', 'size'); END IF;
    v_sha := lower(coalesce(app.ptext(x, 'sha256', 64), ''));
    IF v_sha !~ '^[0-9a-f]{64}$' THEN PERFORM app.fail('MRS_INVALID', 'sha256'); END IF;
    v_hint := app.ptext(x, 'kind_hint', 40);
    IF v_hint IS NOT NULL AND (NOT (v_hint = ANY (app.document_kinds())) OR v_hint = ANY (app.archive_read_kinds())) THEN
      PERFORM app.fail('MRS_INVALID', 'kind_hint');
    END IF;
    v_again := false; v_prev := NULL; v_doc := NULL; o := NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('inbox:' || p_org::text || ':' || v_sha, 0));
    SELECT * INTO o FROM public.inbox_items y
     WHERE y.org_id = p_org AND y.sha256 = v_sha AND y.dup_of IS NULL AND y.known_document_id IS NULL AND y.hidden_at IS NULL
       AND y.state <> 'confirmed' FOR UPDATE;
    IF o.id IS NOT NULL AND o.stored_at IS NULL THEN
      IF o.created_by IS DISTINCT FROM auth.uid() OR o.created_at <= now() - interval '23 hours' THEN
        -- handed over (audited: created_by is a business change): the caller now holds the upload, a fresh window
        UPDATE public.inbox_items x SET created_by = auth.uid(), created_at = now(), branch_id = v_branch, via = coalesce(v_via, x.via),
               folder = coalesce(v_folder, x.folder)
         WHERE x.id = o.id RETURNING * INTO o;
        PERFORM app.inbox_storage_room(p_org, 0);
      END IF;
      i := o; v_again := true;
    ELSE
      v_id := gen_random_uuid();
      -- (c) already a live document of a live transaction (an unconfirmed inbox original stays the original: its duplicate
      -- points to it; a portal request's document or one of a cancelled transaction is no transaction's file yet)
      IF o.id IS NULL THEN
        SELECT d.id INTO v_doc FROM public.documents d JOIN public.transactions t ON t.id = d.transaction_id
         WHERE d.org_id = p_org AND d.sha256 = v_sha AND d.voided_at IS NULL AND t.cancelled_at IS NULL
         ORDER BY d.uploaded_at LIMIT 1;
      END IF;
      IF v_doc IS NOT NULL THEN v_state := 'known';
      ELSIF o.id IS NOT NULL THEN v_state := 'duplicate';
      ELSE
        v_state := 'registered';
        v_prev := app.inbox_prev_reading(p_org, v_sha);
        PERFORM app.inbox_storage_room(p_org, v_size::bigint);
      END IF;
      INSERT INTO public.inbox_items (id, org_id, branch_id, source, via, folder, name, mime, size_bytes, sha256, storage_path, state,
                                      dup_of, known_document_id, kind, kind_source, page_types, declaration_stage, extraction_id, meta, created_by)
      VALUES (v_id, p_org, v_branch, 'manual', v_via, v_folder, v_name, v_mime, v_size::bigint, v_sha,
              p_org::text || '/inbox/' || v_id::text || '/' || app.archive_safe_name(v_name), v_state,
              CASE WHEN v_state = 'duplicate' THEN o.id END, v_doc,
              CASE WHEN v_state = 'duplicate' THEN o.kind WHEN v_prev IS NOT NULL THEN v_prev ->> 'kind' WHEN v_state = 'registered' THEN v_hint END,
              CASE WHEN v_state = 'duplicate' THEN o.kind_source WHEN v_prev IS NOT NULL THEN 'reused'
                   WHEN v_state = 'registered' AND v_hint IS NOT NULL THEN 'name' END,
              CASE WHEN v_prev IS NOT NULL AND jsonb_typeof(v_prev -> 'page_types') = 'array' THEN v_prev -> 'page_types' END,
              CASE WHEN v_prev IS NOT NULL THEN v_prev ->> 'declaration_stage' END,
              CASE WHEN v_prev IS NOT NULL THEN (v_prev ->> 'extraction_id')::uuid END,
              CASE WHEN v_prev IS NOT NULL AND jsonb_typeof(v_prev -> 'meta') = 'object' THEN v_prev -> 'meta' ELSE '{}'::jsonb END,
              auth.uid())
      RETURNING * INTO i;
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('client_key', v_ck, 'item_id', i.id, 'storage_path', i.storage_path,
      'state', i.state, 'stored', i.stored_at IS NOT NULL, 'dup_of', i.dup_of, 'again', v_again,
      'known', app.inbox_item_json(i, false) -> 'known',
      'reused', CASE WHEN i.kind_source = 'reused' AND i.state = 'registered' THEN jsonb_build_object('kind', i.kind, 'extraction_id', i.extraction_id) END));
  END LOOP;
  RETURN v_out;
END $$;

-- inbox_mark_stored(p_item) — a triage role, after the upload: the object must exist in the bucket with the declared size
-- (else MRS_INBOX_NOT_STORED / MRS_INVALID size_bytes). The file then waits to be read (queued), or is an attachment (a
-- kind from the file name, a medium that is not read, too large), or keeps its earlier reading (ready). Idempotent. → item
CREATE OR REPLACE FUNCTION public.inbox_mark_stored(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items; v_size bigint; v_exists boolean; v_state text; v_warn text; v_read boolean;
BEGIN
  i := app.inbox_item_lock(p_item, true);
  IF i.dup_of IS NOT NULL OR i.known_document_id IS NOT NULL OR i.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_INBOX_STATE', i.state); END IF;
  IF i.stored_at IS NOT NULL THEN RETURN app.inbox_item_json(i, true); END IF;
  BEGIN
    SELECT true INTO v_exists FROM storage.objects o WHERE o.bucket_id = 'documents' AND o.name = i.storage_path;
  EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
    v_exists := NULL;
  END;
  IF NOT coalesce(v_exists, false) THEN PERFORM app.fail('MRS_INBOX_NOT_STORED'); END IF;
  v_size := app.g7_object_size('documents', i.storage_path);
  IF v_size IS NOT NULL AND v_size <> i.size_bytes THEN PERFORM app.fail('MRS_INVALID', 'size_bytes'); END IF;
  -- the reader's own limits (supa.js aiExtract / the edge function): a PDF ≤ 10 MB, a JPEG / PNG / WebP / GIF ≤ 5 MB
  v_warn := CASE WHEN coalesce(i.mime, '') !~* '^(application/pdf|image/(jpeg|jpg|png|webp|gif))$' THEN 'not_readable'
                 WHEN lower(i.mime) = 'application/pdf' AND i.size_bytes > 10485760 THEN 'too_large'
                 WHEN lower(i.mime) <> 'application/pdf' AND i.size_bytes > 5242880 THEN 'too_large' END;
  v_read := i.kind = ANY (app.archive_read_kinds()) AND coalesce(i.declaration_stage, 'prepared') <> 'final';
  v_state := CASE WHEN i.kind_source = 'reused' AND v_read AND i.extraction_id IS NOT NULL THEN 'ready'
                  WHEN i.kind_source = 'reused' THEN 'attachment'
                  WHEN i.kind IS NOT NULL AND NOT (i.kind = ANY (app.archive_read_kinds())) THEN 'attachment'
                  WHEN v_warn IS NOT NULL THEN 'attachment' ELSE 'queued' END;
  UPDATE public.inbox_items x SET stored_at = now(), state = v_state,
         kind = CASE WHEN v_state = 'attachment' AND x.kind IS NULL THEN 'other' ELSE x.kind END,
         kind_source = CASE WHEN v_state = 'attachment' AND x.kind IS NULL THEN 'name' ELSE x.kind_source END,
         meta = CASE WHEN v_warn IS NOT NULL AND v_state = 'attachment' AND x.kind_source IS DISTINCT FROM 'name' AND x.kind_source IS DISTINCT FROM 'reused'
                     THEN x.meta || jsonb_build_object('warnings', coalesce(x.meta -> 'warnings', '[]'::jsonb) || to_jsonb(v_warn)) ELSE x.meta END
   WHERE x.id = i.id RETURNING * INTO i;
  IF i.state IN ('ready','attachment') THEN
    UPDATE public.inbox_items x SET meta = x.meta || jsonb_build_object('numbers', app.inbox_numbers(i)) WHERE x.id = i.id RETURNING * INTO i;
  END IF;
  RETURN app.inbox_item_json(i, true);
END $$;

-- inbox_claim(p_org, {n? 1..3}) — a triage role takes ≤ n queued, stored items of the branches it can triage to read (a
-- lease of 10 minutes; expired leases go back to the queue first; never more than the readings left today; none when the
-- monthly budget is spent) → {files:[{file_id, item_id, storage_path, name, mime, sha256, size_bytes, kind (a read kind
-- already known: staff / an earlier step 1 — the reader skips step 1), kind_source}], daily_remaining, reason?
-- quota|budget} (the shape of archive_claim: the shared reading queue works unchanged)
CREATE OR REPLACE FUNCTION public.inbox_claim(p_org uuid, p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_n numeric; v_left int; v_out jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['n']);
  v_n := coalesce(app.pnum(p, 'n', 3), 1);
  IF v_n < 1 OR v_n <> trunc(v_n) THEN PERFORM app.fail('MRS_INVALID', 'n'); END IF;
  UPDATE public.inbox_items x SET state = 'queued', lease_by = NULL, lease_until = NULL
   WHERE x.org_id = p_org AND x.state = 'reading' AND x.lease_until < now();
  v_left := app.ai_daily_remaining(p_org);
  IF app.ai_budget_left(p_org) <= 0 THEN
    RETURN jsonb_build_object('files', '[]'::jsonb, 'daily_remaining', v_left, 'reason', 'budget');
  END IF;
  IF v_left <= 0 THEN RETURN jsonb_build_object('files', '[]'::jsonb, 'daily_remaining', 0, 'reason', 'quota'); END IF;
  v_n := least(v_n, v_left);
  WITH c AS (
    SELECT x.id FROM public.inbox_items x
     WHERE x.org_id = p_org AND x.state = 'queued' AND x.stored_at IS NOT NULL AND x.hidden_at IS NULL AND x.dup_of IS NULL
       AND x.known_document_id IS NULL AND app.has_branch_role(x.org_id, x.branch_id, app.msg_triage_roles())
     ORDER BY x.created_at, x.id LIMIT v_n::int FOR UPDATE SKIP LOCKED),
  u AS (
    UPDATE public.inbox_items x SET state = 'reading', lease_by = auth.uid(), lease_until = now() + interval '10 minutes'
      FROM c WHERE x.id = c.id RETURNING x.*)
  SELECT coalesce(jsonb_agg(jsonb_build_object('file_id', u.id, 'item_id', u.id, 'storage_path', u.storage_path, 'name', u.name,
                                               'mime', u.mime, 'sha256', u.sha256, 'size_bytes', u.size_bytes,
                                               'kind', CASE WHEN u.kind = ANY (app.archive_read_kinds()) AND u.kind_source IN ('staff','ai') THEN u.kind END,
                                               'kind_source', u.kind_source) ORDER BY u.created_at, u.id), '[]'::jsonb)
    INTO v_out FROM u;
  RETURN jsonb_build_object('files', v_out, 'daily_remaining', v_left);
END $$;

-- inbox_file_result(p_item, {outcome read|failed, extraction_id?, kind?, page_types?, declaration_stage?, meta?, usage_id?,
-- reused?, error_code?}) — the holder of the item's lease (the archive_file_result payload). read: a read kind (not a final
-- declaration) needs its saved reading (same org, live, same bytes, doc_type = kind) → ready; other kinds → attachment. A
-- kind staff chose is never replaced (another answer → failed kind_mismatch). failed: daily_cap / budget → back to the
-- queue (the client queue halts); any other code → failed (attempts + 1; inbox_retry). The numbers are saved in meta.
-- → {file: item, progress}
CREATE OR REPLACE FUNCTION public.inbox_file_result(p_item uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); i public.inbox_items; v_out text; v_kind text; v_stage text; e public.document_extractions;
  v_meta jsonb; v_pt jsonb; v_err text; v_read boolean;
BEGIN
  i := app.inbox_item_lock(p_item, true);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['outcome','extraction_id','kind','page_types','declaration_stage','meta','usage_id','reused','error_code']);
  IF i.state <> 'reading' OR i.lease_by IS DISTINCT FROM auth.uid() THEN PERFORM app.fail('MRS_INBOX_LEASE'); END IF;
  v_out := app.ptext(p, 'outcome', 10, true);
  IF v_out = 'failed' THEN
    v_err := lower(coalesce(app.ptext(p, 'error_code', 60), ''));
    IF v_err !~ '^[a-z0-9_]{1,60}$' THEN PERFORM app.fail('MRS_INVALID', 'error_code'); END IF;
    IF v_err IN ('daily_cap','budget') THEN
      UPDATE public.inbox_items x SET state = 'queued', lease_by = NULL, lease_until = NULL WHERE x.id = i.id RETURNING * INTO i;
    ELSE
      v_kind := app.ptext(p, 'kind', 40);
      IF v_kind IS NOT NULL AND NOT (v_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
      v_stage := app.ptext(p, 'declaration_stage', 10);
      IF v_stage IS NOT NULL AND v_stage NOT IN ('prepared','final') THEN v_stage := NULL; END IF;
      UPDATE public.inbox_items x SET state = 'failed', attempts = x.attempts + 1, last_error = v_err, lease_by = NULL, lease_until = NULL,
             kind = CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind ELSE v_kind END,
             kind_source = CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind_source ELSE 'ai' END,
             declaration_stage = CASE WHEN coalesce(CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind ELSE v_kind END, '') = 'customs_declaration'
                                      THEN coalesce(v_stage, x.declaration_stage) END
       WHERE x.id = i.id RETURNING * INTO i;
      UPDATE public.inbox_items x SET meta = x.meta || jsonb_build_object('numbers', app.inbox_name_numbers(x.name)) WHERE x.id = i.id RETURNING * INTO i;
    END IF;
  ELSIF v_out = 'read' THEN
    v_kind := app.ptext(p, 'kind', 40, true);
    IF NOT (v_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
    IF i.kind_source = 'staff' AND i.kind IS NOT NULL AND v_kind <> i.kind THEN
      UPDATE public.inbox_items x SET state = 'failed', attempts = x.attempts + 1, last_error = 'kind_mismatch', lease_by = NULL, lease_until = NULL
       WHERE x.id = i.id RETURNING * INTO i;
      RETURN jsonb_build_object('file', app.inbox_item_json(i, true), 'progress', app.inbox_progress(i.org_id));
    END IF;
    v_stage := app.ptext(p, 'declaration_stage', 10);
    IF v_stage = 'unknown' THEN v_stage := NULL; END IF;
    IF v_stage IS NOT NULL AND (v_stage NOT IN ('prepared','final') OR v_kind <> 'customs_declaration') THEN PERFORM app.fail('MRS_INVALID', 'declaration_stage'); END IF;
    v_pt := p -> 'page_types';
    IF v_pt IS NOT NULL AND jsonb_typeof(v_pt) <> 'null' AND (jsonb_typeof(v_pt) <> 'array' OR jsonb_array_length(v_pt) > 200
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_pt) y WHERE jsonb_typeof(y) <> 'object' OR octet_length(y::text) > 200)) THEN
      PERFORM app.fail('MRS_INVALID', 'page_types');
    END IF;
    v_meta := coalesce(nullif(p -> 'meta', 'null'::jsonb), '{}'::jsonb);
    IF jsonb_typeof(v_meta) <> 'object' OR octet_length(v_meta::text) > 18000 THEN PERFORM app.fail('MRS_INVALID', 'meta'); END IF;
    PERFORM app.only_keys(v_meta, ARRAY['importer_no','port_hint','corrections','warnings']);
    IF v_meta ? 'corrections' AND (jsonb_typeof(v_meta -> 'corrections') <> 'array' OR jsonb_array_length(v_meta -> 'corrections') > 50) THEN
      PERFORM app.fail('MRS_INVALID', 'meta.corrections');
    END IF;
    IF v_meta ? 'warnings' AND (jsonb_typeof(v_meta -> 'warnings') <> 'array' OR jsonb_array_length(v_meta -> 'warnings') > 50) THEN
      PERFORM app.fail('MRS_INVALID', 'meta.warnings');
    END IF;
    v_read := v_kind = ANY (app.archive_read_kinds()) AND coalesce(v_stage, 'prepared') <> 'final';
    IF v_read THEN
      IF app.puuid(p, 'extraction_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'extraction_id'); END IF;
      SELECT * INTO e FROM public.document_extractions x WHERE x.id = app.puuid(p, 'extraction_id');
      IF e.id IS NULL OR e.org_id <> i.org_id OR e.voided_at IS NOT NULL OR e.source_sha256 IS DISTINCT FROM i.sha256 OR e.doc_type <> v_kind THEN
        PERFORM app.fail('MRS_INVALID', 'extraction_id');
      END IF;
    END IF;
    UPDATE public.inbox_items x SET state = CASE WHEN v_read THEN 'ready' ELSE 'attachment' END, kind = v_kind,
           kind_source = CASE WHEN x.kind_source = 'staff' THEN 'staff' WHEN coalesce(app.pbool(p, 'reused'), false) THEN 'reused' ELSE 'ai' END,
           page_types = CASE WHEN jsonb_typeof(v_pt) = 'array' THEN v_pt ELSE x.page_types END,
           declaration_stage = CASE WHEN v_kind = 'customs_declaration' THEN coalesce(v_stage, CASE WHEN x.kind = v_kind THEN x.declaration_stage END) END,
           extraction_id = CASE WHEN v_read THEN e.id END, usage_id = app.puuid(p, 'usage_id'), meta = v_meta,
           last_error = NULL, lease_by = NULL, lease_until = NULL
     WHERE x.id = i.id RETURNING * INTO i;
    UPDATE public.inbox_items x SET meta = x.meta || jsonb_build_object('numbers', app.inbox_numbers(i)) WHERE x.id = i.id RETURNING * INTO i;
  ELSE
    PERFORM app.fail('MRS_INVALID', 'outcome');
  END IF;
  RETURN jsonb_build_object('file', app.inbox_item_json(i, true), 'progress', app.inbox_progress(i.org_id));
END $$;

-- inbox_list(p_org, {day? YYYY-MM-DD (Asia/Riyadh), pending?, state?, source?, mine?, limit? ≤ 200, before?}) — staff who read
-- messages; the items of the branches they can read, newest first. Default view: the items received today plus every item
-- still waiting for a decision from earlier days (nothing ages out). → {items:[item (live)], counts:{pending, ready, check,
-- choose, new_tx, failed, reading, awaiting_tx, duplicate, known, confirmed}, day, day_hijri}
CREATE OR REPLACE FUNCTION public.inbox_list(p_org uuid, p_filter jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filter, '{}'::jsonb); v_day date; v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date; v_from timestamptz;
  v_to timestamptz; v_t0 timestamptz; v_pending boolean; v_state text; v_source text; v_mine boolean; v_limit numeric; v_before timestamptz;
  v_items jsonb; v_counts jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_read_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filter'); END IF;
  PERFORM app.only_keys(f, ARRAY['day','pending','state','source','mine','limit','before']);
  v_day := app.pdate(f, 'day');
  v_pending := coalesce(app.pbool(f, 'pending'), false);
  v_state := app.ptext(f, 'state', 20);
  IF v_state IS NOT NULL AND NOT app.archive_code_ok('inbox_item_state', v_state) THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
  v_source := app.ptext(f, 'source', 20);
  IF v_source IS NOT NULL AND NOT app.archive_code_ok('inbox_source', v_source) THEN PERFORM app.fail('MRS_INVALID', 'source'); END IF;
  v_mine := coalesce(app.pbool(f, 'mine'), false);
  v_limit := coalesce(app.pnum(f, 'limit', 200), 100);
  IF v_limit < 1 OR v_limit <> trunc(v_limit) THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  BEGIN
    v_before := nullif(app.ptext(f, 'before', 40), '')::timestamptz;
  EXCEPTION WHEN others THEN
    PERFORM app.fail('MRS_INVALID', 'before');
  END;
  v_from := (coalesce(v_day, v_today)::timestamp AT TIME ZONE 'Asia/Riyadh');
  v_to := v_from + interval '1 day';
  v_t0 := (v_today::timestamp AT TIME ZONE 'Asia/Riyadh');
  SELECT coalesce(jsonb_agg(app.inbox_item_json(z, true) ORDER BY z.created_at DESC, z.id DESC), '[]'::jsonb) INTO v_items FROM (
    SELECT i.* FROM public.inbox_items i
     WHERE i.org_id = p_org AND app.has_branch_role(i.org_id, i.branch_id, app.msg_read_roles())
       AND (CASE WHEN v_state IS NOT NULL THEN i.state = v_state AND (v_day IS NULL OR (i.created_at >= v_from AND i.created_at < v_to))
                 WHEN v_pending THEN i.state = ANY (app.inbox_pending_states())
                 WHEN v_day IS NOT NULL THEN i.created_at >= v_from AND i.created_at < v_to
                 ELSE i.created_at >= v_t0 OR i.state = ANY (app.inbox_pending_states()) END)
       AND (v_source IS NULL OR i.source = v_source)
       AND (NOT v_mine OR i.created_by = auth.uid())
       AND (v_before IS NULL OR i.created_at < v_before)
     ORDER BY i.created_at DESC, i.id DESC LIMIT v_limit::int) z;
  -- the counts of the default view (today + everything still pending)
  SELECT jsonb_build_object(
      'pending', count(*) FILTER (WHERE y.state = ANY (app.inbox_pending_states())),
      'ready', count(*) FILTER (WHERE y.d = 'ready'), 'check', count(*) FILTER (WHERE y.d = 'check'),
      'choose', count(*) FILTER (WHERE y.d = 'choose'), 'new_tx', count(*) FILTER (WHERE y.d = 'new_tx'),
      'failed', count(*) FILTER (WHERE y.d = 'failed'), 'reading', count(*) FILTER (WHERE y.d = 'reading'),
      'awaiting_tx', count(*) FILTER (WHERE y.d = 'awaiting_tx'), 'duplicate', count(*) FILTER (WHERE y.d = 'duplicate'),
      'known', count(*) FILTER (WHERE y.d = 'known'), 'confirmed', count(*) FILTER (WHERE y.d = 'confirmed'),
      'not_stored', count(*) FILTER (WHERE y.d = 'not_stored'))
    INTO v_counts
    FROM (SELECT i.state, CASE WHEN i.state = ANY (app.inbox_pending_states()) THEN app.inbox_item_json(i, true) ->> 'display'
                               ELSE app.inbox_item_json(i, false) ->> 'display' END d
            FROM public.inbox_items i
           WHERE i.org_id = p_org AND app.has_branch_role(i.org_id, i.branch_id, app.msg_read_roles())
             AND (i.created_at >= v_t0 OR i.state = ANY (app.inbox_pending_states()))) y;
  RETURN jsonb_build_object('items', v_items, 'counts', v_counts, 'day', coalesce(v_day, v_today));
END $$;

-- inbox_get(p_item) — staff who read the item: the item (live) + the reading's key values for display (data, never
-- commands) → item + {reading:{bl_number, container_numbers, declaration_number, invoice_no, importer_name, importer_no,
-- appointment_at, corrections, warnings}|null}
CREATE OR REPLACE FUNCTION public.inbox_get(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items; e public.document_extractions; ef jsonb; ad jsonb;
BEGIN
  i := app.inbox_item_lock(p_item, false);
  e := app.inbox_ext(i);
  IF e.id IS NULL THEN
    RETURN app.inbox_item_json(i, true) || jsonb_build_object('reading', CASE WHEN i.meta ? 'corrections' OR i.meta ? 'warnings'
      THEN jsonb_build_object('corrections', i.meta -> 'corrections', 'warnings', i.meta -> 'warnings') END);
  END IF;
  ef := coalesce(e.extracted_fields, '{}'::jsonb);
  ad := coalesce(e.ai_detail, '{}'::jsonb);
  RETURN app.inbox_item_json(i, true) || jsonb_build_object('reading', jsonb_build_object(
    'bl_number', ef ->> 'bl_number', 'container_numbers', ef ->> 'container_numbers', 'declaration_number', ef ->> 'declaration_number',
    'invoice_no', ef ->> 'invoice_number',
    'importer_name', coalesce(ef ->> 'importer_name_ar', ef ->> 'consignee', ef ->> 'buyer_name'),
    'importer_no', app.inbox_importer(i),
    'appointment_at', coalesce(ef ->> 'appointment_at', ad #>> '{appointment,appointment_at}'),
    'corrections', i.meta -> 'corrections', 'warnings', i.meta -> 'warnings'));
END $$;

-- inbox_counts(p_org) — staff who read messages: the items still waiting for a decision (the menu badge) → {pending}
CREATE OR REPLACE FUNCTION public.inbox_counts(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_read_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  RETURN jsonb_build_object('pending', (SELECT count(*) FROM public.inbox_items i
                                         WHERE i.org_id = p_org AND i.state = ANY (app.inbox_pending_states())
                                           AND app.has_branch_role(i.org_id, i.branch_id, app.msg_read_roles())));
END $$;

-- inbox_set_kind(p_item, p_kind) — a triage role, before the confirmation (not while waiting for a new transaction): the
-- staff kind (kept by the reader). A read kind without a reading of that kind goes back to the queue (read as that kind);
-- a kind that is not read → attachment. → item
CREATE OR REPLACE FUNCTION public.inbox_set_kind(p_item uuid, p_kind text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items; v_has boolean; v_warn text;
BEGIN
  i := app.inbox_item_lock(p_item, true);
  IF NOT (i.state IN ('registered','stored','queued','reading','ready','attachment','failed')) OR i.hidden_at IS NOT NULL THEN
    PERFORM app.fail('MRS_INBOX_STATE', i.state);
  END IF;
  -- never while a reading is in flight (its lease is live): re-queueing it would read the same bytes twice
  IF i.state = 'reading' AND i.lease_until > now() THEN PERFORM app.fail('MRS_INBOX_STATE', 'reading'); END IF;
  IF p_kind IS NULL OR NOT (p_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  v_has := EXISTS (SELECT 1 FROM public.document_extractions e WHERE e.id = i.extraction_id AND e.voided_at IS NULL AND e.doc_type = p_kind);
  -- the reader's own limits (as inbox_mark_stored): a medium that is not read, or too large, stays an attachment
  v_warn := CASE WHEN coalesce(i.mime, '') !~* '^(application/pdf|image/(jpeg|jpg|png|webp|gif))$' THEN 'not_readable'
                 WHEN lower(i.mime) = 'application/pdf' AND i.size_bytes > 10485760 THEN 'too_large'
                 WHEN lower(i.mime) <> 'application/pdf' AND i.size_bytes > 5242880 THEN 'too_large' END;
  UPDATE public.inbox_items x SET kind = p_kind, kind_source = 'staff',
         state = CASE WHEN x.stored_at IS NULL THEN x.state
                      WHEN NOT (p_kind = ANY (app.archive_read_kinds())) THEN 'attachment'
                      WHEN v_has THEN 'ready' WHEN v_warn IS NOT NULL THEN 'attachment' ELSE 'queued' END,
         extraction_id = CASE WHEN v_has THEN x.extraction_id END,
         declaration_stage = CASE WHEN p_kind = 'customs_declaration' THEN x.declaration_stage END,
         last_error = CASE WHEN x.stored_at IS NOT NULL AND (p_kind = ANY (app.archive_read_kinds())) AND NOT v_has AND v_warn IS NULL THEN NULL ELSE x.last_error END,
         lease_by = NULL, lease_until = NULL
   WHERE x.id = i.id RETURNING * INTO i;
  IF i.state IN ('ready','attachment') THEN
    UPDATE public.inbox_items x SET meta = x.meta || jsonb_build_object('numbers', app.inbox_numbers(i)) WHERE x.id = i.id RETURNING * INTO i;
  END IF;
  RETURN app.inbox_item_json(i, true);
END $$;

-- inbox_confirm(p_item, {version, transaction_id, kind?, mode apply|attach, idempotencyKey?}) — «تأكيد»: THE staff
-- confirmation (a triage role of the item's branch and of the transaction's branch). Nothing reaches a transaction before
-- it. See the header for the steps. A confirmed item with the same transaction returns its result again (replayed).
-- → {item, document_id, document_existing, results[], follow_up}
CREATE OR REPLACE FUNCTION public.inbox_confirm(p_item uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb); i public.inbox_items; v_key uuid; v_replay jsonb; v_tx public.transactions; v_mode text;
  v_kind text; v_doc jsonb; e public.document_extractions; v_results jsonb := '[]'::jsonb; v_follow text := 'none'; v_sug jsonb;
  v_batch uuid; v_db jsonb; v_rv jsonb; v_ad jsonb; v_appt jsonb; v_state text; v_msg text; v_det text; v_res jsonb; v_code text;
  v_elsewhere boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','transaction_id','kind','mode','idempotencyKey']);
  i := app.inbox_item_lock(p_item, true);
  IF app.puuid(p, 'transaction_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'transaction_id'); END IF;
  v_mode := coalesce(app.ptext(p, 'mode', 10), 'apply');
  IF v_mode NOT IN ('apply','attach') THEN PERFORM app.fail('MRS_INVALID', 'mode'); END IF;
  -- already confirmed: the same transaction → the result again; another → refused
  IF i.state = 'confirmed' THEN
    IF i.transaction_id = app.puuid(p, 'transaction_id') THEN
      RETURN jsonb_build_object('item', app.inbox_item_json(i, false), 'document_id', i.document_id,
        'document_existing', coalesce((i.confirm_basis ->> 'document_existing')::boolean, false),
        'results', coalesce(i.confirm_basis -> 'results', '[]'::jsonb), 'follow_up', coalesce(i.confirm_basis ->> 'follow_up', 'none'),
        'replayed', true);
    END IF;
    PERFORM app.fail('MRS_INBOX_STATE', 'confirmed');
  END IF;
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('inbox_confirm', v_key, jsonb_build_object('item', i.id, 'p', p - 'idempotencyKey'), i.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF jsonb_typeof(p -> 'version') IS DISTINCT FROM 'string' OR btrim(p ->> 'version') = '' THEN PERFORM app.fail('MRS_REQUIRED', 'version'); END IF;
  IF p ->> 'version' <> app.inbox_version(i) THEN PERFORM app.fail('MRS_INBOX_STALE'); END IF;
  IF i.hidden_at IS NOT NULL OR NOT (i.state IN ('ready','attachment','failed','awaiting_tx')) THEN PERFORM app.fail('MRS_INBOX_STATE', i.state); END IF;
  IF i.state = 'failed' AND v_mode <> 'attach' THEN PERFORM app.fail('MRS_INBOX_STATE', 'failed'); END IF;
  IF i.stored_at IS NULL THEN PERFORM app.fail('MRS_INBOX_NOT_STORED'); END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = app.puuid(p, 'transaction_id') AND t.org_id = i.org_id FOR UPDATE;
  IF v_tx.id IS NULL OR NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.msg_read_roles()) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'transaction');
  END IF;
  IF NOT app.has_branch_role(v_tx.org_id, v_tx.branch_id, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'branch'); END IF;
  IF v_tx.cancelled_at IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'transaction_cancelled'); END IF;
  -- the suggestion shown before the click (for the record)
  v_sug := app.inbox_item_suggestion(i);
  -- a kind given here is the staff kind (the reading stays only when it is of that kind)
  v_kind := app.ptext(p, 'kind', 40);
  IF v_kind IS NOT NULL THEN
    IF NOT (v_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
    IF v_kind IS DISTINCT FROM i.kind THEN
      UPDATE public.inbox_items x SET kind = v_kind, kind_source = 'staff',
             extraction_id = CASE WHEN EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = x.extraction_id AND z.doc_type = v_kind)
                                  THEN x.extraction_id END,
             declaration_stage = CASE WHEN v_kind = 'customs_declaration' THEN x.declaration_stage END
       WHERE x.id = i.id RETURNING * INTO i;
    END IF;
  END IF;
  v_kind := coalesce(i.kind, 'other');

  -- 1. the documents row
  v_doc := app.inbox_document(i, v_tx.id);
  v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'document',
                 'status', CASE WHEN (v_doc ->> 'existing')::boolean THEN 'existing' ELSE 'created' END));
  UPDATE public.inbox_items x SET document_id = (v_doc ->> 'document_id')::uuid, transaction_id = v_tx.id WHERE x.id = i.id RETURNING * INTO i;

  -- 2. the existing writers (mode apply), each on its own: a refusal never undoes the document
  e := app.inbox_ext(i);
  IF e.id IS NOT NULL AND e.doc_type IS DISTINCT FROM v_kind THEN e := NULL; END IF;
  v_elsewhere := e.id IS NOT NULL AND e.transaction_id IS NOT NULL AND e.transaction_id <> v_tx.id;
  IF v_kind IN ('fee_invoice','operator_invoice') THEN
    v_follow := 'fee_read';
  ELSIF v_mode = 'attach' THEN
    v_follow := 'none';
  ELSIF v_elsewhere AND v_kind = ANY (app.archive_read_kinds()) THEN
    v_follow := 'reading_elsewhere';
  ELSIF v_kind IN ('bill_of_lading','commercial_invoice','packing_list') AND e.id IS NOT NULL THEN
    IF i.doc_batch_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.doc_batches b WHERE b.id = i.doc_batch_id AND b.transaction_id = v_tx.id) THEN
      -- «معاملة جديدة»: the reading is already in the draft batch the transaction was created from
      v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'doc_batch', 'status', 'already', 'doc_batch_id', i.doc_batch_id));
    ELSE
      BEGIN
        SELECT b.id INTO v_batch FROM public.doc_batches b WHERE b.transaction_id = v_tx.id AND b.org_id = v_tx.org_id AND b.status = 'draft'
         ORDER BY b.created_at DESC, b.id LIMIT 1;
        IF v_batch IS NULL THEN
          v_db := public.create_doc_batch(v_tx.org_id, jsonb_build_object('transaction_id', v_tx.id, 'note', 'inbox'));
          v_batch := (v_db ->> 'id')::uuid;
        END IF;
        v_res := public.attach_doc_batch_document(v_batch, jsonb_build_object('extraction_id', e.id, 'slot', v_kind));
        v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'doc_batch',
                       'status', CASE WHEN coalesce((v_res ->> 'already_attached')::boolean, false) THEN 'already' ELSE 'attached' END,
                       'doc_batch_id', v_batch));
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_det = PG_EXCEPTION_DETAIL;
        v_code := CASE WHEN v_msg ~ '^MRS_[A-Z_]+$' THEN v_msg ELSE 'MRS_INVALID' END;
        v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'doc_batch', 'status', 'failed', 'code', v_code,
                                                                       'detail', left(nullif(v_det, ''), 80)));
      END;
    END IF;
    v_follow := CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_results) r WHERE r ->> 'writer' = 'doc_batch' AND r ->> 'status' = 'already'
                                                                                  AND i.doc_batch_id IS NOT NULL)
                     THEN 'none' ELSE 'doc_batch_review' END;
  ELSIF v_kind = 'customs_declaration' AND e.id IS NOT NULL AND coalesce(i.declaration_stage, 'prepared') <> 'final' THEN
    BEGIN
      v_rv := public.get_declaration_review(e.id, v_tx.id);
      PERFORM public.approve_declaration_extraction(e.id, v_tx.id, jsonb_build_object('version', v_rv ->> 'version'));
      v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'declaration', 'status', 'approved'));
      v_follow := 'none';
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_det = PG_EXCEPTION_DETAIL;
      v_code := CASE WHEN v_msg ~ '^MRS_[A-Z_]+$' THEN v_msg ELSE 'MRS_INVALID' END;
      v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'declaration', 'status', 'failed', 'code', v_code,
                                                                     'detail', left(nullif(v_det, ''), 80)));
      v_follow := 'decl_review';
    END;
  ELSIF v_kind = 'appointment' AND e.id IS NOT NULL THEN
    BEGIN
      v_ad := public.save_appointment_draft(v_tx.id, jsonb_build_object('cards', jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
                'source_sha256', i.sha256, 'file_name', left(i.name, 255), 'file_size', i.size_bytes, 'media_type', i.mime,
                'extraction_id', e.id, 'document_id', i.document_id,
                'reading', jsonb_build_object('appointment', coalesce(e.ai_detail -> 'appointment', '{}'::jsonb)))))));
      v_appt := public.approve_appointment_draft((v_ad ->> 'id')::uuid, '{}'::jsonb);
      v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'appointment', 'status', coalesce(v_appt ->> 'status', 'approved'),
                                                                     'counts', v_appt -> 'counts',
                                                                     'appointment_draft_id', v_ad ->> 'id',
                                                                     'code', v_appt #>> '{results,0,code}'));
      v_follow := CASE WHEN v_appt ->> 'status' = 'approved' THEN 'none' ELSE 'appt_review' END;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT, v_det = PG_EXCEPTION_DETAIL;
      v_code := CASE WHEN v_msg ~ '^MRS_[A-Z_]+$' THEN v_msg ELSE 'MRS_INVALID' END;
      v_results := v_results || jsonb_build_array(jsonb_build_object('writer', 'appointment', 'status', 'failed', 'code', v_code,
                                                                     'detail', left(nullif(v_det, ''), 80)));
      v_follow := 'appt_review';
    END;
  END IF;
  -- a read kind confirmed with no usable reading (too large / not readable, or the kind changed at the click): nothing
  -- reached the stage writers, so the follow-up says where to finish it by hand
  IF v_mode = 'apply' AND v_follow = 'none' AND e.id IS NULL AND NOT v_elsewhere
     AND v_kind IN ('bill_of_lading','commercial_invoice','packing_list','customs_declaration','appointment')
     AND NOT (v_kind = 'customs_declaration' AND coalesce(i.declaration_stage, '') = 'final') THEN
    v_follow := CASE WHEN v_kind = 'customs_declaration' THEN 'decl_review' WHEN v_kind = 'appointment' THEN 'appt_review'
                     ELSE 'doc_batch_review' END;
    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'writer', CASE WHEN v_kind = 'customs_declaration' THEN 'declaration' WHEN v_kind = 'appointment' THEN 'appointment' ELSE 'doc_batch' END,
      'status', 'skipped', 'code', 'no_reading'));
  END IF;

  -- 3. the reading → its document; the item confirmed with its basis
  PERFORM app.inbox_link_reading(i.id, v_tx.id);
  UPDATE public.inbox_items x SET state = 'confirmed', confirmed_by = auth.uid(), confirmed_at = now(), lease_by = NULL, lease_until = NULL,
         confirm_basis = jsonb_build_object(
           'match_by', CASE WHEN (v_sug ->> 'transaction_id') = v_tx.id::text THEN v_sug ->> 'match_by' ELSE 'staff' END,
           'numbers', app.inbox_numbers(i), 'suggested_tx', v_sug ->> 'transaction_id', 'suggested_by', v_sug ->> 'match_by',
           'chosen_tx', v_tx.id, 'mode', v_mode, 'kind', v_kind, 'results', v_results, 'follow_up', v_follow,
           'document_existing', (v_doc ->> 'existing')::boolean)
   WHERE x.id = i.id RETURNING * INTO i;
  v_res := jsonb_build_object('item', app.inbox_item_json(i, false), 'document_id', i.document_id,
    'document_existing', (v_doc ->> 'existing')::boolean, 'results', v_results, 'follow_up', v_follow);
  RETURN app.idem_finish('inbox_confirm', v_key, v_res);
END $$;

-- inbox_new_transaction(p_org, {items: [1..20 item ids], versions: {item id: version}}) — «معاملة جديدة»: a triage role
-- (and an ops writer: create_doc_batch's role) puts read B/L / invoice / packing list items of one branch into a new draft
-- document batch (create_doc_batch + attach_doc_batch_document); the items wait for the transaction (awaiting_tx) that the
-- existing new-transaction draft flow creates from that batch; then inbox_list suggests it (match_by doc_batch) and one
-- «تأكيد» attaches each file. Atomic. → {doc_batch_id, items:[item]}
CREATE OR REPLACE FUNCTION public.inbox_new_transaction(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_id uuid; i public.inbox_items; v_branch uuid; v_db jsonb; v_batch uuid;
  v_ids uuid[] := '{}'; v_out jsonb := '[]'::jsonb; e public.document_extractions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['items','versions']);
  IF jsonb_typeof(p -> 'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'items') NOT BETWEEN 1 AND 20 THEN
    PERFORM app.fail('MRS_INVALID', 'items');
  END IF;
  IF jsonb_typeof(p -> 'versions') IS DISTINCT FROM 'object' THEN PERFORM app.fail('MRS_REQUIRED', 'versions'); END IF;
  FOR v_id IN SELECT DISTINCT (CASE WHEN y ~ '^[0-9a-fA-F-]{36}$' THEN y END)::uuid FROM jsonb_array_elements_text(p -> 'items') y LOOP
    IF v_id IS NULL THEN PERFORM app.fail('MRS_INVALID', 'items'); END IF;
    i := app.inbox_item_lock(v_id, true);
    IF i.org_id <> p_org THEN PERFORM app.fail('MRS_NOT_FOUND', 'inbox_item'); END IF;
    IF coalesce(p -> 'versions' ->> v_id::text, '') <> app.inbox_version(i) THEN PERFORM app.fail('MRS_INBOX_STALE'); END IF;
    IF i.hidden_at IS NOT NULL OR NOT (i.state = 'ready' OR (i.state = 'awaiting_tx'
         AND NOT EXISTS (SELECT 1 FROM public.doc_batches b WHERE b.id = i.doc_batch_id
                            AND (b.status IN ('draft','approved') OR b.transaction_id IS NOT NULL)))) THEN
      PERFORM app.fail('MRS_INBOX_STATE', i.state);
    END IF;
    e := app.inbox_ext(i);
    IF NOT (coalesce(i.kind, '') = ANY (app.inbox_new_tx_kinds())) OR e.id IS NULL OR e.doc_type <> i.kind THEN
      PERFORM app.fail('MRS_INVALID', 'kind');
    END IF;
    IF e.transaction_id IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'reading_elsewhere'); END IF;
    IF v_branch IS NULL THEN v_branch := i.branch_id;
    ELSIF v_branch <> i.branch_id THEN PERFORM app.fail('MRS_INVALID', 'branch_id');
    END IF;
    v_ids := v_ids || i.id;
  END LOOP;
  v_db := public.create_doc_batch(p_org, jsonb_build_object('branch_id', v_branch, 'note', 'inbox'));
  v_batch := (v_db ->> 'id')::uuid;
  FOR i IN SELECT * FROM public.inbox_items x WHERE x.id = ANY (v_ids)
            ORDER BY array_position(ARRAY['bill_of_lading','commercial_invoice','packing_list'], x.kind), x.created_at, x.id LOOP
    PERFORM public.attach_doc_batch_document(v_batch, jsonb_build_object('extraction_id', i.extraction_id, 'slot', i.kind));
    UPDATE public.inbox_items x SET state = 'awaiting_tx', doc_batch_id = v_batch WHERE x.id = i.id RETURNING * INTO i;
    v_out := v_out || jsonb_build_array(app.inbox_item_json(i, true));
  END LOOP;
  RETURN jsonb_build_object('doc_batch_id', v_batch, 'items', v_out);
END $$;

-- inbox_hide(p_item, p_reason) — a triage role, before the confirmation (also an item waiting for a new transaction whose
-- draft is not wanted): hidden, never deleted (the object stays) → item
CREATE OR REPLACE FUNCTION public.inbox_hide(p_item uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items;
  v_why text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '');
BEGIN
  i := app.inbox_item_lock(p_item, true);
  IF v_why IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_why) > 300 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF i.hidden_at IS NOT NULL THEN RETURN app.inbox_item_json(i, false); END IF;
  IF i.state = 'confirmed' THEN PERFORM app.fail('MRS_INBOX_STATE', i.state); END IF;
  UPDATE public.inbox_items x SET hidden_at = now(), hidden_by = auth.uid(), hidden_reason = v_why, state = 'hidden',
         lease_by = NULL, lease_until = NULL
   WHERE x.id = i.id RETURNING * INTO i;
  RETURN app.inbox_item_json(i, false);
END $$;

-- inbox_retry(p_item) — a triage role: a failed item goes back to the queue → item
CREATE OR REPLACE FUNCTION public.inbox_retry(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items;
BEGIN
  i := app.inbox_item_lock(p_item, true);
  IF i.state <> 'failed' OR i.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_INBOX_STATE', i.state); END IF;
  UPDATE public.inbox_items x SET state = 'queued', last_error = NULL WHERE x.id = i.id RETURNING * INTO i;
  RETURN app.inbox_item_json(i, true);
END $$;

-- ---------------------------------------------------------------------
-- 7. privileges
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION app.inbox_new_tx_kinds(), app.inbox_pending_states(), app.tg_inbox_codes(), app.inbox_doc_source(text),
  app.tg_documents_inbox_guard(), app.inbox_item_lock(uuid, boolean), app.inbox_branch(uuid, uuid), app.inbox_prev_reading(uuid, text),
  app.extraction_numbers(public.document_extractions), app.inbox_name_numbers(text), app.inbox_ext(public.inbox_items),
  app.inbox_numbers(public.inbox_items), app.inbox_importer(public.inbox_items), app.inbox_cands(uuid, jsonb, text),
  app.inbox_suggest(uuid, jsonb, text, text), app.inbox_item_suggestion(public.inbox_items), app.inbox_item_json(public.inbox_items, boolean),
  app.inbox_version(public.inbox_items), app.inbox_storage_room(uuid, bigint), app.inbox_document(public.inbox_items, uuid),
  app.inbox_link_reading(uuid, uuid), app.inbox_progress(uuid)
FROM PUBLIC, anon, authenticated, service_role;
-- CREATE OR REPLACE keeps the re-created functions' privileges; restated
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.inbox_register_files(uuid, jsonb), public.inbox_mark_stored(uuid), public.inbox_claim(uuid, jsonb),
  public.inbox_file_result(uuid, jsonb), public.inbox_list(uuid, jsonb), public.inbox_get(uuid), public.inbox_counts(uuid),
  public.inbox_set_kind(uuid, text), public.inbox_confirm(uuid, jsonb), public.inbox_new_transaction(uuid, jsonb),
  public.inbox_hide(uuid, text), public.inbox_retry(uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbox_register_files(uuid, jsonb), public.inbox_mark_stored(uuid), public.inbox_claim(uuid, jsonb),
  public.inbox_file_result(uuid, jsonb), public.inbox_list(uuid, jsonb), public.inbox_get(uuid), public.inbox_counts(uuid),
  public.inbox_set_kind(uuid, text), public.inbox_confirm(uuid, jsonb), public.inbox_new_transaction(uuid, jsonb),
  public.inbox_hide(uuid, text), public.inbox_retry(uuid)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261221000100', 'tx_inbox_intake')
ON CONFLICT (version) DO NOTHING;
