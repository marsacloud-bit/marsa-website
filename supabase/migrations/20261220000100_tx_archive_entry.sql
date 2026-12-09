-- =====================================================================
-- 20261220000100_tx_archive_entry — the owner's new transaction flow, phase 7 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §ج «إدخال المعاملات المنتهية», ج3, ج3-ب, ج4, د and «ما يحتاجه الدكتور أحمد» 1-5): the finished transactions of the old office
-- are entered from their folders. Files are stored first, read once (the ai-extract 'archive' request: classify + read), grouped
-- per transaction, reviewed in one queue and approved one by one by a staff click; nothing is saved without that click.
--   1. settings (status_labels, never CHECK lists): archive_batch_status, archive_file_state, archive_group_status,
--      archive_read_kind (the kinds that are read), archive_pause_reason, archive_issue (the review words, for reports).
--   2. tables (RLS on, anon revoked, SELECT only through policies, written only by the RPCs below, trg_touch + trg_audit):
--      archive_batches (a drop of folders: branch, title, is_trial, open / paused / closed + pause_reason), archive_files
--      (one row per file: stored at <org>/a_<batch>/<file>/<name> before any reading, its kind, reading, numbers, lease),
--      archive_groups (one prospective transaction: issues, plan, staff choices, client, then the approved transaction).
--      tx_stage_steps.entry_doc_kinds (the document kinds that date a step; NULL = app.archive_entry_kinds(code)).
--      app.ai_settings boost_* (a temporary daily / budget boost set from the platform panel).
--   3. storage policies marsa_archive_read / marsa_archive_insert on storage.objects (bucket documents): an archive file is
--      read by the staff who can read its row and uploaded once into the path its creator registered (within 24 h).
--   4. re-created (verbatim + lines marked «AR»): documents_path_chk (+ the staged archive path of an approved archive file),
--      app.g7_tg_storage_enforced (the bytes of an archive file are counted once, on archive_files),
--      app.tg_transactions_archive_guard (+ marsa.tx_archive → is_archive on INSERT), app.auto_lifecycle_on (+ off while
--      marsa.tx_archive), app.tg_events_before (+ every event written while marsa.tx_archive is hidden from the client and
--      tagged payload.source = 'archive'), app.alert_causes / app.att_reasons (an archive-entry transaction raises nothing),
--      app.extraction_field_keys (+ invoice_type, importer_no), public.ai_reserve / public.ai_access (+ the active boost),
--      app.tg_tx_stage_steps_before (+ entry_doc_kinds ⊂ app.document_kinds()), app.convert_delete_tables (+ the three archive
--      tables: test data at a conversion).
--   5. RPCs (staff of the batch's branch read; ops writers of the branch write): archive_create_batch, archive_list_batches,
--      archive_register_files, archive_mark_stored, archive_claim, archive_file_result, archive_pause, archive_resume,
--      archive_close, archive_regroup, archive_progress, archive_list_groups, archive_get_group, archive_choose,
--      archive_set_client, archive_move_file, archive_set_kind, archive_hide_file, archive_retry_file, archive_approve_eir
--      (transport writers), archive_resolve_duplicate, archive_skip_group, archive_approve («اعتماد المعاملة كمنتهية»),
--      platform_ai_boost (platform admins).
--
--   archive_approve (one database transaction; any error rolls everything back, the files and readings stay):
--     the group is locked, its version / confirm / blocking issues checked (red issue, no client, sea without a B/L number,
--     sea container without containers, an unresolved duplicate, a file still being read; a trial batch needs a «تجريبي — »
--     client); marsa.tx_archive = 'on'; create_doc_batch → attach the B/L + invoices + packing lists → app.doc_batch_merge →
--     the staff choices on the draft → save_doc_batch_draft → create_draft_transaction (the transaction is born a draft with
--     is_archive); documents rows for every live file at its staged path (no bytes copied); approve_declaration_extraction
--     for the prepared declaration; save_appointment_draft + approve_appointment_draft for the appointment cards (a refused
--     card never undoes the approval); the approved empty-return proofs (create + verify, the staff member who approved them
--     in the group); the stage set at the document dates (back-dated 'operational_status' events, 12:00 Riyadh for a date);
--     is_draft false, approval_note 'archive', a 'note' event {op archive_approved}; marsa.tx_archive reset; then (not for a
--     trial batch) app.daftra_opening_try(tx, 'archive_finish') — an error there never undoes the approval.
--
--   JSON contracts:
--     batch (app.archive_batch_json): {id, org_id, branch_id, branch_name, title, is_trial, status, pause_reason, created_by,
--       created_at, closed_at, progress?}
--     file (app.archive_file_json): {id, batch_id, group_id, group_pinned, folder, name, mime, size_bytes, sha256, storage_path,
--       stored, state, dup_of, kind, kind_source, page_types, declaration_stage, extraction_id, meta, attempts, last_error,
--       document_id, hidden, created_at}
--     progress (app.archive_progress_json): {batch_id, status, paused, pause_reason, files:{total, by_state}, groups:{total,
--       reading, review, conflict, ready, approved, attached, skipped}, daily_remaining}
--     group row (archive_list_groups): {id, seq, status, issues[{code, level red|yellow|note, args}], bl_number, containers[],
--       declaration_no, client{id, name}|null, folder_hint[], files_n, transaction_id, tx_ref, is_trial, invoice_hint
--       at_approval|no_declaration|null, version}
--     group detail (archive_get_group): {group (row + choices + plan), files[file], values[{key, values[{value, file_id, kind,
--       corrected?, printed?}], chosen, agree}], steps[{code, label_ar, label_en, sort_order, internal_codes, date, day,
--       date_hijri, basis{file_id, kind}|null}], final_status, client{chosen, method, candidates[]}, duplicates[{transaction_id,
--       ref, by[]}], eir[{file_id, container_no, returned_at, depot, by, at}], operation, mode, cargo_unit_type, blocking[]}
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS, ON CONFLICT).
--   Down-path: DROP FUNCTION the public.archive_* RPCs, public.platform_ai_boost(uuid, jsonb) and the app.archive_* helpers;
--   DROP POLICY marsa_archive_read, marsa_archive_insert ON storage.objects; DROP TABLE public.archive_files,
--   public.archive_groups, public.archive_batches (the stored objects stay in the bucket: copy them out first); ALTER TABLE
--   public.tx_stage_steps DROP COLUMN entry_doc_kinds; ALTER TABLE app.ai_settings DROP COLUMN boost_daily, boost_budget_usd,
--   boost_until, boost_reason, boost_by, boost_at; re-create documents_path_chk (20261031000200 body; first void / move the
--   archive documents), app.g7_tg_storage_enforced (20261108000100), app.tg_transactions_archive_guard (20261216011100),
--   app.auto_lifecycle_on (20261125000100), app.tg_events_before (20261031000300), app.alert_causes (20261216009700),
--   app.att_reasons (20261216010100), app.extraction_field_keys (20261121000100), public.ai_reserve (20261114000100),
--   public.ai_access (20261208000100), app.tg_tx_stage_steps_before (20261204000100), app.convert_delete_tables
--   (20261218000100); DELETE FROM public.status_labels WHERE
--   domain LIKE 'archive\_%'; DELETE FROM public.schema_versions WHERE version = '20261220000100'.
--   The ai-extract Edge Function must be redeployed after this migration (the 'archive' request); until then the archive
--   screen stores files but cannot read them.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261219000100')
     OR to_regprocedure('app.tts_keys(uuid,uuid[],text[])') IS NULL
     OR to_regprocedure('public.create_draft_transaction(uuid,jsonb)') IS NULL
     OR to_regprocedure('app.daftra_opening_try(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'TX ARCHIVE ENTRY preflight: apply tx_transport (20261219000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. settings (labels; the codes are validated by triggers against these rows, never by CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('archive_batch_status', 'open', 1, 'مفتوحة', 'Open', false),
  ('archive_batch_status', 'paused', 2, 'موقوفة', 'Paused', false),
  ('archive_batch_status', 'closed', 3, 'مغلقة', 'Closed', false),
  ('archive_pause_reason', 'staff', 1, 'أوقفها الموظف', 'Paused by staff', false),
  ('archive_pause_reason', 'quota', 2, 'انتهت حصة القراءة اليومية', 'Daily reading quota reached', false),
  ('archive_pause_reason', 'budget', 3, 'انتهت ميزانية القراءة الشهرية', 'Monthly reading budget reached', false),
  ('archive_file_state', 'registered', 1, 'مسجل', 'Registered', false),
  ('archive_file_state', 'stored', 2, 'محفوظ', 'Stored', false),
  ('archive_file_state', 'queued', 3, 'بانتظار القراءة', 'Waiting to be read', false),
  ('archive_file_state', 'reading', 4, 'قيد القراءة', 'Being read', false),
  ('archive_file_state', 'read', 5, 'قُرئ', 'Read', false),
  ('archive_file_state', 'reused', 6, 'قراءة سابقة', 'Earlier reading', false),
  ('archive_file_state', 'attachment', 7, 'مرفق', 'Attachment', false),
  ('archive_file_state', 'failed', 8, 'تعذرت القراءة', 'Reading failed', false),
  ('archive_file_state', 'duplicate', 9, 'مكرر', 'Duplicate', false),
  ('archive_file_state', 'hidden', 10, 'مخفي', 'Hidden', false),
  ('archive_group_status', 'reading', 1, 'قيد القراءة', 'Being read', false),
  ('archive_group_status', 'ready', 2, 'جاهزة', 'Ready', false),
  ('archive_group_status', 'review', 3, 'تحتاج مراجعة', 'Needs review', false),
  ('archive_group_status', 'conflict', 4, 'متعارضة', 'Conflict', false),
  ('archive_group_status', 'approved', 5, 'اعتُمدت', 'Approved', false),
  ('archive_group_status', 'attached', 6, 'أُضيفت إلى معاملة موجودة', 'Attached to an existing transaction', false),
  ('archive_group_status', 'skipped', 7, 'تُجوهلت', 'Skipped', false),
  ('archive_read_kind', 'bill_of_lading', 1, 'بوليصة الشحن', 'Bill of lading', false),
  ('archive_read_kind', 'commercial_invoice', 2, 'الفاتورة التجارية', 'Commercial invoice', false),
  ('archive_read_kind', 'packing_list', 3, 'بيان التعبئة', 'Packing list', false),
  ('archive_read_kind', 'customs_declaration', 4, 'البيان الجمركي', 'Customs declaration', false),
  ('archive_read_kind', 'appointment', 5, 'تذكرة الموعد', 'Appointment card', false),
  ('archive_issue', 'two_bls', 1, 'بوليصتان مختلفتان في معاملة واحدة', 'Two different B/Ls in one transaction', false),
  ('archive_issue', 'duplicate_tx', 2, 'موجودة في النظام', 'Already in the system', false),
  ('archive_issue', 'value_conflict_identity', 3, 'حاويات ليست في البوليصة', 'Containers not on the B/L', false),
  ('archive_issue', 'value_differs', 4, 'قيمة مختلفة بين المستندات', 'A value differs between documents', false),
  ('archive_issue', 'missing_doc', 5, 'مستند ناقص', 'Missing document', false),
  ('archive_issue', 'only_final_declaration', 6, 'يوجد البيان النهائي فقط', 'Only the final declaration', false),
  ('archive_issue', 'client_unsure', 7, 'تأكد من العميل', 'Confirm the client', false),
  ('archive_issue', 'client_missing', 8, 'اختر العميل', 'Choose the client', false),
  ('archive_issue', 'bl_number_missing', 9, 'لا يوجد رقم بوليصة', 'No B/L number', false),
  ('archive_issue', 'no_containers', 10, 'لا توجد حاويات', 'No containers', false),
  ('archive_issue', 'folder_mixed', 11, 'ملفات من أكثر من مجلد', 'Files from more than one folder', false),
  ('archive_issue', 'folder_split', 12, 'ملفات المجلد في أكثر من معاملة', 'The folder''s files are in more than one transaction', false),
  ('archive_issue', 'read_failed', 13, 'تعذرت قراءة ملف', 'A file could not be read', false),
  ('archive_issue', 'mixed_file', 14, 'ملف فيه أكثر من نوع مستند', 'A file holds more than one document type', false),
  ('archive_issue', 'too_large', 15, 'ملف كبير لم يُقرأ', 'A large file was not read', false),
  ('archive_issue', 'no_numbers', 16, 'لا توجد أرقام للربط', 'No numbers to group by', false),
  ('archive_issue', 'missing_packing', 17, 'لا يوجد بيان تعبئة', 'No packing list', false),
  ('archive_issue', 'jeddah_fixed', 18, 'صُحّح', 'Corrected', false),
  ('archive_issue', 'name_classified', 19, 'صُنّف من اسم الملف', 'Classified from the file name', false),
  ('archive_issue', 'container_reused', 20, 'حاوية مستخدمة في معاملة أخرى', 'A container is on another transaction', false),
  ('archive_issue', 'declaration_incomplete', 21, 'البيان ناقص ولن يُسجَّل', 'The declaration is incomplete and will not be recorded', false),
  ('archive_issue', 'declaration_stage_unknown', 22, 'تأكد أنه البيان التحضيري', 'Check it is the prepared declaration', false)
ON CONFLICT (domain, code) DO NOTHING;

-- the kinds that are read (the setting): every other kind is stored as an attachment
CREATE OR REPLACE FUNCTION app.archive_read_kinds() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(array_agg(l.code ORDER BY l.sort), '{}'::text[]) FROM public.status_labels l WHERE l.domain = 'archive_read_kind'
$$;

-- a code of one of the archive domains
CREATE OR REPLACE FUNCTION app.archive_code_ok(p_domain text, p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_code IS NOT NULL AND EXISTS (SELECT 1 FROM public.status_labels l WHERE l.domain = p_domain AND l.code = p_code)
$$;

-- ---------------------------------------------------------------------
-- 2. tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.archive_batches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id     uuid NOT NULL REFERENCES public.branches(id),
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  is_trial      boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'open',
  pause_reason  text,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  closed_by     uuid,
  closed_at     timestamptz,
  CONSTRAINT archive_batches_pause_chk CHECK ((status = 'paused') = (pause_reason IS NOT NULL)),
  CONSTRAINT archive_batches_closed_chk CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.archive_batches IS 'Owner phase 7 (20261220000100) «إدخال المعاملات المنتهية»: one drop of folders of finished transactions (branch, title, trial flag, open / paused / closed). Written only by the archive_* RPCs; audited.';

CREATE TABLE IF NOT EXISTS public.archive_groups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  batch_id        uuid NOT NULL,
  branch_id       uuid NOT NULL REFERENCES public.branches(id),
  seq             int NOT NULL CHECK (seq BETWEEN 1 AND 100000),
  folder_hint     text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(folder_hint) <= 50),
  status          text NOT NULL DEFAULT 'reading',
  issues          jsonb NOT NULL DEFAULT '[]'::jsonb
                  CHECK (jsonb_typeof(issues) = 'array' AND jsonb_array_length(issues) <= 60),
  plan            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(plan) = 'object' AND octet_length(plan::text) <= 204800),
  choices         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(choices) = 'object' AND octet_length(choices::text) <= 51200),
  version         int NOT NULL DEFAULT 1 CHECK (version >= 1),
  client_id       uuid REFERENCES public.clients(id),
  bl_number       text CHECK (char_length(bl_number) <= 80),
  containers      text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality(containers) <= 300),
  declaration_no  text CHECK (char_length(declaration_no) <= 60),
  transaction_id  uuid,
  doc_batch_id    uuid REFERENCES public.doc_batches(id),
  approved_by     uuid,
  approved_at     timestamptz,
  skipped_by      uuid,
  skipped_at      timestamptz,
  skipped_reason  text CHECK (char_length(skipped_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT archive_groups_batch_fk FOREIGN KEY (batch_id, org_id) REFERENCES public.archive_batches(id, org_id),
  CONSTRAINT archive_groups_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id),
  CONSTRAINT archive_groups_skip_chk CHECK ((skipped_at IS NULL) = (skipped_reason IS NULL)),
  UNIQUE (id, org_id),
  UNIQUE (batch_id, seq)
);
COMMENT ON TABLE public.archive_groups IS 'Owner phase 7 (20261220000100): one prospective finished transaction of an archive batch — its files (archive_files.group_id), the evaluated issues and plan, the staff choices, then the transaction approved from it. Written only by the archive_* RPCs; audited.';

CREATE TABLE IF NOT EXISTS public.archive_files (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  batch_id           uuid NOT NULL,
  group_id           uuid,
  group_pinned       boolean NOT NULL DEFAULT false,
  folder             text CHECK (char_length(folder) <= 255),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  mime               text CHECK (char_length(mime) <= 100),
  size_bytes         bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
  sha256             text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path       text NOT NULL UNIQUE CHECK (char_length(storage_path) <= 512),
  stored_at          timestamptz,
  state              text NOT NULL DEFAULT 'registered',
  dup_of             uuid REFERENCES public.archive_files(id) ON DELETE CASCADE,   -- a duplicate is only a pointer (no object)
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
  document_id        uuid REFERENCES public.documents(id),
  hidden_by          uuid,
  hidden_at          timestamptz,
  hidden_reason      text CHECK (char_length(hidden_reason) <= 300),
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT archive_files_batch_fk FOREIGN KEY (batch_id, org_id) REFERENCES public.archive_batches(id, org_id),
  CONSTRAINT archive_files_group_fk FOREIGN KEY (group_id, org_id) REFERENCES public.archive_groups(id, org_id),
  CONSTRAINT archive_files_path_chk CHECK (
    split_part(storage_path, '/', 1) = org_id::text
    AND split_part(storage_path, '/', 2) = 'a_' || batch_id::text
    AND split_part(storage_path, '/', 3) = id::text
    AND split_part(storage_path, '/', 4) <> ''
    AND split_part(storage_path, '/', 5) = ''
    AND storage_path NOT LIKE '%..%'),
  CONSTRAINT archive_files_hidden_chk CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL)),
  CONSTRAINT archive_files_lease_chk CHECK ((lease_by IS NULL) = (lease_until IS NULL))
);
COMMENT ON TABLE public.archive_files IS 'Owner phase 7 (20261220000100): one file of an archive batch, stored in the documents bucket at <org>/a_<batch>/<file>/<name> before any reading (stored_at), its kind (AI / file name / staff / an earlier reading of the same bytes), its reading (document_extractions, never read twice), its group and, once approved, the documents row at the same path. Hidden, never deleted. Written only by the archive_* RPCs.';

