#!/usr/bin/env node
/*
  Marsa — «إيميل المعاملات»: a receive-only intake from one dedicated mailbox into «الوارد اليوم»:
  migration 20261222000100_tx_email_intake.sql.
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Synthetic data only: example.com addresses, «تجريبي — » names, generated hashes.

  Covers: file conventions + all_migrations.sql; an existing database + re-run on itself; privileges (the 7 worker RPCs
  service_role only, the 8 staff RPCs authenticated only, the helpers revoked, no table write for anon / authenticated /
  service_role, RLS); the codes from the settings; the guards against the shared mailbox (the seeded forbidden address, an
  address used by a msg_channels row, one box per org, a unique address); the box card (save, on by an admin only, off by
  any triage role with a reason, an address change while on refused and restarting the cursor); the cron token; run_open
  (none / off / forbidden / busy, the lease); record_message (each policy, deny wins, a client's e-mail and an org member
  allowed, DMARC fail held, idempotent on the key, the skip reasons kept, too many files, the daily limit, codes validated);
  begin_file (upload / duplicate / known / the same bytes twice in one message / a type the bucket refuses; source email,
  via mailbox, created_by = the box, the box's branch, meta.mail under the cap; the storage quota; idempotent); finish_file
  (a missing object refused, then queued / attachment, the message done); part_fail (3 attempts → failed); close (the
  monotonic cursor, a new UIDVALIDITY, the error code, the lease released); a box turned off blocks every worker write;
  release / ignore (hidden, never deleted; always_allow for an admin only); the lists; another org refused; the e-mail rows
  in inbox_list / inbox_get; the conversion lists; the test-data cleanup with e-mail rows; supa.js wrappers.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-email-intake-sql-tests.js [/path/to/marsa-website] [--quiet]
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
const MIG = '20261222000100_tx_email_intake.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);
const PREV = '20261221000100_tx_inbox_intake.sql';

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-email-intake-sql-tests'); };

/* ------------------------------------------------------------------ ids */
const A = '0b5e0000-0000-4000-8000-000000000001';            // seed org "blue-sea"
const B = '7e500000-0000-4000-8000-0000000000b0';            // second org (fixture)
const JED = '0b5e0000-0000-4000-8000-000000000011';
const DMM = '0b5e0000-0000-4000-8000-000000000012';
const BR_B = '7e500000-0000-4000-8000-0000000000b1';
const CL_T = '7e500000-0000-4000-8000-0000000000c1';         // «تجريبي — » client of A with an e-mail
const CL_X = '7e500000-0000-4000-8000-0000000000c2';         // inactive client of A with an e-mail
const U = {
  admin: '7e5f0000-0000-4000-8000-000000000001',   // admin of A (org-wide)
  jed: '7e5f0000-0000-4000-8000-000000000002',     // clearance_staff of A, JED (triage)
  sup: '7e5f0000-0000-4000-8000-000000000003',     // supervisor of A (reads, not triage)
  portal: '7e5f0000-0000-4000-8000-000000000006',  // client user
  staffB: '7e5f0000-0000-4000-8000-000000000007'   // admin of B
};
const MAILBOX = 'tx-test@inbox-a.example.com';
const MAILBOX_B = 'tx-test@inbox-b.example.com';
const CLIENT_MAIL = 'client-mail@client-a.example.com';
const MEMBER_MAIL = 'jed@eml.example.com';

/* ------------------------------------------------------------------ helpers */
let db;
async function asRole(who, fn) {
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
async function code(fn) {
  try { await fn(); return 'ok'; } catch (e) {
    const m = e.message || '';
    if (/^MRS_/.test(m)) return m + (e.detail ? ' ' + e.detail : '');
    let x = m.match(/violates check constraint "([^"]+)"/); if (x) return 'chk:' + x[1];
    x = m.match(/violates unique constraint "([^"]+)"/); if (x) return 'uq:' + x[1];
    if (/row-level security/.test(m)) return 'rls';
    if (/permission denied/.test(m)) return 'perm';
    return errText(e);
  }
}
const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
async function withDb(d, fn) { const saved = db; db = d; try { return await fn(); } finally { db = saved; } }
const rpc = (who, sql, params) => as(who, sql, params).then(r => r[0].r);
let shaSeq = 0;
const sha = () => crypto.createHash('sha256').update('mail-file-' + (++shaSeq)).digest('hex');
let keySeq = 0;
const mkey = () => 'mid:' + crypto.createHash('sha256').update('<m' + (++keySeq) + '@sender.example.com>').digest('hex').slice(0, 40);

/* ------------------------------------------------------------------ fixtures */
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at)
    SELECT v.id::uuid, v.k || '@eml.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.jed}','jed'),('${U.sup}','sup'),('${U.portal}','portal'),('${U.staffB}','staffb')) v(id, k);
  INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@eml.example.com'
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment)
    VALUES ('${B}', 'eml-org-b', 'مؤسسة ب', 'EML org B', 'EMB', 'staging') ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.branches (id, org_id, code, name_ar) VALUES ('${BR_B}', '${B}', 'RUH', 'فرع الرياض');
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone, email, is_active) VALUES
    ('${CL_T}', '${A}', 'business', 'تجريبي — مؤسسة البريد', 'Test Mail Trading', '0509970001', '${CLIENT_MAIL}', true),
    ('${CL_X}', '${A}', 'business', 'تجريبي — عميل موقوف', 'Test Inactive', '0509970002', 'old-client@client-x.example.com', false);
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff'), ('${U.sup}', '${A}', NULL, 'supervisor'),
    ('${U.staffB}', '${B}', NULL, 'admin');
  INSERT INTO public.client_users (org_id, client_id, user_id, role) VALUES ('${A}', '${CL_T}', '${U.portal}', 'owner');
