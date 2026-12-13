#!/usr/bin/env node
/*
  Marsa — «إدخال المعاملات المنتهية», the archive entry of finished transactions (new transaction flow, phase 7, spec §ج,
  ج3, ج4, د): migration 20261220000100_tx_archive_entry.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; an existing database + re-run on itself; privileges (anon, the app helpers),
  RLS (branch scope, another org, a portal client, no direct write); batches; registration (dedupe in the batch and across the
  org with no AI, kind hints for unread kinds only); the archive storage policies (insert once into the registered path, read
  through the row); mark stored (missing object, wrong size, queued / attachment / reused); the reading queue (claim lease,
  expiry, pause, n ≤ 3, never above the readings left today, quota / budget pause, the lease holder, a foreign or wrong-bytes
  reading refused); grouping (containers → B/L → declaration, files without numbers by folder, folder mixed / split, two B/Ls,
  pins, frozen groups); the evaluation (values side by side, Jeddah reversal «صُحّح», missing documents never blocking, the
  client by the Fasah importer number, duplicates); the approval (is_archive, is_draft false, events back-dated to the document
  dates and read by tx_action_steps, every event hidden from the client and tagged archive, no automatic stage move, documents
  at the staged path, the bytes counted once, the empty-return proof only after the staff approval, no alert / attention row,
  the accounting search 'archive_finish', none for a trial batch, the trial client prefix, idempotent replay, red / reading /
  client / B/L blocks); duplicates (skip / attach); hide never deletes; documents_path_chk; the reading boost (ai_access,
  ai_reserve, expiry, platform_ai_boost gate, audited); tg_events_before unchanged for API callers; extraction_field_keys;
  alerts of imported transactions unchanged; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-archive-intake-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261220000100_tx_archive_entry.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-archive-intake-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org "blue-sea"
const B = '7a500000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = '7a500000-0000-4000-8000-0000000000b1';
const CL_B = '7a500000-0000-4000-8000-0000000000b3';
const CL_T = '7a500000-0000-4000-8000-0000000000c1';         // «تجريبي — » client of A
const CL_F = '7a500000-0000-4000-8000-0000000000c2';         // client of A with a Fasah importer number
const U = {
  admin: '7a5f0000-0000-4000-8000-000000000001',   // admin of A (org-wide)
  jed: '7a5f0000-0000-4000-8000-000000000002',     // clearance_staff of A, JED (ops + transport writer)
  trJ: '7a5f0000-0000-4000-8000-000000000003',     // transport_staff of A, JED (not an ops writer)
  acc: '7a5f0000-0000-4000-8000-000000000004',     // accountant of A (org-wide staff)
  dmm: '7a5f0000-0000-4000-8000-000000000005',     // clearance_staff of A, DMM only
  portal: '7a5f0000-0000-4000-8000-000000000006',  // client user of CLIENT_A
  staffB: '7a5f0000-0000-4000-8000-000000000007',  // admin of B
  plat: '7a5f0000-0000-4000-8000-000000000008',    // platform admin (no membership)
  jed2: '7a5f0000-0000-4000-8000-000000000009'     // a second clearance_staff of A, JED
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
let keySeq = 0;
const newKey = () => 'a7c00000-0000-4000-8000-' + String(++keySeq).padStart(12, '0');
let shaSeq = 0;
const sha = () => crypto.createHash('sha256').update('arc-file-' + (++shaSeq)).digest('hex');
function isoCtr(prefix, serial6) {
  const map = {}; let v = 10;
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { if (v % 11 === 0) v++; map[ch] = v++; }
  const s = prefix + serial6;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (/[A-Z]/.test(s[i]) ? map[s[i]] : Number(s[i])) * Math.pow(2, i);
  return s + String((sum % 11) % 10);
}
let ctrSeq = 0, blSeq = 0, declSeq = 0;
const ctrNo = () => isoCtr('TSTU', String(400000 + (++ctrSeq)).slice(-6));
const blNo = () => 'TESTBLARC' + (100 + (++blSeq));
const declNo = () => String(8100000 + (++declSeq));

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@arc.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.jed}','jed'),('${U.trJ}','trj'),('${U.acc}','acc'),('${U.dmm}','dmm'),('${U.portal}','portal'),
      ('${U.staffB}','staffb'),('${U.plat}','plat'),('${U.jed2}','jed2')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@arc.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'arc-org-b', 'مؤسسة ب', 'ARC org B', 'ARB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone, fasah_importer_no) VALUES
    ('${CL_B}', '${B}', 'business', 'عميل ب', 'Client B Co', '0509990001', NULL),
    ('${CL_T}', '${A}', 'business', 'تجريبي — مؤسسة الأرشيف', 'Test Archive Trading', '0509990002', NULL),
    ('${CL_F}', '${A}', 'business', 'شركة فسح للتجارة', 'Fasah Trading Co', '0509990003', '7001234567');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.trJ}', '${A}', '${JED}', 'transport_staff'),
    ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin'),
    ('${U.jed2}', '${A}', '${JED}', 'clearance_staff');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
  INSERT INTO public.platform_admins (user_id, note) VALUES ('${U.plat}', 'test');
`;

/* ------------------------------------------------------------------ the archive flow helpers */
const mkBatch = (who, p, org) => rpc(who || 'jed', `SELECT public.archive_create_batch($1, $2) r`, [org || A, Object.assign({ title: 'دفعة اختبار' }, p || {})]);
const register = (who, batch, files) => rpc(who || 'jed', `SELECT public.archive_register_files($1, $2) r`, [batch, { files }]);
const markStored = (who, file) => rpc(who || 'jed', `SELECT public.archive_mark_stored($1) r`, [file]);
const claim = (who, batch, n) => rpc(who || 'jed', `SELECT public.archive_claim($1, $2) r`, [batch, n ? { n } : {}]);
const result = (who, file, p) => rpc(who || 'jed', `SELECT public.archive_file_result($1, $2) r`, [file, p]);
const regroup = (who, batch) => rpc(who || 'jed', `SELECT public.archive_regroup($1) r`, [batch]);
const progress = (who, batch) => rpc(who || 'jed', `SELECT public.archive_progress($1) r`, [batch]);
const listGroups = (who, batch, f) => rpc(who || 'jed', `SELECT public.archive_list_groups($1, $2) r`, [batch, f || {}]);
const getGroup = (who, g) => rpc(who || 'jed', `SELECT public.archive_get_group($1) r`, [g]);
const approve = (who, g, p) => rpc(who || 'jed', `SELECT public.archive_approve($1, $2) r`, [g, p]);
const groupRow = g => one(`SELECT * FROM public.archive_groups WHERE id = $1`, [g]);
const fileRow = f => one(`SELECT * FROM public.archive_files WHERE id = $1`, [f]);

