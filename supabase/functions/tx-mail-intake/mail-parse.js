/*
  Marsa — «إيميل المعاملات» mail parsing helpers (tx-mail-intake). Adapted by copy from inbox-sync/email-mime.js and
  email-live.js (RFC 2047 words, header blocks, RFC 2231 parameters, base64 / quoted-printable, Authentication-Results,
  dates), plus a BODYSTRUCTURE walker that also enters forwarded message/rfc822 parts.
  Plain classic script (no import / export, no require), ES2020, no network, no env. TextDecoder is looked up at CALL time.

  API (globalThis.MarsaTxMail in Deno, module.exports in node):
    parseHeaderBlock(bytes|string) → [{name, raw}] in order (folded lines unfolded; raw = binary string)
    headerInfo(fields, {authservId}) → {from, from_domain, subject, date, message_id_hdr, dmarc}
    walkStructure(bs, {maxDepth=3, maxLeaves=50}) → {leaves:[{part_no, mime, type, subtype, enc, size, id, disposition,
                                                       name, msg_depth, depth_exceeded}], truncated}
    decodeTransfer(bytes, enc) → Uint8Array (base64 / quoted-printable / identity)
    decode2047(s), decodeHeaderValue(raw), parseDate(s), parseFromAddress(raw), parseAuthResults(fields, id, fromDomain)
*/
(function () {
  'use strict';

  const MAIL_PARSE_VERSION = 'tx-mail-parse-1.1.0';
  const MAX_HEADERS = 200;

  /* ---------------------------------------------------------------- bytes <-> binary strings */
  function bytesToBin(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i += 8192) out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 8192)));
    return out;
  }
  function binToBytes(s) {
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
    return u8;
  }
  function utf8Decode(u8, fatal) {
    if (typeof TextDecoder === 'function') {
      try { return new TextDecoder('utf-8', { fatal: !!fatal }).decode(u8); } catch (e) { return fatal ? null : bytesToBin(u8); }
    }
    return bytesToBin(u8);
  }
  function decodeGuess(u8) {
    let hi = false;
    for (let i = 0; i < u8.length; i++) if (u8[i] >= 0x80) { hi = true; break; }
    if (!hi) return bytesToBin(u8);
    const t = utf8Decode(u8, true);
    return t === null ? decodeLabel(u8, 'windows-1252') : t;
  }
  function decodeLabel(u8, label) {
    if (typeof TextDecoder === 'function' && label) {
      try { return new TextDecoder(label).decode(u8); } catch (e) { /* unknown label → utf-8 */ }
    }
    return utf8Decode(u8, false);
  }
  function normCharset(cs) {
    const s = String(cs || '').trim().replace(/^["']|["']$/g, '').replace(/\*.*$/, '').toLowerCase();
    return s === 'utf8' ? 'utf-8' : s;
  }
  function decodeCharset(bin, charset) {
    const u8 = typeof bin === 'string' ? binToBytes(bin) : bin;
    const label = normCharset(charset);
    if (!label || label === 'us-ascii' || label === 'ascii') return decodeGuess(u8);
    if (label === 'utf-8') return utf8Decode(u8, false);
    return decodeLabel(u8, label);
  }

  /* ---------------------------------------------------------------- base64 / quoted-printable → bytes */
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_REV = (() => { const t = new Int16Array(256).fill(-1); for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i; return t; })();
  // lenient: skips anything outside the alphabet, stops at '=' (the reference decoder; the fast path below gives the same
  // bytes)
  function base64DecodeSlow(u8) {
    const out = new Uint8Array(Math.floor(u8.length * 3 / 4) + 3);
    let acc = 0, bits = 0, o = 0;
    for (let i = 0; i < u8.length; i++) {
      const c = u8[i];
      if (c === 61) break;
      const v = B64_REV[c];
      if (v < 0) continue;
      acc = ((acc << 6) | v) & 0xffffff; bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
    }
    return out.slice(0, o);
  }
  // the same lenient decoding, about twice as fast: at each group boundary (no sextet pending) four characters are decoded
  // with two lookups in a pair table (two characters → 12 bits); anything else (a line break, junk, '=', a group split by
  // a line break) goes through the reference per-character step. Pure JS (the same speed in Deno and node; Deno's
  // Uint8Array.fromBase64 / a native atob are not relied on)
  let PAIR = null;
  function pairTable() {
    if (PAIR) return PAIR;
    const t = new Uint16Array(65536).fill(0xffff);
    for (let x = 0; x < 64; x++) for (let y = 0; y < 64; y++) t[(B64.charCodeAt(x) << 8) | B64.charCodeAt(y)] = (x << 6) | y;
    PAIR = t;
    return t;
  }
  function base64DecodeBytes(u8) {
    const T = pairTable();
    const n = u8.length;
    const out = new Uint8Array(Math.floor(n * 3 / 4) + 3);
    let o = 0, acc = 0, bits = 0, i = 0;
    while (i < n) {
      if (bits === 0 && i + 3 < n) {
        const a = T[(u8[i] << 8) | u8[i + 1]], b = T[(u8[i + 2] << 8) | u8[i + 3]];
        if ((a | b) < 4096) {
          const v = (a << 12) | b;
          out[o++] = v >>> 16; out[o++] = (v >>> 8) & 255; out[o++] = v & 255;
          i += 4;
          continue;
        }
      }
      const c = u8[i++];
      if (c === 61) break;
      const v = B64_REV[c];
      if (v < 0) continue;
      acc = ((acc << 6) | v) & 0xffffff; bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
    }
    return out.slice(0, o);
  }
  const hexv = c => (c >= 48 && c <= 57 ? c - 48 : (c >= 65 && c <= 70 ? c - 55 : (c >= 97 && c <= 102 ? c - 87 : -1)));
  function qpDecodeBytes(u8) {
    const out = new Uint8Array(u8.length);
    let o = 0;
    for (let i = 0; i < u8.length; i++) {
      const c = u8[i];
      if (c !== 61) { out[o++] = c; continue; }
      // a soft line break: '=' then optional transport padding (spaces / tabs, RFC 2045 6.7) then CRLF or LF
      let j = i + 1;
      while (j < u8.length && (u8[j] === 32 || u8[j] === 9)) j++;
      if (u8[j] === 13 && u8[j + 1] === 10) { i = j + 1; continue; }
      if (u8[j] === 10) { i = j; continue; }
      const h = hexv(u8[i + 1]), l = hexv(u8[i + 2]);
      if (h >= 0 && l >= 0) { out[o++] = (h << 4) | l; i += 2; continue; }
      out[o++] = c;
    }
    return out.slice(0, o);
  }
  function decodeTransfer(bytes, enc) {
    const u8 = typeof bytes === 'string' ? binToBytes(bytes) : bytes;
    const e = String(enc || '').trim().toLowerCase();
    if (e === 'base64') return base64DecodeBytes(u8);
    if (e === 'quoted-printable') return qpDecodeBytes(u8);
    return u8;
  }

  /* ---------------------------------------------------------------- text helpers */
  const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
  function cleanLine(s, max) {
    let t = String(s === null || s === undefined ? '' : s).replace(/[\t\r\n]+/g, ' ')
      .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '').replace(LONE_SURROGATE_RE, '').trim();
    const n = Number(max) || 1000;
    if (t.length > n) t = Array.from(t).slice(0, n).join('').trim();
    return t;
  }

  /* ---------------------------------------------------------------- headers */
  const EW_RE = /=\?([^?\s]+)\?([BbQq])\?([^?]*)\?=/g;
  function decode2047(s) {
    if (String(s).indexOf('=?') < 0) return String(s);
    let out = '', last = 0, pend = null, m;
    const flush = () => { if (pend) { out += decodeCharset(pend.bytes, pend.cs); pend = null; } };
    EW_RE.lastIndex = 0;
    while ((m = EW_RE.exec(s)) !== null) {
      const gap = s.slice(last, m.index);
      if (!(pend && /^[ \t\r\n]*$/.test(gap))) { flush(); out += gap; }
      const cs = normCharset(m[1]);
      const bytes = /b/i.test(m[2]) ? bytesToBin(base64DecodeBytes(binToBytes(m[3])))
        : m[3].replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (x, h) => String.fromCharCode(parseInt(h, 16)));
      if (pend && pend.cs === cs) pend.bytes += bytes;
      else { flush(); pend = { cs, bytes }; }
      last = EW_RE.lastIndex;
    }
    flush();
    return out + s.slice(last);
  }
  // raw (binary) header value → structured text (NO RFC 2047: addresses / Message-ID / A-R are parsed from this form)
  function rawHeaderText(raw) {
    let s = String(raw === null || raw === undefined ? '' : raw);
    if (/[\x80-\xff]/.test(s)) s = decodeGuess(binToBytes(s));
    return cleanLine(s, 2000);
  }
  // raw (binary) header value → display text: raw 8-bit = UTF-8 else windows-1252, then RFC 2047
  function decodeHeaderValue(raw, max) {
    let s = String(raw === null || raw === undefined ? '' : raw);
    if (/[\x80-\xff]/.test(s)) s = decodeGuess(binToBytes(s));
    return cleanLine(decode2047(s), max || 1000);
  }
  function parseHeaderBlock(head) {
    const s = head instanceof Uint8Array ? bytesToBin(head) : String(head || '');
    const fields = [];
    for (const line of s.split(/\r?\n/)) {
      if (/^[ \t]/.test(line)) { if (fields.length) fields[fields.length - 1].raw += line; continue; }
      const i = line.indexOf(':');
      if (i <= 0) continue;
      const name = line.slice(0, i).trim();
      if (!/^[\x21-\x39\x3b-\x7e]+$/.test(name)) continue;
      if (fields.length >= MAX_HEADERS) break;
      fields.push({ name, raw: line.slice(i + 1) });
    }
    for (const f of fields) f.raw = f.raw.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
    return fields;
  }
  const allRaw = (fields, name) => fields.filter(f => f.name.toLowerCase() === name).map(f => f.raw);

  function stripComments(s) {
    let out = '', depth = 0, q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { out += c; if (c === '\\' && i + 1 < s.length) out += s[++i]; else if (c === '"') q = false; continue; }
      if (c === '"' && depth === 0) { q = true; out += c; continue; }
      if (c === '(') { depth++; continue; }
      if (c === ')' && depth > 0) { depth--; continue; }
      if (c === '\\' && depth > 0) { i++; continue; }
      if (depth === 0) out += c;
    }
    return out;
  }
  function splitSemi(s) {
    const parts = [];
    let cur = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === '\\' && i + 1 < s.length) cur += s[++i]; else if (c === '"') q = false; continue; }
      if (c === '"') { q = true; cur += c; continue; }
      if (c === ';') { parts.push(cur); cur = ''; continue; }
      cur += c;
    }
    parts.push(cur);
    return parts;
  }

  /* ---------------------------------------------------------------- addresses */
  const ADDR_RE = /^[^\s@<>(),;:"\[\]\\]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;
  // ONE From mailbox, lowercased, or null (several mailboxes, a group, an unparsable value). Raw header, no RFC 2047.
  function parseFromAddress(raw) {
    let s = stripComments(rawHeaderText(raw));
    s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""');           // quoted display names cannot hide an address or a comma
    if (/[,;:]/.test(s.replace(/<[^<>]*>/g, ''))) return null;
    const angles = s.match(/<[^<>]*>/g) || [];
    if (angles.length > 1) return null;
    const a = (angles.length ? angles[0].slice(1, -1) : s).trim().replace(/^mailto:/i, '').toLowerCase();
    if (!a || a.length > 254 || /[^\x21-\x7e]/.test(a) || !ADDR_RE.test(a)) return null;
    return a;
  }

  /* ---------------------------------------------------------------- Authentication-Results (RFC 8601) */
  // 'pass' | 'fail' | 'none'. Only the TOPMOST A-R header, only when it sits above every Received header (added by our
  // own MTA on this hop), only when its authserv-id equals the configured one; a dmarc result counts only when its
  // header.from is the From domain. No configured authserv-id → 'none'.
  function parseAuthResults(fields, authservId, fromDomain) {
    const id = String(authservId || '').trim().toLowerCase();
    if (!id) return 'none';
    const at = fields.findIndex(f => f.name.toLowerCase() === 'authentication-results');
    if (at < 0) return 'none';
    const rcv = fields.findIndex(f => f.name.toLowerCase() === 'received');
    if (rcv >= 0 && rcv < at) return 'none';
    const segs = splitSemi(stripComments(rawHeaderText(fields[at].raw)));
    const serv = (segs[0] || '').trim().split(/\s+/)[0].toLowerCase();
    if (serv !== id) return 'none';
    for (const seg of segs.slice(1)) {
      const m = /^\s*dmarc\s*=\s*([a-z]+)/i.exec(seg);
      if (!m) continue;
      const result = m[1].toLowerCase();
      const hf = /\bheader\.from\s*=\s*([^\s;]+)/i.exec(seg);
      const dom = hf ? hf[1].replace(/^.*@/, '').replace(/\.$/, '').toLowerCase() : null;
      if (result === 'pass') return dom && fromDomain && dom === String(fromDomain).toLowerCase() ? 'pass' : 'none';
      if (result === 'fail') return !dom || dom === String(fromDomain || '').toLowerCase() ? 'fail' : 'none';
      return 'none';
    }
    return 'none';
  }

  /* ---------------------------------------------------------------- dates */
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const ZONES = { ut: 0, utc: 0, gmt: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };
  function zoneMinutes(z) {
    if (!z) return 0;
    const m = /^([+-])(\d{2})(\d{2})$/.exec(z);
    if (m) { const h = +m[2], mi = +m[3]; if (h > 23 || mi > 59) return null; return (m[1] === '-' ? -1 : 1) * (h * 60 + mi); }
    const k = z.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ZONES, k) ? ZONES[k] : 0;
  }
  function mkDate(y, mon, d, h, mi, s, zone) {
    const off = zoneMinutes(zone);
    if (off === null || mon < 0 || y < 1900 || y > 9999 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
    const chk = new Date(Date.UTC(y, mon, d));
    if (chk.getUTCDate() !== d || chk.getUTCMonth() !== mon) return null;
    const r = new Date(Date.UTC(y, mon, d, h, mi, Math.min(s, 59)) - off * 60000);
    return Number.isNaN(r.getTime()) ? null : r.toISOString();
  }
  // RFC 5322 date or IMAP INTERNALDATE → ISO string; anything else → null
  function parseDate(str) {
    if (typeof str !== 'string') return null;
    const s = stripComments(str).replace(/\s+/g, ' ').trim();
    if (!s || s.length > 200) return null;
    let m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(s);
    if (m) return mkDate(+m[3], MONTHS.indexOf(m[2].toLowerCase()), +m[1], +m[4], +m[5], +m[6], m[7]);
    m = /^(?:[A-Za-z]{2,},? ?)?(\d{1,2}) ([A-Za-z]{3,})\.? (\d{2,4}) (\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)? ?([+-]\d{4}|[A-Za-z]{1,5})?$/.exec(s);
    if (m) {
      let y = +m[3];
      if (m[3].length === 2) y += y < 50 ? 2000 : 1900; else if (m[3].length === 3) y += 1900;
      return mkDate(y, MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1], +m[4], +m[5], +(m[6] || 0), m[7] || '');
    }
    return null;
  }

  const MSGID_RE = /^<[^\s<>()\x00-\x1f]{1,250}>$/;
  // the header facts the intake records (no body, no other header)
  function headerInfo(fields, opts) {
    const o = opts || {};
    const froms = allRaw(fields, 'from');
    const from = froms.length === 1 ? parseFromAddress(froms[0]) : null;
    const fromDomain = from ? from.slice(from.indexOf('@') + 1) : null;
    const subj = allRaw(fields, 'subject')[0];
    const date = allRaw(fields, 'date')[0];
    const mid = /<[^<>]*>/.exec(rawHeaderText(allRaw(fields, 'message-id')[0] || ''));
    const midOk = mid && MSGID_RE.test(mid[0]) ? mid[0] : null;
    return {
      from, from_domain: fromDomain,
      subject: subj === undefined ? '' : decodeHeaderValue(subj, 200),
      date: date === undefined ? null : parseDate(rawHeaderText(date)),
      message_id: midOk,
      message_id_hdr: midOk && midOk.length <= 200 ? midOk : null,
      dmarc: from ? parseAuthResults(fields, o.authservId, fromDomain) : 'none'
    };
  }

  /* ---------------------------------------------------------------- BODYSTRUCTURE */
  const asText = v => (v instanceof Uint8Array ? decodeGuess(v) : (v === null || v === undefined ? '' : String(v)));
  // a BODYSTRUCTURE parameter list → {name: value} with RFC 2231 continuations / charsets and RFC 2047 words decoded
  function params(x) {
    const out = {}, cont = {};
    if (!Array.isArray(x)) return out;
    for (let i = 0; i + 1 < x.length; i += 2) {
      if (typeof x[i] !== 'string' && !(x[i] instanceof Uint8Array)) continue;
      const key = asText(x[i]).toLowerCase();
      const raw = x[i + 1] instanceof Uint8Array ? bytesToBin(x[i + 1]) : (x[i + 1] === null || x[i + 1] === undefined ? '' : String(x[i + 1]));
      const m = /^([^*]+)\*(?:(\d+)\*?)?$/.exec(key);
      if (m) { (cont[m[1]] = cont[m[1]] || []).push({ idx: m[2] === undefined ? 0 : Number(m[2]), enc: /\*$/.test(key), val: raw }); continue; }
      if (!(key in out)) out[key] = decodeHeaderValue(raw, 500);
    }
    for (const base of Object.keys(cont)) {
      const list = cont[base].sort((a, b) => a.idx - b.idx);
      let cs = 'utf-8', bin = '';
      list.forEach((p, k) => {
        let v = p.val;
        if (p.enc && k === 0) { const q = /^([^']*)'[^']*'([\s\S]*)$/.exec(v); if (q) { cs = q[1] || 'utf-8'; v = q[2]; } }
        bin += p.enc ? v.replace(/%([0-9A-Fa-f]{2})/g, (z, h) => String.fromCharCode(parseInt(h, 16))) : v;
      });
      out[base] = cleanLine(decodeCharset(bin, cs), 500);
    }
    return out;
  }
  // multipart/* and message/rfc822 are entered (message depth ≤ maxDepth); every other leaf is listed with its IMAP part
  // number. A message/rfc822 deeper than maxDepth is listed itself with depth_exceeded (recorded as skip 'depth').
  function walkStructure(bs, opts) {
    const o = opts || {};
    const maxDepth = Number.isInteger(o.maxDepth) ? o.maxDepth : 3;
    const maxLeaves = Number.isInteger(o.maxLeaves) ? o.maxLeaves : 50;
    const out = { leaves: [], truncated: false };
    function leaf(node, partNo, msgDepth, exceeded) {
      if (out.leaves.length >= maxLeaves) { out.truncated = true; return; }
      const type = asText(node[0]).toLowerCase() || 'application', sub = asText(node[1]).toLowerCase() || 'octet-stream';
      const p = params(node[2]);
      const ext = type === 'text' ? 8 : (type === 'message' && sub === 'rfc822' ? 10 : 7);
      const disp = Array.isArray(node[ext + 1]) ? node[ext + 1] : null;
      const dp = disp ? params(disp[1]) : {};
      out.leaves.push({
        part_no: partNo, type, subtype: sub, mime: (type + '/' + sub).slice(0, 100), enc: asText(node[5]).toLowerCase(),
        size: Math.max(0, Number(asText(node[6])) || 0), id: node[3] ? asText(node[3]).slice(0, 200) : null,
        disposition: disp ? asText(disp[0]).toLowerCase() : null, name: dp.filename || p.name || null,
        msg_depth: msgDepth, depth_exceeded: !!exceeded
      });
    }
    function walk(node, prefix, msgDepth, guard) {
      if (!Array.isArray(node) || guard > 16) { out.truncated = true; return; }
      if (out.leaves.length >= maxLeaves) { out.truncated = true; return; }
      if (Array.isArray(node[0])) {
        for (let i = 0; i < node.length && Array.isArray(node[i]); i++) walk(node[i], prefix ? prefix + '.' + (i + 1) : String(i + 1), msgDepth, guard + 1);
        return;
      }
      const partNo = prefix || '1';
      const type = asText(node[0]).toLowerCase(), sub = asText(node[1]).toLowerCase();
      if (type === 'message' && sub === 'rfc822' && Array.isArray(node[8])) {
        if (msgDepth >= maxDepth) { leaf(node, partNo, msgDepth, true); return; }
        const inner = node[8];
        // the encapsulated message: a multipart body's children are <part>.1, <part>.2…; a single body is <part>.1
        if (Array.isArray(inner[0])) walk(inner, partNo, msgDepth + 1, guard + 1);
        else walk(inner, partNo + '.1', msgDepth + 1, guard + 1);
        return;
      }
      leaf(node, partNo, msgDepth, false);
    }
    walk(bs, '', 0, 0);
    return out;
  }

  const API = { MAIL_PARSE_VERSION, parseHeaderBlock, headerInfo, walkStructure, decodeTransfer, decode2047, decodeHeaderValue,
    parseDate, parseFromAddress, parseAuthResults, cleanLine, bytesToBin, base64DecodeSlow };
  (typeof module === 'object' && module.exports) ? (module.exports = API) : (globalThis.MarsaTxMail = Object.assign(globalThis.MarsaTxMail || {}, API));
})();
