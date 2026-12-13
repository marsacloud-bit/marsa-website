#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 4 «سجل الحاويات»: the custody of empties in temporary yards, «في طريق الرد», the daily
  reconciliation, the shift handover, the escalating alerts, the responsible person + backup, the SOC flag:
  migration 20261226000100_creg_custody.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Every name, place, hour and date here is INVENTED for the test; no shipping line's or customer's real data.

  Covers: file conventions + all_migrations.sql; the re-created functions (verbatim except the «CR4» lines); preflight; an
  existing database + re-run on itself; the responsible person + backup (staff of the branch only, never a client / another
  branch / the same person); SOC (note required, out of the register + the alerts, counted); the custody card (yard,
  receiver, documents of the same transaction, one open stay, the plan required before the driver leaves, out only after,
  route temp_yard → on_way_to_return, 'returned' read from the verified proof, containers untouched); the reconciliation
  (opening + in − out = closing, matched by number: a swap with the same count is a mismatch, a note required, confirmed =
  frozen); the shift handover (only the receiving person confirms, one case at a time); the next action (what / who / when);
  the escalating alerts (72 / 48 / 24 default on the Riyadh day edges, the setting moves them, impossible at once, closed only
  by a next action inside the level, manual resolve refused for creg_* and still allowed for old kinds, SOC silent); the
  register reader (new tiles = row counts, branch scope, SOC excluded); RLS; nothing sent, no stage moved, no Daftra row.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/creg-custody-sql-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PGlite } = require('@electric-sql/pglite');

const args = process.argv.slice(2);
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const MIG_DIR = path.join(SUPA, 'migrations');
const MIG = '20261226000100_creg_custody.sql';
const PREV = '20261225000100_creg_cannot_return.sql';
const SRC = fs.readFileSync(path.join(MIG_DIR, MIG), 'utf8');
// later phases (each has its own suite) may follow this file
const LATER_PHASES = ['20261227000100_creg_finance.sql'];

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in creg-custody-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org
const B = 'c4e70000-0000-4000-8000-0000000000c0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'c4e70000-0000-4000-8000-0000000000c1';
const U = {
  admin: 'c6ef0000-0000-4000-8000-000000000001',   // admin of A (org-wide)
  acc: 'c6ef0000-0000-4000-8000-000000000002',     // accountant of A: staff, not a transport writer
  jed: 'c6ef0000-0000-4000-8000-000000000003',     // clearance_staff of A, JED (transport writer)
  jed2: 'c6ef0000-0000-4000-8000-000000000004',    // transport_staff of A, JED (the colleague / backup)
  dmm: 'c6ef0000-0000-4000-8000-000000000005',     // clearance_staff of A, DMM only
  portal: 'c6ef0000-0000-4000-8000-000000000006',  // client user of CLIENT_A
  staffB: 'c6ef0000-0000-4000-8000-000000000007'   // admin of B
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

function iso(prefix4, six) {
  const v = prefix4 + six;
  const L = [10, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35, 36, 37, 38];
  let s = 0;
  for (let i = 0; i < 10; i++) { const c = v[i]; const n = /[0-9]/.test(c) ? +c : L[c.charCodeAt(0) - 65]; s += n * (1 << i); }
  return v + String((s % 11) % 10);
}
let ctrSeq = 0, blSeq = 0, pSeq = 0;
const nextCtr = () => iso('TSTU', String(640000 + (++ctrSeq)));
const nextBl = () => 'TESTBLCU' + String(600000 + (++blSeq));

const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@cregcu.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.acc}','acc'),('${U.jed}','jed'),('${U.jed2}','jed2'),('${U.dmm}','dmm'),('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'تجريبي ' || split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@cregcu.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'cregcu-org-b', 'مؤسسة ب', 'Cregcu org B', 'CCU', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.jed2}', '${A}', '${JED}', 'transport_staff'),
    ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;

