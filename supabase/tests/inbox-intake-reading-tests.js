#!/usr/bin/env node
/*
  Marsa (مرسى) — owner phase 8 «الوارد اليوم» (job B, classify + read + the reading queue of the inbox): the manual intake
  (assets/js/inbox/inbox-queue.js → window.MarsaInboxQueue) reusing the archive reading queue through its adapter
  (assets/js/arc/arc-queue.js) and the unchanged ai-extract doc_type 'archive' request (classify, then read a read kind;
  reuse of an earlier reading of the same bytes). Store first, then read; refused files listed; the same bytes never stored
  or read twice; at most 3 at a time and never above the day's quota; pause on the daily cap / budget; nothing lost; nothing
  written to a transaction (the link is the server's suggestion, saved only by the staff click — tested in
  tx-inbox-intake-sql-tests.js).
  LOCAL TESTS ONLY. No network (fetch throws), no AI provider (fake API answers), no Daftra, no database.

  usage:
    NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/inbox-intake-reading-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..');
const QUIET = args.includes('--quiet');
const FN = path.join(ROOT, 'supabase', 'functions', 'ai-extract');
const X = require(path.join(FN, 'extract.js'));
const AQ = require(path.join(ROOT, 'assets', 'js', 'arc', 'arc-queue.js'));
const IQ = require(path.join(ROOT, 'assets', 'js', 'inbox', 'inbox-queue.js'));
const MIG = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261221000100_tx_inbox_intake.sql'), 'utf8');
const SUPA = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supa.js'), 'utf8');

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in inbox-intake-reading-tests'); };

let nPass = 0, nFail = 0;
const fails = [];
const J = x => JSON.stringify(x);
async function check(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { nPass++; if (!QUIET) console.log('ok    ' + name); }
  else { nFail++; fails.push(name); console.log('FAIL  ' + name + (r === false ? '' : '  → ' + String(r).slice(0, 600))); }
}

const ORG = '0b5e0000-0000-4000-8000-000000000001', BR = '0b5e0000-0000-4000-8000-0000000000b1', RES = 'c0de0000-0000-4000-8000-000000000001';
const uid = (p, i) => p + '0000000-0000-4000-8000-' + String(i).padStart(12, '0');
const pdf = (name, body, size) => ({ name, body: body == null ? name : body, size: size == null ? 10 : size, type: 'application/pdf' });

/* ------------------------------------------------------------------ fake inbox API (the supa.js wrapper answers) */
function fakeApi(o) {
  o = o || {};
  const st = { items: [], calls: [], inflight: 0, maxInflight: 0, remaining: o.remaining == null ? 1000 : o.remaining, saved: [], results: [],
    uploads: [], registered: [], n: 0, budget: o.budget == null ? 1 : o.budget, bySha: {} };
  const okR = d => Promise.resolve({ data: d, error: null });
  const errR = (code, field) => Promise.resolve({ data: null, error: { code, field: field || null, message: code } });
  const tick = () => new Promise(r => setTimeout(r, 2));
  (o.items || []).forEach((x, i) => st.items.push(Object.assign({ id: uid('f', i), storage_path: ORG + '/inbox/' + uid('f', i) + '/x.pdf',
    name: 'file' + i + '.pdf', mime: 'application/pdf', sha256: String(i).padStart(64, 'a'), size_bytes: 10, state: 'queued', stored: true }, x)));
  (o.known || []).forEach(s => { st.bySha[s] = { known: true }; });
  const api = {
    util: { sha256Hex: file => Promise.resolve(crypto.createHash('sha256').update(String(file.body != null ? file.body : file.name)).digest('hex')) },
    inboxRegisterFiles: req => {
      st.calls.push(['register', req.files.length, req.via, req.branchId || null]); st.registered.push(req);
      if (o.registerError) return errR(o.registerError);
      return okR(req.files.map(x => {
        const prev = st.bySha[x.sha256];
        const id = uid('e', st.n++);
        if (prev && prev.known) return { client_key: x.client_key, item_id: id, storage_path: ORG + '/inbox/' + id + '/' + x.name, state: 'known', stored: false,
          dup_of: null, again: false, known: { document_id: uid('d', 1), transaction_id: null, ref: null, visible: false }, reused: null };
        if (prev) return { client_key: x.client_key, item_id: id, storage_path: ORG + '/inbox/' + id + '/' + x.name, state: 'duplicate', stored: false,
          dup_of: prev.id, again: false, known: null, reused: null };
        const it = { id, sha256: x.sha256, name: x.name, mime: x.mime, size_bytes: x.size, storage_path: ORG + '/inbox/' + id + '/' + x.name,
          state: 'registered', stored: false, kind_hint: x.kind_hint || null, folder: x.folder };
        st.bySha[x.sha256] = it; st.items.push(it);
        const reused = (o.reused || {})[x.name];
        if (reused) { it.reused = true; it.kind = reused; }
        return { client_key: x.client_key, item_id: id, storage_path: it.storage_path, state: 'registered', stored: false, dup_of: null, again: false,
          known: null, reused: reused ? { kind: reused, extraction_id: uid('d', 9) } : null };
      }));
    },
    inboxUploadBytes: (p, file) => { st.calls.push(['upload', file.name]); st.uploads.push([p, file.name, file.type]);
      const plan = (o.uploadFail || {})[file.name];
      if (plan && plan.n > 0) { plan.n--; return errR('UNKNOWN'); }
      return okR({ path: p }); },
    inboxMarkStored: id => { st.calls.push(['mark', id]);
      const it = st.items.find(y => y.id === id);
      if (!it) return errR('MRS_NOT_FOUND');
      it.stored = true;
      it.state = it.reused ? 'ready' : (it.kind_hint ? 'attachment' : 'queued');
      return okR({ id, state: it.state }); },
    inboxClaim: (org, n) => { st.calls.push(['claim', n, org]);
      if (o.claimError) return errR(o.claimError);
      if (st.budget <= 0) return okR({ files: [], daily_remaining: st.remaining, reason: 'budget' });
      if (st.remaining <= 0) return okR({ files: [], daily_remaining: 0, reason: 'quota' });
      const take = st.items.filter(x => x.state === 'queued' && x.stored).slice(0, Math.max(0, Math.min(n, st.remaining)));
      take.forEach(x => { x.state = 'reading'; });
      return okR({ files: take.map(x => ({ file_id: x.id, item_id: x.id, storage_path: x.storage_path, name: x.name, mime: x.mime, sha256: x.sha256,
        size_bytes: x.size_bytes, kind: x.kind || null, kind_source: x.kind_source || null })), daily_remaining: st.remaining }); },
    inboxFileBlob: p => { st.calls.push(['blob', p]); return okR(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2D, 1, 2, 3])); },
    aiExtract: async req => {
      st.calls.push(['ai', req.docType, req.archiveKind || null]);
      const idx = st.aiN = (st.aiN || 0) + 1;
      const a = typeof o.answer === 'function' ? o.answer(idx, req) : null;
      if (a && a.error === 'MRS_AI_DAILY_CAP') st.remaining = 0;
      else if (a && a.error === 'MRS_AI_BUDGET') st.budget = 0;
      else if (!(a && a.data && a.data.reused) && !(a && a.error)) st.remaining = Math.max(0, st.remaining - 1);
      st.inflight++; st.maxInflight = Math.max(st.maxInflight, st.inflight);
      await tick(); await tick();
      st.inflight--;
      if (a && a.error) return { data: null, error: { code: a.error, field: a.field || null } };
      return { data: a ? a.data : null, error: null };
    },
    saveExtraction: row => { st.calls.push(['save', row.doc_type]); st.saved.push(row); return okR({ id: uid('d', st.saved.length) }); },
    findExtractionBySource: q => okR({ id: uid('d', 999), doc_type: 'bill_of_lading' }),
    inboxFileResult: (id, p) => { st.calls.push(['result', id, p.outcome]); st.results.push([id, p]);
      const x = st.items.find(y => y.id === id);
      if (x) {
        if (p.outcome === 'failed' && (p.error_code === 'daily_cap' || p.error_code === 'budget')) x.state = 'queued';
        else if (p.outcome === 'failed') x.state = 'failed';
        else x.state = p.extraction_id ? 'ready' : 'attachment';
      }
      return okR({ file: { id, state: x && x.state }, progress: { queued: st.items.filter(y => y.state === 'queued').length } }); },
    inboxRetry: id => { st.calls.push(['retry', id]); const x = st.items.find(y => y.id === id); if (x) x.state = 'queued'; return okR({ id, state: 'queued' }); },
    // the archive calls must never be used by the inbox
    archiveRegisterFiles: () => { st.calls.push(['ARCHIVE']); return errR('X'); },
    archiveClaim: () => { st.calls.push(['ARCHIVE']); return errR('X'); },
    archiveFileResult: () => { st.calls.push(['ARCHIVE']); return errR('X'); },
    archiveRegroup: () => { st.calls.push(['ARCHIVE']); return errR('X'); }
  };
  return { api, st };
}
const readAnswer = (kind, o) => ({ data: Object.assign({ usage_id: RES, engine: 'fake', fields: [], extracted_fields: { bl_number: 'TESTBL0001' }, line_items: [],
  ai_detail: { prompt_version: 'ai-doc-v3' }, raw_text: 'x', mean_confidence: 90, reused: false, extraction_id: null,
  archive: { kind, read: true, read_type: kind, page_types: [{ page: 1, kind }], declaration_stage: kind === 'customs_declaration' ? 'prepared' : null,
    port_hint: 'JEDDAH ISLAMIC PORT', importer_no: '700123', corrections: [{ field: 'bl_number', printed: '7654321TST', corrected: 'TST7654321', rule: 'jeddah' }], warnings: [] } }, o || {}) });
