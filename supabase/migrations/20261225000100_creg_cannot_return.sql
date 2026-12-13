-- =====================================================================
-- 20261225000100_creg_cannot_return — owner ج8 phase 3 (new-tx-flow-redesign-2026-12-01.md §ج8 item 3 + «قواعد»): «تعذّر الرد»
-- per container (a dated period with its evidence), ready-made message texts the staff copy and send themselves, and the change
-- of the return place that keeps BOTH instructions (+ the extra trip's invoice reference).
--   1. settings (status_labels; checked by triggers / RPCs against these rows, never by CHECK lists):
--        cannot_return_reason (yard_full, yard_refused, no_appointment, system_down, other) · return_change_reason (agent_instruction,
--        yard_full, client_request, other) · creg_msg_template (agent_opening, agent_cannot_return, agent_billing,
--        client_carrier_pre_delivery, shift_handover) · creg_action (message_sent, agent_answer, note).
--   2. public.container_cannot_return — one row per period (many per container, at most ONE open per container): the reason,
--        when the empty was ready (+ document), started_at (required), ended_at (NULL = still open; never before the start), the
--        evidence files at the start (≥ 1 document of the same transaction: a dated screenshot, the yard's refusal …) and at the
--        end, a note, the circular reference (free text, no number from the study), who opened / closed it. Periods of one
--        container never overlap. A returned / waived container cannot open one. Nothing closes a period by itself: staff
--        press «انتهى التعذّر». Staff of the branch read (never a portal client); written only by the RPCs; audited.
--   3. public.container_return_changes — the history of the return place: the previous yard / location / instruction
--        document AND the new ones, the reason, a note, the extra trip's invoice reference (text; the money is phase 5).
--        change_container_return_yard writes the row, then calls the existing public.set_container_return (its checks and its
--        'return_plan' event stay as they are).
--   4. message texts (the 20261128000100 extension-template pattern, generalised): app.creg_builtin_templates() (neutral Arabic
--        + English text per code; no agent / line name), app.creg_placeholders(), the org override in
--        organizations.settings.creg_templates.<code> {subject, body} (public.set_creg_template: the org owner + reason;
--        {} / null = back to the built-in text; an unknown {{placeholder}} → MRS_INVALID placeholder), public.get_creg_templates,
--        public.creg_render_message (staff: renders a DRAFT {subject, body, to_suggested}; stores nothing, sends nothing).
--        The extension-request template (return_extension_template) is not touched.
--   5. public.container_followups — the follow-up log of a container (used by phases 3–5): the user's statement «تم الإرسال»
--        (log_container_message_sent: the program sent nothing), the agent's answer (record_agent_answer), a note. Append-only.
--   6. closing rule (the existing guard stays: containers_verified_chk is not touched): verify_empty_return_proof re-created
--        from 20261121000100 with lines marked «CR3»: when the container has an approved return yard and the proof's depot does
--        not match it (normalised names), the staff member must write yard_mismatch_note (MRS_NOTE_REQUIRED yard_mismatch) —
--        a note, not a block (rule 15). A container without an approved yard (e.g. the finished-transactions archive, which
--        creates new containers) behaves exactly as before.
--   7. the register reader containers_register re-created from 20261224000100 with lines marked «CR3»: + the open period of
--        each row (cannot_return), the flag / tile / total 'cannot_return' (bucket 2 «جاهزة ولم تُرجَع»).
--   8. conversion: app.convert_delete_tables re-created from 20261224000100 with lines marked «CR3» (+ the 3 tables); privileges.
-- SENDING / STAGES / DAFTRA: nothing here sends a message (no msg_outbound / msg_jobs row, no network), moves a transaction stage
-- or writes to Daftra / billing. «تحت الفوترة» / «مغلقة» stay manual.
-- Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS + ADD, ON CONFLICT); re-running on itself leaves an identical
-- catalog; changes no existing row (new tables start empty).
-- Re-pasting 20261121000100 (verify_empty_return_proof) or 20261224000100 (containers_register / convert_delete_tables) after this
-- file narrows them again: re-paste this file straight after.
-- Down-path: re-create public.verify_empty_return_proof (20261121000100), public.containers_register and
--   app.convert_delete_tables (20261224000100) verbatim; DROP FUNCTION the public RPCs of §2–§5 and the app.creg_* helpers /
--   trigger functions of this file; DROP TABLE public.container_followups, public.container_return_changes,
--   public.container_cannot_return; UPDATE public.organizations SET settings = settings - 'creg_templates' - 'creg_templates_reason';
--   DELETE FROM public.status_labels WHERE domain IN ('cannot_return_reason','return_change_reason','creg_msg_template','creg_action');
--   DELETE FROM public.schema_versions WHERE version = '20261225000100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261224000100') THEN
    RAISE EXCEPTION 'CREG CANNOT RETURN preflight: apply creg_free_time (20261224000100) first';
  END IF;
  IF to_regclass('public.container_free_time') IS NULL OR to_regclass('public.empty_return_proofs') IS NULL
     OR to_regprocedure('public.set_container_return(uuid,jsonb)') IS NULL OR to_regprocedure('app.rx_uuid_list(jsonb,text)') IS NULL
     OR to_regprocedure('app.creg_lock_container(uuid,text[])') IS NULL OR to_regprocedure('app.creg_agent_of(uuid)') IS NULL THEN
    RAISE EXCEPTION 'CREG CANNOT RETURN preflight: creg_free_time / legacy_appt / return_extension objects missing';
  END IF;
END $pre$;

