#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 2 «سجل الحاويات»: free days per shipping line, the last free day of each container, the agent's
  confirmation, extension terms, the register reader: migration 20261224000100_creg_free_time.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Every number here (free days, amounts) is INVENTED for the test; no shipping line's real terms.

  Covers: file conventions + all_migrations.sql; preflight; an existing database + re-run on itself; the rules (owner +
  reason, codes from status_labels, agent party, overlap, ranges, source + date required, hidden not deleted, no direct
  write); the date math (Riyadh day edge, discharge day counted or not, gate-out start, most specific rule, no rule); agent
  vs computed (earlier date planned, yellow until written, frozen original + admin correction, recompute only on a press);
  extension terms (staff) vs charges (finance only); the register reader (branch scope, org, portal, anon, totals = rows,
  line containers only, search, tiles, pages); the settings; export keys; return_deadline / stage / Daftra / messages untouched.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/creg-free-time-sql-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const MIG_DIR = path.join(SUPA, 'migrations');
const MIG = '20261224000100_creg_free_time.sql';
const PREV = '20261223000100_remove_test_wording.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);
const SRC = fs.readFileSync(MIG_FILE, 'utf8');

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in creg-free-time-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org
const B = 'c4e60000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'c4e60000-0000-4000-8000-0000000000b1';
const CL_B = 'c4e60000-0000-4000-8000-0000000000b3';
const U = {
  admin: 'c4ef0000-0000-4000-8000-000000000001',   // admin of A (org-wide): the owner
  acc: 'c4ef0000-0000-4000-8000-000000000002',     // accountant of A (org-wide): staff, finance writer, not a transport writer
  jed: 'c4ef0000-0000-4000-8000-000000000003',     // clearance_staff of A, JED (transport writer, not finance)
  dmm: 'c4ef0000-0000-4000-8000-000000000004',     // clearance_staff of A, DMM only
  portal: 'c4ef0000-0000-4000-8000-000000000005',  // client user of CLIENT_A
  staffB: 'c4ef0000-0000-4000-8000-000000000006',  // admin of B
  admJed: 'c4ef0000-0000-4000-8000-000000000007'   // branch_manager of A, JED (not the org owner)
};

/* ------------------------------------------------------------------ helpers */
let db;
async function asRole(who, fn) {
  if (who === 'anon') {
    await db.exec(`SET ROLE anon; SELECT set_config('request.jwt.claims', '{"role":"anon"}', false);`);
  } else {
    if (!U[who]) throw new Error('unknown user ' + who);
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: U[who], role: 'authenticated', aal: 'aal2' })]);
    await db.exec(`SET ROLE authenticated;`);
  }
  try { return await fn(); }
  finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
}
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
const as = (who, sql, params) => asRole(who, () => q(sql, params));
const one = async (sql, params) => (await q(sql, params))[0];
const errText = e => (e && (e.message + ' ' + (e.detail || '') + ' ' + (e.hint || ''))) || String(e);
const J = x => JSON.stringify(x);
async function check(name, fn) {
  try {
    const r = await fn();
    if (typeof r === 'string') fail(name, r);
    else if (r === false || r === null || r === 0 || r === undefined) fail(name, 'assertion false');
    else pass(name);
  } catch (e) { fail(name, 'threw: ' + errText(e) + '\n        ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
}
async function code(fn) {
  try { await fn(); return 'ok'; } catch (e) {
    const m = e.message || '';
    if (/^MRS_/.test(m)) return m + (e.detail ? ' ' + e.detail : '');
    let x = m.match(/violates check constraint "([^"]+)"/); if (x) return 'chk:' + x[1];
    if (/row-level security/.test(m)) return 'rls';
    if (/permission denied/.test(m)) return 'perm';
    return errText(e);
  }
}
const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
async function freshDb(upTo) {
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => (!upTo || f < upTo) && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  return d;
}
async function withDb(d, fn) { const saved = db; db = d; try { return await fn(); } finally { db = saved; } }
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
const TODAY = `(now() AT TIME ZONE 'Asia/Riyadh')::date`;
const today = async () => (await one(`SELECT ${TODAY}::text d`)).d;
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

function iso(prefix4, six) {
  const v = prefix4 + six;
  const L = [10, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35, 36, 37, 38];
  let s = 0;
  for (let i = 0; i < 10; i++) { const c = v[i]; const n = /[0-9]/.test(c) ? +c : L[c.charCodeAt(0) - 65]; s += n * (1 << i); }
  return v + String((s % 11) % 10);
}
let ctrSeq = 0, blSeq = 0, agSeq = 0;
const nextCtr = () => iso('TSTU', String(610000 + (++ctrSeq)));
const nextBl = () => 'TESTBLCR' + String(500000 + (++blSeq));

const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@creg.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.acc}','acc'),('${U.jed}','jed'),('${U.dmm}','dmm'),('${U.portal}','portal'),
      ('${U.staffB}','staffb'),('${U.admJed}','admjed')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@creg.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'creg-org-b', 'مؤسسة ب', 'Creg org B', 'CRB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone) VALUES ('${CL_B}', '${B}', 'business', 'تجريبي — عميل ب', 'Client B Co', '0509990000');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'),
    ('${U.staffB}', '${B}', NULL, 'admin'), ('${U.admJed}', '${A}', '${JED}', 'branch_manager');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;

