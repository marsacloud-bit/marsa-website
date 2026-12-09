#!/usr/bin/env node
/*
  Marsa (مرسى) — owner phase 7 «إدخال المعاملات المنتهية» (job B, the reading and the queue worker): the archive request of
  the ai-extract Edge Function (supabase/functions/ai-extract/extract.js + handler.js: ONE request per file, two model
  steps — page classification, then the existing per-type reading of a read kind — one reservation, one settle; the
  Jeddah reversal correction of a prepared declaration; reuse of a saved reading of the same bytes) and the page-driven
  reading queue (assets/js/arc/arc-queue.js: store first, then read; at most 3 at a time and never above the day's quota;
  pause on the daily cap / budget; nothing lost).
  LOCAL TESTS ONLY. No network (fetch throws), no AI provider (fake SDK client / fake API), no Daftra, no database.

  usage:
    NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/archive-intake-reading-tests.js [/path/to/marsa-website] [--quiet]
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
const H = require(path.join(FN, 'handler.js'));
const Q = require(path.join(ROOT, 'assets', 'js', 'arc', 'arc-queue.js'));

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in archive-intake-reading-tests'); };

let nPass = 0, nFail = 0;
const fails = [];
const J = x => JSON.stringify(x);
async function check(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { nPass++; if (!QUIET) console.log('ok    ' + name); }
  else { nFail++; fails.push(name); console.log('FAIL  ' + name + (r === false ? '' : '  → ' + String(r).slice(0, 600))); }
}

const ORG = '0b5e0000-0000-4000-8000-000000000001', USER = 'a1d00000-0000-4000-8000-000000000002', RES = 'c0de0000-0000-4000-8000-000000000001';
const TX = '0b5e0000-0000-4000-8000-0000000000aa';
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8]).toString('base64');
const SHA = crypto.createHash('sha256').update(Buffer.from(PNG_B64, 'base64')).digest('hex');
const bodyOf = o => Object.assign({ org_id: ORG, doc_type: 'archive', lang: 'ar', prompt_version: 'ai-doc-v3', file: { media_type: 'image/png', data_b64: PNG_B64 } }, o || {});
const vr = b => { try { return X.validateRequest(b); } catch (e) { return e.code + ':' + e.status; } };

// fake test numbers only (TSTU… / TESTBL… / TST…): ISO 6346 check digits computed here
const ctr = s10 => s10 + String(X.iso6346CheckDigit(s10));
const C1 = ctr('TSTU765432'), C2 = ctr('TSTU123456');
const C1_REV = C1.slice(4) + ' ' + C1.slice(0, 4);      // the Jeddah print: '7654320 TSTU'
const C2_REV = C2.slice(4) + C2.slice(0, 4);

/* ------------------------------------------------------------------ fake answers */
const f = (name, value, confidence) => ({ name, value, confidence: confidence == null ? 0.95 : confidence, page: 1, document: 'customs_declaration' });
const classifyAnswer = o => Object.assign({ doc_kind: 'customs_declaration', page_types: [{ page: 2, kind: 'customs_declaration' }, { page: 1, kind: 'customs_declaration' }],
  declaration_stage: 'prepared', port_hint: 'JEDDAH ISLAMIC PORT', confidence: 0.97, warnings: [] }, o || {});
const declAnswer = o => Object.assign({ doc_type: 'customs_declaration', detected_documents: ['customs_declaration'],
  fields: [f('declaration_number', '3001234'), f('declaration_type', 'استيراد'), f('bl_number', '7654321TST'), f('container_numbers', C1_REV),
    f('container_numbers', C2), f('invoice_type', 'F&C'), f('importer_no', '٧٠٠١٢٣'), f('port_of_discharge', 'JEDDAH ISLAMIC PORT'),
    f('declaration_date_hijri', '1448/05/10'), f('total', '765'), f('currency', 'USD')],
  line_items: [], containers: [{ container_number: C2_REV, seal_number: '', size_type: '40HC', packages_count: null, net_weight: null, gross_weight: null }],
  warnings: [], declaration: { declaration_type_evidence: 'بيان استيراد', bl_candidates: ['7654321TST', 'TST7654321'], bl_rtl_affected: true } }, o || {});
const invoiceAnswer = () => ({ doc_type: 'commercial_invoice', detected_documents: ['commercial_invoice'],
  fields: [{ name: 'invoice_number', value: 'INV-7', confidence: 0.9, page: 1 }, { name: 'invoice_type', value: 'COMMERCIAL INVOICE', confidence: 0.9, page: 1 },
    { name: 'importer_no', value: '700123', confidence: 0.9, page: 1 }, { name: 'bl_number', value: 'TESTBL0001', confidence: 0.9, page: 1 }],
  line_items: [], containers: [], warnings: [] });
const cardAnswer = o => Object.assign({ doc_type: 'appointment_ticket', document_title: 'Appointment', invoice_signals: [],
  fields: [{ name: 'appointment_booking_ref', value: 'TAS12345678', confidence: 0.95, page: 1 }, { name: 'appointment_at', value: '2026-10-05T09:30', confidence: 0.95, page: 1 },
    { name: 'container_numbers', value: C1, confidence: 0.95, page: 1 }, { name: 'appointment_movement_type', value: 'full exit', confidence: 0.9, page: 1 }],
  entry: null, exit: { location: 'JEDDAH', bl_number: 'TESTBL0001', declaration_number: '3001234', container_number: C1, cargo_type: 'FCL', purpose: 'delivery' },
  port: 'JEDDAH ISLAMIC PORT', warnings: [] }, o || {});

/* ------------------------------------------------------------------ handler harness (fake clients, no network) */
async function runHandler(o) {
  o = o || {};
  const log = { calls: [], rpc: [], lines: [], from: [] };
  const rows = o.rows || [];
  const q = { select() { return q; }, eq(k, v) { log.from.push([k, v]); return q; }, is() { return q; }, order() { return q; },
    limit() { return Promise.resolve({ data: rows, error: null }); }, maybeSingle() { return Promise.resolve({ data: { id: 'x' }, error: null }); } };
  const userDb = { auth: { getUser: () => Promise.resolve({ data: { user: { id: USER } }, error: null }) },
    rpc: name => Promise.resolve(name === 'ai_access' ? { data: { can_use: true }, error: null } : { data: null, error: { message: 'x' } }), from: () => q };
  const svc = { rpc: (name, a) => { log.rpc.push([name, a]);
    if (name === 'ai_reserve' && o.reserveError) return Promise.resolve({ data: null, error: { message: o.reserveError } });
    return Promise.resolve(name === 'ai_reserve' ? { data: RES, error: null } : name === 'ai_settle' ? { data: { cost_usd: 0.05 }, error: null } : { data: true, error: null }); } };
  const answers = (o.answers || []).slice();
  const claude = { beta: { messages: { stream: params => { log.calls.push(params);
    const a = answers.shift();
    if (a && a.__fail) { const e = new Error('x'); e.status = a.__fail; return { finalMessage: () => Promise.reject(e) }; }
    const text = a && a.__raw != null ? a.__raw : JSON.stringify(a);
    return { finalMessage: () => Promise.resolve({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1000, output_tokens: 200 },
      content: [{ type: 'text', text }] }) }; } } } };
  const body = bodyOf(o.body);
  Object.keys(body).forEach(k => { if (body[k] === undefined) delete body[k]; });
  const raw = JSON.stringify(body);
  const req = { method: 'POST', headers: { get: h => (h === 'authorization' ? 'Bearer user-token' : h === 'content-length' ? String(raw.length) : null) },
    body: { getReader() { let done = false; return { read: () => Promise.resolve(done ? { done: true } : (done = true, { done: false, value: new TextEncoder().encode(raw) })), cancel: () => Promise.resolve() }; } } };
  const res = await H.handleRequest(req, { configured: true, isAnonKey: () => false, userClient: () => userDb, serviceClient: () => svc, modelConfigured: true,
    claudeClient: () => claude, now: () => 1000, sdk: {}, log: t => log.lines.push(t), X });
  const names = log.rpc.map(r => r[0]);
  return { res, body: res.body ? JSON.parse(res.body) : null, log, names, settle: (log.rpc.find(r => r[0] === 'ai_settle') || [])[1] };
}

