#!/usr/bin/env node
/*
  Marsa — «كشف حركة النقل», the transport movement statement built from the appointment cards (new transaction flow,
  phase 6, spec §ج2): migration 20261219000100_tx_transport.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).

  Covers: file conventions + all_migrations.sql; an existing database (appointments + cards) + re-run on itself; the rows
  (columns, card vs manual, driver / truck / phone from the directory or the card, port from the card or the transaction,
  number normalisation, order, period today / week / month / from-to, default month); the transaction found from the
  numbers (declaration → B/L → container, shared B/L, reused container, conflict, no match, no numbers, linked differs,
  number mismatches vs the shown transaction); archive cards (included, flagged, filter); the staff pick (transport
  writers only, audited, cleared, cancelled transaction / appointment, another branch / org, too long reason, no direct
  write); branch scope, org isolation, client portal, anon; filters + validation; transport_sheet_find_tx; the card port
  in the reading / review validators; log_report_export 'transport_sheet'; labels; privileges; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-transport-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261219000100_tx_transport.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-transport-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org "blue-sea"
const B = '77500000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const CLIENT_A2 = '77500000-0000-4000-8000-000000000102';     // a second client of A
const BR_B = '77500000-0000-4000-8000-0000000000b1';
const CL_B = '77500000-0000-4000-8000-0000000000b3';
const U = {
  admin: '775f0000-0000-4000-8000-000000000001',   // admin of A (org-wide)
  jed: '775f0000-0000-4000-8000-000000000002',     // clearance_staff of A, JED (transport writer)
  trJ: '775f0000-0000-4000-8000-000000000003',     // transport_staff of A, JED (transport writer)
  acc: '775f0000-0000-4000-8000-000000000004',     // accountant of A (org-wide): staff, not a transport writer
  dmm: '775f0000-0000-4000-8000-000000000005',     // clearance_staff of A, DMM only
  portal: '775f0000-0000-4000-8000-000000000006',  // client user of CLIENT_A
  staffB: '775f0000-0000-4000-8000-000000000007',  // admin of B
  none: '775f0000-0000-4000-8000-000000000008'     // signed in, no membership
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
const sheet = (who, f, org) => rpc(who, `SELECT public.transport_sheet($1, $2) r`, [org || A, f || {}]);
const pick = (who, appt, tx, reason) => rpc(who, `SELECT public.transport_sheet_pick($1, $2, $3) r`, [appt, tx || null, reason === undefined ? null : reason]);
const findTx = (who, qq, org) => rpc(who, `SELECT public.transport_sheet_find_tx($1, $2) r`, [org || A, qq]);
const today = () => new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);    // Riyadh calendar day
const NOV = { date_from: '2026-11-01', date_to: '2026-11-30' };
const rowOf = (res, appt) => res.rows.find(x => x.appointment_id === appt);

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@tts.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.jed}','jed'),('${U.trJ}','trj'),('${U.acc}','acc'),('${U.dmm}','dmm'),('${U.portal}','portal'),
      ('${U.staffB}','staffb'),('${U.none}','none')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@tts.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'tts-org-b', 'مؤسسة ب', 'TTS org B', 'TTB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone) VALUES
    ('${CL_B}', '${B}', 'business', 'عميل ب', 'Client B Co', '0509990001'),
    ('${CLIENT_A2}', '${A}', 'business', 'مؤسسة الإخاء التجارية', 'Ikhaa Trading', '0509990002');
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.trJ}', '${A}', '${JED}', 'transport_staff'),
    ('${U.acc}', '${A}', NULL, 'accountant'), ('${U.dmm}', '${A}', '${DMM}', 'clearance_staff'), ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CLIENT_A}', '${U.portal}', 'owner');
`;
let ctrSeq = 0;
// ISO 6346 check digit (the container trigger may verify it)
function isoCtr(prefix, serial6) {
  const map = {}; let v = 10;
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { if (v % 11 === 0) v++; map[ch] = v++; }
  const s = prefix + serial6;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (/[A-Z]/.test(s[i]) ? map[s[i]] : Number(s[i])) * Math.pow(2, i);
  return s + String((sum % 11) % 10);
}
const ctrNo = () => isoCtr('TSTU', String(300000 + (++ctrSeq)).slice(-6));
let blSeq = 0, declSeq = 0;
const declNo = () => String(7000000 + (++declSeq));
async function mkTx(o) {
  const x = Object.assign({ org: A, branch: JED, client: CLIENT_A, containers: 1, mode: 'sea', port: 'SAJED' }, o || {});
  const bl = x.bl === undefined ? 'TESTBLTTS' + (++blSeq) : x.bl;
  const tx = (await q(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, container_count, bl_number, house_bl_number, declaration_no, port_code)
                       VALUES ($1, $2, $3, 'import', $4, $5, $6, $7, $8, $9) RETURNING id, ref`,
    [x.org, x.branch, x.client, x.mode, x.containers, bl, x.house || null, x.decl || null, x.port]))[0];
  const ctrs = x.ctrs ? x.ctrs.slice() : [];
  if (!x.ctrs) for (let i = 0; i < x.containers; i++) ctrs.push(ctrNo());
  for (const c of ctrs) await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3)`, [x.org, tx.id, c]);
  if (x.archive) await q(`UPDATE public.transactions SET is_archive = true WHERE id = $1`, [tx.id]);
  return { id: tx.id, ref: tx.ref, org: x.org, branch: x.branch, bl, ctrs, decl: x.decl || null };
}
// a cancelled transaction (owner SQL: closed + cancelled with a reason)
async function cancelTx(t) {
  await q(`UPDATE public.transactions SET operational_status = 'closed', cancelled_at = now(), cancel_reason = 'اختبار' WHERE id = $1`, [t.id]);
}
async function mkDriver(org, name, phone) {
  return (await one(`INSERT INTO public.drivers (org_id, full_name, phone) VALUES ($1, $2, $3) RETURNING id`, [org || A, name, phone])).id;
}
async function mkTruck(org, plate) {
  return (await one(`INSERT INTO public.trucks (org_id, plate_no) VALUES ($1, $2) RETURNING id`, [org || A, plate])).id;
}
let shaSeq = 0;
const sha = () => crypto.createHash('sha256').update('tts-card-' + (++shaSeq)).digest('hex');
// an appointment on a transaction (+ optionally the approved card that wrote it). card = { appointment: {...}, review: {...} }
async function mkAppt(tx, o) {
  o = o || {};
  const ctr = o.ctrIndex === null ? null : (await one(`SELECT id FROM public.containers WHERE transaction_id = $1 AND container_no = $2`, [tx.id, tx.ctrs[o.ctrIndex || 0]]) || {}).id || null;
  const at = o.at || '2026-11-10T09:00:00+03:00';
  const a = (await one(`INSERT INTO public.port_appointments (org_id, transaction_id, container_id, appointment_at, appointment_no, status, status_reason, driver_id, truck_id, created_by)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [tx.org, tx.id, ctr, at, o.no || null, o.status || 'confirmed', ['missed', 'cancelled', 'rescheduled'].includes(o.status) ? 'اختبار' : null,
     o.driver || null, o.truck || null, U.jed])).id;
  let cardId = null;
  if (o.card) {
    const d = (await one(`INSERT INTO public.appointment_drafts (org_id, transaction_id, status, created_by, closed_at, closed_by) VALUES ($1, $2, 'approved', $3, now(), $3) RETURNING id`,
      [tx.org, tx.id, U.jed])).id;
    cardId = (await one(`INSERT INTO public.appointment_draft_cards (org_id, batch_id, seq, file_name, file_size, media_type, source_sha256, origin_transaction_id,
                           reading, review, status, appointment_id, approved_by, approved_at, created_by)
                         VALUES ($1, $2, 1, 'card.jpg', 1000, 'image/jpeg', $3, $4, $5, $6, 'approved', $7, $8, now(), $8) RETURNING id`,
      [tx.org, d, sha(), tx.id, { appointment: o.card.appointment || {} }, o.card.review || {}, a, U.jed])).id;
  }
  return { id: a, cardId };
}
// a card reading with the given numbers in the exit section
const cardOf = (x) => ({ appointment: Object.assign({ truck_plate: x.plate || null, driver_name: x.driver || null, driver_phone: x.phone || null,
  container_no: x.ctr || null, port: x.port || null, exit: { declaration_number: x.decl || null, bl_number: x.bl || null, container_number: x.ctr2 || null } }, x.extra || {}),
  review: x.review || {} });

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on 20261218000100, schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, SECURITY DEFINER on the public RPCs', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261218000100'/.test(s) && /VALUES \('20261219000100', 'tx_transport'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned && fns >= 12
      && pub.length === 3 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('re-created functions name their source and mark the changed lines «TTS»; English comments only; no CHECK list of reasons', () => {
    const blocks = s.split('-- from ').slice(1);
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l));
    return (blocks.length === 3 && blocks.every(b => /^20\d{12}_\w+\.sql \(latest\)/.test(b) && /TTS/.test(b)) && comments.length === 0
      && !/CHECK \(\w+ IN \('no_match'/.test(s)) || J({ n: blocks.length, heads: blocks.map(b => b.slice(0, 50)), comments: comments.slice(0, 3) });
  });
  await check('the re-created bodies are their sources plus the «TTS» lines only', () => {
    const src = (f, name) => {
      const t = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      const i = t.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
      const end = t.indexOf('\n$$;', i) >= 0 && (t.indexOf('\nEND $$;', i) < 0 || t.indexOf('\n$$;', i) < t.indexOf('\nEND $$;', i)) ? t.indexOf('\n$$;', i) : t.indexOf('\nEND $$;', i);
      return t.slice(i, end).split('\n');
    };
    const bad = [];
    for (const [f, name] of [['20261121000100_legacy_appt.sql', 'app.extraction_appt_detail_ok'], ['20261121000100_legacy_appt.sql', 'app.appt_review_check'],
      ['20261218000100_tx_fee_invoices.sql', 'app.rpt_export_keys']]) {
      const a = src(f, name), b = src(MIG, name);
      const strip = l => l.replace(/\s+--\s*(TTS|FEE|RPT)\s*$/, '').trimEnd();
      const extra = b.filter(l => !a.map(strip).includes(strip(l)));
      const lost = a.map(strip).filter(l => !b.map(strip).includes(l));
      if (!extra.every(l => /-- TTS/.test(l)) || lost.length > 2) bad.push({ name, extra, lost });
    }
    return bad.length === 0 || J(bad);
  });
  const LATER_PHASES = ['20261220000100_tx_archive_entry.sql', '20261221000100_tx_inbox_intake.sql', '20261222000100_tx_email_intake.sql', '20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nxt = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nxt < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nxt);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && all.slice(0, 34000).includes('Then supabase/migrations/' + MIG)) || 'all';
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
  const cols = (await q(`SELECT table_name || '.' || column_name x FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar || ':' || client_visible x FROM public.status_labels ORDER BY 1`)).map(x => x.x);
  const appts = await q(`SELECT id, sheet_tx_id, updated_at FROM public.port_appointments ORDER BY id`);
  return { fns, idx, con, cols, labels, appts };
}
async function secExisting() {
  section('2. an existing database (appointments + cards); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const t = await mkTx();
    const ap = await mkAppt(t, { card: cardOf({ ctr: t.ctrs[0], bl: t.bl }) });
    // before the migration the review refused a port key
    const before = await code(() => q(`SELECT app.appt_review_check('{"port":"x"}'::jsonb)`));
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('an existing appointment keeps its row (no pick) and is in the statement; the review now takes port', async () => {
      const a = await one(`SELECT sheet_tx_id, sheet_pick_at FROM public.port_appointments WHERE id = $1`, [ap.id]);
      const r = await sheet('admin', NOV);
      const row = rowOf(r, ap.id);
      const after = await code(() => q(`SELECT app.appt_review_check('{"port":"x"}'::jsonb)`));
      return (a.sheet_tx_id === null && a.sheet_pick_at === null && row && row.match === 'ok' && row.transaction_id === t.id
        && before === 'MRS_INVALID review.port' && after === 'ok') || J({ a, row, before, after });
    });
    const c1 = await catalog();
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    const c2 = await catalog();
    await check('re-run on itself: identical catalog (functions + privileges, indexes, constraints, columns, labels, rows)', () => {
      const diff = Object.keys(c1).filter(k => J(c1[k]) !== J(c2[k]));
      return diff.length === 0 || 'differs: ' + diff.join(', ');
    });
  });
  await d.close();
}

/* ================================================================== 3. the rows */
let T1, T2, T3, AP;
async function secRows() {
  section('3. the rows: columns, card vs manual, driver / truck / port, order, periods');
  const drv = await mkDriver(A, 'سالم الحربي', '0551234567');
  const trk = await mkTruck(A, '1234ABC');
  T1 = await mkTx({ decl: declNo(), port: 'SAJED', containers: 2 });
  AP = {};
  // a card with numbers matching T1 (container written with a space, BL lower case, Arabic-Indic digits in the phone)
  AP.card = await mkAppt(T1, { at: '2026-11-12T08:30:00+03:00', driver: drv, truck: trk,
    card: cardOf({ ctr: T1.ctrs[0].slice(0, 4) + ' ' + T1.ctrs[0].slice(4), bl: T1.bl.toLowerCase(), decl: T1.decl, port: 'ميناء جدة — محطة البحر الأحمر' }) });
  // a card without a directory driver / truck: the card's values are shown; no port on the card → the transaction's port
  AP.cardOnly = await mkAppt(T1, { ctrIndex: 1, at: '2026-11-11T07:00:00+03:00',
    card: cardOf({ ctr2: T1.ctrs[1], bl: T1.bl, plate: '5678 XYZ', driver: 'ماجد', phone: '٠٥٠١١١٢٢٣٣' }) });
  // a manual appointment (no card)
  AP.manual = await mkAppt(T1, { at: '2026-11-13T10:00:00+03:00' });
  await check('every column of the spec, in a row: date (+ Riyadh day), truck, driver, phone, declaration, container, B/L, port, client + transaction', async () => {
    const r = await sheet('jed', NOV);
    const x = rowOf(r, AP.card.id);
    return (x && x.appointment_day === '2026-11-12' && x.truck_plate === '1234ABC' && x.driver_name === 'سالم الحربي' && x.driver_phone === '0551234567'
      && x.declaration_no === T1.decl && x.container_no === T1.ctrs[0] && x.bl_number === T1.bl && x.port_name === 'ميناء جدة — محطة البحر الأحمر'
      && x.port_source === 'card' && x.port_code === null && x.client_name && x.client_id === CLIENT_A && x.tx_ref === T1.ref && x.transaction_id === T1.id
      && x.source === 'card' && x.card_id === AP.card.cardId && x.match === 'ok' && x.tone === 'none' && J(x.reasons) === '[]'
      && x.can_pick === true && x.pick === null && x.is_archive === false) || J(x);
  });
  await check('card values when the appointment has no directory driver / truck (phone digits 0-9); container from the exit section; port = the transaction\'s customs port', async () => {
    const x = rowOf(await sheet('jed', NOV), AP.cardOnly.id);
    return (x.truck_plate === '5678 XYZ' && x.driver_name === 'ماجد' && x.driver_phone === '0501112233' && x.container_no === T1.ctrs[1]
      && x.port_source === 'transaction' && x.port_code === 'SAJED' && x.port_name === 'ميناء جدة الإسلامي' && x.match === 'ok'
      && x.declaration_no === T1.decl && x.card.declaration_no === null) || J(x);
  });
  await check('a manual appointment: source manual, its own container, the transaction\'s numbers shown, matched', async () => {
    const x = rowOf(await sheet('jed', NOV), AP.manual.id);
    return (x.source === 'manual' && x.card_id === null && x.container_no === T1.ctrs[0] && x.card.container_no === null && x.bl_number === T1.bl
      && x.declaration_no === T1.decl && x.match === 'ok' && J(x.tx_numbers.containers) === J(T1.ctrs.slice().sort())) || J(x);
  });
  await check('order: newest first by default, oldest first with sort appointment_asc; totals count cards / manual', async () => {
    const r = await sheet('jed', Object.assign({ transaction_id: T1.id }, NOV));
    const r2 = await sheet('jed', Object.assign({ transaction_id: T1.id, sort: 'appointment_asc' }, NOV));
    const ids = r.rows.map(x => x.appointment_id), ids2 = r2.rows.map(x => x.appointment_id);
    return (J(ids) === J([AP.manual.id, AP.card.id, AP.cardOnly.id]) && J(ids2) === J(ids.slice().reverse()) && r.total === 3
      && r.totals.cards === 2 && r.totals.manual === 1 && r.totals.ok === 3 && r.date_from === '2026-11-01' && r.date_to === '2026-11-30') || J({ ids, ids2, t: r.totals });
  });
  await check('period: today / week / month around an appointment of today (Riyadh); default = this month; all = no bounds', async () => {
    const t = await mkTx();
    const ap = await mkAppt(t, { at: today() + 'T00:30:00+03:00' });
    const old = await mkAppt(t, { at: '2025-01-05T10:00:00+03:00' });
    const has = (r, id) => r.rows.some(x => x.appointment_id === id);
    const td = await sheet('jed', { period: 'today' }), wk = await sheet('jed', { period: 'week' }), mo = await sheet('jed', { period: 'month' });
    const def = await sheet('jed', {}), all = await sheet('jed', { period: 'all', transaction_id: t.id });
    return (has(td, ap.id) && has(wk, ap.id) && has(mo, ap.id) && has(def, ap.id) && !has(mo, old.id) && has(all, old.id)
      && td.date_from === today() && td.date_to === today() && def.date_from === today().slice(0, 8) + '01' && all.date_from === null) || J({ td: td.total, def: def.date_from });
  });
  await check('periods are whole calendar spans: week Sunday → Saturday, month 1st → last day (an appointment booked ahead this week / month is in)', async () => {
    const td = today(), d = new Date(td + 'T12:00:00Z'), dow = d.getUTCDay();
    const add = (n) => new Date(d.getTime() + n * 86400000).toISOString().slice(0, 10);
    const wkFrom = add(-dow), wkTo = add(6 - dow);
    const moFrom = td.slice(0, 8) + '01', moTo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const t = await mkTx();
    const late = await mkAppt(t, { at: moTo + 'T22:00:00+03:00' });
    const wk = await sheet('jed', { period: 'week' }), mo = await sheet('jed', { period: 'month' }), def = await sheet('jed', {});
    return (wk.date_from === wkFrom && wk.date_to === wkTo && mo.date_from === moFrom && mo.date_to === moTo && def.date_to === moTo
      && mo.rows.some(x => x.appointment_id === late.id) && (moTo > wkTo || wk.rows.some(x => x.appointment_id === late.id)))
      || J({ wk: [wk.date_from, wk.date_to], mo: [mo.date_from, mo.date_to], want: [wkFrom, wkTo, moFrom, moTo] });
  });
  await check('from-to is inclusive of both Riyadh days (an appointment at 23:30 Riyadh on the last day is in; 00:10 the next day is out)', async () => {
    const t = await mkTx();
    const inA = await mkAppt(t, { at: '2026-10-31T23:30:00+03:00' });
    const outA = await mkAppt(t, { at: '2026-11-01T00:10:00+03:00' });
    const r = await sheet('jed', { date_from: '2026-10-31', date_to: '2026-10-31', transaction_id: t.id });
    return (r.rows.length === 1 && r.rows[0].appointment_id === inA.id && r.rows[0].appointment_day === '2026-10-31' && !!outA.id) || J(r.rows);
  });
  await check('rescheduled appointments never appear; cancelled ones only with include_cancelled (and cannot be picked)', async () => {
    const t = await mkTx();
    const c = await mkAppt(t, { status: 'cancelled' });
    const rs = await mkAppt(t, { status: 'rescheduled', at: '2026-11-09T09:00:00+03:00' });
    const a = await sheet('jed', Object.assign({ transaction_id: t.id }, NOV));
    const b = await sheet('jed', Object.assign({ transaction_id: t.id, include_cancelled: true }, NOV));
    const x = rowOf(b, c.id);
    return (a.total === 0 && b.total === 1 && x.appointment_status === 'cancelled' && x.can_pick === false && !rowOf(b, rs.id)) || J({ a: a.total, b: b.rows });
  });
}