`;

/* ------------------------------------------------------------------ the mail flow helpers */
const boxGet = (who, org) => rpc(who || 'admin', `SELECT public.tx_mail_box_get($1) r`, [org || A]);
const boxSave = (who, p, org) => rpc(who || 'admin', `SELECT public.tx_mail_box_save($1, $2) r`, [org || A, p]);
const setOn = (who, p, org) => rpc(who || 'admin', `SELECT public.tx_mail_set_enabled($1, $2) r`, [org || A, p]);
const senderSave = (who, p, org) => rpc(who || 'admin', `SELECT public.tx_mail_sender_save($1, $2) r`, [org || A, p]);
const runOpen = (addr, org) => rpc('service', `SELECT public.tx_mail_run_open($1, $2) r`, [addr || MAILBOX, org === undefined ? 'blue-sea' : org]);
const record = (box, m) => rpc('service', `SELECT public.tx_mail_record_message($1, $2) r`, [box, m]);
const begin = (part, f) => rpc('service', `SELECT public.tx_mail_begin_file($1, $2) r`, [part, f]);
const finish = part => rpc('service', `SELECT public.tx_mail_finish_file($1) r`, [part]);
const partFail = (part, c) => rpc('service', `SELECT public.tx_mail_part_fail($1, $2) r`, [part, c]);
const close = (box, p) => rpc('service', `SELECT public.tx_mail_close($1, $2) r`, [box, p]);
const list = (who, p, org) => rpc(who || 'jed', `SELECT public.tx_mail_list($1, $2) r`, [org || A, p || {}]);
const release = (who, p, org) => rpc(who || 'jed', `SELECT public.tx_mail_release($1, $2) r`, [org || A, p]);
const ignore = (who, id, org) => rpc(who || 'jed', `SELECT public.tx_mail_ignore($1, $2) r`, [org || A, id]);
const boxRow = (org) => one(`SELECT * FROM public.tx_mail_box WHERE org_id = $1`, [org || A]);
const msgRow = id => one(`SELECT * FROM public.tx_mail_messages WHERE id = $1`, [id]);
const partRow = id => one(`SELECT * FROM public.tx_mail_parts WHERE id = $1`, [id]);
const itemRow = id => one(`SELECT * FROM public.inbox_items WHERE id = $1`, [id]);
const pdfPart = (no, extra) => Object.assign({ part_no: no, name: 'فاتورة-' + no + '.pdf', mime: 'application/pdf', size: 2000, inline: false, skip: null }, extra || {});
const msg = (from, parts, extra) => Object.assign({ message_key: mkey(), uidvalidity: 7, uid: 100 + keySeq, from, subject: 'تجريبي — شحنة',
  received_at: '2026-12-10T08:00:00Z', message_id_hdr: '<x@sender.example.com>', dmarc: 'pass', parts }, extra || {});
// the object the worker uploads (service_role writes storage directly; metadata.size = the real bytes)
async function putObject(pathName, size, mime) {
  await q(`INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('documents', $1, NULL, $2)`,
    [pathName, J({ size, mimetype: mime || 'application/pdf' })]);
}
// one file through the whole worker path → {part, begin, fin}
async function takeFile(partId, o) {
  o = o || {};
  const size = o.size || 3000 + shaSeq;
  const b = await begin(partId, { name: o.name || 'doc.pdf', mime: o.mime || 'application/pdf', size, sha256: o.sha || sha() });
  let fin = null;
  if (b.action === 'upload') { await putObject(b.storage_path, size, o.mime); fin = await finish(partId); }
  return { begin: b, fin, size };
}
let BOX;

/* ================================================================== 1. file */
async function secFile() {
  section('1. file + all_migrations.sql');
  const s = fs.readFileSync(MIG_FILE, 'utf8');
  await check('migration: preflight on 20261221000100, schema_versions row, no BEGIN/COMMIT, down-path, encoding guard, every function pins search_path, 17 public functions SECURITY DEFINER', () => {
    const fns = (s.match(/CREATE OR REPLACE FUNCTION/g) || []).length, pinned = (s.match(/SET search_path = ''/g) || []).length;
    const pub = s.split('CREATE OR REPLACE FUNCTION public.').slice(1).map(b => b.slice(0, b.indexOf('AS $$')));
    return (/version = '20261221000100'/.test(s) && /VALUES \('20261222000100', 'tx_email_intake'\)/.test(s)
      && !/^\s*(BEGIN|COMMIT)\s*;/im.test(s) && /Down-path:/.test(s) && /ENCODING ERROR/.test(s) && fns === pinned && fns >= 30
      && pub.length === 17 && pub.every(b => /SECURITY DEFINER/.test(b))) || J({ fns, pinned, pub: pub.length });
  });
  await check('receive only and the old inbox untouched: no msg_* table altered, no msg_* function re-created, no SMTP / send code, no step-0 disable of the old channel', () => {
    const code = s.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');
    return (!/ALTER TABLE public\.msg_/i.test(code) && !/FUNCTION (app|public)\.msg_/i.test(code) && !/UPDATE public\.msg_/i.test(code)
      && !/smtp|:465|send_enabled|net\.http_post\([^)]*mail/i.test(code.replace(/net\.http_post\(\n\s+url := \(SELECT s\.decrypted_secret FROM vault\.decrypted_secrets s WHERE s\.name = 'project_url'/, ''))
      && !/cron\.alter_job|marsa_inbox_sync/.test(code) && /Nothing is ever sent/.test(s)) || 'msg_ / smtp found';
  });
  await check('the cron token and the schedule sit in a guarded DO block; the job makes no request while no box is on; the token is never printed', () => {
    const blk = s.slice(s.indexOf('DO $cron$'), s.indexOf('END $cron$'));
    return (/to_regclass\('vault\.secrets'\) IS NULL/.test(blk) && /extname = 'pg_cron'/.test(blk) && /extname = 'pg_net'/.test(blk)
      && /'project_url'/.test(blk) && /'marsa_tx_mail', '\*\/3 \* \* \* \*'/.test(blk) && /x-tx-mail-token/.test(blk)
      && /WHERE EXISTS \(SELECT 1 FROM public\.tx_mail_box b WHERE b\.enabled/.test(blk) && /functions\/v1\/tx-mail-intake\/run/.test(blk)
      && !/RAISE NOTICE[^;]*v_tok/.test(blk) && !/RAISE NOTICE[^;]*%/.test(blk)) || 'cron block';
  });
  await check('re-created functions name their source and mark the changed lines «EM»; English comments only', () => {
    const src = (f, name) => {
      const t = fs.readFileSync(path.join(MIG_DIR, f), 'utf8');
      const i = t.lastIndexOf('CREATE OR REPLACE FUNCTION ' + name + '(');
      const o = t.indexOf('AS $$', i) + 5;
      return t.slice(i, t.indexOf('$$', o)).split('\n');
    };
    const bad = [];
    for (const [name, from] of [['app.convert_delete_tables', PREV], ['app.convert_keep_tables', '20261218000100_tx_fee_invoices.sql']]) {
      const a = src(from, name), b = src(MIG, name);
      const extra = b.filter(l => !a.includes(l)), lost = a.filter(l => !b.includes(l));
      if (!extra.length || !extra.every(l => /-- EM/.test(l)) || lost.length) bad.push({ name, extra: extra.filter(l => !/-- EM/.test(l)), lost });
      if (!s.includes('-- from ' + from + ' (latest)')) bad.push('source of ' + name);
    }
    const comments = s.split('\n').filter(l => /^\s*--/.test(l) && /[؀-ۿ]/.test(l) && !/«[^»]*[؀-ۿ][^»]*»/.test(l) && !/'جديد'/.test(l));
    return (bad.length === 0 && comments.length === 0) || J({ bad, comments: comments.slice(0, 3) });
  });
  await check('the refactored wrappers keep the phase 8 checks: inbox_register_files validates the same keys / codes, inbox_mark_stored locks then calls the core', () => {
    const t = fs.readFileSync(path.join(MIG_DIR, PREV), 'utf8');
    const body = (txt, name) => { const i = txt.indexOf('CREATE OR REPLACE FUNCTION ' + name + '('); return txt.slice(i, txt.indexOf('END $$;', i)); };
    const a = body(t, 'public.inbox_register_files'), b = body(s, 'public.inbox_register_files');
    const checks = a.split('\n').filter(l => /app\.fail\(|only_keys|app\.ptext|app\.pnum|app\.inbox_branch|pg_advisory_xact_lock\(hashtextextended\('inbox:' \|\| p_org::text \|\| ':' \|\| z\.s/.test(l));
    const lost = checks.filter(l => !b.includes(l));
    const core = body(t, 'public.inbox_mark_stored').split('\n').filter(l => /app\.fail\(|g7_object_size|v_warn := |WHEN i\.kind_source/.test(l));
    const c2 = body(s, 'app.inbox_mark_stored_core');
    const lost2 = core.filter(l => !c2.includes(l.replace("RETURN app.inbox_item_json(i, true)", "RETURN i")));
    return (lost.length === 0 && lost2.length === 0 && /app\.inbox_register_one\(p_org, v_branch, 'manual', v_via, auth\.uid\(\)/.test(b)
      && /app\.inbox_item_lock\(p_item, true\);\n  i := app\.inbox_mark_stored_core\(i\);/.test(s)) || J({ lost, lost2 });
  });
  const LATER_PHASES = ['20261223000100_remove_test_wording.sql', '20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => J(migFiles().filter(f => f > MIG)) === J(LATER_PHASES) || 'later ' + J(migFiles().filter(f => f > MIG)));
  const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
  await check('all_migrations.sql: appended verbatim, in order, once; the paste note names it (paste alone on 20261221000100)', () => {
    const h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    const nxt = all.indexOf('\n-- ===== migrations/', i + h.length);
    const body = nxt < 0 ? all.slice(i + h.length) : all.slice(i + h.length, nxt);
    const head = all.slice(0, 40000);
    return (i > 0 && body.trim() === s.trim() && all.indexOf(h, i + 1) < 0 && J(order) === J(migFiles())
      && head.includes('Then supabase/migrations/' + MIG) && /schema_version is 20261221000100 pastes\n-- this file alone/.test(head)) || 'all';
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
  const grants = (await q(`SELECT table_name || ':' || grantee || ':' || privilege_type x FROM information_schema.role_table_grants
                            WHERE table_schema = 'public' AND (table_name LIKE 'tx\\_mail\\_%' OR table_name = 'inbox_items') ORDER BY 1`)).map(x => x.x);
  const labels = (await q(`SELECT domain || '.' || code || ':' || sort || ':' || label_ar x FROM public.status_labels ORDER BY 1`)).map(x => x.x);
  const vault = (await q(`SELECT name FROM vault.secrets ORDER BY 1`)).map(x => x.name);
  const forb = (await q(`SELECT address_norm FROM public.tx_mail_forbidden ORDER BY 1`)).map(x => x.address_norm);
  return { fns, idx, con, cols, pol, trg, grants, labels, vault, forb };
}
async function secExisting() {
  section('2. an existing database (a manual inbox item); re-run on itself');
  const d = new PGlite();
  await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of migFiles().filter(f => f < MIG && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await d.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await withDb(d, async () => {
    await d.exec(FIXTURES);
    const pre = (await rpc('jed', `SELECT public.inbox_register_files($1, $2) r`, [A, { via: 'drop', files: [{ name: 'pre.pdf', size: 100, sha256: sha() }] }]))[0];
    const tokBefore = await num(`SELECT count(*) n FROM vault.secrets WHERE name = 'tx_mail_cron_token'`);
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    await check('an existing inbox item keeps its row; the token is generated once in Vault (64 hex characters); the forbidden list is seeded', async () => {
      const r = await num(`SELECT count(*) n FROM public.inbox_items WHERE id = $1`, [pre.item_id]);
      const t = await q(`SELECT secret FROM vault.secrets WHERE name = 'tx_mail_cron_token'`);
      const f = await num(`SELECT count(*) n FROM public.tx_mail_forbidden WHERE address_norm = 'no-reply@marsacloud.com'`);
      return (r === 1 && tokBefore === 0 && t.length === 1 && /^[0-9a-f]{64}$/.test(t[0].secret) && f === 1) || J({ r, tokBefore, n: t.length, f });
    });
    const tok1 = (await one(`SELECT secret FROM vault.secrets WHERE name = 'tx_mail_cron_token'`)).secret;
    const c1 = await catalog();
    await d.exec(fs.readFileSync(MIG_FILE, 'utf8'));
    const c2 = await catalog();
    const tok2 = (await one(`SELECT secret FROM vault.secrets WHERE name = 'tx_mail_cron_token'`)).secret;
    await check('re-run on itself: identical catalog (functions + privileges, indexes, constraints, columns, policies, triggers, grants, labels, Vault names); the token is kept', () => {
      const diff = Object.keys(c1).filter(k => J(c1[k]) !== J(c2[k]));
      return (diff.length === 0 && tok1 === tok2) || 'differs: ' + diff.join(', ') + (tok1 === tok2 ? '' : ' token');
    });
  });
  await d.close();
}

/* ================================================================== 3. privileges */
const WORKER = ['tx_mail_cron_ok', 'tx_mail_run_open', 'tx_mail_record_message', 'tx_mail_begin_file', 'tx_mail_finish_file', 'tx_mail_part_fail', 'tx_mail_close'];
const STAFF = ['tx_mail_box_get', 'tx_mail_box_save', 'tx_mail_set_enabled', 'tx_mail_sender_save', 'tx_mail_sender_hide', 'tx_mail_list', 'tx_mail_release', 'tx_mail_ignore'];
const TABLES = ['tx_mail_box', 'tx_mail_forbidden', 'tx_mail_senders', 'tx_mail_messages', 'tx_mail_parts'];
async function secPriv() {
  section('3. privileges, RLS, settings');
  const priv = names => q(`SELECT p.proname, p.prosecdef d, coalesce(p.proconfig::text, '') c, has_function_privilege('authenticated', p.oid, 'EXECUTE') au,
                                 has_function_privilege('anon', p.oid, 'EXECUTE') an, has_function_privilege('service_role', p.oid, 'EXECUTE') sr
                            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY ($1)`, [names]);
  await check('the 7 worker RPCs: SECURITY DEFINER, search_path pinned, executable by service_role only (not anon / authenticated)', async () => {
    const r = await priv(WORKER);
    return (r.length === 7 && r.every(x => x.d && /search_path=/.test(x.c) && x.sr && !x.au && !x.an)) || J(r);
  });
  await check('the 8 staff RPCs: SECURITY DEFINER, search_path pinned, executable by authenticated only (not anon / service_role)', async () => {
    const r = await priv(STAFF);
    return (r.length === 8 && r.every(x => x.d && /search_path=/.test(x.c) && x.au && !x.sr && !x.an)) || J(r);
  });
  await check('a signed-in user (even an admin) cannot call a worker RPC (permission denied); anon cannot call a staff RPC', async () => {
    const res = [];
    for (const [fn, sql] of [['run_open', `SELECT public.tx_mail_run_open('${MAILBOX}', 'blue-sea')`], ['cron_ok', `SELECT public.tx_mail_cron_ok('x')`],
      ['record', `SELECT public.tx_mail_record_message(gen_random_uuid(), '{}'::jsonb)`], ['begin', `SELECT public.tx_mail_begin_file(gen_random_uuid(), '{}'::jsonb)`],
      ['finish', `SELECT public.tx_mail_finish_file(gen_random_uuid())`], ['fail', `SELECT public.tx_mail_part_fail(gen_random_uuid(), 'x')`],
      ['close', `SELECT public.tx_mail_close(gen_random_uuid(), '{}'::jsonb)`]]) {
      for (const who of ['admin', 'jed', 'anon']) res.push([fn, who, await code(() => as(who, sql))]);
    }
    const an = await code(() => as('anon', `SELECT public.tx_mail_box_get($1)`, [A]));
    const sv = await code(() => as('service', `SELECT public.tx_mail_box_get($1)`, [A]));
    const bad = res.filter(x => x[2] !== 'perm');
    return (bad.length === 0 && an === 'perm' && sv === 'perm') || J({ bad, an, sv });
  });
  await check('the worker check inside: a service_role call carrying a user id is refused (MRS_FORBIDDEN)', async () => {
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [J({ sub: U.admin, role: 'service_role' })]);
    await db.exec(`SET ROLE service_role;`);
    let c;
    try { c = await code(() => q(`SELECT public.tx_mail_run_open($1, $2)`, [MAILBOX, 'blue-sea'])); }
    finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
    return c === 'MRS_FORBIDDEN' || c;
  });
  await check('the app helpers (tx_mail_*, inbox_register_one, inbox_mark_stored_core, the triggers) are executable by no API role', async () => {
    const r = await q(`SELECT p.oid::regprocedure::text s FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                        WHERE n.nspname = 'app' AND (p.proname LIKE 'tx\\_mail\\_%' OR p.proname IN ('inbox_register_one','inbox_mark_stored_core','tg_tx_mail_codes','tg_tx_mail_box_guard'))
                          AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')
                               OR has_function_privilege('service_role', p.oid, 'EXECUTE'))`);
    const n = await num(`SELECT count(*) n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname LIKE 'tx\\_mail\\_%'`);
    const c1 = await code(() => as('service', `SELECT app.inbox_register_one($1, $2, 'email', 'mailbox', gen_random_uuid(), '{}'::jsonb, '{}'::jsonb)`, [A, JED]));
    return (r.length === 0 && n >= 11 && c1 === 'perm') || J({ r, n, c1 });
  });
  await check('the tables: RLS on; anon and authenticated hold nothing but SELECT on tx_mail_box; service_role has no INSERT / UPDATE / DELETE on them nor on inbox_items', async () => {
    const rls = await q(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY ($1) AND relrowsecurity`, [TABLES]);
    const g = await q(`SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
                        WHERE table_schema = 'public' AND table_name = ANY ($1) AND grantee IN ('anon','authenticated')`, [TABLES]);
    const sr = await q(`SELECT t, p FROM unnest($1::text[]) t, unnest(ARRAY['INSERT','UPDATE','DELETE']) p
                         WHERE has_table_privilege('service_role', 'public.' || t, p)`, [TABLES.concat(['inbox_items'])]);
    const srSel = (await one(`SELECT has_table_privilege('service_role', 'public.inbox_items', 'SELECT') x`)).x;
    return (rls.length === 5 && g.length === 1 && g[0].table_name === 'tx_mail_box' && g[0].grantee === 'authenticated' && g[0].privilege_type === 'SELECT'
      && sr.length === 0 && srSel === true) || J({ rls: rls.length, g, sr });
  });
  await check('the worker identity cannot write the tables directly (permission denied), only through the RPCs', async () => {
    const a = await code(() => as('service', `UPDATE public.tx_mail_box SET enabled = true`));
    const b = await code(() => as('service', `DELETE FROM public.inbox_items`));
    const c = await code(() => as('service', `INSERT INTO public.tx_mail_forbidden (address_norm) VALUES ('x@y.example.com')`));
    return (a === 'perm' && b === 'perm' && c === 'perm') || J({ a, b, c });
  });
  await check('the triggers: codes, touch and audit on the four tables; the address guard on the box', async () => {
    const r = await q(`SELECT c.relname || '.' || t.tgname x FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                        WHERE NOT t.tgisinternal AND c.relname LIKE 'tx\\_mail\\_%' ORDER BY 1`);
    const got = r.map(x => x.x);
    const want = [];
    for (const t of ['tx_mail_box', 'tx_mail_messages', 'tx_mail_parts', 'tx_mail_senders']) for (const g of ['trg_audit', 'trg_audit_ins', 'trg_codes', 'trg_touch']) want.push(t + '.' + g);
    want.push('tx_mail_box.trg_guard');
    return J(got) === J(want.sort()) || J(got);
  });
  await check('settings, never CHECK lists: the policy / message state / part state / skip / rule / rule kind codes are status_labels rows (ar + en, staff only); inbox_via mailbox', async () => {
    const r = await q(`SELECT domain, count(*)::int n, bool_and(label_ar <> '' AND label_en <> '' AND NOT client_visible) ok FROM public.status_labels
                        WHERE domain LIKE 'tx\\_mail\\_%' GROUP BY 1 ORDER BY 1`);
    const m = Object.fromEntries(r.map(x => [x.domain, x.n]));
    const via = await num(`SELECT count(*) n FROM public.status_labels WHERE domain = 'inbox_via' AND code = 'mailbox' AND label_ar = 'إيميل المعاملات'`);
    const chk = await q(`SELECT conrelid::regclass::text t FROM pg_constraint WHERE conrelid::regclass::text LIKE 'tx_mail_%' AND contype = 'c'
                          AND pg_get_constraintdef(oid) ~ '\\m(state|policy|rule|kind|skip_reason|dmarc|sender_basis) = ANY'`);
    return (m.tx_mail_policy === 3 && m.tx_mail_msg_state === 8 && m.tx_mail_part_state === 6 && m.tx_mail_skip === 12 && m.tx_mail_rule === 2
      && m.tx_mail_rule_kind === 2 && m.tx_mail_dmarc === 3 && m.tx_mail_sender_basis === 5 && r.every(x => x.ok) && via === 1 && chk.length === 0) || J({ r, via, chk });
  });
}