async function party(kinds, o) {
  const x = Object.assign({ org: A, name: 'تجريبي — جهة ' + (++pSeq), en: 'Test party ' + pSeq }, o || {});
  return (await one(`INSERT INTO public.parties (org_id, kinds, name_ar, name_en) VALUES ($1, $2, $3, $4) RETURNING id`, [x.org, kinds, x.name, x.en])).id;
}
async function driver(org) {
  return (await one(`INSERT INTO public.drivers (org_id, full_name, phone) VALUES ($1, 'تجريبي — سائق', '0500000000') RETURNING id`, [org || A])).id;
}
// a sea import transaction; its containers are OUT of the port (gate-out yesterday) unless o.out === false
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, n: 1, out: true, deadline: null, type: '40ft', mode: 'sea' }, o || {});
  const tx = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, port_code) VALUES ($1, $2, $3, 'import', $4, 'SAJED') RETURNING id, ref`,
    [x.org, x.branch, x.client, x.mode]);
  const bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number) VALUES ($1, $2) RETURNING id`, [x.org, nextBl()])).id;
  await q(`INSERT INTO public.transaction_bls (transaction_id, bl_id, org_id, is_primary) VALUES ($1, $2, $3, true)`, [tx.id, bl, x.org]);
  const ctrs = [];
  for (let i = 0; i < x.n; i++) {
    ctrs.push(await one(`INSERT INTO public.containers (org_id, transaction_id, container_no, container_type, return_deadline, gate_out_at)
                         VALUES ($1, $2, $3, $4, $5::date, $6) RETURNING id, container_no`,
      [x.org, tx.id, nextCtr(), x.type, x.deadline, x.out ? new Date(Date.now() - 86400000).toISOString() : null]));
  }
  return { id: tx.id, ref: tx.ref, ctrs, org: x.org };
}
async function mkDoc(t) {
  const id = crypto.randomUUID();
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, mime_type, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'other', $4, $5, 'receipt.pdf', 'application/pdf', 120000, $6)`,
    [id, t.org, t.id, t.org + '/' + t.id + '/' + id + '/receipt.pdf', crypto.randomBytes(32).toString('hex'), U.jed]);
  return id;
}
// the Riyadh day today + n as 'YYYY-MM-DD' (from the database clock)
const rday = async n => (await one(`SELECT (app.creg_day(now()) + $1::int)::text d`, [n])).d;
const owners = (who, c, p) => rpc(who || 'jed', `SELECT public.set_container_owners($1, $2) r`, [c, p]);
const soc = (who, c, p) => rpc(who || 'jed', `SELECT public.set_container_soc($1, $2) r`, [c, p]);
const pickup = (who, c, p) => rpc(who || 'jed', `SELECT public.set_empty_pickup($1, $2) r`, [c, p]);
const route = (who, c, p) => rpc(who || 'jed', `SELECT public.set_container_route($1, $2) r`, [c, p]);
const yIn = (who, c, p) => rpc(who || 'jed', `SELECT public.temp_yard_in($1, $2) r`, [c, p]);
const plan = (who, id, p) => rpc(who || 'jed', `SELECT public.set_custody_plan($1, $2) r`, [id, p]);
const left = (who, id, p) => rpc(who || 'jed', `SELECT public.confirm_driver_left($1, $2) r`, [id, p || {}]);
const yOut = (who, id, p) => rpc(who || 'jed', `SELECT public.temp_yard_out($1, $2) r`, [id, p]);
const listOps = (who, tx) => rpc(who || 'jed', `SELECT public.list_container_ops($1) r`, [tx]);
const prep = (who, br, y, d) => rpc(who || 'jed', `SELECT public.temp_yard_recon_prepare($1, $2, $3::date) r`, [br, y, d]);
const conf = (who, id, p) => rpc(who || 'jed', `SELECT public.temp_yard_recon_confirm($1, $2) r`, [id, p]);
const hStart = (who, br, p) => rpc(who || 'jed', `SELECT public.start_shift_handover($1, $2) r`, [br, p]);
const hConf = (who, id, p) => rpc(who || 'jed2', `SELECT public.confirm_handover_item($1, $2) r`, [id, p || {}]);
const nextAct = (who, p) => rpc(who || 'jed', `SELECT public.record_next_action($1) r`, [p]);
const register = (who, f) => rpc(who || 'jed', `SELECT public.containers_register($1, $2) r`, [A, f || {}]);
const causes = (at, ctr) => q(`SELECT dedupe_key, kind, severity, title_ar, title_en, due_at FROM app.alert_causes($1, $2::timestamptz)
                                WHERE kind LIKE 'creg\\_%' AND container_id = $3 ORDER BY dedupe_key`, [A, at, ctr]);
const ago = h => new Date(Date.now() - h * 3600000).toISOString();
const later = h => new Date(Date.now() + h * 3600000).toISOString();
const counts = () => one(`SELECT (SELECT count(*) FROM public.msg_outbound)::int a, (SELECT count(*) FROM public.msg_jobs)::int b,
                                 (SELECT count(*) FROM public.billing_intents)::int c, (SELECT count(*) FROM public.daftra_runs)::int d,
                                 (SELECT count(*) FROM public.transactions WHERE operational_status IN ('under_billing','closed'))::int e`);

/* ================================================================== 1. file */
function fnSrc(text, name) {
  const i = text.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
  if (i < 0) return null;
  const cands = [text.indexOf('\n$$;', i), text.indexOf('\nEND $$;', i)].filter(x => x >= 0);
  return text.slice(i, text.indexOf('$$;', Math.min(...cands)) + 3).split('\n');
}
const RECREATED = [['20261220000100_tx_archive_entry.sql', 'app.alert_causes'], ['20261103000200_g3_operations.sql', 'public.resolve_alert'],
  ['20261225000100_creg_cannot_return.sql', 'public.containers_register'], ['20261225000100_creg_cannot_return.sql', 'app.convert_delete_tables']];
async function secFile() {
  section('1. file conventions + all_migrations.sql');
  await check('encoding guard, preflight on 20261225000100, schema_versions row, no BEGIN/COMMIT, down-path, search_path pinned on every function, public RPCs SECURITY DEFINER', () => {
    const heads = SRC.match(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g) || [];
    const bad = heads.filter(h => !/SET search_path = ''/.test(h));
    const pub = heads.filter(h => /FUNCTION public\./.test(h));
    return (/ENCODING ERROR/.test(SRC) && /version = '20261225000100'/.test(SRC) && /VALUES \('20261226000100', 'creg_custody'\)/.test(SRC)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(SRC) && /Down-path:/.test(SRC) && bad.length === 0 && pub.length === 19
      && pub.every(h => /SECURITY DEFINER/.test(h))) || J({ n: heads.length, bad: bad.map(b => b.slice(0, 80)), pub: pub.length });
  });
  await check('value lists are status_labels rows checked in code; the only CHECK (x IN …) is the existing alert-kind CHECK re-created as a superset; no number from the study', () => {
    const c = SRC.replace(/--.*$/gm, '');
    const lists = c.match(/CHECK \(\s*\w+ IN \(/g) || [];
    const kindChk = /ADD CONSTRAINT operational_alerts_kind_check\s+CHECK \(kind IN \('docs_missing'/.test(c);
    return (lists.length === 1 && kindChk && /app\.is_code\('temp_yard_reason'/.test(c) && /app\.is_code\('creg_route_state'/.test(c)
      && !/free_days|amount|numeric\(|\b72\b|\b48\b/.test(c.replace(/'[^']*'/g, ''))) || J(lists);
  });
  await check('re-created functions name their source and mark the changed lines «CR4»; their other lines are the source verbatim', () => {
    const bad = [];
    for (const [f, name] of RECREATED) {
      const a = fnSrc(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'), name), b = fnSrc(SRC, name);
      const strip = l => l.replace(/\s+-- CR4$/, '').trimEnd();
      const extra = b.filter(l => !/-- CR4$/.test(l) && !/^\s*-- CR4:/.test(l)).filter(l => !a.map(x => x.trimEnd()).includes(l.trimEnd()));
      const lost = a.filter(l => !b.map(strip).includes(l.trimEnd()));
      // a lost line must be one that a «CR4» line replaced (same start)
      // (the column return_deadline_plan = least(plan, return_deadline) replaces return_deadline in the overdue / due-soon lines)
      const lostOk = lost.every(l => b.some(x => /-- CR4$/.test(x) && strip(x).replace(/\s+-- CR3$/, '').replace(/return_deadline_plan/g, 'return_deadline')
        .startsWith(l.trimEnd().replace(/\s+-- CR3$/, '').replace(/\)+;?$|,$/, '').slice(0, 40))));
      if (extra.length || !lostOk) bad.push({ name, extra, lost });
      if (!new RegExp('-- from ' + f.replace(/\./g, '\\.') + ' \\(latest\\), lines changed are marked «CR4»\\n(--.*\\n)*' + 'CREATE OR REPLACE FUNCTION ' + name.replace('.', '\\.')).test(SRC)) bad.push({ name, header: false });
    }
    return bad.length === 0 || J(bad);
  });
  await check('the source of each re-created function is the latest one before this file', () => {
    const before = migFiles().filter(f => f < MIG);
    const latest = name => before.filter(f => fs.readFileSync(path.join(MIG_DIR, f), 'utf8').includes('CREATE OR REPLACE FUNCTION ' + name + '(')).slice(-1)[0];
    const r = RECREATED.map(x => latest(x[1]));
    return J(r) === J(RECREATED.map(x => x[0])) || J(r);
  });
  await check('nothing in the file sends, moves a stage, touches Daftra / billing / messages, writes containers or deletes', () => {
    const c = SRC.replace(/--.*$/gm, '').replace(/CREATE OR REPLACE FUNCTION app\.convert_delete_tables\(\)[\s\S]*?\n\$\$;/, '');
    return (!/msg_outbound|msg_jobs|daftra_|billing_intents|net\.http|smtp|operational_status\s*=|UPDATE public\.containers|UPDATE public\.transactions/i.test(c)
      && !/\bDELETE\s+FROM\b/i.test(c) && !/\bTRUNCATE\b/i.test(c) && !/DROP\s+(TABLE|FUNCTION)/i.test(c)) || 'forbidden statement';
  });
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
    await check('without creg_cannot_return: exact preflight message, nothing created', async () =>
      (msg.startsWith('CREG CUSTODY preflight: apply creg_cannot_return (20261225000100) first')
        && (await one(`SELECT to_regclass('public.temp_yard_custody') IS NULL n`)).n) || msg);
  });
  await d0.close();
  const d = await freshDb(MIG);
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const t = await mkTx({ deadline: '2026-12-01' });
    await q(`INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note) VALUES ($1, $2, $3, 'note', 'قبل')`, [A, t.id, t.ctrs[0].id]);
    const acl0 = await q(`SELECT p.proname, coalesce(p.proacl::text, '') acl, p.prosecdef d FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                           WHERE (n.nspname, p.proname) IN (('app','alert_causes'),('public','resolve_alert'),('public','containers_register'),('app','convert_delete_tables')) ORDER BY 1`);
    const before = await q(`SELECT id, return_deadline::text, return_status, updated_at FROM public.containers ORDER BY id`);
    const fu = await q(`SELECT id, kind, note FROM public.container_followups ORDER BY id`);
    await d.exec(SRC);
    await check('an existing container / follow-up row keeps every field; no ops / custody / recon / handover row is invented', async () => {
      const after = await q(`SELECT id, return_deadline::text, return_status, updated_at FROM public.containers ORDER BY id`);
      const fu2 = await q(`SELECT id, kind, note, next_action, action_owner_id, action_due_at FROM public.container_followups ORDER BY id`);
      const n = await one(`SELECT (SELECT count(*) FROM public.container_return_ops)::int a, (SELECT count(*) FROM public.temp_yard_custody)::int b,
                                  (SELECT count(*) FROM public.temp_yard_recon)::int c, (SELECT count(*) FROM public.shift_handovers)::int e`);
      return (J(before) === J(after) && J(fu) === J(fu2.map(x => ({ id: x.id, kind: x.kind, note: x.note })))
        && fu2.every(x => x.next_action === null && x.action_owner_id === null && x.action_due_at === null) && n.a + n.b + n.c + n.e === 0) || J({ n });
    });
    await check('the re-created functions keep their privileges and SECURITY DEFINER', async () => {
      const acl1 = await q(`SELECT p.proname, coalesce(p.proacl::text, '') acl, p.prosecdef d FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                             WHERE (n.nspname, p.proname) IN (('app','alert_causes'),('public','resolve_alert'),('public','containers_register'),('app','convert_delete_tables')) ORDER BY 1`);
      return J(acl0) === J(acl1) || J({ acl0, acl1 });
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

/* ================================================================== 3. responsible person + backup, SOC, pickup, route */
let T1, YARD, YARD2, NOT_YARD, DRV;
async function secOwners() {
  section('3. the responsible person + backup; SOC; the planned pickup; the route state');
  T1 = await mkTx({ n: 4, deadline: await rday(5) });
  const [c0, c1] = T1.ctrs.map(x => x.id);
  await check('only transport writers of the branch: the DMM clerk / another org / the portal → not found, the accountant → forbidden; anon has no access', async () => {
    const p = { owner_user_id: U.jed, backup_user_id: U.jed2 };
    const r = [];
    for (const w of ['dmm', 'staffB', 'portal', 'acc']) r.push(await code(() => owners(w, c0, p)));
    const a = await code(() => as('anon', `SELECT public.set_container_owners($1, '{}') r`, [c0]));
    return (J(r) === J(['MRS_NOT_FOUND container', 'MRS_NOT_FOUND container', 'MRS_NOT_FOUND container', 'MRS_FORBIDDEN role']) && a === 'perm') || J({ r, a });
  });
  await check('both people required; each must be active staff of the container\'s branch (another branch, a client, another org → invalid); never the same person', async () => {
    const r = [await code(() => owners('jed', c0, { owner_user_id: U.jed })),
      await code(() => owners('jed', c0, { backup_user_id: U.jed2 })),
      await code(() => owners('jed', c0, { owner_user_id: U.dmm, backup_user_id: U.jed2 })),
      await code(() => owners('jed', c0, { owner_user_id: U.jed, backup_user_id: U.portal })),
      await code(() => owners('jed', c0, { owner_user_id: U.staffB, backup_user_id: U.jed2 })),
      await code(() => owners('jed', c0, { owner_user_id: U.jed, backup_user_id: U.jed })),
      await code(() => owners('jed', c0, { owner_user_id: U.jed, backup_user_id: U.jed2, extra: 1 }))];
    return J(r) === J(['MRS_REQUIRED backup_user_id', 'MRS_REQUIRED owner_user_id', 'MRS_INVALID owner_user_id', 'MRS_INVALID backup_user_id',
      'MRS_INVALID owner_user_id', 'MRS_INVALID backup_user_id', 'MRS_INVALID unknown_key']) || J(r);
  });
  await check('an org-wide admin may be the backup; the names come back; an audit_log row and a staff-only event are written', async () => {
    const r = await owners('jed', c0, { owner_user_id: U.jed, backup_user_id: U.admin });
    const au = await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'container_return_ops' AND row_id = $1`, [r.ops.id]);
    const ev = await one(`SELECT count(*)::int n FROM public.transaction_events WHERE transaction_id = $1 AND payload ->> 'op' = 'owners_set' AND NOT visible_to_client`, [T1.id]);
    return (r.ops.owner_name === 'تجريبي jed' && r.ops.backup_name === 'تجريبي admin' && au.n >= 1 && ev.n === 1) || J({ r, au, ev });
  });
  await check('SOC: the note is required both ways; setting the same value again is refused', async () => {
    const r = [await code(() => soc('jed', c1, { shipper_owned: true })), await code(() => soc('jed', c1, { note: 'x' })),
      await code(() => soc('jed', c1, { shipper_owned: false, note: 'لا تغيير' }))];
    const ok = await soc('jed', c1, { shipper_owned: true, note: 'الحاوية ملك الشاحن حسب البوليصة (اختبار)' });
    return (J(r) === J(['MRS_NOTE_REQUIRED note', 'MRS_REQUIRED shipper_owned', 'MRS_INVALID no_change']) && ok.ops.shipper_owned === true) || J(r);
  });
  DRV = await driver();
  const drvB = await driver(B);
  await check('the planned pickup: a driver of the org only; null clears it (and the driver); a returned container refused', async () => {
    const r1 = await code(() => pickup('jed', c0, { empty_pickup_at: later(10), pickup_driver_id: drvB }));
    const r2 = await code(() => pickup('jed', c0, {}));
    const ok = await pickup('jed', c0, { empty_pickup_at: later(10), pickup_driver_id: DRV, note: 'صباحًا' });
    const cl = await pickup('jed', c0, { empty_pickup_at: null, pickup_driver_id: DRV });
    return (r1 === 'MRS_INVALID pickup_driver_id' && r2 === 'MRS_REQUIRED empty_pickup_at' && ok.ops.pickup_driver_name === 'تجريبي — سائق'
      && cl.ops.empty_pickup_at === null && cl.ops.pickup_driver_id === null) || J({ r1, r2, ok, cl });
  });
  await check('the route: with_client / on_way_to_return by hand; temp_yard and returned never by hand; an unknown code refused', async () => {
    const r = [await code(() => route('jed', c0, { route_state: 'temp_yard' })), await code(() => route('jed', c0, { route_state: 'returned' })),
      await code(() => route('jed', c0, { route_state: 'flying' }))];
    const ok = await route('jed', c0, { route_state: 'on_way_to_return', note: 'السائق في الطريق' });
    await route('jed', c0, { route_state: 'with_client' });
    return (J(r) === J(['MRS_INVALID route_state', 'MRS_INVALID route_state', 'MRS_INVALID route_state']) && ok.ops.route_state === 'on_way_to_return') || J(r);
  });
  await check('nothing in this section wrote the containers (updated_at unchanged)', async () => {
    const r = await q(`SELECT count(*)::int n FROM public.containers WHERE transaction_id = $1 AND updated_at > created_at + interval '1 second'`, [T1.id]);
    return r[0].n === 0 || J(r);
  });
}

