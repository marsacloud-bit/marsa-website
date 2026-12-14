/*
  مرسى | MARSA — archive entry «إدخال المعاملات المنتهية» (migration 20261220000100_tx_archive_entry.sql): the file intake
  and the reading queue worker → window.MarsaArcQueue. No screen here (assets/js/arc/arc-entry.js draws it).

  ingest(batchId, entries, opts) — files are STORED before anything is read (files are never lost):
    hash (API.util.sha256Hex) → archive_register_files (≤ 200 per call; the same bytes in the batch → 'duplicate', never
    uploaded; an earlier reading of the same bytes in the org → reused, no AI) → upload the bytes to the registered
    storage_path → archive_mark_stored (the server checks the object exists with the same size). A failed upload keeps the
    File in memory: retry(row) uploads it again. entries = [{file: File, folder?: 'relative/folder'}].
    The name gives a kind hint only for kinds that are never read (fee invoice, EIR …): tx-view kindFromName.

  run(batchId, opts) / pause() / stop() — the reading of the stored files, driven by the open archive page:
    archive_claim (a 10 minute lease; the server never leases more than the day's remaining AI quota) → the stored bytes
    (API.archiveFileBlob) → ONE ai-extract request per file (docType 'archive': step 1 classifies the pages, step 2 reads a
    read kind with the per-type template) → a reading is saved as an unlinked document_extractions row (review pending:
    a reading draft, never an approved value; the edge answer reused:true is never saved again) → archive_file_result.
    At most 3 files at a time and never more than the day's remaining quota. The daily cap / the budget → the file goes back
    to the queue and the batch pauses (pause reason quota / budget). Closing the page loses nothing: an unfinished lease
    expires and the file is queued again. Groups are rebuilt every 10 results and at the end.

  Adapter (owner phase 8, «الوارد اليوم»: one pipeline for every source): ingest / retry / run / pause accept
  opts.adapter = {key?, register(scope, files), upload(path, file), markStored(id), blob(path), claim(scope, n),
  result(id, payload), regroup?(scope), pause?(scope)} with the same answers as the archive calls (register rows may carry
  item_id instead of file_id, and a 'known' state = the bytes are already a document: never uploaded, never read). Without
  an adapter the archive calls are used exactly as before. A claim answer {files:[], reason:'quota'|'budget'} pauses the run.
  Runs with an adapter key are tracked apart from the archive run (stop(key) / isRunning(key)).

  Pure helpers (tests): folderOf, kindHint, normMime, errorAction, errorCode, resultPayload, progressParts, b64FromBytes.
  Comments in English; no UI text here (arc-entry.js uses assets/i18n/arc.js).
*/
(function () {
  'use strict';

  var VERSION = 'arc-queue-2';
  // the kinds the archive reads (= status_labels archive_read_kind); a name hint is never accepted for them
  var READ_KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment'];
  // the kinds a file name may suggest (never read: stored as attachments, no AI request)
  var HINT_KINDS = ['fee_invoice', 'empty_return_receipt', 'delivery_order'];
  // the media ai-extract reads (others are stored as attachments by archive_mark_stored, or fail as unsupported)
  var AI_MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
  var MAX_PARALLEL = 3;
  var REGROUP_EVERY = 10;
  var REGISTER_CHUNK = 200;
  var UNAVAILABLE_AFTER = 3;                // MRS_AI_FAILED answers before any answer → the reading service is not deployed yet
  var UPLOAD_PARALLEL = 3;
  var MAX_BYTES = 26214400;                 // archive_files.size_bytes (25 MB)
  var EXT_MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff' };

  /* ------------------------------------------------------------------ pure */
  // the folder of a dropped file, relative to the drop ('' for a loose file): entry.folder, else the file's
  // webkitRelativePath / fullPath without its name; slashes normalised, never '..'
  function folderOf(entry) {
    entry = entry || {};
    var f = entry.file || {};
    var p = entry.folder != null ? String(entry.folder) : String(f.webkitRelativePath || entry.fullPath || '');
    if (entry.folder == null) { var i = p.lastIndexOf('/'); p = i === -1 ? '' : p.slice(0, i); }
    var parts = p.replace(/\\/g, '/').split('/').filter(function (x) { return x && x !== '.' && x !== '..'; });
    return parts.join('/').slice(0, 255);
  }
  // a first guess from the file name, only for a kind that is never read (the reading decides the others)
  function kindHint(name, kindFromName) {
    var fn = typeof kindFromName === 'function' ? kindFromName : defaultKindFromName();
    if (!fn) return null;
    var k = null;
    try { k = fn(String(name || '')); } catch (e) { k = null; }
    return k && HINT_KINDS.indexOf(k) !== -1 ? k : null;
  }
  function defaultKindFromName() {
    var o = typeof window !== 'undefined' && window.MarsaOps && window.MarsaOps.views && window.MarsaOps.views.txv;
    return o && o._pure && typeof o._pure.kindFromName === 'function' ? o._pure.kindFromName : null;
  }
  // the media type of a file: its own type (image/jpg → image/jpeg), else by the extension; '' when unknown
  function normMime(file) {
    file = file || {};
    var t = String(file.type || file.mime || '').toLowerCase();
    if (t === 'image/jpg' || t === 'image/pjpeg') t = 'image/jpeg';
    if (t) return t.slice(0, 100);
    var m = /\.([a-z0-9]{2,5})$/i.exec(String(file.name || ''));
    return m && EXT_MIME[m[1].toLowerCase()] ? EXT_MIME[m[1].toLowerCase()] : '';
  }
  // an API error code → what the queue does: pause_quota | pause_budget (the file goes back to the queue, the batch pauses),
  // stop (nothing is reported: the lease expires and the file is queued again), fail (the file is marked failed; retry later)
  function errorAction(code) {
    switch (code) {
      case 'MRS_AI_DAILY_CAP': return 'pause_quota';
      case 'MRS_AI_BUDGET': return 'pause_budget';
      case 'MRS_AI_DISABLED': case 'MRS_FORBIDDEN': case 'MRS_MFA_REQUIRED': case 'MRS_AUTH_REQUIRED': case 'MRS_AI_UNAVAILABLE': case 'MRS_AI_KEY_REJECTED':
      case 'MRS_NETWORK': case 'MRS_DEMO_MODE': case 'MRS_CONFIG':
        return 'stop';
      default: return 'fail';
    }
  }
  // an API error code → archive_file_result error_code ([a-z0-9_]{1,60}; daily_cap / budget pause the batch)
  var ERROR_CODES = { MRS_AI_DAILY_CAP: 'daily_cap', MRS_AI_BUDGET: 'budget', MRS_AI_TOO_LARGE: 'too_large', MRS_AI_UNSUPPORTED: 'unsupported_media',
    MRS_AI_REFUSED: 'refused', MRS_AI_TRUNCATED: 'truncated', MRS_AI_FAILED: 'read_failed', MRS_AI_WRONG_DOCUMENT: 'wrong_document' };
  function errorCode(code) {
    if (ERROR_CODES[code]) return ERROR_CODES[code];
    var c = String(code || '').toLowerCase().replace(/^mrs_/, '').replace(/[^a-z0-9_]/g, '_').slice(0, 60);
    return c || 'read_failed';
  }
  // the ai-extract answer (+ the saved reading id) → the archive_file_result payload {outcome 'read', kind, …}
  function resultPayload(res, extractionId, kindOverride) {
    var a = (res && res.archive) || {};
    var meta = {};
    if (a.importer_no) meta.importer_no = String(a.importer_no).slice(0, 30);
    if (a.port_hint) meta.port_hint = String(a.port_hint).slice(0, 80);
    if (Array.isArray(a.corrections) && a.corrections.length) meta.corrections = a.corrections.slice(0, 50);
    if (Array.isArray(a.warnings) && a.warnings.length) meta.warnings = a.warnings.slice(0, 50);
    var kind = kindOverride || a.kind || 'other';
    var p = { outcome: 'read', kind: kind, meta: meta, reused: !!(res && res.reused) };
    if (Array.isArray(a.page_types) && a.page_types.length) p.page_types = a.page_types.slice(0, 200);
    if (kind === 'customs_declaration' && (a.declaration_stage === 'prepared' || a.declaration_stage === 'final')) p.declaration_stage = a.declaration_stage;
    if (res && isUuid(res.usage_id)) p.usage_id = res.usage_id;
    if (extractionId && READ_KINDS.indexOf(kind) !== -1 && p.declaration_stage !== 'final') p.extraction_id = extractionId;
    return p;
  }
  // archive_progress → plain numbers for the progress line (counted in transactions = groups; files on a smaller line)
  function progressParts(pr) {
    pr = pr || {};
    var g = pr.groups || {}, f = pr.files || {}, by = f.by_state || {};
    var n = function (x) { x = Number(x); return isFinite(x) && x > 0 ? Math.floor(x) : 0; };
    var filesDone = n(by.read) + n(by.reused) + n(by.attachment) + n(by.failed) + n(by.duplicate) + n(by.hidden);
    return {
      groupsTotal: n(g.total), groupsRead: n(g.read), review: n(g.review) + n(g.conflict), conflict: n(g.conflict), ready: n(g.ready),
      approved: n(g.approved) + n(g.attached), skipped: n(g.skipped), filesTotal: n(f.total), filesDone: filesDone,
      filesFailed: n(by.failed), filesQueued: n(by.queued) + n(by.reading), paused: !!pr.paused, pauseReason: pr.pause_reason || null,
      dailyRemaining: pr.daily_remaining == null ? null : n(pr.daily_remaining)
    };
  }
  // bytes → base64 (chunked: no call-stack limit on a 10 MB PDF)
  function b64FromBytes(bytes) {
    var u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var s = '';
    for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function isUuid(x) { return typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x); }
  function errOf(r) { return r && r.error ? r.error : null; }
  function codeOf(e) { return e && e.code ? String(e.code) : 'UNKNOWN'; }
  // a storage upload refused because the object is already there (an earlier attempt stored it)
  function alreadyStored(e) {
    var raw = e && e.raw ? e.raw : e;
    var t = String((raw && (raw.message || raw.error)) || '') + ' ' + String((raw && (raw.statusCode || raw.status)) || '');
    return /already exists|duplicate|\b409\b/i.test(t);
  }
  function deps(opts) {
    opts = opts || {};
    var api = opts.api || (typeof window !== 'undefined' ? window.MarsaApi : null);
    var rowFn = opts.extractionRow || (typeof window !== 'undefined' && window.MarsaDocBatch && window.MarsaDocBatch.pure ? window.MarsaDocBatch.pure.extractionRow : null);
    return { api: api, extractionRow: rowFn };
  }
  // the calls the queue makes: an adapter (the inbox) or the archive calls of the API (the default, unchanged)
  function adapterOf(opts, API) {
    var a = opts && opts.adapter;
    if (a && typeof a === 'object') return a;
    if (!API) return null;
    return {
      key: null,
      register: function (scope, files) { return API.archiveRegisterFiles(scope, files); },
      upload: function (path, file) { return API.archiveUploadBytes(path, file); },
      markStored: function (id) { return API.archiveMarkStored(id); },
      blob: function (path) { return API.archiveFileBlob(path); },
      claim: function (scope, n) { return API.archiveClaim(scope, n); },
      result: function (id, payload) { return API.archiveFileResult(id, payload); },
      regroup: typeof API.archiveRegroup === 'function' ? function (scope) { return API.archiveRegroup(scope); } : null,
      pause: typeof API.archivePause === 'function' ? function (scope) { return API.archivePause(scope); } : null
    };
  }
  function toBytes(blob) {
    if (!blob) return Promise.reject(new Error('no bytes'));
    if (blob instanceof Uint8Array) return Promise.resolve(blob);
    if (blob instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(blob));
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer().then(function (b) { return new Uint8Array(b); });
    return Promise.reject(new Error('no bytes'));
  }
  // at most n promises from items at a time
  function pool(items, n, fn) {
    var i = 0, out = new Array(items.length);
    function next() {
      if (i >= items.length) return Promise.resolve();
      var k = i++;
      return Promise.resolve().then(function () { return fn(items[k], k); }).then(function (r) { out[k] = r; return next(); });
    }
    var w = [];
    for (var j = 0; j < Math.min(n, items.length); j++) w.push(next());
    return Promise.all(w).then(function () { return out; });
  }

  /* ------------------------------------------------------------------ intake */
  // → Promise<{rows:[{client_key, name, folder, file_id, storage_path, state, status stored|duplicate|failed|rejected, reason?}],
  //   failed: n}>. opts = {api?, kindFromName?, onRow(row)?}. Nothing is read here.
  function ingest(batchId, entries, opts) {
    opts = opts || {};
    var D = deps(opts), API = D.api, A = adapterOf(opts, API);
    var list = (Array.isArray(entries) ? entries : []).filter(function (e) { return e && e.file; });
    var rows = list.map(function (e, i) {
      return { client_key: 'k' + i, file: e.file, name: String(e.file.name || 'file').slice(0, 255), folder: folderOf(e),
        size: Number(e.file.size) || 0, mime: normMime(e.file), status: 'new' };
    });
    var emit = function (r) { if (typeof opts.onRow === 'function') { try { opts.onRow(publicRow(r)); } catch (e) { /* the screen's problem */ } } };
    if (!API || !A) return Promise.resolve({ rows: rows.map(publicRow), failed: rows.length });
    rows.forEach(function (r) {
      if (r.size < 1) { r.status = 'rejected'; r.reason = 'empty'; emit(r); }
      else if (r.size > MAX_BYTES) { r.status = 'rejected'; r.reason = 'too_large'; emit(r); }
    });
    var todo = rows.filter(function (r) { return r.status === 'new'; });
    return pool(todo, UPLOAD_PARALLEL, function (r) {
      return API.util.sha256Hex(r.file).then(function (h) { r.sha256 = h; }, function () { r.status = 'failed'; r.reason = 'hash'; emit(r); });
    }).then(function () {
      var ready = todo.filter(function (r) { return r.sha256; });
      var chunks = [];
      for (var i = 0; i < ready.length; i += REGISTER_CHUNK) chunks.push(ready.slice(i, i + REGISTER_CHUNK));
      return chunks.reduce(function (p, chunk) {
        return p.then(function () {
          var payload = chunk.map(function (r) {
            var x = { client_key: r.client_key, folder: r.folder, name: r.name, mime: r.mime || null, size: r.size, sha256: r.sha256 };
            var h = kindHint(r.name, opts.kindFromName);
            if (h) x.kind_hint = h;
            return x;
          });
          return A.register(batchId, payload).then(function (res) {
            if (errOf(res)) { chunk.forEach(function (r) { r.status = 'failed'; r.reason = codeOf(res.error); emit(r); }); return; }
            var byKey = {};
            (Array.isArray(res.data) ? res.data : []).forEach(function (x) { if (x && x.client_key) byKey[x.client_key] = x; });
            return pool(chunk, UPLOAD_PARALLEL, function (r) {
              var x = byKey[r.client_key];
              if (!x) { r.status = 'failed'; r.reason = 'register'; emit(r); return null; }
              r.file_id = x.file_id || x.item_id; r.storage_path = x.storage_path; r.state = x.state;
              if (x.dup_of) r.dup_of = x.dup_of;
              if (x.known) r.known = x.known;
              if (x.reused) r.reused = x.reused;
              if (x.again) r.again = true;
              // the same bytes again: a pointer row only (never uploaded, never read again)
              if (x.state === 'duplicate') { r.status = 'duplicate'; r.file = null; emit(r); return null; }
              if (x.state === 'known') { r.status = 'known'; r.file = null; emit(r); return null; }
              if (x.stored) { r.status = 'stored'; r.file = null; emit(r); return null; }
              return store(A, r).then(function () { emit(r); });
            });
          });
        });
      }, Promise.resolve());
    }).then(function () {
      return { rows: rows.map(publicRow), failed: rows.filter(function (r) { return r.status === 'failed'; }).length, _rows: rows };
    });
  }
  // upload the bytes, then archive_mark_stored. The File stays on the row until it is stored.
  var NOT_STORED = ['MRS_ARCHIVE_NOT_STORED', 'MRS_INBOX_NOT_STORED'];
  function store(A, r) {
    return Promise.resolve().then(function () { return A.upload(r.storage_path, r.file); }).then(function (u) {
      if (errOf(u) && !alreadyStored(u.error)) { r.status = 'failed'; r.reason = 'upload'; return; }
      return A.markStored(r.file_id).then(function (m) {
        if (errOf(m)) { r.status = 'failed'; r.reason = NOT_STORED.indexOf(codeOf(m.error)) !== -1 ? 'upload' : codeOf(m.error); return; }
        r.status = 'stored'; r.state = m.data && m.data.state ? m.data.state : r.state; r.file = null;
      });
    }, function () { r.status = 'failed'; r.reason = 'upload'; });
  }
  // a row that failed to upload / to be marked stored: try again with the same File (still in memory)
  function retry(result, clientKey, opts) {
    var D = deps(opts), API = D.api, A = adapterOf(opts, API);
    var r = result && Array.isArray(result._rows) ? result._rows.filter(function (x) { return x.client_key === clientKey; })[0] : null;
    if (!A || !r || r.status !== 'failed' || !r.file || !r.file_id) return Promise.resolve(r ? publicRow(r) : null);
    return store(A, r).then(function () { return publicRow(r); });
  }
  function publicRow(r) {
    return { client_key: r.client_key, name: r.name, folder: r.folder, size: r.size, mime: r.mime, file_id: r.file_id || null,
      storage_path: r.storage_path || null, state: r.state || null, status: r.status, reason: r.reason || null,
      sha256: r.sha256 || null, dup_of: r.dup_of || null, known: r.known || null, reused: r.reused || null, again: !!r.again };
  }

  /* ------------------------------------------------------------------ reading queue */
  var current = null;            // the archive run (default adapter)
  var keyed = {};                // runs of an adapter with a key (the inbox), by key
  // opts = {api?, extractionRow?, orgId?, lang?, onProgress(progress)?, onFile({file_id, status, kind?, error?})?,
  //   onState({state running|paused|stopped|done, reason?})?} → Promise<{state, reason, done}>
  function run(batchId, opts) {
    opts = opts || {};
    var D = deps(opts), API = D.api, A = adapterOf(opts, API);
    var runKey = opts.adapter && opts.adapter.key ? String(opts.adapter.key) : null;
    var prev = runKey ? keyed[runKey] : current;
    if (prev && prev.batchId === batchId && prev.running) return prev.promise;
    if (!A) return Promise.resolve({ state: 'stopped', reason: 'MRS_CONFIG', done: 0 });
    // ok: an answer came back in this run; held: files whose first answers were MRS_AI_FAILED before any answer (not reported yet)
    var S = { batchId: batchId, running: true, paused: null, stopped: null, inflight: 0, remaining: MAX_PARALLEL, done: 0, sinceRegroup: 0,
      ok: false, held: [] };
    var call = function (fn, x) { if (typeof fn === 'function') { try { fn(x); } catch (e) { /* the screen's problem */ } } };
    var waiters = [];
    var wake = function () { var w = waiters; waiters = []; w.forEach(function (f) { f(); }); };
    var idle = function () { return new Promise(function (res) { waiters.push(res); }); };
    var halt = function (state, reason) { if (!S.paused && !S.stopped) { if (state === 'paused') S.paused = reason; else S.stopped = reason; } S.running = false; wake(); };
    S.halt = halt;
    if (runKey) keyed[runKey] = S; else current = S;
    call(opts.onState, { state: 'running' });

    function report(file, payload) {
      return A.result(file.file_id, payload).then(function (r) {
        if (errOf(r)) { call(opts.onFile, { file_id: file.file_id, status: 'error', error: codeOf(r.error) }); return; }
        if (r.data && r.data.progress) call(opts.onProgress, r.data.progress);
      });
    }
    function saveReading(file, res, mime) {
      var a = res.archive;
      if (res.reused && isUuid(res.extraction_id)) return Promise.resolve({ id: res.extraction_id, kind: a.kind });
      if (!D.extractionRow) return Promise.reject(new Error('extractionRow'));
      var row = D.extractionRow({ res: res, file: { name: file.name, size: file.size_bytes }, sha256: file.sha256, mime: mime,
        docType: a.kind, orgId: opts.orgId || undefined });
      var once = function () { return API.saveExtraction(row); };
      return once().then(function (s) { return errOf(s) && codeOf(s.error) !== 'MRS_EXTRACTION_DUPLICATE' ? once() : s; }).then(function (s) {
        if (!errOf(s)) return { id: s.data.id, kind: a.kind };
        if (codeOf(s.error) !== 'MRS_EXTRACTION_DUPLICATE' || typeof API.findExtractionBySource !== 'function') throw s.error;
        // the same bytes were saved before (unlinked): reuse that reading when it is a read kind
        return API.findExtractionBySource({ orgId: opts.orgId || undefined, sha256: file.sha256, transactionId: null }).then(function (f) {
          if (errOf(f) || !f.data || READ_KINDS.indexOf(f.data.doc_type) === -1) throw s.error;
          return { id: f.data.id, kind: f.data.doc_type };
        });
      });
    }
    function processFile(file) {
      var mime = normMime({ type: file.mime, name: file.name });
      call(opts.onFile, { file_id: file.file_id, status: 'reading' });
      if (AI_MEDIA.indexOf(mime) === -1) return report(file, { outcome: 'failed', error_code: 'unsupported_media' });
      return A.blob(file.storage_path).then(function (b) {
        if (errOf(b)) return report(file, { outcome: 'failed', error_code: 'download_failed' });
        return toBytes(b.data).then(function (bytes) {
          var b64 = b64FromBytes(bytes);
          bytes = null;
          var req = { orgId: opts.orgId || undefined, docType: 'archive', promptVersion: 'ai-doc-v3', lang: opts.lang === 'en' ? 'en' : 'ar',
            file: { media_type: mime, data_b64: b64 } };
          // a kind staff chose (or step 1 found before a failed step 2): the reader skips the classification
          if (READ_KINDS.indexOf(file.kind) !== -1) req.archiveKind = file.kind;
          return API.aiExtract(req);
        }).then(function (r) {
          if (errOf(r)) {
            var code = codeOf(r.error), act = errorAction(code);
            // an ai-extract that was not redeployed answers bad_request (MRS_AI_FAILED, field bad_request, no charge) for every
            // archive file: until one answer arrives, those failures are held; UNAVAILABLE_AFTER of them stop the run unreported
            // (the leases expire and the files are queued again), so a whole batch is never marked failed by an old edge
            // function. Any other failure (a provider error, a bad answer) is reported at once.
            if (code === 'MRS_AI_FAILED' && !S.ok && r.error && r.error.field === 'bad_request') {
              S.held.push(file);
              if (S.held.length >= UNAVAILABLE_AFTER) halt('stopped', 'reading_unavailable');
              call(opts.onFile, { file_id: file.file_id, status: 'waiting', error: code });
              return;
            }
            if (act === 'stop') { halt('stopped', code); call(opts.onFile, { file_id: file.file_id, status: 'waiting', error: code }); return; }
            if (act === 'pause_quota' || act === 'pause_budget') halt('paused', act === 'pause_quota' ? 'quota' : 'budget');
            call(opts.onFile, { file_id: file.file_id, status: act === 'fail' ? 'failed' : 'waiting', error: code });
            return report(file, { outcome: 'failed', error_code: errorCode(code) });
          }
          var res = r.data || {};
          if (!S.ok && res.archive && typeof res.archive === 'object') { S.ok = true; flushHeld(); }
          // an answer without the archive part: the edge function is older than this screen (not redeployed yet)
          if (!res.archive || typeof res.archive !== 'object') { halt('stopped', 'reading_unavailable'); return; }
          // step 1 answered, step 2 did not: failed with the kind / stage step 1 found (a retry reads it with that kind)
          if (!res.archive.read && Array.isArray(res.archive.warnings) && res.archive.warnings.indexOf('read_failed_step2') !== -1) {
            call(opts.onFile, { file_id: file.file_id, status: 'failed', kind: res.archive.kind, error: 'read_failed_step2' });
            var fp = { outcome: 'failed', error_code: 'read_failed_step2', kind: res.archive.kind };
            if (res.archive.declaration_stage === 'prepared' || res.archive.declaration_stage === 'final') fp.declaration_stage = res.archive.declaration_stage;
            return report(file, fp);
          }
          if (!res.archive.read) {
            call(opts.onFile, { file_id: file.file_id, status: 'attachment', kind: res.archive.kind });
            return report(file, resultPayload(res, null));
          }
          return saveReading(file, res, mime).then(function (saved) {
            call(opts.onFile, { file_id: file.file_id, status: 'read', kind: saved.kind });
            return report(file, resultPayload(res, saved.id, saved.kind));
          }, function (e) {
            call(opts.onFile, { file_id: file.file_id, status: 'failed', error: codeOf(e) });
            return report(file, { outcome: 'failed', error_code: 'save_failed' });
          });
        });
      }).then(function () {
        S.done++; S.sinceRegroup++;
        if (S.sinceRegroup >= REGROUP_EVERY) { S.sinceRegroup = 0; return regroup(); }
      }, function () { S.done++; });
    }
    // the held failures turn into real failures once the reading is known to work (or the run ends without proof otherwise)
    function flushHeld() {
      var h = S.held; S.held = [];
      return Promise.all(h.map(function (f) {
        call(opts.onFile, { file_id: f.file_id, status: 'failed', error: 'MRS_AI_FAILED' });
        return report(f, { outcome: 'failed', error_code: 'read_failed' }).then(null, function () {});
      }));
    }
    function regroup() {
      if (typeof A.regroup !== 'function') return Promise.resolve();
      return A.regroup(batchId).then(function (r) { if (!errOf(r) && r.data) call(opts.onProgress, r.data); }, function () {});
    }
    function loop() {
      if (!S.running) return S.inflight ? idle().then(loop) : Promise.resolve();
      var slots = Math.min(MAX_PARALLEL, S.remaining) - S.inflight - (S.ok ? 0 : S.held.length);   // held files keep their slot
      if (slots <= 0) {
        if (S.inflight) return idle().then(loop);
        // nothing in hand and the last known quota is used up: ask once more (the server caps the lease by the real quota)
        slots = 1;
      }
      return A.claim(batchId, slots).then(function (c) {
        if (errOf(c)) {
          var code = codeOf(c.error);
          if (code === 'MRS_ARCHIVE_PAUSED') halt('paused', c.error.field || 'staff');
          else if (code === 'MRS_ARCHIVE_CLOSED') halt('stopped', 'closed');
          else halt('stopped', code);
          return loop();
        }
        var d = c.data || {}, files = Array.isArray(d.files) ? d.files : [];
        if (d.daily_remaining != null && isFinite(Number(d.daily_remaining))) S.remaining = Math.max(0, Math.min(MAX_PARALLEL, Number(d.daily_remaining)));
        if (!files.length) {
          if (S.inflight) return idle().then(loop);
          if (d.reason === 'quota' || d.reason === 'budget') { halt('paused', d.reason); return loop(); }
          if (S.remaining <= 0) halt('paused', 'quota');
          else { S.running = false; }
          return loop();
        }
        files.forEach(function (f) {
          S.inflight++;
          processFile(f).then(function () { S.inflight--; wake(); }, function () { S.inflight--; wake(); });
        });
        return loop();
      });
    }
    S.promise = loop().then(function () {
      // a run that ended with a few held failures and no sign of an old edge function: report them (retry later)
      return S.held.length && S.stopped !== 'reading_unavailable' ? flushHeld() : null;
    }).then(function () { return regroup(); }).then(function () {
      var state = S.paused ? 'paused' : (S.stopped ? 'stopped' : 'done');
      var reason = S.paused || S.stopped || null;
      call(opts.onState, { state: state, reason: reason });
      if (current === S) current = null;
      if (runKey && keyed[runKey] === S) delete keyed[runKey];
      return { state: state, reason: reason, done: S.done };
    });
    return S.promise;
  }
  // pause: the server batch is paused (reason staff) and this page stops claiming; the files in hand finish
  // (with opts.adapter: that adapter's run; its pause call when it has one)
  function pause(opts) {
    var key = opts && opts.adapter && opts.adapter.key ? String(opts.adapter.key) : null;
    var S = key ? keyed[key] : current;
    if (!S) return Promise.resolve(null);
    var A = adapterOf(opts, deps(opts).api);
    S.halt('paused', 'staff');
    return A && typeof A.pause === 'function' ? A.pause(S.batchId) : Promise.resolve(null);
  }
  // stop claiming on this page only (the batch stays open: another tab / a later visit continues); key = an adapter run
  function stop(key) {
    var S = key && typeof key === 'string' ? keyed[key] : current;
    if (S) S.halt('stopped', 'staff');
    return S ? S.promise : Promise.resolve(null);
  }
  // isRunning(batchId) — the archive run; isRunningKey(key) — an adapter run
  function isRunning(batchId) { return !!(current && current.running && (!batchId || current.batchId === batchId)); }
  function isRunningKey(key) { return !!(key && keyed[key] && keyed[key].running); }

  var PURE = { READ_KINDS: READ_KINDS, HINT_KINDS: HINT_KINDS, AI_MEDIA: AI_MEDIA, MAX_PARALLEL: MAX_PARALLEL, REGROUP_EVERY: REGROUP_EVERY,
    MAX_BYTES: MAX_BYTES, folderOf: folderOf, kindHint: kindHint, normMime: normMime, errorAction: errorAction, errorCode: errorCode,
    resultPayload: resultPayload, progressParts: progressParts, b64FromBytes: b64FromBytes, alreadyStored: alreadyStored };
  var API_OUT = { VERSION: VERSION, ingest: ingest, retry: retry, run: run, pause: pause, stop: stop, isRunning: isRunning,
    isRunningKey: isRunningKey, pure: PURE };
  if (typeof window !== 'undefined') window.MarsaArcQueue = API_OUT;
  if (typeof module === 'object' && module.exports) module.exports = API_OUT;
})();
