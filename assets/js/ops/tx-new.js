/* =====================================================================
   مرسى | MARSA — the start of a RUNNING transaction (owner decision 2026-12-14: ONE «معاملة جديدة» → «معاملة جارية»):
   admin.html#tx_new (new) and admin.html#tx_new/<doc batch id> (resume a draft batch made from «الوارد اليوم» or an
   earlier visit). Owner design docs/owner/new-tx-flow-redesign-2026-12-01.md ب: the same three panes as #txv
   (ops/tx-view.js, assets/css/pages/txv.css):
     - right:  the steps of a transaction, all waiting, step 1 «المستندات والعميل» the current one;
     - middle: the branch (only when the person works in more than one), the client (Ops.ui.clientCombo + «عميل جديد»),
               operation / mode / Ro-Ro (the createDraftTransaction rules of MarsaMatchCore.draftPayload, shared with
               ocr-match.js) and ONE main button «إنشاء المعاملة» (disabled with the reason in words);
     - left:   «أسقط أي مستند هنا»: files go through the inbox reading pipeline (window.MarsaInboxIntake →
               window.MarsaInboxQueue.ingest → run): stored before anything is read, the SERVER classifies and reads
               (nothing is guessed from the file name); each file shows its kind, its numbers and its state in words.
   «إنشاء المعاملة» (the staff click is the human confirmation, CLAUDE.md rule 16):
     inboxNewTransaction (the B/L / invoice / packing list items the server allows: item.can_new_tx) → the doc batch
     (the hash becomes #tx_new/<batch> so a reload resumes) → mergeDocBatch → getDocBatch → saveDocBatchDraft (+ client)
     → createDraftTransaction (one idempotency key per request signature, MarsaMatchCore.draftKey) → inboxConfirm
     (mode attach) for EVERY file of this screen (declarations, appointment cards and other files included) → #txv/<id>.
   Errors in words: MRS_DUPLICATE_TX (checkTxDuplicates → «افتح المعاملة الموجودة» links), MRS_DOC_BATCH_STALE (the batch
   is read again and the creation retried once), MRS_REQUIRED <field> (bl_number / containers / chassis_no …), the day's
   AI quota / budget pause of the reading queue. A file not attached is listed with «أعد المحاولة» (never lost).
   People without the msgTriage role cannot use the inbox pipeline: the screen says so (no other way, owner decision).
   Every name, number and value is DATA: MarsaOps.ui builders only (textContent / createElement), never markup strings.
   Strings: 'ops.txn_*' (assets/i18n/ops.js) + the inbox words 'inbx.*' (assets/i18n/inbx.js). ES5. No DB change.
   ===================================================================== */
