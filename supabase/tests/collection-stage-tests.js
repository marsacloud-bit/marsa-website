#!/usr/bin/env node
/*
  Marsa — the stage «متابعة التحصيل» and the stages from settings (new transaction flow, phase 2):
  migration 20261216010100_collection_stage.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; re-run on itself (identical catalog); an existing database (sets saved
  before the file: o_closed → o_collection, a custom set's 'closed' step also holds 'collection', «إرجاع الفارغ»);
  status_labels (collection 10, closed 11, sorts unique); the CHECK lists replaced by triggers on the settings (unknown code
  refused, a new settings code accepted; requirements accept 'collection', refuse 'new'); set_transaction_status (finance
  roles move billed → collection, others refused; closing from collection; billed → closed is not a skip); the automatic
  path never enters 'collection'; tx_lifecycle (next = collection, manual; the last owner step holds collection and
  closed); cancel_transaction refuses a transaction in 'collection'; public_track counts the stages; the trigger function
  is not executable by the API roles.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/collection-stage-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261216010100_collection_stage.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in collection-stage-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';           // seed org "blue-sea"
const B = 'deca0000-0000-4000-8000-0000000000b0';           // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'deca0000-0000-4000-8000-0000000000b1';
const CL_B = 'deca0000-0000-4000-8000-0000000000b3';
const U = {
  admin: 'deca0000-0000-4000-8000-000000000001',    // admin of A
  acc: 'deca0000-0000-4000-8000-000000000002',      // accountant of A, org-wide (finance role)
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
  const tables = (await q(`SELECT n.nspname || '.' || c.relname t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                            WHERE n.nspname IN ('app','public') AND c.relkind = 'r' ORDER BY 1`)).map(x => x.t);
  const trg = (await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('app','public') ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT tablename || '.' || policyname x FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const rows = await q(`SELECT (SELECT count(*) FROM public.tx_stage_sets) s, (SELECT count(*) FROM public.tx_stage_steps) st`);
  return { fns, tables, trg, pol, rows };
}

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('${U.admin}', 'admin@stages.example.com', now()), ('${U.opsm}', 'opsm@stages.example.com', now()),
    ('${U.acc}', 'acc@stages.example.com', now()),
    ('${U.jed}', 'jed@stages.example.com', now()), ('${U.portal}', 'portal@stages.example.com', now()),
    ('${U.staffB}', 'staffb@stages.example.com', now());
  INSERT INTO public.profiles (id, full_name) VALUES ('${U.admin}', 'admin'), ('${U.acc}', 'acc'), ('${U.opsm}', 'opsm'), ('${U.jed}', 'jed'),
    ('${U.portal}', 'portal'), ('${U.staffB}', 'staffB') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'stages-org-b', 'مؤسسة ب', 'Stages org B', 'STB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, phone) VALUES ('${CL_B}', '${B}', 'business', 'عميل ب', '0509990000');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.opsm}', '${A}', NULL, 'operations_manager'),
    ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;
async function mkTx(who, cols) {
  const c = Object.assign({ org_id: A, branch_id: JED, client_id: CLIENT_A, operation: 'import', mode: 'sea' }, cols || {});
  const k = Object.keys(c);
  return (await as(who || 'jed', `INSERT INTO public.transactions (${k.join(', ')}) VALUES (${k.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING id`,
    Object.values(c)))[0].id;
}
const addCtr = (tx, no) => as('jed', `INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3) RETURNING id`, [A, tx, no]).then(r => r[0].id);
const st = async id => (await one(`SELECT operational_status s FROM public.transactions WHERE id = $1`, [id])).s;
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
const addDecl = (tx, no) => rpc('jed', `SELECT public.add_declaration($1, $2, $3) r`, [tx, { declaration_no: no }, newKey()]);
const declStatus = (id, s) => rpc('jed', `SELECT public.set_declaration_status($1, $2) r`, [id, s]);
const mkTrip = p => rpc('jed', `SELECT public.create_trip($1, $2) r`, [p, newKey()]);
const lifecycle = (who, tx) => rpc(who, `SELECT public.tx_lifecycle($1) r`, [tx]);
const setStatus = (who, tx, s) => rpc(who, `SELECT public.set_transaction_status($1, $2, NULL, $3) r`, [tx, s, newKey()]);
const waive = c => as('opsm', `UPDATE public.containers SET return_status = 'waived', waiver_reason = 'اختبار' WHERE id = $1`, [c]);
const autoEvents = tx => q(`SELECT to_status, payload FROM public.transaction_events
                             WHERE transaction_id = $1 AND event_type = 'operational_status' AND (payload ->> 'auto')::boolean ORDER BY id`, [tx]);
// a container transaction carried to transport: declaration added + released, a trip
async function toTransport(bl, ctrs) {
  const t = await mkTx('jed', { bl_number: bl, container_count: ctrs.length });
  const ids = [];
  for (const n of ctrs) ids.push(await addCtr(t, n));
  const d = (await addDecl(t, bl + '-D')).id;
  await declStatus(d, 'released');
  await mkTrip({ transaction_id: t, container_id: ids[0] });
  return { t, ids };
}
let docSeq = 0;
// confirmed = a staff-confirmed empty return receipt (the only proof returned_verified accepts)
async function evidenceDoc(tx, confirmed) {
  const id = 'decadddd-0000-4000-8000-' + String(++docSeq).padStart(12, '0');
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'empty_return_receipt', $4, $5, 'r.pdf', 10, $6)`, [id, A, tx, A + '/' + tx + '/' + id + '/r.pdf', 'c'.repeat(64), U.jed]);
  if (confirmed) await q(`UPDATE public.documents SET classification = 'empty_return_receipt', classification_status = 'confirmed' WHERE id = $1`, [id]);
  return id;
}


/* ------------------------------------------------------------------ 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on review26_followups (20261216009700), schema_versions row, no BEGIN/COMMIT, down-path, every function pins search_path', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    return (/version = '20261216009700'/.test(s) && /VALUES \('20261216010100', 'collection_stage'\)/.test(s) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s)
      && /Down-path:/.test(s) && fns === 11 && pinned === 11) || J({ fns, pinned });
  });
  await check('every re-created function names its source file and marks its changed lines «CS»', () => {
    const blocks = s.split('-- from ').slice(1);
    return (blocks.length === 10 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /CS/.test(b))) || blocks.map(b => b.slice(0, 60));
  });
  const LATER_PHASES = ['20261216011100_tx_stage_actions.sql', '20261217000100_acct_opening_search.sql', '20261218000100_tx_fee_invoices.sql', '20261219000100_tx_transport.sql', '20261220000100_tx_archive_entry.sql', '20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim (up to the next section); the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nx = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nx < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nx);
    return (i > 0 && body.trim() === s.trim() && J(order) === J(migFiles()) && all.slice(0, 40000).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ------------------------------------------------------------------ 2. re-run + an existing database */
