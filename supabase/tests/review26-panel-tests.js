#!/usr/bin/env node
/*
  Owner review 26 Nov 2026 — a simpler office panel. LOCAL TESTS ONLY (no network, no database).
  Covers:
    (1) the logs: «سجل التدقيق» (admin.js) uses business labels, hides system movements behind «إظهار حركات النظام»
        (off by default) and shows raw table names / row ids / the database role only with ?debug=1
        (the #changes DOM checks are in legacy-reports-ui-tests.js);
    (2) no technical texts for staff: «قرار المالك، 20 نوفمبر 2026», «حزمة رقم», «G4», «العامل», raw «live»;
    (3) menus and headings say «الفوترة» / «الربط المحاسبي», not the connected program's name (ar + en);
    (4) the default accent is a calm dark teal-green (white text ≥ 4.5:1, far from the status colours), in the CSS
        tokens, the manifest and every page's theme-color; no navy example;
    (5) 1366 px: the top bar may wrap / clip instead of overflowing; the statement table is 100% wide with a sticky header.
  usage: node supabase/tests/review26-panel-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const QUIET = process.argv.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let nPass = 0, nFail = 0;
function pass(n) { nPass++; if (!QUIET) console.log('PASS  ' + n); }
function fail(n, why) { nFail++; console.log('FAIL  ' + n + '\n        ' + why); }
function check(name, fn) {
  try { const r = fn(); if (typeof r === 'string') fail(name, r); else if (!r) fail(name, 'assertion false'); else pass(name); }
  catch (e) { fail(name, 'threw: ' + (e && e.stack || e)); }
}
function section(t) { console.log('\n== ' + t); }
const J = x => JSON.stringify(x);

function dictOf(file) {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; }, t: k => k }, addEventListener() {} }, document: { title: '' } };
  ctx.window.window = ctx.window;
  vm.runInNewContext(rd(file), ctx);
  return out;
}
const first = d => d[Object.keys(d)[0]];
// all quoted string literals of a file (comments skipped line by line)
function literals(file) {
  return rd(file).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n').match(/'(?:[^'\\\n]|\\.)*'/g) || [];
}

section('(1) «سجل التدقيق»: staff changes, business labels, system movements behind a switch');
const ADM = rd('assets/js/admin.js');
const audit = ADM.slice(ADM.indexOf('function renderAudit()'), ADM.indexOf('أخطاء الواجهة — admin_recent_errors'));
check('the table shows the Arabic area name (no raw table_name cell); the row-id column / filter and the role only with ?debug=1', () =>
  (/auditTable\(row\.table_name\)/.test(audit) && !/dLtr\(row\.table_name\)/.test(audit) && /dbg \? el\('td', null, row\.row_id/.test(audit)
    && /dbg \? grp\('adg-a-row'/.test(audit) && !/roleLabel\(row\.actor_role\)/.test(audit)) || 'audit table');
check('system movements are loaded but hidden until «إظهار حركات النظام» is ticked (off by default)', () =>
  (/var AUDIT_SHOW_SYSTEM = false;/.test(ADM) && /AUDIT_SHOW_SYSTEM \|\| !auditIsSystem\(row\)/.test(audit) && /t\('audit_show_system'\)/.test(audit)) || 'toggle');
check('the details dialog names fields in Arabic and formats values (raw keys / JSON only with ?debug=1)', () =>
  (/auditField\(row\.table_name, k\)/.test(audit) && /auditVal\(row, k, oldD\[k\], dbg\)/.test(audit)) || 'details');
check('the person: name from the member list, never an id (who() shows an id only with ?debug=1)', () =>
  (/AUDIT_NAMES\[row\.actor\]/.test(audit) && /auditDebug\(\) \? t\('who_user'/.test(ADM) && /t\('who_staff'\)/.test(ADM)) || 'actor');
const ADMD = first(dictOf('assets/i18n/admin.js'));
check('new strings exist in Arabic and English (admin + lrpt)', () => {
  const keys = ['col_area', 'audit_show_system', 'audit_system_hidden', 'audit_other_fields', 'who_staff'];
  const missing = keys.filter(k => !ADMD.ar[k] || !ADMD.en[k]);
  return !missing.length || J(missing);
});
check('document source references (ocr:<id>) are shown only with ?debug=1', () => /d\.source_ref && auditDebug\(\)/.test(ADM) || 'source_ref');

section('(2) no technical texts for staff');
const STAFF_FILES = ['assets/i18n/admin.js', 'assets/i18n/bill.js', 'assets/i18n/dft.js', 'assets/i18n/msg.js', 'assets/i18n/docb.js', 'assets/i18n/lrpt.js',
  'assets/i18n/ops.js', 'assets/i18n/fin.js', 'assets/js/i18n.js', 'assets/js/ops/tx-legacy.js', 'assets/js/bill/tx-bill.js', 'assets/js/rpt/dashboards.js', 'assets/js/app-shell.js'];
check('no «قرار المالك، 20 نوفمبر 2026» / «owner decision, 20 November 2026», «حزمة رقم», «G4 …», «العامل» in staff strings', () => {
  const bad = [];
  // kept: dft.err_worker must stay the server dictionary text of 20261123000100 (legacy-daftra-ui-tests contract)
  const SERVER_TEXT = "'خطأ داخلي في عامل المزامنة؛ ستُعاد المحاولة.'";
  STAFF_FILES.forEach(f => literals(f).forEach(s => {
    if (s === SERVER_TEXT) return;
    if (/قرار المالك، 20 نوفمبر|owner decision, 20 November|حزمة رقم|\bG[1-9]\b|(^|[^؀-ۿ])العامل([^؀-ۿ]|$)|عامل المزامنة|\(قرار المالك\)/.test(s)) bad.push(f + ': ' + s.slice(0, 80));
  }));
  return !bad.length || J(bad);
});
check('the Daftra connection mode «live» has a staff label (ar + en) and a tone', () => {
  const B = first(dictOf('assets/i18n/bill.js'));
  return (B.ar.daftra_mode_live && B.en.daftra_mode_live && /live: 'success'/.test(rd('assets/js/bill/billing.js'))) || 'live';
});
check('the sync attempt line shows the worker name only with ?debug=1', () => /debug=1[^\n]*\? a\.worker : null/.test(rd('assets/js/bill/billing.js')) || 'worker');

section('(3) «الفوترة» / «الربط المحاسبي» in menus and headings');
const BD = first(dictOf('assets/i18n/bill.js'));
check('bill: nav_billing / billing_title = «الفوترة», nav_daftra / daftra_title / open_settings = «الربط المحاسبي» (en: Billing / Accounting link)', () =>
  (BD.ar.nav_billing === 'الفوترة' && BD.ar.billing_title === 'الفوترة' && BD.ar.nav_daftra === 'الربط المحاسبي' && BD.ar.daftra_title === 'الربط المحاسبي'
    && BD.ar.open_settings === 'الربط المحاسبي' && BD.en.nav_billing === 'Billing' && BD.en.nav_daftra === 'Accounting link' && BD.en.daftra_title === 'Accounting link') || J([BD.ar.nav_billing, BD.ar.nav_daftra]));
check('no «الفوترة ودفترة» / «إعداد دفترة» / «Billing & Daftra» / «Daftra settings» left in staff strings', () => {
  const bad = [];
  STAFF_FILES.concat(['assets/js/supa.js', 'assets/js/admin.js']).forEach(f => literals(f).forEach(s => {
    if (/الفوترة ودفترة|إعداد دفترة|إعدادات دفترة|Billing & Daftra|Daftra settings/.test(s)) bad.push(f + ': ' + s.slice(0, 80));
  }));
  return !bad.length || J(bad);
});

section('(4) the default accent');
function lin(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
function rgb(h) { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }
function lum(h) { const [r, g, b] = rgb(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
function contrast(a, b) { const x = [lum(a), lum(b)].sort((p, q) => q - p); return (x[0] + 0.05) / (x[1] + 0.05); }
function lab(h) {
  const [R, G, B] = rgb(h).map(lin), f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047, Y = 0.2126 * R + 0.7152 * G + 0.0722 * B, Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
const dE = (a, b) => { const p = lab(a), q = lab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const ACC = '#2F6F6A';
check('white text on the accent ≥ 4.5:1; the accent is far from the status green / yellow / red (ΔE ≥ 25)', () => {
  const st = { success: '#13955F', warning: '#C98A0B', danger: '#C8323C' }, d = {};
  Object.keys(st).forEach(k => { d[k] = Math.round(dE(ACC, st[k])); });
  return (contrast(ACC, '#FFFFFF') >= 4.5 && Object.values(d).every(x => x >= 25)) || J({ c: contrast(ACC, '#FFFFFF'), d });
});
check('the CSS tokens use the accent (panel, office site, portal, sign-in, platform home); no old purple / navy default left', () => {
  const css = ['assets/css/plat-v2.css', 'assets/css/site-v2.css', 'assets/css/pages/portal-v2.css', 'assets/css/pages/login-v2.css', 'assets/css/pages/home.css'];
  const bad = css.filter(f => { const s = rd(f); return s.indexOf(ACC) === -1 || /#5B4BA8|#4A3C91|rgba\(91, 75, 168/i.test(s); });
  return !bad.length || J(bad);
});
check('manifest theme_color and every page\'s meta theme-color are the accent; the brand-colour example is no longer navy', () => {
  const m = JSON.parse(rd('manifest.json'));
  const pages = fs.readdirSync(ROOT).filter(f => /\.html$/.test(f)).filter(f => /name="theme-color"/.test(rd(f)));
  const bad = pages.filter(f => !rd(f).includes('<meta name="theme-color" content="' + ACC + '">'));
  return (m.theme_color === ACC && pages.length >= 15 && !bad.length && !/#0B3A6E/.test(ADMD.ar.f_brand_color_hint) && !/placeholder: '#0B3A6E'/.test(ADM)) || J({ m: m.theme_color, bad });
});
check('an office\'s own brand colour still overrides the accent (site-profile.js sets --accent on <body>)', () =>
  /body\.style\.setProperty\('--accent', hex\(base\)\)/.test(rd('assets/js/site-profile.js')) || 'override');

section('(5) 1366 px: top bar and the statement table');
const PV = rd('assets/css/plat-v2.css'), LC = rd('assets/css/pages/lrpt.css');
check('the top bar may wrap and its parts may shrink (dates clip, user name clipped, smaller gaps at ≤ 1440 px)', () =>
  (/\.pl-top \{ flex-wrap: wrap;/.test(PV) && /\.pl-dates \{ flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/.test(PV)
    && /@media \(max-width: 1440px\) \{\s*\.pl-top \{ gap: 8px; padding-inline: 16px; \}/.test(PV) && /\.pl-user-btn \{ max-width: 170px; \}/.test(PV)) || 'top bar');
check('the statement: width 100%, its own scroll box, a sticky header inside it, tighter cells at ≤ 1440 px', () =>
  (/\.lrpt-statement \.rpt-table \{ width: 100%; \}/.test(LC) && /\.lrpt-statement \.table-wrap \{ max-block-size: [^;]+; overflow: auto; \}/.test(LC)
    && /position: sticky; inset-block-start: 0; z-index: 2;/.test(LC) && /@media \(max-width: 1440px\) \{\s*\.lrpt-statement \.rpt-table thead th \{ padding-inline: 3px; \}/.test(LC)) || 'table');

console.log('\n' + (nFail ? 'FAILED: ' : 'OK: ') + nPass + ' passed, ' + nFail + ' failed');
process.exit(nFail ? 1 : 0);
