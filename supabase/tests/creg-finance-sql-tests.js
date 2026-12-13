#!/usr/bin/env node
/*
  Marsa — owner ج8 phase 5 «سجل الحاويات»: the money side of the empty containers — the line's container-charge invoice checked
  before approval (tiers per container type, the last free day, the return date, «تعذّر الرد», waivers, extensions, SOC), separate
  buckets per container, one claim per wrong deduction («قيد المراجعة» apart from «تحمّلها المكتب»), the management numbers:
  migration 20261227000100_creg_finance.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Every name, rate, day count and date here is INVENTED for the test; no shipping line's tariff and no customer's data.

  Covers: file conventions + all_migrations.sql; the re-created conversion list (verbatim except the «CR5» lines); preflight; an
  existing database + re-run on itself; the tiers (finance only, finance approvers of the whole org write with a reason, seeded
  empty, source + date required, overlap refused, hidden not deleted); the calculation (tier crossing, the discharge-day rule,
  «تعذّر الرد» days, a free extension, a paid extension, a waived case, SOC skipped, no tier, data missing, the invoice period); the
  check (finance writers only, idempotent, writes nothing on the invoice, the approval RPC unchanged and not blocked); the claims
  (from an 'over' check, one open per check, four eyes for «تحمّلها المكتب», a decided claim frozen, totals never mixed); the buckets
  of a container (never merged); the management numbers (counts for staff, money for finance only, branch scope); RLS; nothing
  sent, no stage moved, no Daftra row.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/creg-finance-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261227000100_creg_finance.sql';
const PREV = '20261226000100_creg_custody.sql';
const SRC = fs.readFileSync(path.join(MIG_DIR, MIG), 'utf8');
// later phases (each has its own suite) may follow this file
const LATER_PHASES = [];

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in creg-finance-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org
const B = 'c4e70000-0000-4000-8000-0000000000c0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const BR_B = 'c4e70000-0000-4000-8000-0000000000c1';
const U = {
  admin: 'c7f50000-0000-4000-8000-000000000001',   // admin of A (org-wide): finance approver of the whole org
  acc: 'c7f50000-0000-4000-8000-000000000002',     // accountant of A (org-wide): finance writer, not an approver
  mgr: 'c7f50000-0000-4000-8000-000000000003',     // accounts_manager of A (org-wide): finance approver
  bm: 'c7f50000-0000-4000-8000-000000000004',      // branch_manager of A, JED only: approver of one branch, not of the org
  jed: 'c7f50000-0000-4000-8000-000000000005',     // clearance_staff of A, JED: ops, no finance
  dmmacc: 'c7f50000-0000-4000-8000-000000000006',  // accountant of A, DMM only
  portal: 'c7f50000-0000-4000-8000-000000000007',  // client user of CLIENT_A
  staffB: 'c7f50000-0000-4000-8000-000000000008'   // admin of B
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
const num = x => (x == null ? null : Number(x));

function iso(prefix4, six) {
  const v = prefix4 + six;
  const L = [10, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 35, 36, 37, 38];
  let s = 0;
  for (let i = 0; i < 10; i++) { const c = v[i]; const n = /[0-9]/.test(c) ? +c : L[c.charCodeAt(0) - 65]; s += n * (1 << i); }
  return v + String((s % 11) % 10);
}
let ctrSeq = 0, blSeq = 0, pSeq = 0, siSeq = 0;
const nextCtr = () => iso('TSTU', String(650000 + (++ctrSeq)));
const nextBl = () => 'TESTBLCF' + String(700000 + (++blSeq));

const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@cregcf.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.acc}','acc'),('${U.mgr}','mgr'),('${U.bm}','bm'),('${U.jed}','jed'),('${U.dmmacc}','dmmacc'),
      ('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'تجريبي ' || split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@cregcf.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'cregcf-org-b', 'مؤسسة ب', 'Cregcf org B', 'CCF', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.mgr}', '${A}', NULL, 'accounts_manager'),
    ('${U.bm}', '${A}', '${JED}', 'branch_manager'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'),
    ('${U.dmmacc}', '${A}', '${DMM}', 'accountant'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;

async function party(kinds, o) {
  const x = Object.assign({ org: A, name: 'تجريبي — جهة ' + (++pSeq), en: 'Test party ' + pSeq }, o || {});
  return (await one(`INSERT INTO public.parties (org_id, kinds, name_ar, name_en) VALUES ($1, $2, $3, $4) RETURNING id`, [x.org, kinds, x.name, x.en])).id;
}
// a sea import transaction with its B/L agent; its containers are out of the port (gate-out yesterday)
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, n: 1, type: '40ft', agent: null, out: true }, o || {});
  const tx = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, port_code) VALUES ($1, $2, $3, 'import', 'sea', 'SAJED') RETURNING id, ref`,
    [x.org, x.branch, x.client]);
  const bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number, shipping_agent_id) VALUES ($1, $2, $3) RETURNING id`, [x.org, nextBl(), x.agent])).id;
  await q(`INSERT INTO public.transaction_bls (transaction_id, bl_id, org_id, is_primary) VALUES ($1, $2, $3, true)`, [tx.id, bl, x.org]);
  const ctrs = [];
  for (let i = 0; i < x.n; i++) {
    ctrs.push(await one(`INSERT INTO public.containers (org_id, transaction_id, container_no, container_type, gate_out_at)
                         VALUES ($1, $2, $3, $4, $5) RETURNING id, container_no`,
      [x.org, tx.id, nextCtr(), x.type, x.out ? new Date(Date.now() - 86400000).toISOString() : null]));
  }
  return { id: tx.id, ref: tx.ref, ctrs, org: x.org, branch: x.branch };
}
async function mkDoc(t) {
  const id = crypto.randomUUID();
  await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, mime_type, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'other', $4, $5, 'evidence.pdf', 'application/pdf', 120000, $6)`,
    [id, t.org, t.id, t.org + '/' + t.id + '/' + id + '/evidence.pdf', crypto.randomBytes(32).toString('hex'), U.jed]);
  return id;
}
// the container's last free day (phase 2 row; plan_lfd set by its trigger)
const setLfd = (t, c, d) => q(`INSERT INTO public.container_free_time (org_id, transaction_id, container_id, computed_lfd) VALUES ($1, $2, $3, $4::date)
                                ON CONFLICT (container_id) DO UPDATE SET computed_lfd = EXCLUDED.computed_lfd`, [t.org, t.id, c, d]);
// a verified return (as the existing verification leaves it: evidence + verifier + returned_at)
async function returned(t, c, at) {
  const doc = await mkDoc(t);
  // only a staff-confirmed empty-return receipt proves a return (the existing closing guard)
  await q(`UPDATE public.documents SET classification = 'empty_return_receipt', classification_status = 'confirmed' WHERE id = $1`, [doc]);
  await q(`UPDATE public.containers SET return_status = 'returned_verified', evidence_document_id = $2, verified_by = $3, verified_at = $4::timestamptz,
                  returned_at = $4::timestamptz WHERE id = $1`, [c, doc, U.jed, at]);
}
// a supplier invoice of the line (status under_review, with its original) + lines
async function mkInvoice(o) {
  const x = Object.assign({ org: A, branch: JED, supplier: null, by: U.acc, lines: [], currency: 'SAR', srcTx: null }, o || {});
  const doc = await mkDoc(x.srcTx);
  const sub = x.lines.reduce((s, l) => s + l.net, 0);
  const si = (await one(`INSERT INTO public.supplier_invoices (org_id, branch_id, supplier_id, invoice_number, number_norm, invoice_date, currency, subtotal, vat_amount,
                            total_amount, status, source_document_id, created_by)
                         VALUES ($1, $2, $3, $4, $4, '2026-11-20', $5, $6, 0, $6, 'under_review', $7, $8) RETURNING id`,
    [x.org, x.branch, x.supplier, 'TEST-CF-' + (++siSeq), x.currency, sub.toFixed(2), doc, x.by])).id;
  const lines = [];
  for (let i = 0; i < x.lines.length; i++) {
    const l = x.lines[i];
    lines.push((await one(`INSERT INTO public.supplier_invoice_lines (org_id, supplier_invoice_id, line_no, description, net_amount, vat_rate, vat_amount, total_amount,
                              container_no_hint, review_status, review_note)
                           VALUES ($1, $2, $3, 'تجريبي — غرامة حاوية', $4, 0, 0, $4, $5, 'overhead', 'test line') RETURNING id`,
      [x.org, si, i + 1, l.net.toFixed(2), l.hint || null])).id);
    // reviewed as overhead (the G4 review sets the status on insert)
    await q(`UPDATE public.supplier_invoice_lines SET review_status = 'overhead', review_note = 'test line' WHERE id = $1`, [lines[i]]);
  }
  return { id: si, lines };
}
const saveTier = (who, p, reason) => rpc(who || 'admin', `SELECT public.save_line_charge_tier($1, $2, $3) r`, [A, p, reason === undefined ? 'tariff circular (test)' : reason]);
const link = (who, line, p) => rpc(who || 'acc', `SELECT public.link_invoice_line_container($1, $2) r`, [line, p]);
const runCheck = (who, si) => rpc(who || 'acc', `SELECT public.check_line_charge_invoice($1) r`, [si]);
const readCheck = (who, si) => rpc(who || 'acc', `SELECT public.invoice_charge_check($1) r`, [si]);
const openClaim = (who, p) => rpc(who || 'acc', `SELECT public.open_container_claim($1) r`, [p]);
const decide = (who, id, p) => rpc(who || 'mgr', `SELECT public.decide_container_claim($1, $2) r`, [id, p]);
const linkOf = (r, lineId, ctr) => r.lines.find(l => l.id === lineId).links.find(k => k.container_id === ctr);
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
const RECREATED = [['20261226000100_creg_custody.sql', 'app.convert_delete_tables']];
async function secFile() {
  section('1. file conventions + all_migrations.sql');
  await check('encoding guard, preflight on 20261226000100, schema_versions row, no BEGIN/COMMIT, down-path, search_path pinned on every function, 13 public RPCs SECURITY DEFINER', () => {
    const heads = SRC.match(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g) || [];
    const bad = heads.filter(h => !/SET search_path = ''/.test(h));
    const pub = heads.filter(h => /FUNCTION public\./.test(h));
    return (/ENCODING ERROR/.test(SRC) && /version = '20261226000100'/.test(SRC) && /VALUES \('20261227000100', 'creg_finance'\)/.test(SRC)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(SRC) && /Down-path:/.test(SRC) && bad.length === 0 && pub.length === 13
      && pub.every(h => /SECURITY DEFINER/.test(h))) || J({ n: heads.length, bad: bad.map(b => b.slice(0, 80)), pub: pub.length });
  });
  await check('value lists are status_labels rows checked in code (no CHECK (x IN …)); the tiers are seeded EMPTY; no rate / day count of any line in the file', () => {
    const c = SRC.replace(/--.*$/gm, '');
    const lists = c.match(/CHECK \(\s*\w+ IN \(/g) || [];
    return (lists.length === 0 && !/^INSERT INTO public\.line_charge_tiers/m.test(c) && /app\.is_code\('container_charge_bucket'/.test(c)
      && /app\.is_code\('container_claim_status'/.test(c) && /app\.is_code\('container_claim_reason'/.test(c) && /app\.is_code\('charge_check_result'/.test(c)) || J(lists);
  });
  await check('the re-created conversion list names its source and marks the changed line «CR5»; its other lines are the source verbatim', () => {
    const bad = [];
    for (const [f, name] of RECREATED) {
      const a = fnSrc(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'), name), b = fnSrc(SRC, name);
      const extra = b.filter(l => !/-- CR5$/.test(l)).filter(l => !a.map(x => x.trimEnd()).includes(l.trimEnd()));
      const lost = a.filter(l => !b.map(x => x.trimEnd()).includes(l.trimEnd()));
      if (extra.length || lost.length || b.filter(l => /-- CR5$/.test(l)).length !== 1) bad.push({ name, extra, lost });
      if (!new RegExp('-- from ' + f.replace(/\./g, '\\.') + ' \\(latest\\), lines changed are marked «CR5»\\n' + 'CREATE OR REPLACE FUNCTION ' + name.replace('.', '\\.')).test(SRC)) bad.push({ name, header: false });
    }
    return bad.length === 0 || J(bad);
  });
  await check('the source of the re-created function is the latest one before this file', () => {
    const before = migFiles().filter(f => f < MIG);
    const latest = name => before.filter(f => fs.readFileSync(path.join(MIG_DIR, f), 'utf8').includes('CREATE OR REPLACE FUNCTION ' + name + '(')).slice(-1)[0];
    const r = RECREATED.map(x => latest(x[1]));
    return J(r) === J(RECREATED.map(x => x[0])) || J(r);
  });
  await check('nothing in the file sends, moves a stage, touches Daftra / billing / messages, writes containers / invoices, re-creates the approval RPC or deletes', () => {
    const c = SRC.replace(/--.*$/gm, '').replace(/CREATE OR REPLACE FUNCTION app\.convert_delete_tables\(\)[\s\S]*?\n\$\$;/, '');
    return (!/msg_outbound|msg_jobs|daftra_|billing_intents|net\.http|smtp|operational_status\s*=|UPDATE public\.containers|UPDATE public\.transactions|UPDATE public\.supplier_invoice|INSERT INTO public\.supplier_invoice|set_supplier_invoice_status/i.test(c)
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
    await check('without creg_custody: exact preflight message, nothing created', async () =>
      (msg.startsWith('CREG FINANCE preflight: apply creg_custody (20261226000100) first')
        && (await one(`SELECT to_regclass('public.container_claims') IS NULL n`)).n) || msg);
  });
  await d0.close();
  const d = await freshDb(MIG);
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const ag = await party(['shipping_agent']);
    const t = await mkTx({ agent: ag });
    const sup = await party(['shipping_agent']);
    const inv = await mkInvoice({ supplier: sup, srcTx: t, lines: [{ net: 50 }] });
    const before = await q(`SELECT id, status, subtotal::text, updated_at FROM public.supplier_invoices ORDER BY id`);
    const lb = await q(`SELECT id, net_amount::text, review_status, updated_at FROM public.supplier_invoice_lines ORDER BY id`);
    const acl0 = await q(`SELECT p.proname, coalesce(p.proacl::text, '') acl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                           WHERE n.nspname = 'app' AND p.proname = 'convert_delete_tables'`);
    await d.exec(SRC);
    await check('an existing invoice / line keeps every field; no tier / check / claim row is invented', async () => {
      const after = await q(`SELECT id, status, subtotal::text, updated_at FROM public.supplier_invoices ORDER BY id`);
      const la = await q(`SELECT id, net_amount::text, review_status, updated_at FROM public.supplier_invoice_lines ORDER BY id`);
      const n = await one(`SELECT (SELECT count(*) FROM public.line_charge_tiers)::int a, (SELECT count(*) FROM public.container_charge_checks)::int b,
                                  (SELECT count(*) FROM public.container_claims)::int c`);
      return (J(before) === J(after) && J(lb) === J(la) && n.a + n.b + n.c === 0 && inv.lines.length === 1) || J({ n });
    });
    await check('the re-created conversion list keeps its privileges', async () => {
      const acl1 = await q(`SELECT p.proname, coalesce(p.proacl::text, '') acl FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                             WHERE n.nspname = 'app' AND p.proname = 'convert_delete_tables'`);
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

/* ================================================================== 3. tiers */
let AG, AG2, AG3, SUP;
const TIER1 = { kind: 'detention', from_day: 1, to_day: 3, rate: 10, source_text: 'test circular A', seen_on: '2026-11-01', valid_to: '2029-12-31' };
const TIER2 = { kind: 'detention', from_day: 4, rate: 25, source_text: 'test circular A', seen_on: '2026-11-01' };
async function secTiers() {
  section('3. the charge tiers of a line (finance; seeded empty)');
  AG = await party(['shipping_agent']); AG2 = await party(['shipping_agent']); AG3 = await party(['shipping_agent']);
  SUP = AG;
  const notAgent = await party(['yard']);
  await check('seeded empty: no tier exists before the office enters one', async () => (await one(`SELECT count(*)::int n FROM public.line_charge_tiers`)).n === 0);
  await check('only finance approvers of the WHOLE org write: ops / accountant / a branch manager → forbidden; a reason is required', async () => {
    const p = Object.assign({ agent_party_id: AG }, TIER1);
    const r = [];
    for (const w of ['jed', 'acc', 'bm', 'portal', 'staffB']) r.push(await code(() => saveTier(w, p)));
    const nr = await code(() => saveTier('admin', p, ' '));
    const an = await code(() => as('anon', `SELECT public.save_line_charge_tier($1, '{}', 'x') r`, [A]));
    return (r.every(x => x === 'MRS_FORBIDDEN finance_approver_only') && nr === 'MRS_NOTE_REQUIRED reason' && an === 'perm') || J({ r, nr, an });
  });
  await check('source + date seen are required; the seen date cannot be in the future; an unknown kind, a party that is not an agent, to_day < from_day are refused', async () => {
    const b = Object.assign({ agent_party_id: AG }, TIER1);
    const r = [
      await code(() => saveTier('admin', Object.assign({}, b, { source_text: '' }))),
      await code(() => saveTier('admin', Object.assign({}, b, { seen_on: null }))),
      await code(() => saveTier('admin', Object.assign({}, b, { seen_on: '2099-01-01' }))),
      await code(() => saveTier('admin', Object.assign({}, b, { kind: 'weird' }))),
      await code(() => saveTier('admin', Object.assign({}, b, { agent_party_id: notAgent }))),
      await code(() => saveTier('admin', Object.assign({}, b, { from_day: 5, to_day: 2 }))),
      await code(() => saveTier('admin', Object.assign({}, b, { rate: -1 }))),
      await code(() => saveTier('admin', Object.assign({}, b, { extra: 1 })))
    ];
    return J(r) === J(['MRS_REQUIRED source_text', 'MRS_REQUIRED seen_on', 'MRS_INVALID seen_on', 'MRS_INVALID kind', 'MRS_INVALID agent_party_id',
      'MRS_INVALID to_day', 'MRS_INVALID rate', 'MRS_INVALID unknown_key']) || J(r);
  });
  let t1;
  await check('a finance approver saves tiers (invented rates); an overlapping active tier is refused; another validity period is accepted', async () => {
    t1 = await saveTier('mgr', Object.assign({ agent_party_id: AG }, TIER1));
    await saveTier('admin', Object.assign({ agent_party_id: AG }, TIER2));
    const ov = await code(() => saveTier('admin', Object.assign({ agent_party_id: AG }, TIER1, { from_day: 3, to_day: 5 })));
    const later = await saveTier('admin', Object.assign({ agent_party_id: AG }, TIER1, { valid_from: '2030-01-01', valid_to: null, rate: 99 }));
    await saveTier('admin', { agent_party_id: AG2, kind: 'detention', from_day: 1, rate: 10, source_text: 'test circular B', seen_on: '2026-11-01' });
    return (t1.rate == 10 && t1.source_text === 'test circular A' && ov === 'MRS_INVALID tier_overlap' && later.valid_from === '2030-01-01') || J({ t1, ov });
  });
  await check('hiding a tier needs a reason and keeps the row (never deleted); no DELETE grant', async () => {
    const x = await saveTier('admin', Object.assign({ agent_party_id: AG3 }, TIER1));
    const nr = await code(() => rpc('admin', `SELECT public.set_line_charge_tier_active($1, false, '') r`, [x.id]));
    const h = await rpc('admin', `SELECT public.set_line_charge_tier_active($1, false, 'not valid any more') r`, [x.id]);
    const del = await code(() => as('admin', `DELETE FROM public.line_charge_tiers WHERE id = $1`, [x.id]));
    const still = await one(`SELECT is_active FROM public.line_charge_tiers WHERE id = $1`, [x.id]);
    return (nr === 'MRS_NOTE_REQUIRED reason' && h.is_active === false && del === 'perm' && still.is_active === false) || J({ nr, del });
  });
  await check('RLS: the tiers are money — finance readers read them; ops staff / the portal / another org read 0; anon has no grant; list as ops → forbidden finance', async () => {
    const f = (await as('acc', `SELECT count(*)::int n FROM public.line_charge_tiers`))[0].n;
    const d = (await as('dmmacc', `SELECT count(*)::int n FROM public.line_charge_tiers`))[0].n;
    const o = [];
    for (const w of ['jed', 'portal', 'staffB']) o.push((await as(w, `SELECT count(*)::int n FROM public.line_charge_tiers`))[0].n);
    const an = await code(() => as('anon', `SELECT 1 FROM public.line_charge_tiers`));
    const l = await code(() => rpc('jed', `SELECT public.list_line_charge_tiers($1, '{}') r`, [A]));
    const lf = await rpc('acc', `SELECT public.list_line_charge_tiers($1, '{}') r`, [A]);
    return (f >= 4 && d === f && o.every(n => n === 0) && an === 'perm' && l === 'MRS_FORBIDDEN finance' && lf.can_edit === false
      && lf.items.every(i => i.is_active)) || J({ f, d, o, an, l });
  });
}

