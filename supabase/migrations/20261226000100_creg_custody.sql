-- =====================================================================
-- 20261226000100_creg_custody — owner ج8 phase 4 (new-tx-flow-redesign-2026-12-01.md §ج8 item 4 + «قواعد»): who holds each
-- empty container and who answers for it — the custody card of a temporary yard, «في طريق الرد», the daily reconciliation of
-- each temporary yard, the shift handover confirmed case by case, escalating alerts that close only with a recorded next
-- action, the responsible person + backup per container, and the shipper-owned (SOC) flag that takes a container out of ج8.
--   1. settings (status_labels; checked by triggers / RPCs against these rows, never by CHECK lists):
--        temp_yard_reason (return_yard_full, no_return_appointment, no_driver, awaiting_instruction, other) ·
--        creg_route_state (with_client, temp_yard, on_way_to_return, returned) · creg_action + next_action, handover ·
--        alert_kind + creg_escalation, creg_impossible, creg_no_owner, creg_stale.
--        The escalation hours are organizations.settings.container_register_rules.escalation_hours (20261224000100; the
--        owner's 72 / 48 / 24 as an editable default); the «not updated» hours are its not_updated_hours (null = off).
--   2. public.container_return_ops — one row per container (staff of the branch read, never a portal client; written only
--        by the RPCs; audited): the responsible person and the backup (active staff of the container's branch, never a
--        client, never the same person), the SOC flag + its note, the planned empty pickup (time + driver), the route state
--        (NULL = not recorded; 'temp_yard' only through a custody card; 'returned' is never stored: it is read from the
--        container's verified return, so this file writes nothing on public.containers).
--   3. public.temp_yard_custody — one row per stay in a temporary yard: yard (a yard party), position, time in, reason,
--        receiver, receipt + photos (documents of the same transaction), note; BEFORE THE DRIVER LEAVES: the pickup assignee
--        + backup, the planned pickup time, the final return yard (or place) — confirm_driver_left refuses without them;
--        then the time out (→ «في طريق الرد»). One open stay per container; a closed stay never changes.
--   4. public.temp_yard_recon — one row per branch / yard / Riyadh day: opening, in, out, expected closing (container
--        numbers, normalised), the numbers counted by the staff, missing + extra (matched by number, not by count), a note
--        (required on any mismatch), prepared / confirmed by. Confirmed = frozen.
--   5. public.shift_handovers + public.shift_handover_items — the outgoing person hands open containers (by default those
--        they are responsible for or back up) to a colleague of the branch; ONLY the receiving person confirms, one case at
--        a time. Nothing changes the responsible person by itself.
--   6. the next action: public.container_followups gains next_action / action_owner_id / action_due_at (kind
--        'next_action', all three required); public.record_next_action. Escalating alerts (app.creg_alert_causes, called
--        from app.alert_causes, re-created from 20261220000100 with lines marked «CR4»): per open container out of the port
--        (not SOC) the due time = the end of the Riyadh day of least(last free day plan, return deadline); one alert per level
--        of escalation_hours (warning; from the second level it names the responsible person and the backup; the last level
--        is critical and «للمشرف»); creg_impossible (critical at once) when the planned pickup is after the due time, or the
--        last level is reached with no pickup planned; creg_no_owner; creg_stale (only when not_updated_hours is set).
--        An escalation alert goes away ONLY when a next action (what, who, by when) is recorded inside its level and its
--        date has not passed; public.resolve_alert (re-created from 20261103000200, lines «CR4») refuses a manual close of
--        a creg_* alert (MRS_NEXT_ACTION_REQUIRED).
--   7. the register reader containers_register re-created from 20261225000100 with lines marked «CR4»: SOC containers are
--        left out (counted in soc_excluded); + responsible / backup, custody, route state, pickup, the last next action;
--        tiles temp_yard, on_way, no_owner, miss_driver, impossible.
--   8. conversion: app.convert_delete_tables re-created from 20261225000100 with a line marked «CR4» (+ the 5 tables);
--        privileges.
-- SENDING / STAGES / DAFTRA: nothing here sends a message (the handover text is the phase-3 'shift_handover' draft), moves a
-- transaction stage, writes public.containers, or writes to Daftra / billing. «تحت الفوترة» / «مغلقة» stay manual; the existing
-- closing guard (containers_verified_chk + verify_empty_return_proof) is not touched.
-- Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS + ADD, ON CONFLICT); re-running on itself leaves an identical
-- catalog; changes no existing row (new tables start empty; the new follow-up columns are NULL).
-- Re-pasting 20261103000200 (resolve_alert), 20261220000100 (alert_causes) or 20261225000100 (containers_register /
-- convert_delete_tables) after this file narrows them again: re-paste this file straight after.
-- Down-path: re-create public.resolve_alert (20261103000200), app.alert_causes (20261220000100), public.containers_register and
--   app.convert_delete_tables (20261225000100) verbatim; DELETE FROM public.operational_alerts WHERE kind LIKE 'creg\_%'; re-add
--   the operational_alerts kind CHECK of 20261128000100; DROP FUNCTION the public RPCs and the app.creg_* helpers / trigger
--   functions of this file (DROP TRIGGER trg_creg_custody ON public.containers first); DROP TABLE public.shift_handover_items, public.shift_handovers, public.temp_yard_recon,
--   public.temp_yard_custody, public.container_return_ops; ALTER TABLE public.container_followups DROP COLUMN next_action,
--   DROP COLUMN action_owner_id, DROP COLUMN action_due_at (after deleting its 'next_action' / 'handover' rows);
--   DELETE FROM public.status_labels WHERE domain IN ('temp_yard_reason','creg_route_state') OR (domain = 'creg_action' AND code IN
--   ('next_action','handover')) OR (domain = 'alert_kind' AND code LIKE 'creg\_%');
--   DELETE FROM public.schema_versions WHERE version = '20261226000100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261225000100') THEN
    RAISE EXCEPTION 'CREG CUSTODY preflight: apply creg_cannot_return (20261225000100) first';
  END IF;
  IF to_regclass('public.container_followups') IS NULL OR to_regclass('public.container_free_time') IS NULL
     OR to_regclass('public.operational_alerts') IS NULL OR to_regprocedure('app.creg_rules(uuid)') IS NULL
     OR to_regprocedure('app.creg_containers_of(jsonb,text[])') IS NULL OR to_regprocedure('app.creg_lock_container(uuid,text[])') IS NULL
     OR to_regprocedure('app.alert_causes(uuid,timestamptz)') IS NULL OR to_regprocedure('public.resolve_alert(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'CREG CUSTODY preflight: creg_free_time / creg_cannot_return / g3 alert objects missing';
  END IF;
END $pre$;

SELECT set_config('lock_timeout', '5s', true);

-- ---------------------------------------------------------------------
-- 1. settings (value lists: rows, not CHECK lists)
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('temp_yard_reason', 'return_yard_full', 1, 'ساحة الإرجاع ممتلئة', 'Return yard full', false),
  ('temp_yard_reason', 'no_return_appointment', 2, 'لا يوجد موعد إرجاع', 'No return appointment', false),
  ('temp_yard_reason', 'no_driver', 3, 'لا يوجد سائق متاح', 'No driver available', false),
  ('temp_yard_reason', 'awaiting_instruction', 4, 'بانتظار تعليمات الوكيل', 'Awaiting the agent''s instruction', false),
  ('temp_yard_reason', 'other', 9, 'سبب آخر', 'Other reason', false),
  ('creg_route_state', 'with_client', 1, 'عند العميل', 'With the client', false),
  ('creg_route_state', 'temp_yard', 2, 'في ساحة مؤقتة', 'In a temporary yard', false),
  ('creg_route_state', 'on_way_to_return', 3, 'في طريق الرد', 'On the way to return', false),
  ('creg_route_state', 'returned', 4, 'أُرجعت', 'Returned', false),
  ('creg_action', 'next_action', 4, 'الإجراء التالي', 'Next action', false),
  ('creg_action', 'handover', 5, 'استلام في تسليم المناوبة', 'Taken over at shift handover', false),
  ('alert_kind', 'creg_escalation', 11, 'تصعيد موعد إرجاع حاوية', 'Container return escalation', false),
  ('alert_kind', 'creg_impossible', 12, 'إرجاع حاوية غير ممكن في الموعد', 'Container return not possible in time', false),
  ('alert_kind', 'creg_no_owner', 13, 'حاوية بلا مسؤول', 'Container without a responsible person', false),
  ('alert_kind', 'creg_stale', 14, 'حاوية لم تُحدَّث', 'Container not updated', false)
ON CONFLICT (domain, code) DO NOTHING;

-- the new alert kinds (the 20261128000100 CHECK, re-created as a superset)
ALTER TABLE public.operational_alerts DROP CONSTRAINT IF EXISTS operational_alerts_kind_check;
ALTER TABLE public.operational_alerts ADD CONSTRAINT operational_alerts_kind_check
  CHECK (kind IN ('docs_missing','appointment_soon','appointment_missed','empty_return_due','empty_return_overdue','exception_open',
                  'declaration_stalled','status_stale','appointment_not_updated',
                  'empty_return_no_deadline',
                  'creg_escalation','creg_impossible','creg_no_owner','creg_stale'));

-- an active staff member of the org whose membership covers the branch (org-wide or this branch); never a client
CREATE OR REPLACE FUNCTION app.creg_is_branch_staff(p_user uuid, p_org uuid, p_branch uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.memberships m JOIN public.organizations o ON o.id = m.org_id AND o.is_active
     WHERE m.user_id = p_user AND m.org_id = p_org AND m.is_active AND m.role = ANY (app.staff_roles())
       AND (m.branch_id IS NULL
            OR (m.branch_id = p_branch AND EXISTS (SELECT 1 FROM public.branches b WHERE b.id = m.branch_id AND b.is_active))))
$$;
CREATE OR REPLACE FUNCTION app.creg_tx_branch(p_tx uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.branch_id FROM public.transactions t WHERE t.id = p_tx
$$;
CREATE OR REPLACE FUNCTION app.creg_user_name(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.full_name FROM public.profiles p WHERE p.id = p_user
$$;
-- an active driver of the org (or NULL)
CREATE OR REPLACE FUNCTION app.creg_check_driver(p_org uuid, p_driver uuid, p_field text) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_driver IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.drivers d WHERE d.id = p_driver AND d.org_id = p_org AND d.is_active) THEN
    PERFORM app.fail('MRS_INVALID', p_field);
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 2. the responsible person, the backup, SOC, the empty pickup, the route state (one row per container)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.container_return_ops (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id    uuid NOT NULL,
  container_id      uuid NOT NULL UNIQUE,
  owner_user_id     uuid,
  backup_user_id    uuid,
  owners_set_by     uuid,
  owners_set_at     timestamptz,
  shipper_owned     boolean NOT NULL DEFAULT false,
  soc_note          text CHECK (char_length(soc_note) <= 500),
  soc_set_by        uuid,
  soc_set_at        timestamptz,
  empty_pickup_at   timestamptz,
  pickup_driver_id  uuid,
  pickup_note       text CHECK (char_length(pickup_note) <= 500),
  plan_updated_at   timestamptz,
  route_state       text,
  route_note        text CHECK (char_length(route_note) <= 500),
  route_changed_at  timestamptz,
  route_changed_by  uuid,
  created_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT container_return_ops_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT container_return_ops_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT container_return_ops_driver_fk FOREIGN KEY (pickup_driver_id, org_id) REFERENCES public.drivers(id, org_id),
  CONSTRAINT container_return_ops_owner_chk CHECK (owner_user_id IS NULL OR backup_user_id IS NULL OR owner_user_id <> backup_user_id),
  CONSTRAINT container_return_ops_soc_chk CHECK (NOT shipper_owned OR soc_note IS NOT NULL),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS container_return_ops_tx_idx ON public.container_return_ops (transaction_id);
CREATE INDEX IF NOT EXISTS container_return_ops_owner_idx ON public.container_return_ops (org_id, owner_user_id);
CREATE INDEX IF NOT EXISTS container_return_ops_backup_idx ON public.container_return_ops (org_id, backup_user_id);
COMMENT ON TABLE public.container_return_ops IS 'owner ج8 phase 4 (20261226000100): per container the responsible person + backup (staff of its branch), the shipper-owned flag (out of ج8), the planned empty pickup (time + driver) and the route state («في طريق الرد»). Staff of the branch read; written only by the RPCs; audited. Never written on public.containers.';

CREATE OR REPLACE FUNCTION app.tg_container_return_ops_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_branch uuid := app.creg_tx_branch(NEW.transaction_id);
BEGIN
  IF NEW.route_state IS NOT NULL AND NOT app.is_code('creg_route_state', NEW.route_state) THEN PERFORM app.fail('MRS_INVALID', 'route_state'); END IF;
  -- people are checked when they are written (a person who leaves later does not block other changes)
  IF NEW.owner_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id)
     AND NOT app.creg_is_branch_staff(NEW.owner_user_id, NEW.org_id, v_branch) THEN
    PERFORM app.fail('MRS_INVALID', 'owner_user_id');
  END IF;
  IF NEW.backup_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.backup_user_id IS DISTINCT FROM OLD.backup_user_id)
     AND NOT app.creg_is_branch_staff(NEW.backup_user_id, NEW.org_id, v_branch) THEN
    PERFORM app.fail('MRS_INVALID', 'backup_user_id');
  END IF;
  IF NEW.owner_user_id = NEW.backup_user_id THEN PERFORM app.fail('MRS_INVALID', 'backup_user_id'); END IF;
  IF TG_OP = 'INSERT' OR NEW.pickup_driver_id IS DISTINCT FROM OLD.pickup_driver_id THEN
    PERFORM app.creg_check_driver(NEW.org_id, NEW.pickup_driver_id, 'pickup_driver_id');
  END IF;
  NEW.soc_note := nullif(btrim(coalesce(NEW.soc_note, '')), '');
  NEW.pickup_note := nullif(btrim(coalesce(NEW.pickup_note, '')), '');
  NEW.route_note := nullif(btrim(coalesce(NEW.route_note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cro_before ON public.container_return_ops;
CREATE TRIGGER trg_cro_before BEFORE INSERT OR UPDATE ON public.container_return_ops
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_return_ops_before();

-- ---------------------------------------------------------------------
-- 3. the custody card of a temporary yard (one row per stay)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.temp_yard_custody (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  transaction_id         uuid NOT NULL,
  container_id           uuid NOT NULL,
  yard_party_id          uuid NOT NULL,
  position               text CHECK (char_length(position) <= 80),
  in_at                  timestamptz NOT NULL,
  reason                 text NOT NULL,
  receiver_name          text NOT NULL CHECK (char_length(receiver_name) BETWEEN 2 AND 120),
  receipt_document_id    uuid,
  photo_document_ids     uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(photo_document_ids) <= 20),
  drop_driver_id         uuid,
  note                   text CHECK (char_length(note) <= 1000),
  pickup_owner_user_id   uuid,
  pickup_backup_user_id  uuid,
  planned_pickup_at      timestamptz,
  final_yard_party_id    uuid,
  final_location         text CHECK (char_length(final_location) <= 120),
  plan_set_by            uuid,
  plan_set_at            timestamptz,
  driver_left_at         timestamptz,
  driver_left_by         uuid,
  out_at                 timestamptz,
  out_by                 uuid,
  out_driver_id          uuid,
  out_note               text CHECK (char_length(out_note) <= 1000),
  opened_by              uuid,
  created_by             uuid,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT temp_yard_custody_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT temp_yard_custody_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT temp_yard_custody_yard_fk FOREIGN KEY (yard_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT temp_yard_custody_final_yard_fk FOREIGN KEY (final_yard_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT temp_yard_custody_receipt_fk FOREIGN KEY (receipt_document_id, org_id) REFERENCES public.documents(id, org_id),
  CONSTRAINT temp_yard_custody_drop_driver_fk FOREIGN KEY (drop_driver_id, org_id) REFERENCES public.drivers(id, org_id),
  CONSTRAINT temp_yard_custody_out_driver_fk FOREIGN KEY (out_driver_id, org_id) REFERENCES public.drivers(id, org_id),
  CONSTRAINT temp_yard_custody_people_chk CHECK (pickup_owner_user_id IS NULL OR pickup_backup_user_id IS NULL OR pickup_owner_user_id <> pickup_backup_user_id),
  -- before the driver leaves: the pickup assignee + backup, the planned pickup time and the final return place
  CONSTRAINT temp_yard_custody_left_chk CHECK (driver_left_at IS NULL OR (pickup_owner_user_id IS NOT NULL AND pickup_backup_user_id IS NOT NULL
                                               AND planned_pickup_at IS NOT NULL AND (final_yard_party_id IS NOT NULL OR final_location IS NOT NULL))),
  CONSTRAINT temp_yard_custody_out_chk CHECK (out_at IS NULL OR (driver_left_at IS NOT NULL AND out_at >= in_at)),
  UNIQUE (id, org_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS temp_yard_custody_open_uniq ON public.temp_yard_custody (container_id) WHERE out_at IS NULL;
CREATE INDEX IF NOT EXISTS temp_yard_custody_tx_idx ON public.temp_yard_custody (transaction_id);
CREATE INDEX IF NOT EXISTS temp_yard_custody_yard_idx ON public.temp_yard_custody (org_id, yard_party_id, in_at);
COMMENT ON TABLE public.temp_yard_custody IS 'owner ج8 phase 4 (20261226000100): the custody card of an empty container in a temporary yard — yard, position, time in, reason, receiver, receipt + photos; before the driver leaves the pickup assignee + backup, the planned pickup and the final return place; then the time out («في طريق الرد»). One open stay per container; a closed stay is frozen. Staff of the branch read; written only by the RPCs.';

CREATE OR REPLACE FUNCTION app.tg_temp_yard_custody_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d uuid; v_branch uuid := app.creg_tx_branch(NEW.transaction_id);
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.out_at IS NOT NULL THEN PERFORM app.fail('MRS_IMMUTABLE', 'custody_closed'); END IF;
  IF NOT app.is_code('temp_yard_reason', NEW.reason) THEN PERFORM app.fail('MRS_INVALID', 'reason'); END IF;
  IF TG_OP = 'INSERT' OR NEW.yard_party_id IS DISTINCT FROM OLD.yard_party_id THEN
    PERFORM app.g3_check_party(NEW.org_id, NEW.yard_party_id, ARRAY['yard','terminal_operator'], 'yard_party_id');
  END IF;
  IF TG_OP = 'INSERT' OR NEW.final_yard_party_id IS DISTINCT FROM OLD.final_yard_party_id THEN
    PERFORM app.g3_check_party(NEW.org_id, NEW.final_yard_party_id, ARRAY['yard','terminal_operator'], 'final_yard_party_id');
  END IF;
  PERFORM app.g3_check_document(NEW.transaction_id, NEW.receipt_document_id, 'receipt_document_id');
  FOREACH d IN ARRAY NEW.photo_document_ids LOOP
    PERFORM app.g3_check_document(NEW.transaction_id, d, 'photo_document_ids');
  END LOOP;
  IF NEW.pickup_owner_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.pickup_owner_user_id IS DISTINCT FROM OLD.pickup_owner_user_id)
     AND NOT app.creg_is_branch_staff(NEW.pickup_owner_user_id, NEW.org_id, v_branch) THEN
    PERFORM app.fail('MRS_INVALID', 'pickup_owner_user_id');
  END IF;
  IF NEW.pickup_backup_user_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.pickup_backup_user_id IS DISTINCT FROM OLD.pickup_backup_user_id)
     AND NOT app.creg_is_branch_staff(NEW.pickup_backup_user_id, NEW.org_id, v_branch) THEN
    PERFORM app.fail('MRS_INVALID', 'pickup_backup_user_id');
  END IF;
  IF NEW.pickup_owner_user_id = NEW.pickup_backup_user_id THEN PERFORM app.fail('MRS_INVALID', 'pickup_backup_user_id'); END IF;
  IF TG_OP = 'INSERT' OR NEW.drop_driver_id IS DISTINCT FROM OLD.drop_driver_id THEN PERFORM app.creg_check_driver(NEW.org_id, NEW.drop_driver_id, 'driver_id'); END IF;
  IF TG_OP = 'INSERT' OR NEW.out_driver_id IS DISTINCT FROM OLD.out_driver_id THEN PERFORM app.creg_check_driver(NEW.org_id, NEW.out_driver_id, 'driver_id'); END IF;
  NEW.position := nullif(btrim(coalesce(NEW.position, '')), '');
  NEW.receiver_name := btrim(NEW.receiver_name);
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  NEW.final_location := nullif(btrim(coalesce(NEW.final_location, '')), '');
  NEW.out_note := nullif(btrim(coalesce(NEW.out_note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_tyc_before ON public.temp_yard_custody;
CREATE TRIGGER trg_tyc_before BEFORE INSERT OR UPDATE ON public.temp_yard_custody
  FOR EACH ROW EXECUTE FUNCTION app.tg_temp_yard_custody_before();

-- ---------------------------------------------------------------------
-- 4. the daily reconciliation of a temporary yard (one row per branch / yard / Riyadh day)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.temp_yard_recon (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id      uuid NOT NULL,
  yard_party_id  uuid NOT NULL,
  day            date NOT NULL,
  opening        text[] NOT NULL DEFAULT '{}'::text[],
  ins            text[] NOT NULL DEFAULT '{}'::text[],
  outs           text[] NOT NULL DEFAULT '{}'::text[],
  expected       text[] NOT NULL DEFAULT '{}'::text[],
  counted        text[],
  missing        text[] NOT NULL DEFAULT '{}'::text[],
  extra          text[] NOT NULL DEFAULT '{}'::text[],
  note           text CHECK (char_length(note) <= 1000),
  prepared_by    uuid,
  prepared_at    timestamptz,
  confirmed_by   uuid,
  confirmed_at   timestamptz,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT temp_yard_recon_branch_fk FOREIGN KEY (branch_id, org_id) REFERENCES public.branches(id, org_id),
  CONSTRAINT temp_yard_recon_yard_fk FOREIGN KEY (yard_party_id, org_id) REFERENCES public.parties(id, org_id),
  CONSTRAINT temp_yard_recon_day_uniq UNIQUE (org_id, branch_id, yard_party_id, day),
  CONSTRAINT temp_yard_recon_confirmed_chk CHECK (confirmed_at IS NULL OR (counted IS NOT NULL AND confirmed_by IS NOT NULL)),
  CONSTRAINT temp_yard_recon_note_chk CHECK (confirmed_at IS NULL OR (cardinality(missing) = 0 AND cardinality(extra) = 0) OR note IS NOT NULL),
  UNIQUE (id, org_id)
);
COMMENT ON TABLE public.temp_yard_recon IS 'owner ج8 phase 4 (20261226000100): the daily reconciliation of a temporary yard — opening + in − out = expected closing (container numbers), the numbers the staff counted, missing / extra matched by number; a note on any mismatch; confirmed = frozen. Staff of the branch read; written only by temp_yard_recon_prepare / temp_yard_recon_confirm.';

CREATE OR REPLACE FUNCTION app.tg_temp_yard_recon_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.confirmed_at IS NOT NULL THEN PERFORM app.fail('MRS_IMMUTABLE', 'recon_confirmed'); END IF;
  IF TG_OP = 'INSERT' OR NEW.yard_party_id IS DISTINCT FROM OLD.yard_party_id THEN
    PERFORM app.g3_check_party(NEW.org_id, NEW.yard_party_id, ARRAY['yard','terminal_operator'], 'yard_party_id');
  END IF;
  NEW.note := nullif(btrim(coalesce(NEW.note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_tyr_before ON public.temp_yard_recon;
CREATE TRIGGER trg_tyr_before BEFORE INSERT OR UPDATE ON public.temp_yard_recon
  FOR EACH ROW EXECUTE FUNCTION app.tg_temp_yard_recon_before();

-- ---------------------------------------------------------------------
-- 5. the shift handover (only the receiving person confirms, one case at a time)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shift_handovers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id     uuid NOT NULL,
  from_user_id  uuid NOT NULL,
  to_user_id    uuid NOT NULL,
  note          text CHECK (char_length(note) <= 1000),
  closed_at     timestamptz,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_handovers_branch_fk FOREIGN KEY (branch_id, org_id) REFERENCES public.branches(id, org_id),
  CONSTRAINT shift_handovers_people_chk CHECK (from_user_id <> to_user_id),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS shift_handovers_branch_idx ON public.shift_handovers (org_id, branch_id, created_at);
CREATE INDEX IF NOT EXISTS shift_handovers_to_idx ON public.shift_handovers (to_user_id) WHERE closed_at IS NULL;
COMMENT ON TABLE public.shift_handovers IS 'owner ج8 phase 4 (20261226000100): a shift handover from one staff member to a colleague of the branch; closed when every case was confirmed by the receiving person. Staff of the branch read; written only by start_shift_handover / confirm_handover_item.';

CREATE TABLE IF NOT EXISTS public.shift_handover_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  handover_id     uuid NOT NULL,
  transaction_id  uuid NOT NULL,
  container_id    uuid NOT NULL,
  summary         text CHECK (char_length(summary) <= 500),
  confirmed_at    timestamptz,
  confirmed_by    uuid,
  confirm_note    text CHECK (char_length(confirm_note) <= 1000),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_handover_items_handover_fk FOREIGN KEY (handover_id, org_id) REFERENCES public.shift_handovers(id, org_id) ON DELETE CASCADE,
  CONSTRAINT shift_handover_items_container_fk FOREIGN KEY (container_id, transaction_id)
    REFERENCES public.containers(id, transaction_id) ON DELETE CASCADE,
  CONSTRAINT shift_handover_items_tx_fk FOREIGN KEY (transaction_id, org_id) REFERENCES public.transactions(id, org_id) ON DELETE CASCADE,
  CONSTRAINT shift_handover_items_uniq UNIQUE (handover_id, container_id),
  CONSTRAINT shift_handover_items_confirmed_chk CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)),
  UNIQUE (id, org_id)
);
CREATE INDEX IF NOT EXISTS shift_handover_items_tx_idx ON public.shift_handover_items (transaction_id);
CREATE INDEX IF NOT EXISTS shift_handover_items_ctr_idx ON public.shift_handover_items (container_id);
COMMENT ON TABLE public.shift_handover_items IS 'owner ج8 phase 4 (20261226000100): one container of a shift handover; confirmed only by the receiving person. Staff of the branch read.';

CREATE OR REPLACE FUNCTION app.tg_shift_handover_items_before() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.confirmed_at IS NOT NULL THEN PERFORM app.fail('MRS_IMMUTABLE', 'handover_item_confirmed'); END IF;
  NEW.confirm_note := nullif(btrim(coalesce(NEW.confirm_note, '')), '');
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_shi_before ON public.shift_handover_items;
CREATE TRIGGER trg_shi_before BEFORE INSERT OR UPDATE ON public.shift_handover_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_shift_handover_items_before();

-- ---------------------------------------------------------------------
-- 6. the next action (what, who, by when) on the follow-up log of phase 3
-- ---------------------------------------------------------------------
ALTER TABLE public.container_followups ADD COLUMN IF NOT EXISTS next_action text;
ALTER TABLE public.container_followups ADD COLUMN IF NOT EXISTS action_owner_id uuid;
ALTER TABLE public.container_followups ADD COLUMN IF NOT EXISTS action_due_at timestamptz;
ALTER TABLE public.container_followups DROP CONSTRAINT IF EXISTS container_followups_next_action_len_chk;
ALTER TABLE public.container_followups ADD CONSTRAINT container_followups_next_action_len_chk CHECK (char_length(next_action) <= 300);
CREATE INDEX IF NOT EXISTS container_followups_next_idx ON public.container_followups (container_id, occurred_at) WHERE kind = 'next_action';

-- a 'next_action' row carries all three (what, who: staff of the container's branch, by when); other kinds carry none
CREATE OR REPLACE FUNCTION app.tg_container_followups_next() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.next_action := nullif(btrim(coalesce(NEW.next_action, '')), '');
  IF NEW.kind = 'next_action' THEN
    IF NEW.next_action IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'next_action'); END IF;
    IF NEW.action_owner_id IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'owner_user_id'); END IF;
    IF NEW.action_due_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'due_at'); END IF;
    IF NOT app.creg_is_branch_staff(NEW.action_owner_id, NEW.org_id, app.creg_tx_branch(NEW.transaction_id)) THEN
      PERFORM app.fail('MRS_INVALID', 'owner_user_id');
    END IF;
  ELSIF NEW.next_action IS NOT NULL OR NEW.action_owner_id IS NOT NULL OR NEW.action_due_at IS NOT NULL THEN
    PERFORM app.fail('MRS_INVALID', 'next_action');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cfu_next ON public.container_followups;
CREATE TRIGGER trg_cfu_next BEFORE INSERT ON public.container_followups
  FOR EACH ROW EXECUTE FUNCTION app.tg_container_followups_next();

-- a verified return while the empty is still in a temporary yard (an open stay) is refused: the staff records the time out
-- first (temp_yard_out), so the yard's daily count never keeps a returned container. Adds a refusal only; writes nothing.
CREATE OR REPLACE FUNCTION app.tg_containers_creg_custody() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.return_status = 'returned_verified' AND OLD.return_status IS DISTINCT FROM 'returned_verified'
     AND EXISTS (SELECT 1 FROM public.temp_yard_custody k WHERE k.container_id = NEW.id AND k.out_at IS NULL) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'custody_open');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_creg_custody ON public.containers;
CREATE TRIGGER trg_creg_custody BEFORE UPDATE OF return_status ON public.containers
  FOR EACH ROW EXECUTE FUNCTION app.tg_containers_creg_custody();

-- common triggers, RLS, grants of the new tables
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['container_return_ops','temp_yard_custody','temp_yard_recon','shift_handovers','shift_handover_items'] LOOP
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
DROP TRIGGER IF EXISTS trg_guard ON public.container_return_ops;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.container_return_ops
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.temp_yard_custody;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.temp_yard_custody
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'transaction_id', 'container_id', 'yard_party_id', 'in_at',
                                                     'opened_by', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.temp_yard_recon;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.temp_yard_recon
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'branch_id', 'yard_party_id', 'day', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.shift_handovers;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.shift_handovers
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'branch_id', 'from_user_id', 'to_user_id', 'created_by', 'created_at');
DROP TRIGGER IF EXISTS trg_guard ON public.shift_handover_items;
CREATE TRIGGER trg_guard BEFORE UPDATE ON public.shift_handover_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_guard_generic('id', 'org_id', 'handover_id', 'transaction_id', 'container_id', 'created_by', 'created_at');

SELECT app.drop_policies(t) FROM unnest(ARRAY['container_return_ops','temp_yard_custody','temp_yard_recon','shift_handovers','shift_handover_items']) t;
-- every staff member of the branch (ops included); never a portal client; no money in these tables
CREATE POLICY container_return_ops_select ON public.container_return_ops FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
CREATE POLICY temp_yard_custody_select ON public.temp_yard_custody FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));
CREATE POLICY temp_yard_recon_select ON public.temp_yard_recon FOR SELECT TO authenticated
  USING (app.has_branch_role(org_id, branch_id, app.staff_roles()));
CREATE POLICY shift_handovers_select ON public.shift_handovers FOR SELECT TO authenticated
  USING (app.has_branch_role(org_id, branch_id, app.staff_roles()));
CREATE POLICY shift_handover_items_select ON public.shift_handover_items FOR SELECT TO authenticated
  USING (app.has_tx_role(transaction_id, app.staff_roles()));

-- ---------------------------------------------------------------------
-- 7. helpers (json, the row of a container, the due time, the reconciliation lists)
-- ---------------------------------------------------------------------
-- the ops row of a container, created empty when missing, locked
CREATE OR REPLACE FUNCTION app.creg_ops_row(p_c public.containers) RETURNS public.container_return_ops
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o public.container_return_ops;
BEGIN
  INSERT INTO public.container_return_ops (org_id, transaction_id, container_id) VALUES (p_c.org_id, p_c.transaction_id, p_c.id)
  ON CONFLICT (container_id) DO NOTHING;
  SELECT * INTO o FROM public.container_return_ops x WHERE x.container_id = p_c.id FOR UPDATE;
  RETURN o;
END $$;
-- the end of the Riyadh day of least(the plan of the last free day, the return deadline) (NULL when both are unknown)
CREATE OR REPLACE FUNCTION app.creg_due_at(p_plan date, p_deadline date) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN least(p_plan, p_deadline) IS NULL THEN NULL
              ELSE ((least(p_plan, p_deadline) + 1)::timestamp AT TIME ZONE 'Asia/Riyadh') END
$$;
CREATE OR REPLACE FUNCTION app.creg_ops_json(o public.container_return_ops) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id', o.id, 'container_id', o.container_id,
    'owner_user_id', o.owner_user_id, 'owner_name', app.creg_user_name(o.owner_user_id),
    'backup_user_id', o.backup_user_id, 'backup_name', app.creg_user_name(o.backup_user_id), 'owners_set_at', o.owners_set_at,
    'shipper_owned', o.shipper_owned, 'soc_note', o.soc_note, 'soc_set_at', o.soc_set_at,
    'empty_pickup_at', o.empty_pickup_at, 'pickup_driver_id', o.pickup_driver_id,
    'pickup_driver_name', (SELECT d.full_name FROM public.drivers d WHERE d.id = o.pickup_driver_id), 'pickup_note', o.pickup_note,
    'route_state', o.route_state, 'route_note', o.route_note, 'route_changed_at', o.route_changed_at, 'updated_at', o.updated_at) END
$$;
CREATE OR REPLACE FUNCTION app.creg_custody_json(k public.temp_yard_custody) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN k.id IS NULL THEN NULL ELSE jsonb_build_object('id', k.id, 'container_id', k.container_id, 'transaction_id', k.transaction_id,
    'yard_party_id', k.yard_party_id, 'yard_name', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = k.yard_party_id),
    'yard_name_en', (SELECT pa.name_en FROM public.parties pa WHERE pa.id = k.yard_party_id),
    'position', k.position, 'in_at', k.in_at, 'reason', k.reason, 'receiver_name', k.receiver_name,
    'receipt_document_id', k.receipt_document_id, 'photo_document_ids', to_jsonb(k.photo_document_ids), 'note', k.note,
    'drop_driver_id', k.drop_driver_id,
    'pickup_owner_user_id', k.pickup_owner_user_id, 'pickup_owner_name', app.creg_user_name(k.pickup_owner_user_id),
    'pickup_backup_user_id', k.pickup_backup_user_id, 'pickup_backup_name', app.creg_user_name(k.pickup_backup_user_id),
    'planned_pickup_at', k.planned_pickup_at, 'final_yard_party_id', k.final_yard_party_id,
    'final_yard_name', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = k.final_yard_party_id), 'final_location', k.final_location,
    'plan_set_at', k.plan_set_at, 'plan_complete', k.pickup_owner_user_id IS NOT NULL AND k.pickup_backup_user_id IS NOT NULL
      AND k.planned_pickup_at IS NOT NULL AND (k.final_yard_party_id IS NOT NULL OR k.final_location IS NOT NULL),
    'driver_left_at', k.driver_left_at, 'out_at', k.out_at, 'out_driver_id', k.out_driver_id, 'out_note', k.out_note,
    'open', k.out_at IS NULL, 'created_at', k.created_at) END
