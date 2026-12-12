#!/usr/bin/env node
/*
  Marsa (مرسى) — phase 4 «البحث قبل المسودة التلقائية» UI tests (migration 20261217000100_acct_opening_search.sql):
  assets/js/bill/dft-kit.js (opening mode / search states / why a candidate was found / the {acct} program name),
  assets/js/bill/dft-settings.js (the owner's three-way mode off / search only / on, the reference proof stamp, the program
  display name + the old reference prefix + the date window), assets/js/bill/tx-bill.js (the opening block on the
  transaction invoices part, the candidates with their step reason, the draft after the review), assets/js/ops/tx-view.js
  (#txv shows the invoices part at «نشطة» for finance readers), assets/i18n/dft.js, assets/i18n/bill.js and sw.js.
  Pure Node, no database, no network (window.fetch is a counter that must stay at 0), vm + supabase/tests/lib/fake-dom.js;
  the real MarsaOps.ui / finKit / billKit are loaded.

  usage:  node supabase/tests/acct-opening-ui-tests.js [/path/to/marsa-website] [--quiet]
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
  if (r !== true && r && typeof r === 'object') { try { JSON.stringify(r); } catch (e) { r = 'got a non-true value (' + (r.tagName || typeof r) + ')'; } }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
const settle = (ms) => new Promise(r => setTimeout(r, ms || 0));

/* ------------------------------------------------------------ sources */
const FILES = {
  finDict: 'assets/i18n/fin.js', billDict: 'assets/i18n/bill.js', dict: 'assets/i18n/dft.js', alerts: 'assets/js/ops/alerts.js', inv: 'assets/js/fin/invoices.js',
  billing: 'assets/js/bill/billing.js', xlsx: 'assets/js/xlsx-lite.js', kit: 'assets/js/bill/dft-kit.js', settings: 'assets/js/bill/dft-settings.js',
  daftra: 'assets/js/bill/daftra.js', txbill: 'assets/js/bill/tx-bill.js', txview: 'assets/js/ops/tx-view.js'
};
const SRC = {};
Object.keys(FILES).forEach(k => { SRC[k] = rd(FILES[k]); });
const SW = rd('sw.js');
const MIG = rd('supabase/migrations/20261217000100_acct_opening_search.sql');
const SUPA = rd('assets/js/supa.js');

/* ------------------------------------------------------------ a browser-like context */
const dicts = { ar: {}, en: {} };
let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  // one pass over the template (like assets/js/i18n.js interp): a value is never re-read
  t(key, vars) {
    const s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key);
    return vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m)) : s;
  },
  has(key) { return dicts.ar[key] != null; },
  lang() { return LANG; }
};
let FETCH = 0;
function makeStorage() { const m = {}; return { getItem: k => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; }
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  document.activeElement = null;
  document.contains = () => true;
  document.removeEventListener = () => {};
  const storage = makeStorage();
  const fetch = () => { FETCH++; return Promise.reject(new Error('no network in tests')); };
  const w = { MarsaI18n: I18N, document, localStorage: storage, sessionStorage: makeStorage(), open: () => null, confirm: () => true, fetch, XMLHttpRequest: function () { FETCH++; } };
  w.window = w;
  const c = { window: w, document, localStorage: storage, location: { hash: '' }, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat,
    isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent, decodeURIComponent, Error, TextDecoder, TextEncoder, Uint8Array, DataView, ArrayBuffer, fetch,
    Event: function (t) { this.type = t; }, CustomEvent: function (t) { this.type = t; } };
  vm.createContext(c);
  Object.keys(FILES).forEach(k => vm.runInContext(SRC[k], c, { filename: FILES[k] }));
  return { document, w };
}
const ORG = 'org-1', TX = '11111111-1111-4111-8111-111111111111';
const ok = d => Promise.resolve({ data: d, error: null });
function opsEl(document) {
  return (tag, attrs, kids) => {
    const n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(k => { const v = attrs[k]; if (v == null || v === false) return; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = String(v);
      else if (k === 'disabled') n.disabled = !!v; else n.setAttribute(k, v === true ? '' : v); });
    [].concat(kids == null ? [] : kids).forEach(function add(c) { if (c == null || c === false) return; if (Array.isArray(c)) return c.forEach(add); n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  };
}
// roleSets null = the owner with every role; otherwise only the listed role sets
function makeApi(ctx, A, extra) {
  const log = { toasts: [], refresh: 0 };
  let k = 0;
  const roles = (extra && extra.roleSets) || null;
  const api = Object.assign({ orgId: ORG, userId: 'me', roles: ['admin'], branches: [{ id: 'b1' }], orgOwner: !roles,
    can: (set) => roles ? roles.indexOf(Array.isArray(set) ? 'list' : set) !== -1 : true,
    t: (key, v) => I18N.t(key, v), el: opsEl(ctx.document), MarsaApi: A, toast: (m, t) => log.toasts.push([t, m]),
    confirm: () => Promise.resolve(true), modal: () => {}, go: () => {}, refresh: () => { log.refresh++; },
    newIdemKey: () => 'key-' + (++k), label: (d, c) => c, fmtMoney: (n, c) => (+n).toFixed(2) + ' ' + (c || 'SAR'), fmtDate: v => String(v),
    errText: e => (e && e.message) || 'err', isEn: () => false, who: () => 'x', hashQuery: () => ({}) }, extra || {});
  delete api.roleSets;
  return { api, log };
}
const modalForm = D2 => { const all = D2.body.querySelectorAll('form'); return all[all.length - 1] || null; };
function setField(form, name, v) { const c = form.querySelector('[name="' + name + '"]'); if (!c) throw new Error('no field ' + name); c.value = v; return c; }
async function submit(form) { form.dispatch('submit'); await settle(10); }

const base = context();
const D = base.w.MarsaOps.dftKit;

/* ================================================================ static */
section('static: ES5, no innerHTML, compile, wiring');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
['kit', 'settings', 'txbill', 'txview', 'dict'].forEach(k => {
  check(FILES[k] + ': ES5 only (no let/const/arrow/template/class), no innerHTML', () => {
    const s = strip(SRC[k]);
    return (!/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s) && !/\bclass\s+\w/.test(s) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s)) || k;
  });
});
check('every changed file compiles (sw.js too)', () => { ['kit', 'settings', 'txbill', 'txview', 'dict', 'billDict'].forEach(k => new vm.Script(SRC[k], { filename: FILES[k] })); new vm.Script(SW); return true; });
// a later phase bumps VERSION and puts its own note first, so: this release or newer, and the phase-4 note kept in the comment
check('sw.js: VERSION 2026-12-07.11 or newer, its comment starts with "owner: " and still names the phase-4 screens', () => {
  const m = /var VERSION = '(\d{4}-\d{2}-\d{2}\.\d+)';\s+\/\/ (.*)$/m.exec(SW);
  return (m && m[1].localeCompare('2026-12-07.11', 'en', { numeric: true }) >= 0 && /^owner: /.test(m[2])
    && /owner: new transaction flow, phase 4 — the read-only search in the accounting program/.test(m[2])) || (m && m[1]);
});
check('the UI calls only the step-A wrappers (setOpeningMode, stampRefLookupVerified, openingCreateAfterReview) and they exist in supa.js', () =>
  (/U\.call\(api, 'setOpeningMode', v\.mode, String\(v\.reason\)\.trim\(\)\)/.test(SRC.settings) && /U\.call\(api, 'stampRefLookupVerified', on, String\(v\.reason\)\.trim\(\)\)/.test(SRC.settings)
    && /M\(api, 'openingCreateAfterReview'\)\(tx\.id, p\.reason, \{ idemKey: key \}\)/.test(SRC.txbill)
    && ['setOpeningMode', 'stampRefLookupVerified', 'openingCreateAfterReview', 'txInvoiceStatusBulk'].every(f => new RegExp('\\b' + f + ': ' + f + '\\b').test(SUPA))) || 'wrappers');
