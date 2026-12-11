/*
  Marsa — «إيميل المعاملات» one intake tick (tx-mail-intake). The whole flow lives here so that the node tests drive the
  REAL code; index.ts only supplies Deno pieces (env, the service-role RPC client, Storage upload, the Deno TLS connect).
  Plain classic script (no import / export, no require), ES2020, no network of its own, no env access of its own.
  The merged API of imap-read.js + mail-parse.js + intake-rules.js is passed as `deps` (falls back to
  globalThis.MarsaTxMail at call time).

  handleRequest({method, path, token, env(name), rpc(name, args), upload(path, bytes, mime), connect, now?, log?, deps?, limits?})
    → {status, body:{ok, code, counts:{messages, stored, held, skipped, failed}}}
    - POST /run only (404 / 405 otherwise); header x-tx-mail-token checked by RPC tx_mail_cron_ok (401 otherwise);
    - MARSA_TX_MAIL_ADDRESS / MARSA_TX_MAIL_ORG / MARSA_TX_MAIL_PASSWORD missing → code 'not_configured', no socket is
      ever opened (with an address and an org, the box's last_error is set to not_configured through run_open + close);
      MARSA_TX_MAIL_ORG (the org's slug or id) binds the mailbox to its org on the server side (run_open);
    - MARSA_TX_MAIL_AUTHSERV_ID (DMARC; without it no sender is verified, so known senders are held too);
      MARSA_TX_MAIL_MAX_FILE_MB optional (1..25, default 15).
  runTick({...}) → {ok, code, counts}: run_open → LOGIN → EXAMINE INBOX → seed (first enable) or new UIDs (≤ 10) →
    per message: BODYSTRUCTURE + header fields → walk → classify → tx_mail_record_message → per returned part:
    BODY.PEEK[part] → decode → sniff → sha256 → tx_mail_begin_file → upload (upsert false) → tx_mail_finish_file;
    then the released messages and the retry parts of run_open; then tx_mail_close (cursor + last error + lease).
    CPU bounds (an Edge isolate has a small CPU allowance): the sniff walks the ZIP structure, base64 is decoded natively,
    and no new part is fetched once maxDecodedBytesPerTick were decoded in this tick (the rest: retry_parts next tick).
    A message the server refuses to describe (NO / an oversized header literal) is logged 'describe_failed' and passed:
    it never blocks the cursor.
  Logs and responses carry FIXED codes and numbers only: never the password, an address, a subject, a file name or bytes.
*/
(function () {
  'use strict';

  const INTAKE_RUN_VERSION = 'tx-mail-run-1.1.0';
  const IMAP_HOST = 'imap.hostinger.com';
  const IMAP_PORT = 993;
  const DEFAULT_LIMITS = Object.freeze({
    maxMessages: 10,          // new messages per tick
    newMessageMs: 60000,      // no new message (or released message) is started after this
    totalMs: 90000,           // no new part fetch is started after this
    imapMs: 100000,           // the IMAP session's own hard deadline
    connectMs: 10000,
    cmdMs: 60000,
    resyncDays: 2,            // UIDVALIDITY changed: messages of the last days are looked at again (keys make it idempotent)
    maxDecodedBytesPerTick: 40 * 1048576   // no new part fetch is started after this many decoded bytes in one tick
  });
  const HEADER_FIELDS = '(UID INTERNALDATE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID AUTHENTICATION-RESULTS RECEIVED)])';
  const HEADER_CAP = 1048576;
  const NORMAL_CODES = ['off', 'none', 'busy', 'forbidden'];
  const PASS_CODES = ['imap_login', 'imap_timeout', 'imap_command_forbidden', 'imap_tls', 'imap_no', 'imap_parse', 'imap_literal', 'record_failed'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const zero = () => ({ messages: 0, stored: 0, held: 0, skipped: 0, failed: 0 });
  const errCode = e => (e && typeof e.code === 'string' ? e.code : 'error');
  const toCloseCode = c => (PASS_CODES.includes(c) ? c : 'internal');
  function imapDate(ms) {
    const d = new Date(ms);
    return d.getUTCDate() + '-' + MONTHS[d.getUTCMonth()] + '-' + d.getUTCFullYear();
  }
  function clampMb(v) {
    const s = String(v === null || v === undefined ? '' : v).trim();
    const n = Number(s);
    if (s === '' || !Number.isFinite(n)) return 15;
    return Math.min(25, Math.max(1, Math.floor(n)));
  }
  const quotable = s => /^[\x21-\x7e]{1,200}$/.test(s) && !/["\\]/.test(s);
  class CodeError extends Error { constructor(code) { super(code); this.code = code; } }

  /* ================================================================ one tick */
  async function runTick(opts) {
    const o = opts || {};
    const M = o.deps || globalThis.MarsaTxMail;
    const L = Object.assign({}, DEFAULT_LIMITS, o.limits || {});
    const now = typeof o.now === 'function' ? o.now : () => Date.now();
    const log = c => { try { if (typeof o.log === 'function') o.log(String(c)); } catch (e) { /* never fails the tick */ } };
    const rpc = o.rpc;
    const counts = zero();
    const t0 = now();
    const maxBytes = clampMb(o.maxFileMb) * 1048576;

    let open;
    try { open = await rpc('tx_mail_run_open', { p_address: o.address, p_org: o.org }); }
    catch (e) { log('rpc_error'); return { ok: false, code: 'rpc_error', counts }; }
    if (!open || open.ok !== true) {
      const code = open && NORMAL_CODES.includes(open.code) ? open.code : 'none';
      log(code);
      return { ok: code !== 'forbidden', code, counts };
    }
    const box = open.box_id;
    const maxFiles = Number.isInteger(open.max_files_per_msg) && open.max_files_per_msg > 0 ? open.max_files_per_msg : 20;
    const state = { uidvalidity: open.uidvalidity === null || open.uidvalidity === undefined ? null : Number(open.uidvalidity),
      lastUid: open.last_uid === null || open.last_uid === undefined ? null : Number(open.last_uid) };
    const done = new Set();          // part ids handled in this tick (a part never runs twice per tick)
    let decoded = 0;                 // bytes decoded in this tick (the CPU bound)
    let stop = null;                 // 'off' (box turned off meanwhile) | 'budget'
    const imap = new M.ImapClient({ connect: o.connect, host: IMAP_HOST, port: IMAP_PORT, budget: M.imapBudget(L.imapMs),
      connectMs: L.connectMs, cmdMs: L.cmdMs, onCommand: o.onImapCommand });

    const partFail = async (partId, code) => {
      try { await rpc('tx_mail_part_fail', { p_part: partId, p_code: code }); } catch (e) { log('rpc_error'); }
    };

    // header fields + BODYSTRUCTURE of one UID → {payload, leaves, parts} | null (message gone)
    async function describe(uid) {
      const got = await imap.uidFetch([uid], HEADER_FIELDS, HEADER_CAP);
      const items = got.get(uid);
      if (!items) return null;
      const fields = M.parseHeaderBlock(M.headerFieldsBytes(items) || new Uint8Array(0));
      const h = M.headerInfo(fields, { authservId: o.authservId });
      const internal = typeof items.INTERNALDATE === 'string' ? M.parseDate(items.INTERNALDATE) : null;
      const st = M.walkStructure(items.BODYSTRUCTURE, { maxDepth: 3, maxLeaves: 50 });
      const parts = M.classifyParts(st.leaves, { maxBytes, maxFiles });
      const leaves = new Map(st.leaves.map(l => [String(l.part_no), l]));
      const byNo = new Map(parts.map(p => [p.part_no, p]));
      const payload = {
        message_key: M.messageKey({ message_id: h.message_id, from: h.from || '', uidvalidity: state.uidvalidity, uid }),
        uidvalidity: state.uidvalidity, uid,
        from: h.from || '',
        subject: M.safeHeader(h.subject, 200),
        received_at: internal || h.date || null,
        message_id_hdr: h.message_id_hdr,
        dmarc: h.dmarc,
        parts: parts.map(p => ({ part_no: p.part_no, name: p.name, mime: p.mime, size: p.size, inline: p.inline, skip: p.skip }))
      };
      return { payload, leaves, byNo };
    }

    // one part: fetch (peek) → decode → sniff → sha256 → begin → upload → finish. → 'ok' | 'off' | 'budget'
    async function processPart(uid, d, partId, partNo) {
      if (done.has(partId)) return 'ok';
      if (now() - t0 >= L.totalMs || decoded >= L.maxDecodedBytesPerTick) return 'budget';
      done.add(partId);
      const leaf = d.leaves.get(String(partNo));
      const info = d.byNo.get(String(partNo));
      if (!leaf || !info) { await partFail(partId, 'gone'); counts.failed++; return 'ok'; }
      let raw;
      try {
        const got = await imap.uidFetch([uid], '(UID BODY.PEEK[' + String(partNo) + '])', M.fetchCap(maxBytes));
        raw = M.sectionBytes(got.get(uid), String(partNo));
      } catch (e) {
        const c = errCode(e);
        // larger than the cap: read past and dropped by the client (the session stays usable) → skipped size, go on
        if (c === 'imap_literal') { await partFail(partId, 'size'); counts.skipped++; return 'ok'; }
        if (c === 'imap_timeout') { await partFail(partId, 'fetch_timeout'); counts.failed++; throw e; }
        if (c === 'imap_no') { await partFail(partId, 'gone'); counts.failed++; return 'ok'; }
        throw e;
      }
      if (!raw) { await partFail(partId, 'gone'); counts.failed++; return 'ok'; }
      let bytes = M.decodeTransfer(raw, leaf.enc);
      decoded += Math.max(bytes.length, raw.length);
      raw = null;
      if (!bytes.length) { await partFail(partId, 'empty'); counts.skipped++; return 'ok'; }
      if (bytes.length > maxBytes) { await partFail(partId, 'size'); counts.skipped++; return 'ok'; }
      const mime = M.sniffMime(bytes, info.kind);
      if (!mime) { await partFail(partId, 'magic_mismatch'); counts.skipped++; return 'ok'; }
      const file = { name: M.fileNameFor(info.name, mime), mime, size: bytes.length, sha256: await M.sha256Hex(bytes) };
      let b;
      try { b = await rpc('tx_mail_begin_file', { p_part: partId, p_file: file }); }
      catch (e) { log('begin_failed'); await partFail(partId, 'upload_failed'); counts.failed++; return 'ok'; }
      if (!b || b.ok !== true) {
        if (b && b.code === 'off') return 'off';
        await partFail(partId, 'upload_failed'); counts.failed++; return 'ok';
      }
      if (b.action === 'upload') {
        let up;
        try { up = await o.upload(String(b.storage_path), bytes, mime); } catch (e) { up = { ok: false }; }
        bytes = null;
        if (!up || (!up.ok && !up.exists)) { log('upload_failed'); await partFail(partId, 'upload_failed'); counts.failed++; return 'ok'; }
        let fin;
        try { fin = await rpc('tx_mail_finish_file', { p_part: partId }); }
        catch (e) { log('upload_failed'); await partFail(partId, 'upload_failed'); counts.failed++; return 'ok'; }
        if (fin && fin.ok === false) {
          if (fin.code === 'off') return 'off';
          await partFail(partId, 'upload_failed'); counts.failed++; return 'ok';
        }
        if (fin && fin.state === 'skipped') { counts.skipped++; return 'ok'; }   // hidden by the staff meanwhile
        counts.stored++;
      } else if (b.action === 'duplicate' || b.action === 'known') counts.stored++;
      else counts.skipped++;
      return 'ok';
    }

    async function runFetchList(uid, d, list) {
      for (const f of Array.isArray(list) ? list : []) {
        const r = await processPart(uid, d, f.part_id, f.part_no);
        if (r !== 'ok') return r;
      }
      return 'ok';
    }

    // record one described message → 'ok' | 'off' | 'budget'
    async function record(uid, d, isNew) {
      let rec;
      try { rec = await rpc('tx_mail_record_message', { p_box: box, p_msg: d.payload }); }
      catch (e) { throw new CodeError('record_failed'); }
      if (!rec || rec.ok !== true) {
        if (rec && rec.code === 'off') return 'off';
        throw new CodeError('record_failed');
      }
      if (rec.verdict !== 'dup') {
        if (isNew) counts.messages++;
        counts.skipped += d.payload.parts.filter(p => p.skip).length;
        if (rec.verdict === 'held' || rec.verdict === 'denied') counts.held++;
      }
      return runFetchList(uid, d, rec.fetch);
    }

    // a stored message in the current mailbox: same UIDVALIDITY → its UID; else UID SEARCH HEADER Message-ID. The found
    // message must give the same message key (sender-bound) AND the same sender (never another message's bytes).
    async function locate(ref) {
      const sameV = state.uidvalidity !== null && Number(ref.uidvalidity) === state.uidvalidity;
      let cands = [];
      if (sameV && Number(ref.uid) > 0) cands = [Number(ref.uid)];
      else if (typeof ref.message_id_hdr === 'string' && quotable(ref.message_id_hdr)) {
        cands = (await imap.uidSearch('HEADER Message-ID "' + ref.message_id_hdr + '"')).slice(0, 5);
      }
      for (const uid of cands) {
        const d = await describeSafe(uid);
        if (d && d.payload.message_key === ref.message_key && (typeof ref.from_norm !== 'string' || d.payload.from === ref.from_norm)) return { uid, d };
      }
      return null;
    }
    // describe, where a message the server refuses (NO) or whose header is too large is passed, never fatal → d | null
    async function describeSafe(uid) {
      try { return await describe(uid); } catch (e) {
        const c = errCode(e);
        if (c === 'imap_no' || c === 'imap_literal') { log('describe_failed'); return null; }
        throw e;
      }
    }

    let fatal = null;
    try {
      await imap.open();
      await imap.login(o.address, o.password);
      const ex = await imap.examine('INBOX');
      if (state.uidvalidity === null) {
        // first enable: no history. The cursor starts at UIDNEXT-1.
        let next = ex.uidnext;
        if (!next) { const all = await imap.uidSearch('UID *'); next = (all.length ? all[all.length - 1] : 0) + 1; }
        state.uidvalidity = ex.uidvalidity;
        state.lastUid = Math.max(0, next - 1);
        log('seeded');
      } else {
        let uids;
        let resync = false;
        if (ex.uidvalidity !== state.uidvalidity) {
          resync = true;
          log('uidvalidity_changed');
          // the search first, while the old (UIDVALIDITY, cursor) is still what tx_mail_close would write: a failure here
          // keeps the old values (the next tick resyncs again), never "new UIDVALIDITY + cursor 0" (a whole-mailbox import)
          uids = await imap.uidSearch('SINCE ' + imapDate(now() - L.resyncDays * 86400000));
          state.uidvalidity = ex.uidvalidity;
          state.lastUid = uids.length ? Math.max(0, uids[0] - 1) : (ex.uidnext ? Math.max(0, ex.uidnext - 1) : 0);
        } else {
          const last = state.lastUid || 0;
          uids = (await imap.uidSearch('UID ' + (last + 1) + ':*')).filter(u => u > last);
        }
        const batch = uids.slice(0, L.maxMessages);
        for (const uid of batch) {
          if (now() - t0 >= L.newMessageMs) { stop = 'budget'; break; }
          const d = await describeSafe(uid);
          if (d) {
            const r = await record(uid, d, true);
            if (r === 'off') { stop = 'off'; break; }
            state.lastUid = Math.max(state.lastUid, uid);
            if (r === 'budget') { stop = 'budget'; break; }
          } else state.lastUid = Math.max(state.lastUid, uid);
        }
        if (resync && !stop && uids.length <= L.maxMessages && ex.uidnext) state.lastUid = Math.max(state.lastUid, ex.uidnext - 1);

        // released messages (staff pressed «استلام»): recorded again, which returns their pending parts
        for (const ref of Array.isArray(open.released) ? open.released : []) {
          if (stop) break;
          if (now() - t0 >= L.newMessageMs) { stop = 'budget'; break; }
          const hit = await locate(ref);
          if (!hit) { log('gone'); continue; }
          if (decoded >= L.maxDecodedBytesPerTick) { stop = 'budget'; break; }
          const r = await record(hit.uid, hit.d, false);
          if (r !== 'ok') { stop = r; break; }
        }
        // parts left pending by an earlier tick (failed once, or not reached before the budget)
        const groups = new Map();
        for (const p of Array.isArray(open.retry_parts) ? open.retry_parts : []) {
          if (!p || !p.part_id || done.has(p.part_id)) continue;
          if (!groups.has(p.message_id)) groups.set(p.message_id, { ref: p, parts: [] });
          groups.get(p.message_id).parts.push(p);
        }
        for (const g of groups.values()) {
          if (stop) break;
          if (now() - t0 >= L.totalMs) { stop = 'budget'; break; }
          const hit = await locate(g.ref);
          if (!hit) {
            for (const p of g.parts) if (!done.has(p.part_id)) { done.add(p.part_id); await partFail(p.part_id, 'gone'); counts.failed++; }
            continue;
          }
          const r = await runFetchList(hit.uid, hit.d, g.parts);
          if (r !== 'ok') { stop = r; break; }
        }
      }
    } catch (e) {
      fatal = toCloseCode(errCode(e));
      log(fatal);
    } finally {
      try { await imap.logout(); } catch (e) { /* best effort */ }
    }
    if (stop === 'budget') log('budget');
    try {
      await rpc('tx_mail_close', { p_box: box, p_payload: { uidvalidity: state.uidvalidity, last_uid: state.lastUid, error: fatal } });
    } catch (e) { log('rpc_error'); }
    if (fatal) return { ok: false, code: fatal, counts };
    if (stop === 'off') return { ok: true, code: 'off', counts };
    return { ok: true, code: 'ok', counts };
  }

  /* ================================================================ the HTTP request */
  async function handleRequest(opts) {
    const o = opts || {};
    const reply = (status, ok, code, counts) => ({ status, body: { ok, code, counts: counts || zero() } });
    if (o.path !== '/run') return reply(404, false, 'not_found');
    if (o.method !== 'POST') return reply(405, false, 'method_not_allowed');
    const token = typeof o.token === 'string' ? o.token : '';
    if (!token || token.length > 512) return reply(401, false, 'unauthorized');
    let allowed;
    try { allowed = (await o.rpc('tx_mail_cron_ok', { p_token: token })) === true; }
    catch (e) { if (typeof o.log === 'function') o.log('rpc_error'); return reply(500, false, 'rpc_error'); }
    if (!allowed) return reply(401, false, 'unauthorized');

    const env = k => { try { const v = o.env(k); return v === null || v === undefined ? '' : String(v); } catch (e) { return ''; } };
    const address = env('MARSA_TX_MAIL_ADDRESS').trim().toLowerCase();
    const org = env('MARSA_TX_MAIL_ORG').trim().toLowerCase();
    const password = env('MARSA_TX_MAIL_PASSWORD');
    if (!address || !org) return reply(200, false, 'not_configured');
    if (!password) {
      // the admin card shows the reason: last_error = not_configured (no socket is opened)
      try {
        const open = await o.rpc('tx_mail_run_open', { p_address: address, p_org: org });
        if (open && open.ok === true) {
          await o.rpc('tx_mail_close', { p_box: open.box_id, p_payload: { uidvalidity: open.uidvalidity === undefined ? null : open.uidvalidity,
            last_uid: open.last_uid === undefined ? null : open.last_uid, error: 'not_configured' } });
        }
      } catch (e) { if (typeof o.log === 'function') o.log('rpc_error'); }
      return reply(200, false, 'not_configured');
    }
    const r = await runTick({ address, org, password, authservId: env('MARSA_TX_MAIL_AUTHSERV_ID').trim() || null,
      maxFileMb: env('MARSA_TX_MAIL_MAX_FILE_MB'), rpc: o.rpc, upload: o.upload, connect: o.connect, now: o.now, log: o.log,
      deps: o.deps, limits: o.limits, onImapCommand: o.onImapCommand });
    return reply(200, r.ok, r.code, r.counts);
  }

  const API = { INTAKE_RUN_VERSION, IMAP_HOST, IMAP_PORT, DEFAULT_LIMITS, runTick, handleRequest, clampMaxFileMb: clampMb };
  (typeof module === 'object' && module.exports) ? (module.exports = API) : (globalThis.MarsaTxMail = Object.assign(globalThis.MarsaTxMail || {}, API));
})();
