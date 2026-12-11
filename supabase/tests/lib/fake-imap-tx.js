/*
  Marsa — loopback fake IMAP server for the «إيميل المعاملات» intake tests (tx-mail-intake-edge-tests.js). LOCAL TESTS ONLY.
  Plain TCP on 127.0.0.1 (the client's connect() is injected, so TLS is irrelevant to the protocol logic), driven by an
  in-memory INBOX. No real mailbox, no credential, no network beyond the loopback interface.
  MIME → BODYSTRUCTURE / part sections adapted by copy from fake-mail-server.js (that file is not edited).

  createFakeImapTx({user, password, uidvalidity}) → server
    server.start() → port;  server.stop()
    server.add(raw, {internaldate}) → uid;  server.changeUidValidity();  server.expunge(uid)
    server.log         [{conn, verb, line}]  every command received (a LOGIN line is recorded as 'LOGIN ***')
    server.sections    [{uid, section, bytes}] every BODY.PEEK / BODY section served
    server.faults      {authFail, slow:{verb, ms}, noUidnext, sizeLie: uid (BODYSTRUCTURE under-reports every part size),
                       fetchNo: uid (UID FETCH of it → NO [SERVERBUG]), sinceNo (UID SEARCH … SINCE → NO)}
    server.reset()     clears faults and logs (the mailbox stays)
  createNodeConnect() → connect(host, port, {timeoutMs}) (net.connect to 127.0.0.1:port) + .stats {connects, hosts}
*/
'use strict';
const net = require('net');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = n => String(n).padStart(2, '0');
function internalDate(d) {
  const x = d instanceof Date ? d : new Date(d);
  return p2(x.getUTCDate()) + '-' + MONTHS[x.getUTCMonth()] + '-' + x.getUTCFullYear() + ' ' + p2(x.getUTCHours()) + ':' + p2(x.getUTCMinutes()) + ':' + p2(x.getUTCSeconds()) + ' +0000';
}
function parseImapDate(s) {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(String(s));
  return m ? Date.UTC(+m[3], MONTHS.findIndex(x => x.toLowerCase() === m[2].toLowerCase()), +m[1]) : NaN;
}
const iq = s => '"' + String(s).replace(/[\\"]/g, '\\$&') + '"';

/* ------------------------------------------------------------------ minimal MIME → BODYSTRUCTURE */
function splitHB(buf) {
  const s = buf.toString('latin1');
  let i = s.indexOf('\r\n\r\n'), k = 4;
  if (i < 0) { i = s.indexOf('\n\n'); k = 2; }
  if (i < 0) return { head: s, body: Buffer.alloc(0), headBuf: buf };
  return { head: s.slice(0, i + 2), body: buf.subarray(i + k), headBuf: buf.subarray(0, i + k) };
}
function headerMap(head) {
  const out = {};
  const unf = head.replace(/\r?\n[ \t]+/g, ' ');
  for (const l of unf.split(/\r?\n/)) {
    const m = /^([^:\s]+):\s*(.*)$/.exec(l);
    if (m && !(m[1].toLowerCase() in out)) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}
function ctParse(v, dflt) {
  const parts = String(v || dflt).split(';');
  const params = {};
  for (const p of parts.slice(1)) {
    const m = /^\s*([^=\s]+)\s*=\s*("([^"]*)"|[^;\s]*)/.exec(p);
    if (m) params[m[1].toLowerCase()] = m[3] !== undefined ? m[3] : m[2];
  }
  return { value: parts[0].trim().toLowerCase(), params };
}
function plistStr(o) {
  const k = Object.keys(o);
  return k.length ? '(' + k.map(x => iq(x.toUpperCase()) + ' ' + iq(o[x])).join(' ') + ')' : 'NIL';
}
function splitKids(body, boundary) {
  const b = '--' + boundary;
  const segs = body.toString('latin1').split(new RegExp('\\r?\\n?' + b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:--)?[ \\t]*\\r?\\n?'));
  return segs.slice(1, -1).filter(x => x.length).map(x => Buffer.from(x, 'latin1'));
}
function bodystructure(buf, depth) {
  const { head, body } = splitHB(buf);
  const h = headerMap(head);
  const ct = ctParse(h['content-type'], 'text/plain; charset=us-ascii');
  const [type, sub] = ct.value.split('/');
  if (type === 'multipart' && ct.params.boundary && (depth || 0) < 12) {
    const kids = splitKids(body, ct.params.boundary).map(p => bodystructure(p, (depth || 0) + 1)).join('');
    return '(' + kids + ' ' + iq(sub.toUpperCase()) + ' ' + plistStr(ct.params) + ' NIL NIL NIL)';
  }
  const enc = (h['content-transfer-encoding'] || '7bit').trim().toUpperCase();
  const cd = h['content-disposition'] ? ctParse(h['content-disposition'], '') : null;
  const disp = cd ? '(' + iq(cd.value.toUpperCase()) + ' ' + plistStr(cd.params) + ')' : 'NIL';
  const cid = h['content-id'] ? iq(h['content-id'].trim()) : 'NIL';
  const size = body.length;
  const base = iq((type || 'text').toUpperCase()) + ' ' + iq((sub || 'plain').toUpperCase()) + ' ' + plistStr(ct.params) + ' ' + cid + ' NIL ' + iq(enc) + ' ' + size;
  if (type === 'text') return '(' + base + ' ' + (body.toString('latin1').split('\n').length) + ' NIL ' + disp + ' NIL NIL)';
  if (type === 'message' && sub === 'rfc822') return '(' + base + ' NIL ' + bodystructure(body, (depth || 0) + 1) + ' 0 NIL ' + disp + ' NIL NIL)';
  return '(' + base + ' NIL ' + disp + ' NIL NIL)';
}
function mimeKids(buf) {
  const { head, body } = splitHB(buf);
  const ct = ctParse(headerMap(head)['content-type'], 'text/plain');
  if (!ct.value.startsWith('multipart/') || !ct.params.boundary) return null;
  return splitKids(body, ct.params.boundary);
}
// BODY[<n>(.<n>)*] (RFC 3501 § 6.4.5): a part's (still transfer-encoded) body, entering message/rfc822 parts
function partSection(raw, spec) {
  const toks = spec.split('.');
  let cur = raw;
  for (let i = 0; i < toks.length; i++) {
    const kids = mimeKids(cur);
    const part = kids ? kids[Number(toks[i]) - 1] : (Number(toks[i]) === 1 ? cur : null);
    if (!part) return Buffer.alloc(0);
    const ph = splitHB(part);
    if (i === toks.length - 1) return kids ? ph.body : splitHB(cur).body;
    cur = ctParse(headerMap(ph.head)['content-type'], 'text/plain').value === 'message/rfc822' ? ph.body : part;
  }
  return Buffer.alloc(0);
}
function headerFields(raw, names) {
  const { head } = splitHB(raw);
  const lines = head.split('\r\n');
  const want = new Set(names.map(n => n.toLowerCase()));
  const out = [];
  let keep = false;
  for (const l of lines) {
    if (/^[ \t]/.test(l)) { if (keep) out.push(l); continue; }
    const m = /^([^:\s]+):/.exec(l);
    keep = !!(m && want.has(m[1].toLowerCase()));
    if (keep) out.push(l);
  }
  return Buffer.from(out.join('\r\n') + (out.length ? '\r\n' : '') + '\r\n', 'latin1');
}

/* ------------------------------------------------------------------ command lexer */
function lexCmd(segs) {
  const toks = [];
  for (const seg of segs) {
    if (Buffer.isBuffer(seg)) { toks.push(seg); continue; }
    const s = seg;
    let i = 0;
    const stack = [toks];
    while (i < s.length) {
      const c = s[i];
      const top = stack[stack.length - 1];
      if (c === ' ') { i++; continue; }
      if (c === '(') { const a = []; top.push(a); stack.push(a); i++; continue; }
      if (c === ')') { stack.pop(); i++; continue; }
      if (c === '"') {
        let j = i + 1, out = '';
        while (j < s.length && s[j] !== '"') { if (s[j] === '\\') j++; out += s[j]; j++; }
        top.push(out); i = j + 1; continue;
      }
      let j = i, depth = 0;
      while (j < s.length) { const d = s[j]; if (d === '[') depth++; else if (d === ']') depth--; else if (depth <= 0 && (d === ' ' || d === '(' || d === ')')) break; j++; }
      top.push(s.slice(i, j)); i = j;
    }
  }
  return toks;
}
function uidSet(spec, msgs) {
  const max = msgs.length ? msgs[msgs.length - 1].uid : 0;
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const [a, b] = part.split(':');
    const va = a === '*' ? max : Number(a);
    const vb = b === undefined ? va : (b === '*' ? max : Number(b));
    const lo = Math.min(va, vb), hi = Math.max(va, vb);
    for (const m of msgs) if (m.uid >= lo && m.uid <= hi) out.add(m.uid);
  }
  return out;
}

/* ------------------------------------------------------------------ server */
function createFakeImapTx(opts) {
  const o = opts || {};
  const user = String(o.user || 'tx-intake@example.test').toLowerCase();
  const password = o.password === undefined ? 'pw' : o.password;
  const box = { uidvalidity: o.uidvalidity || 1700000001, uidnext: 1, messages: [] };
  const faults = {};
  const log = [];
  const sections = [];
  const sockets = new Set();
  let srv = null, connSeq = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const CAPS = ['IMAP4rev1', 'LITERAL+', 'IDLE', 'UIDPLUS'];

  function add(raw, x) {
    const m = { uid: box.uidnext++, raw: Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw).replace(/\r?\n/g, '\r\n'), 'utf8'),
      internaldate: internalDate((x && x.date) || '2026-12-10T08:00:00Z') };
    box.messages.push(m);
    return m.uid;
  }
  function changeUidValidity() {
    box.uidvalidity += 7;
    box.uidnext = 1;
    for (const m of box.messages) m.uid = box.uidnext++;
    box.uidnext += 3;
    return box.uidvalidity;
  }
  function expunge(uid) { box.messages = box.messages.filter(m => m.uid !== uid); }

  function onConn(sock) {
    sockets.add(sock);
    sock.setNoDelay(true);
    const conn = ++connSeq;
    let buf = Buffer.alloc(0), segs = [], need = 0, authed = false, selected = false;
    let queue = Promise.resolve();
    const out = d => { if (!sock.destroyed) sock.write(Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8')); };
    out('* OK [CAPABILITY ' + CAPS.join(' ') + '] fake tx IMAP ready\r\n');
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (need > 0) {
          if (buf.length < need) return;
          segs.push(buf.subarray(0, need)); buf = buf.subarray(need); need = 0; continue;
        }
        const i = buf.indexOf('\r\n');
        if (i < 0) return;
        const line = buf.subarray(0, i).toString('utf8');
        buf = buf.subarray(i + 2);
        const m = /\{(\d+)(\+?)\}$/.exec(line);
        if (m) {
          segs.push(line.slice(0, m.index));
          need = Number(m[1]);
          if (!m[2]) out('+ Ready\r\n');
          if (need === 0) segs.push(Buffer.alloc(0));
          continue;
        }
        segs.push(line);
        const cmd = segs;
        segs = [];
        queue = queue.then(() => handle(cmd)).catch(() => out('* BAD internal\r\n'));
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));

    async function handle(cmd) {
      const toks = lexCmd(cmd);
      const tag = String(toks[0] || '*');
      let verb = String(toks[1] || '').toUpperCase();
      let args = toks.slice(2);
      if (verb === 'UID') { verb = 'UID ' + String(args[0] || '').toUpperCase(); args = args.slice(1); }
      const line = verb === 'LOGIN' ? 'LOGIN ***' : cmd.map(x => (Buffer.isBuffer(x) ? '{' + x.length + '}' : x)).join('');
      log.push({ conn, verb, line });
      if (faults.slow && (faults.slow.verb === verb || faults.slow.verb === '*')) await sleep(faults.slow.ms);
      if (sock.destroyed) return;
      const str = x => (Buffer.isBuffer(x) ? x.toString('utf8') : String(x));
      const done = t => out(tag + ' ' + t + '\r\n');
      switch (verb) {
        case 'CAPABILITY': out('* CAPABILITY ' + CAPS.join(' ') + '\r\n'); return done('OK done');
        case 'NOOP': return done('OK done');
        case 'LOGOUT': out('* BYE bye\r\n'); out(tag + ' OK bye\r\n'); sock.end(); return;
        case 'LOGIN':
          if (!faults.authFail && str(args[0]).toLowerCase() === user && str(args[1]) === password) { authed = true; return done('OK Logged in'); }
          return done('NO [AUTHENTICATIONFAILED] Authentication failed.');
        default: break;
      }
      if (!authed) return done('BAD not authenticated');
      if (verb === 'EXAMINE') {
        if (str(args[0]).toUpperCase() !== 'INBOX') return done('NO [NONEXISTENT] no such mailbox');
        selected = true;
        out('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n* ' + box.messages.length + ' EXISTS\r\n* 0 RECENT\r\n');
        out('* OK [UIDVALIDITY ' + box.uidvalidity + '] UIDs valid\r\n');
        if (!faults.noUidnext) out('* OK [UIDNEXT ' + box.uidnext + '] next\r\n');
        return done('OK [READ-ONLY] Examine completed');
      }
      if (!selected) return done('BAD no mailbox selected');
      if (verb === 'UID SEARCH') return search(args, done);
      if (verb === 'UID FETCH') return fetch(args, done);
      return done('BAD command not supported by this fake');
    }
    function search(args, done) {
      if (faults.sinceNo && args.some(a => String(a).toUpperCase() === 'SINCE')) return done('NO [UNAVAILABLE] search failed');
      let set = new Set(box.messages.map(m => m.uid));
      const str = x => (Buffer.isBuffer(x) ? x.toString('utf8') : String(x));
      for (let i = 0; i < args.length; i++) {
        const a = String(args[i]).toUpperCase();
        if (a === 'ALL') continue;
        if (a === 'UID') { const s = uidSet(str(args[++i]), box.messages); set = new Set([...set].filter(u => s.has(u))); continue; }
        if (a === 'HEADER') {
          const name = str(args[++i]).toLowerCase(), val = str(args[++i]).toLowerCase();
          set = new Set([...set].filter(u => { const m = box.messages.find(x => x.uid === u); const h = headerMap(splitHB(m.raw).head); return h[name] !== undefined && h[name].toLowerCase().includes(val); }));
          continue;
        }
        if (a === 'SINCE') {
          const d = parseImapDate(str(args[++i]));
          set = new Set([...set].filter(u => { const m = box.messages.find(x => x.uid === u); return parseImapDate(m.internaldate) >= d; }));
          continue;
        }
        return done('BAD unsupported search key');
      }
      out('* SEARCH' + [...set].sort((x, y) => x - y).map(u => ' ' + u).join('') + '\r\n');
      return done('OK Search completed');
    }
    function fetch(args, done) {
      const set = uidSet(String(args[0]), box.messages);
      if (faults.fetchNo && set.has(faults.fetchNo)) return done('NO [SERVERBUG] cannot read this message');
      const items = Array.isArray(args[1]) ? args[1].map(String) : [String(args[1])];
      box.messages.forEach((m, idx) => {
        if (!set.has(m.uid)) return;
        const parts = [Buffer.from('* ' + (idx + 1) + ' FETCH (UID ' + m.uid)];
        for (const it of items) {
          const u = it.toUpperCase();
          if (u === 'UID') continue;
          if (u === 'INTERNALDATE') parts.push(Buffer.from(' INTERNALDATE ' + iq(m.internaldate)));
          else if (u === 'RFC822.SIZE') parts.push(Buffer.from(' RFC822.SIZE ' + m.raw.length));
          else if (u === 'BODYSTRUCTURE') {
            let bs = bodystructure(m.raw);
            // faults.sizeLie = uid: every part size of that message claimed as 1000 bytes (a server that under-reports)
            if (faults.sizeLie === m.uid) bs = bs.replace(/("(?:BASE64|7BIT|8BIT|QUOTED-PRINTABLE|BINARY)") \d+/g, '$1 1000');
            parts.push(Buffer.from(' BODYSTRUCTURE ' + bs));
          }
          else {
            const b = /^BODY(\.PEEK)?\[([^\]]*)\]$/i.exec(it);
            if (!b) continue;
            const sec = b[2].toUpperCase();
            let data;
            if (sec === '') data = m.raw;
            else if (sec.startsWith('HEADER.FIELDS')) data = headerFields(m.raw, (/\(([^)]*)\)/.exec(b[2]) || ['', ''])[1].trim().split(/\s+/));
            else if (/^[0-9]+(\.[0-9]+)*$/.test(sec)) data = partSection(m.raw, sec);
            else data = Buffer.alloc(0);
            sections.push({ uid: m.uid, section: b[2], bytes: data.length, peek: !!b[1] });
            parts.push(Buffer.from(' BODY[' + b[2] + '] {' + data.length + '}\r\n'), Buffer.from(data));
          }
        }
        parts.push(Buffer.from(')\r\n'));
        out(Buffer.concat(parts));
      });
      return done('OK Fetch completed');
    }
  }

  return {
    get port() { return srv ? srv.address().port : null; },
    box, log, sections, faults, add, changeUidValidity, expunge,
    start() {
      return new Promise((resolve, reject) => {
        srv = net.createServer(onConn);
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => resolve(srv.address().port));
      });
    },
    stop() {
      for (const s of sockets) s.destroy();
      return new Promise(r => (srv ? srv.close(() => r()) : r()));
    },
    reset() { for (const k of Object.keys(faults)) delete faults[k]; log.length = 0; sections.length = 0; }
  };
}

