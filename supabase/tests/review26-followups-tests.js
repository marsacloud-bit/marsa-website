#!/usr/bin/env node
/*
  Owner review 26 Nov 2026 — review findings on the review commits (follow-ups). LOCAL TESTS ONLY (jsdom / vm + PGlite in
  memory), no network.
  Covers:
    (a) 404.html: main.js builds its links (account link, track form, platform item) from the site root, not the current
        path; the page dictionary loads after supa.js (CONTRIBUTING §4);
    (b) one stage list on the main staff screens (admin.js list badge + filter, #tx status badge + dropdown, dashboard
        bars; rpt/dashboards.js by-status bars + tiles regrouped per owner step); supa.js listTransactions takes several
        internal stages;
    (c) migration 20261216009700_review26_followups: conventions + all_migrations.sql (behaviour: tx-stage-sets-tests,
        platform-signup-tests);
    (d) wording: tracking meta tags + notFound2, the platform signup fallback contact (ar + en), the B/L labels of the
        #tx info card, the document names of the reader (ocr.js), the user guide's finance group / accounting-link page;
    (e) no old purple accent left in home.css / site-v2.css.
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/review26-followups-tests.js [--quiet]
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
function section(t) { console.log('\n== ' + t); }
const J = x => JSON.stringify(x);

function dictOf(file) {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; }, t: k => k }, addEventListener() {} }, document: { title: '' } };
  ctx.window.window = ctx.window;
  vm.runInNewContext(rd(file), ctx);
  return out;
}
// the source of one top-level function of a file (from 'function <name>(' to the matching closing brace)
function fnSrc(src, name) {
  const a = src.indexOf('function ' + name + '(');
  if (a < 0) throw new Error('no function ' + name);
  let i = src.indexOf('{', a), depth = 0;
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) return src.slice(a, i + 1); }
  throw new Error('unbalanced ' + name);
}

(async function main() {
  section('(a) 404.html: links from the site root, script order');
  const main = rd('assets/js/main.js');
  await check('main.js: SITE_ROOT from its own script URL; account link, track form and platform item use siteHref()', () =>
    (/document\.currentScript/.test(main) && /new URL\('\.\.\/\.\.\/', src\)/.test(main)
      && /setAccountLink\(true, siteHref\('portal\.html'\)/.test(main) && /setAccountLink\(true, siteHref\('admin\.html'\)/.test(main)
      && /siteHref\('tracking\.html\?id='\)/.test(main) && /siteHref\('platform\.html'\)/.test(main)
      && !/setAccountLink\(true, 'portal\.html'/.test(main)) || 'main.js');
  await check('siteHref: /assets/js/main.js served at any depth resolves to the site root', () => {
    const body = fnSrc(main, 'siteHref');
    const ctx = { URL };
    vm.runInNewContext("var SITE_ROOT = new URL('../../', 'https://office.test/assets/js/main.js').href;" + body + ' out = siteHref("portal.html");', ctx);
    const ctx2 = { URL };
    vm.runInNewContext("var SITE_ROOT = new URL('../../', 'https://office.test/sub/assets/js/main.js').href;" + body + ' out = siteHref("portal.html");', ctx2);
    return (ctx.out === 'https://office.test/portal.html' && ctx2.out === 'https://office.test/sub/portal.html') || J([ctx.out, ctx2.out]);
  });
  await check('404.html: config → i18n → main → supa → notfound.js → site-profile', () => {
    const nf = rd('404.html');
    const order = ['/assets/js/config.js', '/assets/js/i18n.js', '/assets/js/main.js', '/assets/js/supa.js', '/assets/i18n/notfound.js', '/assets/js/site-profile.js'];
    const pos = order.map(s => nf.indexOf('src="' + s + '"'));
    return pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])) || J(pos);
  });

  section('(b) one stage list on the main staff screens');
  const adm = rd('assets/js/admin.js'), dash = rd('assets/js/rpt/dashboards.js'), supa = rd('assets/js/supa.js');
  await check('admin.js list: the column shows the owner step of each row (txStageSteps), the filter lists the owner steps', () =>
    (/function txStateNode\(x, steps\) \{ return x && x\.cancelled_at \? pillNode\('danger', cancelledText\(\)\) : stageNode\(x\.operational_status, steps\); \}/.test(adm)
      && /api\.txStageSteps\(rows0\)/.test(adm) && /txStateNode\(x, SM\[x\.id\]\)/.test(adm)
      && /filterSelect\('transactions', 'status', t\('col_op_status'\), ownerStatusOptions\(f\.status\)\)/.test(adm)
      && /n\.title = lbl\('operational_status', code\)/.test(adm)) || 'list');
  await check('admin.js #tx: status badge and «الحالة الجديدة» options name the owner step (internal stage as a detail)', () =>
    (/stageHtml\(t\.operational_status, TS\)/.test(adm) && /esc\(ownerStageDetail\(c\.code, TS\)\)/.test(adm)
      && /api\.txStageSteps\(\[t\]\)/.test(adm) && !/badge\('operational_status', t\.operational_status\)/.test(adm)) || '#tx');
  await check('admin.js dashboard: one bar per owner step, linking to all its internal stages', () =>
    (/STB\.norm\(null\)\.map/.test(adm) && /'#transactions\?' \+ g\.codes\.map/.test(adm)) || 'bars');
  await check('admin.js applyQuery: repeated / comma ?status= become one comma list', () => {
    const body = fnSrc(adm, 'applyQuery');
    const S = { filters: { transactions: { status: 'closed' } } };
    const ctx = { ROUTE_FILTERS: { transactions: ['status', 'branchId'] }, S, UUID_RE: /^[0-9a-f-]{36}$/, listState: () => ({}) };
    vm.runInNewContext(body + '; applyQuery("transactions", "status=new&status=in_progress"); a = S.filters.transactions.status;'
      + 'applyQuery("transactions", "status=new%2Cin_progress"); b = S.filters.transactions.status;'
      + 'applyQuery("transactions", "status=transport"); c = S.filters.transactions.status;'
      + 'applyQuery("transactions", "status=x;drop"); d = S.filters.transactions.status;', ctx);
    return (ctx.a === 'new,in_progress' && ctx.b === 'new,in_progress' && ctx.c === 'transport' && ctx.d === 'transport') || J([ctx.a, ctx.b, ctx.c, ctx.d]);
  });
  await check('rpt/dashboards.js: by-status regrouped per owner step (sums, order, internal stages of each step)', () => {
    const ctx = {
      obj: x => (x && typeof x === 'object' ? x : {}), num: x => (x == null || x === '' || isNaN(+x) ? null : +x),
      ST: { norm: () => [{ code: 'o_new', stages: ['new', 'in_progress'] }, { code: 'o_active', stages: ['customs_declaration'] }, { code: 'o_closed', stages: ['closed'] }],
        label: s => 'L:' + s.code }
    };
    vm.runInNewContext(fnSrc(dash, 'ownerGroups') + fnSrc(dash, 'byOwnerStep')
      + '; r = byOwnerStep({ MarsaApi: { stages: ST } }, { new: 2, in_progress: 3, closed: 1, transport: 9 }); n = byOwnerStep({ MarsaApi: {} }, {});', ctx);
    const r = ctx.r;
    return (r && J(r.order) === J(['o_new', 'o_active', 'o_closed']) && r.map.o_new === 5 && r.map.o_active === 0 && r.map.o_closed === 1
      && J(r.group('o_new').codes) === J(['new', 'in_progress']) && r.group('o_new').label === 'L:o_new' && ctx.n === null) || J({ r, n: ctx.n });
  });
  await check('rpt/dashboards.js: the status card and the tiles use the owner steps when MarsaApi.stages is there', () =>
    (/var OW = byOwnerStep\(api, tx\.by_status\)/.test(dash) && /var OWs = byOwnerStep\(api, bs\)/.test(dash) && /status: g\.codes/.test(dash)) || 'dash');
  await check('supa.js listTransactions: a comma list / array of stages → .in(), one stage → .eq()', () =>
    (/q = stl\.length > 1 \? q\.in\('operational_status', stl\) : q\.eq\('operational_status', stl\[0\] \|\| String\(o\.status\)\);/.test(supa)) || 'listTransactions');
  await check('supa.js: the optional-column comments name the real migration 20261216008300 (no 20261216009100)', () =>
    (!/20261216009100/.test(supa) && /20261216008300/.test(supa)) || 'supa.js');

  section('(c) migration 20261216009700_review26_followups');
  const MIG = '20261216009700_review26_followups.sql';
  const s = rd('supabase/migrations/' + MIG), all = rd('supabase/all_migrations.sql');
  await check('preflight on 20261216007100 + 20261216009500, its version row, no BEGIN/COMMIT, encoding guard, down-path, search_path pinned', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    return (/version = '20261216007100'/.test(s) && /version = '20261216009500'/.test(s) && /VALUES \('20261216009700', 'review26_followups'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /ENCODING ERROR/.test(s) && /Down-path:/.test(s) && fns === 3 && pinned === 3
      && /GRANT EXECUTE ON FUNCTION public\.tx_stage_steps\(uuid\[\]\) TO authenticated;/.test(s)
      && /GRANT EXECUTE ON FUNCTION public\.submit_platform_signup\(jsonb\) TO anon, authenticated;/.test(s)) || J({ fns, pinned });
  });
  await check('submit_platform_signup: every MRS_RATE_LIMITED refusal is try_later', () => {
    const lim = s.match(/app\.fail\('MRS_RATE_LIMITED'[^)]*\)/g) || [];
    return (lim.length === 3 && lim.every(x => x === "app.fail('MRS_RATE_LIMITED', 'try_later')")) || J(lim);
  });
  await check('tx_stage_steps: stage_set built for staff of the branch only', () =>
    /'stage_set', CASE WHEN app\.has_branch_role\(t\.org_id, t\.branch_id, app\.staff_roles\(\)\) THEN/.test(s) || 'stage_set');
  await check('alert_causes = the 20261216007100 body except the lines marked SD', () => {
    const fnOf = src => { const a = src.indexOf('CREATE OR REPLACE FUNCTION app.alert_causes'); return src.slice(a, src.indexOf('\n$$;', a)).split('\n'); };
    const prev = fnOf(rd('supabase/migrations/20261216007100_tx_stage_steps_rpc.sql')), mine = fnOf(s);
    const onlyMine = mine.filter(l => !prev.includes(l)), onlyPrev = prev.filter(l => !mine.includes(l));
    return (onlyMine.every(l => /SD|-- OS$/.test(l)) && onlyPrev.length === 3 && onlyMine.length >= 6) || J({ onlyMine, onlyPrev });
  });
  await check('all_migrations.sql: the file verbatim under its header, after 20261216009500, with a paste note', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    return (i > all.indexOf('-- ===== migrations/20261216009500_platform_signup.sql =====') && all.slice(i + h.length, i + h.length + s.length) === s
      && all.slice(0, 40000).includes(MIG)) || 'bundle';
  });

  section('(d) wording');
  const tr = rd('tracking.html');
  await check('tracking.html: description + og:description promise the reference and the code from the office (no B/L / container search)', () => {
    const m = tr.match(/<meta (?:name="description"|property="og:description") content="([^"]*)"/g) || [];
    return (m.length === 2 && m.every(x => /رمز التتبع/.test(x) && /المكتب/.test(x) && !/B\/L|الحاوية/.test(x))) || J(m);
  });
  await check('tracking.js notFound2: the code as the office gave it', () =>
    /notFound2: 'تحقّق من رمز التتبع كما وصلك من المكتب، دون مسافات\.'/.test(rd('assets/js/tracking.js')) || 'notFound2');
  const H = dictOf('assets/i18n/home.js').home;
  await check('home: «تعذّر الإرسال الآن» + the platform contact from config.js when set (ar + en, {contact})', () =>
    (/\{contact\}/.test(H.ar.subErrSendAlt) && /\{contact\}/.test(H.en.subErrSendAlt) && /function sendFailText\(\)/.test(rd('assets/js/home.js'))
      && /platformContactEmail/.test(rd('assets/js/home.js')) && /platformContactEmail: ''/.test(rd('assets/js/config.example.js'))) || 'home');
  await check('#tx info card: the two B/L rows use blLabels(t.mode)', () =>
    (/\[blLabels\(t\.mode\)\.master, ltr\(t\.bl_number\), true\]/.test(adm) && /\[blLabels\(t\.mode\)\.house, ltr\(t\.house_bl_number\), true\]/.test(adm)) || 'info card');
  const O = dictOf('assets/i18n/ocr.js');
  const ocrNs = Object.keys(O)[0];
  await check('ocr.js: «بطاقة الموعد» / «قائمة التعبئة» as in the rest of the panel (ar + en)', () => {
    const a = O[ocrNs].ar, e = O[ocrNs].en;
    return (a.cls_appointment === 'بطاقة الموعد' && a.cls_packing_list === 'قائمة التعبئة' && /بطاقة الموعد/.test(a.one_files_lead) && /قائمة التعبئة/.test(a.one_files_lead)
      && !/تذكرة موعد|بيان تعبئة/.test(a.one_files_lead) && e.cls_appointment === 'Appointment card' && /appointment card/.test(e.one_files_lead)) || J([a.cls_appointment, a.cls_packing_list]);
  });
  const AD = dictOf('assets/i18n/admin.js');
  const admNs = Object.keys(AD)[0];
  await check('docs/guide finance.md: the menu group and the accounting-link page as named in the menu (ar + en)', () => {
    const ga = rd('docs/guide/ar/finance.md'), ge = rd('docs/guide/en/finance.md');
    return (ga.includes('«' + AD[admNs].ar.nav_grp_finance + '»') && ga.includes('«' + AD[admNs].ar.nav_acct_settings + '»') && !/المالية التشغيلية|إعداد دفترة/.test(ga)
      && ge.includes('"' + AD[admNs].en.nav_grp_finance + '"') && ge.includes('"' + AD[admNs].en.nav_acct_settings + '"') && !/Operating finance|Daftra settings/.test(ge)) || 'finance.md';
  });

  section('(e) one accent colour');
  await check('home.css / site-v2.css: no old purple / lavender values', () => {
    const bad = /#CFC7F0|#F1EEFA|143, 130, 209|74, 60, 145/i;
    const hit = ['assets/css/pages/home.css', 'assets/css/site-v2.css'].filter(f => bad.test(rd(f)));
    return hit.length === 0 || hit.join(', ');
  });
  await check('home.css: the «احترافية» card has no gradient frame behind it (no is-featured::before, no isolation) — white card, teal border (owner 2026-12-15)', () => {
    const css = rd('assets/css/pages/home.css');
    return (!/\.h-plan\.is-featured::before/.test(css) && !/\.h-plan\.is-featured\s*\{[^}]*isolation/.test(css)
      && /\.h-plan\.is-featured \{ border-color: var\(--h-accent\);/.test(css)) || 'featured card';
  });

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
