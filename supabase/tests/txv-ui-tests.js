#!/usr/bin/env node
/*
  Marsa — the three-pane transaction screen (owner design 2026-12-01, phase 1 of the plan of 2026-12-06):
  assets/js/ops/tx-view.js (#txv/<id>), assets/css/pages/txv.css, admin.js OPS.txHost + the «الشاشة الجديدة» link,
  assets/i18n/ops.js txv_* keys, admin.html / sw.js wiring. Pure Node, no database, no network (vm + window shim +
  supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit is loaded).

  usage:  node supabase/tests/txv-ui-tests.js [/path/to/marsa-website] [--quiet]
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
let pass = 0, fail = 0; const fails = []; let sec = '';
function section(t) { sec = t; if (!QUIET) console.log('\n== ' + t); }
function check(name, fn) {
  let r; try { r = fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
async function acheck(name, fn) { let r; try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); } check(name, () => r); }
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
const settle = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise(r => setTimeout(r, 0)); };

const F = { draft: 'assets/js/ops/tx-draft.js', view: 'assets/js/ops/tx-view.js', alerts: 'assets/js/ops/alerts.js', opsDict: 'assets/i18n/ops.js', admin: 'assets/js/admin.js', adminDict: 'assets/i18n/admin.js' };
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/txv.css');

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
check('tx-view.js: an IIFE in strict mode, ES5 only (no arrow functions, let / const, template strings, classes)', () => {
  const s = strip(SRC.view);
  return (/^\(function \(\) \{\s*'use strict';/m.test(SRC.view.replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
});
check('tx-view.js: never innerHTML / outerHTML / insertAdjacentHTML / document.write', () => !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC.view) || 'html');
check('every changed file compiles (tx-view.js, admin.js, i18n/ops.js, i18n/admin.js, sw.js)', () => {
  [SRC.view, SRC.admin, SRC.opsDict, SRC.adminDict, SW].forEach(s => new vm.Script(s)); return true;
});
check('admin.html: txv.css after limp.css; tx-view.js after ops/alerts.js and the tx sections, before admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  return (i('pages/txv.css') > i('pages/limp.css') && i('ops/tx-view.js') > i('ops/alerts.js') && i('ops/tx-view.js') > i('ops/tx-return.js')
    && i('ops/tx-view.js') < i('assets/js/admin.js')) || 'order';
});
check('sw.js: both new files precached and VERSION newer than 2026-12-07.07', () => {
  const v = (SW.match(/var VERSION = '([^']+)'/) || [])[1] || '';
  return (/'assets\/js\/ops\/tx-view\.js'/.test(SW) && /'assets\/css\/pages\/txv\.css'/.test(SW) && v.localeCompare('2026-12-07.07', undefined, { numeric: true }) > 0) || v;
});
check('admin.js: OPS.txHost.mount renders registered sections by id with txOpsApi + the screen\'s hooks (refresh / reveal / upload / classify); the old page links #txv/<id>', () =>
  (/OPS\.txHost = \{\s*mount: function \(host, ids, tx, hooks\)/.test(SRC.admin) && /var a = txOpsApi\(tx\), h = hooks \|\| \{\};/.test(SRC.admin) && /a\.revealInTab = function \(node\)/.test(SRC.admin)
    && /if \(typeof h\.refresh === 'function'\) a\.refresh = h\.refresh;/.test(SRC.admin) && /a\.uploadShortcut = h\.uploadShortcut;/.test(SRC.admin)
    && /href="#txv\/' \+ esc\(t\.id\) \+ '" data-act="tx-new-view"/.test(SRC.admin) && /OPS\.views && OPS\.views\.txv \?/.test(SRC.admin)) || 'admin');
check('admin.js: a view with nav:false is routable but never a menu item; tx-view.js declares nav: false', () =>
  (/if \(v\.ops && v\.ops\.nav === false\) return;/.test(SRC.admin) && /nav: false,/.test(SRC.view)) || 'nav');
check('tx-sections.js: the checklist «رفع» / «تصنيف» use the screen\'s hooks when given (old page unchanged otherwise)', () => {
  const ts = rd('assets/js/ops/tx-sections.js');
  return (/if \(typeof api\.uploadShortcut === 'function'\) \{ api\.uploadShortcut\(kind\); return; \}/.test(ts) && /if \(typeof api\.classifyShortcut === 'function'\) \{ api\.classifyShortcut\(docId\); return; \}/.test(ts)) || 'hooks';
});
check('tx-view.js: no AI reading on a drop (no aiExtract call at all in phase 1)', () => !/aiExtract/.test(SRC.view) || 'ai');
check('txv.css: only .txv rules (plus its own .dropzone variant), a phone layout, sticky side panes', () => {
  const sels = (CSS.replace(/\/\*[\s\S]*?\*\//g, '').match(/(^|\})\s*([^{}@]+)\{/g) || []).map(x => x.replace(/^\}?\s*/, '').replace(/\{$/, '').trim()).filter(x => !/^(from|to|\d+%)$/.test(x));
  const bad = sels.filter(sel => sel.split(',').some(p => !/(^|\s|\.)\.?txv/.test(p.trim()) && !/^\.pl-mini/.test(p.trim())));
  return (!bad.length && /@media \(max-width: 767px\)/.test(CSS) && /position: sticky/.test(CSS)) || J(bad.slice(0, 5));
});
check('i18n: every txv_ key used in tx-view.js exists in Arabic and English (same {vars}); ar / en have the same txv_ keys', () => {
  const ctx = { window: {} }; vm.runInNewContext(SRC.opsDict, ctx); const D = ctx.window.MarsaOpsDict;
  const used = Array.from(new Set((SRC.view.match(/t\('(txv_[a-z_]+)'/g) || []).map(x => x.slice(3, -1)).filter(k => !/_$/.test(k))));
  const dyn = ['txv_cause_declaration', 'txv_cause_declaration_released', 'txv_cause_appointment', 'txv_cause_trip', 'txv_cause_container_return', 'txv_cause_invoiced', 'txv_cause_movement',
    'txv_read_bl', 'txv_read_invoice', 'txv_read_packing', 'txv_read_declaration', 'txv_go_decl', 'txv_go_appt', 'txv_go_return', 'txv_go_bill', 'txv_kind_other',
    'txv_act_done', 'txv_act_open', 'txv_act_late', 'txv_act_todo', 'txv_act_archive',
    'txv_approve_open', 'txv_appr_read', 'txv_appr_match', 'txv_appr_why_decl', 'txv_appr_why_match', 'txv_appr_ready', 'txv_appr_diff', 'txv_appr_role', 'txv_leaves_page', 'txv_appr_inline'];
  const need = used.concat(dyn);
  const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
  const miss = need.filter(k => !D.ar[k] || !D.en[k] || vars(D.ar[k]) !== vars(D.en[k]));
  const ak = Object.keys(D.ar).filter(k => /^txv_/.test(k)).sort(), ek = Object.keys(D.en).filter(k => /^txv_/.test(k)).sort();
  return (used.length > 20 && !miss.length && J(ak) === J(ek)) || J({ miss, onlyAr: ak.filter(k => ek.indexOf(k) === -1), onlyEn: ek.filter(k => ak.indexOf(k) === -1) });
});
// owner decision 2026-12-12 (4): #txv is THE screen; the old page's link back to it reads «شاشة المعاملة» (no «الشاشة
// القديمة / الجديدة» wording anywhere in the dictionaries)
check('i18n/admin.js: the old page\'s link «شاشة المعاملة» in Arabic and English; no «الشاشة القديمة / الجديدة» wording left', () =>
  (/txv_open_screen: 'شاشة المعاملة'/.test(SRC.adminDict) && /txv_open_screen: 'Transaction screen'/.test(SRC.adminDict) && /esc\(tl\('txv_open_screen'\)\)/.test(SRC.admin)
    && ![SRC.adminDict, SRC.opsDict].some(d => /الشاشة القديمة|الشاشة الجديدة|old screen|new screen/i.test(d))) || 'label');

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }
};
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, detail) => Promise.resolve({ data: null, error: { code, detail, message: code } });
const TX = '00000000-0000-4000-8000-000000000101', BR = '00000000-0000-4000-8000-0000000000b1';
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true;
  const opened = [];
  const w = { MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, open: (u) => { opened.push(u); return null; }, addEventListener() {}, removeEventListener() {}, innerWidth: 1366 };
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); } };
  vm.createContext(c);
  ['opsDict', 'alerts', 'draft', 'view'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  return { document, w, c, opened };
}
const SETS = { staff: ['clearance_staff', 'admin'], opsWriter: ['clearance_staff', 'admin'] };
function mkApi(ctx, A, roles, over) {
  const U = ctx.w.MarsaOps.ui, log = { toasts: [], confirms: 0 };
  const api = Object.assign({
    orgId: 'org', roles, branches: [{ id: BR }], userId: 'u',
    can(set, br) { const list = Array.isArray(set) ? set : SETS[set]; return !!list && roles.some(r => list.indexOf(r) !== -1); },
    t: k => k, el: U.el, toast(txt, tone) { log.toasts.push([txt, tone]); }, confirm: () => { log.confirms++; return Promise.resolve(true); }, go() {}, refresh() {},
    label: (d, c) => ({ bill_of_lading: 'بوليصة الشحن', commercial_invoice: 'الفاتورة التجارية', appointment: 'بطاقة الموعد', customs_declaration: 'البيان الجمركي' })[c] || c,
    fmtDate: v => String(v), isEn: () => LANG === 'en', errText: e => (e && e.code) || 'err', newIdemKey: () => 'idem-1', MarsaApi: A
  }, over || {});
  return { api, log };
}
const STEP = (code, ar, stages, state, extra) => Object.assign({ code, label_ar: ar, label_en: code, stages, state, reached_at: state === 'done' || state === 'current' ? '2026-12-01T09:00:00Z' : null }, extra || {});
function lifecycle(cur, o) {
  o = o || {};
  const order = ['o_new', 'o_active', 'o_opdone', 'o_empty', 'o_under_billing', 'o_billed', 'o_collection'];
  const defs = { o_new: ['جديدة', ['new', 'in_progress']], o_active: ['نشطة', ['customs_declaration']], o_opdone: ['منتهية تشغيليًا', ['appointment', 'transport']],
    o_empty: ['إرجاع الحاوية الفارغة', ['empty_return']], o_under_billing: ['تحت الفوترة', ['operationally_complete', 'under_billing']], o_billed: ['تمت الفوترة', ['billed']], o_collection: ['متابعة التحصيل', ['collection', 'closed']] };
  const stages = [['new', 'جديدة'], ['in_progress', 'قيد العمل'], ['customs_declaration', 'البيان الجمركي'], ['appointment', 'الموعد'], ['transport', 'النقل'], ['empty_return', 'إعادة الحاوية الفارغة'],
    ['operationally_complete', 'منتهية تشغيليًا'], ['under_billing', 'تحت الفوترة'], ['billed', 'تمت الفوترة'], ['collection', 'متابعة التحصيل'], ['closed', 'مغلقة']].map(x => ({ code: x[0], label_ar: x[1] }));
  const ci = order.indexOf(cur);
  return { transaction_id: TX, cancelled: !!o.cancelled, next: o.next === undefined ? null : o.next, stages,
    steps: order.map((c, i) => STEP(c, defs[c][0], defs[c][1], i < ci ? 'done' : i === ci ? 'current' : 'todo', c === 'o_active' && i <= ci ? { cause: 'declaration' } : {})) };
}
function txRow(o) { return Object.assign({ id: TX, ref: 'CC-2026-000123', branch_id: BR, is_draft: false, cancelled_at: null, operational_status: 'customs_declaration', operation: 'import',
  clients: { id: 'c1', name_ar: 'تجريبي — شركة الاختبار' }, branches: { name_ar: 'جدة' } }, o || {}); }
