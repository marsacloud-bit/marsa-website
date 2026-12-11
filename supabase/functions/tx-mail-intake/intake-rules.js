/*
  Marsa — «إيميل المعاملات» intake rules (tx-mail-intake). PURE: no network, no env, no clock.
  Plain classic script (no import / export, no require), ES2020. crypto / TextDecoder are looked up at CALL time.

  API (globalThis.MarsaTxMail in Deno, module.exports in node):
    messageKey({message_id, from, uidvalidity, uid}) → 'mid:' + hex sha256(lower From + LF + lower Message-ID)[0:40]  |
                 'uid:<V>:<U>' (sender-bound: a message that reuses another sender's Message-ID gets another key)
    classifyParts(leaves, {maxBytes, maxFiles=20}) → [{part_no, name, mime, size, inline, skip, kind}] (≤ 50; body text
                 parts without a file name are left out: they are the message text, not files)
    sniffMime(bytes, kind) → the accepted mime type decided by MAGIC BYTES, or null (never by headers)
    fileNameFor(name, mime) → a display name whose extension matches the sniffed type
    safeHeader(s, max) → control / bidi characters removed, cut to max code points
    sha256Hex(bytes) → Promise<lowercase hex> (crypto.subtle, else pure JS)
    fetchCap(maxBytes) → the largest encoded literal accepted for one part (declared-size cap before reading)

  Accepted types are exactly the 'documents' bucket list: pdf, jpeg, png, webp, heic, xlsx, csv. GIF is not accepted.
  Skip codes (status_labels tx_mail_skip): type, size, inline, small_image, tnef, too_many, empty, magic_mismatch, depth.
*/
(function () {
  'use strict';

  const INTAKE_RULES_VERSION = 'tx-mail-rules-1.1.0';
  const MIME = Object.freeze({
    pdf: 'application/pdf', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv'
  });
  const EXT_OF = Object.freeze({ pdf: 'pdf', jpeg: 'jpg', png: 'png', webp: 'webp', heic: 'heic', xlsx: 'xlsx', csv: 'csv' });
  const KIND_BY_EXT = Object.freeze({ pdf: 'pdf', jpg: 'jpeg', jpeg: 'jpeg', jpe: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', heif: 'heic',
    xlsx: 'xlsx', csv: 'csv' });
  const KIND_BY_MIME = Object.freeze({
    'application/pdf': 'pdf', 'application/x-pdf': 'pdf', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg',
    'image/png': 'png', 'image/x-png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heic',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'text/csv': 'csv', 'text/comma-separated-values': 'csv', 'application/csv': 'csv'
  });
  const IMAGE_KINDS = ['jpeg', 'png', 'webp', 'heic'];
  const INLINE_IMAGE_BYTES = 30 * 1024;
  const SMALL_IMAGE_BYTES = 8 * 1024;
  const SLACK_BYTES = 64 * 1024;
  const MAX_PARTS = 50;

  /* ---------------------------------------------------------------- sha256 */
  const K256 = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function sha256Pure(msg) {
    const l = msg.length;
    const n = ((l + 9 + 63) >> 6) << 6;
    const p = new Uint8Array(n);
    p.set(msg);
    p[l] = 0x80;
    const bits = l * 8;
    p[n - 4] = (bits >>> 24) & 255; p[n - 3] = (bits >>> 16) & 255; p[n - 2] = (bits >>> 8) & 255; p[n - 1] = bits & 255;
    p[n - 5] = Math.floor(bits / 4294967296) & 255;
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const W = new Array(64);
    const rot = (x, r) => (x >>> r) | (x << (32 - r));
    for (let off = 0; off < n; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = (p[off + 4 * i] << 24) | (p[off + 4 * i + 1] << 16) | (p[off + 4 * i + 2] << 8) | p[off + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = rot(W[i - 15], 7) ^ rot(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rot(W[i - 2], 17) ^ rot(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
        const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }
  async function sha256Hex(bytes) {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle) {
      const buf = await subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return sha256Pure(bytes);
  }
  const utf8 = s => new TextEncoder().encode(String(s));

  /* ---------------------------------------------------------------- text */
  function safeHeader(s, max) {
    let t = String(s === null || s === undefined ? '' : s).replace(/[\t\r\n]+/g, ' ')
      .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '').trim();
    const n = Number(max) > 0 ? Number(max) : 200;
    const cps = Array.from(t);
    if (cps.length > n) t = cps.slice(0, n).join('').trim();
    return t;
  }

  /* ---------------------------------------------------------------- message key */
  function messageKey(m) {
    const mid = m && typeof m.message_id === 'string' ? m.message_id.trim() : '';
    const from = m && typeof m.from === 'string' ? m.from.trim().toLowerCase() : '';
    if (mid) return 'mid:' + sha256Pure(utf8(from + '\n' + mid.toLowerCase())).slice(0, 40);
    return 'uid:' + Number(m && m.uidvalidity) + ':' + Number(m && m.uid);
  }

  /* ---------------------------------------------------------------- types */
  const extOf = name => { const m = /\.([A-Za-z0-9]{1,8})\s*$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };
  // the claimed kind (header type first, then the file-name extension); null = not an accepted type
  function claimedKind(leaf) {
    const byMime = KIND_BY_MIME[String(leaf.mime || '').toLowerCase()];
    if (byMime) return byMime;
    return KIND_BY_EXT[extOf(leaf.name)] || null;
  }
  const isTnef = leaf => /^application\/(vnd\.)?ms-tnef$/i.test(String(leaf.mime || '')) || /^winmail\.dat$/i.test(String(leaf.name || '').trim());
  // the decoded size the server's declared (encoded) size stands for: base64 lines of 76 chars + CRLF → 57 bytes each
  const decodedEstimate = leaf => (leaf.enc === 'base64' ? Math.floor(Number(leaf.size || 0) * 57 / 78) : Number(leaf.size || 0));
  // the largest encoded literal accepted for one part (max + 64 KB decoded, base64 with line breaks, small headroom)
  const fetchCap = maxBytes => Math.ceil((Number(maxBytes) + SLACK_BYTES) * 4 / 3 * 78 / 76) + 4096;

  function defaultName(kind, mime) {
    if (kind) return 'attachment.' + EXT_OF[kind];
    if (mime === 'message/rfc822') return 'message.eml';
    return 'attachment';
  }
  function classifyParts(leaves, opts) {
    const o = opts || {};
    const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : 15 * 1048576;
    const maxFiles = Number.isInteger(o.maxFiles) && o.maxFiles > 0 ? o.maxFiles : 20;
    const out = [];
    let kept = 0;
    for (const leaf of leaves || []) {
      if (out.length >= MAX_PARTS) break;
      const kind = claimedKind(leaf);
      // the message text itself (text/plain, text/html without a file name and not an attachment) is not a file
      if (!leaf.depth_exceeded && leaf.type === 'text' && !leaf.name && leaf.disposition !== 'attachment' && kind !== 'csv') continue;
      if (!leaf.depth_exceeded && leaf.type === 'multipart') continue;
      const est = decodedEstimate(leaf);
      const inline = leaf.disposition === 'inline' || (!!leaf.id && leaf.disposition !== 'attachment');
      let skip = null;
      if (leaf.depth_exceeded) skip = 'depth';
      else if (isTnef(leaf)) skip = 'tnef';
      else if (!kind) skip = 'type';
      else if (Number(leaf.size || 0) <= 0) skip = 'empty';
      else if (IMAGE_KINDS.includes(kind) && inline && est < INLINE_IMAGE_BYTES) skip = 'inline';
      else if (IMAGE_KINDS.includes(kind) && est < SMALL_IMAGE_BYTES) skip = 'small_image';
      else if (est > maxBytes) skip = 'size';
      else if (kept >= maxFiles) skip = 'too_many';
      if (!skip) kept++;
      out.push({
        part_no: String(leaf.part_no).slice(0, 40),
        name: safeHeader(leaf.name || defaultName(kind, leaf.mime), 255) || defaultName(kind, leaf.mime),
        mime: String(leaf.mime || 'application/octet-stream').slice(0, 100),
        size: Math.max(0, Math.floor(est)),
        inline,
        skip,
        kind
      });
    }
    return out;
  }

  /* ---------------------------------------------------------------- magic bytes */
  // byte comparisons without allocating (the sniff runs on files of up to 25 MB inside a CPU-limited Edge isolate)
  function at(b, i, arr) {
    if (i < 0 || i + arr.length > b.length) return false;
    for (let k = 0; k < arr.length; k++) if (b[i + k] !== arr[k]) return false;
    return true;
  }
  function ascii(b, i, s) {
    if (i < 0 || i + s.length > b.length) return false;
    for (let k = 0; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) return false;
    return true;
  }
  function indexOfAscii(b, s, from, to) {
    const n = Math.min(b.length - s.length, to);
    const c0 = s.charCodeAt(0);
    for (let i = from; i <= n; i++) if (b[i] === c0 && ascii(b, i, s)) return i;
    return -1;
  }
  const u16 = (b, i) => b[i] | (b[i + 1] << 8);
  const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 16777216;
  const nameEq = (b, i, len, s) => len === s.length && ascii(b, i, s);
  const XLSX_CT = '[Content_Types].xml';
  const XLSX_WB = 'xl/workbook.xml';
  // xlsx: a ZIP that has the entries [Content_Types].xml AND xl/workbook.xml (the spreadsheetml layout; a docx has
  // word/document.xml instead). Found by WALKING the ZIP structure, never by scanning the bytes: the local headers from
  // offset 0 (each: name length at +26, extra length at +28, compressed size at +18, then skip the data); when an entry
  // keeps its sizes in a data descriptor (general-purpose flag bit 3) or the chain breaks, the central directory found
  // through the end record (PK 05 06, within the last 64 KB) lists the names. A few hundred header reads at most:
  // microseconds whatever the file size.
  function isXlsx(b) {
    if (!(b.length >= 30 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04)) return false;
    let ct = false, wb = false;
    let p = 0;
    for (let n = 0; n < 4096 && p + 30 <= b.length; n++) {
      if (!(b[p] === 0x50 && b[p + 1] === 0x4b && b[p + 2] === 0x03 && b[p + 3] === 0x04)) break;
      const flags = u16(b, p + 6), csize = u32(b, p + 18), nlen = u16(b, p + 26), xlen = u16(b, p + 28);
      if (p + 30 + nlen > b.length) break;
      if (nameEq(b, p + 30, nlen, XLSX_CT)) ct = true;
      else if (nameEq(b, p + 30, nlen, XLSX_WB)) wb = true;
      if (ct && wb) return true;
      if (flags & 8) break;
      p += 30 + nlen + xlen + csize;
    }
    // the central directory (end of central directory record: the last 22..65557 bytes)
    const lo = Math.max(0, b.length - 65557);
    for (let i = b.length - 22; i >= lo; i--) {
      if (!(b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06)) continue;
      const count = u16(b, i + 10);
      let q = u32(b, i + 16);
      for (let k = 0; k < count && q + 46 <= b.length; k++) {
        if (!(b[q] === 0x50 && b[q + 1] === 0x4b && b[q + 2] === 0x01 && b[q + 3] === 0x02)) break;
        const nlen = u16(b, q + 28), xlen = u16(b, q + 30), clen = u16(b, q + 32);
        if (q + 46 + nlen > b.length) break;
        if (nameEq(b, q + 46, nlen, XLSX_CT)) ct = true;
        else if (nameEq(b, q + 46, nlen, XLSX_WB)) wb = true;
        if (ct && wb) return true;
        q += 46 + nlen + xlen + clen;
      }
      break;
    }
    return ct && wb;
  }
  function isCsv(b) {
    if (!b.length) return false;
    for (let i = 0; i < b.length; i++) if (b[i] === 0) return false;
    if (typeof TextDecoder !== 'function') return true;
    try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch (e) { return false; }
  }
  function sniffMime(bytes, kind) {
    const b = bytes;
    if (!b || !b.length) return null;
    if (indexOfAscii(b, '%PDF-', 0, 1024) >= 0) return MIME.pdf;
    if (at(b, 0, [0xff, 0xd8, 0xff])) return MIME.jpeg;
    if (at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return MIME.png;
    if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return MIME.webp;
    if (ascii(b, 4, 'ftyp') && (ascii(b, 8, 'heic') || ascii(b, 8, 'heix') || ascii(b, 8, 'mif1'))) return MIME.heic;
    if (isXlsx(b)) return MIME.xlsx;
    // text has no magic: CSV only when it was CLAIMED as CSV (a text file named .pdf stays a mismatch)
    if (kind === 'csv' && isCsv(b)) return MIME.csv;
    return null;
  }
  const KIND_OF_MIME = Object.freeze(Object.keys(MIME).reduce((o, k) => { o[MIME[k]] = k; return o; }, {}));
  function fileNameFor(name, mime) {
    const kind = KIND_OF_MIME[mime];
    let n = safeHeader(name, 255) || 'attachment';
    if (!kind) return n;
    const want = EXT_OF[kind];
    const has = KIND_BY_EXT[extOf(n)];
    if (has === kind) return n;
    n = n.replace(/\.[A-Za-z0-9]{1,8}\s*$/, '');
    return (n.slice(0, 250 - want.length) || 'attachment') + '.' + want;
  }

  const API = { INTAKE_RULES_VERSION, ACCEPTED_MIMES: MIME, messageKey, classifyParts, claimedKind, sniffMime, fileNameFor, safeHeader,
    sha256Hex, sha256HexPure: b => sha256Pure(b), fetchCap, decodedEstimate, isXlsx };
  (typeof module === 'object' && module.exports) ? (module.exports = API) : (globalThis.MarsaTxMail = Object.assign(globalThis.MarsaTxMail || {}, API));
})();
