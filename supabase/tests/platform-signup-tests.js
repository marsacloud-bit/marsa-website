#!/usr/bin/env node
/*
  Marsa — migration 20261216009500_platform_signup.sql + the platform home page / platform panel / office panel wiring
  (owner review 26 Nov 2026, «فصل المنصة عن المكتب»). LOCAL TESTS ONLY. PGlite (in-memory Postgres), no network.

  Covers: file conventions + all_migrations.sql; preflight + re-run (is_public seeded once, a later change kept);
  public_plans (anon: only active public plans, public keys only, price null until set); submit_platform_signup (anon,
  platform level: no office inbox row; validation; the plan must be active + public; consent; anti-spam form signals
  exactly like the contact form: decoy / too fast → one generic refusal; per-IP limit of the 'contact' action on API
  requests; per-phone limit; idempotent replay); the table is out of every API role's reach; platform admins list /
  change the requests and show / hide a plan (pilot refused), others MRS_FORBIDDEN; audit trail; the front end
  (index.html form + supa.js order + no hard-coded prices + login link without a forced tab, home / platform / admin
  i18n ar + en, platform.html card, admin.js «روابط الدخول», auth.js back link).

  usage:
    NODE_PATH=/path/to/node_modules node supabase/tests/platform-signup-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { PGlite } = require('@electric-sql/pglite');

const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const MIG_DIR = path.join(SUPA, 'migrations');
const MIG = '20261216009500_platform_signup.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

globalThis.fetch = async () => { throw new Error('network forbidden in platform-signup-tests'); };

const A = 'a5100000-0000-4000-8000-000000000001';
const U = { owner: 'a51aaaaa-0000-4000-8000-000000000001', admin: 'a51aaaaa-0000-4000-8000-000000000002' };

let db;
// who: 'anon' | 'owner' (platform admin) | 'admin' (office admin); headers: an API request (PostgREST) or null (direct)
async function asRole(who, fn, headers) {
  if (who === 'anon') await db.exec(`SET ROLE anon; SELECT set_config('request.jwt.claims', '{"role":"anon"}', false);`);
  else {
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: U[who], role: 'authenticated', aal: 'aal2' })]);
    await db.exec(`SET ROLE authenticated;`);
  }
  if (headers) await db.query(`SELECT set_config('request.headers', $1, false)`, [JSON.stringify(headers)]);
  try { return await fn(); }
  finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false); SELECT set_config('request.headers', '', false);`); }
}
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
const as = (who, sql, params, headers) => asRole(who, () => q(sql, params), headers);
const errText = e => (e && (e.message + ' ' + (e.detail || '') + ' ' + (e.hint || ''))) || String(e);
const J = x => JSON.stringify(x);
async function check(name, fn) {
  try {
    const r = await fn();
    if (typeof r === 'string') fail(name, r);
    else if (r === false || r === null || r === 0 || r === undefined) fail(name, 'assertion false');
    else pass(name);
  } catch (e) { fail(name, 'threw: ' + errText(e)); }
}
async function expectErr(name, fn, re) {
  try { await fn(); fail(name, 'no error'); } catch (e) { const t = errText(e); if (re.test(t)) pass(name); else fail(name, 'wrong error: ' + t); }
}
const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
async function freshDb(upTo) {
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => !upTo || f < upTo)) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  return d;
}
const FIXTURES = `
  INSERT INTO public.organizations (id, slug, name_ar, name_en) VALUES ('${A}', 'office-ps', 'مكتب تجريبي', 'Test office');
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${U.owner}', 'owner@ps.example.com', now()), ('${U.admin}', 'admin@ps.example.com', now());
  INSERT INTO public.profiles (id, full_name) VALUES ('${U.owner}', 'مالك المنصة'), ('${U.admin}', 'مدير المكتب') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.platform_admins (user_id) VALUES ('${U.owner}');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES ('${U.admin}', '${A}', NULL, 'admin');
`;
const OK_ENTRY = { office_name: 'مكتب الاختبار للتخليص', contact_name: 'سعد', phone: '0551234567', email: 'Saad@Example.com', city: 'جدة',
  plan_code: 'pro', notes: 'نريد عرضًا', lang: 'ar', consent: true };
const SIG = { hp: '', elapsedMs: 9000 };
const submit = (who, payload, headers) => as(who, `SELECT public.submit_platform_signup($1) r`, [payload], headers).then(r => r[0].r);
const plansPublic = who => as(who, `SELECT public.public_plans() r`).then(r => r[0].r);
const IP = n => ({ 'cf-connecting-ip': '203.0.113.' + n });

/* ------------------------------------------------------------------ 1. the file */
async function secFile() {
  section('1. file: conventions, all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('preflight on team_tiers, its schema_versions row, no BEGIN / COMMIT, the encoding guard', () =>
    (/version = '20261215000100'/.test(s) && /VALUES \('20261216009500', 'platform_signup'\)/.test(s) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s)
      && /ENCODING ERROR/.test(s)) || 'conventions');
  await check('all_migrations.sql: this file verbatim, in order, with its live-DB note', () => {
    const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
    const h = '-- ===== migrations/' + MIG + ' =====\n';
    const i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nx = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nx < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nx);
    return (i > 0 && (body === s || body + '\n' === s) && all.indexOf(h, i + 1) < 0 && all.slice(0, 30000).includes(MIG) && J(order) === J(migFiles())) || 'bundle';
  });
  await check('the anti-spam gate is the contact form\'s (no new action, the gate is not re-created)', () =>
    (/app\.antispam_gate\('contact', v_signals, NULL\)/.test(s) && !/CREATE OR REPLACE FUNCTION app\.antispam_gate/.test(s)
      && /payload := payload - 'antispam'/.test(s)) || 'gate');
}

