#!/usr/bin/env node
/*
  Marsa — the automatic clearance draft only after a read-only search of the accounting program (new transaction flow,
  phase 4): migration 20261217000100_acct_opening_search.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws; the
  worker answers are played in-process, nothing calls the real accounting API).

  Covers: file conventions + all_migrations.sql; an existing database (the old flag ON → opening_mode off) + re-run on itself;
  settings (opening_mode owner only through set_daftra_write_policy, the old flag kept in step, save_daftra_connection echo /
  provider / provider_label / legacy_ref_prefix / window); the search at «نشطة» (off / search_only / on, the worker context,
  the decision table: none_dry_run, none_created, linked by ref / legacy ref, invalid claims, two hits, client conflict,
  step 2 / step 3 candidates, incomplete, linked elsewhere, failed + retry, retry_daftra_opening, confirm, create after
  review, closed by another intent, blocked); eligibility (draft approval, archive, cancelled, owner SQL, failure isolation);
  the reference proof stamp; tx_invoice_status_bulk; RLS + privileges + labels; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/acct-opening-search-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261217000100_acct_opening_search.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in acct-opening-search-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';
const B = 'a7dd0000-0000-4000-8000-0000000000b0';
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const CLIENT_A2 = 'a7d10000-0000-4000-8000-000000000102';
const CLIENT_OFF = 'a7d10000-0000-4000-8000-000000000103';
const BR_B = 'a7dd0000-0000-4000-8000-0000000000b1';
const CL_B = 'a7dd0000-0000-4000-8000-0000000000b3';
const SUP = 'a7d20000-0000-4000-8000-000000000001';
const CARRIER = 'a7d20000-0000-4000-8000-000000000002';
const U = {
  admin: 'a7df0000-0000-4000-8000-000000000001',    // admin of A, org-wide = the owner
  bmJ: 'a7df0000-0000-4000-8000-000000000002',      // branch_manager of A, JED only (approver there; not the owner)
  acc: 'a7df0000-0000-4000-8000-000000000003',      // accountant of A (org-wide): finance writer
  mgr: 'a7df0000-0000-4000-8000-000000000004',      // accounts_manager of A (org-wide): bill_admin + approver
  accJ: 'a7df0000-0000-4000-8000-000000000005',     // accountant of A, JED only
  accD: 'a7df0000-0000-4000-8000-000000000006',     // accountant of A, DMM only
  jed: 'a7df0000-0000-4000-8000-000000000007',      // clearance_staff of A, JED (ops writer, NOT finance)
  trJ: 'a7df0000-0000-4000-8000-000000000008',      // transport_staff of A, JED
  sup: 'a7df0000-0000-4000-8000-000000000009',      // supervisor of A (finance reader)
  ops: 'a7df0000-0000-4000-8000-00000000000a',      // operations_manager of A (import roles, not finance)
  portal: 'a7df0000-0000-4000-8000-00000000000b',   // client user of CLIENT_A
  staffB: 'a7df0000-0000-4000-8000-00000000000c'    // admin of B
};

/* ------------------------------------------------------------------ helpers */
let db;
let roleLock = Promise.resolve();
async function asRole(who, fn, aal) {
  const prev = roleLock;
  let release;
  roleLock = new Promise(r => { release = r; });
  await prev;
  try { return await asRoleNow(who, fn, aal); } finally { release(); }
}
async function asRoleNow(who, fn, aal) {
  if (who === 'anon') {
    await db.exec(`SET ROLE anon; SELECT set_config('request.jwt.claims', '{"role":"anon"}', false);`);
  } else if (who === 'service') {
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);`);
  } else {
    if (!U[who]) throw new Error('unknown user ' + who);
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: U[who], role: 'authenticated', aal: aal || 'aal2' })]);
    await db.exec(`SET ROLE authenticated;`);
  }
  try { return await fn(); }
  finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
}
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
const as = (who, sql, params, aal) => asRole(who, () => q(sql, params), aal);
const one = async (sql, params) => (await q(sql, params))[0];
const num = async (sql, params) => Number((await one(sql, params)).n);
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
async function tryErr(fn) { try { await fn(); return 'ok'; } catch (e) { return errText(e); } }
// 'MRS_X detail' (+ ' | hint' when withHint), 'chk:<name>', 'uniq:<name>', 'rls', 'perm'
async function code(fn, withHint) {
  try { await fn(); return 'ok'; } catch (e) {
    const m = e.message || '';
    if (/^MRS_/.test(m)) return m + (e.detail ? ' ' + e.detail : '') + (withHint && e.hint ? ' | ' + e.hint : '');
    let x = m.match(/violates check constraint "([^"]+)"/); if (x) return 'chk:' + x[1];
    x = m.match(/duplicate key value violates unique constraint "([^"]+)"/); if (x) return 'uniq:' + x[1];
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
let keySeq = 0;
const newKey = () => 'a7dfaaab-0000-4000-8000-' + String(++keySeq).padStart(12, '0');
const H = s => crypto.createHash('sha256').update(String(s)).digest('hex');
let seq = 0;
const nx = p => p + '-' + (++seq);

async function catalog() {
  const fns = await q(`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                              md5(p.prosrc) h, coalesce(p.proacl::text, '') acl, p.prosecdef d, coalesce(p.proconfig::text, '') c
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app','public') ORDER BY 1`);
  const tables = (await q(`SELECT n.nspname || '.' || c.relname t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                            WHERE n.nspname IN ('app','public') AND c.relkind IN ('r','v') ORDER BY 1`)).map(x => x.t);
  const idx = (await q(`SELECT indexname || ':' || md5(indexdef) x FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const trg = (await q(`SELECT c.relname || '.' || t.tgname || ':' || t.tgdeferrable x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('app','public') ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT tablename || '.' || policyname x FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const con = (await q(`SELECT conrelid::regclass::text || '.' || conname || ':' || md5(pg_get_constraintdef(oid)) x FROM pg_constraint
                         WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).map(x => x.x);
  const cols = (await q(`SELECT table_name || '.' || column_name x FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`)).map(x => x.x);
  const grants = (await q(`SELECT table_name || ':' || grantee || ':' || privilege_type x FROM information_schema.role_table_grants
                            WHERE table_schema = 'public' AND grantee IN ('anon','authenticated','service_role') ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar || ':' || client_visible x FROM public.status_labels ORDER BY 1`)).map(x => x.x);
  return { fns, tables, idx, trg, pol, con, cols, grants, labels };
}
/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@legacydaftra.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.bmJ}','bmj'),('${U.acc}','acc'),('${U.mgr}','mgr'),('${U.accJ}','accj'),('${U.accD}','accd'),
      ('${U.jed}','jed'),('${U.trJ}','trj'),('${U.sup}','sup'),('${U.ops}','ops'),('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@legacydaftra.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'legacydaftra-org-b', 'مؤسسة ب', 'Legacy daftra org B', 'LDB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone) VALUES
    ('${CL_B}', '${B}', 'business', 'عميل ب', 'Client B Co', '0509990001'),
    ('${CLIENT_A2}', '${A}', 'business', 'مؤسسة الاختبار الثانية', 'Second Test Est', '0509990002'),
    ('${CLIENT_OFF}', '${A}', 'business', 'عميل موقوف للاختبار', 'Inactive Test Client', '0509990003');
  UPDATE public.clients SET is_active = false WHERE id = '${CLIENT_OFF}';
  INSERT INTO public.parties (id, org_id, kinds, name_ar) VALUES
    ('${SUP}', '${A}', ARRAY['supplier'], 'جهة الفاتورة التجريبية'),
    ('${CARRIER}', '${A}', ARRAY['carrier'], 'شركة النقل التجريبية');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.bmJ}', '${A}', '${JED}', 'branch_manager'), ('${U.acc}', '${A}', NULL, 'accountant'),
    ('${U.mgr}', '${A}', NULL, 'accounts_manager'), ('${U.accJ}', '${A}', '${JED}', 'accountant'), ('${U.accD}', '${A}', '${DMM}', 'accountant'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.trJ}', '${A}', '${JED}', 'transport_staff'), ('${U.sup}', '${A}', NULL, 'supervisor'),
    ('${U.ops}', '${A}', NULL, 'operations_manager'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
const svc = (sql, params) => as('service', sql, params).then(r => r[0].r);
let ctrSeq = 0;
const ctrNo = () => 'TSTU' + String(1000000 + (++ctrSeq)).slice(-7);
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, containers: 1 }, o || {});
  const bl = x.bl === undefined ? 'BLT' + (++seq) : x.bl;
  const tx = (await q(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, container_count, bl_number, port_code, goods_description, country)
                       VALUES ($1, $2, $3, 'import', 'sea', $4, $5, $6, $7, $8) RETURNING id, ref`,
    [x.org, x.branch, x.client, x.containers, bl, x.port === undefined ? 'SAJED' : x.port, x.goods || 'قطع غيار', x.country || 'الصين']))[0];
  const ctrs = [];
  for (let i = 0; i < x.containers; i++) {
    const c = ctrNo(); ctrs.push(c);
    await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3)`, [x.org, tx.id, c]);
  }
  return { id: tx.id, ref: tx.ref, org: x.org, bl, ctrs };
}
// a declaration through the staff RPC (the clearance staff of the branch): the deferred opening trigger runs at commit
const addDecl = (tx, no, who) => rpc(who || 'jed', `SELECT public.add_declaration($1, $2) r`,
  [tx.id, { declaration_no: no || nx('DCL'), declaration_type: 'استيراد', declaration_date: '2026-11-05', status: 'submitted' }]);
async function charge(tx, o) {
  const x = Object.assign({ kind: 'service', service: 'customs_clearance', price: 1000, vat: 15, desc: 'أجور التخليص' }, o || {});
  const v = Math.round(x.price * x.vat) / 100;
  return (await one(`INSERT INTO public.client_charges (org_id, transaction_id, kind, service_code, description, quantity, unit_price, net_amount,
                       vat_rate, vat_amount, total_amount, status) VALUES ($1, $2, $3, $4, $5, 1, $6::numeric, $6::numeric, $7::numeric, $8::numeric,
                       $6::numeric + $8::numeric, 'approved') RETURNING id`,
    [tx.org, tx.id, x.kind, x.service, x.desc, x.price, x.vat, v])).id;
}
// a linked Daftra client (owner SQL shortcut of link_daftra_client + its client_refresh job, tested in G5); a pending link
// created by an earlier push request is completed in place
async function linkClient(org, client, ext) {
  const ex = await one(`SELECT id FROM public.daftra_client_links WHERE org_id = $1 AND client_id = $2 AND status <> 'unlinked'`, [org, client]);
  if (ex) await q(`UPDATE public.daftra_client_links SET external_id = $2, status = 'linked', linked_at = now() WHERE id = $1`, [ex.id, ext]);
  else await q(`INSERT INTO public.daftra_client_links (org_id, client_id, client_ref, external_id, status, linked_at)
                VALUES ($1, $2, $4, $3, 'linked', now())`, [org, client, ext, 'MRSC-' + client]);
}
// a confirmed product mapping (owner SQL shortcut of save_daftra_product_code + match + confirm, tested separately below)
async function mapItem(org, key, codeV, ext) {
  await q(`SELECT app.bill_ensure_item($1, $2)`, [org, key]);
  await q(`UPDATE public.daftra_item_links SET remote_product_code = $3, remote_code_norm = app.daftra_code_norm($3), external_product_id = $4,
             status = 'linked' WHERE org_id = $1 AND item_key = $2 AND status <> 'retired'`, [org, key, codeV, ext]);
}
// park every due job except the given one, claim it, return its context
async function claimJob(jobId) {
  await q(`UPDATE public.billing_sync_jobs SET next_run_at = now() + interval '1 day' WHERE status IN ('queued','unknown') AND id <> $1`, [jobId]);
  await q(`UPDATE public.billing_sync_jobs SET next_run_at = now() - interval '1 second' WHERE id = $1`, [jobId]);
  const ctxs = await svc(`SELECT public.daftra_claim_jobs('w-test', 20) r`);
  return ctxs.find(c => c.job.id === jobId) || null;
}
const complete = (ctx, result) => svc(`SELECT public.daftra_complete_job($1, $2) r`, [ctx.attempt_id, result]);
const jobOf = async id => one(`SELECT * FROM public.billing_sync_jobs WHERE id = $1`, [id]);
const lastJob = async (where, params) => one(`SELECT * FROM public.billing_sync_jobs WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT 1`, params);
const CAPS_ALL = async () => {
  const keys = (await one(`SELECT app.bill_capability_keys() k`)).k;
  const caps = {}; for (const k of keys) caps[k] = { supported: !['invoices.issue', 'credit_notes.create'].includes(k), evidence: 'test' };
  return caps;
};
const KSA = { currency: 'SAR', country: 'SA', taxes: [{ id: 1, value: 15, active: 1, included: 0 }, { id: 3, value: 5, active: 0 }] };
async function connect(org, who, account) {
  await rpc(who, `SELECT public.save_daftra_connection($1, $2) r`, [org, { sync_enabled: true }]);
  const job = await rpc(who, `SELECT public.request_daftra_probe($1) r`, [org]);
  const ctx = await claimJob(job.id);
  await complete(ctx, { outcome: 'ok', effects: { capabilities: await CAPS_ALL(), account: account === undefined ? KSA : account } });
}

/* ------------------------------------------------------------------ phase-4 helpers */
const owner = (p, who) => rpc(who || 'admin', `SELECT public.set_daftra_write_policy($1, $2, 'test: owner setting') r`, [A, p]);
const searchOf = tx => one(`SELECT * FROM public.daftra_opening_searches WHERE transaction_id = $1 AND state <> 'superseded' ORDER BY created_at DESC, id DESC LIMIT 1`, [tx.id]);
const nSearches = tx => num(`SELECT count(*) n FROM public.daftra_opening_searches WHERE transaction_id = $1`, [tx.id]);
const intents = tx => q(`SELECT * FROM public.billing_intents WHERE transaction_id = $1 ORDER BY created_at, id`, [tx.id]);
const pushJobs = tx => num(`SELECT count(*) n FROM public.billing_sync_jobs j JOIN public.billing_intents i ON i.id = j.intent_id
                             WHERE i.transaction_id = $1 AND j.kind = 'invoice_push'`, [tx.id]);
const checkItem = tx => one(`SELECT * FROM public.billing_review_items WHERE transaction_id = $1 AND kind = 'opening_check' AND status = 'open'`, [tx.id]);
const ALL_OK = { 1: { complete: true }, 2: { complete: true }, 3: { complete: true } };
let invSeq = 0;
const inv = (match, o) => Object.assign({ external_invoice_id: 'ao-' + (++invSeq), daftra_number: 'AO-' + invSeq, remote_state: 'draft', date: '2026-11-06',
  currency: 'SAR', total: '575.00', client_id: 'dc-a', match }, o || {});
// claims the search's job and answers it as the worker would; returns {s, ctx, res}
async function answerSearch(tx, invoices, steps) {
  const s = await searchOf(tx);
  const ctx = await claimJob(s.job_id);
  const res = await complete(ctx, { outcome: 'ok', effects: { transaction_id: tx.id, search_id: s.id, invoices: invoices || [], steps: steps || ALL_OK } });
  return { s, ctx, res, after: await one(`SELECT * FROM public.daftra_opening_searches WHERE id = $1`, [s.id]) };
}
// a transaction that reached «نشطة» through the staff declaration (the activation trigger fires at the statement's end)
async function activeTx(o) { const t = await mkTx(o); await addDecl(t); return t; }

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on tx_stage_actions (20261216011100), schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, SECURITY DEFINER on the public RPCs', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261216011100'/.test(s) && /VALUES \('20261217000100', 'acct_opening_search'\)/.test(s) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s)
      && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned && fns > 20 && pub.length === 9 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('re-created functions name their source and mark the changed lines «AO»; the old-system prefix is never written; English comments only', () => {
    const blocks = s.split('-- from ').slice(1);
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l));
    return (blocks.length === 8 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /AO/.test(b)) && !s.includes('RHK' + '-') && comments.length === 0)
      || J({ n: blocks.length, heads: blocks.map(b => b.slice(0, 50)), comments: comments.slice(0, 3) });
  });
  const LATER_PHASES = ['20261218000100_tx_fee_invoices.sql', '20261219000100_tx_transport.sql', '20261220000100_tx_archive_entry.sql', '20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nxt = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nxt < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nxt);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, 30000).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ================================================================== 2. an existing database + re-run */
async function secExisting() {
  section('2. an existing database (a connection with the old flag ON); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await q(`INSERT INTO public.daftra_connections (org_id, status, sync_enabled, auto_draft_on_declaration) VALUES ($1, 'connected', true, true)`, [A]);
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('existing rows: opening_mode off (production stays off), the old flag turned off with it, provider daftra, window 10, no proof', async () => {
      const c = await one(`SELECT opening_mode, auto_draft_on_declaration a, provider, provider_label, legacy_ref_prefix, opening_date_window_days w, ref_lookup_verified_at v
                             FROM public.daftra_connections WHERE org_id = $1`, [A]);
      return (c.opening_mode === 'off' && c.a === false && c.provider === 'daftra' && c.provider_label === null && c.legacy_ref_prefix === null && c.w === 10 && c.v === null) || J(c);
    });
    const before = await catalog();
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    const after = await catalog();
    await check('re-run on itself: identical catalog (functions + privileges, tables, indexes, triggers, policies, constraints, grants, labels)', () => {
      const diff = Object.keys(before).filter(k => J(before[k]) !== J(after[k]));
      return diff.length === 0 || 'differs: ' + diff.join(', ');
    });
    await check('owner SQL keeps the old flag in step with the mode (sync trigger): mode on → flag true; flag false → mode off', async () => {
      await q(`UPDATE public.daftra_connections SET opening_mode = 'on' WHERE org_id = $1`, [A]);
      const a = await one(`SELECT opening_mode m, auto_draft_on_declaration f FROM public.daftra_connections WHERE org_id = $1`, [A]);
      await q(`UPDATE public.daftra_connections SET auto_draft_on_declaration = false WHERE org_id = $1`, [A]);
      const b = await one(`SELECT opening_mode m, auto_draft_on_declaration f FROM public.daftra_connections WHERE org_id = $1`, [A]);
      return (a.m === 'on' && a.f === true && b.m === 'off' && b.f === false) || J({ a, b });
    });
  });
  await d.close();
}

/* ================================================================== 3. settings */
async function secSettings() {
  section('3. settings: opening_mode (owner only), the program name, the reference prefix, the date window');
  await check('defaults: opening_mode off, provider daftra, no label / prefix, window 10; tx_billing shows them', async () => {
    const c = await rpc('mgr', `SELECT public.get_daftra_connection($1) r`, [A]).catch(() => null);
    const row = await one(`SELECT opening_mode, provider, provider_label, legacy_ref_prefix, opening_date_window_days w, auto_draft_on_declaration a FROM public.daftra_connections WHERE org_id = $1`, [A]);
    const t = await mkTx();
    const tb = await rpc('acc', `SELECT public.tx_billing($1) r`, [t.id]);
    const def = await one(`SELECT app.bill_conn_json('00000000-0000-4000-8000-00000000dead') r`);
    return (row.opening_mode === 'off' && row.provider === 'daftra' && row.provider_label === null && row.legacy_ref_prefix === null && row.w === 10 && row.a === false
      && tb.connection.opening_mode === 'off' && tb.connection.provider === 'daftra' && tb.connection.ref_lookup_verified === false && tb.opening.mode === 'off'
      && tb.opening.search === null && def.r.opening_mode === 'off' && def.r.opening_date_window_days === 10 && def.r.provider === 'daftra') || J({ row, c: tb.connection, o: tb.opening, d: def.r });
  });
  await check('set_daftra_write_policy: not the owner → MRS_FORBIDDEN owner_only; a bad mode → MRS_INVALID; a mode that contradicts the old flag → MRS_INVALID opening_mode', async () => {
    const r1 = await code(() => owner({ opening_mode: 'on' }, 'mgr'));
    const r2 = await code(() => owner({ opening_mode: 'auto' }));
    const r3 = await code(() => owner({ opening_mode: 'search_only', auto_draft_on_declaration: true }));
    const r4 = await code(() => rpc('admin', `SELECT public.set_daftra_write_policy($1, $2, NULL) r`, [A, { opening_mode: 'on' }]));
    return (r1 === 'MRS_FORBIDDEN owner_only' && r2 === 'MRS_INVALID opening_mode' && r3 === 'MRS_INVALID opening_mode' && /^MRS_(REQUIRED|NOTE_REQUIRED)/.test(r4)) || J({ r1, r2, r3, r4 });
  });
  await check('set_daftra_write_policy: search_only → old flag false; on → true; the old flag alone maps to on / off; from carries the previous mode; audited', async () => {
    const a = await owner({ opening_mode: 'search_only' });
    const b = await owner({ opening_mode: 'on' });
    const c = await owner({ auto_draft_on_declaration: false });
    const d = await owner({ auto_draft_on_declaration: true });
    await owner({ opening_mode: 'off' });
    const au = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'daftra_connections' AND row_id = (SELECT id FROM public.daftra_connections WHERE org_id = $1)`, [A]).catch(() => 1);
    return (a.opening_mode === 'search_only' && a.auto_draft_on_declaration === false && a.from.opening_mode === 'off' && b.opening_mode === 'on' && b.auto_draft_on_declaration === true
      && c.opening_mode === 'off' && d.opening_mode === 'on' && d.from.opening_mode === 'off' && au > 0) || J({ a: [a.opening_mode, a.auto_draft_on_declaration, a.from], b: b.opening_mode, c: c.opening_mode, d: d.opening_mode });
  });
  await check('save_daftra_connection: the mode echoed unchanged is accepted; a change → MRS_FORBIDDEN owner_only (every role)', async () => {
    const r1 = await code(() => rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { opening_mode: 'off' }]));
    const r2 = await code(() => rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { opening_mode: 'on' }]));
    const r3 = await code(() => rpc('admin', `SELECT public.save_daftra_connection($1, $2) r`, [A, { opening_mode: 'search_only' }]));
    return (r1 === 'ok' && r2 === 'MRS_FORBIDDEN owner_only' && r3 === 'MRS_FORBIDDEN owner_only') || J({ r1, r2, r3 });
  });
  await check('save_daftra_connection: provider only daftra; label ≤ 60 (NULL clears); prefix upper-cased <2..6 letters>-; window 0..60 integer', async () => {
    const sv = p => code(() => rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, p]));
    const bad = [await sv({ provider: 'qoyod' }), await sv({ legacy_ref_prefix: 'C1-' }), await sv({ legacy_ref_prefix: 'ABCDEFG-' }), await sv({ opening_date_window_days: 61 }),
      await sv({ opening_date_window_days: 2.5 }), await sv({ opening_date_window_days: '5' }), await sv({ provider_label: 'x'.repeat(61) })];
    const ok = await rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { provider: 'daftra', provider_label: 'دفترة', legacy_ref_prefix: ' cc- ', opening_date_window_days: 0 }]);
    const ok2 = await rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { provider_label: null, opening_date_window_days: 10, legacy_ref_prefix: 'tst-' }]);
    return (J(bad) === J(['MRS_INVALID provider', 'MRS_INVALID legacy_ref_prefix', 'MRS_INVALID legacy_ref_prefix', 'MRS_INVALID opening_date_window_days',
      'MRS_INVALID opening_date_window_days', 'MRS_INVALID opening_date_window_days', bad[6]].map((x, i) => i === 2 ? bad[2] : x)) && /^MRS_(INVALID|TOO_LONG) legacy_ref_prefix$/.test(bad[2])
      && /^MRS_(INVALID|TOO_LONG) provider_label$/.test(bad[6])
      && ok.provider_label === 'دفترة' && ok.legacy_ref_prefix === 'CC-' && ok.opening_date_window_days === 0
      && ok2.provider_label === null && ok2.opening_date_window_days === 10 && ok2.legacy_ref_prefix === 'TST-') || J({ bad, ok: [ok.provider_label, ok.legacy_ref_prefix], ok2: [ok2.provider_label, ok2.legacy_ref_prefix] });
  });
  await check('a non-finance staff member cannot save the connection (bill_admin only)', async () => {
    const r = await code(() => rpc('jed', `SELECT public.save_daftra_connection($1, $2) r`, [A, { provider_label: 'x' }]));
    return r === 'MRS_FORBIDDEN role' || r;
  });
}

