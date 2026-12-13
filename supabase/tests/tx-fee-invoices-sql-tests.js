#!/usr/bin/env node
/*
  Marsa — the fee invoices of a transaction and their payments (new transaction flow, phase 5, spec §ج3-ج):
  migration 20261218000100_tx_fee_invoices.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; an existing database (types seeded for every org, service codes only when
  present) + re-run on itself; the document kind 'fee_invoice'; the type settings (admin only through RLS, no delete, a new
  org seeded); the checklist → row sync (requested / paid / payer / flip / clear / prune / archive / files / adoption of a
  reading / a row hidden by staff); save_tx_fee_invoice (roles, branches, orgs, stale version, duplicate invoice, AI usage
  rules, mismatch importer / bl / container, validation, idempotency); the statement list (totals, period, tones, filters,
  branch scope, hidden rows); record_fee_invoice_payment (finance writers, office → org_paid, client → client_direct, links
  the payment to the row and the answers, void then re-record, correction chain, idempotency); hide (refused while linked);
  RLS + privileges + audit + conversion + labels; log_report_export 'tx_fees'; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-fee-invoices-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261218000100_tx_fee_invoices.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-fee-invoices-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org "blue-sea"
const B = 'fee00000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'fee00000-0000-4000-8000-0000000000b1';
const CL_B = 'fee00000-0000-4000-8000-0000000000b3';
const SUP = 'fee20000-0000-4000-8000-000000000001';          // an issuer of A (port authority)
const SUP2 = 'fee20000-0000-4000-8000-000000000002';         // another issuer of A
const SUP_B = 'fee20000-0000-4000-8000-0000000000b1';        // an issuer of B
const U = {
  admin: 'feef0000-0000-4000-8000-000000000001', // admin of A (org-wide)
  jed: 'feef0000-0000-4000-8000-000000000002',      // clearance_staff of A, JED (operations writer, not finance)
  acc: 'feef0000-0000-4000-8000-000000000003',      // accountant of A (org-wide): finance writer, not an approver
  accJ: 'feef0000-0000-4000-8000-000000000004',     // accountant of A, JED only
  accD: 'feef0000-0000-4000-8000-000000000005',     // accountant of A, DMM only
  mgr: 'feef0000-0000-4000-8000-000000000006',      // accounts_manager of A (org-wide): finance approver
  sup: 'feef0000-0000-4000-8000-000000000007',      // supervisor of A (operations writer + finance reader)
  trJ: 'feef0000-0000-4000-8000-000000000008',      // transport_staff of A, JED (staff, not an operations writer)
  dmm: 'feef0000-0000-4000-8000-000000000009',      // clearance_staff of A, DMM only
  portal: 'feef0000-0000-4000-8000-00000000000a',   // client user of CLIENT_A
  staffB: 'feef0000-0000-4000-8000-00000000000b'    // admin of B
};

/* ------------------------------------------------------------------ helpers */
let db;
let roleLock = Promise.resolve();
async function asRole(who, fn) {
  const prev = roleLock;
  let release;
  roleLock = new Promise(r => { release = r; });
  await prev;
  try { return await asRoleNow(who, fn); } finally { release(); }
}
async function asRoleNow(who, fn) {
  if (who === 'anon') {
    await db.exec(`SET ROLE anon; SELECT set_config('request.jwt.claims', '{"role":"anon"}', false);`);
  } else if (who === 'service') {
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);`);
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
async function withDb(d, fn) { const saved = db; db = d; try { return await fn(); } finally { db = saved; } }
let keySeq = 0;
const newKey = () => 'feeaaaab-0000-4000-8000-' + String(++keySeq).padStart(12, '0');
let shaSeq = 0;
const sha = () => crypto.createHash('sha256').update('fee-doc-' + (++shaSeq)).digest('hex');
let refSeq = 0;
const sadadNo = () => String(8100000000 + (++refSeq));
const invNo = () => 'PRT-' + (5000 + (++refSeq));
const today = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);    // Riyadh calendar day
const dayShift = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

async function catalog() {
  const fns = await q(`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                              md5(p.prosrc) h, coalesce(p.proacl::text, '') acl, p.prosecdef d, coalesce(p.proconfig::text, '') c
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app','public') ORDER BY 1`);
  const tables = (await q(`SELECT n.nspname || '.' || c.relname || ':' || coalesce(c.relacl::text, '') t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                            WHERE n.nspname IN ('app','public') AND c.relkind IN ('r','v') ORDER BY 1`)).map(x => x.t);
  const idx = (await q(`SELECT indexname || ':' || md5(indexdef) x FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const trg = (await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('app','public') ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT tablename || '.' || policyname || ':' || md5(coalesce(qual, '') || coalesce(with_check, '')) x FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const con = (await q(`SELECT conrelid::regclass::text || '.' || conname || ':' || md5(pg_get_constraintdef(oid)) x FROM pg_constraint
                         WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).map(x => x.x);
  const cols = (await q(`SELECT table_name || '.' || column_name x FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar || ':' || client_visible x FROM public.status_labels ORDER BY 1`)).map(x => x.x);
  const rows = await q(`SELECT (SELECT count(*) FROM public.tx_fee_types) t, (SELECT md5(string_agg(id::text || code || coalesce(service_code, ''), ',' ORDER BY id)) FROM public.tx_fee_types) h`);
  return { fns, tables, idx, trg, pol, con, cols, labels, rows };
}

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@feeinv.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.jed}','jed'),('${U.acc}','acc'),('${U.accJ}','accj'),('${U.accD}','accd'),('${U.mgr}','mgr'),
      ('${U.sup}','sup'),('${U.trJ}','trj'),('${U.dmm}','dmm'),('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@feeinv.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'feeinv-org-b', 'مؤسسة ب', 'Fee org B', 'FEB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone) VALUES ('${CL_B}', '${B}', 'business', 'عميل ب', 'Client B Co', '0509990001');
  UPDATE public.clients SET fasah_importer_no = '7001234567' WHERE id = '${CLIENT_A}';
  INSERT INTO public.parties (id, org_id, kinds, name_ar) VALUES
    ('${SUP}', '${A}', ARRAY['supplier'], 'هيئة الموانئ التجريبية'),
    ('${SUP2}', '${A}', ARRAY['supplier'], 'وكيل ملاحي تجريبي'),
    ('${SUP_B}', '${B}', ARRAY['supplier'], 'جهة المؤسسة ب');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.acc}', '${A}', NULL, 'accountant'),
    ('${U.accJ}', '${A}', '${JED}', 'accountant'), ('${U.accD}', '${A}', '${DMM}', 'accountant'), ('${U.mgr}', '${A}', NULL, 'accounts_manager'),
    ('${U.sup}', '${A}', NULL, 'supervisor'), ('${U.trJ}', '${A}', '${JED}', 'transport_staff'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'),
    ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
let ctrSeq = 0;
const ctrNo = () => 'TSTU' + String(2000000 + (++ctrSeq)).slice(-7);
let blSeq = 0;
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, containers: 1, mode: 'sea' }, o || {});
  const bl = x.bl === undefined ? 'TESTBLFEE' + (++blSeq) : x.bl;
  const tx = (await q(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, container_count, bl_number, house_bl_number)
                       VALUES ($1, $2, $3, 'import', $4, $5, $6, $7) RETURNING id, ref`,
    [x.org, x.branch, x.client, x.mode, x.containers, bl, x.house || null]))[0];
  const ctrs = [];
  for (let i = 0; i < x.containers; i++) {
    const c = ctrNo(); ctrs.push(c);
    await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3)`, [x.org, tx.id, c]);
  }
  if (x.archive) await q(`UPDATE public.transactions SET is_archive = true WHERE id = $1`, [tx.id]);
  return { id: tx.id, ref: tx.ref, org: x.org, bl, ctrs };
}
let docSeq = 0;
async function mkDoc(tx, kind, o) {
  o = o || {};
  const id = 'feedddd0-0000-4000-8000-' + String(++docSeq).padStart(12, '0');
  const h = sha();
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, 'fee.pdf', 10, $7)`, [id, tx.org, tx.id, kind || 'fee_invoice', tx.org + '/' + tx.id + '/' + id + '/fee.pdf', h, U.jed]);
  if (o.voided) await q(`UPDATE public.documents SET voided_at = now(), void_reason = 'اختبار' WHERE id = $1`, [id]);
  if (o.classification) await q(`UPDATE public.documents SET classification = $2, classification_status = 'reclassified' WHERE id = $1`, [id, o.classification]);
  return { id, sha: h };
}
// the caller's own 'ok' reading of a file (owner SQL: the Edge Function binds the hash to its usage row)
async function mkUsage(o) {
  const x = Object.assign({ org: A, by: 'jed', sha: sha(), status: 'ok', purpose: 'doc_extract' }, o || {});
  return (await one(`INSERT INTO app.ai_usage (org_id, user_id, purpose, status, model, reserved_usd, cost_usd, input_tokens, output_tokens, settled_at, source_sha256)
                     VALUES ($1, $2, $3, $4, 'claude-opus-5-5', 0.2, 0.01, 10, 10, now(), $5) RETURNING id`, [x.org, U[x.by], x.purpose, x.status, x.sha])).id;
}
async function actionId(tx, c) { const r = await one(`SELECT id FROM app.tx_actions_for($1) WHERE code = $2`, [tx.id || tx, c]); return r && r.id; }
async function answer(who, tx, c, k, v, o) {
  o = o || {};
  const id = o.actionId || await actionId(tx, c);
  return rpc(who, `SELECT public.answer_tx_action($1, $2, $3, $4, $5, $6, $7) r`,
    [tx.id, id, k, v === undefined ? null : v, o.doc || null, o.note || null, o.key || newKey()]);
}
const save = (who, tx, payload, id, version, key) =>
  rpc(who, `SELECT public.save_tx_fee_invoice($1, $2, $3, $4, $5) r`, [tx.id, payload, id || null, version || null, key || null]);
const hide = (who, id, version, reason) => rpc(who, `SELECT public.hide_tx_fee_invoice($1, $2, $3) r`, [id, version, reason]);
const txFees = (who, tx) => rpc(who, `SELECT public.tx_fee_invoices($1) r`, [tx.id]);
const getFee = (who, id) => rpc(who, `SELECT public.get_tx_fee_invoice($1) r`, [id]);
const list = (who, f, org) => rpc(who, `SELECT public.list_tx_fee_invoices($1, $2) r`, [org || A, f || {}]);
const recPay = (who, id, p, key) => rpc(who, `SELECT public.record_fee_invoice_payment($1, $2, $3) r`, [id, p, key || null]);
const rowOf = async (tx, typeCode) => one(`SELECT f.* FROM public.tx_fee_invoices f JOIN public.tx_fee_types ft ON ft.id = f.fee_type_id
                                           WHERE f.transaction_id = $1 AND ($2::text IS NULL OR ft.code = $2) ORDER BY f.created_at DESC, f.id DESC LIMIT 1`, [tx.id, typeCode || null]);
const liveRows = (tx) => q(`SELECT * FROM public.tx_fee_invoices WHERE transaction_id = $1 AND hidden_at IS NULL ORDER BY created_at`, [tx.id]);
async function finDoc(o) {
  const x = Object.assign({ org: A, branch: JED, by: 'acc' }, o || {});
  const id = crypto.randomUUID();
  await q(`INSERT INTO public.finance_documents (id, org_id, branch_id, kind, storage_path, sha256, original_name, mime_type, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'payment_evidence', $4, $5, 'proof.pdf', 'application/pdf', 20000, $6)`, [id, x.org, x.branch, x.org + '/' + id + '/proof.pdf', sha(), U[x.by]]);
  return id;
}
const payBase = (o) => Object.assign({ movement_type: 'org_paid', service_code: 'port_charges', paid_amount: 250, paid_at: '2026-11-20',
  funding_source: 'org_account', method: 'sadad', paying_account: 'Test Bank 01', sadad_number: sadadNo(), beneficiary_party_id: SUP }, o || {});
// a paid (office) port invoice fed by the checklist, with its number and amount saved by the staff
async function paidPortFee(o) {
  o = o || {};
  const t = o.tx || await mkTx();
  await answer('jed', t, 'port_invoice', 'requested', 'yes');
  await answer('jed', t, 'port_invoice', 'paid', 'yes');
  await answer('jed', t, 'port_invoice', 'payer', o.payer || 'office');
  const r = await rowOf(t, 'port');
  const f = await save('jed', t, { invoice_no: o.inv || invNo(), payment_no: o.payment || null, amount: o.amount || 250, issuer_party_id: SUP }, r.id, r.version);
  return { t, f };
}

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on 20261216011100 + 20261217000100, schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, SECURITY DEFINER on the public RPCs', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261216011100'/.test(s) && /version = '20261217000100'/.test(s) && /VALUES \('20261218000100', 'tx_fee_invoices'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned && fns > 20
      && pub.length === 7 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('re-created functions name their source and mark the changed lines «FEE»; English comments only; no CHECK list of fee types', () => {
    const blocks = s.split('-- from ').slice(1);
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l));
    return (blocks.length === 7 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /FEE/.test(b)) && comments.length === 0
      && !/CHECK \(code IN/.test(s)) || J({ n: blocks.length, heads: blocks.map(b => b.slice(0, 50)), comments: comments.slice(0, 3) });
  });
  const LATER_PHASES = ['20261219000100_tx_transport.sql', '20261220000100_tx_archive_entry.sql', '20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nxt = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nxt < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nxt);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, 32000).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ================================================================== 2. an existing database + re-run */
async function secExisting() {
  section('2. an existing database (orgs, answers, documents); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    // an org whose service catalog lacks two of the seeded codes (deleted by owner SQL before the migration)
    await q(`INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment) VALUES ($1, 'feeinv-old', 'مؤسسة قديمة', 'Old org', 'FEO', 'staging')`, [B]);
    await q(`DELETE FROM public.org_service_items WHERE org_id = $1 AND code IN ('port_charges','agent_fines_extension')`, [B]);
    const answersBefore = await num(`SELECT count(*) n FROM public.tx_action_answers`);
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('every existing org gets the 5 types once; a service code is set only when the org has it', async () => {
      const a = await q(`SELECT code, service_code, action_code, red_after_days FROM public.tx_fee_types WHERE org_id = $1 ORDER BY sort_order`, [A]);
      const b = await q(`SELECT code, service_code FROM public.tx_fee_types WHERE org_id = $1 ORDER BY sort_order`, [B]);
      const bm = Object.fromEntries(b.map(x => [x.code, x.service_code]));
      return (J(a.map(x => x.code)) === J(['port', 'discharge', 'extension', 'delivery_order', 'other'])
        && J(a.map(x => x.action_code)) === J(['port_invoice', 'discharge_invoice', 'extension_invoice', 'do_invoice', null])
        && J(a.map(x => x.service_code)) === J(['port_charges', 'unloading_charges', 'agent_fines_extension', 'delivery_order', null])
        && a.every(x => x.red_after_days === 3) && b.length === 5 && bm.port === null && bm.extension === null && bm.discharge === 'unloading_charges'
        && answersBefore === 0) || J({ a, b });
    });
    await check('the document kind fee_invoice is accepted by documents (CHECK reads app.document_kinds) and labelled', async () => {
      const k = await one(`SELECT 'fee_invoice' = ANY (app.document_kinds()) a, 'operator_invoice' = ANY (app.document_kinds()) b, cardinality(app.document_kinds()) n`);
      const l = await one(`SELECT label_ar, label_en, client_visible FROM public.status_labels WHERE domain = 'document_kind' AND code = 'fee_invoice'`);
      return (k.a && k.b && k.n === 16 && l && /فاتورة سداد/.test(l.label_ar) && l.client_visible === false) || J({ k, l });
    });
    const before = await catalog();
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    const after = await catalog();
    await check('re-run on itself: identical catalog (functions + privileges, tables, indexes, triggers, policies, constraints, labels, the seeded types)', () => {
      const diff = Object.keys(before).filter(k => J(before[k]) !== J(after[k]));
      return diff.length === 0 || 'differs: ' + diff.join(', ');
    });
  });
  await d.close();
}

/* ================================================================== 3. settings */
async function secSettings() {
  section('3. the fee types (settings)');
  await check('staff read the types of their org only; the client / another org read none; anon has no access', async () => {
    const jed = (await as('jed', `SELECT count(*)::int n FROM public.tx_fee_types`))[0].n;
    const acc = (await as('acc', `SELECT count(*)::int n FROM public.tx_fee_types WHERE org_id = $1`, [A]))[0].n;
    const portal = (await as('portal', `SELECT count(*)::int n FROM public.tx_fee_types`))[0].n;
    const staffB = (await as('staffB', `SELECT count(*)::int n FROM public.tx_fee_types WHERE org_id = $1`, [A]))[0].n;
    const anon = await code(() => as('anon', `SELECT 1 FROM public.tx_fee_types`));
    return (jed === 5 && acc === 5 && portal === 0 && staffB === 0 && anon === 'perm') || J({ jed, acc, portal, staffB, anon });
  });
  await check('the org admin inserts / updates a type through RLS (normalised, audited); clearance staff / accountant refused; no DELETE', async () => {
    const ins = await as('admin', `INSERT INTO public.tx_fee_types (org_id, code, label_ar, label_en, sort_order, service_code, red_after_days)
                                   VALUES ($1, ' Storage ', 'فاتورة الأرضيات', 'Storage', 50, 'port_charges', 5) RETURNING id, code, created_by`, [A]);
    const id = ins[0].id;
    const up = await as('admin', `UPDATE public.tx_fee_types SET label_ar = 'فاتورة الأرضيات والتخزين', hidden = true WHERE id = $1 RETURNING label_ar, hidden`, [id]);
    const r1 = await code(() => as('jed', `INSERT INTO public.tx_fee_types (org_id, code, label_ar) VALUES ($1, 'x_jed', 'س')`, [A]));
    const r2 = await code(() => as('acc', `UPDATE public.tx_fee_types SET label_ar = 'س' WHERE id = $1 RETURNING id`, [id]));
    const r3 = await code(() => as('admin', `DELETE FROM public.tx_fee_types WHERE id = $1`, [id]));
    const r4 = await code(() => as('admin', `UPDATE public.tx_fee_types SET code = 'other_code' WHERE id = $1`, [id]));
    const au = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'tx_fee_types' AND row_id = $1`, [id]);
    await q(`UPDATE public.tx_fee_types SET is_active = false WHERE id = $1`, [id]);
    return (ins[0].code === 'storage' && ins[0].created_by === U.admin && up[0].hidden === true && r1 === 'rls' && (r2 === 'rls' || r2 === 'ok')
      && r3 === 'perm' && /MRS_IMMUTABLE|MRS_/.test(r4) && au >= 2) || J({ ins, up, r1, r2, r3, r4, au });
  });
  await check('an unknown service code / a bad code / red_after_days out of 0..60 are refused', async () => {
    const r1 = await code(() => as('admin', `INSERT INTO public.tx_fee_types (org_id, code, label_ar, service_code) VALUES ($1, 'bad_svc', 'س', 'no_such_service')`, [A]));
    const r2 = await code(() => as('admin', `INSERT INTO public.tx_fee_types (org_id, code, label_ar) VALUES ($1, 'Bad Code!', 'س')`, [A]));
    const r3 = await code(() => as('admin', `INSERT INTO public.tx_fee_types (org_id, code, label_ar, red_after_days) VALUES ($1, 'late_x', 'س', 61)`, [A]));
    const r4 = await code(() => as('admin', `INSERT INTO public.tx_fee_types (org_id, code, label_ar) VALUES ($1, 'port', 'مكرر')`, [A]));
    return (r1 === 'MRS_INVALID service_code' && /^chk:/.test(r2) && /^chk:/.test(r3) && r4 === 'uniq:tx_fee_types_code_uidx') || J({ r1, r2, r3, r4 });
  });
  await check('a new org is seeded once (trigger after the service items); the seed is a no-op on an org that has types', async () => {
    const id = 'fee00000-0000-4000-8000-0000000000c0';
    await q(`INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment) VALUES ($1, 'feeinv-org-c', 'مؤسسة ج', 'Fee org C', 'FEC', 'staging')`, [id]);
    const n = await num(`SELECT count(*) n FROM public.tx_fee_types WHERE org_id = $1`, [id]);
    const svc = await one(`SELECT service_code FROM public.tx_fee_types WHERE org_id = $1 AND code = 'port'`, [id]);
    const again = await one(`SELECT app.seed_tx_fee_types($1) n`, [id]);
    return (n === 5 && svc.service_code === 'port_charges' && again.n === 0) || J({ n, svc, again });
  });
}