/* ================================================================== 4. custody card + route */
let K1;
async function secCustody() {
  section('4. the custody card of a temporary yard; before the driver leaves; «في طريق الرد»; returned read from the proof');
  YARD = await party(['yard'], { name: 'تجريبي — ساحة مؤقتة 1', en: 'Test temp yard 1' });
  YARD2 = await party(['yard'], { name: 'تجريبي — ساحة الإرجاع', en: 'Test return yard' });
  NOT_YARD = await party(['shipping_agent']);
  const c2 = T1.ctrs[2].id, c3 = T1.ctrs[3].id;
  const t2 = await mkTx({ n: 1 });
  const rcpt = await mkDoc(T1), photo = await mkDoc(T1), other = await mkDoc(t2);
  const base = { yard_party_id: YARD, in_at: ago(30), reason: 'return_yard_full', receiver_name: 'تجريبي — مستلم الساحة', position: 'A-12',
    receipt_document_id: rcpt, photo_document_ids: [photo], driver_id: DRV };
  await check('required: yard, time in, reason, receiver; the yard is a yard party; documents of the same transaction; a settings reason; no future time', async () => {
    const without = k => { const o = Object.assign({}, base); delete o[k]; return o; };
    const r = [await code(() => yIn('jed', c2, without('yard_party_id'))), await code(() => yIn('jed', c2, without('in_at'))),
      await code(() => yIn('jed', c2, without('reason'))), await code(() => yIn('jed', c2, without('receiver_name'))),
      await code(() => yIn('jed', c2, Object.assign({}, base, { yard_party_id: NOT_YARD }))),
      await code(() => yIn('jed', c2, Object.assign({}, base, { photo_document_ids: [other] }))),
      await code(() => yIn('jed', c2, Object.assign({}, base, { reason: 'rain' }))),
      await code(() => yIn('jed', c2, Object.assign({}, base, { in_at: later(5) })))];
    return J(r) === J(['MRS_REQUIRED yard_party_id', 'MRS_REQUIRED in_at', 'MRS_REQUIRED reason', 'MRS_REQUIRED receiver_name', 'MRS_INVALID yard_party_id',
      'MRS_INVALID photo_document_ids', 'MRS_INVALID reason', 'MRS_INVALID in_at']) || J(r);
  });
  await check('in: the stay is open, the route is temp_yard; a second open stay is refused; the idempotency key replays', async () => {
    const key = crypto.randomUUID();
    K1 = await yIn('jed', c2, Object.assign({ idempotencyKey: key }, base));
    const again = await yIn('jed', c2, Object.assign({ idempotencyKey: key }, base));
    const r = await code(() => yIn('jed', c2, base));
    const ops = (await listOps('jed', T1.id)).containers.find(x => x.id === c2);
    return (K1.open && again.id === K1.id && r === 'MRS_BAD_TRANSITION custody_open' && ops.route_state === 'temp_yard' && ops.custody.id === K1.id
      && K1.yard_name === 'تجريبي — ساحة مؤقتة 1' && K1.position === 'A-12') || J({ K1, r, ops });
  });
  await check('the driver cannot leave before the plan: assignee + backup + planned pickup + final return place (MRS_REQUIRED custody_plan)', async () => {
    const r1 = await code(() => left('jed', K1.id));
    const r2 = [await code(() => plan('jed', K1.id, { pickup_backup_user_id: U.jed2, planned_pickup_at: later(20), final_yard_party_id: YARD2 })),
      await code(() => plan('jed', K1.id, { pickup_owner_user_id: U.jed, planned_pickup_at: later(20), final_yard_party_id: YARD2 })),
      await code(() => plan('jed', K1.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed2, final_yard_party_id: YARD2 })),
      await code(() => plan('jed', K1.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed2, planned_pickup_at: later(20) })),
      await code(() => plan('jed', K1.id, { pickup_owner_user_id: U.dmm, pickup_backup_user_id: U.jed2, planned_pickup_at: later(20), final_yard_party_id: YARD2 })),
      await code(() => plan('jed', K1.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed, planned_pickup_at: later(20), final_yard_party_id: YARD2 }))];
    const r3 = await code(() => q(`UPDATE public.temp_yard_custody SET driver_left_at = now() WHERE id = $1`, [K1.id]));
    return (r1 === 'MRS_REQUIRED custody_plan' && J(r2) === J(['MRS_REQUIRED pickup_owner_user_id', 'MRS_REQUIRED pickup_backup_user_id', 'MRS_REQUIRED planned_pickup_at',
      'MRS_REQUIRED final_yard_party_id', 'MRS_INVALID pickup_owner_user_id', 'MRS_INVALID pickup_backup_user_id']) && r3 === 'chk:temp_yard_custody_left_chk') || J({ r1, r2, r3 });
  });
  await check('out is refused before the driver left; with the plan the driver leaves; out → «في طريق الرد»; the closed stay is frozen', async () => {
    const r0 = await code(() => yOut('jed', K1.id, { out_at: ago(1) }));
    const p = await plan('jed', K1.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed2, planned_pickup_at: later(20), final_yard_party_id: YARD2 });
    const l = await left('jed', K1.id, { left_at: ago(29) });
    const r1 = await code(() => left('jed', K1.id));
    const r2 = await code(() => yOut('jed', K1.id, { out_at: ago(40) }));
    const o = await yOut('jed', K1.id, { out_at: ago(1), driver_id: DRV });
    const r3 = await code(() => q(`UPDATE public.temp_yard_custody SET note = 'x' WHERE id = $1`, [K1.id]));
    const ops = (await listOps('jed', T1.id)).containers.find(x => x.id === T1.ctrs[2].id);
    return (r0 === 'MRS_BAD_TRANSITION driver_not_left' && p.plan_complete && p.final_yard_name === 'تجريبي — ساحة الإرجاع' && l.driver_left_at
      && r1 === 'MRS_BAD_TRANSITION driver_left' && r2 === 'MRS_INVALID out_at' && !o.open && r3 === 'MRS_IMMUTABLE custody_closed'
      && ops.route_state === 'on_way_to_return' && ops.custody === null && ops.stays.length === 1) || J({ r0, r1, r2, r3, ops });
  });
  await check('verifying the empty-in proof shows the route as returned; the custody tables never write the container (only the proof does)', async () => {
    const doc = await mkDoc(T1);
    const pr = await rpc('jed', `SELECT public.create_empty_return_proof($1, $2) r`, [T1.id, { document_id: doc, source: 'manual', container_id: T1.ctrs[2].id, delivered_at: ago(1), depot: 'تجريبي — ساحة الإرجاع' }]);
    await rpc('jed', `SELECT public.verify_empty_return_proof($1, $2) r`, [pr.id, {}]);
    const ops = (await listOps('jed', T1.id)).containers.find(x => x.id === T1.ctrs[2].id);
    const stored = await one(`SELECT route_state FROM public.container_return_ops WHERE container_id = $1`, [T1.ctrs[2].id]);
    return (ops.route_state === 'returned' && ops.returned && stored.route_state === 'on_way_to_return') || J({ ops, stored });
  });
  await check('a returned container cannot go into a temporary yard; a stay of another branch is not found for the DMM clerk', async () => {
    const r1 = await code(() => yIn('jed', T1.ctrs[2].id, base));
    const k = await yIn('jed', c3, Object.assign({}, base, { in_at: ago(2) }));
    const r2 = await code(() => plan('dmm', k.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed2, planned_pickup_at: later(2), final_location: 'x' }));
    const r3 = await code(() => route('jed', c3, { route_state: 'on_way_to_return' }));
    return (r1 === 'MRS_BAD_TRANSITION returned_verified' && r2 === 'MRS_NOT_FOUND custody' && r3 === 'MRS_BAD_TRANSITION custody_open') || J({ r1, r2, r3 });
  });
  await check('a verified return is refused while the empty is still in a temporary yard (custody_open); the container is not written', async () => {
    const c3row = T1.ctrs.find(x => x.id === c3) || { id: c3 };
    const doc = await mkDoc(T1);
    const pr = await rpc('jed', `SELECT public.create_empty_return_proof($1, $2) r`, [T1.id, { document_id: doc, source: 'manual', container_id: c3row.id, delivered_at: ago(1), depot: 'تجريبي — ساحة الإرجاع' }]);
    const r = await code(() => rpc('jed', `SELECT public.verify_empty_return_proof($1, $2) r`, [pr.id, {}]));
    const st = await one(`SELECT return_status FROM public.containers WHERE id = $1`, [c3row.id]);
    return (r === 'MRS_BAD_TRANSITION custody_open' && st.return_status !== 'returned_verified') || J({ r, st });
  });
}

