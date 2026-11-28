-- =====================================================================
-- 20261216007100_tx_stage_steps_rpc — one stage list everywhere: the owner steps of a transaction for staff AND its client
-- (owner review 2026-11-26, «قائمتان للمراحل»: the transaction page shows the owner's steps from the settings, while «مهامي
--  اليوم», the follow-up / document rules, the alert texts and the client page still showed the 10 internal stages)
--   The 10 internal stages (transactions.operational_status) stay the ENGINE; what a user sees is the owner step of the
--   transaction's stage set (tx_stage_sets / tx_stage_steps, 20261204000100; the defaults when no set applies).
--   1. app.tx_steps_of(tx): the active steps of the set that applies to a transaction (app.tx_stage_set_for), else
--      app.default_stage_steps() — the same choice tx_lifecycle.steps makes. Internal helper (no API exposure).
--   2. public.tx_stage_steps(p_txs uuid[]): {"<tx id>": {"stage_set": {id, name_ar, name_en} | null, "steps": [{code,
--      label_ar, label_en, sort, stages}]}} for the transactions the caller may see: staff of the transaction's branch
--      (app.has_branch_role + app.staff_roles(), as transactions_select) OR the transaction's client user when it is not a
--      draft (app.is_tx_client, as 20261203000100). The client page cannot read tx_stage_sets / tx_stage_steps (RLS: staff
--      only) and tx_lifecycle is staff-only; this is the client-visible step list. An id the caller may not see is left
--      out silently (no existence oracle); at most 200 ids per call (MRS_INVALID p_txs). Reads only; changes no row.
--   3. app.alert_causes (20261128000100 body, re-created): the two titles that name a stage now name the OWNER step that
--      holds it — «مستندات ناقصة قبل مرحلة «نشطة»» instead of «… «البيان الجمركي»», and «معاملة بلا تحديث في حالة
--      «جديدة»» (status_stale). The dedupe keys still carry the internal code (unchanged: no alert is re-opened), every
--      other branch is byte-identical. Lines changed are marked «OS».
--   Billing stays manual (owner decision 2026-11-20): nothing here moves a transaction; app.advance_tx_status and the
--   container trigger are not touched.
--   CREATE OR REPLACE keeps alert_causes' privileges. Re-runnable (CREATE OR REPLACE + REVOKE / GRANT, ON CONFLICT).
--   Down-path: re-create app.alert_causes from 20261128000100 (its body, verbatim); DROP FUNCTION
--   public.tx_stage_steps(uuid[]), app.tx_steps_of(uuid); DELETE FROM public.schema_versions WHERE version = '20261216007100'.
--   The pages fall back by themselves while this file is not applied: staff read the stage sets directly (RLS), the client
--   page shows the default owner steps.
--   No BEGIN/COMMIT (the SQL editor wraps the run).
-- =====================================================================

DO $pre$
BEGIN
  IF to_regclass('public.schema_versions') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261215000100') THEN
    RAISE EXCEPTION 'TX STAGE STEPS RPC preflight: apply team_tiers first (schema_versions lacks 20261215000100)';
  END IF;
  IF to_regprocedure('app.tx_stage_set_for(uuid)') IS NULL OR to_regprocedure('app.default_stage_steps()') IS NULL
     OR to_regprocedure('app.is_tx_client(uuid)') IS NULL OR to_regprocedure('app.att_reasons(uuid,uuid[],timestamptz)') IS NULL
     OR to_regprocedure('app.empty_return_rules(uuid)') IS NULL THEN
    RAISE EXCEPTION 'TX STAGE STEPS RPC preflight: tx_stage_sets (20261204000100) / draft_client_hidden / return_extension missing';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216007100', 'tx_stage_steps_rpc')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. the owner steps of a transaction (its set, else the defaults)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tx_steps_of(p_tx uuid)
RETURNS TABLE (code text, label_ar text, label_en text, sort_order int, internal_codes text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH s AS (SELECT app.tx_stage_set_for(p_tx) AS id)
  SELECT x.code, x.label_ar, x.label_en, x.sort_order, x.internal_codes
    FROM s JOIN public.tx_stage_steps x ON x.set_id = s.id AND x.is_active
  UNION ALL
  SELECT d.code, d.label_ar, d.label_en, d.sort_order, d.internal_codes
    FROM s CROSS JOIN app.default_stage_steps() d WHERE s.id IS NULL
$$;
REVOKE EXECUTE ON FUNCTION app.tx_steps_of(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. the step list of the transactions the caller may see (staff of the branch, or the client of a non-draft)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tx_stage_steps(p_txs uuid[]) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF p_txs IS NULL OR coalesce(cardinality(p_txs), 0) > 200 THEN PERFORM app.fail('MRS_INVALID', 'p_txs'); END IF;
  SELECT coalesce(jsonb_object_agg(t.id::text, jsonb_build_object(
           'stage_set', (SELECT jsonb_build_object('id', s.id, 'name_ar', s.name_ar, 'name_en', s.name_en)
                           FROM public.tx_stage_sets s WHERE s.id = app.tx_stage_set_for(t.id)),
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
-- 3. alert causes (20261128000100, re-created): the stage named in a title is the owner step (lines marked OS)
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
           coalesce(os.label_ar, nx.label_ar) AS stage_ar, coalesce(os.label_en, os.label_ar, nx.label_en) AS stage_en,   -- OS
           string_agg(x.label_ar, '، ' ORDER BY x.document_kind) AS kinds_ar,
           string_agg(x.label_en, ', ' ORDER BY x.document_kind) AS kinds_en
      FROM active_tx t
      JOIN LATERAL (SELECT l.code, l.label_ar, l.label_en FROM public.status_labels l
                     WHERE l.domain = 'operational_status' AND l.sort > app.code_sort('operational_status', t.operational_status)
                     ORDER BY l.sort LIMIT 1) nx ON true
      -- OS: the owner step (the transaction's stage set, else the defaults) that holds the next internal stage
      LEFT JOIN LATERAL (SELECT o.label_ar, o.label_en FROM app.tx_steps_of(t.id) o
                          WHERE nx.code = ANY (o.internal_codes) ORDER BY o.sort_order, o.code LIMIT 1) os ON true
      JOIN LATERAL app.tx_requirements(t.id) x ON x.required_for_stage = nx.code AND NOT x.is_optional
                                               AND x.status IN ('missing','unreviewed')
     GROUP BY t.id, t.branch_id, t.ref, nx.code, nx.label_ar, nx.label_en, os.label_ar, os.label_en),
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
