/* ==========================================================================
   مرسى | MARSA — the fee invoices of a transaction and their payments «فواتير المعاملة وسداداتها» (namespace 'fee'),
   ar + en. Owner request 3 Dec 2026 (docs/owner/new-tx-flow-redesign-2026-12-01.md ج3-ج), migration
   20261218000100_tx_fee_invoices.sql. (The transaction page reader has its own namespace 'feer', assets/i18n/feer.js.) Used by:
     - assets/js/fin/fee-statement.js the finance statement #tx_fees and the types settings card (keys tile_*, period_*,
                                     c_*, t_*, types_*);
     - assets/js/fin/payments.js     «سجّل في السدادات»: the payment form prefilled from a fee invoice (keys pay_*);
     - assets/js/rpt/export.js       the export file of the statement (c_*, tot_*, crit_*).
   Label families: status_<unpaid|paid|undocumented>, payer_<office|client>, tone_<red|yellow|green|grey>,
   mm_<importer|bl|container>, src_<reading|manual|checklist|archive>. Numbers are written 0-9. Load after i18n.js.
   ========================================================================== */
(function () {
  'use strict';
  if (!window.MarsaI18n || typeof window.MarsaI18n.register !== 'function') return;
  window.MarsaI18n.register('fee', {
    ar: {
      nav_title: 'فواتير المعاملات وسداداتها',
      sub: 'فواتير الموانئ والتفريغ والتمديد وإذن التسليم لكل معاملة، ومن سدّدها. الإجابة في «الإجراءات» بصفحة المعاملة تظهر هنا مباشرة.',
      // the three totals + the colour counts
      tile_office: 'ما سدّده المكتب عن العملاء', tile_client: 'ما سدّده العملاء مباشرة', tile_unpaid: 'لم يُسدَّد بعد',
      tile_red: 'متأخرة', tile_yellow: 'تختلف عن المعاملة', tile_unrec: 'مسددة ولم تُسجَّل في السدادات', tile_foot: '{n} فاتورة', tile_hint: 'اضغط لعرض هذه الفواتير فقط، واضغط مرة أخرى للإلغاء.',
      // period chips + range + search
      period_aria: 'الفترة', period_today: 'اليوم', period_week: 'الأسبوع', period_month: 'الشهر', period_all: 'الكل',
      f_from: 'من تاريخ', f_to: 'إلى تاريخ', search: 'بحث في الكشف', search_ph: 'رقم المعاملة أو الفاتورة أو السداد أو العميل أو الحاوية',
      clear: 'مسح الفلاتر', results_n: '{n} فاتورة', cf_shown: 'المعروض {n} من {m} (فلاتر الأعمدة)', cf_clear_all: 'مسح فلاتر الأعمدة',
      page_note: 'فلاتر الأعمدة تعمل على أول {n} سطر المحمّلة في هذه الصفحة.',
      cf_page_only: 'الفلتر على {n} سطر محمّل فقط من أصل {m}؛ ضيّق الفترة أو البحث ليشمل الكل',
      empty_title: 'لا توجد فواتير سداد في هذه الفترة', empty_text: 'غيّر الفترة أو امسح البحث.',
      export_title: 'تصدير الكشف',
      // columns (screen + file)
      c_date: 'التاريخ', c_tx: 'المعاملة', c_client: 'العميل', c_type: 'نوع الفاتورة', c_issuer: 'الجهة', c_invoice_no: 'رقم الفاتورة',
      c_payment_no: 'رقم السداد', c_amount: 'المبلغ', c_status: 'الحالة', c_payer: 'من سدّد', c_proof: 'الإثبات', c_note: 'ملاحظة',
      // labels
      status_unpaid: 'غير مسددة', status_paid: 'مسددة', status_undocumented: 'غير موثّق — أرشيف',
      payer_office: 'المكتب', payer_client: 'العميل',
      tone_red: 'متأخرة', tone_yellow: 'تختلف عن المعاملة', tone_green: 'مسددة ومعها إثبات', tone_grey: 'غير موثّق — أرشيف',
      mm_importer: 'رقم المستورد لا يطابق العميل', mm_bl: 'البوليصة ليست بوليصة المعاملة', mm_container: 'حاوية ليست في المعاملة',
      src_reading: 'من القراءة', src_manual: 'يدوي', src_checklist: 'من الإجراءات', src_archive: 'أرشيف',
      proof_receipt: 'إيصال مرفق', receipt_missing: 'تعذّر العثور على ملف الإيصال في ملفات المعاملة.', proof_payment: 'سداد {ref}', proof_none: 'لا يوجد',
      record: 'سجّل في السدادات', record_aria: 'سجّل فاتورة {no} في السدادات',
      // the export file
      tot_n: 'الإجمالي: {n} فاتورة', tot_office: 'ما سدّده المكتب', tot_client: 'ما سدّده العملاء مباشرة', tot_unpaid: 'لم يُسدَّد بعد',
      crit_period: 'الفترة', crit_q: 'البحث', crit_status: 'الحالة', crit_payer: 'من سدّد', crit_type: 'نوع الفاتورة', crit_tone: 'اللون',
      crit_from: 'من تاريخ', crit_to: 'إلى تاريخ', crit_cf: 'فلتر العمود «{c}»',
      // the types settings card (org admin)
      types_title: 'أنواع فواتير السداد (الإعدادات)',
      types_sub: 'الأنواع وأسماؤها، والإجراء الذي تأتي منه، وبند الخدمة في السدادات، ومدة التأخير. لا يُحذف نوع: أوقفه أو أخفه.',
      types_add: 'إضافة نوع', types_empty: 'لا توجد أنواع بعد.', types_error: 'تعذّر تحميل الأنواع.',
      t_code: 'الرمز', t_label_ar: 'الاسم بالعربية', t_label_en: 'الاسم بالإنجليزية', t_action: 'رمز الإجراء المرتبط', t_service: 'بند الخدمة في السدادات',
      t_red: 'أيام قبل «متأخرة»', t_sort: 'الترتيب', t_hidden: 'مخفي من القوائم', t_active: 'مفعّل', t_state: 'الحالة', t_edit: 'تعديل',
      t_on: 'مفعّل', t_off: 'موقوف', t_hidden_on: 'مخفي', t_none: '—', t_saved: 'حُفظ النوع.',
      t_code_hint: 'حروف إنجليزية صغيرة وأرقام و _ (من 2 إلى 30). لا يتغير بعد الحفظ.', t_err_code: 'الرمز غير صالح.',
      t_red_hint: 'من 0 إلى 60 يومًا: بعدها تصبح الفاتورة غير المسددة «متأخرة» إن لم يكن لها آخر موعد.',
      t_action_hint: 'رمز بند «الإجراءات» الذي تُنشئ إجاباته سطر الفاتورة (مثل port_invoice). اتركه فارغًا إن لم يوجد.',
      t_title_new: 'نوع فاتورة سداد جديد', t_title_edit: 'تعديل نوع الفاتورة',
      // «سجّل في السدادات»: the payment form prefilled from a fee invoice (fin/payments.js)
      pay_from_fee: 'سداد من {type} رقم {no} للمعاملة {ref}. راجع الحقول ثم احفظ؛ يُربط السداد بالفاتورة تلقائيًا.',
      pay_mt_note: 'سدّدها المكتب ← «دفعت المؤسسة عن العميل»، وسدّدها العميل ← «دفع العميل للجهة مباشرة».',
      pay_not_recordable: 'لا يمكن تسجيل هذه الفاتورة في السدادات الآن: هي غير مسددة، أو لم يُحدَّد من سدّدها، أو مرتبطة بسداد محفوظ.',
      pay_attach_invoice: 'أرفق فاتورة الجهة من ملفات المعاملة', pay_attach_receipt: 'أرفق إيصال السداد من ملفات المعاملة',
      pay_attached: 'أُضيف الملف إلى المرفقات.', pay_attach_failed: 'تعذّر جلب الملف من ملفات المعاملة. نزّله ثم أرفقه يدويًا.',
      pay_back: 'رجوع إلى فواتير المعاملات', pay_saved: 'سُجّل السداد {ref} وربط بفاتورة السداد.', pay_fee_missing: 'فاتورة السداد غير موجودة أو لا تملك صلاحية رؤيتها.'
    },
    en: {
      nav_title: 'Transaction fee invoices',
      sub: 'Port, discharge, extension and delivery order invoices of each transaction, and who paid them. The answer in the transaction\'s «Actions» shows here at once.',
      tile_office: 'Paid by the office for clients', tile_client: 'Paid by clients directly', tile_unpaid: 'Not paid yet',
      tile_red: 'Late', tile_yellow: 'Differs from the transaction', tile_unrec: 'Paid, not yet in the payments register', tile_foot: '{n} invoices', tile_hint: 'Click to show only these invoices; click again to undo.',
      period_aria: 'Period', period_today: 'Today', period_week: 'This week', period_month: 'This month', period_all: 'All',
      f_from: 'From', f_to: 'To', search: 'Search the statement', search_ph: 'Transaction, invoice, payment no., client or container',
      clear: 'Clear filters', results_n: '{n} invoices', cf_shown: '{n} of {m} shown (column filters)', cf_clear_all: 'Clear column filters',
      page_note: 'The column filters work on the first {n} rows loaded on this page.',
      cf_page_only: 'filtering the {n} loaded rows only, of {m}; narrow the period or the search to cover all',
      empty_title: 'No fee invoices in this period', empty_text: 'Change the period or clear the search.',
      export_title: 'Export the statement',
      c_date: 'Date', c_tx: 'Transaction', c_client: 'Client', c_type: 'Invoice type', c_issuer: 'Issuer', c_invoice_no: 'Invoice no.',
      c_payment_no: 'Payment no.', c_amount: 'Amount', c_status: 'Status', c_payer: 'Paid by', c_proof: 'Proof', c_note: 'Note',
      status_unpaid: 'Unpaid', status_paid: 'Paid', status_undocumented: 'Not documented — archive',
      payer_office: 'Office', payer_client: 'Client',
      tone_red: 'Late', tone_yellow: 'Differs from the transaction', tone_green: 'Paid with proof', tone_grey: 'Not documented — archive',
      mm_importer: 'Importer no. does not match the client', mm_bl: 'B/L is not the transaction\'s B/L', mm_container: 'A container not in the transaction',
      src_reading: 'From the reading', src_manual: 'Manual', src_checklist: 'From the actions', src_archive: 'Archive',
      proof_receipt: 'Receipt attached', receipt_missing: 'The receipt file was not found among the transaction files.', proof_payment: 'Payment {ref}', proof_none: 'None',
      record: 'Record in payments', record_aria: 'Record invoice {no} in the payments',
      tot_n: 'Total: {n} invoices', tot_office: 'Paid by the office', tot_client: 'Paid by clients directly', tot_unpaid: 'Not paid yet',
      crit_period: 'Period', crit_q: 'Search', crit_status: 'Status', crit_payer: 'Paid by', crit_type: 'Invoice type', crit_tone: 'Colour',
      crit_from: 'From', crit_to: 'To', crit_cf: 'Column filter «{c}»',
      types_title: 'Fee invoice types (settings)',
      types_sub: 'The types and their names, the action they come from, the service item in the payments and the late delay. A type is never deleted: stop or hide it.',
      types_add: 'Add a type', types_empty: 'No types yet.', types_error: 'The types could not be loaded.',
      t_code: 'Code', t_label_ar: 'Arabic name', t_label_en: 'English name', t_action: 'Linked action code', t_service: 'Service item in the payments',
      t_red: 'Days before «late»', t_sort: 'Order', t_hidden: 'Hidden from the lists', t_active: 'Active', t_state: 'State', t_edit: 'Edit',
      t_on: 'Active', t_off: 'Stopped', t_hidden_on: 'Hidden', t_none: '—', t_saved: 'The type was saved.',
      t_code_hint: 'Lower-case English letters, digits and _ (2 to 30). Fixed once saved.', t_err_code: 'The code is not valid.',
      t_red_hint: '0 to 60 days: after that an unpaid invoice with no due date becomes «late».',
      t_action_hint: 'The code of the «Actions» item whose answers create the invoice row (e.g. port_invoice). Leave empty when none.',
      t_title_new: 'New fee invoice type', t_title_edit: 'Edit the invoice type',
      pay_from_fee: 'Payment of {type} no. {no} of transaction {ref}. Review the fields, then save; the payment is linked to the invoice.',
      pay_mt_note: 'Paid by the office → "the organization paid for the client"; paid by the client → "the client paid the entity directly".',
      pay_not_recordable: 'This invoice cannot be recorded in the payments now: it is unpaid, who paid it is not set, or a saved payment is linked already.',
      pay_attach_invoice: 'Attach the issuer invoice from the transaction files', pay_attach_receipt: 'Attach the payment receipt from the transaction files',
      pay_attached: 'The file was added to the attachments.', pay_attach_failed: 'The file could not be fetched from the transaction files. Download it, then attach it by hand.',
      pay_back: 'Back to the fee invoices', pay_saved: 'Payment {ref} recorded and linked to the fee invoice.', pay_fee_missing: 'The fee invoice does not exist or you may not see it.'
    }
  });
})();
