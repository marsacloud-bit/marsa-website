/* ==========================================================================
   مرسى | MARSA — draft transaction + approval on the transaction screen (#txv/<id>, and «عرض كامل» #tx/<id>)  →  MarsaOps.txDraft
   --------------------------------------------------------------------------
   Contract: docs/online/LEGACY_DOCS_AR.md + LEGACY_DECL_AR.md (migration 20261127000100_tx_draft_approval.sql).
   Loaded after tx-appt.js (and doc-match.js + match-core.js), before admin.js. Section 'draft_approval' (order 4, placement
   'top': above the readiness banner), shown only while the transaction is a DRAFT (tx.is_draft), or as one line
   «معتمدة بتاريخ …» after its approval:
     * badge «مسودة — بانتظار البيان التحضيري» (no declaration yet: the staff enter it in Fasah, Fasah issues the
       declaration) with «قراءة البيان التحضيري» → ocr.html#decl-tx=<id> and «كشف إدخال فسح» (ops/fasah-sheet.js);
     * once the declaration reading is confirmed (owner decision 2026-12-12 (5), «الاعتماد في مكان واحد»): the card runs the
       three-way match HERE from the readings already saved on the transaction (listExtractions + getExtraction →
       MarsaMatchCore.compute with the matching page's engine and strict level; no AI reading, no quota), says the result
       in words with an expandable table of the differences only, reuses an identical saved match or saves this one
       (saveDocumentMatch, the same RPC ocr.html#match-tx uses) and ends in ONE «اعتماد المعاملة»
       (MarsaApi.approveTransaction). A match that is not a clean «match» needs the confirmation checkbox and a note, as
       before; the server checks the same rules again. «فتح المطابقة التفصيلية» (ocr.html#match-tx) stays a small fallback
       link. Without the engine (older page) the card falls back to the saved match + the link.
   * Read side: MarsaApi.getTransactionApproval (one call). Strings: namespace 'decl' (assets/i18n/decl.js, ar + en).
   * Server data only via textContent / createElement (api.el). ES5, no library.
   ========================================================================== */