check('no screen sends the write policy flags or opening_mode through saveDaftraConnection (owner only, server side)', () => {
  const ui = SRC.kit + SRC.settings + SRC.txbill;
  return (!/opening_mode\s*:/.test(ui) && !/allow_draft_update\s*:/.test(ui) && !/allow_product_create\s*:/.test(ui) && !/auto_draft_on_declaration\s*:/.test(ui)) || 'policy';
});
check('#txv: the «نشطة» stage (customs_declaration) mounts bill-invoices; non-finance viewers never get it (forViewer)', () => {
  const P = base.w.MarsaOps.views.txv._pure;
  const reg = ['declaration_reading', 'declarations', 'storage', 'fin-pay-docs', 'bill-invoices'].map(id => ({ id }));
  const all = P.sectionsForStages(['customs_declaration'], reg);
  const fin = { can: (s, b) => s === 'finRead' && b === 'b1' }, ops = { can: () => false };
  // 20261218000100: + 'fee-invoices' (the fee invoices of the transaction, ops/fee-reader.js) before the finance parts
  return (J(P.SECTIONS_OF.customs_declaration) === J(['declaration_reading', 'declarations', 'storage', 'fee-invoices', 'fin-pay-docs', 'bill-invoices'])
    && J(P.forViewer(all, fin, { branch_id: 'b1' })) === J(all) && J(P.forViewer(all, ops, { branch_id: 'b1' })) === J(all.slice(0, 4))
    && J(P.forViewer(['appointments'], ops, { branch_id: 'b1' })) === J(['appointments'])) || J(all);
});
check('opening_check stays out of the G5 review list (the opening block shows it); bill.js labels it «تحقق من الفاتورة» in ar + en', () =>
  (/D\.REVIEW_KINDS\.indexOf\(r\.kind\) === -1 && r\.kind !== 'opening_check'/.test(SRC.txbill) && dicts.ar['bill.bill_review_kind_opening_check'] === 'تحقق من الفاتورة'
    && dicts.en['bill.bill_review_kind_opening_check'] === 'Check the invoice') || 'opening_check');