/* ================================================================== 4. the checklist → the row */
async function secSync() {
  section('4. one entry, two places: the checklist answers keep the row in step');
  await check('requested = yes → one unpaid row of the mapped type, source checklist, linked to the item, issuer = the type\'s usual issuer', async () => {
    await q(`UPDATE public.tx_fee_types SET default_party_id = $2 WHERE org_id = $1 AND code = 'port'`, [A, SUP]);
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const rows = await liveRows(t);
    const r = rows[0];
    const ft = await one(`SELECT code FROM public.tx_fee_types WHERE id = $1`, [r && r.fee_type_id]);
    await q(`UPDATE public.tx_fee_types SET default_party_id = NULL WHERE org_id = $1 AND code = 'port'`, [A]);
    return (rows.length === 1 && ft.code === 'port' && r.status === 'unpaid' && r.payer === null && r.source === 'checklist'
      && r.action_id === await actionId(t, 'port_invoice') && r.issuer_party_id === SUP && r.created_by === U.jed && r.branch_id === JED) || J(rows);
  });
  await check('paid = yes, payer = office → paid by the office (paid_at = the answer day); flip to client → payer client; the same row, version moves', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    const mid = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const a = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'payer', 'client');
    const b = await rowOf(t, 'port');
    const n = (await liveRows(t)).length;
    return (mid.status === 'unpaid' && a.status === 'paid' && a.payer === 'office' && a.paid_at && b.id === a.id && b.payer === 'client'
      && b.status === 'paid' && b.version > a.version && n === 1) || J({ mid, a, b, n });
  });
  await check('paid → no: unpaid, payer cleared; clearing paid (and the payer pruned with it) → unpaid; the row stays', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'client');
    await answer('jed', t, 'port_invoice', 'paid', 'no');
    const a = await rowOf(t, 'port');
    const pruned = await num(`SELECT count(*) n FROM public.tx_action_answers WHERE transaction_id = $1 AND question_key = 'payer'`, [t.id]);
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    await answer('jed', t, 'port_invoice', 'paid', null);
    const b = await rowOf(t, 'port');
    return (a.status === 'unpaid' && a.payer === null && a.paid_at === null && pruned === 0 && b.status === 'unpaid' && b.payer === null
      && b.hidden_at === null) || J({ a, b, pruned });
  });
  await check('requested → no: a checklist-only row is hidden (checklist_cleared), answers pruned; yes again → the same row comes back', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    const r0 = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'requested', 'no');
    const a = await one(`SELECT hidden_at, hide_reason FROM public.tx_fee_invoices WHERE id = $1`, [r0.id]);
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const b = await one(`SELECT hidden_at, hide_reason, status FROM public.tx_fee_invoices WHERE id = $1`, [r0.id]);
    const n = await num(`SELECT count(*) n FROM public.tx_fee_invoices WHERE transaction_id = $1`, [t.id]);
    return (a.hidden_at !== null && a.hide_reason === 'checklist_cleared' && b.hidden_at === null && b.hide_reason === null && b.status === 'unpaid' && n === 1) || J({ a, b, n });
  });
  await check('cleared with data (an invoice number saved by staff) → the row is NOT hidden', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const r = await rowOf(t, 'port');
    await save('jed', t, { invoice_no: invNo() }, r.id, r.version);
    await answer('jed', t, 'port_invoice', 'requested', null);
    const a = await one(`SELECT hidden_at FROM public.tx_fee_invoices WHERE id = $1`, [r.id]);
    return a.hidden_at === null || J(a);
  });
  await check('extension: exists = yes → row of type extension; exists = no (stop) → hidden; discharge (requested only) → unpaid row', async () => {
    const t = await mkTx();
    await answer('jed', t, 'extension_invoice', 'exists', 'yes');
    const e = await rowOf(t, 'extension');
    await answer('jed', t, 'extension_invoice', 'exists', 'no');
    const e2 = await one(`SELECT hidden_at FROM public.tx_fee_invoices WHERE id = $1`, [e.id]);
    await answer('jed', t, 'discharge_invoice', 'requested', 'yes');
    const d = await rowOf(t, 'discharge');
    return (e && e.status === 'unpaid' && e2.hidden_at !== null && d && d.status === 'unpaid' && d.source === 'checklist') || J({ e, e2, d });
  });
  await check('archive transaction: paid = yes with no payer → undocumented (source archive); payer office → paid', async () => {
    const t = await mkTx({ archive: true });
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const a = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    const b = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const c = await rowOf(t, 'port');
    return (a.status === 'undocumented' && a.source === 'archive' && b.status === 'undocumented' && c.status === 'paid' && c.payer === 'office') || J({ a, b, c });
  });
  await check('an archive answer (source archive) without payer on a normal transaction → undocumented', async () => {
    const t = await mkTx();
    const act = await actionId(t, 'port_invoice');
    await q(`INSERT INTO public.tx_action_answers (org_id, transaction_id, action_id, question_key, value, source, answered_by) VALUES ($1, $2, $3, 'requested', 'yes', 'archive', $4)`, [A, t.id, act, U.admin]);
    await q(`INSERT INTO public.tx_action_answers (org_id, transaction_id, action_id, question_key, value, source, answered_by) VALUES ($1, $2, $3, 'paid', 'yes', 'archive', $4)`, [A, t.id, act, U.admin]);
    const r = await rowOf(t, 'port');
    return (r.status === 'undocumented' && r.source === 'archive') || J(r);
  });
  await check('files on the answers: an invoice-kind file becomes the invoice, the next file the receipt; a reclassified file follows its classification; a voided file is ignored', async () => {
    const t = await mkTx();
    const inv = await mkDoc(t, 'operator_invoice');
    const rc = await mkDoc(t, 'other');
    await answer('jed', t, 'port_invoice', 'requested', 'yes', { doc: inv.id });
    await answer('jed', t, 'port_invoice', 'paid', 'yes', { doc: rc.id });
    const a = await rowOf(t, 'port');
    const t2 = await mkTx();
    const cl = await mkDoc(t2, 'other', { classification: 'fee_invoice' });
    await answer('jed', t2, 'port_invoice', 'requested', 'yes', { doc: cl.id });
    const b = await rowOf(t2, 'port');
    const t3 = await mkTx();
    const v = await mkDoc(t3, 'fee_invoice');
    await answer('jed', t3, 'port_invoice', 'requested', 'yes', { doc: v.id });
    await q(`UPDATE public.documents SET voided_at = now(), void_reason = 'اختبار' WHERE id = $1`, [v.id]);
    await answer('jed', t3, 'port_invoice', 'paid', 'yes');
    const c = await rowOf(t3, 'port');
    return (a.document_id === inv.id && a.receipt_document_id === rc.id && b.document_id === cl.id && b.receipt_document_id === null
      && c.document_id === v.id) || J({ a, b, c });
  });
  await check('the reading came first: the checklist adopts the newest live row of the type with no item (no second row)', async () => {
    const t = await mkTx();
    const f = await save('jed', t, { fee_type_code: 'port', invoice_no: invNo(), amount: 99 });
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'client');
    const rows = await liveRows(t);
    return (rows.length === 1 && rows[0].id === f.id && rows[0].action_id === await actionId(t, 'port_invoice') && rows[0].source === 'manual'
      && rows[0].status === 'paid' && rows[0].payer === 'client') || J(rows);
  });
  await check('the checklist came first: requested = yes, then the reading saved as new → fills the item row (one row); paid / payer then make it paid with the amount', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const a = await rowOf(t, 'port');
    const doc = await mkDoc(t, 'fee_invoice');
    const u = await mkUsage({ sha: doc.sha });
    const f = await save('jed', t, { fee_type_code: 'port', document_id: doc.id, ai_usage_id: u, read_fields: { total: 410 }, invoice_no: invNo(), amount: 410, status: 'unpaid' });
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const rows = await liveRows(t);
    const l = await list('acc', { transaction_id: t.id });
    return (rows.length === 1 && f.id === a.id && rows[0].id === a.id && rows[0].source === 'reading' && rows[0].ai_usage_id === u
      && rows[0].action_id === a.action_id && rows[0].status === 'paid' && rows[0].payer === 'office' && Number(rows[0].amount) === 410
      && Number(l.totals.office_paid) === 410 && Number(l.totals.unpaid) === 0) || J({ rows, f: f.id, a: a.id, t: l.totals });
  });
  await check('merge keeps the checklist payment state: paid by the office first, then a new manual entry with status unpaid → still paid (one row)', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const f = await save('jed', t, { fee_type_code: 'port', invoice_no: invNo(), amount: 77, status: 'unpaid' });
    const rows = await liveRows(t);
    return (rows.length === 1 && f.status === 'paid' && f.payer === 'office' && f.source === 'checklist' && Number(f.amount) === 77) || J({ rows, f });
  });
  await check('cleared then answered again: paid row → requested no → hidden AND unpaid; yes again → the same row, unpaid (no stale «paid», can_record false)', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const a = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'requested', 'no');
    const h = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const b = await rowOf(t, 'port');
    const g = await getFee('acc', b.id);
    return (a.status === 'paid' && h.hidden_at && h.status === 'unpaid' && h.payer === null && h.paid_at === null && b.id === a.id
      && b.hidden_at === null && b.status === 'unpaid' && b.payer === null && g.can_record === false) || J({ a, h, b, g: g.can_record });
  });
  await check('a row with data answered «no» goes back to unpaid (it stays visible); a linked payment keeps it paid', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const r = await rowOf(t, 'port');
    await save('jed', t, { invoice_no: invNo(), amount: 55 }, r.id, r.version);
    await answer('jed', t, 'port_invoice', 'requested', 'no');
    const x = await rowOf(t, 'port');
    return (x.hidden_at === null && x.status === 'unpaid' && x.payer === null) || J(x);
  });
  await check('cleared, then the reading, then answered again: the reading row is adopted (the old row stays hidden; one live row)', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const a = await rowOf(t, 'port');
    await answer('jed', t, 'port_invoice', 'requested', 'no');
    const b = await save('jed', t, { fee_type_code: 'port', invoice_no: invNo(), amount: 31 });
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const rows = await liveRows(t);
    const old = await one(`SELECT hidden_at FROM public.tx_fee_invoices WHERE id = $1`, [a.id]);
    return (rows.length === 1 && rows[0].id === b.id && rows[0].action_id === a.action_id && old.hidden_at) || J({ rows, old });
  });
  await check('the receipt uploaded on the payer question with the item receipt kind (operator_invoice) is the receipt, not the invoice → green', async () => {
    const t = await mkTx();
    const rc = await mkDoc(t, 'operator_invoice');
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office', { doc: rc.id });
    const r = await rowOf(t, 'port');
    const g = await getFee('acc', r.id);
    return (r.document_id === null && r.receipt_document_id === rc.id && g.has_proof === true && g.tone === 'green') || J({ r, g: [g.has_proof, g.tone] });
  });
  await check('a row hidden by staff stays hidden: later answers never re-create it', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const r = await rowOf(t, 'port');
    await hide('jed', r.id, r.version, 'مكرر بالخطأ');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    const n = (await liveRows(t)).length, all = await num(`SELECT count(*) n FROM public.tx_fee_invoices WHERE transaction_id = $1`, [t.id]);
    return (n === 0 && all === 1) || J({ n, all });
  });
  await check('an item without a mapped type (bl_release) / a hidden type makes no row; editing the row never rewrites the answers', async () => {
    const t = await mkTx();
    await answer('jed', t, 'bl_release', 'type', 'telex');
    const n0 = (await liveRows(t)).length;
    await q(`UPDATE public.tx_fee_types SET hidden = true WHERE org_id = $1 AND code = 'delivery_order'`, [A]);
    await answer('jed', t, 'do_invoice', 'requested', 'yes');
    const n1 = (await liveRows(t)).length;
    await q(`UPDATE public.tx_fee_types SET hidden = false WHERE org_id = $1 AND code = 'delivery_order'`, [A]);
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    await answer('jed', t, 'port_invoice', 'paid', 'yes');
    await answer('jed', t, 'port_invoice', 'payer', 'office');
    const r = await rowOf(t, 'port');
    await save('jed', t, { payer: 'client' }, r.id, r.version);
    const ans = await one(`SELECT value FROM public.tx_action_answers WHERE transaction_id = $1 AND question_key = 'payer'`, [t.id]);
    return (n0 === 0 && n1 === 0 && ans.value === 'office' && (await rowOf(t, 'port')).payer === 'client') || J({ n0, n1, ans });
  });
  await check('the sync is audited (insert + updates in audit_log) and a disbursement_id-only update of an answer does not fire it', async () => {
    const t = await mkTx();
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const r = await rowOf(t, 'port');
    const au = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'tx_fee_invoices' AND row_id = $1`, [r.id]);
    await q(`UPDATE public.tx_action_answers SET disbursement_id = NULL WHERE transaction_id = $1`, [t.id]);
    const r2 = await rowOf(t, 'port');
    return (au >= 1 && r2.version === r.version) || J({ au, v: [r.version, r2.version] });
  });
}

/* ================================================================== 5. save_tx_fee_invoice */
async function secSave() {
  section('5. save_tx_fee_invoice: roles, validation, duplicates, AI usage, mismatch, idempotency');
  const t = await mkTx({ house: 'hbl-777 1' });
  await check('an operations writer saves a manual row → the contract shape (fee_type, tone, mismatch, has_proof, can_record false for ops)', async () => {
    const f = await save('jed', t, { fee_type_code: 'port', issuer_party_id: SUP, invoice_no: ' inv-٤٥٦ ', payment_no: '٩٩ 001 22', amount: '1,150.50',
      vat_amount: 150.07, invoice_date: '2026-11-30', due_date: dayShift(today(), 5), note: '  ملاحظة  ' });
    const keys = ['id', 'transaction_id', 'tx_ref', 'branch_id', 'client_id', 'client_name', 'is_archive', 'tx_cancelled', 'fee_type', 'issuer_party_id', 'issuer_name',
      'invoice_no', 'payment_no', 'amount', 'vat_amount', 'invoice_date', 'due_date', 'date', 'importer_no_read', 'bl_read', 'containers_read', 'document_id',
      'status', 'payer', 'paid_at', 'receipt_document_id', 'has_proof', 'disbursement', 'linked_at', 'mismatch', 'tone', 'source', 'action_id', 'action_code',
      'note', 'hidden', 'hidden_at', 'hide_reason', 'can_record', 'version', 'created_at', 'updated_at'];
    const miss = keys.filter(k => !(k in f));
    return (miss.length === 0 && f.fee_type.code === 'port' && f.fee_type.service_code === 'port_charges' && f.issuer_name === 'هيئة الموانئ التجريبية'
      && f.invoice_no === 'inv-456' && f.payment_no === '9900122' && Number(f.amount) === 1150.5 && f.status === 'unpaid' && f.source === 'manual'
      && f.tone === 'none' && J(f.mismatch) === '[]' && f.has_proof === false && f.can_record === false && f.version === 1 && f.note === 'ملاحظة'
      && f.tx_ref === t.ref && f.date === '2026-11-30') || J({ miss, f });
  });
  await check('roles: transport staff / accountant / client / another branch / another org → refused; supervisor (org-wide) may save', async () => {
    const p = { fee_type_code: 'other', amount: 10 };
    const r1 = await code(() => save('trJ', t, p));
    const r2 = await code(() => save('acc', t, p));
    const r3 = await code(() => save('portal', t, p));
    const r4 = await code(() => save('dmm', t, p));
    const r5 = await code(() => save('staffB', t, p));
    const r6 = await code(() => save('sup', t, p));
    const anon = await code(() => as('anon', `SELECT public.save_tx_fee_invoice($1, '{}'::jsonb) r`, [t.id]));
    return (r1 === 'MRS_FORBIDDEN role' && r2 === 'MRS_FORBIDDEN role' && r3 === 'MRS_NOT_FOUND transaction' && r4 === 'MRS_NOT_FOUND transaction'
      && r5 === 'MRS_NOT_FOUND transaction' && r6 === 'ok' && anon === 'perm') || J({ r1, r2, r3, r4, r5, r6, anon });
  });
  await check('validation: type required on insert; unknown key; bad payment no; amount ≤ 0; VAT > amount; bad date; bad container; undocumented on a live transaction; paid without payer; another org\'s party / type', async () => {
    const typeB = (await one(`SELECT id FROM public.tx_fee_types WHERE org_id = $1 AND code = 'port'`, [B])).id;
    const r = {
      type: await code(() => save('jed', t, { amount: 5 })),
      key: await code(() => save('jed', t, { fee_type_code: 'other', hacker: 1 })),
      pay: await code(() => save('jed', t, { fee_type_code: 'other', payment_no: 'AB12' })),
      amt: await code(() => save('jed', t, { fee_type_code: 'other', amount: 0 })),
      vat: await code(() => save('jed', t, { fee_type_code: 'other', amount: 10, vat_amount: 11 })),
      date: await code(() => save('jed', t, { fee_type_code: 'other', due_date: '2026-13-40' })),
      ctr: await code(() => save('jed', t, { fee_type_code: 'other', containers_read: ['ABC123'] })),
      und: await code(() => save('jed', t, { fee_type_code: 'other', status: 'undocumented' })),
      payer: await code(() => save('jed', t, { fee_type_code: 'other', status: 'paid' })),
      party: await code(() => save('jed', t, { fee_type_code: 'other', issuer_party_id: SUP_B })),
      typeB: await code(() => save('jed', t, { fee_type_id: typeB })),
      paidAt: await code(() => save('jed', t, { fee_type_code: 'other', status: 'paid', payer: 'office', paid_at: dayShift(today(), 3) }))
    };
    return (r.type === 'MRS_REQUIRED fee_type' && r.key === 'MRS_INVALID unknown_key' && r.pay === 'MRS_INVALID payment_no' && r.amt === 'MRS_INVALID amount'
      && r.vat === 'MRS_INVALID vat_amount' && r.date === 'MRS_INVALID due_date' && r.ctr === 'MRS_INVALID containers_read' && r.und === 'MRS_INVALID status'
      && r.payer === 'MRS_REQUIRED payer' && r.party === 'MRS_INVALID issuer_party_id' && r.typeB === 'MRS_INVALID fee_type' && r.paidAt === 'MRS_INVALID paid_at') || J(r);
  });
  await check('documents: another transaction\'s file / a voided file are refused; the receipt sets has_proof but green needs paid', async () => {
    const t2 = await mkTx();
    const other = await mkDoc(t2, 'fee_invoice');
    const vd = await mkDoc(t, 'fee_invoice', { voided: true });
    const r1 = await code(() => save('jed', t, { fee_type_code: 'other', document_id: other.id }));
    const r2 = await code(() => save('jed', t, { fee_type_code: 'other', receipt_document_id: vd.id }));
    const rc = await mkDoc(t, 'other');
    const f = await save('jed', t, { fee_type_code: 'other', receipt_document_id: rc.id, amount: 5 });
    const g = await save('jed', t, { status: 'paid', payer: 'office', paid_at: today() }, f.id, f.version);
    return (r1 === 'MRS_INVALID document_id' && r2 === 'MRS_INVALID receipt_document_id' && f.has_proof === true && f.tone === 'none' && g.tone === 'green'
      && g.paid_at === today()) || J({ r1, r2, f: [f.has_proof, f.tone], g: [g.tone, g.paid_at] });
  });
  await check('stale version → MRS_STALE (hint = the current version); a missing version too; another transaction\'s row → MRS_NOT_FOUND', async () => {
    const f = await save('jed', t, { fee_type_code: 'other', amount: 7 });
    const g = await save('jed', t, { amount: 8 }, f.id, f.version);
    const r1 = await code(() => save('jed', t, { amount: 9 }, f.id, f.version), true);
    const r2 = await code(() => save('jed', t, { amount: 9 }, f.id, null));
    const t2 = await mkTx();
    const r3 = await code(() => save('jed', t2, { amount: 9 }, f.id, g.version));
    return (g.version === 2 && Number(g.amount) === 8 && r1 === 'MRS_STALE version | 2' && r2 === 'MRS_STALE version' && r3 === 'MRS_NOT_FOUND fee_invoice') || J({ g: g.version, r1, r2, r3 });
  });
  await check('duplicate: the same issuer + invoice number (normalised) on another live row → MRS_FEE_INVOICE_TAKEN citing the transaction; another issuer is fine; a hidden row frees the number', async () => {
    const no = invNo();
    const f = await save('jed', t, { fee_type_code: 'port', issuer_party_id: SUP, invoice_no: no });
    const t2 = await mkTx();
    const r1 = await code(() => save('jed', t2, { fee_type_code: 'port', issuer_party_id: SUP, invoice_no: no.toLowerCase().replace('-', ' ') }), true);
    const ok2 = await save('jed', t2, { fee_type_code: 'port', issuer_party_id: SUP2, invoice_no: no });
    // no issuer: the type stands in for it
    const n2 = invNo();
    await save('jed', t, { fee_type_code: 'discharge', invoice_no: n2 });
    const r2 = await code(() => save('jed', t2, { fee_type_code: 'discharge', invoice_no: n2 }));
    const ok3 = await save('jed', t2, { fee_type_code: 'extension', invoice_no: n2 });
    await hide('jed', f.id, f.version, 'خطأ');
    const ok4 = await save('jed', t2, { fee_type_code: 'port', issuer_party_id: SUP, invoice_no: no });
    return (r1 === 'MRS_FEE_INVOICE_TAKEN invoice_no | ' + t.ref && ok2.id && r2 === 'MRS_FEE_INVOICE_TAKEN invoice_no' && !!ok3.id && !!ok4.id) || J({ r1, r2 });
  });
  await check('AI usage: the caller\'s own ok reading of the row\'s file is stored (source reading, read_at); immutable afterwards; reused / another user\'s / wrong file / no file / without fields → refused', async () => {
    const doc = await mkDoc(t, 'fee_invoice');
    const u1 = await mkUsage({ sha: doc.sha });
    const fields = { invoice_number: 'R-1', total: 300, container_numbers: [t.ctrs[0]] };
    const f = await save('jed', t, { fee_type_code: 'port', document_id: doc.id, ai_usage_id: u1, read_fields: fields, invoice_no: invNo(), amount: 300 });
    const row = await one(`SELECT ai_usage_id, read_fields, read_at, source FROM public.tx_fee_invoices WHERE id = $1`, [f.id]);
    const u2 = await mkUsage({ sha: doc.sha });
    const r1 = await code(() => save('jed', t, { ai_usage_id: u2, read_fields: fields }, f.id, f.version));
    const r2 = await code(() => save('jed', t, { fee_type_code: 'port', document_id: doc.id, ai_usage_id: u1, read_fields: fields }));
    const u3 = await mkUsage({ sha: doc.sha, by: 'sup' });
    const r3 = await code(() => save('jed', t, { fee_type_code: 'port', document_id: doc.id, ai_usage_id: u3, read_fields: fields }));
    const other = await mkDoc(t, 'fee_invoice');
    const u4 = await mkUsage({ sha: doc.sha });
    const r4 = await code(() => save('jed', t, { fee_type_code: 'port', document_id: other.id, ai_usage_id: u4, read_fields: fields }));
    const r5 = await code(() => save('jed', t, { fee_type_code: 'port', ai_usage_id: u4, read_fields: fields }));
    const r6 = await code(() => save('jed', t, { fee_type_code: 'port', document_id: doc.id, ai_usage_id: u4 }));
    const r7 = await code(() => save('jed', t, { fee_type_code: 'port', read_fields: fields }));
    const u5 = await mkUsage({ sha: other.sha, status: 'error' });
    const r8 = await code(() => save('jed', t, { fee_type_code: 'port', document_id: other.id, ai_usage_id: u5, read_fields: fields }));
    const r9 = await code(() => q(`UPDATE public.tx_fee_invoices SET read_fields = '{}'::jsonb WHERE id = $1`, [f.id]));
    return (row.ai_usage_id === u1 && row.source === 'reading' && row.read_at && row.read_fields.total === 300 && r1 === 'MRS_INVALID ai_usage_id'
      && /^(MRS_INVALID ai_usage_id|uniq:tx_fee_invoices_usage_uidx)$/.test(r2) && r3 === 'MRS_INVALID ai_usage_id' && r4 === 'MRS_INVALID ai_usage_id'
      && r5 === 'MRS_INVALID ai_usage_id' && r6 === 'MRS_INVALID ai_usage_id' && r7 === 'MRS_INVALID ai_usage_id' && r8 === 'MRS_INVALID ai_usage_id'
      && r9 === 'MRS_INVALID ai_usage_id') || J({ row, r1, r2, r3, r4, r5, r6, r7, r8, r9 });
  });
  await check('after the reading is stored, the row\'s file cannot be swapped (the reading belongs to it)', async () => {
    const doc = await mkDoc(t, 'fee_invoice');
    const u = await mkUsage({ sha: doc.sha });
    const f = await save('jed', t, { fee_type_code: 'other', document_id: doc.id, ai_usage_id: u, read_fields: { total: 5 } });
    const other = await mkDoc(t, 'fee_invoice');
    const r1 = await code(() => save('jed', t, { document_id: other.id }, f.id, f.version));
    const r2 = await code(() => save('jed', t, { note: 'ok' }, f.id, f.version));
    return (r1 === 'MRS_INVALID document_id' && r2 === 'ok') || J({ r1, r2 });
  });
  await check('archive: a new row saved without a status is «undocumented» (grey, not in the unpaid total); paid + payer may still be chosen', async () => {
    const ta = await mkTx({ archive: true });
    const f = await save('jed', ta, { fee_type_code: 'other', invoice_no: invNo(), amount: 40 });
    const g = await save('jed', ta, { fee_type_code: 'other', invoice_no: invNo(), amount: 41, status: 'paid', payer: 'client' });
    const l = await list('acc', { transaction_id: ta.id });
    return (f.status === 'undocumented' && f.tone === 'grey' && g.status === 'paid' && Number(l.totals.unpaid) === 0 && l.totals.undocumented_count === 1) || J({ f: f.status, g: g.status, t: l.totals });
  });
  await check('a manual row later confirmed with a reading becomes source reading; get_tx_fee_invoice returns the machine reading + the transaction identifiers', async () => {
    const doc = await mkDoc(t, 'fee_invoice');
    const f = await save('jed', t, { fee_type_code: 'other', document_id: doc.id });
    const u = await mkUsage({ sha: doc.sha });
    const g = await save('jed', t, { ai_usage_id: u, read_fields: { total: 12 } }, f.id, f.version);
    const d = await getFee('acc', f.id);
    return (g.source === 'reading' && d.read_fields.total === 12 && d.ai_usage_id === u && d.transaction.bl_number === t.bl && d.transaction.house_bl_number === 'HBL-7771'
      && J(d.transaction.containers) === J(t.ctrs) && d.transaction.fasah_importer_no === '7001234567') || J({ g: g.source, d });
  });
  await check('mismatch (never blocks): importer ≠ the client\'s Fasah no → importer; a B/L not on the transaction → bl (house B/L accepted); a foreign container → container; tone yellow', async () => {
    const ok = await save('jed', t, { fee_type_code: 'other', importer_no_read: '700 1234 567', bl_read: t.bl.toLowerCase(), containers_read: [t.ctrs[0].slice(0, 4) + ' ' + t.ctrs[0].slice(4)] });
    const house = await save('jed', t, { fee_type_code: 'other', bl_read: 'HBL-777 1' });
    const bad = await save('jed', t, { fee_type_code: 'other', importer_no_read: '١١١', bl_read: 'OTHERBL1', containers_read: ['MSCU1234567', t.ctrs[0]], due_date: dayShift(today(), 10) });
    return (J(ok.mismatch) === '[]' && J(ok.containers_read) === J([t.ctrs[0]]) && J(house.mismatch) === '[]' && J(bad.mismatch) === J(['importer', 'bl', 'container'])
      && bad.tone === 'yellow' && bad.importer_no_read === '111') || J({ ok: ok.mismatch, house: house.mismatch, bad: [bad.mismatch, bad.tone] });
  });
  await check('mismatch is live: adding the container to the transaction clears it; an importer check is skipped when the client has no Fasah no', async () => {
    const t2 = await mkTx();
    const f = await save('jed', t2, { fee_type_code: 'other', containers_read: ['TSTU9999990'] });
    await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, 'TSTU9999990')`, [A, t2.id]);
    const g = await getFee('jed', f.id);
    const tB = await mkTx({ org: B, branch: BR_B, client: CL_B, containers: 0 });
    const fb = await save('staffB', tB, { fee_type_code: 'other', importer_no_read: '123' });
    await hide('staffB', fb.id, fb.version, 'اختبار');   // keeps the org-B statement of section 6 exact
    return (J(f.mismatch) === J(['container']) && J(g.mismatch) === '[]' && J(fb.mismatch) === '[]') || J({ f: f.mismatch, g: g.mismatch, fb: fb.mismatch });
  });
  await check('idempotency: the same key + payload replays (replayed: true, one row); the same key with another payload → MRS_IDEMPOTENCY_CONFLICT', async () => {
    const k = newKey(), p = { fee_type_code: 'other', amount: 31 };
    const a = await save('jed', t, p, null, null, k);
    const b = await save('jed', t, p, null, null, k);
    const r = await code(() => save('jed', t, { fee_type_code: 'other', amount: 32 }, null, null, k));
    const n = await num(`SELECT count(*) n FROM public.tx_fee_invoices WHERE transaction_id = $1 AND amount = 31`, [t.id]);
    return (a.id === b.id && b.replayed === true && r === 'MRS_IDEMPOTENCY_CONFLICT idempotency_key' && n === 1) || J({ a: a.id, b, r, n });
  });
  await check('a cancelled transaction is read-only (save refused); tx_fee_invoices shows can_edit false', async () => {
    const t2 = await mkTx();
    await save('jed', t2, { fee_type_code: 'other', amount: 3 });
    await q(`UPDATE public.transactions SET operational_status = 'closed', cancelled_at = now(), cancel_reason = 'اختبار' WHERE id = $1`, [t2.id]);
    const r = await code(() => save('jed', t2, { fee_type_code: 'other', amount: 4 }));
    const v = await txFees('jed', t2);
    return (r === 'MRS_BAD_TRANSITION cancelled' && v.can_edit === false && v.rows.length === 1 && v.rows[0].tx_cancelled === true) || J({ r, v: v.can_edit });
  });
}

