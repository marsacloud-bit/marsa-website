#!/usr/bin/env node
/*
  Owner review 26 Nov 2026 — one document-reading screen (ocr.html). LOCAL TESTS ONLY (vm, no network, no AI call).
  Covers:
    (a) markup: one drop for all the shipment's files; type / language / method under a closed «خيارات متقدمة»; the type
        «تلقائي» (auto) first and selected; the earlier tools (slot matching, shipment batch) still in the page (hidden,
        not deleted) with a switch to show them again; every data-i18n key of the new texts exists in ar + en;
    (b) finishAiJob: a file sent as «تلقائي» takes the detected kind, an unknown one becomes «other», no «type changed»
        badge from «تلقائي»;
    (c) syncEngineUi / syncAutoType: «تلقائي» needs the AI reading — without it the option is disabled, the picker opens
        (fallback), a user's own pick is kept; with the AI back the type returns to «تلقائي» and the box closes;
    (d) runQueue: a run where nothing could be read keeps the files and opens manual entry for the first failed one;
    (e) the hide rules (ocr.css) and the deep links that keep the earlier tools working (#new-tx, #match=, #match-tx=,
        #batch=, #tx=); ocr-match.js marks a report on screen (has-result).
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/ocr-one-screen-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const QUIET = process.argv.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let nPass = 0, nFail = 0;
function pass(n) { nPass++; if (!QUIET) console.log('PASS  ' + n); }
function fail(n, why) { nFail++; console.log('FAIL  ' + n + '\n        ' + why); }
async function check(name, fn) {
  try { const r = await fn(); if (typeof r === 'string') fail(name, r); else if (!r) fail(name, 'assertion false'); else pass(name); }
  catch (e) { fail(name, 'threw: ' + (e && e.stack || e)); }
}
const J = x => JSON.stringify(x);

const html = rd('ocr.html');
const ocr = rd('assets/js/ocr.js');
const match = rd('assets/js/ocr-match.js');
const css = rd('assets/css/pages/ocr.css');
const dict = (() => {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; } } } };
  vm.runInNewContext(rd('assets/i18n/ocr.js'), ctx);
  return out.ocr;
})();

(async () => {
  // (a) markup + dictionary
  await check('ocr.html: «خيارات متقدمة» is a closed <details> holding the type, language and method; the drop zone comes first', () => {
    const adv = html.indexOf('<details class="ocr-advanced" id="ocr-advanced">');
    const end = html.indexOf('</details>', adv);
    const box = html.slice(adv, end);
    return (adv > 0 && html.indexOf('id="ocr-dropzone"') < adv && /id="ocr-doc-type"/.test(box) && /id="ocr-langs"/.test(box)
      && /id="ocr-engine-group"/.test(box) && /id="ocr-legacy-tools"/.test(box) && html.indexOf('id="ocr-queue"') > end) || 'markup';
  });
  await check('ocr.html: the type «تلقائي» (auto) is the first option and selected; the specific types are still offered', () => {
    const sel = html.slice(html.indexOf('id="ocr-doc-type"'), html.indexOf('</select>', html.indexOf('id="ocr-doc-type"')));
    const first = /<option value="([a-z_]+)"/.exec(sel);
    return (first && first[1] === 'auto' && /value="auto" selected/.test(sel)
      && ['commercial_invoice', 'bill_of_lading', 'customs_declaration', 'packing_list', 'other'].every(v => sel.indexOf('value="' + v + '"') !== -1)) || sel;
  });
  await check('ocr.html: the earlier tools are hidden, not deleted (match slots, the batch, #new-tx host, decl / appt sections)', () =>
    ['id="ocr-match-section"', 'id="ocr-match-slots"', 'id="ocr-match-run"', 'id="docb-section"', 'id="docb-root"', 'id="docb-pending"',
      'id="decl-section"', 'id="appt-section"', 'assets/js/doc-batch.js', 'assets/js/ocr-match.js'].every(x => html.indexOf(x) !== -1) || 'missing');
  // owner decision 2026-12-15 (client feedback): one short line in sight; the long explanation behind a small «؟» (hidden by default)
  await check('ocr.html: the hero lead is one short line + «؟»; the long lead and the three steps sit in #ocr-help (hidden, not deleted), toggled in ocr.js', () => {
    const help = (html.match(/<div class="ocr-help" id="ocr-help" hidden>[\s\S]*?<\/ol>\s*<\/div>/) || [''])[0];
    return (/<p class="lead"><span data-i18n="ocr\.lead_short">/.test(html) && /id="ocr-help-btn" aria-expanded="false" aria-controls="ocr-help"/.test(html)
      && /data-i18n="ocr\.lead"/.test(help) && /class="ocr-how"/.test(help) && /data-i18n="ocr\.one_files_more"/.test(help)
      && /\$\('ocr-help-btn'\)/.test(ocr) && /hp\.hidden = !hp\.hidden/.test(ocr) && dict.ar.lead_short.length < 60 && !!(dict.en.lead_short && dict.ar.help_btn && dict.en.help_btn)) || 'help';
  });
  await check('dictionary: every data-i18n key of ocr.html in the ocr namespace exists in ar and en; the class labels too', () => {
    const keys = [];
    html.replace(/data-i18n="ocr\.([a-z0-9_]+)"/g, (m, k) => { keys.push(k); return m; });
    const cls = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'operator_invoice', 'appointment',
      'certificate_of_origin', 'other'].map(t => 'cls_' + t);
    const used = [];
    ocr.replace(/T\('(one_[a-z_]+)'/g, (m, k) => { used.push(k); return m; });
    const all = keys.concat(cls, used);
    const miss = all.filter(k => !(dict.ar[k] && dict.en[k]));
    return (keys.indexOf('one_adv') !== -1 && used.length >= 4 && !miss.length) || J(miss);
  });
  await check('dictionary: the platform name only through {brand}; digits 0-9 only (no Arabic-Indic digits) in the new texts', () => {
    const vals = Object.keys(dict.ar).filter(k => /^(one_|cls_)/.test(k)).map(k => dict.ar[k] + ' ' + dict.en[k]);
    return (vals.every(v => !/[٠-٩]/.test(v) && !/(مرسى|مرساة|MARSA|Blue Sea|البحر الأزرق)/i.test(v)) && /\{brand\}/.test(dict.ar.one_ai_brief)) || 'texts';
  });

  // (b) finishAiJob
  const fin = () => {
    const i = ocr.indexOf('    function aiLevel('), j = ocr.indexOf('\n', i);
    const k = ocr.indexOf('    function finishAiJob('), l = ocr.indexOf('\n    }\n', k);
    const c = { MAX_TEXT: 200000, ENGINE_AI: 'claude-opus-5-5', SAVE_KEYS: [],
      DOC_TYPES: [['commercial_invoice', ''], ['operator_invoice', ''], ['bill_of_lading', ''], ['customs_declaration', ''], ['packing_list', ''], ['other', '']],
      P: { plainFields: f => Object.fromEntries(Object.entries(f).map(([a, b]) => [a, b.value])) } };
    vm.createContext(c);
    vm.runInContext(ocr.slice(i, j) + '\n' + ocr.slice(k, l + 7) + ';this.finishAiJob = finishAiJob;', c);
    return c;
  };
  await check('finishAiJob: «تلقائي» + a detected B/L → bill_of_lading, no «type changed» badge', () => {
    const c = fin(), job = { docType: 'auto' };
    c.finishAiJob(job, { usage_id: 'u1', kind: 'bill_of_lading', detected_type: 'bill_of_lading', doc_type: 'bill_of_lading', fields: [], line_items: [], warnings: [] });
    return (job.docType === 'bill_of_lading' && job.ai.typeFrom === null) || J(job);
  });
  await check('finishAiJob: «تلقائي» + nothing known (other) → «other attachment», never left as auto', () => {
    const c = fin(), job = { docType: 'auto' };
    c.finishAiJob(job, { usage_id: 'u2', kind: 'other', detected_type: 'other', doc_type: 'other', fields: [], line_items: [], warnings: [] });
    return (job.docType === 'other' && job.ai.typeFrom === null && job.status === 'done') || J(job);
  });
  await check('finishAiJob: a picked type the AI corrects still shows the change (typeFrom kept)', () => {
    const c = fin(), job = { docType: 'commercial_invoice' };
    c.finishAiJob(job, { usage_id: 'u3', kind: 'bill_of_lading', detected_type: 'bill_of_lading', doc_type: 'bill_of_lading', fields: [], line_items: [], warnings: [] });
    return (job.docType === 'bill_of_lading' && job.ai.typeFrom === 'commercial_invoice') || J(job);
  });

  // (c) syncEngineUi / syncAutoType
  await check('syncAutoType: AI on → «تلقائي»; AI off → disabled, invoice, picker opened; user pick kept; AI back → auto, box closed', () => {
    const i = ocr.indexOf('    var userEngine = '), j = ocr.indexOf('    // the AI mode exists only for staff');
    if (i < 0 || j < i) return 'markers';
    const mk = id => ({ id, checked: id === 'ocr-engine-tesseract', hidden: true, value: id === 'ocr-engine-ai' ? 'ai' : 'tesseract', on: {}, addEventListener(e, f) { this.on[e] = f; } });
    const autoOpt = { disabled: false };
    const sel = { value: 'auto', on: {}, querySelector: q => (q === 'option[value="auto"]' ? autoOpt : null), addEventListener(e, f) { this.on[e] = f; } };
    const nodes = { 'ocr-engine-group': { hidden: true }, 'ocr-engine-ai': mk('ocr-engine-ai'), 'ocr-engine-tesseract': mk('ocr-engine-tesseract'),
      'ocr-ai-note': { hidden: true }, 'ocr-ai-brief': { hidden: true }, 'ocr-doc-type': sel, 'ocr-advanced': { open: false }, 'ocr-auto-off': { hidden: true } };
    const c = { ONLINE: true, STAFF: true, AI: { enabled: false, remaining: null }, $: id => nodes[id] || null, showAiRemaining() {},
      qsa: () => [nodes['ocr-engine-tesseract'], nodes['ocr-engine-ai']] };
    vm.createContext(c);
    vm.runInContext(ocr.slice(i, j) + ';this.syncEngineUi = syncEngineUi;', c);
    c.syncEngineUi();   // AI not (yet) available: the browser reading → the fallback picker
    const off = sel.value === 'commercial_invoice' && autoOpt.disabled && nodes['ocr-advanced'].open && !nodes['ocr-auto-off'].hidden && nodes['ocr-ai-brief'].hidden;
    c.AI.enabled = true; c.syncEngineUi();
    const on = sel.value === 'auto' && !autoOpt.disabled && !nodes['ocr-advanced'].open && nodes['ocr-auto-off'].hidden && !nodes['ocr-ai-brief'].hidden;
    sel.value = 'bill_of_lading'; sel.on.change();   // the user forces a type
    c.syncEngineUi();
    const kept = sel.value === 'bill_of_lading';
    c.AI.enabled = false; c.syncEngineUi();
    const keptOff = sel.value === 'bill_of_lading' && autoOpt.disabled;
    return (off && on && kept && keptOff) || J({ off, on, kept, keptOff, v: sel.value });
  });

  // (d) runQueue: nothing read → manual entry for the first failed file
  await check('runQueue: every file fails → files stay (status error), manual entry opens for the first failed one; a success opens its result', async () => {
    const i = ocr.indexOf('    var AI_PARALLEL = 3;'), j = ocr.indexOf("    $('ocr-start').addEventListener('click', runQueue);");
    if (i < 0 || j < i) return 'markers';
    const flush = async () => { for (let n = 0; n < 10; n++) await new Promise(r => setImmediate(r)); };
    const mk = failAll => {
      const c = { jobs: [], running: false, cancelRequested: false, cancelGate: null, AI: { enabled: true, remaining: null }, window: {}, console: { warn() {} },
        progressBox: { hidden: true }, shown: [], manual: [],
        renderQueue() {}, setProgress() {}, announce() {}, showResult(id) { c.shown.push(id); }, openManual(jb, auto) { c.manual.push([jb.id, auto]); },
        engineMode: () => 'ai', $: id => ({ value: id === 'ocr-doc-type' ? 'auto' : 'ara+eng' }), isPdf: () => false, quickOn: () => true,
        sha256: f => Promise.resolve('h-' + f.name),
        processAiJob: jb => (failAll || jb.id === 'j1' ? Promise.reject(new Error('upstream')) : Promise.resolve({})),
        finishAiJob(jb) { jb.status = 'done'; }, finishJob(jb) { jb.status = 'done'; },
        fixBlOrder() { return false; }, selectedTxBl: () => '' };   // the declaration B/L order check (feedback 2026-12-15)
      vm.createContext(c);
      vm.runInContext(`function newGate() { var g = {}; g.p = new Promise(function (resolve, reject) { g.reject = reject; }); g.p.catch(function () {}); return g; }
        function gated(p) { return cancelGate ? Promise.race([p, cancelGate.p]) : p; }` + ocr.slice(i, j) + ';this.runQueue = runQueue;', c);
      c.jobs = [1, 2].map(n => ({ id: 'j' + n, name: 'f' + n, file: { name: 'f' + n }, status: 'queued' }));
      return c;
    };
    const a = mk(true); a.runQueue(); await flush();
    const b = mk(false); b.runQueue(); await flush();
    return (a.jobs.every(x => x.status === 'error' && x.file) && J(a.manual) === J([['j1', true]]) && !a.shown.length
      && J(b.shown) === J(['j2']) && !b.manual.length) || J({ a: a.manual, as: a.jobs.map(x => x.status), b: b.shown, bm: b.manual });
  });
  await check('ocr.js: manual entry keeps the file, saves with engine manual (no AI usage), and a failed file offers «إدخال يدوي»', () =>
    (/function openManual\(j, auto\)/.test(ocr) && /j\.engine = 'manual';/.test(ocr) && /j\.ai = null;/.test(ocr.slice(ocr.indexOf('function openManual(')))
      && /data-act', 'manual'/.test(ocr) && /act === 'manual'/.test(ocr) && !/jobs = jobs\.filter[^\n]*openManual/.test(ocr)) || 'ocr.js');

  // (e) hide rules + deep links
  await check('ocr.css: the slot matching and the batch upload are hidden only under body.ocr-one without .ocr-legacy / .ocr-deeplink; a report stays', () => {
    const sel = '#ocr-match-section:not(.has-result) #ocr-match-card > :not(.ocr-match-recent-block)';
    const gate = 'body.ocr-one:not(.ocr-legacy):not(.ocr-deeplink) ';
    return (css.indexOf(gate + '#docb-root') !== -1 && css.indexOf(gate + sel) !== -1 && css.indexOf(gate + '#ocr-match-section #ocr-match-slots') !== -1
      && /#docb-pending/.test(css) === false) || 'css';
  });
  // owner decision 2026-12-14: #new-tx is no deep link any more (ocr-match.js sends it to admin.html#tx_new)
  await check('ocr.js: the deep links that keep the earlier tools working (#match=, #match-tx=, #batch=, #tx=) — not #new-tx / #decl-tx / #appt', () => {
    const m = /var DEEP_LINK_RE = (\/.+\/i);/.exec(ocr);
    if (!m) return 'regex';
    const re = vm.runInNewContext(m[1]);
    const yes = ['#match=0b7d5a3e-1111-4222-8333-944445555666', '#match-tx=abc', '#batch=x', '#tx=y'].every(h => re.test(h));
    const no = ['#new-tx', '#decl-tx=x', '#appt=y', '', '#new-txx', '#history'].every(h => !re.test(h));
    return (yes && no && /b\.classList\.add\('ocr-one'\)/.test(ocr) && /marsa\.ocr\.legacyTools/.test(ocr)) || J({ yes, no });
  });
  await check('ocr-match.js: a report on screen marks the section (has-result); clearing it removes the mark', () =>
    (/section\.classList\.add\('has-result'\)/.test(match.slice(match.indexOf('    function recompute('), match.indexOf('    function clearResult(')))
      && /section\.classList\.remove\('has-result'\)/.test(match.slice(match.indexOf('    function clearResult('), match.indexOf('    function cols(')))) || 'ocr-match.js');
  await check('the AI provider order is untouched by this screen (no provider names / order in ocr.js beyond the existing engine constant)', () =>
    (!/providerChain|ai_provider_order|gemini|openai/i.test(ocr.slice(ocr.indexOf('One reading screen (owner review 26 Nov 2026)'), ocr.indexOf('       Constants')))) || 'order');

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
