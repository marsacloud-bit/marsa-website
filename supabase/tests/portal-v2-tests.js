#!/usr/bin/env node
/*
  Client page (portal.html) in the new calm design (owner, 23 Nov 2026). LOCAL, static.
  Covers: <html class="portal-v2"> + portal-v2.css after portal.css (precached); the top bar (office brand via
  site-profile.js, back to the site, the language button); its texts in Arabic and English; every view / tab / form /
  hook portal.js uses is still there; the office-site header / footer hidden by CSS, not deleted; info notes not blue.
  Owner review 2026-11-26 (one stage list): the client sees the owner steps of the transaction's stage set
  (MarsaApi.txStageSteps / public.tx_stage_steps, defaults while that is missing); the shared helper (MarsaApi.stages) is
  run in a VM: «n of t», steps that do not apply, the set choice, the rule labels.
  usage: node supabase/tests/portal-v2-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
let nPass = 0, nFail = 0; const fails = [];
function check(name, fn) {
  let r; try { r = fn(); } catch (e) { r = 'threw: ' + e.message; }
  if (r === true) { nPass++; if (!QUIET) console.log('PASS  ' + name); } else { nFail++; fails.push(name + ' — ' + r); console.log('FAIL  ' + name + '\n        ' + r); }
}
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('portal.html'), css = read('assets/css/pages/portal-v2.css'), dict = read('assets/i18n/portal.js'), sw = read('sw.js');

check('portal.html: class portal-v2, portal-v2.css after portal.css, site-profile.js after supa.js and before portal.js', () =>
  (/<html[^>]*class="no-js portal-v2"/.test(html) && html.indexOf('pages/portal.css') < html.indexOf('pages/portal-v2.css')
    && html.indexOf('js/supa.js') < html.indexOf('js/site-profile.js') && html.indexOf('js/site-profile.js') < html.indexOf('js/portal.js')) || 'html');
check('top bar: office brand (data-site-brand / data-site-logo), back to the site, one language button', () =>
  (/class="pt-top"/.test(html) && /class="pt-brand"[^>]*data-site-brand/.test(html) && /<img data-site-logo/.test(html)
    && /class="pt-back" href="office.html"/.test(html) && (html.match(/data-lang-toggle/g) || []).length === 1) || 'top bar');
check('every view, tab, form and hook portal.js uses is kept', () => {
  const hooks = ['data-portal-view="demo"', 'data-portal-view="loading"', 'data-portal-view="error"', 'data-portal-view="app"', 'data-portal-name',
    'data-portal-email', 'data-sign-out', 'data-sign-out-all', 'data-staff-note', 'data-notlinked-note', 'data-tx-list', 'data-tx-detail',
    'data-ctr-panel', 'data-inv-panel', 'data-req-list', 'data-req-detail', 'id="link-form"', 'id="profile-form"', 'id="password-form"',
    'data-shell-title', 'data-shell-org', 'data-shell-search', 'id="page-title"'];
  ['tx', 'containers', 'invoices', 'req', 'link', 'profile'].forEach(t => hooks.push('data-portal-tab="' + t + '"', 'data-count="' + t + '"'));
  const miss = hooks.filter(x => !/data-count="(link|profile)"/.test(x)).filter(x => !html.includes(x));
  return miss.length === 0 || 'missing: ' + miss.join(', ');
});
check('the office-site chrome is hidden by CSS, not deleted', () =>
  (/class="site-header"/.test(html) && /class="site-footer"/.test(html) && /\.portal-v2 \.site-header/.test(css) && /\.portal-v2 \.site-footer/.test(css)
    && /display: none !important/.test(css)) || 'chrome');
check('new texts exist in Arabic and English', () => {
  const miss = ['v2Back', 'v2Kicker'].filter(k => (dict.match(new RegExp('\\b' + k + ':', 'g')) || []).length !== 2);
  return miss.length === 0 || 'missing: ' + miss.join(', ');
});
check('one accent: segmented tabs, info notes on the accent tint (not blue), meaning colours untouched', () =>
  (/\.portal-tabs \.tab\[aria-selected="true"\]/.test(css) && /--info-bg: var\(--accent-soft\)/.test(css)
    && !/alert-(success|warning|danger) \{/.test(css) && !/#0B3A6E|#1673B8/i.test(css)) || 'css');
check('sw.js precaches portal-v2.css', () => /'assets\/css\/pages\/portal-v2\.css'/.test(sw) || 'sw');

// step 2: the stage line («خط سير المعاملة»)
const pjs = read('assets/js/portal.js');
const lineFn = pjs.slice(pjs.indexOf('function stagesFor('), pjs.indexOf('function renderStages('));
check('stage line: stages from the configured chain (status_labels), no stage list written in the code', () =>
  (lineFn.length > 500 && /state\.labels\.operational_status/.test(lineFn) && !/'customs_declaration'|'transport'|'appointment'/.test(lineFn)) || 'source');
check('stage line: the empty-container return only when the transaction has containers (or is at that stage)', () =>
  (/hasCtr \|\| s\.code !== 'empty_return' \|\| s\.code === tx\.operational_status/.test(lineFn)) || 'empty_return');
check('stage line: on top of the transaction; a cancelled one keeps its box; the old list hidden by CSS, not deleted', () =>
  (/var line = tx\.cancelled_at \? null : renderStageLine\(tx\)/.test(pjs) && /stagePanel\.setAttribute\('data-stage-panel', 'line'\)/.test(pjs)
    && /function renderStages\(tx\)/.test(pjs) && /\[data-stage-panel="line"\] \{ display: none; \}/.test(css)) || 'placement');
check('stage line: done / current / not started marked with text for screen readers, not colour only; data through h() (no innerHTML)', () =>
  (/tx-step is-' \+ st/.test(lineFn) && /msg\('step_' \+ st\)/.test(lineFn) && /aria-current/.test(lineFn) && !/innerHTML/.test(lineFn)) || 'a11y');
check('the list: «المرحلة n من t» under the stage badge (not for a cancelled transaction)', () =>
  (/txBadge\(tx\), tx\.cancelled_at \? null : stageMini\(tx\)/.test(pjs) && /\.tx-mini-bar/.test(css)) || 'list');
check('stage line texts exist in Arabic and English', () => {
  const miss = ['lineTitle', 'lineNow', 'stepOf', 'step_done', 'step_current', 'step_todo'].filter(k => (dict.match(new RegExp('\\b' + k + ':', 'g')) || []).length !== 2);
  return miss.length === 0 || 'missing: ' + miss.join(', ');
});
check('stage line: vertical on narrow screens', () => (/@media \(max-width: 760px\)[\s\S]*\.tx-steps \{ grid-auto-flow: row;/.test(css)) || 'mobile');
check('main.js animates numeric counters only (the tab counts data-count="tx" are not reset to 0)', () =>
  (/qsa\('\[data-count\]'\)\.filter\(function \(el\) \{ return isFinite\(parseFloat\(el\.getAttribute\('data-count'\)\)\); \}\)/.test(read('assets/js/main.js'))) || 'main.js');


// owner review 2026-11-26: ONE stage list — the client sees the owner steps of the transaction's stage set
const supa = read('assets/js/supa.js'), i18n = read('assets/js/i18n.js');
const ownFn = pjs.slice(pjs.indexOf('/* ---- one stage list'), pjs.indexOf('/* ---- the stage line'));
check('portal: the steps come from MarsaApi.txStageSteps (client flag), the list waits for them, the detail reads them with the rest', () =>
  (/api\.txStageSteps\(rows, \{ client: true \}\)/.test(ownFn) && /return loadSteps\(rows\)\.then\(function \(\) \{ paintTxList\(rows\); \}\)/.test(pjs)
    && /invoicesOf\(id\), loadSteps\(\[tx\]\)\]/.test(pjs) && /function ownerPos\(tx\)/.test(ownFn)) || 'source');
check('portal: the badge, the stage line, «المرحلة n من t», the side list and the events name the owner step; the old chain kept as the fallback', () =>
  (/text: ST\.label\(p\.step\)/.test(pjs) && /p\.owner \? ST\.label\(s\) : label\('operational_status', s\.code\)/.test(lineFn)
    && /if \(op\) return \{ owner: true, list: op\.steps, step: op\.step, n: op\.n, total: op\.total \}/.test(lineFn)
    && /var op = ownerPos\(tx\);\n    if \(op && op\.n\)/.test(pjs) && /stepText\(tx, e\.to_status\)/.test(pjs) && /function stagesFor\(tx\)/.test(pjs)) || 'source');
check('supa.js: tx_stage_steps RPC, staff fall back to the stage sets (RLS) only while it is missing, a client to the defaults', () =>
  (/rpc\('tx_stage_steps', \{ p_txs: ids \}\)/.test(supa) && /if \(o\.client \|\| !rpcMissing\(r\.error\)\) return fill\(null\);/.test(supa)
    && /c\.from\('tx_stage_sets'\)/.test(supa) && /c\.from\('tx_stage_steps'\)/.test(supa) && /stages: STAGES, listStageSets: listStageSets, txStageSteps: txStageSteps/.test(supa)) || 'supa');
check('i18n.js: the default step names in Arabic and English (shared namespace «stage»)', () =>
  (/register\('stage', \{/.test(i18n) && /o_active: 'نشطة'/.test(i18n) && /o_active: 'Active'/.test(i18n) && /stage: 1 \};/.test(i18n)) || 'i18n');
// the shared helper itself (i18n.js + supa.js in a VM, no configuration = no network)
const vm = require('vm');
function loadStages(lang) {
  const de = { hasAttribute: () => true, setAttribute() {}, getAttribute() { return null; } };
  const doc = { documentElement: de, readyState: 'complete', addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, createElement: () => ({}) };
  const win = { MARSA_CONFIG: {}, document: doc, localStorage: { getItem: k => (k === 'marsa_lang' ? lang : null), setItem() {} }, addEventListener() {}, dispatchEvent() {},
    location: { href: 'http://127.0.0.1/', pathname: '/', search: '', hash: '' }, navigator: {} };
  win.window = win; win.self = win;
  const ctx = vm.createContext(Object.assign(win, { console, setTimeout, clearTimeout, Promise, CustomEvent: function () {} }));
  ['assets/js/i18n.js', 'assets/js/supa.js'].forEach(f => vm.runInContext(read(f), ctx, { filename: f }));
  return win.MarsaApi;
}
const MA = loadStages('ar'), STG = MA.stages, MAen = loadStages('en');
check('helper: the defaults — «البيان الجمركي» is «نشطة» 2 of 7 for a container transaction, the transport is inside «منتهية تشغيليًا»', () => {
  const p = STG.position(null, { operational_status: 'customs_declaration', cargo_unit_type: 'container' });
  return (p.n === 2 && p.total === 7 && STG.label(p.step) === 'نشطة' && STG.label(STG.stepOf(null, 'transport')) === 'منتهية تشغيليًا'
    && MAen.stages.label(MAen.stages.stepOf(null, 'customs_declaration')) === 'Active') || JSON.stringify(p);
});
check('helper: steps that cannot happen are not counted — no empty return without containers (6), Ro-Ro too; the current one always counts', () => {
  const air = STG.position(null, { operational_status: 'transport', cargo_unit_type: 'loose', container_count: 0 });
  const ro = STG.position(null, { operational_status: 'new', cargo_unit_type: 'roro' });
  const atEmpty = STG.position(null, { operational_status: 'empty_return', cargo_unit_type: 'loose', container_count: 0 });
  return (air.total === 6 && air.n === 3 && !air.steps.some(s => s.code === 'o_empty') && ro.total === 6 && ro.n === 1 && atEmpty.total === 7 && atEmpty.n === 4)
    || JSON.stringify({ air: [air.n, air.total], ro: [ro.n, ro.total], atEmpty: [atEmpty.n, atEmpty.total] });
});
check('helper: a server step list (an air set of 4) is used as it comes — «الفسح» 2 of 4, English name when there is one', () => {
  const steps = [{ code: 'a_new', label_ar: 'استلام', label_en: 'Received', sort: 1, stages: ['new', 'in_progress'] },
    { code: 'a_customs', label_ar: 'الفسح', label_en: 'Clearance', sort: 2, stages: ['customs_declaration', 'appointment', 'transport'] },
    { code: 'a_bill', label_ar: 'الفوترة', label_en: null, sort: 3, stages: ['empty_return', 'operationally_complete', 'under_billing', 'billed'] },
    { code: 'a_end', label_ar: 'منتهية', label_en: 'Finished', sort: 4, stages: ['closed'] }];
  const p = STG.position(steps, { operational_status: 'appointment', mode: 'air' });
  const en = MAen.stages.position(steps, { operational_status: 'billed' });
  return (p.n === 2 && p.total === 4 && STG.label(p.step) === 'الفسح' && en.n === 3 && MAen.stages.label(en.step) === 'الفوترة') || JSON.stringify([p.n, p.total, en.n]);
});
check('helper: the set of a transaction = the most specific active set with steps (as app.tx_stage_set_for); a rule scope is strict', () => {
  const st = c => [{ code: c, label_ar: c, sort: 1, stages: ['new'] }];
  const sets = [{ id: 'g', created_at: '1', steps: st('g') }, { id: 'air', mode: 'air', created_at: '2', steps: st('air') },
    { id: 'ro', cargo_unit_type: 'roro', created_at: '3', steps: st('ro') }, { id: 'empty', mode: 'land', created_at: '4', steps: [] },
    { id: 'off', operation: 'import', mode: 'sea', is_active: false, created_at: '5', steps: st('off') }];
  const pick = (sc, strict) => (STG.pickSet(sets, sc, strict) || {}).id;
  return (pick({ operation: 'import', mode: 'air' }) === 'air' && pick({ operation: 'import', mode: 'sea' }) === 'g' && pick({ mode: 'land' }) === 'g'
    && pick({ mode: 'sea', cargo_unit_type: 'roro' }) === 'ro' && pick({ mode: 'sea' }) === 'g' && pick({}, true) === 'g' && pick({ mode: 'air' }, true) === 'air')
    || JSON.stringify([pick({ operation: 'import', mode: 'air' }), pick({ mode: 'sea', cargo_unit_type: 'roro' }), pick({}, true)]);
});
check('helper: a stage-keyed rule shows the owner step, the internal name only when the step groups several (and differs)', () => {
  const a = STG.ruleLabel(null, 'customs_declaration', 'البيان الجمركي'), b = STG.ruleLabel(null, 'transport', 'النقل'),
    c = STG.ruleLabel(null, 'under_billing', 'تحت الفوترة'), d = STG.ruleLabel(null, 'nope', 'غير معروفة');
  return (a.label === 'نشطة' && a.detail === null && b.label === 'منتهية تشغيليًا' && b.detail === 'النقل' && c.label === 'تحت الفوترة' && c.detail === null
    && d.label === 'غير معروفة' && d.step === null) || JSON.stringify({ a, b, c, d });
});
(async () => {
  const r = await MA.txStageSteps([{ id: 't1', operational_status: 'new' }, { id: 't2', operational_status: 'closed' }], { client: true });
  const ok = r.error === null && r.data.t1.length === 7 && r.data.t2[6].code === 'o_collection';   // 20261216010100: «متابعة التحصيل» = [collection, closed]
  if (ok) { nPass++; if (!QUIET) console.log('PASS  helper: txStageSteps → defaults offline'); } else { nFail++; fails.push('txStageSteps offline — ' + JSON.stringify(r).slice(0, 200)); }
  finish();
})();
function finish() {
console.log('\n' + '-'.repeat(70));
if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
console.log((nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
process.exit(nFail ? 1 : 0);
}