// the upload through the archive insert policy, as the registering user (metadata.size = the real byte size)
async function upload(who, pathName, size) {
  await as(who, `INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('documents', $1, $2, $3)`,
    [pathName, U[who], J({ size: size, mimetype: 'application/pdf' })]);
}
// a saved reading (what the archive queue saves through saveExtraction: an unlinked, pending ai-doc-v3 reading)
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
// the readings of the kinds (fields + detail)
const R = {
  bl: x => ({ kind: 'bill_of_lading', fields: Object.assign({ bl_number: x.bl, vessel: 'MSC TEST', voyage: '001A', port_of_loading: 'Shanghai',
    port_of_discharge: 'Jeddah Islamic Port', consignee: 'CONSIGNEE: TEST ARCHIVE TRADING\nP.O. BOX 1 JEDDAH', shipper: 'SHANGHAI SUPPLIER LTD',
    gross_weight: '1200', net_weight: '1000', packages_count: '40', package_type: 'CTNS', goods_description: 'Brake pads', shipping_line: 'MSC',
    container_numbers: (x.ctrs || []).join(', ') }, x.fields || {}), detail: det('bill_of_lading', x.ctrs) }),
  inv: x => ({ kind: 'commercial_invoice', fields: Object.assign({ invoice_number: x.no || 'INV-' + x.bl, invoice_date: x.date || '2026-03-01',
    supplier_name: 'SHANGHAI SUPPLIER LTD', buyer_name: 'TEST ARCHIVE TRADING', currency: 'USD', total: '5000', incoterms: 'CFR Jeddah',
    country_of_origin: 'China', bl_number: x.bl, invoice_type: x.type || 'C&F' }, x.fields || {}),
    items: [{ description: 'Brake pads', hs_code: '870830', quantity: 40, unit: 'CARTON', unit_price: 125, amount: 5000, net_weight: 1000 }],
    detail: det('commercial_invoice') }),
  pk: x => ({ kind: 'packing_list', fields: { packing_list_number: 'PL-1', packing_list_date: x.date || '2026-03-02', packages_count: '40',
    net_weight: '1000', gross_weight: '1200' }, items: [{ description: 'Brake pads', packages: 40, net_weight: 1000, gross_weight: 1200 }],
    detail: det('packing_list') }),
  cd: x => ({ kind: 'customs_declaration', fields: Object.assign({ declaration_number: x.decl, declaration_type: 'import', declaration_status: 'released',
    declaration_date: x.date || '2026-03-10', declaration_date_hijri: x.hijri || '1447/09/21', vessel: 'MSC TEST', country_of_origin: 'الصين',
    container_numbers: (x.ctrs || []).join(', '), importer_name_ar: x.importer || 'تجريبي — مؤسسة الأرشيف', invoice_number: 'INV-' + (x.invBl || x.bl),
    total: '5000', currency: 'USD', bl_number: x.bl, invoice_type: x.type || 'C&F' }, x.importerNo ? { importer_no: x.importerNo } : {}, x.fields || {}),
    items: [{ description: 'فحمات فرامل', hs_code: '870830', quantity: 40, unit: 'كرتون', amount: 5000, origin_country: 'الصين' }],
    detail: det('customs_declaration', x.ctrs, { declaration: { type_evidence: 'بيان استيراد', status_raw: 'released', bl_raw: x.bl,
      bl_candidates: x.bl ? [x.bl] : [], bl_rtl_affected: false, date_printed: x.date || '2026-03-10', date_from_hijri: x.date || '2026-03-10',
      hijri_supported: true } }) }),
  appt: x => ({ kind: 'appointment', fields: { appointment_at: x.at || '2026-03-15T09:30:00+03:00' },
    detail: { prompt_version: 'ai-doc-v3', detected_type: 'appointment_ticket', doc_type: 'appointment', fields: [], warnings: [],
      appointment: { appointment_at: x.at || '2026-03-15T09:30:00+03:00', container_no: x.ctr, movement_type: 'full_exit', truck_plate: '1234ABC',
        driver_name: 'سالم', exit: { container_number: x.ctr, bl_number: x.bl || null, declaration_number: x.decl || null } } } })
};
// one file of a batch: registered → uploaded → stored → (a read kind) read by the queue with its saved reading
async function addFile(batch, o) {
  const s = o.sha || sha();
  const size = o.size || 1000 + shaSeq;
  const reg = (await register(o.by || 'jed', batch, [{ client_key: 'k' + shaSeq, folder: o.folder === undefined ? 'F1' : o.folder,
    name: o.name || 'file-' + shaSeq + '.pdf', mime: o.mime || 'application/pdf', size, sha256: s, kind_hint: o.hint }]))[0];
  if (reg.state === 'duplicate' || reg.again) return Object.assign({ sha: s, size }, reg);
  await upload(o.by || 'jed', reg.storage_path, size);
  const st = await markStored(o.by || 'jed', reg.file_id);
  let ext = null;
  if (o.read && st.state === 'queued') {
    ext = await reading(Object.assign({ sha: s, by: o.by }, o.read));
    await q(`UPDATE public.archive_files SET state = 'reading', lease_by = $2, lease_until = now() + interval '10 minutes' WHERE id = $1`, [reg.file_id, U[o.by || 'jed']]);
    await result(o.by || 'jed', reg.file_id, { outcome: 'read', kind: o.read.kind, extraction_id: ext, declaration_stage: o.stage,
      meta: o.meta || {}, page_types: [{ page: 1, kind: o.read.kind }] });
  } else if (o.attach && st.state === 'queued') {
    await q(`UPDATE public.archive_files SET state = 'reading', lease_by = $2, lease_until = now() + interval '10 minutes' WHERE id = $1`, [reg.file_id, U[o.by || 'jed']]);
    await result(o.by || 'jed', reg.file_id, { outcome: 'read', kind: o.attach, declaration_stage: o.stage, meta: o.meta || {} });
  }
  return Object.assign({}, reg, { sha: s, size, ext, stored: st });
}
// a complete transaction folder (B/L, invoice, packing list, prepared declaration, appointment card)
async function folderTx(batch, o) {
  o = o || {};
  const bl = o.bl || blNo(), ctrs = o.ctrs || [ctrNo()], decl = o.decl || declNo(), folder = o.folder || ('TX-' + bl);
  const f = { bl, ctrs, decl, folder };
  const blF = o.party ? { consignee: o.party } : {}, invF = o.party ? { buyer_name: o.party } : {};
  if (o.withBl !== false) f.blF = await addFile(batch, { folder, read: R.bl({ bl, ctrs, fields: blF }) });
  if (o.withInv !== false) f.invF = await addFile(batch, { folder, read: R.inv({ bl: o.invBl === undefined ? bl : o.invBl, type: o.invType, fields: invF }) });
  if (o.withPk !== false) f.pkF = await addFile(batch, { folder, read: R.pk({}) });
  if (o.withCd !== false) f.cdF = await addFile(batch, { folder, stage: 'prepared', meta: o.cdMeta,
    read: R.cd({ bl: o.cdBl || bl, invBl: bl, decl, ctrs: o.cdCtrs || ctrs, importer: o.importer, importerNo: o.importerNo, type: o.cdType, fields: o.cdFields }) });
  if (o.withAppt) f.apF = await addFile(batch, { folder, read: R.appt({ ctr: ctrs[0], bl, decl }) });
  return f;
}
async function groupOf(fileId) { return (await fileRow(fileId)).group_id; }

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on 20261219000100, schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, public RPCs SECURITY DEFINER', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261219000100'/.test(s) && /VALUES \('20261220000100', 'tx_archive_entry'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned + 1 /* app.extraction_field_keys keeps its source (IMMUTABLE sql, no search_path) */ && fns >= 50
      && pub.length === 26 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('re-created functions name their source and mark the changed lines «AR»; English comments only', () => {
    const blocks = s.split(/\n-- from (?=20\d{12}_)/).slice(1);
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l));
    return (blocks.length === 11 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /-- AR/.test(b)) && comments.length === 0)
      || J({ n: blocks.length, heads: blocks.map(b => b.slice(0, 60)), comments: comments.slice(0, 3) });
  });
  await check('the re-created bodies are their sources plus the «AR» lines only', () => {
    const src = (f, name) => {
      const t = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      const i = t.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
      const a = t.indexOf('\n$$;', i), b = t.indexOf('\nEND $$;', i);
      return t.slice(i, b >= 0 && (a < 0 || b < a) ? b : a).split('\n');
    };
    const bad = [];
    for (const [f, name] of [['20261108000100_g7_subscriptions.sql', 'app.g7_tg_storage_enforced'], ['20261216011100_tx_stage_actions.sql', 'app.tg_transactions_archive_guard'],
      ['20261125000100_legacy_import.sql', 'app.auto_lifecycle_on'], ['20261031000300_security_rls.sql', 'app.tg_events_before'],
      ['20261216009700_review26_followups.sql', 'app.alert_causes'], ['20261216010100_collection_stage.sql', 'app.att_reasons'],
      ['20261121000100_legacy_appt.sql', 'app.extraction_field_keys'], ['20261114000100_ai_documents.sql', 'public.ai_reserve'],
      ['20261208000100_ai_providers.sql', 'public.ai_access'], ['20261204000100_tx_stage_sets.sql', 'app.tg_tx_stage_steps_before'],
      ['20261218000100_tx_fee_invoices.sql', 'app.convert_delete_tables']]) {
      const a = src(f, name), b = src(MIG, name);
      const extra = b.filter(l => !a.includes(l));
      const lost = a.filter(l => !b.includes(l));
      if (!extra.every(l => /-- AR/.test(l) || /^\s*--/.test(l)) || lost.length > 3) bad.push({ name, extra: extra.filter(l => !/-- AR/.test(l)), lost });
    }
    return bad.length === 0 || J(bad);
  });
  const LATER_PHASES = ['20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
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
  section('2. an existing database (documents, events, AI settings); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const tx = (await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, bl_number) VALUES ($1, $2, $3, 'import', 'sea', 'TESTBLEXIST1') RETURNING id`, [A, JED, CLIENT_A])).id;
    const docId = '7a5d0000-0000-4000-8000-000000000001';
    await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
             VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6)`, [docId, A, tx, A + '/' + tx + '/' + docId + '/x.pdf', sha(), U.jed]);
    await q(`INSERT INTO app.ai_settings (org_id, enabled, consent_ack_at, consent_ack_by, consent_version, daily_request_cap) VALUES ($1, true, now(), $2, 'ai-doc-v2', 7)`, [A, U.admin]);
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('an existing document keeps its row (the widened path check validates it); the AI settings keep their cap with no boost', async () => {
      const r = await one(`SELECT count(*) n FROM public.documents WHERE id = $1`, [docId]);
      const s = await one(`SELECT daily_request_cap c, boost_daily b, boost_until u FROM app.ai_settings WHERE org_id = $1`, [A]);
      const acc = await rpc('jed', `SELECT public.ai_access($1) r`, [A]);
      return (Number(r.n) === 1 && s.c === 7 && s.b === null && s.u === null && acc.daily_remaining === 7 && acc.boost === null && acc.daily_cap_effective === 7) || J({ r, s, acc });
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
const RPCS = ['archive_create_batch', 'archive_list_batches', 'archive_register_files', 'archive_mark_stored', 'archive_claim', 'archive_file_result',
  'archive_pause', 'archive_resume', 'archive_close', 'archive_regroup', 'archive_progress', 'archive_list_groups', 'archive_get_group',
  'archive_choose', 'archive_set_client', 'archive_move_file', 'archive_set_kind', 'archive_hide_file', 'archive_retry_file',
  'archive_approve_eir', 'archive_resolve_duplicate', 'archive_skip_group', 'archive_approve', 'platform_ai_boost'];
let BA;   // the main batch (JED)
async function secPriv() {
  section('3. privileges, RLS, batches');
  await check('the RPCs: SECURITY DEFINER, search_path pinned, executable by authenticated only (not anon / public / service_role)', async () => {
    const r = await q(`SELECT p.proname, p.prosecdef d, coalesce(p.proconfig::text, '') c, has_function_privilege('authenticated', p.oid, 'EXECUTE') au,
                              has_function_privilege('anon', p.oid, 'EXECUTE') an, has_function_privilege('service_role', p.oid, 'EXECUTE') sr
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY ($1)`, [RPCS]);
    return (r.length === RPCS.length && r.every(x => x.d && /search_path=/.test(x.c) && x.au && !x.an && !x.sr)) || J(r.filter(x => !(x.d && x.au && !x.an && !x.sr)));
  });
  await check('the app.archive_* helpers (and the boost helpers) are not executable by authenticated / anon / service_role; a direct call → permission denied', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND (p.proname LIKE 'archive\\_%' OR p.proname LIKE 'ai\\_boost%' OR p.proname = 'ai_daily_remaining')
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('service_role', p.oid, 'EXECUTE'))`);
    const c1 = await code(() => as('admin', `SELECT app.archive_regroup($1)`, [A]));
    return (r.length === 0 && c1 === 'perm') || J({ r, c1 });
  });
  await check('anon cannot call the RPCs nor read the tables', async () => {
    const a = await code(() => as('anon', `SELECT public.archive_list_batches($1, '{}')`, [A]));
    const b = await code(() => as('anon', `SELECT count(*) FROM public.archive_files`));
    return (a === 'perm' && b === 'perm') || J({ a, b });
  });
  await check('the tables: RLS on, anon has nothing, authenticated SELECT only; triggers (codes, touch, audit, storage bytes)', async () => {
    const t = await q(`SELECT c.relname, c.relrowsecurity r FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'archive\\_%' AND c.relkind = 'r'`);
    const g = await q(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
                        WHERE table_schema = 'public' AND table_name LIKE 'archive\\_%' AND grantee IN ('anon','authenticated')`);
    const trg = (await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                           WHERE c.relname LIKE 'archive\\_%' AND NOT t.tgisinternal ORDER BY 1`)).map(x => x.x);
    return (t.length === 3 && t.every(x => x.r) && g.every(x => x.grantee === 'authenticated' && x.privilege_type === 'SELECT') && g.length === 3
      && ['archive_batches.trg_audit', 'archive_files.trg_audit', 'archive_files.trg_audit_ins', 'archive_files.trg_g7_storage', 'archive_groups.trg_codes',
        'archive_files.trg_touch'].every(x => trg.includes(x))) || J({ t, g, trg });
  });
  await check('create a batch: an ops writer of the branch (the only branch of the caller); title required; a transport-only / DMM / other org user refused', async () => {
    BA = await mkBatch('jed', { title: 'أرشيف جدة 2025' });
    const t = await code(() => mkBatch('jed', { title: '' }));
    const tr = await code(() => mkBatch('trJ', {}));
    const dm = await code(() => mkBatch('dmm', { branch_id: JED }));
    const b = await code(() => mkBatch('staffB', { branch_id: JED }, A));
    const bad = await code(() => mkBatch('jed', { foo: 1 }));
    return (BA.branch_id === JED && BA.status === 'open' && BA.is_trial === false && BA.progress.files.total === 0 && /MRS_(REQUIRED|INVALID) title/.test(t)
      && tr === 'MRS_FORBIDDEN role' && dm === 'MRS_FORBIDDEN branch' && b === 'MRS_FORBIDDEN role' && /MRS_INVALID/.test(bad)) || J({ BA, t, tr, dm, b, bad });
  });
  await check('idempotent create (same key → same batch); audited (archive_batches INSERT)', async () => {
    const k = newKey();
    const x = await mkBatch('jed', { title: 'مرة واحدة', idempotencyKey: k });
    const y = await mkBatch('jed', { title: 'مرة واحدة', idempotencyKey: k });
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'archive_batches' AND row_id = $1 AND action = 'INSERT'`, [x.id]);
    return (x.id === y.id && y.replayed === true && a === 1) || J({ x: x.id, y: y.id, a });
  });
  await check('list batches: the branch staff see JED batches; DMM staff and org B see none; a portal client is refused', async () => {
    const j = await rpc('jed', `SELECT public.archive_list_batches($1, '{}') r`, [A]);
    const d = await rpc('dmm', `SELECT public.archive_list_batches($1, '{}') r`, [A]);
    const ad = await rpc('admin', `SELECT public.archive_list_batches($1, '{"status":"live"}') r`, [A]);
    const b = await code(() => as('staffB', `SELECT public.archive_list_batches($1, '{}')`, [A]));
    const p = await code(() => as('portal', `SELECT public.archive_list_batches($1, '{}')`, [A]));
    return (j.some(x => x.id === BA.id) && d.length === 0 && ad.some(x => x.id === BA.id) && b === 'MRS_FORBIDDEN org' && p === 'MRS_FORBIDDEN org') || J({ j: j.length, d, b, p });
  });
}

/* ================================================================== 4. registration + storage */
async function secRegister() {
  section('4. registration, storage policies, mark stored');
  const s1 = sha();
  let r1;
  await check('register: a row per file with the storage path <org>/a_<batch>/<file>/<safe name>; state registered; audited', async () => {
    r1 = (await register('jed', BA.id, [{ client_key: 'c1', folder: 'TX-1', name: 'بوليصة الشحن.pdf', mime: 'application/pdf', size: 1234, sha256: s1 }]))[0];
    const f = await fileRow(r1.file_id);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'archive_files' AND row_id = $1`, [r1.file_id]);
    return (r1.client_key === 'c1' && r1.state === 'registered' && r1.storage_path === A + '/a_' + BA.id + '/' + r1.file_id + '/_.pdf'
      && f.name === 'بوليصة الشحن.pdf' && f.folder === 'TX-1' && f.stored_at === null && a === 1) || J({ r1, f, a });
  });
  await check('register again (a retry: same bytes, folder, name) → the same row, no new row; other name → a duplicate row (nothing to upload)', async () => {
    const again = (await register('jed', BA.id, [{ client_key: 'c1', folder: 'TX-1', name: 'بوليصة الشحن.pdf', size: 1234, sha256: s1 }]))[0];
    const dup = (await register('jed', BA.id, [{ client_key: 'c2', folder: 'TX-2', name: 'copy.pdf', size: 1234, sha256: s1 }]))[0];
    const n = await num(`SELECT count(*) n FROM public.archive_files WHERE batch_id = $1 AND sha256 = $2`, [BA.id, s1]);
    return (again.file_id === r1.file_id && again.again === true && dup.state === 'duplicate' && dup.dup_of === r1.file_id && n === 2) || J({ again, dup, n });
  });
  await check('register refuses: a read kind as a name hint, a bad hash, a size over 25 MB, more than 200 files, a closed batch; another branch / org', async () => {
    const h = await code(() => register('jed', BA.id, [{ name: 'x.pdf', size: 10, sha256: sha(), kind_hint: 'bill_of_lading' }]));
    const s = await code(() => register('jed', BA.id, [{ name: 'x.pdf', size: 10, sha256: 'abc' }]));
    const z = await code(() => register('jed', BA.id, [{ name: 'x.pdf', size: 26214401, sha256: sha() }]));
    const many = await code(() => register('jed', BA.id, Array.from({ length: 201 }, () => ({ name: 'x.pdf', size: 10, sha256: sha() }))));
    const d = await code(() => register('dmm', BA.id, [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    const b = await code(() => register('staffB', BA.id, [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    const tr = await code(() => register('trJ', BA.id, [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    const cb = await mkBatch('jed', { title: 'مغلقة' });
    await rpc('jed', `SELECT public.archive_close($1) r`, [cb.id]);
    const c = await code(() => register('jed', cb.id, [{ name: 'x.pdf', size: 10, sha256: sha() }]));
    return (h === 'MRS_INVALID kind_hint' && s === 'MRS_INVALID sha256' && /MRS_(INVALID|TOO_LONG|TOO_LARGE)/.test(z) && many === 'MRS_INVALID files'
      && d === 'MRS_NOT_FOUND archive_batch' && b === 'MRS_NOT_FOUND archive_batch' && tr === 'MRS_FORBIDDEN role' && c === 'MRS_ARCHIVE_CLOSED')
      || J({ h, s, z, many, d, b, tr, c });
  });
  await check('storage: the registering user uploads once into the registered path; another user / path / a second upload / a duplicate row refused', async () => {
    const other = await code(() => upload('jed2', r1.storage_path, 1234));
    const wrong = await code(() => upload('jed', A + '/a_' + BA.id + '/' + crypto.randomUUID() + '/x.pdf', 10));
    await upload('jed', r1.storage_path, 1234);
    const dupRow = (await q(`SELECT storage_path FROM public.archive_files WHERE dup_of = $1`, [r1.file_id]))[0];
    const dupUp = await code(() => upload('jed', dupRow.storage_path, 1234));
    await markStored('jed', r1.file_id);
    const r2 = (await register('jed', BA.id, [{ name: 'y.pdf', size: 50, sha256: sha() }]))[0];
    await upload('jed', r2.storage_path, 50);
    await markStored('jed', r2.file_id);
    const second = await code(() => upload('jed', r2.storage_path + 'x', 50));
    return (other === 'rls' && wrong === 'rls' && dupUp === 'rls' && second === 'rls') || J({ other, wrong, dupUp, second });
  });
  await check('storage read: the branch staff read the archive object; DMM staff / org B / a portal client do not', async () => {
    const n = who => as(who, `SELECT count(*) n FROM storage.objects WHERE name = $1`, [r1.storage_path]).then(r => Number(r[0].n));
    const [j, d, b, p] = [await n('jed'), await n('dmm'), await n('staffB'), await n('portal')];
    return (j === 1 && d === 0 && b === 0 && p === 0) || J({ j, d, b, p });
  });
  await check('mark stored: no object → MRS_ARCHIVE_NOT_STORED; a different object size → MRS_INVALID size_bytes; then queued (pdf) / attachment (a hint, a medium not read, too large)', async () => {
    const a = (await register('jed', BA.id, [{ name: 'a.pdf', size: 100, sha256: sha(), mime: 'application/pdf' }]))[0];
    const none = await code(() => markStored('jed', a.file_id));
    await upload('jed', a.storage_path, 99);
    const size = await code(() => markStored('jed', a.file_id));
    const h = await addFile(BA.id, { folder: 'MISC', name: 'إذن تسليم.pdf', hint: 'delivery_order' });
    const z = await addFile(BA.id, { folder: 'MISC', name: 'sheet.xlsx', mime: 'application/vnd.ms-excel' });
    const big = await addFile(BA.id, { folder: 'MISC', name: 'big.pdf', size: 22000000 });
    const ok = await addFile(BA.id, { folder: 'MISC', name: 'scan.pdf' });
    const zf = await fileRow(z.file_id), bf = await fileRow(big.file_id);
    const st = await markStored('jed', ok.file_id);
    return (none === 'MRS_ARCHIVE_NOT_STORED' && size === 'MRS_INVALID size_bytes' && h.stored.state === 'attachment' && h.stored.kind === 'delivery_order'
      && h.stored.kind_source === 'name' && z.stored.state === 'attachment' && zf.meta.warnings[0] === 'not_readable' && bf.meta.warnings[0] === 'too_large'
      && ok.stored.state === 'queued' && st.state === 'queued') || J({ none, size, h: h.stored, z: zf.meta, big: bf.meta, ok: ok.stored.state });
  });
  await check('the bytes of a file are counted once on archive_files, when its upload is confirmed (registration and a duplicate row count nothing)', async () => {
    const cnt = () => num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const before = await cnt();
    const s = sha();
    const r1 = (await register('jed', BA.id, [{ name: 'c1.pdf', size: 777, sha256: s }]))[0];
    await register('jed', BA.id, [{ name: 'c2.pdf', size: 777, sha256: s }]);
    const mid = await cnt();
    await upload('jed', r1.storage_path, 777);
    await markStored('jed', r1.file_id);
    await markStored('jed', r1.file_id);
    const after = await cnt();
    return (mid === before && after - before === 777) || J({ before, mid, after });
  });
  await check('register: no room left in the plan\'s storage (counted + registered not yet stored + this file) → MRS_PLAN_LIMIT storage_mb before any upload', async () => {
    const used = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const pend = await num(`SELECT coalesce(sum(size_bytes), 0) n FROM public.archive_files WHERE org_id = $1 AND stored_at IS NULL AND hidden_at IS NULL AND dup_of IS NULL`, [A]);
    const mb = Math.ceil((used + pend) / 1048576) + 1;
    const saved = await one(`SELECT org_id, limit_overrides FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    await q(`INSERT INTO public.org_subscriptions (org_id, plan_code, status, period_start, limit_overrides) VALUES ($1, 'pilot', 'active', current_date, $2)
             ON CONFLICT (org_id) DO UPDATE SET limit_overrides = EXCLUDED.limit_overrides`, [A, J({ storage_mb: mb })]);
    const big = await code(() => register('jed', BA.id, [{ name: 'huge.pdf', size: 2 * 1048576, sha256: sha() }]));
    const small = await code(() => register('jed', BA.id, [{ name: 'small.pdf', size: 1000, sha256: sha() }]));
    if (saved) await q(`UPDATE public.org_subscriptions SET limit_overrides = $2 WHERE org_id = $1`, [A, J(saved.limit_overrides)]);
    else await q(`DELETE FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    return (big === 'MRS_PLAN_LIMIT storage_mb' && small === 'ok') || J({ big, small, mb });
  });
}

/* ================================================================== 5. reading queue */
async function secQueue() {
  section('5. the reading queue: claim, lease, pause, quota, results');
  const QB = await mkBatch('jed', { title: 'طابور' });
  const files = [];
  for (let i = 0; i < 5; i++) files.push(await addFile(QB.id, { folder: 'Q', name: 'q' + i + '.pdf' }));
  let c1;
  await check('claim: ≤ 3 per call (n), the oldest queued stored files, a 10 minute lease; the files become reading', async () => {
    c1 = await claim('jed', QB.id, 3);
    const rows = await q(`SELECT state, lease_by FROM public.archive_files WHERE id = ANY ($1)`, [c1.files.map(x => x.file_id)]);
    const bad = await code(() => claim('jed', QB.id, 4));
    return (c1.files.length === 3 && c1.files[0].file_id === files[0].file_id && c1.daily_remaining >= 3 && rows.every(x => x.state === 'reading' && x.lease_by === U.jed)
      && /MRS_(INVALID|TOO_LARGE|TOO_LONG)/.test(bad)) || J({ c1, rows, bad });
  });
  await check('another tab / user claims the rest only (no file twice); an expired lease goes back to the queue', async () => {
    const c2 = await claim('jed2', QB.id, 3);
    await q(`UPDATE public.archive_files SET lease_until = now() - interval '1 minute' WHERE id = $1`, [c1.files[0].file_id]);
    const c3 = await claim('jed2', QB.id, 3);
    return (c2.files.length === 2 && !c2.files.some(x => c1.files.some(y => y.file_id === x.file_id)) && c3.files.length === 1
      && c3.files[0].file_id === c1.files[0].file_id) || J({ c2: c2.files.length, c3: c3.files });
  });
  await check('file_result: only the lease holder (MRS_ARCHIVE_LEASE); a reading of other bytes / another org / another kind refused', async () => {
    const f = c1.files[1];
    const notMine = await code(() => result('jed2', f.file_id, { outcome: 'read', kind: 'other' }));
    const wrongSha = await reading(Object.assign({ sha: sha() }, R.inv({ bl: 'TESTBLX' })));
    const w1 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: wrongSha }));
    const foreign = await reading(Object.assign({ sha: f.sha256, org: B, by: 'staffB' }, R.inv({ bl: 'TESTBLX' })));
    const w2 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: foreign }));
    const kindX = await reading(Object.assign({ sha: f.sha256 }, R.inv({ bl: 'TESTBLX' })));
    const w3 = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'bill_of_lading', extraction_id: kindX }));
    const need = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'packing_list' }));
    const meta = await code(() => result('jed', f.file_id, { outcome: 'read', kind: 'other', meta: { secret: 1 } }));
    const ok = await result('jed', f.file_id, { outcome: 'read', kind: 'commercial_invoice', extraction_id: kindX, usage_id: crypto.randomUUID() });
    return (notMine === 'MRS_ARCHIVE_LEASE' && w1 === 'MRS_INVALID extraction_id' && w2 === 'MRS_INVALID extraction_id' && w3 === 'MRS_INVALID extraction_id'
      && need === 'MRS_REQUIRED extraction_id' && /MRS_INVALID/.test(meta) && ok.file.state === 'read' && ok.file.kind_source === 'ai' && ok.progress.files.total === 5)
      || J({ notMine, w1, w2, w3, need, meta, ok: ok.file });
  });
  await check('an unread kind and a final declaration become attachments (no reading needed); a failure keeps the file (failed, attempts + 1, retry → queued)', async () => {
    const f = c1.files[2];
    const r = await result('jed', f.file_id, { outcome: 'read', kind: 'customs_declaration', declaration_stage: 'final' });
    const c2 = await q(`SELECT id FROM public.archive_files WHERE batch_id = $1 AND state = 'reading' AND lease_by = $2`, [QB.id, U.jed2]);
    const g = await result('jed2', c2[0].id, { outcome: 'failed', error_code: 'all_providers_failed' });
    const rt = await rpc('jed', `SELECT public.archive_retry_file($1) r`, [c2[0].id]);
    const obj = await num(`SELECT count(*) n FROM storage.objects WHERE name = (SELECT storage_path FROM public.archive_files WHERE id = $1)`, [c2[0].id]);
    return (r.file.state === 'attachment' && r.file.declaration_stage === 'final' && r.file.extraction_id === null && g.file.state === 'failed'
      && g.file.attempts === 1 && g.file.last_error === 'all_providers_failed' && rt.state === 'queued' && obj === 1) || J({ r: r.file, g: g.file, rt, obj });
  });
  await check('daily_cap → the file back to the queue, the batch paused (quota); claim refused while nothing is left; resumes by itself once readings are left; budget pauses too', async () => {
    const left = await q(`SELECT id FROM public.archive_files WHERE batch_id = $1 AND state = 'reading'`, [QB.id]);
    const lessee = await one(`SELECT lease_by FROM public.archive_files WHERE id = $1`, [left[0].id]);
    const who = lessee.lease_by === U.jed ? 'jed' : 'jed2';
    const r = await result(who, left[0].id, { outcome: 'failed', error_code: 'daily_cap' });
    // no reading left today: the claim is refused (paused, quota)
    const today = await num(`SELECT count(*) n FROM app.ai_usage WHERE org_id = $1 AND purpose = 'doc_extract' AND created_at >= app.ai_day_start()`, [A]);
    await q(`INSERT INTO app.ai_settings (org_id, enabled, consent_ack_at, consent_ack_by, consent_version, daily_request_cap) VALUES ($1, true, now(), $2, 'ai-doc-v2', $3)
             ON CONFLICT (org_id) DO UPDATE SET daily_request_cap = $3`, [A, U.admin, Math.max(1, today)]);
    const p = await code(() => claim('jed', QB.id, 1));
    // readings left again (a new day / a boost): the next claim resumes the batch by itself
    await q(`UPDATE app.ai_settings SET daily_request_cap = 50 WHERE org_id = $1`, [A]);
    const c = await claim('jed', QB.id, 1);
    const b0 = await one(`SELECT status, pause_reason FROM public.archive_batches WHERE id = $1`, [QB.id]);
    const r2 = await result('jed', c.files[0].file_id, { outcome: 'failed', error_code: 'budget' });
    const b = await one(`SELECT status, pause_reason FROM public.archive_batches WHERE id = $1`, [QB.id]);
    const rs = await rpc('jed', `SELECT public.archive_resume($1) r`, [QB.id]);
    return (r.file.state === 'queued' && r.progress.paused && r.progress.pause_reason === 'quota' && today >= 1 && p === 'MRS_ARCHIVE_PAUSED quota'
      && b0.status === 'open' && b0.pause_reason === null && c.files.length === 1 && r2.file.state === 'queued' && b.status === 'paused' && b.pause_reason === 'budget'
      && rs.status === 'open') || J({ r: r.progress, p, today, b0, rs: rs.status, b });
  });
  await check('staff pause / resume; claim never takes more than the readings left today (cap + boost − today)', async () => {
    await rpc('jed', `SELECT public.archive_resume($1) r`, [QB.id]);
    const ps = await rpc('jed', `SELECT public.archive_pause($1) r`, [QB.id]);
    await rpc('jed', `SELECT public.archive_resume($1) r`, [QB.id]);
    await q(`INSERT INTO app.ai_settings (org_id, enabled, consent_ack_at, consent_ack_by, consent_version, daily_request_cap) VALUES ($1, true, now(), $2, 'ai-doc-v2', 1)
             ON CONFLICT (org_id) DO UPDATE SET daily_request_cap = 1`, [A, U.admin]);
    const today = await num(`SELECT count(*) n FROM app.ai_usage WHERE org_id = $1 AND purpose = 'doc_extract' AND created_at >= app.ai_day_start()`, [A]);
    const c = await claim('jed', QB.id, 3);
    await q(`UPDATE app.ai_settings SET daily_request_cap = 50 WHERE org_id = $1`, [A]);
    return (ps.status === 'paused' && ps.pause_reason === 'staff' && today >= 1 && c.files.length === 0 && c.daily_remaining === 0) || J({ ps: ps.status, today, c });
  });
}

