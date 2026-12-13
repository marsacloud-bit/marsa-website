#!/usr/bin/env node
/*
  Marsa — manual intake into the inbox and «الوارد اليوم» (new transaction flow, phase 8, spec ج5 step 1):
  migration 20261221000100_tx_inbox_intake.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; an existing database + re-run on itself; privileges (anon, the app helpers),
  RLS (branch scope, another org, a portal client, no direct write), codes from the settings; registration (new, again, a
  duplicate of another sender recorded with its source, bytes already a document = known with the transaction masked for
  another branch, an earlier reading reused so nothing is read twice, kind hints for unread kinds only, the branch); the
  inbox storage policies; mark stored (missing object, wrong size, queued / attachment / ready); the bytes counted once; the
  reading queue (claim lease, expiry, n ≤ 3, branch scope, quota / budget, the lease holder, foreign / wrong-bytes readings
  refused, staff kind kept, failed + retry, daily_cap requeue); the suggestion (container → B/L → declaration → importer →
  new, open before closed, several → choose, closed only → choose, another branch masked, file-name numbers); NO write
  before the confirmation; inbox_confirm per kind (doc batch draft created / reused and never approved, declaration
  approved or B/L mismatch → decl_review, appointment approved into the transport keys, fee invoice → fee_read, attach
  mode, stale version, idempotent replay, a role refusal of a writer caught with the document kept, the same bytes
  already a document, the source recorded on the documents row, the reading linked, the bytes not counted again);
  «معاملة جديدة» → awaiting_tx → the batch's transaction → doc_batch suggestion → confirm; hide never deletes; retry; the
  list / counts / get; documents_path_chk + the inbox guard; convert_delete_tables; the test-data cleanup; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-inbox-intake-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261221000100_tx_inbox_intake.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);
const PREV = '20261220000100_tx_archive_entry.sql';

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-inbox-intake-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org "blue-sea"
const B = '7b500000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = '7b500000-0000-4000-8000-0000000000b1';
const CL_B = '7b500000-0000-4000-8000-0000000000b3';
const CL_T = '7b500000-0000-4000-8000-0000000000c1';         // «تجريبي — » client of A
const CL_F = '7b500000-0000-4000-8000-0000000000c2';         // client of A with a Fasah importer number
const CL_G = '7b500000-0000-4000-8000-0000000000c3';         // client of A with a Fasah importer number and two open transactions
const U = {
  admin: '7b5f0000-0000-4000-8000-000000000001',   // admin of A (org-wide)
  jed: '7b5f0000-0000-4000-8000-000000000002',     // clearance_staff of A, JED (triage + ops + transport writer)
  trJ: '7b5f0000-0000-4000-8000-000000000003',     // transport_staff of A, JED (triage, not an ops writer)
  acc: '7b5f0000-0000-4000-8000-000000000004',     // accountant of A (org-wide)
  dmm: '7b5f0000-0000-4000-8000-000000000005',     // clearance_staff of A, DMM only
  portal: '7b5f0000-0000-4000-8000-000000000006',  // client user of CLIENT_A
  staffB: '7b5f0000-0000-4000-8000-000000000007',  // admin of B
  jed2: '7b5f0000-0000-4000-8000-000000000009'     // a second clearance_staff of A, JED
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
async function code(fn) {
  try { await fn(); return 'ok'; } catch (e) {
    const m = e.message || '';
    if (/^MRS_/.test(m)) return m + (e.detail ? ' ' + e.detail : '');
    let x = m.match(/violates check constraint "([^"]+)"/); if (x) return 'chk:' + x[1];
    x = m.match(/violates foreign key constraint "([^"]+)"/); if (x) return 'fk:' + x[1];
    if (/row-level security/.test(m)) return 'rls';
    if (/permission denied/.test(m)) return 'perm';
    return errText(e);
  }
}
const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
async function withDb(d, fn) { const saved = db; db = d; try { return await fn(); } finally { db = saved; } }
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
let shaSeq = 0;
const sha = () => crypto.createHash('sha256').update('inbox-file-' + (++shaSeq)).digest('hex');
function isoCtr(prefix, serial6) {
  const map = {}; let v = 10;
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { if (v % 11 === 0) v++; map[ch] = v++; }
  const s = prefix + serial6;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (/[A-Z]/.test(s[i]) ? map[s[i]] : Number(s[i])) * Math.pow(2, i);
  return s + String((sum % 11) % 10);
}
let ctrSeq = 0, blSeq = 0, declSeq = 0;
const ctrNo = () => isoCtr('TSTU', String(500000 + (++ctrSeq)).slice(-6));
const blNo = () => 'TESTBLINB' + (100 + (++blSeq));
const declNo = () => String(8200000 + (++declSeq));

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@inb.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.jed}','jed'),('${U.trJ}','trj'),('${U.acc}','acc'),('${U.dmm}','dmm'),('${U.portal}','portal'),
      ('${U.staffB}','staffb'),('${U.jed2}','jed2')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@inb.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'inb-org-b', 'مؤسسة ب', 'INB org B', 'INB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone, fasah_importer_no) VALUES
    ('${CL_B}', '${B}', 'business', 'عميل ب', 'Client B Co', '0509980001', NULL),
    ('${CL_T}', '${A}', 'business', 'تجريبي — مؤسسة الوارد', 'Test Inbox Trading', '0509980002', NULL),
    ('${CL_F}', '${A}', 'business', 'شركة فسح للوارد', 'Fasah Inbox Co', '0509980003', '7009876543'),
    ('${CL_G}', '${A}', 'business', 'شركة المستورد المزدوج', 'Twin Importer Co', '0509980004', '7005550001');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.trJ}', '${A}', '${JED}', 'transport_staff'),
    ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin'),
    ('${U.jed2}', '${A}', '${JED}', 'clearance_staff');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;

/* ------------------------------------------------------------------ the inbox flow helpers */
const register = (who, files, p, org) => rpc(who || 'jed', `SELECT public.inbox_register_files($1, $2) r`,
  [org || A, Object.assign({ via: 'drop', files }, p || {})]);
const markStored = (who, id) => rpc(who || 'jed', `SELECT public.inbox_mark_stored($1) r`, [id]);
const claim = (who, n, org) => rpc(who || 'jed', `SELECT public.inbox_claim($1, $2) r`, [org || A, n ? { n } : {}]);
const result = (who, id, p) => rpc(who || 'jed', `SELECT public.inbox_file_result($1, $2) r`, [id, p]);
const getItem = (who, id) => rpc(who || 'jed', `SELECT public.inbox_get($1) r`, [id]);
const confirm = (who, id, p) => rpc(who || 'jed', `SELECT public.inbox_confirm($1, $2) r`, [id, p]);
const list = (who, f, org) => rpc(who || 'jed', `SELECT public.inbox_list($1, $2) r`, [org || A, f || {}]);
const itemRow = id => one(`SELECT * FROM public.inbox_items WHERE id = $1`, [id]);

// the upload through the inbox insert policy, as the registering user (metadata.size = the real byte size)
async function upload(who, pathName, size) {
  await as(who, `INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('documents', $1, $2, $3)`,
    [pathName, U[who], J({ size: size, mimetype: 'application/pdf' })]);
}
// a saved reading (what the reading queue saves: an unlinked, pending ai-doc-v3 reading)
async function reading(o) {
  const usage = (await one(`INSERT INTO app.ai_usage (org_id, user_id, purpose, status, model, reserved_usd, cost_usd, input_tokens, output_tokens, settled_at)
                            VALUES ($1, $2, 'doc_extract', 'ok', 'claude-opus-5-5', 0.48, 0.01, 10, 10, now()) RETURNING id`, [o.org || A, U[o.by || 'jed']])).id;
  return (await one(`INSERT INTO public.document_extractions (org_id, transaction_id, doc_type, source_name, source_sha256, engine, languages,
                       raw_text, extracted_fields, line_items, created_by, ai_usage_id, ai_detail)
                     VALUES ($1, NULL, $2, 'doc.pdf', $3, 'claude-opus-5-5', 'auto', 'x', $4, $5, $6, $7, $8) RETURNING id`,
    [o.org || A, o.kind, o.sha, J(o.fields || {}), J(o.items || []), U[o.by || 'jed'], usage, J(o.detail)])).id;
}
const det = (type, ctrs, extra) => Object.assign({ prompt_version: 'ai-doc-v3', detected_type: type, doc_type: type,
  containers: (ctrs || []).map(c => ({ container_number: c, size_type: '40HC', gross_weight: 1200 })), fields: [], warnings: [] }, extra || {});