/* ------------------------------------------------------------------ connect() over net (loopback only) */
function createNodeConnect(port) {
  const stats = { connects: 0, hosts: [] };
  function connect(host, p, opts) {
    stats.hosts.push(host + ':' + p);
    const timeoutMs = (opts && opts.timeoutMs) || 10000;
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: '127.0.0.1', port: typeof port === 'function' ? port() : port });
      s.setNoDelay(true);
      const q = [], waiters = [];
      let ended = false;
      const flush = () => { while (waiters.length) waiters.shift()(null); };
      const t = setTimeout(() => { s.destroy(); reject(new Error('connect timeout')); }, timeoutMs);
      s.on('data', d => { const u = new Uint8Array(d.length); u.set(d); if (waiters.length) waiters.shift()(u); else q.push(u); });
      s.on('end', () => { ended = true; flush(); });
      s.on('close', () => { ended = true; flush(); });
      s.on('error', e => { ended = true; flush(); clearTimeout(t); reject(e); });
      s.once('connect', () => {
        clearTimeout(t);
        stats.connects++;
        resolve({
          read: () => (q.length ? Promise.resolve(q.shift()) : (ended ? Promise.resolve(null) : new Promise(r => waiters.push(r)))),
          write: b => new Promise((res, rej) => { if (s.destroyed) { rej(new Error('closed')); return; } s.write(Buffer.from(b), e => (e ? rej(e) : res())); }),
          close: () => { ended = true; s.destroy(); flush(); }
        });
      });
    });
  }
  connect.stats = stats;
  return connect;
}

module.exports = { createFakeImapTx, createNodeConnect, bodystructure, internalDate };
