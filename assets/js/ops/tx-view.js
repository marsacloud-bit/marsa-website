/* =====================================================================
   The transaction in one screen, three panes (owner design 2026-12-01, docs/owner/new-tx-flow-redesign-2026-12-01.md,
   phase 1 of the plan of 2026-12-06): admin.html#txv/<id>. Owner decision 2026-12-12 (4): THE transaction screen —
   every link of the app opens it; the old page (#tx/<id>, unchanged) stays reachable as «عرض كامل». The old page's
   actions are here too, through admin.js OPS.txTools (its dialogs, wrapped, never copied): «تعديل البيانات», «⋯ المزيد»
   (tracking code, cancel), «تصحيح المرحلة…» (+ «تجاوز المستندات» for the senior roles), the documents' «تصنيف» / «⋯»
   (show to the client, new version, void) and «إظهار الملغاة», the upload options, and the folded «بيانات المعاملة» /
   «الحاويات وإرجاع الفارغ» / «سجل الأحداث» (admin.js txvOnly sections). An alert / Today link (MarsaOps.pendingFocus)
   opens the step that holds its section. A detail-only view: routable, never a menu item (nav: false).
     - right:  the stages of the transaction (the owner steps of its stage set, from tx_lifecycle), one list only, with a
               state colour each (done / current / waiting / skipped / needs review); a click shows that stage in the middle;
     - middle: the chosen stage (the current one first): what moved it here and when, the existing parts of the old page
               that belong to it (the draft approval, the declaration reading, the appointment cards, the empty return,
               the invoices… — the same txSections, mounted as they are through OPS.txHost), and ONE main button;
     - left:   the transaction's files and what has been read, under one «أسقط أي مستند هنا» box. Phase 1 reads nothing
               on a drop (no AI cost): the type is guessed from the file name and the staff confirm it before saving; the
               saved file marks its stage «تحتاج مراجعة» with the link to its reader. G5 (owner decision 2026-12-14): when the
               inbox queue is loaded and the person has msgTriage at the branch, a plain drop goes through the inbox
               reading (MarsaInboxQueue: the server classifies, never read twice) and is attached here (inboxConfirm,
               mode attach); the name guess + type picker stays the fallback.
   «مسودة» is not shown as a stage: the approval of a draft is an action inside «جديدة» (owner, 3 Dec 2026).
   No database change; every write goes through the existing RPCs (setTransactionStatus, uploadDocument).
   Phase 3 (20261216011100): the stage's checklist «الإجراءات» under the stage note — per-item questions answered with
   button groups (answerTxAction), a status per item computed by the server (tx_actions: done / todo / open / late /
   archive), unfinished items of earlier stages carried on top of the current stage, a receipt uploaded through this
   screen's drop box and attached to the answer. Only the checklist block is redrawn after an answer.
   The three panes are built once; a stage click redraws the steps and the middle only, so the drop log, a file being
   saved and its type picker are never lost. A section's own refresh (after a save) reloads the transaction and keeps
   the chosen stage, the marks and the files pane.
   ===================================================================== */
