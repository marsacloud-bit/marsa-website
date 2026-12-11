-- =====================================================================
-- 20261222000100_tx_email_intake — «إيميل المعاملات»: a RECEIVE-ONLY intake from ONE dedicated mailbox (e.g. a new
-- tx@<office domain> mailbox) into the same inbox as phase 8 («الوارد اليوم»). A small Edge Function (tx-mail-intake,
-- verify JWT off, its own token) polls the mailbox read-only over IMAP every 3 minutes, records each message's metadata
-- here, fetches only the files of senders that are allowed, and registers each file through the SAME inbox pipeline as a
-- manual drop (stored first, never read twice, never saved to a transaction before the staff click «تأكيد»).
-- Nothing is ever sent: there is no SMTP anywhere, no reply, no auto-answer.
-- The old messaging inbox (msg_* tables, the inbox-sync function, its channel and its schedule) is NOT touched: no msg_*
-- table is altered and no msg_* function is re-created. A mailbox already used by a msg_channels row is refused.
--   1. settings (status_labels, never CHECK lists): inbox_via 'mailbox'; tx_mail_policy (hold_unknown, the default /
--      accept_all / allowlist_only), tx_mail_msg_state, tx_mail_part_state, tx_mail_skip (why a file was not taken in),
--      tx_mail_rule (allow / deny), tx_mail_rule_kind (address / domain), tx_mail_dmarc (pass / fail / none),
--      tx_mail_sender_basis (rule / client / member / none / deny).
--   2. tables (RLS on, nothing for anon, written only by the RPCs below; audited):
--      public.tx_mail_box (one mailbox per org; the address is unique system-wide; off by default; the IMAP cursor and the
--      run lease; staff of the org read it), public.tx_mail_forbidden (addresses that may never be connected; seeded,
--      added to by a migration only), public.tx_mail_senders (allow / deny rules), public.tx_mail_messages (metadata only:
--      sender, subject, date, the verdict; no body is ever stored), public.tx_mail_parts (one row per attachment: the
--      reason it was skipped, or the inbox item it became). No write grant to service_role either: even the worker writes
--      only through the SECURITY DEFINER RPCs (the same revoke is added on public.inbox_items).
--      A trigger refuses a box address that is in tx_mail_forbidden or in any msg_channels.address_norm
--      (MRS_TXMAIL_FORBIDDEN).
--   3. behaviour-preserving refactor of the phase 8 bodies: app.inbox_register_one (one file: the per-bytes lock, the
--      duplicate / known / earlier-reading logic, the storage room, the hand-over against p_actor) and
--      app.inbox_mark_stored_core (the object / size check, the queued / attachment / ready transition).
--      public.inbox_register_files and public.inbox_mark_stored become thin wrappers with the same checks, codes and output.
--   4. service RPCs (service_role only; the Edge Function): tx_mail_cron_ok, tx_mail_run_open, tx_mail_record_message,
--      tx_mail_begin_file, tx_mail_finish_file, tx_mail_part_fail, tx_mail_close. The org and branch are always taken from
--      tx_mail_box, never from the payload; every write re-checks box.enabled (off → {ok:false, code:'off'}, nothing written).
--   5. staff RPCs (authenticated): tx_mail_box_get, tx_mail_box_save, tx_mail_set_enabled, tx_mail_sender_save,
--      tx_mail_sender_hide, tx_mail_list, tx_mail_release, tx_mail_ignore.
--   6. re-created (verbatim + lines marked «EM»): app.convert_delete_tables (+ tx_mail_parts, tx_mail_messages: data of the
--      inbox), app.convert_keep_tables (+ tx_mail_box, tx_mail_senders: configuration).
--   7. the schedule (guarded DO block; skipped where Vault / pg_cron / pg_net are missing, e.g. local tests): the Vault
--      secret 'tx_mail_cron_token' is generated here when missing (never printed; nobody types it); when pg_cron, pg_net and
--      the Vault secret 'project_url' exist, the cron job 'marsa_tx_mail' (*/3) posts to
--      <project_url>/functions/v1/tx-mail-intake/run with the header x-tx-mail-token. The job's command is guarded by
--      "WHERE EXISTS (an enabled box)": while no box is turned on no HTTP request is made at all (no Edge Function run,
--      nothing billed) — cheaper than a function that answers 'off'. Otherwise a NOTICE; the runbook
--      (docs/online/TX_MAIL_INTAKE_AR.md) has the same snippet.
--
--   Sender policy (tx_mail_record_message): a deny rule always wins (denied, metadata only; re-checked before any file of
--   an accepted / released message is taken in, and at «استلام»); then DMARC 'fail' → held; then «allowed»: a domain
--   allow rule (an explicit admin choice), or — only with DMARC 'pass' (the function knows the receiving server's
--   authserv-id: MARSA_TX_MAIL_AUTHSERV_ID, required) — an address allow rule, the e-mail of an active client of the org,
--   or the sign-in e-mail of an active member of the org (staff forwarding a file); a known address without a DMARC pass
--   is held (accept_all: accepted); then the policy: hold_unknown (default) → held, accept_all → accepted,
--   allowlist_only → denied. A held message keeps its metadata only: no bytes are fetched and nothing is read until a
--   staff member presses «استلام» (released).
--   The trust of a sender is a badge on the item (meta.mail.sender), never an automatic link to a client.
--
--   JSON contracts (shared with the Edge Function and the page; see the job contract):
--     tx_mail_run_open(address, org (slug or id: Edge secret MARSA_TX_MAIL_ORG)) → {ok:true, box_id, org_id, branch_id,
--       uidvalidity, last_uid, max_files_per_msg:20, daily_left, released:[{message_id, uidvalidity, uid, message_key,
--       message_id_hdr, from_norm}], retry_parts:[{part_id, message_id, uidvalidity, uid, message_key, message_id_hdr,
--       from_norm, part_no}]} | {ok:false, code: off|none|busy|forbidden} (message_id_hdr: to find the message again by
--       UID SEARCH HEADER Message-ID after a UIDVALIDITY change; from_norm: the found message must have the same sender)
--     tx_mail_record_message(box, {message_key ('mid:' + 40 hex of sha256(lower From + LF + lower Message-ID) | 'uid:V:U'),
--       uidvalidity, uid, from, subject, received_at, message_id_hdr, dmarc,
--       parts:[{part_no, name, mime, size, inline, skip}]}) → {ok:true, message_id, verdict accept|held|denied|dup|no_files,
--       fetch:[{part_id, part_no}]} | {ok:false, code:'off'}
--     tx_mail_begin_file(part, {name, mime (sniffed), size, sha256}) → {ok:true, action upload|duplicate|known|skipped,
--       item_id, storage_path, reason?} | {ok:false, code:'off'}
--     tx_mail_finish_file(part) → {ok:true, item_id, state queued|attachment|ready|skipped} (MRS_INBOX_NOT_STORED)
--     tx_mail_part_fail(part, code) → {ok:true, attempts, state pending|failed|skipped} (magic_mismatch / size / empty:
--       skipped at once with that reason)
--     tx_mail_close(box, {uidvalidity, last_uid, error}) → {ok:true}
--     e-mail inbox rows: source 'email', via 'mailbox', branch = box.branch_id, created_by = box.id (no FK; the page shows
--       «إيميل المعاملات» when created_by_name is null), meta.mail = {from, subject, received_at, message_key, dmarc,
--       sender rule|client|member|released|any, mailbox}, msg_attachment_id NULL.
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS, ON CONFLICT).
--   Down-path: SELECT cron.unschedule('marsa_tx_mail') (when scheduled); DELETE FROM vault.secrets WHERE name =
--   'tx_mail_cron_token'; DROP FUNCTION the public.tx_mail_* RPCs and the app.tx_mail_* helpers; DROP TABLE
--   public.tx_mail_parts, public.tx_mail_messages, public.tx_mail_senders, public.tx_mail_box, public.tx_mail_forbidden
--   (the e-mail inbox rows stay as inbox items); re-create public.inbox_register_files / public.inbox_mark_stored from
--   20261221000100 and DROP FUNCTION app.inbox_register_one, app.inbox_mark_stored_core; GRANT INSERT, UPDATE, DELETE,
--   TRUNCATE ON public.inbox_items TO service_role; re-create app.convert_delete_tables (20261221000100) and
--   app.convert_keep_tables (20261218000100); DELETE FROM public.status_labels WHERE domain LIKE 'tx\_mail\_%' OR
--   (domain = 'inbox_via' AND code = 'mailbox'); DELETE FROM public.schema_versions WHERE version = '20261222000100'.
--   Deploy the Edge Function tx-mail-intake after this file (inbox-sync, ai-extract and daftra-sync are not redeployed).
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261221000100')
     OR to_regclass('public.inbox_items') IS NULL
     OR to_regclass('public.msg_channels') IS NULL
     OR to_regprocedure('app.inbox_storage_room(uuid,bigint)') IS NULL
     OR to_regprocedure('app.inbox_prev_reading(uuid,text)') IS NULL
     OR to_regprocedure('app.inbox_item_json(public.inbox_items,boolean)') IS NULL
     OR to_regprocedure('app.archive_code_ok(text,text)') IS NULL
     OR to_regprocedure('app.archive_safe_name(text)') IS NULL THEN
    RAISE EXCEPTION 'TX EMAIL INTAKE preflight: apply tx_inbox_intake (20261221000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. settings (labels; the codes are validated by triggers against these rows, never by CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('inbox_via', 'mailbox', 8, 'إيميل المعاملات', 'Transactions mailbox', false),
  ('tx_mail_policy', 'hold_unknown', 1, 'احجز المرسل غير المعروف', 'Hold unknown senders', false),
  ('tx_mail_policy', 'accept_all', 2, 'استلم من الجميع', 'Accept everyone', false),
  ('tx_mail_policy', 'allowlist_only', 3, 'المسموح لهم فقط', 'Allowed senders only', false),
  ('tx_mail_msg_state', 'held', 1, 'محجوز', 'Held', false),
  ('tx_mail_msg_state', 'accepted', 2, 'مقبول', 'Accepted', false),
  ('tx_mail_msg_state', 'denied', 3, 'مرفوض', 'Denied', false),
  ('tx_mail_msg_state', 'released', 4, 'سُمح باستلامه', 'Released', false),
  ('tx_mail_msg_state', 'ignored', 5, 'متجاهل', 'Ignored', false),
  ('tx_mail_msg_state', 'done', 6, 'تم', 'Done', false),
  ('tx_mail_msg_state', 'no_files', 7, 'بلا ملفات', 'No files', false),
  ('tx_mail_msg_state', 'failed', 8, 'تعذر الاستلام', 'Failed', false),
  ('tx_mail_part_state', 'pending', 1, 'بالانتظار', 'Pending', false),
  ('tx_mail_part_state', 'stored', 2, 'محفوظ', 'Stored', false),
  ('tx_mail_part_state', 'duplicate', 3, 'مكرر', 'Duplicate', false),
  ('tx_mail_part_state', 'known', 4, 'موجود في معاملة', 'Already in a transaction', false),
  ('tx_mail_part_state', 'skipped', 5, 'لم يُضف', 'Not added', false),
  ('tx_mail_part_state', 'failed', 6, 'تعذر الاستلام', 'Failed', false),
  ('tx_mail_skip', 'type', 1, 'نوع ملف غير مقبول', 'File type not accepted', false),
  ('tx_mail_skip', 'size', 2, 'الملف كبير جدًا', 'File too large', false),
  ('tx_mail_skip', 'inline', 3, 'صورة داخل نص الرسالة', 'Image inside the message text', false),
  ('tx_mail_skip', 'small_image', 4, 'صورة صغيرة جدًا', 'Very small image', false),
  ('tx_mail_skip', 'tnef', 5, 'ملف winmail.dat', 'winmail.dat file', false),
  ('tx_mail_skip', 'too_many', 6, 'ملفات كثيرة في رسالة واحدة', 'Too many files in one message', false),
  ('tx_mail_skip', 'empty', 7, 'ملف فارغ', 'Empty file', false),
  ('tx_mail_skip', 'magic_mismatch', 8, 'المحتوى لا يطابق نوع الملف', 'Content does not match the file type', false),
  ('tx_mail_skip', 'depth', 9, 'رسالة محوّلة داخل رسائل كثيرة', 'Forwarded too many levels deep', false),
  ('tx_mail_skip', 'daily_cap', 10, 'تجاوز الحد اليومي', 'Daily limit reached', false),
  ('tx_mail_skip', 'denied', 11, 'المرسل محظور', 'Sender blocked', false),
  ('tx_mail_skip', 'hidden', 12, 'أُخفي من الوارد قبل حفظه', 'Hidden from the inbox before it was saved', false),
  ('tx_mail_dmarc', 'pass', 1, 'تحقق ناجح', 'Verified', false),
  ('tx_mail_dmarc', 'fail', 2, 'فشل التحقق', 'Verification failed', false),
  ('tx_mail_dmarc', 'none', 3, 'لم يُتحقق', 'Not verified', false),
  ('tx_mail_sender_basis', 'rule', 1, 'في قائمة المسموح لهم', 'On the allowed list', false),
  ('tx_mail_sender_basis', 'client', 2, 'بريد عميل', 'A client e-mail', false),
  ('tx_mail_sender_basis', 'member', 3, 'بريد موظف', 'A staff e-mail', false),
  ('tx_mail_sender_basis', 'none', 4, 'غير معروف', 'Unknown', false),
  ('tx_mail_sender_basis', 'deny', 5, 'محظور', 'Blocked', false),
  ('tx_mail_rule', 'allow', 1, 'مسموح', 'Allowed', false),
  ('tx_mail_rule', 'deny', 2, 'محظور', 'Blocked', false),
  ('tx_mail_rule_kind', 'address', 1, 'عنوان', 'Address', false),
  ('tx_mail_rule_kind', 'domain', 2, 'نطاق', 'Domain', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. tables
-- ---------------------------------------------------------------------
-- the addresses that may never be connected (the platform's own sender, the shared office mailbox …): added to by a
-- migration only, never by an RPC
CREATE TABLE IF NOT EXISTS public.tx_mail_forbidden (
  address_norm  text PRIMARY KEY CHECK (address_norm = lower(btrim(address_norm)) AND char_length(address_norm) BETWEEN 3 AND 254),
  note          text CHECK (char_length(note) <= 200),
  created_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.tx_mail_forbidden IS '«إيميل المعاملات» (20261222000100): addresses that can never become the transactions mailbox (seeded; added to by a migration only, never deleted by an RPC).';
INSERT INTO public.tx_mail_forbidden (address_norm, note) VALUES
  ('no-reply@marsacloud.com', 'the platform sender')
ON CONFLICT (address_norm) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.tx_mail_box (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL UNIQUE REFERENCES public.organizations(id) ON DELETE RESTRICT,
  address_norm     text NOT NULL UNIQUE CHECK (address_norm = lower(btrim(address_norm)) AND char_length(address_norm) BETWEEN 6 AND 254
                                               AND address_norm ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'),
  branch_id        uuid NOT NULL REFERENCES public.branches(id),
  enabled          boolean NOT NULL DEFAULT false,
  policy           text NOT NULL DEFAULT 'hold_unknown',
  daily_cap        int NOT NULL DEFAULT 300 CHECK (daily_cap BETWEEN 1 AND 2000),
  uidvalidity      bigint CHECK (uidvalidity > 0),
  last_uid         bigint CHECK (last_uid >= 0),
  lease_until      timestamptz,
  last_poll_at     timestamptz,
  last_ok_at       timestamptz,
  last_error       text CHECK (char_length(last_error) <= 60),
  enabled_by       uuid,
  enabled_at       timestamptz,
  disabled_by      uuid,
  disabled_at      timestamptz,
  disabled_reason  text CHECK (char_length(disabled_reason) <= 300),
  hidden_by        uuid,
  hidden_at        timestamptz,
  hidden_reason    text CHECK (char_length(hidden_reason) <= 300),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tx_mail_box_branch_fk FOREIGN KEY (branch_id, org_id) REFERENCES public.branches(id, org_id),
  CONSTRAINT tx_mail_box_hidden_chk CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL)),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.tx_mail_box IS '«إيميل المعاملات» (20261222000100): the one receive-only mailbox of an org (the address is unique system-wide), the branch its files go to, the sender policy, the daily file limit, on / off (off by default; any triage role turns it off, an admin turns it on), the IMAP cursor and the run lease. No password column: the password is an Edge Function secret only. Written only by the tx_mail_* RPCs; audited.';

CREATE TABLE IF NOT EXISTS public.tx_mail_senders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  kind        text NOT NULL,
  value_norm  text NOT NULL CHECK (value_norm = lower(btrim(value_norm)) AND char_length(value_norm) BETWEEN 3 AND 254),
  rule        text NOT NULL,
  note        text CHECK (char_length(note) <= 200),
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  hidden_by   uuid,
  hidden_at   timestamptz,
  CONSTRAINT tx_mail_senders_value_chk CHECK (
    (kind = 'address' AND value_norm ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$')
    OR (kind <> 'address' AND value_norm ~ '^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'))
);
COMMENT ON TABLE public.tx_mail_senders IS '«إيميل المعاملات» (20261222000100): allow / deny rules of an org (an exact address or a domain). A deny rule always wins. Hidden, never deleted. Written only by the tx_mail_* RPCs; audited.';
CREATE UNIQUE INDEX IF NOT EXISTS tx_mail_senders_live_uq ON public.tx_mail_senders (org_id, kind, value_norm) WHERE hidden_at IS NULL;

CREATE TABLE IF NOT EXISTS public.tx_mail_messages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  box_id           uuid NOT NULL,
  message_key      text NOT NULL CHECK (char_length(message_key) BETWEEN 1 AND 120),
  uidvalidity      bigint,
  uid              bigint,
  from_norm        text CHECK (char_length(from_norm) <= 254),
  from_domain      text CHECK (char_length(from_domain) <= 254),
  subject          text CHECK (char_length(subject) <= 200),
  received_at      timestamptz,
  message_id_hdr   text CHECK (char_length(message_id_hdr) <= 200),
  dmarc            text NOT NULL DEFAULT 'none',
  sender_basis     text NOT NULL DEFAULT 'none',
  state            text NOT NULL,
  part_count       int NOT NULL DEFAULT 0 CHECK (part_count BETWEEN 0 AND 50),
  attempts         int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1000),
  released_by      uuid,
  released_at      timestamptz,
  ignored_by       uuid,
  ignored_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tx_mail_messages_box_fk FOREIGN KEY (box_id, org_id) REFERENCES public.tx_mail_box(id, org_id),
  UNIQUE (box_id, message_key),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.tx_mail_messages IS '«إيميل المعاملات» (20261222000100): one message seen in the mailbox — metadata only (sender, subject, date, DMARC result, why the sender is trusted, the verdict). No body is ever stored. Held messages wait for «استلام» / «تجاهل» (hidden, never deleted). Written only by the tx_mail_* RPCs; audited.';
-- the codes come from the settings (tx_mail_dmarc, tx_mail_sender_basis; validated by app.tg_tx_mail_codes), never from a
-- CHECK list (dropped where an earlier run of this file created them)
ALTER TABLE public.tx_mail_messages DROP CONSTRAINT IF EXISTS tx_mail_messages_dmarc_check;
ALTER TABLE public.tx_mail_messages DROP CONSTRAINT IF EXISTS tx_mail_messages_sender_basis_check;
CREATE INDEX IF NOT EXISTS tx_mail_messages_org_state_idx ON public.tx_mail_messages (org_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS tx_mail_messages_box_day_idx ON public.tx_mail_messages (box_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.tx_mail_parts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  message_id      uuid NOT NULL,
  part_no         text NOT NULL CHECK (char_length(part_no) <= 40 AND part_no ~ '^[0-9]{1,4}(\.[0-9]{1,4}){0,7}$'),
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  mime            text CHECK (char_length(mime) <= 100),
  claimed_size    bigint CHECK (claimed_size >= 0),
  size_bytes      bigint CHECK (size_bytes BETWEEN 1 AND 26214400),
  sha256          text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  state           text NOT NULL DEFAULT 'pending',
  skip_reason     text,
  inbox_item_id   uuid REFERENCES public.inbox_items(id),
  taken_at        timestamptz,                      -- when the file was registered into the inbox (the daily limit)
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1000),
  last_error      text CHECK (char_length(last_error) <= 60),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tx_mail_parts_msg_fk FOREIGN KEY (message_id, org_id) REFERENCES public.tx_mail_messages(id, org_id),
  CONSTRAINT tx_mail_parts_skip_chk CHECK ((state = 'skipped') = (skip_reason IS NOT NULL)),
  UNIQUE (message_id, part_no)
);
COMMENT ON TABLE public.tx_mail_parts IS '«إيميل المعاملات» (20261222000100): one attachment of a message — its name / type / size, why it was not taken in (skip_reason, always visible), or the inbox item it became (inbox_item_id). Written only by the tx_mail_* RPCs; audited.';
CREATE UNIQUE INDEX IF NOT EXISTS tx_mail_parts_msg_sha_uq ON public.tx_mail_parts (message_id, sha256) WHERE sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS tx_mail_parts_item_idx ON public.tx_mail_parts (inbox_item_id) WHERE inbox_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tx_mail_parts_org_day_idx ON public.tx_mail_parts (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tx_mail_parts_taken_idx ON public.tx_mail_parts (org_id, taken_at) WHERE taken_at IS NOT NULL;

-- the codes come from the settings (status_labels), never from a CHECK list
CREATE OR REPLACE FUNCTION app.tg_tx_mail_codes() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'tx_mail_box' THEN
    IF NOT app.archive_code_ok('tx_mail_policy', NEW.policy) THEN PERFORM app.fail('MRS_INVALID', 'policy'); END IF;
  ELSIF TG_TABLE_NAME = 'tx_mail_senders' THEN
    IF NOT app.archive_code_ok('tx_mail_rule_kind', NEW.kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
    IF NOT app.archive_code_ok('tx_mail_rule', NEW.rule) THEN PERFORM app.fail('MRS_INVALID', 'rule'); END IF;
  ELSIF TG_TABLE_NAME = 'tx_mail_messages' THEN
    IF NOT app.archive_code_ok('tx_mail_msg_state', NEW.state) THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
    IF NOT app.archive_code_ok('tx_mail_dmarc', NEW.dmarc) THEN PERFORM app.fail('MRS_INVALID', 'dmarc'); END IF;
    IF NOT app.archive_code_ok('tx_mail_sender_basis', NEW.sender_basis) THEN PERFORM app.fail('MRS_INVALID', 'sender_basis'); END IF;
  ELSIF TG_TABLE_NAME = 'tx_mail_parts' THEN
    IF NOT app.archive_code_ok('tx_mail_part_state', NEW.state) THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
    IF NEW.skip_reason IS NOT NULL AND NOT app.archive_code_ok('tx_mail_skip', NEW.skip_reason) THEN PERFORM app.fail('MRS_INVALID', 'skip_reason'); END IF;
  END IF;
  RETURN NEW;
END $$;

-- the guards against the shared mailbox: a box address never in tx_mail_forbidden nor used by any msg_channels row (the
-- old messaging channel, e.g. ops@); the branch is an active branch of the box's org
CREATE OR REPLACE FUNCTION app.tg_tx_mail_box_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.address_norm IS DISTINCT FROM OLD.address_norm THEN
    IF app.tx_mail_address_forbidden(NEW.address_norm) THEN PERFORM app.fail('MRS_TXMAIL_FORBIDDEN'); END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = NEW.branch_id AND b.org_id = NEW.org_id AND b.is_active) THEN
      PERFORM app.fail('MRS_INVALID', 'branch_id');
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- an address that may never be connected (also re-checked at every run: a msg_channels row added later stops the box)
CREATE OR REPLACE FUNCTION app.tx_mail_address_forbidden(p_address text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.tx_mail_forbidden f WHERE f.address_norm = lower(btrim(p_address)))
      OR EXISTS (SELECT 1 FROM public.msg_channels c WHERE lower(btrim(c.address_norm)) = lower(btrim(p_address)))
$$;

DO $trg$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tx_mail_box','tx_mail_senders','tx_mail_messages','tx_mail_parts'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_codes ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_codes BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_tx_mail_codes()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch ON public.%I', t);
    EXECUTE format('CREATE TRIGGER trg_touch BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at()', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit ON public.%I', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_ins ON public.%I', t);
  END LOOP;
END $trg$;
ALTER TABLE public.tx_mail_forbidden ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tx_mail_forbidden FROM anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard ON public.tx_mail_box;
CREATE TRIGGER trg_guard BEFORE INSERT OR UPDATE OF address_norm, branch_id ON public.tx_mail_box FOR EACH ROW EXECUTE FUNCTION app.tg_tx_mail_box_guard();

-- audit: the business changes only (the run lease, the poll times and the cursor churn every few minutes)
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.tx_mail_box FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.tx_mail_box FOR EACH ROW
  WHEN (OLD.address_norm IS DISTINCT FROM NEW.address_norm OR OLD.branch_id IS DISTINCT FROM NEW.branch_id
        OR OLD.enabled IS DISTINCT FROM NEW.enabled OR OLD.policy IS DISTINCT FROM NEW.policy OR OLD.daily_cap IS DISTINCT FROM NEW.daily_cap
        OR OLD.hidden_at IS DISTINCT FROM NEW.hidden_at)
  EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.tx_mail_senders FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.tx_mail_senders FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.tx_mail_messages FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.tx_mail_messages FOR EACH ROW
  WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit_ins AFTER INSERT OR DELETE ON public.tx_mail_parts FOR EACH ROW EXECUTE FUNCTION app.tg_audit();
CREATE TRIGGER trg_audit AFTER UPDATE ON public.tx_mail_parts FOR EACH ROW
  WHEN (OLD.state IS DISTINCT FROM NEW.state OR OLD.inbox_item_id IS DISTINCT FROM NEW.inbox_item_id) EXECUTE FUNCTION app.tg_audit();

-- read: the box (status card) by the staff who read messages in the org; role array spelled out (G6b rule:
-- app.msg_read_roles() is not executable by the API roles). Senders, messages and parts: no API grant at all (read
-- through tx_mail_box_get / tx_mail_list only)
GRANT SELECT ON public.tx_mail_box TO authenticated;
SELECT app.drop_policies('tx_mail_box');
CREATE POLICY tx_mail_box_select ON public.tx_mail_box FOR SELECT TO authenticated
  USING (app.has_role(org_id, ARRAY['clearance_staff','transport_staff','accountant','accounts_manager',
                                    'operations_manager','branch_manager','supervisor','admin']));

-- even the worker (service_role) writes only through the SECURITY DEFINER RPCs (the per-bytes lock, duplicate / known,
-- the storage room); the inbox itself included
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.tx_mail_box, public.tx_mail_forbidden, public.tx_mail_senders,
  public.tx_mail_messages, public.tx_mail_parts, public.inbox_items FROM service_role;

-- ---------------------------------------------------------------------
-- 3. the phase 8 bodies as helpers (behaviour unchanged for the manual path)
-- ---------------------------------------------------------------------
-- app.inbox_register_one(p_org, p_branch, p_source, p_via, p_actor, p_file {client_key?, folder?, name, mime?, size, sha256,
-- kind_hint?} — already validated by the caller, p_meta) — one file of a registration, from 20261221000100
-- public.inbox_register_files (per-file part): the per-bytes lock; (a) the same bytes in the inbox never stored → that row
-- again, handed over to p_actor when another actor registered it or its window passed; (b) the same bytes stored, not
-- confirmed → a 'duplicate' pointer row; (c) already a live document of a live transaction → a 'known' pointer row; (d)
-- else a new 'registered' row with an earlier reading reused. The source, the via and the actor (created_by) are the
-- caller's (manual: 'manual' + auth.uid(); e-mail: 'email' + 'mailbox' + the box id). meta = the earlier reading's meta ||
-- p_meta (kept under the 20 KB cap). → one element of the inbox_register_files output + upload (registered, not stored)
CREATE OR REPLACE FUNCTION app.inbox_register_one(p_org uuid, p_branch uuid, p_source text, p_via text, p_actor uuid, p_file jsonb,
                                                  p_meta jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sha text := p_file ->> 'sha256'; v_name text := p_file ->> 'name'; v_folder text := p_file ->> 'folder';
  v_mime text := p_file ->> 'mime'; v_size bigint := (p_file ->> 'size')::bigint; v_hint text := p_file ->> 'kind_hint';
  v_meta jsonb := coalesce(p_meta, '{}'::jsonb); i public.inbox_items; o public.inbox_items; v_id uuid; v_prev jsonb;
  v_again boolean := false; v_doc uuid; v_state text; v_m jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('inbox:' || p_org::text || ':' || v_sha, 0));
  SELECT * INTO o FROM public.inbox_items y
   WHERE y.org_id = p_org AND y.sha256 = v_sha AND y.dup_of IS NULL AND y.known_document_id IS NULL AND y.hidden_at IS NULL
     AND y.state <> 'confirmed' FOR UPDATE;
  IF o.id IS NOT NULL AND o.stored_at IS NULL THEN
    IF o.created_by IS DISTINCT FROM p_actor OR o.created_at <= now() - interval '23 hours' THEN
      -- handed over (audited: created_by is a business change): the actor now holds the upload, a fresh window
      UPDATE public.inbox_items x SET created_by = p_actor, created_at = now(), branch_id = p_branch, via = coalesce(p_via, x.via),
             folder = coalesce(v_folder, x.folder),
             meta = CASE WHEN v_meta = '{}'::jsonb OR octet_length((x.meta || v_meta)::text) > 20480 THEN x.meta ELSE x.meta || v_meta END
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
      PERFORM app.inbox_storage_room(p_org, v_size);
    END IF;
    v_m := CASE WHEN v_prev IS NOT NULL AND jsonb_typeof(v_prev -> 'meta') = 'object' THEN v_prev -> 'meta' ELSE '{}'::jsonb END;
    -- the caller's meta (e-mail: {mail}) is added; an earlier reading's meta is never dropped for it (the subject first)
    IF v_meta <> '{}'::jsonb THEN
      v_m := CASE WHEN octet_length((v_m || v_meta)::text) <= 20480 THEN v_m || v_meta
                  WHEN v_meta ? 'mail' AND octet_length((v_m || jsonb_build_object('mail', (v_meta -> 'mail') - 'subject'))::text) <= 20480
                    THEN v_m || jsonb_build_object('mail', (v_meta -> 'mail') - 'subject')
                  ELSE v_m END;
    END IF;
    INSERT INTO public.inbox_items (id, org_id, branch_id, source, via, folder, name, mime, size_bytes, sha256, storage_path, state,
                                    dup_of, known_document_id, kind, kind_source, page_types, declaration_stage, extraction_id, meta, created_by)
    VALUES (v_id, p_org, p_branch, p_source, p_via, v_folder, v_name, v_mime, v_size, v_sha,
            p_org::text || '/inbox/' || v_id::text || '/' || app.archive_safe_name(v_name), v_state,
            CASE WHEN v_state = 'duplicate' THEN o.id END, v_doc,
            CASE WHEN v_state = 'duplicate' THEN o.kind WHEN v_prev IS NOT NULL THEN v_prev ->> 'kind' WHEN v_state = 'registered' THEN v_hint END,
            CASE WHEN v_state = 'duplicate' THEN o.kind_source WHEN v_prev IS NOT NULL THEN 'reused'
                 WHEN v_state = 'registered' AND v_hint IS NOT NULL THEN 'name' END,
            CASE WHEN v_prev IS NOT NULL AND jsonb_typeof(v_prev -> 'page_types') = 'array' THEN v_prev -> 'page_types' END,
            CASE WHEN v_prev IS NOT NULL THEN v_prev ->> 'declaration_stage' END,
            CASE WHEN v_prev IS NOT NULL THEN (v_prev ->> 'extraction_id')::uuid END,
            v_m, p_actor)
    RETURNING * INTO i;
  END IF;
  RETURN jsonb_build_object('client_key', p_file ->> 'client_key', 'item_id', i.id, 'storage_path', i.storage_path,
    'state', i.state, 'stored', i.stored_at IS NOT NULL, 'dup_of', i.dup_of, 'again', v_again,
    'known', app.inbox_item_json(i, false) -> 'known',
    'reused', CASE WHEN i.kind_source = 'reused' AND i.state = 'registered' THEN jsonb_build_object('kind', i.kind, 'extraction_id', i.extraction_id) END,
    'upload', i.state = 'registered' AND i.stored_at IS NULL);
END $$;

-- app.inbox_mark_stored_core(i) — from 20261221000100 public.inbox_mark_stored (after the item lock): the object must exist
-- in the bucket with the declared size (MRS_INBOX_NOT_STORED / MRS_INVALID size_bytes); then queued / attachment / ready.
-- Idempotent (a stored item is returned as it is). → the row
CREATE OR REPLACE FUNCTION app.inbox_mark_stored_core(i public.inbox_items) RETURNS public.inbox_items
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_size bigint; v_exists boolean; v_state text; v_warn text; v_read boolean;
BEGIN
  IF i.dup_of IS NOT NULL OR i.known_document_id IS NOT NULL OR i.hidden_at IS NOT NULL THEN PERFORM app.fail('MRS_INBOX_STATE', i.state); END IF;
  IF i.stored_at IS NOT NULL THEN RETURN i; END IF;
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
  RETURN i;
END $$;

-- from 20261221000100_tx_inbox_intake.sql (latest): the same checks, codes and output; the per-file body is now
-- app.inbox_register_one ('manual', auth.uid())
CREATE OR REPLACE FUNCTION public.inbox_register_files(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_branch uuid; v_via text; x jsonb; v_out jsonb := '[]'::jsonb; v_sha text;
  v_name text; v_folder text; v_size numeric; v_hint text; v_mime text; v_ck text;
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
    v_out := v_out || jsonb_build_array(app.inbox_register_one(p_org, v_branch, 'manual', v_via, auth.uid(),
      jsonb_build_object('client_key', v_ck, 'folder', v_folder, 'name', v_name, 'mime', v_mime, 'size', v_size::bigint,
                         'sha256', v_sha, 'kind_hint', v_hint), '{}'::jsonb) - 'upload');
  END LOOP;
  RETURN v_out;
END $$;

-- from 20261221000100_tx_inbox_intake.sql (latest): the same checks, codes and output; the body is now
-- app.inbox_mark_stored_core
CREATE OR REPLACE FUNCTION public.inbox_mark_stored(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.inbox_items;
BEGIN
  i := app.inbox_item_lock(p_item, true);
  i := app.inbox_mark_stored_core(i);
  RETURN app.inbox_item_json(i, true);
END $$;

-- ---------------------------------------------------------------------
-- 4. re-created objects (verbatim; changed lines marked «EM»)
-- ---------------------------------------------------------------------
-- from 20261221000100_tx_inbox_intake.sql (latest), lines changed are marked «EM»: the e-mail messages and their parts are
-- inbox data (test data at a conversion), deleted before the inbox rows they point to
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

-- from 20261218000100_tx_fee_invoices.sql (latest), lines changed are marked «EM»: the mailbox and its sender rules are
-- configuration (kept at a conversion)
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
    'public.tx_mail_box', 'public.tx_mail_senders',                                                     -- EM transactions mailbox (20261222000100): configuration, kept
    -- append-only / log tables
    'public.audit_log', 'public.report_exports', 'app.ai_usage', 'public.operational_alert_runs', 'public.client_errors'
  ]::text[]
$$;

-- ---------------------------------------------------------------------
-- 5. helpers (app.*; revoked from every API role in §8)
-- ---------------------------------------------------------------------
-- the worker identity: service_role (the Edge Function's injected key), never a signed-in user
CREATE OR REPLACE FUNCTION app.tx_mail_service() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' OR auth.uid() IS NOT NULL THEN PERFORM app.fail('MRS_FORBIDDEN'); END IF;
END $$;

-- the start of today (Asia/Riyadh)
CREATE OR REPLACE FUNCTION app.tx_mail_day_start() RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ((now() AT TIME ZONE 'Asia/Riyadh')::date)::timestamp AT TIME ZONE 'Asia/Riyadh'
$$;

-- a normalised e-mail address (lowercase, trimmed) or NULL when it is not one
CREATE OR REPLACE FUNCTION app.tx_mail_norm_address(p text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN lower(btrim(coalesce(p, ''))) ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'
                   AND char_length(btrim(p)) <= 254 THEN lower(btrim(p)) END
$$;

-- the files taken into the inbox today by a box (the daily limit): only the parts that hold, or will hold, bytes (a
-- duplicate / known pointer stores nothing; a part that failed three times took nothing in)
CREATE OR REPLACE FUNCTION app.tx_mail_taken_today(p_box uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::int FROM public.tx_mail_parts p JOIN public.tx_mail_messages m ON m.id = p.message_id
   WHERE m.box_id = p_box AND p.taken_at >= app.tx_mail_day_start() AND p.state IN ('pending','stored')
$$;

-- why a sender is trusted: deny (a deny rule: the address, the domain or a parent domain) | rule (an allow rule: the
-- address or the domain) | client (an active client of the org with that e-mail) | member (an active member of the org
-- with that sign-in e-mail) | none
CREATE OR REPLACE FUNCTION app.tx_mail_sender_basis(p_org uuid, p_from text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_dom text := split_part(coalesce(p_from, ''), '@', 2);
BEGIN
  IF p_from IS NULL OR v_dom = '' THEN RETURN 'none'; END IF;
  IF EXISTS (SELECT 1 FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.hidden_at IS NULL AND s.rule = 'deny'
               AND ((s.kind = 'address' AND s.value_norm = p_from)
                    OR (s.kind = 'domain' AND (v_dom = s.value_norm OR v_dom LIKE '%.' || s.value_norm)))) THEN
    RETURN 'deny';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.hidden_at IS NULL AND s.rule = 'allow'
               AND ((s.kind = 'address' AND s.value_norm = p_from) OR (s.kind = 'domain' AND s.value_norm = v_dom))) THEN
    RETURN 'rule';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients c WHERE c.org_id = p_org AND c.is_active AND lower(btrim(c.email)) = p_from) THEN
    RETURN 'client';
  END IF;
  IF EXISTS (SELECT 1 FROM public.memberships m JOIN auth.users u ON u.id = m.user_id
              WHERE m.org_id = p_org AND m.is_active AND lower(btrim(u.email)) = p_from) THEN
    RETURN 'member';
  END IF;
  RETURN 'none';
END $$;

-- an allow rule for the sender's DOMAIN (an explicit admin choice: trusted without a DMARC pass); a deny rule is checked
-- first by app.tx_mail_sender_basis
CREATE OR REPLACE FUNCTION app.tx_mail_domain_allowed(p_org uuid, p_from text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_from IS NOT NULL AND split_part(p_from, '@', 2) <> '' AND EXISTS (
    SELECT 1 FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.hidden_at IS NULL AND s.rule = 'allow' AND s.kind = 'domain'
       AND s.value_norm = split_part(p_from, '@', 2))
$$;

-- the trust a message's files carry (meta.mail.sender): released (a staff «استلام») | rule / client / member (an address
-- known to the org whose DMARC passed, or an allowed domain) | any
CREATE OR REPLACE FUNCTION app.tx_mail_sender_word(m public.tx_mail_messages) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN m.state = 'released' OR m.released_at IS NOT NULL THEN 'released'
              WHEN m.sender_basis IN ('rule','client','member') AND (m.dmarc = 'pass' OR app.tx_mail_domain_allowed(m.org_id, m.from_norm))
                THEN m.sender_basis
              ELSE 'any' END
$$;

-- a part counts as taken in: stored, known (already a transaction's document), or a duplicate whose inbox row holds the
-- bytes or points to a row that does (a duplicate sharing a row that was never stored is not a success)
CREATE OR REPLACE FUNCTION app.tx_mail_part_ok(p public.tx_mail_parts) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.state IN ('stored','known')
      OR (p.state = 'duplicate' AND EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.id = p.inbox_item_id
                                              AND (i.stored_at IS NOT NULL OR i.dup_of IS NOT NULL OR i.known_document_id IS NOT NULL)))
$$;

-- a message whose parts are all settled: done (something taken in) / failed (every file failed); only accepted /
-- released messages move
CREATE OR REPLACE FUNCTION app.tx_mail_settle(p_msg uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.tx_mail_messages m
     SET state = CASE WHEN EXISTS (SELECT 1 FROM public.tx_mail_parts p WHERE p.message_id = m.id AND p.state = 'failed')
                       AND NOT EXISTS (SELECT 1 FROM public.tx_mail_parts p WHERE p.message_id = m.id AND app.tx_mail_part_ok(p))
                      THEN 'failed' ELSE 'done' END
   WHERE m.id = p_msg AND m.state IN ('accepted','released')
     AND NOT EXISTS (SELECT 1 FROM public.tx_mail_parts p WHERE p.message_id = m.id AND p.state = 'pending');
END $$;

-- the pending parts of an accepted / released message to fetch, within today's limit (the rest: skipped daily_cap)
CREATE OR REPLACE FUNCTION app.tx_mail_fetch_list(b public.tx_mail_box, p_msg uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_left int; v_out jsonb;
BEGIN
  v_left := greatest(b.daily_cap - app.tx_mail_taken_today(b.id), 0);
  UPDATE public.tx_mail_parts p SET state = 'skipped', skip_reason = 'daily_cap'
   WHERE p.message_id = p_msg AND p.state = 'pending' AND p.inbox_item_id IS NULL
     AND p.id NOT IN (SELECT y.id FROM public.tx_mail_parts y WHERE y.message_id = p_msg AND y.state = 'pending' AND y.inbox_item_id IS NULL
                       ORDER BY y.part_no, y.id LIMIT v_left);
  SELECT coalesce(jsonb_agg(jsonb_build_object('part_id', p.id, 'part_no', p.part_no) ORDER BY p.part_no, p.id), '[]'::jsonb) INTO v_out
    FROM public.tx_mail_parts p WHERE p.message_id = p_msg AND p.state = 'pending';
  PERFORM app.tx_mail_settle(p_msg);
  RETURN v_out;
END $$;

-- a part for a worker write: the part, its message and its box locked; NULL box = the box is off (nothing is written)
CREATE OR REPLACE FUNCTION app.tx_mail_part_lock(p_part uuid, OUT pt public.tx_mail_parts, OUT m public.tx_mail_messages,
                                                 OUT b public.tx_mail_box)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  SELECT * INTO pt FROM public.tx_mail_parts x WHERE x.id = p_part FOR UPDATE;
  IF pt.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'part'); END IF;
  SELECT * INTO m FROM public.tx_mail_messages x WHERE x.id = pt.message_id FOR UPDATE;
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.id = m.box_id;
  IF NOT b.enabled OR b.hidden_at IS NOT NULL THEN b := NULL; END IF;
END $$;

-- the box as the page reads it (the contract of tx_mail_box_get)
CREATE OR REPLACE FUNCTION app.tx_mail_box_json(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b public.tx_mail_box; v_t0 timestamptz := app.tx_mail_day_start(); v_box jsonb := NULL; v_today jsonb; v_senders jsonb;
BEGIN
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.org_id = p_org AND x.hidden_at IS NULL;
  IF b.id IS NOT NULL THEN
    v_box := jsonb_build_object('id', b.id, 'address', b.address_norm, 'branch_id', b.branch_id,
      'branch_name', (SELECT r.name_ar FROM public.branches r WHERE r.id = b.branch_id), 'enabled', b.enabled, 'policy', b.policy,
      'daily_cap', b.daily_cap, 'enabled_at', b.enabled_at, 'last_poll_at', b.last_poll_at, 'last_ok_at', b.last_ok_at, 'last_error', b.last_error,
      'connected', b.uidvalidity IS NOT NULL,
      -- the value of the Edge secret MARSA_TX_MAIL_ORG (the mailbox is bound to this org on the server side)
      'org_slug', (SELECT o.slug FROM public.organizations o WHERE o.id = b.org_id));
  END IF;
  -- today's counts; held = every message still waiting for a staff decision (any day: the menu badge)
  SELECT jsonb_build_object(
      'received', (SELECT count(*) FROM public.tx_mail_messages m WHERE m.org_id = p_org AND m.created_at >= v_t0),
      'stored', (SELECT count(*) FROM public.tx_mail_parts p WHERE p.org_id = p_org AND p.state IN ('stored','duplicate','known') AND p.updated_at >= v_t0),
      'held', (SELECT count(*) FROM public.tx_mail_messages m WHERE m.org_id = p_org AND m.state = 'held'),
      'skipped', (SELECT count(*) FROM public.tx_mail_parts p WHERE p.org_id = p_org AND p.state = 'skipped' AND p.skip_reason <> 'denied'
                    AND p.updated_at >= v_t0),
      'failed', (SELECT count(*) FROM public.tx_mail_parts p WHERE p.org_id = p_org AND p.state = 'failed' AND p.updated_at >= v_t0))
    INTO v_today;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'value', CASE WHEN s.kind = 'domain' THEN '@' || s.value_norm ELSE s.value_norm END,
                                               'rule', s.rule, 'note', s.note) ORDER BY s.rule, s.kind, s.value_norm), '[]'::jsonb)
    INTO v_senders FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.hidden_at IS NULL;
  RETURN jsonb_build_object('box', v_box, 'today', v_today, 'senders', v_senders, 'can_admin', app.has_role(p_org, app.msg_admin_roles()));
END $$;

-- a message of the org for a staff decision (triage role), locked
CREATE OR REPLACE FUNCTION app.tx_mail_msg_for_staff(p_org uuid, p_msg uuid) RETURNS public.tx_mail_messages
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.tx_mail_messages;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  SELECT * INTO m FROM public.tx_mail_messages x WHERE x.id = p_msg AND x.org_id = p_org FOR UPDATE;
  IF m.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'message'); END IF;
  RETURN m;
END $$;

-- ---------------------------------------------------------------------
-- 6. service RPCs (the Edge Function tx-mail-intake; service_role only)
-- ---------------------------------------------------------------------
-- tx_mail_cron_ok(p_token) — the header x-tx-mail-token of the scheduled call equals the Vault secret 'tx_mail_cron_token'
-- (compared as SHA-256 digests: the comparison time does not depend on how many leading characters match). → boolean
CREATE OR REPLACE FUNCTION public.tx_mail_cron_ok(p_token text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_secret text;
BEGIN
  PERFORM app.tx_mail_service();
  IF p_token IS NULL OR char_length(p_token) < 32 OR char_length(p_token) > 200 OR to_regclass('vault.decrypted_secrets') IS NULL THEN
    RETURN false;
  END IF;
  EXECUTE 'SELECT s.decrypted_secret FROM vault.decrypted_secrets s WHERE s.name = $1 ORDER BY s.created_at LIMIT 1'
    INTO v_secret USING 'tx_mail_cron_token';
  IF v_secret IS NULL THEN RETURN false; END IF;
  RETURN sha256(convert_to(v_secret, 'UTF8')) = sha256(convert_to(p_token, 'UTF8'));
END $$;

-- tx_mail_run_open(p_address, p_org) — the start of a tick: the box whose address is the function's configured address
-- (the IMAP login) AND whose org is the function's configured org (Edge secret MARSA_TX_MAIL_ORG: the org's slug or id;
-- the mailbox is bound to the org on the platform side, never by an address an org admin typed: a box of another org
-- with that address → forbidden, nothing written), on, not forbidden (re-checked: a msg_channels row added later stops
-- it), no other run holding the lease (4 minutes). → the contract in the header
DROP FUNCTION IF EXISTS public.tx_mail_run_open(text);
CREATE OR REPLACE FUNCTION public.tx_mail_run_open(p_address text, p_org text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_addr text := app.tx_mail_norm_address(p_address); v_org text := lower(btrim(coalesce(p_org, ''))); b public.tx_mail_box;
  v_rel jsonb; v_retry jsonb;
BEGIN
  PERFORM app.tx_mail_service();
  IF v_addr IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'none'); END IF;
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.address_norm = v_addr AND x.hidden_at IS NULL;
  IF b.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'none'); END IF;
  IF v_org = '' OR NOT EXISTS (SELECT 1 FROM public.organizations o WHERE o.id = b.org_id AND (o.slug = v_org OR o.id::text = v_org)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  IF app.tx_mail_address_forbidden(b.address_norm) THEN RETURN jsonb_build_object('ok', false, 'code', 'forbidden'); END IF;
  IF NOT b.enabled THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.id = b.id FOR UPDATE SKIP LOCKED;
  IF b.id IS NULL OR b.lease_until > now() THEN RETURN jsonb_build_object('ok', false, 'code', 'busy'); END IF;
  UPDATE public.tx_mail_box x SET lease_until = now() + interval '4 minutes', last_poll_at = now() WHERE x.id = b.id RETURNING * INTO b;
  SELECT coalesce(jsonb_agg(jsonb_build_object('message_id', m.id, 'uidvalidity', m.uidvalidity, 'uid', m.uid, 'message_key', m.message_key,
                                               'message_id_hdr', m.message_id_hdr, 'from_norm', m.from_norm)
                            ORDER BY m.released_at, m.id), '[]'::jsonb) INTO v_rel
    FROM (SELECT * FROM public.tx_mail_messages y WHERE y.box_id = b.id AND y.state = 'released' ORDER BY y.released_at, y.id LIMIT 10) m;
  SELECT coalesce(jsonb_agg(jsonb_build_object('part_id', z.id, 'message_id', z.message_id, 'uidvalidity', z.uidvalidity, 'uid', z.uid,
                                               'message_key', z.message_key, 'message_id_hdr', z.message_id_hdr, 'from_norm', z.from_norm,
                                               'part_no', z.part_no)
                            ORDER BY z.retried DESC, z.created_at, z.id), '[]'::jsonb) INTO v_retry
    FROM (SELECT p.id, p.message_id, p.part_no, p.created_at, p.attempts > 0 retried, m.uidvalidity, m.uid, m.message_key, m.message_id_hdr,
                 m.from_norm
            FROM public.tx_mail_parts p JOIN public.tx_mail_messages m ON m.id = p.message_id
           WHERE m.box_id = b.id AND m.state = 'accepted' AND p.state = 'pending'
           ORDER BY (p.attempts > 0) DESC, p.created_at, p.id LIMIT 20) z;
  RETURN jsonb_build_object('ok', true, 'box_id', b.id, 'org_id', b.org_id, 'branch_id', b.branch_id, 'uidvalidity', b.uidvalidity,
    'last_uid', b.last_uid, 'max_files_per_msg', 20, 'daily_left', greatest(b.daily_cap - app.tx_mail_taken_today(b.id), 0),
    'released', v_rel, 'retry_parts', v_retry);
END $$;

-- tx_mail_record_message(p_box, p_msg) — one message seen in the mailbox (metadata only). The verdict: a deny rule →
-- denied; DMARC fail → held; an allowed DOMAIN → accepted; an address known to the org (an address allow rule, an active
-- client's e-mail, an active member's sign-in e-mail) → accepted only when DMARC passed (the From header alone is not
-- proof: anyone can write a client's address), else held (accept_all: accepted); else the policy (hold_unknown → held,
-- accept_all → accepted, allowlist_only → denied). Each part is recorded (a skip reason from the function or from here:
-- too large, more than 20 files, the daily limit; a denied message's parts: denied). Idempotent on message_key ('dup');
-- a dup returns the parts still to fetch only for the SAME sender and the same UID (or a new UIDVALIDITY): a message
-- that reuses another's Message-ID never borrows its verdict; a sender denied meanwhile gets nothing more fetched.
-- → {ok, message_id, verdict, fetch:[{part_id, part_no}]} | {ok:false, code:'off'}
CREATE OR REPLACE FUNCTION public.tx_mail_record_message(p_box uuid, p_msg jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_msg, '{}'::jsonb); b public.tx_mail_box; m public.tx_mail_messages; v_key text; v_uv numeric; v_uid numeric;
  v_from text; v_subject text; v_at timestamptz; v_mid text; v_dmarc text; v_basis text; v_state text; v_verdict text; x jsonb;
  v_no text; v_name text; v_mime text; v_size numeric; v_skip text; v_kept int := 0; v_left int; v_nos text[] := '{}'; v_n int := 0;
BEGIN
  PERFORM app.tx_mail_service();
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.id = p_box FOR UPDATE;
  IF b.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'box'); END IF;
  IF NOT b.enabled OR b.hidden_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['message_key','uidvalidity','uid','from','subject','received_at','message_id_hdr','dmarc','parts']);
  v_key := app.ptext(p, 'message_key', 120, true);
  IF v_key !~ '^(mid:[0-9a-f]{40}|uid:[0-9]{1,20}:[0-9]{1,20})$' THEN PERFORM app.fail('MRS_INVALID', 'message_key'); END IF;
  v_uv := app.pnum(p, 'uidvalidity', 9223372036854775807);
  v_uid := app.pnum(p, 'uid', 9223372036854775807);
  IF (v_uv IS NOT NULL AND v_uv <> trunc(v_uv)) OR (v_uid IS NOT NULL AND v_uid <> trunc(v_uid)) THEN PERFORM app.fail('MRS_INVALID', 'uid'); END IF;
  IF jsonb_typeof(p -> 'from') IN ('object','array') OR jsonb_typeof(p -> 'subject') IN ('object','array') THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  v_from := app.tx_mail_norm_address(p ->> 'from');
  v_subject := nullif(left(btrim(regexp_replace(coalesce(p ->> 'subject', ''), '[\x01-\x1F\x7F]', ' ', 'g')), 200), '');
  BEGIN
    v_at := nullif(app.ptext(p, 'received_at', 40), '')::timestamptz;
  EXCEPTION WHEN others THEN
    PERFORM app.fail('MRS_INVALID', 'received_at');
  END;
  v_mid := app.ptext(p, 'message_id_hdr', 200);
  v_dmarc := coalesce(app.ptext(p, 'dmarc', 10), 'none');
  IF NOT app.archive_code_ok('tx_mail_dmarc', v_dmarc) THEN PERFORM app.fail('MRS_INVALID', 'dmarc'); END IF;
  IF p ? 'parts' AND jsonb_typeof(p -> 'parts') IS DISTINCT FROM 'array' AND jsonb_typeof(p -> 'parts') IS DISTINCT FROM 'null' THEN
    PERFORM app.fail('MRS_INVALID', 'parts');
  END IF;
  IF jsonb_typeof(p -> 'parts') = 'array' AND jsonb_array_length(p -> 'parts') > 50 THEN PERFORM app.fail('MRS_INVALID', 'parts'); END IF;

  -- seen before (this tick cut short, a released message fetched again, a new UIDVALIDITY): the parts still to fetch.
  -- Another sender with the same key (a reused Message-ID), or the same key at another UID of the same UIDVALIDITY (a
  -- copy): 'dup', nothing fetched, the row unchanged
  SELECT * INTO m FROM public.tx_mail_messages y WHERE y.box_id = b.id AND y.message_key = v_key FOR UPDATE;
  IF m.id IS NOT NULL THEN
    IF v_from IS DISTINCT FROM m.from_norm THEN
      RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', 'dup', 'fetch', '[]'::jsonb);
    END IF;
    IF v_uv IS NOT NULL AND v_uid IS NOT NULL AND (m.uidvalidity IS DISTINCT FROM v_uv::bigint OR m.uid IS DISTINCT FROM v_uid::bigint) THEN
      IF m.uidvalidity IS NOT DISTINCT FROM v_uv::bigint THEN
        RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', 'dup', 'fetch', '[]'::jsonb);
      END IF;
      UPDATE public.tx_mail_messages y SET uidvalidity = v_uv::bigint, uid = v_uid::bigint WHERE y.id = m.id RETURNING * INTO m;
    END IF;
    -- a deny rule added since (the address or the domain) always wins: the files not fetched yet are skipped
    IF m.state IN ('accepted','released') AND app.tx_mail_sender_basis(b.org_id, m.from_norm) = 'deny' THEN
      UPDATE public.tx_mail_parts q SET state = 'skipped', skip_reason = 'denied'
       WHERE q.message_id = m.id AND q.state = 'pending' AND q.inbox_item_id IS NULL;
      UPDATE public.tx_mail_messages y
         SET state = CASE WHEN EXISTS (SELECT 1 FROM public.tx_mail_parts q WHERE q.message_id = y.id AND app.tx_mail_part_ok(q)) THEN 'done' ELSE 'denied' END
       WHERE y.id = m.id AND NOT EXISTS (SELECT 1 FROM public.tx_mail_parts q WHERE q.message_id = y.id AND q.state = 'pending');
      RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', 'dup', 'fetch', '[]'::jsonb);
    END IF;
    RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', 'dup',
      'fetch', CASE WHEN m.state IN ('accepted','released') THEN app.tx_mail_fetch_list(b, m.id) ELSE '[]'::jsonb END);
  END IF;

  -- the verdict (a known address counts only with a DMARC pass: the From header alone proves nothing)
  v_basis := app.tx_mail_sender_basis(b.org_id, v_from);
  v_verdict := CASE WHEN v_basis = 'deny' THEN 'denied'
                    WHEN v_dmarc = 'fail' THEN 'held'
                    WHEN v_basis IN ('rule','client','member') AND (v_dmarc = 'pass' OR app.tx_mail_domain_allowed(b.org_id, v_from)) THEN 'accept'
                    WHEN b.policy = 'accept_all' THEN 'accept'
                    WHEN v_basis IN ('rule','client','member') THEN 'held'
                    WHEN b.policy = 'allowlist_only' THEN 'denied'
                    ELSE 'held' END;
  v_state := CASE v_verdict WHEN 'accept' THEN 'accepted' ELSE v_verdict END;
  INSERT INTO public.tx_mail_messages (org_id, box_id, message_key, uidvalidity, uid, from_norm, from_domain, subject, received_at,
                                       message_id_hdr, dmarc, sender_basis, state, part_count)
  VALUES (b.org_id, b.id, v_key, v_uv::bigint, v_uid::bigint, v_from, nullif(split_part(coalesce(v_from, ''), '@', 2), ''), v_subject, v_at,
          v_mid, v_dmarc, v_basis, v_state, CASE WHEN jsonb_typeof(p -> 'parts') = 'array' THEN jsonb_array_length(p -> 'parts') ELSE 0 END)
  RETURNING * INTO m;

  -- the parts (validated; the reason a part is not taken in is always recorded)
  v_left := greatest(b.daily_cap - app.tx_mail_taken_today(b.id)
                     - (SELECT count(*)::int FROM public.tx_mail_parts q JOIN public.tx_mail_messages y ON y.id = q.message_id
                         WHERE y.box_id = b.id AND y.state IN ('accepted','released') AND q.state = 'pending' AND q.inbox_item_id IS NULL), 0);
  FOR x IN SELECT y FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p -> 'parts') = 'array' THEN p -> 'parts' ELSE '[]'::jsonb END) y LOOP
    IF jsonb_typeof(x) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'parts'); END IF;
    PERFORM app.only_keys(x, ARRAY['part_no','name','mime','size','inline','skip']);
    v_no := app.ptext(x, 'part_no', 40, true);
    IF v_no !~ '^[0-9]{1,4}(\.[0-9]{1,4}){0,7}$' OR v_no = ANY (v_nos) THEN PERFORM app.fail('MRS_INVALID', 'part_no'); END IF;
    v_nos := v_nos || v_no;
    IF jsonb_typeof(x -> 'name') IN ('object','array') THEN PERFORM app.fail('MRS_INVALID', 'name'); END IF;
    v_name := coalesce(nullif(left(btrim(regexp_replace(coalesce(x ->> 'name', ''), '[\x01-\x1F\x7F/\\]', '_', 'g')), 255), ''), 'file');
    v_mime := left(lower(app.ptext(x, 'mime', 200)), 100);
    v_size := coalesce(app.pnum(x, 'size', 9223372036854775807), 0);
    IF v_size <> trunc(v_size) THEN PERFORM app.fail('MRS_INVALID', 'size'); END IF;
    v_skip := app.ptext(x, 'skip', 20);
    IF v_skip IS NOT NULL AND NOT app.archive_code_ok('tx_mail_skip', v_skip) THEN PERFORM app.fail('MRS_INVALID', 'skip'); END IF;
    -- a denied message: its files are never taken in (recorded as such, never left waiting); the hard limits here too (a
    -- part far above the largest inbox file, base64 included; more than 20 kept files; the day)
    IF v_skip IS NULL AND v_verdict = 'denied' THEN v_skip := 'denied'; END IF;
    IF v_skip IS NULL AND v_size > 36700160 THEN v_skip := 'size'; END IF;
    IF v_skip IS NULL AND v_kept >= 20 THEN v_skip := 'too_many'; END IF;
    IF v_skip IS NULL AND v_verdict = 'accept' AND v_kept >= v_left THEN v_skip := 'daily_cap'; END IF;
    IF v_skip IS NULL THEN v_kept := v_kept + 1; END IF;
    INSERT INTO public.tx_mail_parts (org_id, message_id, part_no, name, mime, claimed_size, state, skip_reason)
    VALUES (b.org_id, m.id, v_no, v_name, v_mime, v_size::bigint, CASE WHEN v_skip IS NULL THEN 'pending' ELSE 'skipped' END, v_skip);
    v_n := v_n + 1;
  END LOOP;

  -- nothing to take in (accepted or held): no_files; a denied message stays denied
  IF v_kept = 0 AND v_verdict IN ('accept','held') THEN
    UPDATE public.tx_mail_messages y SET state = 'no_files' WHERE y.id = m.id RETURNING * INTO m;
    RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', 'no_files', 'fetch', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('ok', true, 'message_id', m.id, 'verdict', v_verdict,
    'fetch', CASE WHEN v_verdict = 'accept'
                  THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('part_id', q.id, 'part_no', q.part_no) ORDER BY q.part_no, q.id), '[]'::jsonb)
                          FROM public.tx_mail_parts q WHERE q.message_id = m.id AND q.state = 'pending')
                  ELSE '[]'::jsonb END);
