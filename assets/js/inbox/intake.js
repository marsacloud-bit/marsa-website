/* ==========================================================================
   مرسى | MARSA — phase 8: the manual intake into the inbox → window.MarsaInboxIntake
   --------------------------------------------------------------------------
   Owner spec: docs/owner/new-tx-flow-redesign-2026-12-01.md ج5, «طريقتان للإدخال … 1. يدوية»: drag and drop of many
   files or a whole folder, paste (a copied image or file), share from a phone (sw.js + share-stash.js, picked up by
   today.js) and the «إضافة مستندات» button (files, a folder, the camera on a phone; iOS uses this button).
   No screen of its own: today.js and msg/inbox.js mount it. Nothing is saved here; the entries go to onEntries and the
   inbox queue (window.MarsaInboxQueue) stores them before anything is read.

     attach(root, { onEntries(entries, via), dropTarget?, paste? (default true) }) → handle
       entries = [{file, folder, name}], via = picker | camera | folder | drop | paste (status_labels inbox_via)
       handle = { pickFiles(), pickFolder(), pickCamera(), detach() }
       - hidden <input type=file multiple accept=…>, a folder input (webkitdirectory) and a camera input
         (accept=image/*, capture=environment) are appended to root;
       - drag and drop on dropTarget (default root): folders are walked (the phase 7 reader
         MarsaOps.views.archive_entry._pure.readDrop when loaded, else the plain file list);
       - paste: one document listener while attached, ignored while typing in an input / textarea / contenteditable;
         only clipboard FILES are taken (a pasted image gets the name paste-YYYYMMDD-HHMMSS.<ext>); pasted text is
         ignored (messages are data, never commands).
     split(entries) → { ok:[entry], refused:[{name, reason}] }  a refused file is LISTED with its reason, never dropped
       silently (reasons: type_not_allowed | too_large | empty).
   Pure helpers (tests): ACCEPT, ACCEPT_ATTR, mimeOf, refuseReason, pasteName, isTypingTarget, clipboardFiles, split.
   ES5; no UI text here.
   ========================================================================== */
