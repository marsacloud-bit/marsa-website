#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 4 UI tests: the responsible person + backup, SOC, the planned pickup, «في طريق الرد», the custody card
  of a temporary yard and the next action in the transaction screen (assets/js/ops/tx-return.js); the register's b1 / b3 / b4
  parts, the new tiles, «سجّل الإجراء التالي», the shift handover and the temporary yards + daily count panels
  (assets/js/ops/containers-register.js); the escalation hours in «قواعد الحاويات» (container-rules.js); the register alerts
  never closed by hand (alerts.js). Pure Node, no database, no network (vm + supabase/tests/lib/fake-dom.js + the real
  MarsaOps.ui kit). Every number and name is invented.

  usage:  NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/creg-custody-ui-tests.js [/path/to/marsa-website] [--quiet]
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

const RULES = rd('assets/js/ops/container-rules.js'), REG = rd('assets/js/ops/containers-register.js'), ALERTS = rd('assets/js/ops/alerts.js');
const OPSD = rd('assets/i18n/ops.js'), TXR = rd('assets/js/ops/tx-return.js'), TXA = rd('assets/js/ops/tx-appt.js'), APPTD = rd('assets/i18n/appt.js');
const SUPA = rd('assets/js/supa.js'), SW = rd('sw.js'), ADMIN = rd('assets/js/admin.js'), I18NJS = rd('assets/js/i18n.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/* ------------------------------------------------------------ static */
section('static: ES5, safe DOM, nothing sent, wiring');
[['tx-return.js', TXR], ['container-rules.js', RULES], ['containers-register.js', REG]].forEach(([n, src]) => {
  check(n + ': ES5 only, no innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
    const s = strip(src);
    return (!/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s)) || 'not ES5 / uses HTML';
  });
});
check('containers-register.js + tx-return.js: no send path (no fetch / XMLHttpRequest / smtp / send RPC) and no stage move', () => {
  const s = strip(REG) + strip(TXR);
  return (!/\bfetch\(|XMLHttpRequest|smtp|sendMsg|send_message|sendEmail|setOperationalStatus|set_operational_status|moveStage/i.test(s)) || 'send / stage path';
});
check('containers-register.js: no Arabic text in the code', () => !/[\u0600-\u06FF]/.test(strip(REG)) || 'arabic');
check('supa.js: the phase-4 wrappers exist and are exported; MRS_NEXT_ACTION_REQUIRED has a message in supa.js and in ar + en i18n.js', () => {
  const names = ['setContainerOwners', 'setContainerSoc', 'setEmptyPickup', 'setContainerRoute', 'tempYardIn', 'setCustodyPlan', 'confirmDriverLeft', 'tempYardOut',
    'listContainerOps', 'listTempYardCustody', 'tempYardReconPrepare', 'tempYardReconConfirm', 'listTempYardRecon', 'startShiftHandover', 'confirmHandoverItem',
    'listShiftHandovers', 'recordNextAction'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SUPA) || !new RegExp(n + ': ' + n).test(SUPA));
  return (miss.length === 0 && /MRS_NEXT_ACTION_REQUIRED: '/.test(SUPA) && (I18NJS.match(/\n\s+MRS_NEXT_ACTION_REQUIRED: '/g) || []).length === 2) || miss;
});
check('admin.js loadLabels reads temp_yard_reason + creg_route_state (value lists are settings)', () =>
  ['temp_yard_reason', 'creg_route_state'].every(d => new RegExp("function loadLabels\\(\\) \\{[\\s\\S]{0,1600}'" + d + "'").test(ADMIN)) || 'labels');
