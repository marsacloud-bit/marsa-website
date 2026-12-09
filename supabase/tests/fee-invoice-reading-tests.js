#!/usr/bin/env node
/*
  Marsa — owner phase 5 (migration 20261218000100_tx_fee_invoices.sql): the fee-invoice READING layer.
    - supabase/functions/ai-extract/extract.js: the FEE family (doc_type fee_invoice, v3 only, <= 4 MB): request validation,
      strict schema, prompt, answer shape checks (Claude and the OpenAI / Gemini path), postProcessFee (plain-code checks:
      SADAD no ≠ invoice no, digits 0-9, amounts / VAT, dates, due date, currency, ISO 6346 containers incl. the Jeddah
      reversed form, the wrong document → rejected not_fee_invoice);
    - supabase/functions/ai-extract/handler.js: never answered from a stored reading, body.fee, 422 for the wrong document,
      earlier answers unchanged (no `fee` key);
    - assets/js/ops/fee-reader.js: the pure helpers (mismatch = the mirror of app.fee_mismatch, tone = app.fee_tone,
      typeFromHint, fromReading / fromRow / toPayload / validate / unreadDocs) and the 'fee-invoices' section of the
      transaction page (read → review form; nothing saved before «حفظ»; a failed read keeps the file and opens manual entry);
    - assets/js/ops/tx-view.js: the new kind, its stage, the file-name guess, the section at «نشطة»;
    - assets/i18n/feer.js (ar + en parity, every key used exists, digits 0-9), assets/i18n/ops.js kind labels.
  Pure Node, offline: no database, no network, no AI provider (fake SDK client / fake fetch / supabase/tests/lib/fake-dom.js).

  usage:  NODE_PATH=… node supabase/tests/fee-invoice-reading-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { makeDom } = require('./lib/fake-dom.js');

const args = process.argv.slice(2);
const QUIET = args.includes('--quiet');
const ROOT = path.resolve(args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..'));
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const J = JSON.stringify;
let pass = 0, fail = 0; const fails = []; let sec = '';
function section(t) { sec = t; if (!QUIET) console.log('\n== ' + t); }
async function check(name, fn) {
  let r; try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { pass++; if (!QUIET) console.log('  ok  ' + name); }
  else { fail++; fails.push(sec + ' :: ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); if (!QUIET) console.log('  FAIL ' + name + ' → ' + (typeof r === 'string' ? r : J(r))); }
}
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
const settle = async (n) => { for (let i = 0; i < (n || 10); i++) await new Promise(r => setTimeout(r, 0)); };

const X = require(path.join(ROOT, 'supabase/functions/ai-extract/extract.js'));
const H = require(path.join(ROOT, 'supabase/functions/ai-extract/handler.js'));
const SRC = {
  extract: rd('supabase/functions/ai-extract/extract.js'), handler: rd('supabase/functions/ai-extract/handler.js'),
  reader: rd('assets/js/ops/fee-reader.js'), feer: rd('assets/i18n/feer.js'), view: rd('assets/js/ops/tx-view.js'),
  alerts: rd('assets/js/ops/alerts.js'), opsDict: rd('assets/i18n/ops.js'), mig: rd('supabase/migrations/20261218000100_tx_fee_invoices.sql')
};

const ORG = '0b5e0000-0000-4000-8000-000000000001', USER = 'a1d00000-0000-4000-8000-000000000002', RES = 'c0de0000-0000-4000-8000-000000000001';
const TXID = '00000000-0000-4000-8000-000000000101';
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8]).toString('base64');
const PDF_HEAD = Buffer.from('%PDF-1.7\n');
const b64Of = n => Buffer.concat([PDF_HEAD, Buffer.alloc(n - PDF_HEAD.length, 0x20)]).toString('base64');
const f = (name, value, confidence, pg) => ({ name, value, confidence: confidence == null ? 0.9 : confidence, page: pg == null ? 1 : pg });
// a fee invoice as a model would answer it (Arabic-Indic digits, a reversed container, a SADAD number)
const goodAnswer = () => ({ doc_type: 'fee_invoice', document_title: 'فاتورة رسوم الميناء',
  fields: [f('issuer_name', 'شركة الميناء التجريبية'), f('invoice_type_hint', 'رسوم موانئ'), f('invoice_number', 'inv ٤٤٥٥'),
    f('payment_number', '١٠٢٠٣٠٤٠٥٠'), f('total', '1,150.00 SAR'), f('vat_amount', '150'), f('currency', 'sar'),
    f('invoice_date', '2026/12/01'), f('due_date', '05/12/2026'), f('importer_no', '٧٠٠ ١٢٣'), f('customer_name', 'تجريبي — عميل'),
    f('bl_number', 'testbl 001'), f('container_numbers', 'TSTU 1234568, 1234568 TSTU, MSCU1234566')], warnings: ['scan is faint'] });

/* ------------------------------------------------------------------ handler harness (fake clients, no network) */
async function runHandler(o) {
  o = o || {};
  const log = { calls: [], rpc: [], from: [] };
  const q = { select() { return q; }, eq() { return q; }, is() { return q; }, order() { return q; }, limit() { return Promise.resolve({ data: o.rows || [], error: null }); },
    maybeSingle() { return Promise.resolve({ data: { id: 'x' }, error: null }); } };
  const userDb = { auth: { getUser: () => Promise.resolve({ data: { user: { id: USER } }, error: null }) },
    rpc: name => Promise.resolve(name === 'ai_access' ? { data: { can_use: true }, error: null } : { data: null, error: { message: 'x' } }),
    from: (t) => { log.from.push(t); return q; } };
  const svc = { rpc: (name, a) => { log.rpc.push([name, a]); return Promise.resolve(name === 'ai_reserve' ? { data: RES, error: null }
    : name === 'ai_settle' ? { data: { cost_usd: 0.01 }, error: null } : { data: true, error: null }); } };
  const claude = { beta: { messages: { stream: (params) => { log.calls.push(params);
    return { finalMessage: () => Promise.resolve({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 },
      content: [{ type: 'text', text: J(o.answer) }] }) }; } } } };
  const body = Object.assign({ org_id: ORG, doc_type: 'fee_invoice', lang: 'ar', prompt_version: 'ai-doc-v3', transaction_id: TXID,
    file: { media_type: 'image/png', data_b64: PNG_B64 } }, o.body || {});
  const raw = J(body);
  const req = { method: 'POST', headers: { get: h => (h === 'authorization' ? 'Bearer user-token' : h === 'content-length' ? String(raw.length) : null) },
    body: { getReader() { let done = false; return { read: () => Promise.resolve(done ? { done: true } : (done = true, { done: false, value: new TextEncoder().encode(raw) })), cancel: () => Promise.resolve() }; } } };
  const res = await H.handleRequest(req, { configured: true, isAnonKey: () => false, userClient: () => userDb, serviceClient: () => svc, modelConfigured: true,
    claudeClient: () => claude, now: () => 1000, sdk: {}, log: () => {}, X });
  return { res, body: res.body ? JSON.parse(res.body) : null, log };
}

