-- =====================================================================
-- 20261216009500_platform_signup — the platform and the office are separate (owner review 2026-11-26, part 4)
--   The platform home page (index.html) sent «اطلب الاشتراك» to the OFFICE contact page, so a subscription request
--   landed in the office's «رسائل التواصل». And its plan prices were written in the page while the platform panel said
--   «لم يُسعَّر». This file gives the platform its own intake and one source for the public plan list.
--   1. public.plans.is_public (boolean, default false): «تظهر في صفحة المنصة». Added once; when the column is first added
--      basic / pro / enterprise are marked public (the three cards the home page showed). pilot is never public (the
--      default plan of every organization). The price stays the platform's price_monthly_sar (NULL = «السعر عند الطلب»);
--      no price is seeded here (the owner sets it in the platform panel).
--      app.g7_plan_json (20261108000100) re-created: + 'is_public' (everything else unchanged).
--   2. public.platform_signup_requests: a PLATFORM-level table (no org_id: the request comes before the office exists).
--      RLS on, no policy, nothing granted to any API role (REVOKE ALL FROM PUBLIC, anon, authenticated), its identity
--      sequence too; written only by public.submit_platform_signup, read / changed only by platform admins through the
--      platform_* RPCs below. Audited (app.tg_audit, org_id NULL) + updated_at touch.
--   3. RPCs
--      public.public_plans()                          anon + authenticated, read-only: the ACTIVE and PUBLIC plans only,
--                                                     with code, names, sort, monthly price (or null), currency, period and
--                                                     limits — never notes, org counts or any internal field.
--      public.submit_platform_signup(payload jsonb)   anon + authenticated: office name, contact person, phone, e-mail,
--                                                     city, plan (optional, an active public plan), notes, consent. Anti-spam
--                                                     exactly as the contact form (20261113000100): payload.antispam
--                                                     (decoy + fill time) stripped before the idempotency hash, then
--                                                     app.antispam_gate('contact', …) — the per-IP limits of the 'contact'
--                                                     action (no new action: the gate and its CHECK lists stay untouched;
--                                                     the platform form and the office contact forms share that per-IP
--                                                     budget). Plus: 3 per phone and 3 per e-mail per hour, 60 site-wide per
--                                                     10 minutes. Idempotent (payload.idempotencyKey). → {ref, created_at}
--      public.platform_list_signup_requests(p_status text, p_limit int)   platform admins: the requests, newest first.
--      public.platform_set_signup_request(p_id uuid, p_status text, p_note text)   platform admins: new → contacted /
--                                                     converted / rejected (any order, the note is kept).
--      public.platform_set_plan_public(p_code text, p_public boolean)    platform admins: show / hide a plan on the home
--                                                     page (pilot refused). → the plan (app.g7_plan_json)
--   Every public.* function: SECURITY DEFINER SET search_path = '', errors through app.fail, explicit grants.
--   Re-runnable (IF NOT EXISTS / CREATE OR REPLACE / DROP … IF EXISTS / ON CONFLICT DO NOTHING); changes no existing row
--   on a re-run (is_public is seeded only in the run that adds the column).
--   Down-path (after a backup): DROP FUNCTION public.public_plans(), public.submit_platform_signup(jsonb),
--   public.platform_list_signup_requests(text, int), public.platform_set_signup_request(uuid, text, text),
--   public.platform_set_plan_public(text, boolean); DROP TABLE public.platform_signup_requests; re-paste app.g7_plan_json
--   from 20261108000100; ALTER TABLE public.plans DROP COLUMN is_public;
--   DELETE FROM public.schema_versions WHERE version = '20261216009500'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261215000100') THEN
    RAISE EXCEPTION 'PLATFORM SIGNUP preflight: apply team_tiers first (schema_versions lacks 20261215000100)';
  END IF;
  IF to_regclass('public.plans') IS NULL OR to_regprocedure('app.antispam_gate(text, jsonb, uuid)') IS NULL
     OR to_regprocedure('app.idem_begin(text, uuid, jsonb, uuid)') IS NULL THEN
    RAISE EXCEPTION 'PLATFORM SIGNUP preflight: G7 plans (20261108000100) / public anti-spam (20261113000100) missing';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216009500', 'platform_signup')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. plans.is_public (seeded only when the column is added)