$$;
CREATE OR REPLACE FUNCTION app.creg_na_json(f public.container_followups) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN f.id IS NULL THEN NULL ELSE jsonb_build_object('id', f.id, 'container_id', f.container_id, 'next_action', f.next_action,
    'owner_user_id', f.action_owner_id, 'owner_name', app.creg_user_name(f.action_owner_id), 'due_at', f.action_due_at,
    'note', f.note, 'occurred_at', f.occurred_at, 'by_name', app.creg_user_name(f.created_by)) END
$$;
-- the latest next action of a container (or NULL)
CREATE OR REPLACE FUNCTION app.creg_last_next_action(p_container uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.creg_na_json(f) FROM public.container_followups f
   WHERE f.container_id = p_container AND f.kind = 'next_action'
   ORDER BY f.occurred_at DESC, f.created_at DESC, f.id LIMIT 1
$$;
-- the numbers of the stays of a yard (branch's transactions) on a Riyadh day: opening, in, out, closing (normalised, sorted)
CREATE OR REPLACE FUNCTION app.creg_recon_lists(p_org uuid, p_branch uuid, p_yard uuid, p_day date)
RETURNS TABLE (opening text[], ins text[], outs text[], closing text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH b AS (SELECT (p_day::timestamp AT TIME ZONE 'Asia/Riyadh') AS d0, ((p_day + 1)::timestamp AT TIME ZONE 'Asia/Riyadh') AS d1),
  s AS (SELECT app.rpt_norm_container(c.container_no) AS n, k.in_at, k.out_at
          FROM public.temp_yard_custody k JOIN public.containers c ON c.id = k.container_id
          JOIN public.transactions t ON t.id = k.transaction_id
         WHERE k.org_id = p_org AND t.branch_id = p_branch AND k.yard_party_id = p_yard)
  SELECT coalesce((SELECT array_agg(s.n ORDER BY s.n) FROM s, b WHERE s.in_at < b.d0 AND (s.out_at IS NULL OR s.out_at >= b.d0)), '{}'::text[]),
         coalesce((SELECT array_agg(s.n ORDER BY s.n) FROM s, b WHERE s.in_at >= b.d0 AND s.in_at < b.d1), '{}'::text[]),
         coalesce((SELECT array_agg(s.n ORDER BY s.n) FROM s, b WHERE s.out_at >= b.d0 AND s.out_at < b.d1), '{}'::text[]),
         coalesce((SELECT array_agg(s.n ORDER BY s.n) FROM s, b WHERE s.in_at < b.d1 AND (s.out_at IS NULL OR s.out_at >= b.d1)), '{}'::text[])
$$;
-- a − b as multisets (sorted)
CREATE OR REPLACE FUNCTION app.creg_arr_minus(a text[], b text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(array_agg(z ORDER BY z), '{}'::text[])
    FROM (SELECT x FROM unnest(coalesce(a, '{}'::text[])) x EXCEPT ALL SELECT y FROM unnest(coalesce(b, '{}'::text[])) y) q(z)
$$;
CREATE OR REPLACE FUNCTION app.creg_recon_json(r public.temp_yard_recon) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', r.id, 'branch_id', r.branch_id, 'yard_party_id', r.yard_party_id,
    'yard_name', (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = r.yard_party_id),
    'yard_name_en', (SELECT pa.name_en FROM public.parties pa WHERE pa.id = r.yard_party_id), 'day', r.day,
    'opening', to_jsonb(r.opening), 'ins', to_jsonb(r.ins), 'outs', to_jsonb(r.outs), 'expected', to_jsonb(r.expected),
    'counted', to_jsonb(r.counted), 'missing', to_jsonb(r.missing), 'extra', to_jsonb(r.extra),
    -- counted (or, for a draft, looked at) before the Riyadh day ended: later movements of that day show in the next opening
    'partial_day', r.day >= app.creg_day(coalesce(r.confirmed_at, now())),
    'matched', r.confirmed_at IS NOT NULL AND cardinality(r.missing) = 0 AND cardinality(r.extra) = 0,
    'note', r.note, 'prepared_at', r.prepared_at, 'prepared_by_name', app.creg_user_name(r.prepared_by),
    'confirmed_at', r.confirmed_at, 'confirmed_by_name', app.creg_user_name(r.confirmed_by))
$$;
CREATE OR REPLACE FUNCTION app.creg_handover_json(h public.shift_handovers) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', h.id, 'branch_id', h.branch_id, 'from_user_id', h.from_user_id, 'from_name', app.creg_user_name(h.from_user_id),
    'to_user_id', h.to_user_id, 'to_name', app.creg_user_name(h.to_user_id), 'note', h.note, 'closed_at', h.closed_at, 'created_at', h.created_at,
    'can_confirm', h.to_user_id = auth.uid() AND h.closed_at IS NULL,
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'container_id', i.container_id, 'transaction_id', i.transaction_id,
               'container_no', c.container_no, 'ref', t.ref, 'summary', i.summary, 'confirmed_at', i.confirmed_at,
               'confirmed_by_name', app.creg_user_name(i.confirmed_by), 'confirm_note', i.confirm_note) ORDER BY c.container_no, i.id)
         FROM public.shift_handover_items i JOIN public.containers c ON c.id = i.container_id JOIN public.transactions t ON t.id = i.transaction_id
        WHERE i.handover_id = h.id), '[]'::jsonb))