/* ================================================================== 6. the statement */
async function secList() {
  section('6. list_tx_fee_invoices: totals, period, tones, filters, branch scope');
  // a fresh org-B world keeps the totals exact
  const mk = () => mkTx({ org: B, branch: BR_B, client: CL_B, containers: 1 });
  const t1 = await mk(), t2 = await mk(), t3 = await mk(), t4 = await mk();
  const s = (tx, p) => save('staffB', tx, p);
  const office = await s(t1, { fee_type_code: 'port', issuer_party_id: SUP_B, invoice_no: 'B-1', payment_no: '5550001', amount: 100, status: 'paid', payer: 'office', paid_at: today(), invoice_date: today() });
  const client = await s(t2, { fee_type_code: 'extension', invoice_no: 'B-2', amount: 40, status: 'paid', payer: 'client', paid_at: today(), invoice_date: dayShift(today(), -40) });
  const overdue = await s(t3, { fee_type_code: 'discharge', invoice_no: 'B-3', amount: 25, due_date: dayShift(today(), -1), invoice_date: dayShift(today(), -2) });
  const fresh = await s(t4, { fee_type_code: 'port', invoice_no: 'B-4', amount: 10, invoice_date: today() });
  const old = await s(t4, { fee_type_code: 'other', invoice_no: 'B-5', amount: 5 });
  await q(`UPDATE public.tx_fee_invoices SET created_at = now() - interval '5 days' WHERE id = $1`, [old.id]);
  const hiddenRow = await s(t4, { fee_type_code: 'other', invoice_no: 'B-6', amount: 1000 });
  await hide('staffB', hiddenRow.id, hiddenRow.version, 'مكرر');
  await check('totals: office paid / client paid directly / unpaid (hidden rows excluded); counts per tone; rows newest first', async () => {
    const r = await list('staffB', {}, B);
    const T = r.totals;
    return (r.total === 5 && Number(T.office_paid) === 100 && Number(T.client_paid) === 40 && Number(T.unpaid) === 40 && T.count === 5
      && T.tones.red === 2 && T.tones.none >= 1 && T.undocumented_count === 0 && r.rows.length === 5 && !r.rows.some(x => x.id === hiddenRow.id)
      && r.rows[r.rows.length - 1].id === client.id) || J({ total: r.total, T, ids: r.rows.map(x => x.invoice_no) });
  });
  await check('tones: red by a passed due date, red by red_after_days without a due date (none before), green paid + proof only', async () => {
    const r = await list('staffB', {}, B);
    const by = Object.fromEntries(r.rows.map(x => [x.invoice_no, x.tone]));
    return (by['B-3'] === 'red' && by['B-5'] === 'red' && by['B-4'] === 'none' && by['B-1'] === 'none' && by['B-2'] === 'none') || J(by);
  });
  await check('filters: period today / week / month, date range, status, payer, fee type, tone, q (ref / invoice / payment no / client), transaction', async () => {
    const n = async f => (await list('staffB', f, B)).total;
    const r = {
      today: await n({ period: 'today' }), month: await n({ period: 'month' }), all: await n({ period: 'all' }),
      range: await n({ date_from: dayShift(today(), -3), date_to: dayShift(today(), -1) }),
      paid: await n({ status: 'paid' }), office: await n({ payer: 'office' }), port: await n({ fee_type: 'port' }), red: await n({ tone: 'red' }),
      qInv: await n({ q: 'b-3' }), qPay: await n({ q: '5550001' }), qRef: await n({ q: t2.ref }), qCl: await n({ q: 'عميل ب' }),
      qCtr: await n({ q: t1.ctrs[0] }), tx: await n({ transaction_id: t4.id })
    };
    const week = await list('staffB', { period: 'week' }, B);
    return (r.today === 2 && r.month >= 2 && r.month <= 4 && r.all === 5 && r.range === 1 && r.paid === 2 && r.office === 1 && r.port === 2 && r.red === 2 && r.qInv === 1
      && r.qPay === 1 && r.qRef === 1 && r.qCl === 5 && r.qCtr === 1 && r.tx === 2 && week.date_to === today() && week.date_from <= today()) || J({ r, w: [week.date_from, week.date_to] });
  });
  await check('limit / offset page the rows; totals stay over the whole filtered set', async () => {
    const a = await list('staffB', { limit: 2, offset: 0 }, B), b = await list('staffB', { limit: 2, offset: 2 }, B);
    return (a.rows.length === 2 && b.rows.length === 2 && a.rows[0].id !== b.rows[0].id && a.total === 5 && Number(a.totals.unpaid) === 40) || J({ a: a.rows.length, b: b.rows.length });
  });
  await check('gates: finance readers only (clearance staff → MRS_FORBIDDEN finance); another org → MRS_FORBIDDEN org; include_hidden for approvers only; bad filters refused', async () => {
    const r1 = await code(() => list('jed', {}));
    const r2 = await code(() => list('acc', {}, B));
    const r3 = await code(() => list('acc', { include_hidden: true }));
    const r4 = await list('mgr', { include_hidden: true });
    const r5 = await code(() => list('acc', { tone: 'purple' }));
    const r6 = await code(() => list('acc', { period: 'year' }));
    const r7 = await code(() => list('acc', { hacker: 1 }));
    return (r1 === 'MRS_FORBIDDEN finance' && r2 === 'MRS_FORBIDDEN org' && r3 === 'MRS_FORBIDDEN include_hidden' && r4.rows.some(x => x.hidden)
      && r5 === 'MRS_INVALID tone' && r6 === 'MRS_INVALID period' && r7 === 'MRS_INVALID unknown_key') || J({ r1, r2, r3, r5, r6, r7 });
  });
  await check('branch scope: a JED accountant sees JED rows only, a DMM accountant none of JED; org-wide accountant sees both', async () => {
    const tD = await mkTx({ branch: DMM });
    await save('dmm', tD, { fee_type_code: 'other', amount: 2, invoice_no: 'DMM-' + (++refSeq) });
    const all = (await list('acc', { limit: 500 })).rows;
    const j = (await list('accJ', { limit: 500 })).rows, dm = (await list('accD', { limit: 500 })).rows;
    return (all.some(x => x.branch_id === DMM) && all.some(x => x.branch_id === JED) && j.every(x => x.branch_id === JED) && dm.every(x => x.branch_id === DMM)
      && dm.length >= 1 && j.length >= 1) || J({ all: all.length, j: j.length, dm: dm.length });
  });
  await check('archive: an undocumented row is grey («غير موثّق — أرشيف»), counted apart, never red', async () => {
    const t = await mkTx({ archive: true });
    await answer('jed', t, 'port_invoice', 'requested', 'yes');
    const r = await rowOf(t, 'port');
    await q(`UPDATE public.tx_fee_invoices SET created_at = now() - interval '30 days' WHERE id = $1`, [r.id]);
    const l = await list('acc', { transaction_id: t.id });
    const lbl = await one(`SELECT label_ar FROM public.status_labels WHERE domain = 'tx_fee_status' AND code = 'undocumented'`);
    return (l.rows[0].status === 'undocumented' && l.rows[0].tone === 'grey' && l.totals.undocumented_count === 1 && lbl.label_ar === 'غير موثّق — أرشيف') || J(l.rows[0]);
  });
  await check('tx_fee_invoices (the transaction page): staff of the branch; types of the org for the kind; live rows only; ops can_edit, finance can_record', async () => {
    const r1 = await code(() => txFees('portal', t4));
    const r2 = await code(() => txFees('jed', t4));
    const tJ = await mkTx();
    await answer('jed', tJ, 'port_invoice', 'requested', 'yes');
    const hid = await save('jed', tJ, { fee_type_code: 'other', amount: 1 });
    await hide('jed', hid.id, hid.version, 'اختبار');
    const r3 = await code(() => txFees('dmm', tJ));
    const vj = await txFees('jed', tJ), wj = await txFees('acc', tJ), vb = await txFees('staffB', t4);
    return (r1 === 'MRS_NOT_FOUND transaction' && r2 === 'MRS_NOT_FOUND transaction' && r3 === 'MRS_NOT_FOUND transaction'
      && vj.can_edit === true && vj.can_record === false && wj.can_edit === false && wj.can_record === true && vj.types.map(x => x.code).includes('port')
      && !vj.types.some(x => x.code === 'storage') && vj.rows.length === 1 && vj.rows[0].fee_type.code === 'port' && vb.rows.length === 2
      && vj.is_archive === false && vj.cancelled === false && J(vj.ident.containers) === J(tJ.ctrs) && vj.ident.bls.includes(tJ.bl)
      && vj.ident.fasah_importer_no === '7001234567' && vj.rows[0].has_reading === false) || J({ r1, r2, r3, vj, wj });
  });
}

