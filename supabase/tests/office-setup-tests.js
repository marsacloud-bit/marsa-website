#!/usr/bin/env node
/*
  «جهّز مكتبك» (owner, 26 Nov 2026; lesson from Salla's start path). LOCAL, static.
  Covers: the setup card is for the org admin only, at the top of «مهامي اليوم»; every step is ticked from data already
  saved (org settings / served ports / members + invitations / clients / transactions / public intake) — no new table;
  a step that could not be read is never counted as done; each step links to its page; hide / show; texts in Arabic and
  English; styles (one column on phones); sw VERSION bumped.
  usage: node supabase/tests/office-setup-tests.js [/path/to/marsa-website] [--quiet]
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
const js = read('assets/js/admin.js'), dict = read('assets/i18n/admin.js'), css = read('assets/css/pages/admin.css'), sw = read('sw.js');
const fn = js.slice(js.indexOf('function setupCard('), js.indexOf('function renderToday('));

check('the card is shown to the org admin only, inside «مهامي اليوم»', () =>
  (/if \(isOrgAdmin\(\)\) \{ var setup = setupCard\(tr\); if \(setup\) out\.appendChild\(setup\); \}/.test(js) && fn.length > 2000) || 'placement');
check('eight steps, each ticked from data already saved (no new table / RPC)', () => {
  const keys = ['contact', 'logo', 'about', 'ports', 'staff', 'clients', 'tx', 'intake'];
  const miss = keys.filter(k => !new RegExp("key: '" + k + "'").test(fn));
  const reads = /L\.getOrgRow\(orgId\)/.test(fn) && /getServedPorts/.test(fn) && /L\.adminListMembers\(orgId\)/.test(fn)
    && /listInvitations/.test(fn) && /api\.listClients\(\{ orgId: orgId, limit: 1 \}\)/.test(fn) && /o\.public_intake_enabled/.test(fn);
  return (miss.length === 0 && reads) || 'missing: ' + miss.join(', ') + (reads ? '' : ' / reads');
});
check('a step that could not be read is never counted as done («—»)', () =>
  (/s\.done === true/.test(fn) && /state === 'unknown' \? '—'/.test(fn) && /setup_unknown/.test(fn)) || 'unknown');
check('every step links to the page where it is done; the next step is the one main button', () =>
  (/href: '#org'/.test(fn) && /href: '#members'/.test(fn) && /href: '#clients'/.test(fn) && /href: '#register'/.test(fn)
    && /isNext \? 'btn-primary' : 'btn-ghost'/.test(fn)) || 'links');
check('done / not done carried by a word, not colour only; data through el() (no innerHTML)', () =>
  (/setup_state_' \+ state/.test(fn) && /sr-only/.test(fn) && !/innerHTML/.test(fn)) || 'a11y');
check('hide / show per org in this browser; storage errors never break the page', () =>
  (/SETUP_HIDE_KEY \+ S\.orgId/.test(js) && /function setupHidden\(\) \{ try \{/.test(js) && /setup_show/.test(fn)) || 'hide');
check('texts exist in Arabic and English', () => {
  const used = [...new Set([...fn.matchAll(/t\('(setup_[a-z_]+)'/g)].map(m => m[1]))].filter(k => !k.endsWith('_'));   // 'setup_go_' + key: listed below
  ['contact', 'logo', 'about', 'ports', 'staff', 'clients', 'tx', 'intake'].forEach(k => used.push('setup_' + k, 'setup_' + k + '_hint', 'setup_go_' + k));
  ['done', 'todo', 'unknown'].forEach(k => used.push('setup_state_' + k));
  const miss = [...new Set(used)].filter(k => (dict.match(new RegExp('\\b' + k + ':', 'g')) || []).length !== 2);
  return miss.length === 0 || 'missing: ' + miss.join(', ');
});
check('styles: one accent, green only for done, one column on narrow screens', () =>
  (/\.setup-card \{/.test(css) && /\.setup-step\.is-done \.setup-mark/.test(css) && /@media \(max-width: 900px\) \{ \.setup-steps \{ grid-template-columns: 1fr; \} \}/.test(css)) || 'css');
check('sw.js VERSION mentions the change', () => /var VERSION = '[^']+';\s+\/\/ owner: «جهّز مكتبك»/.test(sw) || 'sw');

console.log('\n' + '-'.repeat(70));
if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
console.log((nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
process.exit(nFail ? 1 : 0);
