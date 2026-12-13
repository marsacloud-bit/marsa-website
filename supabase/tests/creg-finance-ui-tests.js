#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 5 UI tests: #container_charges (assets/js/fin/container-charges.js) — the line tiers (finance; seeded
  empty), the line-invoice check (link a line to its container + bucket, run the check: a WARNING, approval never blocked), the
  claims («قيد المراجعة» apart from «تحمّلها المكتب»); the «مطابقة أجور الحاويات» button and the approval note on a supplier invoice
  (fin/invoices.js); the link from #demurrage; the management numbers panel of the register (ops/containers-register.js).
  Pure Node, no database, no network (vm + supabase/tests/lib/fake-dom.js + the real MarsaOps.ui kit). Every number and name is
  invented.

  usage:  NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/creg-finance-ui-tests.js [/path/to/marsa-website] [--quiet]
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
async function acheck(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  check(name, () => r);
}

const CC = rd('assets/js/fin/container-charges.js'), INV = rd('assets/js/fin/invoices.js'), DM = rd('assets/js/fin/demurrage.js');
const REG = rd('assets/js/ops/containers-register.js'), ALERTS = rd('assets/js/ops/alerts.js');
const FIND = rd('assets/i18n/fin.js'), OPSD = rd('assets/i18n/ops.js');
const SUPA = rd('assets/js/supa.js'), SW = rd('sw.js'), ADMIN_HTML = rd('admin.html'), CHROME_T = rd('supabase/tests/plat-chrome-tests.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/* ------------------------------------------------------------ static */
section('static: ES5, safe DOM, nothing sent, wiring');
check('container-charges.js: IIFE + strict, ES5 only, no innerHTML / outerHTML / insertAdjacentHTML / document.write, compiles', () => {
  const s = strip(CC);
  new vm.Script(CC, { filename: 'container-charges.js' });
  return (/^\(function \(/m.test(s) && /'use strict';/.test(s) && !/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s)
    && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s)) || 'not ES5 / uses HTML';
});
check('container-charges.js + the register: no send path (fetch / XHR / smtp / send RPC), no stage move, no Daftra / billing call', () => {
  const s = strip(CC) + strip(REG);
  return (!/\bfetch\(|XMLHttpRequest|smtp|sendMsg|send_message|sendEmail|setOperationalStatus|set_operational_status|moveStage|daftra|billing_intent|createBillingIntent/i.test(s)) || 'send / stage path';
});
check('container-charges.js: no Arabic text in the code (strings come from fin.js)', () => !/[\u0600-\u06FF]/.test(strip(CC)) || 'arabic');
check('view: #container_charges, finRead, nav: false (routable, not a menu item); allow-listed in plat-chrome-tests.js', () =>
  (/Ops\.views\.container_charges = \{\s*allow: 'finRead', titleKey: 'fin\.cc_title', icon: '[a-z]+', nav: false,/.test(CC)
    && /container_charges: 'finance sub-page #container_charges/.test(CHROME_T)) || 'view');
check('admin.html loads container-charges.js right after fin/demurrage.js; sw.js precaches it after demurrage.js', () => {
  const i = ADMIN_HTML.indexOf('src="assets/js/fin/demurrage.js"'), j = ADMIN_HTML.indexOf('src="assets/js/fin/container-charges.js"');
  return (i > 0 && j > i && ADMIN_HTML.slice(i, j).split('<script').length === 2 && /'assets\/js\/fin\/demurrage\.js', 'assets\/js\/fin\/container-charges\.js'/.test(SW)) || 'wiring';
});
check('sw.js: VERSION bumped past 2026-12-13.6 with a comment that starts "owner: " naming phase 5', () => {
  const m = /var VERSION = '([^']+)';\s+\/\/ (.*)/.exec(SW);
  return (!!m && m[1] > '2026-12-13.6' && /^owner: /.test(m[2]) && /owner: «سجل الحاويات» ج8 phase 5/.test(m[2])) || J(m && m[1]);
});
check('supa.js: the 13 phase-5 wrappers exist and are exported', () => {
  const names = ['listLineChargeTiers', 'saveLineChargeTier', 'setLineChargeTierActive', 'linkInvoiceLineContainer', 'setChargeLinkActive', 'invoiceChargeCheck',
    'checkLineChargeInvoice', 'containerCosts', 'openContainerClaim', 'recordClaimProgress', 'decideContainerClaim', 'listContainerClaims', 'cregMetrics'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SUPA) || !new RegExp(n + ': ' + n).test(SUPA));
  return miss.length === 0 || miss;
});
check('every MarsaApi call of the new UI exists in supa.js', () => {
  const used = new Set(); const re = /U\.call\(api, '([A-Za-z]+)'/g; let m;
  [CC, REG].forEach(s => { while ((m = re.exec(s))) used.add(m[1]); });
  const miss = [...used].filter(n => !new RegExp('\\b' + n + ': ' + n + '\\b').test(SUPA));
  return (used.has('cregMetrics') && used.has('openContainerClaim') && miss.length === 0) || miss;
});
check('invoices.js: «مطابقة أجور الحاويات» button + the approval asks for a note only when the invoice HAS container links and the check is not clear', () =>
  (/U\.go\(api, '#container_charges\/' \+ inv\.id\)/.test(INV) && /sm && sm\.n_links > 0 && sm\.needs_note \? sm : null/.test(INV)
    && /\(s === 'approved' && \(off \|\| !!cc\)\)/.test(INV) && /U\.call\(api, 'setSupplierInvoiceStatus', inv\.id, s, note\)/.test(INV)) || 'invoices');
check('demurrage.js: a button to #container_charges for every finance reader', () => /U\.go\(api, '#container_charges'\)/.test(DM) && /\[ccBtn, U\.btn/.test(DM) && /: \[ccBtn\]\)\)/.test(DM) || 'demurrage');
check('register: the metrics panel shows money only when the server says fin (no client-side money for ops)', () =>
  (/mo\.fin \? \[/.test(REG) && /creg_m_fin_only/.test(REG) && /has\('cregMetrics'\) \? bt\('metrics'/.test(REG)) || 'metrics');

/* ------------------------------------------------------------ dictionaries */
section('dictionaries');
const loadDict = (src, key) => { const c = { window: {} }; c.window.window = c.window; vm.runInNewContext(src, c); return c.window[key]; };
const FD = loadDict(FIND, 'MarsaFinDict'), OD = loadDict(OPSD, 'MarsaOpsDict');
const vs = s => (String(s).match(/\{[a-z_]+\}/g) || []).sort().join();
check('fin: every t(\'…\') of container-charges.js + cchk_* used by invoices.js exist in ar + en with the same {vars}', () => {
  const need = new Set(); const re = /\bt\('([a-z_]+)'/g; let m;
  while ((m = re.exec(CC))) if (!/_$/.test(m[1])) need.add(m[1]);
  ['cchk_btn', 'cchk_approve_warn', 'cchk_note_hint'].forEach(k => need.add(k));
  ['no_lfd', 'extension_type_missing', 'not_returned', 'no_billed_amount', 'no_agent', 'currency'].forEach(r => need.add('cchk_reason_' + r));
  const miss = [...need].filter(k => FD.ar[k] == null || FD.en[k] == null || !String(FD.ar[k]).trim() || vs(FD.ar[k]) !== vs(FD.en[k]));
  return (need.size > 80 && miss.length === 0) || J(miss);
});
check('fin: the four new label domains are complete in ar + en (the server status_labels are the source; these mirror them)', () => {
  const codes = { container_charge_bucket: ['port_storage', 'line_detention', 'temp_yard', 'paid_extension', 'damage', 'extra_trip'],
    charge_check_result: ['match', 'over', 'under', 'no_rule', 'incomplete', 'manual', 'soc'],
    container_claim_status: ['under_review', 'borne_by_office', 'recovered', 'rejected'],
    container_claim_reason: ['overcharge', 'cannot_return_days', 'waived', 'free_extension', 'not_ours', 'wrong_rate', 'other'] };
  const miss = [];
  Object.keys(codes).forEach(d => codes[d].forEach(c => { if (!FD.ar[d + '_' + c] || !FD.en[d + '_' + c]) miss.push(d + '_' + c); }));
  return miss.length === 0 || miss;
});
check('fin dictionaries: ar and en have the same keys', () => {
  const a = Object.keys(FD.ar).sort(), e = Object.keys(FD.en).sort();
  return J(a) === J(e) || 'diff ' + a.filter(k => !e.includes(k)).concat(e.filter(k => !a.includes(k))).join(',');
});
check('ops: every creg_m_* key used by the register exists in ar + en with the same {vars}', () => {
  const need = new Set(); const re = /\bt\('(creg_m_[a-z_]+)'/g; let m;
  while ((m = re.exec(REG))) need.add(m[1]);
  const miss = [...need].filter(k => OD.ar[k] == null || OD.en[k] == null || vs(OD.ar[k]) !== vs(OD.en[k]));
  return (need.size >= 15 && miss.length === 0) || J(miss);
});
check('digits 0-9 only and no platform name in the new strings', () => {
  const all = Object.keys(FD.ar).filter(k => /^(cc_|ctier_|cchk_|cclaim_|cbucket|container_charge_bucket_|charge_check_result_|container_claim_)/.test(k)).map(k => FD.ar[k] + FD.en[k])
    .concat(Object.keys(OD.ar).filter(k => /^creg_m_/.test(k)).map(k => OD.ar[k] + OD.en[k]));
  const bad = all.filter(s => /[\u0660-\u0669\u06F0-\u06F9]/.test(s) || /مرسى|مرساة|MARSA/i.test(s));
  return (all.length > 100 && bad.length === 0) || bad;
});

/* ------------------------------------------------------------ DOM */
const dicts = { ar: {}, en: {} };
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts.ar[key] != null ? dicts.ar[key] : key; if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return 'ar'; }
};
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const w = { MarsaI18n: I18N, document, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, open: () => null, confirm: () => true };
  w.window = w;
  const c = { window: w, document, sessionStorage: w.sessionStorage, location: { hash: '' }, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat,
    isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, Error, Event: function (t) { this.type = t; } };
  vm.createContext(c);
  [OPSD, FIND, ALERTS, INV, DM, CC].forEach((s, i) => vm.runInContext(s, c, { filename: 'f' + i + '.js' }));
  return { document, w };
}
const settle = ms => new Promise(r => setTimeout(r, ms || 0));
const ok = d => Promise.resolve({ data: d, error: null });
const T = k => dicts.ar['fin.' + k];
function makeApi(A, extra) {
  const log = { toasts: [], go: [] };
  let k = 0;
  const api = Object.assign({ orgId: 'org-1', userId: 'me', roles: ['accounts_manager'], branches: [{ id: 'b1', name_ar: 'جدة', is_active: true }],
    can: () => true, t: (key, v) => I18N.t(key, v), MarsaApi: A, toast: (m, t) => log.toasts.push([t, m]), confirm: () => Promise.resolve(true),
    go: h => log.go.push(h), refresh: () => {}, newIdemKey: () => 'key-' + (++k), label: (d, c) => c, fmtMoney: (n, c) => (+n).toFixed(2) + ' ' + (c || 'SAR'),
    fmtDate: v => String(v).slice(0, 10), errText: e => (e && e.message) || 'err', isEn: () => false, hashQuery: () => ({}) }, extra || {});
  return { api, log };
}
const btns = (root, text) => root.querySelectorAll('button').filter(b => b.textContent.indexOf(text) !== -1);
const modal = doc => doc.body.querySelectorAll('.ops-modal').slice(-1)[0] || null;
function setField(m, name, v) { const c = m.querySelector('[name="' + name + '"]'); if (!c) throw new Error('no field ' + name); c.value = v; c.dispatch(c.tagName === 'SELECT' ? 'change' : 'input'); }
function submit(m) { m.querySelector('form').dispatch('submit'); }

const INV_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const TIERS = { items: [
  { id: 't1', agent_party_id: 'ag1', agent_name_ar: 'تجريبي — خط ملاحي', port_code: null, container_type: '40ft', kind: 'detention', from_day: 1, to_day: 3, rate: 10, currency: 'SAR',
    source_text: 'test circular', seen_on: '2026-11-01', is_active: true },
  { id: 't2', agent_party_id: 'ag1', agent_name_ar: 'تجريبي — خط ملاحي', port_code: 'SAJED', container_type: null, kind: 'detention', from_day: 4, to_day: null, rate: 25, currency: 'SAR',
    source_text: 'test circular', seen_on: '2026-11-01', is_active: true }],
  agents: [{ id: 'ag1', name_ar: 'تجريبي — خط ملاحي' }], can_edit: true };
const CHECK = (linked, result) => ({
  invoice: { id: INV_ID, invoice_number: 'TEST-1', status: 'under_review', currency: 'SAR', branch_id: 'b1' },
  lines: [{ id: 'l1', line_no: 1, description: 'تجريبي — غرامة', net_amount: 100, container_no_hint: 'TSTU 6500011',
    links: linked ? [{ id: 'k1', container_id: 'c1', container_no: 'TSTU 6500011', transaction_id: 'tx1', tx_ref: 'MRS-1', bucket: 'line_detention', kind: 'detention', is_active: true,
      billed_amount: 100, expected_amount: 80, expected_days: 5, excluded_days: 0, currency: 'SAR', result: result || null, open_claim_id: null,
      basis: result ? { lfd: '2026-11-01', effective_lfd: '2026-11-01', end_day: '2026-11-06', reasons: [] } : null }] : [],
    suggestions: linked ? [] : [{ container_id: 'c1', container_no: 'TSTU 6500011', transaction_id: 'tx1', tx_ref: 'MRS-1' }] }],
  summary: { n_links: linked ? 1 : 0, n_unchecked: linked && !result ? 1 : 0, n_over: result === 'over' ? 1 : 0, n_match: result === 'match' ? 1 : 0, needs_note: !(result === 'match') },
  can_write: true, can_approve: true });

async function dom() {
  section('DOM: #container_charges — tiers');
  {
    const c = context(); const calls = [];
    const A = { listLineChargeTiers: f => { calls.push(['list', f]); return ok(TIERS); }, saveLineChargeTier: (p, r) => { calls.push(['save', p, r]); return ok(p); },
      setLineChargeTierActive: (id, a, r) => { calls.push(['active', id, a, r]); return ok({}); } };
    const root = c.document.createElement('div'); c.document.body.appendChild(root);
    await c.w.MarsaOps.views.container_charges.render(root, makeApi(A).api, null); await settle(5);
    await acheck('tiers render: rows per tier, days LTR («1–3», «4+»), the source + date seen, open-ended validity', () => {
      const rows = root.querySelectorAll('tbody tr');
      const txt = root.textContent;
      return (rows.length === 2 && txt.indexOf('1–3') !== -1 && txt.indexOf('4+') !== -1 && txt.indexOf('test circular') !== -1 && txt.indexOf(T('ctier_open_ended')) !== -1
        && calls[0][1].includeInactive === false) || J({ n: rows.length });
    });
    await acheck('new tier: reason required; the payload carries the source + date seen; numbers are sent as numbers', async () => {
      btns(root, T('ctier_new'))[0].click(); await settle(2);
      const m = modal(c.document);
      setField(m, 'agent_party_id', 'ag1'); setField(m, 'kind', 'detention'); setField(m, 'from_day', '1'); setField(m, 'to_day', '3'); setField(m, 'rate', '12.5');
      setField(m, 'source_text', 'test circular B'); setField(m, 'seen_on', '2026-11-02');
      submit(m); await settle(5);
      const none = calls.filter(x => x[0] === 'save').length;
      setField(m, 'reason', 'new circular (test)'); submit(m); await settle(5);
      const s = calls.filter(x => x[0] === 'save')[0];
      return (none === 0 && s && s[1].from_day === 1 && s[1].to_day === 3 && s[1].rate === 12.5 && s[1].source_text === 'test circular B' && s[1].seen_on === '2026-11-02'
        && s[2] === 'new circular (test)') || J({ none, s });
    });
    await acheck('hide a tier: asks for a reason, calls setLineChargeTierActive(id, false, reason)', async () => {
      btns(root, T('ctier_hide'))[0].click(); await settle(2);
      const m = modal(c.document); setField(m, 'note', 'superseded (test)'); submit(m); await settle(5);
      const a = calls.find(x => x[0] === 'active');
      return (a && a[1] === 't1' && a[2] === false && a[3] === 'superseded (test)') || J(a);
    });
  }
  {
    const c = context();
    const A = { listLineChargeTiers: () => ok(Object.assign({}, TIERS, { can_edit: false })) };
    const root = c.document.createElement('div'); c.document.body.appendChild(root);
    await c.w.MarsaOps.views.container_charges.render(root, makeApi(A).api, null); await settle(5);
    await acheck('a reader who is not a whole-org approver: no «new tier» / edit / hide buttons (server can_edit)', () =>
      (btns(root, T('ctier_new')).length === 0 && btns(root, T('ctier_hide')).length === 0 && btns(root, T('edit')).length === 0) || 'buttons shown');
  }

  section('DOM: #container_charges/<invoice> — the check');
  {
    const c = context(); const calls = [];
    let state = CHECK(false);
    const A = { invoiceChargeCheck: id => { calls.push(['read', id]); return ok(state); },
      linkInvoiceLineContainer: (l, p) => { calls.push(['link', l, p]); state = CHECK(true); return ok({}); },
      checkLineChargeInvoice: id => { calls.push(['run', id]); state = CHECK(true, 'over'); return ok(state); },
      openContainerClaim: (p, k) => { calls.push(['claim', p, k]); return ok({ id: 'cl1' }); } };
    const root = c.document.createElement('div'); c.document.body.appendChild(root);
    const M = makeApi(A);
    await c.w.MarsaOps.views.container_charges.render(root, M.api, INV_ID); await settle(5);
    await acheck('an unlinked line: the needs-a-note warning, the suggested container as a one-click link; no «run» button yet', () =>
      (root.textContent.indexOf(T('cchk_needs_note')) !== -1 && btns(root, T('cchk_link_suggested')).length === 1 && btns(root, T('cchk_run')).length === 0
        && root.textContent.indexOf(T('cchk_no_links')) !== -1) || root.textContent.slice(0, 600));
    await acheck('the suggested link → linkInvoiceLineContainer(line, {container_id, bucket: line_detention}) and a reload', async () => {
      btns(root, T('cchk_link_suggested'))[0].click(); await settle(5);
      const l = calls.find(x => x[0] === 'link');
      return (l && l[1] === 'l1' && l[2].container_id === 'c1' && l[2].bucket === 'line_detention' && calls.filter(x => x[0] === 'read').length === 2
        && root.querySelector('bdi.mono') && btns(root, T('cchk_run')).length === 1) || J(calls);
    });
    await acheck('run → checkLineChargeInvoice; the result «over» shows the expected / billed, the reason line, and «فتح مطالبة»', async () => {
      btns(root, T('cchk_run'))[0].click(); await settle(5);
      const txt = root.textContent;
      return (calls.some(x => x[0] === 'run' && x[1] === INV_ID) && txt.indexOf('80.00 SAR') !== -1 && txt.indexOf('100.00 SAR') !== -1
        && txt.indexOf('charge_check_result') === -1 && btns(root, T('cclaim_open')).length === 1) || txt.slice(0, 400);
    });
    await acheck('open a claim: note required, the default amount = billed − expected (20.00), the check id travels, an idempotency key is sent', async () => {
      btns(root, T('cclaim_open'))[0].click(); await settle(2);
      const m = modal(c.document);
      const amt = m.querySelector('[name="amount"]').value;
      submit(m); await settle(5);
      const none = calls.filter(x => x[0] === 'claim').length;
      setField(m, 'note', 'billed at the higher tier (test)'); submit(m); await settle(5);
      const cl = calls.find(x => x[0] === 'claim');
      return (amt === '20.00' && none === 0 && cl && cl[1].check_id === 'k1' && cl[1].reason === 'overcharge' && cl[1].amount === 20 && !!cl[2]) || J({ amt, none, cl });
    });
  }

  section('DOM: #container_charges/claims');
  {
    const c = context(); const calls = [];
    const claim = { id: 'cl1', container_no: 'TSTU 6500011', transaction_id: 'tx1', tx_ref: 'MRS-1', supplier_invoice_id: INV_ID, invoice_number: 'TEST-1',
      bucket: 'line_detention', reason: 'overcharge', note: 'test', amount: 20, currency: 'SAR', status: 'under_review', sent_at: null };
    const data = can => ({ items: [claim], total: 1, totals: { under_review: { SAR: 15 }, borne_by_office: { SAR: 20 }, recovered: {}, rejected: {} }, can_write: true, can_approve: can });
    let approver = false;
    const A = { listContainerClaims: f => { calls.push(['list', f]); return ok(data(approver)); }, decideContainerClaim: (id, p) => { calls.push(['decide', id, p]); return ok({}); },
      recordClaimProgress: (id, p) => { calls.push(['progress', id, p]); return ok({}); } };
    const root = c.document.createElement('div'); c.document.body.appendChild(root);
    await c.w.MarsaOps.views.container_charges.render(root, makeApi(A).api, 'claims'); await settle(5);
    await acheck('the totals per status are separate tiles («قيد المراجعة» 15.00 apart from «تحمّلها المكتب» 20.00); the list opens on «قيد المراجعة»', () => {
      const tiles = root.querySelectorAll('.ops-kpi').map(n => n.textContent);
      return (tiles.length === 4 && tiles[0].indexOf('15.00 SAR') !== -1 && tiles[1].indexOf('20.00 SAR') !== -1 && tiles[0].indexOf('20.00') === -1
        && calls[0][1].status === 'under_review') || J(tiles);
    });
    await acheck('a writer who is not an approver cannot pick «تحمّلها المكتب» in the decision', async () => {
      btns(root, T('cclaim_decide'))[0].click(); await settle(2);
      const m = modal(c.document);
      const opts = m.querySelector('[name="status"]').children.map(o => o.value != null && o.value !== '' ? o.value : o.getAttribute('value'));
      m.querySelector('.ops-modal-x').click(); await settle(2);
      return (J(opts) === J(['recovered', 'rejected'])) || J(opts);
    });
    await acheck('record progress: the date the staff sent it + the answer (a statement; nothing is sent)', async () => {
      btns(root, T('cclaim_progress'))[0].click(); await settle(2);
      const m = modal(c.document); setField(m, 'sent_at', '2026-12-01'); setField(m, 'agent_answer', 'under study (test)'); submit(m); await settle(5);
      const p = calls.find(x => x[0] === 'progress');
      return (p && p[1] === 'cl1' && p[2].sent_at === '2026-12-01T12:00:00+03:00' && p[2].agent_answer === 'under study (test)') || J(p);
    });
    approver = true;
    const r2 = c.document.createElement('div'); c.document.body.appendChild(r2);
    await c.w.MarsaOps.views.container_charges.render(r2, makeApi(A).api, 'claims'); await settle(5);
    await acheck('an approver may pick «تحمّلها المكتب»; a note is required', async () => {
      btns(r2, T('cclaim_decide'))[0].click(); await settle(2);
      const m = modal(c.document);
      setField(m, 'status', 'borne_by_office'); submit(m); await settle(5);
      const none = calls.filter(x => x[0] === 'decide').length;
      setField(m, 'note', 'agent refused (test)'); submit(m); await settle(5);
      const d = calls.find(x => x[0] === 'decide');
      return (none === 0 && d && d[2].status === 'borne_by_office' && d[2].note === 'agent refused (test)') || J({ none, d });
    });
  }
}

dom().then(() => {
  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
}).catch(e => { console.error(e); process.exit(1); });
