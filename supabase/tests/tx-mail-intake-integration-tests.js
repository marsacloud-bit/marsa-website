#!/usr/bin/env node
/*
  Marsa — «إيميل المعاملات» end to end: the REAL Edge Function flow (supabase/functions/tx-mail-intake/intake-run.js and
  its three classic scripts) against the REAL SQL of 20261222000100_tx_email_intake.sql (PGlite: every tx_mail_* worker
  RPC is called as service_role, exactly with the argument names the function sends) and the loopback fake IMAP server
  (tests/lib/fake-imap-tx.js). This is the contract check between job A (SQL) and job B (Edge): the in-memory fake of
  tx-mail-intake-edge-tests.js is not involved. The staff side goes through the staff RPCs the page uses (job C).
  LOCAL TESTS ONLY. No network beyond 127.0.0.1 (fetch throws). Synthetic data only: example.com addresses, «تجريبي — »
  names, generated PDF / PNG bytes. The cron token is the one the migration generated in the test Vault stand-in.

  usage:  NODE_PATH=/path/to/node_modules node supabase/tests/tx-mail-intake-integration-tests.js [/path/to/marsa-website] [--quiet]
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
const FN = path.join(SUPA, 'functions', 'tx-mail-intake');

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-mail-intake-integration-tests'); };
if (!globalThis.crypto) globalThis.crypto = require('crypto').webcrypto;

const IMAP = require(path.join(FN, 'imap-read.js'));
const MP = require(path.join(FN, 'mail-parse.js'));
const IR = require(path.join(FN, 'intake-rules.js'));
const RUN = require(path.join(FN, 'intake-run.js'));
const FI = require(path.join(SUPA, 'tests', 'lib', 'fake-imap-tx.js'));
const DEPS = Object.assign({}, IMAP, MP, IR, RUN);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }
const errText = e => (e && (e.message + ' ' + (e.detail || ''))) || String(e);
async function check(name, fn) {
  try {
    const r = await fn();
    if (r === true) pass(name);
    else fail(name, typeof r === 'string' ? r : 'assertion false');
  } catch (e) { fail(name, 'threw: ' + errText(e) + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' | ')); }
}
const J = x => JSON.stringify(x);

/* ------------------------------------------------------------------ ids + fixtures */
const A = '0b5e0000-0000-4000-8000-000000000001';      // seed org
const JED = '0b5e0000-0000-4000-8000-000000000011';    // seed branch of A
const CL = '7e600000-0000-4000-8000-0000000000c1';
const U = { admin: '7e6f0000-0000-4000-8000-000000000001', jed: '7e6f0000-0000-4000-8000-000000000002' };
const MAILBOX = 'tx-e2e@inbox-a.example.com';
const PW = 'e2e-test-password';
const CLIENT_MAIL = 'docs@client-e2e.example.com';
const STRANGER = 'someone@unknown-e2e.example.com';
const FIXTURES = `
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    ('${U.admin}', 'admin-e2e@eml.example.com', now()), ('${U.jed}', 'jed-e2e@eml.example.com', now());
  INSERT INTO public.profiles (id, full_name) VALUES ('${U.admin}', 'admin-e2e'), ('${U.jed}', 'jed-e2e')
    ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
  INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone, email, is_active) VALUES
    ('${CL}', '${A}', 'business', 'تجريبي — عميل البريد', 'Test E2E Mail', '0509980001', '${CLIENT_MAIL}', true);
  INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
    ('${U.admin}', '${A}', NULL, 'admin'), ('${U.jed}', '${A}', '${JED}', 'clearance_staff');
`;