(function () {
  'use strict';

  var I = window.MarsaI18n;
  var OPS = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  if (!Array.isArray(OPS.txSections)) OPS.txSections = [];

  function T(k, vars) {
    var key = 'decl.' + k;
    if (!I || typeof I.t !== 'function') return k;
    var s = I.t(key, vars);
    return s === key ? k : s;
  }
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function uploadLink(txId) { return 'ocr.html#decl-tx=' + encodeURIComponent(String(txId || '')); }
  function matchLink(txId, extId) {
    return 'ocr.html#match-tx=' + encodeURIComponent(String(txId || '')) + (UUID.test(String(extId || '')) ? '&decl=' + encodeURIComponent(String(extId)) : '');
  }
  // the state of the section from get_transaction_approval → { show, stage: 'approved' | 'await_decl' | 'await_match' |
  //   'ready' | 'none', badgeKey, tone, match: {id, overall, counts, clean} | null, needConfirm, canApprove }
  function draftView(a) {
    a = a || {};
    if (!a.is_draft) {
      return a.approved_at ? { show: true, stage: 'approved', badgeKey: 'txd_badge_approved', tone: 'success', match: null, needConfirm: false, canApprove: false }
        : { show: false, stage: 'none', badgeKey: null, tone: 'muted', match: null, needConfirm: false, canApprove: false };
    }
    var appr = a.declaration_approval && UUID.test(String(a.declaration_approval.extraction_id || '')) ? a.declaration_approval : null;
    if (!appr) return { show: true, stage: 'await_decl', badgeKey: 'txd_badge_await_decl', tone: 'warning', match: null, needConfirm: false, canApprove: false };
    var m = a.last_three_way_match && UUID.test(String(a.last_three_way_match.id || '')) ? a.last_three_way_match : null;
    // only a match on THIS declaration reading counts (the server refuses another one: MRS_INVALID match_id)
    if (m && m.declaration_extraction_id && m.declaration_extraction_id !== appr.extraction_id) m = null;
    if (!m) return { show: true, stage: 'await_match', badgeKey: 'txd_badge_await_match', tone: 'info', match: null, needConfirm: false, canApprove: false };
    var c = m.counts || {};
    var clean = m.overall === 'match' && !(Number(c.mismatch) > 0) && !(Number(c.missing) > 0);
    // UI/UX audit: a saved match changes the badge to «جاهزة للاعتماد» (green when clean, yellow when it needs confirmation)
    return { show: true, stage: 'ready', badgeKey: 'txd_badge_ready', tone: clean ? 'success' : 'warning',
      match: { id: m.id, overall: m.overall, counts: { match: Number(c.match) || 0, mismatch: Number(c.mismatch) || 0, partial: Number(c.partial) || 0,
        missing: Number(c.missing) || 0 }, clean: clean, created_at: m.created_at || null }, needConfirm: !clean, canApprove: true };
  }
  // the approveTransaction options → { o } | { error: 'match' | 'confirm' | 'note' }
  function approvePayload(view, form) {
    form = form || {};
    if (!view || !view.canApprove || !view.match) return { error: 'match' };
    var note = String(form.note || '').trim().slice(0, 1000);
    var o = { matchId: view.match.id };
    if (view.needConfirm) {
      if (!form.confirm) return { error: 'confirm' };
      if (!note) return { error: 'note' };
      o.confirmMismatch = true;
    }
    if (note) o.note = note;
    if (form.idemKey) o.idemKey = form.idemKey;
    return { o: o };
  }
  var OVERALL_TONE = { match: 'success', review: 'warning', mismatch: 'danger' };

  function call(api, name) {
    var A = api && (api.MarsaApi || api), f = A && A[name];
    var args = Array.prototype.slice.call(arguments, 2);
    if (typeof f !== 'function') return Promise.resolve({ data: null, error: { code: 'MRS_UNAVAILABLE', message: name } });
    return Promise.resolve().then(function () { return f.apply(A, args); })
      .then(function (r) { return r || { data: null, error: null }; }, function (e) { return { data: null, error: { message: String(e && e.message || e) } }; });
  }
  function errText(api, e) { return api && typeof api.errText === 'function' ? api.errText(e) : ((e && e.message) || String(e)); }

  // owner stage 3ب (2026-11-20): the same four steps as «معاملة جديدة بالقراءة» (ocr.html#new-tx) continue here — the
  // client and the documents done, the preliminary declaration the current step (read → match → approve), the appointment
  // card + transport still locked, with the storage-invoice reminder
  function stepsStrip(el, v) {
    var step = function (n, key, state, extra) {
      return el('li', { class: 'txd-step is-' + state }, [
        el('span', { class: 'txd-step-num', 'aria-hidden': 'true', text: state === 'done' ? '✓' : String(n) }),
        el('div', { class: 'txd-step-body' }, [el('strong', { class: 'txd-step-title', text: T(key) }),
          el('span', { class: 'ops-sr', text: ' — ' + T('txd_step_state_' + state) }), extra || null])
      ]);
    };
    return el('ol', { class: 'txd-steps', 'aria-label': T('txd_steps_label') }, [
      step(1, 'txd_step_client', 'done'),
      step(2, 'txd_step_docs', 'done'),
      step(3, 'txd_step_decl', 'active', el('span', { class: 'txd-step-hint', text: T(v.stage === 'await_decl' ? 'txd_step_decl_hint_read' : 'txd_step_decl_hint_match') })),
      step(4, 'txd_step_appt', 'locked', el('span', { class: 'txd-step-remind', role: 'note', text: '! ' + T('txd_step_appt_storage') }))
    ]);
  }

  // the match counts in words with their colour (UI/UX audit: «3 مطابق · 1 جزئي · 2 مختلف · 0 ناقص», never symbols alone)
  var COUNT_TONE = { match: 'success', partial: 'warning', mismatch: 'danger', missing: 'warning' };
  function countWords(el, counts) {
    return el('span', { class: 'txd-counts' }, ['match', 'partial', 'mismatch', 'missing'].map(function (k) {
      var n = Number(counts && counts[k]) || 0;
      return el('span', { class: 'badge badge-sm badge-' + (n ? COUNT_TONE[k] : 'muted') + ' txd-count', 'data-count': k, text: T('txd_cnt_' + k, { n: n }) });
    }));
  }

  /* ---------------------------------------------------------------
     The inline three-way match (owner decision 2026-12-12 (5)) — pure parts
     --------------------------------------------------------------- */
  function core() { return window.MarsaMatchCore || null; }
  // the result in words → { clean, key, vars } (clean: the server's v_clean rule, MarsaMatchCore.cleanOf)
  function inlineSummary(R) {
    var C = core(), c = (R && R.counts) || {};
    var clean = C ? C.cleanOf(R) : false;
    return { clean: clean, key: clean ? 'txd_m_sum_clean' : 'txd_m_sum_diff',
      vars: { mismatch: Number(c.mismatch) || 0, partial: Number(c.partial) || 0, missing: Number(c.missing) || 0 } };
  }
  // may the saved match be reused for this result? the latest live three-way match of the transaction, on the confirmed
  // declaration reading, with the same result now (MarsaMatchCore.savedDiff) and — when its row is known (getDocumentMatch)
  // — on the same readings. Otherwise a new match is saved with the approval.
  function reuseOf(m, R, ids, full) {
    var C = core();
    if (!C || !m || !C.isUuid(m.id) || !R || !ids) return null;
    if (m.status === 'voided' || (m.declaration_extraction_id && m.declaration_extraction_id !== ids.declaration)) return null;
    if (C.savedDiff(m, R)) return null;
    if (full) {
      if (full.voided_at || full.status === 'voided') return null;
      if (full.invoice_extraction_id !== ids.invoice || full.bl_extraction_id !== ids.bl || (full.packing_extraction_id || null) !== (ids.packing || null)) return null;
    }
    return { id: m.id, created_at: m.created_at || null };
  }
  // the approval with the inline match: the same validator as the saved-match approval (approvePayload) — differences need
  // the ticked box AND a note; the match id is the reused one, else the one saved just before the approval
  function inlinePayload(clean, form, matchId) {
    return approvePayload({ canApprove: true, needConfirm: !clean, match: { id: matchId || 'pending' } }, form);
  }

  // per transaction: the prepared match (the readings, the result, the reuse decision, the match saved for it and its key)
  // so a refresh of the screen neither reads nor saves twice
  var MEMO = {};
  // the card's state for the screen's header button (ops/tx-view.js): {state: loading|ready|viewer|need_docs|unavailable|
  // failed, approvable: the card shows «اعتماد المعاملة», clean, text: the reason when the match could not run}
  var STATE = {}, LISTEN = {};
  function emit(txId, st) {
    STATE[txId] = st;
    var f = LISTEN[txId];
    if (typeof f === 'function') { try { f(st); } catch (e) { /* the listener's own problem */ } }
  }
  function prepare(api, tx, a) {
    var C = core(), E = window.MarsaDocMatch, A = api && (api.MarsaApi || api);
    if (!C || !E || typeof E.compare !== 'function' || !A || typeof A.listExtractions !== 'function' || typeof A.getExtraction !== 'function') {
      return Promise.resolve({ error: 'unavailable' });
    }
    var declId = a.declaration_approval && a.declaration_approval.extraction_id;
    return call(api, 'listExtractions', { transactionId: tx.id, limit: 100 }).then(function (l) {
      if (l.error) return { error: 'failed', msg: errText(api, l.error) };
      var pick = C.pickReadings(l.data);
      if (!pick.invoice || !pick.bl) return { error: 'need_docs' };
      var ids = { invoice: pick.invoice.id, bl: pick.bl.id, declaration: declId, packing: pick.packing ? pick.packing.id : null };
      // the readings and their last review: a reading corrected since then is read and compared again
      var declRow = (Array.isArray(l.data) ? l.data : []).filter(function (r) { return r && r.id === declId; })[0] || null;
      var sig = [tx.id, ids.declaration, declRow && declRow.reviewed_at || '', ids.invoice, pick.invoice.reviewed_at || '', ids.bl, pick.bl.reviewed_at || '',
        ids.packing || '', pick.packing && pick.packing.reviewed_at || ''].join('|');
      var memo = MEMO[tx.id];
      if (memo && memo.sig === sig) return memo;
      var slots = [['invoice', ids.invoice], ['bl', ids.bl], ['declaration', ids.declaration]];
      if (ids.packing) slots.push(['packing', ids.packing]);
      return Promise.all(slots.map(function (x) {
        return call(api, 'getExtraction', x[1]).then(function (r) {
          if (r.error || !r.data) throw r.error || { message: T('txd_err_match') };
          return C.readingOf(r.data, x[0]);
        });
      })).then(function (entries) {
        var R = C.compute(E, entries);
        if (!R) return { error: 'failed', msg: T('txd_err_match') };
        var names = entries.map(function (e) { return { id: e.saved.id, source_name: e.fileName }; });
        var m = a.last_three_way_match;
        var first = reuseOf(m, R, ids, null);
        var full = first && typeof A.getDocumentMatch === 'function' ? call(api, 'getDocumentMatch', m.id) : Promise.resolve(null);
        return full.then(function (f) {
          // reused only when its own row is known AND on the same readings: no row (no reader, an error, nothing back) →
          // a new match is saved with the approval (never an approval resting on older readings)
          var reuse = first && f && !f.error && f.data ? reuseOf(m, R, ids, f.data) : null;
          MEMO[tx.id] = { sig: sig, R: R, ids: ids, names: names, reuse: reuse, savedId: null, matchIdem: null };
          return MEMO[tx.id];
        });
      }, function (e) { return { error: 'failed', msg: errText(api, e) }; });
    });
  }

  var ST_TONE = { mismatch: 'danger', partial: 'warning', missing: 'warning' };
  function isLatin(v) { return /^[\x20-\x7E]+$/.test(String(v || '')); }
  // the differences only (MarsaMatchCore.savedSummary over the rows to save), one column per document, the status in words
  function diffTable(el, memo, en) {
    var C = core();
    var R = memo.R;
    var sum = C.savedSummary({ rows: C.payloadRows(R), invoice_extraction_id: memo.ids.invoice, bl_extraction_id: memo.ids.bl,
      declaration_extraction_id: memo.ids.declaration, packing_extraction_id: memo.ids.packing }, memo.names, en ? ', ' : '، ');
    if (!sum.diffs.length) return null;
    var head = [el('th', { scope: 'col', text: T('txd_m_col_field') })].concat(sum.files.map(function (f) {
      return el('th', { scope: 'col', text: T('txd_m_col_' + f.doc) });
    })).concat([el('th', { scope: 'col', text: T('txd_m_col_status') })]);
    var rows = sum.diffs.map(function (d) {
      return el('tr', { 'data-status': d.status }, [el('th', { scope: 'row', text: en ? d.label_en : d.label_ar })].concat(sum.files.map(function (f) {
        var v = d.values[f.doc] || '';
        return el('td', null, v ? el('bdi', { dir: isLatin(v) ? 'ltr' : 'auto', class: isLatin(v) ? 'num' : null, text: v }) : '—');
      })).concat([el('td', null, el('span', { class: 'badge badge-sm badge-' + ST_TONE[d.status], text: T('txd_m_st_' + d.status) }))]));
    });
    return el('details', { class: 'txd-diffs' }, [
      el('summary', { text: T('txd_m_show_diffs', { n: sum.diffs.length }) }),
      el('div', { class: 'table-wrap' }, el('table', { class: 'table table-sm txd-diff-table' }, [el('thead', null, el('tr', null, head)), el('tbody', null, rows)]))
    ]);
  }

  function renderDraft(root, tx, api) {
    // nothing to show for a transaction that was never a draft (the column is false / absent on an older database)
    if (!tx || (!tx.is_draft && !tx.approved_at)) return null;
    var el = api.el;
    var A = api.MarsaApi || api;
    if (!A || typeof A.getTransactionApproval !== 'function') return null;
    var card = el('section', { class: 'app-card adm-card ops-tx-card txd-card', 'aria-live': 'polite' });
    root.appendChild(card);
    var idem = null;
    var I18 = window.MarsaI18n;
    var en = !!(I18 && typeof I18.lang === 'function' && I18.lang() === 'en');
    function fmtD(d) { return api.fmtDate ? api.fmtDate(d, true) : String(d || ''); }
    function load() {
      return call(api, 'getTransactionApproval', tx.id).then(function (r) {
        card.textContent = '';
        if (r.error) { card.appendChild(el('div', { class: 'alert alert-warning', role: 'status' }, el('div', { text: errText(api, r.error) }))); return; }
        return paint(r.data || {});
      });
    }
    function done(r) {
      if (api.toast) api.toast(T('txd_approved_toast', { ref: tx.ref || '' }), 'success');
      delete MEMO[tx.id];
      tx.is_draft = false; tx.approved_at = r.data && r.data.approved_at;
      if (typeof api.refresh === 'function') api.refresh(); else load();
    }
    // the confirmation box (differences only) + the note + ONE «اعتماد المعاملة»; onApprove(form, btn, msg)
    function approveForm(needConfirm, onApprove) {
      var form = el('div', { class: 'form txd-form' });
      var cb = null, note = el('textarea', { class: 'form-control', id: 'txd-note-' + tx.id, rows: '2', maxlength: '1000', dir: 'auto' });
      if (needConfirm) {
        form.appendChild(el('div', { class: 'alert alert-warning', role: 'note' }, el('div', { text: T('txd_mismatch_warn') })));
        cb = el('input', { type: 'checkbox', id: 'txd-confirm-' + tx.id });
        form.appendChild(el('label', { class: 'check', 'for': 'txd-confirm-' + tx.id }, [cb, ' ', el('span', { text: T('txd_confirm') })]));
      }
      form.appendChild(el('label', { class: 'form-label', 'for': 'txd-note-' + tx.id, text: T(needConfirm ? 'txd_note_required' : 'txd_note') }));
      form.appendChild(note);
      var msg = el('p', { class: 'form-hint txd-msg', role: 'status' });
      var btn = el('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'txd-approve', text: T('txd_approve') });
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        if (!idem) idem = typeof api.newIdemKey === 'function' ? api.newIdemKey() : null;
        onApprove({ confirm: cb ? cb.checked : false, note: note.value, idemKey: idem }, btn, msg);
      });
      form.appendChild(el('div', { class: 'adm-card-actions' }, [btn]));
      form.appendChild(msg);
      return form;
    }
    function approveWith(matchId, payload, btn, msg) {
      var o = {};
      Object.keys(payload).forEach(function (k) { o[k] = payload[k]; });
      o.matchId = matchId;
      msg.textContent = T('txd_approving');
      return call(api, 'approveTransaction', tx.id, o).then(function (r) {
        btn.disabled = false;
        if (r.error) {
          idem = null;
          // the match no longer stands (a reading voided / replaced meanwhile): prepared again, the user presses again
          if (r.error.code === 'MRS_INVALID' && r.error.field === 'match_id') {
            delete MEMO[tx.id];
            return load().then(function () { var m2 = card.querySelector('.txd-msg'); if (m2) m2.textContent = T('txd_m_stale'); });
          }
          msg.textContent = errText(api, r.error);
          return null;
        }
        done(r);
      });
    }
    function detailLink(a, cls) {
      return el('a', { class: 'btn btn-sm ' + (cls || 'btn-ghost') + ' txd-detail-link', href: matchLink(tx.id, a.declaration_approval && a.declaration_approval.extraction_id),
        'data-act': 'txd-detail', text: T('txd_m_detail_link') });
    }
    function paint(a) {
      var v = draftView(a);
      if (!v.show) { card.hidden = true; return; }
      card.hidden = false;
      if (v.stage === 'approved') {
        card.classList.add('txd-approved');
        card.appendChild(el('p', { class: 'txd-line' }, [
          el('span', { class: 'badge badge-sm badge-success', text: T('txd_badge_approved') }), ' ',
          el('span', { text: T('txd_approved_on', { d: fmtD(a.approved_at), who: a.approved_by_name || T('none') }) })
        ]));
        if (a.approval_note) card.appendChild(el('p', { class: 'adm-sub' }, el('bdi', { dir: 'auto', text: T('txd_note_saved') + ': ' + a.approval_note })));
        return;
      }
      var canWrite = !api.cancelled && !tx.cancelled_at && api.can('opsWriter', tx.branch_id);
      var acts = el('div', { class: 'adm-card-actions' }, [
        canWrite && v.stage === 'await_decl' ? el('a', { class: 'btn btn-sm btn-primary', href: uploadLink(tx.id), text: T('txd_upload') }) : null,
        el('button', { class: 'btn btn-sm btn-secondary', type: 'button', text: T('tx_fasah_btn'), 'data-fasah-sheet': '1',
          onclick: function (e) { if (e && e.preventDefault) e.preventDefault(); if (window.MarsaFasahSheet) window.MarsaFasahSheet.open(tx, api); } })
      ]);
      card.appendChild(el('header', { class: 'app-card-head adm-card-head' }, [
        el('h3', { class: 'app-card-title' }, [el('span', { class: 'badge badge-' + v.tone + ' txd-badge', text: T(v.badgeKey) })]), acts]));
      var body = el('div', { class: 'app-card-body adm-card-body' });
      card.appendChild(body);
      body.appendChild(el('p', { class: 'text-sm', text: T('txd_lead_' + v.stage) }));
      body.appendChild(stepsStrip(el, v));
      if (v.stage === 'await_decl') return;
      // await_match / ready: the match from the saved readings, in place — for those who may approve only; a viewer (an
      // accountant…) reads no extraction and sees the saved match in words, as before
      if (!canWrite) {
        var vbox = el('div', { class: 'txd-inline', 'data-inline': 'viewer' });
        body.appendChild(vbox);
        return viewer(vbox, v);
      }
      var box = el('div', { class: 'txd-inline', 'data-inline': 'loading' }, el('p', { class: 'text-sm text-muted', role: 'status', text: T('txd_m_loading') }));
      body.appendChild(box);
      emit(tx.id, { state: 'loading' });
      return prepare(api, tx, a).then(function (memo) {
        box.textContent = '';
        if (memo.error) {
          box.setAttribute('data-inline', memo.error);
          fallback(box, a, v, canWrite, memo);
          var reason = memo.error === 'need_docs' ? T('txd_m_need_docs') : memo.error === 'unavailable' ? T('txd_m_unavailable') : T('txd_m_failed', { msg: memo.msg || '' });
          emit(tx.id, { state: memo.error, approvable: !!box.querySelector('[data-act="txd-approve"]'), clean: v.stage === 'ready' ? !v.needConfirm : null, text: reason });
          return;
        }
        box.setAttribute('data-inline', 'ready');
        inline(box, a, memo, canWrite);
        emit(tx.id, { state: 'ready', approvable: !!box.querySelector('[data-act="txd-approve"]'), clean: inlineSummary(memo.R).clean });
      });
    }
    function viewer(box, v) {
      if (v.stage === 'ready' && v.match) {
        var m = v.match;
        box.appendChild(el('p', { class: 'txd-match' }, [
          el('span', { class: 'badge badge-sm badge-' + (OVERALL_TONE[m.overall] || 'muted'), text: T('txd_overall_' + m.overall) }), ' ',
          countWords(el, m.counts), ' ', m.created_at ? el('span', { class: 'adm-sub', text: fmtD(m.created_at) }) : null
        ]));
      }
      box.appendChild(el('p', { class: 'text-xs text-muted', text: T('txd_m_viewer') }));
    }
    // no inline match (no engine here, no invoice + B/L reading, a read failed): the message + the detailed match link; a
    // match already saved on the confirmed reading can still be approved, exactly as before
    function fallback(box, a, v, canWrite, memo) {
      var text = memo.error === 'need_docs' ? T('txd_m_need_docs') : memo.error === 'unavailable' ? T('txd_m_unavailable') : T('txd_m_failed', { msg: memo.msg || '' });
      box.appendChild(el('div', { class: 'alert alert-' + (memo.error === 'failed' ? 'danger' : 'warning'), role: 'status' }, el('div', { text: text })));
      if (canWrite) box.appendChild(el('div', { class: 'adm-card-actions' }, [detailLink(a, v.stage === 'await_match' ? 'btn-primary' : 'btn-secondary')]));
      if (v.stage !== 'ready') return;
      var m = v.match;
      box.appendChild(el('p', { class: 'txd-match' }, [
        el('span', { class: 'badge badge-sm badge-' + (OVERALL_TONE[m.overall] || 'muted'), text: T('txd_overall_' + m.overall) }), ' ',
        countWords(el, m.counts), ' ', m.created_at ? el('span', { class: 'adm-sub', text: fmtD(m.created_at) }) : null
      ]));
      if (!canWrite) return;
      box.appendChild(approveForm(v.needConfirm, function (form, btn, msg) {
        var p = approvePayload(v, form);
        if (p.error) { msg.textContent = T('txd_err_' + p.error); return; }
        btn.disabled = true;
        approveWith(v.match.id, p.o, btn, msg);
      }));
    }
    function inline(box, a, memo, canWrite) {
      var R = memo.R, s = inlineSummary(R);
      box.appendChild(el('p', { class: 'txd-match' }, [
        el('span', { class: 'badge badge-sm badge-' + (OVERALL_TONE[R.overall] || 'muted'), text: T('txd_overall_' + R.overall) }), ' ',
        countWords(el, R.counts)
      ]));
      box.appendChild(el('p', { class: 'text-sm txd-sum', 'data-clean': s.clean ? '1' : '0', text: T(s.key, s.vars) }));
      box.appendChild(el('p', { class: 'text-xs text-muted txd-from-saved', text: T('txd_m_from_saved') }));
      var tbl = diffTable(el, memo, en);
      if (tbl) box.appendChild(tbl);
      var savedLine = memo.reuse ? T('txd_m_saved_same', { d: memo.reuse.created_at ? fmtD(memo.reuse.created_at) : '' }).replace(/\s*\(\)/, '')
        : T('txd_m_will_save');
      box.appendChild(el('p', { class: 'text-xs text-muted txd-saved-state', 'data-reuse': memo.reuse ? '1' : '0', text: savedLine }));
      if (canWrite) {
        box.appendChild(approveForm(!s.clean, function (form, btn, msg) {
          var p = inlinePayload(s.clean, form, memo.reuse ? memo.reuse.id : memo.savedId);
          if (p.error) { msg.textContent = T('txd_err_' + p.error); return; }
          btn.disabled = true;
          ensureMatch(memo, p.o.note, msg).then(function (matchId) {
            return approveWith(matchId, p.o, btn, msg);
          }, function (e) { btn.disabled = false; msg.textContent = errText(api, e); });
        }));
      }
      // the detailed page stays a small fallback link, never the primary action
      if (canWrite) box.appendChild(el('p', { class: 'text-xs txd-detail' }, detailLink(a, 'btn-ghost')));
    }
    // the match the approval rests on: the reused one, the one saved earlier for this result (a retry never saves twice),
    // else this result saved now (one key per prepared result; the approval note is its note too)
    function ensureMatch(memo, note, msg) {
      if (memo.reuse) return Promise.resolve(memo.reuse.id);
      if (memo.savedId) return Promise.resolve(memo.savedId);
      if (!memo.matchIdem) memo.matchIdem = typeof api.newIdemKey === 'function' ? api.newIdemKey() : null;
      var o = core().savePayload({ R: memo.R, ids: memo.ids, txId: tx.id, note: note, tag: T('txd_m_check_tag'), idemKey: memo.matchIdem, orgId: tx.org_id || null });
      if (!o) return Promise.reject({ message: T('txd_err_match') });
      msg.textContent = T('txd_m_saving');
      return call(api, 'saveDocumentMatch', o).then(function (r) {
        if (r.error) throw r.error;
        if (!r.data || !core().isUuid(r.data.id)) throw { message: T('txd_err_match') };
        memo.savedId = r.data.id;
        return memo.savedId;
      });
    }
    return load();
  }

  OPS.txDraft = { VERSION: 'txd-1', t: T,
    // the screen's header follows the card: listen(txId, fn(state)) — one listener per transaction (the shown screen)
    listen: function (txId, fn) { if (txId) LISTEN[txId] = typeof fn === 'function' ? fn : null; },
    stateOf: function (txId) { return STATE[txId] || null; }, pure: { draftView: draftView, approvePayload: approvePayload, inlineSummary: inlineSummary, reuseOf: reuseOf, inlinePayload: inlinePayload, uploadLink: uploadLink, matchLink: matchLink, stepsStrip: stepsStrip, countWords: countWords } };
  var MINE = [{ id: 'draft_approval', order: 4, placement: 'top', render: renderDraft }];
  var ids = MINE.map(function (s) { return s.id; });
  for (var i = OPS.txSections.length - 1; i >= 0; i--) {
    if (OPS.txSections[i] && ids.indexOf(OPS.txSections[i].id) !== -1) OPS.txSections.splice(i, 1);
  }
  MINE.forEach(function (s) { OPS.txSections.push(s); });
})();
