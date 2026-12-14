/* ==========================================================================
   مرسى | MARSA — the three-way match of SAVED readings, shared by the matching page and the transaction screen
   → window.MarsaMatchCore (browser) / module.exports (Node tests)
   --------------------------------------------------------------------------
   Owner decision 2026-12-12 (5): the transaction's draft card (ops/tx-draft.js, #txv) runs the same comparison as
   ocr.html#match-tx from the readings already saved on the transaction — no new AI reading, no quota — and saves it with
   the same RPC. So the pure parts live here once:
     * pickReadings / readingOf / savedMatchIds / savedDiff / savedSummary / noteOfSaved (moved from ocr-match.js, which
       re-exports them unchanged through window.MarsaOcrMatchPure);
     * engineInput(entries) — the shaping compareReadings gives the engine (doc-match.js);
     * compute(E, entries) — E.compare(…) at the strict level (the only level the matching page offers);
     * payloadRows(R, pairs, correctedFn) — the rows saveDocumentMatch stores (ocr-match.js calls it too);
     * tagNote(note, tag) — the reviewer's note + the check-level line (stripped again by noteOfSaved);
     * savePayload(o) — the saveDocumentMatch options of a three-way match on a transaction;
     * cleanOf(R) — the server rule of approve_transaction (v_clean, migration 20261127000100);
     * draftPayload(st) / draftKey(prev, o, gen) — the createDraftTransaction options of a new draft transaction (moved from
       ocr-match.js; shared with the new running-transaction screen ops/tx-new.js, owner decision 2026-12-14).
   ES5, no DOM, no network.
   ========================================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MarsaMatchCore = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function isUuid(s) { return UUID.test(String(s || '')); }
  var SLOTS = ['invoice', 'bl', 'declaration', 'packing'];
  var KIND_SLOT = { commercial_invoice: 'invoice', bill_of_lading: 'bl', packing_list: 'packing', customs_declaration: 'declaration' };
  var PAIRS = { inv_bl: ['invoice', 'bl'], inv_decl: ['invoice', 'declaration'], bl_decl: ['bl', 'declaration'],
    inv_pack: ['invoice', 'packing'], bl_pack: ['bl', 'packing'], decl_pack: ['declaration', 'packing'] };

  // the reviewer's note of a saved match without the check-level line tagNote() appended ([…] on the last line)
  function noteOfSaved(note) {
    var lines = String(note || '').split('\n');
    if (lines.length && /^\[[^\]\n]{1,80}\]$/.test(lines[lines.length - 1].trim())) lines.pop();
    return lines.join('\n').trim().slice(0, 1000);
  }
  // the saved note: the reviewer's note + one line with the check level (save_document_match has no field for it; the note
  // is free text ≤ 1000). tag = the line's text without brackets ('' = no line)
  function tagNote(note, tag) {
    var n = String(note || '').trim().slice(0, 1000);
    var t = tag ? '[' + String(tag).slice(0, 80) + ']' : '';
    if (!t) return n;
    return (n ? n.slice(0, 1000 - t.length - 1) + '\n' : '') + t;
  }
  // the readings of a saved match: [slot, extraction id] for each one it was saved with
  function savedMatchIds(m) {
    m = m || {};
    var out = [];
    [['invoice', m.invoice_extraction_id], ['bl', m.bl_extraction_id], ['declaration', m.declaration_extraction_id], ['packing', m.packing_extraction_id]]
      .forEach(function (x) { if (isUuid(x[1])) out.push(x); });
    return out;
  }
  // the saved result vs the one computed again now: null when equal, else { saved, now } (overall + counts as text)
  function savedDiff(m, R) {
    if (!m || !R) return null;
    var c = m.counts || {}, rc = R.counts || {};
    var keys = ['match', 'partial', 'missing', 'mismatch'];
    var same = m.overall === R.overall && keys.every(function (k) { return Number(c[k] || 0) === Number(rc[k] || 0); });
    if (same) return null;
    var txt = function (o, cc) { return o + ' ' + keys.map(function (k) { return Number(cc[k] || 0); }).join('/'); };
    return { saved: txt(m.overall, c), now: txt(R.overall, rc) };
  }
  // the short summary of a saved match: its files (slot order) and only the differences found (mismatch, then partial, then
  // missing; «match» / «info» rows are left out). names = [{ id, doc_type, source_name }]
  var SUM_ORDER = { mismatch: 0, partial: 1, missing: 2 };
  function sumVal(v, sep) {
    if (v == null || v === '') return '';
    var s = typeof v === 'object' ? (Array.isArray(v) ? v.map(function (x) { return x && typeof x === 'object' ? JSON.stringify(x) : String(x); }).join(sep || '، ') : JSON.stringify(v)) : String(v);
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > 160 ? s.slice(0, 159) + '…' : s;
  }
  function savedSummary(m, names, sep) {
    if (!m) return { files: [], diffs: [] };
    var byId = {};
    (Array.isArray(names) ? names : []).forEach(function (n) { if (n && n.id) byId[String(n.id).toLowerCase()] = n; });
    var files = savedMatchIds(m).map(function (x) {
      var n = byId[String(x[1]).toLowerCase()];
      return { doc: x[0], name: n && n.source_name ? String(n.source_name) : '', pages: n && n.source_pages ? Number(n.source_pages) || null : null };
    });
    var diffs = [];
    (Array.isArray(m.rows) ? m.rows : []).forEach(function (r, i) {
      if (!r || !Object.prototype.hasOwnProperty.call(SUM_ORDER, r.status)) return;
      var vals = {};
      files.forEach(function (f) { vals[f.doc] = sumVal(r.values ? r.values[f.doc] : null, sep); });
      diffs.push({ key: String(r.key || ''), status: r.status, critical: !!r.critical, label_ar: r.label_ar || r.key || '', label_en: r.label_en || r.key || '',
        detail_ar: r.detail_ar || '', detail_en: r.detail_en || '', values: vals, i: i });
    });
    diffs.sort(function (a, b) { return SUM_ORDER[a.status] - SUM_ORDER[b.status] || (b.critical - a.critical) || a.i - b.i; });
    diffs.forEach(function (d) { delete d.i; });
    return { files: files, diffs: diffs };
  }
  // the readings of a transaction (newest first, as listExtractions returns them) → { invoice, bl, packing } (the latest live one
  // of each kind; the declaration comes from the declaration approval, never from this list)
  function pickReadings(list) {
    var out = {};
    (Array.isArray(list) ? list : []).forEach(function (r) {
      if (!r || r.voided_at || !isUuid(r.id)) return;
      var k = KIND_SLOT[r.doc_type];
      if (!k || k === 'declaration' || out[k]) return;
      out[k] = r;
    });
    return out;
  }
  // a saved extraction row → a compareReadings entry (its values = the reading + the reviewer's corrections; the row is
  // reused when the match is saved, never saved twice)
  function readingOf(row, slot) {
    row = row || {};
    var vals = {}, fields = {}, list = [];
    [row.extracted_fields, row.reviewed_fields].forEach(function (o) {
      if (!o || typeof o !== 'object') return;
      Object.keys(o).forEach(function (k) {
        var v = o[k];
        if (typeof v === 'number' && isFinite(v)) v = String(v);
        if (typeof v === 'string' && v.trim() && /^[a-z_]{2,40}$/.test(k)) vals[k] = v.slice(0, 2000);
      });
    });
    Object.keys(vals).forEach(function (k) { fields[k] = { value: vals[k], score: null }; list.push({ name: k, value: vals[k] }); });
    var name = String(row.source_name || '').slice(0, 300);
    return {
      slot: slot, label: name, fileName: name, fields: fields,
      items: Array.isArray(row.line_items) ? row.line_items.slice(0, 500) : [],
      res: { fields: list, line_items: [], containers: [], doc_type: row.doc_type, detected_type: row.doc_type, kind: row.doc_type,
        extraction_id: row.id, reused: true, transaction_id: row.transaction_id || null, mean_confidence: row.mean_confidence == null ? null : Number(row.mean_confidence) },
      saved: { id: row.id, doc_type: row.doc_type, transaction_id: row.transaction_id || null, document_id: row.document_id || null }
    };
  }
  // compareReadings entries → the engine input { invoice: {fields, items}, bl: …, declaration?: …, packing?: … }: the first
  // entry of a slot wins; a value that differs from the reading's own answer (res.fields) counts as a correction (score 1),
  // exactly as ocr-match.js compareReadings shapes it. Fewer than two documents → null.
  function engineInput(entries) {
    var picked = {}, n = 0;
    (Array.isArray(entries) ? entries : []).forEach(function (x) {
      if (!x || typeof x !== 'object' || SLOTS.indexOf(x.slot) === -1 || picked[x.slot] || !x.fields || typeof x.fields !== 'object') return;
      picked[x.slot] = x; n++;
    });
    if (n < 2) return null;
    var o = {};
    SLOTS.forEach(function (k) {
      var x = picked[k];
      if (!x) return;
      var res = x.res && typeof x.res === 'object' ? x.res : { fields: [] };
      var orig = {}, fields = {};
      (Array.isArray(res.fields) ? res.fields : []).forEach(function (f) {
        if (f && typeof f.name === 'string' && typeof f.value === 'string' && /^[a-z_]{2,40}$/.test(f.name) && !(f.name in orig)) orig[f.name] = f.value;
      });
      Object.keys(x.fields).forEach(function (key) {
        var f = x.fields[key];
        if (!/^[a-z_]{2,40}$/.test(key) || !f || typeof f.value !== 'string' || !f.value) return;
        var c = f.score == null ? null : Number(f.score);
        if (c != null && !isFinite(c)) c = null;
        var v = f.value.slice(0, 2000);
        fields[key] = Object.prototype.hasOwnProperty.call(orig, key) && orig[key] === v ? { value: v, score: c }
          : { value: v, score: 1, corrected: true, origScore: c };
      });
      o[k] = { fields: fields, items: Array.isArray(x.items) ? x.items.slice(0, 500) : [] };
    });
    return o;
  }
  // the engine at the matching page's level: strict when the engine has levels (owner 2026-11-13: «خلي الديفولت 100%»)
  var CHECK = 'strict';
  function compute(E, entries) {
    if (!E || typeof E.compare !== 'function') return null;
    var inp = engineInput(entries);
    if (!inp) return null;
    var hasLevel = !!(E.CHECK_MODES && E.CHECK_MODES.indexOf(CHECK) !== -1);
    return hasLevel ? E.compare(inp, { mode: CHECK }) : E.compare(inp);
  }
  // the rows to save: only the documents / pairs of this result (the database refuses a declaration key in a two-way match);
  // correctedFn(row) → true marks a row whose value a reviewer corrected
  function payloadRows(R, pairs, correctedFn) {
    if (!R || !Array.isArray(R.rows)) return [];
    var P = pairs && typeof pairs === 'object' ? pairs : PAIRS;
    var docs = Array.isArray(R.documents) ? R.documents : [];
    return R.rows.map(function (r) {
      var o = { key: r.key, label_ar: r.label_ar, label_en: r.label_en, values: {}, status: r.status, detail_ar: r.detail_ar, detail_en: r.detail_en,
        critical: !!r.critical, conf: {}, pairs: {} };
      Object.keys(P).forEach(function (p) {
        var d = P[p];
        if (docs.indexOf(d[0]) !== -1 && docs.indexOf(d[1]) !== -1) o.pairs[p] = r.pairs ? (r.pairs[p] || null) : null;
      });
      docs.forEach(function (k) {
        o.values[k] = r.values && r.values[k] !== undefined ? r.values[k] : null;
        o.conf[k] = r.conf ? (r.conf[k] == null ? null : r.conf[k]) : null;
      });
      if (typeof correctedFn === 'function' ? correctedFn(r) : !!r.corrected) o.corrected = true;
      return o;
    });
  }
  // a clean match = the server rule of approve_transaction: overall «match», no mismatched and no missing row
  function cleanOf(R) {
    var c = (R && R.counts) || {};
    return !!R && R.overall === 'match' && !(Number(c.mismatch) > 0) && !(Number(c.missing) > 0);
  }
  // o = { R, ids: {invoice, bl, declaration, packing?}, txId, note?, tag?, idemKey?, orgId? } → the saveDocumentMatch options
  // (a three-way match on the transaction; no rows ticked — the approval itself is the review) | null
  function savePayload(o) {
    o = o || {};
    var R = o.R, ids = o.ids || {};
    if (!R || !isUuid(ids.invoice) || !isUuid(ids.bl) || !isUuid(ids.declaration) || !isUuid(o.txId)) return null;
    var out = {
      transactionId: o.txId, invoiceExtractionId: ids.invoice, blExtractionId: ids.bl, declarationExtractionId: ids.declaration,
      packingExtractionId: isUuid(ids.packing) ? ids.packing : null,
      mode: R.mode, engineVersion: R.version, overall: R.overall, counts: R.counts, rows: payloadRows(R), reviewedRows: [],
      note: tagNote(o.note, o.tag)
    };
    if (o.orgId) out.orgId = o.orgId;
    if (o.idemKey) out.idempotencyKey = o.idemKey;
    return out;
  }

  // the new-transaction panel → createDraftTransaction options { o } | { error: 'version' | 'client' | 'chassis' } (moved from
  // ocr-match.js unchanged, owner decision 2026-12-14: the new running-transaction screen ops/tx-new.js uses the same rules)
  function draftPayload(st) {
    st = st || {};
    if (typeof st.version !== 'number' || !isFinite(st.version)) return { error: 'version' };
    if (!isUuid(st.clientId)) return { error: 'client' };
    var o = { version: st.version, newTransaction: { clientId: st.clientId, operation: st.operation === 'export' ? 'export' : 'import',
      mode: ['sea', 'air', 'land'].indexOf(st.mode) !== -1 ? st.mode : 'sea' } };
    if (st.roro) {
      var ch = String(st.chassis || '').trim();
      if (!ch) return { error: 'chassis' };
      o.cargoUnitType = 'roro'; o.chassisNo = ch.slice(0, 40);
      var pl = String(st.plate || '').trim();
      if (pl) o.vehiclePlateNo = pl.slice(0, 20);
    }
    if (st.confirmClient) o.confirmClient = true;
    if (st.idemKey) o.idemKey = st.idemKey;
    return { o: o };
  }
  // one key per request signature: a retry of the same request replays, a changed one (other client / mode …) is new
  function draftKey(prev, o, gen) {
    var sig = JSON.stringify([o && o.newTransaction || null, o && o.cargoUnitType || null, o && o.chassisNo || null, o && o.vehiclePlateNo || null, !!(o && o.confirmClient)]);
    if (prev && prev.sig === sig && prev.key) return prev;
    return { sig: sig, key: typeof gen === 'function' ? gen() : null };
  }
  return {
    VERSION: 'mc-1', SLOTS: SLOTS.slice(), KIND_SLOT: KIND_SLOT, PAIRS: PAIRS, CHECK: CHECK, isUuid: isUuid,
    noteOfSaved: noteOfSaved, tagNote: tagNote, savedMatchIds: savedMatchIds, savedDiff: savedDiff, savedSummary: savedSummary,
    pickReadings: pickReadings, readingOf: readingOf, engineInput: engineInput, compute: compute, payloadRows: payloadRows,
    cleanOf: cleanOf, savePayload: savePayload, draftPayload: draftPayload, draftKey: draftKey
  };
});