/* ================================================================== 5. daily reconciliation */
async function secRecon() {
  section('5. the daily reconciliation of a temporary yard (by container number)');
  const Y = await party(['yard'], { name: 'تجريبي — ساحة جرد', en: 'Test recon yard' });
  const t = await mkTx({ n: 4 });
  const [a, b, c, d] = t.ctrs;
  const base = { yard_party_id: Y, reason: 'no_driver', receiver_name: 'تجريبي — حارس' };
  // a: in two days ago, still in · b: in two days ago, out today · c: in today, still in · d: never in this yard
  await yIn('jed', a.id, Object.assign({}, base, { in_at: ago(50) }));
  const kb = await yIn('jed', b.id, Object.assign({}, base, { in_at: ago(49) }));
  await plan('jed', kb.id, { pickup_owner_user_id: U.jed, pickup_backup_user_id: U.jed2, planned_pickup_at: ago(1), final_location: 'تجريبي — مكان الإرجاع' });
  await left('jed', kb.id, { left_at: ago(48) });
  const today = await rday(0);
  // stays that cross the Riyadh day: keep the test independent of the clock hour
  await q(`UPDATE public.temp_yard_custody SET out_at = (app.creg_day(now())::timestamp AT TIME ZONE 'Asia/Riyadh') + interval '1 minute' WHERE id = $1`, [kb.id]).catch(() => null);
  await yIn('jed', c.id, Object.assign({}, base, { in_at: (await one(`SELECT ((app.creg_day(now())::timestamp AT TIME ZONE 'Asia/Riyadh') + interval '2 minutes') x`)).x.toISOString() }));
  let R;
  await check('prepare: opening + in − out = expected closing; lists of normalised numbers; writers of the branch only; no future day; a yard party only', async () => {
    R = await prep('jed', JED, Y, today);
    const n = s => s.replace(/\s+/g, '');
    const r1 = await code(() => prep('dmm', JED, Y, today));
    const r2 = await code(() => prep('acc', JED, Y, today));
    const tomorrow = await rday(1);
    const r3 = await code(() => prep('jed', JED, Y, tomorrow));
    const r4 = await code(() => prep('jed', JED, NOT_YARD, today));
    return (J(R.opening) === J([n(a.container_no), n(b.container_no)].sort()) && J(R.ins) === J([n(c.container_no)]) && J(R.outs) === J([n(b.container_no)])
      && J(R.expected) === J([n(a.container_no), n(c.container_no)].sort()) && R.partial_day === true && !R.confirmed_at
      && r1 === 'MRS_NOT_FOUND branch' && r2 === 'MRS_FORBIDDEN role' && r3 === 'MRS_INVALID day' && r4 === 'MRS_INVALID yard_party_id' && !J(R).includes(d.container_no)) || J({ R, r1, r2, r3, r4 });
  });
  await check('swapping one number keeps the count but is a mismatch: the note is required; missing + extra are by number', async () => {
    const wrong = [a.container_no.slice(0, 4) + ' ' + a.container_no.slice(4), d.container_no];   // a (spaced) + d instead of c
    const r = await code(() => conf('jed', R.id, { counted: wrong }));
    const ok = await conf('jed', R.id, { counted: wrong, note: 'الحاوية c لم تُجد في الساحة، وd وُجدت (اختبار)' });
    return (r === 'MRS_NOTE_REQUIRED recon_mismatch' && J(ok.missing) === J([c.container_no.replace(/\s/g, '')]) && J(ok.extra) === J([d.container_no.replace(/\s/g, '')])
      && ok.confirmed_at && !ok.matched) || J({ r, ok });
  });
  await check('a confirmed day is frozen: confirm again refused, prepare returns it unchanged, a direct update refused', async () => {
    const r1 = await code(() => conf('jed', R.id, { counted: [] }));
    const p = await prep('jed', JED, Y, today);
    const r2 = await code(() => q(`UPDATE public.temp_yard_recon SET note = 'x' WHERE id = $1`, [R.id]));
    return (r1 === 'MRS_BAD_TRANSITION recon_confirmed' && p.id === R.id && p.confirmed_at && r2 === 'MRS_IMMUTABLE recon_confirmed') || J({ r1, r2 });
  });
  await check('an exact count matches without a note; the list reader sees it for the branch, not for DMM; the identity holds on an empty day', async () => {
    const yday = await rday(-1);
    const r = await prep('jed', JED, Y, yday);
    const ok = await conf('jed', r.id, { counted: r.expected });
    const l1 = await rpc('jed', `SELECT public.list_temp_yard_recon($1, $2) r`, [A, { yard_party_id: Y }]);
    const l2 = await rpc('dmm', `SELECT public.list_temp_yard_recon($1, $2) r`, [A, { yard_party_id: Y }]);
    const Y2 = await party(['yard']);
    const e = await prep('jed', JED, Y2, today);
    return (ok.matched && l1.items.length === 2 && l2.items.length === 0 && ok.partial_day === false && e.partial_day === true && e.expected.length === 0) || J({ ok, l1: l1.items.length, l2: l2.items.length });
  });
}