/* ------------------------------------------------------------------ fake API for the queue */
function fakeApi(o) {
  o = o || {};
  const st = { files: [], calls: [], inflight: 0, maxInflight: 0, remaining: o.remaining == null ? 1000 : o.remaining, regroups: 0, saved: [], results: [],
    uploads: 0, paused: null, ext: 0 };
  const okR = d => Promise.resolve({ data: d, error: null });
  const errR = (code, field) => Promise.resolve({ data: null, error: { code, field: field || null, message: code } });
  const tick = () => new Promise(r => setTimeout(r, 2));
  (o.files || []).forEach((x, i) => st.files.push(Object.assign({ file_id: 'f0000000-0000-4000-8000-' + String(i).padStart(12, '0'), storage_path: ORG + '/a_b/f' + i + '/x.pdf',
    name: 'file' + i + '.pdf', mime: 'application/pdf', sha256: String(i).padStart(64, 'a'), size_bytes: 10, state: 'queued' }, x)));
  const api = {
    util: { sha256Hex: file => Promise.resolve(crypto.createHash('sha256').update(String(file.name) + ':' + String(file.body || '')).digest('hex')) },
    archiveRegisterFiles: (batch, files) => { st.calls.push(['register', files.length]); if (o.registerError) return errR(o.registerError);
      return okR(files.map((x, i) => {
        const r = (o.register || {})[x.name] || {};
        return { client_key: x.client_key, file_id: 'e0000000-0000-4000-8000-' + String(st.ext++).padStart(12, '0'), storage_path: ORG + '/a_x/' + i + '/' + x.name,
          state: r.state || 'registered', stored: !!r.stored, dup_of: null, reused: null, kind_hint: x.kind_hint || null };
      })); },
    archiveUploadBytes: (p, file) => { st.calls.push(['upload', file.name]); st.uploads++;
      const plan = (o.uploadFail || {})[file.name];
      if (plan && plan.n > 0) { plan.n--; return errR(plan.code || 'UNKNOWN'); }
      if (plan && plan.exists) return Promise.resolve({ data: null, error: { code: 'UNKNOWN', raw: { message: 'The resource already exists', statusCode: '409' } } });
      return okR({ path: p }); },
    archiveMarkStored: id => { st.calls.push(['mark', id]); return okR({ id, state: 'queued' }); },
    archiveClaim: (batch, n) => { st.calls.push(['claim', n]);
      if (o.claimError) return errR(o.claimError, o.claimField);
      if (st.paused) return errR('MRS_ARCHIVE_PAUSED', st.paused);
      const left = st.remaining;
      const take = st.files.filter(x => x.state === 'queued').slice(0, Math.max(0, Math.min(n, left)));
      take.forEach(x => { x.state = 'reading'; });
      return okR({ files: take.map(x => ({ file_id: x.file_id, storage_path: x.storage_path, name: x.name, mime: x.mime, sha256: x.sha256, size_bytes: x.size_bytes, kind: x.kind || null })), daily_remaining: left }); },
    archiveFileBlob: p => okR(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2D, 1, 2, 3])),
    aiExtract: async req => {
      st.calls.push(['ai', req.docType]);
      const idx = st.aiN = (st.aiN || 0) + 1;
      const a = typeof o.answer === 'function' ? o.answer(idx, req) : null;
      // the reservation is counted when the request starts (ai_reserve), like the server's daily count
      if (a && a.error === 'MRS_AI_DAILY_CAP') st.remaining = 0;
      else if (!(a && a.data && a.data.reused) && !(a && a.error)) st.remaining = Math.max(0, st.remaining - 1);
      st.inflight++; st.maxInflight = Math.max(st.maxInflight, st.inflight);
      await tick(); await tick();
      st.inflight--;
      if (a && a.error) return { data: null, error: { code: a.error, field: a.field || null } };
      return { data: a ? a.data : null, error: null };
    },
    saveExtraction: row => { st.calls.push(['save', row.doc_type]); st.saved.push(row);
      if (o.saveDup) return errR('MRS_EXTRACTION_DUPLICATE');
      return okR({ id: 'd0000000-0000-4000-8000-' + String(st.saved.length).padStart(12, '0') }); },
    findExtractionBySource: q => { st.calls.push(['find', q.sha256]); return okR({ id: 'd0000000-0000-4000-8000-00000000ffff', doc_type: o.findKind || 'bill_of_lading' }); },
    archiveFileResult: (id, p) => { st.calls.push(['result', id, p.outcome]); st.results.push([id, p]);
      const x = st.files.find(y => y.file_id === id);
      if (x) {
        if (p.outcome === 'failed' && (p.error_code === 'daily_cap' || p.error_code === 'budget')) { x.state = 'queued'; st.paused = p.error_code === 'daily_cap' ? 'quota' : 'budget'; }
        else x.state = p.outcome === 'failed' ? 'failed' : 'read';
      }
      return okR({ file: { id }, progress: { files: { total: st.files.length } } }); },
    archiveRegroup: () => { st.regroups++; st.calls.push(['regroup']); return okR({ groups: { total: 1 } }); },
    archivePause: () => { st.paused = 'staff'; return okR({ status: 'paused' }); }
  };
  return { api, st };
}
const readAnswer = (kind, o) => ({ data: Object.assign({ usage_id: 'c0de0000-0000-4000-8000-0000000000' + String(Math.floor(Math.random() * 90) + 10),
  engine: 'claude-opus-5-5', fields: [], extracted_fields: { bl_number: 'TESTBL0001' }, line_items: [], ai_detail: { prompt_version: 'ai-doc-v3' },
  raw_text: 'x', mean_confidence: 90, reused: false, extraction_id: null,
  archive: { kind, read: true, read_type: kind, page_types: [{ page: 1, kind }], declaration_stage: kind === 'customs_declaration' ? 'prepared' : null,
    port_hint: null, importer_no: null, corrections: [], warnings: [] } }, o || {}) });
const attachAnswer = kind => ({ data: { usage_id: RES, archive: { kind, read: false, read_type: null, page_types: [{ page: 1, kind }], declaration_stage: null,
  port_hint: null, importer_no: null, corrections: [], warnings: [] }, reused: false } });
const rowFn = o => ({ doc_type: o.docType, source_sha256: o.sha256, source_name: o.file.name, ai_usage_id: o.res.usage_id, extracted_fields: o.res.extracted_fields });

