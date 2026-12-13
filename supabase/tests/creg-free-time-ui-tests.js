#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 2 UI tests: «قواعد الحاويات» (#container_rules, assets/js/ops/container-rules.js) and the «آخر يوم
  مجاني» block of the transaction screen (assets/js/ops/tx-return.js). Pure Node, no database, no network (vm +
  supabase/tests/lib/fake-dom.js + the real MarsaOps.ui kit of assets/js/ops/alerts.js). Every number is invented.

  Covers: ES5 + no innerHTML + no Arabic in the code of the new view; wiring (admin.html order, sw.js precache + VERSION,
  app-shell NAV + fallback labels, admin.js NAV_ORDER / NAV_GROUPS / loadLabels domains, plat-chrome settings group); the
  crul_* / lt_* / value-list keys in ar AND en with the same {vars}, digits 0-9 only, no platform name; the pure payloads
  (rule, follow-up hours, discharge time in Riyadh, agent date, colour); DOM of #container_rules (owner adds with a reason,
  «does the discharge day count» never defaulted, hide needs a reason, non-owner read only, the «not updated» hours keep the
  stored escalation hours); DOM of the transaction block (hidden without the RPC, yellow on conflict, the original deadline
  next to the extension, no amount for ops, the amount for finance, discharge → +03:00, agent date, recompute with a reason,
  the return deadline written ONLY on the «اعتماد» press through the existing deadline save).

  usage:  NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/creg-free-time-ui-tests.js [/path/to/marsa-website] [--quiet]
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

