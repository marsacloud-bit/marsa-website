#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 3 «سجل الحاويات»: «تعذّر الرد» per container, the ready-made message texts, the change of the return
  place: migration 20261225000100_creg_cannot_return.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Every name, place and date here is INVENTED for the test; no shipping line's or customer's real data.

  Covers: file conventions + all_migrations.sql; the re-created functions (verbatim except the «CR3» lines); preflight; an
  existing database + re-run on itself; «تعذّر الرد» (writers of the branch, evidence documents of the same transaction, one
  open period, no overlap, end ≥ start, closed = frozen, a returned container refused, never closed by the return itself,
  RLS: other branch / portal / anon); the change of the return place (both instructions kept, the existing 'return_plan'
  event, the extra trip reference); the message texts (built-in Arabic + English, org override by the owner + reason, unknown
  placeholder, back to the built-in text, a new code without text, the extension template untouched, render stores and sends
  nothing); the follow-up log (statement «تم الإرسال», agent answer, append-only); the closing rule (depot ≠ approved yard
  needs a note; the existing evidence guard unchanged; no yard = as before); the register reader (flag / tile / total
  cannot_return); nothing sent, no stage moved, no Daftra / billing row.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/creg-cannot-return-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261225000100_creg_cannot_return.sql';
const PREV = '20261224000100_creg_free_time.sql';
const SRC = fs.readFileSync(path.join(MIG_DIR, MIG), 'utf8');
// later phases (each has its own suite) may follow this file
const LATER_PHASES = ['20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in creg-cannot-return-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org
const B = 'c4e60000-0000-4000-8000-0000000000c0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'c4e60000-0000-4000-8000-0000000000c1';
const U = {
  admin: 'c5ef0000-0000-4000-8000-000000000001',   // admin of A (org-wide): the owner
  acc: 'c5ef0000-0000-4000-8000-000000000002',     // accountant of A: staff, not a transport writer
  jed: 'c5ef0000-0000-4000-8000-000000000003',     // clearance_staff of A, JED (transport writer)
  dmm: 'c5ef0000-0000-4000-8000-000000000004',     // clearance_staff of A, DMM only
  portal: 'c5ef0000-0000-4000-8000-000000000005',  // client user of CLIENT_A
  staffB: 'c5ef0000-0000-4000-8000-000000000006'   // admin of B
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
const nextCtr = () => iso('TSTU', String(620000 + (++ctrSeq)));
const nextBl = () => 'TESTBLCN' + String(500000 + (++blSeq));

const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@cregcr.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.acc}','acc'),('${U.jed}','jed'),('${U.dmm}','dmm'),('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@cregcr.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'cregcr-org-b', 'مؤسسة ب', 'Cregcr org B', 'CRC', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'),
    ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
  UPDATE public.clients SET email = 'client-a@cregcr.example.com' WHERE id = '${CLIENT_A}';
`;

async function party(kinds, o) {
  const x = Object.assign({ org: A, name: 'تجريبي — جهة ' + (++pSeq), en: 'Test party ' + pSeq, email: null }, o || {});
  return (await one(`INSERT INTO public.parties (org_id, kinds, name_ar, name_en, email) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [x.org, kinds, x.name, x.en, x.email])).id;
}
// a sea import transaction with containers and a primary B/L of agent `ag`
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, n: 1, ag: null }, o || {});
  const tx = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, port_code) VALUES ($1, $2, $3, 'import', 'sea', 'SAJED') RETURNING id, ref`,
    [x.org, x.branch, x.client]);
  const bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number, shipping_agent_id) VALUES ($1, $2, $3) RETURNING id`, [x.org, nextBl(), x.ag])).id;
  await q(`INSERT INTO public.transaction_bls (transaction_id, bl_id, org_id, is_primary) VALUES ($1, $2, $3, true)`, [tx.id, bl, x.org]);
  const ctrs = [];
  for (let i = 0; i < x.n; i++) {
    ctrs.push(await one(`INSERT INTO public.containers (org_id, transaction_id, container_no, container_type, return_deadline, return_yard_party_id, return_location)
                         VALUES ($1, $2, $3, '40ft', $4, $5, $6) RETURNING id, container_no`, [x.org, tx.id, nextCtr(), x.deadline || null, x.yard || null, x.location || null]));
  }
  return { id: tx.id, ref: tx.ref, bl, ctrs, org: x.org };
}
async function mkDoc(t) {
  const id = crypto.randomUUID();
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, mime_type, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'other', $4, $5, 'evidence.pdf', 'application/pdf', 120000, $6)`,
    [id, t.org, t.id, t.org + '/' + t.id + '/' + id + '/evidence.pdf', crypto.randomBytes(32).toString('hex'), U.jed]);
  return id;
}
const openCr = (who, c, p) => rpc(who || 'jed', `SELECT public.open_cannot_return($1, $2) r`, [c, p]);
const closeCr = (who, id, p) => rpc(who || 'jed', `SELECT public.close_cannot_return($1, $2) r`, [id, p]);
const listCr = (who, tx) => rpc(who || 'jed', `SELECT public.list_cannot_return($1) r`, [tx]);
const changeYard = (who, c, p) => rpc(who || 'jed', `SELECT public.change_container_return_yard($1, $2) r`, [c, p]);
const render = (who, codeName, p) => rpc(who || 'jed', `SELECT public.creg_render_message($1, $2) r`, [codeName, p]);
const setTpl = (who, codeName, tpl, reason, org) => rpc(who || 'admin', `SELECT public.set_creg_template($1, $2, $3, $4) r`, [org || A, codeName, tpl, reason === undefined ? 'نص المكتب' : reason]);
const register = (who, f) => rpc(who || 'jed', `SELECT public.containers_register($1, $2) r`, [A, f || {}]);
const createProof = (who, tx, p) => rpc(who || 'jed', `SELECT public.create_empty_return_proof($1, $2) r`, [tx, p]);
const verifyProof = (who, id, p) => rpc(who || 'jed', `SELECT public.verify_empty_return_proof($1, $2) r`, [id, p || {}]);
const ago = h => new Date(Date.now() - h * 3600000).toISOString();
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
async function secFile() {
  section('1. file conventions + all_migrations.sql');
  await check('encoding guard, preflight on 20261224000100, schema_versions row, no BEGIN/COMMIT, down-path, search_path pinned on every function, public RPCs SECURITY DEFINER', () => {
    const heads = SRC.match(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g) || [];
    const bad = heads.filter(h => !/SET search_path = ''/.test(h));
    const pub = heads.filter(h => /FUNCTION public\./.test(h));
    return (/ENCODING ERROR/.test(SRC) && /version = '20261224000100'/.test(SRC) && /VALUES \('20261225000100', 'creg_cannot_return'\)/.test(SRC)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(SRC) && /Down-path:/.test(SRC) && bad.length === 0 && pub.length === 12
      && pub.every(h => /SECURITY DEFINER/.test(h))) || J({ n: heads.length, bad: bad.map(b => b.slice(0, 80)), pub: pub.length });
  });
  await check('value lists are status_labels rows checked in code, never CHECK (x IN …) lists; no number from the study (no free days, no amounts)', () => {
    const c = SRC.replace(/--.*$/gm, '');
    const lists = c.match(/CHECK \(\s*\w+ IN \(/g) || [];
    return (lists.length === 0 && /app\.is_code\('cannot_return_reason'/.test(c) && /app\.is_code\('return_change_reason'/.test(c)
      && /app\.is_code\('creg_msg_template'/.test(c) && /app\.is_code\('creg_action'/.test(c)
      && !/free_days|amount|numeric\(/i.test(c.replace(/CREATE OR REPLACE FUNCTION public\.containers_register[\s\S]*?END \$\$;/, ''))) || J(lists);
  });
  await check('re-created functions name their source and mark the changed lines «CR3»; their other lines are the source verbatim', () => {
    const bad = [];
    for (const [f, name] of [['20261121000100_legacy_appt.sql', 'public.verify_empty_return_proof'],
      ['20261224000100_creg_free_time.sql', 'public.containers_register'], ['20261224000100_creg_free_time.sql', 'app.convert_delete_tables']]) {
      const a = fnSrc(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'), name), b = fnSrc(SRC, name);
      const strip = l => l.replace(/\s+-- CR3$/, '').trimEnd();
      const extra = b.filter(l => !a.map(x => x.trimEnd()).includes(strip(l)) || /-- CR3$/.test(l)).filter(l => !/-- CR3$/.test(l));
      const lost = a.filter(l => !b.map(strip).includes(l.trimEnd()));
      // a lost line must be one that a «CR3» line replaced (same start)
      const lostOk = lost.every(l => b.some(x => /-- CR3$/.test(x) && strip(x).startsWith(l.trimEnd().replace(/\)+;?$|,$/, '').slice(0, 40))));
      if (extra.length || !lostOk) bad.push({ name, extra, lost });
      if (!new RegExp('-- from ' + f.replace(/\./g, '\\.') + ' \\(latest\\), lines changed are marked «CR3»\\n(--.*\\n)*' + 'CREATE OR REPLACE FUNCTION ' + name.replace('.', '\\.')).test(SRC)) bad.push({ name, header: false });
    }
    return bad.length === 0 || J(bad);
  });
  await check('the source of each re-created function is the latest one before this file', () => {
    const before = migFiles().filter(f => f < MIG);
    const latest = name => before.filter(f => fs.readFileSync(path.join(MIG_DIR, f), 'utf8').includes('CREATE OR REPLACE FUNCTION ' + name + '(')).slice(-1)[0];
    const r = [latest('public.verify_empty_return_proof'), latest('public.containers_register'), latest('app.convert_delete_tables')];
    return J(r) === J(['20261121000100_legacy_appt.sql', '20261224000100_creg_free_time.sql', '20261224000100_creg_free_time.sql']) || J(r);
  });
  await check('nothing in the file sends, moves a stage, touches Daftra / billing / messages, or writes containers outside the re-created proof check', () => {
    const c = SRC.replace(/--.*$/gm, '').replace(/CREATE OR REPLACE FUNCTION app\.convert_delete_tables\(\)[\s\S]*?\n\$\$;/, '')
      .replace(/CREATE OR REPLACE FUNCTION public\.verify_empty_return_proof[\s\S]*?END \$\$;/, '');
    return (!/msg_outbound|msg_jobs|daftra_|billing_intents|net\.http|smtp|operational_status\s*=|UPDATE public\.containers|UPDATE public\.transactions/i.test(c)
      && !/\bDELETE\s+FROM\b/i.test(c) && !/\bTRUNCATE\b/i.test(c) && !/DROP\s+(TABLE|FUNCTION)/i.test(c)) || 'forbidden statement';
  });
  await check('the built-in texts name no agent, line or yard and carry Arabic + English', () => {
    const t = SRC.slice(SRC.indexOf('FUNCTION app.creg_builtin_templates'), SRC.indexOf('FUNCTION app.creg_placeholders_check'));
    return (/السادة \{\{agent_name\}\}/.test(t) && /Dear \{\{agent_name_en\}\}/.test(t) && !/MAERSK|MSC|CMA|COSCO|HAPAG|EVERGREEN|ONE LINE|بحري/i.test(t)) || 'texts';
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
    await check('without creg_free_time: exact preflight message, nothing created', async () =>
      (msg.startsWith('CREG CANNOT RETURN preflight: apply creg_free_time (20261224000100) first')
        && (await one(`SELECT to_regclass('public.container_cannot_return') IS NULL n`)).n) || msg);
  });
  await d0.close();
  const d = await freshDb(MIG);
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const t = await mkTx({ deadline: '2026-12-01' });
    const before = await q(`SELECT id, return_deadline::text, return_status, return_yard_party_id, updated_at FROM public.containers ORDER BY id`);
    const orgs = await q(`SELECT id, settings FROM public.organizations ORDER BY id`);
    await d.exec(SRC);
    await check('an existing container keeps every field; no period / change / follow-up row is invented; the org settings are unchanged', async () => {
      const after = await q(`SELECT id, return_deadline::text, return_status, return_yard_party_id, updated_at FROM public.containers ORDER BY id`);
      const n = await one(`SELECT (SELECT count(*) FROM public.container_cannot_return)::int a, (SELECT count(*) FROM public.container_return_changes)::int b,
                                  (SELECT count(*) FROM public.container_followups)::int c`);
      const r = await register('jed');
      const x = r.items.find(i => i.id === t.ctrs[0].id);
      return (J(before) === J(after) && J(orgs) === J(await q(`SELECT id, settings FROM public.organizations ORDER BY id`))
        && n.a + n.b + n.c === 0 && x && x.cannot_return === null && x.flags.cannot_return === false && r.totals.cannot_return === 0) || J({ n, x });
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

/* ================================================================== 3. «تعذّر الرد» */
let T1, T2, D1, D2, DX, P1;
async function secCannot() {
  section('3. «تعذّر الرد» per container (writers of the branch; evidence; one open period; never closed by itself)');
  const ag = await party(['shipping_agent'], { email: 'agent@cregcr.example.com' });
  T1 = await mkTx({ n: 3, ag, deadline: '2026-12-10' });
  T2 = await mkTx({ n: 1, ag });
  D1 = await mkDoc(T1); D2 = await mkDoc(T1); DX = await mkDoc(T2);
  const c0 = T1.ctrs[0].id;
  const base = { reason: 'yard_full', started_at: ago(30), start_document_ids: [D1] };
  await check('only transport writers of the branch open a period: the DMM clerk, the accountant, another org, the portal → refused; anon has no access', async () => {
    const r = [];
    for (const w of ['dmm', 'acc', 'staffB', 'portal']) r.push(await code(() => openCr(w, c0, base)));
    const a = await code(() => as('anon', `SELECT public.open_cannot_return($1, '{}') r`, [c0]));
    return (r[0] === 'MRS_NOT_FOUND container' && r[1] === 'MRS_FORBIDDEN role' && r[2] === 'MRS_NOT_FOUND container' && r[3] === 'MRS_NOT_FOUND container' && a === 'perm') || J({ r, a });
  });
  await check('required: reason, start time, at least one evidence document; the reason is a settings code; a document of another transaction refused; no future start; ready ≤ start; unknown key', async () => {
    const r = [await code(() => openCr('jed', c0, Object.assign({}, base, { reason: undefined }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { started_at: undefined }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { start_document_ids: undefined }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { start_document_ids: [] }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { reason: 'weather' }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { start_document_ids: [DX] }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { started_at: new Date(Date.now() + 5 * 3600000).toISOString() }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { ready_at: ago(1) }))),
      await code(() => openCr('jed', c0, Object.assign({}, base, { surprise: 1 })))];
    return J(r) === J(['MRS_REQUIRED reason', 'MRS_REQUIRED started_at', 'MRS_REQUIRED start_document_ids', 'MRS_INVALID start_document_ids',
      'MRS_INVALID reason', 'MRS_INVALID document_ids', 'MRS_INVALID started_at', 'MRS_INVALID ready_at', 'MRS_INVALID unknown_key']) || J(r);
  });
  await check('a new reason in the settings list (status_labels) is accepted without a migration', async () => {
    await q(`INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES ('cannot_return_reason', 'test_reason_x', 8, 'سبب اختبار', 'Test reason', false)`);
    const r = await openCr('jed', T1.ctrs[2].id, Object.assign({}, base, { reason: 'test_reason_x' }));
    const c = await closeCr('jed', r.id, { ended_at: ago(29) });
    return (r.reason === 'test_reason_x' && c.open === false) || J(r);
  });
  await check('the clerk opens a period (reason, ready time + file, evidence, note, circular reference); the event and the audit trail are written', async () => {
    P1 = await openCr('jed', c0, Object.assign({}, base, { ready_at: ago(40), ready_document_id: D2, note: 'الساحة أبلغت بالامتلاء', circular_ref: 'تعميم اختبار 7' }));
    const ev = await one(`SELECT count(*)::int n FROM public.transaction_events WHERE transaction_id = $1 AND event_type = 'container_return' AND payload ->> 'op' = 'cannot_return_opened' AND payload ->> 'period_id' = $2`, [T1.id, P1.id]);
    const au = await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'container_cannot_return' AND row_id = $1`, [P1.id]).catch(() => ({ n: -1 }));
    return (P1.open === true && P1.reason === 'yard_full' && P1.circular_ref === 'تعميم اختبار 7' && P1.opened_by_name === 'jed' && J(P1.start_document_ids) === J([D1])
      && ev.n === 1 && au.n >= 1) || J({ P1, ev, au });
  });
  await check('one open period per container (MRS_BAD_TRANSITION cannot_return_open); the partial unique index holds for the owner too', async () => {
    const r = await code(() => openCr('jed', c0, base));
    const o = await code(() => q(`INSERT INTO public.container_cannot_return (org_id, transaction_id, container_id, reason, started_at, start_document_ids)
                                   VALUES ($1, $2, $3, 'yard_full', now(), ARRAY[$4]::uuid[])`, [A, T1.id, c0, D1]));
    return (r === 'MRS_BAD_TRANSITION cannot_return_open' && /duplicate key|period_overlap/.test(o)) || J({ r, o });
  });
  await check('no direct write from the API roles (insert / update / delete refused for staff)', async () => {
    const r = [await code(() => as('jed', `INSERT INTO public.container_cannot_return (org_id, transaction_id, container_id, reason, started_at, start_document_ids) VALUES ($1, $2, $3, 'other', now(), ARRAY[$4]::uuid[])`, [A, T1.id, T1.ctrs[1].id, D1])),
      await code(() => as('jed', `UPDATE public.container_cannot_return SET note = 'x' WHERE id = $1`, [P1.id])),
      await code(() => as('admin', `DELETE FROM public.container_cannot_return WHERE id = $1`, [P1.id]))];
    return r.every(x => x === 'perm') || J(r);
  });
  await check('close: end time required, not before the start, not in the future; then frozen (closed again / any change refused)', async () => {
    const r = [await code(() => closeCr('jed', P1.id, {})),
      await code(() => closeCr('jed', P1.id, { ended_at: ago(50) })),
      await code(() => closeCr('jed', P1.id, { ended_at: new Date(Date.now() + 5 * 3600000).toISOString() })),
      await code(() => closeCr('dmm', P1.id, { ended_at: ago(2) }))];
    const c = await closeCr('jed', P1.id, { ended_at: ago(2), end_document_ids: [D2], end_note: 'تم الإرجاع إلى ساحة بديلة' });
    const again = await code(() => closeCr('jed', P1.id, { ended_at: ago(1) }));
    const frozen = await code(() => q(`UPDATE public.container_cannot_return SET end_note = 'x' WHERE id = $1`, [P1.id]));
    return (J(r) === J(['MRS_REQUIRED ended_at', 'MRS_INVALID ended_at', 'MRS_INVALID ended_at', 'MRS_NOT_FOUND period']) && c.open === false && c.closed_by_name === 'jed'
      && c.days >= 1 && again === 'MRS_BAD_TRANSITION cannot_return_closed' && frozen === 'MRS_IMMUTABLE cannot_return_closed') || J({ r, c, again, frozen });
  });
  await check('periods of one container never overlap (a new one starting inside a closed one refused); a later one is fine', async () => {
    const r = await code(() => openCr('jed', c0, Object.assign({}, base, { started_at: ago(10) })));
    const ok = await openCr('jed', c0, Object.assign({}, base, { started_at: ago(1), reason: 'no_appointment' }));
    return (r === 'MRS_INVALID period_overlap' && ok.open === true) || J({ r, ok });
  });
  await check('RLS: the JED clerk + accountant read the periods; the DMM clerk, another org, the portal client read none; anon nothing', async () => {
    const n = async w => (await as(w, `SELECT count(*)::int n FROM public.container_cannot_return WHERE transaction_id = $1`, [T1.id]))[0].n;
    const r = { jed: await n('jed'), acc: await n('acc'), dmm: await n('dmm'), b: await n('staffB'), portal: await n('portal') };
    const a = await code(() => as('anon', `SELECT count(*) FROM public.container_cannot_return`));
    const l = await code(() => listCr('portal', T1.id));
    return (r.jed === 3 && r.acc === 3 && r.dmm === 0 && r.b === 0 && r.portal === 0 && a === 'perm' && l === 'MRS_NOT_FOUND transaction') || J({ r, a, l });
  });
  await check('a returned (verified) or waived container cannot open a period', async () => {
    const c = T2.ctrs[0].id;
    // waived through the owner (triggers off: the waiver path itself is not this phase's)
    await db.exec(`SET session_replication_role = replica`);
    try { await q(`UPDATE public.containers SET return_status = 'waived', waiver_reason = 'اختبار' WHERE id = $1`, [c]); } finally { await db.exec(`SET session_replication_role = origin`); }
    const st = (await one(`SELECT return_status FROM public.containers WHERE id = $1`, [c])).return_status;
    const r = await code(() => openCr('jed', c, { reason: 'yard_full', started_at: ago(3), start_document_ids: [DX] }));
    await db.exec(`SET session_replication_role = replica`);
    try { await q(`UPDATE public.containers SET return_status = 'pending', waiver_reason = NULL WHERE id = $1`, [c]); } finally { await db.exec(`SET session_replication_role = origin`); }
    return (st === 'waived' && r === 'MRS_BAD_TRANSITION waived') || J({ st, r });
  });
  await check('list_cannot_return: the periods newest first, with the reason, the evidence and who opened / closed', async () => {
    const l = await listCr('jed', T1.id);
    const x = l.containers.find(c => c.id === c0);
    return (l.can_write === true && x.periods.length === 2 && x.periods[0].open === true && x.periods[1].open === false && !!x.periods[1].end_note) || J(x);
  });
}