async function secExisting() {
  section('2. re-run on itself; a database with saved sets');
  const d = await freshDb(MIG);
  db = d;
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  await q(`SELECT app.seed_tx_stage_sets(o.id) FROM public.organizations o`);
  // a custom set (air) of org A whose last step holds 'closed' only
  const set = await one(`INSERT INTO public.tx_stage_sets (org_id, name_ar, mode) VALUES ($1, 'جوي', 'air') RETURNING id`, [A]);
  await q(`INSERT INTO public.tx_stage_steps (org_id, set_id, code, label_ar, sort_order, internal_codes) VALUES
           ($1, $2, 'a_go', 'تشغيل', 1, ARRAY['new','in_progress','customs_declaration','appointment','transport','empty_return','operationally_complete']),
           ($1, $2, 'a_bill', 'فوترة', 2, ARRAY['under_billing','billed']), ($1, $2, 'a_end', 'انتهت', 3, ARRAY['closed'])`, [A, set.id]);
  const t = await mkTx('jed', { bl_number: 'OLD-CLOSED' });
  await q(`UPDATE public.transactions SET operational_status = 'closed' WHERE id = $1`, [t]);
  await db.exec(fs.readFileSync(MIG_FILE, 'utf8'));
  await check('saved default sets: o_closed «منتهية» [closed] → o_collection «متابعة التحصيل» [collection, closed]; «إرجاع الفارغ»', async () => {
    const r = await q(`SELECT x.code, x.label_ar, x.internal_codes FROM public.tx_stage_steps x JOIN public.tx_stage_sets s ON s.id = x.set_id
                        WHERE s.org_id = $1 AND s.mode IS NULL ORDER BY x.sort_order`, [A]);
    return (r.length === 7 && r[6].code === 'o_collection' && r[6].label_ar === 'متابعة التحصيل' && J(r[6].internal_codes) === J(['collection', 'closed'])
      && r[3].label_ar === 'إرجاع الفارغ' && !r.some(x => x.code === 'o_closed')) || J(r);
  });
  await check('a custom set: its step holding «closed» now also holds «collection» (nothing else moves)', async () => {
    const r = await q(`SELECT code, internal_codes FROM public.tx_stage_steps WHERE set_id = $1 ORDER BY sort_order`, [set.id]);
    return (J(r.map(x => x.code)) === J(['a_go', 'a_bill', 'a_end']) && J(r[2].internal_codes) === J(['collection', 'closed']) && J(r[1].internal_codes) === J(['under_billing', 'billed'])) || J(r);
  });
  await check('a transaction closed before the file stays closed and shows inside «متابعة التحصيل»', async () => {
    const lc = await lifecycle('admin', t);
    const cur = lc.steps.filter(x => x.state === 'current')[0];
    return (lc.operational_status === 'closed' && cur && cur.code === 'o_collection' && lc.next === null) || J({ st: lc.operational_status, cur });
  });
  const before = await catalog();
  await db.exec(fs.readFileSync(MIG_FILE, 'utf8'));
  const after = await catalog();
  await check('re-run on itself: identical catalog and rows (functions, triggers, policies, sets, steps)', () => J(before) === J(after) || 'catalog changed');
  await check('status_labels: collection = 10, closed = 11, every operational_status sort unique', async () => {
    const r = await q(`SELECT code, sort FROM public.status_labels WHERE domain = 'operational_status' ORDER BY sort`);
    const sorts = r.map(x => x.sort);
    return (r.length === 11 && r[9].code === 'collection' && r[10].code === 'closed' && new Set(sorts).size === sorts.length) || J(r);
  });
  await db.close();
}

