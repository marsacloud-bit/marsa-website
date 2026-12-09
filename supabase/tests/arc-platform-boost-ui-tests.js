#!/usr/bin/env node
/*
  Marsa — phase 7 «إدخال المعاملات المنتهية»: the platform panel form «رفع حصة القراءة مؤقتًا» (platform.js → API.platformAiBoost,
  20261220000100 platform_ai_boost) and the read-only display of an active raise on the org admin AI card (admin.js, from
  ai_access.boost / daily_cap_effective). LOCAL TESTS ONLY: static checks + the pure form check run in a VM. No network.

  usage:
    node supabase/tests/arc-platform-boost-ui-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const J = x => JSON.stringify(x);

let nPass = 0, nFail = 0;
const fails = [];
function check(name, fn) {
  let r;
  try { r = fn(); } catch (e) { r = 'threw: ' + (e && e.message); }
  if (r === true || (r && typeof r !== 'string')) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
  else { nFail++; fails.push(name + ' — ' + r); console.log('FAIL  ' + name + '\n        ' + r); }
}
globalThis.fetch = async () => { throw new Error('network forbidden'); };

const PF = rd('assets/js/platform.js'), ADM = rd('assets/js/admin.js'), SUPA = rd('assets/js/supa.js');
const dict = file => { const ctx = { window: { MarsaI18n: { register(ns, d) { ctx.got = d; } } } }; vm.runInNewContext(rd(file), ctx); return ctx.got; };
// platform.js registers {ar, en} through register('platform', …) or assigns ar / en locals: read both shapes
const PD = (() => {
  const ctx = { window: { MarsaI18n: { register(ns, a, b) { ctx.got = b ? { ar: a, en: b } : a; } } } };
  vm.runInNewContext(rd('assets/i18n/platform.js'), ctx);
  const g = ctx.got || {};
  return g.ar ? g : { ar: g, en: g };
})();
const AD = dict('assets/i18n/admin.js');

// the boost segment of platform.js (from the constants to openAiBoost's end)
const seg = (() => { const a = PF.indexOf('var BOOST_MAX_DAILY'), b = PF.indexOf('function recount(', a); return a > 0 && b > a ? PF.slice(a, b) : ''; })();
const fnSrc = name => { const m = new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}').exec(PF); return m ? m[0] : ''; };

check('platform.js: the boost segment exists, ES5 (no arrow / let / const / template literal), text only (no innerHTML)', () =>
  (seg.length > 500 && !/=>|\blet\b|\bconst\b|`/.test(seg) && !/innerHTML/.test(seg)) || 'segment');

const P = (() => {
  const src = ['var BOOST_MAX_DAILY = 5000, BOOST_MAX_BUDGET = 500, BOOST_MAX_DAYS = 30;', fnSrc('validDay'), fnSrc('addDays'), fnSrc('boostPayload'),
    'this.boostPayload = boostPayload; this.addDays = addDays;'].join('\n');
  const ctx = {}; vm.runInNewContext(src, ctx); return ctx;
})();
check('the form check: whole readings 0..5000, budget 0..500, at least one of them, until from today up to 30 days; clear sends until null', () => {
  const T = '2026-12-09', base = { daily: '300', budget: '100', until: '2026-12-16', clear: false, reason: 'أرشيف' };
  const r = o => P.boostPayload(Object.assign({}, base, o), T);
  const ok = r({}), clr = r({ clear: true, daily: 'x' });
  const bad = [r({ daily: '5001' }).key, r({ daily: '1.5' }).key, r({ daily: '-1' }).key, r({ budget: '501' }).key, r({ daily: '', budget: '' }).key,
    r({ until: '2026-12-08' }).key, r({ until: P.addDays(T, 31) }).key, r({ until: 'bad' }).key];
  return (ok.ok && J(ok.payload) === J({ daily_extra: 300, budget_extra_usd: 100, until: '2026-12-16', reason: 'أرشيف' }) && r({ until: P.addDays(T, 30) }).ok
    && clr.ok && J(clr.payload) === J({ until: null, reason: 'أرشيف' })
    && J(bad) === J(['boostErrDaily', 'boostErrDaily', 'boostErrDaily', 'boostErrBudget', 'boostErrNone', 'boostErrUntil', 'boostErrUntil', 'boostErrUntil'])) || J({ ok, clr, bad });
});
check('platform.js: a «رفع حصة القراءة مؤقتًا» button on every subscription row (data-pf-sub-act boost) opens the form; only when the API has platformAiBoost', () =>
  (/'data-pf-sub-act': 'boost', on: \{ click: function \(\) \{ openAiBoost\(s\); \} \}/.test(PF) && /typeof api\.platformAiBoost === 'function'/.test(PF)) || 'button');
check('platform.js: the form asks for the reason (reasonFlow), confirms first, then calls API.platformAiBoost(org, payload) — never an RPC or a table directly', () =>
  (/return reasonFlow\(\{\s*id: 'pf-boost-dialog'/.test(seg) && /api\.platformAiBoost\(s\.org_id, x\.payload\)/.test(seg) && !/\.rpc\(|\.from\(/.test(seg)
    && /confirmText: function/.test(seg)) || 'flow');
check('platform.js: the day in the confirmation is Gregorian + Hijri (Umm al-Qura, digits 0-9)', () =>
  (/islamic-umalqura-nu-latn/.test(PF) && /until: dualDay\(inputVal\(a\.extra\.until\.input\)\)/.test(seg)) || 'dual');
check('supa.js: platformAiBoost sends only daily_extra / budget_extra_usd / until / reason to platform_ai_boost', () =>
  (/var ARC_BOOST_KEYS = \['daily_extra', 'budget_extra_usd', 'until', 'reason'\];/.test(SUPA) && /rpc\('platform_ai_boost', \{ p_org: orgIdArg, p_payload: arcPick\(payload, ARC_BOOST_KEYS\) \}\)/.test(SUPA)) || 'supa');
const BOOST_KEYS = ['aiBoost', 'boostTitle', 'boostLead', 'boostDaily', 'boostDailyHint', 'boostBudget', 'boostBudgetHint', 'boostUntil', 'boostUntilHint',
  'boostClear', 'boostClearHint', 'boostErrDaily', 'boostErrBudget', 'boostErrNone', 'boostErrUntil', 'boostConfirm', 'boostConfirmClear', 'boostSaved', 'boostCleared'];
check('i18n/platform.js: every boost text in Arabic and English with the same {vars}; every key used by platform.js exists', () => {
  const vars = s => (String(s || '').match(/\{[a-z]+\}/g) || []).sort().join();
  const miss = BOOST_KEYS.filter(k => !PD.ar[k] || !PD.en[k] || vars(PD.ar[k]) !== vars(PD.en[k]));
  const used = (seg.match(/tr\('([A-Za-z]+)'/g) || []).map(x => x.slice(4, -1)).filter(k => k !== 'reason');
  const unknown = used.filter(k => !PD.ar[k]);
  return (!miss.length && !unknown.length && PD.ar.aiBoost === 'رفع حصة القراءة مؤقتًا') || J({ miss, unknown });
});
check('admin.js: the AI card reads ai_access next to the settings and shows an active raise read-only (daily / budget / until) and the effective daily limit', () => {
  const a = ADM.indexOf('function aiSettingsCard'), s = ADM.slice(a, a + 6000);
  return (/call\('aiAccess', S\.orgId\)/.test(s) && /ac\.boost && typeof ac\.boost === 'object' && ac\.boost\.until/.test(s) && /ac\.daily_cap_effective/.test(s)
    && /t\('ai_boost_val', \{ daily: aiNum\(boost\.daily \|\| 0\), budget: '\$' \+ aiNum\(boost\.budget_usd \|\| 0, 2\), until: dualDay\(boost\.until\) \}\)/.test(s)
    && !/platformAiBoost/.test(ADM)) || 'admin';
});
check('i18n/admin.js: ai_boost / ai_boost_val in Arabic and English with the same {vars}', () => {
  const vars = s => (String(s || '').match(/\{[a-z]+\}/g) || []).sort().join();
  return (AD.ar.ai_boost && AD.en.ai_boost && AD.ar.ai_boost_val && vars(AD.ar.ai_boost_val) === vars(AD.en.ai_boost_val) && vars(AD.ar.ai_boost_val) === '{budget},{daily},{until}')
    || J({ ar: AD.ar.ai_boost_val, en: AD.en.ai_boost_val });
});
check('the archive pause texts no longer promise «غدًا» and point to «استئناف»', () => {
  const D = dict('assets/i18n/arc.js');
  return (!/غدًا/.test(D.ar.paused_quota) && !/tomorrow/i.test(D.en.paused_quota) && /استئناف/.test(D.ar.paused_quota) && /استئناف/.test(D.ar.paused_budget)) || D.ar.paused_quota;
});

console.log('\n' + '-'.repeat(70));
if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
console.log('OK — ' + nPass + ' passed, 0 failed');