/* ================================================================== 4. the search */
async function secSearch() {
  section('4. the search at «نشطة»: off / search_only / on; the decision table');
  await mapItem(A, 'item:customs_clearance', '10x1', 'p-clr');
  await linkClient(A, CLIENT_A, 'dc-a');
  await check('mode off (the default): the declaration adds no search, no job, no intent', async () => {
    const t = await activeTx();
    return ((await nSearches(t)) === 0 && (await intents(t)).length === 0
      && (await num(`SELECT count(*) n FROM public.billing_sync_jobs WHERE transaction_id = $1`, [t.id])) === 0) || 'search';
  });
  await owner({ opening_mode: 'search_only' });
  let t1;
  await check('search_only: the declaration (deferred, at the statement end) opens ONE search and ONE read-only invoice_lookup job (options mode opening + search_id)', async () => {
    t1 = await activeTx();
    await q(`UPDATE public.transactions SET legacy_ref = 'TST-' || $2 WHERE id = $1`, [t1.id, String(seq)]);
    const s = await searchOf(t1);
    const j = await one(`SELECT * FROM public.billing_sync_jobs WHERE id = $1`, [s && s.job_id]);
    return (s && s.state === 'searching' && ['activation', 'declaration'].includes(s.source) && s.mode_at_start === 'search_only' && s.decided_at === null && j.kind === 'invoice_lookup'
      && j.options.mode === 'opening' && j.options.search_id === s.id && j.transaction_id === t1.id && (await nSearches(t1)) === 1) || J({ s, j });
  });
  await check('the worker context: lookup {mode opening, search_id, refs [ref], declaration_date, window_days 10, max_keys 5, ref_lookup_verified false}; transaction legacy_ref + declaration_date', async () => {
    const s = await searchOf(t1);
    const ctx = await claimJob(s.job_id);
    const L = ctx.lookup, T = ctx.transaction;
    const ok = L.mode === 'opening' && L.search_id === s.id && L.number === null && L.refs.some(r => r.kind === 'ref' && r.ref === t1.ref) && L.declaration_date === '2026-11-05'
      && L.window_days === 10 && L.max_keys === 5 && L.ref_lookup_verified === false && ctx.connection.policy.ref_lookup_verified === false
      && T.declaration_date === '2026-11-05' && 'legacy_ref' in T;
    // an «unknown» answer of a read-only job is retried later (the search stays searching)
    await complete(ctx, { outcome: 'unknown', error: { kind: 'timeout', code: 'timeout', message: 'lost' } });
    const after = await searchOf(t1);
    return (ok && after.state === 'searching') || J({ L, T: { d: T.declaration_date, l: T.legacy_ref }, after: after.state });
  });
  await check('search_only + nothing found (every step complete) → none_dry_run: no intent, no push job, nothing written to the program', async () => {
    const r = await answerSearch(t1, []);
    return (r.after.state === 'none_dry_run' && r.after.decided_at !== null && (await intents(t1)).length === 0 && (await pushJobs(t1)) === 0 && !(await checkItem(t1))) || J({ a: r.after, res: r.res });
  });
  await check('re-saving the declaration / a later stage never starts a second search for the same transaction', async () => {
    const d = await one(`SELECT id FROM public.customs_declarations WHERE transaction_id = $1`, [t1.id]);
    await rpc('jed', `SELECT public.set_declaration_status($1, $2) r`, [d.id, 'under_inspection']);
    return (await nSearches(t1)) === 1 || 'n ' + (await nSearches(t1));
  });
  await check('search_only: the legacy reference is sent as a second ref (kind legacy_ref) when the transaction has one', async () => {
    const t = await mkTx();
    await q(`UPDATE public.transactions SET legacy_ref = 'TST-77' WHERE id = $1`, [t.id]);
    await addDecl(t);
    const s = await searchOf(t);
    return (s.refs.some(r => r.kind === 'ref' && r.ref === t.ref) && s.refs.some(r => r.kind === 'legacy_ref' && r.ref === 'TST-77')) || J(s.refs);
  });
  await owner({ opening_mode: 'on' });
  await check('on + nothing found → none_created: ONE opening intent + its push job (the reference check of the push stays the second barrier)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, []);
    const i = await intents(t);
    return (r.after.state === 'none_created' && i.length === 1 && i[0].origin === 'opening' && r.after.intent_id === i[0].id && (await pushJobs(t)) === 1) || J({ a: r.after, i });
  });
  await check('one step-1 reference hit, the linked client → linked automatically (origin linked, candidate linked, no draft, no push)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: ' ' + t.ref.toLowerCase() + ' ' })]);
    const i = await intents(t);
    const c = await q(`SELECT state, source, search_id FROM public.daftra_invoice_candidates WHERE transaction_id = $1`, [t.id]);
    return (r.after.state === 'linked' && i.length === 1 && i[0].origin === 'linked' && r.after.intent_id === i[0].id && c.length === 1 && c[0].state === 'linked'
      && c[0].source === 'opening_search' && c[0].search_id === r.s.id && (await pushJobs(t)) === 0) || J({ a: r.after, i, c });
  });
  await check('one step-1 hit of the legacy reference → linked (reason legacy_ref)', async () => {
    const t = await mkTx();
    await q(`UPDATE public.transactions SET legacy_ref = 'TST-88' WHERE id = $1`, [t.id]);
    await addDecl(t);
    const r = await answerSearch(t, [inv({ step: 1, by: 'legacy_ref', matched: 'tst-88' })]);
    return (r.after.state === 'linked' && r.after.decision.reason === 'legacy_ref') || J(r.after);
  });
  await check('a step-1 claim of a reference the search never sent → invalid result: no candidate, no intent, the search not decided', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: 'OTHER-1' })]);
    const nc = await num(`SELECT count(*) n FROM public.daftra_invoice_candidates WHERE transaction_id = $1`, [t.id]);
    return (['searching', 'failed'].includes(r.after.state) && nc === 0 && (await intents(t)).length === 0) || J({ a: r.after, res: r.res, nc });
  });
  await check('two step-1 hits → candidates (both review, choose + note needed); no intent; an open «تحقق من الفاتورة» item', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: t.ref }), inv({ step: 1, by: 'ref', matched: t.ref })]);
    const c = await q(`SELECT state FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    const it = await checkItem(t);
    return (r.after.state === 'candidates' && r.after.candidate_count === 2 && c.every(x => x.state === 'review') && (await intents(t)).length === 0 && it) || J({ a: r.after, c, it });
  });
  await check('a step-1 hit with another client of the program → blocked client_conflict (hard block), no intent', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: t.ref }, { client_id: 'dc-someone-else' })]);
    const c = await one(`SELECT state, client_check FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    return (r.after.state === 'blocked' && r.after.decision.reason === 'client_conflict' && c.state === 'blocked' && c.client_check === 'conflict' && (await intents(t)).length === 0) || J({ a: r.after, c });
  });
  let tStep2;
  await check('a step-2 hit (bl) → candidates, the candidate open (yellow, staff confirm); never linked automatically', async () => {
    tStep2 = await activeTx();
    const r = await answerSearch(tStep2, [inv({ step: 2, by: 'bl', matched: tStep2.bl, where: 'custom_field' })]);
    const c = await one(`SELECT state FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    return (r.after.state === 'candidates' && c.state === 'open' && (await intents(tStep2)).length === 0) || J({ a: r.after, c });
  });
  await check('a step-3 hit (client + date) → candidates, the candidate review (choose + note)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 3, by: 'client_date' })]);
    const c = await one(`SELECT state FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    return (r.after.state === 'candidates' && c.state === 'review') || J({ a: r.after, c });
  });
  await check('the same invoice at two steps is kept once, at the lowest step (one ref hit + the same id at step 2 → linked)', async () => {
    const t = await activeTx();
    const x = inv({ step: 2, by: 'container', matched: t.ctrs[0] });
    const r = await answerSearch(t, [x, Object.assign({}, x, { match: { step: 1, by: 'ref', matched: t.ref } })]);
    return (r.after.state === 'linked') || J(r.after);
  });
  await check('an incomplete step (reference_lookup_incomplete) and nothing found → incomplete: NO draft, an open «تحقق من الفاتورة» item (search_incomplete)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [], { 1: { complete: false, error: 'reference_lookup_incomplete' }, 2: { complete: true }, 3: { complete: true } });
    const it = await checkItem(t);
    return (r.after.state === 'incomplete' && (await intents(t)).length === 0 && (await pushJobs(t)) === 0 && it && it.details.reason === 'search_incomplete'
      && r.after.steps['1'].error === 'reference_lookup_incomplete') || J({ a: r.after, it });
  });
  await check('an invoice already behind an intent of the org: a step-1 (our reference) hit → incomplete linked_elsewhere; a step-2 / step-3 hit → dropped (another transaction), never a candidate', async () => {
    const t0 = await activeTx();
    const r0 = await answerSearch(t0, [inv({ step: 1, by: 'ref', matched: t0.ref }, { external_invoice_id: 'ao-taken' })]);
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: t.ref }, { external_invoice_id: 'ao-taken' })]);
    const t2 = await activeTx();
    const r2 = await answerSearch(t2, [inv({ step: 2, by: 'bl', matched: t2.bl }, { external_invoice_id: 'ao-taken' }),
      inv({ step: 3, by: 'client_date', matched: '2026-12-01' }, { external_invoice_id: 'ao-taken' })]);
    const c2 = await num(`SELECT count(*) n FROM public.daftra_invoice_candidates WHERE transaction_id = $1`, [t2.id]);
    return (r0.after.state === 'linked' && r.after.state === 'incomplete' && r.after.decision.reason === 'linked_elsewhere' && (await intents(t)).length === 0
      && r2.after.state !== 'candidates' && r2.after.state !== 'incomplete' && r2.after.decision.taken === 0 && r2.after.decision.taken_other === 1 && c2 === 0)
      || J({ a0: r0.after.state, a: r.after, a2: r2.after, c2 });
  });
  await check('a single step-1 hit while step 1 is incomplete (another reference unchecked) → never auto-linked: incomplete search_incomplete + a review candidate', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 1, by: 'ref', matched: t.ref }, { external_invoice_id: 'ao-s1-inc' })],
      { 1: { complete: false, error: 'ref_scan_bounded' }, 2: { complete: true }, 3: { complete: true } });
    const c = await one(`SELECT state FROM public.daftra_invoice_candidates WHERE transaction_id = $1`, [t.id]);
    const it = await checkItem(t);
    return (r.after.state === 'incomplete' && r.after.decision.reason === 'search_incomplete' && c && c.state === 'review'
      && (await intents(t)).length === 0 && it && it.details.reason === 'search_incomplete') || J({ a: r.after, c, it });
  });
  let tFail;
  await check('the worker fails the job (permanent error) → search failed + «تحقق من الفاتورة» (search_failed); never a draft', async () => {
    tFail = await activeTx();
    const s = await searchOf(tFail);
    const ctx = await claimJob(s.job_id);
    await complete(ctx, { outcome: 'failed', error: { kind: 'validation', code: 'forbidden', message: 'x' } });
    const a = await one(`SELECT state FROM public.daftra_opening_searches WHERE id = $1`, [s.id]);
    const it = await checkItem(tFail);
    return (a.state === 'failed' && it && it.details.reason === 'search_failed' && (await intents(tFail)).length === 0) || J({ a, it });
  });
  await check('retry_billing_job of the failed search job → the search is searching again (the same row)', async () => {
    const s = await searchOf(tFail);
    await rpc('acc', `SELECT public.retry_billing_job($1) r`, [s.job_id]);
    const a = await one(`SELECT state, decided_at FROM public.daftra_opening_searches WHERE id = $1`, [s.id]);
    return (a.state === 'searching' && a.decided_at === null) || J(a);
  });
  await check('retry_daftra_opening: a running search is returned (existing); a decided candidates search is superseded and a new one starts; idempotent replay', async () => {
    const r1 = await rpc('acc', `SELECT public.retry_daftra_opening($1, $2) r`, [tFail.id, newKey()]);
    const k = newKey();
    const r2 = await rpc('acc', `SELECT public.retry_daftra_opening($1, $2) r`, [tStep2.id, k]);
    const r3 = await rpc('acc', `SELECT public.retry_daftra_opening($1, $2) r`, [tStep2.id, k]);
    const old = await num(`SELECT count(*) n FROM public.daftra_opening_searches WHERE transaction_id = $1 AND state = 'superseded'`, [tStep2.id]);
    const oc = await num(`SELECT count(*) n FROM public.daftra_invoice_candidates WHERE transaction_id = $1 AND state = 'open'`, [tStep2.id]);
    return (r1.status === 'searching' && r1.existing === true && r2.status === 'searching' && r2.search_id !== r1.search_id && r3.search_id === r2.search_id && old === 1 && oc === 0
      && (await nSearches(tStep2)) === 2) || J({ r1, r2, r3, old, oc });
  });
  await check('retry_daftra_opening: not finance → MRS_FORBIDDEN role; a transaction not yet «نشطة» → MRS_BAD_TRANSITION not_eligible', async () => {
    const r1 = await code(() => rpc('jed', `SELECT public.retry_daftra_opening($1, $2) r`, [tStep2.id, newKey()]));
    const t = await mkTx();
    const r2 = await code(() => rpc('acc', `SELECT public.retry_daftra_opening($1, $2) r`, [t.id, newKey()]));
    return (r1 === 'MRS_FORBIDDEN role' && r2 === 'MRS_BAD_TRANSITION not_eligible') || J({ r1, r2 });
  });
  await check('confirm_invoice_link of an opening candidate → linked (closes the search, resolves «تحقق من الفاتورة»)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 2, by: 'declaration', matched: 'x', where: 'notes' }, { daftra_number: 'AO-C-1' })]);
    const c = await one(`SELECT id FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    const res = await rpc('mgr', `SELECT public.confirm_invoice_link($1, $2, $3) r`, [c.id, { confirm_number: 'ao-c-1' }, newKey()]);
    const a = await one(`SELECT state, intent_id FROM public.daftra_opening_searches WHERE id = $1`, [r.s.id]);
    return (res.intent.origin === 'linked' && a.state === 'linked' && a.intent_id === res.intent.id && !(await checkItem(t))) || J({ res, a });
  });
  await check('opening_create_after_review: candidates still open → candidates_open; not an approver → role; after rejecting them → queued (none_created, the draft)', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 2, by: 'bl', matched: t.bl })]);
    const r0 = await code(() => rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'checked: not ours', newKey()]));
    const c = await one(`SELECT id FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    await rpc('acc', `SELECT public.reject_invoice_candidate($1, $2) r`, [c.id, 'another shipment']);
    const r1 = await code(() => rpc('acc', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'checked: not ours', newKey()]));
    const r2 = await rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'checked: not ours', newKey()]);
    const a = await one(`SELECT state, intent_id, decision FROM public.daftra_opening_searches WHERE id = $1`, [r.s.id]);
    const i = await intents(t);
    return (r0 === 'MRS_BAD_TRANSITION candidates_open' && r1 === 'MRS_FORBIDDEN role' && r2.status === 'queued' && a.state === 'none_created' && i.length === 1
      && i[0].origin === 'opening' && a.decision.reason === 'created_after_review' && !(await checkItem(t))) || J({ r0, r1, r2, a, i });
  });
  await check('opening_create_after_review: an incomplete search never leads to a draft (MRS_BAD_TRANSITION incomplete); search_only → opening_disabled', async () => {
    const t = await activeTx();
    await answerSearch(t, [], { 1: { complete: true }, 2: { complete: false }, 3: { complete: true } });
    const r1 = await code(() => rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'x', newKey()]));
    await owner({ opening_mode: 'search_only' });
    const r2 = await code(() => rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'x', newKey()]));
    await owner({ opening_mode: 'on' });
    return (r1 === 'MRS_BAD_TRANSITION incomplete' && r2 === 'MRS_BAD_TRANSITION opening_disabled' && (await intents(t)).length === 0) || J({ r1, r2 });
  });
  await check('a final intent created another way closes the live search (closed) and supersedes its candidates', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 2, by: 'bl', matched: t.bl })]);
    await charge(t);
    await rpc('acc', `SELECT public.create_billing_intent($1) r`, [{ transaction_id: t.id }]);
    const a = await one(`SELECT state FROM public.daftra_opening_searches WHERE id = $1`, [r.s.id]);
    const c = await one(`SELECT state FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    return (a.state === 'closed' && c.state === 'superseded') || J({ a, c });
  });
  await check('a client not linked to the program → no search, opening_blocked client_not_linked (the declaration is kept)', async () => {
    const t = await mkTx({ client: CLIENT_A2 });
    const d = await addDecl(t);
    const b = await one(`SELECT details FROM public.billing_review_items WHERE transaction_id = $1 AND kind = 'opening_blocked' AND status = 'open'`, [t.id]);
    return (d.id && (await nSearches(t)) === 0 && b && b.details.reason === 'client_not_linked') || J({ b });
  });
}

/* ================================================================== 5. eligibility */
async function secEligibility() {
  section('5. eligibility: a draft approved, an archive transaction, cancelled, owner SQL');
  // a draft transaction at customs_declaration with its declaration, all owner SQL (no JWT: no hook)
  async function draftAtDecl() {
    const t = await mkTx();
    await q(`UPDATE public.transactions SET is_draft = true WHERE id = $1`, [t.id]);
    await q(`INSERT INTO public.customs_declarations (org_id, transaction_id, declaration_no, status) VALUES ($1, $2, $3, 'submitted')`, [A, t.id, nx('DDR')]);
    await q(`UPDATE public.transactions SET operational_status = 'customs_declaration' WHERE id = $1`, [t.id]);
    return t;
  }
  async function withClaims(who, sql, params) {
    await q(`SELECT set_config('request.jwt.claims', $1, false)`, [J({ sub: U[who], role: 'authenticated', aal: 'aal2' })]);
    try { return await q(sql, params); } finally { await q(`SELECT set_config('request.jwt.claims', '', false)`); }
  }
  await check('owner SQL (no JWT: imports, migrations) never starts a search', async () => {
    const t = await draftAtDecl();
    await q(`UPDATE public.transactions SET is_draft = false WHERE id = $1`, [t.id]);
    return (await nSearches(t)) === 0 || 'search';
  });
  await check('a draft is never searched; its approval (is_draft → false, with a session) starts the search (source activation)', async () => {
    const t = await draftAtDecl();
    await withClaims('admin', `UPDATE public.transactions SET operational_status = 'customs_declaration', updated_at = now() WHERE id = $1`, [t.id]);
    const n0 = await nSearches(t);
    await withClaims('admin', `UPDATE public.transactions SET is_draft = false WHERE id = $1`, [t.id]);
    const s = await searchOf(t);
    return (n0 === 0 && s && s.source === 'activation') || J({ n0, s });
  });
  await check('an archive transaction never searches automatically', async () => {
    const t = await mkTx();
    await q(`UPDATE public.transactions SET is_archive = true WHERE id = $1`, [t.id]);
    await addDecl(t);
    return (await nSearches(t)) === 0 || 'search';
  });
  await check('app.opening_eligible: cancelled / draft / before customs_declaration / no live declaration → false', async () => {
    const t = await activeTx();
    const a = (await one(`SELECT app.opening_eligible($1) e`, [t.id])).e;
    const t2 = await mkTx();
    const b = (await one(`SELECT app.opening_eligible($1) e`, [t2.id])).e;
    await q(`UPDATE public.transactions SET cancelled_at = now(), cancel_reason = 'test', operational_status = 'closed' WHERE id = $1`, [t.id]);
    const c = (await one(`SELECT app.opening_eligible($1) e`, [t.id])).e;
    return (a === true && b === false && c === false) || J({ a, b, c });
  });
  await check('the draft re-checks eligibility: a stage moved back below customs_declaration while the search ran → "none" opens nothing (blocked not_eligible)', async () => {
    const t = await activeTx();
    await q(`UPDATE public.transactions SET operational_status = 'new' WHERE id = $1`, [t.id]);
    const r = await answerSearch(t, []);
    return (r.after.state === 'blocked' && r.after.decision.reason === 'not_eligible' && (await intents(t)).length === 0 && (await pushJobs(t)) === 0) || J(r.after);
  });
  await check('opening_create_after_review on a transaction flagged archive meanwhile → blocked not_eligible, no intent', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 2, by: 'bl', matched: t.bl })]);
    const c = await one(`SELECT id FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    await rpc('acc', `SELECT public.reject_invoice_candidate($1, $2) r`, [c.id, 'another shipment']);
    await q(`UPDATE public.transactions SET is_archive = true WHERE id = $1`, [t.id]);
    const x = await rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'checked', newKey()]);
    return (x.status === 'blocked' && x.reason === 'not_eligible' && (await intents(t)).length === 0) || J(x);
  });
  await check('cancelling the transaction closes its live search: candidates superseded, «تحقق من الفاتورة» resolved', async () => {
    const t = await activeTx();
    const r = await answerSearch(t, [inv({ step: 3, by: 'client_date', matched: '2026-11-06' })]);
    const it0 = await checkItem(t);
    await q(`UPDATE public.transactions SET cancelled_at = now(), cancel_reason = 'test', operational_status = 'closed' WHERE id = $1`, [t.id]);
    const a = await one(`SELECT state, decision FROM public.daftra_opening_searches WHERE id = $1`, [r.s.id]);
    const c = await one(`SELECT state FROM public.daftra_invoice_candidates WHERE search_id = $1`, [r.s.id]);
    return (r.after.state === 'candidates' && it0 && a.state === 'closed' && a.decision.reason === 'transaction' && c.state === 'superseded' && !(await checkItem(t)))
      || J({ b: r.after.state, a, c });
  });
  await check('retry_billing_job of a failed search job after a final intent appeared → the search stays failed (nothing to search for)', async () => {
    const t = await activeTx();
    const s = await searchOf(t);
    const ctx = await claimJob(s.job_id);
    await complete(ctx, { outcome: 'failed', error: { kind: 'validation', code: 'forbidden', message: 'x' } });
    await charge(t);
    await rpc('acc', `SELECT public.create_billing_intent($1) r`, [{ transaction_id: t.id }]);
    await rpc('acc', `SELECT public.retry_billing_job($1) r`, [s.job_id]);
    const a = await one(`SELECT state FROM public.daftra_opening_searches WHERE id = $1`, [s.id]);
    return a.state === 'failed' || J(a);
  });
  await check('app.opening_refs: the refs of earlier opening drafts (ref-R<n>, intents cancelled) are searched too', async () => {
    const t = await activeTx();
    await q(`INSERT INTO public.billing_intents (org_id, transaction_id, client_id, purpose, purpose_key, currency, revision, operational_ref, origin, status, cancelled_at, cancel_reason)
             VALUES ($1, $2, $3, 'final', 'F', 'SAR', 1, $4, 'opening', 'cancelled', now(), 'test'), ($1, $2, $3, 'final', 'F', 'SAR', 2, $4 || '-R2', 'opening', 'cancelled', now(), 'test')`,
      [A, t.id, CLIENT_A, t.ref]);
    const r = (await one(`SELECT app.opening_refs($1) r`, [t.id])).r;
    return (J(r) === J([{ ref: t.ref, kind: 'ref' }, { ref: t.ref + '-R2', kind: 'ref' }])) || J(r);
  });
  await check('failure isolation: an error inside the search never undoes the declaration (opening_blocked reason error)', async () => {
    await q(`CREATE OR REPLACE FUNCTION public.zz_ao_boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'boom in test'; END $f$`);
    await q(`CREATE TRIGGER zz_ao_boom BEFORE INSERT ON public.daftra_opening_searches FOR EACH ROW EXECUTE FUNCTION public.zz_ao_boom()`);
    const t = await mkTx();
    const r = await code(() => addDecl(t));
    await q(`DROP TRIGGER zz_ao_boom ON public.daftra_opening_searches`); await q(`DROP FUNCTION public.zz_ao_boom()`);
    const d = await num(`SELECT count(*) n FROM public.customs_declarations WHERE transaction_id = $1`, [t.id]);
    const b = await one(`SELECT details FROM public.billing_review_items WHERE transaction_id = $1 AND kind = 'opening_blocked'`, [t.id]);
    return (r === 'ok' && d === 1 && b && b.details.reason === 'error') || J({ r, d, b });
  });
}