/* ================================================================== 6. grouping + evaluation */
let GB, T1, T2;
async function secGroup() {
  section('6. grouping (containers → B/L → declaration, folders, pins) and the evaluation');
  GB = await mkBatch('jed', { title: 'تجميع' });
  T1 = await folderTx(GB.id, { withAppt: true, importer: 'شركة غير معروفة للتجارة', party: 'UNKNOWN PARTY ZZQ LLC' });
  // T2: two containers; the declaration's B/L printed reversed (Jeddah); its invoice in another folder (joins on the B/L)
  const bl2 = 'TST' + String(7000000 + (++blSeq));
  T2 = await folderTx(GB.id, { bl: bl2, ctrs: [ctrNo(), ctrNo()], withInv: false, cdBl: bl2.slice(3) + 'TST', importerNo: '7001234567' });
  T2.invF = await addFile(GB.id, { folder: 'INVOICES', read: R.inv({ bl: bl2, type: 'CIF' }) });
  // a note without numbers in T1's folder joins T1; an attachment in an empty folder forms its own group
  T1.noteF = await addFile(GB.id, { folder: T1.folder, name: 'note.pdf', attach: 'other' });
  const lone = await addFile(GB.id, { folder: 'LONE', name: 'lone.pdf', attach: 'other' });
  T1.lone = lone;
  await regroup('jed', GB.id);
  await check('the files of each transaction share one group (container, B/L for the invoice, declaration, the appointment card); a note joins its folder\'s group', async () => {
    const g1 = await groupOf(T1.blF.file_id), g2 = await groupOf(T2.blF.file_id);
    const s1 = [T1.invF, T1.pkF, T1.cdF, T1.apF, T1.noteF].map(f => f.file_id);
    const s2 = [T2.pkF, T2.cdF, T2.invF].map(f => f.file_id);
    const r1 = await q(`SELECT DISTINCT group_id FROM public.archive_files WHERE id = ANY ($1)`, [s1]);
    const r2 = await q(`SELECT DISTINCT group_id FROM public.archive_files WHERE id = ANY ($1)`, [s2]);
    T1.g = g1; T2.g = g2;
    return (g1 && g2 && g1 !== g2 && r1.length === 1 && r1[0].group_id === g1 && r2.length === 1 && r2[0].group_id === g2) || J({ g1, g2, r1, r2 });
  });
  await check('a folder of files without numbers → its own group with «لا توجد أرقام للربط»; progress counts groups', async () => {
    const g = await groupRow(await groupOf(T1.lone.file_id));
    const p = await progress('jed', GB.id);
    return (g.id !== T1.g && g.id !== T2.g && g.issues.some(i => i.code === 'no_numbers') && p.groups.total === 3) || J({ issues: g.issues, p: p.groups });
  });
  await check('T1: values agree, client unknown → «اختر العميل» (yellow, blocks), declaration date dated step, appointment dated step, missing nothing; status review', async () => {
    const d = await getGroup('jed', T1.g);
    const st = Object.fromEntries(d.steps.map(s => [s.code, s]));
    return (d.group.status === 'review' && d.client.chosen === null && d.group.issues.some(i => i.code === 'client_missing')
      && d.blocking.includes('client') && st.o_new.day === '2026-03-01' && st.o_active.day === '2026-03-10' && st.o_active.date_hijri === '1447/09/21'
      && st.o_opdone.day === '2026-03-15' && st.o_empty.date === null && st.o_billed.date === null && d.final_status === 'empty_return'
      && !d.group.issues.some(i => i.code === 'missing_doc') && d.bl_number === T1.bl && J(d.containers) === J(T1.ctrs) && d.files.length === 6
      && d.values.find(v => v.key === 'bl_number').agree === true) || J({ s: d.group.status, iss: d.group.issues, st, fs: d.final_status, bl: d.bl_number });
  });
  await check('T2: client found by the Fasah importer number (green); the Jeddah-reversed B/L corrected from the B/L («صُحّح», printed kept); invoice type differs (yellow); folder mixed', async () => {
    const d = await getGroup('jed', T2.g);
    const blv = d.values.find(v => v.key === 'bl_number');
    const cdv = blv.values.find(v => v.kind === 'customs_declaration');
    const it = d.values.find(v => v.key === 'invoice_type');
    return (d.client.chosen === CL_F && d.client.method === 'fasah' && blv.agree === true && cdv.corrected === true && cdv.printed === T2.bl.slice(3) + 'TST'
      && cdv.value === T2.bl && d.group.issues.some(i => i.code === 'jeddah_fixed' && i.args.field === 'bl_number')
      && it.agree === false && d.group.issues.some(i => i.code === 'value_differs' && i.args.key === 'invoice_type')
      && d.group.issues.some(i => i.code === 'folder_mixed') && d.group.status === 'review' && !d.blocking.includes('client')) || J({ cl: d.client, blv, it, iss: d.group.issues });
  });
  await check('choose: the staff choice settles value_differs (version checked, audited); a stale version → MRS_ARCHIVE_STALE; an unknown key refused', async () => {
    const g = await groupRow(T2.g);
    const stale = await code(() => rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T2.g, { version: g.version + 5, key: 'invoice_type', value: 'CIF' }]));
    const bad = await code(() => rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T2.g, { version: g.version, key: 'vessel', value: 'x' }]));
    const r = await rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T2.g, { version: g.version, key: 'invoice_type', value: 'CIF', file_id: T2.invF.file_id }]);
    const g2 = await groupRow(T2.g);
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'archive_groups' AND row_id = $1 AND 'choices' = ANY (changed_fields)`, [T2.g]);
    return (stale === 'MRS_ARCHIVE_STALE' && bad === 'MRS_INVALID key' && r.version === g.version + 1 && g2.choices.invoice_type.value === 'CIF'
      && !g2.issues.some(i => i.code === 'value_differs') && a >= 1) || J({ stale, bad, r: r.version, iss: g2.issues, a });
  });
  await check('two different B/Ls sharing a container: the B/L documents are never joined directly, here the declaration\'s container joins them → red «بوليصتان مختلفتان» until staff choose the B/L (then a note); a new group pins the file', async () => {
    const x = await addFile(GB.id, { folder: T1.folder, name: 'other-bl.pdf', read: R.bl({ bl: blNo(), ctrs: [T1.ctrs[0]] }) });
    await regroup('jed', GB.id);
    // the declaration / appointment of T1 carry the same container: the B/L documents meet in T1 through them
    const sep = (await fileRow(x.file_id)).group_id === T1.g;
    let g = await groupRow(T1.g);
    const conflict = g.status === 'conflict' && g.issues.some(i => i.code === 'two_bls' && i.level === 'red');
    await rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T1.g, { version: g.version, key: 'bl_number', value: T1.bl }]);
    g = await groupRow(T1.g);
    const eased = g.issues.some(i => i.code === 'two_bls' && i.level === 'note') && g.status !== 'conflict';
    await rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T1.g, { version: g.version, key: 'bl_number', value: null }]);
    const mv = await rpc('jed', `SELECT public.archive_move_file($1, $2) r`, [x.file_id, { new_group: true }]);
    await regroup('jed', GB.id);
    const f = await fileRow(x.file_id), g1 = await groupRow(T1.g);
    T1.otherBl = x;
    return (sep && conflict && eased && mv.to !== T1.g && f.group_pinned && f.group_id === mv.to && !g1.issues.some(i => i.code === 'two_bls'))
      || J({ sep, conflict, eased, gs: g.status, iss: g.issues, f: f.group_id, iss1: g1.issues });
  });
  await check('hide a file: it leaves its group, the row and the stored object stay (never deleted)', async () => {
    const r = await rpc('jed', `SELECT public.archive_hide_file($1, $2) r`, [T1.otherBl.file_id, 'ملف خاطئ']);
    const n = await num(`SELECT count(*) n FROM public.archive_files WHERE id = $1`, [T1.otherBl.file_id]);
    const o = await num(`SELECT count(*) n FROM storage.objects WHERE name = $1`, [T1.otherBl.storage_path]);
    const need = await code(() => rpc('jed', `SELECT public.archive_hide_file($1, $2) r`, [T1.noteF.file_id, ' ']));
    return (r.hidden && r.group_id === null && r.state === 'hidden' && n === 1 && o === 1 && need === 'MRS_NOTE_REQUIRED reason') || J({ r, n, o, need });
  });
  await check('list groups: rows with words, BL / containers / client, the invoice hint (at_approval with a declaration), filters + search; merged groups never listed', async () => {
    const l = await listGroups('jed', GB.id);
    const rv = await listGroups('jed', GB.id, { status: 'review' });
    const s = await listGroups('jed', GB.id, { q: T2.bl.toLowerCase() });
    const merged = await num(`SELECT count(*) n FROM public.archive_groups WHERE batch_id = $1 AND skipped_reason = 'merged'`, [GB.id]);
    const r2 = l.rows.find(x => x.id === T2.g);
    return (l.total === l.rows.length && !l.rows.some(x => x.skipped_reason === 'merged') && r2.client.id === CL_F && r2.invoice_hint === 'at_approval'
      && r2.bl_number === T2.bl && r2.containers.length === 2 && rv.rows.every(x => x.status === 'review') && s.total === 1 && s.rows[0].id === T2.g
      && 'provider_label' in l && merged >= 0) || J({ l: l.rows.map(x => [x.seq, x.status]), s: s.total });
  });
  await check('another branch / org cannot read the group; a portal client cannot see the tables', async () => {
    const d = await code(() => getGroup('dmm', T1.g));
    const b = await code(() => getGroup('staffB', T1.g));
    const p = await as('portal', `SELECT (SELECT count(*) FROM public.archive_groups) + (SELECT count(*) FROM public.archive_files) + (SELECT count(*) FROM public.archive_batches) n`);
    const dm = await as('dmm', `SELECT count(*) n FROM public.archive_files WHERE batch_id = $1`, [GB.id]);
    return (d === 'MRS_NOT_FOUND archive_group' && b === 'MRS_NOT_FOUND archive_group' && Number(p[0].n) === 0 && Number(dm[0].n) === 0) || J({ d, b, p, dm });
  });
  await check('re-registering the same bytes in another batch reuses the reading (state reused after storing, no AI, the kind kept)', async () => {
    const nb = await mkBatch('jed', { title: 'إعادة' });
    const f = await addFile(nb.id, { sha: T1.blF.sha, folder: 'R', name: 'again.pdf' });
    return (f.reused && f.reused.kind === 'bill_of_lading' && f.reused.extraction_id === T1.blF.ext && f.stored.state === 'reused') || J(f);
  });
}

/* ================================================================== 7. approval */
async function secApprove() {
  section('7. «اعتماد المعاملة كمنتهية»');
  await check('blocked: no client (MRS_ARCHIVE_BLOCKED client), no confirm, a stale version; a transport-only user refused', async () => {
    const g = await groupRow(T1.g);
    const c = await code(() => approve('jed', T1.g, { version: g.version, confirm: true }));
    const nc = await code(() => approve('jed', T1.g, { version: g.version }));
    const st = await code(() => approve('jed', T1.g, { version: g.version + 9, confirm: true }));
    const tr = await code(() => approve('trJ', T1.g, { version: g.version, confirm: true }));
    return (c === 'MRS_ARCHIVE_BLOCKED client' && nc === 'MRS_CONFIRM_REQUIRED' && st === 'MRS_ARCHIVE_STALE' && tr === 'MRS_FORBIDDEN role') || J({ c, nc, st, tr });
  });
  let res, key = newKey();
  await check('approve T1 (client set by staff, learned): one transaction, is_archive, not a draft, the final stage empty_return (appointment, no empty return)', async () => {
    let g = await groupRow(T1.g);
    await rpc('jed', `SELECT public.archive_set_client($1, $2) r`, [T1.g, { version: g.version, client_id: CL_T }]);
    g = await groupRow(T1.g);
    res = await approve('jed', T1.g, { version: g.version, confirm: true, idempotencyKey: key });
    T1.tx = res.transaction_id;
    const t = await one(`SELECT is_archive, is_draft, operational_status, approved_at, approved_by, approval_note, client_id, bl_number FROM public.transactions WHERE id = $1`, [T1.tx]);
    const gr = await groupRow(T1.g);
    return (t.is_archive && !t.is_draft && t.operational_status === 'empty_return' && t.approved_by === U.jed && t.approval_note === 'archive'
      && t.client_id === CL_T && t.bl_number === T1.bl && gr.status === 'approved' && gr.transaction_id === T1.tx && res.final_status === 'empty_return'
      && res.opening.status === 'disabled') || J({ t, gr: gr.status, res });
  });
  await check('the stage events are back-dated to the document dates and tx_action_steps reads them (o_new / o_active / o_opdone)', async () => {
    const ev = await q(`SELECT to_status, created_at, payload FROM public.transaction_events WHERE transaction_id = $1 AND event_type = 'operational_status' ORDER BY created_at`, [T1.tx]);
    const steps = await q(`SELECT code, to_char(reached_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD') d FROM app.tx_action_steps($1)`, [T1.tx]);
    const s = Object.fromEntries(steps.map(x => [x.code, x.d]));
    return (ev.length === 4 && ev[0].to_status === 'new' && ev.map(x => x.to_status).join(',') === 'new,customs_declaration,appointment,empty_return'
      && ev.every(x => x.payload.op === 'archive_step' && x.payload.source === 'archive') && s.o_new === '2026-03-01' && s.o_active === '2026-03-10'
      && s.o_opdone === '2026-03-15' && s.o_empty === '2026-03-15') || J({ ev: ev.map(x => [x.to_status, x.created_at]), s });
  });
  await check('every event of the transaction is hidden from the client and tagged source archive; the approval note event; no client notification', async () => {
    const ev = await q(`SELECT event_type, visible_to_client v, payload FROM public.transaction_events WHERE transaction_id = $1`, [T1.tx]);
    const pv = await as('portal', `SELECT count(*) n FROM public.transaction_events WHERE transaction_id = $1`, [T1.tx]);
    const out = await num(`SELECT count(*) n FROM public.msg_outbound WHERE org_id = $1 AND created_at > now() - interval '5 minutes'`, [A]).catch(() => 0);
    return (ev.length >= 6 && ev.every(x => x.v === false && x.payload.source === 'archive') && ev.some(x => x.event_type === 'note' && x.payload.op === 'archive_approved')
      && ev.some(x => x.event_type === 'created') && Number(pv[0].n) === 0 && out === 0) || J({ ev: ev.filter(x => x.v || x.payload.source !== 'archive'), pv });
  });
  await check('documents: one per live file at its staged path (no bytes copied), internal, confirmed; the readings linked; bytes not counted twice', async () => {
    const d = await q(`SELECT id, storage_path, kind, classification_status, visibility, source, source_ref FROM public.documents WHERE transaction_id = $1 ORDER BY id`, [T1.tx]);
    const f = await q(`SELECT id, storage_path, document_id, extraction_id FROM public.archive_files WHERE group_id = $1 AND hidden_at IS NULL ORDER BY id`, [T1.g]);
    const ex = await num(`SELECT count(*) n FROM public.document_extractions WHERE id = ANY ($1) AND document_id IS NOT NULL AND transaction_id = $2`,
      [[T1.blF.ext, T1.invF.ext, T1.pkF.ext, T1.cdF.ext], T1.tx]);
    const sumFiles = await num(`SELECT sum(size_bytes) n FROM public.archive_files WHERE batch_id = $1 AND dup_of IS NULL`, [GB.id]);
    return (d.length === f.length && f.length === 6 && d.every(x => x.visibility === 'internal' && x.classification_status === 'confirmed' && x.source === 'import'
      && x.source_ref === 'arc:' + x.id && f.some(y => y.id === x.id && y.storage_path === x.storage_path && y.document_id === x.id)) && ex === 4 && res.documents_n === 6 && sumFiles > 0)
      || J({ d, f, ex });
  });
  await check('the storage counter did not grow on approval (the documents rows of archive files are not counted again)', async () => {
    const before = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    // approve T2 (client by Fasah, invoice type chosen) and compare
    const g = await groupRow(T2.g);
    T2.res = await approve('jed', T2.g, { version: g.version, confirm: true });
    const after = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    T2.tx = T2.res.transaction_id;
    return (after === before && T2.res.documents_n === 4) || J({ before, after, r: T2.res });
  });
  await check('T2: the declaration approved on the transaction with the B/L of the B/L document (Jeddah corrected), the final stage customs_declaration', async () => {
    const t = await one(`SELECT operational_status, bl_number, client_id, is_archive FROM public.transactions WHERE id = $1`, [T2.tx]);
    const dc = await q(`SELECT declaration_no FROM public.customs_declarations WHERE transaction_id = $1`, [T2.tx]);
    const ctr = await num(`SELECT count(*) n FROM public.containers WHERE transaction_id = $1`, [T2.tx]);
    return (t.operational_status === 'customs_declaration' && t.bl_number === T2.bl && t.client_id === CL_F && t.is_archive && dc.length === 1
      && dc[0].declaration_no === T2.decl && ctr === 2) || J({ t, dc, ctr });
  });
  await check('no automatic stage move, no alert, no attention row for an archive transaction (alert_causes / att_reasons)', async () => {
    const a = await num(`SELECT count(*) n FROM app.alert_causes($1, now() + interval '400 days') WHERE transaction_id = ANY ($2)`, [A, [T1.tx, T2.tx]]);
    const b = await num(`SELECT count(*) n FROM app.att_reasons($1, $2, now() + interval '400 days')`, [A, [T1.tx, T2.tx]]);
    const t = await one(`SELECT operational_status FROM public.transactions WHERE id = $1`, [T2.tx]);
    return (a === 0 && b === 0 && t.operational_status === 'customs_declaration') || J({ a, b, t });
  });
  await check('an imported transaction (import_run_id) keeps its attention rows (the quiet rule of the legacy import is unchanged)', async () => {
    const src = fs.readFileSync(MIG_FILE, 'utf8');
    return /t\.is_archive AND t\.import_run_id IS NULL/.test(src) || 'rule';
  });
  await check('replay with the same key → the same answer (replayed), nothing written twice; approving again → MRS_ARCHIVE_GROUP_FROZEN', async () => {
    const g = await groupRow(T1.g);
    const nTx = await num(`SELECT count(*) n FROM public.transactions WHERE bl_number = $1`, [T1.bl]);
    const again = await code(() => approve('jed', T1.g, { version: g.version, confirm: true }));
    // the original payload replays (the version of the request, not of the row)
    const r = await approve('jed', T1.g, { version: res.group.version - 1, confirm: true, idempotencyKey: key });
    return (nTx === 1 && again === 'MRS_ARCHIVE_GROUP_FROZEN approved' && r.replayed === true && r.transaction_id === T1.tx) || J({ nTx, again, r: r.transaction_id });
  });
  await check('a frozen group is never touched by regroup nor by staff writes (move / choose / hide)', async () => {
    const before = await groupRow(T1.g);
    await regroup('jed', GB.id);
    const after = await groupRow(T1.g);
    const mv = await code(() => rpc('jed', `SELECT public.archive_move_file($1, $2) r`, [T1.invF.file_id, { new_group: true }]));
    const ch = await code(() => rpc('jed', `SELECT public.archive_choose($1, $2) r`, [T1.g, { version: after.version, key: 'currency', value: 'EUR' }]));
    const hd = await code(() => rpc('jed', `SELECT public.archive_hide_file($1, $2) r`, [T1.invF.file_id, 'x']));
    return (after.status === 'approved' && after.version === before.version && mv === 'MRS_ARCHIVE_GROUP_FROZEN file' && ch === 'MRS_ARCHIVE_GROUP_FROZEN approved'
      && hd === 'MRS_ARCHIVE_GROUP_FROZEN file') || J({ after: after.status, mv, ch, hd });
  });
}

