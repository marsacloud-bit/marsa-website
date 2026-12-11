#!/usr/bin/env node
/*
  Marsa — «إيميل المعاملات» Edge Function tests (tx-mail-intake). LOCAL TESTS ONLY, no DB, no network beyond 127.0.0.1.
  The REAL supabase/functions/tx-mail-intake/*.js modules (imap-read, mail-parse, intake-rules, intake-run) talk to the
  loopback fake IMAP server in tests/lib/fake-imap-tx.js (plain TCP through the injected connect(): the TLS seam) and to
  an in-memory fake of the tx_mail_* service RPCs + Storage that follows the interface contract (and rejects payloads
  that break it). Synthetic data only: @example.test addresses, generated PDF / PNG / JPEG bytes.

  usage:
    NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/tx-mail-intake-edge-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const vm = require('vm');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || path.resolve(__dirname, '..', '..');
const QUIET = args.includes('--quiet');
const FN = path.join(ROOT, 'supabase', 'functions', 'tx-mail-intake');

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in tx-mail-intake-edge-tests'); };
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;

// every console line the modules (or index-like log hooks) print is captured for the secret scan
const captured = [];
const realOut = s => process.stdout.write(s + '\n');
for (const k of ['log', 'error', 'warn', 'info', 'debug']) console[k] = (...a) => captured.push(a.map(String).join(' '));

const IMAP = require(path.join(FN, 'imap-read.js'));
const MP = require(path.join(FN, 'mail-parse.js'));
const IR = require(path.join(FN, 'intake-rules.js'));
const RUN = require(path.join(FN, 'intake-run.js'));
const FI = require(path.join(ROOT, 'supabase', 'tests', 'lib', 'fake-imap-tx.js'));
const DEPS = Object.assign({}, IMAP, MP, IR, RUN);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) realOut('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); realOut('FAIL  ' + name + '\n        ' + why); }
function section(t) { realOut('\n== ' + t); }
async function check(name, fn) {
  try {
    const r = await fn();
    if (r === true || r === undefined) pass(name);
    else fail(name, typeof r === 'string' ? r : 'assertion false');
  } catch (e) { fail(name, 'threw: ' + (e && (e.stack || e.message))); }
}
const J = x => JSON.stringify(x);

/* ------------------------------------------------------------------ fixtures */
const MAILBOX = 'tx-intake@example.test';
const PW = 'Pw"\\-تجريبي-Zq9';                         // quote + backslash + non-ASCII: the literal LOGIN path
const TOKEN = 'cron-token-for-tests-0123456789abcdef';
const CLIENT = 'agent@clients.example.test';           // allowed by an address rule
const DOMAIN_SENDER = 'desk@trusted.example.test';     // allowed by a domain rule
const STRANGER = 'unknown@elsewhere.example.test';     // held (hold_unknown)
const BLOCKED = 'spam@blocked.example.test';           // deny rule
const ORG = '11111111-1111-4111-8111-111111111111';
const ORG_SLUG = 'tx-test-org';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const BOX = '33333333-3333-4333-8333-333333333333';
const SENSITIVE = [PW, MAILBOX, CLIENT, DOMAIN_SENDER, STRANGER, BLOCKED];   // + every subject / file name used (added below)
const outputs = [];                                     // every response the edge code produced

function filler(n, seed) {
  const b = Buffer.alloc(n);
  let x = seed || 7;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x & 0xff; }
  return b;
}
const pdfBytes = (n, seed) => Buffer.concat([Buffer.from('%PDF-1.4\n%تجريبي\n'), filler(Math.max(0, n - 30), seed), Buffer.from('\n%%EOF\n')]);
const pngBytes = (n, seed) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), filler(n - 8, seed)]);
const jpgBytes = (n, seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), filler(n - 4, seed)]);
const gifBytes = n => Buffer.concat([Buffer.from('GIF89a'), filler(n - 6, 3)]);
const exeBytes = n => Buffer.concat([Buffer.from('MZ'), Buffer.alloc(60), filler(n - 62, 5)]);
// a real ZIP (stored entries): local headers + data, the central directory, the end record. o.descriptor: general-purpose
// bit 3 set and sizes 0 in the local headers (the sizes only in the central directory: the fallback path); o.first: a big
// entry placed first (the names after it)
function zipOf(entries, o) {
  const x = o || {};
  const locals = [], cds = [];
  let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data || '');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(x.descriptor ? 8 : 0, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(x.descriptor ? 0 : data.length, 18); lh.writeUInt32LE(x.descriptor ? 0 : data.length, 22);
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(x.descriptor ? 8 : 0, 8);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    cds.push(ch, name);
    off += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(cds);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cd, end]));
}
const zipBytes = (n, names, o) => zipOf([{ name: 'docProps/app.xml', data: filler(n, 9) }].concat((names || ['[Content_Types].xml', 'word/document.xml']).map(nm => ({ name: nm, data: '<x/>' }))), o);
const xlsxBytes = (n, o) => zipBytes(n, ['[Content_Types].xml', 'xl/workbook.xml'], o);

const b64lines = buf => buf.toString('base64').replace(/.{76}/g, '$&\r\n');
let bnd = 0;
// parts: {type, name?, disp?, cid?, body: Buffer|string, raw?: string (message/rfc822), enc?}
function eml(o) {
  const h = [];
  h.push('Return-Path: <' + (o.from || CLIENT) + '>');
  if (o.ar) h.push('Authentication-Results: ' + o.ar);
  if (o.received !== false) h.push('Received: from mx.example.test by imap.example.test; Thu, 10 Dec 2026 08:00:00 +0000');
  h.push('From: ' + (o.fromHeader || '"تجريبي — Agent" <' + (o.from || CLIENT) + '>'));
  h.push('To: ' + MAILBOX);
  h.push('Subject: ' + (o.subject === undefined ? 'تجريبي — documents' : o.subject));
  h.push('Date: Thu, 10 Dec 2026 08:00:00 +0000');
  if (o.msgid !== null) h.push('Message-ID: ' + (o.msgid || '<t' + (++bnd) + '.' + Date.now() + '@clients.example.test>'));
  h.push('MIME-Version: 1.0');
  const b = 'b' + (++bnd) + 'x';
  h.push('Content-Type: multipart/mixed; boundary="' + b + '"');
  const out = [h.join('\r\n'), '', 'preamble'];
  out.push('--' + b, 'Content-Type: text/plain; charset=utf-8', '', 'نص تجريبي — body');
  for (const p of o.parts || []) {
    out.push('--' + b);
    if (p.type === 'message/rfc822') {
      out.push('Content-Type: message/rfc822', 'Content-Disposition: attachment', '', p.raw);
      continue;
    }
    out.push('Content-Type: ' + p.type + (p.name ? '; name="' + p.name + '"' : ''));
    out.push('Content-Transfer-Encoding: ' + (p.enc || 'base64'));
    if (p.cid) out.push('Content-ID: <' + p.cid + '>');
    out.push('Content-Disposition: ' + (p.disp || 'attachment') + (p.name ? '; filename="' + p.name + '"' : ''));
    out.push('', (p.enc || 'base64') === 'base64' ? b64lines(Buffer.isBuffer(p.body) ? p.body : Buffer.from(p.body)) : String(p.body));
  }
  out.push('--' + b + '--', '');
  return out.join('\r\n');
}