/* ================================================================== 6. the reference proof */
async function secProof() {
  section('6. stamp_daftra_ref_lookup_verified (owner, after a probe showing po_number kept)');
  await check('not the owner → MRS_FORBIDDEN owner_only; no reason → refused; a probe without the evidence → MRS_BAD_TRANSITION probe_required', async () => {
    const r1 = await code(() => rpc('mgr', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]));
    const r2 = await code(() => rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, NULL) r`, [A]));
    const r3 = await code(() => rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]));
    return (r1 === 'MRS_FORBIDDEN owner_only' && /^MRS_(REQUIRED|NOTE_REQUIRED)/.test(r2) && r3 === 'MRS_BAD_TRANSITION probe_required') || J({ r1, r2, r3 });
  });
  await check('with the evidence → stamped (tx_billing + the worker context say verified); false clears it', async () => {
    await q(`UPDATE public.daftra_connections SET capabilities = jsonb_set(capabilities, '{invoices.search_by_reference}',
               '{"supported":true,"evidence":"po_number kept on the platform''s invoices (probe)"}') WHERE org_id = $1`, [A]);
    const r = await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]);
    const t = await activeTx();
    const tb = await rpc('acc', `SELECT public.tx_billing($1) r`, [t.id]);
    const s = await searchOf(t);
    const ctx = await claimJob(s.job_id);
    await complete(ctx, { outcome: 'ok', effects: { transaction_id: t.id, search_id: s.id, invoices: [], steps: ALL_OK } });
    const off = await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, false, 'reset') r`, [A]);
    return (r.ref_lookup_verified_at !== null && tb.connection.ref_lookup_verified === true && ctx.lookup.ref_lookup_verified === true
      && ctx.connection.policy.ref_lookup_verified === true && off.ref_lookup_verified_at === null) || J({ r: r.ref_lookup_verified_at, tb: tb.connection, l: ctx.lookup });
  });
  await check('a later probe that no longer shows po_number kept clears the proof; status disabled clears it too', async () => {
    await q(`UPDATE public.daftra_connections SET capabilities = jsonb_set(capabilities, '{invoices.search_by_reference}',
               '{"supported":true,"evidence":"po_number kept on the platform''s invoices (probe)"}') WHERE org_id = $1`, [A]);
    await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]);
    await q(`UPDATE public.daftra_connections SET capabilities = jsonb_set(capabilities, '{invoices.search_by_reference}',
               '{"supported":false,"evidence":"po_number field present but not proven kept"}') WHERE org_id = $1`, [A]);
    const c1 = await one(`SELECT ref_lookup_verified_at v, ref_lookup_verified_by b FROM public.daftra_connections WHERE org_id = $1`, [A]);
    await q(`UPDATE public.daftra_connections SET capabilities = jsonb_set(capabilities, '{invoices.search_by_reference}',
               '{"supported":true,"evidence":"po_number kept on the platform''s invoices (probe)"}') WHERE org_id = $1`, [A]);
    await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]);
    await q(`UPDATE public.daftra_connections SET last_check_at = now() WHERE org_id = $1`, [A]);
    const c2 = await one(`SELECT ref_lookup_verified_at v FROM public.daftra_connections WHERE org_id = $1`, [A]);
    return (c1.v === null && c1.b === null && c2.v !== null) || J({ c1, c2 });
  });
  await check('another account (subdomain change) clears the proof', async () => {
    await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe ok') r`, [A]);
    await rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { subdomain: 'other-acct-test' }]);
    const c = await one(`SELECT ref_lookup_verified_at v FROM public.daftra_connections WHERE org_id = $1`, [A]);
    return c.v === null || J(c);
  });
}