SELECT set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 1. settings (value lists: rows, not CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('cannot_return_reason', 'yard_full', 1, 'الساحة ممتلئة', 'Yard full', false),
  ('cannot_return_reason', 'yard_refused', 2, 'الساحة رفضت الاستلام', 'Yard refused the empty', false),
  ('cannot_return_reason', 'no_appointment', 3, 'لا يوجد موعد إرجاع', 'No return appointment', false),
  ('cannot_return_reason', 'system_down', 4, 'تعطل نظام الساحة أو الوكيل', 'Yard / agent system down', false),
  ('cannot_return_reason', 'other', 9, 'سبب آخر', 'Other reason', false),
  ('return_change_reason', 'agent_instruction', 1, 'تعليمات جديدة من الوكيل', 'New instruction from the agent', false),
  ('return_change_reason', 'yard_full', 2, 'الساحة الأولى ممتلئة', 'The first yard is full', false),
  ('return_change_reason', 'client_request', 3, 'طلب العميل', 'Client request', false),
  ('return_change_reason', 'other', 9, 'سبب آخر', 'Other reason', false),
  ('creg_msg_template', 'agent_opening', 1, 'للوكيل عند فتح الحاوية', 'Agent — container opened', false),
  ('creg_msg_template', 'agent_cannot_return', 2, 'للوكيل عند تعذّر الرد', 'Agent — could not return', false),
  ('creg_msg_template', 'agent_billing', 3, 'للوكيل عند مراجعة الفاتورة', 'Agent — invoice review', false),
  ('creg_msg_template', 'client_carrier_pre_delivery', 4, 'للعميل والناقل قبل التسليم', 'Client & carrier — before delivery', false),
  ('creg_msg_template', 'shift_handover', 5, 'تسليم المناوبة', 'Shift handover', false),
  ('creg_action', 'message_sent', 1, 'أُرسلت رسالة (بيان الموظف)', 'Message sent (staff statement)', false),
  ('creg_action', 'agent_answer', 2, 'رد الوكيل', 'Agent answer', false),
  ('creg_action', 'note', 3, 'ملاحظة', 'Note', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. «تعذّر الرد» periods (staff only: clients read public.containers through RLS, never this table)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_cannot_return (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id      uuid NOT NULL,
  container_id        uuid NOT NULL,
  reason              text NOT NULL,
  ready_at            timestamptz,
  ready_document_id   uuid,
  started_at          timestamptz NOT NULL,
  ended_at            timestamptz,
  start_document_ids  uuid[] NOT NULL CHECK (cardinality(start_document_ids) BETWEEN 1 AND 20),
  end_document_ids    uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(end_document_ids) <= 20),
  note                text CHECK (char_length(note) <= 1000),
  end_note            text CHECK (char_length(end_note) <= 1000),
  circular_ref        text CHECK (char_length(circular_ref) <= 120),
  opened_by           uuid,
  closed_by           uuid,
  closed_at           timestamptz,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_cannot_return_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_cannot_return_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_cannot_return_rdoc_fk FOREIGN KEY (ready_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT container_cannot_return_period_chk CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT container_cannot_return_ready_chk CHECK (ready_at IS NULL OR ready_at <= started_at),
  CONSTRAINT container_cannot_return_closed_chk CHECK ((ended_at IS NULL) = (closed_by IS NULL AND closed_at IS NULL)),
  UNIQUE (id, org_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS container_cannot_return_open_uniq ON public.container_cannot_return (container_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS container_cannot_return_tx_idx ON public.container_cannot_return (transaction_id);
COMMENT ON TABLE public.container_cannot_return IS 'owner ج8 phase 3 (20261225000100): «تعذّر الرد» — a dated period in which a ready empty could not be returned (reason, start / end, evidence documents, note, circular reference). One open period per container, never overlapping; closed only by a staff press. Staff of the branch read; written only by open_cannot_return / close_cannot_return.';

-- definer: the reason code and the documents are checked whoever writes; a closed period never changes again
CREATE OR REPLACE FUNCTION app.tg_container_cannot_return_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.ended_at IS NOT NULL THEN PERFORM app.fail('MRS_IMMUTABLE', 'cannot_return_closed'); END IF;
  IF NOT app.is_code('cannot_return_reason', NEW.reason) THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  FOREACH d IN ARRAY NEW.start_document_ids || NEW.end_document_ids LOOP
    PERFORM app.g3_check_document(NEW.transaction_id, d, 'document_ids');
  END LOOP;
  PERFORM app.g3_check_document(NEW.transaction_id, NEW.ready_document_id, 'ready_document_id');
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.end_note := nullif(btrim(coalesce(NEW.end_note, '')), '');
  NEW.circular_ref := nullif(btrim(coalesce(NEW.circular_ref, '')), '');
  -- periods of one container never overlap
  IF EXISTS (SELECT 1 FROM public.container_cannot_return k
              WHERE k.container_id = NEW.container_id AND k.id <> NEW.id
                AND tstzrange(k.started_at, k.ended_at, '[)') && tstzrange(NEW.started_at, NEW.ended_at, '[)')) THEN
    PERFORM app.fail('MRS_INVALID', 'period_overlap');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_ccr_before ON public.container_cannot_return;
CREATE TRIGGER trg_ccr_before BEFORE INSERT OR UPDATE ON public.container_cannot_return
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_cannot_return_before();

-- ---------------------------------------------------------------------
-- 3. the history of the return place (both instructions kept)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_return_changes (
  id                            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id                uuid NOT NULL,
  container_id                  uuid NOT NULL,
  from_yard_party_id            uuid,
  from_location                 text CHECK (char_length(from_location) <= 120),
  from_instruction_document_id  uuid,
  to_yard_party_id              uuid,
  to_location                   text CHECK (char_length(to_location) <= 120),
  to_instruction_document_id    uuid,
  reason                        text NOT NULL,
  note                          text CHECK (char_length(note) <= 1000),
  extra_trip_ref                text CHECK (char_length(extra_trip_ref) <= 80),
  changed_by                    uuid,
  changed_at                    timestamptz NOT NULL DEFAULT now(),
  created_by                    uuid,
  created_at                    timestamptz NOT NULL DEFAULT now(),
  updated_at                    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_return_changes_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_return_changes_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_return_changes_from_yard_fk FOREIGN KEY (from_yard_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT container_return_changes_to_yard_fk FOREIGN KEY (to_yard_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT container_return_changes_from_doc_fk FOREIGN KEY (from_instruction_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT container_return_changes_to_doc_fk FOREIGN KEY (to_instruction_document_id, org_id) REFERENCES public.documents(id, org_id),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_return_changes_tx_idx ON public.container_return_changes (transaction_id);
CREATE INDEX IF NOT EXISTS container_return_changes_ctr_idx ON public.container_return_changes (container_id, changed_at);
COMMENT ON TABLE public.container_return_changes IS 'owner ج8 phase 3 (20261225000100): each change of a container''s return place — the previous AND the new yard / location / instruction document, the reason, a note, the extra trip''s invoice reference. Staff of the branch read; written only by change_container_return_yard / set_return_change_trip_ref; only the trip reference changes later.';

CREATE OR REPLACE FUNCTION app.tg_container_return_changes_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_code('return_change_reason', NEW.reason) THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  -- the history is kept as written: later, only the extra trip's invoice reference is filled in
  IF TG_OP = 'UPDATE' AND (NEW.from_yard_party_id, NEW.from_location, NEW.from_instruction_document_id, NEW.to_yard_party_id,
                           NEW.to_location, NEW.to_instruction_document_id, NEW.reason, NEW.note, NEW.changed_by, NEW.changed_at)
                          IS DISTINCT FROM
                          (OLD.from_yard_party_id, OLD.from_location, OLD.from_instruction_document_id, OLD.to_yard_party_id,
                           OLD.to_location, OLD.to_instruction_document_id, OLD.reason, OLD.note, OLD.changed_by, OLD.changed_at) THEN
    PERFORM app.fail('MRS_IMMUTABLE', 'return_change');
  END IF;
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.extra_trip_ref := nullif(btrim(coalesce(NEW.extra_trip_ref, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_crc_before ON public.container_return_changes;
CREATE TRIGGER trg_crc_before BEFORE INSERT OR UPDATE ON public.container_return_changes
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_return_changes_before();

-- ---------------------------------------------------------------------
-- 5. the follow-up log of a container (append-only)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_followups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id  uuid NOT NULL,
  container_id    uuid NOT NULL,
  kind            text NOT NULL,
  template_code   text,
  recipient       text CHECK (char_length(recipient) <= 160),
  note            text CHECK (char_length(note) <= 1000),
  document_id     uuid,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_followups_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_followups_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_followups_doc_fk FOREIGN KEY (document_id, org_id) REFERENCES public.documents(id, org_id),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_followups_ctr_idx ON public.container_followups (container_id, occurred_at);
CREATE INDEX IF NOT EXISTS container_followups_tx_idx ON public.container_followups (transaction_id);
COMMENT ON TABLE public.container_followups IS 'owner ج8 phase 3 (20261225000100): the follow-up log of a container — the user''s statement that THEY sent a ready-made message (the program sends nothing), the agent''s answer, notes. Append-only; staff of the branch read; written only by log_container_message_sent / record_agent_answer.';

CREATE OR REPLACE FUNCTION app.tg_container_followups_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN PERFORM app.fail('MRS_IMMUTABLE', 'followup'); END IF;
  IF NOT app.is_code('creg_action', NEW.kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  IF NEW.template_code IS NOT NULL AND NOT app.is_code('creg_msg_template', NEW.template_code) THEN PERFORM app.fail('MRS_INVALID', 'template_code'); END IF;
  PERFORM app.g3_check_document(NEW.transaction_id, NEW.document_id, 'document_id');
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.recipient := nullif(btrim(coalesce(NEW.recipient, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cfu_before ON public.container_followups;
CREATE TRIGGER trg_cfu_before BEFORE INSERT OR UPDATE ON public.container_followups
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_followups_before();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['container_cannot_return','container_return_changes','container_followups'] LOOP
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
DROP TRIGGER IF EXISTS trg_guard ON public.container_cannot_return;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_cannot_return
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'reason', 'started_at',
                                                     'start_document_ids', 'opened_by', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.container_return_changes;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_return_changes
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.container_followups;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_followups
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'created_by', 'created_at');

SELECT app.drop_policies(t) FROM unnest(ARRAY['container_cannot_return','container_return_changes','container_followups']) t;
-- every staff member of the branch (ops included); never a portal client; no money in these tables
CREATE POLICY container_cannot_return_select ON public.container_cannot_return FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
CREATE POLICY container_return_changes_select ON public.container_return_changes FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
CREATE POLICY container_followups_select ON public.container_followups FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));

-- ---------------------------------------------------------------------
-- 4. message texts: built-in, org override, placeholders, render (a draft only)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.creg_placeholders() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['tx_ref','bl_number','agent_name','agent_name_en','client_name','client_name_en','container_list','container_details',
               'container_first','container_count','return_deadline','last_free_day','return_place','cannot_return_since',
               'cannot_return_reason','cannot_return_reason_en','org_name','signature','today']
$$;
-- neutral text per code (Arabic paragraph, then English); no agent, line or yard name and no number from the study
CREATE OR REPLACE FUNCTION app.creg_builtin_templates() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'agent_opening', jsonb_build_object(
      'subject', 'إشعار خروج حاويات / Containers out — {{tx_ref}} — B/L {{bl_number}}',
      'body', E'السادة {{agent_name}} المحترمين،\n'
           || E'نحيطكم علمًا بخروج الحاويات التالية الخاصة بالبوليصة {{bl_number}} (مرجعنا {{tx_ref}})، وعددها {{container_count}}:\n'
           || E'{{container_list}}\n\n'
           || E'نرجو تأكيد آخر يوم مجاني ومكان إرجاع الفارغ كتابيًا.\n'
           || E'وتفضلوا بقبول فائق الاحترام،\n{{signature}}\n\n'
           || E'Dear {{agent_name_en}},\n\n'
           || E'Please note that the following containers of B/L {{bl_number}} (our ref. {{tx_ref}}) are out ({{container_count}}):\n'
           || E'{{container_list}}\n\n'
           || E'Kindly confirm in writing the last free day and the empty return place.\n'
           || E'Best regards,\n{{signature}}'),
    'agent_cannot_return', jsonb_build_object(
      'subject', 'تعذّر إرجاع حاويات فارغة / Empty return not possible — {{tx_ref}} — {{container_first}}',
      'body', E'السادة {{agent_name}} المحترمين،\n'
           || E'نفيدكم بأن الحاويات الفارغة التالية (البوليصة {{bl_number}}، مرجعنا {{tx_ref}}) جاهزة للإرجاع، وتعذّر إرجاعها منذ {{cannot_return_since}} بسبب: {{cannot_return_reason}}.\n'
           || E'{{container_details}}\n\n'
           || E'مرفق ما يثبت ذلك. نرجو تزويدنا بمكان أو موعد بديل، وعدم احتساب أيام التعذّر علينا.\n'
           || E'وتفضلوا بقبول فائق الاحترام،\n{{signature}}\n\n'
           || E'Dear {{agent_name_en}},\n\n'
           || E'The following empty containers (B/L {{bl_number}}, our ref. {{tx_ref}}) are ready for return but could not be returned since {{cannot_return_since}} ({{cannot_return_reason_en}}):\n'
           || E'{{container_details}}\n\n'
           || E'Evidence attached. Please advise another return place or time, and do not charge us for these days.\n'
           || E'Best regards,\n{{signature}}'),
    'agent_billing', jsonb_build_object(
      'subject', 'مراجعة فاتورة أجور الحاويات / Container charges review — {{tx_ref}} — B/L {{bl_number}}',
      'body', E'السادة {{agent_name}} المحترمين،\n'
           || E'بخصوص فاتورة أجور الحاويات للبوليصة {{bl_number}} (مرجعنا {{tx_ref}})، نرجو مراجعتها على البيانات التالية (آخر يوم مجاني، تاريخ الإرجاع، فترات تعذّر الرد):\n'
           || E'{{container_details}}\n\n'
           || E'نرجو تعديل الفاتورة أو إفادتنا بأساس الاحتساب.\n'
           || E'وتفضلوا بقبول فائق الاحترام،\n{{signature}}\n\n'
           || E'Dear {{agent_name_en}},\n\n'
           || E'Regarding the container charges invoice for B/L {{bl_number}} (our ref. {{tx_ref}}), please review it against the following (last free day, return date, periods the empty could not be returned):\n'
           || E'{{container_details}}\n\n'
           || E'Please correct the invoice or let us know how it was calculated.\n'
           || E'Best regards,\n{{signature}}'),
    'client_carrier_pre_delivery', jsonb_build_object(
      'subject', 'موعد إرجاع الحاويات الفارغة / Empty return deadline — {{tx_ref}}',
      'body', E'السادة {{client_name}} والناقل المحترمين،\n'
           || E'قبل تسليم الحاويات (مرجعنا {{tx_ref}})، نذكّر بأن آخر موعد لإرجاع الفارغ هو {{return_deadline}} في {{return_place}}:\n'
           || E'{{container_list}}\n\n'
           || E'نرجو تفريغ الحاويات وإرجاعها قبل الموعد، والاحتفاظ بإيصال استلام الفارغ وإرساله لنا.\n'
           || E'وتفضلوا بقبول فائق الاحترام،\n{{signature}}\n\n'
           || E'Dear {{client_name_en}} and carrier,\n\n'
           || E'Before delivery of the containers (our ref. {{tx_ref}}): the empties must be returned by {{return_deadline}} at {{return_place}}:\n'
           || E'{{container_list}}\n\n'
           || E'Please return them before the deadline and send us the empty return receipt.\n'
           || E'Best regards,\n{{signature}}'),
    'shift_handover', jsonb_build_object(
      'subject', 'تسليم المناوبة / Shift handover — {{today}} — {{container_count}}',
      'body', E'تسليم المناوبة بتاريخ {{today}} — الحاويات المفتوحة ({{container_count}}):\n'
           || E'{{container_details}}\n\n'
           || E'نرجو من المستلم تأكيد كل حالة.\n{{signature}}\n\n'
           || E'Shift handover {{today}} — open containers ({{container_count}}):\n'
           || E'{{container_details}}\n\n'
           || E'The receiving colleague confirms each case.\n{{signature}}'))
$$;
-- every {{key}} of a text must be a known placeholder → MRS_INVALID 'placeholder'
CREATE OR REPLACE FUNCTION app.creg_placeholders_check(p text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM regexp_matches(coalesce(p, ''), '\{\{([^{}]*)\}\}', 'g') m
              WHERE NOT (btrim(m[1]) = ANY (app.creg_placeholders())) OR m[1] <> btrim(m[1])) THEN
    PERFORM app.fail('MRS_INVALID', 'placeholder');
  END IF;
END $$;
-- the text in force for a code: the org override {subject, body} when valid, else the built-in one, else NULL (a code added to
-- the settings later without a text: the owner writes one first)
CREATE OR REPLACE FUNCTION app.creg_template(p_org uuid, p_code text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT jsonb_build_object('subject', o.settings -> 'creg_templates' -> p_code ->> 'subject',
                                             'body', o.settings -> 'creg_templates' -> p_code ->> 'body', 'custom', true)
                     FROM public.organizations o
                    WHERE o.id = p_org AND jsonb_typeof(o.settings -> 'creg_templates' -> p_code) = 'object'
                      AND coalesce(o.settings -> 'creg_templates' -> p_code ->> 'subject', '') <> ''
                      AND coalesce(o.settings -> 'creg_templates' -> p_code ->> 'body', '') <> ''),
                  CASE WHEN app.creg_builtin_templates() ? p_code THEN app.creg_builtin_templates() -> p_code || jsonb_build_object('custom', false) END)
$$;
CREATE OR REPLACE FUNCTION app.creg_render(p_text text, p_vars jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v text := coalesce(p_text, ''); k text;
BEGIN
  FOREACH k IN ARRAY app.creg_placeholders() LOOP
    v := replace(v, '{{' || k || '}}', coalesce(p_vars ->> k, '—'));
  END LOOP;
  RETURN v;
END $$;
-- one period as json (with the label of its reason)
CREATE OR REPLACE FUNCTION app.creg_cr_json(k public.container_cannot_return) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', k.id, 'container_id', k.container_id, 'transaction_id', k.transaction_id, 'reason', k.reason,
    'ready_at', k.ready_at, 'ready_document_id', k.ready_document_id, 'started_at', k.started_at, 'ended_at', k.ended_at,
    'open', k.ended_at IS NULL, 'start_document_ids', to_jsonb(k.start_document_ids), 'end_document_ids', to_jsonb(k.end_document_ids),
    'note', k.note, 'end_note', k.end_note, 'circular_ref', k.circular_ref,
    'opened_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = k.opened_by),
    'closed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = k.closed_by), 'closed_at', k.closed_at,
    'days', CASE WHEN k.ended_at IS NULL THEN NULL ELSE app.creg_day(k.ended_at) - app.creg_day(k.started_at) + 1 END,
    'created_at', k.created_at)
$$;
CREATE OR REPLACE FUNCTION app.creg_rc_json(x public.container_return_changes) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', x.id, 'container_id', x.container_id, 'transaction_id', x.transaction_id,
    'from_yard_party_id', x.from_yard_party_id, 'from_yard_name', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = x.from_yard_party_id),
    'from_location', x.from_location, 'from_instruction_document_id', x.from_instruction_document_id,
    'to_yard_party_id', x.to_yard_party_id, 'to_yard_name', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = x.to_yard_party_id),
    'to_location', x.to_location, 'to_instruction_document_id', x.to_instruction_document_id,
    'reason', x.reason, 'note', x.note, 'extra_trip_ref', x.extra_trip_ref, 'changed_at', x.changed_at,
    'changed_by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = x.changed_by))
$$;
CREATE OR REPLACE FUNCTION app.creg_fu_json(f public.container_followups) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', f.id, 'container_id', f.container_id, 'kind', f.kind, 'template_code', f.template_code,
    'recipient', f.recipient, 'note', f.note, 'document_id', f.document_id, 'occurred_at', f.occurred_at,
    'by_name', (SELECT p.full_name FROM public.profiles p WHERE p.id = f.created_by))
$$;
-- the placeholder values of a list of containers (one org; the caller checked access)
CREATE OR REPLACE FUNCTION app.creg_msg_vars(p_ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH c AS (
    SELECT c.*, t.ref AS t_ref, t.bl_number AS t_bl, t.client_id AS t_client, t.org_id AS t_org,
           coalesce(y.name_ar, c.return_location) AS place, ft.plan_lfd,
           (SELECT k FROM public.container_cannot_return k WHERE k.container_id = c.id AND k.ended_at IS NULL) AS k_open,
           (SELECT string_agg(to_char(app.creg_day(k.started_at), 'YYYY-MM-DD') || '→' || coalesce(to_char(app.creg_day(k.ended_at), 'YYYY-MM-DD'), '…'),
                              ', ' ORDER BY k.started_at)
              FROM public.container_cannot_return k WHERE k.container_id = c.id) AS k_periods
      FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
      LEFT JOIN public.parties y ON y.id = c.return_yard_party_id
      LEFT JOIN public.container_free_time ft ON ft.container_id = c.id
     WHERE c.id = ANY (p_ids)
  ), f AS (SELECT * FROM c ORDER BY c.container_no LIMIT 1)
  SELECT jsonb_build_object(
    'tx_ref', (SELECT string_agg(DISTINCT c.t_ref, ', ') FROM c),
    'bl_number', coalesce((SELECT string_agg(DISTINCT b.bl_number, ', ') FROM c JOIN public.bills_of_lading b ON b.id = c.bl_id),
                          (SELECT string_agg(DISTINCT c.t_bl, ', ') FROM c), '—'),
    'agent_name', coalesce((SELECT pa.name_ar FROM f JOIN public.parties pa ON pa.id = app.creg_agent_of(f.id)), 'الوكيل الملاحي'),
    'agent_name_en', coalesce((SELECT coalesce(nullif(pa.name_en, ''), pa.name_ar) FROM f JOIN public.parties pa ON pa.id = app.creg_agent_of(f.id)), 'Shipping agent'),
    'client_name', coalesce((SELECT cl.name_ar FROM f JOIN public.clients cl ON cl.id = f.t_client), '—'),
    'client_name_en', coalesce((SELECT coalesce(nullif(cl.name_en, ''), cl.name_ar) FROM f JOIN public.clients cl ON cl.id = f.t_client), '—'),
    'container_list', (SELECT string_agg('- ' || c.container_no || ' | ' || coalesce(to_char(c.return_deadline, 'YYYY-MM-DD'), '—') || ' | ' || coalesce(c.place, '—'),
                                         E'\n' ORDER BY c.container_no) FROM c),
    'container_details', (SELECT string_agg('- ' || c.container_no || ' | LFD ' || coalesce(to_char(c.plan_lfd, 'YYYY-MM-DD'), '—')
                                            || ' | ' || coalesce(to_char(c.return_deadline, 'YYYY-MM-DD'), '—')
                                            || ' | ' || coalesce(to_char(app.creg_day(c.returned_at), 'YYYY-MM-DD'), '—')
                                            || CASE WHEN c.k_periods IS NULL THEN '' ELSE ' | ' || c.k_periods END,
                                            E'\n' ORDER BY c.container_no) FROM c),
    'container_first', (SELECT f.container_no FROM f),
    'container_count', (SELECT count(*)::text FROM c),
    'return_deadline', (SELECT to_char(min(c.return_deadline), 'YYYY-MM-DD') FROM c),
    'last_free_day', (SELECT to_char(min(c.plan_lfd), 'YYYY-MM-DD') FROM c),
    'return_place', (SELECT string_agg(DISTINCT c.place, ' / ') FROM c),
    'cannot_return_since', (SELECT to_char(app.creg_day(min((c.k_open).started_at)), 'YYYY-MM-DD') FROM c),
    'cannot_return_reason', (SELECT s.label_ar FROM c JOIN public.status_labels s ON s.domain = 'cannot_return_reason' AND s.code = (c.k_open).reason
                              ORDER BY (c.k_open).started_at LIMIT 1),
    'cannot_return_reason_en', (SELECT s.label_en FROM c JOIN public.status_labels s ON s.domain = 'cannot_return_reason' AND s.code = (c.k_open).reason
                                 ORDER BY (c.k_open).started_at LIMIT 1),
    'org_name', (SELECT o.name_ar || coalesce(' / ' || nullif(o.name_en, ''), '') FROM f JOIN public.organizations o ON o.id = f.t_org),
    'signature', coalesce((SELECT nullif(btrim(p.full_name), '') FROM public.profiles p WHERE p.id = auth.uid()) || E'\n', '')
                 || (SELECT o.name_ar || coalesce(' / ' || nullif(o.name_en, ''), '') FROM f JOIN public.organizations o ON o.id = f.t_org),
    'today', to_char(app.creg_day(now()), 'YYYY-MM-DD'))
$$;
-- the depot written on an empty-return proof vs the approved return yard (its names, else the return location), compared after
-- the app's name normalisation (Arabic forms, digits, punctuation, spaces); one inside the other counts as the same place
CREATE OR REPLACE FUNCTION app.creg_yard_matches(p_yard uuid, p_location text, p_depot text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  -- one normalised name inside the other counts only when the shorter is at least half of the longer (so a short operator
  -- name such as one word of a terminal never matches a different yard that merely contains it)
  SELECT p_yard IS NULL OR EXISTS (
    SELECT 1 FROM (SELECT replace(coalesce(app.norm_name(p_depot), ''), ' ', '') AS d) dd,
                  unnest(ARRAY[(SELECT pa.name_ar FROM public.parties pa WHERE pa.id = p_yard),
                               (SELECT pa.name_en FROM public.parties pa WHERE pa.id = p_yard), p_location]) n(v),
                  LATERAL (SELECT replace(coalesce(app.norm_name(n.v), ''), ' ', '') AS y) yy
     WHERE char_length(dd.d) >= 2 AND char_length(yy.y) >= 2
       AND (strpos(dd.d, yy.y) > 0 OR strpos(yy.y, dd.d) > 0)
       AND least(char_length(dd.d), char_length(yy.y)) * 2 >= greatest(char_length(dd.d), char_length(yy.y)))
$$;
-- a list of containers the caller may act on (staff of each one's branch; one org) → the ids, or MRS_INVALID container_ids
CREATE OR REPLACE FUNCTION app.creg_containers_of(p jsonb, p_roles text[]) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v uuid[] := app.rx_uuid_list(p, 'container_ids'); v_tx uuid;
BEGIN
  IF v IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'container_ids'); END IF;
  IF (SELECT count(*) FROM public.containers c WHERE c.id = ANY (v) AND app.has_tx_role(c.transaction_id, app.staff_roles())) <> cardinality(v)
     OR (SELECT count(DISTINCT c.org_id) FROM public.containers c WHERE c.id = ANY (v)) <> 1 THEN
    PERFORM app.fail('MRS_INVALID', 'container_ids');
  END IF;
  IF p_roles IS NOT NULL THEN
    FOR v_tx IN SELECT DISTINCT c.transaction_id FROM public.containers c WHERE c.id = ANY (v) ORDER BY 1 LOOP
      PERFORM app.g3_lock_tx(v_tx, p_roles);
    END LOOP;
  END IF;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------
-- 4b. RPCs — the message texts
-- ---------------------------------------------------------------------
-- get_creg_templates(p_org) — staff: {items [{code, label_ar, label_en, template {subject, body, custom} | null, builtin | null}],
--   placeholders, can_edit}
CREATE OR REPLACE FUNCTION public.get_creg_templates(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('code', s.code, 'label_ar', s.label_ar, 'label_en', s.label_en,
                                 'template', app.creg_template(p_org, s.code), 'builtin', app.creg_builtin_templates() -> s.code) ORDER BY s.sort, s.code)
                         FROM public.status_labels s WHERE s.domain = 'creg_msg_template'), '[]'::jsonb),
    'placeholders', to_jsonb(app.creg_placeholders()),
    'can_edit', app.has_role(p_org, ARRAY['admin']) AND app.rpt_scope(p_org, ARRAY['admin']) IS NULL);
END $$;

-- set_creg_template(p_org, p_code, p_tpl {subject ≤ 300, body ≤ 8000} | null / {} (back to the built-in text), p_reason) — the org
-- owner; only the known {{placeholders}}. → get_creg_templates
CREATE OR REPLACE FUNCTION public.set_creg_template(p_org uuid, p_code text, p_tpl jsonb, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_s text; v_b text; t jsonb := coalesce(p_tpl, '{}'::jsonb);
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, ARRAY['admin']) OR app.rpt_scope(p_org, ARRAY['admin']) IS NOT NULL THEN
    PERFORM app.fail('MRS_FORBIDDEN', 'owner_only');
  END IF;
  IF v_reason IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  IF char_length(v_reason) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_code IS NULL OR NOT app.is_code('creg_msg_template', p_code) THEN PERFORM app.fail('MRS_INVALID', 'code'); END IF;
  IF jsonb_typeof(t) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'template'); END IF;
  PERFORM app.only_keys(t, ARRAY['subject','body']);
  IF t = '{}'::jsonb THEN
    UPDATE public.organizations o
       SET settings = jsonb_set(coalesce(o.settings, '{}'::jsonb), '{creg_templates}',
                                coalesce(CASE WHEN jsonb_typeof(o.settings -> 'creg_templates') = 'object' THEN o.settings -> 'creg_templates' END, '{}'::jsonb) - p_code)
                      || jsonb_build_object('creg_templates_reason', left(v_reason, 500))
     WHERE o.id = p_org;
    RETURN public.get_creg_templates(p_org);
  END IF;
  v_s := app.ptext(t, 'subject', 300, true);
  IF jsonb_typeof(t -> 'body') IS DISTINCT FROM 'string' OR nullif(btrim(t ->> 'body'), '') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'body'); END IF;
  v_b := btrim(t ->> 'body');
  IF char_length(v_b) > 8000 THEN PERFORM app.fail('MRS_TOO_LONG', 'body'); END IF;
  PERFORM app.creg_placeholders_check(v_s);
  PERFORM app.creg_placeholders_check(v_b);
  UPDATE public.organizations o
     SET settings = jsonb_set(coalesce(o.settings, '{}'::jsonb), '{creg_templates}',
                              coalesce(CASE WHEN jsonb_typeof(o.settings -> 'creg_templates') = 'object' THEN o.settings -> 'creg_templates' END, '{}'::jsonb)
                              || jsonb_build_object(p_code, jsonb_build_object('subject', v_s, 'body', v_b)))
                    || jsonb_build_object('creg_templates_reason', left(v_reason, 500))
   WHERE o.id = p_org;
  RETURN public.get_creg_templates(p_org);
END $$;

-- creg_render_message(p_code, p {container_ids}) — staff of every container's branch: a DRAFT {code, subject, body, to_suggested,
--   custom} for the user to copy / open in their own mail program. Stores nothing, sends nothing.
CREATE OR REPLACE FUNCTION public.creg_render_message(p_code text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_org uuid; v_tpl jsonb; v_vars jsonb; v_first uuid; v_to text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_ids']);
  IF p_code IS NULL OR NOT app.is_code('creg_msg_template', p_code) THEN PERFORM app.fail('MRS_INVALID', 'code'); END IF;
  v_ids := app.creg_containers_of(p, NULL);
  SELECT c.org_id INTO v_org FROM public.containers c WHERE c.id = v_ids[1];
  SELECT c.id INTO v_first FROM public.containers c WHERE c.id = ANY (v_ids) ORDER BY c.container_no LIMIT 1;
  v_tpl := app.creg_template(v_org, p_code);
  IF v_tpl IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'template'); END IF;
  v_vars := app.creg_msg_vars(v_ids);
  v_to := CASE WHEN p_code LIKE 'agent\_%' THEN (SELECT pa.email FROM public.parties pa WHERE pa.id = app.creg_agent_of(v_first))
               WHEN p_code LIKE 'client\_%' THEN (SELECT cl.email FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
                                                   JOIN public.clients cl ON cl.id = t.client_id WHERE c.id = v_first) END;
  RETURN jsonb_build_object('code', p_code, 'custom', v_tpl -> 'custom', 'to_suggested', v_to,
    'subject', left(regexp_replace(app.creg_render(v_tpl ->> 'subject', v_vars), '[\r\n]+', ' ', 'g'), 300),
    'body', left(app.creg_render(v_tpl ->> 'body', v_vars), 8000));
END $$;

-- log_container_message_sent(p {container_ids, template_code, recipient?, note?, idempotencyKey?}) — transport writers: the user's
--   statement that THEY sent the message from their own mail program («تم الإرسال»); one follow-up row per container. → {items}
CREATE OR REPLACE FUNCTION public.log_container_message_sent(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_key uuid; v_replay jsonb; v_org uuid; v_code text; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_ids','template_code','recipient','note','idempotencyKey']);
  v_ids := app.creg_containers_of(p, app.transport_writer_roles());
  SELECT c.org_id INTO v_org FROM public.containers c WHERE c.id = v_ids[1];
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('log_container_message_sent', v_key, p - 'idempotencyKey', v_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_code := app.ptext(p, 'template_code', 40, true);
  WITH ins AS (
    INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, template_code, recipient, note, created_by)
    SELECT c.org_id, c.transaction_id, c.id, 'message_sent', v_code, app.ptext(p, 'recipient', 160), app.ptext(p, 'note', 1000), auth.uid()
      FROM public.containers c WHERE c.id = ANY (v_ids)
    RETURNING *)
  SELECT jsonb_build_object('items', jsonb_agg(app.creg_fu_json(ins) ORDER BY ins.container_id)) INTO v_res FROM ins;
  RETURN app.idem_finish('log_container_message_sent', v_key, v_res);
END $$;

-- record_agent_answer(p {container_ids, note, document_id? (a document of the transaction; one transaction only), answered_at?,
--   idempotencyKey?}) — transport writers: the agent's answer, as the staff read it. → {items}
CREATE OR REPLACE FUNCTION public.record_agent_answer(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_key uuid; v_replay jsonb; v_org uuid; v_at timestamptz; v_doc uuid; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_ids','note','document_id','answered_at','idempotencyKey']);
  v_ids := app.creg_containers_of(p, app.transport_writer_roles());
  SELECT c.org_id INTO v_org FROM public.containers c WHERE c.id = v_ids[1];
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('record_agent_answer', v_key, p - 'idempotencyKey', v_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF app.ptext(p, 'note', 1000) IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'note'); END IF;
  v_at := coalesce(app.pts(p, 'answered_at'), now());
  IF v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'answered_at'); END IF;
  v_doc := app.puuid(p, 'document_id');
  IF v_doc IS NOT NULL AND (SELECT count(DISTINCT c.transaction_id) FROM public.containers c WHERE c.id = ANY (v_ids)) <> 1 THEN
    PERFORM app.fail('MRS_INVALID', 'document_id');
  END IF;
  WITH ins AS (
    INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note, document_id, occurred_at, created_by)
    SELECT c.org_id, c.transaction_id, c.id, 'agent_answer', app.ptext(p, 'note', 1000), v_doc, v_at, auth.uid()
      FROM public.containers c WHERE c.id = ANY (v_ids)
    RETURNING *)
  SELECT jsonb_build_object('items', jsonb_agg(app.creg_fu_json(ins) ORDER BY ins.container_id)) INTO v_res FROM ins;
  RETURN app.idem_finish('record_agent_answer', v_key, v_res);
END $$;

-- ---------------------------------------------------------------------
-- 2b. RPCs — «تعذّر الرد» (transport writers of the branch write; staff read)
-- ---------------------------------------------------------------------
-- open_cannot_return(p_container, p {reason, started_at, start_document_ids [≥ 1], ready_at?, ready_document_id?, note?,
--   circular_ref?, idempotencyKey?}) — a returned / waived container → MRS_BAD_TRANSITION; an open period already → MRS_BAD_TRANSITION
--   cannot_return_open. → the period
CREATE OR REPLACE FUNCTION public.open_cannot_return(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_key uuid; v_replay jsonb; v_at timestamptz; v_ready timestamptz; v_docs uuid[]; k public.container_cannot_return; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['reason','started_at','start_document_ids','ready_at','ready_document_id','note','circular_ref','idempotencyKey']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('open_cannot_return', v_key, jsonb_build_object('container', p_container, 'p', p - 'idempotencyKey'), v_c.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO v_c FROM public.containers c WHERE c.id = v_c.id FOR UPDATE;
  IF v_c.return_status IN ('returned_verified','waived') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_c.return_status); END IF;
  IF EXISTS (SELECT 1 FROM public.container_cannot_return x WHERE x.container_id = v_c.id AND x.ended_at IS NULL) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'cannot_return_open');
  END IF;
  IF app.ptext(p, 'reason', 40) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'reason'); END IF;
  v_at := app.pts(p, 'started_at');
  IF v_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'started_at'); END IF;
  IF v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'started_at'); END IF;
  v_ready := app.pts(p, 'ready_at');
  IF v_ready IS NOT NULL AND v_ready > v_at THEN PERFORM app.fail('MRS_INVALID', 'ready_at'); END IF;
  v_docs := app.rx_uuid_list(p, 'start_document_ids');
  IF v_docs IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'start_document_ids'); END IF;
  INSERT INTO public.container_cannot_return (org_id, transaction_id, container_id, reason, ready_at, ready_document_id, started_at,
                                              start_document_ids, note, circular_ref, opened_by)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, app.ptext(p, 'reason', 40), v_ready, app.puuid(p, 'ready_document_id'), v_at,
          v_docs, app.ptext(p, 'note', 1000), app.ptext(p, 'circular_ref', 120), auth.uid())
  RETURNING * INTO k;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (k.org_id, k.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'cannot_return_opened', 'period_id', k.id, 'container_id', v_c.id, 'container_no', v_c.container_no,
                             'reason', k.reason, 'started_at', k.started_at));
  v_res := app.creg_cr_json(k);
  RETURN app.idem_finish('open_cannot_return', v_key, v_res);