/* ================================================================== 6. shift handover */
async function secHandover() {
  section('6. the shift handover (only the receiving person confirms, one case at a time)');
  const t = await mkTx({ n: 3 });
  await owners('jed', t.ctrs[0].id, { owner_user_id: U.jed, backup_user_id: U.jed2 });
  await owners('jed', t.ctrs[1].id, { owner_user_id: U.jed2, backup_user_id: U.jed });
  await nextAct('jed', { container_ids: [t.ctrs[0].id], next_action: 'الاتصال بالسائق (اختبار)', owner_user_id: U.jed, due_at: later(5) });
  let H;
  await check('the receiver must be staff of the branch and not the sender; given containers must be open ones of the branch', async () => {
    const r = [await code(() => hStart('jed', JED, {})), await code(() => hStart('jed', JED, { to_user_id: U.jed })),
      await code(() => hStart('jed', JED, { to_user_id: U.dmm })), await code(() => hStart('jed', JED, { to_user_id: U.portal })),
      await code(() => hStart('jed', JED, { to_user_id: U.jed2, container_ids: [T1.ctrs[2].id] })),
      await code(() => hStart('acc', JED, { to_user_id: U.jed2 })), await code(() => hStart('dmm', JED, { to_user_id: U.jed2 }))];
    return J(r) === J(['MRS_REQUIRED to_user_id', 'MRS_INVALID to_user_id', 'MRS_INVALID to_user_id', 'MRS_INVALID to_user_id',
      'MRS_INVALID container_ids', 'MRS_FORBIDDEN role', 'MRS_NOT_FOUND branch']) || J(r);
  });
  await check('by default the open containers the sender is responsible for or backs up (SOC left out); the last next action is the summary', async () => {
    H = await hStart('jed', JED, { to_user_id: U.jed2, note: 'نهاية المناوبة' });
    const ids = H.items.map(i => i.container_id);
    const it0 = H.items.find(i => i.container_id === t.ctrs[0].id);
    return (ids.includes(t.ctrs[0].id) && ids.includes(t.ctrs[1].id) && !ids.includes(t.ctrs[2].id) && !ids.includes(T1.ctrs[1].id)
      && !ids.includes(T1.ctrs[0].id) && it0.summary === 'الاتصال بالسائق (اختبار)' && H.closed_at === null) || J(H);
  });
  await check('«البديل يؤكد»: a container whose backup is someone else is not handed to another colleague (left out by default, refused when named)', async () => {
    // T1.ctrs[0]: responsible jed, backup admin (section 3)
    const r = await code(() => hStart('jed', JED, { to_user_id: U.jed2, container_ids: [T1.ctrs[0].id] }));
    const ok = await hStart('jed', JED, { to_user_id: U.admin, container_ids: [T1.ctrs[0].id] });
    return (r === 'MRS_INVALID not_backup' && ok.items.length === 1 && ok.to_user_id === U.admin) || J({ r, ok });
  });
  await check('only the receiving person confirms (the sender, the admin, DMM refused); one case at a time; closed after the last; a follow-up row per case', async () => {
    const i0 = H.items[0].id;
    const r = [await code(() => hConf('jed', i0)), await code(() => hConf('admin', i0)), await code(() => hConf('dmm', i0))];
    let h = await hConf('jed2', i0, { note: 'استلمت' });
    const r2 = await code(() => hConf('jed2', i0));
    const open1 = h.closed_at === null;
    for (const it of H.items.slice(1)) h = await hConf('jed2', it.id);
    const fu = await one(`SELECT count(*)::int n FROM public.container_followups WHERE kind = 'handover' AND container_id = ANY ($1)`, [H.items.map(i => i.container_id)]);
    const l = await rpc('jed2', `SELECT public.list_shift_handovers($1, $2) r`, [A, { status: 'all' }]);
    return (J(r) === J(['MRS_FORBIDDEN not_receiver', 'MRS_FORBIDDEN not_receiver', 'MRS_NOT_FOUND handover_item']) && r2 === 'MRS_BAD_TRANSITION confirmed'
      && open1 && h.closed_at && fu.n === H.items.length && l.items.some(x => x.id === H.id)) || J({ r, r2, h, fu });
  });
  await check('list_shift_handovers gives the staff of the branches in scope (to pick the receiver): JED staff + org-wide staff, never DMM-only / a client / another org', async () => {
    const l = await rpc('jed', `SELECT public.list_shift_handovers($1, $2) r`, [A, {}]);
    const ids = l.staff.filter(x => x.branch_id === JED).map(x => x.user_id);
    return (ids.includes(U.jed) && ids.includes(U.jed2) && ids.includes(U.admin) && !ids.includes(U.dmm) && !ids.includes(U.portal) && !ids.includes(U.staffB)
      && l.staff.every(x => x.branch_id === JED) && l.me === U.jed) || J(l.staff);
  });
  await check('the handover changed no responsible person by itself', async () => {
    const o = await one(`SELECT owner_user_id FROM public.container_return_ops WHERE container_id = $1`, [t.ctrs[0].id]);
    return o.owner_user_id === U.jed || J(o);
  });
}

