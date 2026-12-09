#!/usr/bin/env node
/*
  Marsa (مرسى) — phase 4: the automatic opening search, WORKER side (invoice_lookup mode 'opening', the contract in the header
  of supabase/migrations/20261217000100_acct_opening_search.sql). LOCAL TESTS ONLY. No real Daftra, no key, NO NETWORK:
  globalThis.fetch throws and every section asserts it was never called; the live adapter (daftra-live.js) talks to the
  in-memory fake Daftra API v2 (tests/lib/fake-daftra-server.js) through its socket-free stub transport (server.inProcess()).

  Sections
    0. static: the opening lookup is in the worker, the job kind stays read-only, the bundle carries it
    1. daftra-live.js findInvoiceByReference: case / whitespace-insensitive references; the owner's "none" proof
       (verified) accepted only from a complete, really filtered po_number result; the probe reports po_number kept
    2. worker runJob, mode 'opening' (live adapter over the stub, contexts in the DB contract shape): step 1 (ref, old
       reference in another case / spacing, reference_lookup_incomplete → complete:false), step 2 (BL / container in the
       custom fields, the notes, a line; keywords with and without notes / lines coverage), step 3 (client + date window,
       another transaction's reference excluded), the read budget → complete:false, a transient failure → retry, GET only;
       the mock adapter answers the same contract
    3. end to end: PGlite (shim + every migration + seed) + the REAL worker + the live adapter over the stub. Every row of
       the decision table: none + on → exactly ONE POST draft:1; none + search_only → zero POST; one reference hit
       (draft / issued, the old reference) → linked, no POST, no PUT; two hits → candidates; another client → blocked;
       BL / container in notes / line / custom field → candidates; client + date → candidates; the read budget → incomplete;
       a lost POST response then the rerun → ONE invoice; reference_lookup_incomplete → incomplete, then the owner's stamp
       after a probe (po_number kept) → the draft; every request passes the DAFTRA_LIVE_ALLOWED guard

  usage:
    NODE_PATH=/path/to/node_modules node supabase/tests/acct-opening-worker-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || '/Users/apple/Downloads/marsa-website';
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const FN = path.join(SUPA, 'functions', 'daftra-sync');
const MIG_DIR = path.join(SUPA, 'migrations');

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in acct-opening-worker-tests'); };

const AD = require(path.join(FN, 'adapter.js'));
const DL = require(path.join(FN, 'daftra-live.js'));
const { createMockAdapter } = require(path.join(FN, 'mock-adapter.js'));
const { createWorker, runJob } = require(path.join(FN, 'worker.js'));
const FDS = require(path.join(SUPA, 'tests', 'lib', 'fake-daftra-server.js'));
const DEPS = Object.assign({}, AD, DL);

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { console.log('\n== ' + t); }
const J = x => JSON.stringify(x);
async function check(name, fn) {
  try {
    const r = await fn();
    if (r === true || r === undefined) pass(name);
    else fail(name, typeof r === 'string' ? r : 'assertion false');
  } catch (e) { fail(name, 'threw: ' + (e && (e.stack || e.message))); }
}
const errOf = async p => { try { await p; return null; } catch (e) { return e; } };

const KEY = 'dk_TEST_opening-NOT-A-REAL-KEY';               // test value only
const CLOCK_ISO = '2026-11-10T09:00:00.000Z';
const clock = () => CLOCK_ISO;
const HF5 = { allow_draft_update: false, allow_product_create: false, products: 'resolve_only' };
const KSA_ACC = { ok: true, reason: null, currency: 'SAR', country: 'SA', vat_15: true, enforced: true };
const MAP = { fields: { declaration_no: { key: 'cf_decl' }, declaration_date: { key: 'cf_date' }, bl: { key: 'cf_bl' }, containers: { key: 'cf_ctr' } } };
const conn = o => Object.assign({ mode: 'live', status: 'connected', policy: HF5, account: KSA_ACC, custom_field_map: MAP, today: '2026-11-10', time_zone: 'Asia/Riyadh' }, o || {});

function liveOf(S, o) {
  return AD.createRealAdapter(Object.assign({ impl: DL.createDaftraLive, deps: DEPS, http: S.inProcess(), apiKey: KEY, baseUrl: 'http://127.0.0.1:9999/api2', allowLoopback: true,
    expectSubdomain: 'marsa-fake', clock, timeouts: { read: 2000, write: 2000 }, deadlineMs: 8000 }, o || {}));
}
function fresh(o) {
  const S = FDS.createFakeDaftraServer(Object.assign({ apiKey: KEY }, o || {}));
  const cl = S.control.addClient({ business_name: 'عميل الاختبار', client_number: 'C-100' });
  const other = S.control.addClient({ business_name: 'عميل آخر', client_number: 'C-200' });
  return { S, cl, other };
}
// an invoice_lookup mode 'opening' context (app.bill_job_context, 20261217000100)
function openCtx(o) {
  const x = Object.assign({ ref: 'CC-2026-000101', legacy: null, client: null, bls: ['BLOPEN1'], ctrs: ['TSTU7000001'], decls: ['DCL-OPEN-1'], date: '2026-11-05',
    window: 10, verified: false, policyVerified: false }, o || {});
  const refs = [{ ref: x.ref, kind: 'ref' }].concat(x.legacy ? [{ ref: x.legacy, kind: 'legacy_ref' }] : []);
  return {
    job: { id: 'j-open', org_id: 'org-1', kind: 'invoice_lookup', attempt_no: 1, options: { mode: 'opening', search_id: 's-1' }, previous_status: 'queued' },
    attempt_id: 'att-open',
    connection: conn({ policy: Object.assign({}, HF5, { ref_lookup_verified: x.policyVerified }) }),
    transaction: { id: 't-1', ref: x.ref, client_external_id: x.client, declaration_nos: x.decls, bl_numbers: x.bls, containers: x.ctrs, cargo_unit_type: 'container',
      legacy_ref: x.legacy, declaration_date: x.date },
    lookup: { mode: 'opening', number: null, search_id: 's-1', refs, declaration_date: x.date, window_days: x.window, max_keys: 5, ref_lookup_verified: x.verified }
  };
}
const byId = (r, id) => (r.effects.invoices || []).find(i => i.external_invoice_id === String(id));
const nonGet = S => S.requests.filter(r => r.method !== 'GET');

/* ================================================================== 0. static */
async function secStatic() {
  section('0. static: the opening lookup in the worker, read-only kind, the bundle');
  const strip = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  await check('worker.js: invoice_lookup dispatches mode opening to openingLookup; the owner stamp reaches invoicePush and the platform-ref lookups only (never an old-system ref)', () => {
    const w = strip(fs.readFileSync(path.join(FN, 'worker.js'), 'utf8'));
    return (/lk\.mode === 'opening'/.test(w) && /async function openingLookup\(R, ctx\)/.test(w) && /findInvoiceByReference\(reference, \{ verified: refVerified\(ctx\) \}\)/.test(w)
      && /findInvoiceByReference\(String\(r\.ref\), \{ caseInsensitive: true, verified: verified && r\.kind === 'ref', scanMemo \}\)/.test(w)) || 'worker';
  });
  await check('invoice_lookup stays a READ-ONLY kind (never in WRITE_KINDS): the recorder refuses any write it might attempt', () =>
    (AD.READ_ONLY_KINDS.includes('invoice_lookup') && !AD.WRITE_KINDS.includes('invoice_lookup')) || J({ ro: AD.READ_ONLY_KINDS, w: AD.WRITE_KINDS }));
  await check('the opening code has no fetch / env / console and no literal old-system prefix', () => {
    const all = ['worker.js', 'daftra-live.js', 'mock-adapter.js'].map(f => strip(fs.readFileSync(path.join(FN, f), 'utf8'))).join('\n');
    return (!/\bfetch\s*\(|process\.env|\bDeno\.|console\./.test(all) && !/RHK-/.test(all)) || 'static';
  });
  await check('python3 scripts/bundle-edge-function.py daftra-sync → the bundle carries openingLookup, refVerified, caseInsensitive and line_texts', () => {
    const out = execFileSync('python3', ['-I', path.join(ROOT, 'scripts', 'bundle-edge-function.py'), 'daftra-sync'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const need = ['openingLookup', 'refVerified', 'caseInsensitive', 'line_texts', 'client_date'];
    return need.every(n => out.includes(n)) || 'missing: ' + need.filter(n => !out.includes(n)).join(', ');
  });
}

/* ================================================================== 1. findInvoiceByReference */
async function secReference() {
  section('1. daftra-live.js findInvoiceByReference: case-insensitive references, the owner\'s "none" proof, the probe');
  await check('caseInsensitive: «old -501» (another case, a space) is found for OLD-501; the exact lookup does not see it', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'old -501', draft: 0, no: '000501' });
    const L = liveOf(S);
    const a = await L.findInvoiceByReference('OLD-501', { caseInsensitive: true });
    const b = await L.findInvoiceByReference('OLD-501');
    return (a.length === 1 && a[0].id === id && b.length === 0 && nonGet(S).length === 0) || J({ a, b });
  });
  await check('caseInsensitive runs every try: the po_number filter finds OLD-501 exactly, its twin «old-501» (keywords / scan) is returned too', async () => {
    const { S, cl } = fresh();
    const a = S.control.addInvoice({ client_id: cl, po_number: 'OLD-501', draft: 0 });
    const b = S.control.addInvoice({ client_id: cl, po_number: 'old-501', draft: 1 });
    const r = await liveOf(S).findInvoiceByReference('OLD-501', { caseInsensitive: true });
    return (J(r.map(x => x.id).sort()) === J([a, b].sort())) || J(r);
  });
  await check('caseInsensitive: a reference given with whitespace is searched without it (no malformed-reference refusal)', async () => {
    const { S, cl } = fresh();
    S.control.addInvoice({ client_id: cl, po_number: 'OLD-77', draft: 0 });
    const a = await liveOf(S).findInvoiceByReference(' OLD- 77 ', { caseInsensitive: true });
    return (a.length === 1 && S.requests.some(r => r.query.po_number === 'OLD-77')) || J(a);
  });
  const big = o => {
    const f = fresh(o);
    for (let i = 0; i < 5; i++) f.S.control.addInvoice({ client_id: f.other, po_number: 'UI-' + i, draft: 0 });
    return f;
  };
  const lim = { limits: { invoiceScanPages: 1, invoiceScanLimit: 2 } };
  await check('no proof (scan bounded, no platform invoice in it): reference_lookup_incomplete — with or without caseInsensitive', async () => {
    const { S } = big();
    const e1 = await errOf(liveOf(S, lim).findInvoiceByReference('CC-2026-000900'));
    const e2 = await errOf(liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { caseInsensitive: true }));
    return (e1 && e1.code === 'reference_lookup_incomplete' && e2 && e2.code === 'reference_lookup_incomplete') || J({ e1, e2 });
  });
  await check('verified (the owner\'s stamp): a complete po_number filter that carries only the reference proves "none" → []', async () => {
    const { S } = big();
    const r = await liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { verified: true });
    return (Array.isArray(r) && r.length === 0 && nonGet(S).length === 0) || J(r);
  });
  await check('verified does NOT help when the po_number filter is ignored (PO numbers off: every invoice comes back) → still incomplete', async () => {
    const { S } = big({ poNumbers: false });
    const e = await errOf(liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { verified: true }));
    return (e && e.code === 'reference_lookup_incomplete') || J(e);
  });
  await check('verified never hides a hit: an invoice carrying the reference is still returned', async () => {
    const { S, cl } = big();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000900', draft: 1 });
    const r = await liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { verified: true });
    return (r.length === 1 && r[0].id === id) || J(r);
  });
  await check('caseInsensitive hits carry complete:false when the scan was bounded and nothing proves every spelling was seen; complete:true with the proof', async () => {
    const { S, cl } = big();
    S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000900', draft: 1 });
    const a = await liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { caseInsensitive: true });
    const b = await liveOf(S, lim).findInvoiceByReference('CC-2026-000900', { caseInsensitive: true, verified: true });
    const c = await liveOf(S).findInvoiceByReference('CC-2026-000900', { caseInsensitive: true });
    return (a.length === 1 && a.complete === false && b.complete === true && c.complete === true && JSON.stringify(a).indexOf('complete') === -1) || J({ a: a.complete, b: b.complete, c: c.complete });
  });
  await check('probe: a platform invoice (notes marker = po_number) among the newest → evidence «po_number kept» (what the owner stamp requires)', async () => {
    const { S, cl } = big();
    S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000001', notes: '[MARSA-REF:CC-2026-000001]', draft: 1, api: true });
    const p = await liveOf(S).probe();
    const { S: S2 } = big();
    const p2 = await liveOf(S2).probe();
    const ev = p.capabilities['invoices.search_by_reference'].evidence, ev2 = p2.capabilities['invoices.search_by_reference'].evidence;
    return (/po_number kept/i.test(ev) && !/po_number kept/i.test(ev2) && nonGet(S).length === 0) || J({ ev, ev2 });
  });
  await check('an invoice read reports line_texts (item + description, the line marker removed)', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, draft: 0, items: [{ item: 'أجور تخليص [MRSL-0000000000000001]', description: 'حاوية TSTU 700000-1' }, 'شحن BL-77'] });
    const v = await liveOf(S).getInvoice(id);
    return J(v.line_texts) === J(['أجور تخليص حاوية TSTU 700000-1', 'شحن BL-77']) || J(v.line_texts);
  });
  await check('the stub transport never touched the network', () => fetchCalls === 0 || 'fetch calls: ' + fetchCalls);
}