$$;
-- a branch the caller writes for (transport writers) → its org
CREATE OR REPLACE FUNCTION app.creg_branch_writer(p_branch uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_org uuid;
BEGIN
  SELECT b.org_id INTO v_org FROM public.branches b WHERE b.id = p_branch;
  IF v_org IS NULL OR NOT app.has_branch_role(v_org, p_branch, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'branch'); END IF;
  IF NOT app.has_branch_role(v_org, p_branch, app.transport_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'role'); END IF;
  RETURN v_org;
END $$;

-- ---------------------------------------------------------------------
-- 8. the escalating alerts of the register (called from app.alert_causes)
-- ---------------------------------------------------------------------
-- open shipping-line containers of live sea transactions that left the port, not shipper-owned:
--   creg_escalation:<container>:<hours> — one level of escalation_hours (the smallest level not below the hours left);
--     warning, from the 2nd level naming the responsible person + backup, the last level critical «للمشرف». Gone only when a
--     next action recorded inside the level (occurred_at ≥ due − level hours) still has a date not passed.
--   creg_impossible:<container> — critical at once: the planned pickup is after the due time, or the last level is reached
--     with no pickup planned. Gone when a next action is recorded after the plan (or inside the last level) and not passed.
--   creg_no_owner:<container> — no responsible person.
--   creg_stale:<container> — only when not_updated_hours is set: no change of the container, its ops row, its free time or
--     its follow-ups for that long.
CREATE OR REPLACE FUNCTION app.creg_alert_causes(p_org uuid, p_now timestamptz)
RETURNS TABLE (dedupe_key text, kind text, severity text, branch_id uuid, transaction_id uuid, container_id uuid,
               subject_id uuid, title_ar text, title_en text, due_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH ru AS (SELECT app.creg_rules(p_org) AS r),
  -- the cut-over day (container_register_rules.alerts_from): NULL = the register's alerts are off (so applying this file never
  -- floods the alerts with every old container); else only containers out of the port on or after that Riyadh day
  cut AS (SELECT CASE WHEN jsonb_typeof(ru.r -> 'alerts_from') = 'string'
                      THEN ((ru.r ->> 'alerts_from')::date::timestamp AT TIME ZONE 'Asia/Riyadh') END AS t FROM ru),
  lv AS (SELECT (x.e #>> '{}')::int AS h, x.o::int AS i, jsonb_array_length(ru.r -> 'escalation_hours') AS n
           FROM ru, jsonb_array_elements(ru.r -> 'escalation_hours') WITH ORDINALITY x(e, o)),
  base AS (
    SELECT c.id, c.container_no, c.updated_at AS c_upd, t.id AS tx, t.branch_id AS br, t.ref,
           app.creg_due_at(ft.plan_lfd, c.return_deadline) AS due,
           ro.owner_user_id, ro.backup_user_id, ro.empty_pickup_at, ro.plan_updated_at, ro.updated_at AS ro_upd, ft.updated_at AS ft_upd,
           ky.planned_pickup_at, ky.plan_set_at,
           (SELECT max(f.occurred_at) FROM public.container_followups f WHERE f.container_id = c.id) AS fu_last
      FROM public.containers c
      JOIN public.transactions t ON t.id = c.transaction_id
      LEFT JOIN public.container_free_time ft ON ft.container_id = c.id
      LEFT JOIN public.container_return_ops ro ON ro.container_id = c.id
      LEFT JOIN public.temp_yard_custody ky ON ky.container_id = c.id AND ky.out_at IS NULL
      CROSS JOIN cut
     WHERE c.org_id = p_org AND t.org_id = p_org AND t.mode = 'sea' AND NOT coalesce(t.is_draft, false) AND t.cancelled_at IS NULL
       AND coalesce(t.cargo_unit_type, 'container') <> 'roro' AND c.container_type IS DISTINCT FROM 'LCL'
       AND NOT coalesce(ro.shipper_owned, false)
       AND c.return_status IN ('pending','evidence_submitted','disputed')
       AND (c.gate_out_at IS NOT NULL OR c.delivered_at IS NOT NULL OR c.operational_state IN ('gated_out','delivered'))
       AND cut.t IS NOT NULL AND coalesce(c.gate_out_at, c.delivered_at, c.created_at) >= cut.t),
  esc AS (
    SELECT b.*, l.h, l.i, l.n, extract(epoch FROM (b.due - p_now)) / 3600.0 AS left_h
      FROM base b
      JOIN LATERAL (SELECT lv.* FROM lv WHERE extract(epoch FROM (b.due - p_now)) / 3600.0 <= lv.h ORDER BY lv.h LIMIT 1) l ON true
     WHERE b.due IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.container_followups f
                        WHERE f.container_id = b.id AND f.kind = 'next_action'
                          AND f.occurred_at >= b.due - make_interval(hours => l.h) AND f.action_due_at >= p_now)),
  imp AS (
    SELECT b.*, coalesce(b.planned_pickup_at, b.empty_pickup_at) AS pick, (SELECT min(lv.h) FROM lv) AS last_h
      FROM base b WHERE b.due IS NOT NULL),
  imp2 AS (
    SELECT i.* FROM imp i
     WHERE ((i.pick IS NOT NULL AND i.pick > i.due) OR (i.pick IS NULL AND i.due - p_now <= make_interval(hours => i.last_h)))
       AND NOT EXISTS (SELECT 1 FROM public.container_followups f
                        WHERE f.container_id = i.id AND f.kind = 'next_action' AND f.action_due_at >= p_now
                          AND f.occurred_at >= CASE WHEN i.pick IS NOT NULL THEN coalesce(greatest(i.plan_updated_at, i.plan_set_at), '-infinity'::timestamptz)
                                                    ELSE i.due - make_interval(hours => i.last_h) END))
  SELECT 'creg_escalation:' || e.id || ':' || e.h, 'creg_escalation', CASE WHEN e.i = e.n THEN 'critical' ELSE 'warning' END,
         e.br, e.tx, e.id, e.id,
         CASE WHEN e.left_h <= 0 THEN 'فات آخر موعد لإرجاع الحاوية الفارغة ' ELSE 'بقي أقل من ' || e.h || ' ساعة على آخر موعد لإرجاع الحاوية الفارغة ' END
           || e.container_no || ' — ' || e.ref
           || CASE WHEN e.i >= 2 THEN ' — المسؤول: ' || coalesce(app.creg_user_name(e.owner_user_id), 'غير محدد')
                                      || '، البديل: ' || coalesce(app.creg_user_name(e.backup_user_id), 'غير محدد') ELSE '' END
           || CASE WHEN e.i = e.n THEN ' — للمشرف' ELSE '' END || ' — سجّل الإجراء التالي',
         CASE WHEN e.left_h <= 0 THEN 'Empty return deadline passed ' ELSE 'Less than ' || e.h || ' h to the empty return deadline ' END
           || e.container_no || ' — ' || e.ref
           || CASE WHEN e.i >= 2 THEN ' — responsible: ' || coalesce(app.creg_user_name(e.owner_user_id), 'not set')
                                      || ', backup: ' || coalesce(app.creg_user_name(e.backup_user_id), 'not set') ELSE '' END
           || CASE WHEN e.i = e.n THEN ' — for the supervisor' ELSE '' END || ' — record the next action',
         e.due
    FROM esc e
  UNION ALL
  SELECT 'creg_impossible:' || i.id, 'creg_impossible', 'critical', i.br, i.tx, i.id, i.id,
         'إرجاع الحاوية الفارغة ' || i.container_no || ' غير ممكن في الموعد — ' || i.ref
           || CASE WHEN i.pick IS NOT NULL THEN ' — الاستلام المخطط بعد آخر موعد' ELSE ' — لا يوجد استلام مخطط' END || ' — سجّل الإجراء التالي',
         'Empty return of ' || i.container_no || ' not possible in time — ' || i.ref
           || CASE WHEN i.pick IS NOT NULL THEN ' — the planned pickup is after the deadline' ELSE ' — no pickup planned' END || ' — record the next action',
         i.due
    FROM imp2 i
  UNION ALL
  SELECT 'creg_no_owner:' || b.id, 'creg_no_owner', 'warning', b.br, b.tx, b.id, b.id,
         'حاوية بلا مسؤول ' || b.container_no || ' — ' || b.ref || ' — حدّد المسؤول وبديله',
         'Container without a responsible person ' || b.container_no || ' — ' || b.ref || ' — set the responsible person and the backup',
         b.due
    FROM base b WHERE b.owner_user_id IS NULL
  UNION ALL
  SELECT 'creg_stale:' || b.id, 'creg_stale', 'warning', b.br, b.tx, b.id, b.id,
         'حاوية لم تُحدَّث منذ أكثر من ' || (ru.r ->> 'not_updated_hours') || ' ساعة ' || b.container_no || ' — ' || b.ref,
         'Container not updated for more than ' || (ru.r ->> 'not_updated_hours') || ' h ' || b.container_no || ' — ' || b.ref,
         greatest(b.c_upd, b.ro_upd, b.ft_upd, b.fu_last) + make_interval(hours => (ru.r ->> 'not_updated_hours')::int)
    FROM base b CROSS JOIN ru
   WHERE jsonb_typeof(ru.r -> 'not_updated_hours') = 'number'
     AND greatest(b.c_upd, b.ro_upd, b.ft_upd, b.fu_last) < p_now - make_interval(hours => (ru.r ->> 'not_updated_hours')::int)
$$;

-- from 20261220000100_tx_archive_entry.sql (latest), lines changed are marked «CR4»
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
  UNION ALL                                                                                      -- CR4
  -- CR4: the register's escalating alerts (owner ج8 phase 4)
  SELECT g.* FROM app.creg_alert_causes(p_org, p_now) g                                          -- CR4
  ) z (dedupe_key, kind, severity, branch_id, transaction_id, container_id, subject_id, title_ar, title_en, due_at)
  -- LI: no alert for an imported billed / closed transaction
   WHERE NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = z.transaction_id   -- AR
                        AND (app.li_quiet_tx(t.import_run_id, t.operational_status) OR (t.is_archive AND t.import_run_id IS NULL)))  -- AR
