/* =====================================================================
   The transaction in one screen, three panes (owner design 2026-12-01, docs/owner/new-tx-flow-redesign-2026-12-01.md,
   phase 1 of the plan of 2026-12-06): admin.html#txv/<id>, NEXT TO the old page (#tx/<id>, unchanged; a link on each
   page opens the other). A detail-only view: routable, never a menu item (nav: false).
     - right:  the stages of the transaction (the owner steps of its stage set, from tx_lifecycle), one list only, with a
               state colour each (done / current / waiting / skipped / needs review); a click shows that stage in the middle;
     - middle: the chosen stage (the current one first): what moved it here and when, the existing parts of the old page
               that belong to it (the draft approval, the declaration reading, the appointment cards, the empty return,
               the invoices… — the same txSections, mounted as they are through OPS.txHost), and ONE main button;
     - left:   the transaction's files and what has been read, under one «أسقط أي مستند هنا» box. Phase 1 reads nothing
               on a drop (no AI cost): the type is guessed from the file name and the staff confirm it before saving; the
               saved file marks its stage «تحتاج مراجعة» with the link to its reader. Automatic classification (saved,
               never read twice) is a later phase of the plan.
   «مسودة» is not shown as a stage: the approval of a draft is an action inside «جديدة» (owner, 3 Dec 2026).
   No database change; every write goes through the existing RPCs (setTransactionStatus, uploadDocument).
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
    customs_declaration: ['declaration_reading', 'declarations', 'storage', 'fin-pay-docs'],
    appointment: ['readiness', 'appointment_cards', 'appointments', 'driver_classify', 'carrier_order', 'empty_return'],
    transport: ['readiness', 'appointment_cards', 'trips', 'movements', 'driver_classify', 'empty_return'],
    empty_return: ['empty_return', 'containers'],
    operationally_complete: ['empty_return', 'bill-invoices', 'fin-payments', 'fin-costs'],
    under_billing: ['bill-invoices', 'fin-payments', 'fin-costs'],
    billed: ['bill-invoices', 'fin-payments', 'fin-margin'],
    collection: ['bill-invoices', 'fin-payments', 'fin-margin'],
    closed: ['fin-margin', 'exceptions']
  };
  // always at the foot of the middle pane, folded (mounted when opened)
  var MORE_SECTIONS = ['containers', 'msg-thread', 'exceptions', 'audit-trail'];
  // a document kind → the internal stage it belongs to (the step that holds that stage gets the «تحتاج مراجعة» mark)
  var STAGE_OF_KIND = {
    bill_of_lading: 'new', commercial_invoice: 'new', packing_list: 'new', delivery_order: 'new',
    customs_declaration: 'customs_declaration', saber_certificate: 'customs_declaration', certificate_of_origin: 'customs_declaration',
    appointment: 'appointment', container_delivery_eir: 'transport',
    empty_return_receipt: 'empty_return', empty_return_note: 'empty_return', operator_invoice: 'under_billing'
  };
  // the kinds offered when a file is dropped (all valid documents.kind values)
  var KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'customs_declaration', 'delivery_order', 'appointment',
    'container_delivery_eir', 'empty_return_receipt', 'operator_invoice', 'certificate_of_origin', 'saber_certificate', 'other'];
  // who may move a transaction INTO a stage by hand (mirror of public.set_transaction_status: admin.js STATUS_ROLES);
  // the button is shown to everyone, enabled only for these roles at the transaction's branch (the server decides anyway)
  var OPS_W = ['clearance_staff', 'operations_manager', 'branch_manager', 'supervisor', 'admin'];
  var FIN = ['accountant', 'accounts_manager', 'admin'];
  var MOVE_ROLES = { in_progress: OPS_W, operationally_complete: OPS_W, under_billing: FIN, billed: FIN, collection: FIN,
    closed: ['accounts_manager', 'supervisor', 'admin'] };
  var MAX_FILE = 25 * 1024 * 1024, MAX_DROP = 10;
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
  // a first guess from the file name (no reading, no cost): «BL», «invoice», «packing», «بيان»…
  function kindFromName(name) {
    var n = String(name || '').toLowerCase();
    if (/\b(b\s*\/?\s*l|bol|bill[\s_-]*of[\s_-]*lading)\b|بوليص/.test(n)) return 'bill_of_lading';
    if (/packing|بيان[\s_-]*التعبئة|تعبئة/.test(n)) return 'packing_list';
    if (/\binv(oice)?\b|commercial|فاتور/.test(n)) return 'commercial_invoice';
    if (/declaration|بيان/.test(n)) return 'customs_declaration';
    if (/appointment|tasto|موعد/.test(n)) return 'appointment';
    if (/\beir\b|empty|فارغ/.test(n)) return 'empty_return_receipt';
    return null;
  }

  /* ---------------- the view ---------------- */
  function render(root, api, param) {
    var U = Ops.ui;
    if (!U) { var d0 = document.createElement('div'); d0.className = 'alert alert-danger'; d0.textContent = 'MarsaOps.ui missing'; root.appendChild(d0); return; }
    var el = U.el, t = U.t, sc = U.scope(root), M = api.MarsaApi || window.MarsaApi;
    var isEn = typeof api.isEn === 'function' ? api.isEn() : false;
    U.clear(root);
    root.classList.add('ops-view', 'txv');
    var id = String(param || '').trim();
    if (!UUID.test(id)) { root.appendChild(U.alertBox('warning', t('txv_bad_id'))); return; }
    var S = { tx: null, lc: null, lcError: null, steps: [], docs: [], shown: null, marks: {}, reads: null, busy: false, pendingKind: null };
    var host = Ops.txHost;
    var P = {};   // the persistent nodes: head, steps pane, main pane, files pane (+ its parts)

    U.loadingInto(root);
    return fetchTx().then(function (ok) {
      if (!sc.alive()) return;
      U.doneLoading(root);
      if (!ok) return;
      var cur = currentStep(S.steps);
      S.shown = cur ? cur.code : null;
      build();
      loadDocs();
    });

    // the transaction + its lifecycle; false when the transaction itself cannot be shown (the error is on screen)
    function fetchTx() {
      return Promise.all([U.call(api, 'getTransaction', id), U.call(api, 'txLifecycle', id)]).then(function (res) {
        if (!sc.alive()) return false;
        var r = res[0];
        if (r.error) { U.clear(root); root.appendChild(U.errorState(api, r.error, function () { render(root, api, param); })); return false; }
        if (!r.data) { U.clear(root); root.appendChild(U.alertBox('warning', t('txv_not_found'))); return false; }
        S.tx = r.data;
        var l = res[1];
        S.lcError = l && l.error ? l.error : null;
        S.lc = l && !l.error ? l.data : null;   // a failed reload never keeps stale steps (the same move would be offered again)
        S.steps = stepsOf(S.lc, isEn);
        return true;
      });
    }
    function canWrite() {
      if (!S.tx || S.tx.cancelled_at) return false;
      // the old page's rule: an ops writer of the transaction's branch (canAt(t.branch_id, R.opsWriter))
      return typeof api.can === 'function' ? !!api.can('opsWriter', S.tx.branch_id || undefined) : false;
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
      return fetchTx().then(function (ok) {
        if (!ok || !sc.alive()) return;
        if (!S.steps.some(function (s) { return s.code === S.shown; })) { var c = currentStep(S.steps); S.shown = c ? c.code : null; }
        drawHead(); drawSteps(); drawMiddle(); loadDocs();
      });
    }

    function drawHead() {
      var tx = S.tx, cur = currentStep(S.steps);
      U.clear(P.head);
      var pills = [];
      if (tx.cancelled_at) pills.push(U.pill('danger', t('txv_cancelled')));
      else if (cur) pills.push(U.pill(tx.is_draft ? 'warning' : 'brand', cur.label + (cur.detail ? ' — ' + cur.detail : '')));
      else if (api.label && tx.operational_status) pills.push(U.pill('neutral', api.label('operational_status', tx.operational_status)));
      if (tx.is_draft && !tx.cancelled_at) pills.push(U.pill('warning', t('txv_draft_pending')));
      var sub = [tx.clients ? tx.clients.name_ar : null, tx.branches ? tx.branches.name_ar : null,
        api.label && tx.operation ? api.label('direction', tx.operation) : null].filter(Boolean).join(' · ');
      P.head.appendChild(el('div', { class: 'txv-head-main' }, [el('h2', { class: 'txv-title' }, [t('txv_title') + ' ', U.ltr(tx.ref)]), el('span', { class: 'txv-pills' }, pills)]));
      P.head.appendChild(el('p', { class: 'txv-sub text-sm text-muted', text: sub }));
      P.head.appendChild(el('div', { class: 'txv-head-actions' }, [el('a', { class: 'btn btn-sm btn-ghost', href: '#tx/' + tx.id, 'data-act': 'txv-old', text: t('txv_old_page') })]));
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
        var b = el('button', { type: 'button', class: 'txv-step' + (S.shown === s.code ? ' is-shown' : ''), 'data-step': s.code,
          'aria-current': s.state === 'current' ? 'step' : null, 'aria-pressed': String(S.shown === s.code) },
          [dot, el('span', { class: 'txv-step-name', text: s.label }), mark ? el('span', { class: 'sr-only', text: t('txv_needs_review') }) : null, small ? el('small', { text: small }) : null]);
        b.addEventListener('click', function () { if (S.shown === s.code) return; S.shown = s.code; drawSteps(); drawMiddle(); });
        ol.appendChild(el('li', { class: 'txv-step-li is-' + s.state }, [b]));
      });
      if (!S.steps.length) ol.appendChild(el('li', { class: 'text-sm text-muted', text: t('txv_no_steps') }));
      P.steps.appendChild(ol);
      P.steps.appendChild(el('p', { class: 'txv-note text-xs text-muted', text: t('txv_steps_note') }));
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
          S.pendingKind = KINDS.indexOf(kind) !== -1 ? kind : null;
          if (P.zone) { try { P.zone.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browsers */ } }
          if (P.input && !P.input.disabled) { try { P.input.click(); } catch (e) { /* blocked */ } }
        },
        // the checklist's «تصنيف»: the classification stays on the old page for now (its documents card)
        classifyShortcut: function () { U.toast(api, t('txv_classify_old'), 'info'); }
      };
    }
    function drawMiddle() {
      U.clear(P.main);
      P.markBox = null;
      var step = null;
      S.steps.forEach(function (s) { if (s.code === S.shown) step = s; });
      if (S.tx.cancelled_at) P.main.appendChild(U.alertBox('danger', t('txv_cancelled_note')));
      if (!step) {
        // the stages could not be read: say so (with a retry), and still show the parts of the transaction's own stage
        if (S.lcError || !S.steps.length) {
          P.main.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, [el('span', { text: t('txv_no_steps') + ' ' }),
            U.btn(t('txv_retry'), 'btn-secondary', function () { refresh(); }, { 'data-act': 'txv-retry' })]));
        }
        var own = sectionsForStages([S.tx.operational_status], Ops.txSections);
        var box0 = el('div', { class: 'txv-sections' });
        P.main.appendChild(box0);
        if (host && typeof host.mount === 'function' && own.length) host.mount(box0, own, S.tx, hooks());
        if (S.tx.is_draft && !S.tx.cancelled_at) P.main.appendChild(drawNext());
        return;
      }
      var cur = currentStep(S.steps), isCur = !!(cur && cur.code === step.code);
      P.main.appendChild(el('h3', { class: 'txv-stage-title', text: step.label + (isCur && step.detail ? ' — ' + step.detail : '') }));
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
      // the parts of the old page that belong to this stage, mounted as they are
      var ids = sectionsFor(step, Ops.txSections);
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
        more.addEventListener('toggle', function () {
          if (!more.open || moreBox.getAttribute('data-done')) return;
          moreBox.setAttribute('data-done', '1');
          if (host && typeof host.mount === 'function') host.mount(moreBox, rest, S.tx, hooks());
        });
        P.main.appendChild(more);
      }
      if (isCur) P.main.appendChild(drawNext());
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

    function drawNext() {
      var a = nextAction(S.tx, S.lc, S.steps);
      var bar = el('div', { class: 'txv-next', 'data-next': a.kind });
      var hint = null, btn = null;
      if (a.kind === 'approve') {
        btn = U.btn(t('txv_approve'), 'btn-primary', function () { focusSection('draft_approval'); }, { 'data-act': 'txv-approve' });
        hint = t('txv_approve_hint');
      } else if (a.kind === 'move') {
        btn = U.btn(a.close ? t('txv_close') : t(a.inside ? 'txv_move_inside' : 'txv_move', { to: a.label }), 'btn-primary', function (b) { move(a, b); }, { 'data-act': 'txv-move' });
        var mayMove = canMove(a);
        if (!mayMove) btn.disabled = true;
        hint = a.docs && a.docs.length ? t('txv_docs_missing', { list: a.docs.map(kindLabel).join('، ') })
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
      return bar;
    }
    function focusSection(sid) {
      var sec = P.main.querySelector('[data-section="' + sid + '"]');
      if (!sec) return;
      try { if (sec.scrollIntoView) sec.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* old browsers */ }
      var f = sec.querySelector('button:not([disabled]), a[href], input:not([disabled])');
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
      var w = canWrite();
      P.input = el('input', { type: 'file', multiple: 'multiple', class: 'txv-file', 'aria-label': t('txv_drop_aria') });
      P.zone = el('label', { class: 'dropzone txv-drop' + (w ? '' : ' is-disabled'), 'data-act': 'txv-drop' }, [
        el('span', { class: 'txv-drop-main', text: '↓ ' + t('txv_drop') }), el('small', { text: t(w ? 'txv_drop_sub' : 'txv_drop_ro') }), P.input]);
      if (!w) P.input.disabled = true;
      P.input.addEventListener('change', function () { var fs = Array.prototype.slice.call(P.input.files || []); P.input.value = ''; take(fs); });
      P.zone.addEventListener('dragover', function (e) { if (!canWrite()) return; e.preventDefault(); P.zone.classList.add('is-dragover'); });
      P.zone.addEventListener('dragleave', function () { P.zone.classList.remove('is-dragover'); });
      P.zone.addEventListener('drop', function (e) {
        e.preventDefault(); P.zone.classList.remove('is-dragover');
        if (!canWrite()) return;
        take(Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []));
      });
      pane.appendChild(P.zone);
      pane.appendChild(el('p', { class: 'txv-note text-xs text-muted', text: t('txv_drop_note') }));
      P.dropLog = el('ul', { class: 'txv-droplog', 'aria-live': 'polite' });
      pane.appendChild(P.dropLog);
      P.reads = el('div', { class: 'txv-reads' });
      pane.appendChild(P.reads);
      pane.appendChild(el('h4', { class: 'txv-docs-title', text: t('txv_files') }));
      P.docList = el('ul', { class: 'txv-docs' });
      pane.appendChild(P.docList);
      return pane;
    }
    function kindLabel(k) {
      var s = api.label ? api.label('document_kind', k) : null;
      if (s && s !== k) return s;
      var own = t('txv_kind_' + k);
      return own !== 'txv_kind_' + k ? own : k;
    }
    function loadDocs() {
      Promise.all([U.call(api, 'listDocuments', { transactionId: id }),
        M && typeof M.getTransactionShipment === 'function' ? U.call(api, 'getTransactionShipment', id) : null,
        M && typeof M.getTransactionDeclaration === 'function' ? U.call(api, 'getTransactionDeclaration', id) : null]).then(function (res) {
        if (!sc.alive()) return;
        S.docs = res[0] && !res[0].error ? U.rowsOf(res[0].data).filter(function (d) { return d && !d.voided_at; }) : [];
        var sh = res[1] && !res[1].error ? res[1].data : null, dc = res[2] && !res[2].error ? res[2].data : null;
        var sd = sh && sh.shipment_data;
        S.reads = { bl: !!(sd && (sd.bl_number || sd.consignee_name)), invoice: !!(sh && Array.isArray(sh.invoice_items) && sh.invoice_items.length) || !!(sd && sd.invoice_number),
          packing: !!(sh && Array.isArray(sh.packing_items) && sh.packing_items.length), declaration: !!(dc && (dc.declaration || dc.declaration_no || dc.id)) || !!S.tx.declaration_no };
        drawDocList(); drawReads();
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
      if (!S.docs.length) { P.docList.appendChild(el('li', { class: 'text-sm text-muted', text: t('txv_no_files') })); return; }
      S.docs.forEach(function (d) {
        var isPdf = /pdf/i.test(d.mime_type || ''), isImg = /^image\//i.test(d.mime_type || '');
        var open = el('button', { type: 'button', class: 'txv-doc', 'data-doc': d.id, title: d.original_name || '' }, [
          el('span', { class: 'txv-doc-ico', 'aria-hidden': 'true', text: isPdf ? 'PDF' : isImg ? 'IMG' : 'FILE' }),
          el('span', { class: 'txv-doc-kind', text: kindLabel(d.classification || d.kind || 'other') }),
          el('small', { class: 'txv-doc-name', text: d.original_name || '' })]);
        open.addEventListener('click', function () {
          U.call(api, 'documentUrl', d, 120).then(function (r) {
            if (r && !r.error && r.data) { try { window.open(r.data, '_blank', 'noopener'); } catch (e) { /* popup blocked */ } }
            else U.toast(api, U.errMsg(r && r.error, api), 'danger');
          });
        });
        P.docList.appendChild(el('li', null, [open]));
      });
    }
    // one row per dropped file: the type (guessed from the name, or preset by the checklist's «رفع») → «احفظ» → saved
    function take(files) {
      if (!files.length || !canWrite()) return;
      if (files.length > MAX_DROP) { U.toast(api, t('txv_drop_many', { n: MAX_DROP }), 'warning'); files = files.slice(0, MAX_DROP); }
      var preset = S.pendingKind; S.pendingKind = null;
      files.forEach(function (f) { fileRow(f, preset); });
    }
    function fileRow(file, preset) {
      var state = el('span', { class: 'txv-dl-state' });
      var li = el('li', { class: 'txv-dl' }, [el('span', { class: 'txv-dl-name', text: file.name || '' }), state]);
      P.dropLog.insertBefore(li, P.dropLog.firstChild);
      var set = function (txt, tone) { state.textContent = txt; if (tone) li.setAttribute('data-tone', tone); else li.removeAttribute('data-tone'); };
      if (file.size > MAX_FILE) { set(t('txv_dl_big'), 'danger'); return; }
      var guess = preset || kindFromName(file.name);
      var sel = el('select', { class: 'form-control form-control-sm', 'aria-label': t('txv_pick_kind') },
        [el('option', { value: '', text: t('txv_pick_kind') })].concat(KINDS.map(function (k) { return el('option', { value: k, text: kindLabel(k) }); })));
      if (guess) sel.value = guess;
      var ctl = {};
      ctl.save = U.btn(t('txv_dl_save'), 'btn-primary', function () { saveFile(file, sel.value, li, set, sel, ctl); }, { 'data-act': 'txv-save' });
      ctl.drop = U.btn(t('txv_dl_drop'), 'btn-ghost', function () { if (li.parentNode) li.parentNode.removeChild(li); }, { 'data-act': 'txv-discard' });
      if (!guess) ctl.save.disabled = true;
      sel.addEventListener('change', function () { ctl.save.disabled = !sel.value; });
      set(guess ? t(preset ? 'txv_dl_preset' : 'txv_dl_guess') : t('txv_dl_pick'), guess ? '' : 'warning');
      li.appendChild(el('div', { class: 'txv-dl-acts' }, [sel, ctl.save, ctl.drop]));
    }
    function saveFile(file, kind, li, set, sel, ctl) {
      if (!kind || !canWrite()) return;
      sel.disabled = ctl.save.disabled = ctl.drop.disabled = true;
      set(t('txv_dl_saving'), '');
      // the upload goes on even if the screen is left meanwhile (the file is never lost); only the row update needs the screen
      U.call(api, 'uploadDocument', { file: file, transactionId: id, kind: kind, source: 'upload' }).then(function (r) {
        var code = r && r.error ? U.errCode(r.error) : null;
        if (!sc.alive()) return;
        if (r && r.error && !(r.data && r.data.id)) {
          sel.disabled = ctl.drop.disabled = false; ctl.save.disabled = !sel.value;
          set(code === 'DUPLICATE' || code === 'MRS_DUPLICATE' || code === '23505' ? t('txv_dl_dup') : U.errMsg(r.error, api), 'danger');
          return;
        }
        if (r && r.error) { set(t('txv_dl_partial'), 'warning'); loadDocs(); return; }
        var acts = li.querySelector('.txv-dl-acts'); if (acts && acts.parentNode) acts.parentNode.removeChild(acts);
        set(t('txv_dl_saved', { kind: kindLabel(kind) }), 'success');
        markStage(kind, file.name || '');
        loadDocs();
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
    _pure: { stepsOf: stepsOf, currentStep: currentStep, stepOfStage: stepOfStage, sectionsFor: sectionsFor, sectionsForStages: sectionsForStages,
      nextAction: nextAction, kindFromName: kindFromName, SECTIONS_OF: SECTIONS_OF, STAGE_OF_KIND: STAGE_OF_KIND, KINDS: KINDS }
  };
})();
