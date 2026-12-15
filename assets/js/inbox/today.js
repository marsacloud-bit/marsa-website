/* ==========================================================================
   مرسى | MARSA — phase 8 «الوارد اليوم» (#inbox_today, MarsaOps.views.inbox_today) + the inbox intake bar
   --------------------------------------------------------------------------
   Owner spec: docs/owner/new-tx-flow-redesign-2026-12-01.md ج5 (step 1 of «ترتيب التنفيذ»: the manual intake into the
   SAME inbox); migration 20261221000100_tx_inbox_intake.sql (inbox_* RPCs through MarsaApi.inbox*, assets/js/supa.js).

   * The intake (window.MarsaInboxIntake, assets/js/inbox/intake.js): «إضافة مستندات» (files, a folder, the camera),
     drag and drop of many files or a folder, paste of an image / a file. The files go to window.MarsaInboxQueue
     (assets/js/inbox/inbox-queue.js): hash → register → upload → mark stored BEFORE anything is read (files are never
     lost; a failed upload stays in «الملفات المضافة الآن» with «أعد المحاولة»; a refused file is listed with its reason).
     The same bytes twice (any way, any source) are recognised by the server: «مكرر» / «موجود في معاملة», never read again.
   * Shared files («مشاركة من الجوال», sw.js + share-stash.js): #inbox_today/shared, or any stash entry, shows «ملفات من
     المشاركة: N» with «حفظ في الوارد» / «تجاهل»: nothing is saved without the signed-in person's click (the stash has
     no owner: it may hold another person's share). Saved with via 'share'; each file leaves the stash once stored (or
     recognised / refused for good), so a retry never registers its siblings again; files the worker could not keep
     (> 25 MB, empty, past the 50th) are listed with their reason.
   * The reading runs while this page is open (MarsaInboxQueue.run; the day's quota / the budget pause it, in words).
   * One row per document: the file name, its source («يدوي — <who>» / «إيميل» / «واتساب» + how it came in), the kind (a
     word; staff may change it), the key numbers (B/L, containers, declaration, importer no.) LTR monospace digits 0-9,
     the suggested transaction and why («بالحاوية …» / «بالبوليصة …» / «بالبيان …» / «برقم المستورد … — تأكد») or
     «معاملة جديدة؟», and a status word + colour (never colour alone).
   * NOTHING is written to a transaction before the staff click «تأكيد» (CLAUDE.md rule 16): one inboxConfirm call with
     the version read (MRS_INBOX_STALE → the list is read again). «تغيير المعاملة» (the global search), «معاملة جديدة»
     (selected B/L / invoice / packing list → a new-transaction draft batch, opened in «قراءة المستندات»), «حفظ كمرفق
     فقط», «إخفاء» (with a reason; hide, never delete), «إعادة القراءة», «عرض الملف».
   * After the confirmation the existing writers update the transaction (documents, the doc batch, the declaration, the
     appointment); the row shows the follow-up link.
   * «إيميل المعاملات» (migration 20261222000100): e-mail rows (source 'email', via 'mailbox') carry the badge, the sender /
     subject / received time of item.meta.mail (dates LTR mono), «لم يُتحقق من هوية المرسل» unless meta.mail.dmarc is
     'pass', and «أُضيف بواسطة: إيميل المعاملات» when no person added them; the chip «من الإيميل» (source 'email'); the
     held mail, the files not added and the mailbox card come from assets/js/inbox/mailbox.js (MarsaOps.inboxMailbox),
     mounted AFTER the upload area (owner message 2026-12-12 (3): upload first). The reading queue (inbox-queue.js / inbox_claim) reads e-mail rows like any other.
   Every name, number and value is DATA: textContent / createElement only (MarsaOps.ui). Strings: 'inbx.<k>'
   (assets/i18n/inbx.js). ES5.

   Also: MarsaOps.inboxIntake.mount(container, api, dropTarget) — the «إضافة مستندات» / «الوارد اليوم (N)» bar of the
   G6b inbox (assets/js/msg/inbox.js): files dropped / pasted / picked there are handed to this view and saved here.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var FILTERS = ['today', 'pending', 'confirmed', 'duplicate', 'known', 'hidden'];
  // owner decision 2026-12-15: 3 filters in sight, the rest under «المزيد» (the same values and RPC filters)
  var MORE_FILTERS = { duplicate: 1, known: 1, hidden: 1 };
  var SOURCES = ['manual', 'email', 'whatsapp'];
  var VIAS = ['picker', 'camera', 'drop', 'folder', 'paste', 'share', 'forward'];
  // the kinds staff may set (app.document_kinds() subset of the inbox); the words are inbx.kind_<k>
  var KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment', 'fee_invoice',
    'delivery_order', 'empty_return_receipt', 'other'];
  // «معاملة جديدة» is offered when the server says so (item.can_new_tx: the setting inbox_new_tx_kinds + a free reading)
  var DISPLAYS = ['ready', 'check', 'choose', 'new_tx', 'reading', 'awaiting_tx', 'failed', 'not_stored', 'duplicate', 'known', 'confirmed', 'hidden'];
  var TONE = { ready: 'success', confirmed: 'success', check: 'warning', choose: 'warning', new_tx: 'warning', not_stored: 'warning',
    reading: 'info', awaiting_tx: 'info', failed: 'danger', duplicate: 'neutral', known: 'neutral', hidden: 'neutral' };
  var EDIT_KIND = { ready: 1, check: 1, choose: 1, new_tx: 1, failed: 1 };
  var FOLLOW = ['doc_batch_review', 'decl_review', 'appt_review', 'fee_read', 'reading_elsewhere', 'none'];
  var UP_DONE = { stored: 1, duplicate: 1, known: 1, rejected: 1 };
  var BRANCH_KEY = 'marsa_inbox_branch';

  var ST = { filter: 'today', source: '', mine: false };
  var MAIL_ON = false;      // «إيميل المعاملات» is on (told by mailbox.js): the «من الإيميل» chip shows only then (or with e-mail rows)
  var CHOSEN = {};          // item id → {id, ref} picked by staff (a candidate or the search)
  var SEL = {};             // item id → true (selected for «معاملة جديدة»)
  var UP = { rows: [], batch: 0, last: 0 };   // «الملفات المضافة الآن» of this session
  var HANDOFF = null;       // {entries, via} dropped / picked on #inbox, saved here
  var PENDING = [];         // [{entries, via}] waiting for the branch to be chosen (never thrown away)
  var SHARE_BUSY = false;

  function U() { return Ops.ui || null; }
  function T(k, vars) {
    var I = window.MarsaI18n, key = 'inbx.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function has(k) { return T(k) !== k; }
  function num(v) { var n = +v; return isFinite(n) ? n : 0; }
  function digits(n) { return String(Math.round(num(n))); }
  function Q() { return window.MarsaInboxQueue || null; }
  function Intake() { return window.MarsaInboxIntake || null; }
  function list(a) { return Array.isArray(a) ? a : []; }

  /* ------------------------------------------------------------------ pure helpers (tested) */
  // the status word of a row (never colour alone); known: «موجود في المعاملة» when the transaction is visible
  function statusWord(it) {
    var d = it && it.display;
    if (d === 'known' && !(it.known && it.known.visible)) return T('st_known_other');
    return DISPLAYS.indexOf(d) !== -1 ? T('st_' + d) : String(d || '');
  }
  function tone(d) { return TONE[d] || 'neutral'; }
  function kindWord(k) { return k && has('kind_' + k) ? T('kind_' + k) : T('kind_none'); }
  function matchWord(m) { return m && has('by_' + m) ? T('by_' + m) : ''; }
  function followWord(f) { return f && FOLLOW.indexOf(f) !== -1 ? T('fu_' + f) : ''; }
  // where a follow-up is done: the shipping documents in «قراءة المستندات», the rest on the transaction page
  function followHref(f, txId) {
    if (!txId || !f || f === 'none') return null;
    if (f === 'doc_batch_review') return 'ocr.html#tx=' + encodeURIComponent(String(txId));
    return '#txv/' + txId;
  }
  // owner decision 2026-12-14: a doc batch that is not yet a transaction opens the new running-transaction screen (resume mode)
  function newTxHref(batchId) { return '#tx_new/' + encodeURIComponent(String(batchId || '')); }
  function sourceWord(it) {
    var s = it && it.source;
    if (s === 'manual') return it.created_by_name ? T('src_manual', { name: it.created_by_name }) : T('src_manual_plain');
    // the transactions mailbox: created_by is the mailbox (no person), so «أُضيف بواسطة: إيميل المعاملات»
    if (s === 'email' && it.via === 'mailbox') return T('mail_added_by', { name: it.created_by_name || T('mail_badge') });
    return SOURCES.indexOf(s) !== -1 ? T('src_' + s) : String(s || '');
  }
  function viaWord(v) { return VIAS.indexOf(v) !== -1 ? T('via_' + v) : ''; }
  // ISO 6346 shape: 'ABCU1234567' → 'ABCU 1234567' (the stored comparison form has no space)
  function fmtCtr(c) { var s = String(c || '').toUpperCase().replace(/\s+/g, ''); return /^[A-Z]{4}\d{7}$/.test(s) ? s.slice(0, 4) + ' ' + s.slice(4) : String(c || ''); }
  // the transaction a click «تأكيد» saves to: the staff choice, else the single visible suggestion; null = nothing to confirm
  // the kinds whose «تأكيد» also approves something on the transaction: their own button label / note ('confirm' + suffix)
  var CONFIRM_KIND = { customs_declaration: '_decl', appointment: '_appt' };
  function targetOf(it, chosen) {
    if (chosen && chosen.id) return { id: chosen.id, ref: chosen.ref || null, by: 'staff' };
    var s = it && it.suggestion;
    if (s && s.transaction_id && (it.display === 'ready' || it.display === 'check')) return { id: s.transaction_id, ref: s.ref || null, by: s.match_by || null };
    return null;
  }
  // the inbox_list filter of a chip (+ the source / mine choices)
  function filterOf(st) {
    st = st || ST;
    var f = { limit: 200 };
    if (st.filter === 'pending') f.pending = true;
    else if (st.filter !== 'today' && FILTERS.indexOf(st.filter) !== -1) f.state = st.filter;
    if (st.source && SOURCES.indexOf(st.source) !== -1) f.source = st.source;
    if (st.mine) f.mine = true;
    return f;
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  // today in Riyadh (YYYY-MM-DD), the day the server counts «اليوم» by
  function riyadhDay(now) {
    var d = now instanceof Date ? now : new Date();
    try {
      var p = {};
      new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d)
        .forEach(function (x) { p[x.type] = x.value; });
      if (p.year && p.month && p.day) return p.year + '-' + p.month + '-' + p.day;
    } catch (e) { /* fall through */ }
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  }
  // 'YYYY-MM-DD' → the Umm al-Qura date 'YYYY/MM/DD' (digits 0-9), '' when unknown
  function hijriDay(day) {
    var m = DAY_RE.test(day || '') ? String(day).split('-') : null;
    if (!m || typeof Intl === 'undefined') return '';
    try {
      var o = {};
      new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(Date.UTC(+m[0], +m[1] - 1, +m[2], 12))).forEach(function (p) { o[p.type] = p.value; });
      var y = String(o.year || '').replace(/\D/g, ''), mo = String(o.month || '').replace(/\D/g, ''), dd = String(o.day || '').replace(/\D/g, '');
      if (!y || !mo || !dd || +y < 1300) return '';
      return y + '/' + (mo.length < 2 ? '0' + mo : mo) + '/' + (dd.length < 2 ? '0' + dd : dd);
    } catch (e) { return ''; }
  }
  // the head line: the Gregorian day DD/MM/YYYY and the Hijri day together
  function dateLine(day) {
    if (!DAY_RE.test(day || '')) return '';
    var p = day.split('-'), h = hijriDay(day);
    var g = p[2] + '/' + p[1] + '/' + p[0];
    return h ? T('date_line', { g: g, h: h }) : g;
  }
  // an e-mail time (ISO) → 'DD/MM/YYYY HH:MM' in Asia/Riyadh, digits 0-9; '' when unknown
  function mailWhen(iso) {
    var d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '';
    try {
      var p = {};
      new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
      if (p.year && p.month && p.day && p.hour && p.minute) return p.day + '/' + p.month + '/' + p.year + ' ' + p.hour + ':' + p.minute;
    } catch (e) { /* fall through */ }
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
  // the mail facts of an e-mail row (meta.mail of the transactions mailbox), null otherwise
  function mailOf(it) {
    var m = it && it.meta && it.meta.mail;
    return it && it.source === 'email' && m && typeof m === 'object' ? m : null;
  }
  // the words of the writers' results (unknown pairs are left out)
  function resultWords(results) {
    return list(results).map(function (r) { var k = 'res_' + (r && r.writer) + '_' + (r && r.status); return has(k) ? T(k) : null; })
      .filter(Boolean);
  }
  function upSummary(rows) {
    var c = { total: rows.length, stored: 0, dup: 0, known: 0, refused: 0, failed: 0 };
    rows.forEach(function (r) {
      if (r.status === 'stored') c.stored++; else if (r.status === 'duplicate') c.dup++; else if (r.status === 'known') c.known++;
      else if (r.status === 'rejected') c.refused++; else if (r.status === 'failed') c.failed++;
    });
    var rest = c.dup || c.known || c.refused || c.failed
      ? T('up_sum_rest', { dup: digits(c.dup), known: digits(c.known), refused: digits(c.refused), failed: digits(c.failed) }) : '';
    return T('up_sum', { stored: digits(c.stored), total: digits(c.total), rest: rest });
  }
  // the branches where the caller may add documents (the server resolves a single branch itself)
  function triageBranches(api) {
    return list(api && api.branches).filter(function (b) {
      if (!b || !b.id || b.is_active === false) return false;
      try { return !!(api && typeof api.can === 'function' && api.can('msgTriage', b.id)); } catch (e) { return false; }
    });
  }
  function canTriage(api) { try { return !!(api && typeof api.can === 'function' && api.can('msgTriage')); } catch (e) { return false; } }
  function savedBranch(branches) {
    var v = null;
    try { v = window.localStorage ? window.localStorage.getItem(BRANCH_KEY) : null; } catch (e) { v = null; }
    return branches.some(function (b) { return b.id === v; }) ? v : null;
  }
  function branchName(b) { var I = window.MarsaI18n, en = I && typeof I.lang === 'function' && I.lang() === 'en'; return (en && b.name_en) || b.name_ar || b.code || String(b.id).slice(0, 8); }
  function errCodeOf(e) { var u = U(); return u ? u.errCode(e) : (e && e.code) || null; }
  function errText(api, e) {
    var c = errCodeOf(e);
    if (c && has('err_' + c)) return T('err_' + c);
    var u = U();
    return u ? u.errMsg(e, api) : String((e && e.message) || e || '');
  }
  function emitChange() {
    try {
      var ev = typeof CustomEvent === 'function' ? new CustomEvent('marsa:inboxchange') : { type: 'marsa:inboxchange' };
      if (typeof window.dispatchEvent === 'function') window.dispatchEvent(ev);
    } catch (e) { /* the badge refreshes with its poll */ }
  }

  /* ------------------------------------------------------------------ the intake (shared with #inbox) */
  function intakeBox(api, onEntries, branches, branchState) {
    var u = U(), el = u.el;
    var box = el('section', { class: 'inbx-intake', 'aria-label': T('add_docs') });
    var zone = el('div', { class: 'inbx-drop', tabindex: '0' });
    var acts = el('div', { class: 'inbx-drop-acts' });
    zone.appendChild(el('p', { class: 'inbx-drop-title', text: T('drop_title') }));
    zone.appendChild(el('p', { class: 'inbx-drop-hint text-sm text-muted', text: T('drop_hint') }));
    zone.appendChild(acts);
    if (branches.length > 1) {
      var sel = el('select', { class: 'form-control is-sm inbx-branch', name: 'branch_id', 'aria-label': T('branch_label') },
        [el('option', { value: '', text: T('branch_pick') })].concat(branches.map(function (b) { return el('option', { value: b.id, text: branchName(b) }); })));
      sel.value = branchState.id || '';
      sel.addEventListener('change', function () {
        branchState.id = sel.value || null;
        try { if (window.localStorage) window.localStorage.setItem(BRANCH_KEY, sel.value || ''); } catch (e) { /* this device only */ }
        if (typeof branchState.onChange === 'function') branchState.onChange();
      });
      box.appendChild(el('label', { class: 'inbx-branch-row' }, [el('span', { class: 'text-sm text-muted', text: T('branch_label') }), sel]));
    }
    box.appendChild(zone);
    var I = Intake();
    var h = I ? I.attach(box, { dropTarget: zone, onEntries: onEntries }) : null;
    acts.appendChild(u.btn(T('pick_files'), 'btn-primary inbx-pick-files', function () { if (h) h.pickFiles(); }));
    acts.appendChild(u.btn(T('pick_folder'), 'btn-secondary inbx-pick-folder', function () { if (h) h.pickFolder(); }));
    acts.appendChild(u.btn(T('pick_camera'), 'btn-secondary inbx-pick-camera', function () { if (h) h.pickCamera(); }));
    zone.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && h) { e.preventDefault(); h.pickFiles(); } });
    box._intake = h;
    return box;
  }

  // «إضافة مستندات» / «الوارد اليوم (N)» for the G6b inbox head: files are handed to #inbox_today and saved there
  function mount(container, api, dropTarget) {
    var u = U();
    if (!u || !container) return null;
    var el = u.el;
    var bar = el('div', { class: 'inbx-bar', 'data-inbx': 'bar' });
    var link = el('a', { class: 'btn btn-sm btn-secondary inbx-today-link', href: '#inbox_today', text: T('today_link_plain') });
    var handle = null;
    if (canTriage(api) && Intake()) {
      handle = Intake().attach(bar, { dropTarget: dropTarget || null, onEntries: function (entries, via) {
        HANDOFF = { entries: entries, via: via };
        u.go(api, '#inbox_today');
      } });
      bar.appendChild(u.btn(T('add_docs'), 'btn-sm btn-primary inbx-add', function () { handle.pickFiles(); }));
    }
    bar.appendChild(link);
    container.appendChild(bar);
    u.call(api, 'inboxCounts', api && api.orgId).then(function (r) {
      var n = r && !r.error && r.data ? r.data.pending : null;
      if (n != null) link.textContent = T('today_link', { n: digits(n) });
    });
    return { bar: bar, intake: handle };
  }

  /* ------------------------------------------------------------------ the view */
  function render(root, api, param) {
    var u = U();
    if (!u) { root.textContent = ''; return null; }
    var el = u.el, sc = u.scope(root);
    u.clear(root);
    root.classList.add('ops-view', 'inbx-view');
    var orgId = api && api.orgId;
    var triage = canTriage(api);
    var branches = triage ? triageBranches(api) : [];
    var branchState = { id: branches.length === 1 ? branches[0].id : savedBranch(branches) };
    var items = [], counts = null, day = null;
    MAIL_ON = false;        // told again by mailbox.js for this org

    var addBtn = triage ? u.btn(T('add_docs'), 'btn-primary inbx-add', function () { var h = intake && intake._intake; if (h) h.pickFiles(); }) : null;
    // owner decision 2026-12-15: no explanation paragraph under the title — a small «؟» opens it (hidden by default)
    var help = el('div', { class: 'inbx-help text-sm text-muted', id: 'inbx-help', hidden: true }, [
      el('p', { text: T('sub') }), el('p', { text: T('drop_hint_full') }),
      el('ul', { class: 'inbx-help-list' }, [el('li', { text: T('help_dup') }), el('li', { text: T('help_known') }), el('li', { text: T('help_saved') })])]);
    var helpBtn = el('button', { type: 'button', class: 'btn btn-sm btn-ghost inbx-help-btn', 'aria-expanded': 'false', 'aria-controls': 'inbx-help',
      'aria-label': T('help_btn'), title: T('help_btn'), text: T('help_icon') });
    helpBtn.addEventListener('click', function () {
      help.hidden = !help.hidden;
      helpBtn.setAttribute('aria-expanded', String(!help.hidden));
    });
    var head = u.head(T('title'), null, addBtn ? [helpBtn, addBtn] : [helpBtn]);
    var dateP = el('p', { class: 'inbx-date text-sm text-muted', text: dateLine(riyadhDay()) });
    head.querySelector('.ops-head-main').appendChild(dateP);
    var notes = el('div', { class: 'inbx-notes', 'aria-live': 'polite' });
    var mailHost = Ops.inboxMailbox ? el('div', { class: 'inbx-mail-host' }) : null;
    var intake = triage ? intakeBox(api, function (entries, via) { ingest(entries, via); }, branches, branchState) : null;
    var upBox = el('section', { class: 'inbx-up', 'aria-live': 'polite' });
    var tiles = el('div', { class: 'adm-tiles ops-kpis inbx-kpis' });
    var bar = el('div', { class: 'inbx-filters' });
    var selBar = el('div', { class: 'inbx-selbar' });
    var body = el('div', { class: 'inbx-list-body' });
    // owner message 2026-12-12 (3): the upload place is the first thing staff see — «إيميل المعاملات» comes after it
    // (mailbox.js shows only a small «… (متوقف) — الإعدادات» link while the mailbox is not on)
    [head, help, notes, intake, upBox, mailHost, tiles, bar, selBar, body].forEach(function (n) { if (n) root.appendChild(n); });
    if (!triage) notes.appendChild(u.alertBox('info', T('no_intake_role')));
    branchState.onChange = function () {
      if (!branchState.id || !PENDING.length) return;
      var waiting = PENDING; PENDING = [];
      UP.rows = UP.rows.filter(function (r) { return r.status !== 'wait_branch'; });
      drawUp();
      waiting.forEach(function (p) { ingest(p.entries, p.via); });
    };

    /* ---------------- the files added now */
    // a row of «الملفات المضافة الآن» of one intake batch (b), keyed by the queue's client key
    function upsert(r, b) {
      if (!r) return;
      b = b || UP.batch;
      var key = b + ':' + (r.client_key || r.name);
      var row = null;
      UP.rows.forEach(function (x) { if (x.key === key) row = x; });
      if (!row) { row = { key: key, batch: b }; UP.rows.unshift(row); }
      Object.keys(r).forEach(function (k) { row[k] = r[k]; });
      if (UP.rows.length > 300) UP.rows.length = 300;
      if (sc.alive()) drawUp();
    }
    function drawUp() {
      u.clear(upBox);
      if (!UP.rows.length) return;
      var lis = UP.rows.map(function (r) {
        var st = r.status || 'waiting';
        var word = has('up_' + st) ? T('up_' + st) : st;
        var why = r.reason && has('refuse_' + r.reason) ? T('refuse_' + r.reason) : (r.status === 'failed' && r.reason ? errText(api, { code: r.reason }) : null);
        var retryB = st === 'failed' && r.batch === UP.last && Q() ? u.btn(T('up_retry'), 'btn-sm btn-ghost inbx-up-retry', function () {
          retryB.disabled = true;
          Promise.resolve(Q().retry(r.client_key, { orgId: orgId })).then(function (x) {
            if (x) { upsert(x, r.batch); if (UP_DONE[x.status]) stashDone([x]); }
            load();
          });
        }) : null;
        return el('li', { class: 'inbx-up-row is-' + st, 'data-up': st }, [
          el('bdi', { class: 'inbx-up-name', dir: 'auto', text: r.name || '' }),
          el('span', { class: 'inbx-up-st', text: word + (why ? ' — ' + why : '') }), retryB]);
      });
      upBox.appendChild(el('h3', { class: 'inbx-up-title', text: T('up_title') }));
      upBox.appendChild(el('p', { class: 'inbx-up-sum text-sm', text: upSummary(UP.rows) }));
      upBox.appendChild(el('ul', { class: 'inbx-up-list' }, lis));
    }
    // entries → split (refused listed) → MarsaInboxQueue.ingest (stored before any reading) → the list + the reading
    function ingest(entries, via) {
      var q = Q(), I = Intake();
      if (branches.length > 1 && !branchState.id) {
        // kept (a pasted image cannot be pasted again): listed as waiting, saved as soon as the branch is chosen
        PENDING.push({ entries: entries, via: via });
        var bw = ++UP.batch;
        list(entries).forEach(function (e, k) {
          upsert({ client_key: 'w' + k, name: (e && e.file && e.file.name) || (e && e.name) || '', status: 'wait_branch' }, bw);
        });
        u.toast(api, T('err_branch'), 'warning');
        return Promise.resolve(null);
      }
      if (!q || !I) { notes.appendChild(u.alertBox('danger', T('queue_missing'))); return Promise.resolve(null); }
      var sp = I.split(entries);
      var b = ++UP.batch;
      UP.last = b;
      var put = function (r) { upsert(r, b); };
      var refused = sp.refused.map(function (x, k) { return { client_key: 'x' + k, name: x.name, status: 'rejected', reason: x.reason, ref: x.ref }; });
      refused.forEach(put);
      if (!sp.ok.length) return Promise.resolve({ rows: refused });
      var ok = sp.ok.map(function (e) { return { file: e.file, folder: e.folder, ref: e.ref == null ? null : e.ref }; });
      ok.forEach(function (e, k) { put({ client_key: 'k' + k, name: e.file && e.file.name, status: 'saving' }); });
      return Promise.resolve(q.ingest(ok, { orgId: orgId, branchId: branchState.id || undefined, via: via, onRow: put })).then(function (res) {
        emitChange();
        if (sc.alive()) { load(); startReading(); }
        return { rows: refused.concat(list(res && res.rows)) };
      });
    }

    /* ---------------- shared files (share from a phone) */
    // a stash ref is '<entry key>#<file index>' (echoed on each row by the queue)
    function refParts(ref) { var m = /^(.+)#(\d+)$/.exec(String(ref == null ? '' : ref)); return m ? { key: m[1], i: +m[2] } : null; }
    // the rows that are done (stored / recognised / refused for good) leave the stash, file by file
    function stashDone(rows) {
      var S = window.MarsaShareStash, by = {};
      if (!S || typeof S.done !== 'function') return Promise.resolve(0);
      list(rows).forEach(function (x) {
        var p = x && UP_DONE[x.status] ? refParts(x.ref) : null;
        if (p) (by[p.key] = by[p.key] || []).push(p.i);
      });
      var left = 0;
      return Promise.all(Object.keys(by).map(function (k) { return S.done(k, by[k], false).then(function (n) { left += num(n); }); }))
        .then(function () { return left; });
    }
    // the banner: nothing is saved before the click (the stash may hold another person's share)
    function pickupShared() {
      var S = window.MarsaShareStash;
      if (!S || SHARE_BUSY || !sc.alive()) {
        if (param === 'shared' && !S) notes.appendChild(u.alertBox('warning', T('share_none')));
        return Promise.resolve(null);
      }
      return S.list().then(function (rows) {
        if (!sc.alive()) return null;
        var n = rows.reduce(function (a, r) { return a + list(r && r.files).length; }, 0);
        var m = rows.reduce(function (a, r) { return a + list(r && r.refused).length; }, 0);
        var old = notes.querySelector('.inbx-share');
        if (old) old.parentNode.removeChild(old);
        if (!n && !m) {
          if (param === 'shared') notes.appendChild(el('div', { class: 'inbx-share' }, u.alertBox('warning', T('share_none'))));
          clearSharedHash();
          return null;
        }
        var text = T('share_banner', { n: digits(n) }) + (m ? ' — ' + T('share_refused_n', { n: digits(m) }) : '') + ' — ' + (triage ? T('share_ask') : T('no_intake_role'));
        var msg = el('div', { class: 'inbx-share' }, u.alertBox('info', text));
        notes.appendChild(msg);
        clearSharedHash();
        if (!triage) return null;
        var acts = el('div', { class: 'inbx-share-acts' });
        var save = u.btn(T('share_save'), 'btn-sm btn-primary inbx-share-save', function () { saveShared(rows, msg, save, drop); });
        var drop = u.btn(T('share_discard'), 'btn-sm btn-ghost inbx-share-discard', function () {
          save.disabled = true; drop.disabled = true;
          Promise.all(rows.map(function (r) { return S.remove(r.key); })).then(function () {
            if (!sc.alive()) return;
            u.clear(msg); msg.appendChild(u.alertBox('success', T('share_discarded')));
          });
        });
        acts.appendChild(save); acts.appendChild(drop);
        msg.appendChild(acts);
        return null;
      });
    }
    function saveShared(rows, msg, save, drop) {
      var S = window.MarsaShareStash;
      if (SHARE_BUSY || !S) return null;
      if (branches.length > 1 && !branchState.id) { u.toast(api, T('err_branch'), 'warning'); return null; }
      SHARE_BUSY = true; save.disabled = true; drop.disabled = true;
      // the files the worker could not keep: listed with their reason (never dropped silently), then cleared
      var b = ++UP.batch;
      rows.forEach(function (r) {
        list(r.refused).forEach(function (x, k) { upsert({ client_key: 'sr' + r.key + k, name: x.name, status: 'rejected', reason: x.reason }, b); });
      });
      var entries = [];
      rows.forEach(function (r) {
        list(r.files).forEach(function (f) {
          var file = f.blob;
          if (file && !file.name && typeof File === 'function') { try { file = new File([file], f.name, { type: f.type }); } catch (e) { /* keep the blob */ } }
          entries.push({ file: file, folder: '', name: f.name, ref: r.key + '#' + f.i });
        });
      });
      var cleared = Promise.all(rows.map(function (r) { return list(r.refused).length ? S.done(r.key, [], true) : null; }));
      var run = entries.length ? cleared.then(function () { return ingest(entries, 'share'); }) : cleared.then(function () { return { rows: [] }; });
      return run.then(function (res) {
        return stashDone(list(res && res.rows)).then(function (left) {
          SHARE_BUSY = false;
          if (!sc.alive()) return;
          u.clear(msg);
          msg.appendChild(u.alertBox(left ? 'warning' : 'success', left ? T('share_kept') : T('share_done')));
        });
      }, function () { SHARE_BUSY = false; save.disabled = false; drop.disabled = false; });
    }
    function clearSharedHash() {
      if (param !== 'shared') return;
      try { if (window.history && typeof window.history.replaceState === 'function') window.history.replaceState(null, '', '#inbox_today'); } catch (e) { /* ignore */ }
    }

    /* ---------------- the reading (while this page is open) */
    var loadTimer = null;
    function soonLoad() { if (loadTimer) clearTimeout(loadTimer); loadTimer = setTimeout(function () { loadTimer = null; if (sc.alive()) load(); }, 800); }
    function startReading() {
      var q = Q();
      if (!q || !triage || !orgId || (typeof q.isRunning === 'function' && q.isRunning({ orgId: orgId }))) return;
      var I = window.MarsaI18n;
      Promise.resolve(q.run({ orgId: orgId, lang: I && typeof I.lang === 'function' ? I.lang() : 'ar',
        onFile: function () { if (!sc.alive()) { q.stop({ orgId: orgId }); return; } soonLoad(); },
        onState: function (s) {
          if (!sc.alive() || !s) return;
          var old = notes.querySelector('.inbx-reading-note');
          if (old) old.parentNode.removeChild(old);
          var why = s.state === 'paused' && (s.reason === 'quota' || s.reason === 'budget') ? s.reason : null;
          if (why) notes.appendChild(el('div', { class: 'inbx-reading-note' }, u.alertBox('warning', T('reading_' + why))));
        } })).then(function () { if (sc.alive()) soonLoad(); }, function () { /* the rows keep their state */ });
    }

    /* ---------------- counters, filters */
    function drawTiles() {
      u.clear(tiles);
      var c = counts || {};
      function n(k) { return c[k] == null ? null : num(c[k]); }
      // «تنتظرك» (cnt_pending) is the total of the others: not drawn (owner 2026-12-15); «تُقرأ الآن» only when not 0
      tiles.appendChild(u.kpi(T('cnt_ready'), c.ready == null ? null : num(c.ready) + num(c.check), 'success'));
      tiles.appendChild(u.kpi(T('cnt_choose'), c.choose == null ? null : num(c.choose) + num(c.new_tx), 'warning'));
      tiles.appendChild(u.kpi(T('cnt_failed'), n('failed'), 'danger'));
      if (n('reading')) tiles.appendChild(u.kpi(T('cnt_reading'), n('reading'), 'info'));
    }
    var mailShown = null;   // whether the bar now holds «من الإيميل» (the bar is redrawn only when this changes)
    function mailWanted() { return MAIL_ON || ST.source === 'email' || items.some(function (x) { return x && x.source === 'email'; }); }
    function drawBar() {
      u.clear(bar);
      function chip(f) {
        var b = el('button', { type: 'button', class: 'chip inbx-chip' + (ST.filter === f ? ' is-active' : ''), 'aria-pressed': String(ST.filter === f), 'data-filter': f, text: T('flt_' + f) });
        b.addEventListener('click', function () { ST.filter = f; drawBar(); load(); });
        return b;
      }
      var chips = el('div', { class: 'inbx-chips', role: 'group', 'aria-label': T('flt_aria') },
        FILTERS.filter(function (f) { return !MORE_FILTERS[f]; }).map(chip));
      // «المزيد»: «وصل من قبل», «في معاملة من قبل», «المخفي» (open when one of them is the current view)
      var more = el('details', { class: 'inbx-more' }, [
        el('summary', { class: 'chip inbx-chip inbx-more-sum' + (MORE_FILTERS[ST.filter] ? ' is-active' : ''), text: T('flt_more') }),
        el('div', { class: 'inbx-more-list' }, FILTERS.filter(function (f) { return MORE_FILTERS[f]; }).map(chip))]);
      if (MORE_FILTERS[ST.filter]) more.open = true;
      chips.appendChild(more);
      // «من الإيميل»: the e-mail rows only (the same source filter as the select); shown only while the mailbox is on,
      // the e-mail filter is set, or e-mail rows are listed (owner 2026-12-15: hidden while the mailbox intake is off)
      var mailChip = el('button', { type: 'button', class: 'chip inbx-chip inbx-chip-mail' + (ST.source === 'email' ? ' is-active' : ''), 'aria-pressed': String(ST.source === 'email'),
        'data-filter': 'email', text: T('mail_chip') });
      mailChip.addEventListener('click', function () { ST.source = ST.source === 'email' ? '' : 'email'; drawBar(); load(); });
      mailShown = mailWanted();
      if (mailShown) chips.appendChild(mailChip);
      var src = u.select('source', T('f_source'), [['', T('all_sources')]].concat(SOURCES.map(function (s) { return [s, T('src_' + (s === 'manual' ? 'manual_plain' : s))]; })),
        ST.source, function (v) { ST.source = v; drawBar(); load(); });
      var mine = el('input', { type: 'checkbox', name: 'mine', class: 'inbx-mine' });
      mine.checked = !!ST.mine;
      mine.addEventListener('change', function () { ST.mine = !!mine.checked; load(); });
      bar.appendChild(chips);
      bar.appendChild(el('div', { class: 'inbx-filter-more' }, [src, el('label', { class: 'inbx-mine-row text-sm' }, [mine, el('span', { text: T('f_mine') })])]));
    }
    function drawSel() {
      u.clear(selBar);
      var ids = Object.keys(SEL).filter(function (id) { return SEL[id] && items.some(function (x) { return x.id === id; }); });
      if (!ids.length) return;
      selBar.appendChild(u.btn(T('new_tx_selected', { n: digits(ids.length) }), 'btn-primary inbx-new-tx-sel', function () { newTx(ids); }));
    }

    /* ---------------- the list */
    function load() {
      u.loadingInto(body);
      return u.call(api, 'inboxList', orgId, filterOf(ST)).then(function (r) {
        if (!sc.alive()) return;
        u.doneLoading(body);
        if (r.error) { counts = null; drawTiles(); body.appendChild(u.errorState(api, r.error, load)); return; }
        var d = r.data || {};
        items = list(d.items); counts = d.counts || null;
        if (d.day && DAY_RE.test(String(d.day).slice(0, 10)) && String(d.day).slice(0, 10) !== day) {
          day = String(d.day).slice(0, 10); dateP.textContent = dateLine(day);
        }
        Object.keys(SEL).forEach(function (id) { if (!items.some(function (x) { return x.id === id && x.can_new_tx; })) delete SEL[id]; });
        if (mailWanted() !== mailShown) drawBar();
        drawTiles(); drawList(); drawSel();
        if (items.some(function (x) { return x.display === 'reading'; })) startReading();
      });
    }
    function drawList() {
      u.clear(body);
      if (!items.length) {
        body.appendChild(u.emptyState('inbox', T('empty_title'), ST.filter === 'today' && !ST.source && !ST.mine ? T('empty_text') : T('empty_filtered')));
        return;
      }
      body.appendChild(el('p', { class: 'toolbar-count inbx-count', text: T('items_n', { n: digits(items.length) }) }));
      body.appendChild(el('ul', { class: 'inbx-list', 'aria-label': T('title') }, items.map(row)));
    }
    function mono(v) { return el('bdi', { class: 'inbx-mono', dir: 'ltr', text: String(v) }); }
    function txLink(id, ref) { return el('a', { class: 'inbx-tx-link', href: '#txv/' + id }, mono(ref || String(id).slice(0, 8))); }
    function numbersNode(it) {
      var n = it.numbers || {}, parts = [];
      function add(label, vals, fmt) {
        vals = list(vals).filter(function (v) { return v != null && String(v).trim() !== ''; });
        if (!vals.length) return;
        parts.push(el('span', { class: 'inbx-num' }, [el('span', { class: 'inbx-num-l text-xs text-muted', text: label + ' ' })].concat(
          vals.slice(0, 4).map(function (v, k) { return [k ? ' ' : null, mono(fmt ? fmt(v) : v)]; }))));
      }
      add(T('lbl_bl'), n.bls);
      add(T('lbl_container'), n.containers, fmtCtr);
      add(T('lbl_declaration'), n.declarations);
      if (it.importer_no) add(T('lbl_importer'), [it.importer_no]);
      return parts.length ? el('div', { class: 'inbx-nums' }, parts) : el('div', { class: 'inbx-nums text-xs text-muted', text: it.display === 'reading' ? '' : T('no_numbers') });
    }
    // the sender, subject and time of an e-mail row (all DATA: textContent only); the unverified-sender note
    function mailNode(it) {
      var m = mailOf(it);
      if (!m) return null;
      var kids = [];
      if (m.from) kids.push(el('span', { class: 'inbx-mail-l text-xs text-muted', text: T('mail_from') + ' ' }), el('bdi', { class: 'inbx-mail-from', dir: 'ltr', text: String(m.from) }));
      if (m.subject) kids.push(el('span', { class: 'inbx-mail-l text-xs text-muted', text: ' · ' + T('mail_subject') + ' ' }), el('bdi', { class: 'inbx-mail-subject', dir: 'auto', text: String(m.subject) }));
      var w = mailWhen(m.received_at);
      if (w) kids.push(el('span', { class: 'inbx-mail-l text-xs text-muted', text: ' · ' + T('mail_received') + ' ' }), mono(w));
      var box = el('div', { class: 'inbx-mail-info text-xs' }, kids);
      if (m.dmarc !== 'pass') box.appendChild(el('div', { class: 'inbx-mail-unverified text-xs', text: T('mail_unverified') }));
      return box;
    }
    function kindNode(it) {
      var word = kindWord(it.kind) + (it.kind === 'customs_declaration' && it.declaration_stage && has('stage_' + it.declaration_stage) ? ' — ' + T('stage_' + it.declaration_stage) : '');
      var kids = [el('span', { class: 'inbx-kind-w', text: word })];
      // «(اختاره الموظف)» is no longer drawn (owner 2026-12-15: fewer words in the row; the key stays)
      if (EDIT_KIND[it.display] && triage) {
        var s = el('select', { class: 'form-control is-sm inbx-kind-sel', name: 'kind', 'aria-label': T('kind_change') },
          [el('option', { value: '', text: T('kind_change') })].concat(KINDS.map(function (k) { return el('option', { value: k, text: kindWord(k) }); })));
        s.value = '';
        s.addEventListener('change', function () {
          var v = s.value;
          if (!v || v === it.kind) return;
          s.disabled = true;
          u.call(api, 'inboxSetKind', it.id, v).then(function (r) {
            if (!sc.alive()) return;
            if (r.error) { s.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
            u.toast(api, T('kind_saved'), 'success');
            load();
          });
        });
        kids.push(s);
      }
      return el('div', { class: 'inbx-kind' }, kids);
    }
    // the suggested transaction and why, the candidates, the staff choice; the confirmed / known transaction
    function txNode(it, chosen) {
      var s = it.suggestion || {}, kids = [];
      if (it.display === 'confirmed' && !it.transaction_id) return el('div', { class: 'inbx-tx text-sm text-muted', text: T('confirmed_other') });
      if (it.display === 'confirmed' && it.transaction_id) {
        kids.push(txLink(it.transaction_id, it.tx_ref));
        var cb = it.confirm_basis || {};
        var fu = cb.follow_up, href = followHref(fu, it.transaction_id);
        if (href && followWord(fu)) kids.push(el('a', { class: 'inbx-follow', href: href, text: followWord(fu) }));
        if (it.confirmed_by_name) kids.push(el('span', { class: 'text-xs text-muted inbx-by', text: T('confirmed_by', { name: it.confirmed_by_name }) }));
        return el('div', { class: 'inbx-tx' }, kids);
      }
      if (it.display === 'known') {
        if (it.known && it.known.visible && it.known.transaction_id) kids.push(el('span', { class: 'text-sm', text: T('known_in') + ' ' }), txLink(it.known.transaction_id, it.known.ref));
        else kids.push(el('span', { class: 'text-sm text-muted', text: T('known_other') }));
        return el('div', { class: 'inbx-tx' }, kids);
      }
      if (it.display === 'duplicate') return el('div', { class: 'inbx-tx text-sm text-muted', text: T('dup_of') });
      if (it.display === 'hidden') return el('div', { class: 'inbx-tx text-sm text-muted', text: T('hidden_reason', { r: it.hidden_reason || '' }) });
      if (it.display === 'reading') return el('div', { class: 'inbx-tx' });
      if (it.display === 'not_stored') return el('div', { class: 'inbx-tx text-sm text-muted', text: T('not_stored_hint') });
      if (it.display === 'awaiting_tx') {
        kids.push(el('span', { class: 'text-sm text-muted', text: T('awaiting_hint') }));
        // owner decision 2026-12-14: the batch made here continues on the new running-transaction screen (#tx_new/<batchId>),
        // not the old reading page (مخفي بقرار المالك 2026-12-14: ocr.html#batch=)
        if (it.doc_batch_id) kids.push(el('a', { class: 'inbx-draft', href: newTxHref(it.doc_batch_id), text: T('open_draft') }));
        return el('div', { class: 'inbx-tx' }, kids);
      }
      if (chosen) {
        kids.push(el('span', { class: 'text-sm', text: T('chosen') + ' ' }), txLink(chosen.id, chosen.ref));
      } else if (s.transaction_id) {
        kids.push(txLink(s.transaction_id, s.ref));
        var why = el('span', { class: 'inbx-why text-sm' }, [matchWord(s.match_by)]);
        list(s.matched).slice(0, 3).forEach(function (m) { why.appendChild(document.createTextNode(' ')); why.appendChild(mono(s.match_by === 'container' ? fmtCtr(m) : m)); });
        kids.push(why);
      } else if (s['new']) {
        kids.push(el('span', { class: 'text-sm inbx-new-q', text: T('suggest_new') }));
      } else if (!list(s.candidates).length) {
        kids.push(el('span', { class: 'text-sm text-muted', text: T('suggest_none') }));
      }
      // failed_hint is no longer drawn: «إعادة القراءة» / «حفظ كمرفق فقط» say it (owner 2026-12-15; the key stays)
      var cands = list(s.candidates).filter(function (c) { return c && !(s.transaction_id && c.transaction_id === s.transaction_id && !chosen); });
      if (cands.length && !chosen) {
        kids.push(el('span', { class: 'text-xs text-muted inbx-cand-t', text: T('cand_title') }));
        kids.push(el('ul', { class: 'inbx-cands' }, cands.map(function (c) {
          if (!c.visible || !c.transaction_id) return el('li', { class: 'inbx-cand is-hidden text-xs text-muted', text: T('cand_hidden') });
          var b = el('button', { type: 'button', class: 'btn btn-sm btn-ghost inbx-cand-btn', 'data-tx': c.transaction_id }, [
            mono(c.ref || String(c.transaction_id).slice(0, 8)), c.client_name ? el('span', { class: 'inbx-cand-client', dir: 'auto', text: ' ' + c.client_name }) : null,
            c.open === false ? el('span', { class: 'text-xs text-muted', text: ' (' + T('cand_closed') + ')' }) : null]);
          b.disabled = !triage;
          b.addEventListener('click', function () { CHOSEN[it.id] = { id: c.transaction_id, ref: c.ref || null }; drawList(); });
          return el('li', { class: 'inbx-cand' }, b);
        })));
      }
      return el('div', { class: 'inbx-tx' }, kids);
    }
    function row(it) {
      var chosen = CHOSEN[it.id] || null;
      var d = it.display;
      var li = el('li', { class: 'inbx-row is-' + tone(d), 'data-item': it.id, 'data-display': d });
      var nameKids = [];
      if (it.can_new_tx && triage) {
        var cb = el('input', { type: 'checkbox', class: 'inbx-sel', 'aria-label': T('select_new') });
        cb.checked = !!SEL[it.id];
        cb.addEventListener('change', function () { if (cb.checked) SEL[it.id] = true; else delete SEL[it.id]; drawSel(); });
        nameKids.push(cb);
      }
      nameKids.push(el('bdi', { class: 'inbx-name', dir: 'auto', text: it.name || '' }));
      if (it.source === 'email' && it.via === 'mailbox') nameKids.push(el('span', { class: 'badge badge-teal inbx-mail-badge', text: T('mail_badge') }));
      var srcLine = [sourceWord(it), viaWord(it.via), it.created_at ? u.fmtTime(it.created_at) : null].filter(Boolean).join(' · ');
      var main = el('div', { class: 'inbx-row-main' }, [
        el('div', { class: 'inbx-file' }, [el('div', { class: 'inbx-name-row' }, nameKids), el('span', { class: 'inbx-src text-xs text-muted', text: srcLine }), mailNode(it)]),
        kindNode(it), numbersNode(it), txNode(it, chosen),
        el('div', { class: 'inbx-status' }, [u.pill(tone(d), statusWord(it))])
      ]);
      main.querySelector('.inbx-status span').classList.add('inbx-st', 'inbx-st-' + d);
      li.appendChild(main);
      var panel = el('div', { class: 'inbx-panel', hidden: true });
      var acts = actions(it, chosen, panel);
      if (acts.length) li.appendChild(el('div', { class: 'inbx-acts' }, acts));
      li.appendChild(panel);
      return li;
    }
    function actions(it, chosen, panel) {
      var d = it.display, out = [];
      var target = targetOf(it, chosen);
      if (triage && (d === 'ready' || d === 'check' || d === 'choose' || (d === 'new_tx' && chosen))) {
        // the button says what «تأكيد» really does: a customs declaration / an appointment card is also approved on the
        // transaction (inbox_confirm), so its label and the line under it say so BEFORE the click (UI/UX quick win)
        var ck = it.kind === 'customs_declaration' && it.declaration_stage === 'final' ? '' : (CONFIRM_KIND[it.kind] || '');   // a final declaration is only saved
        // owner 2026-12-15: «حفظ في {ref}» — the button itself names the transaction (a title does not show on touch)
        var c = u.btn(ck ? T('confirm' + ck) : (target && target.ref ? T('confirm', { ref: target.ref }) : T('confirm_plain')), 'btn-primary inbx-confirm', function () { confirmIt(it, target, 'apply', c); });
        c.disabled = !target;
        if (target) c.setAttribute('title', T('confirm_title', { ref: target.ref || '' }));
        out.push(c);
        if (target && ck) out.push(el('span', { class: 'text-xs text-muted inbx-confirm-note', text: T('confirm_note' + ck, { ref: target.ref || '' }) }));
      }
      // «معاملة جديدة»: whenever the server allows it (also when a closed / importer-only match is shown: a new shipment
      // may reuse a container number, DEC-02); the main button only when nothing was found
      if (triage && it.can_new_tx && !chosen) {
        out.push(u.btn(T('new_tx'), (d === 'new_tx' ? 'btn-primary' : 'btn-secondary') + ' inbx-new-tx', function () {
          var ids = Object.keys(SEL).filter(function (id) { return SEL[id]; });
          if (ids.indexOf(it.id) === -1) ids.push(it.id);
          newTx(ids);
        }));
      }
      if (triage && d === 'failed') out.push(u.btn(T('retry'), 'btn-secondary inbx-retry', function (b) { retryIt(it, b); }));
      if (triage && (d === 'ready' || d === 'check' || d === 'choose' || d === 'new_tx' || d === 'failed')) {
        out.push(u.btn(chosen || target ? T('change_tx') : T('pick_tx'), 'btn-secondary inbx-change', function () { picker(it, panel); }));
        if (target) {
          var a = u.btn(T('attach_only'), 'btn-ghost inbx-attach', function () { confirmIt(it, target, 'attach', a); });
          out.push(a);
        }
        out.push(u.btn(T('hide'), 'btn-ghost inbx-hide', function () { hidePanel(it, panel); }));
      }
      // an upload that never finished, or a draft not wanted: hidden (never deleted) with a reason
      if (triage && (d === 'not_stored' || d === 'awaiting_tx')) out.push(u.btn(T('hide'), 'btn-ghost inbx-hide', function () { hidePanel(it, panel); }));
      if (it.stored && it.storage_path && d !== 'hidden') out.push(u.btn(T('view_file'), 'btn-ghost inbx-view-file', function () { viewFile(it); }));
      return out;
    }

    /* ---------------- the actions */
    // «تأكيد» / «حفظ كمرفق فقط»: THE human confirmation — one inboxConfirm call with the version read
    function confirmIt(it, target, mode, btnNode) {
      if (!target || !target.id) return;
      if (btnNode) btnNode.disabled = true;
      var payload = { version: it.version, transaction_id: target.id, mode: mode };
      var scope = 'inbx-confirm:' + it.id;
      var key = u.idemKey(api, scope, payload);
      u.call(api, 'inboxConfirm', it.id, payload, key).then(function (r) {
        u.idemSettle(scope, r.error);
        if (r.error) {
          if (btnNode) btnNode.disabled = false;
          u.toast(api, errText(api, r.error), 'danger');
          if (sc.alive() && (errCodeOf(r.error) === 'MRS_INBOX_STALE' || errCodeOf(r.error) === 'MRS_INBOX_STATE')) load();
          return;
        }
        var d = r.data || {};
        var ref = (d.item && d.item.tx_ref) || target.ref || '';
        var words = resultWords(d.results);
        var fu = followWord(d.follow_up && d.follow_up !== 'none' ? d.follow_up : null);
        u.toast(api, [T('confirmed_toast', { ref: ref })].concat(words, fu ? [fu] : []).join(' · '), 'success');
        delete CHOSEN[it.id]; delete SEL[it.id];
        emitChange();
        if (sc.alive()) load();
      });
    }
    function newTx(ids) {
      var versions = {};
      ids.forEach(function (id) { items.forEach(function (x) { if (x.id === id) versions[id] = x.version; }); });
      u.call(api, 'inboxNewTransaction', orgId, ids, versions).then(function (r) {
        if (!sc.alive()) return;
        if (r.error) { u.toast(api, errText(api, r.error), 'danger'); if (errCodeOf(r.error) === 'MRS_INBOX_STALE') load(); return; }
        var b = r.data && r.data.doc_batch_id;
        ids.forEach(function (id) { delete SEL[id]; });
        u.toast(api, T('new_tx_done'), 'success');
        if (b) notes.appendChild(u.alertBox('success', T('new_tx_done'), [el('a', { class: 'btn btn-sm btn-primary inbx-draft', href: newTxHref(b), text: T('open_draft') })]));
        emitChange();
        load();
      });
    }
    function retryIt(it, btnNode) {
      if (btnNode) btnNode.disabled = true;
      var q = Q();
      var p = q && typeof q.retryItem === 'function' ? Promise.resolve(q.retryItem(it.id, { orgId: orgId })) : u.call(api, 'inboxRetry', it.id);
      p.then(function (r) {
        if (!sc.alive()) return;
        if (r && r.error) { if (btnNode) btnNode.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
        u.toast(api, T('retry_done'), 'success');
        load();
      });
    }
    function viewFile(it) {
      u.call(api, 'inboxFileUrl', it.storage_path, 300).then(function (r) {
        if (r.error || !r.data) { u.toast(api, errText(api, r.error || {}), 'danger'); return; }
        try { window.open(String(r.data), '_blank', 'noopener'); } catch (e) { /* popup blocked */ }
      });
    }
    function closePanel(panel) { u.clear(panel); panel.hidden = true; }
    // «تغيير المعاملة»: the global search (transactions only), one «اختيار» per result
    function picker(it, panel) {
      u.clear(panel); panel.hidden = false;
      var input = el('input', { type: 'search', class: 'form-control is-sm inbx-search', name: 'q', 'aria-label': T('search_tx'), placeholder: T('search_tx') });
      var res = el('ul', { class: 'inbx-results', 'aria-live': 'polite' });
      var seq = 0, timer = null;
      function run() {
        var q = String(input.value || '').trim(), my = ++seq;
        u.clear(res);
        if (q.length < 2) { res.appendChild(el('li', { class: 'text-xs text-muted', text: T('search_short') })); return; }
        u.call(api, 'globalSearch', q, { limit: 8, orgId: orgId }).then(function (r) {
          if (my !== seq || !sc.alive()) return;
          u.clear(res);
          var txs = r.error ? [] : list(r.data && r.data.transactions);
          if (!txs.length) { res.appendChild(el('li', { class: 'text-xs text-muted', text: r.error ? errText(api, r.error) : T('search_none') })); return; }
          txs.forEach(function (t) {
            var client = t.clients ? (t.clients.name_ar || t.clients.name_en) : null;
            var b = u.btn(T('choose_this'), 'btn-sm btn-secondary inbx-choose', function () {
              CHOSEN[it.id] = { id: t.id, ref: t.ref || null };
              drawList();
            });
            b.setAttribute('data-tx', t.id);
            res.appendChild(el('li', { class: 'inbx-result' }, [mono(t.ref || String(t.id).slice(0, 8)),
              client ? el('span', { class: 'inbx-result-client', dir: 'auto', text: ' ' + client }) : null,
              t.container_no ? [' ', mono(fmtCtr(t.container_no))] : (t.bl_number ? [' ', mono(t.bl_number)] : null), b]));
          });
        });
      }
      input.addEventListener('input', function () { if (timer) clearTimeout(timer); timer = setTimeout(run, 250); });
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (timer) clearTimeout(timer); run(); } });
      panel.appendChild(el('div', { class: 'inbx-panel-row' }, [input, u.btn(T('cancel'), 'btn-sm btn-ghost inbx-panel-cancel', function () { closePanel(panel); })]));
      panel.appendChild(res);
      try { input.focus(); } catch (e) { /* ignore */ }
    }
    // «إخفاء»: a reason is required; the file is hidden, never deleted
    function hidePanel(it, panel) {
      u.clear(panel); panel.hidden = false;
      var ta = el('textarea', { class: 'form-control is-sm inbx-hide-reason', name: 'reason', rows: '2', maxlength: '300', 'aria-label': T('hide_reason'), placeholder: T('hide_reason') });
      var err = el('p', { class: 'text-xs inbx-hide-err', hidden: true, text: T('hide_reason_req') });
      var go = u.btn(T('hide_do'), 'btn-sm btn-danger inbx-hide-do', function () {
        var why = String(ta.value || '').trim();
        if (!why) { err.hidden = false; return; }
        go.disabled = true;
        u.call(api, 'inboxHide', it.id, why).then(function (r) {
          if (!sc.alive()) return;
          if (r.error) { go.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
          u.toast(api, T('hidden_done'), 'success');
          emitChange();
          load();
        });
      });
      panel.appendChild(el('div', { class: 'inbx-panel-row' }, [ta]));
      panel.appendChild(err);
      panel.appendChild(el('div', { class: 'inbx-panel-row' }, [go, u.btn(T('cancel'), 'btn-sm btn-ghost inbx-panel-cancel', function () { closePanel(panel); })]));
    }

    drawUp(); drawTiles(); drawBar();
    if (mailHost) Ops.inboxMailbox.mount(mailHost, api, { onChange: function () { if (sc.alive()) load(); },
      onBox: function (box) { MAIL_ON = !!(box && box.enabled); if (sc.alive() && mailWanted() !== mailShown) drawBar(); } });
    var first = load();
    if (triage) startReading();
    if (HANDOFF && triage) { var h = HANDOFF; HANDOFF = null; ingest(h.entries, h.via); }
    pickupShared();
    return first;
  }

  Ops.inboxIntake = { mount: mount };
  Ops.views.inbox_today = {
    allow: 'msgRead', titleKey: 'inbx.nav_today', icon: 'inbox',
    render: function (root, api, param) { return render(root, api, param); },
    _pure: { statusWord: statusWord, tone: tone, kindWord: kindWord, matchWord: matchWord, followWord: followWord, followHref: followHref, newTxHref: newTxHref,
      sourceWord: sourceWord, viaWord: viaWord, fmtCtr: fmtCtr, targetOf: targetOf, filterOf: filterOf, riyadhDay: riyadhDay,
      hijriDay: hijriDay, dateLine: dateLine, mailWhen: mailWhen, mailOf: mailOf, resultWords: resultWords, upSummary: upSummary, triageBranches: triageBranches,
      _state: function () { return { ST: ST, CHOSEN: CHOSEN, SEL: SEL, UP: UP, PENDING: PENDING }; },
      _reset: function () { ST.filter = 'today'; ST.source = ''; ST.mine = false; MAIL_ON = false; CHOSEN = {}; SEL = {}; UP.rows = []; UP.batch = 0; UP.last = 0; HANDOFF = null; PENDING = []; SHARE_BUSY = false; } }
  };
})();