END $$;

-- close_cannot_return(p_id, p {ended_at, end_document_ids?, end_note?}) — transport writers: the end of a period (a staff press;
--   never automatic, also not when the empty is returned). → the period
CREATE OR REPLACE FUNCTION public.close_cannot_return(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.container_cannot_return; v_c public.containers; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['ended_at','end_document_ids','end_note']);
  SELECT * INTO k FROM public.container_cannot_return x WHERE x.id = p_id;
  IF k.id IS NULL OR NOT app.has_tx_role(k.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'period'); END IF;
  v_c := app.creg_lock_container(k.container_id, app.transport_writer_roles());
  SELECT * INTO k FROM public.container_cannot_return x WHERE x.id = p_id FOR UPDATE;
  IF k.ended_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'cannot_return_closed'); END IF;
  v_at := app.pts(p, 'ended_at');
  IF v_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'ended_at'); END IF;
  IF v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'ended_at'); END IF;
  IF v_at < k.started_at THEN PERFORM app.fail('MRS_INVALID', 'ended_at'); END IF;
  UPDATE public.container_cannot_return x
     SET ended_at = v_at, end_document_ids = coalesce(app.rx_uuid_list(p, 'end_document_ids'), '{}'::uuid[]),
         end_note = app.ptext(p, 'end_note', 1000), closed_by = auth.uid(), closed_at = now()
   WHERE x.id = k.id RETURNING * INTO k;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (k.org_id, k.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'cannot_return_closed', 'period_id', k.id, 'container_id', v_c.id, 'container_no', v_c.container_no,
                             'started_at', k.started_at, 'ended_at', k.ended_at));
  RETURN app.creg_cr_json(k);