/* ================================================================ dictionary */
section('dictionary: the new dft keys');
const NEWK = Object.keys(dicts.ar).filter(k => /^dft\.(om_|rp_|an_|op_pill_|op_inc_|op_step|mt_|op_searching|op_linked|op_candidates|op_dry_run|op_closed|op_check_hint|op_create_|op_mode_search_only|op_retry_search|op_res_searching|op_decl_(linked|searching|check|dry_run)|op_reason_client_conflict|acct_name_|open_in_acct|src_opening_search)/.test(k));
check('ar = en for every new key, none empty, same {vars}', () => {
  const vs = s => (String(s).match(/\{[a-z_]+\}/g) || []).sort().join();
  const bad = NEWK.filter(k => dicts.en[k] == null || !String(dicts.ar[k]).trim() || !String(dicts.en[k]).trim() || vs(dicts.ar[k]) !== vs(dicts.en[k]));
  return (NEWK.length > 80 && !bad.length) || [NEWK.length, bad];
});
check('the new strings never write the program name: «دفترة» / Daftra only through {acct} (acct_name_daftra is the fallback name itself)', () => {
  const bad = NEWK.filter(k => k !== 'dft.acct_name_daftra' && (/دفترة/.test(dicts.ar[k]) || /Daftra/i.test(dicts.en[k])));
  const changed = ['op_title', 'op_none', 'op_decl_off'].filter(k => !/\{acct\}/.test(dicts.ar['dft.' + k]) || !/\{acct\}/.test(dicts.en['dft.' + k]));
  return (!bad.length && !changed.length && dicts.ar['dft.acct_name_daftra'] === 'دفترة' && dicts.en['dft.acct_name_daftra'] === 'Daftra') || [bad, changed];
});
check('families: om_<mode>, om_hint_<mode>, op_pill_<state>, op_inc_<reason>, op_step_<n>, mt_by_<by>, mt_where_<where>, op_res_searching(_existing)', () => {
  const h = k => dicts.ar['dft.' + k] != null && dicts.en['dft.' + k] != null;
  const miss = [].concat(D.OPENING_MODES.map(m => 'om_' + m), D.OPENING_MODES.map(m => 'om_hint_' + m), Object.keys(D.OPENING_TONES).map(s => 'op_pill_' + s),
    ['search_incomplete', 'linked_elsewhere', 'failed'].map(r => 'op_inc_' + r), ['1', '2', '3'].map(n => 'op_step_' + n), D.MATCH_BY.map(b => 'mt_by_' + b),
    D.MATCH_WHERE.map(w => 'mt_where_' + w), ['op_res_searching', 'op_res_searching_existing', 'src_opening_search']).filter(k => !h(k));
  return !miss.length || miss;
});
check('every literal D.t(\'key\') / T(\'key\') of the changed code exists', () => {
  const miss = [];
  [SRC.kit, SRC.settings, SRC.txbill].forEach(s => { let m; const re = /\b(?:D\.t|T)\('([a-z][a-z0-9_]*)'(?=[,)])/g; while ((m = re.exec(s))) if (dicts.ar['dft.' + m[1]] == null) miss.push(m[1]); });
  return !miss.length || [...new Set(miss)];
});
check('the contract with 20261217000100: the match "by" codes, the search states and the opening modes are the migration ones', () => {
  const codes = dom => { const out = []; MIG.replace(new RegExp("\\('" + dom + "', '([a-z_]+)'", 'g'), (m, c) => { out.push(c); return m; }); return out; };
  return (J(codes('daftra_match_by')) === J(D.MATCH_BY) && J(codes('daftra_opening_mode')) === J(D.OPENING_MODES)
    && J(codes('daftra_opening_state')) === J(['searching', 'linked', 'candidates', 'incomplete', 'none_created', 'none_dry_run', 'blocked', 'failed', 'superseded', 'closed'])
    && /'where', app\.bill_rtext\(m, 'where', 20\)/.test(MIG) && /v_by IN \('bl','container','declaration'\)/.test(MIG)) || [codes('daftra_match_by'), codes('daftra_opening_mode')];
});

/* ================================================================ pure helpers */
section('pure: opening mode, search states, why a candidate was found, the {acct} name');
eq('openingMode: the connection mode; an older server → the boolean; unknown values → off',
  [D.openingMode({ opening_mode: 'search_only' }), D.openingMode({}, { mode: 'on' }), D.openingMode({ auto_draft_on_declaration: true }), D.openingMode({ opening_mode: 'x' }), D.openingMode(null)],
  ['search_only', 'on', 'on', 'off', 'off']);
const S = (state, more) => ({ connection: { opening_mode: 'on' }, opening: { mode: 'on', eligible: true, search: Object.assign({ id: 's1', state, decision: {}, steps: {}, candidate_count: 0 }, more || {}) }, intents: [] });
eq('openingState: each search state → its screen state and tone',
  ['searching', 'candidates', 'incomplete', 'failed', 'blocked', 'none_dry_run', 'closed', 'superseded'].map(x => { const s = D.openingState(S(x)); return s.state + ':' + s.tone; }),
  ['searching:info', 'candidates:warning', 'incomplete:warning', 'incomplete:warning', 'blocked:danger', 'dry_run:info', 'closed:neutral', 'none:neutral']);
check('openingState: linked → the linked intent, its number, issued; legacy reference reason kept', () => {
  const d = S('linked', { intent_id: 'L1', decision: { reason: 'legacy_ref' } });
  d.intents = [{ id: 'L1', origin: 'linked', status: 'issued', daftra_number: 'INV-77' }];
  const s = D.openingState(d);
  return (s.state === 'linked' && s.tone === 'success' && s.number === 'INV-77' && s.issued === true && s.by === 'legacy_ref') || J(s);
});
check('openingState: incomplete lists the steps that did not complete; failed / linked_elsewhere reasons', () => {
  const a = D.openingState(S('incomplete', { steps: { 1: { complete: true }, 2: { complete: false }, 3: { complete: false } }, decision: { reason: 'search_incomplete' } }));
  const b = D.openingState(S('failed')), c = D.openingState(S('incomplete', { decision: { reason: 'linked_elsewhere' } }));
  return (J(a.steps) === J(['2', '3']) && a.reason === 'search_incomplete' && b.reason === 'failed' && c.reason === 'linked_elsewhere') || J([a, b, c]);
});
check('openingState: an opening intent wins (queued with its ref); a client conflict is a red block with its reason; off / none', () => {
  const q = D.openingState({ opening: { intent_id: 'i1', search: { state: 'none_created' } }, intents: [{ id: 'i1', operational_ref: 'CC-2026-000001' }], connection: { opening_mode: 'on' } });
  const b = D.openingState(S('blocked', { decision: { reason: 'client_conflict' } }));
  const off = D.openingState({ connection: { opening_mode: 'off' }, opening: { mode: 'off' } }), none = D.openingState({ connection: { opening_mode: 'search_only' }, opening: {} });
  return (q.state === 'queued' && q.ref === 'CC-2026-000001' && b.state === 'blocked' && b.reason === 'فاتورة بالمرجع نفسه لعميل آخر' && off.state === 'off' && none.state === 'none' && none.mode === 'search_only') || J([q, b, off, none]);
});
check('openingState: an open opening_blocked item (a retry refused) wins over an older decided search (dry run / failed / closed / candidates); never over searching / linked', () => {
  const blk = { reason: 'client_not_linked', at: '2026-12-09' };
  const w = st => { const d = S(st); d.opening.blocked = blk; return D.openingState(d); };
  const r = ['none_dry_run', 'failed', 'closed', 'candidates', 'incomplete', 'searching'].map(x => w(x).state);
  const l = S('linked', { intent_id: 'L1' }); l.intents = [{ id: 'L1', origin: 'linked', status: 'draft' }]; l.opening.blocked = blk;
  return (J(r) === J(['blocked', 'blocked', 'blocked', 'blocked', 'blocked', 'searching']) && D.openingState(l).state === 'linked'
    && w('none_dry_run').reason === 'العميل غير مربوط بعميل دفترة') || J(r);
});
check('matchReason: a key found in the invoice reference field', () =>
  D.matchReason({ match: { step: 2, by: 'bl', matched: 'BL9', where: 'reference' } }) === 'برقم البوليصة BL9 في حقل المرجع' || D.matchReason({ match: { step: 2, by: 'bl', matched: 'BL9', where: 'reference' } }));