check('sw.js: VERSION bumped past 2026-12-13.5 with a comment that starts "owner: "', () => {
  const m = /var VERSION = '([^']+)';\s+\/\/ (.*)/.exec(SW);
  return (!!m && m[1] > '2026-12-13.5' && /^owner: /.test(m[2])) || J(m && m[1]);
});
check('alerts.js: the creg_* kinds lead to the empty-return section and never show «حلّ» (only the next-action hint)', () =>
  (/needsNextAction\(a\)\) acts\.appendChild\(U\.el\('span'/.test(ALERTS) && /else if \(writer && a\.status !== 'resolved'\) acts\.appendChild\(U\.btn\(U\.t\('al_resolve'\)/.test(ALERTS)
    && /creg_escalation: \['empty_return', 'al_go_next_action'\]/.test(ALERTS)) || 'alerts');

/* ------------------------------------------------------------ dictionaries */
section('dictionaries');
const dicts = { ar: {}, en: {} };
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts.ar[key] != null ? dicts.ar[key] : key; if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return 'ar'; },
  fmtDate(d) { return d.toISOString().slice(0, 10); }
};
{
  const c = { window: { MarsaI18n: I18N } }; c.window.window = c.window; vm.createContext(c);
  vm.runInContext(APPTD, c); vm.runInContext(OPSD, c);
}
const D = (() => { const c = { window: {} }; c.window.window = c.window; vm.runInNewContext(OPSD, c); return c.window.MarsaOpsDict; })();
const vs = s => (String(s).match(/\{[a-z_]+\}/g) || []).sort().join();
const APPT_RE = /^appt\.(cu_|ty_|na_|cl_creg_route_state_|cl_temp_yard_reason_|cl_creg_action_next_action$|cl_creg_action_handover$)/;
check('appt cu_ / ty_ / na_ / cl_* keys: ar = en, no empty value, same {vars}; every literal T(\'…\') of the new block exists', () => {
  const ak = Object.keys(dicts.ar).filter(k => APPT_RE.test(k)).sort(), ek = Object.keys(dicts.en).filter(k => APPT_RE.test(k)).sort();
  const bad = ak.filter(k => dicts.en[k] == null || !String(dicts.ar[k]).trim() || vs(dicts.ar[k]) !== vs(dicts.en[k]));
  const miss = []; const re = /\bT\('((?:cu|ty|na)_[a-z_]+)'/g; let m;
  while ((m = re.exec(TXR))) if (dicts.ar['appt.' + m[1]] == null) miss.push(m[1]);
  // the error keys come back from the pure payloads (T(key))
  ['cu_e_owner', 'cu_e_backup', 'cu_e_same', 'cu_e_soc_note', 'cu_e_time', 'ty_e_yard', 'ty_e_in', 'ty_e_reason', 'ty_e_receiver', 'ty_e_plan_at', 'ty_e_final',
    'ty_e_out', 'ty_e_out_before', 'na_e_ctrs', 'na_e_what', 'na_e_owner', 'na_e_due', 'na_e_due_past'].forEach(k => { if (dicts.ar['appt.' + k] == null) miss.push(k); });
  return (ak.length > 70 && J(ak) === J(ek) && bad.length === 0 && miss.length === 0) || J({ ar: ak.length, en: ek.length, bad, miss });
});
check('ops: every t(\'creg_…\') / al_* / crul_* key used by the register, alerts and rules exists in ar + en with the same {vars}', () => {
  const need = new Set(); const re = /\bt\('((?:creg|al|crul)_[a-z_]+)'/g; let m;
  [REG, RULES].forEach(src => { while ((m = re.exec(src))) if (!/_$/.test(m[1])) need.add(m[1]); });
  ['al_go_next_action', 'al_go_owner', 'al_next_action_hint', 'crul_bad_escalation'].forEach(k => need.add(k));
  ['impossible', 'miss_driver', 'temp_yard', 'on_way', 'no_owner'].forEach(k => need.add('creg_kpi_' + k));
  ['creg_escalation', 'creg_impossible', 'creg_no_owner', 'creg_stale'].forEach(k => need.add('alert_kind_' + k));
  const miss = [...need].filter(k => D.ar[k] == null || D.en[k] == null || vs(D.ar[k]) !== vs(D.en[k]));
  return miss.length === 0 || J(miss);
});
check('digits 0-9 only and no platform name in the new strings', () => {
  const all = Object.keys(dicts.ar).filter(k => APPT_RE.test(k)).map(k => dicts.ar[k] + dicts.en[k])
    .concat(Object.keys(D.ar).filter(k => /^creg_(na|hand|yards|recon|owner|custody|on_way|why_(miss|temp|no_owner)|kpi_(impossible|miss|temp|on_way|no_owner))|^alert_kind_creg_/.test(k)).map(k => D.ar[k] + D.en[k]));
  const bad = all.filter(s => /[\u0660-\u0669\u06F0-\u06F9]/.test(s) || /مرسى|مرساة|MARSA/i.test(s));
  return (all.length > 60 && bad.length === 0) || bad;
});

/* ------------------------------------------------------------ helpers */
const tick = () => new Promise(r => setTimeout(r, 0));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }
const ok = d => Promise.resolve({ data: d, error: null });
const txt = n => (n && n.textContent) || '';
const A = k => dicts.ar['appt.' + k];

function opsEl(document) {
  return (tag, attrs, kids) => {
    const n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(k => { const v = attrs[k]; if (v == null || v === false) return; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = String(v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); });
    [].concat(kids == null ? [] : kids).forEach(function add(c) { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  };
}
function txContext() {
  const { document } = makeDom();
  const w2 = { MarsaI18n: I18N, document, open: () => null, navigator: { clipboard: { writeText: () => Promise.resolve() } } };
  const c2 = { window: w2, document, navigator: w2.navigator, FileReader: function () {}, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN,
    Promise, setTimeout, clearTimeout, encodeURIComponent };
  w2.window = w2; vm.createContext(c2);
  vm.runInContext(APPTD, c2); vm.runInContext(TXA, c2); vm.runInContext(TXR, c2);
  return { document, w2 };
}
const TR = txContext().w2.MarsaOps.txReturn.pure;

/* ------------------------------------------------------------ pure: tx-return */
section('pure: tx-return.js payloads');
check('ownersPayload: both people required, never the same person', () =>
  (J(TR.ownersPayload({ owner: 'u1', backup: 'u2' })) === J({ owner_user_id: 'u1', backup_user_id: 'u2' }) && TR.ownersPayload({ backup: 'u2' }).error === 'cu_e_owner'
    && TR.ownersPayload({ owner: 'u1' }).error === 'cu_e_backup' && TR.ownersPayload({ owner: 'u1', backup: 'u1' }).error === 'cu_e_same') || 'owners');
check('socPayload: the note is required both ways', () =>
  (J(TR.socPayload({ on: true, note: ' حسب البوليصة ' })) === J({ shipper_owned: true, note: 'حسب البوليصة' }) && TR.socPayload({ on: false, note: ' ' }).error === 'cu_e_soc_note'
    && TR.socPayload({ on: false, note: 'خطأ' }).shipper_owned === false) || 'soc');
check('pickupPayload: Riyadh time → +03:00; empty clears; a date without a time refused', () =>
  (J(TR.pickupPayload({ at: '2026-12-20T08:30', note: 'صباحًا' })) === J({ empty_pickup_at: '2026-12-20T08:30:00+03:00', note: 'صباحًا' })
    && J(TR.pickupPayload({ at: '' })) === J({ empty_pickup_at: null }) && TR.pickupPayload({ at: '2026-12-20' }).error === 'cu_e_time') || 'pickup');
check('tyInPayload: yard + time in + reason + receiver (2+ letters); position / receipt / photos / note optional', () => {
  const g = { yardId: 'y1', inAt: '2026-12-10T22:15', reason: 'return_yard_full', receiver: 'حارس تجريبي' };
  const e = o => TR.tyInPayload(Object.assign({}, g, o)).error;
  const a = TR.tyInPayload(Object.assign({}, g, { position: ' A-12 ', receiptId: 'd1', photoIds: ['d2', ''] }));
  return (J(a) === J({ yard_party_id: 'y1', in_at: '2026-12-10T22:15:00+03:00', reason: 'return_yard_full', receiver_name: 'حارس تجريبي', position: 'A-12', receipt_document_id: 'd1', photo_document_ids: ['d2'] })
    && e({ yardId: '' }) === 'ty_e_yard' && e({ inAt: '' }) === 'ty_e_in' && e({ reason: '' }) === 'ty_e_reason' && e({ receiver: 'x' }) === 'ty_e_receiver') || J(a);
});
check('tyPlanPayload: who + backup (different) + when + the final place (yard or written)', () => {
  const g = { owner: 'u1', backup: 'u2', at: '2026-12-11T06:00', finalYardId: 'y2' };
  const e = o => TR.tyPlanPayload(Object.assign({}, g, o)).error;
  return (J(TR.tyPlanPayload(g)) === J({ pickup_owner_user_id: 'u1', pickup_backup_user_id: 'u2', planned_pickup_at: '2026-12-11T06:00:00+03:00', final_yard_party_id: 'y2' })
    && e({ owner: '' }) === 'cu_e_owner' && e({ backup: 'u1' }) === 'cu_e_same' && e({ at: '' }) === 'ty_e_plan_at' && e({ finalYardId: '' }) === 'ty_e_final'
    && TR.tyPlanPayload(Object.assign({}, g, { finalYardId: '', finalLocation: 'ساحة الإرجاع' })).final_location === 'ساحة الإرجاع') || 'plan';
});
check('tyOutPayload: the time out required and not before the time in', () =>
  (J(TR.tyOutPayload({ outAt: '2026-12-11T07:00' }, { in_at: '2026-12-10T19:15:00Z' })) === J({ out_at: '2026-12-11T07:00:00+03:00' })
    && TR.tyOutPayload({ outAt: '' }).error === 'ty_e_out' && TR.tyOutPayload({ outAt: '2026-12-10T21:00' }, { in_at: '2026-12-10T19:15:00Z' }).error === 'ty_e_out_before') || 'out');
check('naPayload: containers + what + who + when (not past)', () => {
  const now = Date.parse('2026-12-13T09:00:00Z');
  const g = { ids: ['c1', 'c2'], what: ' طلب تمديد من الوكيل ', owner: 'u2', due: '2026-12-13T18:00' };
  const e = o => TR.naPayload(Object.assign({}, g, o), now).error;
  return (J(TR.naPayload(g, now)) === J({ container_ids: ['c1', 'c2'], next_action: 'طلب تمديد من الوكيل', owner_user_id: 'u2', due_at: '2026-12-13T18:00:00+03:00' })
    && e({ ids: [] }) === 'na_e_ctrs' && e({ what: '' }) === 'na_e_what' && e({ owner: '' }) === 'na_e_owner' && e({ due: '' }) === 'na_e_due'
    && e({ due: '2026-12-13T10:00' }) === 'na_e_due_past') || 'na';
});
check('the fallback code lists (the truth is status_labels)', () => (TR.TY_REASONS.length === 5 && J(TR.ROUTE_STATES) === J(['with_client', 'temp_yard', 'on_way_to_return', 'returned'])) || 'codes');

/* ------------------------------------------------------------ DOM: the transaction block */
const TX = { id: 'tx1', ref: 'MRS-2026-000099', branch_id: 'b', operational_status: 'empty_return' };
const DOCS = [{ id: 'd1', original_name: 'receipt.pdf', kind: 'other' }, { id: 'd2', original_name: 'photo.png', kind: 'other' }];
function coData(o) {
  return Object.assign({ can_write: true, staff: [{ user_id: 'u1', full_name: 'موظف تجريبي 1' }, { user_id: 'u2', full_name: 'موظف تجريبي 2' }], containers: [
    { id: 'c1', container_no: 'TSTU1234568', return_status: 'pending', returned: false, route_state: 'temp_yard',
      ops: { owner_user_id: 'u1', owner_name: 'موظف تجريبي 1', backup_user_id: 'u2', backup_name: 'موظف تجريبي 2', shipper_owned: false },
      custody: { id: 'k1', yard_name: 'ساحة تجريبية مؤقتة', reason: 'return_yard_full', receiver_name: 'حارس تجريبي', in_at: '2026-12-10T19:15:00Z', position: 'A-12',
        plan_complete: false, driver_left_at: null },
      stays: [{ id: 'k1', open: true }], next_action: null },
    { id: 'c2', container_no: 'TSTU7654320', return_status: 'pending', returned: false, route_state: null, ops: null, custody: null, stays: [],
      next_action: { next_action: 'الاتصال بالعميل', owner_name: 'موظف تجريبي 2', due_at: '2026-12-14T09:00:00Z' } },
    { id: 'c3', container_no: 'TSTU1111110', return_status: 'returned_verified', returned: true, route_state: 'returned', ops: null, custody: null, stays: [], next_action: null }
  ] }, o || {});
}
function txApi(document, st) {
  const rc = [];
  const A2 = {
    listEmptyReturnProofs: () => ok({ proofs: [], readiness: {} }),
    listContainers: () => ok([{ id: 'c1', container_no: 'TSTU1234568', return_status: 'pending' }]),
    listDocuments: () => ok(DOCS), aiAccess: () => ok({ can_use: false }), listReturnExtensions: () => ok({ items: [], total: 0 }),
    listContainerOps: id => { rc.push(['list', id]); return ok(st.data); },
    listParties: f => { rc.push(['parties', f.kind]); return ok([{ id: 'y1', name_ar: 'ساحة تجريبية مؤقتة' }, { id: 'y2', name_ar: 'ساحة تجريبية للإرجاع' }]); },
    setContainerOwners: (id, p) => { rc.push(['owners', id, p]); return ok({}); },
    setContainerSoc: (id, p) => { rc.push(['soc', id, p]); return ok({}); },
    setEmptyPickup: (id, p) => { rc.push(['pickup', id, p]); return ok({}); },
    setContainerRoute: (id, p) => { rc.push(['route', id, p]); return ok({}); },
    tempYardIn: (id, p, k) => { rc.push(['in', id, p]); return ok({}); },
    setCustodyPlan: (id, p) => { rc.push(['plan', id, p]); return ok({}); },
    confirmDriverLeft: (id, p) => { rc.push(['left', id, p]); return ok({}); },
    tempYardOut: (id, p) => { rc.push(['out', id, p]); return ok({}); },
    recordNextAction: (p, k) => { rc.push(['na', JSON.parse(J(p))]); return ok({}); }
  };
  if (st.noRpc) delete A2.listContainerOps;
  const api = { el: opsEl(document), can: () => st.can !== false, cancelled: false, orgId: 'org', fmtDate: v => String(v), errText: e => e.code, isEn: () => false,
    label: (d, c) => c, MarsaApi: A2, toast: () => {}, confirm: () => Promise.resolve(true), refresh: () => {}, newIdemKey: () => 'k' };
  return { api, rc };
}
async function showTx(st) {
  const ctx = txContext();
  const sec2 = ctx.w2.MarsaOps.txSections.filter(x => x.id === 'empty_return')[0];
  const a = txApi(ctx.document, st);
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  await sec2.render(root, TX, a.api); await settle(20);
  return Object.assign({ ctx, root }, a);
}
const btn = (scope, sel) => scope.querySelectorAll('button').filter(b => sel(b))[0];
const WRITES = ['owners', 'soc', 'pickup', 'route', 'in', 'plan', 'left', 'out', 'na'];

/* ------------------------------------------------------------ register helpers */
function opsContext() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const w = { MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, addEventListener() {}, removeEventListener() {}, innerWidth: 1366 };
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; } };
  vm.createContext(c);
  vm.runInContext(OPSD, c); vm.runInContext(ALERTS, c); vm.runInContext(RULES, c); vm.runInContext(REG, c);
  return { document, w };
}
const OC = opsContext();
const RG = OC.w.MarsaOps.views.containers_register._pure, RP = OC.w.MarsaOps.views.container_rules._pure;
const TODAY = '2026-12-13';
function rrow(id, o) {
  return Object.assign({ id, container_no: 'TSTU' + id, return_status: 'pending', operational_state: 'gated_out', gate_out_at: '2026-12-01T08:00:00', return_deadline: '2026-12-20',
    updated_at: '2026-12-13T08:00:00Z', transaction_id: 'tx-' + id,
    transactions: { id: 'tx-' + id, ref: 'MRS-2026-0000' + id, branch_id: 'b1', mode: 'sea', cargo_unit_type: 'container', operational_status: 'empty_return', status_changed_at: '2026-12-13T08:00:00Z',
      clients: { name_ar: 'تجريبي — عميل' } },
    flags: {}, ops: null, custody: null, next_action: null }, o || {});
}

(async function main() {
  section('DOM: the custody block in the transaction screen');
  {
    const v = await showTx({ data: coData(), noRpc: true });
    check('without the RPC (migration not applied): no block, the rest of the section works', () =>
      (!v.root.querySelector('#tx-custody') && !!v.root.querySelector('.appt-er-ctrs')) || 'block shown');
  }
  {
    const v = await showTx({ data: coData() });
    const it = v.root.querySelector('#tx-custody [data-ctr="c1"]'), it2 = v.root.querySelector('#tx-custody [data-ctr="c2"]'), it3 = v.root.querySelector('#tx-custody [data-ctr="c3"]');
    check('render writes nothing; c1: the route, the responsible person + backup, the yard card, «no plan» warning; c2: «no responsible», the last next action', () =>
      (!v.rc.some(x => WRITES.includes(x[0])) && !!it && txt(it).includes(A('cl_creg_route_state_temp_yard')) && txt(it).includes('المسؤول: موظف تجريبي 1 — البديل: موظف تجريبي 2')
        && txt(it).includes('ساحة تجريبية مؤقتة') && txt(it).includes(A('cl_temp_yard_reason_return_yard_full')) && txt(it).includes(A('ty_plan_missing'))
        && txt(it2).includes(A('cu_no_owner')) && txt(it2).includes('الاتصال بالعميل')) || txt(it) + ' | ' + txt(it2));
    check('buttons: an open stay offers «خطة السحب» + «غادر السائق» (not «خروج» yet, not a 2nd «إدخال»); no stay offers «إدخال» + «في طريق الرد»; a returned container none', () =>
      (!!btn(it, b => b.getAttribute('data-co') === 'plan') && !!btn(it, b => b.getAttribute('data-co') === 'left') && !btn(it, b => b.getAttribute('data-co') === 'out')
        && !btn(it, b => b.getAttribute('data-co') === 'in') && !!btn(it2, b => b.getAttribute('data-co') === 'in') && !!btn(it2, b => b.getAttribute('data-co') === 'route_on')
        && !!btn(it2, b => b.getAttribute('data-co') === 'na') && !it3.querySelector('button')) || 'buttons');
    // the driver cannot leave before the plan: the form says so and has no save
    btn(it, b => b.getAttribute('data-co') === 'left').click(); await settle(5);
    let f = v.root.querySelector('#tx-custody [data-ctr="c1"] [data-form="co-left"]');
    check('«غادر السائق» before a complete plan: the warning, no save button, nothing sent', () =>
      (!!f && txt(f).includes(A('ty_plan_missing')) && !btn(f, b => txt(b) === A('lt_save')) && !v.rc.some(x => x[0] === 'left')) || txt(f));
    // owners on c2
    btn(v.root.querySelector('#tx-custody [data-ctr="c2"]'), b => b.getAttribute('data-co') === 'owners').click(); await settle(5);
    f = v.root.querySelector('#tx-custody [data-ctr="c2"] [data-form="co-owners"]');
    f.querySelector('#appt-co-own-c2').value = 'u2'; f.querySelector('#appt-co-bk-c2').value = 'u2';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(5);
    const same = txt(v.root.querySelector('#tx-custody [data-ctr="c2"]')).includes(A('cu_e_same')) && !v.rc.some(x => x[0] === 'owners');
    f = v.root.querySelector('#tx-custody [data-ctr="c2"] [data-form="co-owners"]');
    f.querySelector('#appt-co-own-c2').value = 'u2'; f.querySelector('#appt-co-bk-c2').value = 'u1';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«المسؤول والبديل»: the same person refused in place (nothing sent), then setContainerOwners(c2, {u2, u1})', () =>
      (same && J(v.rc.filter(x => x[0] === 'owners')[0]) === J(['owners', 'c2', { owner_user_id: 'u2', backup_user_id: 'u1' }])) || J(v.rc));
  }
  {
    const v = await showTx({ data: coData() });
    btn(v.root.querySelector('#tx-custody [data-ctr="c2"]'), b => b.getAttribute('data-co') === 'in').click(); await settle(10);
    const f = v.root.querySelector('#tx-custody [data-ctr="c2"] [data-form="co-in"]');
    f.querySelector('#appt-ty-yard-c2').value = 'y1';
    f.querySelector('#appt-ty-in-c2').value = '2026-12-12T23:40';
    f.querySelector('#appt-ty-reason-c2').value = 'no_driver';
    f.querySelector('#appt-ty-rc-c2').value = 'حارس تجريبي';
    f.querySelector('#appt-ty-ph-c2-d2').checked = true;
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«إدخال ساحة مؤقتة» → tempYardIn(c2, yard, +03:00, reason, receiver, photo ids) with an idempotency key', () =>
      J(v.rc.filter(x => x[0] === 'in')[0]) === J(['in', 'c2', { yard_party_id: 'y1', in_at: '2026-12-12T23:40:00+03:00', reason: 'no_driver', receiver_name: 'حارس تجريبي', photo_document_ids: ['d2'] }]) || J(v.rc));
  }
  {
    const v = await showTx({ data: coData() });
    btn(v.root.querySelector('#tx-custody [data-ctr="c1"]'), b => b.getAttribute('data-co') === 'plan').click(); await settle(10);
    const f = v.root.querySelector('#tx-custody [data-ctr="c1"] [data-form="co-plan"]');
    f.querySelector('#appt-ty-pat-c1').value = '2026-12-14T06:00';
    f.querySelector('#appt-ty-fy-c1').value = 'y2';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«خطة السحب» prefilled with the responsible person + backup → setCustodyPlan(k1, …)', () =>
      J(v.rc.filter(x => x[0] === 'plan')[0]) === J(['plan', 'k1', { pickup_owner_user_id: 'u1', pickup_backup_user_id: 'u2', planned_pickup_at: '2026-12-14T06:00:00+03:00', final_yard_party_id: 'y2' }]) || J(v.rc));
  }
  {
    const d = coData(); d.containers[0].custody.plan_complete = true; d.containers[0].custody.driver_left_at = '2026-12-10T19:30:00Z';
    const v = await showTx({ data: d });
    const it = v.root.querySelector('#tx-custody [data-ctr="c1"]');
    btn(it, b => b.getAttribute('data-co') === 'out').click(); await settle(5);
    const f = v.root.querySelector('#tx-custody [data-ctr="c1"] [data-form="co-out"]');
    f.querySelector('#appt-ty-out-c1').value = '2026-12-12T08:00';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('after the driver left: «خروج من الساحة» (no second «غادر السائق») → tempYardOut(k1, +03:00)', () =>
      (!btn(it, b => b.getAttribute('data-co') === 'left') && J(v.rc.filter(x => x[0] === 'out')[0]) === J(['out', 'k1', { out_at: '2026-12-12T08:00:00+03:00' }])) || J(v.rc));
  }
  {
    const v = await showTx({ data: coData() });
    btn(v.root.querySelector('#tx-custody [data-ctr="c2"]'), b => b.getAttribute('data-co') === 'na').click(); await settle(5);
    const f = v.root.querySelector('#tx-custody [data-ctr="c2"] [data-form="co-na"]');
    f.querySelector('#appt-na-c2-what').value = 'طلب موعد إرجاع';
    f.querySelector('#appt-na-c2-who').value = 'u2';
    f.querySelector('#appt-na-c2-due').value = '2099-01-01T10:00';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«سجّل الإجراء التالي» → recordNextAction({container_ids [c2], what, who, when +03:00})', () =>
      J(v.rc.filter(x => x[0] === 'na')[0]) === J(['na', { container_ids: ['c2'], next_action: 'طلب موعد إرجاع', owner_user_id: 'u2', due_at: '2099-01-01T10:00:00+03:00' }]) || J(v.rc));
  }
  {
    const v = await showTx({ data: coData({ can_write: false }) });
    check('read-only (no write right): the block shows, no action button', () =>
      (!!v.root.querySelector('#tx-custody') && v.root.querySelectorAll('#tx-custody [data-co]').length === 0) || 'buttons');
  }

  section('pure: the register parts b1 / b3 / b4 and the new tiles');
  const srv = RG.makeCtx({ today: TODAY, now: Date.parse('2026-12-13T09:00:00Z'), server: true, staleHours: 1, staleSource: 'setting' });
  const cli = RG.makeCtx({ today: TODAY, now: Date.parse('2026-12-13T09:00:00Z'), server: false, staleHours: 1 });
  check('miss_driver / temp_yard / no_owner live only with the server reader; the client fallback keeps «غير متاحة بعد»', () =>
    (['miss_driver', 'temp_yard', 'no_owner'].every(p => RG.supported(p, srv) === true && RG.supported(p, cli) === false)
      && RG.supported('cannot_return', srv) === true && RG.supported('overdue', cli) === true) || 'supported');
  check('bucketOf follows the owner\'s order: overdue → no deadline → driver after the time → cannot return → temporary yard → no owner → not updated', () => {
    const b = o => RG.bucketOf(rrow('a', o), srv);
    return (b({ flags: { miss_driver: true, temp_yard: true } }) === 'miss_driver' && b({ flags: { temp_yard: true, no_owner: true } }) === 'temp_yard'
      && b({ flags: { no_owner: true }, updated_at: '2026-11-01T00:00:00Z' }) === 'no_owner' && b({ return_deadline: '2026-12-01', flags: { miss_driver: true } }) === 'overdue'
      && b({ cannot_return: { started_at: '2026-12-01T00:00:00Z' }, flags: { temp_yard: true } }) === 'cannot_return'
      && RG.bucketOf(rrow('a', { flags: { temp_yard: true } }), cli) !== 'temp_yard'
      && RG.RANK.miss_driver < RG.RANK.cannot_return && RG.RANK.cannot_return < RG.RANK.temp_yard && RG.RANK.temp_yard < RG.RANK.no_owner) || 'order';
  });
  check('tiles + counts from the server flags; closed containers never counted; SERVER_TILES lists the five', () => {
    const rows = [rrow('a', { flags: { temp_yard: true, impossible: true } }), rrow('b', { flags: { on_way: true, no_owner: true } }),
      rrow('c', { return_status: 'returned_verified', flags: { temp_yard: true } })];
    const k = RG.counts(rows, srv), kc = RG.counts(rows, cli);
    return (k.temp_yard === 1 && k.impossible === 1 && k.on_way === 1 && k.no_owner === 1 && k.miss_driver === 0 && kc.temp_yard === 0
      && RG.tileOk(rows[0], 'temp_yard', srv) && !RG.tileOk(rows[2], 'temp_yard', srv)
      && ['temp_yard', 'on_way', 'no_owner', 'miss_driver', 'impossible'].every(x => RG.SERVER_TILES.indexOf(x) !== -1 && RG.TILES.indexOf(x) !== -1)) || J({ k, kc });
  });
  check('todayList: b3 / b4 filled from the server flags (oldest stay first)', () => {
    const rows = [rrow('a', { flags: { temp_yard: true }, custody: { in_at: '2026-12-10T00:00:00Z' } }), rrow('b', { flags: { temp_yard: true }, custody: { in_at: '2026-12-08T00:00:00Z' } }),
      rrow('c', { flags: { no_owner: true } })];
    const l = RG.todayList(rows, srv);
    const ids = p => l.reduce((a, b) => a.concat(b.parts), []).filter(x => x.part === p)[0].rows.map(r => r.id).join();
    return (ids('temp_yard') === 'b,a' && ids('no_owner') === 'c') || J(l);
  });
  check('container-rules cregOverrides: escalation hours «72 / 48 / 24» stored as numbers, largest first, 1..5 levels; empty → default; omitted → kept', () => {
    const st = { escalation_hours: [100, 50], not_updated_hours: 5 };
    const a = RP.cregOverrides(st, '', '72 / 48 / 24'), b = RP.cregOverrides(st, '', ''), c = RP.cregOverrides(st, ''), d = RP.cregOverrides(st, '', '24 / 48'),
      e = RP.cregOverrides(st, '', '72/60/48/36/24/12'), f = RP.cregOverrides(st, '', '0');
    return (J(a.rules) === J({ escalation_hours: [72, 48, 24] }) && J(b.rules) === J({}) && J(c.rules) === J({ escalation_hours: [100, 50] })
      && d.error === 'escalation_hours' && e.error === 'escalation_hours' && f.error === 'escalation_hours') || J({ a, b, c, d });
  });
  check('container-rules cregOverrides: the alerts start day «YYYY-MM-DD» stored; empty → off (removed); omitted → kept; a bad day refused', () => {
    const st = { alerts_from: '2026-12-01', escalation_hours: [100, 50] };
    const a = RP.cregOverrides(st, '', undefined, '2026-12-14'), b = RP.cregOverrides(st, '', undefined, ''), c = RP.cregOverrides(st, ''),
      d = RP.cregOverrides(st, '', undefined, '2026-13-40'), e = RP.cregOverrides(st, '', undefined, '14/12/2026');
    return (a.rules.alerts_from === '2026-12-14' && !('alerts_from' in b.rules) && c.rules.alerts_from === '2026-12-01'
      && d.error === 'alerts_from' && e.error === 'alerts_from' && J(b.rules.escalation_hours) === J([100, 50])) || J({ a, b, c, d, e });
  });
  check('overdue / next step plan on the earlier date: a passed last free day plan is overdue even with a later return deadline', () => {
    const r = rrow('p', { free_time: { plan_lfd: '2026-12-12' }, return_deadline: '2026-12-20' });
    const q2 = rrow('q', { free_time: { plan_lfd: '2026-12-25' }, return_deadline: '2026-12-20' });
    const ns = RG.nextStep(r, srv), nq = RG.nextStep(q2, srv);
    return (RG.isOverdue(r, srv) === true && RG.bucketOf(r, srv) === 'overdue' && ns.code === 'return_or_extend' && ns.date === '2026-12-12'
      && RG.isOverdue(q2, srv) === false && nq.date === '2026-12-20') || J({ ns, nq });
  });
  check('bucket 1 also holds a container that cannot be returned in time with no pickup planned (impossible)', () => {
    const l = RG.todayList([rrow('x', { flags: { impossible: true } }), rrow('y', { flags: { miss_driver: true, impossible: true } })], srv);
    const parts = l[0].parts.map(p => [p.part, p.rows.map(r => r.id).join()]);
    return J(parts.find(p => p[0] === 'impossible')) === J(['impossible', 'x']) && J(parts.find(p => p[0] === 'miss_driver')) === J(['miss_driver', 'y']) || J(parts);
  });
  check('alerts: the four creg_* kinds need a next action; old kinds do not', () => {
    const f = OC.w.MarsaOps.alertNeedsNextAction;
    return (['creg_escalation', 'creg_impossible', 'creg_no_owner', 'creg_stale'].every(k => f({ kind: k })) && !f({ kind: 'empty_return_due' }) && !f(null)) || 'kinds';
  });

  section('DOM: the register with the server reader');
  {
    const ctx = opsContext();
    const v = ctx.w.MarsaOps.views.containers_register;
    v._reset();
    const rc = [];
    const rows = [
      rrow('1', { flags: { temp_yard: true }, route_state: 'temp_yard', ops: { owner_user_id: 'u1', owner_name: 'موظف تجريبي 1', backup_name: 'موظف تجريبي 2' },
        custody: { id: 'k1', yard_name: 'ساحة تجريبية مؤقتة', in_at: '2026-12-10T19:15:00Z', plan_complete: false } }),
      rrow('2', { flags: { no_owner: true, impossible: true }, next_action: { next_action: 'الاتصال بالسائق', owner_name: 'موظف تجريبي 2', due_at: '2099-01-01T07:00:00Z' } })];
    const handovers = [{ id: 'h1', from_name: 'موظف تجريبي 1', to_name: 'موظف تجريبي 2', can_confirm: true, items: [
      { id: 'i1', container_no: 'TSTU1234568', summary: 'الاتصال بالسائق', confirmed_at: null }, { id: 'i2', container_no: 'TSTU7654320', summary: null, confirmed_at: '2026-12-13T07:00:00Z' }] }];
    const MA = {
      containersRegister: f => { rc.push(['sreg', f]); return ok({ items: rows, total: 2, today: TODAY, lead_days: 3, totals: {} }); },
      getEmptyReturnRules: () => ok({ rules: { lead_days: 3 } }), getStatusAgingRules: () => ok({ rules: {} }), listReturnExtensions: () => ok({ items: [], total: 0 }),
      listShiftHandovers: f => { rc.push(['hand', f]); return ok({ items: handovers, staff: [{ branch_id: 'b1', user_id: 'u1', full_name: 'موظف تجريبي 1' }, { branch_id: 'b1', user_id: 'u2', full_name: 'موظف تجريبي 2' }], me: 'u1' }); },
      confirmHandoverItem: (id, p) => { rc.push(['hconf', id]); return ok({}); },
      startShiftHandover: (b, p, k) => { rc.push(['hstart', b, p]); return ok({}); },
      listTempYardCustody: f => { rc.push(['yards', f]); return ok({ items: [{ id: 'k1', container_no: 'TSTU1234568', yard_name: 'ساحة تجريبية مؤقتة', in_at: '2026-12-10T19:15:00Z', plan_complete: false, transaction_id: 'tx-1', ref: 'MRS-2026-000001' }], yards: [{ id: 'y1', name_ar: 'ساحة تجريبية مؤقتة' }] }); },
      tempYardReconPrepare: (b, y, d) => { rc.push(['prep', b, y, d]); return ok({ id: 'r1', yard_name: 'ساحة تجريبية مؤقتة', day: d, opening: ['TSTU1234568'], ins: [], outs: [], expected: ['TSTU1234568'], partial_day: true }); },
      tempYardReconConfirm: (id, p) => { rc.push(['rconf', id, p]); return ok({ id: 'r1', yard_name: 'ساحة تجريبية مؤقتة', day: TODAY, opening: ['TSTU1234568'], ins: [], outs: [], expected: ['TSTU1234568'], counted: p.counted, missing: ['TSTU1234568'], extra: ['TSTU7654320'], confirmed_at: 'x', matched: false, note: p.note }); },
      recordNextAction: (p, k) => { rc.push(['na', JSON.parse(J(p))]); return ok({}); }
    };
    const api = { orgId: 'org', roles: ['staff'], branches: [{ id: 'b1', name_ar: 'جدة' }], MarsaApi: MA, can: () => true, label: (d, c) => c, fmtDate: x => String(x), newIdemKey: () => 'k', toast: () => {} };
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    await v.render(root, api); await settle(30);
    const today = root.querySelector('.ops-creg-today');
    const na = today ? today.querySelectorAll('.ops-creg-na').map(n => n.getAttribute('data-part')) : ['?'];
    check('b3 + b4 live: the temporary-yard row (with «no pickup plan»); the row without a responsible person that cannot be returned in time is in bucket 1 «impossible» (the more urgent part); «driver after the time» live with no row; only «not updated» (no hours set) stays «غير متاحة بعد»', () =>
      (J(na) === J(['stale']) && today.querySelector('[data-part="temp_yard"] [data-id="1"]') && today.querySelector('[data-part="impossible"] [data-id="2"]')
        && !!today.querySelector('[data-part="no_owner"]') && !today.querySelector('[data-part="no_owner"] [data-id="2"]')
        && txt(today.querySelector('[data-part="temp_yard"]')).includes('بلا خطة سحب') && !!today.querySelector('[data-part="miss_driver"]')) || J(na));
    check('the KPI tiles include «الإرجاع غير ممكن في الموعد», «في ساحة مؤقتة», «بلا مسؤول»; the table row shows the responsible person, the yard and the next action', () => {
      const k = txt(root.querySelector('.ops-kpis')), tb = txt(root.querySelector('table'));
      return (k.includes(D.ar.creg_kpi_impossible) && k.includes(D.ar.creg_kpi_temp_yard) && k.includes(D.ar.creg_kpi_no_owner)
        && tb.includes('المسؤول: موظف تجريبي 1 — البديل: موظف تجريبي 2') && tb.includes('في ساحة مؤقتة: ساحة تجريبية مؤقتة') && tb.includes('الاتصال بالسائق')
        && root.querySelectorAll('[data-na]').length === 2 && !rc.some(x => ['na', 'hconf', 'hstart', 'prep', 'rconf'].includes(x[0]))) || k.slice(0, 200);
    });
    // «سجّل الإجراء التالي» → the modal → recordNextAction
    root.querySelector('[data-na="2"]').click(); await settle(20);
    let bd = ctx.document.body.querySelector('.app-modal-backdrop');
    const setv = (name, val) => { const n = bd.querySelector('[name="' + name + '"]'); n.value = val; };
    check('«سجّل الإجراء التالي» opens a form: what / who (the branch staff) / when', () =>
      (!!bd && !!bd.querySelector('[name="what"]') && bd.querySelector('[name="who"]').querySelectorAll('option').length === 3 && !!bd.querySelector('[name="due"]')) || 'modal');
    setv('what', 'طلب تمديد'); setv('who', 'u2'); setv('due', '2026-01-01T10:00');
    bd.querySelector('form').dispatch('submit'); await settle(20);
    const pastRefused = !rc.some(x => x[0] === 'na') && !!ctx.document.body.querySelector('.app-modal-backdrop');
    setv('due', '2099-01-01T10:00');
    bd.querySelector('form').dispatch('submit'); await settle(30);
    check('a past time is refused in place; then recordNextAction(container 2, what, who, +03:00) and the register reloads', () =>
      (pastRefused && J(rc.filter(x => x[0] === 'na')[0]) === J(['na', { container_ids: ['2'], next_action: 'طلب تمديد', owner_user_id: 'u2', due_at: '2099-01-01T10:00:00+03:00' }])
        && rc.filter(x => x[0] === 'sreg').length === 2) || J(rc));
    // the handover panel
    const hb = btn(root, b => b.getAttribute('data-panel') === 'hand'); hb.click(); await settle(30);
    const hc = root.querySelector('.ops-creg-hand-card');
    check('«تسليم المناوبة»: the open handover, a confirm button per unconfirmed case (the receiver), «استُلمت» for the confirmed one', () =>
      (!!hc && !!hc.querySelector('[data-confirm="i1"]') && !hc.querySelector('[data-confirm="i2"]') && txt(hc).includes(D.ar.creg_hand_done) && txt(hc).includes('من موظف تجريبي 1 إلى موظف تجريبي 2')) || txt(hc));
    hc.querySelector('[data-confirm="i1"]').click(); await settle(30);
    check('confirming one case → confirmHandoverItem(i1) only', () => J(rc.filter(x => x[0] === 'hconf')) === J([['hconf', 'i1']]) || J(rc));
    btn(root.querySelector('.ops-creg-hand-card'), b => txt(b) === D.ar.creg_hand_start).click(); await settle(20);
    bd = ctx.document.body.querySelector('.app-modal-backdrop');
    const toOpts = bd.querySelector('[name="to"]').querySelectorAll('option').map(o => o.value);
    bd.querySelector('[name="to"]').value = 'b1|u2'; bd.querySelector('form').dispatch('submit'); await settle(30);
    check('«ابدأ تسليم المناوبة»: the receiver list leaves out the current user; startShiftHandover(branch, {to_user_id})', () =>
      (J(toOpts) === J(['', 'b1|u2']) && J(rc.filter(x => x[0] === 'hstart')[0]) === J(['hstart', 'b1', { to_user_id: 'u2' }])) || J({ toOpts, rc }));
    // the temporary yards + the daily count
    btn(root, b => b.getAttribute('data-panel') === 'yards').click(); await settle(30);
    const yc = root.querySelector('.ops-creg-yards-card');
    check('«الساحات المؤقتة والجرد»: the open stays with the plan state', () =>
      (!!yc && txt(yc).includes('ساحة تجريبية مؤقتة') && txt(yc).includes(D.ar.creg_yards_plan_missing)) || txt(yc));
    btn(yc, b => txt(b) === D.ar.creg_recon_btn).click(); await settle(20);
    bd = ctx.document.body.querySelector('.app-modal-backdrop');
    bd.querySelector('[name="yard"]').value = 'y1'; bd.querySelector('form').dispatch('submit'); await settle(30);
    const rn = root.querySelector('.ops-creg-recon');
    check('«جرد يومي» → tempYardReconPrepare(branch, yard, today); the lists by number', () =>
      (J(rc.filter(x => x[0] === 'prep')[0]) === J(['prep', 'b1', 'y1', TODAY]) && !!rn && txt(rn).includes('TSTU 1234568') && txt(rn).includes(D.ar.creg_recon_draft)) || J(rc));
    btn(rn, b => txt(b) === D.ar.creg_recon_confirm).click(); await settle(20);
    bd = ctx.document.body.querySelector('.app-modal-backdrop');
    bd.querySelector('[name="counted"]').value = 'TSTU7654320\n'; bd.querySelector('[name="note"]').value = 'حاوية أخرى في الساحة';
    bd.querySelector('form').dispatch('submit'); await settle(30);
    const rn2 = root.querySelector('.ops-creg-recon');
    check('«تأكيد الجرد» → tempYardReconConfirm(r1, {counted [numbers], note}); the result says «غير مطابق» with missing + extra', () =>
      (J(rc.filter(x => x[0] === 'rconf')[0]) === J(['rconf', 'r1', { counted: ['TSTU7654320'], note: 'حاوية أخرى في الساحة' }]) && txt(rn2).includes(D.ar.creg_recon_mismatch)
        && txt(rn2).includes(D.ar.creg_recon_extra)) || J(rc));
  }

  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