/* ================================================================== 7. record in the payments register */
async function secRecord() {
  section('7. record_fee_invoice_payment: the accountant\'s «سجّل في السدادات»');
  await check('office paid → org_paid payment through app.pay_record (claim = invoice no, sadad = payment no); the row and the item\'s paid / payer answers carry the payment; green', async () => {
    const pno = sadadNo();
    const { t, f } = await paidPortFee({ payment: pno });
    const res = await recPay('acc', f.id, payBase({ claim_no: f.invoice_no, sadad_number: pno, paid_amount: Number(f.amount) }));
    const row = await one(`SELECT disbursement_id, linked_at, linked_by FROM public.tx_fee_invoices WHERE id = $1`, [f.id]);
    const ans = await q(`SELECT question_key, disbursement_id FROM public.tx_action_answers WHERE transaction_id = $1 ORDER BY question_key`, [t.id]);
    const by = Object.fromEntries(ans.map(x => [x.question_key, x.disbursement_id]));
    return (res.payment.movement_type === 'org_paid' && res.payment.claim_no === f.invoice_no && res.payment.sadad_number === pno
      && res.payment.allocations[0].transaction_id === t.id && row.disbursement_id === res.payment.id && row.linked_by === U.acc
      && by.paid === res.payment.id && by.payer === res.payment.id && by.requested === null && res.fee.tone === 'green' && res.fee.has_proof
      && res.fee.disbursement.ref === res.payment.ref && res.fee.can_record === false) || J({ res: res.fee, row, by });
  });
  await check('client paid → client_direct (the proof file required by the register for an invoice); the wrong movement → MRS_INVALID movement_type', async () => {
    const { f } = await paidPortFee({ payer: 'client' });
    const r1 = await code(() => recPay('acc', f.id, payBase({ claim_no: f.invoice_no })));
    const r2 = await code(() => recPay('acc', f.id, payBase({ movement_type: 'client_direct', claim_no: f.invoice_no })));
    const doc = await finDoc();
    const res = await recPay('acc', f.id, payBase({ movement_type: 'client_direct', claim_no: f.invoice_no,
      documents: [{ finance_document_id: doc, role: 'payment_proof' }] }));
    return (r1 === 'MRS_INVALID movement_type' && r2 === 'MRS_REQUIRED payment_proof' && res.payment.movement_type === 'client_direct' && res.fee.disbursement.id === res.payment.id) || J({ r1, r2 });
  });
  await check('refusals: not finance writer (clearance staff / supervisor / DMM accountant / client / other org); unpaid row; another transaction; shared pattern; nothing written', async () => {
    const { t, f } = await paidPortFee();
    const n0 = await num(`SELECT count(*) n FROM public.client_disbursements`);
    const P = payBase({ claim_no: f.invoice_no });
    const otherTx = (await mkTx()).id;
    const r = {
      jed: await code(() => recPay('jed', f.id, P)), sup: await code(() => recPay('sup', f.id, P)), accD: await code(() => recPay('accD', f.id, P)),
      portal: await code(() => recPay('portal', f.id, P)), staffB: await code(() => recPay('staffB', f.id, P)),
      tx: await code(() => recPay('acc', f.id, Object.assign({}, P, { transaction_id: otherTx }))),
      shared: await code(() => recPay('acc', f.id, Object.assign({}, P, { pattern: 'shared' })))
    };
    await answer('jed', t, 'port_invoice', 'paid', 'no');
    r.unpaid = await code(() => recPay('acc', f.id, P));
    const n1 = await num(`SELECT count(*) n FROM public.client_disbursements`);
    return (r.jed === 'MRS_FORBIDDEN role' && r.sup === 'MRS_FORBIDDEN role' && r.accD === 'MRS_NOT_FOUND fee_invoice' && r.portal === 'MRS_NOT_FOUND fee_invoice'
      && r.staffB === 'MRS_NOT_FOUND fee_invoice' && r.tx === 'MRS_INVALID transaction_id' && r.shared === 'MRS_INVALID pattern'
      && r.unpaid === 'MRS_BAD_TRANSITION not_paid' && n1 === n0) || J({ r, n0, n1 });
  });
  await check('the register\'s own checks still apply (a sadad number already used → MRS_PAY_REF_TAKEN; a missing service item → MRS_REQUIRED) and nothing is linked', async () => {
    const used = sadadNo();
    const a = await paidPortFee();
    await recPay('acc', a.f.id, payBase({ claim_no: a.f.invoice_no, sadad_number: used }));
    const b = await paidPortFee();
    const r1 = await code(() => recPay('acc', b.f.id, payBase({ claim_no: b.f.invoice_no, sadad_number: used })));
    const r2 = await code(() => recPay('acc', b.f.id, payBase({ claim_no: b.f.invoice_no, service_code: undefined })));
    const row = await one(`SELECT disbursement_id FROM public.tx_fee_invoices WHERE id = $1`, [b.f.id]);
    return (r1 === 'MRS_PAY_REF_TAKEN sadad_number' && r2 === 'MRS_REQUIRED service_item' && row.disbursement_id === null) || J({ r1, r2, row });
  });
  await check('linked: a second record → MRS_FEE_LINKED; hide refused (MRS_FEE_LINKED); paid → no on the checklist keeps the row paid and linked; an edit of amount / payer / status refused', async () => {
    const { t, f } = await paidPortFee();
    const res = await recPay('acc', f.id, payBase({ claim_no: f.invoice_no }));
    const r1 = await code(() => recPay('acc', f.id, payBase({ claim_no: f.invoice_no })));
    const cur = await one(`SELECT version FROM public.tx_fee_invoices WHERE id = $1`, [f.id]);
    const r2 = await code(() => hide('jed', f.id, cur.version, 'خطأ'));
    await answer('jed', t, 'port_invoice', 'payer', 'client');
    const flip = await one(`SELECT status, payer FROM public.tx_fee_invoices WHERE id = $1`, [f.id]);
    await answer('jed', t, 'port_invoice', 'paid', 'no');
    const row = await one(`SELECT status, payer, version, disbursement_id FROM public.tx_fee_invoices WHERE id = $1`, [f.id]);
    const r3 = await code(() => save('jed', t, { amount: 999 }, f.id, row.version));
    const r4 = await code(() => save('jed', t, { status: 'unpaid' }, f.id, row.version));
    const r5 = await code(() => save('jed', t, { note: 'ملاحظة' }, f.id, row.version));
    return (r1 === 'MRS_FEE_LINKED disbursement' && r2 === 'MRS_FEE_LINKED disbursement' && flip.payer === 'office' && row.status === 'paid'
      && row.payer === 'office' && row.disbursement_id === res.payment.id && r3 === 'MRS_FEE_LINKED disbursement'
      && r4 === 'MRS_FEE_LINKED disbursement' && r5 === 'ok') || J({ r1, r2, flip, row, r3, r4, r5 });
  });
  await check('unrecorded: a paid row with no recorded payment is listed by the filter and counted (unrecorded_count); recorded → gone from both', async () => {
    const { t, f } = await paidPortFee();
    const a = await list('acc', { transaction_id: t.id, unrecorded: true });
    await recPay('acc', f.id, payBase({ claim_no: f.invoice_no }));
    const b = await list('acc', { transaction_id: t.id, unrecorded: true });
    const c = await list('acc', { transaction_id: t.id });
    return (a.total === 1 && a.totals.unrecorded_count === 1 && b.total === 0 && c.total === 1 && c.totals.unrecorded_count === 0) || J({ a: a.totals, b: b.totals, c: c.totals });
  });
  await check('void the payment → the row is no longer linked (can_record, no proof); re-record allowed and re-links; a correction follows the chain', async () => {
    const { f } = await paidPortFee();
    const p1 = await recPay('acc', f.id, payBase({ claim_no: f.invoice_no }));
    await rpc('mgr', `SELECT public.void_payment($1, $2) r`, [p1.payment.id, 'خطأ في الإدخال']);
    const g = await getFee('acc', f.id);
    const p2 = await recPay('acc', f.id, payBase({ claim_no: f.invoice_no }));
    const c = await rpc('acc', `SELECT public.correct_payment($1, $2, $3) r`, [p2.payment.id, payBase({ claim_no: f.invoice_no, transaction_id: p2.payment.allocations[0].transaction_id, paid_amount: 260 }), 'تصحيح المبلغ']);
    const h = await getFee('acc', f.id);
    return (g.disbursement.linked === false && g.disbursement.status === 'void' && g.can_record === true && g.tone !== 'green' && p2.fee.disbursement.id === p2.payment.id
      && h.disbursement.id === c.payment.id && h.disbursement.linked === true && h.tone === 'green') || J({ g: g.disbursement, h: h.disbursement });
  });
  await check('idempotency: the same key + payload replays the stored answer (one payment); ops staff see only {linked} of the payment', async () => {
    const { t, f } = await paidPortFee();
    const k = newKey(), P = payBase({ claim_no: f.invoice_no });
    const a = await recPay('acc', f.id, P, k);
    const b = await recPay('acc', f.id, P, k);
    const n = await num(`SELECT count(*) n FROM public.client_disbursements d JOIN public.disbursement_allocations x ON x.disbursement_id = d.id WHERE x.transaction_id = $1`, [t.id]);
    const ops = (await txFees('jed', t)).rows[0];
    return (a.payment.id === b.payment.id && b.replayed === true && n === 1 && J(ops.disbursement) === J({ linked: true }) && ops.has_proof === true) || J({ n, ops: ops.disbursement });
  });
}

