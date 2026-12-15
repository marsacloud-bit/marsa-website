#!/usr/bin/env node
/*
  Marsa — «إيميل المعاملات» (20261222000100), screens: the e-mail rows of «الوارد اليوم» (assets/js/inbox/today.js), the
  held mail / files not added / mailbox card (assets/js/inbox/mailbox.js), i18n (assets/i18n/inbx.js mail_*), CSS, the menu
  badge (app-shell.js), admin.html and sw.js (VERSION + precache).
  Covers: the e-mail badge and «أُضيف بواسطة: إيميل المعاملات»; sender / subject / time (LTR mono) as text only (a subject
  with <img onerror> stays text); «لم يُتحقق من هوية المرسل» unless dmarc is pass; the chip «من الإيميل» (source 'email');
  the held list with «استلام» / «تجاهل» for triage and «استلام دائمًا من هذا المرسل» only for admins; the files not added
  with their reason words; NO password field anywhere; «إيقاف الاستلام فورًا» for triage (a reason required) and «تشغيل
  الاستلام» for admins only; the error codes in plain words; the settings payload (only changed fields) and the senders.
  Pure Node, no database, no network (vm + window shim + supabase/tests/lib/fake-dom.js; the real MarsaOps.ui kit; a fake
  MarsaApi following the interface contract: txMailBoxGet / txMailBoxSave / txMailSetEnabled / txMailSenderSave /
  txMailSenderHide / txMailList / txMailRelease / txMailIgnore). Synthetic data only (example.com, «تجريبي — »).

  usage:  node supabase/tests/tx-email-intake-ui-tests.js [/path/to/marsa-website] [--quiet]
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
const exists = f => fs.existsSync(path.join(ROOT, f));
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

const F = {
  today: 'assets/js/inbox/today.js', mailbox: 'assets/js/inbox/mailbox.js', intake: 'assets/js/inbox/intake.js', dict: 'assets/i18n/inbx.js',
  alerts: 'assets/js/ops/alerts.js', opsDict: 'assets/i18n/ops.js', shell: 'assets/js/app-shell.js', supa: 'assets/js/supa.js'
};
const SRC = {}; Object.keys(F).forEach(k => { SRC[k] = rd(F[k]); });
const ADMIN_HTML = rd('admin.html'), SW = rd('sw.js'), CSS = rd('assets/css/pages/inbox-today.css');
const MIG = 'supabase/migrations/20261222000100_tx_email_intake.sql';
const D = (() => { let got = null; const w = { MarsaI18n: { register(ns, d) { if (ns === 'inbx') got = d; } } }; vm.runInNewContext(SRC.dict, { window: w }); return got; })();
// the supa.js wrapper names of the interface contract (job A); no wrapper for a service RPC
const CONTRACT = ['txMailBoxGet', 'txMailBoxSave', 'txMailSetEnabled', 'txMailSenderSave', 'txMailSenderHide', 'txMailList', 'txMailRelease', 'txMailIgnore'];
const EDGE_CODES = ['ok', 'off', 'busy', 'none', 'forbidden', 'not_configured', 'unauthorized', 'imap_tls', 'imap_login', 'imap_timeout', 'imap_command_forbidden',
  'fetch_timeout', 'upload_failed', 'magic_mismatch', 'gone', 'budget'];
const SKIPS = ['type', 'size', 'inline', 'small_image', 'tnef', 'too_many', 'empty', 'magic_mismatch', 'depth', 'daily_cap'];

/* ------------------------------------------------------------ static */
section('static: ES5, text only, wiring, i18n, CSS, PWA');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
check(F.mailbox + ': an IIFE in strict mode, ES5 only; compiles', () => {
  const s = strip(SRC.mailbox);
  new vm.Script(SRC.mailbox, { filename: F.mailbox });
  return (/^\(function \(\) \{\s*'use strict';/m.test(SRC.mailbox.replace(/^\/\*[\s\S]*?\*\/\s*/, '')) && !/=>/.test(s) && !/\b(let|const|class)\s/.test(s) && !/`/.test(s)) || 'es5';
});
['mailbox', 'today'].forEach(k => {
  check(F[k] + ': never innerHTML / outerHTML / insertAdjacentHTML / document.write; no Arabic outside comments', () =>
    (!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC[k]) && !/[\u0600-\u06FF]/.test(strip(SRC[k]))) || (strip(SRC[k]).match(/.{0,30}[\u0600-\u06FF].{0,30}/) || ['html'])[0]);
});
check('mailbox.js / today.js: no password field, no direct table / rpc / storage access, no mail sending', () =>
  (!/password/i.test(strip(SRC.mailbox)) && !/type: 'password'/.test(SRC.today) && !/\.from\(|\brpc\(|\.storage\b|smtp|sendMail/i.test(strip(SRC.mailbox))) || 'direct');
check('every changed file compiles (today, i18n, app-shell, sw)', () => { ['today', 'dict', 'shell'].forEach(k => new vm.Script(SRC[k], { filename: F[k] })); new vm.Script(SW); return true; });
check('admin.html: inbox/mailbox.js once, after inbox/today.js and before admin.js', () => {
  const i = s => ADMIN_HTML.indexOf(s);
  return (ADMIN_HTML.split('assets/js/inbox/mailbox.js').length === 2 && i('assets/js/inbox/today.js') > 0
    && i('assets/js/inbox/mailbox.js') > i('assets/js/inbox/today.js') && i('assets/js/inbox/mailbox.js') < i('assets/js/admin.js')) || 'order';
});
check('sw.js: VERSION changed (2026-12-10.2 or newer, above phase 8 2026-12-10.1), the «إيميل المعاملات» note kept (later notes go first), phase 8 kept; inbox/mailbox.js precached', () => {
  const m = SW.match(/var VERSION = '([^']+)';\s+\/\/ (.*)$/m) || [];
  return ((m[1] || '').localeCompare('2026-12-10.2', undefined, { numeric: true }) >= 0 && m[1] !== '2026-12-10.1'
    && /owner: new transaction flow, phase 9 — «إيميل المعاملات»/.test(m[2] || '') && /owner: new transaction flow, phase 8 — the manual intake/.test(SW)
    && /'assets\/js\/inbox\/today\.js', 'assets\/js\/inbox\/mailbox\.js'/.test(SW)) || J(m[1]);
});
check('i18n inbx: ar and en have the same keys; no Hindi digits; the platform name is never written', () => {
  const a = Object.keys(D.ar).sort(), e = Object.keys(D.en).sort();
  const vals = a.map(k => D.ar[k]).concat(e.map(k => D.en[k]));
  return (J(a) === J(e) && !vals.some(v => /[\u0660-\u0669\u06F0-\u06F9]/.test(v)) && !vals.some(v => /مرسى|مرساة|MARSA/i.test(v))) || J({ onlyAr: a.filter(k => !(k in D.en)), onlyEn: e.filter(k => !(k in D.ar)) });
});
check('i18n inbx: every literal key mailbox.js and the e-mail parts of today.js use exists (ar + en)', () => {
  const keys = s => [...new Set((s.match(/\bT\('([A-Za-z0-9_]+)'/g) || []).map(x => x.slice(3, -1)))].filter(k => !/_$/.test(k));
  const used = keys(SRC.mailbox).concat(keys(SRC.today).filter(k => /^mail_/.test(k)));
  const miss = used.filter(k => !(k in D.ar) || !(k in D.en));
  return (!miss.length && used.length > 50) || J(miss);
});
check('i18n inbx: the label families (policies + hints, rules, skip reasons, message states, every edge code, the MRS codes of the contract)', () => {
  const need = ['mail_code_unknown'];
  ['hold_unknown', 'accept_all', 'allowlist_only'].forEach(p => { need.push('mail_policy_' + p, 'mail_policy_' + p + '_hint'); });
  ['allow', 'deny'].forEach(r => need.push('mail_rule_' + r));
  ['address', 'domain'].forEach(r => need.push('mail_kind_' + r));
  SKIPS.forEach(c => need.push('mail_skip_' + c));
  ['held', 'accepted', 'denied', 'released', 'ignored', 'done', 'no_files', 'failed'].forEach(c => need.push('mail_state_' + c));
  EDGE_CODES.forEach(c => need.push('mail_code_' + c));
  ['MRS_TXMAIL_FORBIDDEN', 'MRS_TXMAIL_ADDRESS_TAKEN', 'MRS_TXMAIL_STATE', 'MRS_TXMAIL_NOT_CONFIGURED', 'MRS_INVALID'].forEach(c => need.push('mail_err_' + c));
  need.push('via_mailbox');
  const miss = need.filter(k => !(k in D.ar) || !(k in D.en));
  return !miss.length || J(miss);
});
check('i18n inbx: when the migration exists, every tx_mail_skip / tx_mail_msg_state / tx_mail_policy / tx_mail_rule code it seeds has a word', () => {
  if (!exists(MIG)) { if (!QUIET) console.log('       (migration not in the tree yet: skipped)'); return true; }
  const mig = rd(MIG), miss = [];
  [['tx_mail_skip', 'mail_skip_'], ['tx_mail_msg_state', 'mail_state_'], ['tx_mail_policy', 'mail_policy_'], ['tx_mail_rule', 'mail_rule_'], ['tx_mail_rule_kind', 'mail_kind_']].forEach(([dom, pre]) => {
    (mig.match(new RegExp("\\('" + dom + "',\\s*'([a-z_]+)'", 'g')) || []).forEach(x => { const c = x.replace(/^.*'([a-z_]+)'$/, '$1'); if (!(pre + c in D.ar)) miss.push(pre + c); });
  });
  return !miss.length || J(miss);
});
check('i18n inbx: the owner\'s words («إيميل المعاملات», «من الإيميل», «مرسل غير موثّق» (owner 2026-12-15), «تشغيل الاستلام», «إيقاف الاستلام فورًا», the fixed note, the hold_unknown explanation)', () =>
  (D.ar.mail_badge === 'إيميل المعاملات' && D.ar.mail_chip === 'من الإيميل' && D.ar.mail_unverified === 'مرسل غير موثّق' && D.ar.mail_start === 'تشغيل الاستلام'
    && D.ar.mail_stop === 'إيقاف الاستلام فورًا' && D.ar.mail_note === 'لا يُرسل أي بريد من النظام. كلمة مرور البريد يضبطها الدعم الفني، ولا تظهر هنا.'
    && D.ar.mail_policy_hold_unknown_hint === 'المرسل غير المعروف يُحجز حتى تسمح به' && D.ar.mail_release === 'استلام' && D.ar.mail_ignore === 'تجاهل'
    && D.ar.mail_err_MRS_TXMAIL_FORBIDDEN === 'هذا العنوان لا يمكن ربطه (بريد مشترك أو مستخدم في مكان آخر)') || 'words');
check('MarsaApi calls of mailbox.js are the contract wrappers only (no service RPC); once supa.js has them, each is defined and exported', () => {
  const names = [...new Set((SRC.mailbox.match(/call\(api, '([A-Za-z]+)'/g) || []).map(x => x.replace(/^call\(api, '/, '').replace(/'$/, '')))];
  const outside = names.filter(n => CONTRACT.indexOf(n) === -1);
  if (outside.length || names.length !== CONTRACT.length) return J({ outside, names });
  if (!/function txMail[A-Z]/.test(SRC.supa)) { if (!QUIET) console.log('       (supa.js wrappers not in the tree yet: names checked against the contract only)'); return true; }
  const miss = names.filter(n => !new RegExp('function ' + n + '\\(').test(SRC.supa) || !new RegExp('\\b' + n + ': ' + n + '\\b').test(SRC.supa));
  const service = /txMail(RunOpen|RecordMessage|BeginFile|FinishFile|PartFail|Close|CronOk)\b/.test(SRC.supa);
  return (!miss.length && !service) || J({ miss, service });
});
check('app-shell.js: the inbox_today badge adds the held mail only for the roles that can clear it (msgTriage)', () =>
  /if \(!canAny\(R\.msgTriage\)\) \{ setBadge\('inbox_today', n, org\); return n; \}\s*return call\(function \(\) \{ return api\.txMailBoxGet/.test(SRC.shell) || 'gate');
check('app-shell.js: the inbox_today badge adds txMailBoxGet().today.held (a failure leaves the count alone); the msg items untouched', () =>
  (/api\.txMailBoxGet\(\{ orgId: org \}\)/.test(SRC.shell) && /m\.data\.today \? \+m\.data\.today\.held/.test(SRC.shell) && /if \(!isNaN\(h\) && h > 0\) n \+= h;/.test(SRC.shell)
    && /setBadge\('inbox_today', n, org\)/.test(SRC.shell) && /api\.inboxCounts\(org\)/.test(SRC.shell)
    && /\{ id: 'inbox_today', key: 'inbx\.nav_today', href: 'admin\.html#inbox_today', icon: 'inbox', allow: R\.msgRead, badge: 'inbox_today' \}/.test(SRC.shell)) || 'shell');
check('inbox-today.css: the mail styles are scoped under .inbx-view; no navy; no fixed 4-digit widths', () =>
  (/\.inbx-view \.inbx-mail-card/.test(CSS) && /\.inbx-view \.inbx-mail-unverified/.test(CSS)
    && CSS.split('\n').filter(l => /^\s*\.inbx-mail/.test(l)).length === 0 && !/navy|#1e3a8a|#0b1f44/i.test(CSS) && !/min-width: \d{4}px|[^-]width: \d{4}px/.test(CSS)) || 'css');
check('today.js: the reading queue is not told to skip e-mail rows (inbox-queue.js has no source filter; inbox_claim neither)', () => {
  const q = rd('assets/js/inbox/inbox-queue.js');
  return (!/source\s*[!=]==?\s*'email'|'email'/.test(q)) || 'queue';
});

/* ------------------------------------------------------------ context */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }, brand() { return 'Marsa'; }, brandSlug() { return 'test'; }
};
function makeStorage() { const m = {}; return { getItem(k) { return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; }, setItem(k, v) { m[k] = String(v); }, removeItem(k) { delete m[k]; } }; }
const ok = d => Promise.resolve({ data: d, error: null });
const err = (code) => Promise.resolve({ data: null, error: { code, message: code } });
function context(o) {
  o = o || {};
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  document.contains = () => true; document.activeElement = null;
  document.addEventListener = () => {}; document.removeEventListener = () => {};
  const events = [];
  const w = { MarsaI18n: I18N, document, localStorage: makeStorage(), sessionStorage: makeStorage(), open: () => null, confirm: () => true,
    addEventListener() {}, removeEventListener() {}, dispatchEvent(e) { events.push(e && e.type); }, innerWidth: 1366, innerHeight: 900, MARSA_CONFIG: {},
    history: { replaceState() {} } };
  w.window = w;
  const c = { window: w, document, location: { hash: '' }, history: w.history,
    Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
    encodeURIComponent, decodeURIComponent, Error, Uint8Array, ArrayBuffer, Blob, CustomEvent: function (t) { this.type = t; }, console };
  vm.createContext(c);
  ['opsDict', 'dict', 'alerts', 'intake'].forEach(k => vm.runInContext(SRC[k], c, { filename: F[k] }));
  w.MarsaInboxQueue = { ingest: () => Promise.resolve({ rows: [] }), run: () => new Promise(() => {}), stop: () => Promise.resolve(), isRunning: () => false, retry: () => Promise.resolve(null) };
  vm.runInContext(SRC.today, c, { filename: F.today });
  if (o.mailbox !== false) vm.runInContext(SRC.mailbox, c, { filename: F.mailbox });
  return { document, w, c, events };
}
const base = context();
const P = base.w.MarsaOps.views.inbox_today._pure;
const MP = base.w.MarsaOps.inboxMailbox._pure;

const ORG = 'eeeeeeee-0000-4000-8000-000000000001';
const I = n => 'aaaaaaaa-0000-4000-8000-00000000000' + n;
const M = n => 'cccccccc-0000-4000-8000-00000000000' + n;
const EVIL = '<img src=x onerror=alert(1)> فاتورة تجريبية';
function item(o) {
  return Object.assign({ id: I(1), org_id: ORG, branch_id: 'b1', source: 'manual', via: 'drop', name: 'BL.pdf', mime: 'application/pdf', size_bytes: 1000,
    storage_path: ORG + '/inbox/' + I(1) + '/BL.pdf', stored: true, state: 'ready', display: 'reading', kind: null, kind_source: null, numbers: {}, suggestion: null,
    version: '1765300000000001', created_by_name: 'تجريبي — موظف', created_at: '2026-12-10T06:00:00Z', meta: {} }, o || {});
}
function items() {
  return [
    item({ id: I(1), name: 'mail-bl.pdf', source: 'email', via: 'mailbox', created_by_name: null,
      meta: { mail: { from: 'agent@example.com', subject: EVIL, received_at: '2026-12-10T06:05:00Z', message_key: 'mid:abc', dmarc: 'none', sender: 'rule', mailbox: 'tx@example.com' } } }),
    item({ id: I(2), name: 'mail-inv.pdf', source: 'email', via: 'mailbox', created_by_name: null,
      meta: { mail: { from: 'client@example.com', subject: 'فاتورة — تجريبي', received_at: '2026-12-10T07:00:00Z', message_key: 'mid:def', dmarc: 'pass', sender: 'client' } } }),
    item({ id: I(3), name: 'manual.pdf' }),
    item({ id: I(4), name: 'fwd.pdf', source: 'email', via: 'forward', created_by_name: null, meta: {} })
  ];
}
function box(o) {
  return Object.assign({ id: 'box1', address: 'tx@example.com', branch_id: 'b1', branch_name: 'تجريبي — جدة', enabled: true, policy: 'hold_unknown', daily_cap: 300,
    last_poll_at: '2026-12-10T06:30:00Z', last_ok_at: '2026-12-10T06:30:00Z', last_error: null, connected: true }, o || {});
}
function held() {
  return [{ id: M(1), from: 'unknown@example.org', subject: EVIL, received_at: '2026-12-10T05:00:00Z', state: 'held', dmarc: 'none', sender_basis: 'none',
    parts: [{ name: 'a.pdf', mime: 'application/pdf', size: 1000, state: 'pending', skip_reason: null }, { name: 'b.jpg', mime: 'image/jpeg', size: 90000, state: 'pending', skip_reason: null }] }];
}
function problems() {
  return [{ id: M(2), from: 'agent@example.com', subject: 'تجريبي', received_at: '2026-12-10T05:30:00Z', state: 'done', dmarc: 'pass', sender_basis: 'rule',
    parts: [{ name: 'logo.png', mime: 'image/png', size: 2000, state: 'skipped', skip_reason: 'inline' },
      { name: 'winmail.dat', mime: 'application/ms-tnef', size: 4000, state: 'skipped', skip_reason: 'tnef' },
      { name: 'scan.pdf', mime: 'application/pdf', size: 9000, state: 'failed', skip_reason: null },
      { name: 'ok.pdf', mime: 'application/pdf', size: 9000, state: 'stored', skip_reason: null }] }];
}

/* ------------------------------------------------------------ pure */
section('pure: today.js + mailbox.js');
eq('sourceWord: a mailbox row without a person → «أُضيف بواسطة: إيميل المعاملات»; a forwarded e-mail stays «إيميل»; manual unchanged',
  [P.sourceWord({ source: 'email', via: 'mailbox', created_by_name: null }), P.sourceWord({ source: 'email', via: 'forward' }), P.sourceWord({ source: 'manual', created_by_name: 'أحمد' })],
  ['أُضيف بواسطة: إيميل المعاملات', D.ar.src_email, 'يدوي — أحمد']);
eq('mailWhen: Asia/Riyadh DD/MM/YYYY HH:MM, digits 0-9; bad / empty → ""', [P.mailWhen('2026-12-10T06:05:00Z'), P.mailWhen('2026-12-09T22:30:00Z'), P.mailWhen('x'), P.mailWhen(null)],
  ['10/12/2026 09:05', '10/12/2026 01:30', '', '']);
eq('mailOf: meta.mail of an e-mail row only', [!!P.mailOf(items()[0]), P.mailOf(items()[2]), P.mailOf(items()[3])], [true, null, null]);
eq('errorWord: the owner\'s words per code; unknown → «خطأ (code)»', ['not_configured', 'imap_login', 'imap_tls', 'imap_timeout', 'off', 'zzz'].map(MP.errorWord),
  ['كلمة مرور البريد لم تُضبط بعد — أبلغ الدعم الفني', 'اسم الدخول أو كلمة المرور غير صحيحة', 'تعذر الاتصال بخادم البريد', 'تعذر الاتصال بخادم البريد', 'الاستلام متوقف', 'خطأ (zzz)']);
eq('codeWord: the i18n word, else the server label, else the code', [MP.codeWord(null, 'skip', 'tx_mail_skip', 'tnef'), MP.codeWord({ label: () => 'من الخادم' }, 'skip', 'tx_mail_skip', 'new_code'), MP.codeWord(null, 'skip', 'tx_mail_skip', 'new_code')],
  [D.ar.mail_skip_tnef, 'من الخادم', 'new_code']);
eq('typeWord / typesLine: PDF, image, spreadsheet, other (each type once)', [MP.typeWord('application/pdf'), MP.typeWord('image/heic'), MP.typeWord('text/csv'), MP.typeWord('application/zip'),
  MP.typesLine([{ mime: 'application/pdf' }, { mime: 'application/pdf' }, { mime: 'image/png' }])], ['PDF', 'صورة', 'جدول', 'ملف آخر', 'PDF، صورة']);
eq('senderOf: address / @domain (lowercased, @ dropped) / junk → null', [MP.senderOf(' Agent@Example.COM '), MP.senderOf('@Example.com'), MP.senderOf('example'), MP.senderOf('@x'), MP.senderOf('')],
  [{ kind: 'address', value: 'agent@example.com' }, { kind: 'domain', value: 'example.com' }, null, null, null]);
eq('savePayload: only the changed fields; an unchanged address is never sent', [
  MP.savePayload(box(), { address: 'TX@example.com', branch_id: 'b1', policy: 'hold_unknown', daily_cap: '300' }),
  MP.savePayload(box({ enabled: false }), { address: 'new@example.com', branch_id: 'b2', policy: 'accept_all', daily_cap: '50' }),
  MP.savePayload(null, { address: 'tx@example.com', branch_id: 'b1', policy: 'hold_unknown', daily_cap: '300' })],
  [{}, { address: 'new@example.com', branch_id: 'b2', policy: 'accept_all', daily_cap: 50 }, { address: 'tx@example.com', branch_id: 'b1' }]);
eq('noPoll: on + no check for > 15 min (from the last poll, else from enabled_at) → warn; off / fresh / no reference → no', [
  MP.noPoll(box({ last_poll_at: '2026-12-10T06:00:00Z' }), Date.parse('2026-12-10T06:16:00Z')),
  MP.noPoll(box({ last_poll_at: '2026-12-10T06:00:00Z' }), Date.parse('2026-12-10T06:10:00Z')),
  MP.noPoll(box({ last_poll_at: null, connected: false, enabled_at: '2026-12-10T06:00:00Z' }), Date.parse('2026-12-10T06:20:00Z')),
  MP.noPoll(box({ enabled: false, last_poll_at: '2026-12-01T06:00:00Z' }), Date.parse('2026-12-10T06:20:00Z')),
  MP.noPoll(box({ last_poll_at: null, connected: false }), Date.parse('2026-12-10T06:20:00Z'))], [true, false, true, false, false]);
eq('heldErr: MRS_TXMAIL_STATE → «handled by a colleague» (or «blocked sender» when the detail says denied) + reload; never the address wording', [
  MP.heldErr(null, { code: 'MRS_TXMAIL_STATE', field: 'held' }), MP.heldErr(null, { code: 'MRS_TXMAIL_STATE', raw: { details: 'denied' } })],
  [{ text: D.ar.mail_err_msg_state, reload: true }, { text: D.ar.mail_err_msg_denied, reload: true }]);
eq('badCap: 1..2000 whole numbers only', ['1', '2000', '0', '2001', '3.5', 'x'].map(MP.badCap), [false, false, true, true, true, true]);

/* ------------------------------------------------------------ render */
async function show(o) {
  o = o || {};
  const ctx = context({ mailbox: o.mailbox });
  const rc = [], log = { toasts: [] };
  const st = { box: o.box === undefined ? box() : o.box, can_admin: !!o.admin };
  const shape = () => ({ box: st.box, today: { received: 5, stored: 3, held: held().length, skipped: 2, failed: 1 }, senders: o.senders || [], can_admin: st.can_admin });
  const A = Object.assign({
    inboxList: (org, f) => { rc.push(['list', org, JSON.parse(J(f))]); return ok({ items: o.items || items(), counts: { pending: 4 }, day: '2026-12-10' }); },
    inboxCounts: () => ok({ pending: 4 }),
    txMailBoxGet: a => { rc.push(['txMailBoxGet', JSON.parse(J(a))]); return o.boxErr ? err(o.boxErr) : ok(shape()); },
    txMailList: a => { rc.push(['txMailList', JSON.parse(J(a))]); return ok(a.state === 'held' ? (o.held || held()) : (o.problems || problems())); },
    txMailRelease: a => { rc.push(['txMailRelease', JSON.parse(J(a))]); return ok({ ok: true, state: 'released' }); },
    txMailIgnore: a => { rc.push(['txMailIgnore', JSON.parse(J(a))]); return ok({ ok: true, state: 'ignored' }); },
    txMailSetEnabled: a => { rc.push(['txMailSetEnabled', JSON.parse(J(a))]); st.box = Object.assign({}, st.box, { enabled: !!a.on }); return ok(shape()); },
    txMailBoxSave: a => { rc.push(['txMailBoxSave', JSON.parse(J(a))]); return o.saveErr ? err(o.saveErr) : ok(shape()); },
    txMailSenderSave: a => { rc.push(['txMailSenderSave', JSON.parse(J(a))]); return ok({ id: 's9' }); },
    txMailSenderHide: a => { rc.push(['txMailSenderHide', JSON.parse(J(a))]); return ok({ ok: true }); }
  }, o.A || {});
  const roles = o.roles || ['clearance_staff'];
  const TRIAGE = ['clearance_staff', 'transport_staff', 'accountant', 'accounts_manager', 'operations_manager', 'branch_manager', 'admin'];
  const api = {
    orgId: ORG, roles, userId: 'u1', branches: [{ id: 'b1', name_ar: 'تجريبي — جدة' }, { id: 'b2', name_ar: 'تجريبي — الدمام' }],
    can(set) { if (set === 'msgTriage') return roles.some(r => TRIAGE.indexOf(r) !== -1); if (set === 'msgRead') return true; return false; },
    toast(m, t) { log.toasts.push([m, t]); }, go() {}, confirm: () => Promise.resolve(o.confirm !== false),
    fmtDate: v => String(v), isEn: () => LANG === 'en', MarsaApi: A
  };
  const root = ctx.document.createElement('div'); ctx.document.body.appendChild(root);
  ctx.w.MarsaOps.views.inbox_today._pure._reset();
  await ctx.w.MarsaOps.views.inbox_today.render(root, api, null); await settle(30);
  const calls = n => rc.filter(x => x[0] === n);
  return { ctx, root, rc, log, api, calls, mail: () => root.querySelector('.inbx-mail') };
}
const rowOf = (v, id) => v.root.querySelector('li.inbx-row[data-item="' + id + '"]');
const allEls = (n, out) => { out = out || []; n.children.forEach(c => { out.push(c); allEls(c, out); }); return out; };
// owner message 2026-12-12 (3): while the mailbox is not on, only a small button stands for the card; this opens it
const openOff = async v => { const b = v.root.querySelector('button.inbx-mail-open'); if (b) { b.click(); await settle(5); } return !!b; };
const noPassword = v => !v.root.querySelectorAll('input').some(i => /password/i.test(i.getAttribute('type') || '') || /password/i.test(i.getAttribute('name') || ''));

(async () => {
  section('render: the e-mail rows of «الوارد اليوم»');
  let v = await show();
  check('an e-mail row of the mailbox: the badge «إيميل المعاملات»; «أُضيف بواسطة: إيميل المعاملات» when no person added it; a manual row and an e-mail of another channel (via forward) have no badge', () => {
    const r1 = rowOf(v, I(1)), r3 = rowOf(v, I(3)), r4 = rowOf(v, I(4));
    return (r1.querySelector('.inbx-mail-badge').textContent === 'إيميل المعاملات' && r1.querySelector('.inbx-src').textContent.indexOf('أُضيف بواسطة: إيميل المعاملات') === 0
      && !r3.querySelector('.inbx-mail-badge') && !r4.querySelector('.inbx-mail-badge') && r4.querySelector('.inbx-src').textContent.indexOf(D.ar.src_email) === 0) || 'badge';
  });
  check('sender (LTR), subject, received time (LTR mono, Riyadh) from meta.mail', () => {
    const r = rowOf(v, I(1)).querySelector('.inbx-mail-info');
    const from = r.querySelector('bdi.inbx-mail-from'), t = r.querySelector('bdi.inbx-mono');
    return (from.textContent === 'agent@example.com' && from.getAttribute('dir') === 'ltr' && t.textContent === '10/12/2026 09:05' && t.getAttribute('dir') === 'ltr') || r.textContent;
  });
  check('a subject with <img onerror> stays TEXT (textContent only, no element made from it) — in the rows and the held list', () => {
    const s = rowOf(v, I(1)).querySelector('bdi.inbx-mail-subject'), h = v.root.querySelector('li.inbx-mail-msg bdi.inbx-mail-subject');
    return (s.textContent === EVIL && s.children.length === 0 && h && h.textContent === EVIL && h.children.length === 0
      && !allEls(v.root).some(n => n.tagName === 'IMG' || n.hasAttribute('onerror'))) || 'escape';
  });
  check('«مرسل غير موثّق» when dmarc is not pass; none when pass', () =>
    (rowOf(v, I(1)).querySelector('.inbx-mail-unverified').textContent === D.ar.mail_unverified && !rowOf(v, I(2)).querySelector('.inbx-mail-unverified')
      && !rowOf(v, I(3)).querySelector('.inbx-mail-info')) || 'dmarc');
  v.root.querySelector('button.inbx-chip-mail').click(); await settle(20);
  check('the chip «من الإيميل»: the list read with source email; pressed', () => {
    const l = v.calls('list').pop()[2], c = v.root.querySelector('button.inbx-chip-mail');
    return (l.source === 'email' && c.textContent === 'من الإيميل' && c.getAttribute('aria-pressed') === 'true' && /is-active/.test(c.className)) || J(l);
  });
  v.root.querySelector('button.inbx-chip-mail').click(); await settle(20);
  check('… a second click clears it', () => (!('source' in v.calls('list').pop()[2]) && v.root.querySelector('button.inbx-chip-mail').getAttribute('aria-pressed') === 'false') || 'chip');
  {
    // owner decision 2026-12-15: «من الإيميل» only while the mailbox is on (told by mailbox.js), or with e-mail rows listed
    const noMail = items().filter(x => x.source !== 'email');
    const vOn = await show({ items: noMail });
    const vOff = await show({ items: noMail, box: box({ enabled: false }) });
    check('«من الإيميل»: shown while the mailbox is on even with no e-mail row; hidden while it is off and no e-mail row is listed', () =>
      (noMail.length > 0 && !!vOn.root.querySelector('button.inbx-chip-mail') && !vOff.root.querySelector('button.inbx-chip-mail')) || J([noMail.length, !!vOn.root.querySelector('button.inbx-chip-mail')]));
  }
  {
    const v0 = await show({ mailbox: false });
    check('without mailbox.js the screen still works (no mail section, rows and badges shown)', () =>
      (!v0.root.querySelector('.inbx-mail') && !!rowOf(v0, I(1)).querySelector('.inbx-mail-badge') && !v0.calls('txMailBoxGet').length) || 'nomailbox');
  }

  section('render: held mail and files not added');
  v = await show();
  check('triage (not admin): «بريد محجوز (1)» with sender, subject, date, file count and types; «استلام» + «تجاهل», NO «استلام دائمًا»', () => {
    const h = v.root.querySelector('.inbx-mail-held'), li = h && h.querySelector('li.inbx-mail-msg');
    return (h.querySelector('.inbx-mail-h').textContent === 'بريد محجوز (1)' && li.querySelector('bdi.inbx-mail-from').textContent === 'unknown@example.org'
      && li.querySelector('.inbx-mail-files').textContent === 'الملفات: 2 — PDF، صورة' && li.querySelector('bdi.inbx-mono').textContent === '10/12/2026 08:00'
      && li.querySelector('button.inbx-mail-release') && li.querySelector('button.inbx-mail-ignore') && !li.querySelector('button.inbx-mail-release-always')
      && !li.querySelector('a')) || (h && h.textContent);
  });
  check('the lists read: held + problems with the org (contract shape)', () =>
    (J(v.calls('txMailList').map(x => x[1])) === J([{ orgId: ORG, state: 'held', limit: 50 }, { orgId: ORG, state: 'problems', limit: 100 }])
      && J(v.calls('txMailBoxGet')[0][1]) === J({ orgId: ORG })) || J(v.calls('txMailList')));
  check('«ملفات لم تُضف (3)»: skipped / failed parts with the reason in words (stored parts left out)', () => {
    const p = v.root.querySelector('.inbx-mail-problems');
    const rows = p.querySelectorAll('li.inbx-mail-part').map(r => [r.querySelector('.inbx-mail-pname').textContent, r.querySelector('.inbx-mail-why').textContent]);
    return (p.querySelector('.inbx-mail-h').textContent === 'ملفات لم تُضف (3)'
      && J(rows) === J([['logo.png', D.ar.mail_skip_inline], ['winmail.dat', D.ar.mail_skip_tnef], ['scan.pdf', D.ar.mail_reason_failed]])) || J(rows);
  });
  v.root.querySelector('button.inbx-mail-release').click(); await settle(30);
  check('«استلام»: txMailRelease {orgId, messageId, alwaysAllow:false}; the toast; marsa:inboxchange; read again', () =>
    (J(v.calls('txMailRelease').map(x => x[1])) === J([{ orgId: ORG, messageId: M(1), alwaysAllow: false }]) && v.log.toasts.some(t => t[0] === D.ar.mail_released)
      && v.ctx.events.indexOf('marsa:inboxchange') !== -1 && v.calls('txMailBoxGet').length === 2) || J(v.rc));
  v = await show({ box: box({ enabled: false }) });
  v.root.querySelector('button.inbx-mail-release').click(); await settle(30);
  check('the intake is off: the held list says so; «استلام» toasts «after the intake is turned back on», not «at the next check»', () =>
    (v.root.querySelector('.inbx-mail-held-off') && v.log.toasts.some(t => t[0] === D.ar.mail_released_off) && !v.log.toasts.some(t => t[0] === D.ar.mail_released)) || J(v.log.toasts));
  v = await show({ A: { txMailRelease: () => err('MRS_TXMAIL_STATE') } });
  v.root.querySelector('button.inbx-mail-release').click(); await settle(30);
  check('«استلام» of a message a colleague already handled (MRS_TXMAIL_STATE): «already handled» + the list read again (not the address error)', () =>
    (v.log.toasts.some(t => t[0] === D.ar.mail_err_msg_state) && !v.log.toasts.some(t => t[0] === D.ar.mail_err_MRS_TXMAIL_STATE) && v.calls('txMailBoxGet').length === 2) || J(v.log.toasts));
  v = await show();
  v.root.querySelector('button.inbx-mail-ignore').click(); await settle(30);
  check('«تجاهل»: asked first, then txMailIgnore {orgId, messageId} (hide, never delete)', () =>
    J(v.calls('txMailIgnore').map(x => x[1])) === J([{ orgId: ORG, messageId: M(1) }]) || J(v.rc));
  v = await show({ confirm: false });
  v.root.querySelector('button.inbx-mail-ignore').click(); await settle(30);
  check('«تجاهل» answered no: nothing sent', () => !v.calls('txMailIgnore').length || 'sent');
  v = await show({ admin: true, roles: ['admin'] });
  check('admin: «استلام دائمًا من هذا المرسل» shown', () => !!v.root.querySelector('button.inbx-mail-release-always') || 'always');
  v.root.querySelector('button.inbx-mail-release-always').click(); await settle(30);
  check('… its click: txMailRelease with alwaysAllow:true', () => J(v.calls('txMailRelease').map(x => x[1])) === J([{ orgId: ORG, messageId: M(1), alwaysAllow: true }]) || J(v.rc));
  v = await show({ roles: ['supervisor'] });
  check('a reader without triage: no held / problems lists read, no buttons, no stop / start; the status line still shown', () =>
    (!v.calls('txMailList').length && !v.root.querySelector('button.inbx-mail-release') && !v.root.querySelector('button.inbx-mail-stop') && !v.root.querySelector('button.inbx-mail-start')
      && !!v.root.querySelector('.inbx-mail-status')) || J(v.rc));
  v = await show({ held: [], problems: [] });
  check('nothing held and nothing skipped: the two lists are not drawn', () => (!v.root.querySelector('li.inbx-mail-msg') && !v.root.querySelector('.inbx-mail-prob')) || 'empty');
  v = await show({ boxErr: 'MRS_UNAVAILABLE' });
  check('txMailBoxGet fails (migration not applied / wrapper missing): the section stays hidden, the inbox list works', () =>
    (v.mail().hidden === true && !v.root.querySelector('.inbx-mail-card') && !!rowOf(v, I(1))) || 'hidden');

  section('render: the mailbox card');
  v = await show({ box: box({ last_poll_at: '2026-12-01T06:00:00Z', org_slug: 'tx-demo' }) });
  check('on, but no check reached the server for > 15 min: a warning with the setup checks and the org code to put in the secret', () => {
    const w = v.root.querySelector('.inbx-mail-nopoll');
    return (w && w.textContent === D.ar.mail_no_poll.replace('{org}', 'tx-demo') && w.getAttribute('role') === 'alert') || (w ? w.textContent : 'none');
  });
  v = await show({ box: box({ last_poll_at: new Date(Date.now() - 60000).toISOString() }) });
  check('a fresh check → no such warning', () => !v.root.querySelector('.inbx-mail-nopoll') || 'warned');
  v = await show();
  check('triage, intake on: «إيقاف الاستلام فورًا» present, no «تشغيل الاستلام», no settings; the fixed note; status with last check / success', () => {
    const c = v.root.querySelector('.inbx-mail-card');
    return (c && c.querySelector('button.inbx-mail-stop').textContent === D.ar.mail_stop && !c.querySelector('button.inbx-mail-start') && !c.querySelector('.inbx-mail-settings')
      && c.querySelector('.inbx-mail-note').textContent === D.ar.mail_note && c.querySelector('.inbx-mail-poll').textContent === 'آخر فحص: 10/12/2026 09:30'
      && c.querySelector('.inbx-mail-sum').textContent.indexOf(D.ar.mail_on) !== -1 && c.querySelector('.inbx-mail-today').textContent.indexOf('محجوز 1') !== -1) || (c && c.textContent);
  });
  check('no input[type=password] anywhere (triage view)', () => noPassword(v) || 'password');
  v.root.querySelector('button.inbx-mail-stop').click(); await settle();
  v.root.querySelector('button.inbx-mail-stop-do').click(); await settle();
  check('stop without a reason: refused on the screen, nothing sent', () => (!v.calls('txMailSetEnabled').length && !v.root.querySelector('.inbx-mail-stop-err').hidden) || 'reason');
  v.root.querySelector('textarea.inbx-mail-stop-reason').value = 'تجريبي — رسائل غريبة';
  v.root.querySelector('button.inbx-mail-stop-do').click(); await settle(30);
  check('… with a reason: txMailSetEnabled {orgId, on:false, reason}; the card folds to the small «(متوقف) — التفاصيل» button (no start for non-admin)', () =>
    (J(v.calls('txMailSetEnabled').map(x => x[1])) === J([{ orgId: ORG, on: false, reason: 'تجريبي — رسائل غريبة' }])
      && !v.root.querySelector('.inbx-mail-card') && v.root.querySelector('button.inbx-mail-open').textContent === D.ar.mail_off_link_view
      && !v.root.querySelector('button.inbx-mail-start') && !v.root.querySelector('button.inbx-mail-stop')) || J(v.rc));
  await openOff(v);
  check('… the small button opens the same card, off (no start for non-admin, no stop)', () =>
    (v.root.querySelector('.inbx-mail-card').open === true && v.root.querySelector('.inbx-mail-sum').textContent.indexOf(D.ar.mail_off) !== -1
      && !v.root.querySelector('button.inbx-mail-start') && !v.root.querySelector('button.inbx-mail-stop') && !v.root.querySelector('button.inbx-mail-open')) || 'open');
  v = await show({ box: box({ enabled: false }) });
  check('owner 2026-12-12 (3), intake off: no big card, one small button «إيميل المعاملات (متوقف) — التفاصيل»; the upload area comes before the mailbox', () => {
    const kids = v.root.children, iUp = kids.findIndex(n => /\binbx-intake\b/.test(n.className || '')), iMail = kids.findIndex(n => /\binbx-mail-host\b/.test(n.className || ''));
    return (!v.root.querySelector('.inbx-mail-card') && v.root.querySelector('button.inbx-mail-open').textContent === D.ar.mail_off_link_view
      && iUp !== -1 && iMail !== -1 && iUp < iMail) || J([iUp, iMail]);
  });
  await openOff(v);
  check('triage, intake off (card opened): no «تشغيل الاستلام» (admins only)', () => (!!v.root.querySelector('.inbx-mail-card') && !v.root.querySelector('button.inbx-mail-start') && !v.root.querySelector('button.inbx-mail-stop')) || 'start');
  { const c = v.root.querySelector('.inbx-mail-card'); c.open = false; c.dispatch('toggle'); await settle(5); }
  check('closing the card of a mailbox that is not on folds it back to the small button', () =>
    (!v.root.querySelector('.inbx-mail-card') && !!v.root.querySelector('button.inbx-mail-open')) || 'fold');
  v = await show({ admin: true, roles: ['admin'], box: box({ enabled: false, last_error: 'not_configured' }), senders: [{ id: 's1', kind: 'domain', value: 'example.com', rule: 'allow', note: 'تجريبي — وكيل' }, { id: 's2', kind: 'address', value: 'spam@example.net', rule: 'deny', note: null }] });
  check('admin, off: only the small «إيميل المعاملات (متوقف) — الإعدادات» button until clicked', () =>
    (!v.root.querySelector('.inbx-mail-card') && v.root.querySelector('button.inbx-mail-open').textContent === D.ar.mail_off_link) || 'small');
  await openOff(v);
  check('admin, off: «تشغيل الاستلام» enabled; the settings (address, branch, 3 policies with words, daily limit) and the senders; no password field', () => {
    const c = v.root.querySelector('.inbx-mail-card');
    const pols = c.querySelectorAll('input.inbx-mail-pol').map(r => [r.value, r.checked]);
    const dbg = [!!c.querySelector('button.inbx-mail-start'), c.querySelector('input.inbx-mail-address').value, c.querySelector('select.inbx-mail-branch').value, pols, c.querySelector('input.inbx-mail-cap').value, c.querySelectorAll('li.inbx-mail-sender').map(x => x.querySelector('bdi').textContent).join('|'), noPassword(v)];
    return (c.querySelector('button.inbx-mail-start') && !c.querySelector('button.inbx-mail-start').disabled && c.querySelector('input.inbx-mail-address').value === 'tx@example.com'
      && c.querySelector('select.inbx-mail-branch').value === 'b1' && J(pols) === J([['hold_unknown', true], ['accept_all', false], ['allowlist_only', false]])
      && c.querySelector('.inbx-mail-policy').textContent.indexOf('المرسل غير المعروف يُحجز حتى تسمح به') !== -1 && c.querySelector('input.inbx-mail-cap').value === '300'
      && c.querySelectorAll('li.inbx-mail-sender').map(x => x.querySelector('bdi').textContent).join('|') === '@example.com|spam@example.net' && noPassword(v)) || J(dbg);
  });
  check('the last error code in plain words: not_configured → «كلمة مرور البريد لم تُضبط بعد — أبلغ الدعم الفني»', () =>
    v.root.querySelector('.inbx-mail-err').textContent === 'آخر خطأ: كلمة مرور البريد لم تُضبط بعد — أبلغ الدعم الفني' || v.root.querySelector('.inbx-mail-err').textContent);
  v.root.querySelector('button.inbx-mail-start').click(); await settle(30);
  check('«تشغيل الاستلام»: txMailSetEnabled {orgId, on:true}; then the stop button', () =>
    (J(v.calls('txMailSetEnabled').map(x => x[1])) === J([{ orgId: ORG, on: true }]) && !!v.root.querySelector('button.inbx-mail-stop')) || J(v.rc));
  check('… while on, the address is locked (disabled with the words)', () =>
    (v.root.querySelector('input.inbx-mail-address').disabled === true && v.root.querySelector('.inbx-mail-settings').textContent.indexOf(D.ar.mail_address_locked) !== -1) || 'lock');
  v = await show({ admin: true, roles: ['admin'], box: box({ enabled: false }) });
  await openOff(v);
  { const c = v.root.querySelector('.inbx-mail-card');
    c.querySelector('select.inbx-mail-branch').value = 'b2';
    { const r = c.querySelectorAll('input.inbx-mail-pol')[2]; r.checked = true; r.dispatch('change'); }
    c.querySelector('input.inbx-mail-cap').value = '120';
    c.querySelector('button.inbx-mail-save').click(); }
  await settle(30);
  check('save: txMailBoxSave {orgId, payload} with the changed fields only', () =>
    J(v.calls('txMailBoxSave').map(x => x[1])) === J([{ orgId: ORG, payload: { branch_id: 'b2', policy: 'allowlist_only', daily_cap: 120 } }]) || J(v.rc));
  v = await show({ admin: true, roles: ['admin'], box: null, saveErr: 'MRS_TXMAIL_FORBIDDEN' });
  check('admin without a box: only the small «إيميل المعاملات (غير مُعدّ) — الإعدادات» button until clicked', () =>
    (!v.root.querySelector('.inbx-mail-card') && v.root.querySelector('button.inbx-mail-open').textContent === D.ar.mail_unset_link) || 'small');
  await openOff(v);
  check('admin without a box (button clicked): the card open, «لم يُضبط بعد», start disabled with the words', () => {
    const c = v.root.querySelector('.inbx-mail-card');
    return (c.open === true && c.querySelector('.inbx-mail-sum').textContent.indexOf(D.ar.mail_not_set) !== -1 && c.querySelector('button.inbx-mail-start').disabled === true
      && c.querySelector('.inbx-mail-start-need').textContent === D.ar.mail_start_need) || c.textContent;
  });
  { const c = v.root.querySelector('.inbx-mail-card');
    c.querySelector('input.inbx-mail-address').value = 'no-reply@example.com';
    c.querySelector('select.inbx-mail-branch').value = 'b1';
    c.querySelector('button.inbx-mail-save').click(); }
  await settle(30);
  check('MRS_TXMAIL_FORBIDDEN → «هذا العنوان لا يمكن ربطه (بريد مشترك أو مستخدم في مكان آخر)»', () =>
    (v.calls('txMailBoxSave').length === 1 && v.calls('txMailBoxSave')[0][1].payload.address === 'no-reply@example.com'
      && v.log.toasts.some(t => t[0] === 'هذا العنوان لا يمكن ربطه (بريد مشترك أو مستخدم في مكان آخر)' && t[1] === 'danger')) || J(v.log.toasts));
  v = await show({ admin: true, roles: ['admin'], box: box({ enabled: false }), senders: [{ id: 's1', kind: 'domain', value: 'example.com', rule: 'allow', note: null }] });
  await openOff(v);
  { const c = v.root.querySelector('.inbx-mail-card');
    c.querySelector('input.inbx-mail-sender-value').value = 'not an address';
    c.querySelector('button.inbx-mail-sender-add').click(); }
  await settle(10);
  check('senders: a value that is neither an address nor @domain is refused on the screen', () => (!v.calls('txMailSenderSave').length && v.log.toasts.some(t => t[0] === D.ar.mail_sender_bad)) || 'bad');
  { const c = v.root.querySelector('.inbx-mail-card');
    c.querySelector('input.inbx-mail-sender-value').value = '@Example.org';
    c.querySelector('select.inbx-mail-sender-rule').value = 'deny';
    c.querySelector('input.inbx-mail-sender-note').value = 'تجريبي';
    c.querySelector('button.inbx-mail-sender-add').click(); }
  await settle(30);
  check('… «@Example.org» blocked: txMailSenderSave {orgId, payload:{kind:domain, value:example.org, rule:deny, note}}', () =>
    J(v.calls('txMailSenderSave').map(x => x[1])) === J([{ orgId: ORG, payload: { kind: 'domain', value: 'example.org', rule: 'deny', note: 'تجريبي' } }]) || J(v.rc));
  v.root.querySelector('button.inbx-mail-sender-hide').click(); await settle(30);
  check('… «إخفاء» of a rule: txMailSenderHide {orgId, id}', () => J(v.calls('txMailSenderHide').map(x => x[1])) === J([{ orgId: ORG, id: 's1' }]) || J(v.rc));
  v = await show({ box: null });
  check('triage, no box and not admin: no card at all (nor the small button)', () => (!v.root.querySelector('.inbx-mail-card') && !v.root.querySelector('button.inbx-mail-open') && v.mail().hidden === true) || 'nocard');

  console.log('\n' + (fail ? 'FAILED' : 'OK') + ' — tx-email-intake-ui-tests: ' + pass + ' passed, ' + fail + ' failed');
  if (fail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
