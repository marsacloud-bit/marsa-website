-- =====================================================================
-- 20261216005100_platform_name_labels — wording of stored labels (owner review 2026-11-26)
--   1. The old platform name («مرسى» / "Marsa") is gone from the staff-visible labels of public.status_labels
--      (domains daftra_error, li_message, bill_intent_origin; seeded by 20261123000100 / 20261125000100). The texts now
--      say «المنصة» / "the platform": the platform name has ONE source (MarsaI18n.brand in assets/js/i18n.js), so a
--      stored label never repeats it.
--   2. Empty-container return proof (document_kind, seeded by 20261031000100): a gate-out / delivery EIR is NOT proof
--      of the return; the proof is the receipt issued when the EMPTY container is received at the yard (return EIR).
--      Same wording as the screens (assets/i18n/ops.js, appt.js, admin.js).
--   Wording only: codes, sort, client_visible and every rule are unchanged. No table, column or function is added.
--   Idempotent: each UPDATE changes a row only while it still holds the old seeded text, so a re-run (or a label already
--   changed by hand) is left alone.
--   Rollback: UPDATE the rows back to the texts of 20261031000100 / 20261123000100 / 20261125000100;
--   DELETE FROM public.schema_versions WHERE version = '20261216005100'.
--   No BEGIN/COMMIT (the SQL editor wraps the run).
-- =====================================================================

DO $pre$
BEGIN
  IF to_regclass('public.schema_versions') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_versions WHERE version = '20261215000100') THEN
    RAISE EXCEPTION 'PLATFORM NAME LABELS preflight: apply team_tiers first (schema_versions lacks 20261215000100)';
  END IF;
  IF to_regclass('public.status_labels') IS NULL THEN
    RAISE EXCEPTION 'PLATFORM NAME LABELS preflight: public.status_labels (20261031000100) missing';
  END IF;
END $pre$;

INSERT INTO public.schema_versions (version, name) VALUES ('20261216005100', 'platform_name_labels')
ON CONFLICT (version) DO NOTHING;

-- (domain, code, old ar, old en, new ar, new en): a row changes only while it still holds the old seeded text
WITH v(domain, code, old_ar, old_en, new_ar, new_en) AS (VALUES
  ('bill_intent_origin', 'marsa',
   'أنشأها مرسى', 'Created by Marsa',
   'أنشأتها المنصة', 'Created on the platform'),
  ('daftra_error', 'product_not_found',
   'لم يُعثر في دفترة على صنف بالكود {fields}. مرسى لا ينشئ أصنافًا.', 'No Daftra product found with code {fields}. Marsa never creates products.',
   'لم يُعثر في دفترة على صنف بالكود {fields}. المنصة لا تنشئ أصنافًا.', 'No Daftra product found with code {fields}. The platform never creates products.'),
  ('daftra_error', 'client_inactive',
   'العميل غير نشط في مرسى.', 'The client is inactive in Marsa.',
   'العميل غير نشط في المنصة.', 'The client is inactive on the platform.'),
  ('daftra_error', 'invoice_issued',
   'الفاتورة صادرة في دفترة؛ مرسى لا يعدّلها.', 'The invoice is issued in Daftra; Marsa never edits it.',
   'الفاتورة صادرة في دفترة؛ المنصة لا تعدّلها.', 'The invoice is issued in Daftra; the platform never edits it.'),
  ('li_message', 'exists_in_marsa',
   'موجود مسبقًا في مرسى (لا يُنشأ مرة ثانية)', 'Already in Marsa (not created twice)',
   'موجود مسبقًا في المنصة (لا يُنشأ مرة ثانية)', 'Already on the platform (not created twice)'),
  ('li_message', 'client_not_found',
   'العميل غير موجود في مرسى ولا في ملف العملاء', 'Client not found in Marsa nor in the customers file',
   'العميل غير موجود في المنصة ولا في ملف العملاء', 'Client not found on the platform nor in the customers file'),
  ('li_message', 'client_inactive',
   'العميل موقوف في مرسى', 'The client is inactive in Marsa',
   'العميل موقوف في المنصة', 'The client is inactive on the platform'),
  ('li_message', 'status_billed_historical',
   'معاملة مفوترة سابقًا في دفترة: تُستورد «تمت الفوترة» دون أي فوترة من مرسى', 'Billed before in Daftra: imported as «billed», Marsa bills nothing',
   'معاملة مفوترة سابقًا في دفترة: تُستورد «تمت الفوترة» دون أي فوترة من المنصة', 'Billed before in Daftra: imported as «billed», the platform bills nothing'),
  ('li_message', 'transport_company_unknown',
   'شركة النقل غير موجودة في مرسى؛ حُفظ اسمها في الملاحظات', 'Transport company not in Marsa; its name is kept in the notes',
   'شركة النقل غير موجودة في المنصة؛ حُفظ اسمها في الملاحظات', 'Transport company not on the platform; its name is kept in the notes'),
  ('li_message', 'operator_unknown',
   'المشغل غير موجود في مرسى أو لا يعمل في هذا المنفذ؛ حُفظ اسمه في الملاحظات', 'Operator not in Marsa or not at this port; its name is kept in the notes',
   'المشغل غير موجود في المنصة أو لا يعمل في هذا المنفذ؛ حُفظ اسمه في الملاحظات', 'Operator not on the platform or not at this port; its name is kept in the notes'),
  ('li_message', 'inactive_match',
   'طابق سجلًا موقوفًا في مرسى', 'Matched an inactive record in Marsa',
   'طابق سجلًا موقوفًا في المنصة', 'Matched an inactive record on the platform'),
  ('document_kind', 'container_delivery_eir',
   'إيصال تسليم الحاوية الممتلئة (EIR)', 'Container delivery EIR',
   'EIR الخروج من الميناء (تسليم الممتلئ)', 'Gate-out EIR from the port (full delivery)'),
  ('document_kind', 'empty_return_receipt',
   'إيصال استلام الفارغ من الساحة/المشغل', 'Empty gate-in receipt',
   'إيصال استلام الحاوية الفارغة في الساحة (EIR الإرجاع)', 'Empty-container receipt from the yard (return EIR)')
)
UPDATE public.status_labels s
   SET label_ar = CASE WHEN s.label_ar = v.old_ar THEN v.new_ar ELSE s.label_ar END,
       label_en = CASE WHEN s.label_en = v.old_en THEN v.new_en ELSE s.label_en END
  FROM v
 WHERE s.domain = v.domain AND s.code = v.code
   AND (s.label_ar = v.old_ar OR s.label_en = v.old_en);