/* ================================================================== 7. the list column */
async function secBulk() {
  section('7. tx_invoice_status_bulk (the invoice column of a list)');
  await check('green (issued) / yellow (draft, candidates, search) / grey (none), in the given order, duplicates once; unknown ids left out', async () => {
    const grey = await mkTx();
    const yel = await activeTx();                              // a search running
    const draft = await activeTx(); await answerSearch(draft, []);   // none_created → a draft intent
    const green = await activeTx();
    await answerSearch(green, [inv({ step: 1, by: 'ref', matched: green.ref }, { remote_state: 'issued', daftra_number: 'AO-G-1' })]);
    const ids = [green.id, grey.id, yel.id, draft.id, grey.id, '00000000-0000-4000-8000-00000000beef'];
    const r = await rpc('acc', `SELECT public.tx_invoice_status_bulk($1::uuid[]) r`, [ids]);
    const got = r.map(x => [x.transaction_id === green.id ? 'G' : x.transaction_id === grey.id ? 'N' : x.transaction_id === yel.id ? 'Y' : 'D', x.status, x.reason]);
    return J(got) === J([['G', 'green', 'issued'], ['N', 'grey', 'none'], ['Y', 'yellow', 'search_searching'], ['D', 'yellow', 'draft']]) || J(r);
  });
  await check('not finance (clearance staff) → [] ; another org → left out; > 500 ids → MRS_INVALID; anon → no access', async () => {
    const t = await mkTx();
    const tb = await mkTx({ org: B, branch: BR_B, client: CL_B, port: null });
    const a = await rpc('jed', `SELECT public.tx_invoice_status_bulk($1::uuid[]) r`, [[t.id]]);
    const b = await rpc('acc', `SELECT public.tx_invoice_status_bulk($1::uuid[]) r`, [[tb.id, t.id]]);
    const big = Array.from({ length: 501 }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));
    const c = await code(() => rpc('acc', `SELECT public.tx_invoice_status_bulk($1::uuid[]) r`, [big]));
    const d = await code(() => as('anon', `SELECT public.tx_invoice_status_bulk($1::uuid[]) r`, [[t.id]]));
    return (J(a) === '[]' && b.length === 1 && b[0].transaction_id === t.id && c === 'MRS_INVALID transactions' && d === 'perm') || J({ a, b, c, d });
  });
}