eq('matchReason: reference / old reference (as stored) / container in the notes / B/L in the lines / client + date (a suggestion) / nothing',
  [D.matchReason({ match: { step: 1, by: 'ref', matched: 'CC-2026-000123' } }), D.matchReason({ match: { step: 1, by: 'legacy_ref', matched: 'ABC-123' } }),
    D.matchReason({ match: { step: 2, by: 'container', matched: 'MSKU1234565', where: 'notes' } }), D.matchReason({ match: { step: 2, by: 'bl', matched: 'BL9', where: 'line' } }),
    D.matchReason({ match: { step: 3, by: 'client_date' } }), D.matchReason({ match: { declaration: true } }), D.matchReason({ match: { step: 2, by: 'x' } })],
  ['بمرجع المعاملة CC-2026-000123', 'بمرجع النظام القديم ABC-123', 'برقم الحاوية MSKU1234565 في ملاحظات الفاتورة', 'برقم البوليصة BL9 في أسطر الفاتورة',
    'العميل نفسه وتاريخ قريب من البيان — اقتراح فقط', null, null]);
check('{acct}: the dictionary name by default, the connection label once set, back to the default when cleared; English follows the language', () => {
  const c = context(), K = c.w.MarsaOps.dftKit;
  const a = K.t('op_searching'), name1 = K.setAcct('برنامج الحسابات', 'daftra'), b = K.t('op_searching');
  K.setAcct(null, 'daftra'); const d = K.t('op_mode_search_only');
  LANG = 'en'; const e = K.t('op_mode_search_only'); K.setAcct('  Acc   One  ', 'daftra'); const f = K.t('open_in_acct'); LANG = 'ar';
  return (/في دفترة/.test(a) && name1 === 'برنامج الحسابات' && /في برنامج الحسابات/.test(b) && /في دفترة/.test(d) && /written to Daftra/.test(e) && f === 'Open in Acc One') || [a, b, d, e, f];
});
check('{acct} is filled in one pass: a value that contains "{acct}" is shown as typed; a bad provider falls back to daftra', () => {
  const c = context(), K = c.w.MarsaOps.dftKit;
  K.setAcct('X', 'Bad Provider!');
  const s = K.t('rp_verified_at', { at: '{acct}' });
  K.setAcct(null, 'Bad Provider!');
  return (s === 'ثُبّت في {acct}.' && K.acctName() === 'دفترة') || s;
});

