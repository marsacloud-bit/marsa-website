#!/usr/bin/env node
/*
  Marsa — the start of a running transaction (owner decision 2026-12-14): assets/js/ops/tx-new.js (admin.html#tx_new and
  #tx_new/<doc batch>), the shared createDraftTransaction rules (assets/js/match-core.js draftPayload / draftKey), the
  ops.txn_* strings, admin.html / sw.js wiring, and G5 in assets/js/ops/tx-view.js (a #txv drop goes through the inbox
  reading, then inboxConfirm attach). Pure Node, no database, no network (vm + supabase/tests/lib/fake-dom.js; the real
  MarsaOps.ui kit; the inbox intake / queue and the client combo are stubs).

  usage:  node supabase/tests/tx-new-ui-tests.js [/path/to/marsa-website] [--quiet]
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
const settle = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise(r => setTimeout(r, 0)); };

const F = { inbx: 'assets/i18n/inbx.js', txnew: 'assets/js/ops/tx-new.js', view: 'assets/js/ops/tx-view.js', alerts: 'assets/js/ops/alerts.js', opsDict: 'assets/i18n/ops.js', core: 'assets/js/match-core.js', draft: 'assets/js/ops/tx-draft.js' };
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), OCRM = rd('assets/js/ocr-match.js');

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, wiring, strings');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
check('tx-new.js: strict IIFE, ES5 only, never innerHTML / outerHTML / insertAdjacentHTML / document.write', () => {
  const s = strip(SRC.txnew);
  return (/'use strict';/.test(SRC.txnew) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC.txnew)) || 'es5/html';
});
check('every changed file compiles (tx-new.js, tx-view.js, match-core.js, ops.js, ocr-match.js, sw.js)', () => { [SRC.txnew, SRC.view, SRC.core, SRC.opsDict, OCRM, SW].forEach(s => new vm.Script(s)); return true; });
check('admin.html: tx-new.js after tx-view.js, match-core.js and the inbox intake / queue, before admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  return (i('ops/tx-new.js') > i('ops/tx-view.js') && i('ops/tx-new.js') > i('match-core.js') && i('ops/tx-new.js') > i('inbox/intake.js')
    && i('ops/tx-new.js') > i('inbox/inbox-queue.js') && i('ops/tx-new.js') < i('assets/js/admin.js')) || 'order';
});
check('sw.js: tx-new.js precached; VERSION newer than 2026-12-14.1', () => {
  const v = (SW.match(/var VERSION = '([^']+)'/) || [])[1] || '';
  return (/'assets\/js\/ops\/tx-new\.js'/.test(SW) && v > '2026-12-14.1') || v;
});
check('ocr-match.js uses the moved draftPayload / draftKey of match-core.js (re-exported unchanged)', () =>
  (/var draftPayload = CORE\.draftPayload, draftKey = CORE\.draftKey;/.test(OCRM) && !/function draftPayload\(/.test(OCRM) && /draftPayload: draftPayload, draftKey: draftKey/.test(SRC.core)) || 'moved');
check('i18n: every txn_ key (also the dynamic ones) in Arabic and English with the same {vars}; ar / en have the same txn_ keys', () => {
  const ctx = { window: {} }; vm.runInNewContext(SRC.opsDict, ctx); const D = ctx.window.MarsaOpsDict;
  const used = Array.from(new Set((SRC.txnew.match(/'(txn_[a-zA-Z_]+)'/g) || []).map(x => x.slice(1, -1)).filter(k => !/_$/.test(k))));
  const dyn = ['txn_step_docs', 'txn_step_decl', 'txn_step_appt', 'txn_step_return', 'txn_step_bill', 'txn_doing_batch', 'txn_doing_draft', 'txn_doing_create', 'txn_doing_attach',
    'txn_req_bl_number', 'txn_req_containers', 'txn_req_chassis_no', 'txn_req_client_id', 'txn_req_branch_id', 'txn_req_version', 'txn_req_new_transaction', 'txn_req_doc_batch', 'txn_req_other',
    'txn_err_MRS_DOC_BATCH_STALE', 'txn_err_MRS_DOC_BATCH_CLOSED', 'txn_err_MRS_INBOX_STALE', 'txn_err_MRS_INBOX_STATE'];
  const vars = s => (String(s).match(/\{[a-z]+\}/g) || []).sort().join();
  const miss = used.concat(dyn).filter(k => D.ar[k] == null || D.en[k] == null || vars(D.ar[k]) !== vars(D.en[k]));
  const ak = Object.keys(D.ar).filter(k => /^txn_/.test(k)).sort(), ek = Object.keys(D.en).filter(k => /^txn_/.test(k)).sort();
  const g5 = ['txv_dl_reading', 'txv_dl_attaching', 'txv_dl_q_dup', 'txv_dl_q_known', 'txv_dl_q_failed'].filter(k => !D.ar[k] || !D.en[k]);
  return (used.length > 40 && !miss.length && J(ak) === J(ek) && !g5.length) || J({ miss, g5 });
});

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} };
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts.ar[key] != null ? dicts.ar[key] : key; if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return 'ar'; }
};
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, field) => Promise.resolve({ data: null, error: { code, field: field || null, message: code } });
const U8 = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ORG = U8(1), BR = U8(2), BR2 = U8(3), I1 = U8(11), I2 = U8(12), I3 = U8(13), BATCH = U8(21), TX = U8(31), C1 = U8(41), OTHER_TX = U8(51);

/* ------------------------------------------------------------ one entry point (static cross-check; the dialog is driven in legacy-gaps-txform-tests) */
section('one «معاملة جديدة» entry; the old ways hidden, their code kept');
{
  const ADM = rd('assets/js/admin.js'), REG = rd('assets/js/rpt/register.js'), ARC = rd('assets/js/arc/arc-entry.js'), DOCB = rd('assets/js/doc-batch.js'), TDY = rd('assets/js/inbox/today.js');
  const ask = ADM.slice(ADM.indexOf('function newTxAsk('), ADM.indexOf('function newTxAsk(') + 3000);
  check('admin.js newTxAsk: exactly two choices — جارية → #tx_new (msgTriage only, else the reason) and منتهية → #archive_entry/new; no innerHTML', () =>
    ((ask.match(/choice\('new-tx-/g) || []).length === 2 && /choice\('new-tx-running'[^\n]*runOk, t\('newtx_no_role'\), '#tx_new'\)/.test(ask)
      && /choice\('new-tx-archive'[^\n]*'#archive_entry\/new'\)/.test(ask) && /var runOk = !!opsView\('tx_new'\) && branchesFor\(R\.opsWriter\)\.some\(function \(b\) \{ return canAt\(b\.id, R\.msgTriage\); \}\)/.test(ask) && !/innerHTML/.test(ask.slice(0, ask.indexOf('\n  }\n')))) || 'newTxAsk');
  check('the dashboard, the old list and the register all open newTxAsk (data-act new-tx); no new-tx-read / new-tx-intake / «إدخال يدوي» button is built', () => {
    const code = strip(ADM);
    return (/'data-act': 'new-tx'/.test(code) && !/'data-act': 'new-tx-(read|intake)'/.test(code) && /newTx: canNewTx\(\) \? function \(\) \{ newTxAsk\(\); \}/.test(code)
      && (code.match(/function \(\) \{ newTxAsk\(\); \}, \{[^}]*'data-act': 'new-tx' \}/g) || []).length === 2
      && /U\.btn\(lt\('new_tx'\), 'btn-primary', function \(\) \{ api\.newTx\(\); \}, \{ 'data-act': 'new-tx' \}\)/.test(REG) && !/new-tx-read|new-tx-intake/.test(strip(REG))) || 'entry';
  });
  check('hidden, not deleted: txNew / intakeHref / openNewTx stay in the code with «مخفي بقرار المالك 2026-12-14»', () =>
    (/function txNew\(/.test(ADM) && /function intakeHref\(/.test(ADM) && /function openNewTx\(/.test(OCRM) && /مخفي بقرار المالك 2026-12-14/.test(ADM) && /مخفي بقرار المالك 2026-12-14/.test(OCRM)) || 'kept');
  check('ocr.html#new-tx → admin.html#tx_new; the draft panel / doc-batch / «الوارد اليوم» lead to #tx_new/<batch>; #archive_entry/new opens the new batch dialog', () =>
    (/var NEW_TX_HREF = 'admin\.html#tx_new';/.test(OCRM) && /loc\.replace\(NEW_TX_HREF\)/.test(OCRM) && /'admin\.html#tx_new' \+ \(D && [^\n]*P\.isUuid\(D\.batchId\)/.test(OCRM)
      && /na\.href = 'admin\.html#tx_new\/' \+ encodeURIComponent\(b\.id\)/.test(DOCB) && /function newTxHref\(batchId\) \{ return '#tx_new\/'/.test(TDY)
      && /'new'/.test(ARC) && /openNewBatch\(/.test(ARC)) || 'links');
}

function context() {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html');
  const w = { MarsaI18n: I18N, document, addEventListener() {}, removeEventListener() {} };
  w.window = w;
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console };
  vm.createContext(c);
  ['inbx', 'opsDict', 'alerts', 'core', 'draft', 'view', 'txnew'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  // the inbox intake / queue stubs (the real ones are tested by tx-inbox-intake-ui-tests.js)
  const Q = { log: [], handle: null, rows: null };
  w.MarsaInboxIntake = {
    attach(root, o) { Q.onEntries = o.onEntries; Q.dropTarget = o.dropTarget; return { pickFiles() { Q.log.push('pickFiles'); }, pickFolder() {}, pickCamera() {}, detach() {} }; },
    split(entries) { return { ok: entries.filter(e => e.file.size > 0), refused: entries.filter(e => !(e.file.size > 0)).map(e => ({ name: e.file.name, reason: 'empty' })) }; }
  };
  w.MarsaInboxQueue = {
    ingest(ok, o) { Q.log.push(['ingest', ok.length, o.orgId, o.branchId, o.via]); return Promise.resolve({ rows: (Q.rows || []).slice(0, ok.length) }); },
    run(o) { Q.log.push('run'); if (Q.pause) o.onState({ state: 'paused', reason: Q.pause }); return Promise.resolve({ state: 'done' }); },
    isRunning() { return false; }, stop() { return Promise.resolve(null); },
    retryItem(id) { Q.log.push(['retryItem', id]); return Promise.resolve({ data: {} }); }, retry() { return Promise.resolve(null); }
  };
  // the client combo stub: the test picks a client through combo.pick(row)
  const CC = { last: null };
  w.MarsaClientCombo = { create(o) { const node = document.createElement('div'); node.className = 'cc-stub'; CC.last = { o, node, pick: row => o.onChange(row) }; return { node, disable() { CC.disabled = true; } }; } };
  return { document, w, c, Q, CC };
}
const ROLES = { opsWriter: ['clearance_staff', 'supervisor', 'admin'], msgTriage: ['clearance_staff', 'admin'], staff: ['clearance_staff', 'supervisor', 'admin'] };
function mkApi(ctx, A, roles, over) {
  const U = ctx.w.MarsaOps.ui, log = { toasts: [], go: [] };
  const api = Object.assign({
    orgId: ORG, roles, branches: [{ id: BR, name_ar: 'جدة', is_active: true }],
    can(set, br) { const l = Array.isArray(set) ? set : ROLES[set]; return !!l && roles.some(r => l.indexOf(r) !== -1); },
    t: k => k, el: U.el, toast(txt, tone) { log.toasts.push([txt, tone]); }, confirm: () => Promise.resolve(true), go(h) { log.go.push(h); }, refresh() {},
    isEn: () => false, newIdemKey: (() => { let n = 0; return () => 'key-' + (++n); })(), MarsaApi: A,
    label: (d, c) => c, fmtDate: v => String(v)
  }, over || {});
  return { api, log };
}
// the inbox items: a B/L (the main document) and an appointment card (attached only)
function item(id, o) { return Object.assign({ id, state: 'ready', display: 'new_tx', stored: true, version: 'v-' + id.slice(-2), can_new_tx: false, kind: 'other', name: 'f-' + id.slice(-2) + '.pdf', numbers: {} }, o || {}); }
function mkA(rc, st) {
  const A = {
    inboxGet: id => { rc.push(['inboxGet', id]); return st.get(id); },
    inboxNewTransaction: (org, ids, versions) => {
      rc.push(['inboxNewTransaction', org, ids, versions]);
      if (st.newTxErr) return err(st.newTxErr);
      ids.forEach(id => { st.items[id] = Object.assign({}, st.items[id], { state: 'awaiting_tx', display: 'awaiting_tx', doc_batch_id: BATCH, version: 'v2-' + id.slice(-2), can_new_tx: false }); });
      return ok({ doc_batch_id: BATCH, items: ids.map(id => st.items[id]) });
    },
    mergeDocBatch: b => { rc.push(['mergeDocBatch', b]); return ok({ draft: { shipment: { bl_number: 'TESTBL1', containers: [{ container_number: 'TSTU1234568' }] } } }); },
    getDocBatch: b => { rc.push(['getDocBatch', b]); return ok(Object.assign({ id: b, status: 'draft', version: 4, branch_id: BR, transaction_id: null }, st.batch || {})); },
    saveDocBatchDraft: (b, o) => { rc.push(['saveDocBatchDraft', b, o.version, o.clientId, !!o.draft]); return ok({ id: b, version: o.version + 1 }); },
    createDraftTransaction: (b, o) => { rc.push(['createDraftTransaction', b, o]); const e = st.createErrs && st.createErrs.shift(); return e ? err(e) : ok({ transaction_id: TX, ref: 'CC-2026-000900' }); },
    inboxConfirm: (id, p, key) => { rc.push(['inboxConfirm', id, p.mode, p.transaction_id, p.version, !!key]); st.items[id] = Object.assign({}, st.items[id], { state: 'confirmed', transaction_id: TX }); return ok({ item: st.items[id] }); },
    matchClientV2: o => { rc.push(['matchClientV2', o.name]); return ok({ suggested: true, best: { client_id: C1 }, candidates: [{ client_id: C1, name_ar: 'تجريبي — شركة البحر', confidence: 95 }] }); },
    checkTxDuplicates: o => { rc.push(['checkTxDuplicates', o.blNumber, o.containers]); return ok({ duplicates: [{ kind: 'container', unit: 'TSTU1234568', transaction_id: OTHER_TX, ref: 'CC-2026-000111' }] }); },
    inboxList: (org, f) => { rc.push(['inboxList', f]); return ok({ items: Object.keys(st.items).map(k => st.items[k]).filter(x => x.state === 'awaiting_tx') }); },
    createClient: row => { rc.push(['createClient', row.name_ar]); return ok({ id: C1, name_ar: row.name_ar }); }
  };
  return A;
}
function mkState() {
  const st = { items: {
    [I1]: item(I1, { kind: 'bill_of_lading', can_new_tx: true, numbers: { bls: ['TESTBL1'], containers: ['TSTU1234568'] }, reading: { importer_name: 'TEST SEA CO' } }),
    [I2]: item(I2, { kind: 'appointment', display: 'choose' }) } };
  st.get = id => ok(st.items[id]);
  return st;
}
async function show(st, roles, param, over) {
  const ctx = context(), rc = [];
  const A = mkA(rc, st);
  const { api, log } = mkApi(ctx, A, roles || ['clearance_staff'], over);
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  ctx.w.MarsaOps.views.tx_new.render(root, api, param || null); await settle(10);
  return { ctx, root, rc, log, api, st, q: s => root.querySelector(s) };
}
const txt = n => (n && n.textContent) || '';
const names = rc => rc.map(x => x[0]);
async function drop(v, files) {
  v.ctx.Q.rows = files.map((f, i) => ({ client_key: 'k' + i, name: f.name, item_id: f.id, status: f.status || 'stored' }));
  await v.ctx.Q.onEntries(files.map(f => ({ file: { name: f.name, size: f.size == null ? 100 : f.size }, folder: '' })), 'drop');
  await settle(12);
}

(async function main() {
  const P = context().w.MarsaOps.views.tx_new._pure;
  section('pure');
  check('createGate: files → reading → main → B/L → client → chassis → confirm, in that order; a resumed batch needs only the client', () => {
    const bl = { id: I1, state: 'ready', kind: 'bill_of_lading', can_new_tx: true }, rd0 = { id: I2, state: 'queued' }, inv = { id: I3, state: 'ready', kind: 'commercial_invoice', can_new_tx: true };
    const g = o => P.createGate(Object.assign({ items: [bl], clientId: C1, mode: 'sea' }, o));
    const got = [g({ items: [] }), g({ items: [bl, rd0] }), g({ items: [{ id: I2, state: 'ready', kind: 'appointment' }] }), g({ items: [inv] }), g({ items: [inv], mode: 'land' }),
      g({ clientId: null }), g({ roro: true, chassis: ' ' }), g({ needConfirm: true }), g({ needConfirm: true, confirmed: true }), g({ items: [], resume: true }), g({ busy: true }), g({ txId: TX, items: [] })];
    return J(got) === J(['txn_why_files', 'txn_why_reading', 'txn_why_main', 'txn_why_bl', null, 'txn_why_client', 'txn_why_chassis', 'txn_why_confirm', null, null, 'txn_why_busy', null]) || J(got);
  });
  check('phaseOf / mainIds / attachList: duplicates, known and hidden files are never attached; ≤ 20 main ids', () => {
    const its = [{ id: 'a', state: 'ready', can_new_tx: true }, { id: 'b', state: 'duplicate' }, { id: 'c', state: 'known' }, { id: 'd', state: 'failed' }, { id: 'e', state: 'ready', hidden: true }, { id: 'f', state: 'awaiting_tx' }];
    const many = Array.from({ length: 25 }, (_, i) => ({ id: 'm' + i, state: 'ready', can_new_tx: true }));
    return (J(P.mainIds(its)) === J(['a']) && J(P.attachList(its).map(x => x.id)) === J(['a', 'd', 'f']) && P.mainIds(many).length === 20 && P.phaseOf({ state: 'reading' }) === 'reading') || 'phase';
  });
  check('requiredKey / dupInput / dupLinks / suggestionOf', () => {
    const d = P.dupInput({ shipment: { bl_number: ' TESTBL1 ', containers: [{ container_number: 'TSTU1234568' }, {}] } });
    const l = P.dupLinks({ duplicates: [{ transaction_id: OTHER_TX, ref: 'R1' }, { transaction_id: OTHER_TX, ref: 'R1' }, { transaction_id: null }] });
    const s = P.suggestionOf({ suggested: true, best: { client_id: C1 }, candidates: [{ client_id: C1, name_ar: 'س' }] });
    return (P.requiredKey('bl_number') === 'txn_req_bl_number' && P.requiredKey('zzz') === 'txn_req_other' && J(d) === J({ blNumber: 'TESTBL1', containers: ['TSTU1234568'] })
      && P.dupInput({}) === null && J(l) === J([{ id: OTHER_TX, ref: 'R1' }]) && s.id === C1 && P.suggestionOf({ suggested: true, conflict: true, best: { client_id: C1 } }) === null) || J({ d, l, s });
  });

  section('the screen: drop → read → «إنشاء المعاملة» → attach every file → #txv');
  {
    const v = await show(mkState());
    check('three panes like #txv; step 1 current, the drop box «أسقط أي مستند هنا»; the button disabled with «أسقط مستندات الشحنة أولًا»', () => {
      const b = v.q('[data-act="txn-create"]');
      return (!!v.q('.txv-grid') && !!v.q('.txv-pane-steps') && !!v.q('.txv-pane-docs') && /أسقط أي مستند هنا/.test(txt(v.q('[data-act="txn-drop"]')))
        && /المستندات والعميل/.test(txt(v.q('.txv-step-li.is-current'))) && b && b.disabled && v.q('.txv-new-why').getAttribute('data-why') === 'txn_why_files') || 'layout';
    });
    await drop(v, [{ name: 'BL.pdf', id: I1 }, { name: 'appt.png', id: I2 }, { name: 'empty.pdf', size: 0 }]);
    check('the files go through the inbox queue (one ingest, then the reading runs) and the server\'s kind is shown — never a type picker', () => {
      const ing = v.ctx.Q.log.filter(x => Array.isArray(x) && x[0] === 'ingest');
      return (ing.length === 1 && ing[0][1] === 2 && ing[0][2] === ORG && ing[0][3] === BR && v.ctx.Q.log.indexOf('run') !== -1
        && /البوليصة/.test(txt(v.q('[data-item="' + I1 + '"]'))) && !v.root.querySelector('select[aria-label="txv_pick_kind"]')
        && /ملف فارغ/.test(txt(v.q('[data-up="rejected"]')))) || J(v.ctx.Q.log);
    });
    check('the importer read from the B/L → match_client_v2 → «عميل مقترح» (not chosen by itself); the button asks for the client', () =>
      (J(v.rc.filter(x => x[0] === 'matchClientV2')) === J([['matchClientV2', 'TEST SEA CO']]) && !!v.q('[data-act="txn-use-suggest"]')
        && v.q('.txv-new-why').getAttribute('data-why') === 'txn_why_client') || txt(v.q('.txv-new-why')));
    v.q('[data-act="txn-use-suggest"]').click(); await settle();
    check('the suggested client chosen → the button is enabled (no confirmation needed: it is the server\'s match)', () => (v.q('[data-act="txn-create"]').disabled === false) || txt(v.q('.txv-new-why')));
    v.rc.length = 0;
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('the chain: inboxNewTransaction (the B/L only, its version) → merge → get → save draft (+ client) → createDraftTransaction → inboxConfirm attach for EVERY file → #txv/<id>', () => {
      const n = names(v.rc).filter(x => x !== 'inboxGet');
      const nt = v.rc.find(x => x[0] === 'inboxNewTransaction'), sv = v.rc.find(x => x[0] === 'saveDocBatchDraft'), cr = v.rc.find(x => x[0] === 'createDraftTransaction');
      const cf = v.rc.filter(x => x[0] === 'inboxConfirm');
      return (J(n) === J(['inboxNewTransaction', 'mergeDocBatch', 'getDocBatch', 'saveDocBatchDraft', 'createDraftTransaction', 'inboxConfirm', 'inboxConfirm'])
        && J(nt[2]) === J([I1]) && nt[3][I1] === 'v-11' && sv[2] === 4 && sv[3] === C1 && sv[4] === true
        && cr[2].version === 5 && cr[2].newTransaction.clientId === C1 && cr[2].newTransaction.mode === 'sea' && cr[2].newTransaction.operation === 'import' && cr[2].confirmClient === true && !!cr[2].idemKey
        && J(cf.map(x => [x[1], x[2], x[3], x[5]])) === J([[I1, 'attach', TX, true], [I2, 'attach', TX, true]]) && cf[0][4] === 'v2-11'
        && J(v.log.go) === J(['#txv/' + TX])) || J(v.rc);
    });
  }

  section('errors in words');
  {
    const st = mkState(); st.createErrs = ['MRS_DUPLICATE_TX'];
    const v = await show(st);
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    v.CC = v.ctx.CC; v.ctx.CC.last.pick({ id: C1, name_ar: 'تجريبي — شركة البحر' }); await settle();
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('MRS_DUPLICATE_TX: said in words, checkTxDuplicates with the merged B/L + containers, «افتح المعاملة الموجودة» → #txv/<that one>; nothing attached', () => {
      const a = v.q('[data-act="txn-dup-open"]');
      return (/توجد معاملة مفتوحة/.test(txt(v.q('.txv-new-status'))) && J(v.rc.find(x => x[0] === 'checkTxDuplicates')) === J(['checkTxDuplicates', 'TESTBL1', ['TSTU1234568']])
        && a && a.getAttribute('href') === '#txv/' + OTHER_TX && !v.rc.some(x => x[0] === 'inboxConfirm') && !v.log.go.length) || J(v.rc);
    });
    v.rc.length = 0;
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('a second click continues with the SAME batch (no second inboxNewTransaction) and the same create key', () =>
      (!v.rc.some(x => x[0] === 'inboxNewTransaction') && v.rc.some(x => x[0] === 'createDraftTransaction') && J(v.log.go) === J(['#txv/' + TX])) || J(names(v.rc)));
  }
  {
    // a lost / refused first answer: an item waiting in an OPEN batch is adopted; one of a discarded (released) batch is not
    const st = mkState(); st.newTxErr = 'MRS_UNKNOWN_RESULT';
    const v = await show(st);
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    v.ctx.CC.last.pick({ id: C1, name_ar: 'x' }); await settle();
    v.q('[data-act="txn-confirm-client"]') && v.q('[data-act="txn-confirm-client"]').click(); await settle();
    st.items[I1] = Object.assign({}, st.items[I1], { state: 'awaiting_tx', doc_batch_id: U8(22), can_new_tx: true, suggestion: { released: true } });
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('adopt: an awaiting_tx item of a released (discarded) batch is never adopted — the error is said, no merge', () =>
      (!v.rc.some(x => x[0] === 'mergeDocBatch') && !!txt(v.q('.txv-new-status'))) || J(names(v.rc)));
    st.items[I1] = Object.assign({}, st.items[I1], { doc_batch_id: BATCH, can_new_tx: false, suggestion: null });
    v.rc.length = 0;
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('adopt: an item already waiting in an open batch → that batch is used (no second one)', () =>
      (v.rc.some(x => x[0] === 'mergeDocBatch' && x[1] === BATCH) && J(v.log.go) === J(['#txv/' + TX])) || J(names(v.rc)));
  }
  {
    const st = mkState(); st.createErrs = ['MRS_DOC_BATCH_STALE'];
    const v = await show(st);
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    v.ctx.CC.last.pick({ id: C1, name_ar: 'x' }); await settle();
    v.q('[data-act="txn-confirm-client"]') && v.q('[data-act="txn-confirm-client"]').click(); await settle();
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('MRS_DOC_BATCH_STALE: the batch is merged / saved again and the creation retried once → success', () =>
      (v.rc.filter(x => x[0] === 'mergeDocBatch').length === 2 && v.rc.filter(x => x[0] === 'createDraftTransaction').length === 2 && J(v.log.go) === J(['#txv/' + TX])) || J(names(v.rc)));
  }
  {
    const st = mkState(); st.createErrs = ['MRS_REQUIRED'];
    const v = await show(st);
    // MRS_REQUIRED without a field from the stub: the generic words; with a field: its words
    const A = v.api.MarsaApi; A.createDraftTransaction = () => err('MRS_REQUIRED', 'containers');
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    v.q('[data-act="txn-use-suggest"]').click(); await settle();
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('MRS_REQUIRED containers → «لم تُقرأ أي حاوية من البوليصة …» (words, not a code)', () => (/لم تُقرأ أي حاوية/.test(txt(v.q('.txv-new-status'))) && !/MRS_/.test(txt(v.q('.txv-new-status')))) || txt(v.q('.txv-new-status')));
  }
  {
    const st = mkState();
    st.items[I1] = Object.assign({}, st.items[I1], { state: 'queued', display: 'reading', can_new_tx: false });
    const v = await show(st);
    v.ctx.Q.pause = 'quota';
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    check('the day\'s AI quota pauses the reading: said in words; the button waits for the reading', () =>
      (/توقفت القراءة لليوم/.test(txt(v.q('.txv-new-readnote')))  // inbx.reading_quota, shortened by the owner 2026-12-15
        && v.q('.txv-new-why').getAttribute('data-why') === 'txn_why_reading') || txt(v.q('.txv-new-readnote')));
  }

  section('resume #tx_new/<batch>, roles');
  {
    const st = mkState();
    st.items[I1] = Object.assign({}, st.items[I1], { state: 'awaiting_tx', display: 'awaiting_tx', doc_batch_id: BATCH, can_new_tx: false });
    st.batch = { client_id: C1, client_name: 'تجريبي — شركة البحر', importer_name: 'TEST SEA CO', bl_number: 'TESTBL1' };
    const v = await show(st, null, BATCH);
    check('resume: the batch and its waiting files are shown, the client of the batch is preset, the button is enabled', () =>
      (v.rc.some(x => x[0] === 'getDocBatch') && !!v.q('[data-item="' + I1 + '"]') && v.ctx.CC.last.o.value === C1 && v.q('[data-act="txn-create"]').disabled === false) || J(names(v.rc)));
    v.rc.length = 0;
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('resume: no new batch; merge → get → save → create → attach → #txv', () =>
      (J(names(v.rc).filter(x => x !== 'inboxGet')) === J(['mergeDocBatch', 'getDocBatch', 'saveDocBatchDraft', 'createDraftTransaction', 'inboxConfirm']) && J(v.log.go) === J(['#txv/' + TX])) || J(names(v.rc)));
  }
  {
    // a batch whose draft was already reviewed / corrected (doc-batch page → «#tx_new/<batch>»): the saved draft is kept
    const st = mkState();
    st.items[I1] = Object.assign({}, st.items[I1], { state: 'awaiting_tx', display: 'awaiting_tx', doc_batch_id: BATCH, can_new_tx: false });
    st.batch = { client_id: C1, client_name: 'تجريبي — شركة البحر', draft: { shipment: { bl_number: 'EDITEDBL', containers: [{ container_number: 'TSTU1234568' }] } } };
    const v = await show(st, null, BATCH);
    v.q('[data-act="txn-create"]').click(); await settle(30);
    check('resume: a draft already saved on the batch is kept (saveDocBatchDraft without a draft), the transaction is made from it', () => {
      const sv = v.rc.find(x => x[0] === 'saveDocBatchDraft');
      return (sv && sv[4] === false && v.rc.some(x => x[0] === 'createDraftTransaction')) || J(v.rc);
    });
  }
  {
    const v = await show(mkState(), null, 'not-a-uuid');
    check('a bad batch id → a warning, no call', () => (/رابط المسودة غير صحيح/.test(txt(v.root)) && !v.rc.length) || txt(v.root));
  }
  {
    const v = await show(mkState(), ['supervisor']);
    check('a supervisor (opsWriter without msgTriage): one line why, no drop box, no other way', () =>
      (/لا تملك صلاحية رفع المستندات إلى الوارد/.test(txt(v.root)) && !v.q('[data-act="txn-drop"]') && !v.q('[data-act="txn-create"]')) || txt(v.root));
  }
  {
    const v = await show(mkState(), null, null, { branches: [{ id: BR, name_ar: 'جدة', is_active: true }, { id: BR2, name_ar: 'الدمام', is_active: true }] });
    check('two branches: the branch select is shown and a drop waits for it (kept, never lost)', () => !!v.q('[data-act="txn-branch"]') || 'branch');
    await drop(v, [{ name: 'BL.pdf', id: I1 }]);
    const before = v.ctx.Q.log.filter(x => Array.isArray(x)).length;
    const sel = v.q('[data-act="txn-branch"]'); sel.value = BR2; sel.dispatch('change'); await settle(12);
    check('…then saved in the chosen branch', () => {
      const ing = v.ctx.Q.log.filter(x => Array.isArray(x) && x[0] === 'ingest');
      return (before === 0 && ing.length === 1 && ing[0][3] === BR2) || J(v.ctx.Q.log);
    });
  }
  check('registered as an ops view: allow opsWriter, nav:false', () => { const V = context().w.MarsaOps.views.tx_new; return (V.allow === 'opsWriter' && V.nav === false) || J(V); });

  section('G5: a #txv drop goes through the inbox reading, then is attached here');
  {
    const ctx = context(), rc = [];
    const TXROW = { id: TX, ref: 'CC-2026-000900', branch_id: BR, is_draft: false, operational_status: 'customs_declaration', clients: { name_ar: 'x' } };
    const its = { [I2]: item(I2, { kind: 'appointment', display: 'choose' }) };
    const A = {
      getTransaction: () => ok(TXROW), txLifecycle: () => ok({ steps: [], stages: [] }), listDocuments: () => { rc.push(['listDocuments']); return ok([]); },
      inboxGet: id => { rc.push(['inboxGet', id]); return ok(its[id]); },
      inboxConfirm: (id, p, key) => { rc.push(['inboxConfirm', id, p.mode, p.transaction_id, !!key]); return ok({ item: Object.assign({}, its[id], { state: 'confirmed' }) }); },
      uploadDocument: o => { rc.push(['uploadDocument', o.kind]); return ok({ id: 'd1' }); }
    };
    const { api } = mkApi(ctx, A, ['clearance_staff']);
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    await ctx.w.MarsaOps.views.txv.render(root, api, TX); await settle(10);
    ctx.Q.rows = [{ client_key: 'k0', name: 'appt.png', item_id: I2, status: 'stored' }];
    root.querySelector('.txv-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'appt.png', size: 100 }] } }); await settle(20);
    check('the drop → ingest at the transaction\'s branch → inboxConfirm(attach, this transaction); no type picker, no uploadDocument', () => {
      const ing = ctx.Q.log.filter(x => Array.isArray(x) && x[0] === 'ingest');
      return (ing.length === 1 && ing[0][3] === BR && J(rc.find(x => x[0] === 'inboxConfirm')) === J(['inboxConfirm', I2, 'attach', TX, true])
        && !rc.some(x => x[0] === 'uploadDocument') && !root.querySelector('.txv-dl-acts')) || J({ q: ctx.Q.log, rc });
    });
    // the same bytes already wait in the inbox (duplicate of a ready item): that original is attached here; one waiting for
    // a new transaction of its own (awaiting_tx) is left alone
    {
      const I4 = U8(14), I5 = U8(15);
      its[I3] = item(I3, { kind: 'commercial_invoice' });
      its[I5] = item(I5, { kind: 'bill_of_lading', state: 'awaiting_tx', doc_batch_id: BATCH });
      ctx.Q.rows = [{ client_key: 'k0', ref: 'k0', name: 'inv.pdf', item_id: I4, status: 'duplicate', dup_of: I3 },
        { client_key: 'k1', ref: 'k1', name: 'bl.pdf', item_id: U8(16), status: 'duplicate', dup_of: I5 }];
      root.querySelector('.txv-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'inv.pdf', size: 100 }, { name: 'bl.pdf', size: 100 }] } }); await settle(20);
      check('G5 duplicate: the waiting original is attached to this transaction; one awaiting its own new transaction is not', () =>
        (rc.some(x => x[0] === 'inboxConfirm' && x[1] === I3) && !rc.some(x => x[0] === 'inboxConfirm' && x[1] === I5)) || J(rc));
    }
    // a person without msgTriage at the branch: the old name guess + type picker (fallback)
    const ctx2 = context(), rc2 = [];
    const A2 = Object.assign({}, A, { listDocuments: () => ok([]), uploadDocument: o => { rc2.push(['uploadDocument', o.kind]); return ok({ id: 'd1' }); } });
    const v2 = mkApi(ctx2, A2, ['supervisor']);
    const root2 = ctx2.document.createElement('div'); ctx2.document.body.appendChild(root2);
    await ctx2.w.MarsaOps.views.txv.render(root2, v2.api, TX); await settle(10);
    root2.querySelector('.txv-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'BL.pdf', size: 100 }] } }); await settle(10);
    check('no msgTriage at the branch → the fallback (name guess + type picker), the queue is not used', () =>
      (!ctx2.Q.log.length && !!root2.querySelector('.txv-dl-acts') && !!root2.querySelector('.txv-dl-acts select')) || J(ctx2.Q.log));
  }

  console.log('\n' + '-'.repeat(70));
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((fail ? 'FAILED' : 'OK') + ' — ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
