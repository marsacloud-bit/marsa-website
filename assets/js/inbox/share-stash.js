/* ==========================================================================
   مرسى | MARSA — phase 8: the shared-files stash → self.MarsaShareStash (window AND service worker)
   --------------------------------------------------------------------------
   «مشاركة من الجوال» (docs/owner/new-tx-flow-redesign-2026-12-01.md ج5): an installed Android app receives files from
   the share sheet as a POST to admin.html?share=inbox (manifest.json share_target). sw.js reads the files and keeps them
   HERE, in IndexedDB (database 'marsa-share-inbox', store 'files'), then sends the page to #inbox_today/shared.
   The page (assets/js/inbox/today.js) shows them and saves them into the inbox only on the signed-in person's click
   (hash → register → upload → mark stored); each file leaves its entry once stored (or recognised: duplicate / known /
   refused for good), so a failed one is kept for the next try and the others are never registered twice. A file the
   worker could not keep (empty, > 25 MB, past the 50th) is kept as its name + reason only (no bytes) so the page LISTS
   it with the reason, never drops it silently. Entries older than TTL_MS (24 h) are dropped, and the shell clears the
   stash on sign-out: a shared file never waits on the device for the next person who signs in. IndexedDB is untouched
   by the worker's cache clean-up (activate only deletes Cache Storage keys).
   Only files are kept. Shared title / text / url are never stored (messages are data, never commands).

     put(files)  → Promise<key|null>  files = [File|Blob with name]; the kept ones (≤ MAX_FILES, each ≤ MAX_BYTES) with
                                      their index i, the others in refused [{name, size, reason}]; null when nothing came
     list()      → Promise<[{key, at, files:[{i, name, type, size, blob}], refused:[{name, size, reason}]}]> (oldest
                   first; entries older than TTL_MS removed)
     take(key)   → Promise<entry|null>   (read one entry, without removing it)
     done(key, idx[], clearRefused?) → Promise<number>   the files of these indices leave the entry (and its refused list
                   when asked); the entry is removed once nothing is left → the files still kept in it
     remove(key) → Promise<void>      clear() → Promise<void>   (every entry: sign-out)
     count()     → Promise<number>   (files in all entries)
   Every call resolves (never rejects): a browser without IndexedDB gives [] / 0 / null.
   ES5; no UI text here.
   ========================================================================== */