/* ================================================================ DOM: #daftra connection tab */
async function settingsFlow() {
  section('DOM: #daftra «الاتصال» — the three-way mode, the reference proof, the program name and old reference');
  const c = context(), Dc = c.document, calls = [];
  const conn = { id: 'cn', exists: true, mode: 'live', status: 'connected', sync_enabled: true, allow_draft_update: false, allow_product_create: false,
    opening_mode: 'search_only', auto_draft_on_declaration: false, purchase_drafts_enabled: false, provider: 'daftra', provider_label: 'برنامج الحسابات',
    legacy_ref_prefix: null, opening_date_window_days: 10, ref_lookup_verified_at: null,
    capabilities: { 'invoices.search_by_reference': { supported: true, evidence: 'reference search tried; po_number kept on a platform invoice' } },
    account_check: { ok: true, enforced: true } };
  const A = {
    getDaftraConnection: () => ok({ connection: conn, counts: {}, push_ready: true, missing_capabilities: [] }),
    setOpeningMode: (m, why) => { calls.push(['mode', m, why]); return ok(Object.assign({}, conn, { opening_mode: m })); },
    setDaftraWritePolicy: (p, why) => { calls.push(['policy', p, why]); return ok(conn); },
    stampRefLookupVerified: (v, why) => { calls.push(['stamp', v, why]); return ok(conn); },
    saveDaftraConnection: p => { calls.push(['save', p]); return ok(Object.assign({}, conn, p)); }
  };
  const root = Dc.createElement('div'); Dc.body.appendChild(root);
  await c.w.MarsaOps.views.daftra.render(root, makeApi(c, A).api, null); await settle(10);
  const m = root.querySelector('.dft-mode');
  check('the mode row: «بحث فقط» as a coloured pill WITH its text, its explanation, the three choices, the current one marked', () =>
    (m && m.getAttribute('data-mode') === 'search_only' && m.querySelector('.dft-toggle-main [data-tone="info"]') && /بحث فقط/.test(m.querySelector('.dft-toggle-main').textContent)
      && /لا يكتب شيئًا/.test(m.textContent) && m.querySelectorAll('.dft-mode-list li').length === 3 && m.querySelector('li.is-current').getAttribute('data-mode') === 'search_only'
      && !m.querySelector('[data-dft="om-proof-needed"]')) || (m && m.textContent));
  check('{acct} on the settings screen is the connection display name, not a hard-coded «دفترة»', () =>
    (/لا يُرسل شيء إلى برنامج الحسابات/.test(m.textContent) && /يحفظ رقم المرجع/.test(root.querySelector('.dft-proof').textContent)
      && /برنامج الحسابات يحفظ/.test(root.querySelector('.dft-proof').textContent)) || root.querySelector('.dft-proof').textContent);
  root.querySelector('[data-act="dft-opening-mode"]').click(); await settle(10);
  let f = modalForm(Dc);
  check('the change dialog: a select with off / search_only / on (the riskiest «on» is never preselected: search_only stays) and a required reason', () =>
    (J(f.querySelector('select[name="mode"]').options.map(o => o.value)) === J(['off', 'search_only', 'on']) && f.querySelector('select[name="mode"]').value === 'search_only'
      && !!f.querySelector('[name="reason"]')) || f.textContent);
  setField(f, 'mode', 'search_only'); setField(f, 'reason', 'بلا تغيير'); await submit(f);
  check('choosing the current mode again is refused before any call', () => (!calls.some(x => x[0] === 'mode') && /اختر وضعًا غير الوضع الحالي/.test(f.textContent)) || J(calls));
  setField(f, 'mode', 'on'); setField(f, 'reason', 'x'); await submit(f);
  check('a too short reason is refused', () => !calls.some(x => x[0] === 'mode') || J(calls));
  setField(f, 'reason', 'بعد أسبوعين من البحث فقط'); await submit(f);
  check('«بحث ثم مسودة» → setOpeningMode(on, reason) only (no write policy, no connection save)', () =>
    (J(calls) === J([['mode', 'on', 'بعد أسبوعين من البحث فقط']])) || J(calls));
  // the reference proof: probe ok + connected → the stamp is offered
  const proof = root.querySelector('.dft-proof');
  const st = proof.querySelector('[data-act="dft-proof-stamp"]');
  check('the proof line: «غير مُثبت» (grey, with text), the last probe kept the reference, the owner stamp enabled', () =>
    (proof.querySelector('[data-dft="proof-line"]').getAttribute('data-verified') === 'no' && /غير مُثبت/.test(proof.textContent) && proof.querySelector('[data-tone="neutral"]')
      && /أظهر أن برنامج الحسابات يحفظ رقم المرجع/.test(proof.textContent) && st && !st.disabled) || proof.textContent);
  st.click(); await settle(10);
  f = modalForm(Dc); setField(f, 'reason', 'فحص الاتصال أظهر حفظ المرجع'); await submit(f);
  check('stamp → stampRefLookupVerified(true, reason)', () => J(calls.filter(x => x[0] === 'stamp')) === J([['stamp', true, 'فحص الاتصال أظهر حفظ المرجع']]) || J(calls));
  // the program name card
  const an = root.querySelector('.dft-acct-name');
  check('the name card: the display name, «غير مضبوطة» prefix, ± 10 days', () =>
    (/برنامج الحسابات/.test(an.textContent) && /غير مضبوطة/.test(an.textContent) && /± 10 يوم/.test(an.textContent)) || an.textContent);
  an.querySelector('[data-act="dft-acct-name"]').click(); await settle(10);
  f = modalForm(Dc);
  setField(f, 'legacy_ref_prefix', 'abc'); await submit(f);
  check('a prefix without its dash is refused before any call', () => (!calls.some(x => x[0] === 'save') && /ثم شرطة/.test(f.textContent)) || J(calls));
  setField(f, 'legacy_ref_prefix', 'abc-'); setField(f, 'opening_date_window_days', '٧٠'); await submit(f);
  check('a window over 60 days is refused', () => !calls.some(x => x[0] === 'save') || J(calls));
  setField(f, 'opening_date_window_days', '٧'); setField(f, 'provider_label', '  '); await submit(f);
  check('save → saveDaftraConnection({provider_label null (default), legacy_ref_prefix upper case, window as a number}) — never the mode', () =>
    J(calls.filter(x => x[0] === 'save')) === J([['save', { provider_label: null, legacy_ref_prefix: 'ABC-', opening_date_window_days: 7 }]]) || J(calls));
  // verified + an accounts manager (not the owner)
  const conn2 = Object.assign({}, conn, { opening_mode: 'on', ref_lookup_verified_at: '2026-12-08T10:00:00Z', provider_label: null, legacy_ref_prefix: 'ABC-', capabilities: {} });
  const r2 = Dc.createElement('div'); Dc.body.appendChild(r2);
  await c.w.MarsaOps.views.daftra.render(r2, makeApi(c, Object.assign({}, A, { getDaftraConnection: () => ok({ connection: conn2, counts: {} }) }), { roleSets: ['finRead', 'billAdmin'] }).api, null); await settle(10);
  check('a non-owner: no mode change, no stamp / clear; the proof shows «مُثبت» (green, with text) and its date; the default name «دفترة (الافتراضي)»', () =>
    (!r2.querySelector('[data-act="dft-opening-mode"]') && !r2.querySelector('[data-act="dft-proof-stamp"]') && !r2.querySelector('[data-act="dft-proof-clear"]')
      && r2.querySelector('.dft-mode').getAttribute('data-mode') === 'on' && r2.querySelector('.dft-mode [data-tone="warning"]')
      && /مُثبت/.test(r2.querySelector('.dft-proof').textContent) && r2.querySelector('.dft-proof [data-tone="success"]') && /2026-12-08/.test(r2.querySelector('.dft-proof').textContent)
      && /دفترة \(الافتراضي\)/.test(r2.querySelector('.dft-acct-name').textContent) && /ABC-/.test(r2.querySelector('.dft-acct-name').textContent)
      && !!r2.querySelector('[data-act="dft-acct-name"]')) || r2.textContent.slice(-900));
  // owner, mode on, not verified, probe missing → the proof-needed note, the stamp disabled
  const conn3 = Object.assign({}, conn, { opening_mode: 'on', capabilities: {}, status: 'connected' });
  const r3 = Dc.createElement('div'); Dc.body.appendChild(r3);
  await c.w.MarsaOps.views.daftra.render(r3, makeApi(c, Object.assign({}, A, { getDaftraConnection: () => ok({ connection: conn3, counts: {} }) })).api, null); await settle(10);
  const st3 = r3.querySelector('[data-act="dft-proof-stamp"]');
  check('mode on without the proof: a note says the search may stop at «تحقق من الفاتورة»; no probe evidence → the stamp is disabled with why', () =>
    (r3.querySelector('[data-dft="om-proof-needed"]') && /تحقق من الفاتورة/.test(r3.querySelector('[data-dft="om-proof-needed"]').textContent)
      && st3 && st3.disabled && /يتطلب اتصالًا مفحوصًا/.test(st3.getAttribute('title')) && /لم يُظهر بعد/.test(r3.querySelector('.dft-proof').textContent)) || r3.textContent.slice(0, 300));
  // owner, verified → clear
  const r4 = Dc.createElement('div'); Dc.body.appendChild(r4);
  await c.w.MarsaOps.views.daftra.render(r4, makeApi(c, Object.assign({}, A, { getDaftraConnection: () => ok({ connection: conn2, counts: {} }) })).api, null); await settle(10);
  r4.querySelector('[data-act="dft-proof-clear"]').click(); await settle(10);
  f = modalForm(Dc); setField(f, 'reason', 'تغيّر الحساب'); await submit(f);
  check('clear → stampRefLookupVerified(false, reason)', () => J(calls.filter(x => x[0] === 'stamp')[1]) === J(['stamp', false, 'تغيّر الحساب']) || J(calls));
}

