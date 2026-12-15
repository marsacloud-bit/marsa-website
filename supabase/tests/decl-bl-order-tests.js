#!/usr/bin/env node
/*
  Owner feedback 2026-12-15 (complaint 7, item 'bl', phase 1 — client only): a customs declaration's B/L read in the
  reversed shape ('394727MEDUYG' for 'MEDUYG394727', the Jeddah RTL print, CLAUDE.md rule 3). LOCAL TESTS ONLY (vm).
  Owner decisions: the swapped form is used automatically ONLY when it equals the linked transaction's B/L or one of
  the model's bl_candidates (with the note «صُحّح ترتيب رقم البوليصة» and the printed value kept); otherwise it is only
  offered (one click «استخدم …») — an unmatched value is never rewritten. Consignee / net weight are not filled.
  Covers: doc-match.js blKey / blUnreverse / cmpBl (+ the bl_number row, VERSION unchanged); ocr.js fixBlOrder (vm),
  aiWarnFor, fieldEl note / button as text only, the transaction pick re-check; the i18n keys in ar + en.
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/decl-bl-order-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const QUIET = process.argv.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let nPass = 0, nFail = 0;
function check(name, fn) {
  try { const r = fn(); if (typeof r === 'string') { nFail++; console.log('FAIL  ' + name + '\n        ' + r); } else if (!r) { nFail++; console.log('FAIL  ' + name + '\n        assertion false'); } else { nPass++; if (!QUIET) console.log('PASS  ' + name); } }
  catch (e) { nFail++; console.log('FAIL  ' + name + '\n        threw: ' + (e && e.stack || e)); }
}
const J = x => JSON.stringify(x);
const DM = require(path.join(ROOT, 'assets', 'js', 'doc-match.js'));
const ocr = rd('assets/js/ocr.js');
const dict = (() => {
  const out = {};
  vm.runInNewContext(rd('assets/i18n/ocr.js'), { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; } } } });
  return out.ocr;
})();
const slice = (start, end) => { const i = ocr.indexOf(start), j = ocr.indexOf(end, i); if (i < 0 || j < i) throw new Error('marker ' + start); return ocr.slice(i, j); };

// ---- doc-match.js
check('blKey: the server key (western digits, upper case, no bidi marks / spaces / - . /)', () =>
  DM.blKey('‏٣٩٤٧٢٧ meduyg') === '394727MEDUYG' && DM.blKey('MEDU-YG.394/727') === 'MEDUYG394727' && DM.blKey(null) === '');
check('blUnreverse: the swap equal to the transaction B/L → fixed, the transaction value', () => {
  const r = DM.blUnreverse('394727MEDUYG', ['MEDUYG394727']);
  return (r.fixed && r.value === 'MEDUYG394727' && !r.suggest) || J(r);
});
check('blUnreverse: the swap equal to a model candidate (spacing / bidi ignored) → fixed', () => {
  const r = DM.blUnreverse('‎394727 MEDUYG', ['394727MEDUYG', 'MEDUYG 394727']);
  return (r.fixed && r.value === 'MEDUYG 394727') || J(r);
});
check('blUnreverse: no match → never rewritten, only suggested', () => {
  const r = DM.blUnreverse('394727MEDUYG', ['OTHER1', 'MSCU394727']);
  const r0 = DM.blUnreverse('394727MEDUYG');
  return (!r.fixed && r.value === '394727MEDUYG' && r.suggest === 'MEDUYG394727' && !r0.fixed && r0.suggest === 'MEDUYG394727') || J({ r, r0 });
});
check('blUnreverse: a normal / other-shaped value is untouched, no suggestion', () =>
  ['MEDUYG394727', 'AB12CD34', '', '1234567TST', '123ABCD', 'MEDU 1234567', null].every(v => { const r = DM.blUnreverse(v, ['MEDUYG394727', 'TST1234567']); return !r.fixed && !r.suggest; }));
check('cmpBl: the reversed declaration B/L matches the B/L; a different one still differs', () =>
  DM.cmpBl('394727MEDUYG', 'MEDUYG394727').s === 'match' && DM.cmpBl('MEDU99999999', 'MEDUYG394727').s === 'mismatch');
check('compare(): declaration B/L printed reversed → bl_number row match (B/L and invoice pairs); VERSION unchanged', () => {
  const r = DM.compare({ invoice: { fields: { bl_number: { value: 'MEDUYG394727' } } }, bl: { fields: { bl_number: { value: 'MEDUYG394727' } } },
    declaration: { fields: { bl_number: { value: '394727MEDUYG' } } } });
  const row = r.rows.filter(x => x.key === 'bl_number')[0];
  const r2 = DM.compare({ invoice: { fields: {} }, bl: { fields: { bl_number: { value: 'MEDUYG394727' } } }, declaration: { fields: { bl_number: { value: 'MEDU99999999' } } } });
  const row2 = r2.rows.filter(x => x.key === 'bl_number')[0];
  return (row && row.status === 'match' && row.pairs.bl_decl === 'match' && row.pairs.inv_decl === 'match' && row2.status === 'mismatch'
    && DM.VERSION === 'match-v1' && DM.VERSION_PACKING === 'match-v2') || J({ row, row2 });
});

// ---- ocr.js fixBlOrder (vm)
const mkFix = () => {
  const c = { window: { MarsaDocMatch: DM } };
  vm.createContext(c);
  vm.runInContext(slice('    function fixBlOrder(', '    function showAiRemaining(') + ';this.fixBlOrder = fixBlOrder;', c);
  return c;
};
const decl = (bl, cands, extra) => Object.assign({ docType: 'customs_declaration',
  fields: { bl_number: { value: bl, confidence: 'medium', source: 'ai', score: 0.8, page: 1, valid: true } },
  extracted: { bl_number: bl }, aiRes: { declaration: { bl_candidates: cands || [bl] } } }, extra || {});
check('fixBlOrder: a model candidate confirms the swap → used, printed kept; j.extracted (machine values) unchanged', () => {
  const c = mkFix(), j = decl('394727MEDUYG', ['394727MEDUYG', 'MEDUYG394727']);
  const ch = c.fixBlOrder(j, '');
  const f = j.fields.bl_number;
  return (ch && f.value === 'MEDUYG394727' && f.printed === '394727MEDUYG' && f.source === 'ai' && f.valid === true && !f.suggest
    && j.extracted.bl_number === '394727MEDUYG') || J(j);
});
check('fixBlOrder: no candidate, the picked transaction B/L confirms it → used; a later pick of another transaction reverts to printed + offer', () => {
  const c = mkFix(), j = decl('394727MEDUYG');
  const a = c.fixBlOrder(j, 'MEDUYG394727'), v1 = j.fields.bl_number.value;
  const b = c.fixBlOrder(j, 'OTHER123');
  const f = j.fields.bl_number;
  return (a && v1 === 'MEDUYG394727' && b && f.value === '394727MEDUYG' && !f.printed && f.suggest === 'MEDUYG394727') || J({ v1, f });
});
check('fixBlOrder: a printed value the server marked invalid is valid only while the swap is confirmed, invalid again after a revert', () => {
  const c = mkFix(), j = decl('394727MEDUYG');
  j.fields.bl_number.valid = false;
  c.fixBlOrder(j, 'MEDUYG394727'); const v1 = j.fields.bl_number.valid;
  c.fixBlOrder(j, ''); const f = j.fields.bl_number;
  return (v1 === true && f.valid === false && f.value === '394727MEDUYG' && f.suggest === 'MEDUYG394727') || J({ v1, f });
});
check('fixBlOrder: nothing confirms it → the printed value stays, only offered', () => {
  const c = mkFix(), j = decl('394727MEDUYG');
  c.fixBlOrder(j, '');
  const f = j.fields.bl_number;
  return (f.value === '394727MEDUYG' && !f.printed && f.suggest === 'MEDUYG394727') || J(f);
});
check('fixBlOrder: a reviewer value, another document type or a normal B/L is never touched', () => {
  const c = mkFix();
  const m = decl('394727MEDUYG'); m.fields.bl_number = { value: '394727MEDUYG', confidence: 'manual', source: 'manual' };
  const inv = decl('394727MEDUYG', ['MEDUYG394727'], { docType: 'bill_of_lading' });
  const ok = decl('MEDUYG394727');
  const r = [c.fixBlOrder(m, 'MEDUYG394727'), c.fixBlOrder(inv, 'MEDUYG394727'), c.fixBlOrder(ok, 'MEDUYG394727')];
  return (J(r) === J([false, false, false]) && m.fields.bl_number.value === '394727MEDUYG' && !m.fields.bl_number.printed
    && inv.fields.bl_number.value === '394727MEDUYG' && ok.fields.bl_number.value === 'MEDUYG394727' && !ok.fields.bl_number.suggest) || J({ r, m, inv, ok });
});
check('fixBlOrder: no doc-match engine loaded → no change (no throw)', () => {
  const c = { window: {} }; vm.createContext(c);
  vm.runInContext(slice('    function fixBlOrder(', '    function showAiRemaining(') + ';this.fixBlOrder = fixBlOrder;', c);
  const j = decl('394727MEDUYG', ['MEDUYG394727']);
  return c.fixBlOrder(j, '') === false && j.fields.bl_number.value === '394727MEDUYG';
});
check('runQueue: the order check runs right after the AI mapping, with the picked transaction B/L', () =>
  /if \(j\.mode === 'ai'\) \{ finishAiJob\(j, pages\); fixBlOrder\(j, selectedTxBl\(\)\); \}/.test(ocr));
check('the transaction pick (change + search) re-checks the order; the options carry the B/L', () =>
  /\$\('ocr-tx'\)\.addEventListener\('change', function \(\) \{ syncSaveUi\(current\(\)\); txBlChanged\(\); \}\);/.test(ocr)
  && /if \(t\.bl_number\) o\.setAttribute\('data-bl', String\(t\.bl_number\)\);/.test(ocr)
  && /jobs\.forEach\(function \(j\) \{\s*if \(j\.status === 'done' && fixBlOrder\(j, bl\) && j === cur\) renderFields\(j\);/.test(ocr));

// ---- aiWarnFor
const mkWarn = () => {
  const c = { T: k => (dict.ar[k] != null ? dict.ar[k] : k) };
  vm.createContext(c);
  vm.runInContext(slice('    function aiWarnFor(', '    // level: ') + ';this.aiWarnFor = aiWarnFor;', c);
  return c;
};
check('aiWarnFor: bl_rtl shows its own short text (not the English server text); silent once the order was fixed', () => {
  const c = mkWarn();
  const w = [{ source: 'server', code: 'bl_rtl', field: 'bl_number', text: 'The B/L number may be affected by right-to-left ordering; the transaction B/L is never replaced.' }];
  const a = c.aiWarnFor({ ai: { warnings: w }, fields: { bl_number: { value: '394727MEDUYG', source: 'ai' } } }, 'bl_number');
  const b = c.aiWarnFor({ ai: { warnings: w }, fields: { bl_number: { value: 'MEDUYG394727', source: 'ai', printed: '394727MEDUYG' } } }, 'bl_number');
  const o = c.aiWarnFor({ ai: { warnings: [{ code: 'other_x', field: 'vessel', text: 'Some text' }] }, fields: {} }, 'vessel');
  return (a === dict.ar.fx_w_bl_rtl && b === '' && o === 'Some text') || J({ a, b, o });
});

// ---- rendering: text only
check('fieldEl: the note and the «استخدم …» button are built as text (no innerHTML), LTR-isolated values', () => {
  const s = slice('    function fieldEl(', '    function renderFields(');
  return (!/innerHTML/.test(s) && /el\('span', 'ocr-alt ocr-bl-note', T\('fx_bl_fixed', \{ printed: '\\u2066' \+ f\.printed \+ '\\u2069' \}\)\)/.test(s)
    && /el\('button', 'btn btn-ghost btn-sm ocr-bl-swap', T\('fx_bl_use', \{ bl: '\\u2066' \+ f\.suggest \+ '\\u2069' \}\)\)/.test(s)
    && /sb\.setAttribute\('data-bl-swap', f\.suggest\)/.test(s)) || 'fieldEl';
});
check('the one-click swap makes it a manual value (the reviewer chose it)', () => {
  const s = slice("    // «استخدم …»", "    $('ocr-fields').addEventListener('focusout'");
  return (/j\.fields\.bl_number = \{ value: b\.getAttribute\('data-bl-swap'\), confidence: 'manual', source: 'manual' \};/.test(s) && !/innerHTML/.test(s)) || s;
});
check('consignee / net weight are not filled in this round (no derived values in ocr.js)', () =>
  !/fx_consignee_from_importer|fx_net_from_containers|derived: '(importer|containers)'/.test(ocr));

// ---- i18n
check('i18n: fx_bl_fixed / fx_bl_use / fx_w_bl_rtl in ar + en, same placeholders, Western digits, no platform name', () => {
  const keys = ['fx_bl_fixed', 'fx_bl_use', 'fx_w_bl_rtl'];
  const ph = s => (s.match(/\{[a-z]+\}/g) || []).sort().join(',');
  return (keys.every(k => typeof dict.ar[k] === 'string' && typeof dict.en[k] === 'string' && ph(dict.ar[k]) === ph(dict.en[k])
    && !/[٠-٩]/.test(dict.ar[k] + dict.en[k]) && !/(مرسى|مرساة|MARSA)/i.test(dict.ar[k] + dict.en[k]))
    && /صُحّح ترتيب رقم البوليصة/.test(dict.ar.fx_bl_fixed) && /\{printed\}/.test(dict.ar.fx_bl_fixed) && /^استخدم \{bl\}$/.test(dict.ar.fx_bl_use)) || J(keys.map(k => [dict.ar[k], dict.en[k]]));
});

console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
process.exit(nFail ? 1 : 0);