/* ------------------------------------------------------------------ 2. preflight + re-run */
async function secPreflight() {
  section('2. preflight + re-run');
  const d = await freshDb(MIG);
  try {
    await check('refused without team_tiers (schema_versions row removed)', async () => {
      await d.query(`DELETE FROM public.schema_versions WHERE version = '20261215000100'`);
      let r = 'ok'; try { await d.exec(fs.readFileSync(MIG_FILE, 'utf8')); } catch (e) { r = e.message; }
      await d.query(`INSERT INTO public.schema_versions (version, name) VALUES ('20261215000100', 'team_tiers')`);
      return /PLATFORM SIGNUP preflight: apply team_tiers first/.test(r) || r;
    });
    await check('applies: basic / pro / enterprise public, pilot not', async () => {
      await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
      const r = (await d.query(`SELECT string_agg(code, ',' ORDER BY code) c FROM public.plans WHERE is_public`)).rows[0].c;
      return r === 'basic,enterprise,pro' || r;
    });
    await check('re-run keeps a later change (basic hidden stays hidden), one version row', async () => {
      await d.query(`UPDATE public.plans SET is_public = false WHERE code = 'basic'`);
      await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
      const b = (await d.query(`SELECT is_public FROM public.plans WHERE code = 'basic'`)).rows[0].is_public;
      const v = (await d.query(`SELECT count(*)::int n FROM public.schema_versions WHERE version = '20261216009500'`)).rows[0].n;
      return (b === false && v === 1) || J({ b, v });
    });
  } finally { await d.close(); }
}

