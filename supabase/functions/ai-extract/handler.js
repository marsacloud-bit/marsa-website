/*
  Marsa (مرسى) — the request path of the ai-extract Edge Function (migration 20261114000100_ai_documents.sql), as a
  plain classic script (no import / export, no require), ES2020, so the Node tests run it with mocked clients.
  index.ts loads it by side-effect import and calls globalThis.MarsaAiExtract.handleRequest(req, deps).

  This file never reads a key or the environment, never calls fetch and never touches Deno / process.env: every client
  is built by index.ts and handed in through `deps`:
    deps.configured        boolean: SUPABASE_URL + anon key + service key present
    deps.isAnonKey(t)      true when the bearer token is the project's anon / publishable key
    deps.userClient(t)     supabase-js client acting as the caller (their access token)
    deps.serviceClient()   supabase-js service client (ai_reserve / ai_settle only)
    deps.modelConfigured   boolean: the Anthropic key is set (the key itself stays in index.ts)
    deps.claudeClient()    an Anthropic SDK client (maxRetries 0, timeout inside the wall clock); called with
                           client.beta.messages.stream(params, {signal}) → finalMessage() (extract.js callClaude)
    deps.claudeTimeoutMs   optional: the whole Claude call's deadline in ms (default CLAUDE_DEADLINE_MS, 135 s), also
                           bounded by REQUEST_BUDGET_MS from the start of the request (the 150 s idle timeout)
    deps.ready             optional {openai, gemini}: booleans, that provider's key is set (owner, 21 Nov 2026)
    deps.send(provider, model, body, {deadlineMs})
                           optional: one HTTPS JSON call to OpenAI / Gemini made by index.ts (the key is added there)
                           → {status, json}; rejects on the deadline / a lost connection. Without it only Claude is used.
    deps.loadKeys(org)     optional (22 Nov 2026): index.ts reads the keys saved on the platform page for this org (Vault,
                           service RPC ai_provider_keys) into its own request scope → {anthropic, openai, gemini} booleans
                           + sources {provider: 'vault' | 'env' | 'none'} + failed (the lookup failed: no key is usable;
                           23 Nov 2026, extract.js keySources)
    deps.listModels(p)     optional: the provider's model list with the Vault key only → {status, models} (the key test)
    deps.loadOrgKey(org, p) optional (23 Nov 2026): index.ts puts the office's OWN key of provider p (no platform
                           fallback, service RPC ai_org_provider_key) in its request scope → boolean (a key was found)
    deps.now()             optional: the clock in ms (default Date.now; tests)
    deps.sdk               the Anthropic class (typed error classes for classifyCallError)
    deps.log(text)         fixed-text log line (never a token, a key, an error message or document content)
    deps.X                 optional: the extract.js API (default globalThis.MarsaAiExtract)
  → {status, headers, body} (body: a JSON string or null); index.ts turns it into a Response.

  Flow: CORS / method → bearer → content-length → auth.getUser → body (read with a byte limit, also when chunked) →
  validateRequest → ai_access (caller's RLS / MFA) → transaction under RLS → key present → ai_reserve (service) →
  [v3 only: dedupe — the file's SHA-256 already read with ai-doc-v3 and saved as a live extraction the caller can see →
  that reading is returned (reused: true), nothing reserved, no Claude call, no charge; also any other live reading of
  the same file (OCR / v2) in the scope a save would collide with (document_extractions_dedupe_uidx: same transaction,
  or unlinked) → returned as itself (its own engine, reused: true), since a new reading could not be saved there] →
  [quick reading (reading_mode 'quick', 2026-11-14): answered by any saved v3 reading of the file; a full request is
  never answered by a saved quick one (its ai_detail warnings carry the quick_reading mark), the hold uses the quick
  max_tokens and the answer says reading_mode 'quick'] →
  [v3 only: ai_bind_source — the SHA-256 of the bytes sent to Claude bound to the reservation; a v3 reading can only be
  saved under it] → Claude → ai_settle (always, once). Payment documents (20261122000100: doc_type appointment_invoice /
  payment_proof, v3, ≤ 4 MB): never answered from a stored reading (they are not saved as readings); the body carries
  payment {…}; a proof read as an invoice or the reverse → 422 wrong_document_type (reason not_entity_invoice /
  not_payment_proof) after settling. Fee invoices (20261218000100: doc_type fee_invoice, v3, <= 4 MB): the same — never
  answered from a stored reading, the body carries fee {…}, the wrong document → 422 wrong_document_type (reason
  not_fee_invoice). Operational readings (20261121000100: doc_type appointment_ticket /
  empty_return_receipt, v3): a reading the server rejects (an appointment INVOICE, another document, a card without the
  ticket structure, an EIR that is not an empty return) is settled as usual (Claude ran) and answered 422
  {error: 'wrong_document_type', reason, detected_type}; a reused stored reading must be of the same document kind. Settle status: ok / refused / error with the reported tokens per attempt, or
  'unknown' when the call failed after it may have been billed (timeout, connection lost, 5xx / 529): ai_settle then
  charges the held amount. Errors are fixed codes ({error: '<code>'}); upstream / SDK messages are never echoed.
*/
(function () {
  'use strict';

  const PROD_ORIGIN = 'https://marsacloud.com';
  const DEV_ORIGIN_RE = /^http:\/\/127\.0\.0\.1(:\d{1,5})?$/;
  const MAX_BODY = 7 * 1024 * 1024 + 4096;         // base64 of a 5 MB image (~6.7 MB) …
  const MAX_BODY_PDF = 14 * 1024 * 1024 + 4096;    // … or of a 10 MB PDF (~13.4 MB) + the JSON envelope
  // Timing (Supabase Edge Functions: the response must start within the 150 s request idle timeout). The streamed
  // Claude call is aborted after CLAUDE_DEADLINE_MS, and never later than REQUEST_BUDGET_MS after the request started,
  // which leaves ≥ 5 s for ai_settle and the response. Measured: a B/L PDF 20 s; an ~85-line scanned invoice 92 s
  // (13.4k output tokens at ≈ 145 tokens/s), so 135 s covers ≈ 19.5k output tokens.
  const CLAUDE_DEADLINE_MS = 135000;
  const REQUEST_BUDGET_MS = 145000;

  function allowedOrigin(origin) {
    if (!origin) return null;
    return origin === PROD_ORIGIN || DEV_ORIGIN_RE.test(origin) ? origin : null;
  }
  function json(body, status, origin) {
    const h = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Origin' };
    if (origin) h['access-control-allow-origin'] = origin;
    return { status, headers: h, body: JSON.stringify(body) };
  }
  const fail = (code, status, origin) => json({ error: code }, status, origin);

  // PostgREST error → the MRS_* code raised by app.fail (message), else null
  function mrs(error) {
    const m = error && typeof error.message === 'string' ? error.message : '';
    return /^MRS_[A-Z_]+$/.test(m) ? m : null;
  }

  // the request body as text, at most `max` bytes; null when larger (the stream is cancelled), throws when unreadable.
  // Counts bytes as they arrive, so a chunked body without content-length cannot be buffered past the limit.
  async function readBody(req, max) {
    const stream = req && req.body;
    if (!stream || typeof stream.getReader !== 'function') return '';
    const reader = stream.getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      const chunk = r.value;
      n += chunk.byteLength;
      if (n > max) { try { await reader.cancel(); } catch (e) { /* already closed */ } return null; }
      parts.push(chunk);
    }
    const all = new Uint8Array(n);
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  }

  // SHA-256 of the decoded base64 file → 64 hex chars (document_extractions.source_sha256 of the same bytes)
  async function sha256Hex(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    let out = '';
    for (let i = 0; i < h.length; i++) out += (h[i] < 16 ? '0' : '') + h[i].toString(16);
    return out;
  }
  const DEDUPE_COLS = 'id,org_id,transaction_id,doc_type,engine,ai_usage_id,ai_detail,extracted_fields,line_items,raw_text,' +
    'mean_confidence,review_status,source_sha256,created_at';
  // dedupe-before-call (legacy findExistingDocumentByFingerprint_): a live (not voided) ai-doc-v3 reading of the same bytes
  // that the caller can read under RLS — the requested transaction's first, then an unlinked one, then any (no transaction
  // asked). Otherwise a live reading of any engine (OCR / v2) in the scope the new reading would be saved in (same
  // transaction, or unlinked when none is asked: document_extractions_dedupe_uidx) — a fresh reading could not be saved
  // there, so it is returned instead of charging a call whose result would be thrown away. null when none / the lookup
  // fails (the read then goes ahead normally). v3 rows are trusted: the extraction trigger only accepts a v3 row whose
  // source_sha256 is the hash bound to its usage (ai_bind_source).
  async function findReading(userDb, v, sha, X) {
    try {
      const r = await userDb.from('document_extractions').select(DEDUPE_COLS).eq('org_id', v.org_id).eq('source_sha256', sha)
        .is('voided_at', null).order('created_at', { ascending: false }).limit(20);
      if (!r || r.error || !Array.isArray(r.data)) return null;
      // 20261220000100: an archive request is answered by any live full v3 AI reading of the same bytes whose kind is a
      // read kind (an unlinked one first); never by a quick one, never by an OCR / v2 reading
      if (X.ARCHIVE_TYPE && v.doc_type === X.ARCHIVE_TYPE) {
        const ok = r.data.filter(x => x && x.id && x.ai_usage_id && x.ai_detail && x.ai_detail.prompt_version === X.PROMPT_VERSION_V3
          && !(X.isQuickDetail && X.isQuickDetail(x.ai_detail)) && (X.ARCHIVE_READ_DOC_KINDS || []).indexOf(x.doc_type) !== -1
          && (!v.archive_kind || x.doc_type === v.archive_kind));
        return ok.find(x => !x.transaction_id) || ok[0] || null;
      }
      // 20261121000100: an appointment card / EIR read is only answered with a stored reading of the same kind
      const kind = X.isOps && X.isOps(v.doc_type) ? X.KIND_OF[v.doc_type] : null;
      // quick reading (2026-11-14): a quick request may be answered by any reading (a full one is a superset); a full
      // request never by a saved quick reading (ai_detail marked by QUICK_WARNING) — it is read in full
      const quickReq = v.reading_mode === 'quick';
      const isQuickRow = x => !!(X.isQuickDetail && x.ai_detail && X.isQuickDetail(x.ai_detail));
      const live = r.data.filter(x => x && x.id && (!kind || x.doc_type === kind) && (quickReq || !isQuickRow(x)));
      const rows = live.filter(x => (x.engine === X.ENGINE || !!x.ai_usage_id) && x.ai_detail && x.ai_detail.prompt_version === X.PROMPT_VERSION_V3 && x.ai_usage_id);
      const pick = f => rows.find(f) || null;
      const v3 = v.transaction_id
        ? (pick(x => x.transaction_id === v.transaction_id) || pick(x => !x.transaction_id))
        : (pick(x => !x.transaction_id) || pick(() => true));
      if (v3) return v3;
      return live.find(x => (x.transaction_id || null) === (v.transaction_id || null)) || null;
    } catch (e) { return null; }
  }
  // a stored reading → the response body of a fresh read (fields rebuilt from extracted_fields + ai_detail.fields). The
  // engine / prompt version are the row's own: an OCR / v2 reading is never presented as an ai-doc-v3 Claude reading.
  function reusedBody(row, X) {
    const det = row.ai_detail || {};
    // an AI reading: Claude's engine name, or any reading linked to its usage row (OpenAI / Gemini: the model's name)
    const isAi = row.engine === X.ENGINE || !!row.ai_usage_id;
    const isV3 = isAi && det.prompt_version === X.PROMPT_VERSION_V3;
    const quick = isV3 && !!(X.isQuickDetail && X.isQuickDetail(det));
    const meta = {};
    (Array.isArray(det.fields) ? det.fields : []).forEach(f => { if (f && typeof f.name === 'string') meta[f.name] = f; });
    const ex = row.extracted_fields && typeof row.extracted_fields === 'object' ? row.extracted_fields : {};
    const fields = Object.keys(ex).filter(k => typeof ex[k] === 'string').map(k => ({ name: k, value: ex[k],
      confidence: meta[k] && Number.isFinite(meta[k].confidence) ? meta[k].confidence : 0, page: meta[k] ? meta[k].page || null : null,
      valid: meta[k] ? meta[k].valid !== false : true }));
    const body = {
      usage_id: row.ai_usage_id || null, engine: row.engine || null, model: row.engine === X.ENGINE ? X.MODEL : (isAi ? row.engine : null),
      prompt_version: isV3 ? X.PROMPT_VERSION_V3 : (isAi ? X.PROMPT_VERSION : null),
      doc_type: det.doc_type || row.doc_type, detected_type: det.detected_type || row.doc_type, kind: row.doc_type,
      transaction_id: row.transaction_id || null, fields, extracted_fields: ex, line_items: Array.isArray(row.line_items) ? row.line_items : [],
      containers: Array.isArray(det.containers) ? det.containers : [], warnings: Array.isArray(det.warnings) ? det.warnings : [],
      detected_documents: Array.isArray(det.detected_documents) ? det.detected_documents : [det.detected_type || row.doc_type],
      mean_confidence: row.mean_confidence == null ? null : Number(row.mean_confidence), raw_text: row.raw_text || '',
      declaration: isV3 && det.declaration && typeof det.declaration === 'object' ? det.declaration : null,
      appointment: isV3 && det.appointment && typeof det.appointment === 'object' ? det.appointment : null,
      empty_return: isV3 && det.empty_return && typeof det.empty_return === 'object' ? det.empty_return : null,
      ai_detail: det, source_sha256: row.source_sha256, reused: true, extraction_id: row.id, review_status: row.review_status,
      usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0 }
    };
    // a saved quick reading says so (a full one carries no reading_mode, as before)
    if (quick) body.reading_mode = 'quick';
    return body;
  }

  // owner 22 Nov 2026 — the connection test of the platform page («مفاتيح الذكاء الاصطناعي»): platform admins only (the
  // caller's own platform_ai_providers RPC answers), the provider's model list read with the saved key (index.ts
  // listModels), the result recorded (ai_record_key_test, service role). → {ok, note, models}; never the key.
  // Only the key saved on the page (Vault) is tested (23 Nov 2026): the lookup failed → 'lookup_failed', no Vault key
  // (never saved, deleted, or the Edge Function secret only) → 'no_key'; the Edge Function secret is never tested.
  const TEST_NOTES = { 0: 'no_key', 401: 'key_rejected', 403: 'key_rejected', 429: 'busy' };
  async function providerTest(body, userDb, d, X, origin, log) {
    const provider = body && typeof body.provider === 'string' ? body.provider : '';
    if ((X.PROVIDERS || []).indexOf(provider) === -1) return fail('bad_request', 400, origin);
    const who = await userDb.rpc('platform_ai_providers', {});
    if (!who || who.error) {
      const c = mrs(who && who.error);
      return fail(c === 'MRS_MFA_REQUIRED' ? 'mfa_required' : 'forbidden', 403, origin);
    }
    if (typeof d.loadKeys !== 'function' || typeof d.listModels !== 'function') return fail('not_configured', 503, origin);
    let rk = null;
    try { rk = await d.loadKeys(null); } catch (e) { rk = null; }
    let r = null, note = null;
    if (!rk || typeof rk !== 'object' || rk.failed || !rk.sources) { note = 'lookup_failed'; log('ai-extract: key lookup failed'); }
    else if (rk.sources[provider] !== 'vault') note = 'no_key';
    if (!note) {
      try { r = await d.listModels(provider); } catch (e) { r = { status: 599, models: [] }; }
    }
    const st = r && Number.isInteger(r.status) ? r.status : 599;
    const ok = !note && st === 200;
    if (!note) note = ok ? 'ok' : (TEST_NOTES[st] || 'unreachable');
    const models = (r && Array.isArray(r.models) ? r.models : []).filter(m => typeof m === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(m)).slice(0, 200);
    log('ai-extract: key test ' + provider + ' (' + note + ')');
    try {
      const rec = await d.serviceClient().rpc('ai_record_key_test', { p_provider: provider, p_ok: ok, p_note: note, p_models: models });
      if (rec && rec.error) log('ai-extract: key test record failed');
    } catch (e) { log('ai-extract: key test record failed'); }
    return json({ provider, ok, note, models }, 200, origin);
  }

  // owner 23 Nov 2026 — the connection test of an office's own key («مفتاح الذكاء الاصطناعي الخاص بالمكتب»): org admins
  // only (the caller's own org_ai_keys RPC answers), the office's own key only (index.ts loadOrgKey: no platform fallback),
  // the result recorded on the office key (ai_record_org_key_test, service role). → {ok, note, models}; never the key.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  async function orgKeyTest(body, userDb, d, X, origin, log) {
    const provider = body && typeof body.provider === 'string' ? body.provider : '';
    const org = body && typeof body.org_id === 'string' ? body.org_id : '';
    if ((X.PROVIDERS || []).indexOf(provider) === -1 || !UUID_RE.test(org)) return fail('bad_request', 400, origin);
    const who = await userDb.rpc('org_ai_keys', { p_org: org });
    if (!who || who.error) {
      const c = mrs(who && who.error);
      return fail(c === 'MRS_MFA_REQUIRED' ? 'mfa_required' : 'forbidden', 403, origin);
    }
    if (typeof d.loadOrgKey !== 'function' || typeof d.listModels !== 'function') return fail('not_configured', 503, origin);
    let found = false;
    try { found = !!(await d.loadOrgKey(org, provider)); } catch (e) { log('ai-extract: office key lookup failed'); }
    let r;
    if (!found) r = { status: 0, models: [] };
    else { try { r = await d.listModels(provider); } catch (e) { r = { status: 599, models: [] }; } }
    const st = r && Number.isInteger(r.status) ? r.status : 599;
    const ok = st === 200;
    const note = ok ? 'ok' : (TEST_NOTES[st] || 'unreachable');
    const models = (r && Array.isArray(r.models) ? r.models : []).filter(m => typeof m === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(m)).slice(0, 200);
    log('ai-extract: office key test ' + provider + ' (' + note + ')');
    if (found) {
      try {
        const rec = await d.serviceClient().rpc('ai_record_org_key_test', { p_org: org, p_provider: provider, p_ok: ok, p_note: note, p_models: models });
        if (rec && rec.error) log('ai-extract: office key test record failed');
      } catch (e) { log('ai-extract: office key test record failed'); }
    }
    return json({ provider, ok, note, models }, 200, origin);
  }

  async function handleRequest(req, deps) {
    const d = deps || {};
    const now = typeof d.now === 'function' ? d.now : Date.now;
    const t0 = now();
    const X = d.X || globalThis.MarsaAiExtract;          // extract.js (Deno: globalThis; Node tests: require())
    const log = typeof d.log === 'function' ? d.log : () => {};
    const hdr = name => (req.headers && typeof req.headers.get === 'function' ? req.headers.get(name) : null);
    const rawOrigin = hdr('origin');
    const origin = allowedOrigin(rawOrigin);
    if (rawOrigin && !origin) return fail('origin_not_allowed', 403, null);
    if (req.method === 'OPTIONS') {
      return { status: 204, body: null, headers: {
        'access-control-allow-origin': origin || PROD_ORIGIN, 'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type', 'access-control-max-age': '600',
        vary: 'Origin' } };
    }
    if (req.method !== 'POST') return fail('method_not_allowed', 405, origin);
    if (!X || typeof X.validateRequest !== 'function') return fail('internal', 500, origin);
    if (!d.configured) return fail('not_configured', 503, origin);

    const auth = hdr('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token || d.isAnonKey(token)) return fail('unauthorized', 401, origin);

    const lenHdr = hdr('content-length');
    const len = lenHdr === null ? NaN : Number(lenHdr);
    if (Number.isFinite(len) && len > MAX_BODY_PDF) return fail('too_large', 413, origin);

    /* -------------------------------------------------------------- who is calling */
    const userDb = d.userClient(token);
    const who = await userDb.auth.getUser(token);
    const user = who && who.data && who.data.user;
    if (!who || who.error || !user || !user.id) return fail('unauthorized', 401, origin);

    /* -------------------------------------------------------------- the request */
    let raw;
    try { raw = await readBody(req, MAX_BODY_PDF); } catch (e) { return fail('bad_request', 400, origin); }
    if (raw === null) return fail('too_large', 413, origin);
    let v;
    try {
      const body = JSON.parse(raw);
      // owner 22 Nov 2026: the platform page's key test ({action: 'provider_test', provider}) — no file, no reading
      if (body && body.action === 'provider_test') { raw = ''; return await providerTest(body, userDb, d, X, origin, log); }
      // owner 23 Nov 2026: the office settings' key test ({action: 'org_key_test', org_id, provider})
      if (body && body.action === 'org_key_test') { raw = ''; return await orgKeyTest(body, userDb, d, X, origin, log); }
      // a non-PDF body above the image envelope is refused before the base64 is decoded
      if (raw.length > MAX_BODY && !(body && body.file && body.file.media_type === 'application/pdf')) throw new X.AiError('too_large', 413);
      v = X.validateRequest(body);
    } catch (e) {
      const isAi = e && e.name === 'AiError';
      return fail(isAi ? e.code : 'bad_request', isAi ? e.status : 400, origin);
    }
    raw = '';

    /* -------------------------------------------------------------- membership, role, MFA, org switch */
    const acc = await userDb.rpc('ai_access', { p_org: v.org_id });
    if (acc.error) {
      const c = mrs(acc.error);
      if (c === 'MRS_MFA_REQUIRED') return fail('mfa_required', 403, origin);
      if (c === 'MRS_FORBIDDEN' || c === 'MRS_AUTH_REQUIRED') return fail('forbidden', 403, origin);
      return fail('internal', 500, origin);
    }
    if (!acc.data || acc.data.can_use !== true) return fail('ai_disabled', 403, origin);
    if (v.transaction_id) {
      const tx = await userDb.from('transactions').select('id').eq('id', v.transaction_id).eq('org_id', v.org_id).maybeSingle();
      if (tx.error || !tx.data) return fail('transaction_not_found', 404, origin);
    }
    /* -------------------------------------------------------------- v3: same file already read → reuse, no charge */
    const v3 = v.prompt_version === X.PROMPT_VERSION_V3;
    // 20261220000100: the archive request (two model steps, one reservation)
    const archive = v3 && !!X.ARCHIVE_TYPE && v.doc_type === X.ARCHIVE_TYPE;
    let sha = null;
    if (v3) {
      try { sha = await sha256Hex(v.data_b64); } catch (e) { return fail('bad_request', 400, origin); }
      // 20261122000100: a payment document reading is never stored, so never answered from a stored reading;
      // 20261218000100: neither is a fee invoice reading (its values live on tx_fee_invoices)
      const unstored = (X.isPay && X.isPay(v.doc_type)) || (X.isFee && X.isFee(v.doc_type));
      const prior = unstored ? null : await findReading(userDb, v, sha, X);
      if (prior) {
        v.data_b64 = '';
        log('ai-extract: reading reused (no charge)');
        const rb = reusedBody(prior, X);
        if (archive) rb.archive = X.archiveFromRow(prior);
        return json(rb, 200, origin);
      }
    }
    // the providers to try, in the organisation's order, that this server holds a key for (owner, 21 Nov 2026)
    // the keys saved on the platform page (index.ts loadKeys: Vault through the service RPC; booleans only here); the
    // Edge Function secret only for a provider the page never managed. A failed lookup → no provider (no silent fallback).
    let ready = Object.assign({}, d.ready || {}, { anthropic: !!d.modelConfigured });
    if (typeof d.loadKeys === 'function') {
      let rk = null;
      try { rk = await d.loadKeys(v.org_id); } catch (e) { rk = null; }
      if (rk && typeof rk === 'object' && !rk.failed) ready = { anthropic: !!rk.anthropic, openai: !!rk.openai, gemini: !!rk.gemini };
      else { ready = { anthropic: false, openai: false, gemini: false }; log('ai-extract: key lookup failed'); }
    }
    if (typeof d.send !== 'function') { ready.openai = false; ready.gemini = false; }
    const chain = X.providerChain ? X.providerChain(acc.data, ready) : (d.modelConfigured ? [{ provider: 'anthropic', model: X.MODEL }] : []);
    const withMeta = !!(acc.data && Array.isArray(acc.data.providers));
    if (!chain.length) return fail('not_configured', 503, origin);

    /* -------------------------------------------------------------- reserve */
    // the hold covers one full reading per provider that may be tried (capped as ai_reserve's p_est_usd)
    const hold1 = archive ? X.archiveHoldUsd(v.media_type, v.bytes, v.pages)
      : X.estimateHoldUsd(v.media_type, v.bytes, v.pages, X.maxTokensFor(v.doc_type, v.prompt_version, v.reading_mode));
    const svc = d.serviceClient();
    const res = await svc.rpc('ai_reserve', { p_org: v.org_id, p_user: user.id, p_purpose: 'doc_extract',
      p_est_usd: Math.round(Math.min(50, hold1 * chain.length) * 10000) / 10000 });
    if (res.error || typeof res.data !== 'string') {
      const c = mrs(res.error);
      if (c === 'MRS_AI_DISABLED') return fail('ai_disabled', 403, origin);
      if (c === 'MRS_AI_DAILY_CAP') return fail('daily_cap', 429, origin);
      if (c === 'MRS_AI_BUDGET') return fail('budget', 429, origin);
      if (c === 'MRS_FORBIDDEN') return fail('forbidden', 403, origin);
      return fail('internal', 500, origin);
    }
    const reservation = res.data;

    /* -------------------------------------------------------------- v3: bind the file's hash to the reservation */
    if (v3) {
      let bound = null;
      try { bound = await svc.rpc('ai_bind_source', { p_reservation: reservation, p_sha256: sha }); } catch (e) { bound = null; }
      if (!bound || bound.error) {
        // nothing was sent to Claude: settle at no cost
        log('ai-extract: source bind failed');
        try { await svc.rpc('ai_settle', { p_reservation: reservation, p_input_tokens: 0, p_output_tokens: 0, p_status: 'error',
          p_model: X.MODEL, p_attempts: null }); } catch (e) { log('ai-extract: settle failed'); }
        v.data_b64 = '';
        return fail('internal', 500, origin);
      }
    }

    /* -------------------------------------------------------------- the reading: each provider in turn */
    // owner, 21 Nov 2026: the providers are tried in the organisation's order (chain). The next one is tried after a
    // technical error / timeout, a refusal, a cut-off answer or an answer that fails the shape checks; every attempt's
    // tokens are settled at its own model. settle defaults to 'unknown' (charge the hold): only a proven outcome lowers it
    let settle = { status: 'unknown', model: X.MODEL, input: 0, output: 0, attempts: null };
    let out = null, served = null;
    let errCode = 'upstream_error', errStatus = 502;
    const tried = [];                                   // {provider, model, outcome, ms}: the log and the response
    const attempts = [];                                // ai_settle p_attempts
    let anyUnknown = false, lastStatus = 'error', lastModel = X.MODEL;
    let params = null;
    try { params = archive ? X.buildRequestArchiveClassify(v) : X.buildRequest(v); } catch (e) { params = null; }
    // the archive request builds step 2 from the same file once step 1 has answered
    let readParams = null, readType = null, cls = null, corrections = [], step2Failed = null;
    const vRead = archive ? Object.assign({}, v) : null;
    v.data_b64 = '';
    // the HTTP status, the API error type (a fixed enum) and the API's own short reason (printable ASCII only, any
    // key-like token removed, ≤ 240 chars — the API's validation text, never document content) say why a call failed
    const why = e => {
      const st = e && Number.isInteger(e.status) ? e.status : 0;
      const ty = e && typeof e.type === 'string' && /^[a-z_]{1,40}$/.test(e.type) ? e.type : '-';
      const body = e && e.error && typeof e.error === 'object' ? e.error : null;
      const raw = body && body.error && typeof body.error.message === 'string' ? body.error.message : '';
      const reason = raw.replace(/sk-ant-[A-Za-z0-9_-]+/g, '[key]').replace(/sk-[A-Za-z0-9_-]{8,}/g, '[key]').replace(/AIza[A-Za-z0-9_-]+/g, '[key]')
        .replace(/[^\x20-\x7E]/g, '?').slice(0, 240);
      return 'http ' + st + ', ' + ty + (reason ? ', ' + reason : '');
    };
    const failed = e => {
      const c = X.classifyCallError(e, d.sdk);
      log('ai-extract: claude call failed (' + c.code + ', ' + c.settle + ', ' + why(e) + ')');
      return c;
    };
    // one Claude attempt (streamed SDK call, the 400 retry without the fallback beta) → {msg} | {fail: {code, status, settle}}
    async function readClaude(params, ms) {
      try {
        return { msg: await X.callClaude(d.claudeClient(), params, { deadlineMs: ms() }) };
      } catch (e) {
        const st = e && Number.isInteger(e.status) ? e.status : 0;
        // a 400 is rejected before the model runs (nothing billed). When the request carried the server-side
        // fallback beta, try once more without it (betas + fallbacks): an account without that beta rejects the
        // whole request
        if (st === 400 && Array.isArray(params.betas) && params.betas.length) {
          log('ai-extract: claude call rejected (' + why(e) + '); retrying without the fallback beta');
          const p2 = Object.assign({}, params);
          delete p2.betas; delete p2.fallbacks;
          try { return { msg: await X.callClaude(d.claudeClient(), p2, { deadlineMs: ms() }) }; }
          catch (e2) { return { fail: failed(e2) }; }
        }
        return { fail: failed(e) };
      }
    }
    // one OpenAI / Gemini attempt through index.ts' send(provider, model, body, {deadlineMs}) → {status, json}
    async function readHttp(params, p, ms) {
      try {
        const body = p.provider === 'openai' ? X.buildOpenAi(params, p.model) : X.buildGemini(params);
        const r = await d.send(p.provider, p.model, body, { deadlineMs: ms() });
        if (!r || !Number.isInteger(r.status)) throw new Error('no answer');
        if (r.status < 200 || r.status > 299) throw { status: r.status };
        return { norm: p.provider === 'openai' ? X.normOpenAi(r.json, p.model) : X.normGemini(r.json, p.model) };
      } catch (e) {
        log('ai-extract: ' + p.provider + ' call failed (http ' + (e && Number.isInteger(e.status) ? e.status : 0) + ')');
        return { fail: X.classifyHttpError(e) };
      }
    }
    if (!params) {
      // building the request failed: nothing was sent
      settle = { status: 'error', model: X.MODEL, input: 0, output: 0, attempts: null };
      errCode = 'internal'; errStatus = 500;
      log('ai-extract: request build failed');
    } else {
      // one deadline for all the attempts (and the rare 400 retry, which is answered before the model runs)
      const claudeMs = Number.isFinite(d.claudeTimeoutMs) && d.claudeTimeoutMs > 0 ? d.claudeTimeoutMs : CLAUDE_DEADLINE_MS;
      const deadline = Math.min(now() + claudeMs, t0 + REQUEST_BUDGET_MS);
      // < 1 s left → 0: the call is refused without sending (upstream_error, settled 'error' at no cost)
      // stepEnd: the end of the current archive step (step 1 is capped so step 2 keeps time); Infinity otherwise
      let stepEnd = Infinity;
      const left = () => { const r = Math.min(deadline, stepEnd) - now(); return r >= 1000 ? r : 0; };
      // one model step through the providers in order → the post-processed answer, or null (errCode / errStatus say why)
      // parseType: the answer checks (answerOf); post(data): the server post-processing of a checked answer
      async function runChain(params, parseType, post) {
        let res = null;
        for (let i = 0; i < chain.length && !res; i++) {
          const p = chain[i], isLast = i === chain.length - 1;
          if (i > 0 && left() < X.PROVIDER_MIN_MS) { log('ai-extract: no time left for the next provider'); break; }
          // a provider that is not the last one leaves time for the next
          const ms = () => (isLast ? left() : Math.min(left(), X.PROVIDER_DEADLINE_MS));
          const t1 = now(), before = attempts.length;
          const r = p.provider === 'anthropic' ? await readClaude(params, ms) : await readHttp(params, p, ms);
          lastModel = p.model;
          let outcome;
          if (r.fail) {
            errCode = r.fail.code; errStatus = r.fail.status;
            if (r.fail.settle === 'unknown') anyUnknown = true;
            lastStatus = 'error';
            outcome = r.fail.code;
          } else {
            const parsed = r.msg ? X.parseMessage(r.msg, v.prompt_version, parseType) : X.parseAnswer(r.norm, v.prompt_version, parseType);
            (parsed.usage.attempts || []).forEach(a => attempts.push(a));
            lastModel = parsed.model;
            if (parsed.ok) {
              try { res = post(parsed.data); served = { provider: p.provider, model: parsed.model, engine: p.provider === 'anthropic' ? X.ENGINE : p.model }; outcome = 'ok'; }
              catch (e) { errCode = 'internal'; errStatus = 500; lastStatus = 'error'; outcome = 'internal'; log('ai-extract: post-processing failed'); }
            } else if (parsed.code === 'refused') { errCode = 'refused'; errStatus = 422; lastStatus = 'refused'; outcome = 'refused'; }
            else if (parsed.code === 'truncated') { errCode = 'truncated'; errStatus = 422; lastStatus = 'error'; outcome = 'truncated'; }
            else { errCode = 'bad_output'; errStatus = 502; lastStatus = 'error'; outcome = 'bad_output'; }
          }
          const took = Math.max(0, now() - t1);
          tried.push({ provider: p.provider, model: lastModel, outcome, ms: took });
          // a database with the providers list (20261208000100) keeps every attempt with its provider, outcome and time
          // (ai_settle → app.ai_usage.provider / call_meta), also an attempt that billed nothing
          if (withMeta) {
            if (attempts.length === before) attempts.push({ model: lastModel, input_tokens: 0, output_tokens: 0 });
            const mine = attempts.slice(before);
            mine.forEach(x => { x.provider = p.provider; });
            Object.assign(mine[mine.length - 1], { outcome, ms: took });
          }
          if (!res && !isLast) log('ai-extract: ' + p.provider + ' did not answer (' + outcome + '); trying the next provider');
        }
        return res;
      }
      if (!archive) {
        out = await runChain(params, v.doc_type, data => X.postProcess(data, v.doc_type, v.prompt_version, v.reading_mode));
      } else {
        // step 1: the classification of every page (skipped when staff chose the kind: their choice is never overridden)
        if (v.archive_kind) cls = X.archiveForcedCls(v.archive_kind);
        else {
          stepEnd = now() + X.ARCHIVE_STEP1_MS;
          cls = await runChain(params, X.ARCHIVE_TYPE, data => X.archiveClassifyPost(data));
          stepEnd = Infinity;
        }
        readType = cls ? X.archiveReadType(cls) : null;
        if (cls && !readType) out = { archiveOnly: true };
        else if (cls) {
          // step 2: the existing per-type reading of the main document (+ the Jeddah correction of a prepared declaration)
          served = null;
          const vr = X.archiveReadRequest(vRead, readType);
          try { readParams = X.buildRequest(vr); } catch (e) { readParams = null; }
          if (!readParams) { errCode = 'internal'; errStatus = 500; lastStatus = 'error'; log('ai-extract: request build failed'); }
          else {
            out = await runChain(readParams, readType, data => {
              const fx = X.jeddahFixRaw(data, cls, readType);
              corrections = fx.corrections;
              return X.archiveMarkStage(X.archiveMarkCorrections(X.postProcess(fx.data, readType, v.prompt_version, X.ARCHIVE_MODE), fx.corrections), cls, readType);
            });
          }
          // step 1 answered, step 2 did not: the kind step 1 found is returned (the file failed, retried with that kind)
          if (!out) step2Failed = X.archiveStep2Failed(cls, errCode);
          readParams = null;
        }
        vRead.data_b64 = '';
      }
      const tok = attempts.slice(0, 10);
      settle = {
        status: out ? 'ok' : (anyUnknown ? 'unknown' : lastStatus),
        model: served ? served.model : lastModel,
        input: tok.reduce((s, a) => s + a.input_tokens, 0), output: tok.reduce((s, a) => s + a.output_tokens, 0),
        attempts: tok.length ? tok : null
      };
    }

    /* -------------------------------------------------------------- settle (always, once) */
    let st = null;
    try {
      st = await svc.rpc('ai_settle', { p_reservation: reservation, p_input_tokens: settle.input, p_output_tokens: settle.output,
        p_status: settle.status, p_model: settle.model, p_attempts: settle.attempts });
      if (st.error) log('ai-extract: settle failed');
    } catch (e) { log('ai-extract: settle failed'); }
    if (!out && step2Failed) {
      return json({ usage_id: reservation, engine: X.ENGINE, model: settle.model, prompt_version: X.PROMPT_VERSION_V3, doc_type: X.ARCHIVE_TYPE,
        detected_type: step2Failed.kind, kind: step2Failed.kind, transaction_id: null, fields: [], extracted_fields: {}, line_items: [], warnings: [],
        containers: [], mean_confidence: null, raw_text: '', ai_detail: null, source_sha256: sha, archive: step2Failed, reused: false,
        extraction_id: null, provider: null, fell_back: tried.length > 1, tried,
        usage: { input_tokens: settle.input, output_tokens: settle.output, cost_usd: st && st.data ? st.data.cost_usd : null } }, 200, origin);
    }
    if (!out) return fail(errCode, errStatus, origin);
    // 20261220000100: the archive part of the answer; an unread kind (or a final declaration, or a document the step-2 reader
    // rejected) has no reading to save: the file is stored as an attachment of that kind
    const arcInfo = archive ? X.archiveInfo(cls, out.archiveOnly ? null : out, corrections) : null;
    if (arcInfo && !arcInfo.read) {
      return json({ usage_id: reservation, engine: served ? served.engine : X.ENGINE, model: settle.model, prompt_version: X.PROMPT_VERSION_V3,
        doc_type: X.ARCHIVE_TYPE, detected_type: arcInfo.kind, kind: arcInfo.kind, transaction_id: null, fields: [], extracted_fields: {},
        line_items: [], warnings: [], containers: [], mean_confidence: null, raw_text: '', ai_detail: null, source_sha256: sha,
        archive: arcInfo, reused: false, extraction_id: null, provider: served ? served.provider : null, fell_back: tried.length > 1, tried,
        usage: { input_tokens: settle.input, output_tokens: settle.output, cost_usd: st && st.data ? st.data.cost_usd : null } }, 200, origin);
    }
    // 20261121000100: the wrong document for an appointment card / EIR read (billed: Claude ran) — nothing to save
    if (out.rejected) {
      log('ai-extract: wrong document type (' + out.rejected.reason + ')');
      return json({ error: 'wrong_document_type', reason: out.rejected.reason, detected_type: out.detected_type,
        usage_id: reservation }, 422, origin);
    }

    const body = {
      // engine: Claude's readings keep the engine name they always had (claude-opus-5-5, also when a fallback model served
      // them); an OpenAI / Gemini reading is named by the model id it was asked for (app.ai_providers: app.ai_is_engine
      // accepts it; the provider may answer with a dated variant, which stays in model)
      usage_id: reservation, engine: served ? served.engine : X.ENGINE, model: settle.model, prompt_version: v3 ? X.PROMPT_VERSION_V3 : X.PROMPT_VERSION,
      doc_type: out.doc_type, detected_type: out.detected_type, kind: out.kind, transaction_id: v.transaction_id,
      fields: out.fields, extracted_fields: out.extracted_fields, line_items: out.line_items, warnings: out.warnings,
      mean_confidence: out.mean_confidence, raw_text: out.raw_text,
      usage: { input_tokens: settle.input, output_tokens: settle.output, cost_usd: st && st.data ? st.data.cost_usd : null }
    };
    if (v3) {
      body.containers = out.containers; body.ai_detail = out.ai_detail; body.source_sha256 = sha;
      body.detected_documents = out.detected_documents;
      if (out.by_document) body.by_document = out.by_document;   // a combined file: the values per document (response only, not saved)
      body.declaration = out.declaration || null;     // v3 customs declaration (20261120000100), else null
      body.appointment = out.appointment || null;     // v3 appointment card (20261121000100), else null
      body.empty_return = out.empty_return || null;   // v3 EIR (20261121000100), else null
      body.payment = out.payment || null;             // v3 payment document (20261122000100), else null
      if (out.fee) body.fee = out.fee;                // v3 fee invoice (20261218000100); absent otherwise (earlier answers unchanged)
      body.reused = false; body.extraction_id = null;
      // which provider read it, whether an earlier one in the order failed, and each attempt (provider, model, outcome, ms)
      body.provider = served ? served.provider : null; body.fell_back = tried.length > 1; body.tried = tried;
      if (out.reading_mode === 'quick') body.reading_mode = 'quick';   // quick reading (2026-11-14); a full one: absent, as before
      if (arcInfo) body.archive = arcInfo;                             // archive entry (20261220000100): kind, stage, corrections …
    }
    return json(body, 200, origin);
  }

  const API = { handleRequest, readBody, allowedOrigin, sha256Hex, MAX_BODY, MAX_BODY_PDF, PROD_ORIGIN, CLAUDE_DEADLINE_MS, REQUEST_BUDGET_MS };
  (typeof module === 'object' && module.exports) ? (module.exports = API) : (globalThis.MarsaAiExtract = Object.assign(globalThis.MarsaAiExtract || {}, API));
})();