/* ------------------------------------------------------------------ browser context (fee-reader.js + tx-view.js) */
const dicts = { ar: {}, en: {} }; let LANG = 'ar';
const I18N = {
  register(ns, d) { ['ar', 'en'].forEach(l => Object.keys((d && d[l]) || {}).forEach(k => { dicts[l][ns + '.' + k] = d[l][k]; })); },
  t(key, vars) { let s = dicts[LANG][key] != null ? dicts[LANG][key] : (dicts.ar[key] != null ? dicts.ar[key] : key); if (vars) Object.keys(vars).forEach(k => { s = s.split('{' + k + '}').join(String(vars[k])); }); return s; },
  has(key) { return dicts.ar[key] != null; }, lang() { return LANG; }
};
function context(fetchImpl) {
  const { document, Node } = makeDom();
  document.documentElement = new Node('html'); document.documentElement.dir = 'rtl';
  const w = { MarsaI18n: I18N, document, localStorage: { getItem() { return null; }, setItem() {} }, addEventListener() {}, removeEventListener() {} };
  w.window = w;
  function FileReader() { const me = this; this.readAsDataURL = function (blob) { setTimeout(() => { me.result = 'data:application/pdf;base64,' + blob._b64; me.onload(); }, 0); }; }
  const c = { window: w, document, Intl, Date, Math, String, Object, Array, JSON, Number, RegExp, parseInt, parseFloat, isFinite, isNaN, Promise, setTimeout, clearTimeout,
    encodeURIComponent, decodeURIComponent, Error, console, FileReader, fetch: fetchImpl || (() => Promise.reject(new Error('no network'))) };
  vm.createContext(c);
  vm.runInContext(SRC.opsDict, c, { filename: 'ops.js' });
  vm.runInContext(SRC.feer, c, { filename: 'feer.js' });
  vm.runInContext(SRC.alerts, c, { filename: 'alerts.js' });
  vm.runInContext(SRC.reader, c, { filename: 'fee-reader.js' });
  vm.runInContext(SRC.view, c, { filename: 'tx-view.js' });
  return { document, w, c };
}
const base = context();
const R = base.w.MarsaFeeReader, P = R.pure;

const TYPES = [
  { id: 't-port', code: 'port', label_ar: 'فاتورة الموانئ', label_en: 'Port invoice', red_after_days: 3 },
  { id: 't-dis', code: 'discharge', label_ar: 'فاتورة التفريغ', label_en: 'Discharge invoice', red_after_days: 3 },
  { id: 't-ext', code: 'extension', label_ar: 'فاتورة التمديد', label_en: 'Extension invoice', red_after_days: 3 },
  { id: 't-do', code: 'delivery_order', label_ar: 'فاتورة إذن التسليم', label_en: 'Delivery order invoice', red_after_days: 3 },
  { id: 't-oth', code: 'other', label_ar: 'أخرى', label_en: 'Other', red_after_days: 3 }];
const TXD = { id: TXID, branch_id: 'b1', client_id: 'c1', bl_number: 'TESTBL001', house_bl_number: 'HB-77',
  containers: [{ container_no: 'TSTU1234568' }, { container_no: 'MSCU1234566' }] };
const CLIENT = { id: 'c1', fasah_importer_no: '700123' };