(function () {
  'use strict';
  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  // the internal stages (transactions.operational_status) → the parts of the old page that belong to them
  var SECTIONS_OF = {
    new: ['draft_approval', 'completeness', 'checklist', 'shipment_docs', 'bls'],
    in_progress: ['draft_approval', 'completeness', 'checklist', 'shipment_docs', 'bls'],
    // + the invoice search state at «نشطة» (20261217000100); + the fee invoices «فواتير وسدادات» (20261218000100, ops/fee-reader.js)
    customs_declaration: ['declaration_reading', 'declarations', 'storage', 'fee-invoices', 'fin-pay-docs', 'bill-invoices'],
    appointment: ['readiness', 'appointment_cards', 'appointments', 'driver_classify', 'carrier_order', 'empty_return', 'tx_containers'],
    transport: ['readiness', 'appointment_cards', 'trips', 'movements', 'driver_classify', 'empty_return', 'tx_containers'],
    empty_return: ['empty_return', 'containers', 'tx_containers'],
    operationally_complete: ['empty_return', 'bill-invoices', 'fin-payments', 'fin-costs'],
    under_billing: ['bill-invoices', 'fin-payments', 'fin-costs'],
    billed: ['bill-invoices', 'fin-payments', 'fin-margin'],
    collection: ['bill-invoices', 'fin-payments', 'fin-margin'],
    closed: ['fin-margin', 'exceptions']
  };
  // always at the foot of the middle pane, folded (mounted when opened)
  // (+ the screen's own data / containers / log, admin.js txvOnly sections, owner decision 2026-12-12 (4))
  var MORE_SECTIONS = ['tx_data', 'containers', 'tx_containers', 'msg-thread', 'exceptions', 'tx_log', 'audit-trail'];
  var UP_SOURCES = ['upload', 'staff_scan', 'email', 'whatsapp'];   // the upload options (the old page's «المصدر»)
  // a document kind → the internal stage it belongs to (the step that holds that stage gets the «تحتاج مراجعة» mark)
  var STAGE_OF_KIND = {
    bill_of_lading: 'new', commercial_invoice: 'new', packing_list: 'new', delivery_order: 'new',
    customs_declaration: 'customs_declaration', saber_certificate: 'customs_declaration', certificate_of_origin: 'customs_declaration',
    appointment: 'appointment', container_delivery_eir: 'transport',
    empty_return_receipt: 'empty_return', empty_return_note: 'empty_return', operator_invoice: 'under_billing',
    fee_invoice: 'customs_declaration'   // 20261218000100: a fee invoice is read at «نشطة»
  };
  // the kinds offered when a file is dropped (all valid documents.kind values)
  var KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'delivery_order', 'appointment',
    'container_delivery_eir', 'empty_return_receipt', 'fee_invoice', 'operator_invoice', 'certificate_of_origin', 'saber_certificate', 'other'];
  // who may move a transaction INTO a stage by hand (mirror of public.set_transaction_status: admin.js STATUS_ROLES);
  // the button is shown to everyone, enabled only for these roles at the transaction's branch (the server decides anyway)
  var OPS_W = ['clearance_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];
  var FIN = ['accountant', 'accounts_manager', 'admin'];
  var MOVE_ROLES = { in_progress: OPS_W, operationally_complete: OPS_W, under_billing: FIN, billed: FIN, collection: FIN,
    closed: ['accounts_manager', 'supervisor', 'admin'] };
  var MAX_FILE = 25 * 1024 * 1024, MAX_DROP = 10;
  var ACT_TTL = 10 * 60 * 1000;   // a checklist receipt request older than this is not attached to a dropped file
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /* ---------------- pure helpers (tested) ---------------- */
  // the owner steps as the right pane shows them: {code, label, state: done|current|todo|skipped, stages, reached_at, detail}
  function stepsOf(lc, isEn) {
    var steps = lc && Array.isArray(lc.steps) ? lc.steps : [];
    return steps.map(function (s) {
      return { code: s.code, label: (isEn && s.label_en) || s.label_ar || s.code, state: s.state || 'todo', stages: Array.isArray(s.stages) ? s.stages.slice() : [],
        reached_at: s.reached_at || null, auto: !!s.auto, cause: s.cause || null,
        detail: s.detail ? ((isEn && s.detail.label_en) || s.detail.label_ar || s.detail.code || null) : null };
    });
  }
  // the current step, or null when none is current (never guessed: a wrong «finished» would mislead)
  function currentStep(steps) { for (var i = 0; i < steps.length; i++) if (steps[i].state === 'current') return steps[i]; return null; }
  // a step's title: its label, + « — detail» only when the detail says something new — not the label again
  // («جديدة — جديدة») and not the name of another owner step («تحت الفوترة — منتهية تشغيليًا» when a step is called so);
  // the same rule as supa.js stgRuleLabel (det !== lbl), compared trimmed
  function stepTitle(step, steps, withDetail) {
    if (!step) return '';
    var lbl = String(step.label || '').trim(), det = withDetail && step.detail ? String(step.detail).trim() : '';
    if (!det || det === lbl) return lbl;
    for (var i = 0; i < (steps || []).length; i++) if (String(steps[i].label || '').trim() === det) return lbl;
    return lbl + ' — ' + det;
  }
  // the header's ONE status line (client feedback 2026-12-15: «قديمة أو جديدة؟»): cancelled › draft › «المرحلة: X» › the
  // internal stage. → {tone, key, vars} (key an i18n key) or {tone, text} (the internal stage's own label) or null
  function headStatus(tx, steps, labelFn) {
    if (!tx) return null;
    if (tx.cancelled_at) return { tone: 'danger', key: 'txv_cancelled' };
    if (tx.is_draft) return { tone: 'warning', key: 'txv_status_draft' };
    var cur = currentStep(steps || []);
    if (cur) return { tone: 'brand', key: 'txv_status_stage', vars: { stage: String(cur.label || '').trim() } };
    if (labelFn && tx.operational_status) return { tone: 'neutral', text: labelFn('operational_status', tx.operational_status) };
    return null;
  }
  function stepOfStage(steps, stage) { for (var i = 0; i < steps.length; i++) if (steps[i].stages.indexOf(stage) !== -1) return steps[i]; return null; }
  // the parts of the old page for a list of internal stages: the union of their parts, in order, each once, only registered ones
  function sectionsForStages(stages, registered) {
    var out = [], has = {};
    (registered || []).forEach(function (s) { if (s && s.id) has[s.id] = true; });
    (stages || []).forEach(function (st) {
      (SECTIONS_OF[st] || []).forEach(function (id) { if (has[id] && out.indexOf(id) === -1) out.push(id); });
    });
    return out;
  }
  function sectionsFor(step, registered) { return sectionsForStages(step ? step.stages : [], registered); }
  // the invoices part renders nothing without finance read at the transaction branch: not mounted then (no empty slot)
  function forViewer(ids, api, tx) {
    var fin = !!(api && typeof api.can === 'function' && tx && api.can('finRead', tx.branch_id));
    return fin ? ids : ids.filter(function (id) { return id !== 'bill-invoices'; });
  }
  // the one main action of the current step:
  //   {kind:'approve'} draft · {kind:'move', to, label} the next stage is moved by hand · {kind:'link', href, key} the
  //   reading that moves it · {kind:'focus', stage, section, key} an action shown in a step · {kind:'none', why}
  function nextAction(tx, lc, steps) {
    if (!tx || tx.cancelled_at || (lc && lc.cancelled)) return { kind: 'none', why: 'cancelled' };
    if (tx.is_draft) return { kind: 'approve' };
    if (!lc) return { kind: 'none', why: 'unknown' };
    var next = lc.next;
    if (!next || !next.code) return { kind: 'none', why: 'last' };
    var to = stepOfStage(steps, next.code), cur = currentStep(steps);
    // «تحت الفوترة», «متابعة التحصيل» and «مغلقة» are always moved by hand (owner, 20 Nov 2026 / 1 Dec 2026), whatever
    // the server says
    var manual = !!next.manual || ['in_progress', 'under_billing', 'collection', 'closed'].indexOf(next.code) !== -1;
    if (manual) {
      var inside = !!(to && cur && to.code === cur.code);
      // inside the current step the step's own name would mislead («انتقل إلى «متابعة التحصيل»» while closing it): the
      // internal stage's label is used there; closing has its own words
      var st = (lc.stages || []).filter(function (x) { return x && x.code === next.code; })[0];
      var stLabel = st ? (st.label_ar || st.code) : next.code;
      return { kind: 'move', to: next.code, label: inside ? stLabel : (to ? to.label : next.code), inside: inside, close: next.code === 'closed',
        roles: MOVE_ROLES[next.code] || OPS_W, docs: next.docs_missing || [] };
    }
    var id = encodeURIComponent(tx.id);
    if (next.code === 'customs_declaration') return { kind: 'link', href: 'ocr.html#decl-tx=' + id, key: 'txv_go_decl' };
    if (next.code === 'appointment' || next.code === 'transport') return { kind: 'link', href: 'ocr.html#appt-tx=' + id, key: 'txv_go_appt' };
    if (next.code === 'empty_return') return { kind: 'focus', stage: 'empty_return', section: 'empty_return', key: 'txv_go_return' };
    if (next.code === 'billed') return { kind: 'focus', stage: 'under_billing', section: 'bill-invoices', key: 'txv_go_bill' };
    return { kind: 'none', why: 'auto' };
  }
  // the main button of a draft, by the step its approval card is at (ops/tx-draft.js draftView().stage; UI/UX audit):
  //   await_decl → «اقرأ البيان التحضيري» (link) · await_match / ready → «اعتمد المعاملة» (owner decision 2026-12-12 (5):
  //   the card matches the saved readings in place, so the button focuses the card's own confirmation box / approve and
  //   never leaves the page or approves by itself) · approval not possible for this user → a disabled button with the reason in words. Never a
  //   primary «اعتماد» that only scrolls. {kind: 'link'|'approve'|'blocked'|'open', key, href?, why: [keys], confirm?}
  function approveStep(a, mayWrite, txId) {
    var D = Ops.txDraft && Ops.txDraft.pure;
    if (!D || !a) return { kind: 'open', key: 'txv_approve_open', why: ['txv_approve_hint'] };
    var v = D.draftView(a);
    if (v.stage === 'await_decl') {
      return mayWrite ? { kind: 'link', key: 'txv_appr_read', href: D.uploadLink(txId), why: ['txv_appr_why_decl', 'txv_leaves_page'] }
        : { kind: 'blocked', key: 'txv_approve', why: ['txv_appr_why_decl', 'txv_appr_role'] };
    }
    if (v.stage === 'await_match') {
      var ext = a.declaration_approval && a.declaration_approval.extraction_id;
      // the detailed page (D.matchLink(txId, ext)) stays a small link inside the card
      return mayWrite ? { kind: 'approve', key: 'txv_approve', confirm: null, why: ['txv_appr_inline'], detail: D.matchLink(txId, ext) }
        : { kind: 'blocked', key: 'txv_approve', why: ['txv_appr_why_match', 'txv_appr_role'] };
    }
    if (v.stage === 'ready') {
      return mayWrite ? { kind: 'approve', key: 'txv_approve', confirm: !!v.needConfirm, why: [v.needConfirm ? 'txv_appr_diff' : 'txv_appr_ready'] }
        : { kind: 'blocked', key: 'txv_approve', why: ['txv_appr_role'] };
    }
    return { kind: 'open', key: 'txv_approve_open', why: ['txv_approve_hint'] };
  }
  // the step that shows a section (an alert / Today link: MarsaOps.pendingFocus): the shown step when it holds it, else the
  // first step that does; null when the section is only in the folded «المزيد» (or unknown)
  function stepForSection(steps, sid, shownCode, registered) {
    var holds = function (s) { return !!s && sectionsForStages(s.stages, registered).indexOf(sid) !== -1; };
    var list = steps || [], shown = null;
    list.forEach(function (s) { if (s.code === shownCode) shown = s; });
    if (holds(shown)) return shown.code;
    for (var i = 0; i < list.length; i++) if (holds(list[i])) return list[i].code;
    return null;
  }
  // a first guess from the file name (no reading, no cost): «BL», «invoice», «packing», «بيان»…
  function kindFromName(name) {
    var n = String(name || '').toLowerCase();
    if (/\b(b\s*\/?\s*l|bol|bill[\s_-]*of[\s_-]*lading)\b|بوليص/.test(n)) return 'bill_of_lading';
    if (/packing|بيان[\s_-]*التعبئة|تعبئة/.test(n)) return 'packing_list';
    // 20261218000100: a fee invoice (SADAD / port / discharge / extension), before the generic invoice rule; a declaration
    // («بيان … ميناء جدة») or a payment receipt / proof («إيصال سداد», «إثبات سداد») is never guessed as one
    if (!/declaration|بيان|receipt|proof|إيصال|ايصال|إثبات|اثبات/.test(n)
        && /sadad|(^|[^a-z])(port|discharge|extension|demurrage)([^a-z]|$)|سداد|موانئ|ميناء|تمديد|تفريغ/.test(n)) return 'fee_invoice';
    if (/\binv(oice)?\b|commercial|فاتور/.test(n)) return 'commercial_invoice';
    if (/declaration|بيان/.test(n)) return 'customs_declaration';
    if (/appointment|tasto|موعد/.test(n)) return 'appointment';
    if (/\beir\b|empty|فارغ/.test(n)) return 'empty_return_receipt';
    return null;
  }

  // the checklist (tx_actions, 20261216011100): an item's status → its colour tone and sign (colour never alone)
  var ACT_TONE = { done: 'success', open: 'warning', late: 'danger', todo: 'neutral', archive: 'neutral' };
  function actTone(status) { return ACT_TONE[status] || 'neutral'; }
  function actSign(status) { return status === 'done' ? '✓' : status === 'open' || status === 'late' ? '!' : ''; }
  // the questions shown for an item (the server marks the ones hidden by after / show_if)
  function visibleQuestions(item) {
    return (item && Array.isArray(item.questions) ? item.questions : []).filter(function (q) { return q && q.visible !== false; });
  }
  // the items of the shown step: {carry: unfinished items (open / late) of earlier steps — only when the shown step is the
  // current one, in step order —, own: the shown step's items}; each list by sort
  function actsForView(items, steps, shownCode, isCur) {
    var order = {};
    (steps || []).forEach(function (s, i) { if (s && s.code) order[s.code] = i; });
    var bySort = function (a, b) { return ((a.sort || 0) - (b.sort || 0)) || String(a.code || '').localeCompare(String(b.code || '')); };
    var list = Array.isArray(items) ? items.filter(Boolean) : [];
    var own = list.filter(function (it) { return it.step_code === shownCode; }).sort(bySort);
    var carry = !isCur ? [] : list.filter(function (it) {
      if (it.step_code === shownCode || (it.status !== 'open' && it.status !== 'late')) return false;
      var i = order[it.step_code], j = order[shownCode];
      return i != null && j != null ? i < j : it.step_state === 'done';
    }).sort(function (a, b) { return ((order[a.step_code] || 0) - (order[b.step_code] || 0)) || bySort(a, b); });
    return { carry: carry, own: own };
  }
  // the status words of an item: {tone, sign, key, vars}
  function actStatus(item) {
    var st = item && item.status;
    var key = st === 'done' ? 'txv_act_done' : st === 'late' ? 'txv_act_late' : st === 'open' ? 'txv_act_open' : st === 'archive' ? 'txv_act_archive' : 'txv_act_todo';
    var n = item && item.days_open != null ? Number(item.days_open) : null;
    return { tone: actTone(st), sign: actSign(st), key: key, vars: st === 'late' ? { n: n == null || isNaN(n) ? 0 : n } : null };
  }
  // the newest answer of the visible questions (the «by whom · when» line), or null
  function lastAnswer(item) {
    var best = null;
    visibleQuestions(item).forEach(function (q) {
      var a = q.answer;
      if (a && a.at && (!best || String(a.at) > String(best.at))) best = a;
    });
    return best;
  }
  // the document attached to an item (a receipt on an answer, else the proof document), or null
  function actDocId(item) {
    var qs = item && Array.isArray(item.questions) ? item.questions : [];
    for (var i = qs.length - 1; i >= 0; i--) if (qs[i] && qs[i].answer && qs[i].answer.document_id) return qs[i].answer.document_id;
    return (item && item.proof_document_id) || null;
  }
  // where an uploaded receipt is attached: the last visible question offering «yes» (paid / arrived…), else the last
  // visible question; the value kept is its current answer, else «yes» (or its first «done» value)
  function receiptTarget(item) {
    var qs = visibleQuestions(item), pick = null;
    var has = function (q, v) { return (q.options || []).some(function (o) { return o && o.value === v; }); };
    qs.forEach(function (q) { if (has(q, 'yes')) pick = q; });
    if (!pick) pick = qs.length ? qs[qs.length - 1] : null;
    if (!pick) return null;
    var value = pick.answer && pick.answer.value ? pick.answer.value
      : has(pick, 'yes') ? 'yes' : (Array.isArray(pick.done) && pick.done.length ? pick.done[0] : (pick.options && pick.options[0] ? pick.options[0].value : null));
    return value ? { question: pick.key, value: value } : null;
  }

  /* ---------------- the view ---------------- */
  // «⋯ المزيد» and the documents' «⋯» are plain <details>: an outside click or Escape closes the open one (installed once,
  // for the whole page; a no-op when no menu is open)
  var MENU_SEL = 'details.txv-menu[open]';
  function menusInstall() {
    if (typeof document === 'undefined' || !document.addEventListener || menusInstall.done) return;
    menusInstall.done = true;
    document.addEventListener('click', function (e) {
      var open = document.querySelectorAll ? document.querySelectorAll(MENU_SEL) : [];
      Array.prototype.forEach.call(open, function (m) { if (!(e && e.target && m.contains && m.contains(e.target))) m.open = false; });
    }, true);
    document.addEventListener('keydown', function (e) {
      if (!e || (e.key !== 'Escape' && e.key !== 'Esc')) return;
      var open = document.querySelectorAll ? document.querySelectorAll(MENU_SEL) : [];
      Array.prototype.forEach.call(open, function (m) {
        m.open = false;
        var s0 = m.querySelector && m.querySelector('summary');
        if (s0 && m.contains(document.activeElement)) { try { s0.focus(); } catch (x) { /* noop */ } }
      });
    });
  }

  function render(root, api, param) {
    menusInstall();
    var U = Ops.ui;
    if (!U) { var d0 = document.createElement('div'); d0.className = 'alert alert-danger'; d0.textContent = 'MarsaOps.ui missing'; root.appendChild(d0); return; }
    var el = U.el, t = U.t, sc = U.scope(root), M = api.MarsaApi || window.MarsaApi;
    var isEn = typeof api.isEn === 'function' ? api.isEn() : false;
    U.clear(root);
    root.classList.add('ops-view', 'txv');
    var id = String(param || '').trim();
    if (!UUID.test(id)) { root.appendChild(U.alertBox('warning', t('txv_bad_id'))); return; }
    var S = { tx: null, lc: null, lcError: null, steps: [], docs: [], allDocs: [], showVoided: false, shown: null, marks: {}, reads: null, busy: false, pendingKind: null,
      acts: null, actsError: null, actBusy: null, pendingAct: null, actFocus: null, focus: null };
    var host = Ops.txHost;
    var P = {};   // the persistent nodes: head, steps pane, main pane, files pane (+ its parts)

    U.loadingInto(root);
    return fetchTx().then(function (ok) {
      if (!sc.alive()) return;
      U.doneLoading(root);
      if (!ok) return;
      var cur = currentStep(S.steps);
      S.shown = cur ? cur.code : null;
      takeFocus();
      build();
      loadDocs();
      showFocus();
    });
    // the old page's dialogs (admin.js OPS.txTools); null when the host page has none (the screen then only reads)
    function tools() { var T0 = Ops.txTools; return T0 && typeof T0.prime === 'function' ? T0 : null; }
    function prime() { var T0 = tools(); if (T0 && S.tx) T0.prime(S.tx, S.allDocs); }
    // an alert / Today link asked for a section of this transaction: the step that holds it is shown first; the
    // empty-return block reads the same note itself (tx-return.js) — it stays for it
    function takeFocus() {
      var pf = Ops.pendingFocus;
      if (!pf || pf.tx !== id || !pf.section) return;
      var sid = String(pf.section).replace(/[^a-z0-9_-]/gi, '');
      if (sid !== 'empty_return') Ops.pendingFocus = null;
      if (!sid) return;
      var code = stepForSection(S.steps, sid, S.shown, Ops.txSections);
      if (code) S.shown = code;
      S.focus = sid;
    }
    function showFocus() {
      var sid = S.focus; S.focus = null;
      if (!sid || !P.main) return;
      var node = P.main.querySelector('[data-section="' + sid + '"]');
      if (!node && P.more && MORE_SECTIONS.indexOf(sid) !== -1) { P.more.open = true; mountMore(); node = P.main.querySelector('[data-section="' + sid + '"]'); }
      if (!node) return;
      setTimeout(function () {
        if (!sc.alive()) return;
        node.classList.add('is-focus-target');
        try { if (node.scrollIntoView) node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* old browsers */ }
        setTimeout(function () { node.classList.remove('is-focus-target'); }, 2500);
      }, 120);
    }

    // the transaction + its lifecycle; false when the transaction itself cannot be shown (the error is on screen)
    function fetchTx() {
      return Promise.all([U.call(api, 'getTransaction', id), U.call(api, 'txLifecycle', id), U.call(api, 'txActions', id)]).then(function (res) {
        if (!sc.alive()) return false;
        var r = res[0];
        if (r.error) { U.clear(root); root.appendChild(U.errorState(api, r.error, function () { render(root, api, param); })); return false; }
        if (!r.data) { U.clear(root); root.appendChild(U.alertBox('warning', t('txv_not_found'))); return false; }
        S.tx = r.data;
        var l = res[1];
        S.lcError = l && l.error ? l.error : null;
        S.lc = l && !l.error ? l.data : null;   // a failed reload never keeps stale steps (the same move would be offered again)
        S.steps = stepsOf(S.lc, isEn);
        takeActs(res[2]);
        prime();
        return true;
      });
    }
    // the checklist answer of tx_actions / answer_tx_action; an API without the checklist shows no block (no error)
    function takeActs(a) {
      var code = a && a.error ? U.errCode(a.error) : null;
      S.actsError = a && a.error && code !== 'MRS_UNAVAILABLE' ? a.error : null;
      S.acts = a && !a.error && a.data && Array.isArray(a.data.items) ? a.data : null;
    }
    // the checklist alone (retry, after a plain upload): the stage and its mounted sections stay
    function loadActs() {
      return U.call(api, 'txActions', id).then(function (a) {
        if (!sc.alive()) return;
        takeActs(a);
        drawActs();
      });
    }
    function canWrite() {
      if (!S.tx || S.tx.cancelled_at) return false;
      // the old page's rule: an ops writer of the transaction's branch (canAt(t.branch_id, R.opsWriter))
      return typeof api.can === 'function' ? !!api.can('opsWriter', S.tx.branch_id || undefined) : false;
    }
    // uploading a document: the old page's «إضافة مستند آخر» rule — the staff of the transaction's branch (R.staff, the
    // same as txTools.canDocs), never on a cancelled transaction; edit / token / cancel / stage keep canWrite()
    function canUpload() {
      if (!S.tx || S.tx.cancelled_at) return false;
      return typeof api.can === 'function' ? !!api.can('staff', S.tx.branch_id || undefined) : false;
    }

    function build() {
      U.clear(root);
      P.head = el('header', { class: 'app-card txv-head' });
      P.steps = el('aside', { class: 'app-card txv-pane txv-pane-steps' });
      P.main = el('main', { class: 'app-card txv-pane txv-pane-main', 'aria-live': 'polite' });
      P.docs = buildDocs();
      root.appendChild(P.head);
      root.appendChild(el('div', { class: 'txv-grid' }, [P.steps, P.main, P.docs]));
      drawHead(); drawSteps(); drawMiddle();
    }
    // a section saved something (its api.refresh): reload, keep the chosen stage / marks / files pane, re-mount the middle
    function refresh() {
      if (!sc.alive()) return;
      S.pendingAct = null;   // a pending checklist receipt does not survive a reload
      return fetchTx().then(function (ok) {
        if (!ok || !sc.alive()) return;
        if (!S.steps.some(function (s) { return s.code === S.shown; })) { var c = currentStep(S.steps); S.shown = c ? c.code : null; }
        drawHead(); drawSteps(); drawMiddle(); loadDocs();
      });
    }

    function drawHead() {
      var tx = S.tx;
      U.clear(P.head);
      var pills = [];
      // one plain status line (owner 2026-12-15): no «جديدة — جديدة» + a second «بانتظار الاعتماد» pill (key txv_draft_pending kept)
      var hs = headStatus(tx, S.steps, api.label);
      if (hs) pills.push(U.pill(hs.tone, hs.key ? t(hs.key, hs.vars) : hs.text));
      // entered after the fact («إدخال المعاملات المنتهية» / the legacy import): tx_actions says so (is_archive is not API-readable)
      if (S.acts && S.acts.is_archive) pills.push(U.pill('neutral', t('txv_from_archive')));
      var sub = [tx.clients ? tx.clients.name_ar : null, tx.branches ? tx.branches.name_ar : null,
        api.label && tx.operation ? api.label('direction', tx.operation) : null].filter(Boolean).join(' · ');
      if (tx.transaction_type === 're_export' && api.label) pills.push(U.pill('warning', api.label('transaction_type', 're_export')));
      if (tx.created_at) sub += (sub ? ' · ' : '') + t('txv_created', { date: U.fmtDate(tx.created_at, false, api) });
      var T0 = tools();
      var back = el('a', { class: 'btn btn-sm btn-ghost txv-back', href: T0 && typeof T0.backHref === 'function' ? T0.backHref() : '#transactions', 'data-act': 'txv-back', text: t('txv_back_register') });
      P.head.appendChild(el('div', { class: 'txv-head-main' }, [back, el('h2', { class: 'txv-title' }, [t('txv_title') + ' ', U.ltr(tx.ref)]), el('span', { class: 'txv-pills' }, pills)]));
      P.head.appendChild(el('p', { class: 'txv-sub text-sm text-muted', text: sub }));
      var acts = [];
      // the old page's «تعديل البيانات» (an ops writer of the transaction's branch; never on a cancelled one)
      if (T0 && canWrite()) acts.push(U.btn(t('txv_edit'), 'btn-secondary', function () { prime(); T0.edit(id, refresh); }, { 'data-act': 'txv-edit' }));
      var menu = headMenu(T0);
      if (menu) acts.push(menu);
      // «عرض كامل»: the old page, a small secondary link (owner decision 2026-12-12 (4))
      acts.push(el('a', { class: 'btn btn-sm btn-ghost txv-full', href: '#tx/' + tx.id, 'data-act': 'txv-full', text: t('txv_full_view') }));
      P.head.appendChild(el('div', { class: 'txv-head-actions' }, acts));
    }
    // «⋯ المزيد»: the rare actions of the old page's header — the tracking code, the cancel (its own rules and blocked reasons)
    function headMenu(T0) {
      var items = [];
      if (T0 && canWrite()) items.push(U.btn(t('txv_token'), 'btn-ghost', function () { closeMenu(); prime(); T0.token(id, refresh); }, { 'data-act': 'txv-token' }));
      var LX = Ops.legacyTx;
      if (LX && typeof LX.cancelControl === 'function' && S.tx && !S.tx.cancelled_at) {
        var cc = null;
        try { cc = LX.cancelControl(S.tx, cancelApi()); } catch (e) { cc = null; }
        if (cc) items.push(cc);
      }
      if (!items.length) return null;
      var det = el('details', { class: 'txv-menu' }, [el('summary', { class: 'btn btn-sm btn-ghost', 'data-act': 'txv-menu', text: '⋯ ' + t('txv_more_menu') }),
        el('div', { class: 'txv-menu-list', role: 'group', 'aria-label': t('txv_more_menu') }, items)]);
      P.menu = det;
      return det;
    }
    function closeMenu() { if (P.menu) P.menu.open = false; }
    // the cancel dialog refreshes this screen, not the whole route
    function cancelApi() {
      var c = {};
      Object.keys(api).forEach(function (k) { c[k] = api[k]; });
      c.refresh = function () { closeMenu(); refresh(); };
      return c;
    }

    /* ---- right: the stages ---- */
    function drawSteps() {
      U.clear(P.steps);
      var ol = el('ol', { class: 'txv-steps', 'aria-label': t('txv_steps_aria') });
      S.steps.forEach(function (s) {
        var mark = S.marks[s.code];
        var warn = s.state !== 'skipped' && (mark || (s.state === 'current' && S.tx.is_draft));
        var st = warn ? 'warn' : s.state;
        var dot = el('span', { class: 'txv-dot txv-dot-' + st, 'aria-hidden': 'true', text: st === 'done' ? '✓' : st === 'warn' ? '!' : '' });
        var small = s.state === 'current' ? t('txv_now') : s.state === 'done' && s.reached_at ? U.fmtDate(s.reached_at, false, api) : s.state === 'skipped' ? t('txv_skipped') : '';
        // the current stage is marked (CSS: a side bar + bold); every other one only opens for viewing — said in its title
        var isNow = s.state === 'current';
        var b = el('button', { type: 'button', class: 'txv-step' + (S.shown === s.code ? ' is-shown' : ''), 'data-step': s.code,
          'aria-current': isNow ? 'step' : null, 'aria-pressed': String(S.shown === s.code),
          title: isNow ? null : t('txv_view_only') },
          [dot, el('span', { class: 'txv-step-name', text: s.label }), mark ? el('span', { class: 'sr-only', text: t('txv_needs_review') }) : null,
            isNow ? null : el('span', { class: 'sr-only', text: ' — ' + t('txv_view_only') }), small ? el('small', { text: small }) : null]);
        b.addEventListener('click', function () { if (S.shown === s.code) return; S.shown = s.code; drawSteps(); drawMiddle(); });
        ol.appendChild(el('li', { class: 'txv-step-li is-' + s.state }, [b]));
      });
      if (!S.steps.length) ol.appendChild(el('li', { class: 'text-sm text-muted', text: t('txv_no_steps') }));
      P.steps.appendChild(ol);
      // the «stages come from the settings» note is no longer shown to staff (UI/UX audit: jargon); key txv_steps_note kept
    }

    /* ---- middle: the chosen stage ---- */
    function hooks() {
      return {
        refresh: refresh,
        reveal: function (node) {
          if (!node) return false;
          var fold = node.closest ? node.closest('details') : null;
          if (fold && !fold.open) fold.open = true;
          try { if (node.scrollIntoView) node.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browsers */ }
          return true;
        },
        // the checklist's «رفع»: this screen's drop box, with the kind preset for the next file
        uploadShortcut: function (kind) {
          S.pendingAct = null;
          S.pendingKind = KINDS.indexOf(kind) !== -1 ? kind : null;
          if (P.zone) { try { P.zone.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browsers */ } }
          if (P.input && !P.input.disabled) { try { P.input.click(); } catch (e) { /* blocked */ } }
        },
        // the checklist's «تصنيف»: the old page's classification dialog, here (the documents and the checklist reload)
        classifyShortcut: function (docId) {
          var T0 = tools();
          if (!T0 || !docId || !S.tx || !T0.canDocs(S.tx)) { U.toast(api, t('txv_classify_old'), 'info'); return; }
          prime(); T0.docClassify(id, docId, docsChanged);
        }
      };
    }
    function drawMiddle() {
      U.clear(P.main);
      P.markBox = null;
      P.actBox = null;
      S.pendingAct = null;   // a pending checklist receipt belongs to the stage it was asked on
      var step = null;
      S.steps.forEach(function (s) { if (s.code === S.shown) step = s; });
      if (S.tx.cancelled_at) {
        // the old page's banner (date, reason, frozen) when tx-legacy.js is loaded
        var LXc = Ops.legacyTx, ban = null;
        if (LXc && typeof LXc.cancelledBanner === 'function') { try { ban = LXc.cancelledBanner(S.tx, api); } catch (e) { ban = null; } }
        P.main.appendChild(ban || U.alertBox('danger', t('txv_cancelled_note')));
      }
      P.more = null;
      if (!step) {
        // the stages could not be read: say so (with a retry), and still show the parts of the transaction's own stage
        if (S.lcError || !S.steps.length) {
          P.main.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, [el('span', { text: t('txv_no_steps') + ' ' }),
            U.btn(t('txv_retry'), 'btn-secondary', function () { refresh(); }, { 'data-act': 'txv-retry' })]));
        }
        var own = forViewer(sectionsForStages([S.tx.operational_status], Ops.txSections), api, S.tx);
        var box0 = el('div', { class: 'txv-sections' });
        P.main.appendChild(box0);
        if (host && typeof host.mount === 'function' && own.length) host.mount(box0, own, S.tx, hooks());
        if (S.tx.is_draft && !S.tx.cancelled_at) P.main.appendChild(drawNext());
        return;
      }
      var cur = currentStep(S.steps), isCur = !!(cur && cur.code === step.code);
      // another stage opened for viewing: say so once, with the way back to the current one (the transaction is not moved)
      if (cur && !isCur) {
        P.main.appendChild(el('div', { class: 'alert alert-info txv-viewing', role: 'status' }, [
          el('span', { text: t('txv_viewing', { shown: step.label, cur: cur.label }) + ' ' }),
          U.btn(t('txv_back_current'), 'btn-ghost', function () { S.shown = cur.code; drawSteps(); drawMiddle(); }, { 'data-act': 'txv-back-current' })]));
      }
      P.main.appendChild(el('h3', { class: 'txv-stage-title', text: stepTitle(step, S.steps, isCur) }));
      var line = isCur ? (step.reached_at ? t('txv_since', { date: U.fmtDate(step.reached_at, false, api) }) : t('txv_now_here'))
        : step.state === 'done' ? (step.reached_at ? t('txv_done_at', { date: U.fmtDate(step.reached_at, false, api) }) : t('txv_done'))
          : step.state === 'skipped' ? t('txv_skipped_long') : t('txv_waiting');
      if (step.cause && (isCur || step.state === 'done')) {
        var cz = t('txv_cause_' + step.cause);
        if (cz !== 'txv_cause_' + step.cause) line += ' · ' + cz;
      }
      P.main.appendChild(el('p', { class: 'txv-stage-sub text-sm text-muted', text: line }));
      P.markBox = el('div', { class: 'txv-markbox' });
      P.main.appendChild(P.markBox);
      drawMark();
      // the stage's checklist «الإجراءات» (redrawn alone after an answer)
      P.actBox = el('section', { class: 'txv-acts', 'aria-label': t('txv_act_title') });
      P.main.appendChild(P.actBox);
      drawActs();
      // the parts of the old page that belong to this stage, mounted as they are
      var ids = forViewer(sectionsFor(step, Ops.txSections), api, S.tx);
      var box = el('div', { class: 'txv-sections' });
      P.main.appendChild(box);
      if (host && typeof host.mount === 'function' && ids.length) host.mount(box, ids, S.tx, hooks());
      else if (!ids.length) box.appendChild(el('p', { class: 'text-sm text-muted', text: t('txv_no_parts') }));
      // the rest, folded
      var reg = {};
      (Ops.txSections || []).forEach(function (x) { if (x && x.id) reg[x.id] = true; });
      var rest = MORE_SECTIONS.filter(function (x) { return reg[x] && ids.indexOf(x) === -1; });
      if (rest.length) {
        var more = el('details', { class: 'txv-more' }, [el('summary', { text: t('txv_more') })]);
        var moreBox = el('div', { class: 'txv-sections' });
        more.appendChild(moreBox);
        P.more = more; P.moreBox = moreBox; P.moreIds = rest;
        more.addEventListener('toggle', function () { if (more.open) mountMore(); });
        P.main.appendChild(more);
      }
      if (isCur) P.main.appendChild(drawNext());
    }
    // the folded «المزيد» mounts its parts once, when opened
    function mountMore() {
      var box = P.moreBox;
      if (!box || box.getAttribute('data-done')) return;
      box.setAttribute('data-done', '1');
      if (host && typeof host.mount === 'function') host.mount(box, P.moreIds || [], S.tx, hooks());
    }
    // the «تحتاج مراجعة» note of the shown stage (redrawn alone: the mounted sections stay)
    function drawMark() {
      if (!P.markBox) return;
      U.clear(P.markBox);
      var mk = S.marks[S.shown];
      if (!mk) return;
      P.markBox.appendChild(el('div', { class: 'alert alert-warning txv-mark', role: 'status' }, [
        el('span', { text: t('txv_mark', { name: mk.name, kind: kindLabel(mk.kind) }) + ' ' }),
        mk.href ? el('a', { href: mk.href, class: 'btn btn-sm btn-secondary', text: t('txv_mark_open') }) : null]));
    }

    /* ---- middle: the checklist of the shown stage ---- */
    function drawActs() {
      if (!P.actBox) return;
      // keyboard focus survives the redraw: the pressed answer button is focused again once it is enabled
      var ae = document.activeElement;
      if (ae && ae.getAttribute && P.actBox.contains && P.actBox.contains(ae) && ae.getAttribute('data-q')) {
        var aLi = ae.closest ? ae.closest('.txv-act') : null;
        if (aLi) S.actFocus = { code: aLi.getAttribute('data-act-code'), q: ae.getAttribute('data-q'), v: ae.getAttribute('data-v') };
      }
      U.clear(P.actBox);
      drawActsBody();
      if (S.actFocus) {
        var f = S.actFocus, nb = null;
        Array.prototype.forEach.call(P.actBox.querySelectorAll('.txv-act-opt'), function (b) {
          var li = b.closest ? b.closest('.txv-act') : null;
          if (li && li.getAttribute('data-act-code') === f.code && b.getAttribute('data-q') === f.q && b.getAttribute('data-v') === f.v) nb = b;
        });
        if (nb && !nb.disabled) { try { nb.focus(); } catch (e) { /* not focusable */ } S.actFocus = null; }
        else if (!nb) S.actFocus = null;
      }
    }
    function drawActsBody() {
      P.actBox.removeAttribute('hidden');
      if (S.actsError) {
        P.actBox.appendChild(el('div', { class: 'alert alert-warning txv-act-err', role: 'status' }, [el('span', { text: t('txv_act_error') + ' ' }),
          U.btn(t('txv_retry'), 'btn-secondary', function () { loadActs(); }, { 'data-act': 'txv-act-retry' })]));
        return;
      }
      var cur = currentStep(S.steps), isCur = !!(cur && cur.code === S.shown);
      var v = S.acts ? actsForView(S.acts.items, S.steps, S.shown, isCur) : { carry: [], own: [] };
      if (!v.carry.length && !v.own.length) { P.actBox.setAttribute('hidden', 'hidden'); return; }
      var can = !!(S.acts && S.acts.can_answer);
      P.actBox.appendChild(el('h4', { class: 'txv-acts-title', text: t('txv_act_title') }));
      if (!can && !(S.tx && S.tx.cancelled_at) && !(S.acts && S.acts.cancelled)) P.actBox.appendChild(el('p', { class: 'txv-note text-xs text-muted', text: t('txv_act_readonly') }));
      if (v.carry.length) {
        P.actBox.appendChild(el('p', { class: 'txv-acts-sub text-sm', text: t('txv_act_carry') }));
        P.actBox.appendChild(el('ul', { class: 'txv-act-list is-carry' }, v.carry.map(function (it) { return actRow(it, can, true); })));
      }
      if (v.own.length) {
        if (v.carry.length) P.actBox.appendChild(el('p', { class: 'txv-acts-sub text-sm', text: t('txv_act_this') }));
        P.actBox.appendChild(el('ul', { class: 'txv-act-list' }, v.own.map(function (it) { return actRow(it, can, false); })));
      }
    }
    function stepLabel(code) { for (var i = 0; i < S.steps.length; i++) if (S.steps[i].code === code) return S.steps[i].label; return code; }
    function txtOf(o) { return o ? ((isEn && o.label_en) || o.label_ar || o.value || o.key || o.code || '') : ''; }
    function actRow(it, can, carried) {
      var st = actStatus(it), busy = S.actBusy === it.action_id;
      var li = el('li', { class: 'txv-act', 'data-act-code': it.code, 'data-status': it.status || 'todo', 'data-tone': st.tone });
      var dot = el('span', { class: 'txv-dot txv-act-dot txv-dot-act-' + (it.status || 'todo'), 'aria-hidden': 'true', text: st.sign });
      li.appendChild(el('div', { class: 'txv-act-head' }, [dot, el('span', { class: 'txv-act-name', text: txtOf(it) }),
        el('span', { class: 'txv-act-status', text: t(st.key, st.vars || undefined) })]));
      if (carried) li.appendChild(el('small', { class: 'txv-act-from text-muted', text: t('txv_act_from', { step: stepLabel(it.step_code) }) }));
      if (it.note) li.appendChild(el('small', { class: 'txv-act-note text-muted', text: it.note }));
      visibleQuestions(it).forEach(function (q) {
        var chosen = q.answer ? q.answer.value : null, qName = txtOf(q);
        var opts = (q.options || []).map(function (o) {
          var on = chosen === o.value;
          var b = el('button', { type: 'button', class: 'txv-act-opt', 'data-q': q.key, 'data-v': o.value, 'aria-pressed': String(on), text: txtOf(o) });
          if (!can || busy) b.disabled = true;
          // a second click on the chosen answer no longer clears it silently (UI/UX audit): «مسح الإجابة» does that
          b.addEventListener('click', function () { if (!on) answer(it, q.key, o.value, null); });
          return b;
        });
        var clr = null;
        if (chosen && can) {
          clr = U.btn(t('txv_act_clear_btn'), 'btn-ghost txv-act-clear', function () { answer(it, q.key, null, null); },
            { 'data-act': 'txv-act-clear', 'data-clear-q': q.key, 'aria-label': t('txv_act_clear_btn') + ' — ' + qName });
          if (busy) clr.disabled = true;
        }
        li.appendChild(el('div', { class: 'txv-act-q' }, [el('span', { class: 'txv-act-qname', text: qName }),
          el('div', { class: 'txv-act-opts', role: 'group', 'aria-label': qName }, opts), clr]));
      });
      var by = lastAnswer(it), foot = [];
      if (by) foot.push(el('small', { class: 'txv-act-by text-muted', text: t('txv_act_by', { who: by.by_name || '—', date: U.fmtDate(by.at, false, api) }) }));
      else if (it.done_by === 'document') foot.push(el('small', { class: 'txv-act-by text-muted', text: t('txv_act_by_doc') }));
      var docId = actDocId(it);
      if (docId) foot.push(U.btn(t('txv_act_receipt_open'), 'btn-ghost', function () { openDoc(docId); }, { 'data-act': 'txv-act-doc' }));
      if (it.allows_receipt && can) {
        var tgt = receiptTarget(it);
        if (tgt) {
          var rb = U.btn(t('txv_act_receipt'), 'btn-secondary', function () { receipt(it, tgt); }, { 'data-act': 'txv-act-receipt' });
          if (busy) rb.disabled = true;
          foot.push(rb);
        }
      }
      if (foot.length) li.appendChild(el('div', { class: 'txv-act-foot' }, foot));
      return li;
    }
    // one answer (null clears it): only the checklist is redrawn with the server's new state
    function answer(it, question, value, documentId) {
      if (S.actBusy || !S.acts || !S.acts.can_answer) return Promise.resolve(false);
      S.actBusy = it.action_id;
      var ae = document.activeElement, aLi = ae && ae.closest ? ae.closest('.txv-act') : null;
      if (aLi && ae.getAttribute('data-q')) S.actFocus = { code: aLi.getAttribute('data-act-code'), q: ae.getAttribute('data-q'), v: ae.getAttribute('data-v') };
      drawActs();
      var key = typeof api.newIdemKey === 'function' ? api.newIdemKey() : undefined;
      return U.call(api, 'answerTxAction', { transactionId: id, actionId: it.action_id, question: question, value: value, documentId: documentId || null },
        { idemKey: key }).then(function (r) {
        S.actBusy = null;
        if (!sc.alive()) return false;
        if (r.error) {
          U.toast(api, U.errMsg(r.error, api), 'danger');
          var c = U.errCode(r.error);
          if (c === 'MRS_INVALID' || c === 'MRS_FORBIDDEN') return loadActs().then(function () { return false; });
          drawActs();
          return false;
        }
        if (r.data && Array.isArray(r.data.items)) S.acts = r.data;
        S.actsError = null;
        drawActs();
        return true;
      });
    }
    // the item's «ارفع الإيصال»: the next file of the drop box goes with this item's receipt kind, then is attached
    function receipt(it, tgt) {
      var kind = KINDS.indexOf(it.receipt_kind) !== -1 ? it.receipt_kind : 'other';
      hooks().uploadShortcut(kind);
      var q = null;
      visibleQuestions(it).forEach(function (x) { if (x.key === tgt.question) q = x; });
      var opt = null;
      ((q && q.options) || []).forEach(function (o) { if (o && o.value === tgt.value) opt = o; });
      S.pendingAct = { action_id: it.action_id, code: it.code, label: txtOf(it), question: tgt.question, value: tgt.value, kind: kind, at: Date.now(),
        // an unanswered question gets this answer with the receipt: the file row says so before «احفظ»
        sets: !(q && q.answer && q.answer.value) ? { q: txtOf(q), v: txtOf(opt) || tgt.value } : null };
    }
    function openDoc(docId) {
      var d = null;
      S.docs.forEach(function (x) { if (x && x.id === docId) d = x; });
      if (!d) { (S.allDocs || []).forEach(function (x) { if (x && x.id === docId) d = x; }); }
      if (!d) { U.toast(api, t('txv_act_doc_missing'), 'warning'); return; }
      var T0 = tools();
      if (T0 && typeof T0.docOpen === 'function') { prime(); T0.docOpen(d.id); return; }
      U.call(api, 'documentUrl', d, 120).then(function (r) {
        if (r && !r.error && r.data) { try { window.open(r.data, '_blank', 'noopener'); } catch (e) { /* popup blocked */ } }
        else U.toast(api, U.errMsg(r && r.error, api), 'danger');
      });
    }

    function drawNext() {
      var a = nextAction(S.tx, S.lc, S.steps);
      var bar = el('div', { class: 'txv-next', 'data-next': a.kind });
      var hint = null, btn = null;
      if (a.kind === 'approve') {
        drawApprove(bar);
      } else if (a.kind === 'move') {
        btn = U.btn(a.close ? t('txv_close') : t(a.inside ? 'txv_move_inside' : 'txv_move', { to: a.label }), 'btn-primary', function (b) { move(a, b); }, { 'data-act': 'txv-move' });
        var mayMove = canMove(a);
        if (!mayMove) btn.disabled = true;
        hint = a.docs && a.docs.length ? t('txv_docs_missing', { list: a.docs.map(kindLabel).join(t('txv_list_sep')) })
          : !mayMove && !S.tx.cancelled_at ? t('txv_move_role') : t(a.close ? 'txv_close_hint' : 'txv_move_hint');
      } else if (a.kind === 'link') {
        btn = el('a', { class: 'btn btn-sm btn-primary', href: a.href, 'data-act': 'txv-link', text: t(a.key) });
        hint = t('txv_auto_hint');
      } else if (a.kind === 'focus') {
        btn = U.btn(t(a.key), 'btn-primary', function () {
          var target = stepOfStage(S.steps, a.stage);
          if (target && target.code !== S.shown) { S.shown = target.code; drawSteps(); drawMiddle(); }
          focusSection(a.section);
        }, { 'data-act': 'txv-focus' });
        hint = t('txv_auto_hint');
      } else {
        hint = t(a.why === 'last' ? 'txv_last' : a.why === 'cancelled' ? 'txv_cancelled_note' : 'txv_auto_only');
      }
      if (btn) bar.appendChild(btn);
      if (hint) bar.appendChild(el('span', { class: 'txv-next-hint text-sm text-muted', text: hint }));
      var notes = lcNotes(a);
      if (notes) bar.appendChild(notes);
      // «تصحيح المرحلة…»: the old page's free stage form (any stage this user may set; back with a reason) — a small link,
      // never the main button; a manual move only («تحت الفوترة» / «مغلقة» are never reached without a click)
      var T0 = tools();
      if (T0 && S.tx && !S.tx.cancelled_at && !S.tx.is_draft && T0.statusChoices(S.tx).length) {
        bar.appendChild(U.btn(t('txv_correct_stage'), 'btn-ghost txv-correct', function () { prime(); T0.correctStage(S.tx, function () { S.shown = null; refresh(); }); },
          { 'data-act': 'txv-correct' }));
      }
      return bar;
    }
    // the lifecycle notes of the old page's stepper, short: containers not returned, documents missing (when not already the
    // hint), containers still pending, the follow-up warning
    function lcNotes(a) {
      var d = S.lc;
      if (!d || d.cancelled || (S.tx && S.tx.cancelled_at)) return null;
      var li = [], nx = d.next || null, roro = d.cargo_unit_type === 'roro' || (S.tx && S.tx.cargo_unit_type === 'roro');
      if (nx && nx.containers_not_returned) li.push(el('li', { text: t('txv_lc_ctr_wait', { n: nx.containers_not_returned }) }));
      if (nx && (nx.docs_missing || []).length && a.kind !== 'move') li.push(el('li', { text: t('txv_lc_docs_missing', { list: nx.docs_missing.map(kindLabel).join(t('txv_list_sep')) }) }));
      if ((d.pending_containers || []).length && !roro) li.push(el('li', null, [t('txv_lc_pending') + ' ', el('bdi', { dir: 'ltr', class: 'num', text: d.pending_containers.join(', ') })]));
      if (d.follow_up_required && !roro) li.push(el('li', { class: 'is-warn', text: t('txv_lc_follow') }));
      return li.length ? el('ul', { class: 'txv-lc-notes text-sm' }, li) : null;
    }
    // a draft's main button: read the approval state (the same reader as the draft card), then label the button by the
    // card's step; the bar is filled once the answer is in
    function drawApprove(bar) {
      U.call(api, 'getTransactionApproval', id).then(function (r) {
        if (!sc.alive()) return;
        var st = approveStep(r && !r.error ? (r.data || {}) : null, canWrite(), id);
        var b;
        if (st.kind === 'link') b = el('a', { class: 'btn btn-sm btn-primary', href: st.href, 'data-act': 'txv-approve', text: t(st.key) });
        else if (st.kind === 'blocked') { b = U.btn(t(st.key), 'btn-secondary', null, { 'data-act': 'txv-approve' }); b.disabled = true; }
        else if (st.kind === 'approve') {
          // never approves by itself: it brings the draft card into view and focuses its own «اعتماد المعاملة» (a clean
          // match) or, with differences, the card's confirmation box first — the user sees the card and its note field
          b = U.btn(t(st.key), 'btn-primary', function () {
            // the card computes the result itself (it may differ from a saved match): an unticked confirmation box first
            // (only shown with differences), else its approve
            focusSection('draft_approval', [function (sec) { var cb = sec.querySelector('input[type="checkbox"]'); return cb && !cb.checked ? cb : null; },
              '[data-act="txd-approve"]']);
          }, { 'data-act': 'txv-approve' });
        } else b = U.btn(t(st.key), 'btn-secondary', function () { focusSection('draft_approval'); }, { 'data-act': 'txv-approve' });
        bar.appendChild(b);
        var hintEl = el('span', { class: 'txv-next-hint text-sm' + (st.kind === 'blocked' ? '' : ' text-muted'), 'data-why': st.kind,
          text: st.why.map(function (k) { return t(k); }).join(' ') });
        bar.appendChild(hintEl);
        if (st.kind === 'approve') followCard(bar, b, hintEl, r && !r.error ? (r.data || {}) : {});
      });
    }
    // the header follows the draft card (ops/tx-draft.js listen/stateOf): the card's own result words the hint; a card with
    // no «اعتماد المعاملة» (no invoice + B/L reading, a read failed…) turns the button into «فتح المطابقة التفصيلية» with
    // the reason — never a primary «اعتمد» that leads nowhere
    function followCard(bar, b, hintEl, a) {
      var DR = Ops.txDraft;
      if (!DR || typeof DR.listen !== 'function') return;
      var link = null;
      var apply = function (cs) {
        if (!sc.alive() || !cs || cs.state === 'loading' || cs.state === 'viewer') return;
        if (cs.approvable) {
          b.hidden = false;
          if (link) link.hidden = true;
          hintEl.setAttribute('data-card', cs.state);
          hintEl.textContent = t(cs.clean ? 'txv_appr_card_clean' : 'txv_appr_diff');
          return;
        }
        var ext = a.declaration_approval && a.declaration_approval.extraction_id;
        var D = DR.pure;
        if (!link) {
          link = el('a', { class: 'btn btn-sm btn-primary', href: D && D.matchLink ? D.matchLink(id, ext) : 'ocr.html#match-tx=' + encodeURIComponent(id),
            'data-act': 'txv-approve-detail', text: t('txv_appr_detail') });
          bar.insertBefore(link, b);
        }
        link.hidden = false;
        b.hidden = true;
        hintEl.setAttribute('data-card', cs.state);
        hintEl.textContent = t('txv_appr_noinline') + ' ' + (cs.text || '');
      };
      DR.listen(id, apply);
      apply(DR.stateOf(id));
    }
    function focusSection(sid, prefer) {
      var sec = P.main.querySelector('[data-section="' + sid + '"]');
      if (!sec) return;
      try { if (sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browsers */ }
      var f = null;
      // prefer: selectors (or finders sec → node) tried in order
      [].concat(prefer || []).some(function (q) { f = typeof q === 'function' ? q(sec) : sec.querySelector(q); return !!f; });
      f = f || sec.querySelector('button:not([disabled]), a[href], input:not([disabled])');
      if (f) { try { f.focus(); } catch (e) { /* noop */ } }
    }

    function canMove(a) {
      if (!S.tx || S.tx.cancelled_at || typeof api.can !== 'function') return false;
      return !!api.can(a.roles || OPS_W, S.tx.branch_id || undefined);
    }
    function move(a, b) {
      if (S.busy || !canMove(a)) return;
      S.busy = true; b.disabled = true;
      var key = typeof api.newIdemKey === 'function' ? api.newIdemKey() : undefined;   // one key per confirmed move
      U.confirm(api, a.close ? { title: t('txv_close'), body: t('txv_close_confirm'), okText: t('txv_close_ok') }
        : { title: t('txv_move_confirm_t'), body: t('txv_move_confirm', { to: a.label }), okText: t('txv_move_ok') }).then(function (yes) {
        if (!yes || !sc.alive()) { S.busy = false; b.disabled = false; return; }
        return U.call(api, 'setTransactionStatus', S.tx.id, a.to, '', key).then(function (r) {
          S.busy = false;
          if (!sc.alive()) return;
          if (r.error) {
            b.disabled = false;
            var T0 = tools();
            // the senior roles may override the document gate with a reason (the old page's «تجاوز المستندات»)
            if (U.errCode(r.error) === 'MRS_DOCS_MISSING' && T0 && T0.mayOverride()) {
              prime();
              T0.docsOverride(S.tx.id, a.to, T0.docsMissingText(r.error), '', function () { S.shown = null; refresh(); });
              return;
            }
            U.toast(api, U.errCode(r.error) === 'MRS_DOCS_MISSING' ? t('txv_move_docs') : U.errMsg(r.error, api), 'danger');
            return;
          }
          U.toast(api, a.close ? t('txv_closed') : t('txv_moved', { to: a.label }), 'success');
          S.shown = null;   // the new current stage is shown
          return refresh();
        });
      }, function () { S.busy = false; b.disabled = false; });
    }

    /* ---- left: the files + the drop box (built once) ---- */
    function buildDocs() {
      var pane = el('aside', { class: 'app-card txv-pane txv-pane-docs' });
      var w = canUpload();
      P.input = el('input', { type: 'file', multiple: 'multiple', class: 'txv-file', 'aria-label': t('txv_drop_aria') });
      P.zone = el('label', { class: 'dropzone txv-drop' + (w ? '' : ' is-disabled'), 'data-act': 'txv-drop' }, [
        el('span', { class: 'txv-drop-main', text: '↓ ' + t('txv_drop') }), el('small', { text: t(w ? 'txv_drop_sub' : 'txv_drop_ro') }), P.input]);
      if (!w) P.input.disabled = true;
      P.input.addEventListener('change', function () {
        var fs = Array.prototype.slice.call(P.input.files || []); P.input.value = '';
        if (!fs.length) { S.pendingAct = null; S.pendingKind = null; return; }
        take(fs);
      });
      // the picker closed with no file: a pending checklist receipt is dropped (it must not latch onto a later drop)
      P.input.addEventListener('cancel', function () { S.pendingAct = null; S.pendingKind = null; });
      P.zone.addEventListener('dragover', function (e) { if (!canUpload()) return; e.preventDefault(); P.zone.classList.add('is-dragover'); });
      P.zone.addEventListener('dragleave', function () { P.zone.classList.remove('is-dragover'); });
      P.zone.addEventListener('drop', function (e) {
        e.preventDefault(); P.zone.classList.remove('is-dragover');
        if (!canUpload()) return;
        take(Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []));
      });
      pane.appendChild(P.zone);
      // the hint follows the path a plain drop will take: server reading (G5) or the name guess fallback
      pane.appendChild(el('p', { class: 'txv-note text-xs text-muted', text: t(viaInbox() ? 'txv_drop_note_ai' : 'txv_drop_note') }));
      if (w) pane.appendChild(buildUpOpts());
      P.dropLog = el('ul', { class: 'txv-droplog', 'aria-live': 'polite' });
      pane.appendChild(P.dropLog);
      P.reads = el('div', { class: 'txv-reads' });
      pane.appendChild(P.reads);
      pane.appendChild(el('h4', { class: 'txv-docs-title', text: t('txv_files') }));
      P.docList = el('ul', { class: 'txv-docs' });
      pane.appendChild(P.docList);
      // «إظهار الملغاة»: the voided documents too (struck through, no actions)
      var vt = el('input', { type: 'checkbox', 'data-act': 'txv-show-voided' });
      vt.addEventListener('change', function () { S.showVoided = !!vt.checked; loadDocs(); });
      pane.appendChild(el('label', { class: 'check txv-voided-toggle text-sm' }, [vt, ' ', t('txv_show_voided')]));
      return pane;
    }
    // the upload options (the old page's form): who sees the file, where it came from; the defaults are unchanged
    // (internal · upload) — folded
    function buildUpOpts() {
      var lab = function (d, c) { var s0 = api.label ? api.label(d, c) : c; return s0 && s0 !== c ? s0 : t('txv_up_' + d + '_' + c); };
      P.upVis = el('select', { class: 'form-control form-control-sm', 'data-up': 'visibility' }, ['internal', 'client'].map(function (v) { return el('option', { value: v, text: lab('visibility', v) }); }));
      P.upSrc = el('select', { class: 'form-control form-control-sm', 'data-up': 'source' }, UP_SOURCES.map(function (v) { return el('option', { value: v, text: lab('doc_source', v) }); }));
      P.upRef = el('input', { type: 'text', class: 'form-control form-control-sm', 'data-up': 'source_ref', maxlength: 255, autocomplete: 'off' });
      var row = function (label, ctl) { return el('label', { class: 'txv-upopt' }, [el('span', { class: 'text-xs', text: label }), ctl]); };
      return el('details', { class: 'txv-upopts' }, [el('summary', { class: 'text-sm', text: t('txv_upload_opts') }),
        row(t('txv_upload_visibility'), P.upVis), row(t('txv_upload_source'), P.upSrc), row(t('txv_upload_source_ref'), P.upRef)]);
    }
    // a document changed (classified / shown / versioned / voided): the files and the checklist reload, the stage stays
    function docsChanged() { loadDocs(); if (S.acts) loadActs(); }
    function kindLabel(k) {
      var s = api.label ? api.label('document_kind', k) : null;
      if (s && s !== k) return s;
      var own = t('txv_kind_' + k);
      return own !== 'txv_kind_' + k ? own : k;
    }
    function loadDocs() {
      Promise.all([U.call(api, 'listDocuments', S.showVoided ? { transactionId: id, includeVoided: true } : { transactionId: id }),
        M && typeof M.getTransactionShipment === 'function' ? U.call(api, 'getTransactionShipment', id) : null,
        M && typeof M.getTransactionDeclaration === 'function' ? U.call(api, 'getTransactionDeclaration', id) : null]).then(function (res) {
        if (!sc.alive()) return;
        S.allDocs = res[0] && !res[0].error ? U.rowsOf(res[0].data).filter(Boolean) : [];
        S.docs = S.allDocs.filter(function (d) { return !d.voided_at; });
        prime();
        var sh = res[1] && !res[1].error ? res[1].data : null, dc = res[2] && !res[2].error ? res[2].data : null;
        var sd = sh && sh.shipment_data;
        S.reads = { bl: !!(sd && (sd.bl_number || sd.consignee_name)), invoice: !!(sh && Array.isArray(sh.invoice_items) && sh.invoice_items.length) || !!(sd && sd.invoice_number),
          packing: !!(sh && Array.isArray(sh.packing_items) && sh.packing_items.length), declaration: !!(dc && (dc.declaration || dc.declaration_no || dc.id)) || !!S.tx.declaration_no };
        drawDocList(); drawReads();
        // the uploaders' names (the old documents table): the list is drawn again once they are in
        var T0 = tools(), ids = S.allDocs.map(function (d) { return d.uploaded_by; }).filter(Boolean);
        if (T0 && typeof T0.names === 'function' && ids.length) {
          T0.names(ids).then(function (n) { if (!sc.alive() || !n) return; S.names = n; drawDocList(); });
        }
      });
    }
    function drawReads() {
      U.clear(P.reads);
      if (!S.reads) return;
      var row = function (k, okv) { return el('li', { class: okv ? 'is-ok' : 'is-off' }, [el('span', { class: 'txv-dot txv-dot-' + (okv ? 'done' : 'todo'), 'aria-hidden': 'true', text: okv ? '✓' : '' }), el('span', { text: t('txv_read_' + k) + (okv ? '' : ' — ' + t('txv_read_not')) })]); };
      P.reads.appendChild(el('h4', { class: 'txv-docs-title', text: t('txv_read_title') }));
      P.reads.appendChild(el('ul', { class: 'txv-readlist' }, [row('bl', S.reads.bl), row('invoice', S.reads.invoice), row('packing', S.reads.packing), row('declaration', S.reads.declaration)]));
    }
    function drawDocList() {
      U.clear(P.docList);
      var list = S.showVoided ? S.allDocs : S.docs, T0 = tools(), canD = !!(T0 && S.tx && T0.canDocs(S.tx));
      if (!list.length) { P.docList.appendChild(el('li', { class: 'text-sm text-muted', text: t('txv_no_files') })); return; }
      list.forEach(function (d) {
        var isPdf = /pdf/i.test(d.mime_type || ''), isImg = /^image\//i.test(d.mime_type || '');
        var open = el('button', { type: 'button', class: 'txv-doc', 'data-doc': d.id, title: d.original_name || '' }, [
          el('span', { class: 'txv-doc-ico', 'aria-hidden': 'true', text: isPdf ? 'PDF' : isImg ? 'IMG' : 'FILE' }),
          el('span', { class: 'txv-doc-kind', text: kindLabel(d.classification || d.kind || 'other') }),
          el('small', { class: 'txv-doc-name', text: d.original_name || '' })]);
        // the old page's docOpen: the tab opens synchronously (popup blockers), with a dialog fallback when it is blocked
        open.addEventListener('click', function () { openDoc(d.id); });
        var voided = !!d.voided_at;
        // who uploaded it and when (the old documents table's column), as the row's tooltip
        var upAt = d.uploaded_at || d.created_at, upBy = d.uploaded_by && S.names ? S.names[d.uploaded_by] : null;
        var when = upAt ? U.fmtDate(upAt, false, api) : '';
        var info = upBy ? t('txv_doc_uploaded_by', { who: upBy, date: when }) : when ? t('txv_doc_uploaded', { date: when }) : '';
        if (info) open.setAttribute('title', (d.original_name ? d.original_name + ' — ' : '') + info);
        var row = [open];
        if (voided) row.push(U.pill('danger', t('txv_doc_voided')));
        else if (d.classification_status === 'unreviewed' || d.classification_status === 'ambiguous') row.push(el('small', { class: 'txv-doc-cls text-muted', text: t('txv_doc_unclassified') }));
        // the client sees it / a later version — said on the row, not only in the menu
        if (!voided && d.visibility === 'client') row.push(U.pill('warning', t('txv_doc_client')));
        if (Number(d.version) > 1) row.push(el('small', { class: 'txv-doc-ver text-muted', 'data-ver': String(d.version), text: t('txv_doc_ver_n', { n: d.version }) }));
        if (voided && d.void_reason) row.push(el('small', { class: 'txv-doc-void text-muted', dir: 'auto', text: t('txv_doc_void_reason', { r: d.void_reason }) }));
        if (canD && !voided) row.push(docActions(T0, d));
        P.docList.appendChild(el('li', { class: voided ? 'is-voided' : null }, row));
      });
    }
    // a document's own actions (the old page's documents table): «تصنيف» while it is not reviewed, the rest in «⋯»
    function docActions(T0, d) {
      var box = el('span', { class: 'txv-doc-acts' });
      if (!d.classification_status || d.classification_status === 'unreviewed' || d.classification_status === 'ambiguous') {
        box.appendChild(U.btn(t('txv_doc_classify'), 'btn-secondary', function () { prime(); T0.docClassify(id, d.id, docsChanged); }, { 'data-act': 'txv-doc-classify', 'data-doc-id': d.id }));
      }
      var menu = el('details', { class: 'txv-menu txv-doc-menu' });
      var close = function () { menu.open = false; };
      var toClient = d.visibility !== 'client';
      menu.appendChild(el('summary', { class: 'btn btn-sm btn-ghost', 'aria-label': t('txv_doc_menu') + ' — ' + (d.original_name || ''), text: '⋯' }));
      menu.appendChild(el('div', { class: 'txv-menu-list' }, [
        d.classification_status && d.classification_status !== 'unreviewed' && d.classification_status !== 'ambiguous'
          ? U.btn(t('txv_doc_reclassify'), 'btn-ghost', function () { close(); prime(); T0.docClassify(id, d.id, docsChanged); }, { 'data-act': 'txv-doc-classify' }) : null,
        U.btn(t(toClient ? 'txv_doc_show_client' : 'txv_doc_hide_client'), 'btn-ghost', function () { close(); prime(); T0.docVisibility(id, d.id, toClient ? 'client' : 'internal', docsChanged); },
          { 'data-act': 'txv-doc-visibility' }),
        U.btn(t('txv_doc_version'), 'btn-ghost', function () { close(); prime(); T0.docVersion(id, d.id, docsChanged); }, { 'data-act': 'txv-doc-version' }),
        U.btn(t('txv_doc_void'), 'btn-ghost txv-danger', function () { close(); prime(); T0.docVoid(id, d.id, docsChanged); }, { 'data-act': 'txv-doc-void' })]));
      box.appendChild(menu);
      return box;
    }
    // one row per dropped file: the type (guessed from the name, or preset by the checklist's «رفع») → «احفظ» → saved
    function take(files) {
      if (!files.length || !canUpload()) return;
      if (files.length > MAX_DROP) { U.toast(api, t('txv_drop_many', { n: MAX_DROP }), 'warning'); files = files.slice(0, MAX_DROP); }
      var preset = S.pendingKind, act = S.pendingAct; S.pendingKind = null; S.pendingAct = null;
      if (act && !(Date.now() - act.at < ACT_TTL)) act = null;   // an old receipt request is not attached
      // «يظهر للعميل» applies to this drop only (taken now, shown on each row); the option goes back to «داخلي» so a later
      // drop is never shown to the client without being chosen again
      var vis = P.upVis && P.upVis.value === 'client' ? 'client' : 'internal';
      if (P.upVis) P.upVis.value = 'internal';
      // G5 (owner decision 2026-12-14): a plain drop goes through the inbox reading (the SERVER classifies and reads), then is
      // attached to this transaction (inboxConfirm, mode attach). The name guess + type picker below stays the fallback: no
      // queue scripts / no msgTriage role at this branch, a checklist receipt, a preset type, «يظهر للعميل», another source.
      if (!preset && !act && vis === 'internal' && viaInbox()) { inboxDrop(files); return; }
      // a checklist receipt goes with the first file only
      files.forEach(function (f, i) { fileRow(f, preset, i === 0 ? act : null, vis); });
    }
    function viaInbox() {
      if (!window.MarsaInboxQueue || !window.MarsaInboxIntake || !M || typeof M.inboxConfirm !== 'function' || typeof M.inboxGet !== 'function') return false;
      if (!S.tx || !S.tx.branch_id || typeof api.can !== 'function' || !api.can('msgTriage', S.tx.branch_id)) return false;
      if (P.upSrc && P.upSrc.value && P.upSrc.value !== 'upload') return false;
      return !(P.upRef && String(P.upRef.value || '').trim());
    }
    function ixw(k, vars) {
      var I = window.MarsaI18n, key = 'inbx.' + k;
      if (I && typeof I.t === 'function') { var s0 = I.t(key, vars); if (s0 != null && s0 !== key) return s0; }
      return null;
    }
    // one row per file: saved → read and classified by the server → attached here; a failed upload falls back to the picker
    function inboxDrop(files) {
      var I = window.MarsaInboxIntake, q = window.MarsaInboxQueue, orgId = api.orgId || null;
      var sp = I.split(files.map(function (f) { return { file: f, folder: '' }; }));
      sp.refused.forEach(function (x) {
        var li = el('li', { class: 'txv-dl', 'data-tone': 'danger' }, [el('span', { class: 'txv-dl-name', text: x.name || '' }),
          el('span', { class: 'txv-dl-state', text: ixw('refuse_' + x.reason) || t('txv_dl_big') })]);
        P.dropLog.insertBefore(li, P.dropLog.firstChild);
      });
      var rows = {};
      var ok = sp.ok.map(function (e, i) {
        var state = el('span', { class: 'txv-dl-state', text: t('txv_dl_saving') });
        var li = el('li', { class: 'txv-dl', 'data-via': 'inbox' }, [el('span', { class: 'txv-dl-name', text: (e.file && e.file.name) || '' }), state]);
        P.dropLog.insertBefore(li, P.dropLog.firstChild);
        rows['k' + i] = { li: li, file: e.file, set: function (txt, tone) { state.textContent = txt; if (tone) li.setAttribute('data-tone', tone); else li.removeAttribute('data-tone'); } };
        // ref: this screen's own key, echoed on every row (the queue's client keys skip the files it refuses itself)
        return { file: e.file, folder: '', ref: 'k' + i };
      });
      if (!ok.length) return;
      var items = {};
      Promise.resolve(q.ingest(ok, { orgId: orgId, branchId: S.tx.branch_id, via: 'drop' })).then(function (res) {
        if (!sc.alive()) return;
        (res && res.rows || []).forEach(function (r) {
          var row = rows[r.ref != null ? r.ref : r.client_key];
          if (!row) return;
          if (r.status === 'stored' && UUID.test(String(r.item_id || ''))) { row.item = r.item_id; items[r.item_id] = row; row.set(t('txv_dl_reading'), ''); return; }
          // the same bytes wait in the inbox (not yet in any transaction): that original is attached here (the staff dropped it
          // on this transaction), unless it already waits for a new transaction of its own (awaiting_tx, see pollInbox)
          if (r.status === 'duplicate' && UUID.test(String(r.dup_of || '')) && !items[r.dup_of]) {
            row.item = r.dup_of; row.dupOf = true; items[r.dup_of] = row; row.set(t('txv_dl_reading'), ''); return;
          }
          if (r.status === 'duplicate') { row.set(t('txv_dl_q_dup'), ''); return; }
          if (r.status === 'known') { row.set(t('txv_dl_q_known'), ''); return; }
          // not saved in the inbox: the old way for this file (the type picker, uploadDocument), never lost
          if (row.li.parentNode) row.li.parentNode.removeChild(row.li);
          fileRow(row.file, null, null, 'internal');
        });
        if (!Object.keys(items).length) return;
        var I18 = window.MarsaI18n;
        if (!(typeof q.isRunning === 'function' && q.isRunning({ orgId: orgId }))) {
          Promise.resolve(q.run({ orgId: orgId, lang: I18 && typeof I18.lang === 'function' ? I18.lang() : 'ar',
            onState: function (st) {
              if (!sc.alive() || !st || st.state !== 'paused' || (st.reason !== 'quota' && st.reason !== 'budget')) return;
              Object.keys(items).forEach(function (k) { if (!items[k].done) items[k].set(ixw('reading_' + st.reason) || t('txv_dl_reading'), 'warning'); });
            } })).then(null, function () { /* the rows keep their state */ });
        }
        pollInbox(items, 0);
      });
    }
    // reads the dropped items until the server has read them, then attaches each to this transaction
    function pollInbox(items, n) {
      var ids = Object.keys(items).filter(function (k) { return !items[k].done && !items[k].busy; });
      if (!ids.length || !sc.alive()) return;
      Promise.all(ids.map(function (k) { return U.call(api, 'inboxGet', k); })).then(function (res) {
        if (!sc.alive()) return;
        res.forEach(function (r, i) {
          var it = r && !r.error ? r.data : null, row = items[ids[i]];
          if (!it) return;
          if (row.dupOf && (it.state === 'awaiting_tx' || it.hidden)) { row.done = true; row.set(t('txv_dl_q_dup'), ''); }
          else if (['ready', 'attachment', 'failed', 'awaiting_tx'].indexOf(it.state) !== -1) inboxAttach(it, row, false);
          else if (it.state === 'confirmed' && it.transaction_id === id) { row.done = true; row.set(t('txv_dl_saved', { kind: kindLabel(it.kind || 'other') }), 'success'); }
          else if (it.state === 'confirmed') { row.done = true; row.set(t('txv_dl_q_known'), ''); }
          else if (it.state === 'duplicate' || it.state === 'known') { row.done = true; row.set(t(it.state === 'known' ? 'txv_dl_q_known' : 'txv_dl_q_dup'), ''); }
        });
        if (n < 480) setTimeout(function () { pollInbox(items, n + 1); }, 2500);
      });
    }
    function inboxAttach(it, row, again) {
      row.busy = true;
      row.set(t('txv_dl_attaching'), '');
      var payload = { version: it.version, transaction_id: id, mode: 'attach' };
      var scope = 'txv-inbox:' + it.id;
      return U.call(api, 'inboxConfirm', it.id, payload, U.idemKey(api, scope, payload)).then(function (r) {
        U.idemSettle(scope, r.error);
        if (!sc.alive()) return;
        if (r.error && U.errCode(r.error) === 'MRS_INBOX_STALE' && !again) {
          return U.call(api, 'inboxGet', it.id).then(function (g) {
            if (g && !g.error && g.data) return inboxAttach(g.data, row, true);
            // not read again: the row says so and offers «أعد المحاولة» (never left «يُرفق…» with the polling stopped)
            return showFail(r.error);
          });
        }
        if (r.error) return showFail(r.error);
        function showFail(e) {
          row.busy = false; row.done = true;
          row.set(t('txv_dl_q_failed', { msg: U.errMsg(e, api) }), 'danger');
          var rb = U.btn(t('txv_retry'), 'btn-secondary', function () { if (rb.parentNode) rb.parentNode.removeChild(rb); row.done = false; inboxAttach(it, row, false); }, { 'data-act': 'txv-inbox-retry' });
          row.li.appendChild(rb);
        }
        row.busy = false; row.done = true;
        var kind = it.kind || 'other';
        row.set(t('txv_dl_saved', { kind: kindLabel(kind) }), 'success');
        markStage(kind, it.name || '');
        loadDocs();
        if (S.acts) loadActs();
      });
    }
    function fileRow(file, preset, act, vis) {
      var state = el('span', { class: 'txv-dl-state' });
      var li = el('li', { class: 'txv-dl' }, [el('span', { class: 'txv-dl-name', text: file.name || '' }), state]);
      if (vis === 'client') { li.setAttribute('data-vis', 'client'); li.appendChild(U.pill('warning', t('txv_dl_client'))); }
      P.dropLog.insertBefore(li, P.dropLog.firstChild);
      var set = function (txt, tone) { state.textContent = txt; if (tone) li.setAttribute('data-tone', tone); else li.removeAttribute('data-tone'); };
      if (file.size > MAX_FILE) { set(t('txv_dl_big'), 'danger'); return; }
      var guess = preset || kindFromName(file.name);
      var sel = el('select', { class: 'form-control form-control-sm', 'aria-label': t('txv_pick_kind') },
        [el('option', { value: '', text: t('txv_pick_kind') })].concat(KINDS.map(function (k) { return el('option', { value: k, text: kindLabel(k) }); })));
      if (guess) sel.value = guess;
      var ctl = {};
      ctl.save = U.btn(t('txv_dl_save'), 'btn-primary', function () { saveFile(file, sel.value, li, set, sel, ctl, act, vis); }, { 'data-act': 'txv-save' });
      ctl.drop = U.btn(t('txv_dl_drop'), 'btn-ghost', function () { if (li.parentNode) li.parentNode.removeChild(li); }, { 'data-act': 'txv-discard' });
      if (!guess) ctl.save.disabled = true;
      sel.addEventListener('change', function () { ctl.save.disabled = !sel.value; });
      var guessTxt = act && act.sets ? t('txv_act_dl_sets', { item: act.label, q: act.sets.q, v: act.sets.v })
        : t(act ? 'txv_act_dl_for' : preset ? 'txv_dl_preset' : 'txv_dl_guess', act ? { item: act.label } : undefined);
      set(guess ? guessTxt : t('txv_dl_pick'), guess ? '' : 'warning');
      // another type chosen: the file is saved as a plain file, not as this item's receipt
      if (act) sel.addEventListener('change', function () { if (sel.value && sel.value !== act.kind) set(t('txv_dl_preset'), ''); });
      li.appendChild(el('div', { class: 'txv-dl-acts' }, [sel, ctl.save, ctl.drop]));
    }
    function saveFile(file, kind, li, set, sel, ctl, act, vis) {
      if (!kind || !canUpload()) return;
      sel.disabled = ctl.save.disabled = ctl.drop.disabled = true;
      set(t('txv_dl_saving'), '');
      // the upload goes on even if the screen is left meanwhile (the file is never lost); only the row update needs the screen
      var up = { file: file, transactionId: id, kind: kind, source: 'upload' };
      // the upload options (folded; unchanged defaults: internal · upload · no reference)
      if (vis === 'client') up.visibility = 'client';
      if (P.upSrc && UP_SOURCES.indexOf(P.upSrc.value) !== -1) up.source = P.upSrc.value;
      var ref = P.upRef ? String(P.upRef.value || '').trim().slice(0, 255) : '';
      if (act && kind !== act.kind) act = null;   // saved under another type: a plain file
      if (act) up.sourceRef = 'act:' + act.action_id;   // a checklist receipt keeps its own reference
      else if (ref) up.sourceRef = ref;
      U.call(api, 'uploadDocument', up).then(function (r) {
        var code = r && r.error ? U.errCode(r.error) : null;
        if (!sc.alive()) return;
        if (r && r.error && !(r.data && r.data.id)) {
          sel.disabled = ctl.drop.disabled = false; ctl.save.disabled = !sel.value;
          set(code === 'DUPLICATE' || code === 'MRS_DUPLICATE' || code === '23505' ? t('txv_dl_dup') : U.errMsg(r.error, api), 'danger');
          return;
        }
        if ((r && r.error) || !(r && r.data && r.data.id)) { set(t('txv_dl_partial'), 'warning'); loadDocs(); return; }
        var acts = li.querySelector('.txv-dl-acts'); if (acts && acts.parentNode) acts.parentNode.removeChild(acts);
        set(t('txv_dl_saved', { kind: kindLabel(kind) }), 'success');
        markStage(kind, file.name || '');
        loadDocs();
        // a checklist receipt: attached to its answer; a plain file may prove an item (proof_kind): the checklist reloads
        if (act) attach(act, r.data.id, li, set);
        else if (S.acts) loadActs();
      });
    }
    // attaches a saved receipt to its item's answer; a failed attach says so on the file row, with a retry
    function attach(act, docId, li, set) {
      var it = null;
      (S.acts && S.acts.items || []).forEach(function (x) { if (x && x.action_id === act.action_id) it = x; });
      var old = li.querySelector('[data-act="txv-act-reattach"]'); if (old && old.parentNode) old.parentNode.removeChild(old);
      return answer(it || { action_id: act.action_id }, act.question, act.value, docId).then(function (done) {
        if (!sc.alive()) return;
        if (done) { set(t('txv_act_attached', { item: act.label }), 'success'); return; }
        set(t('txv_act_not_attached', { item: act.label }), 'warning');
        li.appendChild(U.btn(t('txv_retry'), 'btn-secondary', function () { attach(act, docId, li, set); }, { 'data-act': 'txv-act-reattach' }));
      });
    }
    function readerHref(kind) {
      var q = encodeURIComponent(id);
      if (kind === 'customs_declaration') return 'ocr.html#decl-tx=' + q;
      if (kind === 'appointment') return 'ocr.html#appt-tx=' + q;
      if (kind === 'bill_of_lading' || kind === 'commercial_invoice' || kind === 'packing_list') return 'ocr.html#tx=' + q;
      return null;
    }
    function markStage(kind, name) {
      var stage = STAGE_OF_KIND[kind];
      var step = stage ? stepOfStage(S.steps, stage) : null;
      if (!step) return;
      S.marks[step.code] = { kind: kind, name: name, href: readerHref(kind) };
      drawSteps();
      if (S.shown === step.code) drawMark();
    }
  }

  Ops.views.txv = {
    allow: 'staff', titleKey: 'ops.txv_nav', icon: 'file', nav: false,
    render: function (root, api, param) { return render(root, api, param); },
    _pure: { stepsOf: stepsOf, currentStep: currentStep, stepTitle: stepTitle, headStatus: headStatus, stepOfStage: stepOfStage, sectionsFor: sectionsFor, sectionsForStages: sectionsForStages, forViewer: forViewer,
      nextAction: nextAction, approveStep: approveStep, kindFromName: kindFromName, SECTIONS_OF: SECTIONS_OF, STAGE_OF_KIND: STAGE_OF_KIND, KINDS: KINDS,
      MORE_SECTIONS: MORE_SECTIONS, stepForSection: stepForSection,
      actTone: actTone, actSign: actSign, visibleQuestions: visibleQuestions, actsForView: actsForView, actStatus: actStatus, lastAnswer: lastAnswer,
      actDocId: actDocId, receiptTarget: receiptTarget }
  };
})();
