/* ==========================================================================
   مرسى | MARSA — legacy step 8: transactions register + follow-up  →  #register (MarsaOps.views.register)
   --------------------------------------------------------------------------
   Contract: docs/online/LEGACY_REPORTS_AR.md §2–§3 (report_transactions / tx_attention, 20261124000100).
   Legacy: الرمز.js listTransactions / applyTransactionFilters_ (23-field search), Index.html renderTransactionsR12120,
   transactionQuickFiltersR12120, TRANSACTION_ATTENTION_RULES_R12120, buildTransactionsExportSheet_.

   * Filters (server, report_transactions keys): q (the 23 legacy fields), client / client code / category, port code,
     declaration stage(s), operational status(es), vessel, operator, agent, employee, unit-count range, unit type,
     transaction type, Daftra state (finance readers only), attention, date field + range, branch, sort.
     A hash query (#register?status=…, ?stage=…, ?daftra_state=draft, ?attention=any — the dashboard tiles and
     admin.js' #transactions?… redirect) replaces the filters once; the filters then live in the hash.
   * Quick filters «المتأخرة فقط» (attention any), «الحرجة فقط», «مسودات دفترة فقط» (finRead), re-export, Ro-Ro.
   * Attention banner: tx_attention totals of the SAME filters (critical / warning by reason) + the «المتأخرة فقط» toggle.
   * Table: stage row tones, the attention badge, a container tooltip (≤ 50 numbers), the Daftra state column for
     finance readers only (owner decision 2026-11-11 (5)), Excel-style column filters (rpt/colfilter.js) on the page.
   * Export: the 14-column follow-up file (MarsaExport defs.tx_followup) — XLSX / CSV / print A4 landscape, audited by
     logReportExport, exactly the filtered rows (server filters + the column filters), attention tones on the status cell.
   * «مسودات دفترة: N» (finance readers): report_transactions totals.by_daftra_state.draft of the same filters; its button
     applies the «مسودات دفترة فقط» quick filter. A click anywhere on a row opens the transaction (#txv/<id>, the ref link's
     target) unless it lands on a link / button / field / the container list or ends a text selection; the ref link stays the
     keyboard target. #register?reset=1 (the dashboard «إجمالي المعاملات» tile; admin.js sends every plain #transactions here)
     opens the statement with no filters.
   * «الحالة» (owner stages, value "a,b" per box): a single internal status from a deep link (#register?status=transport)
     is kept exactly — its box shows partly ticked (indeterminate) with a «حالة محددة: …» chip and a clear button, and a
     submit keeps it unless the user ticks / unticks that box.
   * «مسودة» (the old list's draft filter, 20261127000100): ?draft=only | approved, a quick chip and the «مسودة» pill. The
     report_transactions RPC has no draft key (app.only_keys would reject it) and no is_draft in its rows, so the live drafts'
     ids come from listTransactions({draft: 'only'}) and the filter applies to the loaded page (+ the export rows); an
     is_draft on a row (a later server) is used as it comes. The drafts list is read once (limit DRAFT_CAP); a full answer
     shows a warning (draft_capped) because drafts beyond it would count as approved.
   * Read only. Strings: 'lrpt' (assets/i18n/lrpt.js). Data → textContent / createElement only.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var PAGE = 200;
  var DECL = ['draft', 'submitted', 'accepted', 'under_inspection', 'cco_review_done', 'awaiting_duty_payment', 'release_ready', 'released', 'cancelled', 'replaced'];
  var STAGE_TONE = { draft: 'neutral', submitted: 'info', accepted: 'info', under_inspection: 'warning', cco_review_done: 'info', awaiting_duty_payment: 'warning',
    release_ready: 'brand', released: 'success', cancelled: 'neutral', replaced: 'neutral' };
  var DATE_FIELDS = ['created', 'eta', 'declaration', 'status_changed', 'updated'];
  var SORTS = ['created_desc', 'created_asc', 'ref', 'ref_desc', 'eta', 'status_changed_desc', 'declaration_date_desc', 'declaration_date_asc', 'updated_desc'];
  var PORTS = ['SAJED', 'SADMM', 'SAKAC', 'SARUH', 'SAJED-AIR', 'SADMM-AIR', 'SARUH-AIR'];
  var CATEGORIES = ['airport', 'port', 'shared'];
  var DAFTRA_STATES = ['none', 'draft', 'issued', 'cancelled_review'];
  var ATTENTION = ['any', 'warning', 'critical'];
  var SCHEMA = {
    q: 'text', declaration_no: 'text', bl_number: 'text', container_no: 'text', client_id: 'uuid', client_q: 'text', client_code: 'text', client_category: 'code',
    port_code: 'pcode', declaration_status: 'codes', operational_status: 'codes', vessel: 'text', operator_q: 'text', agent_q: 'text', employee_id: 'uuid',
    containers_min: 'count', containers_max: 'count', cargo_unit_type: 'code', transaction_type: 'code', daftra_state: 'code', attention: 'code',
    date_field: 'code', from: 'day', to: 'day', branch_id: 'uuid', sort: 'code'
  };
  // the dashboard tiles / admin.js redirect speak status / stage / daftra / branchId
  var ALIAS = { status: 'operational_status', stage: 'declaration_status', daftra: 'daftra_state', branchId: 'branch_id' };
  var DRAFT = ['only', 'approved'];   // ?draft= (client side, see the header)
  // owner 2026-11-29: cancelled transactions are hidden by default (client side, on the loaded page);
  // ?cancelled=show shows them with the others, ?cancelled=only shows only them (quick chip «الملغاة»)
  var CANCEL = ['show', 'only'];
  var DRAFT_CAP = 500;                // listTransactions limit for the live drafts
  var ST = null, CF_STATE = null, ST_ORG = null;   // the filters belong to the org they were set in (ST_ORG)

  function count(v) { var s = String(v == null ? '' : v).trim(); return /^\d{1,4}$/.test(s) ? s : ''; }
  function fromQuery(K, q) {
    var s = {}, any = false;
    Object.keys(q || {}).forEach(function (k0) {
      var k = ALIAS[k0] || k0, type = SCHEMA[k], v = q[k0];
      if (!type) return;
      v = Array.isArray(v) ? v.join(',') : v;
      var val = type === 'count' ? count(v) : K.Q[type](v);
      if (type === 'codes' ? val.length : val !== '') { s[k] = val; any = true; }
    });
    var dr = q ? (Array.isArray(q.draft) ? q.draft[0] : q.draft) : '';
    if (DRAFT.indexOf(String(dr || '')) !== -1) { s.draft = String(dr); any = true; }
    var cn = q ? (Array.isArray(q.cancelled) ? q.cancelled[0] : q.cancelled) : '';
    if (CANCEL.indexOf(String(cn || '')) !== -1) { s.cancelled = String(cn); any = true; }
    if (q && q.offset) s.offset = K.Q.int(q.offset);
    return any ? s : null;
  }
  function toQuery(S) {
    var o = {};
    Object.keys(SCHEMA).forEach(function (k) {
      var v = S[k];
      if (v == null || v === '' || (Array.isArray(v) && !v.length)) return;
      o[k === 'operational_status' ? 'status' : k === 'declaration_status' ? 'stage' : k] = v;
    });
    if (DRAFT.indexOf(S.draft) !== -1) o.draft = S.draft;
    if (CANCEL.indexOf(S.cancelled) !== -1) o.cancelled = S.cancelled;
    if (S.offset) o.offset = S.offset;
    return o;
  }
  // the drafts filter on loaded rows: drafts = { id: true } (listTransactions draft 'only'); a row's own is_draft wins
  function isDraftRow(x, drafts) { return !!x && (x.is_draft === true || (x.is_draft == null && !!(drafts && drafts[x.id]))); }
  function draftFilter(list, mode, drafts) {
    if (DRAFT.indexOf(mode) === -1) return list;
    return (list || []).filter(function (x) { return mode === 'only' ? isDraftRow(x, drafts) : !isDraftRow(x, drafts); });
  }
  // the cancelled filter on loaded rows: '' hides cancelled (default), 'show' keeps all, 'only' keeps only cancelled
  function cancelFilter(list, mode) {
    if (mode === 'show') return list;
    return (list || []).filter(function (x) { return mode === 'only' ? !!(x && x.cancelled_at) : !(x && x.cancelled_at); });
  }
  // «الحالة» boxes (owner stages): the selection per box → 'all' | 'some' (with the selected members) | 'none'
  function groupSel(members, sel) {
    var on = members.filter(function (c) { return sel.indexOf(c) !== -1; });
    return { state: on.length && on.length === members.length ? 'all' : on.length ? 'some' : 'none', on: on };
  }
  function toFilters(S, finRead) {
    var f = {};
    Object.keys(SCHEMA).forEach(function (k) {
      var v = S[k];
      if (v == null || v === '' || (Array.isArray(v) && !v.length)) return;
      if (SCHEMA[k] === 'text') { v = String(v).trim(); if (!v) return; }
      if (SCHEMA[k] === 'count') v = +v;
      f[k] = Array.isArray(v) && v.length === 1 ? v[0] : v;
    });
    if (!finRead) delete f.daftra_state;           // a finance-only filter (it would match nothing for others)
    if (!f.from && !f.to) delete f.date_field;
    if (f.sort === 'created_desc') delete f.sort;  // the server default
    return f;
  }
  function validate(K, S) {
    if (S.q && S.q.length < 2) return K.t('err_q_short');
    if (S.from && S.to && S.from > S.to) return K.t('err_range');
    if (S.containers_min !== '' && S.containers_min != null && S.containers_max !== '' && S.containers_max != null && +S.containers_min > +S.containers_max) return K.lt('err_containers_range');
    return null;
  }

  function render(root, api) {
    var U = Ops.ui, K = window.MarsaExport && window.MarsaExport.kit && window.MarsaExport.kit();
    if (!U || !K) { while (root.firstChild) root.removeChild(root.firstChild); var d0 = document.createElement('div'); d0.className = 'alert alert-danger'; d0.setAttribute('role', 'alert'); d0.textContent = 'MarsaOps.ui / MarsaExport missing'; root.appendChild(d0); return; }
    K.use(api);
    var lt = K.lt, t = K.t, el = U.el, sc = U.scope(root);
    var finRead = U.can(api, 'finRead');
    var q = typeof api.hashQuery === 'function' ? api.hashQuery() : {};
    if (ST_ORG !== (api && api.orgId)) { ST = null; CF_STATE = null; ST_ORG = api && api.orgId; }
    if (q && q.reset) { ST = null; CF_STATE = null; }   // the dashboard «إجمالي المعاملات» tile: the statement unfiltered
    var fromHash = fromQuery(K, q);
    if (fromHash) { ST = Object.assign({ offset: 0 }, fromHash); CF_STATE = null; }
    if (!ST) ST = { offset: 0 };
    var S = ST;
    var ctx = { finRead: finRead, clients: [], members: [], drafts: {}, draftsOk: false, draftsCapped: false };

    U.clear(root);
    root.classList.add('ops-view', 'rpt-view', 'lrpt-register', 'lrpt-statement');
    // owner decision 2026-11-18: this is the one «المعاملات» screen, so «معاملة جديدة» (admin.js txNew via opsApi.newTx) lives here too
    // owner note 2026-11-20 (3أ): a new transaction starts by reading its documents — «معاملة جديدة بالقراءة» (the one
    // prominent action) opens ocr.html#new-tx (client first, then B/L + invoice + packing list); the manual form stays as a
    // quieter «إدخال يدوي» (hidden, not removed)
    // owner message 2026-12-12 (1), design §أ: ONE «معاملة جديدة» opens «الوارد اليوم» (#inbox_today: drop the files, the
    // system sorts them) when opsApi.intakeHref says this user may upload there; the old reading page and the manual form
    // stay as small secondary links («الطريقة القديمة (بالقراءة)», «إدخال يدوي»). No intakeHref (the view is missing or
    // the user has no upload role there) → the old reading page stays the primary action, as before.
    var canNew = typeof api.newTx === 'function';
    var intakeHref = canNew && typeof api.intakeHref === 'string' && api.intakeHref ? api.intakeHref : null;
    var newTxBtn = canNew
      ? U.btn(lt('new_tx_manual'), 'btn-ghost', function () { api.newTx(); }, { 'data-act': 'new-tx' }) : null;
    var readTxBtn = canNew
      ? el('a', { class: intakeHref ? 'btn btn-sm btn-ghost' : 'btn btn-sm btn-primary', href: 'ocr.html#new-tx', 'data-act': 'new-tx-read',
        text: lt(intakeHref ? 'new_tx_read_old' : 'new_tx_read') }) : null;
    var intakeBtn = intakeHref
      ? el('a', { class: 'btn btn-sm btn-primary', href: intakeHref, 'data-act': 'new-tx-intake', text: lt('new_tx') }) : null;
    root.appendChild(U.head(lt('reg_title'), lt('reg_sub'), [el('a', { class: 'btn btn-sm btn-ghost', href: '#attention_rules', text: lt('rules_link') }), newTxBtn, readTxBtn, intakeBtn].filter(Boolean)));
    if (!K.hasFn(api, 'reportTransactions')) { root.appendChild(U.alertBox('warning', t('api_missing', { fn: 'reportTransactions' }))); return; }
    var bannerBox = el('div', { class: 'lrpt-banner-box', 'aria-live': 'polite' });
    var dftBox = el('div', { class: 'lrpt-dft-banner-box', 'aria-live': 'polite' });
    var quickBox = el('div', { class: 'lrpt-quick', role: 'group', 'aria-label': lt('quick_label') });
    var formBox = el('div'), body = el('div', { class: 'app-stack rpt-results' });
    root.appendChild(bannerBox); root.appendChild(dftBox); root.appendChild(quickBox); root.appendChild(formBox); root.appendChild(body);

    function nameOf(x) { return (K.isEn() && x.name_en) || x.name_ar || x.name_en || String(x.id).slice(0, 8); }
    function lookups() {
      var M = api && api.MarsaApi;
      return Promise.all([
        U.call(api, 'listClients', { orgId: api && api.orgId, limit: 500 }),
        M && typeof M.listMemberships === 'function' ? U.call(api, 'listMemberships', api && api.orgId) : null,
        // the live drafts (20261127000100) — the «مسودة» pill and filter; report_transactions does not carry is_draft
        M && typeof M.listTransactions === 'function' ? U.call(api, 'listTransactions', { orgId: api && api.orgId, draft: 'only', cancelled: 'exclude', limit: DRAFT_CAP }) : null
      ]).then(function (res) {
        ctx.drafts = {}; ctx.draftsOk = !!(res[2] && !res[2].error);
        // the drafts list is read once with limit DRAFT_CAP: a full answer may miss drafts → said on screen (draft_capped)
        ctx.draftsCapped = ctx.draftsOk && U.rowsOf(res[2].data).length >= DRAFT_CAP;
        if (ctx.draftsOk) U.rowsOf(res[2].data).forEach(function (x) { if (x && x.id && x.is_draft !== false) ctx.drafts[x.id] = true; });
        ctx.clients = res[0] && !res[0].error ? U.rowsOf(res[0].data) : [];
        var seen = {};
        ctx.members = res[1] && !res[1].error ? U.rowsOf(res[1].data).filter(function (m) {
          if (!m || !m.user_id || seen[m.user_id] || m.role === 'client') return false; seen[m.user_id] = 1; return true;
        }).map(function (m) { return { id: m.user_id, name: (m.profiles && m.profiles.full_name) || String(m.user_id).slice(0, 8) }; }) : [];
        // an id from the address / another org that this org's complete lists do not contain is dropped, never sent
        var clientsComplete = !!(res[0] && !res[0].error) && ctx.clients.length < 500;
        if (S.client_id && !ctx.clients.some(function (c) { return c.id === S.client_id; })) {
          if (clientsComplete) S.client_id = ''; else ctx.clients.push({ id: S.client_id, name_ar: String(S.client_id).slice(0, 8) });
        }
        if (S.employee_id && res[1] && !res[1].error && !ctx.members.some(function (m) { return m.id === S.employee_id; })) S.employee_id = '';
        if (S.branch_id && !(api.branches || []).some(function (b) { return b.id === S.branch_id; })) S.branch_id = '';
      });
    }

    /* ---- quick filters ---- */
    var QUICK = [
      { id: 'late', key: 'attention', value: 'any', label: 'q_late' },
      { id: 'critical', key: 'attention', value: 'critical', label: 'q_critical' },
      { id: 'daftra_draft', key: 'daftra_state', value: 'draft', label: 'q_daftra_draft', fin: true },
      { id: 're_export', key: 'transaction_type', value: 're_export', label: 'q_re_export' },
      { id: 'roro', key: 'cargo_unit_type', value: 'roro', label: 'q_roro' },
      { id: 'drafts', key: 'draft', value: 'only', label: 'q_drafts' },
      { id: 'cancelled', key: 'cancelled', value: 'only', label: 'q_cancelled' }
    ];
    function drawQuick() {
      U.clear(quickBox);
      var anyOn = QUICK.some(function (x) { return S[x.key] === x.value; });
      var all = el('button', { type: 'button', class: 'chip lrpt-chip' + (anyOn ? '' : ' is-active'), 'aria-pressed': String(!anyOn), 'data-quick': 'all', text: lt('q_all') });
      all.addEventListener('click', function (e) { e.preventDefault(); QUICK.forEach(function (x) { if (S[x.key] === x.value) S[x.key] = ''; }); S.offset = 0; drawAll(); });
      quickBox.appendChild(all);
      QUICK.filter(function (x) { return !x.fin || finRead; }).forEach(function (x) {
        var on = S[x.key] === x.value;
        var b = el('button', { type: 'button', class: 'chip lrpt-chip' + (on ? ' is-active' : ''), 'aria-pressed': String(on), 'data-quick': x.id, text: lt(x.label) });
        b.addEventListener('click', function (e) { e.preventDefault(); S[x.key] = on ? '' : x.value; S.offset = 0; drawAll(); });
        quickBox.appendChild(b);
      });
    }

    /* ---- advanced filters ---- */
    function opt(list, fn) { return list.map(function (c) { return [c, fn(c)]; }); }
    function drawForm() {
      U.clear(formBox);
      var F = [];
      F.push(K.field(t('f_q'), K.input('q', S.q, { placeholder: lt('f_q_reg_ph') }), 'is-wide'),
        K.field(t('f_declaration_no'), K.input('declaration_no', S.declaration_no, { ltr: true })),
        K.field(t('f_bl_number'), K.input('bl_number', S.bl_number, { ltr: true })),
        K.field(t('f_container_no'), K.input('container_no', S.container_no, { ltr: true })),
        // owner 2026-12-13: one typing box for the client (client_id when picked, client_q for typed text)
        K.clientField(api, ctx.clients, S.client_id, { withQ: true, q: S.client_q }),
        K.clientQField(K.field(t('f_client_q'), K.input('client_q', S.client_q))),
        K.field(lt('f_client_code'), K.input('client_code', S.client_code, { ltr: true })),
        K.field(lt('f_client_category'), K.select('client_category', [['', t('all')]].concat(opt(CATEGORIES, function (c) { return lt('cat_' + c); })), S.client_category)),
        K.field(lt('f_port_code'), K.select('port_code', [['', t('all')]].concat(opt(PORTS, function (c) { return lt('port_' + c.replace('-', '_')); })), S.port_code)),
        K.field(lt('f_vessel'), K.input('vessel', S.vessel)),
        K.field(lt('f_operator_q'), K.input('operator_q', S.operator_q)),
        K.field(lt('f_agent_q'), K.input('agent_q', S.agent_q)),
        K.field(lt('f_employee'), K.select('employee_id', [['', t('all')]].concat(ctx.members.map(function (m) { return [m.id, m.name]; })), S.employee_id)),
        K.field(lt('f_containers_min'), K.input('containers_min', S.containers_min, { ltr: true, inputmode: 'numeric', max: 4 })),
        K.field(lt('f_containers_max'), K.input('containers_max', S.containers_max, { ltr: true, inputmode: 'numeric', max: 4 })),
        K.field(lt('f_unit'), K.select('cargo_unit_type', [['', t('all')], ['container', K.lab('cargo_unit_type', 'container', api)], ['roro', K.lab('cargo_unit_type', 'roro', api)]], S.cargo_unit_type)),
        K.field(lt('f_tx_type'), K.select('transaction_type', [['', t('all')], ['normal', K.lab('transaction_type', 'normal', api)], ['re_export', K.lab('transaction_type', 're_export', api)]], S.transaction_type)));
      if (finRead) F.push(K.field(lt('f_daftra_state'), K.select('daftra_state', [['', t('all')]].concat(opt(DAFTRA_STATES, function (c) { return K.famLab('tx_daftra_state', 'lrpt', 'dft_state', c); })), S.daftra_state)));
      F.push(K.field(lt('f_draft'), K.select('draft', [['', t('all')], ['only', lt('f_draft_only')], ['approved', lt('f_draft_approved')]], S.draft)));
      F.push(K.field(lt('f_cancelled'), K.select('cancelled', [['', lt('f_cancelled_hide')], ['show', lt('f_cancelled_show')], ['only', lt('f_cancelled_only')]], S.cancelled || '')));
      F.push(K.field(lt('f_attention'), K.select('attention', [['', t('all')]].concat(opt(ATTENTION, function (c) { return lt('att_filter_' + c); })), S.attention)),
        K.field(t('f_date_field'), K.select('date_field', opt(DATE_FIELDS, function (c) { return K.lab('search_date_field', c, api) !== c ? K.lab('search_date_field', c, api) : lt('sdf_' + c); }), S.date_field || 'created')),
        K.field(t('f_from'), K.input('from', S.from, { type: 'date' })),
        K.field(t('f_to'), K.input('to', S.to, { type: 'date' })),
        K.field(t('f_branch'), K.select('branch_id', K.branchOptions(api), S.branch_id)),
        K.field(t('f_sort'), K.select('sort', opt(SORTS, function (c) { return K.has('sort_' + c) ? t('sort_' + c) : lt('sort_' + c); }), S.sort || 'created_desc')));
      var form = el('form', { class: 'rpt-filters', novalidate: true, role: 'search', 'aria-label': lt('reg_title') });
      var err = el('p', { class: 'rpt-form-error', role: 'alert', hidden: true });
      form.appendChild(el('div', { class: 'rpt-grid' }, F));
      form.appendChild(el('fieldset', { class: 'rpt-fieldset' }, [el('legend', { class: 'form-label', text: lt('f_declaration_status') }),
        K.checks('declaration_status', opt(DECL, function (c) { return K.lab('declaration_status', c, api); }), [].concat(S.declaration_status || []))]));
      // owner note 2026-11-19: the «الحالة» filter lists the owner's stages (as the timeline and the status column), each
      // box standing for its internal stages (value "a,b", split on submit); a stage is ticked when all its stages are.
      // Without ops/tx-legacy.js the internal stages show, as before.
      var LXo = window.MarsaOps && window.MarsaOps.legacyTx, OWN = LXo && Array.isArray(LXo.ownerSteps) ? LXo.ownerSteps : null;
      // A deep link with a single internal status (#register?status=transport, a dashboard tile / bar) is kept as it is:
      // its owner box shows partly ticked (indeterminate, data-partial = the exact codes) with a «حالة محددة: …» chip;
      // ticking / unticking that box (or the chip's clear button) replaces the exact selection.
      var selSt = [].concat(S.operational_status || []);
      var stBoxes = OWN
        ? K.checks('operational_status', OWN.map(function (g) { return [g.members.join(','), LXo.t('lc_' + g.code)]; }),
            OWN.filter(function (g) { return groupSel(g.members, selSt).state === 'all'; }).map(function (g) { return g.members.join(','); }))
        : K.checks('operational_status', opt(K.STAGES, function (c) { return K.lab('operational_status', c, api); }), selSt);
      var exact = [];
      if (OWN) {
        Array.prototype.forEach.call(stBoxes.querySelectorAll('input'), function (c) {
          var cv = c.getAttribute('value') || c.value;
          var g = OWN.filter(function (x) { return x.members.join(',') === cv; })[0], gs = g ? groupSel(g.members, selSt) : null;
          if (!gs || gs.state !== 'some') return;
          c.indeterminate = true;
          c.setAttribute('data-partial', gs.on.join(','));
          c.setAttribute('aria-checked', 'mixed');
          exact = exact.concat(gs.on);
          c.addEventListener('change', function () { c.indeterminate = false; c.removeAttribute('data-partial'); c.removeAttribute('aria-checked'); });
        });
      }
      var stKids = [el('legend', { class: 'form-label', text: t('f_status') }), stBoxes];
      if (exact.length) {
        var clrSt = el('button', { type: 'button', class: 'btn btn-sm btn-ghost lrpt-st-exact-clear', 'data-act': 'clear-exact-status', text: lt('st_exact_clear') });
        clrSt.addEventListener('click', function (e) {
          e.preventDefault();
          S.operational_status = selSt.filter(function (c) { return exact.indexOf(c) === -1; }); S.offset = 0; drawAll();
        });
        stKids.push(el('p', { class: 'chip lrpt-st-exact', role: 'status' }, [
          el('span', { text: lt('st_exact', { list: exact.map(function (c) { return K.lab('operational_status', c, api); }).join(K.isEn() ? ', ' : '، ') }) }), clrSt]));
      }
      form.appendChild(el('fieldset', { class: 'rpt-fieldset' }, stKids));
      form.appendChild(err);
      var apply = el('button', { type: 'submit', class: 'btn btn-primary btn-sm rpt-go', text: t('apply') });
      var reset = el('button', { type: 'button', class: 'btn btn-subtle btn-sm rpt-clear', text: t('clear') });
      reset.addEventListener('click', function (e) { e.preventDefault(); ST = S = { offset: 0 }; CF_STATE = null; drawAll(); });
      form.appendChild(el('div', { class: 'rpt-form-actions' }, [apply, reset]));
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var s = { offset: 0 }, E = form.elements;
        Object.keys(SCHEMA).forEach(function (k) {
          var type = SCHEMA[k];
          if (type === 'codes') {
            if (k !== 'operational_status') { s[k] = K.checkedValues(form, k); return; }
            // a ticked box = its stages; a box still partly ticked (deep link, untouched) = the exact stages it stood for
            var out = [];
            Array.prototype.forEach.call(form.querySelectorAll('input[type=checkbox][name="operational_status"]'), function (c) {
              var v = c.checked ? (c.getAttribute('value') || c.value) : c.indeterminate ? (c.getAttribute('data-partial') || '') : '';
              String(v).split(',').forEach(function (x) { if (x && out.indexOf(x) === -1) out.push(x); });
            });
            s[k] = out;
            return;
          }
          var c = E[k];
          if (!c) { if (S[k] != null) s[k] = S[k]; return; }
          var v = String(c.value || '').trim();
          s[k] = type === 'text' ? v.slice(0, 80) : type === 'count' ? count(v) : type === 'pcode' ? K.Q.pcode(v) : v;
        });
        var dv = E.draft ? String(E.draft.value || '') : (S.draft || '');
        s.draft = DRAFT.indexOf(dv) !== -1 ? dv : '';
        var cv = E.cancelled ? String(E.cancelled.value || '') : (S.cancelled || '');
        s.cancelled = CANCEL.indexOf(cv) !== -1 ? cv : '';
        var badCount = ['containers_min', 'containers_max'].filter(function (k) { var c = E[k]; return c && String(c.value || '').trim() && !s[k]; })[0];
        var msg = badCount ? lt('err_count') : validate(K, s);
        err.hidden = !msg; err.textContent = msg || '';
        if (msg) return;
        ST = S = s;
        drawQuick();
        load();
      });
      var open = ['client_code', 'client_category', 'port_code', 'vessel', 'operator_q', 'agent_q', 'employee_id', 'containers_min', 'containers_max', 'declaration_status', 'operational_status',
        'from', 'to', 'q', 'declaration_no', 'bl_number', 'container_no', 'client_id', 'client_q', 'draft', 'cancelled'].some(function (k) { var v = S[k]; return v != null && v !== '' && !(Array.isArray(v) && !v.length); });
      var det = el('details', { class: 'app-card ops-card lrpt-adv' }, [el('summary', { class: 'lrpt-adv-sum', text: lt('adv_filters') }), el('div', { class: 'app-card-body' }, form)]);
      det.open = !!open;
      formBox.appendChild(det);
    }

    /* ---- columns (screen) ---- */
    function stagePill(x) {
      if (!x.declaration_status) return el('span', { class: 'text-muted text-xs', text: lt('no_declaration') });
      return U.pill(STAGE_TONE[x.declaration_status] || 'neutral', K.lab('declaration_status', x.declaration_status, api));
    }
    function attentionNode(x) {
      var a = x.attention;
      if (!a || !a.level) return K.NONE;
      var reasons = (a.reasons || []).map(function (r) {
        var why = K.famLab('attention_reason', 'lrpt', 'att_reason', r.code);
        return r.container_no ? why + ' (' + r.container_no + ')' : why;
      });
      var tip = reasons.join(' · ');
      return el('span', { class: 'lrpt-att lrpt-att-' + a.level, title: tip || null }, [
        U.pill(a.level === 'critical' ? 'danger' : 'warning', K.attentionText(a)),
        tip ? el('span', { class: 'ops-sr', text: ' — ' + tip }) : null
      ]);
    }
    function containersNode(x) {
      var n = x.unit_count != null ? x.unit_count : x.container_count, list = (x.containers || []).map(K.ctrNo).filter(Boolean);
      var text = K.fmtNum(n == null ? 0 : n, 0);
      if (!list.length) return U.ltr(text);
      var tip = list.slice(0, 50).join('، ') + (list.length > 50 ? ' …' : '');
      return el('span', { class: 'lrpt-ctr', tabindex: '0', title: tip, 'aria-label': lt('ctr_tip', { n: text, list: tip }) }, [el('bdi', { dir: 'ltr', class: 'num', text: text }), el('span', { class: 'lrpt-ctr-dot', 'aria-hidden': 'true', text: 'ⓘ' })]);
    }
    // «الحاويات»: the container numbers, one per line (3 shown, the rest in the tooltip); Ro-Ro: chassis / plate
    function roroParts(x) {
      var p = [];
      if (x.chassis_no) p.push(lt('unit_chassis', { v: x.chassis_no }));
      if (x.vehicle_plate_no) p.push(lt('unit_plate', { v: x.vehicle_plate_no }));
      return p;
    }
    function ctrListValue(x) {
      if (x.cargo_unit_type === 'roro') return roroParts(x).join(' · ');
      return (x.containers || []).map(K.ctrNo).filter(Boolean).join(K.isEn() ? ', ' : '، ');
    }
    function ctrListNode(x) {
      if (x.cargo_unit_type === 'roro') {
        var rp = roroParts(x);
        if (!rp.length) return K.NONE;
        var rb = el('span', { class: 'lrpt-ctrs' });
        rp.forEach(function (t) { rb.appendChild(el('bdi', { class: 'lrpt-ctrs-no', text: t })); });
        return rb;
      }
      var list = (x.containers || []).map(K.ctrNo).filter(Boolean);
      if (!list.length) return K.NONE;
      var total = x.unit_count != null ? +x.unit_count : x.container_count != null ? +x.container_count : list.length;
      if (!(total >= list.length)) total = list.length;
      // owner note 2026-11-20: one container number only; a «+N» button opens a small floating list of every number
      // inside the same cell (the column stays narrow, the importer column gets the room)
      var box = el('span', { class: 'lrpt-ctrs is-one' });
      box.appendChild(el('bdi', { dir: 'ltr', class: 'lrpt-ctrs-no', text: list[0] }));
      if (total > 1) {
        var all = list.slice(0, 50).join('، ') + (total > list.length ? ' …' : '');
        var more = el('button', { type: 'button', class: 'lrpt-ctr-more', 'aria-expanded': 'false', 'aria-haspopup': 'true',
          'aria-label': lt('ctr_tip', { n: K.fmtNum(total, 0), list: all }), title: all }, [el('bdi', { dir: 'ltr', text: '+' + K.fmtNum(total - 1, 0) })]);
        box.appendChild(more);
        more.addEventListener('click', function (e) {
          if (e && e.stopPropagation) e.stopPropagation();
          var open = box.querySelector('.lrpt-ctr-pop');
          closeCtrPops();
          if (open) return;
          var pop = el('span', { class: 'lrpt-ctr-pop', role: 'group', 'aria-label': lt('c_containers') });
          list.slice(0, 50).forEach(function (n) { pop.appendChild(el('bdi', { dir: 'ltr', class: 'lrpt-ctrs-no', text: n })); });
          if (total > list.length) pop.appendChild(el('span', { class: 'cell-sub', text: '…' }));
          box.appendChild(pop);
          more.setAttribute('aria-expanded', 'true');
        });
      }
      return box;
    }
    // one floating container list at a time; a click elsewhere or Escape closes it
    function closeCtrPops() {
      if (typeof document === 'undefined' || !document.querySelectorAll) return;
      var ps = document.querySelectorAll('.lrpt-ctr-pop');
      for (var i = 0; i < ps.length; i++) {
        var b = ps[i].parentNode && ps[i].parentNode.querySelector('.lrpt-ctr-more');
        if (b) b.setAttribute('aria-expanded', 'false');
        if (ps[i].parentNode) ps[i].parentNode.removeChild(ps[i]);
      }
    }
    if (typeof document !== 'undefined' && document.addEventListener && !window.__lrptCtrPopWired) {
      window.__lrptCtrPopWired = true;
      document.addEventListener('click', function (e) { var t0 = e && e.target; if (t0 && t0.closest && t0.closest('.lrpt-ctrs')) return; closeCtrPops(); });
      document.addEventListener('keydown', function (e) { if (e && e.key === 'Escape') closeCtrPops(); });
    }
    function countNode(x) { var n = x.unit_count != null ? x.unit_count : x.container_count; return U.ltr(K.fmtNum(n == null ? 0 : n, 0)); }
    // «حالة المعاملة» + the late / critical badge under it (the legacy statement)
    // owner decision 2026-11-19 (transaction-stages-request.md, م1): the status shows the owner's stage (جديدة · نشطة ·
    // إرجاع الفارغ · منتهية تشغيليًا · تحت الفوترة · تمت الفوترة · متابعة التحصيل) from ops/tx-legacy.js; the server
    // stage stays in the tooltip. Without that module the server stage label shows, as before.
    // one stage list (owner review 2026-11-26): with the organisation's stage sets read (MarsaApi.listStageSets), a row
    // shows the owner step of ITS set (by operation / mode / transaction type / cargo unit, as the server picks it)
    var MA = api.MarsaApi || window.MarsaApi, ST = MA && MA.stages && typeof MA.stages.stepsFor === 'function' ? MA.stages : null;
    var regSets = null;
    var regSetsP = ST && typeof MA.listStageSets === 'function'
      ? MA.listStageSets({ orgId: api.orgId }).then(function (r) { regSets = (r && r.data) || []; }, function () { regSets = []; }) : null;
    function ownerStageLabel(code, x) {
      if (ST && regSets && regSets.length && x) {
        var own = ST.stepOf(ST.stepsFor(regSets, x), code);
        if (own) return ST.label(own);
      }
      var LXo = window.MarsaOps && window.MarsaOps.legacyTx;
      var g = LXo && typeof LXo.ownerStepOf === 'function' ? LXo.ownerStepOf(code) : null;
      return g ? LXo.t('lc_' + g.code) : K.lab('operational_status', code, api);
    }
    // owner note 2026-11-20: the «الحالة» filter lists the stages top to bottom in timeline order (cancelled last)
    function statusRank(label) {
      var LXo = window.MarsaOps && window.MarsaOps.legacyTx, OWN = LXo && Array.isArray(LXo.ownerSteps) ? LXo.ownerSteps : null;
      if (OWN) { for (var i = 0; i < OWN.length; i++) if (LXo.t('lc_' + OWN[i].code) === label) return i; return null; }
      var j = (K.STAGES || []).map(function (c) { return K.lab('operational_status', c, api); }).indexOf(label);
      return j < 0 ? null : j;
    }
    function statusText(x) { return x.cancelled_at ? K.lab('transaction_state', 'cancelled', api) : ownerStageLabel(x.operational_status, x); }
    function statusNode(x) {
      var st = x.cancelled_at ? U.pill('danger', K.lab('transaction_state', 'cancelled', api)) : U.pill('brand', ownerStageLabel(x.operational_status, x));
      if (!x.cancelled_at) st.title = K.lab('operational_status', x.operational_status, api);
      var a = x.attention && x.attention.level ? attentionNode(x) : null;
      return a ? el('span', { class: 'lrpt-stcell' }, [st, a]) : st;
    }
    // «فاتورة دفترة»: the invoice number (issued), «Draft» (a Daftra draft), else —
    function daftraCell(x) {
      var d = x.daftra;
      if (!d || !d.state || d.state === 'none') return K.NONE;
      if (d.state === 'issued') return el('bdi', { dir: 'ltr', class: 'lrpt-dft-no', text: d.number || K.famLab('tx_daftra_state', 'lrpt', 'dft_state', 'issued') });
      if (d.state === 'draft') return el('bdi', { dir: 'ltr', class: 'lrpt-dft-draft', text: d.number ? 'Draft · ' + d.number : 'Draft' });
      return daftraNode(x);
    }
    function daftraNode(x) {
      var d = x.daftra;
      if (!d || !d.state) return K.NONE;
      var tone = { none: 'neutral', draft: 'info', issued: 'success', cancelled_review: 'danger' }[d.state] || 'neutral';
      return el('span', { class: 'lrpt-dft' }, [U.pill(tone, K.famLab('tx_daftra_state', 'lrpt', 'dft_state', d.state)), d.number ? el('bdi', { dir: 'ltr', class: 'cell-sub', text: d.number }) : null]);
    }
    function columns() {
      var cols = [
        { key: 'ref', label: lt('c_ref'), type: 'text', value: function (x) { return x.ref; }, cell: function (x) {
          return el('span', { class: 'lrpt-refcell' }, [K.txLinkCell(x.id, x.ref),
            x.cancelled_at ? U.pill('danger', K.lab('transaction_state', 'cancelled', api)) : null,
            !x.cancelled_at && isDraftRow(x, ctx.drafts) ? el('span', { class: 'lrpt-draft-pill' }, U.pill('warning', lt('draft_pill'))) : null,
            x.transaction_type === 're_export' ? U.pill('warning', K.lab('transaction_type', 're_export', api)) : null,
            x.cargo_unit_type === 'roro' ? U.pill('info', 'Ro-Ro') : null]);
        } },
        { key: 'client', label: lt('c_importer'), type: 'text', value: K.clientName, cell: function (x) { return U.twoLine(K.clientName(x) || K.NONE, x.client_code ? lt('client_code_n', { c: x.client_code }) : null); } },
        { key: 'declaration_no', label: lt('c_declaration_no'), type: 'text', value: function (x) { return x.declaration_no; },
          cell: function (x) { return x.declaration_no ? el('bdi', { dir: 'ltr', text: x.declaration_no }) : K.NONE; } },
        { key: 'declaration_date', label: lt('c_declaration_date_short'), type: 'date', value: function (x) { return x.declaration_date || null; },
          cell: function (x) { return x.declaration_date ? el('span', { class: 'is-nowrap', text: K.riyadhDay(x.declaration_date) }) : K.NONE; } },
        { key: 'bl_number', label: lt('c_bl_number'), type: 'text', value: function (x) { return x.bl_number; }, cell: function (x) { return x.bl_number ? el('bdi', { dir: 'ltr', text: x.bl_number }) : K.NONE; } },
        { key: 'unit_count', label: lt('c_container_count'), type: 'int', value: function (x) { var n = x.unit_count != null ? x.unit_count : x.container_count; return n == null ? null : +n; }, cell: countNode },
        { key: 'containers', label: lt('c_containers'), type: 'text', value: ctrListValue, cell: ctrListNode },
        { key: 'port', label: lt('c_port_short'), type: 'text', value: function (x) { return K.portName(x) || x.port_of_discharge || ''; } },
        { key: 'operator_name', label: lt('c_operator'), type: 'text', value: function (x) { return x.operator_name; } },
        { key: 'agent_name', label: lt('c_agent'), type: 'text', value: function (x) { return x.agent_name || x.shipping_line; } },
        { key: 'vessel', label: lt('c_vessel'), type: 'text', value: function (x) { return x.vessel; } },
        { key: 'operational_status', label: lt('c_tx_status'), type: 'text', value: statusText,
          cell: statusNode, rank: statusRank }
      ];
      // (owner, 2026-11-15: «كشف المعاملات» like the legacy statement) the stage / follow-up / employee / update columns are
      // no longer on screen: the stage tones the row, the follow-up badge sits under the status; the export file is unchanged
      if (finRead) cols.push({ key: 'daftra', label: lt('c_daftra'), type: 'text', value: function (x) { var d = x.daftra; return !d || !d.state || d.state === 'none' ? '' : d.state === 'issued' ? (d.number || K.famLab('tx_daftra_state', 'lrpt', 'dft_state', 'issued')) : d.state === 'draft' ? 'Draft' : K.famLab('tx_daftra_state', 'lrpt', 'dft_state', d.state); }, cell: daftraCell });
      return cols;
    }
    function rowClass(x) {
      var c = 'lrpt-row' + (x.declaration_status ? ' lrpt-stage-' + x.declaration_status : '');
      if (x.attention && x.attention.level) c += ' lrpt-row-' + x.attention.level;
      if (x.cancelled_at) c += ' is-cancelled';
      if (K.Q.uuid(x.id || '')) c += ' is-clickable';
      return c;
    }

    /* ---- banner ---- */
    function drawBanner(r) {
      U.clear(bannerBox);
      if (!r || r.error || !r.data) return;
      var tt = r.data.totals || {}, c = +tt.critical || 0, w = +tt.warning || 0, br = tt.by_reason || {};
      var on = S.attention === 'any';
      var toggle = el('button', { type: 'button', class: 'btn btn-sm ' + (on ? 'btn-primary' : 'btn-secondary') + ' lrpt-late-toggle', 'aria-pressed': String(on), text: lt('q_late') });
      toggle.addEventListener('click', function (e) { e.preventDefault(); S.attention = on ? '' : 'any'; S.offset = 0; drawAll(); });
      if (!c && !w) {
        bannerBox.appendChild(el('div', { class: 'alert alert-success lrpt-banner', role: 'status' }, [el('div', { class: 'ops-alert-text', text: lt('banner_none') }), on ? toggle : null]));
        return;
      }
      var parts = Object.keys(br).filter(function (k) { return +br[k]; }).map(function (k) { return K.famLab('attention_reason', 'lrpt', 'att_reason', k) + ': ' + K.fmtNum(br[k], 0); });
      bannerBox.appendChild(el('div', { class: 'alert ' + (c ? 'alert-danger' : 'alert-warning') + ' lrpt-banner', role: 'status' }, [
        el('div', { class: 'ops-alert-text' }, [el('strong', { text: lt('banner_counts', { c: K.fmtNum(c, 0), w: K.fmtNum(w, 0) }) }),
          parts.length ? el('span', { class: 'lrpt-banner-why', text: ' — ' + parts.join(' · ') }) : null,
          r.data.truncated ? el('span', { class: 'lrpt-banner-why', text: ' ' + lt('banner_truncated') }) : null]),
        el('div', { class: 'ops-alert-actions' }, [toggle])
      ]));
    }

    // «مسودات دفترة: N — عرض المسودات فقط»: finance readers only (by_daftra_state is null for the others)
    function drawDaftraBanner(r) {
      U.clear(dftBox);
      if (!finRead || !r || r.error || !r.data) return;
      var bd = (r.data.totals || {}).by_daftra_state, n = bd && typeof bd === 'object' ? +bd.draft || 0 : 0;
      var on = S.daftra_state === 'draft';
      if (!n && !on) return;
      var btn = el('button', { type: 'button', class: 'btn btn-sm ' + (on ? 'btn-primary' : 'btn-secondary') + ' lrpt-dft-toggle', 'aria-pressed': String(on), text: lt(on ? 'dft_banner_all' : 'dft_banner_show') });
      btn.addEventListener('click', function (e) { e.preventDefault(); S.daftra_state = on ? '' : 'draft'; S.offset = 0; drawAll(); });
      dftBox.appendChild(el('div', { class: 'alert alert-info lrpt-banner lrpt-dft-banner', role: 'status' }, [
        el('div', { class: 'ops-alert-text' }, [el('strong', { text: lt('dft_banner_count', { n: K.fmtNum(n, 0) }) })]),
        el('div', { class: 'ops-alert-actions' }, [btn])
      ]));
    }
    // a click anywhere on a row opens the transaction like its ref link; links / buttons / fields / the container list keep
    // their own behaviour, and a text selection never navigates (the ref link stays the keyboard focus target)
    var ROW_SKIP = ['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', '.lrpt-ctrs', '.lrpt-ctr', '.cf-btn', '[tabindex]'];
    function onRowClick(e) {
      var tg = e && e.target;
      if (!tg || typeof tg.closest !== 'function') return;
      if (e.defaultPrevented || e.button > 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      var tr = tg.closest('tr');
      if (!tr || !tr.parentNode || tr.parentNode.tagName !== 'TBODY') return;
      // only controls INSIDE the row count: the view container itself carries tabindex="-1" (focus target of the shell)
      for (var i = 0; i < ROW_SKIP.length; i++) { var m = tg.closest(ROW_SKIP[i]); if (m && tr.contains(m)) return; }
      try { if (window.getSelection && String(window.getSelection() || '').length) return; } catch (x) { /* ignore */ }
      var a = tr.querySelector('a.ops-ref'), href = a && a.getAttribute('href');
      if (!href || !/^#txv?\//.test(href)) return;
      if (api && typeof api.go === 'function') api.go(href); else location.hash = href;
    }

    /* ---- data ---- */
    var lastFilters = {};
    function load() {
      K.setHash('register', toQuery(S));
      var f = toFilters(S, finRead);
      lastFilters = K.deepCopy(f);
      U.loadingInto(body);
      var P = window.MarsaShell && window.MarsaShell.progress;
      var job = Promise.all([
        U.call(api, 'reportTransactions', Object.assign({}, f, { limit: PAGE, offset: S.offset || 0 })),
        K.hasFn(api, 'txAttention') ? U.call(api, 'txAttention', f) : null,
        regSetsP   // the stage sets (once per view) before the first draw
      ]);
      var wait = P && typeof P.track === 'function' ? P.track('register', job, { label: lt('loading_register') }) : job;
      return wait.then(function (res) {
        if (!sc.alive()) return;
        U.doneLoading(body);
        drawBanner(res && res[1]);
        var r = res && res[0];
        drawDaftraBanner(r);
        if (!r) return;   // cancelled: the page stays as it was
        if (r.error) { body.appendChild(U.errorState(api, r.error, load)); return; }
        draw(r.data || {});
      }, function (e) {
        if (!sc.alive()) return;
        U.doneLoading(body);
        if (e && e.cancelled) { body.appendChild(U.alertBox('info', lt('cancelled_load'), [U.btn(U.t('retry'), 'btn-secondary', load)])); return; }
        body.appendChild(U.errorState(api, e, load));
      });
    }
    function draw(d) {
      var items = Array.isArray(d.items) ? d.items : [], total = d.total != null ? +d.total : items.length, tt = d.totals || {};
      if (!items.length) {
        body.appendChild(U.card(null, U.emptyState('search', t('rpt_empty_title'), t('rpt_empty_text'),
          [U.btn(t('clear'), 'btn-secondary', function () { ST = S = { offset: 0 }; CF_STATE = null; drawAll(); })])));
        return;
      }
      var cols = columns(), CFm = window.MarsaColFilter, cf = null;
      if (CFm) {
        cf = CFm.create({ id: 'reg', columns: cols.map(function (c) { return { key: c.key, label: c.label, type: c.type, value: function (x) { return c.value(x); } }; }),
          onChange: function () { CF_STATE = cf.state(); paint(); } });
        cf.setRows(items);
        if (CF_STATE) cf.setState(CF_STATE).setRows(items);
      }
      var def = K.defs.tx_followup;
      var countP = el('p', { class: 'rpt-count', 'aria-live': 'polite' });
      var clearCf = el('button', { type: 'button', class: 'btn btn-sm btn-ghost rpt-cf-clear', text: lt('cf_clear_all'), hidden: true });
      var cancelNote = el('span', { class: 'lrpt-cancel-note' });
      clearCf.addEventListener('click', function (e) { e.preventDefault(); if (cf) cf.clearAll(); });
      var bar = K.exportBar({ api: api, def: def, ctx: { finRead: finRead }, total: total, getFilters: function () { return lastFilters; },
        getRowFilter: function () {
          var dOn = DRAFT.indexOf(S.draft) !== -1, cOn = !!(cf && cf.active()), kOn = S.cancelled !== 'show';
          if (!dOn && !cOn && !kOn) return null;
          return function (list) { var l = cancelFilter(draftFilter(list, S.draft, ctx.drafts), S.cancelled || ''); return cOn ? cf.apply(l) : l; };
        },
        getCriteria: function () {
          var c = cf && cf.active() ? cf.describe().map(function (p) { return [lt('cf_crit', { c: p[0] }), p[1]]; }) : [];
          if (DRAFT.indexOf(S.draft) !== -1) c.unshift([lt('f_draft'), lt('f_draft_' + S.draft)]);
          if (S.cancelled !== 'show') c.unshift([lt('f_cancelled'), lt(S.cancelled === 'only' ? 'f_cancelled_only' : 'f_cancelled_hide')]);
          return c.length ? c : null;
        } });
      body.appendChild(el('div', { class: 'rpt-result-head' }, [el('div', { class: 'rpt-count-box' }, [countP, cancelNote, clearCf]),
        el('div', { class: 'lrpt-export' }, [el('span', { class: 'lrpt-export-title text-xs text-muted', text: lt('followup_export') }), bar])]));
      var tableBox = el('div', { class: 'lrpt-reg-table' });
      tableBox.addEventListener('click', onRowClick);
      body.appendChild(tableBox);
      function paint() {
        U.clear(tableBox);
        var dOn = DRAFT.indexOf(S.draft) !== -1, kMode = S.cancelled || '';
        var base = cancelFilter(draftFilter(items, S.draft, ctx.drafts), kMode);
        var hiddenCancelled = kMode === '' ? items.filter(function (x) { return x && x.cancelled_at; }).length : 0;
        var kOn = kMode === 'only' || hiddenCancelled > 0;
        var shown = cf ? cf.apply(base) : base, cOn = cf ? cf.active() : 0, on = cOn || dOn || kOn;
        var nums = { n: K.fmtNum(shown.length, 0), m: K.fmtNum(items.length, 0), total: K.fmtNum(total, 0) };
        countP.textContent = cOn ? lt('cf_shown', nums) : dOn ? lt('draft_shown', nums)
          : kMode === 'only' ? lt('cancelled_shown', nums) : hiddenCancelled ? lt('cancelled_hidden_n', { n: K.fmtNum(hiddenCancelled, 0) }) : t('results_n', { n: K.fmtNum(total, 0) });
        U.clear(cancelNote);
        if (hiddenCancelled) {
          var showC = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', 'data-act': 'show-cancelled', text: lt('cancelled_show_btn') });
          showC.addEventListener('click', function (e) { e.preventDefault(); S.cancelled = 'only'; S.offset = 0; drawAll(); });
          cancelNote.appendChild(showC);
        }
        clearCf.hidden = !cOn;
        var totals = on ? [] : [{ ref: K.t('total_n', { n: K.fmtNum(tt.count != null ? tt.count : total, 0) }), unit_count: tt.units != null ? +tt.units : null,
          operational_status: lt('att_totals', { c: K.fmtNum((tt.attention || {}).critical || 0, 0), w: K.fmtNum((tt.attention || {}).warning || 0, 0) }) }];
        tableBox.appendChild(U.card(null, K.reportTable(cols, shown, totals, ctx, { caption: lt('reg_title'), rowId: function (x) { return x.id; }, rowClass: rowClass,
          thExtra: cf ? function (c) { return cf.button(c.key); } : null }), null, { flush: true, cls: 'lrpt-table-card' }));
      }
      paint();
      if (DRAFT.indexOf(S.draft) !== -1 && !ctx.draftsOk) body.appendChild(U.alertBox('warning', lt('draft_unavailable')));
      if (ctx.draftsOk && ctx.draftsCapped) body.appendChild(U.alertBox('warning', lt('draft_capped', { n: K.fmtNum(DRAFT_CAP, 0) })));
      var pg = K.pager(total, PAGE, S.offset || 0, function (o) { S.offset = o; load(); });
      if (pg) body.appendChild(pg);
      if (total > PAGE) body.appendChild(el('p', { class: 'text-xs text-muted lrpt-page-note', text: lt('cf_page_note', { n: K.fmtNum(PAGE, 0) }) }));
      if (total > PAGE && DRAFT.indexOf(S.draft) !== -1) body.appendChild(el('p', { class: 'text-xs text-muted lrpt-page-note lrpt-draft-note', text: lt('draft_page_note', { n: K.fmtNum(PAGE, 0) }) }));
    }
    function drawAll() { drawQuick(); drawForm(); return load(); }

    U.loadingInto(body);
    return lookups().then(function () { if (!sc.alive()) return; return drawAll(); });
  }

  Ops.views.register = {
    allow: 'staff', titleKey: 'lrpt.nav_register', icon: 'list',
    render: function (root, api) { return render(root, api); },
    // test hooks
    _state: function () { return ST; }, _reset: function () { ST = null; CF_STATE = null; ST_ORG = null; },
    _pure: { fromQuery: fromQuery, toQuery: toQuery, toFilters: toFilters, SCHEMA: SCHEMA, ALIAS: ALIAS, draftFilter: draftFilter, cancelFilter: cancelFilter, groupSel: groupSel }
  };
})();