END $$;

-- change_container_return_yard(p_container, p {return_yard_party_id?, return_location?, return_instruction_document_id?, reason,
--   note?, extra_trip_ref?, idempotencyKey?}) — transport writers: the new return place. The previous yard / location / instruction
--   are kept in container_return_changes next to the new ones; the container is then written through the existing
--   public.set_container_return (its checks; its 'return_plan' event). The new instruction replaces the old one on the container
--   (none given = none on the container; the old one stays in the history). → {change, container}
CREATE OR REPLACE FUNCTION public.change_container_return_yard(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_key uuid; v_replay jsonb; v_yard uuid; v_loc text; v_doc uuid; v_new jsonb; x public.container_return_changes;
  v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['return_yard_party_id','return_location','return_instruction_document_id','reason','note','extra_trip_ref','idempotencyKey']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('change_container_return_yard', v_key, jsonb_build_object('container', p_container, 'p', p - 'idempotencyKey'), v_c.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO v_c FROM public.containers c WHERE c.id = v_c.id FOR UPDATE;
  IF app.ptext(p, 'reason', 40) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'reason'); END IF;
  IF NOT app.is_code('return_change_reason', app.ptext(p, 'reason', 40)) THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  v_yard := app.puuid(p, 'return_yard_party_id');
  v_doc := app.puuid(p, 'return_instruction_document_id');
  -- the new location: as written, else the new yard's name
  v_loc := coalesce(app.ptext(p, 'return_location', 120), (SELECT left(pa.name_ar, 120) FROM public.parties pa WHERE pa.id = v_yard AND pa.org_id = v_c.org_id));
  IF v_yard IS NULL AND v_loc IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'return_yard_party_id'); END IF;
  IF v_yard IS NOT DISTINCT FROM v_c.return_yard_party_id AND v_loc IS NOT DISTINCT FROM v_c.return_location
     AND v_doc IS NOT DISTINCT FROM v_c.return_instruction_document_id THEN
    PERFORM app.fail('MRS_INVALID', 'no_change');
  END IF;
  -- the existing return-plan save (checks the yard party, the document, a returned / waived container; writes the 'return_plan' event)
  v_new := public.set_container_return(v_c.id, jsonb_build_object('return_yard_party_id', v_yard, 'return_location', v_loc,
                                                                   'return_instruction_document_id', v_doc));
  INSERT INTO public.container_return_changes (org_id, transaction_id, container_id, from_yard_party_id, from_location,
                                               from_instruction_document_id, to_yard_party_id, to_location, to_instruction_document_id,
                                               reason, note, extra_trip_ref, changed_by)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, v_c.return_yard_party_id, v_c.return_location, v_c.return_instruction_document_id,
          (v_new ->> 'return_yard_party_id')::uuid, v_new ->> 'return_location', (v_new ->> 'return_instruction_document_id')::uuid,
          app.ptext(p, 'reason', 40), app.ptext(p, 'note', 1000), app.ptext(p, 'extra_trip_ref', 80), auth.uid())
  RETURNING * INTO x;
  v_res := jsonb_build_object('change', app.creg_rc_json(x), 'container', v_new);
  RETURN app.idem_finish('change_container_return_yard', v_key, v_res);
