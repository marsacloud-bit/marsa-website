/* ==========================================================================
   مرسى | MARSA — legacy step 5 UI: empty-return proofs on the transaction page (#tx/<id>)  →  MarsaOps.txReturn
   --------------------------------------------------------------------------
   Contract: docs/online/LEGACY_APPT_AR.md §5 (20261121000100). Loaded after tx-appt.js, before admin.js.
   Section 'empty_return' (order 56, anchor #tx-empty-return):
     * the containers with their return status and the return deadline (deadline-only save: save_empty_return_deadline);
     * «قراءة إيصال إعادة الفارغ»: an EIR (PDF / image ≤ 8 MB) read by Claude (aiExtract empty_return_receipt) becomes a
       PENDING proof (create_empty_return_proof source ai) with the values read + the confidence. A reading is NEVER applied:
       the container is untouched until a staff member confirms (owner decision 2026-11-10);
     * a manual proof (file + container + delivery date AND time + depot, or «غير مقروء»);
     * the register (list_empty_return_proofs): status, container, delivery time, depot, confidence, notes;
     * «تأكيد إعادة الفارغ» (transport writers of the branch only, behind a confirm dialog) → verify_empty_return_proof, which
       writes the container return through the existing evidence path; «إلغاء الإثبات» with a reason → void_empty_return_proof.
   * «طلب تمديد المهلة» (20261128000100, docs/online/LEGACY_APPT_AR.md §5b): the program PREPARES the extension request e-mail to
     the shipping agent (prepare_return_extension: containers due / overdue, the agent of the B/L, its e-mail, Arabic + English
     text); the user edits it, opens it in their own mail program («فتح في البريد», mailto:) or copies it, SENDS it themselves and
     presses «تم الإرسال» (mark_return_extension_sent — the program sends nothing); the agent's answer («تسجيل رد الوكيل»,
     decide_return_extension) moves the return deadline; «إلغاء الطلب» with a reason. #alerts opens this block through
     MarsaOps.pendingFocus = {tx, section: 'empty_return', open: 'rx'}.
   * «آخر يوم مجاني» (owner ج8 phase 2, 20261224000100 — tx_free_time): per container the ACTUAL discharge time (entered by
     staff, Riyadh time), the date computed from the line's rule (with the rule's source and the date it was seen; «لا قاعدة»
     when none), the agent's date + how it was confirmed, the PLAN date — the earlier one, yellow, while the agent's
     date is not confirmed in writing; the agent's written date, green, once it is — and the original deadline next to every decided extension (type + period;
     the amount for finance only). Nothing here writes the return deadline by itself: «اعتماد كموعد الإرجاع» is a staff press
     through the existing deadline save. A rule change moves nothing until staff press «إعادة الحساب» (with a reason).
   * «تعذّر الرد والرسائل» (owner ج8 phase 3, 20261225000100 — list_cannot_return): per container the periods in which a ready
     empty could not be returned (reason, start / end in Riyadh time, evidence = documents of this transaction, note,
     circular reference), «انتهى التعذّر» to end one (a staff press: never ended by the return itself), «تغيير مكان الرد»
     (the previous yard + instruction stay in the history next to the new ones, with the extra trip's invoice reference), the
     follow-up log. «رسالة جاهزة»: the server renders a DRAFT from the office's text (copy / open in the user's own mail
     program); the program sends nothing, and «تم الإرسال» records the user's statement. «رد الوكيل» records the answer.
     The proof confirmation asks for a note when the depot differs from the approved return yard (MRS_NOTE_REQUIRED
     yard_mismatch): a note, not a block.
   * Strings: namespace 'appt' (assets/i18n/appt.js). Server data only via textContent / createElement. ES5, no library.
   ========================================================================== */
