-- =====================================================================
-- 20261216009700_review26_followups — review findings on the owner review of 2026-11-26 (follow-up of 20261216007100 and
-- 20261216009500; those files are left as they are)
--   1. public.tx_stage_steps (20261216007100, re-created): 'stage_set' {id, name_ar, name_en} is the office's internal
--      settings row (tx_stage_sets: RLS staff only). It is now built for staff of the transaction's branch only; a client
--      user gets 'stage_set': null and only the step codes / labels the client page needs. Everything else unchanged.
--   2. app.alert_causes (20261216007100 body, re-created): the docs_missing title names the owner step that holds the next
--      internal stage; when that owner step groups more than one internal stage, the internal name is added as the
--      checklist on #tx does (MarsaApi.stages.ruleLabel): «مستندات ناقصة قبل مرحلة «منتهية تشغيليًا — النقل»». Without it a
--      requirement for 'in_progress' on a 'new' transaction named the step the transaction is already in. The dedupe key
--      is unchanged (no alert is re-opened). Lines changed are marked «SD»; every other line is byte-identical.
--   3. public.submit_platform_signup (20261216009500 body, re-created): the per-phone and per-e-mail limits refuse with
--      MRS_RATE_LIMITED 'try_later' like every other anti-spam refusal (app.antispam_gate, 20261113000100), so a caller
--      cannot learn whether a given phone or e-mail sent requests in the last hour. home.js already maps any
--      MRS_RATE_LIMITED to the same text. Lines changed are marked «UR».
--   CREATE OR REPLACE keeps the privileges; they are restated for the public functions. Re-runnable. Changes no row.
--   Down-path: re-paste public.tx_stage_steps and app.alert_causes from 20261216007100 and public.submit_platform_signup
--   from 20261216009500 (their bodies, verbatim); DELETE FROM public.schema_versions WHERE version = '20261216009700'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261216007100')
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261216009500') THEN
    RAISE EXCEPTION 'REVIEW26 FOLLOWUPS preflight: apply tx_stage_steps_rpc (20261216007100) and platform_signup (20261216009500) first';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216009700', 'review26_followups')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. the step list: the stage set row for staff only
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tx_stage_steps(p_txs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_txs IS NULL OR coalesce(cardinality(p_txs), 0) > 200 THEN PERFORM app.fail('MRS_INVALID', 'p_txs'); END IF;
  SELECT coalesce(jsonb_object_agg(t.id::text, jsonb_build_object(
           -- the office's internal settings row: staff of the branch only (a client user gets null)
           'stage_set', CASE WHEN app.has_branch_role(t.org_id, t.branch_id, app.staff_roles()) THEN
                          (SELECT jsonb_build_object('id', s.id, 'name_ar', s.name_ar, 'name_en', s.name_en)
                             FROM public.tx_stage_sets s WHERE s.id = app.tx_stage_set_for(t.id)) END,
           'steps', coalesce((SELECT jsonb_agg(jsonb_build_object('code', o.code, 'label_ar', o.label_ar, 'label_en', o.label_en,
                                                                  'sort', o.sort_order, 'stages', to_jsonb(o.internal_codes))
                                               ORDER BY o.sort_order, o.code)
                                FROM app.tx_steps_of(t.id) o), '[]'::jsonb))), '{}'::jsonb)
    INTO v
    FROM public.transactions t
   WHERE t.id = ANY (p_txs)
     AND (app.has_branch_role(t.org_id, t.branch_id, app.staff_roles()) OR app.is_tx_client(t.id));
  RETURN v;
END $$;
REVOKE EXECUTE ON FUNCTION public.tx_stage_steps(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tx_stage_steps(uuid[]) TO authenticated;

-- ---------------------------------------------------------------------
-- 2. alert causes (20261216007100, re-created): the internal stage as a detail of a grouped owner step (lines marked SD)
-- ---------------------------------------------------------------------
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
   WHERE NOT EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = z.transaction_id AND app.li_quiet_tx(t.import_run_id, t.operational_status))
$$;

-- ---------------------------------------------------------------------
-- 3. the platform subscription request: one refusal for every limit
-- ---------------------------------------------------------------------
-- the platform subscription request (20261216009500 body; the per-phone / per-e-mail refusals are now uniform, lines marked UR)
CREATE OR REPLACE FUNCTION public.submit_platform_signup(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_signals jsonb;
  v_key     uuid;
  v_replay  jsonb;
  v_office  text;
  v_contact text;
  v_phone   text;
  v_email   text;
  v_city    text;
  v_plan    text;
  v_notes   text;
  v_lang    text;
  v_row     public.platform_signup_requests;
BEGIN
  IF payload IS NULL OR jsonb_typeof(payload) <> 'object' THEN PERFORM app.fail('MRS_INVALID', 'payload'); END IF;
  IF length(payload::text) > 8000 THEN PERFORM app.fail('MRS_TOO_LONG', 'payload'); END IF;
  v_signals := payload -> 'antispam';
  payload := payload - 'antispam';
  PERFORM app.only_keys(payload, ARRAY['idempotencyKey','office_name','contact_name','phone','email','city','plan_code','notes','lang','consent']);
  v_key := app.idem_key_from(payload);
  v_replay := app.idem_begin('submit_platform_signup', v_key, payload, NULL);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM app.antispam_gate('contact', v_signals, NULL);

  v_office := app.ptext(payload, 'office_name', 160, true);
  IF char_length(v_office) < 2 THEN PERFORM app.fail('MRS_INVALID', 'office_name'); END IF;
  v_contact := app.ptext(payload, 'contact_name', 120, true);
  IF char_length(v_contact) < 2 THEN PERFORM app.fail('MRS_INVALID', 'contact_name'); END IF;
  v_phone := app.norm_phone(app.ptext(payload, 'phone', 25, true), true);
  IF v_phone IS NULL THEN PERFORM app.fail('MRS_INVALID', 'phone'); END IF;
  v_email := lower(app.ptext(payload, 'email', 160, true));
  IF NOT app.is_email(v_email) THEN PERFORM app.fail('MRS_INVALID', 'email'); END IF;
  v_city := app.ptext(payload, 'city', 80, true);
  IF char_length(v_city) < 2 THEN PERFORM app.fail('MRS_INVALID', 'city'); END IF;
  v_plan := lower(app.ptext(payload, 'plan_code', 31));
  IF v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans p WHERE p.code = v_plan AND p.is_active AND p.is_public AND p.code <> 'pilot') THEN
    PERFORM app.fail('MRS_INVALID', 'plan_code');
  END IF;
  v_notes := app.ptext(payload, 'notes', 1000);
  v_lang := CASE WHEN payload ->> 'lang' = 'en' THEN 'en' ELSE 'ar' END;
  IF NOT app.pbool(payload, 'consent') THEN PERFORM app.fail('MRS_REQUIRED', 'consent'); END IF;

  IF (SELECT count(*) FROM public.platform_signup_requests r
       WHERE r.phone = v_phone AND r.created_at > now() - interval '1 hour') >= 3 THEN
    PERFORM app.fail('MRS_RATE_LIMITED', 'try_later');   -- UR (was 'phone')
  END IF;
  IF (SELECT count(*) FROM public.platform_signup_requests r
       WHERE r.email = v_email AND r.created_at > now() - interval '1 hour') >= 3 THEN
    PERFORM app.fail('MRS_RATE_LIMITED', 'try_later');   -- UR (was 'email')
  END IF;
  IF (SELECT count(*) FROM public.platform_signup_requests r
       WHERE r.created_at > now() - interval '10 minutes') >= 60 THEN
    PERFORM app.fail('MRS_RATE_LIMITED', 'try_later');
  END IF;

  INSERT INTO public.platform_signup_requests (office_name, contact_name, phone, email, city, plan_code, notes, lang, submitted_by)
  VALUES (v_office, v_contact, v_phone, v_email, v_city, v_plan, v_notes, v_lang, auth.uid())
  RETURNING * INTO v_row;
  RETURN app.idem_finish('submit_platform_signup', v_key, jsonb_build_object('ref', v_row.ref, 'created_at', v_row.created_at));
END $$;

REVOKE ALL ON FUNCTION public.submit_platform_signup(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_platform_signup(jsonb) TO anon, authenticated;