/* ================================================================== 8. RLS + privileges */
async function secRls() {
  section('8. RLS + privileges');
  await check('daftra_opening_searches: finance readers of the branch see them; clearance staff / client / another org see none; anon has no access', async () => {
    const all = await num(`SELECT count(*) n FROM public.daftra_opening_searches WHERE org_id = $1`, [A]);
    const acc = (await as('acc', `SELECT count(*)::int n FROM public.daftra_opening_searches`))[0].n;
    const jed = (await as('jed', `SELECT count(*)::int n FROM public.daftra_opening_searches`))[0].n;
    const portal = (await as('portal', `SELECT count(*)::int n FROM public.daftra_opening_searches`))[0].n;
    const staffB = (await as('staffB', `SELECT count(*)::int n FROM public.daftra_opening_searches WHERE org_id = '${A}'`))[0].n;
    const anon = await code(() => as('anon', `SELECT count(*) FROM public.daftra_opening_searches`));
    return (all > 0 && acc === all && jed === 0 && portal === 0 && staffB === 0 && anon === 'perm') || J({ all, acc, jed, portal, staffB, anon });
  });
  await check('no direct writes on daftra_opening_searches (insert / update / delete refused for authenticated)', async () => {
    const s = await one(`SELECT id, transaction_id FROM public.daftra_opening_searches LIMIT 1`);
    const r1 = await code(() => as('admin', `INSERT INTO public.daftra_opening_searches (org_id, transaction_id, source, mode_at_start) VALUES ($1, $2, 'retry', 'on')`, [A, s.transaction_id]));
    const r2 = await code(() => as('admin', `UPDATE public.daftra_opening_searches SET state = 'closed' WHERE id = $1`, [s.id]));
    const r3 = await code(() => as('admin', `DELETE FROM public.daftra_opening_searches WHERE id = $1`, [s.id]));
    return (r1 === 'perm' && r2 === 'perm' && r3 === 'perm') || J({ r1, r2, r3 });
  });
  await check('RLS enabled; tg_audit + touch on the table; audit rows written', async () => {
    const r = await one(`SELECT relrowsecurity r FROM pg_class WHERE oid = 'public.daftra_opening_searches'::regclass`);
    const t = (await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.daftra_opening_searches'::regclass AND NOT tgisinternal`)).map(x => x.tgname);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'daftra_opening_searches'`);
    return (r.r === true && t.includes('trg_audit') && t.includes('trg_touch') && a > 0) || J({ r, t, a });
  });
  await check('the new public RPCs: authenticated only (not anon, not PUBLIC); SECURITY DEFINER + search_path pinned', async () => {
    const sigs = ['public.opening_create_after_review(uuid,text,uuid)', 'public.stamp_daftra_ref_lookup_verified(uuid,boolean,text)', 'public.tx_invoice_status_bulk(uuid[])',
      'public.set_daftra_write_policy(uuid,jsonb,text)', 'public.retry_daftra_opening(uuid,uuid)', 'public.confirm_invoice_link(uuid,jsonb,uuid)',
      'public.tx_billing(uuid)', 'public.save_daftra_connection(uuid,jsonb)'];
    const bad = [];
    for (const s of sigs) {
      const r = await one(`SELECT has_function_privilege('authenticated', $1, 'EXECUTE') au, has_function_privilege('anon', $1, 'EXECUTE') an,
                                  p.prosecdef d, coalesce(p.proconfig::text, '') c FROM pg_proc p WHERE p.oid = $1::regprocedure`, [s]);
      if (!(r.au && !r.an && r.d && r.c.includes('search_path='))) bad.push(s + J(r));
    }
    const w = await one(`SELECT has_function_privilege('service_role', 'public.daftra_complete_job(uuid,jsonb)', 'EXECUTE') s,
                                has_function_privilege('authenticated', 'public.daftra_complete_job(uuid,jsonb)', 'EXECUTE') a`);
    return (bad.length === 0 && w.s && !w.a) || J({ bad, w });
  });
  await check('the app.* helpers of this file are not executable by authenticated / anon', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND (p.proname LIKE 'opening\\_%' OR p.proname IN ('daftra_apply_opening','daftra_link_invoice','daftra_opening_create',
                          'daftra_opening_try','tg_daftra_opening_tx','tg_opening_job','tg_opening_intent','tg_daftra_conn_opening_mode','daftra_apply_lookup'))
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`);
    return r.length === 0 || J(r);
  });
  await check('direct call of an app helper as authenticated → permission denied', async () => {
    const t = await mkTx();
    const r = await code(() => as('admin', `SELECT app.daftra_opening_try($1, 'retry')`, [t.id]));
    return r === 'perm' || r;
  });
  await check('conversion: daftra_opening_searches is deleted with the transactions (app.convert_delete_tables)', async () => {
    const r = await one(`SELECT app.convert_delete_tables() t`);
    return r.t.includes('public.daftra_opening_searches') || 'missing';
  });
  await check('labels: opening_check review kind, the 3 internal domains (ar + en, internal), {acct} placeholder used, no program name written in the new labels', async () => {
    const r = await q(`SELECT domain, code, label_ar, label_en, client_visible FROM public.status_labels
                        WHERE domain IN ('daftra_opening_state','daftra_opening_mode','daftra_match_by') OR (domain = 'bill_review_kind' AND code = 'opening_check')`);
    const doms = new Set(r.map(x => x.domain));
    return (doms.size === 4 && r.every(x => x.label_ar && x.label_en && !x.client_visible) && r.some(x => x.label_ar.includes('{acct}'))
      && !r.some(x => /دفترة|Daftra/i.test(x.label_ar + x.label_en))) || J(r.filter(x => /دفترة|Daftra/i.test(x.label_ar + x.label_en)));
  });
}

/* ================================================================== 9. supa.js */
async function secJs() {
  section('9. supa.js wrappers');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: openingCreateAfterReview, stampRefLookupVerified, txInvoiceStatusBulk call their RPCs, setOpeningMode goes through set_daftra_write_policy, all exported; setDaftraWritePolicy documents opening_mode', () => {
    const want = { openingCreateAfterReview: 'opening_create_after_review', stampRefLookupVerified: 'stamp_daftra_ref_lookup_verified', txInvoiceStatusBulk: 'tx_invoice_status_bulk' };
    const exp = js.slice(js.indexOf('setDaftraWritePolicy: setDaftraWritePolicy'));
    const miss = Object.keys(want).filter(k => !new RegExp('function ' + k + '\\b[\\s\\S]{0,900}' + want[k]).test(js) || !exp.includes(k + ': ' + k));
    if (!exp.includes('setOpeningMode: setOpeningMode') || !/function setOpeningMode[\s\S]{0,300}setDaftraWritePolicy\(\{ opening_mode: mode \}/.test(js)) miss.push('setOpeningMode');
    return (miss.length === 0 && /opening_mode/.test(js)) || 'missing ' + miss.join(', ');
  });
}

/* ================================================================== main */
async function main() {
  await secFile();
  await secExisting();
  section('load shim + migrations + seed + fixtures');
  db = new PGlite();
  await db.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f !== '20261129000100_mfa_off.sql')) await db.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  await connect(A, 'mgr');
  await connect(B, 'staffB');
  pass('database ready (org A + B connected in mock mode, KSA account profile)');
  for (const s of [secSettings, secSearch, secEligibility, secProof, secBulk, secRls, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
