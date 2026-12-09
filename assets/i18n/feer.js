/* ==========================================================================
   مرسى | MARSA — the transaction's fee invoices «فواتير وسدادات» on the transaction page (namespace 'feer'), ar + en.
   Used by assets/js/ops/fee-reader.js (reading a fee invoice, the review form, the list of the transaction's fee
   invoices). Owner phase 5 (migration 20261218000100_tx_fee_invoices.sql). Load after i18n.js.
   Families: c_<column>, f_<field>, st_<status>, payer_<payer>, tone_<tone>, mm_<mismatch>, w_<reading warning code>.
   ========================================================================== */
(function () {
  'use strict';
  if (!window.MarsaI18n || typeof window.MarsaI18n.register !== 'function') return;
  window.MarsaI18n.register('feer', {
    ar: {
      title: 'فواتير وسدادات', loading: 'جارٍ التحميل…', none: '—', file: 'ملف', choose: 'اختر…', edit: 'تعديل',
      empty: 'لا توجد فواتير سداد لهذه المعاملة بعد.',
      manual: 'إدخال يدوي', read: 'اقرأ فاتورة السداد', reading: 'جارٍ القراءة…',
      unread_title: 'ملفات فواتير لم تُقرأ بعد',
      read_failed_manual: 'الملف محفوظ، ويمكنك إدخال بيانات الفاتورة يدويًا.',
      err_too_large: 'الملف أكبر من 4 ميغابايت، فلا يمكن قراءته آليًا.',
      // list
      c_type: 'النوع', c_issuer: 'الجهة', c_invoice_no: 'رقم الفاتورة', c_payment_no: 'رقم السداد', c_amount: 'المبلغ (ريال)',
      c_due_date: 'آخر موعد للسداد', c_status: 'الحالة', c_payer: 'الدافع', c_tone: 'التنبيه', c_actions: 'إجراءات',
      st_unpaid: 'غير مسددة', st_paid: 'مسددة', st_undocumented: 'غير موثّق — أرشيف',
      payer_office: 'المكتب', payer_client: 'العميل',
      tone_red: 'متأخرة', tone_yellow: 'تختلف عن المعاملة', tone_green: 'مسددة ولها إثبات', tone_grey: 'غير موثّق — أرشيف', tone_none: 'لا تنبيه',
      mm_importer: 'رقم المستورد لا يطابق العميل', mm_bl: 'البوليصة ليست في المعاملة', mm_container: 'حاوية ليست في المعاملة',
      linked_warn: 'يوجد سداد مسجّل مرتبط بهذه الفاتورة، راجعه في السدادات.',
      // form
      form_new: 'فاتورة سداد جديدة', form_review: 'راجع ما قُرئ من الفاتورة', form_edit: 'تعديل فاتورة السداد',
      review_hint: 'هذه قيم قرأها النظام آليًا. راجعها وصحّحها، ولن يُحفظ شيء حتى تضغط «حفظ».',
      f_fee_type: 'نوع الفاتورة', f_issuer_name: 'الجهة المصدرة', f_invoice_no: 'رقم الفاتورة', f_payment_no: 'رقم السداد',
      f_amount: 'المبلغ الإجمالي (ريال)', f_vat_amount: 'ضريبة القيمة المضافة', f_invoice_date: 'تاريخ الفاتورة', f_due_date: 'آخر موعد للسداد',
      f_importer_no_read: 'رقم المستورد على الفاتورة', f_bl_read: 'رقم البوليصة على الفاتورة', f_containers_read: 'الحاويات على الفاتورة',
      f_status: 'حالة السداد', f_payer: 'من دفع', f_paid_at: 'تاريخ السداد', f_note: 'ملاحظة',
      h_payment_no: 'رقم سداد من أرقام فقط، وليس رقم الفاتورة.', h_amount: 'بالأرقام 0-9، مثل 1250.50',
      h_due_date: 'فقط إن كان مطبوعًا على الفاتورة أنه آخر موعد للسداد.', h_containers: 'افصل بين الحاويات بفاصلة، مثل TSTU1234568',
      check_digit: 'خانة التحقق لا تطابق، راجع رقم الحاوية:',
      save: 'حفظ', saving: 'جارٍ الحفظ…', cancel: 'إلغاء',
      invalid: 'راجع هذه الحقول: {list}', saved: 'حُفظت فاتورة السداد.',
      saved_mismatch: 'حُفظت فاتورة السداد، وفيها بيانات تختلف عن المعاملة (تظهر باللون الأصفر).',
      // reading warnings
      w_conflicting_values: 'قُرئت قيم مختلفة لحقل واحد، راجعه.', w_doc_type_mismatch: 'يبدو أن المستند ليس فاتورة سداد معتادة، راجعه.',
      w_payment_no_format: 'رقم السداد المقروء ليس أرقامًا صحيحة، فتُرك فارغًا.', w_payment_no_is_invoice_no: 'رقم السداد المقروء هو رقم الفاتورة نفسه، فتُرك فارغًا.',
      w_amount_format: 'المبلغ المقروء ليس رقمًا واضحًا.', w_amount_not_positive: 'المبلغ المقروء ليس أكبر من صفر، فتُرك فارغًا.',
      w_vat_above_total: 'الضريبة المقروءة أكبر من الإجمالي، فتُركت فارغة.', w_currency_not_sar: 'الفاتورة ليست بالريال السعودي، راجع المبلغ.',
      w_date_format: 'تاريخ مقروء غير صحيح، فتُرك فارغًا.', w_due_before_invoice: 'آخر موعد للسداد قبل تاريخ الفاتورة، راجعه.',
      w_importer_no_format: 'رقم المستورد المقروء طويل جدًا، فتُرك فارغًا.', w_container_format: 'قيمة مقروءة ليست رقم حاوية، فتُركت.',
      w_container_check_digit: 'رقم حاوية مقروء لا تطابق خانة التحقق فيه، راجعه.', w_wrong_document_type: 'المستند ليس فاتورة سداد.',
      w_other: 'ملاحظة من القراءة، راجع القيم.'
    },
    en: {
      title: 'Fee invoices and payments', loading: 'Loading…', none: '—', file: 'File', choose: 'Choose…', edit: 'Edit',
      empty: 'No fee invoices for this transaction yet.',
      manual: 'Enter manually', read: 'Read fee invoice', reading: 'Reading…',
      unread_title: 'Invoice files not read yet',
      read_failed_manual: 'The file is saved; you can enter the invoice details by hand.',
      err_too_large: 'The file is larger than 4 MB, so it cannot be read automatically.',
      c_type: 'Type', c_issuer: 'Issuer', c_invoice_no: 'Invoice no.', c_payment_no: 'Payment no.', c_amount: 'Amount (SAR)',
      c_due_date: 'Pay before', c_status: 'Status', c_payer: 'Paid by', c_tone: 'Alert', c_actions: 'Actions',
      st_unpaid: 'Unpaid', st_paid: 'Paid', st_undocumented: 'Undocumented — archive',
      payer_office: 'Office', payer_client: 'Client',
      tone_red: 'Late', tone_yellow: 'Differs from the transaction', tone_green: 'Paid with proof', tone_grey: 'Undocumented — archive', tone_none: 'No alert',
      mm_importer: 'Importer number does not match the client', mm_bl: 'B/L is not on the transaction', mm_container: 'Container is not on the transaction',
      linked_warn: 'A recorded payment is linked to this invoice; check it in Payments.',
      form_new: 'New fee invoice', form_review: 'Review what was read from the invoice', form_edit: 'Edit fee invoice',
      review_hint: 'These values were read automatically. Check and correct them; nothing is saved until you press «Save».',
      f_fee_type: 'Invoice type', f_issuer_name: 'Issuer', f_invoice_no: 'Invoice no.', f_payment_no: 'Payment (SADAD) no.',
      f_amount: 'Total (SAR)', f_vat_amount: 'VAT', f_invoice_date: 'Invoice date', f_due_date: 'Pay before',
      f_importer_no_read: 'Importer no. on the invoice', f_bl_read: 'B/L no. on the invoice', f_containers_read: 'Containers on the invoice',
      f_status: 'Payment status', f_payer: 'Paid by', f_paid_at: 'Payment date', f_note: 'Note',
      h_payment_no: 'Digits only; not the invoice number.', h_amount: 'Digits 0-9, e.g. 1250.50',
      h_due_date: 'Only when the invoice prints it as the payment deadline.', h_containers: 'Separate containers with commas, e.g. TSTU1234568',
      check_digit: 'The check digit does not match; check the container number:',
      save: 'Save', saving: 'Saving…', cancel: 'Cancel',
      invalid: 'Check these fields: {list}', saved: 'Fee invoice saved.',
      saved_mismatch: 'Fee invoice saved; some details differ from the transaction (shown in yellow).',
      w_conflicting_values: 'Different values were read for one field; check it.', w_doc_type_mismatch: 'The document does not look like a usual fee invoice; check it.',
      w_payment_no_format: 'The payment number read is not valid digits, so it was left empty.', w_payment_no_is_invoice_no: 'The payment number read is the invoice number, so it was left empty.',
      w_amount_format: 'An amount read is not a clear number.', w_amount_not_positive: 'The amount read is not above zero, so it was left empty.',
      w_vat_above_total: 'The VAT read is above the total, so it was left empty.', w_currency_not_sar: 'The invoice is not in Saudi riyals; check the amount.',
      w_date_format: 'A date read is not valid, so it was left empty.', w_due_before_invoice: 'The payment deadline is before the invoice date; check it.',
      w_importer_no_format: 'The importer number read is too long, so it was left empty.', w_container_format: 'A value read is not a container number and was left out.',
      w_container_check_digit: 'A container number read fails its check digit; check it.', w_wrong_document_type: 'The document is not a fee invoice.',
      w_other: 'A note from the reading; check the values.'
    }
  });
})();