(function (g) {
  'use strict';

  var DB = 'marsa-share-inbox', STORE = 'files', VERSION = 1;
  var MAX_FILES = 50;
  var MAX_BYTES = 26214400;   // the documents bucket limit (25 MB)
  var TTL_MS = 24 * 3600 * 1000;

  function idb() { try { return g.indexedDB || null; } catch (e) { return null; } }
  function open() {
    var I = idb();
    if (!I) return Promise.resolve(null);
    return new Promise(function (res) {
      var rq;
      try { rq = I.open(DB, VERSION); } catch (e) { res(null); return; }
      rq.onupgradeneeded = function () {
        var db = rq.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
      };
      rq.onsuccess = function () { res(rq.result); };
      rq.onerror = function () { res(null); };
      rq.onblocked = function () { res(null); };
    });
  }
  // one transaction; fn(store) returns the request whose result is wanted (or nothing) → {ok, out}
  function tx(mode, fn) {
    var NO = { ok: false, out: null };
    return open().then(function (db) {
      if (!db) return NO;
      return new Promise(function (res) {
        var out = null, t;
        try {
          t = db.transaction(STORE, mode);
          var rq = fn(t.objectStore(STORE));
          if (rq) rq.onsuccess = function () { out = rq.result; };
        } catch (e) { try { db.close(); } catch (x) { /* ignore */ } res(NO); return; }
        t.oncomplete = function () { try { db.close(); } catch (x) { /* ignore */ } res({ ok: true, out: out }); };
        t.onerror = t.onabort = function () { try { db.close(); } catch (x) { /* ignore */ } res(NO); };
      });
    }, function () { return NO; });
  }
  function newKey() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  // the files worth keeping: File / Blob entries with bytes, ≤ MAX_BYTES, at most MAX_FILES (each with its index i);
  // the other File / Blob entries are listed in refused with the reason (empty / too_large / too_many), no bytes kept
  function split(files) {
    var out = [], refused = [];
    (files || []).forEach(function (f) {
      if (!f || typeof f !== 'object' || typeof f.size !== 'number') return;
      var name = String(f.name || 'shared-file').slice(0, 255);
      var why = !(f.size > 0) ? 'empty' : (f.size > MAX_BYTES ? 'too_large' : (out.length >= MAX_FILES ? 'too_many' : null));
      if (why) { refused.push({ name: name, size: f.size > 0 ? f.size : 0, reason: why }); return; }
      out.push({ i: out.length, name: name, type: String(f.type || '').slice(0, 100), size: f.size, blob: f });
    });
    return { files: out, refused: refused.slice(0, 500) };
  }
  function keepable(files) { return split(files).files; }
  function put(files) {
    var sp = split(files);
    if (!sp.files.length && !sp.refused.length) return Promise.resolve(null);
    var entry = { key: newKey(), at: new Date().toISOString(), files: sp.files, refused: sp.refused };
    return tx('readwrite', function (s) { s.put(entry); }).then(function (r) { return r.ok ? entry.key : null; });
  }
  function expired(e, now) { var t = Date.parse(e && e.at); return !isFinite(t) || now - t > TTL_MS; }
  function list() {
    return tx('readonly', function (s) { return s.getAll(); }).then(function (r) {
      var now = Date.now(), all = Array.isArray(r.out) ? r.out : [];
      var old = all.filter(function (e) { return expired(e, now); });
      var live = all.filter(function (e) { return !expired(e, now); }).map(function (e) {
        e.files = Array.isArray(e.files) ? e.files : [];
        e.files.forEach(function (f, k) { if (typeof f.i !== 'number') f.i = k; });
        e.refused = Array.isArray(e.refused) ? e.refused : [];
        return e;
      });
      var drop = old.length ? tx('readwrite', function (s) { old.forEach(function (e) { if (e && e.key) s['delete'](e.key); }); }) : Promise.resolve();
      return drop.then(function () { return live.sort(function (a, b) { return String(a.at) < String(b.at) ? -1 : 1; }); });
    });
  }
  // files of an entry are done (stored / recognised / refused for good): they leave it; nothing left → the entry goes
  function done(key, idx, clearRefused) {
    if (!key) return Promise.resolve(0);
    var gone = {};
    (idx || []).forEach(function (k) { gone[k] = true; });
    return take(key).then(function (e) {
      if (!e) return 0;
      var files = (Array.isArray(e.files) ? e.files : []).filter(function (f, k) { return !gone[typeof f.i === 'number' ? f.i : k]; });
      var refused = clearRefused ? [] : (Array.isArray(e.refused) ? e.refused : []);
      if (!files.length && !refused.length) return remove(key).then(function () { return 0; });
      e.files = files; e.refused = refused;
      return tx('readwrite', function (s) { s.put(e); }).then(function () { return files.length; });
    });
  }
  function clear() {
    return tx('readwrite', function (s) { s.clear(); }).then(function () {});
  }
  function take(key) {
    if (!key) return Promise.resolve(null);
    return tx('readonly', function (s) { return s.get(key); }).then(function (r) { return r.out || null; });
  }
  function remove(key) {
    if (!key) return Promise.resolve();
    return tx('readwrite', function (s) { s['delete'](key); }).then(function () {});
  }
  function count() {
    return list().then(function (rows) { return rows.reduce(function (n, r) { return n + ((r && r.files) || []).length; }, 0); });
  }

  g.MarsaShareStash = { put: put, list: list, take: take, done: done, remove: remove, clear: clear, count: count,
    MAX_FILES: MAX_FILES, MAX_BYTES: MAX_BYTES, TTL_MS: TTL_MS, _pure: { keepable: keepable, split: split, expired: expired } };
})(typeof self !== 'undefined' ? self : this);