(async function main() {
  /* ================================================================== extract.js */
  await check('exports: archive is a v3 doc type only; ALL_KEYS_V3 = 68 keys ending with invoice_type, importer_no (= app.extraction_field_keys of 20261220000100)', () =>
    (X.DOC_TYPES_V3.includes('archive') && !X.DOC_TYPES.includes('archive') && X.ALL_KEYS_V3.length === 68
      && J(X.ALL_KEYS_V3.slice(-2)) === J(['invoice_type', 'importer_no']) && J(X.ALL_KEYS_V3.slice(0, 66)) === J(X.SHIP_KEYS_V3.concat(X.APPT_KEYS, X.EIR_KEYS))
      && !X.KEYS_FOR_V3.customs_declaration.includes('importer_no') && !X.KEYS_FOR_V3.commercial_invoice.includes('invoice_type')) || 'exports');
  await check('migration parity: the 2 new keys are in app.extraction_field_keys of 20261220000100; archive_read_kind = ARCHIVE_READ_DOC_KINDS', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '20261220000100_tx_archive_entry.sql'), 'utf8');
    const kinds = [...sql.matchAll(/\('archive_read_kind', '([a-z_]+)'/g)].map(m => m[1]);
    return (/'invoice_type','importer_no'\]/.test(sql) && J(kinds.slice().sort()) === J(X.ARCHIVE_READ_DOC_KINDS.slice().sort())) || J(kinds);
  });
  await check('validateRequest: archive needs ai-doc-v3, no transaction (a transaction → bad_request), never quick', () => {
    const r = [vr(bodyOf()).doc_type, vr(bodyOf({ prompt_version: 'ai-doc-v2' })), vr(bodyOf({ transaction_id: TX })), vr(bodyOf({ reading_mode: 'quick' })),
      vr(bodyOf({ reading_mode: 'archive' })), vr(bodyOf()).transaction_id];
    return J(r) === J(['archive', 'bad_request:400', 'bad_request:400', 'bad_request:400', 'bad_request:400', null]) || J(r);
  });
  await check('appointment_ticket outside the archive still needs a transaction (transaction_required)', () =>
    vr(bodyOf({ doc_type: 'appointment_ticket' })) === 'transaction_required:400' || vr(bodyOf({ doc_type: 'appointment_ticket' })));
  await check('keysFor: archive mode adds invoice_type (invoice, declaration) and importer_no (declaration); other types and the full mode unchanged', () => {
    const k = (t, m) => X.keysFor(t, 'ai-doc-v3', m);
    return (J(k('commercial_invoice', 'archive')) === J(X.KEYS_FOR_V3.commercial_invoice.concat(['invoice_type']))
      && J(k('customs_declaration', 'archive')) === J(X.KEYS_FOR_V3.customs_declaration.concat(['invoice_type', 'importer_no']))
      && J(k('bill_of_lading', 'archive')) === J(X.KEYS_FOR_V3.bill_of_lading) && J(k('packing_list', 'archive')) === J(X.KEYS_FOR_V3.packing_list)
      && J(k('customs_declaration', 'full')) === J(X.KEYS_FOR_V3.customs_declaration) && J(k('customs_declaration')) === J(X.KEYS_FOR_V3.customs_declaration)) || 'keys';
  });
  await check('the step-2 request = the per-type template (same system prompt, rules) with the 2 keys in the schema enum and the prompt; a full request has neither', () => {
    const v = X.validateRequest(bodyOf({ doc_type: 'customs_declaration' }));
    const full = X.buildRequest(v), arc = X.buildRequest(X.archiveReadRequest(Object.assign({}, v), 'customs_declaration'));
    const en = p => p.output_config.format.schema.properties.fields.items.properties.name.enum;
    const txt = p => p.messages[0].content[1].text;
    return (full.system === arc.system && arc.system === X.SYSTEM_V3 && !en(full).includes('importer_no') && en(arc).includes('importer_no') && en(arc).includes('invoice_type')
      && /importer_no: the importer number in Fasah/.test(txt(arc)) && !/importer_no/.test(txt(full)) && /bl_candidates/.test(txt(arc))
      && arc.max_tokens === full.max_tokens && arc.messages[0].content[0].source.data === PNG_B64) || 'request';
  });
  await check('the step-2 card request (appointment_ticket) is the ops template with no transaction', () => {
    const v = X.validateRequest(bodyOf());
    const p = X.buildRequest(X.archiveReadRequest(v, 'appointment_ticket'));
    return (p.system === X.SYSTEM_OPS && p.max_tokens === X.MAX_TOKENS && J(p.output_config.format.schema.properties.fields.items.properties.name.enum) === J(X.KEYS_FOR_V3.appointment_ticket)) || 'card';
  });
  await check('step 1 (classify): its own system prompt (the base rules + the 9 kinds), strict schema, short answer, effort low, the file first', () => {
    const p = X.buildRequestArchiveClassify(X.validateRequest(bodyOf({ lang: 'en' })));
    const sc = p.output_config.format.schema;
    return (p.system === X.SYSTEM_ARCHIVE && p.system.startsWith(X.SYSTEM) && p.max_tokens === 4000 && p.output_config.effort === 'low' && p.model === X.MODEL
      && J(sc.required) === J(['doc_kind', 'page_types', 'declaration_stage', 'port_hint', 'confidence', 'warnings']) && sc.additionalProperties === false
      && J(sc.properties.doc_kind.enum) === J(X.ARCHIVE_KINDS) && X.ARCHIVE_KINDS.length === 9 && J(sc.properties.declaration_stage.enum) === J(['prepared', 'final', 'unknown'])
      && p.messages[0].content[0].type === 'image' && /English/.test(p.messages[0].content[1].text) && /never by the file name/.test(p.system)
      && /prepared = the preliminary declaration/.test(p.system) && J(p.betas) === J(X.BETAS)) || J(sc.required);
  });
  await check('answerOf(archive): a valid classification passes; an unknown kind / a bad page / a wrong stage / a v2 answer → null', () => {
    const ok = X.answerOf(J(classifyAnswer()), 'ai-doc-v3', 'archive');
    const bad = [classifyAnswer({ doc_kind: 'passport' }), classifyAnswer({ page_types: [{ page: 'x', kind: 'other' }] }), classifyAnswer({ declaration_stage: 'draft' }),
      classifyAnswer({ confidence: 'high' }), classifyAnswer({ warnings: [1] })].map(a => X.answerOf(J(a), 'ai-doc-v3', 'archive'));
    return (ok && ok.doc_kind === 'customs_declaration' && bad.every(x => x === null) && X.answerOf(J(classifyAnswer()), 'ai-doc-v2', 'archive') === null) || J(bad);
  });
  await check('archiveClassifyPost: pages sorted / deduped, mixed file flagged, stage only for a declaration, the final declaration flagged, port trimmed', () => {
    const a = X.archiveClassifyPost(classifyAnswer({ page_types: [{ page: 3, kind: 'packing_list' }, { page: 1, kind: 'bill_of_lading' }, { page: 1, kind: 'other' }, { page: 0, kind: 'other' }], doc_kind: 'bill_of_lading', declaration_stage: 'final', port_hint: '  JEDDAH   PORT ' }));
    const b = X.archiveClassifyPost(classifyAnswer({ declaration_stage: 'final' }));
    const c = X.archiveClassifyPost(classifyAnswer({ declaration_stage: 'unknown', port_hint: '' }));
    return (J(a.page_types) === J([{ page: 1, kind: 'bill_of_lading' }, { page: 3, kind: 'packing_list' }]) && a.mixed === true && a.declaration_stage === null
      && J(a.warnings) === J(['mixed_file']) && a.port_hint === 'JEDDAH PORT' && b.declaration_stage === 'final' && J(b.warnings) === J(['final_declaration'])
      && c.declaration_stage === null && c.port_hint === null && c.confidence === 0.97) || J([a, b, c]);
  });
  await check('archiveReadType: the 5 read kinds → their template; a final declaration and the unread kinds → not read', () => {
    const t = (k, s) => X.archiveReadType({ kind: k, declaration_stage: s || null });
    const r = X.ARCHIVE_KINDS.map(k => t(k)).concat([t('customs_declaration', 'final'), t('customs_declaration', 'prepared')]);
    return J(r) === J(['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment_ticket', null, null, null, null, null, 'customs_declaration']) || J(r);
  });
  await check('Jeddah container: the reversed print is swapped only when the result passes ISO 6346; a correct number is never changed', () => {
    const badCd = C1.slice(0, 10) + String((Number(C1[10]) + 1) % 10);
    const r = [X.unreverseContainer(C1_REV), X.unreverseContainer(C2_REV), X.unreverseContainer(C1), X.unreverseContainer(badCd.slice(4) + badCd.slice(0, 4)),
      X.unreverseContainer('٧٦٥٤٣٢' + C1[10] + ' TSTU'), X.unreverseContainer('‎' + C1_REV)];
    return J(r) === J([C1, C2, '', '', C1, C1]) || J(r);
  });
  await check('Jeddah B/L: the token swap / the reversed characters are taken only when listed in bl_candidates', () => {
    const r = [X.unreverseBl('7654321TST', ['7654321TST', 'TST7654321']), X.unreverseBl('7654321TST', ['7654321TST']),
      X.unreverseBl('1000LBTSET', ['TESTBL0001']), X.unreverseBl('TST7654321', ['TST7654321', '7654321TST']), X.unreverseBl('', ['x'])];
    return J(r) === J(['TST7654321', '', 'TESTBL0001', '', '']) || J(r);
  });
  await check('Jeddah invoice type: reversed characters / word order corrected to a known word; a known or unknown word is kept', () => {
    const r = ['F&C', 'FIC', 'BOF', 'INVOICE COMMERCIAL', 'LAICREMMOC', 'C&F', 'CIF', 'XYZ', 'فاتورة'].map(X.unreverseInvoiceType);
    return J(r) === J(['C&F', 'CIF', 'FOB', 'COMMERCIAL INVOICE', 'COMMERCIAL', '', '', '', '']) || J(r);
  });
  await check('jeddahFixRaw: a Jeddah customs declaration that is not final (prepared, or stage unknown); the input is never changed; corrections list the printed values', () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const d = declAnswer(), before = J(d);
    const fx = X.jeddahFixRaw(d, cls, 'customs_declaration');
    const none = [X.jeddahFixRaw(d, Object.assign({}, cls, { declaration_stage: 'final' }), 'customs_declaration'),
      X.jeddahFixRaw(declAnswer({ fields: declAnswer().fields.filter(x => x.name !== 'port_of_discharge'), declaration: { bl_candidates: ['TST7654321'], bl_rtl_affected: false } }),
        Object.assign({}, cls, { port_hint: 'DAMMAM' }), 'customs_declaration'),
      X.jeddahFixRaw(d, cls, 'commercial_invoice')].map(x => x.corrections.length);
    const fields = {};
    fx.data.fields.forEach(x => { (fields[x.name] = fields[x.name] || []).push(x.value); });
    const rules = fx.corrections.map(c => c.field + ':' + c.printed + '>' + c.corrected).sort();
    const unknown = X.jeddahFixRaw(d, Object.assign({}, cls, { declaration_stage: null }), 'customs_declaration').corrections.length;
    // a value that is valid as printed is never changed, whatever the stage
    const okVals = X.jeddahFixRaw(declAnswer({ fields: declAnswer().fields.map(x => x.name === 'bl_number' ? Object.assign({}, x, { value: 'TST7654321' }) : x) }),
      Object.assign({}, cls, { declaration_stage: null }), 'customs_declaration').corrections.filter(c => c.field === 'bl_number').length;
    return (J(d) === before && J(none) === J([0, 0, 0]) && unknown === 4 && okVals === 0 && fields.bl_number[0] === 'TST7654321' && fields.invoice_type[0] === 'C&F'
      && J(fields.container_numbers) === J([C1, C2]) && fx.data.containers[0].container_number === C2
      && J(rules) === J(['bl_number:7654321TST>TST7654321', 'containers:' + C1_REV + '>' + C1, 'containers:' + C2_REV + '>' + C2, 'invoice_type:F&C>C&F'].sort())) || J({ none, rules, fields });
  });
  await check('the Jeddah hint: port_hint, else the port of discharge read, else the model\'s RTL flag', () => {
    const r = [X.isJeddah({ port_hint: 'ميناء جدة الإسلامي' }, {}), X.isJeddah({ port_hint: 'SAJED' }, {}), X.isJeddah({ port_hint: null }, { fields: [{ name: 'port_of_discharge', value: 'Jeddah' }] }),
      X.isJeddah({}, { declaration: { bl_rtl_affected: true } }), X.isJeddah({ port_hint: 'DAMMAM' }, { fields: [] }), X.isJeddah({ port_hint: 'KING ABDULAZIZ PORT DAMMAM' }, {})];
    return J(r) === J([true, true, true, true, false, false]) || J(r);
  });
  await check('step 2 end to end (fix → postProcess archive → marks): corrected values pass the normal checks; importer_no 0-9; jeddah_fixed_* warnings saved in ai_detail', () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const fx = X.jeddahFixRaw(declAnswer(), cls, 'customs_declaration');
    const out = X.archiveMarkCorrections(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), fx.corrections);
    const ef = out.extracted_fields;
    const codes = out.ai_detail.warnings.filter(w => /^jeddah_fixed_/.test(w.code)).map(w => w.code).sort();
    const back = X.correctionsOf(out.ai_detail).map(c => c.field + ':' + c.printed + '>' + c.corrected).sort();
    const info = X.archiveInfo(cls, out, fx.corrections);
    return (ef.bl_number === 'TST7654321' && ef.container_numbers === C1 + ', ' + C2 && ef.invoice_type === 'C&F' && ef.importer_no === '700123'
      && out.kind === 'customs_declaration' && out.containers.map(c => c.container_number).join() === C2
      && !out.warnings.some(w => w.code === 'container_check_digit')
      && J(codes) === J(['jeddah_fixed_bl', 'jeddah_fixed_container', 'jeddah_fixed_container', 'jeddah_fixed_invoice_type'])
      && J(back) === J(fx.corrections.map(c => c.field + ':' + c.printed + '>' + c.corrected).sort()) && /صُحّح|Jeddah reversed value corrected/.test(out.raw_text)
      && info.read === true && info.kind === 'customs_declaration' && info.declaration_stage === 'prepared' && info.importer_no === '700123'
      && J(info.warnings) === J(['jeddah_fixed_bl', 'jeddah_fixed_container', 'jeddah_fixed_invoice_type']) && info.corrections.length === 4) || J({ ef, codes, back, info });
  });
  await check('ai_detail stays within app.extraction_detail_ok (no new key; ≤ 60 warnings) and extracted_fields keys ⊂ ALL_KEYS_V3', () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const fx = X.jeddahFixRaw(declAnswer(), cls, 'customs_declaration');
    const out = X.archiveMarkCorrections(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), fx.corrections);
    const allowed = ['prompt_version', 'detected_type', 'detected_documents', 'doc_type', 'containers', 'fields', 'warnings', 'declaration', 'appointment', 'empty_return'];
    return (Object.keys(out.ai_detail).every(k => allowed.includes(k)) && out.ai_detail.warnings.length <= 60 && Object.keys(out.extracted_fields).every(k => X.ALL_KEYS_V3.includes(k))) || J(Object.keys(out.ai_detail));
  });
  await check('a non-Jeddah prepared declaration is read as printed (nothing corrected; the reversed container fails ISO 6346 as before)', () => {
    const cls = X.archiveClassifyPost(classifyAnswer({ port_hint: 'DAMMAM' }));
    const d = declAnswer({ fields: declAnswer().fields.filter(x => x.name !== 'port_of_discharge'), declaration: { bl_candidates: ['7654321TST', 'TST7654321'], bl_rtl_affected: false } });
    const fx = X.jeddahFixRaw(d, cls, 'customs_declaration');
    const out = X.archiveMarkCorrections(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), fx.corrections);
    return (fx.corrections.length === 0 && out.extracted_fields.bl_number === '7654321TST' && out.extracted_fields.invoice_type === 'F&C'
      && out.warnings.some(w => w.code === 'container_check_digit') && !out.warnings.some(w => /^jeddah_fixed/.test(w.code))) || J(out.extracted_fields);
  });
  await check('archiveFromRow: a saved reading → its kind, read flag, importer_no and the corrections from its warnings; an unread kind → not read', () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const fx = X.jeddahFixRaw(declAnswer(), cls, 'customs_declaration');
    const out = X.archiveMarkCorrections(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), fx.corrections);
    const a = X.archiveFromRow({ doc_type: 'customs_declaration', ai_detail: out.ai_detail, extracted_fields: out.extracted_fields });
    const b = X.archiveFromRow({ doc_type: 'appointment', ai_detail: {}, extracted_fields: {} });
    const c = X.archiveFromRow({ doc_type: 'operator_invoice', ai_detail: {}, extracted_fields: {} });
    return (a.read && a.kind === 'customs_declaration' && a.corrections.length === 4 && a.importer_no === '700123' && a.warnings[0] === 'reused'
      && b.read && b.read_type === 'appointment_ticket' && !c.read && c.read_type === null) || J([a, b, c]);
  });
  await check('archiveHoldUsd = the hold of step 1 + step 2 (≤ 50)', () => {
    const h = X.archiveHoldUsd('application/pdf', 2000000, 4);
    const e = X.estimateHoldUsd('application/pdf', 2000000, 4, 4000) + X.estimateHoldUsd('application/pdf', 2000000, 4, X.MAX_TOKENS_DOC);
    return Math.abs(h - e) < 0.0002 && X.archiveHoldUsd('application/pdf', 1e9, 600) <= 50 || J([h, e]);
  });

  /* ================================================================== handler.js */
  await check('handler: a prepared Jeddah declaration = 2 model calls (classify, then the declaration template), ONE reserve / bind / settle (tokens of both), corrected values + archive part', async () => {
    const r = await runHandler({ answers: [classifyAnswer(), declAnswer()] });
    const b = r.body, s = r.settle;
    const hold = (r.log.rpc.find(x => x[0] === 'ai_reserve') || [])[1];
    return (r.res.status === 200 && r.log.calls.length === 2 && r.log.calls[0].system === X.SYSTEM_ARCHIVE && r.log.calls[1].system === X.SYSTEM_V3
      && r.log.calls[1].output_config.format.schema.properties.fields.items.properties.name.enum.includes('importer_no')
      && J(r.names) === J(['ai_reserve', 'ai_bind_source', 'ai_settle']) && s.p_input_tokens === 2000 && s.p_output_tokens === 400 && s.p_status === 'ok'
      && Math.abs(hold.p_est_usd - X.archiveHoldUsd('image/png', 16, 1)) < 0.0002
      && b.doc_type === 'customs_declaration' && b.kind === 'customs_declaration' && b.usage_id === RES && b.source_sha256 === SHA && b.reused === false
      && b.extracted_fields.bl_number === 'TST7654321' && b.extracted_fields.invoice_type === 'C&F' && b.ai_detail && b.archive.read === true
      && b.archive.kind === 'customs_declaration' && b.archive.declaration_stage === 'prepared' && b.archive.port_hint === 'JEDDAH ISLAMIC PORT'
      && J(b.archive.page_types) === J([{ page: 1, kind: 'customs_declaration' }, { page: 2, kind: 'customs_declaration' }]) && b.archive.corrections.length === 4
      && b.transaction_id === null && b.tried.length === 2 && fetchCalls === 0) || J({ st: r.res.status, n: r.log.calls.length, names: r.names, s, b: b && b.archive });
  });
  await check('handler: an unread kind (fee invoice) = classify only (1 call), read:false, no fields to save, settled once', async () => {
    const r = await runHandler({ answers: [classifyAnswer({ doc_kind: 'fee_invoice', page_types: [{ page: 1, kind: 'fee_invoice' }], declaration_stage: 'unknown', port_hint: '' })] });
    const b = r.body;
    return (r.res.status === 200 && r.log.calls.length === 1 && J(r.names) === J(['ai_reserve', 'ai_bind_source', 'ai_settle']) && r.settle.p_status === 'ok'
      && b.doc_type === 'archive' && b.kind === 'fee_invoice' && b.archive.read === false && b.archive.kind === 'fee_invoice' && J(b.extracted_fields) === '{}'
      && b.ai_detail === null && b.usage_id === RES && b.extraction_id === null) || J({ n: r.log.calls.length, b });
  });
  await check('handler: a FINAL declaration is not read (1 call): stored as an attachment of kind customs_declaration with stage final', async () => {
    const r = await runHandler({ answers: [classifyAnswer({ declaration_stage: 'final' })] });
    const a = r.body && r.body.archive;
    return (r.log.calls.length === 1 && a && a.read === false && a.kind === 'customs_declaration' && a.declaration_stage === 'final' && a.warnings.includes('final_declaration')) || J(r.body);
  });
  await check('handler: an appointment card is read in the archive without a transaction (ops template); kind appointment', async () => {
    const r = await runHandler({ answers: [classifyAnswer({ doc_kind: 'appointment_ticket', page_types: [{ page: 1, kind: 'appointment_ticket' }], declaration_stage: 'unknown', port_hint: '' }), cardAnswer()] });
    const b = r.body;
    return (r.res.status === 200 && r.log.calls.length === 2 && r.log.calls[1].system === X.SYSTEM_OPS && b.kind === 'appointment' && b.archive.read === true
      && b.archive.kind === 'appointment' && b.appointment && b.extracted_fields.appointment_booking_ref === 'TAS12345678') || J({ st: r.res.status, b });
  });
  await check('handler: step 2 finds another document (an appointment invoice read as a card) → 200 read:false, kept as a fee_invoice attachment (no 422)', async () => {
    const r = await runHandler({ answers: [classifyAnswer({ doc_kind: 'appointment_ticket', declaration_stage: 'unknown', port_hint: '' }),
      cardAnswer({ doc_type: 'appointment_invoice', invoice_signals: ['VAT', 'TOTAL'], fields: [{ name: 'appointment_booking_ref', value: 'TAS1', confidence: 0.9, page: 1 }] })] });
    const a = r.body && r.body.archive;
    return (r.res.status === 200 && a && a.read === false && a.kind === 'fee_invoice' && a.warnings.includes('read_rejected') && r.names.filter(n => n === 'ai_settle').length === 1) || J({ st: r.res.status, body: r.body });
  });
  await check('handler: step 2 fails (bad output) → 200 with the kind / stage step 1 found, read:false, warning read_failed_step2 (step2_error); ONE settle that still counts the classify tokens; nothing to save', async () => {
    const r = await runHandler({ answers: [classifyAnswer(), { __raw: 'not json' }] });
    const a = r.body.archive;
    return (r.res.status === 200 && a.read === false && a.kind === 'customs_declaration' && a.declaration_stage === 'prepared' && a.warnings.includes('read_failed_step2')
      && a.step2_error === 'bad_output' && r.body.ai_detail === null && r.body.extraction_id === null
      && r.names.filter(n => n === 'ai_settle').length === 1 && r.settle.p_input_tokens === 2000 && r.settle.p_status === 'error' && r.log.calls.length === 2)
      || J({ st: r.res.status, b: r.body, s: r.settle });
  });
  await check('handler: a kind staff chose (archive_kind) skips step 1 — one model call, the per-type reading; archive_kind only for doc_type archive and a read kind', async () => {
    const r = await runHandler({ body: { archive_kind: 'customs_declaration' }, answers: [declAnswer()] });
    const bad = [() => X.validateRequest(Object.assign(bodyOf({}), { archive_kind: 'passport' })),
      () => X.validateRequest(Object.assign(bodyOf({}), { doc_type: 'bill_of_lading', archive_kind: 'bill_of_lading' }))].map(f => { try { f(); return 'ok'; } catch (e) { return e.code; } });
    const ok = X.validateRequest(Object.assign(bodyOf({}), { archive_kind: 'appointment' })).archive_kind;
    const a = r.body.archive;
    return (r.res.status === 200 && r.log.calls.length === 1 && a.read === true && a.kind === 'customs_declaration' && a.warnings.includes('forced_kind')
      && a.declaration_stage === null && J(bad) === J(['bad_request', 'bad_request']) && ok === 'appointment') || J({ st: r.res.status, n: r.log.calls.length, a, bad, ok });
  });
  await check('a declaration reading carries its stage as a server warning (archive_stage_prepared / _unknown), saved in ai_detail; a reused reading gives it back', async () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const fx = X.jeddahFixRaw(declAnswer(), cls, 'customs_declaration');
    const out = X.archiveMarkStage(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), cls, 'customs_declaration');
    const unk = X.archiveMarkStage(X.postProcess(declAnswer(), 'customs_declaration', 'ai-doc-v3', 'archive'), Object.assign({}, cls, { declaration_stage: null }), 'customs_declaration');
    const inv = X.archiveMarkStage({ warnings: [], ai_detail: { warnings: [] } }, cls, 'commercial_invoice');
    const back = X.archiveFromRow({ doc_type: 'customs_declaration', ai_detail: out.ai_detail, extracted_fields: {} });
    const backU = X.archiveFromRow({ doc_type: 'customs_declaration', ai_detail: unk.ai_detail, extracted_fields: {} });
    return (out.ai_detail.warnings[0].code === 'archive_stage_prepared' && out.ai_detail.warnings[0].source === 'server' && unk.ai_detail.warnings[0].code === 'archive_stage_unknown'
      && inv.ai_detail.warnings.length === 0 && back.declaration_stage === 'prepared' && backU.declaration_stage === null) || J({ w: out.ai_detail.warnings[0], back, backU });
  });
  await check('handler: step 1 is capped (ARCHIVE_STEP1_MS) inside the one request deadline, so step 2 keeps time', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'functions', 'ai-extract', 'handler.js'), 'utf8');
    return (X.ARCHIVE_STEP1_MS > 0 && X.ARCHIVE_STEP1_MS <= 60000 && /stepEnd = now\(\) \+ X\.ARCHIVE_STEP1_MS/.test(src)
      && /Math\.min\(deadline, stepEnd\)/.test(src)) || 'cap';
  });
  await check('handler: step 1 fails → no step 2, error, settled once', async () => {
    const r = await runHandler({ answers: [{ __raw: '{"doc_kind":"passport"}' }] });
    return (r.res.status === 502 && r.log.calls.length === 1 && r.names.filter(n => n === 'ai_settle').length === 1) || J({ st: r.res.status, n: r.log.calls.length });
  });
  await check('handler: the daily cap / budget at ai_reserve → 429 daily_cap / budget, no model call (the queue pauses the batch on these)', async () => {
    const a = await runHandler({ reserveError: 'MRS_AI_DAILY_CAP', answers: [classifyAnswer()] });
    const b = await runHandler({ reserveError: 'MRS_AI_BUDGET', answers: [classifyAnswer()] });
    return (a.res.status === 429 && a.body.error === 'daily_cap' && b.body.error === 'budget' && a.log.calls.length === 0 && b.log.calls.length === 0) || J([a.body, b.body]);
  });
  const savedDecl = () => {
    const cls = X.archiveClassifyPost(classifyAnswer());
    const fx = X.jeddahFixRaw(declAnswer(), cls, 'customs_declaration');
    const out = X.archiveMarkCorrections(X.postProcess(fx.data, 'customs_declaration', 'ai-doc-v3', 'archive'), fx.corrections);
    return { id: 'e1000000-0000-4000-8000-000000000001', org_id: ORG, transaction_id: null, doc_type: 'customs_declaration', engine: X.ENGINE, ai_usage_id: RES,
      ai_detail: out.ai_detail, extracted_fields: out.extracted_fields, line_items: [], raw_text: out.raw_text, mean_confidence: 90, review_status: 'pending',
      source_sha256: SHA, created_at: '2026-12-01' };
  };
  await check('handler: never read twice — a saved live v3 reading of the same bytes answers the archive request (no reserve, no call), with its corrections', async () => {
    const r = await runHandler({ rows: [savedDecl()], answers: [classifyAnswer(), declAnswer()] });
    const b = r.body;
    return (r.res.status === 200 && r.log.calls.length === 0 && r.names.length === 0 && b.reused === true && b.extraction_id === 'e1000000-0000-4000-8000-000000000001'
      && b.archive.read === true && b.archive.kind === 'customs_declaration' && b.archive.corrections.length === 4 && b.archive.importer_no === '700123'
      && r.log.from.some(x => x[0] === 'source_sha256' && x[1] === SHA)) || J({ n: r.log.calls.length, names: r.names, b: b && b.archive });
  });
  await check('handler: reuse skips a quick reading, an OCR reading and a reading of an unread kind (those are read again)', async () => {
    const q = savedDecl(); q.ai_detail = Object.assign({}, q.ai_detail, { warnings: [Object.assign({}, X.QUICK_WARNING)].concat(q.ai_detail.warnings) });
    const ocr = Object.assign(savedDecl(), { id: 'e1000000-0000-4000-8000-000000000002', engine: 'tesseract', ai_usage_id: null, ai_detail: null });
    const op = Object.assign(savedDecl(), { id: 'e1000000-0000-4000-8000-000000000003', doc_type: 'operator_invoice' });
    const r = await runHandler({ rows: [q, ocr, op], answers: [classifyAnswer({ doc_kind: 'other', declaration_stage: 'unknown', port_hint: '' })] });
    return (r.log.calls.length === 1 && r.body.reused === false && r.body.archive.kind === 'other') || J({ n: r.log.calls.length, b: r.body });
  });
  await check('handler: a linked reading is reused only when no unlinked one exists (an unlinked one first)', async () => {
    const a = Object.assign(savedDecl(), { id: 'e1000000-0000-4000-8000-00000000000a', transaction_id: TX });
    const b = Object.assign(savedDecl(), { id: 'e1000000-0000-4000-8000-00000000000b' });
    const r1 = await runHandler({ rows: [a, b] }), r2 = await runHandler({ rows: [a] });
    return (r1.body.extraction_id === b.id && r2.body.extraction_id === a.id) || J([r1.body.extraction_id, r2.body.extraction_id]);
  });
  await check('handler: other requests are unchanged by the archive path (a commercial invoice: one call, no archive part)', async () => {
    const r = await runHandler({ body: { doc_type: 'commercial_invoice' }, answers: [invoiceAnswer()] });
    const b = r.body;
    return (r.res.status === 200 && r.log.calls.length === 1 && !('archive' in b) && b.kind === 'commercial_invoice' && !('invoice_type' in b.extracted_fields)
      && !('importer_no' in b.extracted_fields) && r.log.calls[0].system === X.SYSTEM_V3) || J(b);
  });
  await check('handler: the archive request with a transaction is refused before anything (bad_request, no reserve)', async () => {
    const r = await runHandler({ body: { transaction_id: TX }, answers: [classifyAnswer()] });
    return (r.res.status === 400 && r.body.error === 'bad_request' && r.names.length === 0 && r.log.calls.length === 0) || J(r.body);
  });

  /* ================================================================== arc-queue.js (pure) */
  const P = Q.pure;
  await check('queue pure: folderOf (relative folder, never ".."), normMime (jpg → jpeg, by extension), kindHint only for kinds never read', () => {
    const kf = n => (/sadad/i.test(n) ? 'fee_invoice' : /bl/i.test(n) ? 'bill_of_lading' : /eir/i.test(n) ? 'empty_return_receipt' : /موعد/.test(n) ? 'appointment' : null);
    const r = [P.folderOf({ file: { webkitRelativePath: 'TX 12/docs/a.pdf' } }), P.folderOf({ file: {}, folder: '../x//y/' }), P.folderOf({ file: { name: 'a.pdf' } }),
      P.normMime({ type: 'image/jpg' }), P.normMime({ name: 'scan.JPEG' }), P.normMime({ name: 'x.pdf' }), P.normMime({ name: 'x.zip' }),
      P.kindHint('SADAD 1.pdf', kf), P.kindHint('BL.pdf', kf), P.kindHint('eir.jpg', kf), P.kindHint('موعد.pdf', kf), P.kindHint('x.pdf', null)];
    return J(r) === J(['TX 12/docs', 'x/y', '', 'image/jpeg', 'image/jpeg', 'application/pdf', '', 'fee_invoice', null, 'empty_return_receipt', null, null]) || J(r);
  });
  await check('queue pure: the real tx-view kindFromName gives hints only for unread kinds (fee invoice, EIR); BL / invoice / appointment names are left to the reading', () => {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'ops', 'tx-view.js'), 'utf8');
    const i = src.indexOf('  function kindFromName(name) {'), j = src.indexOf('\n  }\n', i) + 4;
    const kindFromName = new Function(src.slice(i, j) + '; return kindFromName;')();
    const r = ['SADAD port charges.pdf', 'EIR TSTU.jpg', 'BL TESTBL0001.pdf', 'commercial invoice.pdf', 'appointment.pdf', 'بيان جمركي.pdf'].map(n => P.kindHint(n, kindFromName));
    return J(r) === J(['fee_invoice', 'empty_return_receipt', null, null, null, null]) || J(r);
  });
  await check('queue pure: errorAction / errorCode (daily cap / budget pause; auth / unavailable stop; others fail with a [a-z0-9_] code)', () => {
    const codes = ['MRS_AI_DAILY_CAP', 'MRS_AI_BUDGET', 'MRS_AI_UNAVAILABLE', 'MRS_NETWORK', 'MRS_AUTH_REQUIRED', 'MRS_AI_TOO_LARGE', 'MRS_AI_FAILED', 'WEIRD-ONE'];
    const a = codes.map(P.errorAction), c = codes.map(P.errorCode);
    return (J(a) === J(['pause_quota', 'pause_budget', 'stop', 'stop', 'stop', 'fail', 'fail', 'fail'])
      && J(c) === J(['daily_cap', 'budget', 'ai_unavailable', 'network', 'auth_required', 'too_large', 'read_failed', 'weird_one']) && c.every(x => /^[a-z0-9_]{1,60}$/.test(x))) || J([a, c]);
  });
  await check('queue pure: resultPayload = the archive_file_result contract (extraction only for a read kind; stage only for a declaration; meta keys)', () => {
    const res = { usage_id: RES, reused: false, archive: { kind: 'customs_declaration', read: true, page_types: [{ page: 1, kind: 'customs_declaration' }], declaration_stage: 'prepared',
      port_hint: 'JEDDAH', importer_no: '700123', corrections: [{ field: 'bl_number', printed: 'a', corrected: 'b', rule: 'r' }], warnings: ['jeddah_fixed_bl'] } };
    const a = P.resultPayload(res, 'e1000000-0000-4000-8000-000000000001');
    const b = P.resultPayload({ usage_id: RES, archive: { kind: 'fee_invoice', read: false, declaration_stage: 'prepared' } }, null);
    const c = P.resultPayload({ archive: { kind: 'customs_declaration', read: false, declaration_stage: 'final' } }, 'e1000000-0000-4000-8000-000000000001');
    const keys = ['outcome', 'extraction_id', 'kind', 'page_types', 'declaration_stage', 'meta', 'usage_id', 'reused', 'error_code'];
    return (a.outcome === 'read' && a.extraction_id && a.declaration_stage === 'prepared' && J(Object.keys(a.meta).sort()) === J(['corrections', 'importer_no', 'port_hint', 'warnings'])
      && !b.extraction_id && !('declaration_stage' in b) && b.kind === 'fee_invoice' && c.declaration_stage === 'final' && !c.extraction_id
      && [a, b, c].every(p => Object.keys(p).every(k => keys.includes(k)))) || J([a, b, c]);
  });
  await check('queue pure: progressParts (groups and files as plain 0-9 integers) and b64FromBytes (= Buffer base64, large input)', () => {
    const p = P.progressParts({ groups: { total: 172, read: 40, review: 12, conflict: 3, ready: 20, approved: 5, attached: 1 }, files: { total: 1400, by_state: { read: 300, reused: 10, attachment: 50, failed: 2, queued: 900, reading: 3 } },
      paused: true, pause_reason: 'quota', daily_remaining: 0 });
    const big = crypto.randomBytes(200000);
    return (p.groupsTotal === 172 && p.review === 15 && p.approved === 6 && p.filesDone === 362 && p.filesQueued === 903 && p.paused && p.pauseReason === 'quota'
      && p.dailyRemaining === 0 && P.b64FromBytes(new Uint8Array(big)) === big.toString('base64') && /^[0-9]+$/.test(String(p.filesDone))) || J(p);
  });

  /* ================================================================== arc-queue.js (intake) */
  await check('ingest: hash → register → upload → mark stored, in that order, before anything is read (no AI call)', async () => {
    const { api, st } = fakeApi();
    const res = await Q.ingest('b0000000-0000-4000-8000-000000000001', [{ file: { name: 'BL.pdf', size: 10, type: 'application/pdf' }, folder: 'TX 1' },
      { file: { name: 'SADAD.pdf', size: 12, type: 'application/pdf' }, folder: 'TX 1' }], { api, kindFromName: n => (/sadad/i.test(n) ? 'fee_invoice' : 'bill_of_lading') });
    const seq = st.calls.map(c => c[0]);
    const reg = seq.indexOf('register'), up = seq.indexOf('upload'), mk = seq.indexOf('mark');
    return (res.failed === 0 && res.rows.every(r => r.status === 'stored') && reg === 0 && up > reg && mk > up && !seq.includes('ai') && !seq.includes('claim')
      && seq.filter(s => s === 'upload').length === 2 && seq.filter(s => s === 'mark').length === 2) || J({ seq, rows: res.rows });
  });
  await check('ingest: kind_hint sent only for unread kinds; folder and mime sent; empty / over 25 MB files are refused before registering', async () => {
    const { api } = fakeApi();
    let sent = null;
    const reg = api.archiveRegisterFiles;
    api.archiveRegisterFiles = (b, files) => { sent = files; return reg(b, files); };
    const res = await Q.ingest('b0000000-0000-4000-8000-000000000001', [{ file: { name: 'SADAD.pdf', size: 5, type: 'application/pdf' }, folder: 'A' },
      { file: { name: 'BL.jpg', size: 5, type: 'image/jpg' }, folder: 'A' }, { file: { name: 'empty.pdf', size: 0 } }, { file: { name: 'big.pdf', size: 26214401 } }],
    { api, kindFromName: n => (/sadad/i.test(n) ? 'fee_invoice' : 'bill_of_lading') });
    const st = res.rows.map(r => r.status + ':' + (r.reason || ''));
    return (sent.length === 2 && sent[0].kind_hint === 'fee_invoice' && !('kind_hint' in sent[1]) && sent[1].mime === 'image/jpeg' && sent[0].folder === 'A'
      && J(st) === J(['stored:', 'stored:', 'rejected:empty', 'rejected:too_large'])) || J({ sent, st });
  });
  await check('ingest: a duplicate in the batch and an already stored file are never uploaded again', async () => {
    const { api, st } = fakeApi({ register: { 'b.pdf': { state: 'duplicate' }, 'c.pdf': { stored: true, state: 'queued' } } });
    const res = await Q.ingest('b0000000-0000-4000-8000-000000000001', ['a.pdf', 'b.pdf', 'c.pdf'].map(n => ({ file: { name: n, size: 3, type: 'application/pdf' } })), { api });
    return (st.uploads === 1 && J(res.rows.map(r => r.status)) === J(['stored', 'duplicate', 'stored'])) || J(res.rows);
  });
  await check('ingest: a failed upload keeps the file (status failed) and retry() stores it; an "already exists" answer counts as stored', async () => {
    const { api, st } = fakeApi({ uploadFail: { 'a.pdf': { n: 1 }, 'b.pdf': { exists: true } } });
    const res = await Q.ingest('b0000000-0000-4000-8000-000000000001', ['a.pdf', 'b.pdf'].map(n => ({ file: { name: n, size: 3, type: 'application/pdf' } })), { api });
    const before = res.rows.map(r => r.status + ':' + (r.reason || ''));
    const again = await Q.retry(res, res.rows[0].client_key, { api });
    return (J(before) === J(['failed:upload', 'stored:']) && again.status === 'stored' && st.uploads === 3 && st.calls.filter(c => c[0] === 'mark').length === 2) || J({ before, again });
  });
  await check('ingest: more than 200 files are registered in chunks of 200', async () => {
    const { api, st } = fakeApi();
    const list = Array.from({ length: 450 }, (_, i) => ({ file: { name: 'f' + i + '.pdf', size: 3, type: 'application/pdf' } }));
    const res = await Q.ingest('b0000000-0000-4000-8000-000000000001', list, { api });
    return (J(st.calls.filter(c => c[0] === 'register').map(c => c[1])) === J([200, 200, 50]) && res.rows.every(r => r.status === 'stored')) || J(st.calls.filter(c => c[0] === 'register'));
  });

  /* ================================================================== arc-queue.js (reading loop) */
  const B = 'b0000000-0000-4000-8000-000000000001';
  await check('run: every stored file read once, at most 3 at a time; readings saved as unlinked extractions of the archive kind; regroup every 10 + at the end', async () => {
    const kinds = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'appointment'];
    const { api, st } = fakeApi({ files: Array.from({ length: 12 }, () => ({})), answer: i => (i % 4 === 0 ? attachAnswer('other') : readAnswer(kinds[i % 5])) });
    const states = [];
    const out = await Q.run(B, { api, extractionRow: rowFn, orgId: ORG, onState: s => states.push(s.state) });
    const reads = st.results.filter(r => r[1].outcome === 'read');
    const withExt = reads.filter(r => r[1].extraction_id);
    return (out.state === 'done' && st.files.every(x => x.state === 'read') && st.maxInflight <= 3 && st.maxInflight >= 2 && reads.length === 12
      && withExt.length === 9 && st.saved.length === 9 && st.saved.every(r => kinds.includes(r.doc_type) && !r.transaction_id)
      && st.regroups === 2 && states[0] === 'running' && states[states.length - 1] === 'done'
      && st.calls.filter(c => c[0] === 'ai').every(c => c[1] === 'archive')) || J({ out, max: st.maxInflight, reads: reads.length, ext: withExt.length, saved: st.saved.length, rg: st.regroups });
  });
  await check('run: never more files at once than the day\'s remaining quota (remaining 2 → ≤ 2 in flight, then paused quota with files still queued)', async () => {
    const { api, st } = fakeApi({ remaining: 2, files: Array.from({ length: 6 }, () => ({})), answer: () => readAnswer('bill_of_lading') });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    const aiN = st.calls.filter(c => c[0] === 'ai').length;
    return (aiN === 2 && st.maxInflight <= 2 && out.state === 'paused' && out.reason === 'quota' && st.files.filter(x => x.state === 'queued').length === 4) || J({ aiN, max: st.maxInflight, out });
  });
  await check('run: the daily cap from ai-extract → the file goes back to the queue (failed daily_cap) and the run pauses (quota); nothing is lost', async () => {
    const { api, st } = fakeApi({ files: Array.from({ length: 5 }, () => ({})), answer: i => (i >= 2 ? { error: 'MRS_AI_DAILY_CAP' } : readAnswer('bill_of_lading')) });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    const capped = st.results.filter(r => r[1].error_code === 'daily_cap');
    return (out.state === 'paused' && out.reason === 'quota' && capped.length >= 1 && st.files.every(x => x.state === 'read' || x.state === 'queued')
      && st.files.filter(x => x.state === 'queued').length >= 3) || J({ out, files: st.files.map(x => x.state), capped: capped.length });
  });
  await check('run: the budget → paused budget', async () => {
    const { api } = fakeApi({ files: [{}, {}], answer: () => ({ error: 'MRS_AI_BUDGET' }) });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    return (out.state === 'paused' && out.reason === 'budget') || J(out);
  });
  await check('run: a reused reading (edge reused:true) and an unread kind are never saved again; MRS_EXTRACTION_DUPLICATE → the saved reading is reused', async () => {
    const reused = readAnswer('bill_of_lading', { reused: true, extraction_id: 'e2000000-0000-4000-8000-000000000001' });
    const a = fakeApi({ files: [{}, {}], answer: i => (i === 1 ? reused : attachAnswer('fee_invoice')) });
    await Q.run(B, { api: a.api, extractionRow: rowFn });
    const b = fakeApi({ files: [{}], saveDup: true, findKind: 'customs_declaration', answer: () => readAnswer('customs_declaration') });
    await Q.run(B, { api: b.api, extractionRow: rowFn });
    const r1 = a.st.results.map(r => r[1]);
    const r2 = b.st.results[0][1];
    return (a.st.saved.length === 0 && r1.some(p => p.extraction_id === 'e2000000-0000-4000-8000-000000000001' && p.reused === true) && r1.some(p => p.kind === 'fee_invoice' && !p.extraction_id)
      && r2.extraction_id === 'd0000000-0000-4000-8000-00000000ffff' && r2.kind === 'customs_declaration' && b.st.calls.some(c => c[0] === 'find')) || J({ r1, r2 });
  });
  await check('run: a save that keeps failing → the file is marked failed (save_failed), never lost; a read failure → failed with its code', async () => {
    const a = fakeApi({ files: [{}], answer: () => readAnswer('bill_of_lading') });
    a.api.saveExtraction = () => Promise.resolve({ data: null, error: { code: 'MRS_RLS' } });
    await Q.run(B, { api: a.api, extractionRow: rowFn });
    const b = fakeApi({ files: [{}], answer: () => ({ error: 'MRS_AI_TOO_LARGE' }) });
    await Q.run(B, { api: b.api, extractionRow: rowFn });
    return (a.st.results[0][1].error_code === 'save_failed' && a.st.files[0].state === 'failed' && b.st.results[0][1].error_code === 'too_large') || J([a.st.results, b.st.results]);
  });
  await check('run: the reading service unavailable / not signed in → the run stops WITHOUT reporting (the lease expires, the file is queued again)', async () => {
    const { api, st } = fakeApi({ files: [{}, {}, {}, {}], answer: () => ({ error: 'MRS_AI_UNAVAILABLE' }) });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    return (out.state === 'stopped' && out.reason === 'MRS_AI_UNAVAILABLE' && st.results.length === 0 && st.calls.filter(c => c[0] === 'claim').length === 1) || J({ out, res: st.results.length });
  });
  await check('run: an older ai-extract (no archive part in the answer) → stopped reading_unavailable, nothing saved or reported', async () => {
    const { api, st } = fakeApi({ files: [{}], answer: () => ({ data: { usage_id: RES, extracted_fields: {} } }) });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    return (out.state === 'stopped' && out.reason === 'reading_unavailable' && st.saved.length === 0 && st.results.length === 0) || J(out);
  });
  await check('run: an ai-extract not redeployed (bad_request → MRS_AI_FAILED for every file) → stopped reading_unavailable after 3, no file marked failed', async () => {
    const { api, st } = fakeApi({ files: Array.from({ length: 8 }, () => ({})), answer: () => ({ error: 'MRS_AI_FAILED', field: 'bad_request' }) });
    const out = await Q.run(B, { api, extractionRow: rowFn });
    return (out.state === 'stopped' && out.reason === 'reading_unavailable' && st.results.length === 0 && st.calls.filter(c => c[0] === 'ai').length === 3
      && st.files.filter(x => x.state === 'failed').length === 0) || J({ out, res: st.results, ai: st.calls.filter(c => c[0] === 'ai').length });
  });
  await check('run: a read failure before the first answer is held, then reported failed once a reading arrives; a lone failure is reported at the end', async () => {
    const a = fakeApi({ files: [{}, {}, {}, {}], answer: i => (i === 1 ? { error: 'MRS_AI_FAILED', field: 'bad_request' } : readAnswer('bill_of_lading')) });
    const oa = await Q.run(B, { api: a.api, extractionRow: rowFn });
    const b = fakeApi({ files: [{}], answer: () => ({ error: 'MRS_AI_FAILED', field: 'bad_request' }) });
    const ob = await Q.run(B, { api: b.api, extractionRow: rowFn });
    const fa = a.st.results.filter(r => r[1].outcome === 'failed');
    return (oa.state === 'done' && fa.length === 1 && fa[0][1].error_code === 'read_failed' && a.st.files.filter(x => x.state === 'read').length === 3
      && ob.state === 'done' && b.st.results.length === 1 && b.st.results[0][1].error_code === 'read_failed') || J({ oa, a: a.st.results, ob, b: b.st.results });
  });
  await check('run: a provider failure (MRS_AI_FAILED without field bad_request) is reported at once, never held; step 2 failed → failed read_failed_step2 with the kind / stage; the claim kind is sent as archiveKind', async () => {
    const a = fakeApi({ files: Array.from({ length: 4 }, () => ({})), answer: () => ({ error: 'MRS_AI_FAILED' }) });
    const oa = await Q.run(B, { api: a.api, extractionRow: rowFn });
    const s2 = { data: { usage_id: RES, archive: { kind: 'customs_declaration', read: false, declaration_stage: 'prepared', warnings: ['read_failed_step2'], step2_error: 'bad_output' } } };
    const reqs = [];
    const b = fakeApi({ files: [{ kind: 'customs_declaration' }, {}], answer: (i, req) => { reqs.push(req.archiveKind || null); return s2; } });
    const ob = await Q.run(B, { api: b.api, extractionRow: rowFn });
    const fb = b.st.results.map(r => r[1]);
    return (oa.state === 'done' && a.st.results.length === 4 && a.st.results.every(r => r[1].error_code === 'read_failed')
      && ob.state === 'done' && fb.length === 2 && fb.every(p => p.outcome === 'failed' && p.error_code === 'read_failed_step2' && p.kind === 'customs_declaration' && p.declaration_stage === 'prepared')
      && reqs.filter(Boolean).join(',') === 'customs_declaration' && reqs.length === 2 && b.st.saved.length === 0) || J({ oa, ra: a.st.results.length, ob, fb, reqs });
  });
  await check('run: a paused / closed batch is not read (archive_claim refuses): paused with the server reason / stopped closed', async () => {
    const a = fakeApi({ files: [{}], claimError: 'MRS_ARCHIVE_PAUSED', claimField: 'quota', answer: () => readAnswer('bill_of_lading') });
    const b = fakeApi({ files: [{}], claimError: 'MRS_ARCHIVE_CLOSED', answer: () => readAnswer('bill_of_lading') });
    const o1 = await Q.run(B, { api: a.api, extractionRow: rowFn }), o2 = await Q.run(B, { api: b.api, extractionRow: rowFn });
    return (o1.state === 'paused' && o1.reason === 'quota' && o2.state === 'stopped' && o2.reason === 'closed' && !a.st.calls.some(c => c[0] === 'ai')) || J([o1, o2]);
  });
  await check('pause(): stops claiming, pauses the batch on the server (staff); the files in hand finish and are reported', async () => {
    const { api, st } = fakeApi({ files: Array.from({ length: 9 }, () => ({})), answer: () => readAnswer('bill_of_lading') });
    const p = Q.run(B, { api, extractionRow: rowFn });
    await new Promise(r => setTimeout(r, 1));
    await Q.pause({ api });
    const out = await p;
    const leased = st.files.filter(x => x.state === 'reading').length;
    return (out.state === 'paused' && out.reason === 'staff' && st.paused === 'staff' && leased === 0 && st.files.filter(x => x.state === 'queued').length >= 1
      && !Q.isRunning(B)) || J({ out, files: st.files.map(x => x.state) });
  });
  await check('a file whose media cannot be read is reported failed (unsupported_media) without an AI call', async () => {
    const { api, st } = fakeApi({ files: [{ mime: 'image/heic', name: 'x.heic' }], answer: () => readAnswer('bill_of_lading') });
    await Q.run(B, { api, extractionRow: rowFn });
    return (st.results[0][1].error_code === 'unsupported_media' && !st.calls.some(c => c[0] === 'ai')) || J(st.results);
  });
  await check('arc-queue.js stays ES5 (no arrow / let / const / template literal), exports window.MarsaArcQueue; no network call in this suite', () => {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'arc', 'arc-queue.js'), 'utf8');
    return (!/=>|`|^\s*(let|const)\s/m.test(src) && /window\.MarsaArcQueue = API_OUT/.test(src) && fetchCalls === 0) || 'es5';
  });

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  if (nFail) console.log('FAILURES:\n  ' + fails.join('\n  '));
  process.exit(nFail ? 1 : 0);
})();