END $$;

-- set_return_change_trip_ref(p_id, p_ref) — transport writers: the extra trip's invoice reference, filled in when the invoice comes
CREATE OR REPLACE FUNCTION public.set_return_change_trip_ref(p_id uuid, p_ref text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE x public.container_return_changes; v_ref text := nullif(btrim(coalesce(p_ref, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO x FROM public.container_return_changes r WHERE r.id = p_id;
  IF x.id IS NULL OR NOT app.has_tx_role(x.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'change'); END IF;
  PERFORM app.creg_lock_container(x.container_id, app.transport_writer_roles());
  IF char_length(v_ref) > 80 THEN PERFORM app.fail('MRS_TOO_LONG', 'extra_trip_ref'); END IF;
  UPDATE public.container_return_changes r SET extra_trip_ref = v_ref WHERE r.id = x.id RETURNING * INTO x;
  RETURN app.creg_rc_json(x);
END $$;

-- list_cannot_return(p_tx) — staff of the transaction: {containers [{id, container_no, return_status, return_yard_party_id,
--   return_location, return_instruction_document_id, periods [...], changes [...], followups [...]}], can_write}
CREATE OR REPLACE FUNCTION public.list_cannot_return(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = p_tx;
  IF v_t.id IS NULL OR NOT app.has_tx_role(v_t.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  RETURN jsonb_build_object(
    'containers', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'container_no', c.container_no, 'return_status', c.return_status,
               'return_yard_party_id', c.return_yard_party_id, 'return_location', c.return_location,
               'return_instruction_document_id', c.return_instruction_document_id, 'return_deadline', c.return_deadline,
               'periods', coalesce((SELECT jsonb_agg(app.creg_cr_json(k) ORDER BY k.started_at DESC) FROM public.container_cannot_return k
                                     WHERE k.container_id = c.id), '[]'::jsonb),
               'changes', coalesce((SELECT jsonb_agg(app.creg_rc_json(x) ORDER BY x.changed_at DESC) FROM public.container_return_changes x
                                     WHERE x.container_id = c.id), '[]'::jsonb),
               'followups', coalesce((SELECT jsonb_agg(app.creg_fu_json(f) ORDER BY f.occurred_at DESC, f.created_at DESC)
                                        FROM (SELECT * FROM public.container_followups f0 WHERE f0.container_id = c.id
                                               ORDER BY f0.occurred_at DESC, f0.created_at DESC LIMIT 50) f), '[]'::jsonb))
             ORDER BY c.container_no)
        FROM public.containers c WHERE c.transaction_id = v_t.id), '[]'::jsonb),
    'can_write', v_t.cancelled_at IS NULL AND app.has_branch_role(v_t.org_id, v_t.branch_id, app.transport_writer_roles()));
END $$;

-- ---------------------------------------------------------------------
-- 6. the closing rule: the proof's depot vs the approved return yard (the existing guard containers_verified_chk is unchanged)
-- ---------------------------------------------------------------------
-- from 20261121000100_legacy_appt.sql (latest), lines changed are marked «CR3»
CREATE OR REPLACE FUNCTION public.verify_empty_return_proof(p_proof uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_payload, '{}'::jsonb); r public.empty_return_proofs; v_tx public.transactions; v_key uuid; v_replay jsonb;
  v_ctr public.containers; v_at timestamptz; v_depot text; v_doc public.documents; v_already boolean := false; v_res jsonb;
  v_ymn text; v_yard_ok boolean := true;                                                                                -- CR3
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_id','delivered_at','depot','match_notes','yard_mismatch_note','idempotencyKey']); -- CR3
  SELECT * INTO r FROM public.empty_return_proofs x WHERE x.id = p_proof;
  IF r.id IS NULL OR NOT app.has_tx_role(r.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'proof'); END IF;
  v_tx := app.g3_lock_tx(r.transaction_id, app.transport_writer_roles());
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('verify_empty_return_proof', v_key, jsonb_build_object('proof', p_proof, 'p', p - 'idempotencyKey'), v_tx.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO r FROM public.empty_return_proofs x WHERE x.id = p_proof FOR UPDATE;
  IF r.status NOT IN ('pending_review','unreadable') THEN PERFORM app.fail('MRS_EMPTY_RETURN_CLOSED', r.status); END IF;
  IF app.puuid(p, 'container_id') IS NOT NULL THEN
    SELECT * INTO v_ctr FROM public.containers c WHERE c.id = app.puuid(p, 'container_id') AND c.transaction_id = v_tx.id FOR UPDATE;
    IF v_ctr.id IS NULL THEN PERFORM app.fail('MRS_APPT_CONTAINER_NOT_IN_TX', 'container_id'); END IF;
  ELSIF r.container_id IS NOT NULL THEN
    SELECT * INTO v_ctr FROM public.containers c WHERE c.id = r.container_id FOR UPDATE;
  ELSE
    PERFORM app.fail('MRS_REQUIRED', 'container_id');
  END IF;
  v_at := CASE WHEN p ? 'delivered_at' THEN app.appt_ts(p, 'delivered_at') ELSE r.delivered_at END;
  IF v_at IS NULL THEN PERFORM app.fail('MRS_DATETIME_REQUIRED', 'delivered_at'); END IF;
  IF v_at > now() + interval '1 day' THEN PERFORM app.fail('MRS_INVALID', 'delivered_at'); END IF;
  v_depot := CASE WHEN p ? 'depot' THEN app.ptext(p, 'depot', 160) ELSE r.depot END;
  IF v_depot IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'depot'); END IF;
  IF v_ctr.return_status = 'waived' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'waived'); END IF;
  -- the proof's depot vs the approved return yard: another place needs a staff note (a note, never a silent close)     -- CR3
  v_ymn := app.ptext(p, 'yard_mismatch_note', 1000);                                                                    -- CR3
  IF v_ctr.return_status <> 'returned_verified' AND v_ctr.return_yard_party_id IS NOT NULL THEN                         -- CR3
    v_yard_ok := app.creg_yard_matches(v_ctr.return_yard_party_id, v_ctr.return_location, v_depot);                     -- CR3
    IF NOT v_yard_ok AND v_ymn IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'yard_mismatch'); END IF;             -- CR3
  END IF;                                                                                                               -- CR3
  SELECT * INTO v_doc FROM public.documents dd WHERE dd.id = r.document_id FOR UPDATE;
  IF v_doc.voided_at IS NOT NULL THEN PERFORM app.fail('MRS_EVIDENCE_INVALID', 'document_id'); END IF;
  -- the staff confirmation of the document (the receipt the container triggers require)
  IF v_doc.classification IS DISTINCT FROM 'empty_return_receipt' OR v_doc.classification_status NOT IN ('confirmed','reclassified') THEN
    UPDATE public.documents dd SET
      classification_status = CASE WHEN dd.classification IS NULL OR dd.classification = 'empty_return_receipt' THEN 'confirmed' ELSE 'reclassified' END,
      classification = 'empty_return_receipt'
     WHERE dd.id = v_doc.id;
  END IF;
  IF v_ctr.return_status = 'returned_verified' THEN
    v_already := true;
  ELSE
    UPDATE public.containers c SET evidence_document_id = v_doc.id, return_status = 'returned_verified', returned_at = v_at,
           return_location = coalesce(c.return_location, left(v_depot, 120))
     WHERE c.id = v_ctr.id RETURNING * INTO v_ctr;
  END IF;
  UPDATE public.empty_return_proofs x SET status = 'approved', container_id = v_ctr.id, container_no = v_ctr.container_no,
         delivered_at = v_at, depot = v_depot, verified_by = auth.uid(), verified_at = now(),
         match_notes = CASE WHEN p ? 'match_notes' THEN app.ptext(p, 'match_notes', 2000) ELSE x.match_notes END
   WHERE x.id = r.id RETURNING * INTO r;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (r.org_id, r.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'proof_verified', 'proof_id', r.id, 'container_id', v_ctr.id, 'container_no', v_ctr.container_no,
                             'already_returned', v_already, 'yard_mismatch', NOT v_yard_ok, 'yard_mismatch_note', v_ymn)); -- CR3
  IF r.extraction_id IS NOT NULL THEN
    UPDATE public.document_extractions x SET review_status = 'reviewed' WHERE x.id = r.extraction_id AND x.review_status = 'unreviewed' AND x.voided_at IS NULL;
  END IF;
  SELECT * INTO v_tx FROM public.transactions t WHERE t.id = v_tx.id;
  v_res := app.erp_json(r) || jsonb_build_object('container', jsonb_build_object('id', v_ctr.id, 'container_no', v_ctr.container_no,
             'return_status', v_ctr.return_status, 'returned_at', v_ctr.returned_at), 'container_already_returned', v_already,
             'readiness', app.tx_readiness_of(v_tx), 'yard_mismatch', NOT v_yard_ok);                                   -- CR3
  RETURN app.idem_finish('verify_empty_return_proof', v_key, v_res);