let db;
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
const one = async (sql, params) => (await q(sql, params))[0];
async function asRole(who, fn) {
  if (who === 'service') {
    await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);`);
  } else {
    await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [J({ sub: U[who], role: 'authenticated', aal: 'aal2' })]);
    await db.exec(`SET ROLE authenticated;`);
  }
  try { return await fn(); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
}
// a staff RPC as the page calls it
const staff = (who, sql, params) => asRole(who, () => q(sql, params)).then(r => r[0].r);

// the worker's rpc(name, args) → PostgREST-like: named arguments, the JSON result, a thrown error on failure
const SERVICE_RPCS = ['tx_mail_cron_ok', 'tx_mail_run_open', 'tx_mail_record_message', 'tx_mail_begin_file', 'tx_mail_finish_file',
  'tx_mail_part_fail', 'tx_mail_close'];
const ARG_TYPES = { p_address: 'text', p_org: 'text', p_box: 'uuid', p_msg: 'jsonb', p_part: 'uuid', p_file: 'jsonb', p_code: 'text', p_payload: 'jsonb', p_token: 'text' };
const rpcLog = [];
async function workerRpc(name, a) {
  if (!SERVICE_RPCS.includes(name)) throw new Error('unexpected rpc ' + name);
  const keys = Object.keys(a || {});
  for (const k of keys) if (!ARG_TYPES[k]) throw new Error('unknown argument ' + name + '.' + k);
  const sql = 'SELECT public.' + name + '(' + keys.map((k, i) => k + ' => $' + (i + 1) + '::' + ARG_TYPES[k]).join(', ') + ') r';
  const vals = keys.map(k => (ARG_TYPES[k] === 'jsonb' ? J(a[k]) : a[k]));
  try {
    const r = await asRole('service', () => q(sql, vals));
    rpcLog.push({ name, ok: true });
    return r[0].r;
  } catch (e) { rpcLog.push({ name, ok: false, err: e.message }); throw e; }
}
// Storage: the object the function uploads (upsert false: an existing path answers "exists")
async function upload(p, bytes, mime) {
  const has = await one(`SELECT 1 x FROM storage.objects WHERE bucket_id = 'documents' AND name = $1`, [p]);
  if (has) return { ok: false, exists: true };
  await q(`INSERT INTO storage.objects (bucket_id, name, owner, metadata) VALUES ('documents', $1, NULL, $2)`,
    [p, J({ size: bytes.length, mimetype: mime })]);
  return { ok: true };
}

/* ------------------------------------------------------------------ synthetic mail */
function filler(n, seed) {
  const b = Buffer.alloc(n); let x = seed || 7;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x & 0xff; }
  return b;
}
const pdfBytes = (n, seed) => Buffer.concat([Buffer.from('%PDF-1.4\n'), filler(n, seed), Buffer.from('\n%%EOF\n')]);
const pngBytes = (n, seed) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), filler(n, seed)]);
const b64 = buf => buf.toString('base64').replace(/.{76}/g, '$&\r\n');
let seq = 0;
function eml(from, subject, parts) {
  const b = 'bnd' + (++seq);
  // our own MTA's verdict (MARSA_TX_MAIL_AUTHSERV_ID below): DMARC pass for the From domain
  const out = ['Authentication-Results: mx.e2e.example.com; spf=pass; dmarc=pass header.from=' + from.split('@')[1],
    'From: "تجريبي — sender" <' + from + '>', 'To: ' + MAILBOX, 'Subject: ' + subject,
    'Date: Thu, 10 Dec 2026 08:00:00 +0000', 'Message-ID: <e2e' + seq + '@sender.example.com>', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + b + '"', '', '--' + b, 'Content-Type: text/plain; charset=utf-8', '', 'نص تجريبي'];
  for (const p of parts) {
    out.push('--' + b, 'Content-Type: ' + p.type + '; name="' + p.name + '"', 'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename="' + p.name + '"', '', b64(p.body));
  }
  out.push('--' + b + '--', '');
  return out.join('\r\n');
}

let TOKEN = null;
async function tick(server, env) {
  const e = Object.assign({ MARSA_TX_MAIL_ADDRESS: MAILBOX, MARSA_TX_MAIL_PASSWORD: PW, MARSA_TX_MAIL_ORG: 'blue-sea',
    MARSA_TX_MAIL_AUTHSERV_ID: 'mx.e2e.example.com' }, env || {});
  const connect = FI.createNodeConnect(() => server.port);
  const logs = [];
  const r = await RUN.handleRequest({ method: 'POST', path: '/run', token: TOKEN, env: k => e[k], rpc: workerRpc, upload, connect,
    deps: DEPS, log: c => logs.push(c) });
  return { r, logs, connects: connect.stats.connects };
}
const boxRow = () => one(`SELECT * FROM public.tx_mail_box WHERE org_id = $1`, [A]);
const msgsFrom = f => q(`SELECT * FROM public.tx_mail_messages WHERE from_norm = $1 ORDER BY created_at, id`, [f]);
const partsOf = id => q(`SELECT * FROM public.tx_mail_parts WHERE message_id = $1 ORDER BY part_no`, [id]);

/* ================================================================== main */
async function main() {
  section('load shim + migrations + seed + fixtures');
  db = new PGlite();
  await db.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f) && f !== '20261129000100_mfa_off.sql').sort()) {
    await db.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  }
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(FIXTURES);
  TOKEN = (await one(`SELECT decrypted_secret t FROM vault.decrypted_secrets WHERE name = 'tx_mail_cron_token'`)).t;
  pass('database ready; the migration generated the cron token in the Vault stand-in');

  const server = FI.createFakeImapTx({ user: MAILBOX, password: PW, uidvalidity: 1700000001 });
  await server.start();
  try {
    section('the token and the off box');
    await check('a wrong token → 401 through the real tx_mail_cron_ok; the right token passes it', async () => {
      const bad = await RUN.handleRequest({ method: 'POST', path: '/run', token: 'x'.repeat(40), env: () => '', rpc: workerRpc, deps: DEPS });
      const good = await tick(server, { MARSA_TX_MAIL_ADDRESS: '' });
      return (bad.status === 401 && good.r.status === 200 && good.r.body.code === 'not_configured') || J([bad, good.r]);
    });
    await check('no box yet → code none, no IMAP connection', async () => {
      const t = await tick(server);
      return (t.r.body.code === 'none' && t.connects === 0) || J(t.r);
    });

    section('the settings card (staff RPCs the page calls)');
    await check('admin saves the address + branch (box_get shape back), turns it on; an allow-by-client sender needs no rule', async () => {
      const s = await staff('admin', `SELECT public.tx_mail_box_save($1, $2) r`, [A, { address: MAILBOX, branch_id: JED }]);
      if (!s.box || s.box.address !== MAILBOX || s.box.enabled !== false || s.can_admin !== true) return J(s);
      const on = await staff('admin', `SELECT public.tx_mail_set_enabled($1, $2) r`, [A, { on: true }]);
      return (on.box.enabled === true && on.box.connected === false) || J(on);
    });
    await check('the domain rule form of the page ({kind:domain, value without @}) is stored and listed as @domain', async () => {
      await staff('admin', `SELECT public.tx_mail_sender_save($1, $2) r`, [A, { kind: 'domain', value: 'blocked-e2e.example.com', rule: 'deny' }]);
      const g = await staff('jed', `SELECT public.tx_mail_box_get($1) r`, [A]);
      return g.senders.some(x => x.kind === 'domain' && x.value === '@blocked-e2e.example.com' && x.rule === 'deny') || J(g.senders);
    });

    await check('the mailbox is bound to its org on the server side: MARSA_TX_MAIL_ORG of another org → forbidden, no IMAP connection, nothing written; missing → not_configured', async () => {
      const b0 = await boxRow();
      const t = await tick(server, { MARSA_TX_MAIL_ORG: 'some-other-org' });
      const t0 = await tick(server, { MARSA_TX_MAIL_ORG: '' });
      const b1 = await boxRow();
      return (t.r.body.code === 'forbidden' && t.r.body.ok === false && t.connects === 0 && t0.r.body.code === 'not_configured' && t0.connects === 0
        && J(b0.last_poll_at) === J(b1.last_poll_at) && b1.lease_until === null) || J([t.r, t0.r]);
    });

    section('tick 1: the first connection seeds the cursor (old mail is never taken)');
    const oldUid = server.add(eml(CLIENT_MAIL, 'تجريبي — old', [{ type: 'application/pdf', name: 'old.pdf', body: pdfBytes(4000, 1) }]));
    await check('first tick: ok, uidvalidity + last_uid = UIDNEXT-1 stored by tx_mail_close, nothing recorded, lease released', async () => {
      const t = await tick(server);
      const b = await boxRow();
      const n = (await one(`SELECT count(*)::int n FROM public.tx_mail_messages`)).n;
      return (t.r.body.ok && t.r.body.code === 'ok' && Number(b.uidvalidity) === 1700000001 && Number(b.last_uid) === oldUid
        && n === 0 && b.lease_until === null && b.last_ok_at && !b.last_error) || J([t.r, b, n]);
    });

    section('tick 2: a known client, a stranger, a denied domain, a fake PDF');
    server.add(eml(CLIENT_MAIL, 'تجريبي — شحنة 1', [
      { type: 'application/pdf', name: 'invoice.pdf', body: pdfBytes(5000, 2) },
      { type: 'image/png', name: 'bl.png', body: pngBytes(40000, 3) },
      { type: 'application/x-msdownload', name: 'tool.exe', body: filler(3000, 4) },
      { type: 'application/pdf', name: 'fake.pdf', body: filler(5000, 5) }]));
    server.add(eml(STRANGER, 'تجريبي — من مجهول', [{ type: 'application/pdf', name: 'packing.pdf', body: pdfBytes(6000, 6) }]));
    server.add(eml('x@blocked-e2e.example.com', 'تجريبي — محظور', [{ type: 'application/pdf', name: 'spam.pdf', body: pdfBytes(3000, 7) }]));
    let t2;
    await check('tick 2 ok; counts {messages:3, stored:2, held:2 (held + denied)}; every worker RPC succeeded', async () => {
      t2 = await tick(server);
      const c = t2.r.body.counts;
      const bad = rpcLog.filter(x => !x.ok);
      return (t2.r.body.code === 'ok' && c.messages === 3 && c.stored === 2 && c.held === 2 && bad.length === 0) || J([t2.r, bad, t2.logs]);
    });
    await check('the client message: accepted → done; pdf + png stored; exe skipped (type); the fake PDF skipped (magic_mismatch, final at once)', async () => {
      const [m] = await msgsFrom(CLIENT_MAIL);
      const ps = await partsOf(m.id);
      const by = n => ps.find(p => p.name === n) || {};
      return (m.state === 'done' && m.sender_basis === 'client' && by('invoice.pdf').state === 'stored' && by('bl.png').state === 'stored'
        && by('tool.exe').skip_reason === 'type' && by('fake.pdf').state === 'skipped' && by('fake.pdf').skip_reason === 'magic_mismatch')
        || J([m.state, ps.map(p => [p.name, p.state, p.skip_reason, p.last_error])]);
    });
    await check('the inbox rows: source email, via mailbox, the box branch, created_by = box id, stored, meta.mail filled', async () => {
      const b = await boxRow();
      const items = await q(`SELECT * FROM public.inbox_items WHERE source = 'email' ORDER BY created_at, id`);
      const ok = items.length === 2 && items.every(i => i.via === 'mailbox' && i.branch_id === JED && i.created_by === b.id && i.stored_at
        && i.meta && i.meta.mail && i.meta.mail.from === CLIENT_MAIL && i.meta.mail.sender === 'client' && i.meta.mail.mailbox === MAILBOX
        && i.msg_attachment_id === null);
      return ok || J(items.map(i => [i.via, i.state, i.branch_id, i.meta && i.meta.mail]));
    });
    await check('the stranger is held with metadata only (no bytes fetched); the denied domain is denied; cursor at the last UID', async () => {
      const [h] = await msgsFrom(STRANGER);
      const [d] = await msgsFrom('x@blocked-e2e.example.com');
      const hp = await partsOf(h.id);
      const b = await boxRow();
      const fetchedHeld = server.sections.some(s => /^\d/.test(s.section) && s.uid === Number(h.uid));
      return (h.state === 'held' && hp.length === 1 && hp[0].state === 'pending' && !hp[0].inbox_item_id && !fetchedHeld
        && d.state === 'denied' && d.sender_basis === 'deny' && Number(b.last_uid) === Number(d.uid)) || J([h, hp, d.state, b.last_uid]);
    });
    await check('the page lists: held shows the stranger with 1 file; problems shows the 2 skipped parts with their reasons', async () => {
      const held = await staff('jed', `SELECT public.tx_mail_list($1, $2) r`, [A, { state: 'held', limit: 50 }]);
      const pr = await staff('jed', `SELECT public.tx_mail_list($1, $2) r`, [A, { state: 'problems', limit: 100 }]);
      const reasons = pr.flatMap(m => m.parts.map(p => p.skip_reason)).sort();
      return (held.length === 1 && held[0].from === STRANGER && held[0].parts.length === 1 && J(reasons) === J(['magic_mismatch', 'type']))
        || J([held, pr]);
    });
    await check('box_get today: received 3, stored 2, held 1, skipped 2; last_error empty', async () => {
      const g = await staff('jed', `SELECT public.tx_mail_box_get($1) r`, [A]);
      const t = g.today;
      return (Number(t.received) === 3 && Number(t.stored) === 2 && Number(t.held) === 1 && Number(t.skipped) === 2 && !g.box.last_error
        && g.box.connected === true) || J(g);
    });

    section('tick 3: «استلام» on the held message');
    await check('jed releases (txMailRelease payload) → released; the next tick fetches it (released[] of run_open) → done, stored', async () => {
      const [h] = await msgsFrom(STRANGER);
      const r = await staff('jed', `SELECT public.tx_mail_release($1, $2) r`, [A, { message_id: h.id }]);
      if (r.state !== 'released') return J(r);
      const t = await tick(server);
      const [h2] = await msgsFrom(STRANGER);
      const ps = await partsOf(h2.id);
      const item = ps[0].inbox_item_id ? await one(`SELECT * FROM public.inbox_items WHERE id = $1`, [ps[0].inbox_item_id]) : null;
      return (t.r.body.code === 'ok' && t.r.body.counts.stored === 1 && h2.state === 'done' && ps[0].state === 'stored'
        && item && item.meta.mail.sender === 'released') || J([t.r, h2.state, ps, item && item.meta]);
    });
    await check('an idle tick: ok, nothing new, nothing fetched again', async () => {
      const before = (await one(`SELECT count(*)::int n FROM public.inbox_items WHERE source = 'email'`)).n;
      const t = await tick(server);
      const after = (await one(`SELECT count(*)::int n FROM public.inbox_items WHERE source = 'email'`)).n;
      return (t.r.body.code === 'ok' && t.r.body.counts.messages === 0 && before === 3 && after === 3) || J([t.r, before, after]);
    });

    section('a new UIDVALIDITY');
    // Known behaviour (Edge design): after a new UIDVALIDITY the last 2 days are re-scanned (UID SEARCH SINCE); the message
    // keys stop any repeat, but a message of those 2 days that was never recorded (here: the one older than the first
    // connection) is recorded once.
    await check('the mailbox is rebuilt: the cursor moves to the new UIDVALIDITY; the known messages are not taken twice (message keys)', async () => {
      const v = server.changeUidValidity();
      const t = await tick(server);
      const b = await boxRow();
      const dupKeys = (await one(`SELECT count(*)::int n FROM (SELECT message_key FROM public.tx_mail_messages GROUP BY 1 HAVING count(*) > 1) z`)).n;
      const perKnown = await q(`SELECT m.subject, count(p.inbox_item_id)::int n FROM public.tx_mail_messages m
                                  LEFT JOIN public.tx_mail_parts p ON p.message_id = m.id AND p.state = 'stored' GROUP BY m.id, m.subject`);
      const stored = Object.fromEntries(perKnown.map(x => [x.subject, x.n]));
      return (t.r.body.code === 'ok' && Number(b.uidvalidity) === v && dupKeys === 0 && stored['تجريبي — شحنة 1'] === 2
        && stored['تجريبي — من مجهول'] === 1 && stored['تجريبي — محظور'] === 0 && t.r.body.counts.messages <= 1)
        || J([t.r, b.uidvalidity, v, dupKeys, stored, t.logs]);
    });

    section('errors reach the admin card');
    await check('a wrong password → imap_login, kept in last_error (the card shows it), lease released', async () => {
      const t = await tick(server, { MARSA_TX_MAIL_PASSWORD: 'wrong-e2e' });
      const b = await boxRow();
      return (t.r.body.code === 'imap_login' && b.last_error === 'imap_login' && b.lease_until === null) || J([t.r, b.last_error]);
    });
    await check('no password secret → not_configured in last_error, no IMAP connection', async () => {
      const t = await tick(server, { MARSA_TX_MAIL_PASSWORD: '' });
      const b = await boxRow();
      return (t.r.body.code === 'not_configured' && b.last_error === 'not_configured' && t.connects === 0) || J([t.r, b.last_error]);
    });

    section('«إيقاف الاستلام فورًا»');
    await check('jed turns it off with a reason → the next tick answers off and opens no IMAP connection', async () => {
      const off = await staff('jed', `SELECT public.tx_mail_set_enabled($1, $2) r`, [A, { on: false, reason: 'تجريبي — إيقاف' }]);
      const t = await tick(server);
      return (off.box.enabled === false && t.r.body.code === 'off' && t.connects === 0) || J([off.box, t.r]);
    });
  } finally { await server.stop(); }

  await check('no network call was made (fetch never called)', async () => fetchCalls === 0);
  console.log('\n' + '-'.repeat(70));
  if (nFail) { console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
  console.log('OK — ' + nPass + ' passed, 0 failed');
}
main().catch(e => { console.error(e); process.exit(1); });