/* ================================================================== 4. the transaction from the numbers */
async function secResolve() {
  section('4. the client from the card numbers: declaration → B/L → container');
  await check('the declaration points to another transaction and the card container is on both (reused) → shown = that transaction, yellow linked_differs', async () => {
    const c = ctrNo();
    const t1 = await mkTx({ decl: declNo(), ctrs: [c] }), t2 = await mkTx({ decl: declNo(), client: CLIENT_A2, ctrs: [c] });
    const ap = await mkAppt(t1, { card: cardOf({ decl: t2.decl, ctr: c }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t2.id && x.resolved_transaction_id === t2.id && x.linked_transaction_id === t1.id && x.linked_tx_ref === t1.ref
      && x.client_id === CLIENT_A2 && x.client_name === 'مؤسسة الإخاء التجارية' && x.match === 'review' && x.tone === 'yellow'
      && J(x.reasons) === J(['linked_differs']) && x.candidates[0].transaction_id === t2.id && J(x.candidates[0].by) === J(['declaration', 'container'])
      && x.candidates.some(c2 => c2.transaction_id === t1.id && c2.linked && J(c2.by) === J(['container']))) || J(x);
  });
  await check('the declaration of another transaction while the container is the card\'s own transaction → conflict (yellow), shown = the card\'s transaction', async () => {
    const t1 = await mkTx({ decl: declNo() }), t2 = await mkTx({ decl: declNo(), client: CLIENT_A2 });
    const ap = await mkAppt(t1, { card: cardOf({ decl: t2.decl }) });       // no container read: the approved appointment's container
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t1.id && x.resolved_transaction_id === null && J(x.reasons) === J(['conflict', 'declaration'])
      && x.container_no === t1.ctrs[0] && x.card.container_no === t1.ctrs[0] && x.candidates.length === 2) || J(x);
  });
  await check('the declaration and the B/L point to different transactions → conflict (yellow), shown = the card\'s transaction, both candidates listed', async () => {
    const t1 = await mkTx({ decl: declNo() }), t2 = await mkTx({ decl: declNo() });
    const ap = await mkAppt(t1, { card: cardOf({ decl: t1.decl, bl: t2.bl }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    const c2 = x.candidates.find(c => c.transaction_id === t2.id), c1 = x.candidates.find(c => c.transaction_id === t1.id);
    return (x.transaction_id === t1.id && x.resolved_transaction_id === null && x.match === 'review' && x.reasons.includes('conflict')
      && x.reasons.includes('bl') && c1 && J(c1.by) === J(['declaration', 'container']) && c2 && J(c2.by) === J(['bl'])) || J(x);
  });
  await check('a B/L shared by two transactions is settled by the declaration (intersection), no flag', async () => {
    const bl = 'TESTBLSHARE' + (++blSeq);
    const t1 = await mkTx({ decl: declNo(), bl }), t2 = await mkTx({ decl: declNo(), bl });
    const ap = await mkAppt(t2, { card: cardOf({ decl: t2.decl, bl }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t2.id && x.resolved_transaction_id === t2.id && x.match === 'ok' && !!t1.id) || J(x);
  });
  await check('a container reused across transactions (no other number): the transaction the card is on wins when it is among them', async () => {
    const c = ctrNo();
    const t1 = await mkTx({ ctrs: [c], containers: 1 }), t2 = await mkTx({ ctrs: [c], containers: 1 });
    const ap = await mkAppt(t2, { card: cardOf({ ctr: c }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t2.id && x.resolved_transaction_id === t2.id && x.match === 'ok' && x.candidates.length === 2 && !!t1.id) || J(x);
  });
  await check('numbers that no transaction has → no_match (+ the number mismatches), shown = the card\'s transaction', async () => {
    const t = await mkTx({ decl: declNo() });
    const ap = await mkAppt(t, { card: cardOf({ decl: '9999001', bl: 'NOSUCHBL1', ctr: 'MSCU1234565' }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t.id && x.match === 'review' && J(x.reasons) === J(['no_match', 'declaration', 'bl', 'container'])
      && x.declaration_no === '9999001' && x.container_no === 'MSCU1234565' && x.candidates.length === 1 && x.candidates[0].linked) || J(x);
  });
  await check('a card without any number → no_numbers (yellow); a manual appointment without a container (Ro-Ro) stays matched', async () => {
    const t = await mkTx({ containers: 0 });
    const ap = await mkAppt(t, { ctrIndex: null, card: cardOf({ driver: 'سائق' }) });
    const mn = await mkAppt(t, { ctrIndex: null, at: '2026-11-14T10:00:00+03:00' });
    const r = await sheet('jed', NOV);
    const x = rowOf(r, ap.id), y = rowOf(r, mn.id);
    return (J(x.reasons) === J(['no_numbers']) && x.match === 'review' && y.match === 'ok' && J(y.reasons) === '[]') || J({ x, y });
  });
  await check('the staff review of the card wins over the reading (declaration_no / bl_number / container_no / port keys)', async () => {
    const t = await mkTx({ decl: declNo() });
    const ap = await mkAppt(t, { card: cardOf({ decl: '1111111', bl: 'WRONGBL', ctr: 'MSCU1234565', port: 'خطأ',
      review: { declaration_no: t.decl, bl_number: t.bl, container_no: t.ctrs[0], port: 'ميناء جدة' } }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.match === 'ok' && x.declaration_no === t.decl && x.bl_number === t.bl && x.container_no === t.ctrs[0] && x.port_name === 'ميناء جدة') || J(x);
  });
  await check('a declaration in customs_declarations (not on the transaction row) and a linked B/L (transaction_bls) are found', async () => {
    const t = await mkTx({ bl: null });
    const dn = declNo();
    await q(`INSERT INTO public.customs_declarations (org_id, transaction_id, declaration_no, status) VALUES ($1, $2, $3, 'submitted')`, [A, t.id, dn]);
    const bl = (await one(`INSERT INTO public.bills_of_lading (org_id, bl_number, bl_type) VALUES ($1, $2, 'master') RETURNING id`, [A, 'TESTBLLINK' + (++blSeq)]));
    await q(`INSERT INTO public.transaction_bls (org_id, transaction_id, bl_id) VALUES ($1, $2, $3)`, [A, t.id, bl.id]);
    const ap = await mkAppt(t, { card: cardOf({ decl: dn, bl: 'TESTBLLINK' + blSeq }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.match === 'ok' && x.resolved_transaction_id === t.id && J(x.tx_numbers.declarations) === J([dn])) || J(x);
  });
  await check('a cancelled transaction is never a candidate (its numbers are ignored)', async () => {
    const dead = await mkTx({ decl: declNo() });
    await cancelTx(dead);
    const t = await mkTx();
    const ap = await mkAppt(t, { card: cardOf({ decl: dead.decl, ctr: t.ctrs[0] }) });
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x.transaction_id === t.id && !x.candidates.some(c => c.transaction_id === dead.id) && x.reasons.includes('declaration')) || J(x);
  });
}

/* ================================================================== 5. archive */
async function secArchive() {
  section('5. archive transactions: their cards are in the statement, flagged');
  T3 = await mkTx({ archive: true, decl: declNo() });
  const ap = await mkAppt(T3, { at: '2026-09-15T09:00:00+03:00', card: cardOf({ decl: T3.decl, ctr: T3.ctrs[0] }) });
  const mn = await mkAppt(T3, { at: '2026-09-16T09:00:00+03:00' });
  const SEP = { date_from: '2026-09-01', date_to: '2026-09-30' };
  await check('an archive card and an archive manual appointment appear with is_archive = true; totals.archive counts them', async () => {
    const r = await sheet('jed', SEP);
    const x = rowOf(r, ap.id), y = rowOf(r, mn.id);
    return (x && y && x.is_archive === true && y.is_archive === true && x.match === 'ok' && r.totals.archive >= 2) || J({ x, y, t: r.totals });
  });
  await check('archive filter: only → archive rows only; exclude → none of them; an invalid value refused', async () => {
    const o = await sheet('jed', Object.assign({ archive: 'only' }, SEP));
    const e = await sheet('jed', Object.assign({ archive: 'exclude' }, SEP));
    const bad = await code(() => sheet('jed', { archive: 'yes' }));
    return (o.rows.length >= 2 && o.rows.every(x => x.is_archive) && !e.rows.some(x => x.is_archive) && bad === 'MRS_INVALID archive') || J({ o: o.total, e: e.total, bad });
  });
  await check('an archive transaction can be picked for a new card (and the picked row shows its archive flag)', async () => {
    const t = await mkTx();
    const a2 = await mkAppt(t, { card: cardOf({ decl: '5550001' }) });
    const x = await pick('jed', a2.id, T3.id, 'معاملة أرشيف');
    return (x.transaction_id === T3.id && x.is_archive === true && x.match === 'picked') || J(x);
  });
}

/* ================================================================== 6. the staff pick */
async function secPick() {
  section('6. the staff pick (audited)');
  const t1 = await mkTx({ decl: declNo() }), t2 = await mkTx({ decl: declNo(), client: CLIENT_A2 });
  const ap = await mkAppt(t1, { card: cardOf({ decl: '4440001', bl: 'TESTBLNONE' }) });
  await check('a transport writer (transport_staff) picks a transaction → match picked (not yellow), client and reference of the pick, pick details', async () => {
    const x = await pick('trJ', ap.id, t2.id, 'رقم البيان مكتوب خطأ في البطاقة');
    const a = await one(`SELECT sheet_tx_id, sheet_pick_by, sheet_pick_at, sheet_pick_reason, transaction_id FROM public.port_appointments WHERE id = $1`, [ap.id]);
    return (x.transaction_id === t2.id && x.client_id === CLIENT_A2 && x.tx_ref === t2.ref && x.match === 'picked' && x.tone === 'none'
      && x.pick.transaction_id === t2.id && x.pick.by === U.trJ && x.pick.by_name === 'trj' && x.pick.reason === 'رقم البيان مكتوب خطأ في البطاقة'
      && x.linked_transaction_id === t1.id && a.transaction_id === t1.id && a.sheet_tx_id === t2.id && a.sheet_pick_by === U.trJ && a.sheet_pick_at) || J({ x, a });
  });
  await check('the pick is audited (audit_log on port_appointments: who, the before / after transaction)', async () => {
    const r = await q(`SELECT actor, action, changed_fields, old_data ->> 'sheet_tx_id' o, new_data ->> 'sheet_tx_id' n, new_data ->> 'sheet_pick_reason' why
                         FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1::text AND action = 'UPDATE' ORDER BY at DESC, id DESC`, [ap.id]);
    const hit = r.find(x => x.n === t2.id && x.o === null);
    return (hit && hit.actor === U.trJ && hit.why === 'رقم البيان مكتوب خطأ في البطاقة' && (hit.changed_fields || []).includes('sheet_tx_id')) || J(r.slice(0, 3));
  });
  await check('the statement shows the picked row (match filter picked; totals.picked)', async () => {
    const r = await sheet('jed', Object.assign({ match: 'picked' }, NOV));
    return (r.rows.some(x => x.appointment_id === ap.id) && r.rows.every(x => x.match === 'picked') && r.totals.picked === r.total) || J(r.totals);
  });
  await check('the same pick again is a no-op (no new audit row); a new reason updates it', async () => {
    const n0 = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1`, [ap.id]);
    await pick('trJ', ap.id, t2.id, 'رقم البيان مكتوب خطأ في البطاقة');
    const n1 = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1`, [ap.id]);
    const x = await pick('jed', ap.id, t2.id, '  سبب آخر  ');
    const n2 = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1`, [ap.id]);
    return (n1 === n0 && n2 === n0 + 1 && x.pick.reason === 'سبب آخر' && x.pick.by === U.jed) || J({ n0, n1, n2, p: x.pick });
  });
  await check('clearing the pick (null) → back to the numbers (review, no pick); audited; clearing again is a no-op', async () => {
    const x = await pick('jed', ap.id, null);
    const a = await one(`SELECT sheet_tx_id, sheet_pick_by, sheet_pick_at, sheet_pick_reason FROM public.port_appointments WHERE id = $1`, [ap.id]);
    const n0 = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1`, [ap.id]);
    await pick('jed', ap.id, null);
    const n1 = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1`, [ap.id]);
    return (x.pick === null && x.match === 'review' && x.transaction_id === t1.id && a.sheet_tx_id === null && a.sheet_pick_by === null
      && a.sheet_pick_at === null && a.sheet_pick_reason === null && n1 === n0) || J({ x, a });
  });
  await check('who may pick: accountant (staff, not a transport writer) → MRS_FORBIDDEN; DMM-only staff → MRS_NOT_FOUND; client / no membership / org B → MRS_NOT_FOUND', async () => {
    const r1 = await code(() => pick('acc', ap.id, t2.id));
    const r2 = await code(() => pick('dmm', ap.id, t2.id));
    const r3 = await code(() => pick('portal', ap.id, t2.id));
    const r4 = await code(() => pick('none', ap.id, t2.id));
    const r5 = await code(() => pick('staffB', ap.id, t2.id));
    const r6 = await code(() => pick('jed', '00000000-0000-4000-8000-000000000000', t2.id));
    return (r1 === 'MRS_FORBIDDEN appointment' && r2 === 'MRS_NOT_FOUND appointment' && r3 === 'MRS_NOT_FOUND appointment' && r4 === 'MRS_NOT_FOUND appointment'
      && r5 === 'MRS_NOT_FOUND appointment' && r6 === 'MRS_NOT_FOUND appointment') || J({ r1, r2, r3, r4, r5, r6 });
  });
  await check('what may be picked: a DMM transaction by JED-only staff → MRS_NOT_FOUND transaction (the admin may); org B / unknown → MRS_NOT_FOUND; cancelled → MRS_BAD_TRANSITION', async () => {
    const tD = await mkTx({ branch: DMM });
    const tB = await mkTx({ org: B, branch: BR_B, client: CL_B });
    const tC = await mkTx();
    await cancelTx(tC);
    const r1 = await code(() => pick('jed', ap.id, tD.id));
    const r2 = await code(() => pick('admin', ap.id, tB.id));
    const r3 = await code(() => pick('jed', ap.id, '00000000-0000-4000-8000-000000000000'));
    const r4 = await code(() => pick('jed', ap.id, tC.id));
    const ok = await pick('admin', ap.id, tD.id);
    await pick('admin', ap.id, null);
    return (r1 === 'MRS_NOT_FOUND transaction' && r2 === 'MRS_NOT_FOUND transaction' && r3 === 'MRS_NOT_FOUND transaction'
      && r4 === 'MRS_BAD_TRANSITION transaction_cancelled' && ok.transaction_id === tD.id) || J({ r1, r2, r3, r4 });
  });
  await check('a cancelled appointment cannot be picked; a reason over 300 characters is refused', async () => {
    const c = await mkAppt(t1, { status: 'cancelled', at: '2026-11-20T09:00:00+03:00' });
    const r1 = await code(() => pick('jed', c.id, t2.id));
    const r2 = await code(() => pick('jed', ap.id, t2.id, 'س'.repeat(301)));
    return (r1 === 'MRS_BAD_TRANSITION appointment_status' && r2 === 'MRS_TOO_LONG reason') || J({ r1, r2 });
  });
  await check('no direct write: authenticated cannot UPDATE port_appointments (sheet columns); anon cannot run the RPC; the CHECK keeps the pick whole', async () => {
    const r1 = await code(() => as('admin', `UPDATE public.port_appointments SET sheet_tx_id = $2 WHERE id = $1`, [ap.id, t2.id]));
    const r2 = await code(() => as('anon', `SELECT public.transport_sheet_pick($1, $2, NULL)`, [ap.id, t2.id]));
    const r3 = await code(() => q(`UPDATE public.port_appointments SET sheet_tx_id = $2 WHERE id = $1`, [ap.id, t2.id]));
    const tB = await mkTx({ org: B, branch: BR_B, client: CL_B });
    const r4 = await code(() => q(`UPDATE public.port_appointments SET sheet_tx_id = $2, sheet_pick_by = $3, sheet_pick_at = now() WHERE id = $1`, [ap.id, tB.id, U.admin]));
    return (r1 === 'perm' && r2 === 'perm' && r3 === 'chk:port_appointments_sheet_pick_chk' && r4 === 'fk:port_appointments_sheet_tx_fk') || J({ r1, r2, r3, r4 });
  });
}

/* ================================================================== 6b. a reschedule keeps the pick */
async function secReschedule() {
  section('6b. a reschedule carries the staff pick to the new row');
  // the reschedule itself (reschedule_appointment / save_movement): the old row 'rescheduled', a new row linked back. Done
  // here as those RPCs write it (their storage gate is not the subject), so the carry trigger is what is tested
  const resched = async (id, at) => {
    await q(`UPDATE public.port_appointments SET status = 'rescheduled', status_reason = 'موعد جديد' WHERE id = $1`, [id]);
    return (await one(`INSERT INTO public.port_appointments (org_id, transaction_id, container_id, appointment_at, status, rescheduled_from_id, created_by)
                         SELECT org_id, transaction_id, container_id, $2, 'requested', id, $3 FROM public.port_appointments WHERE id = $1 RETURNING id`, [id, at, U.trJ])).id;
  };
  const t1 = await mkTx({ decl: declNo() }), t2 = await mkTx({ decl: declNo(), client: CLIENT_A2 });
  const ap = await mkAppt(t1, { at: '2026-11-12T09:00:00+03:00', card: cardOf({ decl: '4449001' }) });
  await check('pick, then reschedule_appointment: the new row is still «picked» with the same transaction, picker and reason; the old row leaves the statement', async () => {
    await pick('trJ', ap.id, t2.id, 'سبب الاختيار');
    const nid = await resched(ap.id, '2026-11-13T10:00:00+03:00');
    const n = await one(`SELECT sheet_tx_id, sheet_pick_by, sheet_pick_reason, rescheduled_from_id FROM public.port_appointments WHERE id = $1`, [nid]);
    const r = await sheet('jed', NOV);
    const x = rowOf(r, nid);
    const aud = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'port_appointments' AND row_id = $1::text AND action = 'INSERT'
                            AND new_data ->> 'sheet_tx_id' = $2`, [nid, t2.id]);
    return (n.sheet_tx_id === t2.id && n.sheet_pick_by === U.trJ && n.sheet_pick_reason === 'سبب الاختيار' && n.rescheduled_from_id === ap.id
      && x && x.match === 'picked' && x.transaction_id === t2.id && x.pick.reason === 'سبب الاختيار' && x.card_id === ap.cardId
      && !rowOf(r, ap.id) && aud === 1) || J({ n, x, aud });
  });
  await check('a pick of a transaction cancelled since is not carried (the new row goes back to the numbers)', async () => {
    const t3 = await mkTx({ decl: declNo() });
    const b = await mkAppt(t1, { at: '2026-11-14T09:00:00+03:00', card: cardOf({ decl: '4449002' }) });
    await pick('trJ', b.id, t3.id, null);
    await cancelTx(t3);
    const nid = await resched(b.id, '2026-11-15T10:00:00+03:00');
    const n = await one(`SELECT sheet_tx_id, sheet_pick_by, sheet_pick_at FROM public.port_appointments WHERE id = $1`, [nid]);
    return (n.sheet_tx_id === null && n.sheet_pick_by === null && n.sheet_pick_at === null) || J(n);
  });
}

/* ================================================================== 7. scope + isolation */
async function secScope() {
  section('7. branch scope, org isolation, client portal, anon');
  const tD = await mkTx({ branch: DMM, decl: declNo() });
  const apD = await mkAppt(tD, { card: cardOf({ decl: tD.decl }) });
  const tJ = await mkTx({ decl: declNo() });
  const apJ = await mkAppt(tJ, { card: cardOf({ decl: tJ.decl }) });
  await check('JED-only staff see JED rows only; DMM-only staff see DMM rows only; org-wide staff see both', async () => {
    const j = await sheet('jed', NOV), d = await sheet('dmm', NOV), a = await sheet('acc', NOV);
    return (rowOf(j, apJ.id) && !rowOf(j, apD.id) && rowOf(d, apD.id) && !rowOf(d, apJ.id) && rowOf(a, apJ.id) && rowOf(a, apD.id)
      && j.rows.every(x => x.branch_id === JED || x.tx_hidden)) || J({ j: j.total, d: d.total });
  });
  await check('a number that points to a transaction of a branch the caller cannot see is not used (no candidate, no leak); org-wide staff see the conflict', async () => {
    const ap = await mkAppt(tJ, { at: '2026-11-21T09:00:00+03:00', card: cardOf({ decl: tD.decl }) });
    const j = rowOf(await sheet('jed', NOV), ap.id), a = rowOf(await sheet('acc', NOV), ap.id);
    return (j.transaction_id === tJ.id && J(j.reasons) === J(['declaration']) && !j.candidates.some(c => c.transaction_id === tD.id)
      && a.transaction_id === tJ.id && a.reasons.includes('conflict') && a.candidates.some(c => c.transaction_id === tD.id)) || J({ j, a });
  });
  await check('a pick in a branch the viewer cannot see: the row stays (its card branch) with tx_hidden, no reference / client / numbers', async () => {
    const ap = await mkAppt(tJ, { at: '2026-11-22T09:00:00+03:00', card: cardOf({ decl: '3330001' }) });
    await pick('admin', ap.id, tD.id, 'فرع آخر');
    const x = rowOf(await sheet('jed', NOV), ap.id);
    return (x && x.tx_hidden === true && x.tx_ref === null && x.client_name === null && x.client_id === null && J(x.tx_numbers.containers) === '[]'
      && x.transaction_id === tD.id && x.candidates.find(c => c.transaction_id === tD.id).tx_ref === null) || J(x);
  });
  await check('a hidden pick leaks no port / branch / archive flag of the hidden transaction (the linked one\'s instead; candidates: no archive flag)', async () => {
    const tDx = await mkTx({ branch: DMM, port: 'SADMM', archive: true });
    const ap = await mkAppt(tJ, { at: '2026-11-23T09:00:00+03:00', card: cardOf({ decl: '3330002' }) });
    await pick('admin', ap.id, tDx.id, 'فرع آخر');
    const x = rowOf(await sheet('jed', NOV), ap.id), a = rowOf(await sheet('acc', NOV), ap.id);
    const c = x.candidates.find(z => z.transaction_id === tDx.id);
    const onlyArch = await sheet('jed', Object.assign({ archive: 'only' }, NOV));
    return (x.tx_hidden === true && x.port_code === 'SAJED' && x.port_source === 'transaction' && x.branch_id === JED && x.is_archive === false
      && c && c.is_archive === null && !rowOf(onlyArch, ap.id)
      && a.tx_hidden === false && a.port_code === 'SADMM' && a.branch_id === DMM && a.is_archive === true) || J({ x, a });
  });
  await check('org B staff / client portal / no membership: MRS_FORBIDDEN organization on org A; org B sees only its own rows; anon: permission denied', async () => {
    const tB = await mkTx({ org: B, branch: BR_B, client: CL_B });
    const apB = await mkAppt(tB, {});
    const r1 = await code(() => sheet('staffB', NOV, A));
    const r2 = await code(() => sheet('portal', NOV, A));
    const r3 = await code(() => sheet('none', NOV, A));
    const r4 = await code(() => as('anon', `SELECT public.transport_sheet($1, '{}'::jsonb)`, [A]));
    const b = await sheet('staffB', NOV, B);
    const a = await sheet('admin', NOV, A);
    return (r1 === 'MRS_FORBIDDEN organization' && r2 === 'MRS_FORBIDDEN organization' && r3 === 'MRS_FORBIDDEN organization' && r4 === 'perm'
      && b.total === 1 && b.rows[0].appointment_id === apB.id && !rowOf(a, apB.id)) || J({ r1, r2, r3, r4, b: b.total });
  });
  await check('RLS: the sheet columns are readable only where the appointment is (staff of the transaction\'s branch); clients read none', async () => {
    const j = await as('jed', `SELECT count(*)::int n FROM public.port_appointments WHERE transaction_id = $1`, [tD.id]);
    const d = await as('dmm', `SELECT count(*)::int n, max(sheet_tx_id::text) s FROM public.port_appointments WHERE transaction_id = $1`, [tD.id]);
    const p = await as('portal', `SELECT count(*)::int n FROM public.port_appointments`);
    return (j[0].n === 0 && d[0].n === 1 && p[0].n === 0) || J({ j, d, p });
  });
}

/* ================================================================== 8. filters + validation */
async function secFilters() {
  section('8. search, filters, paging, validation');
  const drv = await mkDriver(A, 'عبدالإله القحطاني', '0559876543');
  const trk = await mkTruck(A, '9087HJK');
  const t = await mkTx({ decl: declNo(), client: CLIENT_A2 });
  const ap = await mkAppt(t, { at: '2026-11-25T09:00:00+03:00', driver: drv, truck: trk, card: cardOf({ decl: t.decl, ctr: t.ctrs[0], port: 'ميناء الدمام' }) });
  const hit = async (qq) => !!rowOf(await sheet('jed', Object.assign({ q: qq }, NOV)), ap.id);
  await check('q finds by truck, driver (Arabic normalised), phone, declaration, container (with a space), port, client name, reference', async () => {
    const r = {
      truck: await hit('9087hjk'), driver: await hit('عبدالاله'), phone: await hit('0559876543'), decl: await hit(t.decl),
      ctr: await hit(t.ctrs[0].slice(0, 4) + ' ' + t.ctrs[0].slice(4)), port: await hit('الدمام'), client: await hit('الاخاء'), ref: await hit(t.ref),
      miss: await hit('لا يوجد شيء كهذا')
    };
    return (r.truck && r.driver && r.phone && r.decl && r.ctr && r.port && r.client && r.ref && !r.miss) || J(r);
  });
  await check('filters: client_id, branch_id, transaction_id (shown or linked), match review only', async () => {
    const c = await sheet('jed', Object.assign({ client_id: CLIENT_A2 }, NOV));
    const b = await sheet('acc', Object.assign({ branch_id: DMM }, NOV));
    const m = await sheet('jed', Object.assign({ match: 'review' }, NOV));
    return (c.rows.length >= 1 && c.rows.every(x => x.client_id === CLIENT_A2) && rowOf(c, ap.id) && b.rows.every(x => x.branch_id === DMM)
      && m.rows.length >= 1 && m.rows.every(x => x.match === 'review' && x.tone === 'yellow') && m.totals.review === m.total) || J({ c: c.total, b: b.total, m: m.total });
  });
  await check('paging: limit / offset slice the ordered rows; total and totals cover all rows', async () => {
    const all = await sheet('jed', NOV);
    const p1 = await sheet('jed', Object.assign({ limit: 2, offset: 0 }, NOV)), p2 = await sheet('jed', Object.assign({ limit: 2, offset: 2 }, NOV));
    return (p1.rows.length === 2 && p2.rows.length === 2 && J(p1.rows.concat(p2.rows).map(x => x.appointment_id)) === J(all.rows.slice(0, 4).map(x => x.appointment_id))
      && p1.total === all.total && J(p1.totals) === J(all.totals) && p1.fingerprint === all.fingerprint) || J({ p1: p1.total, all: all.total });
  });
  await check('tiles: totals are counted before the match / archive narrowing (a pressed tile does not zero the others); total = the narrowed rows', async () => {
    const all = await sheet('jed', NOV), rv = await sheet('jed', Object.assign({ match: 'review' }, NOV)), ok = await sheet('jed', Object.assign({ match: 'ok' }, NOV));
    const ar = await sheet('jed', Object.assign({ archive: 'exclude' }, NOV));
    return (J(rv.totals) === J(all.totals) && J(ok.totals) === J(all.totals) && J(ar.totals) === J(all.totals) && all.totals.count === all.total
      && rv.total === all.totals.review && ok.total === all.totals.ok && rv.total < all.total && all.totals.ok > 0 && rv.rows.every(x => x.match === 'review'))
      || J({ all: all.totals, rv: [rv.total, rv.totals], ok: ok.total });
  });
  await check('q: LIKE metacharacters are literal (% / _ match nothing extra); a query of only punctuation is refused, never dropped', async () => {
    const pct = await sheet('jed', Object.assign({ q: '%%' }, NOV)), und = await sheet('jed', Object.assign({ q: '9087_JK' }, NOV));
    const und2 = await sheet('jed', Object.assign({ q: '__' }, NOV));
    const dots = await code(() => sheet('jed', Object.assign({ q: '--' }, NOV)));
    return (pct.total === 0 && und.total === 0 && und2.total === 0 && dots === 'MRS_INVALID search_query_short') || J({ pct: pct.total, und: und.total, und2: und2.total, dots });
  });
  await check('the fingerprint changes when a row changes (a pick)', async () => {
    const f0 = (await sheet('jed', NOV)).fingerprint;
    await pick('jed', ap.id, t.id, 'تأكيد');
    const f1 = (await sheet('jed', NOV)).fingerprint;
    await pick('jed', ap.id, null);
    return (f0 !== f1) || 'same';
  });
  await check('validation: unknown key, bad period / match / sort / dates / reversed range / short query / limit over 2000 / non-object', async () => {
    const r = {
      key: await code(() => sheet('jed', { hacker: 1 })), period: await code(() => sheet('jed', { period: 'year' })),
      match: await code(() => sheet('jed', { match: 'green' })), sort: await code(() => sheet('jed', { sort: 'client' })),
      date: await code(() => sheet('jed', { date_from: '2026-13-01' })), rev: await code(() => sheet('jed', { date_from: '2026-11-10', date_to: '2026-11-01' })),
      short: await code(() => sheet('jed', { q: 'x' })), limit: await code(() => sheet('jed', { limit: 2001 })),
      arr: await code(() => rpc('jed', `SELECT public.transport_sheet($1, '[]'::jsonb) r`, [A])),
      branch: await code(() => sheet('jed', { branch_id: BR_B }))
    };
    return (r.key === 'MRS_INVALID unknown_key' && r.period === 'MRS_INVALID period' && r.match === 'MRS_INVALID match' && r.sort === 'MRS_INVALID sort'
      && /^MRS_INVALID date_from/.test(r.date) && r.rev === 'MRS_INVALID date_to' && r.short === 'MRS_INVALID search_query_short'
      && /^MRS_(INVALID|TOO_LONG|OUT_OF_RANGE)/.test(r.limit) && /^MRS_INVALID/.test(r.arr) && /^MRS_INVALID branch/.test(r.branch)) || J(r);
  });
  await check('a statement of 300 rows answers within a sane time (one key scan per call)', async () => {
    const tt = await mkTx({ decl: declNo(), containers: 3 });
    const values = [];
    for (let i = 0; i < 300; i++) values.push(`('${A}', '${tt.id}', TIMESTAMPTZ '2026-08-01 08:00+03' + interval '${i} hours', 'confirmed', '${U.jed}')`);
    await q(`INSERT INTO public.port_appointments (org_id, transaction_id, appointment_at, status, created_by) VALUES ${values.join(',')}`);
    const t0 = Date.now();
    const r = await sheet('jed', { date_from: '2026-08-01', date_to: '2026-08-31', limit: 2000 });
    const ms = Date.now() - t0;
    return (r.total === 300 && r.rows.length === 300 && ms < 20000) || J({ total: r.total, ms });
  });
}

/* ================================================================== 9. find a transaction to pick */
async function secFind() {
  section('9. transport_sheet_find_tx');
  const t = await mkTx({ decl: declNo(), client: CLIENT_A2 });
  const tD = await mkTx({ branch: DMM, decl: declNo() });
  await check('finds by container (with a space), B/L, declaration, reference and client name; returns the pick fields', async () => {
    const byC = await findTx('jed', t.ctrs[0].slice(0, 4) + ' ' + t.ctrs[0].slice(4));
    const byB = await findTx('jed', t.bl.toLowerCase()), byD = await findTx('jed', t.decl), byR = await findTx('jed', t.ref), byN = await findTx('jed', 'الإخاء');
    const x = byC.items.find(i => i.transaction_id === t.id);
    return (x && x.tx_ref === t.ref && x.client_name === 'مؤسسة الإخاء التجارية' && J(x.containers) === J(t.ctrs) && x.is_archive === false
      && byB.items.some(i => i.transaction_id === t.id) && byD.items.some(i => i.transaction_id === t.id) && byR.items.some(i => i.transaction_id === t.id)
      && byN.items.some(i => i.transaction_id === t.id)) || J({ byC, byN: byN.items.length });
  });
  await check('scope: JED staff never find a DMM transaction; org B finds nothing of A; ≤ 20 items; short / missing query refused; anon denied', async () => {
    const j = await findTx('jed', tD.decl), a = await findTx('acc', tD.decl);
    const b = await code(() => findTx('staffB', t.decl, A));
    const many = await findTx('admin', 'TESTBLTTS');
    const s = await code(() => findTx('jed', 'x')), n = await code(() => findTx('jed', null));
    const an = await code(() => as('anon', `SELECT public.transport_sheet_find_tx($1, 'abc')`, [A]));
    return (j.items.length === 0 && a.items.some(i => i.transaction_id === tD.id) && b === 'MRS_FORBIDDEN organization' && many.items.length === 20
      && s === 'MRS_INVALID search_query_short' && n === 'MRS_INVALID search_query_short' && an === 'perm') || J({ j: j.items.length, b, many: many.items.length, s, n, an });
  });  await check('LIKE metacharacters are literal: «%%» / «__» find nothing; «_» does not stand for any character', async () => {
    const p = await findTx('admin', '%%'), u = await findTx('admin', '__'), w = await findTx('admin', t.bl.slice(0, 4) + '_' + t.bl.slice(5));
    return (p.items.length === 0 && u.items.length === 0 && w.items.length === 0) || J({ p: p.items.length, u: u.items.length, w: w.items.length });
  });
}

/* ================================================================== 10. the card port in the validators */
async function secValidators() {
  section('10. the port as a field of the card reading / review');
  await check('the reading validator accepts appointment.port (string ≤ 300) and still refuses unknown keys / long values', async () => {
    const r = await one(`SELECT app.extraction_appt_detail_ok('{"port":"ميناء جدة","container_no":"TSTU1234560"}'::jsonb) a,
                                app.extraction_appt_detail_ok('{"hacker":"x"}'::jsonb) b,
                                app.extraction_appt_detail_ok(jsonb_build_object('port', repeat('x', 301))) c,
                                app.extraction_appt_detail_ok('{"port":5}'::jsonb) d`);
    return (r.a === true && r.b === false && r.c === false && r.d === false) || J(r);
  });
  await check('the review check accepts port / declaration_no / bl_number and still refuses other keys', async () => {
    const ok = await code(() => q(`SELECT app.appt_review_check('{"port":"جدة","declaration_no":"123","bl_number":"ABC"}'::jsonb)`));
    const bad = await code(() => q(`SELECT app.appt_review_check('{"client_name":"x"}'::jsonb)`));
    return (ok === 'ok' && bad === 'MRS_INVALID review.client_name') || J({ ok, bad });
  });
  await check('save_appointment_draft takes the new review keys through its own check (the RPC uses app.appt_review_check)', async () => {
    const s = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
    return /PERFORM app\.appt_review_check\(x -> 'review'\)/.test(s) || 'not wired';
  });
}

/* ================================================================== 11. export log, labels, privileges */
async function secMisc() {
  section('11. log_report_export, labels, privileges');
  const log = (who, p, org) => rpc(who, `SELECT public.log_report_export($1, $2) r`, [org || A, p]);
  await check('transport_sheet is logged for any staff (clearance staff, transport staff) with its keys; an unknown key / the portal refused', async () => {
    const a = await log('jed', { report: 'transport_sheet', format: 'xlsx', row_count: 12, filters: { period: 'month', match: 'review', q: 'TSTU', col_filters: ['driver'] } });
    const b = await log('trJ', { report: 'transport_sheet', format: 'print', row_count: 3, filters: {} });
    const r1 = await code(() => log('jed', { report: 'transport_sheet', format: 'csv', row_count: 1, filters: { hacker: 1 } }));
    const r2 = await code(() => log('portal', { report: 'transport_sheet', format: 'csv', row_count: 1, filters: {} }));
    const row = await one(`SELECT report, filters, row_count FROM public.report_exports WHERE id = $1`, [a.id]);
    const keys = (await one(`SELECT app.rpt_export_keys('transport_sheet') k`)).k;
    const fee = (await one(`SELECT app.rpt_export_keys('tx_fees') k`)).k;
    return (a.id && b.id && row.report === 'transport_sheet' && row.filters.match === 'review' && row.row_count === 12 && r1 === 'MRS_INVALID filters'
      && r2 === 'MRS_FORBIDDEN organization' && J(keys) === J(['period', 'date_from', 'date_to', 'q', 'match', 'archive', 'branch_id', 'client_id', 'transaction_id', 'include_cancelled', 'sort', 'col_filters'])
      && fee.includes('unrecorded')) || J({ r1, r2, keys });
  });
  await check('report_exports CHECK is a superset with transport_sheet; the export filter keys match the RPC keys (minus limit / offset, plus col_filters)', async () => {
    const c = await one(`SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname = 'report_exports_report_check'`);
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    const m = s.match(/PERFORM app\.only_keys\(p, ARRAY\['period'([\s\S]*?)\]\);/);
    const rk = m ? ("'period'" + m[1]).match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, '')) : [];
    const keys = (await one(`SELECT app.tts_export_keys() k`)).k;
    return (['search', 'transactions', 'containers', 'trips', 'margins', 'costs', 'fasah_sheet', 'movements', 'payments', 'tx_followup', 'fasah_recon', 'tx_fees', 'transport_sheet']
      .every(x => c.d.includes("'" + x + "'")) && J(rk.filter(k => !['limit', 'offset'].includes(k)).concat(['col_filters']).sort()) === J(keys.slice().sort())) || J({ rk, keys });
  });
  await check('labels: match (3) + reasons (7) + the report kind; ar + en; internal; every reason the row can give has a label', async () => {
    const r = await q(`SELECT domain, code, label_ar, label_en, client_visible FROM public.status_labels
                        WHERE domain IN ('transport_sheet_match','transport_sheet_reason') OR (domain = 'report_kind' AND code = 'transport_sheet')`);
    const reasons = r.filter(x => x.domain === 'transport_sheet_reason').map(x => x.code).sort();
    const src = fs.readFileSync(MIG_FILE, 'utf8');
    const used = [...new Set((src.match(/v_reasons \|\| '([a-z_]+)'::text/g) || []).map(x => x.match(/'([a-z_]+)'/)[1]))].sort();
    return (r.length === 11 && r.every(x => x.label_ar && x.label_en && !x.client_visible) && J(reasons) === J(used)
      && r.filter(x => x.domain === 'transport_sheet_match').length === 3) || J({ n: r.length, reasons, used });
  });
  await check('the app.tts_* helpers are not executable by authenticated / anon / service_role; a direct call → permission denied', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND p.proname LIKE 'tts\\_%'
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('service_role', p.oid, 'EXECUTE'))`);
    const n = await num(`SELECT count(*) n FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'app' AND p.proname LIKE 'tts\\_%'`);
    const c1 = await code(() => as('admin', `SELECT app.tts_tx_nums($1)`, [CLIENT_A]));
    const c2 = await code(() => as('admin', `SELECT * FROM app.tts_keys($1, NULL, ARRAY['x'])`, [A]));
    return (r.length === 0 && n === 8 && c1 === 'perm' && c2 === 'perm') || J({ r, n, c1, c2 });
  });
  await check('the three RPCs: SECURITY DEFINER, search_path pinned, executable by authenticated only (not anon / public)', async () => {
    const r = await q(`SELECT p.proname, p.prosecdef d, coalesce(p.proconfig::text, '') c, has_function_privilege('authenticated', p.oid, 'EXECUTE') au,
                              has_function_privilege('anon', p.oid, 'EXECUTE') an
                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'public' AND p.proname IN ('transport_sheet','transport_sheet_pick','transport_sheet_find_tx')`);
    return (r.length === 3 && r.every(x => x.d && /search_path=/.test(x.c) && x.au && !x.an)) || J(r);
  });
  await check('the validators keep their privileges: the reading check executable by authenticated (CHECK constraints), the review check by nobody', async () => {
    const r = await one(`SELECT has_function_privilege('authenticated', 'app.extraction_appt_detail_ok(jsonb)', 'EXECUTE') a,
                                has_function_privilege('anon', 'app.extraction_appt_detail_ok(jsonb)', 'EXECUTE') b,
                                has_function_privilege('authenticated', 'app.appt_review_check(jsonb)', 'EXECUTE') c,
                                has_function_privilege('service_role', 'app.appt_review_check(jsonb)', 'EXECUTE') d`);
    return (r.a === true && r.b === false && r.c === false && r.d === false) || J(r);
  });
  await check('conversion: no new table (port_appointments is already deleted with the transactions)', async () => {
    const d = (await one(`SELECT app.convert_delete_tables() t`)).t;
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    return (d.includes('public.port_appointments') && !/CREATE TABLE/.test(s)) || 'table';
  });
}

/* ================================================================== 12. supa.js */
async function secJs() {
  section('12. supa.js wrappers');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  await check('supa.js: transportSheet / transportSheetPick / transportSheetFindTx call their RPCs, are exported; transport_sheet exportable', () => {
    const want = { transportSheet: "rpc('transport_sheet'", transportSheetPick: "rpc('transport_sheet_pick'", transportSheetFindTx: "rpc('transport_sheet_find_tx'" };
    const exp = js.slice(js.lastIndexOf('txActions: txActions'));
    const miss = Object.keys(want).filter(k => {
      const i = js.indexOf('function ' + k + '(');
      return i < 0 || js.slice(i, i + 1400).indexOf(want[k]) < 0 || !exp.includes(k + ': ' + k);
    });
    return (miss.length === 0 && /'tx_fees', 'transport_sheet'\], EXPORT_FORMATS/.test(js)) || 'missing ' + J(miss);
  });
  await check('supa.js: the statement filters are whitelisted with exactly the RPC keys', () => {
    const m = js.match(/var TTS_FILTER_KEYS = \[([\s\S]*?)\];/);
    const keys = m ? m[1].match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, '')) : [];
    const s = fs.readFileSync(MIG_FILE, 'utf8').match(/PERFORM app\.only_keys\(p, ARRAY\['period'([\s\S]*?)\]\);/);
    const sk = s ? ("'period'" + s[1]).match(/'([a-z_]+)'/g).map(x => x.replace(/'/g, '')) : [];
    return (keys.length > 8 && J(keys.slice().sort()) === J(sk.slice().sort())) || J({ keys, sk });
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
  for (const s of [secRows, secResolve, secArchive, secPick, secReschedule, secScope, secFilters, secFind, secValidators, secMisc, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