/* ================================================================== 4. the change of the return place */
async function secChange() {
  section('4. the change of the return place (both instructions kept; the existing return-plan save)');
  const y1 = await party(['yard'], { name: 'تجريبي — ساحة الشمال', en: 'Test North Yard' });
  const y2 = await party(['yard'], { name: 'تجريبي — ساحة الجنوب', en: 'Test South Yard' });
  const notYard = await party(['shipping_agent']);
  const c1 = T1.ctrs[1].id;
  const i1 = await mkDoc(T1), i2 = await mkDoc(T1);
  await rpc('jed', `SELECT public.set_container_return($1, $2) r`, [c1, { return_yard_party_id: y1, return_instruction_document_id: i1 }]);
  await check('refused: reason missing / not a settings code; no new place; a party that is not a yard; nothing changed; another branch', async () => {
    const r = [await code(() => changeYard('jed', c1, { return_yard_party_id: y2 })),
      await code(() => changeYard('jed', c1, { return_yard_party_id: y2, reason: 'whim' })),
      await code(() => changeYard('jed', c1, { reason: 'yard_full' })),
      await code(() => changeYard('jed', c1, { return_yard_party_id: notYard, reason: 'yard_full' })),
      await code(() => changeYard('jed', c1, { return_yard_party_id: y1, return_instruction_document_id: i1, reason: 'yard_full' })),
      await code(() => changeYard('dmm', c1, { return_yard_party_id: y2, reason: 'yard_full' }))];
    const n = await one(`SELECT count(*)::int n FROM public.container_return_changes`);
    return (J(r) === J(['MRS_REQUIRED reason', 'MRS_INVALID reason', 'MRS_REQUIRED return_yard_party_id', 'MRS_INVALID return_yard_party_id',
      'MRS_INVALID no_change', 'MRS_NOT_FOUND container']) && n.n === 0) || J({ r, n });
  });
  let ch;
  await check('a change keeps the previous yard + instruction AND the new ones; the location takes the new yard name; the existing return_plan event is written', async () => {
    const ev0 = (await one(`SELECT count(*)::int n FROM public.transaction_events WHERE transaction_id = $1 AND payload ->> 'op' = 'return_plan'`, [T1.id])).n;
    const r = await changeYard('jed', c1, { return_yard_party_id: y2, return_instruction_document_id: i2, reason: 'yard_full', note: 'الساحة الأولى ممتلئة', extra_trip_ref: 'INV-TEST-1' });
    ch = r.change;
    const ev1 = (await one(`SELECT count(*)::int n FROM public.transaction_events WHERE transaction_id = $1 AND payload ->> 'op' = 'return_plan'`, [T1.id])).n;
    const c = await one(`SELECT return_yard_party_id, return_location, return_instruction_document_id FROM public.containers WHERE id = $1`, [c1]);
    return (ch.from_yard_party_id === y1 && ch.from_instruction_document_id === i1 && ch.to_yard_party_id === y2 && ch.to_instruction_document_id === i2
      && ch.extra_trip_ref === 'INV-TEST-1' && c.return_yard_party_id === y2 && c.return_instruction_document_id === i2 && ev1 === ev0 + 1) || J({ ch, c, ev0, ev1 });
  });
  await check('the history is kept as written (only the extra trip reference changes later, by a writer)', async () => {
    const t = await rpc('jed', `SELECT public.set_return_change_trip_ref($1, $2) r`, [ch.id, 'INV-TEST-2']);
    const im = await code(() => q(`UPDATE public.container_return_changes SET from_instruction_document_id = NULL WHERE id = $1`, [ch.id]));
    const d = await code(() => rpc('dmm', `SELECT public.set_return_change_trip_ref($1, $2) r`, [ch.id, 'X']));
    const l = await listCr('jed', T1.id);
    const x = l.containers.find(c => c.id === c1);
    return (t.extra_trip_ref === 'INV-TEST-2' && im === 'MRS_IMMUTABLE return_change' && d === 'MRS_NOT_FOUND change' && x.changes.length === 1
      && x.changes[0].from_yard_name === 'تجريبي — ساحة الشمال') || J({ t, im, d });
  });
}