(function () {
  'use strict';

  var MAX_BYTES = 26214400;   // the documents bucket limit (25 MB)
  // the documents bucket's allowed_mime_types (20261031000500_storage.sql)
  var ACCEPT = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'];
  var EXT = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv' };
  var MIME_EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic' };
  var ACCEPT_ATTR = ACCEPT.concat(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.heic', '.xlsx', '.csv']).join(',');
  var JUNK_RE = /^(\.|~\$)|^(thumbs\.db|desktop\.ini)$/i;

  /* ------------------------------------------------------------------ pure */
  // the media type of a file: its own type (image/jpg → image/jpeg), else by the extension; '' when unknown
  function mimeOf(file) {
    file = file || {};
    var t = String(file.type || '').toLowerCase();
    if (t === 'image/jpg' || t === 'image/pjpeg') t = 'image/jpeg';
    if (t === 'application/csv') t = 'text/csv';
    if (t && t !== 'application/octet-stream') return t;
    var m = /\.([a-z0-9]{2,5})$/i.exec(String(file.name || ''));
    return m && EXT[m[1].toLowerCase()] ? EXT[m[1].toLowerCase()] : t;
  }
  // why a file cannot enter the inbox, or null
  function refuseReason(file) {
    if (!file || typeof file !== 'object') return 'empty';
    var n = Number(file.size);
    if (!(n > 0)) return 'empty';
    if (n > MAX_BYTES) return 'too_large';
    return ACCEPT.indexOf(mimeOf(file)) === -1 ? 'type_not_allowed' : null;
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  // the name of a pasted file without one of its own: paste-YYYYMMDD-HHMMSS.<ext> (digits 0-9, local time)
  function pasteName(date, mime) {
    var d = date instanceof Date && !isNaN(date) ? date : new Date();
    var ext = MIME_EXT[String(mime || '').toLowerCase()] || 'png';
    return 'paste-' + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) + '.' + ext;
  }
  // focus is in a place where the user types (a paste there is text for that field, never a document)
  function isTypingTarget(n) {
    for (var p = n; p && p.nodeType !== 9; p = p.parentNode) {
      var tag = String(p.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (p.isContentEditable || (typeof p.getAttribute === 'function' && (p.getAttribute('contenteditable') === '' || p.getAttribute('contenteditable') === 'true'))) return true;
      if (!p.parentNode) break;
    }
    return false;
  }
  // the FILES of a clipboard (files first, else the file items); text items are ignored
  function clipboardFiles(cd) {
    if (!cd) return [];
    var out = Array.prototype.slice.call(cd.files || []).filter(Boolean);
    if (out.length) return out;
    Array.prototype.slice.call(cd.items || []).forEach(function (it) {
      if (it && it.kind === 'file' && typeof it.getAsFile === 'function') { var f = it.getAsFile(); if (f) out.push(f); }
    });
    return out;
  }
  // a copy of the file with a media type the bucket accepts (a file whose type the browser left empty, named .pdf)
  function withType(file, name) {
    var mime = mimeOf(file), nm = name || file.name;
    if ((file.type === mime && nm === file.name) || typeof File !== 'function') return file;
    try { return new File([file], nm, { type: mime, lastModified: file.lastModified || Date.now() }); } catch (e) { return file; }
  }
  // the entries split into the accepted (with a usable media type; the caller's own e.ref is kept) and the refused (listed
  // with the reason);
  // system files (.DS_Store, Thumbs.db, Office lock files) are skipped quietly
  function split(entries) {
    var ok = [], refused = [];
    (Array.isArray(entries) ? entries : []).forEach(function (e) {
      var f = e && e.file;
      var name = String((e && e.name) || (f && f.name) || '').slice(0, 255);
      if (!f) return;
      if (JUNK_RE.test(name)) return;
      var why = refuseReason(f);
      if (why) { refused.push({ name: name || '-', reason: why, size: Number(f.size) || 0, ref: e.ref == null ? null : e.ref }); return; }
      var file = withType(f, name);
      ok.push({ file: file, folder: String((e && e.folder) || '').slice(0, 255), name: name || String(file.name || ''), ref: e.ref == null ? null : e.ref });
    });
    return { ok: ok, refused: refused };
  }
  function folderOf(rel) {
    var p = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    var i = p.lastIndexOf('/');
    return i > 0 ? p.slice(0, i).slice(0, 255) : '';
  }
  function fromList(files) {
    return Array.prototype.slice.call(files || []).map(function (f) { return { file: f, folder: folderOf(f.webkitRelativePath || ''), name: f.name }; });
  }
  // a dropped DataTransfer → Promise<[{file, folder, name}]> (folders through the phase 7 reader when loaded)
  function readDrop(dt) {
    var A = window.MarsaOps && window.MarsaOps.views && window.MarsaOps.views.archive_entry;
    var rd = A && A._pure && typeof A._pure.readDrop === 'function' ? A._pure.readDrop : null;
    if (rd) { try { return Promise.resolve(rd(dt)).then(null, function () { return fromList(dt && dt.files); }); } catch (e) { /* fall back */ } }
    return Promise.resolve(fromList(dt && dt.files));
  }
  function hasFolder(entries) { return (entries || []).some(function (e) { return e && e.folder; }); }

  /* ------------------------------------------------------------------ attach */
  var ACTIVE = null;   // one intake at a time: a new view replaces the previous one (its paste listener goes)
  function attach(root, opts) {
    opts = opts || {};
    if (ACTIVE) { try { ACTIVE.detach(); } catch (e) { /* ignore */ } ACTIVE = null; }
    var doc = root && root.ownerDocument ? root.ownerDocument : document;
    var target = opts.dropTarget || root;
    var gone = false;
    function give(entries, via) {
      if (gone || !entries || !entries.length || typeof opts.onEntries !== 'function') return;
      if (root.isConnected === false) { handle.detach(); return; }   // the view was left (a drop target outside it stays quiet)
      try { opts.onEntries(entries, via); } catch (e) { /* the screen's problem */ }
    }
    function input(attrs, via) {
      var i = doc.createElement('input');
      i.setAttribute('type', 'file');
      i.className = 'inbx-file-input';
      i.setAttribute('tabindex', '-1');
      i.setAttribute('aria-hidden', 'true');
      Object.keys(attrs).forEach(function (k) { i.setAttribute(k, attrs[k]); });
      i.addEventListener('change', function () {
        var list = fromList(i.files);
        try { i.value = ''; } catch (e) { /* old browsers */ }
        give(list, via === 'picker' && hasFolder(list) ? 'folder' : via);
      });
      root.appendChild(i);
      return i;
    }
    var files = input({ multiple: '', accept: ACCEPT_ATTR }, 'picker');
    var folder = input({ multiple: '', webkitdirectory: '', directory: '' }, 'folder');
    var camera = input({ accept: 'image/*', capture: 'environment' }, 'camera');

    function live() { if (root.isConnected === false) { handle.detach(); return false; } return !gone; }
    function over(e) {
      if (!live()) return;
      if (e && e.preventDefault) e.preventDefault();
      if (target && target.classList) target.classList.add('is-over');
    }
    function leave() { if (target && target.classList) target.classList.remove('is-over'); }
    function drop(e) {
      if (!live()) return;
      if (e && e.preventDefault) e.preventDefault();
      leave();
      var dt = e && e.dataTransfer;
      if (!dt) return;
      readDrop(dt).then(function (list) { give(list, hasFolder(list) ? 'folder' : 'drop'); });
    }
    if (target) {
      target.addEventListener('dragover', over);
      target.addEventListener('dragenter', over);
      target.addEventListener('dragleave', leave);
      target.addEventListener('drop', drop);
    }
    function paste(e) {
      if (gone || !e) return;
      if (root.isConnected === false) { handle.detach(); return; }   // the view was left

      if (isTypingTarget(e.target) || isTypingTarget(doc.activeElement)) return;
      var got = clipboardFiles(e.clipboardData);
      if (!got.length) return;   // text: ignored
      if (e.preventDefault) e.preventDefault();
      var now = new Date();
      give(got.map(function (f, k) {
        var plain = !f.name || /^image\.(png|jpe?g|webp)$/i.test(f.name);
        var name = plain ? pasteName(new Date(now.getTime() + k * 1000), mimeOf(f) || f.type) : f.name;
        return { file: f, folder: '', name: name };
      }), 'paste');
    }
    if (opts.paste !== false && doc && typeof doc.addEventListener === 'function') doc.addEventListener('paste', paste);

    var handle = {
      pickFiles: function () { files.click(); },
      pickFolder: function () { folder.click(); },
      pickCamera: function () { camera.click(); },
      inputs: { files: files, folder: folder, camera: camera },
      paste: paste, drop: drop,
      detach: function () {
        gone = true;
        if (doc && typeof doc.removeEventListener === 'function') doc.removeEventListener('paste', paste);
        if (target) {
          target.removeEventListener('dragover', over); target.removeEventListener('dragenter', over);
          target.removeEventListener('dragleave', leave); target.removeEventListener('drop', drop);
        }
        if (ACTIVE === handle) ACTIVE = null;
      }
    };
    ACTIVE = handle;
    return handle;
  }

  window.MarsaInboxIntake = {
    attach: attach, split: split, readDrop: readDrop, MAX_BYTES: MAX_BYTES, ACCEPT: ACCEPT, ACCEPT_ATTR: ACCEPT_ATTR,
    pure: { mimeOf: mimeOf, refuseReason: refuseReason, pasteName: pasteName, isTypingTarget: isTypingTarget,
      clipboardFiles: clipboardFiles, split: split, folderOf: folderOf, fromList: fromList }
  };
})();