function mkA(rc, st) {
  return {
    getTransaction: id => { rc.push(['getTransaction', id]); return ok(st.tx); },
    txLifecycle: id => { rc.push(['txLifecycle', id]); return st.lcErr ? err('MRS_NETWORK') : ok(st.lc); },
    listDocuments: o => { rc.push(['listDocuments', o]); return ok(st.docs || []); },
    getTransactionShipment: id => ok(st.shipment || null),
    getTransactionDeclaration: id => ok(st.decl || null),
    setTransactionStatus: (id, s, note, key) => { rc.push(['setTransactionStatus', id, s, note, key]); return st.moveErr ? err(st.moveErr) : ok({ transaction_id: id, to: s }); },
    uploadDocument: o => { rc.push(['uploadDocument', { kind: o.kind, transactionId: o.transactionId, source: o.source, sourceRef: o.sourceRef, name: o.file && o.file.name, visibility: o.visibility }]); return ok({ id: 'd-new', kind: o.kind, original_name: o.file.name }); },
    classifyDocument: (id, k, s) => { rc.push(['classifyDocument', id, k, s]); return ok({ id }); },
    aiExtract: o => { rc.push(['aiExtract', o.docType]); return ok({ kind: 'bill_of_lading' }); },
    documentUrl: (d, s) => { rc.push(['documentUrl', d.id, s]); return ok('https://x.supabase.co/signed'); },
    ...(st.appr !== undefined ? { getTransactionApproval: id => { rc.push(['getTransactionApproval', id]); return ok(st.appr); } } : {}),
    ...(st.acts !== undefined || st.actsErr ? {
      txActions: id => { rc.push(['txActions', id]); return st.actsErr ? err(st.actsErr) : ok(st.acts); },
      answerTxAction: (o, opts) => { rc.push(['answerTxAction', o, opts]); return st.answerErr ? err(st.answerErr) : ok(st.answer ? st.answer(o) : st.acts); }
    } : {})
  };
}
async function show(st, roles, over, pre) {
  const ctx = context(), rc = [];
  const A = mkA(rc, st);
  const mounted = [];
  ctx.w.MarsaOps.txSections = ['draft_approval', 'completeness', 'declaration_reading', 'declarations', 'appointment_cards', 'empty_return', 'containers', 'bill-invoices', 'msg-thread', 'audit-trail']
    .map(id => ({ id, render() {} }));
  let hooks = null;
  ctx.w.MarsaOps.txHost = { mount(host, ids, tx, h) { hooks = h; mounted.push(ids.slice()); ids.forEach(id => { const b = ctx.document.createElement('div'); b.setAttribute('data-section', id); b.className = 'ops-tx-section'; host.appendChild(b); }); } };
  const { api, log } = mkApi(ctx, A, roles || ['clearance_staff'], over);
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  if (typeof pre === 'function') pre(ctx);
  await ctx.w.MarsaOps.views.txv.render(root, api, TX); await settle(10);
  return { ctx, root, rc, log, mounted, api, st, get hooks() { return hooks; } };
}
const txt = n => (n && n.textContent) || '';
const P = context().w.MarsaOps.views.txv._pure;