/* ------------------------------------------------------------------ 3. behaviour */
async function secBehaviour() {
  section('3. settings instead of CHECK lists; moves; lifecycle; cancel; tracking');
  await check('the CHECK lists are gone (transactions.operational_status, document_requirements.required_for_stage)', async () => {
    const r = await q(`SELECT conrelid::regclass::text t, pg_get_constraintdef(oid) d FROM pg_constraint
                        WHERE contype = 'c' AND (pg_get_constraintdef(oid) LIKE '%operational_status = ANY%' OR pg_get_constraintdef(oid) LIKE '%required_for_stage = ANY%')`);
    return r.length === 0 || J(r);
  });
  await check('an unknown stage is refused by the settings trigger (MRS_INVALID operational_status)', async () => {
    const t = await mkTx('jed', { bl_number: 'UNK-1' });
    return (await code(() => q(`UPDATE public.transactions SET operational_status = 'nope' WHERE id = $1`, [t]))) === 'MRS_INVALID operational_status'
      || 'no refusal';
  });
  await check('a stage added in the settings (status_labels) is accepted without a schema change', async () => {
    await q(`INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES ('operational_status', 'zz_test', 99, 'اختبار', 'Test', false)`);
    const t = await mkTx('jed', { bl_number: 'SET-1' });
    await q(`UPDATE public.transactions SET operational_status = 'zz_test' WHERE id = $1`, [t]);
    const ok1 = (await st(t)) === 'zz_test';
    await q(`UPDATE public.transactions SET operational_status = 'new' WHERE id = $1`, [t]);
    await q(`DELETE FROM public.status_labels WHERE domain = 'operational_status' AND code = 'zz_test'`);
    return ok1 || 'not accepted';
  });
  await check('document requirements: «collection» accepted, «new» and unknown codes refused', async () => {
    const ins = s => code(() => as('admin', `INSERT INTO public.document_requirements (org_id, document_kind, required_for_stage) VALUES ($1, 'commercial_invoice', $2)`, [A, s]));
    const r = [await ins('collection'), await ins('new'), await ins('nope')];
    await q(`UPDATE public.document_requirements SET is_active = false WHERE org_id = $1 AND required_for_stage = 'collection'`, [A]);   // not for the moves below
    return J(r) === J(['ok', 'MRS_INVALID required_for_stage', 'MRS_INVALID required_for_stage']) || J(r);
  });
  await check('the trigger function is not executable by anon / authenticated', async () => {
    const r = await one(`SELECT has_function_privilege('authenticated', 'app.tg_operational_status_known()', 'EXECUTE') a, has_function_privilege('anon', 'app.tg_operational_status_known()', 'EXECUTE') b`);
    return (r.a === false && r.b === false) || J(r);
  });
  // a transaction carried to billed (owner SQL), then the hand moves
  const t = await mkTx('jed', { bl_number: 'COLL-1' });
  await q(`UPDATE public.transactions SET operational_status = 'billed' WHERE id = $1`, [t]);
  await check('billed → «متابعة التحصيل»: refused for clearance staff (MRS_FORBIDDEN), done by the accountant (finance roles)', async () => {
    const a = await code(() => setStatus('jed', t, 'collection'));
    const b = await setStatus('acc', t, 'collection');
    return (a === 'MRS_FORBIDDEN role' && (await st(t)) === 'collection' && b) || J({ a, b, s: await st(t) });
  });
  await check('tx_lifecycle in collection: the last owner step «متابعة التحصيل» is current, next = closed (manual)', async () => {
    const lc = await lifecycle('jed', t);
    const cur = lc.steps.filter(x => x.state === 'current')[0];
    return (cur && cur.code === 'o_collection' && cur.label_ar === 'متابعة التحصيل' && lc.next && lc.next.code === 'closed' && lc.next.manual === true
      && lc.stages.length === 11) || J({ cur, next: lc.next });
  });
  await check('cancel_transaction refuses a transaction in «متابعة التحصيل» (MRS_BAD_TRANSITION billed)', async () =>
    (await code(() => rpc('admin', `SELECT public.cancel_transaction($1, 'اختبار') r`, [t]))) === 'MRS_BAD_TRANSITION billed' || 'not refused');
  await check('the automatic path never enters «متابعة التحصيل» (app.advance_tx_status from billed)', async () => {
    const t2 = await mkTx('jed', { bl_number: 'COLL-2' });
    await q(`UPDATE public.transactions SET operational_status = 'billed' WHERE id = $1`, [t2]);
    const r = await one(`SELECT app.advance_tx_status($1, 'collection', 'invoiced') s`, [t2]);
    return (r.s === 'billed' && (await st(t2)) === 'billed') || J(r);
  });
  await check('closing from collection: the accountant is refused, the admin closes it', async () => {
    const a = await code(() => setStatus('acc', t, 'closed'));
    await setStatus('admin', t, 'closed');
    return (a === 'MRS_FORBIDDEN role' && (await st(t)) === 'closed') || J({ a, s: await st(t) });
  });
  await check('billed → closed straight (collected at once) is not a stage skip: no note needed', async () => {
    const t3 = await mkTx('jed', { bl_number: 'COLL-3' });
    await q(`UPDATE public.transactions SET operational_status = 'billed' WHERE id = $1`, [t3]);
    await setStatus('admin', t3, 'closed');
    return (await st(t3)) === 'closed' || 'not closed';
  });
  await check('a transaction in billed: next = «متابعة التحصيل», manual', async () => {
    const t4 = await mkTx('jed', { bl_number: 'COLL-4' });
    await q(`UPDATE public.transactions SET operational_status = 'billed' WHERE id = $1`, [t4]);
    const lc = await lifecycle('jed', t4);
    return (lc.next && lc.next.code === 'collection' && lc.next.manual === true) || J(lc.next);
  });
  await check('legacy import: a «متابعة التحصيل» / collection row is imported as billed (invoiced), the 10 old codes unchanged', async () => {
    const r = await one(`SELECT app.li_tx_status('متابعة التحصيل') a, app.li_tx_status('collection') b, app.li_tx_status('closed') c, app.li_tx_status('تمت الفوترة') d`);
    return (r.a === 'billed' && r.b === 'billed' && r.c === 'closed' && r.d === 'billed') || J(r);
  });
  await check('a step may hold all 11 stages (the size limit follows the stages)', async () => {
    const set = await one(`INSERT INTO public.tx_stage_sets (org_id, name_ar, mode) VALUES ($1, 'كل المراحل', 'land') RETURNING id`, [A]);
    await q(`INSERT INTO public.tx_stage_steps (org_id, set_id, code, label_ar, sort_order, internal_codes)
             SELECT $1, $2, 'all_in', 'الكل', 1, array_agg(code ORDER BY sort) FROM public.status_labels WHERE domain = 'operational_status'`, [A, set.id]);
    const r = await one(`SELECT cardinality(internal_codes) n FROM public.tx_stage_steps WHERE set_id = $1`, [set.id]);
    return Number(r.n) === 11 || J(r);
  });
  await check('public_track counts the stages (no fixed 10)', async () => {
    const r = await one(`SELECT prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'public_track'`);
    return (/'stage_total', \(SELECT count\(\*\) FROM public\.status_labels s WHERE s\.domain = 'operational_status'\)/.test(r.prosrc) && !/'stage_total', 10/.test(r.prosrc)) || 'body';
  });
}

/* ================================================================== main */
(async () => {
  console.log('Marsa — «متابعة التحصيل» + stages from settings (phase 2) SQL tests (PGlite; local only)');
  await secFile();
  await secExisting();
  section('load shim + migrations + seed + fixtures');
  db = await freshDb();
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  await q(`SELECT app.seed_tx_stage_sets(o.id) FROM public.organizations o`);
  await secBehaviour();
  await check('no network call was attempted', () => fetchCalls === 0);
  await db.close();
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILURES:'); for (const f of fails) console.log('  - ' + f); console.log(`FAILED — ${nPass} passed, ${nFail} failed`); process.exit(1); }
  console.log(`OK — ${nPass} passed, 0 failed`);
})();
