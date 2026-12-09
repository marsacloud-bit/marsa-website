/* ==========================================================================
   مرسى | MARSA — owner stages phase 3: #stage_actions (checklist items «إجراءات» per owner step)
   --------------------------------------------------------------------------
   Settings screen for the office manager (org admin). Cloned from ops/requirements.js.
   Data: public.tx_stage_actions (20261216011100_tx_stage_actions.sql) through
   MarsaApi.listStageActions / saveStageAction (RLS: staff read, org admin writes; no delete).

   An item belongs to an owner step (step_code o_new …) and applies to a transaction kind
   (operation / mode / transaction_type / cargo_unit_type, NULL = any; the most specific active
   row of a code wins). hidden = the code is hidden for that kind. is_active = false retires a row.
   questions = up to 4 objects {key, label_ar, label_en, kind, done, stop?, after?, show_if?, pay_link?};
   this screen edits them as flat rows (a question may be shown only after a given answer of the
   question before it). Item / question labels are data (label_ar / label_en), not i18n.
   UI text: assets/i18n/admin.js ('admin.sa_*'); shared kit words: MarsaOps.ui t() (ops dictionary).
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var OPERATIONS = ['import', 'export'];
  var MODES = ['sea', 'air', 'land'];
  // mirrors app.tx_action_answer_kinds() (20261216011100)
  var KINDS = { yes_no: ['yes', 'no'], office_client: ['office', 'client'], original_telex: ['original', 'telex'] };
  var KIND_LIST = ['yes_no', 'office_client', 'original_telex'];
  var VALUES = ['yes', 'no', 'office', 'client', 'original', 'telex'];
  // same list as ops/requirements.js (a subset of app.document_kinds())
  var DOC_KINDS = ['bill_of_lading', 'commercial_invoice', 'packing_list', 'certificate_of_origin', 'saber_certificate', 'customs_declaration',
    'delivery_order', 'appointment', 'container_delivery_eir', 'empty_return_note', 'empty_return_receipt', 'fee_invoice', 'operator_invoice', 'government_doc', 'import_file', 'other'];
  var CRIT = ['operation', 'mode', 'transaction_type', 'cargo_unit_type'];
  var QMIN = 3, QMAX = 4;   // the form shows 3 question rows (4 when a row already holds 4: the server allows up to 4)
  var CODE_RE = /^[a-z][a-z0-9_]{1,39}$/;
  var RF = { operation: '', mode: '', step: '', inactive: false };

  // page dictionary (assets/i18n/admin.js); falls back to the key
  function T(k, vars) {
    var I = window.MarsaI18n, key = 'admin.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function noKit(root) { root.textContent = ((window.MarsaOpsDict || {}).ar || {}).kit_missing || 'MarsaOps.ui missing'; }
  // NULL criterion = any: an "any" row also applies under a filter
  function scopeMatch(v, f) { return !f || v == null || v === f; }
  function crit(r, k) { return r && r[k] != null && r[k] !== '' ? String(r[k]) : null; }
  function sameScope(a, b) { return CRIT.every(function (k) { return crit(a, k) === crit(b, k); }); }
  function overlaps(a, b) { return CRIT.every(function (k) { return crit(a, k) == null || crit(b, k) == null || crit(a, k) === crit(b, k); }); }
  // the question keys of `code` that another active row's depends_on names, for a kind overlapping `scope`
  function neededKeys(rows, code, scope, selfId) {
    var out = [];
    rows.forEach(function (d) {
      var dep = d && d.depends_on;
      if (!dep || dep.action !== code || d.id === selfId || d.is_active === false || !overlaps(d, scope)) return;
      if (dep.question && !out.some(function (x) { return x.key === dep.question; })) out.push({ key: dep.question, row: d });
    });
    return out;
  }
  function isInt(x) { return x === '' || x == null || /^\d+$/.test(String(x).trim()); }
  function specificity(r) { return CRIT.filter(function (k) { return crit(r, k) != null; }).length; }
  function questionsOf(r) { return Array.isArray(r && r.questions) ? r.questions : []; }
  function newCode(taken) {
    var c;
    do { c = 'act_' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); } while (taken.indexOf(c) !== -1);
    return c;
  }

  /* form rows → questions JSON. v = form values (q<i>_kind, q<i>_label_ar, q<i>_label_en, q<i>_show_if, q<i>_stop);
     old = the row's current questions (row i edits old[i]: same kind keeps its key / done / stop / pay_link, a new kind
     gets a new key so stale answers do not count). → { questions, errors: {field: msgKey} | null } */
  function buildQuestions(v, old, n, hidden) {
    old = Array.isArray(old) ? old : [];
    var out = [], errors = {}, keys = [], prev = null;
    var taken = old.map(function (q) { return q && q.key; }).filter(Boolean);
    function freshKey() { var i = 1; while (taken.indexOf('q' + i) !== -1 || keys.indexOf('q' + i) !== -1) i++; return 'q' + i; }
    for (var i = 1; i <= n; i++) {
      var kind = v['q' + i + '_kind'] || '', lar = v['q' + i + '_label_ar'] || '', len = v['q' + i + '_label_en'] || '';
      var showIf = v['q' + i + '_show_if'] || '', o = old[i - 1] || null;
      if (!kind) {
        if (lar || len) errors['q' + i + '_kind'] = 'sa_err_kind';
        continue;
      }
      if (!KINDS[kind]) { errors['q' + i + '_kind'] = 'sa_err_kind'; continue; }
      if (!lar) { errors['q' + i + '_label_ar'] = 'sa_err_label'; continue; }
      var same = o && o.kind === kind && o.key && keys.indexOf(o.key) === -1;
      var q = { key: same ? o.key : freshKey(), label_ar: lar, label_en: len || null, kind: kind };
      q.done = same && Array.isArray(o.done) && o.done.length ? o.done.slice() : (kind === 'yes_no' ? ['yes'] : KINDS[kind].slice());
      if (kind === 'yes_no') {
        if (v['q' + i + '_stop'] && q.done.indexOf('no') === -1) q.stop = ['no'];
      } else if (same && Array.isArray(o.stop) && o.stop.length) {
        q.stop = o.stop.slice();
      }
      if (showIf) {
        if (!prev) { errors['q' + i + '_show_if'] = 'sa_err_after_first'; continue; }
        if (KINDS[prev.kind].indexOf(showIf) === -1) { errors['q' + i + '_show_if'] = 'sa_err_after_value'; continue; }
        q.after = prev.key; q.show_if = showIf;
      }
      if (same ? o.pay_link === true : kind === 'office_client') q.pay_link = true;
      keys.push(q.key); out.push(q); prev = q;
    }
    if (!out.length && !hidden && !Object.keys(errors).length) errors.q1_kind = 'sa_err_questions';
    return { questions: out, errors: Object.keys(errors).length ? errors : null };
  }
  // questions → form values (row i = question i; show_if only when it hangs on the question just before it)
  function questionValues(qs, n) {
    var v = {};
    for (var i = 1; i <= n; i++) {
      var q = qs[i - 1] || {}, p = qs[i - 2] || null;
      v['q' + i + '_kind'] = q.kind || '';
      v['q' + i + '_label_ar'] = q.label_ar || '';
      v['q' + i + '_label_en'] = q.label_en || '';
      v['q' + i + '_show_if'] = q.after && p && q.after === p.key ? (q.show_if || '') : '';
      v['q' + i + '_stop'] = Array.isArray(q.stop) && q.stop.indexOf('no') !== -1;
    }
    return v;
  }

  function render(root, api) {
    var U = Ops.ui;
    if (!U) return noKit(root);
    var el = U.el, t = U.t, sc = U.scope(root);
    var admin = U.can(api, 'orgAdmin');
    var rows = [], sets = [];
    var MA = api.MarsaApi || window.MarsaApi, ST = MA && MA.stages && typeof MA.stages.stepsFor === 'function' ? MA.stages : null;
    U.clear(root);
    root.classList.add('ops-view', 'ops-stage-actions');
    var addB = admin ? U.btn([U.icon('plus'), el('span', { text: T('sa_add') })], 'btn-primary', function () { edit(null); }) : null;
    root.appendChild(U.head(T('sa_title'), T('sa_sub'), addB ? [addB] : []));
    if (!admin) root.appendChild(U.alertBox('info', T('sa_read_only')));
    var bar = el('div'), body = el('div', { class: 'ops-groups' });
    root.appendChild(bar); root.appendChild(body);

    function isEn() { return U.lang() === 'en'; }
    function itemLabel(r) { return (isEn() && r.label_en) || r.label_ar || r.code; }
    function qLabel(q) { return (isEn() && q.label_en) || q.label_ar || q.key; }
    // the owner steps for a scope (the stage set of the operation / mode in view, else the org's general set, else the
    // owner's defaults), then every other step code met in the sets or the rows
    function stepList(scope) {
      var list = ST ? ST.stepsFor(sets, scope || { operation: RF.operation || null, mode: RF.mode || null }, true) : [];
      var seen = list.map(function (s) { return s.code; });
      var extra = [];
      if (ST) {
        sets.forEach(function (s) {
          ST.norm(s.steps).forEach(function (x) { if (seen.indexOf(x.code) === -1) { seen.push(x.code); extra.push(x); } });
        });
      }
      rows.forEach(function (r) { if (r.step_code && seen.indexOf(r.step_code) === -1) { seen.push(r.step_code); extra.push({ code: r.step_code, stages: [] }); } });
      return list.concat(extra);
    }
    function stepText(code, scope) {
      var s = stepList(scope).filter(function (x) { return x.code === code; })[0];
      if (!s) return code;
      var lbl = ST ? ST.label(s) : '';
      return lbl && lbl !== s.code ? lbl : (s.label_ar || code);
    }
    function load(fresh) {
      U.loadingInto(body, 8, false);
      var setsP = ST && typeof MA.listStageSets === 'function' ? MA.listStageSets({ orgId: api.orgId }).then(function (x) { return (x && x.data) || []; }, function () { return []; }) : Promise.resolve([]);
      return Promise.all([U.call(api, 'listStageActions', { orgId: api.orgId, fresh: !!fresh }), setsP]).then(function (rs) {
        var r = rs[0];
        sets = rs[1] || [];
        if (!sc.alive()) return;
        U.doneLoading(body);
        if (r.error) { drawBar(); body.appendChild(U.errorState(api, r.error, function () { load(true); })); return; }
        rows = U.rowsOf(r.data);
        drawBar(); draw();
      });
    }
    function drawBar() {
      U.clear(bar);
      var inact = el('label', { class: 'check ops-check ops-inline-check' }, [el('input', { type: 'checkbox', checked: RF.inactive, onchange: function (e) { RF.inactive = e.target.checked; draw(); } }), el('span', { text: t('show_inactive') })]);
      bar.appendChild(U.toolbar(null, [
        U.select('operation', t('f_operation'), [['', t('f_operation') + ': ' + t('all')]].concat(OPERATIONS.map(function (o) { return [o, U.lab('op', o)]; })), RF.operation, function (v) { RF.operation = v; drawBar(); draw(); }),
        U.select('mode', t('f_mode'), [['', t('f_mode') + ': ' + t('all')]].concat(MODES.map(function (m) { return [m, U.lab('mode', m)]; })), RF.mode, function (v) { RF.mode = v; drawBar(); draw(); }),
        U.select('step', T('sa_f_step'), [['', T('sa_f_step') + ': ' + t('all')]].concat(stepList().map(function (s) { return [s.code, stepText(s.code)]; })), RF.step, function (v) { RF.step = v; draw(); }),
        inact
      ], [U.btn([U.icon('refresh')], 'btn-subtle btn-icon', function () { load(true); }, { 'aria-label': t('refresh'), title: t('refresh') })], ''));
    }
    function filtered() {
      return rows.filter(function (r) {
        return (RF.inactive || r.is_active !== false) && scopeMatch(r.operation, RF.operation) && scopeMatch(r.mode, RF.mode) &&
          (!RF.step || r.step_code === RF.step);
      });
    }
    function draw() {
      if (!sc.alive()) return;
      var list = filtered();
      var cnt = bar.querySelector('.toolbar-count');
      if (cnt) cnt.textContent = t('shown_of', { n: list.length, total: rows.length });
      U.clear(body);
      if (!rows.length) {
        body.appendChild(U.card(null, U.emptyState('list', T('sa_empty_title'), T('sa_empty_text'), admin ? [U.btn(T('sa_add'), 'btn-primary', function () { edit(null); })] : null)));
        return;
      }
      if (!list.length) { body.appendChild(U.card(null, U.emptyState('search', null, t('no_match'), null, true))); return; }
      stepList().forEach(function (s) {
        var g = list.filter(function (r) { return r.step_code === s.code; });
        if (!g.length) return;
        g.sort(function (a, b) {
          return (a.sort_order || 0) - (b.sort_order || 0) || String(a.code).localeCompare(String(b.code)) || specificity(a) - specificity(b) ||
            OPERATIONS.indexOf(a.operation) - OPERATIONS.indexOf(b.operation) || MODES.indexOf(a.mode) - MODES.indexOf(b.mode);
        });
        var title = T('sa_group', { stage: stepText(s.code) });
        body.appendChild(U.card(title + ' (' + g.length + ')', U.table([T('sa_col_item'), T('sa_col_scope'), T('sa_col_questions'), T('sa_col_red'), T('sa_col_docs'), T('sa_col_status'), { label: t('actions'), cls: 'ops-col-actions' }],
          g.map(rowNode), { compact: true, caption: title }), null, { flush: true, cls: 'ops-group' }));
      });
    }
    function depText(r) {
      var d = r.depends_on;
      if (!d || !d.action) return null;
      var base = rows.filter(function (x) { return x.code === d.action && x.is_active !== false; })[0];
      return T('sa_after_item', { item: base ? itemLabel(base) : d.action, answer: T('sa_val_' + d.value) });
    }
    function rowNode(r) {
      var acts = el('div', { class: 'ops-row-actions' });
      if (admin) {
        acts.appendChild(U.btn(t('edit'), 'btn-secondary', function () { edit(r); }));
        if (r.is_active !== false) acts.appendChild(U.btn(T(r.hidden ? 'sa_unhide' : 'sa_hide'), 'btn-subtle', function () { toggleHidden(r); }, { 'data-act': 'hide' }));
        acts.appendChild(U.btn(t(r.is_active === false ? 'activate' : 'deactivate'), 'btn-subtle', function () { toggleActive(r); }, { 'data-act': 'active' }));
      }
      var qs = questionsOf(r), dep = depText(r);
      var qNode = el('div', { class: 'ops-sa-questions' }, qs.map(function (q) {
        return el('div', { class: 'ops-note', text: qLabel(q) + ' (' + T('sa_kind_' + q.kind) + ')' });
      }).concat(dep ? [el('div', { class: 'ops-muted', text: dep })] : []));
      var docs = [r.allows_receipt ? U.pill('info', T('sa_receipt_pill', { kind: U.lab('document_kind', r.receipt_kind || 'other', api) })) : null,
        r.proof_kind ? U.pill('success', T('sa_proof_pill', { kind: U.lab('document_kind', r.proof_kind, api) })) : null].filter(Boolean);
      return el('tr', { 'data-id': r.id, 'data-code': r.code, class: r.is_active === false || r.hidden ? 'is-muted' : null }, [
        U.td(el('div', null, [el('span', { class: 'cell-main', text: itemLabel(r) }), r.note ? el('div', { class: 'ops-note', text: r.note }) : null])),
        U.td(el('div', { class: 'ops-pills' }, [
          U.pill('info', r.operation ? U.lab('op', r.operation) : t('f_operation') + ': ' + T('sa_any')),
          U.pill('neutral', r.mode ? U.lab('mode', r.mode) : t('f_mode') + ': ' + T('sa_any')),
          r.transaction_type ? U.pill('neutral', U.lab('tx_type', r.transaction_type)) : null,
          r.cargo_unit_type ? U.pill('neutral', U.lab('cargo', r.cargo_unit_type)) : null].filter(Boolean))),
        U.td(qs.length || dep ? qNode : null),
        U.td(r.red_after_days ? T('sa_red_days', { n: r.red_after_days }) : el('span', { class: 'ops-muted', text: T('sa_red_never') })),
        U.td(docs.length ? el('div', { class: 'ops-pills' }, docs) : null),
        U.td(el('div', { class: 'ops-pills' }, [
          r.is_active === false ? U.pill('neutral', t('inactive')) : U.pill('success', t('active')),
          r.hidden ? U.pill('warning', T('sa_hidden_pill')) : null].filter(Boolean))),
        U.td(acts, 'ops-col-actions')
      ]);
    }
    function duplicateOf(code, scope, selfId) {
      return rows.filter(function (r) { return r.id !== selfId && r.is_active !== false && r.code === code && sameScope(r, scope); })[0] || null;
    }
    function codeOptions() {
      var seen = [], out = [];
      rows.forEach(function (r) {
        if (seen.indexOf(r.code) !== -1 || r.is_active === false) return;
        seen.push(r.code); out.push([r.code, itemLabel(r) + ' — ' + stepText(r.step_code)]);
      });
      return out;
    }
    function edit(r) {
      r = r || {};
      var oldQ = questionsOf(r), n = Math.min(QMAX, Math.max(QMIN, oldQ.length));
      var qv = questionValues(oldQ, n);
      var kindOpts = [['', T('sa_q_none')]].concat(KIND_LIST.map(function (k) { return [k, T('sa_kind_' + k)]; }));
      var afterOpts = [['', T('sa_q_always')]].concat(VALUES.map(function (x) { return [x, T('sa_q_after_opt', { answer: T('sa_val_' + x) })]; }));
      var docOpts = DOC_KINDS.map(function (k) { return [k, U.lab('document_kind', k, api)]; });
      var scope0 = { operation: r.id ? r.operation : 'import', mode: r.id ? r.mode : 'sea' };
      var fields = [];
      // a new row is a new item, or the same item (code) for another transaction kind (the most specific row wins)
      if (!r.id) fields.push({ name: 'base', label: T('sa_f_base'), type: 'select', value: '', full: true, hint: T('sa_f_base_hint'), options: [['', T('sa_base_new')]].concat(codeOptions()) });
      fields.push(
        { name: 'label_ar', label: T('sa_f_label_ar'), required: true, max: 120, value: r.label_ar },
        { name: 'label_en', label: T('sa_f_label_en'), max: 120, value: r.label_en, ltr: true },
        { name: 'step_code', label: T('sa_f_step'), type: 'select', required: true, value: r.step_code || '', options: [['', U.NONE]].concat(stepList(scope0).map(function (s) { return [s.code, stepText(s.code, scope0)]; })) },
        { name: 'sort_order', label: T('sa_f_sort'), type: 'number', required: true, minNum: 1, maxNum: 999, step: 1, value: r.sort_order != null ? r.sort_order : 10 },
        // an existing "any" row keeps '' (NULL); a new row starts as import / sea
        { name: 'operation', label: t('f_operation'), type: 'select', value: r.id ? (r.operation || '') : 'import', options: [['', T('sa_any')]].concat(OPERATIONS.map(function (o) { return [o, U.lab('op', o)]; })) },
        { name: 'mode', label: t('f_mode'), type: 'select', value: r.id ? (r.mode || '') : 'sea', options: [['', T('sa_any')]].concat(MODES.map(function (m) { return [m, U.lab('mode', m)]; })) },
        { name: 'red_after_days', label: T('sa_f_red'), type: 'number', minNum: 1, maxNum: 90, step: 1, value: r.id ? r.red_after_days : 3, hint: T('sa_f_red_hint') },
        { name: 'allows_receipt', label: T('sa_f_receipt'), type: 'checkbox', value: r.allows_receipt === true },
        { name: 'receipt_kind', label: T('sa_f_receipt_kind'), type: 'select', value: r.receipt_kind || 'operator_invoice', options: docOpts },
        { name: 'proof_kind', label: T('sa_f_proof'), type: 'select', value: r.proof_kind || '', hint: T('sa_f_proof_hint'), options: [['', T('sa_f_proof_none')]].concat(docOpts) }
      );
      for (var i = 1; i <= n; i++) {
        fields.push({ name: 'q' + i + '_kind', label: T('sa_q_kind', { n: i }), type: 'select', value: qv['q' + i + '_kind'], options: kindOpts });
        fields.push({ name: 'q' + i + '_label_ar', label: T('sa_q_label_ar', { n: i }), max: 120, value: qv['q' + i + '_label_ar'] });
        fields.push({ name: 'q' + i + '_label_en', label: T('sa_q_label_en', { n: i }), max: 120, value: qv['q' + i + '_label_en'], ltr: true });
        if (i > 1) fields.push({ name: 'q' + i + '_show_if', label: T('sa_q_after', { n: i }), type: 'select', value: qv['q' + i + '_show_if'], options: afterOpts });
        fields.push({ name: 'q' + i + '_stop', label: T('sa_q_stop', { n: i }), type: 'checkbox', value: qv['q' + i + '_stop'], hint: T('sa_q_stop_hint') });
      }
      fields.push(
        { name: 'is_active', label: T('sa_f_active'), type: 'checkbox', value: r.id ? r.is_active !== false : true },
        { name: 'note', label: t('note'), type: 'textarea', max: 500, rows: 2, value: r.note }
      );
      var built = null;
      function scopeOf(v) { return { operation: U.nn(v.operation), mode: U.nn(v.mode), transaction_type: r.transaction_type || null, cargo_unit_type: r.cargo_unit_type || null }; }
      U.formModal({
        title: r.id ? T('sa_edit') : T('sa_add'), size: 'lg',
        intro: T('sa_form_intro'),
        fieldMap: { questions: 'q1_kind', label_ar: 'label_ar', step_code: 'step_code', sort_order: 'sort_order', red_after_days: 'red_after_days' },
        fields: fields,
        validate: function (v) {
          var code = r.id ? r.code : (v.base || null);
          // a row for an existing code starts from that code's questions, so matching rows keep their keys (and answers)
          var baseRow = !r.id && code ? rows.filter(function (x) { return x.code === code && x.is_active !== false; })[0] : null;
          built = buildQuestions(v, r.id ? oldQ : questionsOf(baseRow), n, r.hidden === true);
          var bad = {};
          Object.keys(built.errors || {}).forEach(function (k) { bad[k] = T(built.errors[k]); });
          if (!isInt(v.sort_order)) bad.sort_order = T('sa_err_int');
          if (!isInt(v.red_after_days)) bad.red_after_days = T('sa_err_int');
          if (v.is_active && code && duplicateOf(code, scopeOf(v), r.id)) bad[r.id ? 'operation' : 'base'] = T('sa_dup');
          // another item is shown after an answer to one of these questions: that question must stay (same key)
          if (v.is_active && code && !r.hidden && !bad.q1_kind) {
            neededKeys(rows, code, scopeOf(v), r.id).forEach(function (x) {
              if (bad.q1_kind || built.questions.some(function (q) { return q.key === x.key; })) return;
              bad.q1_kind = T('sa_err_dep_key', { item: itemLabel(x.row) });
            });
          }
          return Object.keys(bad).length ? bad : null;
        },
        submit: function (v) {
          var row = {
            step_code: v.step_code, label_ar: v.label_ar, label_en: U.nn(v.label_en), sort_order: parseInt(v.sort_order, 10),
            operation: U.nn(v.operation), mode: U.nn(v.mode),
            red_after_days: v.red_after_days === '' || v.red_after_days == null ? null : parseInt(v.red_after_days, 10),
            allows_receipt: !!v.allows_receipt, receipt_kind: v.allows_receipt ? (v.receipt_kind || 'other') : null,
            proof_kind: U.nn(v.proof_kind), questions: built.questions, is_active: !!v.is_active, note: U.nn(v.note)
          };
          if (r.id) row.id = r.id;
          else {
            var base = v.base ? rows.filter(function (x) { return x.code === v.base; })[0] : null;
            row.code = base ? base.code : newCode(rows.map(function (x) { return x.code; }));
            if (base && base.depends_on) row.depends_on = base.depends_on;
          }
          return U.call(api, 'saveStageAction', row);
        }
      }).then(function (res) {
        if (!res || !sc.alive()) return;
        U.toast(api, T('sa_saved'), 'success');
        load(true);
      });
    }
    function save(r, patch, okKey) {
      return U.call(api, 'saveStageAction', Object.assign({ id: r.id }, patch)).then(function (res) {
        if (!sc.alive()) return;
        if (res.error) { U.toast(api, U.errMsg(res.error, api), U.errCode(res.error) === 'MRS_UNKNOWN_RESULT' ? 'warning' : 'error'); return; }
        U.toast(api, okKey, 'success');
        load(true);
      });
    }
    function toggleHidden(r) {
      var hide = !r.hidden;
      (hide ? U.confirm(api, { title: T('sa_hide_title'), text: T('sa_hide_text', { item: itemLabel(r) }), okText: T('sa_hide') }) : Promise.resolve(true)).then(function (yes) {
        if (!yes) return;
        if (!hide && !questionsOf(r).length) { U.toast(api, T('sa_unhide_no_q'), 'warning'); return; }
        save(r, { hidden: hide }, T(hide ? 'sa_hidden_done' : 'sa_shown_done'));
      });
    }
    function toggleActive(r) {
      var off = r.is_active !== false;
      (off ? U.confirm(api, { title: T('sa_deact_title'), text: T('sa_deact_text', { item: itemLabel(r) }), okText: t('deactivate'), danger: true }) : Promise.resolve(true)).then(function (yes) {
        if (!yes) return;
        if (!off && duplicateOf(r.code, r, r.id)) { U.toast(api, T('sa_dup'), 'warning'); return; }
        save(r, { is_active: !off }, t(off ? 'deactivated' : 'activated'));
      });
    }
    return load(false);
  }

  Ops.views.stage_actions = {
    allow: 'orgAdmin', titleKey: 'admin.view_stage_actions', icon: 'list',
    render: function (root, api) { return render(root, api); },
    _pure: { buildQuestions: buildQuestions, questionValues: questionValues, neededKeys: neededKeys, isInt: isInt, KINDS: KINDS, CODE_RE: CODE_RE }
  };
})();
