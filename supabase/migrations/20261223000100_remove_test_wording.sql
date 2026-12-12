-- =====================================================================
-- 20261223000100_remove_test_wording — display labels only (owner, 2026-12-12: «أي حاجة فيها تجريبية شيلها»): production
-- users see no «تجريبي / تجريبية» wording in the names and labels that come from the database.
--   1. the default plan (code 'pilot', unchanged): name_ar 'تجريبية (بلا حدود)' → 'الباقة الافتراضية (بلا حدود)',
--      name_en 'Pilot (unlimited)' → 'Default (unlimited)'.
--   2. status_labels (settings rows, never CHECK lists): daftra_mode / mock and msg_channel_mode / mock
--      'محاكاة تجريبية' / 'Mock (simulation)' → 'غير مربوط' / 'Not linked'.
--   The subscription status 'trial' has no status_labels row (its label «محدد المدة» / "Fixed-term" lives in
--   assets/i18n/platform.js); no code value, constraint, function or row other than these labels changes.
--   Each value is replaced only while it still holds the seeded text, so a name or label the owner already edited is kept.
--   Re-runnable (the second run matches nothing). After re-pasting 20261105000100 or 20261107000100 (their ON CONFLICT
--   DO UPDATE restores the old mock labels), re-paste this file straight after.
--   Down-path: UPDATE public.plans SET name_ar = 'تجريبية (بلا حدود)', name_en = 'Pilot (unlimited)' WHERE code = 'pilot';
--   UPDATE public.status_labels SET label_ar = 'محاكاة تجريبية', label_en = 'Mock (simulation)' WHERE code = 'mock' AND
--   domain IN ('daftra_mode', 'msg_channel_mode'); DELETE FROM public.schema_versions WHERE version = '20261223000100'.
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
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261222000100')
     OR to_regclass('public.plans') IS NULL
     OR to_regclass('public.status_labels') IS NULL THEN
    RAISE EXCEPTION 'REMOVE TEST WORDING preflight: apply tx_email_intake (20261222000100) first';
  END IF;
END $pre$;

-- 1. the default plan's display name (the code 'pilot' stays)
UPDATE public.plans
   SET name_ar = CASE WHEN name_ar = 'تجريبية (بلا حدود)' THEN 'الباقة الافتراضية (بلا حدود)' ELSE name_ar END,
       name_en = CASE WHEN name_en = 'Pilot (unlimited)' THEN 'Default (unlimited)' ELSE name_en END,
       updated_at = now()
 WHERE code = 'pilot'
   AND (name_ar = 'تجريبية (بلا حدود)' OR name_en = 'Pilot (unlimited)');

-- 2. the offline connection mode labels
WITH v (domain, code, old_ar, old_en, new_ar, new_en) AS (VALUES
  ('daftra_mode', 'mock', 'محاكاة تجريبية', 'Mock (simulation)', 'غير مربوط', 'Not linked'),
  ('msg_channel_mode', 'mock', 'محاكاة تجريبية', 'Mock (simulation)', 'غير مربوط', 'Not linked')
)
UPDATE public.status_labels s
   SET label_ar = CASE WHEN s.label_ar = v.old_ar THEN v.new_ar ELSE s.label_ar END,
       label_en = CASE WHEN s.label_en = v.old_en THEN v.new_en ELSE s.label_en END
  FROM v
 WHERE s.domain = v.domain AND s.code = v.code
   AND (s.label_ar = v.old_ar OR s.label_en = v.old_en);

INSERT INTO public.schema_versions (version, name) VALUES ('20261223000100', 'remove_test_wording')
ON CONFLICT (version) DO NOTHING;