(async () => {
  /* ================================================================== 1. extract.js: the FEE family */
  section('1. extract.js: constants, validation, request');
  await check('FEE constants: fee_invoice is a v3 type only (not v2), its own family, KIND_OF → fee_invoice, 4 MB', () =>
    (J(X.FEE_TYPES) === J(['fee_invoice']) && X.DOC_TYPES_V3.includes('fee_invoice') && !X.DOC_TYPES.includes('fee_invoice')
      && X.isFee('fee_invoice') && !X.isFee('appointment_invoice') && !X.isPay('fee_invoice') && !X.isOps('fee_invoice')
      && X.KIND_OF.fee_invoice === 'fee_invoice' && X.MAX_FEE_BYTES === 4 * 1024 * 1024 && X.FEE_DETECTED[0] === 'fee_invoice'
      && J(X.FEE_REJECT) === J(['commercial_invoice', 'payment_proof', 'other']) && X.FEE_REJECT.every(t => X.FEE_DETECTED.includes(t))
      && X.FEE_KEYS.every(k => typeof X.FEE_HINTS[k] === 'string')) || 'constants');
  await check('validateRequest: fee_invoice accepted with v3 (with / without a transaction), refused with v2 (bad_request), > 4 MB → too_large 413', () => {
    const body = (o) => Object.assign({ org_id: ORG, doc_type: 'fee_invoice', prompt_version: 'ai-doc-v3', file: { media_type: 'image/png', data_b64: PNG_B64 } }, o || {});
    const v = X.validateRequest(body());
    const v2 = (() => { try { X.validateRequest(body({ prompt_version: undefined })); return 'accepted'; } catch (e) { return e.code + ':' + e.status; } })();
    const big = (() => { try { X.validateRequest(body({ file: { media_type: 'application/pdf', data_b64: b64Of(4 * 1024 * 1024 + 3) } })); return 'accepted'; } catch (e) { return e.code + ':' + e.status; } })();
    const okPdf = X.validateRequest(body({ file: { media_type: 'application/pdf', data_b64: b64Of(4 * 1024 * 1024 - 3) } }));
    const quick = (() => { try { X.validateRequest(body({ reading_mode: 'quick' })); return 'accepted'; } catch (e) { return e.code; } })();
    return (v.doc_type === 'fee_invoice' && v.transaction_id === null && v2 === 'bad_request:400' && big === 'too_large:413' && okPdf.doc_type === 'fee_invoice'
      && quick === 'bad_request') || J({ v2, big, quick });
  });
  await check('maxTokensFor: the short-answer limit (MAX_TOKENS) like the payment documents', () =>
    (X.maxTokensFor('fee_invoice', 'ai-doc-v3') === X.MAX_TOKENS && X.MAX_TOKENS < X.MAX_TOKENS_DOC) || 'tokens');
  await check('outputSchema: strict (additionalProperties false at every object, every property required), doc_type enum = FEE_DETECTED, field names = FEE_KEYS, ≤ 16 unions', () => {
    const sc = X.outputSchema('fee_invoice', 'ai-doc-v3');
    const bad = [];
    let unions = 0;
    (function walk(s, p) {
      if (!s || typeof s !== 'object') return;
      if (Array.isArray(s)) { s.forEach((x, i) => walk(x, p + '[' + i + ']')); return; }
      if (s.anyOf) unions++;
      if (s.type === 'object') {
        if (s.additionalProperties !== false) bad.push(p + ' open');
        if (J(Object.keys(s.properties || {}).sort()) !== J((s.required || []).slice().sort())) bad.push(p + ' required');
      }
      Object.keys(s).forEach(k => walk(s[k], p + '.' + k));
    })(sc, '$');
    return (!bad.length && unions <= 16 && J(sc.properties.doc_type.enum) === J(X.FEE_DETECTED)
      && J(sc.properties.fields.items.properties.name.enum) === J(X.FEE_KEYS)) || J({ bad, unions });
  });
  await check('buildRequest: the same SDK call shape (model, effort, betas, fallbacks, json_schema), SYSTEM_FEE (extends SYSTEM: untrusted-document rule), the rules (SADAD ≠ invoice no, due date only as a deadline, digits 0-9), the file block first', () => {
    const v = X.validateRequest({ org_id: ORG, doc_type: 'fee_invoice', prompt_version: 'ai-doc-v3', lang: 'en', file: { media_type: 'image/png', data_b64: PNG_B64 } });
    const p = X.buildRequest(v);
    const text = p.messages[0].content[1].text;
    return (p.model === X.MODEL && p.max_tokens === X.MAX_TOKENS && J(p.betas) === J(X.BETAS) && p.fallbacks === X.FALLBACKS && p.output_config.effort === X.EFFORT
      && J(p.output_config.format.schema) === J(X.outputSchema('fee_invoice', 'ai-doc-v3')) && p.system === X.SYSTEM_FEE && X.SYSTEM_FEE.startsWith(X.SYSTEM)
      && p.messages[0].content[0].type === 'image' && /payment_number comes ONLY from the SADAD/.test(text) && /due_date only when the date is labelled/.test(text)
      && /0-9/.test(text) && X.FEE_KEYS.every(k => text.indexOf('- ' + k + ': ') !== -1) && /Write warnings in English/.test(text)
      && /never a code/.test(X.FEE_HINTS.invoice_type_hint)) || 'request';
  });
  await check('specOf (OpenAI / Gemini): the fee request maps to the same schema and system text', () => {
    const v = X.validateRequest({ org_id: ORG, doc_type: 'fee_invoice', prompt_version: 'ai-doc-v3', file: { media_type: 'image/png', data_b64: PNG_B64 } });
    const s = X.specOf(X.buildRequest(v));
    return (s && J(s.schema) === J(X.outputSchema('fee_invoice', 'ai-doc-v3')) && s.system === X.SYSTEM_FEE) || J(Object.keys(s || {}));
  });

  section('2. extract.js: answer shape (Claude / OpenAI / Gemini)');
  const msgOf = (d, sr) => ({ model: 'claude-opus-5-5', stop_reason: sr || 'end_turn', usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: typeof d === 'string' ? d : J(d) }] });
  await check('parseMessage: a fee answer passes; an unknown doc_type / a non-string value / a missing list → bad_output', () => {
    const good = X.parseMessage(msgOf(goodAnswer()), 'ai-doc-v3', 'fee_invoice');
    const a = X.parseMessage(msgOf(Object.assign(goodAnswer(), { doc_type: 'bill_of_lading' })), 'ai-doc-v3', 'fee_invoice');
    const b = X.parseMessage(msgOf(Object.assign(goodAnswer(), { fields: [{ name: 'total', value: 5 }] })), 'ai-doc-v3', 'fee_invoice');
    const c = X.parseMessage(msgOf({ doc_type: 'fee_invoice', fields: [] }), 'ai-doc-v3', 'fee_invoice');
    const d = X.parseMessage(msgOf('not json'), 'ai-doc-v3', 'fee_invoice');
    return (good.ok && !a.ok && a.code === 'bad_output' && !b.ok && !c.ok && !d.ok) || J([good.ok, a, b.code, c.code]);
  });
  await check('parseAnswer (another provider): the same checks', () => {
    const n = t => ({ stop: 'end_turn', text: t, usage: { input_tokens: 1, output_tokens: 1 }, model: 'gpt-x' });
    return (X.parseAnswer(n(J(goodAnswer())), 'ai-doc-v3', 'fee_invoice').ok && !X.parseAnswer(n('{"doc_type":"x"}'), 'ai-doc-v3', 'fee_invoice').ok) || 'providers';
  });

  section('3. extract.js: postProcessFee (plain-code checks)');
  const pp = d => X.postProcess(d, 'fee_invoice', 'ai-doc-v3');
  await check('a good invoice: digits 0-9, invoice no upper / no spaces, SADAD digits, total / VAT 2 decimals, dates YYYY-MM-DD, importer normalised, containers ISO (the reversed 1234568 TSTU turned back, once), kind fee_invoice, not rejected', () => {
    const r = pp(goodAnswer()), F = r.fee.fields;
    return (r.doc_type === 'fee_invoice' && r.kind === 'fee_invoice' && r.detected_type === 'fee_invoice' && r.rejected === null && r.prompt_version === 'ai-doc-v3'
      && F.invoice_no === 'INV4455' && F.payment_no === '1020304050' && F.amount === 1150 && F.vat_amount === 150 && F.currency === 'SAR'
      && F.invoice_date === '2026-12-01' && F.due_date === '2026-12-05' && F.importer_no === '700123' && F.bl_number === 'TESTBL001'
      && J(F.container_numbers) === J(['TSTU1234568', 'MSCU1234566']) && F.invoice_type_hint === 'رسوم موانئ' && F.issuer_name === 'شركة الميناء التجريبية'
      && r.fee.document_title === 'فاتورة رسوم الميناء' && r.fee.detected_type === 'fee_invoice' && typeof r.fee.confidence.total === 'number'
      && r.fields.some(x => x.name === 'total' && x.value === '1150.00') && r.ai_detail === null && !/[٠-٩]/.test(J(r.fee))
      && r.warnings.some(w => w.source === 'model' && w.text === 'scan is faint') && !r.fee.warnings.includes('model_note')) || J(r.fee);
  });
  await check('the SADAD number equal to the invoice number is dropped (payment_no_is_invoice_no); a non-digit / > 30 digit one is dropped (payment_no_format)', () => {
    const a = pp(Object.assign(goodAnswer(), { fields: [f('invoice_number', '9988776655'), f('payment_number', '9988776655')] }));
    const b = pp(Object.assign(goodAnswer(), { fields: [f('payment_number', 'SADAD-AB12')] }));
    const c = pp(Object.assign(goodAnswer(), { fields: [f('payment_number', '1'.repeat(31))] }));
    return (a.fee.fields.payment_no === null && a.fee.fields.invoice_no === '9988776655' && a.fee.warnings.includes('payment_no_is_invoice_no')
      && b.fee.fields.payment_no === null && b.fee.warnings.includes('payment_no_format') && c.fee.fields.payment_no === null) || J([a.fee, b.fee]);
  });
  await check('amounts: VAT above the total dropped (vat_above_total); 0 total dropped; text total → amount_format', () => {
    const a = pp(Object.assign(goodAnswer(), { fields: [f('total', '100'), f('vat_amount', '150')] }));
    const b = pp(Object.assign(goodAnswer(), { fields: [f('total', '0')] }));
    const c = pp(Object.assign(goodAnswer(), { fields: [f('total', 'one hundred')] }));
    return (a.fee.fields.amount === 100 && a.fee.fields.vat_amount === null && a.fee.warnings.includes('vat_above_total')
      && b.fee.fields.amount === null && b.fee.warnings.includes('amount_not_positive') && c.fee.fields.amount === null && c.fee.warnings.includes('amount_format')) || J([a.fee, b.fee, c.fee]);
  });
  await check('dates: due before the invoice date → due_before_invoice (kept, field not valid); a bad date → date_format; currency USD → currency_not_sar', () => {
    const a = pp(Object.assign(goodAnswer(), { fields: [f('invoice_date', '2026-12-10'), f('due_date', '2026-12-01'), f('currency', 'USD')] }));
    const b = pp(Object.assign(goodAnswer(), { fields: [f('due_date', '31/02/2026')] }));
    return (a.fee.fields.due_date === '2026-12-01' && a.fee.warnings.includes('due_before_invoice') && a.fields.find(x => x.name === 'due_date').valid === false
      && a.fee.warnings.includes('currency_not_sar') && a.fee.fields.currency === 'USD' && b.fee.fields.due_date === null && b.fee.warnings.includes('date_format')) || J([a.fee, b.fee]);
  });
  await check('containers: a failing check digit is KEPT with a warning (never a silent drop); a non-container is left out with container_format', () => {
    const r = pp(Object.assign(goodAnswer(), { fields: [f('container_numbers', 'TSTU1234567; HELLO; abcu 123456')] }));
    return (J(r.fee.fields.container_numbers) === J(['TSTU1234567']) && r.fee.warnings.includes('container_check_digit') && r.fee.warnings.includes('container_format')
      && r.fields.find(x => x.name === 'container_numbers').valid === false) || J(r.fee);
  });
  await check('the wrong document: payment_proof / commercial_invoice / other → rejected not_fee_invoice; supplier / appointment invoice → only a doc_type_mismatch warning', () => {
    const rj = ['payment_proof', 'commercial_invoice', 'other'].map(t => pp(Object.assign(goodAnswer(), { doc_type: t })).rejected);
    const s = pp(Object.assign(goodAnswer(), { doc_type: 'supplier_invoice' })), a = pp(Object.assign(goodAnswer(), { doc_type: 'appointment_invoice' }));
    return (rj.every(x => x && x.code === 'wrong_document_type' && x.reason === 'not_fee_invoice') && s.rejected === null && s.fee.warnings.includes('doc_type_mismatch')
      && a.rejected === null && a.fee.detected_type === 'appointment_invoice') || J(rj);
  });
  await check('conflicting values → conflicting_values (the most confident kept); unknown keys / "--" ignored; nothing printed → empty fee fields', () => {
    const r = pp(Object.assign(goodAnswer(), { fields: [f('invoice_number', 'A1', 0.5), f('invoice_number', 'B2', 0.95), f('iban', 'SA00'), f('bl_number', '--')] }));
    const e = pp({ doc_type: 'fee_invoice', document_title: null, fields: [], warnings: [] });
    return (r.fee.fields.invoice_no === 'B2' && r.fee.warnings.includes('conflicting_values') && r.fee.fields.bl_number === null
      && J(e.fee.fields.container_numbers) === '[]' && e.fee.fields.amount === null && e.fields.length === 0 && e.mean_confidence === null) || J(r.fee);
  });

  /* ================================================================== 4. handler.js */
  section('4. handler.js');
  await check('a fee reading: 200, body.fee present, never looked up in document_extractions (not stored, never reused), reserve → bind → settle once', async () => {
    const r = await runHandler({ answer: goodAnswer(), rows: [{ id: 'old', ai_detail: { prompt_version: 'ai-doc-v3' } }] });
    const names = r.log.rpc.map(x => x[0]);
    return (r.res.status === 200 && r.body.fee && r.body.fee.fields.payment_no === '1020304050' && r.body.kind === 'fee_invoice' && r.body.reused === false
      && r.body.extraction_id === null && r.body.usage_id === RES && typeof r.body.source_sha256 === 'string' && !r.log.from.includes('document_extractions')
      && J(names) === J(['ai_reserve', 'ai_bind_source', 'ai_settle']) && r.log.calls.length === 1 && r.log.calls[0].system === X.SYSTEM_FEE) || J({ s: r.res.status, names, from: r.log.from });
  });
  await check('the wrong document: 422 wrong_document_type, reason not_fee_invoice, settled (the model ran)', async () => {
    const r = await runHandler({ answer: Object.assign(goodAnswer(), { doc_type: 'payment_proof' }) });
    return (r.res.status === 422 && r.body.error === 'wrong_document_type' && r.body.reason === 'not_fee_invoice' && r.body.detected_type === 'payment_proof'
      && r.log.rpc.some(x => x[0] === 'ai_settle' && x[1].p_status === 'ok')) || J(r.body);
  });
  await check('another v3 reading carries no `fee` key (earlier answers unchanged byte for byte)', async () => {
    const pay = { doc_type: 'payment_proof', document_title: null, fields: [f('amount', '10')], warnings: [] };
    const r = await runHandler({ answer: pay, body: { doc_type: 'payment_proof' } });
    return (r.res.status === 200 && !('fee' in r.body) && r.body.payment && /if \(out\.fee\) body\.fee = out\.fee;/.test(SRC.handler)) || J(Object.keys(r.body || {}));
  });
  await check('the edge files stay plain classic scripts (no import / export / require / key / fetch in extract.js)', () =>
    (!/^\s*(import|export)\s/m.test(strip(SRC.extract)) && !/\brequire\(/.test(strip(SRC.extract)) && !/\bfetch\(/.test(strip(SRC.extract))
      && !/Deno\.env|process\.env/.test(strip(SRC.extract)) && !/^\s*(import|export)\s/m.test(strip(SRC.handler))) || 'classic');

  /* ================================================================== 5. fee-reader.js pure */
  section('5. fee-reader.js: pure helpers');
  await check('mismatch (mirror of app.fee_mismatch): none when everything is on the transaction (Arabic digits / spaces / dashes / house B/L / reversed container normalised)', () =>
    J(P.mismatch({ importer_no_read: '٧٠٠ ١٢٣', bl_read: 'hb 77', containers_read: ['1234568 TSTU', 'mscu-1234566'] }, TXD, CLIENT)) === '[]' || 'none');
  await check('mismatch: importer ≠ client; B/L not on the transaction; one container missing → [importer, bl, container] in that order', () =>
    J(P.mismatch({ importer_no: '999', bl_number: 'OTHER1', container_numbers: ['TSTU1234568', 'ABCU1234565'] }, TXD, CLIENT)) === J(['importer', 'bl', 'container']) || 'all');
  await check('mismatch: empty values never mismatch; the importer is not compared when the client has no Fasah number; a B/L on a transaction without B/L → bl (as the SQL ANY of an empty list)', () =>
    (J(P.mismatch({}, TXD, CLIENT)) === '[]' && J(P.mismatch({ importer_no_read: '1' }, TXD, { fasah_importer_no: null })) === '[]'
      && J(P.mismatch({ bl_read: 'X1' }, { containers: [] }, null)) === J(['bl']) && J(P.mismatch({ bl_read: 'B9' }, { bls: ['b9'] }, null)) === '[]') || 'empty');
  await check('the SQL it mirrors: app.fee_mismatch returns importer / bl / container; app.fee_ident_norm = 0-9, upper case, no spaces / dashes', () =>
    (/CREATE OR REPLACE FUNCTION app\.fee_mismatch/.test(SRC.mig) && /THEN 'importer' END/.test(SRC.mig) && /THEN 'bl' END/.test(SRC.mig) && /THEN 'container' END/.test(SRC.mig)
      && /app\.fee_ident_norm\(p text\)[\s\S]{0,140}upper\(regexp_replace\(app\.to_western\(coalesce\(p, ''\)\), '\[\[:space:\]-\]\+', '', 'g'\)\)/.test(SRC.mig)
      && P.identNorm(' ab-١٢ 3 ') === 'AB123' && J(P.MISMATCH) === J(['importer', 'bl', 'container'])) || 'sql');
  const today = '2026-12-09';
  await check('tone (mirror of app.fee_tone): grey undocumented; red unpaid past due / older than red_after_days with no due date; never red on an archive / cancelled transaction; yellow mismatch; green paid with proof; none', () => {
    const t = o => P.tone(Object.assign({ status: 'unpaid', fee_type: { red_after_days: 3 }, created_at: '2026-12-08T10:00:00Z', mismatch: [] }, o), today);
    const got = [t({ status: 'undocumented', mismatch: ['bl'] }), t({ due_date: '2026-12-08' }), t({ due_date: '2026-12-09' }), t({ created_at: '2026-12-05T08:00:00Z' }),
      t({ created_at: '2026-12-06T08:00:00Z' }), t({ due_date: '2026-12-01', is_archive: true }), t({ due_date: '2026-12-01', tx_cancelled: true }),
      t({ mismatch: ['container'] }), t({ due_date: '2026-12-01', mismatch: ['bl'] }), t({ status: 'paid', payer: 'office', has_proof: true }),
      t({ status: 'paid', payer: 'client', has_proof: false }), t({ status: 'paid', receipt_document_id: 'd1' }), t({ fee_type: { red_after_days: 0 }, created_at: '2026-12-08T10:00:00Z' })];
    return J(got) === J(['grey', 'red', 'none', 'red', 'none', 'none', 'none', 'yellow', 'red', 'green', 'none', 'green', 'red']) || J(got);
  });
  await check('riyadhToday: UTC+3 (21:30 UTC is already the next day in Riyadh)', () =>
    (P.riyadhToday(Date.parse('2026-12-08T21:30:00Z')) === '2026-12-09' && P.riyadhToday(Date.parse('2026-12-08T20:59:00Z')) === '2026-12-08') || 'tz');
  await check('typeFromHint: Arabic / English hints and labels → the seeded types; unknown → null (never guessed); a hidden type is skipped; a renamed type matches by its own label', () => {
    const got = ['رسوم موانئ', 'Port charges', 'رسوم التفريغ', 'Unloading charges', 'تمديد تخزين', 'Storage extension', 'Demurrage', 'فاتورة إذن التسليم', 'Delivery Order fee', 'xyz', '', null]
      .map(h => P.typeFromHint(h, TYPES));
    const hidden = P.typeFromHint('port', TYPES.map(t => Object.assign({}, t, { hidden: t.code === 'port' })));
    const renamed = P.typeFromHint('رسوم الأرضيات الإضافية', [{ id: 'n1', code: 'yard_extra', label_ar: 'الأرضيات الإضافية', label_en: 'Extra yard' }]);
    return (J(got) === J(['t-port', 't-port', 't-dis', 't-dis', 't-ext', 't-ext', 't-ext', 't-do', 't-do', null, null, null]) && hidden === null && renamed === 'n1') || J({ got, hidden, renamed });
  });
  await check('fromReading → toPayload: the type from the hint, every value from the reading, document_id = the file, ai_usage_id + read_fields (the fee block), payload keys ⊂ the RPC list', () => {
    const res = { usage_id: RES, engine: 'claude-opus-5-5', model: 'claude-opus-5-5', prompt_version: 'ai-doc-v3', fee: pp(goodAnswer()).fee };
    const s = P.fromReading(res, { id: 'doc-1' }, TYPES), p = P.toPayload(s);
    const RPC_KEYS = (SRC.mig.match(/PERFORM app\.only_keys\(p, ARRAY\[([\s\S]*?)\]\);/) || [])[1].match(/'([a-z_]+)'/g).map(x => x.slice(1, -1));
    return (s.fee_type_id === 't-port' && p.fee_type_id === 't-port' && p.invoice_no === 'INV4455' && p.payment_no === '1020304050' && p.amount === 1150 && p.vat_amount === 150
      && p.invoice_date === '2026-12-01' && p.due_date === '2026-12-05' && p.importer_no_read === '700123' && p.bl_read === 'TESTBL001'
      && J(p.containers_read) === J(['TSTU1234568', 'MSCU1234566']) && p.document_id === 'doc-1' && p.ai_usage_id === RES && p.read_fields.fee.fields.amount === 1150
      && p.status === 'unpaid' && p.payer === null && !('paid_at' in p) && Object.keys(p).every(k => RPC_KEYS.includes(k)) && RPC_KEYS.length === 22
      && J(s.warnings) === J(res.fee.warnings) && J(P.toPayload(s, { keepUsage: true }).ai_usage_id) === undefined) || J(p);
  });
  await check('toPayload: payer only when paid (paid_at with it); an edit sends every field (emptied → null) and never a reading it did not make', () => {
    const row = { id: 'f1', version: 3, fee_type: { id: 't-ext' }, issuer_name: 'X', invoice_no: 'A1', amount: 50, containers_read: ['TSTU1234568'], status: 'paid', payer: 'client',
      paid_at: '2026-12-02', document_id: 'd1' };
    const s = P.fromRow(row); s.invoice_no = ''; s.containers_read = '';
    const p = P.toPayload(s);
    const s2 = P.fromRow(row); s2.status = 'unpaid';
    const p2 = P.toPayload(s2);
    return (p.payer === 'client' && p.paid_at === '2026-12-02' && p.invoice_no === null && J(p.containers_read) === '[]' && p.amount === 50 && !('ai_usage_id' in p)
      && p2.payer === null && p2.paid_at === null && p2.status === 'unpaid' && s.version === 3) || J({ p, p2 });
  });
  await check('validate: type required; payer required when paid; VAT ≤ amount; SADAD digits; containers; undocumented only on an archive; paid_at not in the future', () => {
    const s = Object.assign(P.blank(), { status: 'paid', amount: '10', vat_amount: '20', payment_no: '12A', containers_read: 'TSTU1234568, BAD', paid_at: '2026-12-31' });
    const bad = P.validate(s, { today });
    const ok = P.validate(Object.assign(P.blank(), { fee_type_id: 't', amount: '١٠٠٫٥٠', payment_no: '١٢٣ ٤٥', status: 'paid', payer: 'office', paid_at: today }), { today });
    const und = P.validate(Object.assign(P.blank(), { fee_type_id: 't', status: 'undocumented' }), { today, isArchive: false });
    const undA = P.validate(Object.assign(P.blank(), { fee_type_id: 't', status: 'undocumented' }), { today, isArchive: true });
    return (J(bad) === J(['fee_type', 'vat_amount', 'payment_no', 'paid_at', 'containers_read', 'payer']) && J(ok) === '[]' && J(und) === J(['status']) && J(undA) === '[]') || J({ bad, ok, und });
  });
  await check('unreadDocs: fee_invoice / operator_invoice files (classification first) not used by a row, newest first; voided / other kinds / used files left out', () => {
    const docs = [{ id: 'a', kind: 'fee_invoice', uploaded_at: '2026-12-01' }, { id: 'b', kind: 'other', classification: 'fee_invoice', uploaded_at: '2026-12-03' },
      { id: 'c', kind: 'operator_invoice', uploaded_at: '2026-12-02' }, { id: 'd', kind: 'bill_of_lading' }, { id: 'e', kind: 'fee_invoice', voided_at: 'x' },
      { id: 'g', kind: 'fee_invoice', uploaded_at: '2026-12-04' }];
    return J(P.unreadDocs(docs, [{ document_id: 'g' }]).map(d => d.id)) === J(['b', 'c', 'a']) || 'unread';
  });
  await check('containerNorm / parseContainers / containerCheckOk: ISO form, the reversed form, Arabic digits, duplicates once, check digit', () =>
    (P.containerNorm('tstu ١٢٣٤٥٦٨') === 'TSTU1234568' && P.containerNorm('1234568 TSTU') === 'TSTU1234568' && P.containerNorm('TSTU123') === ''
      && J(P.parseContainers('TSTU1234568, tstu-1234568، X1')) === J({ ok: ['TSTU1234568'], bad: ['X1'] }) && P.containerCheckOk('TSTU1234568') && !P.containerCheckOk('TSTU1234567')
      && P.containerCheckOk('MSCU1234566')) || 'ctr');

  /* ================================================================== 6. the section */
  section('6. fee-reader.js: the transaction section (read → review → save)');
  function mkApi(ctx, A, roles, extra) {
    const U = ctx.w.MarsaOps.ui, log = { toasts: [] };
    const api = Object.assign({ orgId: ORG, el: U.el, isEn: () => LANG === 'en', errText: e => (e && (e.code + (e.detail ? ':' + e.detail : ''))) || 'err',
      can: (set) => set === 'opsWriter' && roles.includes('clearance_staff'), label: (d, c) => c, newIdemKey: () => 'idem-1',
      toast: (t, k) => log.toasts.push([t, k]), MarsaApi: A }, extra || {});
    return { api, log };
  }
  const ROWS = [{ id: 'f1', version: 1, transaction_id: TXID, fee_type: TYPES[0], issuer_name: 'شركة الميناء', invoice_no: 'INV-1', payment_no: '123456', amount: 100,
    due_date: '2026-12-01', status: 'unpaid', payer: null, tone: 'red', mismatch: ['bl'], document_id: 'd-used' },
  { id: 'f2', version: 2, transaction_id: TXID, fee_type: TYPES[2], amount: 50, status: 'paid', payer: 'client', tone: 'green', mismatch: [], disbursement: { linked: true } }];
  const DOCS = [{ id: 'd-new', kind: 'fee_invoice', original_name: 'port.pdf', mime_type: 'application/pdf', uploaded_at: '2026-12-08' },
    { id: 'd-used', kind: 'fee_invoice', original_name: 'old.pdf', mime_type: 'application/pdf' }];
  function fakeApi(o) {
    o = o || {};
    const calls = [];
    const A = {
      txFeeInvoices: (id) => { calls.push(['txFeeInvoices', id]); return Promise.resolve({ data: Object.assign({ transaction_id: id, can_edit: true, types: TYPES, rows: o.rows || ROWS }, o.data || {}), error: null }); },
      listDocuments: (q) => { calls.push(['listDocuments', q]); return Promise.resolve({ data: DOCS, error: null }); },
      getClient: (id) => { calls.push(['getClient', id]); return Promise.resolve({ data: CLIENT, error: null }); },
      documentUrl: (d) => { calls.push(['documentUrl', d.id]); return Promise.resolve({ data: 'https://project.example/signed/' + d.id, error: null }); },
      aiExtract: (q) => { calls.push(['aiExtract', q]); return Promise.resolve(o.readError ? { data: null, error: o.readError }
        : { data: { usage_id: RES, engine: 'claude-opus-5-5', model: 'claude-opus-5-5', prompt_version: 'ai-doc-v3', fee: pp(goodAnswer()).fee }, error: null }); },
      saveTxFeeInvoice: (q, opts) => { calls.push(['saveTxFeeInvoice', q, opts]); return Promise.resolve({ data: { id: 'f9', mismatch: o.saveMismatch || [] }, error: null }); }
    };
    return { A, calls };
  }
  const fetchLog = [];
  const fakeFetch = (u) => { fetchLog.push(u); return Promise.resolve({ ok: true, blob: () => Promise.resolve({ size: 1000, _b64: 'JVBERi0x' }) }); };
  async function mount(o) {
    const ctx = context(fakeFetch);
    const { A, calls } = fakeApi(o);
    const { api, log } = mkApi(ctx, A, (o && o.roles) || ['clearance_staff']);
    const root = ctx.document.createElement('div');
    const sec = ctx.w.MarsaOps.txSections.filter(s => s.id === 'fee-invoices')[0];
    await sec.render(root, Object.assign({}, TXD, (o && o.tx) || {}), api);
    await settle();
    return { ctx, root, calls, log, api };
  }
  const q = (root, sel) => root.querySelector(sel);
  const qa = (root, sel) => root.querySelectorAll(sel);
  await check('registered once as tx section fee-invoices (docs tab on the old page); exposed as window.MarsaFeeReader', () => {
    const s = base.w.MarsaOps.txSections.filter(x => x.id === 'fee-invoices');
    return (s.length === 1 && s[0].tab === 'docs' && typeof s[0].render === 'function' && R.render === s[0].render && R.VERSION === 'fee-reader-1') || 'reg';
  });
  await check('the list: rows with the tone WORDS (not colour alone), the mismatch text, the linked-payment warning only on an unpaid row; numbers in LTR monospace; the unread file offered; manual entry offered', async () => {
    const m = await mount();
    const rows = qa(m.root, 'tr.fee-row');
    const t1 = rows[0].textContent, t2 = rows[1].textContent;
    const reads = qa(m.root, '[data-act="fee-read"]');
    const mono = qa(m.root, 'bdi.fee-mono');
    return (rows.length === 2 && /متأخرة/.test(t1) && /البوليصة ليست في المعاملة/.test(t1) && /مسددة ولها إثبات/.test(t2) && !/سداد مسجّل مرتبط/.test(t2)
      && reads.length === 1 && reads[0].getAttribute('data-doc') === 'd-new' && !!q(m.root, '[data-act="fee-manual"]')
      && mono.length >= 3 && mono.every(b => b.getAttribute('dir') === 'ltr' && /monospace/.test(b.getAttribute('style')))
      && m.calls.some(c => c[0] === 'getClient' && c[1] === 'c1') && J(m.calls.find(c => c[0] === 'listDocuments')[1]) === J({ transactionId: TXID })) || m.root.textContent.slice(0, 400);
  });
  await check('«اقرأ فاتورة السداد»: the saved file is fetched (signed URL), read as fee_invoice / ai-doc-v3 for the transaction, and the review form opens — NOTHING saved', async () => {
    const m = await mount();
    q(m.root, '[data-act="fee-read"]').click();
    await settle(20);
    const ai = m.calls.find(c => c[0] === 'aiExtract');
    const form = q(m.root, 'form.fee-form');
    return (ai && ai[1].docType === 'fee_invoice' && ai[1].promptVersion === 'ai-doc-v3' && ai[1].transactionId === TXID && ai[1].file.media_type === 'application/pdf'
      && ai[1].file.data_b64 === 'JVBERi0x' && fetchLog.includes('https://project.example/signed/d-new') && !!form && /راجع ما قُرئ/.test(form.textContent)
      && !m.calls.some(c => c[0] === 'saveTxFeeInvoice') && form.querySelector('select[name="fee_type_id"]').value === 't-port'
      && form.querySelector('input[name="payment_no"]').value === '1020304050' && form.querySelector('input[name="payment_no"]').getAttribute('dir') === 'ltr') || (form ? form.textContent.slice(0, 300) : 'no form');
  });
  await check('the review form: live mismatch from plain code (importer differs → its text), then «حفظ» saves once with the reading (ai_usage_id, read_fields, document_id) and an idempotency key', async () => {
    const m = await mount();
    q(m.root, '[data-act="fee-read"]').click();
    await settle(20);
    const form = q(m.root, 'form.fee-form');
    const imp = form.querySelector('input[name="importer_no_read"]');
    imp.value = '999'; imp.dispatch('input');
    const live = qa(form, '.fee-mm-live').map(x => x.getAttribute('data-mm'));
    form.dispatch('submit', { preventDefault() {} });
    await settle(20);
    const saves = m.calls.filter(c => c[0] === 'saveTxFeeInvoice');
    const p = saves.length ? saves[0][1].payload : {};
    return (J(live) === J(['importer']) && saves.length === 1 && saves[0][1].transactionId === TXID && p.ai_usage_id === RES && p.document_id === 'd-new'
      && p.importer_no_read === '999' && p.read_fields && p.read_fields.fee && saves[0][2].idemKey === 'idem-1' && !q(m.root, 'form.fee-form')
      && m.calls.filter(c => c[0] === 'txFeeInvoices').length === 2) || J({ live, n: saves.length, p });
  });
  await check('a failed reading keeps the file: the reason + «manual entry» message, the same form opens empty with the file attached, still nothing saved', async () => {
    const m = await mount({ readError: { code: 'MRS_AI_WRONG_DOCUMENT', detail: 'not_fee_invoice' } });
    q(m.root, '[data-act="fee-read"]').click();
    await settle(20);
    const form = q(m.root, 'form.fee-form');
    const alert = q(m.root, '.alert');
    form.querySelector('select[name="fee_type_id"]').value = 't-oth'; form.querySelector('select[name="fee_type_id"]').dispatch('change');
    form.dispatch('submit', { preventDefault() {} });
    await settle(20);
    const save = m.calls.find(c => c[0] === 'saveTxFeeInvoice');
    return (!!alert && /MRS_AI_WRONG_DOCUMENT:not_fee_invoice/.test(alert.textContent) && /الملف محفوظ/.test(alert.textContent)
      && save && save[1].payload.document_id === 'd-new' && !('ai_usage_id' in save[1].payload) && save[1].payload.fee_type_id === 't-oth') || (alert ? alert.textContent : 'no alert');
  });
  await check('a form with problems is not sent (the fields are named); «إلغاء» closes it; paid shows the payer and the date', async () => {
    const m = await mount();
    q(m.root, '[data-act="fee-manual"]').click();
    await settle();
    let form = q(m.root, 'form.fee-form');
    const st = form.querySelector('select[name="status"]');
    st.value = 'paid'; st.dispatch('change');
    form = q(m.root, 'form.fee-form');
    const hasPayer = !!form.querySelector('select[name="payer"]') && !!form.querySelector('input[name="paid_at"]');
    const statusOpts = form.querySelector('select[name="status"]').options.map(o => o.value);
    form.dispatch('submit', { preventDefault() {} });
    await settle();
    const msg = q(m.root, '.alert').textContent;
    q(m.root, '[data-act="fee-cancel"]').click();
    await settle();
    return (hasPayer && J(statusOpts) === J(['unpaid', 'paid']) && /نوع الفاتورة/.test(msg) && /من دفع/.test(msg) && !m.calls.some(c => c[0] === 'saveTxFeeInvoice')
      && !q(m.root, 'form.fee-form')) || msg;
  });
  await check('archive transaction: «غير موثّق — أرشيف» offered; a non-writer / cancelled transaction gets no read / manual / edit buttons', async () => {
    const a = await mount({ tx: { is_archive: true } });
    q(a.root, '[data-act="fee-manual"]').click(); await settle();
    const opts = q(a.root, 'select[name="status"]').options.map(o => o.value);
    const r = await mount({ roles: ['accountant'] });
    const c = await mount({ tx: { cancelled_at: '2026-12-01' } });
    const none = x => !q(x.root, '[data-act="fee-read"]') && !q(x.root, '[data-act="fee-manual"]') && !q(x.root, '[data-act="fee-edit"]');
    return (J(opts) === J(['unpaid', 'paid', 'undocumented']) && none(r) && none(c) && qa(r.root, 'tr.fee-row').length === 2) || J(opts);
  });
  await check('«تعديل» opens the row (version kept); saving sends id + version and no reading', async () => {
    const m = await mount();
    q(m.root, '[data-act="fee-edit"]').click(); await settle();
    q(m.root, 'form.fee-form').dispatch('submit', { preventDefault() {} }); await settle(20);
    const s = m.calls.find(c => c[0] === 'saveTxFeeInvoice');
    return (s && s[1].id === 'f1' && s[1].version === 1 && !('ai_usage_id' in s[1].payload) && s[1].payload.invoice_no === 'INV-1') || J(s);
  });

  await check('archive known from the server (tx_fee_invoices.is_archive; the page tx has no is_archive): manual form starts «undocumented», saving it is allowed', async () => {
    const m = await mount({ data: { is_archive: true } });
    q(m.root, '[data-act="fee-manual"]').click(); await settle();
    const form = q(m.root, 'form.fee-form');
    const st = form.querySelector('select[name="status"]');
    const sel = form.querySelector('select[name="fee_type_id"]'); sel.value = 't-oth'; sel.dispatch('change');
    form.dispatch('submit', { preventDefault() {} }); await settle(20);
    const sv = m.calls.find(c => c[0] === 'saveTxFeeInvoice');
    return (st.value === 'undocumented' && sv && sv[1].payload.status === 'undocumented') || J({ st: st.value, sv: sv && sv[1].payload });
  });
  await check('the live mismatch uses the server identifiers (tx_fee_invoices.ident: a linked-only B/L is not a mismatch)', async () => {
    const m = await mount({ data: { ident: { bls: ['LINKEDBL1'], containers: [], fasah_importer_no: null } } });
    q(m.root, '[data-act="fee-manual"]').click(); await settle();
    const form = q(m.root, 'form.fee-form');
    const bl = form.querySelector('input[name="bl_read"]');
    bl.value = 'linkedbl1'; bl.dispatch('input');
    const a = qa(form, '.fee-mm-live').map(x => x.getAttribute('data-mm'));
    bl.value = 'OTHER9'; bl.dispatch('input');
    const b = qa(form, '.fee-mm-live').map(x => x.getAttribute('data-mm'));
    return (J(a) === J([]) && J(b) === J(['bl'])) || J({ a, b });
  });
  await check('a file a row already uses as its invoice without a reading (checklist) is offered for reading; the reading fills THAT row (id + version, its payment state kept)', async () => {
    const rows = [{ id: 'f5', version: 4, transaction_id: TXID, fee_type: TYPES[0], status: 'paid', payer: 'office', tone: 'none', mismatch: [], document_id: 'd-new', has_reading: false }];
    const m = await mount({ rows });
    const btn = q(m.root, '[data-act="fee-read"]');
    btn.click(); await settle(20);
    const form = q(m.root, 'form.fee-form');
    form.dispatch('submit', { preventDefault() {} }); await settle(20);
    const sv = m.calls.find(c => c[0] === 'saveTxFeeInvoice');
    const p = sv ? sv[1].payload : {};
    return (btn.getAttribute('data-doc') === 'd-new' && sv && sv[1].id === 'f5' && sv[1].version === 4 && p.ai_usage_id === RES && p.document_id === 'd-new'
      && p.status === 'paid' && p.payer === 'office' && p.payment_no === '1020304050') || J({ sv: sv && sv[1] });
  });
  await check('a closed review form keeps the reading: reopening the same file reads it once (no second billed reading)', async () => {
    const m = await mount();
    q(m.root, '[data-act="fee-read"]').click(); await settle(20);
    q(m.root, '[data-act="fee-cancel"]').click(); await settle();
    q(m.root, '[data-act="fee-read"]').click(); await settle(20);
    const n = m.calls.filter(c => c[0] === 'aiExtract').length;
    return (n === 1 && !!q(m.root, 'form.fee-form') && q(m.root, 'input[name="payment_no"]').value === '1020304050') || n;
  });
  await check('pure: unreadDocs keeps a file used by a row without a reading; mergeReading keeps the row identity and fills read values', () => {
    const docs = [{ id: 'x', kind: 'operator_invoice' }, { id: 'y', kind: 'fee_invoice' }];
    const u = P.unreadDocs(docs, [{ document_id: 'x', has_reading: false }, { document_id: 'y', has_reading: true }]).map(d => d.id);
    const mr = P.mergeReading({ id: 'r', version: 3, fee_type: { id: 't1' }, status: 'paid', payer: 'client', amount: null },
      Object.assign(P.blank(), { amount: '12.00', invoice_no: 'A1', document_id: 'x', ai_usage_id: 'u', read_fields: { a: 1 }, fee_type_id: 't2' }));
    return (J(u) === J(['x']) && mr.id === 'r' && mr.version === 3 && mr.fee_type_id === 't1' && mr.status === 'paid' && mr.payer === 'client' && mr.amount === '12.00'
      && mr.invoice_no === 'A1' && mr.ai_usage_id === 'u' && P.rowForDoc('x', [{ document_id: 'x', has_reading: false }]) && !P.rowForDoc('y', [{ document_id: 'y', has_reading: true }])) || J({ u, mr });
  });

  /* ================================================================== 7. tx-view.js, i18n, static */
  section('7. tx-view.js, i18n, static rules');
  const V = base.w.MarsaOps.views.txv._pure;
  await check('tx-view: fee_invoice offered on drop, belongs to «نشطة» (customs_declaration), the section mounted there; operator_invoice unchanged', () =>
    (V.KINDS.includes('fee_invoice') && V.STAGE_OF_KIND.fee_invoice === 'customs_declaration' && V.STAGE_OF_KIND.operator_invoice === 'under_billing'
      && V.SECTIONS_OF.customs_declaration.indexOf('fee-invoices') === 3) || J(V.SECTIONS_OF.customs_declaration));
  await check('tx-view kindFromName: SADAD / port / discharge / extension / سداد / موانئ / تمديد / تفريغ → fee_invoice (before the generic invoice rule); others unchanged', () => {
    const got = ['SADAD bill.pdf', 'port_invoice.pdf', 'Discharge 55.pdf', 'extension-inv.jpg', 'فاتورة سداد.pdf', 'فاتورة موانئ.pdf', 'تمديد.pdf', 'تفريغ.png',
      'Commercial Invoice.pdf', 'MSC BL 123.pdf', 'report.pdf', 'support.pdf', 'بيان جمركي - ميناء جدة.pdf', 'بيان_تفريغ.pdf', 'إثبات سداد.pdf', 'إيصال سداد.jpg'].map(V.kindFromName);
    return J(got) === J(['fee_invoice', 'fee_invoice', 'fee_invoice', 'fee_invoice', 'fee_invoice', 'fee_invoice', 'fee_invoice', 'fee_invoice',
      'commercial_invoice', 'bill_of_lading', null, null, 'customs_declaration', 'customs_declaration', null, null]) || J(got);
  });
  await check('i18n feer: ar and en have the same keys; every T(\'…\') literal of fee-reader.js exists; a w_ text for every server warning code of postProcessFee; digits 0-9 only', () => {
    const ar = Object.keys(dicts.ar).filter(k => k.startsWith('feer.')), en = Object.keys(dicts.en).filter(k => k.startsWith('feer.'));
    const used = (SRC.reader.match(/\bT\('([a-z_]+)'/g) || []).map(s => 'feer.' + s.slice(3, -1)).filter(k => !/_$/.test(k));   // 'c_' + col: the families below
    const fam = ['st_unpaid', 'st_paid', 'st_undocumented', 'payer_office', 'payer_client', 'tone_red', 'tone_yellow', 'tone_green', 'tone_grey', 'tone_none',
      'mm_importer', 'mm_bl', 'mm_container', 'err_too_large'].map(k => 'feer.' + k);
    const fields = ['fee_type', 'issuer_name', 'invoice_no', 'payment_no', 'amount', 'vat_amount', 'invoice_date', 'due_date', 'importer_no_read', 'bl_read',
      'containers_read', 'status', 'payer', 'paid_at', 'note'].map(k => 'feer.f_' + k);
    const cols = ['type', 'issuer', 'invoice_no', 'payment_no', 'amount', 'due_date', 'status', 'payer', 'tone', 'actions'].map(k => 'feer.c_' + k);
    const pfee = SRC.extract.slice(SRC.extract.indexOf('function postProcessFee'), SRC.extract.indexOf('// one key of a shipping reading'));
    const codes = Array.from(new Set((pfee.match(/W\('server', '([a-z_]+)'/g) || []).map(s => s.replace(/W\('server', '|'/g, ''))));
    const missing = [].concat(used, fam, fields, cols, codes.map(c => 'feer.w_' + c)).filter(k => !ar.includes(k) || !en.includes(k));
    return (J(ar.slice().sort()) === J(en.slice().sort()) && !missing.length && codes.length >= 12 && !/[٠-٩۰-۹]/.test(SRC.feer)) || J({ missing, codes });
  });
  await check('i18n ops: txv_kind_fee_invoice + doc_fee_invoice in ar and en', () => {
    const ctx = { window: {} }; vm.runInNewContext(SRC.opsDict, ctx); const D = ctx.window.MarsaOpsDict;
    return (D.ar.txv_kind_fee_invoice === 'فاتورة سداد' && D.en.txv_kind_fee_invoice === 'Fee invoice' && !!D.ar.doc_fee_invoice && !!D.en.doc_fee_invoice) || 'ops dict';
  });
  await check('fee-reader.js / feer.js: strict-mode IIFE, ES5 only, no innerHTML / document.write, compile; no hard-coded Arabic UI text in fee-reader.js (strings via feer)', () => {
    const a = strip(SRC.reader), b = strip(SRC.feer);
    [SRC.reader, SRC.feer, SRC.view].forEach(s => new vm.Script(s));
    // Arabic appears only in the normaliser / the type-hint word lists, never as a UI text (text: '…' / a label)
    const uiArabic = (a.match(/(text|placeholder|title|'aria-label'):\s*'[^'\n]*[\u0600-\u06FF]/g) || []);
    return (!/=>/.test(a) && !/\b(let|const|class)\s/.test(a) && !/`/.test(a) && !/=>/.test(b) && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SRC.reader)
      && /^\(function \(\) \{\s*'use strict';/m.test(SRC.reader.replace(/^\/\*[\s\S]*?\*\/\s*/, ''))
      && !uiArabic.length) || J(uiArabic);
  });
  await check('nothing in the reading path writes on its own: fee-reader.js calls saveTxFeeInvoice only from submit(); the edge function never saves a fee reading', () => {
    const n = (SRC.reader.match(/'saveTxFeeInvoice'/g) || []).length;
    const sub = SRC.reader.slice(SRC.reader.indexOf('function submit()'));
    return (n === 1 && /'saveTxFeeInvoice'/.test(sub) && !/saveExtraction|document_extractions/.test(SRC.reader)
      && !/save_tx_fee_invoice|tx_fee_invoices/.test(strip(SRC.handler))) || 'writes';
  });

  if (!QUIET || fail) { console.log(''); fails.forEach(x => console.log('FAIL  ' + x)); }
  console.log((fail ? 'FAILED' : 'OK') + ' — ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