/* ================================================================ DOM: the transaction invoices part */
function txData(over) {
  return Object.assign({
    transaction_id: TX, financial_status: 'not_started', stale: false, can: { write: true, approve: true },
    connection: { status: 'connected', mode: 'live', sync_enabled: true, allow_draft_update: false, auto_draft_on_declaration: true, purchase_drafts_enabled: false,
      opening_mode: 'on', provider: 'daftra', provider_label: 'برنامج الحسابات', ref_lookup_verified: true, account_check: { ok: true } },
    intents: [], eligible_charges: [], review_items: [], invoice_candidates: [], purchase_drafts: [],
    opening: { intent_id: null, blocked: null, mode: 'on', eligible: true, search: null, check: null }
  }, over || {});
}
const SRCH = (state, more) => Object.assign({ id: 's1', state, source: 'activation', mode_at_start: 'on', refs: [], steps: {}, decision: {}, candidate_count: 0, intent_id: null, job_status: 'done' }, more || {});
const CAND = (id, state, match, more) => Object.assign({ id, state, source: 'opening_search', external_invoice_id: 'e' + id, daftra_number: 'INV-' + id, client_name: 'عميل',
  client_check: 'ok', fields: {}, match, total: 100, currency: 'SAR', invoice_date: '2026-12-01', remote_state: 'draft' }, more || {});