/* ================================================================== 4. the guards + the box card */
async function secBox() {
  section('4. the guards against the shared mailbox; the box card');
  await check('the seeded platform sender and an address used by a msg_channels row (the old channel) are refused: MRS_TXMAIL_FORBIDDEN (also as the table owner)', async () => {
    await q(`INSERT INTO public.msg_channels (org_id, kind, name, address, address_norm) VALUES ($1, 'email', 'قناة قديمة', 'Old-Ops@Office-A.example.com', 'old-ops@office-a.example.com')`, [A]);
    const a = await code(() => boxSave('admin', { address: 'no-reply@marsacloud.com', branch_id: JED }));
    const b = await code(() => boxSave('admin', { address: 'OLD-OPS@office-a.example.com', branch_id: JED }));
    const c = await code(() => q(`INSERT INTO public.tx_mail_box (org_id, address_norm, branch_id, created_by) VALUES ($1, 'old-ops@office-a.example.com', $2, $3)`, [A, JED, U.admin]));
    return (a === 'MRS_TXMAIL_FORBIDDEN' && b === 'MRS_TXMAIL_FORBIDDEN' && c === 'MRS_TXMAIL_FORBIDDEN') || J({ a, b, c });
  });
  await check('box save: an org admin only (staff / supervisor / org B / a portal client refused); address and branch required; a bad address / branch / policy / limit refused', async () => {
    const r = {
      jed: await code(() => boxSave('jed', { address: MAILBOX, branch_id: JED })),
      sup: await code(() => boxSave('sup', { address: MAILBOX, branch_id: JED })),
      b: await code(() => boxSave('staffB', { address: MAILBOX, branch_id: JED })),
      portal: await code(() => boxSave('portal', { address: MAILBOX, branch_id: JED })),
      noAddr: await code(() => boxSave('admin', { branch_id: JED })),
      noBr: await code(() => boxSave('admin', { address: MAILBOX })),
      bad: await code(() => boxSave('admin', { address: 'not an address', branch_id: JED })),
      brB: await code(() => boxSave('admin', { address: MAILBOX, branch_id: BR_B })),
      pol: await code(() => boxSave('admin', { address: MAILBOX, branch_id: JED, policy: 'open_door' })),
      cap: await code(() => boxSave('admin', { address: MAILBOX, branch_id: JED, daily_cap: 5000 })),
      key: await code(() => boxSave('admin', { address: MAILBOX, branch_id: JED, password: 'x' }))
    };
    return (r.jed === 'MRS_FORBIDDEN role' && r.sup === 'MRS_FORBIDDEN role' && r.b === 'MRS_FORBIDDEN role' && r.portal === 'MRS_FORBIDDEN role'
      && r.noAddr === 'MRS_REQUIRED address' && r.noBr === 'MRS_REQUIRED branch_id' && r.bad === 'MRS_INVALID address' && r.brB === 'MRS_INVALID branch_id'
      && r.pol === 'MRS_INVALID policy' && r.cap === 'MRS_INVALID daily_cap' && /MRS_INVALID/.test(r.key)) || J(r);
  });
  await check('box save: created off, policy hold_unknown, limit 300, the address lowercased; audited; staff read the card (not connected), can_admin only for the admin; no password anywhere', async () => {
    const g = await boxSave('admin', { address: '  TX-Test@Inbox-A.example.com ', branch_id: JED });
    BOX = (await boxRow()).id;
    const s = await boxGet('jed');
    const a = await num(`SELECT count(*) n FROM public.audit_log WHERE table_name = 'tx_mail_box' AND row_id = $1`, [BOX]);
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE 'tx\\_mail\\_%'`)).map(x => x.column_name);
    return (g.box.address === MAILBOX && g.box.enabled === false && g.box.policy === 'hold_unknown' && g.box.daily_cap === 300 && g.box.connected === false
      && g.box.branch_id === JED && g.box.branch_name && g.can_admin === true && s.can_admin === false && s.box.id === BOX && a === 1
      && ['received', 'stored', 'held', 'skipped', 'failed'].every(k => s.today[k] === 0) && !cols.some(c => /pass|secret|token/.test(c))) || J({ g, s, a });
  });
  await check('one box per org; the address unique system-wide: org B cannot take it (MRS_TXMAIL_ADDRESS_TAKEN); a second box row for org A is refused', async () => {
    const t = await code(() => boxSave('staffB', { address: MAILBOX, branch_id: BR_B }, B));
    const two = await code(() => q(`INSERT INTO public.tx_mail_box (org_id, address_norm, branch_id, created_by) VALUES ($1, 'other@inbox-a.example.com', $2, $3)`, [A, JED, U.admin]));
    const ok = await boxSave('staffB', { address: MAILBOX_B, branch_id: BR_B }, B);
    return (t === 'MRS_TXMAIL_ADDRESS_TAKEN' && /^uq:/.test(two) && ok.box.address === MAILBOX_B) || J({ t, two });
  });
  await check('turn on: an org admin only (staff → MRS_FORBIDDEN); turn off: any triage role with a reason (supervisor refused; no reason → MRS_NOTE_REQUIRED); no box → MRS_TXMAIL_NOT_CONFIGURED', async () => {
    const r = {
      jedOn: await code(() => setOn('jed', { on: true })),
      noBox: await code(() => setOn('admin', { on: true }, B).then(() => setOn('admin', { on: true }, '0b5e0000-0000-4000-8000-0000000000ff'))),
      on: (await setOn('admin', { on: true })).box.enabled,
      supOff: await code(() => setOn('sup', { on: false, reason: 'x' })),
      noWhy: await code(() => setOn('jed', { on: false })),
      off: (await setOn('jed', { on: false, reason: 'تجربة الإيقاف' })).box.enabled,
      bad: await code(() => setOn('admin', { on: 'yes' }))
    };
    const row = await boxRow();
    await setOn('admin', { on: true });
    return (r.jedOn === 'MRS_FORBIDDEN role' && /MRS_FORBIDDEN/.test(r.noBox) && r.on === true && r.supOff === 'MRS_FORBIDDEN role'
      && r.noWhy === 'MRS_NOTE_REQUIRED reason' && r.off === false && r.bad === 'MRS_INVALID on' && row.disabled_by === U.jed && row.disabled_reason === 'تجربة الإيقاف')
      || J({ r, row: [row.disabled_by, row.disabled_reason] });
  });
  await check('turn on with no box saved → MRS_TXMAIL_NOT_CONFIGURED (an org with no box)', async () => {
    const o = '7e500000-0000-4000-8000-0000000000d0';
    await q(`INSERT INTO public.organizations (id, slug, name_ar, name_en, ref_prefix, environment) VALUES ($1, 'eml-org-d', 'مؤسسة د', 'EML org D', 'EMD', 'staging')`, [o]);
    await q(`INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES ($1, $2, NULL, 'admin')`, [U.admin, o]);
    const c = await code(() => setOn('admin', { on: true }, o));
    const g = await boxGet('admin', o);
    return (c === 'MRS_TXMAIL_NOT_CONFIGURED' && g.box === null) || J({ c, g });
  });
  await check('the address cannot change while on (MRS_TXMAIL_STATE); while off it changes and the cursor restarts (uidvalidity / last_uid cleared)', async () => {
    await q(`UPDATE public.tx_mail_box SET uidvalidity = 5, last_uid = 50 WHERE id = $1`, [BOX]);
    const c = await code(() => boxSave('admin', { address: 'tx-new@inbox-a.example.com' }));
    const same = await boxSave('admin', { address: MAILBOX, daily_cap: 300 });
    await setOn('admin', { on: false, reason: 'تغيير العنوان' });
    await boxSave('admin', { address: 'tx-new@inbox-a.example.com' });
    const r1 = await boxRow();
    await boxSave('admin', { address: MAILBOX });
    await setOn('admin', { on: true });
    const r2 = await boxRow();
    return (c === 'MRS_TXMAIL_STATE enabled' && same.box.address === MAILBOX && r1.address_norm === 'tx-new@inbox-a.example.com' && r1.uidvalidity === null
      && r1.last_uid === null && r2.enabled === true && r2.address_norm === MAILBOX) || J({ c, r1, r2 });
  });
  await check('sender rules: an org admin only; address / @domain normalised; saving again changes the rule; hide (never deleted); bad kind / rule / value refused', async () => {
    const s1 = await senderSave('admin', { kind: 'domain', value: '@Client-A.Example.com', rule: 'allow', note: 'تجريبي' });
    const s2 = await senderSave('admin', { kind: 'domain', value: 'client-a.example.com', rule: 'deny' });
    const r = await one(`SELECT * FROM public.tx_mail_senders WHERE id = $1`, [s1.id]);
    const h = await rpc('admin', `SELECT public.tx_mail_sender_hide($1, $2) r`, [A, s1.id]);
    const kept = await num(`SELECT count(*) n FROM public.tx_mail_senders WHERE id = $1 AND hidden_at IS NOT NULL`, [s1.id]);
    const c = {
      jed: await code(() => senderSave('jed', { kind: 'address', value: 'a@b.example.com', rule: 'allow' })),
      kind: await code(() => senderSave('admin', { kind: 'ip', value: 'a@b.example.com', rule: 'allow' })),
      rule: await code(() => senderSave('admin', { kind: 'address', value: 'a@b.example.com', rule: 'maybe' })),
      val: await code(() => senderSave('admin', { kind: 'address', value: 'nope', rule: 'allow' })),
      hideB: await code(() => rpc('staffB', `SELECT public.tx_mail_sender_hide($1, $2) r`, [B, s1.id]))
    };
    return (s1.id === s2.id && r.value_norm === 'client-a.example.com' && r.rule === 'deny' && h.ok === true && kept === 1
      && c.jed === 'MRS_FORBIDDEN role' && c.kind === 'MRS_INVALID kind' && c.rule === 'MRS_INVALID rule' && c.val === 'MRS_INVALID value'
      && c.hideB === 'MRS_NOT_FOUND sender') || J({ s1, s2, r, c });
  });
}

/* ================================================================== 5. the token + run_open */
async function secRun() {
  section('5. the cron token; run_open');
  await check('tx_mail_cron_ok: the Vault token → true; another / a short / an empty token → false', async () => {
    const tok = (await one(`SELECT secret FROM vault.secrets WHERE name = 'tx_mail_cron_token'`)).secret;
    const ok = (await one(`SELECT 1`)) && await rpc('service', `SELECT public.tx_mail_cron_ok($1) r`, [tok]);
    const other = await rpc('service', `SELECT public.tx_mail_cron_ok($1) r`, ['f'.repeat(64)]);
    const short = await rpc('service', `SELECT public.tx_mail_cron_ok($1) r`, [tok.slice(0, 10)]);
    const empty = await rpc('service', `SELECT public.tx_mail_cron_ok($1) r`, [null]);
    return (ok === true && other === false && short === false && empty === false) || J({ ok, other, short, empty });
  });
  await check('run_open: an unknown / malformed address → none; the forbidden address → none (no box); off → off (nothing written)', async () => {
    const n1 = await runOpen('nobody@nowhere.example.com');
    const n2 = await runOpen('garbage');
    await setOn('admin', { on: false, reason: 'فحص' });
    const before = await boxRow();
    const off = await runOpen();
    const after = await boxRow();
    await setOn('admin', { on: true });
    return (n1.code === 'none' && n2.code === 'none' && off.ok === false && off.code === 'off' && J(before.last_poll_at) === J(after.last_poll_at)) || J({ n1, n2, off });
  });
  await check('run_open: the mailbox is bound to the org of the Edge secret MARSA_TX_MAIL_ORG (slug or id): another org / no org → forbidden, nothing written', async () => {
    const before = await boxRow();
    const other = await runOpen(MAILBOX, 'eml-org-b');
    const none = await runOpen(MAILBOX, '');
    const nul = await runOpen(MAILBOX, null);
    const after = await boxRow();
    const byId = await runOpen(MAILBOX, A.toUpperCase());
    await close(BOX, {});
    await q(`UPDATE public.tx_mail_box SET last_ok_at = NULL WHERE id = $1`, [BOX]);
    return (other.ok === false && other.code === 'forbidden' && none.code === 'forbidden' && nul.code === 'forbidden'
      && J(before.last_poll_at) === J(after.last_poll_at) && after.lease_until === null && byId.ok === true && byId.box_id === BOX) || J({ other, none, nul, byId });
  });
  await check('run_open: the lease (4 minutes) → a second run is busy; the box, org, branch, cursor (null = first run), max 20 files, the day\'s files left', async () => {
    const r = await runOpen(' TX-TEST@inbox-a.example.com ');
    const busy = await runOpen();
    const row = await boxRow();
    return (r.ok === true && r.box_id === BOX && r.org_id === A && r.branch_id === JED && r.uidvalidity === null && r.last_uid === null && r.max_files_per_msg === 20
      && r.daily_left === 300 && J(r.released) === '[]' && J(r.retry_parts) === '[]' && busy.code === 'busy' && row.lease_until && row.last_poll_at) || J({ r, busy });
  });
  await check('close: the first run seeds the cursor (UIDNEXT-1), records ok and releases the lease; then the cursor only moves forward; a new UIDVALIDITY resets it; an error code is kept', async () => {
    await close(BOX, { uidvalidity: 7, last_uid: 99, error: null });
    const a = await boxRow();
    await runOpen(); await close(BOX, { uidvalidity: 7, last_uid: 50 });
    const b = await boxRow();
    await runOpen(); await close(BOX, { uidvalidity: 7, last_uid: 120, error: 'imap_timeout' });
    const c = await boxRow();
    await runOpen(); await close(BOX, { uidvalidity: 8, last_uid: 3 });
    const d = await boxRow();
    await runOpen(); await close(BOX, { uidvalidity: 7, last_uid: 99 });
    const e2 = await boxRow();
    const bad = await code(() => close(BOX, { error: 'Bad Code!' }));
    const g = await boxGet('jed');
    const n = x => Number(x);
    return (n(a.uidvalidity) === 7 && n(a.last_uid) === 99 && a.lease_until === null && a.last_ok_at && a.last_error === null
      && n(b.last_uid) === 99 && n(c.last_uid) === 120 && c.last_error === 'imap_timeout' && n(d.uidvalidity) === 8 && n(d.last_uid) === 3
      && n(e2.uidvalidity) === 7 && n(e2.last_uid) === 99 && bad === 'MRS_INVALID error' && g.box.connected === true)
      || J({ a: [a.uidvalidity, a.last_uid], b: b.last_uid, c: [c.last_uid, c.last_error], d: [d.uidvalidity, d.last_uid], e: [e2.uidvalidity, e2.last_uid], bad });
  });
  await check('a msg_channels row added later with the box address stops the box at the next run (forbidden)', async () => {
    await q(`INSERT INTO public.msg_channels (org_id, kind, name, address, address_norm) VALUES ($1, 'email', 'قناة لاحقة', $2, $2)`, [B, MAILBOX_B]);
    await setOn('admin', { on: true }, B).catch(() => null);
    await q(`UPDATE public.tx_mail_box SET enabled = true WHERE org_id = $1`, [B]);
    const r = await runOpen(MAILBOX_B, 'eml-org-b');
    const on = await code(() => setOn('staffB', { on: false, reason: 'x' }, B).then(() => setOn('staffB', { on: true }, B)));
    // msg_channels is append-only: the row stays (org B's box stays refused; nothing below uses it)
    return (r.ok === false && r.code === 'forbidden' && on === 'MRS_TXMAIL_FORBIDDEN') || J({ r, on });
  });
}

/* ================================================================== 6. record_message */
async function secRecord() {
  section('6. record_message: the verdict, the parts, the limits');
  await check('hold_unknown (default): an unknown sender → held, metadata only, nothing to fetch; the subject\'s control characters stripped; no body column', async () => {
    const m = msg('Stranger@Unknown.example.com', [pdfPart('2')], { subject: 'تجريبي —\u0007 فاتورة\r\nمرفقة' });
    const r = await record(BOX, m);
    const row = await msgRow(r.message_id);
    const parts = await q(`SELECT * FROM public.tx_mail_parts WHERE message_id = $1`, [r.message_id]);
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'tx_mail_messages'`)).map(x => x.column_name);
    return (r.verdict === 'held' && J(r.fetch) === '[]' && row.state === 'held' && row.from_norm === 'stranger@unknown.example.com' && row.from_domain === 'unknown.example.com'
      && row.sender_basis === 'none' && !/[\x00-\x1f]/.test(row.subject) && parts.length === 1 && parts[0].state === 'pending' && parts[0].inbox_item_id === null
      && !cols.some(c => /body|text|html/.test(c))) || J({ r, row, parts });
  });
  await check('an allow rule (address / domain), an active client\'s e-mail and an active org member → accepted with the basis; an inactive client is unknown', async () => {
    await senderSave('admin', { kind: 'address', value: 'agent@forwarder.example.com', rule: 'allow' });
    await senderSave('admin', { kind: 'domain', value: 'shipping-line.example.com', rule: 'allow' });
    const a = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const d = await record(BOX, msg('ops@shipping-line.example.com', [pdfPart('2')]));
    const c = await record(BOX, msg(CLIENT_MAIL.toUpperCase(), [pdfPart('2')]));
    const mb = await record(BOX, msg(MEMBER_MAIL, [pdfPart('2')]));
    const x = await record(BOX, msg('old-client@client-x.example.com', [pdfPart('2')]));
    const basis = async r => (await msgRow(r.message_id)).sender_basis;
    return (a.verdict === 'accept' && d.verdict === 'accept' && c.verdict === 'accept' && mb.verdict === 'accept' && x.verdict === 'held'
      && (await basis(a)) === 'rule' && (await basis(d)) === 'rule' && (await basis(c)) === 'client' && (await basis(mb)) === 'member'
      && a.fetch.length === 1 && a.fetch[0].part_no === '2') || J({ a, d, c, mb, x });
  });
  await check('a known address counts only with a DMARC pass: a client / member / address rule without it → held (the From header alone proves nothing); a domain rule → accepted; accept_all → accepted; allowlist_only → held, not denied', async () => {
    const none = { dmarc: 'none' };
    const c = await record(BOX, msg(CLIENT_MAIL, [pdfPart('2')], none));
    const mb = await record(BOX, msg(MEMBER_MAIL, [pdfPart('2')], none));
    const a = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')], none));
    const d = await record(BOX, msg('desk@shipping-line.example.com', [pdfPart('2')], none));
    await boxSave('admin', { policy: 'allowlist_only' });
    const al = await record(BOX, msg(CLIENT_MAIL, [pdfPart('2')], none));
    await boxSave('admin', { policy: 'accept_all' });
    const aa = await record(BOX, msg(CLIENT_MAIL, [pdfPart('2')], none));
    await boxSave('admin', { policy: 'hold_unknown' });
    const pend = await q(`SELECT state FROM public.tx_mail_parts WHERE message_id = $1`, [c.message_id]);
    const t = await takeFile(aa.fetch[0].part_id, {});
    const it = await itemRow(t.begin.item_id);
    const td = await takeFile(d.fetch[0].part_id, {});
    const itd = await itemRow(td.begin.item_id);
    return (c.verdict === 'held' && J(c.fetch) === '[]' && (await msgRow(c.message_id)).sender_basis === 'client' && mb.verdict === 'held' && a.verdict === 'held'
      && d.verdict === 'accept' && al.verdict === 'held' && aa.verdict === 'accept' && pend[0].state === 'pending' && it.meta.mail.sender === 'any'
      && itd.meta.mail.sender === 'rule') || J({ c, mb, a, d, al, aa, s: [it.meta.mail.sender, itd.meta.mail.sender] });
  });
  await check('a deny rule always wins (even over a client\'s e-mail and accept_all; a parent domain too): denied, nothing to fetch', async () => {
    await senderSave('admin', { kind: 'address', value: CLIENT_MAIL, rule: 'deny' });
    await senderSave('admin', { kind: 'domain', value: 'spam.example.com', rule: 'deny' });
    await boxSave('admin', { policy: 'accept_all' });
    const c = await record(BOX, msg(CLIENT_MAIL, [pdfPart('2')]));
    const s = await record(BOX, msg('x@mail.spam.example.com', [pdfPart('2')]));
    const anyone = await record(BOX, msg('someone@else.example.com', [pdfPart('2')]));
    const row = await msgRow(c.message_id);
    const dp = await partRow((await one(`SELECT id FROM public.tx_mail_parts WHERE message_id = $1`, [c.message_id])).id);
    const id = (await one(`SELECT id FROM public.tx_mail_senders WHERE value_norm = $1 AND hidden_at IS NULL`, [CLIENT_MAIL])).id;
    await rpc('admin', `SELECT public.tx_mail_sender_hide($1, $2) r`, [A, id]);
    await boxSave('admin', { policy: 'hold_unknown' });
    return (c.verdict === 'denied' && J(c.fetch) === '[]' && row.state === 'denied' && row.sender_basis === 'deny' && s.verdict === 'denied'
      && dp.state === 'skipped' && dp.skip_reason === 'denied'
      && anyone.verdict === 'accept' && (await msgRow(anyone.message_id)).sender_basis === 'none') || J({ c, s, anyone, dp });
  });
  await check('allowlist_only: an unknown sender → denied; an allowed one → accepted', async () => {
    await boxSave('admin', { policy: 'allowlist_only' });
    const u = await record(BOX, msg('who@unknown.example.com', [pdfPart('2')]));
    const k = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    await boxSave('admin', { policy: 'hold_unknown' });
    return (u.verdict === 'denied' && k.verdict === 'accept') || J({ u, k });
  });
  await check('DMARC fail → held even for an allowed sender', async () => {
    const r = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')], { dmarc: 'fail' }));
    return (r.verdict === 'held' && (await msgRow(r.message_id)).dmarc === 'fail') || J(r);
  });
  await check('idempotent on message_key: the same message again → dup, the same message row, the parts still pending to fetch; a new UIDVALIDITY updates its uid', async () => {
    const m = msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3')]);
    const r1 = await record(BOX, m);
    const r2 = await record(BOX, Object.assign({}, m, { uidvalidity: 9, uid: 5 }));
    const n = await num(`SELECT count(*) n FROM public.tx_mail_messages WHERE message_key = $1`, [m.message_key]);
    const row = await msgRow(r1.message_id);
    const h = await record(BOX, msg('stranger2@unknown.example.com', [pdfPart('2')]));
    const h2 = await record(BOX, { message_key: (await msgRow(h.message_id)).message_key, from: 'stranger2@unknown.example.com', parts: [] });
    return (r2.verdict === 'dup' && r2.message_id === r1.message_id && r2.fetch.length === 2 && n === 1 && Number(row.uidvalidity) === 9 && Number(row.uid) === 5
      && h2.verdict === 'dup' && J(h2.fetch) === '[]') || J({ r1, r2, n, h2 });
  });
  await check('a dup never borrows another message\'s verdict: the same key from another sender, or at another UID of the same UIDVALIDITY → dup, nothing to fetch, the row unchanged', async () => {
    const m = msg('agent@forwarder.example.com', [pdfPart('2')], { uidvalidity: 7, uid: 4000 });
    const r1 = await record(BOX, m);
    const imp = await record(BOX, Object.assign({}, m, { from: 'stranger3@unknown.example.com', uid: 4001 }));
    const copy = await record(BOX, Object.assign({}, m, { uid: 4002 }));
    const row = await msgRow(r1.message_id);
    const same = await record(BOX, Object.assign({}, m));
    return (r1.fetch.length === 1 && imp.verdict === 'dup' && J(imp.fetch) === '[]' && copy.verdict === 'dup' && J(copy.fetch) === '[]'
      && Number(row.uid) === 4000 && row.from_norm === 'agent@forwarder.example.com' && same.fetch.length === 1) || J({ imp, copy, uid: row.uid, same });
  });
  await check('the skip reasons are kept (never silent): the function\'s reasons, a part far too large, more than 20 kept files (too_many); a message with nothing to take in → no_files', async () => {
    const parts = [pdfPart('2', { skip: 'inline', name: 'logo.png', mime: 'image/png' }), pdfPart('3', { skip: 'tnef', name: 'winmail.dat' }),
      pdfPart('4', { size: 50000000 })];
    for (let i = 0; i < 21; i++) parts.push(pdfPart('5.' + (i + 1)));
    const r = await record(BOX, msg('agent@forwarder.example.com', parts));
    const ps = await q(`SELECT part_no, state, skip_reason FROM public.tx_mail_parts WHERE message_id = $1 ORDER BY created_at, part_no`, [r.message_id]);
    const by = Object.fromEntries(ps.map(p => [p.part_no, p.skip_reason || p.state]));
    const nf = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2', { skip: 'type', name: 'a.zip' })]));
    const none = await record(BOX, msg('agent@forwarder.example.com', []));
    return (by['2'] === 'inline' && by['3'] === 'tnef' && by['4'] === 'size' && ps.filter(p => p.state === 'pending').length === 20 && by['5.21'] === 'too_many'
      && r.fetch.length === 20 && nf.verdict === 'no_files' && (await msgRow(nf.message_id)).state === 'no_files' && none.verdict === 'no_files') || J({ by, r: r.fetch.length, nf });
  });
  await check('record refuses: a bad key, an unknown skip code, a bad part number / a repeated one, more than 50 parts, a bad DMARC value, unknown keys, a bad date', async () => {
    const c = {
      key: await code(() => record(BOX, msg('a@b.example.com', [], { message_key: 'whatever' }))),
      skip: await code(() => record(BOX, msg('a@b.example.com', [pdfPart('2', { skip: 'virus' })]))),
      no: await code(() => record(BOX, msg('a@b.example.com', [pdfPart('2;DROP')]))),
      rep: await code(() => record(BOX, msg('a@b.example.com', [pdfPart('2'), pdfPart('2')]))),
      many: await code(() => record(BOX, msg('a@b.example.com', Array.from({ length: 51 }, (_, i) => pdfPart(String(i + 1)))))),
      dm: await code(() => record(BOX, msg('a@b.example.com', [], { dmarc: 'maybe' }))),
      tg: await code(() => q(`UPDATE public.tx_mail_messages SET sender_basis = 'friend' WHERE id = (SELECT id FROM public.tx_mail_messages LIMIT 1)`)),
      k: await code(() => record(BOX, msg('a@b.example.com', [], { body: 'x' }))),
      d: await code(() => record(BOX, msg('a@b.example.com', [], { received_at: 'yesterday-ish' })))
    };
    return (c.key === 'MRS_INVALID message_key' && c.skip === 'MRS_INVALID skip' && c.no === 'MRS_INVALID part_no' && c.rep === 'MRS_INVALID part_no'
      && c.many === 'MRS_INVALID parts' && c.dm === 'MRS_INVALID dmarc' && c.tg === 'MRS_INVALID sender_basis' && /MRS_INVALID/.test(c.k) && c.d === 'MRS_INVALID received_at') || J(c);
  });
}