END $$;

-- tx_mail_begin_file(p_part, {name, mime (sniffed from the bytes), size (decoded), sha256}) — the bytes of a part are in
-- hand: registered through the same inbox pipeline as a manual drop (app.inbox_register_one: 'email', 'mailbox', created_by
-- = the box id, the box's branch, meta.mail). Idempotent: a part that already has its item returns it (an item hidden /
-- turned into a pointer by the staff before its bytes were stored: the part is skipped 'hidden', never left waiting).
-- The sender is checked again (a deny rule added since: skipped 'denied'). The same bytes twice in one message share one
-- inbox row: the second part is a duplicate only once that row holds the bytes; until then it waits on (and may upload)
-- the shared row. → {ok, action upload|duplicate|known|skipped, item_id, storage_path, reason?} | {ok:false, code:'off'}
CREATE OR REPLACE FUNCTION public.tx_mail_begin_file(p_part uuid, p_file jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_file, '{}'::jsonb); r record; pt public.tx_mail_parts; m public.tx_mail_messages; b public.tx_mail_box;
  i public.inbox_items; v_name text; v_mime text; v_size numeric; v_sha text; v_reg jsonb; v_other public.tx_mail_parts; o public.inbox_items;
BEGIN
  PERFORM app.tx_mail_service();
  r := app.tx_mail_part_lock(p_part);
  pt := r.pt; m := r.m; b := r.b;
  IF b.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  IF m.state NOT IN ('accepted','released','done','failed') THEN PERFORM app.fail('MRS_TXMAIL_STATE', m.state); END IF;
  -- again (a tick cut short, a lost answer): the item it already became
  IF pt.inbox_item_id IS NOT NULL THEN
    SELECT * INTO i FROM public.inbox_items x WHERE x.id = pt.inbox_item_id;
    IF pt.state = 'pending' AND i.stored_at IS NOT NULL THEN
      UPDATE public.tx_mail_parts x SET state = 'stored', last_error = NULL WHERE x.id = pt.id RETURNING * INTO pt;
      PERFORM app.tx_mail_settle(m.id);
      RETURN jsonb_build_object('ok', true, 'action', 'duplicate', 'item_id', i.id, 'storage_path', i.storage_path, 'reason', 'already_stored');
    END IF;
    IF pt.state = 'pending' AND (i.state <> 'registered' OR i.dup_of IS NOT NULL OR i.known_document_id IS NOT NULL OR i.hidden_at IS NOT NULL) THEN
      -- hidden (inbox_hide) or no longer the row to upload before its bytes were stored: nothing will ever store it here
      UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'hidden', last_error = NULL WHERE x.id = pt.id;
      PERFORM app.tx_mail_settle(m.id);
      RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', i.id, 'storage_path', NULL, 'reason', 'hidden');
    END IF;
    RETURN jsonb_build_object('ok', true, 'item_id', i.id, 'storage_path', i.storage_path,
      'action', CASE WHEN pt.state = 'pending' AND i.state = 'registered' AND i.stored_at IS NULL AND i.dup_of IS NULL AND i.known_document_id IS NULL
                          AND i.hidden_at IS NULL THEN 'upload'
                     WHEN pt.state = 'known' THEN 'known' WHEN pt.state = 'skipped' THEN 'skipped' ELSE 'duplicate' END);
  END IF;
  IF pt.state <> 'pending' THEN
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', coalesce(pt.skip_reason, pt.state));
  END IF;
  -- a deny rule always wins (added after the message was accepted / released)
  IF app.tx_mail_sender_basis(b.org_id, m.from_norm) = 'deny' THEN
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'denied' WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', 'denied');
  END IF;
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(f, ARRAY['name','mime','size','sha256']);
  IF jsonb_typeof(f -> 'name') IN ('object','array') THEN PERFORM app.fail('MRS_INVALID', 'name'); END IF;
  v_name := coalesce(nullif(left(btrim(regexp_replace(coalesce(f ->> 'name', pt.name), '[\x01-\x1F\x7F/\\]', '_', 'g')), 255), ''), pt.name);
  v_mime := lower(app.ptext(f, 'mime', 100, true));
  v_size := app.pnum(f, 'size', 9223372036854775807);
  IF v_size IS NULL OR v_size < 1 OR v_size <> trunc(v_size) THEN PERFORM app.fail('MRS_INVALID', 'size'); END IF;
  v_sha := lower(coalesce(app.ptext(f, 'sha256', 64), ''));
  IF v_sha !~ '^[0-9a-f]{64}$' THEN PERFORM app.fail('MRS_INVALID', 'sha256'); END IF;
  -- only what the documents bucket accepts (decided by the bytes, never by the headers); never above the inbox's limit;
  -- the day's limit
  IF v_mime NOT IN ('application/pdf','image/jpeg','image/png','image/webp','image/heic',
                    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/csv') THEN
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'type', mime = v_mime WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', 'type');
  END IF;
  IF v_size > 26214400 THEN
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'size' WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', 'size');
  END IF;
  IF app.tx_mail_taken_today(b.id) >= b.daily_cap THEN
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'daily_cap' WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', 'daily_cap');
  END IF;
  -- the same bytes twice in one message: one inbox row shared by both parts. The second part is a duplicate only when
  -- that row already holds the bytes (or is itself a duplicate / known pointer); while the row still waits for its bytes
  -- (the first part's upload not finished, or failed) the second part waits on it too and may upload it; a row hidden
  -- before it was stored: skipped 'hidden'
  SELECT * INTO v_other FROM public.tx_mail_parts x WHERE x.message_id = m.id AND x.sha256 = v_sha AND x.id <> pt.id;
  IF v_other.id IS NOT NULL THEN
    SELECT * INTO o FROM public.inbox_items y WHERE y.id = v_other.inbox_item_id FOR UPDATE;
    IF o.id IS NOT NULL AND (o.stored_at IS NOT NULL OR o.dup_of IS NOT NULL OR o.known_document_id IS NOT NULL) THEN
      UPDATE public.tx_mail_parts x SET state = CASE WHEN o.known_document_id IS NOT NULL THEN 'known' ELSE 'duplicate' END,
             inbox_item_id = o.id, size_bytes = v_size::bigint, mime = v_mime
       WHERE x.id = pt.id;
      PERFORM app.tx_mail_settle(m.id);
      RETURN jsonb_build_object('ok', true, 'action', CASE WHEN o.known_document_id IS NOT NULL THEN 'known' ELSE 'duplicate' END, 'item_id', o.id,
        'storage_path', o.storage_path, 'reason', 'same_message');
    END IF;
    IF o.id IS NOT NULL AND o.state = 'registered' AND o.hidden_at IS NULL THEN
      UPDATE public.tx_mail_parts x SET state = 'pending', inbox_item_id = o.id, size_bytes = v_size::bigint, mime = v_mime WHERE x.id = pt.id;
      RETURN jsonb_build_object('ok', true, 'action', 'upload', 'item_id', o.id, 'storage_path', o.storage_path, 'reason', 'same_message');
    END IF;
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'hidden', size_bytes = v_size::bigint, mime = v_mime WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'action', 'skipped', 'item_id', NULL, 'storage_path', NULL, 'reason', 'hidden');
  END IF;
  v_reg := app.inbox_register_one(b.org_id, b.branch_id, 'email', 'mailbox', b.id,
    jsonb_build_object('name', v_name, 'mime', v_mime, 'size', v_size::bigint, 'sha256', v_sha),
    jsonb_build_object('mail', jsonb_build_object('from', m.from_norm, 'subject', m.subject, 'received_at', m.received_at,
                                                  'message_key', m.message_key, 'dmarc', m.dmarc, 'sender', app.tx_mail_sender_word(m),
                                                  'mailbox', b.address_norm)));
  UPDATE public.tx_mail_parts x SET inbox_item_id = (v_reg ->> 'item_id')::uuid, sha256 = v_sha, size_bytes = v_size::bigint, mime = v_mime,
         taken_at = now(), state = CASE v_reg ->> 'state' WHEN 'duplicate' THEN 'duplicate' WHEN 'known' THEN 'known' ELSE 'pending' END
   WHERE x.id = pt.id;
  PERFORM app.tx_mail_settle(m.id);
  RETURN jsonb_build_object('ok', true, 'item_id', (v_reg ->> 'item_id')::uuid, 'storage_path', v_reg ->> 'storage_path',
    'action', CASE WHEN (v_reg ->> 'upload')::boolean THEN 'upload' WHEN v_reg ->> 'state' = 'known' THEN 'known' ELSE 'duplicate' END);
END $$;

-- tx_mail_finish_file(p_part) — after the upload to the exact storage_path: the inbox item is marked stored (the object
-- must be there with the declared size: MRS_INBOX_NOT_STORED / MRS_INVALID size_bytes) and waits to be read; the part is
-- stored. Idempotent. An item hidden by the staff (or no longer the row to store) before its bytes were stored: the part
-- is skipped 'hidden' (never marked stored without bytes). → {ok, item_id, state queued|attachment|ready|skipped} |
-- {ok:false, code:'off'}
CREATE OR REPLACE FUNCTION public.tx_mail_finish_file(p_part uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; pt public.tx_mail_parts; m public.tx_mail_messages; b public.tx_mail_box; i public.inbox_items;
BEGIN
  PERFORM app.tx_mail_service();
  r := app.tx_mail_part_lock(p_part);
  pt := r.pt; m := r.m; b := r.b;
  IF b.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  IF pt.inbox_item_id IS NULL THEN PERFORM app.fail('MRS_TXMAIL_STATE', pt.state); END IF;
  SELECT * INTO i FROM public.inbox_items x WHERE x.id = pt.inbox_item_id FOR UPDATE;
  IF i.dup_of IS NULL AND i.known_document_id IS NULL AND i.hidden_at IS NULL THEN
    i := app.inbox_mark_stored_core(i);
  END IF;
  IF pt.state = 'pending' AND i.stored_at IS NULL THEN
    UPDATE public.tx_mail_parts x SET state = 'skipped', skip_reason = 'hidden', last_error = NULL WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
    RETURN jsonb_build_object('ok', true, 'item_id', i.id, 'state', 'skipped');
  END IF;
  IF pt.state = 'pending' THEN
    UPDATE public.tx_mail_parts x SET state = 'stored', last_error = NULL WHERE x.id = pt.id;
    PERFORM app.tx_mail_settle(m.id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'item_id', i.id, 'state', i.state);
END $$;

-- tx_mail_part_fail(p_part, p_code) — a part could not be fetched / decoded / uploaded (a fixed code ≤ 60): attempts + 1;
-- the third failure leaves it failed (visible in «ملفات لم تُضف»). A code that can never succeed on a retry (the bytes do
-- not match an accepted type, the decoded file is too large, the part is empty: the tx_mail_skip codes magic_mismatch /
-- size / empty) skips the part at once, with that reason, when it has no inbox item yet.
-- → {ok, attempts, state pending|failed|skipped}
CREATE OR REPLACE FUNCTION public.tx_mail_part_fail(p_part uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; pt public.tx_mail_parts; b public.tx_mail_box; v_code text := lower(btrim(coalesce(p_code, '')));
BEGIN
  PERFORM app.tx_mail_service();
  IF v_code !~ '^[a-z0-9_]{1,60}$' THEN PERFORM app.fail('MRS_INVALID', 'code'); END IF;
  r := app.tx_mail_part_lock(p_part);
  pt := r.pt; b := r.b;
  IF b.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  IF pt.state = 'pending' AND pt.inbox_item_id IS NULL AND v_code IN ('magic_mismatch','size','empty') THEN
    UPDATE public.tx_mail_parts x SET attempts = x.attempts + 1, last_error = v_code, state = 'skipped', skip_reason = v_code
     WHERE x.id = pt.id RETURNING * INTO pt;
    PERFORM app.tx_mail_settle(pt.message_id);
  ELSIF pt.state = 'pending' THEN
    UPDATE public.tx_mail_parts x SET attempts = x.attempts + 1, last_error = v_code,
           state = CASE WHEN x.attempts + 1 >= 3 THEN 'failed' ELSE 'pending' END
     WHERE x.id = pt.id RETURNING * INTO pt;
    PERFORM app.tx_mail_settle(pt.message_id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'attempts', pt.attempts, 'state', pt.state);
END $$;

-- tx_mail_close(p_box, {uidvalidity, last_uid, error}) — the end of a tick: the cursor only moves forward (a new
-- UIDVALIDITY resets it to the value given); last_ok_at or last_error (a fixed code); the lease released. → {ok}
CREATE OR REPLACE FUNCTION public.tx_mail_close(p_box uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); b public.tx_mail_box; v_uv numeric; v_uid numeric; v_err text;
BEGIN
  PERFORM app.tx_mail_service();
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.id = p_box FOR UPDATE;
  IF b.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'box'); END IF;
  IF NOT b.enabled OR b.hidden_at IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'off'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['uidvalidity','last_uid','error']);
  v_uv := app.pnum(p, 'uidvalidity', 9223372036854775807);
  v_uid := app.pnum(p, 'last_uid', 9223372036854775807);
  IF (v_uv IS NOT NULL AND (v_uv <> trunc(v_uv) OR v_uv < 1)) OR (v_uid IS NOT NULL AND v_uid <> trunc(v_uid)) THEN
    PERFORM app.fail('MRS_INVALID', 'cursor');
  END IF;
  v_err := lower(app.ptext(p, 'error', 60));
  IF v_err IS NOT NULL AND v_err !~ '^[a-z0-9_]{1,60}$' THEN PERFORM app.fail('MRS_INVALID', 'error'); END IF;
  UPDATE public.tx_mail_box x SET
         uidvalidity = CASE WHEN v_uv IS NOT NULL THEN v_uv::bigint ELSE x.uidvalidity END,
         last_uid = CASE WHEN v_uid IS NULL THEN x.last_uid
                         WHEN v_uv IS NOT NULL AND x.uidvalidity IS DISTINCT FROM v_uv::bigint THEN v_uid::bigint
                         ELSE greatest(coalesce(x.last_uid, 0), v_uid::bigint) END,
         last_ok_at = CASE WHEN v_err IS NULL THEN now() ELSE x.last_ok_at END,
         last_error = v_err,
         lease_until = NULL
   WHERE x.id = b.id;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ---------------------------------------------------------------------
-- 7. staff RPCs (the «الوارد اليوم» page)
-- ---------------------------------------------------------------------
-- tx_mail_box_get(p_org) — staff who read messages in the org → {box|null, today, senders, can_admin}
CREATE OR REPLACE FUNCTION public.tx_mail_box_get(p_org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_read_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  RETURN app.tx_mail_box_json(p_org);
END $$;

-- tx_mail_box_save(p_org, {address?, branch_id?, policy?, daily_cap?}) — an org admin: creates the box (address and branch
-- required) or changes it. The address cannot change while the box is on (MRS_TXMAIL_STATE); a new address restarts the
-- cursor. MRS_TXMAIL_FORBIDDEN (a shared / platform / messaging address), MRS_TXMAIL_ADDRESS_TAKEN (another org's box).
-- → the box_get shape
CREATE OR REPLACE FUNCTION public.tx_mail_box_save(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); b public.tx_mail_box; v_addr text; v_branch uuid; v_policy text; v_cap numeric;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['address','branch_id','policy','daily_cap']);
  IF p ? 'address' AND p ->> 'address' IS NOT NULL THEN
    v_addr := app.tx_mail_norm_address(app.ptext(p, 'address', 254));
    IF v_addr IS NULL THEN PERFORM app.fail('MRS_INVALID', 'address'); END IF;
  END IF;
  v_branch := app.puuid(p, 'branch_id');
  IF v_branch IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.branches r WHERE r.id = v_branch AND r.org_id = p_org AND r.is_active) THEN
    PERFORM app.fail('MRS_INVALID', 'branch_id');
  END IF;
  v_policy := app.ptext(p, 'policy', 20);
  IF v_policy IS NOT NULL AND NOT app.archive_code_ok('tx_mail_policy', v_policy) THEN PERFORM app.fail('MRS_INVALID', 'policy'); END IF;
  v_cap := app.pnum(p, 'daily_cap', 1000000);
  IF v_cap IS NOT NULL AND (v_cap <> trunc(v_cap) OR v_cap < 1 OR v_cap > 2000) THEN PERFORM app.fail('MRS_INVALID', 'daily_cap'); END IF;
  IF v_addr IS NOT NULL THEN
    IF app.tx_mail_address_forbidden(v_addr) THEN PERFORM app.fail('MRS_TXMAIL_FORBIDDEN'); END IF;
    IF EXISTS (SELECT 1 FROM public.tx_mail_box x WHERE x.address_norm = v_addr AND x.org_id <> p_org) THEN
      PERFORM app.fail('MRS_TXMAIL_ADDRESS_TAKEN');
    END IF;
  END IF;
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.org_id = p_org FOR UPDATE;
  IF b.id IS NULL THEN
    IF v_addr IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'address'); END IF;
    IF v_branch IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'branch_id'); END IF;
    INSERT INTO public.tx_mail_box (org_id, address_norm, branch_id, policy, daily_cap, created_by)
    VALUES (p_org, v_addr, v_branch, coalesce(v_policy, 'hold_unknown'), coalesce(v_cap, 300)::int, auth.uid());
  ELSE
    IF v_addr IS NOT NULL AND v_addr <> b.address_norm AND b.enabled THEN PERFORM app.fail('MRS_TXMAIL_STATE', 'enabled'); END IF;
    UPDATE public.tx_mail_box x SET
           address_norm = coalesce(v_addr, x.address_norm),
           uidvalidity = CASE WHEN v_addr IS NOT NULL AND v_addr <> x.address_norm THEN NULL ELSE x.uidvalidity END,
           last_uid = CASE WHEN v_addr IS NOT NULL AND v_addr <> x.address_norm THEN NULL ELSE x.last_uid END,
           branch_id = coalesce(v_branch, x.branch_id), policy = coalesce(v_policy, x.policy), daily_cap = coalesce(v_cap::int, x.daily_cap),
           hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL
     WHERE x.id = b.id;
  END IF;
  RETURN app.tx_mail_box_json(p_org);