const R = {
  bl: x => ({ kind: 'bill_of_lading', fields: { bl_number: x.bl, vessel: 'MSC TEST', voyage: '001A', port_of_loading: 'Shanghai',
    port_of_discharge: 'Jeddah Islamic Port', consignee: 'TEST INBOX TRADING', shipper: 'SHANGHAI SUPPLIER LTD', gross_weight: '1200',
    packages_count: '40', goods_description: 'Brake pads', container_numbers: (x.ctrs || []).join(', ') }, detail: det('bill_of_lading', x.ctrs) }),
  inv: x => ({ kind: 'commercial_invoice', fields: { invoice_number: 'INV-' + x.bl, invoice_date: '2026-12-01', supplier_name: 'SHANGHAI SUPPLIER LTD',
    buyer_name: 'TEST INBOX TRADING', currency: 'USD', total: '5000', bl_number: x.bl, invoice_type: 'C&F' },
    items: [{ description: 'Brake pads', hs_code: '870830', quantity: 40, unit: 'CARTON', unit_price: 125, amount: 5000 }], detail: det('commercial_invoice') }),
  pk: () => ({ kind: 'packing_list', fields: { packing_list_number: 'PL-1', packing_list_date: '2026-12-02', packages_count: '40', gross_weight: '1200' },
    items: [{ description: 'Brake pads', packages: 40, gross_weight: 1200 }], detail: det('packing_list') }),
  cd: x => ({ kind: 'customs_declaration', fields: Object.assign({ declaration_number: x.decl, declaration_type: 'import', declaration_status: 'released',
    declaration_date: '2026-12-05', declaration_date_hijri: '1448/06/15', vessel: 'MSC TEST', country_of_origin: 'الصين',
    container_numbers: (x.ctrs || []).join(', '), importer_name_ar: 'تجريبي — مؤسسة الوارد', invoice_number: 'INV-' + x.bl, total: '5000', currency: 'USD',
    bl_number: x.bl, invoice_type: 'C&F' }, x.importerNo ? { importer_no: x.importerNo } : {}),
    items: [{ description: 'فحمات فرامل', hs_code: '870830', quantity: 40, unit: 'كرتون', amount: 5000, origin_country: 'الصين' }],
    detail: det('customs_declaration', x.ctrs, { warnings: [{ source: 'server', code: 'archive_stage_prepared' }],
      declaration: { type_evidence: 'بيان استيراد', status_raw: 'released', bl_raw: x.bl, bl_candidates: x.bl ? [x.bl] : [], bl_rtl_affected: false,
        date_printed: '2026-12-05', date_from_hijri: '2026-12-05', hijri_supported: true } }) }),
  appt: x => ({ kind: 'appointment', fields: { appointment_at: '2026-12-15T09:30:00+03:00' },
    detail: { prompt_version: 'ai-doc-v3', detected_type: 'appointment_ticket', doc_type: 'appointment', fields: [], warnings: [],
      appointment: { appointment_at: '2026-12-15T09:30:00+03:00', container_no: x.ctr, movement_type: x.movement || 'full_exit', truck_plate: '1234ABC',
        driver_name: 'سالم', exit: { container_number: x.ctr, bl_number: x.bl || null, declaration_number: x.decl || null } } } })
};
// one file: registered → uploaded → stored → (a read kind) read by the queue with its saved reading
async function addItem(o) {
  const s = o.sha || sha();
  const size = o.size || 1000 + shaSeq;
  const who = o.by || 'jed';
  const reg = (await register(who, [{ client_key: 'k' + shaSeq, name: o.name || 'file-' + shaSeq + '.pdf', mime: o.mime || 'application/pdf',
    size, sha256: s, kind_hint: o.hint }], { via: o.via || 'drop', branch_id: o.branch }))[0];
  if (reg.state !== 'registered' || reg.again) return Object.assign({ sha: s, size }, reg);
  await upload(who, reg.storage_path, size);
  const st = await markStored(who, reg.item_id);
  let ext = null, res = null;
  if (o.read && st.state === 'queued') {
    ext = await reading(Object.assign({ sha: s, by: who }, o.read));
    await q(`UPDATE public.inbox_items SET state = 'reading', lease_by = $2, lease_until = now() + interval '10 minutes' WHERE id = $1`, [reg.item_id, U[who]]);
    res = await result(who, reg.item_id, { outcome: 'read', kind: o.read.kind, extraction_id: ext, declaration_stage: o.stage,
      meta: o.meta || {}, page_types: [{ page: 1, kind: o.read.kind }] });
  }
  const it = await itemRow(reg.item_id);
  return Object.assign({}, reg, { sha: s, size, ext, stored: st, res, row: it, version: await ver(reg.item_id) });
}
const ver = async id => (await one(`SELECT app.inbox_version(i) v FROM public.inbox_items i WHERE i.id = $1`, [id])).v;
// a transaction (as the owner) with its containers
async function mkTx(o) {
  const t = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, bl_number, declaration_no)
                       VALUES ($1, $2, $3, 'import', 'sea', $4, $5) RETURNING id, ref`, [o.org || A, o.branch || JED, o.client || CL_T, o.bl || null, o.decl || null]);
  for (const c of o.ctrs || []) await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3)`, [o.org || A, t.id, c]);
  if (o.closed) await q(`UPDATE public.transactions SET operational_status = 'closed' WHERE id = $1`, [t.id]);
  return t;
}

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on 20261220000100, schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, 12 public RPCs SECURITY DEFINER', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261220000100'/.test(s) && /VALUES \('20261221000100', 'tx_inbox_intake'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned && fns >= 35
      && pub.length === 12 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('the header says the shared e-mail is NOT connected and no Edge Function is redeployed; no mailbox / WhatsApp / Drive object', () =>
    (/shared e-mail is NOT connected/.test(s) && /No Edge Function change and no redeploy/.test(s) && !/msg_channels|inbox_sync|google|drive_/i.test(s.replace(/Google Drive/g, '')))
      || 'header');
  await check('re-created functions name their source and mark the changed lines «IB»; English comments only', () => {
    const blocks = s.split(/\n-- from (?=20\d{12}_)/).slice(1);
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l));
    return (blocks.length === 2 && blocks.every(b => /^20261220000100_tx_archive_entry\.sql \(latest\)/.test(b) && /-- IB/.test(b)) && comments.length === 0)
      || J({ n: blocks.length, comments: comments.slice(0, 3) });
  });
  await check('the re-created bodies are their phase 7 sources plus the «IB» lines only', () => {
    const src = (f, name) => {
      const t = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      const i = t.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
      const o = t.indexOf('AS $$', i) + 5;
      return t.slice(i, t.indexOf('$$', o)).split('\n');
    };
    const bad = [];
    for (const name of ['app.g7_tg_storage_enforced', 'app.convert_delete_tables']) {
      const a = src(PREV, name), b = src(MIG, name);
      const extra = b.filter(l => !a.includes(l)), lost = a.filter(l => !b.includes(l));
      if (!extra.every(l => /-- IB/.test(l)) || lost.length) bad.push({ name, extra: extra.filter(l => !/-- IB/.test(l)), lost });
    }
    // documents_path_chk: the phase 7 clauses kept (the «AR» marks dropped), one inbox clause added
    const chk = s.slice(s.indexOf('ADD CONSTRAINT documents_path_chk'), s.indexOf(');', s.indexOf('ADD CONSTRAINT documents_path_chk')));
    if (!/source = 'import' AND source_ref = 'arc:'/.test(chk) || (chk.match(/-- IB/g) || []).length !== 2 || !/'inb:' \|\| id::text/.test(chk)) bad.push('path_chk');
    return bad.length === 0 || J(bad);
  });
  const LATER_PHASES = ['20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nxt = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nxt < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nxt);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, 40000).includes('Then supabase/migrations/' + MIG)) || 'all';
  });
}

/* ================================================================== 2. an existing database + re-run */
async function catalog() {
  const fns = await q(`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig,
                              md5(p.prosrc) h, coalesce(p.proacl::text, '') acl, p.prosecdef d, coalesce(p.proconfig::text, '') c
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('app','public') ORDER BY 1`);
  const idx = (await q(`SELECT indexname || ':' || md5(indexdef) x FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`)).map(x => x.x);
  const con = (await q(`SELECT conrelid::regclass::text || '.' || conname || ':' || md5(pg_get_constraintdef(oid)) x FROM pg_constraint
                         WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).map(x => x.x);
  const cols = (await q(`SELECT table_schema || '.' || table_name || '.' || column_name x FROM information_schema.columns
                          WHERE table_schema IN ('public','app') ORDER BY 1`)).map(x => x.x);
  const pol = (await q(`SELECT schemaname || '.' || tablename || '.' || policyname || ':' || md5(coalesce(qual, '') || coalesce(with_check, '')) x
                          FROM pg_policies ORDER BY 1`)).map(x => x.x);
  const trg = (await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar x FROM public.status_labels ORDER BY 1`)).map(x => x.x);
  const docs = await q(`SELECT id, storage_path FROM public.documents ORDER BY id`);
  return { fns, idx, con, cols, pol, trg, labels, docs };
}
async function secExisting() {
  section('2. an existing database (documents, archive documents); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const tx = (await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, bl_number) VALUES ($1, $2, $3, 'import', 'sea', 'TESTBLINBEX1') RETURNING id`, [A, JED, CLIENT_A])).id;
    const docId = '7b5d0000-0000-4000-8000-000000000001';
    await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
             VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6)`, [docId, A, tx, A + '/' + tx + '/' + docId + '/x.pdf', sha(), U.jed]);
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('an existing document keeps its row (the widened path check validates it); the inbox is empty', async () => {
      const r = await num(`SELECT count(*) n FROM public.documents WHERE id = $1`, [docId]);
      const i = await num(`SELECT count(*) n FROM public.inbox_items`);
      return (r === 1 && i === 0) || J({ r, i });
    });
    const c1 = await catalog();
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    const c2 = await catalog();
    await check('re-run on itself: identical catalog (functions + privileges, indexes, constraints, columns, policies, triggers, labels, rows)', () => {
      const diff = Object.keys(c1).filter(k => J(c1[k]) !== J(c2[k]));
      return diff.length === 0 || 'differs: ' + diff.join(', ');
    });
  });
  await d.close();
}

/* ================================================================== 3. privileges + RLS */
const RPCS = ['inbox_register_files', 'inbox_mark_stored', 'inbox_claim', 'inbox_file_result', 'inbox_list', 'inbox_get', 'inbox_counts',
  'inbox_set_kind', 'inbox_confirm', 'inbox_new_transaction', 'inbox_hide', 'inbox_retry'];
async function secPriv() {
  section('3. privileges, RLS, settings');
  await check('the 12 RPCs: SECURITY DEFINER, search_path pinned, executable by authenticated only (not anon / public / service_role)', async () => {
    const r = await q(`SELECT p.proname, p.prosecdef d, coalesce(p.proconfig::text, '') c, has_function_privilege('authenticated', p.oid, 'EXECUTE') au,
                              has_function_privilege('anon', p.oid, 'EXECUTE') an, has_function_privilege('service_role', p.oid, 'EXECUTE') sr
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY ($1)`, [RPCS]);
    return (r.length === RPCS.length && r.every(x => x.d && /search_path=/.test(x.c) && x.au && !x.an && !x.sr)) || J(r.filter(x => !(x.d && x.au && !x.an && !x.sr)));
  });
  await check('the app.inbox_* helpers (+ extraction_numbers, the guards) are not executable by authenticated / anon / service_role; a direct call → permission denied', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND (p.proname LIKE 'inbox\\_%' OR p.proname IN ('extraction_numbers','tg_inbox_codes','tg_documents_inbox_guard','convert_delete_tables'))
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('service_role', p.oid, 'EXECUTE'))`);
    const n = await num(`SELECT count(*) n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname LIKE 'inbox\\_%'`);
    const c1 = await code(() => as('admin', `SELECT app.inbox_suggest($1, '{}'::jsonb, NULL, NULL)`, [A]));
    return (r.length === 0 && n >= 18 && c1 === 'perm') || J({ r, n, c1 });
  });
  await check('anon cannot call the RPCs nor read the table', async () => {
    const a = await code(() => as('anon', `SELECT public.inbox_list($1, '{}')`, [A]));
    const b = await code(() => as('anon', `SELECT count(*) FROM public.inbox_items`));
    return (a === 'perm' && b === 'perm') || J({ a, b });
  });
  await check('the table: RLS on, anon nothing, authenticated SELECT only; triggers (codes, touch, audit on insert + business updates, storage bytes); no DELETE grant', async () => {
    const t = await one(`SELECT c.relrowsecurity r FROM pg_class c WHERE c.oid = 'public.inbox_items'::regclass`);
    const g = await q(`SELECT grantee, privilege_type FROM information_schema.role_table_grants
                        WHERE table_schema = 'public' AND table_name = 'inbox_items' AND grantee IN ('anon','authenticated')`);
    const trg = (await q(`SELECT t.tgname x FROM pg_trigger t WHERE t.tgrelid = 'public.inbox_items'::regclass AND NOT t.tgisinternal ORDER BY 1`)).map(x => x.x);
    const docTrg = (await q(`SELECT t.tgname x FROM pg_trigger t WHERE t.tgrelid = 'public.documents'::regclass AND NOT t.tgisinternal`)).map(x => x.x);
    return (t.r && g.length === 1 && g[0].grantee === 'authenticated' && g[0].privilege_type === 'SELECT'
      && J(trg) === J(['trg_audit', 'trg_audit_ins', 'trg_codes', 'trg_g7_storage', 'trg_touch']) && docTrg.includes('trg_inbox_guard') && docTrg.includes('trg_archive_guard'))
      || J({ t, g, trg, docTrg });
  });
  await check('settings, never CHECK lists: the source / via / state / match_by / follow_up / new-transaction kinds are status_labels rows (ar + en, staff only); a code outside them is refused by the trigger', async () => {
    const r = await q(`SELECT domain, count(*)::int n, bool_and(label_ar <> '' AND label_en <> '' AND NOT client_visible) ok FROM public.status_labels
                        WHERE domain LIKE 'inbox\\_%' GROUP BY 1 ORDER BY 1`);
    const m = Object.fromEntries(r.map(x => [x.domain, x.n]));
    const chk = await q(`SELECT conname FROM pg_constraint WHERE conrelid = 'public.inbox_items'::regclass AND contype = 'c'
                          AND pg_get_constraintdef(oid) ~ '\\m(source|via|state) = ANY'`);
    const k = (await one(`SELECT app.inbox_new_tx_kinds() k`)).k;
    return (m.inbox_source === 3 && m.inbox_via === 8 /* + mailbox (20261222000100) */ && m.inbox_item_state === 12 && m.inbox_match_by === 6 && m.inbox_follow_up === 6 && m.inbox_new_tx_kinds === 3
      && r.every(x => x.ok) && chk.length === 0 && J(k) === J(['bill_of_lading', 'commercial_invoice', 'packing_list'])) || J({ r, chk, k });
  });
  await check('the inbox_items policy spells the message read roles (the API roles cannot run app.msg_read_roles)', async () => {
    const p = await one(`SELECT qual FROM pg_policies WHERE tablename = 'inbox_items' AND policyname = 'inbox_items_select'`);
    return (/has_branch_role/.test(p.qual) && /supervisor/.test(p.qual) && !/msg_read_roles/.test(p.qual)) || p.qual;
  });
}