/* ================================================================== 7. escalating alerts + next action */
async function secAlerts() {
  section('7. escalating alerts (Riyadh day edges, the setting, impossible, closed only by a next action)');
  const t = await mkTx({ n: 6 });
  const [c72, c48, c24, cImp, cSoc, cNo] = t.ctrs.map(x => x.id);
  await q(`UPDATE public.containers SET return_deadline = app.creg_day(now()) + 2 WHERE id = $1`, [c72]);
  await q(`UPDATE public.containers SET return_deadline = app.creg_day(now()) + 1 WHERE id = $1`, [c48]);
  await q(`UPDATE public.containers SET return_deadline = app.creg_day(now()) WHERE id = ANY ($1)`, [[c24, cImp, cSoc]]);
  for (const c of [c72, c48, c24, cImp]) await owners('jed', c, { owner_user_id: U.jed, backup_user_id: U.jed2 });
  // planned in an hour, but always before the end of the Riyadh day (the run may start just before midnight Riyadh)
  const endToday = (await one(`SELECT app.creg_due_at(NULL, app.creg_day(now())) d`)).d;
  await pickup('jed', c24, { empty_pickup_at: new Date(Math.min(Date.now() + 3600000, endToday.getTime() - 60000)).toISOString() });
  await soc('jed', cSoc, { shipper_owned: true, note: 'ملك الشاحن (اختبار)' });
  const now = new Date().toISOString();
  const ON = { alerts_from: (await one(`SELECT (app.creg_day(now()) - 2)::text d`)).d };
  await check('the register alerts are off until the owner sets the start day (alerts_from, default null); older containers stay out; a bad day is refused', async () => {
    const creg = x => x.filter(r => /^creg_/.test(r.kind));
    const off = creg((await causes(now, c24)).concat(await causes(now, cNo), await causes(now, cImp)));
    const old = await mkTx({ n: 1 });
    await q(`UPDATE public.containers SET gate_out_at = now() - interval '10 days', return_deadline = app.creg_day(now()) WHERE id = $1`, [old.ctrs[0].id]);
    await rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, ON, 'تشغيل تنبيهات السجل (اختبار)']);
    const o = creg(await causes(now, old.ctrs[0].id));
    const on = creg(await causes(now, cNo));
    const bad = [await code(() => rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, { alerts_from: '2026-13-01' }, 'اختبار'])),
      await code(() => rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, { alerts_from: 5 }, 'اختبار']))];
    const g = await rpc('jed', `SELECT public.get_creg_rules($1) r`, [A]);
    return (off.length === 0 && o.length === 0 && on.some(r => r.kind === 'creg_no_owner') && J(bad) === J(['MRS_INVALID creg_rule', 'MRS_INVALID creg_rule'])
      && g.rules.alerts_from === ON.alerts_from && g.defaults.alerts_from === null) || J({ off, o, on, bad, g });
  });
  await check('the due time is the end of the Riyadh day: least(plan, deadline) + 1 at 21:00Z the day before', async () => {
    const r = await one(`SELECT app.creg_due_at('2026-12-20', NULL)::text a, app.creg_due_at('2026-12-22', '2026-12-20')::text b, app.creg_due_at(NULL, NULL) c`);
    return (/^2026-12-20 21:00:00/.test(r.a) && r.a === r.b && r.c === null) || J(r);
  });
  await check('levels with the default 72 / 48 / 24: 2 days left → 72 warning; 1 day → 48 warning naming the responsible + backup; today → 24 critical «للمشرف»', async () => {
    const a = await causes(now, c72), b = await causes(now, c48), c = await causes(now, c24);
    const e = x => x.find(r => r.kind === 'creg_escalation');
    return (e(a) && e(a).dedupe_key.endsWith(':72') && e(a).severity === 'warning' && !/المسؤول/.test(e(a).title_ar)
      && e(b) && e(b).dedupe_key.endsWith(':48') && e(b).severity === 'warning' && /المسؤول: تجريبي jed، البديل: تجريبي jed2/.test(e(b).title_ar)
      && e(c) && e(c).dedupe_key.endsWith(':24') && e(c).severity === 'critical' && /للمشرف/.test(e(c).title_ar) && /supervisor/.test(e(c).title_en)
      && !c.some(r => r.kind === 'creg_impossible')) || J({ a, b, c });
  });
  await check('the level edge is exact: at due − 72 h the 72 level, one second earlier nothing', async () => {
    const due = (await one(`SELECT app.creg_due_at(NULL, return_deadline) d FROM public.containers WHERE id = $1`, [c72])).d;
    const at = new Date(due.getTime() - 72 * 3600000).toISOString(), before = new Date(due.getTime() - 72 * 3600000 - 1000).toISOString();
    const x = await causes(at, c72), y = await causes(before, c72);
    return (x.some(r => r.dedupe_key.endsWith(':72')) && !y.some(r => r.kind === 'creg_escalation')) || J({ x, y });
  });
  await check('the setting moves the levels (owner + reason): [100, 48] → the 2-day container is at 100, the 1-day one at 48 and critical', async () => {
    await rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, Object.assign({}, ON, { escalation_hours: [100, 48] }), 'اختبار']);
    const a = await causes(now, c72), b = await causes(now, c48);
    await rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, ON, 'اختبار']);
    const e = x => x.find(r => r.kind === 'creg_escalation');
    return (e(a) && e(a).dedupe_key.endsWith(':100') && e(a).severity === 'warning' && e(b) && e(b).dedupe_key.endsWith(':48') && e(b).severity === 'critical') || J({ a, b });
  });
  await check('impossible fires at once: no pickup inside the last level; a pickup planned after the due time', async () => {
    const a = await causes(now, cImp);
    await pickup('jed', c72, { empty_pickup_at: later(24 * 5) });
    const b = await causes(now, c72);
    return (a.some(r => r.kind === 'creg_impossible' && r.severity === 'critical' && /لا يوجد استلام مخطط/.test(r.title_ar))
      && b.some(r => r.kind === 'creg_impossible' && /بعد آخر موعد/.test(r.title_ar))) || J({ a, b });
  });
  await check('no responsible person → creg_no_owner; SOC → no creg_* alert at all', async () => {
    const a = await causes(now, cNo), s = await causes(now, cSoc);
    return (a.some(r => r.kind === 'creg_no_owner') && s.length === 0) || J({ a, s });
  });
  await check('«not updated» only when its hours are set (default off)', async () => {
    const x = (await causes(later(24 * 30), cNo)).filter(r => r.kind === 'creg_stale');
    await rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, Object.assign({}, ON, { not_updated_hours: 2 }), 'اختبار']);
    const y = (await causes(later(3), cNo)).filter(r => r.kind === 'creg_stale');
    await rpc('admin', `SELECT public.set_creg_rules($1, $2, $3) r`, [A, ON, 'اختبار']);
    return (x.length === 0 && y.length === 1) || J({ x, y });
  });
  await check('record_next_action: what / who (staff of the branch) / when (not past) required; writers only; unknown key', async () => {
    const p = { container_ids: [c48], next_action: 'طلب تمديد من الوكيل', owner_user_id: U.jed2, due_at: later(6) };
    const w = o => Object.assign({}, p, o);
    const r = [await code(() => nextAct('jed', w({ next_action: '' }))), await code(() => nextAct('jed', w({ owner_user_id: null }))),
      await code(() => nextAct('jed', w({ due_at: null }))), await code(() => nextAct('jed', w({ due_at: ago(1) }))),
      await code(() => nextAct('jed', w({ owner_user_id: U.dmm }))), await code(() => nextAct('jed', w({ owner_user_id: U.portal }))),
      await code(() => nextAct('acc', p)), await code(() => nextAct('dmm', p)), await code(() => nextAct('jed', w({ x: 1 })))];
    const dir = await code(() => q(`INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note, next_action) VALUES ($1, $2, $3, 'note', 'x', 'y')`, [A, t.id, c48]));
    return (J(r) === J(['MRS_REQUIRED next_action', 'MRS_REQUIRED owner_user_id', 'MRS_REQUIRED due_at', 'MRS_INVALID due_at', 'MRS_INVALID owner_user_id',
      'MRS_INVALID owner_user_id', 'MRS_FORBIDDEN role', 'MRS_INVALID container_ids', 'MRS_INVALID unknown_key']) && dir === 'MRS_INVALID next_action') || J({ r, dir });
  });
  await check('an alert stays until a next action is recorded; manual resolve of a creg_* alert is refused (MRS_NEXT_ACTION_REQUIRED), an old kind still closes by hand', async () => {
    await q(`SELECT app.refresh_alerts_core($1, now())`, [A]);
    const al = await one(`SELECT id FROM public.operational_alerts WHERE dedupe_key = $1`, ['creg_escalation:' + c48 + ':48']);
    const r1 = await code(() => rpc('jed', `SELECT public.resolve_alert($1, $2) r`, [al.id, 'تم']));
    const old = await one(`SELECT id FROM public.operational_alerts WHERE kind = 'empty_return_due' AND container_id = $1`, [c48]);
    const r2 = old ? await rpc('jed', `SELECT public.resolve_alert($1, $2) r`, [old.id, 'اتصلنا بالعميل']) : null;
    const st = await one(`SELECT status FROM public.operational_alerts WHERE id = $1`, [al.id]);
    return (r1 === 'MRS_NEXT_ACTION_REQUIRED creg_escalation' && st.status === 'open' && r2 && r2.status === 'resolved') || J({ r1, r2, st });
  });
  await check('a recorded next action (inside the level, date not passed) closes the alert at the next refresh; after its date it comes back', async () => {
    await nextAct('jed', { container_ids: [c48], next_action: 'طلب تمديد من الوكيل', owner_user_id: U.jed2, due_at: later(6) });
    await q(`SELECT app.refresh_alerts_core($1, now())`, [A]);
    const a = await one(`SELECT status, resolution FROM public.operational_alerts WHERE dedupe_key = $1`, ['creg_escalation:' + c48 + ':48']);
    const back = await causes(later(7), c48);
    return (a.status === 'resolved' && a.resolution === 'auto' && back.some(r => r.kind === 'creg_escalation')) || J({ a, back });
  });
  await check('the next level needs a new next action (an action recorded in the 72 level does not close the 48 level)', async () => {
    await nextAct('jed', { container_ids: [c72], next_action: 'متابعة', owner_user_id: U.jed, due_at: later(24 * 10) });
    const now72 = await causes(now, c72);
    const due = (await one(`SELECT app.creg_due_at(NULL, return_deadline) d FROM public.containers WHERE id = $1`, [c72])).d;
    const at48 = await causes(new Date(due.getTime() - 47 * 3600000).toISOString(), c72);
    return (!now72.some(r => r.kind === 'creg_escalation') && at48.some(r => r.dedupe_key.endsWith(':48'))) || J({ now72, at48 });
  });
  await check('setting the responsible person removes creg_no_owner at the next refresh', async () => {
    await q(`SELECT app.refresh_alerts_core($1, now())`, [A]);
    const a = await one(`SELECT status FROM public.operational_alerts WHERE dedupe_key = $1`, ['creg_no_owner:' + cNo]);
    await owners('jed', cNo, { owner_user_id: U.jed2, backup_user_id: U.jed });
    await q(`SELECT app.refresh_alerts_core($1, now())`, [A]);
    const b = await one(`SELECT status, resolution FROM public.operational_alerts WHERE dedupe_key = $1`, ['creg_no_owner:' + cNo]);
    return (a.status === 'open' && b.status === 'resolved' && b.resolution === 'auto') || J({ a, b });
  });
  await check('list_alerts accepts the new kinds (alert_kind labels exist)', async () => {
    const r = await rpc('jed', `SELECT public.list_alerts($1, $2) r`, [A, { kind: 'creg_impossible' }]);
    const l = await one(`SELECT count(*)::int n FROM public.status_labels WHERE domain = 'alert_kind' AND code LIKE 'creg\\_%'`);
    return (r.items.length >= 1 && l.n === 4) || J({ r: r.items.length, l });
  });
}