END $$;

-- tx_mail_set_enabled(p_org, {on, reason?}) — on: an org admin, the box saved (MRS_TXMAIL_NOT_CONFIGURED); off
-- («إيقاف الاستلام»): any triage role, with a reason ≤ 300. Off hides nothing and deletes nothing. → the box_get shape
CREATE OR REPLACE FUNCTION public.tx_mail_set_enabled(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); b public.tx_mail_box; v_on boolean; v_why text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['on','reason']);
  IF jsonb_typeof(p -> 'on') IS DISTINCT FROM 'boolean' THEN PERFORM app.fail('MRS_INVALID', 'on'); END IF;
  v_on := (p ->> 'on')::boolean;
  IF v_on THEN
    IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  ELSE
    IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
    v_why := app.ptext(p, 'reason', 300);
    IF v_why IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'reason'); END IF;
  END IF;
  SELECT * INTO b FROM public.tx_mail_box x WHERE x.org_id = p_org AND x.hidden_at IS NULL FOR UPDATE;
  IF b.id IS NULL OR b.address_norm IS NULL OR b.branch_id IS NULL THEN PERFORM app.fail('MRS_TXMAIL_NOT_CONFIGURED'); END IF;
  IF v_on AND NOT b.enabled THEN
    IF app.tx_mail_address_forbidden(b.address_norm) THEN PERFORM app.fail('MRS_TXMAIL_FORBIDDEN'); END IF;
    UPDATE public.tx_mail_box x SET enabled = true, enabled_by = auth.uid(), enabled_at = now(), last_error = NULL WHERE x.id = b.id;
  ELSIF NOT v_on AND b.enabled THEN
    UPDATE public.tx_mail_box x SET enabled = false, disabled_by = auth.uid(), disabled_at = now(), disabled_reason = v_why, lease_until = NULL
     WHERE x.id = b.id;
  END IF;
  RETURN app.tx_mail_box_json(p_org);