(function () {
  'use strict';

  var I = window.MarsaI18n;
  var OPS = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  if (!Array.isArray(OPS.txSections)) OPS.txSections = [];

  function T(k, vars) {
    var key = 'appt.' + k;
    if (!I || typeof I.t !== 'function') return k;
    var s = I.t(key, vars);
    return s === key ? k : s;
  }

  /* ---------- pure helpers ---------- */
  var PROOF_STATUSES = ['pending_review', 'unreadable', 'approved', 'voided'];
  var MATCH_NOTES = ['container_not_read', 'container_not_in_transaction', 'container_format', 'delivery_time_missing', 'depot_missing', 'ai_read_failed'];
  // the AI ran on the file but produced no usable reading: legacy analyzeAndSaveEmptyReturnProofR12110 still keeps the file
  // and records an «تعذر القراءة» proof for staff to complete (a wrong document, the quota, a file too large: no proof)
  var READ_FAIL_SAVES = ['MRS_AI_FAILED', 'MRS_AI_REFUSED', 'MRS_AI_TRUNCATED', 'MRS_AI_UNSUPPORTED'];
  function readFailSaves(e) { return !!e && READ_FAIL_SAVES.indexOf(e.code) !== -1; }
  var EIR_MAX = 8388608, IMAGE_MAX = 5242880;
  var MEDIA = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
  var EIR_REJECT = ['not_empty_return_receipt', 'not_empty_return'];
  var CLOSED_RETURN = ['returned_verified', 'waived'];
  function western(s) {
    return String(s == null ? '' : s).replace(/[٠-٩]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); });
  }
  function mediaType(f) {
    var t = String(f && f.type || '').toLowerCase();
    if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'].indexOf(t) !== -1) return t;
    var n = String(f && f.name || ''), i = n.lastIndexOf('.');
    return i > 0 ? MEDIA[n.slice(i + 1).toLowerCase()] || null : null;
  }
  // the proof file: PDF / image ≤ 8 MB (MRS_EMPTY_RETURN_FILE); for the AI reading an image ≤ 5 MB (the per-image limit)
  function fileProblem(f, forAi) {
    var m = mediaType(f);
    if (!f) return 'required';
    if (!m) return 'unsupported';
    if (Number(f.size) > EIR_MAX) return 'too_large';
    if (forAi && m !== 'application/pdf' && Number(f.size) > IMAGE_MAX) return 'too_large_image';
    return null;
  }
  function dateTimeState(v) {
    var s = western(v).trim();
    if (!s) return 'empty';
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'date_only';
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? 'ok' : 'invalid';
  }
  // an ISO time → 'YYYY-MM-DDTHH:mm' in Riyadh (UTC+3) for a datetime-local input
  function riyadhLocal(v) {
    var s = western(v).trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return s.replace(' ', 'T').slice(0, 16);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';      // a date without a time: never invent one (MRS_DATETIME_REQUIRED)
    var d = new Date(s);
    return isNaN(d.getTime()) ? '' : new Date(d.getTime() + 3 * 3600000).toISOString().slice(0, 16);
  }
  // 'container_not_read | depot_missing | free text' → [{token} | {text}]
  function notesOf(s) {
    return String(s || '').split(' | ').map(function (x) { return x.trim(); }).filter(Boolean)
      .map(function (x) { return MATCH_NOTES.indexOf(x) !== -1 ? { token: x } : { text: x }; });
  }
  function confPct(c) { return c == null || c === '' || !isFinite(Number(c)) ? null : Math.round(Number(c) * 100); }
  function confTone(c) { var p = confPct(c); return p == null ? 'muted' : p >= 85 ? 'success' : p >= 60 ? 'warning' : 'danger'; }
  function openProof(p) { return !!p && (p.status === 'pending_review' || p.status === 'unreadable'); }
  // the staff confirmation: container + delivery date AND time + depot (verify_empty_return_proof) → options or {error}
  function verifyPayload(v) {
    v = v || {};
    if (!v.containerId) return { error: 'v_e_container' };
    var st = dateTimeState(v.deliveredAt);
    if (st === 'empty' || st === 'date_only') return { error: 'v_e_time' };
    if (st !== 'ok') return { error: 'v_e_time_format' };
    if (!String(v.depot || '').trim()) return { error: 'v_e_depot' };
    return { containerId: v.containerId, deliveredAt: western(v.deliveredAt).trim(), depot: String(v.depot).trim().slice(0, 160) };
  }
  // the manual proof → createEmptyReturnProof options (without documentId) or {error}
  function manualPayload(v) {
    v = v || {};
    var o = { source: 'manual' };
    var st = dateTimeState(v.deliveredAt);
    if (st === 'date_only') return { error: 'v_e_time' };
    if (st === 'invalid') return { error: 'v_e_time_format' };
    if (st === 'ok') o.deliveredAt = western(v.deliveredAt).trim();
    if (v.containerId) o.containerId = v.containerId;
    if (String(v.depot || '').trim()) o.depot = String(v.depot).trim().slice(0, 160);
    if (String(v.notes || '').trim()) o.matchNotes = String(v.notes).trim().slice(0, 1500);
    if (v.unreadable) o.unreadable = true;
    else if (!o.containerId && !o.deliveredAt && !o.depot) return { error: 'm_e_empty' };
    return o;
  }
  // the saved EIR reading (document_extractions, ⊆ supa.js EXT_INSERT)
  function extractionRow(o) {
    var res = o.res || {}, file = o.file || {};
    var row = { doc_type: 'empty_return_receipt', source_name: String(file.name || 'eir').slice(0, 255), source_sha256: o.sha256 || res.source_sha256 || '',
      source_mime: o.mime || null, source_size: file.size != null ? file.size : null, source_pages: null, engine: res.engine || 'claude-opus-5-5', languages: 'auto',
      mean_confidence: res.mean_confidence == null ? null : Math.min(100, Math.max(0, Number(res.mean_confidence))), raw_text: String(res.raw_text || '').slice(0, 200000),
      extracted_fields: res.extracted_fields && typeof res.extracted_fields === 'object' ? res.extracted_fields : {}, qr_payload: null, line_items: [],
      ai_usage_id: res.usage_id };
    if (res.ai_detail && typeof res.ai_detail === 'object') row.ai_detail = res.ai_detail;
    if (o.orgId) row.org_id = o.orgId;
    if (o.transactionId) row.transaction_id = o.transactionId;
    if (o.documentId) row.document_id = o.documentId;
    return row;
  }
  function eirReject(e) {
    if (!e || e.code !== 'MRS_AI_WRONG_DOCUMENT') return null;
    var r = e.field || e.detail || '';
    return EIR_REJECT.indexOf(r) !== -1 ? r : 'not_empty_return_receipt';
  }

  /* ---------- last free day (20261224000100): pure helpers ---------- */
  var DISCHARGE_SOURCES = ['agent_notice', 'port_system', 'eir', 'other'];
  var CONFIRM_KINDS = ['written', 'verbal', 'portal'];
  var EXT_TYPES = ['free', 'paid'];
  // the discharge form (Riyadh local 'YYYY-MM-DDTHH:mm') → setContainerDischarge payload or {error}; empty = clear
  function dischargePayload(v) {
    v = v || {};
    var st = dateTimeState(v.at);
    if (st === 'empty') return { discharged_at: null };
    if (st === 'date_only') return { error: 'lt_e_time' };
    if (st !== 'ok') return { error: 'lt_e_time_format' };
    var o = { discharged_at: western(v.at).trim() + ':00+03:00' };
    if (v.source) o.discharge_source = String(v.source);
    if (v.documentId) o.document_id = v.documentId;
    return o;
  }
  // the agent form → setContainerAgentLfd payload or {error}; an empty date clears the agent's date
  function agentLfdPayload(v) {
    v = v || {};
    var d = ymd(v.date);
    if (!String(v.date || '').trim()) return { agent_lfd: null };
    if (!d) return { error: 'lt_e_date' };
    if (!v.kind) return { error: 'lt_e_kind' };
    var o = { agent_lfd: d, confirm_kind: String(v.kind) };
    var note = String(v.note || '').trim();
    if (note) o.note = note.slice(0, 500);
    if (v.documentId) o.document_id = v.documentId;
    return o;
  }
  // the colour of a container's plan date: success (agreed / no agent date yet and a rule), warning (conflict or not written),
  // muted (unknown)
  function lfdTone(ft) {
    if (!ft || !ft.plan_lfd) return 'muted';
    return ft.lfd_conflict ? 'warning' : 'success';
  }

  /* ---------- «تعذّر الرد» (20261225000100): pure helpers ---------- */
  // fallback code lists (the truth is status_labels: api.codes(domain) when loaded)
  var CR_REASONS = ['yard_full', 'yard_refused', 'no_appointment', 'system_down', 'other'];
  var RC_REASONS = ['agent_instruction', 'yard_full', 'client_request', 'other'];
  var MSG_CODES = ['agent_opening', 'agent_cannot_return', 'agent_billing', 'client_carrier_pre_delivery', 'shift_handover'];
  function riyIso(v) { return western(v).trim() + ':00+03:00'; }
  // the open period of a container (list_cannot_return row) or null
  function openPeriodOf(c) { return ((c && c.periods) || []).filter(function (k) { return k && k.open; })[0] || null; }
  // the «تعذّر الرد» form → openCannotReturn payload or {error}
  function crOpenPayload(v) {
    v = v || {};
    if (!String(v.reason || '').trim()) return { error: 'cr_e_reason' };
    var st = dateTimeState(v.startedAt);
    if (st === 'empty' || st === 'date_only') return { error: 'cr_e_start' };
    if (st !== 'ok') return { error: 'lt_e_time_format' };
    var docs = (v.docIds || []).filter(Boolean);
    if (!docs.length) return { error: 'cr_e_docs' };
    var o = { reason: String(v.reason), started_at: riyIso(v.startedAt), start_document_ids: docs.slice(0, 20) };
    var rs = dateTimeState(v.readyAt);
    if (rs === 'date_only') return { error: 'cr_e_ready' };
    if (rs === 'invalid') return { error: 'lt_e_time_format' };
    if (rs === 'ok') {
      if (western(v.readyAt).trim() > western(v.startedAt).trim()) return { error: 'cr_e_ready_after' };
      o.ready_at = riyIso(v.readyAt);
      if (v.readyDocId) o.ready_document_id = v.readyDocId;
    }
    var note = String(v.note || '').trim(), circ = String(v.circular || '').trim();
    if (note) o.note = note.slice(0, 1000);
    if (circ) o.circular_ref = circ.slice(0, 120);
    return o;
  }
  // the «انتهى التعذّر» form → closeCannotReturn payload or {error}; period = the open period (started_at ISO)
  function crClosePayload(v, period) {
    v = v || {};
    var st = dateTimeState(v.endedAt);
    if (st === 'empty' || st === 'date_only') return { error: 'cr_e_end' };
    if (st !== 'ok') return { error: 'lt_e_time_format' };
    var iso = riyIso(v.endedAt);
    if (period && period.started_at && Date.parse(iso) < Date.parse(period.started_at)) return { error: 'cr_e_end_before' };
    var o = { ended_at: iso };
    var docs = (v.docIds || []).filter(Boolean);
    if (docs.length) o.end_document_ids = docs.slice(0, 20);
    var note = String(v.note || '').trim();
    if (note) o.end_note = note.slice(0, 1000);
    return o;
  }
  // the «تغيير مكان الرد» form → changeContainerReturnYard payload or {error}
  function rcPayload(v) {
    v = v || {};
    var yard = String(v.yardId || '').trim(), loc = String(v.location || '').trim();
    if (!yard && !loc) return { error: 'rc_e_place' };
    if (!String(v.reason || '').trim()) return { error: 'rc_e_reason' };
    var o = { reason: String(v.reason) };
    if (yard) o.return_yard_party_id = yard;
    if (loc) o.return_location = loc.slice(0, 120);
    if (v.docId) o.return_instruction_document_id = v.docId;
    var note = String(v.note || '').trim(), trip = String(v.tripRef || '').trim();
    if (note) o.note = note.slice(0, 1000);
    if (trip) o.extra_trip_ref = trip.slice(0, 80);
    return o;
  }

  /* ---------- custody of empties (owner ج8 phase 4, 20261226000100): pure helpers ---------- */
  // fallback code lists (the truth is status_labels: api.codes(domain) when loaded)
  var TY_REASONS = ['return_yard_full', 'no_return_appointment', 'no_driver', 'awaiting_instruction', 'other'];
  var ROUTE_STATES = ['with_client', 'temp_yard', 'on_way_to_return', 'returned'];
  function optRiy(v) { var st = dateTimeState(v); return st === 'empty' ? { none: true } : st === 'ok' ? { iso: riyIso(v) } : { error: st === 'date_only' ? 'cu_e_time' : 'lt_e_time_format' }; }
  // «المسؤول والبديل» → setContainerOwners payload or {error}
  function ownersPayload(v) {
    v = v || {};
    if (!v.owner) return { error: 'cu_e_owner' };
    if (!v.backup) return { error: 'cu_e_backup' };
    if (v.owner === v.backup) return { error: 'cu_e_same' };
    return { owner_user_id: v.owner, backup_user_id: v.backup };
  }
  // «ملك الشاحن (SOC)» → setContainerSoc payload or {error}; the note is required both ways
  function socPayload(v) {
    v = v || {};
    var note = String(v.note || '').trim();
    if (!note) return { error: 'cu_e_soc_note' };
    return { shipper_owned: !!v.on, note: note.slice(0, 500) };
  }
  // «موعد استلام الفارغ» → setEmptyPickup payload or {error}; an empty time clears the plan
  function pickupPayload(v) {
    v = v || {};
    var t = optRiy(v.at);
    if (t.error) return { error: t.error };
    var o = { empty_pickup_at: t.none ? null : t.iso };
    var note = String(v.note || '').trim();
    if (note && !t.none) o.note = note.slice(0, 500);
    return o;
  }
  // «إدخال ساحة مؤقتة» → tempYardIn payload or {error}
  function tyInPayload(v) {
    v = v || {};
    if (!v.yardId) return { error: 'ty_e_yard' };
    var t = optRiy(v.inAt);
    if (t.none) return { error: 'ty_e_in' };
    if (t.error) return { error: t.error };
    if (!String(v.reason || '').trim()) return { error: 'ty_e_reason' };
    var rc = String(v.receiver || '').trim();
    if (rc.length < 2) return { error: 'ty_e_receiver' };
    var o = { yard_party_id: v.yardId, in_at: t.iso, reason: String(v.reason), receiver_name: rc.slice(0, 120) };
    var pos = String(v.position || '').trim(), note = String(v.note || '').trim();
    if (pos) o.position = pos.slice(0, 60);
    if (v.receiptId) o.receipt_document_id = v.receiptId;
    var ph = (v.photoIds || []).filter(Boolean);
    if (ph.length) o.photo_document_ids = ph.slice(0, 20);
    if (note) o.note = note.slice(0, 1000);
    return o;
  }
  // «خطة السحب» (before the driver leaves the yard) → setCustodyPlan payload or {error}
  function tyPlanPayload(v) {
    v = v || {};
    if (!v.owner) return { error: 'cu_e_owner' };
    if (!v.backup) return { error: 'cu_e_backup' };
    if (v.owner === v.backup) return { error: 'cu_e_same' };
    var t = optRiy(v.at);
    if (t.none) return { error: 'ty_e_plan_at' };
    if (t.error) return { error: t.error };
    var loc = String(v.finalLocation || '').trim();
    if (!v.finalYardId && !loc) return { error: 'ty_e_final' };
    var o = { pickup_owner_user_id: v.owner, pickup_backup_user_id: v.backup, planned_pickup_at: t.iso };
    if (v.finalYardId) o.final_yard_party_id = v.finalYardId;
    if (loc) o.final_location = loc.slice(0, 120);
    return o;
  }
  // «خروج من الساحة» → tempYardOut payload or {error}; never before the time in
  function tyOutPayload(v, stay) {
    v = v || {};
    var t = optRiy(v.outAt);
    if (t.none) return { error: 'ty_e_out' };
    if (t.error) return { error: t.error };
    if (stay && stay.in_at && Date.parse(t.iso) < Date.parse(stay.in_at)) return { error: 'ty_e_out_before' };
    var o = { out_at: t.iso }, note = String(v.note || '').trim();
    if (note) o.note = note.slice(0, 1000);
    return o;
  }
  // «سجّل الإجراء التالي» → recordNextAction payload or {error}: what, who, by when (not in the past)
  function naPayload(v, nowMs) {
    v = v || {};
    var ids = (v.ids || []).filter(Boolean);
    if (!ids.length) return { error: 'na_e_ctrs' };
    var what = String(v.what || '').trim();
    if (!what) return { error: 'na_e_what' };
    if (!v.owner) return { error: 'na_e_owner' };
    var t = optRiy(v.due);
    if (t.none) return { error: 'na_e_due' };
    if (t.error) return { error: t.error };
    if (Date.parse(t.iso) < (nowMs != null ? nowMs : Date.now()) - 60000) return { error: 'na_e_due_past' };
    var o = { container_ids: ids.slice(0, 200), next_action: what.slice(0, 300), owner_user_id: v.owner, due_at: t.iso };
    var note = String(v.note || '').trim();
    if (note) o.note = note.slice(0, 1000);
    return o;
  }

  /* ---------- extension request (20261128000100): pure helpers ---------- */
  var RX_STATUSES = ['draft', 'sent', 'approved', 'partially_approved', 'rejected', 'cancelled'];
  var RX_ACTIVE = ['draft', 'sent'];
  var RX_OUTCOMES = ['approved', 'partially_approved', 'rejected'];
  var MAILTO_MAX = 1800;   // encoded characters: longer mailto: links are cut by some mail programs → open with the subject, copy the body
  function rxActive(r) { return !!r && RX_ACTIVE.indexOf(r.status) !== -1; }
  function isEmail(v) { var s = String(v == null ? '' : v).trim(); return s.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s); }
  function crlf(s) { return String(s == null ? '' : s).replace(/\r\n|\r|\n/g, '\r\n'); }
  // → { href, full } — the address keeps a literal @ (some mail programs do not decode %40 in the address); full false: the body did not fit (the link carries the subject only; the page copies the body)
  function mailtoHref(to, subject, body, max) {
    var lim = max || MAILTO_MAX;
    var base = 'mailto:' + encodeURIComponent(String(to || '').trim()).replace(/%40/g, '@') + '?subject=' + encodeURIComponent(String(subject || '').replace(/[\r\n]+/g, ' '));
    var full = base + '&body=' + encodeURIComponent(crlf(body));
    return full.length <= lim ? { href: full, full: true } : { href: base, full: false };
  }
  function ymd(v) { var s = western(v).trim(); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; }
  // the new-request form → prepareReturnExtension options or {error}
  function rxPreparePayload(v) {
    v = v || {};
    var o = {};
    var ids = (v.containerIds || []).filter(Boolean);
    if (!ids.length) return { error: 'rx_e_containers' };
    if (!v.allDefault) o.containerIds = ids;
    var d = western(v.days).trim(), u = western(v.until).trim();
    if (u) { if (!ymd(u)) return { error: 'rx_e_until' }; o.requestedUntil = u; }
    else if (d) { if (!/^\d{1,2}$/.test(d) || +d < 1 || +d > 60) return { error: 'rx_e_days' }; o.requestedDays = +d; }
    var to = String(v.to || '').trim();
    if (to) { if (!isEmail(to)) return { error: 'rx_e_email' }; o.toAddress = to.toLowerCase(); }
    if (v.agentPartyId) o.agentPartyId = v.agentPartyId;
    return o;
  }
  // the answer form → decideReturnExtension options or {error}
  function rxDecidePayload(v, req) {
    v = v || {}; req = req || {};
    if (RX_OUTCOMES.indexOf(v.outcome) === -1) return { error: 'rx_e_outcome' };
    var note = String(v.note || '').trim();
    var o = { outcome: v.outcome };
    if (v.outcome === 'rejected') { if (!note) return { error: 'rx_e_note' }; }
    else {
      var u = ymd(v.until);
      if (!u) return { error: 'rx_e_new_date' };
      if (req.current_deadline && u <= String(req.current_deadline).slice(0, 10)) return { error: 'rx_e_new_date_after' };
      o.decidedUntil = u;
    }
    if (req.status === 'draft' && !note) return { error: 'rx_e_note_phone' };
    if (note) o.note = note.slice(0, 1000);
    return o;
  }

  function call(api, name) {
    var A = api && (api.MarsaApi || api), f = A && A[name];
    var args = Array.prototype.slice.call(arguments, 2);
    if (typeof f !== 'function') return Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE', message: name } });
    return Promise.resolve().then(function () { return f.apply(A, args); })
      .then(function (r) { return r || { data: null, error: null }; }, function (e) { return { data: null, error: { message: String(e && e.message || e) } }; });
  }
  function errText(api, e) { return api && typeof api.errText === 'function' ? api.errText(e) : ((e && e.message) || String(e)); }
  function label(api, domain, code) {
    if (code == null || code === '') return T('none');
    if (api && typeof api.label === 'function') { try { var s = api.label(domain, code); if (s && s !== code) return s; } catch (e) { /* below */ } }
    var k = 'rs_' + code, x = T(k);
    return x === k ? String(code) : x;
  }
  function fileB64(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { var s = String(fr.result || ''); var i = s.indexOf(','); resolve(i >= 0 ? s.slice(i + 1) : ''); };
      fr.onerror = function () { reject(new Error('read')); };
      fr.readAsDataURL(file);
    });
  }

  function renderReturn(root, tx, api) {
    var el = api.el, A = api.MarsaApi || api;
    var canWrite = !api.cancelled && !tx.cancelled_at && api.can('transportWriter', tx.branch_id);
    var head = el('header', { class: 'app-card-head adm-card-head' }, [el('h3', { class: 'app-card-title', text: T('er_title') })]);
    var body = el('div', { class: 'app-card-body adm-card-body' }, el('p', { class: 'text-sm text-muted', text: T('loading') }));
    root.appendChild(el('section', { class: 'app-card adm-card ops-tx-card appt-er', id: 'tx-empty-return' }, [head, body]));
    var U = { proofs: [], readiness: null, containers: [], docs: {}, ai: false, open: {}, busy: false, msg: null, key: {}, error: null,
      fileInp: null, mv: { ctr: '', at: '', depot: '', notes: '', unr: false },
      rx: { available: false, items: [], open: null, form: null, agents: null, needAgent: false, act: {}, edit: {}, busy: false, focus: false },
      lt: { data: null, open: {}, err: {} },
      cr: { data: null, open: {}, err: {}, yards: null, msg: { code: '', ids: null, draft: null, err: null, answer: false } },
      co: { data: null, open: {}, err: {} } };
    function uuid() { return typeof api.newIdemKey === 'function' ? api.newIdemKey() : null; }
    function sha(file) { return A && A.util && A.util.sha256Hex ? Promise.resolve(A.util.sha256Hex(file)).catch(function () { return ''; }) : Promise.resolve(''); }
    function ltr(v) { return el('bdi', { dir: 'ltr', class: 'num', text: String(v == null ? '' : v) }); }
    function grp(text, inp, hint) {
      var id = inp.getAttribute('id') || ('appt-er-' + Math.random().toString(36).slice(2));
      inp.setAttribute('id', id);
      var g = el('div', { class: 'form-group appt-field' }, [el('label', { class: 'form-label', for: id, text: text }), inp]);
      if (hint) g.appendChild(el('span', { class: 'form-hint', text: hint }));
      return g;
    }
    function input(type, id, attrs) { var n = el('input', Object.assign({ class: 'form-control', id: id }, attrs || {})); n.type = type; return n; }
    function ctrSelect(id, cur) {
      var s = el('select', { class: 'form-control', id: id });
      var o0 = el('option', { text: T('choose') }); o0.value = ''; s.appendChild(o0);
      U.containers.forEach(function (c) { var o = el('option', { text: c.container_no }); o.value = c.id; o.selected = c.id === cur; s.appendChild(o); });
      if (!cur) o0.selected = true;
      return s;
    }
    function fmt(v) { return v ? (api.fmtDate ? api.fmtDate(v, true) : String(v)) : T('none'); }
    // operational times (delivery / return) are entered in Riyadh time, so they are shown in Riyadh time too, whatever the device zone
    function fmtRiy(v) { var x = riyadhLocal(v); return x ? x.replace('T', ' ') + ' ' + T('er_riyadh') : fmt(v); }
    function message(type, text) { U.msg = { type: type, text: text }; }

    function load() {
      return Promise.all([call(api, 'listEmptyReturnProofs', tx.id), call(api, 'listContainers', tx.id),
        canWrite && A && typeof A.aiAccess === 'function' ? call(api, 'aiAccess', api.orgId || undefined) : Promise.resolve({ data: null }),
        call(api, 'listDocuments', { transactionId: tx.id }), call(api, 'listReturnExtensions', { transactionId: tx.id }),
        call(api, 'txFreeTime', tx.id), call(api, 'listCannotReturn', tx.id), call(api, 'listContainerOps', tx.id)]).then(function (rs) {
        U.error = rs[0].error || null;
        var d = rs[0].data || {};
        U.proofs = Array.isArray(d.proofs) ? d.proofs : [];
        U.readiness = d.readiness || null;
        U.containers = !rs[1].error && Array.isArray(rs[1].data) ? rs[1].data : [];
        U.ai = !!(rs[2] && rs[2].data && rs[2].data.can_use === true);
        U.docs = {};
        (!rs[3].error && Array.isArray(rs[3].data) ? rs[3].data : []).forEach(function (x) { if (x && !x.voided_at) U.docs[x.id] = x; });
        // the extension block shows only when the server has 20261128000100 (MRS_UNAVAILABLE / a missing RPC: hidden)
        U.rx.available = !rs[4].error;
        U.rx.items = !rs[4].error && rs[4].data && Array.isArray(rs[4].data.items) ? rs[4].data.items : [];
        // the last free day block shows only when the server has 20261224000100 (an error / a missing RPC: hidden)
        U.lt.data = !rs[5].error && rs[5].data && Array.isArray(rs[5].data.containers) ? rs[5].data : null;
        // «تعذّر الرد» shows only when the server has 20261225000100 (an error / a missing RPC: hidden)
        U.cr.data = !rs[6].error && rs[6].data && Array.isArray(rs[6].data.containers) ? rs[6].data : null;
        // the custody block shows only when the server has 20261226000100 (an error / a missing RPC: hidden)
        U.co.data = !rs[7].error && rs[7].data && Array.isArray(rs[7].data.containers) ? rs[7].data : null;
        var pf = OPS.pendingFocus;
        if (pf && pf.tx === tx.id && pf.section === 'empty_return') {
          OPS.pendingFocus = null;
          if (U.rx.available && canWrite && !U.rx.items.some(rxActive)) U.rx.open = 'new';
          U.rx.focus = true;
        }
        paint();
        if (U.rx.focus) {
          U.rx.focus = false;
          var node = body.querySelector ? body.querySelector('#tx-rx') : null;
          if (node && typeof node.scrollIntoView === 'function') { try { node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (x) { /* old browsers */ } }
        }
      });
    }
    function after(text) {
      if (api.toast) api.toast(text, 'success');
      if (typeof api.refresh === 'function') api.refresh();
      else load();
    }
    function paint() {
      body.textContent = '';
      if (U.error) { body.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, el('span', { text: errText(api, U.error) }))); return; }
      body.appendChild(el('p', { class: 'form-hint appt-er-rule', text: T('er_rule') }));
      if (U.msg) body.appendChild(el('div', { class: 'alert alert-' + U.msg.type + ' appt-alert', role: U.msg.type === 'danger' ? 'alert' : 'status' }, el('span', { text: U.msg.text })));
      body.appendChild(containersBox());
      if (U.lt.data) body.appendChild(ltBox());
      if (U.cr.data) body.appendChild(crBox());
      if (U.co.data) body.appendChild(coBox());
      if (U.rx.available) body.appendChild(rxBox());
      if (canWrite) body.appendChild(uploadBox());
      body.appendChild(proofsBox());
    }

    /* the containers + deadline-only save */
    function containersBox() {
      var box = el('div', { class: 'appt-er-ctrs' }, el('h4', { class: 'docb-tx-h', text: T('er_ctr_title') + ' (' + U.containers.length + ')' }));
      if (!U.containers.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('er_ctr_none') })); return box; }
      var rows = U.containers.map(function (c) {
        var st = c.return_status || 'pending', closed = CLOSED_RETURN.indexOf(st) !== -1;
        var pending = U.proofs.filter(function (p) { return p.container_id === c.id && openProof(p); }).length;
        var dl = null;
        if (canWrite && !closed) {
          var d = input('date', 'appt-er-dl-' + c.id, { 'aria-label': T('er_deadline_aria', { no: c.container_no }) });
          d.value = c.return_deadline ? String(c.return_deadline).slice(0, 10) : '';
          var b = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: T('er_deadline_save'), 'data-deadline': c.id });
          b.addEventListener('click', function (e) {
            if (e && e.preventDefault) e.preventDefault();
            b.disabled = true;
            call(api, 'saveEmptyReturnDeadline', c.id, d.value || null).then(function (r) {
              b.disabled = false;
              if (r.error) { message('danger', errText(api, r.error)); paint(); return; }
              c.return_deadline = d.value || null;
              // reload: the extension request section and the alerts depend on the deadline
              after(d.value ? T('er_deadline_saved', { no: c.container_no }) : T('er_deadline_cleared', { no: c.container_no }));
            });
          });
          dl = el('div', { class: 'appt-er-dl' }, [d, b]);
        } else dl = el('span', { text: c.return_deadline ? String(c.return_deadline).slice(0, 10) : T('none') });
        return el('tr', null, [el('td', null, ltr(c.container_no)),
          el('td', null, el('span', { class: 'badge badge-sm badge-' + (st === 'returned_verified' ? 'success' : st === 'waived' ? 'muted' : st === 'disputed' ? 'danger' : 'warning'), text: label(api, 'container_return_status', st) })),
          el('td', { text: c.returned_at ? fmtRiy(c.returned_at) : T('none') }), el('td', null, dl),
          el('td', { class: 'num', text: pending ? String(pending) : T('none') })]);
      });
      box.appendChild(el('div', { class: 'table-wrap adm-table-wrap appt-table-wrap' }, el('table', { class: 'table table-striped adm-table appt-er-table' }, [
        el('thead', null, el('tr', null, ['er_c_container', 'er_c_status', 'er_c_returned', 'er_c_deadline', 'er_c_pending'].map(function (k) { return el('th', { scope: 'col', text: T(k) }); }))),
        el('tbody', null, rows)])));
      return box;
    }

    /* the last free day of each container (20261224000100) */
    function ltBox() {
      var d = U.lt.data, can = !!d.can_write && canWrite;
      var box = el('div', { class: 'appt-er-lt', id: 'tx-lfd' }, el('h4', { class: 'docb-tx-h', text: T('lt_title') }));
      box.appendChild(el('p', { class: 'form-hint', text: T('lt_rule') }));
      if (!d.containers.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('er_ctr_none') })); return box; }
      d.containers.forEach(function (c) { box.appendChild(ltItem(c, d, can)); });
      return box;
    }
    function ltSay(k, vars) { return el('span', { text: T(k, vars) }); }
    function ltItem(c, d, can) {
      var ft = c.free_time || {}, rule = ft.rule || null, closed = CLOSED_RETURN.indexOf(c.return_status || 'pending') !== -1;
      var tone = lfdTone(ft);
      var item = el('div', { class: 'appt-lt-item', 'data-ctr': c.id });
      var plan = ft.plan_lfd ? String(ft.plan_lfd).slice(0, 10) : null;
      item.appendChild(el('div', { class: 'appt-lt-head' }, [ltr(c.container_no),
        el('span', { class: 'badge badge-sm badge-' + tone, text: plan ? T(tone === 'warning' ? 'lt_plan_check' : 'lt_plan_ok', { d: plan }) : T('lt_plan_unknown') }),
        c.agent ? el('span', { class: 'text-sm text-muted', text: T('lt_agent', { a: api.isEn && api.isEn() && c.agent.name_en ? c.agent.name_en : (c.agent.name_ar || c.agent.name_en || '') }) })
          : el('span', { class: 'text-sm appt-warn', text: T('lt_no_agent') })]));
      var lines = el('ul', { class: 'appt-lt-lines' });
      lines.appendChild(el('li', null, [ltSay('lt_discharge'), ' ', ft.discharged_at ? ltr(fmtRiy(ft.discharged_at)) : ltSay('lt_unknown'),
        ft.discharge_source ? el('span', { class: 'text-muted', text: ' — ' + label(api, 'discharge_source', ft.discharge_source) }) : null]));
      if (rule) {
        lines.appendChild(el('li', null, [ltSay('lt_computed'), ' ', ft.computed_lfd ? ltr(String(ft.computed_lfd).slice(0, 10)) : ltSay('lt_unknown'),
          el('span', { class: 'text-muted', text: ' — ' + T('lt_rule_src', { n: rule.free_days, s: rule.source_text || '', d: rule.seen_on || '' }) + ' · ' +
            T(rule.counts_discharge_day ? 'lt_counts_yes' : 'lt_counts_no') })]));
      } else lines.appendChild(el('li', { class: 'appt-warn' }, ltSay(c.rule_now ? 'lt_rule_not_applied' : 'lt_no_rule')));
      if (c.rule_changed) lines.appendChild(el('li', { class: 'appt-warn' }, ltSay('lt_rule_changed')));
      lines.appendChild(el('li', null, [ltSay('lt_agent_date'), ' ', ft.agent_lfd ? ltr(String(ft.agent_lfd).slice(0, 10)) : ltSay('lt_agent_none'),
        ft.agent_confirm_kind ? el('span', { class: ft.agent_confirm_kind === 'written' ? 'text-muted' : 'appt-warn', text: ' — ' + label(api, 'agent_confirm_kind', ft.agent_confirm_kind) }) : null,
        ft.agent_note ? el('span', { class: 'text-muted', text: ' — ' + ft.agent_note }) : null]));
      if (ft.lfd_conflict) lines.appendChild(el('li', { class: 'appt-warn' }, ltSay('lt_conflict_hint')));
      var ex = (c.extensions || []).filter(function (e) { return e && e.to; });
      if (ft.original_lfd || ex.length) {
        lines.appendChild(el('li', null, [ltSay('lt_original'), ' ', ft.original_lfd ? ltr(String(ft.original_lfd).slice(0, 10)) : ltSay('lt_unknown')]));
        ex.forEach(function (e) { lines.appendChild(extLine(e, d, can)); });
      }
      lines.appendChild(el('li', null, [ltSay('lt_deadline'), ' ', c.return_deadline ? ltr(String(c.return_deadline).slice(0, 10)) : ltSay('lt_unknown')]));
      item.appendChild(lines);
      if (U.lt.err[c.id]) item.appendChild(el('p', { class: 'appt-error', role: 'alert', text: U.lt.err[c.id] }));
      if (can && !closed) {
        var acts = el('div', { class: 'appt-actions' });
        var tog = function (k, txt) {
          var b = el('button', { class: 'btn btn-sm btn-secondary', type: 'button', text: T(txt), 'data-lt': k });
          b.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.lt.open[c.id] = U.lt.open[c.id] === k ? null : k; U.lt.err[c.id] = null; paint(); });
          acts.appendChild(b);
        };
        tog('discharge', 'lt_set_discharge');
        tog('agent', 'lt_set_agent');
        if (c.rule_changed || (!rule && c.rule_now)) tog('recompute', 'lt_recompute');
        if (d.can_correct && ft.original_lfd) tog('original', 'lt_correct_original');
        // the plan date as the return deadline: only on a staff press, through the existing deadline save
        if (plan && plan !== (c.return_deadline ? String(c.return_deadline).slice(0, 10) : null)) {
          var ab = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_adopt', { d: plan }), 'data-lt': 'adopt' });
          ab.addEventListener('click', function (e) {
            if (e && e.preventDefault) e.preventDefault();
            ab.disabled = true;
            call(api, 'saveEmptyReturnDeadline', c.id, plan).then(function (r) {
              ab.disabled = false;
              if (r.error) { U.lt.err[c.id] = errText(api, r.error); paint(); return; }
              after(T('er_deadline_saved', { no: c.container_no }));
            });
          });
          acts.appendChild(ab);
        }
        item.appendChild(acts);
        var f = U.lt.open[c.id];
        if (f) item.appendChild(ltForm(c, f));
      }
      return item;
    }
    function extLine(e, d, can) {
      var li = el('li', { class: 'appt-lt-ext' }, [ltSay(e.type ? 'lt_ext_' + e.type : 'lt_ext_untyped'), ' ',
        ltr((e.from ? String(e.from).slice(0, 10) : T('none')) + ' → ' + String(e.to).slice(0, 10))]);
      if (e.charge && d.fin) li.appendChild(el('span', { class: 'text-muted' }, [' — ', ltr(String(e.charge.amount) + ' ' + (e.charge.currency || ''))]));
      if (can && e.request_id) {
        var sel = el('select', { class: 'form-control is-sm', 'aria-label': T('lt_ext_type') });
        [['', T('lt_ext_pick')]].concat(EXT_TYPES.map(function (x) { return [x, label(api, 'extension_type', x)]; })).forEach(function (p) {
          var o = el('option', { text: p[1] }); o.value = p[0]; o.selected = (e.type || '') === p[0]; sel.appendChild(o);
        });
        sel.addEventListener('change', function () {
          if (!sel.value) return;
          sel.disabled = true;
          call(api, 'setExtensionTerms', e.request_id, { extension_type: sel.value }).then(function (r) {
            sel.disabled = false;
            if (r.error) { if (api.toast) api.toast(errText(api, r.error), 'error'); return; }
            after(T('lt_saved'));
          });
        });
        li.appendChild(sel);
      }
      if (d.fin_write && e.request_id && e.type === 'paid') {
        var amt = input('text', 'appt-lt-amt-' + e.request_id, { inputmode: 'decimal', dir: 'ltr', maxlength: 12, 'aria-label': T('lt_ext_amount') });
        amt.value = e.charge ? String(e.charge.amount) : '';
        var sb = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: T('lt_ext_amount_save') });
        sb.addEventListener('click', function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          var v = western(amt.value).trim();
          if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) { if (api.toast) api.toast(T('lt_e_amount'), 'error'); return; }
          sb.disabled = true;
          call(api, 'setExtensionCharge', e.request_id, { amount: +v }).then(function (r) {
            sb.disabled = false;
            if (r.error) { if (api.toast) api.toast(errText(api, r.error), 'error'); return; }
            after(T('lt_saved'));
          });
        });
        li.appendChild(el('span', { class: 'appt-lt-amt' }, [amt, sb]));
      }
      return li;
    }
    function ltForm(c, kind) {
      var ft = c.free_time || {}, box = el('div', { class: 'appt-form appt-lt-form', 'data-form': kind });
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_save') });
      function done(r, okText) {
        go.disabled = false;
        if (r.error) { U.lt.err[c.id] = errText(api, r.error); paint(); return; }
        U.lt.open[c.id] = null; U.lt.err[c.id] = null;
        after(okText);
      }
      function bad(k) { U.lt.err[c.id] = T(k); paint(); }
      if (kind === 'discharge') {
        var at = input('datetime-local', 'appt-lt-at-' + c.id); at.value = riyadhLocal(ft.discharged_at);
        var src = el('select', { class: 'form-control', id: 'appt-lt-src-' + c.id });
        [['', T('choose')]].concat(DISCHARGE_SOURCES.map(function (x) { return [x, label(api, 'discharge_source', x)]; })).forEach(function (p) {
          var o = el('option', { text: p[1] }); o.value = p[0]; o.selected = (ft.discharge_source || '') === p[0]; src.appendChild(o);
        });
        box.appendChild(grp(T('lt_f_at'), at, T('lt_f_at_hint')));
        box.appendChild(grp(T('lt_f_source'), src));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = dischargePayload({ at: at.value, source: src.value });
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'setContainerDischarge', c.id, p).then(function (r) { done(r, T('lt_saved')); });
        });
      } else if (kind === 'agent') {
        var dt = input('date', 'appt-lt-ad-' + c.id); dt.value = ft.agent_lfd ? String(ft.agent_lfd).slice(0, 10) : '';
        var kd = el('select', { class: 'form-control', id: 'appt-lt-kind-' + c.id });
        [['', T('choose')]].concat(CONFIRM_KINDS.map(function (x) { return [x, label(api, 'agent_confirm_kind', x)]; })).forEach(function (p) {
          var o = el('option', { text: p[1] }); o.value = p[0]; o.selected = (ft.agent_confirm_kind || '') === p[0]; kd.appendChild(o);
        });
        var nt = el('textarea', { class: 'form-control', id: 'appt-lt-note-' + c.id, rows: 2, maxlength: 500 }); nt.value = ft.agent_note || '';
        box.appendChild(grp(T('lt_f_agent_date'), dt, T('lt_f_agent_hint')));
        box.appendChild(grp(T('lt_f_kind'), kd));
        box.appendChild(grp(T('lt_f_note'), nt));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = agentLfdPayload({ date: dt.value, kind: kd.value, note: nt.value });
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'setContainerAgentLfd', c.id, p).then(function (r) { done(r, T('lt_saved')); });
        });
      } else {
        var od = kind === 'original' ? input('date', 'appt-lt-od-' + c.id) : null;
        if (od) { od.value = ft.original_lfd ? String(ft.original_lfd).slice(0, 10) : ''; box.appendChild(grp(T('lt_f_original'), od)); }
        var rs = el('textarea', { class: 'form-control', id: 'appt-lt-reason-' + c.id, rows: 2, maxlength: 500 });
        box.appendChild(grp(T('lt_f_reason'), rs, kind === 'recompute' ? T('lt_recompute_hint') : null));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var reason = String(rs.value || '').trim();
          if (!reason) return bad('lt_e_reason');
          if (od && !ymd(od.value)) return bad('lt_e_date');
          go.disabled = true;
          (kind === 'original' ? call(api, 'correctContainerLfdOriginal', c.id, ymd(od.value), reason) : call(api, 'recomputeContainerLfd', c.id, reason))
            .then(function (r) { done(r, T('lt_saved')); });
        });
      }
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }

    /* «تعذّر الرد», the change of the return place, the ready-made messages (20261225000100) */
    function codesOf(domain, fb) { var c = api && typeof api.codes === 'function' ? api.codes(domain) : null; return c && c.length ? c : fb; }
    function lab(domain, code) {
      if (code == null || code === '') return T('none');
      if (api && typeof api.label === 'function') { try { var x = api.label(domain, code); if (x && x !== code && x !== domain + '.' + code) return x; } catch (e) { /* below */ } }
      var k = 'cl_' + domain + '_' + code, y = T(k);
      return y === k ? String(code) : y;
    }
    function pick(id, list, domain, cur, first) {
      var sel = el('select', { class: 'form-control', id: id });
      [['', first || T('choose')]].concat(list.map(function (x) { return [x, lab(domain, x)]; })).forEach(function (p) {
        var o = el('option', { text: p[1] }); o.value = p[0]; o.selected = (cur || '') === p[0]; sel.appendChild(o);
      });
      return sel;
    }
    function docName(id) { var d = U.docs[id]; return d ? (d.original_name || d.kind || id) : id; }
    // checkboxes of the transaction's documents → { node, values() }
    function docChecks(prefix) {
      var ids = Object.keys(U.docs), box = el('div', { class: 'appt-cr-docs' }), boxes = [];
      if (!ids.length) box.appendChild(el('p', { class: 'text-sm appt-warn', text: T('cr_no_docs') }));
      ids.forEach(function (id) {
        var cb = el('input', { type: 'checkbox', id: prefix + id }); cb.value = id; boxes.push(cb);
        box.appendChild(el('label', { class: 'check', for: prefix + id }, [cb, el('span', { text: docName(id) })]));
      });
      return { node: box, values: function () { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); } };
    }
    function docPick(id, cur) {
      var sel = el('select', { class: 'form-control', id: id });
      var o0 = el('option', { text: T('cr_doc_none') }); o0.value = ''; sel.appendChild(o0);
      Object.keys(U.docs).forEach(function (d) { var o = el('option', { text: docName(d) }); o.value = d; o.selected = d === cur; sel.appendChild(o); });
      return sel;
    }
    /* the responsible person + backup, SOC, the planned pickup, «في طريق الرد», the temporary yard, the next action (20261226000100).
       Nothing here sends anything or moves a stage; the register's alerts close only by a recorded next action. */
    function staffPick(id, cur, first) {
      var sel = el('select', { class: 'form-control', id: id });
      var o0 = el('option', { text: first || T('choose') }); o0.value = ''; sel.appendChild(o0);
      (U.co.data.staff || []).forEach(function (s) { var o = el('option', { text: s.full_name || s.user_id }); o.value = s.user_id; o.selected = s.user_id === cur; sel.appendChild(o); });
      return sel;
    }
    function yardPick(id, cur, first) {
      var yard = el('select', { class: 'form-control', id: id });
      var y0 = el('option', { text: U.cr.yards ? (first || T('rc_f_yard_pick')) : T('loading') }); y0.value = ''; yard.appendChild(y0);
      (U.cr.yards || []).forEach(function (y) { var o = el('option', { text: y.name_ar || y.name_en || y.id }); o.value = y.id; o.selected = y.id === cur; yard.appendChild(o); });
      if (!U.cr.yards) {
        call(api, 'listParties', { kind: 'yard', limit: 500 }).then(function (r) { U.cr.yards = !r.error && Array.isArray(r.data) ? r.data : []; paint(); });
      }
      return yard;
    }
    function coBox() {
      var d = U.co.data, can = !!d.can_write && canWrite;
      var box = el('div', { class: 'appt-er-co', id: 'tx-custody' }, el('h4', { class: 'docb-tx-h', text: T('cu_title') }));
      box.appendChild(el('p', { class: 'form-hint', text: T('cu_rule') }));
      if (!d.containers.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('er_ctr_none') })); return box; }
      d.containers.forEach(function (c) { box.appendChild(coItem(c, can)); });
      if (can) box.appendChild(coNaAll(d));
      return box;
    }
    function coItem(c, can) {
      var o = c.ops || {}, k = c.custody, na = c.next_action, closed = !!c.returned || CLOSED_RETURN.indexOf(c.return_status || 'pending') !== -1;
      var item = el('div', { class: 'appt-co-item', 'data-ctr': c.id });
      var rs = c.route_state || 'with_client';
      item.appendChild(el('div', { class: 'appt-lt-head' }, [ltr(c.container_no),
        el('span', { class: 'badge badge-sm badge-' + (rs === 'returned' ? 'success' : rs === 'temp_yard' ? 'warning' : 'muted'), text: lab('creg_route_state', rs) }),
        o.shipper_owned ? el('span', { class: 'badge badge-sm badge-muted', title: o.soc_note || null, text: T('cu_soc_badge') }) : null]));
      var lines = el('ul', { class: 'appt-lt-lines' });
      lines.appendChild(el('li', { class: o.owner_user_id ? null : 'appt-warn' }, el('span', { text: o.owner_user_id
        ? T('cu_owners_line', { o: o.owner_name || T('none'), b: o.backup_name || T('none') }) : T('cu_no_owner') })));
      if (o.shipper_owned) lines.appendChild(el('li', { class: 'text-muted' }, el('span', { text: T('cu_soc_line', { n: o.soc_note || T('none') }) })));
      if (o.empty_pickup_at) lines.appendChild(el('li', null, [el('span', { text: T('cu_pickup_line') + ' ' }), ltr(fmtRiy(o.empty_pickup_at)),
        o.pickup_driver_name ? el('span', { class: 'text-muted', text: ' — ' + o.pickup_driver_name }) : null]));
      if (k) {
        lines.appendChild(el('li', { class: 'appt-warn' }, [el('span', { text: T('ty_line', { y: k.yard_name || T('none'), r: lab('temp_yard_reason', k.reason), rc: k.receiver_name || T('none') }) + ' ' }),
          ltr(fmtRiy(k.in_at)), k.position ? el('span', { class: 'text-muted' }, [' — ' + T('ty_position') + ' ', ltr(k.position)]) : null]));
        lines.appendChild(el('li', { class: k.plan_complete ? null : 'appt-warn' }, el('span', { text: k.plan_complete
          ? T('ty_plan_line', { o: k.pickup_owner_name || T('none'), b: k.pickup_backup_name || T('none'), at: fmtRiy(k.planned_pickup_at), f: k.final_yard_name || k.final_location || T('none') })
          : T('ty_plan_missing') })));
        if (k.driver_left_at) lines.appendChild(el('li', { class: 'text-muted' }, [el('span', { text: T('ty_left_line') + ' ' }), ltr(fmtRiy(k.driver_left_at))]));
      }
      (c.stays || []).filter(function (x) { return !x.open; }).slice(0, 2).forEach(function (x) {
        lines.appendChild(el('li', { class: 'text-muted' }, [el('span', { text: T('ty_past_line', { y: x.yard_name || T('none') }) + ' ' }), ltr(fmtRiy(x.in_at) + ' → ' + fmtRiy(x.out_at))]));
      });
      if (na) lines.appendChild(el('li', null, [el('span', { text: T('na_line', { w: na.next_action, o: na.owner_name || T('none') }) + ' ' }), ltr(fmtRiy(na.due_at))]));
      item.appendChild(lines);
      if (U.co.err[c.id]) item.appendChild(el('p', { class: 'appt-error', role: 'alert', text: U.co.err[c.id] }));
      if (can && !closed) {
        var acts = el('div', { class: 'appt-actions' });
        var tog = function (kk, txt, cls) {
          var b = el('button', { class: 'btn btn-sm ' + (cls || 'btn-secondary'), type: 'button', text: T(txt), 'data-co': kk });
          b.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.co.open[c.id] = U.co.open[c.id] === kk ? null : kk; U.co.err[c.id] = null; paint(); });
          acts.appendChild(b);
        };
        tog('na', 'na_open', 'btn-primary');
        tog('owners', 'cu_owners_open');
        tog('soc', 'cu_soc_open');
        tog('pickup', 'cu_pickup_open');
        if (k) {
          tog('plan', 'ty_plan_open');
          if (!k.driver_left_at) tog('left', 'ty_left_open');
          else tog('out', 'ty_out_open');
        } else {
          tog('in', 'ty_in_open');
          if (rs !== 'on_way_to_return') tog('route_on', 'cu_route_on'); else tog('route_back', 'cu_route_back');
        }
        item.appendChild(acts);
      }
      var f = can && !closed ? U.co.open[c.id] : null;
      if (f) item.appendChild(coForm(c, f, k));
      return item;
    }
    function coForm(c, kind, k) {
      var o = c.ops || {}, box = el('div', { class: 'appt-form appt-co-form', 'data-form': 'co-' + kind });
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_save') });
      function bad(key) { U.co.err[c.id] = T(key); paint(); }
      function done(r, okText) {
        go.disabled = false;
        if (r.error) { U.co.err[c.id] = errText(api, r.error); paint(); return; }
        U.co.open[c.id] = null; U.co.err[c.id] = null;
        after(okText);
      }
      function run(build, fn, args, okKey) {
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = build();
          if (p && p.error) return bad(p.error);
          go.disabled = true;
          call.apply(null, [api, fn].concat(args(p))).then(function (r) { done(r, T(okKey, { no: c.container_no })); });
        });
      }
      var note = el('textarea', { class: 'form-control', id: 'appt-co-note-' + kind + '-' + c.id, rows: 2, maxlength: 1000 });
      if (kind === 'owners') {
        var ow = staffPick('appt-co-own-' + c.id, o.owner_user_id), bk = staffPick('appt-co-bk-' + c.id, o.backup_user_id);
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('cu_f_owner'), ow), grp(T('cu_f_backup'), bk)]));
        run(function () { return ownersPayload({ owner: ow.value, backup: bk.value }); }, 'setContainerOwners', function (p) { return [c.id, p]; }, 'cu_saved');
      } else if (kind === 'soc') {
        var cb = el('input', { type: 'checkbox', id: 'appt-co-soc-' + c.id }); cb.checked = !o.shipper_owned;
        box.appendChild(el('label', { class: 'check', for: 'appt-co-soc-' + c.id }, [cb, el('span', { text: T('cu_f_soc') })]));
        box.appendChild(grp(T('cu_f_soc_note'), note, T('cu_f_soc_hint')));
        run(function () { return socPayload({ on: cb.checked, note: note.value }); }, 'setContainerSoc', function (p) { return [c.id, p]; }, 'cu_saved');
      } else if (kind === 'pickup') {
        var at = input('datetime-local', 'appt-co-pk-' + c.id, { dir: 'ltr' }); at.value = riyadhLocal(o.empty_pickup_at);
        box.appendChild(grp(T('cu_f_pickup'), at, T('cu_f_pickup_hint')));
        box.appendChild(grp(T('cr_f_note'), note));
        run(function () { return pickupPayload({ at: at.value, note: note.value }); }, 'setEmptyPickup', function (p) { return [c.id, p]; }, 'cu_saved');
      } else if (kind === 'route_on' || kind === 'route_back') {
        box.appendChild(el('p', { class: 'form-hint', text: T(kind === 'route_on' ? 'cu_route_on_hint' : 'cu_route_back_hint') }));
        box.appendChild(grp(T('cr_f_note'), note));
        run(function () { var n = String(note.value || '').trim(); var p = { route_state: kind === 'route_on' ? 'on_way_to_return' : 'with_client' }; if (n) p.note = n.slice(0, 500); return p; },
          'setContainerRoute', function (p) { return [c.id, p]; }, 'cu_saved');
      } else if (kind === 'in') {
        var yard = yardPick('appt-ty-yard-' + c.id, '');
        var inAt = input('datetime-local', 'appt-ty-in-' + c.id, { dir: 'ltr' });
        var rs = pick('appt-ty-reason-' + c.id, codesOf('temp_yard_reason', TY_REASONS), 'temp_yard_reason', '');
        var rc = input('text', 'appt-ty-rc-' + c.id, { maxlength: '120' });
        var pos = input('text', 'appt-ty-pos-' + c.id, { maxlength: '60', dir: 'ltr' });
        var rcp = docPick('appt-ty-rcp-' + c.id, '');
        var photos = docChecks('appt-ty-ph-' + c.id + '-');
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('ty_f_yard'), yard), grp(T('ty_f_in'), inAt, T('lt_f_at_hint'))]));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('ty_f_reason'), rs), grp(T('ty_f_receiver'), rc)]));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('ty_f_position'), pos), grp(T('ty_f_receipt'), rcp)]));
        box.appendChild(el('div', { class: 'form-group appt-field' }, [el('span', { class: 'form-label', text: T('ty_f_photos') }), photos.node]));
        box.appendChild(grp(T('cr_f_note'), note));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = tyInPayload({ yardId: yard.value, inAt: inAt.value, reason: rs.value, receiver: rc.value, position: pos.value, receiptId: rcp.value, photoIds: photos.values(), note: note.value });
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'tempYardIn', c.id, p, uuid()).then(function (r) { done(r, T('ty_in_saved', { no: c.container_no })); });
        });
      } else if (kind === 'plan') {
        var po = staffPick('appt-ty-po-' + c.id, k.pickup_owner_user_id || o.owner_user_id), pb = staffPick('appt-ty-pb-' + c.id, k.pickup_backup_user_id || o.backup_user_id);
        var pat = input('datetime-local', 'appt-ty-pat-' + c.id, { dir: 'ltr' }); pat.value = riyadhLocal(k.planned_pickup_at);
        var fy = yardPick('appt-ty-fy-' + c.id, k.final_yard_party_id || '');
        var fl = input('text', 'appt-ty-fl-' + c.id, { maxlength: '120' }); fl.value = k.final_location || '';
        box.appendChild(el('p', { class: 'form-hint', text: T('ty_plan_hint') }));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('ty_f_owner'), po), grp(T('ty_f_backup'), pb)]));
        box.appendChild(grp(T('ty_f_plan_at'), pat, T('lt_f_at_hint')));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('ty_f_final_yard'), fy), grp(T('ty_f_final_loc'), fl)]));
        run(function () { return tyPlanPayload({ owner: po.value, backup: pb.value, at: pat.value, finalYardId: fy.value, finalLocation: fl.value }); },
          'setCustodyPlan', function (p) { return [k.id, p]; }, 'ty_plan_saved');
      } else if (kind === 'left') {
        if (!k.plan_complete) { box.appendChild(el('p', { class: 'appt-error', role: 'alert', text: T('ty_plan_missing') })); return box; }
        box.appendChild(el('p', { class: 'form-hint', text: T('ty_left_hint') }));
        run(function () { return {}; }, 'confirmDriverLeft', function (p) { return [k.id, p]; }, 'ty_left_saved');
      } else if (kind === 'out') {
        var out = input('datetime-local', 'appt-ty-out-' + c.id, { dir: 'ltr' });
        box.appendChild(el('p', { class: 'form-hint', text: T('ty_out_hint') }));
        box.appendChild(grp(T('ty_f_out'), out, T('lt_f_at_hint')));
        box.appendChild(grp(T('cr_f_note'), note));
        run(function () { return tyOutPayload({ outAt: out.value, note: note.value }, k); }, 'tempYardOut', function (p) { return [k.id, p]; }, 'ty_out_saved');
      } else if (kind === 'na') {
        box.appendChild(naFields([c.id], 'appt-na-' + c.id, go, function (p) {
          go.disabled = true;
          call(api, 'recordNextAction', p, uuid()).then(function (r) { done(r, T('na_saved', { no: c.container_no })); });
        }, bad, o.owner_user_id));
      }
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }
    // what / who / by when (+ a note); the button's click validates and hands the payload to submit
    function naFields(ids, prefix, go, submit, bad, owner) {
      var wrap = el('div', { class: 'appt-na' });
      var what = input('text', prefix + '-what', { maxlength: '300' });
      var who = staffPick(prefix + '-who', owner || '');
      var due = input('datetime-local', prefix + '-due', { dir: 'ltr' });
      var nn = el('textarea', { class: 'form-control', id: prefix + '-note', rows: 2, maxlength: 1000 });
      wrap.appendChild(el('p', { class: 'form-hint', text: T('na_hint') }));
      wrap.appendChild(grp(T('na_f_what'), what));
      wrap.appendChild(el('div', { class: 'appt-grid' }, [grp(T('na_f_who'), who), grp(T('na_f_due'), due, T('lt_f_at_hint'))]));
      wrap.appendChild(grp(T('cr_f_note'), nn));
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var p = naPayload({ ids: typeof ids === 'function' ? ids() : ids, what: what.value, owner: who.value, due: due.value, note: nn.value });
        if (p.error) return bad(p.error);
        submit(p);
      });
      return wrap;
    }
    // one next action for several containers of this transaction
    function coNaAll(d) {
      var open = d.containers.filter(function (c) { return !c.returned && CLOSED_RETURN.indexOf(c.return_status || 'pending') === -1; });
      var box = el('div', { class: 'appt-co-all' });
      if (open.length < 2) return box;
      var on = U.co.open.__all;
      var tg = el('button', { class: 'btn btn-sm btn-secondary', type: 'button', text: T('na_all_open'), 'data-co': 'na-all' });
      tg.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.co.open.__all = !on; U.co.err.__all = null; paint(); });
      box.appendChild(el('div', { class: 'appt-actions' }, tg));
      if (!on) return box;
      if (U.co.err.__all) box.appendChild(el('p', { class: 'appt-error', role: 'alert', text: U.co.err.__all }));
      var checks = el('div', { class: 'appt-cr-docs' }), cbs = [];
      open.forEach(function (c) {
        var cb = el('input', { type: 'checkbox', id: 'appt-na-all-' + c.id }); cb.value = c.id; cb.checked = true; cbs.push(cb);
        checks.appendChild(el('label', { class: 'check', for: 'appt-na-all-' + c.id }, [cb, ltr(c.container_no)]));
      });
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_save') });
      var form = el('div', { class: 'appt-form', 'data-form': 'co-na-all' }, [el('div', { class: 'form-group appt-field' }, [el('span', { class: 'form-label', text: T('msg_f_ctrs') }), checks])]);
      form.appendChild(naFields(function () { return cbs.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); }, 'appt-na-all', go, function (p) {
        go.disabled = true;
        call(api, 'recordNextAction', p, uuid()).then(function (r) {
          go.disabled = false;
          if (r.error) { U.co.err.__all = errText(api, r.error); paint(); return; }
          U.co.open.__all = false; U.co.err.__all = null; after(T('na_saved_n', { n: p.container_ids.length }));
        });
      }, function (key) { U.co.err.__all = T(key); paint(); }));
      form.appendChild(el('div', { class: 'appt-actions' }, go));
      box.appendChild(form);
      return box;
    }
    function crBox() {
      var d = U.cr.data, can = !!d.can_write && canWrite;
      var box = el('div', { class: 'appt-er-cr', id: 'tx-cr' }, el('h4', { class: 'docb-tx-h', text: T('cr_title') }));
      box.appendChild(el('p', { class: 'form-hint', text: T('cr_rule') }));
      if (!d.containers.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('er_ctr_none') })); return box; }
      d.containers.forEach(function (c) { box.appendChild(crItem(c, can)); });
      box.appendChild(msgBox(d, can));
      return box;
    }
    function crItem(c, can) {
      var k = openPeriodOf(c), closed = CLOSED_RETURN.indexOf(c.return_status || 'pending') !== -1;
      var item = el('div', { class: 'appt-cr-item', 'data-ctr': c.id });
      item.appendChild(el('div', { class: 'appt-lt-head' }, [ltr(c.container_no),
        k ? el('span', { class: 'badge badge-sm badge-warning', text: T('cr_open_since', { d: fmtRiy(k.started_at) }) }) : null,
        k ? el('span', { class: 'text-sm' }, el('span', { text: lab('cannot_return_reason', k.reason) })) : null]));
      var lines = el('ul', { class: 'appt-lt-lines' });
      (c.periods || []).forEach(function (p) {
        lines.appendChild(el('li', { class: p.open ? 'appt-warn' : null }, [el('span', { text: lab('cannot_return_reason', p.reason) + ': ' }),
          ltr(fmtRiy(p.started_at) + ' → ' + (p.ended_at ? fmtRiy(p.ended_at) : T('cr_still_open'))),
          p.days != null ? el('span', { class: 'text-muted', text: ' — ' + T('cr_days', { n: p.days }) }) : null,
          el('span', { class: 'text-muted', text: ' — ' + T('cr_evidence_n', { n: (p.start_document_ids || []).length + (p.end_document_ids || []).length }) }),
          p.circular_ref ? el('span', { class: 'text-muted', text: ' — ' + T('cr_circular', { c: p.circular_ref }) }) : null,
          p.note ? el('span', { class: 'text-muted', text: ' — ' + p.note }) : null,
          p.end_note ? el('span', { class: 'text-muted', text: ' — ' + p.end_note }) : null]));
      });
      (c.changes || []).forEach(function (x) {
        lines.appendChild(el('li', { class: 'appt-cr-move' }, [el('span', { text: T('rc_line', { from: x.from_yard_name || x.from_location || T('none'), to: x.to_yard_name || x.to_location || T('none') }) }),
          el('span', { class: 'text-muted', text: ' — ' + lab('return_change_reason', x.reason) + ' — ' + fmt(x.changed_at) }),
          x.from_instruction_document_id ? el('span', { class: 'text-muted', text: ' — ' + T('rc_old_instr', { f: docName(x.from_instruction_document_id) }) }) : null,
          x.to_instruction_document_id ? el('span', { class: 'text-muted', text: ' — ' + T('rc_new_instr', { f: docName(x.to_instruction_document_id) }) }) : null,
          x.extra_trip_ref ? el('span', { class: 'text-muted' }, [' — ' + T('rc_trip') + ' ', ltr(x.extra_trip_ref)]) : null,
          can && !x.extra_trip_ref ? el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'data-rc-trip': x.id, text: T('rc_trip_add'), onclick: function (e) {
            if (e && e.preventDefault) e.preventDefault(); U.cr.open[c.id] = 'trip:' + x.id; U.cr.err[c.id] = null; paint();
          } }) : null]));
      });
      (c.followups || []).slice(0, 3).forEach(function (f) {
        lines.appendChild(el('li', { class: 'text-muted' }, el('span', { text: lab('creg_action', f.kind) + (f.template_code ? ' (' + lab('creg_msg_template', f.template_code) + ')' : '')
          + ' — ' + fmt(f.occurred_at) + (f.by_name ? ' — ' + f.by_name : '') + (f.note ? ' — ' + f.note : '') })));
      });
      if (lines.children.length) item.appendChild(lines);
      if (U.cr.err[c.id]) item.appendChild(el('p', { class: 'appt-error', role: 'alert', text: U.cr.err[c.id] }));
      if (can && !closed) {
        var acts = el('div', { class: 'appt-actions' });
        var tog = function (kk, txt, cls) {
          var b = el('button', { class: 'btn btn-sm ' + (cls || 'btn-secondary'), type: 'button', text: T(txt), 'data-cr': kk });
          b.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.cr.open[c.id] = U.cr.open[c.id] === kk ? null : kk; U.cr.err[c.id] = null; paint(); });
          acts.appendChild(b);
        };
        if (k) tog('close', 'cr_close', 'btn-primary'); else tog('open', 'cr_open');
        tog('move', 'rc_open');
        item.appendChild(acts);
      }
      var f = can ? U.cr.open[c.id] : null;
      if (f && (!closed || String(f).indexOf('trip:') === 0)) item.appendChild(crForm(c, f, k));
      return item;
    }
    function crForm(c, kind, k) {
      var box = el('div', { class: 'appt-form appt-cr-form', 'data-form': 'cr-' + kind });
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_save') });
      function bad(key) { U.cr.err[c.id] = T(key); paint(); }
      function done(r, okText) {
        go.disabled = false;
        if (r.error) { U.cr.err[c.id] = errText(api, r.error); paint(); return; }
        U.cr.open[c.id] = null; U.cr.err[c.id] = null;
        after(okText);
      }
      if (kind === 'open') {
        var rs = pick('appt-cr-reason-' + c.id, codesOf('cannot_return_reason', CR_REASONS), 'cannot_return_reason', '');
        var ready = input('datetime-local', 'appt-cr-ready-' + c.id, { dir: 'ltr' });
        var readyDoc = docPick('appt-cr-rdoc-' + c.id, '');
        var start = input('datetime-local', 'appt-cr-start-' + c.id, { dir: 'ltr' });
        var docs = docChecks('appt-cr-sdoc-' + c.id + '-');
        var note = el('textarea', { class: 'form-control', id: 'appt-cr-note-' + c.id, rows: 2, maxlength: 1000 });
        var circ = input('text', 'appt-cr-circ-' + c.id, { maxlength: '120' });
        box.appendChild(grp(T('cr_f_reason'), rs));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('cr_f_ready'), ready, T('cr_f_ready_hint')), grp(T('cr_f_ready_doc'), readyDoc)]));
        box.appendChild(grp(T('cr_f_start'), start, T('lt_f_at_hint')));
        box.appendChild(el('div', { class: 'form-group appt-field' }, [el('span', { class: 'form-label', text: T('cr_f_docs') }), docs.node,
          el('span', { class: 'form-hint', text: T('cr_f_docs_hint') })]));
        box.appendChild(grp(T('cr_f_note'), note));
        box.appendChild(grp(T('cr_f_circular'), circ, T('cr_f_circular_hint')));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = crOpenPayload({ reason: rs.value, startedAt: start.value, readyAt: ready.value, readyDocId: readyDoc.value, docIds: docs.values(), note: note.value, circular: circ.value });
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'openCannotReturn', c.id, p, uuid()).then(function (r) { done(r, T('cr_opened', { no: c.container_no })); });
        });
      } else if (kind === 'close') {
        var end = input('datetime-local', 'appt-cr-end-' + c.id, { dir: 'ltr' });
        var edocs = docChecks('appt-cr-edoc-' + c.id + '-');
        var enote = el('textarea', { class: 'form-control', id: 'appt-cr-enote-' + c.id, rows: 2, maxlength: 1000 });
        box.appendChild(grp(T('cr_f_end'), end, T('lt_f_at_hint')));
        box.appendChild(el('div', { class: 'form-group appt-field' }, [el('span', { class: 'form-label', text: T('cr_f_end_docs') }), edocs.node]));
        box.appendChild(grp(T('cr_f_note'), enote));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = crClosePayload({ endedAt: end.value, docIds: edocs.values(), note: enote.value }, k);
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'closeCannotReturn', k.id, p).then(function (r) { done(r, T('cr_closed', { no: c.container_no })); });
        });
      } else if (String(kind).indexOf('trip:') === 0) {
        var chId = String(kind).slice(5);
        var tr = input('text', 'appt-rc-trip2-' + c.id, { maxlength: '80', dir: 'ltr' });
        box.appendChild(grp(T('rc_f_trip'), tr));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var v = String(tr.value || '').trim();
          if (!v) return bad('rc_e_trip');
          go.disabled = true;
          call(api, 'setReturnChangeTripRef', chId, v.slice(0, 80)).then(function (r) { done(r, T('rc_trip_saved')); });
        });
      } else {
        var yard = el('select', { class: 'form-control', id: 'appt-rc-yard-' + c.id });
        var y0 = el('option', { text: U.cr.yards ? T('rc_f_yard_pick') : T('loading') }); y0.value = ''; yard.appendChild(y0);
        (U.cr.yards || []).forEach(function (y) { if (y.id === c.return_yard_party_id) return; var o = el('option', { text: y.name_ar || y.name_en || y.id }); o.value = y.id; yard.appendChild(o); });
        if (!U.cr.yards) {
          call(api, 'listParties', { kind: 'yard', limit: 500 }).then(function (r) {
            U.cr.yards = !r.error && Array.isArray(r.data) ? r.data : [];
            paint();
          });
        }
        var loc = input('text', 'appt-rc-loc-' + c.id, { maxlength: '120' });
        var doc = docPick('appt-rc-doc-' + c.id, '');
        var rr = pick('appt-rc-reason-' + c.id, codesOf('return_change_reason', RC_REASONS), 'return_change_reason', '');
        var rnote = el('textarea', { class: 'form-control', id: 'appt-rc-note-' + c.id, rows: 2, maxlength: 1000 });
        var trip = input('text', 'appt-rc-trip-' + c.id, { maxlength: '80', dir: 'ltr' });
        box.appendChild(el('p', { class: 'form-hint', text: T('rc_hint', { cur: c.return_location || T('none') }) }));
        box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('rc_f_yard'), yard), grp(T('rc_f_location'), loc, T('rc_f_location_hint'))]));
        box.appendChild(grp(T('rc_f_doc'), doc, T('rc_f_doc_hint')));
        box.appendChild(grp(T('rc_f_reason'), rr));
        box.appendChild(grp(T('cr_f_note'), rnote));
        box.appendChild(grp(T('rc_f_trip'), trip, T('rc_f_trip_hint')));
        go.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var p = rcPayload({ yardId: yard.value, location: loc.value, docId: doc.value, reason: rr.value, note: rnote.value, tripRef: trip.value });
          if (p.error) return bad(p.error);
          go.disabled = true;
          call(api, 'changeContainerReturnYard', c.id, p, uuid()).then(function (r) { done(r, T('rc_saved', { no: c.container_no })); });
        });
      }
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }
    // the ready-made messages: a draft rendered by the server; the user copies / opens it in their own mail program
    function msgBox(d, can) {
      var M = U.cr.msg, box = el('div', { class: 'appt-cr-msg', id: 'tx-cr-msg' }, el('h4', { class: 'docb-tx-h', text: T('msg_title') }));
      box.appendChild(el('p', { class: 'form-hint', text: T('msg_rule') }));
      var openIds = d.containers.filter(function (c) { return CLOSED_RETURN.indexOf(c.return_status || 'pending') === -1; }).map(function (c) { return c.id; });
      if (!M.ids) M.ids = openIds.length ? openIds.slice() : d.containers.map(function (c) { return c.id; });
      var code = pick('appt-msg-code', codesOf('creg_msg_template', MSG_CODES), 'creg_msg_template', M.code, T('msg_pick'));
      code.addEventListener('change', function () { M.code = code.value; M.draft = null; M.err = null; });
      var ctrBox = el('div', { class: 'appt-cr-docs' });
      d.containers.forEach(function (c) {
        var cb = el('input', { type: 'checkbox', id: 'appt-msg-c-' + c.id }); cb.checked = M.ids.indexOf(c.id) !== -1;
        cb.addEventListener('change', function () {
          M.ids = M.ids.filter(function (x) { return x !== c.id; });
          if (cb.checked) M.ids.push(c.id);
          M.draft = null;
        });
        ctrBox.appendChild(el('label', { class: 'check', for: 'appt-msg-c-' + c.id }, [cb, ltr(c.container_no)]));
      });
      box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('msg_f_code'), code),
        el('div', { class: 'form-group appt-field' }, [el('span', { class: 'form-label', text: T('msg_f_ctrs') }), ctrBox])]));
      var err = el('p', { class: 'appt-error', role: 'alert' }); err.textContent = M.err || ''; err.hidden = !M.err;
      var prep = el('button', { class: 'btn btn-sm btn-secondary', type: 'button', text: T('msg_prepare'), 'data-msg': 'prepare' });
      prep.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        if (!M.code) { M.err = T('msg_e_code'); paint(); return; }
        if (!M.ids.length) { M.err = T('msg_e_ctrs'); paint(); return; }
        prep.disabled = true;
        call(api, 'renderCregMessage', M.code, M.ids.slice()).then(function (r) {
          prep.disabled = false;
          if (r.error) { M.err = errText(api, r.error); M.draft = null; paint(); return; }
          var x = r.data || {};
          M.err = null; M.draft = { code: x.code || M.code, ids: M.ids.slice(), to: x.to_suggested || '', subject: x.subject || '', body: x.body || '' };
          paint();
        });
      });
      var acts0 = el('div', { class: 'appt-actions' }, [prep]);
      if (can) {
        var ans = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: T('msg_answer'), 'data-msg': 'answer' });
        ans.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); M.answer = !M.answer; paint(); });
        acts0.appendChild(ans);
      }
      box.appendChild(acts0);
      box.appendChild(err);
      if (M.draft) box.appendChild(draftForm(M, can));
      if (can && M.answer) box.appendChild(answerForm(M));
      return box;
    }
    function draftForm(M, can) {
      var D = M.draft, f = el('div', { class: 'appt-form appt-msg-draft', 'data-form': 'msg' });
      var to = input('email', 'appt-msg-to', { dir: 'ltr', maxlength: '160' }); to.value = D.to;
      var subj = input('text', 'appt-msg-subject', { maxlength: '300' }); subj.value = D.subject;
      var body = el('textarea', { class: 'form-control', id: 'appt-msg-body', rows: 10, maxlength: 8000 }); body.value = D.body;
      [to, subj, body].forEach(function (n) { n.addEventListener('input', function () { D.to = to.value; D.subject = subj.value; D.body = body.value; refresh(); }); });
      f.appendChild(grp(T('msg_f_to'), to, T('msg_f_to_hint')));
      f.appendChild(grp(T('msg_f_subject'), subj));
      f.appendChild(grp(T('msg_f_body'), body));
      var acts = el('div', { class: 'appt-actions' });
      var mail = el('a', { class: 'btn btn-sm btn-primary', 'data-msg': 'mail', text: T('rx_mail') });
      function refresh() { var m = mailtoHref(D.to, D.subject, D.body); mail.setAttribute('href', m.href); mail.setAttribute('data-full', m.full ? '1' : '0'); return m; }
      refresh();
      mail.addEventListener('click', function () {
        var m = refresh();
        if (!m.full) copyText(D.body).then(function (okc) { if (api.toast) api.toast(okc ? T('rx_long_copied') : T('rx_long_copy_failed'), okc ? 'warning' : 'danger'); });
      });
      acts.appendChild(mail);
      acts.appendChild(el('button', { class: 'btn btn-sm btn-secondary', type: 'button', 'data-msg': 'copy', text: T('rx_copy'), onclick: function (e) {
        if (e && e.preventDefault) e.preventDefault();
        copyText(T('rx_copy_fmt', { to: D.to || '—', subject: D.subject || '', body: D.body || '' })).then(function (okc) { if (api.toast) api.toast(okc ? T('rx_copied') : T('rx_copy_failed'), okc ? 'success' : 'danger'); });
      } }));
      if (can) {
        var sent = el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'data-msg': 'sent', text: T('msg_sent') });
        sent.addEventListener('click', function (e) {
          if (e && e.preventDefault) e.preventDefault();
          var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('msg_sent_title'), text: T('msg_sent_text'), okText: T('msg_sent') }) : Promise.resolve(false);
          Promise.resolve(ask).then(function (yes) {
            if (!yes) return;
            sent.disabled = true;
            var p = { container_ids: D.ids, template_code: D.code };
            if (String(D.to || '').trim()) p.recipient = String(D.to).trim().slice(0, 160);
            return call(api, 'logContainerMessageSent', p, uuid()).then(function (r) {
              sent.disabled = false;
              if (r.error) { M.err = errText(api, r.error); paint(); return; }
              M.draft = null; M.err = null;
              after(T('msg_sent_saved'));
            });
          });
        });
        acts.appendChild(sent);
      }
      f.appendChild(acts);
      return f;
    }
    function answerForm(M) {
      var f = el('div', { class: 'appt-form appt-msg-answer', 'data-form': 'answer' });
      var note = el('textarea', { class: 'form-control', id: 'appt-ans-note', rows: 3, maxlength: 1000 });
      var doc = docPick('appt-ans-doc', '');
      f.appendChild(grp(T('msg_f_answer'), note, T('msg_f_answer_hint')));
      f.appendChild(grp(T('msg_f_answer_doc'), doc));
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', text: T('lt_save'), 'data-msg': 'answer-go' });
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var n = String(note.value || '').trim();
        if (!n) { M.err = T('msg_e_answer'); paint(); return; }
        if (!M.ids || !M.ids.length) { M.err = T('msg_e_ctrs'); paint(); return; }
        var p = { container_ids: M.ids.slice(), note: n.slice(0, 1000) };
        if (doc.value) p.document_id = doc.value;
        go.disabled = true;
        call(api, 'recordAgentAnswer', p, uuid()).then(function (r) {
          go.disabled = false;
          if (r.error) { M.err = errText(api, r.error); paint(); return; }
          M.answer = false; M.err = null;
          after(T('msg_answer_saved'));
        });
      });
      f.appendChild(el('div', { class: 'appt-actions' }, go));
      return f;
    }

    /* the EIR reading (AI) and the manual proof */
    function uploadBox() {
      var box = el('div', { class: 'appt-er-up' }, el('h4', { class: 'docb-tx-h', text: T('er_up_title') }));
      // one file input for the life of the section: a repaint (an error, the manual toggle) keeps the chosen file
      var f = U.fileInp || (U.fileInp = input('file', 'appt-er-file', { accept: '.pdf,.jpg,.jpeg,.png,.webp,.gif,application/pdf,image/jpeg,image/png,image/webp,image/gif', 'aria-label': T('er_file') }));
      box.appendChild(grp(T('er_file'), f, T('er_file_hint')));
      var acts = el('div', { class: 'appt-actions' });
      var readBtn = el('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'appt-er-read', text: U.busy === 'read' ? T('er_reading') : T('er_read') });
      readBtn.disabled = !U.ai || !!U.busy;
      readBtn.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); readEir(f.files && f.files[0]); });
      acts.appendChild(readBtn);
      var manBtn = el('button', { class: 'btn btn-sm btn-secondary', type: 'button', id: 'appt-er-manual-toggle', text: U.open.manual ? T('er_manual_hide') : T('er_manual') });
      manBtn.setAttribute('aria-expanded', U.open.manual ? 'true' : 'false');
      manBtn.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.open.manual = !U.open.manual; paint(); });
      acts.appendChild(manBtn);
      box.appendChild(acts);
      if (!U.ai) box.appendChild(el('p', { class: 'form-hint', text: T('er_ai_off') }));
      if (U.open.manual) box.appendChild(manualForm(f));
      return box;
    }
    function ensureDoc(file, hash) {
      var hit = null;
      Object.keys(U.docs).forEach(function (id) { if (!hit && U.docs[id].sha256 && U.docs[id].sha256 === hash) hit = id; });
      if (hit) return Promise.resolve(hit);
      return call(api, 'uploadDocument', { file: file, transactionId: tx.id, kind: 'empty_return_receipt', source: 'upload' }).then(function (r) {
        if (r.error || !r.data || !r.data.id) throw r.error || { code: 'MRS_UPLOAD' };
        U.docs[r.data.id] = r.data;
        return r.data.id;
      });
    }
    function readEir(file) {
      var why = fileProblem(file, true);
      if (why) { message('danger', T('er_f_' + why)); paint(); return; }
      var mime = mediaType(file), hash = '', res = null, docId = null;
      U.busy = 'read'; U.msg = null; paint();
      sha(file).then(function (h) { hash = String(h || '').toLowerCase(); return fileB64(file); }).then(function (b64) {
        return call(api, 'aiExtract', { orgId: api.orgId || undefined, docType: 'empty_return_receipt', file: { media_type: mime, data_b64: b64 },
          transactionId: tx.id, lang: api.isEn && api.isEn() ? 'en' : 'ar', promptVersion: 'ai-doc-v3' });
      }).then(function (r) {
        if (r.error) {
          var rj = eirReject(r.error); if (rj) throw { local: T('er_rj_' + rj) };
          if (readFailSaves(r.error)) return saveUnreadable(file, hash, r.error);
          throw r.error;
        }
        res = r.data || {};
        return ensureDoc(file, hash);
      }).then(function (id) {
        if (id && id.unreadable) return id;
        docId = id;
        if (res.reused && res.extraction_id) return res.extraction_id;
        var row = extractionRow({ res: res, file: file, sha256: hash, mime: mime, orgId: api.orgId, transactionId: tx.id, documentId: docId });
        return call(api, 'saveExtraction', row).then(function (s) {
          if (!s.error && s.data) return s.data.id;
          if (!s.error || s.error.code !== 'MRS_EXTRACTION_DUPLICATE') throw s.error || { code: 'MRS_AI_FAILED' };
          return call(api, 'findExtractionBySource', { orgId: api.orgId || undefined, sha256: hash, transactionId: tx.id }).then(function (x) {
            if (x.error || !x.data || x.data.doc_type !== 'empty_return_receipt') return null;
            return x.data.id;
          });
        });
      }).then(function (extId) {
        if (extId && extId.unreadable) return extId;
        U.key.read = U.key.read && U.key.read.doc === docId ? U.key.read : { doc: docId, key: uuid() };
        var o = { documentId: docId, source: 'ai', idemKey: U.key.read.key };
        if (extId) o.extractionId = extId;
        return call(api, 'createEmptyReturnProof', tx.id, o);
      }).then(function (r) {
        U.busy = false;
        if (r && r.unreadable) { U.key.unr = null; clearFile(); after(T('er_read_failed_saved')); return; }
        if (r.error) throw r.error;
        U.key.read = null;
        clearFile();
        var p = r.data || {};
        after(p.container_matched ? T('er_read_done', { no: p.container_no || '' }) : T('er_read_done_nomatch'));
      }).then(null, function (e) {
        U.busy = false;
        message('danger', e && e.local ? e.local : errText(api, e));
        paint();
      });
    }
    function clearFile() { if (U.fileInp) { try { U.fileInp.value = ''; } catch (x) { /* read-only in old browsers */ } } }
    // the AI read failed: the file is kept as the transaction document and an «unreadable» proof is recorded (pending
    // staff completion, never applied) → {unreadable: true}
    function saveUnreadable(file, hash, err) {
      return ensureDoc(file, hash).then(function (docId) {
        U.key.unr = U.key.unr && U.key.unr.doc === docId ? U.key.unr : { doc: docId, key: uuid() };
        var o = { documentId: docId, source: 'ai', unreadable: true, matchNotes: 'ai_read_failed', idemKey: U.key.unr.key };
        return call(api, 'createEmptyReturnProof', tx.id, o).then(function (r) {
          if (r.error) throw r.error;
          return { unreadable: true, proof: r.data, cause: err };
        });
      });
    }
    function manualForm(fileInp) {
      var box = el('div', { class: 'appt-er-manual' });
      // the values typed are kept in U.mv: a repaint never wipes them; errors show inline (no repaint)
      var ctr = ctrSelect('appt-er-m-ctr', U.mv.ctr || null);
      var at = input('datetime-local', 'appt-er-m-at', { dir: 'ltr' }); at.value = U.mv.at || '';
      var depot = input('text', 'appt-er-m-depot', { maxlength: '160' }); depot.value = U.mv.depot || '';
      var notes = input('text', 'appt-er-m-notes', { maxlength: '500' }); notes.value = U.mv.notes || '';
      var unr = input('checkbox', 'appt-er-m-unreadable', null); unr.checked = !!U.mv.unr;
      function keep() { U.mv = { ctr: ctr.value, at: at.value, depot: depot.value, notes: notes.value, unr: !!unr.checked }; }
      [ctr, at, depot, notes, unr].forEach(function (n) { n.addEventListener('input', keep); n.addEventListener('change', keep); });
      var err = el('p', { class: 'appt-error', role: 'alert', id: 'appt-er-m-err' }); err.hidden = true;
      function showErr(text) { err.textContent = text; err.hidden = false; save.disabled = false; try { err.focus && err.focus(); } catch (x) { /* noop */ } }
      box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('er_m_container'), ctr), grp(T('er_m_at'), at, T('er_m_at_hint')), grp(T('er_m_depot'), depot), grp(T('er_m_notes'), notes)]));
      box.appendChild(el('label', { class: 'appt-check', for: 'appt-er-m-unreadable' }, [unr, el('span', { text: ' ' + T('er_m_unreadable') })]));
      var save = el('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'appt-er-m-save', text: T('er_m_save') });
      save.disabled = !!U.busy;
      save.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var file = fileInp.files && fileInp.files[0];
        var why = fileProblem(file, false);
        keep();
        if (why) { showErr(T('er_f_' + why)); return; }
        var o = manualPayload({ containerId: ctr.value, deliveredAt: at.value, depot: depot.value, notes: notes.value, unreadable: unr.checked });
        if (o.error) { showErr(T(o.error)); return; }
        U.busy = 'manual'; U.msg = null; save.disabled = true; err.hidden = true;
        sha(file).then(function (h) { return ensureDoc(file, String(h || '').toLowerCase()); }).then(function (docId) {
          o.documentId = docId;
          var sig = JSON.stringify(o);
          U.key.manual = U.key.manual && U.key.manual.sig === sig ? U.key.manual : { sig: sig, key: uuid() };
          o.idemKey = U.key.manual.key;
          return call(api, 'createEmptyReturnProof', tx.id, o);
        }).then(function (r) {
          U.busy = false;
          if (r.error) throw r.error;
          U.key.manual = null; U.open.manual = false;
          U.mv = { ctr: '', at: '', depot: '', notes: '', unr: false };
          clearFile();
          after(T('er_m_done'));
        }).then(null, function (e2) { U.busy = false; showErr(errText(api, e2)); });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, save));
      box.appendChild(el('p', { class: 'form-hint', text: T('er_m_rule') }));
      return box;
    }

    /* the register */
    function proofsBox() {
      var box = el('div', { class: 'appt-er-list' }, el('h4', { class: 'docb-tx-h', text: T('er_list_title') + ' (' + U.proofs.length + ')' }));
      if (!U.proofs.length) { box.appendChild(el('p', { class: 'text-sm text-muted', text: T('er_list_none') })); return box; }
      var ul = el('ul', { class: 'appt-er-proofs' });
      U.proofs.forEach(function (p) { ul.appendChild(proofItem(p)); });
      box.appendChild(ul);
      return box;
    }
    function proofItem(p) {
      var li = el('li', { class: 'appt-er-proof is-' + p.status, 'data-proof': p.id });
      var pct = confPct(p.confidence);
      li.appendChild(el('div', { class: 'appt-er-proof-head' }, [
        el('span', { class: 'badge badge-sm badge-' + ({ pending_review: 'warning', unreadable: 'danger', approved: 'success', voided: 'muted' }[p.status] || 'muted'), text: T('ps_' + p.status) }), ' ',
        p.container_no ? ltr(p.container_no) : el('span', { class: 'text-muted', text: T('er_no_container') }),
        p.container_no && !p.container_id ? el('span', { class: 'badge badge-sm badge-danger', text: T('er_not_in_tx') }) : null,
        el('span', { class: 'adm-sub', text: ' · ' + T(p.source === 'ai' ? 'er_src_ai' : 'er_src_manual') })]));
      var dl = el('dl', { class: 'appt-dl' });
      function row(k, node) { dl.appendChild(el('div', null, [el('dt', { text: T(k) }), el('dd', null, node)])); }
      row('er_p_at', el('span', { text: p.delivered_at ? fmtRiy(p.delivered_at) : T('er_p_at_missing') }));
      row('er_p_depot', el('span', { text: p.depot || T('none') }));
      row('er_p_conf', pct == null ? el('span', { text: T('none') }) : el('span', { class: 'badge badge-sm badge-' + confTone(p.confidence), text: pct + '%' }));
      row('er_p_created', el('span', { text: fmt(p.created_at) }));
      if (p.verified_at) row('er_p_verified', el('span', { text: fmt(p.verified_at) }));
      if (p.voided_at) row('er_p_voided', el('span', { text: fmt(p.voided_at) + (p.void_reason ? ' — ' + p.void_reason : '') }));
      li.appendChild(dl);
      var notes = notesOf(p.match_notes);
      if (notes.length) {
        li.appendChild(el('p', { class: 'appt-hints' }, notes.map(function (n) {
          return el('span', { class: 'appt-chip is-' + (n.token ? 'warn' : 'info'), text: n.token ? T('mn_' + n.token) : n.text });
        })));
      }
      var acts = el('div', { class: 'appt-actions' });
      var doc = p.document_id ? U.docs[p.document_id] : null;
      var A2 = api.MarsaApi || api;
      if (doc && A2 && typeof A2.documentUrl === 'function') {
        acts.appendChild(el('button', { class: 'btn btn-sm btn-ghost', type: 'button', text: T('er_open_file'), onclick: function (e) {
          if (e && e.preventDefault) e.preventDefault();
          call(api, 'documentUrl', doc).then(function (r) { if (!r.error && r.data && typeof window !== 'undefined' && window.open) window.open(r.data, '_blank', 'noopener'); });
        } }));
      }
      if (canWrite && openProof(p)) {
        acts.appendChild(el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-verify': p.id, text: T('er_verify'),
          onclick: function (e) { if (e && e.preventDefault) e.preventDefault(); U.open[p.id] = U.open[p.id] === 'verify' ? null : 'verify'; U.msg = null; paint(); } }));
      }
      if (canWrite && p.status !== 'voided') {
        acts.appendChild(el('button', { class: 'btn btn-sm btn-ghost appt-danger', type: 'button', 'data-void': p.id, text: T('er_void'),
          onclick: function (e) { if (e && e.preventDefault) e.preventDefault(); U.open[p.id] = U.open[p.id] === 'void' ? null : 'void'; U.msg = null; paint(); } }));
      }
      if (acts.children.length) li.appendChild(acts);
      if (U.open[p.id] === 'verify' && canWrite && openProof(p)) li.appendChild(verifyForm(p));
      if (U.open[p.id] === 'void' && canWrite && p.status !== 'voided') li.appendChild(voidForm(p));
      return li;
    }
    function verifyForm(p) {
      var box = el('div', { class: 'appt-er-verify' });
      var ctr = ctrSelect('appt-er-v-ctr-' + p.id, p.container_id || null);
      var at = input('datetime-local', 'appt-er-v-at-' + p.id, { dir: 'ltr' }); at.value = riyadhLocal(p.delivered_at);
      var depot = input('text', 'appt-er-v-depot-' + p.id, { maxlength: '160' }); depot.value = p.depot || '';
      box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('er_m_container'), ctr), grp(T('er_m_at'), at, T('er_m_at_hint')), grp(T('er_m_depot'), depot)]));
      // 20261225000100: the depot differs from the approved return yard → the staff note (shown after the server asks for it)
      var ymn = el('textarea', { class: 'form-control', id: 'appt-er-v-ymn-' + p.id, rows: 2, maxlength: 1000 });
      var ymnGrp = grp(T('er_ymn_label'), ymn, T('er_ymn_hint'));
      ymnGrp.hidden = !U.ymn || !U.ymn[p.id];
      box.appendChild(ymnGrp);
      var err = el('p', { class: 'appt-error', role: 'alert' }); err.hidden = true;
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-verify-go': p.id, text: T('er_verify_go') });
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var o = verifyPayload({ containerId: ctr.value, deliveredAt: at.value, depot: depot.value });
        if (o.error) { err.textContent = T(o.error); err.hidden = false; return; }
        var no = (U.containers.filter(function (c) { return c.id === o.containerId; })[0] || {}).container_no || '';
        var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('er_cf_title'), text: T('er_cf_text', { no: no, at: o.deliveredAt.replace('T', ' '), depot: o.depot }), okText: T('er_cf_ok') })
          : Promise.resolve(false);
        Promise.resolve(ask).then(function (yes) {
          if (!yes) return;
          if (!ymnGrp.hidden && String(ymn.value || '').trim()) o.yardMismatchNote = String(ymn.value).trim().slice(0, 1000);
          var sig = JSON.stringify(o);
          U.key[p.id] = U.key[p.id] && U.key[p.id].sig === sig ? U.key[p.id] : { sig: sig, key: uuid() };
          o.idemKey = U.key[p.id].key;
          go.disabled = true;
          return call(api, 'verifyEmptyReturnProof', p.id, o).then(function (r) {
            go.disabled = false;
            if (r.error && r.error.code === 'MRS_NOTE_REQUIRED' && r.error.field === 'yard_mismatch') {
              U.ymn = U.ymn || {}; U.ymn[p.id] = true; ymnGrp.hidden = false;
              err.textContent = T('er_ymn_need'); err.hidden = false;
              if (typeof ymn.focus === 'function') ymn.focus();
              return;
            }
            if (r.error) { err.textContent = errText(api, r.error); err.hidden = false; return; }
            U.key[p.id] = null; U.open[p.id] = null; if (U.ymn) U.ymn[p.id] = false;
            var d = r.data || {};
            after(d.container_already_returned ? T('er_verified_already', { no: no }) : T('er_verified', { no: no }));
          });
        });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      box.appendChild(el('p', { class: 'form-hint', text: T('er_verify_rule') }));
      return box;
    }
    function voidForm(p) {
      var box = el('div', { class: 'appt-er-void' });
      var why = input('text', 'appt-er-void-' + p.id, { maxlength: '500' });
      box.appendChild(grp(T('er_void_reason'), why));
      var err = el('p', { class: 'appt-error', role: 'alert' }); err.hidden = true;
      var go = el('button', { class: 'btn btn-sm btn-ghost appt-danger', type: 'button', 'data-void-go': p.id, text: T('er_void_go') });
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var reason = String(why.value || '').trim();
        if (!reason) { err.textContent = T('er_void_need'); err.hidden = false; return; }
        var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('er_void_title'), text: p.status === 'approved' ? T('er_void_text_approved') : T('er_void_text'), okText: T('er_void_ok'), danger: true })
          : Promise.resolve(false);
        Promise.resolve(ask).then(function (yes) {
          if (!yes) return;
          go.disabled = true;
          return call(api, 'voidEmptyReturnProof', p.id, reason).then(function (r) {
            go.disabled = false;
            if (r.error) { err.textContent = errText(api, r.error); err.hidden = false; return; }
            U.open[p.id] = null;
            var d = r.data || {};
            after(d.container_reverted ? T('er_voided_reverted') : d.replaced_by_proof_id ? T('er_voided_replaced') : T('er_voided'));
          });
        });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }

    /* the extension request to the shipping agent (20261128000100): prepared here, sent by the user from their own mail program */
    function rxLabel(st) {
      var k = 'rxs_' + st, x = T(k);
      if (api && typeof api.label === 'function') { try { var s = api.label('return_extension_status', st); if (s && s !== st) return s; } catch (e) { /* below */ } }
      return x === k ? String(st) : x;
    }
    function rxTone(st) { return { draft: 'warning', sent: 'info', approved: 'success', partially_approved: 'success', rejected: 'danger', cancelled: 'muted' }[st] || 'muted'; }
    function rxErr(text) { var p = el('p', { class: 'appt-error', role: 'alert' }); p.textContent = text || ''; p.hidden = !text; return p; }
    function copyText(text) {
      var nav = typeof navigator !== 'undefined' ? navigator : (typeof window !== 'undefined' ? window.navigator : null);
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        return Promise.resolve(nav.clipboard.writeText(String(text))).then(function () { return true; }, function () { return false; });
      }
      try {
        var ta = document.createElement('textarea'); ta.value = String(text); ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        var okc = typeof document.execCommand === 'function' && document.execCommand('copy');
        document.body.removeChild(ta);
        return Promise.resolve(!!okc);
      } catch (e) { return Promise.resolve(false); }
    }
    function rxOpenCtrs() {
      var busy = {};
      U.rx.items.filter(rxActive).forEach(function (r) { (r.container_ids || []).forEach(function (id) { busy[id] = true; }); });
      return U.containers.filter(function (c) { return CLOSED_RETURN.indexOf(c.return_status || 'pending') === -1 && c.return_deadline && !busy[c.id]; });
    }
    function rxBox() {
      var box = el('div', { class: 'appt-er-rx', id: 'tx-rx' }, el('h4', { class: 'docb-tx-h', text: T('rx_title') }));
      box.appendChild(el('p', { class: 'form-hint', text: T('rx_rule') }));
      var items = U.rx.items;
      if (!items.length) box.appendChild(el('p', { class: 'text-sm text-muted', text: T('rx_none') }));
      else {
        var ul = el('ul', { class: 'appt-er-rx-list' });
        items.forEach(function (r) { ul.appendChild(rxItem(r)); });
        box.appendChild(ul);
      }
      var free = rxOpenCtrs();
      if (canWrite) {
        if (free.length) {
          var nb = el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-rx-new': '1', text: U.rx.open === 'new' ? T('rx_new_hide') : T('rx_new') });
          nb.setAttribute('aria-expanded', U.rx.open === 'new' ? 'true' : 'false');
          nb.addEventListener('click', function (e) { if (e && e.preventDefault) e.preventDefault(); U.rx.open = U.rx.open === 'new' ? null : 'new'; U.msg = null; paint(); });
          box.appendChild(el('div', { class: 'appt-actions' }, nb));
          if (U.rx.open === 'new') box.appendChild(rxNewForm(free));
        } else if (!items.some(rxActive)) box.appendChild(el('p', { class: 'form-hint', text: T('rx_no_deadline') }));
      }
      return box;
    }
    function rxNewForm(free) {
      var f = U.rx.form || (U.rx.form = { ids: free.map(function (c) { return c.id; }), days: '', until: '', to: '', agent: '' });
      var box = el('div', { class: 'appt-er-rx-new' });
      var list = el('div', { class: 'appt-er-rx-ctrs', role: 'group', 'aria-label': T('rx_f_containers') });
      free.forEach(function (c) {
        var cb = input('checkbox', 'appt-rx-c-' + c.id, { 'data-rx-ctr': c.id }); cb.checked = f.ids.indexOf(c.id) !== -1;
        cb.addEventListener('change', function () {
          f.ids = f.ids.filter(function (x) { return x !== c.id; });
          if (cb.checked) f.ids.push(c.id);
        });
        list.appendChild(el('label', { class: 'appt-check', for: 'appt-rx-c-' + c.id }, [cb, ' ', ltr(c.container_no), el('span', { class: 'adm-sub', text: ' · ' + T('rx_deadline_of', { d: String(c.return_deadline).slice(0, 10) }) })]));
      });
      box.appendChild(el('div', { class: 'form-group' }, [el('span', { class: 'form-label', text: T('rx_f_containers') }), list]));
      var days = input('number', 'appt-rx-days', { min: '1', max: '60', dir: 'ltr', inputmode: 'numeric' }); days.value = f.days;
      var until = input('date', 'appt-rx-until', { dir: 'ltr' }); until.value = f.until;
      var to = input('email', 'appt-rx-to', { dir: 'ltr', maxlength: '160', autocomplete: 'off' }); to.value = f.to;
      [[days, 'days'], [until, 'until'], [to, 'to']].forEach(function (x) { x[0].addEventListener('input', function () { f[x[1]] = x[0].value; }); x[0].addEventListener('change', function () { f[x[1]] = x[0].value; }); });
      var kids = [grp(T('rx_f_days'), days, T('rx_f_days_hint')), grp(T('rx_f_until'), until, T('rx_f_until_hint')), grp(T('rx_f_to'), to, T('rx_f_to_hint'))];
      var agentSel = null;
      if (U.rx.needAgent) {
        agentSel = el('select', { class: 'form-control', id: 'appt-rx-agent' });
        var o0 = el('option', { text: T('choose') }); o0.value = ''; agentSel.appendChild(o0);
        (U.rx.agents || []).forEach(function (a) { var o = el('option', { text: a.name_ar || a.name_en || a.id }); o.value = a.id; o.selected = a.id === f.agent; agentSel.appendChild(o); });
        agentSel.addEventListener('change', function () { f.agent = agentSel.value; });
        kids.push(grp(T('rx_f_agent'), agentSel, T('rx_f_agent_hint')));
      }
      box.appendChild(el('div', { class: 'appt-grid' }, kids));
      var err = rxErr(null);
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', id: 'appt-rx-prepare', text: U.rx.busy ? T('rx_preparing') : T('rx_prepare') });
      go.disabled = !!U.rx.busy;
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        f.days = days.value; f.until = until.value; f.to = to.value;
        var o = rxPreparePayload({ containerIds: f.ids, allDefault: false, days: days.value, until: until.value, to: to.value, agentPartyId: agentSel ? agentSel.value : null });
        if (o.error) { err.textContent = T(o.error); err.hidden = false; return; }
        if (U.rx.needAgent && !o.agentPartyId) { err.textContent = T('rx_e_agent'); err.hidden = false; return; }
        var sig = JSON.stringify(o);
        U.key.rx = U.key.rx && U.key.rx.sig === sig ? U.key.rx : { sig: sig, key: uuid() };
        o.idemKey = U.key.rx.key;
        U.rx.busy = true; go.disabled = true; err.hidden = true;
        call(api, 'prepareReturnExtension', tx.id, o).then(function (r) {
          U.rx.busy = false;
          if (r.error) {
            if (r.error.code === 'MRS_REQUIRED' && (r.error.field || r.error.detail) === 'bl_id') {
              return call(api, 'listParties', { kind: 'shipping_agent' }).then(function (pr) {
                U.rx.agents = !pr.error && Array.isArray(pr.data) ? pr.data : [];
                U.rx.needAgent = true; U.key.rx = null;
                message('warning', T('rx_need_agent')); paint();
              });
            }
            go.disabled = false; err.textContent = errText(api, r.error); err.hidden = false; return;
          }
          U.key.rx = null; U.rx.form = null; U.rx.open = null; U.rx.needAgent = false;
          var d = r.data || {};
          U.rx.items = [d].concat(U.rx.items.filter(function (x) { return x.id !== d.id; }));
          U.rx.edit[d.id] = true;
          message(d.missing_email ? 'warning' : 'success', d.missing_email ? T('rx_prepared_no_email') : T('rx_prepared'));
          paint();
        });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }
    function rxItem(r) {
      var li = el('li', { class: 'appt-er-rx-item is-' + r.status, 'data-rx': r.id });
      var nos = (r.containers || []).map(function (c) { return c.container_no; });
      li.appendChild(el('div', { class: 'appt-er-proof-head' }, [
        el('span', { class: 'badge badge-sm badge-' + rxTone(r.status), text: rxLabel(r.status) }), ' ',
        el('span', { text: T('rx_ctrs', { n: nos.length }) + ' ' }), ltr(nos.join(' · ')),
        r.agent_name ? el('span', { class: 'adm-sub', text: ' · ' + r.agent_name }) : null]));
      var dl = el('dl', { class: 'appt-dl' });
      function row(k, node) { dl.appendChild(el('div', null, [el('dt', { text: T(k) }), el('dd', null, node)])); }
      row('rx_p_period', el('span', { text: T('rx_period', { cur: String(r.current_deadline || '').slice(0, 10), until: String(r.requested_until || '').slice(0, 10), n: r.requested_days }) }));
      row('rx_p_to', r.to_address ? ltr(r.to_address) : el('span', { class: 'text-muted', text: T('rx_no_email') }));
      if (r.sent_at) row('rx_p_sent', el('span', { text: fmt(r.sent_at) + (r.sent_by_name ? ' — ' + r.sent_by_name : '') }));
      if (r.decided_at) row('rx_p_decided', el('span', { text: (r.decided_until ? T('rx_new_deadline', { d: String(r.decided_until).slice(0, 10) }) : T('rx_deadline_kept')) + (r.decision_note ? ' — ' + r.decision_note : '') }));
      if (r.cancelled_at) row('rx_p_cancelled', el('span', { text: fmt(r.cancelled_at) + (r.cancel_reason ? ' — ' + r.cancel_reason : '') }));
      li.appendChild(dl);
      if (!rxActive(r)) return li;
      var draft = r.status === 'draft';
      var ed = { to: null, subject: null, body: null, save: null };
      if (draft && canWrite) {
        var to = input('email', 'appt-rx-to-' + r.id, { dir: 'ltr', maxlength: '160' }); to.value = r.to_address || '';
        var subj = input('text', 'appt-rx-subj-' + r.id, { maxlength: '300', dir: 'auto' }); subj.value = r.subject || '';
        var bodyT = el('textarea', { class: 'form-control appt-rx-body', id: 'appt-rx-body-' + r.id, rows: '12', maxlength: '8000', dir: 'auto' }); bodyT.value = r.body || '';
        ed.to = to; ed.subject = subj; ed.body = bodyT;
        var kids = [grp(T('rx_f_to'), to, r.to_address ? null : T('rx_f_to_missing'))];
        if (r.agent_party_id && !r.agent_email) {
          var keep = input('checkbox', 'appt-rx-keep-' + r.id, null);
          ed.save = keep;
          kids.push(el('label', { class: 'appt-check', for: 'appt-rx-keep-' + r.id }, [keep, el('span', { text: ' ' + T('rx_save_agent_email', { name: r.agent_name || '' }) })]));
        }
        kids.push(grp(T('rx_f_subject'), subj), grp(T('rx_f_body'), bodyT, T('rx_f_body_hint')));
        li.appendChild(el('div', { class: 'appt-er-rx-edit' }, kids));
      } else {
        li.appendChild(el('p', { class: 'appt-rx-subject text-sm', text: r.subject || '' }));
        var pre = el('pre', { class: 'appt-rx-preview', dir: 'auto' }); pre.textContent = r.body || ''; li.appendChild(pre);
      }
      function cur() { return { to: ed.to ? String(ed.to.value || '').trim() : (r.to_address || ''), subject: ed.subject ? ed.subject.value : r.subject, body: ed.body ? ed.body.value : r.body }; }
      var err = rxErr(null);
      function showErr(text) { err.textContent = text; err.hidden = false; }
      var acts = el('div', { class: 'appt-actions' });
      // «فتح في البريد»: a real mailto: link (the user's own mail program); a long body is copied, the link carries the subject
      var mail = el('a', { class: 'btn btn-sm btn-primary', 'data-rx-mail': r.id, text: T('rx_mail') });
      function refreshMail() { var c = cur(); var m = mailtoHref(c.to, c.subject, c.body); mail.setAttribute('href', m.href); mail.setAttribute('data-full', m.full ? '1' : '0'); return m; }
      refreshMail();
      [ed.to, ed.subject, ed.body].forEach(function (n) { if (n) n.addEventListener('input', refreshMail); });
      mail.addEventListener('click', function () {
        var c = cur(), m = refreshMail();
        if (!isEmail(c.to)) { showErr(T('rx_e_email')); }
        if (!m.full) copyText(c.body).then(function (okc) { if (api.toast) api.toast(okc ? T('rx_long_copied') : T('rx_long_copy_failed'), okc ? 'warning' : 'danger'); });
      });
      acts.appendChild(mail);
      acts.appendChild(el('button', { class: 'btn btn-sm btn-secondary', type: 'button', 'data-rx-copy': r.id, text: T('rx_copy'), onclick: function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var c = cur();
        copyText(T('rx_copy_fmt', { to: c.to || '—', subject: c.subject || '', body: c.body || '' })).then(function (okc) { if (api.toast) api.toast(okc ? T('rx_copied') : T('rx_copy_failed'), okc ? 'success' : 'danger'); });
      } }));
      if (canWrite) {
        if (draft) {
          acts.appendChild(el('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'data-rx-save': r.id, text: T('rx_save'), onclick: function (e) {
            if (e && e.preventDefault) e.preventDefault();
            err.hidden = true;
            saveDraft(r, ed, cur()).then(function (x) { if (x && x.error) showErr(x.error); else if (x) after(T('rx_saved')); });
          } }));
          acts.appendChild(el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-rx-sent': r.id, text: T('rx_sent'), onclick: function (e) {
            if (e && e.preventDefault) e.preventDefault();
            err.hidden = true;
            var c = cur();
            if (!isEmail(c.to)) { showErr(T('rx_e_email_sent')); return; }
            var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('rx_sent_title'), text: T('rx_sent_text', { to: '\u2066' + c.to + '\u2069' }), okText: T('rx_sent_ok') }) : Promise.resolve(false);
            Promise.resolve(ask).then(function (yes) {
              if (!yes) return;
              return saveDraft(r, ed, c).then(function (x) {
                if (x && x.error) { showErr(x.error); return; }
                return call(api, 'markReturnExtensionSent', r.id, null).then(function (m) {
                  if (m.error) { showErr(errText(api, m.error)); return; }
                  after(T('rx_marked_sent'));
                });
              });
            });
          } }));
        }
        acts.appendChild(el('button', { class: 'btn btn-sm btn-secondary', type: 'button', 'data-rx-decide': r.id, text: T('rx_decide'), onclick: function (e) {
          if (e && e.preventDefault) e.preventDefault(); U.rx.act[r.id] = U.rx.act[r.id] === 'decide' ? null : 'decide'; paint();
        } }));
        acts.appendChild(el('button', { class: 'btn btn-sm btn-ghost appt-danger', type: 'button', 'data-rx-cancel': r.id, text: T('rx_cancel'), onclick: function (e) {
          if (e && e.preventDefault) e.preventDefault(); U.rx.act[r.id] = U.rx.act[r.id] === 'cancel' ? null : 'cancel'; paint();
        } }));
      }
      li.appendChild(err);
      li.appendChild(acts);
      if (draft) li.appendChild(el('p', { class: 'form-hint', text: T('rx_send_hint') }));
      if (canWrite && U.rx.act[r.id] === 'decide') li.appendChild(rxDecideForm(r));
      if (canWrite && U.rx.act[r.id] === 'cancel') li.appendChild(rxCancelForm(r));
      return li;
    }
    // the edited draft → updateReturnExtension (only what changed) + the agent e-mail into the registry (behind a confirm)
    // → Promise of null (nothing to save) | {ok} | {error: text}
    function saveDraft(r, ed, c) {
      if (!ed.to) return Promise.resolve(null);
      var o = {};
      if (c.to !== (r.to_address || '')) { if (c.to && !isEmail(c.to)) return Promise.resolve({ error: T('rx_e_email') }); o.toAddress = c.to ? c.to.toLowerCase() : null; }
      if (c.subject !== r.subject) { if (!String(c.subject || '').trim()) return Promise.resolve({ error: T('rx_e_subject') }); o.subject = c.subject; }
      if (c.body !== r.body) { if (!String(c.body || '').trim()) return Promise.resolve({ error: T('rx_e_body') }); o.body = c.body; }
      var keep = ed.save && ed.save.checked && c.to && isEmail(c.to);
      var first = Object.keys(o).length ? call(api, 'updateReturnExtension', r.id, o) : Promise.resolve({ data: r, error: null });
      return first.then(function (u) {
        if (u.error) return { error: errText(api, u.error) };
        if (u.data) { r.to_address = u.data.to_address; r.subject = u.data.subject; r.body = u.data.body; }
        if (!keep) return { ok: true };
        var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('rx_keep_title'), text: T('rx_keep_text', { name: r.agent_name || '', to: '\u2066' + c.to + '\u2069' }), okText: T('rx_keep_ok') }) : Promise.resolve(false);
        return Promise.resolve(ask).then(function (yes) {
          if (!yes) return { ok: true };
          return call(api, 'saveParty', { id: r.agent_party_id, email: c.to.toLowerCase() }).then(function (pr) {
            if (pr.error) return { error: T('rx_keep_failed', { e: errText(api, pr.error) }) };
            r.agent_email = c.to.toLowerCase();
            if (api.toast) api.toast(T('rx_kept', { name: r.agent_name || '' }), 'success');
            return { ok: true };
          });
        });
      });
    }
    function rxDecideForm(r) {
      var box = el('div', { class: 'appt-er-rx-decide' });
      var out = el('select', { class: 'form-control', id: 'appt-rx-out-' + r.id });
      var o0 = el('option', { text: T('choose') }); o0.value = ''; out.appendChild(o0);
      RX_OUTCOMES.forEach(function (k) { var o = el('option', { text: T('rxo_' + k) }); o.value = k; out.appendChild(o); });
      var until = input('date', 'appt-rx-new-' + r.id, { dir: 'ltr' }); until.value = String(r.requested_until || '').slice(0, 10);
      var note = input('text', 'appt-rx-note-' + r.id, { maxlength: '1000' });
      box.appendChild(el('div', { class: 'appt-grid' }, [grp(T('rx_f_outcome'), out), grp(T('rx_f_new_date'), until, T('rx_f_new_date_hint')),
        grp(T('rx_f_note'), note, r.status === 'draft' ? T('rx_f_note_phone') : null)]));
      var err = rxErr(null);
      var go = el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-rx-decide-go': r.id, text: T('rx_decide_go') });
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var o = rxDecidePayload({ outcome: out.value, until: until.value, note: note.value }, r);
        if (o.error) { err.textContent = T(o.error); err.hidden = false; return; }
        var ask = typeof api.confirm === 'function' ? api.confirm({ title: T('rx_decide_title'),
          text: o.outcome === 'rejected' ? T('rx_decide_text_rejected') : T('rx_decide_text', { d: o.decidedUntil }), okText: T('rx_decide_ok') }) : Promise.resolve(false);
        Promise.resolve(ask).then(function (yes) {
          if (!yes) return;
          var sig = JSON.stringify(o);
          U.key['rxd' + r.id] = U.key['rxd' + r.id] && U.key['rxd' + r.id].sig === sig ? U.key['rxd' + r.id] : { sig: sig, key: uuid() };
          o.idemKey = U.key['rxd' + r.id].key;
          go.disabled = true;
          return call(api, 'decideReturnExtension', r.id, o).then(function (x) {
            go.disabled = false;
            if (x.error) { err.textContent = errText(api, x.error); err.hidden = false; return; }
            U.key['rxd' + r.id] = null; U.rx.act[r.id] = null;
            var d = x.data || {}, n = (d.updated || []).length, sk = (d.skipped || []).length;
            var text = o.outcome === 'rejected' ? T('rx_decided_rejected') : T('rx_decided', { n: n, d: o.decidedUntil }) + (sk ? ' ' + T('rx_decided_skipped', { n: sk }) : '');
            if (d.demurrage_hint) text += ' ' + T('rx_demurrage_hint');
            after(text);
          });
        });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }
    function rxCancelForm(r) {
      var box = el('div', { class: 'appt-er-rx-cancel' });
      var why = input('text', 'appt-rx-why-' + r.id, { maxlength: '500' });
      box.appendChild(grp(T('rx_f_cancel_reason'), why));
      var err = rxErr(null);
      var go = el('button', { class: 'btn btn-sm btn-ghost appt-danger', type: 'button', 'data-rx-cancel-go': r.id, text: T('rx_cancel_go') });
      go.addEventListener('click', function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var reason = String(why.value || '').trim();
        if (!reason) { err.textContent = T('rx_e_reason'); err.hidden = false; return; }
        go.disabled = true;
        call(api, 'cancelReturnExtension', r.id, reason).then(function (x) {
          go.disabled = false;
          if (x.error) { err.textContent = errText(api, x.error); err.hidden = false; return; }
          U.rx.act[r.id] = null;
          after(T('rx_cancelled'));
        });
      });
      box.appendChild(err);
      box.appendChild(el('div', { class: 'appt-actions' }, go));
      return box;
    }

    return load();
  }

  OPS.txReturn = { VERSION: 'appt-er-2', t: T,
    pure: { PROOF_STATUSES: PROOF_STATUSES, MATCH_NOTES: MATCH_NOTES, EIR_REJECT: EIR_REJECT, mediaType: mediaType, fileProblem: fileProblem,
      dateTimeState: dateTimeState, riyadhLocal: riyadhLocal, notesOf: notesOf, confPct: confPct, confTone: confTone, openProof: openProof,
      verifyPayload: verifyPayload, manualPayload: manualPayload, extractionRow: extractionRow, eirReject: eirReject,
      READ_FAIL_SAVES: READ_FAIL_SAVES, readFailSaves: readFailSaves,
      // 20261128000100
      RX_STATUSES: RX_STATUSES, RX_ACTIVE: RX_ACTIVE, RX_OUTCOMES: RX_OUTCOMES, MAILTO_MAX: MAILTO_MAX, rxActive: rxActive, isEmail: isEmail, crlf: crlf,
      mailtoHref: mailtoHref, rxPreparePayload: rxPreparePayload, rxDecidePayload: rxDecidePayload,
      // 20261224000100
      DISCHARGE_SOURCES: DISCHARGE_SOURCES, CONFIRM_KINDS: CONFIRM_KINDS, EXT_TYPES: EXT_TYPES,
      dischargePayload: dischargePayload, agentLfdPayload: agentLfdPayload, lfdTone: lfdTone,
      // 20261225000100
      CR_REASONS: CR_REASONS, RC_REASONS: RC_REASONS, MSG_CODES: MSG_CODES, openPeriodOf: openPeriodOf,
      crOpenPayload: crOpenPayload, crClosePayload: crClosePayload, rcPayload: rcPayload,
      ownersPayload: ownersPayload, socPayload: socPayload, pickupPayload: pickupPayload, tyInPayload: tyInPayload, tyPlanPayload: tyPlanPayload,
      tyOutPayload: tyOutPayload, naPayload: naPayload, TY_REASONS: TY_REASONS, ROUTE_STATES: ROUTE_STATES } };
  var MINE = [{ id: 'empty_return', order: 56, render: renderReturn }];
  var ids = MINE.map(function (s) { return s.id; });
  for (var i = OPS.txSections.length - 1; i >= 0; i--) {
    if (OPS.txSections[i] && ids.indexOf(OPS.txSections[i].id) !== -1) OPS.txSections.splice(i, 1);
  }
  MINE.forEach(function (s) { OPS.txSections.push(s); });
})();