async function txFlow() {
  section('DOM: the transaction invoices part — the search state, candidates with why, the draft after the review');
  const c = context(), Dc = c.document, calls = [];
  let data = txData();
  const A = {
    txBilling: id => { calls.push(['tb', id]); return ok(data); },
    retryDaftraOpening: (id, o) => { calls.push(['retry', id, o && o.idemKey ? 'key' : null]); return ok({ status: 'searching', search_id: 's2' }); },
    openingCreateAfterReview: (id, why, o) => { calls.push(['create', id, why, o && o.idemKey ? 'key' : null]); return ok({ status: 'queued', intent_id: 'i9', search_id: 's1' }); },
    listDeclarations: () => ok([]), listBLs: () => ok([]), listMovements: () => ok([])
  };
  const sec2 = c.w.MarsaOps.txSections.filter(s => s.id === 'bill-invoices')[0];
  const tx = { id: TX, ref: 'CC-2026-000123', branch_id: 'b1', operational_status: 'customs_declaration', clients: { name_ar: 'عميل' }, containers: [] };
  async function show(d, roleSets) {
    data = d;
    const h = Dc.createElement('div'); Dc.body.appendChild(h);
    const M = makeApi(c, A, roleSets ? { roleSets } : null);
    await sec2.render(h, tx, M.api); await settle(20);
    return { h, M, op: h.querySelector('.dft-opening') };
  }
  // searching
  let v = await show(txData({ opening: Object.assign(txData().opening, { search: SRCH('searching', { decided_at: null }) }) }));
  check('searching: a blue pill «جارٍ البحث» with its sentence naming the program; no retry while it runs', () =>
    (v.op && v.op.getAttribute('data-opening') === 'searching' && v.op.querySelector('[data-tone="info"]') && /جارٍ البحث/.test(v.op.querySelector('[data-tone="info"]').textContent)
      && /جارٍ البحث في برنامج الحسابات عن فاتورة قائمة/.test(v.op.textContent) && /المسودة الافتتاحية في برنامج الحسابات/.test(v.op.textContent)
      && !v.op.querySelector('[data-act="dft-opening-retry"]')) || (v.op && v.op.textContent));
  // linked (issued) — green with the number and the link
  v = await show(txData({ intents: [{ id: 'L1', origin: 'linked', operational_ref: 'CC-2026-000123', purpose: 'final', currency: 'SAR', status: 'issued', sync_state: 'synced',
    external_invoice_id: '55', daftra_number: 'INV-0055', daftra_url: 'https://acme.daftra.com/owner/invoices/view/55', lines: [] }],
  opening: Object.assign(txData().opening, { search: SRCH('linked', { intent_id: 'L1', decision: { reason: 'ref' } }) }) }));
  check('linked: a green pill «مرتبطة» with the issued number, an https link (new tab, noopener), no retry, no create', () => {
    const a = v.op && v.op.querySelector('[data-act="dft-opening-link"]');
    return (v.op.getAttribute('data-opening') === 'linked' && v.op.querySelector('[data-tone="success"]') && /مرتبطة/.test(v.op.querySelector('[data-tone="success"]').textContent)
      && /مرتبطة بفاتورة صادرة في برنامج الحسابات برقم INV-0055/.test(v.op.textContent) && a && a.getAttribute('href') === 'https://acme.daftra.com/owner/invoices/view/55'
      && a.getAttribute('rel') === 'noopener noreferrer' && a.getAttribute('target') === '_blank' && /فتح في برنامج الحسابات/.test(a.textContent)
      && !v.op.querySelector('[data-act="dft-opening-retry"]') && !v.op.querySelector('[data-act="dft-opening-create"]')) || v.op.textContent;
  });
  // candidates (open ones) — yellow «تحقق من الفاتورة», each with why it was found
  const cands = [CAND('1', 'review', { step: 1, by: 'legacy_ref', matched: 'ABC-55', exact: true }), CAND('2', 'open', { step: 2, by: 'container', matched: 'MSKU1234565', where: 'notes' }),
    CAND('3', 'review', { step: 3, by: 'client_date' })];
  const candData = over => txData(Object.assign({ invoice_candidates: cands, review_items: [{ id: 'rv', kind: 'opening_check', status: 'open', details: { reason: 'candidates' } }],
    opening: Object.assign(txData().opening, { search: SRCH('candidates', { candidate_count: 3, decision: { reason: 'multiple_ref' } }), check: { reason: 'candidates' } }) }, over || {}));
  v = await show(candData());
  check('candidates: a yellow descriptive pill «بانتظار تأكيد الفاتورة»; the count; the check hint; no draft button while candidates are open (the wait hint)', () =>
    (v.op.getAttribute('data-opening') === 'candidates' && v.op.querySelector('[data-tone="warning"]') && v.op.querySelector('[data-tone="warning"]').textContent === 'بانتظار تأكيد الفاتورة'
      && /فواتير محتملة في برنامج الحسابات \(3\)/.test(v.op.textContent) && v.op.querySelector('[data-dft="opening-check-hint"]')
      && !v.op.querySelector('[data-act="dft-opening-create"]') && !!v.op.querySelector('[data-dft="opening-create-wait"]')) || v.op.textContent);
  check('each candidate says why: old reference / container in the invoice notes / same client and a near date — a suggestion', () => {
    const r = n => v.h.querySelector('tr[data-cand="' + n + '"] [data-dft="cand-reason"]');
    return (r('1') && r('1').textContent === 'بمرجع النظام القديم ABC-55' && r('1').getAttribute('data-step') === '1'
      && r('2').textContent === 'برقم الحاوية MSKU1234565 في ملاحظات الفاتورة' && r('3').textContent === 'العميل نفسه وتاريخ قريب من البيان — اقتراح فقط'
      && /بحث المسودة التلقائية/.test(v.h.querySelector('tr[data-cand="2"]').textContent) && !!v.h.querySelector('tr[data-cand="2"] [data-act="dft-cand-confirm"]')) || v.h.querySelector('.dft-cands-table').textContent;
  });
  check('nothing failed: no static «فشل … لا يلغي اعتماد البيان» line under the state', () => (!v.op.querySelector('[data-dft="opening-never-undo"]') && !/لا يلغي اعتماد البيان/.test(v.op.textContent)) || v.op.textContent);
  check('the «تحقق من الفاتورة» review item is not repeated in the G5 review list', () => !v.h.querySelector('.bill-tx-review [data-review="rv"]') || 'repeated');
  const toC = v.op.querySelector('[data-act="dft-opening-to-cands"]');
  check('«راجع الفواتير المحتملة (3)» next to the pill; it moves the focus to the first action of the candidates table', () => {
    if (!toC || toC.textContent !== 'راجع الفواتير المحتملة (3)') return toC ? toC.textContent : 'no button';
    const first = v.h.querySelector('.dft-cands-table button');
    let focused = null;
    if (first) first.focus = () => { focused = first; };
    toC.click();
    return (!!first && focused === first) || 'focus';
  });
  // every candidate rejected (only a partial hint left) → an approver may open the draft
  v = await show(candData({ invoice_candidates: [CAND('4', 'partial', { step: 3, by: 'client_date' })] }));
  const cb = v.op.querySelector('[data-act="dft-opening-create"]');
  check('all rejected: the approver sees «فتح مسودة بعد المراجعة»', () => (cb && !v.op.querySelector('[data-dft="opening-create-wait"]')) || v.op.textContent);
  cb.click(); await settle(10);
  let f = modalForm(Dc);
  setField(f, 'reason', ' '); await submit(f);
  check('no reason → nothing sent', () => !calls.some(x => x[0] === 'create') || J(calls));
  setField(f, 'reason', 'الفواتير المقترحة لمعاملات أخرى'); await submit(f);
  check('create → openingCreateAfterReview(tx, reason, key); «queued» toast; refresh', () =>
    (J(calls.filter(x => x[0] === 'create')) === J([['create', TX, 'الفواتير المقترحة لمعاملات أخرى', 'key']]) && v.M.log.toasts.some(t => t[0] === 'success' && /طُلبت المسودة الافتتاحية/.test(t[1]))
      && v.M.log.refresh >= 1) || J([calls, v.M.log.toasts]));
  v = await show(candData({ invoice_candidates: [] }), ['finRead', 'finWrite']);
  check('a writer who is not an approver never gets the draft button', () => !v.op.querySelector('[data-act="dft-opening-create"]') || 'create');
  v = await show(candData({ invoice_candidates: [], connection: Object.assign(txData().connection, { opening_mode: 'search_only' }), opening: Object.assign(candData().opening, { mode: 'search_only' }) }));
  check('search only: never a draft button; the «بحث فقط» note says nothing is written', () =>
    (!v.op.querySelector('[data-act="dft-opening-create"]') && /وضع «بحث فقط»: لا يُكتب شيء في برنامج الحسابات/.test(v.op.querySelector('[data-dft="opening-dry-note"]').textContent)) || v.op.textContent);
  // incomplete — yellow, the open steps, «إعادة البحث»
  v = await show(txData({ opening: Object.assign(txData().opening, { search: SRCH('incomplete', { steps: { 1: { complete: false, error: 'reference_lookup_incomplete' }, 2: { complete: true }, 3: { complete: true } },
    decision: { reason: 'search_incomplete' } }), check: { reason: 'search_incomplete' } }) }));
  check('incomplete: yellow «البحث لم يكتمل», no draft was opened, which step did not complete, «إعادة البحث» for a writer; no candidates button', () =>
    (v.op.getAttribute('data-opening') === 'incomplete' && v.op.querySelector('[data-tone="warning"]').textContent === 'البحث لم يكتمل' && !v.op.querySelector('[data-act="dft-opening-to-cands"]')
      && /لم يكتمل البحث في برنامج الحسابات، فلم تُفتح مسودة/.test(v.op.textContent) && /لم يكتمل: المرجع\./.test(v.op.querySelector('[data-dft="opening-steps"]').textContent)
      && /إعادة البحث/.test(v.op.querySelector('[data-act="dft-opening-retry"]').textContent)) || v.op.textContent);
  v.op.querySelector('[data-act="dft-opening-retry"]').click(); await settle(10);
  check('retry → retryDaftraOpening(tx, key); «searching» explained', () =>
    (J(calls.filter(x => x[0] === 'retry')) === J([['retry', TX, 'key']]) && v.M.log.toasts.some(t => t[0] === 'success' && /بدأ البحث من جديد/.test(t[1]))) || J(v.M.log.toasts));
  v = await show(txData({ opening: Object.assign(txData().opening, { search: SRCH('failed', { job_status: 'dead' }) }) }), ['finRead']);
  check('failed (a reader): yellow «تحقق من الفاتورة», the search failed, no retry for a reader', () =>
    (v.op.getAttribute('data-opening') === 'incomplete' && /تعذر البحث في برنامج الحسابات/.test(v.op.textContent) && !v.op.querySelector('[data-act="dft-opening-retry"]')) || v.op.textContent);
  // dry run
  v = await show(txData({ connection: Object.assign(txData().connection, { opening_mode: 'search_only' }),
    opening: Object.assign(txData().opening, { mode: 'search_only', search: SRCH('none_dry_run', { mode_at_start: 'search_only', decision: { reason: 'none_found' } }) }) }));
  check('search only, nothing found: «بحث فقط» pill, «كانت ستُفتح مسودة؛ لم يُرسل شيء», the mode note', () =>
    (v.op.getAttribute('data-opening') === 'dry_run' && /بحث فقط/.test(v.op.querySelector('[data-tone="info"]').textContent) && /كانت ستُفتح مسودة؛ لم يُرسل شيء/.test(v.op.textContent)
      && !!v.op.querySelector('[data-dft="opening-dry-note"]') && !!v.op.querySelector('[data-act="dft-opening-retry"]')) || v.op.textContent);
  // none (grey) / not eligible / off
  v = await show(txData());
  check('no search yet (eligible): a grey pill «لا فاتورة بعد» with its sentence; a writer can start the search', () =>
    (v.op.getAttribute('data-opening') === 'none' && /لا فاتورة بعد/.test(v.op.querySelector('[data-tone="neutral"]').textContent)
      && /يُبحث أولًا في برنامج الحسابات/.test(v.op.textContent) && !!v.op.querySelector('[data-act="dft-opening-retry"]')) || v.op.textContent);
  v = await show(txData({ opening: Object.assign(txData().opening, { eligible: false }) }));
  check('not «نشطة» yet: no retry button (the server would refuse not_eligible)', () => !v.op.querySelector('[data-act="dft-opening-retry"]') || 'retry');
  v = await show(txData({ connection: Object.assign(txData().connection, { opening_mode: 'off', auto_draft_on_declaration: false }), opening: Object.assign(txData().opening, { mode: 'off' }) }));
  check('mode off with no search / intent / block: the opening block is not shown', () => !v.op || v.op.textContent);
  check('the state pill always carries a text (never a colour alone)', () => {
    const pills = Dc.body.querySelectorAll('.dft-opening .dft-opening-state [data-tone]');
    return (pills.length >= 8 && pills.every(p => String(p.textContent).trim().length > 2)) || pills.length;
  });
}

