/*
  مرسى | MARSA — «الوارد اليوم» manual intake (owner phase 8, migration 20261221000100_tx_inbox_intake.sql): the intake and
  the reading queue of the inbox → window.MarsaInboxQueue. No screen here (assets/js/inbox/today.js draws it).

  One pipeline for every source: the inbox reuses the archive reading queue (assets/js/arc/arc-queue.js) through its
  adapter, so a file dropped, pasted or shared by staff is stored and read exactly like an archive file:
    ingest(entries, opts) — files are STORED before anything is read (files are never lost):
      refused files (type not in the documents bucket, empty, > 25 MB) are LISTED with their reason, never dropped silently →
      hash → inbox_register_files (≤ 200 per call; the same bytes twice in one drop → the second is a local duplicate of the
      first; the same bytes already in the inbox → 'duplicate', already a document → 'known': neither is uploaded nor read;
      an earlier reading of the same bytes → reused, no AI) → upload to <org>/inbox/<item>/<name> → inbox_mark_stored.
      A failed upload keeps the File in memory: retry(clientKey) uploads it again.
    run(opts) / stop() / isRunning() — the reading: inbox_claim (10 minute lease, never above the day's AI quota; none when
      the budget is spent) → the stored bytes → ONE ai-extract request (doc_type 'archive': classify, then read a read kind;
      the Jeddah reversal correction; reuse of an earlier reading of the same bytes) → an unlinked reading draft
      (document_extractions, review pending) → inbox_file_result. The daily cap / the budget → the run pauses. Closing the
      page loses nothing (the lease expires).
    retryItem(itemId, opts) — a failed reading back to the queue (inbox_retry), then run.

  Nothing here writes to a transaction: the link (container → B/L → declaration → importer, else «معاملة جديدة») is
  suggested by the server and saved only by the staff click «تأكيد» (inbox_confirm). Pasted / shared TEXT never enters
  (messages and attachments are data, not commands): only files.

  Pure helpers (tests): ACCEPT, ACCEPT_EXT, VIAS, refuseReason, normMime, pasteName, viaOf, kindHint, acceptAttr, localDupes.
  Comments in English; no UI text here (today.js uses assets/i18n/inbx.js).
*/
(function () {
  'use strict';

  var VERSION = 'inbox-queue-1';
  // = the documents bucket allowed_mime_types (20261031000500_storage.sql); others would be refused by the storage upload
  var ACCEPT = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'];
  var ACCEPT_EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    heic: 'image/heic', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv' };
  var MIME_EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'text/csv': 'csv' };
  // = status_labels inbox_via (manual sources; 'forward' is reserved for email forwarding)
  var VIAS = ['picker', 'camera', 'drop', 'folder', 'paste', 'share'];
  var MAX_BYTES = 26214400;
  var MAX_FILES = 1000;          // one drop; more are listed as refused (too_many), never silently dropped

  function Q() { return typeof window !== 'undefined' && window.MarsaArcQueue ? window.MarsaArcQueue : (typeof require === 'function' ? safeRequire() : null); }
  function safeRequire() { try { return require('../arc/arc-queue.js'); } catch (e) { return null; } }
  function apiOf(opts) { return (opts && opts.api) || (typeof window !== 'undefined' ? window.MarsaApi : null); }
  function errOf(r) { return r && r.error ? r.error : null; }
  function codeOf(e) { return e && e.code ? String(e.code) : 'UNKNOWN'; }

  /* ------------------------------------------------------------------ pure */
  // the media type of a file: its own type (image/jpg → image/jpeg; an empty or generic type → by the extension)
  function normMime(file) {
    file = file || {};
    var t = String(file.type || file.mime || '').toLowerCase().split(';')[0].trim();
    if (t === 'image/jpg' || t === 'image/pjpeg') t = 'image/jpeg';
    if (t === 'application/csv' || t === 'text/comma-separated-values') t = 'text/csv';
    if (t === 'image/heif') t = 'image/heic';
    if (t && t !== 'application/octet-stream') return t.slice(0, 100);
    var m = /\.([a-z0-9]{2,5})$/i.exec(String(file.name || ''));
    return m && ACCEPT_EXT[m[1].toLowerCase()] ? ACCEPT_EXT[m[1].toLowerCase()] : t;
  }
  // why a file cannot enter: 'empty' | 'too_large' | 'type_not_allowed' | null
  function refuseReason(file) {
    if (!file) return 'empty';
    var n = Number(file.size);
    if (!isFinite(n) || n < 1) return 'empty';
    if (n > MAX_BYTES) return 'too_large';
    return ACCEPT.indexOf(normMime(file)) === -1 ? 'type_not_allowed' : null;
  }
  function pad(n, w) { n = String(Math.floor(Math.abs(n))); while (n.length < (w || 2)) n = '0' + n; return n; }
  // a name for a pasted image / file without one: paste-YYYYMMDD-HHMMSS.<ext> (digits 0-9, the local time)
  function pasteName(date, mime) {
    var d = date instanceof Date && !isNaN(date.getTime()) ? date : new Date();
    var ext = MIME_EXT[normMime({ type: mime })] || 'png';
    return 'paste-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.' + ext;
  }
  // the intake source → inbox_via ('drop' with a folder inside → 'folder'; unknown → 'picker')
  function viaOf(source, entries) {
    var s = String(source || '').toLowerCase();
    if (s === 'drop' && Array.isArray(entries) && entries.some(function (e) { return e && e.folder; })) return 'folder';
    return VIAS.indexOf(s) !== -1 ? s : 'picker';
  }
  // a kind hint from the name, only for a kind that is never read (the archive rule)
  function kindHint(name, kindFromName) {
    var q = Q();
    return q && q.pure ? q.pure.kindHint(name, kindFromName) : null;
  }
  // the <input accept> value
  function acceptAttr() {
    return ACCEPT.concat(Object.keys(ACCEPT_EXT).map(function (e) { return '.' + e; })).join(',');
  }
  // the rows of one register payload whose bytes are the same as an earlier row of the same payload → {client_key: first key}
  function localDupes(files) {
    var first = {}, out = {};
    (files || []).forEach(function (f) {
      if (!f || !f.sha256) return;
      if (first[f.sha256]) out[f.client_key] = first[f.sha256]; else first[f.sha256] = f.client_key;
    });
    return out;
  }
  // a file without a name (a pasted image) gets one, and a file without a usable type (an .xlsx / .heic some browsers leave
  // untyped) gets the type of its extension: the storage upload sends file.type and the bucket refuses anything else.
  // The bytes are never changed (a File wrapping the same Blob).
  function named(file, now) {
    if (!file) return file;
    var name = file.name ? String(file.name) : pasteName(now || new Date(), file.type);
    var type = normMime({ type: file.type, name: name });
    if (file.name && (file.type || '') === type) return file;
    try {
      if (typeof File === 'function') {
        var f = new File([file], name, { type: type || file.type || '' });
        if (file.webkitRelativePath) { try { Object.defineProperty(f, 'webkitRelativePath', { value: file.webkitRelativePath }); } catch (e) { /* read-only */ } }
        return f;
      }
    } catch (e) { /* old browser */ }
    try { if (!file.name) Object.defineProperty(file, 'name', { value: name }); } catch (e) { /* read-only */ }
    return file;
  }

  /* ------------------------------------------------------------------ adapter (the inbox calls of the API) */
  function adapter(API, scope) {
    scope = scope || {};
    return {
      key: 'inbox:' + (scope.orgId || 'active'),
      register: function (_s, files) {
        // the same bytes twice in one payload: only the first is sent; the others are local duplicates of it (never uploaded)
        var dup = localDupes(files);
        var send = files.filter(function (f) { return !dup[f.client_key]; });
        return API.inboxRegisterFiles({ orgId: scope.orgId, branchId: scope.branchId, via: scope.via, files: send }).then(function (res) {
          if (errOf(res)) return res;
          var rows = Array.isArray(res.data) ? res.data.slice() : [];
          var byKey = {};
          rows.forEach(function (x) { if (x && x.client_key) byKey[x.client_key] = x; });
          Object.keys(dup).forEach(function (k) {
            var f = byKey[dup[k]];
            rows.push({ client_key: k, item_id: f ? f.item_id : null, storage_path: null, state: 'duplicate', stored: false,
              dup_of: f ? f.item_id : null, again: false, known: null, reused: null, local: true });
          });
          return { data: rows, error: null };
        });
      },
      upload: function (path, file) { return API.inboxUploadBytes(path, file); },
      markStored: function (id) { return API.inboxMarkStored(id); },
      blob: function (path) { return API.inboxFileBlob(path); },
      claim: function (_s, n) { return API.inboxClaim(scope.orgId, n); },
      result: function (id, payload) { return API.inboxFileResult(id, payload); },
      regroup: null,
      pause: null
    };
  }

  /* ------------------------------------------------------------------ intake */
  var last = null;   // the last ingest (retry keeps the Files of failed uploads)
  // entries = [{file: File, folder?, ref?}] (ref: the caller's own key, e.g. a share-stash entry, echoed on each row)
  // opts = {api?, orgId?, branchId?, via drop|folder|paste|share|picker|camera, kindFromName?, onRow(row)?, onDone(result)?}
  // → Promise<{rows:[{client_key, name, folder, size, mime, item_id, storage_path, state, status
  //   stored|duplicate|known|failed|rejected, reason?, dup_of?, known?, reused?, ref?}], refused, failed, stored, duplicate, known}>
  function ingest(entries, opts) {
    opts = opts || {};
    var API = apiOf(opts), q = Q();
    var now = new Date();
    var list = (Array.isArray(entries) ? entries : []).filter(function (e) { return e && e.file; })
      .map(function (e) { return { file: named(e.file, now), folder: e.folder, fullPath: e.fullPath, ref: e.ref }; });
    var via = viaOf(opts.via, list);
    var out = [];
    var emit = function (r) { if (typeof opts.onRow === 'function') { try { opts.onRow(r); } catch (e) { /* the screen's problem */ } } };
    var ok = [];
    list.forEach(function (e, i) {
      var why = i >= MAX_FILES ? 'too_many' : refuseReason(e.file);
      if (why) {
        var r = { client_key: 'r' + i, name: String(e.file.name || '').slice(0, 255), folder: q && q.pure ? q.pure.folderOf(e) : '',
          size: Number(e.file.size) || 0, mime: normMime(e.file), item_id: null, storage_path: null, state: null, status: 'rejected',
          reason: why, ref: e.ref == null ? null : e.ref };
        out.push(r); emit(r);
      } else ok.push(e);
    });
    var summary = function (rows) {
      var c = function (st) { return rows.filter(function (r) { return r.status === st; }).length; };
      return { rows: rows, refused: c('rejected'), failed: c('failed'), stored: c('stored'), duplicate: c('duplicate'), known: c('known') };
    };
    if (!ok.length) return Promise.resolve(summary(out));
    if (!API || !q) {
      ok.forEach(function (e, i) {
        var r = { client_key: 'k' + i, name: String(e.file.name || ''), status: 'failed', reason: 'MRS_CONFIG', ref: e.ref == null ? null : e.ref };
        out.push(r); emit(r);
      });
      return Promise.resolve(summary(out));
    }
    var refOf = function (key) { var m = /^k(\d+)$/.exec(String(key || '')); var e = m ? ok[Number(m[1])] : null; return e && e.ref != null ? e.ref : null; };
    var shape = function (r) {
      return { client_key: r.client_key, name: r.name, folder: r.folder, size: r.size, mime: normMime({ type: r.mime, name: r.name }),
        item_id: r.file_id, storage_path: r.storage_path, state: r.state, status: r.status, reason: r.reason, sha256: r.sha256,
        dup_of: r.dup_of, known: r.known, reused: r.reused, again: r.again, ref: refOf(r.client_key) };
    };
    var A = adapter(API, { orgId: opts.orgId, branchId: opts.branchId, via: via });
    return q.ingest(null, ok, { api: API, adapter: A, kindFromName: opts.kindFromName, onRow: function (r) { emit(shape(r)); } }).then(function (res) {
      last = { res: res, adapter: A, api: API };
      var rows = out.concat((res.rows || []).map(shape));
      var s = summary(rows);
      if (typeof opts.onDone === 'function') { try { opts.onDone(s); } catch (e) { /* the screen's problem */ } }
      return s;
    });
  }
  // a row whose upload failed: upload the same File again (still in memory) → the row
  function retry(clientKey, opts) {
    var q = Q();
    if (!last || !q) return Promise.resolve(null);
    return q.retry(last.res, clientKey, { api: last.api, adapter: last.adapter }).then(function (r) {
      return r ? { client_key: r.client_key, name: r.name, item_id: r.file_id, storage_path: r.storage_path, state: r.state,
        status: r.status, reason: r.reason } : null;
    });
  }

  /* ------------------------------------------------------------------ reading */
  // opts = {api?, orgId?, lang?, extractionRow?, onFile({file_id, status, kind?, error?}), onProgress(progress), onState}
  // → Promise<{state done|paused|stopped, reason, done}>
  function run(opts) {
    opts = opts || {};
    var API = apiOf(opts), q = Q();
    if (!API || !q) return Promise.resolve({ state: 'stopped', reason: 'MRS_CONFIG', done: 0 });
    var A = adapter(API, { orgId: opts.orgId });
    return q.run(A.key, { api: API, adapter: A, orgId: opts.orgId, lang: opts.lang, extractionRow: opts.extractionRow,
      onFile: opts.onFile, onProgress: opts.onProgress, onState: opts.onState });
  }
  function keyOf(opts) { return 'inbox:' + ((opts && opts.orgId) || 'active'); }
  function stop(opts) { var q = Q(); return q ? q.stop(keyOf(opts)) : Promise.resolve(null); }
  function isRunning(opts) { var q = Q(); return !!(q && q.isRunningKey && q.isRunningKey(keyOf(opts))); }
  // «إعادة القراءة»: a failed item back to the queue, then the reading runs (the same lease rules)
  function retryItem(itemId, opts) {
    var API = apiOf(opts);
    if (!API) return Promise.resolve({ error: { code: 'MRS_CONFIG' } });
    return API.inboxRetry(itemId).then(function (r) {
      if (errOf(r)) return r;
      if (!isRunning(opts)) run(opts);
      return r;
    });
  }

  var PURE = { ACCEPT: ACCEPT, ACCEPT_EXT: ACCEPT_EXT, VIAS: VIAS, MAX_BYTES: MAX_BYTES, MAX_FILES: MAX_FILES, refuseReason: refuseReason,
    normMime: normMime, pasteName: pasteName, viaOf: viaOf, kindHint: kindHint, acceptAttr: acceptAttr, localDupes: localDupes,
    codeOf: codeOf };
  var OUT = { VERSION: VERSION, ingest: ingest, retry: retry, run: run, stop: stop, isRunning: isRunning, retryItem: retryItem,
    adapter: adapter, pure: PURE };
  if (typeof window !== 'undefined') window.MarsaInboxQueue = OUT;
  if (typeof module === 'object' && module.exports) module.exports = OUT;
})();