/* ------------------------------------------------------------------ fake tx_mail_* RPCs + Storage (the contract) */
const SKIPS = ['type', 'size', 'inline', 'small_image', 'tnef', 'too_many', 'empty', 'magic_mismatch', 'depth', 'daily_cap'];
const ACCEPTED = Object.values(IR.ACCEPTED_MIMES);
const TERMINAL = ['size', 'empty', 'magic_mismatch'];
const uuid = () => crypto.randomUUID();
const safeName = n => (String(n || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').slice(0, 120) || 'file');
function onlyKeys(o, keys, where) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('MRS_INVALID ' + where);
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error('MRS_INVALID ' + where + '.' + k);
}
function createFakeDb(o) {
  const x = o || {};
  const box = { id: BOX, org_id: ORG, branch_id: BRANCH, address: MAILBOX, enabled: x.enabled !== false, policy: x.policy || 'hold_unknown',
    uidvalidity: x.uidvalidity === undefined ? null : x.uidvalidity, last_uid: x.last_uid === undefined ? null : x.last_uid,
    last_error: null, lease: false, closes: 0 };
  const rules = { allow: x.allow || [CLIENT, '@trusted.example.test'], deny: x.deny || [BLOCKED] };
  const messages = new Map();   // key → msg
  const parts = new Map();      // id → part
  const items = new Map();      // id → item
  const storage = new Map();    // path → {bytes, mime}
  const calls = [];
  const violations = [];
  const faults = { uploadFail: 0, afterRecord: null, afterBegin: null };
  const matches = (addr, list) => list.some(r => (r.startsWith('@') ? addr.endsWith(r) : addr === r));
  const pendingOf = m => m.parts.map(id => parts.get(id)).filter(p => p.state === 'pending');
  function settle(m) {
    if (['accepted', 'released'].includes(m.state) && !pendingOf(m).length) m.state = m.parts.some(id => parts.get(id).state === 'stored' || parts.get(id).state === 'duplicate') ? 'done' : 'no_files';
  }
  const api = {
    async tx_mail_cron_ok(a) { onlyKeys(a, ['p_token'], 'cron_ok'); return a.p_token === TOKEN; },
    async tx_mail_run_open(a) {
      onlyKeys(a, ['p_address', 'p_org'], 'run_open');
      if (a.p_address !== box.address) return { ok: false, code: 'none' };
      if (a.p_org !== ORG_SLUG && a.p_org !== ORG) return { ok: false, code: 'forbidden' };
      if (!box.enabled) return { ok: false, code: 'off' };
      if (box.lease) return { ok: false, code: 'busy' };
      box.lease = true;
      const released = [], retry = [];
      for (const m of messages.values()) {
        if (m.state === 'released') released.push({ message_id: m.id, uidvalidity: m.uidvalidity, uid: m.uid, message_key: m.key, message_id_hdr: m.message_id_hdr, from_norm: m.from });
        if (m.state === 'accepted') for (const p of pendingOf(m)) retry.push({ part_id: p.id, message_id: m.id, uidvalidity: m.uidvalidity, uid: m.uid, message_key: m.key, part_no: p.part_no, message_id_hdr: m.message_id_hdr, from_norm: m.from });
      }
      return { ok: true, box_id: box.id, org_id: box.org_id, branch_id: box.branch_id, uidvalidity: box.uidvalidity, last_uid: box.last_uid,
        max_files_per_msg: 20, daily_left: 300, released, retry_parts: retry };
    },
    async tx_mail_record_message(a) {
      onlyKeys(a, ['p_box', 'p_msg'], 'record');
      const p = a.p_msg;
      onlyKeys(p, ['message_key', 'uidvalidity', 'uid', 'from', 'subject', 'received_at', 'message_id_hdr', 'dmarc', 'parts'], 'msg');
      if (a.p_box !== box.id) throw new Error('MRS_FORBIDDEN');
      if (!box.enabled) return { ok: false, code: 'off' };
      if (typeof p.message_key !== 'string' || p.message_key.length > 120 || !/^(mid:[0-9a-f]{40}|uid:\d+:\d+)$/.test(p.message_key)) throw new Error('MRS_INVALID message_key');
      if (typeof p.from !== 'string' || p.from.length > 254 || p.from !== p.from.toLowerCase()) throw new Error('MRS_INVALID from');
      if (typeof p.subject !== 'string' || Array.from(p.subject).length > 200 || /[\u0000-\u001f]/.test(p.subject)) throw new Error('MRS_INVALID subject');
      if (!['pass', 'fail', 'none'].includes(p.dmarc)) throw new Error('MRS_INVALID dmarc');
      if (p.received_at !== null && Number.isNaN(Date.parse(p.received_at))) throw new Error('MRS_INVALID received_at');
      if (p.message_id_hdr !== null && (typeof p.message_id_hdr !== 'string' || p.message_id_hdr.length > 200)) throw new Error('MRS_INVALID message_id_hdr');
      if (!Array.isArray(p.parts) || p.parts.length > 50) throw new Error('MRS_INVALID parts');
      for (const q of p.parts) {
        onlyKeys(q, ['part_no', 'name', 'mime', 'size', 'inline', 'skip'], 'part');
        if (!/^\d+(\.\d+)*$/.test(q.part_no) || q.part_no.length > 40) throw new Error('MRS_INVALID part_no');
        if (typeof q.name !== 'string' || q.name.length > 255 || typeof q.mime !== 'string' || q.mime.length > 100) throw new Error('MRS_INVALID part');
        if (!Number.isInteger(q.size) || q.size < 0 || typeof q.inline !== 'boolean') throw new Error('MRS_INVALID part size');
        if (q.skip !== null && !SKIPS.includes(q.skip)) throw new Error('MRS_INVALID skip');
      }
      const old = messages.get(p.message_key);
      if (old && (old.from !== p.from || (old.uidvalidity === p.uidvalidity && old.uid !== p.uid))) return { ok: true, message_id: old.id, verdict: 'dup', fetch: [] };
      if (old) {
        old.uidvalidity = p.uidvalidity; old.uid = p.uid;
        if (old.state === 'released') old.state = 'accepted';
        const fetch = old.state === 'accepted' ? pendingOf(old).map(q => ({ part_id: q.id, part_no: q.part_no })) : [];
        return { ok: true, message_id: old.id, verdict: 'dup', fetch };
      }
      let verdict, basis;
      if (matches(p.from, rules.deny)) { verdict = 'denied'; basis = 'deny'; }
      else if (x.authserv && p.dmarc === 'fail') { verdict = 'held'; basis = 'none'; }
      else if (p.from && matches(p.from, rules.allow)) { verdict = 'accept'; basis = 'rule'; }
      else if (box.policy === 'accept_all') { verdict = 'accept'; basis = 'none'; }
      else { verdict = box.policy === 'allowlist_only' ? 'denied' : 'held'; basis = 'none'; }
      const m = { id: uuid(), key: p.message_key, uidvalidity: p.uidvalidity, uid: p.uid, from: p.from, subject: p.subject, dmarc: p.dmarc,
        message_id_hdr: p.message_id_hdr, sender_basis: basis, parts: [], state: verdict === 'accept' ? 'accepted' : verdict, payload: p };
      for (const q of p.parts) {
        const id = uuid();
        parts.set(id, { id, message_id: m.id, part_no: q.part_no, name: q.name, mime: q.mime, claimed: q.size, state: q.skip ? 'skipped' : 'pending',
          skip_reason: q.skip, attempts: 0, item_id: null, last_error: null });
        m.parts.push(id);
      }
      messages.set(m.key, m);
      if (!m.parts.some(id => parts.get(id).state === 'pending') && verdict === 'accept') { m.state = 'no_files'; verdict = 'no_files'; }
      const fetch = verdict === 'accept' ? pendingOf(m).map(q => ({ part_id: q.id, part_no: q.part_no })) : [];
      if (faults.afterRecord) faults.afterRecord(m);
      return { ok: true, message_id: m.id, verdict, fetch };
    },
    async tx_mail_begin_file(a) {
      onlyKeys(a, ['p_part', 'p_file'], 'begin');
      onlyKeys(a.p_file, ['name', 'mime', 'size', 'sha256'], 'file');
      if (!box.enabled) return { ok: false, code: 'off' };
      const p = parts.get(a.p_part);
      if (!p) throw new Error('MRS_NOT_FOUND');
      const f = a.p_file;
      if (!/^[0-9a-f]{64}$/.test(f.sha256) || !Number.isInteger(f.size) || f.size < 1 || !ACCEPTED.includes(f.mime) || typeof f.name !== 'string' || f.name.length > 255) throw new Error('MRS_INVALID file');
      if (p.item_id) {
        const it = items.get(p.item_id);
        return { ok: true, action: it.stored ? 'duplicate' : 'upload', item_id: it.id, storage_path: it.path };
      }
      const orig = [...items.values()].find(i => i.sha256 === f.sha256 && !i.dup_of);
      const id = uuid();
      const msg = [...messages.values()].find(mm => mm.id === p.message_id);
      const it = { id, org_id: box.org_id, branch_id: box.branch_id, source: 'email', via: 'mailbox', created_by: box.id, name: f.name, mime: f.mime,
        size: f.size, sha256: f.sha256, path: ORG + '/inbox/' + id + '/' + safeName(f.name), dup_of: orig ? orig.id : null, stored: false,
        state: orig ? 'duplicate' : 'registered', meta: { mail: { from: msg.from, subject: msg.subject, message_key: msg.key, dmarc: msg.dmarc, sender: msg.sender_basis, mailbox: box.address } } };
      items.set(id, it);
      p.item_id = id;
      if (orig) { p.state = 'duplicate'; settle(msg); return { ok: true, action: 'duplicate', item_id: id, storage_path: it.path }; }
      if (faults.afterBegin) faults.afterBegin(p);
      return { ok: true, action: 'upload', item_id: id, storage_path: it.path };
    },
    async tx_mail_finish_file(a) {
      onlyKeys(a, ['p_part'], 'finish');
      if (!box.enabled) return { ok: false, code: 'off' };
      const p = parts.get(a.p_part);
      const it = p && items.get(p.item_id);
      if (!it) throw new Error('MRS_NOT_FOUND');
      const obj = storage.get(it.path);
      if (!obj) throw new Error('MRS_INBOX_NOT_STORED');
      if (obj.bytes.length !== it.size) throw new Error('MRS_INVALID size_bytes');
      it.stored = true; it.state = 'queued'; p.state = 'stored';
      settle([...messages.values()].find(mm => mm.id === p.message_id));
      return { ok: true, item_id: it.id, state: 'queued' };
    },
    async tx_mail_part_fail(a) {
      onlyKeys(a, ['p_part', 'p_code'], 'part_fail');
      if (typeof a.p_code !== 'string' || a.p_code.length > 60 || !/^[a-z_]+$/.test(a.p_code)) throw new Error('MRS_INVALID code');
      const p = parts.get(a.p_part);
      if (!p) throw new Error('MRS_NOT_FOUND');
      p.attempts++; p.last_error = a.p_code;
      if (TERMINAL.includes(a.p_code)) { p.state = 'skipped'; p.skip_reason = a.p_code; }
      else if (p.attempts >= 3) p.state = 'failed';
      settle([...messages.values()].find(mm => mm.id === p.message_id));
      return { ok: true, attempts: p.attempts, state: p.state === 'failed' ? 'failed' : 'pending' };
    },
    async tx_mail_close(a) {
      onlyKeys(a, ['p_box', 'p_payload'], 'close');
      onlyKeys(a.p_payload, ['uidvalidity', 'last_uid', 'error'], 'close.payload');
      const q = a.p_payload;
      if (q.error !== null && (typeof q.error !== 'string' || q.error.length > 60)) throw new Error('MRS_INVALID error');
      box.closes++;
      if (q.uidvalidity !== null && q.uidvalidity !== box.uidvalidity) { box.uidvalidity = q.uidvalidity; box.last_uid = q.last_uid; }
      else if (q.last_uid !== null) box.last_uid = Math.max(box.last_uid || 0, q.last_uid);
      box.last_error = q.error;
      box.lease = false;
      return { ok: true };
    }
  };
  async function rpc(name, a) {
    calls.push({ name, args: a });
    if (!api[name]) throw new Error('MRS_UNKNOWN_RPC');
    try { return await api[name](a); } catch (e) { if (/MRS_INVALID/.test(e.message)) violations.push(name + ': ' + e.message); throw e; }
  }
  async function upload(p, bytes, mime) {
    calls.push({ name: 'storage.upload', args: { path: p, size: bytes.length, mime } });
    if (faults.uploadFail > 0) { faults.uploadFail--; return { ok: false }; }
    if (storage.has(p)) return { ok: false, exists: true };
    storage.set(p, { bytes: Buffer.from(bytes), mime });
    return { ok: true };
  }
  const release = key => { const m = messages.get(key); m.state = 'released'; };
  return { box, rules, messages, parts, items, storage, calls, violations, faults, rpc, upload, release,
    count: n => calls.filter(c => c.name === n).length, msgByFrom: f => [...messages.values()].filter(m => m.from === f) };
}

/* ------------------------------------------------------------------ one tick */
const ENV = { MARSA_TX_MAIL_ADDRESS: MAILBOX, MARSA_TX_MAIL_PASSWORD: PW, MARSA_TX_MAIL_ORG: ORG_SLUG };
async function tick(server, db, o) {
  const x = o || {};
  const connect = FI.createNodeConnect(() => server.port);
  const logs = [];
  const cmds = [];
  const env = Object.assign({}, ENV, x.env || {});
  const r = await RUN.handleRequest({
    method: x.method || 'POST', path: x.path || '/run', token: x.token === undefined ? TOKEN : x.token,
    env: k => env[k], rpc: db.rpc, upload: db.upload, connect, now: x.now, deps: DEPS, limits: x.limits,
    log: c => { logs.push(c); console.error('tx-mail-intake: ' + c); }, onImapCommand: v => cmds.push(v)
  });
  outputs.push(r);
  return { r, logs, cmds, connect };
}
async function withServer(fn, o) {
  const server = FI.createFakeImapTx({ user: MAILBOX, password: PW, uidvalidity: (o && o.uidvalidity) || 1700000001 });
  await server.start();
  try { return await fn(server); } finally { await server.stop(); }
}
const numSections = (server, uid) => server.sections.filter(s => (uid === undefined || s.uid === uid) && /^\d/.test(s.section));

/* ================================================================== tests */
(async () => {
  section('static: no outgoing mail, no mailbox-changing command, no secret logging');
  const SRC = fs.readdirSync(FN).filter(f => /\.(js|ts)$/.test(f)).map(f => ({ f, s: fs.readFileSync(path.join(FN, f), 'utf8') }));
  await check('the function directory holds index.ts + the four classic scripts', () => {
    const names = SRC.map(x => x.f).sort().join(',');
    return names === 'imap-read.js,index.ts,intake-rules.js,intake-run.js,mail-parse.js' || names;
  });
  await check('no smtp / :465 / APPEND / STORE / EXPUNGE anywhere in the sources', () => {
    const bad = SRC.filter(x => /smtp/i.test(x.s) || /:465/.test(x.s) || /APPEND|STORE|EXPUNGE/.test(x.s)).map(x => x.f);
    return bad.length === 0 || 'found in ' + bad.join(', ');
  });
  await check('no console.log at all; console.error only with fixed text', () => {
    const bad = [];
    for (const x of SRC) {
      if (/console\.(log|info|debug|warn)\s*\(/.test(x.s)) bad.push(x.f + ': console.log/info/debug/warn');
      for (const l of x.s.split('\n')) if (/console\.error\(/.test(l) && /Deno\.env|password|PASSWORD|address/i.test(l)) bad.push(x.f + ': ' + l.trim());
    }
    return bad.length === 0 || bad.join(' | ');
  });
  await check('env is read only in index.ts (Deno.env.get), the classic scripts have no env / Deno access', () => {
    const bad = SRC.filter(x => x.f.endsWith('.js') && /Deno\.|process\.env/.test(x.s)).map(x => x.f);
    return bad.length === 0 || bad.join(', ');
  });
  await check('IMAP host and port are code constants (imap.hostinger.com:993), implicit TLS through Deno.connectTls', () => {
    const idx = SRC.find(x => x.f === 'index.ts').s;
    return RUN.IMAP_HOST === 'imap.hostinger.com' && RUN.IMAP_PORT === 993 && /Deno\.connectTls/.test(idx) && !/MARSA_TX_MAIL_(HOST|PORT)/.test(idx);
  });
  await check('index.ts: POST /run, x-tx-mail-token, tx_mail_cron_ok via handleRequest, the five env names only', () => {
    const idx = SRC.find(x => x.f === 'index.ts').s;
    const run = SRC.find(x => x.f === 'intake-run.js').s;
    const envs = (run.match(/MARSA_[A-Z_]+/g) || []).filter((v, i, a) => a.indexOf(v) === i).sort();
    return /x-tx-mail-token/.test(idx) && /tx_mail_cron_ok/.test(run) && /upsert: false/.test(idx) && /'documents'/.test(idx) &&
      J(envs) === J(['MARSA_TX_MAIL_ADDRESS', 'MARSA_TX_MAIL_AUTHSERV_ID', 'MARSA_TX_MAIL_MAX_FILE_MB', 'MARSA_TX_MAIL_ORG', 'MARSA_TX_MAIL_PASSWORD']) || J(envs);
  });

  section('bundle: one file, no relative import, no mailbox-changing / outgoing command');
  const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-mail-bundle-'));
  let bundle = '';
  await check('python3 scripts/bundle-edge-function.py tx-mail-intake builds one file', () => {
    bundle = execFileSync('python3', [path.join(ROOT, 'scripts', 'bundle-edge-function.py'), 'tx-mail-intake'], { encoding: 'utf8' });
    fs.writeFileSync(path.join(SCRATCH, 'tx-mail-intake.ts'), bundle);
    return bundle.length > 20000 && /^\/\/ Single-file bundle of supabase\/functions\/tx-mail-intake/.test(bundle);
  });
  await check('the bundle has no relative import left and inlines the four scripts', () => {
    if (/import '\.\//.test(bundle)) return 'relative import left';
    const want = ['imap-read.js', 'mail-parse.js', 'intake-rules.js', 'intake-run.js'];
    const missing = want.filter(f => !bundle.includes('// ===== bundled from ' + f + ' ====='));
    const imports = (bundle.match(/^import .*$/gm) || []);
    return (missing.length === 0 && imports.length === 1 && /npm:@supabase\/supabase-js@2\.45\.4/.test(imports[0])) || ('missing ' + missing + ' imports ' + J(imports));
  });
  await check('the bundle contains no SMTP / STORE / EXPUNGE / APPEND (nor COPY / MOVE / SELECT commands)', () => {
    const bad = [/smtp/i, /:465/, /\bSTORE\b/, /EXPUNGE/, /\bAPPEND\b/, /'COPY|"COPY|\bUID COPY\b/, /'MOVE|"MOVE|\bUID MOVE\b/, /'SELECT |"SELECT /].filter(re => re.test(bundle));
    return bad.length === 0 || bad.map(String).join(' ');
  });
  await check('the bundled classic scripts load together and expose handleRequest on globalThis.MarsaTxMail', () => {
    const ctx = { TextEncoder, TextDecoder, setTimeout, clearTimeout, Date, crypto: globalThis.crypto };
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    const re = /\/\/ ===== bundled from ([\w-]+\.js) =====\n([\s\S]*?)\n\/\/ ===== end \1 =====/g;
    let m, n = 0;
    while ((m = re.exec(bundle)) !== null) { vm.runInContext(m[2], ctx, { filename: m[1] }); n++; }
    const T = ctx.MarsaTxMail;
    return n === 4 && T && typeof T.handleRequest === 'function' && typeof T.ImapClient === 'function' && typeof T.walkStructure === 'function' && typeof T.sniffMime === 'function';
  });

  section('read-only IMAP: the command allowlist');
  await check('allowed: LOGIN, CAPABILITY, EXAMINE, UID SEARCH, UID FETCH (peek), LOGOUT, NOOP', () => {
    for (const c of [['LOGIN ', '"u"', ' ', '"p"'], ['CAPABILITY'], ['EXAMINE ', '"INBOX"'], ['UID SEARCH UID 5:*'],
      ['UID FETCH 5 (UID BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM)])'], ['UID FETCH 5 (UID BODY.PEEK[2.2])'], ['LOGOUT'], ['NOOP']]) IMAP.checkImapCommand(c);
    return true;
  });
  await check('refused: STORE, EXPUNGE, APPEND, COPY, MOVE, SELECT, UID STORE/COPY/MOVE/EXPUNGE, AUTHENTICATE, BODY[], RFC822, CRLF injection', () => {
    const bad = ['STORE 1 +FLAGS (\\Deleted)', 'EXPUNGE', 'APPEND INBOX {3}', 'COPY 1 Trash', 'MOVE 1 Trash', 'SELECT INBOX', 'UID STORE 1 +FLAGS (\\Seen)',
      'UID COPY 1 Trash', 'UID MOVE 1 Trash', 'UID EXPUNGE 1', 'AUTHENTICATE PLAIN', 'UID FETCH 1 (BODY[])', 'UID FETCH 1 (BODY[2])', 'UID FETCH 1 RFC822',
      'UID FETCH 1 (RFC822.TEXT)', 'UID SEARCH ALL\r\nT9 STORE 1 +FLAGS (\\Deleted)', 'CREATE x', 'DELETE INBOX', 'LIST "" "*"', 'ENABLE UTF8=ACCEPT'];
    const leaked = bad.filter(c => { try { IMAP.checkImapCommand([c]); return true; } catch (e) { return e.code !== 'imap_command_forbidden'; } });
    return leaked.length === 0 || 'not refused: ' + J(leaked);
  });
  await withServer(async server => {
    await check('a forbidden command throws before a byte is written (live session against the fake)', async () => {
      const c = new IMAP.ImapClient({ connect: FI.createNodeConnect(server.port), host: 'imap.hostinger.com', port: 993 });
      await c.open();
      await c.login(MAILBOX, PW);
      await c.examine('INBOX');
      const before = server.log.length;
      let code = null;
      try { await c.command(['UID STORE 1 +FLAGS (\\Deleted)']); } catch (e) { code = e.code; }
      let code2 = null;
      try { await c.command(['SELECT INBOX']); } catch (e) { code2 = e.code; }
      await c.logout();
      const verbs = server.log.slice(before).map(l => l.verb);
      return (code === 'imap_command_forbidden' && code2 === 'imap_command_forbidden' && J(verbs) === J(['LOGOUT'])) || J({ code, code2, verbs });
    });
    await check('LOGIN with a quote / backslash / non-ASCII password goes as a literal and works; the fake never logs it', async () => {
      const c = new IMAP.ImapClient({ connect: FI.createNodeConnect(server.port), host: 'imap.hostinger.com', port: 993 });
      await c.open(); await c.login(MAILBOX, PW); await c.logout();
      return server.log.some(l => l.line === 'LOGIN ***') && !server.log.some(l => l.line.includes(PW));
    });
  });

  section('pure rules: magic bytes, classification, key, headers');
  await check('sniffMime: pdf, jpeg, png, webp, heic, xlsx by magic bytes; csv only when claimed; gif / exe / docx → null', () => {
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), filler(100)]);
    const heic = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), filler(100)]);
    const r = [IR.sniffMime(pdfBytes(500), 'jpeg'), IR.sniffMime(jpgBytes(500), 'jpeg'), IR.sniffMime(pngBytes(500), null), IR.sniffMime(webp, 'webp'),
      IR.sniffMime(heic, 'heic'), IR.sniffMime(xlsxBytes(500), 'xlsx'), IR.sniffMime(Buffer.from('a,b\n1,2\n'), 'csv'),
      IR.sniffMime(Buffer.from('a,b\n1,2\n'), 'pdf'), IR.sniffMime(gifBytes(500), 'png'), IR.sniffMime(exeBytes(500), 'pdf'), IR.sniffMime(zipBytes(500), 'xlsx'),
      IR.sniffMime(Buffer.from([0x61, 0, 0x62]), 'csv')];
    const want = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', IR.ACCEPTED_MIMES.xlsx, 'text/csv', null, null, null, null, null];
    return J(r) === J(want) || J(r);
  });
  await check('accepted types = the documents bucket list (no gif)', () =>
    J(Object.values(IR.ACCEPTED_MIMES).sort()) === J(['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/heic', 'image/jpeg', 'image/png', 'image/webp', 'text/csv']));
  await check('fileNameFor re-types the extension to the sniffed type', () =>
    IR.fileNameFor('scan.jpg', 'application/pdf') === 'scan.pdf' && IR.fileNameFor('a.pdf', 'application/pdf') === 'a.pdf' && IR.fileNameFor('', 'image/png') === 'attachment.png');
  await check('messageKey: mid:<40 hex of sha256(lower From + LF + lower Message-ID)> (sender-bound), else uid:<V>:<U>', () => {
    const k = IR.messageKey({ message_id: '<ABC@Example.Test>', from: 'Agent@Clients.Example.Test', uidvalidity: 5, uid: 9 });
    const want = 'mid:' + crypto.createHash('sha256').update('agent@clients.example.test\n<abc@example.test>').digest('hex').slice(0, 40);
    const other = IR.messageKey({ message_id: '<ABC@Example.Test>', from: 'spoof@elsewhere.example.test', uidvalidity: 5, uid: 9 });
    return k === want && other !== k && IR.messageKey({ message_id: null, uidvalidity: 5, uid: 9 }) === 'uid:5:9';
  });
  await check('xlsx sniff walks the ZIP structure: local headers; the central directory when sizes are in a data descriptor; a docx / a fake "PK" + names → not xlsx', () => {
    const r = [IR.isXlsx(xlsxBytes(500)), IR.isXlsx(xlsxBytes(500, { descriptor: true })), IR.isXlsx(zipBytes(500)),
      IR.isXlsx(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('[Content_Types].xmlxl/workbook.xml'), filler(500, 9)]))];
    return J(r) === J([true, true, false, false]) || J(r);
  });
  await check('xlsx sniff is fast: a 4 MB xlsx (the names after a 4 MB entry), a 4 MB ZIP with no match and 15 MB of noise each sniff in under 50 ms', () => {
    const big = xlsxBytes(4 * 1048576), noMatch = zipBytes(4 * 1048576), noise = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), filler(15 * 1048576, 13)]);
    const ms = [];
    const res = [];
    for (const [b, k] of [[big, 'xlsx'], [noMatch, 'xlsx'], [noise, 'xlsx']]) { const t = process.hrtime.bigint(); res.push(IR.sniffMime(b, k)); ms.push(Number(process.hrtime.bigint() - t) / 1e6); }
    return (res[0] === IR.ACCEPTED_MIMES.xlsx && res[1] === null && res[2] === null && ms.every(x => x < 50)) || J({ res, ms });
  });
  await check('quoted-printable: a soft line break with transport padding ("= " / "=\\t" before CRLF or LF) is removed; =XX decoded; a stray "=" kept', () => {
    const d = s => Buffer.from(MP.decodeTransfer(Buffer.from(s, 'latin1'), 'quoted-printable')).toString('latin1');
    const r = [d('a,b= \r\nc'), d('a,b=\t \nc'), d('a,b=\r\nc'), d('x=3Dy'), d('x= y')];
    return J(r) === J(['a,bc', 'a,bc', 'a,bc', 'x=y', 'x= y']) || J(r);
  });
  await check('base64: the pair-table fast path gives the same bytes as the reference decoder (line breaks, junk, padding, an odd tail, a group split by a line break); a 15 MB part decodes faster than the reference', () => {
    const src = filler(300001, 17);
    const enc = Buffer.from(b64lines(src) + '\r\n', 'latin1');
    const odd = Buffer.from('QU' + '\r\n' + 'Jj' + src.toString('base64').replace(/=+$/, '').slice(0, -1) + ' *', 'latin1');
    const a = Buffer.from(MP.decodeTransfer(enc, 'base64')), b = Buffer.from(MP.base64DecodeSlow(enc));
    const c = Buffer.from(MP.decodeTransfer(odd, 'base64')), dd = Buffer.from(MP.base64DecodeSlow(odd));
    const big = Buffer.from(b64lines(filler(15 * 1048576, 19)), 'latin1');
    let t = process.hrtime.bigint();
    const out = MP.decodeTransfer(big, 'base64');
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    t = process.hrtime.bigint();
    const ref = MP.base64DecodeSlow(big);
    const msRef = Number(process.hrtime.bigint() - t) / 1e6;
    return (Buffer.compare(a, src) === 0 && Buffer.compare(a, b) === 0 && Buffer.compare(c, dd) === 0 && out.length === 15 * 1048576
      && Buffer.compare(Buffer.from(out), Buffer.from(ref)) === 0 && ms < msRef) || J({ a: a.length, b: b.length, c: c.length, dd: dd.length, ms, msRef });
  });
  await check('Authentication-Results: topmost only, authserv-id must match, above Received, header.from = From domain', () => {
    const f = (ar, recvFirst) => MP.parseHeaderBlock((recvFirst ? 'Received: x\r\n' : '') + 'Authentication-Results: ' + ar + '\r\nReceived: y\r\nFrom: a@clients.example.test\r\n');
    const pass = 'mx.example.test; dmarc=pass header.from=clients.example.test';
    const r = [MP.parseAuthResults(f(pass), 'mx.example.test', 'clients.example.test'), MP.parseAuthResults(f(pass), null, 'clients.example.test'),
      MP.parseAuthResults(f(pass), 'other.example.test', 'clients.example.test'), MP.parseAuthResults(f(pass, true), 'mx.example.test', 'clients.example.test'),
      MP.parseAuthResults(f('mx.example.test; dmarc=pass header.from=evil.example.test'), 'mx.example.test', 'clients.example.test'),
      MP.parseAuthResults(f('mx.example.test; dmarc=fail header.from=clients.example.test'), 'mx.example.test', 'clients.example.test')];
    return J(r) === J(['pass', 'none', 'none', 'none', 'none', 'fail']) || J(r);
  });
  await check('From: one mailbox only (two mailboxes / a quoted fake address → null); RFC 2047 subject decoded, controls stripped', () => {
    const one = MP.parseFromAddress('"x <evil@bad.example.test>" <Agent@Clients.Example.Test>');
    const two = MP.parseFromAddress('a@clients.example.test, b@clients.example.test');
    const h = MP.headerInfo(MP.parseHeaderBlock('From: a@clients.example.test\r\nSubject: =?UTF-8?B?' + Buffer.from('تجريبي\u0007 — ملف').toString('base64') + '?=\r\n'), {});
    return (one === 'agent@clients.example.test' && two === null && h.subject === 'تجريبي — ملف') || J({ one, two, s: h.subject });
  });
  await check('MAX_FILE_MB clamps to 1..25, default 15', () => J([RUN.clampMaxFileMb(''), RUN.clampMaxFileMb('abc'), RUN.clampMaxFileMb('0'), RUN.clampMaxFileMb('99'), RUN.clampMaxFileMb('7')]) === J([15, 15, 1, 25, 7]));

  section('request gate: route, token, configuration');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: null });
    await check('GET → 405, another path → 404, no RPC, no socket', async () => {
      const a = await tick(server, db, { method: 'GET' });
      const b = await tick(server, db, { path: '/other' });
      return a.r.status === 405 && b.r.status === 404 && db.calls.length === 0 && a.connect.stats.connects + b.connect.stats.connects === 0;
    });
    await check('a missing token → 401 without any RPC; a wrong token → 401 after tx_mail_cron_ok; no socket', async () => {
      const a = await tick(server, db, { token: '' });
      const n0 = db.calls.length;
      const b = await tick(server, db, { token: 'wrong-token' });
      return a.r.status === 401 && a.r.body.code === 'unauthorized' && n0 === 0 && b.r.status === 401 && db.count('tx_mail_cron_ok') === 1 &&
        a.connect.stats.connects + b.connect.stats.connects === 0 && db.count('tx_mail_run_open') === 0;
    });
    await check('missing address → not_configured, no socket, no run_open', async () => {
      const a = await tick(server, db, { env: { MARSA_TX_MAIL_ADDRESS: '' } });
      return a.r.body.code === 'not_configured' && a.r.body.ok === false && a.connect.stats.connects === 0 && db.count('tx_mail_run_open') === 0;
    });
    await check('missing password → not_configured, no socket; the box last_error = not_configured (run_open + close)', async () => {
      const a = await tick(server, db, { env: { MARSA_TX_MAIL_PASSWORD: '' } });
      return a.r.body.code === 'not_configured' && a.connect.stats.connects === 0 && db.box.last_error === 'not_configured' && !db.box.lease && server.log.length === 0;
    });
    await check('box disabled → code off, no socket', async () => {
      db.box.enabled = false;
      const a = await tick(server, db);
      db.box.enabled = true;
      return a.r.body.code === 'off' && a.connect.stats.connects === 0;
    });
    await check('wrong IMAP password → imap_login, recorded as last_error, lease released', async () => {
      const a = await tick(server, db, { env: { MARSA_TX_MAIL_PASSWORD: 'not-the-password' } });
      return a.r.body.code === 'imap_login' && db.box.last_error === 'imap_login' && !db.box.lease && db.count('tx_mail_record_message') === 0;
    });
  });

  section('first enable seeds the cursor, imports nothing');
  await withServer(async server => {
    for (let i = 0; i < 3; i++) server.add(eml({ parts: [{ type: 'application/pdf', name: 'old-' + i + '.pdf', body: pdfBytes(40000, i) }] }));
    const db = createFakeDb({ uidvalidity: null, last_uid: null });
    const t = await tick(server, db);
    await check('first run: cursor = UIDNEXT-1, UIDVALIDITY stored, no record, no file fetched', () =>
      (t.r.body.ok && db.box.uidvalidity === server.box.uidvalidity && db.box.last_uid === 3 && db.count('tx_mail_record_message') === 0 && numSections(server).length === 0 &&
        server.sections.length === 0) || J({ body: t.r.body, box: db.box }));
    await check('first run without UIDNEXT falls back to UID SEARCH UID *', async () => {
      const db2 = createFakeDb({ uidvalidity: null });
      server.faults.noUidnext = true;
      await tick(server, db2);
      delete server.faults.noUidnext;
      return db2.box.last_uid === 3 && db2.count('tx_mail_record_message') === 0;
    });
    await check('the next tick only takes what arrived after the seed', async () => {
      server.add(eml({ subject: 'تجريبي — new', parts: [{ type: 'application/pdf', name: 'new.pdf', body: pdfBytes(40000, 99) }] }));
      const t2 = await tick(server, db);
      return (db.count('tx_mail_record_message') === 1 && db.box.last_uid === 4 && t2.r.body.counts.stored === 1) || J(t2.r.body);
    });
  });

  section('allowed sender: files uploaded at the SQL path');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const pdf = pdfBytes(120000, 1), png = pngBytes(50000, 2), xlsx = xlsxBytes(20000);
    const uid = server.add(eml({ from: CLIENT, subject: 'تجريبي — BL + invoice', parts: [
      { type: 'application/pdf', name: 'تجريبي-بوليصة.pdf', body: pdf },
      { type: 'image/png', name: 'scan.png', body: png },
      { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'packing.xlsx', body: xlsx }] }));
    SENSITIVE.push('تجريبي — BL + invoice', 'تجريبي-بوليصة.pdf', 'scan.png', 'packing.xlsx');
    const t = await tick(server, db);
    const items = [...db.items.values()];
    await check('3 files stored: upload path = the storage_path SQL returned, bytes identical, contentType = sniffed', () => {
      const ups = db.calls.filter(c => c.name === 'storage.upload').map(c => c.args);
      const ok = items.length === 3 && items.every(i => db.storage.has(i.path) && i.path.startsWith(ORG + '/inbox/' + i.id + '/') && i.state === 'queued') &&
        ups.every(u => items.some(i => i.path === u.path && i.mime === u.mime)) &&
        Buffer.compare(db.storage.get(items.find(i => i.mime === 'application/pdf').path).bytes, pdf) === 0 &&
        Buffer.compare(db.storage.get(items.find(i => i.mime === 'image/png').path).bytes, png) === 0 &&
        Buffer.compare(db.storage.get(items.find(i => i.mime === IR.ACCEPTED_MIMES.xlsx).path).bytes, xlsx) === 0;
      return (ok && t.r.body.counts.stored === 3 && t.r.body.counts.messages === 1) || J({ body: t.r.body, n: items.length });
    });
    await check('rows: source email, via mailbox, created_by = box id, branch from the box, meta.mail present', () =>
      items.every(i => i.source === 'email' && i.via === 'mailbox' && i.created_by === BOX && i.branch_id === BRANCH && i.meta.mail.from === CLIENT));
    await check('sha256 sent = sha256 of the decoded bytes; size = real decoded size', () => {
      const begin = db.calls.filter(c => c.name === 'tx_mail_begin_file').map(c => c.args.p_file);
      const p = begin.find(f => f.mime === 'application/pdf');
      return p.sha256 === crypto.createHash('sha256').update(pdf).digest('hex') && p.size === pdf.length;
    });
    await check('only the file parts were fetched, each once, with BODY.PEEK (never the whole message)', () => {
      const secs = server.sections.filter(s => s.uid === uid);
      const nums = secs.filter(s => /^\d/.test(s.section)).map(s => s.section).sort();
      return (J(nums) === J(['2', '3', '4']) && secs.every(s => s.peek) && !secs.some(s => s.section === '')) || J(secs);
    });
    await check('record_message payload: lowercased from, sanitized subject, dmarc none without authserv-id, message_key mid:', () => {
      const p = db.calls.find(c => c.name === 'tx_mail_record_message').args.p_msg;
      return p.from === CLIENT && p.subject === 'تجريبي — BL + invoice' && p.dmarc === 'none' && /^mid:[0-9a-f]{40}$/.test(p.message_key) && p.uid === uid &&
        p.received_at === '2026-12-10T08:00:00.000Z' && p.parts.length === 3 && p.parts.every(q => q.skip === null);
    });
    await check('cursor advanced, lease released, no error, no contract violation', () =>
      db.box.last_uid === uid && !db.box.lease && db.box.last_error === null && db.violations.length === 0 || J({ box: db.box, v: db.violations }));
    await check('a domain-rule sender is allowed too', async () => {
      server.add(eml({ from: DOMAIN_SENDER, parts: [{ type: 'application/pdf', name: 'd.pdf', body: pdfBytes(30000, 44) }] }));
      const t2 = await tick(server, db);
      return t2.r.body.counts.stored === 1 && db.msgByFrom(DOMAIN_SENDER)[0].state === 'done';
    });
  });

  section('DMARC (MARSA_TX_MAIL_AUTHSERV_ID set): fail is recorded and held even for an allowed sender');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0, authserv: true });
    const env = { MARSA_TX_MAIL_AUTHSERV_ID: 'mx.example.test' };
    const u1 = server.add(eml({ from: CLIENT, received: false, ar: 'mx.example.test; spf=fail; dmarc=fail header.from=clients.example.test', parts: [{ type: 'application/pdf', name: 'spoof.pdf', body: pdfBytes(30000, 11) }] }));
    const u2 = server.add(eml({ from: CLIENT, received: false, ar: 'mx.example.test; dmarc=pass header.from=clients.example.test', parts: [{ type: 'application/pdf', name: 'ok.pdf', body: pdfBytes(30000, 12) }] }));
    const t = await tick(server, db, { env });
    const recs = db.calls.filter(c => c.name === 'tx_mail_record_message').map(c => c.args.p_msg.dmarc);
    await check('dmarc fail → held, no bytes fetched; dmarc pass → stored', () =>
      (J(recs) === J(['fail', 'pass']) && numSections(server, u1).length === 0 && numSections(server, u2).length === 1 && t.r.body.counts.held === 1 && t.r.body.counts.stored === 1) || J({ recs, b: t.r.body }));
    await check('without the authserv-id the same headers give dmarc none', async () => {
      const db2 = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
      await tick(server, db2);
      const r2 = db2.calls.filter(c => c.name === 'tx_mail_record_message').map(c => c.args.p_msg.dmarc);
      return J(r2) === J(['none', 'none']) || J(r2);
    });
  });

  section('held sender: metadata only, no bytes fetched; «استلام» fetches on the next tick');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const uid = server.add(eml({ from: STRANGER, subject: 'تجريبي — from a stranger', parts: [{ type: 'application/pdf', name: 'stranger.pdf', body: pdfBytes(60000, 3) }] }));
    const uid2 = server.add(eml({ from: BLOCKED, subject: 'تجريبي — blocked', parts: [{ type: 'application/pdf', name: 'blocked.pdf', body: pdfBytes(60000, 4) }] }));
    SENSITIVE.push('تجريبي — from a stranger', 'stranger.pdf', 'تجريبي — blocked', 'blocked.pdf');
    const t = await tick(server, db);
    await check('held + denied: recorded, no BODY[part] fetch sent, no begin_file, no upload', () =>
      (numSections(server, uid).length === 0 && numSections(server, uid2).length === 0 && db.count('tx_mail_begin_file') === 0 && db.count('storage.upload') === 0 &&
        db.msgByFrom(STRANGER)[0].state === 'held' && db.msgByFrom(BLOCKED)[0].state === 'denied' && t.r.body.counts.held === 2 && db.box.last_uid === uid2) || J({ b: t.r.body, s: server.sections }));
    await check('after release: the next tick re-reads the structure and stores the file (verdict dup + pending parts)', async () => {
      db.release(db.msgByFrom(STRANGER)[0].key);
      const t2 = await tick(server, db);
      const m = db.msgByFrom(STRANGER)[0];
      return (t2.r.body.counts.stored === 1 && m.state === 'done' && numSections(server, uid).length === 1 && numSections(server, uid2).length === 0) || J({ b: t2.r.body, st: m.state });
    });
  });

  section('skip rules: inline / small images, tnef, types, magic bytes');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const realPdf = pdfBytes(45000, 8);
    const uid = server.add(eml({ from: CLIENT, parts: [
      { type: 'image/png', name: 'logo.png', disp: 'inline', cid: 'logo@example.test', body: pngBytes(2000, 1) },        // 2 inline
      { type: 'image/jpeg', name: 'tiny.jpg', body: jpgBytes(4000, 2) },                                                 // 3 small_image
      { type: 'application/ms-tnef', name: 'winmail.dat', body: filler(20000, 3) },                                      // 4 tnef
      { type: 'application/zip', name: 'docs.zip', body: zipBytes(20000) },                                              // 5 type
      { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'letter.docx', body: zipBytes(20000) },   // 6 type
      { type: 'application/pdf', name: 'invoice.pdf', body: exeBytes(30000) },                                           // 7 magic_mismatch
      { type: 'image/jpeg', name: 'really-a-pdf.jpg', body: realPdf },                                                   // 8 re-typed pdf
      { type: 'image/gif', name: 'anim.gif', body: gifBytes(40000) },                                                    // 9 type
      { type: 'image/png', name: 'photo.png', disp: 'inline', cid: 'photo@example.test', body: pngBytes(60000, 4) }]     // 10 inline but big → kept
    }));
    const t = await tick(server, db);
    const recorded = db.calls.find(c => c.name === 'tx_mail_record_message').args.p_msg.parts;
    const skipOf = no => (recorded.find(p => p.part_no === no) || {}).skip;
    await check('pre-classified: inline logo, small image, winmail.dat, zip, docx, gif', () => {
      const r = ['2', '3', '4', '5', '6', '9'].map(skipOf);
      return J(r) === J(['inline', 'small_image', 'tnef', 'type', 'type', 'type']) || J(recorded);
    });
    await check('skipped parts are never fetched (only 7, 8 and 10 are)', () => {
      const nums = numSections(server, uid).map(s => s.section).sort();
      return J(nums) === J(['10', '7', '8']) || J(nums);
    });
    await check('an .exe named .pdf: fetched, magic bytes refuse it → part_fail magic_mismatch (terminal skip), nothing uploaded for it', () => {
      const pf = db.calls.filter(c => c.name === 'tx_mail_part_fail').map(c => c.args.p_code);
      const p7 = [...db.parts.values()].find(p => p.part_no === '7');
      return J(pf) === J(['magic_mismatch']) && p7.state === 'skipped' && p7.skip_reason === 'magic_mismatch' && !p7.item_id;
    });
    await check('a PDF named .jpg is stored as application/pdf with a .pdf name; the big inline photo is kept', () => {
      const items = [...db.items.values()];
      const re = items.find(i => i.mime === 'application/pdf');
      return items.length === 2 && re && re.name === 'really-a-pdf.pdf' && Buffer.compare(db.storage.get(re.path).bytes, realPdf) === 0 &&
        items.some(i => i.mime === 'image/png') && t.r.body.counts.stored === 2 && t.r.body.counts.skipped === 7;
    });
    await check('no contract violation', () => db.violations.length === 0 || J(db.violations));
  });

  section('forwarded messages (message/rfc822) and depth');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const inner = eml({ from: 'agent2@clients.example.test', subject: 'تجريبي — inner', parts: [{ type: 'application/pdf', name: 'inner.pdf', body: pdfBytes(50000, 21) }] });
    const uid = server.add(eml({ from: CLIENT, subject: 'Fwd: تجريبي', parts: [{ type: 'message/rfc822', raw: inner }] }));
    const t = await tick(server, db);
    await check('the PDF inside the forwarded message is extracted at part 2.2 (BODY.PEEK[2.2])', () => {
      const nums = numSections(server, uid).map(s => s.section);
      const it = [...db.items.values()][0];
      return (J(nums) === J(['2.2']) && it && it.name === 'inner.pdf' && t.r.body.counts.stored === 1) || J({ nums, b: t.r.body });
    });
    await check('nesting deeper than 3 forwarded levels → skip depth (the deepest file is not fetched)', async () => {
      let m = eml({ from: 'deep@clients.example.test', parts: [{ type: 'application/pdf', name: 'deep.pdf', body: pdfBytes(40000, 31) }] });
      for (let i = 0; i < 3; i++) m = eml({ from: 'fw' + i + '@clients.example.test', parts: [{ type: 'message/rfc822', raw: m }] });
      const uid2 = server.add(eml({ from: CLIENT, parts: [{ type: 'message/rfc822', raw: m }] }));
      await tick(server, db);
      const rec = db.calls.filter(c => c.name === 'tx_mail_record_message').pop().args.p_msg.parts;
      return (rec.length === 1 && rec[0].skip === 'depth' && rec[0].part_no === '2.2.2.2' && numSections(server, uid2).length === 0) || J(rec);
    });
    await check('three forwarded levels are still extracted (2.2.2.2)', async () => {
      let m = eml({ from: 'deep@clients.example.test', parts: [{ type: 'application/pdf', name: 'deep3.pdf', body: pdfBytes(40000, 32) }] });
      for (let i = 0; i < 2; i++) m = eml({ from: 'fw' + i + '@clients.example.test', parts: [{ type: 'message/rfc822', raw: m }] });
      const uid3 = server.add(eml({ from: CLIENT, parts: [{ type: 'message/rfc822', raw: m }] }));
      await tick(server, db);
      const nums = numSections(server, uid3).map(s => s.section);
      return J(nums) === J(['2.2.2.2']) || J(nums);
    });
  });

  section('size: oversize skipped before reading; a 6 MB PDF in a 9 MB message is fetched alone');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const uid = server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'big.pdf', body: pdfBytes(2 * 1048576, 41) }] }));
    const t = await tick(server, db, { env: { MARSA_TX_MAIL_MAX_FILE_MB: '1' } });
    await check('MAX_FILE_MB=1: a 2 MB PDF is recorded as skip size and never fetched', () => {
      const rec = db.calls.find(c => c.name === 'tx_mail_record_message').args.p_msg.parts;
      return (rec[0].skip === 'size' && numSections(server, uid).length === 0 && t.r.body.counts.skipped === 1) || J(rec);
    });
    const big = pdfBytes(6 * 1048576, 42);
    const uid2 = server.add(eml({ from: CLIENT, parts: [
      { type: 'application/pdf', name: 'six-mb.pdf', body: big },
      { type: 'application/zip', name: 'extra.zip', body: zipBytes(650000) }] }));
    const msgBytes = server.box.messages.find(m => m.uid === uid2).raw.length;
    const t2 = await tick(server, db);
    await check('the message is > 9 MB; only BODY.PEEK[2] is fetched (the zip and the whole message are not)', () => {
      const secs = numSections(server, uid2);
      return (msgBytes > 9 * 1000000 && J(secs.map(s => s.section)) === J(['2']) && secs[0].bytes < msgBytes - 800000) || J({ msgBytes, secs });
    });
    await check('the 6 MB PDF is stored byte-identical', () => {
      const it = [...db.items.values()].find(i => i.name === 'six-mb.pdf');
      return it && Buffer.compare(db.storage.get(it.path).bytes, big) === 0 && t2.r.body.counts.stored === 1;
    });
    await check('the literal cap is checked before keeping: a part above the cap is read past and dropped (imap_literal), the session stays usable', async () => {
      const c = new IMAP.ImapClient({ connect: FI.createNodeConnect(server.port), host: 'imap.hostinger.com', port: 993 });
      await c.open(); await c.login(MAILBOX, PW); await c.examine('INBOX');
      let code = null;
      try { await c.uidFetch([uid2], '(UID BODY.PEEK[2])', 1048576); } catch (e) { code = e.code; }
      let after = null;
      try { after = await c.uidSearch('UID ' + uid2); } catch (e) { after = e.code; }
      const small = await c.uidFetch([uid2], '(UID BODY.PEEK[3])', 4 * 1048576);
      c.close();
      return (code === 'imap_literal' && J(after) === J([uid2]) && small.get(uid2) && !c.w.oversized) || J({ code, after });
    });
    await check('a tick with an oversized part literal (the cap below the server\'s size): that part skipped size, the next message still taken in', async () => {
      const db2 = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: server.box.uidnext - 1 });
      const u1 = server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'lies.pdf', body: pdfBytes(3 * 1048576, 43) }] }));
      server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'next.pdf', body: pdfBytes(30000, 44) }] }));
      server.faults.sizeLie = u1;        // BODYSTRUCTURE claims a small part; the literal is the real 4 MB
      const t3 = await tick(server, db2, { env: { MARSA_TX_MAIL_MAX_FILE_MB: '1' } });
      delete server.faults.sizeLie;
      const pf = db2.calls.filter(c => c.name === 'tx_mail_part_fail').map(c => c.args.p_code);
      return (t3.r.body.ok && J(pf) === J(['size']) && t3.r.body.counts.stored === 1 && db2.box.last_error === null && db2.box.last_uid === server.box.uidnext - 1) || J({ b: t3.r.body, pf, e: db2.box.last_error });
    });
  });

  section('idempotency: the same message twice, the same bytes twice');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const pdf = pdfBytes(70000, 51);
    const uid = server.add(eml({ from: CLIENT, msgid: '<same-1@clients.example.test>', parts: [{ type: 'application/pdf', name: 'a.pdf', body: pdf }] }));
    await tick(server, db);
    await check('a message seen again (cursor rewound) → verdict dup, no second begin_file / upload', async () => {
      const b0 = db.count('tx_mail_begin_file'), u0 = db.count('storage.upload');
      db.box.last_uid = 0;
      const t = await tick(server, db);
      return (db.count('tx_mail_begin_file') === b0 && db.count('storage.upload') === u0 && db.items.size === 1 && t.r.body.counts.messages === 0 && db.box.last_uid === uid) || J(t.r.body);
    });
    await check('the same bytes in another message → action duplicate, no upload', async () => {
      server.add(eml({ from: CLIENT, msgid: '<same-2@clients.example.test>', parts: [{ type: 'application/pdf', name: 'again.pdf', body: pdf }] }));
      const u0 = db.count('storage.upload');
      const t = await tick(server, db);
      const dup = [...db.items.values()].find(i => i.dup_of);
      return (dup && db.count('storage.upload') === u0 && t.r.body.counts.stored === 1) || J(t.r.body);
    });
    await check('an upload answered "already exists" counts as stored (finish_file is called)', async () => {
      db.faults.afterBegin = p => { const it = db.items.get(p.item_id); db.storage.set(it.path, { bytes: Buffer.alloc(it.size), mime: it.mime }); db.faults.afterBegin = null; };
      server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'exists.pdf', body: pdfBytes(30000, 52) }] }));
      const t = await tick(server, db);
      return t.r.body.counts.stored === 1 && t.r.body.counts.failed === 0;
    });
  });

  section('failure and retry');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'retry.pdf', body: pdfBytes(30000, 61) }] }));
    db.faults.uploadFail = 1;
    const t = await tick(server, db);
    await check('a failed upload → part_fail upload_failed (attempts 1, still pending), cursor still advances', () => {
      const p = [...db.parts.values()][0];
      return t.r.body.counts.failed === 1 && p.state === 'pending' && p.attempts === 1 && p.last_error === 'upload_failed' && db.box.last_uid === 1;
    });
    await check('the next tick takes it from retry_parts and stores it', async () => {
      const t2 = await tick(server, db);
      const p = [...db.parts.values()][0];
      return (t2.r.body.counts.stored === 1 && p.state === 'stored' && db.storage.size === 1) || J(t2.r.body);
    });
  });

  section('UIDVALIDITY change');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    server.add(eml({ from: CLIENT, parts: [] }));
    const held = server.add(eml({ from: STRANGER, msgid: '<held-uv@elsewhere.example.test>', parts: [{ type: 'application/pdf', name: 'uv.pdf', body: pdfBytes(30000, 71) }] }));
    await tick(server, db);
    const m = db.msgByFrom(STRANGER)[0];
    db.release(m.key);
    const newV = server.changeUidValidity();
    server.reset();
    const t = await tick(server, db, { now: () => Date.parse('2026-12-10T09:00:00Z') });
    await check('released message found again by UID SEARCH HEADER Message-ID and stored', () => {
      const searched = server.log.some(l => l.verb === 'UID SEARCH' && /HEADER Message-ID "<held-uv@elsewhere\.example\.test>"/.test(l.line));
      return (searched && m.state === 'done' && t.r.body.counts.stored === 1) || J({ log: server.log.map(l => l.line), st: m.state, b: t.r.body });
    });
    await check('the cursor moves to the new UIDVALIDITY (re-scan SINCE, already-known messages are dup, no history import)', () =>
      (db.box.uidvalidity === newV && db.box.last_uid === server.box.uidnext - 1 && server.log.some(l => /UID SEARCH SINCE/.test(l.line)) && held !== null) || J(db.box));
    await check('a retry part whose message is gone after a UIDVALIDITY change → part_fail gone', async () => {
      const db2 = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: server.box.uidnext - 1 });
      // a pending part of a message the mailbox no longer has
      const mid = '<vanished@clients.example.test>';
      const key = IR.messageKey({ message_id: mid });
      db2.messages.set(key, { id: uuid(), key, uidvalidity: 1, uid: 77, from: CLIENT, message_id_hdr: mid, parts: [], state: 'accepted' });
      const pid = uuid();
      db2.parts.set(pid, { id: pid, message_id: db2.messages.get(key).id, part_no: '2', state: 'pending', attempts: 0 });
      db2.messages.get(key).parts.push(pid);
      const t2 = await tick(server, db2);
      const p = db2.parts.get(pid);
      return (p.last_error === 'gone' && p.attempts === 1 && t2.r.body.counts.failed === 1) || J({ p, b: t2.r.body });
    });
  });

  section('UIDVALIDITY change: a failure before a safe floor keeps the old cursor');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    for (let i = 0; i < 3; i++) server.add(eml({ from: CLIENT, parts: [] }));
    await tick(server, db);
    const oldV = db.box.uidvalidity, oldU = db.box.last_uid;
    server.changeUidValidity();
    server.faults.sinceNo = true;
    const t = await tick(server, db);
    delete server.faults.sinceNo;
    const closeArgs = db.calls.filter(c => c.name === 'tx_mail_close').pop().args.p_payload;
    await check('the SINCE search fails → tx_mail_close keeps the OLD UIDVALIDITY and cursor (never the new one with last_uid 0: no whole-mailbox import); the error is imap_no', () =>
      (closeArgs.uidvalidity === oldV && closeArgs.last_uid === oldU && closeArgs.error === 'imap_no' && db.box.uidvalidity === oldV && db.box.last_uid === oldU
        && t.r.body.code === 'imap_no') || J({ closeArgs, box: db.box, b: t.r.body }));
    await check('the next tick resyncs: the cursor floor is the first message of the window (or UIDNEXT-1), never 0', async () => {
      const recs0 = db.count('tx_mail_record_message');
      await tick(server, db, { now: () => Date.parse('2026-12-10T09:00:00Z') });
      return (db.box.uidvalidity === server.box.uidvalidity && db.box.last_uid === server.box.uidnext - 1 && db.count('tx_mail_record_message') - recs0 === 3) || J({ box: db.box });
    });
  });

  section('a message the server cannot describe never blocks the cursor');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const bad = server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'broken.pdf', body: pdfBytes(20000, 111) }] }));
    const good = server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'fine.pdf', body: pdfBytes(20000, 112) }] }));
    server.faults.fetchNo = bad;
    const t = await tick(server, db);
    delete server.faults.fetchNo;
    await check('UID FETCH answered NO for one message → logged describe_failed, the cursor passes it, the next message is stored, no error', () =>
      (t.r.body.ok && t.logs.includes('describe_failed') && db.box.last_uid === good && db.box.last_error === null && t.r.body.counts.stored === 1) || J({ b: t.r.body, logs: t.logs, box: db.box }));
  });

  section('a reused Message-ID never borrows another sender\'s verdict');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const mid = '<shared-id@clients.example.test>';
    server.add(eml({ from: CLIENT, msgid: mid, parts: [{ type: 'application/pdf', name: 'real.pdf', body: pdfBytes(20000, 121) }] }));
    const imp = server.add(eml({ from: STRANGER, msgid: mid, parts: [{ type: 'application/pdf', name: 'impostor.pdf', body: pdfBytes(20000, 122) }] }));
    SENSITIVE.push('real.pdf', 'impostor.pdf');
    const t = await tick(server, db);
    const keys = db.calls.filter(c => c.name === 'tx_mail_record_message').map(c => c.args.p_msg.message_key);
    await check('the same Message-ID from another sender → another key, held on its own; its bytes are never fetched', () =>
      (keys.length === 2 && keys[0] !== keys[1] && db.msgByFrom(STRANGER)[0].state === 'held' && numSections(server, imp).length === 0 && t.r.body.counts.stored === 1) || J({ keys, b: t.r.body }));
  });

  section('CPU bound: decoded bytes per tick');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    const uid = server.add(eml({ from: CLIENT, parts: [1, 2, 3].map(i => ({ type: 'application/pdf', name: 'cpu' + i + '.pdf', body: pdfBytes(30000, 130 + i) })) }));
    const t = await tick(server, db, { limits: { maxDecodedBytesPerTick: 50000 } });
    const m = db.msgByFrom(CLIENT).find(x => x.uid === uid);
    const pend = m.parts.map(id => db.parts.get(id)).filter(p => p.state === 'pending').length;
    const t2 = await tick(server, db);
    const pend2 = m.parts.map(id => db.parts.get(id)).filter(p => p.state === 'pending').length;
    await check('over maxDecodedBytesPerTick no new part is fetched (budget); the rest is taken from retry_parts next tick', () =>
      (t.r.body.counts.stored === 2 && pend === 1 && t.logs.includes('budget') && db.box.last_uid === uid && pend2 === 0 && t2.r.body.counts.stored === 1) || J({ b: t.r.body, pend, pend2, b2: t2.r.body }));
    await check('the default bound is 40 MB of decoded bytes per tick', () => RUN.DEFAULT_LIMITS.maxDecodedBytesPerTick === 40 * 1048576);
  });

  section('budget');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    for (let i = 0; i < 4; i++) server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'b' + i + '.pdf', body: pdfBytes(20000, 80 + i) }] }));
    let T = Date.parse('2026-12-10T09:00:00Z');
    db.faults.afterRecord = () => { T += 61000; };
    const t = await tick(server, db, { now: () => T });
    await check('no new message after 60 s: one message handled, the cursor stops right after it', () =>
      (db.count('tx_mail_record_message') === 1 && db.box.last_uid === 1 && t.r.body.counts.stored === 1 && t.logs.includes('budget')) || J({ b: t.r.body, box: db.box, logs: t.logs }));
    await check('no new part after 90 s: parts not reached stay pending and are taken next tick', async () => {
      db.faults.afterRecord = null;
      const uid = server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'p1.pdf', body: pdfBytes(20000, 90) }, { type: 'application/pdf', name: 'p2.pdf', body: pdfBytes(20000, 91) }] }));
      db.box.last_uid = uid - 1;
      let T2 = Date.parse('2026-12-10T10:00:00Z');
      db.faults.afterBegin = () => { T2 += 91000; };
      const t2 = await tick(server, db, { now: () => T2 });
      db.faults.afterBegin = null;
      const m = db.msgByFrom(CLIENT).find(x => x.uid === uid);
      const pend = m.parts.map(id => db.parts.get(id)).filter(p => p.state === 'pending').length;
      const t3 = await tick(server, db);
      const pend2 = m.parts.map(id => db.parts.get(id)).filter(p => p.state === 'pending').length;
      return (t2.r.body.counts.stored === 1 && pend === 1 && db.box.last_uid >= uid && pend2 === 0 && t3.r.body.counts.stored >= 1) || J({ b2: t2.r.body, pend, pend2, b3: t3.r.body });
    });
    await check('at most 10 new messages per tick', async () => {
      const db2 = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: server.box.uidnext - 1 });
      const first = server.box.uidnext;
      for (let i = 0; i < 12; i++) server.add(eml({ from: CLIENT, parts: [] }));
      await tick(server, db2);
      return db2.count('tx_mail_record_message') === 10 && db2.box.last_uid === first + 9;
    });
  });

  section('box switched off mid-run');
  await withServer(async server => {
    const db = createFakeDb({ uidvalidity: server.box.uidvalidity, last_uid: 0 });
    server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'k1.pdf', body: pdfBytes(20000, 101) }] }));
    server.add(eml({ from: CLIENT, parts: [{ type: 'application/pdf', name: 'k2.pdf', body: pdfBytes(20000, 102) }] }));
    db.faults.afterRecord = () => { db.box.enabled = false; };
    const t = await tick(server, db);
    await check('kill switch: begin_file answers off → the tick stops (code off), nothing uploaded, no second message', () =>
      (t.r.body.code === 'off' && db.count('storage.upload') === 0 && db.count('tx_mail_record_message') === 1) || J(t.r.body));
  });

  section('no secrets, addresses, subjects or file names in logs or responses');
  await check('captured console + every response: none of the password / mailbox / sender addresses / subjects / file names', () => {
    const text = captured.join('\n') + '\n' + outputs.map(o => J(o)).join('\n');
    const hits = SENSITIVE.filter(s => text.includes(s) || text.includes(J(s).slice(1, -1)));
    return hits.length === 0 || 'leaked: ' + J(hits);
  });
  await check('every log line is a fixed code', () => {
    const bad = captured.filter(l => !/^tx-mail-intake: [a-z_]+$/.test(l));
    return bad.length === 0 || J(bad.slice(0, 5));
  });
  await check('every response body is {ok, code, counts:{messages, stored, held, skipped, failed}} with numbers only', () =>
    outputs.every(o => J(Object.keys(o.body)) === J(['ok', 'code', 'counts']) && /^[a-z_]+$/.test(o.body.code) &&
      J(Object.keys(o.body.counts)) === J(['messages', 'stored', 'held', 'skipped', 'failed']) && Object.values(o.body.counts).every(Number.isInteger)));
  await check('an error object never carries server text or the password (TxMailError has a code only)', () => {
    const e = new IMAP.TxMailError('imap_login');
    return e.message === 'imap_login' && J(e) === J({ name: 'TxMailError', code: 'imap_login' });
  });
  await check('no fetch() call was made by the modules', () => fetchCalls === 0);

  realOut('\n' + nPass + ' passed, ' + nFail + ' failed');
  if (nFail) { realOut(fails.join('\n')); process.exit(1); }
  process.exit(0);
})().catch(e => { realOut('FATAL ' + (e && e.stack)); process.exit(2); });
