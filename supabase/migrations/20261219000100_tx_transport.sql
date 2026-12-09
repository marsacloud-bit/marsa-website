-- =====================================================================
-- 20261219000100_tx_transport — the owner's new transaction flow, phase 6 (docs/owner/new-tx-flow-redesign-2026-12-01.md
-- §ج2 «كشف حركة النقل», owner requests of 2026-12-01 and 2026-12-03): one ordered transport statement built from the
-- appointment cards — new and archive transactions together — with the client found from the card's numbers
--   1. the rows: every port appointment of the org (not rescheduled; cancelled only on request) whose transaction is in the
--      caller's branch scope. Card numbers = the approved, still linked appointment card of the appointment
--      (appointment_draft_cards): the staff review when it has the key, else the reading — declaration (review
--      declaration_no, else exit / entry declaration_number), B/L (review bl_number, else exit / entry bl_number), container
--      (container_no, else exit / entry container_number), port (port). An appointment without a card (manual, archive
--      import) uses its own container.
--   2. the client is NOT on the card: the transaction is found from the numbers — declaration, then B/L, then container — among
--      the live transactions of the caller's branch scope (app.tts_keys: one scan per call). The sets of the numbers that
--      found something are intersected: one transaction = resolved; several = the linked one when it is among them; none
--      left (the numbers point to different transactions) or still several = «conflict». Reasons (yellow, the staff decide):
--      no_match (numbers, no transaction), no_numbers (a card without numbers), conflict, linked_differs (the numbers point to
--      another transaction than the one the card was approved on), declaration / bl / container (a card number that the
--      shown transaction does not have).
--   3. the staff pick (transport writers of the card's branch, staff of the picked transaction's branch): port_appointments
--      sheet_tx_id / sheet_pick_by / sheet_pick_at / sheet_pick_reason, written ONLY by transport_sheet_pick (audited by the
--      table's trg_audit: who, when, before / after). A pick does not move the appointment; it says which transaction (and
--      client) the row belongs to in the statement and settles the row (match 'picked'). NULL clears it (history in
--      audit_log). Shown transaction = the pick, else the resolved one, else the one the card was approved on.
--      A reschedule carries the pick to the new row (app.tg_tts_pick_carry, BEFORE INSERT; only a live transaction's pick).
--   4. the port as its own field of the card reading: 'port' accepted in the appointment part of an ai-doc-v3 reading
--      (app.extraction_appt_detail_ok) and 'port' / 'declaration_no' / 'bl_number' in the staff review of a card
--      (app.appt_review_check), both re-created as supersets. Without a card port the transaction's customs port is shown.
--   5. RPCs: transport_sheet (staff; period today / week / month / all or from-to, default month; search; match / archive /
--      branch / client / transaction filters; ≤ 2000 rows per page; totals), transport_sheet_pick, transport_sheet_find_tx
--      (the transactions a staff member may pick, ≤ 20). log_report_export: the report 'transport_sheet' (staff gate).
--
--   JSON contract (app.tts_row): {appointment_id, appointment_at, appointment_day (Riyadh date), appointment_no,
--     appointment_status, movement_type, source card|manual, card_id, truck_plate, driver_name, driver_phone, declaration_no,
--     container_no, bl_number (the card's, else the shown transaction's), port_name, port_code, port_source card|transaction|null,
--     card:{declaration_no, bl_number, container_no, port}, transaction_id, tx_ref, client_id, client_name, branch_id,
--     is_archive, tx_hidden (shown transaction outside the caller's branches: ref / client withheld), linked_transaction_id,
--     linked_tx_ref, resolved_transaction_id, match ok|review|picked, tone yellow|none, reasons[], candidates:[{transaction_id,
--     tx_ref, client_name, is_archive, by:[declaration|bl|container], linked}], tx_numbers:{declarations[], bls[], containers[]},
--     pick:{transaction_id, by, by_name, at, reason}|null, can_pick, updated_at}.
--
--   Re-runnable (IF NOT EXISTS, CREATE OR REPLACE, ON CONFLICT).
--   Down-path: DROP FUNCTION public.transport_sheet(uuid, jsonb), public.transport_sheet_pick(uuid, uuid, text),
--   public.transport_sheet_find_tx(uuid, text) and the app.tts_* helpers of this file; ALTER TABLE public.port_appointments
--   DROP CONSTRAINT port_appointments_sheet_tx_fk, DROP CONSTRAINT port_appointments_sheet_pick_chk, DROP COLUMN sheet_tx_id,
--   DROP COLUMN sheet_pick_by, DROP COLUMN sheet_pick_at, DROP COLUMN sheet_pick_reason; re-create
--   app.extraction_appt_detail_ok and app.appt_review_check (20261121000100 bodies), app.rpt_export_keys and the
--   report_exports CHECK (20261218000100 bodies); DELETE FROM public.status_labels WHERE domain IN ('transport_sheet_match',
--   'transport_sheet_reason') OR (domain = 'report_kind' AND code = 'transport_sheet'); DELETE FROM public.schema_versions
--   WHERE version = '20261219000100'. (Export log rows of the report 'transport_sheet' must be removed first.)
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261218000100')
     OR to_regclass('public.appointment_draft_cards') IS NULL OR to_regprocedure('app.appt_card_val(public.appointment_draft_cards,text)') IS NULL THEN
    RAISE EXCEPTION 'TX TRANSPORT preflight: apply tx_fee_invoices (20261218000100) first';
  END IF;
END $pre$;

-- ---------------------------------------------------------------------
-- 1. labels
-- ---------------------------------------------------------------------
INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES
  ('transport_sheet_match', 'ok', 1, 'مطابقة', 'Matched', false),
  ('transport_sheet_match', 'review', 2, 'تحتاج مراجعة', 'Needs review', false),
  ('transport_sheet_match', 'picked', 3, 'اختارها الموظف', 'Picked by staff', false),
  ('transport_sheet_reason', 'no_match', 1, 'لا توجد معاملة بأرقام البطاقة', 'No transaction has the card numbers', false),
  ('transport_sheet_reason', 'no_numbers', 2, 'البطاقة بلا رقم بيان أو بوليصة أو حاوية', 'The card has no declaration, B/L or container number', false),
  ('transport_sheet_reason', 'conflict', 3, 'أرقام البطاقة تشير إلى أكثر من معاملة', 'The card numbers point to more than one transaction', false),
  ('transport_sheet_reason', 'linked_differs', 4, 'أرقام البطاقة تشير إلى معاملة غير المعاملة المحفوظة عليها', 'The card numbers point to another transaction than the one it is saved on', false),
  ('transport_sheet_reason', 'declaration', 5, 'رقم البيان في البطاقة ليس في المعاملة', 'The card declaration number is not on the transaction', false),
  ('transport_sheet_reason', 'bl', 6, 'رقم البوليصة في البطاقة ليس في المعاملة', 'The card B/L number is not on the transaction', false),
  ('transport_sheet_reason', 'container', 7, 'رقم الحاوية في البطاقة ليس في المعاملة', 'The card container number is not on the transaction', false),
  ('report_kind', 'transport_sheet', 13, 'كشف حركة النقل', 'Transport movement statement', false)
ON CONFLICT (domain, code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2. the staff pick on the appointment (written only by transport_sheet_pick; audited by trg_audit)
-- ---------------------------------------------------------------------
ALTER TABLE public.port_appointments ADD COLUMN IF NOT EXISTS sheet_tx_id uuid;
ALTER TABLE public.port_appointments ADD COLUMN IF NOT EXISTS sheet_pick_by uuid;
ALTER TABLE public.port_appointments ADD COLUMN IF NOT EXISTS sheet_pick_at timestamptz;
ALTER TABLE public.port_appointments ADD COLUMN IF NOT EXISTS sheet_pick_reason text;
ALTER TABLE public.port_appointments DROP CONSTRAINT IF EXISTS port_appointments_sheet_tx_fk;
ALTER TABLE public.port_appointments ADD CONSTRAINT port_appointments_sheet_tx_fk
  FOREIGN KEY (sheet_tx_id, org_id) REFERENCES public.transactions(id, org_id);
ALTER TABLE public.port_appointments DROP CONSTRAINT IF EXISTS port_appointments_sheet_pick_chk;
ALTER TABLE public.port_appointments ADD CONSTRAINT port_appointments_sheet_pick_chk CHECK (
  (sheet_tx_id IS NULL) = (sheet_pick_at IS NULL) AND (sheet_tx_id IS NULL) = (sheet_pick_by IS NULL)
  AND (sheet_tx_id IS NOT NULL OR sheet_pick_reason IS NULL) AND char_length(sheet_pick_reason) BETWEEN 1 AND 300);
COMMENT ON COLUMN public.port_appointments.sheet_tx_id IS 'Owner phase 6 (20261219000100) «كشف حركة النقل»: the transaction (and client) a staff member picked for this appointment row of the transport statement when the card numbers do not settle it; with sheet_pick_by / sheet_pick_at / sheet_pick_reason. Does not move the appointment. Written only by transport_sheet_pick; history in audit_log.';
CREATE INDEX IF NOT EXISTS port_appointments_sheet_tx_idx ON public.port_appointments (sheet_tx_id) WHERE sheet_tx_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS port_appointments_org_at_idx ON public.port_appointments (org_id, appointment_at);

-- a reschedule (reschedule_appointment / save_movement: a new row with rescheduled_from_id) carries the staff pick to the new
-- row, as tg_appointments_card_link carries the card: the old row leaves the statement, the decision must not. BEFORE INSERT,
-- so the pick is part of the new row's audited INSERT; only a pick of a live transaction of the same org is carried.
CREATE OR REPLACE FUNCTION app.tg_tts_pick_carry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o public.port_appointments;
BEGIN
  IF NEW.rescheduled_from_id IS NOT NULL AND NEW.sheet_tx_id IS NULL THEN
    SELECT * INTO o FROM public.port_appointments x WHERE x.id = NEW.rescheduled_from_id;
    IF o.sheet_tx_id IS NOT NULL AND o.org_id = NEW.org_id
       AND EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = o.sheet_tx_id AND t.org_id = NEW.org_id AND t.cancelled_at IS NULL) THEN
      NEW.sheet_tx_id := o.sheet_tx_id; NEW.sheet_pick_by := o.sheet_pick_by; NEW.sheet_pick_at := o.sheet_pick_at;
      NEW.sheet_pick_reason := o.sheet_pick_reason;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_tts_pick_carry ON public.port_appointments;
CREATE TRIGGER trg_tts_pick_carry BEFORE INSERT ON public.port_appointments
  FOR EACH ROW EXECUTE FUNCTION app.tg_tts_pick_carry();

-- ---------------------------------------------------------------------
-- 3. the port as its own field of the card (reading + staff review)
-- ---------------------------------------------------------------------
-- from 20261121000100_legacy_appt.sql (latest), lines changed are marked «TTS» (a superset: nothing removed)
CREATE OR REPLACE FUNCTION app.extraction_appt_detail_ok(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p IS NULL OR (
    jsonb_typeof(p) = 'object' AND octet_length(p::text) <= 20000
    AND NOT EXISTS (SELECT 1 FROM jsonb_each(p) e
                     WHERE NOT (e.key = ANY (ARRAY['booking_ref','operator_ticket_no','operator_name','appointment_at','appointment_local',
                                                   'truck_plate','driver_name','driver_phone','zone_gate','barcode','movement_type',
                                                   'container_no','document_title','entry','exit','structural',
                                                   'gate_instructions','driver_license','vehicle_ref_id','vehicle_serial_id',  -- TTS
                                                   'port']))                                                            -- TTS
                        OR (e.key IN ('entry','exit') AND NOT app.extraction_appt_section_ok(e.value))
                        OR (e.key = 'structural' AND NOT (jsonb_typeof(e.value) = 'object'
                              AND NOT EXISTS (SELECT 1 FROM jsonb_each(e.value) s
                                               WHERE NOT (s.key = ANY (ARRAY['ok','has_time','has_booking','signals','reason']))
                                                  OR jsonb_typeof(s.value) NOT IN ('boolean','number','string','null')
                                                  OR char_length(s.value #>> '{}') > 60)))
                        OR (e.key = 'movement_type' AND jsonb_typeof(e.value) <> 'null'
                            AND NOT ((e.value #>> '{}') = ANY (ARRAY['full_exit','empty_entry'])))
                        OR (e.key NOT IN ('entry','exit','structural')
                            AND (jsonb_typeof(e.value) NOT IN ('string','null') OR char_length(e.value #>> '{}') > 300))))
$$;

-- from 20261121000100_legacy_appt.sql (latest), lines changed are marked «TTS» (a superset: nothing removed)
CREATE OR REPLACE FUNCTION app.appt_review_check(p jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE e record;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'review'); END IF;
  FOR e IN SELECT * FROM jsonb_each(p) LOOP
    IF NOT (e.key = ANY (ARRAY['container_id','container_no','appointment_at','booking_ref','operator_ticket_no','operator_name',
                               'terminal_party_id','zone_gate','barcode','movement_type','driver_name','driver_phone','truck_plate',
                               'party_type','carrier_id','party_name','transport_order_no','destination','origin','notes',
                               'return_deadline','return_location','cost_amount','sell_amount','gate_instructions','driver_license',  -- TTS
                               'port','declaration_no','bl_number'])) THEN                                             -- TTS
      PERFORM app.fail('MRS_INVALID', 'review.' || left(e.key, 40));
    END IF;
    IF jsonb_typeof(e.value) NOT IN ('string','number','null') OR char_length(e.value #>> '{}') > 1000 THEN
      PERFORM app.fail('MRS_INVALID', 'review.' || e.key);
    END IF;
    IF e.key IN ('container_id','terminal_party_id','carrier_id') AND jsonb_typeof(e.value) = 'string'
       AND (e.value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM app.fail('MRS_INVALID', 'review.' || e.key);
    END IF;
    IF e.key = 'movement_type' AND jsonb_typeof(e.value) = 'string' AND (e.value #>> '{}') NOT IN ('full_exit','empty_entry') THEN
      PERFORM app.fail('MRS_INVALID', 'review.movement_type');
    END IF;
    IF e.key = 'party_type' AND jsonb_typeof(e.value) = 'string' AND (e.value #>> '{}') NOT IN ('supplier','company','direct') THEN
      PERFORM app.fail('MRS_INVALID', 'review.party_type');
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 4. helpers
-- ---------------------------------------------------------------------
-- the approved card that still holds the appointment (the newest one)
CREATE OR REPLACE FUNCTION app.tts_card(p_appt uuid) RETURNS public.appointment_draft_cards
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.* FROM public.appointment_draft_cards c
   WHERE c.appointment_id = p_appt AND c.status = 'approved' AND c.link_voided_at IS NULL
   ORDER BY c.approved_at DESC, c.id DESC LIMIT 1
$$;

-- a value of a card: the staff review when it has the key (null = cleared), else the reading (a key of the appointment
-- part, then of its exit section, then of its entry section)
CREATE OR REPLACE FUNCTION app.tts_card_val(c public.appointment_draft_cards, p_review text, p_top text, p_section text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN c.id IS NULL THEN NULL
              WHEN p_review IS NOT NULL AND c.review ? p_review THEN nullif(btrim(c.review ->> p_review), '')
              ELSE coalesce(CASE WHEN p_top IS NOT NULL THEN nullif(btrim(c.reading -> 'appointment' ->> p_top), '') END,
                            CASE WHEN p_section IS NOT NULL THEN nullif(btrim(c.reading -> 'appointment' -> 'exit' ->> p_section), '') END,
                            CASE WHEN p_section IS NOT NULL THEN nullif(btrim(c.reading -> 'appointment' -> 'entry' ->> p_section), '') END) END
$$;

-- the numbers of a row: [declaration, B/L, container] in comparison form + [port] as written. A card wins; an appointment
-- without a card uses its own container
CREATE OR REPLACE FUNCTION app.tts_nums(a public.port_appointments, c public.appointment_draft_cards) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT ARRAY[
    app.norm_code(app.tts_card_val(c, 'declaration_no', NULL, 'declaration_number')),
    app.norm_code(app.tts_card_val(c, 'bl_number', NULL, 'bl_number')),
    coalesce(app.rpt_norm_container(app.tts_card_val(c, 'container_no', 'container_no', 'container_number')),
             (SELECT k.container_no FROM public.containers k WHERE k.id = a.container_id)),
    left(app.tts_card_val(c, 'port', 'port', NULL), 120)]
$$;

-- the (transaction, kind, number) keys of the live transactions in a branch scope (NULL = the whole org) that carry one of
-- the numbers: declaration (the transaction's, its live declarations), bl (master, house, linked B/Ls), container
CREATE OR REPLACE FUNCTION app.tts_keys(p_org uuid, p_sc uuid[], p_nos text[])
RETURNS TABLE (tx_id uuid, kind text, no text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH t AS (
    SELECT x.id, x.declaration_no, x.bl_number, x.house_bl_number FROM public.transactions x
     WHERE x.org_id = p_org AND x.cancelled_at IS NULL AND (p_sc IS NULL OR x.branch_id = ANY (p_sc))
       AND coalesce(cardinality(p_nos), 0) > 0)
  SELECT t.id, 'declaration', app.norm_code(t.declaration_no) FROM t WHERE app.norm_code(t.declaration_no) = ANY (p_nos)
  UNION
  SELECT d.transaction_id, 'declaration', d.declaration_no FROM public.customs_declarations d JOIN t ON t.id = d.transaction_id
   WHERE d.org_id = p_org AND d.status NOT IN ('cancelled','replaced') AND d.declaration_no = ANY (p_nos)
  UNION
  SELECT t.id, 'bl', app.norm_code(t.bl_number) FROM t WHERE app.norm_code(t.bl_number) = ANY (p_nos)
  UNION
  SELECT t.id, 'bl', t.house_bl_number FROM t WHERE t.house_bl_number = ANY (p_nos)
  UNION
  SELECT l.transaction_id, 'bl', b.bl_number FROM public.transaction_bls l JOIN t ON t.id = l.transaction_id
    JOIN public.bills_of_lading b ON b.id = l.bl_id WHERE b.bl_number = ANY (p_nos)
  UNION
  SELECT k.transaction_id, 'container', k.container_no FROM public.containers k JOIN t ON t.id = k.transaction_id
   WHERE k.org_id = p_org AND k.container_no = ANY (p_nos)
$$;

-- the numbers a transaction carries → {declarations[], bls[], containers[]} (comparison form, sorted)
CREATE OR REPLACE FUNCTION app.tts_tx_nums(p_tx uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'declarations', to_jsonb(array(SELECT DISTINCT x FROM unnest(array_remove(ARRAY[app.norm_code(t.declaration_no)], NULL)
                                    || array(SELECT d.declaration_no FROM public.customs_declarations d
                                              WHERE d.transaction_id = t.id AND d.status NOT IN ('cancelled','replaced'))) x ORDER BY x)),
    'bls', to_jsonb(array(SELECT DISTINCT x FROM unnest(array_remove(ARRAY[app.norm_code(t.bl_number), t.house_bl_number], NULL)
                           || array(SELECT b.bl_number FROM public.transaction_bls l JOIN public.bills_of_lading b ON b.id = l.bl_id
                                     WHERE l.transaction_id = t.id)) x ORDER BY x)),
    'containers', to_jsonb(array(SELECT k.container_no FROM public.containers k WHERE k.transaction_id = t.id ORDER BY k.container_no)))
    FROM public.transactions t WHERE t.id = p_tx
$$;

-- one statement row (the contract in the header). p_d / p_b / p_c: the transactions of the scope found by the row's
-- declaration / B/L / container; p_sc: the caller's branch scope (NULL = org-wide)
CREATE OR REPLACE FUNCTION app.tts_row(a public.port_appointments, c public.appointment_draft_cards, n text[],
                                       p_d uuid[], p_b uuid[], p_c uuid[], p_sc uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_s uuid[]; v_any boolean; v_res uuid; v_shown uuid; v_reasons text[] := '{}'; v_has_nums boolean;
  lt public.transactions; st public.transactions; cl public.clients; r public.transport_trips; v_tn jsonb;
  v_drv text; v_phone text; v_plate text; v_port text; v_pname text; v_psrc text; v_hidden boolean; v_cands jsonb;
  v_match text; v_pick jsonb; v_set uuid[]; i int; v_pt text;
BEGIN
  SELECT * INTO lt FROM public.transactions t WHERE t.id = a.transaction_id;
  p_d := coalesce(p_d, '{}'); p_b := coalesce(p_b, '{}'); p_c := coalesce(p_c, '{}');
  v_has_nums := n[1] IS NOT NULL OR n[2] IS NOT NULL OR n[3] IS NOT NULL;
  v_any := cardinality(p_d) + cardinality(p_b) + cardinality(p_c) > 0;
  -- declaration, then B/L, then container: the sets that found something, intersected
  FOR i IN 1..3 LOOP
    v_set := CASE i WHEN 1 THEN p_d WHEN 2 THEN p_b ELSE p_c END;
    CONTINUE WHEN cardinality(v_set) = 0;
    v_s := CASE WHEN v_s IS NULL THEN v_set ELSE array(SELECT unnest(v_s) INTERSECT SELECT unnest(v_set)) END;
  END LOOP;
  IF NOT v_any THEN
    IF v_has_nums THEN v_reasons := v_reasons || 'no_match'::text;
    ELSIF c.id IS NOT NULL THEN v_reasons := v_reasons || 'no_numbers'::text; END IF;
  ELSIF cardinality(v_s) = 1 THEN v_res := v_s[1];
  ELSIF cardinality(v_s) > 1 AND lt.id = ANY (v_s) THEN v_res := lt.id;
  ELSE v_reasons := v_reasons || 'conflict'::text;
  END IF;
  IF v_res IS NOT NULL AND v_res <> lt.id THEN v_reasons := v_reasons || 'linked_differs'::text; END IF;
  v_shown := coalesce(a.sheet_tx_id, v_res, lt.id);
  SELECT * INTO st FROM public.transactions t WHERE t.id = v_shown;
  SELECT * INTO cl FROM public.clients x WHERE x.id = st.client_id;
  v_tn := app.tts_tx_nums(st.id);
  IF n[1] IS NOT NULL AND NOT (v_tn -> 'declarations') ? n[1] THEN v_reasons := v_reasons || 'declaration'::text; END IF;
  IF n[2] IS NOT NULL AND NOT (v_tn -> 'bls') ? n[2] THEN v_reasons := v_reasons || 'bl'::text; END IF;
  IF n[3] IS NOT NULL AND NOT (v_tn -> 'containers') ? n[3] THEN v_reasons := v_reasons || 'container'::text; END IF;
  v_match := CASE WHEN a.sheet_tx_id IS NOT NULL THEN 'picked' WHEN cardinality(v_reasons) > 0 THEN 'review' ELSE 'ok' END;
  v_hidden := p_sc IS NOT NULL AND NOT (st.branch_id = ANY (p_sc));
  -- the trip of the appointment (the same pick as the movements report), its driver / truck, else the card's
  SELECT * INTO r FROM public.transport_trips x WHERE x.appointment_id = a.id ORDER BY (x.status = 'cancelled'), x.created_at DESC, x.id LIMIT 1;
  SELECT d.full_name, d.phone INTO v_drv, v_phone FROM public.drivers d WHERE d.id = coalesce(r.driver_id, a.driver_id);
  SELECT k.plate_no INTO v_plate FROM public.trucks k WHERE k.id = coalesce(r.truck_id, a.truck_id);
  v_drv := coalesce(v_drv, app.appt_card_val(c, 'driver_name'));
  v_phone := app.to_western(coalesce(v_phone, app.appt_card_val(c, 'driver_phone')));
  v_plate := app.to_western(coalesce(v_plate, app.appt_card_val(c, 'truck_plate')));
  -- the port: the card's, else the shown transaction's customs port (a hidden shown transaction: the linked one's, which the
  -- caller can see — nothing of a hidden transaction beyond its id leaves the function)
  v_port := n[4];
  v_pt := CASE WHEN v_hidden THEN lt.port_code ELSE st.port_code END;
  IF v_port IS NOT NULL THEN v_psrc := 'card'; v_pname := v_port;
  ELSIF v_pt IS NOT NULL THEN
    v_psrc := 'transaction';
    SELECT cp.name_ar INTO v_pname FROM public.customs_ports cp WHERE cp.code = v_pt;
    v_pname := coalesce(v_pname, v_pt);
  END IF;
  -- the candidates: what the numbers found (in the caller's scope), the linked transaction and the pick
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'transaction_id', z.id, 'tx_ref', CASE WHEN z.vis THEN z.ref END, 'client_name', CASE WHEN z.vis THEN z.cname END,
           'is_archive', CASE WHEN z.vis THEN z.is_archive END, 'by', to_jsonb(z.by), 'linked', z.id = lt.id)
           ORDER BY (z.id = v_res) DESC, (z.id = lt.id) DESC, z.ref), '[]'::jsonb)
    INTO v_cands
    FROM (SELECT t.id, t.ref, x.name_ar cname, t.is_archive, (p_sc IS NULL OR t.branch_id = ANY (p_sc)) vis,
                 array_remove(ARRAY[CASE WHEN t.id = ANY (p_d) THEN 'declaration' END, CASE WHEN t.id = ANY (p_b) THEN 'bl' END,
                                    CASE WHEN t.id = ANY (p_c) THEN 'container' END], NULL) by
            FROM public.transactions t JOIN public.clients x ON x.id = t.client_id
           WHERE t.id IN (SELECT unnest(p_d || p_b || p_c || ARRAY[lt.id] || CASE WHEN a.sheet_tx_id IS NOT NULL THEN ARRAY[a.sheet_tx_id] ELSE '{}'::uuid[] END))
           ORDER BY (t.id = v_res) DESC, (t.id = lt.id) DESC, t.ref LIMIT 10) z;
  IF a.sheet_tx_id IS NOT NULL THEN
    SELECT jsonb_build_object('transaction_id', a.sheet_tx_id, 'by', a.sheet_pick_by, 'by_name', pr.full_name, 'at', a.sheet_pick_at,
                              'reason', a.sheet_pick_reason)
      INTO v_pick FROM (SELECT 1) one LEFT JOIN public.profiles pr ON pr.id = a.sheet_pick_by;
  END IF;
  RETURN jsonb_build_object(
    'appointment_id', a.id, 'appointment_at', a.appointment_at, 'appointment_day', (a.appointment_at AT TIME ZONE 'Asia/Riyadh')::date,
    'appointment_no', coalesce(a.booking_ref, a.appointment_no), 'appointment_status', a.status, 'movement_type', a.movement_type,
    'source', CASE WHEN c.id IS NULL THEN 'manual' ELSE 'card' END, 'card_id', c.id,
    'truck_plate', v_plate, 'driver_name', v_drv, 'driver_phone', v_phone,
    'declaration_no', coalesce(n[1], CASE WHEN NOT v_hidden THEN v_tn -> 'declarations' ->> 0 END),
    'container_no', n[3],
    'bl_number', coalesce(n[2], CASE WHEN NOT v_hidden THEN coalesce(app.norm_code(st.bl_number), v_tn -> 'bls' ->> 0) END),
    'port_name', v_pname, 'port_code', CASE WHEN v_psrc = 'transaction' THEN v_pt END, 'port_source', v_psrc,
    'card', jsonb_build_object('declaration_no', n[1], 'bl_number', n[2], 'container_no', CASE WHEN c.id IS NOT NULL THEN n[3] END, 'port', n[4]),
    'transaction_id', st.id, 'tx_ref', CASE WHEN NOT v_hidden THEN st.ref END,
    'client_id', CASE WHEN NOT v_hidden THEN st.client_id END, 'client_name', CASE WHEN NOT v_hidden THEN cl.name_ar END,
    -- a hidden shown transaction: branch / archive of the linked transaction (the row's own, visible branch)
    'branch_id', CASE WHEN v_hidden THEN lt.branch_id ELSE st.branch_id END,
    'is_archive', CASE WHEN v_hidden THEN lt.is_archive ELSE st.is_archive END, 'tx_hidden', v_hidden,
    'linked_transaction_id', lt.id, 'linked_tx_ref', lt.ref, 'resolved_transaction_id', v_res,
    'match', v_match, 'tone', CASE WHEN v_match = 'review' THEN 'yellow' ELSE 'none' END, 'reasons', to_jsonb(v_reasons),
    'candidates', v_cands,
    'tx_numbers', CASE WHEN v_hidden THEN jsonb_build_object('declarations', '[]'::jsonb, 'bls', '[]'::jsonb, 'containers', '[]'::jsonb) ELSE v_tn END,
    'pick', v_pick,
    'can_pick', app.has_branch_role(lt.org_id, lt.branch_id, app.transport_writer_roles()) AND a.status NOT IN ('cancelled','rescheduled'),
    'updated_at', a.updated_at);
END $$;

-- one appointment as a statement row for the caller (its own key lookup)
CREATE OR REPLACE FUNCTION app.tts_row_of(p_appt uuid, p_sc uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.port_appointments; c public.appointment_draft_cards; n text[];
BEGIN
  SELECT * INTO a FROM public.port_appointments x WHERE x.id = p_appt;
  IF a.id IS NULL THEN RETURN NULL; END IF;
  c := app.tts_card(a.id);
  n := app.tts_nums(a, c);
  RETURN app.tts_row(a, c, n,
    array(SELECT k.tx_id FROM app.tts_keys(a.org_id, p_sc, array_remove(n[1:3], NULL)) k WHERE k.kind = 'declaration' AND k.no = n[1]),
    array(SELECT k.tx_id FROM app.tts_keys(a.org_id, p_sc, array_remove(n[1:3], NULL)) k WHERE k.kind = 'bl' AND k.no = n[2]),
    array(SELECT k.tx_id FROM app.tts_keys(a.org_id, p_sc, array_remove(n[1:3], NULL)) k WHERE k.kind = 'container' AND k.no = n[3]),
    p_sc);
END $$;

-- the export (logged) filter keys of the statement
CREATE OR REPLACE FUNCTION app.tts_export_keys() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['period','date_from','date_to','q','match','archive','branch_id','client_id','transaction_id','include_cancelled','sort',
               'col_filters']
$$;

-- ---------------------------------------------------------------------
-- 5. RPCs
-- ---------------------------------------------------------------------
-- transport_sheet(p_org, filters) — staff of the org; rows of the caller's branches.
--   keys: period today | week | month | all (default month when no date is given), date_from / date_to (YYYY-MM-DD, Riyadh
--         days of the appointment), q (≥ 2 characters: truck, driver, phone, numbers, port, client, reference), match ok |
--         review | picked, archive only | exclude, branch_id (of the shown transaction), client_id (of the shown transaction),
--         transaction_id (shown or linked), include_cancelled (cancelled appointments too), sort appointment_asc |
--         appointment_desc (default), limit ≤ 2000 (500), offset
--   → {rows [tts_row], total, limit, offset, today, date_from, date_to, fingerprint,
--      totals {count, ok, review, picked, archive, cards, manual}}. total = the rows of every filter; totals = the tiles,
--      counted before the match / archive narrowing (so a pressed tile does not zero the others). period week = Sunday to
--      Saturday, month = the 1st to the last day (whole spans: cards are approved ahead).
CREATE OR REPLACE FUNCTION public.transport_sheet(p_org uuid, p_filters jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p jsonb := coalesce(p_filters, '{}'::jsonb); v_today date := app.rpt_today(); v_period text; v_from date; v_to date;
  v_tf timestamptz; v_tt timestamptz; v_q text; v_qc text; v_match text; v_arch text; v_branch uuid; v_client uuid; v_txid uuid;
  v_cancelled boolean; v_sort text; v_limit int; v_offset int; v_sc uuid[]; v_total int; v_totals jsonb; v_rows jsonb; v_fp text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF jsonb_typeof(p) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'filters'); END IF;
  PERFORM app.only_keys(p, ARRAY['period','date_from','date_to','q','match','archive','branch_id','client_id','transaction_id',
                                 'include_cancelled','sort','limit','offset']);
  v_period := app.ptext(p, 'period', 10);
  IF v_period IS NOT NULL AND v_period NOT IN ('today','week','month','all') THEN PERFORM app.fail('MRS_INVALID', 'period'); END IF;
  v_from := app.pdate(p, 'date_from'); v_to := app.pdate(p, 'date_to');
  IF v_period IS NULL AND v_from IS NULL AND v_to IS NULL THEN v_period := 'month'; END IF;
  IF v_period = 'today' THEN v_from := v_today; v_to := v_today;
  -- whole calendar spans (Riyadh days): cards are approved ahead, so the trucks booked later this week / month are in
  ELSIF v_period = 'week' THEN v_from := v_today - extract(dow FROM v_today)::int; v_to := v_from + 6;
  ELSIF v_period = 'month' THEN v_from := date_trunc('month', v_today)::date; v_to := (date_trunc('month', v_today) + interval '1 month')::date - 1;
  ELSIF v_period = 'all' THEN v_from := NULL; v_to := NULL;
  END IF;
  IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN PERFORM app.fail('MRS_INVALID', 'date_to'); END IF;
  v_tf := app.rpt_ts(v_from); v_tt := app.rpt_ts(v_to + 1);
  v_q := app.ptext(p, 'q', 80);
  IF v_q IS NOT NULL AND char_length(btrim(v_q)) < 2 THEN PERFORM app.fail('MRS_INVALID', 'search_query_short'); END IF;
  v_qc := app.rpt_norm_container(v_q);
  v_q := app.norm_name(v_q);
  -- a query that normalises to less than 2 characters (e.g. punctuation only) is refused, never silently dropped
  IF app.ptext(p, 'q', 80) IS NOT NULL AND coalesce(char_length(v_q), 0) < 2 AND coalesce(char_length(v_qc), 0) < 2 THEN
    PERFORM app.fail('MRS_INVALID', 'search_query_short');
  END IF;
  -- contains-patterns with LIKE metacharacters taken literally (app.rpt_like; NULL → no match by that form)
  v_q := app.rpt_like(v_q); v_qc := app.rpt_like(v_qc);
  v_match := app.ptext(p, 'match', 10);
  IF v_match IS NOT NULL AND v_match NOT IN ('ok','review','picked') THEN PERFORM app.fail('MRS_INVALID', 'match'); END IF;
  v_arch := app.ptext(p, 'archive', 10);
  IF v_arch IS NOT NULL AND v_arch NOT IN ('only','exclude') THEN PERFORM app.fail('MRS_INVALID', 'archive'); END IF;
  v_branch := app.rpt_branch(p_org, p);
  v_client := app.puuid(p, 'client_id'); v_txid := app.puuid(p, 'transaction_id');
  v_cancelled := coalesce(app.pbool(p, 'include_cancelled'), false);
  v_sort := coalesce(app.ptext(p, 'sort', 30), 'appointment_desc');
  IF v_sort NOT IN ('appointment_asc','appointment_desc') THEN PERFORM app.fail('MRS_INVALID', 'sort'); END IF;
  v_limit := coalesce(app.pnum(p, 'limit', 2000)::int, 500);
  v_offset := coalesce(app.pnum(p, 'offset', 1000000)::int, 0);
  IF v_limit < 1 THEN PERFORM app.fail('MRS_INVALID', 'limit'); END IF;
  v_sc := app.rpt_scope(p_org, app.staff_roles());

  WITH a0 AS (
    SELECT a AS a, app.tts_card(a.id) AS c
      FROM public.port_appointments a JOIN public.transactions t ON t.id = a.transaction_id
     WHERE a.org_id = p_org AND a.status <> 'rescheduled'
       AND (v_cancelled OR (a.status <> 'cancelled' AND t.cancelled_at IS NULL))
       AND (v_sc IS NULL OR t.branch_id = ANY (v_sc))
       AND (v_tf IS NULL OR a.appointment_at >= v_tf) AND (v_tt IS NULL OR a.appointment_at < v_tt)
  ), a1 AS (
    SELECT a0.a, a0.c, app.tts_nums(a0.a, a0.c) AS n FROM a0
  ), k AS (
    SELECT * FROM app.tts_keys(p_org, v_sc, (SELECT array_agg(DISTINCT x) FROM a1, unnest(a1.n[1:3]) x WHERE x IS NOT NULL))
  ), r AS (
    SELECT (a1.a).appointment_at AS at, (a1.a).id AS id, app.tts_row(a1.a, a1.c, a1.n,
             array(SELECT k.tx_id FROM k WHERE k.kind = 'declaration' AND k.no = a1.n[1]),
             array(SELECT k.tx_id FROM k WHERE k.kind = 'bl' AND k.no = a1.n[2]),
             array(SELECT k.tx_id FROM k WHERE k.kind = 'container' AND k.no = a1.n[3]), v_sc) AS j
      FROM a1
  ), s0 AS (
    -- every filter but the match / archive narrowing (the tiles): the tile totals are counted here
    SELECT r.* FROM r
     WHERE (v_branch IS NULL OR (r.j ->> 'branch_id')::uuid = v_branch)
       AND (v_client IS NULL OR (r.j ->> 'client_id')::uuid = v_client)
       AND (v_txid IS NULL OR (r.j ->> 'transaction_id')::uuid = v_txid OR (r.j ->> 'linked_transaction_id')::uuid = v_txid)
       AND ((v_q IS NULL AND v_qc IS NULL)
            OR app.norm_name(concat_ws(' ', r.j ->> 'truck_plate', r.j ->> 'driver_name', r.j ->> 'driver_phone', r.j ->> 'declaration_no',
                                       r.j ->> 'bl_number', r.j ->> 'container_no', r.j ->> 'port_name', r.j ->> 'client_name',
                                       r.j ->> 'tx_ref', r.j ->> 'linked_tx_ref', r.j ->> 'appointment_no')) LIKE v_q
            OR (v_qc IS NOT NULL AND r.j ->> 'container_no' LIKE v_qc))
  ), s AS (
    SELECT s0.* FROM s0
     WHERE (v_match IS NULL OR s0.j ->> 'match' = v_match)
       AND (v_arch IS NULL OR (v_arch = 'only') = coalesce((s0.j ->> 'is_archive')::boolean, false))
  ), t0 AS (
    SELECT jsonb_build_object(
             'count', count(*),
             'ok', count(*) FILTER (WHERE s0.j ->> 'match' = 'ok'),
             'review', count(*) FILTER (WHERE s0.j ->> 'match' = 'review'),
             'picked', count(*) FILTER (WHERE s0.j ->> 'match' = 'picked'),
             'archive', count(*) FILTER (WHERE (s0.j ->> 'is_archive')::boolean),
             'cards', count(*) FILTER (WHERE s0.j ->> 'source' = 'card'),
             'manual', count(*) FILTER (WHERE s0.j ->> 'source' = 'manual')) AS tt
      FROM s0
  ), o AS (
    SELECT s.*, row_number() OVER (ORDER BY CASE WHEN v_sort = 'appointment_asc' THEN s.at END ASC,
                                            CASE WHEN v_sort = 'appointment_desc' THEN s.at END DESC, s.id)::int AS rn
      FROM s
  )
  SELECT count(o.id)::int,
         (SELECT t0.tt FROM t0),
         coalesce(jsonb_agg(o.j ORDER BY o.rn) FILTER (WHERE o.rn > v_offset AND o.rn <= v_offset + v_limit), '[]'::jsonb),
         md5(coalesce(string_agg(o.id::text || ':' || coalesce(o.j ->> 'updated_at', '') || ':' || (o.j ->> 'match'), ',' ORDER BY o.id), ''))
    INTO v_total, v_totals, v_rows, v_fp
    FROM o;
  RETURN jsonb_build_object('total', v_total, 'limit', v_limit, 'offset', v_offset, 'today', v_today,
                            'date_from', v_from, 'date_to', v_to, 'rows', v_rows, 'totals', v_totals, 'fingerprint', v_fp);
END $$;

-- transport_sheet_pick(p_appointment, p_tx, p_reason) — the staff choose the transaction of a statement row (transport
-- writers of the appointment's branch; the picked transaction: live, same org, in a branch where the caller is staff).
-- p_tx NULL clears the pick (back to the numbers). → the row (tts_row). Audited by port_appointments.trg_audit.
CREATE OR REPLACE FUNCTION public.transport_sheet_pick(p_appointment uuid, p_tx uuid, p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a public.port_appointments; lt public.transactions; pt public.transactions; v_reason text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  SELECT * INTO a FROM public.port_appointments x WHERE x.id = p_appointment FOR UPDATE;
  SELECT * INTO lt FROM public.transactions t WHERE t.id = a.transaction_id;
  IF a.id IS NULL OR NOT app.has_branch_role(lt.org_id, lt.branch_id, app.staff_roles()) THEN
    PERFORM app.fail('MRS_NOT_FOUND', 'appointment');
  END IF;
  IF NOT app.has_branch_role(lt.org_id, lt.branch_id, app.transport_writer_roles()) THEN PERFORM app.fail('MRS_FORBIDDEN', 'appointment'); END IF;
  IF a.status IN ('cancelled','rescheduled') THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'appointment_status'); END IF;
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  IF char_length(v_reason) > 300 THEN PERFORM app.fail('MRS_TOO_LONG', 'reason'); END IF;
  IF p_tx IS NULL THEN
    IF a.sheet_tx_id IS NOT NULL THEN
      UPDATE public.port_appointments x SET sheet_tx_id = NULL, sheet_pick_by = NULL, sheet_pick_at = NULL, sheet_pick_reason = NULL
       WHERE x.id = a.id;
    END IF;
  ELSE
    SELECT * INTO pt FROM public.transactions t WHERE t.id = p_tx;
    IF pt.id IS NULL OR pt.org_id <> a.org_id OR NOT app.has_branch_role(pt.org_id, pt.branch_id, app.staff_roles()) THEN
      PERFORM app.fail('MRS_NOT_FOUND', 'transaction');
    END IF;
    IF pt.cancelled_at IS NOT NULL THEN PERFORM app.fail('MRS_BAD_TRANSITION', 'transaction_cancelled'); END IF;
    IF a.sheet_tx_id IS DISTINCT FROM pt.id OR a.sheet_pick_reason IS DISTINCT FROM v_reason THEN
      UPDATE public.port_appointments x SET sheet_tx_id = pt.id, sheet_pick_by = auth.uid(), sheet_pick_at = now(), sheet_pick_reason = v_reason
       WHERE x.id = a.id;
    END IF;
  END IF;
  RETURN app.tts_row_of(a.id, app.rpt_scope(a.org_id, app.staff_roles()));
END $$;

-- transport_sheet_find_tx(p_org, p_q) — the live transactions a staff member may pick (their branches), by reference,
-- declaration, B/L, container or client name (≥ 2 characters) → {items:[{transaction_id, tx_ref, client_id, client_name,
-- branch_id, is_archive, declaration_no, bl_number, containers[]}]} (≤ 20, newest first)
CREATE OR REPLACE FUNCTION public.transport_sheet_find_tx(p_org uuid, p_q text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_q text; v_qc text; v_qn text; v_sc uuid[]; v_items jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  PERFORM app.rpt_gate_staff(p_org);
  IF p_q IS NULL OR char_length(btrim(p_q)) < 2 THEN PERFORM app.fail('MRS_INVALID', 'search_query_short'); END IF;
  IF char_length(p_q) > 80 THEN PERFORM app.fail('MRS_TOO_LONG', 'q'); END IF;
  -- contains-patterns with LIKE metacharacters taken literally (app.rpt_like; NULL → no match by that form)
  v_q := app.rpt_like(app.norm_name(p_q)); v_qn := app.rpt_like(app.norm_code(p_q)); v_qc := app.rpt_like(app.rpt_norm_container(p_q));
  v_sc := app.rpt_scope(p_org, app.staff_roles());
  SELECT coalesce(jsonb_agg(z.j ORDER BY z.created_at DESC, z.id), '[]'::jsonb) INTO v_items FROM (
    SELECT t.id, t.created_at, jsonb_build_object('transaction_id', t.id, 'tx_ref', t.ref, 'client_id', t.client_id, 'client_name', c.name_ar,
             'branch_id', t.branch_id, 'is_archive', t.is_archive, 'declaration_no', t.declaration_no, 'bl_number', t.bl_number,
             'containers', to_jsonb(array(SELECT k.container_no FROM public.containers k WHERE k.transaction_id = t.id ORDER BY k.container_no))) j
      FROM public.transactions t JOIN public.clients c ON c.id = t.client_id
     WHERE t.org_id = p_org AND t.cancelled_at IS NULL AND (v_sc IS NULL OR t.branch_id = ANY (v_sc))
       AND (app.norm_code(t.ref) LIKE v_qn OR app.norm_code(t.bl_number) LIKE v_qn
            OR t.house_bl_number LIKE v_qn OR app.norm_code(t.declaration_no) LIKE v_qn
            OR EXISTS (SELECT 1 FROM public.containers k WHERE k.transaction_id = t.id AND k.container_no LIKE v_qc)
            OR EXISTS (SELECT 1 FROM public.customs_declarations d WHERE d.transaction_id = t.id AND d.declaration_no LIKE v_qn)
            OR (v_q IS NOT NULL AND app.norm_name(concat_ws(' ', c.name_ar, c.name_en)) LIKE v_q))
     ORDER BY t.created_at DESC, t.id LIMIT 20) z;
  RETURN jsonb_build_object('items', v_items);
END $$;

-- ---------------------------------------------------------------------
-- 6. the export log: the report 'transport_sheet' (staff gate, already in log_report_export)
-- ---------------------------------------------------------------------
ALTER TABLE public.report_exports DROP CONSTRAINT IF EXISTS report_exports_report_check;
ALTER TABLE public.report_exports ADD CONSTRAINT report_exports_report_check
  CHECK (report IN ('search','transactions','containers','trips','margins','costs','fasah_sheet',
                    'movements','payments','tx_followup','fasah_recon','tx_fees','transport_sheet'));

-- from 20261218000100_tx_fee_invoices.sql (latest), lines changed are marked «TTS»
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
      ELSE ARRAY[]::text[] END) k WHERE k NOT IN ('limit','offset'))
$$;

-- ---------------------------------------------------------------------
-- 7. privileges (app helpers are not exposed through the API; CREATE OR REPLACE keeps the re-created functions' privileges,
--    restated here)
-- ---------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION app.tts_card(uuid), app.tts_card_val(public.appointment_draft_cards, text, text, text),
  app.tts_nums(public.port_appointments, public.appointment_draft_cards), app.tts_keys(uuid, uuid[], text[]), app.tts_tx_nums(uuid),
  app.tts_row(public.port_appointments, public.appointment_draft_cards, text[], uuid[], uuid[], uuid[], uuid[]),
  app.tts_row_of(uuid, uuid[]), app.tts_export_keys(), app.tg_tts_pick_carry()
FROM PUBLIC, anon, authenticated, service_role;
-- the field / detail validators stay executable for the CHECK constraints (as in 20261121000100)
REVOKE EXECUTE ON FUNCTION app.extraction_appt_detail_ok(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.extraction_appt_detail_ok(jsonb) TO authenticated;
REVOKE EXECUTE ON FUNCTION app.appt_review_check(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app.rpt_export_keys(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transport_sheet(uuid, jsonb), public.transport_sheet_pick(uuid, uuid, text),
  public.transport_sheet_find_tx(uuid, text)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.transport_sheet(uuid, jsonb), public.transport_sheet_pick(uuid, uuid, text),
  public.transport_sheet_find_tx(uuid, text)
TO authenticated;

INSERT INTO public.schema_versions (version, name) VALUES ('20261219000100', 'tx_transport')
ON CONFLICT (version) DO NOTHING;