/* ================================================================== 4. the calculation */
// each case: a container of AG, last free day 2026-11-01, returned 2026-11-06 12:00 Riyadh → days 11-02 … 11-06 (5 days)
// tiers: days 1-3 × 10.00, day 4+ × 25.00 → 30 + 50 = 80.00 expected when nothing is excluded
const RET = '2026-11-06T09:00:00Z';
async function caseCtr(o) {
  const t = await mkTx(Object.assign({ agent: AG }, o || {}));
  const c = t.ctrs[0].id;
  if (!(o && o.noLfd)) await setLfd(t, c, (o && o.lfd) || '2026-11-01');
  if (!(o && o.notReturned)) await returned(t, c, (o && o.ret) || RET);
  return { t, c, no: t.ctrs[0].container_no };
}
async function checkOne(cs, billed, extra) {
  const inv = await mkInvoice({ supplier: SUP, srcTx: cs.t, lines: [{ net: billed, hint: cs.no }] });
  await link('acc', inv.lines[0], Object.assign({ container_id: cs.c, bucket: 'line_detention' }, extra || {}));
  const r = await runCheck('acc', inv.id);
  return { inv, k: linkOf(r, inv.lines[0], cs.c), r };
}
let OVER;   // an 'over' check reused by the claims section
async function secMath() {
  section('4. the calculation (tiers, discharge-day rule, «تعذّر الرد», extensions, waivers, SOC, no tier, missing data)');
  await check('tier crossing: 5 days after the last free day = 3 × 10.00 + 2 × 25.00 = 80.00 → billed 80.00 = match; the basis keeps the days per tier', async () => {
    const cs = await caseCtr();
    const { k } = await checkOne(cs, 80);
    const tiers = k.basis.tiers.map(x => [x.from_day, x.days, num(x.amount)]);
    return (k.result === 'match' && k.expected_days === 5 && num(k.expected_amount) === 80 && k.excluded_days === 0 && J(tiers) === J([[1, 3, 30], [4, 2, 50]])
      && k.basis.lfd === '2026-11-01' && k.basis.lfd_source === 'plan_lfd' && k.basis.end_day === '2026-11-06' && k.basis.end_source === 'verified_return') || J(k);
  });
  await check('an agent date that differs and is not confirmed in writing → «incomplete» (lfd_unconfirmed), the figures still shown', async () => {
    const cs = await caseCtr();
    await q(`UPDATE public.container_free_time SET agent_lfd = '2026-11-03', agent_confirm_kind = 'verbal', agent_confirmed_by = $2, agent_confirmed_at = now()
             WHERE container_id = $1`, [cs.c, U.jed]);
    const { k } = await checkOne(cs, 80);
    return (k.result === 'incomplete' && k.basis.reasons.includes('lfd_unconfirmed') && k.basis.lfd === '2026-11-01' && num(k.expected_amount) === 80) || J(k);
  });
  await check('a result that no longer holds is «stale»: a «تعذّر الرد» period added after the check → n_stale 1, a note needed; checking again clears it', async () => {
    const cs = await caseCtr();
    const { inv, r } = await checkOne(cs, 80);
    const doc = await mkDoc(cs.t);
    await q(`INSERT INTO public.container_cannot_return (org_id, transaction_id, container_id, reason, started_at, ended_at, start_document_ids, closed_by, closed_at)
             VALUES ($1, $2, $3, 'yard_full', '2026-11-02T06:00:00Z', '2026-11-03T15:00:00Z', ARRAY[$4]::uuid[], $5, '2026-11-03T15:00:00Z')`, [A, cs.t.id, cs.c, doc, U.jed]);
    const a = await readCheck('acc', inv.id);
    const b = await runCheck('acc', inv.id);
    return (r.summary.needs_note === false && a.summary.n_stale === 1 && a.summary.needs_note === true && b.summary.n_stale === 0
      && b.summary.n_over === 1) || J({ r: r.summary, a: a.summary, b: b.summary });
  });
  await check('billed above the calculation → over; below → under (warning only)', async () => {
    const a = await checkOne(await caseCtr(), 100);
    const b = await checkOne(await caseCtr(), 60);
    OVER = a;
    return (a.k.result === 'over' && b.k.result === 'under' && num(a.k.expected_amount) === 80) || J([a.k.result, b.k.result]);
  });
  await check('the Riyadh day of the return counts: 22:00Z on 11-05 is 11-06 in Riyadh (5 days, not 4)', async () => {
    const { k } = await checkOne(await caseCtr({ ret: '2026-11-05T22:00:00Z' }), 80);
    return (k.result === 'match' && k.basis.end_day === '2026-11-06') || J(k.basis);
  });
  await check('the discharge-day rule (phase 2) feeds the check: counted → one charged day more than not counted', async () => {
    // AG2: a rule of 5 free days counting the discharge day; AG3 … no: use two agents with the same tiers (AG2 / AGX)
    const AGX = await party(['shipping_agent']);
    await saveTier('admin', { agent_party_id: AGX, kind: 'detention', from_day: 1, rate: 10, source_text: 'test circular X', seen_on: '2026-11-01' });
    await rpc('admin', `SELECT public.save_free_time_rule($1, $2, 'test rule') r`, [A, { agent_party_id: AG2, kind: 'combined', free_days: 5, counts_discharge_day: true, start_event: 'discharge', source_text: 'test rule A', seen_on: '2026-11-01' }]);
    await rpc('admin', `SELECT public.save_free_time_rule($1, $2, 'test rule') r`, [A, { agent_party_id: AGX, kind: 'combined', free_days: 5, counts_discharge_day: false, start_event: 'discharge', source_text: 'test rule B', seen_on: '2026-11-01' }]);
    const out = [];
    for (const ag of [AG2, AGX]) {
      const t = await mkTx({ agent: ag });
      const c = t.ctrs[0].id;
      await rpc('jed', `SELECT public.set_container_discharge($1, $2) r`, [c, { discharged_at: '2026-10-27T07:00:00Z' }]);
      await returned(t, c, '2026-11-03T09:00:00Z');
      const inv = await mkInvoice({ supplier: SUP, srcTx: t, lines: [{ net: 30 }] });
      await link('acc', inv.lines[0], { container_id: c, bucket: 'line_detention' });
      out.push(linkOf(await runCheck('acc', inv.id), inv.lines[0], c));
    }
    // counted: last free day 10-31 → 11-01 … 11-03 = 3 days; not counted: 11-01 → 11-02 … 11-03 = 2 days
    return (out[0].basis.lfd === '2026-10-31' && out[0].expected_days === 3 && num(out[0].expected_amount) === 30 && out[0].result === 'match'
      && out[1].basis.lfd === '2026-11-01' && out[1].expected_days === 2 && num(out[1].expected_amount) === 20 && out[1].result === 'over') || J(out.map(x => x.basis));
  });
  await check('«تعذّر الرد» days are excluded (not charged) and the later days keep their tier', async () => {
    const cs = await caseCtr();
    const doc = await mkDoc(cs.t);
    await q(`INSERT INTO public.container_cannot_return (org_id, transaction_id, container_id, reason, started_at, ended_at, start_document_ids, closed_by, closed_at)
             VALUES ($1, $2, $3, 'yard_full', '2026-11-02T06:00:00Z', '2026-11-03T15:00:00Z', ARRAY[$4]::uuid[], $5, '2026-11-03T15:00:00Z')`, [A, cs.t.id, cs.c, doc, U.jed]);
    const { k } = await checkOne(cs, 80);
    // 11-02, 11-03 excluded; 11-04 (day 3 × 10) + 11-05, 11-06 (days 4, 5 × 25) = 60
    return (k.excluded_days === 2 && k.basis.excluded.cannot_return === 2 && k.expected_days === 3 && num(k.expected_amount) === 60 && k.result === 'over'
      && k.basis.cannot_return_periods.length === 1) || J(k);
  });
  async function rxReq(cs, until, type) {
    const exc = (await one(`INSERT INTO public.operational_exceptions (org_id, transaction_id, kind, reason, status) VALUES ($1, $2, 'detention_extension', 'test', 'in_progress') RETURNING id`, [A, cs.t.id])).id;
    const r = (await one(`INSERT INTO public.return_extension_requests (org_id, transaction_id, container_ids, current_deadline, requested_days, requested_until, subject, body,
                            exception_id, status, sent_at, sent_by, decided_until, decided_at, decided_by)
                         VALUES ($1, $2, ARRAY[$3]::uuid[], '2026-11-01', 7, '2026-11-08', 'test', 'test', $4, 'approved', '2026-10-31T06:00:00Z', $5, $6::date, '2026-10-31T16:00:00Z', $5)
                         RETURNING id`, [A, cs.t.id, cs.c, exc, U.jed, until])).id;
    if (type) await q(`INSERT INTO public.return_extension_terms (org_id, transaction_id, request_id, extension_type) VALUES ($1, $2, $3, $4)`, [A, cs.t.id, r, type]);
    return r;
  }
  await check('a FREE extension moves the last free day (its days are not charged); the tiers count from the extended day', async () => {
    const cs = await caseCtr();
    await rxReq(cs, '2026-11-03', 'free');
    const { k } = await checkOne(cs, 30);
    // effective last free day 11-03 → 11-04 … 11-06 = 3 days × 10 = 30
    return (k.basis.effective_lfd === '2026-11-03' && k.basis.free_extensions.length === 1 && k.expected_days === 3 && num(k.expected_amount) === 30
      && k.result === 'match') || J(k);
  });
  await check('a PAID extension is its own bucket: its days are excluded from the line charge', async () => {
    const cs = await caseCtr();
    await rxReq(cs, '2026-11-03', 'paid');
    const { k } = await checkOne(cs, 80);
    // 11-02, 11-03 paid extension; 11-04 (day 3) 10 + 11-05, 11-06 50 = 60
    return (k.basis.excluded.paid_extension === 2 && k.expected_days === 3 && num(k.expected_amount) === 60 && k.result === 'over') || J(k);
  });
  await check('an extension without its type (free / paid) → incomplete (extension_type_missing), never a guess', async () => {
    const cs = await caseCtr();
    await rxReq(cs, '2026-11-03', null);
    const { k } = await checkOne(cs, 80);
    return (k.result === 'incomplete' && k.basis.reasons.includes('extension_type_missing')) || J(k);
  });
  await check('a WAIVED demurrage case excludes its days', async () => {
    const cs = await caseCtr();
    await q(`INSERT INTO public.demurrage_cases (org_id, transaction_id, container_id, kind, free_until, charged_until, status, status_note)
             VALUES ($1, $2, $3, 'detention', '2026-11-04', '2026-11-06', 'waived', 'agent waived (test)')`, [A, cs.t.id, cs.c]);
    const { k } = await checkOne(cs, 30);
    // 11-05, 11-06 waived; 11-02 … 11-04 = 30
    return (k.basis.excluded.waived === 2 && k.expected_days === 3 && num(k.expected_amount) === 30 && k.result === 'match' && k.basis.waivers.length === 1) || J(k);
  });
  await check('a shipper-owned (SOC) container is skipped (result soc, nothing expected)', async () => {
    const cs = await caseCtr();
    await q(`INSERT INTO public.container_return_ops (org_id, transaction_id, container_id, shipper_owned, soc_note) VALUES ($1, $2, $3, true, 'SOC test')`, [A, cs.t.id, cs.c]);
    const { k } = await checkOne(cs, 80);
    return (k.result === 'soc' && k.expected_amount === null && k.basis.soc === true) || J(k);
  });
  await check('no tier for some days → no_rule (no expected amount); a container of an agent without tiers → no_rule', async () => {
    const AGN = await party(['shipping_agent']);
    const cs = await caseCtr({ agent: AGN });
    const { k } = await checkOne(cs, 80);
    return (k.result === 'no_rule' && k.expected_amount === null && k.basis.days_without_tier === 5) || J(k);
  });
  await check('missing data → incomplete: no last free day; not returned and no invoice period; a B/L without an agent', async () => {
    const a = (await checkOne(await caseCtr({ noLfd: true }), 80)).k;
    const b = (await checkOne(await caseCtr({ notReturned: true }), 80)).k;
    const t = await mkTx({ agent: null });
    await setLfd(t, t.ctrs[0].id, '2026-11-01'); await returned(t, t.ctrs[0].id, RET);
    const c = (await checkOne({ t, c: t.ctrs[0].id, no: t.ctrs[0].container_no }, 80)).k;
    return (a.result === 'incomplete' && a.basis.reasons.includes('no_lfd') && b.result === 'incomplete' && b.basis.reasons.includes('not_returned')
      && c.basis.reasons.includes('no_agent')) || J([a.basis.reasons, b.basis.reasons, c.basis.reasons, c.result]);
  });
  await check('not returned yet: the invoice period (billed_from / billed_to) limits the days; a later period keeps the higher tier', async () => {
    const cs = await caseCtr({ notReturned: true });
    const { k } = await checkOne(cs, 75, { billed_from: '2026-11-05', billed_to: '2026-11-07' });
    // days 11-05 (4), 11-06 (5), 11-07 (6) × 25 = 75
    return (k.result === 'match' && k.expected_days === 3 && num(k.expected_amount) === 75 && k.basis.end_source === 'invoice_period') || J(k);
  });
  await check('other buckets are not calculated (manual): each has its own record', async () => {
    const cs = await caseCtr();
    const { k } = await checkOne(cs, 40, { bucket: 'temp_yard' });
    return (k.result === 'manual' && k.kind === null) || J(k);
  });
}

