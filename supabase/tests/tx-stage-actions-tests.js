#!/usr/bin/env node
/*
  Marsa — the per-stage checklists «إجراءات» (new transaction flow, phase 3): migration 20261216011100_tx_stage_actions.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; an existing database (seeds for the existing orgs, the is_archive backfill
  of imported transactions without touching updated_at; re-run = identical catalog and rows); seeds (16 items per org,
  a new org seeded by the trigger, idempotent); tx_actions (shape, steps, statuses todo / open / late on day N and not on
  day N-1 in Riyadh calendar days, archive never late, a proof document completes an item, air / land / Ro-Ro / a hidden
  override, after / show_if and depends_on visibility); answer_tx_action (answers, change, clear + cascade, stop answers,
  invalid action / question / value / document / note, a document of another transaction, receipts, idempotent replay,
  cancelled read-only, roles); direct DML on the answers refused; item settings admin-only with validation, no DELETE,
  code immutable; audit rows; the is_archive guard; the conversion lists; helper privileges.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-stage-actions-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261216011100_tx_stage_actions.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-stage-actions-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';           // seed org "blue-sea"
const B = 'deca0000-0000-4000-8000-0000000000b0';           // second org (fixture)
const C = 'deca0000-0000-4000-8000-0000000000c0';           // an org created during the tests
const JED = '0b5e0000-0000-4000-8000-000000000011';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'deca0000-0000-4000-8000-0000000000b1';
const CL_B = 'deca0000-0000-4000-8000-0000000000b3';
const U = {
  admin: 'deca0000-0000-4000-8000-000000000001',    // admin of A
  acc: 'deca0000-0000-4000-8000-000000000002',      // accountant of A, org-wide (staff, not an operations writer)
  opsm: 'deca0000-0000-4000-8000-000000000004',     // operations_manager of A, org-wide
  jed: 'deca0000-0000-4000-8000-000000000005',      // clearance_staff of A, JED only
  portal: 'deca0000-0000-4000-8000-000000000008',   // client user of CLIENT_A
  staffB: 'deca0000-0000-4000-8000-00000000000a'    // admin of B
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
  for (const f of migFiles().filter(f => !upTo || f < upTo)) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  return d;
}
let keySeq = 0;
const newKey = () => 'decaaaac-0000-4000-8000-' + String(++keySeq).padStart(12, '0');

async function catalog() {
  const fns = await q(`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                              md5(p.prosrc) h, coalesce(p.proacl::text, '') acl, p.prosecdef d
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app','public') ORDER BY 1`);
  const tables = (await q(`SELECT n.nspname || '.' || c.relname || ':' || coalesce(c.relacl::text, '') t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                            WHERE n.nspname IN ('app','public') AND c.relkind = 'r' ORDER BY 1`)).map(x => x.t);
  const trg = (await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('app','public') ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT tablename || '.' || policyname x FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const rows = await q(`SELECT (SELECT count(*) FROM public.tx_stage_actions) a, (SELECT count(*) FROM public.tx_action_answers) b,
                               (SELECT count(*) FROM public.transactions WHERE is_archive) arch,
                               (SELECT count(*) FROM public.status_labels WHERE domain = 'tx_action_answer') l,
                               (SELECT md5(string_agg(id::text || code || questions::text, ',' ORDER BY id)) FROM public.tx_stage_actions) h`);
  return { fns, tables, trg, pol, rows };
}

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('${U.admin}', 'admin@acts.example.com', now()), ('${U.opsm}', 'opsm@acts.example.com', now()),
    ('${U.acc}', 'acc@acts.example.com', now()),
    ('${U.jed}', 'jed@acts.example.com', now()), ('${U.portal}', 'portal@acts.example.com', now()),
    ('${U.staffB}', 'staffb@acts.example.com', now());
  INSERT INTO public.profiles (id, full_name) VALUES ('${U.admin}', 'admin'), ('${U.acc}', 'acc'), ('${U.opsm}', 'opsm'), ('${U.jed}', 'jed'),
    ('${U.portal}', 'portal'), ('${U.staffB}', 'staffB') ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'acts-org-b', 'مؤسسة ب', 'Acts org B', 'ACB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, phone) VALUES ('${CL_B}', '${B}', 'business', 'عميل ب', '0509990000');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.opsm}', '${A}', NULL, 'operations_manager'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;
let blSeq = 0;
async function mkTx(who, cols) {
  const c = Object.assign({ org_id: A, branch_id: JED, client_id: CLIENT_A, operation: 'import', mode: 'sea', bl_number: 'ACTS-' + (++blSeq) }, cols || {});
  const k = Object.keys(c);
  const sql = `INSERT INTO public.transactions (${k.join(', ')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING id`;
  return (who ? (await as(who, sql, Object.values(c))) : (await q(sql, Object.values(c))))[0].id;
}
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
const acts = (who, tx) => rpc(who, `SELECT public.tx_actions($1) r`, [tx]);
const actsAt = (tx, at) => one(`SELECT app.tx_actions_json($1, $2::timestamptz) r`, [tx, at]).then(r => r.r);
const item = (res, c) => (res.items || []).filter(x => x.code === c)[0];
const qOf = (it, k) => it && it.questions.filter(x => x.key === k)[0];
async function actionId(tx, c) {
  const r = await one(`SELECT id FROM app.tx_actions_for($1) WHERE code = $2`, [tx, c]);
  return r && r.id;
}
// answer as `who`: o = {value, doc, note, key}
async function answer(who, tx, c, k, v, o) {
  o = o || {};
  const id = o.actionId || await actionId(tx, c);
  return rpc(who, `SELECT public.answer_tx_action($1, $2, $3, $4, $5, $6, $7) r`,
    [tx, id, k, v === undefined ? null : v, o.doc || null, o.note || null, o.key || newKey()]);
}
// moves a transaction (owner SQL) to an internal stage, with the event dated at `at`
async function moveTo(tx, status, at) {
  const t = await one(`SELECT org_id, operational_status FROM public.transactions WHERE id = $1`, [tx]);
  await q(`UPDATE public.transactions SET operational_status = $2 WHERE id = $1`, [tx, status]);
  await q(`INSERT INTO public.transaction_events (org_id, transaction_id, event_type, from_status, to_status, visible_to_client, created_at)
           VALUES ($1, $2, 'operational_status', $3, $4, true, coalesce($5::timestamptz, now()))`, [t.org_id, tx, t.operational_status, status, at || null]);
}
const backdate = (tx, status, at) => evSql(`UPDATE public.transaction_events SET created_at = $3::timestamptz
                                         WHERE transaction_id = $1 AND to_status = $2 AND event_type IN ('created','operational_status')`, [tx, status, at]);
let docSeq = 0;
async function mkDoc(tx, kind, o) {
  o = o || {};
  const org = (await one(`SELECT org_id FROM public.transactions WHERE id = $1`, [tx])).org_id;
  const id = 'decadddd-0000-4000-8000-' + String(++docSeq).padStart(12, '0');
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, 'r.pdf', 10, $7)`,
    [id, org, tx, kind, org + '/' + tx + '/' + id + '/r.pdf', require('crypto').createHash('sha256').update('doc-' + docSeq).digest('hex'), U.jed]);
  if (o.voided) await q(`UPDATE public.documents SET voided_at = now(), void_reason = 'اختبار' WHERE id = $1`, [id]);
  if (o.classification) await q(`UPDATE public.documents SET classification = $2, classification_status = 'reclassified' WHERE id = $1`, [id, o.classification]);
  return id;
}
// one open import run per org (legacy_import_runs_open_uidx): made once, reused
const runs = {};
async function importRun(org) {
  if (runs[org]) return runs[org];
  runs[org] = (await one(`INSERT INTO public.legacy_import_runs (org_id, ref, entities, reason, created_by)
                          VALUES ($1, 'LIR-' || lpad((floor(random() * 900000) + 100000)::int::text, 6, '0'), ARRAY['transactions'], 'acts fixture', $2) RETURNING id`,
    [org, U.admin])).id;
  return runs[org];
}
// test-only: re-dates transaction events (append-only in the app) with the append-only trigger off for one statement
async function evSql(sql, params) {
  await db.exec(`ALTER TABLE public.transaction_events DISABLE TRIGGER trg_append_only`);
  try { return await q(sql, params); } finally { await db.exec(`ALTER TABLE public.transaction_events ENABLE TRIGGER trg_append_only`); }
}

const SEA = ['bl_release', 'do_invoice', 'do_bl_link', 'port_invoice', 'discharge_invoice', 'extension_invoice', 'empty_proof', 'send_bundle'];

/* ------------------------------------------------------------------ 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on collection_stage (20261216010100), schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    return (/version = '20261216010100'/.test(s) && /VALUES \('20261216011100', 'tx_stage_actions'\)/.test(s) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s)
      && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === 16 && pinned === 16) || J({ fns, pinned });
  });
  await check('re-created functions name their source and mark the changed lines «SA»; tx_lifecycle / public_track / li_guard not re-created', () => {
    const blocks = s.split('-- from ').slice(1);
    return (blocks.length === 2 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /SA/.test(b))
      && !/FUNCTION public\.tx_lifecycle|FUNCTION public\.public_track|FUNCTION app\.tg_transactions_li_guard/.test(s)) || blocks.map(b => b.slice(0, 60));
  });
  const LATER_PHASES = ['20261217000100_acct_opening_search.sql', '20261218000100_tx_fee_invoices.sql', '20261219000100_tx_transport.sql', '20261220000100_tx_archive_entry.sql', '20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim (up to the next section), in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nx = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nx < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nx);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, 40000).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ------------------------------------------------------------------ 2. an existing database + re-run */