/* ------------------------------------------------------------------ 3. public_plans */
async function secPlans() {
  section('3. public_plans (anon)');
  await check('anon: the 3 public plans in order, public keys only, no price yet, no pilot', async () => {
    const r = await plansPublic('anon');
    const keys = ['code', 'currency', 'limits', 'name_ar', 'name_en', 'period', 'price_monthly_sar', 'sort'];
    return (Array.isArray(r) && J(r.map(x => x.code)) === J(['basic', 'pro', 'enterprise']) && r.every(x => J(Object.keys(x).sort()) === J(keys))
      && r.every(x => x.price_monthly_sar === null && x.currency === 'SAR' && x.period === 'month') && r[0].limits.users === 5
      && r[2].limits.users === null && !J(r).includes('notes') && !J(r).includes('orgs')) || J(r);
  });
  await check('a price set in the platform panel shows; an inactive or hidden plan does not', async () => {
    await as('owner', `SELECT public.platform_save_plan('pro', '{"price_monthly_sar": 1499}'::jsonb)`);
    await as('owner', `SELECT public.platform_save_plan('basic', '{"is_active": false}'::jsonb)`);
    await as('owner', `SELECT public.platform_set_plan_public('enterprise', false)`);
    const r = await plansPublic('anon');
    const ok = r.length === 1 && r[0].code === 'pro' && Number(r[0].price_monthly_sar) === 1499;
    await as('owner', `SELECT public.platform_save_plan('basic', '{"is_active": true}'::jsonb)`);
    await as('owner', `SELECT public.platform_set_plan_public('enterprise', true)`);
    await as('owner', `SELECT public.platform_save_plan('pro', '{"price_monthly_sar": null}'::jsonb)`);
    return ok || J(r);
  });
  await check('platform_list_plans carries is_public (pilot false)', async () => {
    const r = (await as('owner', `SELECT public.platform_list_plans() r`))[0].r;
    const m = Object.fromEntries(r.map(x => [x.code, x.is_public]));
    return (m.pilot === false && m.basic === true && m.pro === true) || J(m);
  });
  await expectErr('platform_set_plan_public: pilot refused', () => as('owner', `SELECT public.platform_set_plan_public('pilot', true)`), /MRS_INVALID.*pilot_public/);
  await expectErr('platform_set_plan_public: office admin → MRS_FORBIDDEN', () => as('admin', `SELECT public.platform_set_plan_public('pro', false)`), /MRS_FORBIDDEN/);
  await expectErr('platform_set_plan_public: anon → permission denied', () => as('anon', `SELECT public.platform_set_plan_public('pro', false)`), /permission denied/);
}