/* ================================================================== 2. worker runJob mode opening */
async function secWorker() {
  section('2. worker runJob, invoice_lookup mode opening (live adapter over the stub)');
  const run = (ctx, L) => runJob(ctx, L, { deps: DEPS, clock });
  await check('nothing anywhere: outcome ok, the contract shape, every step complete with 0 hits; GET only', async () => {
    const { S, cl } = fresh();
    const r = await run(openCtx({ client: cl }), liveOf(S));
    return (r.outcome === 'ok' && r.effects.transaction_id === 't-1' && r.effects.search_id === 's-1' && J(r.effects.invoices) === '[]'
      && J(r.effects.steps) === J({ 1: { complete: true, hits: 0 }, 2: { complete: true, hits: 0 }, 3: { complete: true, hits: 0 } }) && nonGet(S).length === 0) || J(r);
  });
  await check('step 1: the transaction ref on a draft → {step 1, by ref, matched}; the same invoice also carrying the container stays ONE row at step 1', async () => {
    const { S, cl } = fresh({ keywordsCoverNotes: true });
    const id = S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000101', notes: 'TSTU7000001', draft: 1 });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (r.effects.invoices.length === 1 && J(h.match) === J({ step: 1, by: 'ref', matched: 'CC-2026-000101' }) && h.client_id === cl && h.remote_state === 'draft'
      && r.effects.steps[1].hits === 1 && r.effects.steps[2].hits === 0) || J(r.effects);
  });
  await check('step 1: the old reference in another case / with a space → by legacy_ref, matched = what Daftra holds (SQL compares it normalised)', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'old- 501', draft: 0, no: '000501' });
    const r = await run(openCtx({ client: cl, legacy: 'OLD-501' }), liveOf(S));
    const h = byId(r, id);
    return (h && h.match.step === 1 && h.match.by === 'legacy_ref' && h.match.matched === 'old- 501' && h.remote_state === 'issued' && h.daftra_number === '000501') || J(r.effects);
  });
  await check('step 1: reference_lookup_incomplete is NOT an error: outcome ok, step 1 complete:false (error reference_lookup_incomplete)', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 5; i++) S.control.addInvoice({ client_id: S.control.addClient({ business_name: 'x' + i }), po_number: 'UI-' + i, draft: 0 });
    const r = await run(openCtx({ client: cl }), liveOf(S, { limits: { invoiceScanPages: 1, invoiceScanLimit: 2 } }));
    return (r.outcome === 'ok' && r.effects.steps[1].complete === false && r.effects.steps[1].error === 'reference_lookup_incomplete' && r.effects.steps[2].complete === true) || J(r);
  });
  await check('step 1 with the stamp (lookup.ref_lookup_verified): the same account proves "none" → step 1 complete', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 5; i++) S.control.addInvoice({ client_id: S.control.addClient({ business_name: 'x' + i }), po_number: 'UI-' + i, draft: 0 });
    const L = liveOf(S, { limits: { invoiceScanPages: 1, invoiceScanLimit: 2 } });
    const a = await run(openCtx({ client: cl, verified: true }), L);
    const b = await run(openCtx({ client: cl, policyVerified: true }), L);
    return (a.effects.steps[1].complete === true && b.effects.steps[1].complete === true) || J({ a: a.effects.steps, b: b.effects.steps });
  });
  await check('step 1: ONE hit but the scan was bounded without proof → step 1 complete:false (ref_scan_bounded): never auto-linked', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 5; i++) S.control.addInvoice({ client_id: S.control.addClient({ business_name: 'x' + i }), po_number: 'UI-' + i, draft: 0 });
    const id = S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000101', draft: 1 });
    const r = await run(openCtx({ client: cl }), liveOf(S, { limits: { invoiceScanPages: 1, invoiceScanLimit: 2 } }));
    const h = byId(r, id);
    return (h && h.match.step === 1 && r.effects.steps[1].complete === false && r.effects.steps[1].error === 'ref_scan_bounded') || J(r.effects);
  });
  await check('step 1: the owner stamp never proves "none" for an OLD-system reference (only for the platform ref) → bounded scan: complete:false', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 5; i++) S.control.addInvoice({ client_id: S.control.addClient({ business_name: 'x' + i }), po_number: 'UI-' + i, draft: 0 });
    const r = await run(openCtx({ client: cl, legacy: 'OLD-501', verified: true }), liveOf(S, { limits: { invoiceScanPages: 1, invoiceScanLimit: 2 } }));
    const scans = S.requests.filter(q => q.path === 'invoices.json' && q.query.sort === 'id' && !q.query.client_id && !q.query.keywords && !q.query.po_number).length;
    return (r.effects.steps[1].complete === false && r.effects.steps[1].error === 'reference_lookup_incomplete' && scans === 1) || J({ s: r.effects.steps, scans });
  });
  await check('step 2: the container in the NOTES (keywords do not cover notes): found through the client\'s recent invoices → where notes', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'UI-9', notes: 'شحنة الحاوية TSTU 700000-1', draft: 0, date: '2026-11-04' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && J(h.match) === J({ step: 2, by: 'container', matched: 'TSTU7000001', where: 'notes' }) && r.effects.steps[2].complete === true) || J(r.effects);
  });
  await check('step 2: the BL in a LINE item (read in full) → where line; the BL wins over the container on the same invoice', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'UI-8', draft: 0, date: '2026-11-06', items: [{ item: 'تخليص', description: 'بوليصة BLOPEN1 حاوية TSTU7000001' }] });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && J(h.match) === J({ step: 2, by: 'bl', matched: 'BLOPEN1', where: 'line' }) && S.requests.some(q => q.path === 'invoices/' + id + '.json')) || J(r.effects);
  });
  await check('step 2: the declaration number in a CUSTOM FIELD → where custom_field (fields reported too)', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'UI-7', draft: 0, date: '2026-11-06', custom: { cf_decl: ['DCL-OPEN-1'] } });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && J(h.match) === J({ step: 2, by: 'declaration', matched: 'DCL-OPEN-1', where: 'custom_field' }) && h.fields.declaration_no === 'DCL-OPEN-1') || J(r.effects);
  });
  await check('step 2: another client\'s old invoice found by keywords (notes covered) → reported with its client (SQL decides: conflict)', async () => {
    const { S, cl, other } = fresh({ keywordsCoverNotes: true, keywordsCoverLines: true });
    const id = S.control.addInvoice({ client_id: other, notes: 'BLOPEN1', draft: 0, date: '2025-01-01' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && h.match.step === 2 && h.match.by === 'bl' && h.client_id === other && S.requests.some(q => q.query.keywords === 'BLOPEN1')) || J(r.effects);
  });
  await check('step 2: an OLD invoice of the client (before the horizon) is not read in full; its line is not seen; step still complete', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'UI-6', draft: 0, date: '2026-08-01', items: ['TSTU7000001'] });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    return (!byId(r, id) && !S.requests.some(q => q.path === 'invoices/' + id + '.json') && r.effects.steps[2].complete === true) || J(r.effects);
  });
  await check('step 2: the read budget runs out (30 recent invoices without the keys) → complete:false (budget), nothing claimed', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 30; i++) S.control.addInvoice({ client_id: cl, po_number: 'UI-B' + i, draft: 0, date: '2026-11-03' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const reads = S.requests.filter(q => /^invoices\/\d+\.json$/.test(q.path)).length;
    // nothing claimed at steps 1 / 2 (the 30 invoices near the date are step-3 suggestions only)
    return (r.outcome === 'ok' && r.effects.steps[2].complete === false && r.effects.steps[2].error === 'budget' && reads === 25
      && r.effects.invoices.every(x => x.match.step === 3)) || J({ s: r.effects.steps, reads });
  });
  await check('step 2/3: no linked client → steps 2 and 3 complete:false (client_not_linked); keywords still searched', async () => {
    const { S } = fresh();
    const r = await run(openCtx({ client: null }), liveOf(S));
    return (r.effects.steps[2].complete === false && r.effects.steps[2].error === 'client_not_linked' && r.effects.steps[3].complete === false
      && S.requests.some(q => q.query.keywords === 'BLOPEN1')) || J(r.effects.steps);
  });
  await check('step 2: the client has more invoices than the pages allow, all recent → complete:false (client_pages)', async () => {
    const { S, cl } = fresh();
    for (let i = 0; i < 305; i++) S.state.invoices.push({ Invoice: { id: String(5000 + i), client_id: cl, draft: 0, no: 'N' + i, po_number: 'UI-P' + i, date: '2026-11-04', currency_code: 'SAR' }, items: [], payments: [] });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    return (r.effects.steps[2].complete === false && r.effects.steps[3].complete === false && ['client_pages', 'budget'].includes(r.effects.steps[2].error)) || J(r.effects.steps);
  });
  await check('step 3: the client\'s invoices within the window → {step 3, client_date}, also one carrying another reference (never dropped silently: SQL drops it only when it is behind an intent); a date outside the window is left out', async () => {
    const { S, cl } = fresh();
    const near = S.control.addInvoice({ client_id: cl, draft: 0, date: '2026-11-08' });
    const other = S.control.addInvoice({ client_id: cl, po_number: 'CC-2026-000055', draft: 0, date: '2026-11-06' });
    const far = S.control.addInvoice({ client_id: cl, draft: 0, date: '2026-10-20' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, near);
    const ho = byId(r, other);
    return (h && J(h.match) === J({ step: 3, by: 'client_date', matched: '2026-11-08' }) && ho && ho.match.step === 3 && !byId(r, far) && r.effects.steps[3].hits === 2
      && r.effects.steps[3].complete === true) || J(r.effects);
  });
  await check('step 2: the BL typed in the invoice REFERENCE field (no notes, no lines) → {step 2, by bl, where reference}', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'BLOPEN1', draft: 0, date: '2026-11-05' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && h.match.step === 2 && h.match.by === 'bl' && h.match.where === 'reference') || J(r.effects);
  });
  await check('step 2: a container typed with Arabic-Indic digits in the notes is matched (٠-٩ read as 0-9)', async () => {
    const { S, cl } = fresh();
    const id = S.control.addInvoice({ client_id: cl, po_number: 'UI-AR', notes: 'حاوية TSTU ٧٠٠٠٠٠١', draft: 0, date: '2026-11-04' });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    const h = byId(r, id);
    return (h && h.match.step === 2 && h.match.by === 'container' && h.match.where === 'notes') || J(r.effects);
  });
  await check('step 2: a container is also searched by keyword in its compact spelling (TSTU7000001)', async () => {
    const { S, cl } = fresh();
    await run(openCtx({ client: cl, ctrs: ['TSTU 7000001'] }), liveOf(S));
    const kws = S.requests.map(q => q.query && q.query.keywords).filter(Boolean);
    return (kws.includes('TSTU 7000001') && kws.includes('TSTU7000001')) || J(kws);
  });
  await check('step 1: lookup.refs_incomplete (an old-system reference that could not be searched) → step 1 complete:false with that code', async () => {
    const { S, cl } = fresh();
    const c = openCtx({ client: cl });
    c.lookup.refs_incomplete = 'legacy_ref_unsearched';
    const r = await run(c, liveOf(S));
    return (r.outcome === 'ok' && r.effects.steps[1].complete === false && r.effects.steps[1].error === 'legacy_ref_unsearched') || J(r.effects.steps);
  });
  await check('window_days 0: only the declaration day itself', async () => {
    const { S, cl } = fresh();
    const same = S.control.addInvoice({ client_id: cl, draft: 0, date: '2026-11-05' });
    const next = S.control.addInvoice({ client_id: cl, draft: 0, date: '2026-11-06' });
    const r = await run(openCtx({ client: cl, window: 0 }), liveOf(S));
    return (byId(r, same) && !byId(r, next)) || J(r.effects);
  });
  await check('a transient failure (HTTP 503 on a listing) → outcome retry (the search is repeated), never an "incomplete" answer', async () => {
    const { S, cl } = fresh();
    S.faults.push({ method: 'GET', path: /^invoices\.json$/, status: 503 });
    const r = await run(openCtx({ client: cl }), liveOf(S));
    return (r.outcome === 'retry' && !r.effects.steps) || J(r);
  });
  await check('a malformed old reference (validation) → step 1 complete:false, outcome ok', async () => {
    const { S, cl } = fresh();
    const r = await run(openCtx({ client: cl, legacy: 'OLD-#5' }), liveOf(S));
    return (r.outcome === 'ok' && r.effects.steps[1].complete === false && r.effects.steps[1].error === 'invoice_ref') || J(r.effects);
  });
  await check('no search id → failed (validation), nothing requested', async () => {
    const { S, cl } = fresh();
    const c = openCtx({ client: cl });
    delete c.lookup.search_id; c.job.options = { mode: 'opening' };
    const r = await run(c, liveOf(S));
    return (r.outcome === 'failed' && S.requests.length === 0) || J(r);
  });
  await check('the mock adapter answers the same contract: old reference case-insensitive, the container in a line, client + date', async () => {
    const m = createMockAdapter({ orgId: 'org-1', deps: AD, clock });
    const c = m.control.addClient({ name: 'عميل', ref: 'C-1' });
    const a = m.control.addInvoice({ client_id: c.id, reference: 'old-501', status: 'issued' });
    const b = m.control.addInvoice({ client_id: c.id, reference: 'UI-1', status: 'issued', date: '2026-11-04', lines: ['حاوية TSTU7000001'] });
    const d = m.control.addInvoice({ client_id: c.id, status: 'issued', date: '2026-11-07' });
    const r = await runJob(openCtx({ client: c.id, legacy: 'OLD-501', ref: 'MRS-2026-000101' }), m, { deps: AD, clock });
    const ms = h => (byId(r, h.id) || {}).match || {};
    return (r.outcome === 'ok' && ms(a).by === 'legacy_ref' && ms(b).by === 'container' && ms(b).where === 'line' && ms(d).by === 'client_date'
      && Object.values(r.effects.steps).every(s => s.complete) && m.control.calls.every(x => !AD.WRITE_METHODS.includes(x.op))) || J(r.effects);
  });
  await check('the stub transport never touched the network', () => fetchCalls === 0 || 'fetch calls: ' + fetchCalls);
}