async function secExisting() {
  section('2. an existing database (seeds, backfill); re-run on itself');
  db = await freshDb(MIG);
  for (const k of Object.keys(runs)) delete runs[k];
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  const run = await importRun(A);
  const imp = await mkTx(null, { bl_number: 'IMP-OLD-1', import_run_id: run, legacy_ref: 'L-1' });
  const own = await mkTx('jed', { bl_number: 'OWN-OLD-1' });
  await q(`UPDATE public.transactions SET updated_at = '2026-11-01T10:00:00Z' WHERE id = $1`, [imp]);
  const ua = (await one(`SELECT updated_at FROM public.transactions WHERE id = $1`, [imp])).updated_at;
  await db.exec(fs.readFileSync(MIG_FILE, 'utf8'));
  await check('existing orgs get the 16 seeded items (9 sea + 7 air); red_after_days 3 everywhere', async () => {
    const r = await q(`SELECT org_id, count(*)::int n, count(*) FILTER (WHERE mode = 'sea')::int s, count(*) FILTER (WHERE mode = 'air')::int a,
                              count(*) FILTER (WHERE red_after_days = 3)::int r3 FROM public.tx_stage_actions GROUP BY 1 ORDER BY 1`);
    return (r.length === 2 && r.every(x => x.n === 16 && x.s === 9 && x.a === 7 && x.r3 === 16)) || J(r);
  });
  await check('backfill: the imported transaction is archive, the one made in Marsa is not; updated_at untouched', async () => {
    const r = await q(`SELECT id, is_archive, updated_at FROM public.transactions WHERE id = ANY ($1)`, [[imp, own]]);
    const i = r.filter(x => x.id === imp)[0], o = r.filter(x => x.id === own)[0];
    return (i.is_archive === true && o.is_archive === false && +new Date(i.updated_at) === +new Date(ua)) || J(r);
  });
  await check('the touch trigger is enabled again after the backfill', async () => {
    const r = await one(`SELECT tgenabled e FROM pg_trigger WHERE tgrelid = 'public.transactions'::regclass AND tgname = 'trg_touch'`);
    return r.e === 'O' || J(r);
  });
  const before = await catalog();
  await db.exec(fs.readFileSync(MIG_FILE, 'utf8'));
  const after = await catalog();
  await check('re-run on itself: identical catalog and rows (functions + ACLs, tables + ACLs, triggers, policies, items, labels)', () => J(before) === J(after) || 'catalog changed');
  await db.close();
}

