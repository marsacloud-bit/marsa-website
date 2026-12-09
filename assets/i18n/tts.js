/* ==========================================================================
   مرسى | MARSA — the transport statement «كشف حركة النقل» (namespace 'tts'), ar + en.
   Owner request 1 Dec 2026 (docs/owner/new-tx-flow-redesign-2026-12-01.md ج2; the phone column 3 Dec 2026), migration
   20261219000100_tx_transport.sql (transport_sheet, transport_sheet_pick, transport_sheet_find_tx). Used by:
     - assets/js/rpt/transport-sheet.js  the screen #transport_sheet (tile_*, period_*, f_*, pick_*, ...);
     - assets/js/rpt/export.js           the columns of the screen and of the file (c_*, tot_*, crit_*).
   Label families: match_<ok|review|picked>, reason_<no_match|no_numbers|conflict|linked_differs|declaration|bl|container>,
   archive_<only|exclude>, period_<today|week|month|all>, tile_<count|ok|review|picked|archive>. Numbers are written 0-9.
   Load after i18n.js.
   ========================================================================== */
(function () {
  'use strict';
  if (!window.MarsaI18n || typeof window.MarsaI18n.register !== 'function') return;
  window.MarsaI18n.register('tts', {
    ar: {
      nav_title: 'كشف حركة النقل',
      sub: 'مواعيد النقل من بطاقات الموعد المعتمدة، الجديدة والأرشيف معًا. العميل يُعرف من المعاملة؛ والسطر الأصفر يحتاج أن يختار الموظف معاملته.',
      // tiles (a click narrows the list; again = undo)
      tile_count: 'كل المواعيد', tile_ok: 'مطابقة', tile_review: 'تحتاج مراجعة', tile_picked: 'اختارها الموظف', tile_archive: 'من الأرشيف',
      tile_hint: 'اضغط لعرض هذه المواعيد فقط، واضغط مرة أخرى للإلغاء.',
      // period chips + range + search + the other filters
      period_aria: 'الفترة', period_today: 'اليوم', period_week: 'الأسبوع', period_month: 'الشهر', period_all: 'الكل',
      f_from: 'من تاريخ', f_to: 'إلى تاريخ', f_branch: 'الفرع', f_sort: 'الترتيب', sort_desc: 'الأحدث أولًا', sort_asc: 'الأقدم أولًا',
      f_cancelled: 'إظهار المواعيد الملغاة',
      search: 'بحث في الكشف', search_ph: 'الشاحنة أو السائق أو الجوال أو البيان أو الحاوية أو البوليصة أو العميل',
      search_short: 'اكتب حرفين على الأقل للبحث.',
      // the date range the server actually used (under the chips)
      range_between: 'المواعيد من {f} إلى {t}', range_from: 'المواعيد من {f}', range_to: 'المواعيد حتى {t}', range_all: 'كل التواريخ',
      range_day: '{g} ({h} هـ)',
      // the banner in «التقارير» > «المواعيد والنقل»
      mv_banner: 'لعرض النقل بالأعمدة البسيطة (التاريخ، الشاحنة، السائق، الجوال، البيان، الحاوية، البوليصة، الميناء، العميل) افتح «كشف حركة النقل».',
      mv_open: 'افتح كشف حركة النقل',
      clear: 'مسح الفلاتر', refresh: 'تحديث', results_n: '{n} موعد', cf_shown: 'المعروض {n} من {m} (فلاتر الأعمدة)', cf_clear_all: 'مسح فلاتر الأعمدة',
      cf_page_only: 'الفلتر على {n} سطر محمّل فقط من أصل {m}؛ ضيّق الفترة أو البحث ليشمل الكل',
      page_note: 'فلاتر الأعمدة تعمل على أول {n} سطر المحمّلة في هذه الصفحة.',
      empty_title: 'لا توجد مواعيد نقل في هذه الفترة', empty_text: 'غيّر الفترة أو امسح البحث.',
      export_title: 'تصدير الكشف',
      // columns (screen + file)
      c_date: 'تاريخ الموعد', c_hijri: 'التاريخ الهجري', c_truck: 'رقم الشاحنة', c_driver: 'السائق', c_phone: 'جوال السائق',
      c_declaration: 'رقم البيان', c_container: 'رقم الحاوية', c_bl: 'رقم البوليصة', c_port: 'الميناء', c_party: 'العميل والمعاملة',
      c_client: 'العميل', c_tx: 'رقم المعاملة', c_state: 'حالة المطابقة',
      hijri_suffix: 'هـ', cancelled: 'ملغى', archive: 'أرشيف', no_tx: 'لا توجد معاملة', tx_hidden: 'معاملة في فرع لا تراه',
      port_from_tx: 'الميناء من المعاملة؛ البطاقة لم تذكره.',
      diff_title: 'في المعاملة: {v}', diff_none: 'المعاملة ليس فيها هذا الرقم.',
      // the state words (colour never alone)
      match_ok: 'مطابقة', match_review: 'تحتاج مراجعة', match_picked: 'اختارها الموظف', picked_by: 'اختارها {name}',
      reason_no_match: 'لا توجد معاملة بهذه الأرقام', reason_no_numbers: 'البطاقة بلا أرقام للبحث',
      reason_conflict: 'الأرقام تشير إلى أكثر من معاملة', reason_linked_differs: 'الأرقام تشير إلى معاملة غير التي حُفظت فيها البطاقة',
      reason_declaration: 'رقم البيان يختلف عن المعاملة', reason_bl: 'رقم البوليصة يختلف عن المعاملة', reason_container: 'رقم الحاوية يختلف عن المعاملة',
      // the staff choose the transaction
      pick: 'اختر المعاملة', pick_change: 'تغيير', pick_aria: 'اختر معاملة الموعد {truck}',
      pick_title: 'اختر معاملة هذا الموعد', pick_card: 'أرقام البطاقة', pick_k_declaration: 'البيان', pick_k_bl: 'البوليصة', pick_k_container: 'الحاوية',
      pick_why: 'سبب المراجعة: {r}', pick_tx: 'المعاملة', pick_choose: 'اختر…', pick_none: 'بلا اختيار — ارجع إلى المطابقة الآلية',
      pick_by_declaration: 'بالبيان', pick_by_bl: 'بالبوليصة', pick_by_container: 'بالحاوية', pick_linked: 'المحفوظة فيها البطاقة', pick_current: 'المختارة الآن',
      pick_reason: 'سبب الاختيار (اختياري)', pick_reason_hint: 'يُحفظ في سجل التعديلات مع اسمك والوقت.',
      pick_find: 'ابحث عن معاملة أخرى', pick_find_ph: 'رقم المعاملة أو البيان أو البوليصة أو الحاوية أو العميل', pick_find_go: 'ابحث',
      pick_found: 'أُضيفت {n} نتيجة إلى القائمة.', pick_found_none: 'لا توجد معاملة بهذا البحث.', pick_find_short: 'اكتب حرفين على الأقل.',
      pick_save: 'احفظ الاختيار', pick_saved: 'حُفظت المعاملة لهذا الموعد.', pick_cleared: 'أُلغي الاختيار وعاد السطر إلى المطابقة الآلية.',
      // the file: totals row + the criteria sheet
      tot_line: '{n} موعد — {r} تحتاج مراجعة — {p} اختارها الموظف',
      crit_period: 'الفترة', crit_from: 'من تاريخ', crit_to: 'إلى تاريخ', crit_q: 'البحث', crit_match: 'المطابقة', crit_archive: 'الأرشيف',
      crit_branch: 'الفرع', crit_cancelled: 'المواعيد الملغاة', crit_sort: 'الترتيب', crit_cf: 'فلتر العمود: {c}',
      archive_only: 'الأرشيف فقط', archive_exclude: 'بدون الأرشيف', yes: 'نعم', no: 'لا'
    },
    en: {
      nav_title: 'Transport statement',
      sub: 'Transport appointments from the approved appointment cards, new and archive together. The client comes from the transaction; a yellow row needs a staff member to choose its transaction.',
      tile_count: 'All appointments', tile_ok: 'Matching', tile_review: 'Needs review', tile_picked: 'Chosen by staff', tile_archive: 'From the archive',
      tile_hint: 'Click to show only these appointments; click again to undo.',
      period_aria: 'Period', period_today: 'Today', period_week: 'This week', period_month: 'This month', period_all: 'All',
      f_from: 'From', f_to: 'To', f_branch: 'Branch', f_sort: 'Order', sort_desc: 'Newest first', sort_asc: 'Oldest first',
      f_cancelled: 'Show cancelled appointments',
      search: 'Search the statement', search_ph: 'Truck, driver, phone, declaration, container, B/L or client',
      search_short: 'Type at least two characters to search.',
      range_between: 'Appointments from {f} to {t}', range_from: 'Appointments from {f}', range_to: 'Appointments up to {t}', range_all: 'All dates',
      range_day: '{g} ({h} AH)',
      mv_banner: 'For transport in the simple columns (date, truck, driver, phone, declaration, container, B/L, port, client), open the transport movement statement.',
      mv_open: 'Open the transport statement',
      clear: 'Clear filters', refresh: 'Refresh', results_n: '{n} appointments', cf_shown: 'Showing {n} of {m} (column filters)', cf_clear_all: 'Clear column filters',
      cf_page_only: 'The filter covers only the {n} loaded rows of {m}; narrow the period or the search to cover all',
      page_note: 'The column filters work on the first {n} rows loaded on this page.',
      empty_title: 'No transport appointments in this period', empty_text: 'Change the period or clear the search.',
      export_title: 'Export the statement',
      c_date: 'Appointment date', c_hijri: 'Hijri date', c_truck: 'Truck no.', c_driver: 'Driver', c_phone: 'Driver phone',
      c_declaration: 'Declaration no.', c_container: 'Container no.', c_bl: 'B/L no.', c_port: 'Port', c_party: 'Client and transaction',
      c_client: 'Client', c_tx: 'Transaction no.', c_state: 'Match state',
      hijri_suffix: 'AH', cancelled: 'Cancelled', archive: 'Archive', no_tx: 'No transaction', tx_hidden: 'A transaction in a branch you do not see',
      port_from_tx: 'Port taken from the transaction; the card did not name it.',
      diff_title: 'In the transaction: {v}', diff_none: 'The transaction does not have this number.',
      match_ok: 'Matching', match_review: 'Needs review', match_picked: 'Chosen by staff', picked_by: 'Chosen by {name}',
      reason_no_match: 'No transaction has these numbers', reason_no_numbers: 'The card has no numbers to search by',
      reason_conflict: 'The numbers point to more than one transaction', reason_linked_differs: 'The numbers point to another transaction than the one the card is saved on',
      reason_declaration: 'The declaration number differs from the transaction', reason_bl: 'The B/L number differs from the transaction', reason_container: 'The container number differs from the transaction',
      pick: 'Choose the transaction', pick_change: 'Change', pick_aria: 'Choose the transaction of appointment {truck}',
      pick_title: 'Choose the transaction of this appointment', pick_card: 'Card numbers', pick_k_declaration: 'Declaration', pick_k_bl: 'B/L', pick_k_container: 'Container',
      pick_why: 'Why it needs review: {r}', pick_tx: 'Transaction', pick_choose: 'Choose…', pick_none: 'No choice — back to the automatic match',
      pick_by_declaration: 'by declaration', pick_by_bl: 'by B/L', pick_by_container: 'by container', pick_linked: 'the card is saved on it', pick_current: 'chosen now',
      pick_reason: 'Why this transaction (optional)', pick_reason_hint: 'Kept in the change log with your name and the time.',
      pick_find: 'Search for another transaction', pick_find_ph: 'Transaction, declaration, B/L, container or client', pick_find_go: 'Search',
      pick_found: '{n} results were added to the list.', pick_found_none: 'No transaction matches this search.', pick_find_short: 'Type at least two characters.',
      pick_save: 'Save the choice', pick_saved: 'The transaction of this appointment was saved.', pick_cleared: 'The choice was removed; the row is back to the automatic match.',
      tot_line: '{n} appointments — {r} need review — {p} chosen by staff',
      crit_period: 'Period', crit_from: 'From', crit_to: 'To', crit_q: 'Search', crit_match: 'Match', crit_archive: 'Archive',
      crit_branch: 'Branch', crit_cancelled: 'Cancelled appointments', crit_sort: 'Order', crit_cf: 'Column filter: {c}',
      archive_only: 'Archive only', archive_exclude: 'Without the archive', yes: 'Yes', no: 'No'
    }
  });
})();