END $$;

-- ---------------------------------------------------------------------
-- 7. the register reader: + the open «تعذّر الرد» period of each row, the tile 'cannot_return'
-- ---------------------------------------------------------------------
-- from 20261224000100_creg_free_time.sql (latest), lines changed are marked «CR3»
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
  IF v_tile IS NOT NULL AND v_tile NOT IN ('overdue','no_deadline','due_soon','proof','rx','stale','lfd_conflict','no_lfd','cannot_return') THEN -- CR3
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
           EXISTS (SELECT 1 FROM public.empty_return_proofs pr WHERE pr.container_id = c.id AND pr.status IN ('pending_review','unreadable')) AS has_proof, -- CR3
           (SELECT app.creg_cr_json(k) FROM public.container_cannot_return k WHERE k.container_id = c.id AND k.ended_at IS NULL) AS cr_open -- CR3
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
           (b.is_open AND b.ft_plan IS NULL) AS f_no_lfd,                                                               -- CR3
           (b.is_open AND b.cr_open IS NOT NULL) AS f_cannot_return                                                     -- CR3
      FROM base b
  ), shown AS (
    SELECT x.* FROM flagged x
     WHERE (v_status = 'all' OR (v_status = 'open' AND x.is_open) OR (v_status = 'closed' AND x.return_status IN ('returned_verified','waived')))
       AND (v_tile IS NULL OR (CASE v_tile WHEN 'overdue' THEN x.f_overdue WHEN 'no_deadline' THEN x.f_no_deadline
                                 WHEN 'due_soon' THEN x.f_due_soon WHEN 'proof' THEN x.f_proof WHEN 'rx' THEN x.f_rx
                                 WHEN 'stale' THEN x.f_stale WHEN 'lfd_conflict' THEN x.f_lfd_conflict WHEN 'no_lfd' THEN x.f_no_lfd -- CR3
                                 WHEN 'cannot_return' THEN x.f_cannot_return END))                                      -- CR3
       AND (v_qs IS NULL OR replace(app.norm_name(concat_ws(' ', x.container_no, x.t_ref, x.t_bl, x.t_house, x.cl_ar, x.cl_en,
                                                             x.return_location, x.y_ar, x.y_en)), ' ', '') LIKE v_qs)
  ), page AS (
    SELECT s.* FROM shown s
     ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN s.f_overdue THEN 0 WHEN s.f_no_deadline THEN 1 WHEN s.f_cannot_return THEN 2 WHEN s.f_stale THEN 3 ELSE 9 END, -- CR3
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
        'rx', p.rx, 'cannot_return', p.cr_open,                                                                         -- CR3
        'flags', jsonb_build_object('overdue', p.f_overdue, 'no_deadline', p.f_no_deadline, 'due_soon', p.f_due_soon, 'proof', p.f_proof,
                                    'rx', p.f_rx, 'stale', p.f_stale, 'lfd_conflict', p.f_lfd_conflict, 'no_lfd', p.f_no_lfd, -- CR3
                                    'cannot_return', p.f_cannot_return))                                                -- CR3
        ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN p.f_overdue THEN 0 WHEN p.f_no_deadline THEN 1 WHEN p.f_cannot_return THEN 2 WHEN p.f_stale THEN 3 ELSE 9 END, -- CR3
                 CASE WHEN v_status = 'closed' THEN p.returned_at END DESC NULLS LAST,
                 p.return_deadline NULLS FIRST, p.container_no, p.id) FROM page p), '[]'::jsonb),
    'total', (SELECT count(*)::int FROM shown),
    'totals', (SELECT jsonb_build_object('open', count(*) FILTER (WHERE x.is_open)::int,
                 'overdue', count(*) FILTER (WHERE x.f_overdue)::int, 'no_deadline', count(*) FILTER (WHERE x.is_open AND x.f_no_deadline)::int,
                 'due_soon', count(*) FILTER (WHERE x.f_due_soon)::int, 'proof', count(*) FILTER (WHERE x.f_proof)::int,
                 'rx', count(*) FILTER (WHERE x.f_rx)::int, 'stale', count(*) FILTER (WHERE x.f_stale)::int,
                 'lfd_conflict', count(*) FILTER (WHERE x.f_lfd_conflict)::int, 'no_lfd', count(*) FILTER (WHERE x.f_no_lfd)::int, -- CR3
                 'cannot_return', count(*) FILTER (WHERE x.f_cannot_return)::int)                                       -- CR3
                 FROM flagged x),
    'truncated', (SELECT count(*) FROM shown) > v_off + (SELECT count(*) FROM page),
    'today', v_today, 'lead_days', v_lead, 'stale_hours', v_hours, 'stale_source', v_src)
  INTO v_res;
  RETURN v_res;
