#!/usr/bin/env node
/*
  Marsa — ocr.html save block after the owner feedback of 2026-12-15 (complaint 5: the buttons after reading).
  LOCAL TESTS ONLY. Static checks on ocr.html / ocr.js / the ocr dictionary, then the real page (ocr.html + i18n +
  ocr-parse.js + ocr.js) in jsdom against a MarsaApi mock. No database, no network. Invented data only.

  Owner decisions covered: «استخدام في طلب تخليص» hidden for signed-in office staff, kept for visitors / clients as
  «فتح طلب تخليص بهذه البيانات» (same prefill hand-off); the button text says what will happen
  («حفظ» / «حفظ وإضافة الملف إلى {ref}» / «حفظ وربط بـ {ref}» / «حفظ على هذا الجهاز» / «حفظ التعديلات»);
  the review question «هل راجعت القراءة؟» folded under a closed <details>; the four downloads folded under «تنزيل»;
  a language switch re-labels without wiping what the user typed (no data-i18n on the JS-owned nodes).

  usage:
    NODE_PATH=/path/to/node_modules node supabase/tests/ocr-save-actions-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || path.resolve(__dirname, '..', '..');
const QUIET = args.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let nPass = 0, nFail = 0;
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; console.log('FAIL  ' + name + '\n        ' + why); }
const J = x => JSON.stringify(x);
async function check(name, fn) {
  try { const r = await fn(); if (typeof r === 'string') fail(name, r); else if (!r) fail(name, 'assertion false'); else pass(name); }
  catch (e) { fail(name, 'threw: ' + (e && e.stack || e)); }
}
globalThis.fetch = async () => { throw new Error('network forbidden'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const html = rd('ocr.html');
const ocr = rd('assets/js/ocr.js');
const dict = (() => {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; } } } };
  vm.runInNewContext(rd('assets/i18n/ocr.js'), ctx);
  return out.ocr;
})();
const saveBlock = html.slice(html.indexOf('<div class="ocr-save" id="ocr-save">'), html.indexOf('<!-- ===== History ===== -->'));
const exportBlock = html.slice(html.indexOf('<div class="ocr-export"'), html.indexOf('<!-- save'));
const stripComments = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const ORG = 'e5a10000-0000-4000-8000-0000000000aa';
const TX = 'e5a10000-0000-4000-8000-0000000000b1';
const EXT = 'e5a10000-0000-4000-8000-000000000101';

function page(opts) {
  opts = opts || {};
  const src = html.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gi, '');
  const dom = new JSDOM(src, { url: 'https://marsa.test/ocr.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = globalThis.fetch;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const calls = [];
  const ok = d => Promise.resolve({ data: d, error: null });
  const row = Object.assign({ id: EXT, doc_type: 'commercial_invoice', source_name: 'inv-test.pdf', source_sha256: 'a'.repeat(64), engine: 'tesseract',
    raw_text: 'INVOICE', extracted_fields: { invoice_number: 'INV-1' }, reviewed_fields: null, line_items: [], mean_confidence: 90,
    review_status: 'reviewed', review_note: 'تجريبي', transaction_id: TX, created_at: '2026-12-15T09:00:00Z' }, opts.row || {});
  const local = { save: r => ok(r), review: (id, p) => ok(p), list: () => ok([]), get: () => ok(null), void: () => ok(null), remove: () => ok(null) };
  w.MarsaApi = {
    isOnline: () => true,
    getSession: () => ok(opts.staff ? { user: { id: 'u1' } } : null),
    isStaff: () => ok(!!opts.staff),
    activeOrgId: () => ok(ORG),
    aiAccess: () => ok({ can_use: false }),
    onAuth: () => {},
    listExtractions: () => ok(opts.staff ? [row] : []),
    getExtraction: id => { calls.push(['getExtraction', id]); return ok(row); },
    getTransaction: id => { calls.push(['getTransaction', id]); return ok({ id, ref: 'MRS-2026-000077' }); },
    listTransactions: () => ok([{ id: TX, ref: 'MRS-2026-000077', bl_number: 'TESTBL0001', clients: { name_ar: 'تجريبي — عميل' } }]),
    localExtractions: local
  };
  ['assets/js/i18n.js', 'assets/i18n/ocr.js', 'assets/js/ocr-parse.js', 'assets/js/ocr.js']
    .forEach(f => { try { w.eval(rd(f) + '\n//# sourceURL=' + f); } catch (e) { throw new Error(f + ': ' + e.message); } });
  if (w.document.readyState !== 'loading') w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return { w, calls, $: id => w.document.getElementById(id) };
}

(async () => {
  /* ---------------- static: markup + dictionary ---------------- */
  await check('dictionary: every sv_* key exists in ar and en (same key set), no Hindi digits, no platform name', () => {
    const a = Object.keys(dict.ar).filter(k => /^sv_/.test(k)).sort(), e = Object.keys(dict.en).filter(k => /^sv_/.test(k)).sort();
    const bad = a.filter(k => /[٠-٩]/.test(dict.ar[k] + dict.en[k]) || /(مرسى|مرساة|MARSA)/i.test(dict.ar[k] + dict.en[k]));
    return (a.length > 30 && J(a) === J(e) && !bad.length) || J({ a: a.length, e: e.length, bad });
  });
  await check('dictionary: the owner wording (2026-12-15)', () => {
    const want = { sv_btn_doc: 'حفظ', sv_btn_attach: 'حفظ وإضافة الملف إلى {ref}', sv_btn_link: 'حفظ وربط بـ {ref}', sv_btn_local: 'حفظ على هذا الجهاز',
      sv_btn_edit: 'حفظ التعديلات', sv_review_label: 'هل راجعت القراءة؟', sv_to_request: 'فتح طلب تخليص بهذه البيانات' };
    const bad = Object.keys(want).filter(k => dict.ar[k] !== want[k]);
    return !bad.length || J(bad);
  });
  await check('ocr.html: every data-i18n key of the save / export blocks exists in ar and en', () => {
    const keys = [];
    (saveBlock + exportBlock).replace(/data-i18n(?:-attr="[a-z-]+:|=")ocr\.([a-z0-9_]+)"/g, (m, k) => { keys.push(k); return m; });
    const miss = keys.filter(k => !(dict.ar[k] && dict.en[k]));
    return (keys.length >= 20 && !miss.length) || J({ n: keys.length, miss });
  });
  await check('ocr.html: the ids ocr.js relies on are kept; the JS-owned nodes carry no data-i18n', () => {
    const ids = ['ocr-to-request', 'ocr-attach', 'ocr-attach-wrap', 'ocr-tx', 'ocr-tx-q', 'ocr-tx-search', 'ocr-tx-hint', 'ocr-tx-group',
      'ocr-review-status', 'ocr-review-note', 'ocr-review-more', 'ocr-save-btn', 'ocr-save-msg', 'ocr-save-where', 'ocr-save-label'];
    const miss = ids.filter(id => saveBlock.indexOf('id="' + id + '"') === -1);
    const owned = ['ocr-save-where', 'ocr-save-label', 'ocr-tx-hint'].filter(id => new RegExp('id="' + id + '"[^>]*data-i18n|data-i18n[^>]*id="' + id + '"').test(saveBlock));
    return (!miss.length && !owned.length) || J({ miss, owned });
  });
  await check('ocr.html: the review fields sit in a closed <details id=ocr-review-more>; option values unchanged', () => {
    const d = (saveBlock.match(/<details class="ocr-review-more" id="ocr-review-more">[\s\S]*?<\/details>/) || [''])[0];
    return (d && /id="ocr-review-status"/.test(d) && /id="ocr-review-note"/.test(d)
      && ['unreviewed', 'reviewed', 'rejected'].every(v => d.indexOf('value="' + v + '"') !== -1)) || 'details';
  });
  await check('ocr.html: the four downloads are kept, folded under «تنزيل»; the two copy buttons stay outside', () => {
    const d = (exportBlock.match(/<details class="ocr-dl"[\s\S]*?<\/details>/) || [''])[0];
    return (['txt', 'csv', 'json', 'xlsx'].every(t => d.indexOf('data-download="' + t + '"') !== -1)
      && /id="ocr-copy-text"/.test(exportBlock) && d.indexOf('ocr-copy') === -1) || 'downloads';
  });
  await check('old texts are gone from ocr.html / ocr.js (whole strings: «الحفظ على الخادم» is not «حفظ على الخادم»)', () => {
    const src = stripComments(html) + stripComments(ocr);
    const hits = [/(^|[^ل])حفظ على الخادم/, /استخدام في طلب تخليص/, /حفظ في السجل/].filter(re => re.test(src)).map(String);
    return !hits.length || J(hits);
  });
  await check('ocr.js: ES5 in the new code (no arrow functions / let / const), text only (no innerHTML) in the save block code', () => {
    const s = ocr.slice(ocr.indexOf('function renderSaveState'), ocr.indexOf('// the org the shell header shows'));
    return (s.length > 500 && !/=>|\blet\s|\bconst\s|innerHTML/.test(s)) || 'es5';
  });
  await check('ocr.js: the request hand-off is unchanged (prefill v:1 → request.html?from=ocr)', () =>
    (/v: 1, savedAt:/.test(ocr) && /window\.location\.href = 'request\.html\?from=ocr'/.test(ocr)) || 'hand-off');

  /* ---------------- jsdom: visitor ---------------- */
  let P = page({ staff: false });
  await sleep(80);
  await check('visitor: «فتح طلب تخليص بهذه البيانات» is shown', () =>
    (!P.$('ocr-to-request').hidden && /فتح طلب تخليص بهذه البيانات/.test(P.$('ocr-to-request').textContent)) || J({ h: P.$('ocr-to-request').hidden }));

  /* ---------------- jsdom: staff ---------------- */
  P = page({ staff: true });
  await sleep(80);
  await check('staff: the request button is hidden (by role)', () => P.$('ocr-to-request').hidden === true || 'visible');
  const openBtn = Array.prototype.slice.call(P.w.document.querySelectorAll('#ocr-history button')).filter(b => b.textContent === 'فتح')[0];
  await check('staff: the linked history row is listed with the new review wording', () =>
    (openBtn && /راجعتها وهي صحيحة/.test(P.$('ocr-history').textContent)) || P.$('ocr-history').textContent.slice(0, 200));
  if (openBtn) openBtn.click();
  await sleep(80);
  await check('staff, linked row: «حفظ التعديلات», attach hidden, the hint names the transaction ref, review details open', () => {
    const r = { label: P.$('ocr-save-label').textContent, attach: P.$('ocr-attach-wrap').hidden, hint: P.$('ocr-tx-hint').textContent,
      open: P.$('ocr-review-more').open, gt: P.calls.filter(c => c[0] === 'getTransaction').length };
    return (r.label === 'حفظ التعديلات' && r.attach === true && /MRS-2026-000077/.test(r.hint) && r.open === true && r.gt === 1) || J(r);
  });
  await check('language switch: re-labels in English and keeps the typed note / status and the save message', () => {
    P.$('ocr-review-status').value = 'rejected';
    P.$('ocr-review-note').value = 'ملاحظة مكتوبة';
    const box = P.$('ocr-save-msg'); P.$('ocr-save-msg-text').textContent = 'رسالة'; box.hidden = false;
    P.w.MarsaI18n.setLang('en');
    const r = { st: P.$('ocr-review-status').value, note: P.$('ocr-review-note').value, msg: P.$('ocr-save-msg-text').textContent,
      label: P.$('ocr-save-label').textContent, where: P.$('ocr-save-where').textContent, q: P.w.document.querySelector('label[for="ocr-review-status"]').textContent };
    return (r.st === 'rejected' && r.note === 'ملاحظة مكتوبة' && r.msg === 'رسالة' && r.label === dict.en.sv_btn_edit
      && r.where === dict.en.sv_where_server && r.q === dict.en.sv_review_label) || J(r);
  });

  /* staff, unlinked row: the transaction search auto-picks without a 'change' event and the label shows the ref */
  P = page({ staff: true, row: { transaction_id: null, review_status: 'unreviewed', review_note: null } });
  await sleep(80);
  const open2 = Array.prototype.slice.call(P.w.document.querySelectorAll('#ocr-history button')).filter(b => b.textContent === 'فتح')[0];
  if (open2) open2.click();
  await sleep(80);
  await check('staff, unlinked saved row: «حفظ التعديلات», review details closed, no hint', () =>
    (P.$('ocr-save-label').textContent === 'حفظ التعديلات' && P.$('ocr-review-more').open === false && P.$('ocr-tx-hint').textContent === '') || J({ l: P.$('ocr-save-label').textContent }));
  P.$('ocr-tx-q').value = 'MRS';
  P.$('ocr-tx-search').click();
  await sleep(80);
  await check('picker: the auto-picked transaction (no change event) shows its ref in the button; no file in memory → no attach box', () =>
    (P.$('ocr-tx').value === TX && P.$('ocr-save-label').textContent === 'حفظ وربط بـ MRS-2026-000077' && P.$('ocr-attach-wrap').hidden === true
      && P.$('ocr-tx-hint').textContent === dict.ar.sv_tx_once)
    || J({ v: P.$('ocr-tx').value, l: P.$('ocr-save-label').textContent, h: P.$('ocr-attach-wrap').hidden }));
  P.$('ocr-tx').value = '';
  P.$('ocr-tx').dispatchEvent(new P.w.Event('change'));
  await check('picker: back to «بدون معاملة» → «حفظ التعديلات»', () => P.$('ocr-save-label').textContent === 'حفظ التعديلات' || P.$('ocr-save-label').textContent);

  console.log((nFail ? 'FAIL' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