/* ================================================================== 4. registration + storage */
let REG1;
async function secRegister() {
  section('4. registration, storage policies, mark stored');
  const s1 = sha();
  await check('register: a row per file at <org>/inbox/<item>/<safe name>; state registered; source manual + via + created_by recorded; audited; the branch is the caller\'s only branch', async () => {
    REG1 = (await register('jed', [{ client_key: 'c1', name: 'بوليصة.pdf', mime: 'application/pdf', size: 1234, sha256: s1 }], { via: 'paste' }))[0];
    const r = await itemRow(REG1.item_id);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'inbox_items' AND row_id = $1`, [REG1.item_id]);
    return (REG1.client_key === 'c1' && REG1.state === 'registered' && REG1.storage_path === A + '/inbox/' + REG1.item_id + '/_.pdf' && REG1.again === false
      && REG1.known === null && r.source === 'manual' && r.via === 'paste' && r.created_by === U.jed && r.branch_id === JED && r.name === 'بوليصة.pdf'
      && r.stored_at === null && a === 1) || J({ REG1, r, a });
  });
  await check('register again (same caller, not uploaded yet) → the same row (the upload resumes); no new row', async () => {
    const again = (await register('jed', [{ client_key: 'c1', name: 'renamed.pdf', size: 1234, sha256: s1 }]))[0];
    const n = await num(`SELECT count(*) n FROM public.inbox_items WHERE sha256 = $1`, [s1]);
    return (again.item_id === REG1.item_id && again.again === true && n === 1) || J({ again, n });
  });
  await check('the same bytes from another sender while the first upload never finished → the SAME row handed over (audited), never a duplicate of a file with no bytes; handed back the same way', async () => {
    const h = (await register('jed2', [{ client_key: 'd1', name: 'copy.pdf', size: 1234, sha256: s1 }], { via: 'share' }))[0];
    const r = await itemRow(h.item_id);
    const n = await num(`SELECT count(*) n FROM public.inbox_items WHERE sha256 = $1`, [s1]);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'inbox_items' AND row_id = $1`, [REG1.item_id]);
    const back = (await register('jed', [{ client_key: 'c1', name: 'بوليصة.pdf', size: 1234, sha256: s1 }], { via: 'paste' }))[0];
    const r2 = await itemRow(REG1.item_id);
    return (h.item_id === REG1.item_id && h.again === true && h.state === 'registered' && h.dup_of === null && r.created_by === U.jed2 && r.via === 'share'
      && n === 1 && a === 2 && back.item_id === REG1.item_id && r2.created_by === U.jed && r2.via === 'paste') || J({ h, r, n, a, back, r2 });
  });
  await check('an upload window that passed (24 h) → the row is handed over with a fresh window, so the upload can still happen', async () => {
    const s = sha();
    const o = (await register('jed', [{ name: 'late.pdf', size: 321, sha256: s, mime: 'application/pdf' }]))[0];
    await q(`UPDATE public.inbox_items SET created_at = now() - interval '30 hours' WHERE id = $1`, [o.item_id]);
    const st = (await one(`SELECT app.inbox_item_json(i, false) ->> 'display' d FROM public.inbox_items i WHERE id = $1`, [o.item_id])).d;
    const a2 = (await register('jed', [{ name: 'late.pdf', size: 321, sha256: s }]))[0];
    const r = await itemRow(o.item_id);
    await upload('jed', o.storage_path, 321);
    const m = await markStored('jed', o.item_id);
    return (st === 'not_stored' && a2.item_id === o.item_id && a2.again === true && new Date(r.created_at) > new Date(Date.now() - 3600e3) && m.state === 'queued')
      || J({ st, a2, r, m });
  });
  await check('register refuses: a read kind as a name hint, a bad hash, a size over 25 MB, more than 200 files, a bad via, unknown keys; DMM staff on JED, org B, a portal client', async () => {
    const h = await code(() => register('jed', [{ name: 'x.pdf', size: 10, sha256: sha(), kind_hint: 'bill_of_lading' }]));
    const s = await code(() => register('jed', [{ name: 'x.pdf', size: 10, sha256: 'abc' }]));
    const z = await code(() => register('jed', [{ name: 'x.pdf', size: 26214401, sha256: sha() }]));
    const many = await code(() => register('jed', Array.from({ length: 201 }, () => ({ name: 'x.pdf', size: 10, sha256: sha() }))));
    const v = await code(() => register('jed', [{ name: 'x.pdf', size: 10, sha256: sha() }], { via: 'telepathy' }));
    const k = await code(() => register('jed', [{ name: 'x.pdf', size: 10, sha256: sha(), secret: 1 }]));
    const d = await code(() => register('dmm', [{ name: 'x.pdf', size: 10, sha256: sha() }], { branch_id: JED }));
    const b = await code(() => register('staffB', [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    const p = await code(() => register('portal', [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    return (h === 'MRS_INVALID kind_hint' && s === 'MRS_INVALID sha256' && /MRS_(INVALID|TOO_LONG|TOO_LARGE)/.test(z) && many === 'MRS_INVALID files'
      && v === 'MRS_INVALID via' && /MRS_INVALID/.test(k) && d === 'MRS_FORBIDDEN branch' && b === 'MRS_FORBIDDEN role' && p === 'MRS_FORBIDDEN role')
      || J({ h, s, z, many, v, k, d, b, p });
  });
  await check('an org-wide admin with two branches names the branch (MRS_REQUIRED branch_id); with branch_id the row is in that branch', async () => {
    const r1 = await code(() => register('admin', [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    const r2 = (await register('admin', [{ name: 'x.pdf', size: 10, sha256: sha() }], { branch_id: DMM }))[0];
    return (r1 === 'MRS_REQUIRED branch_id' && (await itemRow(r2.item_id)).branch_id === DMM) || J({ r1, r2 });
  });
  await check('storage: the registering user uploads once into the registered path; another user / path / a second upload refused', async () => {
    const other = await code(() => upload('jed2', REG1.storage_path, 1234));
    const wrong = await code(() => upload('jed', A + '/inbox/' + crypto.randomUUID() + '/x.pdf', 10));
    await upload('jed', REG1.storage_path, 1234);
    await markStored('jed', REG1.item_id);
    const second = await code(() => upload('jed', REG1.storage_path + 'x', 1234));
    return (other === 'rls' && wrong === 'rls' && second === 'rls') || J({ other, wrong, second });
  });
  await check('the same bytes from another sender (any way) once stored → a duplicate pointer row: who and how recorded, dup_of the original, nothing to upload', async () => {
    const dup = (await register('jed2', [{ client_key: 'd1', name: 'copy.pdf', size: 1234, sha256: s1 }], { via: 'share' }))[0];
    const r = await itemRow(dup.item_id);
    const up = await code(() => upload('jed2', dup.storage_path, 1234));
    const ms = await code(() => markStored('jed2', dup.item_id));
    return (dup.state === 'duplicate' && dup.dup_of === REG1.item_id && r.created_by === U.jed2 && r.via === 'share' && r.source === 'manual'
      && up === 'rls' && ms === 'MRS_INBOX_STATE duplicate') || J({ dup, r, up, ms });
  });
  await check('storage read: the branch staff (and org-wide staff) read the inbox object; DMM staff / org B / a portal client do not', async () => {
    const n = who => as(who, `SELECT count(*) n FROM storage.objects WHERE name = $1`, [REG1.storage_path]).then(r => Number(r[0].n));
    const [j, a, d, b, p] = [await n('jed'), await n('acc'), await n('dmm'), await n('staffB'), await n('portal')];
    return (j === 1 && a === 1 && d === 0 && b === 0 && p === 0) || J({ j, a, d, b, p });
  });
  await check('mark stored: no object → MRS_INBOX_NOT_STORED; another size → MRS_INVALID size_bytes; then queued (pdf) / attachment (a hint, a medium not read, too large); idempotent', async () => {
    const a = (await register('jed', [{ name: 'a.pdf', size: 100, sha256: sha(), mime: 'application/pdf' }]))[0];
    const none = await code(() => markStored('jed', a.item_id));
    await upload('jed', a.storage_path, 99);
    const size = await code(() => markStored('jed', a.item_id));
    const h = await addItem({ name: 'إذن تسليم.pdf', hint: 'delivery_order' });
    const x = await addItem({ name: 'sheet.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const big = await addItem({ name: 'big.pdf', size: 22000000 });
    const ok = await addItem({ name: 'scan.pdf' });
    const st2 = await markStored('jed', ok.item_id);
    return (none === 'MRS_INBOX_NOT_STORED' && size === 'MRS_INVALID size_bytes' && h.stored.state === 'attachment' && h.stored.kind === 'delivery_order'
      && h.stored.kind_source === 'name' && x.stored.state === 'attachment' && x.row.meta.warnings[0] === 'not_readable' && big.row.meta.warnings[0] === 'too_large'
      && ok.stored.state === 'queued' && st2.state === 'queued' && st2.display === 'reading') || J({ none, size, h: h.stored, x: x.row.meta, big: big.row.meta, ok: ok.stored.state });
  });
  await check('the bytes are counted once on inbox_items when the upload is confirmed (registration, a duplicate and a known row count nothing)', async () => {
    const cnt = () => num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const before = await cnt();
    const s = sha();
    const r1 = (await register('jed', [{ name: 'c1.pdf', size: 777, sha256: s }]))[0];
    const mid = await cnt();
    await upload('jed', r1.storage_path, 777);
    await markStored('jed', r1.item_id);
    await markStored('jed', r1.item_id);
    await register('jed2', [{ name: 'c2.pdf', size: 777, sha256: s }]);
    const after = await cnt();
    return (mid === before && after - before === 777) || J({ before, mid, after });
  });
  await check('register: no room left in the plan\'s storage (counted + inbox / archive files not yet stored + this file) → MRS_PLAN_LIMIT storage_mb before any upload', async () => {
    const used = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const pend = await num(`SELECT coalesce(sum(size_bytes), 0) n FROM public.inbox_items WHERE org_id = $1 AND stored_at IS NULL AND hidden_at IS NULL AND dup_of IS NULL AND known_document_id IS NULL`, [A]);
    const mb = Math.ceil((used + pend) / 1048576) + 1;
    const saved = await one(`SELECT org_id, limit_overrides FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    await q(`INSERT INTO public.org_subscriptions (org_id, plan_code, status, period_start, limit_overrides) VALUES ($1, 'pilot', 'active', current_date, $2)
             ON CONFLICT (org_id) DO UPDATE SET limit_overrides = EXCLUDED.limit_overrides`, [A, J({ storage_mb: mb })]);
    const big = await code(() => register('jed', [{ name: 'huge.pdf', size: 2 * 1048576, sha256: sha() }]));
    const small = await code(() => register('jed', [{ name: 'small.pdf', size: 1000, sha256: sha() }]));
    if (saved) await q(`UPDATE public.org_subscriptions SET limit_overrides = $2 WHERE org_id = $1`, [A, J(saved.limit_overrides)]);
    else await q(`DELETE FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    return (big === 'MRS_PLAN_LIMIT storage_mb' && small === 'ok') || J({ big, small, mb });
  });
}

/* ================================================================== 5. reading queue */
async function secQueue() {
  section('5. the reading queue: claim, lease, quota, results, kind, retry');
  // the queue of org A (JED) before: everything queued so far is cleared out of the way
  await q(`UPDATE public.inbox_items SET state = 'failed', last_error = 'setup' WHERE org_id = $1 AND state IN ('queued','reading')`, [A]);
  const items = [];
  for (let i = 0; i < 5; i++) items.push(await addItem({ name: 'q' + i + '.pdf' }));
  const dmmItem = await addItem({ name: 'dmm.pdf', by: 'dmm' });
  let c1;
  await check('claim: ≤ 3 per call, the oldest queued stored items of the caller\'s branches, a 10 minute lease; the shape of archive_claim (file_id)', async () => {
    c1 = await claim('jed', 3);
    const rows = await q(`SELECT state, lease_by FROM public.inbox_items WHERE id = ANY ($1)`, [c1.files.map(x => x.file_id)]);
    const bad = await code(() => claim('jed', 4));
    return (c1.files.length === 3 && c1.files[0].file_id === items[0].item_id && c1.files[0].item_id === items[0].item_id && c1.daily_remaining >= 3
      && rows.every(x => x.state === 'reading' && x.lease_by === U.jed) && !c1.files.some(f => f.file_id === dmmItem.item_id)
      && /MRS_(INVALID|TOO_LARGE|TOO_LONG)/.test(bad)) || J({ c1, rows, bad });
  });
  await check('another user claims the rest only (no item twice, never another branch\'s); an expired lease goes back to the queue; DMM staff claims its own item only', async () => {
    const c2 = await claim('jed2', 3);
    await q(`UPDATE public.inbox_items SET lease_until = now() - interval '1 minute' WHERE id = $1`, [c1.files[0].file_id]);
    const c3 = await claim('jed2', 3);
    const d = await claim('dmm', 3);
    return (c2.files.length === 2 && !c2.files.some(x => c1.files.some(y => y.file_id === x.file_id)) && c3.files.length === 1
      && c3.files[0].file_id === c1.files[0].file_id && d.files.length === 1 && d.files[0].file_id === dmmItem.item_id) || J({ c2: c2.files, c3: c3.files, d: d.files });
  });
  await check('file_result: only the lease holder (MRS_INBOX_LEASE); a reading of other bytes / another org / another kind refused; meta keys checked; a read kind → ready with its numbers', async () => {
    const f = c1.files[1];
    const notMine = await code(() => result('jed2', f.file_id, { outcome: 'read', kind: 'other' }));
    const wrongSha = await reading(Object.assign({ sha: sha() }, R.inv({ bl: 'TESTBLX' })));
    const w1 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: wrongSha }));
    const foreign = await reading(Object.assign({ sha: f.sha256, org: B, by: 'staffB' }, R.inv({ bl: 'TESTBLX' })));
    const w2 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: foreign }));
    const blX = blNo(), cX = ctrNo();
    const kindX = await reading(Object.assign({ sha: f.sha256 }, R.bl({ bl: blX, ctrs: [cX] })));
    const w3 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: kindX }));
    const need = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'packing_list' }));
    const meta = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'other', meta: { numbers: { containers: ['X'] } } }));
    const ok = await result('jed', f.file_id, { outcome: 'read', kind: 'bill_of_lading', extraction_id: kindX, usage_id: crypto.randomUUID(),
      meta: { importer_no: '7001', corrections: [{ field: 'bl_number', from: 'x', to: blX }] } });
    return (notMine === 'MRS_INBOX_LEASE' && w1 === 'MRS_INVALID extraction_id' && w2 === 'MRS_INVALID extraction_id' && w3 === 'MRS_INVALID extraction_id'
      && need === 'MRS_REQUIRED extraction_id' && /MRS_INVALID/.test(meta) && ok.file.state === 'ready' && ok.file.kind_source === 'ai'
      && J(ok.file.numbers.containers) === J([cX]) && J(ok.file.numbers.bls) === J([blX]) && ok.file.meta.numbers.containers[0] === cX
      && ok.file.meta.corrections.length === 1 && typeof ok.progress.ready === 'number') || J({ notMine, w1, w2, w3, need, meta, ok: ok.file });
  });
  await check('an unread kind and a final declaration become attachments (no reading needed); a failure keeps the file (failed, attempts + 1, retry → queued); the object stays', async () => {
    const f = c1.files[2];
    const r = await result('jed', f.file_id, { outcome: 'read', kind: 'customs_declaration', declaration_stage: 'final' });
    const c2 = await q(`SELECT id FROM public.inbox_items WHERE org_id = $1 AND state = 'reading' AND lease_by = $2 ORDER BY created_at`, [A, U.jed2]);
    const g = await result('jed2', c2[0].id, { outcome: 'failed', error_code: 'all_providers_failed' });
    const rt = await rpc('jed', `SELECT public.inbox_retry($1) r`, [c2[0].id]);
    const rt2 = await code(() => rpc('jed', `SELECT public.inbox_retry($1) r`, [c2[0].id]));
    const obj = await num(`SELECT count(*) n FROM storage.objects WHERE name = (SELECT storage_path FROM public.inbox_items WHERE id = $1)`, [c2[0].id]);
    return (r.file.state === 'attachment' && r.file.declaration_stage === 'final' && r.file.extraction_id === null && g.file.state === 'failed'
      && g.file.display === 'failed' && g.file.attempts === 1 && g.file.last_error === 'all_providers_failed' && rt.state === 'queued'
      && rt2 === 'MRS_INBOX_STATE queued' && obj === 1) || J({ r: r.file, g: g.file, rt, rt2, obj });
  });
  await check('daily_cap → the item back to the queue; no reading left today → claim returns nothing (reason quota); spent budget → reason budget', async () => {
    const left = await q(`SELECT id, lease_by FROM public.inbox_items WHERE org_id = $1 AND state = 'reading' AND branch_id = $2`, [A, JED]);
    const who = left[0].lease_by === U.jed ? 'jed' : 'jed2';
    const r = await result(who, left[0].id, { outcome: 'failed', error_code: 'daily_cap' });
    const today = await num(`SELECT count(*) n FROM app.ai_usage WHERE org_id = $1 AND purpose = 'doc_extract' AND created_at >= app.ai_day_start()`, [A]);
    await q(`INSERT INTO app.ai_settings (org_id, enabled, consent_ack_at, consent_ack_by, consent_version, daily_request_cap) VALUES ($1, true, now(), $2, 'ai-doc-v2', $3)
             ON CONFLICT (org_id) DO UPDATE SET daily_request_cap = $3`, [A, U.admin, Math.max(1, today)]);
    const qq = await claim('jed', 1);
    await q(`UPDATE app.ai_settings SET daily_request_cap = 1000, monthly_budget_usd = 0 WHERE org_id = $1`, [A]);
    const bb = await claim('jed', 1);
    await q(`UPDATE app.ai_settings SET monthly_budget_usd = 5000 WHERE org_id = $1`, [A]);
    const ok = await claim('jed', 1);
    return (r.file.state === 'queued' && r.file.attempts === 0 && qq.files.length === 0 && qq.reason === 'quota' && bb.files.length === 0 && bb.reason === 'budget'
      && ok.files.length === 1 && !ok.reason) || J({ r: r.file, qq, bb, ok });
  });
  await check('set kind: a staff kind is kept by the reader (another answer → failed kind_mismatch); an unread kind → attachment; refused on a duplicate / confirmed row', async () => {
    const it = await addItem({ name: 'staff-kind.pdf' });
    const s1 = await rpc('jed', `SELECT public.inbox_set_kind($1, 'packing_list') r`, [it.item_id]);
    await q(`UPDATE public.inbox_items SET state = 'reading', lease_by = $2, lease_until = now() + interval '5 minutes' WHERE id = $1`, [it.item_id, U.jed]);
    const c = await one(`SELECT kind, kind_source FROM public.inbox_items WHERE id = $1`, [it.item_id]);
    const inFlight = await code(() => rpc('jed', `SELECT public.inbox_set_kind($1, 'bill_of_lading') r`, [it.item_id]));
    const ext = await reading(Object.assign({ sha: it.sha }, R.inv({ bl: 'TESTBLKM1' })));
    const mm = await result('jed', it.item_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: ext });
    const s2 = await rpc('jed', `SELECT public.inbox_set_kind($1, 'fee_invoice') r`, [it.item_id]);
    const bad = await code(() => rpc('jed', `SELECT public.inbox_set_kind($1, 'spaceship') r`, [it.item_id]));
    const dupRow = await one(`SELECT id FROM public.inbox_items WHERE state = 'duplicate' LIMIT 1`);
    const dd = await code(() => rpc('jed', `SELECT public.inbox_set_kind($1, 'other') r`, [dupRow.id]));
    const xl = await addItem({ name: 'sheet2.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const s3 = await rpc('jed', `SELECT public.inbox_set_kind($1, 'bill_of_lading') r`, [xl.item_id]);
    if (inFlight !== 'MRS_INBOX_STATE reading' || s3.state !== 'attachment') return J({ inFlight, s3: s3.state });
    return (s1.state === 'queued' && s1.kind_source === 'staff' && c.kind === 'packing_list' && mm.file.state === 'failed' && mm.file.last_error === 'kind_mismatch'
      && mm.file.kind === 'packing_list' && s2.state === 'attachment' && s2.kind === 'fee_invoice' && bad === 'MRS_INVALID kind' && dd === 'MRS_INBOX_STATE duplicate')
      || J({ s1, c, mm: mm.file, s2, bad, dd });
  });
}