/* ------------------------------------------------------------------ 4. submit_platform_signup */
async function secSubmit() {
  section('4. submit_platform_signup (anon)');
  const before = (await q(`SELECT count(*)::int n FROM public.contact_messages`))[0].n;
  await check('anon sends: a PS- reference, the row is platform level, no office message', async () => {
    const r = await submit('anon', Object.assign({ antispam: SIG }, OK_ENTRY), IP(1));
    const row = (await q(`SELECT * FROM public.platform_signup_requests WHERE ref = $1`, [r.ref]))[0];
    const after = (await q(`SELECT count(*)::int n FROM public.contact_messages`))[0].n;
    return (/^PS-\d{6}$/.test(r.ref) && row && row.email === 'saad@example.com' && row.phone === '0551234567' && row.plan_code === 'pro'
      && row.status === 'new' && !('org_id' in row) && after === before) || J({ r, row, before, after });
  });
  await check('the audit trail has the insert (org_id NULL)', async () => {
    const r = await q(`SELECT org_id, action FROM public.audit_log WHERE table_name = 'platform_signup_requests'`);
    return (r.length >= 1 && r[0].org_id === null && r[0].action === 'INSERT') || J(r);
  });
  for (const [k, v, re] of [['office_name', 'x', /MRS_INVALID.*office_name/], ['contact_name', '', /MRS_REQUIRED.*contact_name/],
    ['phone', '12345', /MRS_INVALID.*phone/], ['email', 'nope', /MRS_INVALID.*email/], ['city', 'ج', /MRS_INVALID.*city/],
    ['plan_code', 'pilot', /MRS_INVALID.*plan_code/], ['plan_code', 'nosuch', /MRS_INVALID.*plan_code/], ['consent', false, /MRS_REQUIRED.*consent/]]) {
    await expectErr(`refused: ${k} = ${J(v)}`, () => submit('anon', Object.assign({}, OK_ENTRY, { [k]: v, phone: k === 'phone' ? v : '0559990001' })), re);
  }
  await expectErr('refused: an unknown key', () => submit('anon', Object.assign({}, OK_ENTRY, { org_id: A })), /MRS_/);
  await expectErr('anti-spam: the decoy filled → MRS_RATE_LIMITED try_later', () =>
    submit('anon', Object.assign({ antispam: { hp: 'http://spam', elapsedMs: 9000 } }, OK_ENTRY, { phone: '0559990002' }), IP(2)), /MRS_RATE_LIMITED.*try_later/);
  await expectErr('anti-spam: filled too fast → MRS_RATE_LIMITED try_later', () =>
    submit('anon', Object.assign({ antispam: { hp: '', elapsedMs: 300 } }, OK_ENTRY, { phone: '0559990003' }), IP(2)), /MRS_RATE_LIMITED.*try_later/);
  await check('idempotent: the same key replays the same reference (one row)', async () => {
    const key = 'b5100000-0000-4000-8000-0000000000aa';
    const p = Object.assign({ idempotencyKey: key }, OK_ENTRY, { phone: '0559990004', email: 'idem@example.com' });
    const r1 = await submit('anon', Object.assign({ antispam: SIG }, p), IP(3));
    const r2 = await submit('anon', Object.assign({ antispam: { hp: '', elapsedMs: 12000 } }, p), IP(3));
    const n = (await q(`SELECT count(*)::int n FROM public.platform_signup_requests WHERE phone = '0559990004'`))[0].n;
    return (r1.ref === r2.ref && r2.replayed === true && n === 1) || J({ r1, r2, n });
  });
  // 20261216009700: every limit refuses with the same 'try_later' (no hint which phone / e-mail was used)
  await check('per phone: the 4th request of the same phone within an hour is refused (MRS_RATE_LIMITED try_later, uniform)', async () => {
    for (let i = 0; i < 3; i++) await submit('anon', Object.assign({}, OK_ENTRY, { phone: '0558880001', email: 'p' + i + '@example.com' }));
    try { await submit('anon', Object.assign({}, OK_ENTRY, { phone: '0558880001', email: 'p9@example.com' })); return 'not refused'; }
    catch (e) { return (/MRS_RATE_LIMITED.*try_later/.test(errText(e)) && !/phone/.test(errText(e))) || errText(e); }
  });
  await check('per e-mail: the 4th request of the same e-mail within an hour is refused (MRS_RATE_LIMITED try_later, uniform)', async () => {
    for (let i = 0; i < 3; i++) await submit('anon', Object.assign({}, OK_ENTRY, { phone: '05588801' + (10 + i), email: 'same-mail@example.com' }));
    try { await submit('anon', Object.assign({}, OK_ENTRY, { phone: '0558880199', email: 'same-mail@example.com' })); return 'not refused'; }
    catch (e) { return (/MRS_RATE_LIMITED.*try_later/.test(errText(e)) && !/email/.test(errText(e))) || errText(e); }
  });
  await check('per IP (the contact form limit, 5 per 10 minutes): the 6th API request of one address is refused', async () => {
    let refusedAt = 0;
    for (let i = 0; i < 6; i++) {
      try { await submit('anon', Object.assign({ antispam: SIG }, OK_ENTRY, { phone: '05577700' + (10 + i), email: 'ip' + i + '@example.com' }), IP(77)); }
      catch (e) { if (/MRS_RATE_LIMITED.*try_later/.test(errText(e))) { refusedAt = i + 1; break; } throw e; }
    }
    return refusedAt === 6 || 'refused at ' + refusedAt;
  });
}