/* ================================================================== 3. end to end */
const A = '0b5e0000-0000-4000-8000-000000000001';
const JED = '0b5e0000-0000-4000-8000-000000000011';
const CLIENT_A = '0b5e0000-0000-4000-8000-000000000101';
const CLIENT_B = 'a7e30000-0000-4000-8000-000000000102';
const U = {
  admin: 'a7f00000-0000-4000-8000-000000000001', mgr: 'a7f00000-0000-4000-8000-000000000004', acc: 'a7f00000-0000-4000-8000-000000000003',
  jed: 'a7f00000-0000-4000-8000-000000000007'
};
let db;
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
async function one(sql, params) { return (await q(sql, params))[0]; }
async function asUser(who, fn) {
  await db.query(`SELECT set_config('request.jwt.claims', $1, false)`, [J({ sub: U[who], role: 'authenticated', aal: 'aal2' })]);
  await db.exec(`SET ROLE authenticated;`);
  try { return await fn(); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
}
async function asService(fn) {
  await db.exec(`SET ROLE service_role; SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);`);
  try { return await fn(); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claims', '', false);`); }
}
const rpc = (who, sql, params) => asUser(who, () => q(sql, params)).then(r => r[0].r);
let keySeq = 0;
const newKey = () => 'a7f0aaab-0000-4000-8000-' + String(++keySeq).padStart(12, '0');
const SVC_TYPES = { p_worker: 'text', p_limit: 'int', p_attempt: 'uuid', p_result: 'jsonb', p_org: 'uuid', p_state: 'jsonb', p_version: 'int' };
async function svc(name, a) {
  if (!/^daftra_[a-z_]+$/.test(name)) throw new Error('the worker may call only daftra_* service RPCs, got ' + name);
  const keys = Object.keys(a || {});
  const sql = `SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}::${SVC_TYPES[k] || 'text'}`).join(', ')}) r`;
  return (await asService(() => q(sql, keys.map(k => (SVC_TYPES[k] === 'jsonb' ? J(a[k]) : a[k])))))[0].r;
}
const qsOf = query => { const k = Object.keys(query || {}); return k.length ? '?' + k.map(x => x + '=' + query[x]).join('&') : ''; };

async function secE2E() {
  section('3. end to end: PGlite + the REAL worker + the live adapter over the stub — the decision table');
  const { PGlite } = require('@electric-sql/pglite');
  db = new PGlite();
  await db.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
  for (const f of fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort()) await db.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
  await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
  await db.exec(`
    INSERT INTO auth.users (id, email, email_confirmed_at) SELECT v.id::uuid, v.k || '@aoworker.example.com', now() FROM (VALUES
      ('${U.admin}','admin'),('${U.mgr}','mgr'),('${U.acc}','acc'),('${U.jed}','jed')) v(id, k);
    INSERT INTO public.profiles (id, full_name) SELECT u.id, split_part(u.email, '@', 1) FROM auth.users u WHERE u.email LIKE '%@aoworker.example.com'
      ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
    INSERT INTO public.clients (id, org_id, client_type, name_ar, name_en, phone) VALUES ('${CLIENT_B}', '${A}', 'business', 'مؤسسة الاختبار الثانية', 'Second Test', '0509990003');
    INSERT INTO public.memberships (user_id, org_id, branch_id, role) VALUES
      ('${U.admin}', '${A}', NULL, 'admin'), ('${U.mgr}', '${A}', NULL, 'accounts_manager'), ('${U.acc}', '${A}', NULL, 'accountant'),
      ('${U.jed}', '${A}', '${JED}', 'clearance_staff');
  `);
  pass('shim + every migration + seed + fixtures');

  const S = FDS.createFakeDaftraServer({ apiKey: KEY });
  const http = req => S.inProcess()(req);
  let LIMITS = {};
  const policies = [];
  const adapterFor = (connection, orgId) => {
    if (connection && connection.mode === 'live' && orgId === A && connection.subdomain === 'marsa-fake') {
      policies.push(connection.policy);
      return AD.createRealAdapter({ impl: DL.createDaftraLive, deps: DEPS, http, apiKey: KEY, baseUrl: 'http://127.0.0.1:9999/api2', allowLoopback: true,
        expectSubdomain: 'marsa-fake', clock: () => new Date().toISOString(), timeouts: { read: 2000, write: 2000 }, deadlineMs: 8000, policy: connection.policy, limits: LIMITS });
    }
    return AD.createRealAdapter({ subdomain: connection && connection.subdomain });
  };
  const worker = createWorker({ rpc: svc, adapterFor, workerId: 'ao-worker', deps: DEPS, callTimeoutMs: 10000 });
  async function runAll(max) {
    const tot = { claimed: 0, results: [] };
    for (let i = 0; i < (max || 25); i++) {
      const r = await worker.runOnce({ limit: 5 });
      tot.claimed += r.claimed;
      tot.results.push(...r.results);
      if (!r.claimed) break;
    }
    const bad = tot.results.filter(x => x.complete_error);
    if (bad.length) throw new Error('complete_job errors: ' + J(bad));
    return tot;
  }
  const wake = () => q(`UPDATE public.billing_sync_jobs SET next_run_at = now() WHERE status IN ('queued','unknown')`);
  const posts = from => S.requests.slice(from).filter(r => r.method === 'POST');
  const puts = from => S.requests.slice(from).filter(r => r.method === 'PUT' || r.method === 'DELETE' || /update_draft/.test(r.path));
  let seq = 0;
  async function mkTx(o) {
    const x = Object.assign({ client: CLIENT_A }, o || {});
    const n = ++seq;
    const bl = 'BLAO' + String(100 + n);
    const tx = await one(`INSERT INTO public.transactions (org_id, branch_id, client_id, operation, mode, container_count, bl_number, port_code, goods_description, country)
                          VALUES ($1, $2, $3, 'import', 'sea', 1, $4, 'SAJED', 'قطع غيار', 'الصين') RETURNING id, ref`, [A, JED, x.client, bl]);
    const ctr = 'AOCU' + String(3000000 + n);
    await q(`INSERT INTO public.containers (org_id, transaction_id, container_no) VALUES ($1, $2, $3)`, [A, tx.id, ctr]);
    return { id: tx.id, ref: tx.ref, bl, ctr, decl: 'DCL-AO-' + n };
  }
  const addDecl = (t, date) => rpc('jed', `SELECT public.add_declaration($1, $2) r`, [t.id, { declaration_no: t.decl, declaration_type: 'استيراد', declaration_date: date || '2026-11-05', status: 'submitted' }]);
  const search = t => one(`SELECT * FROM public.daftra_opening_searches WHERE transaction_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [t.id]);
  const cands = t => q(`SELECT c.external_invoice_id, c.state, c.client_check, c.match, c.source FROM public.daftra_invoice_candidates c
                         WHERE c.transaction_id = $1 AND c.state <> 'superseded' ORDER BY c.external_invoice_id`, [t.id]);
  const intents = t => q(`SELECT id, origin, status, external_invoice_id, operational_ref FROM public.billing_intents WHERE transaction_id = $1 ORDER BY created_at`, [t.id]);
  const checkItem = t => one(`SELECT details FROM public.billing_review_items WHERE transaction_id = $1 AND kind = 'opening_check' AND status = 'open'`, [t.id]);
  const lookupWrites = async t => (await one(`SELECT count(*)::int n FROM public.billing_sync_attempts a JOIN public.billing_sync_jobs j ON j.id = a.job_id
                                               CROSS JOIN LATERAL jsonb_array_elements(a.calls) c
                                              WHERE j.transaction_id = $1 AND j.kind = 'invoice_lookup' AND c ->> 'op' = ANY($2)`, [t.id, AD.WRITE_METHODS])).n;
  const owner = p => rpc('admin', `SELECT public.set_daftra_write_policy($1, $2, 'test: owner setting') r`, [A, p]);
  // one case: the transaction, its Daftra invoices (made before the worker runs), the declaration → «نشطة», the worker
  // step 3 offers EVERY invoice of the client near the declaration date: the invoices of the earlier cases (same client,
  // same dates) are moved out of the window first, so each case sees only its own
  const isolate = () => S.state.invoices.forEach(x => { x.Invoice.date = '2025-01-01'; });
  async function caseOf(o, before) {
    isolate();
    const t = await mkTx(o);
    if (before) await before(t);
    const n0 = S.requests.length;
    await addDecl(t, o && o.date);
    await runAll();
    return { t, n0, s: await search(t) };
  }

  /* --- the connection, the probe (KSA), the client links, custom fields, the clearance product */
  await rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { mode: 'live', subdomain: 'marsa-fake', sync_enabled: true }]);
  await rpc('mgr', `SELECT public.request_daftra_probe($1, $2) r`, [A, newKey()]);
  await runAll();
  const CL = S.control.addClient({ business_name: 'عميل الاختبار', client_number: 'C-100' });
  const OTHER = S.control.addClient({ business_name: 'عميل آخر', client_number: 'C-200' });
  const CLB = S.control.addClient({ business_name: 'مؤسسة الاختبار الثانية', client_number: 'C-300' });
  const P186 = S.control.addProduct({ name: 'أجور تخليص', product_code: '186', tax1: 1 });
  await q(`INSERT INTO public.daftra_client_links (org_id, client_id, client_ref, external_id, status, linked_at) VALUES ($1, $2, $3, $4, 'linked', now()), ($1, $5, $6, $7, 'linked', now())`,
    [A, CLIENT_A, 'MRSC-' + CLIENT_A, CL, CLIENT_B, 'MRSC-' + CLIENT_B, CLB]);
  await rpc('mgr', `SELECT public.save_daftra_custom_fields($1, $2) r`, [A, { fields: {
    declaration_no: { key: 'cf_decl' }, declaration_date: { key: 'cf_date' }, bl: { key: 'cf_bl' }, containers: { key: 'cf_ctr' } } }]);
  await rpc('mgr', `SELECT public.save_daftra_product_code($1, $2, $3) r`, [A, 'item:customs_clearance', '000186']);
  await q(`UPDATE public.daftra_item_links SET external_product_id = $2, status = 'linked' WHERE org_id = $1 AND item_key = 'item:customs_clearance'`, [A, P186]);
  await rpc('mgr', `SELECT public.save_daftra_connection($1, $2) r`, [A, { legacy_ref_prefix: 'OLD-' }]);
  const conn0 = await one(`SELECT status, opening_mode, ref_lookup_verified_at FROM public.daftra_connections WHERE org_id = $1`, [A]);
  await check('setup: connected over the stub, opening_mode off by default, no reference proof', () =>
    (conn0.status === 'connected' && conn0.opening_mode === 'off' && conn0.ref_lookup_verified_at === null) || J(conn0));

  /* --- off: nothing at all */
  {
    const { t, n0, s } = await caseOf();
    await check('mode off: the declaration starts no search and sends nothing', async () =>
      (!s && S.requests.length === n0 && (await intents(t)).length === 0) || J({ s, n: S.requests.length - n0 }));
  }

  /* --- search_only: nothing found → none_dry_run, ZERO POST */
  await owner({ opening_mode: 'search_only' });
  {
    const { t, n0, s } = await caseOf();
    await check('search_only, nothing found anywhere → none_dry_run; the lookup sent GETs only; ZERO POST; no intent', async () =>
      (s && s.state === 'none_dry_run' && J(Object.values(s.steps).map(x => x.complete)) === J([true, true, true]) && S.requests.length > n0
        && S.requests.slice(n0).every(r => r.method === 'GET') && (await intents(t)).length === 0 && (await lookupWrites(t)) === 0) || J({ s, w: posts(n0).length }));
  }
  {
    const { t, n0, s } = await caseOf({}, async t => { S.control.addInvoice({ client_id: CL, po_number: t.ref, draft: 1 }); });
    await check('search_only still links a unique reference hit (a GET-only decision): linked, no POST', async () =>
      (s.state === 'linked' && (await intents(t))[0].origin === 'linked' && posts(n0).length === 0) || J({ s, i: await intents(t) }));
  }

  /* --- on */
  await owner({ opening_mode: 'on' });
  let firstDraft = null;
  {
    const { t, n0, s } = await caseOf();
    const p = posts(n0);
    firstDraft = t;
    await check('on, nothing found, every step complete → none_created: EXACTLY ONE POST invoices.json with draft:1, po_number = the transaction ref', async () => {
      const i = await intents(t);
      return (s.state === 'none_created' && p.length === 1 && p[0].path === 'invoices.json' && p[0].body.Invoice.draft === 1 && p[0].body.Invoice.po_number === t.ref
        && i.length === 1 && i[0].origin === 'opening' && i[0].status === 'draft' && s.intent_id === i[0].id && puts(n0).length === 0 && (await lookupWrites(t)) === 0
        && !(await checkItem(t))) || J({ s, p: p.length, i });
    });
    await check('the same transaction again (declaration re-saved, retry) → no second search result, no second POST', async () => {
      const n1 = S.requests.length;
      await q(`UPDATE public.customs_declarations SET status = 'submitted' WHERE transaction_id = $1`, [t.id]);
      const r = await rpc('mgr', `SELECT public.retry_daftra_opening($1, $2) r`, [t.id, newKey()]);
      await runAll();
      return (r.status === 'exists' && posts(n1).length === 0 && (await intents(t)).length === 1) || J({ r, p: posts(n1).length });
    });
  }
  {
    let inv;
    const { t, n0, s } = await caseOf({}, async t => { inv = S.control.addInvoice({ client_id: CL, po_number: t.ref, draft: 1 }); });
    await check('exactly ONE step-1 hit (the transaction ref, a draft made by hand) with the linked client → linked automatically; no POST, no PUT', async () => {
      const i = await intents(t);
      const c = await cands(t);
      return (s.state === 'linked' && i.length === 1 && i[0].origin === 'linked' && i[0].external_invoice_id === inv && posts(n0).length === 0 && puts(n0).length === 0
        && c.length === 1 && c[0].state === 'linked' && c[0].match.step === 1 && c[0].source === 'opening_search') || J({ s, i, c });
    });
  }
  {
    let inv;
    const { t, n0, s } = await caseOf({}, async t => { inv = S.control.addInvoice({ client_id: CL, po_number: t.ref, draft: 0, no: '000777' }); });
    await check('an ISSUED invoice carrying the ref → linked; the pull reads it (issued, read-only); never a PUT, no POST', async () => {
      const i = await intents(t);
      return (s.state === 'linked' && i.length === 1 && i[0].status === 'issued' && i[0].external_invoice_id === inv && posts(n0).length === 0 && puts(n0).length === 0) || J({ s, i });
    });
  }
  {
    let inv;
    const { t, n0, s } = await caseOf({}, async t => {
      await q(`UPDATE public.transactions SET legacy_ref = '501' WHERE id = $1`, [t.id]);
      inv = S.control.addInvoice({ client_id: CL, po_number: 'old -501', draft: 0, no: '000501' });
    });
    await check('the OLD reference (connection prefix + legacy number) in another case and spacing → linked by legacy_ref; no POST', async () => {
      const i = await intents(t);
      const c = await cands(t);
      return (s.state === 'linked' && J(s.refs.map(r => r.kind)) === J(['ref', 'legacy_ref']) && i[0].external_invoice_id === inv && c[0].match.by === 'legacy_ref'
        && s.decision.reason === 'legacy_ref' && posts(n0).length === 0) || J({ s, i, c });
    });
  }
  {
    const { t, n0, s } = await caseOf({}, async t => {
      S.control.addInvoice({ client_id: CL, po_number: t.ref, draft: 1 });
      S.control.addInvoice({ client_id: CL, po_number: t.ref.toLowerCase(), draft: 1 });
    });
    await check('TWO step-1 hits → candidates (both review), a «تحقق من الفاتورة» item; NO POST', async () => {
      const c = await cands(t);
      const ci = await checkItem(t);
      return (s.state === 'candidates' && s.decision.reason === 'multiple_ref' && c.length === 2 && c.every(x => x.state === 'review') && ci && ci.details.reason === 'candidates'
        && posts(n0).length === 0 && (await intents(t)).length === 0) || J({ s, c, ci });
    });
  }
  {
    const { t, n0, s } = await caseOf({}, async t => { S.control.addInvoice({ client_id: OTHER, po_number: t.ref, draft: 1 }); });
    await check('a step-1 hit of ANOTHER Daftra client → blocked (client_conflict), the candidate blocked, the review item; NO POST', async () => {
      const c = await cands(t);
      const ci = await checkItem(t);
      return (s.state === 'blocked' && s.decision.reason === 'client_conflict' && c.length === 1 && c[0].state === 'blocked' && c[0].client_check === 'conflict'
        && ci && ci.details.reason === 'client_conflict' && posts(n0).length === 0) || J({ s, c, ci });
    });
  }
  {
    const { t, n0, s } = await caseOf({}, async t => { S.control.addInvoice({ client_id: CL, po_number: 'UI-N1', notes: 'وارد ' + t.ctr, draft: 0, date: '2026-11-04' }); });
    await check('step 2: the container in the invoice NOTES → a candidate (open, never auto-linked); NO POST', async () => {
      const c = await cands(t);
      return (s.state === 'candidates' && s.decision.reason === 'bl_container' && c.length === 1 && c[0].state === 'open' && c[0].match.by === 'container'
        && c[0].match.where === 'notes' && posts(n0).length === 0 && (await intents(t)).length === 0) || J({ s, c });
    });
    await check('opening_create_after_review: rejected by staff → the approver creates the draft → exactly ONE POST draft:1', async () => {
      const c = await one(`SELECT id FROM public.daftra_invoice_candidates WHERE transaction_id = $1 AND state = 'open'`, [t.id]);
      await rpc('acc', `SELECT public.reject_invoice_candidate($1, $2) r`, [c.id, 'another shipment']);
      const n1 = S.requests.length;
      const r = await rpc('mgr', `SELECT public.opening_create_after_review($1, $2, $3) r`, [t.id, 'checked: not ours', newKey()]);
      await runAll();
      const p = posts(n1);
      return (r.status === 'queued' && p.length === 1 && p[0].body.Invoice.draft === 1 && p[0].body.Invoice.po_number === t.ref) || J({ r, p: p.length });
    });
  }
  {
    const { t, n0, s } = await caseOf({}, async t => {
      S.control.addInvoice({ client_id: CL, po_number: 'UI-L1', draft: 0, date: '2026-11-06', items: [{ item: 'تخليص', description: 'بوليصة ' + t.bl }] });
    });
    await check('step 2: the BL in an invoice LINE → a candidate (by bl, where line); NO POST', async () => {
      const c = await cands(t);
      return (s.state === 'candidates' && c.length === 1 && c[0].match.by === 'bl' && c[0].match.where === 'line' && posts(n0).length === 0) || J({ s, c });
    });
  }
  {
    const { t, n0, s } = await caseOf({}, async t => {
      S.control.addInvoice({ client_id: CL, po_number: 'UI-C1', draft: 0, date: '2026-11-06', custom: { cf_ctr: [t.ctr] } });
      S.control.addInvoice({ client_id: CL, po_number: 'UI-C2', draft: 0, date: '2026-11-07', notes: t.decl });
    });
    await check('step 2: TWO invoices (the container in a custom field, the declaration in the notes) → both candidates in review; NO POST', async () => {
      const c = await cands(t);
      return (s.state === 'candidates' && c.length === 2 && c.every(x => x.state === 'review') && J(c.map(x => x.match.where).sort()) === J(['custom_field', 'notes'])
        && posts(n0).length === 0) || J({ s, c });
    });
  }
  {
    const { t, n0, s } = await caseOf({ date: '2026-09-10' }, async () => { S.control.addInvoice({ client_id: CL, draft: 0, date: '2026-09-14' }); });
    await check('step 3: the client\'s invoice 4 days from the declaration, no reference → a review candidate (client_date), never linked; NO POST', async () => {
      const c = await cands(t);
      return (s.state === 'candidates' && s.decision.reason === 'client_date' && c.length === 1 && c[0].state === 'review' && c[0].match.by === 'client_date'
        && posts(n0).length === 0) || J({ s, c });
    });
  }
  {
    const { t, n0, s } = await caseOf({ client: CLIENT_B }, async () => {
      for (let i = 0; i < 30; i++) S.control.addInvoice({ client_id: CLB, po_number: 'UI-BUD' + i, draft: 0, date: '2026-11-03' });
    });
    await check('the read budget runs out (30 recent invoices of the client to read) → incomplete (search_incomplete), «تحقق من الفاتورة»; NO POST', async () => {
      const ci = await checkItem(t);
      return (s.state === 'incomplete' && s.decision.reason === 'search_incomplete' && s.steps['2'].complete === false && ci && ci.details.reason === 'search_incomplete'
        && posts(n0).length === 0 && (await intents(t)).length === 0) || J({ s, ci });
    });
  }
  {
    // a lost POST response: the draft is created in Daftra but the answer never arrives → unknown; the rerun finds it by reference
    isolate();
    const t = await mkTx();
    const n0 = S.requests.length;
    S.faults.push({ method: 'POST', path: /^invoices\.json$/, drop: 'after' });
    await addDecl(t);
    await runAll();
    await wake();
    await runAll();
    await check('a lost POST response, then the rerun → ONE invoice in Daftra for the ref (adopted by reference), the intent draft', async () => {
      const s = await search(t);
      const i = await intents(t);
      const inv = S.state.invoices.filter(x => x.Invoice.po_number === t.ref);
      return (s.state === 'none_created' && posts(n0).length === 1 && inv.length === 1 && i.length === 1 && i[0].external_invoice_id === inv[0].Invoice.id && i[0].status === 'draft')
        || J({ s: s && s.state, p: posts(n0).length, inv: inv.length, i });
    });
  }
  {
    // G5: a large account (bounded scan) with no platform invoice among the newest → the reference lookup cannot prove "none"
    LIMITS = { invoiceScanPages: 1, invoiceScanLimit: 2 };
    for (let i = 0; i < 3; i++) S.control.addInvoice({ client_id: OTHER, po_number: 'UI-G5-' + i, draft: 0, date: '2025-01-0' + (i + 1) });
    const { t, n0, s } = await caseOf();
    await check('reference_lookup_incomplete (no proof on a large account) → incomplete, «تحقق من الفاتورة»; NO POST', async () => {
      const ci = await checkItem(t);
      return (s.state === 'incomplete' && s.steps['1'].complete === false && s.steps['1'].error === 'reference_lookup_incomplete' && ci && posts(n0).length === 0
        && (await intents(t)).length === 0) || J({ s, ci });
    });
    // the owner proves it once: a probe (po_number kept on the platform's drafts among the newest 20) and the stamp
    await rpc('mgr', `SELECT public.request_daftra_probe($1, $2) r`, [A, newKey()]);
    await runAll();
    const cap = await one(`SELECT capabilities -> 'invoices.search_by_reference' c FROM public.daftra_connections WHERE org_id = $1`, [A]);
    await check('the probe reports po_number kept (evidence) — the condition of the owner stamp', () => /po_number kept/i.test(cap.c.evidence) || J(cap));
    const st = await rpc('admin', `SELECT public.stamp_daftra_ref_lookup_verified($1, true, 'probe showed po_number kept') r`, [A]);
    const n1 = S.requests.length;
    const rr = await rpc('mgr', `SELECT public.retry_daftra_opening($1, $2) r`, [t.id, newKey()]);
    await runAll();
    await check('after the stamp, the retried search proves "none" (complete po_number filter) → none_created, exactly ONE POST draft:1; the push used the stamp too', async () => {
      const s2 = await search(t);
      const p = posts(n1);
      return (st.ref_lookup_verified_at && rr.status && s2.state === 'none_created' && p.length === 1 && p[0].body.Invoice.draft === 1 && p[0].body.Invoice.po_number === t.ref
        && policies.some(x => x.ref_lookup_verified === true) && !(await checkItem(t))) || J({ st, rr, s2, p: p.length });
    });
    LIMITS = {};
  }

  await check('over the whole run: no PUT / DELETE / update_draft / POST products; every POST was a new draft invoice; every request passes DAFTRA_LIVE_ALLOWED', () => {
    const bad = S.requests.filter(r => r.method === 'PUT' || r.method === 'DELETE' || /update_draft/.test(r.path) || (r.method === 'POST' && r.path !== 'invoices.json'));
    const guard = S.requests.filter(r => DL.guardDaftraRequest(r.method, r.path, r.body, qsOf(r.query), HF5) !== null);
    const nonDraft = S.requests.filter(r => r.method === 'POST' && !(r.body && r.body.Invoice && r.body.Invoice.draft === 1));
    return (bad.length === 0 && guard.length === 0 && nonDraft.length === 0) || J({ bad: bad.map(r => r.method + ' ' + r.path), guard: guard.map(r => r.method + ' ' + r.path) });
  });
  await check('POSTs only where the decision table allows them: none + on (1), after review (1), the lost response (1), after the stamp (1) = 4', () => {
    const p = S.requests.filter(r => r.method === 'POST');
    return p.length === 4 || 'POST count ' + p.length;
  });
  await check('every invoice_lookup job of the run sent no write (attempt call logs)', async () => {
    const n = (await one(`SELECT count(*)::int n FROM public.billing_sync_attempts a JOIN public.billing_sync_jobs j ON j.id = a.job_id
                            CROSS JOIN LATERAL jsonb_array_elements(a.calls) c WHERE j.kind = 'invoice_lookup' AND c ->> 'op' = ANY($1)`, [AD.WRITE_METHODS])).n;
    const jobs = (await one(`SELECT count(*)::int n FROM public.billing_sync_jobs WHERE kind = 'invoice_lookup' AND options ->> 'mode' = 'opening' AND status = 'done'`)).n;
    return (n === 0 && jobs >= 12) || J({ n, jobs });
  });
  await check('the stub transport never touched the network (fetch was never called)', () => fetchCalls === 0 || 'fetch calls: ' + fetchCalls);
  void firstDraft;
  await db.close();
}

(async function main() {
  try {
    await secStatic();
    await secReference();
    await secWorker();
    await secE2E();
  } catch (e) {
    fail('suite crashed', e && (e.stack || e.message));
  }
  if (fetchCalls !== 0) fail('no network', 'fetch was called ' + fetchCalls + ' times');
  console.log('\n' + '-'.repeat(70));
  if (nFail) {
    console.log('FAILURES:');
    for (const f of fails) console.log('  - ' + f);
    console.log('FAILED — ' + nPass + ' passed, ' + nFail + ' failed');
    process.exit(1);
  }
  console.log('OK — ' + nPass + ' passed, 0 failed');
})();