/* ================================================================== 5. the check: rules */
async function secCheck() {
  section('5. the check: who, links, idempotent, the invoice and its approval untouched');
  const cs = await caseCtr();
  const inv = await mkInvoice({ supplier: SUP, srcTx: cs.t, lines: [{ net: 80, hint: cs.no.replace(' ', '-').toLowerCase() }, { net: 10 }] });
  await check('the line\'s container number is suggested (spaces / dashes / case ignored)', async () => {
    const r = await readCheck('acc', inv.id);
    const s = r.lines[0].suggestions;
    return (s.length === 1 && s[0].container_id === cs.c && r.summary.n_links === 0 && r.summary.needs_note === true && r.can_write === true) || J(r.lines[0]);
  });
  await check('who links / checks: ops staff, the portal, another org, a DMM accountant → not found; anon has no access', async () => {
    const r = [];
    for (const w of ['jed', 'portal', 'staffB', 'dmmacc']) r.push(await code(() => link(w, inv.lines[0], { container_id: cs.c, bucket: 'line_detention' })));
    for (const w of ['jed', 'dmmacc']) r.push(await code(() => runCheck(w, inv.id)));
    const a = await code(() => as('anon', `SELECT public.check_line_charge_invoice($1) r`, [inv.id]));
    return (r.every(x => x === 'MRS_NOT_FOUND supplier_invoice') && a === 'perm') || J({ r, a });
  });
  await check('link by container number; an unknown bucket / a kind on a non-detention bucket / an unknown container are refused', async () => {
    const k = await link('acc', inv.lines[0], { container_no: cs.no.replace(' ', ''), bucket: 'line_detention' });
    const r = [
      await code(() => link('acc', inv.lines[1], { container_id: cs.c, bucket: 'weird' })),
      await code(() => link('acc', inv.lines[1], { container_id: cs.c, bucket: 'damage', kind: 'detention' })),
      await code(() => link('acc', inv.lines[1], { container_no: 'TSTU 0000000', bucket: 'damage' })),
      await code(() => link('acc', inv.lines[1], { container_id: cs.c, bucket: 'damage', extra: 1 }))
    ];
    return (k.container_id === cs.c && k.kind === 'detention' && k.result === null
      && J(r) === J(['MRS_INVALID bucket', 'MRS_INVALID kind', 'MRS_NOT_FOUND container', 'MRS_INVALID unknown_key'])) || J({ k, r });
  });
  let first;
  await check('running the check twice gives the same figures (idempotent); the invoice and its lines are not written', async () => {
    const si0 = await one(`SELECT row_to_json(s)::text j FROM public.supplier_invoices s WHERE id = $1`, [inv.id]);
    const l0 = await q(`SELECT row_to_json(l)::text j FROM public.supplier_invoice_lines l WHERE supplier_invoice_id = $1 ORDER BY line_no`, [inv.id]);
    first = await runCheck('acc', inv.id);
    const second = await runCheck('acc', inv.id);
    const strip = r => r.lines.map(l => l.links.map(k => [k.id, k.result, k.expected_days, k.expected_amount, k.excluded_days, J(k.basis)]));
    const si1 = await one(`SELECT row_to_json(s)::text j FROM public.supplier_invoices s WHERE id = $1`, [inv.id]);
    const l1 = await q(`SELECT row_to_json(l)::text j FROM public.supplier_invoice_lines l WHERE supplier_invoice_id = $1 ORDER BY line_no`, [inv.id]);
    const n = (await one(`SELECT count(*)::int n FROM public.container_charge_checks WHERE supplier_invoice_id = $1`, [inv.id])).n;
    return (J(strip(first)) === J(strip(second)) && si0.j === si1.j && J(l0) === J(l1) && n === 1 && first.summary.n_match === 1
      && first.summary.needs_note === false) || J({ n, s: first.summary });
  });
  await check('re-linking clears the result (check again); hiding a link needs a reason, keeps the row, leaves the summary', async () => {
    const k = await link('acc', inv.lines[0], { container_id: cs.c, bucket: 'line_detention', billed_amount: 90 });
    const r1 = await readCheck('acc', inv.id);
    const nr = await code(() => rpc('acc', `SELECT public.set_charge_link_active($1, false, '') r`, [k.id]));
    await rpc('acc', `SELECT public.set_charge_link_active($1, false, 'wrong container (test)') r`, [k.id]);
    const r2 = await readCheck('acc', inv.id);
    const still = await one(`SELECT is_active FROM public.container_charge_checks WHERE id = $1`, [k.id]);
    await rpc('acc', `SELECT public.set_charge_link_active($1, true, 'right after all (test)') r`, [k.id]);
    return (k.result === null && r1.summary.n_unchecked === 1 && r1.summary.needs_note === true && nr === 'MRS_NOTE_REQUIRED reason'
      && r2.summary.n_links === 0 && still.is_active === false) || J({ r1: r1.summary, r2: r2.summary });
  });
  await check('the approval RPC is unchanged (not re-created after G4) and approves an invoice whose check is "over" (a warning, not a block)', async () => {
    const latest = migFiles().filter(f => fs.readFileSync(path.join(MIG_DIR, f), 'utf8').includes('CREATE OR REPLACE FUNCTION public.set_supplier_invoice_status(')).slice(-1)[0];
    const before = await one(`SELECT md5(prosrc) h FROM pg_proc WHERE proname = 'set_supplier_invoice_status'`);
    const r = await rpc('mgr', `SELECT public.set_supplier_invoice_status($1, 'approved', 'checked, claim opened (test)') r`, [OVER.inv.id]);
    const k = await one(`SELECT result FROM public.container_charge_checks WHERE supplier_invoice_id = $1`, [OVER.inv.id]);
    return (latest === '20261104000100_g4_costs.sql' && before.h && r.status === 'approved' && k.result === 'over') || J({ latest, r: r.status, k });
  });
  await check('a void invoice cannot be linked or checked', async () => {
    const v = await mkInvoice({ supplier: SUP, srcTx: cs.t, lines: [{ net: 5 }] });
    await q(`UPDATE public.supplier_invoices SET status = 'void', void_reason = 'test' WHERE id = $1`, [v.id]);
    const a = await code(() => link('acc', v.lines[0], { container_id: cs.c, bucket: 'damage' }));
    const b = await code(() => runCheck('acc', v.id));
    return (a === 'MRS_BAD_TRANSITION invoice_void' && b === 'MRS_BAD_TRANSITION invoice_void') || J({ a, b });
  });
}

