/* ==========================================================================
   مرسى | MARSA — phase 5: the finance statement «فواتير المعاملات وسداداتها» (#tx_fees, MarsaOps.views.tx_fees)
   --------------------------------------------------------------------------
   Owner request 3 Dec 2026 (docs/owner/new-tx-flow-redesign-2026-12-01.md ج3-ج), migration 20261218000100
   (list_tx_fee_invoices, finance readers, rows of the caller's finance branches only).

   * One entry, two places: the transaction screen's checklist answers (paid? who paid?) and the confirmed readings are the
     rows here; nobody types an invoice twice. This screen only reads, except «سجّل في السدادات» (finance writers, only when
     the server says can_record): it opens the existing payment form prefilled (#payments/new?fee=<id>, fin/payments.js),
     which saves through record_fee_invoice_payment (the payment register's own rules apply).
   * Top: the three totals (paid by the office for clients / paid by clients directly / not paid yet) + the count of paid
     invoices not yet recorded in the payments register + the late and «differs» counts; a tile click narrows the list
     (again = undo). The default period is «الكل».
   * Filters: period chips «اليوم / الأسبوع / الشهر / الكل» (resolved in Riyadh by the server), a from / to range, a global
     search (transaction, invoice, payment no., client, container); Excel-style column filters (rpt/colfilter.js) on the
     loaded page; the filters live in the hash (#tx_fees?period=week&q=…).
   * Colours always with words: red «متأخرة», yellow «تختلف عن المعاملة» (+ what differs), green «مسددة ومعها إثبات»,
     grey «غير موثّق — أرشيف»; the row tone is a stripe + a light background, the words are in the status cell.
   * A click anywhere on a row opens the transaction screen (#txv/<id>); links / buttons / filters keep their own behaviour.
   * Export: MarsaExport defs.tx_fees (XLSX / CSV / print, audited by log_report_export 'tx_fees'), exactly the filtered rows.
   * Settings: «أنواع فواتير السداد» (public.tx_fee_types, org admin only, direct RLS insert / update; never deleted —
     stopped or hidden) folded at the foot of the page, no separate menu item.
   Strings: 'fee.<k>' (assets/i18n/fee.js). Data → textContent / createElement only. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var PAGE = 200;
  var PERIODS = ['today', 'week', 'month', 'all'];
  var STATUSES = ['unpaid', 'paid', 'undocumented'];
  var PAYERS = ['office', 'client'];
  var TONES = ['red', 'yellow', 'green', 'grey'];
  var TILES = ['office', 'client', 'unpaid', 'unrec', 'red', 'yellow'];
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var CODE_RE = /^[a-z][a-z0-9_]{1,29}$/;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ROW_SKIP = ['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', '.cf-btn', '[tabindex]'];
  var ST = null, CF_STATE = null;   // the filters and the column filters survive navigation (reset on an org switch)

  function T(k, vars) {
    var I = window.MarsaI18n, key = 'fee.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function isEn() { var I = window.MarsaI18n; return !!(I && typeof I.lang === 'function' && I.lang() === 'en'); }

  /* ---------------- pure helpers (tested) ---------------- */
  // the default is the whole statement («الكل»): an unpaid or late invoice of an earlier month must never be hidden by default
  function defaults() { return { period: 'all', date_from: '', date_to: '', q: '', status: '', payer: '', tone: '', fee_type: '', unrecorded: false, offset: 0 }; }
  function one(v) { return Array.isArray(v) ? v[0] : v; }
  // a hash query (#tx_fees?period=week&from=…) → the state; unknown / malformed values are dropped
  function fromQuery(q) {
    q = q || {};
    var s = defaults(), v;
    v = one(q.period); if (PERIODS.indexOf(v) !== -1) s.period = v;
    v = one(q.from); if (DAY_RE.test(v || '')) s.date_from = v;
    v = one(q.to); if (DAY_RE.test(v || '')) s.date_to = v;
    v = one(q.q); if (v) s.q = String(v).slice(0, 80);
    v = one(q.status); if (STATUSES.indexOf(v) !== -1) s.status = v;
    v = one(q.payer); if (PAYERS.indexOf(v) !== -1) s.payer = v;
    v = one(q.tone); if (TONES.indexOf(v) !== -1) s.tone = v;
    v = one(q.type); if (/^[a-z][a-z0-9_]{0,29}$/.test(v || '')) s.fee_type = v;
    if (one(q.unrec) === '1') s.unrecorded = true;
    return s;
  }
  function toQuery(s) {
    var o = {};
    if (s.date_from || s.date_to) { if (s.date_from) o.from = s.date_from; if (s.date_to) o.to = s.date_to; }
    else if (s.period && s.period !== 'all') o.period = s.period;
    ['q', 'status', 'payer', 'tone'].forEach(function (k) { if (s[k]) o[k] = s[k]; });
    if (s.fee_type) o.type = s.fee_type;
    if (s.unrecorded) o.unrec = '1';
    return o;
  }
  // the state → the list_tx_fee_invoices filters (a date range replaces the period chips)
  function toFilters(s) {
    var f = {};
    if (s.date_from || s.date_to) { if (s.date_from) f.date_from = s.date_from; if (s.date_to) f.date_to = s.date_to; }
    else if (s.period && s.period !== 'all') f.period = s.period;
    ['q', 'status', 'payer', 'tone', 'fee_type'].forEach(function (k) { if (s[k]) f[k] = String(s[k]).trim(); });
    if (f.q === '') delete f.q;
    if (s.unrecorded) f.unrecorded = true;
    return f;
  }
  // a total tile ↔ its filter (again = undo)
  function tileOn(s, k) {
    if (k === 'office' || k === 'client') return s.status === 'paid' && s.payer === k;
    if (k === 'unpaid') return s.status === 'unpaid' && !s.payer;
    if (k === 'unrec') return !!s.unrecorded;
    return s.tone === k;
  }
  function tileToggle(s, k) {
    var on = tileOn(s, k), n = Object.assign({}, s, { offset: 0 });
    if (k === 'office' || k === 'client') { n.status = on ? '' : 'paid'; n.payer = on ? '' : k; }
    else if (k === 'unpaid') { n.status = on ? '' : 'unpaid'; n.payer = ''; }
    else if (k === 'unrec') n.unrecorded = !on;
    else n.tone = on ? '' : k;
    return n;
  }
  // «سجّل في السدادات»: the server's can_record (finance writer, paid, nothing linked, live) + the branch rule on screen
  function canRecord(api, x) {
    if (!x || !x.can_record || x.hidden) return false;
    try { return typeof api.can === 'function' && !!api.can('finWrite', x.branch_id || undefined); } catch (e) { return false; }
  }
  function rowClass(x) {
    var c = 'fee-row';
    if (x && TONES.indexOf(x.tone) !== -1) c += ' fee-tone-' + x.tone;
    if (x && x.hidden) c += ' is-hidden';
    if (x && UUID_RE.test(x.transaction_id || '')) c += ' is-clickable';
    return c;
  }
  // a new / edited fee type → the tx_fee_types row (code only when new: it never changes)
  function typeRow(v, old) {
    var r = { label_ar: String(v.label_ar || '').trim(), label_en: String(v.label_en || '').trim() || null,
      sort_order: v.sort_order === '' || v.sort_order == null ? 100 : parseInt(v.sort_order, 10),
      action_code: String(v.action_code || '').trim() || null, service_code: String(v.service_code || '').trim() || null,
      red_after_days: v.red_after_days === '' || v.red_after_days == null ? 3 : parseInt(v.red_after_days, 10),
      hidden: !!v.hidden, is_active: v.is_active !== false };
    if (old && old.id) r.id = old.id; else r.code = String(v.code || '').trim().toLowerCase();
    return r;
  }

  /* ---------------- the view ---------------- */
  function render(root, api) {
    var U = Ops.ui, X = window.MarsaExport;
    if (!U) return;   // admin.js shows its own error when the ops kit is missing
    if (!X || typeof X.kit !== 'function') { U.kitMissing(root); return; }
    var K = X.kit(), el = U.el, sc = U.scope(root);
    K.use(api);
    U.clear(root);
    root.classList.add('ops-view', 'fin-view', 'fee-statement');
    if (!U.can(api, 'finRead')) { root.appendChild(U.emptyState('alert', null, U.t('forbidden'))); return; }
    var q = {};
    try { q = typeof api.hashQuery === 'function' ? api.hashQuery() || {} : {}; } catch (e) { q = {}; }
    var S = Object.keys(q).length ? fromQuery(q) : (ST ? Object.assign({}, ST) : defaults());
    if (Object.keys(q).length) CF_STATE = null;
    var lastFilters = {}, types = [];

    root.appendChild(U.head(T('nav_title'), T('sub')));
    var tiles = el('div', { class: 'adm-tiles ops-kpis fee-tiles', 'aria-live': 'polite' });
    var bar = el('div', { class: 'fee-bar' });
    var body = el('div', { class: 'fee-body' });
    root.appendChild(tiles); root.appendChild(bar); root.appendChild(body);
    if (U.can(api, 'orgAdmin')) root.appendChild(typesCard());

    function set(n, keepBar) { S = n; load(keepBar); }
    function drawTiles(tt) {
      U.clear(tiles);
      var tn = (tt && tt.tones) || {};
      var val = { office: tt ? U.fmtMoney(+tt.office_paid || 0, 'SAR', api) : '—', client: tt ? U.fmtMoney(+tt.client_paid || 0, 'SAR', api) : '—',
        unpaid: tt ? U.fmtMoney(+tt.unpaid || 0, 'SAR', api) : '—', unrec: tt ? String(+tt.unrecorded_count || 0) : '—', red: tt ? String(+tn.red || 0) : '—', yellow: tt ? String(+tn.yellow || 0) : '—' };
      var tone = { office: 'neutral', client: 'neutral', unpaid: tt && +tt.unpaid ? 'warning' : 'neutral',
        unrec: tt && +tt.unrecorded_count ? 'warning' : 'neutral', red: tt && +tn.red ? 'danger' : 'neutral', yellow: tt && +tn.yellow ? 'warning' : 'neutral' };
      TILES.forEach(function (k) {
        var n = U.kpi(T('tile_' + k), val[k], tone[k], { active: tileOn(S, k), onClick: function () { set(tileToggle(S, k)); } });
        n.setAttribute('data-tile', k);
        n.setAttribute('title', T('tile_hint'));
        tiles.appendChild(n);
      });
    }
    function drawBar() {
      U.clear(bar);
      var ranged = !!(S.date_from || S.date_to);
      var chips = el('div', { class: 'fee-chips', role: 'group', 'aria-label': T('period_aria') }, PERIODS.map(function (p) {
        var on = !ranged && S.period === p;
        var b = el('button', { type: 'button', class: 'chip lrpt-chip' + (on ? ' is-active' : ''), 'aria-pressed': String(on), 'data-period': p, text: T('period_' + p) });
        b.addEventListener('click', function (e) { e.preventDefault(); set(Object.assign({}, S, { period: p, date_from: '', date_to: '', offset: 0 })); });
        return b;
      }));
      var from = K.input('date_from', S.date_from, { type: 'date' }), to = K.input('date_to', S.date_to, { type: 'date' });
      var onDate = function () {
        var a = DAY_RE.test(from.value) ? from.value : '', b = DAY_RE.test(to.value) ? to.value : '';
        set(Object.assign({}, S, { date_from: a, date_to: b, offset: 0 }));
      };
      from.addEventListener('change', onDate); to.addEventListener('change', onDate);
      // typing keeps the bar (and the focus in the search box); only the list reloads
      var search = U.searchBox(S.q, T('search'), function (v) { set(Object.assign({}, S, { q: String(v || '').slice(0, 80), offset: 0 }), true); });
      var inp = search.querySelector('input'); if (inp) inp.setAttribute('placeholder', T('search_ph'));
      var any = S.q || S.status || S.payer || S.tone || S.fee_type || S.unrecorded || ranged || S.period !== 'all';
      var clear = any ? U.btn(T('clear'), 'btn-ghost', function () { CF_STATE = null; set(defaults()); }, { 'data-act': 'fee-clear' }) : null;
      bar.appendChild(el('div', { class: 'fee-bar-row' }, [chips,
        el('div', { class: 'fee-range' }, [K.field(T('f_from'), from, 'fee-date'), K.field(T('f_to'), to, 'fee-date')]),
        el('div', { class: 'fee-search' }, [search]), clear]));
    }
    function onRowClick(e) {
      var tg = e && e.target;
      if (!tg || typeof tg.closest !== 'function') return;
      if (e.defaultPrevented || e.button > 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      var tr = tg.closest('tr');
      if (!tr || !tr.parentNode || tr.parentNode.tagName !== 'TBODY') return;
      for (var i = 0; i < ROW_SKIP.length; i++) { var m = tg.closest(ROW_SKIP[i]); if (m && tr.contains(m)) return; }
      try { if (window.getSelection && String(window.getSelection() || '').length) return; } catch (x) { /* ignore */ }
      var a = tr.querySelector('a.ops-ref'), href = a && a.getAttribute('href');
      if (!href || !/^#txv\//.test(href)) return;
      U.go(api, href);
    }
    // the receipt of a row: its transaction's document → a short signed link in a new tab
    function openReceipt(x) {
      if (!x || !x.receipt_document_id) return;
      U.call(api, 'listDocuments', { transactionId: x.transaction_id }).then(function (r) {
        var d = r && !r.error ? U.rowsOf(r.data).filter(function (z) { return z && z.id === x.receipt_document_id; })[0] : null;
        if (!d) { U.toast(api, T('receipt_missing'), 'warning'); return null; }
        return U.call(api, 'documentUrl', d, 120).then(function (u) {
          if (u && !u.error && u.data) { try { window.open(u.data, '_blank', 'noopener'); } catch (e) { /* popup blocked */ } }
          else U.toast(api, U.errMsg(u && u.error, api), 'danger');
        });
      });
    }
    function load(keepBar) {
      ST = Object.assign({}, S);
      K.setHash('tx_fees', toQuery(S));
      if (keepBar !== true) drawBar();
      var f = toFilters(S);
      lastFilters = K.deepCopy(f);
      U.loadingInto(body);
      return U.call(api, 'listTxFeeInvoices', api.orgId || null, Object.assign({}, f, { limit: PAGE, offset: S.offset || 0 })).then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(body);
        if (r.error) { drawTiles(null); body.appendChild(U.errorState(api, r.error, function () { load(); })); return; }
        var d = r.data || {};
        drawTiles(d.totals || null);
        draw(d);
      });
    }
    function draw(d) {
      var items = Array.isArray(d.rows) ? d.rows : [], total = d.total != null ? +d.total : items.length;
      if (!items.length) {
        body.appendChild(U.card(null, U.emptyState('search', T('empty_title'), T('empty_text'),
          [U.btn(T('clear'), 'btn-secondary', function () { CF_STATE = null; set(defaults()); }, { 'data-act': 'fee-clear-empty' })])));
        return;
      }
      var def = K.defs.tx_fees;
      var ctx = { types: types, canRecord: function (x) { return canRecord(api, x); },
        onRecord: function (x) { U.go(api, '#payments/new?fee=' + encodeURIComponent(x.id)); },
        onReceipt: function (x) { openReceipt(x); } };
      var cols = def.columns(ctx).filter(function (c) { return !c.fileOnly; });
      var CFm = window.MarsaColFilter, cf = null;
      if (CFm) {
        cf = CFm.create({ id: 'fee', columns: cols.map(function (c) { return { key: c.key, label: c.label, type: c.type, value: function (x) { return c.value(x); } }; }),
          onChange: function () { CF_STATE = cf.state(); paint(); } });
        cf.setRows(items);
        if (CF_STATE) cf.setState(CF_STATE).setRows(items);
      }
      var countP = el('p', { class: 'rpt-count', 'aria-live': 'polite' });
      var clearCf = el('button', { type: 'button', class: 'btn btn-sm btn-ghost rpt-cf-clear', text: T('cf_clear_all'), hidden: true });
      clearCf.addEventListener('click', function (e) { e.preventDefault(); if (cf) cf.clearAll(); });
      var exp = K.exportBar({ api: api, def: def, ctx: ctx, total: total, getFilters: function () { return lastFilters; },
        getRowFilter: function () { return cf && cf.active() ? function (list) { return cf.apply(list); } : null; },
        getCriteria: function () { return cf && cf.active() ? cf.describe().map(function (p) { return [T('crit_cf', { c: p[0] }), p[1]]; }) : null; } });
      body.appendChild(el('div', { class: 'rpt-result-head' }, [el('div', { class: 'rpt-count-box' }, [countP, clearCf]),
        el('div', { class: 'lrpt-export' }, [el('span', { class: 'lrpt-export-title text-xs text-muted', text: T('export_title') }), exp])]));
      var tableBox = el('div', { class: 'fee-table' });
      tableBox.addEventListener('click', onRowClick);
      body.appendChild(tableBox);
      function paint() {
        U.clear(tableBox);
        var shown = cf ? cf.apply(items) : items, on = cf ? cf.active() : 0;
        countP.textContent = on ? T('cf_shown', { n: K.fmtNum(shown.length, 0), m: K.fmtNum(items.length, 0) }) : T('results_n', { n: K.fmtNum(total, 0) });
        // the column filters see only the loaded page: say so next to the count when more rows exist
        if (on && total > items.length) countP.textContent += ' — ' + T('cf_page_only', { n: K.fmtNum(items.length, 0), m: K.fmtNum(total, 0) });
        clearCf.hidden = !on;
        var totals = on ? [] : def.totalsRows(d, ctx);
        tableBox.appendChild(U.card(null, K.reportTable(cols, shown, totals, ctx, { caption: T('nav_title'), rowId: function (x) { return x.id; }, rowClass: rowClass,
          thExtra: cf ? function (c) { return cf.button(c.key); } : null }), null, { flush: true, cls: 'fee-table-card' }));
      }
      paint();
      var pg = K.pager(total, PAGE, S.offset || 0, function (o) { S.offset = o; load(true); });
      if (pg) body.appendChild(pg);
      if (total > PAGE) body.appendChild(el('p', { class: 'text-xs text-muted lrpt-page-note', text: T('page_note', { n: K.fmtNum(PAGE, 0) }) }));
    }

    /* ---- «أنواع فواتير السداد» (org admin): a list editor over tx_fee_types, folded, loaded when opened ---- */
    function typesCard() {
      var det = el('details', { class: 'app-card fee-types', 'data-card': 'fee-types' }, [el('summary', { class: 'fee-types-sum', text: T('types_title') })]);
      var box = el('div', { class: 'fee-types-body' });
      det.appendChild(box);
      var svc = [];
      det.addEventListener('toggle', function () { if (det.open && !box.getAttribute('data-done')) { box.setAttribute('data-done', '1'); loadTypes(); } });
      function loadTypes() {
        U.loadingInto(box);
        return Promise.all([U.call(api, 'listTxFeeTypes', api.orgId || null), U.call(api, 'listServiceItems', { orgId: api.orgId })]).then(function (res) {
          if (!sc.alive()) return;
          U.doneLoading(box);
          if (res[0].error) { box.appendChild(U.alertBox('warning', T('types_error'), [U.btn(U.t('retry'), 'btn-secondary', function () { loadTypes(); })])); return; }
          types = U.rowsOf(res[0].data);
          svc = res[1] && !res[1].error ? U.rowsOf(res[1].data) : [];
          drawTypes();
        });
      }
      function svcName(code) {
        var it = svc.filter(function (x) { return x.code === code; })[0];
        return it ? ((isEn() && it.name_en) || it.name_ar || code) : code;
      }
      function drawTypes() {
        U.clear(box);
        box.appendChild(el('p', { class: 'text-sm text-muted', text: T('types_sub') }));
        box.appendChild(el('div', { class: 'fee-types-acts' }, [U.btn(T('types_add'), 'btn-secondary', function () { editType(null); }, { 'data-act': 'fee-type-add' })]));
        if (!types.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('types_empty') })); return; }
        var trs = types.map(function (x) {
          var state = x.is_active === false ? T('t_off') : x.hidden ? T('t_hidden_on') : T('t_on');
          return el('tr', { 'data-type': x.code, class: x.is_active === false ? 'is-muted' : null }, [
            U.td(U.ltr(x.code)), U.td((isEn() && x.label_en) || x.label_ar || ''), U.td(x.action_code ? U.ltr(x.action_code) : T('t_none')),
            U.td(x.service_code ? svcName(x.service_code) : T('t_none')), U.td(U.ltr(String(x.red_after_days != null ? x.red_after_days : 3)), 'num'),
            U.td(state), U.td(U.btn(T('t_edit'), 'btn-ghost', function () { editType(x); }, { 'data-act': 'fee-type-edit' }))]);
        });
        box.appendChild(U.table([T('t_code'), T('t_label_ar'), T('t_action'), T('t_service'), { label: T('t_red'), num: true }, T('t_state'), ''], trs, { caption: T('types_title') }));
      }
      function editType(x) {
        var fields = [];
        if (!x) fields.push({ name: 'code', label: T('t_code'), required: true, max: 30, ltr: true, hint: T('t_code_hint'), pattern: CODE_RE, patternMsg: T('t_err_code') });
        fields = fields.concat([
          { name: 'label_ar', label: T('t_label_ar'), required: true, max: 80, value: x ? x.label_ar : '' },
          { name: 'label_en', label: T('t_label_en'), max: 80, ltr: true, value: x ? x.label_en : '' },
          { name: 'action_code', label: T('t_action'), max: 40, ltr: true, value: x ? x.action_code : '', hint: T('t_action_hint'), pattern: /^[a-z][a-z0-9_]{1,39}$/, patternMsg: T('t_err_code') },
          { name: 'service_code', label: T('t_service'), type: 'select', value: x ? x.service_code || '' : '',
            options: [['', T('t_none')]].concat(svc.map(function (it) { return [it.code, (isEn() && it.name_en) || it.name_ar || it.code]; })) },
          { name: 'red_after_days', label: T('t_red'), type: 'number', minNum: 0, maxNum: 60, step: 1, value: x && x.red_after_days != null ? x.red_after_days : 3, hint: T('t_red_hint') },
          { name: 'sort_order', label: T('t_sort'), type: 'number', minNum: 0, maxNum: 10000, step: 1, value: x && x.sort_order != null ? x.sort_order : 100 },
          { name: 'hidden', label: T('t_hidden'), type: 'checkbox', value: x ? !!x.hidden : false },
          { name: 'is_active', label: T('t_active'), type: 'checkbox', value: x ? x.is_active !== false : true }
        ]);
        return U.formModal({ title: x ? T('t_title_edit') : T('t_title_new'), fields: fields, uniqueField: x ? null : 'code',
          submit: function (v) { return U.call(api, 'saveTxFeeType', typeRow(v, x)); } }).then(function (row) {
          if (!row || !sc.alive()) return;
          U.toast(api, T('t_saved'), 'success');
          loadTypes();
        });
      }
      return det;
    }

    U.loadingInto(body);
    return load();
  }

  Ops.views.tx_fees = {
    allow: 'finRead', titleKey: 'fee.nav_title', icon: 'receipt',
    render: function (root, api) { return render(root, api); },
    _state: function () { return ST; }, _reset: function () { ST = null; CF_STATE = null; },
    _pure: { defaults: defaults, fromQuery: fromQuery, toQuery: toQuery, toFilters: toFilters, tileOn: tileOn, tileToggle: tileToggle, canRecord: canRecord,
      rowClass: rowClass, typeRow: typeRow, PERIODS: PERIODS, TILES: TILES }
  };
})();