const VIEW = rd('assets/js/ops/container-rules.js'), ALERTS = rd('assets/js/ops/alerts.js'), OPSD = rd('assets/i18n/ops.js');
const TXR = rd('assets/js/ops/tx-return.js'), TXA = rd('assets/js/ops/tx-appt.js'), APPTD = rd('assets/i18n/appt.js');
const SUPA = rd('assets/js/supa.js'), HTML = rd('admin.html'), SW = rd('sw.js'), SHELL = rd('assets/js/app-shell.js'), ADMIN = rd('assets/js/admin.js');
const CHROME = rd('assets/js/plat-chrome.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/* ------------------------------------------------------------ static */
section('static: ES5, safe DOM, wiring');
[['container-rules.js', VIEW], ['tx-return.js', TXR]].forEach(([n, src]) => {
  check(n + ': IIFE + strict, ES5 only, no innerHTML / outerHTML / insertAdjacentHTML / document.write, no block function declaration', () => {
    const s = strip(src);
    return (/^\(function \(/m.test(s) && /'use strict';/.test(s) && !/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s) && !/\bclass\s+\w/.test(s)
      && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s) && !/\n[ ]{8,}function \w+\(/.test(s.slice(s.indexOf('function ltItem')))) || 'not ES5 / uses HTML';
  });
});
check('container-rules.js: no Arabic text in the code (strings come from assets/i18n/ops.js)', () => {
  const s = strip(VIEW);
  return !/[\u0600-\u06FF]/.test(s) || (s.match(/.{0,30}[\u0600-\u06FF].{0,30}/) || [''])[0];
});
check('container-rules.js: only the rule / settings calls (no container, deadline or money write)', () => {
  const calls = []; const re = /U\.call\(api, '([A-Za-z]+)'/g; let m;
  while ((m = re.exec(VIEW))) calls.push(m[1]);
  // + phase 3 (20261225000100): the ready-made message texts (read + the owner's edit / reset)
  const allowed = ['listFreeTimeRules', 'saveFreeTimeRule', 'setFreeTimeRuleActive', 'getCregRules', 'setCregRules', 'getCregTemplates', 'setCregTemplate'];
  return (calls.length === 8 && calls.every(c => allowed.includes(c))) || J(calls);
});
check('tx-return.js: the return deadline is written only by the «اعتماد» press through saveEmptyReturnDeadline (2 calls in the file: the old save + adopt); no send path', () =>
  ((TXR.match(/call\(api, 'saveEmptyReturnDeadline'/g) || []).length === 2 && /data-lt': 'adopt'[\s\S]{0,300}call\(api, 'saveEmptyReturnDeadline', c\.id, plan\)/.test(TXR)
    && !/updateContainer|setContainerReturn|sendMsgReply|smtp/i.test(TXR)) || 'deadline');
check('admin.html: container-rules.js after containers-register.js and alerts.js, before admin.js', () => {
  const i = f => HTML.indexOf(f);
  return (i('assets/js/ops/container-rules.js') > i('assets/js/ops/containers-register.js') && i('assets/js/ops/container-rules.js') > i('assets/js/ops/alerts.js')
    && i('assets/js/ops/container-rules.js') < i('assets/js/admin.js') && i('assets/js/ops/containers-register.js') > 0) || 'order';
});
check('sw.js: container-rules.js precached; VERSION bumped (≠ 2026-12-13.3) with a comment that starts "owner: "', () => {
  const m = /var VERSION = '([^']+)';\s+\/\/ (.*)/.exec(SW);
  return (SW.includes("'assets/js/ops/container-rules.js'") && !!m && m[1] !== '2026-12-13.3' && /^owner: /.test(m[2]) && /قواعد الحاويات/.test(m[2])) || J(m && m[1]);
});
check('app-shell.js NAV after attention_rules (allow R.staff) + fallback labels ar / en; admin.js NAV_ORDER / settings group; plat-chrome settings group', () =>
  (/\{ id: 'attention_rules', [^\n]*\n[^\n]*\n\s*\{ id: 'container_rules', key: 'ops\.nav_container_rules', href: 'admin\.html#container_rules', icon: 'container', allow: R\.staff \}/.test(SHELL)
    && (SHELL.match(/'ops\.nav_container_rules': '[^']+'/g) || []).length === 2
    && /'attention_rules', 'container_rules', 'audit', 'changes', 'errors', 'legacy_import'\];/.test(ADMIN)
    && /\{ id: 'settings', items: \[[^\]]*'attention_rules', 'container_rules', 'audit'/.test(ADMIN)
    && /\{ id: 'settings', items: \[[^\]]*'attention_rules', 'container_rules', 'audit'/.test(CHROME)) || 'nav');
check('admin.js loadLabels reads the five new status_labels domains (the value lists are settings, not code)', () =>
  ['free_time_kind', 'free_time_start_event', 'agent_confirm_kind', 'discharge_source', 'extension_type'].every(d => new RegExp("function loadLabels\\(\\) \\{[\\s\\S]{0,900}'" + d + "'").test(ADMIN)) || 'labels');
check('supa.js: the phase-2 wrappers exist and are exported', () => {
  const names = ['containersRegister', 'listFreeTimeRules', 'saveFreeTimeRule', 'setFreeTimeRuleActive', 'setContainerDischarge', 'recomputeContainerLfd',
    'setContainerAgentLfd', 'correctContainerLfdOriginal', 'setExtensionTerms', 'setExtensionCharge', 'txFreeTime', 'getCregRules', 'setCregRules'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SUPA) || !new RegExp(n + ': ' + n).test(SUPA));
  return miss.length === 0 || miss;
});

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
check('ops crul_* + creg_lfd_* + creg_kpi_(lfd_conflict|no_lfd) + the value lists + nav_container_rules: ar = en, no empty value, same {vars}', () => {
  const re = /^(crul_|creg_lfd_|creg_kpi_lfd_conflict$|creg_kpi_no_lfd$|creg_x_lfd_|nav_container_rules$|free_time_kind_|free_time_start_event_|agent_confirm_kind_|discharge_source_|extension_type_)/;
  const ak = Object.keys(D.ar).filter(k => re.test(k)).sort(), ek = Object.keys(D.en).filter(k => re.test(k)).sort();
  const bad = ak.filter(k => !String(D.ar[k]).trim() || !String(D.en[k] || '').trim() || vs(D.ar[k]) !== vs(D.en[k]));
  return (ak.length > 100 && J(ak) === J(ek) && bad.length === 0) || J({ ar: ak.length, en: ek.length, bad });
});
check('appt lt_* keys: ar = en, no empty value, same {vars}; every literal T(\'lt_…\') of tx-return.js exists', () => {
  const ak = Object.keys(dicts.ar).filter(k => /^appt\.lt_/.test(k)), ek = Object.keys(dicts.en).filter(k => /^appt\.lt_/.test(k));
  const bad = ak.filter(k => dicts.en[k] == null || !String(dicts.ar[k]).trim() || vs(dicts.ar[k]) !== vs(dicts.en[k]));
  const miss = []; const re = /\b(?:T|ltSay)\('(lt_[a-z_]+)'/g; let m;
  while ((m = re.exec(TXR))) if (dicts.ar['appt.' + m[1]] == null) miss.push(m[1]);
  ['lt_ext_free', 'lt_ext_paid', 'lt_ext_untyped', 'lt_e_time', 'lt_e_time_format', 'lt_e_date', 'lt_e_kind', 'lt_e_reason'].forEach(k => { if (dicts.ar['appt.' + k] == null) miss.push(k); });
  return (ak.length > 40 && ak.length === ek.length && bad.length === 0 && miss.length === 0) || J({ ar: ak.length, en: ek.length, bad, miss });
});
check('every t(\'…\') key of container-rules.js exists (+ the crul_bad_<field> family)', () => {
  const need = new Set(); const re = /\bt\('([a-z_]+)'/g; let m;
  while ((m = re.exec(VIEW))) if (!/_$/.test(m[1])) need.add(m[1]);
  ['agent_party_id', 'free_days', 'counts_discharge_day', 'kind', 'start_event', 'source_text', 'seen_on', 'valid_from', 'valid_to', 'container_type', 'not_updated_hours'].forEach(f => need.add('crul_bad_' + f));
  const miss = [...need].filter(k => D.ar[k] == null || D.en[k] == null);
  return miss.length === 0 || miss;
});
check('digits 0-9 only (no Arabic-Indic digit) and no platform name in the new strings', () => {
  const keys = Object.keys(D.ar).filter(k => /^(crul_|creg_lfd_)/.test(k)).map(k => D.ar[k] + D.en[k])
    .concat(Object.keys(dicts.ar).filter(k => /^appt\.lt_/.test(k)).map(k => dicts.ar[k] + dicts.en[k]));
  const bad = keys.filter(s => /[\u0660-\u0669\u06F0-\u06F9]/.test(s) || /مرسى|مرساة|MARSA/i.test(s));
  return bad.length === 0 || bad;
});

/* ------------------------------------------------------------ context */
const tick = () => new Promise(r => setTimeout(r, 0));
async function settle(n) { for (let i = 0; i < (n || 30); i++) await tick(); }
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const w = { MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, addEventListener() {}, removeEventListener() {}, innerWidth: 1366 };
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); }, CustomEvent: function (t) { this.type = t; } };
  vm.createContext(c);
  vm.runInContext(OPSD, c, { filename: 'ops.js' }); vm.runInContext(ALERTS, c, { filename: 'alerts.js' }); vm.runInContext(VIEW, c, { filename: 'container-rules.js' });
  return { document, w };
}
const P = context().w.MarsaOps.views.container_rules._pure;

/* ------------------------------------------------------------ pure */
section('pure: container-rules.js');
const AG = '000000a9-0000-4000-8000-0000000000a9';
const good = { agent_party_id: AG, kind: 'combined', free_days: '5', counts_discharge_day: 'yes', start_event: 'discharge', source_text: 'تعميم اختبار 1', seen_on: '2026-11-01',
  port_code: 'sajed', container_type: '40 ft', line_label: '', valid_from: '', valid_to: '', notes: '' };
check('rulePayload: a full rule → the RPC payload (port upper-cased, type without spaces, days a number, the discharge-day answer a boolean)', () => {
  const r = P.rulePayload(good, 'rid');
  return J(r.rule) === J({ agent_party_id: AG, kind: 'combined', free_days: 5, counts_discharge_day: true, start_event: 'discharge', source_text: 'تعميم اختبار 1',
    seen_on: '2026-11-01', line_label: null, port_code: 'SAJED', container_type: '40FT', valid_from: null, valid_to: null, notes: null, id: 'rid' }) || J(r);
});
check('rulePayload: the discharge-day answer is REQUIRED (no default), the source + seen date required, 0..365 days, the valid period ordered', () => {
  const e = o => P.rulePayload(Object.assign({}, good, o)).error;
  return (e({ counts_discharge_day: '' }) === 'counts_discharge_day' && e({ source_text: 'ab' }) === 'source_text' && e({ seen_on: '' }) === 'seen_on'
    && e({ free_days: '366' }) === 'free_days' && e({ free_days: '-1' }) === 'free_days' && e({ free_days: '2.5' }) === 'free_days'
    && e({ valid_from: '2026-12-10', valid_to: '2026-12-01' }) === 'valid_to' && e({ agent_party_id: '' }) === 'agent_party_id'
    && P.rulePayload(Object.assign({}, good, { free_days: '0', counts_discharge_day: 'no' })).rule.free_days === 0) || 'validation';
});
check('cregOverrides: empty hours → the key removed, the stored escalation hours kept; 1..2160 whole hours only', () => {
  const st = { not_updated_hours: 24, escalation_hours: [96, 48, 12] };
  const a = P.cregOverrides(st, ''), b = P.cregOverrides(st, '36'), c = P.cregOverrides(st, '0'), d = P.cregOverrides(st, '2161'), e = P.cregOverrides({}, '1.5');
  return (J(a.rules) === J({ escalation_hours: [96, 48, 12] }) && J(b.rules) === J({ escalation_hours: [96, 48, 12], not_updated_hours: 36 })
    && !!c.error && !!d.error && !!e.error) || J({ a, b, c, d, e });
});
check('lfdExample: discharge day counted → start + n − 1; not counted → start + n', () =>
  (P.lfdExample(5, true) === 4 && P.lfdExample(5, false) === 5 && P.lfdExample(0, false) === 0) || 'example');

/* ------------------------------------------------------------ DOM: #container_rules */
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, field) => Promise.resolve({ data: null, error: { code, field, message: code } });
const txt = n => (n && n.textContent) || '';
const RULE = { id: 'r1', agent_party_id: AG, agent_name_ar: 'تجريبي — وكيل <b>أ</b>', agent_name_en: 'Agent A', line_label: 'خط اختبار', port_code: null, container_type: null,
  kind: 'combined', free_days: 5, counts_discharge_day: true, start_event: 'discharge', source_text: 'تعميم اختبار 1', seen_on: '2026-11-01', valid_from: null, valid_to: null, is_active: true };
function rulesApi(st, roles) {
  const rc = [];
  const A = {
    listFreeTimeRules: f => { rc.push(['list', f]); return ok({ items: st.items, agents: st.agents, can_edit: st.can }); },
    saveFreeTimeRule: (r, reason) => { rc.push(['save', JSON.parse(J(r)), reason]); return st.saveErr ? err(st.saveErr[0], st.saveErr[1]) : ok(r); },
    setFreeTimeRuleActive: (id, a, reason) => { rc.push(['active', id, a, reason]); return ok({ id, is_active: a }); },
    getCregRules: () => { rc.push(['get']); return ok({ rules: { not_updated_hours: null, escalation_hours: [72, 48, 24] }, overrides: st.over || {}, can_edit: st.can }); },
    setCregRules: (r, reason) => { rc.push(['setc', JSON.parse(J(r)), reason]); return ok({ rules: Object.assign({ escalation_hours: [72, 48, 24] }, r), overrides: r, can_edit: true }); }
  };
  const toasts = [];
  return { rc, toasts, api: { orgId: 'org', roles: roles || ['admin'], MarsaApi: A, can: () => true, label: (d, c) => c, codes: d => null, fmtDate: v => String(v),
    toast: (m, t) => toasts.push([t, m]) } };
}
async function showRules(st, roles) {
  const ctx = context();
  const v = ctx.w.MarsaOps.views.container_rules; v._reset();
  const a = rulesApi(st, roles);
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  await v.render(root, a.api); await settle(20);
  return Object.assign({ ctx, root }, a);
}
function modal(ctx) { return ctx.document.body.querySelector('.ops-modal-backdrop'); }
function setField(m, name, value) { const n = m.querySelector('[name="' + name + '"]'); n.value = value; return n; }

(async function main() {
  section('DOM: #container_rules');
  {
    const v = await showRules({ items: [], agents: [{ id: AG, name_ar: 'تجريبي — وكيل أ' }], can: true });
    check('empty: the empty state says nothing is seeded; owner sees «إضافة قاعدة»; the follow-up card shows the aging fallback and 72 / 48 / 24', () =>
      (txt(v.root).includes(D.ar.crul_empty_title) && txt(v.root).includes(D.ar.crul_add) && txt(v.root).includes(D.ar.crul_stale_aging) && txt(v.root).includes('72 / 48 / 24')) || txt(v.root).slice(0, 300));
    v.root.querySelectorAll('button').filter(b => txt(b) === D.ar.crul_add)[0].click(); await settle(5);
    const m = modal(v.ctx);
    check('the add dialog: «هل يُحسب يوم التفريغ؟» starts EMPTY (no default)', () => (!!m && m.querySelector('[name="counts_discharge_day"]').value === '') || 'dialog');
    ['agent_party_id', AG, 'kind', 'combined', 'free_days', '5', 'start_event', 'discharge', 'source_text', 'تعميم اختبار 1', 'seen_on', '2026-11-01']
      .reduce((a, x, i, arr) => { if (i % 2 === 0) setField(m, x, arr[i + 1]); return a; }, 0);
    m.querySelector('form').dispatch('submit'); await settle(10);
    check('submit without the discharge-day answer and without a reason → stays open, nothing saved', () =>
      (!!modal(v.ctx) && !v.rc.some(x => x[0] === 'save')) || J(v.rc));
    setField(m, 'counts_discharge_day', 'no'); setField(m, 'reason', 'من تعميم الخط');
    m.querySelector('form').dispatch('submit'); await settle(20);
    const s = v.rc.filter(x => x[0] === 'save')[0];
    check('saved through saveFreeTimeRule with the reason; the list reloads', () =>
      (s && s[1].counts_discharge_day === false && s[1].free_days === 5 && s[2] === 'من تعميم الخط' && v.rc.filter(x => x[0] === 'list').length === 2 && !modal(v.ctx)) || J(v.rc));
  }
  {
    const v = await showRules({ items: [RULE], agents: [{ id: AG, name_ar: 'x' }], can: true, over: { escalation_hours: [96, 48, 12] } });
    const tr = v.root.querySelector('table tbody tr');
    check('the rule row: agent name as text (markup not parsed), days LTR, the source + the date it was seen, the example line', () =>
      (txt(tr).includes('تجريبي — وكيل <b>أ</b>') && !tr.querySelector('b') && tr.querySelector('bdi[dir="ltr"]') && txt(tr).includes('تعميم اختبار 1')
        && txt(tr).includes(D.ar.crul_seen_on.replace('{d}', '2026-11-01')) && txt(tr).includes(D.ar.crul_counts_yes)) || txt(tr));
    tr.querySelectorAll('button').filter(b => txt(b) === D.ar.crul_hide)[0].click(); await settle(5);
    const m = modal(v.ctx);
    m.querySelector('form').dispatch('submit'); await settle(5);
    const noReason = !v.rc.some(x => x[0] === 'active');
    setField(m, 'reason', 'انتهى التعميم'); m.querySelector('form').dispatch('submit'); await settle(20);
    check('hide = setFreeTimeRuleActive(false) only with a reason; nothing is deleted', () =>
      (noReason && J(v.rc.filter(x => x[0] === 'active')[0]) === J(['active', 'r1', false, 'انتهى التعميم']) && !/delete/i.test(strip(VIEW).replace(/deleted/g, ''))) || J(v.rc));
    const inp = v.root.querySelector('#ops-crul-hours'), rs = v.root.querySelector('#ops-crul-reason');
    inp.value = '12'; rs.value = 'متابعة أسرع';
    v.root.querySelectorAll('button').filter(b => txt(b) === D.ar.crul_limits_save)[0].click(); await settle(10);
    const sc = v.rc.filter(x => x[0] === 'setc')[0];
    check('«لم تُحدَّث» hours saved with the reason; the stored escalation hours are kept', () =>
      (sc && J(sc[1]) === J({ escalation_hours: [96, 48, 12], not_updated_hours: 12 }) && sc[2] === 'متابعة أسرع') || J(v.rc));
  }
  {
    const v = await showRules({ items: [RULE], agents: [], can: false }, ['clearance_staff']);
    check('non-owner staff: read only (no add / edit / hide, no hours input), the owner-only note; no agent → the hint to add one in parties', () =>
      (!v.root.querySelectorAll('button').some(b => [D.ar.crul_add, D.ar.edit, D.ar.crul_hide].includes(txt(b))) && !v.root.querySelector('#ops-crul-hours')
        && txt(v.root).includes(D.ar.crul_owner_only) && txt(v.root).includes(D.ar.crul_no_agents)) || txt(v.root).slice(0, 300));
  }

  /* ------------------------------------------------------------ the transaction block */
  section('pure + DOM: «آخر يوم مجاني» in the transaction screen (tx-return.js)');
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
    const w2 = { MarsaI18n: I18N, document, open: () => null, navigator: {} };
    const c2 = { window: w2, document, navigator: w2.navigator, FileReader: function () {}, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN,
      Promise, setTimeout, clearTimeout, encodeURIComponent };
    w2.window = w2; vm.createContext(c2);
    vm.runInContext(APPTD, c2); vm.runInContext(TXA, c2); vm.runInContext(TXR, c2);
    return { document, w2 };
  }
  const TR = txContext().w2.MarsaOps.txReturn.pure;
  check('dischargePayload: Riyadh local time → +03:00; a date without a time refused; empty clears', () => {
    const a = TR.dischargePayload({ at: '2026-11-10T21:30', source: 'eir' }), b = TR.dischargePayload({ at: '2026-11-10' }), c = TR.dischargePayload({ at: '' });
    return (J(a) === J({ discharged_at: '2026-11-10T21:30:00+03:00', discharge_source: 'eir' }) && b.error === 'lt_e_time' && J(c) === J({ discharged_at: null })) || J({ a, b, c });
  });
  check('agentLfdPayload: a date needs how it was confirmed; empty clears; lfdTone yellow on conflict, green when agreed, muted when unknown', () => {
    const a = TR.agentLfdPayload({ date: '2026-11-15' }), b = TR.agentLfdPayload({ date: '2026-11-15', kind: 'verbal', note: ' هاتف ' }), c = TR.agentLfdPayload({ date: '' });
    return (a.error === 'lt_e_kind' && J(b) === J({ agent_lfd: '2026-11-15', confirm_kind: 'verbal', note: 'هاتف' }) && J(c) === J({ agent_lfd: null })
      && TR.lfdTone({ plan_lfd: 'x', lfd_conflict: true }) === 'warning' && TR.lfdTone({ plan_lfd: 'x' }) === 'success' && TR.lfdTone({}) === 'muted') || J({ a, b, c });
  });
  const TX = { id: 'tx1', ref: 'MRS-2026-000099', branch_id: 'b', operational_status: 'empty_return' };
  const C1 = 'c1', C2 = 'c2';
  function ftData(o) {
    return Object.assign({ can_write: true, can_correct: false, fin: false, fin_write: false, containers: [
      { id: C1, container_no: 'TSTU1234568', return_status: 'pending', return_deadline: '2026-11-20', agent: { id: AG, name_ar: 'تجريبي — وكيل أ' },
        free_time: { discharged_at: '2026-11-09T18:30:00Z', discharge_source: 'eir', computed_lfd: '2026-11-13', agent_lfd: '2026-11-15', agent_confirm_kind: 'verbal',
          plan_lfd: '2026-11-13', lfd_conflict: true, original_lfd: '2026-11-13',
          rule: { free_days: 5, counts_discharge_day: true, source_text: 'تعميم اختبار 1', seen_on: '2026-11-01' } },
        rule_now: { id: 'r1' }, rule_changed: true,
        extensions: [{ request_id: 'rq1', type: 'paid', from: '2026-11-13', to: '2026-11-20', charge: { amount: 10, currency: 'SAR' } }] },
      { id: C2, container_no: 'TSTU7654320', return_status: 'pending', return_deadline: null, agent: null, free_time: {}, rule_now: null, rule_changed: false, extensions: [] }
    ] }, o || {});
  }
  function txApi(document, st) {
    const rc = [], toasts = [];
    const A = {
      listEmptyReturnProofs: () => ok({ proofs: [], readiness: {} }), listContainers: () => ok([{ id: C1, container_no: 'TSTU1234568', return_status: 'pending' }, { id: C2, container_no: 'TSTU7654320', return_status: 'pending' }]),
      listDocuments: () => ok([]), aiAccess: () => ok({ can_use: false }), listReturnExtensions: () => ok({ items: [], total: 0 }),
      txFreeTime: id => { rc.push(['ft', id]); return ok(st.data); },
      setContainerDischarge: (id, p) => { rc.push(['discharge', id, p]); return ok({}); },
      setContainerAgentLfd: (id, p) => { rc.push(['agent', id, p]); return ok({}); },
      recomputeContainerLfd: (id, r) => { rc.push(['recompute', id, r]); return ok({}); },
      saveEmptyReturnDeadline: (id, d) => { rc.push(['deadline', id, d]); return ok({}); },
      setExtensionTerms: (id, p) => { rc.push(['terms', id, p]); return ok({}); },
      setExtensionCharge: (id, p) => { rc.push(['charge', id, p]); return ok({}); }
    };
    if (st.noRpc) delete A.txFreeTime;
    let refresh = 0;
    const api = { el: opsEl(document), can: () => true, cancelled: false, orgId: 'org', fmtDate: v => String(v), errText: e => e.code, isEn: () => false,
      label: (d, c) => c, MarsaApi: A, toast: (m, t) => toasts.push([t, m]), confirm: () => Promise.resolve(true), refresh: () => { refresh++; }, newIdemKey: () => 'k' };
    return { api, rc, toasts, refreshes: () => refresh };
  }
  async function showTx(st) {
    const ctx = txContext();
    const sec2 = ctx.w2.MarsaOps.txSections.filter(x => x.id === 'empty_return')[0];
    const a = txApi(ctx.document, st);
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    await sec2.render(root, TX, a.api); await settle(20);
    return Object.assign({ ctx, root }, a);
  }
  const A = k => dicts.ar['appt.' + k];
  {
    const v = await showTx({ data: ftData(), noRpc: true });
    check('without the RPC (migration not applied): no «آخر يوم مجاني» block, the rest of the section works', () =>
      (!v.root.querySelector('#tx-lfd') && !!v.root.querySelector('.appt-er-ctrs')) || 'block shown');
  }
  {
    const v = await showTx({ data: ftData() });
    const it = v.root.querySelector('[data-ctr="c1"]'), it2 = v.root.querySelector('[data-ctr="c2"]');
    check('loading writes nothing: no deadline / discharge / agent call on render', () =>
      (!v.rc.some(x => ['deadline', 'discharge', 'agent', 'recompute', 'terms', 'charge'].includes(x[0]))) || J(v.rc));
    check('a conflict: yellow badge with the plan date; the computed and the agent dates both shown with the rule source; the original deadline next to the extension (type + period); no amount for ops', () =>
      (!!it && !!it.querySelector('.badge-warning') && txt(it).includes(A('lt_plan_check').replace('{d}', '2026-11-13')) && txt(it).includes('2026-11-15')
        && txt(it).includes('تعميم اختبار 1') && txt(it).includes(A('lt_original')) && txt(it).includes(A('lt_ext_paid')) && txt(it).includes('2026-11-13 \u2192 2026-11-20')
        && !txt(it).includes('SAR') && txt(it).includes(A('lt_rule_changed'))) || txt(it));
    check('no agent on the B/L and no rule: «لا وكيل» + «لا قاعدة», the date unknown (muted), never a guess', () =>
      (txt(it2).includes(A('lt_no_agent')) && txt(it2).includes(A('lt_no_rule')) && txt(it2).includes(A('lt_plan_unknown')) && !!it2.querySelector('.badge-muted')) || txt(it2));
    // discharge form
    it.querySelectorAll('button').filter(b => b.getAttribute('data-lt') === 'discharge')[0].click(); await settle(5);
    let f = v.root.querySelector('[data-ctr="c1"] [data-form="discharge"]');
    f.querySelector('input').value = '2026-11-09T21:30'; f.querySelector('select').value = 'port_system';
    f.querySelectorAll('button').filter(b => txt(b) === A('lt_save'))[0].click(); await settle(10);
    check('«وقت التفريغ» → setContainerDischarge with the Riyadh time (+03:00) and the source', () =>
      J(v.rc.filter(x => x[0] === 'discharge')[0]) === J(['discharge', 'c1', { discharged_at: '2026-11-09T21:30:00+03:00', discharge_source: 'port_system' }]) || J(v.rc));
  }
  {
    const v = await showTx({ data: ftData() });
    const it = () => v.root.querySelector('[data-ctr="c1"]');
    it().querySelectorAll('button').filter(b => b.getAttribute('data-lt') === 'recompute')[0].click(); await settle(5);
    let f = it().querySelector('[data-form="recompute"]');
    f.querySelectorAll('button').filter(b => txt(b) === A('lt_save'))[0].click(); await settle(5);
    const before = v.rc.filter(x => x[0] === 'recompute').length;
    f = it().querySelector('[data-form="recompute"]');
    f.querySelector('textarea').value = 'تغيّر التعميم';
    f.querySelectorAll('button').filter(b => txt(b) === A('lt_save'))[0].click(); await settle(10);
    check('«إعادة الحساب» needs a reason (refused without), then recomputeContainerLfd(reason)', () =>
      (before === 0 && J(v.rc.filter(x => x[0] === 'recompute')[0]) === J(['recompute', 'c1', 'تغيّر التعميم'])) || J(v.rc));
    const ad = it().querySelectorAll('button').filter(b => b.getAttribute('data-lt') === 'adopt')[0];
    ad.click(); await settle(10);
    check('«اعتماد … كموعد الإرجاع» = the existing deadline save with the plan date, only on the press', () =>
      (txt(ad).includes('2026-11-13') && J(v.rc.filter(x => x[0] === 'deadline')) === J([['deadline', 'c1', '2026-11-13']])) || J(v.rc));
  }
  {
    const v = await showTx({ data: ftData({ fin: true, fin_write: true }) });
    const it = v.root.querySelector('[data-ctr="c1"]');
    check('finance: the amount of a paid extension is shown, and finance writers can save it', () =>
      (txt(it).includes('10 SAR') && !!it.querySelector('.appt-lt-amt input')) || txt(it));
    const amt = it.querySelector('.appt-lt-amt input'); amt.value = '12.50';
    it.querySelector('.appt-lt-amt button').click(); await settle(10);
    check('setExtensionCharge(amount) on the press', () => J(v.rc.filter(x => x[0] === 'charge')[0]) === J(['charge', 'rq1', { amount: 12.5 }]) || J(v.rc));
  }

  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