$$;

-- from 20261103000200_g3_operations.sql (latest), lines changed are marked «CR4»
CREATE OR REPLACE FUNCTION public.resolve_alert(p_id uuid, p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_a public.operational_alerts; v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_a FROM public.operational_alerts a WHERE a.id = p_id FOR UPDATE;
  IF v_a.id IS NULL OR NOT app.has_tx_role(v_a.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND'); END IF;
  -- a register alert closes only with a recorded next action (record_next_action), never by hand     -- CR4
  IF v_a.kind LIKE 'creg\_%' AND v_a.status <> 'resolved' THEN PERFORM app.fail('MRS_NEXT_ACTION_REQUIRED', v_a.kind); END IF; -- CR4
  IF v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'note'); END IF;
  IF char_length(v_note) > 1000 THEN PERFORM app.fail('MRS_TOO_LONG', 'note'); END IF;
  IF v_a.status = 'resolved' THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'resolved'); END IF;
  UPDATE public.operational_alerts a SET status = 'resolved', resolved_by = auth.uid(), resolved_at = now(),
         resolution = 'manual', note = v_note
   WHERE a.id = v_a.id RETURNING * INTO v_a;
  RETURN app.alert_json(v_a);
END $$;

-- ---------------------------------------------------------------------
-- 9. RPCs — the responsible person, SOC, the pickup, the route (transport writers of the branch)
-- ---------------------------------------------------------------------
-- set_container_owners(p_container, p {owner_user_id, backup_user_id}) — both required, staff of the container's branch, not the
--   same person. → {ops}
CREATE OR REPLACE FUNCTION public.set_container_owners(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; o public.container_return_ops; v_owner uuid; v_backup uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['owner_user_id','backup_user_id']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_owner := app.puuid(p, 'owner_user_id');
  v_backup := app.puuid(p, 'backup_user_id');
  IF v_owner IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'owner_user_id'); END IF;
  IF v_backup IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'backup_user_id'); END IF;
  o := app.creg_ops_row(v_c);
  UPDATE public.container_return_ops x SET owner_user_id = v_owner, backup_user_id = v_backup, owners_set_by = auth.uid(), owners_set_at = now()
   WHERE x.id = o.id RETURNING * INTO o;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (o.org_id, o.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'owners_set', 'container_id', v_c.id, 'container_no', v_c.container_no,
                             'owner_user_id', v_owner, 'backup_user_id', v_backup));
  RETURN jsonb_build_object('ops', app.creg_ops_json(o));