/* ================================================================== 8. register reader */
async function secRegister() {
  section('8. the register reader (new tiles, SOC left out, branch scope)');
  const r = await register('jed');
  await check('every tile total equals the rows of that tile; the new tiles are accepted filters; an unknown tile refused', async () => {
    const tiles = ['temp_yard', 'on_way', 'no_owner', 'miss_driver', 'impossible', 'overdue', 'cannot_return', 'stale'];
    const bad = [];
    for (const k of tiles) {
      const x = await register('jed', { tile: k, status: 'all' });
      if (x.total !== r.totals[k] || !x.items.every(i => i.flags[k])) bad.push({ k, total: x.total, t: r.totals[k] });
    }
    const u = await code(() => register('jed', { tile: 'weird' }));
    return (bad.length === 0 && u === 'MRS_INVALID tile' && r.totals.temp_yard >= 1 && r.totals.no_owner >= 1 && r.totals.impossible >= 1) || J({ bad, u, totals: r.totals });
  });
  await check('SOC containers are left out and counted (soc_excluded); the row carries responsible / backup, custody, route, pickup, next action', async () => {
    const ids = r.items.map(i => i.id);
    const socIds = (await q(`SELECT container_id FROM public.container_return_ops WHERE shipper_owned`)).map(x => x.container_id);
    const withOps = r.items.find(i => i.ops && i.ops.owner_name);
    const inYard = r.items.find(i => i.custody);
    return (socIds.length >= 2 && socIds.every(id => !ids.includes(id)) && r.soc_excluded === socIds.length && withOps && inYard
      && inYard.route_state === 'temp_yard' && inYard.flags.temp_yard && 'next_action' in withOps && r.last_level_hours === 24) || J({ soc: r.soc_excluded, socIds });
  });
  await check('«overdue» / «due soon» plan on the earlier date: a passed last free day plan counts as overdue even with a later return deadline', async () => {
    const t = await mkTx({ n: 2, deadline: await rday(7) });
    for (const [c, d] of [[t.ctrs[0].id, -1], [t.ctrs[1].id, 1]]) {
      await q(`INSERT INTO public.container_free_time (org_id, transaction_id, container_id, computed_lfd) VALUES ($1, $2, $3, app.creg_day(now()) + $4::int)`, [A, t.id, c, d]);
    }
    const x = await register('jed', { q: t.ctrs[0].container_no });
    const y = await register('jed', { q: t.ctrs[1].container_no });
    const ov = await register('jed', { tile: 'overdue' });
    const a = x.items.find(i => i.id === t.ctrs[0].id), b = y.items.find(i => i.id === t.ctrs[1].id);
    return (a && a.flags.overdue === true && a.return_deadline === (await rday(7)) && b && b.flags.overdue === false
      && (y.lead_days == null || b.flags.due_soon === (y.lead_days >= 1)) && ov.items.some(i => i.id === t.ctrs[0].id)) || J({ a: a && a.flags, b: b && b.flags, lead: y.lead_days });
  });
  await check('branch scope: the DMM clerk sees none of these JED rows; the portal and another org are refused; anon has no access', async () => {
    const d = await register('dmm');
    const p = await code(() => register('portal'));
    const b = await code(() => rpc('staffB', `SELECT public.containers_register($1, '{}') r`, [A]));
    const a = await code(() => as('anon', `SELECT public.containers_register($1, '{}') r`, [A]));
    return (d.items.every(i => i.transactions.branch_id !== JED) && /^MRS_FORBIDDEN/.test(p) && /^MRS_FORBIDDEN/.test(b) && a === 'perm') || J({ p, b, a });
  });
}