/* ================================================================== 6. claims */
let CL1, CL2;
async function secClaims() {
  section('6. one claim per wrong deduction; «قيد المراجعة» apart from «تحمّلها المكتب»');
  await check('from an "over" check: the amount defaults to billed − expected (20.00); a note is required; one open claim per check', async () => {
    const nn = await code(() => openClaim('acc', { check_id: OVER.k.id, reason: 'overcharge' }));
    CL1 = await openClaim('acc', { check_id: OVER.k.id, reason: 'overcharge', note: 'billed 5 days at the higher tier (test)' });
    const again = await code(() => openClaim('acc', { check_id: OVER.k.id, reason: 'overcharge', note: 'again' }));
    const r = await readCheck('acc', OVER.inv.id);
    return (nn === 'MRS_NOTE_REQUIRED note' && num(CL1.amount) === 20 && CL1.status === 'under_review' && CL1.bucket === 'line_detention'
      && again === 'MRS_BAD_TRANSITION claim_open' && linkOf(r, OVER.inv.lines[0], OVER.k.container_id).open_claim_id === CL1.id) || J({ nn, CL1, again });
  });
  await check('ops staff / the portal / a DMM accountant cannot open; an unknown reason / evidence of another transaction are refused; idempotency replays', async () => {
    const r = [];
    for (const w of ['jed', 'portal', 'dmmacc']) r.push(await code(() => openClaim(w, { check_id: OVER.k.id, reason: 'overcharge', note: 'x' })));
    const cs = await caseCtr();
    const inv = await mkInvoice({ supplier: SUP, srcTx: cs.t, lines: [{ net: 15 }] });
    const otherDoc = await mkDoc(await mkTx({ agent: AG }));
    const bad = [
      await code(() => openClaim('acc', { container_id: cs.c, supplier_invoice_id: inv.id, bucket: 'damage', reason: 'weird', amount: 15, note: 'x' })),
      await code(() => openClaim('acc', { container_id: cs.c, supplier_invoice_id: inv.id, bucket: 'damage', reason: 'other', amount: 15, note: 'x', evidence_document_ids: [otherDoc] }))
    ];
    const key = crypto.randomUUID();
    const p = { container_id: cs.c, supplier_invoice_id: inv.id, invoice_line_id: inv.lines[0], bucket: 'damage', reason: 'not_ours', amount: 15,
                note: 'not our damage (test)', evidence_document_ids: [await mkDoc(cs.t)], idempotencyKey: key };
    CL2 = await openClaim('acc', p);
    const replay = await openClaim('acc', p);
    return (r.every(x => /^MRS_NOT_FOUND/.test(x)) && bad[0] === 'MRS_INVALID reason' && bad[1] === 'MRS_INVALID evidence_document_ids'
      && replay.id === CL2.id && CL2.evidence_document_ids.length === 1) || J({ r, bad });
  });
  await check('the staff statement «أُرسلت للوكيل» and the agent\'s answer are recorded (nothing is sent)', async () => {
    const x = await rpc('acc', `SELECT public.record_claim_progress($1, $2) r`, [CL1.id, { sent_at: new Date(Date.now() - 3600000).toISOString() }]);
    const y = await rpc('acc', `SELECT public.record_claim_progress($1, $2) r`, [CL1.id, { agent_answer: 'under study (test)' }]);
    const e = await code(() => rpc('acc', `SELECT public.record_claim_progress($1, '{}') r`, [CL1.id]));
    return (x.sent_at && y.agent_answer === 'under study (test)' && y.answered_at && y.status === 'under_review' && e === 'MRS_REQUIRED sent_at') || J({ x, y, e });
  });
  await check('«تحمّلها المكتب» needs a finance APPROVER and four eyes: the accountant → forbidden; an approver who opened it → self_approval; another approver with a note → ok', async () => {
    const a = await code(() => decide('acc', CL1.id, { status: 'borne_by_office', note: 'x' }));
    const mine = await openClaim('mgr', { container_id: CL2.container_id, supplier_invoice_id: CL2.supplier_invoice_id, bucket: 'damage', reason: 'other', amount: 3, note: 'test' });
    const s = await code(() => decide('mgr', mine.id, { status: 'borne_by_office', note: 'x' }));
    const nn = await code(() => decide('mgr', CL1.id, { status: 'borne_by_office' }));
    const ok = await decide('mgr', CL1.id, { status: 'borne_by_office', note: 'agent refused, office pays (test)' });
    const adm = await decide('admin', mine.id, { status: 'rejected', note: 'opened by mistake (test)' });
    return (a === 'MRS_FORBIDDEN role' && s === 'MRS_FORBIDDEN self_approval' && nn === 'MRS_NOTE_REQUIRED note' && ok.status === 'borne_by_office'
      && ok.decided_by_name && adm.status === 'rejected') || J({ a, s, nn, ok: ok.status });
  });
  await check('a decided claim never changes (RPC → claim_decided; a direct owner update → MRS_IMMUTABLE)', async () => {
    const a = await code(() => decide('admin', CL1.id, { status: 'recovered', note: 'x' }));
    const b = await code(() => rpc('acc', `SELECT public.record_claim_progress($1, $2) r`, [CL1.id, { agent_answer: 'x' }]));
    const c = await code(() => q(`UPDATE public.container_claims SET note = 'changed' WHERE id = $1`, [CL1.id]));
    return (a === 'MRS_BAD_TRANSITION claim_decided' && b === 'MRS_BAD_TRANSITION claim_decided' && c === 'MRS_IMMUTABLE claim_decided') || J({ a, b, c });
  });
  await check('the list keeps «قيد المراجعة» and «تحمّلها المكتب» apart (per status, per currency); a new claim on the same check opens again', async () => {
    const r = await rpc('acc', `SELECT public.list_container_claims($1, '{}') r`, [A]);
    const u = await rpc('acc', `SELECT public.list_container_claims($1, $2) r`, [A, { status: 'under_review' }]);
    const again = await openClaim('acc', { check_id: OVER.k.id, reason: 'wrong_rate', amount: 1, note: 'second wrong deduction (test)' });
    return (num(r.totals.borne_by_office.SAR) === 20 && num(r.totals.under_review.SAR) === 15 && num(r.totals.rejected.SAR) === 3
      && u.items.every(i => i.status === 'under_review') && u.total === 1 && again.status === 'under_review') || J(r.totals);
  });
  await check('list: ops → forbidden finance; a DMM accountant sees none of the JED claims', async () => {
    const o = await code(() => rpc('jed', `SELECT public.list_container_claims($1, '{}') r`, [A]));
    const d = await rpc('dmmacc', `SELECT public.list_container_claims($1, '{}') r`, [A]);
    return (o === 'MRS_FORBIDDEN finance' && d.items.length === 0 && J(d.totals.under_review) === '{}') || J({ o, d });
  });
}

