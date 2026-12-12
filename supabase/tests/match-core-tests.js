#!/usr/bin/env node
/*
  Marsa (مرسى) — owner decision 2026-12-12 (5) «الاعتماد في مكان واحد»: the three-way match of the SAVED readings, shared by
  ocr.html#match-tx (ocr-match.js) and the transaction screen's draft card (ops/tx-draft.js) through assets/js/match-core.js.
  LOCAL TESTS ONLY. No database, no network (fetch throws), no AI. Invented data only (never the live Daftra account).

  Covers:
    1. match-core.js (pure): engineInput shaping (= compareReadings), compute at the strict level, payloadRows (documents /
       pairs of the result, corrected flag), savePayload (three_way, engine by packing list, no ticked rows, the check-level
       tag stripped by noteOfSaved), cleanOf (= the server's v_clean), the moved helpers re-exported by ocr-match.js.
    2. parity: the real ocr.html#match-tx page (jsdom) saves exactly what MarsaMatchCore.savePayload builds from the same
       saved readings (a result with differences, with a packing list).
    3. the draft card (tx-draft.js, fake DOM): the inline result in words + the differences table; a clean result approves
       without the box; differences need the box, then the note; call order saveDocumentMatch → approveTransaction; an
       identical saved match is reused (no save); save ok + approve failed → the retry does not save again; a stale match →
       prepared again; no invoice + B/L reading → the fallback link only; never an AI call; read-only without the role.

  usage:
    NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/match-core-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDom } = require('./lib/fake-dom.js');

const args = process.argv.slice(2);
const QUIET = args.includes('--quiet');
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const J = JSON.stringify;

let pass = 0, fail = 0;
const fails = [];
let sec = '';
function section(t) { sec = t; if (!QUIET) console.log('\n== ' + t); }
function report(name, r) {
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
function check(name, fn) { let r; try { r = fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); } report(name, r); }
async function acheck(name, fn) { let r; try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); } report(name, r); }
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden'); };
const settle = (n) => new Promise(r => setTimeout(r, n || 5));

const C = require(path.join(ROOT, 'assets/js/match-core.js'));
const E = require(path.join(ROOT, 'assets/js/doc-match.js'));

const ORG = 'e1c50000-0000-4000-8000-0000000000aa';
const TX = 'e1c50000-0000-4000-8000-0000000000b1';
const BR = 'e1c50000-0000-4000-8000-0000000000c1';
const ID = { invoice: 'e1c50000-0000-4000-8000-000000000101', bl: 'e1c50000-0000-4000-8000-000000000102', declaration: 'e1c50000-0000-4000-8000-000000000103',
  packing: 'e1c50000-0000-4000-8000-000000000104' };
const M_OLD = 'e1c50000-0000-4000-8000-000000000201';
const DT = { invoice: 'commercial_invoice', bl: 'bill_of_lading', declaration: 'customs_declaration', packing: 'packing_list' };
// invented readings: the B/L weight differs from the declaration / packing list (a difference to confirm)
const FIELDS = {
  invoice: { invoice_number: 'INV-77', bl_number: 'TESTBL0001', shipper: 'TEST SUPPLIER CO', consignee: 'TEST BUYER EST', currency: 'USD', total: '12000', invoice_date: '2026-11-01',
    country_of_origin: 'CN', incoterms: 'CFR', hs_codes: '080410' },
  bl: { bl_number: 'TESTBL0001', container_numbers: 'TSTU 1234568', shipper: 'TEST SUPPLIER CO', consignee: 'TEST BUYER EST', gross_weight: '1000', packages_count: '10',
    package_type: 'CARTONS', port_of_loading: 'SHANGHAI', port_of_discharge: 'JEDDAH', vessel: 'TEST VESSEL' },
  declaration: { declaration_number: '1234567', invoice_number: 'INV-77', bl_number: 'TESTBL0001', container_numbers: 'TSTU 1234568', consignee: 'TEST BUYER EST',
    gross_weight: '1200', packages_count: '10', currency: 'USD', total: '12000', invoice_date: '2026-11-01', country_of_origin: 'CN', hs_codes: '080410' },
  packing: { invoice_number: 'INV-77', container_numbers: 'TSTU 1234568', gross_weight: '1200', net_weight: '1100', packages_count: '10' }
};
const extRow = (slot, over) => Object.assign({ id: ID[slot], doc_type: DT[slot], source_name: slot + '.pdf', transaction_id: TX, document_id: null,
  extracted_fields: Object.assign({}, FIELDS[slot]), reviewed_fields: null, line_items: [], mean_confidence: 90 }, over || {});

/* ================================================================ 1. pure */
section('match-core.js (pure)');
check('UMD: module.exports in Node; VERSION, the strict level, the six pairs', () =>
  (C.VERSION === 'mc-1' && C.CHECK === 'strict' && Object.keys(C.PAIRS).length === 6 && typeof C.compute === 'function') || J(Object.keys(C)));