END $$;

-- tx_mail_sender_save(p_org, {kind address|domain, value, rule allow|deny, note?}) — an org admin; one live rule per
-- address / domain (saving it again changes its rule). A domain may be given as «@example.com». → {id}
CREATE OR REPLACE FUNCTION public.tx_mail_sender_save(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_kind text; v_value text; v_rule text; v_note text; v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['kind','value','rule','note']);
  v_kind := app.ptext(p, 'kind', 20, true);
  IF NOT app.archive_code_ok('tx_mail_rule_kind', v_kind) THEN PERFORM app.fail('MRS_INVALID', 'kind'); END IF;
  v_rule := app.ptext(p, 'rule', 20, true);
  IF NOT app.archive_code_ok('tx_mail_rule', v_rule) THEN PERFORM app.fail('MRS_INVALID', 'rule'); END IF;
  v_value := lower(app.ptext(p, 'value', 254, true));
  IF v_kind = 'address' THEN
    v_value := app.tx_mail_norm_address(v_value);
  ELSE
    v_value := regexp_replace(v_value, '^@', '');
    IF v_value !~ '^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN v_value := NULL; END IF;
  END IF;
  IF v_value IS NULL THEN PERFORM app.fail('MRS_INVALID', 'value'); END IF;
  v_note := app.ptext(p, 'note', 200);
  SELECT s.id INTO v_id FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.kind = v_kind AND s.value_norm = v_value AND s.hidden_at IS NULL FOR UPDATE;
  IF v_id IS NULL THEN
    INSERT INTO public.tx_mail_senders (org_id, kind, value_norm, rule, note, created_by) VALUES (p_org, v_kind, v_value, v_rule, v_note, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.tx_mail_senders s SET rule = v_rule, note = coalesce(v_note, s.note) WHERE s.id = v_id;
  END IF;
  RETURN jsonb_build_object('id', v_id);
END $$;

-- tx_mail_sender_hide(p_org, p_id) — an org admin: the rule stops applying (hidden, never deleted). → {ok}
CREATE OR REPLACE FUNCTION public.tx_mail_sender_hide(p_org uuid, p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tx_mail_senders s WHERE s.id = p_id AND s.org_id = p_org) THEN PERFORM app.fail('MRS_NOT_FOUND', 'sender'); END IF;
  UPDATE public.tx_mail_senders s SET hidden_at = now(), hidden_by = auth.uid() WHERE s.id = p_id AND s.org_id = p_org AND s.hidden_at IS NULL;
  RETURN jsonb_build_object('ok', true);
END $$;

-- tx_mail_list(p_org, {state held|problems|all, day? (Asia/Riyadh), limit? ≤ 200}) — a triage role. held: every message
-- waiting for «استلام» / «تجاهل» (any day); problems: the day's parts not taken in (skipped / failed; a blocked sender's
-- files are left out: blocking was the staff's own choice) with their message;
-- all: the day's messages. Newest first. → [{id, from, subject, received_at, state, dmarc, sender_basis,
-- parts:[{name, mime, size, state, skip_reason}]}]
CREATE OR REPLACE FUNCTION public.tx_mail_list(p_org uuid, p_payload jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); v_state text; v_day date; v_from timestamptz; v_to timestamptz; v_limit numeric; v_out jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['state','day','limit']);
  v_state := coalesce(app.ptext(p, 'state', 20), 'held');
  IF v_state NOT IN ('held','problems','all') THEN PERFORM app.fail('MRS_INVALID', 'state'); END IF;
  v_day := app.pdate(p, 'day');
  v_limit := coalesce(app.pnum(p, 'limit', 200), 50);
  IF v_limit < 1 OR v_limit <> trunc(v_limit) THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  v_from := CASE WHEN v_day IS NULL THEN app.tx_mail_day_start() ELSE v_day::timestamp AT TIME ZONE 'Asia/Riyadh' END;
  v_to := v_from + interval '1 day';
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'from', z.from_norm, 'subject', z.subject, 'received_at', z.received_at,
      'state', z.state, 'dmarc', z.dmarc, 'sender_basis', z.sender_basis,
      'parts', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'mime', q.mime, 'size', coalesce(q.size_bytes, q.claimed_size),
                                                             'state', q.state, 'skip_reason', q.skip_reason) ORDER BY q.part_no, q.id), '[]'::jsonb)
                  FROM public.tx_mail_parts q WHERE q.message_id = z.id
                   AND (v_state <> 'problems' OR (q.state IN ('skipped','failed') AND q.skip_reason IS DISTINCT FROM 'denied'
                                                  AND q.updated_at >= v_from AND q.updated_at < v_to))))
      ORDER BY z.created_at DESC, z.id DESC), '[]'::jsonb) INTO v_out
    FROM (SELECT m.* FROM public.tx_mail_messages m
           WHERE m.org_id = p_org
             AND CASE v_state
                   WHEN 'held' THEN m.state = 'held'
                   WHEN 'problems' THEN EXISTS (SELECT 1 FROM public.tx_mail_parts q WHERE q.message_id = m.id AND q.state IN ('skipped','failed')
                                                   AND q.skip_reason IS DISTINCT FROM 'denied' AND q.updated_at >= v_from AND q.updated_at < v_to)
                   ELSE m.created_at >= v_from AND m.created_at < v_to END
           ORDER BY m.created_at DESC, m.id DESC LIMIT v_limit::int) z;
  RETURN v_out;