/* ------------------------------------------------------------------ 5. who reads */
async function secAccess() {
  section('5. the requests: platform admins only');
  for (const who of ['anon', 'admin']) {
    await expectErr(`${who} cannot SELECT platform_signup_requests`, () => as(who, `SELECT 1 FROM public.platform_signup_requests LIMIT 1`), /permission denied/);
    await expectErr(`${who} cannot INSERT into platform_signup_requests`, () =>
      as(who, `INSERT INTO public.platform_signup_requests (office_name, contact_name, phone, email, city) VALUES ('ab','ab','0551112222','a@b.cc','جدة')`), /permission denied/);
  }
  await expectErr('office admin: platform_list_signup_requests → MRS_FORBIDDEN', () => as('admin', `SELECT public.platform_list_signup_requests()`), /MRS_FORBIDDEN/);
  await expectErr('anon: platform_list_signup_requests → permission denied', () => as('anon', `SELECT public.platform_list_signup_requests()`), /permission denied/);
  await check('platform admin lists them newest first, with the plan name', async () => {
    const r = (await as('owner', `SELECT public.platform_list_signup_requests() r`))[0].r;
    const first = r[r.length - 1];
    return (r.length >= 5 && first.office_name === OK_ENTRY.office_name && first.plan_name_ar === 'احترافية'
      && new Date(r[0].created_at) >= new Date(first.created_at)) || J(r.slice(0, 2));
  });
  await check('platform admin changes the status (note kept) and filters by it', async () => {
    const id = (await q(`SELECT id FROM public.platform_signup_requests ORDER BY seq LIMIT 1`))[0].id;
    const r = (await as('owner', `SELECT public.platform_set_signup_request($1, 'contacted', 'اتصلنا به') r`, [id]))[0].r;
    const f = (await as('owner', `SELECT public.platform_list_signup_requests('contacted') r`))[0].r;
    return (r.status === 'contacted' && r.status_note === 'اتصلنا به' && f.length === 1 && f[0].id === id) || J({ r, f });
  });
  await expectErr('platform_set_signup_request: a bad status', () => as('owner', `SELECT public.platform_set_signup_request(gen_random_uuid(), 'done')`), /MRS_INVALID.*status/);
  await expectErr('platform_set_signup_request: unknown id', () => as('owner', `SELECT public.platform_set_signup_request(gen_random_uuid(), 'rejected')`), /MRS_NOT_FOUND.*request/);
  await check('grants: anon runs public_plans + submit_platform_signup only; the platform RPCs authenticated only', async () => {
    const r = await q(`SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') a, has_function_privilege('authenticated', p.oid, 'EXECUTE') u, p.prosecdef d
                         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
                         ('public_plans','submit_platform_signup','platform_list_signup_requests','platform_set_signup_request','platform_set_plan_public') ORDER BY 1`);
    const m = Object.fromEntries(r.map(x => [x.proname, [x.a, x.u, x.d]]));
    return (r.length === 5 && J(m.public_plans) === J([true, true, true]) && J(m.submit_platform_signup) === J([true, true, true])
      && ['platform_list_signup_requests', 'platform_set_signup_request', 'platform_set_plan_public'].every(k => J(m[k]) === J([false, true, true]))) || J(m);
  });
}