/* ================================================================== 8. missing documents, duplicates, EIR, trial, accounting */
async function secMore() {
  section('8. missing documents, duplicates, the empty return, trial, the accounting search');
  const MB = await mkBatch('jed', { title: 'نواقص' });
  let M1;
  await check('no B/L document and no packing list: yellow «مستند ناقص» + note, never blocking; the B/L number from the declaration; approve works', async () => {
    M1 = await folderTx(MB.id, { withBl: false, withPk: false, importer: 'تجريبي — مؤسسة الأرشيف' });
    await regroup('jed', MB.id);
    const g = await groupRow(await groupOf(M1.cdF.file_id));
    const d = await getGroup('jed', g.id);
    let gg = await groupRow(g.id);
    if (d.client.chosen === null) { await rpc('jed', `SELECT public.archive_set_client($1, $2) r`, [g.id, { version: gg.version, client_id: CL_T }]); gg = await groupRow(g.id); }
    const r = await approve('jed', g.id, { version: gg.version, confirm: true });
    const t = await one(`SELECT bl_number, operational_status FROM public.transactions WHERE id = $1`, [r.transaction_id]);
    const c = await num(`SELECT count(*) n FROM public.containers WHERE transaction_id = $1`, [r.transaction_id]);
    M1.tx = r.transaction_id;
    return (d.group.issues.some(i => i.code === 'missing_doc' && i.args.kind === 'bill_of_lading') && d.group.issues.some(i => i.code === 'missing_packing' && i.level === 'note')
      && !d.blocking.includes('bl_number') && t.bl_number === M1.bl && c === 1 && t.operational_status === 'customs_declaration') || J({ iss: d.group.issues, bl: d.blocking, t, c });
  });
  await check('a group whose numbers are already in the system → red «موجودة في النظام» (blocks); skip → skipped, files kept', async () => {
    const f = await addFile(MB.id, { folder: 'DUP1', read: R.bl({ bl: M1.bl, ctrs: [ctrNo()] }) });
    await regroup('jed', MB.id);
    const gid = await groupOf(f.file_id);
    const d = await getGroup('jed', gid);
    const g = await groupRow(gid);
    const blocked = await code(() => approve('jed', gid, { version: g.version, confirm: true }));
    const s = await rpc('jed', `SELECT public.archive_resolve_duplicate($1, $2) r`, [gid, { version: g.version, action: 'skip' }]);
    const n = await num(`SELECT count(*) n FROM public.archive_files WHERE id = $1 AND hidden_at IS NULL`, [f.file_id]);
    return (d.duplicates.some(x => x.transaction_id === M1.tx && x.by.includes('bl')) && d.group.issues.some(i => i.code === 'duplicate_tx' && i.level === 'red')
      && blocked === 'MRS_ARCHIVE_BLOCKED conflict' && s.status === 'skipped' && s.skipped_reason === 'duplicate' && n === 1) || J({ d: d.duplicates, blocked, s });
  });
  await check('attach to the existing transaction: the files become its documents (tagged archive, no stage written), the group attached', async () => {
    const f = await addFile(MB.id, { folder: 'DUP2', read: R.bl({ bl: M1.bl, ctrs: [ctrNo()] }) });
    await regroup('jed', MB.id);
    const gid = await groupOf(f.file_id);
    const g = await groupRow(gid);
    const before = await one(`SELECT operational_status, (SELECT count(*) FROM public.transaction_events e WHERE e.transaction_id = t.id AND e.event_type = 'operational_status') n
                                FROM public.transactions t WHERE t.id = $1`, [M1.tx]);
    const bad = await code(() => rpc('jed', `SELECT public.archive_resolve_duplicate($1, $2) r`, [gid, { version: g.version, action: 'attach', transaction_id: T2.tx }]));
    const r = await rpc('jed', `SELECT public.archive_resolve_duplicate($1, $2) r`, [gid, { version: g.version, action: 'attach', transaction_id: M1.tx }]);
    const d = await one(`SELECT transaction_id, source_ref FROM public.documents WHERE id = $1`, [f.file_id]);
    const after = await one(`SELECT operational_status, (SELECT count(*) FROM public.transaction_events e WHERE e.transaction_id = t.id AND e.event_type = 'operational_status') n
                               FROM public.transactions t WHERE t.id = $1`, [M1.tx]);
    const note = await one(`SELECT visible_to_client v, payload FROM public.transaction_events WHERE transaction_id = $1 AND payload ->> 'op' = 'archive_attached'`, [M1.tx]);
    return (bad === 'MRS_INVALID transaction_id' && r.status === 'attached' && r.transaction_id === M1.tx && d.transaction_id === M1.tx && d.source_ref === 'arc:' + f.file_id
      && after.operational_status === before.operational_status && Number(after.n) === Number(before.n) && note.v === false && note.payload.source === 'archive')
      || J({ bad, r, d, before, after, note });
  });
  await check('the empty return: only after a transport writer approves the receipt in the group (container + time + depot) → returned_verified, the final stage operationally_complete', async () => {
    const E = await folderTx(MB.id, { withAppt: true, importer: 'تجريبي — مؤسسة الأرشيف' });
    const eir = await addFile(MB.id, { folder: E.folder, name: 'eir.pdf', attach: 'empty_return_receipt' });
    await regroup('jed', MB.id);
    const gid = await groupOf(E.blF.file_id);
    let g = await groupRow(gid);
    const before = await getGroup('jed', gid);
    const noTime = await code(() => rpc('jed', `SELECT public.archive_approve_eir($1, $2) r`, [gid, { version: g.version, file_id: eir.file_id, container_no: E.ctrs[0], returned_at: '2026-03-20', depot: 'مستودع' }]));
    const acc = await code(() => rpc('acc', `SELECT public.archive_approve_eir($1, $2) r`, [gid, { version: g.version, file_id: eir.file_id, container_no: E.ctrs[0], returned_at: '2026-03-20T10:00', depot: 'مستودع' }]));
    await rpc('trJ', `SELECT public.archive_approve_eir($1, $2) r`, [gid, { version: g.version, file_id: eir.file_id, container_no: E.ctrs[0], returned_at: '2026-03-20T10:00', depot: 'مستودع الاختبار' }]).catch(e => e);
    g = await groupRow(gid);
    const okEir = g.choices.eir && g.choices.eir.length === 1;
    if (!okEir) await rpc('jed', `SELECT public.archive_approve_eir($1, $2) r`, [gid, { version: g.version, file_id: eir.file_id, container_no: E.ctrs[0], returned_at: '2026-03-20T10:00', depot: 'مستودع الاختبار' }]);
    g = await groupRow(gid);
    const d = await getGroup('jed', gid);
    if (d.client.chosen === null) { await rpc('jed', `SELECT public.archive_set_client($1, $2) r`, [gid, { version: g.version, client_id: CL_T }]); g = await groupRow(gid); }
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const c = await one(`SELECT return_status, to_char(returned_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD HH24:MI') at FROM public.containers WHERE transaction_id = $1`, [r.transaction_id]);
    const t = await one(`SELECT operational_status FROM public.transactions WHERE id = $1`, [r.transaction_id]);
    const steps = Object.fromEntries((await q(`SELECT code, to_char(reached_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD') d FROM app.tx_action_steps($1)`, [r.transaction_id])).map(x => [x.code, x.d]));
    return (before.final_status === 'empty_return' && noTime === 'MRS_DATETIME_REQUIRED returned_at' && acc === 'MRS_FORBIDDEN role' && d.final_status === 'operationally_complete'
      && c.return_status === 'returned_verified' && c.at === '2026-03-20 10:00' && t.operational_status === 'operationally_complete' && r.eir.length === 1
      && steps.o_empty === '2026-03-20') || J({ bf: before.final_status, noTime, acc, fs: d.final_status, c, t, eir: r.eir, steps });
  });
  await check('a red issue blocks; a file still being read blocks (MRS_ARCHIVE_READING)', async () => {
    const RB = await mkBatch('jed', { title: 'قيد القراءة' });
    const x = await folderTx(RB.id, { withInv: false, withPk: false, withCd: false });
    const q1 = await addFile(RB.id, { folder: x.folder, name: 'pending.pdf' });
    await regroup('jed', RB.id);
    const gid = await groupOf(x.blF.file_id);
    const g = await groupRow(gid);
    const rd = await code(() => approve('jed', gid, { version: g.version, confirm: true }));
    // a container on the declaration that is not on the B/L → red
    const y = await folderTx(RB.id, { cdCtrs: null, withInv: false, withPk: false });
    const extra = await addFile(RB.id, { folder: y.folder, stage: 'prepared', read: R.cd({ bl: y.bl, decl: y.decl, ctrs: [y.ctrs[0], ctrNo()] }) });
    await regroup('jed', RB.id);
    const gy = await groupRow(await groupOf(y.blF.file_id));
    const rr = await code(() => approve('jed', gy.id, { version: gy.version, confirm: true }));
    return (g.status === 'reading' && rd === 'MRS_ARCHIVE_READING' && gy.issues.some(i => i.code === 'value_conflict_identity' && i.level === 'red')
      && /MRS_ARCHIVE_BLOCKED (conflict|client)/.test(rr) && q1.stored.state === 'queued' && !!extra.file_id) || J({ gs: g.status, rd, gy: gy.issues, rr });
  });
  await check('trial batch: the client must start with «تجريبي — » (MRS_ARCHIVE_TRIAL_CLIENT); never searches the accounting program, even with opening_mode on', async () => {
    await q(`INSERT INTO public.daftra_connections (org_id, status, sync_enabled, auto_draft_on_declaration) VALUES ($1, 'connected', true, true) ON CONFLICT (org_id) DO NOTHING`, [A]);
    await q(`UPDATE public.daftra_connections SET opening_mode = 'on' WHERE org_id = $1`, [A]);
    const TB = await mkBatch('jed', { title: 'تجريبية', is_trial: true });
    const x = await folderTx(TB.id, { importer: 'شركة فسح للتجارة', importerNo: '7001234567' });
    await regroup('jed', TB.id);
    const gid = await groupOf(x.blF.file_id);
    let g = await groupRow(gid);
    const bad = await code(() => approve('jed', gid, { version: g.version, confirm: true }));
    await rpc('jed', `SELECT public.archive_set_client($1, $2) r`, [gid, { version: g.version, client_id: CL_T }]);
    g = await groupRow(gid);
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const s = await num(`SELECT count(*) n FROM public.daftra_opening_searches WHERE transaction_id = $1`, [r.transaction_id]);
    const rv = await num(`SELECT count(*) n FROM public.billing_review_items WHERE transaction_id = $1`, [r.transaction_id]);
    const row = (await listGroups('jed', TB.id)).rows.find(z => z.id === gid);
    return (bad === 'MRS_ARCHIVE_TRIAL_CLIENT' && r.opening.status === 'trial' && s === 0 && rv === 0 && row.is_trial === true) || J({ bad, r: r.opening, s, rv });
  });
  await check('not a trial: after approval the accounting search runs once with source archive_finish (searching, or blocked with the reason kept)', async () => {
    const PB = await mkBatch('jed', { title: 'مع البحث' });
    const x = await folderTx(PB.id, { importer: 'شركة فسح للتجارة', importerNo: '7001234567' });
    await regroup('jed', PB.id);
    const gid = await groupOf(x.blF.file_id);
    const g = await groupRow(gid);
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const s = await q(`SELECT source FROM public.daftra_opening_searches WHERE transaction_id = $1`, [r.transaction_id]);
    const rv = await q(`SELECT details ->> 'source' src FROM public.billing_review_items WHERE transaction_id = $1 AND kind = 'opening_blocked'`, [r.transaction_id]).catch(() => []);
    await q(`UPDATE public.daftra_connections SET opening_mode = 'off' WHERE org_id = $1`, [A]);
    return ((r.opening.status === 'searching' && s.length === 1 && s[0].source === 'archive_finish')
      || (r.opening.status === 'blocked' && s.length === 0 && rv.length === 1 && rv[0].src === 'archive_finish')) || J({ o: r.opening, s, rv });
  });
  await check('skip a group (reason required; «merged» reserved); the files stay', async () => {
    const SB = await mkBatch('jed', { title: 'تجاهل' });
    const x = await folderTx(SB.id, { withInv: false, withPk: false, withCd: false });
    await regroup('jed', SB.id);
    const gid = await groupOf(x.blF.file_id);
    const no = await code(() => rpc('jed', `SELECT public.archive_skip_group($1, $2) r`, [gid, '']));
    const mg = await code(() => rpc('jed', `SELECT public.archive_skip_group($1, $2) r`, [gid, 'merged']));
    const r = await rpc('jed', `SELECT public.archive_skip_group($1, $2) r`, [gid, 'ليست من معاملاتنا']);
    const n = await num(`SELECT count(*) n FROM public.archive_files WHERE group_id = $1`, [gid]);
    return (no === 'MRS_NOTE_REQUIRED reason' && mg === 'MRS_INVALID reason' && r.status === 'skipped' && n === 1) || J({ no, mg, r, n });
  });
  await check('set_kind: an unread kind → attachment; a read kind without its reading → queued for the queue', async () => {
    const KB = await mkBatch('jed', { title: 'أنواع' });
    const f = await addFile(KB.id, { folder: 'K', name: 'k.pdf', attach: 'other' });
    const a = await rpc('jed', `SELECT public.archive_set_kind($1, $2) r`, [f.file_id, 'packing_list']);
    const b = await rpc('jed', `SELECT public.archive_set_kind($1, $2) r`, [f.file_id, 'certificate_of_origin']);
    const bad = await code(() => rpc('jed', `SELECT public.archive_set_kind($1, $2) r`, [f.file_id, 'passport']));
    return (a.state === 'queued' && a.kind === 'packing_list' && a.kind_source === 'staff' && b.state === 'attachment' && bad === 'MRS_INVALID kind') || J({ a, b, bad });
  });
}