check('engineInput: saved readings → {fields {value, score: null}, items} per slot (slot order), never «corrected»; < 2 documents → null', () => {
  const inp = C.engineInput([C.readingOf(extRow('bl'), 'bl'), C.readingOf(extRow('invoice'), 'invoice')]);
  const one = C.engineInput([C.readingOf(extRow('bl'), 'bl')]);
  return (J(Object.keys(inp)) === J(['invoice', 'bl']) && inp.bl.fields.gross_weight.value === '1000' && inp.bl.fields.gross_weight.score === null
    && !Object.keys(inp.bl.fields).some(k => inp.bl.fields[k].corrected) && Array.isArray(inp.invoice.items) && one === null) || J({ inp, one });
});
check('engineInput: a value that differs from the reading\'s own answer is a correction (score 1), like compareReadings; the first entry of a slot wins', () => {
  const a = C.readingOf(extRow('bl'), 'bl');
  a.fields.gross_weight = { value: '1200', score: 0.9 };
  const inp = C.engineInput([a, C.readingOf(extRow('bl', { extracted_fields: { gross_weight: '5' } }), 'bl'), C.readingOf(extRow('invoice'), 'invoice')]);
  return (inp.bl.fields.gross_weight.corrected === true && inp.bl.fields.gross_weight.score === 1 && inp.bl.fields.gross_weight.value === '1200') || J(inp.bl.fields.gross_weight);
});
const ENTRIES3 = ['invoice', 'bl', 'declaration'].map(k => C.readingOf(extRow(k), k));
const ENTRIES4 = ENTRIES3.concat([C.readingOf(extRow('packing'), 'packing')]);
check('compute = E.compare(engineInput, {mode: strict}) (the matching page\'s level)', () => {
  const R = C.compute(E, ENTRIES3), R2 = E.compare(C.engineInput(ENTRIES3), { mode: 'strict' });
  return (J(R) === J(R2) && R.mode === 'three_way' && R.check_mode === 'strict') || J({ m: R.mode, c: R.check_mode });
});
const R3 = C.compute(E, ENTRIES3), R4 = C.compute(E, ENTRIES4);
check('the fixture: three-way, not clean (the B/L weight differs), match-v1 / with the packing list match-v2', () =>
  (R3.overall !== 'match' && R3.counts.mismatch > 0 && R3.version === 'match-v1' && R4.version === 'match-v2' && !C.cleanOf(R3)) || J({ o: R3.overall, c: R3.counts, v: [R3.version, R4.version] }));
check('payloadRows: only the pairs of the documents in the result; values / conf per document; corrected flag from the function', () => {
  const R2 = C.compute(E, ENTRIES3.slice(0, 2));
  const p2 = C.payloadRows(R2), p3 = C.payloadRows(R3, null, r => r.key === 'gross_weight'), p4 = C.payloadRows(R4);
  return (J(Object.keys(p2[0].pairs)) === J(['inv_bl']) && J(Object.keys(p3[0].pairs)) === J(['inv_bl', 'inv_decl', 'bl_decl']) && Object.keys(p4[0].pairs).length === 6
    && J(Object.keys(p3[0].values)) === J(R3.documents) && p3.filter(r => r.corrected).map(r => r.key).join() === 'gross_weight' && !p2.some(r => r.corrected)
    && p3.length === R3.rows.length && p3.length <= 60) || J({ p2: p2[0], p3: p3[0] });
});
check('savePayload: a three-way match on the transaction, the result as computed, no ticked rows, the check-level tag (stripped by noteOfSaved), keys', () => {
  const o = C.savePayload({ R: R4, ids: ID, txId: TX, note: ' سبب الاعتماد ', tag: 'مستوى التدقيق: شديد (كل شيء 100%)', idemKey: 'k1', orgId: ORG });
  return (o.mode === 'three_way' && o.engineVersion === 'match-v2' && o.overall === R4.overall && J(o.counts) === J(R4.counts) && J(o.rows) === J(C.payloadRows(R4))
    && J(o.reviewedRows) === '[]' && o.transactionId === TX && o.invoiceExtractionId === ID.invoice && o.blExtractionId === ID.bl && o.declarationExtractionId === ID.declaration
    && o.packingExtractionId === ID.packing && o.idempotencyKey === 'k1' && o.orgId === ORG && o.note === 'سبب الاعتماد\n[مستوى التدقيق: شديد (كل شيء 100%)]'
    && C.noteOfSaved(o.note) === 'سبب الاعتماد') || J(o);
});
eq('savePayload: no packing → null id; an empty note → the tag line only; missing declaration / transaction → null',
  [C.savePayload({ R: R3, ids: { invoice: ID.invoice, bl: ID.bl, declaration: ID.declaration }, txId: TX, tag: 'T' }).packingExtractionId,
    C.savePayload({ R: R3, ids: ID, txId: TX, note: '  ', tag: 'T' }).note,
    C.savePayload({ R: R3, ids: { invoice: ID.invoice, bl: ID.bl }, txId: TX }), C.savePayload({ R: R3, ids: ID, txId: 'x' })],
  [null, '[T]', null, null]);