/* ------------------------------------------------------------ pure */
(async function main() {
  section('pure helpers');
  const steps = P.stepsOf(lifecycle('o_active'), false);
  eq('stepsOf: the 7 owner steps with their states (no «مسودة» stage)', steps.map(s => s.code + ':' + s.state),
    ['o_new:done', 'o_active:current', 'o_opdone:todo', 'o_empty:todo', 'o_under_billing:todo', 'o_billed:todo', 'o_collection:todo']);
  eq('currentStep / stepOfStage', [P.currentStep(steps).code, P.stepOfStage(steps, 'transport').code, P.stepOfStage(steps, 'x')], ['o_active', 'o_opdone', null]);
  eq('sectionsFor: the union of the step\'s stages, in order, only registered ones', P.sectionsFor(steps[2], [{ id: 'appointment_cards' }, { id: 'trips' }, { id: 'readiness' }]),
    ['readiness', 'appointment_cards', 'trips']);
  eq('sectionsFor: a custom stage set step is mapped by its member stages', P.sectionsFor({ stages: ['empty_return', 'operationally_complete'] }, [{ id: 'empty_return' }, { id: 'bill-invoices' }]),
    ['empty_return', 'bill-invoices']);
  const S2 = P.stepsOf(lifecycle('o_new'), false);
  eq('nextAction: a draft → approve (an action inside «جديدة»)', P.nextAction(txRow({ is_draft: true }), lifecycle('o_new', { next: { code: 'customs_declaration' } }), S2).kind, 'approve');
  eq('nextAction: the declaration moves it → the declaration reader link', P.nextAction(txRow(), lifecycle('o_new', { next: { code: 'customs_declaration', manual: false } }), S2),
    { kind: 'link', href: 'ocr.html#decl-tx=' + TX, key: 'txv_go_decl' });
  const S5 = P.stepsOf(lifecycle('o_empty'), false);
  const mv = P.nextAction(txRow(), lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true, docs_missing: [] } }), S5);
  eq('nextAction: a manual next stage → move with the next step\'s name', [mv.kind, mv.to, mv.label, mv.inside], ['move', 'operationally_complete', 'تحت الفوترة', false]);
  const S6 = P.stepsOf(lifecycle('o_under_billing'), false);
  eq('nextAction: under_billing is always manual (owner, 20 Nov 2026), even if the server said auto', P.nextAction(txRow(), lifecycle('o_opdone', { next: { code: 'under_billing', manual: false } }), S6).kind, 'move');
  eq('nextAction: cancelled → none; last stage → none', [P.nextAction(txRow({ cancelled_at: 'x' }), lifecycle('o_new'), S2).kind, P.nextAction(txRow(), lifecycle('o_collection', { next: null }), S2).why], ['none', 'last']);
  eq('kindFromName: B/L, invoice, packing, declaration, appointment, EIR, unknown',
    ['MSC BL 123.pdf', 'Commercial Invoice.pdf', 'packing list.pdf', 'بيان جمركي.pdf', 'TASTO appointment.jpg', 'EIR scan.png', 'scan001.pdf'].map(P.kindFromName),
    ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment', 'empty_return_receipt', null]);
  eq('currentStep: null when no step is current (never guesses «finished»)', P.currentStep(P.stepsOf({ steps: [STEP('a', 'أ', ['new'], 'done'), STEP('b', 'ب', ['billed'], 'todo')] }, false)), null);
  eq('nextAction: no lifecycle → none (unknown), a draft still → approve', [P.nextAction(txRow(), null, []).why, P.nextAction(txRow({ is_draft: true }), null, []).kind], ['unknown', 'approve']);
  // client feedback 2026-12-15 («قديمة أو جديدة؟»): one plain status line, no «جديدة — جديدة», no other owner step's name as a detail
  const SN = P.stepsOf(lifecycle('o_new'), false), SU = P.stepsOf(lifecycle('o_under_billing'), false);
  const withDet = (st, d) => Object.assign({}, st, { detail: d });
  eq('stepTitle: «جديدة» (detail = label) / «جديدة — قيد العمل» / «تحت الفوترة» (detail = another step\'s name) / no detail when not asked',
    [P.stepTitle(withDet(SN[0], 'جديدة'), SN, true), P.stepTitle(withDet(SN[0], 'قيد العمل'), SN, true), P.stepTitle(withDet(SU[4], 'منتهية تشغيليًا'), SU, true), P.stepTitle(withDet(SN[0], 'قيد العمل'), SN, false)],
    ['جديدة', 'جديدة — قيد العمل', 'تحت الفوترة', 'جديدة']);
  eq('headStatus: cancelled › draft › «المرحلة: X» (label only) › the internal stage',
    [P.headStatus(txRow({ cancelled_at: 'x', is_draft: true }), SN), P.headStatus(txRow({ is_draft: true }), SN), P.headStatus(txRow(), [withDet(SN[0], 'جديدة')].concat(SN.slice(1))),
      P.headStatus(txRow({ operational_status: 'billed' }), [], (d, c) => d + ':' + c)],
    [{ tone: 'danger', key: 'txv_cancelled' }, { tone: 'warning', key: 'txv_status_draft' }, { tone: 'brand', key: 'txv_status_stage', vars: { stage: 'جديدة' } }, { tone: 'neutral', text: 'operational_status:billed' }]);
  eq('sectionsFor: the appointment step also mounts the empty return (the readiness «اذهب إلى الإثباتات» target)',
    P.sectionsFor(steps[2], [{ id: 'readiness' }, { id: 'empty_return' }]), ['readiness', 'empty_return']);

  section('render: three panes, the current stage first');
  let v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment', manual: false } }), docs: [{ id: 'd1', kind: 'bill_of_lading', mime_type: 'application/pdf', original_name: 'BL.pdf' }],
    shipment: { shipment_data: { bl_number: 'TESTBL1' }, invoice_items: [{}], packing_items: [] }, decl: null });
  check('loads the transaction and its lifecycle, then the files', () => (v.rc[0][0] === 'getTransaction' && v.rc[1][0] === 'txLifecycle' && v.rc.some(c => c[0] === 'listDocuments' && c[1].transactionId === TX)) || J(v.rc));
  check('header: «معاملة CC-2026-000123» (ref left-to-right), the current stage pill, client · branch, a small «عرض كامل» link to the old page, a back link', () => {
    const h = v.root.querySelector('.txv-head'), full = v.root.querySelector('[data-act="txv-full"]'), back = v.root.querySelector('[data-act="txv-back"]');
    return (/CC-2026-000123/.test(txt(h)) && !!h.querySelector('bdi') && /نشطة/.test(txt(h.querySelector('.txv-pills'))) && /تجريبي — شركة الاختبار · جدة/.test(txt(h))
      && !!full && full.getAttribute('href') === '#tx/' + TX && txt(full) === 'عرض كامل' && !full.classList.contains('btn-primary')
      && !v.root.querySelector('[data-act="txv-old"]') && !!back && back.getAttribute('href') === '#transactions') || txt(h);
  });
  check('three panes: stages, the stage, the files', () => !!(v.root.querySelector('.txv-pane-steps') && v.root.querySelector('.txv-pane-main') && v.root.querySelector('.txv-pane-docs')) || 'panes');
  check('right: 7 stage buttons, «نشطة» current (aria-current) and shown, «جديدة» done ✓, no «مسودة»', () => {
    const b = v.root.querySelectorAll('.txv-step');
    const cur = b.filter(x => x.getAttribute('aria-current') === 'step');
    return (b.length === 7 && cur.length === 1 && /نشطة/.test(txt(cur[0])) && cur[0].classList.contains('is-shown') && /✓/.test(txt(b[0])) && !b.some(x => /مسودة/.test(txt(x)))) || b.map(txt);
  });
  check('middle: the stage title, «دخلت هذه المرحلة …» with its cause, and its parts of the old page mounted (declaration reading + declarations)', () => {
    const m = v.root.querySelector('.txv-pane-main');
    return (/نشطة/.test(txt(m.querySelector('.txv-stage-title'))) && /دخلت هذه المرحلة/.test(txt(m)) && /بتسجيل البيان الجمركي/.test(txt(m))
      && J(v.mounted[0]) === J(['declaration_reading', 'declarations'])) || J({ m: txt(m), mounted: v.mounted });
  });
  check('middle: ONE main button — «ارفع بطاقة الموعد» (the appointment card moves it on), linking to the cards page', () => {
    const btns = v.root.querySelectorAll('.txv-next .btn-primary');
    return (btns.length === 1 && /ارفع بطاقة الموعد/.test(txt(btns[0])) && btns[0].getAttribute('href') === 'ocr.html#appt-tx=' + TX) || btns.map(txt);
  });
  check('left: the drop box, what was read (B/L ✓, invoice ✓, packing / declaration not yet), the files list', () => {
    const d = v.root.querySelector('.txv-pane-docs');
    const reads = d.querySelectorAll('.txv-readlist li');
    return (/أسقط أي مستند هنا/.test(txt(d.querySelector('.txv-drop'))) && reads.length === 4 && reads[0].classList.contains('is-ok') && reads[1].classList.contains('is-ok')
      && reads[2].classList.contains('is-off') && d.querySelectorAll('.txv-doc').length === 1 && /بوليصة الشحن/.test(txt(d.querySelector('.txv-doc')))) || txt(d);
  });
  await acheck('a file opens through a short signed link (120 s)', async () => {
    v.root.querySelector('[data-doc="d1"]').click(); await settle();
    return (v.rc.some(c => c[0] === 'documentUrl' && c[1] === 'd1' && c[2] === 120) && v.ctx.opened[0] === 'https://x.supabase.co/signed') || J(v.rc.slice(-2));
  });
  await acheck('a click on another stage shows it in the middle (its own parts; no next button for a stage that is not current)', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /إرجاع الحاوية الفارغة/.test(txt(b)))[0].click(); await settle();
    const m = v.root.querySelector('.txv-pane-main');
    return (/إرجاع الحاوية الفارغة/.test(txt(m.querySelector('.txv-stage-title'))) && /لم يحن وقت/.test(txt(m)) && !m.querySelector('.txv-next')
      && J(v.mounted[v.mounted.length - 1]) === J(['empty_return', 'containers'])) || J({ t: txt(m), mounted: v.mounted });
  });
  await acheck('the folded «الحاويات والرسائل والسجل» mounts its parts once, when opened', async () => {
    const det = v.root.querySelector('.txv-more'), n = v.mounted.length;
    det.open = true; det.dispatch('toggle'); det.dispatch('toggle'); await settle();
    return (v.mounted.length === n + 1 && J(v.mounted[n]) === J(['msg-thread', 'audit-trail'])) || J(v.mounted);
  });

  check('another stage opened: a «تعرض … المعاملة الآن في …» line (the waiting line kept); the current step is marked, the others say «للعرض فقط»', () => {
    const m = v.root.querySelector('.txv-pane-main'), vw = m.querySelector('.txv-viewing');
    const li = v.root.querySelectorAll('.txv-step-li'), todo = v.root.querySelectorAll('.txv-step').filter(b => /إرجاع الحاوية الفارغة/.test(txt(b)))[0];
    return (!!vw && /إرجاع الحاوية الفارغة/.test(txt(vw)) && /المعاملة الآن في «نشطة»/.test(txt(vw)) && /لم يحن وقت/.test(txt(m))
      && li.filter(x => x.classList.contains('is-current')).length === 1 && todo.getAttribute('title') === 'للعرض فقط'
      && !v.root.querySelector('.txv-step[aria-current="step"]').getAttribute('title')) || txt(m);
  });
  await acheck('«ارجع للمرحلة الحالية» shows the current stage again and drops the viewing line', async () => {
    v.root.querySelector('[data-act="txv-back-current"]').click(); await settle();
    const shown = v.root.querySelector('.txv-step.is-shown');
    return (shown.getAttribute('aria-current') === 'step' && !v.root.querySelector('.txv-viewing')) || txt(shown);
  });
  section('the main button');
  v = await show({ tx: txRow({ is_draft: true, operational_status: 'new' }), lc: lifecycle('o_new', { next: { code: 'customs_declaration' } }) });
  check('a draft (approval state unreadable): never a primary «اعتمد» — a secondary «افتح بطاقة الاعتماد», the stage dot is yellow, a «بانتظار الاعتماد» pill', () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    return (!!b && /افتح بطاقة الاعتماد/.test(txt(b)) && !b.classList.contains('btn-primary') && !!v.root.querySelector('.txv-step.is-shown .txv-dot-warn') && /بانتظار الاعتماد/.test(txt(v.root.querySelector('.txv-pills')))
      && J(v.mounted[0]) === J(['draft_approval', 'completeness'])) || txt(v.root);
  });
  check('a draft: the header has ONE status pill «مسودة — بانتظار الاعتماد» (no «جديدة — جديدة», no second pill); the title does not repeat the label', () => {
    const pills = v.root.querySelector('.txv-pills').querySelectorAll('.badge');
    return (pills.length === 1 && txt(pills[0]) === 'مسودة — بانتظار الاعتماد' && !/جديدة — جديدة/.test(txt(v.root.querySelector('.txv-head')))
      && !/جديدة — جديدة/.test(txt(v.root.querySelector('.txv-stage-title')))) || pills.map(txt);
  });
  // the main button by the draft card's step (UI/UX audit, Top-10 #2)
  const EXT1 = '00000000-0000-4000-8000-0000000000e1', M1 = '00000000-0000-4000-8000-0000000000e2';
  const draftShow = (appr, roles) => show({ tx: txRow({ is_draft: true, operational_status: 'new' }), lc: lifecycle('o_new', { next: { code: 'customs_declaration' } }), appr }, roles);
  const hintOf = r => txt(r.querySelector('.txv-next .txv-next-hint'));
  v = await draftShow({ is_draft: true });
  check('draft without a declaration: the main button is «اقرأ البيان التحضيري» → ocr.html#decl-tx, with the reason approval is not possible yet', () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    return (!!b && /اقرأ البيان التحضيري/.test(txt(b)) && b.getAttribute('href') === 'ocr.html#decl-tx=' + TX && /لا يمكن اعتماد المعاملة بعد/.test(hintOf(v.root))
      && v.rc.some(c => c[0] === 'getTransactionApproval' && c[1] === TX)) || txt(v.root.querySelector('.txv-next'));
  });
  v = await draftShow({ is_draft: true, declaration_approval: { extraction_id: EXT1 } });
  // owner decision 2026-12-12 (5): the match is prepared in the draft card from the saved readings — the main button stays
  // on the page («اعتمد المعاملة», focuses the card: an unticked confirmation box first, else its approve), never a link out
  await acheck('declaration reading confirmed, no saved match: «اعتمد المعاملة» (primary, no link out) focuses the card\'s unticked box first, never approves', async () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    const sec = v.root.querySelector('[data-section="draft_approval"]');
    if (!b || !/اعتمد المعاملة/.test(txt(b)) || b.getAttribute('href') || !b.classList.contains('btn-primary') || !/بطاقة المسودة من القراءات المحفوظة/.test(hintOf(v.root))) return txt(v.root.querySelector('.txv-next'));
    let pressed = 0, focused = '';
    const cb = v.ctx.document.createElement('input'); cb.setAttribute('type', 'checkbox'); cb.focus = () => { focused = 'box'; }; sec.appendChild(cb);
    const go = v.ctx.document.createElement('button'); go.setAttribute('data-act', 'txd-approve'); go.addEventListener('click', () => { pressed++; }); go.focus = () => { focused = 'approve'; }; sec.appendChild(go);
    b.click(); await settle();
    const first = focused;
    cb.checked = true; focused = '';
    b.click(); await settle();
    return (pressed === 0 && first === 'box' && focused === 'approve') || J({ pressed, first, focused });
  });
  const READY = (overall, counts) => ({ is_draft: true, declaration_approval: { extraction_id: EXT1 }, last_three_way_match: { id: M1, declaration_extraction_id: EXT1, overall, counts } });
  v = await draftShow(READY('match', { match: 5 }));
  await acheck('a clean saved match: «اعتمد المعاملة» (primary) focuses the draft card\'s own approve button and never presses it', async () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    const sec = v.root.querySelector('[data-section="draft_approval"]');
    let pressed = 0, focused = false;
    const go = v.ctx.document.createElement('button'); go.setAttribute('data-act', 'txd-approve'); go.addEventListener('click', () => { pressed++; }); sec.appendChild(go);
    go.focus = () => { focused = true; };
    if (!b || !/اعتمد المعاملة/.test(txt(b)) || !b.classList.contains('btn-primary') || !/جاهزة للاعتماد/.test(hintOf(v.root))) return txt(v.root.querySelector('.txv-next'));
    b.click(); await settle();
    return (pressed === 0 && focused) || J({ pressed, focused });
  });
  v = await draftShow(READY('review', { match: 4, partial: 1 }));
  await acheck('a match with differences: «اعتمد المعاملة» only leads to the card\'s confirmation (never approves by itself), the hint says what is needed', async () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    const sec = v.root.querySelector('[data-section="draft_approval"]');
    let pressed = 0;
    const go = v.ctx.document.createElement('button'); go.setAttribute('data-act', 'txd-approve'); go.addEventListener('click', () => { pressed++; }); sec.appendChild(go);
    b.click(); await settle();
    return (pressed === 0 && /اختلافات/.test(hintOf(v.root))) || J({ pressed, h: hintOf(v.root) });
  });
  v = await draftShow(READY('match', { match: 5 }), ['accountant']);
  check('without the ops-writer role: «اعتمد المعاملة» disabled, the reason in words', () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    return (!!b && b.disabled === true && /صلاحية العمليات/.test(hintOf(v.root))) || txt(v.root.querySelector('.txv-next'));
  });
  v = await draftShow({ is_draft: true }, ['accountant']);
  check('without the role and before the declaration: a disabled button with both reasons, no link out', () => {
    const b = v.root.querySelector('[data-act="txv-approve"]');
    return (!!b && b.disabled === true && !b.getAttribute('href') && /لم تُؤكَّد قراءة البيان التحضيري/.test(hintOf(v.root)) && /صلاحية العمليات/.test(hintOf(v.root))) || txt(v.root.querySelector('.txv-next'));
  });
  // review fix: the header follows the draft card (tx-draft.js listen / stateOf)
  {
    let fn = null;
    const vv = await show({ tx: txRow({ is_draft: true, operational_status: 'new' }), lc: lifecycle('o_new', { next: { code: 'customs_declaration' } }),
      appr: { is_draft: true, declaration_approval: { extraction_id: EXT1 } } }, null, null, ctx => { ctx.w.MarsaOps.txDraft.listen = (id, f) => { if (id === TX) fn = f; }; });
    await acheck('the card cannot match (no invoice + B/L reading): the header shows «فتح المطابقة التفصيلية» (link) with the reason, the «اعتمد» button hidden', async () => {
      if (typeof fn !== 'function') return 'no listener';
      fn({ state: 'need_docs', approvable: false, text: 'لا توجد قراءة' }); await settle();
      const l = vv.root.querySelector('[data-act="txv-approve-detail"]'), b = vv.root.querySelector('[data-act="txv-approve"]');
      return (!!l && !l.hidden && l.getAttribute('href') === 'ocr.html#match-tx=' + TX + '&decl=' + EXT1 && /فتح المطابقة التفصيلية/.test(txt(l)) && b.hidden === true
        && /تعذّرت المطابقة داخل البطاقة: لا توجد قراءة/.test(hintOf(vv.root))) || txt(vv.root.querySelector('.txv-next'));
    });
    await acheck('the card is ready with differences: «اعتمد المعاملة» back, the hint from the card\'s own result', async () => {
      fn({ state: 'ready', approvable: true, clean: false }); await settle();
      const l = vv.root.querySelector('[data-act="txv-approve-detail"]'), b = vv.root.querySelector('[data-act="txv-approve"]');
      return (l.hidden === true && b.hidden === false && /اختلافات/.test(hintOf(vv.root))) || txt(vv.root.querySelector('.txv-next'));
    });
    await acheck('the card is ready and clean: «بلا اختلافات» in the hint', async () => {
      fn({ state: 'ready', approvable: true, clean: true }); await settle();
      return /بلا اختلافات/.test(hintOf(vv.root)) || hintOf(vv.root);
    });
  }
  eq('approveStep (pure): await_decl / await_match / ready / ready+diff / no API state',
    [P.approveStep({ is_draft: true }, true, TX).kind, P.approveStep({ is_draft: true, declaration_approval: { extraction_id: EXT1 } }, true, TX).key,
      P.approveStep(READY('match', {}), true, TX).kind, P.approveStep(READY('mismatch', { mismatch: 1 }), true, TX).confirm, P.approveStep(null, true, TX).kind],
    ['link', 'txv_approve', 'approve', true, 'open']);
  eq('approveStep (pure): await_match is an in-page approve (kind approve, the inline reason, the detailed page kept as a link value only)',
    (function () { const s2 = P.approveStep({ is_draft: true, declaration_approval: { extraction_id: EXT1 } }, true, TX); return [s2.kind, s2.why, s2.detail, s2.href || null]; })(),
    ['approve', ['txv_appr_inline'], 'ocr.html#match-tx=' + TX + '&decl=' + EXT1, null]);
  v = await show({ tx: txRow({ operational_status: 'empty_return' }), lc: lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true, docs_missing: [] } }) });
  await acheck('a manual next stage: «انقل المعاملة إلى «تحت الفوترة»» → confirm → setTransactionStatus(tx, next, \'\', idem) → reload', async () => {
    const b = v.root.querySelector('[data-act="txv-move"]');
    if (!b || !/انقل المعاملة إلى «تحت الفوترة»/.test(txt(b))) return txt(v.root.querySelector('.txv-next'));
    v.st.lc = lifecycle('o_under_billing', { next: { code: 'under_billing', manual: true } });
    b.click(); await settle(12);
    const call = v.rc.filter(c => c[0] === 'setTransactionStatus')[0];
    return (v.log.confirms === 1 && call && call[2] === 'operationally_complete' && call[4] === 'idem-1' && v.log.toasts.some(x => x[1] === 'success')
      && /تحت الفوترة/.test(txt(v.root.querySelector('.txv-step.is-shown')))) || J({ rc: v.rc, toasts: v.log.toasts });
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true } }), moveErr: 'MRS_DOCS_MISSING' });
  await acheck('missing documents: a clear message (the old screen keeps the override), the button comes back', async () => {
    const b = v.root.querySelector('[data-act="txv-move"]'); b.click(); await settle(10);
    return (v.log.toasts.some(x => /مستندات مطلوبة ناقصة/.test(x[0]) && x[1] === 'danger') && !b.disabled) || J(v.log.toasts);
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true } }) }, ['accountant']);
  check('without the ops-writer role: the move button is shown but disabled, the drop box is disabled', () => {
    const b = v.root.querySelector('[data-act="txv-move"]'), inp = v.root.querySelector('.txv-file');
    return (!!b && b.disabled === true && inp.disabled === true && v.root.querySelector('.txv-drop').classList.contains('is-disabled')) || 'ro';
  });
  v = await show({ tx: txRow({ cancelled_at: '2026-12-01' }), lc: lifecycle('o_active', { cancelled: true }) });
  check('cancelled: «ملغاة» pill, the view-only note, no main button', () => (/ملغاة/.test(txt(v.root.querySelector('.txv-pills'))) && /للعرض فقط/.test(txt(v.root)) && !v.root.querySelector('.txv-next .btn')) || txt(v.root));

  // phase 2 (20261216010100): «متابعة التحصيل» and closing; the move button follows the roles the server accepts
  v = await show({ tx: txRow({ operational_status: 'billed' }), lc: lifecycle('o_billed', { next: { code: 'collection', manual: true, docs_missing: [] } }) }, ['clearance_staff']);
  check('billed → «متابعة التحصيل»: shown to clearance staff but disabled, with «هذا الانتقال لصلاحية أخرى»', () => {
    const b = v.root.querySelector('[data-act="txv-move"]');
    return (!!b && /انقل المعاملة إلى «متابعة التحصيل»/.test(txt(b)) && b.disabled === true && /لصلاحية أخرى/.test(txt(v.root.querySelector('.txv-next')))) || txt(v.root.querySelector('.txv-next'));
  });
  v = await show({ tx: txRow({ operational_status: 'billed' }), lc: lifecycle('o_billed', { next: { code: 'collection', manual: true, docs_missing: [] } }) }, ['accountant']);
  await acheck('the accountant moves billed → «متابعة التحصيل» (setTransactionStatus collection)', async () => {
    const b = v.root.querySelector('[data-act="txv-move"]');
    if (!b || b.disabled) return 'disabled';
    v.st.lc = lifecycle('o_collection', { next: { code: 'closed', manual: true } });
    b.click(); await settle(12);
    const call = v.rc.filter(c => c[0] === 'setTransactionStatus')[0];
    return (call && call[2] === 'collection' && /متابعة التحصيل/.test(txt(v.root.querySelector('.txv-step.is-shown')))) || J(v.rc);
  });
  check('in «متابعة التحصيل» the main button CLOSES with its own words (not «انتقل إلى «متابعة التحصيل»»); the accountant may not close', () => {
    const b = v.root.querySelector('[data-act="txv-move"]');
    return (!!b && /أغلق المعاملة — تم التحصيل/.test(txt(b)) && !/متابعة التحصيل/.test(txt(b)) && b.disabled === true) || txt(v.root.querySelector('.txv-next'));
  });
  v = await show({ tx: txRow({ operational_status: 'collection' }), lc: lifecycle('o_collection', { next: { code: 'closed', manual: true } }) }, ['admin']);
  await acheck('the admin closes: the close confirmation, setTransactionStatus closed, «أُغلقت المعاملة.»', async () => {
    let asked = null;
    v.api.confirm = o => { asked = o; return Promise.resolve(true); };
    const b = v.root.querySelector('[data-act="txv-move"]'); b.click(); await settle(12);
    const call = v.rc.filter(c => c[0] === 'setTransactionStatus')[0];
    return (call && call[2] === 'closed' && v.log.toasts.some(x => x[0] === 'أُغلقت المعاملة.')) || J({ rc: v.rc, toasts: v.log.toasts });
  });
  eq('nextAction: closing inside «متابعة التحصيل» → close, labelled by the internal stage «مغلقة», closing roles only',
    (a => [a.kind, a.to, a.close, a.inside, a.label, J(a.roles)])(P.nextAction(txRow({ operational_status: 'collection' }), lifecycle('o_collection', { next: { code: 'closed', manual: true } }), P.stepsOf(lifecycle('o_collection'), false))),
    ['move', 'closed', true, true, 'مغلقة', J(['accounts_manager', 'supervisor', 'admin'])]);

  section('the drop box (no reading: the type from the name, confirmed by the staff)');
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), docs: [] });
  await acheck('a dropped file gets a row: the type suggested from its name, «احفظ في المعاملة»; nothing is uploaded or read before the click', async () => {
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'TASTO appointment card.pdf', type: 'application/pdf', size: 1000 }];
    inp.dispatch('change'); await settle(6);
    const row = v.root.querySelector('.txv-dl'), sel = row && row.querySelector('select');
    return (!!sel && sel.value === 'appointment' && /مقترح من اسم الملف/.test(txt(row)) && !v.rc.some(c => c[0] === 'uploadDocument' || c[0] === 'aiExtract')) || J({ rc: v.rc, row: txt(row) });
  });
  await acheck('«احفظ» uploads with that kind; the row says saved; its stage is marked «تحتاج مراجعة» (yellow !) and the files reload', async () => {
    const n = v.rc.length;
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(12);
    const up = v.rc.filter(c => c[0] === 'uploadDocument')[0];
    const step = v.root.querySelectorAll('.txv-step').filter(b => /منتهية تشغيليًا/.test(txt(b)))[0];
    return (up && up[1].kind === 'appointment' && up[1].transactionId === TX && up[1].source === 'upload' && /حُفظ: بطاقة الموعد/.test(txt(v.root.querySelector('.txv-dl')))
      && !!step && !!step.querySelector('.txv-dot-warn') && v.rc.slice(n).some(c => c[0] === 'listDocuments')) || J(v.rc.slice(n));
  });
  await acheck('the drop log survives a stage click; the marked stage shows the note and «اقرأه وأكمل» → the appointment cards page', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /منتهية تشغيليًا/.test(txt(b)))[0].click(); await settle();
    const mk = v.root.querySelector('.txv-mark'), a = mk && mk.querySelector('a');
    return (v.root.querySelectorAll('.txv-dl').length === 1 && !!mk && /بانتظار المراجعة/.test(txt(mk)) && /بطاقة الموعد/.test(txt(mk)) && !!a && a.getAttribute('href') === 'ocr.html#appt-tx=' + TX)
      || txt(v.root.querySelector('.txv-pane-main'));
  });
  await acheck('a name that says nothing: «اختر نوع المستند» with «احفظ» disabled until a type is chosen', async () => {
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'scan001.pdf', type: 'application/pdf', size: 10 }];
    inp.dispatch('change'); await settle(4);
    const row = v.root.querySelector('.txv-dl'), sel = row.querySelector('select'), save = row.querySelector('[data-act="txv-save"]');
    if (!(save.disabled === true && sel.value === '' && /اختر نوع المستند/.test(txt(row)))) return txt(row);
    sel.value = 'customs_declaration'; sel.dispatch('change');
    return save.disabled === false || 'still disabled';
  });
  await acheck('«إلغاء» removes the row without any call', async () => {
    const n = v.rc.length, rows = v.root.querySelectorAll('.txv-dl').length;
    v.root.querySelector('.txv-dl [data-act="txv-discard"]').click(); await settle();
    return (v.root.querySelectorAll('.txv-dl').length === rows - 1 && v.rc.length === n) || 'discard';
  });
  await acheck('a file over 25 MB is refused at once (no save button, no call)', async () => {
    const n = v.rc.length, inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'huge.pdf', type: 'application/pdf', size: 30 * 1024 * 1024 }];
    inp.dispatch('change'); await settle(4);
    const row = v.root.querySelector('.txv-dl');
    return (v.rc.length === n && /أكبر من 25/.test(txt(row)) && !row.querySelector('[data-act="txv-save"]')) || txt(row);
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_new', { next: { code: 'customs_declaration' } }) });
  await acheck('the checklist «رفع» (uploadShortcut hook) presets the kind of the next dropped file', async () => {
    v.hooks.uploadShortcut('bill_of_lading');
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'scan9.pdf', type: 'application/pdf', size: 10 }];
    inp.dispatch('change'); await settle(4);
    const sel = v.root.querySelector('.txv-dl select');
    return (sel.value === 'bill_of_lading' && /قائمة المستندات المطلوبة/.test(txt(v.root.querySelector('.txv-dl')))) || sel.value;
  });

  section('refresh, permissions, lifecycle errors');
  v = await show({ tx: txRow({ operational_status: 'appointment' }), lc: lifecycle('o_opdone', { next: { code: 'empty_return' } }) });
  await acheck('a section\'s refresh (after a save) reloads the transaction but keeps the chosen stage and the drop log', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /نشطة/.test(txt(b)))[0].click(); await settle();
    const inp = v.root.querySelector('.txv-file'); inp.files = [{ name: 'x.pdf', type: 'application/pdf', size: 1 }]; inp.dispatch('change'); await settle();
    const before = v.rc.filter(c => c[0] === 'getTransaction').length;
    await v.hooks.refresh(); await settle(8);
    return (v.rc.filter(c => c[0] === 'getTransaction').length === before + 1 && /نشطة/.test(txt(v.root.querySelector('.txv-step.is-shown'))) && v.root.querySelectorAll('.txv-dl').length === 1)
      || J({ shown: txt(v.root.querySelector('.txv-step.is-shown')), dl: v.root.querySelectorAll('.txv-dl').length });
  });
  await acheck('«أثبت إرجاع الفارغ» (focus) switches to the empty-return stage', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /منتهية تشغيليًا/.test(txt(b)))[0].click(); await settle();
    const b = v.root.querySelector('[data-act="txv-focus"]'); if (!b) return 'no focus button';
    b.click(); await settle();
    return /إرجاع الحاوية الفارغة/.test(txt(v.root.querySelector('.txv-step.is-shown'))) || txt(v.root.querySelector('.txv-step.is-shown'));
  });
  v = await show({ tx: txRow({ branch_id: 'other-branch' }), lc: lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true } }) }, ['clearance_staff'],
    { can(set, br) { return br !== 'other-branch' && ['opsWriter', 'staff'].indexOf(set) !== -1; } });
  check('an ops writer of ANOTHER branch: the move button and the drop box are disabled (the old page\'s branch rule)', () => {
    const b = v.root.querySelector('[data-act="txv-move"]'), inp = v.root.querySelector('.txv-file');
    return (!!b && b.disabled === true && inp.disabled === true && /لموظفي فرع المعاملة/.test(txt(v.root.querySelector('.txv-drop')))) || 'branch';
  });
  // review fix: uploading follows the old page's «إضافة مستند آخر» rule (the branch staff, R.staff), not the ops writers
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['accountant'], { can(set) { return set === 'staff'; } });
  await acheck('a staff member without the ops-writer role (accountant…) may upload: the drop box is enabled and the file is saved; no «تعديل البيانات»', async () => {
    const inp = v.root.querySelector('.txv-file');
    if (inp.disabled) return 'drop disabled';
    inp.files = [{ name: 'BL 1.pdf', size: 10 }]; inp.dispatch('change'); await settle();
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(8);
    return (v.rc.some(c => c[0] === 'uploadDocument') && !v.root.querySelector('[data-act="txv-edit"]') && !!v.root.querySelector('.txv-upopts')) || J(v.rc.map(c => c[0]));
  });
  v = await show({ tx: txRow({ cancelled_at: '2026-12-01' }), lc: lifecycle('o_active', { cancelled: true }), docs: [] }, ['clearance_staff']);
  check('a cancelled transaction: no upload (the drop box disabled, no options)', () => (v.root.querySelector('.txv-file').disabled === true && !v.root.querySelector('.txv-upopts')) || 'cancelled upload');
  v = await show({ tx: txRow({ operational_status: 'customs_declaration' }), lc: null, lcErr: true });
  check('the lifecycle cannot be read: a warning with «أعد المحاولة», and the parts of the transaction\'s own stage are still shown', () => {
    const m = v.root.querySelector('.txv-pane-main');
    return (/تعذّر تحميل مراحل المعاملة/.test(txt(m)) && !!m.querySelector('[data-act="txv-retry"]') && J(v.mounted[0]) === J(['declaration_reading', 'declarations'])) || J({ m: txt(m), mounted: v.mounted });
  });
  check('a bad id: a clear warning, no call', () => {
    const ctx = context(); const root = ctx.document.createElement('div');
    ctx.w.MarsaOps.views.txv.render(root, mkApi(ctx, {}, ['clearance_staff']).api, 'not-a-uuid');
    return /رابط المعاملة غير صحيح/.test(txt(root)) || txt(root);
  });

  /* ------------------------------------------------------------ phase 3: the checklist «الإجراءات» */
  section('checklist: pure helpers');
  eq('actTone: done green, open yellow, late red, todo / archive grey', ['done', 'open', 'late', 'todo', 'archive', 'x'].map(P.actTone),
    ['success', 'warning', 'danger', 'neutral', 'neutral', 'neutral']);
  eq('actSign: a sign beside every strong colour (✓ / !)', ['done', 'open', 'late', 'todo', 'archive'].map(P.actSign), ['✓', '!', '!', '', '']);
  eq('actStatus: late carries its days; archive says «غير موثّق — أرشيف» (its own key, never late)',
    [P.actStatus({ status: 'late', days_open: 4 }), P.actStatus({ status: 'archive' }), P.actStatus({ status: 'open', days_open: 1 })].map(x => [x.tone, x.key, x.vars]),
    [['danger', 'txv_act_late', { n: 4 }], ['neutral', 'txv_act_archive', null], ['warning', 'txv_act_open', null]]);
  const AQ = (key, ar, opts, ans, extra) => Object.assign({ key, label_ar: ar, label_en: key, kind: 'yes_no', visible: true, done: ['yes'],
    options: (opts || ['yes', 'no']).map(v => ({ value: v, label_ar: { yes: 'نعم', no: 'لا', office: 'المكتب', client: 'العميل', original: 'أصلية', telex: 'تلكس' }[v], label_en: v })),
    answer: ans ? Object.assign({ by_name: 'موظف تجريبي', at: '2026-12-02T08:00:00Z', document_id: null, source: 'staff' }, ans) : null }, extra || {});
  const AI = (code, step, status, qs, extra) => Object.assign({ action_id: 'a-' + code, code, step_code: step, step_state: 'current', label_ar: code, label_en: code, sort: 10,
    status, done_by: null, days_open: null, red_after_days: 3, allows_receipt: false, receipt_kind: null, proof_document_id: null, questions: qs }, extra || {});
  const lcSteps = P.stepsOf(lifecycle('o_active'), false);
  const items = [AI('port_invoice', 'o_active', 'open', [AQ('requested', 'طُلبت؟')], { sort: 20 }), AI('discharge_invoice', 'o_active', 'todo', [AQ('requested', 'طُلبت؟')], { sort: 10 }),
    AI('do_invoice', 'o_new', 'late', [AQ('requested', 'طُلبت؟')], { step_state: 'done' }), AI('bl_release', 'o_new', 'done', [AQ('arrived', 'وصلت؟')], { step_state: 'done' }),
    AI('empty_proof', 'o_empty', 'todo', [AQ('requested', 'طُلب؟')], { step_state: 'todo' })];
  eq('actsForView (current step): unfinished items of earlier steps on top (done ones not carried), own items by sort',
    (v => [v.carry.map(i => i.code), v.own.map(i => i.code)])(P.actsForView(items, lcSteps, 'o_active', true)), [['do_invoice'], ['discharge_invoice', 'port_invoice']]);
  eq('actsForView (another step): no carry-over, only that step\'s items', (v => [v.carry.length, v.own.map(i => i.code)])(P.actsForView(items, lcSteps, 'o_new', false)), [0, ['bl_release', 'do_invoice']]);
  eq('actsForView: a later step\'s open item is never carried back', P.actsForView([AI('x', 'o_billed', 'open', [])], lcSteps, 'o_active', true).carry.length, 0);
  eq('visibleQuestions: the questions the server hides (after / show_if) are left out',
    P.visibleQuestions({ questions: [AQ('requested', 'a'), AQ('paid', 'b', null, null, { visible: false })] }).map(q => q.key), ['requested']);
  eq('lastAnswer: the newest answer of the visible questions', P.lastAnswer({ questions: [AQ('a', 'a', null, { value: 'yes', at: '2026-12-01', by_name: 'أ' }),
    AQ('b', 'b', null, { value: 'yes', at: '2026-12-03', by_name: 'ب' }), AQ('c', 'c', null, { value: 'yes', at: '2026-12-09', by_name: 'ج' }, { visible: false })] }).by_name, 'ب');
  const payItem = AI('do_invoice', 'o_new', 'open', [AQ('requested', 'طُلبت؟', null, { value: 'yes' }), AQ('paid', 'سُدّدت؟'), AQ('payer', 'من سدّد؟', ['office', 'client'], null, { kind: 'office_client', visible: false })],
    { allows_receipt: true, receipt_kind: 'operator_invoice' });
  eq('receiptTarget: the last visible «yes» question (paid), value «yes»; a question already answered keeps its value',
    [P.receiptTarget(payItem), P.receiptTarget(AI('e', 'o_empty', 'open', [AQ('arrived', 'وصل؟', null, { value: 'no' })]))], [{ question: 'paid', value: 'yes' }, { question: 'arrived', value: 'no' }]);
  eq('actDocId: the receipt on an answer first, else the proof document', [P.actDocId({ questions: [AQ('a', 'a', null, { value: 'yes', document_id: 'd9' })], proof_document_id: 'd1' }),
    P.actDocId({ questions: [], proof_document_id: 'd1' }), P.actDocId({ questions: [] })], ['d9', 'd1', null]);

  section('checklist: render, answer, receipt, read-only, error');
  const ACTS = (o) => Object.assign({ transaction_id: TX, is_archive: false, cancelled: false, can_answer: true, today: '2026-12-09',
    items: [
      AI('port_invoice', 'o_active', 'open', [AQ('requested', 'طُلبت الفاتورة؟', null, { value: 'yes', by_name: 'موظف تجريبي', at: '2026-12-05T10:00:00Z' }), AQ('paid', 'سُدّدت؟')],
        { label_ar: 'فاتورة الموانئ', days_open: 1, allows_receipt: true, receipt_kind: 'operator_invoice' }),
      AI('extension_invoice', 'o_active', 'late', [AQ('exists', 'توجد فاتورة تمديد؟')], { label_ar: 'فاتورة التمديد', days_open: 4, sort: 30 }),
      AI('do_invoice', 'o_new', 'late', [AQ('requested', 'طُلبت؟')], { label_ar: 'فاتورة إذن التسليم', step_state: 'done', days_open: 6 }),
      AI('bl_release', 'o_new', 'done', [AQ('arrived', 'وصلت؟', null, { value: 'yes' })], { label_ar: 'البوليصة', step_state: 'done' }),
      AI('send_bundle', 'o_billed', 'todo', [AQ('sent', 'أُرسل؟')], { label_ar: 'دمج الملف وإرساله', step_state: 'todo' })
    ] }, o || {});
  const answered = o => {   // the server's new state after paid = yes with a receipt
    const a = ACTS(); const it = a.items[0];
    it.questions[1].answer = { value: o.value, label_ar: 'نعم', by_name: 'موظف تجريبي', at: '2026-12-09T09:00:00Z', document_id: o.documentId || null, source: 'staff' };
    it.status = o.value === 'yes' ? 'done' : 'open'; it.days_open = null; a.item = it; return a;
  };
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS(), answer: answered, docs: [] });
  check('loads tx_actions with the transaction and its lifecycle', () => v.rc.some(c => c[0] === 'txActions' && c[1] === TX) || J(v.rc));
  check('not an archive transaction: no «من الأرشيف» pill', () => !/من الأرشيف/.test(txt(v.root.querySelector('.txv-pills'))) || txt(v.root.querySelector('.txv-pills')));
  {
    const va = await show({ tx: txRow(), lc: lifecycle('o_opdone'), acts: ACTS({ is_archive: true }), docs: [] });
    check('an archive transaction (tx_actions is_archive): the header says «من الأرشيف»', () => /من الأرشيف/.test(txt(va.root.querySelector('.txv-pills'))) || txt(va.root.querySelector('.txv-pills')));
  }
  check('the checklist sits after the mark box, before the stage\'s sections', () => {
    const m = v.root.querySelector('.txv-pane-main'), kids = m.children.map(n => n.className);
    const iMark = kids.indexOf('txv-markbox'), iActs = kids.indexOf('txv-acts'), iSec = kids.indexOf('txv-sections');
    return (iMark >= 0 && iActs === iMark + 1 && iSec > iActs) || J(kids);
  });
  check('current stage: «لم تكتمل من مراحل سابقة» on top with the late «فاتورة إذن التسليم» (from «جديدة»); done earlier items not carried; later stage items not shown', () => {
    const box = v.root.querySelector('.txv-acts'), lists = box.querySelectorAll('.txv-act-list');
    const carry = lists[0].querySelectorAll('.txv-act').map(n => n.getAttribute('data-act-code')), own = lists[1].querySelectorAll('.txv-act').map(n => n.getAttribute('data-act-code'));
    return (/لم تكتمل من مراحل سابقة/.test(txt(box)) && lists[0].classList.contains('is-carry') && J(carry) === J(['do_invoice']) && J(own) === J(['port_invoice', 'extension_invoice'])
      && /من مرحلة «جديدة»/.test(txt(lists[0]))) || J({ carry, own, t: txt(box) });
  });
  check('status words with a coloured dot: yellow «لم يكتمل» + «!», red «متأخر — منذ 4 يوم»', () => {
    const r = c => v.root.querySelector('.txv-act[data-act-code="' + c + '"]');
    const p = r('port_invoice'), e = r('extension_invoice');
    return (p.getAttribute('data-tone') === 'warning' && /لم يكتمل/.test(txt(p.querySelector('.txv-act-status'))) && txt(p.querySelector('.txv-dot')) === '!' && !!p.querySelector('.txv-dot-act-open')
      && e.getAttribute('data-tone') === 'danger' && /متأخر — منذ 4 يوم/.test(txt(e.querySelector('.txv-act-status'))) && !!e.querySelector('.txv-dot-act-late')) || txt(p) + ' | ' + txt(e);
  });
  check('one button group per visible question (role=group), the chosen value aria-pressed=true, the «by whom · when» line', () => {
    const p = v.root.querySelector('.txv-act[data-act-code="port_invoice"]');
    const groups = p.querySelectorAll('.txv-act-opts'), req = groups[0].querySelectorAll('.txv-act-opt'), paid = groups[1].querySelectorAll('.txv-act-opt');
    return (groups.length === 2 && groups[0].getAttribute('role') === 'group' && groups[0].getAttribute('aria-label') === 'طُلبت الفاتورة؟'
      && req[0].getAttribute('aria-pressed') === 'true' && req[1].getAttribute('aria-pressed') === 'false' && paid.every(b => b.getAttribute('aria-pressed') === 'false')
      && txt(req[0]) === 'نعم' && /آخر إجابة: موظف تجريبي · .*2026/.test(txt(p.querySelector('.txv-act-by'))) && !req[0].disabled) || txt(p);
  });
  await acheck('an answer: answerTxAction(tx, action, question, value) with an idempotency key; only the checklist is redrawn (sections not remounted), the item turns green', async () => {
    const n = v.mounted.length, sections = v.root.querySelector('.txv-pane-main .txv-sections');
    v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]').click(); await settle(8);
    const call = v.rc.filter(c => c[0] === 'answerTxAction')[0];
    const p = v.root.querySelector('.txv-act[data-act-code="port_invoice"]');
    return (call && call[1].transactionId === TX && call[1].actionId === 'a-port_invoice' && call[1].question === 'paid' && call[1].value === 'yes' && call[1].documentId === null
      && call[2].idemKey === 'idem-1' && v.mounted.length === n && v.root.querySelector('.txv-pane-main .txv-sections') === sections
      && p.getAttribute('data-status') === 'done' && /تم/.test(txt(p.querySelector('.txv-act-status'))) && txt(p.querySelector('.txv-dot')) === '✓'
      && p.querySelector('.txv-act-opt[data-q="paid"][data-v="yes"]').getAttribute('aria-pressed') === 'true') || J({ call, mounted: v.mounted.length - n, t: txt(p) });
  });
  await acheck('a second click on the chosen value no longer clears silently; «مسح الإجابة» clears it (value null)', async () => {
    v.st.answer = o => ACTS();
    v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]').click(); await settle(8);
    const n1 = v.rc.filter(c => c[0] === 'answerTxAction').length;
    const clr = v.root.querySelector('.txv-act[data-act-code="port_invoice"] [data-act="txv-act-clear"][data-clear-q="paid"]');
    if (n1 !== 1 || !clr || !/مسح الإجابة/.test(txt(clr))) return J({ n1, clr: !!clr });
    clr.click(); await settle(8);
    const calls = v.rc.filter(c => c[0] === 'answerTxAction'), last = calls[calls.length - 1];
    return (calls.length === 2 && last[1].question === 'paid' && last[1].value === null) || J(last);
  });
  await acheck('another stage shows its own items without carry-over («جديدة»: the done B/L ✓ and the late invoice)', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /جديدة/.test(txt(b)))[0].click(); await settle();
    const box = v.root.querySelector('.txv-acts'), codes = box.querySelectorAll('.txv-act').map(n => n.getAttribute('data-act-code'));
    return (J(codes) === J(['bl_release', 'do_invoice']) && !box.querySelector('.is-carry') && !!box.querySelector('.txv-act[data-act-code="bl_release"] .txv-dot-act-done')) || J(codes);
  });
  await acheck('a stage without items shows no checklist block («منتهية تشغيليًا»)', async () => {
    v.root.querySelectorAll('.txv-step').filter(b => /منتهية تشغيليًا/.test(txt(b)))[0].click(); await settle();
    const box = v.root.querySelector('.txv-acts');
    return (!!box && box.hasAttribute('hidden') && !box.querySelector('.txv-act')) || txt(box);
  });

  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS(), answer: answered, docs: [] });
  await acheck('receipt: «ارفع الإيصال» presets the receipt kind; the file row names the item; save uploads (sourceRef act:<id>) then answers paid = yes with the new document', async () => {
    v.root.querySelector('.txv-act[data-act-code="port_invoice"] [data-act="txv-act-receipt"]').click();
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'scan77.pdf', type: 'application/pdf', size: 10 }];
    inp.dispatch('change'); await settle(4);
    const row = v.root.querySelector('.txv-dl'), sel = row.querySelector('select');
    if (!(sel.value === 'operator_invoice' && /إيصال «فاتورة الموانئ»/.test(txt(row)))) return J({ v: sel.value, t: txt(row) });
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const up = v.rc.filter(c => c[0] === 'uploadDocument')[0], ans = v.rc.filter(c => c[0] === 'answerTxAction')[0];
    const p = v.root.querySelector('.txv-act[data-act-code="port_invoice"]');
    return (up && up[1].kind === 'operator_invoice' && up[1].sourceRef === 'act:a-port_invoice' && ans && ans[1].actionId === 'a-port_invoice' && ans[1].question === 'paid'
      && ans[1].value === 'yes' && ans[1].documentId === 'd-new' && /أُرفق بإجراء «فاتورة الموانئ»/.test(txt(row)) && p.getAttribute('data-status') === 'done'
      && !!p.querySelector('[data-act="txv-act-doc"]')) || J({ rc: v.rc.slice(-6), row: txt(row) });
  });
  await acheck('the next plain drop is not attached to the item (the receipt goes with one file only)', async () => {
    const n = v.rc.filter(c => c[0] === 'answerTxAction').length;
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name: 'BL 5.pdf', type: 'application/pdf', size: 10 }];
    inp.dispatch('change'); await settle(4);
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const ups = v.rc.filter(c => c[0] === 'uploadDocument');
    return (ups.length === 2 && !ups[1][1].sourceRef && v.rc.filter(c => c[0] === 'answerTxAction').length === n && v.rc.filter(c => c[0] === 'txActions').length >= 2) || J(v.rc.slice(-5));
  });

  // a receipt request does not go stale: a closed picker, a stage switch, or another type drop it
  const dropOne = async (name) => {
    const inp = v.root.querySelector('.txv-file');
    inp.files = [{ name, type: 'application/pdf', size: 10 }];
    inp.dispatch('change'); await settle(4);
    return v.root.querySelector('.txv-dl');
  };
  const receiptBtn = () => v.root.querySelector('.txv-act[data-act-code="port_invoice"] [data-act="txv-act-receipt"]');
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS(), answer: answered, docs: [] });
  await acheck('receipt row says which answer saving records when the question is unanswered («سُدّدت؟: نعم»)', async () => {
    receiptBtn().click();
    const row = await dropOne('scan1.pdf');
    const ok = /عند الحفظ تُسجَّل الإجابة «سُدّدت؟: نعم»/.test(txt(row));
    row.querySelector('[data-act="txv-discard"]').click();
    return ok || txt(row);
  });
  await acheck('a picker closed with no file drops the receipt request: the next drop is a plain file', async () => {
    receiptBtn().click();
    v.root.querySelector('.txv-file').dispatch('cancel');
    const row = await dropOne('BL 7.pdf');
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const ups = v.rc.filter(c => c[0] === 'uploadDocument');
    return (!/إيصال/.test(txt(row)) && ups.length === 1 && !ups[0][1].sourceRef && !v.rc.some(c => c[0] === 'answerTxAction')) || J({ t: txt(row), ups });
  });
  await acheck('a stage switch drops the receipt request', async () => {
    receiptBtn().click();
    v.root.querySelectorAll('.txv-step').filter(b => /جديدة/.test(txt(b)))[0].click(); await settle();
    v.root.querySelectorAll('.txv-step').filter(b => /نشطة/.test(txt(b)))[0].click(); await settle();
    const row = await dropOne('BL 8.pdf');
    v.root.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const ups = v.rc.filter(c => c[0] === 'uploadDocument');
    return (ups.length === 2 && !ups[1][1].sourceRef && !v.rc.some(c => c[0] === 'answerTxAction')) || J(ups);
  });
  await acheck('another type chosen on the receipt row: saved as a plain file, not attached, no answer recorded', async () => {
    receiptBtn().click();
    const row = await dropOne('scan9.pdf');
    const sel = row.querySelector('select'); sel.value = 'bill_of_lading'; sel.dispatch('change');
    row.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const ups = v.rc.filter(c => c[0] === 'uploadDocument');
    return (ups.length === 3 && ups[2][1].kind === 'bill_of_lading' && !ups[2][1].sourceRef && !v.rc.some(c => c[0] === 'answerTxAction')) || J(ups);
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS(), answer: answered, answerErr: 'MRS_NETWORK', docs: [] });
  await acheck('a receipt saved but not attached: the row says so with a retry; the retry attaches it', async () => {
    receiptBtn().click();
    const row = await dropOne('scan10.pdf');
    row.querySelector('[data-act="txv-save"]').click(); await settle(14);
    const re = row.querySelector('[data-act="txv-act-reattach"]');
    if (!(re && /ولم يُرفق بإجراء «فاتورة الموانئ»/.test(txt(row)) && row.getAttribute('data-tone') === 'warning')) return txt(row);
    v.st.answerErr = null;
    re.click(); await settle(14);
    const ans = v.rc.filter(c => c[0] === 'answerTxAction');
    return (ans.length === 2 && ans[1][1].documentId === 'd-new' && /أُرفق بإجراء «فاتورة الموانئ»/.test(txt(row)) && !row.querySelector('[data-act="txv-act-reattach"]')) || J({ t: txt(row), n: ans.length });
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS(), answer: answered, docs: [] });
  await acheck('keyboard focus comes back to the pressed answer button after the redraw', async () => {
    const b = v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]');
    const proto = Object.getPrototypeOf(b), orig = proto.focus; let focused = null;
    proto.focus = function () { focused = this; };
    try {
      v.ctx.document.activeElement = b;
      b.click(); await settle(8);
    } finally { proto.focus = orig; v.ctx.document.activeElement = null; }
    const nb = v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]');
    return (focused && focused === nb && nb !== b && !nb.disabled) || J({ f: !!focused, same: focused === nb });
  });

  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment' } }), acts: ACTS({ can_answer: false }), docs: [] }, ['accountant']);
  check('read-only (can_answer false): every answer button disabled, no receipt upload, a short note', () => {
    const box = v.root.querySelector('.txv-acts'), opts = box.querySelectorAll('.txv-act-opt');
    return (opts.length > 0 && opts.every(b => b.disabled === true) && !box.querySelector('[data-act="txv-act-receipt"]') && /الإجابة لمن يملك صلاحية العمليات/.test(txt(box))) || txt(box);
  });
  await acheck('read-only: a click sends nothing', async () => {
    const b = v.root.querySelector('.txv-act-opt'); b.disabled = false; b.click(); await settle(4);
    return !v.rc.some(c => c[0] === 'answerTxAction') || 'sent';
  });

  const arch = ACTS({ is_archive: true });
  arch.items = [AI('port_invoice', 'o_active', 'archive', [AQ('requested', 'طُلبت؟')], { label_ar: 'فاتورة الموانئ' }),
    AI('discharge_invoice', 'o_active', 'done', [AQ('requested', 'طُلبت؟')], { label_ar: 'فاتورة التفريغ', done_by: 'document', proof_document_id: 'd1' })];
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), acts: arch, docs: [{ id: 'd1', kind: 'operator_invoice', mime_type: 'application/pdf', original_name: 'x.pdf', storage_path: 'p' }] });
  check('archive: grey «غير موثّق — أرشيف» (never red); an item proven by a document says so and opens it', () => {
    const a = v.root.querySelector('.txv-act[data-act-code="port_invoice"]'), d = v.root.querySelector('.txv-act[data-act-code="discharge_invoice"]');
    return (a.getAttribute('data-tone') === 'neutral' && /غير موثّق — أرشيف/.test(txt(a)) && !!a.querySelector('.txv-dot-act-archive') && !v.root.querySelector('.txv-dot-act-late')
      && /تم بالمستند المرفوع/.test(txt(d)) && !!d.querySelector('[data-act="txv-act-doc"]')) || txt(v.root.querySelector('.txv-acts'));
  });
  await acheck('«افتح المستند» opens the document through a short signed link', async () => {
    v.root.querySelector('.txv-act[data-act-code="discharge_invoice"] [data-act="txv-act-doc"]').click(); await settle();
    return (v.rc.some(c => c[0] === 'documentUrl' && c[1] === 'd1' && c[2] === 120)) || J(v.rc.slice(-3));
  });

  v = await show({ tx: txRow(), lc: lifecycle('o_active'), actsErr: 'MRS_NETWORK', docs: [] });
  await acheck('the checklist cannot be read: «تعذّر تحميل الإجراءات» + «أعد المحاولة» (the rest of the stage still shown); the retry reloads only the checklist', async () => {
    const box = v.root.querySelector('.txv-acts');
    if (!(/تعذّر تحميل الإجراءات/.test(txt(box)) && box.querySelector('[data-act="txv-act-retry"]') && v.root.querySelector('.txv-pane-main .txv-sections'))) return txt(box);
    const nTx = v.rc.filter(c => c[0] === 'getTransaction').length, nMount = v.mounted.length;
    v.st.actsErr = null; v.st.acts = ACTS();
    box.querySelector('[data-act="txv-act-retry"]').click(); await settle(8);
    return (v.rc.filter(c => c[0] === 'getTransaction').length === nTx && v.mounted.length === nMount && v.root.querySelectorAll('.txv-act').length === 3) || txt(v.root.querySelector('.txv-acts'));
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), acts: ACTS(), answerErr: 'MRS_NETWORK', docs: [] });
  await acheck('a failed answer: a danger toast, the buttons come back, nothing pressed', async () => {
    v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]').click(); await settle(8);
    const b = v.root.querySelector('.txv-act[data-act-code="port_invoice"] .txv-act-opt[data-q="paid"][data-v="yes"]');
    return (v.log.toasts.some(x => x[1] === 'danger') && !b.disabled && b.getAttribute('aria-pressed') === 'false') || J(v.log.toasts);
  });
  v = await show({ tx: txRow({ cancelled_at: '2026-12-01' }), lc: lifecycle('o_active', { cancelled: true }), acts: ACTS({ cancelled: true, can_answer: false }), docs: [] });
  check('cancelled: the checklist is view only (buttons disabled), with the cancelled note only', () => {
    const box = v.root.querySelector('.txv-acts');
    return (box.querySelectorAll('.txv-act-opt').every(b => b.disabled) && !/الإجابة لمن يملك/.test(txt(box))) || txt(box);
  });
  LANG = 'en';
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), acts: ACTS(), docs: [] });
  check('English: the item / question / answer labels from the server (label_en), the status words from the dictionary', () => {
    const e = v.root.querySelector('.txv-act[data-act-code="extension_invoice"]');
    return (/extension_invoice/.test(txt(e.querySelector('.txv-act-name'))) && /Late — 4 days/.test(txt(e)) && /Actions/.test(txt(v.root.querySelector('.txv-acts-title')))) || txt(e);
  });
  LANG = 'ar';
  check('i18n: the txv_act_* keys exist in Arabic and English with the same {vars}; «غير موثّق — أرشيف» exact', () => {
    const ctx = { window: {} }; vm.runInNewContext(SRC.opsDict, ctx); const D = ctx.window.MarsaOpsDict;
    const ak = Object.keys(D.ar).filter(k => /^txv_act_/.test(k)).sort(), ek = Object.keys(D.en).filter(k => /^txv_act_/.test(k)).sort();
    const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
    const bad = ak.filter(k => vars(D.ar[k]) !== vars(D.en[k]));
    return (ak.length >= 15 && J(ak) === J(ek) && !bad.length && D.ar.txv_act_archive === 'غير موثّق — أرشيف' && /\{n\}/.test(D.ar.txv_act_late)) || J({ ak, ek, bad });
  });
  check('txv.css: the checklist rules (.txv-act*, a red late dot, aria-pressed state)', () =>
    (/\.txv-acts \{/.test(CSS) && /\.txv-dot-act-late \{[^}]*--danger/.test(CSS) && /\.txv-act-opt\[aria-pressed="true"\]/.test(CSS)) || 'css');
  check('admin.js: both event renderers tag an archive event (payload.source archive) «أرشيف»; the key in ar + en', () => {
    const adm = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'admin.js'), 'utf8');
    const ctx = { window: { MarsaI18n: { register(ns, d) { ctx.got = d; } } } }; vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'assets', 'i18n', 'admin.js'), 'utf8'), ctx);
    const d = ctx.got || {};
    const n = (adm.match(/p\.source === 'archive'/g) || []).length;
    return (n === 2 && /t\('ev_archive'\)/.test(adm) && d.ar && d.ar.ev_archive === 'أرشيف' && d.en && d.en.ev_archive === 'Archive') || J({ n, ar: d.ar && d.ar.ev_archive });
  });
  check('tx-view.js: answers go only through answerTxAction (no direct table write)', () => (/'answerTxAction'/.test(SRC.view) && !/tx_action_answers/.test(SRC.view)) || 'write');


  /* ---------------------------------------------------------- one screen (owner decision 2026-12-12 (4)) */
  section('one transaction screen: the old page\'s actions through OPS.txTools');
  const ADM = SRC.admin, VIEW = SRC.view;
  // a stand-in for admin.js OPS.txTools: records every call; done() is kept to be run by the test
  function tools(log, o) {
    o = o || {};
    const rec = name => function () { const a = Array.prototype.slice.call(arguments); log.push([name].concat(a.filter(x => typeof x !== 'function' && !(x && typeof x === 'object' && x.id && x.ref)).concat(a.filter(x => x && x.ref).map(x => x.id)))); const f = a.filter(x => typeof x === 'function')[0]; if (f) log.done = f; };
    return { prime: (tx, docs) => log.push(['prime', tx && tx.id, Array.isArray(docs) ? docs.length : null]), edit: rec('edit'), token: rec('token'), docClassify: rec('docClassify'),
      docVisibility: rec('docVisibility'), docVoid: rec('docVoid'), docVersion: rec('docVersion'), correctStage: rec('correctStage'), docsOverride: rec('docsOverride'),
      statusChoices: () => o.choices || [], docsMissingText: () => 'بوليصة الشحن', mayOverride: () => !!o.override,
      canDocs: tx => !!tx && !tx.cancelled_at && o.canDocs !== false, backHref: () => '#register' };
  }
  const withTools = (log, o) => ctx => { ctx.w.MarsaOps.txTools = tools(log, o); };
  let tl0 = [];
  v = await show({ tx: txRow(), lc: lifecycle('o_active', { next: { code: 'appointment', manual: false } }), docs: [] }, ['clearance_staff'], null, withTools(tl0));
  check('head: «تعديل البيانات», «⋯ المزيد» → «إصدار رمز تتبع», «عرض كامل» (#tx/<id>), a back link to the register', () => {
    const h = v.root.querySelector('.txv-head');
    return (!!h.querySelector('[data-act="txv-edit"]') && !!h.querySelector('.txv-menu [data-act="txv-token"]') && h.querySelector('[data-act="txv-full"]').getAttribute('href') === '#tx/' + TX
      && h.querySelector('[data-act="txv-back"]').getAttribute('href') === '#register' && h.querySelectorAll('.btn-primary').length === 0) || txt(h);
  });
  await acheck('«تعديل البيانات» primes the cache and opens the old dialog; its done() reloads this screen only (no route)', async () => {
    const n = v.rc.filter(c => c[0] === 'getTransaction').length;
    v.root.querySelector('[data-act="txv-edit"]').click(); await settle();
    const iP = tl0.map(x => x[0]).lastIndexOf('prime'), iE = tl0.map(x => x[0]).lastIndexOf('edit');
    if (!(iP !== -1 && iE > iP && tl0[iE][1] === TX && typeof tl0.done === 'function')) return J(tl0);
    tl0.done(); await settle(8);
    return (v.rc.filter(c => c[0] === 'getTransaction').length === n + 1 && !!v.root.querySelector('.txv-pane-docs')) || J(v.rc.map(c => c[0]));
  });
  await acheck('«إصدار رمز تتبع» from the «⋯» menu', async () => {
    v.root.querySelector('[data-act="txv-token"]').click(); await settle();
    return tl0.some(x => x[0] === 'token' && x[1] === TX) || J(tl0);
  });
  tl0 = [];
  v = await show({ tx: txRow({ cancelled_at: '2026-12-01' }), lc: lifecycle('o_active', { cancelled: true }), docs: [{ id: 'd1', kind: 'other', classification_status: 'unreviewed', original_name: 'a.pdf' }] }, ['clearance_staff'], null, withTools(tl0, { choices: [{ code: 'transport', back: false }] }));
  check('cancelled: no edit, no tracking code, no stage correction, no document actions (read only); «عرض كامل» stays', () =>
    (!v.root.querySelector('[data-act="txv-edit"]') && !v.root.querySelector('[data-act="txv-token"]') && !v.root.querySelector('[data-act="txv-correct"]')
      && !v.root.querySelector('.txv-doc-acts') && !!v.root.querySelector('[data-act="txv-full"]')) || txt(v.root.querySelector('.txv-head')));
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['accountant'], null, withTools([]));
  check('a role that may not edit operations: no «تعديل البيانات», no tracking code', () => (!v.root.querySelector('[data-act="txv-edit"]') && !v.root.querySelector('[data-act="txv-token"]')) || txt(v.root.querySelector('.txv-head')));
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff']);
  check('without OPS.txTools (another host page) the screen still renders, read only, with «عرض كامل»', () =>
    (!v.root.querySelector('[data-act="txv-edit"]') && !!v.root.querySelector('[data-act="txv-full"]') && !!v.root.querySelector('.txv-pane-main')) || txt(v.root));

  section('documents: classify, «⋯», voided, upload options');
  tl0 = [];
  const DOCS = [{ id: 'd1', kind: 'bill_of_lading', classification_status: 'unreviewed', original_name: 'BL.pdf', visibility: 'internal' },
    { id: 'd2', kind: 'commercial_invoice', classification: 'commercial_invoice', classification_status: 'confirmed', original_name: 'INV.pdf', visibility: 'client' },
    { id: 'd3', kind: 'other', classification_status: 'confirmed', original_name: 'old.pdf', voided_at: '2026-12-02' }];
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: DOCS }, ['clearance_staff'], null, withTools(tl0));
  check('an unreviewed document has «تصنيف»; a classified one only «⋯» (change classification · hide from the client · new version · void); voided ones hidden', () => {
    const li = v.root.querySelector('.txv-docs').children;
    const a = li[0], b = li[1];
    return (li.length === 2 && !!a.querySelector('[data-act="txv-doc-classify"][data-doc-id="d1"]') && /لم يُصنَّف/.test(txt(a)) && !b.querySelector('[data-doc-id]')
      && /إخفاء عن العميل/.test(txt(b.querySelector('.txv-menu-list'))) && /إظهار للعميل/.test(txt(a.querySelector('.txv-menu-list'))) && /نسخة جديدة/.test(txt(b)) && /إبطال المستند/.test(txt(b))) || li.map(txt);
  });
  check('the row says what the menu does not: «ظاهر للعميل» on a client document only', () => {
    const li = v.root.querySelector('.txv-docs').children;
    return (/ظاهر للعميل/.test(txt(li[1])) && !/ظاهر للعميل/.test(txt(li[0]))) || li.map(txt);
  });
  await acheck('«تصنيف» / «إظهار للعميل» / «إبطال المستند» call the old dialogs with this transaction and document', async () => {
    const li = v.root.querySelector('.txv-docs').children;
    li[0].querySelector('[data-act="txv-doc-classify"]').click();
    li[0].querySelector('[data-act="txv-doc-visibility"]').click();
    li[1].querySelector('[data-act="txv-doc-void"]').click(); await settle();
    return (tl0.some(x => x[0] === 'docClassify' && x[1] === TX && x[2] === 'd1') && tl0.some(x => x[0] === 'docVisibility' && x[2] === 'd1' && x[3] === 'client')
      && tl0.some(x => x[0] === 'docVoid' && x[2] === 'd2')) || J(tl0);
  });
  await acheck('a document action\'s done() reloads the files only (no transaction reload)', async () => {
    const n = v.rc.filter(c => c[0] === 'getTransaction').length, d = v.rc.filter(c => c[0] === 'listDocuments').length;
    tl0.done(); await settle(8);
    return (v.rc.filter(c => c[0] === 'getTransaction').length === n && v.rc.filter(c => c[0] === 'listDocuments').length === d + 1) || J(v.rc.map(c => c[0]));
  });
  await acheck('«إظهار المستندات الملغاة» reloads with includeVoided and lists the voided one struck, «ملغى», without actions', async () => {
    const cb = v.root.querySelector('[data-act="txv-show-voided"]'); cb.checked = true; cb.dispatch('change'); await settle(8);
    const last = v.rc.filter(c => c[0] === 'listDocuments').pop();
    const li = v.root.querySelector('.txv-docs').children, vd = li.filter(x => x.classList.contains('is-voided'))[0];
    return (last[1].includeVoided === true && li.length === 3 && !!vd && /ملغى/.test(txt(vd)) && !vd.querySelector('.txv-doc-acts')) || J({ last, n: li.length });
  });
  {
    const tlx = [];
    const D2 = [{ id: 'd5', kind: 'commercial_invoice', classification_status: 'confirmed', original_name: 'INV v2.pdf', visibility: 'internal', version: 2, uploaded_by: 'u9', uploaded_at: '2026-12-03' },
      { id: 'd6', kind: 'other', classification_status: 'confirmed', original_name: 'x.pdf', voided_at: '2026-12-02', void_reason: 'نسخة خاطئة' }];
    const vx = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: D2 }, ['clearance_staff'], null, ctx => {
      ctx.w.MarsaOps.txTools = Object.assign(tools(tlx), { names: ids => Promise.resolve(ids.reduce((o, i) => { o[i] = 'سالم'; return o; }, {})), docOpen: id => tlx.push(['docOpen', id]) });
    });
    const cb = vx.root.querySelector('[data-act="txv-show-voided"]'); cb.checked = true; cb.dispatch('change'); await settle(10);
    const li = vx.root.querySelector('.txv-docs').children;
    check('documents row: «نسخة 2», the void reason on a voided one, the uploader and date in the tooltip (the old documents table)', () =>
      (/نسخة 2/.test(txt(li[0])) && /سبب الإبطال: نسخة خاطئة/.test(txt(li[1])) && /رفعه سالم /.test(li[0].querySelector('.txv-doc').getAttribute('title') || '')) || J(li.map(txt)));
    await acheck('opening a document uses the old page\'s docOpen (the tab opened at once, popup blockers) — no late window.open', async () => {
      li[0].querySelector('.txv-doc').click(); await settle();
      return (tlx.some(x => x[0] === 'docOpen' && x[1] === 'd5') && !vx.rc.some(c => c[0] === 'documentUrl') && vx.ctx.opened.length === 0) || J({ tlx, rc: vx.rc.map(c => c[0]) });
    });
  }
  await acheck('the checklist «تصنيف» opens the classification dialog here (no «من الشاشة القديمة» toast)', async () => {
    const n = v.log.toasts.length;
    v.hooks.classifyShortcut('d1'); await settle();
    return (tl0.filter(x => x[0] === 'docClassify' && x[2] === 'd1').length === 2 && v.log.toasts.length === n) || J({ tl0, t: v.log.toasts });
  });
  await acheck('upload options: «يظهر للعميل», source «e-mail» and a reference go with the next file; the defaults stay internal · upload', async () => {
    const pane = v.root.querySelector('.txv-pane-docs');
    pane.querySelector('[data-up="visibility"]').value = 'client'; pane.querySelector('[data-up="source"]').value = 'email'; pane.querySelector('[data-up="source_ref"]').value = ' أحمد ';
    const inp = pane.querySelector('input[type="file"]'); inp.files = [{ name: 'BL 9.pdf', size: 10 }]; inp.dispatch('change'); await settle();
    pane.querySelector('[data-act="txv-save"]').click(); await settle(8);
    const up = v.rc.filter(c => c[0] === 'uploadDocument').pop();
    return (up && up[1].visibility === 'client' && up[1].source === 'email' && up[1].sourceRef === 'أحمد' && up[1].kind === 'bill_of_lading'
      && !!v.root.querySelector('.txv-dl[data-vis="client"]') && /سيظهر للعميل/.test(txt(v.root.querySelector('.txv-dl')))) || J(up);
  });
  await acheck('«يظهر للعميل» goes with that drop only: the option is back to «داخلي», the next drop is internal (no visibility sent)', async () => {
    const pane = v.root.querySelector('.txv-pane-docs');
    if (pane.querySelector('[data-up="visibility"]').value !== 'internal') return 'not reset';
    const inp = pane.querySelector('input[type="file"]'); inp.files = [{ name: 'INV 2.pdf', size: 10 }]; inp.dispatch('change'); await settle();
    const row = pane.querySelectorAll('.txv-dl').filter(x => !x.getAttribute('data-vis') && /INV 2/.test(txt(x)))[0];
    if (!row) return 'no row';
    row.querySelector('[data-act="txv-save"]').click(); await settle(8);
    const up = v.rc.filter(c => c[0] === 'uploadDocument').pop();
    return (up && up[1].name === 'INV 2.pdf' && up[1].visibility === undefined) || J(up);
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff'], null, withTools([]));
  await acheck('upload options untouched: internal (no visibility sent), source «upload», no reference', async () => {
    const pane = v.root.querySelector('.txv-pane-docs');
    const inp = pane.querySelector('input[type="file"]'); inp.files = [{ name: 'BL 9.pdf', size: 10 }]; inp.dispatch('change'); await settle();
    pane.querySelector('[data-act="txv-save"]').click(); await settle(8);
    const up = v.rc.filter(c => c[0] === 'uploadDocument').pop();
    return (up && up[1].visibility === undefined && up[1].source === 'upload' && up[1].sourceRef === undefined) || J(up);
  });

  section('stages: correction, documents override, lifecycle notes, never automatic');
  const MV = () => lifecycle('o_empty', { next: { code: 'operationally_complete', manual: true, docs_missing: [] } });
  tl0 = [];
  v = await show({ tx: txRow({ operational_status: 'empty_return' }), lc: MV(), docs: [], moveErr: 'MRS_DOCS_MISSING' }, ['operations_manager', 'clearance_staff'], null, withTools(tl0, { override: true, choices: [{ code: 'transport', back: true }] }));
  check('«تصحيح المرحلة…»: a small link next to the ONE main button (not primary)', () => {
    const c = v.root.querySelector('[data-act="txv-correct"]');
    return (!!c && !c.classList.contains('btn-primary') && v.root.querySelectorAll('.txv-next .btn-primary').length === 1) || txt(v.root.querySelector('.txv-next'));
  });
  await acheck('it opens the old stage form (correctStage) for this transaction', async () => {
    v.root.querySelector('[data-act="txv-correct"]').click(); await settle();
    return tl0.some(x => x[0] === 'correctStage' && x[1] === TX) || J(tl0);
  });
  await acheck('a move refused for missing documents → the «تجاوز المستندات» dialog for a senior role (no error toast)', async () => {
    const n = v.log.toasts.length;
    v.root.querySelector('[data-act="txv-move"]').click(); await settle(8);
    const o = tl0.filter(x => x[0] === 'docsOverride').pop();
    return (!!o && o[1] === TX && o[2] === 'operationally_complete' && o[3] === 'بوليصة الشحن' && !v.log.toasts.slice(n).some(x => x[1] === 'danger')) || J({ tl0, t: v.log.toasts });
  });
  tl0 = [];
  v = await show({ tx: txRow({ operational_status: 'empty_return' }), lc: MV(), docs: [], moveErr: 'MRS_DOCS_MISSING' }, ['clearance_staff'], null, withTools(tl0, { override: false }));
  await acheck('…and for a clerk: the plain message (complete them, or ask a manager), no override dialog; no «تصحيح المرحلة» without choices', async () => {
    v.root.querySelector('[data-act="txv-move"]').click(); await settle(8);
    return (!tl0.some(x => x[0] === 'docsOverride') && v.log.toasts.some(x => x[1] === 'danger' && /اطلب من المدير/.test(x[0])) && !v.root.querySelector('[data-act="txv-correct"]')) || J({ tl0, t: v.log.toasts });
  });
  v = await show({ tx: txRow({ is_draft: true, operational_status: 'new' }), lc: lifecycle('o_new', { next: { code: 'customs_declaration' } }), docs: [] }, ['clearance_staff'], null, withTools([], { choices: [{ code: 'customs_declaration', back: false }] }));
  check('a draft: no «تصحيح المرحلة» (its one action is the approval)', () => !v.root.querySelector('[data-act="txv-correct"]') || 'shown');
  const LCN = lifecycle('o_opdone', { next: { code: 'empty_return', manual: false, containers_not_returned: 2, docs_missing: ['appointment'] } });
  LCN.pending_containers = ['TSTU 1234568', 'TSTU 7654320']; LCN.follow_up_required = true;
  v = await show({ tx: txRow({ operational_status: 'transport' }), lc: LCN, docs: [] }, ['clearance_staff'], null, withTools([]));
  check('lifecycle notes under the main button: containers not returned (n), documents missing, the pending containers (LTR), the follow-up warning', () => {
    const n = v.root.querySelector('.txv-lc-notes');
    return (!!n && /2/.test(txt(n)) && /بطاقة الموعد/.test(txt(n)) && n.querySelector('bdi[dir="ltr"]') && /TSTU 1234568, TSTU 7654320/.test(txt(n.querySelector('bdi'))) && !!n.querySelector('.is-warn')) || txt(v.root.querySelector('.txv-next'));
  });
  check('never automatic: tx-view.js calls setTransactionStatus in ONE place (move, after the confirm); the correction dialog only on its submit', () => {
    const calls = (VIEW.match(/'setTransactionStatus'/g) || []).length;
    const mv = VIEW.slice(VIEW.indexOf('function move(a, b)'), VIEW.indexOf('/* ---- left: the files'));
    const cs = ADM.slice(ADM.indexOf('function correctStage(tx, done)'), ADM.indexOf('OPS.txTools = {'));
    return (calls === 1 && /U\.confirm\([\s\S]*U\.call\(api, 'setTransactionStatus'/.test(mv) && /onSubmit: function \(form\) \{[\s\S]*api\.setTransactionStatus\(tx\.id, st, note, key\)/.test(cs)
      && (cs.match(/setTransactionStatus/g) || []).length === 1 && !/under_billing|'closed'/.test(cs)) || J({ calls });
  });

  section('alerts / Today: MarsaOps.pendingFocus opens the step that holds the section');
  eq('stepForSection: the shown step first, else the first step that holds it, null for a folded / unknown one',
    [P.stepForSection(steps, 'appointment_cards', 'o_active', [{ id: 'appointment_cards' }]), P.stepForSection(steps, 'empty_return', 'o_opdone', [{ id: 'empty_return' }]),
      P.stepForSection(steps, 'msg-thread', 'o_active', [{ id: 'msg-thread' }]), P.stepForSection(steps, 'x', 'o_active', [])], ['o_opdone', 'o_opdone', null, null]);
  let ctxRef = null;
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff'], null, ctx => { ctxRef = ctx; ctx.w.MarsaOps.pendingFocus = { tx: TX, section: 'appointment_cards' }; });
  check('an alert for the appointment cards: that step is shown (not the current one) and the note is used up', () =>
    (/منتهية تشغيليًا/.test(txt(v.root.querySelector('.txv-stage-title'))) && ctxRef.w.MarsaOps.pendingFocus === null && v.mounted[0].indexOf('appointment_cards') !== -1) || txt(v.root.querySelector('.txv-stage-title')));
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff'], null, ctx => { ctxRef = ctx; ctx.w.MarsaOps.pendingFocus = { tx: TX, section: 'empty_return', open: 'rx' }; });
  check('the empty-return note stays for tx-return.js (it opens its own proofs form)', () => (ctxRef.w.MarsaOps.pendingFocus && ctxRef.w.MarsaOps.pendingFocus.section === 'empty_return') || 'cleared');
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff'], null, ctx => { ctxRef = ctx; ctx.w.MarsaOps.pendingFocus = { tx: TX, section: 'msg-thread' }; });
  check('a folded section (messages): the current step stays, «المزيد» is opened and mounted', () => {
    const det = v.root.querySelector('.txv-more');
    return (/نشطة/.test(txt(v.root.querySelector('.txv-stage-title'))) && det && det.open === true && v.mounted.some(m => m.indexOf('msg-thread') !== -1) && ctxRef.w.MarsaOps.pendingFocus === null) || J(v.mounted);
  });
  v = await show({ tx: txRow(), lc: lifecycle('o_active'), docs: [] }, ['clearance_staff'], null, ctx => { ctxRef = ctx; ctx.w.MarsaOps.pendingFocus = { tx: '00000000-0000-4000-8000-000000000999', section: 'appointment_cards' }; });
  check('a note for another transaction is left alone', () => (/نشطة/.test(txt(v.root.querySelector('.txv-stage-title'))) && !!ctxRef.w.MarsaOps.pendingFocus) || 'used');

  section('routing, wording, parity (static)');
  check('review fixes (admin.js): «إضافة ملاحظة» in «سجل الأحداث» also on a cancelled transaction (the old page\'s rule); the «سبب مطلوب» error by language (no Arabic dictionary in English)', () =>
    (/\/\/ a note may be added on a cancelled transaction too[^\n]*\n\s*if \(canAt\(tx\.branch_id, R\.staff\)\) \{/.test(ADM) && !/api\.i18n\.ar\.errors\.MRS_NOTE_REQUIRED/.test(ADM)
      && /function noteRequiredText\(\)/.test(ADM)) || 'admin review fixes');
  check('review fixes (txv.css): on a phone the document «⋯» list stays anchored to the row end and never wider than the screen', () => {
    const css = rd('assets/css/pages/txv.css');
    return (/\.txv-head-actions \.txv-menu-list \{ inset-inline-end: auto; inset-inline-start: 0; \}/.test(css) && /\.txv-doc-menu \.txv-menu-list \{ inset-inline-start: auto; inset-inline-end: 0; \}/.test(css)
      && /max-width: calc\(100vw - 24px\)/.test(css)) || 'css';
  });
  check('admin.js: DETAIL and app-shell ADMIN_ALIAS know txv (nav highlight, org switch back to the overview)', () =>
    (/var DETAIL = \{[^}]*txv: 'transactions'/.test(ADM) && /var ADMIN_ALIAS = \{[^}]*txv: 'transactions'/.test(rd('assets/js/app-shell.js'))) || 'detail');
  check('every in-app transaction link opens #txv/<id> (only «عرض كامل» in tx-view.js and the client portal keep #tx/)', () => {
    const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : /\.js$/.test(e.name) ? [path.join(d, e.name)] : []);
    const bad = [];
    walk(path.join(ROOT, 'assets', 'js')).forEach(f => {
      const rel = path.relative(ROOT, f).split(path.sep).join('/');
      if (rel === 'assets/js/portal.js' || rel === 'assets/js/config.js') return;
      fs.readFileSync(f, 'utf8').split('\n').forEach((ln, i) => {
        if (/^\s*(\/\/|\*)/.test(ln)) return;
        if (/'(admin\.html)?#tx\/'\s*\+|href="#tx\/' \+/.test(ln) && !(rel === 'assets/js/ops/tx-view.js' && /'data-act': 'txv-full'/.test(ln))) bad.push(rel + ':' + (i + 1));
      });
    });
    return !bad.length || J(bad);
  });
  check('rpt/register.js: a row click accepts #txv/ (and #tx/)', () => /\^#txv\?\\\//.test(rd('assets/js/rpt/register.js')) || 'regex');
  check('every registered transaction section is reachable in #txv (a stage or «المزيد»)', () => {
    const files = ['assets/js/ops/fee-reader.js', 'assets/js/bill/tx-bill.js', 'assets/js/rpt/audit-diff.js', 'assets/js/msg/tx-msg.js', 'assets/js/ops/tx-appt.js', 'assets/js/ops/tx-decl.js',
      'assets/js/fin/tx-fin.js', 'assets/js/admin.js', 'assets/js/ops/tx-docs.js', 'assets/js/ops/tx-legacy.js', 'assets/js/ops/tx-draft.js', 'assets/js/ops/tx-return.js', 'assets/js/ops/drivers.js',
      'assets/js/ops/tx-sections.js', 'assets/js/ops/tx-storage.js'];
    const ids = new Set();
    files.forEach(f => { const src = rd(f); let m; const re = /id: '([a-z_-]+)',\s*order:/g; while ((m = re.exec(src))) ids.add(m[1]); });
    const reach = new Set(Object.keys(P.SECTIONS_OF).flatMap(k => P.SECTIONS_OF[k]).concat(P.MORE_SECTIONS));
    const miss = Array.from(ids).filter(x => !reach.has(x));
    return (ids.size >= 28 && !miss.length) || J({ n: ids.size, miss });
  });
  check('admin.js: the screen-only sections are txvOnly and the old page skips them; OPS.txTools wraps the old dialogs with a done()', () =>
    (/id: 'tx_data', order: 1, txvOnly: true/.test(ADM) && /id: 'tx_log', order: 3, txvOnly: true/.test(ADM) && /!s\.txvOnly && \(s\.placement === 'top'\) === !!top/.test(ADM)
      && /function txEdit\(id, done\)/.test(ADM) && /function docClassify\(txId, id, done\)/.test(ADM) && /function containerDialog\(txId, ctrId, done\)/.test(ADM)
      && /var after = typeof done === 'function' \? done : rerender;/.test(ADM) && /OPS\.txTools = \{/.test(ADM)) || 'tools');
  check('i18n: the ported dialogs\' txa_* keys exist in Arabic and English with the same {vars}', () => {
    const ctx = { window: { MarsaI18n: { register(ns, d) { ctx.got = d; } } } }; vm.runInNewContext(SRC.adminDict, ctx);
    const d = ctx.got, used = Array.from(new Set((ADM.match(/tl\('(txa_[a-z_]+)'/g) || []).map(x => x.slice(4, -1))));
    const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
    const miss = used.filter(k => !d.ar[k] || !d.en[k] || vars(d.ar[k]) !== vars(d.en[k]));
    return (used.length > 50 && !miss.length) || J(miss);
  });
  check('ops.js: «تجاوز المستندات» wording without «الشاشة القديمة»; the full view «عرض كامل» / "Full view"', () => {
    const ctx = { window: {} }; vm.runInNewContext(SRC.opsDict, ctx); const D = ctx.window.MarsaOpsDict;
    return (D.ar.txv_full_view === 'عرض كامل' && D.en.txv_full_view === 'Full view' && !/القديمة/.test(D.ar.txv_move_docs) && !/old/.test(D.en.txv_move_docs)) || J([D.ar.txv_move_docs]);
  });

  console.log('\n' + '-'.repeat(70));
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((fail ? 'FAILED' : 'OK') + ' — ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