END $$;

-- ---------------------------------------------------------------------
-- 8. conversion: the three tables are deleted with the transactions
-- ---------------------------------------------------------------------
-- from 20261224000100_creg_free_time.sql (latest), lines changed are marked «CR3»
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
-- 9. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--    restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tg_container_cannot_return_before(), app.tg_container_return_changes_before(), app.tg_container_followups_before(),
  app.creg_placeholders(), app.creg_builtin_templates(), app.creg_placeholders_check(text), app.creg_template(uuid, text),
  app.creg_render(text, jsonb), app.creg_cr_json(public.container_cannot_return), app.creg_rc_json(public.container_return_changes),
  app.creg_fu_json(public.container_followups), app.creg_msg_vars(uuid[]), app.creg_yard_matches(uuid, text, text),
  app.creg_containers_of(jsonb, text[])
FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_creg_templates(uuid), public.set_creg_template(uuid, text, jsonb, text), public.creg_render_message(text, jsonb),
  public.log_container_message_sent(jsonb), public.record_agent_answer(jsonb), public.open_cannot_return(uuid, jsonb),
  public.close_cannot_return(uuid, jsonb), public.change_container_return_yard(uuid, jsonb), public.set_return_change_trip_ref(uuid, text),
  public.list_cannot_return(uuid), public.verify_empty_return_proof(uuid, jsonb), public.containers_register(uuid, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_creg_templates(uuid), public.set_creg_template(uuid, text, jsonb, text), public.creg_render_message(text, jsonb),
  public.log_container_message_sent(jsonb), public.record_agent_answer(jsonb), public.open_cannot_return(uuid, jsonb),
  public.close_cannot_return(uuid, jsonb), public.change_container_return_yard(uuid, jsonb), public.set_return_change_trip_ref(uuid, text),
  public.list_cannot_return(uuid), public.verify_empty_return_proof(uuid, jsonb), public.containers_register(uuid, jsonb)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261225000100', 'creg_cannot_return')
ON CONFLICT (version) DO NOTHING;