/* ================================================================== 5. the message texts */
async function secTemplates() {
  section('5. the ready-made messages (draft only; the owner edits the text)');
  const ids = [T1.ctrs[0].id, T1.ctrs[1].id];
  await check('get_creg_templates: the five codes with built-in Arabic + English text; staff read; can_edit only for the owner', async () => {
    const j = await rpc('jed', `SELECT public.get_creg_templates($1) r`, [A]);
    const a = await rpc('admin', `SELECT public.get_creg_templates($1) r`, [A]);
    const p = await code(() => rpc('portal', `SELECT public.get_creg_templates($1) r`, [A]));
    return (J(j.items.map(i => i.code)) === J(['agent_opening', 'agent_cannot_return', 'agent_billing', 'client_carrier_pre_delivery', 'shift_handover'])
      && j.items.every(i => i.template && i.template.custom === false && /[؀-ۿ]/.test(i.template.body) && /[A-Za-z]{4}/.test(i.template.body))
      && j.can_edit === false && a.can_edit === true && /^MRS_/.test(p)) || J({ j: j.items.length, p });
  });
  let before;
  await check('render: a draft with every placeholder filled (no {{…}} left), the containers, the open period, the agent\'s e-mail suggested; stores nothing', async () => {
    before = J(await one(`SELECT (SELECT count(*) FROM public.container_followups)::int f, (SELECT count(*) FROM public.audit_log)::int a, (SELECT count(*) FROM public.msg_outbound)::int o`));
    const r = await render('jed', 'agent_cannot_return', { container_ids: ids });
    const after = J(await one(`SELECT (SELECT count(*) FROM public.container_followups)::int f, (SELECT count(*) FROM public.audit_log)::int a, (SELECT count(*) FROM public.msg_outbound)::int o`));
    return (r.to_suggested === 'agent@cregcr.example.com' && !/\{\{/.test(r.subject + r.body) && r.body.includes(T1.ctrs[0].container_no)
      && r.body.includes(T1.ctrs[1].container_no) && r.body.includes('لا يوجد موعد إرجاع') && r.body.includes('No return appointment')
      && /[؀-ۿ]/.test(r.body) && /Dear /.test(r.body) && !/[\r\n]/.test(r.subject) && before === after) || J({ r, before, after });
  });
  await check('render: the client message suggests the client\'s e-mail; the handover suggests no one; a portal client / another branch cannot render', async () => {
    const c = await render('jed', 'client_carrier_pre_delivery', { container_ids: ids });
    const h = await render('jed', 'shift_handover', { container_ids: ids });
    const r = [await code(() => render('portal', 'agent_opening', { container_ids: ids })), await code(() => render('dmm', 'agent_opening', { container_ids: ids })),
      await code(() => render('jed', 'nope', { container_ids: ids })), await code(() => render('jed', 'agent_opening', {}))];
    return (c.to_suggested === 'client-a@cregcr.example.com' && h.to_suggested === null && /2026-12-10/.test(c.body)
      && J(r) === J(['MRS_INVALID container_ids', 'MRS_INVALID container_ids', 'MRS_INVALID code', 'MRS_REQUIRED container_ids'])) || J({ c: c.to_suggested, h: h.to_suggested, r });
  });
  await check('set_creg_template: the owner only, a reason, a known code, known placeholders only, subject + body required', async () => {
    const tpl = { subject: 'موضوع {{tx_ref}}', body: 'نص {{container_list}}' };
    const r = [await code(() => setTpl('jed', 'agent_opening', tpl)), await code(() => setTpl('admin', 'agent_opening', tpl, ' ')),
      await code(() => setTpl('admin', 'nope', tpl)), await code(() => setTpl('admin', 'agent_opening', { subject: 'x {{secret}}', body: 'y' })),
      await code(() => setTpl('admin', 'agent_opening', { subject: 'x', body: '' })), await code(() => setTpl('admin', 'agent_opening', { subject: 'x', body: 'y', to: 'z' }))];
    return J(r) === J(['MRS_FORBIDDEN owner_only', 'MRS_NOTE_REQUIRED reason', 'MRS_INVALID code', 'MRS_INVALID placeholder', 'MRS_REQUIRED body', 'MRS_INVALID unknown_key']) || J(r);
  });
  await check('the owner\'s text is used (custom), the others keep the built-in one; {} goes back to the built-in text; the extension template is untouched', async () => {
    const rx0 = J((await one(`SELECT settings -> 'return_extension_template' t FROM public.organizations WHERE id = $1`, [A])).t);
    await setTpl('admin', 'agent_opening', { subject: 'إشعار {{tx_ref}}', body: 'حاويات:\n{{container_list}}' });
    const r1 = await render('jed', 'agent_opening', { container_ids: ids });
    const r2 = await render('jed', 'agent_billing', { container_ids: ids });
    const g = await setTpl('admin', 'agent_opening', {}, 'رجوع للنص الأصلي');
    const r3 = await render('jed', 'agent_opening', { container_ids: ids });
    const rx1 = J((await one(`SELECT settings -> 'return_extension_template' t FROM public.organizations WHERE id = $1`, [A])).t);
    return (r1.custom === true && r1.subject === 'إشعار ' + T1.ref && r1.body.startsWith('حاويات:\n- ') && r2.custom === false
      && g.items.find(i => i.code === 'agent_opening').template.custom === false && r3.custom === false && /Dear /.test(r3.body) && rx0 === rx1) || J({ r1, r3: r3.custom });
  });
  await check('a code added to the settings later has no built-in text: render says MRS_NOT_FOUND template until the owner writes one', async () => {
    await q(`INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES ('creg_msg_template', 'test_tpl_x', 9, 'رسالة اختبار', 'Test message', false)`);
    const a = await code(() => render('jed', 'test_tpl_x', { container_ids: ids }));
    await setTpl('admin', 'test_tpl_x', { subject: 'اختبار', body: 'نص {{container_count}}' });
    const b = await render('jed', 'test_tpl_x', { container_ids: ids });
    return (a === 'MRS_NOT_FOUND template' && b.body === 'نص 2') || J({ a, b });
  });
}

/* ================================================================== 6. the follow-up log */
async function secFollowups() {
  section('6. the follow-up log («تم الإرسال» is the user\'s statement; the agent\'s answer)');
  const ids = [T1.ctrs[0].id, T1.ctrs[1].id];
  await check('log_container_message_sent: one row per container, the template code checked, writers only; nothing is sent', async () => {
    const c0 = await counts();
    const r = await rpc('jed', `SELECT public.log_container_message_sent($1) r`, [{ container_ids: ids, template_code: 'agent_cannot_return', recipient: 'agent@cregcr.example.com', idempotencyKey: crypto.randomUUID() }]);
    const e = [await code(() => rpc('jed', `SELECT public.log_container_message_sent($1) r`, [{ container_ids: ids, template_code: 'nope' }])),
      await code(() => rpc('acc', `SELECT public.log_container_message_sent($1) r`, [{ container_ids: ids, template_code: 'agent_opening' }])),
      await code(() => rpc('jed', `SELECT public.log_container_message_sent($1) r`, [{ container_ids: ids }]))];
    return (r.items.length === 2 && r.items.every(i => i.kind === 'message_sent' && i.by_name === 'jed') && J(c0) === J(await counts())
      && J(e) === J(['MRS_INVALID template_code', 'MRS_FORBIDDEN role', 'MRS_REQUIRED template_code'])) || J({ r, e });
  });
  await check('record_agent_answer: a note required; a document of the same transaction; append-only; the portal reads nothing', async () => {
    const e = await code(() => rpc('jed', `SELECT public.record_agent_answer($1) r`, [{ container_ids: ids }]));
    const r = await rpc('jed', `SELECT public.record_agent_answer($1) r`, [{ container_ids: [ids[0]], note: 'الوكيل وافق على ساحة بديلة', document_id: D1 }]);
    const x = await code(() => rpc('jed', `SELECT public.record_agent_answer($1) r`, [{ container_ids: [ids[0]], note: 'x', document_id: DX }]));
    const im = await code(() => q(`UPDATE public.container_followups SET note = 'y' WHERE id = $1`, [r.items[0].id]));
    const p = (await as('portal', `SELECT count(*)::int n FROM public.container_followups`))[0].n;
    const l = (await listCr('jed', T1.id)).containers.find(c => c.id === ids[0]);
    return (e === 'MRS_NOTE_REQUIRED note' && r.items[0].kind === 'agent_answer' && x === 'MRS_INVALID document_id' && im === 'MRS_IMMUTABLE followup'
      && p === 0 && l.followups.length === 2) || J({ e, x, im, p, n: l.followups.length });
  });
}

/* ================================================================== 7. the closing rule */
async function secClose() {
  section('7. closing a return: proof of the empty in at the approved yard (the existing guard + a note when the depot differs)');
  const yard = await party(['yard'], { name: 'تجريبي — ساحة الأمانة', en: 'Test Amana Depot' });
  const t = await mkTx({ n: 3, yard, location: 'تجريبي — ساحة الأمانة' });
  const [a, b, c] = t.ctrs.map(x => x.id);
  const t2 = await mkTx({ n: 1 });
  const proof = async (tx, ctr, depot) => createProof('jed', tx.id, { document_id: await mkDoc(tx), source: 'manual', container_id: ctr, delivered_at: ago(5), depot });
  await check('the existing guard is unchanged: returned_verified without a confirmed evidence document is refused for the owner too', async () => {
    const r = await code(() => q(`UPDATE public.containers SET return_status = 'returned_verified', returned_at = now() WHERE id = $1`, [a]));
    return /^chk:containers_verified_chk$|MRS_EVIDENCE/.test(r) || r;
  });
  await check('another depot than the approved yard → MRS_NOTE_REQUIRED yard_mismatch; nothing written', async () => {
    const p = await proof(t, a, 'ساحة أخرى تمامًا');
    const r = await code(() => verifyProof('jed', p.id, {}));
    const st = (await one(`SELECT return_status FROM public.containers WHERE id = $1`, [a])).return_status;
    const ps = (await one(`SELECT status FROM public.empty_return_proofs WHERE id = $1`, [p.id])).status;
    return (r === 'MRS_NOTE_REQUIRED yard_mismatch' && st === 'pending' && ps !== 'approved') || J({ r, st, ps });
  });
  await check('with the staff note it closes; the event keeps the mismatch and the note', async () => {
    const p = (await one(`SELECT id FROM public.empty_return_proofs WHERE container_id = $1 ORDER BY created_at DESC LIMIT 1`, [a])).id;
    const r = await verifyProof('jed', p, { yard_mismatch_note: 'الوكيل غيّر الساحة هاتفيًا' });
    const ev = await one(`SELECT payload FROM public.transaction_events WHERE transaction_id = $1 AND payload ->> 'op' = 'proof_verified' ORDER BY created_at DESC LIMIT 1`, [t.id]);
    return (r.yard_mismatch === true && r.container.return_status === 'returned_verified' && ev.payload.yard_mismatch === true
      && ev.payload.yard_mismatch_note === 'الوكيل غيّر الساحة هاتفيًا') || J({ r, ev });
  });
  await check('the same yard written differently (hamza / spaces / English name) needs no note; a returned container cannot open «تعذّر الرد»', async () => {
    const p1 = await proof(t, b, 'ساحه الامانه');
    const r1 = await verifyProof('jed', p1.id, {});
    const p2 = await proof(t, c, 'TEST AMANA DEPOT gate 3');
    const r2 = await verifyProof('jed', p2.id, {});
    const dd = await mkDoc(t);
    const again = await code(() => openCr('jed', b, { reason: 'yard_full', started_at: ago(3), start_document_ids: [dd] }));
    return (r1.yard_mismatch === false && r2.yard_mismatch === false && again === 'MRS_BAD_TRANSITION returned_verified') || J({ r1: r1.yard_mismatch, r2: r2.yard_mismatch, again });
  });
  await check('a short name merely contained in the approved yard (one word) is a mismatch → MRS_NOTE_REQUIRED yard_mismatch', async () => {
    const t3 = await mkTx({ n: 1, yard, location: 'تجريبي — ساحة الأمانة' });
    const p = await proof(t3, t3.ctrs[0].id, 'الأمانة');
    const r = await code(() => verifyProof('jed', p.id, {}));
    return r === 'MRS_NOTE_REQUIRED yard_mismatch' || r;
  });
  await check('a container without an approved yard (e.g. the finished-transactions archive) closes as before, no note', async () => {
    const p = await proof(t2, t2.ctrs[0].id, 'أي ساحة');
    const r = await verifyProof('jed', p.id, {});
    return (r.container.return_status === 'returned_verified' && r.yard_mismatch === false) || J(r);
  });
  await check('an open «تعذّر الرد» period is never closed by the return itself', async () => {
    const x = T1.ctrs[0].id;
    const p = await proof(T1, x, 'ساحة');
    await verifyProof('jed', p.id, {});
    const k = await one(`SELECT count(*)::int n FROM public.container_cannot_return WHERE container_id = $1 AND ended_at IS NULL`, [x]);
    return k.n === 1 || J(k);
  });
}

/* ================================================================== 8. the register */
async function secRegister() {
  section('8. the register reader: bucket 2 «جاهزة ولم تُرجَع»');
  const t = await mkTx({ n: 2 });
  const d = await mkDoc(t);
  await openCr('jed', t.ctrs[0].id, { reason: 'system_down', started_at: ago(6), start_document_ids: [d] });
  await check('a row with an open period carries it (reason, since) and the flag; the tile filters it; the total equals the rows', async () => {
    const all = await register('jed');
    const x = all.items.find(i => i.id === t.ctrs[0].id), y = all.items.find(i => i.id === t.ctrs[1].id);
    const tile = await register('jed', { tile: 'cannot_return' });
    const open = all.items.filter(i => i.flags.cannot_return);
    return (x.cannot_return && x.cannot_return.reason === 'system_down' && x.flags.cannot_return === true && y.cannot_return === null
      && tile.items.every(i => i.flags.cannot_return) && tile.total === all.totals.cannot_return && open.length === all.totals.cannot_return
      && tile.items.some(i => i.id === t.ctrs[0].id)) || J({ x: x && x.cannot_return, tot: all.totals, tile: tile.total });
  });
  await check('another branch does not see it; a closed period is not flagged; the export accepts tile cannot_return', async () => {
    const dm = await register('dmm', { tile: 'cannot_return' });
    const k = (await one(`SELECT id FROM public.container_cannot_return WHERE container_id = $1 AND ended_at IS NULL`, [t.ctrs[0].id])).id;
    await closeCr('jed', k, { ended_at: ago(1) });
    const after = await register('jed', { tile: 'cannot_return' });
    const ex = await code(() => rpc('jed', `SELECT public.log_report_export($1, $2) r`, [A, { report: 'containers_register', format: 'xlsx', filters: { tile: 'cannot_return' }, row_count: 1 }]));
    return (!dm.items.some(i => i.id === t.ctrs[0].id) && !after.items.some(i => i.id === t.ctrs[0].id) && ex === 'ok') || J({ dm: dm.total, after: after.total, ex });
  });
}

/* ================================================================== 9. side effects, privileges, supa.js */
async function secSide() {
  section('9. nothing sent / moved / billed; privileges; conversion; supa.js');
  await check('nothing sent, no stage moved, no Daftra / billing row (msg_outbound, msg_jobs, billing_intents, daftra_runs empty; no under_billing / closed)', async () => {
    const r = await counts();
    return (r.a === 0 && r.b === 0 && r.c === 0 && r.d === 0 && r.e === 0) || J(r);
  });
  await check('privileges: the app.creg_* helpers are not callable by API roles; RLS on the three tables; anon has nothing', async () => {
    const h = await code(() => as('jed', `SELECT app.creg_builtin_templates()`));
    const r = await q(`SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('container_cannot_return','container_return_changes','container_followups') ORDER BY 1`);
    const g = await q(`SELECT count(*)::int n FROM information_schema.role_table_grants WHERE grantee = 'anon' AND table_name IN ('container_cannot_return','container_return_changes','container_followups')`);
    return (h === 'perm' && r.length === 3 && r.every(x => x.relrowsecurity) && g[0].n === 0) || J({ h, r, g });
  });
  await check('conversion: the three tables are in app.convert_delete_tables, not in the keep list; no duplicates', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t, k = (await one(`SELECT app.convert_keep_tables() t`)).t;
    const three = ['public.container_cannot_return', 'public.container_return_changes', 'public.container_followups'];
    return (three.every(x => t.includes(x) && !k.includes(x)) && new Set(t).size === t.length) || J(t.length);
  });
  const supa = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: the wrappers call the RPCs; verifyEmptyReturnProof passes the yard note', () => {
    const fns = { openCannotReturn: 'open_cannot_return', closeCannotReturn: 'close_cannot_return', listCannotReturn: 'list_cannot_return',
      changeContainerReturnYard: 'change_container_return_yard', setReturnChangeTripRef: 'set_return_change_trip_ref', getCregTemplates: 'get_creg_templates',
      setCregTemplate: 'set_creg_template', renderCregMessage: 'creg_render_message', logContainerMessageSent: 'log_container_message_sent',
      recordAgentAnswer: 'record_agent_answer' };
    const miss = Object.keys(fns).filter(k => !new RegExp(k + ': ' + k).test(supa) || !supa.includes("'" + fns[k] + "'"));
    return (miss.length === 0 && /yardMismatchNote: 'yard_mismatch_note'/.test(supa)) || 'missing ' + miss.join(', ');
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
  for (const s of [secCannot, secChange, secTemplates, secFollowups, secClose, secRegister, secSide]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
