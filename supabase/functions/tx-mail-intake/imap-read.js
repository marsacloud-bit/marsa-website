/*
  Marsa — «إيميل المعاملات» READ-ONLY IMAP client (tx-mail-intake). Adapted by copy from inbox-sync/email-live.js
  (Wire, response lexer, ImapClient), with every write and every outbound-mail path removed.
  Plain classic script (no import / export, no require), ES2020, no network of its own, no env: the socket is INJECTED
  as connect(host, port, {timeoutMs}) → Promise<{read() → Promise<Uint8Array|null>, write(bytes) → Promise, close()}>
  (index.ts wraps the Deno TLS connect; the node tests wrap net.connect against a loopback fake server).
  TextEncoder / TextDecoder are looked up at CALL time only.

  Binding rules implemented here:
    - a command allowlist: LOGIN, CAPABILITY, EXAMINE, UID SEARCH, UID FETCH, LOGOUT, NOOP. Anything else throws
      TxMailError('imap_command_forbidden') BEFORE a byte is written. UID FETCH accepts only BODY.PEEK[...] sections
      (never BODY[...] or RFC822 / RFC822.TEXT, which would mark a message as read);
    - CR / LF / NUL inside a command string is refused (no command injection through a header value);
    - LOGIN sends the user and password as quoted strings, or as literals when they hold 8-bit / control characters;
    - FETCH literals are read by byte count, with a caller-set cap (maxLiteral) checked BEFORE the bytes are read; a
      literal above the cap is read past and dropped in bounded chunks (never kept in memory; the session stays usable)
      and the command then throws TxMailError('imap_literal'); above HARD_LITERAL the socket is closed instead;
    - errors are TxMailError with FIXED codes only: no command line, no server text, no password ever reaches a message.
*/
(function () {
  'use strict';

  const IMAP_READ_VERSION = 'tx-mail-imap-1.1.0';
  const MAX_LINE = 1048576;
  const HARD_LITERAL = 64 * 1048576;       // a literal larger than this is never read past: the session is dropped
  const DEFAULT_CONNECT_MS = 10000;
  const DEFAULT_CMD_MS = 60000;
  const ALLOWED = Object.freeze(['LOGIN', 'CAPABILITY', 'EXAMINE', 'UID SEARCH', 'UID FETCH', 'LOGOUT', 'NOOP']);

  class TxMailError extends Error {
    constructor(code) {
      super(String(code));
      this.name = 'TxMailError';
      this.code = String(code);
    }
    toJSON() { return { name: this.name, code: this.code }; }
  }
  const E = code => new TxMailError(code);

  /* ---------------------------------------------------------------- bytes */
  function utf8(s) { return new TextEncoder().encode(String(s)); }
  function latin1(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i += 8192) out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 8192)));
    return out;
  }
  function text(u8) { return typeof TextDecoder === 'function' ? new TextDecoder('utf-8').decode(u8) : latin1(u8); }
  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const toBytes = x => (x instanceof Uint8Array ? x : utf8(x));

  /* ---------------------------------------------------------------- budget + buffered wire */
  function budget(ms) {
    const end = Date.now() + ms;
    return { left: () => end - Date.now() };
  }
  async function race(p, ms, onTimeout) {
    let timer = null;
    const t = new Promise((_, reject) => { timer = setTimeout(() => reject(onTimeout()), Math.max(1, ms)); });
    try { return await Promise.race([p, t]); } finally { clearTimeout(timer); }
  }
  async function dial(connect, host, port, b, connectMs) {
    const ms = Math.min(connectMs, b.left());
    if (ms <= 0) throw E('imap_timeout');
    let sock;
    try { sock = await race(Promise.resolve().then(() => connect(host, port, { timeoutMs: ms })), ms, () => E('imap_timeout')); }
    catch (e) { if (e && e.name === 'TxMailError') throw e; throw E('imap_tls'); }
    if (!sock || typeof sock.read !== 'function' || typeof sock.write !== 'function') throw E('imap_tls');
    return sock;
  }
  // chunk list + one copy per taken line / literal: linear in the bytes received
  class Wire {
    constructor(sock, b, cmdMs) {
      this.s = sock; this.b = b; this.cmdMs = cmdMs;
      this.chunks = []; this.off = 0; this.len = 0; this.scanned = 0; this.closed = false; this.bytesIn = 0;
    }
    ms() {
      const left = this.b.left();
      if (left <= 0) { this.close(); throw E('imap_timeout'); }
      return Math.min(this.cmdMs, left);
    }
    async fill() {
      if (this.closed) throw E('imap_tls');
      const ms = this.ms();
      let c;
      try { c = await race(Promise.resolve().then(() => this.s.read()), ms, () => E('imap_timeout')); }
      catch (e) { this.close(); if (e && e.name === 'TxMailError') throw e; throw E('imap_tls'); }
      if (c === null || c === undefined) { this.close(); throw E('imap_tls'); }
      if (c.length) { this.chunks.push(c instanceof Uint8Array ? c : new Uint8Array(c)); this.len += c.length; this.bytesIn += c.length; }
    }
    take(n) {
      const out = new Uint8Array(n);
      let o = 0;
      while (o < n) {
        const c = this.chunks[0];
        const k = Math.min(n - o, c.length - this.off);
        out.set(c.subarray(this.off, this.off + k), o);
        o += k; this.off += k;
        if (this.off >= c.length) { this.chunks.shift(); this.off = 0; }
      }
      this.len -= n;
      return out;
    }
    findLF() {
      let pos = 0;
      for (let ci = 0; ci < this.chunks.length; ci++) {
        const c = this.chunks[ci];
        const start = ci === 0 ? this.off : 0;
        const size = c.length - start;
        if (pos + size > this.scanned) {
          for (let i = Math.max(start, start + this.scanned - pos); i < c.length; i++) if (c[i] === 10) return pos + (i - start);
        }
        pos += size;
      }
      this.scanned = pos;
      return -1;
    }
    async line(max) {
      for (;;) {
        const at = this.findLF();
        if (at >= 0) {
          this.scanned = 0;
          let u = this.take(at + 1);
          u = u.subarray(0, u.length - (u.length >= 2 && u[u.length - 2] === 13 ? 2 : 1));
          return text(u);
        }
        if (this.len > (max || MAX_LINE)) { this.close(); throw E('imap_parse'); }
        await this.fill();
      }
    }
    async bytes(n) {
      while (this.len < n) await this.fill();
      this.scanned = 0;
      return this.take(n);
    }
    // read past n bytes without keeping them (an oversized literal): chunk by chunk, no copy
    async skip(n) {
      let rest = n;
      while (rest > 0) {
        if (!this.len) await this.fill();
        const c = this.chunks[0];
        const k = Math.min(rest, c.length - this.off);
        this.off += k; this.len -= k; rest -= k;
        if (this.off >= c.length) { this.chunks.shift(); this.off = 0; }
      }
      this.scanned = 0;
    }
    async write(x) {
      if (this.closed) throw E('imap_tls');
      const ms = this.ms();
      try { await race(Promise.resolve().then(() => this.s.write(toBytes(x))), ms, () => E('imap_timeout')); }
      catch (e) { this.close(); if (e && e.name === 'TxMailError') throw e; throw E('imap_tls'); }
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      try { const r = this.s.close(); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) { /* already closed */ }
    }
  }

  /* ---------------------------------------------------------------- IMAP response lexer (literals split across reads) */
  function lex(segs) {
    const toks = [];
    for (const seg of segs) {
      if (seg instanceof Uint8Array) { toks.push({ t: 'lit', v: seg }); continue; }
      const s = seg;
      let i = 0;
      while (i < s.length) {
        const c = s[i];
        if (c === ' ') { i++; continue; }
        if (c === '(' || c === ')') { toks.push({ t: c }); i++; continue; }
        if (c === '"') {
          let j = i + 1, out = '';
          while (j < s.length && s[j] !== '"') { if (s[j] === '\\' && j + 1 < s.length) j++; out += s[j]; j++; }
          toks.push({ t: 'str', v: out });
          i = j + 1;
          continue;
        }
        let j = i, depth = 0;
        while (j < s.length) {
          const d = s[j];
          if (d === '[') depth++;
          else if (d === ']') depth--;
          else if (depth <= 0 && (d === ' ' || d === '(' || d === ')')) break;
          j++;
        }
        toks.push({ t: 'atom', v: s.slice(i, j) });
        i = j;
      }
    }
    return toks;
  }
  // atoms → string (NIL → null), quoted → string, literal → Uint8Array, (…) → array
  function tree(toks) {
    let i = 0;
    function val() {
      const t = toks[i++];
      if (t.t === '(') {
        const a = [];
        while (i < toks.length && toks[i].t !== ')') a.push(val());
        i++;
        return a;
      }
      if (t.t === 'atom') return t.v.toUpperCase() === 'NIL' ? null : t.v;
      return t.v;
    }
    const out = [];
    while (i < toks.length) { if (toks[i].t === ')') { i++; continue; } out.push(val()); }
    return out;
  }
  function parseStatus(s) {
    const m = /^(OK|NO|BAD|BYE|PREAUTH)\b ?(?:\[([^\]]*)\])?/i.exec(s);
    return m ? { status: m[1].toUpperCase(), code: m[2] ? m[2].trim() : null } : null;
  }
  const quotable = s => /^[\x20-\x7e]*$/.test(s);
  const quote = s => '"' + String(s).replace(/[\\"]/g, '\\$&') + '"';
  const astring = s => (quotable(s) ? quote(s) : utf8(s));        // 8-bit / CR / LF → a literal
  const num = v => (typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : null);

  // the allowlist: the verb of the first command string; UID FETCH items limited to read-only (peek) forms
  function checkCommand(parts) {
    const first = String(parts[0] === undefined ? '' : parts[0]);
    for (const p of parts) if (typeof p === 'string' && /[\r\n\0]/.test(p)) throw E('imap_command_forbidden');
    const words = first.trim().toUpperCase().split(/\s+/);
    const verb = words[0] === 'UID' ? 'UID ' + (words[1] || '') : words[0];
    if (!ALLOWED.includes(verb)) throw E('imap_command_forbidden');
    if (verb === 'UID FETCH') {
      const items = first.toUpperCase();
      if (/BODY\[/.test(items) || /RFC822(?!\.SIZE)/.test(items)) throw E('imap_command_forbidden');
    }
    return verb;
  }

  /* ================================================================ ImapClient (read-only) */
  class ImapClient {
    constructor(opts) {
      const o = opts || {};
      this.connect = o.connect; this.host = o.host; this.port = o.port; this.b = o.budget || budget(90000);
      this.connectMs = o.connectMs || DEFAULT_CONNECT_MS; this.cmdMs = o.cmdMs || DEFAULT_CMD_MS;
      this.maxLiteral = o.maxLiteral || MAX_LINE;
      this.onCommand = typeof o.onCommand === 'function' ? o.onCommand : null;   // test hook: receives the verb only
      this.w = null; this.caps = new Set(); this.seq = 0; this.selected = null; this.authed = false; this.oversized = false;
    }
    get bytesIn() { return this.w ? this.w.bytesIn : 0; }
    async open() {
      const sock = await dial(this.connect, this.host, this.port, this.b, this.connectMs);
      this.w = new Wire(sock, this.b, this.cmdMs);
      const g = await this.response();
      const head = g[0];
      const st = head.startsWith('* ') ? parseStatus(head.slice(2)) : null;
      if (!st || (st.status !== 'OK' && st.status !== 'PREAUTH')) { this.close(); throw E('imap_tls'); }
      if (st.status === 'PREAUTH') this.authed = true;
      if (st.code && /^CAPABILITY /i.test(st.code)) this.setCaps(st.code.slice(11));
      else await this.capability();
      return this;
    }
    setCaps(s) { this.caps = new Set(String(s).trim().split(/\s+/).map(x => x.toUpperCase())); }
    async capability() {
      const r = await this.command(['CAPABILITY']);
      this.ok(r);
      const u = r.untagged.find(x => x.type === 'CAPABILITY');
      if (u) this.setCaps(u.text);
      return this.caps;
    }
    // one response: a line plus every {n} literal it announces (the literal may arrive split over many reads)
    async response() {
      const segs = [];
      for (;;) {
        const l = await this.w.line(MAX_LINE);
        const m = /\{(\d{1,10})\+?\}$/.exec(l);
        if (!m) { segs.push(l); return segs; }
        const n = Number(m[1]);
        segs.push(l.slice(0, m.index));
        if (n > this.maxLiteral) {
          if (n > HARD_LITERAL) { this.close(); throw E('imap_literal'); }
          // dropped: the command finishes normally, then throws imap_literal (command())
          await this.w.skip(n);
          this.oversized = true;
          segs.push(new Uint8Array(0));
          continue;
        }
        segs.push(await this.w.bytes(n));
      }
    }
    untagged(segs) {
      const head = segs[0].slice(2);
      let m = /^(\d+) (EXISTS|RECENT|FETCH)\b ?/i.exec(head);
      if (m) {
        const type = m[2].toUpperCase();
        const u = { type, n: Number(m[1]) };
        if (type === 'FETCH') {
          const t = tree(lex([head.slice(m[0].length)].concat(segs.slice(1))));
          const list = Array.isArray(t[0]) ? t[0] : [];
          const items = {};
          for (let i = 0; i + 1 < list.length; i += 2) if (typeof list[i] === 'string') items[list[i].toUpperCase()] = list[i + 1];
          u.items = items;
        }
        return u;
      }
      const st = parseStatus(head);
      if (st) return { type: 'STATUS', status: st.status, code: st.code };
      m = /^([A-Z]+)\b ?/i.exec(head);
      const type = m ? m[1].toUpperCase() : 'UNKNOWN';
      const rest = m ? head.slice(m[0].length) : head;
      return { type, text: rest };
    }
    // parts: strings and Uint8Array literals; LITERAL+ when advertised, else a synchronizing literal (wait for "+")
    async command(parts) {
      const verb = checkCommand(parts);
      if (this.onCommand) this.onCommand(verb);
      if (!this.w || this.w.closed) throw E('imap_tls');
      const tag = 'T' + String(++this.seq).padStart(3, '0');
      const untagged = [];
      this.oversized = false;
      let line = tag + ' ';
      for (const p of parts) {
        if (typeof p === 'string') { line += p; continue; }
        if (this.caps.has('LITERAL+')) { await this.w.write(concat([utf8(line + '{' + p.length + '+}\r\n'), p])); line = ''; continue; }
        await this.w.write(line + '{' + p.length + '}\r\n');
        line = '';
        for (;;) {
          const r = await this.response();
          if (r[0].startsWith('+')) break;
          if (r[0].startsWith('* ')) { untagged.push(this.untagged(r)); continue; }
          if (r[0].startsWith(tag + ' ')) return Object.assign(parseStatus(r[0].slice(tag.length + 1)) || { status: 'BAD', code: null }, { untagged });
        }
        await this.w.write(p);
      }
      await this.w.write(line + '\r\n');
      for (;;) {
        const r = await this.response();
        const head = r[0];
        if (head.startsWith('* ')) { untagged.push(this.untagged(r)); continue; }
        if (head.startsWith('+')) { await this.w.write('*\r\n'); continue; }   // an unexpected continuation is cancelled
        if (head.startsWith(tag + ' ')) {
          const st = parseStatus(head.slice(tag.length + 1));
          if (!st) { this.close(); throw E('imap_parse'); }
          if (this.oversized) { this.oversized = false; throw E('imap_literal'); }
          return Object.assign(st, { untagged });
        }
      }
    }
    ok(r, isLogin) {
      if (r.status === 'OK') return r;
      if (isLogin) throw E('imap_login');
      throw E(r.status === 'BYE' ? 'imap_tls' : 'imap_no');
    }
    async login(user, password) {
      if (this.authed) return;
      if (this.caps.has('LOGINDISABLED')) throw E('imap_login');
      const r = await this.command(['LOGIN ', astring(user), ' ', astring(password)]);
      this.ok(r, true);
      this.authed = true;
      if (r.code && /^CAPABILITY /i.test(r.code)) this.setCaps(r.code.slice(11));
    }
    // read-only open of a mailbox → {uidvalidity, uidnext|null, exists}
    async examine(box) {
      const r = this.ok(await this.command(['EXAMINE ', astring(box)]));
      const out = { uidvalidity: null, uidnext: null, exists: 0 };
      for (const u of r.untagged) {
        if (u.type === 'EXISTS') out.exists = u.n;
        if (u.type === 'STATUS' && u.code) {
          const m = /^(UIDVALIDITY|UIDNEXT) (\d{1,10})$/i.exec(u.code);
          if (m) out[m[1].toLowerCase()] = Number(m[2]);
        }
      }
      if (!out.uidvalidity) throw E('imap_parse');
      this.selected = box;
      return out;
    }
    async uidSearch(criteria) {
      const r = this.ok(await this.command(['UID SEARCH ' + criteria]));
      const set = new Set();
      for (const u of r.untagged) if (u.type === 'SEARCH') for (const x of String(u.text || '').split(/\s+/)) { const n = num(x); if (n) set.add(n); }
      return Array.from(set).sort((a, b) => a - b);
    }
    // → Map uid → items (merged; unsolicited FETCH without a requested UID is ignored). maxLiteral (bytes) caps every
    // literal of THIS command before it is read; the client cap is restored afterwards.
    async uidFetch(uids, items, maxLiteral) {
      const want = new Set(uids);
      const keep = this.maxLiteral;
      if (maxLiteral) this.maxLiteral = maxLiteral;
      let r;
      try { r = this.ok(await this.command(['UID FETCH ' + uids.join(',') + ' ' + items])); }
      finally { this.maxLiteral = keep; }
      const out = new Map();
      for (const u of r.untagged) {
        if (u.type !== 'FETCH' || !u.items) continue;
        const uid = num(u.items.UID);
        if (!uid || !want.has(uid)) continue;
        out.set(uid, Object.assign(out.get(uid) || {}, u.items));
      }
      return out;
    }
    async logout() {
      if (!this.w || this.w.closed) return;
      try { await this.command(['LOGOUT']); } catch (e) { /* best effort */ }
      this.close();
    }
    close() { if (this.w) this.w.close(); }
  }
  // the bytes of BODY[<section>] in a FETCH item map (exact: BODY[2] never BODY[2.1]; a partial echo BODY[2]<0> counts)
  function sectionBytes(items, sec) {
    if (!items) return null;
    for (const k of Object.keys(items)) {
      if (!(k === 'BODY[' + sec + ']' || k.startsWith('BODY[' + sec + ']<'))) continue;
      const v = items[k];
      if (v instanceof Uint8Array) return v;
      if (typeof v === 'string') return utf8(v);
      return null;
    }
    return null;
  }
  // a FETCH item key whose section starts with HEADER.FIELDS (servers echo the field list in their own case)
  function headerFieldsBytes(items) {
    if (!items) return null;
    for (const k of Object.keys(items)) {
      if (!/^BODY\[HEADER\.FIELDS/i.test(k)) continue;
      const v = items[k];
      if (v instanceof Uint8Array) return v;
      if (typeof v === 'string') return utf8(v);
    }
    return null;
  }

  const API = { IMAP_READ_VERSION, IMAP_ALLOWED: ALLOWED, TxMailError, ImapClient, imapBudget: budget, checkImapCommand: checkCommand,
    sectionBytes, headerFieldsBytes };
  (typeof module === 'object' && module.exports) ? (module.exports = API) : (globalThis.MarsaTxMail = Object.assign(globalThis.MarsaTxMail || {}, API));
})();
