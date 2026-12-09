/* ==========================================================================
   مرسى | MARSA — the transaction's fee invoices «فواتير وسدادات» (owner phase 5, migration 20261218000100_tx_fee_invoices.sql;
   docs/owner/new-tx-flow-redesign-2026-12-01.md section ج3-ج)  →  window.MarsaFeeReader
   --------------------------------------------------------------------------
   Section 'fee-invoices' of the transaction page (#txv/<id> at «نشطة», and the documents tab of #tx/<id>):
     * the fee invoices of the transaction (tx_fee_invoices RPC): type, issuer, invoice no, SADAD / payment no, amount, due
       date, status, payer, a colour WITH its words (red late / yellow differs from the transaction / green paid with proof /
       grey undocumented archive) and the identifiers that differ from the transaction;
     * the saved files of kind fee_invoice / operator_invoice that no row uses yet, each with «اقرأ فاتورة السداد»: the
       file is read once by the AI layer (aiExtract docType 'fee_invoice', ai-doc-v3), then shown in a review form. NOTHING
       is saved until a staff member presses «حفظ» (save_tx_fee_invoice with ai_usage_id + read_fields). A failed reading
       keeps the file and opens the same form empty (manual entry);
     * «إدخال يدوي»: the same form, empty; «تعديل» on a row: the same form with the row.
   The identifier checks (importer no / B/L / containers) are plain code: mismatch() mirrors app.fee_mismatch so the form
   shows them before saving; the server computes them again on every read (the transaction may change later).
   Strings: namespace 'feer' (assets/i18n/feer.js, ar + en). Server data only via textContent / createElement. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var I = window.MarsaI18n;
  var OPS = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  if (!Array.isArray(OPS.txSections)) OPS.txSections = [];

  function T(k, vars) {
    var key = 'feer.' + k;
    if (!I || typeof I.t !== 'function') return k;
    var s = I.t(key, vars);
    return s === key ? k : s;
  }

  /* ---------------- pure helpers (tested) ---------------- */
  var READ_KINDS = ['fee_invoice', 'operator_invoice'];          // the files offered for a fee-invoice reading
  var MAX_READ_BYTES = 4 * 1024 * 1024;                           // the edge function's fee-invoice limit
  var MISMATCH = ['importer', 'bl', 'container'];
  var STATUSES = ['unpaid', 'paid', 'undocumented'];
  var PAYERS = ['office', 'client'];
  var TONE_CLASS = { red: 'danger', yellow: 'warning', green: 'success', grey: 'muted', none: 'neutral' };
  // invoice / payment / B/L / container numbers: always left-to-right, fixed width (also inside Arabic text)
  var MONO = 'font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; unicode-bidi: isolate;';

  function western(v) {
    return String(v == null ? '' : v).replace(/[٠-٩]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); });
  }
  // = app.fee_ident_norm: 0-9 digits, upper case, no spaces / dashes; '' when empty
  function identNorm(v) { return western(v).replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/[\s-]+/g, '').toUpperCase(); }
  // a container as typed / read → 'ABCU1234567' | '' (the Jeddah right-to-left form '1234567 ABCU' turned back)
  function containerNorm(v) {
    var c = identNorm(v).replace(/[./]/g, '');
    var m = /^([0-9]{7})([A-Z]{4})$/.exec(c);
    if (m) c = m[2] + m[1];
    return /^[A-Z]{4}[0-9]{7}$/.test(c) ? c : '';
  }
  // free text / an array → {ok: [unique containers], bad: [what is not a container number]}
  function parseContainers(v) {
    var list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;\n،]+/);
    var ok = [], bad = [];
    list.forEach(function (x) {
      var s = String(x == null ? '' : x).trim();
      if (!s) return;
      var c = containerNorm(s);
      if (!c) bad.push(s);
      else if (ok.indexOf(c) === -1) ok.push(c);
    });
    return { ok: ok, bad: bad };
  }
  // ISO 6346 check digit (warning only: a misread number still shows as «not on the transaction»)
  function containerCheckOk(c) {
    if (!/^[A-Z]{3}[UJZ][0-9]{7}$/.test(c)) return false;
    var map = {}, v = 10, sum = 0, i;
    for (i = 0; i < 26; i++) { if (v % 11 === 0) v++; map[String.fromCharCode(65 + i)] = v; v++; }
    for (i = 0; i < 10; i++) { var ch = c.charAt(i); sum += (/[0-9]/.test(ch) ? Number(ch) : map[ch]) * Math.pow(2, i); }
    return (sum % 11) % 10 === Number(c.charAt(10));
  }
  // the transaction side of the checks from what the screens have: tx (getTransaction: bl_number, house_bl_number,
  // containers [{container_no}] | [string], bls [string]) and the client (fasah_importer_no) → {importer, bls[], containers[]}
  function txIdents(tx, client) {
    tx = tx || {};
    var bls = [tx.bl_number, tx.house_bl_number].concat(Array.isArray(tx.bls) ? tx.bls : [])
      .map(function (b) { return identNorm(b && typeof b === 'object' ? b.bl_number : b); }).filter(Boolean);
    var ctrs = (Array.isArray(tx.containers) ? tx.containers : []).map(function (c) {
      return containerNorm(c && typeof c === 'object' ? c.container_no : c);
    }).filter(Boolean);
    var imp = client && client.fasah_importer_no != null ? client.fasah_importer_no
      : (tx.clients && tx.clients.fasah_importer_no != null ? tx.clients.fasah_importer_no : (tx.fasah_importer_no != null ? tx.fasah_importer_no : null));
    return { importer: identNorm(imp) || null, bls: bls, containers: ctrs };
  }
  // = app.fee_mismatch: the identifiers read on the invoice that the transaction does not know (subset of
  // importer | bl | container, in that order). reading = {importer_no_read|importer_no, bl_read|bl_number,
  // containers_read|container_numbers}; an empty value is never a mismatch; the importer is compared only when the client's
  // Fasah number is known
  function mismatch(reading, tx, client) {
    var r = reading || {}, id = txIdents(tx, client), out = [];
    var imp = identNorm(r.importer_no_read != null ? r.importer_no_read : r.importer_no);
    var bl = identNorm(r.bl_read != null ? r.bl_read : r.bl_number);
    var ctrs = parseContainers(r.containers_read != null ? r.containers_read : (r.container_numbers || [])).ok;
    if (imp && id.importer && imp !== id.importer) out.push('importer');
    if (bl && id.bls.indexOf(bl) === -1) out.push('bl');
    if (ctrs.some(function (c) { return id.containers.indexOf(c) === -1; })) out.push('container');
    return out;
  }
  // today in Riyadh (UTC+3, no DST) as YYYY-MM-DD
  function riyadhToday(now) { return new Date((now == null ? Date.now() : now) + 3 * 3600 * 1000).toISOString().slice(0, 10); }
  function dayOf(ts) {
    if (!ts) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(ts))) return String(ts);
    var d = new Date(ts);
    return isNaN(d.getTime()) ? null : riyadhToday(d.getTime());
  }
  function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
  // = app.fee_tone on a fee row (app.fee_row shape): grey undocumented > red (unpaid on a live, non-archive transaction:
  // due date passed, or no due date and older than the type's red_after_days) > yellow (a mismatch) > green (paid with a
  // receipt or a live linked payment: has_proof) > none
  function tone(row, today) {
    var f = row || {}, d = today || riyadhToday();
    if (f.status === 'undocumented') return 'grey';
    var redAfter = f.fee_type && f.fee_type.red_after_days != null ? Number(f.fee_type.red_after_days) : 3;
    if (f.status === 'unpaid' && !f.is_archive && !f.tx_cancelled) {
      if (f.due_date ? String(f.due_date) < d : (dayOf(f.created_at) && daysBetween(dayOf(f.created_at), d) > redAfter)) return 'red';
    }
    if (Array.isArray(f.mismatch) && f.mismatch.length) return 'yellow';
    var proof = typeof f.has_proof === 'boolean' ? f.has_proof : !!(f.receipt_document_id || (f.disbursement && f.disbursement.linked));
    if (f.status === 'paid' && proof) return 'green';
    return 'none';
  }
  // Arabic search normalisation (hamza forms, taa marbuta, alef maqsura, tashkeel) + lower case
  function searchKey(v) {
    return western(v).toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/[^a-z0-9ء-ي]+/g, ' ').trim();
  }
  // words that say nothing about the type («invoice», «فاتورة»…)
  var NOISE = ['فاتوره', 'فواتير', 'invoice', 'invoices', 'charges', 'charge', 'رسوم', 'fee', 'fees', 'of', 'the', 'and', 'و', 'ال'];
  // hint words of the SEEDED type codes (a suggestion only: the staff choose the type; a renamed / new type matches by its
  // own labels)
  var HINTS = {
    port: ['port', 'ports', 'terminal', 'ميناء', 'موانئ', 'الموانئ', 'الميناء', 'محطه'],
    discharge: ['discharge', 'discharging', 'unloading', 'تفريغ', 'التفريغ'],
    extension: ['extension', 'storage', 'demurrage', 'تمديد', 'التمديد', 'تخزين', 'التخزين', 'ارضيات', 'الارضيات'],
    delivery_order: ['delivery order', 'do', 'd o', 'اذن تسليم', 'اذن التسليم', 'تسليم']
  };
  function words(s) { return searchKey(s).split(' ').filter(function (w) { return w && NOISE.indexOf(w) === -1; }); }
  // the reading's free-text hint (and the issuer) → the id of the best active, visible type, or null (never guessed when
  // nothing matches)
  function typeFromHint(hint, types, issuer) {
    var text = ' ' + words([hint, issuer].filter(Boolean).join(' ')).join(' ') + ' ';
    if (!text.trim()) return null;
    var best = null, bestScore = 0;
    (Array.isArray(types) ? types : []).forEach(function (ty) {
      if (!ty || ty.hidden || ty.is_active === false) return;
      var score = 0;
      words([ty.label_ar, ty.label_en].join(' ')).forEach(function (w) { if (w.length > 1 && text.indexOf(' ' + w + ' ') !== -1) score += 2; });
      (HINTS[ty.code] || []).forEach(function (h) { if (text.indexOf(' ' + searchKey(h) + ' ') !== -1) score += 1; });
      if (score > bestScore) { best = ty; bestScore = score; }
    });
    return best ? best.id : null;
  }
  function str(v) { return v == null ? '' : String(v); }
  // the empty form; on an archive transaction a new invoice starts «undocumented» (the payer of a finished transaction is
  // not known; staff may still choose paid + payer)
  function blank(opts) {
    return { id: null, version: null, fee_type_id: '', issuer_party_id: null, issuer_name: '', invoice_no: '', payment_no: '', amount: '',
      vat_amount: '', invoice_date: '', due_date: '', importer_no_read: '', bl_read: '', containers_read: '', document_id: null,
      receipt_document_id: null, status: opts && opts.isArchive ? 'undocumented' : 'unpaid', payer: '', paid_at: '', note: '',
      ai_usage_id: null, read_fields: null, warnings: [] };
  }
  // an ai-extract answer (fee {fields, warnings, detected_type, confidence, document_title}) + the file read → the form
  function fromReading(res, doc, types, opts) {
    var fee = res && res.fee ? res.fee : {}, f = fee.fields || {}, s = blank(opts);
    s.fee_type_id = typeFromHint(f.invoice_type_hint, types, f.issuer_name) || '';
    s.issuer_name = str(f.issuer_name); s.invoice_no = str(f.invoice_no); s.payment_no = str(f.payment_no);
    s.amount = f.amount == null ? '' : Number(f.amount).toFixed(2); s.vat_amount = f.vat_amount == null ? '' : Number(f.vat_amount).toFixed(2);
    s.invoice_date = str(f.invoice_date); s.due_date = str(f.due_date); s.importer_no_read = str(f.importer_no);
    s.bl_read = str(f.bl_number); s.containers_read = (Array.isArray(f.container_numbers) ? f.container_numbers : []).join(', ');
    s.document_id = doc && doc.id ? doc.id : null;
    s.ai_usage_id = res && res.usage_id ? res.usage_id : null;
    // what the machine read, kept unchanged on the row (≤ 16 KB): the fee block and the engine that read it
    s.read_fields = s.ai_usage_id ? { fee: fee, engine: res.engine || null, model: res.model || null, prompt_version: res.prompt_version || null } : null;
    s.warnings = Array.isArray(fee.warnings) ? fee.warnings.slice(0, 20) : [];
    return s;
  }
  // a fee row (app.fee_row) → the form
  function fromRow(row) {
    var r = row || {}, s = blank();
    s.id = r.id || null; s.version = r.version || null;
    s.fee_type_id = r.fee_type && r.fee_type.id ? r.fee_type.id : '';
    s.issuer_party_id = r.issuer_party_id || null; s.issuer_name = str(r.issuer_name); s.invoice_no = str(r.invoice_no);
    s.payment_no = str(r.payment_no); s.amount = r.amount == null ? '' : Number(r.amount).toFixed(2);
    s.vat_amount = r.vat_amount == null ? '' : Number(r.vat_amount).toFixed(2); s.invoice_date = str(r.invoice_date);
    s.due_date = str(r.due_date); s.importer_no_read = str(r.importer_no_read); s.bl_read = str(r.bl_read);
    s.containers_read = (Array.isArray(r.containers_read) ? r.containers_read : []).join(', ');
    s.document_id = r.document_id || null; s.receipt_document_id = r.receipt_document_id || null;
    s.status = STATUSES.indexOf(r.status) !== -1 ? r.status : 'unpaid'; s.payer = r.payer || ''; s.paid_at = str(r.paid_at);
    s.note = str(r.note);
    return s;
  }
  // a reading of the file that an existing row (made by the checklist or by hand, not read yet) already uses → that row's
  // form with the read values filled in where the reading has them; the row keeps its id / version / type / payment state
  var READ_KEYS = ['issuer_name', 'invoice_no', 'payment_no', 'amount', 'vat_amount', 'invoice_date', 'due_date', 'importer_no_read', 'bl_read', 'containers_read'];
  function mergeReading(row, reading) {
    var s = fromRow(row), r = reading || {};
    READ_KEYS.forEach(function (k) { if (r[k] != null && String(r[k]) !== '') s[k] = r[k]; });
    if (!s.fee_type_id && r.fee_type_id) s.fee_type_id = r.fee_type_id;
    s.document_id = r.document_id || s.document_id;
    s.ai_usage_id = r.ai_usage_id || null; s.read_fields = r.read_fields || null;
    s.warnings = Array.isArray(r.warnings) ? r.warnings : [];
    return s;
  }
  // the live row that uses this file as its invoice and has no reading yet (the reading goes onto it), or null
  function rowForDoc(docId, rows) {
    var out = null;
    (Array.isArray(rows) ? rows : []).forEach(function (r) { if (!out && r && r.document_id === docId && r.has_reading === false) out = r; });
    return out;
  }
  function money(v) {
    var t = western(v).replace(/[,٬\s]/g, '').replace(/٫/g, '.');
    if (t === '') return null;
    return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
  }
  // the problems of a form before saving → [field keys] (the server checks everything again)
  function validate(s, opts) {
    var o = opts || {}, bad = [];
    if (!s.fee_type_id) bad.push('fee_type');
    var a = money(s.amount), v = money(s.vat_amount);
    if (a !== null && !(a > 0)) bad.push('amount');
    if (v !== null && (isNaN(v) || (a !== null && !isNaN(a) && v > a))) bad.push('vat_amount');
    var p = western(s.payment_no).replace(/[\s-]+/g, '');
    if (p && !/^[0-9]{1,30}$/.test(p)) bad.push('payment_no');
    ['invoice_date', 'due_date', 'paid_at'].forEach(function (k) { if (s[k] && !/^\d{4}-\d{2}-\d{2}$/.test(s[k])) bad.push(k); });
    if (s.paid_at && s.paid_at > (o.today || riyadhToday())) bad.push('paid_at');
    if (parseContainers(s.containers_read).bad.length) bad.push('containers_read');
    if (identNorm(s.importer_no_read).length > 30) bad.push('importer_no_read');
    if (identNorm(s.bl_read).length > 40) bad.push('bl_read');
    if (s.status === 'paid' && PAYERS.indexOf(s.payer) === -1) bad.push('payer');
    if (s.status === 'undocumented' && !o.isArchive) bad.push('status');
    return bad;
  }
  // the form → the save_tx_fee_invoice payload (keys of the RPC's list only). A new row sends only what is filled; an edit
  // sends every field (an emptied field is cleared). ai_usage_id + read_fields only with a new reading.
  function toPayload(s, opts) {
    var o = opts || {}, edit = !!s.id, p = {};
    var put = function (k, v) { if (v === '' || v == null) { if (edit) p[k] = null; } else p[k] = v; };
    p.fee_type_id = s.fee_type_id || null;
    if (s.issuer_party_id) p.issuer_party_id = s.issuer_party_id;
    put('issuer_name', String(s.issuer_name || '').trim());
    put('invoice_no', western(s.invoice_no).trim());
    put('payment_no', western(s.payment_no).replace(/[\s-]+/g, ''));
    var a = money(s.amount), v = money(s.vat_amount);
    put('amount', a === null || isNaN(a) ? null : a);
    put('vat_amount', v === null || isNaN(v) ? null : v);
    put('invoice_date', s.invoice_date); put('due_date', s.due_date);
    put('importer_no_read', identNorm(s.importer_no_read)); put('bl_read', identNorm(s.bl_read));
    var c = parseContainers(s.containers_read).ok;
    if (c.length || edit) p.containers_read = c;
    if (s.document_id) p.document_id = s.document_id;
    if (s.receipt_document_id) p.receipt_document_id = s.receipt_document_id;
    p.status = STATUSES.indexOf(s.status) !== -1 ? s.status : 'unpaid';
    p.payer = p.status === 'paid' && PAYERS.indexOf(s.payer) !== -1 ? s.payer : null;
    put('paid_at', p.status === 'paid' ? s.paid_at : '');
    put('note', String(s.note || '').trim());
    if (s.ai_usage_id && s.read_fields && !o.keepUsage) { p.ai_usage_id = s.ai_usage_id; p.read_fields = s.read_fields; }
    if (o.confirmMismatch) p.confirm_mismatch = true;
    return p;
  }
  // the saved files that may be read as a fee invoice and that no live row has read yet (newest first): a file a row uses as
  // its invoice without a reading (has_reading false: attached through the checklist or by hand) is still offered
  function unreadDocs(docs, rows) {
    var used = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (r && r.document_id && r.has_reading !== false) used[r.document_id] = 1;
      if (r && r.receipt_document_id) used[r.receipt_document_id] = 1;
    });
    return (Array.isArray(docs) ? docs : []).filter(function (d) {
      var k = d && (d.classification || d.kind);
      return d && d.id && !d.voided_at && !used[d.id] && (READ_KINDS.indexOf(k) !== -1 || READ_KINDS.indexOf(d.kind) !== -1);
    }).sort(function (a, b) { return String(b.uploaded_at || '').localeCompare(String(a.uploaded_at || '')); });
  }
  // the type's label in the shown language
  function typeLabel(ty, isEn) { return ty ? ((isEn && ty.label_en) || ty.label_ar || ty.code) : ''; }

  /* ---------------- the section ---------------- */
  // the last reading of each file in this page session: a closed review form never costs a second reading of the same file
  // (the reading is billed and the edge function does not answer fee invoices from stored readings); cleared once saved
  var READ_CACHE = {};
  function call(api, name) {
    var A = api && (api.MarsaApi || api), f = A && A[name];
    var args = Array.prototype.slice.call(arguments, 2);
    if (typeof f !== 'function') return Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE', message: name } });
    return Promise.resolve().then(function () { return f.apply(A, args); })
      .then(function (r) { return r || { data: null, error: null }; }, function (e) { return { data: null, error: { message: String(e && e.message || e) } }; });
  }
  function errText(api, e) { return api && typeof api.errText === 'function' ? api.errText(e) : ((e && e.message) || String(e)); }
  function label(api, domain, code, fb) {
    if (code == null || code === '') return T('none');
    if (api && typeof api.label === 'function') { try { var s = api.label(domain, code); if (s && s !== code) return s; } catch (e) { /* below */ } }
    var k = fb + code, x = T(k);
    return x === k ? String(code) : x;
  }
  // a saved document's bytes as base64 (signed URL of our own project → fetch), refused above the reading limit
  function docB64(api, doc) {
    return call(api, 'documentUrl', doc).then(function (u) {
      if (u.error || !u.data) throw u.error || { code: 'MRS_UNAVAILABLE' };
      if (typeof fetch !== 'function') throw { code: 'MRS_UNAVAILABLE' };
      return fetch(u.data);
    }).then(function (res) {
      if (!res || !res.ok) throw { code: 'MRS_UNAVAILABLE' };
      return res.blob();
    }).then(function (blob) {
      if (blob.size > MAX_READ_BYTES) throw { local: 'too_large' };
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { var s = String(fr.result || ''); var i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : ''); };
        fr.onerror = function () { reject({ code: 'MRS_UNAVAILABLE' }); };
        fr.readAsDataURL(blob);
      });
    });
  }

  function renderFees(root, tx, api) {
    var el = api.el;
    var isEn = typeof api.isEn === 'function' ? !!api.isEn() : false;
    var canWrite = !api.cancelled && !tx.cancelled_at && typeof api.can === 'function' && api.can('opsWriter', tx.branch_id);
    var S = { data: null, docs: [], client: null, form: null, busy: null, msg: null, loadError: null };
    var head = el('header', { class: 'app-card-head adm-card-head' }, [el('h3', { class: 'app-card-title', text: T('title') })]);
    var body = el('div', { class: 'app-card-body adm-card-body fee-tx' }, el('p', { class: 'text-sm text-muted', text: T('loading') }));
    root.appendChild(el('section', { class: 'app-card adm-card ops-tx-card fee-tx-card' }, [head, body]));

    function load() {
      return Promise.all([call(api, 'txFeeInvoices', tx.id), call(api, 'listDocuments', { transactionId: tx.id }),
        tx.client_id && !S.client ? call(api, 'getClient', tx.client_id) : Promise.resolve({ data: S.client })]).then(function (rs) {
        if (rs[0].error) { S.data = null; S.loadError = rs[0].error; }
        else { S.data = rs[0].data || { rows: [], types: [] }; S.loadError = null; }
        S.docs = rs[1] && !rs[1].error && Array.isArray(rs[1].data) ? rs[1].data : [];
        S.client = rs[2] && !rs[2].error ? rs[2].data : null;
        paint();
      });
    }
    function types() { return S.data && Array.isArray(S.data.types) ? S.data.types : []; }
    // the server's view of the transaction (tx_fee_invoices): archive flag and the identifiers of app.fee_mismatch (B/Ls
    // incl. the linked ones, containers, the client's Fasah no); the page's tx object is the fallback
    function isArchive() { return S.data && typeof S.data.is_archive === 'boolean' ? S.data.is_archive : !!tx.is_archive; }
    function identTx() {
      var id = S.data && S.data.ident;
      if (!id) return { tx: tx, client: S.client };
      return { tx: { bls: Array.isArray(id.bls) ? id.bls : [], containers: Array.isArray(id.containers) ? id.containers : [],
        fasah_importer_no: id.fasah_importer_no == null ? null : id.fasah_importer_no }, client: null };
    }
    function editable() { return canWrite && !!(S.data && S.data.can_edit !== false); }
    function ltr(v) { return el('bdi', { dir: 'ltr', class: 'num fee-mono', style: MONO, text: String(v == null ? '' : v) }); }
    function toneBadge(tn) {
      return el('span', { class: 'badge badge-sm badge-' + (TONE_CLASS[tn] || 'neutral') + ' fee-tone fee-tone-' + tn, 'data-tone': tn,
        text: label(api, 'tx_fee_tone', tn, 'tone_') });
    }
    function message(kind, text) { S.msg = { kind: kind, text: text }; }

    function paint() {
      body.textContent = '';
      if (S.msg) body.appendChild(el('div', { class: 'alert alert-' + S.msg.kind, role: 'status' }, el('div', { text: S.msg.text })));
      if (S.loadError) {
        body.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, el('div', { text: errText(api, S.loadError) })));
        return;
      }
      if (S.form) { body.appendChild(formNode()); return; }
      var acts = el('div', { class: 'adm-card-actions fee-tx-actions' });
      if (editable()) acts.appendChild(el('button', { class: 'btn btn-sm btn-secondary', type: 'button', 'data-act': 'fee-manual', text: T('manual'),
        onclick: function () { S.form = blank({ isArchive: isArchive() }); S.msg = null; paint(); } }));
      body.appendChild(acts);
      var rows = S.data && Array.isArray(S.data.rows) ? S.data.rows : [];
      // the files waiting for a reading
      var unread = unreadDocs(S.docs, rows);
      if (unread.length && editable()) {
        body.appendChild(el('h4', { class: 'docb-tx-h', text: T('unread_title') + ' (' + unread.length + ')' }));
        body.appendChild(el('ul', { class: 'fee-unread' }, unread.map(function (d) {
          var b = el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-act': 'fee-read', 'data-doc': d.id,
            text: S.busy === d.id ? T('reading') : T('read') });
          b.disabled = !!S.busy;
          b.addEventListener('click', function () { read(d); });
          return el('li', null, [el('bdi', { dir: 'auto', text: d.original_name || T('file') }), ' ', b]);
        })));
      }
      if (!rows.length) { body.appendChild(el('p', { class: 'text-sm text-muted', text: T('empty') })); return; }
      var cols = ['type', 'issuer', 'invoice_no', 'payment_no', 'amount', 'due_date', 'status', 'payer', 'tone'];
      body.appendChild(el('div', { class: 'table-wrap adm-table-wrap' }, el('table', { class: 'table adm-table fee-tx-table' }, [
        el('thead', null, el('tr', null, cols.map(function (c) { return el('th', { scope: 'col', text: T('c_' + c) }); })
          .concat(editable() ? [el('th', { scope: 'col', class: 'sr-only', text: T('c_actions') })] : []))),
        el('tbody', null, rows.map(function (r) {
          var tn = r.tone || tone(r);
          var mm = Array.isArray(r.mismatch) ? r.mismatch : [];
          var tr = el('tr', { class: 'fee-row fee-row-' + tn, 'data-fee': r.id }, [
            el('td', { text: r.fee_type ? typeLabel(r.fee_type, isEn) : T('none') }),
            el('td', null, el('bdi', { dir: 'auto', text: r.issuer_name || T('none') })),
            el('td', null, r.invoice_no ? ltr(r.invoice_no) : T('none')),
            el('td', null, r.payment_no ? ltr(r.payment_no) : T('none')),
            el('td', { class: 'num' }, r.amount == null ? T('none') : ltr(Number(r.amount).toFixed(2))),
            el('td', null, r.due_date ? ltr(r.due_date) : T('none')),
            el('td', { text: label(api, 'tx_fee_status', r.status, 'st_') }),
            el('td', { text: r.payer ? label(api, 'tx_fee_payer', r.payer, 'payer_') : T('none') }),
            el('td', null, [toneBadge(tn)].concat(mm.map(function (m) {
              return el('div', { class: 'text-xs fee-mm', 'data-mm': m, text: label(api, 'tx_fee_mismatch', m, 'mm_') });
            })).concat(r.status !== 'paid' && r.disbursement && r.disbursement.linked ? [el('div', { class: 'text-xs fee-linked-warn', text: T('linked_warn') })] : []))
          ]);
          if (editable()) {
            tr.appendChild(el('td', null, el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'data-act': 'fee-edit', text: T('edit'),
              onclick: function () { S.form = fromRow(r); S.msg = null; paint(); } })));
          }
          return tr;
        }))
      ])));
    }

    function read(doc) {
      if (S.busy) return;
      var rows = S.data && Array.isArray(S.data.rows) ? S.data.rows : [];
      var target = rowForDoc(doc.id, rows), opts = { isArchive: isArchive() };
      function open(data) {
        var rd = fromReading(data || {}, doc, types(), opts);
        S.form = target ? mergeReading(target, rd) : rd;
        paint();
      }
      // read before (form closed without saving): reopen it, no second reading
      if (READ_CACHE[doc.id]) { S.msg = null; open(READ_CACHE[doc.id]); return; }
      S.busy = doc.id; S.msg = null; paint();
      docB64(api, doc).then(function (b64) {
        return call(api, 'aiExtract', { orgId: api.orgId || undefined, docType: 'fee_invoice', promptVersion: 'ai-doc-v3', transactionId: tx.id,
          file: { media_type: doc.mime_type, data_b64: b64 }, lang: isEn ? 'en' : 'ar' });
      }).then(function (r) {
        S.busy = null;
        if (r.error) throw r.error;
        READ_CACHE[doc.id] = r.data || {};
        open(r.data);
      }).then(null, function (e) {
        // the file stays saved: the same form opens empty (or with the row) for a manual entry, with the reason on top
        S.busy = null;
        message('warning', (e && e.local ? T('err_' + e.local) : errText(api, e)) + ' ' + T('read_failed_manual'));
        var f = target ? fromRow(target) : blank(opts); f.document_id = doc.id; S.form = f;
        paint();
      });
    }

    function formNode() {
      var f = S.form, archive = isArchive();
      var wrap = el('form', { class: 'fee-form', novalidate: 'novalidate' });
      wrap.appendChild(el('h4', { class: 'docb-tx-h', text: f.id ? T('form_edit') : (f.ai_usage_id ? T('form_review') : T('form_new')) }));
      if (f.ai_usage_id) wrap.appendChild(el('p', { class: 'form-hint', text: T('review_hint') }));
      if (f.warnings && f.warnings.length) {
        wrap.appendChild(el('ul', { class: 'fee-warnings' }, f.warnings.map(function (w) {
          var k = 'w_' + w, x = T(k);
          return el('li', { class: 'text-sm', 'data-w': w, text: x === k ? T('w_other') : x });
        })));
      }
      var mmBox = el('div', { class: 'fee-mm-box', 'aria-live': 'polite' });
      var n = 0;
      function field(key, node, hint) {
        var id = 'fee-f-' + key + '-' + (++n);
        node.setAttribute('id', id);
        var g = el('div', { class: 'form-group fee-field' }, [el('label', { class: 'form-label', for: id, text: T('f_' + key) }), node]);
        if (hint) g.appendChild(el('span', { class: 'form-hint', text: hint }));
        return g;
      }
      function input(key, type, ltrMono) {
        var i = el('input', { class: 'form-control' + (ltrMono ? ' num fee-mono' : ''), type: type === 'decimal' || !type ? 'text' : type, name: key,
          dir: ltrMono ? 'ltr' : null, style: ltrMono ? MONO : null, inputmode: type === 'decimal' ? 'decimal' : null });
        i.value = f[key] == null ? '' : String(f[key]);
        i.addEventListener('input', function () { f[key] = i.value; if (['importer_no_read', 'bl_read', 'containers_read'].indexOf(key) !== -1) drawMm(); });
        return i;
      }
      function select(key, options) {
        var s = el('select', { class: 'form-control', name: key });
        options.forEach(function (o) { var op = el('option', { value: o.value, text: o.text }); if (String(f[key] || '') === o.value) op.selected = true; s.appendChild(op); });
        s.addEventListener('change', function () { f[key] = s.value; if (key === 'status') { S.form = f; paint(); } });
        return s;
      }
      var typeOpts = [{ value: '', text: T('choose') }].concat(types().filter(function (ty) { return !ty.hidden || ty.id === f.fee_type_id; })
        .map(function (ty) { return { value: ty.id, text: typeLabel(ty, isEn) }; }));
      var grid = el('div', { class: 'fee-grid' }, [
        field('fee_type', select('fee_type_id', typeOpts)),
        field('issuer_name', input('issuer_name')),
        field('invoice_no', input('invoice_no', 'text', true)),
        field('payment_no', input('payment_no', 'text', true), T('h_payment_no')),
        field('amount', input('amount', 'decimal', true), T('h_amount')),
        field('vat_amount', input('vat_amount', 'decimal', true)),
        field('invoice_date', input('invoice_date', 'date')),
        field('due_date', input('due_date', 'date'), T('h_due_date')),
        field('importer_no_read', input('importer_no_read', 'text', true)),
        field('bl_read', input('bl_read', 'text', true)),
        field('containers_read', input('containers_read', 'text', true), T('h_containers')),
        field('status', select('status', STATUSES.filter(function (x) { return x !== 'undocumented' || archive || f.status === x; })
          .map(function (x) { return { value: x, text: label(api, 'tx_fee_status', x, 'st_') }; })))
      ]);
      if (f.status === 'paid') {
        grid.appendChild(field('payer', select('payer', [{ value: '', text: T('choose') }].concat(PAYERS.map(function (x) {
          return { value: x, text: label(api, 'tx_fee_payer', x, 'payer_') }; })))));
        grid.appendChild(field('paid_at', input('paid_at', 'date')));
      }
      grid.appendChild(field('note', input('note')));
      wrap.appendChild(grid);
      wrap.appendChild(mmBox);
      function drawMm() {
        mmBox.textContent = '';
        var it = identTx();
        mismatch(f, it.tx, it.client).forEach(function (m) {
          mmBox.appendChild(el('div', { class: 'alert alert-warning fee-mm-live', 'data-mm': m, role: 'status' },
            el('div', { text: '! ' + label(api, 'tx_fee_mismatch', m, 'mm_') })));
        });
        parseContainers(f.containers_read).ok.filter(function (c) { return !containerCheckOk(c); }).forEach(function (c) {
          mmBox.appendChild(el('div', { class: 'text-sm text-muted fee-check-digit' }, [T('check_digit') + ' ', ltr(c)]));
        });
      }
      drawMm();
      var save = el('button', { class: 'btn btn-primary', type: 'submit', 'data-act': 'fee-save', text: S.busy === 'save' ? T('saving') : T('save') });
      save.disabled = !!S.busy;
      var cancel = el('button', { class: 'btn btn-secondary', type: 'button', 'data-act': 'fee-cancel', text: T('cancel'),
        onclick: function () { S.form = null; S.msg = null; paint(); } });
      wrap.appendChild(el('div', { class: 'adm-card-actions' }, [save, cancel]));
      wrap.addEventListener('submit', function (e) { if (e && e.preventDefault) e.preventDefault(); submit(); });
      return wrap;
    }

    function submit() {
      var f = S.form;
      if (!f || S.busy) return;
      var bad = validate(f, { isArchive: isArchive() });
      if (bad.length) { message('danger', T('invalid', { list: bad.map(function (k) { return T('f_' + k); }).join('، ') })); paint(); return; }
      S.busy = 'save'; S.msg = null; paint();
      if (!f.idem) f.idem = typeof api.newIdemKey === 'function' ? api.newIdemKey() : undefined;
      call(api, 'saveTxFeeInvoice', { transactionId: tx.id, id: f.id || undefined, version: f.version || undefined, payload: toPayload(f) }, { idemKey: f.idem })
        .then(function (r) {
          S.busy = null;
          if (r.error) { message('danger', errText(api, r.error)); paint(); return; }
          if (f.document_id && f.ai_usage_id) delete READ_CACHE[f.document_id];
          S.form = null;
          var mm = r.data && Array.isArray(r.data.mismatch) ? r.data.mismatch : [];
          message(mm.length ? 'warning' : 'success', mm.length ? T('saved_mismatch') : T('saved'));
          return load();
        });
    }

    return load();
  }

  var API = {
    VERSION: 'fee-reader-1', t: T,
    pure: { mismatch: mismatch, toPayload: toPayload, typeFromHint: typeFromHint, tone: tone, fromReading: fromReading, fromRow: fromRow,
      validate: validate, unreadDocs: unreadDocs, mergeReading: mergeReading, rowForDoc: rowForDoc, parseContainers: parseContainers, containerNorm: containerNorm, identNorm: identNorm,
      containerCheckOk: containerCheckOk, txIdents: txIdents, riyadhToday: riyadhToday, blank: blank, READ_KINDS: READ_KINDS,
      MAX_READ_BYTES: MAX_READ_BYTES, MISMATCH: MISMATCH, STATUSES: STATUSES, PAYERS: PAYERS, TONE_CLASS: TONE_CLASS },
    render: renderFees
  };
  window.MarsaFeeReader = API;
  var MINE = [{ id: 'fee-invoices', order: 23, tab: 'docs', render: renderFees }];
  var ids = MINE.map(function (s) { return s.id; });
  for (var i = OPS.txSections.length - 1; i >= 0; i--) {
    if (OPS.txSections[i] && ids.indexOf(OPS.txSections[i].id) !== -1) OPS.txSections.splice(i, 1);
  }
  MINE.forEach(function (s) { OPS.txSections.push(s); });
})();