/* ================================================================== 7. begin / finish / fail */
let ACC;   // an accepted message with parts 2, 3, 4, 5
async function secFiles() {
  section('7. begin_file / finish_file / part_fail: the same inbox pipeline');
  ACC = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3'), pdfPart('4'), pdfPart('5', { name: 'sheet.xlsx' })],
    { subject: 'تجريبي — مستندات الشحنة' }));
  const pid = no => ACC.fetch.find(f => f.part_no === no).part_id;
  let first;
  await check('begin: a new file → upload to <org>/inbox/<item>/<safe name>; the inbox row: source email, via mailbox, created_by = the box, the box\'s branch, meta.mail {from, subject, received_at, message_key, dmarc, sender, mailbox}, no msg attachment', async () => {
    const s1 = sha();
    first = await begin(pid('2'), { name: 'فاتورة تجارية.pdf', mime: 'application/pdf', size: 4321, sha256: s1 });
    const it = await itemRow(first.item_id);
    const pt = await partRow(pid('2'));
    const mm = it.meta.mail || {};
    return (first.ok && first.action === 'upload' && first.storage_path === A + '/inbox/' + first.item_id + '/_.pdf' && it.source === 'email' && it.via === 'mailbox'
      && it.created_by === BOX && it.branch_id === JED && it.state === 'registered' && it.msg_attachment_id === null && it.name === 'فاتورة تجارية.pdf'
      && mm.from === 'agent@forwarder.example.com' && mm.subject === 'تجريبي — مستندات الشحنة' && mm.message_key && mm.dmarc === 'pass' && mm.sender === 'rule'
      && mm.mailbox === MAILBOX && mm.received_at && Buffer.byteLength(J(it.meta)) <= 20480 && pt.inbox_item_id === first.item_id && pt.sha256 === s1
      && pt.state === 'pending' && pt.taken_at) || J({ first, it, pt });
  });
  await check('begin again (a lost answer) → the same item, upload again; finish before the object exists → MRS_INBOX_NOT_STORED; after the upload → queued, the part stored', async () => {
    const again = await begin(pid('2'), { name: 'x.pdf', mime: 'application/pdf', size: 4321, sha256: sha() });
    const none = await code(() => finish(pid('2')));
    await putObject(first.storage_path, 4321);
    const f = await finish(pid('2'));
    const f2 = await finish(pid('2'));
    const pt = await partRow(pid('2'));
    const it = await itemRow(first.item_id);
    return (again.item_id === first.item_id && again.action === 'upload' && none === 'MRS_INBOX_NOT_STORED' && f.ok && f.state === 'queued' && f2.state === 'queued'
      && pt.state === 'stored' && it.stored_at) || J({ again, none, f, pt });
  });
  await check('finish refuses an object of another size (MRS_INVALID size_bytes) — the declared size must match the bytes', async () => {
    const b = await begin(pid('3'), { name: 'b.pdf', mime: 'application/pdf', size: 5000, sha256: sha() });
    await putObject(b.storage_path, 4999);
    const c = await code(() => finish(pid('3')));
    return (b.action === 'upload' && c === 'MRS_INVALID size_bytes') || J({ b, c });
  });
  await check('the same bytes twice in one message while the shared row has no bytes yet → the second part waits on that row (upload, pending), never a duplicate of nothing', async () => {
    const s = (await partRow(pid('3'))).sha256;
    const d = await begin(pid('4'), { name: 'b-copy.pdf', mime: 'application/pdf', size: 5000, sha256: s });
    const pt = await partRow(pid('4'));
    return (d.action === 'upload' && d.reason === 'same_message' && d.item_id === (await partRow(pid('3'))).inbox_item_id && pt.state === 'pending'
      && pt.inbox_item_id === d.item_id && pt.taken_at === null) || J({ d, pt });
  });
  await check('the same bytes twice: the first part failing three times does not lose the file — the second uploads the shared row; once stored, a third copy is a duplicate; the message is done, not failed', async () => {
    const m = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3'), pdfPart('4')]));
    const [p2, p3, p4] = m.fetch.map(f => f.part_id);
    const S = sha();
    const b2 = await begin(p2, { name: 's.pdf', mime: 'application/pdf', size: 1234, sha256: S });
    const b3 = await begin(p3, { name: 's2.pdf', mime: 'application/pdf', size: 1234, sha256: S });
    for (let i = 0; i < 3; i++) await partFail(p2, 'upload_failed');
    const mid = (await msgRow(m.message_id)).state;
    await putObject(b3.storage_path, 1234);
    const f3 = await finish(p3);
    const b4 = await begin(p4, { name: 's3.pdf', mime: 'application/pdf', size: 1234, sha256: S });
    const rows = await Promise.all([p2, p3, p4].map(partRow));
    const mm = await msgRow(m.message_id);
    return (b3.action === 'upload' && b3.item_id === b2.item_id && mid === 'accepted' && f3.state === 'queued' && b4.action === 'duplicate'
      && J(rows.map(r => r.state)) === J(['failed', 'stored', 'duplicate']) && mm.state === 'done') || J({ b3, mid, f3, b4, rows: rows.map(r => r.state), mm: mm.state });
  });
  await check('a file hidden by the staff before its bytes were stored (inbox_hide): begin again → skipped hidden (never left pending); finish → skipped hidden, never stored', async () => {
    const m = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3')]));
    const [p2, p3] = m.fetch.map(f => f.part_id);
    const b2 = await begin(p2, { name: 'h2.pdf', mime: 'application/pdf', size: 1111, sha256: sha() });
    const b3 = await begin(p3, { name: 'h3.pdf', mime: 'application/pdf', size: 1112, sha256: sha() });
    await rpc('jed', `SELECT public.inbox_hide($1, $2) r`, [b2.item_id, 'تجريبي — ملف خاطئ']);
    await rpc('jed', `SELECT public.inbox_hide($1, $2) r`, [b3.item_id, 'تجريبي — ملف خاطئ']);
    const again = await begin(p2, { name: 'h2.pdf', mime: 'application/pdf', size: 1111, sha256: sha() });
    await putObject(b3.storage_path, 1112);
    const f3 = await finish(p3);
    const r2 = await partRow(p2), r3 = await partRow(p3);
    const ro = await runOpen();
    await close(BOX, {});
    const i3 = await itemRow(b3.item_id);
    return (again.action === 'skipped' && again.reason === 'hidden' && r2.state === 'skipped' && r2.skip_reason === 'hidden' && f3.state === 'skipped'
      && r3.state === 'skipped' && r3.skip_reason === 'hidden' && i3.stored_at === null && !ro.retry_parts.some(x => x.part_id === p2 || x.part_id === p3)
      && (await msgRow(m.message_id)).state === 'done') || J({ again, f3, r2: [r2.state, r2.skip_reason], r3: [r3.state, r3.skip_reason], i3: i3.stored_at });
  });
  await check('a type the documents bucket refuses (decided by the sniffed bytes) → skipped type, no inbox row; an xlsx → attachment (not read)', async () => {
    const m2 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2', { name: 'x.gif', mime: 'image/gif' }), pdfPart('3', { name: 'sheet.xlsx' })]));
    const before = await num(`SELECT count(*) n FROM public.inbox_items`);
    const g = await begin(m2.fetch[0].part_id, { name: 'x.gif', mime: 'image/gif', size: 900, sha256: sha() });
    const after = await num(`SELECT count(*) n FROM public.inbox_items`);
    const x = await takeFile(m2.fetch[1].part_id, { name: 'sheet.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const pt = await partRow(m2.fetch[0].part_id);
    const mm = await msgRow(m2.message_id);
    return (g.action === 'skipped' && g.reason === 'type' && before === after && pt.state === 'skipped' && pt.skip_reason === 'type'
      && x.fin.state === 'attachment' && mm.state === 'done') || J({ g, x, pt, mm: mm.state });
  });
  await check('bytes already in the inbox from a manual drop → a duplicate pointer row (no upload); bytes already a live document of a live transaction → known (no upload)', async () => {
    const s = sha();
    const man = (await rpc('jed', `SELECT public.inbox_register_files($1, $2) r`, [A, { via: 'drop', files: [{ name: 'm.pdf', size: 700, sha256: s, mime: 'application/pdf' }] }]))[0];
    await putObject(man.storage_path, 700);
    await rpc('jed', `SELECT public.inbox_mark_stored($1) r`, [man.item_id]);
    const tx = (await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, bl_number) VALUES ($1, $2, $3, 'import', 'sea', 'TESTBLEML1') RETURNING id`, [A, JED, CL_T])).id;
    const ks = sha(), docId = crypto.randomUUID();
    await q(`INSERT INTO public.documents (id, org_id, transaction_id, kind, storage_path, sha256, original_name, size_bytes, uploaded_by)
             VALUES ($1, $2, $3, 'other', $4, $5, 'k.pdf', 800, $6)`, [docId, A, tx, A + '/' + tx + '/' + docId + '/k.pdf', ks, U.jed]);
    const m3 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3')]));
    const d = await begin(m3.fetch[0].part_id, { name: 'm.pdf', mime: 'application/pdf', size: 700, sha256: s });
    const k = await begin(m3.fetch[1].part_id, { name: 'k.pdf', mime: 'application/pdf', size: 800, sha256: ks });
    const di = await itemRow(d.item_id), ki = await itemRow(k.item_id);
    return (d.action === 'duplicate' && di.state === 'duplicate' && di.dup_of === man.item_id && di.created_by === BOX && di.source === 'email'
      && k.action === 'known' && ki.state === 'known' && ki.known_document_id === docId && (await msgRow(m3.message_id)).state === 'done') || J({ d, k, di, ki });
  });
  await check('a manual registration whose upload never finished is handed over to the e-mail (created_by = the box) and the reverse — never a duplicate of a file with no bytes', async () => {
    const s = sha();
    const man = (await rpc('jed', `SELECT public.inbox_register_files($1, $2) r`, [A, { via: 'paste', files: [{ name: 'h.pdf', size: 600, sha256: s }] }]))[0];
    const m4 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const b = await begin(m4.fetch[0].part_id, { name: 'h.pdf', mime: 'application/pdf', size: 600, sha256: s });
    const it = await itemRow(man.item_id);
    const back = (await rpc('jed', `SELECT public.inbox_register_files($1, $2) r`, [A, { via: 'paste', files: [{ name: 'h.pdf', size: 600, sha256: s }] }]))[0];
    const it2 = await itemRow(man.item_id);
    return (b.item_id === man.item_id && b.action === 'upload' && it.created_by === BOX && it.via === 'mailbox' && it.meta.mail && back.item_id === man.item_id
      && back.again === true && it2.created_by === U.jed) || J({ b, it: [it.created_by, it.via], back, it2: it2.created_by });
  });
  await check('an earlier reading of the same bytes is reused (never read twice); its meta is kept and meta.mail added', async () => {
    const s = sha();
    const usage = (await one(`INSERT INTO app.ai_usage (org_id, user_id, purpose, status, model, reserved_usd, cost_usd, input_tokens, output_tokens, settled_at)
                              VALUES ($1, $2, 'doc_extract', 'ok', 'claude-opus-5-5', 0.48, 0.01, 10, 10, now()) RETURNING id`, [A, U.jed])).id;
    const ext = (await one(`INSERT INTO public.document_extractions (org_id, transaction_id, doc_type, source_name, source_sha256, engine, languages, raw_text,
                              extracted_fields, line_items, created_by, ai_usage_id, ai_detail)
                            VALUES ($1, NULL, 'packing_list', 'p.pdf', $2, 'claude-opus-5-5', 'auto', 'x', '{}', '[]', $3, $4, $5) RETURNING id`,
      [A, s, U.jed, usage, J({ prompt_version: 'ai-doc-v3', doc_type: 'packing_list', fields: [], warnings: [] })])).id;
    const m5 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const t = await takeFile(m5.fetch[0].part_id, { sha: s, size: 1500 });
    const it = await itemRow(t.begin.item_id);
    return (t.fin.state === 'ready' && it.kind_source === 'reused' && it.extraction_id === ext && it.meta.mail && it.meta.mail.sender === 'rule') || J({ t, it });
  });
  await check('part_fail: attempts + 1 with a fixed code; the third failure leaves the part failed and the message failed (nothing else taken)', async () => {
    const m6 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const p = m6.fetch[0].part_id;
    const f1 = await partFail(p, 'fetch_timeout');
    const ro = await runOpen();
    const listed = ro.retry_parts.some(x => x.part_id === p && x.part_no === '2' && x.message_key);
    await close(BOX, {});
    const f2 = await partFail(p, 'upload_failed');
    const f3 = await partFail(p, 'upload_failed');
    const f4 = await partFail(p, 'upload_failed');
    const pt = await partRow(p);
    const bad = await code(() => partFail(p, 'Has Spaces'));
    return (f1.attempts === 1 && f1.state === 'pending' && listed && f2.attempts === 2 && f3.attempts === 3 && f3.state === 'failed' && f4.state === 'failed'
      && f4.attempts === 3 && pt.last_error === 'upload_failed' && (await msgRow(m6.message_id)).state === 'failed' && bad === 'MRS_INVALID code') || J({ f1, f3, f4, listed, bad });
  });
  await check('part_fail with a code that can never succeed (magic_mismatch / size / empty): skipped at once with that reason; retry_parts carry message_id_hdr', async () => {
    const m7 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3'), pdfPart('4'), pdfPart('5')], { message_id_hdr: '<final-skip@sender.example.com>' }));
    const ids = m7.fetch.map(x => x.part_id);
    const ro = await runOpen();
    const hdr = ro.retry_parts.filter(x => ids.includes(x.part_id)).every(x => x.message_id_hdr === '<final-skip@sender.example.com>');
    await close(BOX, {});
    const a = await partFail(ids[0], 'magic_mismatch');
    const b = await partFail(ids[1], 'size');
    const c = await partFail(ids[2], 'empty');
    const d = await partFail(ids[3], 'gone');
    const mid = (await msgRow(m7.message_id)).state;
    await partFail(ids[3], 'gone'); await partFail(ids[3], 'gone');   // settle the last part (failed) so later checks see no stray pending part
    const rows = await Promise.all(ids.map(partRow));
    return (hdr && a.state === 'skipped' && b.state === 'skipped' && c.state === 'skipped' && d.state === 'pending'
      && rows[0].skip_reason === 'magic_mismatch' && rows[1].skip_reason === 'size' && rows[2].skip_reason === 'empty' && rows[3].skip_reason === null
      && rows[3].state === 'failed' && mid === 'accepted' && (await msgRow(m7.message_id)).state === 'failed') || J({ hdr, a, b, c, d, rows: rows.map(r => [r.state, r.skip_reason]) });
  });
  await check('the storage quota of the plan applies before any upload (MRS_PLAN_LIMIT storage_mb); the part stays pending (the worker reports part_fail)', async () => {
    const used = await num(`SELECT coalesce(sum(value), 0) n FROM public.org_usage_counters WHERE org_id = $1 AND metric = 'storage_bytes'`, [A]);
    const pend = await num(`SELECT coalesce(sum(size_bytes), 0) n FROM public.inbox_items WHERE org_id = $1 AND stored_at IS NULL AND hidden_at IS NULL AND dup_of IS NULL AND known_document_id IS NULL`, [A]);
    const mb = Math.ceil((used + pend) / 1048576) + 1;
    const saved = await one(`SELECT org_id, limit_overrides FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    await q(`INSERT INTO public.org_subscriptions (org_id, plan_code, status, period_start, limit_overrides) VALUES ($1, 'pilot', 'active', current_date, $2)
             ON CONFLICT (org_id) DO UPDATE SET limit_overrides = EXCLUDED.limit_overrides`, [A, J({ storage_mb: mb })]);
    const m7 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const big = await code(() => begin(m7.fetch[0].part_id, { name: 'huge.pdf', mime: 'application/pdf', size: 2 * 1048576, sha256: sha() }));
    if (saved) await q(`UPDATE public.org_subscriptions SET limit_overrides = $2 WHERE org_id = $1`, [A, J(saved.limit_overrides)]);
    else await q(`DELETE FROM public.org_subscriptions WHERE org_id = $1`, [A]);
    const pt = await partRow(m7.fetch[0].part_id);
    return (big === 'MRS_PLAN_LIMIT storage_mb' && pt.state === 'pending' && pt.inbox_item_id === null) || J({ big, pt });
  });
  await check('begin refuses: a bad hash, a size of 0, unknown keys; a part of a held message → MRS_TXMAIL_STATE', async () => {
    const m8 = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3'), pdfPart('4')]));
    const h = await record(BOX, msg('nobody9@unknown.example.com', [pdfPart('2')]));
    const hp = (await one(`SELECT id FROM public.tx_mail_parts WHERE message_id = $1`, [h.message_id])).id;
    const c = {
      sha: await code(() => begin(m8.fetch[0].part_id, { name: 'a.pdf', mime: 'application/pdf', size: 10, sha256: 'abc' })),
      size: await code(() => begin(m8.fetch[1].part_id, { name: 'a.pdf', mime: 'application/pdf', size: 0, sha256: sha() })),
      key: await code(() => begin(m8.fetch[2].part_id, { name: 'a.pdf', mime: 'application/pdf', size: 10, sha256: sha(), path: '../x' })),
      held: await code(() => begin(hp, { name: 'a.pdf', mime: 'application/pdf', size: 10, sha256: sha() }))
    };
    return (c.sha === 'MRS_INVALID sha256' && c.size === 'MRS_INVALID size' && /MRS_INVALID/.test(c.key) && c.held === 'MRS_TXMAIL_STATE held') || J(c);
  });
  await check('the daily limit: record skips beyond the files left today (daily_cap); begin re-checks it; run_open reports the files left', async () => {
    const taken = await num(`SELECT count(*) n FROM public.tx_mail_parts WHERE taken_at IS NOT NULL AND state IN ('pending','stored')`);
    const pendingAcc = await num(`SELECT count(*) n FROM public.tx_mail_parts p JOIN public.tx_mail_messages m ON m.id = p.message_id
                                   WHERE m.state IN ('accepted','released') AND p.state = 'pending' AND p.inbox_item_id IS NULL`);
    await boxSave('admin', { daily_cap: taken + pendingAcc + 1 });
    const r = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3')]));
    const ps = await q(`SELECT part_no, state, skip_reason FROM public.tx_mail_parts WHERE message_id = $1 ORDER BY part_no`, [r.message_id]);
    const ro = await runOpen();
    await close(BOX, {});
    await boxSave('admin', { daily_cap: taken });
    const late = (ACC.fetch.find(f => f.part_no === '5') || {}).part_id;
    const b = await begin(late, { name: 'late.pdf', mime: 'application/pdf', size: 321, sha256: sha() });
    await boxSave('admin', { daily_cap: 300 });
    const failedTaken = await num(`SELECT count(*) n FROM public.tx_mail_parts WHERE taken_at IS NOT NULL AND state IN ('failed','duplicate','known')`);
    return (r.fetch.length === 1 && ps[0].state === 'pending' && ps[1].skip_reason === 'daily_cap' && ro.daily_left === pendingAcc + 1 && b.action === 'skipped' && b.reason === 'daily_cap'
      && failedTaken > 0) || J({ r, ps, ro: ro.daily_left, b, failedTaken });
  });
}

/* ================================================================== 8. off blocks every write */
async function secOff() {
  section('8. a box turned off blocks every worker write');
  await check('off: record / begin / finish / part_fail / close answer {ok:false, code:off} and write nothing; on again they work', async () => {
    const m = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2'), pdfPart('3')]));
    const p1 = m.fetch[0].part_id, p2 = m.fetch[1].part_id;
    const b1 = await begin(p1, { name: 'o.pdf', mime: 'application/pdf', size: 999, sha256: sha() });
    await putObject(b1.storage_path, 999);
    await runOpen();
    await setOn('jed', { on: false, reason: 'إيقاف فوري' });
    const snap = async () => J({
      m: await num(`SELECT count(*) n FROM public.tx_mail_messages`), p: (await q(`SELECT state, attempts, inbox_item_id FROM public.tx_mail_parts WHERE id = ANY($1) ORDER BY id`, [[p1, p2]])),
      i: await num(`SELECT count(*) n FROM public.inbox_items`), s: (await itemRow(b1.item_id)).stored_at, box: (await boxRow()).last_uid });
    const before = await snap();
    const r = [await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')])), await begin(p2, { name: 'p.pdf', mime: 'application/pdf', size: 10, sha256: sha() }),
      await finish(p1), await partFail(p2, 'fetch_timeout'), await close(BOX, { uidvalidity: 7, last_uid: 999 })];
    const after = await snap();
    const lease = (await boxRow()).lease_until;
    await setOn('admin', { on: true });
    const f = await finish(p1);
    await q(`UPDATE public.tx_mail_box SET lease_until = NULL WHERE id = $1`, [BOX]);
    return (r.every(x => x.ok === false && x.code === 'off') && before === after && lease === null && f.state === 'queued') || J({ r, before, after });
  });
}

/* ================================================================== 9. release / ignore / lists */
async function secStaff() {
  section('9. «استلام» / «تجاهل», the lists, another org');
  let H1, H2;
  await check('the held list (a triage role): sender, subject, date, the files with types; a supervisor / org B / a portal client refused', async () => {
    H1 = await record(BOX, msg('newsender@unknown-co.example.com', [pdfPart('2'), pdfPart('3', { name: 'صورة.jpg', mime: 'image/jpeg' })], { subject: 'تجريبي — <img src=x onerror=alert(1)>' }));
    H2 = await record(BOX, msg('another@unknown-co.example.com', [pdfPart('2')]));
    const l = await list('jed', { state: 'held' });
    const h = l.find(x => x.id === H1.message_id);
    const c = { sup: await code(() => list('sup', { state: 'held' })), b: await code(() => list('staffB', { state: 'held' })),
      p: await code(() => list('portal', { state: 'held' })), bad: await code(() => list('jed', { state: 'everything' })) };
    return (h && h.from === 'newsender@unknown-co.example.com' && h.subject === 'تجريبي — <img src=x onerror=alert(1)>' && h.parts.length === 2 && h.parts[1].mime === 'image/jpeg'
      && h.state === 'held' && l.every(x => x.state === 'held') && c.sup === 'MRS_FORBIDDEN role' && c.b === 'MRS_FORBIDDEN role' && c.p === 'MRS_FORBIDDEN role'
      && c.bad === 'MRS_INVALID state') || J({ h, c });
  });
  await check('box_get counts today and every held message (the menu badge)', async () => {
    const g = await boxGet('jed');
    const held = await num(`SELECT count(*) n FROM public.tx_mail_messages WHERE org_id = $1 AND state = 'held'`, [A]);
    return (g.today.held === held && held >= 2 && g.today.received > 0 && g.today.stored > 0 && g.today.skipped > 0 && g.today.failed > 0
      && g.senders.some(s => s.value === '@shipping-line.example.com' && s.rule === 'allow')) || J(g.today);
  });
  await check('«استلام» (a triage role): released; run_open lists it; record again (dup) returns its files; the files carry sender «released»; idempotent', async () => {
    const r = await release('jed', { message_id: H1.message_id });
    const r2 = await release('jed', { message_id: H1.message_id });
    const ro = await runOpen();
    const listed = ro.released.some(x => x.message_id === H1.message_id && x.message_key);
    await close(BOX, {});
    const hr = await msgRow(H1.message_id);
    const d = await record(BOX, { message_key: hr.message_key, from: hr.from_norm, uidvalidity: Number(hr.uidvalidity), uid: Number(hr.uid) });
    const t = await takeFile(d.fetch[0].part_id, {});
    const it = await itemRow(t.begin.item_id);
    const row = await msgRow(H1.message_id);
    return (r.ok && r.state === 'released' && r2.state === 'released' && listed && d.verdict === 'dup' && d.fetch.length === 2 && it.meta.mail.sender === 'released'
      && row.released_by === U.jed) || J({ r, listed, d, it: it.meta });
  });
  await check('«استلام والسماح دائمًا»: an org admin only (staff → MRS_FORBIDDEN always_allow); it adds an allow rule for the exact address', async () => {
    const c = await code(() => release('jed', { message_id: H2.message_id, always_allow: true }));
    const r = await release('admin', { message_id: H2.message_id, always_allow: true });
    const rule = await one(`SELECT * FROM public.tx_mail_senders WHERE org_id = $1 AND value_norm = 'another@unknown-co.example.com' AND hidden_at IS NULL`, [A]);
    const next = await record(BOX, msg('another@unknown-co.example.com', [pdfPart('2')]));
    return (c === 'MRS_FORBIDDEN always_allow' && r.state === 'released' && rule && rule.rule === 'allow' && rule.kind === 'address' && next.verdict === 'accept') || J({ c, r, rule, next });
  });
  await check('a deny rule added after the message was held / accepted wins: «استلام» refused (MRS_TXMAIL_STATE denied); a released or accepted message gets nothing more fetched (skipped denied)', async () => {
    const h = await record(BOX, msg('later@blocked-later.example.com', [pdfPart('2')]));
    const h0 = await record(BOX, msg('other@blocked-later.example.com', [pdfPart('2')]));
    const acc = await record(BOX, msg('agent2@forwarder2.example.com', [pdfPart('2'), pdfPart('3')], { dmarc: 'none' }));
    await senderSave('admin', { kind: 'domain', value: 'forwarder2.example.com', rule: 'allow' });
    const acc2 = await record(BOX, msg('agent2@forwarder2.example.com', [pdfPart('2'), pdfPart('3')], { dmarc: 'none' }));
    const rel = await release('jed', { message_id: h.message_id });
    await senderSave('admin', { kind: 'domain', value: 'blocked-later.example.com', rule: 'deny' });
    await senderSave('admin', { kind: 'domain', value: 'forwarder2.example.com', rule: 'deny' });
    const c = await code(() => release('jed', { message_id: h0.message_id }));
    const h0row = await msgRow(h0.message_id);
    const hr = await msgRow(h.message_id);
    const d = await record(BOX, { message_key: hr.message_key, from: hr.from_norm, uidvalidity: Number(hr.uidvalidity), uid: Number(hr.uid) });
    const b = await begin(acc2.fetch[0].part_id, { name: 'z.pdf', mime: 'application/pdf', size: 77, sha256: sha() });
    const parts = await q(`SELECT state, skip_reason FROM public.tx_mail_parts WHERE message_id = $1`, [h.message_id]);
    const id = (await one(`SELECT id FROM public.tx_mail_senders WHERE value_norm = 'forwarder2.example.com' AND hidden_at IS NULL`)).id;
    await rpc('admin', `SELECT public.tx_mail_sender_hide($1, $2) r`, [A, id]);
    return (acc.verdict === 'held' && acc2.verdict === 'accept' && rel.state === 'released' && c === 'MRS_TXMAIL_STATE denied' && h0row.state === 'held' && d.verdict === 'dup' && J(d.fetch) === '[]'
      && (await msgRow(h.message_id)).state === 'denied' && parts.every(p => p.state === 'skipped' && p.skip_reason === 'denied')
      && b.action === 'skipped' && b.reason === 'denied') || J({ acc, acc2, rel, c, d, b, parts });
  });
  await check('«تجاهل»: hidden, never deleted (the row and its parts stay; nothing fetched); idempotent; a done message cannot be ignored or released', async () => {
    const h = await record(BOX, msg('ignored@unknown-co.example.com', [pdfPart('2')]));
    const r = await ignore('jed', h.message_id);
    const r2 = await ignore('jed', h.message_id);
    const row = await msgRow(h.message_id);
    const parts = await num(`SELECT count(*) n FROM public.tx_mail_parts WHERE message_id = $1`, [h.message_id]);
    const d = await record(BOX, { message_key: row.message_key });
    const done = (await one(`SELECT id FROM public.tx_mail_messages WHERE org_id = $1 AND state = 'done' LIMIT 1`, [A])).id;
    const c1 = await code(() => ignore('jed', done));
    const c2 = await code(() => release('jed', { message_id: done }));
    return (r.state === 'ignored' && r2.state === 'ignored' && row.state === 'ignored' && row.ignored_by === U.jed && parts === 1 && J(d.fetch) === '[]'
      && c1 === 'MRS_TXMAIL_STATE done' && c2 === 'MRS_TXMAIL_STATE done') || J({ r, row: row.state, d, c1, c2 });
  });
  await check('another org: org B staff cannot release / ignore an org-A message (MRS_FORBIDDEN / MRS_NOT_FOUND) nor read the card; org B lists nothing of org A', async () => {
    const h = await record(BOX, msg('cross@unknown-co.example.com', [pdfPart('2')]));
    const c = {
      rel: await code(() => release('staffB', { message_id: h.message_id })),
      relOwn: await code(() => release('staffB', { message_id: h.message_id }, B)),
      ign: await code(() => ignore('staffB', h.message_id, B)),
      get: await code(() => boxGet('staffB', A))
    };
    const l = await list('staffB', { state: 'all' }, B);
    return (c.rel === 'MRS_FORBIDDEN role' && c.relOwn === 'MRS_NOT_FOUND message' && c.ign === 'MRS_NOT_FOUND message' && c.get === 'MRS_FORBIDDEN role'
      && l.length === 0 && (await msgRow(h.message_id)).state === 'held') || J({ c, l: l.length });
  });
  await check('the problems list: today\'s parts not taken in (skipped / failed) with their reason; all: the day\'s messages', async () => {
    const p = await list('jed', { state: 'problems' });
    const all = await list('jed', { state: 'all', limit: 200 });
    const reasons = new Set([].concat(...p.map(x => x.parts.map(y => y.skip_reason || y.state))));
    return (p.length > 0 && p.every(x => x.parts.every(y => y.state === 'skipped' || y.state === 'failed')) && reasons.has('type') && reasons.has('failed')
      && reasons.has('inline') && !reasons.has('denied') && all.length > p.length) || J({ p: p.length, reasons: [...reasons], all: all.length });
  });
}

/* ================================================================== 10. the e-mail rows in «الوارد اليوم» */
async function secInbox() {
  section('10. the e-mail rows in «الوارد اليوم»; the conversion lists; the test-data cleanup');
  await check('inbox_list source email shows the e-mail rows (created_by_name null → the page shows «إيميل المعاملات»; meta.mail; the box\'s branch); the reading queue claims them like any file', async () => {
    const l = await rpc('jed', `SELECT public.inbox_list($1, $2) r`, [A, { source: 'email', limit: 200 }]);
    const it = l.items[0];
    const c = await rpc('jed', `SELECT public.inbox_claim($1, $2) r`, [A, { n: 3 }]);
    const ids = new Set(l.items.map(x => x.id));
    return (l.items.length > 0 && l.items.every(x => x.source === 'email' && x.via === 'mailbox' && x.created_by_name === null && x.meta.mail && x.branch_id === JED)
      && it.created_by && c.files.some(f => ids.has(f.item_id))) || J({ n: l.items.length, it, c });
  });
  await check('a DMM staff member does not see the JED e-mail rows (branch scope of the inbox, unchanged)', async () => {
    await q(`INSERT INTO auth.users (id, email) VALUES ('7e5f0000-0000-4000-8000-000000000010', 'dmm@eml.example.com')`);
    await q(`INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES ('7e5f0000-0000-4000-8000-000000000010', $1, $2, 'clearance_staff')`, [A, DMM]);
    U.dmm = '7e5f0000-0000-4000-8000-000000000010';
    const l = await rpc('dmm', `SELECT public.inbox_list($1, $2) r`, [A, { source: 'email', limit: 200 }]);
    return l.items.length === 0 || 'dmm sees ' + l.items.length;
  });
  await check('app.convert_delete_tables lists tx_mail_parts and tx_mail_messages before inbox_items; convert_keep_tables keeps the box and the sender rules; every org-scoped table classified', async () => {
    const t = (await one(`SELECT app.convert_delete_tables() t`)).t;
    const keep = (await one(`SELECT app.convert_keep_tables() k`)).k;
    const all = (await q(`SELECT 'public.' || relname n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
                           AND EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = relname AND c.column_name = 'org_id')`)).map(x => x.n);
    const un = all.filter(x => !t.includes(x) && !keep.includes(x) && x !== 'public.organizations');
    return (t.indexOf('public.tx_mail_parts') >= 0 && t.indexOf('public.tx_mail_parts') < t.indexOf('public.tx_mail_messages')
      && t.indexOf('public.tx_mail_messages') < t.indexOf('public.inbox_items') && keep.includes('public.tx_mail_box') && keep.includes('public.tx_mail_senders')
      && un.length === 0) || J({ un });
  });
  await check('the test-data cleanup still runs with e-mail rows present (a part pointing at a removed test inbox row goes with it); the mailbox and its messages stay', async () => {
    // a test inbox file (a TESTBL number in its reading) that came by e-mail
    const m = await record(BOX, msg('agent@forwarder.example.com', [pdfPart('2')]));
    const t = await takeFile(m.fetch[0].part_id, { name: 'TESTBL.pdf', mime: 'image/png' });
    await q(`UPDATE public.inbox_items SET meta = meta || '{"numbers":{"bls":["TESTBLEML9"],"containers":[],"declarations":[]}}' WHERE id = $1`, [t.begin.item_id]);
    await q(`UPDATE public.organizations SET slug = 'marsa' WHERE id = $1`, [A]);
    const msgs = await num(`SELECT count(*) n FROM public.tx_mail_messages`);
    await db.exec('BEGIN');
    let err = null, after;
    try {
      await db.exec(`SELECT set_config('marsa.cleanup_allow_external', 'yes', true)`);
      await q(`UPDATE public.transactions SET bl_number = 'EMLREAL' || upper(substr(md5(id::text), 1, 8)) WHERE bl_number LIKE 'TESTBL%' AND client_id <> $1`, [CL_T]);
      await q(`UPDATE public.bills_of_lading b SET bl_number = 'EMLREAL' || upper(substr(md5(b.id::text), 1, 8)) WHERE b.bl_number LIKE 'TESTBL%'
                 AND EXISTS (SELECT 1 FROM public.transaction_bls x JOIN public.transactions t ON t.id = x.transaction_id WHERE x.bl_id = b.id AND t.client_id <> $1)`, [CL_T]);
      await db.exec(fs.readFileSync(path.join(SUPA, 'seed', 'test_data_cleanup.sql'), 'utf8'));
      after = { item: await num(`SELECT count(*) n FROM public.inbox_items WHERE id = $1`, [t.begin.item_id]),
        box: await num(`SELECT count(*) n FROM public.tx_mail_box WHERE id = $1`, [BOX]), msgs: await num(`SELECT count(*) n FROM public.tx_mail_messages`) };
    } catch (e) { err = errText(e); } finally { await db.exec('ROLLBACK'); }
    return (!err && after.item === 0 && after.box === 1 && after.msgs === msgs) || J({ err, after, msgs });
  });
}

/* ================================================================== 11. supa.js */
async function secJs() {
  section('11. supa.js wrappers');
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');
  const want = { txMailBoxGet: 'tx_mail_box_get', txMailBoxSave: 'tx_mail_box_save', txMailSetEnabled: 'tx_mail_set_enabled',
    txMailSenderSave: 'tx_mail_sender_save', txMailSenderHide: 'tx_mail_sender_hide', txMailList: 'tx_mail_list', txMailRelease: 'tx_mail_release',
    txMailIgnore: 'tx_mail_ignore' };
  await check('supa.js: every staff RPC has its wrapper (calls its RPC through inActiveOrg, exported on MarsaApi); no wrapper for a worker RPC', () => {
    const exp = js.slice(js.lastIndexOf('txMailBoxGet: txMailBoxGet') - 20);
    const miss = Object.keys(want).filter(k => {
      const i = js.indexOf('function ' + k + '(');
      const body = i < 0 ? '' : js.slice(i, js.indexOf('\n  }\n', i));
      return i < 0 || body.indexOf("'" + want[k] + "'") < 0 || !/inActiveOrg\(o\.orgId,/.test(body) || !exp.includes(k + ': ' + k);
    });
    const worker = WORKER.filter(n => js.includes("'" + n + "'"));
    return (miss.length === 0 && worker.length === 0) || J({ miss, worker });
  });
  await check('supa.js: the payload keys of the wrappers are exactly the keys the RPCs accept (box save, set enabled, sender save, list, release)', () => {
    const s = fs.readFileSync(MIG_FILE, 'utf8');
    const rpcKeys = fn => { const i = s.indexOf('CREATE OR REPLACE FUNCTION public.' + fn + '('); const m = s.slice(i, i + 6000).match(/app\.only_keys\(p, ARRAY\[([^\]]*)\]\)/); return m ? m[1].match(/'([a-zA-Z0-9_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const jsKeys = name => { const m = js.match(new RegExp('var ' + name + ' = \\[([^\\]]*)\\];')); return m ? m[1].match(/'([a-zA-Z0-9_]+)'/g).map(x => x.replace(/'/g, '')).sort() : null; };
    const pairs = [['TXMAIL_BOX_KEYS', 'tx_mail_box_save'], ['TXMAIL_ENABLE_KEYS', 'tx_mail_set_enabled'], ['TXMAIL_SENDER_KEYS', 'tx_mail_sender_save'],
      ['TXMAIL_LIST_KEYS', 'tx_mail_list'], ['TXMAIL_RELEASE_KEYS', 'tx_mail_release']];
    const bad = pairs.filter(([a, b]) => J(jsKeys(a)) !== J(rpcKeys(b))).map(([a, b]) => ({ a, js: jsKeys(a), sql: rpcKeys(b) }));
    return bad.length === 0 || J(bad);
  });
  await check('supa.js: the wrappers map camelCase to the RPC parameters (on / reason with off needing a reason, message_id / always_allow, p_message_id, p_id); none sends a password', () => {
    const body = k => { const i = js.indexOf('function ' + k + '('); return js.slice(i, js.indexOf('\n  }\n', i)); };
    const en = body('txMailSetEnabled'), rel = body('txMailRelease'), ign = body('txMailIgnore'), hide = body('txMailSenderHide'), lst = body('txMailList');
    const all = Object.keys(want).map(body).join('\n');
    return (/on: !!o\.on/.test(en) && /MRS_NOTE_REQUIRED', 'reason'/.test(en) && /p_payload: p/.test(en)
      && /message_id: o\.messageId/.test(rel) && /always_allow = true/.test(rel) && /p_message_id: o\.messageId/.test(ign)
      && /p_id: o\.id/.test(hide) && /state: o\.state/.test(lst) && !/password|secret/i.test(all)) || 'mapping';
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
  for (const s of [secPriv, secBox, secRun, secRecord, secFiles, secOff, secStaff, secInbox, secJs]) {
    try { await s(); } catch (e) { fail('section ' + s.name + ' aborted', errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
  }
  await check('no network call was made (fetch never called)', () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
