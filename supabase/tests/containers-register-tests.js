#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 1: «سجل الحاويات» (#containers_register) UI tests. Pure Node, no database, no network
  (vm + supabase/tests/lib/fake-dom.js + the real MarsaOps.ui kit of assets/js/ops/alerts.js).

  Covers: ES5 + no innerHTML + no Arabic in the code of the view; READ ONLY (no write call in the view, the supa.js reader
  has no insert / update / delete / rpc and filters org / sea / not draft / not cancelled / not Ro-Ro); the wiring (admin.html,
  sw.js precache + VERSION comment, app-shell NAV + fallback labels, admin.js NAV_ORDER / NAV_GROUPS, plat-chrome GROUPS.ops);
  the creg_* keys in ar AND en with the same {vars} and digits 0-9 only; the pure logic (line containers, buckets in the
  owner's order, first match wins, «not available» parts never carry rows, next step matrix, dates in words, free days,
  extension requests, filters, sorting); the DOM (empty account → empty state only, today's list in order, table columns with
  LTR monospace numbers and the #txv link, finance-only last free day, side reads failing alone, main read error, KPI filter,
  search, branch filter, Excel export = audit first then the file, refused audit → no file).

  usage:  NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/containers-register-tests.js [/path/to/marsa-website] [--quiet]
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
function check(name, fn) {
  let r;
  try { r = fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}

const VIEW = rd('assets/js/ops/containers-register.js'), ALERTS = rd('assets/js/ops/alerts.js'), OPSD = rd('assets/i18n/ops.js');
const SUPA = rd('assets/js/supa.js'), HTML = rd('admin.html'), SW = rd('sw.js'), SHELL = rd('assets/js/app-shell.js'), ADMIN = rd('assets/js/admin.js');
const CHROME = rd('assets/js/plat-chrome.js'), CSS = rd('assets/css/pages/ops.css');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/* ------------------------------------------------------------ static */
section('static: ES5, safe DOM, read only');
check('view: IIFE + strict, ES5 only, no innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
  const s = strip(VIEW);
  return (/^\(function \(/m.test(s) && /'use strict';/.test(s) && !/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s) && !/\bclass\s+\w/.test(s)
    && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s)) || 'not ES5 / uses HTML';
});
check('view: no Arabic text in the code (strings come from assets/i18n/ops.js)', () => {
  const s = strip(VIEW).replace(/\\u06[0-9A-Fa-f]{2}/g, '');
  return !/[\u0600-\u06FF]/.test(s) || (s.match(/.{0,30}[\u0600-\u06FF].{0,30}/) || [''])[0];
});
check('view: READ ONLY except the five phase-4 staff presses — every other MarsaApi call is a reader (list / get / report export audit), no other write name anywhere', () => {
  const calls = [];
  const re = /(?:U\.call\(api, |side\()'([A-Za-z]+)'/g; let m;
  while ((m = re.exec(VIEW))) calls.push(m[1]);
  // phase 2: the main reader is picked at run time (the server reader, else the phase-1 read)
  const rd2 = /var reader = has\('(\w+)'\) \? '(\w+)' : '(\w+)';/.exec(VIEW);
  if (rd2) calls.push(rd2[2], rd2[3]);
  const allowed = ['containersRegister', 'listContainersRegister', 'getEmptyReturnRules', 'getStatusAgingRules', 'listReturnExtensions', 'listDemurrage', 'logReportExport'];
  // owner ج8 phase 4 (20261226000100): the ONLY writes of the view are these staff presses, each behind a form (the next action,
  // the shift handover, the daily count of a temporary yard); nothing else writes, nothing sends, no stage moves
  const P4W = ['recordNextAction', 'startShiftHandover', 'confirmHandoverItem', 'tempYardReconPrepare', 'tempYardReconConfirm'];
  allowed.push('listShiftHandovers', 'listTempYardCustody');
  // owner ج8 phase 5 (20261227000100): the management numbers panel (a reader)
  allowed.push('cregMetrics');
  const bad = calls.filter(c => allowed.indexOf(c) === -1 && P4W.indexOf(c) === -1);
  const writes = /\b(create|update|save|set|verify|void|decide|prepare|mark|cancel|delete|approve|record|resolve)[A-Z]\w*\b/.exec(strip(VIEW).replace(/setAttribute|setTile|setTimeout/g, '')
    .replace(/'(recordNextAction|startShiftHandover|confirmHandoverItem|tempYardReconPrepare|tempYardReconConfirm)'/g, "''"));
  return (calls.length >= 7 && !!rd2 && rd2[1] === 'containersRegister' && bad.length === 0 && !writes) || J({ calls, bad, writes: writes && writes[0] });
});
check('supa.js: listContainersRegister exported; plain read of containers with org / sea / not draft / not cancelled / not Ro-Ro; no write / rpc', () => {
  const i = SUPA.indexOf('function listContainersRegister('), body = SUPA.slice(i, SUPA.indexOf('\n  }\n', i));
  return (i > 0 && /listContainersRegister: listContainersRegister/.test(SUPA) && /c\.from\('containers'\)\.select\(/.test(body)
    && /\.eq\('org_id', oid\)/.test(body) && /\.eq\('transactions\.mode', 'sea'\)/.test(body) && /\.eq\('transactions\.is_draft', false\)/.test(body)
    && /\.is\('transactions\.cancelled_at', null\)/.test(body) && /\.neq\('transactions\.cargo_unit_type', 'roro'\)/.test(body)
    && /transactions!inner\(/.test(body) && !/\.(insert|update|upsert|delete)\(|\brpc\(/.test(body)
    && /var CREG_OPEN = \['pending', 'evidence_submitted', 'disputed'\]/.test(SUPA)) || 'reader';
});

section('wiring');
check('admin.html: containers-register.js after ops/drivers.js and ops/alerts.js, before admin.js', () => {
  const i = f => HTML.indexOf(f);
  return (i('assets/js/ops/containers-register.js') > i('assets/js/ops/drivers.js') && i('assets/js/ops/containers-register.js') > i('assets/js/ops/alerts.js')
    && i('assets/js/ops/containers-register.js') < i('assets/js/admin.js') && i('assets/js/ops/drivers.js') > 0) || 'order';
});
check('sw.js: precached; VERSION bumped with a comment that starts "owner: "', () => {
  const m = /var VERSION = '([^']+)';\s+\/\/ (.*)/.exec(SW);
  return (SW.includes("'assets/js/ops/containers-register.js'") && !!m && m[1] !== '2026-12-13.1' && /^owner: /.test(m[2]) && /سجل الحاويات/.test(m[2])) || J(m && m[1]);
});
check('app-shell.js: NAV item in the ops group (allow R.staff, after drivers) + fallback labels ar / en', () =>
  (/\{ id: 'exceptions', [^\n]*\n[^\n]*\n\s*\{ id: 'containers_register', key: 'ops\.nav_containers_register', href: 'admin\.html#containers_register', icon: 'container', allow: R\.staff \}/.test(SHELL)
    && (SHELL.match(/'ops\.nav_containers_register': '[^']+'/g) || []).length === 2) || 'nav');
check('admin.js NAV_ORDER / NAV_GROUPS and plat-chrome GROUPS.ops (right after the exceptions)', () =>
  (/'exceptions', 'containers_register', 'parties', 'drivers',\n/.test(ADMIN) && /\{ id: 'ops', items: \['alerts', 'schedule', 'exceptions', 'containers_register', 'parties', 'drivers'\] \}/.test(ADMIN)
    && /\{ id: 'ops', items: \['exceptions', 'containers_register', 'parties', 'drivers', 'bulk', 'imports', 'archive_entry'\] \}/.test(CHROME)) || 'groups');
check('ops.css: phone layout (≤ 640px: rows as cards with the column name, no horizontal scroll) + monospace numbers', () =>
  (/\.ops-creg \.ops-creg-mono \{ font-family: ui-monospace/.test(CSS) && /@media \(max-width: 640px\) \{\n  \.ops-creg \.ops-table-wrap \{ overflow-x: visible; \}/.test(CSS)
    && /\.ops-creg \.ops-table td::before \{ content: attr\(data-label\)/.test(CSS)) || 'css');

/* ------------------------------------------------------------ dictionaries */
section('dictionaries');
const DCT = (() => { const c = { window: {} }; c.window.window = c.window; vm.runInNewContext(OPSD, c); return c.window.MarsaOpsDict; })();
check('creg_* + nav_containers_register: ar = en key sets, no empty value, same {vars}', () => {
  const vs = s => (String(s).match(/\{[a-z_]+\}/g) || []).sort().join();
  const ak = Object.keys(DCT.ar).filter(k => /^creg_|^nav_containers_register$/.test(k)).sort(), ek = Object.keys(DCT.en).filter(k => /^creg_|^nav_containers_register$/.test(k)).sort();
  const bad = ak.filter(k => !String(DCT.ar[k]).trim() || !String(DCT.en[k] || '').trim() || vs(DCT.ar[k]) !== vs(DCT.en[k]));
  return (ak.length > 90 && J(ak) === J(ek) && bad.length === 0) || J({ ar: ak.length, en: ek.length, bad });
});
check('every key the view uses exists (literal + the dynamic families)', () => {
  const need = new Set();
  const re = /\bt\('([a-z_]+)'/g; let m;
  while ((m = re.exec(VIEW))) if (!/_$/.test(m[1])) need.add(m[1]);
  ['b1', 'b2', 'b3', 'b4'].forEach(b => need.add('creg_' + b));
  ['overdue', 'no_deadline', 'miss_driver', 'cannot_return', 'temp_yard', 'no_owner', 'stale'].forEach(p => need.add('creg_part_' + p));
  ['miss_driver', 'cannot_return', 'temp_yard', 'no_owner', 'stale'].forEach(p => need.add('creg_na_' + p));
  ['open', 'overdue', 'no_deadline', 'due_soon', 'proof', 'rx', 'stale'].forEach(p => need.add('creg_kpi_' + p));
  ['none', 'done', 'resolve_dispute', 'approve_proof', 'gate_out', 'enter_deadline', 'send_extension', 'await_agent', 'return_or_extend', 'return_empty'].forEach(p => need.add('creg_next_' + p));
  ['pending', 'evidence_submitted', 'disputed', 'returned_verified', 'waived'].forEach(p => need.add('creg_rs_' + p));
  ['expected', 'at_port', 'released', 'gated_out', 'delivered', 'empty_returned'].forEach(p => need.add('creg_cs_' + p));
  ['20ft', '40ft', '40hc', '45ft', '20rf', '40rf', 'LCL', 'other'].forEach(p => need.add('creg_type_' + p));
  ['open', 'closed', 'all'].forEach(p => need.add('creg_status_' + p));
  ['creg_since', 'creg_since_today', 'overdue_by', 'due_today', 'tomorrow', 'due_in'].forEach(k => need.add(k));
  const miss = [...need].filter(k => DCT.ar[k] == null || DCT.en[k] == null);
  return miss.length === 0 || miss;
});
check('digits 0-9 only (no Arabic-Indic digit) and no platform name in the creg_* strings', () => {
  const bad = Object.keys(DCT.ar).filter(k => /^creg_/.test(k)).filter(k => /[\u0660-\u0669\u06F0-\u06F9]/.test(DCT.ar[k] + DCT.en[k]) || /مرسى|مرساة|MARSA/i.test(DCT.ar[k] + DCT.en[k]));
  return bad.length === 0 || bad;
});

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; },
  fmtDate(d) { return d.toISOString().slice(0, 10); }
};
const tick = () => new Promise(r => setTimeout(r, 0));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function context(extra) {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  const w = Object.assign({ MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, addEventListener() {}, removeEventListener() {}, innerWidth: 1366 }, extra || {});
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; } };
  vm.createContext(c);
  vm.runInContext(OPSD, c, { filename: 'ops.js' }); vm.runInContext(ALERTS, c, { filename: 'alerts.js' }); vm.runInContext(VIEW, c, { filename: 'containers-register.js' });
  return { document, w };
}
const P = context().w.MarsaOps.views.containers_register._pure;

/* ------------------------------------------------------------ pure */
section('pure logic');
const TODAY = '2026-12-13', NOW = Date.parse('2026-12-13T12:00:00');
function tx(o) { return Object.assign({ id: 'tx1', ref: 'MRS-2026-000001', branch_id: 'b1', mode: 'sea', cargo_unit_type: 'container', is_draft: false, cancelled_at: null,
  operational_status: 'transport', status_changed_at: '2026-12-13T10:00:00', bl_number: 'TESTBL0001', clients: { name_ar: 'تجريبي — عميل', name_en: 'Test client' } }, o || {}); }
function ctr(id, o, t) { return Object.assign({ id, transaction_id: (t && t.id) || 'tx1', container_no: 'TSTU' + String(1000000 + id.length * 7).slice(0, 7), container_type: '40ft', operational_state: 'gated_out',
  gate_out_at: '2026-12-01T08:00:00', return_deadline: '2026-12-20', return_status: 'pending', returned_at: null, updated_at: '2026-12-13T10:00:00',
  empty_return_proofs: [], parties: null, return_location: null, transactions: tx(t) }, o || {}); }
const cx = o => P.makeCtx(Object.assign({ today: TODAY, now: NOW, leadDays: 3, staleHours: 48 }, o || {}));
check('dayDiff / dayOf: dates and timestamps → whole days', () =>
  (P.dayDiff('2026-12-10', TODAY) === -3 && P.dayDiff('2026-12-13', TODAY) === 0 && P.dayDiff('2026-12-14', TODAY) === 1 && P.dayDiff(null, TODAY) === null
    && P.dayOf('2026-12-01') === '2026-12-01' && P.dayOf('2026-12-01T08:00:00') === '2026-12-01' && P.dayOf('x') === null) || 'days');
check('isLineContainer: sea ✓; air / land ✗, Ro-Ro ✗, LCL ✗, draft ✗, cancelled ✗', () => {
  const r = (o, t) => P.isLineContainer(ctr('a', o, t));
  return (r() && !r({}, { mode: 'air' }) && !r({}, { mode: 'land' }) && !r({}, { cargo_unit_type: 'roro' }) && !r({ container_type: 'LCL' }) && !r({}, { is_draft: true })
    && !r({}, { cancelled_at: '2026-12-01T00:00:00Z' }) && r({ container_type: null })) || 'line';
});
check('bucketOf: overdue (open, deadline < today), no deadline (the alert rule: gated out, pending, no deadline), stale, null; first match wins', () => {
  const c = cx();
  const a = P.bucketOf(ctr('a', { return_deadline: '2026-12-12' }), c), b = P.bucketOf(ctr('b', { return_deadline: null }), c);
  const b2 = P.bucketOf(ctr('b2', { return_deadline: null, gate_out_at: null, operational_state: 'released' }), c), b3 = P.bucketOf(ctr('b3', { return_deadline: null, return_status: 'evidence_submitted' }), c);
  const d = P.bucketOf(ctr('d', { return_deadline: '2026-12-12', return_status: 'returned_verified', returned_at: '2026-12-11T00:00:00' }), c);
  const e = P.bucketOf(ctr('e', { return_deadline: '2026-12-12', return_status: 'waived' }), c);
  const st = ctr('s', { updated_at: '2026-12-10T00:00:00' }, { operational_status: 'empty_return', status_changed_at: '2026-12-10T00:00:00' });
  const f = P.bucketOf(st, c), g = P.bucketOf(st, cx({ staleHours: null }));
  const h = P.bucketOf(ctr('h', { return_deadline: '2026-12-01', updated_at: '2026-12-01T00:00:00' }, { operational_status: 'empty_return', status_changed_at: '2026-12-01T00:00:00' }), c);
  const i = P.bucketOf(ctr('i', { return_deadline: '2026-12-13' }), c);
  return (a === 'overdue' && b === 'no_deadline' && b2 === null && b3 === null && d === null && e === null && f === 'stale' && g === null && h === 'overdue' && i === null)
    || J({ a, b, b2, b3, d, e, f, g, h, i });
});
check('todayList: the owner\'s order (b1 overdue / no deadline / miss driver / impossible, b2, b3, b4 no owner / stale); not-available parts carry no rows', () => {
  const rows = [ctr('a', { return_deadline: '2026-12-11', container_no: 'TSTU2000002' }), ctr('b', { return_deadline: '2026-12-05', container_no: 'TSTU2000003' }),
    ctr('c', { return_deadline: null, gate_out_at: '2026-12-09T00:00:00' }), ctr('d', { return_deadline: null, gate_out_at: '2026-12-02T00:00:00' }),
    ctr('e', { updated_at: '2026-12-09T00:00:00' }, { operational_status: 'empty_return', status_changed_at: '2026-12-09T00:00:00' }), ctr('f')];
  const L = P.todayList(rows, cx());
  const shape = L.map(b => b.id + ':' + b.parts.map(p => p.part + (p.supported ? '=' + p.rows.map(r => r.id).join('') : '!')).join(','));
  return J(shape) === J(['b1:overdue=ba,no_deadline=dc,miss_driver!,impossible!', 'b2:cannot_return!', 'b3:temp_yard!', 'b4:no_owner!,stale=e'])
    && L[3].parts[1].supported && !P.todayList(rows, cx({ staleHours: null }))[3].parts[1].supported || J(shape);
});
check('freeUntilOf: detention first, then demurrage; storage and void ignored; the earliest', () => {
  const cases = [{ container_id: 'a', kind: 'storage', free_until: '2026-12-01', status: 'open' }, { container_id: 'a', kind: 'demurrage', free_until: '2026-12-05', status: 'open' },
    { container_id: 'a', kind: 'detention', free_until: '2026-12-09', status: 'open' }, { container_id: 'a', kind: 'detention', free_until: '2026-12-07', status: 'void' },
    { container_id: 'b', kind: 'demurrage', free_until: '2026-12-06', status: 'closed' }, { container_id: 'c', kind: 'storage', free_until: '2026-12-06', status: 'open' }];
  return (P.freeUntilOf('a', cases) === '2026-12-09' && P.freeUntilOf('b', cases) === '2026-12-06' && P.freeUntilOf('c', cases) === null && P.freeUntilOf('x', null) === null)
    || J([P.freeUntilOf('a', cases), P.freeUntilOf('b', cases), P.freeUntilOf('c', cases)]);
});
check('activeRx: draft / sent containing the id, a sent one first, then the latest; pendingProof: pending_review / unreadable', () => {
  const items = [{ id: 1, status: 'draft', container_ids: ['a'], created_at: '2026-12-10' }, { id: 2, status: 'sent', container_ids: ['a', 'b'], created_at: '2026-12-01' },
    { id: 3, status: 'approved', container_ids: ['c'] }, { id: 4, status: 'draft', container_ids: ['b'], created_at: '2026-12-12' }];
  const pp = P.pendingProof({ empty_return_proofs: [{ id: 'p1', status: 'approved' }, { id: 'p2', status: 'unreadable', created_at: '2026-12-02' }] });
  return (P.activeRx('a', items).id === 2 && P.activeRx('b', items).id === 2 && P.activeRx('c', items) === null && pp.id === 'p2' && P.pendingProof({}) === null) || 'rx';
});
check('nextStep matrix: waived / done / dispute / proof / gate-out / deadline / rx draft / rx sent / overdue / return', () => {
  const c = cx({ rows: [ctr('r1'), ctr('r2'), ctr('nb')], rxItems: [{ status: 'draft', container_ids: ['r1'], created_at: '2026-12-11T00:00:00' }, { status: 'sent', container_ids: ['r2'], sent_at: '2026-12-12T00:00:00' }],
    cases: [{ container_id: 'nb', kind: 'detention', free_until: '2026-12-15', status: 'open' }] });
  const n = (o, t, id) => P.nextStep(ctr(id || 'x', o, t), c);
  const out = {
    waived: n({ return_status: 'waived' }).code, done: n({ return_status: 'returned_verified', returned_at: '2026-12-10T00:00:00' }),
    dispute: n({ return_status: 'disputed' }).code, proof: n({ return_status: 'evidence_submitted' }).code,
    proof2: n({ empty_return_proofs: [{ status: 'pending_review', created_at: '2026-12-12T00:00:00' }] }).code,
    gate: n({ gate_out_at: null, operational_state: 'released', return_deadline: null }, null, 'nb'),
    dl: n({ return_deadline: null }).code, draft: n({}, null, 'r1').code, sent: n({ return_deadline: '2026-12-01' }, null, 'r2'),
    late: n({ return_deadline: '2026-12-10' }), soon: n({ return_deadline: '2026-12-15' }), far: n({ return_deadline: '2026-12-30' })
  };
  return (out.waived === 'none' && out.done.code === 'done' && out.done.kind === 'since' && out.dispute === 'resolve_dispute' && out.proof === 'approve_proof' && out.proof2 === 'approve_proof'
    && out.gate.code === 'gate_out' && out.gate.date === '2026-12-15' && out.gate.tone === 'warning' && out.dl === 'enter_deadline' && out.draft === 'send_extension'
    && out.sent.code === 'await_agent' && out.sent.tone === 'danger' && out.late.code === 'return_or_extend' && out.late.tone === 'danger' && out.late.kind === 'due'
    && out.soon.code === 'return_empty' && out.soon.tone === 'warning' && out.far.code === 'return_empty' && out.far.tone === null) || J(out);
});
check('out of the port = gate_out_at OR delivered_at OR state gated_out / delivered: no deadline → «مجهولة المهلة» + the enter-deadline step', () => {
  const c = cx();
  const del = ctr('dl', { gate_out_at: null, delivered_at: '2026-12-05T08:00:00', operational_state: 'delivered', return_deadline: null });
  const st1 = ctr('s1', { gate_out_at: null, operational_state: 'gated_out', return_deadline: null });
  const st2 = ctr('s2', { gate_out_at: null, operational_state: 'delivered', return_deadline: null });
  const port = ctr('p', { gate_out_at: null, operational_state: 'at_port', return_deadline: null });
  const n1 = P.nextStep(del, c), n2 = P.nextStep(st1, c), n3 = P.nextStep(port, c);
  const L = P.todayList([port, st1, del, st2], c)[0].parts[1].rows.map(r => r.id).join();
  const k = P.counts([del, st1, st2, port], c);
  return (P.isOut(del) && P.isOut(st1) && P.isOut(st2) && !P.isOut(port) && P.bucketOf(del, c) === 'no_deadline' && P.bucketOf(st1, c) === 'no_deadline'
    && P.bucketOf(port, c) === null && n1.code === 'enter_deadline' && n1.date === '2026-12-05T08:00:00' && n1.kind === 'since' && n2.code === 'enter_deadline' && n2.date === null
    && n3.code === 'gate_out' && L === 's1,s2,dl' && k.no_deadline === 3) || J({ n1, n2, n3, L, k });
});
check('today = the Riyadh calendar day, never the device zone: 22:30 UTC is already the next day in Riyadh', () => {
  const now = Date.parse('2026-12-12T22:30:00Z'), c = P.makeCtx({ now });
  const late = ctr('y', { return_deadline: '2026-12-12' });
  const c2 = P.makeCtx({ now: Date.parse('2026-12-12T20:59:00Z') });
  return (c.today === '2026-12-13' && P.riyadhDay(now) === '2026-12-13' && P.isOverdue(late, c) && P.bucketOf(late, c) === 'overdue'
    && P.dayOf('2026-12-12T22:30:00Z') === '2026-12-13' && P.dayOf('2026-12-12T20:00:00Z') === '2026-12-12' && c2.today === '2026-12-12' && !P.isOverdue(late, c2))
    || J({ t: c.today, t2: c2.today });
});
check('scopeRows: the branch filter alone (today list + tiles follow it); no branch → all rows', () => {
  const rows = [ctr('a', { return_deadline: '2026-12-10' }), ctr('b', { return_deadline: '2026-12-10' }, { id: 'tx2', branch_id: 'b2' })];
  const c = cx();
  return (P.scopeRows(rows, 'b2').map(r => r.id).join() === 'b' && P.scopeRows(rows, '').length === 2
    && P.counts(P.scopeRows(rows, 'b2'), c).overdue === 1 && P.todayList(P.scopeRows(rows, 'b1'), c)[0].parts[0].rows.map(r => r.id).join() === 'a') || 'scope';
});
check('dueWords: −3 / 0 / 1 / 5 days; past events «منذ n يوم» / yesterday / today', () => {
  const w = (d, k) => J(P.dueWords(d, TODAY, k));
  return (w('2026-12-10') === J({ key: 'overdue_by', n: 3 }) && w('2026-12-13') === J({ key: 'due_today', n: 0 }) && w('2026-12-14') === J({ key: 'tomorrow', n: 1 })
    && w('2026-12-18') === J({ key: 'due_in', n: 5 }) && w('2026-12-10T08:00:00', 'since') === J({ key: 'creg_since', n: 3 }) && w('2026-12-13T08:00:00', 'since') === J({ key: 'creg_since_today', n: 0 })
    && w('2026-12-12T08:00:00', 'since') === J({ key: 'yesterday', n: 1 }) && P.dueWords(null, TODAY) === null) || 'words';
});
check('filterRows: status open / closed / all, tile, branch, search (container with or without the space, ref, B/L, client normalised Arabic)', () => {
  const rows = [ctr('a', { container_no: 'TSTU1234568', return_deadline: '2026-12-10' }), ctr('b', { container_no: 'ABCU7654321', return_status: 'returned_verified' }, { id: 'tx2', ref: 'MRS-2026-000002', branch_id: 'b2', clients: { name_ar: 'مؤسسة الأمل' } }),
    ctr('c', { container_no: 'XYZU1111110', return_deadline: null })];
  const c = cx({ rows });
  const ids = F => P.filterRows(rows, F, c).map(r => r.id).join('');
  return (ids({ status: 'open' }) === 'ac' && ids({ status: 'closed' }) === 'b' && ids({ status: 'all' }) === 'abc' && ids({ status: 'open', tile: 'overdue' }) === 'a'
    && ids({ status: 'open', tile: 'no_deadline' }) === 'c' && ids({ status: 'all', branch: 'b2' }) === 'b' && ids({ status: 'all', q: 'tstu 1234568' }) === 'a'
    && ids({ status: 'all', q: 'TSTU1234' }) === 'a' && ids({ status: 'all', q: '000002' }) === 'b' && ids({ status: 'all', q: 'امل' }) === 'b' && ids({ status: 'all', q: 'TESTBL0001' }) === 'abc')
    || J([ids({ status: 'open' }), ids({ status: 'all', q: 'tstu 1234568' }), ids({ status: 'all', q: 'امل' })]);
});
check('sortRows: overdue, then no deadline, then stale, then by deadline (unknown first), then the container number', () => {
  const rows = [ctr('f', { return_deadline: '2026-12-30', container_no: 'BBBU0000001' }), ctr('e', { return_deadline: '2026-12-20', container_no: 'AAAU0000001' }),
    ctr('d', { return_deadline: null, gate_out_at: null, operational_state: 'released' }), ctr('c', {}, { operational_status: 'empty_return', status_changed_at: '2026-12-01T00:00:00' }),
    ctr('b', { return_deadline: null }), ctr('a', { return_deadline: '2026-12-01' })];
  rows[3].updated_at = '2026-12-01T00:00:00';
  const s = P.sortRows(rows, cx()).map(r => r.id).join('');
  return s === 'abcdef' || s;
});
check('counts: open only; overdue / no deadline / due soon / proof / rx / stale', () => {
  const rows = [ctr('a', { return_deadline: '2026-12-10' }), ctr('b', { return_deadline: '2026-12-14' }), ctr('c', { return_status: 'evidence_submitted' }), ctr('d', { return_status: 'returned_verified' })];
  const k = P.counts(rows, cx({ rows, rxItems: [{ status: 'sent', container_ids: ['a'] }] }));
  // the phase-2 tiles, the phase-3 tile (cannot_return) and the phase-4 tiles stay 0 without the server reader
  return J(k) === J({ open: 3, overdue: 1, no_deadline: 0, due_soon: 1, proof: 1, rx: 1, stale: 0, lfd_conflict: 0, no_lfd: 0, cannot_return: 0,
    temp_yard: 0, on_way: 0, no_owner: 0, miss_driver: 0, impossible: 0 }) || J(k);
});

/* ------------------------------------------------------------ DOM */
const ok = d => Promise.resolve({ data: d, error: null });
const err = code => Promise.resolve({ data: null, error: { code, message: code } });
// days relative to today in Riyadh (the view's calendar), whatever the machine's zone
const dayAt = n => new Date(Date.now() + 3 * 3600000 + n * 86400000).toISOString().slice(0, 10);
function liveRows() {
  return [
    ctr('o1', { container_no: 'TSTU1234568', return_deadline: dayAt(-4), return_location: 'ساحة الاختبار' }, { id: 'tA', ref: 'MRS-2026-000011', bl_number: 'TESTBL7777', house_bl_number: 'HBL-1' }),
    ctr('n1', { container_no: 'TSTU7654320', return_deadline: null, gate_out_at: dayAt(-2) + 'T08:00:00', parties: { name_ar: 'ساحة <b>الوكيل</b>', name_en: 'Agent yard' } }, { id: 'tB', ref: 'MRS-2026-000012' }),
    ctr('f1', { container_no: 'ABCU1111110', return_deadline: dayAt(10) }, { id: 'tC', ref: 'MRS-2026-000013', branch_id: 'b2' }),
    ctr('air', { container_no: 'AIRU0000000' }, { id: 'tD', mode: 'air' }),
    ctr('lcl', { container_no: 'LCLU0000000', container_type: 'LCL' }, { id: 'tE' })
  ];
}
function mkApi(D, st, o) {
  o = o || {};
  const rc = [];
  const A = {
    listContainersRegister: f => { rc.push(['reg', f]); return st.regErr ? err(st.regErr) : ok({ items: st.rows.filter(r => f.status === 'all' || (f.status === 'closed') === (['returned_verified', 'waived'].indexOf(r.return_status) !== -1)), total: st.total || st.rows.length, truncated: !!st.truncated }); },
    getEmptyReturnRules: () => { rc.push(['rules']); return st.rulesErr ? err('MRS_FORBIDDEN') : ok({ rules: { lead_days: 3 } }); },
    getStatusAgingRules: () => { rc.push(['aging']); return ok({ rules: { empty_return: { warning_hours: 48, critical_hours: 96 } } }); },
    listReturnExtensions: f => { rc.push(['rx', f]); return st.rxErr ? err('MRS_FORBIDDEN') : ok({ items: st.rx || [], total: st.rxTotal != null ? st.rxTotal : (st.rx || []).length }); },
    listDemurrage: f => { rc.push(['dem', f]); return ok({ items: [{ container_id: 'f1', kind: 'detention', free_until: dayAt(5), status: 'open' }], total: 1 }); },
    logReportExport: p => { rc.push(['audit', JSON.parse(J(p))]); return st.auditErr ? err('MRS_INVALID') : ok({ id: 'x' }); }
  };
  if (o.noExport) delete A.logReportExport;
  // phase 2: the server reader (rows with free_time / extensions; the settings come back with it)
  if (o.server) {
    A.containersRegister = f => {
      rc.push(['sreg', f]);
      if (st.sregFallback) return A.listContainersRegister(f).then(r => ({ data: Object.assign({}, r.data, { source: 'fallback' }), error: null }));
      const items = st.rows.filter(r => f.status === 'all' || (f.status === 'closed') === (['returned_verified', 'waived'].indexOf(r.return_status) !== -1));
      return ok({ items, total: items.length, truncated: false, today: dayAt(0), lead_days: 3, stale_hours: st.staleHours || null, stale_source: st.staleSource || null, totals: {} });
    };
  }
  const api = { orgId: 'org', roles: ['staff'], branches: o.branches || [{ id: 'b1', name_ar: 'جدة' }], MarsaApi: A,
    can: set => set === 'finRead' ? !!o.fin : true, label: (d, c) => c, fmtDate: v => String(v) };
  return { api, rc };
}
async function show(st, o) {
  o = o || {};
  const files = [];
  const extra = { MarsaXlsx: { blob: spec => { files.push(['blob', spec]); return { spec }; } },
    MarsaExport: { download: (b, n) => { files.push(['download', n]); return n; }, fileName: (r, e) => r + '.' + e } };
  const ctx = context(o.noXlsx ? {} : extra);
  const v = ctx.w.MarsaOps.views.containers_register;
  v._reset();
  const { api, rc } = mkApi(ctx.document, st, o);
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  await v.render(root, api); await settle(20);
  return { ctx, root, rc, files, api, v };
}
const txt = n => (n && n.textContent) || '';
const AR = DCT.ar;

(async function main() {
  section('DOM');
  {
    const v = await show({ rows: [] });
    check('empty account → the empty state only: no today\'s list, no table, no KPI tiles', () =>
      (txt(v.root).includes(AR.creg_empty_title) && !v.root.querySelector('.ops-creg-today') && !v.root.querySelector('table') && !v.root.querySelector('.ops-kpi')
        && txt(v.root).includes(AR.creg_scope_note) && v.rc[0][0] === 'reg' && v.rc[0][1].status === 'open') || txt(v.root).slice(0, 300));
    check('non-finance staff: listDemurrage is never called', () => !v.rc.some(x => x[0] === 'dem') || J(v.rc));
  }
  {
    const v = await show({ rows: liveRows(), rx: [{ status: 'sent', container_ids: ['f1'], sent_at: dayAt(-1) + 'T09:00:00' }] });
    const today = v.root.querySelector('.ops-creg-today');
    const bucketIds = today ? today.querySelectorAll('.ops-creg-bucket').map(n => n.getAttribute('data-bucket')) : [];
    check('today\'s list on top, buckets in the owner\'s order b1 → b4', () =>
      (J(bucketIds) === J(['b1', 'b2', 'b3', 'b4']) && v.root.children.indexOf(v.root.querySelector('.ops-creg-today-host')) < v.root.children.indexOf(v.root.querySelector('.ops-kpis'))) || J(bucketIds));
    check('b1: the overdue container and the one without a deadline, each in its part; air / LCL never shown', () => {
      const od = today.querySelector('[data-part="overdue"]'), nd = today.querySelector('[data-part="no_deadline"]');
      return (od && od.querySelectorAll('.ops-creg-item').map(n => n.getAttribute('data-id')).join() === 'o1' && nd.querySelectorAll('.ops-creg-item').map(n => n.getAttribute('data-id')).join() === 'n1'
        && txt(od).includes('متأخر 4 يوم') && !txt(v.root).includes('AIRU') && !txt(v.root).includes('LCLU')) || txt(today).slice(0, 400);
    });
    check('the five parts without data say «غير متاحة بعد» with the reason, and list no container', () => {
      const na = today.querySelectorAll('.ops-creg-na').map(n => n.getAttribute('data-part'));
      return (J(na) === J(['miss_driver', 'impossible', 'cannot_return', 'temp_yard', 'no_owner']) && today.querySelectorAll('.ops-creg-na .ops-creg-item').length === 0
        && txt(today).includes(AR.creg_na + ' — ' + AR.creg_na_temp_yard)) || J(na);
    });
    const table = v.root.querySelector('table');
    const trs = table ? table.querySelectorAll('tbody tr') : [];
    check('table: 3 line containers, sorted overdue → no deadline → rest; 8 columns (one branch)', () =>
      (trs.map(r => r.getAttribute('data-id')).join() === 'o1,n1,f1' && table.querySelectorAll('thead th').length === 8 && trs[0].classList.contains('is-late')) || trs.map(r => r.getAttribute('data-id')).join());
    check('container and B/L numbers: LTR monospace <bdi>; the container shown as «TSTU 1234568»; the house B/L', () => {
      const b = trs[0].querySelectorAll('bdi.ops-creg-mono');
      return (b.length >= 3 && b[0].getAttribute('dir') === 'ltr' && txt(b[0]) === 'TSTU 1234568' && txt(b[1]) === 'TESTBL7777' && txt(b[2]) === 'HBL-1') || J(b.map(txt));
    });
    check('transaction cell opens #txv/<id>; each cell carries data-label (phone layout)', () => {
      const a = trs[0].querySelector('a.ops-ref');
      return (a && a.getAttribute('href') === '#txv/tA' && txt(a) === 'MRS-2026-000011' && trs[0].querySelectorAll('td').every(td => !!td.getAttribute('data-label'))) || (a && a.getAttribute('href'));
    });
    check('return place: the yard name as text (markup not parsed), else the free text', () =>
      (txt(trs[1]).includes('ساحة <b>الوكيل</b>') && !trs[1].querySelector('b') && txt(trs[0]).includes('ساحة الاختبار')) || txt(trs[1]));
    check('next step + date in words: overdue → «أرجع الفارغ أو اطلب تمديدًا» + «متأخر 4 يوم»; sent extension → waiting for the agent «أمس»', () =>
      (txt(trs[0]).includes(AR.creg_next_return_or_extend) && txt(trs[0]).includes('متأخر 4 يوم') && txt(trs[2]).includes(AR.creg_next_await_agent) && txt(trs[2]).includes(AR.yesterday)
        && txt(trs[1]).includes(AR.creg_next_enter_deadline)) || txt(trs[2]));
    check('non-finance: the last free day is «—» with the finance-only hint', () => {
      const td = trs[2].querySelectorAll('td')[4];
      return (txt(td) === '—' && td.querySelector('[title]').getAttribute('title') === AR.creg_free_fin_only) || txt(td);
    });
    check('KPI tiles: open 3, overdue 1, no deadline 1, due within 3 days, proof, extension', () => {
      const k = v.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')) + '=' + txt(n.querySelector('.stat-value')));
      return (k[0] === AR.creg_kpi_open + '=3' && k.includes(AR.creg_kpi_overdue + '=1') && k.includes(AR.creg_kpi_no_deadline + '=1') && k.includes('تستحق خلال 3 يوم=0')
        && k.includes(AR.creg_kpi_rx + '=1')) || J(k);
    });
    check('a KPI click filters the table (no new read); a second click clears it', () => {
      const reads = v.rc.filter(x => x[0] === 'reg').length;
      const tile = v.root.querySelectorAll('.ops-kpi').filter(n => txt(n.querySelector('.stat-label')) === AR.creg_kpi_no_deadline)[0];
      tile.click();
      const ids = v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join();
      v.root.querySelectorAll('.ops-kpi').filter(n => txt(n.querySelector('.stat-label')) === AR.creg_kpi_no_deadline)[0].click();
      const ids2 = v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join();
      return (ids === 'n1' && ids2 === 'o1,n1,f1' && v.rc.filter(x => x[0] === 'reg').length === reads) || J({ ids, ids2 });
    });
    const inp = v.root.querySelector('input[type="search"]');
    inp.value = '7654320'; inp.dispatch('input'); await sleep(220); await settle(5);
    check('search filters the rows (debounced), the count shows n of total', () =>
      (v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join() === 'n1' && txt(v.root.querySelector('.toolbar-count')) === '1 من 3')
        || v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join());
    // export (the search is still on: one row)
    const ex = v.root.querySelector('.ops-creg-export');
    ex.click(); await settle(10);
    const audit = v.rc.filter(x => x[0] === 'audit');
    check('Excel export: audit first (report containers, xlsx, own filter keys only, row_count = rows on screen), then ONE file', () => {
      const a = audit[0] && audit[0][1];
      const keys = a ? Object.keys(a.filters).sort() : [];
      return (audit.length === 1 && a.report === 'containers' && a.format === 'xlsx' && a.row_count === 1 && J(keys) === J(['container_no', 'return_status'])
        && a.filters.container_no === '7654320' && J(a.filters.return_status) === J(['pending', 'evidence_submitted', 'disputed'])
        && v.files.map(f => f[0]).join() === 'blob,download' && v.files[1][1] === 'containers_register.xlsx'
        && v.files[0][1].sheets[0].rows.length === 1 && v.files[0][1].sheets[0].rows[0].container_no === 'TSTU 7654320' && v.files[0][1].sheets[0].rtl === true) || J({ audit, files: v.files.map(f => f[0]) });
    });
    check('export columns: container / client / transaction / B/L / last free day (date) / place / status / next step + date', () => {
      const cols = v.files[0][1].sheets[0].columns.map(c => c.key + ':' + c.type);
      return (['container_no:text', 'client:text', 'ref:text', 'bl_number:text', 'free_until:date', 'place:text', 'return_status:text', 'next:text', 'next_date:date'].every(c => cols.includes(c))) || J(cols);
    });
  }
  {
    const v = await show({ rows: liveRows(), auditErr: true });
    v.root.querySelector('.ops-creg-export').click(); await settle(10);
    check('a refused audit → no file, a message', () => (v.files.length === 0 && txt(v.root.querySelector('.ops-creg-exmsg')) === AR.creg_export_audit_failed) || J(v.files.length));
  }
  {
    const v = await show({ rows: liveRows() }, { noExport: true });
    check('export button disabled when the audit call is missing', () => v.root.querySelector('.ops-creg-export').disabled === true || 'enabled');
  }
  {
    const v = await show({ rows: liveRows() }, { fin: true, branches: [{ id: 'b1', name_ar: 'جدة' }, { id: 'b2', name_ar: 'الدمام' }] });
    const trs = v.root.querySelectorAll('table tbody tr');
    check('finance reader: the demurrage cases are read and the detention «free until» shows as the last free day', () => {
      const td = trs[2].querySelectorAll('td')[4];
      return (v.rc.some(x => x[0] === 'dem') && txt(td).includes(dayAt(5)) && txt(td).includes('خلال 5 يوم')) || txt(td);
    });
    check('two branches: a branch column and a branch filter; picking a branch filters on the client side', () => {
      const sel = v.root.querySelector('select[name="branch"]');
      if (!sel || v.root.querySelectorAll('table thead th').length !== 9) return 'no branch ui';
      sel.value = 'b2'; sel.dispatch('change');
      const ids = v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join();
      return (ids === 'f1' && txt(v.root.querySelector('table tbody tr')).includes('الدمام')) || ids;
    });
    check('the branch filter reaches «قائمة اليوم» and the KPI tiles (b2: nothing overdue, no deadline 0, open 1)', () => {
      const today = v.root.querySelector('.ops-creg-today');
      const k = v.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')) + '=' + txt(n.querySelector('.stat-value')));
      const items = today ? today.querySelectorAll('.ops-creg-item').map(n => n.getAttribute('data-id')) : ['?'];
      return (items.length === 0 && k[0] === AR.creg_kpi_open + '=1' && k.includes(AR.creg_kpi_overdue + '=0') && k.includes(AR.creg_kpi_no_deadline + '=0')) || J({ items, k });
    });
  }
  {
    const v = await show({ rows: liveRows(), rulesErr: true, rxErr: true });
    check('side reads failing (rules / extension requests) do not break the screen: table shown, a warning, no «due soon» tile', () =>
      (v.root.querySelectorAll('table tbody tr').length === 3 && txt(v.root).includes(AR.creg_side_failed)
        && !v.root.querySelectorAll('.ops-kpi').some(n => /تستحق خلال/.test(txt(n)))) || txt(v.root).slice(0, 300));
  }
  {
    const v = await show({ rows: [], regErr: 'NETWORK' });
    const b = v.root.querySelectorAll('button').filter(x => txt(x) === AR.retry)[0];
    const n = v.rc.filter(x => x[0] === 'reg').length;
    if (b) { b.click(); await settle(20); }
    check('main read error → error state with a retry button; retry reads again', () =>
      (!!b && v.rc.filter(x => x[0] === 'reg').length === n + 1 && !v.root.querySelector('table') && !!v.root.querySelectorAll('button').filter(x => txt(x) === AR.retry)[0]) || txt(v.root).slice(0, 200));
  }
  {
    const v = await show({ rows: liveRows().concat([ctr('done', { container_no: 'DONU1234567', return_status: 'returned_verified', returned_at: dayAt(-1) + 'T00:00:00' })]) });
    const sel = v.root.querySelector('select[name="status"]');
    sel.value = 'closed'; sel.dispatch('change'); await settle(20);
    check('status «closed» reads the closed containers again: no today\'s list, the done step', () => {
      const last = v.rc.filter(x => x[0] === 'reg').pop();
      return (last[1].status === 'closed' && !v.root.querySelector('.ops-creg-today') && v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join() === 'done'
        && txt(v.root.querySelector('table tbody tr')).includes(AR.creg_next_done)) || J(last);
    });
  }
  {
    const v = await show({ rows: liveRows(), truncated: true, total: 2500 });
    check('more than the cap: a banner says how many rows were read (not a server total that counts LCL too)', () =>
      (txt(v.root).includes('قُرئت أول 5 حاوية فقط') && !txt(v.root).includes('2500')) || txt(v.root).slice(0, 200));
  }
  {
    const v = await show({ rows: liveRows(), rx: [{ status: 'sent', container_ids: ['f1'], sent_at: dayAt(-1) + 'T09:00:00' }], rxTotal: 350 });
    check('side read cut short (extension requests total > read): a warning says some may be missing', () =>
      (txt(v.root).includes(AR.creg_side_cut) && !txt(v.root).includes(AR.creg_side_failed)) || txt(v.root).slice(0, 300));
  }

  section('phase 2: the server reader (last free day for all staff, conflict, original deadline, export)');
  {
    const P2 = liveRows();
    P2[0].free_time = { plan_lfd: dayAt(-6), computed_lfd: dayAt(-6), agent_lfd: dayAt(-4), agent_confirm_kind: 'verbal', lfd_conflict: true, original_lfd: dayAt(-6), updated_at: dayAt(-1) + 'T08:00:00' };
    P2[0].extensions = [{ request_id: 'rq1', type: 'free', from: dayAt(-4), to: dayAt(3) }];
    P2[2].free_time = { plan_lfd: dayAt(5), computed_lfd: dayAt(5), agent_lfd: dayAt(5), agent_confirm_kind: 'written', lfd_conflict: false, original_lfd: dayAt(5) };
    const v = await show({ rows: P2 }, { server: true });
    const trs = v.root.querySelectorAll('table tbody tr');
    const byId = id => trs.filter(r => r.getAttribute('data-id') === id)[0];
    check('the server reader is used (status + limit), not the phase-1 read; non-finance staff never read the demurrage cases', () =>
      (v.rc.some(x => x[0] === 'sreg' && x[1].status === 'open' && x[1].limit === 2000) && !v.rc.some(x => x[0] === 'reg') && !v.rc.some(x => x[0] === 'dem')) || J(v.rc.map(x => x[0])));
    check('non-finance staff SEE the last free day (plan date); no amount anywhere on the page', () => {
      const td = byId('f1').querySelectorAll('td')[4];
      return (txt(td).includes(dayAt(5)) && txt(td).includes('خلال 5 يوم') && !/SAR|ر\.س/.test(txt(v.root))) || txt(td);
    });
    check('a conflict (or a not-written agent date) is yellow with both dates in words; the original deadline next to the extension (type + period)', () => {
      const td = byId('o1').querySelectorAll('td')[4];
      const pill = td.querySelector('.ops-creg-lfd.is-warning');
      return (!!pill && txt(td).includes(AR.creg_lfd_conflict) && txt(td).includes(dayAt(-4)) && txt(td).includes(AR.creg_lfd_kind_verbal)
        && txt(td).includes(AR.creg_lfd_original.replace('{d}', dayAt(-6))) && txt(td).includes(AR.creg_lfd_ext_free) && txt(td).includes(dayAt(3))) || txt(td);
    });
    check('a container without a plan date says «غير معروف» (never «finance only»)', () => {
      const td = byId('n1').querySelectorAll('td')[4];
      return (txt(td) === AR.creg_lfd_unknown && td.querySelector('[title]').getAttribute('title') === AR.creg_lfd_unknown_tip) || txt(td);
    });
    check('two more tiles: «يحتاج تأكيدًا» = 1 and «غير معروف» = 1; a click filters', () => {
      const k = v.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')) + '=' + txt(n.querySelector('.stat-value')));
      if (!(k.includes(AR.creg_kpi_lfd_conflict + '=1') && k.includes(AR.creg_kpi_no_lfd + '=1'))) return J(k);
      v.root.querySelectorAll('.ops-kpi').filter(n => txt(n.querySelector('.stat-label')) === AR.creg_kpi_lfd_conflict)[0].click();
      const ids = v.root.querySelectorAll('table tbody tr').map(r => r.getAttribute('data-id')).join();
      return ids === 'o1' || ids;
    });
    v.root.querySelectorAll('.ops-kpi').filter(n => txt(n.querySelector('.stat-label')) === AR.creg_kpi_lfd_conflict)[0].click();
    v.root.querySelector('.ops-creg-export').click(); await settle(10);
    const audit = v.rc.filter(x => x[0] === 'audit');
    check('export with the server reader: report containers_register, its own keys only (status / tile / q / branch_id), then the file with the original deadline + status columns', () => {
      const a = audit[0] && audit[0][1];
      const cols = v.files.length ? v.files[0][1].sheets[0].columns.map(c => c.key) : [];
      return (a && a.report === 'containers_register' && J(Object.keys(a.filters).sort()) === J(['status']) && a.filters.status === 'open'
        && cols.includes('lfd_original') && cols.includes('lfd_check') && v.files.map(f => f[0]).join() === 'blob,download') || J({ a, cols });
    });
  }
  {
    const P2 = liveRows();
    // a container out of the port, last touched 5 hours ago, NOT in the empty_return stage: stale only with the own setting
    P2[1].updated_at = new Date(Date.now() - 5 * 3600000).toISOString();
    P2[1].transactions.status_changed_at = new Date(Date.now() - 5 * 3600000).toISOString();
    [0, 2].forEach(i => { P2[i].updated_at = new Date().toISOString(); P2[i].transactions.status_changed_at = new Date().toISOString(); });
    const a = await show({ rows: P2, staleHours: 4, staleSource: 'setting' }, { server: true });
    const b = await show({ rows: P2, staleHours: 48, staleSource: 'aging' }, { server: true });
    check('«لم تُحدَّث» follows the register\'s own hours (stale_source setting, every container out of the port); else the aging rule as phase 1', () => {
      const ka = a.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')) + '=' + txt(n.querySelector('.stat-value')));
      const kb = b.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')) + '=' + txt(n.querySelector('.stat-value')));
      return (ka.includes(AR.creg_kpi_stale + '=1') && kb.includes(AR.creg_kpi_stale + '=0')) || J({ ka, kb });
    });
  }
  {
    const v = await show({ rows: liveRows(), sregFallback: true }, { server: true });
    check('migration not applied yet (source fallback): the phase-1 behaviour — no lfd tiles, finance-only hint, export report containers', () => {
      const k = v.root.querySelectorAll('.ops-kpi').map(n => txt(n.querySelector('.stat-label')));
      const td = v.root.querySelectorAll('table tbody tr')[2].querySelectorAll('td')[4];
      return (!k.includes(AR.creg_kpi_lfd_conflict) && !k.includes(AR.creg_kpi_no_lfd) && td.querySelector('[title]').getAttribute('title') === AR.creg_free_fin_only) || J(k);
    });
  }
  check('supa.js: containersRegister calls the RPC and falls back to the phase-1 read only when the RPC is missing (rpcMissing)', () => {
    const i = SUPA.indexOf('function containersRegister('), body = SUPA.slice(i, SUPA.indexOf('\n  }\n', i));
    return (i > 0 && /rpc\('containers_register'/.test(body) && /rpcMissing\(r\.error\)/.test(body) && /listContainersRegister\(/.test(body)
      && /source: 'fallback'/.test(body) && /containersRegister: containersRegister/.test(SUPA)) || 'wrapper';
  });

  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
