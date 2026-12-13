#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 3 UI tests: «تعذّر الرد» per container, the change of the return place, the ready-made messages
  (assets/js/ops/tx-return.js), «الرسائل الجاهزة» in «قواعد الحاويات» (assets/js/ops/container-rules.js), part 2 of the
  register's today list (assets/js/ops/containers-register.js). Pure Node, no database, no network (vm +
  supabase/tests/lib/fake-dom.js + the real MarsaOps.ui kit). Every number and name is invented.

  Covers: ES5 + no innerHTML; nothing is sent by the program (no send RPC / smtp / fetch; the mail link is mailto: only, and
  «تم الإرسال» only records after a confirm); the new ar / en keys with the same {vars}, digits 0-9, no platform name; the pure
  payloads (open needs reason + start time + evidence, ready ≤ start, close end ≥ start, change needs a place + reason);
  DOM: hidden without the RPC, the open period shown, open → openCannotReturn (+03:00, evidence ids), close → closeCannotReturn,
  change → changeContainerReturnYard, the message draft → copy / mailto / «تم الإرسال» → logContainerMessageSent, the agent's
  answer, the proof confirmation asks for the yard-mismatch note on MRS_NOTE_REQUIRED yard_mismatch and resends with it;
  #container_rules templates (owner edit with a reason, unknown placeholder refused, reset = {}, non-owner read only);
  the register: b2 live only with the server reader, ranks before «not updated», tile + next step.

  usage:  NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/creg-cannot-return-ui-tests.js [/path/to/marsa-website] [--quiet]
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
const SUPA = rd('assets/js/supa.js'), SW = rd('sw.js'), ADMIN = rd('assets/js/admin.js');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/* ------------------------------------------------------------ static */
section('static: ES5, safe DOM, nothing sent');
[['tx-return.js', TXR], ['container-rules.js', RULES], ['containers-register.js', REG]].forEach(([n, src]) => {
  check(n + ': ES5 only, no innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
    const s = strip(src);
    return (!/\b(let|const)\s/.test(s) && !/=>/.test(s) && !/`/.test(s) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(s)) || 'not ES5 / uses HTML';
  });
});
check('tx-return.js: no send path — no fetch / XMLHttpRequest / smtp / sendMsg / send_message call; the mail link is built by mailtoHref only', () => {
  const s = strip(TXR);
  return (!/\bfetch\(|XMLHttpRequest|smtp|sendMsg|send_message|sendEmail/i.test(s) && /mailtoHref\(D\.to, D\.subject, D\.body\)/.test(s)) || 'send path';
});
check('tx-return.js: «تم الإرسال» (logContainerMessageSent) only after api.confirm', () =>
  /api\.confirm\(\{ title: T\('msg_sent_title'\)[\s\S]{0,500}call\(api, 'logContainerMessageSent'/.test(TXR) || 'no confirm');
check('container-rules.js: no Arabic text in the code', () => !/[\u0600-\u06FF]/.test(strip(RULES)) || 'arabic');
check('supa.js: the phase-3 wrappers exist and are exported; verifyEmptyReturnProof maps yardMismatchNote', () => {
  const names = ['openCannotReturn', 'closeCannotReturn', 'listCannotReturn', 'changeContainerReturnYard', 'setReturnChangeTripRef', 'getCregTemplates',
    'setCregTemplate', 'renderCregMessage', 'logContainerMessageSent', 'recordAgentAnswer'];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SUPA) || !new RegExp(n + ': ' + n).test(SUPA));
  return (miss.length === 0 && /yardMismatchNote: 'yard_mismatch_note'/.test(SUPA)) || miss;
});
check('admin.js loadLabels reads the four phase-3 domains (value lists are settings)', () =>
  ['cannot_return_reason', 'return_change_reason', 'creg_msg_template', 'creg_action'].every(d => new RegExp("function loadLabels\\(\\) \\{[\\s\\S]{0,1300}'" + d + "'").test(ADMIN)) || 'labels');
check('sw.js: VERSION bumped past 2026-12-13.4 with a comment that starts "owner: "', () => {
  const m = /var VERSION = '([^']+)';\s+\/\/ (.*)/.exec(SW);
  return (!!m && m[1] !== '2026-12-13.4' && m[1] !== '2026-12-13.3' && /^owner: /.test(m[2])) || J(m && m[1]);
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
const APPT_RE = /^appt\.(cr_|rc_|msg_|er_ymn_|cl_cannot_return_reason_|cl_return_change_reason_|cl_creg_msg_template_|cl_creg_action_)/;
check('appt cr_ / rc_ / msg_ / er_ymn_ / cl_* keys: ar = en, no empty value, same {vars}; every literal T(\'…\') of the new block exists', () => {
  const ak = Object.keys(dicts.ar).filter(k => APPT_RE.test(k)).sort(), ek = Object.keys(dicts.en).filter(k => APPT_RE.test(k)).sort();
  const bad = ak.filter(k => dicts.en[k] == null || !String(dicts.ar[k]).trim() || vs(dicts.ar[k]) !== vs(dicts.en[k]));
  const miss = []; const re = /\bT\('((?:cr|rc|msg|er_ymn)_[a-z_]+)'/g; let m;
  while ((m = re.exec(TXR))) if (dicts.ar['appt.' + m[1]] == null) miss.push(m[1]);
  ['cr_e_reason', 'cr_e_start', 'cr_e_docs', 'cr_e_ready', 'cr_e_ready_after', 'cr_e_end', 'cr_e_end_before', 'rc_e_place', 'rc_e_reason', 'rc_e_trip'].forEach(k => { if (dicts.ar['appt.' + k] == null) miss.push(k); });
  return (ak.length > 60 && J(ak) === J(ek) && bad.length === 0 && miss.length === 0) || J({ ar: ak.length, en: ek.length, bad, miss });
});
check('ops crul_tpl_* + creg_*cannot_return keys: ar = en, same {vars}; every t(\'…\') key of container-rules.js exists (+ crul_tpl_bad_*)', () => {
  const re = /^(crul_tpl_|creg_kpi_cannot_return$|creg_next_cannot_return$|creg_why_cannot_return$|creg_part_cannot_return$)/;
  const ak = Object.keys(D.ar).filter(k => re.test(k)).sort(), ek = Object.keys(D.en).filter(k => re.test(k)).sort();
  const bad = ak.filter(k => !String(D.ar[k]).trim() || !String(D.en[k] || '').trim() || vs(D.ar[k]) !== vs(D.en[k]));
  const need = new Set(); const r2 = /\bt\('([a-z_]+)'/g; let m;
  while ((m = r2.exec(RULES))) if (!/_$/.test(m[1])) need.add(m[1]);
  ['subject', 'subject_long', 'body', 'body_long'].forEach(f => need.add('crul_tpl_bad_' + f));
  const miss = [...need].filter(k => D.ar[k] == null || D.en[k] == null);
  return (ak.length >= 18 && J(ak) === J(ek) && bad.length === 0 && miss.length === 0) || J({ ar: ak.length, en: ek.length, bad, miss });
});
check('digits 0-9 only and no platform name in the new strings', () => {
  const all = Object.keys(dicts.ar).filter(k => APPT_RE.test(k)).map(k => dicts.ar[k] + dicts.en[k])
    .concat(Object.keys(D.ar).filter(k => /^crul_tpl_|cannot_return/.test(k)).map(k => D.ar[k] + D.en[k]));
  const bad = all.filter(s => /[\u0660-\u0669\u06F0-\u06F9]/.test(s) || /مرسى|مرساة|MARSA/i.test(s));
  return bad.length === 0 || bad;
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
  const clip = [];
  const w2 = { MarsaI18n: I18N, document, open: () => null, navigator: { clipboard: { writeText: s => { clip.push(s); return Promise.resolve(); } } } };
  const c2 = { window: w2, document, navigator: w2.navigator, FileReader: function () {}, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN,
    Promise, setTimeout, clearTimeout, encodeURIComponent };
  w2.window = w2; vm.createContext(c2);
  vm.runInContext(APPTD, c2); vm.runInContext(TXA, c2); vm.runInContext(TXR, c2);
  return { document, w2, clip };
}
const TR = txContext().w2.MarsaOps.txReturn.pure;

/* ------------------------------------------------------------ pure */
section('pure: tx-return.js payloads');
check('crOpenPayload: reason + start time + at least one evidence document required; Riyadh time → +03:00; ready ≤ start', () => {
  const g = { reason: 'yard_full', startedAt: '2026-11-10T08:00', docIds: ['d1', ''] };
  const a = TR.crOpenPayload(g);
  const e = o => TR.crOpenPayload(Object.assign({}, g, o)).error;
  return (J(a) === J({ reason: 'yard_full', started_at: '2026-11-10T08:00:00+03:00', start_document_ids: ['d1'] })
    && e({ reason: '' }) === 'cr_e_reason' && e({ startedAt: '2026-11-10' }) === 'cr_e_start' && e({ docIds: [] }) === 'cr_e_docs'
    && e({ readyAt: '2026-11-10T09:00' }) === 'cr_e_ready_after' && e({ readyAt: '2026-11-09' }) === 'cr_e_ready'
    && TR.crOpenPayload(Object.assign({}, g, { readyAt: '2026-11-09T22:00', readyDocId: 'd2', note: ' ن ', circular: ' C-1 ' })).ready_at === '2026-11-09T22:00:00+03:00') || J(a);
});
check('crClosePayload: the end time required and not before the start; documents + note optional', () => {
  const k = { started_at: '2026-11-10T05:00:00Z' };
  const a = TR.crClosePayload({ endedAt: '2026-11-12T10:00', docIds: ['d3'], note: 'فُتحت الساحة' }, k);
  return (J(a) === J({ ended_at: '2026-11-12T10:00:00+03:00', end_document_ids: ['d3'], end_note: 'فُتحت الساحة' })
    && TR.crClosePayload({ endedAt: '' }, k).error === 'cr_e_end' && TR.crClosePayload({ endedAt: '2026-11-10T07:00' }, k).error === 'cr_e_end_before') || J(a);
});
check('rcPayload: a yard or a written place + a reason; the instruction document + trip reference optional', () => {
  const a = TR.rcPayload({ yardId: 'y2', docId: 'd4', reason: 'agent_instruction', tripRef: ' INV-1 ' });
  return (J(a) === J({ reason: 'agent_instruction', return_yard_party_id: 'y2', return_instruction_document_id: 'd4', extra_trip_ref: 'INV-1' })
    && TR.rcPayload({ reason: 'other' }).error === 'rc_e_place' && TR.rcPayload({ location: 'ساحة ب' }).error === 'rc_e_reason') || J(a);
});
check('openPeriodOf + the fallback code lists', () =>
  (TR.openPeriodOf({ periods: [{ id: 'a', open: false }, { id: 'b', open: true }] }).id === 'b' && TR.openPeriodOf({ periods: [] }) === null
    && TR.CR_REASONS.length === 5 && TR.MSG_CODES.indexOf('agent_cannot_return') !== -1) || 'pure');

/* ------------------------------------------------------------ DOM: the transaction block */
const TX = { id: 'tx1', ref: 'MRS-2026-000099', branch_id: 'b', operational_status: 'empty_return' };
const DOCS = [{ id: 'd1', original_name: 'yard-full.png', kind: 'other' }, { id: 'd2', original_name: 'instruction.pdf', kind: 'other' }];
function crData(o) {
  return Object.assign({ can_write: true, containers: [
    { id: 'c1', container_no: 'TSTU1234568', return_status: 'pending', return_yard_party_id: 'y1', return_location: 'ساحة اختبار أ',
      periods: [{ id: 'k1', open: true, reason: 'yard_full', started_at: '2026-11-10T05:00:00Z', ended_at: null, start_document_ids: ['d1'], end_document_ids: null, days: null }],
      changes: [{ id: 'x1', from_yard_name: 'ساحة اختبار ق', to_yard_name: 'ساحة اختبار أ', reason: 'agent_instruction', changed_at: '2026-11-08T05:00:00Z',
        from_instruction_document_id: 'd2', to_instruction_document_id: null, extra_trip_ref: null }],
      followups: [{ kind: 'message_sent', template_code: 'agent_opening', occurred_at: '2026-11-07T05:00:00Z', by_name: 'موظف تجريبي' }] },
    { id: 'c2', container_no: 'TSTU7654320', return_status: 'pending', return_yard_party_id: null, return_location: null, periods: [], changes: [], followups: [] }
  ] }, o || {});
}
function txApi(document, st) {
  const rc = [], toasts = [];
  const A2 = {
    listEmptyReturnProofs: () => ok({ proofs: st.proofs || [], readiness: {} }),
    listContainers: () => ok([{ id: 'c1', container_no: 'TSTU1234568', return_status: 'pending' }, { id: 'c2', container_no: 'TSTU7654320', return_status: 'pending' }]),
    listDocuments: () => ok(DOCS), aiAccess: () => ok({ can_use: false }), listReturnExtensions: () => ok({ items: [], total: 0 }),
    listCannotReturn: id => { rc.push(['list', id]); return ok(st.data); },
    listParties: f => { rc.push(['parties', f.kind]); return ok([{ id: 'y1', name_ar: 'ساحة اختبار أ' }, { id: 'y2', name_ar: 'ساحة اختبار ب' }]); },
    openCannotReturn: (id, p, k) => { rc.push(['open', id, p]); return ok({}); },
    closeCannotReturn: (id, p) => { rc.push(['close', id, p]); return ok({}); },
    changeContainerReturnYard: (id, p, k) => { rc.push(['move', id, p]); return ok({}); },
    setReturnChangeTripRef: (id, r) => { rc.push(['trip', id, r]); return ok({}); },
    renderCregMessage: (code, ids) => { rc.push(['render', code, ids]); return ok({ code, custom: false, to_suggested: 'agent@example.test', subject: 'موضوع اختبار', body: 'نص اختبار\nTSTU 1234568' }); },
    logContainerMessageSent: (p, k) => { rc.push(['sent', p]); return ok({}); },
    recordAgentAnswer: (p, k) => { rc.push(['answer', p]); return ok({}); },
    verifyEmptyReturnProof: (id, p) => {
      rc.push(['verify', id, JSON.parse(J(p))]);
      return p.yardMismatchNote ? ok({}) : Promise.resolve({ data: null, error: { code: 'MRS_NOTE_REQUIRED', field: 'yard_mismatch', message: 'x' } });
    }
  };
  if (st.noRpc) delete A2.listCannotReturn;
  let confirms = 0;
  const api = { el: opsEl(document), can: () => true, cancelled: false, orgId: 'org', fmtDate: v => String(v), errText: e => e.code, isEn: () => false,
    label: (d, c) => c, MarsaApi: A2, toast: (m, t) => toasts.push([t, m]), confirm: () => { confirms++; return Promise.resolve(st.confirm !== false); }, refresh: () => {}, newIdemKey: () => 'k' };
  return { api, rc, toasts, confirms: () => confirms };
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

(async function main() {
  section('DOM: «تعذّر الرد» in the transaction screen');
  {
    const v = await showTx({ data: crData(), noRpc: true });
    check('without the RPC (migration not applied): no block, the rest of the section works', () =>
      (!v.root.querySelector('#tx-cr') && !!v.root.querySelector('.appt-er-ctrs')) || 'block shown');
  }
  {
    const v = await showTx({ data: crData() });
    const it = v.root.querySelector('#tx-cr [data-ctr="c1"]'), it2 = v.root.querySelector('#tx-cr [data-ctr="c2"]');
    check('render writes nothing; the open period (badge, reason, evidence count), the change line with the old instruction, the follow-up', () =>
      (!v.rc.some(x => ['open', 'close', 'move', 'sent', 'answer', 'trip'].includes(x[0])) && !!it && !!it.querySelector('.badge-warning')
        && txt(it).includes(A('cl_cannot_return_reason_yard_full')) && txt(it).includes(A('cr_evidence_n').replace('{n}', '1')) && txt(it).includes('ساحة اختبار ق')
        && txt(it).includes(A('rc_old_instr').replace('{f}', 'instruction.pdf')) && txt(it).includes('موظف تجريبي')) || txt(it));
    check('an open period offers «انتهى التعذّر» (not a second «تعذّر الرد»); a container without one offers «تعذّر الرد»', () =>
      (!!btn(it, b => b.getAttribute('data-cr') === 'close') && !btn(it, b => b.getAttribute('data-cr') === 'open') && !!btn(it2, b => b.getAttribute('data-cr') === 'open')) || 'buttons');
    // open on c2
    btn(it2, b => b.getAttribute('data-cr') === 'open').click(); await settle(5);
    let f = v.root.querySelector('#tx-cr [data-ctr="c2"] [data-form="cr-open"]');
    f.querySelector('#appt-cr-reason-c2').value = 'yard_refused';
    f.querySelector('#appt-cr-start-c2').value = '2026-11-11T07:30';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(5);
    const before = v.rc.filter(x => x[0] === 'open').length;
    const errShown = txt(v.root.querySelector('#tx-cr [data-ctr="c2"]')).includes(A('cr_e_docs'));
    f = v.root.querySelector('#tx-cr [data-ctr="c2"] [data-form="cr-open"]');
    f.querySelector('#appt-cr-reason-c2').value = 'yard_refused';
    f.querySelector('#appt-cr-start-c2').value = '2026-11-11T07:30';
    f.querySelector('#appt-cr-sdoc-c2-d1').checked = true;
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('open: refused without evidence (message shown, nothing sent), then openCannotReturn with +03:00 and the document ids', () =>
      (before === 0 && errShown && J(v.rc.filter(x => x[0] === 'open')[0]) === J(['open', 'c2', { reason: 'yard_refused', started_at: '2026-11-11T07:30:00+03:00', start_document_ids: ['d1'] }])) || J(v.rc));
  }
  {
    const v = await showTx({ data: crData() });
    btn(v.root.querySelector('#tx-cr [data-ctr="c1"]'), b => b.getAttribute('data-cr') === 'close').click(); await settle(5);
    const f = v.root.querySelector('#tx-cr [data-ctr="c1"] [data-form="cr-close"]');
    f.querySelector('#appt-cr-end-c1').value = '2026-11-12T10:00';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«انتهى التعذّر» → closeCannotReturn(period id, end +03:00) on the press', () =>
      J(v.rc.filter(x => x[0] === 'close')[0]) === J(['close', 'k1', { ended_at: '2026-11-12T10:00:00+03:00' }]) || J(v.rc));
  }
  {
    const v = await showTx({ data: crData() });
    btn(v.root.querySelector('#tx-cr [data-ctr="c1"]'), b => b.getAttribute('data-cr') === 'move').click(); await settle(15);
    const f = v.root.querySelector('#tx-cr [data-ctr="c1"] [data-form="cr-move"]');
    const opts = f.querySelector('#appt-rc-yard-c1').querySelectorAll('option').map(o => o.value);
    f.querySelector('#appt-rc-yard-c1').value = 'y2';
    f.querySelector('#appt-rc-doc-c1').value = 'd2';
    f.querySelector('#appt-rc-reason-c1').value = 'yard_full';
    f.querySelector('#appt-rc-trip-c1').value = 'TRIP-7';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('«تغيير مكان الرد»: the yards read on demand (the current yard not offered), changeContainerReturnYard with the new yard + instruction + trip ref', () =>
      (v.rc.some(x => x[0] === 'parties' && x[1] === 'yard') && opts.indexOf('y1') === -1 && opts.indexOf('y2') !== -1
        && J(v.rc.filter(x => x[0] === 'move')[0]) === J(['move', 'c1', { reason: 'yard_full', return_yard_party_id: 'y2', return_instruction_document_id: 'd2', extra_trip_ref: 'TRIP-7' }])) || J(v.rc));
  }
  {
    const v = await showTx({ data: crData() });
    btn(v.root.querySelector('#tx-cr [data-ctr="c1"]'), b => b.getAttribute('data-rc-trip') === 'x1').click(); await settle(5);
    const f = v.root.querySelector('#tx-cr [data-ctr="c1"] [data-form="cr-trip:x1"]');
    f.querySelector('input').value = 'INV-9';
    btn(f, b => txt(b) === A('lt_save')).click(); await settle(10);
    check('the trip invoice reference added later → setReturnChangeTripRef', () => J(v.rc.filter(x => x[0] === 'trip')[0]) === J(['trip', 'x1', 'INV-9']) || J(v.rc));
  }
  {
    const v = await showTx({ data: crData({ can_write: false }) });
    check('read only (can_write false): no open / close / change / «تم الإرسال» / answer buttons; the draft + copy stay', () =>
      (!v.root.querySelector('#tx-cr [data-cr]') && !v.root.querySelector('[data-msg="answer"]') && !!v.root.querySelector('[data-msg="prepare"]')) || 'buttons');
  }

  section('DOM: «رسالة جاهزة»');
  {
    const v = await showTx({ data: crData() });
    const box = () => v.root.querySelector('#tx-cr-msg');
    btn(box(), b => b.getAttribute('data-msg') === 'prepare').click(); await settle(5);
    const noCode = !v.rc.some(x => x[0] === 'render') && txt(box()).includes(A('msg_e_code'));
    const sel = box().querySelector('#appt-msg-code'); sel.value = 'agent_cannot_return'; sel.dispatch('change');
    btn(box(), b => b.getAttribute('data-msg') === 'prepare').click(); await settle(10);
    check('prepare: a message must be chosen; then renderCregMessage(code, the open containers) — a draft only', () =>
      (noCode && J(v.rc.filter(x => x[0] === 'render')[0]) === J(['render', 'agent_cannot_return', ['c1', 'c2']])) || J(v.rc));
    const d = box().querySelector('[data-form="msg"]');
    const mail = d.querySelector('[data-msg="mail"]');
    check('the draft: editable to / subject / body; the mail button is a mailto: link (the user\'s own mail program)', () =>
      (d.querySelector('#appt-msg-to').value === 'agent@example.test' && d.querySelector('#appt-msg-subject').value === 'موضوع اختبار'
        && /^mailto:agent%40example\.test\?|^mailto:agent@example\.test\?/.test(mail.getAttribute('href'))) || mail.getAttribute('href'));
    btn(d, b => b.getAttribute('data-msg') === 'copy').click(); await settle(5);
    check('copy → clipboard (subject + body), no record', () => (v.ctx.clip.length === 1 && v.ctx.clip[0].includes('موضوع اختبار') && v.ctx.clip[0].includes('TSTU 1234568') && !v.rc.some(x => x[0] === 'sent')) || J({ clip: v.ctx.clip, rc: v.rc }));
    btn(d, b => b.getAttribute('data-msg') === 'sent').click(); await settle(10);
    check('«تم الإرسال» → confirm, then logContainerMessageSent({container_ids, template_code, recipient}); no other write', () =>
      (v.confirms() === 1 && J(v.rc.filter(x => x[0] === 'sent')[0]) === J(['sent', { container_ids: ['c1', 'c2'], template_code: 'agent_cannot_return', recipient: 'agent@example.test' }])
        && !v.rc.some(x => ['open', 'close', 'move'].includes(x[0]))) || J(v.rc));
  }
  {
    const v = await showTx({ data: crData(), confirm: false });
    const box = () => v.root.querySelector('#tx-cr-msg');
    const sel = box().querySelector('#appt-msg-code'); sel.value = 'shift_handover'; sel.dispatch('change');
    btn(box(), b => b.getAttribute('data-msg') === 'prepare').click(); await settle(10);
    btn(box(), b => b.getAttribute('data-msg') === 'sent').click(); await settle(10);
    check('«تم الإرسال» cancelled in the confirm → nothing recorded', () => (!v.rc.some(x => x[0] === 'sent')) || J(v.rc));
    btn(box(), b => b.getAttribute('data-msg') === 'answer').click(); await settle(5);
    const f = box().querySelector('[data-form="answer"]');
    btn(f, b => b.getAttribute('data-msg') === 'answer-go').click(); await settle(5);
    const none = !v.rc.some(x => x[0] === 'answer');
    box().querySelector('#appt-ans-note').value = 'قال الوكيل: انتظروا يومين';
    btn(box().querySelector('[data-form="answer"]'), b => b.getAttribute('data-msg') === 'answer-go').click(); await settle(10);
    check('«رد الوكيل»: refused empty, then recordAgentAnswer({container_ids, note})', () =>
      (none && J(v.rc.filter(x => x[0] === 'answer')[0]) === J(['answer', { container_ids: ['c1', 'c2'], note: 'قال الوكيل: انتظروا يومين' }])) || J(v.rc));
  }

  section('DOM: the yard-mismatch note on the proof confirmation');
  {
    const proof = { id: 'p1', container_id: 'c1', status: 'pending_review', source: 'manual', created_at: '2026-11-12T05:00:00Z', delivered_at: '2026-11-12T08:00', depot: 'ساحة أخرى' };
    const v = await showTx({ data: crData(), proofs: [proof] });
    btn(v.root, b => b.getAttribute('data-verify') === 'p1').click(); await settle(5);
    const note = () => v.root.querySelector('#appt-er-v-ymn-p1');
    const hiddenFirst = !!note() && note().parentNode.hidden === true;
    const go = () => btn(v.root, b => b.getAttribute('data-verify-go') === 'p1');
    go().click(); await settle(10);
    const asked = v.rc.filter(x => x[0] === 'verify').length === 1 && txt(v.root).includes(A('er_ymn_need')) && note().parentNode.hidden === false;
    note().value = 'الوكيل غيّر الساحة شفهيًا';
    go().click(); await settle(10);
    const calls = v.rc.filter(x => x[0] === 'verify');
    check('the note field is hidden until the server asks (MRS_NOTE_REQUIRED yard_mismatch), then the retry carries yardMismatchNote', () =>
      (hiddenFirst && asked && calls.length === 2 && !calls[0][2].yardMismatchNote && calls[1][2].yardMismatchNote === 'الوكيل غيّر الساحة شفهيًا') || J({ hiddenFirst, asked, calls }));
  }

  /* ------------------------------------------------------------ #container_rules templates */
  section('DOM: «الرسائل الجاهزة» in #container_rules');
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
  const RP = opsContext().w.MarsaOps.views.container_rules._pure;
  check('tplPayload / unknownPlaceholders: subject + body required, only the known {{placeholders}}', () => {
    const ph = ['tx_ref', 'container_list'];
    const a = RP.tplPayload({ subject: 'S {{tx_ref}}', body: 'B {{ container_list }}' }, ph), b = RP.tplPayload({ subject: 'S', body: '{{secret}} {{tx_ref}}' }, ph);
    return (J(a) === J({ tpl: { subject: 'S {{tx_ref}}', body: 'B {{ container_list }}' } }) && b.error === 'placeholder' && J(b.bad) === J(['secret'])
      && RP.tplPayload({ subject: '', body: 'x' }, ph).error === 'subject' && RP.tplPayload({ subject: 'x', body: '' }, ph).error === 'body') || J({ a, b });
  });
  const ITEMS = [
    { code: 'agent_opening', label_ar: 'للوكيل عند فتح الحاوية', template: { subject: 'S1', body: 'B1 {{tx_ref}}', custom: false } },
    { code: 'shift_handover', label_ar: 'تسليم المناوبة', template: { subject: 'S2', body: 'B2', custom: true } }
  ];
  async function showRules(can) {
    const ctx = opsContext();
    const rc = [];
    const A3 = {
      listFreeTimeRules: () => ok({ items: [], agents: [], can_edit: can }),
      getCregRules: () => ok({ rules: { escalation_hours: [72, 48, 24] }, overrides: {}, can_edit: can }),
      getCregTemplates: () => { rc.push(['get']); return ok({ items: ITEMS, placeholders: ['tx_ref', 'container_list'], can_edit: can }); },
      setCregTemplate: (code, tpl, reason) => { rc.push(['set', code, JSON.parse(J(tpl)), reason]); return ok({ items: ITEMS, placeholders: [], can_edit: true }); }
    };
    const api = { orgId: 'org', roles: can ? ['admin'] : ['clearance_staff'], MarsaApi: A3, can: () => true, label: (d, c) => c, codes: () => null, fmtDate: v => String(v), toast: () => {} };
    const v = ctx.w.MarsaOps.views.container_rules; v._reset();
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    await v.render(root, api); await settle(20);
    return { ctx, root, rc };
  }
  const modal = ctx => ctx.document.body.querySelector('.ops-modal-backdrop');
  const setF = (m, n, val) => { m.querySelector('[name="' + n + '"]').value = val; };
  {
    const v = await showRules(true);
    const card = v.root.querySelector('.ops-crul-tpls');
    check('the card lists each message with original / office badge; the owner sees edit, and reset only on an office text', () =>
      (!!card && txt(card).includes('للوكيل عند فتح الحاوية') && txt(card).includes(D.ar.crul_tpl_builtin) && txt(card).includes(D.ar.crul_tpl_custom)
        && card.querySelectorAll('button').filter(b => txt(b) === D.ar.crul_tpl_reset).length === 1) || txt(card).slice(0, 300));
    btn(card.querySelector('[data-code="agent_opening"]'), b => txt(b) === D.ar.edit).click(); await settle(5);
    let m = modal(v.ctx);
    setF(m, 'body', 'B {{secret}}'); setF(m, 'reason', 'تعديل');
    m.querySelector('form').dispatch('submit'); await settle(10);
    const refused = !v.rc.some(x => x[0] === 'set') && !!modal(v.ctx);
    setF(m, 'body', 'نص المكتب {{tx_ref}}'); setF(m, 'reason', '');
    m.querySelector('form').dispatch('submit'); await settle(10);
    const noReason = !v.rc.some(x => x[0] === 'set');
    setF(m, 'reason', 'صياغة المكتب');
    m.querySelector('form').dispatch('submit'); await settle(20);
    check('edit: an unknown placeholder and a missing reason are refused; then setCregTemplate(code, {subject, body}, reason)', () =>
      (refused && noReason && J(v.rc.filter(x => x[0] === 'set')[0]) === J(['set', 'agent_opening', { subject: 'S1', body: 'نص المكتب {{tx_ref}}' }, 'صياغة المكتب'])) || J(v.rc));
  }
  {
    const v = await showRules(true);
    btn(v.root.querySelector('.ops-crul-tpls [data-code="shift_handover"]'), b => txt(b) === D.ar.crul_tpl_reset).click(); await settle(5);
    const m = modal(v.ctx); setF(m, 'reason', 'رجوع'); m.querySelector('form').dispatch('submit'); await settle(20);
    check('«رجوع للنص الأصلي» = setCregTemplate(code, {}, reason)', () => J(v.rc.filter(x => x[0] === 'set')[0]) === J(['set', 'shift_handover', {}, 'رجوع']) || J(v.rc));
  }
  {
    const v = await showRules(false);
    const card = v.root.querySelector('.ops-crul-tpls');
    check('non-owner: read only (no edit / reset), the owner-only note', () =>
      (!!card && !card.querySelectorAll('button').some(b => [D.ar.edit, D.ar.crul_tpl_reset].includes(txt(b))) && txt(card).includes(D.ar.crul_owner_only)) || txt(card));
  }

  /* ------------------------------------------------------------ the register */
  section('pure: the register part 2 (containers-register.js)');
  const RG = opsContext().w.MarsaOps.views.containers_register._pure;
  const row = (id, o) => Object.assign({ id, container_no: 'TSTU' + id, return_status: 'pending', operational_state: 'delivered', return_deadline: '2026-12-20',
    transactions: { operational_status: 'empty_return' } }, o || {});
  const CR = { id: 'k', reason: 'yard_full', started_at: '2026-12-01T05:00:00Z' };
  const srv = RG.makeCtx({ today: '2026-12-13', now: Date.parse('2026-12-13T09:00:00Z'), server: true, staleHours: 1, staleSource: 'setting' });
  const cli = RG.makeCtx({ today: '2026-12-13', now: Date.parse('2026-12-13T09:00:00Z'), server: false, staleHours: 1 });
  check('b2 «تعذّر ردّها» supported only with the server reader; a row with an open period lands there (before «not updated»)', () =>
    (RG.supported('cannot_return', srv) === true && RG.supported('cannot_return', cli) === false
      && RG.bucketOf(row('a', { cannot_return: CR, updated_at: '2026-11-01T00:00:00Z' }), srv) === 'cannot_return'
      && RG.bucketOf(row('a', { cannot_return: CR, updated_at: '2026-11-01T00:00:00Z' }), cli) !== 'cannot_return'
      && RG.bucketOf(row('a', { cannot_return: CR, return_deadline: '2026-12-01' }), srv) === 'overdue'
      && RG.RANK.cannot_return < RG.RANK.stale && RG.RANK.no_deadline < RG.RANK.cannot_return) || 'bucket');
  check('tile + count + next step: «cannot_return» (since the start), closed containers never counted', () => {
    const rows = [row('a', { cannot_return: CR }), row('b'), row('c', { cannot_return: CR, return_status: 'returned_verified' })];
    const k = RG.counts(rows, srv), s = RG.nextStep(rows[0], srv);
    return (k.cannot_return === 1 && RG.tileOk(rows[0], 'cannot_return', srv) && !RG.tileOk(rows[2], 'cannot_return', srv) && RG.SERVER_TILES.indexOf('cannot_return') !== -1
      && s.code === 'cannot_return' && s.date === CR.started_at && s.kind === 'since') || J({ k, s });
  });
  check('todayList: b2 filled from the rows (oldest start first)', () => {
    const rows = [row('a', { cannot_return: { started_at: '2026-12-05T00:00:00Z' } }), row('b', { cannot_return: { started_at: '2026-12-02T00:00:00Z' } })];
    const b2 = RG.todayList(rows, srv).filter(b => b.id === 'b2')[0].parts[0];
    return (b2.supported && J(b2.rows.map(r => r.id)) === J(['b', 'a'])) || J(b2);
  });

  console.log('\n' + '-'.repeat(70));
  if (fail) { console.log('FAILED — ' + pass + ' passed, ' + fail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + pass + ' passed, 0 failed');
})().catch(e => { console.error(e); process.exit(1); });
