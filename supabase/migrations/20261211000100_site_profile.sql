-- =====================================================================
-- 20261211000100_site_profile — the office website reads the office's own identity (2026-11-23)
--   Owner request: every subscribed office customises its website. Stage A: the website shows what the office already
--   keeps in its organisation settings (admin_update_org, 20261102000200) — names, accent colour, phone, e-mail,
--   addresses, logo — instead of fixed text. No new setting is added here.
--   1. public.site_profile(p_org_slug) → {name_ar, name_en, brand_color, contact_phone, contact_email, address_ar,
--      address_en, logo_path} or NULL — anon + authenticated (the public website). Only an ACTIVE office, only these
--      public keys (never other settings, ids, members or counters). Unknown / malformed slug → NULL.
--   2. public.site_logo_visible(name) — true only when the object is the CURRENT logo (settings.logo_path) of an active
--      office; policy marsa_org_assets_site_logo (SELECT on storage.objects, TO anon) lets a visitor get a short-lived
--      signed URL for that one object. Every other object of the private bucket 'org-assets' stays members-only.
--   Re-runnable (CREATE OR REPLACE / DROP POLICY IF EXISTS + CREATE / ON CONFLICT); changes no data.
--   Down-path: DROP POLICY marsa_org_assets_site_logo ON storage.objects; DROP FUNCTION public.site_profile(text),
--   public.site_logo_visible(text); DELETE FROM public.schema_versions WHERE version = '20261211000100'.
--   No BEGIN/COMMIT (the SQL editor wraps the run).
-- =====================================================================

DO $pre$
BEGIN
  IF to_regclass('public.schema_versions') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261210000100') THEN
    RAISE EXCEPTION 'SITE PROFILE preflight: apply org_served_ports first (schema_versions lacks 20261210000100)';
  END IF;
  IF to_regclass('storage.objects') IS NULL OR to_regprocedure('app.org_asset_org(text)') IS NULL THEN
    RAISE EXCEPTION 'SITE PROFILE preflight: Storage or app.org_asset_org (org_logo, 20261202000100) missing';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261211000100', 'site_profile')
ON CONFLICT (version) DO NOTHING;

-- ---------------------------------------------------------------------
-- 1. the public identity of one office
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_profile(p_org_slug text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_o public.organizations; v_s jsonb;
BEGIN
  IF p_org_slug IS NULL OR p_org_slug !~ '^[a-z0-9][a-z0-9-]{1,39}$' THEN RETURN NULL; END IF;
  SELECT * INTO v_o FROM public.organizations o WHERE o.slug = p_org_slug AND o.is_active;
  IF v_o.id IS NULL THEN RETURN NULL; END IF;
  v_s := CASE WHEN jsonb_typeof(v_o.settings) = 'object' THEN v_o.settings ELSE '{}'::jsonb END;
  RETURN jsonb_build_object(
    'name_ar', v_o.name_ar,
    'name_en', v_o.name_en,
    'brand_color', CASE WHEN (v_s ->> 'brand_color') ~ '^#[0-9a-fA-F]{6}$' THEN lower(v_s ->> 'brand_color') END,
    'contact_phone', v_s ->> 'contact_phone',
    'contact_email', v_s ->> 'contact_email',
    'address_ar', v_s ->> 'address_ar',
    'address_en', v_s ->> 'address_en',
    'logo_path', CASE WHEN app.org_asset_org(v_s ->> 'logo_path') = v_o.id THEN v_s ->> 'logo_path' END);
END $$;
REVOKE EXECUTE ON FUNCTION public.site_profile(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_profile(text) TO anon, authenticated;

-- ---------------------------------------------------------------------
-- 2. a visitor may read exactly the current logo of an active office
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.site_logo_visible(p_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_name IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.organizations o
     WHERE o.id = app.org_asset_org(p_name) AND o.is_active
       AND jsonb_typeof(o.settings) = 'object' AND o.settings ->> 'logo_path' = p_name)
$$;
-- in public (not app): the anon role has no USAGE on schema app, and a storage policy runs as the caller.
-- Callable as an RPC too; it only answers whether a given (unguessable) object name is an active office's current logo.
REVOKE EXECUTE ON FUNCTION public.site_logo_visible(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_logo_visible(text) TO anon, authenticated;

DROP POLICY IF EXISTS marsa_org_assets_site_logo ON storage.objects;
CREATE POLICY marsa_org_assets_site_logo ON storage.objects FOR SELECT TO anon
  USING (bucket_id = 'org-assets' AND public.site_logo_visible(name));
