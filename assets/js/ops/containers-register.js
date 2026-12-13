/* ==========================================================================
   مرسى | MARSA — owner ج8 phase 1: #containers_register «سجل الحاويات» (read only)
   --------------------------------------------------------------------------
   Design: docs/owner (new-tx-flow-redesign-2026-12-01.md §ج8, item 1 of the five stages, rules of ج8 and د).
   Uses MarsaOps.ui (assets/js/ops/alerts.js).

   One row per container of a live sea transaction (not a draft, not cancelled, not Ro-Ro, not LCL): the client, the
   transaction (#txv/<id>), the B/L, the last free day (finance readers only: demurrage_cases.free_until), the return
   place, the return status and the next step with its date in words. «Today's list» on top in the owner's order:
     1. overdue / unknown deadline / will miss before the driver
     2. ready but could not be returned
     3. empties in a temporary yard
     4. no owner / not updated
   Only the parts the existing data supports are filled (overdue, unknown deadline, not updated = the empty_return stage
   aging rule); the others say «not available yet» (no fake rows). Shipper-owned containers cannot be told apart yet (no
   field): a note says so. Nothing here writes: the actions stay in the transaction screen. Excel export = the audit first
   (logReportExport, report 'containers'), then the file from the rows on screen.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  /* ------------------------------------------------------------------
     Pure helpers (no DOM; exported as _pure for the tests)
     ------------------------------------------------------------------ */
  var OPEN = ['pending', 'evidence_submitted', 'disputed'];
  var CLOSED = ['returned_verified', 'waived'];
  var NOT_OUT = ['expected', 'at_port', 'released'];
  // the owner's order of «Today's list»; parts without data are reported as not available
  var BUCKETS = [
    { id: 'b1', parts: ['overdue', 'no_deadline', 'miss_driver'] },
    { id: 'b2', parts: ['cannot_return'] },
    { id: 'b3', parts: ['temp_yard'] },
    { id: 'b4', parts: ['no_owner', 'stale'] }
  ];
  var RANK = { overdue: 0, no_deadline: 1, stale: 2 };
  var TILES = ['overdue', 'no_deadline', 'due_soon', 'proof', 'rx', 'stale'];

  function pad(n) { return ('0' + n).slice(-2); }
  // the Riyadh calendar day of an instant (as the alert queries: 'Asia/Riyadh'), never the device's zone;
  // Intl first, else UTC+3 (Saudi Arabia has no DST)
  var RIYADH_FMT = null;
  try { RIYADH_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }); } catch (e) { RIYADH_FMT = null; }
  function riyadhDay(d) {
    var ms = d instanceof Date ? d.getTime() : +d;
    if (isNaN(ms)) return null;
    if (RIYADH_FMT && RIYADH_FMT.formatToParts) {
      var o = {};
      RIYADH_FMT.formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
      if (/^\d{4}$/.test(o.year) && /^\d{2}$/.test(o.month) && /^\d{2}$/.test(o.day)) return o.year + '-' + o.month + '-' + o.day;
    }
    var u = new Date(ms + 3 * 3600000);
    return u.getUTCFullYear() + '-' + pad(u.getUTCMonth() + 1) + '-' + pad(u.getUTCDate());
  }
  // 'YYYY-MM-DD' of a date column, or the Riyadh day of a timestamp; null when unknown
  function dayOf(v) {
    if (v == null || v === '') return null;
    var s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var d = v instanceof Date ? v : new Date(s);
    return isNaN(d) ? null : riyadhDay(d);
  }
  function utcOf(day) { var p = String(day).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  // whole days from `today` to `day` (negative = in the past)
  function dayDiff(day, today) {
    var a = dayOf(day), b = dayOf(today);
    if (!a || !b) return null;
    return Math.round((utcOf(a) - utcOf(b)) / 86400000);
  }
  function txOf(row) { return (row && (row.transactions || row.transaction)) || {}; }
  function isOpen(row) { return !!row && OPEN.indexOf(row.return_status) !== -1; }
  // ج8: shipping-line containers of sea transactions only (not air / land, not Ro-Ro, not LCL, not drafts / cancelled).
  // Shipper-owned containers have no field yet, so they cannot be excluded here.
  function isLineContainer(row) {
    var tx = txOf(row);
    return !!row && tx.mode === 'sea' && tx.cargo_unit_type !== 'roro' && row.container_type !== 'LCL' && tx.is_draft !== true && !tx.cancelled_at;
  }
  function isOverdue(row, ctx) {
    var n = isOpen(row) && row.return_deadline ? dayDiff(row.return_deadline, ctx.today) : null;
    return n != null && n < 0;
  }
  // out of the port: a gate-out time, a delivery time (save_movement sets delivered_at only) or an out state
  var OUT = ['gated_out', 'delivered'];
  function isOut(row) { return !!row && (!!row.gate_out_at || !!row.delivered_at || OUT.indexOf(row.operational_state) !== -1); }
  function outAt(row) { return (row && (row.gate_out_at || row.delivered_at)) || null; }
  // the empty_return_no_deadline alert rule, widened to every «out» container (not only those with gate_out_at)
  function isNoDeadline(row) {
    return !!row && row.return_status === 'pending' && isOut(row) && !row.return_deadline && !row.returned_at;
  }
  function lastTouch(row) {
    var a = Date.parse(txOf(row).status_changed_at || '') || 0, b = Date.parse(row.updated_at || '') || 0;
    return Math.max(a, b) || null;
  }
  // not updated: open, the transaction in the empty_return stage longer than that stage's aging rule (warning hours)
  function isStale(row, ctx) {
    if (!(ctx.staleHours > 0) || !isOpen(row) || txOf(row).operational_status !== 'empty_return') return false;
    var at = lastTouch(row);
    return at != null && (ctx.now - at) >= ctx.staleHours * 3600000;
  }
  function staleHoursOf(row, ctx) { var at = lastTouch(row); return at == null ? null : Math.floor((ctx.now - at) / 3600000); }
  function bucketOf(row, ctx) {
    if (isOverdue(row, ctx)) return 'overdue';
    if (isNoDeadline(row)) return 'no_deadline';
    if (isStale(row, ctx)) return 'stale';
    return null;
  }
  function supported(part, ctx) {
    if (part === 'overdue' || part === 'no_deadline') return true;
    if (part === 'stale') return ctx.staleHours > 0;
    return false;
  }
  function byNo(a, b) { return String(a.container_no || '').localeCompare(String(b.container_no || '')); }
  function partSort(part, ctx) {
    if (part === 'overdue') return function (a, b) { return String(a.return_deadline).localeCompare(String(b.return_deadline)) || byNo(a, b); };
    if (part === 'no_deadline') return function (a, b) { return String(outAt(a) || '').localeCompare(String(outAt(b) || '')) || byNo(a, b); };
    return function (a, b) { return (lastTouch(a) || 0) - (lastTouch(b) || 0) || byNo(a, b); };
  }
  // → [{ id, parts: [{ part, supported, rows }] }] in the owner's order; a container shows in its first matching part only
  function todayList(rows, ctx) {
    var by = {};
    (rows || []).forEach(function (r) { var b = bucketOf(r, ctx); if (b) (by[b] = by[b] || []).push(r); });
    return BUCKETS.map(function (b) {
      return { id: b.id, parts: b.parts.map(function (p) {
        var ok = supported(p, ctx);
        return { part: p, supported: ok, rows: ok ? (by[p] || []).slice().sort(partSort(p, ctx)) : [] };
      }) };
    });
  }
  // the line's free time: detention first, then demurrage (port storage is not the line's); void cases ignored; earliest
  function freeUntilOf(containerId, cases) {
    var best = null;
    ['detention', 'demurrage'].some(function (k) {
      (cases || []).forEach(function (c) {
        if (!c || c.container_id !== containerId || c.kind !== k || c.status === 'void' || !c.free_until) return;
        var d = dayOf(c.free_until);
        if (d && (!best || d < best)) best = d;
      });
      return !!best;
    });
    return best;
  }
  // the open extension request of a container: a sent one first, then the latest draft (as the alert query)
  function activeRx(containerId, items) {
    var list = (items || []).filter(function (r) {
      return r && (r.status === 'draft' || r.status === 'sent') && (r.container_ids || []).indexOf(containerId) !== -1;
    });
    list.sort(function (a, b) { return (b.status === 'sent') - (a.status === 'sent') || String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    return list[0] || null;
  }
  function pendingProof(row) {
    var p = ((row && row.empty_return_proofs) || []).filter(function (x) { return x && (x.status === 'pending_review' || x.status === 'unreadable'); });
    p.sort(function (a, b) { return String(a.created_at || '').localeCompare(String(b.created_at || '')); });
    return p[0] || null;
  }
  // { code, date, kind: 'due' (a deadline) | 'since' (an event that happened) | null, tone: 'danger' | 'warning' | 'success' | null }
  function nextStep(row, ctx) {
    var rs = row.return_status, rx = (ctx.rx || {})[row.id] || null, free = (ctx.free || {})[row.id] || null, proof;
    if (rs === 'waived') return { code: 'none', date: null, kind: null, tone: null };
    if (rs === 'returned_verified') return { code: 'done', date: row.returned_at || null, kind: 'since', tone: 'success' };
    if (rs === 'disputed') return { code: 'resolve_dispute', date: row.evidence_received_at || null, kind: 'since', tone: 'danger' };
    proof = pendingProof(row);
    if (rs === 'evidence_submitted' || proof) {
      return { code: 'approve_proof', date: (proof && proof.created_at) || row.evidence_received_at || null, kind: 'since', tone: 'warning' };
    }
    if (!isOut(row) && NOT_OUT.indexOf(row.operational_state) !== -1) {
      var fn = free ? dayDiff(free, ctx.today) : null;
      return { code: 'gate_out', date: free, kind: free ? 'due' : null, tone: fn != null && fn < 0 ? 'danger' : fn != null && ctx.leadDays != null && fn <= ctx.leadDays ? 'warning' : null };
    }
    if (!row.return_deadline) return { code: 'enter_deadline', date: outAt(row), kind: outAt(row) ? 'since' : null, tone: 'warning' };
    var n = dayDiff(row.return_deadline, ctx.today), late = n != null && n < 0;
    var soon = n != null && ctx.leadDays != null && n <= ctx.leadDays;
    if (rx && rx.status === 'draft') return { code: 'send_extension', date: rx.created_at || null, kind: 'since', tone: late ? 'danger' : 'warning' };
    if (rx && rx.status === 'sent') return { code: 'await_agent', date: rx.sent_at || rx.created_at || null, kind: 'since', tone: late ? 'danger' : 'warning' };
    if (late) return { code: 'return_or_extend', date: row.return_deadline, kind: 'due', tone: 'danger' };
    return { code: 'return_empty', date: row.return_deadline, kind: 'due', tone: soon ? 'warning' : null };
  }
  // the date in words: { key, n } — keys of the ops dictionary (digits 0-9 come from the numbers themselves)
  function dueWords(date, today, kind) {
    var n = dayDiff(date, today);
    if (n == null) return null;
    if (kind === 'since') return n >= 0 ? { key: 'creg_since_today', n: 0 } : n === -1 ? { key: 'yesterday', n: 1 } : { key: 'creg_since', n: -n };
    if (n < 0) return { key: 'overdue_by', n: -n };
    if (n === 0) return { key: 'due_today', n: 0 };
    if (n === 1) return { key: 'tomorrow', n: 1 };
    return { key: 'due_in', n: n };
  }
  function isDueSoon(row, ctx) {
    if (!isOpen(row) || !row.return_deadline || ctx.leadDays == null) return false;
    var n = dayDiff(row.return_deadline, ctx.today);
    return n != null && n >= 0 && n <= ctx.leadDays;
  }
  function tileOk(row, tile, ctx) {
    if (!tile) return true;
    if (tile === 'overdue') return isOverdue(row, ctx);
    if (tile === 'no_deadline') return isNoDeadline(row);
    if (tile === 'stale') return isStale(row, ctx);
    if (tile === 'due_soon') return isDueSoon(row, ctx);
    if (tile === 'proof') return isOpen(row) && (row.return_status === 'evidence_submitted' || !!pendingProof(row));
    if (tile === 'rx') return isOpen(row) && !!(ctx.rx || {})[row.id];
    return true;
  }
  function statusOk(row, s) {
    if (s === 'all') return true;
    if (s === 'closed') return CLOSED.indexOf(row.return_status) !== -1;
    return isOpen(row);
  }
  // the app's Arabic search normalisation (MarsaOps.ui.norm: hamza forms, taa marbuta, alif maqsura, diacritics)
  function norm(s) {
    var U = Ops.ui;
    if (U && typeof U.norm === 'function') return U.norm(s).replace(/\s+/g, ' ');
    return String(s == null ? '' : s).toLowerCase().replace(/[\u064B-\u0652\u0640]/g, '').replace(/[\u0623\u0625\u0622]/g, '\u0627')
      .replace(/\u0629/g, '\u0647').replace(/\u0649/g, '\u064A').replace(/\s+/g, ' ').trim();
  }
  function searchText(row) {
    var tx = txOf(row), cl = tx.clients || tx.client || {}, yard = row.parties || row.return_yard || {};
    var no = String(row.container_no || '');
    return [no, no.replace(/^([A-Z]{4})(\d)/, '$1 $2'), tx.ref, tx.bl_number, tx.house_bl_number, cl.name_ar, cl.name_en, row.return_location, yard.name_ar, yard.name_en].join(' ');
  }
  // F = { status: 'open' | 'closed' | 'all', tile, branch, q }
  // the branch filter alone (the today list and the tiles follow the chosen branch too)
  function scopeRows(rows, branch) {
    return branch ? (rows || []).filter(function (r) { return txOf(r).branch_id === branch; }) : (rows || []);
  }
  function filterRows(rows, F, ctx) {
    var q = norm(F.q || '').replace(/\s+/g, ''), qs = norm(F.q || '');
    return (rows || []).filter(function (r) {
      if (!statusOk(r, F.status || 'open') || !tileOk(r, F.tile, ctx)) return false;
      if (F.branch && txOf(r).branch_id !== F.branch) return false;
      if (!qs) return true;
      var hay = norm(searchText(r));
      return hay.indexOf(qs) !== -1 || hay.replace(/\s+/g, '').indexOf(q) !== -1;
    });
  }
  // bucket rank, then the deadline (unknown first), then the container number
  function sortRows(rows, ctx) {
    return (rows || []).slice().sort(function (a, b) {
      var ra = RANK[bucketOf(a, ctx)], rb = RANK[bucketOf(b, ctx)];
      ra = ra == null ? 9 : ra; rb = rb == null ? 9 : rb;
      if (ra !== rb) return ra - rb;
      var da = a.return_deadline || '', db = b.return_deadline || '';
      if (da !== db) return !da ? -1 : !db ? 1 : da.localeCompare(db);
      return byNo(a, b);
    });
  }
  function counts(rows, ctx) {
    var out = { open: 0, overdue: 0, no_deadline: 0, due_soon: 0, proof: 0, rx: 0, stale: 0 };
    (rows || []).forEach(function (r) {
      if (!isOpen(r)) return;
      out.open++;
      TILES.forEach(function (k) { if (tileOk(r, k, ctx)) out[k]++; });
    });
    return out;
  }
  function fmtCtr(c) { var s = String(c || '').toUpperCase().replace(/\s+/g, ''); return /^[A-Z]{4}\d{7}$/.test(s) ? s.slice(0, 4) + ' ' + s.slice(4) : String(c || ''); }
  // the ctx of a load: today (Riyadh day), now, the alert lead days, the stale hours, rx by container, free days by container
  function makeCtx(o) {
    o = o || {};
    var now = o.now != null ? o.now : Date.now();
    var ctx = { today: o.today || riyadhDay(now), now: now, leadDays: o.leadDays != null && !isNaN(+o.leadDays) ? +o.leadDays : null,
      staleHours: o.staleHours > 0 ? +o.staleHours : null, rx: {}, free: {} };
    (o.rows || []).forEach(function (r) {
      var x = activeRx(r.id, o.rxItems); if (x) ctx.rx[r.id] = x;
      var f = freeUntilOf(r.id, o.cases); if (f) ctx.free[r.id] = f;
    });
    return ctx;
  }

  /* ------------------------------------------------------------------
     View
     ------------------------------------------------------------------ */
  var F = { status: 'open', tile: '', branch: '', q: '' };
  var EXPORT_CAP = 10000;

  function render(root, api) {
    var U = Ops.ui;
    if (!U) {
      var D = window.MarsaOpsDict || {}, lg = (document.documentElement && document.documentElement.lang) === 'en' ? 'en' : 'ar';
      root.textContent = (D[lg] || {}).kit_missing || (D.ar || {}).kit_missing || 'MarsaOps.ui missing';
      return;
    }
    var el = U.el, t = U.t, sc = U.scope(root);
    var fin = U.can(api, 'finRead');
    var branches = (api && Array.isArray(api.branches) ? api.branches : []).filter(function (b) { return b && b.id; });
    var rows = [], ctx = makeCtx({}), meta = { total: 0, truncated: false, sideErr: [], sideCut: [] };
    if (F.branch && !branches.some(function (b) { return b.id === F.branch; })) F.branch = '';
    U.clear(root);
    root.classList.add('ops-view', 'ops-creg');
    root.appendChild(U.head(t('creg_title'), t('creg_sub')));
    root.appendChild(U.alertBox('info', t('creg_scope_note')));
    var today = el('div', { class: 'ops-creg-today-host' }), kpis = el('div', { class: 'adm-tiles ops-kpis', 'aria-live': 'polite' }),
      bar = el('div'), note = el('div', { class: 'ops-creg-notes' }), body = el('div'), exMsg = el('span', { class: 'ops-creg-exmsg', role: 'status', 'aria-live': 'polite' });
    root.appendChild(today); root.appendChild(kpis); root.appendChild(bar); root.appendChild(note); root.appendChild(body);

    function M() { return (api && api.MarsaApi) || window.MarsaApi || null; }
    function has(fn) { var m = M(); return !!(m && typeof m[fn] === 'function'); }
    function side(name, args) {
      if (!has(name)) return Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE' } });
      return U.call.apply(null, [api, name].concat(args || []));
    }
    // demurrage cases of the org (finance readers only): pages of 200 up to 1000
    function loadCases() {
      if (!fin || !has('listDemurrage')) return Promise.resolve({ data: [], error: null, skipped: true });
      var all = [];
      function page(off) {
        return U.call(api, 'listDemurrage', { limit: 200, offset: off }).then(function (r) {
          if (r.error) return { data: all, error: r.error };
          var got = U.rowsOf(r.data); all = all.concat(got);
          var total = r.data && r.data.total != null ? +r.data.total : all.length;
          if (got.length && all.length < total && all.length < 1000) return page(all.length);
          return { data: all, error: null, cut: all.length < total };
        });
      }
      return page(0);
    }
    function load() {
      U.loadingInto(body);
      U.clear(today); U.clear(kpis); U.clear(note);
      drawBar();
      if (!has('listContainersRegister')) {
        U.doneLoading(body);
        body.appendChild(U.alertBox('warning', t('api_missing', { fn: 'listContainersRegister' })));
        return Promise.resolve();
      }
      return Promise.all([
        U.call(api, 'listContainersRegister', { status: F.status }),
        side('getEmptyReturnRules'),
        side('getStatusAgingRules'),
        side('listReturnExtensions', [{ status: 'active', limit: 200 }]),
        loadCases()
      ]).then(function (res) {
        if (!sc.alive()) return;
        U.doneLoading(body);
        var main = res[0];
        if (main.error) { body.appendChild(U.errorState(api, main.error, load)); return; }
        var d = main.data || {};
        var got = U.rowsOf(d);
        meta.read = got.length;
        rows = got.filter(isLineContainer);
        meta.total = d.total != null ? +d.total : rows.length;
        meta.truncated = !!d.truncated;
        meta.sideErr = []; meta.sideCut = [];
        var rules = res[1].error ? null : ((res[1].data || {}).rules || {});
        var aging = res[2].error ? null : ((res[2].data || {}).rules || {});
        var er = aging && aging.empty_return;
        if (res[1].error) meta.sideErr.push('rules');
        if (res[2].error) meta.sideErr.push('aging');
        if (res[3].error) meta.sideErr.push('rx');
        if (res[4].error) meta.sideErr.push('free');
        var rxd = res[3].data, rxn = U.rowsOf(rxd).length;
        if (!res[3].error && rxd && rxd.total != null && +rxd.total > rxn) meta.sideCut.push('rx');
        if (!res[4].error && res[4].cut) meta.sideCut.push('free');
        ctx = makeCtx({ rows: rows, leadDays: rules ? rules.lead_days : null, staleHours: er && er.warning_hours,
          rxItems: res[3].error ? [] : U.rowsOf(res[3].data), cases: res[4].error ? [] : (res[4].data || []) });
        draw();
      });
    }
    // a tile filters the loaded rows; from «closed» it goes back to the open containers (a new read)
    function setTile(k) {
      F.tile = F.tile === k ? '' : k;
      if (F.status === 'closed') { F.status = 'open'; load(); } else draw();
    }
    function drawKpis() {
      U.clear(kpis);
      var c = counts(scopeRows(rows, F.branch), ctx);
      kpis.appendChild(U.kpi(t('creg_kpi_open'), c.open, 'neutral', { active: !F.tile && F.status === 'open', onClick: function () { F.tile = ''; if (F.status !== 'open') { F.status = 'open'; load(); } else draw(); } }));
      [['overdue', 'danger'], ['no_deadline', 'warning'], ['due_soon', 'warning'], ['proof', 'warning'], ['rx', 'neutral']].forEach(function (p) {
        if (p[0] === 'due_soon' && ctx.leadDays == null) return;
        kpis.appendChild(U.kpi(t('creg_kpi_' + p[0], { n: ctx.leadDays }), c[p[0]], p[1], { active: F.tile === p[0], onClick: function () { setTile(p[0]); } }));
      });
      if (ctx.staleHours) kpis.appendChild(U.kpi(t('creg_kpi_stale'), c.stale, 'warning', { active: F.tile === 'stale', onClick: function () { setTile('stale'); } }));
    }
    function branchName(id) {
      var b = branches.filter(function (x) { return x.id === id; })[0];
      return b ? ((U.lang() === 'en' && b.name_en) || b.name_ar || b.code || String(id).slice(0, 8)) : '';
    }
    function exportBtn() {
      var ready = has('logReportExport') && !!window.MarsaXlsx && !!window.MarsaExport;
      var b = U.btn(t('creg_export'), 'btn-secondary ops-creg-export', function () { doExport(b); }, { disabled: ready ? null : 'disabled', title: ready ? null : t('creg_export_na') });
      return b;
    }
    function drawBar() {
      U.clear(bar);
      var filters = [
        U.select('status', t('creg_f_status'), [['open', t('creg_status_open')], ['closed', t('creg_status_closed')], ['all', t('creg_status_all')]], F.status,
          function (v) { F.status = v; F.tile = ''; load(); })
      ];
      if (branches.length > 1) {
        filters.push(U.select('branch', t('creg_f_branch'), [['', t('creg_f_branch') + ': ' + t('all')]].concat(branches.map(function (b) { return [b.id, branchName(b.id)]; })),
          F.branch, function (v) { F.branch = v; draw(); }));
      }
      var acts = [exportBtn(), U.btn([U.icon('refresh')], 'btn-subtle btn-icon', load, { 'aria-label': t('refresh'), title: t('refresh') })];
      if (F.tile || F.branch || F.q || F.status !== 'open') acts.unshift(U.btn(t('clear_filters'), 'btn-subtle', function () { F = { status: 'open', tile: '', branch: '', q: '' }; load(); }));
      bar.appendChild(U.toolbar(U.searchBox(F.q, t('creg_search'), function (v) { F.q = v; draw(true); }), filters, acts, ''));
      bar.appendChild(exMsg);
    }
    function words(step) {
      if (!step || !step.date) return null;
      var w = dueWords(step.date, ctx.today, step.kind);
      return w ? t(w.key, { n: w.n }) : null;
    }
    function nextNode(row) {
      var s = nextStep(row, ctx), w = words(s);
      return el('span', { class: 'ops-creg-next' + (s.tone ? ' is-' + s.tone : '') }, [
        el('span', { class: 'cell-main', text: t('creg_next_' + s.code) }),
        s.date ? el('span', { class: 'cell-sub' }, [w ? w + ' · ' : '', U.fmtDate(s.date)]) : null
      ]);
    }
    function ctrNode(row) { return el('bdi', { dir: 'ltr', class: 'num ops-creg-mono', text: fmtCtr(row.container_no) }); }
    function clientName(row) { var cl = txOf(row).clients || txOf(row).client; return cl ? ((U.lang() === 'en' && cl.name_en) || cl.name_ar || cl.name_en || '') : ''; }
    function placeText(row) { var y = row.parties || row.return_yard; return (y && ((U.lang() === 'en' && y.name_en) || y.name_ar || y.name_en)) || row.return_location || ''; }
    function freeNode(row) {
      var f = ctx.free[row.id];
      var w = f && isOpen(row) ? dueWords(f, ctx.today, 'due') : null;
      if (f) return el('span', null, [el('span', { class: 'cell-main', text: U.fmtDate(f) }), w ? el('span', { class: 'cell-sub', text: t(w.key, { n: w.n }) }) : null]);
      return el('span', { class: 'ops-muted', title: fin ? t('creg_free_none') : t('creg_free_fin_only'), text: U.NONE });
    }
    // one wrapper per cell: on phones the cell is a two-column grid (the column name, then the value)
    function cell(label, kids, cls) {
      var c = U.td(el('div', { class: 'ops-creg-cell' }, kids == null || kids === '' ? U.NONE : kids), cls);
      c.setAttribute('data-label', label);
      return c;
    }
    function rowNode(row, H) {
      var tx = txOf(row);
      var kids = [
        cell(H.ctr, [ctrNode(row), row.container_type ? el('span', { class: 'cell-sub', text: t('creg_type_' + row.container_type) }) : null], 'is-nowrap'),
        cell(H.client, el('span', { class: 'cell-main', text: clientName(row) || U.NONE })),
        cell(H.tx, U.txLink(row), 'is-nowrap'),
        cell(H.bl, [tx.bl_number ? el('bdi', { dir: 'ltr', class: 'num ops-creg-mono', text: tx.bl_number }) : el('span', { text: U.NONE }),
          tx.house_bl_number ? el('span', { class: 'cell-sub' }, [t('creg_house') + ' ', el('bdi', { dir: 'ltr', class: 'num ops-creg-mono', text: tx.house_bl_number })]) : null]),
        cell(H.free, freeNode(row), 'is-nowrap'),
        cell(H.place, [el('span', { class: 'cell-main', text: placeText(row) || U.NONE }), row.return_deadline ? el('span', { class: 'cell-sub', text: t('creg_deadline', { d: U.fmtDate(row.return_deadline) }) }) : null]),
        cell(H.status, [U.pill(RS_TONE[row.return_status] || 'neutral', t('creg_rs_' + row.return_status)),
          row.operational_state ? el('span', { class: 'cell-sub', text: t('creg_cs_' + row.operational_state) }) : null]),
        cell(H.next, nextNode(row))
      ];
      if (H.branch) kids.push(cell(H.branch, branchName(tx.branch_id) || U.NONE));
      var b = bucketOf(row, ctx);
      return el('tr', { 'data-id': row.id, 'data-bucket': b || null, class: b === 'overdue' ? 'is-late' : null }, kids);
    }
    function heads() {
      var H = { ctr: t('creg_col_container'), client: t('creg_col_client'), tx: t('creg_col_tx'), bl: t('creg_col_bl'), free: t('creg_col_free'),
        place: t('creg_col_place'), status: t('creg_col_status'), next: t('creg_col_next'), branch: branches.length > 1 ? t('creg_col_branch') : null };
      return H;
    }
    function todayCard() {
      var list = todayList(scopeRows(rows, F.branch), ctx), any = false;
      var secs = list.map(function (b) {
        var n = b.parts.reduce(function (s, p) { return s + p.rows.length; }, 0);
        if (n) any = true;
        return el('section', { class: 'ops-creg-bucket', 'data-bucket': b.id }, [
          el('h4', { class: 'ops-creg-bucket-title' }, [el('span', { text: t('creg_' + b.id) }), el('span', { class: 'badge badge-' + (n ? (b.id === 'b1' ? 'danger' : 'warning') : 'muted') + ' num', text: String(n) })]),
          el('div', { class: 'ops-creg-parts' }, b.parts.map(function (p) {
            if (!p.supported) {
              return el('p', { class: 'ops-creg-na', 'data-part': p.part }, [el('span', { class: 'ops-creg-part', text: t('creg_part_' + p.part) }), ' — ',
                el('span', { text: t('creg_na') + ' — ' + t('creg_na_' + p.part) })]);
            }
            return el('div', { class: 'ops-creg-part-box', 'data-part': p.part }, [
              el('p', { class: 'ops-creg-part' }, [t('creg_part_' + p.part) + ' ', el('span', { class: 'num', text: '(' + p.rows.length + ')' })]),
              p.rows.length ? el('ul', { class: 'ops-creg-list' }, p.rows.map(function (r) {
                return el('li', { class: 'ops-creg-item', 'data-id': r.id }, [ctrNode(r), el('span', { class: 'ops-creg-client', text: clientName(r) || U.NONE }), U.txLink(r),
                  part2(p.part, r), nextNode(r)]);
              })) : el('p', { class: 'ops-muted', text: t('creg_part_empty') })
            ]);
          }))
        ]);
      });
      return U.card(t('creg_today'), [any ? null : el('p', { class: 'ops-creg-today-empty', text: t('creg_today_empty') })].concat(secs), null, { cls: 'ops-creg-today' });
    }
    function part2(part, r) {
      if (part === 'overdue') return el('span', { class: 'ops-creg-why is-danger', text: t('overdue_by', { n: -dayDiff(r.return_deadline, ctx.today) }) });
      if (part === 'no_deadline') return el('span', { class: 'ops-creg-why is-warning', text: outAt(r) ? t('creg_why_no_deadline', { d: U.fmtDate(outAt(r)) }) : t('creg_why_no_deadline_nd') });
      if (part === 'stale') return el('span', { class: 'ops-creg-why is-warning', text: t('creg_why_stale', { n: staleHoursOf(r, ctx) }) });
      return null;
    }
    function shown() { return sortRows(filterRows(rows, F, ctx), ctx); }
    function draw(fromSearch) {
      if (!sc.alive()) return;
      var list = shown();
      if (!fromSearch) drawBar();
      U.clear(body); U.clear(today); U.clear(note); U.clear(kpis);
      if (!rows.length) {
        if (F.status === 'open') body.appendChild(U.card(null, U.emptyState('inbox', t('creg_empty_title'), t('creg_empty_text'))));
        else body.appendChild(U.card(null, U.emptyState('inbox', null, t('creg_empty_closed'), null, true)));
        return;
      }
      if (F.status !== 'closed') today.appendChild(todayCard());
      drawKpis();
      if (meta.truncated) note.appendChild(U.alertBox('warning', t('creg_truncated', { n: meta.read })));
      if (meta.sideErr.length) note.appendChild(U.alertBox('warning', t('creg_side_failed')));
      if (meta.sideCut.length) note.appendChild(U.alertBox('warning', t('creg_side_cut')));
      var cnt = bar.querySelector('.toolbar-count');
      if (cnt) cnt.textContent = t('shown_of', { n: list.length, total: rows.length });
      if (!list.length) { body.appendChild(U.card(null, U.emptyState('search', null, t('no_match'), null, true))); return; }
      var H = heads();
      var hs = [H.ctr, H.client, H.tx, H.bl, H.free, H.place, H.status, H.next].concat(H.branch ? [H.branch] : []);
      body.appendChild(U.table(hs, list.map(function (r) { return rowNode(r, H); }), { caption: t('creg_title') }));
    }
    // audit first (report 'containers' with its own filter keys only), then the file from the rows on screen
    function doExport(b) {
      var list = shown();
      exMsg.className = 'ops-creg-exmsg';
      if (!list.length) { exMsg.textContent = t('creg_export_none'); return Promise.resolve({ ok: false }); }
      if (list.length > EXPORT_CAP) { exMsg.textContent = t('creg_export_too_many'); return Promise.resolve({ ok: false }); }
      var filters = { return_status: F.status === 'closed' ? CLOSED.slice() : F.status === 'all' ? OPEN.concat(CLOSED) : OPEN.slice() };
      if (F.branch) filters.branch_id = F.branch;
      if (F.tile === 'overdue') filters.overdue = true;
      var qn = String(F.q || '').toUpperCase().replace(/\s+/g, '');
      if (/^[A-Z]{1,4}\d{0,7}$|^\d{3,7}$/.test(qn)) filters.container_no = qn;
      b.disabled = true; exMsg.textContent = t('creg_export_running');
      return U.call(api, 'logReportExport', { report: 'containers', format: 'xlsx', filters: filters, row_count: list.length }).then(function (a) {
        b.disabled = false;
        if (a.error) { exMsg.textContent = t('creg_export_audit_failed'); exMsg.className = 'ops-creg-exmsg is-error'; return { ok: false, error: a.error }; }
        var H = heads(), when = new Date();
        var cols = [{ key: 'container_no', label: H.ctr, type: 'text' }, { key: 'container_type', label: t('creg_x_type'), type: 'text' },
          { key: 'client', label: H.client, type: 'text' }, { key: 'ref', label: H.tx, type: 'text' }, { key: 'bl_number', label: H.bl, type: 'text' },
          { key: 'house_bl_number', label: t('creg_x_house'), type: 'text' }, { key: 'free_until', label: H.free, type: 'date' },
          { key: 'place', label: H.place, type: 'text' }, { key: 'return_deadline', label: t('creg_x_deadline'), type: 'date' },
          { key: 'return_status', label: H.status, type: 'text' }, { key: 'state', label: t('creg_x_state'), type: 'text' },
          { key: 'next', label: H.next, type: 'text' }, { key: 'next_date', label: t('creg_x_next_date'), type: 'date' }, { key: 'bucket', label: t('creg_x_bucket'), type: 'text' }]
          .concat(H.branch ? [{ key: 'branch', label: H.branch, type: 'text' }] : []);
        var data = list.map(function (r) {
          var tx = txOf(r), s = nextStep(r, ctx), bk = bucketOf(r, ctx);
          return { container_no: fmtCtr(r.container_no), container_type: r.container_type ? t('creg_type_' + r.container_type) : '', client: clientName(r), ref: tx.ref || '',
            bl_number: tx.bl_number || '', house_bl_number: tx.house_bl_number || '', free_until: ctx.free[r.id] || null, place: placeText(r),
            return_deadline: r.return_deadline || null, return_status: t('creg_rs_' + r.return_status), state: r.operational_state ? t('creg_cs_' + r.operational_state) : '',
            next: t('creg_next_' + s.code), next_date: s.date ? dayOf(s.date) : null, bucket: bk ? t('creg_part_' + bk) : '', branch: branchName(tx.branch_id) };
        });
        var crit = [[t('creg_x_report'), t('creg_title')], [t('creg_f_status'), t('creg_status_' + F.status)], [t('creg_x_rows'), String(data.length)]];
        if (F.tile) crit.push([t('creg_x_tile'), t('creg_kpi_' + F.tile, { n: ctx.leadDays })]);
        if (F.branch) crit.push([t('creg_f_branch'), branchName(F.branch)]);
        if (F.q) crit.push([t('creg_search'), F.q]);
        try {
          var E = window.MarsaExport;
          var blob = window.MarsaXlsx.blob({ title: t('creg_title'), generatedAt: when.toISOString(), meta: crit,
            sheets: [{ name: t('creg_title'), rtl: U.lang() !== 'en', columns: cols, rows: data }] });
          E.download(blob, E.fileName('containers_register', 'xlsx', when));
        } catch (e) { exMsg.textContent = t('creg_export_failed'); exMsg.className = 'ops-creg-exmsg is-error'; return { ok: false }; }
        exMsg.textContent = t('creg_export_done', { n: data.length });
        return { ok: true, rows: data.length, filters: filters };
      });
    }
    return load();
  }
  var RS_TONE = { pending: 'neutral', evidence_submitted: 'warning', disputed: 'danger', returned_verified: 'success', waived: 'neutral' };

  Ops.views.containers_register = {
    allow: 'staff', titleKey: 'ops.nav_containers_register', icon: 'container',
    render: function (root, api) { return render(root, api); },
    _reset: function () { F = { status: 'open', tile: '', branch: '', q: '' }; },
    _pure: {
      OPEN: OPEN, CLOSED: CLOSED, BUCKETS: BUCKETS, dayOf: dayOf, dayDiff: dayDiff, isLineContainer: isLineContainer, isOpen: isOpen,
      isOverdue: isOverdue, isNoDeadline: isNoDeadline, isOut: isOut, riyadhDay: riyadhDay, scopeRows: scopeRows, isStale: isStale, bucketOf: bucketOf, supported: supported, todayList: todayList,
      freeUntilOf: freeUntilOf, activeRx: activeRx, pendingProof: pendingProof, nextStep: nextStep, dueWords: dueWords, tileOk: tileOk,
      filterRows: filterRows, sortRows: sortRows, counts: counts, fmtCtr: fmtCtr, makeCtx: makeCtx, norm: norm
    }
  };
})();