END $$;

-- set_container_soc(p_container, p {shipper_owned, note}) — the shipper owns the container (SOC): out of ج8 (register, creg_*
--   alerts, phase-5 checks). The note (why / what proves it) is required both ways. → {ops}
CREATE OR REPLACE FUNCTION public.set_container_soc(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; o public.container_return_ops; v_soc boolean; v_note text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['shipper_owned','note']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  IF jsonb_typeof(p -> 'shipper_owned') IS DISTINCT FROM 'boolean' THEN PERFORM app.fail('MRS_REQUIRED', 'shipper_owned'); END IF;
  v_soc := (p ->> 'shipper_owned')::boolean;
  v_note := app.ptext(p, 'note', 500);
  IF v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'note'); END IF;
  o := app.creg_ops_row(v_c);
  IF o.shipper_owned = v_soc THEN PERFORM app.fail('MRS_INVALID', 'no_change'); END IF;
  UPDATE public.container_return_ops x SET shipper_owned = v_soc, soc_note = v_note, soc_set_by = auth.uid(), soc_set_at = now()
   WHERE x.id = o.id RETURNING * INTO o;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (o.org_id, o.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'soc_set', 'container_id', v_c.id, 'container_no', v_c.container_no, 'shipper_owned', v_soc, 'note', v_note));
  RETURN jsonb_build_object('ops', app.creg_ops_json(o));
END $$;

-- set_empty_pickup(p_container, p {empty_pickup_at | null, pickup_driver_id?, note?}) — the planned pickup of the empty (from the
--   client); null clears it. → {ops}
CREATE OR REPLACE FUNCTION public.set_empty_pickup(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; o public.container_return_ops; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['empty_pickup_at','pickup_driver_id','note']);
  IF NOT (p ? 'empty_pickup_at') THEN PERFORM app.fail('MRS_REQUIRED', 'empty_pickup_at'); END IF;
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  IF v_c.return_status IN ('returned_verified','waived') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_c.return_status); END IF;
  v_at := app.pts(p, 'empty_pickup_at');
  o := app.creg_ops_row(v_c);
  UPDATE public.container_return_ops x SET empty_pickup_at = v_at, pickup_driver_id = CASE WHEN v_at IS NULL THEN NULL ELSE app.puuid(p, 'pickup_driver_id') END,
         pickup_note = app.ptext(p, 'note', 500), plan_updated_at = now()
   WHERE x.id = o.id RETURNING * INTO o;
  RETURN jsonb_build_object('ops', app.creg_ops_json(o));
END $$;

-- set_container_route(p_container, p {route_state: with_client | on_way_to_return (or a later code of the settings list), note?}) —
--   'temp_yard' only through temp_yard_in, 'returned' only through the verified proof; refused while a custody stay is open. → {ops}
CREATE OR REPLACE FUNCTION public.set_container_route(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; o public.container_return_ops; v_state text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['route_state','note']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_state := app.ptext(p, 'route_state', 40);
  IF v_state IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'route_state'); END IF;
  IF v_state IN ('temp_yard','returned') OR NOT app.is_code('creg_route_state', v_state) THEN PERFORM app.fail('MRS_INVALID', 'route_state'); END IF;
  IF v_c.return_status IN ('returned_verified','waived') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_c.return_status); END IF;
  IF EXISTS (SELECT 1 FROM public.temp_yard_custody k WHERE k.container_id = v_c.id AND k.out_at IS NULL) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'custody_open');
  END IF;
  o := app.creg_ops_row(v_c);
  UPDATE public.container_return_ops x SET route_state = v_state, route_note = app.ptext(p, 'note', 500), route_changed_at = now(), route_changed_by = auth.uid()
   WHERE x.id = o.id RETURNING * INTO o;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (o.org_id, o.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'route_set', 'container_id', v_c.id, 'container_no', v_c.container_no, 'route_state', v_state));
  RETURN jsonb_build_object('ops', app.creg_ops_json(o));
END $$;

-- ---------------------------------------------------------------------
-- 10. RPCs — the custody card of a temporary yard
-- ---------------------------------------------------------------------
-- temp_yard_in(p_container, p {yard_party_id, in_at, reason, receiver_name, position?, receipt_document_id?, photo_document_ids?,
--   driver_id?, note?, idempotencyKey?}) — the empty is put down in a temporary yard (→ route 'temp_yard'). → the stay
CREATE OR REPLACE FUNCTION public.temp_yard_in(p_container uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_c public.containers; v_key uuid; v_replay jsonb; v_at timestamptz; k public.temp_yard_custody; o public.container_return_ops; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['yard_party_id','in_at','reason','receiver_name','position','receipt_document_id','photo_document_ids',
                                 'driver_id','note','idempotencyKey']);
  v_c := app.creg_lock_container(p_container, app.transport_writer_roles());
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('temp_yard_in', v_key, jsonb_build_object('container', p_container, 'p', p - 'idempotencyKey'), v_c.org_id);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO v_c FROM public.containers c WHERE c.id = v_c.id FOR UPDATE;
  IF v_c.return_status IN ('returned_verified','waived') THEN PERFORM app.fail('MRS_BAD_TRANSITION', v_c.return_status); END IF;
  IF EXISTS (SELECT 1 FROM public.temp_yard_custody x WHERE x.container_id = v_c.id AND x.out_at IS NULL) THEN
    PERFORM app.fail('MRS_BAD_TRANSITION', 'custody_open');
  END IF;
  IF app.puuid(p, 'yard_party_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'yard_party_id'); END IF;
  v_at := app.pts(p, 'in_at');
  IF v_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'in_at'); END IF;
  IF v_at > now() + interval '1 hour' THEN PERFORM app.fail('MRS_INVALID', 'in_at'); END IF;
  IF app.ptext(p, 'reason', 40) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'reason'); END IF;
  IF app.ptext(p, 'receiver_name', 120) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'receiver_name'); END IF;
  INSERT INTO public.temp_yard_custody (org_id, transaction_id, container_id, yard_party_id, position, in_at, reason, receiver_name,
                                        receipt_document_id, photo_document_ids, drop_driver_id, note, opened_by)
  VALUES (v_c.org_id, v_c.transaction_id, v_c.id, app.puuid(p, 'yard_party_id'), app.ptext(p, 'position', 80), v_at, app.ptext(p, 'reason', 40),
          app.ptext(p, 'receiver_name', 120), app.puuid(p, 'receipt_document_id'), coalesce(app.rx_uuid_list(p, 'photo_document_ids'), '{}'::uuid[]),
          app.puuid(p, 'driver_id'), app.ptext(p, 'note', 1000), auth.uid())
  RETURNING * INTO k;
  o := app.creg_ops_row(v_c);
  UPDATE public.container_return_ops x SET route_state = 'temp_yard', route_note = NULL, route_changed_at = now(), route_changed_by = auth.uid()
   WHERE x.id = o.id;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (k.org_id, k.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'temp_yard_in', 'custody_id', k.id, 'container_id', v_c.id, 'container_no', v_c.container_no,
                             'yard_party_id', k.yard_party_id, 'in_at', k.in_at));
  v_res := app.creg_custody_json(k);
  RETURN app.idem_finish('temp_yard_in', v_key, v_res);
END $$;

-- the open stay p_id, locked through its container (transport writers) → the stay
CREATE OR REPLACE FUNCTION app.creg_lock_custody(p_id uuid) RETURNS public.temp_yard_custody
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.temp_yard_custody;
BEGIN
  SELECT * INTO k FROM public.temp_yard_custody x WHERE x.id = p_id;
  IF k.id IS NULL OR NOT app.has_tx_role(k.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'custody'); END IF;
  PERFORM app.creg_lock_container(k.container_id, app.transport_writer_roles());
  SELECT * INTO k FROM public.temp_yard_custody x WHERE x.id = p_id FOR UPDATE;
  IF k.out_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'custody_closed'); END IF;
  RETURN k;
END $$;

-- set_custody_plan(p_id, p {pickup_owner_user_id, pickup_backup_user_id, planned_pickup_at, final_yard_party_id? | final_location?})
--   — the plan written BEFORE the driver leaves (all four required); may be changed while the stay is open. → the stay
CREATE OR REPLACE FUNCTION public.set_custody_plan(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.temp_yard_custody; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['pickup_owner_user_id','pickup_backup_user_id','planned_pickup_at','final_yard_party_id','final_location']);
  k := app.creg_lock_custody(p_id);
  IF app.puuid(p, 'pickup_owner_user_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'pickup_owner_user_id'); END IF;
  IF app.puuid(p, 'pickup_backup_user_id') IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'pickup_backup_user_id'); END IF;
  v_at := app.pts(p, 'planned_pickup_at');
  IF v_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'planned_pickup_at'); END IF;
  IF v_at < k.in_at THEN PERFORM app.fail('MRS_INVALID', 'planned_pickup_at'); END IF;
  IF app.puuid(p, 'final_yard_party_id') IS NULL AND app.ptext(p, 'final_location', 120) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'final_yard_party_id'); END IF;
  UPDATE public.temp_yard_custody x
     SET pickup_owner_user_id = app.puuid(p, 'pickup_owner_user_id'), pickup_backup_user_id = app.puuid(p, 'pickup_backup_user_id'),
         planned_pickup_at = v_at, final_yard_party_id = app.puuid(p, 'final_yard_party_id'),
         final_location = coalesce(app.ptext(p, 'final_location', 120), (SELECT left(pa.name_ar, 120) FROM public.parties pa WHERE pa.id = app.puuid(p, 'final_yard_party_id') AND pa.org_id = k.org_id)),
         plan_set_by = auth.uid(), plan_set_at = now()
   WHERE x.id = k.id RETURNING * INTO k;
  RETURN app.creg_custody_json(k);
END $$;

