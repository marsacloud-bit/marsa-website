#!/usr/bin/env node
/*
  Marsa — owner stages phase 3: the settings screen #stage_actions (assets/js/ops/stage-actions.js) for the
  checklist items «إجراءات» per stage (public.tx_stage_actions, 20261216011100). Wiring (admin.html, admin.js
  settings group, sw.js), i18n (assets/i18n/admin.js sa_*), the pure question builder, and the render: grouped by
  stage, filters, edit / add payloads, hide / deactivate, read-only for a non-admin, error state.
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit).

  usage:  node supabase/tests/stage-actions-ui-tests.js [/path/to/marsa-website] [--quiet]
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
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
const settle = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise(r => setTimeout(r, 0)); };

const F = { view: 'assets/js/ops/stage-actions.js', alerts: 'assets/js/ops/alerts.js', opsDict: 'assets/i18n/ops.js', admin: 'assets/js/admin.js', adminDict: 'assets/i18n/admin.js', shell: 'assets/js/app-shell.js' };
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js');

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring, i18n');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
check('stage-actions.js: an IIFE in strict mode, ES5 only', () => {
  const s = strip(SRC.view);
  return (/^\(function \(\) \{\s*'use strict';/m.test(SRC.view.replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
});
check('stage-actions.js: never innerHTML / outerHTML / insertAdjacentHTML / document.write', () => !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC.view) || 'html');
check('stage-actions.js: no UI text in the code (no Arabic outside comments)', () => !/[\u0600-\u06FF]/.test(strip(SRC.view)) || 'arabic');
check('every changed file compiles (stage-actions.js, admin.js, app-shell.js, i18n/admin.js, sw.js)', () => {
  [SRC.view, SRC.admin, SRC.shell, SRC.adminDict, SW].forEach(s => new vm.Script(s)); return true;
});
check('admin.html: stage-actions.js right after requirements.js, after ops/alerts.js, before admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  const between = ADMIN_HTML.slice(i('ops/requirements.js'), i('ops/stage-actions.js'));
  return (i('ops/stage-actions.js') > i('ops/requirements.js') && i('ops/stage-actions.js') > i('ops/alerts.js') && i('ops/stage-actions.js') < i('assets/js/admin.js')
    && (between.match(/<script /g) || []).length === 1) || 'order';
});
check('admin.js: stage_actions after requirements in NAV_ORDER and the settings group', () =>
  ((SRC.admin.match(/'requirements', 'stage_actions', 'attention_rules'/g) || []).length === 2
    && /\{ id: 'settings', items: \['team', 'org', 'branches', 'requirements', 'stage_actions', 'attention_rules', 'container_rules', 'audit', 'changes', 'errors', 'legacy_import'\] \}/.test(SRC.admin)) || 'nav');
check('sw.js: stage-actions.js precached, VERSION 2026-12-07.10 or newer, comment starts with "owner: "', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.{6})/) || [];
  return (/'assets\/js\/ops\/stage-actions\.js'/.test(SW) && (m[1] || '').localeCompare('2026-12-07.10', undefined, { numeric: true }) >= 0 && m[2] === 'owner:') || J(m.slice(1));
});
let D = null;
check('i18n/admin.js: every sa_ key used exists in Arabic and English (same {vars}); ar / en have the same sa_ keys; view title', () => {
  const dd = {};
  vm.runInNewContext(SRC.adminDict, { window: { MarsaI18n: { register(ns, d) { dd[ns] = d; } } } });
  D = dd.admin;
  const used = Array.from(new Set((SRC.view.match(/T\('(sa_[a-z_]+)'/g) || []).map(x => x.slice(3, -1)).filter(k => !/_$/.test(k))));
  const dyn = ['sa_kind_yes_no', 'sa_kind_office_client', 'sa_kind_original_telex', 'sa_val_yes', 'sa_val_no', 'sa_val_office', 'sa_val_client', 'sa_val_original', 'sa_val_telex',
    'sa_err_kind', 'sa_err_label', 'sa_err_questions', 'sa_err_after_first', 'sa_err_after_value', 'sa_unhide', 'sa_hidden_done', 'sa_shown_done', 'view_stage_actions'];
  const need = used.concat(dyn);
  const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
  const miss = need.filter(k => !D.ar[k] || !D.en[k] || vars(D.ar[k]) !== vars(D.en[k]));
  const ak = Object.keys(D.ar).filter(k => /^sa_/.test(k)).sort(), ek = Object.keys(D.en).filter(k => /^sa_/.test(k)).sort();
  return (used.length > 30 && !miss.length && J(ak) === J(ek)) || J({ miss, onlyAr: ak.filter(k => ek.indexOf(k) === -1), onlyEn: ek.filter(k => ak.indexOf(k) === -1) });
});
check('i18n: who-paid answers read «المكتب» / «العميل» (Office / Client)', () =>
  (D.ar.sa_val_office === 'المكتب' && D.ar.sa_val_client === 'العميل' && D.en.sa_val_office === 'Office' && D.en.sa_val_client === 'Client') || 'labels');

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }
};
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, detail) => Promise.resolve({ data: null, error: { code, detail, message: code } });
function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true;
  if (!document.removeEventListener) document.removeEventListener = () => {};
  if (!document.addEventListener) document.addEventListener = () => {};
  const w = { MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, addEventListener() {}, removeEventListener() {}, innerWidth: 1366 };
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, Event: function (t, x) { this.type = t; Object.assign(this, x || {}); } };
  vm.createContext(c);
  ['adminDict', 'opsDict', 'alerts', 'view'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  return { document, w, c };
}
// owner steps (labels as a stage set would hold them)
const STEPS = [['o_new', 'جديدة'], ['o_active', 'تحت الإجراء'], ['o_opdone', 'منتهية تشغيليًا'], ['o_empty', 'إرجاع الفارغ'], ['o_under_billing', 'تحت الفوترة'], ['o_billed', 'تمت الفوترة'], ['o_collection', 'متابعة التحصيل']]
  .map((s, i) => ({ code: s[0], label_ar: s[1], label_en: s[0], sort: i + 1, stages: [] }));
const STAGES_FAKE = { stepsFor: () => STEPS.slice(), norm: l => (l || []).slice(), label: s => s.label_ar || s.code };
const Q_PAID = [
  { key: 'requested', label_ar: 'هل طُلبت الفاتورة؟', label_en: 'Invoice requested?', kind: 'yes_no', done: ['yes'] },
  { key: 'paid', label_ar: 'هل سُدّدت؟', label_en: 'Paid?', kind: 'yes_no', done: ['yes'], after: 'requested', show_if: 'yes' },
  { key: 'payer', label_ar: 'من سدّد؟', label_en: 'Who paid?', kind: 'office_client', done: ['office', 'client'], after: 'paid', show_if: 'yes', pay_link: true }];
const row = (o) => Object.assign({ id: 'a-' + o.code + '-' + (o.mode || 'sea'), org_id: 'org', operation: 'import', mode: 'sea', transaction_type: null, cargo_unit_type: null, label_en: null, sort_order: 10,
  depends_on: null, red_after_days: 3, allows_receipt: false, receipt_kind: null, proof_kind: null, hidden: false, is_active: true, note: null }, o);
function rows() {
  return [
    row({ code: 'bl_release', step_code: 'o_new', label_ar: 'البوليصة', sort_order: 10, questions: [{ key: 'type', label_ar: 'نوع البوليصة', kind: 'original_telex', done: ['original', 'telex'] }] }),
    row({ code: 'do_invoice', step_code: 'o_new', label_ar: 'فاتورة إذن التسليم', sort_order: 20, questions: Q_PAID, allows_receipt: true, receipt_kind: 'operator_invoice', proof_kind: 'delivery_order' }),
    row({ code: 'bl_release', step_code: 'o_new', mode: 'air', label_ar: 'البوليصة الجوية', sort_order: 10, questions: [{ key: 'arrived', label_ar: 'هل وصلت؟', kind: 'yes_no', done: ['yes'] }] }),
    row({ code: 'extension_invoice', step_code: 'o_active', label_ar: 'فاتورة التمديد', questions: [{ key: 'exists', label_ar: 'هل يوجد تمديد؟', kind: 'yes_no', done: ['yes'], stop: ['no'] }] }),
    row({ code: 'agent_reply', step_code: 'o_active', label_ar: 'رد الوكيل', sort_order: 40, questions: [{ key: 'arrived', label_ar: 'هل وصل الرد؟', kind: 'yes_no', done: ['yes'] }],
      depends_on: { action: 'extension_invoice', question: 'paid', value: 'yes' } }),
    row({ code: 'send_bundle', step_code: 'o_billed', label_ar: 'دمج الملف وإرساله', is_active: false, questions: [{ key: 'sent', label_ar: 'أُرسل؟', kind: 'yes_no', done: ['yes'] }] })
  ];
}
function mkA(rc, st) {
  return {
    stages: STAGES_FAKE,
    listStageSets: o => { rc.push(['listStageSets', o]); return ok([]); },
    listStageActions: o => { rc.push(['listStageActions', o]); return st.listErr ? err(st.listErr) : ok(st.rows); },
    saveStageAction: p => { rc.push(['saveStageAction', JSON.parse(J(p))]); return st.saveErr ? err(st.saveErr, 'questions') : ok(Object.assign({ id: p.id || 'a-new' }, p)); }
  };
}
async function show(st, roles) {
  const ctx = context(), rc = [], log = { toasts: [], confirms: [] };
  const U = ctx.w.MarsaOps.ui;
  roles = roles || ['admin'];
  const api = {
    orgId: 'org', roles, userId: 'u',
    can(set) { return set === 'orgAdmin' ? roles.indexOf('admin') !== -1 : true; },
    t: k => k, el: U.el, toast(txt, tone) { log.toasts.push([txt, tone]); }, confirm: (o) => { log.confirms.push(o.title); return Promise.resolve(st.confirm !== false); }, go() {},
    label: (d, c) => c, MarsaApi: mkA(rc, st)
  };
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  await ctx.w.MarsaOps.views.stage_actions.render(root, api); await settle(10);
  return { ctx, root, rc, log, st };
}
const txt = n => (n && n.textContent) || '';
const saves = v => v.rc.filter(x => x[0] === 'saveStageAction').map(x => x[1]);
const modal = v => v.ctx.document.querySelector('.ops-modal-backdrop');
function setField(v, name, value) {
  const c = modal(v).querySelector('[name="' + name + '"]');
  if (!c) throw new Error('no field ' + name);
  if ((c.getAttribute && c.getAttribute('type')) === 'checkbox' || c.type === 'checkbox') c.checked = !!value; else c.value = value;
}
const submitM = v => modal(v).querySelector('form').dispatch('submit');
const btnByText = (n, s) => n.querySelectorAll('button').filter(b => txt(b).trim() === s)[0];
const U_RETRY = (() => { const c = {}; vm.runInNewContext(SRC.opsDict, { window: c }); return c.MarsaOpsDict.ar.retry; })();
const P = context().w.MarsaOps.views.stage_actions._pure;

(async function main() {
  /* ------------------------------------------------------------ pure */
  section('pure: buildQuestions / questionValues');
  const qv = P.questionValues(Q_PAID, 3);
  eq('questionValues: flat rows; show_if only when hanging on the question just before', [qv.q1_kind, qv.q2_show_if, qv.q3_kind, qv.q3_show_if, qv.q1_stop], ['yes_no', 'yes', 'office_client', 'yes', false]);
  const same = P.buildQuestions(qv, Q_PAID, 3, false);
  eq('buildQuestions: unchanged rows give back the same questions (keys, done, after, pay_link)', same, { questions: Q_PAID.map(q => Object.assign({ label_en: q.label_en || null }, q)).map(q => {
    const o = { key: q.key, label_ar: q.label_ar, label_en: q.label_en, kind: q.kind, done: q.done };
    if (q.after) { o.after = q.after; o.show_if = q.show_if; }
    if (q.pay_link) o.pay_link = true;
    return o;
  }), errors: null });
  const b1 = P.buildQuestions({ q1_kind: 'yes_no', q1_label_ar: 'هل يوجد؟', q1_stop: true, q2_kind: 'office_client', q2_label_ar: 'من سدّد؟', q2_show_if: 'yes' }, [], 3, false);
  eq('buildQuestions: new rows get q1 / q2 keys, yes_no done [yes] + stop [no], office_client both values + pay_link, after = previous key',
    b1, { questions: [{ key: 'q1', label_ar: 'هل يوجد؟', label_en: null, kind: 'yes_no', done: ['yes'], stop: ['no'] },
      { key: 'q2', label_ar: 'من سدّد؟', label_en: null, kind: 'office_client', done: ['office', 'client'], after: 'q1', show_if: 'yes', pay_link: true }], errors: null });
  const b2 = P.buildQuestions({ q1_kind: 'original_telex', q1_label_ar: 'نوع البوليصة', q2_kind: '', q2_label_ar: '' }, [{ key: 'type', kind: 'yes_no', label_ar: 'x', done: ['yes'] }], 3, false);
  eq('buildQuestions: a changed kind gets a fresh key (stale answers never count)', b2.questions[0].key, 'q1');
  const b3 = P.buildQuestions({ q1_kind: 'yes_no', q1_label_ar: 'أ', q2_kind: 'yes_no', q2_label_ar: 'ب', q2_show_if: 'office' }, [], 3, false);
  eq('buildQuestions: show_if must be an answer of the previous question', b3.errors, { q2_show_if: 'sa_err_after_value' });
  eq('buildQuestions: no question → error on q1 (a hidden row may have none)', [P.buildQuestions({}, [], 3, false).errors, P.buildQuestions({}, [], 3, true).errors], [{ q1_kind: 'sa_err_questions' }, null]);
  eq('buildQuestions: a label without a type, a type without an Arabic label', P.buildQuestions({ q1_label_ar: 'سؤال', q2_kind: 'yes_no' }, [], 3, false).errors, { q1_kind: 'sa_err_kind', q2_label_ar: 'sa_err_label' });
  const b4 = P.buildQuestions({ q1_kind: '', q2_kind: 'yes_no', q2_label_ar: 'ب', q2_show_if: 'yes' }, [], 3, false);
  eq('buildQuestions: the first kept question cannot hang on another', b4.errors, { q2_show_if: 'sa_err_after_first' });

  /* ------------------------------------------------------------ render */
  section('render: admin list grouped by stage');
  let v = await show({ rows: rows() });
  const cards = v.root.querySelectorAll('.ops-group');
  eq('one card per stage with items, in the stage order (inactive hidden by default)', cards.map(c => txt(c.querySelector('.card-title') || c).split('(')[0].trim().slice(0, 30)).length, 2);
  check('stage labels come from the stage settings (stepsFor / label)', () => (txt(cards[0]).indexOf('جديدة') !== -1 && txt(cards[1]).indexOf('تحت الإجراء') !== -1) || txt(cards[0]).slice(0, 80));
  const trs = v.root.querySelectorAll('tr[data-code]');
  eq('rows sorted by sort_order then code then specificity (generic before air)', trs.map(r => r.getAttribute('data-code') + ':' + r.getAttribute('data-id')),
    ['bl_release:a-bl_release-sea', 'bl_release:a-bl_release-air', 'do_invoice:a-do_invoice-sea', 'extension_invoice:a-extension_invoice-sea', 'agent_reply:a-agent_reply-sea']);
  check('row shows questions with their type, red-after days, receipt and proof pills', () => {
    const r = trs[2], s = txt(r);
    return (s.indexOf('من سدّد؟ (المكتب / العميل)') !== -1 && s.indexOf('3 أيام') !== -1 && s.indexOf('إيصال:') !== -1 && s.indexOf('يكتمل بمستند:') !== -1) || s;
  });
  check('depends_on shown as «يظهر بعد إجابة … في بند …»', () => txt(trs[4]).indexOf('يظهر بعد إجابة «نعم» في بند «فاتورة التمديد»') !== -1 || txt(trs[4]));
  check('admin: add button, edit / hide / deactivate per row; no read-only notice', () =>
    (!!btnByText(v.root, 'إضافة بند') && trs.every(r => r.querySelectorAll('button').length === 3) && !v.root.querySelector('.alert-info')) || 'buttons');
  eq('list read with the org id (not fresh on first load)', v.rc.filter(x => x[0] === 'listStageActions')[0][1], { orgId: 'org', fresh: false });

  section('filters');
  const sel = n => v.root.querySelector('select[name="' + n + '"]');
  sel('mode').value = 'air'; sel('mode').dispatch('change'); await settle();
  eq('mode = air: only air and any-mode rows', v.root.querySelectorAll('tr[data-code]').map(r => r.getAttribute('data-id')), ['a-bl_release-air']);
  sel('mode').value = ''; sel('mode').dispatch('change'); await settle();
  const inact = v.root.querySelector('.ops-inline-check input'); inact.checked = true; inact.dispatch('change'); await settle();
  check('«show inactive» lists the inactive row muted under its stage', () => {
    const r = v.root.querySelector('tr[data-code="send_bundle"]');
    return (r && r.classList.contains('is-muted') && txt(r).indexOf('تفعيل') !== -1) || (r ? txt(r) : 'no row');
  });
  sel('step').value = 'o_active'; sel('step').dispatch('change'); await settle();
  eq('step filter', v.root.querySelectorAll('tr[data-code]').map(r => r.getAttribute('data-code')), ['extension_invoice', 'agent_reply']);

  section('edit modal: payload');
  v = await show({ rows: rows() });
  btnByText(v.root.querySelector('tr[data-id="a-do_invoice-sea"]'), 'تعديل').click(); await settle();
  check('modal opens with 3 question rows filled from the item', () => {
    const m = modal(v); const vals = m.__ops.values();
    return (vals.q1_kind === 'yes_no' && vals.q3_kind === 'office_client' && vals.q3_show_if === 'yes' && vals.red_after_days === '3' && vals.proof_kind === 'delivery_order' && vals.receipt_kind === 'operator_invoice' && !('base' in vals)) || J(vals);
  });
  setField(v, 'red_after_days', '5'); setField(v, 'label_en', 'DO invoice'); setField(v, 'q1_stop', true);
  submitM(v); await settle(10);
  let s = saves(v);
  check('update sends id (no code), the criteria, red_after_days, receipt / proof kinds and rebuilt questions', () => {
    const p = s[0];
    return (s.length === 1 && p.id === 'a-do_invoice-sea' && !('code' in p) && !('depends_on' in p) && p.red_after_days === 5 && p.label_en === 'DO invoice' && p.operation === 'import' && p.mode === 'sea'
      && p.allows_receipt === true && p.receipt_kind === 'operator_invoice' && p.proof_kind === 'delivery_order' && p.step_code === 'o_new' && p.sort_order === 20 && p.is_active === true
      && J(p.questions.map(q => q.key)) === J(['requested', 'paid', 'payer']) && J(p.questions[0].stop) === J(['no']) && p.questions[2].pay_link === true && p.questions[2].after === 'paid') || J(p);
  });
  check('after save: success toast and a fresh reload', () => (!modal(v) && v.log.toasts.some(x => x[0] === 'تم حفظ البند.' && x[1] === 'success')
    && J(v.rc.filter(x => x[0] === 'listStageActions').slice(-1)[0][1]) === J({ orgId: 'org', fresh: true })) || J(v.log.toasts));

  v = await show({ rows: rows() });
  btnByText(v.root.querySelector('tr[data-id="a-do_invoice-sea"]'), 'تعديل').click(); await settle();
  setField(v, 'red_after_days', ''); setField(v, 'allows_receipt', false); setField(v, 'q2_show_if', 'client');
  submitM(v); await settle(10);
  check('an illegal «shown after» answer stays in the form with an error; nothing saved', () =>
    (saves(v).length === 0 && modal(v) && txt(modal(v)).indexOf('هذه الإجابة ليست من إجابات السؤال السابق.') !== -1) || 'validate');
  setField(v, 'q2_show_if', 'yes'); submitM(v); await settle(10);
  check('empty red-after → null (never red); no receipt → receipt_kind null', () => { const p = saves(v)[0]; return (p && p.red_after_days === null && p.allows_receipt === false && p.receipt_kind === null) || J(p); });

  section('add: new item and per-kind override');
  v = await show({ rows: rows() });
  btnByText(v.root, 'إضافة بند').click(); await settle();
  check('new item form: base select, import / sea, red after 3 days by default', () => { const x = modal(v).__ops.values(); return (x.base === '' && x.operation === 'import' && x.mode === 'sea' && x.red_after_days === '3') || J(x); });
  setField(v, 'label_ar', 'بند تجريبي'); setField(v, 'step_code', 'o_empty');
  setField(v, 'q1_kind', 'yes_no'); setField(v, 'q1_label_ar', 'هل تم؟');
  submitM(v); await settle(10);
  check('insert sends a generated code, no id, one question q1', () => {
    const p = saves(v)[0];
    return (p && !p.id && /^[a-z][a-z0-9_]{1,39}$/.test(p.code) && /^act_/.test(p.code) && p.step_code === 'o_empty' && p.red_after_days === 3 && J(p.questions) === J([{ key: 'q1', label_ar: 'هل تم؟', label_en: null, kind: 'yes_no', done: ['yes'] }])) || J(p);
  });
  v = await show({ rows: rows() });
  btnByText(v.root, 'إضافة بند').click(); await settle();
  setField(v, 'base', 'agent_reply'); setField(v, 'label_ar', 'رد الوكيل'); setField(v, 'step_code', 'o_active'); setField(v, 'q1_kind', 'yes_no'); setField(v, 'q1_label_ar', 'وصل؟');
  submitM(v); await settle(10);
  check('same item, same kind (import / sea) → duplicate error, nothing saved', () => (saves(v).length === 0 && txt(modal(v)).indexOf('يوجد بند فعّال بالرمز نفسه') !== -1) || 'dup');
  setField(v, 'mode', 'land'); submitM(v); await settle(10);
  check('same item for land → the existing code and its depends_on', () => { const p = saves(v)[0]; return (p && p.code === 'agent_reply' && p.mode === 'land' && p.depends_on && p.depends_on.action === 'extension_invoice') || J(p); });
  v = await show({ rows: rows(), saveErr: 'MRS_INVALID' });
  btnByText(v.root, 'إضافة بند').click(); await settle();
  setField(v, 'label_ar', 'بند'); setField(v, 'step_code', 'o_new'); setField(v, 'q1_kind', 'yes_no'); setField(v, 'q1_label_ar', 'س');
  submitM(v); await settle(10);
  check('server MRS_INVALID questions keeps the dialog open', () => (!!modal(v) && saves(v).length === 1) || 'open');

  section('edit modal: whole numbers, depends_on keys, override keys');
  v = await show({ rows: rows() });
  btnByText(v.root.querySelector('tr[data-id="a-do_invoice-sea"]'), 'تعديل').click(); await settle();
  setField(v, 'red_after_days', '2.5'); setField(v, 'sort_order', '1.5');
  submitM(v); await settle(10);
  check('decimals in red-after / sort order → a field error, nothing saved', () =>
    (saves(v).length === 0 && !!modal(v) && txt(modal(v)).split('أدخل رقمًا صحيحًا بلا كسور.').length === 3) || txt(modal(v)).slice(0, 300));
  setField(v, 'red_after_days', '4'); setField(v, 'sort_order', '7'); submitM(v); await settle(10);
  check('whole numbers save as integers', () => { const p = saves(v)[0]; return (p && p.red_after_days === 4 && p.sort_order === 7) || J(p); });
  const rowsDep = () => rows().map(r => r.code === 'extension_invoice' ? Object.assign(r, { questions: [r.questions[0],
    { key: 'paid', label_ar: 'هل سُدّدت؟', kind: 'yes_no', done: ['yes'], after: 'exists', show_if: 'yes' },
    { key: 'payer', label_ar: 'من سدّد؟', kind: 'office_client', done: ['office', 'client'], after: 'paid', show_if: 'yes', pay_link: true }] }) : r);
  v = await show({ rows: rowsDep() });
  btnByText(v.root.querySelector('tr[data-id="a-extension_invoice-sea"]'), 'تعديل').click(); await settle();
  setField(v, 'q2_kind', 'office_client'); setField(v, 'q2_show_if', 'yes');
  submitM(v); await settle(10);
  check('retyping a question another item depends on («paid» for «رد الوكيل») → an error naming that item; nothing saved', () =>
    (saves(v).length === 0 && !!modal(v) && txt(modal(v)).indexOf('بند «رد الوكيل» يظهر بعد إجابة أحد هذه الأسئلة') !== -1) || txt(modal(v)).slice(0, 300));
  setField(v, 'q2_kind', ''); setField(v, 'q2_label_ar', ''); setField(v, 'q2_show_if', ''); setField(v, 'q3_show_if', '');
  submitM(v); await settle(10);
  check('removing that question → the same error', () => (saves(v).length === 0 && txt(modal(v)).indexOf('بند «رد الوكيل»') !== -1) || 'saved');
  setField(v, 'q2_kind', 'yes_no'); setField(v, 'q2_label_ar', 'هل سُدّدت؟'); setField(v, 'q2_show_if', 'yes'); setField(v, 'q3_show_if', 'yes');
  submitM(v); await settle(10);
  check('kept with the same type → saved with key «paid»', () => { const p = saves(v)[0]; return (p && J(p.questions.map(q => q.key)) === J(['exists', 'paid', 'payer'])) || J(p); });
  v = await show({ rows: rowsDep() });
  btnByText(v.root, 'إضافة بند').click(); await settle();
  setField(v, 'base', 'do_invoice'); setField(v, 'mode', 'land'); setField(v, 'label_ar', 'فاتورة إذن التسليم'); setField(v, 'step_code', 'o_new');
  setField(v, 'q1_kind', 'yes_no'); setField(v, 'q1_label_ar', 'طُلبت؟');
  setField(v, 'q2_kind', 'yes_no'); setField(v, 'q2_label_ar', 'سُدّدت؟'); setField(v, 'q2_show_if', 'yes');
  setField(v, 'q3_kind', 'office_client'); setField(v, 'q3_label_ar', 'من سدّد؟'); setField(v, 'q3_show_if', 'yes');
  submitM(v); await settle(10);
  check('an override for an existing code keeps that code\'s question keys (requested / paid / payer)', () => {
    const p = saves(v)[0]; return (p && p.code === 'do_invoice' && J(p.questions.map(q => q.key)) === J(['requested', 'paid', 'payer'])) || J(p);
  });
  v = await show({ rows: rowsDep() });
  btnByText(v.root, 'إضافة بند').click(); await settle();
  setField(v, 'base', 'extension_invoice'); setField(v, 'mode', ''); setField(v, 'label_ar', 'فاتورة التمديد'); setField(v, 'step_code', 'o_active');
  setField(v, 'q1_kind', 'yes_no'); setField(v, 'q1_label_ar', 'يوجد؟');
  submitM(v); await settle(10);
  check('an override for any mode without the depended-on question: error (it overlaps the sea «رد الوكيل»)', () =>
    (saves(v).length === 0 && txt(modal(v)).indexOf('بند «رد الوكيل»') !== -1) || 'saved');
  eq('pure: neededKeys / isInt', [P.neededKeys(rowsDep(), 'extension_invoice', { operation: 'import', mode: null }, null).map(x => x.key),
    P.neededKeys(rowsDep(), 'extension_invoice', { operation: 'import', mode: 'air' }, null).length, P.isInt('3'), P.isInt('2.5'), P.isInt('')], [['paid'], 0, true, false, true]);

  section('hide / deactivate');
  v = await show({ rows: rows() });
  btnByText(v.root.querySelector('tr[data-id="a-bl_release-air"]'), 'إخفاء').click(); await settle(10);
  eq('hide asks first, then saves only {id, hidden: true}', [v.log.confirms, saves(v)], [['إخفاء البند؟'], [{ id: 'a-bl_release-air', hidden: true }]]);
  check('hide: success toast', () => v.log.toasts.some(x => x[0] === 'تم إخفاء البند.') || J(v.log.toasts));
  const rs = rows(); rs[2].hidden = true;
  v = await show({ rows: rs });
  check('a hidden row is muted with a «مخفي» pill and an «إظهار» button', () => { const r = v.root.querySelector('tr[data-id="a-bl_release-air"]'); return (r.classList.contains('is-muted') && txt(r).indexOf('مخفي') !== -1 && !!btnByText(r, 'إظهار')) || txt(r); });
  btnByText(v.root.querySelector('tr[data-id="a-bl_release-air"]'), 'إظهار').click(); await settle(10);
  eq('show: no confirm, {id, hidden: false}', [v.log.confirms.length, saves(v)], [0, [{ id: 'a-bl_release-air', hidden: false }]]);
  v = await show({ rows: rows() });
  btnByText(v.root.querySelector('tr[data-id="a-extension_invoice-sea"]'), 'إيقاف').click(); await settle(10);
  eq('deactivate asks, then {id, is_active: false}', [v.log.confirms, saves(v)], [['إيقاف البند؟'], [{ id: 'a-extension_invoice-sea', is_active: false }]]);
  v = await show({ rows: rows(), confirm: false });
  btnByText(v.root.querySelector('tr[data-id="a-extension_invoice-sea"]'), 'إيقاف').click(); await settle(10);
  eq('deactivate cancelled → nothing saved', saves(v), []);

  section('read-only, errors, language');
  v = await show({ rows: rows() }, ['operations_manager']);
  check('non-admin: read-only notice, no add / edit / hide / deactivate buttons', () =>
    (txt(v.root).indexOf('تعديلها من صلاحية مدير المؤسسة') !== -1 && !btnByText(v.root, 'إضافة بند') && v.root.querySelectorAll('tr[data-code] button').length === 0) || 'ro');
  check('the view is org-admin only (allow orgAdmin) with an admin.* title key', () => {
    const V = context().w.MarsaOps.views.stage_actions; return (V.allow === 'orgAdmin' && V.titleKey === 'admin.view_stage_actions' && typeof V.render === 'function') || J(V);
  });
  v = await show({ rows: null, listErr: 'MRS_NETWORK' });
  check('list error → error state, no rows', () => (v.root.querySelectorAll('tr[data-code]').length === 0 && !!btnByText(v.root, U_RETRY) && txt(v.root).indexOf('MRS_NETWORK') !== -1) || txt(v.root).slice(0, 400));
  v = await show({ rows: [] });
  check('no items → empty state with an add button', () => (txt(v.root).indexOf('لا توجد بنود بعد') !== -1) || txt(v.root).slice(0, 200));
  LANG = 'en';
  v = await show({ rows: rows() });
  check('English: English item / question labels when given, else Arabic; English texts', () => {
    const s = txt(v.root.querySelector('tr[data-id="a-do_invoice-sea"]'));
    return (txt(v.root).indexOf('Stage actions') !== -1 && s.indexOf('Who paid? (Office / Client)') !== -1 && s.indexOf('فاتورة إذن التسليم') !== -1) || s;
  });
  LANG = 'ar';

  console.log('\n' + (fail ? 'FAILED' : 'OK') + ' — ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