eq('cleanOf = the server rule (v_clean): overall match AND no mismatch AND no missing; partial alone stays clean',
  [C.cleanOf({ overall: 'match', counts: { match: 3, partial: 1 } }), C.cleanOf({ overall: 'match', counts: { missing: 1 } }), C.cleanOf({ overall: 'review', counts: {} }),
    C.cleanOf({ overall: 'match', counts: { mismatch: 1 } }), C.cleanOf(null)],
  [true, false, false, false, false]);
check('tagNote: the note is cut so note + tag ≤ 1000 characters', () => {
  const n = C.tagNote('x'.repeat(1200), 'مستوى');
  return (n.length <= 1000 && /\n\[مستوى\]$/.test(n)) || n.length;
});
check('ocr-match.js re-exports the moved helpers from match-core.js (MarsaOcrMatchPure keeps its API)', () => {
  const ctx = { window: {}, document: { readyState: 'complete', getElementById: () => null, addEventListener() {} },
    Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent, RegExp };
  ctx.window.window = ctx.window; ctx.window.document = ctx.document;
  vm.createContext(ctx);
  vm.runInContext(rd('assets/js/match-core.js'), ctx, { filename: 'match-core.js' });
  vm.runInContext(rd('assets/js/ocr-match.js'), ctx, { filename: 'ocr-match.js' });
  const P = ctx.window.MarsaOcrMatchPure, K = ctx.window.MarsaMatchCore;
  const src = rd('assets/js/ocr-match.js');
  return (['pickReadings', 'readingOf', 'savedDiff', 'savedSummary', 'noteOfSaved', 'savedMatchIds'].every(k => P[k] === K[k])
    && /PURE_CORE\.payloadRows\(S\.result, PAIR_DOCS, correctedKeys\)/.test(src) && /PURE_CORE\.tagNote\(/.test(src) && !/function pickReadings\(/.test(src)) || 'not shared';
});
check('wiring: match-core.js after doc-match.js in ocr.html (before ocr-match.js) and admin.html (before tx-draft.js); sw.js precaches it', () => {
  const o = rd('ocr.html'), a = rd('admin.html'), sw = rd('sw.js');
  const p = (h, f) => h.indexOf('src="' + f + '"');
  return (p(o, 'assets/js/doc-match.js') > 0 && p(o, 'assets/js/match-core.js') > p(o, 'assets/js/doc-match.js') && p(o, 'assets/js/ocr-match.js') > p(o, 'assets/js/match-core.js')
    && p(a, 'assets/js/doc-match.js') > 0 && p(a, 'assets/js/match-core.js') > p(a, 'assets/js/doc-match.js') && p(a, 'assets/js/ops/tx-draft.js') > p(a, 'assets/js/match-core.js')
    && p(a, 'assets/js/admin.js') > p(a, 'assets/js/ops/tx-draft.js') && sw.includes("'assets/js/match-core.js'")) || 'wiring';
});
check('match-core.js / tx-draft.js: ES5, no innerHTML, no AI call (no aiExtract / aiAccess / saveExtraction)', () => {
  const a = rd('assets/js/match-core.js'), b = rd('assets/js/ops/tx-draft.js');
  const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  return (!/=>|\blet\s|\bconst\s|`/.test(code(a) + code(b)) && !/innerHTML/.test(a + b) && !/aiExtract|aiAccess|saveExtraction|reviewExtraction/.test(code(b))) || 'es5 / ai';
});

/* ================================================================ 2. parity with the real #match-tx page */
async function parity() {
  section('parity: ocr.html#match-tx (jsdom, the real page) saves what MarsaMatchCore builds');
  let JSDOM;
  try { JSDOM = require('jsdom').JSDOM; } catch (e) { report('jsdom available (NODE_PATH)', 'jsdom missing: ' + e.message); return; }
  const html = rd('ocr.html').replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gi, '');
  const dom = new JSDOM(html, { url: 'https://marsa.test/ocr.html#match-tx=' + TX, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = globalThis.fetch; w.confirm = () => true; w.scrollTo = () => {};
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const calls = [];
  const ok = d => Promise.resolve({ data: d, error: null });
  let n = 0;
  w.MarsaApi = {
    isOnline: () => true, getSession: () => ok({ user: { id: 'u1', email: 'staff@example.com' } }), isStaff: () => ok(true), activeOrgId: () => ok(ORG),
    aiAccess: () => { calls.push('aiAccess'); return ok({ can_use: true, daily_remaining: 50 }); }, aiExtract: () => { calls.push('aiExtract'); return Promise.reject(new Error('no AI')); },
    onAuth: () => {},
    getTransactionApproval: () => ok({ ref: 'MRS-2026-000077', is_draft: true, declaration_approval: { extraction_id: ID.declaration } }),
    listExtractions: () => ok([extRow('packing'), extRow('invoice'), extRow('bl')]),
    getExtraction: id => ok(extRow(Object.keys(ID).filter(k => ID[k] === id)[0])),
    saveExtraction: r => { calls.push('saveExtraction'); return ok(r); },
    reviewExtraction: id => { calls.push('reviewExtraction'); return ok({ id }); },
    saveDocumentMatch: o => { calls.push(['saveDocumentMatch', o]); return ok({ id: 'e1c50000-0000-4000-8000-0000000004' + String(++n).padStart(2, '0'), status: 'saved' }); },
    listDocumentMatches: () => ok([]), listTransactions: () => ok([]),
    util: { uuid: () => 'e1c50000-0000-4000-8000-0000000005' + String(++n).padStart(2, '0') }
  };
  ['assets/js/i18n.js', 'assets/i18n/ocr.js', 'assets/i18n/decl.js', 'assets/js/doc-match.js', 'assets/js/match-core.js', 'assets/js/ops/fasah-sheet.js', 'assets/js/ocr-match.js']
    .forEach(f => w.eval(rd(f) + '\n//# sourceURL=' + f));
  if (w.document.readyState !== 'loading') w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  await settle(400);
  w.document.getElementById('ocr-match-save-btn').click();
  await settle(600);
  const saves = calls.filter(c => Array.isArray(c) && c[0] === 'saveDocumentMatch');
  await acheck('the page saved one three-way match on the transaction from the four saved readings, without any AI call or new reading', async () =>
    (saves.length === 1 && saves[0][1].transactionId === TX && saves[0][1].packingExtractionId === ID.packing && !calls.some(c => c === 'aiExtract' || c === 'saveExtraction')) || J(calls.map(c => Array.isArray(c) ? c[0] : c)));
  if (!saves.length) return;
  const page = saves[0][1];
  const core = C.savePayload({ R: C.compute(E, ENTRIES4), ids: ID, txId: TX, note: '', tag: 'مستوى التدقيق: شديد (كل شيء 100%)' });
  const keys = ['mode', 'engineVersion', 'overall', 'counts', 'rows', 'note', 'transactionId', 'invoiceExtractionId', 'blExtractionId', 'declarationExtractionId', 'packingExtractionId'];
  keys.forEach(k => check('same ' + k, () => J(page[k]) === J(core[k]) || J({ page: page[k], core: core[k] }).slice(0, 400)));
  check('the inline result is not clean (the approval will need the box + a note), as the page shows', () => (!C.cleanOf({ overall: page.overall, counts: page.counts })) || J(page.counts));
}

/* ================================================================ 3. the draft card */
async function draftCard() {
  section('the draft card (tx-draft.js): match inline, ONE «اعتماد المعاملة»');
  const { document } = makeDom();
  const dicts = { ar: {}, en: {} };
  const I18N = {
    register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
    t(key, vars) { let s = dicts.ar[key] != null ? dicts.ar[key] : key; if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
    lang() { return 'ar'; }
  };
  const win = { MarsaI18n: I18N, document };
  win.window = win;
  const ctx = { window: win, document, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent, RegExp };
  vm.createContext(ctx);
  ['assets/i18n/decl.js', 'assets/js/doc-match.js', 'assets/js/match-core.js', 'assets/js/ops/tx-draft.js'].forEach(f => vm.runInContext(rd(f), ctx, { filename: f }));
  const TD = win.MarsaOps.txDraft, sect = win.MarsaOps.txSections.filter(s => s.id === 'draft_approval')[0];
  const el = (tag, attrs, kids) => {
    const nd = document.createElement(tag);
    Object.keys(attrs || {}).forEach(k => {
      const v = attrs[k]; if (v == null || v === false) return;
      if (k === 'class') nd.className = v; else if (k === 'text') nd.textContent = String(v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') nd.addEventListener(k.slice(2), v); else nd.setAttribute(k, v);
    });
    [].concat(kids == null ? [] : kids).forEach(c => { if (c == null) return; nd.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return nd;
  };
  let seq = 0;
  // opts: { fields (per-slot overrides), appr, roles, readings (list), approveErr: [err…], saveErr, fullMatch }
  async function mount(opts) {
    opts = opts || {};
    const calls = [];
    const ok = d => Promise.resolve({ data: d, error: null });
    const fieldsOf = slot => Object.assign({}, FIELDS[slot], (opts.fields || {})[slot] || {});
    const approveErr = (opts.approveErr || []).slice();
    const A = {
      getTransactionApproval: id => { calls.push(['getTransactionApproval', id]); return ok(opts.appr || { is_draft: true, declaration_approval: { extraction_id: ID.declaration } }); },
      listExtractions: o => { calls.push(['listExtractions', o]); return ok(opts.readings || [extRow('invoice', { extracted_fields: fieldsOf('invoice') }), extRow('bl', { extracted_fields: fieldsOf('bl') })]); },
      getExtraction: id => { calls.push(['getExtraction', id]); const s = Object.keys(ID).filter(k => ID[k] === id)[0]; return ok(extRow(s, { extracted_fields: fieldsOf(s) })); },
      getDocumentMatch: id => { calls.push(['getDocumentMatch', id]); return ok(opts.fullMatch || null); },
      saveDocumentMatch: o => { calls.push(['saveDocumentMatch', o]); return opts.saveErr ? Promise.resolve({ data: null, error: opts.saveErr }) : ok({ id: 'e1c50000-0000-4000-8000-0000000007' + String(++seq).padStart(2, '0'), status: 'saved' }); },
      approveTransaction: (id, o) => { calls.push(['approveTransaction', id, o]); const e = approveErr.shift(); return e ? Promise.resolve({ data: null, error: e }) : ok({ approved_at: '2026-12-12T10:00:00Z' }); },
      aiExtract: () => { calls.push(['aiExtract']); return Promise.reject(new Error('no AI')); },
      aiAccess: () => { calls.push(['aiAccess']); return ok({}); }
    };
    let refreshed = 0;
    const api = { el, MarsaApi: A, can: (r) => (opts.roles || ['opsWriter']).indexOf(r) !== -1, cancelled: false, fmtDate: v => String(v), errText: e => (e && (e.code || e.message)) || String(e),
      newIdemKey: () => 'idem-' + (++seq), toast() {}, refresh() { refreshed++; } };
    const host = document.createElement('div'); document.body.appendChild(host);
    // one transaction id per mount (the card keeps its prepared match per transaction for the session)
    const tx = { id: opts.txId || ('e1c50000-0000-4000-8000-0000000010' + String(++seq).padStart(2, '0')), ref: 'MRS-2026-000077', branch_id: BR, is_draft: true, org_id: ORG };
    await sect.render(host, tx, api);
    await settle(10);
    const $ = q => host.querySelector(q);
    return { host, calls, $, api, tx, n: name => calls.filter(c => c[0] === name), refreshed: () => refreshed,
      async press(o) {
        o = o || {};
        const cb = host.querySelector('input[type="checkbox"]'); if (cb && o.confirm) cb.checked = true;
        const nt = host.querySelector('textarea'); if (nt && o.note != null) nt.value = o.note;
        host.querySelector('[data-act="txd-approve"]').click();
        await settle(15);
        return (host.querySelector('.txd-msg') || { textContent: '' }).textContent;
      } };
  }
  const CLEAN = { bl: { gross_weight: '1200' } };   // the B/L weight agrees: a clean three-way match

  // a. clean result → approve without the box, one save then one approval
  let v = await mount({ fields: CLEAN, txId: TX });
  await acheck('clean: the result in words (no differences table), «تُحفظ … مع الاعتماد», no confirmation box, the detailed match a small link', async () => {
    const sum = v.$('.txd-sum');
    const link = v.$('[data-act="txd-detail"]');
    return (v.$('.txd-inline').getAttribute('data-inline') === 'ready' && sum && sum.getAttribute('data-clean') === '1' && /متطابقة في كل الحقول/.test(sum.textContent)
      && !v.$('.txd-diffs') && !v.$('input[type="checkbox"]') && /تُحفظ هذه المطابقة/.test(v.$('.txd-saved-state').textContent) && /القراءات المحفوظة/.test(v.host.textContent)
      && link && /فتح المطابقة التفصيلية/.test(link.textContent) && link.getAttribute('href') === 'ocr.html#match-tx=' + TX + '&decl=' + ID.declaration && /btn-ghost/.test(link.className)
      && /تأكيد قراءة البيان/.test(v.host.textContent)) || v.host.textContent.slice(0, 400);
  });
  await acheck('clean: «اعتماد المعاملة» → saveDocumentMatch (three_way on the transaction, the computed result) → approveTransaction(matchId), no confirmMismatch → refresh', async () => {
    await v.press({});
    const s = v.n('saveDocumentMatch'), a = v.n('approveTransaction');
    const order = v.calls.map(c => c[0]).filter(x => x === 'saveDocumentMatch' || x === 'approveTransaction');
    return (s.length === 1 && a.length === 1 && J(order) === J(['saveDocumentMatch', 'approveTransaction']) && s[0][1].mode === 'three_way' && s[0][1].transactionId === v.tx.id
      && s[0][1].overall === 'match' && J(s[0][1].reviewedRows) === '[]' && s[0][1].orgId === ORG && a[0][2].matchId && /^e1c5/.test(a[0][2].matchId) && !a[0][2].confirmMismatch
      && v.refreshed() === 1) || J({ order, a: a.map(x => x[2]) });
  });
  check('never an AI call (no aiExtract / aiAccess) and every reading read once', () =>
    (!v.calls.some(c => c[0] === 'aiExtract' || c[0] === 'aiAccess') && v.n('getExtraction').length === 3 && v.n('listExtractions')[0][1].transactionId === v.tx.id) || J(v.calls.map(c => c[0])));

  // b. differences → box, then note; the note is the match note too
  v = await mount();
  await acheck('differences: the summary in words + «عرض الاختلافات (n)» table (field, one column per document, the status in words), the warning + box + required note', async () => {
    const t = v.$('.txd-diff-table'), sum = v.$('.txd-sum');
    const rows = t ? t.querySelectorAll('tbody tr') : [];
    const ths = t ? t.querySelectorAll('thead th').map(x => x.textContent) : [];
    return (sum && sum.getAttribute('data-clean') === '0' && /مختلف/.test(sum.textContent) && /عرض الاختلافات/.test(v.$('.txd-diffs summary').textContent)
      && rows.length > 0 && rows.every(r => ['mismatch', 'partial', 'missing'].indexOf(r.getAttribute('data-status')) !== -1)
      && J(ths) === J(['الحقل', 'الفاتورة', 'البوليصة', 'البيان', 'الحالة']) && rows.some(r => /الوزن|weight/i.test(r.textContent) && /1000/.test(r.textContent) && /1200/.test(r.textContent))
      && v.$('input[type="checkbox"]') && /مطلوبة/.test(v.host.textContent)) || J({ ths, n: rows.length, t: v.host.textContent.slice(0, 300) });
  });
  await acheck('differences: no box → refused (nothing saved); box without note → refused; box + note → save (note + tag) then approve {confirmMismatch, note}', async () => {
    const m1 = await v.press({});
    const s1 = v.n('saveDocumentMatch').length + v.n('approveTransaction').length;
    const m2 = await v.press({ confirm: true, note: '  ' });
    const s2 = v.n('saveDocumentMatch').length + v.n('approveTransaction').length;
    await v.press({ confirm: true, note: 'راجعت الوزن مع الخط' });
    const s = v.n('saveDocumentMatch'), a = v.n('approveTransaction');
    return (/أكّد أنك راجعت/.test(m1) && s1 === 0 && /اكتب ملاحظة/.test(m2) && s2 === 0 && s.length === 1 && a.length === 1
      && s[0][1].note === 'راجعت الوزن مع الخط\n[مستوى التدقيق: شديد (كل شيء 100%)]' && a[0][2].confirmMismatch === true && a[0][2].note === 'راجعت الوزن مع الخط'
      && /^e1c5/.test(a[0][2].matchId) && J(v.calls.map(c => c[0]).filter(x => x === 'saveDocumentMatch' || x === 'approveTransaction')) === J(['saveDocumentMatch', 'approveTransaction']))
      || J({ m1, m2, s1, s2, a: a.map(x => x[2]) });
  });

  // c. an identical saved match is reused: no save
  const R_DIFF = C.compute(E, ['invoice', 'bl', 'declaration'].map(k => C.readingOf(extRow(k), k)));
  const savedM = { id: M_OLD, declaration_extraction_id: ID.declaration, overall: R_DIFF.overall, counts: R_DIFF.counts, status: 'saved', created_at: '2026-12-11T08:00:00Z' };
  v = await mount({ appr: { is_draft: true, declaration_approval: { extraction_id: ID.declaration }, last_three_way_match: savedM },
    fullMatch: { id: M_OLD, invoice_extraction_id: ID.invoice, bl_extraction_id: ID.bl, declaration_extraction_id: ID.declaration, packing_extraction_id: null, status: 'saved' } });
  await acheck('an identical saved match (same result, same readings) is reused: «محفوظة على المعاملة», no save, approve with its id', async () => {
    const line = v.$('.txd-saved-state');
    await v.press({ confirm: true, note: 'سبب' });
    const a = v.n('approveTransaction');
    return (line.getAttribute('data-reuse') === '1' && /محفوظة على المعاملة/.test(line.textContent) && v.n('saveDocumentMatch').length === 0 && a.length === 1 && a[0][2].matchId === M_OLD)
      || J({ l: line.textContent, s: v.n('saveDocumentMatch').length, a: a.map(x => x[2]) });
  });
  v = await mount({ appr: { is_draft: true, declaration_approval: { extraction_id: ID.declaration }, last_three_way_match: savedM },
    fullMatch: { id: M_OLD, invoice_extraction_id: 'e1c50000-0000-4000-8000-000000000999', bl_extraction_id: ID.bl, declaration_extraction_id: ID.declaration, status: 'saved' } });
  check('a saved match with the same counts but other readings is NOT reused (a new one is saved with the approval)', () =>
    (v.$('.txd-saved-state').getAttribute('data-reuse') === '0') || v.$('.txd-saved-state').textContent);
  // review fix: the saved match's own row unknown (getDocumentMatch refused / nothing back) → never reused
  v = await mount({ appr: { is_draft: true, declaration_approval: { extraction_id: ID.declaration }, last_three_way_match: savedM }, fullMatch: null });
  await acheck('a saved match whose readings cannot be checked (getDocumentMatch gives nothing) is NOT reused: a new match is saved with the approval', async () => {
    const line = v.$('.txd-saved-state');
    await v.press({ confirm: true, note: 'سبب' });
    const a = v.n('approveTransaction'), sv = v.n('saveDocumentMatch');
    return (line.getAttribute('data-reuse') === '0' && sv.length === 1 && a.length === 1 && a[0][2].matchId !== M_OLD) || J({ l: line.textContent, s: sv.length, a: a.map(x => x[2]) });
  });
  eq('reuseOf (pure): another declaration reading / a voided match / another result → null; the same → {id}',
    [TD.pure.reuseOf(Object.assign({}, savedM, { declaration_extraction_id: ID.bl }), R_DIFF, ID, null), TD.pure.reuseOf(Object.assign({}, savedM, { status: 'voided' }), R_DIFF, ID, null),
      TD.pure.reuseOf(Object.assign({}, savedM, { overall: 'match' }), R_DIFF, ID, null), (TD.pure.reuseOf(savedM, R_DIFF, ID, null) || {}).id],
    [null, null, null, M_OLD]);

  // d. save ok + approve failed → the retry does not save again
  v = await mount({ fields: CLEAN, approveErr: [{ code: 'MRS_CONFLICT', message: 'busy' }] });
  await acheck('save ok, approval failed → message; the retry approves with the SAME match (saveDocumentMatch once)', async () => {
    const m1 = await v.press({});
    await v.press({});
    const s = v.n('saveDocumentMatch'), a = v.n('approveTransaction');
    return (/MRS_CONFLICT/.test(m1) && s.length === 1 && a.length === 2 && a[0][2].matchId === a[1][2].matchId && v.refreshed() === 1) || J({ m1, s: s.length, a: a.map(x => x[2]) });
  });
  // e. stale match → prepared again
  v = await mount({ fields: CLEAN, approveErr: [{ code: 'MRS_INVALID', field: 'match_id', message: 'x' }] });
  await acheck('a stale match (MRS_INVALID match_id) → the card is prepared again, «تغيّرت القراءات … اضغط مرة أخرى», the next press saves a new match', async () => {
    await v.press({});
    await settle(20);
    const m = (v.$('.txd-msg') || {}).textContent || '';
    await v.press({});
    return (/تغيّرت القراءات/.test(m) && v.n('saveDocumentMatch').length === 2 && v.n('approveTransaction').length === 2 && v.n('listExtractions').length === 2) || J({ m, s: v.n('saveDocumentMatch').length });
  });
  // f. no invoice + B/L reading → the fallback link only
  v = await mount({ readings: [extRow('invoice')] });
  check('no saved B/L reading: «افتح المطابقة التفصيلية» (the fallback link) and no approve button, nothing read further', () =>
    (v.$('.txd-inline').getAttribute('data-inline') === 'need_docs' && v.$('[data-act="txd-detail"]') && !v.$('[data-act="txd-approve"]') && v.n('getExtraction').length === 0) || v.host.textContent.slice(0, 300));
  // g. read-only without the role
  v = await mount({ roles: ['accountant'] });
  // review fix: a viewer reads no extraction (RLS may refuse it → a red «failed» before); the saved match in words, as before
  check('without the ops-writer role: no reading / match is run, no box / note / approve, no detailed-page link, a neutral note', () =>
    (v.$('.txd-inline').getAttribute('data-inline') === 'viewer' && v.n('listExtractions').length === 0 && v.n('getExtraction').length === 0
      && !v.$('.alert-danger') && !v.$('[data-act="txd-approve"]') && !v.$('textarea') && !v.$('[data-act="txd-detail"]')
      && /موظف العمليات/.test(v.$('.txd-inline').textContent)) || v.host.textContent.slice(0, 300));
  // h. ready (a saved match) without the engine → the old approval with the saved match (fallback)
  const ctx2 = { window: { MarsaI18n: I18N, document }, document, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent, RegExp };
  ctx2.window.window = ctx2.window;
  vm.createContext(ctx2);
  ['assets/i18n/decl.js', 'assets/js/ops/tx-draft.js'].forEach(f => vm.runInContext(rd(f), ctx2, { filename: f }));
  const sect2 = ctx2.window.MarsaOps.txSections.filter(s => s.id === 'draft_approval')[0];
  {
    const calls = [];
    const host = document.createElement('div');
    const api = { el, can: () => true, fmtDate: v2 => String(v2), errText: e => e.code, newIdemKey: () => 'k', refresh() {},
      MarsaApi: { getTransactionApproval: () => Promise.resolve({ data: { is_draft: true, declaration_approval: { extraction_id: ID.declaration },
        last_three_way_match: { id: M_OLD, declaration_extraction_id: ID.declaration, overall: 'match', counts: { match: 9 } } }, error: null }),
      listExtractions: () => { calls.push('listExtractions'); return Promise.resolve({ data: [], error: null }); },
      approveTransaction: (id, o) => { calls.push(['approveTransaction', o]); return Promise.resolve({ data: {}, error: null }); } } };
    await sect2.render(host, { id: TX, branch_id: BR, is_draft: true }, api);
    await settle(10);
    host.querySelector('[data-act="txd-approve"]').click();
    await settle(10);
    check('no engine on the page: the saved match + the detailed link, and the saved match is approved as before (no save, no reading)', () =>
      (host.querySelector('.txd-inline').getAttribute('data-inline') === 'unavailable' && host.querySelector('[data-act="txd-detail"]')
        && calls.length === 1 && calls[0][0] === 'approveTransaction' && calls[0][1].matchId === M_OLD) || J(calls));
  }
  check('strings: every txd_m_* key used by tx-draft.js exists in ar and en; the step name «تأكيد قراءة البيان» / "Confirm the declaration reading"', () => {
    const used = [...new Set((rd('assets/js/ops/tx-draft.js').match(/T\('(txd_m_[a-z_]+)'/g) || []).map(x => x.slice(3, -1)))].filter(k => !/_$/.test(k))
      .concat(['txd_m_col_invoice', 'txd_m_col_bl', 'txd_m_col_declaration', 'txd_m_col_packing', 'txd_m_st_mismatch', 'txd_m_st_partial', 'txd_m_st_missing']);
    const miss = used.filter(k => dicts.ar['decl.' + k] == null || dicts.en['decl.' + k] == null);
    return (used.length > 15 && !miss.length && dicts.ar['decl.txd_step_decl'] === 'تأكيد قراءة البيان' && dicts.en['decl.txd_step_decl'] === 'Confirm the declaration reading'
      && dicts.ar['decl.approve'] === 'تأكيد قراءة البيان') || J(miss);
  });
}

(async function () {
  await parity();
  await draftCard();
  if (fetchCalls) report('no network', fetchCalls + ' fetch call(s)');
  console.log('\n' + (fail ? 'FAILED' : 'OK') + ': ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})();
