/* ==========================================================================
   مرسى | MARSA — phase 7 «إدخال المعاملات المنتهية» (#archive_entry, MarsaOps.views.archive_entry)
   --------------------------------------------------------------------------
   Owner spec: docs/owner/new-tx-flow-redesign-2026-12-01.md §ج (1-6), ج4, د; migration 20261220000100_tx_archive_entry.sql
   (archive_* RPCs through MarsaApi.archive*, assets/js/supa.js). One screen, three parts:

   * Batches (#archive_entry): the live and closed batches with their progress, «دفعة جديدة» (title, branch, «دفعة
     تجريبية»). A trial batch only accepts «تجريبي — » clients and never searches the accounting program.
   * A batch (#archive_entry/<batch id>):
       - the progress bar on top (sticky): «قُرئت X من Y · تحتاج مراجعة N · اعتُمدت M» counted in transactions (groups),
         a smaller line for the files, pause / resume, the pause reason in words (staff / quota / budget);
       - the drop zone: whole folders (drag and drop, or «اختر مجلدًا»), many folders, or loose files. Every file is hashed,
         registered, uploaded to its registered path and marked stored BEFORE any reading (files are never lost; a failed
         upload stays in the list with «أعد المحاولة» and keeps the File in memory). Nothing is read here: the reading loop
         is window.MarsaArcQueue (assets/js/arc/arc-queue.js) and runs only while this page is open;
       - the review queue: one simple row per transaction (status word + colour, «ما يحتاج انتباهك» in words, B/L,
         containers, client, the accounting program column titled with the connected program's name), filter chips,
         a search, Excel-style column filters (rpt/colfilter.js), a sticky header; fits 1366px without a horizontal scroll.
   * A group (one prospective transaction, opened from a row): the files (kind, state, open, move, hide, retry, the
     empty-return receipt approval for transport writers), the values side by side with a radio choice and «صُحّح» (the
     printed value in the tooltip), the client, the steps by name with their document dates (Gregorian + Hijri, or «بلا
     تاريخ مستند»), «موجودة في النظام» (skip / attach), and ONE prominent button «اعتماد المعاملة كمنتهية» behind a
     confirmation (CLAUDE.md rule 16: nothing is saved without that click; no bulk approval).
   Every group write carries the version read (MRS_ARCHIVE_STALE → the group is read again). Strings: 'arc.<k>'
   (assets/i18n/arc.js). Data → textContent / createElement only. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var MAX_BYTES = 26214400;                 // archive_files.size_bytes (25 MB)
  var REGISTER_CHUNK = 200;                  // archive_register_files ≤ 200 per call
  var UPLOAD_PARALLEL = 3;
  var HASH_PARALLEL = 2;
  var PAGE = 200;                            // archive_list_groups limit
  // the read kinds (status_labels archive_read_kind); a file-name hint is only sent for the other kinds
  var READ_KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment'];
  // the kinds staff may set on a file (app.document_kinds() subset used by the archive)
  var KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment', 'fee_invoice',
    'delivery_order', 'empty_return_receipt', 'other'];
  var FILTERS = ['all', 'review', 'conflict', 'ready', 'approved'];
  var STATUSES = ['reading', 'ready', 'review', 'conflict', 'approved', 'attached', 'skipped'];
  var STATUS_TONE = { ready: 'success', review: 'warning', conflict: 'danger', reading: 'neutral', approved: 'brand', attached: 'brand', skipped: 'neutral' };
  var LEVEL_ORDER = { red: 0, yellow: 1, note: 2 };
  var LEVEL_TONE = { red: 'danger', yellow: 'warning', note: 'neutral' };
  var VALUE_KEYS = ['bl_number', 'invoice_number', 'invoice_type', 'currency', 'total', 'declaration_number'];
  var MONO_KEYS = { bl_number: 1, invoice_number: 1, declaration_number: 1 };
  var BLOCKERS = ['client', 'bl_number', 'containers', 'duplicate', 'red', 'reading', 'conflict', 'declaration_bl', 'eir_role'];
  // the transaction settings staff may set on a group (archive_choose keys; the server checks the values)
  var SETTINGS = { operation: ['import', 'export'], mode: ['sea', 'air', 'land'], cargo_unit_type: ['container', 'roro'] };
  var FILE_STATES = ['registered', 'stored', 'queued', 'reading', 'read', 'reused', 'attachment', 'failed', 'duplicate', 'hidden'];
  var UP_STATES = ['waiting', 'hashing', 'saving', 'stored', 'reused', 'duplicate', 'failed', 'too_big'];
  var OPENING = ['searching', 'queued', 'exists', 'blocked', 'skipped', 'disabled', 'trial', 'error'];
  var JUNK_RE = /^(\.|~\$)|^(thumbs\.db|desktop\.ini)$/i;
  var ROW_SKIP = ['a', 'button', 'input', 'select', 'textarea', 'label', '.cf-btn'];

  var ST = { filter: 'all', q: '', offset: 0 };   // the queue filters survive a re-render of the same batch
  var CF_STATE = null;
  var LAST_BATCH = null;

  // production never shows the staging-only trial wording: a trial batch that already exists there is described
  // neutrally (the '<key>_prod' strings); the code value is_trial / 'trial' is unchanged
  var PROD_KEYS = { trial: 1, trial_note: 1, trial_client: 1, inv_trial: 1, approve_text_trial: 1, op_trial: 1,
    err_MRS_ARCHIVE_TRIAL_CLIENT: 1 };
  function isProd() { return !!(window.Marsa && typeof window.Marsa.isProduction === 'function' && window.Marsa.isProduction()); }
  function T(k, vars) {
    if (own(PROD_KEYS, k) && isProd()) k = k + '_prod';
    var I = window.MarsaI18n, key = 'arc.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function has(k) { var s = T(k); return s !== k; }
  function isEn() { var I = window.MarsaI18n; return !!(I && typeof I.lang === 'function' && I.lang() === 'en'); }
  function own(o, k) { return o != null && Object.prototype.hasOwnProperty.call(o, k); }
  function num(v) { var n = +v; return isFinite(n) ? n : 0; }
  // digits are always 0-9 (never the Hindi forms)
  function digits(n) { return String(Math.round(num(n))); }

  /* ------------------------------------------------------------------ pure helpers (tested) */
  // a relative path ('A/B/file.pdf') → its folder ('A/B'); '' for a loose file
  function folderOf(rel) {
    var p = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    var i = p.lastIndexOf('/');
    return i > 0 ? p.slice(0, i).slice(0, 255) : '';
  }
  // system files that are never part of a transaction (.DS_Store, Thumbs.db, Office lock files, empty files)
  function isJunk(name, size) { return JUNK_RE.test(String(name || '')) || !(num(size) > 0); }
  // the kind a file name clearly says, only for the kinds that are not read (a read kind is always read by the AI)
  function kindHint(name, fromName) {
    var f = typeof fromName === 'function' ? fromName : null;
    if (!f) { var v = Ops.views && Ops.views.txv; f = v && v._pure && v._pure.kindFromName; }
    var k = typeof f === 'function' ? f(name) : null;
    return k && KINDS.indexOf(k) !== -1 && READ_KINDS.indexOf(k) === -1 ? k : null;
  }
  // a Supabase storage error for an object that is already there (a retry after the bytes arrived)
  function alreadyStored(e) {
    if (!e) return false;
    var s = String(e.statusCode || e.status || (e.raw && (e.raw.statusCode || e.raw.status)) || '');
    return s === '409' || /already exists|duplicate/i.test(String(e.message || (e.raw && e.raw.message) || ''));
  }
  function errCode(e) {
    if (!e) return null;
    if (e.code && /^MRS_/.test(e.code)) return e.code;
    var m = (e.raw && e.raw.message) || e.message;
    return /^MRS_[A-Z_]+$/.test(m || '') ? m : (e.code || null);
  }
  // the progress counts in one place (archive_progress)
  function progressParts(p) {
    p = p || {};
    var g = p.groups || {}, f = p.files || {}, by = f.by_state || {};
    return {
      read: num(g.read), total: num(g.total), review: num(g.review) + num(g.conflict), conflict: num(g.conflict),
      approved: num(g.approved) + num(g.attached), reading: num(g.reading), ready: num(g.ready),
      files: num(f.total), queued: num(by.queued) + num(by.registered) + num(by.stored), readingFiles: num(by.reading),
      failed: num(by.failed), done: num(by.read) + num(by.reused) + num(by.attachment),
      daily: p.daily_remaining == null ? null : num(p.daily_remaining),
      paused: !!p.paused || p.status === 'paused', reason: p.pause_reason || null, closed: p.status === 'closed'
    };
  }
  function progressText(p) {
    var x = progressParts(p);
    return T('progress_main', { read: digits(x.read), total: digits(x.total), review: digits(x.review), approved: digits(x.approved) });
  }
  function filesText(p) {
    var x = progressParts(p);
    var s = T('progress_files', { n: digits(x.files), done: digits(x.done), queued: digits(x.queued + x.readingFiles), failed: digits(x.failed) });
    if (x.daily != null) s += ' · ' + T('progress_daily', { n: digits(x.daily) });
    return s;
  }
  function percent(p) { var x = progressParts(p); return x.total ? Math.max(0, Math.min(100, Math.round((x.read / x.total) * 100))) : 0; }
  function pauseText(reason) { return T('pause_' + (/^(staff|quota|budget)$/.test(reason || '') ? reason : 'staff')); }
  // a filter chip → the archive_list_groups status
  function filterStatus(f) { return f === 'all' || FILTERS.indexOf(f) === -1 ? null : f; }
  function statusTone(s) { return STATUS_TONE[s] || 'neutral'; }
  function statusWord(s) { return STATUSES.indexOf(s) !== -1 ? T('st_' + s) : String(s || ''); }
  // red first, then yellow, then the notes (stable inside a level)
  function issueList(issues) {
    return (Array.isArray(issues) ? issues : []).filter(function (i) { return i && i.code; })
      .map(function (i, k) { return { i: i, k: k }; })
      .sort(function (a, b) { return (num(LEVEL_ORDER[a.i.level]) - num(LEVEL_ORDER[b.i.level])) || (a.k - b.k); })
      .map(function (x) { return x.i; });
  }
  function kindWord(k) { return k && has('kind_' + k) ? T('kind_' + k) : (k ? String(k) : T('kind_none')); }
  function keyWord(k) { return has('k_' + k) ? T('k_' + k) : String(k || ''); }
  function sep() { return T('sep'); }
  function list(a) { return (Array.isArray(a) ? a : []).filter(function (x) { return x != null && x !== ''; }).map(String); }
  // 'TSTU1234568' → 'TSTU 1234568' (the owner's container form)
  function fmtCtr(c) { var s = String(c || '').toUpperCase().replace(/\s+/g, ''); return /^[A-Z]{4}\d{7}$/.test(s) ? s.slice(0, 4) + ' ' + s.slice(4) : String(c || ''); }
  // the words of an issue; vars that are numbers (B/Ls, containers, references) come back separately for LTR mono display
  function issueParts(i) {
    var a = (i && i.args) || {}, code = i && i.code, vars = {}, codes = null, key = 'is_' + code;
    if (code === 'value_differs') {
      vars.key = keyWord(a.key);
      vars.kinds = list(a.kinds).map(kindWord).join(T('and'));
    } else if (code === 'missing_doc') {
      if (has('is_missing_doc_' + a.kind)) key = 'is_missing_doc_' + a.kind; else vars.kind = kindWord(a.kind);
    } else if (code === 'jeddah_fixed') {
      vars.field = keyWord(a.field === 'container' || a.field === 'container_numbers' ? 'containers' : a.field);
    } else if (code === 'two_bls') { codes = list(a.bls); }
    else if (code === 'value_conflict_identity') { codes = list(a.containers).map(fmtCtr); }
    else if (code === 'duplicate_tx' || code === 'container_reused') { codes = list(a.refs); }
    else if (code === 'declaration_incomplete') { vars.fields = list(a.fields).map(function (f) { return has('dmiss_' + f) ? T('dmiss_' + f) : f; }).join(sep()); }
    else if (code === 'folder_mixed') { vars.folders = list(a.folders).map(function (f) { return f || T('folder_root'); }).join(sep()); }
    else if (a.name != null) { vars.name = String(a.name); }
    if (!has(key)) key = 'is_unknown';
    return { text: T(key, vars), codes: codes };
  }
  function issueText(i) { var p = issueParts(i); return p.codes && p.codes.length ? p.text + ': ' + p.codes.join(sep()) : p.text; }
  // «ما يحتاج انتباهك»: up to 2 issues + «و{n} أخرى»
  function attention(issues, max) {
    var l = issueList(issues), m = max || 2;
    return { shown: l.slice(0, m), more: Math.max(0, l.length - m), total: l.length };
  }
  // the accounting program column. Before approval: the hint (the search runs at approval / no declaration / trial);
  // after: the words of tx_invoice_status_bulk (finance readers only; '—' for the others)
  function invoiceCell(row, st, canFin) {
    row = row || {};
    if (row.status === 'approved' || row.status === 'attached') {
      if (!canFin) return { text: '—', tone: null };
      if (!st) return { text: T('inv_unknown'), tone: 'neutral' };
      if (st.status === 'green') return { text: T('inv_issued'), tone: 'success', no: st.daftra_number || null };
      if (st.status === 'yellow') return { text: st.reason === 'draft' ? T('inv_draft') : T('inv_check'), tone: 'warning', no: st.daftra_number || null };
      return { text: T('inv_none'), tone: 'neutral' };
    }
    if (row.status === 'skipped') return { text: '—', tone: null };
    if (row.is_trial) return { text: T('inv_trial'), tone: 'neutral' };
    if (row.invoice_hint === 'no_declaration') return { text: T('inv_no_decl'), tone: 'neutral' };
    return { text: T('inv_at_approval'), tone: 'neutral' };
  }
  function blockerWords(blocking) {
    return list(blocking).filter(function (b, i, a) { return a.indexOf(b) === i; })
      .map(function (b) { return BLOCKERS.indexOf(b) !== -1 ? T('blk_' + b) : T('blk_other'); });
  }
  // what the approval could not record (the transaction itself is saved): the declaration skipped / refused, the appointments refused
  function approvalWarnings(res) {
    var out = [], dc = res && res.declaration, ap = res && res.appointments;
    if (dc && dc.status === 'skipped') out.push(T('apw_decl_skipped', { fields: list(dc.missing).map(function (f) { return has('dmiss_' + f) ? T('dmiss_' + f) : f; }).join(sep()) }));
    if (dc && dc.status === 'failed') out.push(T('apw_decl_failed'));
    if (ap && ap.status === 'failed') out.push(T('apw_appt_failed'));
    if (res && res.invoice_type_kept) out.push(T('apw_invoice_type', { v: String(res.invoice_type_kept) }));
    return out;
  }
  function openingWord(o) {
    var s = o && o.status;
    return OPENING.indexOf(s) !== -1 ? T('op_' + s) : T('op_other');
  }
  // the Umm al-Qura day of a Gregorian day 'YYYY-MM-DD' → 'yyyy/mm/dd' (digits 0-9), '' when the browser cannot say
  function hijriDay(day) {
    var m = DAY_RE.test(day || '') ? String(day).split('-') : null;
    if (!m || typeof Intl === 'undefined') return '';
    try {
      var parts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(Date.UTC(+m[0], +m[1] - 1, +m[2], 12)));
      var o = {};
      parts.forEach(function (p) { o[p.type] = p.value; });
      var y = String(o.year || '').replace(/\D/g, ''), mo = String(o.month || '').replace(/\D/g, ''), d = String(o.day || '').replace(/\D/g, '');
      if (!y || !mo || !d || +y < 1300) return '';
      return y + '/' + (mo.length < 2 ? '0' + mo : mo) + '/' + (d.length < 2 ? '0' + d : d);
    } catch (e) { return ''; }
  }
  // a step's date: the Riyadh day + its Hijri (the printed declaration Hijri when the server sent it)
  function stepDate(s) {
    if (!s || !s.date) return null;
    var g = DAY_RE.test(s.day || '') ? s.day : String(s.date).slice(0, 10);
    if (!DAY_RE.test(g)) return null;
    var h = s.date_hijri && /^\d{4}[\/-]\d{1,2}[\/-]\d{1,2}$/.test(String(s.date_hijri)) ? String(s.date_hijri).replace(/-/g, '/') : hijriDay(g);
    return { g: g, h: h };
  }
  function sameValue(a, b) {
    if (a == null || b == null) return false;
    return String(a).toUpperCase().replace(/[\s\-\/]+/g, '') === String(b).toUpperCase().replace(/[\s\-\/]+/g, '');
  }
  // the next group to look at after this one (the queue order: review / conflict / ready rows after the current seq)
  function nextGroup(rows, currentId) {
    var l = Array.isArray(rows) ? rows : [], i = -1;
    for (var k = 0; k < l.length; k++) if (l[k].id === currentId) { i = k; break; }
    var open = function (r) { return r && (r.status === 'review' || r.status === 'conflict' || r.status === 'ready'); };
    for (var j = i + 1; j < l.length; j++) if (open(l[j]) && l[j].id !== currentId) return l[j];
    for (var z = 0; z < i; z++) if (open(l[z])) return l[z];
    return null;
  }
  function fmtSize(n) {
    n = num(n);
    if (n >= 1048576) return T('size_mb', { n: (Math.round(n / 104857.6) / 10).toFixed(1) });
    return T('size_kb', { n: digits(Math.max(1, Math.round(n / 1024))) });
  }

  /* ------------------------------------------------------------------ ingest: hash → register → upload → mark stored */
  // a small promise pool (ES5)
  function pool(items, n, fn) {
    var i = 0;
    function next() {
      if (i >= items.length) return Promise.resolve();
      var it = items[i++];
      return Promise.resolve().then(function () { return fn(it); }).then(next, next);
    }
    var ws = [];
    for (var k = 0; k < Math.min(n, items.length); k++) ws.push(next());
    return Promise.all(ws);
  }
  // entries: [{file, folder, name, key}] (kept by the caller: a failed upload is retried with the same File, already
  // registered). call(name, …) → Promise<{data, error}>; sha(file) → Promise<hex>; onEach(entry, state, data).
  // Nothing is read here; the reading queue only sees files the server confirmed stored.
  function ingest(call, sha, batchId, entries, onEach, hint) {
    var say = typeof onEach === 'function' ? onEach : function () {};
    var sum = { stored: 0, reused: 0, duplicate: 0, failed: 0, too_big: 0 };
    var todo = (entries || []).filter(function (e) { return e && !e.done; });
    todo.forEach(function (e) {
      if (num(e.file && e.file.size) > MAX_BYTES) { e.done = true; e.state = 'too_big'; sum.too_big++; say(e, 'too_big'); }
    });
    todo = todo.filter(function (e) { return !e.done; });
    return pool(todo.filter(function (e) { return !e.sha; }), HASH_PARALLEL, function (e) {
      say(e, 'hashing');
      return Promise.resolve().then(function () { return sha(e.file); }).then(function (h) {
        if (/^[0-9a-f]{64}$/i.test(String(h || ''))) e.sha = String(h).toLowerCase();
        else { e.failed = 'hash'; say(e, 'failed'); }
      }, function () { e.failed = 'hash'; say(e, 'failed'); });
    }).then(function () {
      var reg = todo.filter(function (e) { return e.sha && !e.fileId; }), chunks = [];
      for (var i = 0; i < reg.length; i += REGISTER_CHUNK) chunks.push(reg.slice(i, i + REGISTER_CHUNK));
      return chunks.reduce(function (p, ch) {
        return p.then(function () {
          ch.forEach(function (e) { say(e, 'saving'); });
          var files = ch.map(function (e) {
            var f = { client_key: e.key, folder: e.folder || null, name: String(e.name || (e.file && e.file.name) || 'file').slice(0, 255),
              mime: (e.file && e.file.type) || null, size: num(e.file && e.file.size), sha256: e.sha };
            var k = kindHint(f.name, hint);
            if (k) f.kind_hint = k;
            if (!f.folder) delete f.folder;
            if (!f.mime) delete f.mime;
            return f;
          });
          return call('archiveRegisterFiles', batchId, files).then(function (r) {
            if (r.error) { ch.forEach(function (e) { e.failed = 'register'; e.error = r.error; say(e, 'failed'); }); return; }
            var by = {};
            (Array.isArray(r.data) ? r.data : []).forEach(function (x) { if (x && x.client_key != null) by[x.client_key] = x; });
            ch.forEach(function (e) {
              var x = by[e.key];
              if (!x || !UUID_RE.test(x.file_id || '')) { e.failed = 'register'; say(e, 'failed'); return; }
              e.fileId = x.file_id; e.path = x.storage_path; e.serverState = x.state;
              if (x.state === 'duplicate') { e.done = true; e.state = 'duplicate'; sum.duplicate++; say(e, 'duplicate', x); }
              else if (x.stored) { e.done = true; e.state = x.state === 'reused' ? 'reused' : 'stored'; sum[e.state]++; say(e, e.state, x); }
            });
          });
        });
      }, Promise.resolve());
    }).then(function () {
      return pool(todo.filter(function (e) { return e.fileId && !e.done; }), UPLOAD_PARALLEL, function (e) {
        e.failed = null;
        say(e, 'saving');
        var up = e.uploaded ? Promise.resolve({ data: true, error: null }) : call('archiveUploadBytes', e.path, e.file);
        return up.then(function (r) {
          if (r.error && !alreadyStored(r.error)) { e.failed = 'upload'; e.error = r.error; say(e, 'failed'); return null; }
          e.uploaded = true;
          return call('archiveMarkStored', e.fileId).then(function (m) {
            if (m.error) { e.failed = 'mark'; e.error = m.error; say(e, 'failed'); return; }
            var d = m.data || {};
            e.done = true; e.state = d.state === 'reused' ? 'reused' : 'stored';
            sum[e.state]++;
            say(e, e.state, d);
          });
        });
      });
    }).then(function () {
      todo.forEach(function (e) { if (!e.done) sum.failed++; });
      return sum;
    });
  }
  // a dropped DataTransfer → [{file, folder, name}] (folders walked through webkitGetAsEntry; loose files as they are)
  function readDrop(dt) {
    var items = dt && dt.items ? Array.prototype.slice.call(dt.items) : [];
    var entries = items.map(function (it) { return it && typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null; }).filter(Boolean);
    if (!entries.length) {
      var fl = dt && dt.files ? Array.prototype.slice.call(dt.files) : [];
      return Promise.resolve(fl.map(function (f) { return { file: f, folder: folderOf(f.webkitRelativePath || ''), name: f.name }; }));
    }
    var out = [];
    function walk(entry, path) {
      if (!entry) return Promise.resolve();
      if (entry.isFile) {
        return new Promise(function (res) {
          entry.file(function (f) { out.push({ file: f, folder: path.slice(0, 255), name: f.name }); res(); }, function () { res(); });
        });
      }
      if (entry.isDirectory) {
        var reader = entry.createReader(), here = path ? path + '/' + entry.name : entry.name;
        return new Promise(function (res) {
          var all = [];
          (function more() {
            reader.readEntries(function (batch) {
              if (!batch || !batch.length) { res(all); return; }
              all = all.concat(Array.prototype.slice.call(batch));
              more();
            }, function () { res(all); });
          })();
        }).then(function (kids) {
          return kids.reduce(function (p, k) { return p.then(function () { return walk(k, here); }); }, Promise.resolve());
        });
      }
      return Promise.resolve();
    }
    return entries.reduce(function (p, e) { return p.then(function () { return walk(e, ''); }); }, Promise.resolve()).then(function () { return out; });
  }
  function fromInput(files) {
    return Array.prototype.slice.call(files || []).map(function (f) { return { file: f, folder: folderOf(f.webkitRelativePath || ''), name: f.name }; });
  }

  /* ------------------------------------------------------------------ the view */
  function render(root, api, param) {
    var U = Ops.ui;
    if (!U) return;
    var el = U.el, sc = U.scope(root);
    U.clear(root);
    root.classList.add('ops-view', 'arc-view');
    if (!U.can(api, 'opsWriter')) { root.appendChild(U.emptyState('alert', null, U.t('forbidden'))); return; }
    if (param && UUID_RE.test(param)) return renderBatch(root, api, param, U, el, sc);
    LAST_BATCH = null;
    // owner decision 2026-12-14: «معاملة جديدة» → «معاملة منتهية (أرشيف)» lands on #archive_entry/new: the list
    // paints behind and the new-batch dialog opens at once (cancelled → the hash goes back to the plain list, no reopen on reload)
    if (param === 'new') {
      var listP = renderBatches(root, api, U, el, sc);
      Promise.resolve(openNewBatch(api, U, el)).then(null, function () { /* the dialog shows its own errors */ }).then(function () {
        try { if (location.hash === '#archive_entry/new' && window.history && history.replaceState) history.replaceState(null, '', '#archive_entry'); } catch (e) { /* ignore */ }
      });
      return listP;
    }
    return renderBatches(root, api, U, el, sc);
  }

  function badge(U, tone, text, attrs) {
    var b = U.pill(tone, text);
    Object.keys(attrs || {}).forEach(function (k) { b.setAttribute(k, attrs[k]); });
    return b;
  }
  function mono(el, v, cls) { return el('bdi', { dir: 'ltr', class: 'arc-mono' + (cls ? ' ' + cls : ''), text: String(v) }); }
  function dateNode(el, d) {
    if (!d) return null;
    return el('span', { class: 'arc-date' }, [el('bdi', { dir: 'ltr', class: 'arc-greg', text: d.g }),
      d.h ? el('span', { class: 'arc-hijri' }, [' · ', el('bdi', { dir: 'ltr', text: d.h }), ' ' + T('hijri_mark')]) : null]);
  }
  function errText(U, api, e) {
    var c = errCode(e);
    if (c && has('err_' + c)) return T('err_' + c);
    return U.errMsg(e, api);
  }
  function branchesFor(api) {
    return (api && Array.isArray(api.branches) ? api.branches : []).filter(function (b) {
      try { return typeof api.can !== 'function' || api.can('opsWriter', b.id); } catch (e) { return true; }
    });
  }
  function branchLabel(b) { return (isEn() && b.name_en) || b.name_ar || b.code || String(b.id).slice(0, 8); }

  /* ---- the batches ---- */
  function renderBatches(root, api, U, el, sc) {
    var body = el('div', { class: 'arc-body' });
    var newBtn = U.btn(T('batch_new'), 'btn-primary', function () { openNewBatch(api, U, el); }, { 'data-act': 'arc-new-batch' });
    root.appendChild(U.head(T('nav_title'), T('sub'), [newBtn]));
    root.appendChild(body);
    U.loadingInto(body);
    return U.call(api, 'archiveListBatches', api.orgId || null, {}).then(function (r) {
      if (!sc.alive()) return;
      U.doneLoading(body);
      if (r.error) { body.appendChild(U.errorState(api, r.error, function () { renderBatches(U.clear(root), api, U, el, U.scope(root)); })); return; }
      var rows = Array.isArray(r.data) ? r.data : U.rowsOf(r.data);
      if (!rows.length) {
        body.appendChild(U.card(null, U.emptyState('inbox', T('batches_empty_title'), T('batches_empty_text'),
          [U.btn(T('batch_new'), 'btn-primary', function () { openNewBatch(api, U, el); }, { 'data-act': 'arc-new-batch-empty' })])));
        return;
      }
      var trs = rows.map(function (b) {
        var p = b.progress || {}, x = progressParts(p);
        var state = b.status === 'paused' ? T('batch_paused', { why: pauseText(b.pause_reason) }) : T(b.status === 'closed' ? 'batch_closed' : 'batch_open_state');
        var open = U.btn(T('batch_open'), 'btn-secondary', function () { U.go(api, '#archive_entry/' + b.id); }, { 'data-act': 'arc-open-batch' });
        var tr = el('tr', { class: 'arc-batch-row' + (b.status === 'closed' ? ' is-muted' : ''), 'data-batch': b.id }, [
          U.td([el('span', { class: 'cell-main', text: b.title || '' }), b.is_trial ? [' ', badge(U, 'info', T('trial'), { 'data-trial': '1' })] : null]),
          U.td(b.branch_name || ''),
          U.td(state),
          U.td(el('span', { class: 'arc-batch-progress', text: progressText(p) + (x.files ? ' · ' + T('files_n', { n: digits(x.files) }) : '') })),
          U.td(b.created_at ? U.fmtDate(b.created_at, false, api) : ''),
          U.td(open)
        ]);
        return tr;
      });
      body.appendChild(U.card(T('batches_title'), U.table([T('c_title'), T('c_branch'), T('c_state'), T('c_progress'), T('c_created'), ''], trs, { caption: T('batches_title') }),
        null, { flush: true, cls: 'arc-batches-card' }));
    });
  }
  function openNewBatch(api, U, el) {
    var brs = branchesFor(api);
    var fields = [{ name: 'title', label: T('f_title'), type: 'text', required: true, max: 120, full: true, placeholder: T('f_title_ph') }];
    if (brs.length > 1) fields.push({ name: 'branch_id', label: T('f_branch'), type: 'select', required: true, full: true, value: '',
      options: [['', T('f_branch_pick')]].concat(brs.map(function (b) { return [b.id, branchLabel(b)]; })) });
    // trial batches (dummy files) are a staging tool: never offered in production
    if (!isProd()) fields.push({ name: 'is_trial', label: T('f_trial'), type: 'checkbox', hint: T('f_trial_hint'), full: true });
    var made = null;
    return U.formModal({ title: T('batch_new'), intro: T('batch_new_intro'), submitText: T('batch_create'), fields: fields,
      fieldMap: { title: 'title', branch_id: 'branch_id' },
      submit: function (v) {
        var p = { orgId: api.orgId || null, title: String(v.title || '').trim(), branchId: UUID_RE.test(v.branch_id || '') ? v.branch_id : (brs.length === 1 ? brs[0].id : undefined),
          isTrial: !!v.is_trial };
        p.idempotencyKey = U.idemKey(api, 'arc-new-batch', p);
        return U.call(api, 'archiveCreateBatch', p).then(function (r) { U.idemSettle('arc-new-batch', r.error); if (!r.error) made = r.data; return r; });
      } }).then(function (b) {
      b = b || made;
      if (b && UUID_RE.test(b.id || '')) U.go(api, '#archive_entry/' + b.id);
    });
  }

  /* ---- one batch ---- */
  function renderBatch(root, api, batchId, U, el, sc) {
    if (LAST_BATCH !== batchId) { ST = { filter: 'all', q: '', offset: 0 }; CF_STATE = null; LAST_BATCH = batchId; }
    var M = (api && api.MarsaApi) || window.MarsaApi || {};
    var Q = window.MarsaArcQueue || null;
    var K = Ops.dftKit || null;
    var canFin = U.can(api, 'finRead'), canTransport = U.can(api, 'transportWriter');
    var batch = null, progress = null, rows = [], invMap = {}, listTotal = 0, provider = null, providerLabel = null;
    var running = false, unavailable = false, refreshTimer = null, ingesting = false, entries = [], current = null;

    var back = el('a', { class: 'arc-back', href: '#archive_entry', text: T('back_batches') });
    var headBox = el('div', { class: 'arc-head-box' });
    var progBox = el('section', { class: 'arc-progress', 'aria-live': 'polite', 'aria-label': T('progress_aria') });
    var noteBox = el('div', { class: 'arc-notes' });
    var dropBox = el('section', { class: 'arc-drop-card' });
    var main = el('div', { class: 'arc-main' });
    root.appendChild(back);
    root.appendChild(headBox);
    root.appendChild(progBox);
    root.appendChild(noteBox);
    root.appendChild(dropBox);
    root.appendChild(main);

    function alive() {
      if (sc.alive()) return true;
      if (running && Q && typeof Q.stop === 'function') { try { Q.stop(); } catch (e) { /* ignore */ } }
      running = false;
      return false;
    }
    function call() { return U.call.apply(null, [api].concat(Array.prototype.slice.call(arguments))); }

    /* ---- the progress bar ---- */
    function drawProgress() {
      U.clear(progBox);
      var x = progressParts(progress || {});
      var pct = percent(progress || {});
      var bar = el('div', { class: 'arc-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': T('progress_aria') },
        el('div', { class: 'arc-bar-fill' }));
      bar.firstChild.style.width = pct + '%';
      var acts = [];
      if (batch && batch.status !== 'closed') {
        if (x.paused) acts.push(U.btn(T('resume'), 'btn-primary', function () { resume(); }, { 'data-act': 'arc-resume' }));
        else acts.push(U.btn(T('pause'), 'btn-secondary', function () { pause(); }, { 'data-act': 'arc-pause' }));
      }
      progBox.appendChild(el('div', { class: 'arc-progress-row' }, [
        el('div', { class: 'arc-progress-text' }, [
          el('p', { class: 'arc-progress-main', 'data-arc': 'progress-main', text: progressText(progress || {}) }),
          el('p', { class: 'arc-progress-files text-xs text-muted', 'data-arc': 'progress-files', text: filesText(progress || {}) })
        ]),
        el('div', { class: 'arc-progress-acts' }, acts)
      ]));
      progBox.appendChild(bar);
      var state = '';
      if (batch && batch.status === 'closed') state = T('batch_closed_note');
      else if (x.paused) state = x.reason === 'quota' ? T('paused_quota') : x.reason === 'budget' ? T('paused_budget') : T('paused_staff');
      else if (unavailable) state = T('reading_unavailable');
      else if (running) state = T('reading_now');
      else if (x.queued + x.readingFiles > 0) state = T('reading_waits');
      if (state) progBox.appendChild(el('p', { class: 'arc-progress-state' + (x.paused || unavailable ? ' is-warn' : ''), 'data-arc': 'progress-state', role: 'status', text: state }));
    }
    function refresh(withList) {
      return call('archiveProgress', batchId).then(function (r) {
        if (!alive()) return;
        if (!r.error && r.data) {
          progress = r.data;
          if (batch) { batch.status = r.data.status || batch.status; batch.pause_reason = r.data.pause_reason; }
          drawProgress();
        }
        if (withList && !current) return loadList();
      });
    }
    function refreshSoon() {
      if (refreshTimer) return;
      refreshTimer = setTimeout(function () { refreshTimer = null; if (alive()) refresh(!current); }, 600);
    }

    /* ---- the reading loop (arc-queue.js; only while this page is open) ---- */
    function startReading() {
      if (running || !batch || batch.status !== 'open') return;
      if (!Q || typeof Q.run !== 'function') { unavailable = true; drawProgress(); return; }
      var x = progressParts(progress || {});
      if (x.queued + x.readingFiles === 0) return;
      running = true;
      drawProgress();
      var p;
      try {
        p = Q.run(batchId, {
          api: M, orgId: api.orgId || null,
          onProgress: function () { if (alive()) refreshSoon(); },
          // arc-queue reports onState({state, reason}); an older (string, info) form is also accepted
          onState: function (s, info) {
            if (!alive()) return;
            if (s && typeof s === 'object') { info = { code: s.reason }; s = s.state; }
            var code = info && (info.code || info.error_code);
            if (s === 'unavailable' || code === 'bad_request' || code === 'reading_unavailable') unavailable = true;
            if (s === 'paused' || s === 'stopped' || s === 'done' || s === 'idle' || s === 'unavailable' || s === 'error') running = false;
            refreshSoon();
          }
        });
      } catch (e) { p = null; running = false; }
      Promise.resolve(p).then(function () { running = false; if (alive()) refresh(true); }, function () { running = false; if (alive()) refresh(true); });
    }
    function pause() {
      return call('archivePause', batchId).then(function (r) {
        if (!alive()) return;
        if (r.error) { U.toast(api, errText(U, api, r.error), 'danger'); return; }
        // the server batch is already paused above: only stop claiming here (Q.pause would pause it a second time)
        if (Q && typeof Q.stop === 'function') { try { Q.stop(); } catch (e) { /* ignore */ } }
        running = false;
        if (r.data) { batch = Object.assign({}, batch, r.data); }
        U.toast(api, T('paused_toast'), 'success');
        return refresh(false);
      });
    }
    function resume() {
      return call('archiveResume', batchId).then(function (r) {
        if (!alive()) return;
        if (r.error) { U.toast(api, errText(U, api, r.error), 'danger'); return; }
        if (r.data) { batch = Object.assign({}, batch, r.data); }
        batch.status = 'open';
        return refresh(false).then(function () { startReading(); });
      });
    }

    /* ---- the head and the notes ---- */
    function drawHead() {
      U.clear(headBox);
      var acts = [];
      if (batch.status !== 'closed') acts.push(U.btn(T('batch_close'), 'btn-ghost', function () { closeBatch(); }, { 'data-act': 'arc-close' }));
      headBox.appendChild(U.head(batch.title || T('nav_title'), T('batch_sub'), acts));
      U.clear(noteBox);
      if (batch.is_trial) noteBox.appendChild(U.alertBox('info', T('trial_note')));
    }
    function closeBatch() {
      return U.confirm(api, { title: T('close_title'), text: T('close_text'), okText: T('batch_close') }).then(function (yes) {
        if (!yes) return;
        return call('archiveClose', batchId).then(function (r) {
          if (!alive()) return;
          if (r.error) { U.toast(api, errText(U, api, r.error), 'danger'); return; }
          if (Q && typeof Q.stop === 'function') { try { Q.stop(); } catch (e) { /* ignore */ } }
          running = false;
          batch = Object.assign({}, batch, r.data || {}, { status: 'closed' });
          drawHead(); drawDrop(); refresh(true);
        });
      });
    }

    /* ---- the drop zone + the upload list ---- */
    var upBody = null, upSum = null;
    function drawDrop() {
      U.clear(dropBox);
      if (batch.status === 'closed') return;
      var dirIn = el('input', { type: 'file', multiple: true, class: 'arc-file-input', 'data-arc': 'dir-input', tabindex: '-1', 'aria-hidden': 'true' });
      dirIn.setAttribute('webkitdirectory', '');
      dirIn.setAttribute('directory', '');
      var fileIn = el('input', { type: 'file', multiple: true, class: 'arc-file-input', 'data-arc': 'file-input', tabindex: '-1', 'aria-hidden': 'true',
        accept: 'application/pdf,image/*' });
      dirIn.addEventListener('change', function () { addEntries(fromInput(dirIn.files)); dirIn.value = ''; });
      fileIn.addEventListener('change', function () { addEntries(fromInput(fileIn.files)); fileIn.value = ''; });
      var zone = el('div', { class: 'arc-drop', tabindex: '0', role: 'group', 'aria-label': T('drop_aria'), 'data-arc': 'drop' }, [
        U.icon('file', 'arc-drop-icon'),
        el('p', { class: 'arc-drop-title', text: T('drop_title') }),
        el('p', { class: 'arc-drop-hint text-xs text-muted', text: T('drop_hint') }),
        el('div', { class: 'arc-drop-acts' }, [
          U.btn(T('pick_folder'), 'btn-secondary', function () { if (typeof dirIn.click === 'function') dirIn.click(); }, { 'data-act': 'arc-pick-folder' }),
          U.btn(T('pick_files'), 'btn-ghost', function () { if (typeof fileIn.click === 'function') fileIn.click(); }, { 'data-act': 'arc-pick-files' })
        ]),
        dirIn, fileIn
      ]);
      zone.addEventListener('dragover', function (e) { if (e && e.preventDefault) e.preventDefault(); zone.classList.add('is-over'); });
      zone.addEventListener('dragleave', function () { zone.classList.remove('is-over'); });
      zone.addEventListener('drop', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        zone.classList.remove('is-over');
        readDrop(e && e.dataTransfer).then(function (list) { if (alive()) addEntries(list); });
      });
      upSum = el('p', { class: 'arc-up-sum text-xs', 'data-arc': 'up-sum', role: 'status', 'aria-live': 'polite' });
      upBody = el('tbody');
      var upTable = el('div', { class: 'arc-up-wrap', hidden: true }, el('table', { class: 'table adm-table arc-up-table' }, [
        el('caption', { class: 'ops-sr', text: T('up_caption') }),
        el('thead', null, el('tr', null, [T('c_folder'), T('c_file'), T('c_size'), T('c_saved'), ''].map(function (h) { return el('th', { scope: 'col', text: h }); }))),
        upBody
      ]));
      dropBox.appendChild(U.card(T('drop_card'), [zone, upSum, upTable], null, { cls: 'arc-drop-box' }));
      redrawUploads();
    }
    function upStateNode(e) {
      var s = e.state || 'waiting';
      if (e.failed) s = 'failed';
      var tone = s === 'stored' || s === 'reused' ? 'success' : s === 'failed' || s === 'too_big' ? 'danger' : s === 'duplicate' ? 'neutral' : 'neutral';
      var b = badge(U, tone, T('up_' + s), { 'data-up': s });
      return b;
    }
    function redrawUploads() {
      if (!upBody) return;
      U.clear(upBody);
      var wrap = upBody.parentNode && upBody.parentNode.parentNode;
      if (wrap) wrap.hidden = !entries.length;
      entries.forEach(function (e) {
        var retry = e.failed && !e.done ? U.btn(T('retry'), 'btn-secondary', function () { runIngest(); }, { 'data-act': 'arc-retry-upload' }) : null;
        var tr = el('tr', { class: 'arc-up-row', 'data-key': e.key }, [
          el('td', { class: 'arc-up-folder', text: e.folder || T('folder_root') }),
          el('td', { class: 'arc-up-name' }, el('bdi', { text: e.name })),
          el('td', { class: 'arc-up-size' }, el('bdi', { dir: 'ltr', text: fmtSize(e.file && e.file.size) })),
          el('td', { class: 'arc-up-state' }, [upStateNode(e), e.failed && !e.done ? el('span', { class: 'arc-up-why text-xs', text: ' ' + T('up_failed_note') }) : null]),
          el('td', null, retry)
        ]);
        e.tr = tr;
        upBody.appendChild(tr);
      });
      drawUpSum();
    }
    function drawUpSum() {
      if (!upSum) return;
      var n = { all: entries.length, stored: 0, failed: 0, dup: 0, big: 0, busy: 0 };
      entries.forEach(function (e) {
        if (e.done && (e.state === 'stored' || e.state === 'reused')) n.stored++;
        else if (e.state === 'duplicate') n.dup++;
        else if (e.state === 'too_big') n.big++;
        else if (e.failed) n.failed++;
        else n.busy++;
      });
      upSum.textContent = n.all ? T('up_sum', { n: digits(n.all), s: digits(n.stored), d: digits(n.dup), f: digits(n.failed + n.big) }) : '';
      upSum.className = 'arc-up-sum text-xs' + (n.failed + n.big ? ' is-warn' : '');
    }
    function setState(e) {
      if (!e.tr || !e.tr.parentNode) return redrawUploads();
      var cell = e.tr.querySelector('.arc-up-state');
      if (cell) { U.clear(cell); cell.appendChild(upStateNode(e)); if (e.failed && !e.done) cell.appendChild(el('span', { class: 'arc-up-why text-xs', text: ' ' + T('up_failed_note') })); }
      var last = e.tr.children[e.tr.children.length - 1];
      if (last) { U.clear(last); if (e.failed && !e.done) last.appendChild(U.btn(T('retry'), 'btn-secondary', function () { runIngest(); }, { 'data-act': 'arc-retry-upload' })); }
      drawUpSum();
    }
    var keySeq = 0;
    function addEntries(list) {
      var fresh = (list || []).filter(function (x) { return x && x.file && !isJunk(x.name || x.file.name, x.file.size); });
      if (!fresh.length) { if (upSum) upSum.textContent = T('drop_nothing'); return Promise.resolve(); }
      fresh.forEach(function (x) { keySeq++; entries.push({ key: 'f' + keySeq, file: x.file, folder: x.folder || '', name: x.name || x.file.name, state: 'waiting' }); });
      redrawUploads();
      return runIngest();
    }
    function runIngest() {
      if (ingesting) return Promise.resolve();
      ingesting = true;
      var sha = M.util && typeof M.util.sha256Hex === 'function' ? M.util.sha256Hex : function () { return Promise.reject(new Error('sha')); };
      return ingest(call, sha, batchId, entries, function (e, s) {
        if (!alive()) return;
        if (s !== 'failed') { e.state = s; if (s !== 'saving' && s !== 'hashing') e.failed = null; }
        setState(e);
      }).then(function (sum) {
        ingesting = false;
        if (!alive()) return;
        if (sum.failed || sum.too_big) U.toast(api, T('up_some_failed', { n: digits(sum.failed + sum.too_big) }), 'warning');
        else U.toast(api, T('up_done', { n: digits(sum.stored + sum.reused) }), 'success');
        return call('archiveRegroup', batchId).then(function (r) {
          if (!alive()) return;
          if (!r.error && r.data) { progress = r.data; drawProgress(); }
          return refresh(true);
        }).then(function () { if (alive()) startReading(); });
      }, function () { ingesting = false; });
    }

    /* ---- the review queue ---- */
    var listHost = null;
    function loadList() {
      if (!listHost || !listHost.parentNode) { U.clear(main); listHost = el('div', { class: 'arc-queue' }); main.appendChild(listHost); drawQueueShell(); }
      var f = { limit: PAGE, offset: ST.offset || 0 };
      var s = filterStatus(ST.filter); if (s) f.status = s;
      var q = String(ST.q || '').trim(); if (q.length >= 2) f.q = q.slice(0, 100);
      U.loadingInto(tableBox);
      return call('archiveListGroups', batchId, f).then(function (r) {
        if (!alive()) return;
        U.doneLoading(tableBox);
        if (r.error) { tableBox.appendChild(U.errorState(api, r.error, function () { loadList(); })); return; }
        var d = r.data || {};
        rows = Array.isArray(d.rows) ? d.rows : [];
        listTotal = d.total != null ? num(d.total) : rows.length;
        provider = d.provider || null; providerLabel = d.provider_label || null;
        if (K && typeof K.setAcct === 'function') { try { K.setAcct(providerLabel, provider); } catch (e) { /* ignore */ } }
        drawChips();
        var ids = rows.filter(function (x) { return (x.status === 'approved' || x.status === 'attached') && UUID_RE.test(x.transaction_id || ''); })
          .map(function (x) { return x.transaction_id; });
        if (!canFin || !ids.length) { invMap = {}; drawTable(); return; }
        return call('txInvoiceStatusBulk', ids).then(function (b) {
          if (!alive()) return;
          invMap = {};
          (b.error ? [] : U.rowsOf(b.data)).forEach(function (x) { if (x && x.transaction_id) invMap[x.transaction_id] = x; });
          drawTable();
        });
      });
    }
    var chipsBox = null, toolsBox = null, tableBox = null, countP = null;
    function drawQueueShell() {
      chipsBox = el('div', { class: 'arc-chips', role: 'group', 'aria-label': T('filter_aria') });
      var search = U.searchBox(ST.q, T('search'), function (v) {
        var s = String(v || '').slice(0, 100), t = s.trim();
        if (t.length === 1) return;
        ST.q = s; ST.offset = 0; loadList();
      });
      var inp = search.querySelector('input'); if (inp) inp.setAttribute('placeholder', T('search_ph'));
      countP = el('span', { class: 'arc-count text-xs text-muted', 'aria-live': 'polite' });
      var refreshBtn = U.btn(T('refresh'), 'btn-ghost', function () { refresh(true); }, { 'data-act': 'arc-refresh' });
      toolsBox = el('div', { class: 'arc-tools' }, [chipsBox, el('div', { class: 'arc-search' }, search), countP, refreshBtn]);
      tableBox = el('div', { class: 'arc-table' });
      tableBox.addEventListener('click', onRowClick);
      listHost.appendChild(U.card(T('queue_title'), [toolsBox, tableBox], null, { cls: 'arc-queue-card', sub: T('queue_sub') }));
    }
    function drawChips() {
      if (!chipsBox) return;
      U.clear(chipsBox);
      var g = (progress && progress.groups) || {};
      var counts = { all: num(g.total), review: num(g.review), conflict: num(g.conflict), ready: num(g.ready), approved: num(g.approved) };
      FILTERS.forEach(function (k) {
        var on = ST.filter === k;
        var b = el('button', { type: 'button', class: 'chip lrpt-chip arc-chip' + (on ? ' is-active' : ''), 'aria-pressed': String(on), 'data-filter': k,
          text: T('flt_' + k) + ' (' + digits(counts[k]) + ')' });
        b.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); ST.filter = k; ST.offset = 0; loadList(); });
        chipsBox.appendChild(b);
      });
    }
    function acctTitle() {
      if (K && typeof K.acctName === 'function') { try { var n = K.acctName(); if (n) return n; } catch (e) { /* ignore */ } }
      return providerLabel || T('acct_default');
    }
    function attentionNode(issues) {
      var a = attention(issues, 2);
      if (!a.total) return el('span', { class: 'text-muted', text: T('att_none') });
      var box = el('ul', { class: 'arc-att' });
      a.shown.forEach(function (i) { box.appendChild(issueLi(i)); });
      if (a.more) box.appendChild(el('li', { class: 'arc-att-more text-xs text-muted', text: T('att_more', { n: digits(a.more) }) }));
      return box;
    }
    function issueLi(i) {
      var p = issueParts(i), tone = LEVEL_TONE[i.level] || 'neutral';
      var li = el('li', { class: 'arc-issue arc-lv-' + (LEVEL_TONE[i.level] ? i.level : 'note'), 'data-issue': i.code }, [
        el('span', { class: 'ops-sr', text: T('lv_' + (LEVEL_TONE[i.level] ? i.level : 'note')) + ': ' }),
        el('span', { class: 'arc-issue-text', text: p.text })
      ]);
      if (p.codes && p.codes.length) {
        li.appendChild(document.createTextNode(': '));
        p.codes.forEach(function (c, k) { if (k) li.appendChild(document.createTextNode(sep())); li.appendChild(mono(el, c)); });
      }
      li.setAttribute('data-tone', tone);
      return li;
    }
    function ctrNodes(list0) {
      var l = list(list0);
      if (!l.length) return U.NONE;
      var out = [];
      l.slice(0, 2).forEach(function (c, k) { if (k) out.push(el('br')); out.push(mono(el, fmtCtr(c))); });
      if (l.length > 2) out.push(el('span', { class: 'arc-more text-xs text-muted', text: ' ' + T('more_n', { n: digits(l.length - 2) }) }));
      return out;
    }
    var COLS = null;
    function columns() {
      return [
        { key: 'seq', label: T('c_tx'), type: 'int', value: function (x) { return num(x.seq); }, filter: false },
        { key: 'status', label: T('c_status'), type: 'text', value: function (x) { return statusWord(x.status); } },
        { key: 'attention', label: T('c_attention'), type: 'text', value: function (x) { var a = attention(x.issues, 99); return a.shown.map(issueText).join(sep()); }, filter: false },
        { key: 'bl', label: T('c_bl'), type: 'code', value: function (x) { return x.bl_number || ''; } },
        { key: 'containers', label: T('c_containers'), type: 'code', value: function (x) { return list(x.containers).map(fmtCtr).join(' '); } },
        { key: 'client', label: T('c_client'), type: 'text', value: function (x) { return x.client && x.client.name ? x.client.name : ''; } },
        { key: 'acct', label: acctTitle(), type: 'text', value: function (x) { return invoiceCell(x, invMap[x.transaction_id], canFin).text; } }
      ];
    }
    var cf = null;
    function drawTable() {
      U.clear(tableBox);
      countP.textContent = T('groups_n', { n: digits(listTotal) });
      if (!rows.length) {
        var x = progressParts(progress || {});
        tableBox.appendChild(U.emptyState('inbox', x.files ? T('queue_empty_title') : T('queue_nofiles_title'), x.files ? T('queue_empty_text') : T('queue_nofiles_text'), null, true));
        return;
      }
      COLS = columns();
      var CFm = window.MarsaColFilter;
      cf = null;
      if (CFm && typeof CFm.create === 'function') {
        cf = CFm.create({ id: 'arc', columns: COLS, onChange: function () { CF_STATE = cf.state(); paint(); } });
        cf.setRows(rows);
        if (CF_STATE) cf.setState(CF_STATE).setRows(rows);
      }
      paint();
    }
    function paint() {
      var old = tableBox.querySelector('.arc-table-wrap');
      if (old) tableBox.removeChild(old);
      var shown = cf ? cf.apply(rows) : rows;
      if (cf && cf.active()) countP.textContent = T('cf_shown', { n: digits(shown.length), m: digits(rows.length) });
      var head = el('tr', null, COLS.map(function (c) {
        return el('th', { scope: 'col', class: 'arc-th-' + c.key }, [el('span', { text: c.label }), cf && c.filter !== false ? cf.button(c.key) : null]);
      }));
      var trs = shown.map(function (x) {
        var inv = invoiceCell(x, invMap[x.transaction_id], canFin);
        var tone = statusTone(x.status);
        return el('tr', { class: 'arc-row arc-tone-' + tone + ' is-clickable', 'data-group': x.id, 'data-status': x.status }, [
          el('td', { class: 'arc-c-tx' }, [
            el('a', { class: 'arc-open', href: '#archive_entry/' + batchId, 'data-open': x.id, text: T('tx_seq', { n: digits(x.seq) }) }),
            list(x.folder_hint).length ? el('span', { class: 'cell-sub arc-folder', text: list(x.folder_hint)[0] }) : null,
            x.tx_ref ? el('span', { class: 'cell-sub' }, mono(el, x.tx_ref)) : null
          ]),
          el('td', { class: 'arc-c-status' }, badge(U, tone, statusWord(x.status), { 'data-status-word': x.status })),
          el('td', { class: 'arc-c-att' }, attentionNode(x.issues)),
          el('td', { class: 'arc-c-num' }, x.bl_number ? mono(el, x.bl_number) : U.NONE),
          el('td', { class: 'arc-c-num' }, ctrNodes(x.containers)),
          el('td', { class: 'arc-c-client' }, x.client && x.client.name ? el('bdi', { text: x.client.name }) : el('span', { class: 'text-muted', text: T('client_none') })),
          el('td', { class: 'arc-c-acct' }, [inv.tone ? badge(U, inv.tone, inv.text, { 'data-inv': '1' }) : el('span', { text: inv.text }),
            inv.no ? el('span', { class: 'cell-sub' }, mono(el, inv.no)) : null])
        ]);
      });
      var wrap = el('div', { class: 'table-wrap arc-table-wrap' }, el('table', { class: 'table adm-table arc-queue-table' }, [
        el('caption', { class: 'ops-sr', text: T('queue_title') }), el('thead', null, head), el('tbody', null, trs)]));
      tableBox.appendChild(wrap);
      if (listTotal > rows.length || (ST.offset || 0) > 0) {
        var pg = el('div', { class: 'arc-pager' });
        if ((ST.offset || 0) > 0) pg.appendChild(U.btn(T('prev'), 'btn-ghost', function () { ST.offset = Math.max(0, (ST.offset || 0) - PAGE); loadList(); }, { 'data-act': 'arc-prev' }));
        if ((ST.offset || 0) + rows.length < listTotal) pg.appendChild(U.btn(T('next_page'), 'btn-ghost', function () { ST.offset = (ST.offset || 0) + PAGE; loadList(); }, { 'data-act': 'arc-next' }));
        tableBox.appendChild(pg);
      }
    }
    function onRowClick(e) {
      var tg = e && e.target;
      if (!tg || typeof tg.closest !== 'function') return;
      var a = tg.closest('a.arc-open');
      var tr = tg.closest('tr');
      if (!tr || !tr.getAttribute('data-group')) return;
      if (!a) { for (var i = 0; i < ROW_SKIP.length; i++) { var m = tg.closest(ROW_SKIP[i]); if (m && tr.contains(m)) return; } }
      if (e.preventDefault) e.preventDefault();
      openGroup(tr.getAttribute('data-group'));
    }

    /* ---- one group ---- */
    var detail = null;
    function openGroup(id) {
      current = id;
      U.clear(main);
      listHost = null;
      var box = el('div', { class: 'arc-group', 'data-group-view': id });
      main.appendChild(box);
      U.loadingInto(box);
      return call('archiveGetGroup', id).then(function (r) {
        if (!alive() || current !== id) return;
        U.doneLoading(box);
        if (r.error) { box.appendChild(U.errorState(api, r.error, function () { openGroup(id); })); box.appendChild(backToQueue()); return; }
        detail = r.data || {};
        drawGroup(box, detail);
      });
    }
    function backToQueue() {
      return U.btn(T('back_queue'), 'btn-ghost', function () { current = null; detail = null; U.clear(main); listHost = null; loadList(); refresh(false); }, { 'data-act': 'arc-back-queue' });
    }
    function reloadGroup(msg, tone) {
      if (msg) U.toast(api, msg, tone || 'success');
      refresh(false);
      return openGroup(current);
    }
    function onWrite(r) {
      if (!alive()) return false;
      if (r.error) {
        if (errCode(r.error) === 'MRS_ARCHIVE_STALE') { reloadGroup(T('err_MRS_ARCHIVE_STALE'), 'warning'); return false; }
        U.toast(api, errText(U, api, r.error), 'danger');
        return false;
      }
      return true;
    }
    function drawGroup(box, d) {
      var g = d.group || {}, files = Array.isArray(d.files) ? d.files : [];
      var version = g.version, frozen = g.status === 'approved' || g.status === 'attached' || g.status === 'skipped';
      var fileById = {};
      files.forEach(function (f) { fileById[f.id] = f; });
      var nxt = nextGroup(rows, g.id);
      var nav = el('div', { class: 'arc-group-nav' }, [backToQueue(),
        nxt ? U.btn(T('next_group', { n: digits(nxt.seq) }), 'btn-ghost', function () { openGroup(nxt.id); }, { 'data-act': 'arc-next-group' }) : null]);
      box.appendChild(nav);

      // the head: name, status word + colour, every issue in words
      var tone = statusTone(g.status);
      box.appendChild(el('div', { class: 'arc-group-head' }, [
        el('h3', { class: 'arc-group-title', text: T('tx_seq', { n: digits(g.seq) }) }),
        badge(U, tone, statusWord(g.status), { 'data-status-word': g.status }),
        g.is_trial ? badge(U, 'info', T('trial'), { 'data-trial': '1' }) : null
      ]));
      var iss = issueList(g.issues);
      if (iss.length) box.appendChild(el('ul', { class: 'arc-issues', 'aria-label': T('issues_aria') }, iss.map(issueLi)));

      // the one approval button (or the result)
      box.appendChild(approveCard(g, d, files));

      // the values side by side
      box.appendChild(valuesCard(g, d, frozen, version));
      box.appendChild(settingsCard(g, d, frozen, version));
      // the client
      box.appendChild(clientCard(g, d, frozen, version));
      // the steps with their document dates
      box.appendChild(stepsCard(d, fileById));
      // «موجودة في النظام»
      if (!frozen && Array.isArray(d.duplicates) && d.duplicates.length) box.appendChild(dupCard(g, d, version));
      // the files
      box.appendChild(filesCard(g, d, files, frozen, version));
      if (!frozen) {
        box.appendChild(el('div', { class: 'arc-skip' }, U.btn(T('skip_group'), 'btn-ghost', function () { skipGroup(g); }, { 'data-act': 'arc-skip' })));
      }
    }
    function approveCard(g, d, files) {
      if (g.status === 'approved' || g.status === 'attached') {
        var link = UUID_RE.test(g.transaction_id || '') ? el('a', { class: 'arc-tx-link', href: '#txv/' + g.transaction_id }, [T('open_tx') + ' ', g.tx_ref ? mono(el, g.tx_ref) : null]) : null;
        return el('section', { class: 'arc-approve-box is-done', 'data-arc': 'approved' }, [
          U.alertBox('success', g.status === 'attached' ? T('attached_done') : T('approved_done')), link]);
      }
      if (g.status === 'skipped') return el('section', { class: 'arc-approve-box is-skipped' }, U.alertBox('info', T('skipped_done', { why: g.skipped_reason || '' })));
      var blk = blockerWords(d.blocking);
      var btn = el('button', { type: 'button', class: 'btn btn-primary btn-lg arc-approve', 'data-act': 'arc-approve', text: T('approve') });
      btn.disabled = blk.length > 0;
      btn.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        if (btn.disabled) return;
        // busy from the first click: a second click while the confirmation is open never asks (or approves) twice
        btn.disabled = true;
        approve(g, d, files, btn);
      });
      var kids = [el('div', { class: 'arc-approve-row' }, [btn, el('p', { class: 'arc-approve-hint text-xs text-muted', text: T('approve_hint') })])];
      if (blk.length) kids.push(el('ul', { class: 'arc-blockers', 'data-arc': 'blockers' }, blk.map(function (w) { return el('li', { text: w }); })));
      return el('section', { class: 'arc-approve-box' }, kids);
    }
    function approve(g, d, files, btn) {
      var live = files.filter(function (f) { return !f.hidden && !f.dup_of; }).length;
      var client = (g.client && g.client.name) || '';
      var text = T('approve_text', { n: digits(live), client: client, status: U.lab('operational_status', d.final_status || 'new', api) })
        + ' ' + (g.is_trial ? T('approve_text_trial') : d.has_declaration ? T('approve_text_acct', { acct: acctTitle() }) : T('approve_text_noacct'));
      return U.confirm(api, { title: T('approve_title'), text: text, okText: T('approve_ok') }).then(function (yes) {
        if (!yes) { btn.disabled = false; return; }
        if (!alive()) return;
        var scope = 'arc-approve:' + g.id, key = U.idemKey(api, scope, { v: g.version });
        return call('archiveApprove', g.id, g.version, key).then(function (r) {
          U.idemSettle(scope, r.error);
          if (!alive()) return;
          if (r.error) {
            btn.disabled = false;
            if (errCode(r.error) === 'MRS_ARCHIVE_STALE') { reloadGroup(T('err_MRS_ARCHIVE_STALE'), 'warning'); return; }
            var host = btn.parentNode && btn.parentNode.parentNode;
            if (host) host.appendChild(U.alertBox('danger', errText(U, api, r.error)));
            return;
          }
          var res = r.data || {};
          U.toast(api, T('approved_toast', { ref: res.ref || '' }), 'success');
          var host2 = btn.parentNode && btn.parentNode.parentNode;
          if (host2) {
            U.clear(host2);
            host2.className = 'arc-approve-box is-done';
            host2.setAttribute('data-arc', 'approved');
            host2.appendChild(U.alertBox('success', T('approved_result', { steps: digits(res.events_n), docs: digits(res.documents_n) })));
            host2.appendChild(el('p', { class: 'arc-opening text-xs', text: openingWord(res.opening) }));
            approvalWarnings(res).forEach(function (w) { host2.appendChild(U.alertBox('warning', w)); });
            if (UUID_RE.test(res.transaction_id || '')) host2.appendChild(el('a', { class: 'arc-tx-link', href: '#txv/' + res.transaction_id }, [T('open_tx') + ' ', res.ref ? mono(el, res.ref) : null]));
            var nx = nextGroup(rows, g.id);
            if (nx) host2.appendChild(U.btn(T('next_group', { n: digits(nx.seq) }), 'btn-secondary', function () { openGroup(nx.id); }, { 'data-act': 'arc-next-after' }));
          }
          rows.forEach(function (x) { if (x.id === g.id) { x.status = 'approved'; x.transaction_id = res.transaction_id; x.tx_ref = res.ref; } });
          refresh(false);
        });
      });
    }
    // the transaction settings (operation / mode / cargo) and a B/L number typed by staff
    function settingsCard(g, d, frozen, version) {
      var choices = (g && g.choices) || {};
      var rowsS = Object.keys(SETTINGS).map(function (k) {
        var cur = own(choices, k) && choices[k] ? choices[k].value : (d[k] || '');
        var sel = el('select', { class: 'form-control is-sm', name: 'arc-' + k, 'aria-label': T('set_' + k), 'data-arc': 'set-' + k },
          SETTINGS[k].map(function (v) { return el('option', { value: v, text: T('set_' + k + '_' + v) }); }));
        sel.value = SETTINGS[k].indexOf(cur) !== -1 ? cur : SETTINGS[k][0];
        sel.disabled = frozen;
        sel.addEventListener('change', function () {
          call('archiveChoose', g.id, version, k, sel.value, null).then(function (res) { if (onWrite(res)) reloadGroup(T('v_saved')); });
        });
        return el('label', { class: 'arc-set' }, [el('span', { class: 'text-xs text-muted', text: T('set_' + k) }), sel]);
      });
      var kids = [el('div', { class: 'arc-settings' }, rowsS)];
      if (!frozen) {
        var typed = own(choices, 'bl_number') && choices.bl_number && !choices.bl_number.file_id ? choices.bl_number.value : '';
        var inp = el('input', { type: 'text', class: 'form-control arc-mono', dir: 'ltr', maxlength: 40, value: typed || '', placeholder: T('bl_type_ph'),
          'aria-label': T('bl_type'), 'data-arc': 'bl-type', autocomplete: 'off', spellcheck: 'false' });
        var save = U.btn(T('bl_type_save'), 'btn-secondary', function () {
          var v = String(inp.value || '').trim().toUpperCase();
          if (!v) return;
          call('archiveChoose', g.id, version, 'bl_number', v, null).then(function (res) { if (onWrite(res)) reloadGroup(T('v_saved')); });
        }, { 'data-act': 'arc-bl-type' });
        kids.push(el('div', { class: 'arc-bl-type' }, [el('span', { class: 'text-xs text-muted', text: T('bl_type') }), inp, save]));
      }
      return U.card(T('set_title'), kids, null, { cls: 'arc-settings-card', sub: T('set_sub') });
    }
    function valuesCard(g, d, frozen, version) {
      var vals = (Array.isArray(d.values) ? d.values : []).filter(function (v) { return v && VALUE_KEYS.indexOf(v.key) !== -1 && Array.isArray(v.values) && v.values.length; });
      var choices = (g && g.choices) || {};
      var trs = vals.map(function (v) {
        var picked = own(choices, v.key) ? choices[v.key] : null;
        var state = v.agree ? badge(U, 'success', T('v_agree')) : picked ? badge(U, 'brand', T('v_picked')) : v.chosen ? badge(U, 'neutral', T('v_ref')) : badge(U, 'warning', T('v_choose'));
        var opts = el('div', { class: 'arc-v-opts', role: 'radiogroup', 'aria-label': keyWord(v.key) });
        var seen = {};
        v.values.forEach(function (o, k) {
          var sig = String(o.value).toUpperCase().replace(/\s+/g, '') + '|' + (o.corrected ? 1 : 0);
          var id = 'arc-v-' + v.key + '-' + k;
          var r = el('input', { type: 'radio', name: 'arc-v-' + v.key, id: id, value: String(o.value), 'data-key': v.key, 'data-file': o.file_id || '' });
          r.checked = sameValue(v.chosen, o.value);
          r.disabled = frozen;
          r.addEventListener('change', function () {
            if (!r.checked) return;
            call('archiveChoose', g.id, version, v.key, o.value, UUID_RE.test(o.file_id || '') ? o.file_id : null).then(function (res) { if (onWrite(res)) reloadGroup(T('v_saved')); });
          });
          var lab = el('label', { class: 'arc-v-opt' + (seen[sig] ? ' is-same' : ''), for: id }, [r, ' ',
            MONO_KEYS[v.key] ? mono(el, o.value) : el('bdi', { text: String(o.value) }),
            el('span', { class: 'arc-v-src text-xs text-muted', text: ' ' + kindWord(o.kind) }),
            o.corrected ? badge(U, 'info', T('corrected'), { title: T('printed', { v: o.printed || '' }), 'data-corrected': '1' }) : null,
            o.corrected && o.printed ? el('span', { class: 'ops-sr', text: T('printed', { v: o.printed }) }) : null
          ]);
          seen[sig] = 1;
          opts.appendChild(lab);
        });
        var clearBtn = picked && !frozen ? U.btn(T('v_clear'), 'btn-ghost', function () {
          call('archiveChoose', g.id, version, v.key, null, null).then(function (res) { if (onWrite(res)) reloadGroup(T('v_saved')); });
        }, { 'data-act': 'arc-v-clear' }) : null;
        return el('tr', { 'data-key': v.key }, [el('th', { scope: 'row', text: keyWord(v.key) }), el('td', null, opts), el('td', null, [state, clearBtn])]);
      });
      var summary = el('dl', { class: 'arc-facts' }, [
        el('dt', { text: T('k_bl_number') }), el('dd', null, d.bl_number ? mono(el, d.bl_number) : U.NONE),
        el('dt', { text: T('k_containers') }), el('dd', null, list(d.containers).length ? list(d.containers).map(function (c, k) { return [k ? ' ' : '', mono(el, fmtCtr(c))]; }) : U.NONE),
        el('dt', { text: T('k_declaration_number') }), el('dd', null, d.declaration_no ? mono(el, d.declaration_no) : U.NONE)
      ]);
      var body = [summary];
      if (trs.length) body.push(el('div', { class: 'table-wrap arc-v-wrap' }, el('table', { class: 'table adm-table arc-values' }, [
        el('caption', { class: 'ops-sr', text: T('values_title') }),
        el('thead', null, el('tr', null, [T('c_field'), T('c_values'), T('c_state')].map(function (h) { return el('th', { scope: 'col', text: h }); }))),
        el('tbody', null, trs)])));
      else body.push(el('p', { class: 'text-muted text-xs', text: T('values_none') }));
      return U.card(T('values_title'), body, null, { cls: 'arc-values-card', sub: T('values_sub') });
    }
    function clientCard(g, d, frozen, version) {
      var c = d.client || {}, cands = Array.isArray(c.candidates) ? c.candidates : [];
      var name = g.client && g.client.name;
      var method = c.method ? (has('cm_' + c.method) ? T('cm_' + c.method) : T('cm_other')) : '';
      var kids = [el('p', { class: 'arc-client-now', 'data-arc': 'client-now' }, name
        ? [el('strong', null, el('bdi', { text: name })), method ? el('span', { class: 'text-xs text-muted', text: ' — ' + method }) : null]
        : [el('span', { class: 'arc-client-missing', text: T('client_none_long') })])];
      if (g.is_trial) kids.push(el('p', { class: 'text-xs text-muted', text: T('trial_client') }));
      var CC = typeof window !== 'undefined' ? window.MarsaClientCombo : null;
      if (!frozen && CC && typeof CC.create === 'function') {
        // owner 2026-12-13 «بحث العميل في خانة واحدة»: one typing box; the reading's candidates (with their %) first, then the
        // clients matching what is typed (from the first letter); the choice is saved with «حفظ العميل» as before
        var pins = cands.filter(function (x) { return UUID_RE.test(x.client_id || ''); }).map(function (x) {
          return { id: x.client_id, name_ar: x.name_ar || '', name_en: x.name_en || '', __conf: x.confidence };
        });
        var nameOf = function (x) { return (isEn() && x.name_en) || x.name_ar || x.name_en || ''; };
        // a chosen id that is neither a candidate nor named starts empty (as the old <select> did): never a hidden, unseen pick
        var chosen = UUID_RE.test(c.chosen || '') ? pins.filter(function (x) { return x.id === c.chosen; })[0] || (name ? { id: c.chosen, name_ar: name } : null) : null;
        var msg2 = el('span', { class: 'text-xs text-muted', role: 'status' });
        var cc = CC.create({
          inputName: 'client_id', ariaLabel: T('client_pick'), placeholder: T('client_find_ph'), inputAttrs: { 'data-arc': 'client-q' },
          label: nameOf, pinned: pins,
          sublabel: function (x) { return x.__conf != null ? digits(x.__conf) + '%' : [x.cr_number, x.vat_number].filter(Boolean).join(' · '); },
          value: chosen ? chosen.id : null, valueLabel: chosen ? nameOf(chosen) : '', valueRow: chosen,
          search: function (v, limit) {
            return call('listClients', { orgId: api.orgId || null, search: v, limit: limit || 20 }).then(function (r) {
              if (!alive()) return [];
              if (r.error) return r;
              return U.rowsOf(r.data).filter(function (x) { return x && UUID_RE.test(x.id || ''); });
            });
          },
          onChange: function () { msg2.textContent = ''; }
        });
        cc.hidden.setAttribute('data-arc', 'client-select');
        var save2 = U.btn(T('client_save'), 'btn-secondary', function () {
          var id = UUID_RE.test(cc.getValue() || '') ? cc.getValue() : null;
          if (!id) { msg2.textContent = T('client_pick_first'); return; }
          call('archiveSetClient', g.id, version, id).then(function (r) { if (onWrite(r)) reloadGroup(T('client_saved')); });
        }, { 'data-act': 'arc-client-save' });
        kids.push(el('div', { class: 'arc-client-pick' }, [cc.node, save2]));
        kids.push(msg2);
      } else if (!frozen) {
        var sel = el('select', { class: 'form-control', name: 'client_id', 'aria-label': T('client_pick'), 'data-arc': 'client-select' },
          [el('option', { value: '', text: T('client_pick') })].concat(cands.filter(function (x) { return UUID_RE.test(x.client_id || ''); }).map(function (x) {
            var n = (isEn() && x.name_en) || x.name_ar || x.name_en || '';
            return el('option', { value: x.client_id, text: n + (x.confidence != null ? ' (' + digits(x.confidence) + '%)' : '') });
          })));
        if (UUID_RE.test(c.chosen || '')) sel.value = c.chosen;
        var q = el('input', { type: 'search', class: 'form-control', maxlength: 80, placeholder: T('client_find_ph'), 'aria-label': T('client_find'), 'data-arc': 'client-q', autocomplete: 'off' });
        var msg = el('span', { class: 'text-xs text-muted', role: 'status' });
        var find = U.btn(T('client_find'), 'btn-ghost', function () {
          var v = String(q.value || '').trim();
          if (v.length < 2) { msg.textContent = T('client_find_short'); return; }
          call('listClients', { orgId: api.orgId || null, search: v, limit: 20 }).then(function (r) {
            if (!alive()) return;
            if (r.error) { msg.textContent = errText(U, api, r.error); return; }
            var have = {}, first = null, n = 0;
            Array.prototype.forEach.call(sel.querySelectorAll('option'), function (o) { have[o.value] = 1; });
            U.rowsOf(r.data).forEach(function (x) {
              if (!x || !UUID_RE.test(x.id || '')) return;
              if (!first) first = x.id;
              if (have[x.id]) return;
              have[x.id] = 1; n++;
              sel.appendChild(el('option', { value: x.id, text: (isEn() && x.name_en) || x.name_ar || x.name_en || '' }));
            });
            if (first) sel.value = first;
            msg.textContent = n || first ? T('client_found', { n: digits(n) }) : T('client_found_none');
          });
        }, { 'data-act': 'arc-client-find' });
        var save = U.btn(T('client_save'), 'btn-secondary', function () {
          var id = UUID_RE.test(sel.value || '') ? sel.value : null;
          if (!id) { msg.textContent = T('client_pick_first'); return; }
          call('archiveSetClient', g.id, version, id).then(function (r) { if (onWrite(r)) reloadGroup(T('client_saved')); });
        }, { 'data-act': 'arc-client-save' });
        kids.push(el('div', { class: 'arc-client-pick' }, [sel, save]));
        kids.push(el('div', { class: 'arc-client-find' }, [q, find, msg]));
      }
      return U.card(T('client_title'), kids, null, { cls: 'arc-client-card' });
    }
    function stepsCard(d, fileById) {
      var steps = (Array.isArray(d.steps) ? d.steps.slice() : []).sort(function (a, b) { return num(a.sort_order) - num(b.sort_order); });
      var items = steps.map(function (s) {
        var dt = stepDate(s), f = s.basis && s.basis.file_id ? fileById[s.basis.file_id] : null;
        var label = (isEn() && s.label_en) || s.label_ar || s.label_en || s.code;
        return el('li', { class: 'arc-step' + (dt ? ' has-date' : ' no-date'), 'data-step': s.code || '' }, [
          el('span', { class: 'arc-step-name', text: label }),
          dt ? dateNode(el, dt) : el('span', { class: 'arc-step-nodate text-muted', text: T('step_no_date') }),
          dt && s.basis ? el('span', { class: 'arc-step-src text-xs text-muted' }, [T('step_from', { kind: kindWord(s.basis.kind) }), f ? [' — ', el('bdi', { text: f.name })] : null]) : null
        ]);
      });
      var fin = d.final_status ? el('p', { class: 'arc-final text-xs', text: T('final_status', { s: U.lab('operational_status', d.final_status, api) }) }) : null;
      return U.card(T('steps_title'), [items.length ? el('ol', { class: 'arc-steps' }, items) : el('p', { class: 'text-muted', text: T('steps_none') }), fin],
        null, { cls: 'arc-steps-card', sub: T('steps_sub') });
    }
    function dupCard(g, d, version) {
      var items = d.duplicates.map(function (x) {
        var by = list(x.by).map(function (b) { return has('by_' + b) ? T('by_' + b) : b; }).join(sep());
        return el('li', { class: 'arc-dup' }, [
          UUID_RE.test(x.transaction_id || '') ? el('a', { href: '#txv/' + x.transaction_id }, mono(el, x.ref || String(x.transaction_id).slice(0, 8))) : mono(el, x.ref || ''),
          by ? el('span', { class: 'text-xs text-muted', text: ' — ' + T('dup_by', { by: by }) }) : null, ' ',
          U.btn(T('dup_attach'), 'btn-secondary', function () {
            U.confirm(api, { title: T('dup_attach_title'), text: T('dup_attach_text', { ref: x.ref || '' }), okText: T('dup_attach') }).then(function (yes) {
              if (!yes) return;
              call('archiveResolveDuplicate', g.id, version, 'attach', x.transaction_id).then(function (r) { if (onWrite(r)) reloadGroup(T('dup_attached')); });
            });
          }, { 'data-act': 'arc-dup-attach' })
        ]);
      });
      var skip = U.btn(T('dup_skip'), 'btn-ghost', function () {
        U.confirm(api, { title: T('dup_skip_title'), text: T('dup_skip_text'), okText: T('dup_skip') }).then(function (yes) {
          if (!yes) return;
          call('archiveResolveDuplicate', g.id, version, 'skip').then(function (r) { if (onWrite(r)) reloadGroup(T('dup_skipped')); });
        });
      }, { 'data-act': 'arc-dup-skip' });
      var notDup = U.btn(T('dup_not'), 'btn-ghost', function () {
        U.confirm(api, { title: T('dup_not_title'), text: T('dup_not_text'), okText: T('dup_not') }).then(function (yes) {
          if (!yes) return;
          call('archiveResolveDuplicate', g.id, version, 'not_duplicate').then(function (r) { if (onWrite(r)) reloadGroup(T('dup_not_done')); });
        });
      }, { 'data-act': 'arc-dup-not' });
      var weakOnly = d.duplicates.every(function (x) { return x && x.strong === false; });
      return U.card(T('dup_title'), [weakOnly ? U.alertBox('warning', T('dup_text_weak')) : U.alertBox('danger', T('dup_text')), el('ul', { class: 'arc-dups' }, items),
        el('div', { class: 'arc-dup-acts' }, [skip, ' ', notDup])], null, { cls: 'arc-dup-card' });
    }
    function filesCard(g, d, files, frozen, version) {
      var eir = Array.isArray(d.eir) ? d.eir : [];
      var trs = files.map(function (f) {
        var st = FILE_STATES.indexOf(f.state) !== -1 ? T('fst_' + f.state) : String(f.state || '');
        var stTone = f.state === 'failed' ? 'danger' : f.state === 'read' || f.state === 'reused' ? 'success' : f.state === 'reading' || f.state === 'queued' ? 'neutral' : 'neutral';
        var kindCell;
        if (!frozen && !f.hidden) {
          var ks = el('select', { class: 'form-control is-sm', 'aria-label': T('file_kind'), 'data-arc': 'kind-select' },
            [el('option', { value: '', text: T('kind_none') })].concat(KINDS.map(function (k) { return el('option', { value: k, text: kindWord(k) }); })));
          if (f.kind && KINDS.indexOf(f.kind) === -1) ks.appendChild(el('option', { value: f.kind, text: kindWord(f.kind) }));
          ks.value = f.kind || '';
          ks.addEventListener('change', function () {
            if (!ks.value) return;
            call('archiveSetKind', f.id, ks.value).then(function (r) { if (onWrite(r)) reloadGroup(T('kind_saved')); });
          });
          kindCell = [ks, f.kind_source ? el('span', { class: 'cell-sub', text: T('ks_' + f.kind_source) }) : null,
            f.declaration_stage ? el('span', { class: 'cell-sub', text: T('stage_' + (f.declaration_stage === 'final' ? 'final' : 'prepared')) }) : null];
        } else kindCell = el('span', { text: kindWord(f.kind) });
        var acts = [U.btn(T('file_open'), 'btn-ghost', function () { openFile(f); }, { 'data-act': 'arc-file-open' })];
        if (!frozen && !f.hidden) {
          if (f.state === 'failed') acts.push(U.btn(T('file_retry'), 'btn-ghost', function () {
            call('archiveRetryFile', f.id).then(function (r) { if (onWrite(r)) { reloadGroup(T('file_retried')); startReading(); } });
          }, { 'data-act': 'arc-file-retry' }));
          acts.push(moveSelect(f));
          acts.push(U.btn(T('file_hide'), 'btn-ghost', function () { hideFile(f); }, { 'data-act': 'arc-file-hide' }));
          if (f.kind === 'empty_return_receipt' && canTransport) acts.push(U.btn(T('eir_approve'), 'btn-secondary', function () { approveEir(g, d, f, version); }, { 'data-act': 'arc-eir' }));
        }
        var e = eir.filter(function (x) { return x && x.file_id === f.id; })[0];
        return el('tr', { class: 'arc-file' + (f.hidden ? ' is-muted' : ''), 'data-file': f.id }, [
          el('td', null, [el('bdi', { class: 'cell-main', text: f.name || '' }), el('span', { class: 'cell-sub', text: f.folder || T('folder_root') })]),
          el('td', null, kindCell),
          el('td', null, [badge(U, stTone, f.hidden ? T('fst_hidden') : st, { 'data-fstate': f.hidden ? 'hidden' : f.state }),
            f.state === 'failed' && f.last_error ? el('span', { class: 'cell-sub', text: T('file_error') }) : null,
            e ? el('span', { class: 'cell-sub' }, [T('eir_done') + ' ', mono(el, fmtCtr(e.container_no))]) : null]),
          el('td', { class: 'arc-file-acts' }, acts)
        ]);
      });
      return U.card(T('files_title'), el('div', { class: 'table-wrap' }, el('table', { class: 'table adm-table arc-files' }, [
        el('caption', { class: 'ops-sr', text: T('files_title') }),
        el('thead', null, el('tr', null, [T('c_file'), T('c_kind'), T('c_file_state'), ''].map(function (h) { return el('th', { scope: 'col', text: h }); }))),
        el('tbody', null, trs)])), null, { cls: 'arc-files-card', sub: T('files_sub') });
    }
    function moveSelect(f) {
      var opts = [['', T('move_to')], ['new', T('move_new')]].concat(rows.filter(function (x) {
        return x.id !== current && x.status !== 'approved' && x.status !== 'attached' && x.status !== 'skipped';
      }).slice(0, 150).map(function (x) { return [x.id, T('tx_seq', { n: digits(x.seq) }) + (x.bl_number ? ' · ' + x.bl_number : '')]; }));
      var s = el('select', { class: 'form-control is-sm arc-move', 'aria-label': T('move_to'), 'data-arc': 'move-select' }, opts.map(function (o) { return el('option', { value: o[0], text: o[1] }); }));
      s.addEventListener('change', function () {
        var v = s.value;
        if (!v) return;
        call('archiveMoveFile', f.id, v === 'new' ? 'new' : v).then(function (r) { if (onWrite(r)) reloadGroup(T('moved')); });
      });
      return s;
    }
    function openFile(f) {
      var w = null;
      try { w = window.open('', '_blank'); } catch (e) { w = null; }
      call('archiveFileBlob', f.storage_path).then(function (r) {
        if (r.error || !r.data) { if (w && w.close) w.close(); U.toast(api, r.error ? errText(U, api, r.error) : T('file_open_failed'), 'danger'); return; }
        var url = null;
        try { url = (window.URL || URL).createObjectURL(r.data); } catch (e) { url = null; }
        if (!url) { if (w && w.close) w.close(); return; }
        if (w && w.location) { try { w.opener = null; } catch (x) { /* ignore */ } w.location.href = url; }
        else { try { window.open(url, '_blank', 'noopener'); } catch (x) { /* ignore */ } }
      });
    }
    function hideFile(f) {
      return U.formModal({ title: T('hide_title'), intro: T('hide_intro'), submitText: T('file_hide'),
        fields: [{ name: 'reason', label: T('hide_reason'), type: 'textarea', required: true, max: 300, rows: 2, full: true }],
        fieldMap: { reason: 'reason' },
        submit: function (v) { return call('archiveHideFile', f.id, String(v.reason || '').trim()); } }).then(function (res) {
        if (res && alive()) reloadGroup(T('hidden_done'));
      });
    }
    function skipGroup(g) {
      return U.formModal({ title: T('skip_title'), intro: T('skip_intro'), submitText: T('skip_group'),
        fields: [{ name: 'reason', label: T('skip_reason'), type: 'textarea', required: true, max: 300, rows: 2, full: true }],
        fieldMap: { reason: 'reason' },
        submit: function (v) { return call('archiveSkipGroup', g.id, String(v.reason || '').trim()); } }).then(function (res) {
        if (res && alive()) reloadGroup(T('skipped_toast'));
      });
    }
    function approveEir(g, d, f, version) {
      var ctrs = list(d.containers);
      var fields = [
        ctrs.length ? { name: 'container_no', label: T('eir_container'), type: 'select', required: true, full: true, options: [['', T('eir_container_pick')]].concat(ctrs.map(function (c) { return [c, fmtCtr(c)]; })) }
          : { name: 'container_no', label: T('eir_container'), type: 'text', required: true, max: 20, ltr: true, full: true, placeholder: 'MSCU 1234566' },
        { name: 'returned_at', label: T('eir_returned_at'), type: 'datetime-local', required: true, full: true, hint: T('eir_returned_hint') },
        { name: 'depot', label: T('eir_depot'), type: 'text', required: true, max: 120, full: true }
      ];
      return U.formModal({ title: T('eir_title'), intro: T('eir_intro', { name: f.name || '' }), submitText: T('eir_approve'), fields: fields,
        fieldMap: { container_no: 'container_no', returned_at: 'returned_at', depot: 'depot' },
        submit: function (v) {
          return call('archiveApproveEir', g.id, { version: version, file_id: f.id, container_no: String(v.container_no || '').replace(/\s+/g, ''),
            returned_at: v.returned_at, depot: String(v.depot || '').trim() });
        } }).then(function (res) { if (res && alive()) reloadGroup(T('eir_saved')); });
    }

    /* ---- first paint ---- */
    U.loadingInto(main);
    return call('archiveListBatches', api.orgId || null, {}).then(function (r) {
      if (!alive()) return;
      var all = r.error ? [] : (Array.isArray(r.data) ? r.data : U.rowsOf(r.data));
      batch = all.filter(function (b) { return b && b.id === batchId; })[0] || null;
      if (!batch) {
        U.doneLoading(main);
        main.appendChild(r.error ? U.errorState(api, r.error, function () { render(root, api, batchId); }) : U.emptyState('search', T('batch_missing_title'), T('batch_missing_text')));
        return;
      }
      progress = batch.progress || null;
      drawHead();
      drawProgress();
      drawDrop();
      U.clear(main);
      return loadList().then(function () { if (alive()) startReading(); });
    });
  }

  Ops.views.archive_entry = {
    allow: 'opsWriter', titleKey: 'arc.nav_title', icon: 'upload',
    render: function (root, api, param) { return render(root, api, param); },
    _reset: function () { ST = { filter: 'all', q: '', offset: 0 }; CF_STATE = null; LAST_BATCH = null; },
    _state: function () { return ST; },
    _pure: { folderOf: folderOf, isJunk: isJunk, kindHint: kindHint, alreadyStored: alreadyStored, progressParts: progressParts, progressText: progressText,
      filesText: filesText, percent: percent, pauseText: pauseText, filterStatus: filterStatus, statusTone: statusTone, statusWord: statusWord,
      issueList: issueList, issueParts: issueParts, issueText: issueText, attention: attention, invoiceCell: invoiceCell, blockerWords: blockerWords,
      openingWord: openingWord, approvalWarnings: approvalWarnings, hijriDay: hijriDay, stepDate: stepDate, sameValue: sameValue, nextGroup: nextGroup, fmtCtr: fmtCtr, fmtSize: fmtSize,
      ingest: ingest, readDrop: readDrop, fromInput: fromInput, kindWord: kindWord, keyWord: keyWord,
      SETTINGS: SETTINGS, READ_KINDS: READ_KINDS, KINDS: KINDS, FILTERS: FILTERS, STATUSES: STATUSES, VALUE_KEYS: VALUE_KEYS, BLOCKERS: BLOCKERS, FILE_STATES: FILE_STATES,
      UP_STATES: UP_STATES, OPENING: OPENING, MAX_BYTES: MAX_BYTES, PAGE: PAGE }
  };
})();