CREATE UNIQUE INDEX IF NOT EXISTS archive_files_batch_sha_uq ON public.archive_files (batch_id, sha256) WHERE dup_of IS NULL AND hidden_at IS NULL;
CREATE INDEX IF NOT EXISTS archive_files_org_sha_idx ON public.archive_files (org_id, sha256);
CREATE INDEX IF NOT EXISTS archive_files_batch_state_idx ON public.archive_files (batch_id, state);
CREATE INDEX IF NOT EXISTS archive_files_group_idx ON public.archive_files (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS archive_groups_batch_idx ON public.archive_groups (batch_id, status);
CREATE INDEX IF NOT EXISTS archive_groups_tx_idx ON public.archive_groups (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS archive_batches_org_idx ON public.archive_batches (org_id, created_at DESC);

-- the codes come from the settings (status_labels), never from a CHECK list
CREATE OR REPLACE FUNCTION app.tg_archive_codes() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'archive_batches' THEN
    IF NOT app.archive_code_ok('archive_batch_status', NEW.status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
    IF NEW.pause_reason IS NOT NULL AND NOT app.archive_code_ok('archive_pause_reason', NEW.pause_reason) THEN
      PERFORM app.fail('MRS_INVALID', 'pause_reason');
    END IF;
  ELSIF TG_TABLE_NAME = 'archive_groups' THEN
    IF NOT app.archive_code_ok('archive_group_status', NEW.status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  ELSIF TG_TABLE_NAME = 'archive_files' THEN
    IF NOT app.archive_code_ok('archive_file_state', NEW.state) THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['archive_batches','archive_groups','archive_files'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_codes ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_codes BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_archive_codes()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_touch BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS trg_audit ON public.archive_batches;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.archive_batches FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
DROP TRIGGER IF EXISTS trg_audit ON public.archive_groups;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.archive_groups FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
-- files: the business changes only (the lease churn of the reading queue is not a business change)
DROP TRIGGER IF EXISTS trg_audit ON public.archive_files;
DROP TRIGGER IF EXISTS trg_audit_ins ON public.archive_files;
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.archive_files FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.archive_files FOR EACH ROW
  WHEN (OLD.group_id IS DISTINCT FROM NEW.group_id OR OLD.kind IS DISTINCT FROM NEW.kind OR OLD.document_id IS DISTINCT FROM NEW.document_id
        OR OLD.hidden_at IS DISTINCT FROM NEW.hidden_at OR OLD.stored_at IS DISTINCT FROM NEW.stored_at
        OR (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('read','attachment','failed','hidden','reused')))
  EXECUTE FUNCTION app.tg_audit();
-- the bytes of an archive file are counted once, when its upload is confirmed (archive_mark_stored sets stored_at); a file
-- registered but never uploaded counts nothing. The documents row of an approved file is not counted again.
DROP TRIGGER IF EXISTS trg_g7_storage ON public.archive_files;
CREATE TRIGGER trg_g7_storage BEFORE UPDATE OF stored_at ON public.archive_files FOR EACH ROW
  WHEN (OLD.stored_at IS NULL AND NEW.stored_at IS NOT NULL AND NEW.dup_of IS NULL) EXECUTE FUNCTION app.g7_tg_storage_enforced();

-- read: the staff of the batch's branch (a portal client never)
SELECT app.drop_policies(t) FROM unnest(ARRAY['archive_batches','archive_groups','archive_files']) t;
CREATE POLICY archive_batches_select ON public.archive_batches FOR SELECT TO authenticated
  USING (app.doc_batch_visible(org_id, branch_id));
CREATE POLICY archive_groups_select ON public.archive_groups FOR SELECT TO authenticated
  USING (app.doc_batch_visible(org_id, branch_id));
CREATE POLICY archive_files_select ON public.archive_files FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.archive_batches b WHERE b.id = archive_files.batch_id AND app.doc_batch_visible(b.org_id, b.branch_id)));

-- the stage step's entry documents (NULL = the default map app.archive_entry_kinds)
ALTER TABLE public.tx_stage_steps ADD COLUMN IF NOT EXISTS entry_doc_kinds text[];
COMMENT ON COLUMN public.tx_stage_steps.entry_doc_kinds IS 'Owner phase 7 (20261220000100): the document kinds whose date marks this step when a finished transaction is entered from the archive (NULL = app.archive_entry_kinds(code)). ⊂ app.document_kinds().';

-- the temporary reading boost (platform panel, public.platform_ai_boost)
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_daily int;
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_budget_usd numeric(10,2);
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_until date;
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_reason text;
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_by uuid;
ALTER TABLE app.ai_settings ADD COLUMN IF NOT EXISTS boost_at timestamptz;
COMMENT ON COLUMN app.ai_settings.boost_daily IS 'Owner phase 7 (20261220000100): extra document readings per Riyadh day while boost_until >= today (set by a platform admin through public.platform_ai_boost; bounds checked there).';

-- the boost in force today (Asia/Riyadh)
CREATE OR REPLACE FUNCTION app.ai_boost_on(s app.ai_settings) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.boost_until IS NOT NULL AND s.boost_until >= (now() AT TIME ZONE 'Asia/Riyadh')::date
$$;
CREATE OR REPLACE FUNCTION app.ai_boost_daily(s app.ai_settings) RETURNS int
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN app.ai_boost_on(s) THEN greatest(coalesce(s.boost_daily, 0), 0) ELSE 0 END
$$;
CREATE OR REPLACE FUNCTION app.ai_boost_budget(s app.ai_settings) RETURNS numeric
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN app.ai_boost_on(s) THEN greatest(coalesce(s.boost_budget_usd, 0), 0) ELSE 0 END
$$;
-- the readings left today for an org (cap + boost − today's readings)
CREATE OR REPLACE FUNCTION app.ai_daily_remaining(p_org uuid) RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s app.ai_settings; v_today int;
BEGIN
  s := app.ai_settings_of(p_org);
  SELECT count(*)::int INTO v_today FROM app.ai_usage u
   WHERE u.org_id = p_org AND u.purpose = 'doc_extract' AND u.created_at >= app.ai_day_start();
  RETURN greatest(s.daily_request_cap + app.ai_boost_daily(s) - v_today, 0);
END $$;

-- ---------------------------------------------------------------------
-- 3. storage policies (bucket documents; no UPDATE / DELETE policy)
-- ---------------------------------------------------------------------
DO $st$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE WARNING 'ARCHIVE: storage.objects missing — archive storage policies not installed';
    RETURN;
  END IF;
  DROP POLICY IF EXISTS marsa_archive_read ON storage.objects;
  DROP POLICY IF EXISTS marsa_archive_insert ON storage.objects;
  -- read: evaluated as the caller, so public.archive_files RLS applies inside the EXISTS
  CREATE POLICY marsa_archive_read ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND EXISTS (SELECT 1 FROM public.archive_files f WHERE f.storage_path = storage.objects.name)
  );
  -- insert: only once, into the path of an archive file the caller registered (within 24 h), never a duplicate / hidden one
  CREATE POLICY marsa_archive_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'documents'
    AND array_length(storage.foldername(name), 1) = 3
    AND EXISTS (SELECT 1 FROM public.archive_files f
                WHERE f.storage_path = storage.objects.name
                  AND f.created_by = auth.uid()
                  AND f.stored_at IS NULL AND f.hidden_at IS NULL AND f.dup_of IS NULL
                  AND f.created_at > now() - interval '24 hours')
  );
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'ARCHIVE: no privilege on storage.objects — archive storage policies not installed';
END $st$;

-- ---------------------------------------------------------------------
-- 4. re-created objects (verbatim; changed lines marked «AR»)
-- ---------------------------------------------------------------------
-- documents_path_chk (20261031000200): + the staged path of an approved archive file (source import, source_ref arc:<id>)
ALTER TABLE public.documents DROP CONSTRAINT IF EXISTS documents_path_chk;
ALTER TABLE public.documents ADD CONSTRAINT documents_path_chk CHECK (
    split_part(storage_path, '/', 1) = org_id::text
    AND ( (transaction_id IS NOT NULL AND split_part(storage_path, '/', 2) = transaction_id::text)
       OR (request_id IS NOT NULL AND split_part(storage_path, '/', 2) = 'r_' || request_id::text)
       OR (transaction_id IS NOT NULL AND source = 'import' AND source_ref = 'arc:' || id::text                    -- AR
           AND split_part(storage_path, '/', 2) ~ '^a_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') )  -- AR
    AND split_part(storage_path, '/', 3) = id::text
    AND split_part(storage_path, '/', 4) <> ''
    AND storage_path NOT LIKE '%..%'
  );

-- the archive provenance of a documents row (source_ref 'arc:<id>', a staged a_<batch> path) is written only by the archive
-- RPCs (app.archive_documents, SECURITY DEFINER, while marsa.tx_archive is on) for a registered, stored, not yet approved
-- archive file at that exact path: an API caller can never claim it (no uncounted bytes, no read of another file's bytes)
CREATE OR REPLACE FUNCTION app.tg_documents_archive_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF coalesce(NEW.source_ref, '') LIKE 'arc:%' OR split_part(coalesce(NEW.storage_path, ''), '/', 2) LIKE 'a\_%' THEN
    IF app.is_api_caller() OR coalesce(current_setting('marsa.tx_archive', true), '') <> 'on'
       OR NEW.source IS DISTINCT FROM 'import' OR NEW.source_ref IS DISTINCT FROM 'arc:' || NEW.id::text
       OR NOT EXISTS (SELECT 1 FROM public.archive_files f
                       WHERE f.id = NEW.id AND f.org_id = NEW.org_id AND f.storage_path = NEW.storage_path
                         AND f.stored_at IS NOT NULL AND f.document_id IS NULL AND f.hidden_at IS NULL AND f.dup_of IS NULL) THEN
      PERFORM app.fail('MRS_FORBIDDEN', 'archive_document');
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_archive_guard ON public.documents;
CREATE TRIGGER trg_archive_guard BEFORE INSERT ON public.documents FOR EACH ROW EXECUTE FUNCTION app.tg_documents_archive_guard();

-- from 20261108000100_g7_subscriptions.sql (latest), lines changed are marked «AR»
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
  END IF;                                                                                   -- AR
  PERFORM app.g7_bump(NEW.org_id, 'storage_bytes', NEW.size_bytes, true);
  RETURN NEW;
END $$;

-- from 20261216011100_tx_stage_actions.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.tg_transactions_archive_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF app.is_api_caller() THEN
    IF TG_OP = 'INSERT' THEN NEW.is_archive := false; ELSE NEW.is_archive := OLD.is_archive; END IF;
  ELSIF TG_OP = 'INSERT' AND coalesce(current_setting('marsa.tx_archive', true), '') = 'on' THEN   -- AR
    NEW.is_archive := true;                                                                         -- AR (archive_approve)
  END IF;
  IF NEW.import_run_id IS NOT NULL THEN NEW.is_archive := true; END IF;
  RETURN NEW;
END $$;

-- from 20261125000100_legacy_import.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.auto_lifecycle_on() RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF coalesce(current_setting('marsa.li_run', true), '') <> '' THEN RETURN false; END IF;
  IF coalesce(current_setting('marsa.tx_archive', true), '') = 'on' THEN RETURN false; END IF;   -- AR
  RETURN (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') IS NOT NULL;
EXCEPTION WHEN others THEN
  RETURN false;
END $$;

-- from 20261031000300_security_rls.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.tg_events_before() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF app.is_api_caller() THEN
    IF NEW.event_type <> 'note' THEN PERFORM app.fail('MRS_FORBIDDEN', 'event_type'); END IF;
    NEW.actor := auth.uid();
    NEW.created_at := now();
    NEW.from_status := NULL; NEW.to_status := NULL;
  END IF;
  -- AR: everything written while a finished transaction is approved from the archive: internal, tagged «أرشيف»
  IF coalesce(current_setting('marsa.tx_archive', true), '') = 'on' THEN                         -- AR
    NEW.visible_to_client := false;                                                              -- AR
    NEW.payload := coalesce(NEW.payload, '{}'::jsonb) || '{"source":"archive"}'::jsonb;          -- AR
  END IF;                                                                                        -- AR
  RETURN NEW;
END $$;

-- from 20261216009700_review26_followups.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.alert_causes(p_org uuid, p_now timestamptz)
RETURNS TABLE (dedupe_key text, kind text, severity text, branch_id uuid, transaction_id uuid, container_id uuid,
               subject_id uuid, title_ar text, title_en text, due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT z.* FROM (
  WITH today AS (SELECT (p_now AT TIME ZONE 'Asia/Riyadh')::date AS d,
                        (app.empty_return_rules(p_org) ->> 'lead_days')::int AS lead_days),                  -- RX
  active_tx AS (
    SELECT t.* FROM public.transactions t
     WHERE t.org_id = p_org AND t.cancelled_at IS NULL
       AND app.code_sort('operational_status', t.operational_status) < app.code_sort('operational_status', 'operationally_complete')),
  -- mandatory documents missing for the NEXT stage of an open transaction
  docs AS (
    SELECT t.id AS tx, t.branch_id, t.ref, nx.code AS next_stage,
           coalesce(os.label_ar, nx.label_ar)                                                                          -- OS
             || CASE WHEN os.n > 1 AND nx.label_ar <> os.label_ar THEN ' — ' || nx.label_ar ELSE '' END AS stage_ar,     -- SD
           coalesce(os.label_en, os.label_ar, nx.label_en)                                                             -- OS
             || CASE WHEN os.n > 1 AND coalesce(nx.label_en, nx.label_ar) <> coalesce(os.label_en, os.label_ar)          -- SD
                     THEN ' — ' || coalesce(nx.label_en, nx.label_ar) ELSE '' END AS stage_en,                          -- SD
           string_agg(x.label_ar, '، ' ORDER BY x.document_kind) AS kinds_ar,
           string_agg(x.label_en, ', ' ORDER BY x.document_kind) AS kinds_en
      FROM active_tx t
      JOIN LATERAL (SELECT l.code, l.label_ar, l.label_en FROM public.status_labels l
                     WHERE l.domain = 'operational_status' AND l.sort > app.code_sort('operational_status', t.operational_status)
                     ORDER BY l.sort LIMIT 1) nx ON true
      -- OS: the owner step (the transaction's stage set, else the defaults) that holds the next internal stage
      -- SD: n = how many internal stages that owner step groups (the internal name is added when it holds more than one)
      LEFT JOIN LATERAL (SELECT o.label_ar, o.label_en, cardinality(o.internal_codes) AS n FROM app.tx_steps_of(t.id) o   -- SD
                          WHERE nx.code = ANY (o.internal_codes) ORDER BY o.sort_order, o.code LIMIT 1) os ON true
      JOIN LATERAL app.tx_requirements(t.id) x ON x.required_for_stage = nx.code AND NOT x.is_optional
                                               AND x.status IN ('missing','unreviewed')
     GROUP BY t.id, t.branch_id, t.ref, nx.code, nx.label_ar, nx.label_en, os.label_ar, os.label_en, os.n),   -- SD
  att AS (SELECT x.* FROM app.att_reasons(p_org, NULL, p_now) x WHERE x.reason IN ('status_stale','appointment_not_updated'))  -- RPT
  SELECT 'docs_missing:' || d.tx || ':' || d.next_stage, 'docs_missing', 'warning', d.branch_id, d.tx, NULL::uuid, NULL::uuid,
         'مستندات ناقصة قبل مرحلة «' || d.stage_ar || '» — ' || d.ref || ': ' || d.kinds_ar,
         'Documents missing before "' || d.stage_en || '" — ' || d.ref || ': ' || d.kinds_en, NULL::timestamptz
    FROM docs d
  UNION ALL
  SELECT 'appointment_soon:' || a.id, 'appointment_soon', CASE WHEN a.status = 'requested' THEN 'warning' ELSE 'info' END,
         t.branch_id, t.id, a.container_id, a.id,
         CASE WHEN a.status = 'requested' THEN 'موعد خلال 24 ساعة ولم يُؤكَّد — ' ELSE 'موعد خلال 24 ساعة — ' END || t.ref,
         CASE WHEN a.status = 'requested' THEN 'Unconfirmed appointment within 24 h — ' ELSE 'Appointment within 24 h — ' END || t.ref,
         a.appointment_at
    FROM public.port_appointments a JOIN public.transactions t ON t.id = a.transaction_id
   WHERE a.org_id = p_org AND a.status IN ('requested','confirmed') AND t.cancelled_at IS NULL
     AND a.appointment_at > p_now AND a.appointment_at <= p_now + interval '24 hours'
  UNION ALL
  -- window over without an outcome, or marked missed and not rescheduled / cancelled yet
  SELECT 'appointment_missed:' || a.id, 'appointment_missed', 'critical', t.branch_id, t.id, a.container_id, a.id,
         'موعد فائت يحتاج إعادة جدولة — ' || t.ref, 'Missed appointment needs a new slot — ' || t.ref, a.appointment_at
    FROM public.port_appointments a JOIN public.transactions t ON t.id = a.transaction_id
   WHERE a.org_id = p_org AND t.cancelled_at IS NULL
     AND (a.status = 'missed'
          OR (a.status IN ('requested','confirmed')
              AND a.appointment_at + make_interval(mins => coalesce(a.window_minutes, 0)) < p_now))
  UNION ALL
  -- RX: the lead time of the org (empty_return_rules.lead_days, default 3) + what to do next in the title: request an extension
  -- from the shipping agent, or the open request (a draft not sent yet / sent, awaiting the agent). A request never silences the
  -- alert: the deadline is real until the agent's answer is recorded (decide_return_extension moves it).
  SELECT CASE WHEN c.return_deadline < today.d THEN 'empty_return_overdue:' ELSE 'empty_return_due:' END || c.id,
         CASE WHEN c.return_deadline < today.d THEN 'empty_return_overdue' ELSE 'empty_return_due' END,
         CASE WHEN c.return_deadline < today.d THEN 'critical' ELSE 'warning' END,
         t.branch_id, t.id, c.id, c.id,
         CASE WHEN c.return_deadline < today.d THEN 'تأخر إرجاع الحاوية الفارغة ' ELSE 'موعد إرجاع الحاوية الفارغة قريب ' END
           || c.container_no || ' — ' || t.ref
           || CASE rx.status WHEN 'sent' THEN ' — طلب التمديد مُرسَل بانتظار رد الوكيل الملاحي'
                             WHEN 'draft' THEN ' — طلب التمديد جاهز ولم يُرسَل بعد'
                             ELSE ' — اطلب تمديدًا من الوكيل الملاحي' END,
         CASE WHEN c.return_deadline < today.d THEN 'Empty return overdue ' ELSE 'Empty return due ' END
           || c.container_no || ' — ' || t.ref
           || CASE rx.status WHEN 'sent' THEN ' — extension requested, awaiting the shipping agent'
                             WHEN 'draft' THEN ' — extension request prepared, not sent yet'
                             ELSE ' — request an extension from the shipping agent' END,
         ((c.return_deadline + 1)::timestamp AT TIME ZONE 'Asia/Riyadh')
    FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id CROSS JOIN today
    LEFT JOIN LATERAL (SELECT r.status FROM public.return_extension_requests r
                        WHERE r.transaction_id = c.transaction_id AND r.status IN ('draft','sent') AND c.id = ANY (r.container_ids)
                        ORDER BY (r.status = 'sent') DESC, r.created_at DESC LIMIT 1) rx ON true
   WHERE c.org_id = p_org AND c.return_status IN ('pending','evidence_submitted','disputed') AND t.cancelled_at IS NULL
     AND c.return_deadline IS NOT NULL AND c.return_deadline <= today.d + today.lead_days
  UNION ALL
  -- RX: a container that left the port (gate-out) with no empty-return deadline: no deadline, no warning — ask for one
  SELECT 'empty_return_no_deadline:' || c.id, 'empty_return_no_deadline', 'warning', t.branch_id, t.id, c.id, c.id,
         'حاوية خرجت من الميناء بلا موعد إرجاع للفارغ ' || c.container_no || ' — ' || t.ref || ' — أدخل الموعد من إيصال الخروج (EIR)',
         'Container gated out without an empty-return deadline ' || c.container_no || ' — ' || t.ref || ' — enter the deadline from the EIR',
         NULL::timestamptz
    FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
   WHERE c.org_id = p_org AND c.return_status = 'pending' AND t.cancelled_at IS NULL
     AND c.gate_out_at IS NOT NULL AND c.return_deadline IS NULL AND c.returned_at IS NULL
  UNION ALL
  SELECT 'exception_open:' || e.id, 'exception_open', CASE WHEN e.kind = 'customs_rejection' THEN 'critical' ELSE 'warning' END,
         t.branch_id, t.id, e.container_id, e.id,
         'استثناء مفتوح: ' || coalesce(l.label_ar, e.kind) || ' — ' || t.ref,
         'Open exception: ' || coalesce(l.label_en, e.kind) || ' — ' || t.ref, NULL::timestamptz
    FROM public.operational_exceptions e JOIN public.transactions t ON t.id = e.transaction_id
    LEFT JOIN public.status_labels l ON l.domain = 'exception_kind' AND l.code = e.kind
   WHERE e.org_id = p_org AND e.status IN ('open','in_progress') AND t.cancelled_at IS NULL
  UNION ALL
  -- an active declaration with no status change for 3 days on an open transaction
  SELECT 'declaration_stalled:' || d.id || ':' || d.status, 'declaration_stalled', 'warning', t.branch_id, t.id, NULL::uuid, d.id,
         'بيان جمركي ' || d.declaration_no || ' بلا تحديث منذ 3 أيام — ' || t.ref,
         'Declaration ' || d.declaration_no || ' not updated for 3 days — ' || t.ref, d.updated_at + interval '3 days'
    FROM public.customs_declarations d JOIN active_tx t ON t.id = d.transaction_id
   WHERE d.status IN ('draft','submitted','accepted','under_inspection','cco_review_done','awaiting_duty_payment',
                      'release_ready') AND d.updated_at < p_now - interval '3 days'
  UNION ALL
  -- RPT: no update for longer than the aging rule of the (effective) status
  SELECT 'status_stale:' || x.transaction_id || ':' || x.effective_status, 'status_stale', x.level, x.branch_id, x.transaction_id,
         NULL::uuid, x.transaction_id,
         'معاملة بلا تحديث في حالة «' || coalesce(os.label_ar, l.label_ar, x.effective_status) || '» أكثر من '
           || CASE WHEN x.level = 'critical' THEN x.critical_hours ELSE x.warning_hours END || ' ساعة — ' || x.ref,
         'Transaction not updated in "' || coalesce(os.label_en, os.label_ar, l.label_en, x.effective_status) || '" for more than '
           || CASE WHEN x.level = 'critical' THEN x.critical_hours ELSE x.warning_hours END || ' h — ' || x.ref,
         x.since + make_interval(hours => x.critical_hours)
    FROM att x LEFT JOIN public.status_labels l ON l.domain = 'operational_status' AND l.code = x.effective_status
    -- OS: the owner step that holds the (effective) internal stage
    LEFT JOIN LATERAL (SELECT o.label_ar, o.label_en FROM app.tx_steps_of(x.transaction_id) o
                        WHERE x.effective_status = ANY (o.internal_codes) ORDER BY o.sort_order, o.code LIMIT 1) os ON true
   WHERE x.reason = 'status_stale'
  UNION ALL
  -- RPT: the gate-out appointment passed and the movement was not updated
  SELECT 'appointment_not_updated:' || x.subject_id, 'appointment_not_updated', x.level, x.branch_id, x.transaction_id,
         x.container_id, x.subject_id,
         'موعد الخروج مضى عليه أكثر من ' || CASE WHEN x.level = 'critical' THEN x.critical_hours ELSE x.warning_hours END
           || ' ساعة دون تحديث الحركة — ' || x.ref || coalesce(' — ' || x.container_no, ''),
         'Gate-out appointment passed more than ' || CASE WHEN x.level = 'critical' THEN x.critical_hours ELSE x.warning_hours END
           || ' h ago without a movement update — ' || x.ref || coalesce(' — ' || x.container_no, ''),
         x.since + make_interval(hours => x.critical_hours)
    FROM att x WHERE x.reason = 'appointment_not_updated'
  ) z (dedupe_key, kind, severity, branch_id, transaction_id, container_id, subject_id, title_ar, title_en, due_at)
  -- LI: no alert for an imported billed / closed transaction
   WHERE NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = z.transaction_id   -- AR
                        AND (app.li_quiet_tx(t.import_run_id, t.operational_status) OR (t.is_archive AND t.import_run_id IS NULL)))  -- AR
$$;

-- from 20261216010100_collection_stage.sql (latest), lines changed are marked «AR»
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
       AND NOT (app.li_quiet_tx(t.import_run_id, t.operational_status) OR (t.is_archive AND t.import_run_id IS NULL))),  -- AR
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

-- from 20261121000100_legacy_appt.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.extraction_field_keys() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['invoice_number','invoice_date','supplier_name','supplier_vat','buyer_name','buyer_vat',
               'currency','subtotal','vat_amount','total','bl_number','container_numbers',
               'declaration_number','hs_codes','country_of_origin','iban',
               'vessel','voyage','port_of_loading','port_of_discharge','shipper','consignee',
               'gross_weight','net_weight','packages_count','package_type','goods_description','incoterms',
               'seal_numbers','consignee_name','notify_party','booking_number','place_of_receipt',
               'place_of_delivery','freight_terms','measurement_cbm','temperature_c','shipping_line',
               'export_country','payment_terms','packing_list_number','packing_list_date',
               'declaration_type','declaration_status','declaration_date','declaration_date_hijri',
               'importer_name_ar','broker_name','local_value','payment_method',
               'appointment_booking_ref','appointment_ticket_no','appointment_operator','appointment_at',          -- APPT
               'appointment_zone_gate','appointment_barcode','appointment_movement_type','vehicle_plate',         -- APPT
               'driver_name','driver_phone',                                                                      -- APPT
               'appointment_gate_instructions','driver_license','vehicle_ref_id','vehicle_serial_id',            -- APPT
               'return_delivered_at','return_depot',                                                              -- AR (APPT)
               'invoice_type','importer_no']                                                                      -- AR
$$;

-- from 20261114000100_ai_documents.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION public.ai_reserve(p_org uuid, p_user uuid, p_purpose text, p_est_usd numeric DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s app.ai_settings; v_est numeric := coalesce(p_est_usd, 0.50); v_today int; v_spent numeric; v_id uuid;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN PERFORM app.fail('MRS_FORBIDDEN', 'service_only'); END IF;
  IF p_org IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'org'); END IF;
  IF p_purpose IS NULL OR p_purpose NOT IN ('doc_extract','inbox') THEN PERFORM app.fail('MRS_INVALID', 'purpose'); END IF;
  IF p_user IS NULL AND p_purpose <> 'inbox' THEN PERFORM app.fail('MRS_REQUIRED', 'user'); END IF;
  IF v_est <= 0 OR v_est > 50 THEN PERFORM app.fail('MRS_INVALID', 'est_usd'); END IF;
  IF p_user IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.memberships m
                   JOIN public.organizations o ON o.id = m.org_id AND o.is_active
                  WHERE m.user_id = p_user AND m.org_id = p_org AND m.is_active AND m.role = ANY (app.staff_roles())
                    AND (m.branch_id IS NULL OR EXISTS (SELECT 1 FROM public.branches b WHERE b.id = m.branch_id AND b.is_active))) THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'not_staff');
  END IF;
  SELECT * INTO s FROM app.ai_settings x WHERE x.org_id = p_org FOR UPDATE;      -- serializes the org's reservations
  IF s.org_id IS NULL OR NOT s.enabled OR s.consent_ack_at IS NULL THEN PERFORM app.fail('MRS_AI_DISABLED', 'ai'); END IF;
  -- inbox use needs a consent that names message text (re-enable to give it)
  IF p_purpose = 'inbox' AND s.consent_version IS DISTINCT FROM 'ai-doc-inbox-v2' THEN PERFORM app.fail('MRS_AI_DISABLED', 'consent'); END IF;

  -- a reservation the Edge Function never settled (crash / timeout): settled 'error' at its held estimate
  UPDATE app.ai_usage u SET status = 'error', cost_usd = u.reserved_usd, stale = true
   WHERE u.org_id = p_org AND u.status = 'reserved' AND u.created_at < now() - interval '15 minutes';

  IF p_purpose = 'doc_extract' THEN
    SELECT count(*)::int INTO v_today FROM app.ai_usage u
     WHERE u.org_id = p_org AND u.purpose = 'doc_extract' AND u.created_at >= app.ai_day_start();
    IF v_today >= s.daily_request_cap + app.ai_boost_daily(s) THEN PERFORM app.fail('MRS_AI_DAILY_CAP', 'ai'); END IF;   -- AR
  END IF;
  SELECT coalesce(sum(CASE WHEN u.status = 'reserved' THEN u.reserved_usd ELSE u.cost_usd END), 0) INTO v_spent
    FROM app.ai_usage u WHERE u.org_id = p_org AND u.created_at >= app.ai_month_start();
  IF v_spent + v_est > s.monthly_budget_usd + app.ai_boost_budget(s) THEN PERFORM app.fail('MRS_AI_BUDGET', 'ai'); END IF;   -- AR

  INSERT INTO app.ai_usage (org_id, user_id, purpose, model, reserved_usd)
  VALUES (p_org, p_user, p_purpose, app.ai_model(), v_est)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- from 20261208000100_ai_providers.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION public.ai_access(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s app.ai_settings; v_today int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.is_staff(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN'); END IF;
  s := app.ai_settings_of(p_org);
  SELECT count(*)::int INTO v_today FROM app.ai_usage u
   WHERE u.org_id = p_org AND u.purpose = 'doc_extract' AND u.created_at >= app.ai_day_start();
  RETURN jsonb_build_object('org_id', p_org, 'enabled', s.enabled, 'can_use', s.enabled, 'model', app.ai_model(),
    'provider', 'anthropic', 'daily_request_cap', s.daily_request_cap, 'today_requests', v_today,
    'daily_remaining', greatest(s.daily_request_cap + app.ai_boost_daily(s) - v_today, 0),             -- AR
    'daily_cap_effective', s.daily_request_cap + app.ai_boost_daily(s),                                -- AR
    'boost', CASE WHEN app.ai_boost_on(s) THEN jsonb_build_object('daily', coalesce(s.boost_daily, 0),   -- AR
               'budget_usd', coalesce(s.boost_budget_usd, 0), 'until', s.boost_until) END,               -- AR
    'providers', app.ai_provider_chain(p_org));                                                        -- PROVIDERS
END $$;

-- from 20261204000100_tx_stage_sets.sql (latest), lines changed are marked «AR»
CREATE OR REPLACE FUNCTION app.tg_tx_stage_steps_before() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.label_ar := btrim(NEW.label_ar);
  NEW.label_en := nullif(btrim(coalesce(NEW.label_en, '')), '');
  IF EXISTS (SELECT 1 FROM unnest(NEW.internal_codes) c
              WHERE c IS NULL OR NOT EXISTS (SELECT 1 FROM public.status_labels l WHERE l.domain = 'operational_status' AND l.code = c))
     OR (SELECT count(DISTINCT c) FROM unnest(NEW.internal_codes) c) <> cardinality(NEW.internal_codes) THEN
    PERFORM app.fail('MRS_INVALID', 'internal_codes');
  END IF;
  IF NEW.entry_doc_kinds IS NOT NULL AND (cardinality(NEW.entry_doc_kinds) > 20                     -- AR
     OR NOT (NEW.entry_doc_kinds <@ app.document_kinds())) THEN                                      -- AR
    PERFORM app.fail('MRS_INVALID', 'entry_doc_kinds');                                              -- AR
  END IF;                                                                                            -- AR
  RETURN NEW;
END $$;

-- from 20261218000100_tx_fee_invoices.sql (latest), lines changed are marked «AR»: the archive entry rows are test data at a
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
-- the default entry documents of the owner's steps (a step row's entry_doc_kinds replaces it)
CREATE OR REPLACE FUNCTION app.archive_entry_kinds(p_code text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_code
    WHEN 'o_new' THEN ARRAY['bill_of_lading','commercial_invoice','packing_list']
    WHEN 'o_active' THEN ARRAY['customs_declaration']
    WHEN 'o_opdone' THEN ARRAY['appointment']
    WHEN 'o_empty' THEN ARRAY['empty_return_receipt']
    ELSE '{}'::text[] END
$$;

-- the owner steps for a kind of transaction (app.tx_stage_set_for on values, else the defaults) with their entry kinds
CREATE OR REPLACE FUNCTION app.archive_steps(p_org uuid, p_operation text, p_mode text, p_type text, p_cut text)
RETURNS TABLE (code text, label_ar text, label_en text, sort_order int, internal_codes text[], entry_kinds text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH s AS (
    SELECT (SELECT x.id FROM public.tx_stage_sets x
             WHERE x.org_id = p_org AND x.is_active
               AND (x.operation IS NULL OR x.operation = p_operation)
               AND (x.mode IS NULL OR x.mode = p_mode)
               AND (x.transaction_type IS NULL OR x.transaction_type = coalesce(p_type, 'normal'))
               AND (x.cargo_unit_type IS NULL OR x.cargo_unit_type = coalesce(p_cut, 'container'))
               AND EXISTS (SELECT 1 FROM public.tx_stage_steps y WHERE y.set_id = x.id AND y.is_active)
             ORDER BY ((x.operation IS NOT NULL)::int + (x.mode IS NOT NULL)::int + (x.transaction_type IS NOT NULL)::int
                       + (x.cargo_unit_type IS NOT NULL)::int) DESC, x.created_at, x.id
             LIMIT 1) AS id)
  SELECT y.code, y.label_ar, y.label_en, y.sort_order, y.internal_codes, coalesce(y.entry_doc_kinds, app.archive_entry_kinds(y.code))
    FROM s JOIN public.tx_stage_steps y ON y.set_id = s.id AND y.is_active
  UNION ALL
  SELECT d.code, d.label_ar, d.label_en, d.sort_order, d.internal_codes, app.archive_entry_kinds(d.code)
    FROM s CROSS JOIN app.default_stage_steps() d WHERE s.id IS NULL
$$;

-- a document date / time as timestamptz: a date alone = 12:00 Riyadh, a time without an offset = Riyadh; anything else NULL
CREATE OR REPLACE FUNCTION app.archive_ts(p text) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v text := btrim(app.to_western(coalesce(p, '')));
BEGIN
  IF v ~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN (v::date + time '12:00') AT TIME ZONE 'Asia/Riyadh'; END IF;
  IF v ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$' THEN RETURN v::timestamp AT TIME ZONE 'Asia/Riyadh'; END IF;
  IF v ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$' THEN RETURN v::timestamptz; END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END $$;

-- the live reading of an archive file (NULL when none)
CREATE OR REPLACE FUNCTION app.archive_ext(f public.archive_files) RETURNS public.document_extractions
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT e.* FROM public.document_extractions e
   WHERE e.id = f.extraction_id AND e.org_id = f.org_id AND e.voided_at IS NULL
$$;

-- the numbers a file carries (comparison forms): {containers[], bls[], declarations[]}
CREATE OR REPLACE FUNCTION app.archive_file_numbers(f public.archive_files) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e public.document_extractions; ef jsonb; ad jsonb; v_c text[]; v_b text[]; v_d text[];
BEGIN
  e := app.archive_ext(f);
  IF e.id IS NULL THEN RETURN jsonb_build_object('containers', '[]'::jsonb, 'bls', '[]'::jsonb, 'declarations', '[]'::jsonb); END IF;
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

-- the date a file gives to a step (NULL = no date on the document); EIR dates come from the staff approval only
CREATE OR REPLACE FUNCTION app.archive_doc_date(f public.archive_files) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e public.document_extractions; ef jsonb; ad jsonb;
BEGIN
  e := app.archive_ext(f);
  IF e.id IS NULL THEN RETURN NULL; END IF;
  ef := coalesce(e.extracted_fields, '{}'::jsonb);
  ad := coalesce(e.ai_detail, '{}'::jsonb);
  RETURN CASE f.kind
    WHEN 'commercial_invoice' THEN app.archive_ts(ef ->> 'invoice_date')
    WHEN 'packing_list' THEN app.archive_ts(ef ->> 'packing_list_date')
    -- the Gregorian date recomputed from the printed Hijri date first (the Jeddah print can be wrong), else the printed one
    WHEN 'customs_declaration' THEN CASE WHEN f.declaration_stage = 'final' THEN NULL
                                         ELSE coalesce(app.archive_ts(ad #>> '{declaration,date_from_hijri}'), app.archive_ts(ef ->> 'declaration_date')) END
    WHEN 'appointment' THEN coalesce(app.archive_ts(ef ->> 'appointment_at'), app.archive_ts(ad #>> '{appointment,appointment_at}'))
    ELSE NULL END;
END $$;

-- the client of a group: the Fasah importer number (exactly one active client) first, then the names (match_client_v2)
-- → {chosen, method fasah|english_name|alias|arabic_name|similar|null, confidence, candidates[≤ 5]}
CREATE OR REPLACE FUNCTION app.archive_client_resolve(p_org uuid, p_importer text, p_names text[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_no text := nullif(regexp_replace(app.to_western(coalesce(p_importer, '')), '[^0-9]', '', 'g'), '');
  v_ids uuid[]; v_name text; r jsonb; v_best jsonb := NULL; v_cands jsonb := '[]'::jsonb;
BEGIN
  IF v_no IS NOT NULL THEN
    v_ids := array(SELECT c.id FROM public.clients c WHERE c.org_id = p_org AND c.is_active
                     AND regexp_replace(app.to_western(coalesce(c.fasah_importer_no, '')), '[^0-9]', '', 'g') = v_no);
    IF cardinality(v_ids) = 1 THEN
      RETURN jsonb_build_object('chosen', v_ids[1], 'method', 'fasah', 'confidence', 100,
        'candidates', (SELECT jsonb_agg(jsonb_build_object('client_id', c.id, 'name_ar', c.name_ar, 'name_en', c.name_en, 'confidence', 100,
                                                           'method', 'fasah')) FROM public.clients c WHERE c.id = v_ids[1]));
    END IF;
  END IF;
  FOREACH v_name IN ARRAY coalesce(p_names, '{}'::text[]) LOOP
    CONTINUE WHEN v_name IS NULL OR char_length(btrim(v_name)) < 2;
    r := public.match_client_v2(p_org, jsonb_build_object('name', left(v_name, 2000), 'limit', 5));
    v_cands := v_cands || coalesce(r -> 'candidates', '[]'::jsonb);
    IF r -> 'best' IS NOT NULL AND jsonb_typeof(r -> 'best') = 'object' AND NOT coalesce((r ->> 'conflict')::boolean, false)
       AND (v_best IS NULL OR (r #>> '{best,confidence}')::int > (v_best ->> 'confidence')::int) THEN
      v_best := r -> 'best';
    END IF;
  END LOOP;
  v_cands := coalesce((SELECT jsonb_agg(x ORDER BY (x ->> 'confidence')::int DESC) FROM (
      SELECT DISTINCT ON (y ->> 'client_id') y AS x FROM jsonb_array_elements(v_cands) y
       ORDER BY y ->> 'client_id', (y ->> 'confidence')::int DESC) z), '[]'::jsonb);
  IF jsonb_array_length(v_cands) > 5 THEN
    v_cands := (SELECT jsonb_agg(x ORDER BY o) FROM jsonb_array_elements(v_cands) WITH ORDINALITY u(x, o) WHERE o <= 5);
  END IF;
  RETURN jsonb_build_object(
    'chosen', CASE WHEN v_best ->> 'method' IN ('english_name','alias','arabic_name') THEN (v_best ->> 'client_id')::uuid END,
    'method', v_best ->> 'method', 'confidence', (v_best ->> 'confidence')::int, 'candidates', v_cands);
END $$;

-- the live transactions of the org that already carry one of the numbers → [{transaction_id, ref, by[]}]
CREATE OR REPLACE FUNCTION app.archive_dups(p_org uuid, p_decl text[], p_bls text[], p_ctrs text[], p_except uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('transaction_id', z.tx_id, 'ref', t.ref, 'by', to_jsonb(z.kinds)) ORDER BY t.ref), '[]'::jsonb)
    FROM (SELECT k.tx_id, array_agg(DISTINCT k.kind ORDER BY k.kind) kinds
            FROM app.tts_keys(p_org, NULL, coalesce(p_decl, '{}') || coalesce(p_bls, '{}') || coalesce(p_ctrs, '{}')) k
           WHERE (k.kind = 'declaration' AND k.no = ANY (coalesce(p_decl, '{}')))
              OR (k.kind = 'bl' AND k.no = ANY (coalesce(p_bls, '{}')))
              OR (k.kind = 'container' AND k.no = ANY (coalesce(p_ctrs, '{}')))
           GROUP BY k.tx_id) z
    JOIN public.transactions t ON t.id = z.tx_id
   WHERE p_except IS NULL OR z.tx_id <> p_except
$$;

-- the delivery term (incoterm) a value names, else NULL ('C&F' / 'CNF' / 'CFR' → CFR)
CREATE OR REPLACE FUNCTION app.archive_inv_term(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p IS NULL OR btrim(p) = '' THEN NULL
              WHEN upper(p) ~ 'C\s*&\s*F|\mCNF\M|\mCFR\M|\mC\s*AND\s*F\M' THEN 'CFR'
              ELSE (regexp_match(upper(p), '\m(EXW|FCA|FAS|FOB|CIF|CPT|CIP|DAP|DPU|DDP|DAT)\M'))[1] END
$$;

-- the comparison key of an invoice type: 'T:<term>' for a delivery term, 'D:<word>' for a document type word
-- (COMMERCIAL / PROFORMA / TAX …, the word INVOICE dropped); the two classes are never compared with each other
CREATE OR REPLACE FUNCTION app.archive_inv_key(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p IS NULL OR btrim(p) = '' THEN NULL
              WHEN app.archive_inv_term(p) IS NOT NULL THEN 'T:' || app.archive_inv_term(p)
              WHEN regexp_replace(upper(p), '[^A-Z]', '', 'g') = '' THEN NULL
              ELSE 'D:' || coalesce(nullif(replace(regexp_replace(upper(p), '[^A-Z]', '', 'g'), 'INVOICE', ''), ''),
                                    regexp_replace(upper(p), '[^A-Z]', '', 'g')) END
$$;

-- the prepared declaration a group records (the first live one with its reading), NULL when none
CREATE OR REPLACE FUNCTION app.archive_cd_file(p_group uuid) RETURNS public.archive_files
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.* FROM public.archive_files x
   WHERE x.group_id = p_group AND x.hidden_at IS NULL AND x.dup_of IS NULL AND x.kind = 'customs_declaration'
     AND coalesce(x.declaration_stage, 'prepared') = 'prepared' AND x.extraction_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.document_extractions e WHERE e.id = x.extraction_id AND e.voided_at IS NULL AND e.doc_type = 'customs_declaration')
   ORDER BY x.created_at, x.id LIMIT 1
$$;

-- a comparison key for a value of a field
CREATE OR REPLACE FUNCTION app.archive_val_key(p_key text, p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p IS NULL OR btrim(p) = '' THEN NULL
    WHEN p_key = 'bl_number' THEN app.doc_bl_no(p)
    WHEN p_key IN ('invoice_number','declaration_number') THEN app.norm_code(p)
    WHEN p_key = 'invoice_type' THEN app.archive_inv_key(p)
    WHEN p_key = 'total' THEN trim_scale(round(nullif(regexp_replace(app.to_western(p), '[^0-9.]', '', 'g'), '')::numeric, 2))::text
    ELSE upper(btrim(p)) END
$$;

-- the Jeddah reversal of a B/L printed on a prepared declaration: the reference B/L when the printed value is it reversed
-- (characters, or the number before the letters), else NULL (a correct value is never changed; an equivalent value — a dash or a
-- prefix — is not a reversal: it simply agrees)
CREATE OR REPLACE FUNCTION app.archive_bl_unreverse(p_printed text, p_ref text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN app.doc_bl_no(p_printed) IS NULL OR app.doc_bl_no(p_ref) IS NULL OR app.doc_bl_no(p_printed) = app.doc_bl_no(p_ref) THEN NULL
              WHEN reverse(app.doc_bl_no(p_printed)) = app.doc_bl_no(p_ref)
                OR regexp_replace(app.doc_bl_no(p_printed), '^([0-9]+)([A-Z]+)$', '\2\1') = app.doc_bl_no(p_ref) THEN app.doc_bl_no(p_ref) END
$$;

-- the evaluation of a group (writes only its own temp table): status, issues and the plan (the group detail contract minus the files)
CREATE OR REPLACE FUNCTION app.archive_eval(p_group uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  g public.archive_groups; b public.archive_batches; ch jsonb; v_issues jsonb := '[]'::jsonb; v_vals jsonb := '[]'::jsonb;
  v_reading boolean; v_ref_bl text; v_bls_doc text[]; v_ctr_bl text[]; v_ctr_all text[]; v_decls text[]; v_bls_all text[];
  v_bl text; v_decl text; v_ctrs text[]; v_op text; v_mode text; v_cut text; v_cli jsonb; v_client uuid; v_method text;
  v_dups jsonb; v_steps jsonb := '[]'::jsonb; st record; v_date timestamptz; v_basis jsonb; v_hijri text; v_final text;
  v_last int := 0; v_eir jsonb; v_key text; v_rows jsonb; v_agree boolean; v_chosen text; v_n int; r record; v_importer text;
  v_names text[]; v_level text; v_status text; v_block text[] := '{}'; v_has_ci boolean; v_has_bl boolean; v_has_cd boolean;
  v_final_cd boolean; v_has_pl boolean; v_ctr_ok int; v_files int; v_extra text[];
  v_nc int; v_cd_term boolean; v_cdf public.archive_files; v_dd jsonb; v_dmiss text[] := '{}'; v_confirm_bl boolean := false;
  v_notdup text[]; v_strong jsonb; v_weak jsonb;
BEGIN
  SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = g.batch_id;
  ch := coalesce(g.choices, '{}'::jsonb);
  v_op := coalesce(ch #>> '{operation,value}', 'import');
  v_mode := coalesce(ch #>> '{mode,value}', 'sea');
  v_cut := coalesce(ch #>> '{cargo_unit_type,value}', 'container');

  -- the live files of the group with their reading
  CREATE TEMP TABLE IF NOT EXISTS arc_eval_f (id uuid, name text, folder text, kind text, state text, kind_source text, stage text,
    meta jsonb, ef jsonb, ad jsonb, nums jsonb, dt timestamptz, created_at timestamptz) ON COMMIT DROP;
  DELETE FROM pg_temp.arc_eval_f;
  INSERT INTO pg_temp.arc_eval_f
  SELECT f.id, f.name, f.folder, f.kind, f.state, f.kind_source, f.declaration_stage, f.meta, e.extracted_fields, e.ai_detail,
         app.archive_file_numbers(f), app.archive_doc_date(f), f.created_at
    FROM public.archive_files f LEFT JOIN public.document_extractions e ON e.id = f.extraction_id AND e.voided_at IS NULL
   WHERE f.group_id = g.id AND f.hidden_at IS NULL AND f.dup_of IS NULL;
  SELECT count(*) INTO v_files FROM pg_temp.arc_eval_f;
  v_reading := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE state IN ('registered','stored','queued','reading'));

  -- the B/L documents are the reference (B/L number, containers)
  v_bls_doc := array(SELECT DISTINCT app.doc_bl_no(ef ->> 'bl_number') FROM pg_temp.arc_eval_f
                      WHERE kind = 'bill_of_lading' AND app.doc_bl_no(ef ->> 'bl_number') IS NOT NULL);
  v_ref_bl := v_bls_doc[1];
  IF cardinality(v_bls_doc) > 1 AND EXISTS (SELECT 1 FROM unnest(v_bls_doc) x, unnest(v_bls_doc) y WHERE x < y AND NOT app.bl_equivalent(x, y)) THEN
    -- red until staff choose the line B/L (both B/L files stay documents of the transaction)
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'two_bls', 'level', CASE WHEN ch ? 'bl_number' THEN 'note' ELSE 'red' END,
                  'args', jsonb_build_object('bls', to_jsonb(v_bls_doc))));
  END IF;
  v_ctr_bl := array(SELECT DISTINCT c FROM pg_temp.arc_eval_f, jsonb_array_elements_text(nums -> 'containers') c WHERE kind = 'bill_of_lading' ORDER BY c);
  v_ctr_all := array(SELECT DISTINCT c FROM pg_temp.arc_eval_f, jsonb_array_elements_text(nums -> 'containers') c ORDER BY c);
  v_decls := array(SELECT DISTINCT c FROM pg_temp.arc_eval_f, jsonb_array_elements_text(nums -> 'declarations') c ORDER BY c);
  v_bls_all := array(SELECT DISTINCT c FROM pg_temp.arc_eval_f, jsonb_array_elements_text(nums -> 'bls') c ORDER BY c);
  IF cardinality(v_ctr_bl) > 0 THEN
    v_extra := array(SELECT x FROM unnest(v_ctr_all) x WHERE NOT x = ANY (v_ctr_bl));
    IF cardinality(v_extra) > 0 THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'value_conflict_identity', 'level', 'red',
                    'args', jsonb_build_object('containers', to_jsonb(v_extra))));
    END IF;
    v_ctrs := v_ctr_bl;
  ELSE
    v_ctrs := v_ctr_all;
  END IF;

  -- the values side by side (the invoice type: a delivery term is compared with a delivery term only)
  v_cd_term := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'customs_declaration' AND app.archive_inv_term(ef ->> 'invoice_type') IS NOT NULL);
  FOREACH v_key IN ARRAY ARRAY['bl_number','invoice_number','invoice_type','currency','total','declaration_number'] LOOP
    v_rows := '[]'::jsonb;
    FOR r IN
      SELECT f.id, f.kind, f.meta,
             CASE v_key
               WHEN 'bl_number' THEN CASE WHEN f.kind = 'appointment' THEN coalesce(f.ad #>> '{appointment,exit,bl_number}', f.ad #>> '{appointment,entry,bl_number}')
                                          WHEN f.kind IN ('bill_of_lading','commercial_invoice','packing_list','customs_declaration') THEN f.ef ->> 'bl_number' END
               WHEN 'invoice_number' THEN CASE WHEN f.kind IN ('commercial_invoice','customs_declaration') THEN f.ef ->> 'invoice_number' END
               WHEN 'invoice_type' THEN CASE WHEN f.kind = 'commercial_invoice' THEN
                                               CASE WHEN app.archive_inv_term(f.ef ->> 'invoice_type') IS NOT NULL THEN f.ef ->> 'invoice_type'
                                                    WHEN v_cd_term AND nullif(btrim(f.ef ->> 'incoterms'), '') IS NOT NULL THEN f.ef ->> 'incoterms'
                                                    ELSE coalesce(f.ef ->> 'invoice_type', f.ef ->> 'incoterms') END
                                             WHEN f.kind = 'customs_declaration' THEN f.ef ->> 'invoice_type' END
               WHEN 'currency' THEN CASE WHEN f.kind IN ('commercial_invoice','customs_declaration') THEN f.ef ->> 'currency' END
               WHEN 'total' THEN CASE WHEN f.kind = 'customs_declaration'
                                        OR (f.kind = 'commercial_invoice' AND (SELECT count(*) FROM pg_temp.arc_eval_f y WHERE y.kind = 'commercial_invoice') = 1)
                                      THEN f.ef ->> 'total' END
               WHEN 'declaration_number' THEN CASE WHEN f.kind = 'appointment' THEN coalesce(f.ad #>> '{appointment,exit,declaration_number}', f.ad #>> '{appointment,entry,declaration_number}')
                                                   WHEN f.kind = 'customs_declaration' THEN f.ef ->> 'declaration_number' END
             END AS v
        FROM pg_temp.arc_eval_f f WHERE f.ef IS NOT NULL OR f.ad IS NOT NULL ORDER BY f.created_at, f.id
    LOOP
      CONTINUE WHEN r.v IS NULL OR btrim(r.v) = '';
      DECLARE v_corr jsonb; v_un text;
      BEGIN
        -- the edge function's Jeddah correction of this field (meta.corrections)
        SELECT x INTO v_corr FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.meta -> 'corrections') = 'array' THEN r.meta -> 'corrections' ELSE '[]'::jsonb END) x
         WHERE x ->> 'field' = v_key LIMIT 1;
        v_un := CASE WHEN v_key = 'bl_number' AND r.kind = 'customs_declaration' AND v_ref_bl IS NOT NULL THEN app.archive_bl_unreverse(r.v, v_ref_bl) END;
        IF v_un IS NOT NULL AND app.doc_bl_no(r.v) <> v_un THEN
          v_rows := v_rows || jsonb_build_array(jsonb_build_object('value', v_un, 'file_id', r.id, 'kind', r.kind, 'corrected', true, 'printed', r.v));
        ELSIF v_corr IS NOT NULL THEN
          v_rows := v_rows || jsonb_build_array(jsonb_build_object('value', r.v, 'file_id', r.id, 'kind', r.kind, 'corrected', true,
                                                                   'printed', v_corr ->> 'printed'));
        ELSE
          v_rows := v_rows || jsonb_build_array(jsonb_build_object('value', r.v, 'file_id', r.id, 'kind', r.kind));
        END IF;
      END;
    END LOOP;
    CONTINUE WHEN jsonb_array_length(v_rows) = 0;
    -- an equivalent B/L (a dash, a prefix) agrees with the reference; an invoice type is compared within its class only
    SELECT count(DISTINCT z.k), count(DISTINCT CASE WHEN v_key = 'invoice_type' THEN left(z.k, 2) ELSE '' END) INTO v_n, v_nc
      FROM (SELECT CASE WHEN v_key = 'bl_number' AND v_ref_bl IS NOT NULL AND app.bl_equivalent(v_ref_bl, x ->> 'value') THEN v_ref_bl
                        ELSE app.archive_val_key(v_key, x ->> 'value') END AS k
              FROM jsonb_array_elements(v_rows) x) z WHERE z.k IS NOT NULL;
    v_agree := v_n <= greatest(v_nc, 1);
    v_chosen := coalesce(ch -> v_key ->> 'value', CASE WHEN v_agree THEN v_rows -> 0 ->> 'value' END);
    -- the B/L document is the reference for the B/L number (the suggestion; a real difference still needs a staff choice)
    IF v_key = 'bl_number' AND ch -> v_key IS NULL AND v_ref_bl IS NOT NULL AND cardinality(v_bls_doc) = 1 THEN
      v_chosen := v_ref_bl;
    END IF;
    v_vals := v_vals || jsonb_build_array(jsonb_build_object('key', v_key, 'values', v_rows, 'chosen', v_chosen, 'agree', v_agree));
    IF NOT v_agree AND ch -> v_key IS NULL THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'value_differs', 'level', 'yellow',
        'args', jsonb_build_object('key', v_key, 'kinds', (SELECT jsonb_agg(DISTINCT x ->> 'kind') FROM jsonb_array_elements(v_rows) x))));
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) x WHERE (x ->> 'corrected')::boolean) THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'jeddah_fixed', 'level', 'note', 'args', jsonb_build_object('field', v_key)));
    END IF;
    IF v_key = 'bl_number' THEN v_bl := v_chosen; END IF;
    IF v_key = 'declaration_number' THEN v_decl := v_chosen; END IF;
  END LOOP;
  v_bl := coalesce(app.doc_bl_no(ch #>> '{bl_number,value}'), app.doc_bl_no(v_bl), v_ref_bl);
  v_decl := coalesce(app.norm_code(ch #>> '{declaration_number,value}'), app.norm_code(v_decl), v_decls[1]);
  -- container corrections of the edge function (Jeddah)
  IF EXISTS (SELECT 1 FROM pg_temp.arc_eval_f f, jsonb_array_elements(CASE WHEN jsonb_typeof(f.meta -> 'corrections') = 'array' THEN f.meta -> 'corrections' ELSE '[]'::jsonb END) x
              WHERE x ->> 'field' IN ('container','containers','container_numbers')) THEN
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'jeddah_fixed', 'level', 'note', 'args', jsonb_build_object('field', 'containers')));
  END IF;

  -- the prepared declaration archive_approve records: its B/L against the transaction's (approve_declaration_extraction's
  -- rule: a candidate equivalent to it) and the fields it needs; never a failure after 'ready'
  v_cdf := app.archive_cd_file(g.id);
  IF v_cdf.id IS NOT NULL THEN
    v_dd := app.decl_draft_of(app.archive_ext(v_cdf));
    IF v_bl IS NOT NULL AND jsonb_array_length(coalesce(v_dd -> 'bl_candidates', '[]'::jsonb)) > 0
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(v_dd -> 'bl_candidates') c WHERE app.bl_equivalent(v_bl, c)) THEN
      IF ch ? 'bl_number'
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_vals) y, jsonb_array_elements(y -> 'values') z
                     WHERE y ->> 'key' = 'bl_number' AND z ->> 'file_id' = v_cdf.id::text AND coalesce((z ->> 'corrected')::boolean, false)
                       AND app.doc_bl_no(z ->> 'value') = v_bl) THEN
        v_confirm_bl := true;          -- a staff choice, or the Jeddah reversal corrected from the B/L document
      ELSE
        v_block := array_append(v_block, 'declaration_bl');
        IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_issues) x WHERE x ->> 'code' = 'value_differs' AND x #>> '{args,key}' = 'bl_number') THEN
          v_issues := v_issues || '[{"code":"value_differs","level":"yellow","args":{"key":"bl_number","kinds":["customs_declaration","bill_of_lading"]}}]'::jsonb;
        END IF;
      END IF;
    END IF;
    v_dmiss := array_remove(ARRAY[
      CASE WHEN coalesce(app.norm_code(ch #>> '{declaration_number,value}'), v_dd ->> 'declaration_no') IS NULL THEN 'declaration_no' END,
      CASE WHEN v_dd ->> 'declaration_type' IS NULL THEN 'declaration_type' END,
      CASE WHEN v_dd ->> 'declaration_date' IS NULL AND app.decl_try_date(v_dd ->> 'date_from_hijri') IS NULL THEN 'declaration_date' END,
      CASE WHEN v_dd ->> 'status' IS NULL THEN 'status' END,
      CASE WHEN v_cut <> 'roro' AND jsonb_array_length(coalesce(v_dd -> 'containers', '[]'::jsonb)) = 0 AND cardinality(v_ctrs) = 0 THEN 'containers' END
    ], NULL);
    IF cardinality(v_dmiss) > 0 THEN
      v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'declaration_incomplete', 'level', 'yellow',
                    'args', jsonb_build_object('fields', to_jsonb(v_dmiss))));
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'customs_declaration' AND stage IS NULL AND ef IS NOT NULL) THEN
    v_issues := v_issues || '[{"code":"declaration_stage_unknown","level":"note","args":{}}]'::jsonb;
  END IF;

  -- documents present / missing (missing never blocks)
  v_has_bl := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'bill_of_lading');
  v_has_ci := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'commercial_invoice');
  v_has_pl := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'packing_list');
  v_has_cd := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'customs_declaration' AND coalesce(stage, 'prepared') = 'prepared');
  v_final_cd := EXISTS (SELECT 1 FROM pg_temp.arc_eval_f WHERE kind = 'customs_declaration' AND stage = 'final');
  IF NOT v_has_bl THEN v_issues := v_issues || '[{"code":"missing_doc","level":"yellow","args":{"kind":"bill_of_lading"}}]'::jsonb; END IF;
  IF NOT v_has_ci THEN v_issues := v_issues || '[{"code":"missing_doc","level":"yellow","args":{"kind":"commercial_invoice"}}]'::jsonb; END IF;
  IF NOT v_has_cd THEN
    v_issues := v_issues || CASE WHEN v_final_cd THEN '[{"code":"only_final_declaration","level":"yellow","args":{}}]'::jsonb
                                 ELSE '[{"code":"missing_doc","level":"yellow","args":{"kind":"customs_declaration"}}]'::jsonb END;
  END IF;
  IF NOT v_has_pl THEN v_issues := v_issues || '[{"code":"missing_packing","level":"note","args":{}}]'::jsonb; END IF;

  -- the files themselves
  v_issues := v_issues || coalesce((SELECT jsonb_agg(jsonb_build_object('code', 'read_failed', 'level', 'yellow', 'args', jsonb_build_object('name', name)) ORDER BY created_at)
                                      FROM pg_temp.arc_eval_f WHERE state = 'failed'), '[]'::jsonb);
  v_issues := v_issues || coalesce((SELECT jsonb_agg(jsonb_build_object('code', 'mixed_file', 'level', 'yellow', 'args', jsonb_build_object('name', name)) ORDER BY created_at)
                                      FROM pg_temp.arc_eval_f WHERE coalesce(meta -> 'warnings', '[]'::jsonb) ? 'mixed_file'), '[]'::jsonb);
  v_issues := v_issues || coalesce((SELECT jsonb_agg(jsonb_build_object('code', 'too_large', 'level', 'yellow', 'args', jsonb_build_object('name', name)) ORDER BY created_at)
                                      FROM pg_temp.arc_eval_f WHERE coalesce(meta -> 'warnings', '[]'::jsonb) ? 'too_large'), '[]'::jsonb);
  v_issues := v_issues || coalesce((SELECT jsonb_agg(jsonb_build_object('code', 'name_classified', 'level', 'note', 'args', jsonb_build_object('name', name)) ORDER BY created_at)
                                      FROM pg_temp.arc_eval_f WHERE kind_source = 'name'), '[]'::jsonb);
  IF (SELECT count(DISTINCT coalesce(folder, '')) FROM pg_temp.arc_eval_f) > 1 THEN
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'folder_mixed', 'level', 'yellow',
                  'args', jsonb_build_object('folders', (SELECT jsonb_agg(DISTINCT coalesce(folder, '')) FROM pg_temp.arc_eval_f))));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_temp.arc_eval_f f JOIN public.archive_files o ON o.batch_id = g.batch_id AND o.folder = f.folder
                JOIN public.archive_groups og ON og.id = o.group_id
              WHERE f.folder IS NOT NULL AND o.group_id <> g.id AND o.hidden_at IS NULL AND o.dup_of IS NULL
                AND NOT (og.status = 'skipped' AND og.skipped_reason = 'merged')) THEN
    v_issues := v_issues || '[{"code":"folder_split","level":"yellow","args":{}}]'::jsonb;
  END IF;
  IF v_files > 0 AND cardinality(v_ctr_all) = 0 AND cardinality(v_decls) = 0 AND cardinality(v_bls_all) = 0 THEN
    v_issues := v_issues || '[{"code":"no_numbers","level":"yellow","args":{}}]'::jsonb;
  END IF;

  -- the client
  v_importer := coalesce((SELECT coalesce(meta ->> 'importer_no', ef ->> 'importer_no') FROM pg_temp.arc_eval_f
                           WHERE coalesce(meta ->> 'importer_no', ef ->> 'importer_no') IS NOT NULL ORDER BY (kind = 'customs_declaration') DESC, created_at LIMIT 1), NULL);
  v_names := array(SELECT DISTINCT n FROM (
      SELECT coalesce(ef ->> 'consignee_name', ef ->> 'consignee') n FROM pg_temp.arc_eval_f WHERE kind = 'bill_of_lading'
      UNION ALL SELECT ef ->> 'importer_name_ar' FROM pg_temp.arc_eval_f WHERE kind = 'customs_declaration'
      UNION ALL SELECT ef ->> 'buyer_name' FROM pg_temp.arc_eval_f WHERE kind = 'commercial_invoice') z WHERE n IS NOT NULL);
  v_cli := app.archive_client_resolve(g.org_id, v_importer, v_names);
  IF ch #>> '{client,client_id}' IS NOT NULL THEN
    v_client := (ch #>> '{client,client_id}')::uuid; v_method := 'staff';
  ELSE
    v_client := (v_cli ->> 'chosen')::uuid; v_method := v_cli ->> 'method';
  END IF;
  IF v_client IS NULL THEN
    v_issues := v_issues || CASE WHEN coalesce((v_cli ->> 'confidence')::int, 0) >= 90
                                 THEN '[{"code":"client_unsure","level":"yellow","args":{}}]'::jsonb
                                 ELSE '[{"code":"client_missing","level":"yellow","args":{}}]'::jsonb END;
    v_block := array_append(v_block, 'client');
  END IF;

  -- what a transaction needs (the create_draft_transaction rules)
  IF v_mode IN ('sea','air') AND v_bl IS NULL THEN
    v_issues := v_issues || '[{"code":"bl_number_missing","level":"yellow","args":{}}]'::jsonb; v_block := array_append(v_block, 'bl_number');
  END IF;
  IF v_mode = 'sea' AND v_cut <> 'roro' AND cardinality(v_ctrs) = 0 THEN
    v_issues := v_issues || '[{"code":"no_containers","level":"yellow","args":{}}]'::jsonb; v_block := array_append(v_block, 'containers');
  END IF;

  -- already in the system (not once the group is approved / attached)
  v_dups := CASE WHEN g.status IN ('approved','attached') THEN '[]'::jsonb
                 ELSE app.archive_dups(g.org_id, array_remove(ARRAY[v_decl], NULL), array_remove(ARRAY[v_bl], NULL) || v_bls_doc, v_ctrs, g.transaction_id) END;
  -- the transactions staff said are not this one (archive_resolve_duplicate not_duplicate) are left out; the same B/L or
  -- declaration is red (blocks: skip / attach / not a duplicate), a container alone is yellow (containers are reused)
  v_notdup := array(SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(ch #> '{not_duplicate,transaction_ids}') = 'array'
                                                          THEN ch #> '{not_duplicate,transaction_ids}' ELSE '[]'::jsonb END));
  v_dups := coalesce((SELECT jsonb_agg(x || jsonb_build_object('strong', (x -> 'by') ? 'bl' OR (x -> 'by') ? 'declaration')) FROM jsonb_array_elements(v_dups) x
                       WHERE NOT ((x ->> 'transaction_id') = ANY (v_notdup))), '[]'::jsonb);
  v_strong := coalesce((SELECT jsonb_agg(x ->> 'ref') FROM jsonb_array_elements(v_dups) x WHERE (x ->> 'strong')::boolean), '[]'::jsonb);
  v_weak := coalesce((SELECT jsonb_agg(x ->> 'ref') FROM jsonb_array_elements(v_dups) x WHERE NOT (x ->> 'strong')::boolean), '[]'::jsonb);
  IF jsonb_array_length(v_strong) > 0 THEN
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'duplicate_tx', 'level', 'red', 'args', jsonb_build_object('refs', v_strong)));
    v_block := array_append(v_block, 'duplicate');
  END IF;
  IF jsonb_array_length(v_weak) > 0 THEN
    v_issues := v_issues || jsonb_build_array(jsonb_build_object('code', 'container_reused', 'level', 'yellow', 'args', jsonb_build_object('refs', v_weak)));
  END IF;

  -- the steps with their document dates (never invented)
  v_eir := CASE WHEN jsonb_typeof(ch -> 'eir') = 'array' THEN ch -> 'eir' ELSE '[]'::jsonb END;
  FOR st IN SELECT * FROM app.archive_steps(g.org_id, v_op, v_mode, 'normal', v_cut) ORDER BY sort_order LOOP
    v_date := NULL; v_basis := NULL; v_hijri := NULL;
    SELECT f.dt, jsonb_build_object('file_id', f.id, 'kind', f.kind),
           CASE WHEN f.kind = 'customs_declaration' THEN app.norm_hijri_date(f.ef ->> 'declaration_date_hijri') END
      INTO v_date, v_basis, v_hijri
      FROM pg_temp.arc_eval_f f WHERE f.kind = ANY (st.entry_kinds) AND f.dt IS NOT NULL ORDER BY f.dt, f.id LIMIT 1;
    IF 'empty_return_receipt' = ANY (st.entry_kinds) AND jsonb_array_length(v_eir) > 0 THEN
      SELECT (x ->> 'returned_at')::timestamptz, jsonb_build_object('file_id', x -> 'file_id', 'kind', 'empty_return_receipt')
        INTO v_date, v_basis FROM jsonb_array_elements(v_eir) x ORDER BY (x ->> 'returned_at')::timestamptz DESC LIMIT 1;
    END IF;
    v_steps := v_steps || jsonb_build_array(jsonb_build_object('code', st.code, 'label_ar', st.label_ar, 'label_en', st.label_en,
      'sort_order', st.sort_order, 'internal_codes', to_jsonb(st.internal_codes), 'date', v_date,
      'day', to_char(v_date AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD'), 'date_hijri', v_hijri, 'basis', v_basis));
    IF v_date IS NOT NULL THEN v_last := st.sort_order; END IF;
  END LOOP;
  -- the final internal stage: the first internal code of the highest dated step; after an appointment a container
  -- transaction waits for its empty returns (all verified, or Ro-Ro → operationally complete); billing stages never
  SELECT count(*) INTO v_ctr_ok FROM unnest(v_ctrs) c
   WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v_eir) x WHERE app.rpt_norm_container(x ->> 'container_no') = c);
  SELECT CASE WHEN x ->> 'code' IS NULL THEN 'new' ELSE (x -> 'internal_codes' ->> 0) END INTO v_final
    FROM (SELECT NULL::jsonb AS dummy) d LEFT JOIN LATERAL (
      SELECT y AS x FROM jsonb_array_elements(v_steps) y WHERE y ->> 'date' IS NOT NULL ORDER BY (y ->> 'sort_order')::int DESC LIMIT 1) z ON true;
  IF v_final IS NULL OR v_final NOT IN (SELECT l.code FROM public.status_labels l WHERE l.domain = 'operational_status') THEN v_final := 'new'; END IF;
  IF v_final IN ('appointment','transport','empty_return') THEN
    v_final := CASE WHEN v_cut = 'roro' OR (cardinality(v_ctrs) > 0 AND v_ctr_ok = cardinality(v_ctrs)) THEN 'operationally_complete' ELSE 'empty_return' END;
  ELSIF v_final IN ('operationally_complete','under_billing','billed','collection','closed') THEN
    v_final := 'operationally_complete';
  END IF;

  -- the status
  v_level := CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_issues) x WHERE x ->> 'level' = 'red') THEN 'red'
                  WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_issues) x WHERE x ->> 'level' = 'yellow') THEN 'yellow' END;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_issues) x WHERE x ->> 'level' = 'red') THEN v_block := array_append(v_block, 'red'); END IF;
  IF v_reading THEN v_block := array_append(v_block, 'reading'); END IF;
  v_status := CASE WHEN g.status IN ('approved','attached','skipped') THEN g.status
                   WHEN v_reading THEN 'reading' WHEN v_level = 'red' THEN 'conflict' WHEN v_level = 'yellow' THEN 'review' ELSE 'ready' END;
  IF jsonb_array_length(v_issues) > 60 THEN
    v_issues := (SELECT jsonb_agg(x ORDER BY o) FROM jsonb_array_elements(v_issues) WITH ORDINALITY u(x, o) WHERE o <= 60);
  END IF;
  RETURN jsonb_build_object('status', v_status, 'issues', v_issues, 'blocking', to_jsonb(v_block),
    'plan', jsonb_build_object('operation', v_op, 'mode', v_mode, 'cargo_unit_type', v_cut, 'values', v_vals, 'steps', v_steps,
      'final_status', v_final, 'client', jsonb_build_object('chosen', v_client, 'method', v_method, 'candidates', v_cli -> 'candidates'),
      'duplicates', v_dups, 'eir', v_eir, 'bl_number', v_bl, 'containers', to_jsonb(v_ctrs), 'declaration_no', v_decl,
      'bls_doc', to_jsonb(v_bls_doc), 'files_n', v_files, 'has_declaration', v_has_cd, 'blocking', to_jsonb(v_block),
      'declaration_file_id', v_cdf.id, 'declaration_missing', to_jsonb(v_dmiss), 'confirm_bl', v_confirm_bl));
