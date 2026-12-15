/* ==========================================================================
   مرسى | MARSA — admin.html staff console (STAGING)
   --------------------------------------------------------------------------
   Load order: config.js → i18n.js → assets/i18n/admin.js → assets/i18n/app.js
   → main.js → supa.js → app-shell.js → pwa.js → admin.js (all defer).
   * Classic layout (as in efa96c9): site header + page hero + .adm-topbar
     card (me, org switch, search, refresh, sign out) + the in-page section
     nav #adm-nav + #adm-view. window.MarsaShell (classic helper, optional)
     supplies MarsaShell.ready (my_context or null), the breadcrumb/title,
     the active nav item, the open-alerts count badge, the Ctrl/⌘K search
     palette and toast / confirm. Without it the page keeps its own session
     check, nav and document title.
   * Online only. In demo mode (empty config) the page shows a notice and
     never touches localStorage data.
   * Role guard: any active staff membership in the active org (the shell's
     org switcher picks it when the user is staff in more than one org;
     default MARSA_CONFIG.orgSlug). The UI only hides what a role cannot do;
     the database (RLS + guarded RPCs) is the real gate, and every error
     from it is shown as returned.
   * List views load a window of up to WINDOW rows with the server filters
     (status / branch / search), then quick-filter, sort and paginate
     (PAGE rows) on the client; newer / next-window buttons re-query with
     S.filters[key].offset ± WINDOW. Rows open their detail view.
   * All user-supplied values are HTML-escaped before rendering (esc()).
     The G2 console views (org, branches, members & invitations, audit,
     client errors) build DOM nodes and set data with textContent only.
   * G3 (docs/online/G3_SPEC.md): assets/js/ops/*.js register MarsaOps.views
     (merged into the routing with the R role sets) and MarsaOps.txSections
     (rendered inside #tx/<id> after the cards below); see "G3 module hook".
     admin.js itself adds the dashboard alert / appointment KPIs, client
     aliases, matchClient candidates in request conversion and the new
     transaction dialog (from a B/L or partial data).
   * Local helpers that MarsaApi does not provide yet (see "LOCAL API GAPS")
     use MarsaApi.client after MarsaApi.ready() and the same {data,error} shape.
   ========================================================================== */
(function () {
  'use strict';

  var api = window.MarsaApi;
  var M = window.Marsa || {};
  var SH = window.MarsaShell || null;
  var gateBody = document.getElementById('adm-gate-body');
  var gate = document.getElementById('adm-gate');
  var app = document.getElementById('adm-app');
  var view = document.getElementById('adm-view');
  var nav = document.getElementById('adm-nav');   // in-page section nav (ul.adm-nav-list)
  if (!gate || !app || !view) return;

  /* ------------------------------------------------------------------
     Strings (Arabic MSA) — kept together for later EN extraction
     ------------------------------------------------------------------ */
  var T = {
    views: {
      dashboard: 'مهامي اليوم', requests: 'الطلبات الواردة', transactions: 'المعاملات', clients: 'العملاء',
      messages: 'رسائل التواصل', imports: 'سجل رفع الملفات', members: 'الأعضاء والدعوات', team: 'الفريق',
      org: 'المؤسسة', branches: 'الفروع', audit: 'سجل التدقيق', errors: 'أخطاء الواجهة'
    },
    gate: {
      demoTitle: 'لوحة الموظفين تعمل في النسخة المتصلة فقط',
      demo: 'الموقع الآن في وضع نسخة العرض التجريبية (بيانات محلية على جهازك)، ولا توجد قاعدة بيانات متصلة. لتجربة اللوحة يلزم ربط بيئة الاختبار في ملف assets/js/config.js.',
      misconfigured: 'إعدادات الاتصال غير صحيحة. راجع ملف assets/js/config.js.',
      signInTitle: 'يلزم تسجيل الدخول',
      signIn: 'سجّل الدخول بحساب موظف للوصول إلى لوحة الموظفين.',
      signInBtn: 'دخول الموظفين',
      forbiddenTitle: 'لا تملك صلاحية موظف',
      forbidden: 'حسابك مسجّل، لكن لا توجد له صلاحية موظف نشطة في هذه المؤسسة. تواصل مع مدير النظام لإضافتك.',
      errorTitle: 'تعذّر تحميل اللوحة',
      mfaTitle: 'التحقق بخطوتين مطلوب',
      mfa: 'لوحة الإدارة تتطلب التحقق بخطوتين لحسابات المديرين. أكمل التحقق للمتابعة.',
      mfaBtn: 'إكمال التحقق',
      retry: 'إعادة المحاولة',
      home: 'العودة للرئيسية'
    },
    common: {
      loading: 'جارٍ التحميل…', empty: 'لا توجد بيانات مطابقة.', view: 'عرض', edit: 'تعديل', save: 'حفظ',
      back: 'رجوع', all: 'الكل', search: 'بحث', prev: 'السابق', next: 'التالي', yes: 'نعم', none: '—',
      saved: 'تم الحفظ.', confirm: 'تأكيد', open: 'فتح', notAllowed: 'لا تملك صلاحية هذا الإجراء.',
      required: 'هذا الحقل مطلوب.', ofTotal: 'من', results: 'نتيجة'
    }
  };

  // fallback labels (DB status_labels override these when loaded)
  var FALLBACK = {
    operational_status: { new: 'جديدة', in_progress: 'قيد العمل', customs_declaration: 'البيان الجمركي', appointment: 'الموعد', transport: 'النقل', empty_return: 'إعادة الحاوية الفارغة', operationally_complete: 'منتهية تشغيليًا', under_billing: 'تحت الفوترة', billed: 'تمت الفوترة', collection: 'متابعة التحصيل', closed: 'مغلقة' },
    financial_status: { not_started: 'لم تبدأ', estimate_only: 'تقدير غير ضريبي فقط', draft_pending: 'مسودة قيد الإعداد', invoiced: 'صدرت الفاتورة (خارج النظام)', settled: 'مسددة' },
    request_status: { new: 'جديد', under_review: 'قيد المراجعة', converted: 'تحوّل إلى معاملة', rejected: 'مرفوض' },
    container_return_status: { pending: 'بانتظار الإرجاع', evidence_submitted: 'دليل مرفوع بانتظار التحقق', returned_verified: 'أُرجعت (دليل استلام موثّق)', disputed: 'دليل غامض — مراجعة بشرية', waived: 'لا يلزم إرجاع (استثناء موثّق)' },
    document_kind: { bill_of_lading: 'بوليصة الشحن', commercial_invoice: 'الفاتورة التجارية', packing_list: 'قائمة التعبئة', certificate_of_origin: 'شهادة المنشأ', saber_certificate: 'شهادة سابر', customs_declaration: 'البيان الجمركي', delivery_order: 'إذن التسليم', appointment: 'مستند موعد', container_delivery_eir: 'EIR الخروج من الميناء (تسليم الممتلئ)', empty_return_note: 'تعليمات إرجاع الفارغ (ليست إثباتًا)', empty_return_receipt: 'إيصال استلام الحاوية الفارغة في الساحة (EIR الإرجاع)', fee_invoice: 'فاتورة سداد', operator_invoice: 'فاتورة مشغل/مورد', government_doc: 'مستند حكومي', import_file: 'ملف رفع جماعي', other: 'مستند آخر' },
    classification_status: { unreviewed: 'لم يُراجع', confirmed: 'تصنيف مؤكد', reclassified: 'أعيد تصنيفه', ambiguous: 'غامض — يحتاج مراجعة' },
    contact_status: { new: 'جديدة', in_progress: 'قيد المعالجة', closed: 'مغلقة' },
    import_row_status: { pending: 'بانتظار التحقق', valid: 'صالح', error: 'به أخطاء', duplicate: 'مكرر محتمل — قرار بشري', committed: 'تحوّل إلى طلب', skipped: 'تم تجاهله' },
    role: { client: 'عميل', clearance_staff: 'موظف تخليص', transport_staff: 'موظف نقل', accountant: 'محاسب', accounts_manager: 'مدير حسابات', operations_manager: 'مدير عمليات', branch_manager: 'مدير فرع', supervisor: 'مشرف', admin: 'مدير نظام' },
    // local-only dictionaries (not in status_labels yet)
    direction: { import: 'استيراد', export: 'تصدير' },
    mode: { sea: 'بحري', air: 'جوي', land: 'بري' },
    client_type: { individual: 'فرد', business: 'منشأة' },
    // 20261117000100 status_labels domain client_port_category (loaded by loadLabels when present)
    client_port_category: { airport: 'مطار', port: 'ميناء', shared: 'مشترك' },
    contact_pref: { phone: 'اتصال هاتفي', whatsapp: 'واتساب', email: 'بريد إلكتروني' },
    source: { web: 'الموقع', portal: 'بوابة العميل', bulk: 'رفع جماعي', staff: 'موظف' },
    doc_source: { upload: 'رفع', staff_scan: 'مسح ضوئي من الموظف', email: 'بريد إلكتروني', whatsapp: 'واتساب', import: 'رفع جماعي', system: 'النظام' },
    visibility: { internal: 'داخلي', client: 'ظاهر للعميل' },
    batch_status: { draft: 'مسودة', committed: 'معتمدة', cancelled: 'ملغاة' },
    service: { clearance: 'تخليص جمركي متكامل', aci: 'البيان المسبق ومنصة فسح', hs: 'تصنيف HS Code', inspection: 'متابعة المعاينة والإفراج', door: 'تخليص وتوصيل', freight: 'شحن دولي مع التخليص', export: 'تخليص صادرات', consult: 'استشارة جمركية' },
    subject: { quote: 'طلب عرض سعر', aci: 'البيان المسبق ومنصة فسح', saber: 'شهادة سابر', hs: 'تصنيف HS Code', duties: 'الرسوم والضريبة', tracking: 'متابعة شحنة', export: 'التصدير والشحن', partnership: 'شراكات', complaint: 'شكوى أو اقتراح', other: 'موضوع آخر' },
    container_type: { '20ft': '20 قدم', '40ft': '40 قدم', '40hc': '40 قدم عالية', '45ft': '45 قدم', '20rf': '20 قدم مبردة', '40rf': '40 قدم مبردة', LCL: 'شحنة جزئية LCL', other: 'أخرى' },
    event_type: { tx_approval: 'اعتماد المعاملة', created: 'إنشاء المعاملة', request_converted: 'تحويل من طلب خدمة', operational_status: 'تغيير الحالة التشغيلية', financial_status: 'تغيير الحالة المالية', container_return: 'حالة إرجاع حاوية', document: 'مستند', note: 'ملاحظة', tracking_token: 'إصدار رمز تتبع',
      // G3 (transaction children)
      declaration: 'البيان الجمركي', bill_of_lading: 'بوليصة الشحن', bl: 'بوليصة الشحن', container: 'حاوية', container_state: 'الحالة التشغيلية للحاوية', appointment: 'موعد الميناء', trip: 'رحلة نقل', exception: 'استثناء تشغيلي', override: 'تجاوز قاعدة المستندات', docs_override: 'تجاوز قاعدة المستندات',
      // G4 (finance events never carry amounts: payload {op, entity, id, …ids})
      finance: 'المالية التشغيلية',
      // G5 (billing events never carry amounts, Daftra totals or request / response bodies)
      billing: 'الفوترة',
      // G6b (message events never carry a body, subject, address, file name or extracted value: payload {op, entity, id, thread_id, …})
      message: 'المراسلات' },
    // G4 finance event payload.op
    fin_event_op: {
      allocation_proposed: 'اقتراح توزيع تكلفة', allocation_approved: 'اعتماد توزيع تكلفة', late_cost: 'تكلفة متأخرة بعد الفوترة',
      allocation_rejected: 'رفض توزيع تكلفة', allocation_reversed: 'عكس توزيع تكلفة',
      accrual_created: 'تسجيل تكلفة متوقعة', accrual_reviewed: 'مراجعة فرق تكلفة متوقعة', accrual_voided: 'إلغاء تكلفة متوقعة',
      charge_created: 'إضافة مبلغ على العميل', charge_status: 'تغيير حالة مبلغ على العميل',
      collection_recorded: 'تسجيل تحصيل من العميل', collection_voided: 'إلغاء تحصيل من العميل',
      demurrage_created: 'فتح ملف أرضيات / غرامات', demurrage_updated: 'تحديث ملف أرضيات / غرامات', demurrage_status: 'تغيير حالة ملف أرضيات / غرامات',
      adjustment_created: 'تسجيل رسوم / تسوية استثنائية', adjustment_reviewed: 'مراجعة رسوم / تسوية استثنائية'
    },
    // G5 billing event payload.op (docs/online/G5_SPEC.md: staff RPC events + worker completion events)
    bill_event_op: {
      intent_created: 'إنشاء غرض فوترة', lines_added: 'إضافة بنود إلى الفاتورة', line_removed: 'حذف بند من الفاتورة',
      push_requested: 'طلب إرسال إلى دفترة', conflict_resolved: 'معالجة تعارض مع دفترة', intent_cancelled: 'إلغاء غرض فوترة',
      review_resolved: 'معالجة بند مراجعة فوترة', draft_synced: 'مزامنة المسودة مع دفترة', conflict: 'تعارض مع دفترة',
      issued: 'صدرت الفاتورة في دفترة', paid: 'تحديث السداد من دفترة', sync_failed: 'تعذّرت المزامنة مع دفترة',
      late_write: 'كتابة متأخرة إلى دفترة بعد انتهاء المهلة (تُطابق بالمرجع)'
    },
    // G6b message event payload.op (docs/online/G6B_SPEC.md "Events")
    msg_event_op: {
      thread_linked: 'ربط محادثة بالمعاملة', thread_unlinked: 'فك ربط محادثة عن المعاملة',
      reply_approved: 'اعتماد رد', reply_rejected: 'رفض رد', reply_send_requested: 'طلب إرسال رد معتمد',
      reply_sent: 'قبِل مزود الخدمة الرد (لم يثبت الاستلام)', reply_failed: 'فشل إرسال رد', reply_delivered: 'تم تسليم الرد',
      send_resolved: 'حسم نتيجة إرسال غير معروفة', late_write: 'تحديث متأخر من خدمة الإرسال بعد انتهاء المهلة (نتيجة الإرسال غير معروفة)'
    }
  };
  // English for the G4 labels above (admin namespace, read by lbl() as 'lbl_<domain>_<code>')
  (function () {
    var I = window.MarsaI18n;
    if (!I || typeof I.register !== 'function') return;
    try {
      I.register('admin', { en: {
        lbl_event_type_finance: 'Operating finance',
        lbl_fin_event_op_allocation_proposed: 'Cost allocation proposed', lbl_fin_event_op_allocation_approved: 'Cost allocation approved',
        lbl_fin_event_op_late_cost: 'Late cost (after billing)', lbl_fin_event_op_allocation_rejected: 'Cost allocation rejected',
        lbl_fin_event_op_allocation_reversed: 'Cost allocation reversed', lbl_fin_event_op_accrual_created: 'Expected cost recorded',
        lbl_fin_event_op_accrual_reviewed: 'Expected-cost variance reviewed', lbl_fin_event_op_accrual_voided: 'Expected cost voided',
        lbl_fin_event_op_charge_created: 'Client charge added', lbl_fin_event_op_charge_status: 'Client charge status changed',
        lbl_fin_event_op_collection_recorded: 'Client collection recorded', lbl_fin_event_op_collection_voided: 'Client collection voided',
        lbl_fin_event_op_demurrage_created: 'Storage / demurrage case opened', lbl_fin_event_op_demurrage_updated: 'Storage / demurrage case updated',
        lbl_fin_event_op_demurrage_status: 'Storage / demurrage case status', lbl_fin_event_op_adjustment_created: 'Exceptional fee / adjustment recorded',
        lbl_fin_event_op_adjustment_reviewed: 'Exceptional fee / adjustment reviewed',
        // G5
        lbl_event_type_billing: 'Billing',
        lbl_bill_event_op_intent_created: 'Billing intent created', lbl_bill_event_op_lines_added: 'Lines added to the invoice',
        lbl_bill_event_op_line_removed: 'Line removed from the invoice', lbl_bill_event_op_push_requested: 'Push to Daftra requested',
        lbl_bill_event_op_conflict_resolved: 'Daftra conflict resolved', lbl_bill_event_op_intent_cancelled: 'Billing intent cancelled',
        lbl_bill_event_op_review_resolved: 'Billing review item resolved', lbl_bill_event_op_draft_synced: 'Draft synced with Daftra',
        lbl_bill_event_op_conflict: 'Conflict with Daftra', lbl_bill_event_op_issued: 'Invoice issued in Daftra',
        lbl_bill_event_op_paid: 'Payment updated from Daftra', lbl_bill_event_op_sync_failed: 'Daftra sync failed',
        lbl_bill_event_op_late_write: 'Late write to Daftra after a lost lease (reconciled by reference)',
        // G6b
        lbl_event_type_message: 'Messaging',
        lbl_msg_event_op_thread_linked: 'Conversation linked to the transaction', lbl_msg_event_op_thread_unlinked: 'Conversation unlinked from the transaction',
        lbl_msg_event_op_reply_approved: 'Reply approved', lbl_msg_event_op_reply_rejected: 'Reply rejected',
        lbl_msg_event_op_reply_send_requested: 'Send of an approved reply requested',
        lbl_msg_event_op_reply_sent: 'Reply accepted by the provider (delivery not proven)', lbl_msg_event_op_reply_failed: 'Reply send failed',
        lbl_msg_event_op_reply_delivered: 'Reply delivered', lbl_msg_event_op_send_resolved: 'Unknown send result settled',
        lbl_msg_event_op_late_write: 'Late write by the messaging worker after a lost lease (send result unknown)',
        // G6b-1 cross-link from the G2 contact-form inbox
        messages_inbox_note: 'Website contact-form messages are listed here. E-mail and WhatsApp conversations are in the unified inbox.',
        messages_inbox_link: 'Unified inbox'
      } });
    } catch (e) { /* Arabic labels stay */ }
  })();
  var LABELS = JSON.parse(JSON.stringify(FALLBACK));
  var LABELS_EN = {};   // status_labels.label_en per domain (filled by loadLabels)
  var ORDER = {
    operational_status: ['new', 'in_progress', 'customs_declaration', 'appointment', 'transport', 'empty_return', 'operationally_complete', 'under_billing', 'billed', 'collection', 'closed']
  };

  /* ------------------------------------------------------------------
     Role model (mirrors app.*_roles() and set_transaction_status; UI only)
     ------------------------------------------------------------------ */
  // G2: branch_manager is allowed wherever operations_manager is (limited to its
  // branch server-side by has_branch_role).
  var R = {
    staff: ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    opsWriter: ['clearance_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    transportWriter: ['clearance_staff', 'transport_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    finance: ['accountant', 'accounts_manager', 'admin'],
    contact: ['clearance_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    clientLink: ['operations_manager', 'branch_manager', 'supervisor', 'admin'],
    membersRead: ['admin', 'branch_manager', 'supervisor'],
    membersWrite: ['admin', 'branch_manager'],
    orgAdmin: ['admin'],
    auditRead: ['admin', 'supervisor'],
    // G4 (docs/online/G4_SPEC.md §Roles) — mirrors app.fin_read_roles / fin_write_roles / fin_approve_roles
    finRead: ['accountant', 'accounts_manager', 'branch_manager', 'supervisor', 'admin'],
    finWrite: ['accountant', 'accounts_manager', 'branch_manager', 'admin'],
    finApprove: ['accounts_manager', 'branch_manager', 'admin'],
    // G5 (docs/online/G5_SPEC.md §Roles) — mirrors app.bill_admin_roles (Daftra connection / catalog / tax settings, org-level)
    billAdmin: ['accounts_manager', 'admin'],
    // G6a (docs/online/G6A_SPEC.md §Roles) — mirrors app.mgmt_roles / app.trip_finance_roles
    mgmt: ['admin', 'supervisor', 'branch_manager'],
    tripFin: ['accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    // G6b (docs/online/G6B_SPEC.md §Roles) — mirrors app.msg_read_roles / msg_triage / msg_approve / msg_send / msg_lib / msg_admin
    msgRead: ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'supervisor', 'admin'],
    msgTriage: ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'admin'],
    msgApprove: ['operations_manager', 'branch_manager', 'supervisor', 'admin'],
    msgSend: ['clearance_staff', 'operations_manager', 'branch_manager', 'admin'],
    msgLib: ['admin', 'operations_manager'],
    msgAdmin: ['admin'],
    backward: ['operations_manager', 'branch_manager', 'supervisor', 'admin']
  };
  var STATUS_ROLES = {
    new: R.opsWriter, in_progress: R.opsWriter, customs_declaration: R.opsWriter,
    appointment: R.transportWriter, transport: R.transportWriter, empty_return: R.transportWriter,
    operationally_complete: R.opsWriter, under_billing: R.finance, billed: R.finance, collection: R.finance,
    closed: ['accounts_manager', 'supervisor', 'admin']
  };
  var ROLE_RANK = ['client', 'clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];

  var S = {
    ctx: null, orgId: null, orgs: [], memberships: [], roles: [], branches: [], profiles: {},
    // server-side filters of the list views (re-query); offset = first row of the fetched window
    filters: {
      requests: { status: 'new', search: '', offset: 0 },
      transactions: { status: '', branchId: '', search: '', cancelled: '', draft: '', ttype: '', unit: '', offset: 0 },
      clients: { search: '', inactive: false, offset: 0 },
      messages: { status: 'new', offset: 0 },
      imports: { status: '', search: '', offset: 0 }
    },
    // client-side table state per list view: quick filter, sort column/direction, page
    list: {},
    showVoided: false,
    g2: { audit: { table: '', actor: '', from: '', to: '', rowId: '' }, allInvites: false },
    renderSeq: 0
  };
  var PAGE = 25;      // rows per client-side page
  var WINDOW = 200;   // rows fetched per list view (server filters narrow it further)
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function rolesAt(branchId) {
    return S.memberships.filter(function (m) { return !m.branch_id || m.branch_id === branchId; }).map(function (m) { return m.role; });
  }
  function canAny(set) { return S.roles.some(function (r) { return set.indexOf(r) !== -1; }); }
  function canAt(branchId, set) { return rolesAt(branchId).some(function (r) { return set.indexOf(r) !== -1; }); }
  function branchesFor(set) {
    return S.branches.filter(function (b) { return b.is_active && canAt(b.id, set); });
  }

  /* ------------------------------------------------------------------
     Small utilities
     ------------------------------------------------------------------ */
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function lbl(domain, code) {
    if (code == null || code === '') return T.common.none;
    if (isEn()) {
      // English: status_labels.label_en, else the page dictionary, else the Arabic label
      var en = (LABELS_EN[domain] || {})[code];
      if (en) return en;
      var k = 'lbl_' + domain + '_' + code, s = t(k);
      if (s !== k) return s;
    }
    var d = LABELS[domain] || {};
    return d[code] || String(code);
  }
  function opts(domain, selected, withBlank, only) {
    var d = LABELS[domain] || {};
    var keys = only || (ORDER[domain] || Object.keys(d));
    var h = withBlank ? '<option value="">' + esc(withBlank === true ? T.common.all : withBlank) + '</option>' : '';
    keys.forEach(function (k) {
      h += '<option value="' + esc(k) + '"' + (k === selected ? ' selected' : '') + '>' + esc(d[k] || k) + '</option>';
    });
    return h;
  }
  var DATE_LOCALE = 'ar-SA-u-ca-gregory-nu-latn';
  function fmtDate(v) {
    if (!v) return T.common.none;
    var d = new Date(v); if (isNaN(d)) return esc(v);
    try { return d.toLocaleDateString(isEn() ? 'en-GB' : DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return d.toISOString().slice(0, 10); }
  }
  function fmtDateTime(v) {
    if (!v) return T.common.none;
    var d = new Date(v); if (isNaN(d)) return esc(v);
    try { return d.toLocaleString(isEn() ? 'en-GB' : DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return d.toISOString().replace('T', ' ').slice(0, 16); }
  }
  function todayISO(offsetDays) {
    var d = new Date(); d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function toLocalInput(v) {   // ISO → value for <input type=datetime-local>
    if (!v) return '';
    var d = new Date(v); if (isNaN(d)) return '';
    var p = function (n) { return ('0' + n).slice(-2); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fromLocalInput(v) { if (!v) return null; var d = new Date(v); return isNaN(d) ? null : d.toISOString(); }
  function num(v) { return '<span class="num">' + esc(v == null ? T.common.none : v) + '</span>'; }
  function ltr(v) { return v ? '<bdi dir="ltr" class="num">' + esc(v) + '</bdi>' : T.common.none; }
  function fmtSize(b) {
    if (!b && b !== 0) return T.common.none;
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }
  // feedback goes through the app shell when present (tones: info | success | warning | error)
  function toast(msg, type) {
    if (SH && typeof SH.toast === 'function') { try { SH.toast(msg, type || 'info'); return; } catch (e) { /* fall back */ } }
    if (M.toast) M.toast(msg, type || 'info');
  }
  // askConfirm({title, text, okText, danger}) → Promise<boolean>.
  // While the native <dialog> is open (top layer, page inert) the question is asked
  // inside it; otherwise MarsaShell.confirm, else window.confirm.
  function askConfirm(o) {
    if (dlg && dlg.open) return dialogConfirm(o);
    if (SH && typeof SH.confirm === 'function') {
      return Promise.resolve().then(function () { return SH.confirm(o); }).then(function (v) { return !!v; }, function () { return false; });
    }
    return Promise.resolve(window.confirm(o.text || o.title || ''));
  }
  function errText(e) { return (e && e.message) || (api && api.errorMessage ? api.errorMessage(e) : T.common.none); }
  function nn(v) { v = v == null ? '' : String(v).trim(); return v === '' ? null : v; }
  function icon(name) {
    var p = {
      back: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
      lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
      info: '<path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/><path d="M12 16v-4M12 8h.01"/>',
      box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
      inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.1z"/>',
      layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      check: '<path d="M5 12l4 4 10-10"/>',   // «مهامي اليوم» (owner 2026-11-23)
      calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
      alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
      chevron: '<path d="m9 18 6-6-6-6"/>',   // points back in RTL; flipped for LTR in CSS
      'chevron-down': '<path d="m6 9 6 6 6-6"/>',   // nav group fold (same in RTL and LTR)
      activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
      arrow: '<path d="M7 17 17 7M7 7h10v10"/>',
      x: '<path d="M6 6l12 12M18 6 6 18"/>'
    }[name] || '';
    return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }

  var BADGE = {
    request_status: { new: 'blue', under_review: 'warning', converted: 'success', rejected: 'danger' },
    operational_status: { new: 'blue', in_progress: 'teal', customs_declaration: 'teal', appointment: 'teal', transport: 'teal', empty_return: 'warning', operationally_complete: 'success', under_billing: 'navy', billed: 'navy', collection: 'navy', closed: 'success' },
    financial_status: { not_started: 'blue', estimate_only: 'blue', draft_pending: 'warning', invoiced: 'navy', settled: 'success' },
    container_return_status: { pending: 'warning', evidence_submitted: 'blue', returned_verified: 'success', disputed: 'danger', waived: 'navy' },
    classification_status: { unreviewed: 'warning', confirmed: 'success', reclassified: 'teal', ambiguous: 'danger' },
    contact_status: { new: 'blue', in_progress: 'warning', closed: 'success' },
    import_row_status: { pending: 'blue', valid: 'success', error: 'danger', duplicate: 'warning', committed: 'navy', skipped: 'blue' },
    batch_status: { draft: 'warning', committed: 'success', cancelled: 'danger' }
  };
  // colour names → tones (chart bars use [data-tone]); badges use the style.css .badge-<colour> classes
  var TONE = { blue: 'info', teal: 'brand', navy: 'neutral', warning: 'warning', danger: 'danger', success: 'success' };
  var BCOL = { info: 'blue', brand: 'teal', neutral: 'navy', muted: 'muted', success: 'success', warning: 'warning', danger: 'danger', blue: 'blue', teal: 'teal', navy: 'navy' };
  function toneOf(domain, code) { return TONE[(BADGE[domain] || {})[code] || 'blue'] || 'info'; }
  function badgeCls(tone) { return 'badge badge-' + (BCOL[tone] || 'blue'); }
  function pillHtml(tone, text) { return '<span class="' + badgeCls(tone) + '">' + esc(text) + '</span>'; }
  function badge(domain, code) { return pillHtml(toneOf(domain, code), lbl(domain, code)); }
  function pillNode(tone, text) { return el('span', { class: badgeCls(tone), text: text }); }
  function badgeNode(domain, code) { return pillNode(toneOf(domain, code), lbl(domain, code)); }
  function kv(rows) {
    return '<ul class="kv">' + rows.filter(Boolean).map(function (r) {
      return '<li><span class="k">' + esc(r[0]) + '</span><span class="v">' + (r[2] ? r[1] : esc(r[1] == null || r[1] === '' ? T.common.none : r[1])) + '</span></li>';
    }).join('') + '</ul>';
  }
  function alertBox(type, text, html) {
    return '<div class="alert alert-' + type + '" role="' + (type === 'danger' ? 'alert' : 'status') + '">' + icon('info') + '<div>' + (html ? text : esc(text)) + '</div></div>';
  }
  function emptyRow(cols, text) { return '<tr><td colspan="' + cols + '" class="adm-empty">' + esc(text || T.common.empty) + '</td></tr>'; }
  function loadingBox() { return '<div class="adm-loading" role="status"><span class="adm-spinner" aria-hidden="true"></span>' + esc(tx2('loading', T.common.loading)) + '</div>'; }
  // translated string with an Arabic fallback when the key is missing
  function tx2(k, fallback) { var s = t(k); return s === k ? fallback : s; }

  /* ------------------------------------------------------------------
     LOCAL API GAPS — queries MarsaApi does not expose (yet).
     Same contract: Promise<{data, error, count}>, never throws.
     ------------------------------------------------------------------ */
  function local(fn) {
    return api.ready().then(function (r) {
      if (r.error || !api.client) return { data: null, error: r.error || { message: T.gate.errorTitle } };
      var p;
      try { p = fn(api.client); } catch (e) { return { data: null, error: { message: errText(e) } }; }
      return Promise.resolve(p).then(function (res) {
        if (res && res.error) return { data: null, error: { code: res.error.code, message: api.errorMessage(res.error), raw: res.error }, count: res.count };
        return { data: res ? res.data : null, error: null, count: res ? res.count : undefined };
      }, function (e) { return { data: null, error: { message: api.errorMessage(e), raw: e } }; });
    });
  }
  // G2: scoped to the active org (RLS alone would mix every org the user belongs to)
  function inOrg(q) { return S.orgId ? q.eq('org_id', S.orgId) : q; }
  var L = {
    count: function (table, build) {
      return local(function (c) { var q = inOrg(c.from(table).select('id', { count: 'exact', head: true })); return build ? build(q) : q; })
        .then(function (r) { return r.error ? r : { data: r.count || 0, error: null }; });
    },
    // open containers with the nearest return deadlines (overdue first)
    containersNext: function (n) {
      return local(function (c) {
        return inOrg(c.from('containers').select('id,container_no,return_deadline,return_status,transaction_id,transactions(ref)'))
          .in('return_status', ['pending', 'evidence_submitted', 'disputed']).not('return_deadline', 'is', null)
          .order('return_deadline').limit(n || 6);
      });
    },
    // latest transaction events of the active org (dashboard "recent activity")
    recentEvents: function (n) {
      return local(function (c) {
        return inOrg(c.from('transaction_events').select('id,event_type,from_status,to_status,payload,actor,created_at,transaction_id,transactions(ref)'))
          .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(n || 8);
      });
    },
    listImportBatches: function (o) {
      return local(function (c) {
        var q = inOrg(c.from('import_batches').select('id,ref,client_id,file_name,file_size,sheet_names,status,total_rows,committed_rows,skipped_rows,created_by,created_at,committed_at,clients(name_ar)', { count: 'exact' }))
          .order('created_at', { ascending: false });
        if (o.status) q = q.eq('status', o.status);
        if (o.search) { var s = String(o.search).replace(/[%_,()\\]/g, ' ').trim().slice(0, 60); if (s) q = q.or('ref.ilike.%' + s + '%,file_name.ilike.%' + s + '%'); }
        var off = Math.max(o.offset || 0, 0);
        return q.range(off, off + WINDOW - 1);
      });
    },
    getImportBatch: function (id) {
      return local(function (c) { return c.from('import_batches').select('*,clients(name_ar)').eq('id', id).maybeSingle(); });
    },
    txForRequest: function (reqId) {
      return local(function (c) { return c.from('transactions').select('id,ref').eq('request_id', reqId).maybeSingle(); });
    },
    requestRef: function (reqId) {
      return local(function (c) { return c.from('service_requests').select('id,ref').eq('id', reqId).maybeSingle(); });
    },
    profiles: function (ids) {
      ids = ids.filter(function (id) { return id && UUID_RE.test(id) && !S.profiles[id]; });
      if (!ids.length) return Promise.resolve({ data: [], error: null });
      return local(function (c) { return c.from('profiles').select('id,full_name').in('id', ids.slice(0, 100)); })
        .then(function (r) { (r.data || []).forEach(function (p) { S.profiles[p.id] = p.full_name || ''; }); return r; });
    },
    // admin RPCs from supabase/migrations/20261031000650_admin_rpcs.sql
    // (admin_add_member is SQL-Editor only since G2; the UI invites instead.)
    adminListMembers: function (orgId) {
      if (typeof api.listMembers === 'function') return api.listMembers(orgId);   // G2 supa.js wrapper
      return local(function (c) { return c.rpc('admin_list_members', { p_org: orgId }); });
    },
    // «الفريق» read-only list (supervisor): the org's memberships with the owner flag (20261215000100), flattened
    // like admin_list_members rows; a database without the flag yet → MarsaApi.listMemberships (no is_owner)
    teamMemberships: function (orgId) {
      var flat = function (r) {
        if (r.error) return r;
        return { data: (r.data || []).map(function (m) {
          var p = m.profiles || {};
          var row = { id: m.id, user_id: m.user_id, full_name: p.full_name, phone: p.phone, role: m.role, branch_id: m.branch_id, is_active: m.is_active, created_at: m.created_at };
          if (typeof m.is_owner === 'boolean') row.is_owner = m.is_owner;
          return row;
        }), error: null };
      };
      return local(function (c) {
        return c.from('memberships').select('id,user_id,org_id,branch_id,role,is_active,is_owner,created_at,profiles(full_name,phone)').eq('org_id', orgId).order('created_at');
      }).then(function (r) {
        if (!r.error) return flat(r);
        return Promise.resolve(api.listMemberships(orgId)).then(flat);
      });
    },
    getOrgRow: function (orgId) {
      return local(function (c) {
        return c.from('organizations').select('id,slug,name_ar,name_en,ref_prefix,environment,public_intake_enabled,default_locale,settings,is_active')
          .eq('id', orgId).maybeSingle();
      });
    }
  };
  function who(id) {
    if (!id) return t('who_system');
    if (S.ctx && id === S.ctx.user_id) return t('you');
    var n = S.profiles[id];
    if (n) return n;
    return auditDebug() ? t('who_user', { id: String(id).slice(0, 8) }) : t('who_staff');   // an id only with ?debug=1
  }

  /* ------------------------------------------------------------------
     Dialog helper (native <dialog>)
     ------------------------------------------------------------------ */
  var dlg = document.getElementById('adm-dialog');
  var dlgForm = document.getElementById('adm-dialog-form');
  var dlgTitle = document.getElementById('adm-dialog-title');
  var dlgBody = document.getElementById('adm-dialog-body');
  var dlgErr = document.getElementById('adm-dialog-error');
  var dlgSubmit = document.getElementById('adm-dialog-submit');
  var dlgHandler = null, dlgBusy = false, dlgReturnFocus = null;

  function openDialog(o) {
    dropDialogConfirm(false);
    dlgTitle.textContent = o.title;
    dlgBody.innerHTML = o.body;
    dlgErr.hidden = true; dlgErr.textContent = '';
    dlgSubmit.textContent = o.submit || T.common.save;
    dlgSubmit.className = 'btn ' + (o.danger ? 'btn-danger adm-btn-danger' : 'btn-primary');
    dlgSubmit.hidden = !!o.noSubmit;
    dlgHandler = o.onSubmit || null;
    dlg.classList.toggle('adm-dialog-wide', !!o.wide);
    dlgReturnFocus = document.activeElement;
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
    if (o.onOpen) o.onOpen(dlgBody);
    var first = dlgBody.querySelector('input:not([type=hidden]):not([readonly]), select, textarea');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function closeDialog() {
    dropDialogConfirm(false);
    if (typeof dlg.close === 'function' && dlg.open) dlg.close(); else dlg.removeAttribute('open');
    dlgHandler = null; dlgBody.innerHTML = '';
    if (dlgReturnFocus && dlgReturnFocus.focus && document.contains(dlgReturnFocus)) dlgReturnFocus.focus();
  }
  function dialogError(msg) { dlgErr.textContent = msg; dlgErr.hidden = false; }
  // in-dialog confirmation strip (the shell's modal cannot sit above a modal <dialog>)
  var dlgAsk = null;
  function dropDialogConfirm(answer) {
    if (!dlgAsk) return;
    var a = dlgAsk; dlgAsk = null;
    if (a.node.parentNode) a.node.parentNode.removeChild(a.node);
    var foot = dlgForm.querySelector('.adm-dialog-foot'); if (foot) foot.hidden = false;
    a.resolve(!!answer);
  }
  function dialogConfirm(o) {
    dropDialogConfirm(false);
    return new Promise(function (resolve) {
      var ok = el('button', { class: 'btn btn-sm ' + (o.danger ? 'btn-danger adm-btn-danger' : 'btn-primary'), type: 'button', text: o.okText || T.common.confirm });
      var no = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: t('cancel') });
      var node = el('div', { class: 'adm-dlg-confirm', role: 'alertdialog', 'aria-live': 'assertive' }, [
        svgIcon('alert'),
        el('div', { class: 'adm-dlg-confirm-text' }, [o.title ? el('strong', { text: o.title }) : null, o.text ? el('p', { text: o.text }) : null]),
        el('div', { class: 'adm-dlg-confirm-actions' }, [no, ok])
      ]);
      ok.addEventListener('click', function () { dropDialogConfirm(true); });
      no.addEventListener('click', function () { dropDialogConfirm(false); });
      var foot = dlgForm.querySelector('.adm-dialog-foot');
      dlgForm.insertBefore(node, foot);
      if (foot) foot.hidden = true;
      dlgAsk = { node: node, resolve: resolve };
      setTimeout(function () { ok.focus(); }, 30);
    });
  }
  if (dlg) {
    dlgForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!dlgHandler || dlgBusy) return;
      dlgErr.hidden = true;
      dlgBusy = true; dlgSubmit.disabled = true;
      Promise.resolve().then(function () { return dlgHandler(dlgForm); }).then(function (res) {
        dlgBusy = false; dlgSubmit.disabled = false;
        if (res === true) closeDialog();
        else if (typeof res === 'string') dialogError(res);
      }, function (err) { dlgBusy = false; dlgSubmit.disabled = false; dialogError(errText(err)); });
    });
    dlg.addEventListener('click', function (e) {
      if (e.target.closest('[data-dialog-cancel]')) { e.preventDefault(); if (!dlgBusy) closeDialog(); }
    });
    dlg.addEventListener('cancel', function (e) { if (dlgBusy) e.preventDefault(); else { e.preventDefault(); closeDialog(); } });
  }
  function fval(form, name) { var el = form.elements[name]; return el ? (el.type === 'checkbox' ? el.checked : el.value) : null; }
  function field(o) {
    // o: {name, label, type, value, req, hint, options(html), attrs, full, rows, ltr}
    var id = 'adf-' + o.name;
    var attrs = (o.attrs || '') + (o.req ? ' required' : '') + (o.ltr ? ' dir="ltr"' : '');
    var ctl;
    if (o.type === 'select') ctl = '<select class="form-control" id="' + id + '" name="' + o.name + '"' + attrs + '>' + o.options + '</select>';
    else if (o.type === 'textarea') ctl = '<textarea class="form-control" id="' + id + '" name="' + o.name + '" rows="' + (o.rows || 3) + '"' + attrs + '>' + esc(o.value) + '</textarea>';
    else if (o.type === 'checkbox') return '<div class="form-group' + (o.full ? ' adm-full' : '') + '"><label class="check"><input type="checkbox" id="' + id + '" name="' + o.name + '"' + (o.value ? ' checked' : '') + attrs + '> ' + esc(o.label) + '</label></div>';
    else ctl = '<input class="form-control" id="' + id + '" name="' + o.name + '" type="' + (o.type || 'text') + '" value="' + esc(o.value) + '"' + attrs + '>';
    return '<div class="form-group' + (o.full ? ' adm-full' : '') + '"><label class="form-label" for="' + id + '">' + esc(o.label) +
      (o.req ? ' <span class="req" aria-hidden="true">*</span>' : '') + '</label>' + ctl +
      (o.hint ? '<span class="form-hint">' + esc(o.hint) + '</span>' : '') + '</div>';
  }
  function grid(html) { return '<div class="adm-form-grid">' + html + '</div>'; }

  /* ------------------------------------------------------------------
     Gate (auth + role guard)
     ------------------------------------------------------------------ */
  function showGate(kind, extra) {
    app.hidden = true; gate.hidden = false;
    var title, text, actions = '', ico = 'lock';
    if (kind === 'demo') {
      title = T.gate.demoTitle; text = api && api.isMisconfigured && api.isMisconfigured() ? T.gate.misconfigured : T.gate.demo;
      actions = '<a class="btn btn-primary" href="office.html">' + esc(t('gate_home')) + '</a>'; ico = 'info';
    } else if (kind === 'signin') {
      title = T.gate.signInTitle; text = T.gate.signIn;
      // back to the same screen after signing in (auth.js safeNext() accepts admin.html#<route> only)
      var h = /^#[A-Za-z0-9/_-]{1,120}$/.test(location.hash || '') ? location.hash : '';
      var signinHref = h ? 'login.html?next=' + encodeURIComponent('admin.html' + h) + '#staff' : 'login.html#staff';
      actions = '<a class="btn btn-primary" href="' + esc(signinHref) + '">' + esc(t('gate_signin_btn')) + '</a>';
    } else if (kind === 'forbidden') {
      title = T.gate.forbiddenTitle; text = T.gate.forbidden;
      actions = '<button class="btn btn-secondary" type="button" data-gate="signout">' + esc(t('signout')) + '</button>';
    } else if (kind === 'mfa') {
      // two-step verification required for this account and not done in this session (MFA_SPEC §5.5)
      title = T.gate.mfaTitle; text = T.gate.mfa;
      var h = /^#[A-Za-z0-9/_-]{1,120}$/.test(location.hash || '') ? location.hash : '';
      actions = '<a class="btn btn-primary" href="login.html?mfa=1&amp;next=' + esc(encodeURIComponent('admin.html' + h)) + '" data-gate-mfa>' +
        esc(tx2('gate_mfa_btn', T.gate.mfaBtn)) + '</a>' +
        '<button class="btn btn-secondary" type="button" data-gate="signout">' + esc(t('signout')) + '</button>';
    } else if (kind === 'loading') {
      gateBody.innerHTML = '<div class="adm-loading" role="status"><span class="adm-spinner" aria-hidden="true"></span>' + esc(t('gate_checking')) + '</div>';
      return;
    } else {
      title = T.gate.errorTitle; text = extra || ''; ico = 'alert';
      actions = '<button class="btn btn-primary" type="button" data-gate="retry">' + esc(t('gate_retry')) + '</button>';
    }
    if (isEn()) { var k = 'gate_' + kind + '_title', k2 = 'gate_' + kind + '_text'; if (t(k) !== k) title = t(k); if (kind !== 'error' && t(k2) !== k2) text = t(k2); }
    gateBody.innerHTML = '<span class="icon-box icon-box-lg icon-box-soft">' + icon(ico) + '</span>' +
      '<h2>' + esc(title) + '</h2><p class="text-muted">' + esc(text) + '</p><div class="btn-group adm-gate-actions">' + actions + '</div>';
    setPageTitle(t('page_title'), null);
  }
  gate.addEventListener('click', function (e) {
    var b = e.target.closest('[data-gate]');
    if (!b) return;
    if (b.getAttribute('data-gate') === 'retry') boot(false);
    if (b.getAttribute('data-gate') === 'signout') signOut();
  });

  function signOut() {
    api.signOut().then(function () { location.href = 'login.html#staff'; });
  }
  // revokes the refresh tokens of every device (other devices end within their access-token lifetime)
  function signOutAll() {
    var b = document.getElementById('adm-signout-all');
    askConfirm({ title: t('signout_all'), text: tx2('signout_all_confirm', 'سيُنهى الدخول على كل الأجهزة المسجّلة بهذا الحساب. هل تريد المتابعة؟'), okText: t('signout_all'), danger: true }).then(function (ok) {
      if (!ok) return;
      if (b) b.disabled = true;
      api.signOutEverywhere().then(function (r) {
        if (b) b.disabled = false;
        if (r && r.error) return toast(errText(r.error), 'error');
        location.href = 'login.html#staff';
      });
    });
  }

  // MarsaShell.ready → my_context data, or null (signed out / demo). Tolerates a {data,error} value.
  function shellReady() {
    if (!SH || !SH.ready) return Promise.resolve(undefined);
    var p;
    try { p = typeof SH.ready === 'function' ? SH.ready() : SH.ready; } catch (e) { return Promise.resolve(undefined); }
    return Promise.resolve(p).then(function (v) {
      return v && typeof v === 'object' && ('error' in v) && ('data' in v) ? (v.error ? undefined : v.data) : v;
    }, function () { return undefined; });
  }
  function boot(useShell) {
    if (!api || !api.isOnline || !api.isOnline()) { showGate('demo'); return; }
    showGate('loading');
    (useShell ? shellReady() : Promise.resolve(undefined)).then(function (shellCtx) {
      if (shellCtx && typeof shellCtx === 'object') return withContext(shellCtx);
      // no shell (or it found no session): the page's own session check decides which gate to show
      return api.getSession().then(function (r) {
        if (r.error) return showGate('error', errText(r.error));
        if (!r.data) return showGate('signin');
        return api.myContext(true).then(function (c) {
          if (c.error) return showGate(c.error.code === 'MRS_AUTH_REQUIRED' ? 'signin' : 'error', errText(c.error));
          return withContext(c.data || {});
        });
      });
    }).then(null, function (e) { showGate('error', errText(e)); });
  }
  function withContext(ctx) {
    var st = api.mfaState ? api.mfaState(ctx) : null;
    if (st && st.required && !st.satisfied) { showGate('mfa'); return Promise.resolve(); }
    S.ctx = ctx || {};
    S.orgs = staffOrgs(S.ctx);
    if (!S.orgs.length) { showGate('forbidden'); return Promise.resolve(); }
    return readActiveOrg().then(function (want) {
      // active org: the stored choice when it is a staff org, else the configured slug, else the first
      var pick = S.orgs.filter(function (o) { return o.org_id === want; })[0] ||
        S.orgs.filter(function (o) { return o.slug === api.orgSlug; })[0] || S.orgs[0];
      S.orgId = pick.org_id;
      // the stored org is not a staff org here (e.g. a client-only membership): store the pick so the
      // shell (header, nav roles, palette search) and the other pages follow the same org. The
      // 'marsa:orgchange' it fires is ignored below because S.orgId already matches.
      if (want && want !== pick.org_id && typeof api.setActiveOrg === 'function') {
        Promise.resolve(api.setActiveOrg(pick.org_id)).then(null, function () { /* the shell keeps its own pick */ });
      }
      S.memberships = (S.ctx.memberships || []).filter(function (m) { return m.org_id === S.orgId && R.staff.indexOf(m.role) !== -1; });
      S.roles = S.memberships.map(function (m) { return m.role; }).filter(function (r, i, a) { return a.indexOf(r) === i; });
      S.roles.sort(function (a, b) { return ROLE_RANK.indexOf(b) - ROLE_RANK.indexOf(a); });
      return Promise.all([api.listBranches(S.orgId), loadLabels()]).then(function (res) {
        S.branches = (res[0].data || []).filter(function (b) { return b.org_id === S.orgId; });
        startApp();
      });
    });
  }
  // distinct orgs where the user holds an active staff role (my_context memberships)
  function staffOrgs(ctx) {
    var map = {}, list = [];
    (ctx.memberships || []).forEach(function (m) {
      if (R.staff.indexOf(m.role) === -1 || !m.org_id) return;
      if (!map[m.org_id]) { map[m.org_id] = { org_id: m.org_id, slug: m.org_slug, name_ar: m.org_name_ar, name_en: m.org_name_en }; list.push(map[m.org_id]); }
    });
    // G2 my_context().organizations may carry fresher names; memberships stay the source of roles
    (Array.isArray(ctx.organizations) ? ctx.organizations : []).forEach(function (o) {
      var x = o && map[o.org_id];
      if (x) { x.name_ar = o.name_ar || x.name_ar; x.name_en = o.name_en || x.name_en; }
    });
    return list;
  }
  function readActiveOrg() {
    if (api && typeof api.activeOrgId === 'function') {
      return Promise.resolve().then(function () { return api.activeOrgId(); }).then(function (v) {
        if (v && typeof v === 'object') v = v.data;             // tolerate a {data,error} result
        return typeof v === 'string' ? v : null;
      }, function () { return null; });
    }
    try { return Promise.resolve(localStorage.getItem('marsa_active_org')); } catch (e) { return Promise.resolve(null); }
  }
  function loadLabels() {
    var domains = ['operational_status', 'financial_status', 'request_status', 'container_return_status', 'document_kind', 'classification_status', 'contact_status', 'import_row_status', 'role',
      // legacy step 1 / 2 (20261117000100, 20261118000100)
      'transaction_type', 'cargo_unit_type', 'transport_mode', 'transaction_state', 'movement_status', 'client_port_category',
      // owner ج8 phase 2 (20261224000100): free days per line, the agent's confirmation, extension type
      'free_time_kind', 'free_time_start_event', 'agent_confirm_kind', 'discharge_source', 'extension_type',
      // owner ج8 phase 3 (20261225000100): «تعذّر الرد» reasons, return-place change reasons, ready-made messages, follow-up kinds
      'cannot_return_reason', 'return_change_reason', 'creg_msg_template', 'creg_action',
      // owner ج8 phase 4 (20261226000100): temporary-yard reasons, the route state of an empty
      'temp_yard_reason', 'creg_route_state'];
    return Promise.all(domains.map(function (d) { return api.statusLabels(d); })).then(function (res) {
      res.forEach(function (r, i) {
        if (r.error || !r.data || !r.data.length) return;
        var map = {}, en = {}, order = [];
        r.data.forEach(function (x) { map[x.code] = x.label_ar; if (x.label_en) en[x.code] = x.label_en; order.push(x.code); });
        LABELS[domains[i]] = map;
        LABELS_EN[domains[i]] = en;
        ORDER[domains[i]] = order;
      });
    });
  }

  // Source of truth for the sections and who sees them (the shell's NAV mirrors these sets).
  var VIEWS = [
    { id: 'dashboard', allow: R.staff },
    { id: 'requests', allow: R.opsWriter },
    { id: 'transactions', allow: R.staff },
    { id: 'clients', allow: R.staff },
    { id: 'messages', allow: R.contact },
    { id: 'imports', allow: R.opsWriter },
    { id: 'org', allow: R.orgAdmin },
    { id: 'branches', allow: R.orgAdmin },
    // «الفريق» (owner 2026-12-15): the team view; the old #members opens it too (see route())
    { id: 'team', allow: R.membersRead },
    { id: 'audit', allow: R.auditRead },
    { id: 'errors', allow: R.orgAdmin }
  ];
  /* ------------------------------------------------------------------
     G3 module hook — assets/js/ops/*.js load before admin.js and register
       MarsaOps.views.<id>  = { allow: 'staff'|'opsWriter'|'transportWriter'|'orgAdmin'|'finance'|'finRead'|'finWrite'|'finApprove'|'billAdmin'|'mgmt'|'tripFin'
                                       |'msgRead'|'msgTriage'|'msgApprove'|'msgSend'|'msgLib'|'msgAdmin' (or a role list),
                                titleKey, render(root, opsApi, param) }   → route #<id> / #<id>/<param>
       MarsaOps.txSections  = [{ id, order, placement?, render(root, tx, opsApi) }] → inside #tx/<id>, after admin.js' own cards
                              (placement 'top': above them, under the stages)
       MarsaOps.clientSections = [{ id, order, render(root, client, opsApi) }] → inside #client/<id>, after its own cards
                              (legacy step 6: the client custody balance, assets/js/fin/custody.js)
     The hook is read on every route, so a module that registers late still shows up.
     ------------------------------------------------------------------ */
  var OPS = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  var OPS_SETS = ['staff', 'opsWriter', 'transportWriter', 'orgAdmin', 'finance', 'finRead', 'finWrite', 'finApprove', 'billAdmin', 'mgmt', 'tripFin',
    'msgRead', 'msgTriage', 'msgApprove', 'msgSend', 'msgLib', 'msgAdmin'];
  function opsRoleSet(allow) {
    if (Array.isArray(allow)) return allow;
    return OPS_SETS.indexOf(allow) !== -1 ? R[allow] : R.staff;
  }
  function opsView(id) {
    var v = OPS.views && Object.prototype.hasOwnProperty.call(OPS.views, id) ? OPS.views[id] : null;
    return v && typeof v.render === 'function' && /^[a-z][a-z0-9_-]{0,30}$/.test(id) ? v : null;
  }
  function opsViewList() {
    var builtIn = VIEWS.map(function (v) { return v.id; }).concat(Object.keys(DETAIL));
    // legacy step 9: owner: true = the org OWNER only (an admin membership without a branch, as the server's app.li_is_owner)
    return Object.keys(OPS.views || {}).filter(function (id) { return builtIn.indexOf(id) === -1 && opsView(id) && (OPS.views[id].owner !== true || isOrgAdmin()); })
      .map(function (id) { return { id: id, allow: opsRoleSet(OPS.views[id].allow), ops: OPS.views[id] }; });
  }
  function allowedViews() { return VIEWS.concat(opsViewList()).filter(function (v) { return canAny(v.allow); }); }
  // owner message 2026-12-12 (1), design §أ: «معاملة جديدة» opens «الوارد اليوم» (#inbox_today), the one upload place.
  // Only when this user may upload there: the view is loaded and allowed, and a msgTriage role (inbox/today.js shows the
  // drop zone to triage roles only — e.g. a supervisor may create a transaction but not upload there). Else null: the
  // old reading page (ocr.html#new-tx) stays the primary «معاملة جديدة» action, as before.
  // مخفي بقرار المالك 2026-12-14: no button uses it any more (newTxAsk below is the one entry); kept in the code
  function intakeHref() {
    var v = opsView('inbox_today');
    return v && canAny(opsRoleSet(v.allow)) && canAny(R.msgTriage) ? '#inbox_today' : null;
  }
  // owner decision 2026-12-14 (design §أ): ONE «معاملة جديدة» everywhere (dashboard, the old list, the register) asks ONE
  // question — «معاملة جارية» (#tx_new: drop the documents, the server reads them) or «معاملة منتهية (أرشيف)»
  // (#archive_entry/new: the new archive batch dialog). A user without a msgTriage role cannot upload through the inbox
  // reading pipeline: «معاملة جارية» is shown disabled with the reason (no fallback path, owner decision).
  function canNewTx() { return branchesFor(R.opsWriter).length > 0; }
  function newTxAsk() {
    if (!canNewTx()) return toast(t('txnew_no_branch'), 'error');
    // a branch where this person may both create (opsWriter) and upload to the inbox (msgTriage), and the #tx_new module loaded
    var runOk = !!opsView('tx_new') && branchesFor(R.opsWriter).some(function (b) { return canAt(b.id, R.msgTriage); });
    var arcV = opsView('archive_entry'), arcOk = !!(arcV && canAny(opsRoleSet(arcV.allow)));
    var pick = function (hash) { return function () { closeDialog(); go(hash); }; };
    var choice = function (act, title, sub, ok, why, hash) {
      var b = el('button', { type: 'button', class: 'btn btn-secondary adm-newtx-choice', 'data-act': act },
        [el('span', { class: 'adm-newtx-choice-t', text: title }), el('span', { class: 'adm-newtx-choice-s', text: sub })]);
      if (ok) b.addEventListener('click', pick(hash));
      else b.disabled = true;
      return el('div', { class: 'adm-newtx-opt' }, [b, !ok && why ? el('p', { class: 'adm-newtx-why', 'data-newtx-why': act, text: why }) : null]);
    };
    opsModal({
      title: t('newtx_q_title'), noSubmit: true,
      body: [
        el('p', { class: 'adm-newtx-q', text: t('newtx_q') }),
        el('div', { class: 'adm-newtx-choices', 'data-newtx-ask': '1' }, [
          choice('new-tx-running', t('newtx_running'), t('newtx_running_sub'), runOk, t('newtx_no_role'), '#tx_new'),
          choice('new-tx-archive', t('newtx_archive'), t('newtx_archive_sub'), arcOk, t('newtx_no_archive'), '#archive_entry/new')
        ])
      ]
    });
  }
  function activeOrgName() {
    var o = (S.orgs || []).filter(function (x) { return x && x.org_id === S.orgId; })[0];
    return o ? ((isEn() && o.name_en) || o.name_ar || o.name_en || null) : null;
  }
  // what the modules get (one object per render; S may change on an org switch)
  // owner review 26 Nov (20261216008300): a column a migration may not have added yet → Promise<boolean>
  // (an API without hasColumn — older supa.js, tests — counts as having it; the write path drops it anyway)
  function colReady(table, col) {
    return typeof api.hasColumn === 'function' ? Promise.resolve(api.hasColumn(table, col)).then(function (x) { return !!x; }, function () { return false; })
      : Promise.resolve(true);
  }
  // the carrier / house B/L field labels by the mode (sea / air / land): not every transaction is sea freight
  function blLabels(mode) {
    return { master: t(mode === 'air' ? 'txnew_bl_master_air' : mode === 'land' ? 'txnew_bl_master_land' : 'txnew_bl_master'),
      house: t(mode === 'air' ? 'txnew_bl_house_air' : 'txnew_bl_house') };
  }
  function normHouseBl(v) {
    var s0 = v == null ? '' : westernDigits(String(v)).toUpperCase().replace(/\s+/g, '');
    return s0 || null;
  }
  function opsApi() {
    var I = window.MarsaI18n;
    return {
      orgId: S.orgId, roles: S.roles.slice(), branches: S.branches.slice(), userId: S.ctx ? S.ctx.user_id : null,
      // legacy step 6: the active org's display name (the payment form shows it as the default payer; the server uses the org settings)
      orgName: activeOrgName(),
      // legacy step 7 review: the org OWNER = an admin membership without a branch (mirrors app.daftra_is_owner)
      orgOwner: isOrgAdmin(),
      // can('opsWriter') · can('transportWriter', tx.branch_id) · can(['admin', 'supervisor'], branchId)
      can: function (set, branchId) {
        var roles = Array.isArray(set) ? set : R[set];
        if (!roles) return false;
        return branchId ? canAt(branchId, roles) : canAny(roles);
      },
      t: function (key, vars) { return I && typeof I.t === 'function' ? I.t(key, vars) : key; },
      el: el, toast: toast, confirm: askConfirm, modal: opsModal, go: go, refresh: rerender,
      MarsaApi: api, label: opsLabel, fmtDate: fmtWhen,
      // the codes of a status_labels domain in their sort order (loadLabels), or null when not loaded
      codes: function (domain) { return ORDER[domain] ? ORDER[domain].slice() : null; }, fmtMoney: fmtMoney, fmtNumber: fmtCount,
      who: who, isEn: isEn, errText: apiErr, newIdemKey: newKey,
      // G6a: the raw ?query of the current hash (module views keep it, see route()) and its parsed form
      query: parseHash().query, hashQuery: hashQuery,
      // owner decision 2026-11-18: the register (the merged «المعاملات») offers «معاملة جديدة» like the old list did;
      // null when the user may not create one (the same rule as the old list's button)
      // owner decision 2026-12-14: the one «معاملة جديدة» question (جارية / منتهية), not the manual form
      newTx: canNewTx() ? function () { newTxAsk(); } : null,
      // مخفي بقرار المالك 2026-12-14: the register no longer shows a separate «الوارد اليوم» / reading button (kept null)
      intakeHref: null
    };
  }
  // '#search?container_no=MSCU1&status=transport&status=appointment' → { container_no: 'MSCU1', status: ['transport', 'appointment'] }
  // (repeated keys become arrays; undecodable pairs are skipped; keys are short identifiers only)
  function hashQuery() {
    var out = {}, q = parseHash().query;
    if (!q) return out;
    q.split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('='), k, v;
      try { k = decodeURIComponent(i === -1 ? pair : pair.slice(0, i)); v = decodeURIComponent((i === -1 ? '' : pair.slice(i + 1)).replace(/\+/g, ' ')); } catch (e) { return; }
      if (!/^[a-z][a-z0-9_]{0,40}$/.test(k)) return;
      if (Object.prototype.hasOwnProperty.call(out, k)) out[k] = [].concat(out[k], v); else out[k] = v;
    });
    return out;
  }
  // status_labels / admin dictionaries first, then 'label.<domain>.<code>' (MarsaI18n.label) and the ops dictionaries
  function opsLabel(domain, code) {
    if (code == null || code === '') return T.common.none;
    if (LABELS[domain] && LABELS[domain][code] != null) return lbl(domain, code);
    var I = window.MarsaI18n, keys = ['label.' + domain + '.' + code, 'ops.' + domain + '_' + code, 'opstx.lbl_' + domain + '_' + code];
    if (I && typeof I.t === 'function') {
      for (var i = 0; i < keys.length; i++) { var s = I.t(keys[i]); if (s && s !== keys[i]) return s; }
    }
    return String(code);
  }
  function fmtMoney(n, currency) {
    if (n == null || n === '') return T.common.none;
    var I = window.MarsaI18n;
    if (I && typeof I.fmtMoney === 'function') { try { return I.fmtMoney(+n, currency || 'SAR'); } catch (e) { /* plain */ } }
    return (+n).toFixed(2) + ' ' + (currency || 'SAR');
  }
  // modal({ title, body: Node | Node[] | fn(bodyEl) → Node(s), submitText, danger, wide, noSubmit,
  //         onSubmit(form, bodyEl) → true (close) | 'error text' | Promise of those, onOpen(bodyEl) })
  // Uses the page's native <dialog>; form fields are read through form.elements[name].
  function opsModal(o) {
    o = o || {};
    openDialog({
      title: o.title || '', body: '', submit: o.submitText || o.submit || o.okText, danger: !!o.danger, wide: !!o.wide, noSubmit: !!o.noSubmit,
      onSubmit: o.onSubmit ? function (form) { return o.onSubmit(form, dlgBody); } : null,
      onOpen: function (b) {
        var kids = typeof o.body === 'function' ? o.body(b) : o.body;
        if (kids) append(b, kids);
        if (o.onOpen) o.onOpen(b);
      }
    });
    return { close: closeDialog, body: dlgBody, error: dialogError };
  }
  // a registered view: the module fills root (sync or async); a throw shows inside the view.
  // root is returned (and attached) at once, not after the module's promise: the views paint async
  // results only while root is connected (MarsaOps.ui scope), so waiting would leave them loading.
  function renderOpsView(id, param) {
    var def = opsView(id), root = el('div', { class: 'ops-view', 'data-ops-view': id });
    if (!def) return root;
    try {
      var p = def.render(root, opsApi(), param || null);
      if (p && typeof p.then === 'function') p.then(null, function (e) { root.appendChild(dAlert('danger', errText(e))); });
    } catch (e) { root.appendChild(dAlert('danger', errText(e))); }
    return root;
  }
  // a cancelled transaction (legacy step 2) is read-only: the sections get can() = false for the named write sets
  // (read sets and explicit role lists unchanged); the server refuses every write anyway (MRS_BAD_TRANSITION cancelled)
  var READ_SETS = ['staff', 'finRead', 'msgRead', 'mgmt', 'tripFin'];
  // the transaction tab that holds a node is opened (txTabs: wrap.mrsShowTab); true when the node is now in the shown tab
  function revealInTxTab(node) {
    var panel = node && node.closest ? node.closest('[data-txtab-panel]') : null;
    var wrap = panel && panel.closest ? panel.closest('.adm-txtabs-wrap') : null;
    if (!panel || !wrap || typeof wrap.mrsShowTab !== 'function') return !!node;
    if (panel.hidden) wrap.mrsShowTab(panel.getAttribute('data-txtab-panel'));
    return !panel.hidden;
  }
  function txOpsApi(tx) {
    var a = opsApi();
    a.revealInTab = revealInTxTab;
    if (tx && tx.cancelled_at) {
      var can0 = a.can;
      a.can = function (set, branchId) { return typeof set === 'string' && READ_SETS.indexOf(set) === -1 ? false : can0(set, branchId); };
      a.cancelled = true;
    }
    return a;
  }
  // the three-pane transaction screen (ops/tx-view.js, #txv/<id>, owner design 2026-12-01) mounts the same sections,
  // by id, in its middle pane: mount(host, ids, tx) renders each registered section once, in the order given, with the
  // same txOpsApi (no tabs there: revealInTab just scrolls the node into view)
  // hooks (optional) = { refresh, uploadShortcut(kind), classifyShortcut(docId), reveal(node) }: the screen's own versions of
  // what the old page does with its tabs / forms (a section's save then refreshes the screen, not the whole route)
  OPS.txHost = {
    mount: function (host, ids, tx, hooks) {
      var reg = {};
      (Array.isArray(OPS.txSections) ? OPS.txSections : []).forEach(function (s) { if (s && s.id && typeof s.render === 'function' && !reg[s.id]) reg[s.id] = s; });
      (Array.isArray(ids) ? ids : []).forEach(function (sid) {
        var s = reg[sid];
        if (!s) return;
        var box = el('div', { class: 'ops-tx-section', 'data-section': s.id });
        host.appendChild(box);
        var a = txOpsApi(tx), h = hooks || {};
        a.revealInTab = function (node) {
          if (typeof h.reveal === 'function') return h.reveal(node);
          try { if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center' }); } catch (e) { /* old browsers */ } return !!node;
        };
        if (typeof h.refresh === 'function') a.refresh = h.refresh;
        if (typeof h.uploadShortcut === 'function') a.uploadShortcut = h.uploadShortcut;
        if (typeof h.classifyShortcut === 'function') a.classifyShortcut = h.classifyShortcut;
        try {
          var p = s.render(box, tx, a);
          if (p && typeof p.then === 'function') p.then(null, function (e) { box.appendChild(dAlert('danger', errText(e))); });
        } catch (e) { box.appendChild(dAlert('danger', errText(e))); }
      });
    }
  };
  // transaction detail sections, sorted by order; each fails on its own
  // top: only the sections with placement 'top' (rendered above admin.js' own cards: the readiness banner); else the rest
  function renderTxSections(host, tx, top) {
    // txvOnly: the #txv screen's own sections (its data / containers / log): this page has its own cards for them
    var list = (Array.isArray(OPS.txSections) ? OPS.txSections : []).filter(function (s) { return s && typeof s.render === 'function' && !s.txvOnly && (s.placement === 'top') === !!top; })
      .slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    var seen = {};
    list.forEach(function (s) {
      if (s.id && seen[s.id]) return;   // a module loaded twice
      if (s.id) seen[s.id] = true;
      var box = el('div', { class: 'ops-tx-section', 'data-section': s.id || null });
      host.appendChild(box);
      try {
        var p = s.render(box, tx, txOpsApi(tx));
        if (p && typeof p.then === 'function') p.then(null, function (e) { box.appendChild(dAlert('danger', errText(e))); });
      } catch (e) { box.appendChild(dAlert('danger', errText(e))); }
    });
  }

  /* owner reorg (20 Nov 2026): the transaction page in tabs instead of one long scroll. The header, the stages and
     the 'top' sections stay above; every card / section moves into its tab (nothing removed). A section may declare
     { tab } itself; otherwise TX_TAB_OF decides; unknown ones go to «الملخص». The chosen tab is kept per transaction
     for this browser session; the first visit opens the tab of the current stage. A tab shows a red ✗ / yellow !
     while a shown node inside it carries data-tab-flag="danger" / "warning" (storage unpaid, driver not classified…). */
  var TX_TABS = ['summary', 'docs', 'containers', 'transport', 'return', 'finance', 'log'];
  var TX_TAB_OF = { completeness: 'summary', checklist: 'summary', declarations: 'docs', declaration_reading: 'docs', bls: 'docs',
    shipment_docs: 'docs', containers: 'containers', storage: 'containers', appointments: 'transport', appointment_cards: 'transport',
    driver_classify: 'transport', movements: 'transport', carrier_order: 'transport', trips: 'transport', empty_return: 'return', exceptions: 'log',
    'fin-payments': 'finance', 'fin-pay-docs': 'docs', 'fee-invoices': 'docs', 'fin-costs': 'finance', 'fin-margin': 'finance', 'bill-invoices': 'finance', 'msg-thread': 'log', 'audit-trail': 'log' };
  var TX_TAB_OF_STAGE = { 'new': 'docs', in_progress: 'docs', customs_declaration: 'docs', appointment: 'transport', transport: 'transport', empty_return: 'return', collection: 'finance' };
  function txTabStore(id, v) {
    var k = 'mrs.txtab.' + id;
    try { if (v === undefined) return window.sessionStorage.getItem(k); window.sessionStorage.setItem(k, v); } catch (e) { /* private mode: no memory */ }
    return null;
  }
  function txTabs(out, t, sections) {
    var bar = el('div', { class: 'adm-txtabs', role: 'tablist', 'aria-label': tl('txtab_aria') });
    var wrap = el('div', { class: 'adm-txtabs-wrap' }, [bar]);
    var panels = {}, btns = {};
    TX_TABS.forEach(function (k) {
      var b = el('button', { class: 'adm-txtab', type: 'button', role: 'tab', id: 'txtab-' + k, 'aria-controls': 'txpanel-' + k, 'aria-selected': 'false', tabindex: '-1', 'data-txtab': k },
        [el('span', { text: tl('txtab_' + k) }), el('span', { class: 'adm-txtab-flag', 'aria-hidden': 'true', hidden: true })]);
      b.addEventListener('click', function () { show(k, true); });
      bar.appendChild(b); btns[k] = b;
      panels[k] = el('div', { class: 'adm-txpanel', role: 'tabpanel', id: 'txpanel-' + k, 'aria-labelledby': 'txtab-' + k, 'data-txtab-panel': k, hidden: true });
      wrap.appendChild(panels[k]);
    });
    // arrow keys / Home / End move between the SHOWN tabs only (a hidden, empty tab is skipped)
    bar.addEventListener('keydown', function (e) {
      var k0 = e.target && e.target.getAttribute && e.target.getAttribute('data-txtab');
      if (TX_TABS.indexOf(k0) === -1) return;
      var vis = TX_TABS.filter(function (x) { return !btns[x].hidden || x === k0; });
      var i = vis.indexOf(k0);
      var rtl = (document.documentElement.getAttribute('dir') || 'rtl') === 'rtl', n = null;
      if (e.key === 'ArrowLeft') n = rtl ? i + 1 : i - 1;
      else if (e.key === 'ArrowRight') n = rtl ? i - 1 : i + 1;
      else if (e.key === 'Home') n = 0; else if (e.key === 'End') n = vis.length - 1;
      if (n === null) return;
      e.preventDefault();
      n = (n + vis.length) % vis.length;
      show(vis[n], true); btns[vis[n]].focus();
    });
    // a section's shortcut (checklist «رفع», readiness «إثباتات إعادة الفارغ») opens the tab that holds its target first
    wrap.mrsShowTab = function (k) { if (TX_TABS.indexOf(k) !== -1) show(k, true); };
    function put(k, node) { if (node) panels[TX_TABS.indexOf(k) === -1 ? 'summary' : k].appendChild(node); }
    put('summary', out.querySelector('.adm-txc-summary'));
    Array.prototype.slice.call(out.querySelectorAll('.adm-txc-containers')).forEach(function (n) { put('containers', n); });
    put('docs', out.querySelector('.adm-txc-docs'));
    var logCard = out.querySelector('.adm-txc-log');
    var list = Array.isArray(OPS.txSections) ? OPS.txSections : [];
    Array.prototype.slice.call(sections.children).forEach(function (box) {
      var id = box.getAttribute('data-section'), s = list.filter(function (x) { return x && x.id === id; })[0];
      put((s && s.tab) || TX_TAB_OF[id] || 'summary', box);
    });
    put('log', logCard);
    sections.parentNode.insertBefore(wrap, sections);
    sections.parentNode.removeChild(sections);
    function show(k, remember) {
      TX_TABS.forEach(function (x) {
        var on = x === k;
        btns[x].setAttribute('aria-selected', on ? 'true' : 'false');
        btns[x].tabIndex = on ? 0 : -1;
        btns[x].classList.toggle('is-active', on);
        if (panels[x].hidden !== !on) panels[x].hidden = !on;
        if (on && btns[x].hidden) btns[x].hidden = false;   // the chosen tab is always listed
      });
      if (remember) txTabStore(t.id, k);
    }
    // a flag counts only while its node is shown inside the panel (a hidden card does not flag)
    function flags() {
      TX_TABS.forEach(function (k) {
        var tone = null;
        Array.prototype.slice.call(panels[k].querySelectorAll('[data-tab-flag]')).forEach(function (n) {
          for (var p = n; p && p !== panels[k]; p = p.parentNode) { if (p.hidden) return; }
          var f = n.getAttribute('data-tab-flag');
          if (f === 'danger' || (f === 'warning' && !tone)) tone = f;
        });
        // writes only when a value really changes: flags() runs from the MutationObserver below, and an unconditional
        // write of 'hidden' would be a mutation of its own (an endless re-run every 60 ms)
        var fl = btns[k].querySelector('.adm-txtab-flag');
        var cls = 'adm-txtab-flag' + (tone ? ' is-' + tone : ''), mark = tone === 'danger' ? '✗' : tone === 'warning' ? '!' : '';
        var aria = tl('txtab_' + k) + (tone ? ' — ' + tl('txtab_flag_' + tone) : '');
        if (fl.hidden !== !tone) fl.hidden = !tone;
        if (fl.className !== cls) fl.className = cls;
        if (fl.textContent !== mark) fl.textContent = mark;
        if (btns[k].getAttribute('aria-label') !== aria) btns[k].setAttribute('aria-label', aria);
        // a tab with nothing to show for this transaction / role (finance for a clerk, empty return for Ro-Ro) hides
        var hide = !panels[k].textContent.trim() && !panels[k].querySelector('input, select, textarea, button, img, table') && btns[k].getAttribute('aria-selected') !== 'true';
        if (btns[k].hidden !== hide) btns[k].hidden = hide;
      });
    }
    if (typeof MutationObserver === 'function') {
      var pend = false, tmr = null, shown = false;
      // the page moved on (another route / re-render): a tree that was on the page and left it is not watched any more
      var gone = function () { if (wrap.isConnected === true) shown = true; return shown && wrap.isConnected === false; };
      var mo = new MutationObserver(function () {
        if (gone()) { stop(); return; }
        if (pend) return;
        pend = true;
        tmr = setTimeout(function () { pend = false; tmr = null; if (gone()) { stop(); return; } flags(); }, 60);
      });
      var stop = function () { mo.disconnect(); if (tmr) clearTimeout(tmr); tmr = null; pend = false; };
      mo.observe(wrap, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'data-tab-flag'] });
      wrap.mrsStopTabs = stop;
      onViewTeardown(stop);
    }
    var saved = txTabStore(t.id);
    // an alert's action («أكمل المستندات», «راجع الموعد»…: MarsaOps.pendingFocus = {tx, section}) opens the tab that
    // holds that section and scrolls to it; the empty-return block reads the same note itself (tx-return.js), so it stays
    var pf = OPS.pendingFocus, pfBox = null;
    if (pf && pf.tx === t.id && pf.section) {
      pfBox = wrap.querySelector('[data-section="' + String(pf.section).replace(/[^a-z0-9_-]/gi, '') + '"]');
      if (pf.section !== 'empty_return') OPS.pendingFocus = null;
    }
    var pfTab = pfBox ? TX_TABS.filter(function (k) { return panels[k].contains(pfBox); })[0] : null;
    // a tab opened by an alert / Today link is not saved as the user's own choice for this transaction
    show(pfTab || (TX_TABS.indexOf(saved) !== -1 ? saved : (TX_TAB_OF_STAGE[t.operational_status] || 'summary')), false);
    flags();
    if (pfBox) {
      setTimeout(function () {
        if (!pfBox.isConnected) return;
        pfBox.classList.add('is-focus-target');
        try { pfBox.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* old browsers */ }
        setTimeout(function () { pfBox.classList.remove('is-focus-target'); }, 2500);
      }, 120);
    }
  }

  // client detail sections (legacy step 6: custody balance), sorted by order; each fails on its own
  function renderClientSections(host, client) {
    var list = (Array.isArray(OPS.clientSections) ? OPS.clientSections : []).filter(function (s) { return s && typeof s.render === 'function'; })
      .slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    var seen = {};
    list.forEach(function (s) {
      if (s.id && seen[s.id]) return;
      if (s.id) seen[s.id] = true;
      var box = el('div', { class: 'ops-client-section', 'data-section': s.id || null });
      host.appendChild(box);
      try {
        var p = s.render(box, client, opsApi());
        if (p && typeof p.then === 'function') p.then(null, function (e) { box.appendChild(dAlert('danger', errText(e))); });
      } catch (e) { box.appendChild(dAlert('danger', errText(e))); }
    });
  }

  function startApp() {
    gate.hidden = true; app.hidden = false;
    fillMe();
    buildNav();
    fillOrgSwitch();
    if (window.MarsaI18n && typeof window.MarsaI18n.apply === 'function') { try { window.MarsaI18n.apply(app); } catch (e) { /* static Arabic stays */ } }
    route();
  }
  // .adm-topbar: name + roles per branch (my_context profile / memberships of the active org)
  function fillMe() {
    var p = (S.ctx && S.ctx.profile) || {};
    var nameEl = document.getElementById('adm-me-name'), rolesEl = document.getElementById('adm-me-roles');
    if (nameEl) nameEl.textContent = p.full_name || tx2('me_staff', 'موظف');
    if (rolesEl) rolesEl.textContent = S.memberships.map(function (m) {
      var b = m.branch_id ? (branchName(m.branch_id) || m.branch_name_ar || t('branch_specific')) : t('all_branches');
      return roleLabel(m.role) + ' — ' + b;
    }).filter(function (x, i, a) { return a.indexOf(x) === i; }).join(isEn() ? ', ' : '، ');
  }
  // In-page section nav (original pill bar): the admin views this role may open (VIEWS + G3 module
  // views), then the staff pages elsewhere (bulk upload, OCR, platform) from MarsaShell.navItems().
  // Each link carries data-nav-id so MarsaShell.setActive / setBadge('alerts') find it.
  var NAV_EXTERNAL = ['bulk', 'ocr', 'platform', 'help'];  // G7: help = the user guide (help.html), the "link from admin"
  // daily work → G3 operations → G6a reports & search → G6b messaging → G4 operating finance → G5 billing → management (unknown module views go last, stable)
  // owner message 2026-12-12 (2): «الوارد اليوم» (inbox_today) is daily work, right after «المعاملات»
  var NAV_ORDER = ['dashboard', 'requests', 'transactions', 'register', 'inbox_today', 'clients', 'messages', 'imports', 'archive_entry', 'alerts', 'schedule', 'exceptions', 'containers_register', 'parties', 'drivers',
    'search', 'reports', 'transport_sheet', 'fasah_recon',
    'inbox', 'contacts', 'templates', 'channels',
    'costs', 'payables', 'payments', 'custody', 'tx_fees', 'margins', 'demurrage', 'billing', 'daftra',
    'team', 'org', 'branches', 'requirements', 'stage_actions', 'attention_rules', 'container_rules', 'audit', 'changes', 'errors', 'legacy_import'];
  // Owner decision 2026-11-19 (docs/owner/sections-decisions.md, the nine headings of the sections list): the nav is
  // grouped under headings that fold open / closed, in the order of that list. Every view keeps its own role rule (a
  // group shows only when the user may open at least one of its items). 'ext:<id>' = a staff page elsewhere
  // (MarsaShell.navItems()); 'page:<id>' = a client-portal tab or a public site page (NAV_PAGES, open to every staff
  // member: the portal itself decides what a staff account sees there). A view no group names lands in 'more'.
  // 'transactions' only shows when the register module is missing (the owner merged the old list into the register;
  // #transactions still works and opens the register, see route()).
  var NAV_GROUPS = [
    { id: 'daily', items: ['dashboard', 'requests', 'register', 'transactions', 'inbox_today', 'clients', 'messages', 'imports', 'archive_entry'] },
    { id: 'ops', items: ['alerts', 'schedule', 'exceptions', 'containers_register', 'parties', 'drivers'] },
    { id: 'reports', items: ['search', 'reports', 'transport_sheet', 'fasah_recon'] },
    { id: 'msg', items: ['inbox', 'contacts', 'templates', 'channels'] },
    { id: 'finance', items: ['costs', 'payables', 'payments', 'custody', 'tx_fees', 'margins', 'demurrage', 'billing', 'daftra'] },
    { id: 'settings', items: ['team', 'org', 'branches', 'requirements', 'stage_actions', 'attention_rules', 'container_rules', 'audit', 'changes', 'errors', 'legacy_import'] },
    { id: 'pages', items: ['ext:bulk', 'ext:ocr', 'ext:help', 'ext:platform'] },
    { id: 'portal', items: ['page:p_tx', 'page:p_containers', 'page:p_invoices', 'page:p_req', 'page:p_link', 'page:p_profile'] },
    { id: 'site', items: ['page:s_home', 'page:s_services', 'page:s_calculator', 'page:s_tracking', 'page:s_request', 'page:s_about', 'page:s_contact', 'page:s_login'] },
    { id: 'more', items: [] }
  ];
  var NAV_PAGES = {
    p_tx: 'portal.html#tx', p_containers: 'portal.html#containers', p_invoices: 'portal.html#invoices', p_req: 'portal.html#req',
    p_link: 'portal.html#link', p_profile: 'portal.html#profile',
    s_home: 'office.html', s_services: 'services.html', s_calculator: 'calculator.html', s_tracking: 'tracking.html',
    s_request: 'request.html', s_about: 'about.html', s_contact: 'contact.html', s_login: 'login.html'
  };
  var NAV_OPEN_DEFAULT = { daily: true };
  var NAV_GROUPS_KEY = 'marsa_nav_groups';   // per device: {groupId: true|false} of the groups the user opened / closed
  function readNavGroups() {
    try { var o = JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
  }
  function saveNavGroups(o) { try { localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(o)); } catch (e) { /* this view only */ } }
  function registerMerged() { return !!opsView('register') && allowedViews().some(function (v) { return v.id === 'register'; }); }
  function navGroupOf(id) {
    for (var i = 0; i < NAV_GROUPS.length; i++) if (NAV_GROUPS[i].items.indexOf(id) !== -1) return NAV_GROUPS[i].id;
    return 'more';
  }
  function setNavGroupOpen(li, open) {
    li.classList.toggle('is-collapsed', !open);
    var b = li.querySelector('.adm-nav-group-btn');
    if (b) b.setAttribute('aria-expanded', String(!!open));
  }
  function buildNav() {
    if (!nav) return;
    nav.textContent = '';
    var merged = registerMerged();
    var links = {};   // item id → <a>
    allowedViews().forEach(function (v) {
      if (v.id === 'transactions' && merged) return;
      if (v.ops && v.ops.nav === false) return;   // a detail-only view (#txv/<id>): routable, never a menu item
      links[v.id] = el('a', { class: 'adm-nav-link', href: '#' + v.id, 'data-view': v.id, 'data-nav-id': v.id, text: navLabel(v.id) });
    });
    var items = [];
    if (SH && typeof SH.navItems === 'function') { try { items = SH.navItems() || []; } catch (e) { items = []; } }
    var tail = [];   // staff pages no group names: after the groups
    var help = null;
    items.filter(function (n) { return n && !n.local && NAV_EXTERNAL.indexOf(n.id) !== -1 && /^[a-z-]+\.html$/.test(n.page || ''); }).forEach(function (n) {
      if (n.id === 'help') help = n;   // also the «؟» button in the top bar (ق7)
      var a = el('a', { class: 'adm-nav-link', href: n.href, 'data-nav-id': n.id, text: n.label });
      if (navGroupOf('ext:' + n.id) === 'more') tail.push(a); else links['ext:' + n.id] = a;
    });
    Object.keys(NAV_PAGES).forEach(function (k) {
      links['page:' + k] = el('a', { class: 'adm-nav-link', href: NAV_PAGES[k], 'data-nav-id': 'page_' + k, text: t('nav_page_' + k) });
    });
    placeHelpButton(help);
    var byGroup = {};
    NAV_GROUPS.forEach(function (g) { byGroup[g.id] = g.items.filter(function (id) { return links[id]; }); });
    var rank = function (id) { var i = NAV_ORDER.indexOf(id); return i === -1 ? NAV_ORDER.length : i; };
    Object.keys(links).filter(function (id) { return navGroupOf(id) === 'more'; })
      .sort(function (a, b) { return rank(a) - rank(b); }).forEach(function (id) { byGroup.more.push(id); });
    var state = readNavGroups();
    NAV_GROUPS.forEach(function (g) {
      var ids = byGroup[g.id];
      if (!ids.length) return;
      var subId = 'adm-nav-g-' + g.id;
      var btn = el('button', { type: 'button', class: 'adm-nav-group-btn', 'aria-controls': subId },
        [el('span', { class: 'adm-nav-group-label', text: t('nav_grp_' + g.id) }), svgIcon('chevron-down')]);
      var sub = el('ul', { class: 'adm-nav-sub', id: subId }, ids.map(function (id) {
        return el('li', id.indexOf('ext:') === 0 ? { class: 'adm-nav-ext' } : null, links[id]);
      }));
      var li = el('li', { class: 'adm-nav-group', 'data-nav-group': g.id }, [btn, sub]);
      setNavGroupOpen(li, Object.prototype.hasOwnProperty.call(state, g.id) ? !!state[g.id] : !!NAV_OPEN_DEFAULT[g.id]);
      btn.addEventListener('click', function () {
        var open = li.classList.contains('is-collapsed');
        setNavGroupOpen(li, open);
        var s = readNavGroups(); s[g.id] = open; saveNavGroups(s);
      });
      nav.appendChild(li);
    });
    tail.forEach(function (a) { nav.appendChild(el('li', { class: 'adm-nav-ext' }, a)); });
    if (SH && typeof SH.setBadge === 'function') { try { SH.setBadge('alerts'); SH.setBadge('inbox'); SH.setBadge('inbox_today'); } catch (e) { /* helper optional */ } }
    refreshRequestsBadge();
  }
  // Owner decision 2026-11-20 (replaces 2026-11-19): the menu item is the generic «الربط المحاسبي» (accounting link), so
  // the menu never suggests the platform works with one program only; the connected program's name shows inside the page. Today the only connector is Daftra
  // (supabase/functions/daftra-sync, views #billing / #daftra), so the provider is 'daftra'; a second connector adds its
  // id here (from the org's settings) and its name key 'admin.acct_name_<id>'.
  function accountingProvider() { return 'daftra'; }
  // Owner report 2026-11-19: a menu click jumped the page to its very top (the big page title), away from the menu and
  // the work area. Now a new section only scrolls up to the top of the work area when that top is out of sight above;
  // when it is already visible nothing moves (the menu stays where the user left it).
  function scrollToView() {
    try {
      var box = app && !app.hidden ? app : view;
      var r = box.getBoundingClientRect();
      var hh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 0;
      if (r.top < hh) window.scrollBy(0, r.top - hh - 12);
    } catch (e) { /* old browsers: stay where we are */ }
  }
  function navLabel(id) {
    if (id === 'daftra') return t('nav_acct_settings', { name: t('acct_name_' + accountingProvider()) });
    if (id === 'billing') return t('nav_billing');
    return viewLabel(id);
  }
  // «؟» (owner decision 2026-11-18, ق7): the user guide as a small round button in the top bar, only when the shell
  // offers the help item to this user (same role rule as the old menu link); rebuilt with the nav (language / org change)
  function placeHelpButton(n) {
    var bar = app && app.querySelector('.adm-topbar-actions');
    var old = bar && bar.querySelector('.adm-help-btn');
    if (old) old.parentNode.removeChild(old);
    if (!bar || !n) return;
    var label = n.label || t('help_btn');
    var a = el('a', { class: 'btn btn-sm btn-ghost btn-icon adm-help-btn', href: n.href, 'data-nav-id': 'help', title: label, 'aria-label': label },
      el('span', { 'aria-hidden': 'true', text: '؟' }));
    var anchor = bar.querySelector('#adm-refresh');
    bar.insertBefore(a, anchor || null);
  }
  // owner decision 2026-11-18 (ق6): a count beside «الطلبات الواردة» = the active org's requests still «جديد»
  // (one head count, RLS-scoped; no count / an error → no badge); refreshed with the nav and on every requests route
  var reqBadge = { seq: 0 };
  function refreshRequestsBadge() {
    if (!SH || typeof SH.setBadge !== 'function') return;
    var seq = ++reqBadge.seq;
    if (!nav || !nav.querySelector('[data-nav-id="requests"]')) return;
    L.count('service_requests', function (q) { return q.eq('status', 'new'); }).then(function (r) {
      if (seq !== reqBadge.seq) return;
      var n = r && !r.error && typeof r.data === 'number' ? r.data : null;
      try { SH.setBadge('requests', n); } catch (e) { /* helper optional */ }
    }, function () { /* no badge */ });
  }
  var orgWrap = document.getElementById('adm-org-switch-wrap');
  var orgSel = document.getElementById('adm-org-switch');
  function orgName(o) { return (isEn() && o.name_en) || o.name_ar || o.slug || String(o.org_id).slice(0, 8); }
  function fillOrgSwitch() {
    if (!orgWrap || !orgSel) return;
    orgSel.textContent = '';
    S.orgs.forEach(function (o) { orgSel.appendChild(el('option', { value: o.org_id, text: orgName(o) })); });
    orgSel.value = S.orgId || '';
    orgWrap.hidden = S.orgs.length < 2;
  }
  // MarsaApi.setActiveOrg stores the org and fires 'marsa:orgchange' (handled below: reload this org)
  function switchOrg(id) {
    if (!id || id === S.orgId || !UUID_RE.test(id)) return;
    orgSel.disabled = true;
    var viaApi = api && typeof api.setActiveOrg === 'function';
    var p = viaApi
      ? Promise.resolve().then(function () { return api.setActiveOrg(id); })
      : Promise.resolve((function () { try { localStorage.setItem('marsa_active_org', id); } catch (e) { /* private mode */ } return null; })());
    p.then(function (r) {
      orgSel.disabled = false;
      if (r && r.error) { orgSel.value = S.orgId; return toast(apiErr(r.error), 'error'); }
      // an older supa.js without the event: switch here
      if (S.orgId !== id && orgPending !== id) onOrgChange(id);
    }, function (e) { orgSel.disabled = false; orgSel.value = S.orgId; toast(errText(e), 'error'); });
  }
  if (orgSel) orgSel.addEventListener('change', function () { switchOrg(orgSel.value); });
  var soBtn = document.getElementById('adm-signout');
  if (soBtn) soBtn.addEventListener('click', signOut);
  var soAll = document.getElementById('adm-signout-all');
  if (soAll) soAll.addEventListener('click', signOutAll);
  var refBtn = document.getElementById('adm-refresh');
  if (refBtn) refBtn.addEventListener('click', function () { route(true); });
  window.addEventListener('hashchange', function () { if (!app.hidden) route(false); });
  if (api && api.onAuth) {
    api.onAuth(function (event) { if (event === 'SIGNED_OUT') { S.ctx = null; showGate('signin'); } });
  }

  /* ------------------------------------------------------------------
     Shell integration: title / breadcrumb / active nav item
     ------------------------------------------------------------------ */
  function setPageTitle(title, parentId) {
    var crumbs = [{ label: t('page_title'), href: '#dashboard' }];
    if (parentId && parentId !== 'dashboard') crumbs.push({ label: viewLabel(parentId), href: '#' + parentId });
    if (title !== t('page_title')) crumbs.push({ label: title });
    if (SH && typeof SH.setTitle === 'function') { try { SH.setTitle(title, crumbs); return; } catch (e) { /* helper optional */ } }
    document.title = title + ' | ' + t('doc_title_suffix');
  }
  function setNav(id) {
    // the transaction detail (#tx/<id>) belongs to the merged «المعاملات» item (the register) when it is there
    if (id === 'transactions' && nav && !nav.querySelector('[data-nav-id="transactions"]') && registerMerged()) id = 'register';
    if (SH && typeof SH.setActive === 'function') { try { SH.setActive(id); } catch (e) { /* helper optional */ } }
    if (!nav) return;
    Array.prototype.forEach.call(nav.querySelectorAll('[data-nav-id]'), function (a) {
      var on = a.getAttribute('data-nav-id') === id;
      a.classList.toggle('is-active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      // the active item's group opens (this view only; the stored open / closed choice is not changed)
      var g = on && a.closest ? a.closest('.adm-nav-group') : null;
      if (g && g.classList.contains('is-collapsed')) setNavGroupOpen(g, true);
    });
    // keep the active pill in view on narrow screens (the bar scrolls sideways)
    var cur = nav.querySelector('.adm-nav-link.is-active');
    if (cur && typeof cur.scrollIntoView === 'function' && nav.parentNode && nav.parentNode.scrollWidth > nav.parentNode.clientWidth) {
      try { cur.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* old browsers */ }
    }
  }

  /* ------------------------------------------------------------------
     Router: #view[?status=…]  |  #request/<id> #tx/<id> #client/<id> #import/<id>
     A ?query (from dashboard tiles) sets the view's server filters once,
     then the hash is normalised to #view.
     ------------------------------------------------------------------ */
  var DETAIL = { request: 'requests', tx: 'transactions', txv: 'transactions', client: 'clients', import: 'imports' };
  var ROUTE_FILTERS = { requests: ['status'], transactions: ['status', 'branchId'], messages: ['status'], imports: ['status'] };
  function parseHash() {
    var h = (location.hash || '').replace(/^#/, ''), q = '';
    var qi = h.indexOf('?');
    if (qi !== -1) { q = h.slice(qi + 1); h = h.slice(0, qi); }
    var parts = h.split('/');
    return { name: parts[0] || 'dashboard', id: parts[1] || null, query: q };
  }
  function applyQuery(name, q) {
    var keys = ROUTE_FILTERS[name];
    if (!q || !keys) return;
    var f = S.filters[name], seenStatus = false;
    q.split('&').forEach(function (pair) {
      var i = pair.indexOf('='), k, v;
      try { k = decodeURIComponent(i === -1 ? pair : pair.slice(0, i)); v = decodeURIComponent(i === -1 ? '' : pair.slice(i + 1)); } catch (e) { return; }
      if (keys.indexOf(k) === -1) return;
      if (k === 'branchId' && v && !UUID_RE.test(v)) return;
      // a status may be one internal stage or several (an owner step: ?status=a&status=b or ?status=a,b)
      if (k === 'status' && v && !/^[a-z_]{1,40}(,[a-z_]{1,40}){0,11}$/.test(v)) return;
      if (k === 'status' && v && seenStatus && f.status) { f.status = f.status + ',' + v; return; }
      if (k === 'status') seenStatus = true;
      f[k] = v;
    });
    f.search = ''; f.offset = 0;
    listState(name).page = 0; listState(name).q = '';
  }
  // legacy step 8: a filtered #transactions link (the dashboard tiles: ?status= / ?stage= / ?daftra_state= / ?attention=) opens the
  // transactions register (assets/js/rpt/register.js, #register) with the same query; plain #transactions keeps this list
  // Owner decision 2026-11-18: the old list and the register are one «المعاملات» item, so every #transactions (with or
  // without a query) opens the register when the user may open it; only a missing register module keeps the old list.
  // Review fix (2026-11-20): a plain #transactions (the side menu, the KPI tiles «المعاملات المفتوحة» / «مستندات», «عرض
  // الكل», an empty ?status=) opens the register UNFILTERED (reset=1, see rpt/register.js), never with the filters
  // last used there; a branch-only link keeps its branch. A real filter (?status=X…) replaces the filters anyway.
  function registerRedirect(r) {
    if (r.name !== 'transactions' || r.id || !registerMerged()) return null;
    var q = (r.query || '').split('&').filter(function (p) { return /^(status|stage|daftra_state|attention|branchId)=./.test(p); });
    if (!q.some(function (p) { return !/^branchId=/.test(p); })) q.unshift('reset=1');
    return q.join('&');
  }
  // the «back» link of a transaction: the register as the user left it (its filters kept), else the old list
  function txBackHref() { return registerMerged() ? '#register' : '#transactions'; }
  function route(keepDialog) {
    if (!keepDialog && dlg && dlg.open) closeDialog();
    var r = parseHash(), name = r.name, id = r.id;
    // the old «الأعضاء والدعوات» link: one team screen only (#members → #team)
    if (name === 'members') {
      try { history.replaceState(null, '', '#team'); } catch (e) { /* ignore */ }
      r = { name: 'team', id: null, query: '' }; name = 'team'; id = null;
    }
    var rq = registerRedirect(r);
    if (rq != null) {
      try { history.replaceState(null, '', '#register' + (rq ? '?' + rq : '')); } catch (e) { /* ignore */ }
      r = parseHash(); if (r.name !== 'register') r = { name: 'register', id: null, query: rq };
      name = r.name; id = null;
    }
    var parent = DETAIL[name] || name;
    var allowed = allowedViews().map(function (v) { return v.id; });
    if (allowed.indexOf(parent) === -1 || (DETAIL[name] && !(id && UUID_RE.test(id)))) { name = 'dashboard'; parent = 'dashboard'; id = null; }
    // G6a: a module view (#search?container_no=…, #reports/containers?overdue=true) owns its query: it stays in the
    // hash (back / reload keep the filters) and reaches the view as opsApi().query / hashQuery()
    else if (r.query && !ROUTE_FILTERS[name] && opsView(name)) { /* kept */ }
    else if (r.query) {
      applyQuery(name, r.query);
      try { history.replaceState(null, '', '#' + name); } catch (e) { /* ignore */ }
    }
    setNav(parent);
    if (parent === 'requests') refreshRequestsBadge();   // a request was just reviewed / converted / rejected
    setPageTitle(viewLabel(parent), null);
    var seq = ++S.renderSeq;
    runViewTeardown();   // the previous view's observers / timers (txTabs) stop before its nodes go
    view.setAttribute('aria-busy', 'true');
    view.innerHTML = loadingBox();
    if (!keepDialog) scrollToView();
    var fn = {
      dashboard: renderDashboard, requests: renderRequests, request: renderRequest, transactions: renderTransactions,
      tx: renderTx, clients: renderClients, client: renderClient, messages: renderMessages, imports: renderImports,
      import: renderImport, members: renderMembers, team: renderTeam,
      org: renderOrg, branches: renderBranches, audit: renderAudit, errors: renderErrors
    }[name];
    // G3 module views (#alerts, #schedule, …): the optional param is a short token, never markup
    if (!fn && opsView(name)) {
      var param = id && /^[A-Za-z0-9_.:@-]{1,80}$/.test(id) ? id : null;
      fn = function () { return renderOpsView(name, param); };
    }
    // a detail route whose module is not loaded (e.g. #txv without ops/tx-view.js): the dashboard, never a stuck spinner
    if (typeof fn !== 'function') { name = 'dashboard'; parent = 'dashboard'; id = null; setNav(parent); fn = renderDashboard; }
    Promise.resolve(fn(id)).then(function (html) {
      if (seq !== S.renderSeq) return;            // a newer navigation won
      if (html && html.nodeType) { view.textContent = ''; view.appendChild(html); }   // DOM views
      else view.innerHTML = html;
      view.removeAttribute('aria-busy');
      // detail views: the rendered heading (e.g. the reference) becomes the shell title
      var h = view.querySelector('.adm-title');
      if (DETAIL[name] && h) setPageTitle(h.textContent.trim(), parent);
    }, function (e) {
      if (seq !== S.renderSeq) return;
      view.removeAttribute('aria-busy');
      view.innerHTML = alertBox('danger', errText(e));
    });
  }
  // a view registers what must stop when it is replaced (MutationObservers, timers); route() runs them first
  var VIEW_TEARDOWN = [];
  function onViewTeardown(fn) { if (typeof fn === 'function') VIEW_TEARDOWN.push(fn); }
  function runViewTeardown() {
    var list = VIEW_TEARDOWN; VIEW_TEARDOWN = [];
    list.forEach(function (fn) { try { fn(); } catch (e) { /* one teardown failing does not keep the others */ } });
  }
  function rerender() { route(true); }   // keeps an open result dialog (e.g. a one-time token)
  function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
  // view header (original .adm-head): optional back link (to the parent list), title (trusted HTML), subtitle, actions
  function head(title, sub, actions, backHash) {
    var back = backHash ? '<a class="btn btn-sm btn-ghost adm-back" href="' + esc(backHash) + '">' + icon('back') + esc(tx2('back', T.common.back)) + '</a>' : '';
    return '<div class="adm-head">' +
      '<div class="adm-head-title">' + back +
      '<div><h2 class="adm-title">' + title + '</h2>' + (sub ? '<p class="text-sm text-muted">' + sub + '</p>' : '') + '</div></div>' +
      (actions ? '<div class="btn-group adm-head-actions">' + actions + '</div>' : '') + '</div>';
  }
  function card(title, body, actions, cls) {
    return '<div class="card card-flush adm-card' + (cls ? ' ' + cls : '') + '"><div class="card-header"><h3>' + title + '</h3>' +
      (actions ? '<div class="btn-group">' + actions + '</div>' : '') + '</div><div class="card-body">' + body + '</div></div>';
  }
  function table(headers, rows, cols) {
    return '<div class="table-wrap"><table class="table table-striped adm-table"><thead><tr>' +
      headers.map(function (h) { return '<th scope="col">' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      (rows.length ? rows.join('') : emptyRow(cols || headers.length)) + '</tbody></table></div>';
  }

  /* ------------------------------------------------------------------
     List views: toolbar (quick filter + server filters) → sortable,
     paginated .table. Built with DOM nodes (textContent only).
     cfg = { key, rows, total, error, columns:[{id,label,value(row),cell(row),num,desc}],
             href(row) | open(row), text(row), tools:[nodes], placeholder, empty,
             serverSearch (Enter searches every record on the server) }
     ------------------------------------------------------------------ */
  function listState(key) { return S.list[key] || (S.list[key] = { q: '', sort: null, dir: 1, page: 0 }); }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[\u064B-\u0652]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي'); }
  function cmp(a, b) {
    var an = a == null || a === '', bn = b == null || b === '';
    if (an || bn) return an && bn ? 0 : (an ? 1 : -1);          // empty values last
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), isEn() ? 'en' : 'ar', { numeric: true, sensitivity: 'base' });
  }
  function cellKids(v) { return v == null || v === '' ? T.common.none : v; }
  function listView(cfg) {
    var st = listState(cfg.key), f = S.filters[cfg.key] || {};
    var rows = cfg.rows || [];
    var root = el('div', { class: 'card card-flush adm-list-card' });

    // toolbar: quick filter · server filters · count
    var qIn = el('input', { class: 'form-control', type: 'search', value: st.q, maxlength: 60,
      placeholder: cfg.placeholder || t('quick_filter'), 'aria-label': t('quick_filter'), autocomplete: 'off', enterkeyhint: 'search' });
    var countEl = el('span', { class: 'toolbar-count', 'aria-live': 'polite' });
    root.appendChild(el('div', { class: 'toolbar adm-toolbar', role: 'search' }, [
      el('div', { class: 'toolbar-search' }, [svgIcon('search'), qIn]),
      cfg.tools && cfg.tools.length ? el('div', { class: 'toolbar-filters' }, cfg.tools) : null,
      el('div', { class: 'toolbar-actions' }, countEl)
    ]));
    if (cfg.serverSearch && f.search) {
      root.appendChild(el('div', { class: 'adm-chips-row' }, el('span', { class: 'badge badge-blue adm-chip' }, [
        el('span', { text: t('server_search_chip', { q: f.search }) }),
        el('button', { class: 'adm-chip-x', type: 'button', 'aria-label': t('clear_search'), title: t('clear_search'),
          onclick: function () { f.search = ''; f.offset = 0; st.page = 0; rerender(); } }, svgIcon('x'))
      ])));
    }
    if (cfg.error) { root.appendChild(el('div', { class: 'adm-list-error' }, dAlert('danger', errText(cfg.error)))); return root; }
    // server window: more than WINDOW matching rows → newer / next window (re-query with offset ± WINDOW)
    var off = f.offset || 0;
    if (cfg.total != null && (off > 0 || cfg.total > off + rows.length)) {
      var shift = function (d) { f.offset = Math.max(0, off + d * WINDOW); st.page = 0; st.q = ''; rerender(); };
      root.appendChild(el('div', { class: 'adm-window-note' }, [
        el('span', { class: 'adm-window-text', text: t('list_window', { from: fmtCount(rows.length ? off + 1 : 0), to: fmtCount(off + rows.length), total: fmtCount(cfg.total) }) }),
        el('div', { class: 'adm-window-btns' }, [
          dBtn(t('window_prev', { n: WINDOW }), 'btn-secondary', function () { shift(-1); }, { disabled: off <= 0, 'data-window': 'prev' }),
          dBtn(t('window_next', { n: WINDOW }), 'btn-secondary', function () { shift(1); }, { disabled: off + rows.length >= cfg.total, 'data-window': 'next' })
        ])
      ]));
    }

    // table
    var cols = cfg.columns;
    var ths = cols.map(function (c) {
      var th = el('th', { scope: 'col', class: c.num ? 'num' : null });
      if (c.value) {
        var b = el('button', { class: 'th-sort', type: 'button', text: c.label });
        b.addEventListener('click', function () {
          if (st.sort === c.id) st.dir = -st.dir; else { st.sort = c.id; st.dir = c.desc ? -1 : 1; }
          st.page = 0; paint();
        });
        th.appendChild(b);
      } else th.textContent = c.label;
      th._col = c;
      return th;
    });
    var tbody = el('tbody');
    var wrap = el('div', { class: 'table-wrap adm-table-wrap' },
      el('table', { class: 'table table-striped adm-table' }, [el('thead', null, el('tr', null, ths)), tbody]));
    root.appendChild(wrap);
    var foot = el('div', { class: 'adm-pager adm-list-foot' });
    root.appendChild(foot);

    function filtered() {
      var q = norm(st.q.trim());
      var list = !q ? rows.slice() : rows.filter(function (r) { return norm(cfg.text(r)).indexOf(q) !== -1; });
      var col = cols.filter(function (c) { return c.id === st.sort; })[0];
      if (col && col.value) list.sort(function (a, b) { return st.dir * cmp(col.value(a), col.value(b)); });
      return list;
    }
    function paint() {
      var list = filtered(), pages = Math.max(1, Math.ceil(list.length / PAGE));
      if (st.page >= pages) st.page = pages - 1;
      if (st.page < 0) st.page = 0;
      var from = st.page * PAGE, slice = list.slice(from, from + PAGE);
      ths.forEach(function (th) {
        if (!th._col.value) return;
        th.setAttribute('aria-sort', th._col.id === st.sort ? (st.dir > 0 ? 'ascending' : 'descending') : 'none');
      });
      tbody.textContent = '';
      if (!slice.length) {
        tbody.appendChild(el('tr', { class: 'adm-empty-row' }, el('td', { colspan: cols.length, class: 'adm-empty' },
          emptyState(st.q ? 'search' : 'inbox', st.q ? t('no_match', { q: st.q.trim() }) : (cfg.empty || T.common.empty),
            st.q ? dBtn(t('clear_filter'), 'btn-secondary', function () { st.q = ''; qIn.value = ''; st.page = 0; paint(); qIn.focus(); }) : null))));
      }
      slice.forEach(function (r) {
        var href = cfg.href ? cfg.href(r) : null;
        var tr = el('tr', { class: (href || cfg.open) ? 'is-clickable' : null });
        if (cfg.rowClass) { var rc = cfg.rowClass(r); if (rc) tr.classList.add(rc); }
        cols.forEach(function (c) { tr.appendChild(el('td', { class: c.num ? 'num' : (c.desc || c.nowrap ? 'is-nowrap' : null) }, cellKids(c.cell(r)))); });
        if (href || cfg.open) {
          tr.addEventListener('click', function (e) {
            if (e.target.closest('a, button, input, select, label, textarea')) return;
            if (window.getSelection && String(window.getSelection()).length) return;   // selecting text, not opening
            if (href) location.hash = href; else cfg.open(r);
          });
        }
        tbody.appendChild(tr);
      });
      countEl.textContent = st.q ? t('count_filtered', { n: fmtCount(list.length), total: fmtCount(rows.length) }) : t('count_rows', { n: fmtCount(rows.length) });
      foot.textContent = '';
      foot.hidden = list.length <= PAGE;
      if (list.length > PAGE) {
        append(foot, [
          el('span', { class: 'adm-pager-info text-xs text-muted num', text: t('pager_range', { from: from + 1, to: Math.min(from + PAGE, list.length), total: list.length }) }),
          el('div', { class: 'btn-group adm-pager-btns' }, [
            dBtn(t('prev'), 'btn-ghost', function () { st.page--; paint(); toTop(); }, { disabled: st.page <= 0 }),
            el('span', { class: 'adm-pager-page text-xs text-muted num', text: t('pager_page', { p: st.page + 1, n: pages }) }),
            dBtn(t('next'), 'btn-ghost', function () { st.page++; paint(); toTop(); }, { disabled: st.page >= pages - 1 })
          ])
        ]);
      }
    }
    function toTop() {
      wrap.scrollTop = 0;
      var r = root.getBoundingClientRect();
      if (r.top < 0) { try { root.scrollIntoView({ block: 'start' }); } catch (e) { /* old browsers */ } }
    }
    qIn.addEventListener('input', function () { st.q = qIn.value.slice(0, 60); st.page = 0; paint(); });
    qIn.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && qIn.value) { e.preventDefault(); e.stopPropagation(); qIn.value = ''; st.q = ''; st.page = 0; paint(); }
      // Enter: search every record on the server (the window may not hold them all)
      if (e.key === 'Enter' && cfg.serverSearch) { e.preventDefault(); f.search = qIn.value.trim().slice(0, 60); f.offset = 0; st.q = ''; st.page = 0; rerender(); }
    });
    if (cfg.serverSearch) qIn.title = t('enter_server_search');
    paint();
    return root;
  }
  // .empty-state block (icon, text, optional action)
  function emptyState(ico, text, action) {
    return el('div', { class: 'empty-state is-compact' }, [el('div', { class: 'empty-state-icon', 'aria-hidden': 'true' }, svgIcon(ico)), el('p', { text: text }),
      action ? el('div', { class: 'empty-state-actions' }, action) : null]);
  }
  // toolbar <select> bound to a server filter of S.filters[key]
  function filterSelect(key, name, label, options) {
    var s = el('select', { class: 'form-control adm-select', 'aria-label': label, title: label },
      options.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
    s.value = S.filters[key][name] || '';
    s.addEventListener('change', function () { S.filters[key][name] = s.value; S.filters[key].offset = 0; listState(key).page = 0; rerender(); });
    return s;
  }
  function statusOptions(domain, allLabel) {
    var keys = ORDER[domain] || Object.keys(LABELS[domain] || {});
    return [['', allLabel || t('all_statuses')]].concat(keys.map(function (k) { return [k, lbl(domain, k)]; }));
  }
  function refCell(text, href) { return text ? el('a', { class: 'adm-ref', href: href }, el('bdi', { dir: 'ltr', text: text })) : T.common.none; }
  function twoLine(main, sub, subLtr) {
    return [el('span', { class: 'cell-main', text: main || T.common.none }), sub ? el('span', { class: 'cell-sub', dir: subLtr ? 'ltr' : null, text: sub }) : null];
  }
  function ts(v) { var d = v ? new Date(v) : null; return d && !isNaN(d) ? d.getTime() : null; }

  /* ------------------------------------------------------------------
     Dashboard — MarsaApi.dashboardStats(orgId) (counts only; falls back
     to per-count queries when it is missing or incomplete)
     ------------------------------------------------------------------ */
  function nOr(v) { return typeof v === 'number' && isFinite(v) ? v : (v != null && v !== '' && !isNaN(+v) && typeof v !== 'boolean' && typeof v !== 'object' ? +v : null); }
  function dig(o, paths) {
    for (var i = 0; i < paths.length; i++) {
      var v = o, p = paths[i].split('.');
      for (var j = 0; j < p.length && v != null; j++) v = v[p[j]];
      if (v != null) return v;
    }
    return null;
  }
  // {code: n} from a map, a {by_status} wrapper or a [{code|status, count|n}] list
  function countMap(v) {
    if (!v || typeof v !== 'object') return null;
    var out = {}, any = false;
    if (Array.isArray(v)) {
      v.forEach(function (x) { var k = x && (x.code || x.status || x.key), n = x && nOr(x.count != null ? x.count : x.n); if (k && n != null) { out[k] = n; any = true; } });
      return any ? out : null;
    }
    if (v.by_status || v.byStatus || v.by_operational_status) return countMap(v.by_status || v.byStatus || v.by_operational_status);
    Object.keys(v).forEach(function (k) { var n = nOr(v[k]); if (n != null) { out[k] = n; any = true; } });
    return any ? out : null;
  }
  function normStats(d) {
    if (!d || typeof d !== 'object') return {};
    return {
      req: countMap(dig(d, ['requests_by_status', 'requests.by_status', 'requests', 'request_status'])),
      tx: countMap(dig(d, ['transactions_by_status', 'transactions.by_status', 'transactions.by_operational_status', 'transactions', 'operational_status'])),
      overdue: nOr(dig(d, ['containers.overdue', 'containers_overdue', 'containers.return_overdue'])),
      due3: nOr(dig(d, ['containers.due_3d', 'containers.due3', 'containers.due_soon', 'containers.due_in_3_days', 'containers_due_3d', 'containers_due_soon', 'containers_due3'])),
      pending: nOr(dig(d, ['containers.pending', 'containers.pending_return', 'containers_pending', 'containers_pending_return'])),
      evidence: nOr(dig(d, ['containers.evidence_submitted', 'containers_evidence_submitted'])),
      docs: nOr(dig(d, ['documents.unreviewed', 'documents_unreviewed', 'docs_unreviewed', 'documents.unreviewed_count']))
    };
  }
  function cnt(table, build) { return L.count(table, build).then(function (r) { return r.error ? null : r.data; }); }
  function fillStats(st) {
    var jobs = [], ops = canAny(R.opsWriter);
    var openRet = ['pending', 'evidence_submitted', 'disputed'];
    function need(k, p) { if (st[k] == null) jobs.push(p.then(function (v) { st[k] = v; })); }
    function needMap(k, table, col, codes) {
      if (st[k]) return;
      var m = st[k] = {};
      codes.forEach(function (c) { jobs.push(cnt(table, function (q) { return q.eq(col, c); }).then(function (v) { if (v != null) m[c] = v; })); });
    }
    if (ops) needMap('req', 'service_requests', 'status', ['new', 'under_review']);
    needMap('tx', 'transactions', 'operational_status', ORDER.operational_status);
    need('overdue', cnt('containers', function (q) { return q.in('return_status', openRet).lt('return_deadline', todayISO(0)); }));
    need('due3', cnt('containers', function (q) { return q.in('return_status', openRet).gte('return_deadline', todayISO(0)).lte('return_deadline', todayISO(3)); }));
    need('evidence', cnt('containers', function (q) { return q.eq('return_status', 'evidence_submitted'); }));
    // 20261128000100: extension requests sent to the shipping agent and not answered yet (RLS: the caller's branches)
    need('rxSent', cnt('return_extension_requests', function (q) { return q.eq('status', 'sent'); }));
    need('docs', cnt('documents', function (q) { return q.eq('classification_status', 'unreviewed').is('voided_at', null); }));
    if (canAny(R.contact)) jobs.push(api.listContactMessages({ orgId: S.orgId, status: 'new', limit: 1 }).then(function (r) { st.msgNew = r.error ? null : r.count; }));
    if (ops) jobs.push(cnt('import_batches', function (q) { return q.eq('status', 'draft'); }).then(function (v) { st.impDraft = v; }));
    return Promise.all(jobs).then(function () { return st; });
  }
  function daysFrom(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); if (!m) return null;
    var d = new Date(+m[1], m[2] - 1, +m[3]), n = new Date(); n = new Date(n.getFullYear(), n.getMonth(), n.getDate());
    return Math.round((d - n) / 86400000);
  }
  function dueText(iso) {
    var n = daysFrom(iso);
    if (n == null) return '';
    if (n < 0) return t('overdue_by', { n: -n });
    if (n === 0) return t('due_today');
    return t('due_in', { n: n });
  }
  function fmtCount(v) {
    if (v == null) return T.common.none;
    var I = window.MarsaI18n;
    if (I && typeof I.fmtNumber === 'function') { try { return I.fmtNumber(v); } catch (e) { /* plain */ } }
    return String(v);
  }
  function kpiNode(o) {
    // o: {label, value, foot, href, icon, tone, alert}: the original stat tile (.card-stat.adm-tile);
    // a danger / warning tone with a non-zero value tints the tile (.adm-tile-danger / -warning)
    var tint = (o.tone === 'danger' || o.tone === 'warning') && o.value ? ' adm-tile-' + o.tone : '';
    return el('a', { class: 'card card-stat adm-tile' + tint, href: o.href }, [
      el('span', { class: 'stat-value num', text: fmtCount(o.value) }),
      el('span', { class: 'stat-label', text: o.label }),
      o.foot ? el('span', { class: 'adm-tile-foot text-xs text-muted', text: o.foot }) : null
    ]);
  }
  function miniList(items, emptyText) {
    if (!items.length) return emptyState('inbox', emptyText || T.common.empty);
    return el('ul', { class: 'adm-mini' }, items.map(function (it) {
      return el('li', null, el('a', { class: 'adm-mini-row', href: it.href }, [
        el('span', { class: 'adm-mini-main' }, [el('span', { class: 'adm-mini-title' }, it.title), it.sub ? el('span', { class: 'adm-mini-sub', text: it.sub }) : null]),
        it.side ? el('span', { class: 'adm-mini-side' }, it.side) : null
      ]));
    }));
  }
  function eventText(e) {
    var p = e.payload || {}, arrow = isEn() ? ' → ' : ' ← ', s = lbl('event_type', e.event_type);
    if (e.event_type === 'operational_status') s += ': ' + lbl('operational_status', e.from_status) + arrow + lbl('operational_status', e.to_status);
    else if (e.event_type === 'financial_status') s += ': ' + lbl('financial_status', e.from_status) + arrow + lbl('financial_status', e.to_status);
    else if (e.event_type === 'container_return') s += (p.container_no ? ' ' + p.container_no : '') + ': ' + lbl('container_return_status', e.to_status);
    else if (e.event_type === 'finance' && p.op) s += ': ' + lbl('fin_event_op', p.op);
    else if (e.event_type === 'billing' && p.op) s += ': ' + lbl('bill_event_op', p.op);
    else if (e.event_type === 'message' && p.op) s += ': ' + lbl('msg_event_op', p.op);
    // an event written by the archive entry (back-dated): tagged «أرشيف»
    if (p.source === 'archive') s += ' · ' + t('ev_archive');
    return s;
  }
  // G3 KPI counts: alerts by severity (status open / acknowledged) and today's appointments (not cancelled /
  // rescheduled away). null for a part whose read failed (e.g. G3 migrations not applied yet).
  function opsDashCounts(ar, pr) {
    var out = { alerts: null, appts: null };
    if (ar && !ar.error && ar.counts) {   // server counts (open + acknowledged), not limited by the page size
      out.alerts = { critical: +ar.counts.critical || 0, warning: +ar.counts.warning || 0, info: +ar.counts.info || 0 };
    } else if (ar && !ar.error) {
      out.alerts = { critical: 0, warning: 0, info: 0 };
      rowsOf(ar.data).forEach(function (a) {
        if (!a || a.status === 'resolved') return;
        if (out.alerts[a.severity] != null) out.alerts[a.severity]++;
      });
    }
    if (pr && !pr.error) {
      out.appts = { total: 0, confirmed: 0, requested: 0 };
      rowsOf(pr.data).forEach(function (x) {
        if (!x || x.status === 'cancelled' || x.status === 'rescheduled') return;
        out.appts.total++;
        if (x.status === 'confirmed') out.appts.confirmed++;
        if (x.status === 'requested') out.appts.requested++;
      });
    }
    return out;
  }
  /* ------------------------------------------------------------------
     G6a role dashboards (docs/online/G6A_SPEC.md §3.4, G6a-4): #dashboard keeps the overview below and
     adds role tabs rendered by window.MarsaDash (assets/js/rpt/dashboards.js) from dash_ops /
     dash_finance / dash_management. Routes #dashboard, #dashboard/overview|ops|finance|management;
     an unknown or forbidden tab → the default tab. Without MarsaDash the overview still works.
     ------------------------------------------------------------------ */
  var DASH_FALLBACK = {
    ar: { tabs_label: 'أقسام لوحة التحكم', tab_today: 'مهامي اليوم', tab_overview: 'نظرة عامة', tab_ops: 'التشغيل', tab_finance: 'المالية', tab_management: 'الإدارة' },
    en: { tabs_label: 'Dashboard sections', tab_today: 'My day', tab_overview: 'Overview', tab_ops: 'Operations', tab_finance: 'Finance', tab_management: 'Management' }
  };
  function dashT(k, vars) {
    var I = window.MarsaI18n, key = 'dash.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s && s !== key) return s; }
    return (DASH_FALLBACK[isEn() ? 'en' : 'ar'] || {})[k] || DASH_FALLBACK.ar[k] || k;
  }
  function dashModule() { var D = window.MarsaDash; return D && typeof D.render === 'function' ? D : null; }
  function dashTabs() {
    var tabs = ['today', 'overview', 'ops'];   // owner 2026-11-23 (ق5): «مهامي اليوم» first, for every staff member
    if (canAny(R.finRead)) tabs.push('finance');
    if (canAny(R.mgmt)) tabs.push('management');
    return tabs;
  }
  function dashDefaultTab() {
    return 'today';   // owner 2026-11-23: every staff member opens on «مهامي اليوم» (the role tabs stay, one click away)
  }
  function dashDefaultTabOld() {   // the role default before «مهامي اليوم» (kept)
    if (!dashModule()) return 'overview';
    if (canAny(R.mgmt)) return 'management';
    if (canAny(['accountant', 'accounts_manager'])) return 'finance';
    return 'ops';
  }
  function dashTabStrip(active, tabs) {
    return el('div', { class: 'tab-list dash-tabs', role: 'tablist', 'aria-label': dashT('tabs_label') }, tabs.map(function (id) {
      var b = el('button', { class: 'tab', type: 'button', role: 'tab', id: 'dash-tab-' + id, 'data-dash-tab': id,
        'aria-selected': String(id === active), 'aria-controls': 'dash-panel', text: dashT('tab_' + id) });
      b.addEventListener('click', function () { if (id !== active) go('#dashboard/' + id); });
      return b;
    }));
  }
  function renderDashboard(param) {
    var tabs = dashTabs();
    var tab = param && tabs.indexOf(param) !== -1 ? param : dashDefaultTab();
    var strip = dashTabStrip(tab, tabs);
    if (tab === 'today') return renderToday(strip);
    if (tab === 'overview') return renderOverview(strip);
    var out = frag(dHead(viewLabel('dashboard'), t('dash_sub')));
    out.appendChild(strip);
    var root = el('div', { class: 'dash-view', id: 'dash-panel', role: 'tabpanel', 'aria-labelledby': 'dash-tab-' + tab, 'data-dash-tab': tab });
    out.appendChild(root);
    var D = dashModule();
    var missing = function () { root.appendChild(dAlert('warning', opsT('ops.api_missing', { fn: 'MarsaDash' }, t('api_missing', { fn: 'MarsaDash' })))); };
    if (!D) { missing(); return out; }
    try {
      var p = D.render(root, tab, opsApi());
      if (p && typeof p.then === 'function') p.then(null, function (e) { root.appendChild(dAlert('danger', errText(e))); });
    } catch (e) { root.appendChild(dAlert('danger', errText(e))); }
    return out;
  }
  function opsT(key, vars, fallback) {
    var I = window.MarsaI18n;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s && s !== key) return s; }
    return fallback;
  }
  /* ------------------------------------------------------------------
     «مهامي اليوم» (owner 2026-11-23, suggestion ق5; picture docs/owner/designs/staff-panel-mockup.html): what needs
     this employee's work today — one main action, four counts (late / to review / today's appointments / containers
     not returned), the open alerts with the action they need, today's appointments, the latest open transactions.
     Everything comes from the existing reads (RLS: only what the caller may see, by branch and role); a failed read
     shows its own message and the rest of the page still works. Colours carry meaning only, always with a word.
     ------------------------------------------------------------------ */
  function todayChip(tone, text) {
    var ic = tone === 'ok' ? 'check' : (tone === 'bad' ? 'alert' : 'clock');
    return el('span', { class: 'tdy-chip tdy-' + tone }, [svgIcon(ic), text]);
  }
  function todayTime(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '—';
    var h = d.getHours(), m = d.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  function renderToday(strip) {
    var ops = canAny(R.opsWriter);
    var statsP = typeof (api && api.dashboardStats) === 'function' ? call('dashboardStats', S.orgId) : Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE' } });
    return Promise.all([
      statsP.then(function (r) { return fillStats(r.error ? {} : normStats(r.data)); }),
      call('listAlerts', { orgId: S.orgId, limit: 50 }),
      call('listAppointments', { orgId: S.orgId, from: todayISO(0) + 'T00:00:00', to: todayISO(1) + 'T00:00:00' }),
      api.listTransactions({ orgId: S.orgId, cancelled: 'exclude', limit: 30 })
    ]).then(function (res) {
      var st = res[0], ar = res[1], pr = res[2], tr = res[3];
      var g3 = opsDashCounts(ar, pr);
      var out = frag();
      var p = (S.ctx && S.ctx.profile) || {};
      var hour = new Date().getHours();
      var hello = t(hour < 12 ? 'tdy_morning' : 'tdy_evening') + (p.full_name ? t('tdy_name_sep') + p.full_name : '');
      var actions = [];
      if (ops) {
        actions.push(el('a', { class: 'btn btn-ghost', href: '#requests', text: t('tdy_requests') }));
        // owner decision 2026-12-14: ONE «معاملة جديدة» → the جارية / منتهية question (newTxAsk).
        // مخفي بقرار المالك 2026-12-14: «الطريقة القديمة (بالقراءة)» (ocr.html#new-tx) and the «الوارد اليوم» button
        if (canNewTx()) actions.push(dBtn([svgIcon('plus'), t('tdy_new')], 'btn-primary', function () { newTxAsk(); }, { class: 'btn btn-primary', 'data-act': 'new-tx' }));
      }
      out.appendChild(el('div', { class: 'tdy-head' }, [
        el('div', null, [el('h1', { class: 'tdy-title', text: t('tdy_title') }), el('p', { class: 'tdy-sub', text: hello + t('tdy_sub_sep') + t('tdy_sub') })]),
        actions.length ? el('div', { class: 'tdy-actions' }, actions) : null
      ]));
      if (strip) out.appendChild(strip);

      // four counts (a count that could not be read shows «—», never 0)
      var late = g3.alerts ? g3.alerts.critical : null, review = st.docs, appts = g3.appts ? g3.appts.total : null;
      var tile = function (o) {
        return el('a', { class: 'tdy-tile tdy-tile-' + o.tone, href: o.href }, [
          el('span', { class: 'tdy-tile-lbl' }, [el('span', { class: 'tdy-dot', 'aria-hidden': 'true' }), o.label]),
          el('span', { class: 'tdy-tile-val num', text: fmtCount(o.value) }),
          el('span', { class: 'tdy-tile-sub', text: o.sub })
        ]);
      };
      out.appendChild(el('div', { class: 'tdy-tiles' }, [
        // each tile opens the list behind its number (UI/UX quick win): the critical alerts, the overdue-return alerts
        tile({ tone: late ? 'bad' : 'calm', label: t('tdy_late'), value: late, href: '#alerts?severity=critical', sub: t('tdy_late_sub') }),
        tile({ tone: review ? 'warn' : 'calm', label: t('tdy_review'), value: review, href: '#transactions', sub: t('tdy_review_sub') }),
        tile({ tone: 'acc', label: t('tdy_appts'), value: appts, href: '#schedule', sub: g3.appts ? t('tdy_appts_sub', { c: fmtCount(g3.appts.confirmed), r: fmtCount(g3.appts.requested) }) : t('kpi_unavailable') }),
        tile({ tone: st.overdue ? 'bad' : 'acc', label: t('tdy_returns'), value: st.overdue, href: '#alerts?kind=empty_return_overdue', sub: st.due3 != null ? t('tdy_returns_sub', { n: fmtCount(st.due3) }) : '' })
      ]));

      // the open alerts, the most urgent first, each with the action it needs
      var SEV = { critical: 0, warning: 1, info: 2 };
      var alerts = ar && !ar.error ? rowsOf(ar.data).filter(function (x) { return x && x.status !== 'resolved'; })
        .sort(function (x, y) { return (SEV[x.severity] == null ? 3 : SEV[x.severity]) - (SEV[y.severity] == null ? 3 : SEV[y.severity]); }).slice(0, 6) : [];
      var alertBody = ar && ar.error ? dAlert('danger', errText(ar.error)) : (!alerts.length ? emptyState('check', t('tdy_no_alerts')) : el('ul', { class: 'tdy-list' }, alerts.map(function (x) {
        var tone = x.severity === 'critical' ? 'bad' : (x.severity === 'warning' ? 'warn' : 'info');
        var title = (isEn() && x.title_en) || x.title_ar || x.title_en || x.kind || '';
        var ref = x.transaction_ref || x.ref;
        // one severity name on every screen (the alerts page's «حرج / تحذير / معلومة»); the action names what it opens
        // («أكمل المستندات», «راجع الموعد»…) and lands on that section of the transaction (MarsaOps.alertTarget)
        var go = typeof OPS.alertTarget === 'function' ? OPS.alertTarget(x) : null;
        var goText = go ? opsT('ops.' + go.label, null, t('tdy_open')) : t('tdy_open');
        var goA = el('a', { class: 'tdy-go', href: x.transaction_id ? '#txv/' + x.transaction_id : '#alerts', text: goText, 'aria-label': goText + ' — ' + title });
        if (go) goA.addEventListener('click', function () { OPS.pendingFocus = go.section ? { tx: go.tx, section: go.section } : null; });
        return el('li', null, [
          todayChip(tone, opsT('ops.severity_' + x.severity, null, t('tdy_sev_' + tone))),
          el('div', { class: 'tdy-what' }, [el('b', { text: title }), ref ? el('small', null, [el('bdi', { dir: 'ltr', class: 'num', text: ref })]) : null]),
          goA
        ]);
      })));
      // today's appointments
      var apptRows = pr && !pr.error ? rowsOf(pr.data).filter(function (x) { return x && x.status !== 'cancelled' && x.status !== 'rescheduled'; }).slice(0, 8) : [];
      var apptBody = pr && pr.error ? dAlert('danger', errText(pr.error)) : (!apptRows.length ? emptyState('calendar', t('tdy_no_appts')) : el('ul', { class: 'tdy-list' }, apptRows.map(function (x) {
        var tone = x.status === 'confirmed' || x.status === 'completed' ? 'ok' : (x.status === 'missed' ? 'bad' : 'warn');
        var ctr = x.containers && x.containers.container_no, ref = x.transactions && x.transactions.ref;
        var st4 = ['requested', 'confirmed', 'completed', 'missed'].indexOf(x.status) >= 0 ? x.status : 'requested';
        var goText = opsT('ops.al_go_appt', null, t('tdy_open'));
        var goA = x.transaction_id ? el('a', { class: 'tdy-go', href: '#txv/' + x.transaction_id, text: goText, 'aria-label': goText + (ref ? ' — ' + ref : '') }) : null;
        if (goA) goA.addEventListener('click', function () { OPS.pendingFocus = { tx: x.transaction_id, section: 'appointments' }; });
        return el('li', null, [
          el('span', { class: 'tdy-time num', dir: 'ltr', text: todayTime(x.appointment_at) }),
          el('div', { class: 'tdy-what' }, [el('b', null, [ctr ? el('bdi', { dir: 'ltr', class: 'num', text: ctr }) : t('tdy_appt')]),
            ref ? el('small', null, [el('bdi', { dir: 'ltr', class: 'num', text: ref })]) : null]),
          todayChip(tone, opsT('ops.appt_status_' + st4, null, t('tdy_appt_' + st4))),   // the schedule's names
          goA
        ]);
      })));
      out.appendChild(el('div', { class: 'tdy-cols' }, [
        dCard(t('tdy_alerts'), alertBody, [el('a', { class: 'btn btn-sm btn-ghost', href: '#alerts', text: t('see_all') })]),
        dCard(t('tdy_appts_title'), apptBody, [el('a', { class: 'btn btn-sm btn-ghost', href: '#schedule', text: t('tdy_schedule') })])
      ]));

      // the latest open transactions (the office's, as the caller may see them); operationally finished ones
      // (complete / billing / billed / collection / closed) are not today's work
      var TDY_DONE = { operationally_complete: 1, under_billing: 1, billed: 1, collection: 1, closed: 1 };
      var txRows = tr && !tr.error ? rowsOf(tr.data).filter(function (x) { return x && !TDY_DONE[x.operational_status]; }).slice(0, 8) : [];
      // one stage list (owner review 2026-11-26): the stage column shows the owner step of each transaction's stage set
      // (settings, per transaction kind; MarsaApi.txStageSteps), the internal stage stays in the tooltip
      var stepsP = txRows.length && typeof api.txStageSteps === 'function' ? api.txStageSteps(txRows) : Promise.resolve({ data: {} });
      return stepsP.then(function (sr) {
        var SM = (sr && sr.data) || {};
        var stageCell = function (x) {
          var ST = api.stages, p = ST && typeof ST.position === 'function' ? ST.position(SM[x.id] || null, x) : null;
          var internal = lbl('operational_status', x.operational_status);
          return el('span', { class: 'tdy-chip tdy-stage', 'data-step': p && p.step ? p.step.code : null, title: p && p.step ? internal : null,
            text: p && p.step ? ST.label(p.step) : internal });
        };
        var txBody = tr && tr.error ? dAlert('danger', errText(tr.error)) : (!txRows.length ? emptyState('layers', t('tdy_no_tx')) : el('div', { class: 'tdy-table-wrap' }, el('table', { class: 'tdy-table' }, [
          el('thead', null, el('tr', null, [t('col_ref'), t('tdy_col_client'), t('tdy_col_bl'), t('col_port'), t('tdy_col_stage')].map(function (h) { return el('th', { scope: 'col', text: h }); }))),
          el('tbody', null, txRows.map(function (x) {
            return el('tr', null, [
              el('td', { class: 'tdy-nowrap' }, [el('a', { href: '#txv/' + x.id }, el('bdi', { dir: 'ltr', class: 'num', text: x.ref || '' })),
                x.is_draft && !x.cancelled_at ? [' ', draftNode()] : null]),   // a draft is marked as on the register
              el('td', { text: (x.clients && x.clients.name_ar) || '—' }),
              el('td', { class: 'tdy-nowrap' }, x.bl_number ? el('bdi', { dir: 'ltr', class: 'num', text: x.bl_number }) : '—'),
              el('td', { class: 'tdy-nowrap', dir: 'ltr', text: x.port_code || '—' }),
              el('td', null, stageCell(x))
            ]);
          }))
        ])));
        out.appendChild(dCard(t('tdy_tx'), txBody, [el('a', { class: 'btn btn-sm btn-ghost', href: '#register', text: t('tdy_all_tx') })]));
        return out;
      });
    });
  }

  function renderOverview(strip) {
    var ops = canAny(R.opsWriter);
    var statsP = typeof (api && api.dashboardStats) === 'function' ? call('dashboardStats', S.orgId) : Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE' } });
    var listsP = Promise.all([
      ops ? api.listRequests({ orgId: S.orgId, limit: 6 }) : Promise.resolve({ data: [] }),
      L.containersNext(6), L.recentEvents(8),
      // G3: open alerts (acknowledged ones stay open) and today's port appointments
      call('listAlerts', { orgId: S.orgId }),
      call('listAppointments', { orgId: S.orgId, from: todayISO(0) + 'T00:00:00', to: todayISO(1) + 'T00:00:00' })
    ]);
    return Promise.all([statsP.then(function (r) { return fillStats(r.error ? {} : normStats(r.data)); }), listsP]).then(function (res) {
      var st = res[0], rr = res[1][0], cc = res[1][1], ee = res[1][2];
      var g3 = opsDashCounts(res[1][3], res[1][4]);
      return L.profiles((ee.data || []).map(function (e) { return e.actor; })).then(function () {
        var out = frag(dHead(viewLabel('dashboard'), t('dash_sub')));
        if (strip) out.appendChild(strip);
        var tx = st.tx || {}, txTotal = 0, txOpen = 0;
        ORDER.operational_status.forEach(function (c) { var n = tx[c] || 0; txTotal += n; if (c !== 'closed') txOpen += n; });

        // KPI row
        var kpis = [];
        if (ops) kpis.push({ label: t('kpi_req_new'), value: st.req ? (st.req.new || 0) : null, icon: 'inbox', href: '#requests?status=new',
          foot: st.req && st.req.under_review != null ? t('kpi_req_hint', { n: fmtCount(st.req.under_review) }) : null, tone: st.req && st.req.new ? 'info' : null });
        else kpis.push({ label: t('kpi_evidence'), value: st.evidence, icon: 'file', href: '#transactions?status=', foot: t('kpi_evidence_hint'), tone: st.evidence ? 'warning' : null, alert: !!st.evidence });
        kpis.push({ label: t('kpi_tx_open'), value: st.tx ? txOpen : null, icon: 'layers', href: '#transactions', foot: st.tx ? t('kpi_tx_hint', { n: fmtCount(txTotal) }) : null, tone: 'brand' });
        kpis.push({ label: t('kpi_ctr_overdue'), value: st.overdue, icon: 'clock', href: '#alerts?kind=empty_return_overdue',
          foot: st.due3 != null ? t('kpi_ctr_due3', { n: fmtCount(st.due3) }) : null, tone: st.overdue ? 'danger' : (st.due3 ? 'warning' : null), alert: !!st.overdue });
        kpis.push({ label: t('kpi_docs'), value: st.docs, icon: 'file', href: '#transactions', foot: t('kpi_docs_hint'), tone: st.docs ? 'warning' : null, alert: !!st.docs });
        kpis.push({ label: t('kpi_alerts'), value: g3.alerts ? g3.alerts.critical : null, icon: 'alert', href: '#alerts?severity=critical',
          foot: g3.alerts ? t('kpi_alerts_hint', { w: fmtCount(g3.alerts.warning), i: fmtCount(g3.alerts.info) }) : t('kpi_unavailable'),
          tone: g3.alerts ? (g3.alerts.critical ? 'danger' : (g3.alerts.warning ? 'warning' : null)) : null, alert: !!(g3.alerts && g3.alerts.critical) });
        kpis.push({ label: t('kpi_appts_today'), value: g3.appts ? g3.appts.total : null, icon: 'clock', href: '#schedule',
          foot: g3.appts ? t('kpi_appts_hint', { c: fmtCount(g3.appts.confirmed), r: fmtCount(g3.appts.requested) }) : t('kpi_unavailable'),
          tone: g3.appts && g3.appts.total ? 'info' : null });
        out.appendChild(el('div', { class: 'adm-tiles' }, kpis.map(kpiNode)));

        // stage chart + needs attention
        // one stage list (owner review 2026-11-26): one bar per owner step (the default steps: the counts are org-wide),
        // the internal stages it holds in the tooltip; without MarsaApi.stages one bar per internal stage, as before
        var STB = stagesApi() && typeof api.stages.norm === 'function' ? api.stages : null;
        var barGroups = STB ? STB.norm(null).map(function (s) { return { codes: s.stages, label: STB.label(s) }; })
          : ORDER.operational_status.map(function (c) { return { codes: [c], label: lbl('operational_status', c) }; });
        var max = 0;
        barGroups.forEach(function (g) { g.n = g.codes.reduce(function (a, c) { return a + (tx[c] || 0); }, 0); max = Math.max(max, g.n); });
        var bars = st.tx ? el('div', { class: 'chart-bars adm-bars', role: 'list', 'aria-label': t('chart_stages') }, barGroups.map(function (g) {
          var n = g.n, c = g.codes[0];
          var bar = el('a', { class: 'chart-bar' + (n ? '' : ' is-zero'), role: 'listitem', href: '#transactions?' + g.codes.map(function (x) { return 'status=' + encodeURIComponent(x); }).join('&'),
            'data-tone': toneOf('operational_status', c), title: g.codes.map(function (x) { return lbl('operational_status', x); }).join('، '),
            'aria-label': g.label + ': ' + fmtCount(n) }, [
            el('span', { class: 'chart-bar-label', text: g.label }),
            el('span', { class: 'chart-bar-track', 'aria-hidden': 'true' }, el('span', { class: 'chart-bar-fill' })),
            el('span', { class: 'chart-bar-value', text: fmtCount(n) })
          ]);
          bar.style.setProperty('--v', String(max ? n / max : 0));
          return bar;
        })) : dAlert('warning', t('stats_unavailable'));
        var attn = [];
        if (ops && st.req) attn.push({ title: t('attn_review'), href: '#requests?status=under_review', side: pillNode(st.req.under_review ? 'warning' : 'muted', fmtCount(st.req.under_review || 0)) });
        attn.push({ title: t('attn_evidence'), href: '#transactions?status=', side: pillNode(st.evidence ? 'warning' : 'muted', fmtCount(st.evidence)) });
        attn.push({ title: t('attn_due3'), href: '#transactions?status=', side: pillNode(st.due3 ? 'warning' : 'muted', fmtCount(st.due3)) });
        if (st.rxSent != null) attn.push({ title: t('attn_rx_sent'), href: '#alerts', side: pillNode(st.rxSent ? 'info' : 'muted', fmtCount(st.rxSent)) });
        if (canAny(R.contact)) attn.push({ title: t('attn_messages'), href: '#messages?status=new', side: pillNode(st.msgNew ? 'info' : 'muted', fmtCount(st.msgNew)) });
        if (ops) attn.push({ title: t('attn_imports'), href: '#imports?status=draft', side: pillNode(st.impDraft ? 'warning' : 'muted', fmtCount(st.impDraft)) });
        out.appendChild(el('div', { class: 'adm-cols adm-cols-wide' }, [
          dCard(t('chart_stages'), [bars, st.tx ? el('p', { class: 'text-xs text-muted adm-card-foot-note', text: t('chart_hint') }) : null]),
          dCard(t('attn_title'), miniList(attn))
        ]));

        // latest requests · nearest deadlines · recent activity
        var cols3 = [];
        if (ops) {
          cols3.push(dCard(t('latest_requests'), rr.error ? dAlert('danger', errText(rr.error)) : miniList((rr.data || []).map(function (q) {
            return { href: '#request/' + q.id, title: [el('bdi', { dir: 'ltr', class: 'num', text: q.ref || '' }), ' · ', q.company || q.full_name || ''], sub: fmtWhen(q.created_at, true), side: badgeNode('request_status', q.status) };
          }), t('empty_requests')), [el('a', { class: 'btn btn-sm btn-ghost', href: '#requests', text: t('see_all') })]));
        }
        cols3.push(dCard(t('nearest_deadlines'), cc.error ? dAlert('danger', errText(cc.error)) : miniList((cc.data || []).map(function (c) {
          var n = daysFrom(c.return_deadline);
          return { href: '#txv/' + c.transaction_id, title: [el('bdi', { dir: 'ltr', class: 'num', text: c.container_no || '' }), c.transactions && c.transactions.ref ? [' · ', el('bdi', { dir: 'ltr', class: 'num adm-muted', text: c.transactions.ref })] : null],
            sub: fmtWhen(c.return_deadline) + ' · ' + lbl('container_return_status', c.return_status),
            side: pillNode(n == null ? 'muted' : n < 0 ? 'danger' : n <= 3 ? 'warning' : 'muted', dueText(c.return_deadline)) };
        }), t('empty_deadlines')), [el('a', { class: 'btn btn-sm btn-ghost', href: '#transactions?status=', text: t('see_all') })]));
        cols3.push(dCard(t('recent_activity'), ee.error ? dAlert('danger', errText(ee.error)) : miniList((ee.data || []).map(function (e) {
          return { href: '#txv/' + e.transaction_id, title: eventText(e), sub: who(e.actor) + ' · ' + fmtWhen(e.created_at, true),
            side: e.transactions && e.transactions.ref ? el('bdi', { dir: 'ltr', class: 'num adm-muted', text: e.transactions.ref }) : null };
        }), t('empty_activity'))));
        out.appendChild(el('div', { class: 'adm-cols' + (cols3.length > 2 ? ' adm-cols-3' : '') }, cols3));
        return out;
      });
    });
  }

  /* ------------------------------------------------------------------
     Service requests
     ------------------------------------------------------------------ */
  function renderRequests() {
    var f = S.filters.requests;
    return api.listRequests({ orgId: S.orgId, status: f.status || null, search: f.search, limit: WINDOW, offset: f.offset }).then(function (r) {
      var out = frag(dHead(viewLabel('requests'), t('requests_sub')));
      out.appendChild(listView({
        key: 'requests', rows: r.data || [], total: r.count, error: r.error, serverSearch: true,
        placeholder: t('ph_requests'), empty: t('empty_requests'),
        tools: [filterSelect('requests', 'status', t('col_status'), statusOptions('request_status'))],
        href: function (q) { return '#request/' + q.id; },
        text: function (q) { return [q.ref, q.full_name, q.company, q.port, q.bl_number, q.email, q.phone, lbl('request_status', q.status)].join(' '); },
        columns: [
          { id: 'ref', label: t('col_ref'), value: function (q) { return q.ref; }, cell: function (q) { return refCell(q.ref, '#request/' + q.id); } },
          { id: 'date', label: t('col_date'), desc: true, value: function (q) { return ts(q.created_at); }, cell: function (q) { return fmtWhen(q.created_at); } },
          { id: 'who', label: t('col_applicant'), value: function (q) { return q.company || q.full_name; }, cell: function (q) { return twoLine(q.company || q.full_name, q.company ? q.full_name : null); } },
          { id: 'op', label: t('col_operation'), value: function (q) { return lbl('direction', q.direction) + lbl('mode', q.mode); }, cell: function (q) { return lbl('direction', q.direction) + ' · ' + lbl('mode', q.mode); } },
          { id: 'port', label: t('col_port'), value: function (q) { return q.port; }, cell: function (q) { return q.port; } },
          { id: 'source', label: t('col_source'), value: function (q) { return lbl('source', q.source); }, cell: function (q) { return lbl('source', q.source); } },
          { id: 'status', label: t('col_status'), nowrap: true, value: function (q) { return (ORDER.request_status || []).indexOf(q.status); }, cell: function (q) { return badgeNode('request_status', q.status); } }
        ]
      }));
      return out;
    });
  }

  function renderRequest(id) {
    return Promise.all([api.getRequest(id), api.listDocuments({ requestId: id })]).then(function (res) {
      var r = res[0], q = r.data;
      if (r.error) return head('طلب خدمة', '', '', '#requests') + alertBox('danger', errText(r.error));
      if (!q) return head('طلب خدمة', '', '', '#requests') + alertBox('warning', 'الطلب غير موجود أو لا تملك صلاحية عرضه.');
      var txP = q.status === 'converted' ? L.txForRequest(q.id) : Promise.resolve({ data: null });
      return Promise.all([txP, L.profiles([q.reviewed_by])]).then(function (more) {
        var tx = more[0].data;
        var canWrite = q.branch_id ? canAt(q.branch_id, R.opsWriter) : canAny(R.opsWriter);
        var open = q.status === 'new' || q.status === 'under_review';
        var actions = '';
        if (canWrite && open) {
          if (q.status === 'new') actions += '<button class="btn btn-sm btn-ghost" type="button" data-act="req-review" data-id="' + esc(q.id) + '">بدء المراجعة</button>';
          actions += '<button class="btn btn-sm btn-primary" type="button" data-act="req-convert" data-id="' + esc(q.id) + '">تحويل إلى معاملة</button>';
          actions += '<button class="btn btn-sm btn-secondary adm-btn-danger" type="button" data-act="req-reject" data-id="' + esc(q.id) + '">رفض الطلب</button>';
        }
        if (tx) actions += '<a class="btn btn-sm btn-primary" href="#txv/' + esc(tx.id) + '">فتح المعاملة ' + ltr(tx.ref) + '</a>';
        var html = head('طلب ' + ltr(q.ref), badge('request_status', q.status) + ' · ' + esc(lbl('source', q.source)) + ' · ' + fmtDateTime(q.created_at), actions, '#requests');
        if (q.status_note) html += alertBox(q.status === 'rejected' ? 'danger' : 'warning', 'ملاحظة الحالة: ' + esc(q.status_note) + (q.reviewed_by ? ' — ' + esc(who(q.reviewed_by)) + '، ' + fmtDateTime(q.reviewed_at) : ''), true);
        var applicant = kv([
          ['الاسم', q.full_name], ['الشركة', q.company], ['نوع العميل', lbl('client_type', q.client_type)],
          ['الجوال', ltr(q.phone), true], ['البريد الإلكتروني', ltr(q.email), true],
          ['السجل التجاري', ltr(q.cr_number), true], ['الرقم الضريبي', ltr(q.vat_number), true],
          ['طريقة التواصل', lbl('contact_pref', q.contact_pref)]
        ]);
        var ship = kv([
          ['نوع العملية', lbl('direction', q.direction)], ['الخدمة', lbl('service', q.service)], ['وسيلة الشحن', lbl('mode', q.mode)],
          ['البلد', q.country], ['المنفذ', q.port], ['وصف البضاعة', q.goods], ['رمز HS', ltr(q.hs_code), true],
          ['رقم البيان الجمركي', ltr(q.declaration_no), true], ['يحتاج بيانًا مسبقًا', q.need_aci ? T.common.yes : 'لا'],
          ['القيمة', q.goods_value != null ? num(M.formatNum ? M.formatNum(q.goods_value, 2) : q.goods_value) + ' ' + esc(q.currency || '') : T.common.none, true],
          ['الوزن (كجم)', q.weight_kg != null ? num(q.weight_kg) : T.common.none, true],
          ['نوع الحاوية', lbl('container_type', q.container_type)], ['العدد المعلن', q.declared_count != null ? num(q.declared_count) + ' ' + esc(q.count_kind ? ({ containers: 'حاوية', packages: 'طرد', trucks: 'شاحنة' }[q.count_kind] || '') : '') : T.common.none, true],
          ['رقم البوليصة', ltr(q.bl_number), true], ['الخط الملاحي', q.shipping_line], ['تاريخ الوصول المتوقع', fmtDate(q.eta), true]
        ]);
        var ctrs = (q.container_numbers || []).length ? '<ul class="adm-chips">' + q.container_numbers.map(function (c) { return '<li class="chip">' + ltr(c) + '</li>'; }).join('') + '</ul>' : '<p class="text-muted text-sm">لا توجد أرقام حاويات.</p>';
        var declared = (Array.isArray(q.declared_documents) && q.declared_documents.length) ? '<ul class="adm-list">' + q.declared_documents.map(function (d) {
          return '<li>' + icon('file') + '<span>' + esc(d.name) + '</span><span class="text-xs text-muted">' + esc(d.kind || '') + (d.size ? ' · ' + fmtSize(d.size) : '') + '</span></li>';
        }).join('') + '</ul><p class="form-hint">أسماء ملفات أعلنها مقدّم الطلب فقط؛ الملفات نفسها لم تُرفع من النموذج العام.</p>' : '<p class="text-muted text-sm">' + (q.docs_later ? 'اختار مقدّم الطلب إرسال المستندات لاحقًا.' : 'لا توجد مستندات معلنة.') + '</p>';
        var docs = res[1].error ? alertBox('danger', errText(res[1].error)) : docsTable(res[1].data || [], { readOnly: true });
        var est = '';
        if (q.estimate && typeof q.estimate === 'object') {
          var total = q.estimate.total != null ? q.estimate.total : (q.estimate.grandTotal != null ? q.estimate.grandTotal : null);
          est = card('تقدير الحاسبة', (total != null ? '<p class="adm-big num">' + esc(M.formatSAR ? M.formatSAR(total) : total) + '</p>' : '') +
            '<p class="form-hint">تقدير استرشادي غير ضريبي أدخله العميل من الحاسبة، وليس فاتورة.</p>');
        }
        html += '<div class="adm-cols">' + card('مقدّم الطلب', applicant) + card('الشحنة', ship) + '</div>';
        html += '<div class="adm-cols">' + card('أرقام الحاويات', ctrs) + card('المستندات المعلنة', declared) + '</div>';
        html += card('المستندات المرفوعة على الطلب', docs);
        if (q.notes) html += card('ملاحظات مقدّم الطلب', '<p class="adm-pre">' + esc(q.notes) + '</p>');
        html += est;
        return html;
      });
    });
  }

  function reqReview(id) {
    return api.setRequestStatus(id, 'under_review', null).then(function (r) {
      if (r.error) return toast(errText(r.error), 'error');
      toast('أصبح الطلب قيد المراجعة.', 'success'); rerender();
    });
  }
  function reqReject(id) {
    openDialog({
      title: 'رفض الطلب', submit: 'رفض الطلب', danger: true,
      body: alertBox('warning', 'يبقى الطلب محفوظًا مع سبب الرفض في السجل، ولا يُحذف.') +
        field({ name: 'note', label: 'سبب الرفض', type: 'textarea', req: true, attrs: ' maxlength="1000"', full: true }),
      onSubmit: function (form) {
        var note = nn(fval(form, 'note'));
        if (!note) return T.common.required;
        return api.setRequestStatus(id, 'rejected', note).then(function (r) {
          if (r.error) return errText(r.error);
          toast('تم رفض الطلب وحفظ السبب.', 'success'); rerender(); return true;
        });
      }
    });
  }
  function reqConvert(id) {
    api.getRequest(id).then(function (r) {
      if (r.error || !r.data) return toast(r.error ? errText(r.error) : 'الطلب غير موجود.', 'error');
      var q = r.data;
      var branches = branchesFor(R.opsWriter);
      if (!branches.length) return toast('لا يوجد فرع لديك فيه صلاحية تحويل الطلبات.', 'error');
      var bOpts = branches.map(function (b) { return '<option value="' + esc(b.id) + '"' + (b.id === q.branch_id ? ' selected' : '') + '>' + esc(b.name_ar) + ' (' + esc(b.code) + ')</option>'; }).join('');
      var hint = q.cr_number || q.vat_number || q.company || q.full_name || '';
      openDialog({
        title: 'تحويل الطلب ' + q.ref + ' إلى معاملة', submit: 'إنشاء المعاملة', wide: true,
        body: grid(
          field({ name: 'branch', label: 'الفرع المسؤول', type: 'select', options: (branches.length > 1 && !q.branch_id ? '<option value="">اختر الفرع</option>' : '') + bOpts, req: true }) +
          field({ name: 'client', label: 'ملف العميل', type: 'select', options: '<option value="">' + esc(clientAuto()) + '</option>', full: true, hint: 'اختر عميلًا موجودًا لتجنب تكرار ملف العميل.' })
        ) + '<p class="form-hint">تُنقل الحاويات والمستندات المرفوعة على الطلب إلى المعاملة، ويُسجَّل التحويل في سجل الأحداث.</p>',
        onOpen: function (body) {
          var sel = body.querySelector('[name=client]');
          // owner 2026-12-13: one typing box (the «automatic» choice first; empty value = automatic). The clients found by
          // the request's CR / VAT / company are listed first while the box is empty, as the old first search did.
          var hintRows = [];
          var cc = clientCombo({ id: 'adf-client', name: 'client', allowEmpty: clientAuto(), placeholder: clientAuto(),
            pinned: function (term) { return term ? [] : hintRows; } });
          if (cc) sel.parentNode.replaceChild(cc.node, sel);
          if (hint) api.listClients({ orgId: S.orgId, search: hint, limit: 20 }).then(function (cr) {
            if (cr.error) return;
            var rows = cr.data || [];
            if (cc) { hintRows = rows; cc.remember(rows); if (cc.repaint) cc.repaint(); return; }
            rows.forEach(function (c) {
              sel.appendChild(el('option', { value: c.id, text: c.name_ar + (c.cr_number ? ' — س.ت ' + c.cr_number : '') + (c.vat_number ? ' — ض ' + c.vat_number : '') }));
            });
            if (q.client_id) sel.value = q.client_id;
          });
          // the request's client (when set) is chosen at open
          if (q.client_id) api.getClient(q.client_id).then(function (r) {
            var c = r && !r.error ? r.data : null;
            if (!c) return;
            if (cc) { if (!cc.getValue()) cc.setValue(c.id, null, c); return; }
            if (!Array.prototype.some.call(sel.options, function (o) { return o.value === c.id; })) sel.appendChild(el('option', { value: c.id, text: c.name_ar }));
            sel.value = c.id;
          });
          // G3.2: ranked candidates (VAT / CR / alias / similar name) shown for a human choice; nothing is linked automatically
          var mp = matchPanel(function (cand) { pickClientOption(cc ? cc.hidden : sel, cand); });
          var grp = (cc ? cc.node : sel).closest('.form-group');
          if (grp && grp.parentNode) grp.parentNode.insertBefore(mp.node, grp);
          mp.run({ name: q.company || q.full_name || '', vat_number: q.vat_number || null, cr_number: q.cr_number || null });
        },
        onSubmit: function (form) {
          var branchId = fval(form, 'branch');
          if (!branchId) return 'اختر الفرع قبل تحويل الطلب إلى معاملة.';
          return api.convertRequest(id, { branchId: branchId, clientId: fval(form, 'client') || null }).then(function (cr) {
            if (cr.error) return errText(cr.error);
            var d = cr.data || {};
            toast('تم إنشاء المعاملة ' + (d.ref || '') + (d.client_created ? ' وملف عميل جديد.' : '.'), 'success');
            go('#txv/' + d.transaction_id); return true;
          });
        }
      });
    });
  }

  /* ------------------------------------------------------------------
     G3.2 client matching — MarsaApi.matchClient(payload) ranks candidates:
     strong (same VAT / CR), alias (known alias or same normalised name),
     weak (similar words). It never links: the user picks, and conflicts
     (several strong matches, or VAT and CR pointing at different clients)
     are shown, not resolved.
     ------------------------------------------------------------------ */
  var MATCH_TONE = { strong: 'success', alias: 'brand', weak: 'warning' };
  function matchRows(d) {
    var rows = Array.isArray(d) ? d : (d && (d.candidates || d.rows || d.items)) || [];
    return rows.filter(Boolean).map(function (x) {
      var st = String(x.strength || x.match || x.level || 'weak');
      if (!MATCH_TONE[st]) st = 'weak';
      var rs = Array.isArray(x.reasons) ? x.reasons : (x.reasons ? [x.reasons] : (x.reason ? [x.reason] : []));
      return { id: x.client_id || x.id, name_ar: x.name_ar || x.name || '', name_en: x.name_en || null, cr_number: x.cr_number || null,
        vat_number: x.vat_number || null, is_active: x.is_active !== false, strength: st, score: x.score != null ? x.score : null,
        daftra_client_code: x.daftra_client_code || null, port_category: x.port_category || null,
        reasons: rs.map(function (r) { return typeof r === 'object' && r ? (r.code || r.field || r.reason || JSON.stringify(r)) : String(r); }) };
    }).filter(function (x) { return x.id && UUID_RE.test(x.id); });
  }
  function matchConflicts(d, rows) {
    var out = [];
    if (d && !Array.isArray(d) && Array.isArray(d.conflicts)) {
      d.conflicts.forEach(function (c) { out.push(typeof c === 'string' ? c : (c && (c.message || c.code || c.field)) || ''); });
    }
    var strong = rows.filter(function (x) { return x.strength === 'strong'; });
    if (strong.length > 1) out.push(t('match_conflict_strong', { n: strong.length }));
    var differs = rows.filter(function (x) { return x.strength === 'strong' && x.reasons.some(function (r) { return /_differs$|_mismatch$/.test(r); }); });
    if (differs.length) out.push(t('match_conflict_differs'));
    // match_client's own verdict (boolean): several strong / alias hits, or a strong hit whose other number differs
    if (d && d.conflict === true && !out.length) out.push(t('match_conflict_generic'));
    return out.filter(Boolean);
  }
  function reasonText(r) { var k = 'match_reason_' + r, s = t(k); return s === k ? r : s; }
  // → { node, run(payload) }; onPick(candidate) when the user chooses one
  function matchPanel(onPick) {
    var list = el('div', { class: 'adm-match-list', 'aria-live': 'polite' });
    var node = el('div', { class: 'form-group adm-full adm-match' }, [
      el('span', { class: 'form-label', text: t('match_title') }), list,
      el('span', { class: 'form-hint', text: t('match_hint') })
    ]);
    var seq = 0;
    function run(payload) {
      var p = payload || {};
      var mine = ++seq;
      list.textContent = '';
      if (!nn(p.name) && !nn(p.vat_number) && !nn(p.cr_number) && !nn(p.daftra_client_code)) { list.appendChild(el('p', { class: 'text-sm text-muted', text: t('match_need_data') })); return; }
      list.appendChild(el('p', { class: 'text-sm text-muted', text: t('loading') }));
      var q = { name: nn(p.name), vat_number: nn(p.vat_number), cr_number: nn(p.cr_number) };
      if (nn(p.daftra_client_code)) q.daftra_client_code = nn(p.daftra_client_code);
      call('matchClient', q).then(function (r) {
        if (mine !== seq) return;
        list.textContent = '';
        if (r.error) { list.appendChild(dAlert('warning', t('match_failed', { e: apiErr(r.error) }))); return; }
        var rows = matchRows(r.data), conflicts = matchConflicts(r.data, rows);
        if (conflicts.length) list.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, [svgIcon('alert'),
          el('div', null, [el('strong', { text: t('match_conflict') }), el('ul', { class: 'adm-list' }, conflicts.map(function (c) { return el('li', { text: c }); }))])]));
        if (!rows.length) { list.appendChild(el('p', { class: 'text-sm text-muted', text: t('match_none') })); return; }
        list.appendChild(el('ul', { class: 'adm-mini adm-match-rows' }, rows.slice(0, 8).map(function (x) {
          // the ids as nodes: each value isolated in <bdi dir="ltr"> (a Latin code with - _ . / would reorder in Arabic text)
          var ids = [], why = x.reasons.map(reasonText).join('، ');
          [['match_code', x.daftra_client_code], ['match_cr', x.cr_number], ['match_vat', x.vat_number]].forEach(function (p) {
            if (p[1]) ids.push(ids.length ? ' · ' : null, ltrTpl(p[0], p[1]));
          });
          return el('li', { class: 'adm-mini-row' }, [
            el('span', { class: 'adm-mini-main' }, [
              el('span', { class: 'adm-mini-title' }, [el('bdi', { text: x.name_ar || x.name_en || '' }), x.is_active ? null : [' ', pillNode('danger', t('inactive'))]]),
              el('span', { class: 'adm-mini-sub' }, ids.concat(ids.length && why ? ' — ' : null, why || null))
            ]),
            el('span', { class: 'adm-mini-side' }, [pillNode(MATCH_TONE[x.strength], t('match_' + x.strength)), ' ',
              dBtn(t('match_pick'), 'btn-secondary', function () { onPick(x); })])
          ]);
        })));
      });
    }
    function clear() { seq++; list.textContent = ''; }
    return { node: node, run: run, clear: clear };
  }
  // the «automatic» client choice of the convert dialog (app.cc_auto; the Arabic text when the shared strings are missing)
  function clientAuto() {
    var CC = window.MarsaClientCombo, s = CC && typeof CC.t === 'function' ? CC.t('cc_auto') : '';
    return s && s !== 'cc_auto' ? s : 'تلقائي: مطابقة بالسجل التجاري / الرقم الضريبي، أو إنشاء ملف عميل جديد';
  }
  // owner 2026-12-13 «بحث العميل في خانة واحدة»: ONE typing box that lists the matching clients under it while typing
  // (assets/js/client-combo.js), instead of a search box + a separate client list. The id travels in a hidden input
  // named o.name (fval / form.elements keep working) that fires 'change' on a pick. null when the component is missing.
  // o: {id, name, allowEmpty, placeholder, pinned(term), onChange(row), onRows(rows), sublabel(row), limit, required, ariaLabel}
  function clientCombo(o) {
    var CC = window.MarsaClientCombo;
    if (!CC || typeof CC.create !== 'function') return null;
    return CC.create({
      id: o.id, inputName: o.name, allowEmpty: o.allowEmpty || null, placeholder: o.placeholder, pinned: o.pinned,
      onChange: o.onChange, sublabel: o.sublabel, limit: o.limit || 20, required: !!o.required, ariaLabel: o.ariaLabel,
      search: function (term, limit) {
        return api.listClients({ orgId: S.orgId, search: term, limit: limit || 20 }).then(function (r) {
          if (r && !r.error && o.onRows) o.onRows(r.data || []);
          return r;
        });
      }
    });
  }
  // put a candidate into a client picker (the one-box combobox, or a <select>: the option is added when missing) and select it
  function pickClientOption(sel, x) {
    var cc = sel && window.MarsaClientCombo && typeof window.MarsaClientCombo.of === 'function' ? window.MarsaClientCombo.of(sel) : null;
    if (cc) { cc.pick(x); toast(t('match_picked', { n: x.name_ar || x.name_en || '' }), 'info'); return; }
    var has = Array.prototype.some.call(sel.options, function (o) { return o.value === x.id; });
    if (!has) sel.appendChild(el('option', { value: x.id, text: (x.name_ar || x.name_en || '') + (x.cr_number ? ' — ' + t('match_cr', { v: x.cr_number }) : '') }));
    sel.value = x.id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    toast(t('match_picked', { n: x.name_ar || x.name_en || '' }), 'info');
  }

  /* ------------------------------------------------------------------
     20261201000100 legacy gaps: the client category (clients.port_category, status_labels domain
     client_port_category) + the Daftra client code (set_client_legacy_fields), and the follow-up
     employee of a transaction (transactions.responsible_user_id, list_assignable_staff)
     ------------------------------------------------------------------ */
  var PORT_CATS = ['airport', 'port', 'shared'];
  // as set_client_legacy_fields accepts it: Latin letters / digits (- _ . /), up to 40, starting with a letter or digit
  var DAFTRA_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.\/-]{0,39}$/;
  // Arabic-Indic / Persian digits → Western, nothing else (app.to_western): a code typed on an Arabic keyboard
  function westernDigits(s) {
    return s == null ? s : String(s).replace(/[\u0660-\u0669\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) & 15); });
  }
  // a code inside an <option> (text only): wrapped in Unicode isolates (LRI … PDI), as <bdi dir="ltr"> does elsewhere
  function ltrText(v) { return '\u2066' + v + '\u2069'; }
  // t(key, { v }) as nodes, the value in <bdi dir="ltr">
  function ltrTpl(key, v) {
    var parts = t(key, { v: '\u0001' }).split('\u0001');
    return parts.length < 2 ? [el('bdi', { dir: 'ltr', text: String(v) })] : [parts[0], el('bdi', { dir: 'ltr', text: String(v) }), parts.slice(1).join('')];
  }
  // a name typed as one code-like token: match_client also tries it as a Daftra client code
  var CODE_TOKEN_RE = /^[A-Za-z0-9_.\/-]{2,}$/;
  function portCatOptions() {
    return [['', t('client_cat_none')]].concat((ORDER.client_port_category || PORT_CATS).map(function (k) { return [k, lbl('client_port_category', k)]; }));
  }
  // fill a follow-up employee <select> (first option = "none") from list_assignable_staff: org-wide members + the
  // branch's members. The wanted user stays an option when the list does not hold it; a failed load keeps the options.
  function fillStaffSelect(sel, branchId, want, hint) {
    var mine = (sel.__staffSeq || 0) + 1;
    sel.__staffSeq = mine;
    if (want === undefined) want = sel.value;
    return call('listAssignableStaff', { orgId: S.orgId, branchId: branchId || null }).then(function (r) {
      if (sel.__staffSeq !== mine) return r;
      if (r.error) { if (hint) hint.textContent = t('staff_load_failed', { e: apiErr(r.error) }); return r; }
      var now = sel.value;
      while (sel.options.length > 1) sel.remove(1);
      rowsOf(r.data).forEach(function (u) {
        if (!u || !u.user_id) return;
        if (u.full_name) S.profiles[u.user_id] = u.full_name;
        var me = S.ctx && u.user_id === S.ctx.user_id;
        sel.appendChild(el('option', { value: u.user_id, text: (u.full_name || who(u.user_id)) + (me && u.full_name ? ' (' + t('you') + ')' : '') }));
      });
      var keep = now !== want && now ? now : want;   // a choice made while the list was loading wins
      if (keep && !Array.prototype.some.call(sel.options, function (o) { return o.value === keep; })) sel.appendChild(el('option', { value: keep, text: who(keep) }));
      sel.value = keep || '';
      return r;
    });
  }

  /* ------------------------------------------------------------------
     G3.4 new transaction from a B/L or partial data: branch + client +
     operation/mode are enough; the B/L goes to the B/L register and is
     linked as primary, container numbers become container visits.
     ------------------------------------------------------------------ */
  var CTR_RE = /^[A-Z]{4}[0-9]{7}$/;
  var BL_TYPES = ['master', 'house', 'sea_waybill', 'awb', 'other'];
  function parseContainers(text) {
    var seen = {}, good = [], bad = [];
    String(text || '').toUpperCase().split(/[\s,;،]+/).forEach(function (x) {
      var v = x.replace(/-/g, '');
      if (!v) return;
      if (!CTR_RE.test(v)) { bad.push(x); return; }
      if (!seen[v]) { seen[v] = true; good.push(v); }
    });
    return { good: good, bad: bad };
  }
  // مخفي بقرار المالك 2026-12-14: the manual «إدخال يدوي» form — no UI button opens it any more (the one «معاملة جديدة»
  // asks جارية / منتهية instead); kept in the code (the tests still drive it, and the owner may bring it back)
  function txNew() {
    var branches = branchesFor(R.opsWriter);
    if (!branches.length) return toast(t('txnew_no_branch'), 'error');
    var mp = null, clientSel = null, LX = legacyTx(), lxf = null, dupAck = null;
    // client category on the form: orig = the picked client's value (undefined while unknown), touched = changed by hand
    var cat = { orig: null, touched: false };
    openDialog({
      title: t('txnew_title'), submit: t('txnew_submit'), wide: true, body: '',
      onOpen: function (b) {
        var nameIn, vatIn, crIn;
        var known = {};   // client id → { daftra_client_code, port_category } (matches / client list / getClient)
        // owner 2026-12-13: one typing box; clientSel is its hidden input (name=client_id, 'change' on a pick)
        var ccTx = clientCombo({ id: 'adg-client_id', name: 'client_id', placeholder: t('txnew_client_choose'), onRows: function (rows) {
          rows.forEach(function (c) {
            if (c && ('port_category' in c || 'daftra_client_code' in c) && !known[c.id]) known[c.id] = { daftra_client_code: c.daftra_client_code || null, port_category: c.port_category || null };
          });
        } });
        clientSel = ccTx ? ccTx.hidden : el('select', { class: 'form-control', id: 'adg-client_id', name: 'client_id' }, [el('option', { value: '', text: t('txnew_client_choose') })]);
        mp = matchPanel(function (x) { known[x.id] = { daftra_client_code: x.daftra_client_code, port_category: x.port_category }; pickClientOption(clientSel, x); });
        // the picked client's Daftra code (read-only) and category (prefilled; a change is saved to the client after the create)
        var codeOut = el('input', { class: 'form-control', id: 'adg-client_daftra_code', type: 'text', dir: 'ltr', readOnly: true, placeholder: t('txnew_code_none') });
        var grpCode = el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'adg-client_daftra_code', text: t('client_daftra_code') }), codeOut]);
        var grpCat = dField({ name: 'port_category', label: t('client_port_category'), type: 'select', value: '', options: portCatOptions(), hint: t('txnew_cat_hint') });
        var catSel = grpCat.querySelector('select');
        catSel.addEventListener('change', function () { cat.touched = true; });
        var clientSeq = 0;
        function applyClient(k) {
          codeOut.value = k.daftra_client_code || '';
          cat.orig = k.port_category || null;
          if (!cat.touched) catSel.value = cat.orig || '';
        }
        function showClient() {
          var id = clientSel.value, mine = ++clientSeq;
          cat.touched = false;
          if (!id) { codeOut.value = ''; cat.orig = null; catSel.value = ''; return; }
          if (known[id]) return applyClient(known[id]);
          codeOut.value = ''; cat.orig = undefined; catSel.value = '';
          api.getClient(id).then(function (r) {
            var c = r && !r.error ? r.data : null;
            if (mine !== clientSeq || !c || !('port_category' in c || 'daftra_client_code' in c)) return;
            known[id] = { daftra_client_code: c.daftra_client_code || null, port_category: c.port_category || null };
            applyClient(known[id]);
          });
        }
        clientSel.addEventListener('change', showClient);
        // follow-up employee: the current user by default; the list follows the chosen branch
        var me = S.ctx && S.ctx.user_id ? S.ctx.user_id : '';
        var staffSel = el('select', { class: 'form-control', id: 'adg-responsible_user_id', name: 'responsible_user_id' },
          [el('option', { value: '', text: t('txnew_responsible_none') }), me ? el('option', { value: me, text: who(me) }) : null]);
        staffSel.value = me;
        var staffHint = el('span', { class: 'form-hint', text: t('txnew_responsible_hint') });
        var grpStaff = el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'adg-responsible_user_id', text: t('tx_responsible') }), staffSel, staffHint]);
        var matchBtn = dBtn(t('txnew_match'), 'btn-secondary', function () { mp.run({ name: nameIn.value, vat_number: vatIn.value, cr_number: crIn.value }); });
        var grpName = dField({ name: 'client_name', label: t('txnew_client_name'), max: 160, hint: t('txnew_client_name_hint') });
        var grpVat = dField({ name: 'client_vat', label: t('col_vat'), ltr: true, max: 15 });
        var grpCr = dField({ name: 'client_cr', label: t('col_cr'), ltr: true, max: 10 });
        nameIn = grpName.querySelector('input'); vatIn = grpVat.querySelector('input'); crIn = grpCr.querySelector('input');
        var grpCtr = dField({ name: 'containers', label: t('col_containers'), type: 'textarea', rows: 3, full: true, ltr: true, hint: t('txnew_containers_hint') });
        grpCtr.setAttribute('data-lx-hide-roro', '');   // Ro-Ro carries no containers (tx-legacy.js toggles it)
        // optional seal no. + size / type per container: one row per valid number of the list (values kept by number)
        var ctrVals = {}, ctrBox = el('div', { class: 'adm-ctr-details', 'data-ctr-details': '' }), ctrTimer = null;
        grpCtr.appendChild(ctrBox);
        function ctrRows() {
          Array.prototype.forEach.call(ctrBox.querySelectorAll('[data-ctr]'), function (x) {
            var no = x.getAttribute('data-ctr');
            ctrVals[no] = ctrVals[no] || {};
            ctrVals[no][x.getAttribute('data-k')] = x.value;
          });
          ctrBox.textContent = '';
          var list = parseContainers(grpCtr.querySelector('textarea').value).good;
          if (!list.length) return;
          var inp = function (no, k, max, label) {
            return el('input', { class: 'form-control', type: 'text', dir: 'ltr', maxlength: max, name: 'ctr_' + k + '_' + no, 'data-ctr': no, 'data-k': k,
              'aria-label': label + ' ' + no, autocomplete: 'off', value: (ctrVals[no] && ctrVals[no][k]) || '' });
          };
          append(ctrBox, [
            el('span', { class: 'form-label', text: t('txnew_ctr_details') }),
            dTable([t('txnew_ctr_no'), t('txnew_ctr_seal'), t('txnew_ctr_size')], list.map(function (no) {
              return el('tr', null, [el('td', null, el('bdi', { dir: 'ltr', class: 'num', text: no })),
                el('td', null, inp(no, 'seal', 30, t('txnew_ctr_seal'))), el('td', null, inp(no, 'size', 10, t('txnew_ctr_size')))]);
            })),
            el('span', { class: 'form-hint', text: t('txnew_ctr_details_hint') })
          ]);
        }
        grpCtr.querySelector('textarea').addEventListener('input', function () { if (ctrTimer) clearTimeout(ctrTimer); ctrTimer = setTimeout(ctrRows, 300); });
        grpCtr.querySelector('textarea').addEventListener('change', function () { if (ctrTimer) clearTimeout(ctrTimer); ctrRows(); });
        // owner review 26 Nov: two B/L numbers — the carrier's (bl_number, the reference) and the forwarder's house B/L
        // (house_bl_number, 20261216008300; hidden while the database lacks the column)
        var grpBl = dField({ name: 'bl_number', label: blLabels('sea').master, ltr: true, max: 40 });
        var grpHouse = dField({ name: 'house_bl_number', label: blLabels('sea').house, ltr: true, max: 40, hint: t('txnew_bl_house_hint') });
        grpHouse.setAttribute('data-house-bl', '');
        grpHouse.hidden = true;
        colReady('transactions', 'house_bl_number').then(function (ok) { grpHouse.hidden = !ok; });
        lxf = LX ? LX.txFields(opsApi(), null) : null;
        var dup = LX ? LX.dupPanel(opsApi(), function () {
          var u = b.querySelector('[name=cargo_unit_type]'), roro = !!(u && u.value === 'roro'), ch = b.querySelector('[name=chassis_no]');
          // a check due after the dialog closed reads empty fields (no B/L → skipped)
          var blIn = b.querySelector('[name=bl_number]'), ctrIn = b.querySelector('[name=containers]');
          return { blNumber: nn(blIn ? blIn.value : ''), cargoUnitType: roro ? 'roro' : 'container',
            chassisNo: roro && ch ? LX.pure.normChassis(ch.value) : null, containers: roro || !ctrIn ? [] : parseContainers(ctrIn.value).good };
        }) : null;
        append(b, [
          dAlert('info', t('txnew_intro')),
          dGrid([
            dField({ name: 'branch_id', label: t('col_branch'), type: 'select', req: true, value: branches.length === 1 ? branches[0].id : '',
              options: (branches.length > 1 ? [['', t('txnew_branch_choose')]] : []).concat(branches.map(function (x) { return [x.id, ((isEn() && x.name_en) || x.name_ar) + ' (' + x.code + ')']; })) }),
            dField({ name: 'operation', label: t('col_operation'), type: 'select', req: true, value: 'import', options: [['import', lbl('direction', 'import')], ['export', lbl('direction', 'export')]] }),
            dField({ name: 'mode', label: t('txnew_mode'), type: 'select', req: true, value: 'sea', options: [['sea', lbl('mode', 'sea')], ['air', lbl('mode', 'air')], ['land', lbl('mode', 'land')]] }),
            grpStaff,
            el('h4', { class: 'adm-full adm-form-sep', text: t('txnew_client_sec') }),
            grpName, grpVat, grpCr,
            el('div', { class: 'form-group adm-full' }, matchBtn),
            mp.node,
            el('div', { class: 'form-group adm-full' }, [el('label', { class: 'form-label', for: 'adg-client_id', text: t('col_client') }), ccTx ? ccTx.node : clientSel]),
            grpCode, grpCat,
            dField({ name: 'new_client', label: t('txnew_new_client'), type: 'checkbox', full: true, hint: t('txnew_new_client_hint') }),
            dField({ name: 'save_alias', label: t('txnew_save_alias'), type: 'checkbox', value: true, full: true, hint: t('txnew_save_alias_hint') }),
            el('h4', { class: 'adm-full adm-form-sep', text: t('txnew_bl_sec') }),
            grpBl, grpHouse,
            dField({ name: 'bl_type', label: t('txnew_bl_type'), type: 'select', value: 'master', options: BL_TYPES.map(function (k) { return [k, opsLabel('bl_type', k)]; }), hint: t('txnew_bl_type_hint') }),
            dField({ name: 'shipping_line', label: t('txnew_shipping_line'), max: 80 }),
            dField({ name: 'vessel', label: t('txnew_vessel'), max: 80 }),
            dField({ name: 'voyage', label: t('txnew_voyage'), ltr: true, max: 40 }),
            dField({ name: 'port_of_loading', label: t('txnew_pol'), max: 80 }),
            dField({ name: 'port_of_discharge', label: t('col_port'), max: 80 }),
            dField({ name: 'country', label: t('txnew_country'), max: 80 }),
            dField({ name: 'eta', label: t('txnew_eta'), type: 'date' }),
            dField({ name: 'goods_description', label: t('txnew_goods'), type: 'textarea', max: 1000, full: true }),
            grpCtr
          ].concat(lxf ? lxf.nodes : [], dup ? [el('h4', { class: 'adm-full adm-form-sep', text: LX.t('dup_title') }), dup.node] : [])),
          el('div', { class: 'btn-group adm-txnew-tools' }, dBtn(t('txnew_clear'), 'btn-ghost', function () { clearAsk(); }, { 'data-txnew-clear': '' }))
        ]);
        var branchSel = b.querySelector('[name=branch_id]');
        fillStaffSelect(staffSel, branchSel.value, me, staffHint);
        branchSel.addEventListener('change', function () { fillStaffSelect(staffSel, branchSel.value, undefined, staffHint); });
        if (lxf) lxf.bind(b);
        if (dup) ['bl_number', 'containers', 'chassis_no', 'cargo_unit_type'].forEach(function (n) {
          var x = b.querySelector('[name=' + n + ']');
          if (x) { x.addEventListener('change', dup.soon); if (n === 'containers' || n === 'bl_number') x.addEventListener('blur', dup.soon); }
        });
        // client typeahead (legacy): match_client runs while typing a name (2+ letters, or a Daftra client code), a full VAT (15) or CR (10)
        var typing = null;
        function typeahead() {
          if (typing) clearTimeout(typing);
          typing = setTimeout(function () {
            var digits = function (x) { return String(x || '').replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }).replace(/\D/g, ''); };
            var nm = String(nameIn.value || '').trim();
            if (nm.length >= 2 || CODE_TOKEN_RE.test(nm) || digits(vatIn.value).length === 15 || digits(crIn.value).length === 10) {
              mp.run({ name: nameIn.value, vat_number: vatIn.value, cr_number: crIn.value });
            }
          }, 450);
        }
        [nameIn, vatIn, crIn].forEach(function (x) { x.addEventListener('input', typeahead); });
        grpName.appendChild(el('span', { class: 'form-hint', text: t('txnew_client_typing') }));
        // B/L type follows the mode (air → AWB) until the user picks a type by hand
        var modeSel = b.querySelector('[name=mode]'), typeSel = b.querySelector('[name=bl_type]'), typeTouched = false;
        if (modeSel && typeSel) {
          typeSel.addEventListener('change', function () { typeTouched = true; });
          modeSel.addEventListener('change', function () { if (!typeTouched) typeSel.value = modeSel.value === 'air' ? 'awb' : 'master'; });
        }
        // the two B/L labels follow the mode
        if (modeSel) {
          var relabel = function () {
            var L = blLabels(modeSel.value), l1 = grpBl.querySelector('label'), l2 = grpHouse.querySelector('label');
            if (l1) l1.textContent = L.master;
            if (l2) l2.textContent = L.house;
          };
          modeSel.addEventListener('change', relabel);
          relabel();
        }
        if (!ccTx) clientSel.addEventListener('focus', function onFirst() {
          clientSel.removeEventListener('focus', onFirst);
          api.listClients({ orgId: S.orgId, limit: 100 }).then(function (cr) {
            (cr.data || []).forEach(function (c) {
              if (c && ('port_category' in c || 'daftra_client_code' in c) && !known[c.id]) known[c.id] = { daftra_client_code: c.daftra_client_code || null, port_category: c.port_category || null };
              if (!Array.prototype.some.call(clientSel.options, function (o) { return o.value === c.id; }))
                clientSel.appendChild(el('option', { value: c.id, text: c.name_ar + (c.daftra_client_code ? ' — ' + ltrText(c.daftra_client_code) : '') }));
            });
          });
        });
        // «تفريغ النموذج»: every control back to the value the form opened with (asks first when something was entered)
        var snap = Array.prototype.map.call(b.querySelectorAll('input, select, textarea'), function (x) { return { n: x, v: x.value, c: x.checked }; });
        var isBox = function (x) { return x.type === 'checkbox' || x.type === 'radio'; };
        function dirty() {
          return snap.some(function (s) { return b.contains(s.n) && (isBox(s.n) ? s.n.checked !== s.c : s.n.value !== s.v); })
            || Array.prototype.some.call(ctrBox.querySelectorAll('input'), function (x) { return !!x.value; });
        }
        function clearNow() {
          if (typing) clearTimeout(typing);
          if (ctrTimer) clearTimeout(ctrTimer);
          ctrVals = {}; ctrBox.textContent = '';
          snap.forEach(function (s) {
            var x = s.n;
            if (!b.contains(x) || (isBox(x) ? x.checked === s.c : x.value === s.v)) return;
            if (isBox(x)) x.checked = s.c; else x.value = s.v;
            if (x.tagName !== 'SELECT' && !isBox(x)) x.dispatchEvent(new Event('input', { bubbles: true }));
            x.dispatchEvent(new Event('change', { bubbles: true }));   // dependent parts (Ro-Ro, B/L type, staff list) follow
          });
          if (typing) clearTimeout(typing);
          mp.clear();
          codeOut.value = ''; cat.orig = null; cat.touched = false; catSel.value = '';
          typeTouched = false; dupAck = null;
          dlgErr.hidden = true; dlgErr.textContent = '';
          toast(t('txnew_cleared'), 'info');
          var first = b.querySelector('select, input:not([readonly]), textarea');
          if (first) first.focus();
        }
        function clearAsk() {
          if (!dirty()) return clearNow();
          askConfirm({ title: t('txnew_clear_title'), text: t('txnew_clear_confirm'), okText: t('txnew_clear'), danger: true }).then(function (ok) { if (ok) clearNow(); });
        }
      },
      onSubmit: function (form) {
        var v = function (k) { return nn(fval(form, k)); };
        var branchId = v('branch_id'), clientId = v('client_id'), name = v('client_name');
        var western = function (x) { return x == null ? null : String(x).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }).replace(/[\s-]/g, ''); };
        var vat = western(v('client_vat')), cr = western(v('client_cr'));
        if (!branchId) return t('txnew_branch_choose');
        if (!clientId && !(fval(form, 'new_client') && name)) return t('txnew_need_client');
        if (vat && !/^[0-9]{15}$/.test(vat)) return t('txnew_bad_vat');
        if (cr && !/^[0-9]{10}$/.test(cr)) return t('txnew_bad_cr');
        var lx = lxf ? lxf.collect(form) : { patch: {}, error: null };
        if (lx.error) return lx.error;
        var roro = lx.patch.cargo_unit_type === 'roro';
        var ctr = roro ? { good: [], bad: [] } : parseContainers(fval(form, 'containers'));
        if (ctr.bad.length) return t('txnew_bad_containers', { list: ctr.bad.slice(0, 5).join(', ') });
        // seal no. / size-type per container (optional; upper case without spaces, like the server; ≤ 30 / ≤ 10)
        var ctrMeta = {}, ctrErr = null;
        ctr.good.forEach(function (no) {
          var g = function (k) { var x = form.elements['ctr_' + k + '_' + no]; var s0 = x ? String(x.value || '').toUpperCase().replace(/\s+/g, '') : ''; return s0 || null; };
          var m = { seal_no: g('seal'), size_type: g('size') };
          if (!ctrErr && m.seal_no && m.seal_no.length > 30) ctrErr = t('txnew_bad_seal', { no: no });
          if (!ctrErr && m.size_type && m.size_type.length > 10) ctrErr = t('txnew_bad_size', { no: no });
          ctrMeta[no] = m;
        });
        if (ctrErr) return ctrErr;
        var ctrRow = function (no, blId) {
          var o = { container_no: no }, m = ctrMeta[no] || {};
          if (blId) o.bl_id = blId;
          if (m.seal_no) o.seal_no = m.seal_no;
          if (m.size_type) o.size_type = m.size_type;
          return o;
        };
        var resp = v('responsible_user_id'), pcat = v('port_category');
        var catSend = cat.touched && (cat.orig === undefined ? pcat != null : pcat !== cat.orig);
        var bl = v('bl_number') ? v('bl_number').toUpperCase() : null;
        var houseIn = form.querySelector('[name=house_bl_number]'), houseGrp = form.querySelector('[data-house-bl]');
        var houseBl = houseIn && !(houseGrp && houseGrp.hidden) ? normHouseBl(houseIn.value) : null;
        if (houseBl && !/^[A-Z0-9][A-Z0-9_./-]{0,39}$/.test(houseBl)) return t('tx_bad_house_bl');
        // legacy validateTransaction_: B/L, port from the approved list, ≥ 1 container (or the Ro-Ro chassis, checked above).
        // Sea and air only: a land shipment may travel without a B/L / AWB, a port of the list or containers.
        var mode = fval(form, 'mode');
        if (LX && (mode === 'sea' || mode === 'air')) {
          if (!bl) return LX.t('req_bl');
          if (!lx.patch.port_code) return LX.t('req_port');
          if (mode === 'sea' && !roro && !ctr.good.length) return LX.t('req_containers');
        }
        var warn = [];
        // duplicate guard (check_tx_duplicates): same B/L + container / chassis blocks; the container under another B/L warns once.
        // The check must answer: when it fails nothing is saved (the server guard refuses only the later B/L / container
        // writes, after the transaction row exists)
        var gateP = LX && bl ? LX.dupCheck(opsApi(), { blNumber: bl, cargoUnitType: roro ? 'roro' : 'container', chassisNo: lx.patch.chassis_no, containers: ctr.good })
          : Promise.resolve({ block: [], warn: [] });
        return gateP.then(function (g) {
        if (g.error) return LX.t('dup_failed_block', { e: apiErr(g.error) });
        if (g.block && g.block.length) return g.block.join(' ');
        if (g.warn && g.warn.length) {
          var sig = JSON.stringify([bl, ctr.good]);
          if (dupAck !== sig) { dupAck = sig; return g.warn.join(' ') + ' ' + LX.t('dup_warn_confirm'); }
        }
        var clientP = clientId ? Promise.resolve({ data: { id: clientId } })
          : api.createClient({ org_id: S.orgId, client_type: 'business', name_ar: name, vat_number: vat, cr_number: cr });
        return clientP.then(function (cr0) {
          if (cr0.error) return cr0.error.code === 'DUPLICATE' ? t('txnew_client_dup') : apiErr(cr0.error);
          var cid = cr0.data.id;
          var row = { org_id: S.orgId, branch_id: branchId, client_id: cid, operation: fval(form, 'operation'), mode: fval(form, 'mode'),
            port_of_loading: v('port_of_loading'), port_of_discharge: v('port_of_discharge'), country: v('country'),
            goods_description: v('goods_description'), shipping_line: v('shipping_line'), eta: v('eta'), container_count: ctr.good.length };
          Object.keys(lx.patch).forEach(function (k) { if (lx.patch[k] != null) row[k] = lx.patch[k]; });
          if (resp && UUID_RE.test(resp)) row.responsible_user_id = resp;
          if (houseBl) row.house_bl_number = houseBl;
          return api.createTransaction(row).then(function (tr) {
            if (tr.error) return apiErr(tr.error);
            var tx = tr.data;
            if ((tr.droppedColumns || []).indexOf('house_bl_number') !== -1) warn.push(t('txnew_warn_house_bl'));
            var chain = Promise.resolve(null), dupHit = null;
            var isDup = function (e) { return !!(e && (e.code === 'MRS_DUPLICATE_TX' || (e.raw && e.raw.code === 'MRS_DUPLICATE_TX'))); };
            if (bl) {
              // save_bl registers (or finds) the B/L and links it as primary in one server transaction
              chain = call('saveBL', { bl_number: bl, bl_type: fval(form, 'bl_type') || 'master', carrier_name: v('shipping_line'), vessel: v('vessel'),
                voyage: v('voyage'), port_of_loading: v('port_of_loading'), port_of_discharge: v('port_of_discharge'), goods_description: v('goods_description'),
                transaction_id: tx.id, primary: true })
                .then(function (br) {
                  var blId = br.data && (br.data.id || br.data.bl_id);
                  // not linked (e.g. bl_other_branch): the plain number is kept on the record; the server logs a 'conflict' B/L event
                  // the server duplicate guard refused the B/L (a twin saved since the pre-check): no plain-number fallback
                  if (isDup(br.error)) { dupHit = br.error; return null; }
                  if (br.error || !blId) { warn.push(br.error && errField(br.error) === 'bl_other_branch' ? t('txnew_warn_bl_branch') : t('txnew_warn_bl', { e: br.error ? apiErr(br.error) : '—' })); return api.updateTransaction(tx.id, { bl_number: bl }).then(function () { return null; }); }
                  if (br.data.shared_with_other_client) warn.push(t('txnew_warn_bl_shared'));
                  if (br.data.linked) return blId;
                  return call('linkBL', tx.id, blId, true).then(function (lr) { if (lr.error) warn.push(t('txnew_warn_bl', { e: apiErr(lr.error) })); return lr.error ? null : blId; });
                });
            }
            return chain.then(function (blId) {
              // sequential: a repeated number inside one transaction is refused by the server (it may repeat across transactions)
              if (dupHit) return null;
              return ctr.good.reduce(function (p, no) {
                return p.then(function () {
                  if (dupHit) return null;
                  return api.addContainer(tx.id, ctrRow(no, blId)).then(function (r) {
                    if (isDup(r.error)) dupHit = r.error; else if (r.error) warn.push(no + ': ' + apiErr(r.error));
                  });
                });
              }, Promise.resolve());
            }).then(function () {
              if (!dupHit) return null;
              // a duplicate refused after the row was written (race with another save): void the new transaction at once
              // (cancel_transaction, append-only) and keep the form open
              return call('cancelTransaction', tx.id, LX ? LX.t('dup_race_reason') : 'duplicate').then(function (cx) {
                var msg = apiErr(dupHit);
                if (cx && cx.error) {
                  toast(LX ? LX.t('dup_race_not_cancelled', { ref: tx.ref || '', e: msg }) : msg, 'error');
                  go('#txv/' + tx.id);
                  return true;
                }
                return { stop: (LX ? LX.t('dup_race_cancelled', { ref: tx.ref || '', e: msg }) : msg) };
              });
            }).then(function (r) {
              if (r === true || (r && r.stop)) return r;
              // the client category changed on the form: saved to the client now (a failure is a note; the transaction stays)
              if (!catSend) return null;
              return call('setClientLegacyFields', cid, { port_category: pcat }).then(function (sr) {
                if (sr.error) warn.push(t('txnew_warn_cat', { e: apiErr(sr.error) }));
                return null;
              });
            }).then(function (r) {
              if (r === true || (r && r.stop)) return r;
              if (!clientId || !name || !fval(form, 'save_alias')) return null;
              return call('addClientAlias', clientId, name, bl ? 'bl' : 'manual').then(function (ar) {
                if (!ar.error || !isAliasTaken(ar.error)) { if (ar.error) warn.push(t('txnew_warn_alias', { e: apiErr(ar.error) })); return null; }
                // the server says "taken" (after normalization): silent when it is already this client's alias
                return call('listClientAliases', clientId).then(function (lr) {
                  var mine = (lr.data || []).some(function (a) { return aliasKey(a.alias) === aliasKey(name); });
                  if (!mine) warn.push(t('txnew_warn_alias', { e: t('alias_duplicate') }));
                });
              });
            }).then(function (r) {
              if (r === true) return true;
              if (r && r.stop) return r.stop;
              toast(t('txnew_done', { ref: tx.ref || '' }) + (warn.length ? ' ' + t('txnew_with_warnings', { list: warn.join(' · ') }) : ''), warn.length ? 'warning' : 'success');
              go('#txv/' + tx.id);
              return true;
            });
          });
        });
        });
      }
    });
  }

  /* ------------------------------------------------------------------
     Transactions
     ------------------------------------------------------------------ */
  function branchOpts(selected, blank) {
    return (blank ? '<option value="">' + esc(blank) + '</option>' : '') + S.branches.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (b.id === selected ? ' selected' : '') + '>' + esc(b.name_ar) + '</option>';
    }).join('');
  }
  // legacy step 2 (assets/js/ops/tx-legacy.js): null when the module did not load
  function legacyTx() { var X = OPS.legacyTx; return X && typeof X.txFields === 'function' ? X : null; }
  function cancelledText() { var s = opsLabel('transaction_state', 'cancelled'); return s && s !== 'cancelled' ? s : (legacyTx() ? legacyTx().t('cancelled') : 'ملغاة'); }
  function draftText() { return legacyTx() ? legacyTx().t('lc_draft') : (isEn() ? 'Draft' : 'مسودة'); }
  // the list chip «مسودة» says what it means on hover (client feedback 2026-12-15: «قديمة أو جديدة؟»)
  function draftNode() {
    var n = pillNode('warning', draftText());
    if (legacyTx()) n.title = legacyTx().t('lc_draft_title');
    return n;
  }
  // the detail header: one plain status «مسودة — بانتظار الاعتماد»
  function draftPendingText() { var X = legacyTx(), s = X ? X.t('lc_draft_pending') : ''; return s && s !== 'lc_draft_pending' ? s : (isEn() ? 'Draft — awaiting approval' : 'مسودة — بانتظار الاعتماد'); }
  // a cancelled transaction (cancelled_at) shows «ملغاة» instead of its operational stage ('closed')
  // one stage list (owner review 2026-11-26): a user sees the OWNER step (MarsaApi.stages) of the transaction's stage set
  // (MarsaApi.txStageSteps → steps; the default steps when they are not known), the internal stage stays in the tooltip
  function stagesApi() { var ST = api && api.stages; return ST && typeof ST.stepOf === 'function' && typeof ST.label === 'function' ? ST : null; }
  function ownerStage(code, steps) {
    var ST = stagesApi(), s = ST && code ? ST.stepOf(steps || null, code) : null;
    return s ? ST.label(s) : lbl('operational_status', code);
  }
  // the owner step + the internal stage as a detail when that step groups several (as the checklist: MarsaApi.stages.ruleLabel)
  function ownerStageDetail(code, steps) {
    var ST = stagesApi(), internal = lbl('operational_status', code);
    if (!ST || typeof ST.ruleLabel !== 'function') return internal;
    var x = ST.ruleLabel(steps || null, code, internal);
    return x.detail ? x.label + ' — ' + x.detail : x.label;
  }
  function stageNode(code, steps) {
    var n = pillNode(toneOf('operational_status', code), ownerStage(code, steps));
    n.title = lbl('operational_status', code);
    return n;
  }
  function stageHtml(code, steps) {
    return '<span class="' + badgeCls(toneOf('operational_status', code)) + '" title="' + esc(lbl('operational_status', code)) + '">' + esc(ownerStage(code, steps)) + '</span>';
  }
  // the «الحالة» filter: one option per default owner step (value = its internal stages, comma-separated); a filter set from
  // an older link (one internal stage) keeps its own option so the select shows what is applied
  function ownerStatusOptions(current) {
    var ST = stagesApi();
    if (!ST || typeof ST.norm !== 'function') return statusOptions('operational_status');
    var opts = [['', t('all_statuses')]].concat(ST.norm(null).map(function (s) { return [s.stages.join(','), ST.label(s)]; }));
    if (current && !opts.some(function (o) { return o[0] === current; })) {
      opts.push([current, String(current).split(',').map(function (c) { return ownerStageDetail(c, null); }).join('، ')]);
    }
    return opts;
  }
  function txStateNode(x, steps) { return x && x.cancelled_at ? pillNode('danger', cancelledText()) : stageNode(x.operational_status, steps); }
  function renderTransactions() {
    var f = S.filters.transactions;
    var LX = legacyTx();
    return api.listTransactions({ orgId: S.orgId, status: f.status || null, branchId: f.branchId || null, search: f.search, limit: WINDOW, offset: f.offset,
      cancelled: f.cancelled || null, draft: f.draft || null, transactionType: f.ttype || null, cargoUnitType: f.unit || null }).then(function (r) {
      var rows0 = (r && r.data) || [];
      var stepsP = rows0.length && typeof api.txStageSteps === 'function' ? api.txStageSteps(rows0) : Promise.resolve({ data: {} });
      return stepsP.then(null, function () { return { data: {} }; }).then(function (sr) {
      var SM = (sr && sr.data) || {};
      var canNew = branchesFor(R.opsWriter).length > 0;
      // legacy step 8: the full register (advanced + column filters, attention, follow-up export) when its module is loaded
      var regLink = opsView('register') ? el('a', { class: 'btn btn-sm btn-ghost', href: '#register', 'data-act': 'open-register', text: opsT('lrpt.open_register', null, 'كشف المعاملات') }) : null;
      // owner decision 2026-12-14: ONE «معاملة جديدة» → the جارية / منتهية question (newTxAsk).
      // مخفي بقرار المالك 2026-12-14: the «الوارد اليوم» button and «إدخال يدوي» (txNew stays in the code, unreachable here)
      var acts = [regLink,
        canNew ? dBtn([svgIcon('plus'), t('txnew_btn')], 'btn-primary', function () { newTxAsk(); }, { 'data-act': 'new-tx' }) : null].filter(Boolean);
      var out = frag(dHead(viewLabel('transactions'), t('transactions_sub'), acts.length ? acts : null));
      var multi = S.branches.length > 1;
      var tools = [filterSelect('transactions', 'status', t('col_op_status'), ownerStatusOptions(f.status))];
      if (multi) tools.push(filterSelect('transactions', 'branchId', t('col_branch'), [['', t('all_branches')]].concat(S.branches.map(function (b) { return [b.id, (isEn() && b.name_en) || b.name_ar]; }))));
      if (LX) {
        // legacy step 2: cancelled (cancelled_at) / transaction type / cargo unit
        tools.push(filterSelect('transactions', 'cancelled', LX.t('f_cancelled_label'), [['', LX.t('f_cancelled_all')], ['exclude', LX.t('f_cancelled_exclude')], ['only', LX.t('f_cancelled_only')]]));
        // 20261127000100: draft (made from the readings, not approved yet) / approved (not a draft)
        tools.push(filterSelect('transactions', 'draft', LX.t('f_draft_label'), [['', LX.t('f_draft_all')], ['only', LX.t('f_draft_only')], ['approved', LX.t('f_draft_approved')]]));
        tools.push(filterSelect('transactions', 'ttype', LX.t('k_type'), [['', LX.t('f_type_all')], ['normal', opsLabel('transaction_type', 'normal')], ['re_export', opsLabel('transaction_type', 're_export')]]));
        tools.push(filterSelect('transactions', 'unit', LX.t('k_unit'), [['', LX.t('f_unit_all')]].concat((typeof LX.unitCodes === 'function' ? LX.unitCodes(opsApi()) : ['container', 'roro'])
          .map(function (u) { return [u, opsLabel('cargo_unit_type', u)]; }))));
      }
      var cols = [
        { id: 'ref', label: t('col_ref'), value: function (x) { return x.ref; }, cell: function (x) {
          return [refCell(x.ref, '#txv/' + x.id),
            x.transaction_type === 're_export' ? [' ', pillNode('warning', opsLabel('transaction_type', 're_export'))] : null,
            x.cargo_unit_type === 'roro' ? [' ', pillNode('info', 'Ro-Ro')] : null,
            // 20261127000100: a draft transaction (made from the B/L + invoice readings, not approved yet)
            x.is_draft && !x.cancelled_at ? [' ', draftNode()] : null];
        } },
        { id: 'client', label: t('col_client'), value: function (x) { return x.clients && x.clients.name_ar; }, cell: function (x) { return x.clients && x.clients.name_ar; } }
      ];
      if (multi) cols.push({ id: 'branch', label: t('col_branch'), value: function (x) { return x.branches && x.branches.name_ar; }, cell: function (x) { return x.branches && x.branches.name_ar; } });
      cols.push(
        { id: 'op', label: t('col_operation'), value: function (x) { return lbl('direction', x.operation) + lbl('mode', x.mode); }, cell: function (x) { return lbl('direction', x.operation) + ' · ' + lbl('mode', x.mode); } },
        { id: 'bl', label: t('col_bl'), value: function (x) { return x.bl_number; }, cell: function (x) { return x.cargo_unit_type === 'roro' && x.chassis_no ? twoLine(x.bl_number, x.chassis_no, true) : dLtr(x.bl_number); } },
        { id: 'ctr', label: t('col_containers'), num: true, value: function (x) { return x.container_count; }, cell: function (x) { return el('span', { class: 'num', text: fmtCount(x.container_count) }); } },
        { id: 'ops', label: t('col_op_status'), value: function (x) { return x.cancelled_at ? 99 : ORDER.operational_status.indexOf(x.operational_status); }, cell: function (x) { return txStateNode(x, SM[x.id]); } },
        { id: 'fin', label: t('col_fin_status'), value: function (x) { return (ORDER.financial_status || Object.keys(LABELS.financial_status)).indexOf(x.financial_status); }, cell: function (x) { return badgeNode('financial_status', x.financial_status); } },
        { id: 'changed', label: t('col_changed_at'), desc: true, value: function (x) { return ts(x.status_changed_at); }, cell: function (x) { return fmtWhen(x.status_changed_at); } }
      );
      out.appendChild(listView({
        key: 'transactions', rows: r.data || [], total: r.count, error: r.error, serverSearch: true,
        placeholder: t('ph_transactions'), empty: t('empty_transactions'), tools: tools, columns: cols,
        href: function (x) { return '#txv/' + x.id; },
        text: function (x) { return [x.ref, x.bl_number, x.house_bl_number, x.declaration_no, x.chassis_no, x.clients && x.clients.name_ar, x.branches && x.branches.name_ar, x.port_of_discharge, ownerStage(x.operational_status, SM[x.id]), lbl('operational_status', x.operational_status), x.cancelled_at ? cancelledText() : '', x.is_draft ? draftText() : ''].join(' '); }
      }));
      return out;
      });
    });
  }

  var TX_CACHE = {};
  function renderTx(id) {
    return Promise.all([
      api.getTransaction(id),
      api.listDocuments({ transactionId: id, includeVoided: S.showVoided }),
      api.listEvents(id)
    ]).then(function (res) {
      var r = res[0], t = r.data;
      if (r.error) return head('معاملة', '', '', txBackHref()) + alertBox('danger', errText(r.error));
      if (!t) return head('معاملة', '', '', txBackHref()) + alertBox('warning', 'المعاملة غير موجودة أو لا تملك صلاحية عرضها.');
      var docs = res[1].data || [], events = res[2].data || [];
      TX_CACHE[id] = { tx: t, docs: docs };
      var actorIds = events.map(function (e) { return e.actor; }).concat(docs.map(function (d) { return d.uploaded_by; }), docs.map(function (d) { return d.classified_by; }), [t.responsible_user_id]);
      var reqP = t.request_id ? L.requestRef(t.request_id) : Promise.resolve({ data: null });
      // one stage list: the owner steps of this transaction's stage set (the defaults when they cannot be read)
      var stepsP = typeof api.txStageSteps === 'function' ? api.txStageSteps([t]).then(null, function () { return { data: {} }; }) : Promise.resolve({ data: {} });
      return Promise.all([L.profiles(actorIds), reqP, stepsP]).then(function (more) {
        var req = more[1].data, TS = ((more[2] && more[2].data) || {})[t.id] || null;
        TX_CACHE[id].steps = TS;   // the status toasts name the same owner step
        var LX = legacyTx(), cancelled = !!t.cancelled_at, roro = t.cargo_unit_type === 'roro';
        // a cancelled transaction is read-only (every write RPC answers MRS_BAD_TRANSITION cancelled)
        var canOps = canAt(t.branch_id, R.opsWriter) && !cancelled, canTr = canAt(t.branch_id, R.transportWriter) && !cancelled;
        // owner decision 2026-12-12 (4): the three-pane screen (ops/tx-view.js, #txv/<id>) is THE transaction screen; this
        // page stays reachable as its «عرض كامل», and this link is the way back to it
        var actions = OPS.views && OPS.views.txv ? '<a class="btn btn-sm btn-primary" href="#txv/' + esc(t.id) + '" data-act="tx-new-view">' + esc(tl('txv_open_screen')) + '</a>' : '';
        if (canOps) {
          actions += '<button class="btn btn-sm btn-ghost" type="button" data-act="tx-edit" data-id="' + esc(t.id) + '">' + esc(tl('txa_edit_btn')) + '</button>';
          actions += '<button class="btn btn-sm btn-ghost" type="button" data-act="tx-token" data-id="' + esc(t.id) + '">' + esc(tl('txa_token_title')) + '</button>';
        }
        var html = head('معاملة ' + ltr(t.ref) + (cancelled ? ' ' + pillHtml('danger', cancelledText()) : '') + (t.is_draft && !cancelled ? ' ' + pillHtml('warning', draftPendingText()) : '') +
            (t.transaction_type === 're_export' ? ' ' + pillHtml('warning', opsLabel('transaction_type', 're_export')) : ''),
          esc(t.clients ? t.clients.name_ar : '') + (t.branches ? ' · ' + esc(t.branches.name_ar) : '') + ' · أُنشئت ' + fmtDate(t.created_at),
          actions, txBackHref());

        // stages + status (legacy step 2: the tx_lifecycle stepper with the automatic moves + cancel, filled below)
        var order = ORDER.operational_status, cur = order.indexOf(t.operational_status);
        var stagesHtml = '<ol class="adm-stages" aria-label="المراحل التشغيلية">' + order.map(function (s, i) {
          return '<li class="' + (i < cur ? 'is-done' : i === cur ? 'is-current' : '') + '"' + (i === cur ? ' aria-current="step"' : '') + '><span>' + esc(lbl('operational_status', s)) + '</span></li>';
        }).join('') + '</ol>';
        html += LX ? '<div class="lx-stepper-host" data-lx-stepper></div>' : stagesHtml;

        var info = kv([
          [tl('txa_client'), t.clients ? '<a href="#client/' + esc(t.clients.id) + '">' + esc(t.clients.name_ar) + '</a>' : T.common.none, true],
          [tl('txa_request'), req ? '<a href="#request/' + esc(req.id) + '">' + ltr(req.ref) + '</a>' : T.common.none, true],
          [tl('txa_operation'), lbl('direction', t.operation) + ' · ' + lbl('mode', t.mode)], [tl('txa_service'), lbl('service', t.service)],
          [tl('txa_pol'), t.port_of_loading], [tl('txa_pod'), t.port_of_discharge], [tl('txa_country'), t.country],
          [tl('txa_goods'), t.goods_description], [tl('txa_hs'), ltr(t.hs_code), true], [tl('txa_line'), t.shipping_line],
          // the two B/L numbers named as on the form, by mode (B/L · MAWB / HAWB · consignment note)
          [blLabels(t.mode).master, ltr(t.bl_number), true]].concat('house_bl_number' in t ? [[blLabels(t.mode).house, ltr(t.house_bl_number), true]] : []).concat([
          [tl('txa_decl_no'), ltr(t.declaration_no), true],
          [tl('txa_decl_date'), fmtDate(t.declaration_date), true], [tl('txa_decl_type'), t.declaration_type],
          [tl('txa_ctr_count'), num(t.container_count), true], [tl('txa_pkg_count'), t.package_count != null ? num(t.package_count) : T.common.none, true],
          [tl('txa_eta'), fmtDate(t.eta), true], [tl('tx_responsible'), t.responsible_user_id ? esc(who(t.responsible_user_id)) : T.common.none, true],
          [tl('txa_notes'), t.notes]
        ]));
        var status = '<div class="adm-status-now"><div><span class="text-xs text-muted">' + esc(tl('txa_op_status')) + '</span>' + (cancelled ? pillHtml('danger', cancelledText()) : stageHtml(t.operational_status, TS)) +
          '</div><div><span class="text-xs text-muted">' + esc(tl('txa_fin_status')) + '</span>' + badge('financial_status', t.financial_status) + '</div></div>' +
          '<p class="text-xs text-muted">' + esc(tl('txa_last_change', { d: fmtDateTime(t.status_changed_at) })) + '</p>';
        var choices = cancelled ? [] : statusChoices(t);
        if (cancelled) {
          status += '<p class="text-sm text-muted">' + esc(LX ? LX.t('cancelled_frozen') : T.common.notAllowed) + '</p>';
        } else if (choices.length) {
          status += '<form class="adm-status-form" data-form="tx-status" data-id="' + esc(t.id) + '">' +
            field({ name: 'status', label: tl('txa_cs_to'), type: 'select', req: true, options: '<option value="">' + esc(tl('txa_cs_pick')) + '</option>' + choices.map(function (c) {
              return '<option value="' + esc(c.code) + '" data-back="' + (c.back ? '1' : '') + '">' + esc(ownerStageDetail(c.code, TS)) + (c.back ? ' — ' + esc(tl('txa_cs_back')) : '') + '</option>';
            }).join('') }) +
            field({ name: 'note', label: tl('txa_cs_note'), type: 'textarea', rows: 2, attrs: ' maxlength="2000"', hint: tl('txa_cs_note_hint') }) +
            '<button class="btn btn-primary btn-sm" type="submit">' + esc(tl('txa_cs_submit')) + '</button></form>';
          if (cur < order.indexOf('operationally_complete')) {
            status += '<p class="form-hint">' + esc(tl('txa_cs_return_hint', { s: ownerStageDetail('operationally_complete', TS) })) + '</p>';
          }
        } else {
          status += '<p class="text-sm text-muted">' + T.common.notAllowed + '</p>';
        }
        html += '<div class="adm-cols adm-cols-wide adm-txc-summary">' + card('بيانات المعاملة', info + (LX ? '<div data-lx-details></div>' : '')) + card('الحالة', status) + '</div>';

        // containers (a Ro-Ro transaction carries a vehicle instead: no containers, no empty return)
        if (roro && LX) {
          html += card(esc(LX.t('roro_card')), kv([[LX.t('k_chassis'), ltr(t.chassis_no), true], [LX.t('k_plate'), ltr(t.vehicle_plate_no), true]]) +
            '<p class="form-hint">' + esc(LX.t('roro_card_hint')) + '</p>', '', 'adm-txc-containers');
        } else {
        var cRows = (t.containers || []).slice().sort(function (a, b) { return a.container_no < b.container_no ? -1 : 1; }).map(function (c) {
          var ev = docs.filter(function (d) { return d.id === c.evidence_document_id; })[0];
          var open = ['pending', 'evidence_submitted', 'disputed'].indexOf(c.return_status) !== -1;
          var late = open && c.return_deadline && c.return_deadline < todayISO(0);
          return '<tr><td>' + ltr(c.container_no) + '</td><td>' + esc(lbl('container_type', c.container_type)) + '</td><td>' + fmtDate(c.return_deadline) +
            (late ? ' ' + pillHtml('danger', tl('late')) : '') + '</td><td>' + esc(c.return_location || T.common.none) + '</td><td>' +
            badge('container_return_status', c.return_status) + (c.verified_at ? '<span class="adm-sub">تحقّق: ' + esc(who(c.verified_by)) + ' · ' + fmtDate(c.verified_at) + '</span>' : '') +
            '</td><td>' + (ev ? '<button class="btn-link" type="button" data-act="doc-open" data-id="' + esc(ev.id) + '">' + esc(ev.original_name) + '</button>' : (c.evidence_document_id ? 'مستند ملغى أو غير ظاهر' : T.common.none)) +
            '</td><td>' + (canTr ? '<button class="btn btn-sm btn-ghost" type="button" data-act="ctr-edit" data-tx="' + esc(t.id) + '" data-id="' + esc(c.id) + '">' + T.common.edit + '</button>' : '') + '</td></tr>';
        });
        html += card('الحاويات وإرجاع الفارغ', table(['رقم الحاوية', 'النوع', 'آخر موعد للإرجاع', 'مكان الإرجاع', 'حالة الإرجاع', 'دليل الإرجاع', ''], cRows) +
          '<p class="form-hint">الإثبات الوحيد المقبول لإرجاع الحاوية هو «' + esc(lbl('document_kind', 'empty_return_receipt')) + '» بعد تأكيد تصنيفه من الموظف. EIR الخروج من الميناء وتعليمات الإرجاع أو ملاحظة «Kindly accept» ليست إثباتًا للإرجاع.</p>',
          canTr ? '<button class="btn btn-sm btn-primary" type="button" data-act="ctr-add" data-tx="' + esc(t.id) + '">' + icon('plus') + 'إضافة حاوية</button>' : '', 'adm-txc-containers');
        }

        // documents
        var upload = '';
        if (canAt(t.branch_id, R.staff)) {
          // owner reorg: a later document only — the first ones come from «معاملة جديدة بالقراءة»; folded until asked for
          upload = '<details class="adm-upload-more"><summary class="btn btn-sm btn-secondary">' + icon('plus') + esc(tl('txdoc_add_other')) + '</summary>' +
            '<p class="form-hint">' + esc(tl('txdoc_add_hint')) + '</p>' +
            '<form class="adm-upload" data-form="doc-upload" data-tx="' + esc(t.id) + '">' +
            field({ name: 'file', label: 'الملف', type: 'file', req: true, attrs: ' accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.csv"' }) +
            field({ name: 'kind', label: 'نوع المستند (كما ورد)', type: 'select', options: opts('document_kind', 'other') }) +
            field({ name: 'visibility', label: 'الظهور', type: 'select', options: opts('visibility', 'internal') }) +
            field({ name: 'source', label: 'المصدر', type: 'select', options: opts('doc_source', 'staff_scan', false, ['upload', 'staff_scan', 'email', 'whatsapp']) }) +
            field({ name: 'sourceRef', label: 'مرجع المصدر (اختياري)', attrs: ' maxlength="255"', hint: 'مثل: اسم المرسل أو رقم الرسالة' }) +
            '<button class="btn btn-primary btn-sm" type="submit">رفع المستند</button></form>' +
            '<p class="form-hint">الحد الأقصى 25 ميغابايت. الأصل يُحفظ كما هو مع بصمته (SHA-256)، والتصحيح يكون برفع نسخة جديدة أو إلغاء المستند مع ذكر السبب.</p></details>';
        }
        var voidToggle = '<label class="check adm-voided-toggle"><input type="checkbox" data-act="toggle-voided"' + (S.showVoided ? ' checked' : '') + '> إظهار المستندات الملغاة</label>';
        html += card('المستندات', (res[1].error ? alertBox('danger', errText(res[1].error)) : docsTable(docs, { tx: t })) + upload, voidToggle, 'adm-txc-docs');

        // events (append-only)
        var evHtml = res[2].error ? alertBox('danger', errText(res[2].error)) : timeline(events, docs);
        if (canAt(t.branch_id, R.staff)) {
          evHtml += '<form class="adm-note-form" data-form="tx-note" data-id="' + esc(t.id) + '">' +
            field({ name: 'note', label: tl('txa_note_add'), type: 'textarea', rows: 2, req: true, attrs: ' maxlength="2000"', full: true }) +
            '<button class="btn btn-sm btn-primary" type="submit">' + esc(tl('txa_note_submit')) + '</button></form>';
        }
        html += card(esc(tl('txa_sec_log')), '<p class="form-hint">' + esc(tl('txa_log_hint')) + '</p>' + evHtml, '', 'adm-txc-log');
        // G3 sections (MarsaOps.txSections) are DOM nodes: the escaped markup above becomes a fragment first
        var tpl = document.createElement('template');
        tpl.innerHTML = html;
        var out = tpl.content;
        if (LX) {
          var stepHost = out.querySelector('[data-lx-stepper]'), detHost = out.querySelector('[data-lx-details]');
          if (stepHost) LX.stepper(stepHost, t, opsApi(), function () { var x = document.createElement('template'); x.innerHTML = stagesHtml; return x.content; });
          if (detHost) detHost.appendChild(dKv(LX.detailRows(t, opsApi())));
        }
        // sections with placement 'top' (the billing readiness banner) go right under the stages, before the cards
        var topSections = el('div', { class: 'ops-tx-sections ops-tx-sections-top' });
        var firstCols = out.querySelector('.adm-cols');
        if (firstCols && firstCols.parentNode) firstCols.parentNode.insertBefore(topSections, firstCols); else out.insertBefore(topSections, out.firstChild);
        renderTxSections(topSections, t, true);
        if (!topSections.children.length) topSections.parentNode.removeChild(topSections);
        var sections = el('div', { class: 'ops-tx-sections' });
        out.appendChild(sections);
        renderTxSections(sections, t);
        txTabs(out, t, sections);
        return out;
      });
    });
  }

  function statusChoices(t) {
    var order = ORDER.operational_status, cur = order.indexOf(t.operational_status), out = [];
    order.forEach(function (code, i) {
      if (i === cur) return;
      var back = i < cur;
      var roles = back ? (t.operational_status === 'closed' ? ['admin'] : R.backward) : STATUS_ROLES[code];
      if (roles && canAt(t.branch_id, roles)) out.push({ code: code, back: back });
    });
    return out;
  }

  function docsTable(docs, o) {
    o = o || {};
    var t = o.tx;
    var canEdit = t && canAt(t.branch_id, R.staff) && !o.readOnly;
    return table(['الملف', 'النوع المعلن', 'التصنيف (الموظف)', 'الظهور', 'المصدر', 'رُفع', ''], docs.map(function (d) {
      var voided = !!d.voided_at;
      var acts = '<button class="btn btn-sm btn-ghost" type="button" data-act="doc-open" data-id="' + esc(d.id) + '">' + T.common.open + '</button>';
      if (canEdit && !voided) {
        acts += '<button class="btn btn-sm btn-ghost" type="button" data-act="doc-classify" data-tx="' + esc(t.id) + '" data-id="' + esc(d.id) + '">تصنيف</button>' +
          '<button class="btn btn-sm btn-ghost" type="button" data-act="doc-visibility" data-tx="' + esc(t.id) + '" data-id="' + esc(d.id) + '" data-to="' + (d.visibility === 'client' ? 'internal' : 'client') + '">' + (d.visibility === 'client' ? 'إخفاء عن العميل' : 'إظهار للعميل') + '</button>' +
          '<button class="btn btn-sm btn-ghost" type="button" data-act="doc-version" data-tx="' + esc(t.id) + '" data-id="' + esc(d.id) + '">نسخة جديدة</button>' +
          '<button class="btn btn-sm btn-ghost adm-text-danger adm-btn-void" type="button" data-act="doc-void" data-tx="' + esc(t.id) + '" data-id="' + esc(d.id) + '">إبطال المستند</button>';
      }
      return '<tr' + (voided ? ' class="adm-voided"' : '') + '><td><strong>' + esc(d.original_name) + '</strong><span class="adm-sub">' + fmtSize(d.size_bytes) +
        (d.version > 1 ? ' · نسخة ' + num(d.version) : '') + (voided ? ' · ' + pillHtml('danger', tl('voided')) + ' ' + esc(d.void_reason || '') : '') + '</span></td><td>' +
        esc(lbl('document_kind', d.kind)) + '</td><td>' + (d.classification ? esc(lbl('document_kind', d.classification)) + '<br>' : '') + badge('classification_status', d.classification_status) +
        (d.classification_note ? '<span class="adm-sub">' + esc(d.classification_note) + '</span>' : '') + '</td><td>' + esc(lbl('visibility', d.visibility)) + '</td><td>' +
        esc(lbl('doc_source', d.source)) + (d.source_ref && auditDebug() ? '<span class="adm-sub" dir="ltr">' + esc(d.source_ref) + '</span>' : '') + '</td><td>' + fmtDate(d.uploaded_at) +
        '<span class="adm-sub">' + esc(who(d.uploaded_by)) + '</span></td><td><div class="adm-row-actions">' + acts + '</div></td></tr>';
    }));
  }

  function timeline(events, docs) {
    if (!events.length) return '<p class="text-muted text-sm">' + T.common.empty + '</p>';
    var docName = function (id) { var d = (docs || []).filter(function (x) { return x.id === id; })[0]; return d ? d.original_name : 'مستند'; };
    return '<ol class="timeline adm-timeline">' + events.slice().reverse().map(function (e, i) {
      var title = esc(lbl('event_type', e.event_type)), detail = '';
      var p = e.payload || {};
      if (e.event_type === 'operational_status') {
        // legacy: cancel_transaction writes op 'cancelled' (→ closed); the automatic moves carry {auto: true, cause}
        title += ': ' + esc(lbl('operational_status', e.from_status)) + ' ← ' + esc(p.op === 'cancelled' ? cancelledText() : lbl('operational_status', e.to_status));
        if (p.direction === 'backward') detail += pillHtml('warning', t('backward')) + ' ';
        if (p.op === 'cancelled') detail += pillHtml('danger', cancelledText()) + ' ';
        if (p.auto && legacyTx()) detail += pillHtml('info', legacyTx().t('lc_auto') + (p.cause ? ' — ' + legacyTx().t('cause_' + p.cause) : '')) + ' ';
      } else if (e.event_type === 'financial_status') {
        title += ': ' + esc(lbl('financial_status', e.from_status)) + ' ← ' + esc(lbl('financial_status', e.to_status));
      } else if (e.event_type === 'container_return') {
        title += ' ' + ltr(p.container_no) + ': ' + (e.from_status ? esc(lbl('container_return_status', e.from_status)) + ' ← ' : '') + esc(lbl('container_return_status', e.to_status));
      } else if (e.event_type === 'document') {
        var op = p.voided ? 'إلغاء' : (p.op === 'insert' ? 'إضافة' : 'تحديث التصنيف');
        title += ': ' + op + ' «' + esc(docName(p.document_id)) + '»' + (p.classification ? ' — ' + esc(lbl('document_kind', p.classification)) : '');
      } else if (e.event_type === 'request_converted') {
        title += ' ' + ltr(p.request_ref) + (p.client_created ? ' (ملف عميل جديد)' : '');
      } else if (e.event_type === 'finance') {
        if (p.op) title += ': ' + esc(lbl('fin_event_op', p.op));   // no amounts in finance events
      } else if (e.event_type === 'billing') {
        if (p.op) title += ': ' + esc(lbl('bill_event_op', p.op));  // no amounts / Daftra bodies in billing events
      } else if (e.event_type === 'message') {
        if (p.op) title += ': ' + esc(lbl('msg_event_op', p.op));   // no body / subject / address in message events
      } else if (e.event_type === 'tracking_token') {
        title += p.reissued ? ' (إعادة إصدار؛ الرمز السابق لم يعد صالحًا)' : '';
      }
      // an event written by the archive entry (back-dated to the document dates): tagged «أرشيف»
      if (p.source === 'archive') detail += pillHtml('neutral', t('ev_archive')) + ' ';
      if (e.note) detail += '<span class="adm-pre">' + esc(e.note) + '</span>';
      return '<li class="' + (i === 0 ? 'is-current' : 'is-done') + '"><span class="tl-dot" aria-hidden="true"></span><span class="tl-title">' + title + '</span>' +
        (detail ? '<span class="adm-tl-note">' + detail + '</span>' : '') +
        '<span class="tl-meta">' + esc(who(e.actor)) + ' · ' + fmtDateTime(e.created_at) + (e.visible_to_client ? ' · ' + pillHtml('brand', t('client_visible')) : '') + '</span></li>';
    }).join('') + '</ol>';
  }

  // done (optional): what runs after a save instead of rerender() — the #txv screen refreshes itself only (OPS.txTools)
  function txEdit(id, done) {
    var c = TX_CACHE[id]; if (!c) return;
    var after = typeof done === 'function' ? done : rerender;
    var t = c.tx, LX = legacyTx(), lxf = null;
    if (t.cancelled_at) return toast(LX ? LX.t('cancelled_frozen') : T.common.notAllowed, 'warning');
    openDialog({
      title: tl('txa_edit_title', { ref: t.ref || '' }), wide: true,
      // legacy step 2: port / terminal / cargo unit / transport mode / declaration notes (assets/js/ops/tx-legacy.js)
      onOpen: function (b) {
        // the follow-up employee: org-wide members + the transaction branch's members (list_assignable_staff)
        var rs = b.querySelector('[name=responsible_user_id]');
        if (rs) fillStaffSelect(rs, t.branch_id, t.responsible_user_id || '', rs.parentNode.querySelector('.form-hint'));
        // owner review 26 Nov: the house B/L (house_bl_number) — shown only while the database has the column
        var hb = b.querySelector('[name=house_bl_number]'), hbg = hb && hb.closest ? hb.closest('.form-group') : null;
        if (hbg) {
          hbg.setAttribute('data-house-bl', '');
          hbg.hidden = !('house_bl_number' in t);
          colReady('transactions', 'house_bl_number').then(function (ok) { hbg.hidden = !ok; });
        }
        if (!LX) return;
        lxf = LX.txFields(opsApi(), t);
        var g = b.querySelector('.adm-form-grid'), cc = b.querySelector('[name=container_count]');
        if (cc && cc.closest('.form-group')) cc.closest('.form-group').setAttribute('data-lx-hide-roro', '');
        if (g) { append(g, lxf.nodes); lxf.bind(b); }
      },
      body: alertBox('info', tl('txa_edit_info')) +
        alertBox('info', tl('txa_edit_info2')) + grid(
        field({ name: 'service', label: tl('txa_service'), type: 'select', options: opts('service', t.service, tl('txa_unset')) }) +
        field({ name: 'country', label: tl('txa_country'), value: t.country, attrs: ' maxlength="80"' }) +
        field({ name: 'port_of_loading', label: tl('txa_pol'), value: t.port_of_loading, attrs: ' maxlength="80"' }) +
        field({ name: 'port_of_discharge', label: tl('txa_pod'), value: t.port_of_discharge, attrs: ' maxlength="80"' }) +
        field({ name: 'goods_description', label: tl('txa_goods'), type: 'textarea', rows: 2, value: t.goods_description, attrs: ' maxlength="1000"', full: true }) +
        field({ name: 'hs_code', label: tl('txa_hs'), value: t.hs_code, ltr: true, attrs: ' inputmode="numeric" maxlength="12"', hint: tl('txa_hs_hint') }) +
        field({ name: 'shipping_line', label: tl('txa_line'), value: t.shipping_line, attrs: ' maxlength="80"' }) +
        field({ name: 'bl_number', label: blLabels(t.mode).master, value: t.bl_number, ltr: true, attrs: ' maxlength="40"', hint: tl('txa_bl_hint') }) +
        field({ name: 'house_bl_number', label: blLabels(t.mode).house, value: t.house_bl_number, ltr: true, attrs: ' maxlength="40" autocomplete="off"', hint: tl('txnew_bl_house_hint') }) +
        field({ name: 'container_count', label: tl('txa_ctr_count'), type: 'number', value: t.container_count, attrs: ' min="0" step="1"' }) +
        field({ name: 'package_count', label: tl('txa_pkg_count'), type: 'number', value: t.package_count, attrs: ' min="0" step="1"' }) +
        field({ name: 'eta', label: tl('txa_eta'), type: 'date', value: t.eta }) +
        field({ name: 'responsible_user_id', label: tl('tx_responsible'), type: 'select', hint: tl('tx_responsible_hint'),
          options: '<option value="">' + esc(tl('txnew_responsible_none')) + '</option>' +
            (t.responsible_user_id ? '<option value="' + esc(t.responsible_user_id) + '" selected>' + esc(who(t.responsible_user_id)) + '</option>' : '') }) +
        field({ name: 'notes', label: tl('txa_notes'), type: 'textarea', rows: 2, value: t.notes, attrs: ' maxlength="2000"', full: true })
      ),
      onSubmit: function (form) {
        var patch = {};
        // declaration_no / date / type are not sent from here: the declarations section owns them
        // (correct / cancel + replace with a reason). The server refuses a renumber or a clear through the record.
        ['service', 'country', 'port_of_loading', 'port_of_discharge', 'goods_description', 'hs_code', 'shipping_line', 'bl_number',
          'eta', 'notes', 'responsible_user_id'].forEach(function (k) { patch[k] = nn(fval(form, k)); });
        if (patch.hs_code && !/^[0-9]{4,12}$/.test(patch.hs_code)) return tl('txa_hs_bad');
        if (patch.bl_number) patch.bl_number = patch.bl_number.toUpperCase();
        var hbIn = form.querySelector('[name=house_bl_number]'), hbGrp = form.querySelector('[data-house-bl]');
        if (hbIn && !(hbGrp && hbGrp.hidden)) {
          patch.house_bl_number = normHouseBl(hbIn.value);
          if (patch.house_bl_number && !/^[A-Z0-9][A-Z0-9_./-]{0,39}$/.test(patch.house_bl_number)) return tl('tx_bad_house_bl');
        }
        var cc = nn(fval(form, 'container_count')), pc = nn(fval(form, 'package_count'));
        patch.container_count = cc == null ? 0 : parseInt(cc, 10);
        patch.package_count = pc == null ? null : parseInt(pc, 10);
        if (isNaN(patch.container_count) || patch.container_count < 0 || (patch.package_count != null && (isNaN(patch.package_count) || patch.package_count < 0))) return tl('txa_counts_bad');
        if (lxf) {
          var lx = lxf.collect(form);
          if (lx.error) return lx.error;
          Object.keys(lx.patch).forEach(function (k) { patch[k] = lx.patch[k]; });   // a Ro-Ro row also gets container_count 0
        }
        // only the keys the user changed against the values the form opened with: a form opened before
        // another change (e.g. a new primary B/L) never writes the older value back
        Object.keys(patch).forEach(function (k) {
          var was = t[k] == null || t[k] === '' ? null : String(t[k]);
          var now = patch[k] == null ? null : String(patch[k]);
          if (k === 'bl_number' && was) was = was.toUpperCase();
          if (was === now) delete patch[k];
        });
        if (!Object.keys(patch).length) { toast(T.common.saved, 'success'); return true; }
        var pick = function (k) { return patch[k] !== undefined ? patch[k] : t[k]; };
        // a new B/L / chassis / unit is checked against the org's live transactions first (the server refuses it anyway)
        var gateP = LX && (patch.bl_number !== undefined || patch.chassis_no !== undefined || patch.cargo_unit_type !== undefined)
          ? LX.dupCheck(opsApi(), { tx: t, blNumber: pick('bl_number'), cargoUnitType: pick('cargo_unit_type'), chassisNo: pick('chassis_no'),
              containers: (t.containers || []).map(function (x) { return x.container_no; }) })
          : Promise.resolve({ block: [] });
        return gateP.then(function (g) {
          if (g.block && g.block.length) return g.block.join(' ');
          return api.updateTransaction(id, patch).then(function (r) {
            if (r.error) return errText(r.error);
            if ((r.droppedColumns || []).indexOf('house_bl_number') !== -1) toast(tl('txnew_warn_house_bl'), 'warning');
            else toast(T.common.saved, 'success');
            after(); return true;
          });
        });
      }
    });
  }
  function txToken(id, done) {
    var c = TX_CACHE[id]; if (!c) return;
    openDialog({
      title: tl('txa_token_title'), submit: tl('txa_token_submit'),
      body: alertBox('warning', tl('txa_token_warn')),
      onSubmit: function () { return txTokenIssue(id, undefined, done); }
    });
  }
  // key: undefined on the first try (supa.js keeps one key across its own retries);
  // a fresh key for "issue a new one" so the stored replay is never returned again
  function txTokenIssue(id, key, done) {
    var after = typeof done === 'function' ? done : rerender;
    return api.issueTrackingToken(id, key).then(function (r) {
      if (r.error) return errText(r.error);
      var d = r.data || {};
      if (!d.tracking_token) {
        // idempotent replay (the first response was lost): the server never stores the token,
        // and the one issued then already replaced the previous token
        openDialog({
          title: tl('txa_token_for', { ref: d.ref || '' }), submit: tl('txa_token_new'),
          body: alertBox('warning', tl('txa_token_lost')),
          onSubmit: function () { return txTokenIssue(id, api.newIdemKey(), done); }
        });
        after();
        return false;
      }
      openDialog({
        title: tl('txa_token_for', { ref: d.ref || '' }), noSubmit: true,
        body: '<p class="text-sm">' + esc(tl('txa_token_copy')) + '</p><div class="adm-token" dir="ltr"><span class="num">' + esc(d.ref) + '</span><code>' + esc(d.tracking_token) + '</code></div>'
      });
      after();
      return false;
    });
  }

  /* containers */
  function evidenceOptions(docs, selected) {
    return '<option value="">' + esc(tl('txa_ev_none')) + '</option>' + docs.filter(function (d) { return !d.voided_at; }).map(function (d) {
      var valid = d.classification === 'empty_return_receipt' && (d.classification_status === 'confirmed' || d.classification_status === 'reclassified');
      return '<option value="' + esc(d.id) + '"' + (d.id === selected ? ' selected' : '') + '>' + (valid ? '✓ ' : '') + esc(d.original_name) + ' — ' +
        esc(d.classification ? lbl('document_kind', d.classification) : tl('txa_ev_unclassified', { kind: lbl('document_kind', d.kind) })) + '</option>';
    }).join('');
  }
  function containerDialog(txId, ctrId, done) {
    var c = TX_CACHE[txId]; if (!c) return;
    var after = typeof done === 'function' ? done : rerender;
    var ctr = ctrId ? (c.tx.containers || []).filter(function (x) { return x.id === ctrId; })[0] : null;
    if (ctrId && !ctr) return;
    ctr = ctr || { return_status: 'pending' };
    openDialog({
      title: ctrId ? tl('txa_ctr_edit_title', { no: ctr.container_no || '' }) : tl('txa_ctr_add'), wide: true,
      body: grid(
        field({ name: 'container_no', label: tl('txa_ctr_no'), value: ctr.container_no, req: !ctrId, ltr: true, attrs: (ctrId ? ' readonly' : '') + ' maxlength="13" autocomplete="off"', hint: tl('txa_ctr_no_hint') }) +
        field({ name: 'container_type', label: tl('txa_ctr_type'), type: 'select', options: opts('container_type', ctr.container_type, tl('txa_unset')) }) +
        field({ name: 'gate_out_at', label: tl('txa_ctr_gate_out'), type: 'datetime-local', value: toLocalInput(ctr.gate_out_at) }) +
        field({ name: 'delivered_at', label: tl('txa_ctr_delivered'), type: 'datetime-local', value: toLocalInput(ctr.delivered_at) }) +
        field({ name: 'return_deadline', label: tl('txa_ctr_deadline'), type: 'date', value: ctr.return_deadline, hint: tl('txa_ctr_deadline_hint') }) +
        field({ name: 'return_location', label: tl('txa_ctr_location'), value: ctr.return_location, attrs: ' maxlength="120"' }) +
        field({ name: 'return_status', label: tl('txa_ctr_status'), type: 'select', options: opts('container_return_status', ctr.return_status) }) +
        field({ name: 'evidence_document_id', label: tl('txa_ctr_evidence'), type: 'select', options: evidenceOptions(c.docs, ctr.evidence_document_id), hint: tl('txa_ctr_evidence_hint') }) +
        field({ name: 'returned_at', label: tl('txa_ctr_returned_at'), type: 'datetime-local', value: toLocalInput(ctr.returned_at) }) +
        field({ name: 'waiver_reason', label: tl('txa_ctr_waiver'), value: ctr.waiver_reason, attrs: ' maxlength="500"' }) +
        field({ name: 'notes', label: tl('txa_notes'), type: 'textarea', rows: 2, value: ctr.notes, attrs: ' maxlength="1000"', full: true })
      ),
      onSubmit: function (form) {
        var row = {
          container_type: nn(fval(form, 'container_type')),
          gate_out_at: fromLocalInput(fval(form, 'gate_out_at')),
          delivered_at: fromLocalInput(fval(form, 'delivered_at')),
          return_deadline: nn(fval(form, 'return_deadline')),
          return_location: nn(fval(form, 'return_location')),
          return_status: fval(form, 'return_status') || 'pending',
          evidence_document_id: nn(fval(form, 'evidence_document_id')),
          returned_at: fromLocalInput(fval(form, 'returned_at')),
          waiver_reason: nn(fval(form, 'waiver_reason')),
          notes: nn(fval(form, 'notes'))
        };
        var ev = row.evidence_document_id ? c.docs.filter(function (d) { return d.id === row.evidence_document_id; })[0] : null;
        if (row.return_status === 'returned_verified') {
          if (!ev || ev.classification !== 'empty_return_receipt' || ['confirmed', 'reclassified'].indexOf(ev.classification_status) === -1) {
            return tl('txa_ctr_need_receipt', { kind: lbl('document_kind', 'empty_return_receipt') });
          }
        }
        if ((row.return_status === 'evidence_submitted' || row.return_status === 'disputed') && !row.evidence_document_id) return tl('txa_ctr_need_ev');
        if (row.return_status === 'waived' && !row.waiver_reason) return tl('txa_ctr_need_waiver');
        var p;
        if (ctrId) p = api.updateContainer(ctrId, row);
        else {
          var no = String(fval(form, 'container_no') || '').toUpperCase().replace(/[\s-]/g, '');
          if (!/^[A-Z]{4}[0-9]{7}$/.test(no)) return tl('txa_ctr_no_bad');
          row.container_no = no;
          p = api.addContainer(txId, row);
        }
        return p.then(function (r) {
          if (r.error) return errText(r.error);
          toast(T.common.saved, 'success'); after(); return true;
        });
      }
    });
  }

  /* documents */
  function findDoc(txId, id) { var c = TX_CACHE[txId]; return c ? c.docs.filter(function (d) { return d.id === id; })[0] : null; }
  function docOpen(id) {
    var doc = null;
    Object.keys(TX_CACHE).forEach(function (k) { doc = doc || TX_CACHE[k].docs.filter(function (d) { return d.id === id; })[0]; });
    var p = doc ? Promise.resolve({ data: doc }) : local(function (c) { return c.from('documents').select('id,storage_path').eq('id', id).maybeSingle(); });
    // open the tab synchronously (popup blockers), then point it at the signed URL
    var w = window.open('', '_blank');
    if (w) { try { w.opener = null; w.document.title = tl('txa_doc_opening'); } catch (e) { /* ignore */ } }
    p.then(function (r) {
      if (r.error || !r.data) { if (w) w.close(); return toast(r.error ? errText(r.error) : tl('txa_doc_missing'), 'error'); }
      return api.documentUrl(r.data, 120).then(function (u) {
        if (u.error || !u.data) { if (w) w.close(); return toast(u.error ? errText(u.error) : tl('txa_doc_open_fail'), 'error'); }
        if (w) { w.location.href = u.data; return; }
        openDialog({ title: tl('txa_doc_open'), noSubmit: true,
          body: '<p class="text-sm">' + esc(tl('txa_doc_blocked')) + '</p><p><a class="btn btn-primary" href="' + esc(u.data) + '" target="_blank" rel="noopener noreferrer">' + esc(tl('txa_doc_open')) + '</a></p>' });
      });
    });
  }
  function docClassify(txId, id, done) {
    var d = findDoc(txId, id); if (!d) return;
    var after = typeof done === 'function' ? done : rerender;
    var cur = d.classification || d.kind;
    openDialog({
      title: tl('txa_cls_title'), submit: tl('txa_cls_submit'),
      body: '<p class="text-sm"><strong>' + esc(d.original_name) + '</strong><br><span class="text-muted">' + esc(tl('txa_cls_declared', { kind: lbl('document_kind', d.kind) })) + '</span></p>' +
        alertBox('info', tl('txa_cls_info', { kind: lbl('document_kind', 'empty_return_receipt') })) +
        grid(
          field({ name: 'classification', label: tl('txa_cls_field'), type: 'select', options: opts('document_kind', cur), req: true }) +
          field({ name: 'status', label: tl('txa_cls_status'), type: 'select', options: opts('classification_status', d.classification_status === 'unreviewed' ? 'confirmed' : d.classification_status, false, ['confirmed', 'reclassified', 'ambiguous']) }) +
          field({ name: 'note', label: tl('txa_note'), type: 'textarea', rows: 2, value: d.classification_note, attrs: ' maxlength="1000"', full: true })
        ),
      onSubmit: function (form) {
        var cls = fval(form, 'classification'), st = fval(form, 'status');
        if (!cls) return T.common.required;
        if (st === 'confirmed' && cls !== d.kind) st = 'reclassified';
        return api.classifyDocument(id, cls, st, nn(fval(form, 'note'))).then(function (r) {
          if (r.error) return errText(r.error);
          toast(tl('txa_cls_saved'), 'success'); after(); return true;
        });
      }
    });
  }
  function docVisibility(txId, id, to, done) {
    var d = findDoc(txId, id); if (!d) return;
    var after = typeof done === 'function' ? done : rerender;
    var ask = to === 'client' ? askConfirm({ title: t('confirm_show_client_title'), text: t('confirm_show_client', { name: d.original_name }), okText: t('confirm_show_client_ok') }) : Promise.resolve(true);
    ask.then(function (yes) {
      if (!yes) return;
      api.setDocumentVisibility(id, to).then(function (r) {
        if (r.error) return toast(errText(r.error), 'error');
        toast(T.common.saved, 'success'); after();
      });
    });
  }
  function docVoid(txId, id, done) {
    var d = findDoc(txId, id); if (!d) return;
    var after = typeof done === 'function' ? done : rerender;
    openDialog({
      title: tl('txa_void_title'), submit: tl('txa_void_title'), danger: true,
      body: '<p class="text-sm"><strong>' + esc(d.original_name) + '</strong></p>' + alertBox('warning', tl('txa_void_info')) +
        field({ name: 'reason', label: tl('txa_void_reason'), type: 'textarea', rows: 2, req: true, attrs: ' maxlength="500"', full: true }),
      onSubmit: function (form) {
        var reason = nn(fval(form, 'reason'));
        if (!reason) return T.common.required;
        return api.voidDocument(id, reason).then(function (r) {
          if (r.error) return errText(r.error);
          toast(tl('txa_void_done'), 'success'); after(); return true;
        });
      }
    });
  }
  function docVersion(txId, id, done) {
    var d = findDoc(txId, id); if (!d) return;
    var after = typeof done === 'function' ? done : rerender;
    openDialog({
      title: tl('txa_ver_title'), submit: tl('txa_ver_submit'),
      body: '<p class="text-sm">' + esc(tl('txa_ver_lead', { name: d.original_name || '', n: num(d.version) })) + '</p>' +
        field({ name: 'file', label: tl('txa_file'), type: 'file', req: true, attrs: ' accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.csv"' }),
      onSubmit: function (form) {
        var f = form.elements.file && form.elements.file.files[0];
        if (!f) return T.common.required;
        return api.uploadDocument({ file: f, transactionId: txId, kind: d.kind, visibility: d.visibility, source: 'staff_scan', supersedesId: d.id }).then(function (r) {
          if (r.error) return errText(r.error);
          toast(tl('txa_ver_done'), 'success'); after(); return true;
        });
      }
    });
  }

  /* ------------------------------------------------------------------
     The one transaction screen (owner decision 2026-12-12 (4)): #txv/<id> (ops/tx-view.js) is THE screen; this page
     (#tx/<id>) stays as its «عرض كامل». The screen reuses this page's dialogs through OPS.txTools — wrapped, not
     copied. Each call takes an optional done(): it runs after a save instead of rerender(), so the screen reloads
     itself only (its chosen stage, drop log and files pane stay). The dialogs read TX_CACHE: prime() fills it first.
     Three sections exist for the screen only (txvOnly: the old page has its own cards for them): «بيانات المعاملة»,
     «الحاويات وإرجاع الفارغ» and «سجل الأحداث».
     ------------------------------------------------------------------ */
  function txPrime(tx, docs) {
    if (!tx || !tx.id || !UUID_RE.test(tx.id)) return;
    var c = TX_CACHE[tx.id] || {};
    c.tx = tx;
    if (Array.isArray(docs)) c.docs = docs; else if (!Array.isArray(c.docs)) c.docs = [];
    TX_CACHE[tx.id] = c;
  }
  // MRS_NOTE_REQUIRED in the current language (was the Arabic dictionary in both languages)
  function noteRequiredText() {
    if (api && typeof api.errorMessage === 'function') { try { var m = api.errorMessage({ message: 'MRS_NOTE_REQUIRED' }); if (m) return m; } catch (e) { /* below */ } }
    var d = api && api.i18n && api.i18n[isEn() ? 'en' : 'ar'];
    return (d && d.errors && d.errors.MRS_NOTE_REQUIRED) || T.common.required;
  }
  // the missing document kinds of an MRS_DOCS_MISSING answer, in words
  function docsMissingText(e) {
    var kinds = String(errField(e) || '').split(/[,\s{}"]+/).filter(Boolean).map(function (k) { return lbl('document_kind', k); });
    return kinds.join(isEn() ? ', ' : '، ') || T.common.none;
  }
  // «تصحيح المرحلة…»: the old page's free status form as a dialog — any stage this user may set (forward, or back with a
  // required reason). A manual move only: «تحت الفوترة» / «مغلقة» are never reached without this click (owner, 20 Nov 2026).
  function correctStage(tx, done) {
    var after = typeof done === 'function' ? done : rerender;
    if (!tx || !tx.id || tx.cancelled_at) return;
    var choices = statusChoices(tx);
    if (!choices.length) { toast(T.common.notAllowed, 'warning'); return; }
    var TS = (TX_CACHE[tx.id] || {}).steps || null;
    var order = ORDER.operational_status, cur = order.indexOf(tx.operational_status);
    var key = newKey();   // one key per dialog: a retried submit never moves twice
    openDialog({
      title: tl('txa_cs_title'), submit: tl('txa_cs_submit'),
      body: alertBox('info', tl('txa_cs_lead', { s: ownerStageDetail(tx.operational_status, TS) })) + grid(
        field({ name: 'status', label: tl('txa_cs_to'), type: 'select', req: true, full: true, options: '<option value="">' + esc(tl('txa_cs_pick')) + '</option>' + choices.map(function (c) {
          return '<option value="' + esc(c.code) + '" data-back="' + (c.back ? '1' : '') + '">' + esc(ownerStageDetail(c.code, TS)) + (c.back ? ' — ' + esc(tl('txa_cs_back')) : '') + '</option>';
        }).join('') }) +
        field({ name: 'note', label: tl('txa_cs_note'), type: 'textarea', rows: 2, full: true, attrs: ' maxlength="2000"', hint: tl('txa_cs_note_hint') })) +
        (cur < order.indexOf('operationally_complete') ? '<p class="form-hint">' + esc(tl('txa_cs_return_hint', { s: ownerStageDetail('operationally_complete', TS) })) + '</p>' : ''),
      onOpen: function (b) {
        var sel = b.querySelector('[name=status]'), note = b.querySelector('[name=note]');
        if (sel && note) sel.addEventListener('change', function () { var o = sel.selectedOptions && sel.selectedOptions[0]; note.required = !!(o && o.getAttribute('data-back')); });
      },
      onSubmit: function (form) {
        var st = fval(form, 'status'), note = nn(fval(form, 'note'));
        var opt = form.elements.status && form.elements.status.selectedOptions ? form.elements.status.selectedOptions[0] : null;
        if (!st) return tl('txa_cs_pick');
        if (!choices.some(function (c) { return c.code === st; })) return T.common.notAllowed;
        if (opt && opt.getAttribute('data-back') && !note) return noteRequiredText();
        return api.setTransactionStatus(tx.id, st, note, key).then(function (r) {
          if (r.error && errCode(r.error) === 'MRS_DOCS_MISSING') {
            var kindText = docsMissingText(r.error);
            // senior roles may override with a mandatory reason (the same rule as the old form); the dialog is replaced
            if (canAny(R.backward)) { docsOverride(tx.id, st, kindText, note, after); return false; }
            return t('docs_missing_block', { kinds: kindText });
          }
          if (r.error) return errText(r.error);
          if (r.replayedEarlier) { toast(tl('txa_cs_replayed'), 'warning'); after(); return true; }
          var ov = r.data && Array.isArray(r.data.docs_override) ? r.data.docs_override : [];
          if (ov.length) toast(t('docs_override_done', { s: ownerStageDetail(st, TS) }) + ' (' + ov.map(function (k) { return lbl('document_kind', k); }).join(isEn() ? ', ' : '، ') + ')', 'warning');
          else toast(tl('txa_cs_done', { s: ownerStageDetail(st, TS) }), 'success');
          after();
          return true;
        });
      }
    });
  }
  OPS.txTools = {
    prime: txPrime,
    // مخفي بقرار المالك 2026-12-14: the manual «إدخال يدوي» form (txNew) has no button any more; kept callable here only
    // (tests, and a later owner decision on shipments without a B/L) — no screen calls it
    manualNew: function () { txNew(); },
    edit: function (txId, done) { txEdit(txId, done); },
    token: function (txId, done) { txToken(txId, done); },
    containerAdd: function (txId, done) { containerDialog(txId, null, done); },
    containerEdit: function (txId, ctrId, done) { containerDialog(txId, ctrId, done); },
    docOpen: function (docId) { docOpen(docId); },
    docClassify: function (txId, docId, done) { docClassify(txId, docId, done); },
    docVisibility: function (txId, docId, to, done) { docVisibility(txId, docId, to === 'client' ? 'client' : 'internal', done); },
    docVoid: function (txId, docId, done) { docVoid(txId, docId, done); },
    docVersion: function (txId, docId, done) { docVersion(txId, docId, done); },
    addNote: function (txId, text) { return api.addNote(txId, text); },
    // the stages this user may set by hand at the transaction's branch ([] when cancelled)
    statusChoices: function (tx) { return tx && !tx.cancelled_at ? statusChoices(tx) : []; },
    correctStage: correctStage,
    docsMissingText: docsMissingText,
    mayOverride: function () { return canAny(R.backward); },
    docsOverride: function (txId, st, kindText, prefill, done) { docsOverride(txId, st, kindText, prefill, done); },
    // documents may be classified / shown / voided / versioned by the staff of the transaction's branch
    canDocs: function (tx) { return !!(tx && !tx.cancelled_at && canAt(tx.branch_id, R.staff)); },
    backHref: function () { return txBackHref(); },
    // the names of these users (the documents' uploader), as the old page's documents table shows them: {id: name}
    names: function (ids) {
      var list = (ids || []).filter(function (x, i, arr) { return x && arr.indexOf(x) === i; });
      return L.profiles(list).then(function () { var o = {}; list.forEach(function (x) { o[x] = who(x); }); return o; }, function () { return {}; });
    }
  };

  // «بيانات المعاملة» (#txv only): the old page's data + status cards as one folded section
  function txDataSection(box, tx, a) {
    txPrime(tx);
    var cancelled = !!tx.cancelled_at, LX = legacyTx();
    var reqP = tx.request_id ? L.requestRef(tx.request_id) : Promise.resolve({ data: null });
    var stepsP = typeof api.txStageSteps === 'function' ? api.txStageSteps([tx]).then(null, function () { return { data: {} }; }) : Promise.resolve({ data: {} });
    return Promise.all([reqP, L.profiles([tx.responsible_user_id].filter(Boolean)), stepsP]).then(function (res) {
      var req = res[0] && res[0].data, TS = ((res[2] && res[2].data) || {})[tx.id] || null;
      if (TX_CACHE[tx.id]) TX_CACHE[tx.id].steps = TS;
      var bl = blLabels(tx.mode);
      var rows = [
        [tl('txa_client'), tx.clients ? el('a', { href: '#client/' + tx.clients.id, text: tx.clients.name_ar }) : null],
        [tl('txa_request'), req ? el('a', { href: '#request/' + req.id }, dLtr(req.ref)) : null],
        [tl('txa_operation'), lbl('direction', tx.operation) + ' · ' + lbl('mode', tx.mode)], [tl('txa_service'), lbl('service', tx.service)],
        [tl('txa_pol'), tx.port_of_loading], [tl('txa_pod'), tx.port_of_discharge], [tl('txa_country'), tx.country],
        [tl('txa_goods'), tx.goods_description], [tl('txa_hs'), dLtr(tx.hs_code)], [tl('txa_line'), tx.shipping_line],
        [bl.master, dLtr(tx.bl_number)], 'house_bl_number' in tx ? [bl.house, dLtr(tx.house_bl_number)] : null,
        [tl('txa_decl_no'), dLtr(tx.declaration_no)], [tl('txa_decl_date'), tx.declaration_date ? fmtDate(tx.declaration_date) : null], [tl('txa_decl_type'), tx.declaration_type],
        [tl('txa_ctr_count'), fmtCount(tx.container_count)], [tl('txa_pkg_count'), tx.package_count != null ? fmtCount(tx.package_count) : null],
        [tl('txa_eta'), tx.eta ? fmtDate(tx.eta) : null], [tl('tx_responsible'), tx.responsible_user_id ? who(tx.responsible_user_id) : null],
        [tl('txa_notes'), tx.notes]
      ];
      var status = [
        [tl('txa_op_status_k'), cancelled ? pillNode('danger', cancelledText()) : stageNode(tx.operational_status, TS)],
        [tl('txa_fin_status'), badgeNode('financial_status', tx.financial_status)],
        [tl('txa_last_change_k'), fmtDateTime(tx.status_changed_at)]
      ];
      var kids = [el('h4', { class: 'txv-sec-title', text: tl('txa_sec_data') }), dKv(status), dKv(rows)];
      if (LX && typeof LX.detailRows === 'function') kids.push(dKv(LX.detailRows(tx, opsApi())));
      if (!cancelled && canAt(tx.branch_id, R.opsWriter)) {
        kids.push(el('div', { class: 'txv-sec-acts' }, [dBtn(tl('txa_edit_btn'), 'btn-secondary', function () { txPrime(tx); txEdit(tx.id, a && a.refresh); }, { 'data-act': 'txv-data-edit' })]));
      }
      box.appendChild(el('section', { class: 'txv-sec txv-sec-data' }, kids));
    });
  }
  // «الحاويات وإرجاع الفارغ» (#txv only): the old page's containers card (a Ro-Ro transaction shows its vehicle)
  function txContainersSection(box, tx, a) {
    var LX = legacyTx(), cancelled = !!tx.cancelled_at;
    if (tx.cargo_unit_type === 'roro' && LX) {
      box.appendChild(el('section', { class: 'txv-sec txv-sec-ctr' }, [el('h4', { class: 'txv-sec-title', text: LX.t('roro_card') }),
        dKv([[LX.t('k_chassis'), dLtr(tx.chassis_no)], [LX.t('k_plate'), dLtr(tx.vehicle_plate_no)]]), el('p', { class: 'form-hint', text: LX.t('roro_card_hint') })]));
      return null;
    }
    var c0 = TX_CACHE[tx.id];
    var docsP = c0 && c0.tx === tx && Array.isArray(c0.docs) && c0.docs.length ? Promise.resolve({ data: c0.docs }) : api.listDocuments({ transactionId: tx.id });
    return docsP.then(function (dr) {
      var docs = (dr && dr.data) || [];
      txPrime(tx, docs);
      var canTr = !cancelled && canAt(tx.branch_id, R.transportWriter);
      var done = a && a.refresh;
      var rows = (tx.containers || []).slice().sort(function (x, y) { return x.container_no < y.container_no ? -1 : 1; }).map(function (c) {
        var ev = docs.filter(function (d) { return d.id === c.evidence_document_id; })[0];
        var open = ['pending', 'evidence_submitted', 'disputed'].indexOf(c.return_status) !== -1;
        var late = open && c.return_deadline && c.return_deadline < todayISO(0);
        return el('tr', null, [
          el('td', null, dLtr(c.container_no)), el('td', { text: lbl('container_type', c.container_type) }),
          el('td', null, [c.return_deadline ? fmtDate(c.return_deadline) : T.common.none, late ? [' ', pillNode('danger', tl('late'))] : null]),
          el('td', { text: c.return_location || T.common.none }),
          el('td', null, [badgeNode('container_return_status', c.return_status), c.verified_at ? el('span', { class: 'adm-sub', text: tl('txa_ctr_verified', { who: who(c.verified_by), d: fmtDate(c.verified_at) }) }) : null]),
          el('td', null, ev ? dBtn(ev.original_name, 'btn-link', function () { docOpen(ev.id); }, { 'data-act': 'txv-ctr-ev' }) : (c.evidence_document_id ? tl('txa_ctr_ev_hidden') : T.common.none)),
          el('td', null, canTr ? dBtn(T.common.edit, 'btn-ghost', function () { txPrime(tx); containerDialog(tx.id, c.id, done); }, { 'data-act': 'txv-ctr-edit' }) : null)
        ]);
      });
      var acts = canTr ? [dBtn([svgIcon('plus'), tl('txa_ctr_add')], 'btn-secondary', function () { txPrime(tx); containerDialog(tx.id, null, done); }, { 'data-act': 'txv-ctr-add' })] : [];
      box.appendChild(el('section', { class: 'txv-sec txv-sec-ctr' }, [el('h4', { class: 'txv-sec-title', text: tl('txa_sec_containers') }),
        dTable([tl('txa_ctr_no'), tl('txa_ctr_type_k'), tl('txa_ctr_deadline'), tl('txa_ctr_location_k'), tl('txa_ctr_status'), tl('txa_ctr_evidence'), ''], rows),
        el('p', { class: 'form-hint', text: tl('txa_ctr_proof_hint', { kind: lbl('document_kind', 'empty_return_receipt') }) }),
        acts.length ? el('div', { class: 'txv-sec-acts' }, acts) : null]));
    });
  }
  // «سجل الأحداث» (#txv only): the append-only timeline + «إضافة ملاحظة»; a note reloads this section only
  function txLogSection(box, tx, a) {
    return Promise.all([api.listEvents(tx.id), api.listDocuments({ transactionId: tx.id, includeVoided: true })]).then(function (res) {
      var events = (res[0] && res[0].data) || [], docs = (res[1] && res[1].data) || [];
      var ids = events.map(function (e) { return e.actor; });
      return L.profiles(ids).then(function () {
        var sec = el('section', { class: 'txv-sec txv-sec-log' }, [el('h4', { class: 'txv-sec-title', text: tl('txa_sec_log') }), el('p', { class: 'form-hint', text: tl('txa_log_hint') })]);
        if (res[0] && res[0].error) sec.appendChild(dAlert('danger', errText(res[0].error)));
        else {
          var tpl = document.createElement('template');
          tpl.innerHTML = timeline(events, docs);   // timeline() escapes every value (the old page's markup)
          sec.appendChild(tpl.content);
        }
        // a note may be added on a cancelled transaction too (the old page's rule; the server's insert policy has no cancel check)
        if (canAt(tx.branch_id, R.staff)) {
          var ta = el('textarea', { class: 'form-control', id: 'txv-note-' + tx.id.slice(0, 8), name: 'note', rows: 2, maxlength: 2000, required: true });
          var btn = el('button', { class: 'btn btn-sm btn-primary', type: 'submit', 'data-act': 'txv-note-add', text: tl('txa_note_submit') });
          var form = el('form', { class: 'adm-note-form txv-note-form' }, [el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: ta.id, text: tl('txa_note_add') }), ta]), btn]);
          form.addEventListener('submit', function (e) {
            e.preventDefault();
            var n = nn(ta.value);
            if (!n) { toast(T.common.required, 'warning'); return; }
            btn.disabled = true;
            api.addNote(tx.id, n).then(function (r) {
              btn.disabled = false;
              if (r.error) { toast(errText(r.error), 'error'); return; }
              toast(tl('txa_note_done'), 'success');
              box.textContent = '';
              txLogSection(box, tx, a);
            });
          });
          sec.appendChild(form);
        }
        box.appendChild(sec);
      });
    });
  }
  if (!Array.isArray(OPS.txSections)) OPS.txSections = [];
  [{ id: 'tx_data', order: 1, txvOnly: true, render: txDataSection }, { id: 'tx_containers', order: 2, txvOnly: true, render: txContainersSection },
    { id: 'tx_log', order: 3, txvOnly: true, render: txLogSection }].forEach(function (s) {
    if (!OPS.txSections.some(function (x) { return x && x.id === s.id; })) OPS.txSections.push(s);
  });

  /* ------------------------------------------------------------------
     Clients
     ------------------------------------------------------------------ */
  function renderClients() {
    var f = S.filters.clients;
    var canW = canAny(R.opsWriter);
    return api.listClients({ orgId: S.orgId, search: f.search, active: f.inactive ? false : true, limit: WINDOW, offset: f.offset }).then(function (r) {
      // the Fasah number column: shown when a row carries the key (the database has the column)
      var fasahCol = (r.data || []).some(function (c) { return c && 'fasah_importer_no' in c; });
      var out = frag(dHead(viewLabel('clients'), t('clients_sub'),
        canW ? [dBtn([svgIcon('plus'), t('client_new')], 'btn-primary', function () { clientDialog(null); })] : null));
      var inactive = el('label', { class: 'check adm-tool-check' }, [el('input', { type: 'checkbox', checked: !!f.inactive,
        onchange: function (e) { f.inactive = e.target.checked; f.offset = 0; listState('clients').page = 0; rerender(); } }), ' ', t('show_inactive')]);
      out.appendChild(listView({
        key: 'clients', rows: r.data || [], total: r.count, error: r.error, serverSearch: true,
        placeholder: t('ph_clients'), empty: t('empty_clients'), tools: [inactive],
        href: function (c) { return '#client/' + c.id; },
        rowClass: function (c) { return c.is_active ? null : 'adm-voided'; },
        text: function (c) { return [c.name_ar, c.name_en, c.daftra_client_code, c.fasah_importer_no, c.cr_number, c.vat_number, c.phone, c.email, c.national_address_short].join(' '); },
        columns: [
          { id: 'name', label: t('col_name'), value: function (c) { return c.name_ar; }, cell: function (c) {
            return [el('a', { class: 'cell-main', href: '#client/' + c.id, text: c.name_ar }), c.name_en ? el('span', { class: 'cell-sub', dir: 'ltr', text: c.name_en }) : null]; } },
          { id: 'type', label: t('col_type'), value: function (c) { return lbl('client_type', c.client_type); }, cell: function (c) { return lbl('client_type', c.client_type); } },
          { id: 'daftra_code', label: t('col_daftra_code'), value: function (c) { return c.daftra_client_code; }, cell: function (c) { return dLtr(c.daftra_client_code); } }
        ].concat(fasahCol ? [
          // owner review 26 Nov (20261216008300): the Fasah importer number, only while the database has the column
          { id: 'fasah_no', label: t('col_fasah_no'), value: function (c) { return c.fasah_importer_no; }, cell: function (c) { return dLtr(c.fasah_importer_no); } }
        ] : []).concat([
          { id: 'port_category', label: t('col_port_category'), value: function (c) { return c.port_category ? lbl('client_port_category', c.port_category) : ''; },
            cell: function (c) { return c.port_category ? lbl('client_port_category', c.port_category) : T.common.none; } },
          { id: 'cr', label: t('col_cr'), value: function (c) { return c.cr_number; }, cell: function (c) { return dLtr(c.cr_number); } },
          { id: 'vat', label: t('col_vat'), value: function (c) { return c.vat_number; }, cell: function (c) { return dLtr(c.vat_number); } },
          { id: 'phone', label: t('col_phone'), value: function (c) { return c.phone; }, cell: function (c) { return dLtr(c.phone); } },
          { id: 'addr', label: t('col_short_addr'), value: function (c) { return c.national_address_short; }, cell: function (c) { return dLtr(c.national_address_short); } },
          { id: 'status', label: t('col_status'), value: function (c) { return c.is_active ? 0 : 1; }, cell: function (c) { return c.is_active ? pillNode('success', t('active')) : pillNode('danger', t('inactive')); } }
        ])
      }));
      return out;
    });
  }
  var CLIENT_CACHE = {};
  function renderClient(id) {
    // one stage list: the client's transactions show their owner step (txStageSteps), the internal stage in the tooltip
    var txP = api.listTransactions({ orgId: S.orgId, clientId: id, limit: 50 }).then(function (r) {
      var rows = (r && r.data) || [];
      if (!rows.length || typeof api.txStageSteps !== 'function') return r;
      return api.txStageSteps(rows).then(function (sr) { r.stageSteps = (sr && sr.data) || {}; return r; }, function () { return r; });
    });
    return Promise.all([api.getClient(id), txP, call('listClientAliases', id)]).then(function (res) {
      var r = res[0], c = r.data;
      if (r.error) return head('عميل', '', '', '#clients') + alertBox('danger', errText(r.error));
      if (!c) return head('عميل', '', '', '#clients') + alertBox('warning', 'العميل غير موجود أو لا تملك صلاحية عرضه.');
      CLIENT_CACHE[id] = c;
      var a = c.national_address || {};
      var html = head(esc(c.name_ar), esc(lbl('client_type', c.client_type)) + (c.is_active ? '' : ' · ' + pillHtml('danger', t('inactive'))),
        canAny(R.opsWriter) ? '<button class="btn btn-sm btn-primary" type="button" data-act="client-edit" data-id="' + esc(c.id) + '">' + T.common.edit + '</button>' : '', '#clients');
      html += '<div class="adm-cols">' + card('البيانات الأساسية', kv([
        ['الاسم بالعربية', c.name_ar], ['الاسم بالإنجليزية', c.name_en ? '<bdi dir="ltr">' + esc(c.name_en) + '</bdi>' : T.common.none, true],
        ['جهة الاتصال', c.contact_person], [t('client_classification_internal'), c.classification],
        [t('client_daftra_code'), ltr(c.daftra_client_code), true]].concat('fasah_importer_no' in c ? [[t('client_fasah_no'), ltr(c.fasah_importer_no), true]] : []).concat([
        [t('client_port_category'), c.port_category ? lbl('client_port_category', c.port_category) : T.common.none],
        ['السجل التجاري', ltr(c.cr_number), true], ['الرقم الضريبي', ltr(c.vat_number), true],
        ['الجوال', ltr(c.phone), true], ['البريد الإلكتروني', ltr(c.email), true], ['طريقة التواصل', lbl('contact_pref', c.preferred_contact)]
      ]))) + card('العنوان الوطني', kv([
        ['العنوان المختصر', ltr(c.national_address_short), true], ['رقم المبنى', a.building_no], ['الشارع', a.street], ['الحي', a.district],
        ['المدينة', a.city], ['الرمز البريدي', a.postal_code], ['الرقم الإضافي', a.additional_no], ['رقم الوحدة', a.unit_no]
      ])) + '</div>';
      if (c.notes) html += card('ملاحظات', '<p class="adm-pre">' + esc(c.notes) + '</p>');
      var tr = res[1];
      html += card('معاملات العميل', tr.error ? alertBox('danger', errText(tr.error)) : table(['المرجع', 'الفرع', 'العملية', 'الحالة التشغيلية', 'التاريخ', ''], (tr.data || []).map(function (t) {
        return '<tr><td>' + ltr(t.ref) + '</td><td>' + esc(t.branches && t.branches.name_ar) + '</td><td>' + esc(lbl('direction', t.operation)) + ' · ' + esc(lbl('mode', t.mode)) + '</td><td>' +
          (t.cancelled_at ? pillHtml('danger', cancelledText()) : stageHtml(t.operational_status, (tr.stageSteps || {})[t.id])) + '</td><td>' + fmtDate(t.created_at) + '</td><td><a class="btn btn-sm btn-ghost" href="#txv/' + esc(t.id) + '">' + T.common.view + '</a></td></tr>';
      })) + '<p class="form-hint">تظهر فقط معاملات الفروع المسموح لك بها.</p>');
      var tpl = document.createElement('template');
      tpl.innerHTML = html;
      var out = tpl.content;
      out.appendChild(aliasesCard(c, res[2]));
      var clientSections = el('div', { class: 'ops-client-sections' });
      out.appendChild(clientSections);
      renderClientSections(clientSections, c);
      if (!clientSections.children.length) clientSections.parentNode.removeChild(clientSections);
      return out;
    });
  }
  // G3.2 client identity: other spellings of the client's name (B/L, invoice, OCR) used by matchClient.
  // An alias belongs to one client per org (unique alias_norm); removing one never touches transactions.
  var ALIAS_SOURCES = ['manual', 'bl', 'invoice', 'ocr'];
  function aliasesCard(c, ar) {
    var canW = canAny(R.opsWriter);
    var rows = ar && !ar.error ? rowsOf(ar.data) : [];
    var body = [];
    if (ar && ar.error) body.push(dAlert('danger', apiErr(ar.error)));
    else {
      body.push(dTable([t('alias_col'), t('alias_source'), t('alias_added'), ''], rows.map(function (a) {
        return el('tr', null, [
          el('td', null, el('bdi', { text: a.alias || '' })),
          el('td', { text: t('alias_src_' + a.source) !== 'alias_src_' + a.source ? t('alias_src_' + a.source) : (a.source || T.common.none) }),
          el('td', null, [fmtWhen(a.created_at), a.created_by ? el('span', { class: 'adm-sub', text: who(a.created_by) }) : null]),
          el('td', null, canW ? dBtn(t('alias_remove'), 'btn-ghost adm-text-danger', function (b) {
            askConfirm({ title: t('alias_remove'), text: t('alias_remove_q', { a: a.alias || '' }), okText: t('alias_remove'), danger: true }).then(function (yes) {
              if (!yes) return;
              b.disabled = true;
              api.removeClientAlias(a.id).then(function (r) {
                b.disabled = false;
                if (r.error) return toast(apiErr(r.error), 'error');
                toast(t('alias_removed'), 'success'); rerender();
              });
            });
          }) : null)
        ]);
      }), t('alias_empty')));
    }
    if (canW && !(ar && ar.error)) {
      var input = el('input', { class: 'form-control', type: 'text', maxlength: 200, 'aria-label': t('alias_col'), placeholder: t('alias_ph'), autocomplete: 'off' });
      var src = el('select', { class: 'form-control adm-select', 'aria-label': t('alias_source') },
        ALIAS_SOURCES.map(function (k) { return el('option', { value: k, text: t('alias_src_' + k) }); }));
      var add = el('button', { class: 'btn btn-sm btn-primary', type: 'submit', text: t('alias_add') });
      var form = el('form', { class: 'adm-inline-row adm-alias-form', novalidate: true }, [input, src, add]);
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        e.stopPropagation();   // not one of the view's [data-form] forms
        var v = nn(input.value);
        if (!v) { input.focus(); return toast(T.common.required, 'warning'); }
        add.disabled = true;
        api.addClientAlias(c.id, v, src.value).then(function (r) {
          add.disabled = false;
          if (r.error) return toast(isAliasTaken(r.error) ? t('alias_duplicate') : apiErr(r.error), 'error');
          toast(t('alias_added_ok'), 'success'); rerender();
        });
      });
      body.push(form);
    }
    body.push(el('p', { class: 'form-hint', text: t('alias_hint') }));
    return dCard(t('alias_title'), body);
  }
  function clientDialog(id) {
    var c = id ? CLIENT_CACHE[id] : { client_type: 'business', is_active: true, national_address: {} };
    if (!c) return;
    var a = c.national_address || {};
    var legacyOk = canAny(R.opsWriter);
    openDialog({
      title: id ? 'تعديل بيانات العميل' : 'عميل جديد', wide: true,
      onOpen: function (b) {
        var fx = b.querySelector('[name=fasah_importer_no]'), fg = fx && fx.closest ? fx.closest('.form-group') : null;
        if (!fg) return;
        fg.setAttribute('data-fasah-no', '');
        fg.hidden = true;
        colReady('clients', 'fasah_importer_no').then(function (ok) { fg.hidden = !ok; });
      },
      body: grid(
        field({ name: 'client_type', label: 'نوع العميل', type: 'select', options: opts('client_type', c.client_type), req: true }) +
        field({ name: 'name_ar', label: 'الاسم بالعربية', value: c.name_ar, req: true, attrs: ' maxlength="160" minlength="2"' }) +
        field({ name: 'name_en', label: 'الاسم بالإنجليزية', value: c.name_en, ltr: true, attrs: ' maxlength="160"' }) +
        field({ name: 'contact_person', label: 'جهة الاتصال', value: c.contact_person, attrs: ' maxlength="120"' }) +
        field({ name: 'cr_number', label: 'السجل التجاري', value: c.cr_number, ltr: true, attrs: ' inputmode="numeric" maxlength="10"', hint: '10 أرقام' }) +
        field({ name: 'vat_number', label: 'الرقم الضريبي', value: c.vat_number, ltr: true, attrs: ' inputmode="numeric" maxlength="15"', hint: '15 رقمًا' }) +
        field({ name: 'phone', label: 'الجوال', value: c.phone, ltr: true, type: 'tel', attrs: ' maxlength="10"', hint: 'مثل 0551234567' }) +
        field({ name: 'email', label: 'البريد الإلكتروني', value: c.email, ltr: true, type: 'email', attrs: ' maxlength="160"' }) +
        field({ name: 'preferred_contact', label: 'طريقة التواصل المفضلة', type: 'select', options: opts('contact_pref', c.preferred_contact, 'غير محدد') }) +
        field({ name: 'classification', label: t('client_classification_internal'), value: c.classification, attrs: ' maxlength="60"' }) +
        // 20261201000100: category + Daftra client code (set_client_legacy_fields, ops writers — the roles that open this dialog)
        (legacyOk ? field({ name: 'port_category', label: t('client_port_category'), type: 'select',
          options: portCatOptions().map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === (c.port_category || '') ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') }) +
          field({ name: 'daftra_client_code', label: t('client_daftra_code'), value: c.daftra_client_code, ltr: true, attrs: ' maxlength="40" autocomplete="off"', hint: t('client_daftra_code_hint') }) : '') +
        // owner review 26 Nov (20261216008300): «رقم العميل في فسح»; hidden while the database lacks the column (onOpen)
        field({ name: 'fasah_importer_no', label: t('client_fasah_no'), value: c.fasah_importer_no, ltr: true, attrs: ' maxlength="30" autocomplete="off"', hint: t('client_fasah_no_hint') }) +
        field({ name: 'national_address_short', label: 'العنوان الوطني المختصر', value: c.national_address_short, ltr: true, attrs: ' maxlength="8"', hint: '4 أحرف ثم 4 أرقام، مثل RRRD2929' }) +
        field({ name: 'a_building_no', label: 'رقم المبنى', value: a.building_no, attrs: ' maxlength="10"' }) +
        field({ name: 'a_street', label: 'الشارع', value: a.street, attrs: ' maxlength="120"' }) +
        field({ name: 'a_district', label: 'الحي', value: a.district, attrs: ' maxlength="120"' }) +
        field({ name: 'a_city', label: 'المدينة', value: a.city, attrs: ' maxlength="80"' }) +
        field({ name: 'a_postal_code', label: 'الرمز البريدي', value: a.postal_code, attrs: ' maxlength="10"' }) +
        field({ name: 'a_additional_no', label: 'الرقم الإضافي', value: a.additional_no, attrs: ' maxlength="10"' }) +
        field({ name: 'a_unit_no', label: 'رقم الوحدة', value: a.unit_no, attrs: ' maxlength="10"' }) +
        field({ name: 'notes', label: 'ملاحظات', type: 'textarea', rows: 2, value: c.notes, attrs: ' maxlength="2000"', full: true }) +
        (id ? field({ name: 'is_active', label: 'العميل نشط', type: 'checkbox', value: c.is_active, full: true }) : '')
      ),
      onSubmit: function (form) {
        var western = function (s) { return s == null ? null : String(s).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); }).replace(/[\s-]/g, ''); };
        var row = {
          client_type: fval(form, 'client_type'), name_ar: nn(fval(form, 'name_ar')), name_en: nn(fval(form, 'name_en')),
          contact_person: nn(fval(form, 'contact_person')), cr_number: western(nn(fval(form, 'cr_number'))), vat_number: western(nn(fval(form, 'vat_number'))),
          phone: western(nn(fval(form, 'phone'))), email: nn(fval(form, 'email')), preferred_contact: nn(fval(form, 'preferred_contact')),
          classification: nn(fval(form, 'classification')),
          national_address_short: nn(fval(form, 'national_address_short')) ? String(fval(form, 'national_address_short')).trim().toUpperCase() : null,
          notes: nn(fval(form, 'notes'))
        };
        var addr = {};
        ['building_no', 'street', 'district', 'city', 'postal_code', 'additional_no', 'unit_no'].forEach(function (k) { var v = nn(fval(form, 'a_' + k)); if (v) addr[k] = v; });
        row.national_address = addr;
        if (id) row.is_active = !!fval(form, 'is_active');
        if (!row.name_ar || row.name_ar.length < 2) return 'اكتب اسم العميل بالعربية.';
        if (row.cr_number && !/^[0-9]{10}$/.test(row.cr_number)) return 'السجل التجاري يجب أن يكون 10 أرقام.';
        if (row.vat_number && !/^[0-9]{15}$/.test(row.vat_number)) return 'الرقم الضريبي يجب أن يكون 15 رقمًا.';
        if (row.phone && !/^0[0-9]{9}$/.test(row.phone)) return 'رقم الجوال يجب أن يبدأ بـ 0 ويتكون من 10 أرقام.';
        if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(row.email)) return 'البريد الإلكتروني غير صحيح.';
        if (row.national_address_short && !/^[A-Z]{4}[0-9]{4}$/.test(row.national_address_short)) return 'العنوان المختصر يجب أن يكون 4 أحرف إنجليزية ثم 4 أرقام.';
        // the Fasah importer number: sent only when its field is shown and the value changed
        var fxIn = form.querySelector('[name=fasah_importer_no]'), fxGrp = form.querySelector('[data-fasah-no]');
        if (fxIn && !(fxGrp && fxGrp.hidden)) {
          var fx = westernDigits(String(fxIn.value || '')).toUpperCase().replace(/\s+/g, '') || null;
          if (fx && !/^[A-Z0-9][A-Z0-9_./-]{0,29}$/.test(fx)) return t('client_bad_fasah_no');
          if (fx !== (c.fasah_importer_no || null)) row.fasah_importer_no = fx;
        }
        // category / Daftra code: only the changed keys, through set_client_legacy_fields ('' clears)
        var legacy = {};
        if (legacyOk) {
          var pc = nn(fval(form, 'port_category')), dc = westernDigits(nn(fval(form, 'daftra_client_code')));
          if (dc && !DAFTRA_CODE_RE.test(dc)) return t('client_bad_daftra_code');
          if (pc !== (c.port_category || null)) legacy.port_category = pc;
          if (dc !== (c.daftra_client_code || null)) legacy.daftra_client_code = dc;
        }
        var hasLegacy = Object.keys(legacy).length > 0;
        // editing: the category / code first (a taken code stops before anything is written); a new client: after the create
        var preP = id && hasLegacy ? call('setClientLegacyFields', id, legacy) : Promise.resolve({ data: null, error: null });
        return preP.then(function (lr) {
          if (lr.error) return apiErr(lr.error);
          var p;
          if (id) p = api.updateClient(id, row);
          else { row.org_id = S.orgId; p = api.createClient(row); }
          return p.then(function (r) {
            if (r.error) return r.error.code === 'DUPLICATE' ? 'يوجد عميل بنفس السجل التجاري أو الرقم الضريبي.' : errText(r.error);
            var postP = !id && hasLegacy && r.data ? call('setClientLegacyFields', r.data.id, legacy) : Promise.resolve({ error: null });
            return postP.then(function (pr) {
              if (pr.error) toast(t('client_legacy_failed', { e: apiErr(pr.error) }), 'warning');
              else if ((r.droppedColumns || []).indexOf('fasah_importer_no') !== -1) toast(t('client_fasah_no_not_saved'), 'warning');
              else toast(T.common.saved, 'success');
              if (!id && r.data) go('#client/' + r.data.id); else rerender();
              return true;
            });
          });
        });
      }
    });
  }

  /* ------------------------------------------------------------------
     Contact messages
     ------------------------------------------------------------------ */
  var MSG_CACHE = {};
  function renderMessages() {
    var f = S.filters.messages;
    return api.listContactMessages({ orgId: S.orgId, status: f.status || null, limit: WINDOW, offset: f.offset }).then(function (r) {
      var out = frag(dHead(viewLabel('messages'), t('messages_sub')));
      // G6b-1: the contact-form leads stay separate from the unified inbox (msg_*); a note link only, for msgRead roles
      if (canAny(R.msgRead) && opsView('inbox')) {
        out.appendChild(el('p', { class: 'text-sm text-muted adm-msg-inbox-note', 'data-msg-crosslink': 'inbox' }, [
          tx2('messages_inbox_note', 'هنا رسائل نموذج التواصل في الموقع. مراسلات البريد الإلكتروني وواتساب في صندوق المراسلات الموحد.'), ' ',
          el('a', { href: '#inbox', class: 'btn btn-sm btn-ghost', text: tx2('messages_inbox_link', 'صندوق المراسلات الموحد') })
        ]));
      }
      (r.data || []).forEach(function (m) { MSG_CACHE[m.id] = m; });
      out.appendChild(listView({
        key: 'messages', rows: r.data || [], total: r.count, error: r.error,
        placeholder: t('ph_messages'), empty: t('empty_messages'),
        tools: [filterSelect('messages', 'status', t('col_status'), statusOptions('contact_status'))],
        open: function (m) { msgView(m.id); },
        text: function (m) { return [m.ref, m.name, m.company, m.email, m.phone, lbl('subject', m.subject)].join(' '); },
        columns: [
          { id: 'ref', label: t('col_ref'), value: function (m) { return m.ref; }, cell: function (m) {
            return el('button', { class: 'adm-ref btn-link', type: 'button', 'data-act': 'msg-view', 'data-id': m.id }, el('bdi', { dir: 'ltr', text: m.ref || '—' })); } },
          { id: 'date', label: t('col_date'), desc: true, value: function (m) { return ts(m.created_at); }, cell: function (m) { return fmtWhen(m.created_at); } },
          { id: 'from', label: t('col_sender'), value: function (m) { return m.name; }, cell: function (m) { return twoLine(m.name, m.company); } },
          { id: 'subject', label: t('col_subject'), value: function (m) { return lbl('subject', m.subject); }, cell: function (m) { return lbl('subject', m.subject); } },
          { id: 'pref', label: t('col_pref'), value: function (m) { return lbl('contact_pref', m.preferred); }, cell: function (m) { return lbl('contact_pref', m.preferred); } },
          { id: 'status', label: t('col_status'), value: function (m) { return (ORDER.contact_status || []).indexOf(m.status); }, cell: function (m) { return badgeNode('contact_status', m.status); } }
        ]
      }));
      return out;
    });
  }
  function msgView(id) {
    var m = MSG_CACHE[id]; if (!m) return;
    L.profiles([m.handled_by]).then(function () {
      openDialog({
        title: 'رسالة ' + m.ref, wide: true, submit: m.status === 'closed' ? 'إعادة فتح' : 'تمت المعالجة',
        body: kv([
          ['الاسم', m.name], ['الشركة', m.company], ['الجوال', ltr(m.phone), true], ['البريد الإلكتروني', ltr(m.email), true],
          ['الموضوع', lbl('subject', m.subject)], ['رقم مرجعي ذكره المرسل', ltr(m.reference), true],
          ['التواصل المفضل', lbl('contact_pref', m.preferred)], ['التاريخ', fmtDateTime(m.created_at), true],
          ['الحالة', badge('contact_status', m.status) + (m.handled_by ? ' — ' + esc(who(m.handled_by)) + '، ' + fmtDateTime(m.handled_at) : ''), true]
        ]) + '<div class="adm-message adm-pre">' + esc(m.message) + '</div>' +
          (m.status === 'new' ? '<div class="btn-group mt-2"><button class="btn btn-sm btn-ghost" type="button" data-dlg="msg-progress">بدء المعالجة</button></div>' : ''),
        onOpen: function (body) {
          var b = body.querySelector('[data-dlg=msg-progress]');
          if (b) b.addEventListener('click', function () {
            api.setContactStatus(id, 'in_progress').then(function (r) {
              if (r.error) return dialogError(errText(r.error));
              toast('الرسالة قيد المعالجة.', 'success'); closeDialog(); rerender();
            });
          });
        },
        onSubmit: function () {
          return api.setContactStatus(id, m.status === 'closed' ? 'in_progress' : 'closed').then(function (r) {
            if (r.error) return errText(r.error);
            toast(T.common.saved, 'success'); rerender(); return true;
          });
        }
      });
    });
  }

  /* ------------------------------------------------------------------
     Import batches
     ------------------------------------------------------------------ */
  function renderImports() {
    var f = S.filters.imports;
    return L.listImportBatches(f).then(function (r) {
      var out = frag(dHead(viewLabel('imports'), t('imports_sub'), [el('a', { class: 'btn btn-sm btn-primary', href: 'bulk-upload.html' }, [svgIcon('plus'), t('imports_new')])]));
      out.appendChild(listView({
        key: 'imports', rows: r.data || [], total: r.count, error: r.error, serverSearch: true,
        placeholder: t('ph_imports'), empty: t('empty_imports'),
        tools: [filterSelect('imports', 'status', t('col_status'), statusOptions('batch_status'))],
        href: function (b) { return '#import/' + b.id; },
        text: function (b) { return [b.ref, b.file_name, b.clients && b.clients.name_ar, lbl('batch_status', b.status)].join(' '); },
        columns: [
          { id: 'ref', label: t('col_ref'), value: function (b) { return b.ref; }, cell: function (b) { return refCell(b.ref, '#import/' + b.id); } },
          { id: 'file', label: t('col_file'), value: function (b) { return b.file_name; }, cell: function (b) { return [el('bdi', { class: 'cell-main', text: b.file_name || '—' }), el('span', { class: 'cell-sub', text: fmtSize(b.file_size) })]; } },
          { id: 'client', label: t('col_client'), value: function (b) { return b.clients && b.clients.name_ar; }, cell: function (b) { return b.clients ? b.clients.name_ar : null; } },
          { id: 'rows', label: t('col_rows'), num: true, value: function (b) { return b.total_rows; }, cell: function (b) { return el('span', { class: 'num', text: fmtCount(b.total_rows) }); } },
          { id: 'ok', label: t('col_committed'), num: true, value: function (b) { return b.committed_rows; }, cell: function (b) { return el('span', { class: 'num', text: fmtCount(b.committed_rows) }); } },
          { id: 'skip', label: t('col_skipped'), num: true, value: function (b) { return b.skipped_rows; }, cell: function (b) { return el('span', { class: 'num', text: fmtCount(b.skipped_rows) }); } },
          { id: 'status', label: t('col_status'), value: function (b) { return b.status; }, cell: function (b) { return badgeNode('batch_status', b.status); } },
          { id: 'date', label: t('col_date'), desc: true, value: function (b) { return ts(b.created_at); }, cell: function (b) { return fmtWhen(b.created_at); } }
        ]
      }));
      return out;
    });
  }
  function renderImport(id) {
    return Promise.all([L.getImportBatch(id), api.listImportRows(id)]).then(function (res) {
      var b = res[0].data;
      if (res[0].error) return head('دفعة', '', '', '#imports') + alertBox('danger', errText(res[0].error));
      if (!b) return head('دفعة', '', '', '#imports') + alertBox('warning', 'الدفعة غير موجودة أو لا تملك صلاحية عرضها.');
      var rows = res[1].data || [];
      return L.profiles([b.created_by, b.committed_by]).then(function () {
        var canW = canAny(R.opsWriter) && b.status === 'draft';
        var actions = canW ? '<button class="btn btn-sm btn-primary" type="button" data-act="imp-commit" data-id="' + esc(b.id) + '">اعتماد الصفوف الصالحة</button>' +
          '<button class="btn btn-sm btn-secondary adm-btn-danger" type="button" data-act="imp-cancel" data-id="' + esc(b.id) + '">إلغاء الدفعة</button>' : '';
        var html = head('دفعة ' + ltr(b.ref), '<bdi>' + esc(b.file_name) + '</bdi> · ' + badge('batch_status', b.status), actions, '#imports');
        html += '<div class="adm-cols">' + card('بيانات الدفعة', kv([
          ['الملف', '<bdi>' + esc(b.file_name) + '</bdi> (' + fmtSize(b.file_size) + ')', true],
          ['بصمة الملف (SHA-256)', '<code class="adm-hash" dir="ltr">' + esc(b.file_fingerprint) + '</code>', true],
          ['الأوراق', (b.sheet_names || []).join('، ')], ['العميل', b.clients ? b.clients.name_ar : T.common.none],
          ['أنشأها', who(b.created_by) + ' · ' + fmtDateTime(b.created_at)],
          ['اعتمدها', b.committed_by ? who(b.committed_by) + ' · ' + fmtDateTime(b.committed_at) : T.common.none]
        ])) + card('الملخص', kv([
          ['إجمالي الصفوف', num(b.total_rows || rows.length), true], ['تحوّل إلى طلبات', num(b.committed_rows), true], ['تم تجاهله', num(b.skipped_rows), true],
          ['به أخطاء', num(rows.filter(function (x) { return x.row_status === 'error'; }).length), true],
          ['مكرر محتمل', num(rows.filter(function (x) { return x.row_status === 'duplicate'; }).length), true]
        ]) + '<p class="form-hint">الصفوف المكررة تحتاج قرارًا بشريًا من صفحة الرفع الجماعي قبل الاعتماد.</p>') + '</div>';
        html += card('الصفوف', res[1].error ? alertBox('danger', errText(res[1].error)) : table(['الورقة', 'الصف', 'معرّف المصدر', 'الحالة', 'القرار', 'الأخطاء', 'مكرر من'], rows.map(function (x) {
          var errs = Array.isArray(x.validation_errors) ? x.validation_errors : [];
          return '<tr><td>' + esc(x.sheet_name || T.common.none) + '</td><td>' + num(x.row_no) + '</td><td><code class="adm-hash" dir="ltr" title="' + esc(x.source_row_id) + '">' + esc(String(x.source_row_id || '').slice(0, 12) + '…' + String(x.source_row_id || '').split(':').slice(1).join(':')) + '</code></td><td>' +
            badge('import_row_status', x.row_status) + '</td><td>' + esc(x.decision === 'accept' ? 'قبول' : x.decision === 'skip' ? 'تجاهل' : T.common.none) + '</td><td>' +
            (errs.length ? errs.map(function (e) { return esc(api.i18n && api.i18n.ar.errors[e.code] ? api.i18n.ar.errors[e.code].replace('{f}', (api.i18n.ar.fields[e.field] || e.field || '')) : (e.message || e.code || '')); }).join('<br>') : T.common.none) +
            (Array.isArray(x.corrections) && x.corrections.length ? '<span class="adm-sub">صُحّح ' + num(x.corrections.length) + ' مرة</span>' : '') +
            '</td><td>' + ltr(x.duplicate_of) + '</td></tr>';
        })));
        return html;
      });
    });
  }
  function impCommit(id) {
    openDialog({
      title: 'اعتماد الدفعة', submit: 'اعتماد',
      body: alertBox('info', 'ستتحول الصفوف الصالحة إلى طلبات خدمة. الصفوف التي بها أخطاء أو مكررة تبقى بانتظار القرار، ولا يُستورد أي صف مرتين.'),
      onSubmit: function () {
        return api.importCommit(id).then(function (r) {
          if (r.error) return errText(r.error);
          var d = r.data || {}, items = d.items || [];
          openDialog({
            title: 'نتيجة الاعتماد', noSubmit: true, wide: true,
            body: kv([['تحوّل إلى طلبات', num(d.committed != null ? d.committed : items.length), true], ['تم تجاهله', num(d.skipped), true],
              ['مكرر محتمل', num(d.duplicates), true], ['به أخطاء', num(d.errors), true]]) +
              (items.length ? alertBox('warning', 'رموز التتبع تظهر هنا مرة واحدة فقط. انسخها الآن إن كنت ستسلّمها للعميل.') +
                table(['الصف', 'مرجع الطلب', 'رمز التتبع'], items.map(function (it) {
                  return '<tr><td>' + esc(it.sheet || '') + ' / ' + num(it.row_no) + '</td><td>' + ltr(it.ref) + '</td><td><code dir="ltr">' + esc(it.tracking_token) + '</code></td></tr>';
                })) : '')
          });
          rerender();
          return false;
        });
      }
    });
  }
  function impCancel(id) {
    askConfirm({ title: t('confirm_cancel_batch_title'), text: t('confirm_cancel_batch'), okText: t('confirm_cancel_batch_ok'), danger: true }).then(function (yes) {
      if (!yes) return;
      api.cancelImportBatch(id).then(function (r) {
        if (r.error) return toast(errText(r.error), 'error');
        toast(t('batch_cancelled'), 'success'); rerender();
      });
    });
  }

  /* ==================================================================
     G2 console: org settings, branches, members & invitations, audit
     log, client errors, active-org switcher.
     Every server/user value goes in through textContent / attributes on
     nodes built with el(); innerHTML is used only for icon() constants.
     MarsaApi G2 functions are called through call() so a missing one
     shows a clear error instead of throwing.
     ================================================================== */
  function t(k, vars) {
    var I = window.MarsaI18n, key = 'admin.' + k;
    if (!I || typeof I.t !== 'function') return k;
    var s = I.t(key, vars);
    return s === key ? k : s;
  }
  // same as t(); for scopes where a local `t` (a transaction row) shadows the helper
  function tl(k, vars) { return t(k, vars); }
  function viewLabel(id) {
    var k = 'view_' + id, s = t(k);
    if (s !== k) return s;
    var ov = !T.views[id] && opsView(id), I = window.MarsaI18n;
    if (ov && ov.titleKey && I && typeof I.t === 'function') { var x = I.t(ov.titleKey); if (x && x !== ov.titleKey) return x; }
    return T.views[id] || id;
  }
  function isEn() { var I = window.MarsaI18n; return !!(I && typeof I.lang === 'function' && I.lang() === 'en'); }
  function roleLabel(code) { var k = 'role_' + code, s = t(k); return isEn() && s !== k ? s : lbl('role', code); }
  function branchName(id) {
    var b = S.branches.filter(function (x) { return x.id === id; })[0];
    return b ? ((isEn() && b.name_en) || b.name_ar) : null;
  }

  // --- DOM helpers ---------------------------------------------------
  var BOOL_PROPS = { hidden: 1, disabled: 1, checked: 1, required: 1, readOnly: 1, selected: 1, multiple: 1 };
  function append(n, kids) {
    (Array.isArray(kids) ? kids : [kids]).forEach(function (c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) return append(n, c);
      n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    });
    return n;
  }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag), value;
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = String(v);
      else if (k === 'value') value = v;
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (BOOL_PROPS[k]) n[k] = true;
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    append(n, kids);
    if (value !== undefined) n.value = String(value);   // after <option>s exist
    return n;
  }
  function frag(kids) { return append(document.createDocumentFragment(), kids); }
  function svgIcon(name) { var tpl = document.createElement('template'); tpl.innerHTML = icon(name); return tpl.content.firstChild; }  // constant markup
  function dBtn(label, cls, onClick, attrs) {
    var a = Object.assign({ class: 'btn btn-sm ' + (cls || 'btn-ghost'), type: 'button' }, attrs || {});
    var b = el('button', a, label);
    if (onClick) b.addEventListener('click', function (e) { e.preventDefault(); onClick(b, e); });
    return b;
  }
  function dHead(title, sub, actions) {
    return el('div', { class: 'adm-head' }, [
      el('div', { class: 'adm-head-title' }, el('div', null, [el('h2', { class: 'adm-title', text: title }), sub ? el('p', { class: 'text-sm text-muted', text: sub }) : null])),
      actions && actions.length ? el('div', { class: 'btn-group adm-head-actions' }, actions) : null
    ]);
  }
  function dCard(title, body, actions, cls) {
    return el('div', { class: 'card card-flush adm-card' + (cls ? ' ' + cls : '') }, [
      el('div', { class: 'card-header' }, [el('h3', { text: title }), actions && actions.length ? el('div', { class: 'btn-group' }, actions) : null]),
      el('div', { class: 'card-body' }, body)
    ]);
  }
  function dAlert(type, text) {
    return el('div', { class: 'alert alert-' + type, role: type === 'danger' ? 'alert' : 'status' }, [svgIcon('info'), el('div', { text: text })]);
  }
  function dBadge(tone, text) { return pillNode(TONE[tone] || tone, text); }
  function dLtr(v) { return v ? el('bdi', { dir: 'ltr', class: 'num', text: v }) : T.common.none; }
  function dKv(rows) {
    return el('ul', { class: 'kv' }, rows.filter(Boolean).map(function (r) {
      var v = r[1];
      return el('li', null, [el('span', { class: 'k', text: r[0] }), el('span', { class: 'v' }, v == null || v === '' ? T.common.none : v)]);
    }));
  }
  function dTable(headers, rows, emptyText) {
    var body = el('tbody', null, rows.length ? rows : el('tr', null, el('td', { colspan: headers.length, class: 'adm-empty', text: emptyText || T.common.empty })));
    return el('div', { class: 'table-wrap' }, el('table', { class: 'table table-striped adm-table' }, [
      el('thead', null, el('tr', null, headers.map(function (h) { return el('th', { scope: 'col', text: h }); }))), body
    ]));
  }
  function dField(o) {
    // o: {name, label, type, value, req, hint, options:[[value,label]], full, ltr, readOnly, max, placeholder, rows, autocomplete}
    var id = 'adg-' + o.name, ctl;
    if (o.type === 'checkbox') {
      return el('div', { class: 'form-group' + (o.full ? ' adm-full' : '') }, [
        el('label', { class: 'check' }, [el('input', { type: 'checkbox', id: id, name: o.name, checked: !!o.value }), ' ', o.label]),
        o.hint ? el('span', { class: 'form-hint', text: o.hint }) : null
      ]);
    }
    var common = { class: 'form-control', id: id, name: o.name, required: !!o.req, dir: o.ltr ? 'ltr' : null, placeholder: o.placeholder || null };
    if (o.type === 'select') {
      ctl = el('select', common, (o.options || []).map(function (p) { return el('option', { value: p[0], text: p[1] }); }));
      ctl.value = o.value == null ? '' : String(o.value);
    } else if (o.type === 'textarea') {
      ctl = el('textarea', Object.assign(common, { rows: o.rows || 2, maxlength: o.max || null }));
      ctl.value = o.value == null ? '' : String(o.value);
    } else {
      ctl = el('input', Object.assign(common, {
        type: o.type || 'text', maxlength: o.max || null, readOnly: !!o.readOnly, autocomplete: o.autocomplete || null,
        value: o.value == null ? '' : o.value
      }));
    }
    return el('div', { class: 'form-group' + (o.full ? ' adm-full' : '') }, [
      el('label', { class: 'form-label', for: id }, [o.label, o.req ? el('span', { class: 'req', 'aria-hidden': 'true', text: ' *' }) : null]),
      ctl, o.hint ? el('span', { class: 'form-hint', text: o.hint }) : null
    ]);
  }
  function dGrid(kids) { return el('div', { class: 'adm-form-grid' }, kids); }
  function fmtWhen(v, withTime) {
    if (!v) return T.common.none;
    var d = new Date(v); if (isNaN(d)) return String(v);
    var I = window.MarsaI18n;
    if (I && typeof I.fmtDate === 'function') { try { return I.fmtDate(d, { time: !!withTime }); } catch (e) { /* fall through */ } }
    try {
      return d.toLocaleString(isEn() ? 'en-GB' : DATE_LOCALE, withTime ? { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (e) { return d.toISOString().replace('T', ' ').slice(0, withTime ? 16 : 10); }
  }

  // --- API plumbing --------------------------------------------------
  function call(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (!api || typeof api[name] !== 'function') return Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE', message: t('api_missing', { fn: name }) } });
    return Promise.resolve().then(function () { return api[name].apply(api, args); }).then(function (r) {
      return r && typeof r === 'object' && ('data' in r || 'error' in r) ? r : { data: r == null ? null : r, error: null };
    }, function (e) { return { data: null, error: { message: errText(e) } }; });
  }
  function rowsOf(d) { return Array.isArray(d) ? d : (d && (d.rows || d.items || d.data)) || []; }
  function errCode(e) {
    if (!e) return null;
    if (e.code && /^MRS_/.test(e.code)) return e.code;
    var m = e.raw && e.raw.message;
    return /^MRS_[A-Z_]+$/.test(m || '') ? m : (e.code || null);
  }
  function errField(e) { return e ? (e.field || (e.raw && (e.raw.details || e.raw.detail)) || null) : null; }
  // client_aliases: the trigger refuses a taken alias as MRS_INVALID 'alias_taken' (the unique index → DUPLICATE)
  function isAliasTaken(e) { return errCode(e) === 'DUPLICATE' || (errCode(e) === 'MRS_INVALID' && errField(e) === 'alias_taken'); }
  // rough client-side form of app.norm_name (letters / digits, Arabic letter variants folded) — only to tell
  // "already this client's alias" apart from "another client's"; the server stays the authority
  function aliasKey(v) {
    return String(v == null ? '' : v).toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/[^0-9a-z\u0621-\u064a]+/g, '');
  }
  function isForbidden(e) { var c = errCode(e); return c === 'MRS_FORBIDDEN' || c === 'RLS' || c === 'MRS_RLS' || c === '42501' || c === 'MRS_MFA_REQUIRED'; }
  // the server refused for a missing second step (session aal1): switch to the MFA gate once
  var mfaGateShown = false;
  function mfaGateSoon() {
    if (mfaGateShown) return;
    mfaGateShown = true;
    setTimeout(function () { showGate('mfa'); }, 0);
  }
  function apiErr(e) {
    var c = errCode(e);
    if (c === 'MRS_MFA_REQUIRED') { mfaGateSoon(); return errText(e); }
    if (c === 'MRS_UNKNOWN_RESULT') return t('unknown_result');
    if (c === 'MRS_IN_PROGRESS') return t('in_progress');
    if (c === 'MRS_IDEMPOTENCY_CONFLICT') return t('idem_conflict');
    if (c === 'MRS_UNAVAILABLE') return e.message;
    if (isForbidden(e)) return t('forbidden');
    return errText(e);
  }
  // Idempotency: one key per scope, kept while the payload is unchanged and the
  // last answer was not definite (MRS_UNKNOWN_RESULT / MRS_IN_PROGRESS), so a
  // retry after a lost response replays instead of creating a duplicate.
  var IDEM = {};
  function newKey() {
    if (api && typeof api.newIdemKey === 'function') return api.newIdemKey();
    if (api && api.util && api.util.uuid) return api.util.uuid();
    return window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : null;
  }
  function idemKey(scope, payload) {
    var sig = JSON.stringify(payload), c = IDEM[scope];
    if (!c || c.sig !== sig) c = IDEM[scope] = { sig: sig, key: newKey() };
    return c.key;
  }
  function idemSettle(scope, err) {
    var c = errCode(err);
    if (c !== 'MRS_UNKNOWN_RESULT' && c !== 'MRS_IN_PROGRESS') delete IDEM[scope];
  }

  // --- roles ---------------------------------------------------------
  var BM_MANAGED = ['clearance_staff', 'transport_staff', 'accountant'];
  var INVITE_ROLES_ADMIN = ['admin', 'supervisor', 'operations_manager', 'branch_manager', 'accounts_manager', 'accountant', 'clearance_staff', 'transport_staff', 'client'];
  // three sign-in tiers (owner decision, migration 20261215000100_team_tiers.sql): the organisation OWNER (one
  // org-wide admin membership with is_owner) / MANAGEMENT (admin, branch_manager, supervisor) / EMPLOYEES (below);
  // the «الفريق» panels and their invite dialogs follow these two lists (clients keep their own card)
  var TEAM_MANAGEMENT = ['admin', 'branch_manager', 'supervisor'];
  var TEAM_EMPLOYEES = ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager'];
  function isOrgAdmin() { return S.memberships.some(function (m) { return m.role === 'admin' && !m.branch_id; }); }
  // The org owner as the server sees it (app.is_org_owner): my_context's is_owner is already the EFFECTIVE value
  // (the owner row, or — LEGACY — every org-wide admin while the org has no active owner). A database without the
  // flag yet (no is_owner key at all) keeps today's behaviour: every org-wide admin.
  function isOrgOwner() {
    var mine = S.memberships.filter(function (m) { return m.role === 'admin' && !m.branch_id; });
    if (!mine.length) return false;
    if (mine.every(function (m) { return !('is_owner' in m); })) return true;
    return mine.some(function (m) { return m.is_owner === true; });
  }
  // the flagged owner row of a member list (active or not), or null
  function flaggedOwner(rows) { return (rows || []).filter(function (m) { return m.is_owner === true; })[0] || null; }
  // owner_transfer needs a REAL owner (no legacy fallback): the flagged, active owner row is this user's own
  function isRealOwner(rows) {
    var o = flaggedOwner(rows);
    return !!(o && o.is_active && isMe(o) && o.role === 'admin' && !o.branch_id && isOrgOwner());
  }
  function managedBranches() {
    return S.memberships.filter(function (m) { return m.role === 'branch_manager' && m.branch_id; }).map(function (m) { return m.branch_id; });
  }
  // the owner invites every role; another org admin every role but 'admin'; a branch manager its branch roles + clients
  function inviteRoles() {
    if (isOrgAdmin()) return isOrgOwner() ? INVITE_ROLES_ADMIN : INVITE_ROLES_ADMIN.filter(function (r) { return r !== 'admin'; });
    return managedBranches().length ? BM_MANAGED.concat(['client']) : [];
  }
  function isMe(m) { return !!(m.is_me || (S.ctx && m.user_id === S.ctx.user_id)); }
  // UI mirror of app.can_manage_member: nobody manages their own row or the owner's row; admins only the owner;
  // org admins every other role; a branch manager BM_MANAGED in its branches. The server's can_manage (when the
  // row carries it) may only narrow this.
  function canManageMember(m) {
    if (isMe(m) || m.is_owner === true) return false;
    var local = m.role === 'admin' ? isOrgOwner() :
      (isOrgAdmin() || (BM_MANAGED.indexOf(m.role) !== -1 && managedBranches().indexOf(m.branch_id) !== -1));
    return typeof m.can_manage === 'boolean' ? (m.can_manage && local) : local;
  }
  function refreshBranches() {
    return api.listBranches(S.orgId).then(function (r) {
      if (!r.error) S.branches = (r.data || []).filter(function (b) { return b.org_id === S.orgId; });
      return r;
    });
  }

  /* ------------------------------------------------------------------
     المؤسسة — org identity & settings (admin_update_org whitelist)
     ------------------------------------------------------------------ */
  var HEX_RE = /^#[0-9a-fA-F]{6}$/;
  // ORG LOGO (20261202000100): «شعار المؤسسة» — preview (MarsaApi.orgLogoUrl, signed), upload (PNG / JPG / WEBP, ≤ 1 MB)
  // and remove through MarsaApi.uploadOrgLogo / removeOrgLogo (org admin; the storage policies + admin_update_org are
  // the gate, this check is only for a clear message). After a change the header logo follows: 'marsa:orglogochange'
  // makes MarsaShell re-read my_context.
  var LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'], LOGO_MAX_BYTES = 1048576;
  function logoFileError(f) {
    if (!f) return t('org_logo_err_required');
    if (LOGO_TYPES.indexOf(String(f.type || '').toLowerCase()) === -1) return t('org_logo_err_type');
    if (!(f.size > 0)) return t('org_logo_err_empty');
    if (f.size > LOGO_MAX_BYTES) return t('org_logo_err_size');
    return null;
  }
  function logoApiErr(e) {
    var c = errCode(e);
    if (c === 'MRS_LOGO_TYPE') return t('org_logo_err_type');
    if (c === 'MRS_LOGO_TOO_LARGE') return t('org_logo_err_size');
    if (c === 'MRS_UPLOAD') return t('org_logo_err_upload');
    return apiErr(e);
  }
  function orgLogoChanged(orgId, path) {
    try { window.dispatchEvent(new CustomEvent('marsa:orglogochange', { detail: { orgId: orgId, logo_path: path } })); } catch (e) { /* old browser */ }
  }
  function orgLogoCard(st) {
    var orgId = S.orgId;
    var path = typeof st.logo_path === 'string' && st.logo_path ? st.logo_path : null;
    var img = el('img', { class: 'adm-logo-img', alt: t('org_logo_alt') });
    img.hidden = true;
    var note = el('p', { class: 'text-sm text-muted adm-logo-empty', text: path ? t('org_logo_loading') : t('org_logo_none') });
    var fileIn = el('input', { type: 'file', id: 'adg-logo-file', name: 'logo_file', class: 'form-control', accept: LOGO_TYPES.join(',') });
    var msg = el('p', { class: 'form-error', role: 'alert', hidden: true });
    var upBtn = el('button', { class: 'btn btn-primary', type: 'button', text: t('org_logo_upload') });
    var rmBtn = path ? el('button', { class: 'btn btn-ghost', type: 'button', text: t('org_logo_remove') }) : null;
    img.addEventListener('load', function () { img.hidden = false; note.hidden = true; });
    img.addEventListener('error', function () { img.hidden = true; img.removeAttribute('src'); note.textContent = t('org_logo_unavailable'); note.hidden = false; });
    if (path) {
      call('orgLogoUrl', path).then(function (r) {
        if (r.error || !r.data) { note.textContent = t('org_logo_unavailable'); return; }
        img.src = r.data;
      });
    }
    function busy(on) { upBtn.disabled = on; fileIn.disabled = on; if (rmBtn) rmBtn.disabled = on; }
    function showErr(text) { msg.textContent = text; msg.hidden = false; }
    fileIn.addEventListener('change', function () { var f = fileIn.files && fileIn.files[0], bad = f ? logoFileError(f) : null; msg.hidden = !bad; if (bad) msg.textContent = bad; });
    upBtn.addEventListener('click', function () {
      msg.hidden = true;
      var f = fileIn.files && fileIn.files[0], bad = logoFileError(f);
      if (bad) return showErr(bad);
      busy(true);
      call('uploadOrgLogo', orgId, f).then(function (r) {
        busy(false);
        if (r.error) return showErr(logoApiErr(r.error));
        toast(t('org_logo_saved'), 'success');
        orgLogoChanged(orgId, r.data && r.data.logo_path || null);
        swapCard(r.data && r.data.logo_path || null);
      });
    });
    if (rmBtn) rmBtn.addEventListener('click', function () {
      msg.hidden = true;
      askConfirm({ title: t('org_logo_remove_title'), text: t('org_logo_remove_text'), okText: t('org_logo_remove'), danger: true }).then(function (yes) {
        if (!yes) return;
        busy(true);
        call('removeOrgLogo', orgId).then(function (r) {
          busy(false);
          if (r.error) return showErr(logoApiErr(r.error));
          toast(t('org_logo_removed'), 'success');
          orgLogoChanged(orgId, null);
          swapCard(null);
        });
      });
    });
    var card = dCard(t('org_logo_title'), el('div', { class: 'adm-logo-box' }, [
      el('div', { class: 'adm-logo-preview' }, [img, note]),
      el('div', { class: 'form-group' }, [
        el('label', { class: 'form-label', for: 'adg-logo-file', text: t('org_logo_file') }), fileIn,
        el('span', { class: 'form-hint', text: t('org_logo_hint') })
      ]),
      msg, el('div', { class: 'btn-group' }, [upBtn, rmBtn])
    ]));
    // only this card is rebuilt (not the org view): unsaved edits in «إعدادات المؤسسة» above stay as typed
    function swapCard(newPath) {
      if (S.orgId !== orgId || !card.parentNode) return rerender();
      card.parentNode.replaceChild(orgLogoCard({ logo_path: newPath }), card);
    }
    return card;
  }
  // owner stage 3ب (2026-11-20, 20261205000100): «رسوم التخليص الافتراضية» — the price of the customs clearance line in the
  // draft invoice opened in the accounting program when the preliminary declaration is approved (500 SAR by default).
  // The org admin / accounts manager change it (RLS); others see it. Before the migration the column does not exist yet:
  // the card says so instead of failing the page.
  function clearancePriceCard() {
    if (!api || typeof api.getServiceItemPrice !== 'function') return Promise.resolve(null);
    var orgId = S.orgId;
    return call('getServiceItemPrice', { orgId: orgId, code: 'customs_clearance' }).then(function (r) {
      if (S.orgId !== orgId) return null;
      if (r.error) {
        var missing = /default_price/.test(String(r.error.message || '')) || r.error.code === '42703';
        return dCard(t('price_title'), [dAlert(missing ? 'info' : 'warning', missing ? t('price_not_ready') : apiErr(r.error))]);
      }
      var row = r.data;
      if (!row) return dCard(t('price_title'), [dAlert('warning', t('price_no_item'))]);
      var canEdit = S.memberships.some(function (m) { return (m.role === 'admin' || m.role === 'accounts_manager') && !m.branch_id; });
      var inp = el('input', { class: 'form-control num', id: 'adg-clearance-price', type: 'text', maxlength: '12', dir: 'ltr', lang: 'en', inputmode: 'decimal', autocomplete: 'off' });   // text, not number: a number field shows ٠-٩ in an Arabic browser; owner rule 0-9
      inp.value = row.default_price == null ? '' : String(Number(row.default_price));
      inp.disabled = !canEdit;
      var msg = el('p', { class: 'form-hint', role: 'status' });
      var btn = canEdit ? el('button', { class: 'btn btn-primary', type: 'button', text: T.common.save }) : null;
      if (btn) btn.addEventListener('click', function () {
        // Arabic-Indic / Persian digits and the Arabic decimal comma typed by habit are read as 0-9 and «.»
        var raw = String(inp.value || '').trim().replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
          .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); }).replace(/[٫,]/g, '.').replace(/\s/g, '');
        var v = raw === '' ? null : (/^\d+(\.\d{1,2})?$/.test(raw) ? Number(raw) : NaN);
        if (v !== null && (!isFinite(v) || v < 0 || v > 1000000)) { msg.textContent = t('price_invalid'); return; }
        btn.disabled = true; msg.textContent = '';
        call('setServiceItemPrice', row.id, v === null ? null : Math.round(v * 100) / 100).then(function (res) {
          btn.disabled = false;
          if (res.error) { msg.textContent = apiErr(res.error); return; }
          toast(T.common.saved, 'success');
          msg.textContent = t('price_saved');
        });
      });
      return dCard(t('price_title'), [
        el('div', { class: 'form-group' }, [
          el('label', { class: 'form-label', for: 'adg-clearance-price', text: t('price_label') }), inp,
          el('span', { class: 'form-hint', text: t('price_hint') })
        ]),
        canEdit ? null : el('p', { class: 'text-sm text-muted', text: t('price_read_only') }),
        msg, btn ? el('div', { class: 'btn-group' }, [btn]) : null
      ]);
    });
  }
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  // owner 2026-11-22 (20261210000100): «الموانئ التي نخدمها» — the ports this office serves, chosen from the platform list
  // (sea / dry / air / land); only these show on the office website. Staff see the choice, the org admin saves it.
  // Before the migration the RPC does not exist: the card says so instead of failing the page.
  var PORT_KINDS = ['sea', 'dry', 'air', 'land'];
  function servedPortsCard() {
    if (!api || typeof api.getServedPorts !== 'function') return Promise.resolve(null);
    var orgId = S.orgId;
    return call('getServedPorts', orgId).then(function (r) {
      if (S.orgId !== orgId) return null;
      if (r.error) {
        var raw = r.error.raw || {};
        var missing = /get_served_ports|does not exist|PGRST202/.test([r.error.message, r.error.code, raw.code, raw.message].join(' '));
        return dCard(t('ports_title'), [dAlert(missing ? 'info' : 'warning', missing ? t('ports_not_ready') : apiErr(r.error))]);
      }
      var rows = Array.isArray(r.data) ? r.data : [];
      var canEdit = S.memberships.some(function (m) { return m.role === 'admin' && !m.branch_id; });
      var en = isEn();
      var box = el('div', { class: 'adm-ports', 'data-served-ports': '' });
      PORT_KINDS.forEach(function (kind) {
        var list = rows.filter(function (p) { return p.kind === kind; });
        if (!list.length) return;
        var grid = el('div', { class: 'adm-ports-grid' });
        list.forEach(function (p) {
          var cb = el('input', { type: 'checkbox', value: p.code });
          cb.checked = !!p.served;
          cb.disabled = !canEdit;
          grid.appendChild(el('label', { class: 'adm-port' }, [cb, el('span', { text: en ? (p.name_en || p.name_ar) : p.name_ar })]));
        });
        box.appendChild(el('fieldset', { class: 'adm-ports-kind' }, [el('legend', { text: t('ports_kind_' + kind) }), grid]));
      });
      var msg = el('p', { class: 'form-hint', role: 'status' });
      var btn = canEdit ? el('button', { class: 'btn btn-primary', type: 'button', text: t('ports_save') }) : null;
      if (btn) btn.addEventListener('click', function () {
        var codes = Array.prototype.map.call(box.querySelectorAll('input[type="checkbox"]:checked'), function (c) { return c.value; });
        btn.disabled = true; msg.textContent = '';
        call('saveServedPorts', orgId, codes).then(function (res) {
          btn.disabled = false;
          if (res.error) { msg.textContent = apiErr(res.error); return; }
          toast(T.common.saved, 'success');
          msg.textContent = codes.length ? t('ports_saved') : t('ports_saved_none');
        });
      });
      return dCard(t('ports_title'), [
        el('p', { class: 'text-sm text-muted', text: t('ports_sub') }),
        box,
        canEdit ? null : el('p', { class: 'text-sm text-muted', text: t('ports_read_only') }),
        msg, btn ? el('div', { class: 'btn-group' }, [btn]) : null
      ]);
    });
  }
  // owner review 26 Nov: «روابط الدخول» — the sign-in links of this office's site to hand to the staff and the clients.
  // login.html has no office parameter: the office of a site is the one its config.js names (orgSlug), so the links are
  // this site's login.html with the tab of each audience (#staff / #client). The office name comes from its settings.
  function loginLinksCard(o) {
    var office = (isEn() && o.name_en) || o.name_ar || o.name_en || o.slug || '';
    function row(id, label, hash) {
      var url = new URL('login.html#' + hash, location.href).href;
      var input = el('input', { class: 'form-control adm-link-input', id: id, type: 'text', readOnly: true, dir: 'ltr', value: url,
        onfocus: function (e) { e.target.select(); } });
      return el('div', { class: 'form-group', 'data-login-link': hash }, [
        el('label', { class: 'form-label', for: id, text: label }),
        el('div', { class: 'adm-inline-row' }, [input, dBtn(t('copy'), 'btn-secondary', function () { copyText(input); }, { 'data-copy-login-link': hash })])
      ]);
    }
    return dCard(t('login_links_title'), [
      el('p', { class: 'text-sm text-muted', text: t('login_links_sub', { office: office }) }),
      row('adm-login-staff', t('login_link_staff', { office: office }), 'staff'),
      row('adm-login-client', t('login_link_client', { office: office }), 'client'),
      el('p', { class: 'form-hint', text: t('login_links_hint') })
    ], null, 'adm-login-links');
  }
  function renderOrg() {
    return L.getOrgRow(S.orgId).then(function (r) {
      var out = frag(dHead(t('org_title'), t('org_sub')));
      if (r.error) return append(out, dAlert('danger', apiErr(r.error)));
      var o = r.data;
      if (!o) return append(out, dAlert('warning', t('org_not_found')));
      var st = o.settings && typeof o.settings === 'object' ? o.settings : {};
      out.appendChild(dCard(t('org_identity'), dKv([
        [t('f_slug'), dLtr(o.slug)], [t('f_ref_prefix'), dLtr(o.ref_prefix)],
        [t('f_environment'), o.environment === 'production' ? dBadge('navy', t('env_production'))
          : dBadge('warning', o.environment === 'staging' ? t('env_staging') : String(o.environment || ''))],
        [t('f_status'), o.is_active ? dBadge('success', t('active')) : dBadge('danger', t('suspended'))]
      ])));
      out.appendChild(loginLinksCard(o));

      var swatch = el('span', { class: 'adm-swatch', 'aria-hidden': 'true' });
      var msg = el('p', { class: 'form-error', role: 'alert', hidden: true });
      var saveBtn = el('button', { class: 'btn btn-primary', type: 'submit', text: T.common.save });
      var form = el('form', { class: 'adm-org-form', novalidate: true }, [
        dGrid([
          dField({ name: 'name_ar', label: t('f_name_ar'), value: o.name_ar, req: true, max: 160 }),
          dField({ name: 'name_en', label: t('f_name_en'), value: o.name_en, ltr: true, max: 160 }),
          dField({ name: 'default_locale', label: t('f_default_locale'), type: 'select', value: o.default_locale || 'ar', options: [['ar', t('locale_ar')], ['en', t('locale_en')]] }),
          dField({ name: 'brand_color', label: t('f_brand_color'), value: st.brand_color, ltr: true, max: 7, placeholder: '#2F6F6A', hint: t('f_brand_color_hint') }),
          dField({ name: 'contact_phone', label: t('f_contact_phone'), value: st.contact_phone, ltr: true, max: 30, type: 'tel' }),
          dField({ name: 'contact_email', label: t('f_contact_email'), value: st.contact_email, ltr: true, max: 160, type: 'email' }),
          dField({ name: 'address_ar', label: t('f_address_ar'), value: st.address_ar, type: 'textarea', max: 300 }),
          dField({ name: 'address_en', label: t('f_address_en'), value: st.address_en, type: 'textarea', max: 300, ltr: true }),
          dField({ name: 'whatsapp', label: t('f_whatsapp'), value: st.whatsapp, ltr: true, max: 30, type: 'tel', hint: t('f_whatsapp_hint') }),
          dField({ name: 'hours_ar', label: t('f_hours_ar'), value: st.hours_ar, max: 120, placeholder: t('f_hours_ph') }),
          dField({ name: 'hours_en', label: t('f_hours_en'), value: st.hours_en, max: 120, ltr: true, placeholder: 'Sun – Thu: 8 am – 5 pm' }),
          dField({ name: 'about_ar', label: t('f_about_ar'), value: st.about_ar, type: 'textarea', max: 600, hint: t('f_about_hint') }),
          dField({ name: 'about_en', label: t('f_about_en'), value: st.about_en, type: 'textarea', max: 600, ltr: true }),
          dField({ name: 'public_intake_enabled', label: t('f_public_intake'), type: 'checkbox', value: o.public_intake_enabled !== false, hint: t('f_public_intake_hint'), full: true })
        ]),
        msg, el('div', { class: 'btn-group' }, saveBtn)
      ]);
      var colorIn = form.elements.brand_color;
      var paint = function () { swatch.style.backgroundColor = HEX_RE.test(colorIn.value.trim()) ? colorIn.value.trim() : 'transparent'; };
      var colorGrp = colorIn.parentNode, colorHint = colorGrp.querySelector('.form-hint');
      colorGrp.insertBefore(el('div', { class: 'adm-inline-row' }, [colorIn, swatch]), colorHint);
      colorIn.addEventListener('input', paint); paint();

      form.addEventListener('submit', function (e) {
        e.preventDefault();
        msg.hidden = true;
        var v = function (n) { return nn(form.elements[n].value); };
        var nameAr = v('name_ar'), color = v('brand_color'), mail = v('contact_email');
        var bad = !nameAr || nameAr.length < 2 ? t('err_name_ar') : (color && !HEX_RE.test(color) ? t('err_brand_color') : (mail && !EMAIL_RE.test(mail) ? t('email_invalid') : null));
        if (bad) { msg.textContent = bad; msg.hidden = false; return; }
        var payload = {
          name_ar: nameAr, name_en: v('name_en'), default_locale: form.elements.default_locale.value === 'en' ? 'en' : 'ar',
          public_intake_enabled: !!form.elements.public_intake_enabled.checked,
          settings: {
            brand_color: color, contact_phone: v('contact_phone'), contact_email: mail ? mail.toLowerCase() : null,
            address_ar: v('address_ar'), address_en: v('address_en'),
            whatsapp: v('whatsapp'), hours_ar: v('hours_ar'), hours_en: v('hours_en'), about_ar: v('about_ar'), about_en: v('about_en')
          }   // settings.logo_path is left as is (keys not sent are kept): «شعار المؤسسة» below changes it
        };
        saveBtn.disabled = true;
        call('updateOrg', S.orgId, payload).then(function (res) {
          saveBtn.disabled = false;
          if (res.error) { msg.textContent = apiErr(res.error); msg.hidden = false; return; }
          toast(T.common.saved, 'success'); rerender();
        });
      });
      out.appendChild(dCard(t('org_settings'), [dAlert('info', t('org_settings_info')), form]));
      out.appendChild(orgLogoCard(st));
      return clearancePriceCard().then(function (pc) { if (pc) out.appendChild(pc); })
        .then(function () { return servedPortsCard().then(function (sp) { if (sp) out.appendChild(sp); }); }).then(function () {
        return aiSettingsCard().then(function (card) { if (card) out.appendChild(card); })
          .then(function () { return orgAiKeysCard().then(function (card) { if (card) out.appendChild(card); return out; }); });
      });
    });
  }

  /* ------------------------------------------------------------------
     القراءة بالذكاء الاصطناعي — org admin (aal2): ai_get_settings / ai_save_settings (20261114000100).
     Off by default; switching on needs the explicit consent checkbox (document contents go to the providers).
     20261208000100 (owner, 21 Nov 2026): the providers order (Claude / OpenAI / Gemini), tried in turn; adding a
     provider the last consent did not name asks for the consent again. Without the providers list (older database)
     the card is as before (Claude only).
     ------------------------------------------------------------------ */
  function aiNum(v, digits) {
    var n = Number(v);
    if (!isFinite(n)) return T.common.none;
    try { return n.toLocaleString(isEn() ? 'en-GB' : 'ar-SA-u-nu-latn', { maximumFractionDigits: digits == null ? 0 : digits, minimumFractionDigits: digits || 0 }); }
    catch (e) { return String(digits ? n.toFixed(digits) : n); }
  }
  // a day (YYYY-MM-DD) as Gregorian + Hijri (Umm al-Qura, digits 0-9): '2026-12-16 / 1448/06/26 هـ'; Gregorian only without Intl
  function dualDay(iso) {
    var s = String(iso || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    try {
      var p = {};
      new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' })
        .formatToParts(new Date(s + 'T12:00:00Z')).forEach(function (x) { p[x.type] = x.value; });
      return p.year && p.month && p.day ? s + ' / ' + String(p.year).replace(/\D/g, '') + '/' + p.month + '/' + p.day + ' ' + (isEn() ? 'AH' : 'هـ') : s;
    } catch (e) { return s; }
  }
  function aiSettingsCard() {
    if (!api || typeof api.aiGetSettings !== 'function') return Promise.resolve(null);
    // ai_access (20261220000100) carries a temporary quota raise set from the platform panel (read-only here); a failed or
    // older answer simply shows no raise
    var acc = typeof api.aiAccess === 'function' ? call('aiAccess', S.orgId) : Promise.resolve(null);
    return Promise.all([call('aiGetSettings', S.orgId), acc]).then(function (rr) {
      var r = rr[0], ac = rr[1] && !rr[1].error ? rr[1].data : null;
      if (r.error) return dCard(t('ai_title'), [dAlert('danger', apiErr(r.error))]);
      var a = r.data || {}, u = a.usage || {}, m = u.month || {};
      var boost = ac && ac.boost && typeof ac.boost === 'object' && ac.boost.until ? ac.boost : null;
      // the providers order (20261208000100): codes of app.ai_providers, labels from i18n (ai_prov_<code>)
      var provs = Array.isArray(a.providers) ? a.providers.map(function (x) { return x && x.provider; }).filter(Boolean) : null;
      var order = Array.isArray(a.provider_order) ? a.provider_order.slice() : ['anthropic'];
      var consented = Array.isArray(a.consent_providers) ? a.consent_providers : [];
      var provName = function (c) { var k = 'ai_prov_' + c, v = t(k); return v && v !== k ? v : c; };
      var status = dKv([
        [t('ai_status'), a.enabled ? dBadge('success', t('ai_on')) : dBadge('warning', t('ai_off'))],
        provs ? [t('ai_order_now'), order.map(provName).join(isEn() ? ' → ' : ' ← ')] : [t('ai_model'), dLtr(a.model || 'claude-opus-5-5')],
        [t('ai_consent_at'), a.consent_ack_at ? fmtWhen(a.consent_ack_at, true) : T.common.none]
      ]);
      var usage = dKv([
        [t('ai_today'), t('ai_of', { a: aiNum(u.today_requests), b: aiNum(boost && ac.daily_cap_effective != null ? ac.daily_cap_effective : a.daily_request_cap) })]
      ].concat(boost ? [
        [t('ai_boost'), dBadge('info', t('ai_boost_val', { daily: aiNum(boost.daily || 0), budget: '$' + aiNum(boost.budget_usd || 0, 2), until: dualDay(boost.until) }))]
      ] : []).concat([
        [t('ai_month') + ' — ' + t('ai_requests'), aiNum(m.requests)],
        [t('ai_ok') + ' / ' + t('ai_refused') + ' / ' + t('ai_errors'), aiNum(m.ok) + ' / ' + aiNum(m.refused) + ' / ' + aiNum(m.error)],
        [t('ai_tokens'), aiNum(m.input_tokens) + ' / ' + aiNum(m.output_tokens)],
        [t('ai_cost'), t('ai_of', { a: '$' + aiNum(Number(m.cost_usd || 0) + Number(m.held_usd || 0), 2), b: '$' + aiNum(a.monthly_budget_usd, 2) })]
      ].concat(provs ? [
        [t('ai_by_provider'), Object.keys(m.by_provider || {}).length
          ? Object.keys(m.by_provider).map(function (c) { return provName(c) + ': ' + aiNum(m.by_provider[c]); }).join(' · ') : T.common.none],
        [t('ai_fell_back'), aiNum(m.fell_back || 0)]
      ] : [])));
      // three choices: provider 1 (required), 2 and 3 (optional)
      var orderFields = provs ? [0, 1, 2].map(function (i) {
        return dField({ name: 'ai_order_' + i, label: t('ai_order_n', { n: i + 1 }), type: 'select', value: order[i] || '',
          options: (i ? [['', t('ai_order_none')]] : []).concat(provs.map(function (c) { return [c, provName(c)]; })) });
      }) : [];
      var form = null;
      var readOrder = function () {
        return orderFields.map(function (f, i) { return form.elements['ai_order_' + i].value; }).filter(Boolean);
      };
      var msg = el('p', { class: 'form-error', role: 'alert', hidden: true });
      var saveBtn = el('button', { class: 'btn btn-primary', type: 'submit', text: T.common.save });
      var consent = dField({ name: 'ai_consent', label: t('ai_consent', { list: order.map(provName).join('، ') }), type: 'checkbox', value: false, full: true });
      form = el('form', { class: 'adm-org-form adm-ai-form', novalidate: true }, [
        dGrid([
          dField({ name: 'ai_enabled', label: t('ai_enabled'), type: 'checkbox', value: !!a.enabled, full: true })
        ].concat(provs ? [el('div', { class: 'adm-full adm-ai-order' }, [el('h4', { text: t('ai_order') }), el('p', { class: 'form-hint', text: t('ai_order_hint') }),
          el('div', { class: 'adm-ai-order-grid' }, orderFields)])] : []).concat([
          // the consent sits under the order it names
          consent,
          dField({ name: 'daily_request_cap', label: t('ai_daily_cap'), type: 'number', value: a.daily_request_cap, ltr: true, hint: t('ai_daily_cap_hint') }),
          dField({ name: 'monthly_budget_usd', label: t('ai_budget'), type: 'number', value: a.monthly_budget_usd, ltr: true, hint: t('ai_budget_hint') })
        ])),
        msg, el('div', { class: 'btn-group' }, saveBtn)
      ]);
      // the consent box is asked when switching on (off → on), and when the order adds a provider the last consent did
      // not name; its text names the providers of the order being saved
      var needsConsent = function () {
        if (!form.elements.ai_enabled.checked) return false;
        if (!a.enabled) return true;
        return !!provs && readOrder().some(function (c) { return consented.indexOf(c) === -1; });
      };
      var syncConsent = function () {
        consent.hidden = !needsConsent();
        var lbl = consent.querySelector('label.check');
        var list = (provs ? readOrder() : order).map(provName).join('، ');
        if (lbl && lbl.lastChild && lbl.lastChild.nodeType === 3) lbl.lastChild.nodeValue = t('ai_consent', { list: list });
      };
      form.elements.ai_enabled.addEventListener('change', syncConsent);
      orderFields.forEach(function (f, i) { form.elements['ai_order_' + i].addEventListener('change', syncConsent); });
      syncConsent();
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        msg.hidden = true;
        var on = !!form.elements.ai_enabled.checked, ack = !!form.elements.ai_consent.checked;
        var cap = Number(form.elements.daily_request_cap.value), budget = Number(form.elements.monthly_budget_usd.value);
        var newOrder = provs ? readOrder() : null;
        var dup = !!newOrder && (newOrder.length < 1 || newOrder.some(function (c, i) { return newOrder.indexOf(c) !== i; }));
        var bad = !Number.isInteger(cap) || cap < 1 || cap > 1000 ? t('ai_err_cap')
          : (!isFinite(budget) || budget < 0 || budget > 10000 || Math.round(budget * 100) !== budget * 100 ? t('ai_err_budget')
            : (dup ? t('ai_err_order') : (needsConsent() && !ack ? t('ai_consent_required') : null)));
        if (bad) { msg.textContent = bad; msg.hidden = false; return; }
        var payload = { enabled: on, daily_request_cap: cap, monthly_budget_usd: budget };
        if (newOrder) payload.provider_order = newOrder;
        if (needsConsent()) payload.consent_ack = true;
        saveBtn.disabled = true;
        call('aiSaveSettings', S.orgId, payload).then(function (res) {
          saveBtn.disabled = false;
          if (res.error) { msg.textContent = errCode(res.error) === 'MRS_REQUIRED' ? t('ai_consent_required') : apiErr(res.error); msg.hidden = false; return; }
          toast(T.common.saved, 'success'); rerender();
        });
      });
      return dCard(t('ai_title'), [el('p', { class: 'text-sm text-muted', text: t('ai_sub') }), status,
        el('h4', { text: t('ai_usage') }), usage, form, dAlert('info', t('ai_privacy'))]);
    });
  }

  /* ------------------------------------------------------------------
     «مفتاح الذكاء الاصطناعي الخاص بالمكتب» (owner 2026-11-23, migration 20261214000100) — org admins only.
     Optional: an office key is used for the office's readings before the platform's. The key is typed once and kept
     in Vault: never shown again (last 4 characters only), never put in the page after saving. A Gemini key is
     «مدفوع» or «مجاني»; a free one only after the admin ticks the warning (owner decision: Google's free tier may use
     the documents sent to improve its services and reviewers may read them).
     ------------------------------------------------------------------ */
  function orgAiKeysCard() {
    if (!api || typeof api.orgAiKeys !== 'function' || !isOrgAdmin()) return Promise.resolve(null);
    return call('orgAiKeys', S.orgId).then(function (r) {
      if (r.error) {
        // migration 20261214000100 not applied yet → a calm «not ready» note, not an error
        var raw = r.error.raw || {};
        var missing = /org_ai_keys|does not exist|could not find the function|PGRST202|42883/i.test([r.error.message, r.error.code, raw.code, raw.message].join(' '));
        return dCard(t('okey_title'), [dAlert(missing ? 'info' : 'danger', missing ? t('okey_not_ready') : apiErr(r.error))]);
      }
      var rows = Array.isArray(r.data) ? r.data : [];
      var provName = function (c) { var k = 'ai_prov_' + c, v = t(k); return v && v !== k ? v : c; };
      var body = [el('p', { class: 'text-sm text-muted', text: t('okey_sub') })];
      if (rows.some(function (x) { return x && !x.key && x.platform_tier === 'free'; })) body.push(dAlert('warning', t('okey_platform_free')));
      rows.forEach(function (x) {
        if (!x || !x.provider) return;
        var k = x.key, p = x.provider;
        var state = k ? [dBadge('success', t('okey_saved')), ' ', dLtr('…' + (k.last4 || '')), ' ',
            k.tier === 'free' ? dBadge('warning', t('okey_tier_free')) : dBadge('navy', t('okey_tier_paid'))]
          : [x.platform_key ? dBadge('navy', t('okey_uses_platform')) : dBadge('warning', t('okey_none'))];
        if (k && k.tested_at) state.push(' ', k.test_ok ? dBadge('success', t('okey_test_ok')) : dBadge('danger', t('okey_test_bad')));
        var msg = el('p', { class: 'form-error', role: 'alert', hidden: true });
        var formBox = el('div', { class: 'adm-okey-form', hidden: true });
        var btns = [dBtn(k ? t('okey_replace') : t('okey_add'), 'btn-secondary', function () { formBox.hidden = !formBox.hidden; })];
        if (k) {
          btns.push(dBtn(t('okey_test'), 'btn-ghost', function (b) {
            b.disabled = true; msg.hidden = true;
            call('orgAiTestKey', S.orgId, p).then(function (res) {
              b.disabled = false;
              if (res.error) { msg.textContent = apiErr(res.error); msg.hidden = false; return; }
              toast(res.data && res.data.ok ? t('okey_test_ok') : t('okey_test_bad'), res.data && res.data.ok ? 'success' : 'error'); rerender();
            });
          }));
          btns.push(dBtn(t('okey_remove'), 'btn-ghost adm-text-danger', function (b) {
            if (!window.confirm(t('okey_remove_confirm', { p: provName(p) }))) return;
            b.disabled = true;
            call('orgAiClearKey', S.orgId, p).then(function (res) {
              b.disabled = false;
              if (res.error) { msg.textContent = apiErr(res.error); msg.hidden = false; return; }
              toast(T.common.saved, 'success'); rerender();
            });
          }));
        }
        // the add / replace form: the key (never echoed), and for Gemini the tier + the free-tier consent
        var keyIn = el('input', { class: 'form-control', type: 'password', autocomplete: 'off', spellcheck: 'false', dir: 'ltr', maxlength: '400',
          'aria-label': t('okey_key_label', { p: provName(p) }), placeholder: t('okey_key_ph') });
        var tierBox = null, freeWarn = null, freeAck = null;
        if (p === 'gemini') {
          var paid = el('input', { type: 'radio', name: 'okey_tier_' + p, value: 'paid', checked: true });
          var free = el('input', { type: 'radio', name: 'okey_tier_' + p, value: 'free' });
          freeAck = el('input', { type: 'checkbox' });
          freeWarn = el('div', { hidden: true }, [dAlert('warning', t('okey_free_warning')),
            el('label', { class: 'check' }, [freeAck, ' ', t('okey_free_ack')])]);
          var sync = function () { freeWarn.hidden = !free.checked; };
          paid.addEventListener('change', sync); free.addEventListener('change', sync);
          tierBox = el('fieldset', { class: 'adm-okey-tier' }, [el('legend', { text: t('okey_tier') }),
            el('label', { class: 'radio' }, [paid, ' ', t('okey_tier_paid')]), el('label', { class: 'radio' }, [free, ' ', t('okey_tier_free')])]);
        }
        var save = el('button', { class: 'btn btn-primary', type: 'button', text: T.common.save });
        save.addEventListener('click', function () {
          msg.hidden = true;
          var v = keyIn.value.trim();
          var tier = tierBox && tierBox.querySelector('input[value="free"]').checked ? 'free' : 'paid';
          var bad = v.length < 20 || v.length > 400 || /\s/.test(v) ? t('okey_err_key') : (tier === 'free' && !(freeAck && freeAck.checked) ? t('okey_err_ack') : null);
          if (bad) { msg.textContent = bad; msg.hidden = false; return; }
          save.disabled = true;
          call('orgAiSetKey', S.orgId, p, v, tier, tier === 'free' && !!(freeAck && freeAck.checked)).then(function (res) {
            save.disabled = false;
            keyIn.value = '';   // never kept in the page
            if (res.error) { msg.textContent = apiErr(res.error); msg.hidden = false; return; }
            toast(T.common.saved, 'success'); rerender();
          });
        });
        formBox.appendChild(el('div', { class: 'form-group' }, [keyIn, el('span', { class: 'form-hint', text: t('okey_key_hint') })]));
        if (tierBox) { formBox.appendChild(tierBox); formBox.appendChild(freeWarn); }
        formBox.appendChild(el('div', { class: 'btn-group' }, [save]));
        body.push(el('div', { class: 'adm-okey-row' }, [
          el('div', { class: 'adm-okey-head' }, [el('strong', { text: provName(p) }), el('span', { class: 'adm-okey-state' }, state)]),
          el('div', { class: 'btn-group' }, btns), formBox, msg
        ]));
      });
      body.push(dAlert('info', t('okey_privacy')));
      return dCard(t('okey_title'), body);
    });
  }

  /* ------------------------------------------------------------------
     الفروع — list / add / edit / deactivate (code immutable after create)
     ------------------------------------------------------------------ */
  var BRANCH_CODE_RE = /^[A-Z0-9]{2,10}$/;
  function renderBranches() {
    return refreshBranches().then(function (r) {
      var out = frag(dHead(t('branches_title'), t('branches_sub'), [dBtn([svgIcon('plus'), t('branch_add')], 'btn-primary', function () { branchDialog(null); })]));
      if (r.error) return append(out, dAlert('danger', apiErr(r.error)));
      var list = S.branches.slice();
      var activeCount = list.filter(function (b) { return b.is_active; }).length;
      out.appendChild(dTable([t('f_code'), t('f_name_ar'), t('f_name_en'), t('f_city'), t('f_status'), ''], list.map(function (b) {
        var last = b.is_active && activeCount <= 1;
        var toggle = dBtn(b.is_active ? t('deactivate') : t('activate'), 'btn-ghost' + (b.is_active ? ' adm-text-danger' : ''), function (btn) { branchToggle(b, !b.is_active, btn); },
          { disabled: last, title: last ? t('last_branch') : null });
        return el('tr', { class: b.is_active ? null : 'adm-voided' }, [
          el('td', null, dLtr(b.code)), el('td', null, el('strong', { text: b.name_ar })), el('td', null, b.name_en ? el('bdi', { dir: 'ltr', text: b.name_en }) : T.common.none),
          el('td', { text: b.city || T.common.none }),
          el('td', null, b.is_active ? dBadge('success', t('active')) : dBadge('danger', t('inactive'))),
          el('td', null, el('div', { class: 'adm-row-actions' }, [dBtn(T.common.edit, 'btn-ghost', function () { branchDialog(b); }), toggle]))
        ]);
      }), t('branches_empty')));
      return out;
    });
  }
  function branchDialog(b) {
    openDialog({
      title: b ? t('branch_edit') : t('branch_add'), submit: b ? T.common.save : t('create'), body: '',
      onOpen: function (body) {
        body.appendChild(dGrid([
          dField({ name: 'code', label: t('f_code'), value: b ? b.code : '', req: !b, readOnly: !!b, ltr: true, max: 10, placeholder: 'JED', hint: b ? t('code_readonly') : t('code_hint') }),
          dField({ name: 'city', label: t('f_city'), value: b ? b.city : '', max: 80 }),
          dField({ name: 'name_ar', label: t('f_name_ar'), value: b ? b.name_ar : '', req: true, max: 120 }),
          dField({ name: 'name_en', label: t('f_name_en'), value: b ? b.name_en : '', ltr: true, max: 120 })
        ]));
      },
      onSubmit: function (form) {
        var nameAr = nn(fval(form, 'name_ar'));
        if (!nameAr || nameAr.length < 2) return t('err_name_ar');
        var payload = { name_ar: nameAr, name_en: nn(fval(form, 'name_en')), city: nn(fval(form, 'city')) };
        var p;
        if (b) p = call('updateBranch', b.id, payload);
        else {
          var code = String(fval(form, 'code') || '').trim().toUpperCase();
          if (!BRANCH_CODE_RE.test(code)) return t('err_code');
          payload.code = code;
          p = call('createBranch', S.orgId, payload);
        }
        return p.then(function (r) {
          if (r.error) return errCode(r.error) === 'DUPLICATE' ? t('branch_dup') : apiErr(r.error);
          toast(b ? T.common.saved : t('branch_created'), 'success');
          return refreshBranches().then(function () { rerender(); return true; });
        });
      }
    });
  }
  function branchToggle(b, to, btn) {
    (to ? Promise.resolve(true) : askConfirm({ title: t('deactivate'), text: t('branch_deactivate_confirm'), okText: t('deactivate'), danger: true })).then(function (yes) {
      if (!yes) return;
      btn.disabled = true;
      call('updateBranch', b.id, { is_active: !!to }).then(function (r) {
        btn.disabled = false;
        if (r.error) return toast(errCode(r.error) === 'MRS_FORBIDDEN' && errField(r.error) === 'last_branch' ? t('last_branch') : apiErr(r.error), 'error');
        toast(T.common.saved, 'success');
        refreshBranches().then(rerender);
      });
    });
  }

  /* ------------------------------------------------------------------
     «الفريق» (#team; the old #members opens the same view) — three tiers
     (migration 20261215000100_team_tiers.sql):
       * header card: who the organisation owner is (from the flagged row in
         the list); the "not set yet / legacy" notes for org-wide admins only
         (a branch manager's list never holds the owner row: no card there);
       * «الإدارة» (TEAM_MANAGEMENT: admins with the owner badge, branch
         managers, supervisors): «إضافة مسؤول» and activate / deactivate of
         admins for the OWNER only; inviting a branch manager / supervisor for
         the owner and the org admins (as admin_invite allows); «نقل الملكية»
         only for a real flagged owner (owner_transfer has no legacy fallback);
       * «الموظفون» (TEAM_EMPLOYEES): invite with those roles only, activate /
         deactivate for the owner and admins; a branch manager its branch
         roles (the server's can_manage decides);
       * portal client accounts (their own invite), then the invitations.
     Supervisors read the member list only (as before G2). The database is the
     real gate (app.can_manage_member, admin_invite, owner_transfer).
     ------------------------------------------------------------------ */
  function renderMembers() { return renderTeam(); }
  // the panel of a member row: clients / employees / management (admin, branch_manager, supervisor, any other role)
  function teamGroup(m) { return m.role === 'client' ? 'clients' : (TEAM_EMPLOYEES.indexOf(m.role) !== -1 ? 'staff' : 'mgmt'); }
  // the roles this user may invite, limited to one panel's roles
  function teamInviteRoles(only) { return inviteRoles().filter(function (r) { return only.indexOf(r) !== -1; }); }
  // a MRS_FORBIDDEN of the tiers (detail owner_only / owner) in plain words, else the usual message
  function teamErr(e) {
    var f = errField(e);
    if (errCode(e) === 'MRS_FORBIDDEN' && (f === 'owner_only' || f === 'owner')) return t('team_err_' + f);
    return apiErr(e);
  }
  function renderTeam() {
    var manage = isOrgAdmin() || managedBranches().length > 0;
    var load = manage ? Promise.all([L.adminListMembers(S.orgId), call('listInvitations', S.orgId)])
      : Promise.all([L.teamMemberships(S.orgId), Promise.resolve(null)]);
    return load.then(function (res) {
      var m = res[0], inv = res[1];
      var rows = m.error ? null : rowsOf(m.data);
      var owner = isOrgOwner(), real = rows ? isRealOwner(rows) : false;
      var sub = real ? 'team_sub_owner' : (owner ? 'team_sub_legacy' : (isOrgAdmin() ? 'team_sub_admin' : (manage ? 'team_sub_bm' : 'team_sub_read')));
      var out = frag(dHead(viewLabel('team'), t(sub)));
      if (!rows) return append(out, dAlert(isForbidden(m.error) ? 'warning' : 'danger', apiErr(m.error)));
      var mgmt = rows.filter(function (x) { return teamGroup(x) === 'mgmt'; });
      var staff = rows.filter(function (x) { return teamGroup(x) === 'staff'; });
      var clients = rows.filter(function (x) { return teamGroup(x) === 'clients'; });
      var ownerCard = teamOwnerCard(rows);
      if (ownerCard) out.appendChild(ownerCard);
      if (mgmt.length || isOrgAdmin()) out.appendChild(teamMgmtCard(mgmt, rows, owner, manage));
      out.appendChild(teamStaffCard(staff, manage));
      var clientRoles = manage ? teamInviteRoles(['client']) : [];
      if (clients.length || clientRoles.length) {
        var cActs = clientRoles.length ? [dBtn([svgIcon('plus'), t('team_invite_client')], 'btn-ghost', function () { inviteDialog({ only: ['client'], title: 'team_invite_client_title' }); }, { 'data-team': 'invite-client' })] : [];
        out.appendChild(dCard(t('team_clients_card'), membersTable(clients, manage), cActs, 'adm-team-card adm-team-clients'));
      }
      if (manage) {
        var allToggle = el('label', { class: 'check adm-voided-toggle' }, [el('input', { type: 'checkbox', checked: S.g2.allInvites, onchange: function (e) { S.g2.allInvites = e.target.checked; rerender(); } }), ' ', t('invites_show_all')]);
        out.appendChild(dCard(t('invites_card'), inv.error ? dAlert(isForbidden(inv.error) ? 'warning' : 'danger', apiErr(inv.error)) : invitesTable(rowsOf(inv.data)), [allToggle]));
      }
      return out;
    });
  }
  // who the organisation owner is (one line, calm). No flagged row in the list: the "not set yet" note for an
  // org-wide admin only (its list holds every row, so the absence is real); anyone else gets no card (a branch
  // manager's list is its branch only, a supervisor's may come from a database without the flag).
  function teamOwnerCard(rows) {
    var o = flaggedOwner(rows), body;
    if (o) {
      body = el('div', { class: 'adm-team-owner' }, [
        el('span', { class: 'adm-team-owner-mark', 'aria-hidden': 'true' }, svgIcon('lock')),
        el('div', { class: 'adm-team-owner-text' }, [
          el('strong', { text: o.full_name || t('no_name') }), isMe(o) ? [' ', dBadge('teal', t('you'))] : null,
          o.is_active ? null : [' ', dBadge('danger', t('suspended'))],
          o.email ? el('span', { class: 'adm-sub' }, dLtr(o.email)) : null,
          el('span', { class: 'adm-sub', text: t('team_owner_hint') })
        ])
      ]);
      if (!o.is_active) {
        body = [body, el('p', { class: 'adm-team-note', 'data-team': 'owner-inactive', text: t(isOrgAdmin() ? 'team_owner_inactive_admin' : 'team_owner_inactive') })];
      }
    } else if (isOrgAdmin()) {
      body = el('p', { class: 'adm-team-note', 'data-team': 'owner-legacy', text: t('team_owner_legacy_you') });
    } else {
      return null;
    }
    return dCard(t('team_owner_card'), body, null, 'adm-team-card adm-team-owner-card');
  }
  // «الإدارة»: admins (owner badge), branch managers, supervisors
  function teamMgmtCard(mgmt, rows, owner, manage) {
    var acts = [];
    if (owner && teamInviteRoles(['admin']).length) {
      acts.push(dBtn([svgIcon('plus'), t('team_add_admin')], 'btn-primary', function () { inviteDialog({ only: ['admin'], adminOnly: true, title: 'team_add_admin_title' }); }, { 'data-team': 'add-admin' }));
    }
    var lower = TEAM_MANAGEMENT.filter(function (r) { return r !== 'admin'; });   // branch_manager, supervisor
    if (manage && teamInviteRoles(lower).length) {
      acts.push(dBtn([svgIcon('plus'), t('team_invite_mgmt')], owner ? 'btn-ghost' : 'btn-primary', function () { inviteDialog({ only: lower, title: 'team_invite_mgmt_title' }); }, { 'data-team': 'invite-mgmt' }));
    }
    if (isRealOwner(rows) && transferTargets(mgmt).length) {
      acts.push(dBtn(t('team_transfer'), 'btn-ghost', function () { transferDialog(mgmt); }, { 'data-team': 'transfer' }));
    }
    var body = [membersTable(mgmt, manage)];
    if (isOrgAdmin() && !owner) body.unshift(el('p', { class: 'adm-team-note', 'data-team': 'admins-note', text: t('team_admins_note') }));
    return dCard(t('team_mgmt_card'), body, acts, 'adm-team-card adm-team-admins');
  }
  // «الموظفون»: the five employee roles only
  function teamStaffCard(staff, manage) {
    var roles = manage ? teamInviteRoles(TEAM_EMPLOYEES) : [];
    var acts = roles.length ? [dBtn([svgIcon('plus'), t('team_invite_staff')], 'btn-primary', function () { inviteDialog({ only: TEAM_EMPLOYEES, title: 'team_invite_staff_title' }); }, { 'data-team': 'invite-staff' })] : [];
    return dCard(t('team_staff_card'), membersTable(staff, manage), acts, 'adm-team-card adm-team-staff');
  }
  function membersTable(list, manage) {
    return dTable([t('col_user'), manage ? t('col_email') : t('col_phone'), t('col_role'), t('col_branch'), t('f_status'), t('col_since'), ''], list.map(function (m) {
      var me = isMe(m), act = null;
      if (manage && canManageMember(m)) {
        act = dBtn(m.is_active ? t('deactivate') : t('activate'), 'btn-ghost' + (m.is_active ? ' adm-text-danger' : ''), function (btn) { memberToggle(m, !m.is_active, btn); }, { 'data-member': m.id });
      }
      return el('tr', { class: m.is_active ? null : 'adm-voided', 'data-member-row': m.id }, [
        el('td', null, [el('strong', { text: m.full_name || t('no_name') }), me ? [' ', dBadge('teal', t('you'))] : null,
          m.is_owner === true ? [' ', el('span', { class: badgeCls('neutral') + ' adm-owner-badge', text: t('team_owner_badge') })] : null]),
        el('td', null, dLtr(manage ? m.email : m.phone)),
        el('td', { text: (isEn() ? m.role_label_en : m.role_label_ar) || roleLabel(m.role) }),
        el('td', { text: m.branch_id ? (m.branch_name_ar && !isEn() ? m.branch_name_ar : (branchName(m.branch_id) || m.branch_code || t('branch_specific'))) : t('all_branches') }),
        el('td', null, m.is_active ? dBadge('success', t('active')) : dBadge('danger', t('suspended'))),
        el('td', { text: fmtWhen(m.created_at) }),
        el('td', null, act)
      ]);
    }), t('members_empty'));
  }
  function memberToggle(m, to, btn) {
    (to ? Promise.resolve(true) : askConfirm({ title: t('deactivate'), text: t('member_deactivate_confirm'), okText: t('deactivate'), danger: true })).then(function (yes) {
      if (!yes) return;
      btn.disabled = true;
      api.setMembershipActive(m.id, to).then(function (r) {
        btn.disabled = false;
        if (r.error) {
          var f = errField(r.error);
          return toast(errCode(r.error) === 'MRS_FORBIDDEN' && f !== 'owner' && f !== 'owner_only' ? t('member_forbidden') : teamErr(r.error), 'error');
        }
        toast(T.common.saved, 'success'); rerender();
      });
    });
  }
  // «نقل الملكية»: the owner hands the flag to another ACTIVE org-wide admin (owner_transfer)
  function transferTargets(admins) {
    return admins.filter(function (m) { return m.role === 'admin' && !m.branch_id && m.is_active && m.is_owner !== true && !isMe(m); });
  }
  function transferDialog(admins) {
    var targets = transferTargets(admins);
    if (!targets.length) return toast(t('team_transfer_none'), 'warning');
    openDialog({
      title: t('team_transfer_title'), submit: t('team_transfer_submit'), danger: true, body: '',
      onOpen: function (body) {
        body.appendChild(dAlert('warning', t('team_transfer_info')));
        body.appendChild(dGrid([dField({ name: 'target', label: t('team_transfer_to'), type: 'select', req: true, full: true, value: '',
          options: [['', t('team_transfer_pick')]].concat(targets.map(function (m) { return [m.id, (m.full_name || t('no_name')) + (m.email ? ' — ' + m.email : '')]; })) })]));
      },
      onSubmit: function (form) {
        var id = fval(form, 'target');
        var m = targets.filter(function (x) { return x.id === id; })[0];
        if (!m) return t('team_transfer_required');
        return askConfirm({ title: t('team_transfer_title'), text: t('team_transfer_confirm', { name: m.full_name || m.email || t('no_name') }), okText: t('team_transfer_submit'), danger: true }).then(function (yes) {
          if (!yes) return false;
          return call('ownerTransfer', S.orgId, m.id).then(function (r) {
            if (r.error) return teamErr(r.error);
            // the flag moved: this user is no longer the owner (my_context is re-read below)
            S.memberships.forEach(function (x) { if (x.is_owner === true) x.is_owner = false; });
            toast(t('team_transfer_done'), 'success');
            refreshMyContext().then(function () { rerender(); });
            return true;
          });
        });
      }
    });
  }
  // re-read my_context after a change of this user's own memberships (the owner flag)
  function refreshMyContext() {
    if (!api || typeof api.myContext !== 'function') return Promise.resolve();
    return Promise.resolve(api.myContext(true)).then(function (c) {
      if (!c || c.error || !c.data) return;
      S.ctx = c.data;
      S.memberships = (S.ctx.memberships || []).filter(function (m) { return m.org_id === S.orgId && R.staff.indexOf(m.role) !== -1; });
    }, function () { /* keep the local change */ });
  }

  function inviteStatus(i) {
    if (i.status) return i.status;
    if (i.accepted_at) return 'accepted';
    if (i.revoked_at) return 'revoked';
    if (i.expires_at && new Date(i.expires_at) < new Date()) return 'expired';
    return 'pending';
  }
  var INVITE_TONE = { pending: 'blue', expired: 'warning', accepted: 'success', revoked: 'danger' };
  function invitesTable(list) {
    var shown = list.filter(function (i) { var s = inviteStatus(i); return S.g2.allInvites || s === 'pending' || s === 'expired'; });
    return dTable([t('col_email'), t('col_role'), t('col_branch'), t('f_status'), t('col_expires'), t('col_created'), ''], shown.map(function (i) {
      var st = inviteStatus(i), acts = [];
      // an admin invitation is the owner's to re-issue / revoke (app.invitation_authorized)
      var mine = i.role !== 'admin' || isOrgOwner();
      if (mine && (st === 'pending' || st === 'expired')) acts.push(dBtn(t('reissue'), 'btn-ghost', function (btn) { inviteReissue(i.id, btn); }));
      if (mine && st === 'pending') acts.push(dBtn(t('revoke'), 'btn-ghost adm-text-danger', function (btn) { inviteRevoke(i.id, btn); }));
      var who2 = i.role === 'client' && (i.client_name_ar || i.client_name) ? [el('span', { class: 'adm-sub', text: i.client_name_ar || i.client_name })] : null;
      return el('tr', { class: st === 'revoked' ? 'adm-voided' : null }, [
        el('td', null, [dLtr(i.email), who2]),
        el('td', { text: roleLabel(i.role) }),
        el('td', { text: i.branch_id ? (i.branch_name_ar || branchName(i.branch_id) || t('branch_specific')) : t('all_branches') }),
        el('td', null, dBadge(INVITE_TONE[st] || 'blue', t('inv_' + st))),
        el('td', { text: fmtWhen(i.expires_at, true) }),
        el('td', { text: fmtWhen(i.created_at) }),
        el('td', null, el('div', { class: 'adm-row-actions' }, acts))
      ]);
    }), S.g2.allInvites ? t('invites_empty_all') : t('invites_empty'));
  }

  // opts.only: the roles of one «الفريق» panel (limited to what this user may invite); opts.title: the dialog
  // title key; opts.adminOnly: «إضافة مسؤول» (role admin, the owner only: its own info line and refusal)
  function inviteDialog(opts) {
    opts = opts || {};
    var roles = inviteRoles(), admin = isOrgAdmin(), own = managedBranches();
    if (opts.only) roles = roles.filter(function (r) { return opts.only.indexOf(r) !== -1; });
    if (!roles.length) return toast(opts.adminOnly ? t('team_err_owner_only') : t('forbidden'), 'error');
    var bOpts = admin ? [['', t('all_branches')]] : [];
    S.branches.filter(function (b) { return b.is_active && (admin || own.indexOf(b.id) !== -1); }).forEach(function (b) { bOpts.push([b.id, b.name_ar + ' (' + b.code + ')']); });
    openDialog({
      title: t(opts.title || 'invite_title'), submit: t('invite_submit'), body: '',
      onOpen: function (body) {
        // owner 2026-12-13: one typing box (hidden input name=client); the old search box + list only without client-combo.js
        var cc = clientCombo({ id: 'adg-client', name: 'client', required: true, placeholder: t('client_search_ph') });
        var clientSel = cc ? null : el('select', { class: 'form-control', id: 'adg-client', name: 'client' }, el('option', { value: '', text: t('client_pick') }));
        var clientQ = cc ? null : el('input', { class: 'form-control', type: 'search', id: 'adg-client-q', placeholder: t('client_search_ph'), maxlength: 60, 'aria-label': t('client_search_ph') });
        var loadClients = function () {
          if (cc) return;
          api.listClients({ orgId: S.orgId, search: clientQ.value.trim().slice(0, 60), limit: 20 }).then(function (cr) {
            var keep = clientSel.value;
            clientSel.textContent = '';
            clientSel.appendChild(el('option', { value: '', text: cr.error ? apiErr(cr.error) : t('client_pick') }));
            (cr.data || []).forEach(function (c) { clientSel.appendChild(el('option', { value: c.id, text: c.name_ar + (c.cr_number ? ' — ' + c.cr_number : '') })); });
            clientSel.value = keep;
          });
        };
        if (clientQ) clientQ.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); loadClients(); } });
        var clientBox = el('div', { class: 'form-group adm-full', hidden: true }, [
          el('label', { class: 'form-label', for: 'adg-client' }, [t('f_client'), el('span', { class: 'req', 'aria-hidden': 'true', text: ' *' })]),
          cc ? cc.node : el('div', { class: 'adm-inline-row' }, [clientQ, dBtn(T.common.search, 'btn-ghost', loadClients)]),
          clientSel, el('span', { class: 'form-hint', text: t('client_hint') })
        ]);
        body.appendChild(dAlert('info', opts.adminOnly ? t('team_add_admin_info') : (admin ? t('invite_info_admin') : t('invite_info_bm'))));
        body.appendChild(dGrid([
          dField({ name: 'email', label: t('f_email'), type: 'email', req: true, ltr: true, max: 160, autocomplete: 'off', full: true }),
          dField({ name: 'role', label: t('col_role'), type: 'select', req: true, value: roles.indexOf('clearance_staff') !== -1 ? 'clearance_staff' : roles[0], options: roles.map(function (r) { return [r, roleLabel(r)]; }) }),
          dField({ name: 'branch', label: t('col_branch'), type: 'select', req: !admin, value: admin ? '' : (own[0] || ''), options: bOpts, hint: t('branch_hint') }),
          clientBox
        ]));
        var form = body.closest('form'), roleSel = form.elements.role, branchSel = form.elements.branch;
        var sync = function () {
          var r = roleSel.value;
          // admin, supervisor (org-wide by construction since G4) and client-portal invitations carry no branch
          var noBranch = r === 'admin' || r === 'supervisor' || r === 'client';
          branchSel.disabled = noBranch;
          if (noBranch) branchSel.value = '';
          else if (!admin && !branchSel.value && branchSel.options.length) branchSel.selectedIndex = 0;
          branchSel.required = !noBranch && (!admin || r === 'branch_manager');
          clientBox.hidden = r !== 'client';
          if (r === 'client' && clientSel && clientSel.options.length <= 1) loadClients();
        };
        roleSel.addEventListener('change', sync); sync();
      },
      onSubmit: function (form) {
        var email = String(fval(form, 'email') || '').trim().toLowerCase();
        if (!email || email.length > 160 || !EMAIL_RE.test(email)) return t('email_invalid');
        var role = fval(form, 'role');
        if (roles.indexOf(role) === -1) return t('role_required');
        var branch = (role === 'admin' || role === 'supervisor' || role === 'client') ? null : (fval(form, 'branch') || null);
        if (role !== 'client' && (role === 'branch_manager' || !admin) && !branch) return t('branch_required');
        var client = role === 'client' ? (fval(form, 'client') || null) : null;
        if (role === 'client' && !client) return t('client_required');
        var payload = { email: email, role: role };
        if (branch) payload.branch_id = branch;
        if (client) payload.client_id = client;
        payload.idempotencyKey = idemKey('invite', payload);
        var ask = role === 'admin' ? askConfirm({ title: roleLabel('admin'), text: t('admin_confirm'), okText: t('invite_submit') }) : Promise.resolve(true);
        return ask.then(function (yes) { return yes ? call('invite', S.orgId, payload) : null; }).then(function (r) {
          if (!r) return false;
          idemSettle('invite', r.error);
          if (r.error) return errCode(r.error) === 'DUPLICATE' ? t('invite_dup') : teamErr(r.error);
          showLink(r.data || {}, t('invite_done_title'));
          rerender();
          return false;   // keep the dialog open on the one-time link
        });
      }
    });
  }
  // One-time accept link (token is never stored client-side; it disappears with the dialog).
  function showLink(data, title) {
    if (!dlg.open) openDialog({ title: title, body: '', noSubmit: true });
    dlgTitle.textContent = title;
    dlgHandler = null; dlgSubmit.hidden = true; dlgErr.hidden = true;
    dlgBody.textContent = '';
    var info = dKv([
      data.email ? [t('f_email'), dLtr(data.email)] : null,
      data.role ? [t('col_role'), roleLabel(data.role)] : null,
      data.expires_at ? [t('col_expires'), fmtWhen(data.expires_at, true)] : null
    ]);
    if (!data.token) {
      // idempotent replay: the secret was already shown once and is not stored server-side
      append(dlgBody, [dAlert('warning', t('link_already_shown')), info,
        data.invitation_id && UUID_RE.test(data.invitation_id) ? el('div', { class: 'btn-group' }, dBtn(t('reissue'), 'btn-primary', function (btn) { inviteReissue(data.invitation_id, btn, true); })) : null]);
      return;
    }
    var url = new URL('login.html?invite=' + encodeURIComponent(String(data.token)), location.href).href;
    var input = el('input', { class: 'form-control adm-link-input', type: 'text', readOnly: true, dir: 'ltr', value: url, 'aria-label': t('link_label'), onfocus: function (e) { e.target.select(); } });
    append(dlgBody, [
      dAlert('warning', t('link_once_warning')),
      el('div', { class: 'adm-token' }, [el('strong', { text: t('link_label') }), input,
        // Copy, or share through WhatsApp (wa.me opens the person's own WhatsApp with the text ready; the system sends nothing)
        el('div', { class: 'btn-group' }, [dBtn(t('copy'), 'btn-primary', function () { copyText(input); }),
          el('a', { class: 'btn btn-sm btn-secondary', href: 'https://wa.me/?text=' + encodeURIComponent(t('wa_invite_text', { url: url })),
            target: '_blank', rel: 'noopener noreferrer', 'data-invite-wa': '', text: t('share_whatsapp') })])]),
      info, el('p', { class: 'form-hint', text: t('link_hint') })
    ]);
  }
  function copyText(input) {
    var done = function () { toast(t('copied'), 'success'); };
    var fallback = function () {
      input.focus(); input.select();
      try { if (document.execCommand('copy')) done(); else toast(t('copy_failed'), 'warning'); } catch (e) { toast(t('copy_failed'), 'warning'); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(done, fallback);
    else fallback();
  }
  function inviteRevoke(id, btn) {
    askConfirm({ title: t('revoke'), text: t('revoke_confirm'), okText: t('revoke'), danger: true }).then(function (yes) {
      if (!yes) return;
      btn.disabled = true;
      call('revokeInvitation', id).then(function (r) {
        btn.disabled = false;
        if (r.error) return toast(apiErr(r.error), 'error');
        toast(t('revoked_ok'), 'success'); rerender();
      });
    });
  }
  function inviteReissue(id, btn, inDialog) {
    askConfirm({ title: t('reissue'), text: t('reissue_confirm'), okText: t('reissue') }).then(function (yes) {
      if (!yes) return;
      btn.disabled = true;
      call('reissueInvitation', id).then(function (r) {
        btn.disabled = false;
        if (r.error) { if (inDialog) dialogError(apiErr(r.error)); else toast(apiErr(r.error), 'error'); return; }
        showLink(r.data || {}, t('reissue_done_title'));
        rerender();
      });
    });
  }

  /* ------------------------------------------------------------------
     سجل التدقيق — admin_audit_log reader (admin + supervisor)
     ------------------------------------------------------------------ */
  var AUDIT_PAGE = 50;
  var AUDIT_TABLES = ['organizations', 'branches', 'memberships', 'invitations', 'clients', 'client_users', 'service_requests', 'transactions',
    'containers', 'documents', 'document_extractions', 'import_batches', 'contact_messages'];
  function dayISO(v, end) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); if (!m) return null;
    var d = end ? new Date(+m[1], m[2] - 1, +m[3], 23, 59, 59, 999) : new Date(+m[1], m[2] - 1, +m[3], 0, 0, 0, 0);
    return isNaN(d) ? null : d.toISOString();
  }
  // Owner review 26 Nov: business labels from rpt/audit-diff.js (MarsaAuditDiff); raw table / field names, row ids and the
  // database role only with ?debug=1. Automatic system movements are loaded but hidden until «إظهار حركات النظام» is ticked.
  function AD() { return window.MarsaAuditDiff || null; }
  // developer labels (raw names, ids, internal references) only with ?debug=1 in the address
  function auditDebug() {
    var a = AD();
    if (a && typeof a.debug === 'function') return !!a.debug();
    try { return /(?:^|[?&])debug=1(?:&|$)/.test(String(window.location.search || '').replace(/^\?/, '')); } catch (e) { return false; }
  }
  function auditLt(k, vars) { var x = window.MarsaI18n, key = 'lrpt.' + k, v = x && typeof x.t === 'function' ? x.t(key, vars) : null; return v && v !== key ? v : null; }
  function auditTable(n) { var a = AD(); return a && typeof a.tableLabel === 'function' ? a.tableLabel(n) : (auditLt('tbl_' + n) || String(n || '')); }
  function auditField(table, f) { var a = AD(); return a && typeof a.knownLabel === 'function' ? a.knownLabel(table, f) : null; }
  function auditIsSystem(row) {
    var a = AD();
    if (a && typeof a.isSystem === 'function') return a.isSystem(row);
    return !row || !row.actor || row.actor_role === 'service_role';
  }
  var AUDIT_NAMES = {};   // user id → full name of this org's members (the actor filter list)
  var AUDIT_SHOW_SYSTEM = false;
  function auditActors() {
    var p = isOrgAdmin() ? L.adminListMembers(S.orgId).then(function (r) { return r.error ? [] : rowsOf(r.data); })
      : api.listMemberships(S.orgId).then(function (r) { return r.error ? [] : (r.data || []).map(function (m) { return { user_id: m.user_id, full_name: m.profiles && m.profiles.full_name }; }); });
    return p.then(function (list) {
      var seen = {};
      return list.filter(function (m) { if (!m.user_id || seen[m.user_id]) return false; seen[m.user_id] = 1; return true; });
    });
  }
  function renderAudit() {
    var f = S.g2.audit;
    return auditActors().then(function (actors) {
      var out = frag(dHead(viewLabel('audit'), t('audit_sub')));
      var dbg = auditDebug();
      AUDIT_NAMES = {};
      actors.forEach(function (m) { if (m.user_id && m.full_name) AUDIT_NAMES[m.user_id] = m.full_name; });
      var actorCtl = actors.length
        ? el('select', { class: 'form-control', id: 'adg-a-actor', name: 'actor' }, [el('option', { value: '', text: T.common.all })].concat(actors.map(function (m) {
          return el('option', { value: m.user_id, text: (m.full_name || t('no_name')) + (m.email ? ' — ' + m.email : '') });
        })))
        : el('input', { class: 'form-control', id: 'adg-a-actor', name: 'actor', dir: 'ltr', maxlength: 36, placeholder: 'UUID' });
      actorCtl.value = f.actor || '';
      var tableSel = el('select', { class: 'form-control', id: 'adg-a-table', name: 'table' }, [el('option', { value: '', text: T.common.all })].concat(AUDIT_TABLES.map(function (n) {
        return el('option', { value: n, text: auditTable(n) });
      })));
      tableSel.value = f.table || '';
      var grp = function (id, label, ctl, grow) { return el('div', { class: 'form-group' + (grow ? ' adm-grow' : '') }, [el('label', { class: 'form-label', for: id, text: label }), ctl]); };
      var filt = el('form', { class: 'adm-filters card', novalidate: true }, [
        grp('adg-a-table', t('col_table'), tableSel),
        grp('adg-a-actor', t('col_actor'), actorCtl),
        grp('adg-a-from', t('f_from'), el('input', { class: 'form-control', type: 'date', id: 'adg-a-from', name: 'from', value: f.from })),
        grp('adg-a-to', t('f_to'), el('input', { class: 'form-control', type: 'date', id: 'adg-a-to', name: 'to', value: f.to })),
        // the row-id filter is a developer tool: kept, shown only with ?debug=1
        dbg ? grp('adg-a-row', t('col_row'), el('input', { class: 'form-control', id: 'adg-a-row', name: 'rowId', dir: 'ltr', maxlength: 64, value: f.rowId }), true)
          : el('input', { type: 'hidden', id: 'adg-a-row', name: 'rowId', value: f.rowId || '' }),
        el('button', { class: 'btn btn-primary', type: 'submit', text: T.common.search }),
        dBtn(t('reset'), 'btn-ghost', function () { S.g2.audit = { table: '', actor: '', from: '', to: '', rowId: '' }; rerender(); })
      ]);
      filt.addEventListener('submit', function (e) {
        e.preventDefault();
        var a = String(filt.elements.actor.value || '').trim();
        if (a && !UUID_RE.test(a)) return toast(t('err_actor'), 'warning');
        S.g2.audit = { table: filt.elements.table.value, actor: a, from: filt.elements.from.value, to: filt.elements.to.value, rowId: String(filt.elements.rowId.value || '').trim().slice(0, 64) };
        rerender();
      });
      out.appendChild(filt);
      var sysBox = el('input', { type: 'checkbox', id: 'adg-a-sys', name: 'show_system' });
      sysBox.checked = AUDIT_SHOW_SYSTEM;
      sysBox.addEventListener('change', function () { AUDIT_SHOW_SYSTEM = !!sysBox.checked; draw(); });
      out.appendChild(el('label', { class: 'adm-audit-sys text-xs', for: 'adg-a-sys' }, [sysBox, ' ' + t('audit_show_system')]));

      var tbody = el('tbody'), more = el('div', { class: 'adm-pager' });
      var status = el('p', { class: 'adm-count text-xs text-muted' });
      var heads = dbg ? [t('col_time'), t('col_area'), t('col_action'), t('col_row'), t('col_actor'), t('col_changed'), '']
        : [t('col_time'), t('col_area'), t('col_action'), t('col_actor'), t('col_changed'), ''];
      out.appendChild(el('div', { class: 'table-wrap' }, el('table', { class: 'table table-striped adm-table' }, [
        el('thead', null, el('tr', null, heads.map(function (h) { return el('th', { scope: 'col', text: h }); }))),
        tbody
      ])));
      out.appendChild(append(more, status));
      var total = 0, lastId = null, loaded = [];
      function draw() {
        tbody.textContent = '';
        var vis = loaded.filter(function (row) { return AUDIT_SHOW_SYSTEM || !auditIsSystem(row); }), hid = loaded.length - vis.length;
        if (!vis.length) tbody.appendChild(el('tr', null, el('td', { colspan: heads.length, class: 'adm-empty', text: T.common.empty })));
        vis.forEach(function (row) { tbody.appendChild(auditRow(row, dbg)); });
        status.textContent = t('audit_count', { n: vis.length }) + (hid ? ' — ' + t('audit_system_hidden', { n: hid }) : '');
      }
      var olderBtn = dBtn(t('older'), 'btn-ghost', function (btn) { load(btn); });
      more.appendChild(olderBtn);

      function load(btn) {
        var p = { limit: AUDIT_PAGE };
        if (f.table) p.table_name = f.table;
        if (f.actor) p.actor = f.actor;
        if (f.from) p.from = dayISO(f.from, false);
        if (f.to) p.to = dayISO(f.to, true);
        if (f.rowId) p.row_id = f.rowId;
        if (lastId != null) p.before_id = lastId;
        if (btn) btn.disabled = true;
        return call('auditLog', S.orgId, p).then(function (r) {
          if (btn) btn.disabled = false;
          if (r.error) {
            if (!total) { tbody.textContent = ''; olderBtn.hidden = true; }
            toast(apiErr(r.error), 'error');
            if (!total && more.parentNode) more.parentNode.insertBefore(dAlert(isForbidden(r.error) ? 'warning' : 'danger', apiErr(r.error)), more);
            return;
          }
          var list = rowsOf(r.data);
          loaded = loaded.concat(list);
          total += list.length;
          if (list.length) lastId = list[list.length - 1].id;
          olderBtn.hidden = list.length < AUDIT_PAGE;
          draw();
        });
      }
      return load(null).then(function () { return out; });
    });
  }
  function actionLabel(a) { var k = 'act_' + String(a || '').toLowerCase(), s = t(k); return s === k ? String(a || '') : s; }
  var ACTION_TONE = { INSERT: 'success', UPDATE: 'blue', DELETE: 'danger' };
  // the person's name (never an id or the database role); a system movement says «النظام»
  function auditActor(row) {
    if (auditIsSystem(row)) return t('who_system');
    if (S.ctx && row.actor === S.ctx.user_id) return t('you');
    var n = AUDIT_NAMES[row.actor] || S.profiles[row.actor];
    if (n) return n;
    if (row.actor_email) return el('bdi', { dir: 'ltr', text: row.actor_email });
    return t('who_staff');
  }
  // business names of the changed fields; fields without one are counted, never named (raw names only with ?debug=1)
  function auditFieldNames(row, dbg) {
    var cf = Array.isArray(row.changed_fields) ? row.changed_fields : [];
    if (dbg) return cf;
    var named = [], other = 0;
    cf.forEach(function (f) { var l = auditField(row.table_name, f); if (l) { if (named.indexOf(l) === -1) named.push(l); } else other++; });
    if (other) named.push(t('audit_other_fields', { n: other }));
    return named;
  }
  function auditRow(row, dbg) {
    var names = auditFieldNames(row, dbg);
    var cfText = names.length ? names.slice(0, 5).join('، ') + (names.length > 5 ? ' …(+' + (names.length - 5) + ')' : '') : T.common.none;
    return el('tr', { class: auditIsSystem(row) ? 'adm-audit-system' : null }, [
      el('td', { text: fmtWhen(row.at || row.created_at, true) }),
      el('td', { text: auditTable(row.table_name) }),
      el('td', null, dBadge(ACTION_TONE[row.action] || 'blue', actionLabel(row.action))),
      dbg ? el('td', null, row.row_id ? el('bdi', { dir: 'ltr', class: 'num adm-hash', title: String(row.row_id), text: String(row.row_id).slice(0, 8) }) : T.common.none) : null,
      el('td', null, [auditActor(row), dbg && row.actor_role ? el('span', { class: 'adm-sub', dir: 'ltr', text: String(row.actor_role) }) : null]),
      el('td', null, el('bdi', { dir: dbg ? 'ltr' : 'auto', class: 'adm-audit-fields', text: cfText })),
      el('td', null, dBtn(t('details'), 'btn-ghost', function () { auditDetails(row); }))
    ]);
  }
  // one value in staff words (codes → labels, row ids never raw); the raw JSON only with ?debug=1
  function auditVal(row, k, v, dbg) {
    if (dbg) return valText(v);
    if (v === undefined || v === null || v === '') return T.common.none;
    var a = AD();
    if (a && typeof a.value === 'function') { var s = a.value(row.table_name, k, v); return s == null ? T.common.none : s; }
    return valText(v);
  }
  function valText(v) {
    if (v === undefined) return T.common.none;
    if (v === null) return 'null';
    if (typeof v === 'object') { try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); } }
    return String(v);
  }
  function auditDetails(row) {
    var oldD = row.old_data && typeof row.old_data === 'object' ? row.old_data : {};
    var newD = row.new_data && typeof row.new_data === 'object' ? row.new_data : {};
    var cf = Array.isArray(row.changed_fields) ? row.changed_fields : [];
    var dbg = auditDebug();
    var keys = cf.length ? cf : Object.keys(oldD).concat(Object.keys(newD)).filter(function (k, i, a) { return a.indexOf(k) === i; }).sort();
    // staff view: only fields with a business name (no ids / links / technical columns)
    var hiddenN = 0;
    if (!dbg) keys = keys.filter(function (k) { var ok = !!auditField(row.table_name, k) && !/(^|_)id$/.test(k); if (!ok) hiddenN++; return ok; });
    openDialog({
      title: t('audit_detail_title'), body: '', noSubmit: true, wide: true,
      onOpen: function (body) {
        append(body, [
          dKv([
            [t('col_time'), fmtWhen(row.at || row.created_at, true)], [t('col_area'), auditTable(row.table_name)],
            [t('col_action'), actionLabel(row.action)], dbg ? [t('col_row'), dLtr(row.row_id ? String(row.row_id) : '')] : null,
            [t('col_actor'), auditActor(row)], dbg && row.actor_role ? [t('col_role'), dLtr(String(row.actor_role))] : null,
            [t('col_changed'), dbg ? (cf.length ? el('bdi', { dir: 'ltr', text: cf.join(', ') }) : T.common.none) : (auditFieldNames(row, false).join('، ') || T.common.none)]
          ].filter(Boolean)),
          dTable([t('col_field'), t('col_before'), t('col_after')], keys.map(function (k) {
            var changed = !cf.length || cf.indexOf(k) !== -1;
            return el('tr', { class: changed ? 'adm-audit-changed' : null }, [
              el('td', null, dbg ? el('bdi', { dir: 'ltr', class: 'num', text: k }) : auditField(row.table_name, k)),
              el('td', null, el('div', { class: 'adm-pre adm-audit-val', dir: 'auto', text: row.action === 'INSERT' ? T.common.none : auditVal(row, k, oldD[k], dbg) })),
              el('td', null, el('div', { class: 'adm-pre adm-audit-val', dir: 'auto', text: row.action === 'DELETE' ? T.common.none : auditVal(row, k, newD[k], dbg) }))
            ]);
          }), t('audit_no_fields')),
          hiddenN ? el('p', { class: 'text-xs text-muted', text: t('audit_other_fields', { n: hiddenN }) }) : null
        ]);
      }
    });
  }

  /* ------------------------------------------------------------------
     أخطاء الواجهة — admin_recent_errors (already scrubbed server-side)
     ------------------------------------------------------------------ */
  function renderErrors() {
    return call('recentErrors', S.orgId).then(function (r) {
      var out = frag(dHead(viewLabel('errors'), t('errors_sub')));
      if (r.error) return append(out, dAlert(isForbidden(r.error) ? 'warning' : 'danger', apiErr(r.error)));
      var list = rowsOf(r.data);
      out.appendChild(dTable([t('col_time'), t('col_page'), t('col_code'), t('col_message'), t('col_user'), t('col_ua')], list.map(function (x) {
        var ua = String(x.ua || '');
        return el('tr', null, [
          el('td', { text: fmtWhen(x.created_at, true) }),
          el('td', null, dLtr(x.page)),
          el('td', null, dLtr(x.code)),
          el('td', null, el('div', { class: 'adm-pre', dir: 'auto', text: x.message || T.common.none })),
          el('td', { text: x.user_id ? who(x.user_id) : t('visitor') }),
          el('td', null, ua ? el('bdi', { dir: 'ltr', class: 'text-xs', title: ua, text: ua.length > 60 ? ua.slice(0, 60) + '…' : ua }) : T.common.none)
        ]);
      }), t('errors_empty')));
      return out;
    });
  }

  /* ------------------------------------------------------------------
     Active org: the shell's org switcher (MarsaApi.setActiveOrg) fires
     'marsa:orgchange'; reload this org's context and views.
     ------------------------------------------------------------------ */
  function resetOrgState() {
    S.profiles = {};
    Object.keys(S.filters).forEach(function (k) { S.filters[k].offset = 0; if ('branchId' in S.filters[k]) S.filters[k].branchId = ''; if ('search' in S.filters[k]) S.filters[k].search = ''; });
    S.list = {};
    S.g2 = { audit: { table: '', actor: '', from: '', to: '', rowId: '' }, allInvites: false };
    Object.keys(TX_CACHE).forEach(function (k) { delete TX_CACHE[k]; });
    Object.keys(MSG_CACHE).forEach(function (k) { delete MSG_CACHE[k]; });
    Object.keys(CLIENT_CACHE).forEach(function (k) { delete CLIENT_CACHE[k]; });
    IDEM = {};
  }
  var orgPending = null;   // org id being loaded after a switch
  function onOrgChange(id) {
    if (!S.ctx || (id && (id === S.orgId || id === orgPending))) return;   // first boot reads the active org itself
    orgPending = id || null;
    if (dlg && dlg.open) closeDialog();
    resetOrgState();
    // detail routes point at the previous org's rows → back to the overview (no extra hashchange render)
    if (DETAIL[parseHash().name]) { try { history.replaceState(null, '', '#dashboard'); } catch (err) { /* ignore */ } }
    showGate('loading');
    // memberships of every org are already in my_context; refetch it so roles are current
    api.myContext(true).then(function (c) {
      return withContext(c.error ? S.ctx : (c.data || S.ctx));
    }).then(function () { orgPending = null; }, function (err) { orgPending = null; showGate('error', errText(err)); });
  }
  window.addEventListener('marsa:orgchange', function (e) { onOrgChange(e && e.detail && e.detail.orgId); });
  window.addEventListener('marsa:langchange', function () {
    if (app.hidden) return;
    fillMe(); buildNav(); fillOrgSwitch(); route(true);
  });

  /* ------------------------------------------------------------------
     Event delegation
     ------------------------------------------------------------------ */
  view.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el || el.tagName === 'INPUT') return;
    var a = el.getAttribute('data-act'), id = el.getAttribute('data-id'), tx = el.getAttribute('data-tx');
    if (id && !UUID_RE.test(id)) return;
    if (tx && !UUID_RE.test(tx)) return;
    switch (a) {
      case 'refresh': route(true); break;
      case 'req-review': reqReview(id); break;
      case 'req-reject': reqReject(id); break;
      case 'req-convert': reqConvert(id); break;
      case 'tx-edit': txEdit(id); break;
      case 'tx-token': txToken(id); break;
      case 'ctr-add': containerDialog(tx, null); break;
      case 'ctr-edit': containerDialog(tx, id); break;
      case 'doc-open': docOpen(id); break;
      case 'doc-classify': docClassify(tx, id); break;
      case 'doc-visibility': docVisibility(tx, id, el.getAttribute('data-to') === 'client' ? 'client' : 'internal'); break;
      case 'doc-void': docVoid(tx, id); break;
      case 'doc-version': docVersion(tx, id); break;
      case 'client-new': clientDialog(null); break;
      case 'client-edit': clientDialog(id); break;
      case 'msg-view': msgView(id); break;
      case 'imp-commit': impCommit(id); break;
      case 'imp-cancel': impCancel(id); break;
    }
  });
  view.addEventListener('change', function (e) {
    if (e.target.matches('[data-act="toggle-voided"]')) { S.showVoided = e.target.checked; rerender(); }
    var form = e.target.closest('[data-form="tx-status"]');
    if (form && e.target.name === 'status') {
      var opt = e.target.selectedOptions && e.target.selectedOptions[0];
      var note = form.elements.note;
      if (note) note.required = !!(opt && opt.getAttribute('data-back'));
    }
  });
  // G3.10 manager override of the document gate (reason required; logged as a docs_override event).
  // The override is explicit (p_docs_override) and sent only from here: a typed status note never bypasses the gate.
  function docsOverride(txId, st, kindText, prefill, done) {
    var after = typeof done === 'function' ? done : rerender;
    opsModal({
      title: t('docs_override_title'), submitText: t('docs_override_submit'), danger: true,
      body: [
        dAlert('warning', t('docs_missing_block', { kinds: kindText })),
        el('p', { class: 'form-hint', text: t('docs_override_lead') }),
        el('div', { class: 'form-group' }, [
          el('label', { class: 'form-label', for: 'adf-override-reason', text: t('docs_override_reason') }),
          el('textarea', { class: 'form-control', id: 'adf-override-reason', name: 'reason', rows: 3, maxlength: 2000, required: true, text: prefill || '' })
        ])
      ],
      onSubmit: function (form) {
        var why = nn(fval(form, 'reason'));
        if (!why) return t('docs_override_reason_req');
        return api.setTransactionStatus(txId, st, why, undefined, { docsOverride: true }).then(function (r) {
          if (r.error) return errText(r.error);
          toast(t('docs_override_done', { s: ownerStageDetail(st, (TX_CACHE[txId] || {}).steps) }), 'warning'); after();
          return true;
        });
      }
    });
  }
  view.addEventListener('submit', function (e) {
    var form = e.target.closest('[data-form]');
    if (!form) return;
    e.preventDefault();
    var kind = form.getAttribute('data-form');
    var btn = form.querySelector('[type=submit]');
    var done = function () { if (btn) btn.disabled = false; };
    if (btn) btn.disabled = true;
    var id = form.getAttribute('data-id') || form.getAttribute('data-tx');
    if (!id || !UUID_RE.test(id)) return done();
    if (kind === 'tx-status') {
      var st = form.elements.status.value, note = nn(form.elements.note.value);
      var opt = form.elements.status.selectedOptions[0];
      if (!st) { done(); return toast(tl('txa_cs_pick'), 'warning'); }
      if (opt && opt.getAttribute('data-back') && !note) { done(); return toast(noteRequiredText(), 'warning'); }
      api.setTransactionStatus(id, st, note).then(function (r) {
        done();
        if (r.error && errCode(r.error) === 'MRS_DOCS_MISSING') {
          // G3.10: only this move is blocked; the detail lists the missing document kinds
          var kinds = String(errField(r.error) || '').split(/[,\s{}"]+/).filter(Boolean).map(function (k) { return lbl('document_kind', k); });
          var kindText = kinds.join(isEn() ? ', ' : '، ') || T.common.none;
          // senior roles (app.senior_ops_roles) may override: the same move again, explicitly (p_docs_override)
          // with a mandatory reason; a typed note only pre-fills it. Branch scope is decided by the server.
          if (canAny(R.backward)) return docsOverride(id, st, kindText, note);
          return toast(t('docs_missing_block', { kinds: kindText }), 'error');
        }
        if (r.error) return toast(errText(r.error), 'error');
        // the remembered key of an earlier unknown result was replayed: that earlier change is what applied
        if (r.replayedEarlier) { toast(tl('txa_cs_replayed'), 'warning'); rerender(); return; }
        // defensive: an override the server applied is never reported as a plain success
        var ov = r.data && Array.isArray(r.data.docs_override) ? r.data.docs_override : [];
        if (ov.length) toast(t('docs_override_done', { s: ownerStageDetail(st, (TX_CACHE[id] || {}).steps) }) + ' (' + ov.map(function (k) { return lbl('document_kind', k); }).join(isEn() ? ', ' : '، ') + ')', 'warning');
        else toast(tl('txa_cs_done', { s: ownerStageDetail(st, (TX_CACHE[id] || {}).steps) }), 'success');
        rerender();
      });
    } else if (kind === 'tx-note') {
      var n = nn(form.elements.note.value);
      if (!n) { done(); return toast(T.common.required, 'warning'); }
      api.addNote(id, n).then(function (r) {
        done();
        if (r.error) return toast(errText(r.error), 'error');
        toast(tl('txa_note_done'), 'success'); rerender();
      });
    } else if (kind === 'doc-upload') {
      var file = form.elements.file.files[0];
      if (!file) { done(); return toast('اختر ملفًا.', 'warning'); }
      api.uploadDocument({
        file: file, transactionId: id, kind: form.elements.kind.value || 'other', visibility: form.elements.visibility.value || 'internal',
        source: form.elements.source.value || 'staff_scan', sourceRef: nn(form.elements.sourceRef.value)
      }).then(function (r) {
        done();
        if (r.error) { toast(errText(r.error), 'error'); if (r.data) rerender(); return; }
        toast('تم رفع المستند. صنّفه بعد المراجعة.', 'success'); rerender();
      });
    } else done();
  });

  /* ------------------------------------------------------------------ */
  function start() { boot(true); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