/* ------------------------------------------------------------------ 6. front end (static) */
function rd(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
function dict(file, ns) {
  let got = null;
  const ctx = { window: { MarsaI18n: { register: (n, d) => { if (n === ns) got = d; } } } };
  vm.runInNewContext(rd(file), ctx);
  return got;
}
async function secFront() {
  section('6. front end');
  const idx = rd('index.html'), home = rd('assets/js/home.js'), supa = rd('assets/js/supa.js');
  await check('index.html: the subscription dialog (fields, decoy, consent), supa.js before home.js, no office contact link', () => {
    const pos = ['assets/js/config.js', 'assets/js/i18n.js', 'assets/js/supa.js', 'assets/i18n/home.js', 'assets/js/home.js'].map(s => idx.indexOf('<script src="' + s + '"'));
    const fields = ['office_name', 'contact_name', 'phone', 'email', 'city', 'plan_code', 'notes', 'consent'].every(n => idx.includes('name="' + n + '"'));
    return (fields && /data-h-sub-dialog/.test(idx) && /data-hp/.test(idx) && pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1]))
      && !/href="contact\.html/.test(idx) && /data-h-subscribe/.test(idx)) || J({ fields, pos });
  });
  await check('index.html: «تسجيل الدخول» opens login.html without forcing a tab, from=platform for the way back', () =>
    (!/login\.html#staff" data-i18n="home\.login"/.test(idx) && (idx.match(/href="login\.html\?from=platform" data-i18n="home\.login"/g) || []).length === 2) || 'login');
  await check('home.js: no hard-coded price, plans from publicPlans, the request through submitPlatformSignup with form signals, «تعذّر الإرسال الآن» fallback', () =>
    (!/\b(499|1499|1,499)\b/.test(home) && !/contact\.html/.test(home) && /API\.publicPlans\(\)/.test(home) && /API\.submitPlatformSignup\(entry, \{ antispam: signals \}\)/.test(home)
      && /API\.armForm\(form\)/.test(home) && /t\('subErrSend'\)/.test(home) && /t\('onRequest'\)/.test(home) && !/innerHTML/.test(home.slice(home.indexOf('function renderPlans'), home.indexOf('function fillBrand')))
      && !/mailto:/.test(home)) || 'home.js');
  await check('supa.js: publicPlans / submitPlatformSignup (idempotent, form signals, no demo fallback) / platform calls exported', () =>
    (/rpc\('public_plans'\)/.test(supa) && /idemRpc\('submit_platform_signup', key, function \(k\) \{ return \{ payload: withKey\(base, k\) \}; \}\)/.test(supa)
      && /rpc\('platform_list_signup_requests'/.test(supa) && /rpc\('platform_set_signup_request'/.test(supa) && /rpc\('platform_set_plan_public'/.test(supa)
      && /publicPlans: publicPlans, submitPlatformSignup: submitPlatformSignup, platformListSignupRequests: platformListSignupRequests/.test(supa)) || 'supa.js');
  await check('home i18n: every new key in Arabic and English, «السعر عند الطلب» / «تعذّر الإرسال الآن», 0-9 digits only', () => {
    const d = dict('assets/i18n/home.js', 'home');
    const keys = ['onRequest', 'onRequestNote', 'subTitle', 'subOffice', 'subContact', 'subPhone', 'subEmail', 'subCity', 'subPlan', 'subPlanAny', 'subNotes',
      'subConsent', 'subSend', 'subDoneTitle', 'subDoneText', 'subErrSend', 'subErrBusy', 'subErrPhone', 'lUsersN', 'lTxAll', 'lStorageGb'];
    const miss = keys.filter(k => !d.ar[k] || !d.en[k]);
    return (miss.length === 0 && d.ar.onRequest === 'السعر عند الطلب' && /^تعذّر الإرسال الآن/.test(d.ar.subErrSend)
      && !/[٠-٩]/.test(J(d.ar))) || 'missing: ' + miss.join(', ');
  });
  await check('footer «تواصل معنا» (UI/UX quick wins): the same form with its own heading and lead (contactTitle / contactLead, ar + en), not «طلب اشتراك»', () => {
    const d = dict('assets/i18n/home.js', 'home');
    return (/data-h-subscribe data-h-contact data-i18n="home\.footContact"/.test(idx) && /openSubscribe\(a\.getAttribute\('data-plan'\) \|\| '', a\.hasAttribute\('data-h-contact'\)\)/.test(home)
      && /function setSubMode\(contact\)/.test(home) && d.ar.contactTitle === 'تواصل معنا' && !!d.en.contactTitle && !!d.ar.contactLead && !!d.en.contactLead) || 'contact mode';
  });
  await check('«اشترك الآن» (header, menu, hero) opens the subscription form, #pricing kept as the no-script way; «اختر باقتك» still scrolls to the plans (owner 2026-12-15)', () => {
    const starts = idx.match(/<a [^>]*data-i18n="home\.(?:start|ctaMain)"[^>]*>/g) || [];
    return (starts.length === 3 && starts.every(a => /href="#pricing"/.test(a) && /data-h-subscribe/.test(a))
      && /<a class="h-btn h-btn-light" href="#pricing" data-i18n="home\.bandCta">/.test(idx)) || J(starts);
  });
  await check('a plan picked on a card while the plan list is not read: «الباقة المطلوبة: …» in «ملاحظات» (plan_code stays null); the thank-you text says the sign-in link follows activation', () => {
    const d = dict('assets/i18n/home.js', 'home');
    return (/function keepPlanInNotes\(plan\)/.test(home) && /keepPlanInNotes\(plan \|\| ''\);/.test(home) && /\(plansState === 'ready' && PLANS \? PLANS : \[\]\)/.test(home)
      && /\{plan\}/.test(d.ar.subPlanNote) && /\{plan\}/.test(d.en.subPlanNote)
      && /\{ref\}/.test(d.ar.subDoneText) && /رابط الدخول/.test(d.ar.subDoneText) && /\{ref\}/.test(d.en.subDoneText) && /sign-in link/.test(d.en.subDoneText)) || 'plan note / done text';
  });
  await check('index.html says in plain words: the platform is the system, each office gets its own workspace (hero line + FAQ, ar + en)', () => {
    const d = dict('assets/i18n/home.js', 'home');
    return (/data-i18n-html="home\.whatIs"><span data-brand>/.test(idx) && /data-i18n="home\.q6"/.test(idx) && /data-i18n="home\.a6"/.test(idx)
      && /<span data-brand><\/span>/.test(d.ar.whatIs) && /<span data-brand><\/span>/.test(d.en.whatIs) && /مساحة عمل/.test(d.ar.whatIs) && /workspace/.test(d.en.whatIs)
      && !!d.ar.q6 && !!d.en.q6 && /مساحة عمل/.test(d.ar.a6) && /workspace/.test(d.en.a6) && idx.includes('data-i18n="home.a6">' + d.ar.a6 + '<')) || 'whatIs';
  });
  const ph = rd('platform.html'), pj = rd('assets/js/platform.js');
  await check('platform.html «طلبات الاشتراك» card + platform.js list / status / plan visibility, a clear message before the migration', () =>
    (/data-pf-signups-card/.test(ph) && /<tbody data-pf-signups>/.test(ph) && /api\.platformListSignupRequests\(/.test(pj) && /api\.platformSetSignupRequest\(/.test(pj)
      && /api\.platformSetPlanPublic\(/.test(pj) && /tr\('featureNotReady'\)/.test(pj) && /loadSignups\(\), loadSubs\(\)/.test(pj)) || 'platform');
  await check('platform i18n: the new keys in Arabic and English', () => {
    const src = rd('assets/i18n/platform.js');
    const ctx = { window: { MarsaI18n: { register: () => {} } } };
    // the dictionary registers {ar, en} objects built in the file: read both through a stub that captures them
    let reg = null; ctx.window.MarsaI18n.register = (n, x) => { reg = x; };
    vm.runInNewContext(src, ctx);
    const keys = ['signupsTitle', 'signupsEmpty', 'signup_new', 'signup_contacted', 'signup_converted', 'signup_rejected', 'planPublic', 'planShow', 'planHide', 'featureNotReady', 'signupNotePrefix'];
    const miss = keys.filter(k => !reg || !reg.ar[k] || !reg.en[k]);
    return miss.length === 0 || 'missing: ' + miss.join(', ');
  });
  const aj = rd('assets/js/admin.js');
  await check('admin.js «روابط الدخول»: staff + client links of login.html, a copy button each, the office name from the settings', () =>
    (/function loginLinksCard\(o\)/.test(aj) && /out\.appendChild\(loginLinksCard\(o\)\)/.test(aj) && /row\('adm-login-staff', t\('login_link_staff', \{ office: office \}\), 'staff'\)/.test(aj)
      && /row\('adm-login-client', t\('login_link_client', \{ office: office \}\), 'client'\)/.test(aj) && /copyText\(input\)/.test(aj)
      && /new URL\('login\.html#' \+ hash, location\.href\)/.test(aj)) || 'admin.js');
  await check('admin i18n: the login-link texts in Arabic and English', () => {
    const d = dict('assets/i18n/admin.js', 'admin');
    const keys = ['login_links_title', 'login_links_sub', 'login_link_staff', 'login_link_client', 'login_links_hint'];
    const miss = keys.filter(k => !d.ar[k] || !d.en[k]);
    return (miss.length === 0 && d.ar.login_links_title === 'روابط الدخول') || 'missing: ' + miss.join(', ');
  });
  await check('auth.js: from=platform sends «العودة إلى الموقع» back to index.html (login.html keeps office.html by default)', () =>
    (/query\.from === 'platform'\) \$\$\('\.lg-back'\)\.forEach\(function \(a\) \{ a\.setAttribute\('href', 'index\.html'\); \}\)/.test(rd('assets/js/auth.js'))
      && /class="lg-back" href="office\.html"/.test(rd('login.html'))) || 'auth.js');
}

(async () => {
  try {
    await secFile();
    await secPreflight();
    db = await freshDb();
    await db.exec(FIXTURES);
    await secPlans();
    await secSubmit();
    await secAccess();
    await secFront();
  } catch (e) { fail('run', errText(e)); }
  console.log('\n' + (nFail ? 'FAILED — ' : 'OK — ') + nPass + ' passed, ' + nFail + ' failed');
  if (nFail) { fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
})();