/* ------------------------------------------------------------------ 3. seeds */
async function secSeeds() {
  section('3. seeds');
  await check('seed orgs (inserted after the migrations) are seeded by trg_seed_tx_actions: A and B have 16 items each', async () => {
    const r = await q(`SELECT org_id, count(*)::int n FROM public.tx_stage_actions WHERE org_id = ANY ($1) GROUP BY 1`, [[A, B]]);
    return (r.length === 2 && r.every(x => x.n === 16)) || J(r);
  });
  await check('a new org is seeded once; app.seed_tx_stage_actions skips an org that has items', async () => {
    await q(`INSERT INTO public.organizations (id, slug, name_ar, ref_prefix, environment) VALUES ($1, 'acts-org-c', 'مؤسسة ج', 'ACC', 'staging')`, [C]);
    const n = (await one(`SELECT count(*)::int n FROM public.tx_stage_actions WHERE org_id = $1`, [C])).n;
    const again = (await one(`SELECT app.seed_tx_stage_actions($1) n`, [C])).n;
    return (n === 16 && again === 0) || J({ n, again });
  });
  await check('seeded codes per step (sea): o_new bl_release, do_invoice, do_bl_link; o_active port_invoice, discharge_invoice, extension_invoice, agent_reply; o_empty empty_proof (container); o_billed send_bundle', async () => {
    const r = await q(`SELECT step_code, string_agg(code, ',' ORDER BY sort_order) c FROM public.tx_stage_actions WHERE org_id = $1 AND mode = 'sea' GROUP BY 1 ORDER BY 1`, [A]);
    const m = Object.fromEntries(r.map(x => [x.step_code, x.c]));
    const e = await one(`SELECT cargo_unit_type c, proof_kind p, receipt_kind k FROM public.tx_stage_actions WHERE org_id = $1 AND code = 'empty_proof'`, [A]);
    const d = await one(`SELECT proof_kind p, receipt_kind k, allows_receipt r FROM public.tx_stage_actions WHERE org_id = $1 AND code = 'do_invoice' AND mode = 'sea'`, [A]);
    return (m.o_new === 'bl_release,do_invoice,do_bl_link' && m.o_active === 'port_invoice,discharge_invoice,extension_invoice,agent_reply'
      && m.o_empty === 'empty_proof' && m.o_billed === 'send_bundle' && !m.o_opdone && !m.o_under_billing && !m.o_collection
      && e.c === 'container' && e.p === 'empty_return_receipt' && e.k === 'empty_return_receipt'
      && d.p === 'delivery_order' && d.k === 'operator_invoice' && d.r === true) || J({ m, e, d });
  });
  await check('seeded codes (air): no do_bl_link, no empty_proof; the air waybill asks only «arrived»', async () => {
    const r = await q(`SELECT code, questions FROM public.tx_stage_actions WHERE org_id = $1 AND mode = 'air' ORDER BY step_code, sort_order`, [A]);
    const bl = r.filter(x => x.code === 'bl_release')[0];
    return (r.length === 7 && !r.some(x => ['do_bl_link', 'empty_proof'].includes(x.code)) && bl.questions.length === 1 && bl.questions[0].key === 'arrived') || J(r.map(x => x.code));
  });
  await check('answer labels in status_labels (tx_action_answer): office «المكتب», client «العميل», not client-visible', async () => {
    const r = await q(`SELECT code, label_ar, label_en, client_visible FROM public.status_labels WHERE domain = 'tx_action_answer' ORDER BY sort`);
    return (r.length === 6 && r[2].code === 'office' && r[2].label_ar === 'المكتب' && r[2].label_en === 'Office' && r[3].label_ar === 'العميل'
      && r.every(x => x.client_visible === false)) || J(r);
  });
}