-- ---------------------------------------------------------------------
DO $pub$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'plans' AND column_name = 'is_public') THEN
    ALTER TABLE public.plans ADD COLUMN is_public boolean NOT NULL DEFAULT false;
    UPDATE public.plans SET is_public = true WHERE code IN ('basic', 'pro', 'enterprise');
  END IF;
END $pub$;
COMMENT ON COLUMN public.plans.is_public IS 'Shown on the platform home page (public.public_plans) when also active. pilot is never public.';

-- 20261108000100 + is_public
CREATE OR REPLACE FUNCTION app.g7_plan_json(p public.plans) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('code', p.code, 'name_ar', p.name_ar, 'name_en', p.name_en, 'sort', p.sort, 'is_active', p.is_active,
           'limits', app.g7_plan_limits(p), 'price_monthly_sar', p.price_monthly_sar, 'notes', p.notes,
           'orgs', (SELECT count(*) FROM public.org_subscriptions s WHERE s.plan_code = p.code),
           'updated_at', p.updated_at, 'is_public', p.is_public)
$$;
REVOKE ALL ON FUNCTION app.g7_plan_json(public.plans) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. platform_signup_requests (platform level, no API access)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_signup_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  ref           text GENERATED ALWAYS AS ('PS-' || lpad(seq::text, 6, '0')) STORED,
  office_name   text NOT NULL CHECK (char_length(office_name) BETWEEN 2 AND 160),
  contact_name  text NOT NULL CHECK (char_length(contact_name) BETWEEN 2 AND 120),
  phone         text NOT NULL CHECK (char_length(phone) BETWEEN 9 AND 25),
  email         text NOT NULL CHECK (char_length(email) BETWEEN 5 AND 160),
  city          text NOT NULL CHECK (char_length(city) BETWEEN 2 AND 80),
  plan_code     text REFERENCES public.plans(code) ON DELETE SET NULL,
  notes         text CHECK (char_length(notes) <= 1000),
  lang          text NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar', 'en')),
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'rejected')),
  status_note   text CHECK (char_length(status_note) <= 500),
  handled_by    uuid,
  handled_at    timestamptz,
  submitted_by  uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.platform_signup_requests IS 'Subscription requests from the platform home page (index.html). Platform level (no org). Written only by submit_platform_signup; read / changed only by platform admins (platform_list_signup_requests / platform_set_signup_request). Never in an office inbox.';
CREATE INDEX IF NOT EXISTS platform_signup_requests_created_idx ON public.platform_signup_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS platform_signup_requests_phone_idx ON public.platform_signup_requests (phone, created_at);
CREATE INDEX IF NOT EXISTS platform_signup_requests_email_idx ON public.platform_signup_requests (email, created_at);

ALTER TABLE public.platform_signup_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.platform_signup_requests FROM PUBLIC, anon, authenticated;
SELECT app.drop_policies('platform_signup_requests');
DO $seq$
DECLARE s text := pg_get_serial_sequence('public.platform_signup_requests', 'seq');
BEGIN
  IF s IS NOT NULL THEN EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated', s); END IF;
END $seq$;

DROP TRIGGER IF EXISTS trg_touch ON public.platform_signup_requests;
CREATE TRIGGER trg_touch BEFORE UPDATE ON public.platform_signup_requests FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
DROP TRIGGER IF EXISTS trg_audit ON public.platform_signup_requests;
CREATE TRIGGER trg_audit AFTER INSERT OR UPDATE OR DELETE ON public.platform_signup_requests FOR EACH ROW EXECUTE FUNCTION app.tg_audit();

-- ---------------------------------------------------------------------
-- 3. RPCs
-- ---------------------------------------------------------------------
-- the public plan list of the home page (visitor by design: no auth.uid() check; read-only, public fields only)
CREATE OR REPLACE FUNCTION public.public_plans() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'code', p.code, 'name_ar', p.name_ar, 'name_en', p.name_en, 'sort', p.sort,
           'price_monthly_sar', p.price_monthly_sar, 'currency', 'SAR', 'period', 'month',
           'limits', app.g7_plan_limits(p)) ORDER BY p.sort, p.code), '[]'::jsonb)
    FROM public.plans p
   WHERE p.is_active AND p.is_public AND p.code <> 'pilot'
