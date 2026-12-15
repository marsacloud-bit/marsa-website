#!/usr/bin/env node
/*
  Marsa — phase 8 (20261221000100): the manual intake into the inbox and «الوارد اليوم», screens + PWA.
  Covers: wiring (admin.html, admin.js, app-shell.js, plat-chrome.js, msg/inbox.js, sw.js precache + VERSION, manifest.json
  share_target, docs/online/APP_UI_SPEC.md §PWA), i18n (assets/i18n/inbx.js, ar = en, digits 0-9, no platform name), CSS
  (pages/inbox-today.css), the pure helpers (intake.js: types, refusal reasons, paste names, typing targets, clipboard files;
  today.js: status words, tones, follow-up links, the target of «تأكيد», filters, Gregorian + Hijri), and the render of
  #inbox_today: rows (status word + colour class, LTR mono numbers, source «يدوي — <who>»), NOTHING written before a click,
  the one-click «تأكيد» (one inboxConfirm with the version and the suggested transaction), a candidate / the search
  («تغيير المعاملة»), «معاملة جديدة» from the selection, «حفظ كمرفق فقط», «إخفاء» (reason required), «إعادة القراءة»,
  a stale version read again; the intake (drop → the queue with via, refused files listed, paste ignored while typing,
  pasted text ignored, a pasted image named paste-…), the shared files (stash → ingest via 'share' → removed only once
  stored; «لم يصل أي ملف» on an empty share), the #inbox bar (hand-off to #inbox_today), and sw.js in a fake worker global
  (the share POST → files kept + 303 to #inbox_today/shared; GET and other POSTs untouched; text never kept).
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit; a fake
  MarsaInboxQueue / MarsaShareStash / MarsaApi).

  usage:  node supabase/tests/tx-inbox-intake-ui-tests.js [/path/to/marsa-website] [--quiet]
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
  if (r !== true && r && typeof r === 'object') { try { JSON.stringify(r); } catch (e) { r = 'got a non-true value (' + (r.tagName || typeof r) + ')'; } }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
function eq(name, got, want) { check(name, () => J(got) === J(want) || ('got ' + J(got) + ' want ' + J(want))); }
const settle = async (n) => { for (let i = 0; i < (n || 10); i++) await new Promise(r => setTimeout(r, 0)); };
const wait = ms => new Promise(r => setTimeout(r, ms));

const F = {
  today: 'assets/js/inbox/today.js', intake: 'assets/js/inbox/intake.js', stash: 'assets/js/inbox/share-stash.js', dict: 'assets/i18n/inbx.js',
  alerts: 'assets/js/ops/alerts.js', opsDict: 'assets/i18n/ops.js', inbox: 'assets/js/msg/inbox.js',
  admin: 'assets/js/admin.js', shell: 'assets/js/app-shell.js', chrome: 'assets/js/plat-chrome.js', supa: 'assets/js/supa.js'
};
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/inbox-today.css'), MANIFEST = JSON.parse(rd('manifest.json'));
const SPEC = rd('docs/online/APP_UI_SPEC.md');
const D = (() => { let got = null; const w = { MarsaI18n: { register(ns, d) { if (ns === 'inbx') got = d; } } }; vm.runInNewContext(SRC.dict, { window: w }); return got; })();

/* ------------------------------------------------------------ static */
section('static: ES5, no innerHTML, compile, wiring, i18n, CSS, PWA');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
['today', 'intake', 'stash', 'dict'].forEach(k => {
  check(F[k] + ': an IIFE in strict mode, ES5 only', () => {
    const s = strip(SRC[k]);
    return (/^\(function \((g)?\) \{\s*'use strict';/m.test(SRC[k].replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
  });
});
['today', 'intake', 'stash'].forEach(k => {
  check(F[k] + ': never innerHTML / outerHTML / insertAdjacentHTML / document.write; no Arabic outside comments', () =>
    (!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC[k]) && !/[\u0600-\u06FF]/.test(strip(SRC[k]))) || (strip(SRC[k]).match(/.{0,30}[\u0600-\u06FF].{0,30}/) || ['html'])[0]);
});
check('today.js / intake.js: no AI call, no direct table / rpc / storage access (writes through MarsaApi.inbox*, reading in inbox-queue.js)', () =>
  (!/aiExtract|saveExtraction|\.from\(|\brpc\(|\.storage\b/.test(SRC.today + SRC.intake)) || 'direct');
check('every changed file compiles', () => {
  ['today', 'intake', 'stash', 'dict', 'inbox', 'admin', 'shell', 'chrome'].forEach(k => new vm.Script(SRC[k], { filename: F[k] }));
  new vm.Script(SW); return true;
});
check('admin.html: inbox-today.css after arc.css; i18n/inbx.js after i18n/msg.js; share-stash → intake → inbox-queue → today after msg/*.js and arc-queue.js, before admin.js; each once', () => {
  const i = s => ADMIN_HTML.indexOf(s), n = s => ADMIN_HTML.split(s).length - 1;
  const order = [i('assets/js/arc/arc-queue.js'), i('assets/js/arc/arc-entry.js'), i('assets/js/msg/tx-msg.js'), i('assets/js/inbox/share-stash.js'), i('assets/js/inbox/intake.js'),
    i('assets/js/inbox/inbox-queue.js'), i('assets/js/inbox/today.js'), i('assets/js/admin.js')];
  return (i('pages/arc.css') < i('pages/inbox-today.css') && i('i18n/msg.js') < i('i18n/inbx.js') && i('i18n/inbx.js') < i('assets/js/main.js')
    && order.every((x, k) => x > 0 && (!k || x > order[k - 1]))
    && ['assets/css/pages/inbox-today.css', 'assets/i18n/inbx.js', 'assets/js/inbox/share-stash.js', 'assets/js/inbox/intake.js', 'assets/js/inbox/inbox-queue.js', 'assets/js/inbox/today.js'].every(s => n(s) === 1)) || J(order);
});
// owner message 2026-12-12 (2): «الوارد اليوم» moved from the messaging group to daily work, right after «المعاملات»
check('admin.js: inbox_today right after the transactions in NAV_ORDER and in the daily group (no longer in msg); its badge painted with the nav', () =>
  (/'transactions', 'register', 'inbox_today', 'clients'/.test(SRC.admin) && /\{ id: 'daily', items: \[[^\]]*'register', 'transactions', 'inbox_today', 'clients'/.test(SRC.admin)
    && /\{ id: 'msg', items: \['inbox', 'contacts', 'templates', 'channels'\] \}/.test(SRC.admin)
    && (SRC.admin.match(/'inbox_today'/g) || []).length >= 3 && /SH\.setBadge\('inbox_today'\)/.test(SRC.admin)) || 'nav');
check('app-shell.js: the nav item #inbox_today in the work group right after transactions (msgRead unchanged, inbox icon, badge inbox_today) + ar / en labels + the badge from inboxCounts', () =>
  (/\{ id: 'inbox_today', key: 'inbx\.nav_today', href: 'admin\.html#inbox_today', icon: 'inbox', allow: R\.msgRead, badge: 'inbox_today' \}/.test(SRC.shell)
    && SRC.shell.indexOf("{ id: 'transactions', href: 'admin.html#transactions'") < SRC.shell.indexOf("{ id: 'inbox_today'")
    && SRC.shell.indexOf("{ id: 'inbox_today'") < SRC.shell.indexOf("{ id: 'clients', href:")
    && SRC.shell.indexOf("{ id: 'inbox_today'") < SRC.shell.indexOf("{ id: 'comms'")
    && SRC.shell.indexOf("'inbx.nav_today': '" + D.ar.nav_today + "'") !== -1 && SRC.shell.indexOf("'inbx.nav_today': \"" + D.en.nav_today + '"') !== -1
    && /api\.inboxCounts\(org\)/.test(SRC.shell) && /setBadge\('inbox_today', n, org\)/.test(SRC.shell) && /refreshTodayBadge\(\)/.test(SRC.shell)
    && /setBadge\('inbox_today', null\)/.test(SRC.shell)) || 'shell');
check('plat-chrome.js: inbox_today in the daily group right after transactions (no longer in msg); its badge painted', () =>
  (/\{ id: 'daily', items: \['dashboard', 'requests', 'register', 'transactions', 'inbox_today', 'clients'/.test(SRC.chrome)
    && /\{ id: 'msg', items: \['inbox', 'messages', 'contacts'/.test(SRC.chrome) && /\['alerts', 'inbox', 'inbox_today', 'requests'\]/.test(SRC.chrome)) || 'chrome');
check('msg/inbox.js: the list head mounts the phase 8 bar (MarsaOps.inboxIntake.mount) — a small edit only', () =>
  (/Ops\.inboxIntake\.mount\(intakeHost, api, root\)/.test(SRC.inbox) && (SRC.inbox.match(/inboxIntake/g) || []).length === 3) || 'inbox');
// UI/UX quick wins (owner-approved 2026-12-12) in the conversation page and the messaging texts
check('msg/inbox.js: «ربط بمعاملة…» opens a transaction search (globalSearch), not a pasted UUID; the UUID field only when that hidden choice is offered', () =>
  (/acts\.push\(U\.btn\(t\('link_other'\), 'btn-secondary msg-link-other', function \(\) \{ txSearch\(th, cands, searchPanel\); \}\)\)/.test(SRC.inbox)
    && /U\.call\(api, 'globalSearch', q, \{ limit: 8, orgId: api && api\.orgId \}\)/.test(SRC.inbox)
    && /linkDialog\(th, cands, x\.id, true, \{ id: x\.id, ref: ref \}\)/.test(SRC.inbox)
    && /if \(byId \|\| !opts\.length\) opts\.push\(\['__other', t\('other_tx'\)\]\);/.test(SRC.inbox)
    && /if \(opts\.some\(function \(o\) \{ return o\[0\] === '__other'; \}\)\) fields\.push\(\{ name: 'tx_id'/.test(SRC.inbox)) || 'link search');
check('msg/inbox.js + channels.js: the simulation warning follows the channel mode (mock), in any environment', () => {
  const ch = rd('assets/js/msg/channels.js');
  return (/if \(mode === 'mock'\) body\.appendChild\(K\.mockBanner\(\)\);/.test(SRC.inbox) && /c && c\.mode === 'mock'/.test(SRC.inbox)
    && !/isProd\(\) && \(/.test(SRC.inbox) && /items\.some\(function \(c\) \{ return c && c\.mode === 'mock'; \}\)\) chanBox\.appendChild/.test(ch)) || 'mock';
});
check('i18n/msg.js: Western digits only (no ٠-٩) and the search words in ar + en; i18n/inbx.js: no server jargon (Supabase / JWT) on the owner\'s screen', () => {
  const m = rd('assets/i18n/msg.js');
  return (!/[\u0660-\u0669]/.test(m) && /انتهت نافذة الـ 24 ساعة/.test(m) && (m.match(/search_tx: /g) || []).length === 2 && (m.match(/choose_this: /g) || []).length === 2
    && !/Supabase|JWT|tx-mail-intake/.test(SRC.dict) && /NO_POLL/.test(D.ar.mail_no_poll)) || 'texts';
});
check('sw.js: VERSION 2026-12-10.1 or newer (later than phase 7 2026-12-09.1), comment starts with "owner: ", the phase 8 note kept (a later phase may come first), phase 7 + 6 kept; the inbox files precached; the header names the share-target exception', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.{7})/) || [];
  return ((m[1] || '').localeCompare('2026-12-10.1', undefined, { numeric: true }) >= 0 && m[1] > '2026-12-09.1' && m[2] === 'owner: '
    && /var VERSION = '[^']+';\s+\/\/ [^\n]*owner: new transaction flow, phase 8 — the manual intake into the inbox and «الوارد اليوم»/.test(SW)
    && /owner: new transaction flow, phase 7 — «إدخال المعاملات المنتهية»/.test(SW) && /owner: new transaction flow, phase 6 — the transport statement/.test(SW)
    && ["'assets/css/pages/inbox-today.css'", "'assets/js/inbox/share-stash.js'", "'assets/js/inbox/intake.js'", "'assets/js/inbox/inbox-queue.js'", "'assets/js/inbox/today.js'", "'assets/i18n/inbx.js'"].every(x => SW.indexOf(x) !== -1)
    && /non-GET \(one exception: the share-target POST below\)/.test(SW) && /importScripts\('assets\/js\/inbox\/share-stash\.js'\)/.test(SW)) || J(m.slice(1));
});
check('manifest.json: share_target POST multipart to admin.html?share=inbox with files (PDF, images, xlsx, csv) + title / text / url params', () => {
  const s = MANIFEST.share_target || {};
  const f = ((s.params || {}).files || [])[0] || {};
  return (s.action === 'admin.html?share=inbox' && s.method === 'POST' && s.enctype === 'multipart/form-data' && f.name === 'files'
    && ['application/pdf', 'image/*', '.pdf', '.xlsx', '.csv', '.heic'].every(x => (f.accept || []).indexOf(x) !== -1)
    && s.params.title === 'title' && s.params.text === 'text' && s.params.url === 'url' && MANIFEST.scope === './') || J(s);
});
check('APP_UI_SPEC.md §PWA: the share-target contract (POST admin.html?share=inbox, IndexedDB marsa-share-inbox, 303 to #inbox_today/shared, iOS = the add button)', () =>
  (/one exception since phase 8, the share-target POST/.test(SPEC) && /admin\.html\?share=inbox/.test(SPEC) && /marsa-share-inbox/.test(SPEC) && /#inbox_today\/shared/.test(SPEC) && /iOS/.test(SPEC)) || 'spec');
check('i18n inbx: ar and en have the same keys; no Hindi digits; the platform name is never written', () => {
  const a = Object.keys(D.ar).sort(), e = Object.keys(D.en).sort();
  const vals = a.map(k => D.ar[k]).concat(e.map(k => D.en[k]));
  return (J(a) === J(e) && a.length > 150 && !vals.some(v => /[\u0660-\u0669\u06F0-\u06F9]/.test(v)) && !vals.some(v => /مرسى|مرساة|MARSA/i.test(v))) || J({ onlyAr: a.filter(k => !(k in D.en)), onlyEn: e.filter(k => !(k in D.ar)) });
});
check('i18n inbx: every literal key the screen uses exists', () => {
  const used = [...new Set((SRC.today.match(/\bT\('([A-Za-z0-9_]+)'/g) || []).map(s => s.slice(3, -1)))].filter(k => !/_$/.test(k));
  const miss = used.filter(k => !(k in D.ar));
  return (!miss.length && used.length > 70) || J(miss);
});
check('i18n inbx: every label family is complete (displays, match-by, follow-ups, sources, vias, kinds, filters, upload words, refusals, MRS codes of the migration)', () => {
  const need = [];
  ['ready', 'check', 'choose', 'new_tx', 'reading', 'awaiting_tx', 'failed', 'not_stored', 'duplicate', 'known', 'confirmed', 'hidden'].forEach(s => need.push('st_' + s));
  ['container', 'bl', 'declaration', 'importer', 'doc_batch', 'staff'].forEach(s => need.push('by_' + s));
  ['doc_batch_review', 'decl_review', 'appt_review', 'fee_read', 'reading_elsewhere', 'none'].forEach(s => need.push('fu_' + s));
  ['manual', 'email', 'whatsapp'].forEach(s => need.push('src_' + s));
  const mig = rd('supabase/migrations/20261221000100_tx_inbox_intake.sql');
  (mig.match(/\('inbox_via', '([a-z_]+)'/g) || []).forEach(x => need.push('via_' + x.replace(/^\('inbox_via', '/, '').replace(/'$/, '')));
  (mig.match(/\('inbox_follow_up', '([a-z_]+)'/g) || []).forEach(x => need.push('fu_' + x.replace(/^\('inbox_follow_up', '/, '').replace(/'$/, '')));
  (mig.match(/\('inbox_match_by', '([a-z_]+)'/g) || []).forEach(x => need.push('by_' + x.replace(/^\('inbox_match_by', '/, '').replace(/'$/, '')));
  ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment', 'fee_invoice', 'delivery_order', 'empty_return_receipt', 'other', 'none'].forEach(s => need.push('kind_' + s));
  ['today', 'pending', 'confirmed', 'duplicate', 'known', 'hidden'].forEach(s => need.push('flt_' + s));
  ['saving', 'stored', 'duplicate', 'known', 'failed', 'rejected'].forEach(s => need.push('up_' + s));
  ['type_not_allowed', 'too_large', 'empty', 'too_many'].forEach(s => need.push('refuse_' + s));
  // every failure reason MarsaInboxQueue.ingest can give (inbox-queue.js) has its words
  ['upload', 'hash', 'register', 'MRS_CONFIG'].forEach(s => need.push('err_' + s));
  ['doc_batch', 'declaration', 'appointment'].forEach(s => need.push('res_' + s + '_skipped'));
  ['wait_branch'].forEach(s => need.push('up_' + s));
  ['MRS_INBOX_STALE', 'MRS_INBOX_STATE', 'MRS_INBOX_LEASE', 'MRS_INBOX_NOT_STORED'].forEach(s => need.push('err_' + s));
  const miss = need.filter(k => !(k in D.ar));
  return (!miss.length && need.length > 70) || J(miss);
});
// owner decision 2026-12-15 (client feedback): one verb «حفظ في المعاملة»; «وصل من قبل» for «مكرر»; «لا معاملة له»; «لم تُقرأ»
check('i18n inbx: the owner\'s words («الوارد اليوم», «إضافة مستندات», «لا معاملة له», «جاهز للحفظ», «حفظ كمرفق فقط», «يدوي — {name}», «حفظ في {ref}»)', () =>
  (D.ar.nav_today === 'الوارد اليوم' && D.ar.add_docs === 'إضافة مستندات' && D.ar.st_new_tx === 'لا معاملة له' && D.ar.st_ready === 'جاهز للحفظ'
    && D.ar.attach_only === 'حفظ كمرفق فقط' && D.ar.src_manual === 'يدوي — {name}' && D.ar.st_failed === 'لم تُقرأ' && D.ar.st_confirmed === 'حُفظ في المعاملة'
    && D.ar.st_duplicate === 'وصل من قبل' && D.ar.st_reading === 'تُقرأ الآن' && D.ar.confirm === 'حفظ في {ref}' && D.ar.flt_confirmed === 'المحفوظ'
    && D.ar.mail_unverified === 'مرسل غير موثّق'
    && !/مكرر|أُكِّد|تأكيد/.test([D.ar.st_duplicate, D.ar.up_duplicate, D.ar.st_confirmed, D.ar.confirm, D.ar.flt_confirmed, D.ar.cnt_ready].join(' '))) || 'words');
check('every MarsaApi call of the screen exists in supa.js and its export list', () => {
  const names = [...new Set((SRC.today.match(/call\(api, '([A-Za-z]+)'/g) || []).map(x => x.replace(/^call\(api, '/, '').replace(/'$/, '')))];
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SRC.supa) || !new RegExp('\\b' + n + ': ' + n + '\\b').test(SRC.supa));
  return (!miss.length && names.length >= 9 && names.indexOf('inboxConfirm') !== -1) || J({ miss, names });
});
check('inbox-today.css: scoped (the LTR mono class, the hidden file input and the #inbox bar aside); LTR mono numbers; no navy; no fixed 4-digit widths; a phone layout', () =>
  (CSS.split('\n').filter(l => /^\s*\.[a-z]/.test(l) && !/^\s*\.inbx-view\b/.test(l) && !/^\s*\.inbx-(mono|file-input|bar)\s*\{/.test(l)).length === 0
    && /\.inbx-mono\s*\{[^}]*direction: ltr/.test(CSS) && /\.inbx-mono\s*\{[^}]*monospace/.test(CSS)
    && !/navy|#1e3a8a|#0b1f44/i.test(CSS) && !/min-width: \d{4}px|[^-]width: \d{4}px/.test(CSS) && /@media \(max-width: 640px\)/.test(CSS)) || 'css');

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }, brand() { return 'Marsa'; }, brandSlug() { return 'test'; }
};
function makeStorage() { const m = {}; return { getItem(k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; }, setItem(k, v) { m[k] = String(v); }, removeItem(k) { delete m[k]; } }; }
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code, field) => Promise.resolve({ data: null, error: { code, field: field || null, message: code } });
function context(o) {
  o = o || {};
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true; document.activeElement = null;
  const docListeners = {};
  document.addEventListener = (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); };
  document.removeEventListener = (t, f) => { docListeners[t] = (docListeners[t] || []).filter(x => x !== f); };
  const location = { hash: '' };
  const events = [], opened = [], replaced = [];
  const w = { MarsaI18n: I18N, document, localStorage: makeStorage(), sessionStorage: makeStorage(), open: (u) => { opened.push(u); return null; }, confirm: () => true,
    addEventListener() {}, removeEventListener() {}, dispatchEvent(e) { events.push(e && e.type); }, innerWidth: 1366, innerHeight: 900, MARSA_CONFIG: {},
    history: { replaceState(s, t, h) { replaced.push(h); } } };
  w.window = w;
  const c = { window: w, document, location, history: w.history,
    Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    encodeURIComponent, decodeURIComponent, Error, Uint8Array, ArrayBuffer, Blob,
    CustomEvent: function (t) { this.type = t; }, console };
  vm.createContext(c);
  ['opsDict', 'dict', 'alerts', 'intake'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  if (o.queue !== false) w.MarsaInboxQueue = o.queue || fakeQueue();
  if (o.stash) w.MarsaShareStash = o.stash;
  vm.runInContext(SRC.today, c, { filename: F.today });
  return { document, w, c, docListeners, events, opened, replaced };
}
// the reading queue as seen by the screen (inbox-queue.js has its own suite): records ingest / run / retry calls
function fakeQueue(o) {
  o = o || {};
  const q = { calls: [], running: false };
  q.ingest = (entries, opts) => {
    q.calls.push(['ingest', entries.map(e => e.file.name), opts.via, opts.branchId || null, entries.map(e => e.ref || null)]);
    const rows = entries.map((e, k) => ({ client_key: 'k' + k, name: e.file.name, status: (o.status && o.status[e.file.name]) || 'stored', item_id: 'i' + k, ref: e.ref || null, reason: null }));
    rows.forEach(r => opts.onRow && opts.onRow(r));
    return Promise.resolve({ rows, refused: 0, failed: rows.filter(r => r.status === 'failed').length, stored: rows.filter(r => r.status === 'stored').length });
  };
  q.retry = key => { q.calls.push(['retry', key]); return Promise.resolve({ client_key: key, name: 'x', status: 'stored' }); };
  q.run = opts => { q.calls.push(['run', opts.orgId]); q.running = true; return new Promise(() => {}); };
  q.stop = () => { q.calls.push(['stop']); q.running = false; return Promise.resolve(); };
  q.isRunning = () => q.running;
  q.retryItem = (id, opts) => { q.calls.push(['retryItem', id, opts.orgId]); return ok({ id }); };
  return q;
}
const base = context();
const P = base.w.MarsaOps.views.inbox_today._pure;
const IP = base.w.MarsaInboxIntake.pure;

const ORG = 'eeeeeeee-0000-4000-8000-000000000001';
const TX1 = 'dddddddd-0000-4000-8000-000000000001', TX2 = 'dddddddd-0000-4000-8000-000000000002', TX3 = 'dddddddd-0000-4000-8000-000000000003';
const I = n => 'aaaaaaaa-0000-4000-8000-00000000000' + n;
function item(o) {
  return Object.assign({ id: I(1), org_id: ORG, branch_id: 'b1', source: 'manual', via: 'drop', name: 'BL.pdf', mime: 'application/pdf', size_bytes: 1000,
    storage_path: ORG + '/inbox/' + I(1) + '/BL.pdf', stored: true, state: 'ready', display: 'ready', kind: 'bill_of_lading', kind_source: 'ai',
    numbers: { containers: ['TSTU1234568'], bls: ['TESTBL0001'], declarations: [] }, importer_no: null,
    suggestion: { transaction_id: TX1, ref: 'MRS-2026-000011', match_by: 'container', matched: ['TSTU1234568'], candidates: [], new: false },
    version: '1765300000000001', created_by_name: 'تجريبي — موظف', created_at: '2026-12-10T06:00:00Z' }, o || {});
}
function itemsAll() {
  return [
    item(),
    item({ id: I(2), name: 'invoice.pdf', kind: 'commercial_invoice', display: 'check', can_new_tx: true, numbers: { containers: [], bls: [], declarations: [] }, importer_no: '7001234567',
      suggestion: { transaction_id: TX2, ref: 'MRS-2026-000022', match_by: 'importer', matched: ['7001234567'], candidates: [], new: false } }),
    item({ id: I(3), name: 'decl.pdf', kind: 'customs_declaration', declaration_stage: 'prepared', display: 'choose', numbers: { containers: ['TSTU7654320'], bls: [], declarations: ['1234567'] },
      suggestion: { transaction_id: null, ref: null, match_by: null, matched: [], new: false, candidates: [
        { transaction_id: TX2, ref: 'MRS-2026-000022', client_name: 'تجريبي — عميل', open: true, visible: true, by: 'container' },
        { transaction_id: TX3, ref: 'MRS-2026-000033', client_name: 'تجريبي — عميل', open: true, visible: true, by: 'container' },
        { transaction_id: null, ref: null, client_name: null, open: true, visible: false, by: 'container' }] } }),
    item({ id: I(4), name: 'packing.pdf', kind: 'packing_list', display: 'new_tx', can_new_tx: true, numbers: { containers: [], bls: ['TESTBL0099'], declarations: [] },
      suggestion: { transaction_id: null, ref: null, match_by: null, matched: [], candidates: [], new: true } }),
    item({ id: I(5), name: 'fee.pdf', kind: 'fee_invoice', state: 'failed', display: 'failed', suggestion: { transaction_id: null, candidates: [], new: false }, numbers: {} }),
    item({ id: I(6), name: 'scan.jpg', kind: null, state: 'reading', display: 'reading', suggestion: null, numbers: {} }),
    item({ id: I(7), name: 'BL-again.pdf', state: 'duplicate', display: 'duplicate', stored: false, storage_path: ORG + '/inbox/' + I(7) + '/BL-again.pdf', suggestion: null, via: 'paste', source: 'manual' }),
    item({ id: I(8), name: 'old.pdf', state: 'known', display: 'known', stored: false, known: { document_id: 'x', transaction_id: TX3, ref: 'MRS-2026-000033', visible: true }, suggestion: null }),
    item({ id: I(9), name: 'done.pdf', state: 'confirmed', display: 'confirmed', transaction_id: TX1, tx_ref: 'MRS-2026-000011', confirmed_by_name: 'تجريبي — موظف',
      confirm_basis: { follow_up: 'doc_batch_review' }, suggestion: null, source: 'email', via: 'forward' })
  ];
}

/* ------------------------------------------------------------ pure */
section('pure: intake.js');
eq('mimeOf: own type (jpg → jpeg), else by the extension', [IP.mimeOf({ type: 'image/jpg' }), IP.mimeOf({ type: '', name: 'a.PDF' }), IP.mimeOf({ type: 'application/octet-stream', name: 'x.xlsx' }), IP.mimeOf({ type: '', name: 'x.doc' })],
  ['image/jpeg', 'application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '']);
eq('refuseReason: empty / too_large (> 25 MB) / type_not_allowed / null', [IP.refuseReason({ size: 0, type: 'application/pdf' }), IP.refuseReason({ size: 26214401, type: 'application/pdf' }),
  IP.refuseReason({ size: 10, type: 'application/msword', name: 'a.doc' }), IP.refuseReason({ size: 10, type: 'image/png' })], ['empty', 'too_large', 'type_not_allowed', null]);
eq('pasteName: paste-YYYYMMDD-HHMMSS.<ext>, digits 0-9', [IP.pasteName(new Date(2026, 11, 10, 9, 5, 7), 'image/png'), IP.pasteName(new Date(2026, 0, 2, 13, 0, 0), 'application/pdf')],
  ['paste-20261210-090507.png', 'paste-20260102-130000.pdf']);
check('isTypingTarget: input / textarea / select / contenteditable (and inside them) → true; a div → false', () => {
  const { document } = makeDom();
  const ta = document.createElement('textarea'), div = document.createElement('div'), ce = document.createElement('div'), inner = document.createElement('span');
  ce.setAttribute('contenteditable', 'true'); ce.appendChild(inner);
  return (IP.isTypingTarget(ta) && IP.isTypingTarget(inner) && IP.isTypingTarget(document.createElement('input')) && !IP.isTypingTarget(div) && !IP.isTypingTarget(null)) || 'typing';
});
eq('clipboardFiles: files first, else file items; text items ignored', [
  IP.clipboardFiles({ files: [{ name: 'a.png' }], items: [] }).map(f => f.name),
  IP.clipboardFiles({ files: [], items: [{ kind: 'string', getAsFile: () => ({ name: 'no' }) }, { kind: 'file', getAsFile: () => ({ name: 'b.png' }) }] }).map(f => f.name),
  IP.clipboardFiles({ files: [], items: [{ kind: 'string' }] }).length], [['a.png'], ['b.png'], 0]);
check('split: refused files LISTED with the reason (never dropped silently); system files skipped; accepted kept with their folder', () => {
  const s = IP.split([{ file: { name: 'a.pdf', size: 5, type: 'application/pdf' }, folder: 'F' }, { file: { name: '.DS_Store', size: 5, type: '' } },
    { file: { name: 'b.doc', size: 5, type: 'application/msword' } }, { file: { name: 'c.pdf', size: 0, type: 'application/pdf' } }]);
  return (J(s.ok.map(e => [e.name, e.folder])) === J([['a.pdf', 'F']]) && J(s.refused.map(r => [r.name, r.reason])) === J([['b.doc', 'type_not_allowed'], ['c.pdf', 'empty']])) || J(s);
});
check('ACCEPT = the documents bucket allowed_mime_types (20261031000500_storage.sql)', () => {
  const m = rd('supabase/migrations/20261031000500_storage.sql').match(/ARRAY\[('application\/pdf'[\s\S]*?)\]/);
  const list = m ? m[1].split(',').map(x => x.trim().replace(/'/g, '')) : [];
  return J(list.slice().sort()) === J(base.w.MarsaInboxIntake.ACCEPT.slice().sort()) || J(list);
});

section('pure: today.js');
eq('statusWord: every display in words; known in another (invisible) transaction', ['ready', 'check', 'choose', 'new_tx', 'failed', 'confirmed'].map(d => P.statusWord({ display: d })).concat([P.statusWord({ display: 'known', known: { visible: false } })]),
  [D.ar.st_ready, D.ar.st_check, D.ar.st_choose, D.ar.st_new_tx, D.ar.st_failed, D.ar.st_confirmed, D.ar.st_known_other]);
eq('tone: green ready / confirmed, yellow check / choose / new tx, blue-ish reading, red failed, grey duplicate', ['ready', 'confirmed', 'check', 'choose', 'new_tx', 'reading', 'failed', 'duplicate'].map(P.tone),
  ['success', 'success', 'warning', 'warning', 'warning', 'info', 'danger', 'neutral']);
eq('followHref: the shipping documents in «قراءة المستندات», the rest on the transaction page; none → null',
  [P.followHref('doc_batch_review', TX1), P.followHref('decl_review', TX1), P.followHref('fee_read', TX1), P.followHref('none', TX1), P.followHref('decl_review', null)],
  ['ocr.html#tx=' + TX1, '#txv/' + TX1, '#txv/' + TX1, null, null]);
eq('sourceWord: «يدوي — <who>», «إيميل», «واتساب»', [P.sourceWord({ source: 'manual', created_by_name: 'أحمد' }), P.sourceWord({ source: 'manual' }), P.sourceWord({ source: 'email' }), P.sourceWord({ source: 'whatsapp' })],
  ['يدوي — أحمد', D.ar.src_manual_plain, D.ar.src_email, D.ar.src_whatsapp]);
eq('targetOf: the staff choice first; else the single suggestion of a ready / check row; a choose row → null', [
  P.targetOf(itemsAll()[0], null), P.targetOf(itemsAll()[1], null).by, P.targetOf(itemsAll()[2], null), P.targetOf(itemsAll()[2], { id: TX3, ref: 'R' })],
  [{ id: TX1, ref: 'MRS-2026-000011', by: 'container' }, 'importer', null, { id: TX3, ref: 'R', by: 'staff' }]);
eq('filterOf: today sends nothing; pending; a state chip; source + mine', [P.filterOf({ filter: 'today' }), P.filterOf({ filter: 'pending' }), P.filterOf({ filter: 'hidden', source: 'email', mine: true })],
  [{ limit: 200 }, { limit: 200, pending: true }, { limit: 200, state: 'hidden', source: 'email', mine: true }]);
eq('dateLine: Gregorian DD/MM/YYYY + Hijri (Umm al-Qura), digits 0-9', [P.dateLine('2026-12-09'), P.hijriDay('2026-12-09'), P.dateLine('x')], ['09/12/2026 · 1448/06/29 هـ', '1448/06/29', '']);
check('riyadhDay: YYYY-MM-DD in Asia/Riyadh (21:30 UTC is already the next day there)', () => P.riyadhDay(new Date(Date.UTC(2026, 11, 9, 21, 30))) === '2026-12-10' || P.riyadhDay(new Date(Date.UTC(2026, 11, 9, 21, 30))));
eq('resultWords: known writer / status pairs in words; unknown left out', P.resultWords([{ writer: 'document', status: 'created' }, { writer: 'doc_batch', status: 'attached' }, { writer: 'x', status: 'y' }]),
  [D.ar.res_document_created, D.ar.res_doc_batch_attached]);
check('upSummary: stored of total + the rest only when there is any, digits 0-9', () => {
  const a = P.upSummary([{ status: 'stored' }, { status: 'stored' }]), b = P.upSummary([{ status: 'stored' }, { status: 'duplicate' }, { status: 'rejected' }]);
  return (a === 'حُفظ 2 من 2' && /حُفظ 1 من 3/.test(b) && /وصل من قبل 1/.test(b) && /لم يُقبل 1/.test(b)) || J([a, b]);
});

/* ------------------------------------------------------------ render */
async function show(o) {
  o = o || {};
  const q = o.queue === false ? false : (o.queue || fakeQueue(o.queueOpts));
  const ctx = context({ queue: q, stash: o.stash });
  const rc = [], log = { go: [], toasts: [] };
  const U = ctx.w.MarsaOps.ui;
  let items = o.items || itemsAll();
  const WRITES = ['inboxConfirm', 'inboxSetKind', 'inboxHide', 'inboxRetry', 'inboxNewTransaction'];
  const A = Object.assign({
    inboxList: (org, f) => { rc.push(['list', org, JSON.parse(J(f))]); return ok({ items, counts: { pending: 7, ready: 1, check: 1, choose: 1, new_tx: 1, failed: 1, reading: 1, duplicate: 1, known: 1, confirmed: 1 }, day: '2026-12-10' }); },
    inboxCounts: org => { rc.push(['counts', org]); return ok({ pending: 7 }); },
    inboxConfirm: (id, p, key) => { rc.push(['inboxConfirm', id, JSON.parse(J(p)), !!key]); return o.confirmErr ? err(o.confirmErr) : ok({ item: { tx_ref: 'MRS-2026-000011' }, document_id: id, results: [{ writer: 'document', status: 'created' }, { writer: 'doc_batch', status: 'attached' }], follow_up: 'doc_batch_review' }); },
    inboxSetKind: (id, k) => { rc.push(['inboxSetKind', id, k]); return ok({ id }); },
    inboxHide: (id, r) => { rc.push(['inboxHide', id, r]); return ok({ id }); },
    inboxRetry: id => { rc.push(['inboxRetry', id]); return ok({ id }); },
    inboxNewTransaction: (org, ids, v) => { rc.push(['inboxNewTransaction', org, ids, v]); return ok({ doc_batch_id: 'bbbbbbbb-0000-4000-8000-000000000001', items: [] }); },
    inboxFileUrl: (p, s) => { rc.push(['url', p, s]); return ok('https://signed.example/x'); },
    globalSearch: (qq, f) => { rc.push(['search', qq]); return ok({ transactions: [{ id: TX3, ref: 'MRS-2026-000033', clients: { name_ar: 'تجريبي — عميل' }, container_no: 'TSTU7654320' }], clients: [], requests: [] }); },
    newIdemKey: () => 'idem-key'
  }, o.A || {});
  const roles = o.roles || ['clearance_staff'];
  const TRIAGE = ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'admin'];
  const api = {
    orgId: ORG, roles, userId: 'u1', branches: o.branches || [{ id: 'b1', name_ar: 'جدة' }],
    can(set) { if (set === 'msgTriage') return roles.some(r => TRIAGE.indexOf(r) !== -1); if (set === 'msgRead') return true; return false; },
    toast(m, t) { log.toasts.push([m, t]); }, go(h) { log.go.push(h); }, confirm: () => Promise.resolve(true),
    fmtDate: v => String(v), isEn: () => LANG === 'en', MarsaApi: A
  };
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  ctx.w.MarsaOps.views.inbox_today._pure._reset();
  if (o.before) o.before(ctx, api);
  await ctx.w.MarsaOps.views.inbox_today.render(root, api, o.param || null); await settle(20);
  return { ctx, root, rc, log, api, q, WRITES, setItems(x) { items = x; }, writes() { return rc.filter(x => WRITES.indexOf(x[0]) !== -1); } };
}
const rowOf = (v, id) => v.root.querySelector('li.inbx-row[data-item="' + id + '"]');
const btnIn = (n, cls) => n && n.querySelector('button.' + cls);

(async () => {
  section('render: the rows, nothing written before a click');
  let v = await show();
  check('one list read (today view: only limit), the counts tiles, the Gregorian + Hijri date of the server day', () => {
    const l = v.rc.filter(x => x[0] === 'list');
    const tiles = v.root.querySelectorAll('.inbx-kpis .ops-kpi').map(t => t.querySelector('.stat-value').textContent);
    // owner 2026-12-15: «تنتظرك» (the total) is not drawn; «تُقرأ الآن» only when not 0 (here 1)
    return (l.length === 1 && J(l[0][2]) === J({ limit: 200 }) && J(tiles) === J(['2', '2', '1', '1'])
      && v.root.querySelector('.inbx-date').textContent === '10/12/2026 · 1448/07/01 هـ') || J({ l, tiles, d: v.root.querySelector('.inbx-date').textContent });
  });
  check('NOTHING is written before a click (no confirm / kind / hide / retry / new transaction call); the reading runs while the page is open', () =>
    (v.writes().length === 0 && v.q.calls.some(c => c[0] === 'run' && c[1] === ORG)) || J({ w: v.writes(), q: v.q.calls }));
  check('every row: a status word + a colour class (never colour alone)', () => {
    const rows = v.root.querySelectorAll('li.inbx-row');
    const bad = rows.filter(r => { const st = r.querySelector('.inbx-st'); return !st || !st.textContent || !/\bis-(success|warning|danger|info|neutral)\b/.test(r.className) || !/badge-/.test(st.className); });
    return (rows.length === 9 && !bad.length) || J(bad.map(r => r.getAttribute('data-item')));
  });
  check('numbers LTR monospace: B/L, container «TSTU 1234568», declaration, importer no.; the reason «بالحاوية» with the container', () => {
    const r1 = rowOf(v, I(1)), r2 = rowOf(v, I(2)), r3 = rowOf(v, I(3));
    const monos = r1.querySelectorAll('.inbx-nums bdi.inbx-mono').map(b => [b.textContent, b.getAttribute('dir')]);
    return (J(monos) === J([['TESTBL0001', 'ltr'], ['TSTU 1234568', 'ltr']]) && r1.querySelector('.inbx-why').textContent === D.ar.by_container + ' TSTU 1234568'
      && r2.querySelector('.inbx-nums').textContent.indexOf('7001234567') !== -1 && r2.querySelector('.inbx-why').textContent.indexOf(D.ar.by_importer) === 0
      && r3.querySelector('.inbx-nums').textContent.indexOf('1234567') !== -1 && r3.querySelector('.inbx-kind-w').textContent === D.ar.kind_customs_declaration + ' — ' + D.ar.stage_prepared) || J(monos);
  });
  check('the source of each document: «يدوي — <who>» + how it came in; «إيميل» for a mail item', () => {
    const s1 = rowOf(v, I(1)).querySelector('.inbx-src').textContent, s9 = rowOf(v, I(9)).querySelector('.inbx-src').textContent;
    return (s1.indexOf('يدوي — تجريبي — موظف · ' + D.ar.via_drop) === 0 && s9.indexOf(D.ar.src_email + ' · ' + D.ar.via_forward) === 0) || J([s1, s9]);
  });
  check('«تأكيد» enabled for ready / check (one suggestion), disabled on choose until a choice; none on new tx / reading / duplicate / known / confirmed', () => {
    const b = id => btnIn(rowOf(v, id), 'inbx-confirm');
    return (b(I(1)) && !b(I(1)).disabled && b(I(2)) && !b(I(2)).disabled && b(I(3)) && b(I(3)).disabled
      && [I(4), I(6), I(7), I(8), I(9)].every(id => !b(id))) || 'buttons';
  });
  check('duplicate / known / confirmed rows: the words, the known transaction link, the follow-up link and who confirmed; no file view without an object', () => {
    const r7 = rowOf(v, I(7)), r8 = rowOf(v, I(8)), r9 = rowOf(v, I(9));
    const fu = r9.querySelector('a.inbx-follow');
    return (r7.querySelector('.inbx-tx').textContent === D.ar.dup_of && !btnIn(r7, 'inbx-view-file')
      && r8.querySelector('a.inbx-tx-link').getAttribute('href') === '#txv/' + TX3 && r8.querySelector('.inbx-st').textContent === D.ar.st_known
      && fu && fu.getAttribute('href') === 'ocr.html#tx=' + TX1 && fu.textContent === D.ar.fu_doc_batch_review
      && r9.querySelector('.inbx-by').textContent === 'حفظه تجريبي — موظف') || 'rows';
  });
  check('a candidate in a branch the user cannot see: words only, no link, no button', () => {
    const li = rowOf(v, I(3)).querySelectorAll('li.inbx-cand');
    return (li.length === 3 && li[2].textContent === D.ar.cand_hidden && !li[2].querySelector('button') && !li[2].querySelector('a')) || li.length;
  });

  section('render: the one-click confirmation');
  btnIn(rowOf(v, I(1)), 'inbx-confirm').click(); await settle(20);
  check('«تأكيد» = ONE inboxConfirm with the version read, the suggested transaction, mode apply and an idempotency key; then the list is read again + marsa:inboxchange', () => {
    const c = v.writes();
    return (c.length === 1 && c[0][0] === 'inboxConfirm' && c[0][1] === I(1) && J(c[0][2]) === J({ version: '1765300000000001', transaction_id: TX1, mode: 'apply' }) && c[0][3] === true
      && v.rc.filter(x => x[0] === 'list').length === 2 && v.ctx.events.indexOf('marsa:inboxchange') !== -1) || J(c);
  });
  check('the toast names the transaction, the writers\' results and the follow-up in words', () => {
    const t = v.log.toasts[v.log.toasts.length - 1];
    return (t[1] === 'success' && t[0].indexOf('MRS-2026-000011') !== -1 && t[0].indexOf(D.ar.res_doc_batch_attached) !== -1 && t[0].indexOf(D.ar.fu_doc_batch_review) !== -1) || J(t);
  });
  v = await show();
  btnIn(rowOf(v, I(2)), 'inbx-attach').click(); await settle(20);
  check('«حفظ كمرفق فقط»: mode attach with the suggested transaction', () => {
    const c = v.writes();
    return (c.length === 1 && J(c[0][2]) === J({ version: '1765300000000001', transaction_id: TX2, mode: 'attach' })) || J(c);
  });
  v = await show();
  rowOf(v, I(3)).querySelectorAll('button.inbx-cand-btn')[1].click(); await settle();
  check('a candidate click only CHOOSES (no write); «تأكيد» then enabled', () =>
    (v.writes().length === 0 && rowOf(v, I(3)).querySelector('.inbx-tx').textContent.indexOf('MRS-2026-000033') !== -1 && !btnIn(rowOf(v, I(3)), 'inbx-confirm').disabled) || J(v.writes()));
  // UI/UX quick win: the button says what «تأكيد» does — a declaration is also approved — and the line under it says so before the click
  // owner 2026-12-15: «حفظ واعتماد البيان»; another kind: the button itself says «حفظ في <ref>» (a title does not show on touch), no line under it
  check('a customs declaration: «حفظ واعتماد البيان» + the note naming the transaction; another kind: «حفظ في MRS-…» and no note', () => {
    const b3 = btnIn(rowOf(v, I(3)), 'inbx-confirm'), n3 = rowOf(v, I(3)).querySelector('.inbx-confirm-note');
    const b1 = btnIn(rowOf(v, I(1)), 'inbx-confirm'), n1 = rowOf(v, I(1)).querySelector('.inbx-confirm-note');
    return (b3.textContent === D.ar.confirm_decl && D.ar.confirm_decl === 'حفظ واعتماد البيان' && n3 && n3.textContent === D.ar.confirm_note_decl.replace('{ref}', 'MRS-2026-000033')
      && b1.textContent === 'حفظ في MRS-2026-000011' && b1.getAttribute('title') === D.ar.confirm_title.replace('{ref}', 'MRS-2026-000011') && !n1
      && !rowOf(v, I(4)).querySelector('.inbx-confirm-note')) || J([b3.textContent, n3 && n3.textContent, b1.textContent, n1 && n1.textContent]);
  });
  btnIn(rowOf(v, I(3)), 'inbx-confirm').click(); await settle(20);
  check('… and the click confirms on the chosen transaction', () => {
    const c = v.writes();
    return (c.length === 1 && c[0][1] === I(3) && c[0][2].transaction_id === TX3 && c[0][2].mode === 'apply') || J(c);
  });
  v = await show();
  btnIn(rowOf(v, I(1)), 'inbx-change').click(); await settle();
  const search = rowOf(v, I(1)).querySelector('input.inbx-search');
  search.value = 'TSTU765'; search.dispatch('input'); await wait(300); await settle();
  check('«تغيير المعاملة»: the global search after 2+ characters, one «اختيار» per transaction (ref + container LTR mono)', () => {
    const r = rowOf(v, I(1)).querySelectorAll('li.inbx-result');
    return (v.rc.some(x => x[0] === 'search' && x[1] === 'TSTU765') && r.length === 1 && r[0].querySelectorAll('bdi.inbx-mono').map(b => b.textContent).join('|') === 'MRS-2026-000033|TSTU 7654320') || r.length;
  });
  rowOf(v, I(1)).querySelector('button.inbx-choose').click(); await settle();
  btnIn(rowOf(v, I(1)), 'inbx-confirm').click(); await settle(20);
  check('… the choice replaces the suggestion for «تأكيد» (no write before the click)', () => {
    const c = v.writes();
    return (c.length === 1 && c[0][2].transaction_id === TX3) || J(c);
  });
  v = await show({ confirmErr: 'MRS_INBOX_STALE' });
  btnIn(rowOf(v, I(1)), 'inbx-confirm').click(); await settle(20);
  check('a stale version (MRS_INBOX_STALE): the owner\'s words, the list read again, the button usable again', () => {
    const t = v.log.toasts[v.log.toasts.length - 1];
    return (t[0] === D.ar.err_MRS_INBOX_STALE && t[1] === 'danger' && v.rc.filter(x => x[0] === 'list').length === 2) || J(t);
  });

  section('render: new transaction, kind, hide, retry, view');
  v = await show();
  check('«معاملة جديدة» follows the server (can_new_tx), not a client list: offered (secondary) on an importer-only match too, primary when nothing was found', () => {
    const r2 = rowOf(v, I(2)), r4 = rowOf(v, I(4)), r1 = rowOf(v, I(1));
    const b2 = r2.querySelector('button.inbx-new-tx'), b4 = r4.querySelector('button.inbx-new-tx');
    return (b2 && /btn-secondary/.test(b2.className) && r2.querySelector('input.inbx-sel') && b4 && /btn-primary/.test(b4.className)
      && !r1.querySelector('button.inbx-new-tx') && !r1.querySelector('input.inbx-sel')) || 'gate';
  });
  { const cb = rowOf(v, I(4)).querySelector('input.inbx-sel'); cb.checked = true; cb.dispatch('change'); } await settle();
  check('selecting a packing list shows «معاملة جديدة من المختار (1)»; nothing written yet', () =>
    (v.root.querySelector('button.inbx-new-tx-sel') && v.root.querySelector('button.inbx-new-tx-sel').textContent === 'معاملة جديدة من المختار (1)' && !v.writes().length) || 'sel');
  v.root.querySelector('button.inbx-new-tx-sel').click(); await settle(20);
  // owner decision 2026-12-14: the batch continues on the new running-transaction screen (#tx_new/<batchId>)
  check('«معاملة جديدة»: inboxNewTransaction with the items and their versions; then «افتح مسودة المعاملة» → #tx_new/<doc batch>', () => {
    const c = v.writes(), a = v.root.querySelector('a.inbx-draft');
    return (c.length === 1 && c[0][0] === 'inboxNewTransaction' && J(c[0][2]) === J([I(4)]) && c[0][3][I(4)] === '1765300000000001'
      && a && a.getAttribute('href') === '#tx_new/bbbbbbbb-0000-4000-8000-000000000001') || J(c);
  });
  v = await show();
  const ks = rowOf(v, I(5)).querySelector('select.inbx-kind-sel');
  ks.value = 'empty_return_receipt'; ks.dispatch('change'); await settle(20);
  check('changing the kind: inboxSetKind (the staff choice), then the list again', () =>
    (J(v.writes()) === J([['inboxSetKind', I(5), 'empty_return_receipt']]) && v.rc.filter(x => x[0] === 'list').length === 2) || J(v.writes()));
  v = await show();
  btnIn(rowOf(v, I(5)), 'inbx-hide').click(); await settle();
  rowOf(v, I(5)).querySelector('button.inbx-hide-do').click(); await settle();
  check('«إخفاء» without a reason: refused on the screen, nothing sent', () => (!v.writes().length && !rowOf(v, I(5)).querySelector('.inbx-hide-err').hidden) || J(v.writes()));
  rowOf(v, I(5)).querySelector('textarea.inbx-hide-reason').value = 'نسخة غير واضحة';
  rowOf(v, I(5)).querySelector('button.inbx-hide-do').click(); await settle(20);
  check('… with a reason: inboxHide (hide, never delete)', () => J(v.writes()) === J([['inboxHide', I(5), 'نسخة غير واضحة']]) || J(v.writes()));
  v = await show();
  btnIn(rowOf(v, I(5)), 'inbx-retry').click(); await settle(20);
  check('«إعادة القراءة» on a failed row: the queue retryItem (inbox_retry, then the reading)', () =>
    (v.q.calls.some(c => c[0] === 'retryItem' && c[1] === I(5) && c[2] === ORG)) || J(v.q.calls));
  btnIn(rowOf(v, I(1)), 'inbx-view-file').click(); await settle(20);
  check('«عرض الملف»: a short signed link of the item path, opened in a new tab', () =>
    (v.rc.some(x => x[0] === 'url' && x[1] === ORG + '/inbox/' + I(1) + '/BL.pdf' && x[2] === 300) && v.ctx.opened[0] === 'https://signed.example/x') || J(v.ctx.opened));
  v = await show({ roles: ['supervisor'] });
  check('a reader without a triage role: no intake, no action buttons, the words «يمكنك عرض الوارد فقط»; no reading started', () =>
    (!v.root.querySelector('.inbx-intake') && !v.root.querySelector('button.inbx-confirm') && !v.root.querySelector('select.inbx-kind-sel')
      && v.root.querySelector('.inbx-notes').textContent.indexOf(D.ar.no_intake_role) !== -1 && !v.q.calls.some(c => c[0] === 'run')) || 'reader');
  v = await show();
  v.root.querySelector('button.inbx-chip[data-filter="hidden"]').click(); await settle(20);
  check('a filter chip reads the list with that state', () => J(v.rc.filter(x => x[0] === 'list').pop()[2]) === J({ limit: 200, state: 'hidden' }) || 'chip');
  // owner decision 2026-12-15 (client feedback): fewer words on the screen
  check('«المزيد»: 3 filters in sight; «وصل من قبل» / «في معاملة من قبل» / «المخفي» inside it, opened while one of them is the view', () => {
    const main = Array.from(v.root.querySelector('.inbx-chips').children || v.root.querySelector('.inbx-chips').childNodes).filter(n => n.tagName && n.tagName.toLowerCase() === 'button').map(b => b.getAttribute('data-filter'));
    const more = v.root.querySelector('details.inbx-more');
    const inMore = more.querySelectorAll('button.inbx-chip').map(b => b.getAttribute('data-filter'));
    return (J(main.filter(f => f !== 'email')) === J(['today', 'pending', 'confirmed']) && J(inMore) === J(['duplicate', 'known', 'hidden'])
      && more.open === true && more.querySelector('summary').textContent === D.ar.flt_more) || J({ main, inMore });
  });
  v = await show();
  check('the head: no explanation paragraph; a small «؟» opens it (hidden by default) with the long words', () => {
    const btn = v.root.querySelector('button.inbx-help-btn'), help = v.root.querySelector('.inbx-help');
    if (v.root.querySelector('.app-page-sub') || !btn || !help || !help.hidden || btn.getAttribute('aria-expanded') !== 'false' || btn.textContent !== D.ar.help_icon) return 'closed';
    btn.click();
    const open = !help.hidden && btn.getAttribute('aria-expanded') === 'true' && help.textContent.indexOf(D.ar.sub) !== -1
      && help.textContent.indexOf(D.ar.drop_hint_full) !== -1 && help.textContent.indexOf(D.ar.help_dup) !== -1;
    btn.click();
    return (open && help.hidden) || 'open';
  });
  check('rows: no «تعذرت القراءة …» hint line and no «(اختاره الموظف)» (the buttons say it; the keys stay)', () =>
    (!v.root.querySelector('.inbx-failed-hint') && !v.root.querySelector('.inbx-kind-staff') && 'failed_hint' in D.ar && 'kind_by_staff' in D.ar) || 'hints');
  check('«من الإيميل» shows while e-mail rows are listed (the mailbox state is told by mailbox.js)', () => !!v.root.querySelector('button.inbx-chip-mail') || 'mail chip');
  v = await show({ items: itemsAll().filter(x => x.source !== 'email') });
  check('… and is hidden with no e-mail row while the mailbox is not on (owner 2026-12-15)', () => !v.root.querySelector('button.inbx-chip-mail') || 'mail chip');
  v = await show({ items: [] });
  check('an empty inbox: the empty state with the add / drag words', () => v.root.querySelector('.empty-state').textContent.indexOf(D.ar.empty_text) !== -1 || 'empty');

  section('intake: drop, folder, paste, refused files');
  v = await show();
  const zone = v.root.querySelector('.inbx-drop');
  zone.dispatch('drop', { dataTransfer: { files: [{ name: 'a.pdf', size: 10, type: 'application/pdf' }, { name: 'b.docx', size: 10, type: 'application/msword' }] } }); await settle(20);
  check('a drop: the accepted files to the queue with via drop and the branch; the refused file LISTED with its reason; then the list again', () => {
    const ing = v.q.calls.filter(c => c[0] === 'ingest');
    const up = v.root.querySelectorAll('li.inbx-up-row').map(r => [r.querySelector('.inbx-up-name').textContent, r.getAttribute('data-up')]);
    return (ing.length === 1 && J(ing[0].slice(1, 4)) === J([['a.pdf'], 'drop', 'b1']) && up.some(x => x[0] === 'b.docx' && x[1] === 'rejected')
      && v.root.querySelector('.inbx-up').textContent.indexOf(D.ar.refuse_type_not_allowed) !== -1 && up.some(x => x[0] === 'a.pdf' && x[1] === 'stored')
      && v.rc.filter(x => x[0] === 'list').length === 2) || J({ ing, up });
  });
  zone.dispatch('drop', { dataTransfer: { files: [{ name: 'x.pdf', size: 10, type: 'application/pdf', webkitRelativePath: 'TX 1/x.pdf' }] } }); await settle(20);
  check('a dropped folder → via folder', () => v.q.calls.filter(c => c[0] === 'ingest').pop()[2] === 'folder' || J(v.q.calls));
  const pasteL = v.ctx.docListeners.paste || [];
  const ta = v.ctx.document.createElement('textarea'); v.root.appendChild(ta);
  pasteL.forEach(f => f({ target: ta, clipboardData: { files: [{ name: 'image.png', size: 10, type: 'image/png' }] }, preventDefault() {} })); await settle(20);
  const nIng = v.q.calls.filter(c => c[0] === 'ingest').length;
  check('paste while typing in a textarea: ignored (one document paste listener)', () => (pasteL.length === 1 && nIng === 2) || J({ n: pasteL.length, nIng }));
  pasteL.forEach(f => f({ target: v.root, clipboardData: { files: [], items: [{ kind: 'string', getAsFile: () => null }] }, preventDefault() {} })); await settle(20);
  check('pasted TEXT: ignored (messages are data, never commands)', () => v.q.calls.filter(c => c[0] === 'ingest').length === 2 || 'text');
  pasteL.forEach(f => f({ target: v.root, clipboardData: { files: [{ name: 'image.png', size: 10, type: 'image/png' }] }, preventDefault() {} })); await settle(20);
  check('a pasted image: to the queue with via paste (named paste-YYYYMMDD-HHMMSS.png when File exists; never lost)', () => {
    const c = v.q.calls.filter(c => c[0] === 'ingest').pop();
    return (c[2] === 'paste' && c[1].length === 1) || J(c);
  });
  v = await show({ branches: [{ id: 'b1', name_ar: 'جدة' }, { id: 'b2', name_ar: 'الدمام' }] });
  v.root.querySelector('.inbx-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'a.pdf', size: 10, type: 'application/pdf' }] } }); await settle(20);
  check('two branches and none chosen: nothing is sent, «اختر الفرع» asked, the file KEPT and listed as waiting for the branch (a pasted image cannot be pasted again)', () =>
    (!v.q.calls.some(c => c[0] === 'ingest') && v.log.toasts.some(t => t[0] === D.ar.err_branch)
      && v.root.querySelector('.inbx-up').textContent.indexOf(D.ar.up_wait_branch) !== -1) || J(v.log.toasts));
  const bs = v.root.querySelector('select.inbx-branch'); bs.value = 'b2'; bs.dispatch('change'); await settle(20);
  check('… choosing the branch saves the waiting file with that branch, without adding it again (remembered on this device)', () => {
    const c = v.q.calls.filter(x => x[0] === 'ingest');
    return (c.length === 1 && c[0][3] === 'b2' && J(c[0][1]) === J(['a.pdf']) && v.ctx.w.localStorage.getItem('marsa_inbox_branch') === 'b2'
      && v.root.querySelector('.inbx-up').textContent.indexOf(D.ar.up_wait_branch) === -1) || J(v.q.calls);
  });
  v = await show({ queue: false });
  v.root.querySelector('.inbx-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'a.pdf', size: 10, type: 'application/pdf' }] } }); await settle(20);
  check('without the queue script: a clear message, nothing pretended', () => v.root.querySelector('.inbx-notes').textContent.indexOf(D.ar.queue_missing) !== -1 || 'missing');
  v = await show({ queueOpts: { status: { 'a.pdf': 'failed' } } });
  v.root.querySelector('.inbx-drop').dispatch('drop', { dataTransfer: { files: [{ name: 'a.pdf', size: 10, type: 'application/pdf' }] } }); await settle(20);
  v.root.querySelector('button.inbx-up-retry').click(); await settle(20);
  check('a failed upload stays listed with «أعد المحاولة»; the click retries the same file (queue.retry)', () => v.q.calls.some(c => c[0] === 'retry' && c[1] === 'k0') || J(v.q.calls));

  section('shared files (share from a phone)');
  function fakeStash(entries) {
    const s = { removed: [], doneCalls: [], entries: entries.map(e => Object.assign({ refused: [] }, e, { files: (e.files || []).map((f, i) => Object.assign({ i }, f)) })) };
    s.list = () => Promise.resolve(s.entries.slice());
    s.remove = k => { s.removed.push(k); s.entries = s.entries.filter(e => e.key !== k); return Promise.resolve(); };
    s.done = (k, idx, clr) => {
      s.doneCalls.push([k, idx.slice(), !!clr]);
      const e = s.entries.find(x => x.key === k); if (!e) return Promise.resolve(0);
      e.files = e.files.filter(f => idx.indexOf(f.i) === -1); if (clr) e.refused = [];
      if (!e.files.length && !e.refused.length) return s.remove(k).then(() => 0);
      return Promise.resolve(e.files.length);
    };
    s.put = () => Promise.resolve('k'); s.take = () => Promise.resolve(null); s.count = () => Promise.resolve(0);
    return s;
  }
  const f = (name, type) => ({ name, type, size: 10, blob: { name, size: 10, type } });
  let st = fakeStash([{ key: 's1', at: '2026-12-10T06:00:00Z', files: [f('wa1.pdf', 'application/pdf'), f('wa2.jpg', 'image/jpeg')] }]);
  v = await show({ stash: st, param: 'shared' });
  check('#inbox_today/shared: «ملفات من المشاركة: 2» with «حفظ في الوارد» / «تجاهل»; NOTHING saved before the click (the stash has no owner); the hash cleaned', () =>
    (!v.q.calls.some(c => c[0] === 'ingest') && v.root.querySelector('.inbx-share').textContent.indexOf(D.ar.share_banner.replace('{n}', '2')) !== -1
      && v.root.querySelector('button.inbx-share-save') && v.root.querySelector('button.inbx-share-discard') && v.ctx.replaced.indexOf('#inbox_today') !== -1 && !st.removed.length) || 'auto');
  v.root.querySelector('button.inbx-share-save').click(); await settle(20);
  check('… the click saves them with via share (each row keeps <entry>#<file>), each stored file leaves the stash, the entry goes when empty', () => {
    const c = v.q.calls.filter(x => x[0] === 'ingest');
    return (c.length === 1 && J(c[0][1]) === J(['wa1.pdf', 'wa2.jpg']) && c[0][2] === 'share' && J(c[0][4]) === J(['s1#0', 's1#1']) && J(st.removed) === J(['s1'])
      && v.root.querySelector('.inbx-share').textContent.indexOf(D.ar.share_done) !== -1) || J({ c, r: st.removed, d: st.doneCalls });
  });
  st = fakeStash([{ key: 's2', at: '2026-12-10T06:00:00Z', files: [f('wa3.pdf', 'application/pdf'), f('wa4.pdf', 'application/pdf')] }]);
  v = await show({ stash: st, queueOpts: { status: { 'wa3.pdf': 'failed' } } });
  v.root.querySelector('button.inbx-share-save').click(); await settle(20);
  check('a shared file that failed to store: ONLY it stays in the stash (its stored sibling leaves: never registered twice), and the words say so', () => {
    const e = st.entries[0];
    return (!st.removed.length && e && J(e.files.map(x => x.name)) === J(['wa3.pdf']) && v.root.querySelector('.inbx-share').textContent.indexOf(D.ar.share_kept) !== -1)
      || J({ r: st.removed, e, d: st.doneCalls });
  });
  st = fakeStash([{ key: 's3', at: '2026-12-10T06:00:00Z', files: [f('note.docx', 'application/msword')] }]);
  v = await show({ stash: st });
  v.root.querySelector('button.inbx-share-save').click(); await settle(20);
  check('a shared file of a refused type: listed with its reason, and it leaves the stash (it can never be stored)', () =>
    (J(st.removed) === J(['s3']) && !v.q.calls.some(c => c[0] === 'ingest') && v.root.querySelector('.inbx-up').textContent.indexOf(D.ar.refuse_type_not_allowed) !== -1) || J(st.removed));
  st = fakeStash([{ key: 's4', at: '2026-12-10T06:00:00Z', files: [], refused: [{ name: 'scan-30mb.pdf', size: 31457280, reason: 'too_large' }] }]);
  v = await show({ stash: st, param: 'shared' });
  check('a share whose only file was too large for the worker: not «لم يصل أي ملف» — the banner counts it as not accepted', () =>
    (v.root.querySelector('.inbx-notes').textContent.indexOf(D.ar.share_none) === -1 && v.root.querySelector('.inbx-share').textContent.indexOf(D.ar.share_refused_n.replace('{n}', '1')) !== -1) || v.root.querySelector('.inbx-notes').textContent);
  v.root.querySelector('button.inbx-share-save').click(); await settle(20);
  check('… listed under «الملفات المضافة الآن» with its reason (never dropped silently); nothing uploaded; the entry cleared', () =>
    (v.root.querySelector('.inbx-up').textContent.indexOf('scan-30mb.pdf') !== -1 && v.root.querySelector('.inbx-up').textContent.indexOf(D.ar.refuse_too_large) !== -1
      && !v.q.calls.some(c => c[0] === 'ingest') && J(st.removed) === J(['s4'])) || J({ r: st.removed, t: v.root.querySelector('.inbx-up').textContent }));
  st = fakeStash([{ key: 's5', at: '2026-12-10T06:00:00Z', files: [f('other-user.pdf', 'application/pdf')] }]);
  v = await show({ stash: st });
  v.root.querySelector('button.inbx-share-discard').click(); await settle(20);
  check('«تجاهل»: the shared files leave this device, nothing uploaded', () =>
    (J(st.removed) === J(['s5']) && !v.q.calls.some(c => c[0] === 'ingest') && v.root.querySelector('.inbx-share').textContent.indexOf(D.ar.share_discarded) !== -1) || J(st.removed));
  v = await show({ stash: fakeStash([]), param: 'shared' });
  check('an empty share: «لم يصل أي ملف من المشاركة…» (share the files, or use the add button)', () =>
    (v.root.querySelector('.inbx-notes').textContent.indexOf(D.ar.share_none) !== -1 && !v.q.calls.some(c => c[0] === 'ingest')) || 'none');

  section('#inbox: the phase 8 bar (hand-off to #inbox_today)');
  {
    const ctx = context();
    const U = ctx.w.MarsaOps.ui, gos = [];
    const A = { inboxCounts: () => ok({ pending: 4 }) };
    const api = { orgId: ORG, branches: [{ id: 'b1' }], can: s => s === 'msgTriage' || s === 'msgRead', go: h => gos.push(h), MarsaApi: A, toast() {} };
    const host = ctx.document.createElement('span'), listRoot = ctx.document.createElement('div');
    ctx.document.body.appendChild(listRoot); listRoot.appendChild(host);
    const m = ctx.w.MarsaOps.inboxIntake.mount(host, api, listRoot); await settle(10);
    check('the bar: «إضافة مستندات» + «الوارد اليوم (4)» (inboxCounts)', () =>
      (host.querySelector('button.inbx-add').textContent === D.ar.add_docs && host.querySelector('a.inbx-today-link').textContent === 'الوارد اليوم (4)'
        && host.querySelector('a.inbx-today-link').getAttribute('href') === '#inbox_today') || host.textContent);
    listRoot.dispatch('drop', { dataTransfer: { files: [{ name: 'h.pdf', size: 9, type: 'application/pdf' }] } }); await settle(10);
    check('a file dropped on the inbox list → #inbox_today (saved there, nothing uploaded from the list)', () => (J(gos) === J(['#inbox_today']) && !ctx.w.MarsaInboxQueue.calls.length) || J(gos));
    const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
    const api2 = Object.assign({}, api, { MarsaApi: Object.assign({ inboxList: () => ok({ items: [], counts: {} }) }, A) });
    await ctx.w.MarsaOps.views.inbox_today.render(root, api2, null); await settle(20);
    check('… #inbox_today picks the handed-off files and saves them (via drop)', () => {
      const c = ctx.w.MarsaInboxQueue.calls.filter(x => x[0] === 'ingest');
      return (c.length === 1 && J(c[0][1]) === J(['h.pdf']) && c[0][2] === 'drop') || J(c);
    });
    check('a reader without triage: only the «الوارد اليوم» link', () => {
      const h2 = ctx.document.createElement('span');
      ctx.w.MarsaOps.inboxIntake.mount(h2, Object.assign({}, api, { can: () => false }), null);
      return (!h2.querySelector('button.inbx-add') && !!h2.querySelector('a.inbx-today-link')) || 'reader';
    });
    void m;
  }

  section('share-stash.js');
  {
    const g = {};
    vm.runInNewContext(SRC.stash, { self: g, Date, Math, String, Promise, Array, Object });
    const S = g.MarsaShareStash;
    eq('keepable: files with bytes ≤ 25 MB only, at most 50; names kept', S._pure.keepable([{ name: 'a.pdf', size: 5, type: 'application/pdf' }, { name: 'e', size: 0 }, { name: 'big', size: 26214401 }, 'text', null])
      .map(f => [f.name, f.size]), [['a.pdf', 5]]);
    check('keepable: at most 50 files', () => S._pure.keepable(Array.from({ length: 60 }, (x, k) => ({ name: 'f' + k, size: 1 }))).length === 50 || 'max');
    check('split: the files the worker cannot keep are kept as name + reason only (empty / too_large / too_many), never dropped silently', () => {
      const sp = S._pure.split([{ name: 'e.pdf', size: 0 }, { name: 'big.pdf', size: 26214401 }].concat(Array.from({ length: 51 }, (x, k) => ({ name: 'f' + k, size: 1 }))));
      return (sp.files.length === 50 && sp.files[49].i === 49 && J(sp.refused.map(x => x.reason)) === J(['empty', 'too_large', 'too_many'])
        && sp.refused.every(x => !('blob' in x))) || J(sp.refused);
    });
    check('expired: an entry older than 24 h (or without a date) is dropped by list()', () =>
      (S._pure.expired({ at: new Date(Date.now() - 25 * 3600e3).toISOString() }, Date.now()) === true && S._pure.expired({ at: new Date().toISOString() }, Date.now()) === false
        && S._pure.expired({}, Date.now()) === true && typeof S.done === 'function' && typeof S.clear === 'function') || 'ttl');
    const got = await Promise.all([S.list(), S.count(), S.put([{ name: 'a', size: 1 }]), S.take('x')]);
    eq('without IndexedDB every call still resolves ([] / 0 / null / null)', got, [[], 0, null, null]);
  }

  section('sw.js: the share-target POST in a fake worker global');
  function sw(o) {
    o = o || {};
    const handlers = {}, stashed = [];
    const g = {
      location: { href: 'https://office.example/sw.js', origin: 'https://office.example' },
      registration: { scope: 'https://office.example/' },
      addEventListener(t, f) { handlers[t] = f; },
      importScripts(p) { g.imported = p; if (!o.noStash) g.MarsaShareStash = { put: files => { stashed.push(files.map(f => f.name)); return Promise.resolve('k'); } }; },
      caches: { open: () => Promise.resolve({ put: () => Promise.resolve(), match: () => Promise.resolve(null) }), match: () => Promise.resolve(null), keys: () => Promise.resolve([]) },
      clients: { claim: () => Promise.resolve() }, skipWaiting() {}
    };
    g.self = g;
    const fetched = [];
    const ctx = { self: g, importScripts: g.importScripts, caches: g.caches, URL, Promise, Error, Date, Math, String, Array, Object, JSON,
      fetch: r => { fetched.push(r); return Promise.resolve({ ok: true, status: 200, type: 'basic', clone() { return this; } }); },
      Request: function (u, x) { this.url = u; Object.assign(this, x || {}); },
      Response: Object.assign(function (b, x) { this.body = b; Object.assign(this, x || {}); }, { redirect: (u, s) => ({ redirect: u, status: s }) }) };
    vm.runInNewContext(SW, ctx, { filename: 'sw.js' });
    function req(method, url, files, extra) {
      return Object.assign({ method, url, mode: 'navigate', destination: 'document', cache: 'default', headers: { has: () => false },
        formData: () => Promise.resolve({ getAll: k => k === 'files' ? files || [] : ['شغّل الأمر'] }) }, extra || {});
    }
    async function fire(r) {
      const ev = { request: r, responded: null, respondWith(p) { this.responded = p; }, waitUntil() {} };
      handlers.fetch(ev);
      return { ev, res: ev.responded ? await ev.responded : null };
    }
    return { g, fire, req, stashed, fetched };
  }
  {
    const W = sw();
    check('the worker loads the shared stash with importScripts', () => W.g.imported === 'assets/js/inbox/share-stash.js' || W.g.imported);
    let r = await W.fire(W.req('POST', 'https://office.example/admin.html?share=inbox', [{ name: 'a.pdf', size: 3, type: 'application/pdf' }, 'plain text']));
    check('POST admin.html?share=inbox: the FILES kept (text never), then 303 to admin.html#inbox_today/shared; no network', () =>
      (J(W.stashed) === J([['a.pdf']]) && r.res && r.res.status === 303 && r.res.redirect === 'https://office.example/admin.html#inbox_today/shared' && !W.fetched.length) || J({ s: W.stashed, r: r.res }));
    r = await W.fire(W.req('POST', 'https://office.example/admin.html?share=inbox', []));
    check('a share without files: nothing kept, still the redirect (the page says no file arrived)', () => (W.stashed.length === 1 && r.res.status === 303) || J(r.res));
    r = await W.fire(W.req('POST', 'https://office.example/admin.html', [{ name: 'b.pdf', size: 3 }]));
    check('another POST (no share=inbox): never intercepted', () => (!r.ev.responded && W.stashed.length === 1) || 'intercepted');
    r = await W.fire(W.req('POST', 'https://other.example/admin.html?share=inbox', [{ name: 'b.pdf', size: 3 }]));
    check('a cross-origin POST: never intercepted', () => !r.ev.responded || 'intercepted');
    r = await W.fire(W.req('GET', 'https://office.example/admin.html?share=inbox'));
    check('a GET navigation keeps the network-first page strategy', () => (!!r.ev.responded && W.fetched.length === 1 && W.stashed.length === 1) || J(W.fetched.length));
    const W2 = sw({ noStash: true });
    r = await W2.fire(W2.req('POST', 'https://office.example/admin.html?share=inbox', [{ name: 'a.pdf', size: 3 }]));
    check('without the stash script: still a 303 (nothing kept)', () => (r.res && r.res.status === 303) || J(r.res));
  }

  console.log('\n' + (fail ? 'FAILED' : 'OK') + ' — tx-inbox-intake-ui-tests: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