END $$;

-- the evaluation stored on the group (frozen groups keep their state)
CREATE OR REPLACE FUNCTION app.archive_eval_save(p_group uuid) RETURNS public.archive_groups
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g public.archive_groups; v jsonb;
BEGIN
  SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group FOR UPDATE;
  IF g.id IS NULL OR g.status IN ('approved','attached','skipped') THEN RETURN g; END IF;
  v := app.archive_eval(p_group);
  UPDATE public.archive_groups x SET status = v ->> 'status', issues = v -> 'issues', plan = v -> 'plan',
         bl_number = left(v #>> '{plan,bl_number}', 80),
         containers = array(SELECT jsonb_array_elements_text(v #> '{plan,containers}')),
         declaration_no = left(v #>> '{plan,declaration_no}', 60),
         client_id = nullif(v #>> '{plan,client,chosen}', '')::uuid,
         folder_hint = array(SELECT DISTINCT f.folder FROM public.archive_files f WHERE f.group_id = x.id AND f.hidden_at IS NULL AND f.folder IS NOT NULL
                              ORDER BY f.folder LIMIT 50)
   WHERE x.id = g.id
     AND (x.status, x.issues, x.plan, x.client_id) IS DISTINCT FROM (v ->> 'status', v -> 'issues', v -> 'plan', nullif(v #>> '{plan,client,chosen}', '')::uuid)
   RETURNING * INTO g;
  IF g.id IS NULL THEN SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group; END IF;
  RETURN g;
END $$;

-- regrouping (union-find): a shared container joins two files; a file without containers joins on an equivalent B/L; then a
-- shared declaration number. Files without numbers join the single group of their folder, else a folder group. Pinned files
-- (a staff move) and frozen groups (approved / attached / skipped) are left alone. Group ids stay stable (largest overlap).
CREATE OR REPLACE FUNCTION app.archive_regroup(p_batch uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches; v_ids uuid[]; v_lab int[]; v_ea int[]; v_eb int[]; v_changed boolean; i int; m int; n int;
  v_iter int := 0; r record; v_used uuid[] := '{}'; v_gid uuid; v_seq int; v_lbl int; v_folder text; v_one int[];
BEGIN
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch FOR UPDATE;
  -- the free files (live, not duplicate, not pinned, not in a frozen group)
  CREATE TEMP TABLE IF NOT EXISTS arc_rg (idx int, id uuid, folder text, prev uuid, ctrs text[], bls text[], decls text[], lab int, kind text) ON COMMIT DROP;
  DELETE FROM pg_temp.arc_rg;
  INSERT INTO pg_temp.arc_rg
  SELECT row_number() OVER (ORDER BY f.created_at, f.id)::int, f.id, f.folder, f.group_id,
         array(SELECT jsonb_array_elements_text(n.j -> 'containers')), array(SELECT jsonb_array_elements_text(n.j -> 'bls')),
         array(SELECT jsonb_array_elements_text(n.j -> 'declarations')), NULL, f.kind
    FROM public.archive_files f
    LEFT JOIN public.archive_groups g ON g.id = f.group_id
    CROSS JOIN LATERAL (SELECT app.archive_file_numbers(f) j) n
   WHERE f.batch_id = b.id AND f.hidden_at IS NULL AND f.dup_of IS NULL AND f.state <> 'duplicate'
     AND NOT (f.group_pinned AND f.group_id IS NOT NULL AND coalesce(g.status, '') NOT IN ('approved','attached','skipped'))
     AND coalesce(g.status, '') NOT IN ('approved','attached','skipped');
  SELECT count(*) INTO n FROM pg_temp.arc_rg;
  v_lab := array(SELECT x.idx FROM pg_temp.arc_rg x ORDER BY x.idx);
  -- the edges
  SELECT coalesce(array_agg(a), '{}'), coalesce(array_agg(c), '{}') INTO v_ea, v_eb FROM (
    SELECT x.idx a, y.idx c FROM pg_temp.arc_rg x JOIN pg_temp.arc_rg y ON x.idx < y.idx AND x.ctrs && y.ctrs
     -- a container is reused by the lines: two B/L documents with different B/L numbers are two shipments (another file of
     -- the folder may still join them: then «بوليصتان مختلفتان» until staff choose the line B/L)
     WHERE NOT (x.kind = 'bill_of_lading' AND y.kind = 'bill_of_lading' AND cardinality(x.bls) > 0 AND cardinality(y.bls) > 0
                AND NOT EXISTS (SELECT 1 FROM unnest(x.bls) p, unnest(y.bls) q WHERE p = q OR app.bl_equivalent(p, q)))
    UNION
    SELECT x.idx, y.idx FROM pg_temp.arc_rg x JOIN pg_temp.arc_rg y ON x.idx < y.idx
     WHERE (cardinality(x.ctrs) = 0 OR cardinality(y.ctrs) = 0) AND cardinality(x.bls) > 0 AND cardinality(y.bls) > 0
       AND EXISTS (SELECT 1 FROM unnest(x.bls) p, unnest(y.bls) q WHERE p = q OR app.bl_equivalent(p, q))
    UNION
    SELECT x.idx, y.idx FROM pg_temp.arc_rg x JOIN pg_temp.arc_rg y ON x.idx < y.idx AND x.decls && y.decls) e;
  LOOP
    v_changed := false; v_iter := v_iter + 1;
    FOR i IN 1 .. coalesce(cardinality(v_ea), 0) LOOP
      IF v_lab[v_ea[i]] <> v_lab[v_eb[i]] THEN
        m := least(v_lab[v_ea[i]], v_lab[v_eb[i]]); v_lab[v_ea[i]] := m; v_lab[v_eb[i]] := m; v_changed := true;
      END IF;
    END LOOP;
    EXIT WHEN NOT v_changed OR v_iter > 10000;
  END LOOP;
  -- path compression: a label points to a label that is itself final after the loop (min propagation converged)
  UPDATE pg_temp.arc_rg x SET lab = v_lab[x.idx];
  -- files without numbers: the single numbered component of their folder, else one folder component
  FOR r IN SELECT DISTINCT coalesce(x.folder, '') AS folder FROM pg_temp.arc_rg x
            WHERE cardinality(x.ctrs) = 0 AND cardinality(x.bls) = 0 AND cardinality(x.decls) = 0 LOOP
    v_one := array(SELECT DISTINCT y.lab FROM pg_temp.arc_rg y
                    WHERE coalesce(y.folder, '') = r.folder AND (cardinality(y.ctrs) > 0 OR cardinality(y.bls) > 0 OR cardinality(y.decls) > 0));
    IF cardinality(v_one) = 1 THEN
      v_lbl := v_one[1];
    ELSE
      SELECT min(y.idx) INTO v_lbl FROM pg_temp.arc_rg y
       WHERE coalesce(y.folder, '') = r.folder AND cardinality(y.ctrs) = 0 AND cardinality(y.bls) = 0 AND cardinality(y.decls) = 0;
    END IF;
    UPDATE pg_temp.arc_rg y SET lab = v_lbl
     WHERE coalesce(y.folder, '') = r.folder AND cardinality(y.ctrs) = 0 AND cardinality(y.bls) = 0 AND cardinality(y.decls) = 0;
  END LOOP;
  -- the groups: the largest components first take the previous group most of their files had
  SELECT coalesce(max(g.seq), 0) INTO v_seq FROM public.archive_groups g WHERE g.batch_id = b.id;
  FOR r IN SELECT x.lab, count(*) n FROM pg_temp.arc_rg x GROUP BY x.lab ORDER BY count(*) DESC, x.lab LOOP
    SELECT y.prev INTO v_gid FROM pg_temp.arc_rg y JOIN public.archive_groups g ON g.id = y.prev
     WHERE y.lab = r.lab AND y.prev IS NOT NULL AND NOT (y.prev = ANY (v_used)) AND g.status NOT IN ('approved','attached','skipped')
     GROUP BY y.prev ORDER BY count(*) DESC, y.prev LIMIT 1;
    IF v_gid IS NULL THEN
      v_seq := v_seq + 1;
      INSERT INTO public.archive_groups (org_id, batch_id, branch_id, seq) VALUES (b.org_id, b.id, b.branch_id, v_seq) RETURNING id INTO v_gid;
    END IF;
    v_used := v_used || v_gid;
    UPDATE public.archive_files f SET group_id = v_gid
      FROM pg_temp.arc_rg y WHERE y.lab = r.lab AND f.id = y.id AND f.group_id IS DISTINCT FROM v_gid;
    v_gid := NULL;
  END LOOP;
  -- groups left without a live file: hidden (never deleted)
  UPDATE public.archive_groups g SET status = 'skipped', skipped_at = now(), skipped_by = auth.uid(), skipped_reason = 'merged'
   WHERE g.batch_id = b.id AND g.status NOT IN ('approved','attached','skipped')
     AND NOT EXISTS (SELECT 1 FROM public.archive_files f WHERE f.group_id = g.id AND f.hidden_at IS NULL AND f.dup_of IS NULL);
  -- the live groups are evaluated again
  PERFORM app.archive_eval_save(g.id) FROM public.archive_groups g WHERE g.batch_id = b.id AND g.status NOT IN ('approved','attached','skipped');
END $$;

-- JSON builders
CREATE OR REPLACE FUNCTION app.archive_file_json(f public.archive_files) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('id', f.id, 'batch_id', f.batch_id, 'group_id', f.group_id, 'group_pinned', f.group_pinned, 'folder', f.folder,
    'name', f.name, 'mime', f.mime, 'size_bytes', f.size_bytes, 'sha256', f.sha256, 'storage_path', f.storage_path,
    'stored', f.stored_at IS NOT NULL, 'state', f.state, 'dup_of', f.dup_of, 'kind', f.kind, 'kind_source', f.kind_source,
    'page_types', f.page_types, 'declaration_stage', f.declaration_stage, 'extraction_id', f.extraction_id, 'meta', f.meta,
    'attempts', f.attempts, 'last_error', f.last_error, 'document_id', f.document_id, 'hidden', f.hidden_at IS NOT NULL,
    'hidden_reason', f.hidden_reason, 'created_at', f.created_at)
$$;

CREATE OR REPLACE FUNCTION app.archive_progress_json(p_batch uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('batch_id', b.id, 'status', b.status, 'paused', b.status = 'paused', 'pause_reason', b.pause_reason,
    'files', jsonb_build_object(
      'total', (SELECT count(*) FROM public.archive_files f WHERE f.batch_id = b.id AND f.hidden_at IS NULL),
      'by_state', coalesce((SELECT jsonb_object_agg(z.state, z.n) FROM (SELECT f.state, count(*) n FROM public.archive_files f
                                                                         WHERE f.batch_id = b.id GROUP BY f.state) z), '{}'::jsonb)),
    'groups', (SELECT jsonb_build_object(
      'total', count(*) FILTER (WHERE NOT (g.status = 'skipped' AND g.skipped_reason = 'merged')),
      'reading', count(*) FILTER (WHERE g.status = 'reading'), 'review', count(*) FILTER (WHERE g.status = 'review'),
      'conflict', count(*) FILTER (WHERE g.status = 'conflict'), 'ready', count(*) FILTER (WHERE g.status = 'ready'),
      'approved', count(*) FILTER (WHERE g.status = 'approved'), 'attached', count(*) FILTER (WHERE g.status = 'attached'),
      'skipped', count(*) FILTER (WHERE g.status = 'skipped' AND g.skipped_reason IS DISTINCT FROM 'merged'),
      'read', count(*) FILTER (WHERE g.status <> 'reading' AND NOT (g.status = 'skipped' AND g.skipped_reason = 'merged')))
      FROM public.archive_groups g WHERE g.batch_id = b.id),
    'daily_remaining', app.ai_daily_remaining(b.org_id))
    FROM public.archive_batches b WHERE b.id = p_batch
$$;

CREATE OR REPLACE FUNCTION app.archive_batch_json(b public.archive_batches, p_progress boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', b.id, 'org_id', b.org_id, 'branch_id', b.branch_id,
    'branch_name', (SELECT x.name_ar FROM public.branches x WHERE x.id = b.branch_id), 'title', b.title, 'is_trial', b.is_trial,
    'status', b.status, 'pause_reason', b.pause_reason, 'created_by', b.created_by, 'created_at', b.created_at, 'closed_at', b.closed_at)
    || CASE WHEN p_progress THEN jsonb_build_object('progress', app.archive_progress_json(b.id)) ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION app.archive_group_row(g public.archive_groups) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', g.id, 'batch_id', g.batch_id, 'seq', g.seq, 'status', g.status, 'issues', g.issues,
    'bl_number', g.bl_number, 'containers', to_jsonb(g.containers), 'declaration_no', g.declaration_no,
    'client', (SELECT jsonb_build_object('id', c.id, 'name', c.name_ar) FROM public.clients c WHERE c.id = g.client_id),
    'folder_hint', to_jsonb(g.folder_hint),
    'files_n', (SELECT count(*) FROM public.archive_files f WHERE f.group_id = g.id AND f.hidden_at IS NULL AND f.dup_of IS NULL),
    'transaction_id', g.transaction_id, 'tx_ref', (SELECT t.ref FROM public.transactions t WHERE t.id = g.transaction_id),
    'is_trial', (SELECT b.is_trial FROM public.archive_batches b WHERE b.id = g.batch_id),
    'invoice_hint', CASE WHEN g.status IN ('approved','attached','skipped') THEN NULL
                         WHEN coalesce((g.plan ->> 'has_declaration')::boolean, false) THEN 'at_approval' ELSE 'no_declaration' END,
    'version', g.version, 'skipped_reason', g.skipped_reason, 'approved_at', g.approved_at, 'updated_at', g.updated_at)
$$;

-- access: read = staff who can read the batch's branch; write = the ops writers of the branch (create_doc_batch's roles)
CREATE OR REPLACE FUNCTION app.archive_batch_lock(p_batch uuid, p_write boolean) RETURNS public.archive_batches
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch;
  IF b.id IS NULL OR NOT app.doc_batch_visible(b.org_id, b.branch_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_batch'); END IF;
  IF p_write THEN
    IF NOT app.has_branch_role(b.org_id, b.branch_id, app.ops_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
    SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch FOR UPDATE;
  END IF;
  RETURN b;
END $$;

-- a group for a write: the batch writer, the version read, a live (not frozen) group
CREATE OR REPLACE FUNCTION app.archive_group_lock(p_group uuid, p_version jsonb, p_live boolean DEFAULT true) RETURNS public.archive_groups
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g public.archive_groups;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group;
  IF g.id IS NULL OR NOT app.doc_batch_visible(g.org_id, g.branch_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_group'); END IF;
  PERFORM app.archive_batch_lock(g.batch_id, true);
  SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group FOR UPDATE;
  IF p_version IS NOT NULL THEN
    IF jsonb_typeof(p_version) <> 'number' THEN PERFORM app.fail('MRS_REQUIRED', 'version'); END IF;
    IF (p_version #>> '{}')::numeric <> g.version THEN PERFORM app.fail('MRS_ARCHIVE_STALE'); END IF;
  END IF;
  IF p_live AND g.status IN ('approved','attached','skipped') THEN PERFORM app.fail('MRS_ARCHIVE_GROUP_FROZEN', g.status); END IF;
  RETURN g;
END $$;

-- a file for a write (its batch writer); p_live: not in a frozen group
CREATE OR REPLACE FUNCTION app.archive_file_lock(p_file uuid, p_live boolean DEFAULT true) RETURNS public.archive_files
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO f FROM public.archive_files x WHERE x.id = p_file;
  IF f.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_file'); END IF;
  PERFORM app.archive_batch_lock(f.batch_id, true);
  SELECT * INTO f FROM public.archive_files x WHERE x.id = p_file FOR UPDATE;
  IF p_live AND f.group_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.archive_groups g WHERE g.id = f.group_id AND g.status IN ('approved','attached','skipped')) THEN
    PERFORM app.fail('MRS_ARCHIVE_GROUP_FROZEN', 'file');
  END IF;
  RETURN f;
END $$;

-- a group version bump with its evaluation
CREATE OR REPLACE FUNCTION app.archive_touch(p_group uuid) RETURNS public.archive_groups
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g public.archive_groups;
BEGIN
  IF p_group IS NULL THEN RETURN NULL; END IF;
  UPDATE public.archive_groups x SET version = x.version + 1 WHERE x.id = p_group;
  g := app.archive_eval_save(p_group);
  RETURN g;
END $$;

-- a safe object name for the storage path (the shown name stays as the user's file name)
CREATE OR REPLACE FUNCTION app.archive_safe_name(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(nullif(left(regexp_replace(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9._-]+', '_', 'g'), '\.{2,}', '.', 'g'), 120), ''), 'file')
$$;

-- the storage left before an upload (archive_register_files): the org's counted bytes + the archive files registered and not
-- yet stored (still uploadable for 24 h) + p_add stay within the plan's storage_mb (else MRS_PLAN_LIMIT storage_mb); the
-- plan must be active. The bytes themselves are counted when the upload is confirmed (trg_g7_storage on stored_at).
CREATE OR REPLACE FUNCTION app.archive_storage_room(p_org uuid, p_add bigint) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_lim jsonb; v_used bigint; v_pending bigint;
BEGIN
  PERFORM app.g7_assert_active(p_org);
  v_lim := app.g7_limits(p_org) -> 'storage_mb';
  IF jsonb_typeof(v_lim) IS DISTINCT FROM 'number' THEN RETURN; END IF;
  SELECT coalesce(max(c.value), 0) INTO v_used FROM public.org_usage_counters c
   WHERE c.org_id = p_org AND c.metric = 'storage_bytes' AND c.period_start = DATE '1970-01-01';
  SELECT coalesce(sum(f.size_bytes), 0) INTO v_pending FROM public.archive_files f
   WHERE f.org_id = p_org AND f.stored_at IS NULL AND f.hidden_at IS NULL AND f.dup_of IS NULL AND f.created_at > now() - interval '24 hours';
  IF v_used + v_pending + coalesce(p_add, 0) > (v_lim #>> '{}')::numeric * 1048576 THEN PERFORM app.fail('MRS_PLAN_LIMIT', 'storage_mb'); END IF;
END $$;

-- the monthly reading budget left for an org (budget + boost − this month's spend and holds)
CREATE OR REPLACE FUNCTION app.ai_budget_left(p_org uuid) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s app.ai_settings; v_spent numeric;
BEGIN
  s := app.ai_settings_of(p_org);
  SELECT coalesce(sum(CASE WHEN u.status = 'reserved' THEN u.reserved_usd ELSE u.cost_usd END), 0) INTO v_spent
    FROM app.ai_usage u WHERE u.org_id = p_org AND u.created_at >= app.ai_month_start();
  RETURN coalesce(s.monthly_budget_usd, 0) + app.ai_boost_budget(s) - v_spent;
END $$;

-- the declaration stage an archive reading recorded (the edge function's server warning archive_stage_<prepared|final|unknown>
-- in ai_detail), NULL for a reading that did not come through the archive
CREATE OR REPLACE FUNCTION app.archive_reading_stage(p_detail jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (SELECT substr(w ->> 'code', 15) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_detail -> 'warnings') = 'array'
                                                                         THEN p_detail -> 'warnings' ELSE '[]'::jsonb END) w
           WHERE w ->> 'source' = 'server' AND w ->> 'code' IN ('archive_stage_prepared','archive_stage_final','archive_stage_unknown') LIMIT 1)
$$;

-- ---------------------------------------------------------------------
-- 6. RPCs
-- ---------------------------------------------------------------------
-- archive_create_batch(p_org, {branch_id?, title, is_trial?, idempotencyKey?}) — an ops writer of the branch (the caller's
-- only branch, else the org's only active branch when branch_id is left out) → batch (+ progress)
CREATE OR REPLACE FUNCTION public.archive_create_batch(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_key uuid; v_replay jsonb; v_branch uuid; v_title text; b public.archive_batches; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.ops_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['branch_id','title','is_trial','idempotencyKey']);
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('archive_create_batch', v_key, p - 'idempotencyKey', p_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_title := app.ptext(p, 'title', 120, true);
  v_branch := app.puuid(p, 'branch_id');
  IF v_branch IS NULL THEN
    SELECT CASE WHEN count(DISTINCT m.branch_id) = 1 AND bool_and(m.branch_id IS NOT NULL) THEN min(m.branch_id::text)::uuid END INTO v_branch
      FROM public.memberships m WHERE m.user_id = auth.uid() AND m.org_id = p_org AND m.is_active AND m.role = ANY (app.ops_writer_roles());
  END IF;
  IF v_branch IS NULL THEN
    SELECT CASE WHEN count(*) = 1 THEN min(x.id::text)::uuid END INTO v_branch FROM public.branches x WHERE x.org_id = p_org AND x.is_active;
  END IF;
  IF v_branch IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'branch_id'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.branches x WHERE x.id = v_branch AND x.org_id = p_org AND x.is_active) THEN
    PERFORM app.fail('MRS_INVALID', 'branch_id');
  END IF;
  IF NOT app.has_branch_role(p_org, v_branch, app.ops_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'branch'); END IF;
  INSERT INTO public.archive_batches (org_id, branch_id, title, is_trial, created_by)
  VALUES (p_org, v_branch, v_title, coalesce(app.pbool(p, 'is_trial'), false), auth.uid())
  RETURNING * INTO b;
  v_res := app.archive_batch_json(b, true);
  RETURN app.idem_finish('archive_create_batch', v_key, v_res);
END $$;

-- archive_list_batches(p_org, {status? open|paused|closed|live (open + paused)}) — staff; the batches of the caller's branches,
-- newest first → [batch + progress]
CREATE OR REPLACE FUNCTION public.archive_list_batches(p_org uuid, p_filter jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filter, '{}'::jsonb); v_status text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.is_staff(p_org) THEN PERFORM app.fail('MRS_FORBIDDEN', 'org'); END IF;
  PERFORM app.only_keys(f, ARRAY['status']);
  v_status := app.ptext(f, 'status', 20);
  IF v_status IS NOT NULL AND v_status <> 'live' AND NOT app.archive_code_ok('archive_batch_status', v_status) THEN
    PERFORM app.fail('MRS_INVALID', 'status');
  END IF;
  RETURN coalesce((SELECT jsonb_agg(app.archive_batch_json(b, true) ORDER BY b.created_at DESC, b.id)
                     FROM public.archive_batches b
                    WHERE b.org_id = p_org AND app.doc_batch_visible(b.org_id, b.branch_id)
                      AND (v_status IS NULL OR (v_status = 'live' AND b.status IN ('open','paused')) OR b.status = v_status)), '[]'::jsonb);
END $$;

-- archive_register_files(p_batch, {files: [≤ 200 {client_key, folder?, name, mime?, size, sha256, kind_hint?}]}) — a writer of the
-- batch (open / paused). Before any upload. The same bytes already in the batch: the same folder + name → that row again (a
-- retry), else a 'duplicate' row (nothing to upload). The same bytes read before in the org (an archive file or a live
-- reading of a read kind) → the reading is reused (state 'reused' once stored, no AI). kind_hint (from the file name) only for
-- a kind that is not read. → [{client_key, file_id, storage_path, state, dup_of, again, reused: {kind, extraction_id}|null}]
CREATE OR REPLACE FUNCTION public.archive_register_files(p_batch uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches; x jsonb; v_out jsonb := '[]'::jsonb; v_sha text; v_name text; v_folder text; v_size numeric;
  v_hint text; v_mime text; v_ck text; f public.archive_files; o public.archive_files; v_id uuid; v_prev public.archive_files;
  e public.document_extractions; v_again boolean;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  IF b.status = 'closed' THEN PERFORM app.fail('MRS_ARCHIVE_CLOSED'); END IF;
  PERFORM app.only_keys(p_payload, ARRAY['files']);
  IF jsonb_typeof(p_payload -> 'files') <> 'array' OR jsonb_array_length(p_payload -> 'files') NOT BETWEEN 1 AND 200 THEN
    PERFORM app.fail('MRS_INVALID', 'files');
  END IF;
  FOR x IN SELECT y FROM jsonb_array_elements(p_payload -> 'files') y LOOP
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
    v_again := false; e := NULL; v_prev := NULL;
    SELECT * INTO o FROM public.archive_files y WHERE y.batch_id = b.id AND y.sha256 = v_sha AND y.dup_of IS NULL AND y.hidden_at IS NULL;
    IF o.id IS NOT NULL AND o.name = v_name AND o.folder IS NOT DISTINCT FROM v_folder THEN
      f := o; v_again := true;
    ELSE
      v_id := gen_random_uuid();
      -- an earlier reading of the same bytes in the org: an archive file, else a live reading of a read kind
      IF o.id IS NULL THEN
        SELECT * INTO v_prev FROM public.archive_files y
         WHERE y.org_id = b.org_id AND y.sha256 = v_sha AND y.kind IS NOT NULL AND y.state IN ('read','reused','attachment')
           AND (y.extraction_id IS NULL OR EXISTS (SELECT 1 FROM public.document_extractions z WHERE z.id = y.extraction_id AND z.voided_at IS NULL))
         ORDER BY (y.extraction_id IS NOT NULL) DESC, y.created_at LIMIT 1;
        IF v_prev.id IS NULL THEN
          -- the edge function's own reuse rule (handler findReading): a full v3 AI reading, never a quick one, an unlinked
          -- one first; a customs declaration only from an archive reading (ai_detail warning archive_read: its stage is known
          -- and the Jeddah correction was applied)
          SELECT * INTO e FROM public.document_extractions z
           WHERE z.org_id = b.org_id AND z.source_sha256 = v_sha AND z.voided_at IS NULL AND z.doc_type = ANY (app.archive_read_kinds())
             AND coalesce(z.ai_detail ->> 'prompt_version', '') ~ '^ai-doc-v3' AND z.ai_usage_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(z.ai_detail -> 'warnings') = 'array'
                                                                     THEN z.ai_detail -> 'warnings' ELSE '[]'::jsonb END) w
                              WHERE w ->> 'source' = 'server' AND w ->> 'code' = 'quick_reading')
             AND (z.doc_type <> 'customs_declaration' OR app.archive_reading_stage(z.ai_detail) IS NOT NULL)
             AND coalesce(app.archive_reading_stage(z.ai_detail), 'prepared') <> 'final'
           ORDER BY (z.transaction_id IS NULL) DESC, z.created_at DESC LIMIT 1;
        END IF;
      END IF;
      IF o.id IS NULL THEN PERFORM app.archive_storage_room(b.org_id, v_size::bigint); END IF;
      INSERT INTO public.archive_files (id, org_id, batch_id, folder, name, mime, size_bytes, sha256, storage_path, state, dup_of,
                                        kind, kind_source, page_types, declaration_stage, extraction_id, meta, created_by)
      VALUES (v_id, b.org_id, b.id, v_folder, v_name, v_mime, v_size::bigint, v_sha,
              b.org_id::text || '/a_' || b.id::text || '/' || v_id::text || '/' || app.archive_safe_name(v_name),
              CASE WHEN o.id IS NOT NULL THEN 'duplicate' ELSE 'registered' END, o.id,
              CASE WHEN o.id IS NOT NULL THEN o.kind WHEN v_prev.id IS NOT NULL THEN v_prev.kind WHEN e.id IS NOT NULL THEN e.doc_type ELSE v_hint END,
              CASE WHEN o.id IS NOT NULL THEN o.kind_source WHEN v_prev.id IS NOT NULL OR e.id IS NOT NULL THEN 'reused'
                   WHEN v_hint IS NOT NULL THEN 'name' END,
              CASE WHEN v_prev.id IS NOT NULL THEN v_prev.page_types END,
              CASE WHEN v_prev.id IS NOT NULL THEN v_prev.declaration_stage
                   WHEN e.id IS NOT NULL AND e.doc_type = 'customs_declaration' THEN nullif(app.archive_reading_stage(e.ai_detail), 'unknown') END,
              coalesce(v_prev.extraction_id, e.id),
              CASE WHEN v_prev.id IS NOT NULL THEN v_prev.meta ELSE '{}'::jsonb END,
              auth.uid())
      RETURNING * INTO f;
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('client_key', v_ck, 'file_id', f.id, 'storage_path', f.storage_path,
      'state', f.state, 'stored', f.stored_at IS NOT NULL, 'dup_of', f.dup_of, 'again', v_again,
      'reused', CASE WHEN f.kind_source = 'reused' THEN jsonb_build_object('kind', f.kind, 'extraction_id', f.extraction_id) END));
  END LOOP;
  RETURN v_out;
END $$;

-- archive_mark_stored(p_file) — a writer of the batch, after the upload: the object must exist in the bucket with the declared
-- size (else MRS_ARCHIVE_NOT_STORED / MRS_INVALID size_bytes). The file then waits to be read (queued), or is an
-- attachment (a kind from the file name, a medium that is not read, too large), or keeps its earlier reading (reused).
-- Idempotent. → file
CREATE OR REPLACE FUNCTION public.archive_mark_stored(p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files; v_size bigint; v_exists boolean; v_state text; v_warn text;
BEGIN
  f := app.archive_file_lock(p_file, false);
  IF f.dup_of IS NOT NULL OR f.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'file_state'); END IF;
  IF f.stored_at IS NOT NULL THEN RETURN app.archive_file_json(f); END IF;
  BEGIN
    SELECT true INTO v_exists FROM storage.objects o WHERE o.bucket_id = 'documents' AND o.name = f.storage_path;
  EXCEPTION WHEN undefined_table OR insufficient_privilege THEN
    v_exists := NULL;
  END;
  IF NOT coalesce(v_exists, false) THEN PERFORM app.fail('MRS_ARCHIVE_NOT_STORED'); END IF;
  v_size := app.g7_object_size('documents', f.storage_path);
  IF v_size IS NOT NULL AND v_size <> f.size_bytes THEN PERFORM app.fail('MRS_INVALID', 'size_bytes'); END IF;
  -- the reader's own limits (supa.js aiExtract / the edge function): a PDF ≤ 10 MB, a JPEG / PNG / WebP / GIF ≤ 5 MB
  v_warn := CASE WHEN coalesce(f.mime, '') !~* '^(application/pdf|image/(jpeg|jpg|png|webp|gif))$' THEN 'not_readable'
                 WHEN lower(f.mime) = 'application/pdf' AND f.size_bytes > 10485760 THEN 'too_large'
                 WHEN lower(f.mime) <> 'application/pdf' AND f.size_bytes > 5242880 THEN 'too_large' END;
  v_state := CASE WHEN f.kind_source = 'reused' THEN 'reused'
                  WHEN f.kind IS NOT NULL AND NOT (f.kind = ANY (app.archive_read_kinds())) THEN 'attachment'
                  WHEN v_warn IS NOT NULL THEN 'attachment' ELSE 'queued' END;
  UPDATE public.archive_files x SET stored_at = now(), state = v_state,
         kind = CASE WHEN v_state = 'attachment' AND x.kind IS NULL THEN 'other' ELSE x.kind END,
         kind_source = CASE WHEN v_state = 'attachment' AND x.kind IS NULL THEN 'name' ELSE x.kind_source END,
         meta = CASE WHEN v_warn IS NOT NULL AND v_state = 'attachment' AND x.kind_source IS DISTINCT FROM 'name'
                     THEN x.meta || jsonb_build_object('warnings', coalesce(x.meta -> 'warnings', '[]'::jsonb) || to_jsonb(v_warn)) ELSE x.meta END
   WHERE x.id = f.id RETURNING * INTO f;
  IF f.group_id IS NOT NULL THEN PERFORM app.archive_eval_save(f.group_id); END IF;
  RETURN app.archive_file_json(f);
END $$;

-- archive_claim(p_batch, {n? 1..3}) — a writer of an OPEN batch takes ≤ n queued, stored files to read (a lease of 10
-- minutes; expired leases go back to the queue first; never more than the readings left today; a batch paused for the quota /
-- budget resumes itself once readings are left) → {files:[{file_id, storage_path, name, mime, sha256, size_bytes, kind (a read
-- kind already known: staff / an earlier step 1 — the reader skips step 1), kind_source}], daily_remaining}
CREATE OR REPLACE FUNCTION public.archive_claim(p_batch uuid, p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches; p jsonb := coalesce(p_payload, '{}'::jsonb); v_n numeric; v_left int; v_out jsonb;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  PERFORM app.only_keys(p, ARRAY['n']);
  IF b.status = 'closed' THEN PERFORM app.fail('MRS_ARCHIVE_CLOSED'); END IF;
  -- a pause for the daily quota / the monthly budget ends by itself once readings are left again (a new day, a boost)
  IF b.status = 'paused' AND ((b.pause_reason = 'quota' AND app.ai_daily_remaining(b.org_id) > 0)
                              OR (b.pause_reason = 'budget' AND app.ai_budget_left(b.org_id) > 0)) THEN
    UPDATE public.archive_batches x SET status = 'open', pause_reason = NULL WHERE x.id = b.id RETURNING * INTO b;
  END IF;
  IF b.status = 'paused' THEN PERFORM app.fail('MRS_ARCHIVE_PAUSED', b.pause_reason); END IF;
  v_n := coalesce(app.pnum(p, 'n', 3), 1);
  IF v_n < 1 OR v_n <> trunc(v_n) THEN PERFORM app.fail('MRS_INVALID', 'n'); END IF;
  UPDATE public.archive_files x SET state = 'queued', lease_by = NULL, lease_until = NULL
   WHERE x.batch_id = b.id AND x.state = 'reading' AND x.lease_until < now();
  v_left := app.ai_daily_remaining(b.org_id);
  v_n := least(v_n, v_left);
  WITH c AS (
    SELECT x.id FROM public.archive_files x
     WHERE x.batch_id = b.id AND x.state = 'queued' AND x.stored_at IS NOT NULL AND x.hidden_at IS NULL AND x.dup_of IS NULL
     ORDER BY x.created_at, x.id LIMIT v_n::int FOR UPDATE SKIP LOCKED),
  u AS (
    UPDATE public.archive_files x SET state = 'reading', lease_by = auth.uid(), lease_until = now() + interval '10 minutes'
      FROM c WHERE x.id = c.id RETURNING x.*)
  SELECT coalesce(jsonb_agg(jsonb_build_object('file_id', u.id, 'storage_path', u.storage_path, 'name', u.name, 'mime', u.mime,
                                               'sha256', u.sha256, 'size_bytes', u.size_bytes,
                                               -- a read kind already known (staff, or step 1 of an earlier try): read as that kind
                                               'kind', CASE WHEN u.kind = ANY (app.archive_read_kinds()) AND u.kind_source IN ('staff','ai') THEN u.kind END,
                                               'kind_source', u.kind_source) ORDER BY u.created_at, u.id), '[]'::jsonb)
    INTO v_out FROM u;
  RETURN jsonb_build_object('files', v_out, 'daily_remaining', v_left);
END $$;

-- archive_file_result(p_file, {outcome read|failed, extraction_id?, kind?, page_types?, declaration_stage?, meta?, usage_id?,
-- reused?, error_code?}) — the holder of the file's lease. read: a read kind (not a final declaration) needs its saved reading
-- (same org, live, same bytes, doc_type = kind); other kinds become attachments. failed: daily_cap / budget → the file goes
-- back to the queue and the batch pauses (quota / budget); any other code → failed (attempts + 1; retry with
-- archive_retry_file). The file's group is evaluated again. → {file, progress}
CREATE OR REPLACE FUNCTION public.archive_file_result(p_file uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); f public.archive_files; v_out text; v_kind text; v_stage text; e public.document_extractions;
  v_meta jsonb; v_pt jsonb; v_err text; v_read boolean;
BEGIN
  f := app.archive_file_lock(p_file, false);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['outcome','extraction_id','kind','page_types','declaration_stage','meta','usage_id','reused','error_code']);
  IF f.state <> 'reading' OR f.lease_by IS DISTINCT FROM auth.uid() THEN PERFORM app.fail('MRS_ARCHIVE_LEASE'); END IF;
  v_out := app.ptext(p, 'outcome', 10, true);
  IF v_out = 'failed' THEN
    v_err := lower(coalesce(app.ptext(p, 'error_code', 60), ''));
    IF v_err !~ '^[a-z0-9_]{1,60}$' THEN PERFORM app.fail('MRS_INVALID', 'error_code'); END IF;
    IF v_err IN ('daily_cap','budget') THEN
      UPDATE public.archive_files x SET state = 'queued', lease_by = NULL, lease_until = NULL WHERE x.id = f.id RETURNING * INTO f;
      UPDATE public.archive_batches x SET status = 'paused', pause_reason = CASE WHEN v_err = 'daily_cap' THEN 'quota' ELSE 'budget' END
       WHERE x.id = f.batch_id AND x.status = 'open';
    ELSE
      -- the kind step 1 found is kept when step 2 failed (a retry reads it as that kind); a staff kind is never replaced
      v_kind := app.ptext(p, 'kind', 40);
      IF v_kind IS NOT NULL AND NOT (v_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
      v_stage := app.ptext(p, 'declaration_stage', 10);
      IF v_stage IS NOT NULL AND v_stage NOT IN ('prepared','final') THEN v_stage := NULL; END IF;
      UPDATE public.archive_files x SET state = 'failed', attempts = x.attempts + 1, last_error = v_err, lease_by = NULL, lease_until = NULL,
             kind = CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind ELSE v_kind END,
             kind_source = CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind_source ELSE 'ai' END,
             declaration_stage = CASE WHEN coalesce(CASE WHEN x.kind_source = 'staff' OR v_kind IS NULL THEN x.kind ELSE v_kind END, '') = 'customs_declaration'
                                      THEN coalesce(v_stage, x.declaration_stage) END
       WHERE x.id = f.id RETURNING * INTO f;
    END IF;
  ELSIF v_out = 'read' THEN
    v_kind := app.ptext(p, 'kind', 40, true);
    IF NOT (v_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
    -- a kind staff chose is kept: an answer of another kind is not taken (the file waits for staff, nothing overwritten)
    IF f.kind_source = 'staff' AND f.kind IS NOT NULL AND v_kind <> f.kind THEN
      UPDATE public.archive_files x SET state = 'failed', attempts = x.attempts + 1, last_error = 'kind_mismatch', lease_by = NULL, lease_until = NULL
       WHERE x.id = f.id RETURNING * INTO f;
      IF f.group_id IS NOT NULL THEN PERFORM app.archive_eval_save(f.group_id); END IF;
      RETURN jsonb_build_object('file', app.archive_file_json(f), 'progress', app.archive_progress_json(f.batch_id));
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
    IF jsonb_typeof(v_meta) <> 'object' OR octet_length(v_meta::text) > 20000 THEN PERFORM app.fail('MRS_INVALID', 'meta'); END IF;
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
      IF e.id IS NULL OR e.org_id <> f.org_id OR e.voided_at IS NOT NULL OR e.source_sha256 IS DISTINCT FROM f.sha256 OR e.doc_type <> v_kind THEN
        PERFORM app.fail('MRS_INVALID', 'extraction_id');
      END IF;
    END IF;
    UPDATE public.archive_files x SET state = CASE WHEN v_read THEN 'read' ELSE 'attachment' END, kind = v_kind,
           kind_source = CASE WHEN x.kind_source = 'staff' THEN 'staff' WHEN coalesce(app.pbool(p, 'reused'), false) THEN 'reused' ELSE 'ai' END,
           page_types = CASE WHEN jsonb_typeof(v_pt) = 'array' THEN v_pt ELSE x.page_types END,
           declaration_stage = CASE WHEN v_kind = 'customs_declaration' THEN coalesce(v_stage, CASE WHEN x.kind = v_kind THEN x.declaration_stage END) END,
           extraction_id = CASE WHEN v_read THEN e.id END, usage_id = app.puuid(p, 'usage_id'), meta = v_meta,
           last_error = NULL, lease_by = NULL, lease_until = NULL
     WHERE x.id = f.id RETURNING * INTO f;
  ELSE
    PERFORM app.fail('MRS_INVALID', 'outcome');
  END IF;
  IF f.group_id IS NOT NULL THEN PERFORM app.archive_eval_save(f.group_id); END IF;
  RETURN jsonb_build_object('file', app.archive_file_json(f), 'progress', app.archive_progress_json(f.batch_id));
END $$;

-- archive_pause(p_batch) / archive_resume(p_batch) / archive_close(p_batch) — a writer of the batch → batch (+ progress)
CREATE OR REPLACE FUNCTION public.archive_pause(p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  IF b.status = 'closed' THEN PERFORM app.fail('MRS_ARCHIVE_CLOSED'); END IF;
  UPDATE public.archive_batches x SET status = 'paused', pause_reason = 'staff' WHERE x.id = b.id AND x.status = 'open' RETURNING * INTO b;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch;
  RETURN app.archive_batch_json(b, true);
END $$;

CREATE OR REPLACE FUNCTION public.archive_resume(p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  IF b.status = 'closed' THEN PERFORM app.fail('MRS_ARCHIVE_CLOSED'); END IF;
  UPDATE public.archive_batches x SET status = 'open', pause_reason = NULL WHERE x.id = b.id RETURNING * INTO b;
  RETURN app.archive_batch_json(b, true);
END $$;

CREATE OR REPLACE FUNCTION public.archive_close(p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  IF b.status <> 'closed' THEN
    UPDATE public.archive_files x SET state = 'queued', lease_by = NULL, lease_until = NULL WHERE x.batch_id = b.id AND x.state = 'reading';
    UPDATE public.archive_batches x SET status = 'closed', pause_reason = NULL, closed_at = now(), closed_by = auth.uid()
     WHERE x.id = b.id RETURNING * INTO b;
  END IF;
  RETURN app.archive_batch_json(b, true);
END $$;

-- archive_regroup(p_batch) — a writer of the batch: the files are grouped again (§5) → progress
CREATE OR REPLACE FUNCTION public.archive_regroup(p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  b := app.archive_batch_lock(p_batch, true);
  PERFORM app.archive_regroup(b.id);
  RETURN app.archive_progress_json(b.id);
END $$;

-- archive_progress(p_batch) — staff of the batch → progress
CREATE OR REPLACE FUNCTION public.archive_progress(p_batch uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.archive_batches;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch;
  IF b.id IS NULL OR NOT app.doc_batch_visible(b.org_id, b.branch_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_batch'); END IF;
  RETURN app.archive_progress_json(b.id);
END $$;

-- archive_list_groups(p_batch, {status? reading|ready|review|conflict|approved|attached|skipped|open (not approved / attached /
-- skipped), q?, limit? ≤ 200 (100), offset?}) — staff of the batch; the merged-away groups are never listed →
-- {rows:[group row], total, provider, provider_label, is_trial}
CREATE OR REPLACE FUNCTION public.archive_list_groups(p_batch uuid, p_filter jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filter, '{}'::jsonb); b public.archive_batches; v_status text; v_q text; v_limit numeric; v_off numeric;
  v_rows jsonb; v_total int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = p_batch;
  IF b.id IS NULL OR NOT app.doc_batch_visible(b.org_id, b.branch_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_batch'); END IF;
  PERFORM app.only_keys(f, ARRAY['status','q','limit','offset']);
  v_status := app.ptext(f, 'status', 20);
  IF v_status IS NOT NULL AND v_status <> 'open' AND NOT app.archive_code_ok('archive_group_status', v_status) THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_q := app.legacy_search_key(app.ptext(f, 'q', 100));
  v_limit := coalesce(app.pnum(f, 'limit', 200), 100);
  v_off := coalesce(app.pnum(f, 'offset', 1000000), 0);
  IF v_limit < 1 OR v_limit <> trunc(v_limit) OR v_off < 0 OR v_off <> trunc(v_off) THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  WITH g AS (
    SELECT x.* FROM public.archive_groups x
     WHERE x.batch_id = b.id AND NOT (x.status = 'skipped' AND x.skipped_reason = 'merged')
       AND (v_status IS NULL OR (v_status = 'open' AND x.status NOT IN ('approved','attached','skipped')) OR x.status = v_status)
       AND (v_q IS NULL OR app.legacy_search_key(concat_ws(' ', x.bl_number, x.declaration_no, array_to_string(x.containers, ' '),
              array_to_string(x.folder_hint, ' '), (SELECT c.name_ar FROM public.clients c WHERE c.id = x.client_id),
              (SELECT t.ref FROM public.transactions t WHERE t.id = x.transaction_id), 'm' || x.seq::text)) LIKE '%' || v_q || '%'))
  SELECT (SELECT count(*) FROM g)::int,
         coalesce((SELECT jsonb_agg(app.archive_group_row(z) ORDER BY z.seq) FROM (SELECT * FROM g ORDER BY g.seq LIMIT v_limit::int OFFSET v_off::int) z), '[]'::jsonb)
    INTO v_total, v_rows;
  RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'is_trial', b.is_trial,
    'provider', (SELECT c.provider FROM public.daftra_connections c WHERE c.org_id = b.org_id),
    'provider_label', (SELECT c.provider_label FROM public.daftra_connections c WHERE c.org_id = b.org_id));
END $$;

-- archive_get_group(p_group) — staff of the batch: the group freshly evaluated (nothing stored) → group detail
CREATE OR REPLACE FUNCTION public.archive_get_group(p_group uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g public.archive_groups; v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO g FROM public.archive_groups x WHERE x.id = p_group;
  IF g.id IS NULL OR NOT app.doc_batch_visible(g.org_id, g.branch_id) THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_group'); END IF;
  v := CASE WHEN g.status IN ('approved','attached','skipped')
            THEN jsonb_build_object('status', g.status, 'issues', g.issues, 'plan', g.plan, 'blocking', '[]'::jsonb)
            ELSE app.archive_eval(g.id) END;
  RETURN (v -> 'plan') || jsonb_build_object(
    'group', app.archive_group_row(g) || jsonb_build_object('status', v ->> 'status', 'issues', v -> 'issues', 'choices', g.choices),
    'files', coalesce((SELECT jsonb_agg(app.archive_file_json(f) ORDER BY f.created_at, f.id) FROM public.archive_files f
                        WHERE f.group_id = g.id AND f.dup_of IS NULL), '[]'::jsonb),
    'blocking', coalesce(v -> 'blocking', '[]'::jsonb)
                || CASE WHEN g.status NOT IN ('approved','attached','skipped') AND jsonb_array_length(coalesce(v #> '{plan,eir}', '[]'::jsonb)) > 0
                         AND NOT app.has_branch_role(g.org_id, g.branch_id, app.transport_writer_roles()) THEN '["eir_role"]'::jsonb
                        ELSE '[]'::jsonb END);
END $$;

-- archive_choose(p_group, {version, key, value?, file_id?}) — a writer: the value staff chose for a key (NULL value clears) —
-- keys: bl_number, invoice_number, invoice_type, currency, total, declaration_number, operation, mode, cargo_unit_type → group row
CREATE OR REPLACE FUNCTION public.archive_choose(p_group uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); g public.archive_groups; v_key text; v_val text; v_file uuid;
BEGIN
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','key','value','file_id']);
  g := app.archive_group_lock(p_group, p -> 'version');
  v_key := app.ptext(p, 'key', 40, true);
  IF v_key NOT IN ('bl_number','invoice_number','invoice_type','currency','total','declaration_number','operation','mode','cargo_unit_type') THEN
    PERFORM app.fail('MRS_INVALID', 'key');
  END IF;
  v_val := app.ptext(p, 'value', 200);
  v_file := app.puuid(p, 'file_id');
  IF v_file IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.archive_files f WHERE f.id = v_file AND f.group_id = g.id) THEN
    PERFORM app.fail('MRS_INVALID', 'file_id');
  END IF;
  IF v_key = 'operation' AND v_val IS NOT NULL AND v_val NOT IN ('import','export') THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
  IF v_key = 'mode' AND v_val IS NOT NULL AND v_val NOT IN ('sea','air','land') THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
  IF v_key = 'cargo_unit_type' AND v_val IS NOT NULL AND v_val NOT IN ('container','roro') THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
  IF v_key = 'bl_number' AND v_val IS NOT NULL AND app.doc_bl_no(v_val) IS NULL THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
  UPDATE public.archive_groups x SET choices = CASE WHEN v_val IS NULL THEN x.choices - v_key
           ELSE x.choices || jsonb_build_object(v_key, jsonb_build_object('value', v_val, 'file_id', v_file, 'by', auth.uid(), 'at', now())) END
   WHERE x.id = g.id;
  g := app.archive_touch(g.id);
  RETURN app.archive_group_row(g);
END $$;

-- archive_set_client(p_group, {version, client_id}) — a writer: the client chosen by staff (an active client of the org; NULL
-- clears) → group row
CREATE OR REPLACE FUNCTION public.archive_set_client(p_group uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); g public.archive_groups; v_c uuid;
BEGIN
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','client_id']);
  g := app.archive_group_lock(p_group, p -> 'version');
  v_c := app.puuid(p, 'client_id');
  IF v_c IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_c AND c.org_id = g.org_id AND c.is_active) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'client');
  END IF;
  UPDATE public.archive_groups x SET choices = CASE WHEN v_c IS NULL THEN x.choices - 'client'
           ELSE x.choices || jsonb_build_object('client', jsonb_build_object('client_id', v_c, 'by', auth.uid(), 'at', now())) END
   WHERE x.id = g.id;
  g := app.archive_touch(g.id);
  RETURN app.archive_group_row(g);
END $$;

-- archive_move_file(p_file, {group_id? | new_group: true}) — a writer: the file is moved by staff (pinned: regrouping leaves it)
-- → {file, from, to}
CREATE OR REPLACE FUNCTION public.archive_move_file(p_file uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); f public.archive_files; t public.archive_groups; v_from uuid; v_seq int; b public.archive_batches;
BEGIN
  f := app.archive_file_lock(p_file, true);
  PERFORM app.only_keys(p, ARRAY['group_id','new_group']);
  IF f.hidden_at IS NOT NULL OR f.dup_of IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'file_state'); END IF;
  SELECT * INTO b FROM public.archive_batches x WHERE x.id = f.batch_id;
  IF coalesce(app.pbool(p, 'new_group'), false) THEN
    SELECT coalesce(max(g.seq), 0) + 1 INTO v_seq FROM public.archive_groups g WHERE g.batch_id = b.id;
    INSERT INTO public.archive_groups (org_id, batch_id, branch_id, seq) VALUES (b.org_id, b.id, b.branch_id, v_seq) RETURNING * INTO t;
  ELSE
    IF app.puuid(p, 'group_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'group_id'); END IF;
    SELECT * INTO t FROM public.archive_groups g WHERE g.id = app.puuid(p, 'group_id') AND g.batch_id = f.batch_id FOR UPDATE;
    IF t.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'archive_group'); END IF;
    IF t.status IN ('approved','attached','skipped') THEN PERFORM app.fail('MRS_ARCHIVE_GROUP_FROZEN', t.status); END IF;
  END IF;
  v_from := f.group_id;
  UPDATE public.archive_files x SET group_id = t.id, group_pinned = true WHERE x.id = f.id RETURNING * INTO f;
  PERFORM app.archive_touch(t.id);
  IF v_from IS NOT NULL AND v_from <> t.id THEN
    PERFORM app.archive_touch(v_from);
    UPDATE public.archive_groups g SET status = 'skipped', skipped_at = now(), skipped_by = auth.uid(), skipped_reason = 'merged'
     WHERE g.id = v_from AND g.status NOT IN ('approved','attached','skipped')
       AND NOT EXISTS (SELECT 1 FROM public.archive_files y WHERE y.group_id = g.id AND y.hidden_at IS NULL AND y.dup_of IS NULL);
  END IF;
  RETURN jsonb_build_object('file', app.archive_file_json(f), 'from', v_from, 'to', t.id);
END $$;

-- archive_set_kind(p_file, p_kind) — a writer: the kind staff chose. A read kind without a reading of that kind → queued (read
-- by the queue), another kind → attachment → file
CREATE OR REPLACE FUNCTION public.archive_set_kind(p_file uuid, p_kind text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files; v_has boolean;
BEGIN
  f := app.archive_file_lock(p_file, true);
  IF f.hidden_at IS NOT NULL OR f.dup_of IS NOT NULL THEN PERFORM app.fail('MRS_INVALID', 'file_state'); END IF;
  IF p_kind IS NULL OR NOT (p_kind = ANY (app.document_kinds())) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  v_has := EXISTS (SELECT 1 FROM public.document_extractions e WHERE e.id = f.extraction_id AND e.voided_at IS NULL AND e.doc_type = p_kind);
  UPDATE public.archive_files x SET kind = p_kind, kind_source = 'staff',
         state = CASE WHEN NOT (p_kind = ANY (app.archive_read_kinds())) THEN CASE WHEN x.stored_at IS NULL THEN x.state ELSE 'attachment' END
                      WHEN v_has THEN 'read' WHEN x.stored_at IS NULL THEN x.state ELSE 'queued' END,
         extraction_id = CASE WHEN v_has THEN x.extraction_id ELSE NULL END,
         declaration_stage = CASE WHEN p_kind = 'customs_declaration' THEN x.declaration_stage END,
         lease_by = NULL, lease_until = NULL
   WHERE x.id = f.id RETURNING * INTO f;
  IF f.group_id IS NOT NULL THEN PERFORM app.archive_touch(f.group_id); END IF;
  RETURN app.archive_file_json(f);
END $$;

-- archive_hide_file(p_file, p_reason) — a writer: the file leaves its group (hidden, never deleted; the object stays) → file
CREATE OR REPLACE FUNCTION public.archive_hide_file(p_file uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files; v_from uuid;
  v_why text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '');
BEGIN
  f := app.archive_file_lock(p_file, true);
  IF v_why IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_why) > 300 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF f.hidden_at IS NOT NULL THEN RETURN app.archive_file_json(f); END IF;
  v_from := f.group_id;
  UPDATE public.archive_files x SET hidden_at = now(), hidden_by = auth.uid(), hidden_reason = v_why, state = 'hidden',
         group_id = NULL, group_pinned = false, lease_by = NULL, lease_until = NULL
   WHERE x.id = f.id RETURNING * INTO f;
  IF v_from IS NOT NULL THEN PERFORM app.archive_touch(v_from); END IF;
  RETURN app.archive_file_json(f);
END $$;

-- archive_retry_file(p_file) — a writer: a failed file goes back to the queue → file
CREATE OR REPLACE FUNCTION public.archive_retry_file(p_file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files;
BEGIN
  f := app.archive_file_lock(p_file, true);
  IF f.state <> 'failed' THEN PERFORM app.fail('MRS_INVALID', 'file_state'); END IF;
  UPDATE public.archive_files x SET state = 'queued', last_error = NULL WHERE x.id = f.id RETURNING * INTO f;
  IF f.group_id IS NOT NULL THEN PERFORM app.archive_eval_save(f.group_id); END IF;
  RETURN app.archive_file_json(f);
END $$;

-- archive_approve_eir(p_group, {version, file_id, container_no, returned_at (date AND time), depot}) — a transport writer of the
-- branch approves an empty-return receipt of the group (written to the container only by archive_approve, as this staff
-- member); container_no null removes the entry → group row
CREATE OR REPLACE FUNCTION public.archive_approve_eir(p_group uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); g public.archive_groups; v_file uuid; v_ctr text; v_at timestamptz; v_raw text;
  v_depot text; v_list jsonb;
BEGIN
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','file_id','container_no','returned_at','depot']);
  g := app.archive_group_lock(p_group, p -> 'version');
  IF NOT app.has_branch_role(g.org_id, g.branch_id, app.transport_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  v_file := app.puuid(p, 'file_id');
  IF v_file IS NULL OR NOT EXISTS (SELECT 1 FROM public.archive_files f WHERE f.id = v_file AND f.group_id = g.id AND f.hidden_at IS NULL) THEN
    PERFORM app.fail('MRS_INVALID', 'file_id');
  END IF;
  v_list := CASE WHEN jsonb_typeof(g.choices -> 'eir') = 'array' THEN g.choices -> 'eir' ELSE '[]'::jsonb END;
  v_ctr := app.rpt_norm_container(app.ptext(p, 'container_no', 20));
  IF v_ctr IS NULL THEN
    v_list := coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_list) x WHERE x ->> 'file_id' <> v_file::text), '[]'::jsonb);
  ELSE
    IF v_ctr !~ '^[A-Z]{4}[0-9]{7}$' THEN PERFORM app.fail('MRS_INVALID', 'container_no'); END IF;
    v_raw := app.ptext(p, 'returned_at', 40, true);
    IF v_raw !~ '\d{2}:\d{2}' THEN PERFORM app.fail('MRS_DATETIME_REQUIRED', 'returned_at'); END IF;
    v_at := app.archive_ts(v_raw);
    IF v_at IS NULL OR v_at > now() + interval '1 day' THEN PERFORM app.fail('MRS_INVALID', 'returned_at'); END IF;
    v_depot := app.ptext(p, 'depot', 120, true);
    v_list := coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(v_list) x WHERE app.rpt_norm_container(x ->> 'container_no') <> v_ctr), '[]'::jsonb)
              || jsonb_build_array(jsonb_build_object('file_id', v_file, 'container_no', v_ctr, 'returned_at', v_at, 'depot', v_depot,
                                                      'by', auth.uid(), 'at', now()));
  END IF;
  UPDATE public.archive_groups x SET choices = x.choices || jsonb_build_object('eir', v_list) WHERE x.id = g.id;
  g := app.archive_touch(g.id);
  RETURN app.archive_group_row(g);
END $$;

-- the documents rows of a group's live files on a transaction, at their staged paths (no bytes copied; internal; confirmed by
-- the approving staff member) → the number of rows written
CREATE OR REPLACE FUNCTION app.archive_documents(p_group uuid, p_tx uuid) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f public.archive_files; v_n int := 0;
BEGIN
  FOR f IN SELECT * FROM public.archive_files x WHERE x.group_id = p_group AND x.hidden_at IS NULL AND x.dup_of IS NULL
              AND x.stored_at IS NOT NULL AND x.document_id IS NULL ORDER BY x.created_at, x.id FOR UPDATE LOOP
    INSERT INTO public.documents (id, org_id, transaction_id, kind, classification, classification_status, classified_by, classified_at,
                                  storage_bucket, storage_path, sha256, original_name, mime_type, size_bytes, source, source_ref,
                                  visibility, uploaded_by)
    VALUES (f.id, f.org_id, p_tx, coalesce(f.kind, 'other'), coalesce(f.kind, 'other'), 'confirmed', auth.uid(), now(),
            'documents', f.storage_path, f.sha256, f.name, f.mime, f.size_bytes, 'import', 'arc:' || f.id::text, 'internal', auth.uid());
    UPDATE public.archive_files x SET document_id = f.id WHERE x.id = f.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- the readings of a group's files are linked to their documents (after the declaration / appointment steps took theirs)
CREATE OR REPLACE FUNCTION app.archive_link_readings(p_group uuid, p_tx uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.document_extractions e SET transaction_id = p_tx, document_id = f.document_id
    FROM public.archive_files f
   WHERE f.group_id = p_group AND f.document_id IS NOT NULL AND e.id = f.extraction_id AND e.document_id IS NULL
     AND e.voided_at IS NULL AND (e.transaction_id IS NULL OR e.transaction_id = p_tx);
END $$;

-- archive_resolve_duplicate(p_group, {version, action skip|attach|not_duplicate, transaction_id? (attach: one of the
-- transactions found)}) — a writer: skip → the group is skipped (files kept); attach → the files become documents of the
-- existing transaction (no stage written); not_duplicate → the transactions found are recorded as another shipment (choices,
-- by / at) and no longer block → group row
CREATE OR REPLACE FUNCTION public.archive_resolve_duplicate(p_group uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); g public.archive_groups; v_act text; v_tx public.transactions; v jsonb;
BEGIN
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','action','transaction_id']);
  g := app.archive_group_lock(p_group, p -> 'version');
  v_act := app.ptext(p, 'action', 20, true);
  IF v_act = 'skip' THEN
    UPDATE public.archive_groups x SET status = 'skipped', skipped_at = now(), skipped_by = auth.uid(), skipped_reason = 'duplicate',
           version = x.version + 1 WHERE x.id = g.id RETURNING * INTO g;
  ELSIF v_act = 'not_duplicate' THEN
    v := app.archive_eval(g.id);
    IF jsonb_array_length(coalesce(v #> '{plan,duplicates}', '[]'::jsonb)) = 0 THEN PERFORM app.fail('MRS_INVALID', 'action'); END IF;
    UPDATE public.archive_groups x SET choices = x.choices || jsonb_build_object('not_duplicate', jsonb_build_object(
             'transaction_ids', coalesce((SELECT jsonb_agg(DISTINCT y) FROM (
                 SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(x.choices #> '{not_duplicate,transaction_ids}') = 'array'
                                                       THEN x.choices #> '{not_duplicate,transaction_ids}' ELSE '[]'::jsonb END) y
                 UNION SELECT z ->> 'transaction_id' FROM jsonb_array_elements(v #> '{plan,duplicates}') z) q), '[]'::jsonb),
             'by', auth.uid(), 'at', now()))
     WHERE x.id = g.id;
    g := app.archive_touch(g.id);
  ELSIF v_act = 'attach' THEN
    v := app.archive_eval(g.id);
    IF app.puuid(p, 'transaction_id') IS NULL
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v #> '{plan,duplicates}') x WHERE x ->> 'transaction_id' = app.puuid(p, 'transaction_id')::text) THEN
      PERFORM app.fail('MRS_INVALID', 'transaction_id');
    END IF;
    v_tx := app.g3_lock_tx(app.puuid(p, 'transaction_id'), app.ops_writer_roles());
    IF v_tx.org_id <> g.org_id THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
    PERFORM set_config('marsa.tx_archive', 'on', true);
    PERFORM app.archive_documents(g.id, v_tx.id);
    PERFORM app.archive_link_readings(g.id, v_tx.id);
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
    VALUES (g.org_id, v_tx.id, 'note', false, auth.uid(), jsonb_build_object('op', 'archive_attached', 'group_id', g.id, 'batch_id', g.batch_id));
    PERFORM set_config('marsa.tx_archive', '', true);
    UPDATE public.archive_groups x SET status = 'attached', transaction_id = v_tx.id, version = x.version + 1 WHERE x.id = g.id RETURNING * INTO g;
  ELSE
    PERFORM app.fail('MRS_INVALID', 'action');
  END IF;
  RETURN app.archive_group_row(g);
END $$;

-- archive_skip_group(p_group, p_reason) — a writer: the group is skipped (hidden; its files kept) → group row
CREATE OR REPLACE FUNCTION public.archive_skip_group(p_group uuid, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE g public.archive_groups;
  v_why text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]', '', 'g')), '');
BEGIN
  g := app.archive_group_lock(p_group, NULL);
  IF v_why IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_why) > 300 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF v_why = 'merged' THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  UPDATE public.archive_groups x SET status = 'skipped', skipped_at = now(), skipped_by = auth.uid(), skipped_reason = v_why,
         version = x.version + 1 WHERE x.id = g.id RETURNING * INTO g;
  RETURN app.archive_group_row(g);
END $$;

-- archive_approve(p_group, {version, confirm: true, idempotencyKey?}) — «اعتماد المعاملة كمنتهية»: an ops writer of the branch
-- (the sequence in the header) → {transaction_id, ref, group, opening, steps, events_n, documents_n, appointments, eir, final_status}
CREATE OR REPLACE FUNCTION public.archive_approve(p_group uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb); g public.archive_groups; b public.archive_batches; v_key uuid; v_replay jsonb; v jsonb;
  pl jsonb; v_client public.clients; db jsonb; f record; v_m jsonb; v_draft jsonb; v_ver int; v_draft_res jsonb; v_tx public.transactions;
  v_cd public.archive_files; v_rv jsonb; v_decl_res jsonb := NULL; v_cards jsonb := '[]'::jsonb; v_appt jsonb := NULL; v_ad jsonb;
  v_docs int; v_eir jsonb := '[]'::jsonb; x jsonb; v_doc uuid; v_proof jsonb; v_ctr uuid; v_final text; v_prev text := NULL;
  v_last timestamptz; st jsonb; v_to text; v_n int := 0; v_open jsonb := NULL; v_state text; v_msg text; v_res jsonb; v_ctrs jsonb;
  v_dpay jsonb; v_cde public.document_extractions; v_ddr jsonb; v_appt_failed boolean := false; v_inv_term text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['version','confirm','idempotencyKey']);
  g := app.archive_group_lock(p_group, NULL, false);
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('archive_approve', v_key, jsonb_build_object('group', g.id, 'p', p - 'idempotencyKey'), g.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF g.status = 'approved' THEN PERFORM app.fail('MRS_ARCHIVE_GROUP_FROZEN', 'approved'); END IF;
  IF g.status IN ('attached','skipped') THEN PERFORM app.fail('MRS_ARCHIVE_GROUP_FROZEN', g.status); END IF;
  IF jsonb_typeof(p -> 'version') IS DISTINCT FROM 'number' THEN PERFORM app.fail('MRS_REQUIRED', 'version'); END IF;
  IF (p ->> 'version')::numeric <> g.version THEN PERFORM app.fail('MRS_ARCHIVE_STALE'); END IF;
  IF NOT coalesce(app.pbool(p, 'confirm'), false) THEN PERFORM app.fail('MRS_CONFIRM_REQUIRED'); END IF;
  SELECT * INTO b FROM public.archive_batches y WHERE y.id = g.batch_id;
  v := app.archive_eval(g.id);
  pl := v -> 'plan';
  IF (v -> 'blocking') ? 'reading' THEN PERFORM app.fail('MRS_ARCHIVE_READING'); END IF;
  IF (v -> 'blocking') ? 'red' OR (v -> 'blocking') ? 'duplicate' THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'conflict'); END IF;
  IF (v -> 'blocking') ? 'client' THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'client'); END IF;
  IF (v -> 'blocking') ? 'bl_number' THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'bl_number'); END IF;
  IF (v -> 'blocking') ? 'containers' THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'containers'); END IF;
  IF (v -> 'blocking') ? 'declaration_bl' THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'declaration_bl'); END IF;
  -- an approved empty return is verified as the approving staff member: a transport writer (archive_get_group says so first)
  IF jsonb_array_length(coalesce(pl -> 'eir', '[]'::jsonb)) > 0 AND NOT app.has_branch_role(g.org_id, g.branch_id, app.transport_writer_roles()) THEN
    PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'eir_role');
  END IF;
  SELECT * INTO v_client FROM public.clients c WHERE c.id = (pl #>> '{client,chosen}')::uuid AND c.org_id = g.org_id;
  IF v_client.id IS NULL THEN PERFORM app.fail('MRS_ARCHIVE_BLOCKED', 'client'); END IF;
  IF b.is_trial AND v_client.name_ar NOT LIKE 'تجريبي — %' THEN PERFORM app.fail('MRS_ARCHIVE_TRIAL_CLIENT'); END IF;

  PERFORM set_config('marsa.tx_archive', 'on', true);
  -- the document batch: the B/L (one), invoices / packing lists (≤ 10 each); the merged draft + the staff choices
  db := public.create_doc_batch(g.org_id, jsonb_build_object('branch_id', g.branch_id, 'note', left('archive ' || g.id::text, 1000)));
  FOR f IN SELECT x.id, x.kind, x.extraction_id, x.created_at FROM public.archive_files x
            WHERE x.group_id = g.id AND x.hidden_at IS NULL AND x.dup_of IS NULL AND x.state IN ('read','reused')
              AND x.kind IN ('bill_of_lading','commercial_invoice','packing_list') AND x.extraction_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM public.document_extractions e WHERE e.id = x.extraction_id AND e.voided_at IS NULL AND e.doc_type = x.kind)
            ORDER BY array_position(ARRAY['bill_of_lading','commercial_invoice','packing_list'], x.kind), x.created_at, x.id LOOP
    CONTINUE WHEN f.kind = 'bill_of_lading' AND EXISTS (SELECT 1 FROM public.doc_batch_documents d WHERE d.batch_id = (db ->> 'id')::uuid
                                                          AND d.slot = 'bill_of_lading' AND d.detached_at IS NULL);
    CONTINUE WHEN (SELECT count(*) FROM public.doc_batch_documents d WHERE d.batch_id = (db ->> 'id')::uuid AND d.slot = f.kind AND d.detached_at IS NULL) >= 10;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.doc_batch_documents d JOIN public.document_extractions e ON e.id = d.extraction_id
                           WHERE d.batch_id = (db ->> 'id')::uuid AND d.detached_at IS NULL
                             AND e.source_sha256 = (SELECT y.source_sha256 FROM public.document_extractions y WHERE y.id = f.extraction_id));
    PERFORM public.attach_doc_batch_document((db ->> 'id')::uuid, jsonb_build_object('extraction_id', f.extraction_id, 'slot', f.kind));
  END LOOP;
  v_m := app.doc_batch_merge((db ->> 'id')::uuid);
  v_draft := coalesce(nullif(v_m -> 'draft', 'null'::jsonb), '{}'::jsonb);
  v_draft := jsonb_set(v_draft, '{shipment}', coalesce(nullif(v_draft -> 'shipment', 'null'::jsonb), '{}'::jsonb)
                                              || jsonb_build_object('bl_number', pl ->> 'bl_number'));
  IF jsonb_array_length(coalesce(nullif(v_draft #> '{shipment,containers}', 'null'::jsonb), '[]'::jsonb)) = 0
     AND jsonb_array_length(coalesce(pl -> 'containers', '[]'::jsonb)) > 0 AND pl ->> 'cargo_unit_type' <> 'roro' THEN
    v_ctrs := (SELECT jsonb_agg(jsonb_build_object('container_number', c)) FROM jsonb_array_elements_text(pl -> 'containers') c);
    v_draft := jsonb_set(v_draft, '{shipment,containers}', v_ctrs);
  END IF;
  -- the staff choices on the draft invoice (also when the merged draft lacks the key); an invoice type that is a delivery
  -- term is the invoice's incoterms; a document type word (COMMERCIAL / PROFORMA) has no field and stays in the group choices
  IF jsonb_typeof(v_draft -> 'invoice') IS DISTINCT FROM 'object' THEN v_draft := v_draft || '{"invoice":{}}'::jsonb; END IF;
  FOR x IN SELECT jsonb_build_object('k', k, 'v', g.choices -> k ->> 'value') FROM unnest(ARRAY['invoice_number','currency','total']) k
            WHERE g.choices -> k ->> 'value' IS NOT NULL LOOP
    CONTINUE WHEN x ->> 'k' = 'total' AND app.doc_num(to_jsonb(x ->> 'v')) IS NULL;
    v_draft := jsonb_set(v_draft, ARRAY['invoice', x ->> 'k'], CASE WHEN x ->> 'k' = 'total' THEN to_jsonb(app.doc_num(to_jsonb(x ->> 'v')))
                                                                    WHEN x ->> 'k' = 'currency' THEN to_jsonb(upper(left(x ->> 'v', 10)))
                                                                    ELSE to_jsonb(left(x ->> 'v', 120)) END);
  END LOOP;
  v_inv_term := app.archive_inv_term(g.choices #>> '{invoice_type,value}');
  IF v_inv_term IS NOT NULL THEN
    v_draft := jsonb_set(v_draft, '{invoice,incoterms}', to_jsonb(left(g.choices #>> '{invoice_type,value}', 120)));
  END IF;
  IF v_draft -> 'invoice' = '{}'::jsonb THEN v_draft := v_draft - 'invoice'; END IF;
  SELECT y.version INTO v_ver FROM public.doc_batches y WHERE y.id = (db ->> 'id')::uuid;
  db := public.save_doc_batch_draft((db ->> 'id')::uuid, jsonb_build_object('version', v_ver, 'draft', v_draft, 'client_id', v_client.id));
  -- the transaction (born a draft; is_archive through marsa.tx_archive)
  v_draft_res := public.create_draft_transaction((db ->> 'id')::uuid, jsonb_strip_nulls(jsonb_build_object(
    'version', (db ->> 'version')::int,
    'new_transaction', jsonb_build_object('client_id', v_client.id, 'operation', pl ->> 'operation', 'mode', pl ->> 'mode'),
    'cargo_unit_type', pl ->> 'cargo_unit_type', 'confirm_client', true,
    'idempotencyKey', CASE WHEN v_key IS NULL THEN NULL ELSE md5('archive_approve:' || v_key::text)::uuid::text END)));
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = (v_draft_res ->> 'transaction_id')::uuid FOR UPDATE;
  IF v_tx.id IS NULL OR NOT v_tx.is_archive THEN PERFORM app.fail('MRS_INVALID', 'transaction_id'); END IF;

  -- every live file becomes a document of the transaction at its staged path
  v_docs := app.archive_documents(g.id, v_tx.id);

  -- the prepared declaration (approve_declaration_extraction) with the staff choices: the declaration number, the containers
  -- of the transaction when the reading has none (none for Ro-Ro), the Gregorian date from the Hijri one when only that was
  -- read; the B/L mismatch confirmed only by a staff choice or the Jeddah correction (archive_eval: confirm_bl). A declaration
  -- the plan says is incomplete is not recorded (its file stays a document); a refusal never undoes the approval — both are
  -- reported in the result (declaration.status skipped | failed) for the screen to show.
  v_cd := app.archive_cd_file(g.id);
  IF v_cd.id IS NOT NULL AND jsonb_array_length(coalesce(pl -> 'declaration_missing', '[]'::jsonb)) > 0 THEN
    v_decl_res := jsonb_build_object('status', 'skipped', 'missing', pl -> 'declaration_missing');
  ELSIF v_cd.id IS NOT NULL THEN
    v_cde := app.archive_ext(v_cd);
    v_ddr := app.decl_draft_of(v_cde);
    v_dpay := jsonb_build_object('confirm_bl_mismatch', CASE WHEN coalesce((pl ->> 'confirm_bl')::boolean, false) THEN true END,
      'declaration_no', CASE WHEN g.choices #>> '{declaration_number,value}' IS NOT NULL THEN left(g.choices #>> '{declaration_number,value}', 60) END,
      'declaration_date', CASE WHEN v_ddr ->> 'declaration_date' IS NULL THEN app.decl_try_date(v_ddr ->> 'date_from_hijri')::text END,
      'containers', CASE WHEN pl ->> 'cargo_unit_type' = 'roro' AND jsonb_array_length(coalesce(v_ddr -> 'containers', '[]'::jsonb)) > 0 THEN '[]'::jsonb
                         WHEN pl ->> 'cargo_unit_type' <> 'roro' AND jsonb_array_length(coalesce(v_ddr -> 'containers', '[]'::jsonb)) = 0
                           THEN (SELECT jsonb_agg(jsonb_build_object('container_number', c)) FROM jsonb_array_elements_text(pl -> 'containers') c) END);
    BEGIN
      v_rv := public.get_declaration_review(v_cd.extraction_id, v_tx.id);
      PERFORM public.approve_declaration_extraction(v_cd.extraction_id, v_tx.id, jsonb_strip_nulls(v_dpay || jsonb_build_object('version', v_rv ->> 'version')));
      v_decl_res := jsonb_build_object('status', 'approved');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_decl_res := jsonb_build_object('status', 'failed', 'code', CASE WHEN v_msg ~ '^MRS_[A-Z_]+$' THEN v_msg ELSE 'MRS_INVALID' END);
    END;
  END IF;

  -- the appointment cards (each card on its own: a refused card never undoes the approval)
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('source_sha256', x.sha256, 'file_name', left(x.name, 255), 'file_size', x.size_bytes,
           'media_type', x.mime, 'extraction_id', x.extraction_id, 'document_id', x.document_id,
           'reading', jsonb_build_object('appointment', coalesce(e.ai_detail -> 'appointment', '{}'::jsonb))))
           ORDER BY x.created_at, x.id), '[]'::jsonb)
    INTO v_cards
    FROM public.archive_files x JOIN public.document_extractions e ON e.id = x.extraction_id AND e.voided_at IS NULL AND e.doc_type = 'appointment'
   WHERE x.group_id = g.id AND x.hidden_at IS NULL AND x.dup_of IS NULL AND x.kind = 'appointment';
  IF jsonb_array_length(v_cards) > 0 THEN
    BEGIN
      v_ad := public.save_appointment_draft(v_tx.id, jsonb_build_object('cards', v_cards));
      v_appt := public.approve_appointment_draft((v_ad ->> 'id')::uuid, '{}'::jsonb);
      v_appt := jsonb_build_object('status', v_appt ->> 'status', 'counts', v_appt -> 'counts');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_appt := jsonb_build_object('status', 'failed', 'code', CASE WHEN v_msg ~ '^MRS_[A-Z_]+$' THEN v_msg ELSE 'MRS_INVALID' END);
      v_appt_failed := true;
    END;
  END IF;

  -- the empty returns staff approved in the group (create + verify the proof, as this staff member)
  FOR x IN SELECT y FROM jsonb_array_elements(coalesce(pl -> 'eir', '[]'::jsonb)) y LOOP
    SELECT c.id INTO v_ctr FROM public.containers c WHERE c.transaction_id = v_tx.id AND c.container_no = x ->> 'container_no';
    CONTINUE WHEN v_ctr IS NULL;
    SELECT d.id INTO v_doc FROM public.documents d WHERE d.id = (x ->> 'file_id')::uuid AND d.transaction_id = v_tx.id;
    CONTINUE WHEN v_doc IS NULL;
    v_proof := public.create_empty_return_proof(v_tx.id, jsonb_build_object('document_id', v_doc, 'source', 'manual', 'container_id', v_ctr,
                 'delivered_at', x ->> 'returned_at', 'depot', x ->> 'depot'));
    v_proof := public.verify_empty_return_proof((v_proof ->> 'id')::uuid, jsonb_build_object('container_id', v_ctr,
                 'delivered_at', x ->> 'returned_at', 'depot', x ->> 'depot'));
    v_eir := v_eir || jsonb_build_array(jsonb_build_object('container_no', x ->> 'container_no', 'proof_id', v_proof -> 'id'));
  END LOOP;

  PERFORM app.archive_link_readings(g.id, v_tx.id);

  -- the stage at the document dates (back-dated events; nothing invented)
  -- an appointment that could not be recorded: no step from it (the stage stops at the last step a recorded document dates)
  v_final := pl ->> 'final_status';
  FOR st IN SELECT y FROM jsonb_array_elements(pl -> 'steps') y WHERE y ->> 'date' IS NOT NULL ORDER BY (y ->> 'sort_order')::int LOOP
    v_to := st -> 'internal_codes' ->> 0;
    CONTINUE WHEN v_to IS NULL OR v_to IN ('under_billing','billed','collection','closed');
    CONTINUE WHEN v_appt_failed AND st #>> '{basis,kind}' = 'appointment';
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, created_at, payload)
    VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_prev, v_to, false, auth.uid(), (st ->> 'date')::timestamptz,
            jsonb_build_object('op', 'archive_step', 'group_id', g.id, 'step', st ->> 'code', 'file_id', st #> '{basis,file_id}',
                               'kind', st #>> '{basis,kind}', 'basis', 'document'));
    v_n := v_n + 1; v_prev := v_to; v_last := (st ->> 'date')::timestamptz;
  END LOOP;
  -- after the appointment, the empty-return stage when it is the final one (dated by the appointment); every container
  -- verified (or Ro-Ro) → operationally complete at the last document date
  IF v_appt_failed THEN
    v_final := coalesce(v_prev, 'new');
  END IF;
  IF v_final IN ('empty_return','operationally_complete') AND v_prev IN ('appointment','transport') AND v_last IS NOT NULL THEN
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, created_at, payload)
    VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_prev, 'empty_return', false, auth.uid(), v_last,
            jsonb_build_object('op', 'archive_step', 'group_id', g.id, 'basis', 'document'));
    v_n := v_n + 1; v_prev := 'empty_return';
  END IF;
  IF v_final = 'operationally_complete' AND v_prev IS DISTINCT FROM 'operationally_complete' AND v_last IS NOT NULL THEN
    INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, actor, created_at, payload)
    VALUES (v_tx.org_id, v_tx.id, 'operational_status', v_prev, 'operationally_complete', false, auth.uid(), v_last,
            jsonb_build_object('op', 'archive_step', 'group_id', g.id, 'basis', 'document'));
    v_n := v_n + 1; v_prev := 'operationally_complete';
  END IF;
  UPDATE public.transactions t SET operational_status = v_final, status_changed_at = coalesce(v_last, t.status_changed_at),
         is_draft = false, approved_at = now(), approved_by = auth.uid(), approval_note = 'archive'
   WHERE t.id = v_tx.id RETURNING * INTO v_tx;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (v_tx.org_id, v_tx.id, 'note', false, auth.uid(), jsonb_build_object('op', 'archive_approved', 'group_id', g.id, 'batch_id', b.id,
          'trial', b.is_trial, 'final_status', v_final));
  PERFORM set_config('marsa.tx_archive', '', true);

  -- the accounting search (never for a trial batch; an error never undoes the approval)
  IF NOT b.is_trial AND coalesce((SELECT c.opening_mode FROM public.daftra_connections c WHERE c.org_id = v_tx.org_id), 'off') <> 'off' THEN
    BEGIN
      v_open := app.daftra_opening_try(v_tx.id, 'archive_finish');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      BEGIN
        PERFORM app.daftra_review_open(v_tx.org_id, v_tx.id, NULL, 'opening_blocked',
          jsonb_build_object('reason', 'error', 'code', CASE WHEN v_state IN ('40P01','40001','55P03') THEN 'busy' ELSE left(app.bill_scrub_text(v_msg), 60) END,
                             'source', 'archive_finish', 'at', now()));
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
      v_open := jsonb_build_object('status', 'error');
    END;
  ELSE
    v_open := jsonb_build_object('status', CASE WHEN b.is_trial THEN 'trial' ELSE 'disabled' END);
  END IF;

  UPDATE public.archive_groups y SET status = 'approved', transaction_id = v_tx.id, doc_batch_id = (db ->> 'id')::uuid,
         approved_by = auth.uid(), approved_at = now(), client_id = v_client.id, issues = v -> 'issues', plan = pl, version = y.version + 1
   WHERE y.id = g.id RETURNING * INTO g;
  v_res := jsonb_build_object('transaction_id', v_tx.id, 'ref', v_tx.ref, 'final_status', v_final, 'group', app.archive_group_row(g),
    'opening', v_open, 'steps', pl -> 'steps', 'events_n', v_n, 'documents_n', v_docs,
    'declaration', v_decl_res, 'appointments', v_appt, 'eir', v_eir,
    'invoice_type_kept', CASE WHEN g.choices #>> '{invoice_type,value}' IS NOT NULL AND v_inv_term IS NULL THEN g.choices #>> '{invoice_type,value}' END);
  RETURN app.idem_finish('archive_approve', v_key, v_res);
END $$;

-- platform_ai_boost(p_org, {daily_extra 0..5000, budget_extra_usd 0..500, until (≤ today + 30; null clears), reason}) — a
-- platform admin raises an org's reading quota for a while (audited) → {org_id, boost, daily_cap_effective}
CREATE OR REPLACE FUNCTION public.platform_ai_boost(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_daily numeric; v_budget numeric; v_until date; v_reason text; s0 app.ai_settings; s app.ai_settings;
  v_today date := (now() AT TIME ZONE 'Asia/Riyadh')::date;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF NOT app.is_platform_admin() THEN PERFORM app.fail('MRS_FORBIDDEN', 'platform'); END IF;
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = p_org) THEN PERFORM app.fail('MRS_NOT_FOUND', 'org'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['daily_extra','budget_extra_usd','until','reason']);
  v_until := app.pdate(p, 'until');
  IF v_until IS NOT NULL THEN
    v_daily := coalesce(app.pnum(p, 'daily_extra', 5000), 0);
    v_budget := coalesce(app.pnum(p, 'budget_extra_usd', 500), 0);
    IF v_daily < 0 OR v_daily <> trunc(v_daily) THEN PERFORM app.fail('MRS_INVALID', 'daily_extra'); END IF;
    IF v_budget < 0 THEN PERFORM app.fail('MRS_INVALID', 'budget_extra_usd'); END IF;
    IF v_until < v_today OR v_until > v_today + 30 THEN PERFORM app.fail('MRS_INVALID', 'until'); END IF;
    v_reason := app.ptext(p, 'reason', 300);
    IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  END IF;
  SELECT * INTO s0 FROM app.ai_settings x WHERE x.org_id = p_org FOR UPDATE;
  INSERT INTO app.ai_settings AS x (org_id, boost_daily, boost_budget_usd, boost_until, boost_reason, boost_by, boost_at)
  VALUES (p_org, v_daily::int, round(v_budget, 2), v_until, v_reason, auth.uid(), now())
  ON CONFLICT (org_id) DO UPDATE SET boost_daily = EXCLUDED.boost_daily, boost_budget_usd = EXCLUDED.boost_budget_usd,
    boost_until = EXCLUDED.boost_until, boost_reason = EXCLUDED.boost_reason, boost_by = EXCLUDED.boost_by, boost_at = EXCLUDED.boost_at
  RETURNING * INTO s;
  INSERT INTO public.audit_log (org_id, table_name, row_id, action, changed_fields, old_data, new_data, actor, actor_role)
  VALUES (p_org, 'ai_settings', p_org::text, CASE WHEN s0.org_id IS NULL THEN 'INSERT' ELSE 'UPDATE' END,
          ARRAY['boost_budget_usd','boost_daily','boost_reason','boost_until'],
          CASE WHEN s0.org_id IS NOT NULL THEN jsonb_build_object('boost_daily', s0.boost_daily, 'boost_budget_usd', s0.boost_budget_usd,
                                                                 'boost_until', s0.boost_until, 'boost_reason', s0.boost_reason) END,
          jsonb_build_object('boost_daily', s.boost_daily, 'boost_budget_usd', s.boost_budget_usd, 'boost_until', s.boost_until,
                             'boost_reason', s.boost_reason), auth.uid(), auth.jwt() ->> 'role');
  RETURN jsonb_build_object('org_id', p_org,
    'boost', CASE WHEN app.ai_boost_on(s) THEN jsonb_build_object('daily', coalesce(s.boost_daily, 0), 'budget_usd', coalesce(s.boost_budget_usd, 0),
                                                                  'until', s.boost_until, 'reason', s.boost_reason) END,
    'daily_cap_effective', s.daily_request_cap + app.ai_boost_daily(s));
END $$;

-- ---------------------------------------------------------------------
-- 7. privileges
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION app.archive_read_kinds(), app.archive_code_ok(text, text), app.tg_archive_codes(), app.ai_boost_on(app.ai_settings),
  app.ai_boost_daily(app.ai_settings), app.ai_boost_budget(app.ai_settings), app.ai_daily_remaining(uuid), app.archive_entry_kinds(text),
  app.archive_steps(uuid, text, text, text, text), app.archive_ts(text), app.archive_ext(public.archive_files),
  app.archive_file_numbers(public.archive_files), app.archive_doc_date(public.archive_files), app.archive_client_resolve(uuid, text, text[]),
  app.archive_dups(uuid, text[], text[], text[], uuid), app.archive_val_key(text, text), app.archive_bl_unreverse(text, text),
  app.archive_eval(uuid), app.archive_eval_save(uuid), app.archive_regroup(uuid), app.archive_file_json(public.archive_files),
  app.archive_progress_json(uuid), app.archive_batch_json(public.archive_batches, boolean), app.archive_group_row(public.archive_groups),
  app.archive_batch_lock(uuid, boolean), app.archive_group_lock(uuid, jsonb, boolean), app.archive_file_lock(uuid, boolean),
  app.archive_touch(uuid), app.archive_safe_name(text), app.archive_documents(uuid, uuid), app.archive_link_readings(uuid, uuid),
  app.archive_inv_term(text), app.archive_inv_key(text), app.archive_cd_file(uuid), app.archive_storage_room(uuid, bigint),
  app.ai_budget_left(uuid), app.archive_reading_stage(jsonb), app.tg_documents_archive_guard()
FROM PUBLIC, anon, authenticated, service_role;
-- CREATE OR REPLACE keeps the re-created functions' privileges; restated for the conversion list
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.archive_create_batch(uuid, jsonb), public.archive_list_batches(uuid, jsonb),
  public.archive_register_files(uuid, jsonb), public.archive_mark_stored(uuid), public.archive_claim(uuid, jsonb),
  public.archive_file_result(uuid, jsonb), public.archive_pause(uuid), public.archive_resume(uuid), public.archive_close(uuid),
  public.archive_regroup(uuid), public.archive_progress(uuid), public.archive_list_groups(uuid, jsonb), public.archive_get_group(uuid),
  public.archive_choose(uuid, jsonb), public.archive_set_client(uuid, jsonb), public.archive_move_file(uuid, jsonb),
  public.archive_set_kind(uuid, text), public.archive_hide_file(uuid, text), public.archive_retry_file(uuid),
  public.archive_approve_eir(uuid, jsonb), public.archive_resolve_duplicate(uuid, jsonb), public.archive_skip_group(uuid, text),
  public.archive_approve(uuid, jsonb), public.platform_ai_boost(uuid, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.archive_create_batch(uuid, jsonb), public.archive_list_batches(uuid, jsonb),
  public.archive_register_files(uuid, jsonb), public.archive_mark_stored(uuid), public.archive_claim(uuid, jsonb),
  public.archive_file_result(uuid, jsonb), public.archive_pause(uuid), public.archive_resume(uuid), public.archive_close(uuid),
  public.archive_regroup(uuid), public.archive_progress(uuid), public.archive_list_groups(uuid, jsonb), public.archive_get_group(uuid),
  public.archive_choose(uuid, jsonb), public.archive_set_client(uuid, jsonb), public.archive_move_file(uuid, jsonb),
  public.archive_set_kind(uuid, text), public.archive_hide_file(uuid, text), public.archive_retry_file(uuid),
  public.archive_approve_eir(uuid, jsonb), public.archive_resolve_duplicate(uuid, jsonb), public.archive_skip_group(uuid, text),
  public.archive_approve(uuid, jsonb), public.platform_ai_boost(uuid, jsonb)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261220000100', 'tx_archive_entry')
ON CONFLICT (version) DO NOTHING;