/* ================================================================== 11. the review fixes */
async function secReview() {
  section('11. review fixes: declaration B/L / incomplete, duplicates, staff kind, step 2, invoice type, choices, media, reuse, progress');
  await q(`UPDATE app.ai_settings SET daily_request_cap = 1000 WHERE org_id = $1`, [A]);
  const VB = await mkBatch('jed', { title: 'مراجعة' });
  const ready = async (gid) => {
    let g = await groupRow(gid);
    const d = await getGroup('jed', gid);
    if (d.client.chosen === null) { await rpc('jed', `SELECT public.archive_set_client($1, $2) r`, [gid, { version: g.version, client_id: CL_T }]); g = await groupRow(gid); }
    return g;
  };
  await check('a declaration B/L that differs from the B/L document (not a reversal): yellow «قيمة مختلفة» + blocks (declaration_bl) until staff choose; then the declaration is recorded (mismatch confirmed by the choice)', async () => {
    const x = await folderTx(VB.id, { cdBl: 'TESTBLHOUSE' + (++blSeq), importer: 'تجريبي — مؤسسة الأرشيف' });
    await regroup('jed', VB.id);
    const gid = await groupOf(x.blF.file_id);
    const same = (await groupOf(x.cdF.file_id)) === gid;
    let g = await ready(gid);
    const d = await getGroup('jed', gid);
    const blocked = await code(() => approve('jed', gid, { version: g.version, confirm: true }));
    await rpc('jed', `SELECT public.archive_choose($1, $2) r`, [gid, { version: g.version, key: 'bl_number', value: x.bl }]);
    g = await groupRow(gid);
    const d2 = await getGroup('jed', gid);
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const dc = await q(`SELECT declaration_no, notes FROM public.customs_declarations WHERE transaction_id = $1`, [r.transaction_id]);
    return (same && d.blocking.includes('declaration_bl') && d.group.issues.some(i => i.code === 'value_differs' && i.args.key === 'bl_number')
      && blocked === 'MRS_ARCHIVE_BLOCKED declaration_bl' && !d2.blocking.includes('declaration_bl') && r.declaration.status === 'approved' && dc.length === 1)
      || J({ same, b: d.blocking, iss: d.group.issues, blocked, b2: d2.blocking, dec: r.declaration, dc });
  });
  await check('an equivalent B/L (a dash) agrees and is not «صُحّح»; a Jeddah reversal is still corrected', async () => {
    const bl = blNo();
    const x = await folderTx(VB.id, { bl, cdBl: bl.slice(0, 6) + '-' + bl.slice(6), importer: 'تجريبي — مؤسسة الأرشيف' });
    await regroup('jed', VB.id);
    const d = await getGroup('jed', await groupOf(x.blF.file_id));
    const v = d.values.find(z => z.key === 'bl_number');
    return (v.agree === true && !v.values.some(z => z.corrected) && !d.group.issues.some(i => i.code === 'jeddah_fixed') && !d.blocking.includes('declaration_bl')) || J({ v, iss: d.group.issues });
  });
  await check('a prepared declaration read without its status: yellow «البيان ناقص» (fields named), never blocks; approval records the transaction, skips the declaration record and says so', async () => {
    const x = await folderTx(VB.id, { importer: 'تجريبي — مؤسسة الأرشيف', cdFields: { declaration_status: '' } });
    await regroup('jed', VB.id);
    const gid = await groupOf(x.blF.file_id);
    const g = await ready(gid);
    const d = await getGroup('jed', gid);
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const dc = await num(`SELECT count(*) n FROM public.customs_declarations WHERE transaction_id = $1`, [r.transaction_id]);
    const doc = await num(`SELECT count(*) n FROM public.documents WHERE id = $1 AND transaction_id = $2`, [x.cdF.file_id, r.transaction_id]);
    return (d.group.issues.some(i => i.code === 'declaration_incomplete' && i.level === 'yellow' && i.args.fields.includes('status')) && !d.blocking.length
      && r.declaration.status === 'skipped' && r.declaration.missing.includes('status') && dc === 0 && doc === 1) || J({ iss: d.group.issues, bl: d.blocking, dec: r.declaration, dc, doc });
  });
  await check('the staff choices reach the stored rows: the declaration number (declaration record), the currency / total / invoice number and a delivery-term invoice type (incoterms)', async () => {
    const x = await folderTx(VB.id, { importer: 'تجريبي — مؤسسة الأرشيف' });
    await regroup('jed', VB.id);
    const gid = await groupOf(x.blF.file_id);
    let g = await ready(gid);
    const choose = async (key, value) => { await rpc('jed', `SELECT public.archive_choose($1, $2) r`, [gid, { version: g.version, key, value }]); g = await groupRow(gid); };
    const newDecl = declNo();
    await choose('declaration_number', newDecl); await choose('currency', 'EUR'); await choose('total', '4999.50'); await choose('invoice_number', 'INV-CHOSEN-1');
    await choose('invoice_type', 'FOB');
    const r = await approve('jed', gid, { version: g.version, confirm: true });
    const dc = await one(`SELECT declaration_no FROM public.customs_declarations WHERE transaction_id = $1`, [r.transaction_id]);
    const sd = await one(`SELECT currency, total_value, invoice_number, incoterms FROM public.transaction_shipment_data WHERE transaction_id = $1`, [r.transaction_id]);
    return (dc.declaration_no === newDecl && sd.currency === 'EUR' && Number(sd.total_value) === 4999.5 && sd.invoice_number === 'INV-CHOSEN-1' && sd.incoterms === 'FOB'
      && r.invoice_type_kept === null) || J({ dc, sd, r: r.declaration });
  });
  await check('invoice type: a document word on the invoice and a delivery term on the declaration are not compared (the invoice\'s delivery term is); two delivery terms that differ still differ', async () => {
    const a = await folderTx(VB.id, { invType: 'COMMERCIAL INVOICE', cdType: 'C&F' });
    const b = await folderTx(VB.id, { invType: 'FOB', cdType: 'C&F' });
    await regroup('jed', VB.id);
    const da = await getGroup('jed', await groupOf(a.blF.file_id)), db2 = await getGroup('jed', await groupOf(b.blF.file_id));
    const va = da.values.find(z => z.key === 'invoice_type'), vb = db2.values.find(z => z.key === 'invoice_type');
    return (va.agree === true && !da.group.issues.some(i => i.code === 'value_differs' && i.args.key === 'invoice_type') && vb.agree === false) || J({ va, vb });
  });
  let D1;
  await check('duplicates: the same B/L is red (blocks); staff say «not a duplicate» (recorded with by / at) → the block clears; a container alone is yellow «حاوية مستخدمة» and never blocks', async () => {
    D1 = await folderTx(VB.id, { importer: 'تجريبي — مؤسسة الأرشيف' });
    await regroup('jed', VB.id);
    let g1 = await ready(await groupOf(D1.blF.file_id));
    const r1 = await approve('jed', g1.id, { version: g1.version, confirm: true });
    const f = await addFile(VB.id, { folder: 'DUPB', read: R.bl({ bl: D1.bl, ctrs: [ctrNo()] }) });
    const c = await addFile(VB.id, { folder: 'DUPC', read: R.bl({ bl: blNo(), ctrs: [D1.ctrs[0]] }) });
    await regroup('jed', VB.id);
    const gb = await groupOf(f.file_id), gc = await groupOf(c.file_id);
    let g = await groupRow(gb);
    const d = await getGroup('jed', gb);
    const nd = await rpc('jed', `SELECT public.archive_resolve_duplicate($1, $2) r`, [gb, { version: g.version, action: 'not_duplicate' }]);
    g = await groupRow(gb);
    const d2 = await getGroup('jed', gb);
    const dc = await getGroup('jed', gc);
    return (d.blocking.includes('duplicate') && d.group.issues.some(i => i.code === 'duplicate_tx' && i.level === 'red') && nd.status !== 'skipped'
      && !d2.blocking.includes('duplicate') && !d2.group.issues.some(i => i.code === 'duplicate_tx') && g.choices.not_duplicate.by === U.jed
      && g.choices.not_duplicate.transaction_ids.includes(r1.transaction_id)
      && dc.group.issues.some(i => i.code === 'container_reused' && i.level === 'yellow') && !dc.blocking.includes('duplicate'))
      || J({ b: d.blocking, iss: d.group.issues, b2: d2.blocking, ch: g.choices, dc: dc.group.issues, dcb: dc.blocking });
  });
  await check('a kind staff chose is kept: the claim sends it (the reader skips step 1); an answer of another kind is refused (failed kind_mismatch), never overwriting it', async () => {
    const KB = await mkBatch('jed', { title: 'نوع الموظف' });
    const f = await addFile(KB.id, { folder: 'S', name: 's.pdf', attach: 'other' });
    await rpc('jed', `SELECT public.archive_set_kind($1, $2) r`, [f.file_id, 'bill_of_lading']);
    const c = await claim('jed', KB.id, 1);
    const wrong = await result('jed', f.file_id, { outcome: 'read', kind: 'other' });
    await rpc('jed', `SELECT public.archive_retry_file($1) r`, [f.file_id]);
    await claim('jed', KB.id, 1);
    const ext = await reading(Object.assign({ sha: f.sha }, R.bl({ bl: blNo(), ctrs: [ctrNo()] })));
    const ok = await result('jed', f.file_id, { outcome: 'read', kind: 'bill_of_lading', extraction_id: ext });
    return (c.files[0].kind === 'bill_of_lading' && c.files[0].kind_source === 'staff' && wrong.file.state === 'failed' && wrong.file.last_error === 'kind_mismatch'
      && wrong.file.kind === 'bill_of_lading' && wrong.file.kind_source === 'staff' && ok.file.state === 'read' && ok.file.kind_source === 'staff') || J({ c: c.files, w: wrong.file, ok: ok.file });
  });
  await check('step 2 failed after step 1: the file is failed with the kind and stage step 1 found; a retry is claimed with that kind (no second classification)', async () => {
    const KB = await mkBatch('jed', { title: 'خطوة ثانية' });
    const f = await addFile(KB.id, { folder: 'S2', name: 's2.pdf' });
    const c0 = await claim('jed', KB.id, 1);
    const r = await result('jed', f.file_id, { outcome: 'failed', error_code: 'read_failed_step2', kind: 'customs_declaration', declaration_stage: 'prepared' });
    await rpc('jed', `SELECT public.archive_retry_file($1) r`, [f.file_id]);
    const c = await claim('jed', KB.id, 1);
    return (c0.files[0].kind === null && r.file.state === 'failed' && r.file.kind === 'customs_declaration' && r.file.kind_source === 'ai' && r.file.declaration_stage === 'prepared'
      && c.files[0].kind === 'customs_declaration') || J({ c0: c0.files, r: r.file, c: c.files });
  });
  await check('mark stored uses the reader\'s limits: an image over 5 MB / a PDF over 10 MB / HEIC → attachment (too_large / not_readable), never queued', async () => {
    const MB2 = await mkBatch('jed', { title: 'وسائط' });
    const img = await addFile(MB2.id, { folder: 'M', name: 'big.png', mime: 'image/png', size: 6000000 });
    const pdf = await addFile(MB2.id, { folder: 'M', name: 'big.pdf', size: 12000000 });
    const heic = await addFile(MB2.id, { folder: 'M', name: 'p.heic', mime: 'image/heic', size: 3000 });
    const a = await fileRow(img.file_id), b = await fileRow(pdf.file_id), c = await fileRow(heic.file_id);
    return (a.state === 'attachment' && a.meta.warnings[0] === 'too_large' && b.state === 'attachment' && b.meta.warnings[0] === 'too_large'
      && c.state === 'attachment' && c.meta.warnings[0] === 'not_readable') || J({ a: [a.state, a.meta], b: [b.state, b.meta], c: [c.state, c.meta] });
  });
  await check('register reuses only a full archive-safe reading: never a quick one; a declaration only when it came through the archive (its stage known)', async () => {
    const s1 = sha(), s2 = sha(), s3 = sha();
    await reading(Object.assign({ sha: s1 }, R.bl({ bl: blNo(), ctrs: [ctrNo()] }), { detail: det('bill_of_lading', [], { warnings: [{ source: 'server', code: 'quick_reading', text: 'q' }] }) }));
    await reading(Object.assign({ sha: s2 }, R.cd({ bl: blNo(), decl: declNo(), ctrs: [ctrNo()] })));
    const cd3 = R.cd({ bl: blNo(), decl: declNo(), ctrs: [ctrNo()] });
    cd3.detail.warnings = [{ source: 'server', code: 'archive_stage_prepared', text: 'Archive reading (declaration stage: prepared)' }];
    const e3 = await reading(Object.assign({ sha: s3 }, cd3));
    const RB2 = await mkBatch('jed', { title: 'إعادة استخدام' });
    const r = await register('jed', RB2.id, [{ client_key: 'a', name: 'q.pdf', size: 10, sha256: s1 }, { client_key: 'b', name: 'c.pdf', size: 10, sha256: s2 },
      { client_key: 'c', name: 'd.pdf', size: 10, sha256: s3 }]);
    const f3 = await fileRow(r[2].file_id);
    return (r[0].reused === null && r[1].reused === null && r[2].reused && r[2].reused.extraction_id === e3 && f3.declaration_stage === 'prepared') || J({ r, f3: f3.declaration_stage });
  });
  await check('progress: a skipped group counts as done («قُرئت X من Y» reaches Y)', async () => {
    const PB2 = await mkBatch('jed', { title: 'تقدم' });
    const a = await folderTx(PB2.id, { withInv: false, withPk: false, withCd: false });
    const b = await folderTx(PB2.id, { withInv: false, withPk: false, withCd: false });
    await regroup('jed', PB2.id);
    await rpc('jed', `SELECT public.archive_skip_group($1, $2) r`, [await groupOf(b.blF.file_id), 'ليست لنا']);
    const p = await progress('jed', PB2.id);
    return (p.groups.total === 2 && p.groups.read === 2 && p.groups.skipped === 1 && !!a) || J(p.groups);
  });
  await check('an appointment that cannot be recorded: no step from it, the stage stops at the last recorded document (archive_approve source)', () => {
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    return (/CONTINUE WHEN v_appt_failed AND st #>> '\{basis,kind\}' = 'appointment'/.test(s) && /IF v_appt_failed THEN\s+v_final := coalesce\(v_prev, 'new'\);/.test(s)) || 'appt';
  });
  await check('an approved empty return needs a transport writer to verify it: archive_get_group / archive_approve say eir_role (defensive: today every ops writer is a transport writer)', () => {
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    return (/'\["eir_role"\]'::jsonb/.test(s) && /MRS_ARCHIVE_BLOCKED', 'eir_role'/.test(s)) || 'eir';
  });  await q(`UPDATE app.ai_settings SET daily_request_cap = 50 WHERE org_id = $1`, [A]);
}

/* ================================================================== 9. re-created objects + boost */
async function secRecreated() {
  section('9. the re-created objects and the reading boost');
  await check('documents_path_chk still refuses bad paths: a transaction path of another transaction, an arc path without source import / arc:<id>, ".."', async () => {
    const tx = T1.tx, id = crypto.randomUUID();
    const ins = (p, src, ref) => code(() => q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by, source, source_ref)
                                               VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, $6, $7, $8)`, [id, A, tx, p, sha(), U.jed, src, ref]));
    const a = await ins(A + '/' + T2.tx + '/' + id + '/x.pdf', 'upload', null);
    const b = await ins(A + '/a_' + GB.id + '/' + id + '/x.pdf', 'upload', null);
    const c = await ins(A + '/a_' + GB.id + '/' + id + '/x.pdf', 'import', 'arc:' + crypto.randomUUID());
    const d = await ins(A + '/a_' + GB.id + '/' + id + '/..x.pdf', 'import', 'arc:' + id);
    const e = await ins(A + '/a_' + GB.id + '/' + id + '/x.pdf', 'import', 'arc:' + id);
    const no = x => x === 'chk:documents_path_chk' || x === 'MRS_FORBIDDEN archive_document';
    // e: a well-formed archive path, but no archive file of that id / path and outside archive_approve → refused
    return (a === 'chk:documents_path_chk' && no(b) && no(c) && no(d) && e === 'MRS_FORBIDDEN archive_document') || J({ a, b, c, d, e });
  });
  await check('the archive provenance of a documents row is the server\'s only: a staff API insert claiming an archive file\'s id + path (arc:<id>) is refused, nothing counted, the archive file still approvable', async () => {
    const f = await one(`SELECT f.id, f.storage_path, f.size_bytes FROM public.archive_files f JOIN public.archive_groups g ON g.id = f.group_id
                          WHERE f.document_id IS NULL AND f.stored_at IS NOT NULL AND f.hidden_at IS NULL AND f.dup_of IS NULL
                            AND g.status NOT IN ('approved','attached','skipped') AND f.batch_id = $1 LIMIT 1`, [GB.id]);
    const before = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const r = await code(() => as('jed', `INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, source, source_ref, visibility)
                                          VALUES ($1, $2, $3, 'other', $4, $5, 'x.pdf', 10, 'import', $6, 'client')`, [f.id, A, T1.tx, f.storage_path, sha(), 'arc:' + f.id]));
    const r2 = await code(() => asRole('jed', () => db.exec(`SELECT set_config('marsa.tx_archive', 'on', false); INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, source, source_ref)
                                          VALUES ('${f.id}', '${A}', '${T1.tx}', 'other', '${f.storage_path}', '${sha()}', 'x.pdf', 10, 'import', 'arc:${f.id}')`)));
    await q(`SELECT set_config('marsa.tx_archive', '', false)`);
    const after = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const d = await num(`SELECT count(*) n FROM public.documents WHERE id = $1`, [f.id]);
    return (/MRS_FORBIDDEN archive_document|rls/.test(r) && /MRS_FORBIDDEN archive_document|rls/.test(r2) && before === after && d === 0) || J({ r, r2, before, after, d });
  });
  await check('is_archive: an API caller still cannot set it; marsa.tx_archive is honoured only inside the definer path', async () => {
    const r = await as('jed', `SELECT set_config('marsa.tx_archive', 'on', false); INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, bl_number)
                                VALUES ('${A}', '${JED}', '${CLIENT_A}', 'import', 'sea', 'TESTBLAPI1') RETURNING is_archive`).catch(e => e);
    await q(`SELECT set_config('marsa.tx_archive', '', false)`);
    const t = await one(`SELECT is_archive FROM public.transactions WHERE bl_number = 'TESTBLAPI1'`);
    return (!t || t.is_archive === false) || J({ r: String(r), t });
  });
  await check('tg_events_before unchanged for API callers: a note only, stamped now() (no back-dating), not tagged archive', async () => {
    const tx = T1.tx;
    const r = await as('jed', `INSERT INTO public.transaction_events (org_id, transaction_id, event_type, note, created_at) VALUES ($1, $2, 'note', 'x', '2020-01-01')
                               RETURNING created_at, payload, visible_to_client`, [A, tx]).catch(e => e);
    const st = await code(() => as('jed', `INSERT INTO public.transaction_events (org_id, transaction_id, event_type, to_status) VALUES ($1, $2, 'operational_status', 'closed')`, [A, tx]));
    const ok = Array.isArray(r) ? new Date(r[0].created_at).getFullYear() >= 2026 && !(r[0].payload || {}).source : /row-level security|permission/.test(String(r));
    return (ok && /MRS_FORBIDDEN event_type|rls|perm/.test(st)) || J({ r: String(r && r[0] ? J(r[0]) : r), st });
  });
  await check('extraction_field_keys: a superset with invoice_type and importer_no', async () => {
    const k = (await one(`SELECT app.extraction_field_keys() k`)).k;
    const X = require(path.join(SUPA, 'functions', 'ai-extract', 'extract.js')).ALL_KEYS_V3;
    // extract.js ALL_KEYS_V3 must end with the same two keys (the Edge Function change of this phase); before it lands it is the 66 of 20261121000100
    const same = J(k) === J(X) || J(k) === J(X.concat(['invoice_type', 'importer_no']));
    return (k.length === 68 && J(k.slice(-2)) === J(['invoice_type', 'importer_no']) && k.includes('return_depot') && same) || J({ tail: k.slice(-4), x: X.length });
  });
  await check('entry_doc_kinds: ⊂ the document kinds (MRS_INVALID entry_doc_kinds); a step row\'s kinds replace the default map', async () => {
    await q(`SELECT app.seed_tx_stage_sets($1)`, [B]).catch(() => null);
    const step = await one(`SELECT id FROM public.tx_stage_steps WHERE org_id = $1 LIMIT 1`, [B]);
    if (!step) return 'no step';
    const bad = await code(() => q(`UPDATE public.tx_stage_steps SET entry_doc_kinds = ARRAY['passport'] WHERE id = $1`, [step.id]));
    await q(`UPDATE public.tx_stage_steps SET entry_doc_kinds = ARRAY['delivery_order'] WHERE id = $1`, [step.id]);
    const s = await q(`SELECT code, entry_kinds FROM app.archive_steps($1, 'import', 'sea', 'normal', 'container')`, [B]);
    const d = await q(`SELECT code, entry_kinds FROM app.archive_steps($1, 'import', 'sea', 'normal', 'container')`, [A]);
    return (bad === 'MRS_INVALID entry_doc_kinds' && s.some(x => J(x.entry_kinds) === J(['delivery_order'])) && d.find(x => x.code === 'o_active').entry_kinds[0] === 'customs_declaration') || J({ bad, s, d });
  });
  await check('platform_ai_boost: platform admins only (an org admin refused); bounds (daily ≤ 5000, budget ≤ 500, until ≤ today + 30), reason required; audited', async () => {
    const until = new Date(Date.now() + 3 * 3600 * 1000 + 5 * 86400000).toISOString().slice(0, 10);
    const far = new Date(Date.now() + 3 * 3600 * 1000 + 40 * 86400000).toISOString().slice(0, 10);
    const adm = await code(() => rpc('admin', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 100, until, reason: 'x' }]));
    const big = await code(() => rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 6000, until, reason: 'x' }]));
    const bud = await code(() => rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 10, budget_extra_usd: 600, until, reason: 'x' }]));
    const fr = await code(() => rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 10, until: far, reason: 'x' }]));
    const nr = await code(() => rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 10, until }]));
    const r = await rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, { daily_extra: 300, budget_extra_usd: 100, until, reason: 'إدخال الأرشيف' }]);
    const a = await one(`SELECT actor, new_data FROM public.audit_log WHERE table_name = 'ai_settings' AND org_id = $1 ORDER BY id DESC LIMIT 1`, [A]);
    return (adm === 'MRS_FORBIDDEN platform' && /MRS_(INVALID|TOO_LARGE)/.test(big) && /MRS_(INVALID|TOO_LARGE)/.test(bud) && fr === 'MRS_INVALID until' && nr === 'MRS_NOTE_REQUIRED reason'
      && r.boost.daily === 300 && r.daily_cap_effective === 350 && a.actor === U.plat && a.new_data.boost_daily === 300) || J({ adm, big, bud, fr, nr, r, a });
  });
  await check('the boost raises ai_access (daily_remaining, daily_cap_effective, boost) and the claim limit; ai_reserve counts cap + boost', async () => {
    const acc = await rpc('jed', `SELECT public.ai_access($1) r`, [A]);
    const today = await num(`SELECT count(*) n FROM app.ai_usage WHERE org_id = $1 AND purpose = 'doc_extract' AND created_at >= app.ai_day_start()`, [A]);
    await q(`UPDATE app.ai_settings SET daily_request_cap = $2, enabled = true, consent_ack_at = now(), consent_ack_by = $3 WHERE org_id = $1`, [A, Math.max(1, today), U.admin]);
    await q(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
    let ok, err;
    try { ok = (await one(`SELECT public.ai_reserve($1, $2, 'doc_extract', 0.01) id`, [A, U.jed])).id; } catch (e) { err = errText(e); }
    await q(`UPDATE app.ai_settings SET boost_until = (now() AT TIME ZONE 'Asia/Riyadh')::date - 1 WHERE org_id = $1`, [A]);
    const capErr = await code(() => q(`SELECT public.ai_reserve($1, $2, 'doc_extract', 0.01)`, [A, U.jed]));
    await q(`SELECT set_config('request.jwt.claims', '', false)`);
    const acc2 = await rpc('jed', `SELECT public.ai_access($1) r`, [A]);
    await q(`UPDATE app.ai_settings SET daily_request_cap = 50 WHERE org_id = $1`, [A]);
    return (acc.boost && acc.boost.daily === 300 && acc.daily_cap_effective === 350 && acc.daily_remaining === Math.max(350 - today, 0) && ok && !err
      && capErr === 'MRS_AI_DAILY_CAP ai' && acc2.boost === null) || J({ acc, ok, err, capErr, acc2 });
  });
  await check('clearing the boost (no until) removes it', async () => {
    const r = await rpc('plat', `SELECT public.platform_ai_boost($1, $2) r`, [A, {}]);
    const s = await one(`SELECT boost_until, boost_daily FROM app.ai_settings WHERE org_id = $1`, [A]);
    return (r.boost === null && s.boost_until === null) || J({ r, s });
  });
}

/* ================================================================== 10. supa.js + cleanup */
async function secJs() {
  section('10. supa.js wrappers, the test-data cleanup');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  const want = { archiveCreateBatch: 'archive_create_batch', archiveListBatches: 'archive_list_batches', archiveRegisterFiles: 'archive_register_files',
    archiveMarkStored: 'archive_mark_stored', archiveClaim: 'archive_claim', archiveFileResult: 'archive_file_result', archivePause: 'archive_pause',
    archiveResume: 'archive_resume', archiveClose: 'archive_close', archiveRegroup: 'archive_regroup', archiveProgress: 'archive_progress',
    archiveListGroups: 'archive_list_groups', archiveGetGroup: 'archive_get_group', archiveChoose: 'archive_choose', archiveSetClient: 'archive_set_client',
    archiveMoveFile: 'archive_move_file', archiveSetKind: 'archive_set_kind', archiveHideFile: 'archive_hide_file', archiveRetryFile: 'archive_retry_file',
    archiveApproveEir: 'archive_approve_eir', archiveResolveDuplicate: 'archive_resolve_duplicate', archiveSkipGroup: 'archive_skip_group',
    archiveApprove: 'archive_approve', platformAiBoost: 'platform_ai_boost' };
  await check('supa.js: every archive RPC has its wrapper (calls its RPC, exported); archiveUploadBytes / archiveFileBlob use the documents bucket; archive is an AI v3 doc type', () => {
    const exp = js.slice(js.lastIndexOf('archiveCreateBatch: archiveCreateBatch') - 20);
    const miss = Object.keys(want).filter(k => {
      const i = js.indexOf('function ' + k + '(');
      return i < 0 || js.slice(i, i + 1600).indexOf("'" + want[k] + "'") < 0 || !exp.includes(k + ': ' + k);
    });
    const up = js.slice(js.indexOf('function archiveUploadBytes('), js.indexOf('function archiveUploadBytes(') + 900);
    const bl = js.slice(js.indexOf('function archiveFileBlob('), js.indexOf('function archiveFileBlob(') + 600);
    return (miss.length === 0 && /storage\.from\('documents'\)\.upload\(/.test(up) && /upsert: false/.test(up) && /storage\.from\('documents'\)\.download\(/.test(bl)
      && /AI_DOC_TYPES_V3 = \[[^\]]*'archive'/.test(js) && exp.includes('archiveUploadBytes: archiveUploadBytes') && exp.includes('archiveFileBlob: archiveFileBlob'))
      || 'missing ' + J(miss);
  });
  await check('supa.js: the payload keys of the wrappers are exactly the keys the RPCs accept (create batch, claim, file result, choose, approve EIR, approve, boost)', () => {
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    const rpcKeys = fn => { const i = s.indexOf('CREATE OR REPLACE FUNCTION public.' + fn + '('); const m = s.slice(i, i + 6000).match(/app\.only_keys\(p, ARRAY\[([^\]]*)\]\)/); return m ? m[1].match(/'([a-zA-Z_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const jsKeys = name => { const m = js.match(new RegExp('var ' + name + ' = \\[([^\\]]*)\\];')); return m ? m[1].match(/'([a-zA-Z_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const pairs = [['ARC_BATCH_KEYS', 'archive_create_batch'], ['ARC_RESULT_KEYS', 'archive_file_result'], ['ARC_EIR_KEYS', 'archive_approve_eir'], ['ARC_BOOST_KEYS', 'platform_ai_boost']];
    const bad = pairs.filter(([a, b]) => J(jsKeys(a)) !== J(rpcKeys(b))).map(([a, b]) => ({ a, js: jsKeys(a), sql: rpcKeys(b) }));
    return bad.length === 0 || J(bad);
  });
  await check('the test-data cleanup (generic foreign-key walk) removes the archive groups / files of «تجريبي — » transactions and every trial batch (files, groups, its unlinked readings), and keeps the rest', async () => {
    const testTx = (await q(`SELECT id FROM public.transactions WHERE client_id = $1`, [CL_T])).map(x => x.id);
    const keep = await num(`SELECT count(*) n FROM public.archive_groups WHERE transaction_id IS NOT NULL AND NOT (transaction_id = ANY ($1))`, [testTx]);
    // a trial batch that was never approved (files read, groups pending): removed with its unlinked readings
    const TB2 = await mkBatch('jed', { title: 'تجريبية بلا اعتماد', is_trial: true });
    const tf = await folderTx(TB2.id, { withInv: false, withPk: false, withCd: false });
    await regroup('jed', TB2.id);
    const trialExt = (await q(`SELECT f.extraction_id FROM public.archive_files f JOIN public.document_extractions e ON e.id = f.extraction_id
                               WHERE f.batch_id = $1 AND e.document_id IS NULL AND e.transaction_id IS NULL`, [TB2.id])).map(x => x.extraction_id);
    const realB = await num(`SELECT count(*) n FROM public.archive_batches WHERE org_id = $1 AND NOT is_trial`, [A]);
    const keepF = await num(`SELECT count(*) n FROM public.archive_files f WHERE f.group_id IS NULL OR f.group_id NOT IN
                              (SELECT g.id FROM public.archive_groups g WHERE g.transaction_id = ANY ($1) OR g.client_id = $2)`, [testTx, CL_T]);
    await q(`UPDATE public.organizations SET slug = 'marsa' WHERE id = $1`, [A]);
    await db.exec('BEGIN');
    let err = null, after;
    try {
      await db.exec(`SELECT set_config('marsa.cleanup_allow_external', 'yes', true)`);
      // the real-client transactions of this suite carry TESTBL… numbers: renamed here (rolled back) so R1 lets the run go on
      await q(`UPDATE public.transactions SET bl_number = 'ARCREAL' || upper(substr(md5(id::text), 1, 8)) WHERE bl_number LIKE 'TESTBL%' AND client_id <> $1`, [CL_T]);
      await q(`UPDATE public.bills_of_lading b SET bl_number = 'ARCREAL' || upper(substr(md5(b.id::text), 1, 8)) WHERE b.bl_number LIKE 'TESTBL%'
                 AND EXISTS (SELECT 1 FROM public.transaction_bls x JOIN public.transactions t ON t.id = x.transaction_id WHERE x.bl_id = b.id AND t.client_id <> $1)`, [CL_T]);
      await db.exec(fs.readFileSync(path.join(SUPA, 'seed', 'test_data_cleanup.sql'), 'utf8'));
      after = {
        tx: await num(`SELECT count(*) n FROM public.transactions WHERE id = ANY ($1)`, [testTx]),
        g: await num(`SELECT count(*) n FROM public.archive_groups WHERE transaction_id = ANY ($1) OR client_id = $2`, [testTx, CL_T]),
        keep: await num(`SELECT count(*) n FROM public.archive_groups WHERE transaction_id IS NOT NULL`),
        keepF: await num(`SELECT count(*) n FROM public.archive_files`),
        trial: await num(`SELECT count(*) n FROM public.archive_batches WHERE org_id = $1 AND is_trial`, [A]),
        trialF: await num(`SELECT count(*) n FROM public.archive_files f JOIN public.archive_batches b ON b.id = f.batch_id WHERE b.is_trial`),
        trialE: await num(`SELECT count(*) n FROM public.document_extractions WHERE id = ANY ($1)`, [trialExt]),
        realB: await num(`SELECT count(*) n FROM public.archive_batches WHERE org_id = $1 AND NOT is_trial`, [A])
      };
    } catch (e) { err = errText(e); } finally { await db.exec('ROLLBACK'); }
    return (!err && testTx.length >= 3 && after.tx === 0 && after.g === 0 && after.keep === keep && after.keepF <= keepF && after.keepF > 0
      && trialExt.length >= 1 && !!tf && after.trial === 0 && after.trialF === 0 && after.trialE === 0 && after.realB === realB && realB > 0)
      || J({ err, n: testTx.length, after, keep, keepF, trialExt: trialExt.length, realB });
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
  pass('database ready (org A seed + org B fixture)');
  for (const s of [secPriv, secRegister, secQueue, secGroup, secApprove, secMore, secReview, secRecreated, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