/* ------------------------------------------------------------------ 4. reading */
async function secRead() {
  section('4. tx_actions: shape, statuses, kinds');
  const t = await mkTx('jed');
  await check('a new sea import: shape {transaction_id, is_archive, cancelled, can_answer, today, steps[7], items[8]}; o_new items open, the rest todo', async () => {
    const r = await acts('jed', t);
    const codes = r.items.map(x => x.code);
    const ok = J(Object.keys(r).sort()) === J(['can_answer', 'cancelled', 'is_archive', 'items', 'steps', 'today', 'transaction_id'])
      && r.steps.length === 7 && r.steps[0].code === 'o_new' && r.steps[0].state === 'current' && r.steps[0].reached_at
      && J(codes) === J(SEA) && r.can_answer === true && r.is_archive === false && r.cancelled === false
      && r.items.filter(x => x.step_code === 'o_new').every(x => x.status === 'open' && x.days_open === 0 && x.step_state === 'current')
      && r.items.filter(x => x.step_code !== 'o_new').every(x => x.status === 'todo' && x.days_open === null);
    return ok || J({ keys: Object.keys(r), codes, st: r.items.map(x => x.code + ':' + x.status) });
  });
  await check('item shape: action_id, labels, sort, red_after_days, receipt, proof, status, done_by, days_open, proof_document_id, questions[{key, kind, options[{value, label_ar, label_en}], visible, pay_link, answer}]', async () => {
    const r = await acts('jed', t);
    const it = item(r, 'do_invoice');
    const keys = ['action_id', 'allows_receipt', 'code', 'days_open', 'done_by', 'label_ar', 'label_en', 'note', 'proof_document_id', 'proof_kind',
      'questions', 'receipt_kind', 'red_after_days', 'sort', 'status', 'step_code', 'step_state'];
    const qk = ['after', 'answer', 'done', 'key', 'kind', 'label_ar', 'label_en', 'options', 'pay_link', 'show_if', 'stop', 'visible'];
    const payer = qOf(it, 'payer');
    return (J(Object.keys(it).sort()) === J(keys) && J(Object.keys(payer).sort()) === J(qk) && it.red_after_days === 3 && it.allows_receipt === true
      && it.receipt_kind === 'operator_invoice' && J(it.questions.map(x => x.key + ':' + x.visible)) === J(['requested:true', 'paid:false', 'payer:false'])
      && payer.pay_link === true && J(payer.options) === J([{ value: 'office', label_ar: 'المكتب', label_en: 'Office' }, { value: 'client', label_ar: 'العميل', label_en: 'Client' }])
      && payer.answer === null) || J(it);
  });
  await check('air import: the air list (agent_reply hidden until the extension is paid); bl_release has no telex question', async () => {
    const ta = await mkTx('jed', { mode: 'air' });
    const r = await acts('jed', ta);
    const bl = item(r, 'bl_release');
    return (J(r.items.map(x => x.code)) === J(['bl_release', 'do_invoice', 'port_invoice', 'discharge_invoice', 'extension_invoice', 'send_bundle'])
      && bl.label_ar === 'البوليصة الجوية' && J(bl.questions.map(x => x.key)) === J(['arrived'])) || J(r.items.map(x => x.code));
  });
  await check('land import and sea export: nothing seeded (items = [])', async () => {
    const r1 = await acts('jed', await mkTx('jed', { mode: 'land' }));
    const r2 = await acts('jed', await mkTx('jed', { operation: 'export' }));
    return (r1.items.length === 0 && r2.items.length === 0 && r1.steps.length === 7) || J([r1.items, r2.items]);
  });
  await check('a Ro-Ro sea import: no empty_proof (container only)', async () => {
    const r = await acts('jed', await mkTx('jed', { cargo_unit_type: 'roro', chassis_no: 'CHS' + (blSeq + 100) }));
    return (!item(r, 'empty_proof') && r.items.length === 7) || J(r.items.map(x => x.code));
  });
  await check('a more specific hidden row hides the code for that kind; deactivated, the generic row is back', async () => {
    const h = (await as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, transaction_type, label_ar, questions, hidden)
                                  VALUES ($1, 'do_bl_link', 'o_new', 'import', 'sea', 'normal', 'مخفي', '[]', true) RETURNING id`, [A]))[0].id;
    const r1 = await acts('jed', t);
    await as('admin', `UPDATE public.tx_stage_actions SET is_active = false WHERE id = $1`, [h]);
    const r2 = await acts('jed', t);
    return (!item(r1, 'do_bl_link') && item(r2, 'do_bl_link')) || J([r1.items.map(x => x.code), r2.items.map(x => x.code)]);
  });
  await check('a step the transaction does not have (custom stage set without o_empty): its items are not shown', async () => {
    const set = (await one(`INSERT INTO public.tx_stage_sets (org_id, name_ar, operation, mode, cargo_unit_type) VALUES ($1, 'بحري بلا فارغ', 'import', 'sea', 'container') RETURNING id`, [A])).id;
    await q(`INSERT INTO public.tx_stage_steps (org_id, set_id, code, label_ar, sort_order, internal_codes)
             SELECT $1, $2, d.code, d.label_ar, d.sort_order, d.internal_codes FROM app.default_stage_steps() d WHERE d.code <> 'o_empty'`, [A, set]);
    const r = await acts('jed', t);
    await q(`UPDATE public.tx_stage_sets SET is_active = false WHERE id = $1`, [set]);
    return (!item(r, 'empty_proof') && r.steps.length === 6 && item(r, 'send_bundle')) || J(r.items.map(x => x.code));
  });
  await check('late: red_after_days 3 counted in Riyadh calendar days — day N-1 open (days_open 2), day N late (3); steps not reached stay todo', async () => {
    const t2 = await mkTx('jed');
    await backdate(t2, 'new', '2026-12-01T20:30:00Z');            // 23:30 Riyadh on 1 Dec
    const a = await actsAt(t2, '2026-12-03T20:59:00Z');            // 23:59 Riyadh on 3 Dec → 2 days
    const b = await actsAt(t2, '2026-12-03T21:10:00Z');            // 00:10 Riyadh on 4 Dec → 3 days (only ~48h later)
    const ia = item(a, 'bl_release'), ib = item(b, 'bl_release');
    return (ia.status === 'open' && ia.days_open === 2 && ib.status === 'late' && ib.days_open === 3 && b.today === '2026-12-04'
      && item(b, 'port_invoice').status === 'todo') || J({ a: [ia.status, ia.days_open], b: [ib.status, ib.days_open, b.today] });
  });
  await check('late via tx_actions (step reached 3 days ago); an item with red_after_days NULL stays open', async () => {
    const t3 = await mkTx('jed');
    await evSql(`UPDATE public.transaction_events SET created_at = now() - interval '3 days' WHERE transaction_id = $1`, [t3]);
    const id = await actionId(t3, 'do_bl_link');
    await q(`UPDATE public.tx_stage_actions SET red_after_days = NULL WHERE id = $1`, [id]);
    const r = await acts('jed', t3);
    await q(`UPDATE public.tx_stage_actions SET red_after_days = 3 WHERE id = $1`, [id]);
    return (item(r, 'bl_release').status === 'late' && item(r, 'do_invoice').status === 'late' && item(r, 'do_bl_link').status === 'open') || J(r.items.map(x => x.code + ':' + x.status));
  });
  await check('earlier steps keep their own reached day: o_new items still late after moving to o_active today; o_active items open', async () => {
    const t4 = await mkTx('jed');
    await backdate(t4, 'new', new Date(Date.now() - 5 * 86400000).toISOString());
    await moveTo(t4, 'customs_declaration');
    const r = await acts('jed', t4);
    return (item(r, 'bl_release').status === 'late' && item(r, 'bl_release').step_state === 'done' && item(r, 'port_invoice').status === 'open'
      && item(r, 'port_invoice').days_open === 0) || J(r.items.map(x => x.code + ':' + x.status));
  });
  await check('archive (imported) transaction: incomplete reached items are «archive» even when old, never late; future steps todo; is_archive true', async () => {
    const ta = await mkTx(null, { import_run_id: await importRun(A), legacy_ref: 'L-ARCH' });
    await evSql(`UPDATE public.transaction_events SET created_at = now() - interval '30 days' WHERE transaction_id = $1`, [ta]);
    const r = await acts('jed', ta);
    return (r.is_archive === true && r.items.filter(x => x.step_code === 'o_new').every(x => x.status === 'archive' && x.days_open === null)
      && item(r, 'send_bundle').status === 'todo') || J(r.items.map(x => x.code + ':' + x.status));
  });
  await check('a proof document completes the item (done_by document, proof_document_id), also on an archive transaction; voided or reclassified away does not', async () => {
    const ta = await mkTx(null, { import_run_id: await importRun(A), legacy_ref: 'L-PROOF' });
    await mkDoc(ta, 'delivery_order', { voided: true });
    await mkDoc(ta, 'delivery_order', { classification: 'other' });
    const r0 = await acts('jed', ta);
    const d = await mkDoc(ta, 'delivery_order');
    const r1 = await acts('jed', ta);
    const it = item(r1, 'do_invoice');
    return (item(r0, 'do_invoice').status === 'archive' && it.status === 'done' && it.done_by === 'document' && it.proof_document_id === d) || J({ r0: item(r0, 'do_invoice'), it });
  });
  await check('empty_proof: an empty_return_receipt document completes it before its step is reached', async () => {
    const t5 = await mkTx('jed');
    await mkDoc(t5, 'empty_return_receipt');
    const it = item(await acts('jed', t5), 'empty_proof');
    return (it.status === 'done' && it.done_by === 'document' && it.step_state === 'todo') || J(it);
  });
}

/* ------------------------------------------------------------------ 5. answering */
async function secAnswer() {
  section('5. answer_tx_action');
  const t = await mkTx('jed');
  await check('requested = yes → paid shown, still open; returns the tx_actions shape + item + cleared', async () => {
    const r = await answer('jed', t, 'do_invoice', 'requested', 'yes');
    const it = r.item;
    return (r.transaction_id === t && Array.isArray(r.items) && r.cleared === 0 && it.code === 'do_invoice' && it.status === 'open'
      && J(it.questions.map(x => x.key + ':' + x.visible)) === J(['requested:true', 'paid:true', 'payer:false'])
      && qOf(it, 'requested').answer.value === 'yes' && qOf(it, 'requested').answer.label_ar === 'نعم' && qOf(it, 'requested').answer.by_name === 'jed'
      && qOf(it, 'requested').answer.by === U.jed && qOf(it, 'requested').answer.source === 'staff') || J(r.item);
  });
  await check('paid = yes, payer = office → done (done_by answers); the payer label «المكتب»', async () => {
    await answer('jed', t, 'do_invoice', 'paid', 'yes');
    const r = await answer('opsm', t, 'do_invoice', 'payer', 'office');
    const p = qOf(r.item, 'payer').answer;
    return (r.item.status === 'done' && r.item.done_by === 'answers' && p.value === 'office' && p.label_ar === 'المكتب' && p.by_name === 'opsm') || J(r.item);
  });
  await check('changing an answer in place: payer office → client (one row), audited as UPDATE', async () => {
    const r = await answer('jed', t, 'do_invoice', 'payer', 'client');
    const n = (await one(`SELECT count(*)::int n FROM public.tx_action_answers WHERE transaction_id = $1 AND question_key = 'payer'`, [t])).n;
    const au = await q(`SELECT action, old_data ->> 'value' o, new_data ->> 'value' v, actor FROM public.audit_log WHERE table_name = 'tx_action_answers'
                         AND new_data ->> 'transaction_id' = $1 AND new_data ->> 'question_key' = 'payer' ORDER BY id`, [t]);
    return (qOf(r.item, 'payer').answer.value === 'client' && n === 1 && au.length === 2 && au[0].action === 'INSERT' && au[1].action === 'UPDATE'
      && au[1].o === 'office' && au[1].v === 'client' && au[1].actor === U.jed) || J({ n, au });
  });
  await check('clearing requested clears paid and payer (cascade, cleared = 3), the item is open again; DELETE rows in the audit', async () => {
    const r = await answer('jed', t, 'do_invoice', 'requested', null);
    const left = (await one(`SELECT count(*)::int n FROM public.tx_action_answers WHERE transaction_id = $1`, [t])).n;
    const del = (await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'tx_action_answers' AND action = 'DELETE' AND old_data ->> 'transaction_id' = $1`, [t])).n;
    return (r.cleared === 3 && left === 0 && r.item.status === 'open' && del === 3) || J({ c: r.cleared, left, del });
  });
  await check('changing requested yes → no hides and clears paid / payer (open: «no» is not done)', async () => {
    await answer('jed', t, 'do_invoice', 'requested', 'yes');
    await answer('jed', t, 'do_invoice', 'paid', 'yes');
    const r = await answer('jed', t, 'do_invoice', 'requested', 'no');
    return (r.cleared === 1 && r.item.status === 'open' && !qOf(r.item, 'paid').visible && qOf(r.item, 'paid').answer === null) || J(r.item);
  });
  await check('a «stop» answer closes the item: extension exists = no → done (done_by stop)', async () => {
    const r = await answer('jed', t, 'extension_invoice', 'exists', 'no');
    return (r.item.status === 'done' && r.item.done_by === 'stop' && !qOf(r.item, 'paid').visible) || J(r.item);
  });
  await check('depends_on: agent_reply appears once the extension is paid, is answerable, and goes (answers cleared) when paid is cleared', async () => {
    await answer('jed', t, 'extension_invoice', 'exists', 'yes');
    const r0 = await acts('jed', t);
    const r1 = await answer('jed', t, 'extension_invoice', 'paid', 'yes');
    const r2 = await answer('jed', t, 'agent_reply', 'arrived', 'yes');
    const r3 = await answer('jed', t, 'extension_invoice', 'paid', null);
    const left = (await one(`SELECT count(*)::int n FROM public.tx_action_answers x JOIN public.tx_stage_actions a ON a.id = x.action_id
                              WHERE x.transaction_id = $1 AND a.code = 'agent_reply'`, [t])).n;
    return (!item(r0, 'agent_reply') && item(r1, 'agent_reply') && r2.item.status === 'done' && !item(r3, 'agent_reply') && r3.cleared >= 2 && left === 0)
      || J({ r1: !!item(r1, 'agent_reply'), r2: r2.item && r2.item.status, r3: !!item(r3, 'agent_reply'), c: r3.cleared, left });
  });
  await check('an item hidden by depends_on cannot be answered (MRS_INVALID action)', async () =>
    (await code(() => answer('jed', t, 'agent_reply', 'arrived', 'yes'))) === 'MRS_INVALID action' || 'answered');
  await check('items of a step not reached yet can be answered (send_bundle merged = yes; the step stays todo, item todo until complete)', async () => {
    const r = await answer('jed', t, 'send_bundle', 'merged', 'yes');
    return (r.item.status === 'todo' && qOf(r.item, 'merged').answer.value === 'yes') || J(r.item);
  });
  await check('invalid: value outside the kind (MRS_INVALID value), unknown question, hidden question (MRS_INVALID question), case/space tolerated', async () => {
    const t2 = await mkTx('jed');
    const a = await code(() => answer('jed', t2, 'do_invoice', 'requested', 'maybe'));
    const b = await code(() => answer('jed', t2, 'do_invoice', 'nope', 'yes'));
    const c = await code(() => answer('jed', t2, 'do_invoice', 'payer', 'office'));
    const d = await code(() => answer('jed', t2, 'do_invoice', 'requested', 'office'));
    const e = await answer('jed', t2, 'do_invoice', 'requested', ' YES ');
    return (a === 'MRS_INVALID value' && b === 'MRS_INVALID question' && c === 'MRS_INVALID question' && d === 'MRS_INVALID value'
      && qOf(e.item, 'requested').answer.value === 'yes') || J({ a, b, c, d });
  });
  await check('invalid action: an item of another kind (the air row on a sea transaction), of another org, unknown id', async () => {
    const t2 = await mkTx('jed');
    const air = (await one(`SELECT id FROM public.tx_stage_actions WHERE org_id = $1 AND code = 'bl_release' AND mode = 'air'`, [A])).id;
    const other = (await one(`SELECT id FROM public.tx_stage_actions WHERE org_id = $1 AND code = 'bl_release' AND mode = 'sea'`, [B])).id;
    const r = [await code(() => answer('jed', t2, null, 'arrived', 'yes', { actionId: air })),
      await code(() => answer('jed', t2, null, 'arrived', 'yes', { actionId: other })),
      await code(() => answer('jed', t2, null, 'arrived', 'yes', { actionId: 'deca9999-0000-4000-8000-000000000001' }))];
    return r.every(x => x === 'MRS_INVALID action') || J(r);
  });
  await check('receipts: a document of the transaction is kept with the answer; another transaction\'s, a voided one, or on an item without receipts → MRS_INVALID document', async () => {
    const t2 = await mkTx('jed'), t3 = await mkTx('jed');
    const mine = await mkDoc(t2, 'operator_invoice'), theirs = await mkDoc(t3, 'operator_invoice'), voided = await mkDoc(t2, 'operator_invoice', { voided: true });
    const bad1 = await code(() => answer('jed', t2, 'do_invoice', 'requested', 'yes', { doc: theirs }));
    const bad2 = await code(() => answer('jed', t2, 'do_invoice', 'requested', 'yes', { doc: voided }));
    const bad3 = await code(() => answer('jed', t2, 'bl_release', 'arrived', 'yes', { doc: mine }));
    const r = await answer('jed', t2, 'do_invoice', 'requested', 'yes', { doc: mine, note: 'إيصال' });
    const r2 = await answer('jed', t2, 'do_invoice', 'requested', 'yes');      // re-answer without a document keeps it
    const a = qOf(r2.item, 'requested').answer;
    return (bad1 === 'MRS_INVALID document' && bad2 === 'MRS_INVALID document' && bad3 === 'MRS_INVALID document'
      && qOf(r.item, 'requested').answer.document_id === mine && a.document_id === mine && a.note === 'إيصال') || J({ bad1, bad2, bad3, a });
  });
  await check('a note over 500 characters → MRS_TOO_LONG note', async () =>
    (await code(() => answer('jed', t, 'bl_release', 'arrived', 'yes', { note: 'x'.repeat(501) }))) === 'MRS_TOO_LONG note' || 'accepted');
  await check('idempotent replay: the same key and payload replays (replayed: true, one write); the same key with another payload → MRS_IDEMPOTENCY_CONFLICT', async () => {
    const t2 = await mkTx('jed');
    const k = newKey();
    const r1 = await answer('jed', t2, 'bl_release', 'arrived', 'yes', { key: k });
    const r2 = await answer('jed', t2, 'bl_release', 'arrived', 'yes', { key: k });
    const n = (await one(`SELECT count(*)::int n FROM public.audit_log WHERE table_name = 'tx_action_answers' AND new_data ->> 'transaction_id' = $1`, [t2])).n;
    const c = await code(() => answer('jed', t2, 'bl_release', 'arrived', 'no', { key: k }));
    return (!r1.replayed && r2.replayed === true && J(r2.item) === J(r1.item) && n === 1 && c === 'MRS_IDEMPOTENCY_CONFLICT idempotency_key') || J({ r2: r2.replayed, n, c });
  });
  await check('cancelled transaction: read-only (answer → MRS_FORBIDDEN cancelled), can_answer false, never late', async () => {
    const t2 = await mkTx('jed');
    const id = await actionId(t2, 'bl_release');
    await evSql(`UPDATE public.transaction_events SET created_at = now() - interval '10 days' WHERE transaction_id = $1`, [t2]);
    await rpc('admin', `SELECT public.cancel_transaction($1, 'اختبار الإلغاء') r`, [t2]);
    const c = await code(() => answer('jed', t2, null, 'arrived', 'yes', { actionId: id }));
    const r = await acts('jed', t2);
    return (c === 'MRS_FORBIDDEN cancelled' && r.cancelled === true && r.can_answer === false && !r.items.some(x => x.status === 'late')) || J({ c, r: r.items.map(x => x.status) });
  });
}