async function agent(o) {
  const x = Object.assign({ org: A, name: 'تجريبي — وكيل ' + (++agSeq), kinds: ['shipping_agent'], email: null }, o || {});
  return (await one(`INSERT INTO public.parties (org_id, kinds, name_ar, name_en, email) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [x.org, x.kinds, x.name, 'Test agent ' + agSeq, x.email])).id;
}
// a sea import transaction with containers and a primary B/L of agent `ag`
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, n: 1, mode: 'sea', type: '40ft', port: 'SAJED', ag: null, cargo: 'container' }, o || {});
  const tx = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, port_code) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, ref`,
    [x.org, x.branch, x.client, x.operation || 'import', x.mode, x.port]);
  
  let bl = null;
  if (x.ag !== undefined) {
    const no = nextBl();
    bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number, shipping_agent_id) VALUES ($1, $2, $3) RETURNING id`, [x.org, no, x.ag])).id;
    await q(`INSERT INTO public.transaction_bls (transaction_id, bl_id, org_id, is_primary) VALUES ($1, $2, $3, true)`, [tx.id, bl, x.org]);
  }
  const ctrs = [];
  for (let i = 0; i < x.n; i++) {
    ctrs.push(await one(`INSERT INTO public.containers (org_id, transaction_id, container_no, container_type, return_deadline)
                         VALUES ($1, $2, $3, $4, $5) RETURNING id, container_no, return_deadline::text`, [x.org, tx.id, nextCtr(), x.type, x.deadline || null]));
  }
  // a Ro-Ro transaction never gets containers through the app; forced here (triggers off) to prove the reader excludes it
  if (x.cargo !== 'container') {
    await db.exec(`SET session_replication_role = replica`);
    try { await q(`UPDATE public.transactions SET cargo_unit_type = $2, chassis_no = 'TESTCHASSIS0001' WHERE id = $1`, [tx.id, x.cargo]); }
    finally { await db.exec(`SET session_replication_role = origin`); }
  }
  return { id: tx.id, ref: tx.ref, bl, ctrs, org: x.org };
}
const saveRule = (who, rule, reason, org) => rpc(who || 'admin', `SELECT public.save_free_time_rule($1, $2, $3) r`, [org || A, rule, reason === undefined ? 'من تعميم الوكيل' : reason]);
const ruleOf = (ag, o) => Object.assign({ agent_party_id: ag, kind: 'combined', free_days: 5, counts_discharge_day: true, start_event: 'discharge',
  source_text: 'تعميم اختبار رقم 1', seen_on: '2026-11-01' }, o || {});
const discharge = (who, c, p) => rpc(who || 'jed', `SELECT public.set_container_discharge($1, $2) r`, [c, p]);
const agentLfd = (who, c, p) => rpc(who || 'jed', `SELECT public.set_container_agent_lfd($1, $2) r`, [c, p]);
const recompute = (who, c, reason) => rpc(who || 'jed', `SELECT public.recompute_container_lfd($1, $2) r`, [c, reason === undefined ? 'تغيّرت القاعدة' : reason]);
const register = (who, f, org) => rpc(who || 'jed', `SELECT public.containers_register($1, $2) r`, [org || A, f || {}]);
const txFt = (who, tx) => rpc(who || 'jed', `SELECT public.tx_free_time($1) r`, [tx]);
const ctrOf = (res, id) => res.items.find(x => x.id === id);

/* ================================================================== 1. file */
async function secFile() {
  section('1. file conventions + all_migrations.sql');
  await check('encoding guard, preflight on 20261223000100, schema_versions row, no BEGIN/COMMIT, down-path, search_path pinned on every function, public RPCs SECURITY DEFINER', () => {
    const heads = SRC.match(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g) || [];
    const bad = heads.filter(h => !/SET search_path = ''/.test(h));
    const pub = heads.filter(h => /FUNCTION public\./.test(h));
    return (/ENCODING ERROR/.test(SRC) && /version = '20261223000100'/.test(SRC) && /VALUES \('20261224000100', 'creg_free_time'\)/.test(SRC)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(SRC) && /Down-path:/.test(SRC) && bad.length === 0 && pub.length === 13
      && pub.every(h => /SECURITY DEFINER/.test(h))) || J({ n: heads.length, bad: bad.map(b => b.slice(0, 80)), pub: pub.length });
  });
  await check('value lists are status_labels rows checked by triggers, never CHECK (x IN …) lists; no number from the study is seeded (no INSERT INTO free_time_rules)', () => {
    const c = SRC.replace(/--.*$/gm, '');
    const outside = c.replace(/AS \$\$[\s\S]*?\$\$;/g, '');
    const lists = (c.match(/CHECK \(\s*\w+ IN \(/g) || []);
    // the only IN-lists allowed: the report_exports CHECK (re-created) — never a code of this phase
    return (lists.length === 1 && /report_exports_report_check\s+CHECK \(report IN/.test(c) && !/INSERT INTO public\.free_time_rules/.test(outside)
      && /app\.is_code\('free_time_kind'/.test(c) && /app\.is_code\('free_time_start_event'/.test(c) && /app\.is_code\('agent_confirm_kind'/.test(c)
      && /app\.is_code\('extension_type'/.test(c)) || J(lists);
  });
  await check('re-created functions name their source and mark the changed lines «CR»; their other lines are the source verbatim', () => {
    const src = (f, name) => {
      const t = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      const i = t.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
      return t.slice(i, t.indexOf('\n$$;', i)).split('\n');
    };
    const bad = [];
    for (const [f, name] of [['20261219000100_tx_transport.sql', 'app.rpt_export_keys'], ['20261222000100_tx_email_intake.sql', 'app.convert_delete_tables']]) {
      const a = src(f, name), b = src(MIG, name);
      const strip = l => l.replace(/\s+--\s*(CR|TTS|EM|SG|FEE|AR|IB|SA|AO|PAY|L7)\b.*$/, '').trimEnd();
      const extra = b.filter(l => !a.map(strip).includes(strip(l)));
      const lost = a.map(strip).filter(l => !b.map(strip).includes(l));
      if (!extra.every(l => /-- CR/.test(l)) || lost.length) bad.push({ name, extra, lost });
    }
    return (bad.length === 0 && /-- from 20261219000100_tx_transport\.sql \(latest\), lines changed are marked «CR»/.test(SRC)
      && /-- from 20261222000100_tx_email_intake\.sql \(latest\), lines changed are marked «CR»/.test(SRC)) || J(bad);
  });
  await check('nothing in the file sends, moves a stage or touches Daftra / billing / messages / containers.return_deadline', () => {
    // the conversion list names every table (deleted at a conversion), so it is left out of this scan
    const c = SRC.replace(/--.*$/gm, '').replace(/CREATE OR REPLACE FUNCTION app\.convert_delete_tables\(\)[\s\S]*?\n\$\$;/, '');
    return (!/msg_outbound|msg_jobs|daftra_|billing_intents|net\.http|operational_status\s*=\s*'|UPDATE public\.containers|UPDATE public\.transactions/i.test(c)
      && !/\bDELETE\s+FROM\b/i.test(c) && !/\bTRUNCATE\b/i.test(c) && !/DROP\s+(TABLE|FUNCTION)/i.test(c)) || 'forbidden statement';
  });
  // later phases (each has its own suite) follow it, in order
  const LATER_PHASES = ['20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => {
    const later = migFiles().filter(f => f > MIG);
    return (migFiles().includes(MIG) && later.every(f => LATER_PHASES.includes(f))) || 'later ' + J(later);
  });
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    let body = all.slice(i + h.length);
    const nx = body.indexOf('\n-- ===== migrations/');
    if (nx >= 0) body = body.slice(0, nx);
    return (i > 0 && body.trim() === SRC.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, all.indexOf('DO $guard$')).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ================================================================== 2. preflight + existing database + re-run */
async function catalog() {
  const fns = await q(`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                              md5(p.prosrc) h, coalesce(p.proacl::text, '') acl, p.prosecdef d, coalesce(p.proconfig::text, '') c
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app','public') ORDER BY 1`);
  const idx = (await q(`SELECT indexname || ':' || md5(indexdef) x FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const con = (await q(`SELECT conrelid::regclass::text || '.' || conname || ':' || md5(pg_get_constraintdef(oid)) x FROM pg_constraint
                         WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT tablename || '.' || policyname || ':' || md5(coalesce(qual, '') || coalesce(with_check, '')) x FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const trg = (await q(`SELECT tgrelid::regclass::text || '.' || tgname x FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar FROM public.status_labels ORDER BY 1`)).map(x => Object.values(x)[0]);
  const grants = (await q(`SELECT table_name || ':' || grantee || ':' || privilege_type x FROM information_schema.role_table_grants WHERE table_schema = 'public' ORDER BY 1`)).map(x => x.x);
  return { fns, idx, con, pol, trg, labels, grants };
}
async function secExisting() {
  section('2. preflight; an existing database; re-run on itself');
  const d0 = await freshDb(PREV);
  await withDb(d0, async () => {
    let msg = 'ok';
    try { await d0.exec(SRC); } catch (e) { msg = e.message; }
    await check('without remove_test_wording: exact preflight message, nothing created', async () =>
      (msg.startsWith('CREG FREE TIME preflight: apply remove_test_wording (20261223000100) first')
        && (await one(`SELECT to_regclass('public.free_time_rules') IS NULL n`)).n) || msg);
  });
  await d0.close();
  const d = await freshDb(MIG);
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const ag = await agent();
    const t = await mkTx({ ag, deadline: '2026-12-01' });
    const before = await q(`SELECT id, return_deadline::text, return_status, updated_at FROM public.containers ORDER BY id`);
    await d.exec(SRC);
    await check('an existing container keeps every field; no free-time row is invented; the register shows it with «no last free day»', async () => {
      const after = await q(`SELECT id, return_deadline::text, return_status, updated_at FROM public.containers ORDER BY id`);
      const r = await register('jed');
      const x = ctrOf(r, t.ctrs[0].id);
      return (J(before) === J(after) && (await one(`SELECT count(*)::int n FROM public.container_free_time`)).n === 0
        && x && x.free_time === null && x.flags.no_lfd === true) || J({ x });
    });
    const c1 = await catalog();
    await d.exec(SRC);
    const c2 = await catalog();
    await check('re-run on itself: identical catalog (functions + privileges, indexes, constraints, policies, triggers, labels, grants)', () => {
      const diff = Object.keys(c1).filter(k => J(c1[k]) !== J(c2[k]));
      return diff.length === 0 || 'differs: ' + diff.join(', ');
    });
  });
  await d.close();
}

/* ================================================================== 3. the rules */
let AG1, AG2;
async function secRules() {
  section('3. the free-day rules (settings: owner + reason, source + date)');
  AG1 = await agent(); AG2 = await agent();
  const yard = await agent({ kinds: ['yard'] });
  await check('seeded empty: no rule exists before the owner adds one', async () => (await one(`SELECT count(*)::int n FROM public.free_time_rules`)).n === 0);
  await check('only the org owner writes: clearance staff / branch manager / accountant / other org / portal / anon refused', async () => {
    const r = await Promise.all(['jed', 'admJed', 'acc', 'staffB', 'portal'].map(w => code(() => saveRule(w, ruleOf(AG1)))));
    const a = await code(() => as('anon', `SELECT public.save_free_time_rule($1, '{}', 'x') r`, [A]));
    return (r.every(x => x === 'MRS_FORBIDDEN owner_only') && a === 'perm') || J({ r, a });
  });
  await check('reason, source and the date seen are required; the date seen cannot be in the future', async () => {
    const future = addDays(await today(), 2);
    const r = [await code(() => saveRule('admin', ruleOf(AG1), '  ')),
      await code(() => saveRule('admin', ruleOf(AG1, { source_text: '' }))),
      await code(() => saveRule('admin', ruleOf(AG1, { seen_on: null }))),
      await code(() => saveRule('admin', ruleOf(AG1, { seen_on: future })))];
    return J(r) === J(['MRS_NOTE_REQUIRED reason', 'MRS_REQUIRED source_text', 'MRS_REQUIRED seen_on', 'MRS_INVALID seen_on']) || J(r);
  });
  await check('codes come from the settings rows; the party must be a shipping agent of the org; days 0..365 whole', async () => {
    const r = [await code(() => saveRule('admin', ruleOf(AG1, { kind: 'storage' }))),
      await code(() => saveRule('admin', ruleOf(AG1, { start_event: 'arrival' }))),
      await code(() => saveRule('admin', ruleOf(yard))),
      await code(() => saveRule('admin', ruleOf(AG1, { free_days: 366 }))),
      await code(() => saveRule('admin', ruleOf(AG1, { free_days: 2.5 }))),
      await code(() => saveRule('admin', ruleOf(AG1, { free_days: '5' }))),
      await code(() => saveRule('admin', ruleOf(AG1, { counts_discharge_day: 'yes' }))),
      await code(() => saveRule('admin', ruleOf(AG1, { port_code: 'XXNOPE' }))),
      await code(() => saveRule('admin', ruleOf(AG1, { surprise: 1 })))];
    return J(r) === J(['MRS_INVALID kind', 'MRS_INVALID start_event', 'MRS_INVALID agent_party_id', 'MRS_INVALID free_days', 'MRS_INVALID free_days',
      'MRS_REQUIRED free_days', 'MRS_REQUIRED counts_discharge_day', 'MRS_INVALID port_code', 'MRS_INVALID unknown_key']) || J(r);
  });
  await check('a new value in the settings list (status_labels) is accepted without a migration', async () => {
    await q(`INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES ('free_time_kind', 'test_kind_x', 9, 'نوع اختبار', 'Test kind', false)`);
    const r = await saveRule('admin', ruleOf(AG2, { kind: 'test_kind_x' }));
    const h = await rpc('admin', `SELECT public.set_free_time_rule_active($1, false, 'اختبار فقط') r`, [r.id]);
    await q(`DELETE FROM public.status_labels WHERE domain = 'free_time_kind' AND code = 'test_kind_x'`).catch(() => null);
    return (r.kind === 'test_kind_x' && h.is_active === false) || J(r);
  });
  let R1;
  await check('the owner saves a rule (source + date kept, reason in the trail); staff of every branch read it; a portal client / other org cannot', async () => {
    R1 = await saveRule('admin', ruleOf(AG1, { line_label: 'خط اختبار', notes: 'أرقام مخترعة للاختبار' }));
    const lj = await rpc('jed', `SELECT public.list_free_time_rules($1, '{}') r`, [A]);
    const ld = await rpc('dmm', `SELECT public.list_free_time_rules($1, '{}') r`, [A]);
    const p = await code(() => rpc('portal', `SELECT public.list_free_time_rules($1, '{}') r`, [A]));
    const b = await code(() => rpc('staffB', `SELECT public.list_free_time_rules($1, '{}') r`, [A]));
    const raw = await as('portal', `SELECT count(*)::int n FROM public.free_time_rules`);
    const aud = await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'free_time_rules' AND row_id = $1`, [R1.id]).catch(() => ({ n: -1 }));
    return (R1.source_text === 'تعميم اختبار رقم 1' && R1.seen_on === '2026-11-01' && R1.free_days === 5 && lj.items.some(x => x.id === R1.id)
      && ld.items.some(x => x.id === R1.id && x.change_reason === 'من تعميم الوكيل') && lj.can_edit === false && p === 'MRS_FORBIDDEN organization'
      && b === 'MRS_FORBIDDEN organization' && raw[0].n === 0 && aud.n >= 1) || J({ R1, p, b, raw, aud });
  });
  await check('two active rules for the same agent / port / type / kind over overlapping dates are refused; a later period or another port is fine', async () => {
    const a = await code(() => saveRule('admin', ruleOf(AG1)));
    const b = await code(() => saveRule('admin', ruleOf(AG1, { valid_from: '2027-01-01' })));
    await rpc('admin', `SELECT public.save_free_time_rule($1, $2, 'فترة') r`, [A, Object.assign(ruleOf(AG1, { line_label: 'خط اختبار' }), { id: R1.id, valid_to: '2026-12-31' })]);
    const c = await code(() => saveRule('admin', ruleOf(AG1, { valid_from: '2027-01-01', free_days: 7 })));
    const d = await code(() => saveRule('admin', ruleOf(AG1, { port_code: 'SADMM', free_days: 9 })));
    return (a === 'MRS_INVALID rule_overlap' && b === 'MRS_INVALID rule_overlap' && c === 'ok' && d === 'ok') || J({ a, b, c, d });
  });
  await check('no direct write: INSERT / UPDATE / DELETE on the rules are refused to every API role (hidden through is_active, never deleted)', async () => {
    const i = await code(() => as('admin', `INSERT INTO public.free_time_rules (org_id, agent_party_id, kind, free_days, counts_discharge_day, start_event, source_text, seen_on, change_reason)
                                            VALUES ($1, $2, 'combined', 1, true, 'discharge', 'xxx', '2026-11-01', 'x')`, [A, AG1]));
    const u = await code(() => as('admin', `UPDATE public.free_time_rules SET free_days = 1 WHERE id = $1`, [R1.id]));
    const dl = await code(() => as('admin', `DELETE FROM public.free_time_rules WHERE id = $1`, [R1.id]));
    return (i === 'perm' && u === 'perm' && dl === 'perm') || J({ i, u, dl });
  });
}

/* ================================================================== 4. the date math */
let T1, T2;
async function secMath() {
  section('4. the last free day: Riyadh day, discharge day counted or not, gate-out start, most specific rule, no rule');
  await check('app.creg_compute_lfd: counted → start + days − 1; not counted → start + days; NULL in → NULL', async () => {
    const r = await one(`SELECT app.creg_compute_lfd('2026-11-11', 5, true)::text a, app.creg_compute_lfd('2026-11-11', 5, false)::text b,
                                app.creg_compute_lfd(NULL, 5, true) c, app.creg_compute_lfd('2026-11-11', 0, false)::text d`);
    return (r.a === '2026-11-15' && r.b === '2026-11-16' && r.c === null && r.d === '2026-11-11') || J(r);
  });
  T1 = await mkTx({ ag: AG1, n: 3, deadline: '2026-12-20' });
  await check('Riyadh midnight edge: discharge 21:00Z is the next Saudi day (counted: 5 days → +4); the rule is frozen with its source', async () => {
    const r = await discharge('jed', T1.ctrs[0].id, { discharged_at: '2026-11-10T21:00:00Z', discharge_source: 'agent_notice' });
    return (r.computed_lfd === '2026-11-15' && r.plan_lfd === '2026-11-15' && r.original_lfd === '2026-11-15' && r.lfd_conflict === false
      && r.rule.source_text === 'تعميم اختبار رقم 1' && r.rule.seen_on === '2026-11-01' && r.rule.start_day === '2026-11-11' && r.rule.free_days === 5) || J(r);
  });
  await check('20:59Z is still the same Saudi day', async () => {
    const r = await discharge('jed', T1.ctrs[1].id, { discharged_at: '2026-11-10T20:59:00Z' });
    return r.computed_lfd === '2026-11-14' || J(r);
  });
  await check('a more specific rule wins (the port of the transaction, then the container type); the discharge day not counted', async () => {
    await saveRule('admin', ruleOf(AG1, { port_code: 'SAJED', container_type: '40ft', free_days: 3, counts_discharge_day: false, source_text: 'تعميم اختبار رقم 2', valid_to: '2026-12-31' }));
    const r = await discharge('jed', T1.ctrs[2].id, { discharged_at: '2026-11-10T09:00:00+03:00' });
    return (r.computed_lfd === '2026-11-13' && r.rule.source_text === 'تعميم اختبار رقم 2') || J(r);
  });
  await check('a gate-out rule counts from the container gate-out; no gate-out yet → no date (never a guess)', async () => {
    const t = await mkTx({ ag: AG2, n: 1 });
    await saveRule('admin', ruleOf(AG2, { kind: 'detention', start_event: 'gate_out', free_days: 4, counts_discharge_day: true, source_text: 'تعميم اختبار رقم 3' }));
    const a = await discharge('jed', t.ctrs[0].id, { discharged_at: '2026-11-01T08:00:00+03:00' });
    await q(`UPDATE public.containers SET gate_out_at = '2026-11-05T23:30:00+03:00' WHERE id = $1`, [t.ctrs[0].id]);
    const b = await recompute('jed', t.ctrs[0].id);
    return (a.computed_lfd === null && a.rule.start_event === 'gate_out' && b.computed_lfd === '2026-11-08' && b.last_reason === 'تغيّرت القاعدة') || J({ a, b });
  });
  await check('no rule for the agent (or no agent on the B/L) → no date, shown «لا قاعدة» (rule null)', async () => {
    const t = await mkTx({ ag: await agent(), n: 1 });
    const t2 = await mkTx({ ag: null, n: 1 });
    const a = await discharge('jed', t.ctrs[0].id, { discharged_at: '2026-11-10T08:00:00+03:00' });
    const b = await discharge('jed', t2.ctrs[0].id, { discharged_at: '2026-11-10T08:00:00+03:00' });
    return (a.computed_lfd === null && a.rule === null && a.plan_lfd === null && b.rule === null) || J({ a, b });
  });
  await check('the container\'s own B/L agent comes before the transaction\'s primary B/L agent', async () => {
    const t = await mkTx({ ag: null, n: 1 });
    const bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number, shipping_agent_id) VALUES ($1, $2, $3) RETURNING id`, [A, nextBl(), AG1])).id;
    await q(`INSERT INTO public.transaction_bls (transaction_id, bl_id, org_id, is_primary) VALUES ($1, $2, $3, false)`, [t.id, bl, A]);
    await q(`UPDATE public.containers SET bl_id = $2 WHERE id = $1`, [t.ctrs[0].id, bl]);
    const r = await discharge('jed', t.ctrs[0].id, { discharged_at: '2026-11-10T08:00:00+03:00' });
    return (r.rule && r.rule.agent_party_id === AG1) || J(r);
  });
  await check('who writes: transport writers of the branch; accountant / other branch / portal / other org refused; future discharge / unknown source / a document of another transaction refused', async () => {
    const c = T1.ctrs[0].id;
    const r = [await code(() => discharge('acc', c, { discharged_at: '2026-11-10T08:00:00Z' })),
      await code(() => discharge('dmm', c, { discharged_at: '2026-11-10T08:00:00Z' })),
      await code(() => discharge('portal', c, { discharged_at: '2026-11-10T08:00:00Z' })),
      await code(() => discharge('staffB', c, { discharged_at: '2026-11-10T08:00:00Z' })),
      await code(() => discharge('jed', c, { discharged_at: '2099-01-01T08:00:00Z' })),
      await code(() => discharge('jed', c, { discharged_at: '2026-11-10T21:00:00Z', discharge_source: 'pigeon' })),
      await code(() => discharge('jed', c, { discharged_at: '2026-11-10T21:00:00Z', document_id: '00000000-0000-4000-8000-000000000999' }))];
    return J(r) === J(['MRS_FORBIDDEN role', 'MRS_NOT_FOUND container', 'MRS_NOT_FOUND container', 'MRS_NOT_FOUND container', 'MRS_INVALID discharged_at',
      'MRS_INVALID discharge_source', 'MRS_INVALID document_id']) || J(r);
  });
}