/* ================================================================== 8. hide */
async function secHide() {
  section('8. hide_tx_fee_invoice');
  await check('hide: reason required, stale version, finance writers may hide too, already hidden → MRS_BAD_TRANSITION; transport staff refused', async () => {
    const t = await mkTx();
    const f = await save('jed', t, { fee_type_code: 'other', amount: 3 });
    const r1 = await code(() => hide('jed', f.id, f.version, '  '));
    const r2 = await code(() => hide('jed', f.id, f.version + 1, 'س'));
    const r3 = await code(() => hide('trJ', f.id, f.version, 'س'));
    const h = await hide('accJ', f.id, f.version, 'مكرر');
    const r4 = await code(() => hide('jed', f.id, h.version, 'مرة أخرى'));
    const r5 = await code(() => save('jed', t, { amount: 4 }, f.id, h.version));
    return (r1 === 'MRS_REQUIRED reason' && r2 === 'MRS_STALE version' && r3 === 'MRS_FORBIDDEN role' && h.hidden === true && h.hide_reason === 'مكرر'
      && r4 === 'MRS_BAD_TRANSITION hidden' && r5 === 'MRS_BAD_TRANSITION hidden') || J({ r1, r2, r3, r4, r5 });
  });
}

/* ================================================================== 9. RLS + privileges */
async function secRls() {
  section('9. RLS + privileges + audit + conversion + labels');
  await check('tx_fee_invoices: staff of the branch read (ops + finance); another branch / the client / another org read none; anon has no access', async () => {
    const all = await num(`SELECT count(*) n FROM public.tx_fee_invoices WHERE org_id = $1 AND branch_id = $2`, [A, JED]);
    const jed = (await as('jed', `SELECT count(*)::int n FROM public.tx_fee_invoices`))[0].n;
    const accJ = (await as('accJ', `SELECT count(*)::int n FROM public.tx_fee_invoices`))[0].n;
    const dmm = (await as('dmm', `SELECT count(*)::int n FROM public.tx_fee_invoices WHERE branch_id = $1`, [JED]))[0].n;
    const portal = (await as('portal', `SELECT count(*)::int n FROM public.tx_fee_invoices`))[0].n;
    const staffB = (await as('staffB', `SELECT count(*)::int n FROM public.tx_fee_invoices WHERE org_id = $1`, [A]))[0].n;
    const anon = await code(() => as('anon', `SELECT 1 FROM public.tx_fee_invoices`));
    return (all > 0 && jed === all && accJ === all && dmm === 0 && portal === 0 && staffB === 0 && anon === 'perm') || J({ all, jed, accJ, dmm, portal, staffB, anon });
  });
  await check('no direct writes on tx_fee_invoices (insert / update / delete refused even for the admin)', async () => {
    const f = await one(`SELECT id, transaction_id, fee_type_id FROM public.tx_fee_invoices WHERE org_id = $1 LIMIT 1`, [A]);
    const r1 = await code(() => as('admin', `INSERT INTO public.tx_fee_invoices (org_id, branch_id, transaction_id, fee_type_id, source) VALUES ($1, $2, $3, $4, 'manual')`, [A, JED, f.transaction_id, f.fee_type_id]));
    const r2 = await code(() => as('admin', `UPDATE public.tx_fee_invoices SET status = 'paid', payer = 'office' WHERE id = $1`, [f.id]));
    const r3 = await code(() => as('admin', `DELETE FROM public.tx_fee_invoices WHERE id = $1`, [f.id]));
    const r4 = await code(() => as('admin', `UPDATE public.tx_action_answers SET disbursement_id = NULL`));
    return (r1 === 'perm' && r2 === 'perm' && r3 === 'perm' && r4 === 'perm') || J({ r1, r2, r3, r4 });
  });
  await check('RLS enabled on both tables; triggers (norm, touch, guard, audit; stamp on the types; the answers sync); audit rows written', async () => {
    const r = await q(`SELECT relname, relrowsecurity r FROM pg_class WHERE oid IN ('public.tx_fee_invoices'::regclass, 'public.tx_fee_types'::regclass)`);
    const t1 = (await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.tx_fee_invoices'::regclass AND NOT tgisinternal ORDER BY 1`)).map(x => x.tgname);
    const t2 = (await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.tx_fee_types'::regclass AND NOT tgisinternal ORDER BY 1`)).map(x => x.tgname);
    const t3 = (await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.tx_action_answers'::regclass AND NOT tgisinternal ORDER BY 1`)).map(x => x.tgname);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'tx_fee_invoices'`);
    return (r.every(x => x.r) && J(t1) === J(['trg_audit', 'trg_guard', 'trg_norm', 'trg_touch']) && J(t2) === J(['trg_audit', 'trg_guard', 'trg_norm', 'trg_stamp', 'trg_touch'])
      && t3.includes('trg_fee_sync') && a > 0) || J({ r, t1, t2, t3, a });
  });
  await check('the guard: an API caller cannot move a row to another transaction / branch (owner SQL only, and refused by the row trigger)', async () => {
    const f = await one(`SELECT id FROM public.tx_fee_invoices WHERE org_id = $1 LIMIT 1`, [A]);
    const t = await mkTx();
    const r = await code(() => q(`UPDATE public.tx_fee_invoices SET transaction_id = $2 WHERE id = $1`, [f.id, t.id]));
    return r === 'MRS_INVALID transaction' || r;
  });
  await check('the 6 public RPCs: authenticated only (not anon, not PUBLIC, not service_role); SECURITY DEFINER + search_path pinned; log_report_export unchanged privileges', async () => {
    const sigs = ['public.save_tx_fee_invoice(uuid,jsonb,uuid,integer,uuid)', 'public.hide_tx_fee_invoice(uuid,integer,text)', 'public.tx_fee_invoices(uuid)',
      'public.get_tx_fee_invoice(uuid)', 'public.list_tx_fee_invoices(uuid,jsonb)', 'public.record_fee_invoice_payment(uuid,jsonb,uuid)', 'public.log_report_export(uuid,jsonb)'];
    const bad = [];
    for (const s of sigs) {
      const r = await one(`SELECT has_function_privilege('authenticated', $1, 'EXECUTE') au, has_function_privilege('anon', $1, 'EXECUTE') an,
                                  p.prosecdef d, coalesce(p.proconfig::text, '') c, coalesce(p.proacl::text, '') acl FROM pg_proc p WHERE p.oid = $1::regprocedure`, [s]);
      if (!(r.au && !r.an && r.d && r.c.includes('search_path=') && !/(^|[{,])=X/.test(r.acl))) bad.push(s + J(r));
    }
    return bad.length === 0 || J(bad);
  });
  await check('the app.* helpers of this file are not executable by authenticated / anon; a direct call → permission denied', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND (p.proname LIKE 'fee\\_%' OR p.proname IN ('seed_tx_fee_types','tg_org_seed_tx_fee_types','tg_tx_fee_before','tg_tx_fee_types_before','tg_fee_from_answer'))
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`);
    const t = await mkTx();
    const c1 = await code(() => as('admin', `SELECT app.fee_sync_answers($1, $1, 'paid')`, [t.id]));
    const c2 = await code(() => as('admin', `SELECT app.seed_tx_fee_types($1)`, [A]));
    return (r.length === 0 && c1 === 'perm' && c2 === 'perm') || J({ r, c1, c2 });
  });
  await check('conversion: tx_fee_types kept, tx_fee_invoices deleted before the answers and the transactions; every public table classified', async () => {
    const k = (await one(`SELECT app.convert_keep_tables() t`)).t, d = (await one(`SELECT app.convert_delete_tables() t`)).t;
    const unclassified = await q(`SELECT 'public.' || c.relname t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('tx_fee_types','tx_fee_invoices')
                                     AND NOT ('public.' || c.relname = ANY (app.convert_keep_tables() || app.convert_delete_tables()))`);
    return (k.includes('public.tx_fee_types') && !d.includes('public.tx_fee_types') && d.includes('public.tx_fee_invoices')
      && d.indexOf('public.tx_fee_invoices') < d.indexOf('public.tx_action_answers') && d.indexOf('public.tx_fee_invoices') < d.indexOf('public.transactions')
      && d.includes('public.daftra_opening_searches') && unclassified.length === 0) || J({ k: k.slice(-8), d: d.slice(9, 14), unclassified });
  });
  await check('conversion with a usual issuer: the kept types point at the deleted parties with ON DELETE SET NULL; a party of another org is refused', async () => {
    const fk = await one(`SELECT confdeltype, pg_get_constraintdef(oid) def FROM pg_constraint WHERE conname = 'tx_fee_types_party_fk'`);
    const r1 = await code(() => q(`UPDATE public.tx_fee_types SET default_party_id = $1 WHERE org_id = $2 AND code = 'port'`, [SUP_B, A]));
    const pid = crypto.randomUUID();
    await q(`INSERT INTO public.parties (id, org_id, kinds, name_ar) VALUES ($1, $2, ARRAY['supplier'], 'جهة للحذف')`, [pid, A]);
    await q(`UPDATE public.tx_fee_types SET default_party_id = $1 WHERE org_id = $2 AND code = 'other'`, [pid, A]);
    let del = 'ok';
    try { await q(`DELETE FROM public.parties WHERE id = $1`, [pid]); } catch (e) { del = errText(e); }
    const after = await one(`SELECT default_party_id FROM public.tx_fee_types WHERE org_id = $1 AND code = 'other'`, [A]);
    return (fk.confdeltype === 'n' && r1 === 'MRS_INVALID default_party_id' && del === 'ok' && after.default_party_id === null) || J({ fk, r1, del, after });
  });
  await check('labels: the 5 internal domains + document kind + report kind (ar + en, internal); the inbox knows the kind; a contact may be authorized for it', async () => {
    const r = await q(`SELECT domain, code, label_ar, label_en, client_visible FROM public.status_labels
                        WHERE domain IN ('tx_fee_status','tx_fee_payer','tx_fee_source','tx_fee_tone','tx_fee_mismatch') OR (domain = 'report_kind' AND code = 'tx_fees')
                           OR (domain = 'document_kind' AND code = 'fee_invoice')`);
    const doms = new Set(r.map(x => x.domain));
    const k = await one(`SELECT 'fee_invoice' = ANY (app.msg_sensitive_kinds()) s, app.msg_category_doc_kinds('freight_charges') f`);
    const chk = await one(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'msg_contact_authorizations_may_receive_kinds_check'`);
    return (doms.size === 7 && r.length === 18 && r.every(x => x.label_ar && x.label_en && !x.client_visible) && k.s && J(k.f) === J(['operator_invoice', 'fee_invoice'])
      && /document_kinds/.test(chk.d)) || J({ n: r.length, doms: [...doms], k, chk });
  });
  await check('org isolation end to end: org B staff cannot read, save on, hide, get or record org A rows', async () => {
    const f = await one(`SELECT id, version, transaction_id FROM public.tx_fee_invoices WHERE org_id = $1 AND hidden_at IS NULL LIMIT 1`, [A]);
    const r1 = await code(() => getFee('staffB', f.id));
    const r2 = await code(() => hide('staffB', f.id, f.version, 'x'));
    const r3 = await code(() => recPay('staffB', f.id, payBase()));
    const r4 = await code(() => rpc('staffB', `SELECT public.tx_fee_invoices($1) r`, [f.transaction_id]));
    return (r1 === 'MRS_NOT_FOUND fee_invoice' && r2 === 'MRS_NOT_FOUND fee_invoice' && r3 === 'MRS_NOT_FOUND fee_invoice' && r4 === 'MRS_NOT_FOUND transaction') || J({ r1, r2, r3, r4 });
  });
}

/* ================================================================== 10. the export log */
async function secExport() {
  section('10. log_report_export: the report tx_fees');
  const log = (who, p, org) => rpc(who, `SELECT public.log_report_export($1, $2) r`, [org || A, p]);
  await check('tx_fees is accepted with its keys (finance readers); an unknown key / clearance staff are refused; the old reports still log', async () => {
    const a = await log('acc', { report: 'tx_fees', format: 'xlsx', row_count: 3, filters: { period: 'month', status: 'paid', tone: 'red', q: 'PRT', col_filters: ['x'] } });
    const r1 = await code(() => log('acc', { report: 'tx_fees', format: 'xlsx', row_count: 3, filters: { hacker: 1 } }));
    const r2 = await code(() => log('jed', { report: 'tx_fees', format: 'csv', row_count: 1, filters: {} }));
    const b = await log('acc', { report: 'payments', format: 'csv', row_count: 1, filters: { status: 'recorded' } });
    const row = await one(`SELECT report, filters FROM public.report_exports WHERE id = $1`, [a.id]);
    const keys = (await one(`SELECT app.rpt_export_keys('tx_fees') k`)).k;
    return (a.id && row.report === 'tx_fees' && row.filters.period === 'month' && r1 === 'MRS_INVALID filters' && r2 === 'MRS_FORBIDDEN finance' && b.id
      && J(keys) === J(['q', 'date_from', 'date_to', 'period', 'status', 'payer', 'fee_type', 'tone', 'client_id', 'transaction_id', 'branch_id', 'col_filters', 'unrecorded'])) || J({ r1, r2, keys });
  });
  await check('report_exports CHECK is a superset with tx_fees; report_kind label sort after fasah_recon', async () => {
    const c = await one(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'report_exports_report_check'`);
    const l = await one(`SELECT sort FROM public.status_labels WHERE domain = 'report_kind' AND code = 'tx_fees'`);
    return (['search', 'transactions', 'containers', 'trips', 'margins', 'costs', 'fasah_sheet', 'movements', 'payments', 'tx_followup', 'fasah_recon', 'tx_fees']
      .every(x => c.d.includes("'" + x + "'")) && l.sort === 12) || J({ c, l });
  });
}

/* ================================================================== 11. supa.js */
async function secJs() {
  section('11. supa.js wrappers');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: the 6 RPC wrappers call their RPCs (save / record through idemRpc), the type list / save go to tx_fee_types; all exported; tx_fees exportable; error texts ar + en', () => {
    const want = { saveTxFeeInvoice: "idemRpc('save_tx_fee_invoice'", hideTxFeeInvoice: "rpc('hide_tx_fee_invoice'", txFeeInvoices: "rpc('tx_fee_invoices'",
      getTxFeeInvoice: "rpc('get_tx_fee_invoice'", listTxFeeInvoices: "rpc('list_tx_fee_invoices'", recordFeeInvoicePayment: "idemRpc('record_fee_invoice_payment'",
      listTxFeeTypes: "from('tx_fee_types')", saveTxFeeType: "saveRow('tx_fee_types'" };
    const exp = js.slice(js.lastIndexOf('txActions: txActions'));
    const miss = Object.keys(want).filter(k => {
      const i = js.indexOf('function ' + k + '(');
      return i < 0 || js.slice(i, i + 1600).indexOf(want[k]) < 0 || !exp.includes(k + ': ' + k);
    });
    const errs = ['MRS_FEE_INVOICE_TAKEN', 'MRS_FEE_LINKED', 'MRS_STALE'].filter(c => (js.match(new RegExp('\\b' + c + ': ', 'g')) || []).length < 2);
    return (miss.length === 0 && errs.length === 0 && /'fasah_recon', 'tx_fees'(, '[a-z_]+')*\], EXPORT_FORMATS/.test(js) /* + transport_sheet (20261219000100) */ && /cdetail_MRS_INVALID_movement_type/.test(js)
      && /'MRS_INVALID:movement_type'/.test(js)) || 'missing ' + J({ miss, errs });
  });
  await check('supa.js: the save payload is whitelisted with the RPC keys (no other key travels)', () => {
    const m = js.match(/var FEE_PAYLOAD_KEYS = \[([\s\S]*?)\];/);
    const keys = m ? m[1].match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, '')) : [];
    const sql = fs.readFileSync(MIG_FILE, 'utf8').match(/PERFORM app\.only_keys\(p, ARRAY\['fee_type_id'([\s\S]*?)\]\);/);
    const sk = sql ? ("'fee_type_id'" + sql[1]).match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, '')) : [];
    return (keys.length > 10 && J(keys.slice().sort()) === J(sk.slice().sort())) || J({ keys, sk });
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
  pass('database ready (org A seed + org B fixture, 5 fee types each)');
  for (const s of [secSettings, secSync, secSave, secList, secRecord, secHide, secRls, secExport, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
