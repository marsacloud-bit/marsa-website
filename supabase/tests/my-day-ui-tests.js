#!/usr/bin/env node
/*
  «مهامي اليوم» (owner, 23 Nov 2026, suggestion ق5): the staff dashboard opens on the employee's day. LOCAL, static.
  Covers: the 'today' tab first and the default for every staff member (the role tabs kept); renderToday reads only the
  existing APIs (stats, alerts, today's appointments, open transactions), one main action, data through el() (no
  innerHTML); the menu / view label «مهامي اليوم»; its texts in Arabic and English; its styles; the stage column and the
  rule pages name the owner step of the transaction's stage set (owner review 2026-11-26, one stage list).
  usage: node supabase/tests/my-day-ui-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
let nPass = 0, nFail = 0; const fails = [];
function check(name, fn) {
  let r; try { r = fn(); } catch (e) { r = 'threw: ' + e.message; }
  if (r === true) { nPass++; if (!QUIET) console.log('PASS  ' + name); } else { nFail++; fails.push(name + ' — ' + r); console.log('FAIL  ' + name + '\n        ' + r); }
}
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const admin = read('assets/js/admin.js');
const fn = admin.slice(admin.indexOf('function renderToday('), admin.indexOf('function renderOverview('));
check('tabs: «مهامي اليوم» first and the default; overview / role tabs kept', () =>
  (/var tabs = \['today', 'overview', 'ops'\]/.test(admin) && /function dashDefaultTab\(\) \{\n    return 'today';/.test(admin)
    && /if \(tab === 'today'\) return renderToday\(strip\);/.test(admin) && /function renderOverview\(strip\)/.test(admin)) || 'tabs');
check('renderToday: the existing reads only; one main action «معاملة جديدة» (newTxAsk dialog, owner 2026-12-14); no old reading link; no innerHTML', () =>
  (fn.length > 500 && /call\('listAlerts'/.test(fn) && /call\('listAppointments'/.test(fn) && /api\.listTransactions\(/.test(fn) && /dashboardStats/.test(fn)
    && (fn.match(/btn btn-primary/g) || []).length === 1 && /newTxAsk\(\)/.test(fn) && /'data-act': 'new-tx'/.test(fn) && !/href: [^,]*'ocr\.html#new-tx'/.test(fn) && !/new-tx-read|new-tx-intake/.test(fn.replace(/\/\/[^\n]*/g, '')) && !/innerHTML|\.rpc\(/.test(fn)) || 'renderToday');
check('a count that could not be read shows «—» (fmtCount), meaning colours always with a word', () =>
  (/fmtCount\(o\.value\)/.test(fn) && /todayChip\(tone, opsT\('ops\.severity_' \+ x\.severity, null, t\('tdy_sev_' \+ tone\)\)\)/.test(fn)) || 'tones');