/* ================================================================== 7. buckets */
async function secBuckets() {
  section('7. the buckets of one container (never merged)');
  const cs = await caseCtr();
  await q(`INSERT INTO public.demurrage_cases (org_id, transaction_id, container_id, kind, estimated_amount, currency) VALUES ($1, $2, $3, 'storage', 40, 'SAR'), ($1, $2, $3, 'detention', 70, 'SAR')`,
    [A, cs.t.id, cs.c]);
  const doc = await mkDoc(cs.t);
  await q(`INSERT INTO public.cost_adjustments (org_id, kind, transaction_id, container_id, amount, currency, document_id, reason) VALUES ($1, 'repair', $2, $3, 12, 'SAR', $4, 'dent (test)')`,
    [A, cs.t.id, cs.c, doc]);
  await q(`INSERT INTO public.container_return_changes (org_id, transaction_id, container_id, to_location, reason, extra_trip_ref) VALUES ($1, $2, $3, 'test yard', 'other', 'TRIP-TEST-1')`,
    [A, cs.t.id, cs.c]);
  const inv = await mkInvoice({ supplier: SUP, srcTx: cs.t, lines: [{ net: 9 }, { net: 80 }] });
  await link('acc', inv.lines[0], { container_id: cs.c, bucket: 'temp_yard' });
  await link('acc', inv.lines[1], { container_id: cs.c, bucket: 'line_detention' });
  await check('each record lands in its own bucket; each bucket totals only its own items; billed lines apart from the office records', async () => {
    const r = await rpc('acc', `SELECT public.container_costs($1) r`, [cs.c]);
    const by = Object.fromEntries(r.buckets.map(b => [b.bucket, b]));
    return (r.buckets.length === 6 && num(by.port_storage.totals.SAR) === 40 && num(by.line_detention.totals.SAR) === 70 && num(by.line_detention.billed.SAR) === 80
      && num(by.damage.totals.SAR) === 12 && by.extra_trip.items.some(i => i.ref === 'TRIP-TEST-1') && num(by.temp_yard.billed.SAR) === 9
      && J(by.paid_extension.totals) === '{}' && by.port_storage.items.length === 1) || J(r.buckets.map(b => [b.bucket, b.totals, b.billed]));
  });
  await check('a paid extension shared by two containers: each shows its equal share (150.00 of 300.00), never the whole amount twice', async () => {
    const t = await mkTx({ agent: AG, n: 2 });
    const [c1, c2] = t.ctrs.map(x => x.id);
    const exc = (await one(`INSERT INTO public.operational_exceptions (org_id, transaction_id, kind, reason, status) VALUES ($1, $2, 'detention_extension', 'test', 'in_progress') RETURNING id`, [A, t.id])).id;
    const rq = (await one(`INSERT INTO public.return_extension_requests (org_id, transaction_id, container_ids, current_deadline, requested_days, requested_until, subject, body,
                            exception_id, status, sent_at, sent_by, decided_until, decided_at, decided_by)
                         VALUES ($1, $2, ARRAY[$3, $4]::uuid[], '2026-11-01', 7, '2026-11-08', 'test', 'test', $5, 'approved', '2026-10-31T06:00:00Z', $6, '2026-11-08', '2026-10-31T16:00:00Z', $6)
                         RETURNING id`, [A, t.id, c1, c2, exc, U.jed])).id;
    await q(`INSERT INTO public.return_extension_terms (org_id, transaction_id, request_id, extension_type) VALUES ($1, $2, $3, 'paid')`, [A, t.id, rq]);
    await q(`INSERT INTO public.return_extension_charges (org_id, transaction_id, request_id, amount, currency) VALUES ($1, $2, $3, 300, 'SAR')`, [A, t.id, rq]);
    const r = await rpc('acc', `SELECT public.container_costs($1) r`, [c1]);
    const px = r.buckets.find(b => b.bucket === 'paid_extension');
    return (px.items.length === 1 && num(px.items[0].amount) === 150 && px.items[0].shared === true && num(px.items[0].shared_total) === 300
      && num(px.totals.SAR) === 150) || J(px);
  });
  await check('container_costs: ops → forbidden finance; another org → not found', async () => {
    const a = await code(() => rpc('jed', `SELECT public.container_costs($1) r`, [cs.c]));
    const b = await code(() => rpc('staffB', `SELECT public.container_costs($1) r`, [cs.c]));
    return (a === 'MRS_FORBIDDEN finance' && b === 'MRS_NOT_FOUND container') || J({ a, b });
  });
}