/* ================================================================== 5. agent vs computed, original, recompute */
async function secAgent() {
  section('5. agent vs computed: the earlier date planned, yellow until written; frozen original; recompute only on a press');
  const c = T1.ctrs[0].id;   // computed 2026-11-15
  await check('agent earlier (verbal) → plan = agent date, conflict (yellow); original stays the first plan date', async () => {
    const r = await agentLfd('jed', c, { agent_lfd: '2026-11-13', confirm_kind: 'verbal', note: 'اتصال هاتفي' });
    return (r.plan_lfd === '2026-11-13' && r.lfd_conflict === true && r.confirmed === false && r.original_lfd === '2026-11-15'
      && r.computed_lfd === '2026-11-15' && r.agent_confirmed_by_name === 'jed') || J(r);
  });
  await check('agent later, verbal → plan = the computed (earlier) date, yellow; the same date confirmed in writing → plan = the agent\'s written date, green (the computed date still shown)', async () => {
    const v = await agentLfd('jed', c, { agent_lfd: '2026-11-18', confirm_kind: 'verbal' });
    const r = await agentLfd('jed', c, { agent_lfd: '2026-11-18', confirm_kind: 'written' });
    return (v.plan_lfd === '2026-11-15' && v.lfd_conflict === true && r.plan_lfd === '2026-11-18' && r.lfd_conflict === false && r.confirmed === true
      && r.computed_lfd === '2026-11-15' && r.original_lfd === '2026-11-15') || J({ v, r });
  });
  await check('agent equal + written → green; equal + verbal → green (the dates agree); different + verbal → yellow on the earlier date; cleared → back to computed', async () => {
    const a = await agentLfd('jed', c, { agent_lfd: '2026-11-15', confirm_kind: 'written' });
    const b = await agentLfd('jed', c, { agent_lfd: '2026-11-15', confirm_kind: 'portal' });
    const d = await agentLfd('jed', c, { agent_lfd: '2026-11-17', confirm_kind: 'verbal' });
    const x = await agentLfd('jed', c, { agent_lfd: null });
    return (a.lfd_conflict === false && b.lfd_conflict === false && d.lfd_conflict === true && d.plan_lfd === '2026-11-15'
      && x.agent_lfd === null && x.agent_confirm_kind === null && x.lfd_conflict === false
      && x.plan_lfd === '2026-11-15') || J({ a, b, d, x });
  });
  await check('an agent date needs the kind of confirmation; an unknown kind is refused', async () => {
    const a = await code(() => agentLfd('jed', c, { agent_lfd: '2026-11-15' }));
    const b = await code(() => agentLfd('jed', c, { agent_lfd: '2026-11-15', confirm_kind: 'rumour' }));
    return (a === 'MRS_REQUIRED confirm_kind' && b === 'MRS_INVALID confirm_kind') || J({ a, b });
  });
  await check('the original date never changes by itself (an earlier agent date keeps it); no direct write to the table', async () => {
    await agentLfd('jed', c, { agent_lfd: '2026-11-12', confirm_kind: 'written' });
    const f = await one(`SELECT original_lfd::text o, plan_lfd::text p FROM public.container_free_time WHERE container_id = $1`, [c]);
    const u = await code(() => as('admin', `UPDATE public.container_free_time SET original_lfd = '2026-11-01' WHERE container_id = $1`, [c]));
    const t = await code(() => q(`UPDATE public.container_free_time SET original_lfd = '2026-11-01' WHERE container_id = $1`, [c]));
    return (f.o === '2026-11-15' && f.p === '2026-11-12' && u === 'perm' && t === 'MRS_IMMUTABLE original_lfd') || J({ f, u, t });
  });
  await check('correct_container_lfd_original: admin + reason only (clearance staff / branch manager refused), kept in the audit trail', async () => {
    const a = await code(() => rpc('jed', `SELECT public.correct_container_lfd_original($1, '2026-11-14', 'خطأ') r`, [c]));
    const b = await code(() => rpc('admin', `SELECT public.correct_container_lfd_original($1, '2026-11-14', ' ') r`, [c]));
    const r = await rpc('admin', `SELECT public.correct_container_lfd_original($1, '2026-11-14', 'تصحيح تاريخ التفريغ من الوكيل') r`, [c]);
    const aud = await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'container_free_time'`).catch(() => ({ n: -1 }));
    return (a === 'MRS_FORBIDDEN role' && b === 'MRS_NOTE_REQUIRED reason' && r.original_lfd === '2026-11-14' && r.last_reason === 'تصحيح تاريخ التفريغ من الوكيل'
      && aud.n >= 3) || J({ a, b, r, aud });
  });
  await check('a rule change does NOT move a computed container; the transaction screen flags it; «إعادة الحساب» (reason required) applies it', async () => {
    const c2 = T1.ctrs[1].id;   // computed 2026-11-14 with R1 (5 days, counted)
    const rules = await rpc('admin', `SELECT public.list_free_time_rules($1, $2) r`, [A, { agent_party_id: AG1 }]);
    const r1 = rules.items.find(x => x.free_days === 5 && !x.port_code);
    await rpc('admin', `SELECT public.save_free_time_rule($1, $2, 'تحديث التعميم') r`, [A, Object.assign(ruleOf(AG1, { free_days: 6, valid_to: '2026-12-31' }), { id: r1.id })]);
    const c0 = await one(`SELECT computed_lfd::text d FROM public.container_free_time WHERE container_id = $1`, [T1.ctrs[0].id]);
    if (c0.d !== '2026-11-15') return 'a rule edit moved a computed container: ' + c0.d;
    const before = await one(`SELECT computed_lfd::text d FROM public.container_free_time WHERE container_id = $1`, [c2]);
    const v = await txFt('jed', T1.id);
    const row = v.containers.find(x => x.id === c2);
    const nr = await code(() => recompute('jed', c2, ''));
    const after = await recompute('jed', c2);
    // c2 (40ft, SAJED) was computed with the general rule before the port + type rule existed: the edit of the general rule
    // and the new specific rule both wait for the press; then the specific rule (3 days, discharge day not counted) applies
    return (before.d === '2026-11-14' && row.rule_changed === true && row.free_time.rule.free_days === 5 && row.rule_now.source_text === 'تعميم اختبار رقم 2'
      && nr === 'MRS_NOTE_REQUIRED reason' && after.computed_lfd === '2026-11-13' && after.original_lfd === '2026-11-14') || J({ before, row, nr, after });
  });
  await check('return_deadline of the containers is never written by any of this', async () => {
    const r = await q(`SELECT return_deadline::text d FROM public.containers WHERE transaction_id = $1`, [T1.id]);
    return r.every(x => x.d === '2026-12-20') || J(r);
  });
}

/* ================================================================== 6. extension terms vs charges */
async function secExt() {
  section('6. extensions: type + period for staff, the amount for finance only');
  const t = await mkTx({ ag: await agent({ email: 'ops@agent-test.example.com' }), n: 1, deadline: null });
  await q(`UPDATE public.containers SET return_deadline = ${TODAY} + 2 WHERE id = $1`, [t.ctrs[0].id]);
  const rq = await rpc('jed', `SELECT public.prepare_return_extension($1, '{}') r`, [t.id]);
  const until = (await one(`SELECT (${TODAY} + 9)::text d`)).d;
  const early = await code(() => rpc('jed', `SELECT public.set_extension_terms($1, '{"extension_type":"paid"}') r`, [rq.id]));
  await rpc('jed', `SELECT public.mark_return_extension_sent($1, 'أرسلته') r`, [rq.id]);
  await rpc('jed', `SELECT public.decide_return_extension($1, $2) r`, [rq.id, { outcome: 'approved', decided_until: until, note: 'وافق الوكيل' }]);
  await check('terms only on a decided request (a draft → MRS_BAD_TRANSITION); transport writers set the type; unknown type refused', async () => {
    const bad = await code(() => rpc('jed', `SELECT public.set_extension_terms($1, '{"extension_type":"gift"}') r`, [rq.id]));
    const acc = await code(() => rpc('acc', `SELECT public.set_extension_terms($1, '{"extension_type":"paid"}') r`, [rq.id]));
    const r = await rpc('jed', `SELECT public.set_extension_terms($1, '{"extension_type":"paid","note":"مدفوع"}') r`, [rq.id]);
    return (early === 'MRS_BAD_TRANSITION draft' && bad === 'MRS_INVALID extension_type' && acc === 'MRS_FORBIDDEN role' && r.type === 'paid'
      && r.to === until) || J({ early, bad, acc, r });
  });
  await check('the amount: finance writers only (clearance staff refused); ops never reads it (RLS 0 rows), finance does', async () => {
    const a = await code(() => rpc('jed', `SELECT public.set_extension_charge($1, '{"amount": 10}') r`, [rq.id]));
    const r = await rpc('acc', `SELECT public.set_extension_charge($1, '{"amount": "10.00", "vat_rate": 15}') r`, [rq.id]);
    const ops = await as('jed', `SELECT count(*)::int n FROM public.return_extension_charges`);
    const fin = await as('acc', `SELECT count(*)::int n FROM public.return_extension_charges`);
    const portal = await as('portal', `SELECT count(*)::int n FROM public.return_extension_charges`);
    return (a === 'MRS_NOT_FOUND request' && Number(r.amount) === 10 && r.currency === 'SAR' && ops[0].n === 0 && fin[0].n === 1 && portal[0].n === 0) || J({ a, r, ops, fin });
  });
  await check('the transaction screen: ops sees the original deadline, type and period, no amount; finance also sees the amount', async () => {
    const o = (await txFt('jed', t.id)).containers[0].extensions[0];
    const f = (await txFt('acc', t.id)).containers[0].extensions[0];
    const reg = ctrOf(await register('jed'), t.ctrs[0].id);
    return (o.type === 'paid' && o.to === until && o.from && !('charge' in o) && f.charge && Number(f.charge.amount) === 10
      && reg.extensions[0].type === 'paid' && !J(reg).includes('"amount"')) || J({ o, f, reg: reg && reg.extensions });
  });
}

/* ================================================================== 7. the register reader */
async function secReader() {
  section('7. containers_register: scope, line containers only, totals = rows, tiles, search, pages');
  const td = await today();
  const tOver = await mkTx({ ag: AG1, n: 1, deadline: addDays(td, -3) });
  const tDmm = await mkTx({ ag: AG1, n: 1, branch: DMM, deadline: addDays(td, 1) });
  const tAir = await mkTx({ ag: AG1, n: 1, mode: 'air' });
  const tRoro = await mkTx({ ag: AG1, n: 1, cargo: 'roro' });
  const tLcl = await mkTx({ ag: AG1, n: 1, type: 'LCL' });
  const tExp = await mkTx({ ag: AG1, n: 1, operation: 'export' });
  const tDraft = await mkTx({ ag: AG1, n: 1 });
  await q(`UPDATE public.transactions SET is_draft = true WHERE id = $1`, [tDraft.id]).catch(() => null);
  const tCan = await mkTx({ ag: AG1, n: 1 });
  await q(`UPDATE public.transactions SET operational_status = 'closed', cancelled_at = now(), cancel_reason = 'اختبار' WHERE id = $1`, [tCan.id]);
  const tB = await mkTx({ org: B, branch: BR_B, client: CL_B, ag: await agent({ org: B }), n: 1 });
  await check('line containers of sea transactions only: air, Ro-Ro, LCL, drafts, cancelled and other orgs excluded; import AND export included', async () => {
    const r = await register('admin', { status: 'all' });
    const ids = r.items.map(x => x.id);
    const has = t => ids.includes(t.ctrs[0].id);
    return (has(tOver) && has(tDmm) && has(tExp) && !has(tAir) && !has(tRoro) && !has(tLcl) && !has(tCan) && !has(tB)
      && (!has(tDraft) || (await one(`SELECT is_draft FROM public.transactions WHERE id = $1`, [tDraft.id])).is_draft === false)) || J({ n: ids.length });
  });
  await check('branch scope: a JED clerk never sees a DMM container (rows or totals); org-wide admin sees both; the branch filter narrows', async () => {
    const j = await register('jed', { status: 'all' }), a = await register('admin', { status: 'all' }), f = await register('admin', { status: 'all', branch_id: DMM });
    return (!ctrOf(j, tDmm.ctrs[0].id) && ctrOf(a, tDmm.ctrs[0].id) && f.items.every(x => x.transactions.branch_id === DMM) && f.items.length >= 1
      && a.totals.open > j.totals.open) || J({ j: j.totals, a: a.totals });
  });
  await check('portal client, other org and anon get nothing', async () => {
    const p = await code(() => register('portal')), b = await code(() => register('staffB')), n = await code(() => as('anon', `SELECT public.containers_register($1, '{}') r`, [A]));
    return (p === 'MRS_FORBIDDEN organization' && b === 'MRS_FORBIDDEN organization' && n === 'perm') || J({ p, b, n });
  });
  await check('totals equal the rows of each tile; overdue first; the free time is readable by all staff (ops clerk), never an amount', async () => {
    const r = await register('jed');
    const bad = [];
    for (const k of ['overdue', 'no_deadline', 'due_soon', 'proof', 'rx', 'stale', 'lfd_conflict', 'no_lfd']) {
      const x = await register('jed', { tile: k });
      if (x.total !== r.totals[k] || !x.items.every(i => i.flags[k])) bad.push([k, x.total, r.totals[k]]);
    }
    const c1 = ctrOf(r, T1.ctrs[0].id);
    return (bad.length === 0 && r.items[0].flags.overdue === true && c1.free_time.plan_lfd === '2026-11-12' && c1.free_time.original_lfd === '2026-11-14'
      && c1.bl.agent.id === AG1 && !r.truncated && r.totals.lfd_conflict === r.items.filter(i => i.flags.lfd_conflict).length && c1.free_time.lfd_conflict === false && !J(r).includes('"amount"')) || J({ bad, first: r.items[0] && r.items[0].flags });
  });
  await check('search is Arabic-normalised and finds a container written with a space; status closed / all; pages + truncated', async () => {
    const no = T1.ctrs[0].container_no;
    const s = await register('jed', { q: no.slice(0, 4) + ' ' + no.slice(4) });
    const all = await register('jed', { status: 'all' });
    const p1 = await register('jed', { status: 'all', limit: 2 }), p2 = await register('jed', { status: 'all', limit: 2, offset: 2 });
    return (s.items.length === 1 && s.items[0].id === T1.ctrs[0].id && p1.items.length === 2 && p1.truncated === true
      && p2.items[0].id !== p1.items[0].id && p1.total === all.total) || J({ s: s.items.length, p1: p1.total, all: all.total });
  });
  await check('filters are validated: unknown key / tile / status, a branch of another org, limit 0', async () => {
    const r = [await code(() => register('jed', { nope: 1 })), await code(() => register('jed', { tile: 'everything' })),
      await code(() => register('jed', { status: 'some' })), await code(() => register('jed', { branch_id: BR_B })), await code(() => register('jed', { limit: 0 }))];
    return J(r) === J(['MRS_INVALID unknown_key', 'MRS_INVALID tile', 'MRS_INVALID status', 'MRS_INVALID branch_id', 'MRS_INVALID limit']) || J(r);
  });
}

/* ================================================================== 8. settings, export, side effects */
async function secSettings() {
  section('8. the register settings, the export keys, nothing else touched');
  await check('defaults: «not updated» off (null → the aging rule), escalation 72/48/24 (editable); staff read, can_edit only for the owner', async () => {
    const j = await rpc('jed', `SELECT public.get_creg_rules($1) r`, [A]);
    const a = await rpc('admin', `SELECT public.get_creg_rules($1) r`, [A]);
    return (j.rules.not_updated_hours === null && J(j.rules.escalation_hours) === '[72,48,24]' && j.can_edit === false && a.can_edit === true) || J({ j, a });
  });
  await check('set_creg_rules: owner + reason; whole hours in range; decreasing escalation; unknown keys refused', async () => {
    const r = [await code(() => rpc('jed', `SELECT public.set_creg_rules($1, '{"not_updated_hours": 24}', 'x') r`, [A])),
      await code(() => rpc('admin', `SELECT public.set_creg_rules($1, '{"not_updated_hours": 24}', '') r`, [A])),
      await code(() => rpc('admin', `SELECT public.set_creg_rules($1, '{"not_updated_hours": 0}', 'x') r`, [A])),
      await code(() => rpc('admin', `SELECT public.set_creg_rules($1, '{"escalation_hours": [24, 48]}', 'x') r`, [A])),
      await code(() => rpc('admin', `SELECT public.set_creg_rules($1, '{"other": 1}', 'x') r`, [A]))];
    const ok = await rpc('admin', `SELECT public.set_creg_rules($1, '{"not_updated_hours": 1}', 'متابعة أسرع') r`, [A]);
    return (J(r) === J(['MRS_FORBIDDEN owner_only', 'MRS_NOTE_REQUIRED reason', 'MRS_INVALID creg_rule', 'MRS_INVALID creg_rule', 'MRS_INVALID creg_rule'])
      && ok.rules.not_updated_hours === 1 && J(ok.rules.escalation_hours) === '[72,48,24]') || J({ r, ok: ok.rules });
  });
  await check('the register uses the own «not updated» hours when set (stale_source setting), else the aging rule', async () => {
    const a = await register('jed');
    await rpc('admin', `SELECT public.set_creg_rules($1, '{}', 'رجوع للافتراضي') r`, [A]);
    const b = await register('jed');
    return (a.stale_hours === 1 && a.stale_source === 'setting' && b.stale_source === 'aging' && b.stale_hours === 48) || J({ a: [a.stale_hours, a.stale_source], b: [b.stale_hours, b.stale_source] });
  });
  await check('export: log_report_export accepts report containers_register with status / tile / q / branch_id only', async () => {
    const ok = await code(() => rpc('jed', `SELECT public.log_report_export($1, $2) r`, [A, { report: 'containers_register', format: 'xlsx', filters: { status: 'open', tile: 'overdue', q: 'TSTU', branch_id: JED }, row_count: 3 }]));
    const bad = await code(() => rpc('jed', `SELECT public.log_report_export($1, $2) r`, [A, { report: 'containers_register', format: 'xlsx', filters: { client_id: CLIENT_A }, row_count: 3 }]));
    return (ok === 'ok' && bad === 'MRS_INVALID filters') || J({ ok, bad });
  });
  await check('conversion: the four tables are in app.convert_delete_tables (rules point to agent parties, deleted at a conversion); none in the keep list', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t, k = (await one(`SELECT app.convert_keep_tables() t`)).t;
    const four = ['public.container_free_time', 'public.return_extension_terms', 'public.return_extension_charges', 'public.free_time_rules'];
    return (four.every(x => t.includes(x) && !k.includes(x)) && new Set(t).size === t.length) || J(t.length);
  });
  await check('nothing sent, no stage moved, no Daftra / billing row: msg_outbound, msg_jobs, billing_intents, daftra_runs stay empty; no transaction left empty_return by this file', async () => {
    const r = await one(`SELECT (SELECT count(*) FROM public.msg_outbound)::int a, (SELECT count(*) FROM public.msg_jobs)::int b,
                                (SELECT count(*) FROM public.billing_intents)::int c, (SELECT count(*) FROM public.daftra_runs)::int d,
                                (SELECT count(*) FROM public.transactions WHERE operational_status = 'under_billing')::int e`);
    return (r.a === 0 && r.b === 0 && r.c === 0 && r.d === 0 && r.e === 0) || J(r);
  });
  await check('privileges: the app.creg_* helpers are not callable by API roles; RLS on the four tables; anon has nothing', async () => {
    const h = await code(() => as('jed', `SELECT app.creg_compute_lfd('2026-11-11', 1, true)`));
    const r = await q(`SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('free_time_rules','container_free_time','return_extension_terms','return_extension_charges') ORDER BY 1`);
    const g = await q(`SELECT count(*)::int n FROM information_schema.role_table_grants WHERE grantee = 'anon' AND table_name IN ('free_time_rules','container_free_time','return_extension_terms','return_extension_charges')`);
    return (h === 'perm' && r.length === 4 && r.every(x => x.relrowsecurity) && g[0].n === 0) || J({ h, r, g });
  });
}

/* ================================================================== 9. supa.js + i18n */
async function secJs() {
  section('9. supa.js wrappers, error codes known');
  const supa = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: the wrappers call the RPCs; listContainersRegister kept (fallback)', () => {
    const fns = { listFreeTimeRules: 'list_free_time_rules', saveFreeTimeRule: 'save_free_time_rule', setFreeTimeRuleActive: 'set_free_time_rule_active',
      setContainerDischarge: 'set_container_discharge', recomputeContainerLfd: 'recompute_container_lfd', setContainerAgentLfd: 'set_container_agent_lfd',
      correctContainerLfdOriginal: 'correct_container_lfd_original', setExtensionTerms: 'set_extension_terms', setExtensionCharge: 'set_extension_charge',
      getCregRules: 'get_creg_rules', setCregRules: 'set_creg_rules', txFreeTime: 'tx_free_time', containersRegister: 'containers_register' };
    const miss = Object.keys(fns).filter(k => !new RegExp(k + ': ' + k).test(supa) || !supa.includes("'" + fns[k] + "'"));
    return (miss.length === 0 && /listContainersRegister: listContainersRegister/.test(supa)) || 'missing ' + miss.join(', ');
  });
  await check('every MRS_ code of the file is an existing code (a message in supa.js and in Arabic + English in i18n.js)', () => {
    const used = [...new Set((SRC.match(/app\.fail\('(MRS_[A-Z_]+)'/g) || []).map(x => x.slice(10, -1)))];
    const i18n = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'i18n.js'), 'utf8');
    const miss = used.filter(c => !new RegExp('\\b' + c + ':').test(supa) || (i18n.match(new RegExp('\\n\\s+' + c + ': ', 'g')) || []).length < 2);
    return miss.length === 0 || J(miss);
  });
}

async function main() {
  await secFile();
  await secExisting();
  section('load shim + migrations + seed + fixtures');
  db = await freshDb();
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  pass('database ready (org A seed + org B fixture)');
  for (const s of [secRules, secMath, secAgent, secExt, secReader, secSettings, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