/* ================================================================== 9. RLS, privileges, side effects */
const TABLES = ['container_return_ops', 'temp_yard_custody', 'temp_yard_recon', 'shift_handovers', 'shift_handover_items'];
async function secSide(snap) {
  section('9. RLS, privileges, conversion, side effects');
  await check('RLS: branch staff read; DMM / the portal / another org read nothing; anon has no grant; nobody writes directly', async () => {
    const bad = [];
    for (const tb of TABLES) {
      const own = (await as('jed', `SELECT count(*)::int n FROM public.${tb}`))[0].n;
      for (const w of ['dmm', 'portal', 'staffB']) {
        const n = (await as(w, `SELECT count(*)::int n FROM public.${tb} WHERE org_id = $1 AND ${tb === 'temp_yard_recon' || tb === 'shift_handovers' ? 'branch_id' : '(SELECT branch_id FROM public.transactions t WHERE t.id = transaction_id)'} = $2`, [A, JED]))[0].n;
        if (n) bad.push({ tb, w, n });
      }
      const ins = await code(() => as('jed', `INSERT INTO public.${tb} (org_id) VALUES ($1)`, [A]));
      const an = await code(() => as('anon', `SELECT 1 FROM public.${tb}`));
      if (!own || ins !== 'perm' || an !== 'perm') bad.push({ tb, own, ins, an });
    }
    const rls = await q(`SELECT relname FROM pg_class WHERE relname = ANY ($1) AND relrowsecurity`, [TABLES]);
    return (bad.length === 0 && rls.length === TABLES.length) || J(bad);
  });
  await check('privileges: the app.creg_* helpers of this file are not callable by API roles', async () => {
    const r = await q(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND p.proname IN ('creg_alert_causes','creg_ops_row','creg_recon_lists','creg_is_branch_staff','creg_lock_custody')
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`);
    return r.length === 0 || J(r);
  });
  await check('conversion: the five tables are in app.convert_delete_tables (items before handovers), not in the keep list; no duplicates', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t, k = (await one(`SELECT app.convert_keep_tables() t`)).t;
    const five = TABLES.map(x => 'public.' + x);
    return (five.every(x => t.includes(x) && !k.includes(x)) && new Set(t).size === t.length
      && t.indexOf('public.shift_handover_items') < t.indexOf('public.shift_handovers') && t.indexOf('public.temp_yard_recon') < t.indexOf('public.parties')) || J(t.length);
  });
  await check('nothing was sent, no stage moved, no Daftra / billing row; the transactions kept their stage', async () => {
    const now = await counts();
    return J(now) === J(snap) || J({ snap, now });
  });
  const supa = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: the wrappers call the RPCs', () => {
    const fns = { setContainerOwners: 'set_container_owners', setContainerSoc: 'set_container_soc', setEmptyPickup: 'set_empty_pickup',
      setContainerRoute: 'set_container_route', tempYardIn: 'temp_yard_in', setCustodyPlan: 'set_custody_plan', confirmDriverLeft: 'confirm_driver_left',
      tempYardOut: 'temp_yard_out', listContainerOps: 'list_container_ops', listTempYardCustody: 'list_temp_yard_custody',
      tempYardReconPrepare: 'temp_yard_recon_prepare', tempYardReconConfirm: 'temp_yard_recon_confirm', listTempYardRecon: 'list_temp_yard_recon',
      startShiftHandover: 'start_shift_handover', confirmHandoverItem: 'confirm_handover_item', listShiftHandovers: 'list_shift_handovers',
      recordNextAction: 'record_next_action' };
    const miss = Object.keys(fns).filter(k => !new RegExp(k + ': ' + k).test(supa) || !supa.includes("'" + fns[k] + "'"));
    return miss.length === 0 || 'missing ' + miss.join(', ');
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
  const snap = await counts();
  for (const s of [secOwners, secCustody, secRecon, secHandover, secAlerts, secRegister]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  try { await secSide(snap); } catch (e) { fail('section secSide aborted', errText(e)); }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