/* ================================================================== 8. management numbers */
async function secMetrics() {
  section('8. the management numbers');
  const m0 = await rpc('jed', `SELECT public.creg_metrics($1, '{}') r`, [A]);
  // two open empties out of the port: one with place + deadline, one without; a SOC one (left out)
  const t = await mkTx({ agent: AG, n: 3 });
  await q(`UPDATE public.containers SET return_location = 'test yard', return_deadline = current_date + 3 WHERE id = $1`, [t.ctrs[0].id]);
  await q(`INSERT INTO public.container_return_ops (org_id, transaction_id, container_id, shipper_owned, soc_note) VALUES ($1, $2, $3, true, 'SOC test')`, [A, t.id, t.ctrs[2].id]);
  await check('daily: open empties +2 (SOC left out), unknown place +1, unknown deadline +1', async () => {
    const m1 = await rpc('jed', `SELECT public.creg_metrics($1, '{}') r`, [A]);
    const d = k => m1.daily[k] - m0.daily[k];
    return (d('open_empties') === 2 && d('unknown_place') === 1 && d('unknown_deadline') === 1) || J({ m0: m0.daily, m1: m1.daily });
  });
  await check('weekly: the agent response time (extension sent → decided 10 h; message → answer 4 h), median per agent', async () => {
    const c = t.ctrs[1].id;
    const exc = (await one(`INSERT INTO public.operational_exceptions (org_id, transaction_id, kind, reason, status) VALUES ($1, $2, 'detention_extension', 'test', 'in_progress') RETURNING id`, [A, t.id])).id;
    await q(`INSERT INTO public.return_extension_requests (org_id, transaction_id, agent_party_id, container_ids, current_deadline, requested_days, requested_until, subject, body,
               exception_id, status, sent_at, sent_by, decided_until, decided_at, decided_by)
             VALUES ($1, $2, $3, ARRAY[$4]::uuid[], '2026-06-30', 3, '2026-07-03', 't', 't', $5, 'approved', '2026-06-29T05:00:00Z', $6, '2026-07-03', '2026-06-29T15:00:00Z', $6)`,
      [A, t.id, AG, c, exc, U.jed]);
    await q(`INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, template_code, occurred_at) VALUES ($1, $2, $3, 'message_sent', 'agent_billing', '2026-06-28T05:00:00Z')`, [A, t.id, c]);
    await q(`INSERT INTO public.container_followups (org_id, transaction_id, container_id, kind, note, occurred_at) VALUES ($1, $2, $3, 'agent_answer', 'ok', '2026-06-28T09:00:00Z')`, [A, t.id, c]);
    const m = (await rpc('jed', `SELECT public.creg_metrics($1, $2) r`, [A, { week_end: '2026-06-30' }])).weekly;
    const ag = m.by_agent.find(x => x.agent_party_id === AG);
    return (m.from === '2026-06-24' && m.extension.n === 1 && num(m.extension.median_hours) === 10 && m.messages.n === 1 && num(m.messages.median_hours) === 4
      && ag && ag.n === 2 && num(ag.median_hours) === 7) || J(m);
  });
  await check('monthly: the money parts only for finance readers (ops → null); borne per returned container = borne ÷ returned', async () => {
    const r = await mkTx({ agent: AG, n: 2 });
    for (const c of r.ctrs) await returned(r, c.id, new Date().toISOString());
    const o = (await rpc('jed', `SELECT public.creg_metrics($1, '{}') r`, [A])).monthly;
    const f = (await rpc('acc', `SELECT public.creg_metrics($1, '{}') r`, [A])).monthly;
    const sar = (f.borne || []).find(x => x.currency === 'SAR');
    const ur = (f.under_review || []).find(x => x.currency === 'SAR');
    return (o.borne === null && o.under_review === null && o.fin === false && f.fin === true && sar && num(sar.amount) === 20
      && f.returned_containers_fin > 0 && num(sar.per_container) === Math.round(2000 / f.returned_containers_fin) / 100 && ur && num(ur.amount) >= 15) || J({ o, f });
  });
  await check('branch scope + gates: the portal / another org / anon refused; a bad month refused', async () => {
    const p = await code(() => rpc('portal', `SELECT public.creg_metrics($1, '{}') r`, [A]));
    const b = await code(() => rpc('staffB', `SELECT public.creg_metrics($1, '{}') r`, [A]));
    const a = await code(() => as('anon', `SELECT public.creg_metrics($1, '{}') r`, [A]));
    const m = await code(() => rpc('jed', `SELECT public.creg_metrics($1, $2) r`, [A, { month: '2026-13' }]));
    const d = await rpc('dmmacc', `SELECT public.creg_metrics($1, '{}') r`, [A]);
    return (/^MRS_FORBIDDEN/.test(p) && /^MRS_FORBIDDEN/.test(b) && a === 'perm' && m === 'MRS_INVALID month' && d.daily.open_empties < (await rpc('acc', `SELECT public.creg_metrics($1, '{}') r`, [A])).daily.open_empties) || J({ p, b, a, m });
  });
}