/* ================================================================== 6. the suggestion */
const T = {};
async function secLink() {
  section('6. the transaction suggestion (container → B/L → declaration → importer → new)');
  T.c1 = ctrNo(); T.c2 = ctrNo(); T.c3 = ctrNo(); T.c4 = ctrNo(); T.c5 = ctrNo();
  T.txC = await mkTx({ bl: blNo(), ctrs: [T.c1] });
  T.txCold = await mkTx({ bl: blNo(), ctrs: [T.c1], closed: true });
  T.bl = blNo(); T.txB = await mkTx({ bl: T.bl });
  T.decl = declNo(); T.txD = await mkTx({ bl: blNo(), decl: T.decl });
  T.txI = await mkTx({ bl: blNo(), client: CL_F });
  T.txG1 = await mkTx({ bl: blNo(), client: CL_G }); T.txG2 = await mkTx({ bl: blNo(), client: CL_G });
  T.txM1 = await mkTx({ bl: blNo(), ctrs: [T.c2] }); T.txM2 = await mkTx({ bl: blNo(), ctrs: [T.c2] });
  T.txX = await mkTx({ bl: blNo(), ctrs: [T.c3], closed: true });
  T.txDmm = await mkTx({ bl: blNo(), ctrs: [T.c4], branch: DMM });
  T.txOrgB = await mkTx({ org: B, branch: BR_B, client: CL_B, bl: blNo(), ctrs: [T.c5] });
  const sug = async it => (await getItem('jed', it.item_id)).suggestion;
  await check('a container on one open and one closed transaction → the open one, match_by container, display ready (green)', async () => {
    const it = await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH1', ctrs: [T.c1] }) });
    const g = await getItem('jed', it.item_id);
    T.itC = it;
    return (g.suggestion.transaction_id === T.txC.id && g.suggestion.match_by === 'container' && g.suggestion.ref === T.txC.ref
      && J(g.suggestion.matched) === J([T.c1]) && g.display === 'ready' && g.suggestion.candidates.length === 2 && g.suggestion.candidates[0].open === true
      && g.suggestion.candidates[1].open === false && g.suggestion.new === false) || J(g.suggestion);
  });
  await check('no container match → the B/L (match_by bl); no B/L match → the declaration number (match_by declaration)', async () => {
    const b = await sug(await addItem({ read: R.inv({ bl: T.bl }) }));
    const d = await sug(await addItem({ read: R.cd({ bl: 'TESTBLNONE7', decl: T.decl, ctrs: [] }), stage: 'prepared' }));
    return (b.transaction_id === T.txB.id && b.match_by === 'bl' && d.transaction_id === T.txD.id && d.match_by === 'declaration') || J({ b, d });
  });
  await check('no number matches → the Fasah importer number: exactly one open transaction of the client → suggested to be checked (display check, yellow); several → choose', async () => {
    const i1 = await addItem({ read: R.cd({ bl: 'TESTBLNONE8', decl: '8299991', ctrs: [], importerNo: '7009876543' }), stage: 'prepared', meta: { importer_no: '7009876543' } });
    const g1 = await getItem('jed', i1.item_id);
    const i2 = await addItem({ read: R.cd({ bl: 'TESTBLNONE9', decl: '8299992', ctrs: [], importerNo: '7005550001' }), stage: 'prepared' });
    const g2 = await getItem('jed', i2.item_id);
    return (g1.suggestion.transaction_id === T.txI.id && g1.suggestion.match_by === 'importer' && g1.display === 'check' && g1.importer_no === '7009876543'
      && g2.suggestion.transaction_id === null && g2.suggestion.candidates.length === 2 && g2.display === 'choose'
      && g2.suggestion.candidates.every(c => c.by === 'importer' && c.visible)) || J({ g1: [g1.suggestion, g1.display], g2: [g2.suggestion, g2.display] });
  });
  await check('a container on two open transactions → no suggestion, both candidates (choose); on closed transactions only → the closed one listed, the next levels tried, and «معاملة جديدة؟» for a B/L (DEC-02)', async () => {
    const m = await getItem('jed', (await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH2', ctrs: [T.c2] }) })).item_id);
    const x = await getItem('jed', (await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH3', ctrs: [T.c3] }) })).item_id);
    return (m.suggestion.transaction_id === null && m.suggestion.candidates.length === 2 && m.display === 'choose'
      && J(m.suggestion.candidates.map(c => c.transaction_id).sort()) === J([T.txM1.id, T.txM2.id].sort())
      && x.suggestion.transaction_id === null && x.suggestion.candidates.length === 1 && x.suggestion.candidates[0].open === false
      && x.suggestion.new === true && x.display === 'new_tx' && x.can_new_tx === true)
      || J({ m: m.suggestion, x: x.suggestion });
  });
  await check('a transaction of a branch the caller cannot read is masked (visible false, no ref / id) and never suggested; another org never appears', async () => {
    const d = await getItem('jed', (await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH4', ctrs: [T.c4] }) })).item_id);
    const b = await getItem('jed', (await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH5', ctrs: [T.c5] }) })).item_id);
    const dd = d.suggestion.candidates[0];
    return (d.suggestion.transaction_id === null && dd.visible === false && dd.transaction_id === null && dd.ref === null && dd.client_name === null
      && b.suggestion.candidates.length === 0 && b.suggestion.new === true && b.display === 'new_tx') || J({ d: d.suggestion, b: b.suggestion });
  });
  await check('nothing found: a B/L / invoice / packing list → «معاملة جديدة؟» (new, display new_tx); another kind → choose (no new transaction)', async () => {
    const n = await getItem('jed', (await addItem({ read: R.pk() })).item_id);
    const a = await getItem('jed', (await addItem({ name: 'note.pdf', hint: 'other' })).item_id);
    return (n.suggestion.new === true && n.display === 'new_tx' && a.suggestion.new === false && a.display === 'choose') || J({ n: [n.suggestion, n.display], a: [a.suggestion, a.display] });
  });
  await check('a file that is not read (a fee invoice) is linked by the container number in its file name (ISO 6346 check digit); a wrong check digit is ignored', async () => {
    const f = await addItem({ name: 'سداد ' + T.c1 + '.pdf', hint: 'fee_invoice' });
    const g = await getItem('jed', f.item_id);
    const wrong = T.c1.slice(0, 10) + String((Number(T.c1[10]) + 1) % 10);
    const w = await getItem('jed', (await addItem({ name: 'fee ' + wrong + '.pdf', hint: 'fee_invoice' })).item_id);
    T.itFee = f;
    return (g.state === 'attachment' && g.kind === 'fee_invoice' && J(g.numbers.containers) === J([T.c1]) && g.suggestion.transaction_id === T.txC.id
      && g.suggestion.match_by === 'container' && w.numbers.containers.length === 0 && w.suggestion.transaction_id === null) || J({ g, w: w.numbers });
  });
}

/* ================================================================== 7. the confirmation */
async function secConfirm() {
  section('7. «تأكيد»: nothing before the click, then the existing writers');
  await check('NO write before the confirmation: no documents row, no document batch, no declaration / appointment, readings unlinked', async () => {
    const d = await num(`SELECT count(*) n FROM public.documents WHERE source_ref LIKE 'inb:%' OR split_part(storage_path, '/', 2) = 'inbox'`);
    const b = await num(`SELECT count(*) n FROM public.doc_batches WHERE transaction_id = ANY ($1)`, [[T.txC.id, T.txB.id, T.txD.id]]);
    const e = await num(`SELECT count(*) n FROM public.document_extractions e JOIN public.inbox_items i ON i.extraction_id = e.id WHERE e.transaction_id IS NOT NULL OR e.document_id IS NOT NULL`);
    const tx = await num(`SELECT count(*) n FROM public.inbox_items WHERE transaction_id IS NOT NULL OR document_id IS NOT NULL`);
    return (d === 0 && b === 0 && e === 0 && tx === 0) || J({ d, b, e, tx });
  });
  let res;
  await check('confirm a B/L (one click, the suggested transaction): the documents row (id = item, inbox path, source upload, uploaded_by = the uploader, source_ref inb:<id>, confirmed by the clicker), the draft document batch with the reading, NEVER approved; the reading linked; follow-up doc_batch_review', async () => {
    const it = T.itC;
    const v = await ver(it.item_id);
    res = await confirm('jed2', it.item_id, { version: v, transaction_id: T.txC.id });
    const d = await one(`SELECT * FROM public.documents WHERE id = $1`, [it.item_id]);
    const b = await one(`SELECT id, status, transaction_id FROM public.doc_batches WHERE transaction_id = $1`, [T.txC.id]);
    const bd = await num(`SELECT count(*) n FROM public.doc_batch_documents WHERE batch_id = $1 AND extraction_id = $2 AND detached_at IS NULL`, [b.id, it.ext]);
    const e = await one(`SELECT transaction_id, document_id FROM public.document_extractions WHERE id = $1`, [it.ext]);
    const r = await itemRow(it.item_id);
    return (res.document_id === it.item_id && res.document_existing === false && res.follow_up === 'doc_batch_review'
      && res.results[0].writer === 'document' && res.results[0].status === 'created' && res.results[1].writer === 'doc_batch' && res.results[1].status === 'attached'
      && d.source === 'upload' && d.uploaded_by === U.jed && d.classified_by === U.jed2 && d.classification_status === 'confirmed' && d.kind === 'bill_of_lading'
      && d.source_ref === 'inb:' + it.item_id && d.storage_path === it.storage_path && d.visibility === 'internal' && d.transaction_id === T.txC.id
      && b.status === 'draft' && bd === 1 && e.transaction_id === T.txC.id && e.document_id === it.item_id
      && r.state === 'confirmed' && r.confirmed_by === U.jed2 && r.transaction_id === T.txC.id && r.document_id === it.item_id
      && r.confirm_basis.match_by === 'container' && r.confirm_basis.suggested_tx === T.txC.id && r.confirm_basis.chosen_tx === T.txC.id)
      || J({ res, d, b, bd, e, r });
  });
  await check('the confirmed file: readable through its documents row by the transaction staff; its bytes not counted again; a document event; audited (inbox_items confirmed)', async () => {
    const n = await as('jed', `SELECT count(*) n FROM storage.objects WHERE name = $1`, [T.itC.storage_path]).then(r => Number(r[0].n));
    const ev = await num(`SELECT count(*) n FROM public.transaction_events WHERE transaction_id = $1 AND event_type = 'document' AND payload ->> 'document_id' = $2`, [T.txC.id, T.itC.item_id]);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'inbox_items' AND row_id = $1 AND action = 'UPDATE' AND new_data ->> 'state' = 'confirmed'`, [T.itC.item_id]);
    return (n === 1 && ev === 1 && a === 1) || J({ n, ev, a });
  });
  await check('confirm again with the same transaction → the same result (replayed), nothing written twice; with another transaction → MRS_INBOX_STATE confirmed', async () => {
    const again = await confirm('jed2', T.itC.item_id, { version: 'old', transaction_id: T.txC.id });
    const other = await code(() => confirm('jed2', T.itC.item_id, { version: 'old', transaction_id: T.txB.id }));
    const docs = await num(`SELECT count(*) n FROM public.documents WHERE id = $1`, [T.itC.item_id]);
    return (again.replayed === true && again.document_id === T.itC.item_id && J(again.results) === J(res.results) && other === 'MRS_INBOX_STATE confirmed' && docs === 1)
      || J({ again, other, docs });
  });
  await check('a second shipping document of the same transaction reuses its draft batch (one draft, two readings); a stale version → MRS_INBOX_STALE', async () => {
    const it = await addItem({ read: R.inv({ bl: 'TESTBLNOMATCH6' }), name: 'invoice ' + T.c1 + '.pdf' });
    // the invoice carries no container in its reading: the transaction is chosen by staff (match_by staff)
    const stale = await code(() => confirm('jed', it.item_id, { version: '1', transaction_id: T.txC.id }));
    const r = await confirm('jed', it.item_id, { version: await ver(it.item_id), transaction_id: T.txC.id });
    const b = await q(`SELECT id FROM public.doc_batches WHERE transaction_id = $1`, [T.txC.id]);
    const n = await num(`SELECT count(*) n FROM public.doc_batch_documents WHERE batch_id = $1 AND detached_at IS NULL`, [b[0].id]);
    const row = await itemRow(it.item_id);
    return (stale === 'MRS_INBOX_STALE' && r.results[1].status === 'attached' && r.results[1].doc_batch_id === b[0].id && b.length === 1 && n === 2
      && row.confirm_basis.match_by === 'staff') || J({ stale, r, b, n, basis: row.confirm_basis });
  });
  await check('a prepared customs declaration → approved through get_declaration_review + approve_declaration_extraction (the declaration row of the transaction)', async () => {
    const c = ctrNo(), bl = blNo(), dn = declNo();
    const tx = await mkTx({ bl, ctrs: [c] });
    const it = await addItem({ read: R.cd({ bl, decl: dn, ctrs: [c] }), stage: 'prepared' });
    const g = await getItem('jed', it.item_id);
    const r = await confirm('jed', it.item_id, { version: g.version, transaction_id: g.suggestion.transaction_id });
    const d = await num(`SELECT count(*) n FROM public.customs_declarations WHERE transaction_id = $1 AND declaration_no = $2`, [tx.id, dn]);
    return (g.suggestion.match_by === 'container' && g.suggestion.transaction_id === tx.id && r.results[1].writer === 'declaration'
      && r.results[1].status === 'approved' && r.follow_up === 'none' && d === 1) || J({ g: g.suggestion, r, d });
  });
  await check('a declaration whose B/L is not the transaction\'s → refused by the writer (MRS_DECL_BL_MISMATCH caught), the document kept, follow-up decl_review', async () => {
    const c = ctrNo(), tx = await mkTx({ bl: blNo(), ctrs: [c] });
    const it = await addItem({ read: R.cd({ bl: 'TESTBLOTHER99', decl: declNo(), ctrs: [c] }), stage: 'prepared' });
    const r = await confirm('jed', it.item_id, { version: await ver(it.item_id), transaction_id: tx.id });
    const doc = await num(`SELECT count(*) n FROM public.documents WHERE id = $1 AND transaction_id = $2`, [it.item_id, tx.id]);
    const decl = await num(`SELECT count(*) n FROM public.customs_declarations WHERE transaction_id = $1`, [tx.id]);
    return (r.results[1].status === 'failed' && r.results[1].code === 'MRS_DECL_BL_MISMATCH' && r.follow_up === 'decl_review' && doc === 1 && decl === 0
      && (await itemRow(it.item_id)).state === 'confirmed') || J({ r, doc, decl });
  });
  await check('an appointment card → save_appointment_draft + approve_appointment_draft: the draft of the transaction; a full exit waits for the transport party (appt_review, card failed MRS_APPT_PARTY_REQUIRED, no movement saved); an empty entry is approved (skipped, none)', async () => {
    const c = ctrNo(), bl = blNo(), tx = await mkTx({ bl, ctrs: [c] });
    const it = await addItem({ read: R.appt({ ctr: c, bl }) });
    const g = await getItem('jed', it.item_id);
    const r = await confirm('jed', it.item_id, { version: g.version, transaction_id: tx.id });
    const card = await one(`SELECT c.status, c.extraction_id, c.document_id, d.transaction_id FROM public.appointment_draft_cards c
                             JOIN public.appointment_drafts d ON d.id = c.batch_id WHERE c.batch_id = $1`, [r.results[1].appointment_draft_id]);
    const pa = await num(`SELECT count(*) n FROM public.port_appointments WHERE transaction_id = $1`, [tx.id]);
    const c2 = ctrNo(), tx2 = await mkTx({ bl: blNo(), ctrs: [c2] });
    const it2 = await addItem({ read: R.appt({ ctr: c2, movement: 'empty_entry' }) });
    const r2 = await confirm('jed', it2.item_id, { version: await ver(it2.item_id), transaction_id: tx2.id });
    return (g.suggestion.match_by === 'container' && g.suggestion.transaction_id === tx.id && r.results[1].writer === 'appointment'
      && r.results[1].status === 'pending' && r.results[1].code === 'MRS_APPT_PARTY_REQUIRED' && r.follow_up === 'appt_review'
      && card.status === 'failed' && card.extraction_id === it.ext && card.document_id === it.item_id && card.transaction_id === tx.id && pa === 0
      && r2.results[1].status === 'approved' && r2.follow_up === 'none') || J({ g: g.suggestion, r, card, pa, r2 });
  });
  await check('a fee invoice → the documents row only (kind fee_invoice), follow-up fee_read (read and saved in the transaction\'s fee section)', async () => {
    const r = await confirm('jed', T.itFee.item_id, { version: await ver(T.itFee.item_id), transaction_id: T.txC.id });
    const d = await one(`SELECT kind, source FROM public.documents WHERE id = $1`, [T.itFee.item_id]);
    const fee = await num(`SELECT count(*) n FROM public.tx_fee_invoices WHERE transaction_id = $1`, [T.txC.id]);
    return (r.results.length === 1 && r.follow_up === 'fee_read' && d.kind === 'fee_invoice' && d.source === 'upload' && fee === 0) || J({ r, d, fee });
  });
  await check('«حفظ كمرفق فقط» (mode attach): document only, no writer; a failed item is confirmed only that way (apply → MRS_INBOX_STATE failed)', async () => {
    const it = await addItem({ name: 'broken.pdf' });
    await q(`UPDATE public.inbox_items SET state = 'reading', lease_by = $2, lease_until = now() + interval '5 minutes' WHERE id = $1`, [it.item_id, U.jed]);
    await result('jed', it.item_id, { outcome: 'failed', error_code: 'unreadable' });
    const ap = await code(() => confirm('jed', it.item_id, { version: '0', transaction_id: T.txB.id }));
    const v = await ver(it.item_id);
    const ap2 = await code(() => confirm('jed', it.item_id, { version: v, transaction_id: T.txB.id, mode: 'apply' }));
    const at = await confirm('jed', it.item_id, { version: v, transaction_id: T.txB.id, mode: 'attach' });
    const bl = await addItem({ read: R.bl({ bl: T.bl, ctrs: [] }) });
    const at2 = await confirm('jed', bl.item_id, { version: await ver(bl.item_id), transaction_id: T.txB.id, mode: 'attach' });
    const b = await num(`SELECT count(*) n FROM public.doc_batches WHERE transaction_id = $1`, [T.txB.id]);
    return (ap === 'MRS_INBOX_STALE' && ap2 === 'MRS_INBOX_STATE failed' && at.results.length === 1 && at.follow_up === 'none' && at2.results.length === 1 && b === 0)
      || J({ ap, ap2, at, at2, b });
  });
  await check('a writer\'s role refusal is caught and reported (transport staff: no ops role for the document batch), the document kept, the item confirmed', async () => {
    const c = ctrNo(), tx = await mkTx({ bl: blNo(), ctrs: [c] });
    const it = await addItem({ read: R.bl({ bl: 'TESTBLNOMATCH7', ctrs: [c] }), by: 'trJ' });
    const r = await confirm('trJ', it.item_id, { version: await ver(it.item_id), transaction_id: tx.id });
    const doc = await one(`SELECT uploaded_by, classified_by FROM public.documents WHERE id = $1`, [it.item_id]);
    return (r.results[1].writer === 'doc_batch' && r.results[1].status === 'failed' && r.results[1].code === 'MRS_FORBIDDEN' && r.follow_up === 'doc_batch_review'
      && doc.uploaded_by === U.trJ && (await itemRow(it.item_id)).state === 'confirmed') || J({ r, doc });
  });
  await check('confirm refuses: a transaction of a branch the caller cannot read (MRS_NOT_FOUND transaction), another org\'s, a cancelled one, an unknown key, no transaction; DMM staff cannot confirm a JED item', async () => {
    const it = await addItem({ name: 'refuse.pdf', hint: 'other' });
    const v = await ver(it.item_id);
    const dm = await code(() => confirm('jed', it.item_id, { version: v, transaction_id: T.txDmm.id }));
    const ob = await code(() => confirm('jed', it.item_id, { version: v, transaction_id: T.txOrgB.id }));
    const cx = await mkTx({ bl: blNo() });
    await q(`UPDATE public.transactions SET cancelled_at = now(), cancel_reason = 'test', operational_status = 'closed' WHERE id = $1`, [cx.id]);
    const cc = await code(() => confirm('jed', it.item_id, { version: v, transaction_id: cx.id }));
    const k = await code(() => confirm('jed', it.item_id, { version: v, transaction_id: T.txB.id, secret: 1 }));
    const nt = await code(() => confirm('jed', it.item_id, { version: v }));
    const dd = await code(() => confirm('dmm', it.item_id, { version: v, transaction_id: T.txDmm.id }));
    const docs = await num(`SELECT count(*) n FROM public.documents WHERE id = $1`, [it.item_id]);
    return (dm === 'MRS_NOT_FOUND transaction' && ob === 'MRS_NOT_FOUND transaction' && cc === 'MRS_INVALID transaction_cancelled' && /MRS_INVALID/.test(k)
      && nt === 'MRS_REQUIRED transaction_id' && dd === 'MRS_NOT_FOUND inbox_item' && docs === 0) || J({ dm, ob, cc, k, nt, dd, docs });
  });
  await check('the same bytes already a live document of the chosen transaction → that row (document_existing), no second row; a new upload of confirmed bytes is a known pointer (ref shown)', async () => {
    const s = sha();
    const it = await addItem({ sha: s, name: 'twice.pdf', hint: 'other' });
    const docId = crypto.randomUUID();
    await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
             VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6)`, [docId, A, T.txB.id, A + '/' + T.txB.id + '/' + docId + '/x.pdf', s, U.jed]);
    const r = await confirm('jed', it.item_id, { version: await ver(it.item_id), transaction_id: T.txB.id });
    const n = await num(`SELECT count(*) n FROM public.documents WHERE sha256 = $1 AND voided_at IS NULL`, [s]);
    const k = (await register('jed2', [{ name: 'again.pdf', size: 99, sha256: T.itC.sha }], { via: 'share' }))[0];
    return (r.document_existing === true && r.document_id === docId && r.results[0].status === 'existing' && n === 1
      && k.state === 'known' && k.known.visible === true && k.known.transaction_id === T.txC.id && k.known.ref === T.txC.ref && k.dup_of === null) || J({ r, n, k });
  });
  await check('known: bytes that are a document of a transaction in a branch the caller cannot read → the ref is masked (visible false)', async () => {
    const s = sha(), docId = crypto.randomUUID();
    await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
             VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6)`, [docId, A, T.txDmm.id, A + '/' + T.txDmm.id + '/' + docId + '/x.pdf', s, U.dmm]);
    const k = (await register('jed', [{ name: 'dmm-doc.pdf', size: 10, sha256: s }]))[0];
    const r = await itemRow(k.item_id);
    return (k.state === 'known' && k.known.visible === false && k.known.transaction_id === null && k.known.ref === null && r.known_document_id === docId) || J(k);
  });
}

/* ================================================================== 8. «معاملة جديدة» */
async function secNewTx() {
  section('8. «معاملة جديدة»: the draft batch, awaiting_tx, then the transaction');
  let bl, inv, out;
  await check('two read items (B/L + invoice, nothing found) → one new draft document batch with both readings; the items wait (awaiting_tx, display awaiting_tx); no transaction yet', async () => {
    const b = blNo(), c = ctrNo();
    bl = await addItem({ read: R.bl({ bl: b, ctrs: [c] }) });
    inv = await addItem({ read: R.inv({ bl: b }) });
    out = await rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [bl.item_id, inv.item_id],
      versions: { [bl.item_id]: await ver(bl.item_id), [inv.item_id]: await ver(inv.item_id) } }]);
    const db_ = await one(`SELECT status, transaction_id, branch_id FROM public.doc_batches WHERE id = $1`, [out.doc_batch_id]);
    const n = await num(`SELECT count(*) n FROM public.doc_batch_documents WHERE batch_id = $1 AND detached_at IS NULL`, [out.doc_batch_id]);
    return (out.items.length === 2 && out.items.every(x => x.state === 'awaiting_tx' && x.display === 'awaiting_tx' && x.doc_batch_id === out.doc_batch_id)
      && db_.status === 'draft' && db_.transaction_id === null && db_.branch_id === JED && n === 2
      && (await num(`SELECT count(*) n FROM public.documents WHERE id = ANY ($1)`, [[bl.item_id, inv.item_id]])) === 0) || J({ out, db_, n });
  });
  await check('refused: a kind that cannot start a transaction, a stale version, an item already waiting, items of two branches', async () => {
    const f = await addItem({ name: 'fee.pdf', hint: 'fee_invoice' });
    const k = await code(async () => rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [f.item_id], versions: { [f.item_id]: await ver(f.item_id) } }]));
    const p = await addItem({ read: R.pk() });
    const st = await code(async () => rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [p.item_id], versions: { [p.item_id]: 'x' } }]));
    const aw = await code(async () => rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [bl.item_id], versions: { [bl.item_id]: await ver(bl.item_id) } }]));
    const dmmP = await addItem({ read: R.pk(), by: 'dmm' });
    const br = await code(async () => rpc('admin', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [p.item_id, dmmP.item_id],
      versions: { [p.item_id]: await ver(p.item_id), [dmmP.item_id]: await ver(dmmP.item_id) } }]));
    return (k === 'MRS_INBOX_STATE attachment' && st === 'MRS_INBOX_STALE' && aw === 'MRS_INBOX_STATE awaiting_tx' && br === 'MRS_INVALID branch_id') || J({ k, st, aw, br });
  });
  await check('once the draft flow gives the batch its transaction → suggested (match_by doc_batch, display ready); one «تأكيد» attaches the file (the reading is already in that batch: nothing written twice)', async () => {
    const tx = await mkTx({ bl: blNo() });
    await q(`UPDATE public.doc_batches SET transaction_id = $2 WHERE id = $1`, [out.doc_batch_id, tx.id]);
    const g = await getItem('jed', bl.item_id);
    const r = await confirm('jed', bl.item_id, { version: g.version, transaction_id: g.suggestion.transaction_id });
    const n = await num(`SELECT count(*) n FROM public.doc_batch_documents WHERE batch_id = $1 AND detached_at IS NULL`, [out.doc_batch_id]);
    const row = await itemRow(bl.item_id);
    return (g.suggestion.match_by === 'doc_batch' && g.suggestion.transaction_id === tx.id && g.display === 'ready' && r.results[1].status === 'already'
      && r.follow_up === 'none' && n === 2 && row.state === 'confirmed' && row.confirm_basis.match_by === 'doc_batch') || J({ g: g.suggestion, r, n });
  });
}

/* ================================================================== 9. hide, list, counts */
async function secHideList() {
  section('9. hide (never delete), the list, the counts');
  await check('hide: a reason required; hidden, never deleted (row + object kept); a confirmed item cannot be hidden; no DELETE for the API', async () => {
    const it = await addItem({ name: 'wrong.pdf', hint: 'other' });
    const nr = await code(() => rpc('jed', `SELECT public.inbox_hide($1, '  ') r`, [it.item_id]));
    const h = await rpc('jed', `SELECT public.inbox_hide($1, 'ليس لنا') r`, [it.item_id]);
    const c = await code(() => rpc('jed', `SELECT public.inbox_hide($1, 'x') r`, [T.itC.item_id]));
    const del = await code(() => as('admin', `DELETE FROM public.inbox_items WHERE id = $1`, [it.item_id]));
    const obj = await num(`SELECT count(*) n FROM storage.objects WHERE name = $1`, [it.storage_path]);
    const row = await itemRow(it.item_id);
    return (nr === 'MRS_NOTE_REQUIRED reason' && h.state === 'hidden' && h.display === 'hidden' && h.hidden_reason === 'ليس لنا' && c === 'MRS_INBOX_STATE confirmed'
      && del === 'perm' && obj === 1 && row && row.hidden_by === U.jed) || J({ nr, h, c, del, obj });
  });
  await check('never read twice: the same bytes after the original was hidden → a new row that reuses the earlier reading (state ready once stored, no reading queued)', async () => {
    const s = sha();
    const it = await addItem({ sha: s, read: R.bl({ bl: 'TESTBLNOMATCH8', ctrs: [] }) });
    await rpc('jed', `SELECT public.inbox_hide($1, 'خطأ') r`, [it.item_id]);
    const again = (await register('jed2', [{ name: 'again.pdf', size: 1500, sha256: s }]))[0];
    await upload('jed2', again.storage_path, 1500);
    const st = await markStored('jed2', again.item_id);
    return (again.state === 'registered' && again.reused && again.reused.extraction_id === it.ext && st.state === 'ready' && st.kind_source === 'reused'
      && st.extraction_id === it.ext) || J({ again, st });
  });
  await check('never read twice across intakes: bytes read by the archive entry / a saved v3 reading → reused at registration (no queue)', async () => {
    const s = sha();
    const ext = await reading(Object.assign({ sha: s }, R.inv({ bl: 'TESTBLPREV1' })));
    const r = (await register('jed', [{ name: 'prev.pdf', size: 1200, sha256: s }]))[0];
    await upload('jed', r.storage_path, 1200);
    const st = await markStored('jed', r.item_id);
    return (r.reused.extraction_id === ext && r.reused.kind === 'commercial_invoice' && st.state === 'ready') || J({ r, st });
  });
  await check('list (default): today + every item still pending, newest first; the counts; filters (state, pending, source, mine); the day in Riyadh', async () => {
    const l = await list('jed');
    const conf = await list('jed', { state: 'confirmed' });
    const mine = await list('jed2', { mine: true });
    const pend = await list('jed', { pending: true });
    const src = await list('jed', { source: 'email' });
    const bad = await code(() => list('jed', { state: 'flying' }));
    const ord = l.items.every((x, i) => i === 0 || x.created_at <= l.items[i - 1].created_at);
    return (l.items.length > 10 && ord && l.counts.pending > 0 && l.counts.confirmed >= 5 && typeof l.counts.ready === 'number' && typeof l.counts.check === 'number'
      && conf.items.every(x => x.state === 'confirmed') && conf.items.length >= 5 && mine.items.every(x => x.created_by === U.jed2) && mine.items.length > 0
      && pend.items.every(x => ['registered','stored','queued','reading','ready','attachment','failed','awaiting_tx'].includes(x.state))
      && src.items.length === 0 && bad === 'MRS_INVALID state' && /^\d{4}-\d{2}-\d{2}$/.test(l.day)) || J({ n: l.items.length, counts: l.counts, bad, day: l.day });
  });
  await check('RLS: DMM staff list only DMM items; org B / a portal client refused; a direct SELECT follows the same branch scope; the counts badge', async () => {
    const d = await list('dmm');
    const b = await code(() => list('staffB', {}, A));
    const p = await code(() => list('portal'));
    const sel = who => as(who, `SELECT count(*) n FROM public.inbox_items WHERE org_id = $1`, [A]).then(r => Number(r[0].n));
    const [sj, sd, sb, sp] = [await sel('jed'), await sel('dmm'), await sel('staffB'), await sel('portal')];
    const cj = await rpc('jed', `SELECT public.inbox_counts($1) r`, [A]);
    const cb = await code(() => rpc('staffB', `SELECT public.inbox_counts($1) r`, [A]));
    const jedBranch = await num(`SELECT count(*) n FROM public.inbox_items WHERE org_id = $1 AND branch_id = $2`, [A, JED]);
    return (d.items.every(x => x.branch_id === DMM) && d.items.length > 0 && b === 'MRS_FORBIDDEN org' && p === 'MRS_FORBIDDEN org'
      && sj === jedBranch && sd > 0 && sd < sj && sb === 0 && sp === 0 && cj.pending > 0 && cb === 'MRS_FORBIDDEN org') || J({ d: d.items.length, b, p, sj, sd, sb, sp, cj, cb, jedBranch });
  });
  await check('get: the reading\'s key values for display (data, never commands); another branch → MRS_NOT_FOUND inbox_item', async () => {
    const it = await addItem({ read: R.cd({ bl: 'TESTBLGET1', decl: '8290001', ctrs: [], importerNo: '7001112223' }), stage: 'prepared', meta: { importer_no: '7001112223' } });
    const g = await getItem('jed', it.item_id);
    const x = await code(() => getItem('dmm', it.item_id));
    return (g.reading.bl_number === 'TESTBLGET1' && g.reading.declaration_number === '8290001' && g.reading.importer_no === '7001112223'
      && g.reading.importer_name === 'تجريبي — مؤسسة الوارد' && x === 'MRS_NOT_FOUND inbox_item') || J({ g: g.reading, x });
  });
}

/* ================================================================== 10. re-created objects */
async function secRecreated() {
  section('10. documents_path_chk, the inbox guard, the conversion list, the test-data cleanup');
  await check('an API caller cannot write an inbox document (the guard: MRS_FORBIDDEN inbox_document / RLS); the owner outside inbox_confirm neither (marsa.tx_inbox off)', async () => {
    const it = await addItem({ name: 'forge.pdf', hint: 'other' });
    const api = await code(() => as('jed', `INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by, source, source_ref)
                                            VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6, 'upload', $7)`,
      [it.item_id, A, T.txB.id, it.storage_path, it.sha, U.jed, 'inb:' + it.item_id]));
    const own = await code(() => q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by, source, source_ref)
                                    VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6, 'upload', $7)`,
      [it.item_id, A, T.txB.id, it.storage_path, it.sha, U.jed, 'inb:' + it.item_id]));
    const wrongSrc = await code(async () => { await db.exec('BEGIN'); try {
      await q(`SELECT set_config('marsa.tx_inbox', 'on', true)`);
      await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by, source, source_ref)
               VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6, 'email', $7)`, [it.item_id, A, T.txB.id, it.storage_path, it.sha, U.jed, 'inb:' + it.item_id]);
    } finally { await db.exec('ROLLBACK'); } });
    return (/MRS_FORBIDDEN inbox_document|rls/.test(api) && own === 'MRS_FORBIDDEN inbox_document' && wrongSrc === 'MRS_FORBIDDEN inbox_document') || J({ api, own, wrongSrc });
  });
  await check('documents_path_chk: an inbox path needs source_ref inb:<id> and a transaction; the archive and normal paths unchanged', async () => {
    const def = (await one(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'documents_path_chk'`)).d;
    const id = crypto.randomUUID();
    const bad = await code(() => q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by, source, source_ref)
                                    VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6, 'upload', 'inb:other')`, [id, A, T.txB.id, A + '/inbox/' + id + '/x.pdf', sha(), U.jed]));
    return (/'inbox'/.test(def) && /inb:/.test(def) && /arc:/.test(def) && /r_/.test(def) && /chk:documents_path_chk|MRS_FORBIDDEN inbox_document/.test(bad)) || J({ def, bad });
  });
  await check('a normal document upload is still counted (g7) and passes the guards', async () => {
    const cnt = () => num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const before = await cnt();
    const id = crypto.randomUUID();
    await as('jed', `INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
                     VALUES ($1, $2, $3, 'other', $4, $5, 'n.pdf', 4321, $6)`, [id, A, T.txB.id, A + '/' + T.txB.id + '/' + id + '/n.pdf', sha(), U.jed]);
    return ((await cnt()) - before === 4321) || 'not counted';
  });
  await check('app.convert_delete_tables lists inbox_items (before documents); every org-scoped table still classified', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t;
    const keep = (await one(`SELECT app.convert_keep_tables() k`)).k;
    const all = (await q(`SELECT 'public.' || relname n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
                           AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = relname AND c.column_name = 'org_id')`)).map(x => x.n);
    const un = all.filter(x => !t.includes(x) && !keep.includes(x) && x !== 'public.organizations');
    return (t.includes('public.inbox_items') && t.indexOf('public.inbox_items') < t.indexOf('public.documents') && un.length === 0) || J({ un });
  });
  await check('the test-data cleanup (generic foreign-key walk) removes the inbox rows of «تجريبي — » transactions and the unconfirmed inbox files carrying a test B/L / container (with every row of the same bytes), and keeps the rest', async () => {
    const testTx = (await q(`SELECT id FROM public.transactions WHERE client_id = $1`, [CL_T])).map(x => x.id);
    const onTest = await num(`SELECT count(*) n FROM public.inbox_items WHERE transaction_id = ANY ($1)`, [testTx]);
    const keep = await num(`SELECT count(*) n FROM public.inbox_items WHERE transaction_id IS NULL AND known_document_id IS NULL AND doc_batch_id IS NULL`);
    const marked = await num(`SELECT count(*) n FROM public.inbox_items i
       WHERE i.transaction_id IS NULL AND i.known_document_id IS NULL AND i.doc_batch_id IS NULL AND i.state NOT IN ('confirmed','awaiting_tx')
         AND ((i.sha256 IN (SELECT y.sha256 FROM public.inbox_items y WHERE y.meta::text ~ '"(TESTBL|TSTU)[A-Z0-9]*"')
               AND NOT EXISTS (SELECT 1 FROM public.inbox_items z WHERE z.sha256 = i.sha256 AND (z.transaction_id IS NOT NULL OR z.state IN ('confirmed','awaiting_tx'))))
              -- a reading already linked to a test transaction goes with it (the foreign-key walk)
              OR i.extraction_id IN (SELECT e.id FROM public.document_extractions e WHERE e.transaction_id = ANY ($1)))`, [testTx]);
    await q(`UPDATE public.organizations SET slug = 'marsa' WHERE id = $1`, [A]);
    await db.exec('BEGIN');
    let err = null, after;
    try {
      await db.exec(`SELECT set_config('marsa.cleanup_allow_external', 'yes', true)`);
      await q(`UPDATE public.transactions SET bl_number = 'INBREAL' || upper(substr(md5(id::text), 1, 8)) WHERE bl_number LIKE 'TESTBL%' AND client_id <> $1`, [CL_T]);
      await q(`UPDATE public.bills_of_lading b SET bl_number = 'INBREAL' || upper(substr(md5(b.id::text), 1, 8)) WHERE b.bl_number LIKE 'TESTBL%'
                 AND EXISTS (SELECT 1 FROM public.transaction_bls x JOIN public.transactions t ON t.id = x.transaction_id WHERE x.bl_id = b.id AND t.client_id <> $1)`, [CL_T]);
      await db.exec(fs.readFileSync(path.join(SUPA, 'seed', 'test_data_cleanup.sql'), 'utf8'));
      after = {
        tx: await num(`SELECT count(*) n FROM public.transactions WHERE id = ANY ($1)`, [testTx]),
        on: await num(`SELECT count(*) n FROM public.inbox_items WHERE transaction_id = ANY ($1)`, [testTx]),
        keep: await num(`SELECT count(*) n FROM public.inbox_items WHERE transaction_id IS NULL AND known_document_id IS NULL AND doc_batch_id IS NULL`)
      };
    } catch (e) { err = errText(e); } finally { await db.exec('ROLLBACK'); }
    return (!err && onTest >= 3 && after.tx === 0 && after.on === 0 && marked > 0 && after.keep === keep - marked && after.keep > 0) || J({ err, onTest, after, keep, marked });
  });
}

/* ================================================================== 9b. review fixes */
async function secFixes() {
  section('9b. files never stuck: a reading that never happened, known / confirmed bytes, waiting items, masking');
  await check('a step-1 kind whose reading failed, then hidden, is NOT an earlier reading: the same bytes again are read (queued), never a reading-less «reused»', async () => {
    const s = sha();
    const it = await addItem({ sha: s, name: 'failed-bl.pdf' });
    await q(`UPDATE public.inbox_items SET state = 'reading', lease_by = $2, lease_until = now() + interval '10 minutes' WHERE id = $1`, [it.item_id, U.jed]);
    const f = await result('jed', it.item_id, { outcome: 'failed', kind: 'bill_of_lading', error_code: 'parse_failed' });
    await rpc('jed', `SELECT public.inbox_hide($1, 'تجربة') r`, [it.item_id]);
    const again = (await register('jed2', [{ name: 'failed-bl.pdf', size: it.size, sha256: s, mime: 'application/pdf' }]))[0];
    await upload('jed2', again.storage_path, it.size);
    const st = await markStored('jed2', again.item_id);
    return (f.file.state === 'failed' && f.file.kind === 'bill_of_lading' && again.reused === null && st.state === 'queued' && st.kind_source === null)
      || J({ f: f.file.state, again, st: [st.state, st.kind, st.kind_source] });
  });
  await check('known only for a live document of a live transaction; a confirmed original leaves the slot: its voided document lets the same bytes come back in as a new original (the reading reused)', async () => {
    const tx = await mkTx({ bl: blNo() });
    const s = sha();
    const it = await addItem({ sha: s, read: R.pk() });
    await confirm('jed', it.item_id, { version: await ver(it.item_id), transaction_id: tx.id, mode: 'attach' });
    const k = (await register('jed2', [{ name: 'pk.pdf', size: it.size, sha256: s }]))[0];
    await q(`UPDATE public.documents SET voided_at = now(), void_reason = 'transaction خطأ' WHERE id = $1`, [it.item_id]);
    const n = (await register('jed2', [{ name: 'pk.pdf', size: it.size, sha256: s }]))[0];
    return (k.state === 'known' && k.known && k.known.transaction_id === tx.id && n.state === 'registered' && n.again === false && n.dup_of === null
      && n.reused && n.reused.extraction_id === it.ext) || J({ k, n });
  });
  await check('a read kind confirmed with no usable reading (too large): nothing reaches the writers, so the result says skipped (no_reading) and the follow-up says where to finish it', async () => {
    const it = await addItem({ name: 'big-bl.pdf', size: 22000000 });
    const sk = await rpc('jed', `SELECT public.inbox_set_kind($1, 'bill_of_lading') r`, [it.item_id]);
    const r = await confirm('jed', it.item_id, { version: sk.version, transaction_id: T.txB.id });
    const sk2 = r.results.find(x => x.writer === 'doc_batch');
    return (sk.state === 'attachment' && r.follow_up === 'doc_batch_review' && sk2 && sk2.status === 'skipped' && sk2.code === 'no_reading') || J({ sk: sk.state, r });
  });
  await check('an item waiting for a new transaction can be hidden; a discarded draft releases its items (suggested by their numbers again, «معاملة جديدة» offered again)', async () => {
    const a = await addItem({ read: R.pk() });
    const b = await addItem({ read: R.pk() });
    const o1 = await rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [a.item_id], versions: { [a.item_id]: await ver(a.item_id) } }]);
    const h = await rpc('jed', `SELECT public.inbox_hide($1, 'المسودة غير مطلوبة') r`, [a.item_id]);
    const o2 = await rpc('jed', `SELECT public.inbox_new_transaction($1, $2) r`, [A, { items: [b.item_id], versions: { [b.item_id]: await ver(b.item_id) } }]);
    await q(`UPDATE public.doc_batches SET status = 'discarded', closed_at = now(), closed_by = $2 WHERE id = $1`, [o2.doc_batch_id, U.jed]);
    const g = await getItem('jed', b.item_id);
    return (o1.doc_batch_id && h.state === 'hidden' && g.state === 'awaiting_tx' && g.display === 'new_tx' && g.suggestion.released === true && g.can_new_tx === true)
      || J({ h: h.state, g: [g.state, g.display, g.suggestion, g.can_new_tx] });
  });
  await check('a confirmed item whose transaction is in a branch the reader cannot read: the transaction id / ref / document and the ids in its basis are masked', async () => {
    const it = await addItem({ name: 'to-dmm.pdf', hint: 'other' });
    await confirm('admin', it.item_id, { version: await ver(it.item_id), transaction_id: T.txDmm.id });
    const g = await getItem('jed', it.item_id);
    const ga = await getItem('admin', it.item_id);
    return (g.state === 'confirmed' && g.transaction_id === null && g.tx_ref === null && g.document_id === null && g.tx_visible === false
      && g.confirm_basis.chosen_tx === null && ga.transaction_id === T.txDmm.id && ga.tx_ref === T.txDmm.ref) || J({ g: [g.transaction_id, g.tx_ref, g.confirm_basis], ga: ga.tx_ref });
  });
}

/* ================================================================== 11. supa.js */
async function secJs() {
  section('11. supa.js wrappers');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  const want = { inboxRegisterFiles: 'inbox_register_files', inboxMarkStored: 'inbox_mark_stored', inboxClaim: 'inbox_claim',
    inboxFileResult: 'inbox_file_result', inboxList: 'inbox_list', inboxGet: 'inbox_get', inboxCounts: 'inbox_counts', inboxSetKind: 'inbox_set_kind',
    inboxConfirm: 'inbox_confirm', inboxNewTransaction: 'inbox_new_transaction', inboxHide: 'inbox_hide', inboxRetry: 'inbox_retry' };
  await check('supa.js: every inbox RPC has its wrapper (calls its RPC, exported); inboxUploadBytes / inboxFileBlob / inboxFileUrl use the documents bucket and the inbox path', () => {
    const exp = js.slice(js.lastIndexOf('inboxRegisterFiles: inboxRegisterFiles') - 20);
    const miss = Object.keys(want).filter(k => {
      const i = js.indexOf('function ' + k + '(');
      return i < 0 || js.slice(i, i + 1600).indexOf("'" + want[k] + "'") < 0 || !exp.includes(k + ': ' + k);
    });
    const up = js.slice(js.indexOf('function inboxUploadBytes('), js.indexOf('function inboxUploadBytes(') + 900);
    const bl = js.slice(js.indexOf('function inboxFileBlob('), js.indexOf('function inboxFileBlob(') + 600);
    const ur = js.slice(js.indexOf('function inboxFileUrl('), js.indexOf('function inboxFileUrl(') + 900);
    return (miss.length === 0 && /storage\.from\('documents'\)\.upload\(/.test(up) && /upsert: false/.test(up) && /INBOX_PATH_RE\.test\(path\)/.test(up) && /var INBOX_PATH_RE = \/\^\[0-9a-f-\]\{36\}\\\/inbox\\\//.test(js)
      && /storage\.from\('documents'\)\.download\(/.test(bl) && /createSignedUrl\(/.test(ur)
      && ['inboxUploadBytes', 'inboxFileBlob', 'inboxFileUrl'].every(k => exp.includes(k + ': ' + k))) || 'missing ' + J(miss);
  });
  await check('supa.js: the payload keys of the wrappers are exactly the keys the RPCs accept (register, file result, list, confirm, new transaction)', () => {
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    const rpcKeys = (fn, v) => { const i = s.indexOf('CREATE OR REPLACE FUNCTION public.' + fn + '('); const m = s.slice(i, i + 9000).match(new RegExp('app\\.only_keys\\(' + (v || 'p') + ', ARRAY\\[([^\\]]*)\\]\\)')); return m ? m[1].match(/'([a-zA-Z0-9_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const jsKeys = name => { const m = js.match(new RegExp('var ' + name + ' = \\[([^\\]]*)\\];')); return m ? m[1].match(/'([a-zA-Z0-9_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const pairs = [['INBOX_FILE_KEYS', 'inbox_register_files', 'x'], ['INBOX_RESULT_KEYS', 'inbox_file_result'], ['INBOX_LIST_KEYS', 'inbox_list', 'f'],
      ['INBOX_CONFIRM_KEYS', 'inbox_confirm']];
    const bad = pairs.filter(([a, b, v]) => J(jsKeys(a)) !== J(rpcKeys(b, v))).map(([a, b, v]) => ({ a, js: jsKeys(a), sql: rpcKeys(b, v) }));
    return bad.length === 0 || J(bad);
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
  await q(`INSERT INTO app.ai_settings (org_id, enabled, consent_ack_at, consent_ack_by, consent_version, daily_request_cap) VALUES ($1, true, now(), $2, 'ai-doc-v2', 1000)
           ON CONFLICT (org_id) DO UPDATE SET daily_request_cap = 1000`, [A, U.admin]);
  pass('database ready (org A seed + org B fixture)');
  for (const s of [secPriv, secRegister, secQueue, secLink, secConfirm, secNewTx, secHideList, secFixes, secRecreated, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