/* ================================================================ the declaration note */
async function noteFlow() {
  section('the opening note of the declaration screens (dftKit.openingNote)');
  const c = context(), K = c.w.MarsaOps.dftKit;
  const conn = { opening_mode: 'on', provider_label: 'برنامج الحسابات' };
  const DATA = {
    linked: { connection: conn, opening: { mode: 'on', search: { state: 'linked', intent_id: 'L', decision: {} } }, intents: [{ id: 'L', daftra_number: 'INV-9', status: 'draft' }] },
    searching: { connection: conn, opening: { mode: 'on', search: { state: 'searching' } }, intents: [] },
    check: { connection: conn, opening: { mode: 'on', search: { state: 'incomplete', decision: {} } }, intents: [] },
    dry: { connection: { opening_mode: 'search_only' }, opening: { mode: 'search_only', search: { state: 'none_dry_run', decision: {} } }, intents: [] },
    off: { connection: { opening_mode: 'off' }, opening: { mode: 'off' }, intents: [] }
  };
  const A = { txBilling: id => ok(DATA[id]) };
  const notes = Object.keys(DATA).map(id => K.openingNote(A, id));
  await settle(10);
  eq('linked / searching / check / dry run / off — the note names the program from the connection (default «دفترة» when unset)', notes.map(n => n.textContent), [
    'برنامج الحسابات: وُجدت فاتورة (INV-9) ورُبطت بالمعاملة.', 'برنامج الحسابات: جارٍ البحث عن فاتورة قائمة قبل فتح المسودة.',
    'برنامج الحسابات: تحقق من الفاتورة — راجع قسم الفواتير في المعاملة.', 'دفترة: بحث فقط — لا فاتورة سابقة، وكانت ستُفتح مسودة.',
    'دفترة: المسودة التلقائية مطفأة لهذه المؤسسة؛ لا شيء يُرسل.']);
}

(async function main() {
  try {
    await settingsFlow();
    await txFlow();
    await noteFlow();
  } catch (e) { fail++; fails.push('flow threw: ' + (e && e.stack || e)); }
  section('no network');
  check('no fetch / XMLHttpRequest during the whole suite', () => FETCH === 0 || FETCH);
  console.log('\n' + (fail ? 'FAILED' : 'OK') + ': ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log(fails.map(x => '  - ' + x).join('\n')); process.exit(1); }
})();