const attachAnswer = kind => ({ data: { usage_id: RES, archive: { kind, read: false, read_type: null, page_types: [{ page: 1, kind }], declaration_stage: null,
  port_hint: null, importer_no: null, corrections: [], warnings: [] }, reused: false } });
const rowFn = o => ({ doc_type: o.docType, source_sha256: o.sha256, source_name: o.file.name, ai_usage_id: o.res.usage_id, extracted_fields: o.res.extracted_fields,
  transaction_id: null, org_id: o.orgId });

(async function main() {
  const P = IQ.pure;

  /* ================================================================== pure */
  await check('pure: ACCEPT = the documents bucket allowed_mime_types (storage.sql); acceptAttr has the types and extensions', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261031000500_storage.sql'), 'utf8');
    const m = /VALUES \('documents'[\s\S]*?ARRAY\[([\s\S]*?)\]\)/.exec(sql);
    const bucket = m ? m[1].match(/'([^']+)'/g).map(s => s.slice(1, -1)) : [];
    const a = P.acceptAttr();
    return (J(bucket.slice().sort()) === J(P.ACCEPT.slice().sort()) && a.includes('application/pdf') && a.includes('.xlsx') && a.includes('.heic')) || J([bucket, P.ACCEPT]);
  });
  await check('pure: refuseReason (empty / too_large / type_not_allowed; an untyped .pdf / .xlsx accepted by extension; gif / zip / exe refused)', () => {
    const r = [P.refuseReason({ name: 'a.pdf', size: 0, type: 'application/pdf' }), P.refuseReason({ name: 'a.pdf', size: 26214401, type: 'application/pdf' }),
      P.refuseReason({ name: 'a.pdf', size: 26214400, type: 'application/pdf' }), P.refuseReason({ name: 'a.xlsx', size: 5, type: '' }),
      P.refuseReason({ name: 'a.XLSX', size: 5, type: 'application/octet-stream' }), P.refuseReason({ name: 'a.gif', size: 5, type: 'image/gif' }),
      P.refuseReason({ name: 'a.zip', size: 5, type: 'application/zip' }), P.refuseReason({ name: 'a.exe', size: 5, type: '' }),
      P.refuseReason({ name: 'p.jpg', size: 5, type: 'image/jpg' }), P.refuseReason(null)];
    return J(r) === J(['empty', 'too_large', null, null, null, 'type_not_allowed', 'type_not_allowed', 'type_not_allowed', null, 'empty']) || J(r);
  });
  await check('pure: pasteName = paste-YYYYMMDD-HHMMSS.<ext> with digits 0-9 only; viaOf maps the intake source to inbox_via', () => {
    const d = new Date(2026, 11, 3, 9, 5, 7);
    const a = P.pasteName(d, 'image/png'), b = P.pasteName(d, 'application/pdf'), c = P.pasteName(d, 'image/jpg'), e = P.pasteName(new Date('x'), '');
    const v = [P.viaOf('drop'), P.viaOf('drop', [{ folder: 'TX 1' }]), P.viaOf('paste'), P.viaOf('share'), P.viaOf('camera'), P.viaOf('folder'), P.viaOf('email'), P.viaOf()];
    return (a === 'paste-20261203-090507.png' && b === 'paste-20261203-090507.pdf' && c === 'paste-20261203-090507.jpg' && /^paste-[0-9]{8}-[0-9]{6}\.png$/.test(e)
      && J(v) === J(['drop', 'folder', 'paste', 'share', 'camera', 'folder', 'picker', 'picker'])) || J([a, b, c, e, v]);
  });
  await check('pure: VIAS ⊂ the inbox_via settings rows of the migration (codes from settings, not CHECK lists)', () => {
    const codes = (MIG.match(/\('inbox_via',\s*'([a-z_]+)'/g) || []).map(s => s.replace(/.*'([a-z_]+)'$/, '$1'));
    return (codes.length >= 6 && P.VIAS.every(v => codes.includes(v))) || J(codes);
  });
  await check('pure: localDupes marks the later rows with the same bytes in one payload; kindHint = the archive rule (only kinds never read)', () => {
    const d = P.localDupes([{ client_key: 'k0', sha256: 'a' }, { client_key: 'k1', sha256: 'b' }, { client_key: 'k2', sha256: 'a' }, { client_key: 'k3', sha256: 'a' }]);
    const kf = n => (/sadad/i.test(n) ? 'fee_invoice' : /bl/i.test(n) ? 'bill_of_lading' : null);
    return (J(d) === J({ k2: 'k0', k3: 'k0' }) && P.kindHint('SADAD.pdf', kf) === 'fee_invoice' && P.kindHint('BL.pdf', kf) === null) || J(d);
  });

  /* ================================================================== intake */
  await check('ingest: refused files are LISTED with their reason (never silently dropped) and never registered; the rest: hash → register → upload → mark, no AI', async () => {
    const { api, st } = fakeApi();
    const rows = [];
    const res = await IQ.ingest([{ file: pdf('BL.pdf') }, { file: { name: 'x.gif', size: 5, type: 'image/gif' } }, { file: pdf('empty.pdf', '', 0) },
      { file: pdf('big.pdf', 'b', 26214401) }, { file: pdf('INV.pdf') }], { api, orgId: ORG, branchId: BR, via: 'drop', onRow: r => rows.push(r) });
    const seq = st.calls.map(c => c[0]);
    const refused = res.rows.filter(r => r.status === 'rejected').map(r => r.name + ':' + r.reason).sort();
    return (res.refused === 3 && res.stored === 2 && J(refused) === J(['big.pdf:too_large', 'empty.pdf:empty', 'x.gif:type_not_allowed'])
      && st.registered.length === 1 && st.registered[0].files.length === 2 && st.registered[0].via === 'drop' && st.registered[0].branchId === BR
      && seq.indexOf('register') < seq.indexOf('upload') && seq.indexOf('upload') < seq.indexOf('mark') && !seq.includes('ai') && !seq.includes('claim')
      && !seq.includes('ARCHIVE') && rows.length >= 5 && st.uploads.every(u => /^[0-9a-f-]{36}\/inbox\/[0-9a-f-]{36}\/[^/]+$/.test(u[0]))) || J({ seq, rows: res.rows });
  });
  await check('ingest: the same bytes twice in one drop → one register row, one upload; the second is a local duplicate pointing at the first', async () => {
    const { api, st } = fakeApi();
    const res = await IQ.ingest([{ file: pdf('a.pdf', 'SAME') }, { file: pdf('a copy.pdf', 'SAME') }, { file: pdf('b.pdf', 'OTHER') }], { api, orgId: ORG, via: 'picker' });
    const dup = res.rows.find(r => r.name === 'a copy.pdf'), first = res.rows.find(r => r.name === 'a.pdf');
    return (st.registered[0].files.length === 2 && st.uploads.length === 2 && dup.status === 'duplicate' && dup.dup_of === first.item_id && first.status === 'stored') || J(res.rows);
  });
  await check('ingest: bytes already in the inbox → duplicate, already a document → known: neither uploaded nor read (never twice, any way)', async () => {
    const { api, st } = fakeApi({ known: [crypto.createHash('sha256').update('KNOWN').digest('hex')], answer: () => readAnswer('bill_of_lading') });
    await IQ.ingest([{ file: pdf('a.pdf', 'ONE') }], { api, orgId: ORG, via: 'drop' });
    const res = await IQ.ingest([{ file: pdf('again.pdf', 'ONE') }, { file: pdf('k.pdf', 'KNOWN') }], { api, orgId: ORG, via: 'paste' });
    const s = res.rows.map(r => r.name + ':' + r.status);
    const run = await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const aiCalls = st.calls.filter(c => c[0] === 'ai').length;
    return (J(s) === J(['again.pdf:duplicate', 'k.pdf:known']) && st.uploads.length === 1 && res.rows[1].known && res.rows[1].known.document_id
      && st.registered[1].via === 'paste' && aiCalls === 1 && run.state === 'done') || J({ s, uploads: st.uploads, aiCalls });
  });
  await check('ingest: a fee invoice by name is stored as an attachment (kind_hint, never read); a reused reading → ready (never claimed, no AI)', async () => {
    const { api, st } = fakeApi({ reused: { 'BL old.pdf': 'bill_of_lading' } });
    const res = await IQ.ingest([{ file: pdf('SADAD 1.pdf') }, { file: pdf('BL old.pdf') }], { api, orgId: ORG, via: 'drop', kindFromName: n => (/sadad/i.test(n) ? 'fee_invoice' : null) });
    await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const states = st.items.map(i => i.name + ':' + i.state);
    return (st.registered[0].files[0].kind_hint === 'fee_invoice' && !('kind_hint' in st.registered[0].files[1]) && J(states) === J(['SADAD 1.pdf:attachment', 'BL old.pdf:ready'])
      && !st.calls.some(c => c[0] === 'ai') && res.rows[1].reused && res.rows[1].reused.kind === 'bill_of_lading') || J({ states, calls: st.calls });
  });
  await check('ingest: a failed upload keeps the File (status failed) and retry(client_key) stores it; nothing lost', async () => {
    const { api, st } = fakeApi({ uploadFail: { 'a.pdf': { n: 1 } } });
    const res = await IQ.ingest([{ file: pdf('a.pdf') }], { api, orgId: ORG, via: 'drop' });
    const row = res.rows[0];
    const again = await IQ.retry(row.client_key);
    return (row.status === 'failed' && row.reason === 'upload' && again && again.status === 'stored' && st.uploads.length === 2
      && st.calls.filter(c => c[0] === 'mark').length === 1) || J({ row, again });
  });
  await check('ingest: a pasted image without a name gets paste-YYYYMMDD-HHMMSS.png; an untyped .xlsx is uploaded with its real type (the bucket refuses others); folder kept', async () => {
    const { api, st } = fakeApi();
    const img = new File([Buffer.from([0x89, 0x50, 0x4E, 0x47, 1, 2])], '', { type: 'image/png' });
    const xl = new File([Buffer.from('PK....')], 'list.xlsx', { type: '' });
    const res = await IQ.ingest([{ file: img }, { file: xl, folder: 'TX 9/docs' }], { api, orgId: ORG, via: 'paste' });
    const names = st.registered[0].files.map(f => f.name), types = st.uploads.map(u => u[2]);
    return (/^paste-[0-9]{8}-[0-9]{6}\.png$/.test(names[0]) && names[1] === 'list.xlsx' && types[1] === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      && st.registered[0].files[1].folder === 'TX 9/docs' && res.stored === 2) || J({ names, types, rows: res.rows });
  });
  await check('ingest: the caller\'s ref (a share-stash key) is echoed on each row, so the stash entry is removed only after the file is stored', async () => {
    const { api } = fakeApi({ uploadFail: { 'b.pdf': { n: 5 } } });
    const seen = [];
    const res = await IQ.ingest([{ file: pdf('a.pdf'), ref: 's1' }, { file: pdf('b.pdf'), ref: 's2' }, { file: { name: 'z.zip', size: 3, type: 'application/zip' }, ref: 's3' }],
      { api, orgId: ORG, via: 'share', onRow: r => seen.push(r.ref + ':' + r.status) });
    const by = {}; res.rows.forEach(r => { by[r.ref] = r.status; });
    return (by.s1 === 'stored' && by.s2 === 'failed' && by.s3 === 'rejected' && seen.includes('s1:stored')) || J({ by, seen });
  });
  await check('ingest: more than 200 accepted files are registered in chunks of 200', async () => {
    const { api, st } = fakeApi();
    const list = Array.from({ length: 205 }, (_, i) => ({ file: pdf('f' + i + '.pdf') }));
    const res = await IQ.ingest(list, { api, orgId: ORG, via: 'folder' });
    return (J(st.registered.map(r => r.files.length)) === J([200, 5]) && res.stored === 205) || J(st.registered.map(r => r.files.length));
  });
  await check('ingest: a register refusal (role / branch) marks every row failed with its code, no upload', async () => {
    const { api, st } = fakeApi({ registerError: 'MRS_REQUIRED' });
    const res = await IQ.ingest([{ file: pdf('a.pdf') }], { api, orgId: ORG, via: 'drop' });
    return (res.failed === 1 && res.rows[0].reason === 'MRS_REQUIRED' && !st.uploads.length) || J(res.rows);
  });

  /* ================================================================== reading */
  await check('run: each queued item read ONCE with ai-extract doc_type archive, at most 3 at a time; readings saved unlinked (transaction_id null); results reported', async () => {
    const kinds = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment'];
    const { api, st } = fakeApi({ items: Array.from({ length: 10 }, () => ({})), answer: i => (i % 4 === 0 ? attachAnswer('fee_invoice') : readAnswer(kinds[i % 5])) });
    const states = [];
    const out = await IQ.run({ api, orgId: ORG, extractionRow: rowFn, onState: s => states.push(s.state) });
    const ai = st.calls.filter(c => c[0] === 'ai');
    return (out.state === 'done' && ai.length === 10 && ai.every(c => c[1] === 'archive') && st.maxInflight <= 3 && st.results.length === 10
      && st.saved.every(r => r.transaction_id === null) && st.saved.length === 10 - Math.floor(10 / 4) && st.items.every(i => i.state === 'ready' || i.state === 'attachment')
      && !st.calls.some(c => c[0] === 'ARCHIVE') && states[0] === 'running' && states[states.length - 1] === 'done') || J({ out, n: ai.length, max: st.maxInflight, calls: st.calls.filter(c => c[0] === 'ARCHIVE') });
  });
  await check('run: the reading result carries the Jeddah correction and the importer number into meta (the link key); a declaration keeps its stage', async () => {
    const { api, st } = fakeApi({ items: [{}], answer: () => readAnswer('customs_declaration') });
    await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const p = st.results[0][1];
    return (p.outcome === 'read' && p.kind === 'customs_declaration' && p.declaration_stage === 'prepared' && p.meta.importer_no === '700123'
      && p.meta.corrections[0].corrected === 'TST7654321' && !!p.extraction_id) || J(p);
  });
  await check('run: the payload keys sent to inbox_file_result ⊂ INBOX_RESULT_KEYS of supa.js ⊂ the keys the RPC accepts', async () => {
    const { api, st } = fakeApi({ items: [{}, {}, {}], answer: i => (i === 1 ? readAnswer('bill_of_lading') : i === 2 ? attachAnswer('other') : { error: 'MRS_AI_TOO_LARGE' }) });
    await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const m = /var INBOX_RESULT_KEYS = \[([^\]]+)\]/.exec(SUPA);
    const keys = m ? m[1].match(/'([^']+)'/g).map(s => s.slice(1, -1)) : [];
    const fnm = /FUNCTION public\.inbox_file_result[\s\S]*?only_keys\(p, ARRAY\[([^\]]+)\]/.exec(MIG);
    const rpc = fnm ? fnm[1].match(/'([^']+)'/g).map(s => s.slice(1, -1)) : [];
    const used = Array.from(new Set([].concat.apply([], st.results.map(r => Object.keys(r[1])))));
    return (keys.length && used.every(k => keys.includes(k)) && keys.every(k => rpc.includes(k))) || J({ used, keys, rpc });
  });
  await check('run: the claim shape of the migration (file_id = item id, kind only a read kind) is what the shared queue reads', () => {
    const fnm = /FUNCTION public\.inbox_claim[\s\S]*?END \$\$;/.exec(MIG);
    const b = fnm ? fnm[0] : '';
    return (/'file_id', u\.id/.test(b) && /'storage_path'/.test(b) && /'daily_remaining'/.test(b) && /'reason', 'budget'/.test(b) && /'reason', 'quota'/.test(b)
      && /interval '10 minutes'/.test(b) && /least\(v_n, v_left\)/.test(b)) || 'claim shape';
  });
  await check('run: never more at once than the day\'s remaining quota (2 left → ≤ 2 in flight, then paused quota with the rest still queued)', async () => {
    const { api, st } = fakeApi({ remaining: 2, items: Array.from({ length: 6 }, () => ({})), answer: () => readAnswer('bill_of_lading') });
    const out = await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    return (out.state === 'paused' && out.reason === 'quota' && st.maxInflight <= 2 && st.calls.filter(c => c[0] === 'ai').length === 2
      && st.items.filter(i => i.state === 'queued').length === 4) || J({ out, max: st.maxInflight, s: st.items.map(i => i.state) });
  });
  await check('run: the daily cap from ai-extract → the item back to the queue (daily_cap), run paused quota; the budget → paused budget; nothing lost', async () => {
    const a = fakeApi({ items: Array.from({ length: 5 }, () => ({})), answer: i => (i >= 2 ? { error: 'MRS_AI_DAILY_CAP' } : readAnswer('bill_of_lading')) });
    const oa = await IQ.run({ api: a.api, orgId: ORG, extractionRow: rowFn });
    const b = fakeApi({ items: [{}, {}], answer: () => ({ error: 'MRS_AI_BUDGET' }) });
    const ob = await IQ.run({ api: b.api, orgId: ORG, extractionRow: rowFn });
    const lost = a.st.items.filter(i => !['ready', 'queued'].includes(i.state)).length;
    return (oa.state === 'paused' && oa.reason === 'quota' && lost === 0 && a.st.results.some(r => r[1].error_code === 'daily_cap')
      && ob.state === 'paused' && ob.reason === 'budget' && b.st.items.every(i => i.state === 'queued')) || J({ oa, ob, s: a.st.items.map(i => i.state) });
  });
  await check('run: a claim that answers reason budget / quota (server side) pauses the run without any AI call', async () => {
    const a = fakeApi({ budget: 0, items: [{}] }), b = fakeApi({ remaining: 0, items: [{}] });
    const oa = await IQ.run({ api: a.api, orgId: ORG, extractionRow: rowFn }), ob = await IQ.run({ api: b.api, orgId: ORG, extractionRow: rowFn });
    return (oa.state === 'paused' && oa.reason === 'budget' && ob.state === 'paused' && ob.reason === 'quota'
      && !a.st.calls.some(c => c[0] === 'ai') && !b.st.calls.some(c => c[0] === 'ai')) || J([oa, ob]);
  });
  await check('run: an edge answer reused:true is never saved again and costs no quota (the earlier reading id is reported)', async () => {
    const reused = readAnswer('bill_of_lading', { reused: true, extraction_id: uid('d', 77) });
    const { api, st } = fakeApi({ remaining: 5, items: [{}], answer: () => reused });
    await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    return (!st.saved.length && st.results[0][1].extraction_id === uid('d', 77) && st.results[0][1].reused === true && st.remaining === 5) || J(st.results);
  });
  await check('run: a staff kind (claim kind) is sent as archiveKind (the reader skips step 1); unsupported media fails without an AI call', async () => {
    const { api, st } = fakeApi({ items: [{ kind: 'customs_declaration' }, { mime: 'image/heic', name: 'x.heic' }], answer: () => readAnswer('customs_declaration') });
    await IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const ai = st.calls.filter(c => c[0] === 'ai');
    const heic = st.results.find(r => r[0] === uid('f', 1));
    return (ai.length === 1 && ai[0][2] === 'customs_declaration' && heic && heic[1].error_code === 'unsupported_media') || J({ ai, r: st.results });
  });
  await check('run: the reading service unavailable / signed out → stopped WITHOUT reporting (the lease expires, re-queued); a read failure → failed + retryItem re-queues and reads', async () => {
    const a = fakeApi({ items: [{}, {}], answer: () => ({ error: 'MRS_AI_UNAVAILABLE' }) });
    const oa = await IQ.run({ api: a.api, orgId: ORG, extractionRow: rowFn });
    let n = 0;
    const b = fakeApi({ items: [{}], answer: () => (++n === 1 ? { error: 'MRS_AI_TOO_LARGE' } : readAnswer('bill_of_lading')) });
    await IQ.run({ api: b.api, orgId: ORG, extractionRow: rowFn });
    const failed = b.st.items[0].state;
    await IQ.retryItem(b.st.items[0].id, { api: b.api, orgId: ORG, extractionRow: rowFn });
    await new Promise(r => setTimeout(r, 40));
    return (oa.state === 'stopped' && !a.st.results.length && failed === 'failed' && b.st.calls.some(c => c[0] === 'retry') && b.st.items[0].state === 'ready') || J({ oa, failed, s: b.st.items[0].state });
  });
  await check('run: the inbox run and an archive run are independent (stop() of one leaves the other; isRunning per key)', async () => {
    const inbox = fakeApi({ items: Array.from({ length: 6 }, () => ({})), answer: () => readAnswer('bill_of_lading') });
    const pi = IQ.run({ api: inbox.api, orgId: ORG, extractionRow: rowFn });
    const running = IQ.isRunning({ orgId: ORG }) && !AQ.isRunning();
    await AQ.stop();                      // the archive stop: no archive run, the inbox keeps going
    const still = IQ.isRunning({ orgId: ORG });
    await IQ.stop({ orgId: ORG });
    const oi = await pi;
    return (running && still && oi.state === 'stopped' && oi.reason === 'staff' && !IQ.isRunning({ orgId: ORG }) && !inbox.st.calls.some(c => c[0] === 'ARCHIVE')) || J({ running, still, oi });
  });
  await check('run: a second run() call while one runs returns the same run (one reader per page)', async () => {
    const { api, st } = fakeApi({ items: Array.from({ length: 4 }, () => ({})), answer: () => readAnswer('bill_of_lading') });
    const p1 = IQ.run({ api, orgId: ORG, extractionRow: rowFn }), p2 = IQ.run({ api, orgId: ORG, extractionRow: rowFn });
    const [a, b] = await Promise.all([p1, p2]);
    return (p1 === p2 && a.done === 4 && st.calls.filter(c => c[0] === 'ai').length === 4) || J([a, b]);
  });

  /* ================================================================== the unchanged reading request */
  await check('ai-extract: the archive request the inbox sends is valid as-is (no transaction; archive_kind only a read kind) — no edge change', () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2]).toString('base64');
    const body = k => Object.assign({ org_id: ORG, doc_type: 'archive', lang: 'ar', prompt_version: 'ai-doc-v3', file: { media_type: 'image/png', data_b64: PNG } }, k || {});
    const ok = (b) => { try { X.validateRequest(b); return true; } catch (e) { return e.code || 'err'; } };
    return (ok(body()) === true && ok(body({ archive_kind: 'customs_declaration' })) === true && ok(body({ archive_kind: 'fee_invoice' })) !== true
      && ok(body({ transaction_id: '0b5e0000-0000-4000-8000-0000000000aa' })) !== true) || J([ok(body()), ok(body({ archive_kind: 'fee_invoice' }))]);
  });

  /* ================================================================== source rules */
  await check('inbox-queue.js: ES5, no innerHTML, no Arabic outside comments, exports window.MarsaInboxQueue; arc-queue adapter keeps the archive default; no network', () => {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'inbox', 'inbox-queue.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const arc = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'arc', 'arc-queue.js'), 'utf8');
    return (!/=>|`|^\s*(let|const)\s/m.test(src) && !/innerHTML/.test(src) && !/[؀-ۿ]/.test(code) && /window\.MarsaInboxQueue = OUT/.test(src)
      && /API\.archiveRegisterFiles\(scope, files\)/.test(arc) && /opts\.adapter/.test(arc) && fetchCalls === 0) || 'source rules';
  });

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  if (nFail) console.log('FAILURES:\n  ' + fails.join('\n  '));
  process.exit(nFail ? 1 : 0);
})();