-- confirm_driver_left(p_id, p {left_at?, driver_id?}) — the driver who put the empty down leaves; refused until the plan is
--   complete (MRS_REQUIRED custody_plan). → the stay
CREATE OR REPLACE FUNCTION public.confirm_driver_left(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.temp_yard_custody; v_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  p := coalesce(p, '{}'::jsonb);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['left_at','driver_id']);
  k := app.creg_lock_custody(p_id);
  IF k.driver_left_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'driver_left'); END IF;
  IF k.pickup_owner_user_id IS NULL OR k.pickup_backup_user_id IS NULL OR k.planned_pickup_at IS NULL
     OR (k.final_yard_party_id IS NULL AND k.final_location IS NULL) THEN
    PERFORM app.fail('MRS_REQUIRED', 'custody_plan');
  END IF;
  v_at := coalesce(app.pts(p, 'left_at'), now());
  IF v_at > now() + interval '1 hour' OR v_at < k.in_at THEN PERFORM app.fail('MRS_INVALID', 'left_at'); END IF;
  UPDATE public.temp_yard_custody x SET driver_left_at = v_at, driver_left_by = auth.uid(),
         drop_driver_id = coalesce(app.puuid(p, 'driver_id'), x.drop_driver_id)
   WHERE x.id = k.id RETURNING * INTO k;
  RETURN app.creg_custody_json(k);
END $$;

-- temp_yard_out(p_id, p {out_at, driver_id?, note?}) — the empty leaves the temporary yard for the return (→ «في طريق الرد»);
--   refused before the driver who put it down left (MRS_BAD_TRANSITION driver_not_left). → the stay
CREATE OR REPLACE FUNCTION public.temp_yard_out(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE k public.temp_yard_custody; v_at timestamptz; v_c public.containers; o public.container_return_ops;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['out_at','driver_id','note']);
  k := app.creg_lock_custody(p_id);
  IF k.driver_left_at IS NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'driver_not_left'); END IF;
  v_at := app.pts(p, 'out_at');
  IF v_at IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'out_at'); END IF;
  IF v_at > now() + interval '1 hour' OR v_at < k.in_at THEN PERFORM app.fail('MRS_INVALID', 'out_at'); END IF;
  UPDATE public.temp_yard_custody x SET out_at = v_at, out_by = auth.uid(), out_driver_id = app.puuid(p, 'driver_id'), out_note = app.ptext(p, 'note', 1000)
   WHERE x.id = k.id RETURNING * INTO k;
  SELECT * INTO v_c FROM public.containers c WHERE c.id = k.container_id;
  o := app.creg_ops_row(v_c);
  UPDATE public.container_return_ops x SET route_state = 'on_way_to_return', route_note = NULL, route_changed_at = now(), route_changed_by = auth.uid()
   WHERE x.id = o.id;
  INSERT INTO public.transaction_events (org_id, transaction_id, event_type, visible_to_client, actor, payload)
  VALUES (k.org_id, k.transaction_id, 'container_return', false, auth.uid(),
          jsonb_build_object('op', 'temp_yard_out', 'custody_id', k.id, 'container_id', v_c.id, 'container_no', v_c.container_no, 'out_at', k.out_at));
  RETURN app.creg_custody_json(k);
END $$;

-- list_container_ops(p_tx) — staff of the transaction: {containers [{id, container_no, return_status, returned, ops, custody
--   (the open stay), stays (all), next_action}], staff [{user_id, full_name}] (staff of the branch, for the pickers), can_write}
CREATE OR REPLACE FUNCTION public.list_container_ops(p_tx uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_t public.transactions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO v_t FROM public.transactions t WHERE t.id = p_tx;
  IF v_t.id IS NULL OR NOT app.has_tx_role(v_t.id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'transaction'); END IF;
  RETURN jsonb_build_object(
    'containers', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'container_no', c.container_no, 'return_status', c.return_status,
               'returned', c.return_status = 'returned_verified',
               'route_state', CASE WHEN c.return_status = 'returned_verified' THEN 'returned' ELSE ro.route_state END,
               'ops', app.creg_ops_json(ro),
               'custody', (SELECT app.creg_custody_json(k) FROM public.temp_yard_custody k WHERE k.container_id = c.id AND k.out_at IS NULL),
               'stays', coalesce((SELECT jsonb_agg(app.creg_custody_json(k) ORDER BY k.in_at DESC) FROM public.temp_yard_custody k WHERE k.container_id = c.id), '[]'::jsonb),
               'next_action', app.creg_last_next_action(c.id)) ORDER BY c.container_no)
        FROM public.containers c LEFT JOIN public.container_return_ops ro ON ro.container_id = c.id
       WHERE c.transaction_id = v_t.id), '[]'::jsonb),
    'staff', coalesce((SELECT jsonb_agg(jsonb_build_object('user_id', s.user_id, 'full_name', s.full_name) ORDER BY s.full_name NULLS LAST, s.user_id)
                         FROM (SELECT m.user_id, max(pr.full_name) AS full_name FROM public.memberships m LEFT JOIN public.profiles pr ON pr.id = m.user_id
                                WHERE app.creg_is_branch_staff(m.user_id, v_t.org_id, v_t.branch_id) AND m.org_id = v_t.org_id
                                GROUP BY m.user_id) s), '[]'::jsonb),
    'can_write', v_t.cancelled_at IS NULL AND app.has_branch_role(v_t.org_id, v_t.branch_id, app.transport_writer_roles()));
END $$;

-- list_temp_yard_custody(p_org, p {branch_id?, yard_party_id?, open_only? (default true), limit? ≤ 1000}) — staff (branch scope):
--   {items [stay + container_no, ref, branch_id, owner names], yards [{id, name_ar, name_en}] (yard parties of the org), total}
CREATE OR REPLACE FUNCTION public.list_temp_yard_custody(p_org uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p, '{}'::jsonb); v_scope uuid[]; v_branch uuid; v_yard uuid; v_open boolean; v_lim int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['branch_id','yard_party_id','open_only','limit']);
  v_scope := app.rpt_scope(p_org, app.staff_roles());
  v_branch := app.puuid(f, 'branch_id');
  v_yard := app.puuid(f, 'yard_party_id');
  v_open := coalesce((f ->> 'open_only')::boolean, true);
  v_lim := coalesce(app.pnum(f, 'limit', 1000)::int, 500);
  RETURN jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.in_at, x.no) FROM (
        SELECT app.creg_custody_json(k) || jsonb_build_object('container_no', c.container_no, 'ref', t.ref, 'branch_id', t.branch_id) AS j,
               k.in_at, c.container_no AS no
          FROM public.temp_yard_custody k JOIN public.containers c ON c.id = k.container_id JOIN public.transactions t ON t.id = k.transaction_id
         WHERE k.org_id = p_org AND (v_scope IS NULL OR t.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR t.branch_id = v_branch)
           AND (v_yard IS NULL OR k.yard_party_id = v_yard) AND (NOT v_open OR k.out_at IS NULL)
         ORDER BY k.in_at, c.container_no LIMIT v_lim) x), '[]'::jsonb),
    'yards', coalesce((SELECT jsonb_agg(jsonb_build_object('id', pa.id, 'name_ar', pa.name_ar, 'name_en', pa.name_en) ORDER BY pa.name_ar)
                         FROM public.parties pa WHERE pa.org_id = p_org AND pa.is_active AND pa.kinds && ARRAY['yard','terminal_operator']), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------
-- 11. RPCs — the daily reconciliation of a temporary yard
-- ---------------------------------------------------------------------
-- temp_yard_recon_prepare(p_branch, p_yard, p_day) — transport writers of the branch: the lists of that Riyadh day (not a future
--   day); a confirmed day is returned unchanged, a draft is refreshed. → the day
CREATE OR REPLACE FUNCTION public.temp_yard_recon_prepare(p_branch uuid, p_yard uuid, p_day date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_org uuid; r public.temp_yard_recon; l record;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  v_org := app.creg_branch_writer(p_branch);
  IF p_yard IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'yard_party_id'); END IF;
  PERFORM app.g3_check_party(v_org, p_yard, ARRAY['yard','terminal_operator'], 'yard_party_id');
  IF p_day IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'day'); END IF;
  IF p_day > app.creg_day(now()) THEN PERFORM app.fail('MRS_INVALID', 'day'); END IF;
  SELECT * INTO r FROM public.temp_yard_recon x WHERE x.org_id = v_org AND x.branch_id = p_branch AND x.yard_party_id = p_yard AND x.day = p_day FOR UPDATE;
  IF r.confirmed_at IS NOT NULL THEN RETURN app.creg_recon_json(r); END IF;
  SELECT * INTO l FROM app.creg_recon_lists(v_org, p_branch, p_yard, p_day);
  INSERT INTO public.temp_yard_recon (org_id, branch_id, yard_party_id, day, opening, ins, outs, expected, prepared_by, prepared_at)
  VALUES (v_org, p_branch, p_yard, p_day, l.opening, l.ins, l.outs, l.closing, auth.uid(), now())
  ON CONFLICT (org_id, branch_id, yard_party_id, day) DO UPDATE
    SET opening = EXCLUDED.opening, ins = EXCLUDED.ins, outs = EXCLUDED.outs, expected = EXCLUDED.expected,
        prepared_by = EXCLUDED.prepared_by, prepared_at = EXCLUDED.prepared_at
  RETURNING * INTO r;
  RETURN app.creg_recon_json(r);
END $$;

-- temp_yard_recon_confirm(p_id, p {counted [container numbers], note?}) — transport writers of the branch: the numbers counted in
--   the yard; the lists are refreshed, then missing = expected − counted and extra = counted − expected BY NUMBER; any
--   mismatch needs the note (MRS_NOTE_REQUIRED recon_mismatch). Confirmed = frozen. → the day
CREATE OR REPLACE FUNCTION public.temp_yard_recon_confirm(p_id uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.temp_yard_recon; l record; v_counted text[]; v_missing text[]; v_extra text[]; v_note text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['counted','note']);
  SELECT * INTO r FROM public.temp_yard_recon x WHERE x.id = p_id;
  IF r.id IS NULL OR NOT app.has_branch_role(r.org_id, r.branch_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'recon'); END IF;
  PERFORM app.creg_branch_writer(r.branch_id);
  SELECT * INTO r FROM public.temp_yard_recon x WHERE x.id = p_id FOR UPDATE;
  IF r.confirmed_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'recon_confirmed'); END IF;
  IF jsonb_typeof(p -> 'counted') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'counted') > 2000 THEN PERFORM app.fail('MRS_INVALID', 'counted'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p -> 'counted') e WHERE jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') > 20) THEN
    PERFORM app.fail('MRS_INVALID', 'counted');
  END IF;
  SELECT coalesce(array_agg(n ORDER BY n), '{}'::text[]) INTO v_counted
    FROM (SELECT app.rpt_norm_container(e #>> '{}') AS n FROM jsonb_array_elements(p -> 'counted') e) q WHERE n IS NOT NULL;
  SELECT * INTO l FROM app.creg_recon_lists(r.org_id, r.branch_id, r.yard_party_id, r.day);
  v_missing := app.creg_arr_minus(l.closing, v_counted);
  v_extra := app.creg_arr_minus(v_counted, l.closing);
  v_note := app.ptext(p, 'note', 1000);
  IF (cardinality(v_missing) > 0 OR cardinality(v_extra) > 0) AND v_note IS NULL THEN PERFORM app.fail('MRS_NOTE_REQUIRED', 'recon_mismatch'); END IF;
  UPDATE public.temp_yard_recon x
     SET opening = l.opening, ins = l.ins, outs = l.outs, expected = l.closing, counted = v_counted, missing = v_missing, extra = v_extra,
         note = v_note, confirmed_by = auth.uid(), confirmed_at = now()
   WHERE x.id = r.id RETURNING * INTO r;
  RETURN app.creg_recon_json(r);
END $$;

-- list_temp_yard_recon(p_org, p {branch_id?, yard_party_id?, from?, to?, limit? ≤ 400}) — staff (branch scope): {items}
CREATE OR REPLACE FUNCTION public.list_temp_yard_recon(p_org uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p, '{}'::jsonb); v_scope uuid[]; v_branch uuid; v_yard uuid; v_from date; v_to date; v_lim int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['branch_id','yard_party_id','from','to','limit']);
  v_scope := app.rpt_scope(p_org, app.staff_roles());
  v_branch := app.puuid(f, 'branch_id');
  v_yard := app.puuid(f, 'yard_party_id');
  BEGIN
    v_from := nullif(f ->> 'from', '')::date;
    v_to := nullif(f ->> 'to', '')::date;
  EXCEPTION WHEN others THEN
    PERFORM app.fail('MRS_INVALID', 'from');
  END;
  v_lim := coalesce(app.pnum(f, 'limit', 400)::int, 60);
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(x.j ORDER BY x.day DESC, x.yn) FROM (
      SELECT app.creg_recon_json(r) AS j, r.day, (SELECT pa.name_ar FROM public.parties pa WHERE pa.id = r.yard_party_id) AS yn
        FROM public.temp_yard_recon r
       WHERE r.org_id = p_org AND (v_scope IS NULL OR r.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR r.branch_id = v_branch)
         AND (v_yard IS NULL OR r.yard_party_id = v_yard) AND (v_from IS NULL OR r.day >= v_from) AND (v_to IS NULL OR r.day <= v_to)
       ORDER BY r.day DESC LIMIT v_lim) x), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------