check('menu and view label «مهامي اليوم» (ar) / «My day» (en)', () => {
  const ai = read('assets/i18n/admin.js'), app = read('assets/i18n/app.js');
  return (/view_dashboard: 'مهامي اليوم'/.test(ai) && /view_dashboard: 'My day'/.test(ai) && /pnav_dashboard: 'مهامي اليوم'/.test(app) && /pnav_dashboard: 'My day'/.test(app)
    && /dashboard: 'مهامي اليوم'/.test(admin)) || 'labels';
});
check('every tdy_* text used exists in Arabic and English', () => {
  const ai = read('assets/i18n/admin.js');
  const used = [...new Set([...fn.matchAll(/t\('(tdy_[a-z_]+)'/g)].map(m => m[1]))].concat(['tdy_sev_bad', 'tdy_sev_warn', 'tdy_sev_info', 'tdy_appt_requested', 'tdy_appt_confirmed', 'tdy_appt_completed', 'tdy_appt_missed']);
  const miss = used.filter(k => !/_$/.test(k)).filter(k => (ai.match(new RegExp('\\b' + k + ':', 'g')) || []).length !== 2);
  return miss.length === 0 || 'missing: ' + miss.join(', ');
});
check('styles: tiles, lists, chips, the table; four tiles fold to two / one on small screens', () => {
  const c = read('assets/css/pages/admin.css');
  return (/\.tdy-tiles \{ display: grid; grid-template-columns: repeat\(4/.test(c) && /\.tdy-chip/.test(c) && /\.tdy-table/.test(c) && /max-width: 520px/.test(c)) || 'css';
});
// owner review 2026-11-26: ONE stage list — the stage column is the owner step of each transaction's stage set
check('renderToday: the stage column shows the owner step (MarsaApi.txStageSteps + stages.position), the internal stage only in the tooltip', () =>
  (/api\.txStageSteps\(txRows\)/.test(fn) && /ST\.position\(SM\[x\.id\] \|\| null, x\)/.test(fn) && /el\('td', null, stageCell\(x\)\)/.test(fn)
    && /text: p && p\.step \? ST\.label\(p\.step\) : internal/.test(fn) && !/tdy-stage', text: lbl\('operational_status'/.test(fn)) || 'renderToday stage');
check('the follow-up rules, the document rules, the #tx checklist and the register label a stage by its owner step (keys stay internal)', () => {
  const rules = read('assets/js/rpt/rules.js'), req = read('assets/js/ops/requirements.js'), sec = read('assets/js/ops/tx-sections.js'), reg = read('assets/js/rpt/register.js');
  return (/ST\.ruleLabel\(steps, k, internal\)/.test(rules) && /MA\.listStageSets\(\{ orgId: api\.orgId \}\)/.test(rules) && /'data-rule': k/.test(rules)
    && /t\('rq_group', \{ stage: stageText\(s\) \}\)/.test(req) && /ST\.ruleLabel\(ST\.stepsFor\(sets, sc2, true\), s, internal\)/.test(req) && /required_for_stage: v\.required_for_stage/.test(req)
    && /k\.t\('chk_stage', \{ s: stageText\(api, k, steps, s\) \}\)/.test(sec) && /MA\.txStageSteps\(\[tx\]\)/.test(sec)
    && /ownerStageLabel\(x\.operational_status, x\)/.test(reg) && /ST\.stepOf\(ST\.stepsFor\(regSets, x\), code\)/.test(reg)) || 'labels';
});
// UI/UX quick wins (owner-approved 2026-12-12): tiles open the list behind their number; the alert / appointment action
// names what it opens and lands on that section; one severity / appointment vocabulary with the alerts page / schedule
check('tiles open a filtered list: critical alerts (#alerts?severity=critical), overdue returns (#alerts?kind=empty_return_overdue)', () =>
  (/href: '#alerts\?severity=critical', sub: t\('tdy_late_sub'\)/.test(fn) && /href: '#alerts\?kind=empty_return_overdue'/.test(fn)
    && !/href: '#transactions\?status='/.test(fn)) || 'tiles');
check('the alert action: OPS.alertTarget label + aria-label with the alert title; a click leaves MarsaOps.pendingFocus {tx, section}', () =>
  (/OPS\.alertTarget\(x\)/.test(fn) && /'aria-label': goText \+ ' — ' \+ title/.test(fn) && /OPS\.pendingFocus = go\.section \? \{ tx: go\.tx, section: go\.section \} : null/.test(fn)
    && /OPS\.pendingFocus = \{ tx: x\.transaction_id, section: 'appointments' \}/.test(fn)) || 'action');
check('one vocabulary: the appointment chip uses the schedule names (ops.appt_status_*), «تنبيهات حرجة» tile', () => {
  const ai = read('assets/i18n/admin.js');
  return (/opsT\('ops\.appt_status_' \+ st4, null, t\('tdy_appt_' \+ st4\)\)/.test(fn) && /tdy_late: 'تنبيهات حرجة'/.test(ai) && /tdy_late: 'Critical alerts'/.test(ai)) || 'vocab';
});
check('schedule: the quick button says what it does (sc_do_<kind>_<status>, the status label only as a fallback); «نافذة الوصول» in the card', () => {
  const sc = read('assets/js/ops/schedule.js'), od = read('assets/i18n/ops.js');
  const keys = ['appt_confirmed', 'appt_completed', 'appt_missed', 'appt_cancelled', 'trip_dispatched', 'trip_loaded', 'trip_delivered', 'trip_cancelled'];
  return (/var verbKey = 'sc_do_' \+ kind \+ '_' \+ primary, verb = t\(verbKey\);/.test(sc) && /U\.btn\(verb, 'btn-secondary'/.test(sc) && /meta\(t\('sc_window_lbl'\)/.test(sc)
    && keys.every(k => (od.match(new RegExp('sc_do_' + k + ': ', 'g')) || []).length === 2) && /sc_do_appt_confirmed: 'تأكيد الموعد'/.test(od)
    && (od.match(/sc_window_lbl: /g) || []).length === 2) || 'schedule';
});
console.log('\n' + '-'.repeat(70));
if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
console.log((nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
process.exit(nFail ? 1 : 0);
