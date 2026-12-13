/* ==========================================================================
   مرسى | MARSA — owner ج8 phase 2: #container_rules «قواعد الحاويات» (settings)
   --------------------------------------------------------------------------
   Contract: migration 20261224000100_creg_free_time.sql (list_free_time_rules / save_free_time_rule /
   set_free_time_rule_active / get_creg_rules / set_creg_rules). Design: new-tx-flow-redesign-2026-12-01.md §ج8 item 2.
   * «الأيام المجانية لكل خط»: one rule per shipping agent (+ port, + container type, + kind): free days, whether the
     discharge day counts, the start event, WHERE the number came from and the date it was seen (both required), the
     valid period. Every staff member reads them; the org owner adds / edits / hides them with a reason. Nothing is
     deleted (hide, not delete). Nothing is seeded: the owner enters each line's terms from its own circular.
     A rule change never moves the containers already computed: staff press «إعادة الحساب» on the transaction.
   * «حدود المتابعة»: the hours after which an open container counts as «لم تُحدَّث» in «سجل الحاويات» (empty = the
     aging rule of the «إعادة الحاوية الفارغة» stage, as before). The escalation hours (default 72 / 48 / 24, used from
     phase 4) are shown read only here and kept as stored on save.
   * «الرسائل الجاهزة» (20261225000100: get_creg_templates / set_creg_template): the office's text of each ready-made
     message (subject + body with {{placeholders}}), drafts the staff copy / open in their own mail from the transaction
     screen (nothing is sent by the program). Every staff member reads them; the org owner edits one with a reason, or
     takes it back to the built-in text («رجوع للنص الأصلي» = {}). Only the known placeholders are accepted (server check).
   The value lists (kind, start event) are status_labels rows (api.codes / api.label), with a fallback list for the
   first paint only. Uses MarsaOps.ui (assets/js/ops/alerts.js). Strings: namespace 'ops' (crul_*), ar + en. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  // fallback code lists (the truth is status_labels: api.codes(domain) when loaded)
  var KINDS = ['combined', 'detention', 'demurrage'];
  var EVENTS = ['discharge', 'gate_out'];
  var RF = { inactive: false, q: '' };

  /* ------------------------------------------------------------------
     Pure helpers (exported as _pure for the tests)
     ------------------------------------------------------------------ */
  function s(v) { return String(v == null ? '' : v).trim(); }
  function isDay(v) { return /^\d{4}-\d{2}-\d{2}$/.test(s(v)); }
  // the dialog values → the save_free_time_rule payload, or { error: field }
  function rulePayload(v, id) {
    var days = s(v.free_days);
    if (!s(v.agent_party_id)) return { error: 'agent_party_id' };
    if (!/^\d{1,3}$/.test(days) || +days > 365) return { error: 'free_days' };
    if (v.counts_discharge_day !== 'yes' && v.counts_discharge_day !== 'no') return { error: 'counts_discharge_day' };
    if (!s(v.kind)) return { error: 'kind' };
    if (!s(v.start_event)) return { error: 'start_event' };
    if (s(v.source_text).length < 3) return { error: 'source_text' };
    if (!isDay(v.seen_on)) return { error: 'seen_on' };
    if (s(v.valid_from) && !isDay(v.valid_from)) return { error: 'valid_from' };
    if (s(v.valid_to) && !isDay(v.valid_to)) return { error: 'valid_to' };
    if (s(v.valid_from) && s(v.valid_to) && s(v.valid_to) < s(v.valid_from)) return { error: 'valid_to' };
    var ct = s(v.container_type).toUpperCase().replace(/\s+/g, '');
    if (ct && !/^[A-Z0-9]{2,10}$/.test(ct)) return { error: 'container_type' };
    var p = { agent_party_id: s(v.agent_party_id), kind: s(v.kind), free_days: +days, counts_discharge_day: v.counts_discharge_day === 'yes',
      start_event: s(v.start_event), source_text: s(v.source_text), seen_on: s(v.seen_on),
      line_label: s(v.line_label) || null, port_code: s(v.port_code).toUpperCase() || null, container_type: ct || null,
      valid_from: s(v.valid_from) || null, valid_to: s(v.valid_to) || null, notes: s(v.notes) || null };
    if (id) p.id = id;
    return { rule: p };
  }
  // the «not updated» input → the overrides to store (the other stored keys kept), or { error }
  // escText (phase 4, 20261226000100; optional): the escalation hours «72 / 48 / 24» — 1 to 5 whole hours 1..720, strictly
  // decreasing; empty → back to the default (the key removed); undefined → the stored value kept
  // fromText (optional): the day the register's alerts start (YYYY-MM-DD); empty → off (the key removed); undefined → kept
  function cregOverrides(stored, hoursText, escText, fromText) {
    var out = {}, h = s(hoursText);
    Object.keys(stored || {}).forEach(function (k) {
      if (k !== 'not_updated_hours' && !(k === 'escalation_hours' && escText !== undefined) && !(k === 'alerts_from' && fromText !== undefined)) out[k] = stored[k];
    });
    if (fromText !== undefined) {
      var f = s(fromText);
      if (f !== '') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || isNaN(Date.parse(f + 'T00:00:00Z'))) return { error: 'alerts_from' };
        out.alerts_from = f;
      }
    }
    if (escText !== undefined) {
      var e = s(escText);
      if (e !== '') {
        var parts = e.split(/[\s\/,\u060C\u061B;]+/).filter(Boolean);
        if (!parts.length || parts.length > 5 || !parts.every(function (x) { return /^\d{1,3}$/.test(x) && +x >= 1 && +x <= 720; })) return { error: 'escalation_hours' };
        var nums = parts.map(Number);
        if (!nums.every(function (x, i) { return i === 0 || x < nums[i - 1]; })) return { error: 'escalation_hours' };
        out.escalation_hours = nums;
      }
    }
    if (h === '') return { rules: out };
    if (!/^\d{1,4}$/.test(h) || +h < 1 || +h > 2160) return { error: 'not_updated_hours' };
    out.not_updated_hours = +h;
    return { rules: out };
  }
  // the example line of a rule: «5 days from discharge, the discharge day counts → last free day = day 5»
  // the {{placeholders}} of a text that are not in the known list (the server refuses them too: MRS_INVALID placeholder)
  function unknownPlaceholders(text, known) {
    var out = [], re = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi, m;
    while ((m = re.exec(String(text || '')))) { if ((known || []).indexOf(m[1]) === -1 && out.indexOf(m[1]) === -1) out.push(m[1]); }
    return out;
  }
  // the edit form → setCregTemplate's tpl or {error}
  function tplPayload(v, known) {
    v = v || {};
    var sub = s(v.subject), body = s(v.body);
    if (!sub) return { error: 'subject' };
    if (sub.length > 300) return { error: 'subject_long' };
    if (!body) return { error: 'body' };
    if (body.length > 8000) return { error: 'body_long' };
    var bad = unknownPlaceholders(sub + '\n' + body, known);
    if (bad.length) return { error: 'placeholder', bad: bad };
    return { tpl: { subject: sub, body: body } };
  }
  function lfdExample(freeDays, countsDay) {
    var n = +freeDays;
    if (isNaN(n)) return null;
    return countsDay ? Math.max(n - 1, -1) : n;
  }

  function render(root, api) {
    var U = Ops.ui;
    if (!U) { root.textContent = ((window.MarsaOpsDict || {}).ar || {}).kit_missing || 'MarsaOps.ui missing'; return; }
    var el = U.el, t = U.t, sc = U.scope(root);
    U.clear(root);
    root.classList.add('ops-view', 'ops-crul');
    root.appendChild(U.head(t('crul_title'), t('crul_sub')));
    var rulesBox = el('div', { class: 'app-stack' }), limitsBox = el('div', { class: 'app-stack' }), tplBox = el('div', { class: 'app-stack' });
    root.appendChild(rulesBox); root.appendChild(limitsBox); root.appendChild(tplBox);
    var data = { items: [], agents: [], can: false };

    function codes(domain, fb) { var c = api && typeof api.codes === 'function' ? api.codes(domain) : null; return c && c.length ? c : fb; }
    function lbl(domain, code) {
      if (code == null || code === '') return U.NONE;
      if (api && typeof api.label === 'function') {
        try { var x = api.label(domain, code); if (x && x !== code && x !== domain + '.' + code) return x; } catch (e) { /* fall back */ }
      }
      return U.lab(domain, code);
    }
    function agentName(a) { return a ? ((U.lang() === 'en' && a.name_en) || a.name_ar || a.name_en || '') : ''; }
    function ruleAgent(r) { return { name_ar: r.agent_name_ar, name_en: r.agent_name_en }; }
    function errText(e) { return U.errCode(e) === 'MRS_MFA_REQUIRED' ? t('crul_need_mfa') : U.errMsg(e, api); }

    function loadRules() {
      U.loadingInto(rulesBox);
      return U.call(api, 'listFreeTimeRules', { includeInactive: true }).then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(rulesBox);
        if (r.error) { rulesBox.appendChild(U.errorState(api, r.error, loadRules)); return; }
        var d = r.data || {};
        data = { items: U.rowsOf(d.items), agents: Array.isArray(d.agents) ? d.agents : [], can: !!d.can_edit };
        drawRules();
      });
    }
    function drawRules() {
      U.clear(rulesBox);
      var list = data.items.filter(function (r) {
        if (!RF.inactive && r.is_active === false) return false;
        return U.matches(RF.q, [r.agent_name_ar, r.agent_name_en, r.line_label, r.port_code, r.container_type, r.source_text]);
      });
      var addB = data.can ? U.btn([U.icon('plus'), el('span', { text: t('crul_add') })], 'btn-primary', function () { edit(null); }) : null;
      var inact = el('label', { class: 'check ops-check ops-inline-check' }, [el('input', { type: 'checkbox', checked: RF.inactive,
        onchange: function (e) { RF.inactive = e.target.checked; drawRules(); } }), el('span', { text: t('crul_show_hidden') })]);
      var kids = [el('p', { class: 'text-sm text-muted', text: t('crul_explain') }),
        U.toolbar(U.searchBox(RF.q, t('crul_search'), function (v) { RF.q = v; drawRules(); }), [inact],
          [U.btn([U.icon('refresh')], 'btn-subtle btn-icon', loadRules, { 'aria-label': t('refresh'), title: t('refresh') })], '')];
      if (!data.agents.length) kids.push(U.alertBox('info', t('crul_no_agents')));
      if (!data.items.length) kids.push(U.emptyState('inbox', t('crul_empty_title'), t(data.can ? 'crul_empty_text' : 'crul_empty_text_ro'), addB ? [U.btn(t('crul_add'), 'btn-primary', function () { edit(null); })] : null));
      else if (!list.length) kids.push(U.emptyState('search', null, t('no_match'), null, true));
      else {
        kids.push(U.table([t('crul_col_agent'), t('crul_col_scope'), { label: t('crul_col_days'), num: true }, t('crul_col_count'), t('crul_col_source'), t('crul_col_valid'), t('crul_col_status'),
          { label: t('actions'), cls: 'ops-col-actions' }], list.map(function (r) {
          var acts = el('div', { class: 'ops-row-actions' });
          if (data.can) {
            acts.appendChild(U.btn(t('edit'), 'btn-secondary', function () { edit(r); }));
            acts.appendChild(U.btn(t(r.is_active === false ? 'crul_show' : 'crul_hide'), 'btn-subtle', function () { toggle(r); }));
          }
          var scope = [lbl('free_time_kind', r.kind), r.port_code ? t('crul_port', { p: r.port_code }) : t('crul_all_ports'),
            r.container_type ? t('crul_type', { c: r.container_type }) : t('crul_all_types')].join(' · ');
          var ex = lfdExample(r.free_days, r.counts_discharge_day);
          return el('tr', { 'data-id': r.id, class: r.is_active === false ? 'is-muted' : null }, [
            U.td([el('span', { class: 'cell-main', text: agentName(ruleAgent(r)) || U.NONE }), r.line_label ? el('span', { class: 'cell-sub', text: r.line_label }) : null]),
            U.td(el('span', { class: 'cell-sub', text: scope })),
            U.td(el('bdi', { dir: 'ltr', class: 'num', text: String(r.free_days) }), 'num'),
            U.td([el('span', { class: 'cell-main', text: lbl('free_time_start_event', r.start_event) }),
              el('span', { class: 'cell-sub', text: t(r.counts_discharge_day ? 'crul_counts_yes' : 'crul_counts_no') }),
              ex != null ? el('span', { class: 'cell-sub', text: t('crul_example', { n: r.free_days, d: ex }) }) : null]),
            U.td([el('span', { class: 'cell-main', text: r.source_text || U.NONE }), el('span', { class: 'cell-sub', text: t('crul_seen_on', { d: r.seen_on ? U.fmtDate(r.seen_on) : U.NONE }) })]),
            U.td(el('span', { class: 'cell-sub', text: (r.valid_from ? U.fmtDate(r.valid_from) : t('crul_open_start')) + ' → ' + (r.valid_to ? U.fmtDate(r.valid_to) : t('crul_open_end')) })),
            U.td(r.is_active === false ? U.pill('neutral', t('crul_hidden')) : U.pill('success', t('crul_active'))),
            U.td(acts, 'ops-col-actions')
          ]);
        }), { caption: t('crul_rules_card') }));
      }
      if (!data.can) kids.push(el('p', { class: 'text-xs text-muted', text: t('crul_owner_only') }));
      rulesBox.appendChild(U.card(t('crul_rules_card'), kids, addB ? [addB] : null, { cls: 'ops-crul-rules' }));
    }
    function edit(r) {
      r = r || {};
      var agents = data.agents.slice();
      if (r.agent_party_id && !agents.some(function (a) { return a.id === r.agent_party_id; })) agents.push({ id: r.agent_party_id, name_ar: r.agent_name_ar, name_en: r.agent_name_en });
      U.formModal({
        title: r.id ? t('crul_edit') : t('crul_add'), size: 'lg', intro: t('crul_dialog_intro'),
        fields: [
          { name: 'agent_party_id', label: t('crul_f_agent'), type: 'select', required: true, value: r.agent_party_id || '',
            options: [['', t('crul_f_agent_pick')]].concat(agents.map(function (a) { return [a.id, agentName(a)]; })), hint: t('crul_f_agent_hint') },
          { name: 'line_label', label: t('crul_f_line'), max: 80, value: r.line_label },
          { name: 'kind', label: t('crul_f_kind'), type: 'select', required: true, value: r.kind || '',
            options: [['', t('crul_pick')]].concat(codes('free_time_kind', KINDS).map(function (c) { return [c, lbl('free_time_kind', c)]; })) },
          { name: 'free_days', label: t('crul_f_days'), type: 'number', required: true, minNum: 0, maxNum: 365, step: 1, inputmode: 'numeric', ltr: true,
            value: r.free_days != null ? r.free_days : '' },
          { name: 'start_event', label: t('crul_f_start'), type: 'select', required: true, value: r.start_event || '',
            options: [['', t('crul_pick')]].concat(codes('free_time_start_event', EVENTS).map(function (c) { return [c, lbl('free_time_start_event', c)]; })) },
          // asked every time (no default): the lines differ, and a wrong guess moves every date by one day
          { name: 'counts_discharge_day', label: t('crul_f_counts'), type: 'select', required: true,
            value: r.counts_discharge_day === true ? 'yes' : r.counts_discharge_day === false ? 'no' : '',
            options: [['', t('crul_pick')], ['yes', t('crul_counts_yes')], ['no', t('crul_counts_no')]], hint: t('crul_f_counts_hint') },
          { name: 'port_code', label: t('crul_f_port'), max: 10, ltr: true, value: r.port_code, hint: t('crul_f_port_hint') },
          { name: 'container_type', label: t('crul_f_type'), max: 10, ltr: true, value: r.container_type, hint: t('crul_f_type_hint') },
          { name: 'source_text', label: t('crul_f_source'), required: true, max: 300, value: r.source_text, hint: t('crul_f_source_hint'), full: true },
          { name: 'seen_on', label: t('crul_f_seen'), type: 'date', required: true, ltr: true, value: r.seen_on },
          { name: 'valid_from', label: t('crul_f_from'), type: 'date', ltr: true, value: r.valid_from },
          { name: 'valid_to', label: t('crul_f_to'), type: 'date', ltr: true, value: r.valid_to },
          { name: 'notes', label: t('crul_f_notes'), type: 'textarea', max: 500, value: r.notes },
          { name: 'reason', label: t('crul_f_reason'), type: 'textarea', required: true, max: 500, rows: 2, value: '' }
        ],
        validate: function (v) { var p = rulePayload(v, r.id); var o = {}; if (p.error) o[p.error] = t('crul_bad_' + p.error); return o; },
        submit: function (v) {
          var p = rulePayload(v, r.id);
          if (p.error) return { data: null, error: { code: 'MRS_INVALID', field: p.error, message: t('crul_bad_' + p.error) } };
          return U.call(api, 'saveFreeTimeRule', p.rule, v.reason);
        }
      }).then(function (res) { if (!res || !sc.alive()) return; U.toast(api, t('crul_saved'), 'success'); loadRules(); });
    }
    function toggle(r) {
      var hide = r.is_active !== false;
      U.formModal({
        title: t(hide ? 'crul_hide_title' : 'crul_show_title'), size: 'sm', intro: t(hide ? 'crul_hide_text' : 'crul_show_text', { a: agentName(ruleAgent(r)) }),
        submitText: t(hide ? 'crul_hide' : 'crul_show'),
        fields: [{ name: 'reason', label: t('crul_f_reason'), type: 'textarea', required: true, max: 500, rows: 2 }],
        submit: function (v) { return U.call(api, 'setFreeTimeRuleActive', r.id, !hide, v.reason); }
      }).then(function (res) { if (!res || !sc.alive()) return; U.toast(api, t('crul_saved'), 'success'); loadRules(); });
    }

    function loadLimits() {
      U.loadingInto(limitsBox);
      return U.call(api, 'getCregRules').then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(limitsBox);
        if (r.error) { limitsBox.appendChild(U.errorState(api, r.error, loadLimits)); return; }
        drawLimits(r.data || {});
      });
    }
    function drawLimits(d) {
      U.clear(limitsBox);
      var rules = d.rules || {}, over = d.overrides && typeof d.overrides === 'object' ? d.overrides : {}, can = !!d.can_edit;
      var nh = rules.not_updated_hours, esc = Array.isArray(rules.escalation_hours) ? rules.escalation_hours : [];
      var kids = [el('p', { class: 'text-sm text-muted', text: t('crul_limits_explain') })];
      var cur = el('p', { class: 'ops-crul-cur' }, [el('span', { text: t('crul_stale_now') + ' ' }),
        nh ? el('bdi', { dir: 'ltr', class: 'num', text: String(nh) }) : null, el('span', { text: nh ? ' ' + t('crul_hours') : t('crul_stale_aging') })]);
      kids.push(cur);
      kids.push(el('p', { class: 'text-sm' }, [el('span', { text: t('crul_escalation') + ' ' }),
        el('bdi', { dir: 'ltr', class: 'num', text: esc.join(' / ') || U.NONE }), el('span', { text: ' ' + t('crul_hours') + ' — ' + t('crul_escalation_now') })]));
      // the alerts of the register are off until the owner sets the day they start (only containers out of the port from it)
      kids.push(el('p', { class: 'text-sm ops-crul-from' }, rules.alerts_from
        ? [el('span', { text: t('crul_alerts_from_now') + ' ' }), el('bdi', { dir: 'ltr', class: 'num', text: U.fmtDate(rules.alerts_from) })]
        : [U.pill('warning', t('crul_alerts_off'))]));
      if (can) {
        var inp = el('input', { class: 'form-control is-sm', type: 'text', inputmode: 'numeric', maxlength: 4, dir: 'ltr', id: 'ops-crul-hours',
          value: over.not_updated_hours != null ? String(over.not_updated_hours) : '' });
        var escIn = el('input', { class: 'form-control is-sm', type: 'text', maxlength: 30, dir: 'ltr', id: 'ops-crul-esc',
          value: Array.isArray(over.escalation_hours) ? over.escalation_hours.join(' / ') : '' });
        var fromIn = el('input', { class: 'form-control is-sm', type: 'date', dir: 'ltr', id: 'ops-crul-from', value: over.alerts_from || '' });
        var reason = el('textarea', { class: 'form-control', id: 'ops-crul-reason', rows: 2, maxlength: 500 });
        var err = el('p', { class: 'ops-form-error', role: 'alert', hidden: true });
        var save = U.btn(t('crul_limits_save'), 'btn-primary', function () {
          var o = cregOverrides(over, inp.value, escIn.value, fromIn.value);
          var msg = o.error ? t(o.error === 'escalation_hours' ? 'crul_bad_escalation' : o.error === 'alerts_from' ? 'crul_bad_alerts_from' : 'crul_bad_not_updated_hours') : !s(reason.value) ? t('crul_reason_required') : null;
          err.hidden = !msg; err.textContent = msg || '';
          if (msg) return;
          save.disabled = true;
          U.call(api, 'setCregRules', o.rules, s(reason.value)).then(function (r) {
            save.disabled = false;
            if (r.error) { err.hidden = false; err.textContent = errText(r.error); return; }
            U.toast(api, t('crul_saved'), 'success');
            if (sc.alive()) drawLimits(r.data || {});
          });
        });
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'ops-crul-hours', text: t('crul_f_stale') }), inp,
          el('span', { class: 'form-hint', text: t('crul_f_stale_hint') })]));
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'ops-crul-esc', text: t('crul_f_escalation') }), escIn,
          el('span', { class: 'form-hint', text: t('crul_f_escalation_hint') })]));
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'ops-crul-from', text: t('crul_f_alerts_from') }), fromIn,
          el('span', { class: 'form-hint', text: t('crul_f_alerts_from_hint') })]));
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'ops-crul-reason', text: t('crul_f_reason') }), reason]), err, el('div', { class: 'rpt-form-actions' }, [save]));
      } else kids.push(el('p', { class: 'text-xs text-muted', text: t('crul_owner_only') }));
      limitsBox.appendChild(U.card(t('crul_limits_card'), kids, null, { cls: 'ops-crul-limits' }));
    }
    // «الرسائل الجاهزة»: hidden when the server has no 20261225000100 (the wrapper is missing or the RPC errors with not found)
    function loadTpl() {
      var M = (api && api.MarsaApi) || window.MarsaApi || null;
      if (!M || typeof M.getCregTemplates !== 'function') return Promise.resolve();
      U.loadingInto(tplBox);
      return U.call(api, 'getCregTemplates').then(function (r) {
        if (!sc.alive()) return;
        U.doneLoading(tplBox);
        if (r.error) { tplBox.appendChild(U.errorState(api, r.error, loadTpl)); return; }
        drawTpl(r.data || {});
      });
    }
    function drawTpl(d) {
      U.clear(tplBox);
      var items = Array.isArray(d.items) ? d.items : [], ph = Array.isArray(d.placeholders) ? d.placeholders : [], can = !!d.can_edit;
      var kids = [el('p', { class: 'text-sm text-muted', text: t('crul_tpl_explain') })];
      items.forEach(function (it) {
        var tp = it.template || {}, name = (U.lang() === 'en' && it.label_en) || it.label_ar || lbl('creg_msg_template', it.code);
        var row = el('div', { class: 'ops-crul-tpl', 'data-code': it.code }, [
          el('p', { class: 'ops-crul-tpl-head' }, [el('strong', { text: name }), ' ',
            U.pill(tp.custom ? 'success' : 'neutral', t(tp.custom ? 'crul_tpl_custom' : 'crul_tpl_builtin'))]),
          el('p', { class: 'text-sm' }, [el('span', { class: 'text-muted', text: t('crul_tpl_subject') + ': ' }), el('span', { text: tp.subject || U.NONE })]),
          el('pre', { class: 'ops-crul-tpl-body', dir: 'auto', text: tp.body || U.NONE })]);
        if (can) {
          var acts = el('div', { class: 'rpt-form-actions' }, [U.btn(t('edit'), 'btn-secondary', function () { editTpl(it, ph); })]);
          if (tp.custom) acts.appendChild(U.btn(t('crul_tpl_reset'), 'btn-subtle', function () { resetTpl(it, name); }));
          row.appendChild(acts);
        }
        kids.push(row);
      });
      if (!items.length) kids.push(el('p', { class: 'ops-muted', text: U.NONE }));
      kids.push(el('p', { class: 'text-xs text-muted' }, [el('span', { text: t('crul_tpl_ph') + ' ' })].concat(ph.map(function (k) {
        return el('bdi', { dir: 'ltr', class: 'num ops-crul-ph', text: '{{' + k + '}} ' });
      }))));
      if (!can) kids.push(el('p', { class: 'text-xs text-muted', text: t('crul_owner_only') }));
      tplBox.appendChild(U.card(t('crul_tpl_card'), kids, null, { cls: 'ops-crul-tpls' }));
    }
    function editTpl(it, ph) {
      var tp = it.template || {};
      U.formModal({
        title: t('crul_tpl_edit'), intro: t('crul_tpl_intro'),
        fields: [
          { name: 'subject', label: t('crul_tpl_subject'), type: 'text', value: tp.subject || '', required: true, max: 300, full: true },
          { name: 'body', label: t('crul_tpl_body'), type: 'textarea', value: tp.body || '', required: true, rows: 12, max: 8000,
            hint: t('crul_tpl_ph') + ' ' + ph.map(function (k) { return '{{' + k + '}}'; }).join(' ') },
          { name: 'reason', label: t('crul_f_reason'), type: 'textarea', required: true, max: 500, rows: 2 }
        ],
        validate: function (v) {
          var p = tplPayload(v, ph), o = {};
          if (p.error === 'placeholder') o.body = t('crul_tpl_bad_ph', { p: p.bad.join(', ') });
          else if (p.error) o[/^subject/.test(p.error) ? 'subject' : 'body'] = t('crul_tpl_bad_' + p.error);
          if (!s(v.reason)) o.reason = t('crul_reason_required');
          return o;
        },
        submit: function (v) {
          var p = tplPayload(v, ph);
          if (p.error) return { data: null, error: { code: 'MRS_INVALID', field: 'body', message: t('crul_tpl_bad_body') } };
          return U.call(api, 'setCregTemplate', it.code, p.tpl, s(v.reason));
        }
      }).then(function (res) { if (!res || !sc.alive()) return; U.toast(api, t('crul_saved'), 'success'); loadTpl(); });
    }
    function resetTpl(it, name) {
      U.formModal({
        title: t('crul_tpl_reset'), size: 'sm', submitText: t('crul_tpl_reset'), intro: t('crul_tpl_reset_text', { n: name }),
        fields: [{ name: 'reason', label: t('crul_f_reason'), type: 'textarea', required: true, max: 500, rows: 2 }],
        validate: function (v) { return s(v.reason) ? {} : { reason: t('crul_reason_required') }; },
        submit: function (v) { return U.call(api, 'setCregTemplate', it.code, {}, s(v.reason)); }
      }).then(function (res) { if (!res || !sc.alive()) return; U.toast(api, t('crul_saved'), 'success'); loadTpl(); });
    }
    return Promise.all([loadRules(), loadLimits(), loadTpl()]);
  }

  Ops.views.container_rules = {
    allow: 'staff', titleKey: 'ops.nav_container_rules', icon: 'container',
    render: function (root, api) { return render(root, api); },
    _reset: function () { RF = { inactive: false, q: '' }; },
    _pure: { rulePayload: rulePayload, cregOverrides: cregOverrides, lfdExample: lfdExample, KINDS: KINDS, EVENTS: EVENTS,
      unknownPlaceholders: unknownPlaceholders, tplPayload: tplPayload }
  };
})();