/* ------------------------------------------------------------------ 6. access */
async function secAccess() {
  section('6. roles, direct DML, settings, audit, archive guard');
  const t = await mkTx('jed');
  await answer('jed', t, 'bl_release', 'arrived', 'yes');
  await check('the accountant (staff, not an operations writer) reads (can_answer false) and is refused the answer (MRS_FORBIDDEN role)', async () => {
    const r = await acts('acc', t);
    const c = await code(() => answer('acc', t, 'bl_release', 'type', 'telex'));
    return (r.can_answer === false && r.items.length === 8 && c === 'MRS_FORBIDDEN role') || J({ ca: r.can_answer, c });
  });
  await check('the client portal user and another org\'s admin: MRS_NOT_FOUND transaction (read and answer)', async () => {
    const r = [await code(() => acts('portal', t)), await code(() => acts('staffB', t)),
      await code(() => answer('portal', t, 'bl_release', 'type', 'telex')), await code(() => answer('staffB', t, 'bl_release', 'type', 'telex'))];
    return r.every(x => x === 'MRS_NOT_FOUND transaction') || J(r);
  });
  await check('anon cannot execute either RPC; authenticated can (no anon grant)', async () => {
    const r = await one(`SELECT has_function_privilege('anon', 'public.tx_actions(uuid)', 'EXECUTE') a1,
                                has_function_privilege('anon', 'public.answer_tx_action(uuid, uuid, text, text, uuid, text, uuid)', 'EXECUTE') a2,
                                has_function_privilege('authenticated', 'public.tx_actions(uuid)', 'EXECUTE') u1,
                                has_function_privilege('authenticated', 'public.answer_tx_action(uuid, uuid, text, text, uuid, text, uuid)', 'EXECUTE') u2`);
    const c = await code(() => as('anon', `SELECT public.tx_actions($1)`, [t]));
    return (!r.a1 && !r.a2 && r.u1 && r.u2 && c === 'perm') || J({ r, c });
  });
  await check('no session: MRS_AUTH_REQUIRED', async () =>
    (await code(() => q(`SELECT public.tx_actions($1)`, [t]))) === 'MRS_AUTH_REQUIRED' || 'no auth check');
  await check('answers: direct INSERT / UPDATE / DELETE refused for staff (permission denied); SELECT by RLS (staff of A see it, B sees nothing, the portal nothing)', async () => {
    const id = await actionId(t, 'bl_release');
    const ins = await code(() => as('opsm', `INSERT INTO public.tx_action_answers (org_id, transaction_id, action_id, question_key, value, answered_by) VALUES ($1, $2, $3, 'type', 'telex', $4)`, [A, t, id, U.opsm]));
    const upd = await code(() => as('admin', `UPDATE public.tx_action_answers SET value = 'no' WHERE transaction_id = $1`, [t]));
    const del = await code(() => as('admin', `DELETE FROM public.tx_action_answers WHERE transaction_id = $1`, [t]));
    const a = (await as('jed', `SELECT count(*)::int n FROM public.tx_action_answers WHERE transaction_id = $1`, [t]))[0].n;
    const b = (await as('staffB', `SELECT count(*)::int n FROM public.tx_action_answers`))[0].n;
    const p = await code(() => as('portal', `SELECT count(*) FROM public.tx_action_answers`));
    const pn = p === 'ok' ? (await as('portal', `SELECT count(*)::int n FROM public.tx_action_answers`))[0].n : -1;
    return (ins === 'perm' && upd === 'perm' && del === 'perm' && a === 1 && b === 0 && pn === 0) || J({ ins, upd, del, a, b, p, pn });
  });
  await check('anon: no privilege on either table', async () => {
    const r = [await code(() => as('anon', `SELECT 1 FROM public.tx_stage_actions LIMIT 1`)), await code(() => as('anon', `SELECT 1 FROM public.tx_action_answers LIMIT 1`))];
    return r.every(x => x === 'perm') || J(r);
  });
  await check('item settings: staff read their org only; clearance staff cannot insert / update (RLS), the admin can; no DELETE for anyone', async () => {
    const seen = (await as('jed', `SELECT count(DISTINCT org_id)::int o, count(*)::int n FROM public.tx_stage_actions`))[0];
    const ins = await code(() => as('jed', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, label_ar, questions)
                                            VALUES ($1, 'my_item', 'o_new', 'بند', '[{"key":"done","label_ar":"تم؟","kind":"yes_no","done":["yes"]}]')`, [A]));
    const upd = await as('jed', `UPDATE public.tx_stage_actions SET label_ar = 'x' WHERE org_id = $1 RETURNING id`, [A]);
    const ok = await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, label_ar, questions)
                                           VALUES ($1, 'my_item', 'o_opdone', 'بند المكتب', '[{"key":"done","label_ar":"تم؟","kind":"yes_no","done":["yes"]}]')`, [A]));
    const del = await code(() => as('admin', `DELETE FROM public.tx_stage_actions WHERE code = 'my_item'`));
    const other = await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, label_ar, questions)
                                              VALUES ($1, 'x_item', 'o_new', 'x', '[{"key":"a","label_ar":"a","kind":"yes_no","done":["yes"]}]')`, [B]));
    const r = await acts('jed', t);
    return (seen.o === 1 && seen.n >= 16 && ins === 'rls' && upd.length === 0 && ok === 'ok' && del === 'perm' && other === 'rls'
      && item(r, 'my_item') && item(r, 'my_item').step_code === 'o_opdone' && item(r, 'my_item').created_by === undefined) || J({ seen, ins, upd: upd.length, ok, del, other });
  });
  await check('item settings: invalid questions / depends_on refused (MRS_INVALID questions | depends_on); code is immutable', async () => {
    const ins = (qs, dep) => code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, label_ar, questions, depends_on, operation)
                                                      VALUES ($1, 'bad_item', 'o_new', 'بند', $2::jsonb, $3::jsonb, 'zz')`, [A, J(qs), dep === undefined ? null : J(dep)]));
    const okq = { key: 'a', label_ar: 'أ', kind: 'yes_no', done: ['yes'] };
    const r = [
      await ins([]),                                                                   // empty on a shown row
      await ins([Object.assign({}, okq, { kind: 'maybe' })]),                          // unknown kind
      await ins([Object.assign({}, okq, { done: ['office'] })]),                       // done value outside the kind
      await ins([Object.assign({}, okq, { stop: ['yes'] })]),                          // stop also in done
      await ins([okq, Object.assign({}, okq, { key: 'b', after: 'c', show_if: 'yes' })]),   // after: not an earlier key
      await ins([okq, Object.assign({}, okq, { key: 'b', after: 'a' })]),              // after without show_if
      await ins([okq, Object.assign({}, okq, { key: 'b', after: 'a', show_if: 'office' })]),  // show_if outside the earlier kind
      await ins([okq, okq]),                                                           // duplicate key
      await ins([okq, Object.assign({}, okq, { key: 'b' }), Object.assign({}, okq, { key: 'c' }), Object.assign({}, okq, { key: 'd' }), Object.assign({}, okq, { key: 'e' })]),  // > 4
      await ins([Object.assign({}, okq, { extra: 1 })]),                               // unknown property
      await ins([okq], { action: 'bad_item', question: 'a', value: 'yes' }),           // depends on itself
      await ins([okq], { action: 'x_item', question: 'a', value: 'maybe' })            // value of no kind
    ];
    const want = Array(10).fill('MRS_INVALID questions').concat(['MRS_INVALID depends_on', 'MRS_INVALID depends_on']);
    const imm = await code(() => as('admin', `UPDATE public.tx_stage_actions SET code = 'renamed' WHERE org_id = $1 AND code = 'my_item'`, [A]));
    const recv = await as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, label_ar, questions, allows_receipt, operation)
                                    VALUES ($1, 'rc_item', 'o_new', ' بند ', $2::jsonb, true, ' ZZ ') RETURNING receipt_kind, operation, label_ar`, [A, J([okq])]);
    return (J(r) === J(want) && imm === 'MRS_IMMUTABLE code' && recv[0].receipt_kind === 'other' && recv[0].operation === 'zz' && recv[0].label_ar === 'بند') || J({ r, imm, recv });
  });
  await check('item settings: two active rows for the same code and kind → unique violation', async () =>
    (await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, label_ar, questions)
                                   VALUES ($1, 'bl_release', 'o_new', 'import', 'sea', 'نسخة', '[{"key":"a","label_ar":"a","kind":"yes_no","done":["yes"]}]')`, [A])))
      === 'uniq:tx_stage_actions_kind_uidx' || 'no unique');
  await check('audit: item settings changes are in audit_log (INSERT by the admin, actor stamped, created_by stamped)', async () => {
    const r = await q(`SELECT a.action, a.actor, a.new_data ->> 'created_by' c FROM public.audit_log a WHERE a.table_name = 'tx_stage_actions' AND a.new_data ->> 'code' = 'my_item'`);
    return (r.length >= 1 && r[0].action === 'INSERT' && r[0].actor === U.admin && r[0].c === U.admin) || J(r);
  });
  await check('is_archive guard: an API caller cannot set it on insert or change it on update; the server keeps an imported row archive', async () => {
    const t2 = await mkTx('jed', { is_archive: true });
    const a = (await one(`SELECT is_archive v FROM public.transactions WHERE id = $1`, [t2])).v;
    await as('opsm', `UPDATE public.transactions SET is_archive = true WHERE id = $1`, [t2]);
    const b = (await one(`SELECT is_archive v FROM public.transactions WHERE id = $1`, [t2])).v;
    const t3 = await mkTx(null, { import_run_id: await importRun(A), legacy_ref: 'L-G' });
    await q(`UPDATE public.transactions SET is_archive = false WHERE id = $1`, [t3]);
    const c = (await one(`SELECT is_archive v FROM public.transactions WHERE id = $1`, [t3])).v;
    await q(`UPDATE public.transactions SET is_archive = true WHERE id = $1`, [t2]);           // the server (owner) may set it
    const d = (await one(`SELECT is_archive v FROM public.transactions WHERE id = $1`, [t2])).v;
    await as('opsm', `UPDATE public.transactions SET is_archive = false WHERE id = $1`, [t2]);
    const e = (await one(`SELECT is_archive v FROM public.transactions WHERE id = $1`, [t2])).v;
    return (a === false && b === false && c === true && d === true && e === true) || J({ a, b, c, d, e });
  });
  await check('conversion: tx_stage_actions kept, tx_action_answers deleted (before the transactions); every public table still classified', async () => {
    const k = (await one(`SELECT app.convert_keep_tables() k`)).k, d = (await one(`SELECT app.convert_delete_tables() t`)).t;
    return (k.includes('public.tx_stage_actions') && !d.includes('public.tx_stage_actions') && d.includes('public.tx_action_answers')
      && d.indexOf('public.tx_action_answers') < d.indexOf('public.transactions') && !k.includes('public.tx_action_answers')) || J({ k: k.length, d: d.length });
  });
  await check('helpers are not executable by anon / authenticated (answer kinds: authenticated only)', async () => {
    const fns = ['app.tx_action_questions_ok(jsonb, boolean)', 'app.tx_action_depends_ok(jsonb, text)', 'app.tg_tx_stage_actions_before()',
      'app.tg_transactions_archive_guard()', 'app.tx_actions_for(uuid)', 'app.tx_action_steps(uuid)', 'app.tx_action_eval(uuid, timestamptz)',
      'app.tx_actions_json(uuid, timestamptz)', 'app.tx_action_prune(uuid)', 'app.seed_tx_stage_actions(uuid)', 'app.tg_org_seed_tx_actions()'];
    const bad = [];
    for (const f of fns) {
      const r = await one(`SELECT has_function_privilege('authenticated', $1, 'EXECUTE') a, has_function_privilege('anon', $1, 'EXECUTE') b`, [f]);
      if (r.a || r.b) bad.push(f);
    }
    const k = await one(`SELECT has_function_privilege('anon', 'app.tx_action_answer_kinds()', 'EXECUTE') b`);
    return (bad.length === 0 && !k.b) || J({ bad, k });
  });
  await check('every SECURITY DEFINER function of this file pins search_path', async () => {
    const r = await q(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname IN ('app','public') AND p.prosecdef AND (p.proname LIKE 'tx_action%' OR p.proname IN ('answer_tx_action','seed_tx_stage_actions','tg_org_seed_tx_actions','tg_tx_stage_actions_before'))
                          AND NOT coalesce(p.proconfig, '{}') @> ARRAY['search_path=""']`);
    return r.length === 0 || J(r);
  });
}

/* ------------------------------------------------------------------ 7. depends_on follows the applied row */
async function secDepends() {
  section('7. depends_on reads the applied row only; a referenced question key cannot be dropped');
  const has = (r, c) => !!item(r, c);
  await check('mode change sea → air: the sea extension answers no longer unlock agent_reply; back to sea they do again', async () => {
    const t = await mkTx('jed');
    await answer('jed', t, 'extension_invoice', 'exists', 'yes');
    const r0 = await answer('jed', t, 'extension_invoice', 'paid', 'yes');
    await q(`UPDATE public.transactions SET mode = 'air' WHERE id = $1`, [t]);
    const r1 = await acts('jed', t);
    const ex1 = item(r1, 'extension_invoice');
    const stop = await answer('jed', t, 'extension_invoice', 'exists', 'no');
    const r2 = await acts('jed', t);
    const refused = await code(() => answer('jed', t, 'agent_reply', 'arrived', 'yes'));
    await q(`UPDATE public.transactions SET mode = 'sea' WHERE id = $1`, [t]);
    const r3 = await acts('jed', t);
    return (has(r0, 'agent_reply') && ex1 && qOf(ex1, 'exists').answer === null && !qOf(ex1, 'paid').visible && !has(r1, 'agent_reply')
      && stop.item.done_by === 'stop' && !has(r2, 'agent_reply') && refused === 'MRS_INVALID action' && has(r3, 'agent_reply'))
      || J({ r0: has(r0, 'agent_reply'), r1: has(r1, 'agent_reply'), r2: has(r2, 'agent_reply'), refused, r3: has(r3, 'agent_reply') });
  });
  await check('a replaced row (old deactivated, new row same code): the old row\'s paid = yes no longer unlocks agent_reply', async () => {
    const t = await mkTx('jed');
    await answer('jed', t, 'extension_invoice', 'exists', 'yes');
    await answer('jed', t, 'extension_invoice', 'paid', 'yes');
    const old = await actionId(t, 'extension_invoice');
    const qs = (await one(`SELECT questions FROM public.tx_stage_actions WHERE id = $1`, [old])).questions;
    await as('admin', `UPDATE public.tx_stage_actions SET is_active = false WHERE id = $1`, [old]);
    const nw = (await as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, label_ar, questions, allows_receipt)
                                   VALUES ($1, 'extension_invoice', 'o_active', 'import', 'sea', 'فاتورة التمديد', $2, true) RETURNING id`, [A, J(qs)]))[0].id;
    try {
      const r1 = await acts('jed', t);
      const r2 = await answer('jed', t, 'extension_invoice', 'exists', 'yes');
      const r3 = await answer('jed', t, 'extension_invoice', 'paid', 'yes');
      return (!has(r1, 'agent_reply') && !has(r2, 'agent_reply') && has(r3, 'agent_reply') && r3.item.action_id === nw)
        || J({ r1: has(r1, 'agent_reply'), r2: has(r2, 'agent_reply'), r3: has(r3, 'agent_reply') });
    } finally {
      await q(`UPDATE public.tx_stage_actions SET is_active = false WHERE id = $1`, [nw]);
      await q(`UPDATE public.tx_stage_actions SET is_active = true WHERE id = $1`, [old]);
    }
  });
  await check('settings: dropping or renaming a question key that an active depends_on names → MRS_INVALID questions; a non-overlapping kind or a hidden row may', async () => {
    const id = (await one(`SELECT id FROM public.tx_stage_actions WHERE org_id = $1 AND code = 'extension_invoice' AND mode = 'sea' AND is_active`, [A])).id;
    const drop = await code(() => as('admin', `UPDATE public.tx_stage_actions SET questions = '[{"key": "exists", "label_ar": "x", "kind": "yes_no", "done": ["yes"]}]'::jsonb WHERE id = $1`, [id]));
    const land = await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, label_ar, questions)
                   VALUES ($1, 'extension_invoice', 'o_active', 'import', 'land', 'x', '[{"key": "q1", "label_ar": "x", "kind": "yes_no", "done": ["yes"]}]')`, [A]));
    const dep = await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, transaction_type, label_ar, questions)
                   VALUES ($1, 'extension_invoice', 'o_active', 'import', 'sea', 'urgent', 'x', '[{"key": "q1", "label_ar": "x", "kind": "yes_no", "done": ["yes"]}]')`, [A]));
    const hid = await code(() => as('admin', `INSERT INTO public.tx_stage_actions (org_id, code, step_code, operation, mode, transaction_type, label_ar, questions, hidden)
                   VALUES ($1, 'extension_invoice', 'o_active', 'import', 'sea', 'urgent', 'x', '[]', true)`, [A]));
    await q(`UPDATE public.tx_stage_actions SET is_active = false WHERE org_id = $1 AND code = 'extension_invoice' AND (mode = 'land' OR transaction_type = 'urgent')`, [A]);
    return (drop === 'MRS_INVALID questions' && land === 'ok' && dep === 'MRS_INVALID questions' && hid === 'ok') || J({ drop, land, dep, hid });
  });
}

/* ================================================================== main */
(async () => {
  console.log('Marsa — per-stage checklists «إجراءات» (phase 3) SQL tests (PGlite; local only)');
  await secFile();
  await secExisting();
  section('load shim + migrations + seed + fixtures');
  for (const k of Object.keys(runs)) delete runs[k];
  db = await freshDb();
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  await secSeeds();
  await secRead();
  await secAnswer();
  await secAccess();
  await secDepends();
  await check('no network call was attempted', () => fetchCalls === 0);
  await db.close();
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILURES:'); for (const f of fails) console.log('  - ' + f); console.log(`FAILED — ${nPass} passed, ${nFail} failed`); process.exit(1); }
  console.log(`OK — ${nPass} passed, 0 failed`);
})();