/* ================================================================== 9. RLS, privileges, side effects */
const TABLES = ['line_charge_tiers', 'container_charge_checks', 'container_claims'];
async function secSide(snap) {
  section('9. RLS, privileges, conversion, side effects');
  await check('RLS: finance readers read; ops staff / the portal / another org read nothing; anon has no grant; nobody writes directly', async () => {
    const bad = [];
    for (const tb of TABLES) {
      const own = (await as('acc', `SELECT count(*)::int n FROM public.${tb}`))[0].n;
      for (const w of ['jed', 'portal', 'staffB']) {
        const n = (await as(w, `SELECT count(*)::int n FROM public.${tb}`))[0].n;
        if (n) bad.push({ tb, w, n });
      }
      if (tb !== 'line_charge_tiers') {
        const n = (await as('dmmacc', `SELECT count(*)::int n FROM public.${tb} x WHERE (SELECT branch_id FROM public.transactions t WHERE t.id = x.transaction_id) = $1`, [JED]))[0].n;
        if (n) bad.push({ tb, w: 'dmmacc', n });
      }
      const ins = await code(() => as('acc', `INSERT INTO public.${tb} (org_id) VALUES ($1)`, [A]));
      const upd = await code(() => as('admin', `UPDATE public.${tb} SET org_id = org_id`));
      const an = await code(() => as('anon', `SELECT 1 FROM public.${tb}`));
      if (!own || ins !== 'perm' || upd !== 'perm' || an !== 'perm') bad.push({ tb, own, ins, upd, an });
    }
    const rls = await q(`SELECT relname FROM pg_class WHERE relname = ANY ($1) AND relrowsecurity`, [TABLES]);
    const aud = await q(`SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE t.tgname = 'trg_audit' AND c.relname = ANY ($1)`, [TABLES]);
    return (bad.length === 0 && rls.length === 3 && aud.length === 3) || J(bad);
  });
  await check('audit_log holds the writes (tiers, checks, claims)', async () => {
    const r = await q(`SELECT table_name, count(*)::int n FROM public.audit_log WHERE table_name = ANY ($1) GROUP BY 1 ORDER BY 1`, [TABLES]);
    return (r.length === 3 && r.every(x => x.n > 0)) || J(r);
  });
  await check('finance timeline events carry no amount and are never client-visible', async () => {
    const r = await one(`SELECT count(*)::int n, count(*) FILTER (WHERE visible_to_client OR payload::text ~ '"amount"')::int bad FROM public.transaction_events
                          WHERE event_type = 'finance' AND payload ->> 'entity' IN ('container_claim','supplier_invoice') AND payload ->> 'op' IN ('claim_open','claim_decide','charge_check')`);
    return (r.n > 0 && r.bad === 0) || J(r);
  });
  await check('privileges: the app.cc_* helpers of this file are not callable by API roles', async () => {
    const r = await q(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND p.proname LIKE 'cc\\_%'
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'))`);
    return r.length === 0 || J(r);
  });
  await check('conversion: the three tables are in app.convert_delete_tables (claims before checks), not in the keep list; no duplicates', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t, k = (await one(`SELECT app.convert_keep_tables() t`)).t;
    const three = TABLES.map(x => 'public.' + x);
    return (three.every(x => t.includes(x) && !k.includes(x)) && new Set(t).size === t.length
      && t.indexOf('public.container_claims') < t.indexOf('public.container_charge_checks')
      && t.indexOf('public.container_charge_checks') < t.indexOf('public.supplier_invoices')) || J(t.length);
  });
  await check('nothing was sent, no stage moved, no Daftra / billing row; the transactions kept their stage', async () => {
    const now = await counts();
    return J(now) === J(snap) || J({ snap, now });
  });
  const supa = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: the wrappers call the RPCs', () => {
    const fns = { listLineChargeTiers: 'list_line_charge_tiers', saveLineChargeTier: 'save_line_charge_tier', setLineChargeTierActive: 'set_line_charge_tier_active',
      linkInvoiceLineContainer: 'link_invoice_line_container', setChargeLinkActive: 'set_charge_link_active', invoiceChargeCheck: 'invoice_charge_check',
      checkLineChargeInvoice: 'check_line_charge_invoice', containerCosts: 'container_costs', openContainerClaim: 'open_container_claim',
      recordClaimProgress: 'record_claim_progress', decideContainerClaim: 'decide_container_claim', listContainerClaims: 'list_container_claims',
      cregMetrics: 'creg_metrics' };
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
  for (const s of [secTiers, secMath, secCheck, secClaims, secBuckets, secMetrics]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  try { await secSide(snap); } catch (e) { fail('section secSide aborted', errText(e)); }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