-- 12. RPCs — the shift handover
-- ---------------------------------------------------------------------
-- start_shift_handover(p_branch, p {to_user_id, container_ids?, note?, idempotencyKey?}) — a transport writer of the branch hands
--   open containers to a colleague of the same branch (not themselves): the given ones (of this branch), else every open one
--   they are responsible for or back up (not SOC) whose other person is the receiver (or not set). A container with a
--   responsible person or backup goes only to one of them (MRS_INVALID not_backup): «البديل يؤكد استلام كل حالة».
--   None → MRS_INVALID no_containers. → the handover with its items
CREATE OR REPLACE FUNCTION public.start_shift_handover(p_branch uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_org uuid; v_to uuid; v_ids uuid[]; v_key uuid; v_replay jsonb; h public.shift_handovers; v_res jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['to_user_id','container_ids','note','idempotencyKey']);
  v_org := app.creg_branch_writer(p_branch);
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('start_shift_handover', v_key, jsonb_build_object('branch', p_branch, 'p', p - 'idempotencyKey'), v_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  v_to := app.puuid(p, 'to_user_id');
  IF v_to IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'to_user_id'); END IF;
  IF v_to = auth.uid() OR NOT app.creg_is_branch_staff(v_to, v_org, p_branch) THEN PERFORM app.fail('MRS_INVALID', 'to_user_id'); END IF;
  IF p ? 'container_ids' THEN
    v_ids := app.rx_uuid_list(p, 'container_ids');
    IF v_ids IS NULL OR (SELECT count(*) FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
                          WHERE c.id = ANY (v_ids) AND t.branch_id = p_branch AND t.org_id = v_org AND t.cancelled_at IS NULL
                            AND c.return_status IN ('pending','evidence_submitted','disputed')) <> cardinality(v_ids) THEN
      PERFORM app.fail('MRS_INVALID', 'container_ids');
    END IF;
  ELSE
    SELECT array_agg(c.id ORDER BY c.container_no) INTO v_ids
      FROM public.containers c JOIN public.transactions t ON t.id = c.transaction_id
      JOIN public.container_return_ops ro ON ro.container_id = c.id
     WHERE t.org_id = v_org AND t.branch_id = p_branch AND t.cancelled_at IS NULL AND NOT coalesce(t.is_draft, false)
       AND c.return_status IN ('pending','evidence_submitted','disputed') AND NOT ro.shipper_owned
       AND (ro.owner_user_id = auth.uid() OR ro.backup_user_id = auth.uid())
       -- only the containers whose other person (the backup, or the responsible person) is the receiver or not set
       AND (CASE WHEN ro.owner_user_id = auth.uid() THEN ro.backup_user_id ELSE ro.owner_user_id END IS NULL
            OR v_to = CASE WHEN ro.owner_user_id = auth.uid() THEN ro.backup_user_id ELSE ro.owner_user_id END);
  END IF;
  IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN PERFORM app.fail('MRS_INVALID', 'no_containers'); END IF;
  -- «البديل يؤكد استلام كل حالة»: a container with a responsible person or a backup is handed only to one of them (the
  -- receiver confirms each case); a container with neither may go to any staff member of the branch
  IF EXISTS (SELECT 1 FROM public.container_return_ops ro
              WHERE ro.container_id = ANY (v_ids) AND (ro.owner_user_id IS NOT NULL OR ro.backup_user_id IS NOT NULL)
                AND v_to IS DISTINCT FROM ro.owner_user_id AND v_to IS DISTINCT FROM ro.backup_user_id) THEN
    PERFORM app.fail('MRS_INVALID', 'not_backup');
  END IF;
  INSERT INTO public.shift_handovers (org_id, branch_id, from_user_id, to_user_id, note)
  VALUES (v_org, p_branch, auth.uid(), v_to, app.ptext(p, 'note', 1000)) RETURNING * INTO h;
  INSERT INTO public.shift_handover_items (org_id, handover_id, transaction_id, container_id, summary)
  SELECT v_org, h.id, c.transaction_id, c.id, left((app.creg_last_next_action(c.id) ->> 'next_action'), 500)
    FROM public.containers c WHERE c.id = ANY (v_ids);
  v_res := app.creg_handover_json(h);
  RETURN app.idem_finish('start_shift_handover', v_key, v_res);
END $$;

-- confirm_handover_item(p_item, p {note?}) — ONLY the receiving person confirms a case (MRS_FORBIDDEN not_receiver otherwise);
--   a follow-up row 'handover' is written; the handover closes when every case is confirmed. → the handover
CREATE OR REPLACE FUNCTION public.confirm_handover_item(p_item uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i public.shift_handover_items; h public.shift_handovers;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  p := coalesce(p, '{}'::jsonb);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['note']);
  SELECT * INTO i FROM public.shift_handover_items x WHERE x.id = p_item;
  IF i.id IS NULL OR NOT app.has_tx_role(i.transaction_id, app.staff_roles()) THEN PERFORM app.fail('MRS_NOT_FOUND', 'handover_item'); END IF;
  SELECT * INTO h FROM public.shift_handovers x WHERE x.id = i.handover_id FOR UPDATE;
  IF h.to_user_id IS DISTINCT FROM auth.uid() THEN PERFORM app.fail('MRS_FORBIDDEN', 'not_receiver'); END IF;
  SELECT * INTO i FROM public.shift_handover_items x WHERE x.id = p_item FOR UPDATE;
  IF i.confirmed_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'confirmed'); END IF;
  UPDATE public.shift_handover_items x SET confirmed_at = now(), confirmed_by = auth.uid(), confirm_note = app.ptext(p, 'note', 1000)
   WHERE x.id = i.id RETURNING * INTO i;
  INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note, created_by)
  VALUES (i.org_id, i.transaction_id, i.container_id, 'handover', coalesce(i.confirm_note, 'handover'), auth.uid());
  IF NOT EXISTS (SELECT 1 FROM public.shift_handover_items x WHERE x.handover_id = h.id AND x.confirmed_at IS NULL) THEN
    UPDATE public.shift_handovers x SET closed_at = now() WHERE x.id = h.id RETURNING * INTO h;
  END IF;
  RETURN app.creg_handover_json(h);
END $$;

-- list_shift_handovers(p_org, p {branch_id?, status? open (default) | all, limit? ≤ 200}) — staff (branch scope): {items}
CREATE OR REPLACE FUNCTION public.list_shift_handovers(p_org uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p, '{}'::jsonb); v_scope uuid[]; v_branch uuid; v_status text; v_lim int;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(f) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(f, ARRAY['branch_id','status','limit']);
  v_scope := app.rpt_scope(p_org, app.staff_roles());
  v_branch := app.puuid(f, 'branch_id');
  v_status := coalesce(app.ptext(f, 'status', 10), 'open');
  IF v_status NOT IN ('open','all') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  v_lim := coalesce(app.pnum(f, 'limit', 200)::int, 50);
  RETURN jsonb_build_object('items', coalesce((SELECT jsonb_agg(app.creg_handover_json(h) ORDER BY h.created_at DESC, h.id) FROM (
      SELECT x.* FROM public.shift_handovers x
       WHERE x.org_id = p_org AND (v_scope IS NULL OR x.branch_id = ANY (v_scope)) AND (v_branch IS NULL OR x.branch_id = v_branch)
         AND (v_status = 'all' OR x.closed_at IS NULL)
       ORDER BY x.created_at DESC, x.id LIMIT v_lim) h), '[]'::jsonb),
    -- the staff of each branch in the caller's scope (to pick the receiving person / the owner of a next action)
    'staff', coalesce((SELECT jsonb_agg(jsonb_build_object('branch_id', s.branch_id, 'user_id', s.user_id, 'full_name', s.full_name)
                                ORDER BY s.branch_id, s.full_name NULLS LAST, s.user_id)
                         FROM (SELECT DISTINCT br.id AS branch_id, m.user_id, pr.full_name
                                 FROM public.branches br JOIN public.memberships m ON m.org_id = br.org_id
                                 LEFT JOIN public.profiles pr ON pr.id = m.user_id
                                WHERE br.org_id = p_org AND br.is_active AND (v_scope IS NULL OR br.id = ANY (v_scope))
                                  AND (v_branch IS NULL OR br.id = v_branch)
                                  AND app.creg_is_branch_staff(m.user_id, p_org, br.id)) s), '[]'::jsonb),
    'me', auth.uid());
END $$;

-- ---------------------------------------------------------------------
-- 13. RPC — the next action (the only way the register's alerts close)
-- ---------------------------------------------------------------------
-- record_next_action(p {container_ids, next_action, owner_user_id, due_at, note?, idempotencyKey?}) — transport writers of every
--   container's branch: what will be done, who does it (staff of each container's branch), by when (not in the past).
--   One follow-up row per container; the alerts of those containers go away at the next refresh. → {items}
CREATE OR REPLACE FUNCTION public.record_next_action(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ids uuid[]; v_key uuid; v_replay jsonb; v_org uuid; v_due timestamptz; v_owner uuid; v_res jsonb; c public.containers;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  PERFORM app.only_keys(p, ARRAY['container_ids','next_action','owner_user_id','due_at','note','idempotencyKey']);
  v_ids := app.creg_containers_of(p, app.transport_writer_roles());
  SELECT x.org_id INTO v_org FROM public.containers x WHERE x.id = v_ids[1];
  v_key := app.idem_key_from(p);
  v_replay := app.idem_begin('record_next_action', v_key, p - 'idempotencyKey', v_org);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  IF app.ptext(p, 'next_action', 300) IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'next_action'); END IF;
  v_owner := app.puuid(p, 'owner_user_id');
  IF v_owner IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'owner_user_id'); END IF;
  v_due := app.pts(p, 'due_at');
  IF v_due IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'due_at'); END IF;
  IF v_due < now() THEN PERFORM app.fail('MRS_INVALID', 'due_at'); END IF;
  WITH ins AS (
    INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note, next_action, action_owner_id, action_due_at, created_by)
    SELECT x.org_id, x.transaction_id, x.id, 'next_action', app.ptext(p, 'note', 1000), app.ptext(p, 'next_action', 300), v_owner, v_due, auth.uid()
      FROM public.containers x WHERE x.id = ANY (v_ids)
    RETURNING *)
  SELECT jsonb_build_object('items', jsonb_agg(app.creg_na_json(ins) ORDER BY ins.container_id)) INTO v_res FROM ins;
  FOR c IN SELECT * FROM public.containers x WHERE x.id = ANY (v_ids) ORDER BY x.id LOOP
    PERFORM app.creg_ops_row(c);
    UPDATE public.container_return_ops x SET updated_at = now() WHERE x.container_id = c.id;
  END LOOP;
  RETURN app.idem_finish('record_next_action', v_key, v_res);
END $$;