END $$;

-- tx_mail_release(p_org, {message_id, always_allow?}) — «استلام» (a triage role): a held message is fetched on the next
-- tick; always_allow (an org admin) also adds an allow rule for the exact address (it replaces an address deny rule of
-- that sender). A sender still denied (an address or domain deny rule added since the message was held): refused
-- (MRS_TXMAIL_STATE 'denied'; a deny rule always wins). → {ok, state:'released'}
CREATE OR REPLACE FUNCTION public.tx_mail_release(p_org uuid, p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p jsonb := coalesce(p_payload, '{}'::jsonb); m public.tx_mail_messages; v_always boolean; v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_org IS NULL OR NOT app.has_role(p_org, app.msg_triage_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['message_id','always_allow']);
  IF app.puuid(p, 'message_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'message_id'); END IF;
  m := app.tx_mail_msg_for_staff(p_org, app.puuid(p, 'message_id'));
  v_always := coalesce(app.pbool(p, 'always_allow'), false);
  IF v_always AND NOT app.has_role(p_org, app.msg_admin_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'always_allow'); END IF;
  IF m.state = 'released' AND NOT v_always THEN RETURN jsonb_build_object('ok', true, 'state', 'released'); END IF;
  IF m.state NOT IN ('held','released') THEN PERFORM app.fail('MRS_TXMAIL_STATE', m.state); END IF;
  IF v_always THEN
    IF m.from_norm IS NULL THEN PERFORM app.fail('MRS_INVALID', 'from'); END IF;
    SELECT s.id INTO v_id FROM public.tx_mail_senders s WHERE s.org_id = p_org AND s.kind = 'address' AND s.value_norm = m.from_norm AND s.hidden_at IS NULL FOR UPDATE;
    IF v_id IS NULL THEN
      INSERT INTO public.tx_mail_senders (org_id, kind, value_norm, rule, created_by) VALUES (p_org, 'address', m.from_norm, 'allow', auth.uid());
    ELSE
      UPDATE public.tx_mail_senders s SET rule = 'allow' WHERE s.id = v_id;
    END IF;
  END IF;
  IF app.tx_mail_sender_basis(p_org, m.from_norm) = 'deny' THEN PERFORM app.fail('MRS_TXMAIL_STATE', 'denied'); END IF;
  IF m.state = 'held' THEN
    UPDATE public.tx_mail_messages x SET state = 'released', released_by = auth.uid(), released_at = now() WHERE x.id = m.id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'released');
END $$;

-- tx_mail_ignore(p_org, p_message_id) — «تجاهل» (a triage role): a held message is hidden (nothing deleted, nothing fetched).
-- → {ok, state:'ignored'}
CREATE OR REPLACE FUNCTION public.tx_mail_ignore(p_org uuid, p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.tx_mail_messages;
BEGIN
  m := app.tx_mail_msg_for_staff(p_org, p_message_id);
  IF m.state = 'ignored' THEN RETURN jsonb_build_object('ok', true, 'state', 'ignored'); END IF;
  IF m.state <> 'held' THEN PERFORM app.fail('MRS_TXMAIL_STATE', m.state); END IF;
  UPDATE public.tx_mail_messages x SET state = 'ignored', ignored_by = auth.uid(), ignored_at = now() WHERE x.id = m.id;
  RETURN jsonb_build_object('ok', true, 'state', 'ignored');
END $$;

-- ---------------------------------------------------------------------
-- 8. privileges
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION app.inbox_register_one(uuid, uuid, text, text, uuid, jsonb, jsonb), app.inbox_mark_stored_core(public.inbox_items),
  app.tg_tx_mail_codes(), app.tg_tx_mail_box_guard(), app.tx_mail_address_forbidden(text), app.tx_mail_service(), app.tx_mail_day_start(),
  app.tx_mail_norm_address(text), app.tx_mail_taken_today(uuid), app.tx_mail_sender_basis(uuid, text), app.tx_mail_settle(uuid),
  app.tx_mail_domain_allowed(uuid, text), app.tx_mail_sender_word(public.tx_mail_messages), app.tx_mail_part_ok(public.tx_mail_parts),
  app.tx_mail_fetch_list(public.tx_mail_box, uuid), app.tx_mail_part_lock(uuid), app.tx_mail_box_json(uuid),
  app.tx_mail_msg_for_staff(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;
-- CREATE OR REPLACE keeps the re-created functions' privileges; restated
REVOKE EXECUTE ON FUNCTION app.convert_delete_tables(), app.convert_keep_tables() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inbox_register_files(uuid, jsonb), public.inbox_mark_stored(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.inbox_register_files(uuid, jsonb), public.inbox_mark_stored(uuid) TO authenticated;

-- the worker RPCs: service_role only (each also refuses any other identity inside)
REVOKE ALL ON FUNCTION public.tx_mail_cron_ok(text), public.tx_mail_run_open(text, text), public.tx_mail_record_message(uuid, jsonb),
  public.tx_mail_begin_file(uuid, jsonb), public.tx_mail_finish_file(uuid), public.tx_mail_part_fail(uuid, text), public.tx_mail_close(uuid, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tx_mail_cron_ok(text), public.tx_mail_run_open(text, text), public.tx_mail_record_message(uuid, jsonb),
  public.tx_mail_begin_file(uuid, jsonb), public.tx_mail_finish_file(uuid), public.tx_mail_part_fail(uuid, text), public.tx_mail_close(uuid, jsonb)
TO service_role;

-- the staff RPCs: authenticated only
REVOKE ALL ON FUNCTION public.tx_mail_box_get(uuid), public.tx_mail_box_save(uuid, jsonb), public.tx_mail_set_enabled(uuid, jsonb),
  public.tx_mail_sender_save(uuid, jsonb), public.tx_mail_sender_hide(uuid, uuid), public.tx_mail_list(uuid, jsonb),
  public.tx_mail_release(uuid, jsonb), public.tx_mail_ignore(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tx_mail_box_get(uuid), public.tx_mail_box_save(uuid, jsonb), public.tx_mail_set_enabled(uuid, jsonb),
  public.tx_mail_sender_save(uuid, jsonb), public.tx_mail_sender_hide(uuid, uuid), public.tx_mail_list(uuid, jsonb),
  public.tx_mail_release(uuid, jsonb), public.tx_mail_ignore(uuid, uuid)
TO authenticated;

-- ---------------------------------------------------------------------
-- 9. the schedule (guarded: Vault / pg_cron / pg_net may be missing, e.g. local tests). The token is generated here and
-- never printed. The job makes NO request while no box is on (the WHERE EXISTS guard), so it costs nothing until an admin
-- presses «تشغيل الاستلام». cron.schedule(name, …) replaces a job of the same name (re-run safe).
-- ---------------------------------------------------------------------
DO $cron$
DECLARE v_tok text; v_cmd text;
BEGIN
  IF to_regclass('vault.secrets') IS NULL OR to_regclass('vault.decrypted_secrets') IS NULL
     OR to_regprocedure('vault.create_secret(text,text,text,uuid)') IS NULL THEN
    RAISE NOTICE 'TX MAIL: Supabase Vault is not enabled — the cron token and the schedule were not created (see docs/online/TX_MAIL_INTAKE_AR.md)';
    RETURN;
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM vault.secrets WHERE name = $1)' INTO STRICT v_tok USING 'tx_mail_cron_token';
  IF v_tok::boolean IS NOT TRUE THEN
    IF to_regprocedure('extensions.gen_random_bytes(integer)') IS NOT NULL THEN
      EXECUTE 'SELECT encode(extensions.gen_random_bytes(32), ''hex'')' INTO v_tok;
    ELSIF to_regprocedure('public.gen_random_bytes(integer)') IS NOT NULL THEN
      EXECUTE 'SELECT encode(public.gen_random_bytes(32), ''hex'')' INTO v_tok;
    ELSE
      -- gen_random_uuid() draws from the server's strong random source (two of them: 244 random bits)
      v_tok := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
    END IF;
    EXECUTE 'SELECT vault.create_secret($1, $2, $3)' USING v_tok, 'tx_mail_cron_token',
      'The x-tx-mail-token header of the marsa_tx_mail schedule (tx-mail-intake). Generated by 20261222000100; never typed by a person.';
    v_tok := NULL;
    RAISE NOTICE 'TX MAIL: the cron token was generated in Vault (tx_mail_cron_token)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE NOTICE 'TX MAIL: pg_cron / pg_net not enabled — schedule marsa_tx_mail by hand (docs/online/TX_MAIL_INTAKE_AR.md)';
    RETURN;
  END IF;
  EXECUTE 'SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = $1)' INTO STRICT v_tok USING 'project_url';
  IF v_tok::boolean IS NOT TRUE THEN
    RAISE NOTICE 'TX MAIL: Vault has no project_url — schedule marsa_tx_mail by hand (docs/online/TX_MAIL_INTAKE_AR.md)';
    RETURN;
  END IF;
  v_cmd := $c$SELECT net.http_post(
    url := (SELECT s.decrypted_secret FROM vault.decrypted_secrets s WHERE s.name = 'project_url' LIMIT 1) || '/functions/v1/tx-mail-intake/run',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-tx-mail-token', (SELECT s.decrypted_secret FROM vault.decrypted_secrets s WHERE s.name = 'tx_mail_cron_token' LIMIT 1)),
    body := '{}'::jsonb, timeout_milliseconds := 120000)
  WHERE EXISTS (SELECT 1 FROM public.tx_mail_box b WHERE b.enabled AND b.hidden_at IS NULL)$c$;
  EXECUTE 'SELECT cron.schedule($1, $2, $3)' USING 'marsa_tx_mail', '*/3 * * * *', v_cmd;
  RAISE NOTICE 'TX MAIL: schedule marsa_tx_mail (*/3) created; it makes no request while the mailbox is off';
END $cron$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261222000100', 'tx_email_intake')
ON CONFLICT (version) DO NOTHING;
