/* ==========================================================================
   مرسى | MARSA — phase 6: the transport statement «كشف حركة النقل» (#transport_sheet, MarsaOps.views.transport_sheet)
   --------------------------------------------------------------------------
   Owner request 1 Dec 2026 (docs/owner/new-tx-flow-redesign-2026-12-01.md ج2; the driver phone 3 Dec 2026), migration
   20261219000100 (transport_sheet / transport_sheet_pick / transport_sheet_find_tx; staff of the org, rows of the caller's
   branches, judged by the transaction the card is saved on).

   * Built from the approved appointment cards, new and archive together. The columns in the owner's order: appointment date
     (Gregorian + Hijri), truck no., driver, driver phone, declaration, container, B/L, port, client and transaction. Truck,
     phone, declaration, container and B/L are LTR in a fixed-width font.
   * The client is not on the card: the server finds the transaction by the declaration, then the B/L, then the container.
     No transaction, two transactions, or a card number the transaction does not have → the row is yellow, with the words
     of why in the transaction cell (colour never alone), and «اختر المعاملة» for the transport writers (server can_pick).
     The choice (transport_sheet_pick) is audited; «بلا اختيار» clears it and the row goes back to the automatic match.
   * Filters: period chips «اليوم / الأسبوع / الشهر / الكل» (Riyadh days, server side; default «الشهر»), a from / to range,
     a global search (≥ 2 characters), branch, «إظهار الملغاة», order; tiles narrow by the match state / archive (again =
     undo); Excel-style column filters (rpt/colfilter.js) on the loaded rows (up to 2000); the filters live in the hash
     (#transport_sheet?period=week&q=…).
   * A click anywhere on a row opens the transaction screen (#txv/<id>); links / buttons / filters keep their own behaviour.
   * Export: MarsaExport defs.transport_sheet (XLSX / CSV / print, audited by log_report_export 'transport_sheet').
   Strings: 'tts.<k>' (assets/i18n/tts.js). Data → textContent / createElement only. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var PAGE = 2000;
  var PERIODS = ['today', 'week', 'month', 'all'];
  var MATCHES = ['ok', 'review', 'picked'];
  var ARCHIVES = ['only', 'exclude'];
  var TILES = ['count', 'ok', 'review', 'picked', 'archive'];
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var ROW_SKIP = ['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', '.cf-btn', '[tabindex]'];
  var ST = null, CF_STATE = null;   // the filters and the column filters survive navigation (reset on an org switch)

  function T(k, vars) {
    var I = window.MarsaI18n, key = 'tts.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function isEn() { var I = window.MarsaI18n; return !!(I && typeof I.lang === 'function' && I.lang() === 'en'); }

  /* ---------------- pure helpers (tested) ---------------- */
  // the default is the current month (the server's own default when no date is given)
  function defaults() { return { period: 'month', date_from: '', date_to: '', q: '', match: '', archive: '', branch_id: '', include_cancelled: false, sort: 'appointment_desc', offset: 0 }; }
  function one(v) { return Array.isArray(v) ? v[0] : v; }
  // the server's date range in words: each day Gregorian + Hijri (hijri: 'YYYY-MM-DD' → 'yyyy/mm/dd' or '')
  function rangeText(from, to, hijri) {
    var day = function (v) {
      var h = typeof hijri === 'function' ? hijri(v) : '';
      return h ? T('range_day', { g: v, h: h }) : v;
    };
    var f = DAY_RE.test(from || '') ? from : '', t = DAY_RE.test(to || '') ? to : '';
    if (f && t) return T('range_between', { f: day(f), t: day(t) });
    if (f) return T('range_from', { f: day(f) });
    if (t) return T('range_to', { t: day(t) });
    return T('range_all');
  }
  // a hash query (#transport_sheet?period=week&from=…) → the state; unknown / malformed values are dropped
  function fromQuery(q) {
    q = q || {};
    var s = defaults(), v;
    v = one(q.period); if (PERIODS.indexOf(v) !== -1) s.period = v;
    v = one(q.from); if (DAY_RE.test(v || '')) s.date_from = v;
    v = one(q.to); if (DAY_RE.test(v || '')) s.date_to = v;
    v = one(q.q); if (v) s.q = String(v).slice(0, 80);
    v = one(q.match); if (MATCHES.indexOf(v) !== -1) s.match = v;
    v = one(q.archive); if (ARCHIVES.indexOf(v) !== -1) s.archive = v;
    v = one(q.branch); if (UUID_RE.test(v || '')) s.branch_id = v;
    if (one(q.cancelled) === '1') s.include_cancelled = true;
    if (one(q.sort) === 'asc') s.sort = 'appointment_asc';
    return s;
  }
  function toQuery(s) {
    var o = {};
    if (s.date_from || s.date_to) { if (s.date_from) o.from = s.date_from; if (s.date_to) o.to = s.date_to; }
    else if (s.period && s.period !== 'month') o.period = s.period;
    if (s.q) o.q = s.q;
    if (s.match) o.match = s.match;
    if (s.archive) o.archive = s.archive;
    if (s.branch_id) o.branch = s.branch_id;
    if (s.include_cancelled) o.cancelled = '1';
    if (s.sort === 'appointment_asc') o.sort = 'asc';
    return o;
  }
  // the state → the transport_sheet filters (a date range replaces the period chips; a search shorter than 2 is not sent)
  function toFilters(s) {
    var f = {};
    if (s.date_from || s.date_to) { if (s.date_from) f.date_from = s.date_from; if (s.date_to) f.date_to = s.date_to; }
    else f.period = PERIODS.indexOf(s.period) !== -1 ? s.period : 'month';
    var q = String(s.q || '').trim();
    if (q.length >= 2) f.q = q;
    if (MATCHES.indexOf(s.match) !== -1) f.match = s.match;
    if (ARCHIVES.indexOf(s.archive) !== -1) f.archive = s.archive;
    if (UUID_RE.test(s.branch_id || '')) f.branch_id = s.branch_id;
    if (s.include_cancelled) f.include_cancelled = true;
    if (s.sort === 'appointment_asc') f.sort = 'appointment_asc';
    return f;
  }
  // a tile ↔ its filter (again = undo); «كل المواعيد» clears the match / archive narrowing
  function tileOn(s, k) {
    if (k === 'count') return !s.match && !s.archive;
    if (k === 'archive') return s.archive === 'only';
    return s.match === k;
  }
  function tileToggle(s, k) {
    var on = tileOn(s, k), n = Object.assign({}, s, { offset: 0 });
    if (k === 'count') { n.match = ''; n.archive = ''; }
    else if (k === 'archive') n.archive = on ? '' : 'only';
    else n.match = on ? '' : k;
    return n;
  }
  // «اختر المعاملة»: the server's can_pick (a transport writer of the card's branch) on a live appointment
  function canPick(api, x) {
    if (!x || !x.can_pick || !UUID_RE.test(x.appointment_id || '')) return false;
    if (x.appointment_status === 'cancelled' || x.appointment_status === 'rescheduled') return false;
    try { return typeof api.can === 'function' && !!api.can('transportWriter'); } catch (e) { return false; }
  }
  function rowClass(x) {
    var c = 'tts-row';
    if (x && x.tone === 'yellow') c += ' tts-tone-yellow';
    if (x && x.match === 'picked') c += ' tts-picked';
    if (x && x.appointment_status === 'cancelled') c += ' is-muted';
    if (x && !x.tx_hidden && UUID_RE.test(x.transaction_id || '')) c += ' is-clickable';
    return c;
  }
  function byWords(by) { return (by || []).filter(function (b) { return /^(declaration|bl|container)$/.test(b); }).map(function (b) { return T('pick_by_' + b); }).join(isEn() ? ', ' : '، '); }
  // the transactions offered in the choice: the current choice, the candidates the numbers found, the transaction the card is
  // saved on; each once, with why it is offered
  function pickOptions(x) {
    var out = [], seen = {};
    function add(id, ref, client, archive, why) {
      if (!UUID_RE.test(id || '') || seen[id]) return;
      seen[id] = 1;
      var label = (ref || String(id).slice(0, 8)) + (client ? ' — ' + client : '') + (archive ? ' (' + T('archive') + ')' : '') + (why ? ' · ' + why : '');
      out.push([id, label]);
    }
    if (x && x.pick && x.pick.transaction_id) add(x.pick.transaction_id, x.pick.transaction_id === x.transaction_id ? x.tx_ref : '', x.pick.transaction_id === x.transaction_id ? x.client_name : '', x.pick.transaction_id === x.transaction_id && x.is_archive, T('pick_current'));
    ((x && x.candidates) || []).forEach(function (c) {
      var why = [byWords(c.by), c.linked ? T('pick_linked') : ''].filter(Boolean).join(isEn() ? '; ' : '؛ ');
      add(c.transaction_id, c.tx_ref, c.client_name, c.is_archive, why);
    });
    if (x && x.linked_transaction_id) add(x.linked_transaction_id, x.linked_tx_ref, '', false, T('pick_linked'));
    return out;
  }
  // a transport_sheet_find_tx item → an option
  function findOption(it) {
    if (!it || !UUID_RE.test(it.transaction_id || '')) return null;
    var nums = [it.declaration_no, it.bl_number].concat(Array.isArray(it.containers) ? it.containers.slice(0, 2) : []).filter(Boolean).join(' · ');
    return [it.transaction_id, (it.tx_ref || String(it.transaction_id).slice(0, 8)) + (it.client_name ? ' — ' + it.client_name : '') + (it.is_archive ? ' (' + T('archive') + ')' : '') + (nums ? ' · ' + nums : '')];
  }

  /* ---------------- the view ---------------- */
  function render(root, api) {
    var U = Ops.ui, X = window.MarsaExport;
    if (!U) return;   // admin.js shows its own error when the ops kit is missing
    if (!X || typeof X.kit !== 'function') { U.kitMissing(root); return; }
    var K = X.kit(), el = U.el, sc = U.scope(root);
    K.use(api);
    U.clear(root);
    root.classList.add('ops-view', 'rpt-view', 'tts-view');
    if (!U.can(api, 'staff')) { root.appendChild(U.emptyState('alert', null, U.t('forbidden'))); return; }
    var q = {};
    try { q = typeof api.hashQuery === 'function' ? api.hashQuery() || {} : {}; } catch (e) { q = {}; }
    var S = Object.keys(q).length ? fromQuery(q) : (ST ? Object.assign({}, ST) : defaults());
    if (Object.keys(q).length) CF_STATE = null;
    var lastFilters = {};

    root.appendChild(U.head(T('nav_title'), T('sub')));
    var tiles = el('div', { class: 'adm-tiles ops-kpis tts-tiles', 'aria-live': 'polite' });
    var bar = el('div', { class: 'tts-bar' });
    var body = el('div', { class: 'tts-body' });
    // the range the server used (week / month are whole calendar spans; a period never hides what it covers)
    var rangeP = el('p', { class: 'text-xs text-muted tts-range-used', 'aria-live': 'polite', hidden: true });
    root.appendChild(tiles); root.appendChild(bar); root.appendChild(rangeP); root.appendChild(body);

    function set(n, keepBar) { S = n; load(keepBar); }
    // a select with real option values (the kit's own <select> look)
    function selectOf(name, options, value) {
      var s = el('select', { class: 'form-control', name: name }, options.map(function (p) { return el('option', { value: p[0], text: p[1] }); }));
      s.value = value == null ? '' : String(value);
      return s;
    }
    function drawTiles(tt) {
      U.clear(tiles);
      var val = function (k) { return !tt ? '—' : String(+(k === 'count' ? (tt.count != null ? tt.count : 0) : tt[k]) || 0); };
      TILES.forEach(function (k) {
        var tone = k === 'review' && tt && +tt.review ? 'warning' : 'neutral';
        var n = U.kpi(T('tile_' + k), val(k), tone, { active: tileOn(S, k), onClick: function () { set(tileToggle(S, k)); } });
        n.setAttribute('data-tile', k);
        n.setAttribute('title', T('tile_hint'));
        tiles.appendChild(n);
      });
    }
    function drawRange(d) {
      rangeP.textContent = d ? rangeText(d.date_from, d.date_to, K.hijriDay) : '';
      rangeP.hidden = !d;
    }
    function drawBar() {
      U.clear(bar);
      var ranged = !!(S.date_from || S.date_to);
      var chips = el('div', { class: 'tts-chips', role: 'group', 'aria-label': T('period_aria') }, PERIODS.map(function (p) {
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
      var hint = el('p', { class: 'text-xs text-muted tts-search-hint', role: 'status', hidden: true, text: T('search_short') });
      // typing keeps the bar (and the focus in the search box); only the list reloads; one character waits for the second
      var search = U.searchBox(S.q, T('search'), function (v) {
        var s = String(v || '').slice(0, 80), tq = s.trim();
        hint.hidden = !(tq.length === 1);
        if (tq.length === 1) return;
        set(Object.assign({}, S, { q: s, offset: 0 }), true);
      });
      var inp = search.querySelector('input'); if (inp) inp.setAttribute('placeholder', T('search_ph'));
      var extra = [];
      var branches = (api && Array.isArray(api.branches)) ? api.branches : [];
      if (branches.length > 1) {
        var bs = selectOf('branch_id', K.branchOptions(api), S.branch_id);
        bs.addEventListener('change', function () { set(Object.assign({}, S, { branch_id: UUID_RE.test(bs.value) ? bs.value : '', offset: 0 })); });
        extra.push(K.field(T('f_branch'), bs, 'tts-branch'));
      }
      var so = selectOf('sort', [['appointment_desc', T('sort_desc')], ['appointment_asc', T('sort_asc')]], S.sort === 'appointment_asc' ? 'appointment_asc' : 'appointment_desc');
      so.addEventListener('change', function () { set(Object.assign({}, S, { sort: so.value === 'appointment_asc' ? 'appointment_asc' : 'appointment_desc', offset: 0 })); });
      extra.push(K.field(T('f_sort'), so, 'tts-sort'));
      var cc = el('input', { type: 'checkbox', name: 'include_cancelled' }); cc.checked = !!S.include_cancelled;
      cc.addEventListener('change', function () { set(Object.assign({}, S, { include_cancelled: !!cc.checked, offset: 0 })); });
      extra.push(el('label', { class: 'ops-inline-check rpt-check tts-cancelled' }, [cc, el('span', { text: T('f_cancelled') })]));
      var any = S.q || S.match || S.archive || S.branch_id || S.include_cancelled || ranged || S.period !== 'month' || S.sort === 'appointment_asc';
      var clear = any ? U.btn(T('clear'), 'btn-ghost', function () { CF_STATE = null; set(defaults()); }, { 'data-act': 'tts-clear' }) : null;
      var refresh = U.btn(T('refresh'), 'btn-ghost', function () { load(true); }, { 'data-act': 'tts-refresh' });
      bar.appendChild(el('div', { class: 'tts-bar-row' }, [chips,
        el('div', { class: 'tts-range' }, [K.field(T('f_from'), from, 'tts-date'), K.field(T('f_to'), to, 'tts-date')]),
        el('div', { class: 'tts-search' }, [search, hint])]));
      bar.appendChild(el('div', { class: 'tts-bar-row tts-bar-more' }, extra.concat([el('span', { class: 'tts-bar-acts' }, [refresh, clear])])));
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

    /* ---- «اختر المعاملة»: candidates + a search, an optional reason; «بلا اختيار» clears an earlier choice ---- */
    function openPick(x) {
      var opts = pickOptions(x);
      var current = x.pick && x.pick.transaction_id ? x.pick.transaction_id : '';
      var head = x.pick ? [['', T('pick_none')]] : [['', T('pick_choose')]];
      var nums = [['declaration', x.card && x.card.declaration_no != null ? x.card.declaration_no : x.declaration_no],
        ['bl', x.card && x.card.bl_number != null ? x.card.bl_number : x.bl_number], ['container', x.card && x.card.container_no != null ? x.card.container_no : x.container_no]];
      var intro = el('div', { class: 'tts-pick-intro' });
      intro.appendChild(el('p', { class: 'tts-pick-card' }, [el('strong', { text: T('pick_card') + ': ' })].concat(nums.map(function (p, i) {
        return el('span', { class: 'tts-pick-num' }, [(i ? ' · ' : '') + T('pick_k_' + p[0]) + ' ', p[1] ? el('bdi', { dir: 'ltr', class: 'tts-mono', text: String(p[1]) }) : U.NONE]);
      }))));
      var why = ((x.reasons) || []).filter(function (r) { return /^(no_match|no_numbers|conflict|linked_differs|declaration|bl|container)$/.test(r); }).map(function (r) { return T('reason_' + r); });
      if (why.length) intro.appendChild(U.alertBox('warning', T('pick_why', { r: why.join(isEn() ? '; ' : '؛ ') })));
      var fq = el('input', { class: 'form-control', type: 'text', 'data-act': 'tts-find-q', maxlength: 80, placeholder: T('pick_find_ph'), autocomplete: 'off', 'aria-label': T('pick_find') });
      var fgo = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', 'data-act': 'tts-find-go', text: T('pick_find_go') });
      var fmsg = el('p', { class: 'text-xs text-muted tts-find-msg', role: 'status', 'aria-live': 'polite' });
      intro.appendChild(el('div', { class: 'tts-find' }, [el('span', { class: 'form-label', text: T('pick_find') }), el('div', { class: 'tts-find-row' }, [fq, fgo]), fmsg]));
      function find() {
        var v = String(fq.value || '').trim();
        if (v.length < 2) { fmsg.textContent = T('pick_find_short'); return; }
        fgo.disabled = true;
        U.call(api, 'transportSheetFindTx', api.orgId || null, v).then(function (r) {
          fgo.disabled = false;
          if (r.error) { fmsg.textContent = U.errMsg(r.error, api); return; }
          var items = U.rowsOf(r.data), form = intro.parentNode, sel = form && form.querySelector('select[name="transaction_id"]');
          var have = {}, added = 0, first = null;
          if (sel) Array.prototype.forEach.call(sel.querySelectorAll('option'), function (o) { have[o.value] = 1; });
          items.forEach(function (it) {
            var o = findOption(it);
            if (!o || !sel) return;
            if (!first) first = o[0];
            if (have[o[0]]) return;
            have[o[0]] = 1; added++;
            sel.appendChild(el('option', { value: o[0], text: o[1] }));
          });
          if (sel && first) sel.value = first;
          fmsg.textContent = items.length ? T('pick_found', { n: K.fmtNum(added, 0) }) : T('pick_found_none');
        });
      }
      fgo.addEventListener('click', function (e) { e.preventDefault(); find(); });
      fq.addEventListener('keydown', function (e) { if (e && e.key === 'Enter') { e.preventDefault(); find(); } });
      var chosen = null;
      return U.formModal({ title: T('pick_title'), size: 'lg', intro: intro, submitText: T('pick_save'),
        fields: [
          { name: 'transaction_id', label: T('pick_tx'), type: 'select', required: !x.pick, full: true, value: current, options: head.concat(opts) },
          { name: 'reason', label: T('pick_reason'), type: 'textarea', max: 300, rows: 2, hint: T('pick_reason_hint'), value: x.pick && x.pick.reason ? x.pick.reason : '' }
        ],
        fieldMap: { transaction: 'transaction_id', reason: 'reason' },
        submit: function (v) {
          var id = UUID_RE.test(v.transaction_id || '') ? v.transaction_id : null;
          chosen = id;
          return U.call(api, 'transportSheetPick', x.appointment_id, id, v.reason || null);
        } }).then(function (row) {
        if (!row || !sc.alive()) return;
        U.toast(api, chosen ? T('pick_saved') : T('pick_cleared'), 'success');
        load(true);
      });
    }

    function load(keepBar) {
      ST = Object.assign({}, S);
      K.setHash('transport_sheet', toQuery(S));
      if (keepBar !== true) drawBar();
      var f = toFilters(S);
      lastFilters = K.deepCopy(f);
      U.loadingInto(body);
      return U.call(api, 'transportSheet', api.orgId || null, Object.assign({}, f, { limit: PAGE, offset: S.offset || 0 })).then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(body);
        if (r.error) { drawTiles(null); drawRange(null); body.appendChild(U.errorState(api, r.error, function () { load(); })); return; }
        var d = r.data || {};
        drawTiles(d.totals || null);
        drawRange(d);
        draw(d);
      });
    }
    function draw(d) {
      var items = Array.isArray(d.rows) ? d.rows : [], total = d.total != null ? +d.total : items.length;
      if (!items.length) {
        body.appendChild(U.card(null, U.emptyState('search', T('empty_title'), T('empty_text'),
          [U.btn(T('clear'), 'btn-secondary', function () { CF_STATE = null; set(defaults()); }, { 'data-act': 'tts-clear-empty' })])));
        return;
      }
      var def = K.defs.transport_sheet;
      var ctx = { canPick: function (x) { return canPick(api, x); }, onPick: function (x) { openPick(x); } };
      var cols = def.columns(ctx).filter(function (c) { return !c.fileOnly; });
      var CFm = window.MarsaColFilter, cf = null;
      if (CFm) {
        cf = CFm.create({ id: 'tts', columns: cols.map(function (c) { return { key: c.key, label: c.label, type: c.type, value: function (x) { return c.value(x); } }; }),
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
      var tableBox = el('div', { class: 'tts-table' });
      tableBox.addEventListener('click', onRowClick);
      body.appendChild(tableBox);
      function paint() {
        U.clear(tableBox);
        var shown = cf ? cf.apply(items) : items, on = cf ? cf.active() : 0;
        countP.textContent = on ? T('cf_shown', { n: K.fmtNum(shown.length, 0), m: K.fmtNum(items.length, 0) }) : T('results_n', { n: K.fmtNum(total, 0) });
        if (on && total > items.length) countP.textContent += ' — ' + T('cf_page_only', { n: K.fmtNum(items.length, 0), m: K.fmtNum(total, 0) });
        clearCf.hidden = !on;
        tableBox.appendChild(U.card(null, K.reportTable(cols, shown, [], ctx, { caption: T('nav_title'), rowId: function (x) { return x.appointment_id; }, rowClass: rowClass,
          thExtra: cf ? function (c) { return cf.button(c.key); } : null }), null, { flush: true, cls: 'tts-table-card' }));
      }
      paint();
      var pg = K.pager(total, PAGE, S.offset || 0, function (o) { S.offset = o; load(true); });
      if (pg) body.appendChild(pg);
      if (total > PAGE) body.appendChild(el('p', { class: 'text-xs text-muted lrpt-page-note', text: T('page_note', { n: K.fmtNum(PAGE, 0) }) }));
    }

    U.loadingInto(body);
    return load();
  }

  Ops.views.transport_sheet = {
    allow: 'staff', titleKey: 'tts.nav_title', icon: 'truck',
    render: function (root, api) { return render(root, api); },
    _state: function () { return ST; }, _reset: function () { ST = null; CF_STATE = null; },
    _pure: { defaults: defaults, fromQuery: fromQuery, toQuery: toQuery, toFilters: toFilters, tileOn: tileOn, tileToggle: tileToggle, canPick: canPick,
      rowClass: rowClass, rangeText: rangeText, pickOptions: pickOptions, findOption: findOption, PERIODS: PERIODS, TILES: TILES, PAGE: PAGE }
  };
})();