$$;

-- the platform subscription request (visitor by design; anti-spam as submit_contact_message)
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
    PERFORM app.fail('MRS_RATE_LIMITED', 'phone');
  END IF;
  IF (SELECT count(*) FROM public.platform_signup_requests r
       WHERE r.email = v_email AND r.created_at > now() - interval '1 hour') >= 3 THEN
    PERFORM app.fail('MRS_RATE_LIMITED', 'email');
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

CREATE OR REPLACE FUNCTION public.platform_list_signup_requests(p_status text DEFAULT NULL, p_limit int DEFAULT 200) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF NOT app.is_platform_admin() THEN PERFORM app.fail('MRS_FORBIDDEN'); END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('new', 'contacted', 'converted', 'rejected') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  RETURN coalesce((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC)
      FROM (SELECT r.created_at, jsonb_build_object('id', r.id, 'ref', r.ref, 'office_name', r.office_name, 'contact_name', r.contact_name,
                     'phone', r.phone, 'email', r.email, 'city', r.city, 'plan_code', r.plan_code,
                     'plan_name_ar', (SELECT p.name_ar FROM public.plans p WHERE p.code = r.plan_code),
                     'plan_name_en', (SELECT p.name_en FROM public.plans p WHERE p.code = r.plan_code),
                     'notes', r.notes, 'lang', r.lang, 'status', r.status, 'status_note', r.status_note,
                     'handled_at', r.handled_at, 'created_at', r.created_at) j
              FROM public.platform_signup_requests r
             WHERE p_status IS NULL OR r.status = p_status
             ORDER BY r.created_at DESC
             LIMIT greatest(1, least(coalesce(p_limit, 200), 500))) x), '[]'::jsonb);
END $$;

CREATE OR REPLACE FUNCTION public.platform_set_signup_request(p_id uuid, p_status text, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_row public.platform_signup_requests; v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF NOT app.is_platform_admin() THEN PERFORM app.fail('MRS_FORBIDDEN'); END IF;
  IF p_status IS NULL OR p_status NOT IN ('new', 'contacted', 'converted', 'rejected') THEN PERFORM app.fail('MRS_INVALID', 'status'); END IF;
  IF char_length(v_note) > 500 THEN PERFORM app.fail('MRS_TOO_LONG', 'note'); END IF;
  UPDATE public.platform_signup_requests r
     SET status = p_status, status_note = coalesce(v_note, r.status_note), handled_by = auth.uid(), handled_at = now()
   WHERE r.id = p_id
  RETURNING * INTO v_row;
  IF v_row.id IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'request'); END IF;
  RETURN jsonb_build_object('id', v_row.id, 'ref', v_row.ref, 'status', v_row.status, 'status_note', v_row.status_note, 'handled_at', v_row.handled_at);
END $$;

CREATE OR REPLACE FUNCTION public.platform_set_plan_public(p_code text, p_public boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p public.plans;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM app.fail('MRS_AUTH_REQUIRED'); END IF;
  IF NOT app.is_platform_admin() THEN PERFORM app.fail('MRS_FORBIDDEN'); END IF;
  IF p_public IS NULL THEN PERFORM app.fail('MRS_REQUIRED', 'is_public'); END IF;
  SELECT * INTO p FROM public.plans x WHERE x.code = p_code FOR UPDATE;
  IF p.code IS NULL THEN PERFORM app.fail('MRS_NOT_FOUND', 'plan'); END IF;
  IF p.code = 'pilot' AND p_public THEN PERFORM app.fail('MRS_INVALID', 'pilot_public'); END IF;
  UPDATE public.plans x SET is_public = p_public, updated_by = auth.uid() WHERE x.code = p.code RETURNING * INTO p;
  RETURN app.g7_plan_json(p);
END $$;

-- ---------------------------------------------------------------------
-- 4. privileges
-- ---------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.public_plans(), public.submit_platform_signup(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_plans(), public.submit_platform_signup(jsonb) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.platform_list_signup_requests(text, int), public.platform_set_signup_request(uuid, text, text),
  public.platform_set_plan_public(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_list_signup_requests(text, int), public.platform_set_signup_request(uuid, text, text),
  public.platform_set_plan_public(text, boolean) TO authenticated;