(function () {
  'use strict';
  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // the steps shown before the transaction exists (its real steps come from the settings once it is created, in #txv)
  var STEPS = ['docs', 'decl', 'appt', 'return', 'bill'];
  // the inbox states a file can be attached from (public.inbox_confirm)
  var ATTACH_STATES = ['ready', 'attachment', 'failed', 'awaiting_tx'];
  var READING = { registered: 1, stored: 1, queued: 1, reading: 1 };
  var POLL_MS = 2500, POLL_MAX = 480;   // ≈ 20 minutes of polling while files are being read
  var STORE = 'marsa_txnew_';           // sessionStorage: <batch id> → the other file ids of this screen (a reload keeps them)
  var REQ_FIELDS = ['bl_number', 'containers', 'chassis_no', 'client_id', 'branch_id', 'version', 'new_transaction', 'doc_batch'];

  /* ---------------- pure helpers (tested) ---------------- */
  function isUuid(s) { return UUID.test(String(s || '')); }
  function list(a) { return Array.isArray(a) ? a : []; }
  // a file's phase on this screen: reading | ready (attachable) | skip (duplicate / known / hidden / confirmed elsewhere)
  function phaseOf(it) {
    if (!it || !it.state) return 'reading';
    if (it.hidden || it.display === 'hidden') return 'skip';
    if (it.display === 'not_stored') return 'skip';
    if (READING[it.state]) return 'reading';
    if (ATTACH_STATES.indexOf(it.state) !== -1) return 'ready';
    return 'skip';
  }
  // the items that make the new transaction (the server's rule: item.can_new_tx), at most 20 (inbox_new_transaction)
  function mainIds(items) {
    return list(items).filter(function (it) { return it && it.can_new_tx && phaseOf(it) === 'ready'; }).map(function (it) { return it.id; }).slice(0, 20);
  }
  function hasBl(items) {
    return list(items).some(function (it) { return it && it.kind === 'bill_of_lading' && (it.can_new_tx || it.state === 'awaiting_tx'); });
  }
  // the files attached to the new transaction (every file of the screen that is not a duplicate / known / hidden one)
  function attachList(items) {
    return list(items).filter(function (it) { return it && phaseOf(it) === 'ready' && it.stored !== false; });
  }
  // why «إنشاء المعاملة» is disabled (an ops.txn_why_* key), or null when it may be clicked.
  // st = {busy, items, resume (a batch exists), txId, clientId, mode, roro, chassis, needConfirm, confirmed, closed}
  function createGate(st) {
    st = st || {};
    var items = list(st.items);
    if (st.closed) return 'txn_why_closed';
    if (st.busy) return 'txn_why_busy';
    if (st.txId) return null;
    if (!st.resume && !items.length) return 'txn_why_files';
    if (items.some(function (it) { return phaseOf(it) === 'reading'; })) return 'txn_why_reading';
    if (!st.resume) {
      if (!mainIds(items).length) return 'txn_why_main';
      if (st.mode !== 'land' && !hasBl(items)) return 'txn_why_bl';
    }
    if (!isUuid(st.clientId)) return 'txn_why_client';
    if (st.roro && !String(st.chassis || '').trim()) return 'txn_why_chassis';
    if (st.needConfirm && !st.confirmed) return 'txn_why_confirm';
    return null;
  }
  // MRS_REQUIRED <field> → its words key (ops.txn_req_<field>), else the generic one
  function requiredKey(field) {
    var f = String(field || '').replace(/[^a-z_]/g, '');
    return REQ_FIELDS.indexOf(f) !== -1 ? 'txn_req_' + f : 'txn_req_other';
  }
  // the checkTxDuplicates input of a merged draft: {blNumber, containers[]} | null
  function dupInput(draft) {
    var s = (draft && draft.shipment) || {};
    var bl = s.bl_number != null ? String(s.bl_number).trim() : '';
    if (!bl) return null;
    var ctr = list(s.containers).map(function (c) { return c && (c.container_number || c.container_no || c.number); }).filter(Boolean).map(String);
    return { blNumber: bl, containers: ctr };
  }
  // the transactions with the same B/L + unit (checkTxDuplicates.duplicates) → [{id, ref}] once each, visible ones only
  function dupLinks(res) {
    var out = [], seen = {};
    list(res && res.duplicates).forEach(function (d) {
      if (!d || !isUuid(d.transaction_id) || seen[d.transaction_id]) return;
      seen[d.transaction_id] = true;
      out.push({ id: d.transaction_id, ref: d.ref || String(d.transaction_id).slice(0, 8) });
    });
    return out;
  }
  // the client suggested from the importer name (match_client_v2 through MarsaDocBatch.pure.matchView when loaded)
  function suggestionOf(res) {
    if (!res) return null;
    var c = list(res.candidates).slice().sort(function (a, b) { return (Number(b.confidence) || 0) - (Number(a.confidence) || 0); });
    var best = res.suggested && res.best && isUuid(res.best.client_id) ? res.best.client_id : null;
    if (!best || res.conflict) return null;
    var row = c.filter(function (x) { return x && x.client_id === best; })[0] || {};
    return { id: best, name_ar: row.name_ar || null, name_en: row.name_en || null };
  }
  function storeKey(batchId) { return STORE + String(batchId || ''); }

  /* ---------------- the view ---------------- */
  function render(root, api, param) {
    var U = Ops.ui;
    if (!U) { var d0 = document.createElement('div'); d0.className = 'alert alert-danger'; d0.textContent = 'MarsaOps.ui missing'; root.appendChild(d0); return; }
    var el = U.el, t = U.t, sc = U.scope(root), M = api.MarsaApi || window.MarsaApi;
    var CORE = window.MarsaMatchCore || null;
    var isEn = typeof api.isEn === 'function' ? api.isEn() : false;
    U.clear(root);
    root.classList.add('ops-view', 'txv', 'txv-new');
    var orgId = api.orgId || null;
    var batchParam = String(param || '').trim();
    if (batchParam && !isUuid(batchParam)) { root.appendChild(U.alertBox('warning', t('txn_bad_id'))); return; }
    // the inbox pipeline needs the msgTriage role (inbox_register_files / inbox_new_transaction / inbox_confirm)
    if (!U.can(api, 'msgTriage')) {
      root.appendChild(U.head(t('txn_title'), null));
      root.appendChild(U.alertBox('warning', t('txn_no_role')));
      return;
    }
    if (!window.MarsaInboxQueue || !window.MarsaInboxIntake || !CORE || typeof CORE.draftPayload !== 'function') {
      root.appendChild(U.head(t('txn_title'), null));
      root.appendChild(U.alertBox('danger', t('txn_queue_missing')));
      return;
    }
    var branches = list(api.branches).filter(function (b) {
      return b && b.id && b.is_active !== false && typeof api.can === 'function' && api.can('opsWriter', b.id) && api.can('msgTriage', b.id);
    });
    // the two roles in ONE branch (create_doc_batch: ops writer; inbox_register_files / inbox_confirm: msgTriage at that
    // branch) — the same rule as the «معاملة جارية» choice of admin.js newTxAsk (a direct #tx_new link included)
    if (!branches.length) {
      root.appendChild(U.head(t('txn_title'), null));
      root.appendChild(U.alertBox('warning', t('txn_no_role')));
      return;
    }
    // no branch where this person may both create and upload (e.g. msgTriage at one branch, opsWriter at another)
    if (!branches.length && list(api.branches).length) {
      root.appendChild(U.head(t('txn_title'), null));
      root.appendChild(U.alertBox('warning', t('txn_no_role')));
      return;
    }
    var S = {
      batchId: batchParam || null, batch: null, closed: false, items: {}, order: [], rows: [], upBatch: 0, pending: [],
      branchId: branches.length === 1 ? branches[0].id : null, clientId: null, clientName: null,
      operation: 'import', mode: 'sea', roro: false, chassis: '', plate: '',
      importer: null, suggest: null, matchAsked: false, confirmed: false,
      busy: false, step: '', error: null, dups: null, paused: null, version: null, draft: null, staleRetried: false,
      txId: null, ref: null, createKey: null, attachRes: {}, polls: 0, pollTimer: null
    };
    var P = {};
    var intake = null;

    function I18() { return window.MarsaI18n || null; }
    function ix(k, vars) {
      var I = I18(), key = 'inbx.' + k;
      if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
      return k;
    }
    function ixHas(k) { return ix(k) !== k; }
    function kindWord(k) { return k && ixHas('kind_' + k) ? ix('kind_' + k) : ix('kind_none'); }
    function genKey() { return typeof api.newIdemKey === 'function' ? api.newIdemKey() : null; }
    function items() { return S.order.map(function (id) { return S.items[id]; }).filter(Boolean); }
    function errWords(e) {
      var c = U.errCode(e);
      if (c === 'MRS_REQUIRED') return t(requiredKey(e && e.field));
      if (c && U.has('txn_err_' + c)) return t('txn_err_' + c);
      if (c && ixHas('err_' + c)) return ix('err_' + c);
      return U.errMsg(e, api);
    }
    function remember() {
      if (!S.batchId) return;
      try {
        var extra = S.order.filter(function (id) { var it = S.items[id]; return it && it.doc_batch_id !== S.batchId; });
        if (window.sessionStorage) window.sessionStorage.setItem(storeKey(S.batchId), JSON.stringify(extra.slice(0, 200)));
      } catch (e) { /* this tab only */ }
    }
    function remembered(batchId) {
      try {
        var v = window.sessionStorage ? window.sessionStorage.getItem(storeKey(batchId)) : null;
        var a = v ? JSON.parse(v) : [];
        return list(a).filter(isUuid);
      } catch (e) { return []; }
    }
    function forget() { try { if (S.batchId && window.sessionStorage) window.sessionStorage.removeItem(storeKey(S.batchId)); } catch (e) { /* ignore */ } }

    build();
    if (S.batchId) loadBatch(); else drawAll();
    return null;

    /* ---- layout (built once) ---- */
    function build() {
      P.head = el('header', { class: 'app-card txv-head' });
      P.steps = el('aside', { class: 'app-card txv-pane txv-pane-steps' });
      P.main = el('main', { class: 'app-card txv-pane txv-pane-main', 'aria-live': 'polite' });
      P.docs = buildDocs();
      root.appendChild(P.head);
      root.appendChild(el('div', { class: 'txv-grid' }, [P.steps, P.main, P.docs]));
      drawHead(); drawSteps();
    }
    function drawAll() { drawHead(); drawMain(); drawFiles(); }
    function drawHead() {
      U.clear(P.head);
      var back = el('a', { class: 'btn btn-sm btn-ghost txv-back', href: '#register', 'data-act': 'txn-back', text: t('txv_back_register') });
      var pills = [U.pill('brand', t('txn_running'))];
      if (S.batch && S.batch.bl_number) pills.push(el('span', { class: 'txv-new-bl' }, [t('txn_bl') + ' ', U.ltr(S.batch.bl_number)]));
      P.head.appendChild(el('div', { class: 'txv-head-main' }, [back, el('h2', { class: 'txv-title', text: t('txn_title') }), el('span', { class: 'txv-pills' }, pills)]));
      P.head.appendChild(el('p', { class: 'txv-sub text-sm text-muted', text: S.batchId ? t('txn_sub_resume') : t('txn_sub') }));
    }
    function drawSteps() {
      U.clear(P.steps);
      var ol = el('ol', { class: 'txv-steps', 'aria-label': t('txv_steps_aria') });
      STEPS.forEach(function (code, i) {
        var cur = i === 0;
        ol.appendChild(el('li', { class: 'txv-step-li is-' + (cur ? 'current' : 'todo') }, [
          el('div', { class: 'txv-step' + (cur ? ' is-shown' : ''), 'data-step': code, 'aria-current': cur ? 'step' : null }, [
            el('span', { class: 'txv-dot txv-dot-' + (cur ? 'current' : 'todo'), 'aria-hidden': 'true' }),
            el('span', { class: 'txv-step-name', text: t('txn_step_' + code) }), cur ? el('small', { text: t('txv_now') }) : null])]));
      });
      P.steps.appendChild(ol);
      P.steps.appendChild(el('p', { class: 'txv-note text-xs text-muted', text: t('txn_steps_note') }));
    }

    /* ---- resume: an existing draft batch ---- */
    function loadBatch() {
      U.loadingInto(P.main);
      U.call(api, 'getDocBatch', S.batchId).then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(P.main);
        if (r.error || !r.data) {
          P.main.appendChild(r.error ? U.errorState(api, r.error, loadBatch) : U.alertBox('warning', t('txn_batch_missing')));
          return;
        }
        takeBatch(r.data);
        if (S.batch.client_id && !S.clientId) { S.clientId = S.batch.client_id; S.clientName = S.batch.client_name || null; }
        if (S.batch.importer_name) askMatch(S.batch.importer_name);
        drawAll();
        return loadBatchItems();
      });
    }
    function takeBatch(b) {
      S.batch = b;
      if (typeof b.version === 'number') S.version = b.version;
      if (b.branch_id && !S.branchId) S.branchId = b.branch_id;
      if (b.transaction_id) { S.txId = b.transaction_id; S.ref = b.transaction_ref || null; }
      S.closed = !b.transaction_id && b.status && b.status !== 'draft';
    }
    // the files of the batch (inbox items waiting for this transaction) + the other files dropped here before a reload
    function loadBatchItems() {
      return U.call(api, 'inboxList', orgId, { state: 'awaiting_tx', limit: 200 }).then(function (r) {
        if (!sc.alive()) return;
        var rows = r && !r.error && r.data ? list(r.data.items) : [];
        rows.forEach(function (it) { if (it && it.doc_batch_id === S.batchId) track(it); });
        var extra = remembered(S.batchId).filter(function (id) { return !S.items[id]; });
        extra.forEach(function (id) { track({ id: id }); });
        drawFiles(); drawMain();
        if (extra.length) poll(true);
      });
    }

    /* ---- the files: intake → the inbox queue → the server reads ---- */
    function buildDocs() {
      var pane = el('aside', { class: 'app-card txv-pane txv-pane-docs' });
      P.zone = el('div', { class: 'dropzone txv-drop txv-new-drop', tabindex: '0', 'data-act': 'txn-drop', role: 'group', 'aria-label': t('txn_drop') }, [
        el('span', { class: 'txv-drop-main', text: '↓ ' + t('txn_drop') }), el('small', { text: t('txn_drop_sub') })]);
      P.pick = el('div', { class: 'txv-new-pick' });
      pane.appendChild(P.zone);
      pane.appendChild(P.pick);
      P.readNote = el('div', { class: 'txv-new-readnote', 'aria-live': 'polite' });
      pane.appendChild(P.readNote);
      pane.appendChild(el('h4', { class: 'txv-docs-title', text: t('txn_files') }));
      P.fileList = el('ul', { class: 'txv-droplog txv-new-files', 'aria-live': 'polite' });
      pane.appendChild(P.fileList);
      intake = window.MarsaInboxIntake.attach(pane, { dropTarget: P.zone, onEntries: function (entries, via) { ingest(entries, via); } });
      P.pick.appendChild(U.btn(ix('pick_files'), 'btn-sm btn-secondary', function () { if (intake) intake.pickFiles(); }, { 'data-act': 'txn-pick-files' }));
      P.pick.appendChild(U.btn(ix('pick_folder'), 'btn-sm btn-ghost', function () { if (intake) intake.pickFolder(); }, { 'data-act': 'txn-pick-folder' }));
      P.zone.addEventListener('click', function (e) { if (e && e.target && e.target.closest && e.target.closest('button')) return; if (intake) intake.pickFiles(); });
      P.zone.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && intake) { e.preventDefault(); intake.pickFiles(); } });
      return pane;
    }
    function needBranch() { return branches.length > 1 && !S.branchId; }
    function ingest(entries, via) {
      if (!sc.alive()) return Promise.resolve(null);
      if (S.txId) { U.toast(api, t('txn_after_create'), 'warning'); return Promise.resolve(null); }
      if (needBranch()) {
        // kept (a pasted image cannot be pasted again): saved as soon as the branch is chosen
        S.pending.push({ entries: entries, via: via });
        U.toast(api, t('txn_pick_branch_first'), 'warning');
        drawMain();
        return Promise.resolve(null);
      }
      var q = window.MarsaInboxQueue, I = window.MarsaInboxIntake;
      var sp = I.split(entries);
      var b = ++S.upBatch;
      sp.refused.forEach(function (x, k) { upsert({ client_key: 'x' + k, name: x.name, status: 'rejected', reason: x.reason }, b); });
      if (!sp.ok.length) { drawFiles(); return Promise.resolve(null); }
      var ok = sp.ok.map(function (e) { return { file: e.file, folder: e.folder, ref: e.ref == null ? null : e.ref }; });
      ok.forEach(function (e, k) { upsert({ client_key: 'k' + k, name: e.file && e.file.name, status: 'saving' }, b); });
      drawFiles(); drawNext();
      return Promise.resolve(q.ingest(ok, { orgId: orgId, branchId: S.branchId || undefined, via: via, onRow: function (r) { upsert(r, b); if (sc.alive()) drawFiles(); } }))
        .then(function (res) {
          list(res && res.rows).forEach(function (r) {
            upsert(r, b);
            if (r && isUuid(r.item_id) && (r.status === 'stored' || r.status === 'duplicate' || r.status === 'known')) track({ id: r.item_id, name: r.name });
          });
          remember();
          if (!sc.alive()) return;
          drawFiles(); drawMain();
          startReading();
          poll(true);
        });
    }
    // one upload row (queue client key) per file of one drop; a stored file then shows its inbox item
    function upsert(r, b) {
      if (!r) return;
      var key = b + ':' + (r.client_key || r.name);
      var row = null;
      S.rows.forEach(function (x) { if (x.key === key) row = x; });
      if (!row) { row = { key: key }; S.rows.push(row); }
      Object.keys(r).forEach(function (k) { row[k] = r[k]; });
    }
    function track(it) {
      if (!it || !isUuid(it.id)) return;
      if (!S.items[it.id]) { S.items[it.id] = { id: it.id, name: it.name || '' }; S.order.push(it.id); }
      if (it.state) S.items[it.id] = it;
    }
    // the reading runs while this screen is open (the day's quota / the budget pause it, said in words)
    function startReading() {
      var q = window.MarsaInboxQueue;
      if (!orgId || (typeof q.isRunning === 'function' && q.isRunning({ orgId: orgId }))) return;
      var I = I18();
      Promise.resolve(q.run({ orgId: orgId, lang: I && typeof I.lang === 'function' ? I.lang() : 'ar',
        onFile: function () { if (!sc.alive()) { q.stop({ orgId: orgId }); return; } poll(true); },
        onState: function (s) {
          if (!sc.alive() || !s) return;
          S.paused = s.state === 'paused' && (s.reason === 'quota' || s.reason === 'budget') ? s.reason : null;
          drawReadNote();
        } })).then(function () { if (sc.alive()) poll(true); }, function () { /* the rows keep their state */ });
    }
    // read every file still being read (inboxGet) until none is left
    function poll(now) {
      if (S.pollTimer) { clearTimeout(S.pollTimer); S.pollTimer = null; }
      var run = function () {
        S.pollTimer = null;
        if (!sc.alive()) return;
        var ids = S.order.filter(function (id) { var it = S.items[id]; return !it.state || phaseOf(it) === 'reading'; });
        if (!ids.length) return;
        Promise.all(ids.map(function (id) { return U.call(api, 'inboxGet', id); })).then(function (res) {
          if (!sc.alive()) return;
          res.forEach(function (r) { if (r && !r.error && r.data && r.data.id) { track(r.data); takeImporter(r.data); } });
          // only the files and the main button: the client box / the typed values are never redrawn by the polling
          drawFiles(); drawNext();
          S.polls++;
          var left = S.order.some(function (id) { var it = S.items[id]; return !it.state || phaseOf(it) === 'reading'; });
          if (left && S.polls < POLL_MAX) S.pollTimer = setTimeout(run, POLL_MS);
        });
      };
      if (now) run(); else S.pollTimer = setTimeout(run, POLL_MS);
    }
    // the importer read from the B/L: the client suggested by the server (never chosen by itself)
    function takeImporter(it) {
      var name = it && it.kind === 'bill_of_lading' && it.reading ? it.reading.importer_name : null;
      if (name && !S.importer) askMatch(String(name));
    }
    function askMatch(name) {
      S.importer = String(name).split(/\r?\n/)[0].trim().slice(0, 300);
      if (!S.importer || S.matchAsked || !(M && typeof M.matchClientV2 === 'function')) return;
      S.matchAsked = true;
      U.call(api, 'matchClientV2', { orgId: orgId || undefined, name: S.importer }).then(function (r) {
        if (!sc.alive()) return;
        S.suggest = r && !r.error ? suggestionOf(r.data) : null;
        drawMain();
      });
    }
    function drawReadNote() {
      U.clear(P.readNote);
      if (S.paused) P.readNote.appendChild(U.alertBox('warning', ix('reading_' + S.paused)));
    }
    function retryReading(it, b) {
      b.disabled = true;
      Promise.resolve(window.MarsaInboxQueue.retryItem(it.id, { orgId: orgId })).then(function (r) {
        if (!sc.alive()) return;
        if (r && r.error) { b.disabled = false; U.toast(api, errWords(r.error), 'danger'); return; }
        S.items[it.id] = { id: it.id, name: it.name };
        drawFiles(); poll(false);
      });
    }
    function drawFiles() {
      U.clear(P.fileList);
      drawReadNote();
      var shown = {};
      var lis = [];
      // the files with an inbox item (the server's view of them)
      S.order.forEach(function (id) {
        var it = S.items[id];
        shown[id] = true;
        lis.push(fileRow(it));
      });
      // the upload rows that have no item (refused / failed upload / still saving)
      S.rows.forEach(function (r) {
        if (r.item_id && shown[r.item_id]) return;
        var st = r.status || 'waiting';
        var word = ixHas('up_' + st) ? ix('up_' + st) : st;
        var why = r.reason && ixHas('refuse_' + r.reason) ? ix('refuse_' + r.reason) : (st === 'failed' && r.reason ? errWords({ code: r.reason }) : null);
        var kids = [el('bdi', { class: 'txv-dl-name', dir: 'auto', text: r.name || '' }), el('span', { class: 'txv-dl-state', text: word + (why ? ' — ' + why : '') })];
        if (st === 'failed' && window.MarsaInboxQueue && typeof window.MarsaInboxQueue.retry === 'function') {
          var rb = U.btn(t('txv_retry'), 'btn-sm btn-secondary', function () {
            rb.disabled = true;
            Promise.resolve(window.MarsaInboxQueue.retry(r.client_key, { orgId: orgId })).then(function (x) {
              if (!sc.alive()) return;
              if (x) { Object.keys(x).forEach(function (k) { r[k] = x[k]; }); if (isUuid(x.item_id) && x.status === 'stored') { track({ id: x.item_id, name: x.name }); remember(); startReading(); poll(true); } }
              drawFiles(); drawNext();
            });
          }, { 'data-act': 'txn-upload-retry' });
          kids.push(rb);
        }
        lis.push(el('li', { class: 'txv-dl', 'data-up': st, 'data-tone': st === 'rejected' || st === 'failed' ? 'danger' : null }, kids));
      });
      if (!lis.length) lis.push(el('li', { class: 'text-sm text-muted', text: t('txn_no_files') }));
      lis.forEach(function (li) { P.fileList.appendChild(li); });
    }
    function fileRow(it) {
      var ph = phaseOf(it), d = it.display || (it.state ? it.state : 'reading');
      var word = ixHas('st_' + d) ? ix('st_' + d) : (ph === 'reading' ? ix('st_reading') : String(d));
      if (S.attachRes[it.id] === 'done') word = t('txn_attached');
      var kids = [el('bdi', { class: 'txv-dl-name', dir: 'auto', text: it.name || '' }),
        el('span', { class: 'txv-new-kind text-sm', text: it.state && ph !== 'reading' ? kindWord(it.kind) : '' }),
        el('span', { class: 'txv-dl-state', 'data-phase': ph, text: word })];
      var n = it.numbers || {};
      var nums = [];
      list(n.bls).slice(0, 2).forEach(function (v) { nums.push(el('span', { class: 'txv-new-num' }, [t('txn_bl') + ' ', U.ltr(v)])); });
      list(n.containers).slice(0, 3).forEach(function (v) { nums.push(el('span', { class: 'txv-new-num' }, [t('txn_ctr') + ' ', U.ltr(v)])); });
      list(n.declarations).slice(0, 1).forEach(function (v) { nums.push(el('span', { class: 'txv-new-num' }, [t('txn_decl') + ' ', U.ltr(v)])); });
      if (nums.length) kids.push(el('div', { class: 'txv-new-nums text-xs' }, nums));
      // already in a transaction: say where (when it may be seen)
      if (it.display === 'known' && it.known && it.known.visible && isUuid(it.known.transaction_id)) {
        kids.push(el('a', { class: 'text-xs', href: '#txv/' + it.known.transaction_id, 'data-act': 'txn-known' }, [ix('known_in') + ' ', U.ltr(it.known.ref || '')]));
      }
      if (ph === 'ready' && it.state === 'failed' && !S.txId) kids.push(U.btn(ix('retry'), 'btn-sm btn-ghost', function (b) { retryReading(it, b); }, { 'data-act': 'txn-read-retry' }));
      if (S.attachRes[it.id] && S.attachRes[it.id] !== 'done') kids.push(el('small', { class: 'txv-new-err', text: S.attachRes[it.id] }));
      var tone = S.attachRes[it.id] === 'done' ? 'success' : ph === 'skip' ? null : it.state === 'failed' || (S.attachRes[it.id] && S.attachRes[it.id] !== 'done') ? 'warning' : null;
      return el('li', { class: 'txv-dl', 'data-item': it.id, 'data-tone': tone }, kids);
    }

    /* ---- middle: branch, client, details, ONE main button ---- */
    function drawMain() {
      if (!P.main) return;
      U.clear(P.main);
      P.main.appendChild(el('h3', { class: 'txv-stage-title', text: t('txn_step_docs') }));
      P.main.appendChild(el('p', { class: 'txv-stage-sub text-sm text-muted', text: t('txn_stage_sub') }));
      if (S.closed) { P.main.appendChild(U.alertBox('warning', t('txn_batch_closed'))); return; }
      if (S.txId && !S.busy && !Object.keys(S.attachRes).length) {
        // a resumed batch already became a transaction: the files are attached on the click, then the transaction opens
        P.main.appendChild(U.alertBox('info', t('txn_already', { ref: S.ref || '' }), [el('a', { class: 'btn btn-sm btn-secondary', href: '#txv/' + S.txId, 'data-act': 'txn-open-tx', text: t('txn_open_tx') })]));
      }
      if (branches.length > 1 && !S.batchId) P.main.appendChild(branchRow());
      P.main.appendChild(clientBlock());
      P.main.appendChild(detailsBlock());
      P.main.appendChild(statusBlock());
      P.main.appendChild(nextBlock());
    }
    function field(label, ctl, cls) { return el('label', { class: 'txv-new-field' + (cls ? ' ' + cls : '') }, [el('span', { class: 'text-sm', text: label }), ctl]); }
    function branchRow() {
      var opts = [['', t('txn_branch_pick')]].concat(branches.map(function (b) { return [b.id, (isEn && b.name_en) || b.name_ar || b.code || String(b.id).slice(0, 8)]; }));
      var s = U.select('branch_id', t('txn_branch'), opts, S.branchId || '', function (v) {
        S.branchId = v || null;
        if (S.branchId && S.pending.length) { var w = S.pending; S.pending = []; w.forEach(function (p) { ingest(p.entries, p.via); }); }
        drawMain();
      });
      s.setAttribute('data-act', 'txn-branch');
      // the branch cannot change once a file is saved in it (the files of one transaction are of one branch)
      if (S.order.length) s.disabled = true;
      var row = field(t('txn_branch'), s);
      if (S.pending.length) row.appendChild(el('small', { class: 'text-warning', text: t('txn_waiting_branch', { n: S.pending.length }) }));
      return row;
    }
    function clientBlock() {
      var box = el('div', { class: 'txv-new-client' });
      var combo = U.clientCombo(api, { id: 'txn-client', name: 'client_id', required: true, value: S.clientId || null, valueLabel: S.clientName || null,
        ariaLabel: t('txn_client'), placeholder: t('txn_client_ph'),
        onChange: function (row) {
          S.clientId = row && row.id ? row.id : null;
          S.clientName = row ? ((isEn && row.name_en) || row.name_ar || row.name_en || null) : null;
          S.confirmed = false;
          drawMain();
        } });
      var newB = U.btn(t('txn_new_client'), 'btn-sm btn-ghost', newClient, { 'data-act': 'txn-new-client' });
      if (S.txId) newB.disabled = true;
      box.appendChild(el('div', { class: 'txv-new-field' }, [el('span', { class: 'text-sm', text: t('txn_client') }),
        combo ? combo.node : el('span', { class: 'text-sm text-muted', text: t('txn_combo_missing') }), newB]));
      if (combo && S.txId && typeof combo.disable === 'function') combo.disable(true);
      if (S.importer) box.appendChild(el('p', { class: 'text-xs text-muted txv-new-importer' }, [t('txn_importer') + ' ', el('bdi', { dir: 'auto', text: S.importer })]));
      var sg = S.suggest;
      if (sg && sg.id !== S.clientId && !S.txId) {
        var nm = (isEn && sg.name_en) || sg.name_ar || sg.name_en || String(sg.id).slice(0, 8);
        box.appendChild(el('div', { class: 'txv-new-suggest' }, [el('span', { class: 'text-sm', text: t('txn_suggest') + ' ' }), el('bdi', { dir: 'auto', text: nm }), ' ',
          U.btn(t('txn_use_suggest'), 'btn-sm btn-secondary', function () {
            S.clientId = sg.id; S.clientName = nm; S.confirmed = false; drawMain();
          }, { 'data-act': 'txn-use-suggest' })]));
      }
      if (needConfirm() && !S.txId) {
        var cb = el('input', { type: 'checkbox', 'data-act': 'txn-confirm-client' });
        cb.checked = !!S.confirmed;
        cb.addEventListener('change', function () { S.confirmed = !!cb.checked; drawMain(); });
        box.appendChild(el('label', { class: 'check txv-new-confirm text-sm' }, [cb, ' ', t('txn_confirm_client')]));
      }
      return box;
    }
    // the importer was read and the chosen client is not the one the server suggests: the staff confirm it (alias learning)
    function needConfirm() { return !!(S.importer && isUuid(S.clientId) && !(S.suggest && S.suggest.id === S.clientId)); }
    function newClient() {
      var name = S.importer || '';
      U.formModal({
        title: t('txn_new_client'), size: 'sm', submitText: t('txn_new_client_ok'),
        fields: [{ name: 'name', label: t('txn_new_client_name'), type: 'text', value: name, required: true, max: 160 }],
        validate: function (v) { return String(v.name || '').trim().length < 2 ? { name: t('txn_new_client_short') } : null; },
        submit: function (v) {
          var nm = String(v.name || '').trim().slice(0, 160);
          var row = { org_id: orgId, client_type: 'business', name_ar: nm };
          if (/[A-Za-z]/.test(nm) && !/[؀-ۿ]/.test(nm)) row.name_en = nm;
          return U.call(api, 'createClient', row);
        }
      }).then(function (c) {
        if (!c || !c.id || !sc.alive()) return;
        S.clientId = c.id; S.clientName = c.name_ar || c.name_en || null;
        // a new client made from the importer's name: the staff made that choice
        S.confirmed = true;
        U.toast(api, t('txn_client_made'), 'success');
        drawMain();
      });
    }
    function detailsBlock() {
      var lock = !!S.txId;
      var op = U.select('operation', t('txn_operation'), [['import', t('txn_op_import')], ['export', t('txn_op_export')]], S.operation, function (v) { S.operation = v === 'export' ? 'export' : 'import'; });
      var mode = U.select('mode', t('txn_mode'), [['sea', t('txn_mode_sea')], ['air', t('txn_mode_air')], ['land', t('txn_mode_land')]], S.mode, function (v) {
        S.mode = ['sea', 'air', 'land'].indexOf(v) !== -1 ? v : 'sea'; if (S.mode !== 'sea') S.roro = false; drawMain();
      });
      op.setAttribute('data-act', 'txn-operation'); mode.setAttribute('data-act', 'txn-mode');
      var box = el('div', { class: 'txv-new-details' }, [field(t('txn_operation'), op), field(t('txn_mode'), mode)]);
      if (S.mode === 'sea') {
        var rr = el('input', { type: 'checkbox', 'data-act': 'txn-roro' });
        rr.checked = !!S.roro;
        rr.disabled = lock;
        rr.addEventListener('change', function () { S.roro = !!rr.checked; drawMain(); });
        box.appendChild(el('label', { class: 'check txv-new-roro text-sm' }, [rr, ' ', t('txn_roro')]));
      }
      if (S.roro) {
        var ch = el('input', { type: 'text', class: 'form-control form-control-sm', dir: 'ltr', maxlength: 40, autocomplete: 'off', 'data-act': 'txn-chassis', value: S.chassis });
        var pl = el('input', { type: 'text', class: 'form-control form-control-sm', dir: 'ltr', maxlength: 20, autocomplete: 'off', 'data-act': 'txn-plate', value: S.plate });
        ch.addEventListener('input', function () { S.chassis = ch.value; drawNext(); });
        pl.addEventListener('input', function () { S.plate = pl.value; });
        ch.disabled = pl.disabled = lock;
        box.appendChild(field(t('txn_chassis'), ch));
        box.appendChild(field(t('txn_plate'), pl));
      }
      op.disabled = mode.disabled = lock;
      return box;
    }
    function statusBlock() {
      P.status = el('div', { class: 'txv-new-status', 'aria-live': 'polite' });
      drawStatus();
      return P.status;
    }
    function drawStatus() {
      if (!P.status) return;
      U.clear(P.status);
      if (S.busy && S.step) P.status.appendChild(U.alertBox('info', t('txn_doing_' + S.step)));
      if (S.error) {
        var acts = [];
        (S.dups || []).forEach(function (d) { acts.push(el('a', { class: 'btn btn-sm btn-secondary', href: '#txv/' + d.id, 'data-act': 'txn-dup-open' }, [t('txn_dup_open') + ' ', U.ltr(d.ref)])); });
        P.status.appendChild(U.alertBox('danger', S.error, acts));
      }
      var failed = Object.keys(S.attachRes).filter(function (id) { return S.attachRes[id] !== 'done'; });
      if (S.txId && failed.length && !S.busy) {
        P.status.appendChild(U.alertBox('warning', t('txn_attach_failed', { n: failed.length }), [
          U.btn(t('txv_retry'), 'btn-sm btn-secondary', function () { finish(); }, { 'data-act': 'txn-attach-retry' }),
          el('a', { class: 'btn btn-sm btn-ghost', href: '#txv/' + S.txId, 'data-act': 'txn-open-tx', text: t('txn_open_tx') })]));
      }
    }
    function nextBlock() {
      P.next = el('div', { class: 'txv-next txv-new-next' });
      drawNext();
      return P.next;
    }
    function gate() {
      return createGate({ busy: S.busy, items: items(), resume: !!S.batchId, txId: S.txId, clientId: S.clientId, mode: S.mode, roro: S.roro,
        chassis: S.chassis, needConfirm: needConfirm(), confirmed: S.confirmed, closed: S.closed });
    }
    function drawNext() {
      if (!P.next) return;
      U.clear(P.next);
      var why = gate();
      var b = U.btn(t(S.txId ? 'txn_finish' : 'txn_create'), 'btn-primary', create, { 'data-act': 'txn-create' });
      b.disabled = !!why;
      P.next.appendChild(b);
      if (why) P.next.appendChild(el('p', { class: 'text-sm text-muted txv-new-why', 'data-why': why, text: t(why) }));
    }

    /* ---- «إنشاء المعاملة» ---- */
    function setStep(s) { S.step = s; if (sc.alive()) { drawStatus(); drawNext(); } }
    function create() {
      if (gate()) return;
      S.busy = true; S.error = null; S.dups = null;
      drawMain();
      var p = S.txId ? Promise.resolve() : (S.batchId ? Promise.resolve() : newBatch()).then(prepare).then(makeTx);
      p.then(finish, fail);
    }
    function fail(e) {
      S.busy = false; S.step = '';
      if (!sc.alive()) return;
      var code = U.errCode(e);
      S.error = errWords(e);
      if (code === 'MRS_DUPLICATE_TX') {
        S.error = t('txn_err_MRS_DUPLICATE_TX');
        var q = dupInput(S.draft);
        if (q && M && typeof M.checkTxDuplicates === 'function') {
          if (S.roro) { q.cargoUnitType = 'roro'; q.chassisNo = String(S.chassis || '').trim(); q.containers = []; }
          q.orgId = orgId || undefined;
          U.call(api, 'checkTxDuplicates', q).then(function (r) {
            if (!sc.alive()) return;
            S.dups = r && !r.error ? dupLinks(r.data) : [];
            drawStatus();
          });
        }
      }
      drawMain();
    }
    // the main documents → one draft batch (inbox_new_transaction); the hash keeps it so a reload resumes
    function newBatch() {
      setStep('batch');
      var ids = mainIds(items()), versions = {};
      ids.forEach(function (id) { versions[id] = S.items[id].version; });
      return U.call(api, 'inboxNewTransaction', orgId, ids, versions).then(function (r) {
        if (r.error) {
          var c = U.errCode(r.error);
          // a first answer that was lost: the items already wait for a batch → that batch is used (never a second one)
          if (c === 'MRS_INBOX_STATE' || c === 'MRS_INBOX_STALE' || c === 'MRS_UNKNOWN_RESULT') return adoptBatch(ids, r.error);
          throw r.error;
        }
        return useBatch(r.data && r.data.doc_batch_id, list(r.data && r.data.items));
      });
    }
    function adoptBatch(ids, e) {
      return Promise.all(ids.map(function (id) { return U.call(api, 'inboxGet', id); })).then(function (res) {
        var got = res.map(function (r) { return r && !r.error ? r.data : null; }).filter(Boolean);
        got.forEach(track);
        // only a batch still open for these items: an item of a discarded batch is awaiting_tx too, but released (it may
        // start a new transaction again: can_new_tx) — adopting that closed batch would leave the screen stuck
        var b = got.map(function (x) {
          return x.state === 'awaiting_tx' && !x.can_new_tx && !(x.suggestion && x.suggestion.released) ? x.doc_batch_id : null;
        }).filter(isUuid)[0];
        if (!b) throw e;
        return useBatch(b, []);
      });
    }
    function useBatch(b, rows) {
      if (!isUuid(b)) throw { code: 'MRS_REQUIRED', field: 'doc_batch' };
      S.batchId = b;
      rows.forEach(track);
      remember();
      try { if (window.history && typeof window.history.replaceState === 'function') window.history.replaceState(null, '', '#tx_new/' + b); } catch (e) { /* the screen keeps the batch */ }
      return b;
    }
    // the server merge of the attached readings → the batch draft (+ the chosen client)
    function prepare() {
      setStep('draft');
      return U.call(api, 'mergeDocBatch', S.batchId).then(function (m) {
        if (m.error) throw m.error;
        return U.call(api, 'getDocBatch', S.batchId).then(function (g) {
          if (g.error) throw g.error;
          takeBatch(g.data || {});
          if (S.txId) return null;
          if (S.closed) throw { code: 'MRS_DOC_BATCH_CLOSED' };
          // a draft already saved on the batch (reviewed and corrected on the doc-batch page, or saved by an earlier click
          // here) is kept as it is; only an empty one (a batch just made from the inbox) takes the server merge
          var saved = g.data && g.data.draft && typeof g.data.draft === 'object' && Object.keys(g.data.draft).length ? g.data.draft : null;
          S.draft = saved || (m.data ? m.data.draft : null);
          var o = { version: g.data.version, clientId: S.clientId };
          if (!saved) o.draft = S.draft;
          return U.call(api, 'saveDocBatchDraft', S.batchId, o).then(function (r) {
            if (r.error) throw r.error;
            S.version = r.data.version;
            if (r.data) S.batch = r.data;
          });
        });
      });
    }
    function makeTx() {
      if (S.txId) return null;
      setStep('create');
      var pp = CORE.draftPayload({ version: S.version, clientId: S.clientId, operation: S.operation, mode: S.mode, roro: S.roro,
        chassis: S.chassis, plate: S.plate, confirmClient: !!(S.confirmed || (S.suggest && S.suggest.id === S.clientId)) });
      if (pp.error) return Promise.reject({ code: 'MRS_REQUIRED', field: pp.error === 'client' ? 'client_id' : pp.error === 'chassis' ? 'chassis_no' : 'version' });
      S.createKey = CORE.draftKey(S.createKey, pp.o, genKey);
      if (S.createKey.key) pp.o.idemKey = S.createKey.key;
      return U.call(api, 'createDraftTransaction', S.batchId, pp.o).then(function (r) {
        if (r.error) {
          // the batch changed meanwhile: read it again and create once more (once)
          if (U.errCode(r.error) === 'MRS_DOC_BATCH_STALE' && !S.staleRetried) { S.staleRetried = true; return prepare().then(makeTx); }
          throw r.error;
        }
        S.txId = r.data.transaction_id; S.ref = r.data.ref || null;
      });
    }
    // every file of this screen → the transaction's documents (inbox_confirm, mode attach), then the transaction opens
    function finish() {
      if (!S.txId) { S.busy = false; drawMain(); return; }
      S.busy = true;
      setStep('attach');
      var todo = attachList(items()).filter(function (it) { return S.attachRes[it.id] !== 'done'; });
      var chain = Promise.resolve();
      todo.forEach(function (it) { chain = chain.then(function () { return attachOne(it, false); }); });
      return chain.then(function () {
        S.busy = false; S.step = '';
        if (!sc.alive()) return;
        var bad = Object.keys(S.attachRes).filter(function (id) { return S.attachRes[id] !== 'done'; });
        drawFiles(); drawMain();
        if (bad.length) return;
        forget();
        U.toast(api, t('txn_done', { ref: S.ref || '' }), 'success');
        U.go(api, '#txv/' + S.txId);
      });
    }
    function attachOne(it, again) {
      return U.call(api, 'inboxGet', it.id).then(function (g) {
        var cur = g && !g.error && g.data ? g.data : it;
        track(cur);
        if (cur.state === 'confirmed') { S.attachRes[it.id] = cur.transaction_id === S.txId ? 'done' : t('txn_attach_other'); return null; }
        if (phaseOf(cur) !== 'ready') { S.attachRes[it.id] = t('txn_attach_state'); return null; }
        var payload = { version: cur.version, transaction_id: S.txId, mode: 'attach' };
        var scope = 'txn-attach:' + it.id;
        var key = U.idemKey(api, scope, payload);
        return U.call(api, 'inboxConfirm', it.id, payload, key).then(function (r) {
          U.idemSettle(scope, r.error);
          if (!r.error) { S.attachRes[it.id] = 'done'; return null; }
          if (U.errCode(r.error) === 'MRS_INBOX_STALE' && !again) return attachOne(it, true);
          S.attachRes[it.id] = errWords(r.error);
          return null;
        });
      });
    }
  }

  Ops.views.tx_new = {
    allow: 'opsWriter', titleKey: 'ops.txn_nav', icon: 'plus', nav: false,
    render: function (root, api, param) { return render(root, api, param); },
    _pure: { phaseOf: phaseOf, mainIds: mainIds, hasBl: hasBl, attachList: attachList, createGate: createGate, requiredKey: requiredKey,
      dupInput: dupInput, dupLinks: dupLinks, suggestionOf: suggestionOf, storeKey: storeKey, STEPS: STEPS, ATTACH_STATES: ATTACH_STATES }
  };
})();