-- ---------------------------------------------------------------------
-- 14. the register reader: SOC left out; + responsible / backup, custody, route, pickup, the last next action; new tiles
-- ---------------------------------------------------------------------
-- from 20261225000100_creg_cannot_return.sql (latest), lines changed are marked «CR4»
CREATE OR REPLACE FUNCTION public.containers_register(p_org uuid, p_filters jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE f jsonb := coalesce(p_filters, '{}'::jsonb); v_scope uuid[]; v_branch uuid; v_status text; v_tile text; v_q text; v_qs text;
  v_lim int; v_off int; v_today date := app.creg_day(now()); v_lead int; v_hours int; v_src text; v_res jsonb;
  v_last_h int; v_soc int;                                                                                              -- CR4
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
  IF v_tile IS NOT NULL AND v_tile NOT IN ('overdue','no_deadline','due_soon','proof','rx','stale','lfd_conflict','no_lfd','cannot_return', -- CR4
                                           'temp_yard','on_way','no_owner','miss_driver','impossible') THEN             -- CR4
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
  -- the last escalation level (hours) and the shipper-owned containers left out of the register (branch scope)         -- CR4
  v_last_h := (SELECT min((e #>> '{}')::int) FROM jsonb_array_elements(app.creg_rules(p_org) -> 'escalation_hours') e); -- CR4
  v_soc := (SELECT count(*)::int FROM public.container_return_ops ro JOIN public.transactions t ON t.id = ro.transaction_id -- CR4
             WHERE ro.org_id = p_org AND ro.shipper_owned AND (v_scope IS NULL OR t.branch_id = ANY (v_scope))           -- CR4
               AND (v_branch IS NULL OR t.branch_id = v_branch));                                                       -- CR4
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
           (SELECT app.creg_cr_json(k) FROM public.container_cannot_return k WHERE k.container_id = c.id AND k.ended_at IS NULL) AS cr_open, -- CR4
           ro AS ro_row, ro.owner_user_id AS ro_owner, ro.route_state AS ro_route, ro.updated_at AS ro_updated,        -- CR4
           ky AS ky_row, ky.id AS ky_id, coalesce(ky.planned_pickup_at, ro.empty_pickup_at) AS pick_at,               -- CR4
           app.creg_due_at(ft.plan_lfd, c.return_deadline) AS due_at,                                                 -- CR4
           -- CR4: overdue / due soon plan on the earlier of the last free day plan and the return deadline
           least(ft.plan_lfd, c.return_deadline) AS return_deadline_plan,                                             -- CR4
           (SELECT max(fu.occurred_at) FROM public.container_followups fu WHERE fu.container_id = c.id) AS fu_last     -- CR4
      FROM public.containers c
      JOIN public.transactions t ON t.id = c.transaction_id
      LEFT JOIN public.clients cl ON cl.id = t.client_id
      LEFT JOIN public.parties y ON y.id = c.return_yard_party_id
      LEFT JOIN public.container_free_time ft ON ft.container_id = c.id
      LEFT JOIN public.container_return_ops ro ON ro.container_id = c.id                                              -- CR4
      LEFT JOIN public.temp_yard_custody ky ON ky.container_id = c.id AND ky.out_at IS NULL                           -- CR4
     WHERE c.org_id = p_org AND t.org_id = p_org AND t.mode = 'sea' AND NOT coalesce(t.is_draft, false) AND t.cancelled_at IS NULL
       AND coalesce(t.cargo_unit_type, 'container') <> 'roro' AND c.container_type IS DISTINCT FROM 'LCL'
       AND NOT coalesce(ro.shipper_owned, false)                                                                      -- CR4
       AND (v_scope IS NULL OR t.branch_id = ANY (v_scope))
       AND (v_branch IS NULL OR t.branch_id = v_branch)
  ), flagged AS (
    SELECT b.*,
           (b.is_open AND b.return_deadline_plan < v_today) AS f_overdue,                                               -- CR4
           (b.return_status = 'pending' AND b.is_out AND b.return_deadline IS NULL AND b.returned_at IS NULL) AS f_no_deadline,
           (b.is_open AND b.return_deadline_plan IS NOT NULL AND v_lead IS NOT NULL AND b.return_deadline_plan >= v_today -- CR4
              AND b.return_deadline_plan <= v_today + v_lead) AS f_due_soon,                                          -- CR4
           (b.is_open AND (b.return_status = 'evidence_submitted' OR b.has_proof)) AS f_proof,
           (b.is_open AND b.rx IS NOT NULL) AS f_rx,
           (b.is_open AND v_hours IS NOT NULL
              AND (CASE WHEN v_src = 'setting' THEN (b.is_out OR b.t_status = 'empty_return') ELSE b.t_status = 'empty_return' END)
              AND now() - greatest(b.t_changed, b.updated_at, b.ft_updated, b.ro_updated, b.fu_last) >= make_interval(hours => v_hours)) AS f_stale, -- CR4
           (b.is_open AND coalesce(b.ft_conflict, false)) AS f_lfd_conflict,
           (b.is_open AND b.ft_plan IS NULL) AS f_no_lfd,                                                               -- CR3
           (b.is_open AND b.cr_open IS NOT NULL) AS f_cannot_return,                                                    -- CR4
           (b.is_open AND b.ky_id IS NOT NULL) AS f_temp_yard,                                                          -- CR4
           (b.is_open AND b.ky_id IS NULL AND b.ro_route = 'on_way_to_return') AS f_on_way,                             -- CR4
           (b.is_open AND b.is_out AND b.ro_owner IS NULL) AS f_no_owner,                                               -- CR4
           (b.is_open AND b.pick_at IS NOT NULL AND b.due_at IS NOT NULL AND b.pick_at > b.due_at) AS f_miss_driver,    -- CR4
           (b.is_open AND b.is_out AND b.due_at IS NOT NULL AND ((b.pick_at IS NOT NULL AND b.pick_at > b.due_at)       -- CR4
              OR (b.pick_at IS NULL AND v_last_h IS NOT NULL AND b.due_at - now() <= make_interval(hours => v_last_h)))) AS f_impossible -- CR4
      FROM base b
  ), shown AS (
    SELECT x.* FROM flagged x
     WHERE (v_status = 'all' OR (v_status = 'open' AND x.is_open) OR (v_status = 'closed' AND x.return_status IN ('returned_verified','waived')))
       AND (v_tile IS NULL OR (CASE v_tile WHEN 'overdue' THEN x.f_overdue WHEN 'no_deadline' THEN x.f_no_deadline
                                 WHEN 'due_soon' THEN x.f_due_soon WHEN 'proof' THEN x.f_proof WHEN 'rx' THEN x.f_rx
                                 WHEN 'stale' THEN x.f_stale WHEN 'lfd_conflict' THEN x.f_lfd_conflict WHEN 'no_lfd' THEN x.f_no_lfd -- CR3
                                 WHEN 'cannot_return' THEN x.f_cannot_return WHEN 'temp_yard' THEN x.f_temp_yard WHEN 'on_way' THEN x.f_on_way -- CR4
                                 WHEN 'no_owner' THEN x.f_no_owner WHEN 'miss_driver' THEN x.f_miss_driver WHEN 'impossible' THEN x.f_impossible END)) -- CR4
       AND (v_qs IS NULL OR replace(app.norm_name(concat_ws(' ', x.container_no, x.t_ref, x.t_bl, x.t_house, x.cl_ar, x.cl_en,
                                                             x.return_location, x.y_ar, x.y_en)), ' ', '') LIKE v_qs)
  ), page AS (
    SELECT s.* FROM shown s
     ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN s.f_overdue THEN 0 WHEN s.f_no_deadline OR s.f_miss_driver THEN 1 WHEN s.f_cannot_return THEN 2 WHEN s.f_temp_yard OR s.f_on_way THEN 3 WHEN s.f_no_owner OR s.f_stale THEN 4 ELSE 9 END, -- CR4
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
        'ops', app.creg_ops_json(p.ro_row), 'custody', CASE WHEN p.ky_id IS NULL THEN NULL ELSE app.creg_custody_json(p.ky_row) END, -- CR4
        'route_state', CASE WHEN p.return_status = 'returned_verified' THEN 'returned' ELSE p.ro_route END,            -- CR4
        'pickup_at', p.pick_at, 'due_at', p.due_at, 'next_action', app.creg_last_next_action(p.id),                     -- CR4
        'flags', jsonb_build_object('overdue', p.f_overdue, 'no_deadline', p.f_no_deadline, 'due_soon', p.f_due_soon, 'proof', p.f_proof,
                                    'rx', p.f_rx, 'stale', p.f_stale, 'lfd_conflict', p.f_lfd_conflict, 'no_lfd', p.f_no_lfd, -- CR3
                                    'cannot_return', p.f_cannot_return, 'temp_yard', p.f_temp_yard, 'on_way', p.f_on_way, -- CR4
                                    'no_owner', p.f_no_owner, 'miss_driver', p.f_miss_driver, 'impossible', p.f_impossible)) -- CR4
        ORDER BY CASE WHEN v_status = 'closed' THEN 0 WHEN p.f_overdue THEN 0 WHEN p.f_no_deadline OR p.f_miss_driver THEN 1 WHEN p.f_cannot_return THEN 2 WHEN p.f_temp_yard OR p.f_on_way THEN 3 WHEN p.f_no_owner OR p.f_stale THEN 4 ELSE 9 END, -- CR4
                 CASE WHEN v_status = 'closed' THEN p.returned_at END DESC NULLS LAST,
                 p.return_deadline NULLS FIRST, p.container_no, p.id) FROM page p), '[]'::jsonb),
    'total', (SELECT count(*)::int FROM shown),
    'totals', (SELECT jsonb_build_object('open', count(*) FILTER (WHERE x.is_open)::int,
                 'overdue', count(*) FILTER (WHERE x.f_overdue)::int, 'no_deadline', count(*) FILTER (WHERE x.is_open AND x.f_no_deadline)::int,
                 'due_soon', count(*) FILTER (WHERE x.f_due_soon)::int, 'proof', count(*) FILTER (WHERE x.f_proof)::int,
                 'rx', count(*) FILTER (WHERE x.f_rx)::int, 'stale', count(*) FILTER (WHERE x.f_stale)::int,
                 'lfd_conflict', count(*) FILTER (WHERE x.f_lfd_conflict)::int, 'no_lfd', count(*) FILTER (WHERE x.f_no_lfd)::int, -- CR3
                 'cannot_return', count(*) FILTER (WHERE x.f_cannot_return)::int,                                        -- CR4
                 'temp_yard', count(*) FILTER (WHERE x.f_temp_yard)::int, 'on_way', count(*) FILTER (WHERE x.f_on_way)::int, -- CR4
                 'no_owner', count(*) FILTER (WHERE x.f_no_owner)::int, 'miss_driver', count(*) FILTER (WHERE x.f_miss_driver)::int, -- CR4
                 'impossible', count(*) FILTER (WHERE x.f_impossible)::int)                                              -- CR4
                 FROM flagged x),
    'truncated', (SELECT count(*) FROM shown) > v_off + (SELECT count(*) FROM page),
    'today', v_today, 'lead_days', v_lead, 'stale_hours', v_hours, 'stale_source', v_src,                             -- CR4
    'soc_excluded', v_soc, 'last_level_hours', v_last_h)                                                                -- CR4
  INTO v_res;
  RETURN v_res;
END $$;

-- ---------------------------------------------------------------------
-- 15. conversion: the five tables are deleted with the transactions
-- ---------------------------------------------------------------------
-- from 20261225000100_creg_cannot_return.sql (latest), lines changed are marked «CR4»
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
-- 16. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--     restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.creg_is_branch_staff(uuid, uuid, uuid), app.creg_tx_branch(uuid), app.creg_user_name(uuid),
  app.creg_check_driver(uuid, uuid, text), app.tg_container_return_ops_before(), app.tg_temp_yard_custody_before(),
  app.tg_temp_yard_recon_before(), app.tg_shift_handover_items_before(), app.tg_container_followups_next(), app.tg_containers_creg_custody(),
  app.creg_ops_row(public.containers), app.creg_due_at(date, date), app.creg_ops_json(public.container_return_ops),
  app.creg_custody_json(public.temp_yard_custody), app.creg_na_json(public.container_followups), app.creg_last_next_action(uuid),
  app.creg_recon_lists(uuid, uuid, uuid, date), app.creg_arr_minus(text[], text[]), app.creg_recon_json(public.temp_yard_recon),
  app.creg_handover_json(public.shift_handovers), app.creg_branch_writer(uuid), app.creg_alert_causes(uuid, timestamptz),
  app.creg_lock_custody(uuid), app.convert_delete_tables()
FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION app.alert_causes(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_alert(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_alert(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.set_container_owners(uuid, jsonb), public.set_container_soc(uuid, jsonb), public.set_empty_pickup(uuid, jsonb),
  public.set_container_route(uuid, jsonb), public.temp_yard_in(uuid, jsonb), public.set_custody_plan(uuid, jsonb),
  public.confirm_driver_left(uuid, jsonb), public.temp_yard_out(uuid, jsonb), public.list_container_ops(uuid),
  public.list_temp_yard_custody(uuid, jsonb), public.temp_yard_recon_prepare(uuid, uuid, date), public.temp_yard_recon_confirm(uuid, jsonb),
  public.list_temp_yard_recon(uuid, jsonb), public.start_shift_handover(uuid, jsonb), public.confirm_handover_item(uuid, jsonb),
  public.list_shift_handovers(uuid, jsonb), public.record_next_action(jsonb), public.containers_register(uuid, jsonb)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_container_owners(uuid, jsonb), public.set_container_soc(uuid, jsonb), public.set_empty_pickup(uuid, jsonb),
  public.set_container_route(uuid, jsonb), public.temp_yard_in(uuid, jsonb), public.set_custody_plan(uuid, jsonb),
  public.confirm_driver_left(uuid, jsonb), public.temp_yard_out(uuid, jsonb), public.list_container_ops(uuid),
  public.list_temp_yard_custody(uuid, jsonb), public.temp_yard_recon_prepare(uuid, uuid, date), public.temp_yard_recon_confirm(uuid, jsonb),
  public.list_temp_yard_recon(uuid, jsonb), public.start_shift_handover(uuid, jsonb), public.confirm_handover_item(uuid, jsonb),
  public.list_shift_handovers(uuid, jsonb), public.record_next_action(jsonb), public.containers_register(uuid, jsonb)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261226000100', 'creg_custody')
ON CONFLICT (version) DO NOTHING;
