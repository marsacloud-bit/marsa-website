/* ==========================================================================
   مرسى | MARSA — legacy step 8: follow-up rules  →  #attention_rules (MarsaOps.views.attention_rules)
   --------------------------------------------------------------------------
   Contract: docs/online/LEGACY_REPORTS_AR.md §4 + §11 (get_status_aging_rules / set_status_aging_rules / set_email_otp_login).
   Legacy: الرمز.js transactionAttentionRulesR12119_ (new 24/48 h, active 48/96, complete 24/48, transport 24/48, under
   billing 48/96; an appointment passed and not updated 6/12 h; an overdue empty return is always critical).
   * Every staff member reads the rules in force; the org OWNER (org-wide admin, aal2 session) edits them with a reason
     (owner decision 2026-11-11 (4)); a row equal to its default is not stored (the save replaces all overrides).
   * The e-mail code login switch of the org (OFF by default) — shown with the platform switch of this site
     (MARSA_CONFIG.emailOtpLogin); both must be on for the login page to offer it.
   * A per-device switch for the response-time badge (MarsaShell.responseBadge, OFF by default).
   * «مهلة إرجاع الحاويات» (20261128000100): how many days before the empty-return deadline the alert «اطلب تمديدًا من الوكيل
     الملاحي» starts (lead_days, default 3) and the default extension days of a request (default 7) — owner + reason; the
     extension request text (subject / body with the fixed {{placeholders}}, or the built-in Arabic + English text).
   Strings: 'lrpt'. Data → textContent / createElement only.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var KEYS = ['new', 'in_progress', 'customs_declaration', 'appointment', 'transport', 'empty_return', 'operationally_complete', 'under_billing', 'appointment_not_updated'];
  var MAX_H = 2160;

  function hours(v) { var s = String(v == null ? '' : v).trim(); if (!/^\d{1,4}$/.test(s)) return null; var n = +s; return n >= 1 && n <= MAX_H ? n : null; }
  // the form rows → the overrides to store (rows equal to the default are left out); {error: key} when a row is invalid
  function overridesFrom(values, defaults) {
    var out = {};
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i], v = values[k] || {}, d = (defaults || {})[k] || {};
      if (v.off) { out[k] = null; continue; }   // a rule switched off is stored as null (the contract): kept off on every save
      var w = hours(v.warning_hours), c = hours(v.critical_hours);
      if (w == null || c == null || w >= c) return { error: k };
      if (w === +d.warning_hours && c === +d.critical_hours) continue;
      out[k] = { warning_hours: w, critical_hours: c };
    }
    return { rules: out };
  }

  function render(root, api) {
    var U = Ops.ui, K = window.MarsaExport && window.MarsaExport.kit && window.MarsaExport.kit();
    if (!U || !K) return;
    K.use(api);
    var lt = K.lt, el = U.el, sc = U.scope(root);
    U.clear(root);
    root.classList.add('ops-view', 'lrpt-rules');
    root.appendChild(U.head(lt('rules_title'), lt('rules_sub')));
    var body = el('div', { class: 'app-stack' });
    root.appendChild(body);
    if (!K.hasFn(api, 'getStatusAgingRules')) { body.appendChild(U.alertBox('warning', K.t('api_missing', { fn: 'getStatusAgingRules' }))); return; }
    // one stage list (owner review 2026-11-26): each rule stays keyed on its internal stage, its label is the OWNER step
    // that holds that stage (the organisation's general stage set, else the owner's defaults: MarsaApi.stages); when the
    // step groups several internal stages the internal name follows as a small detail, so the two rows stay apart
    var MA = api.MarsaApi || window.MarsaApi, ST = MA && MA.stages && typeof MA.stages.ruleLabel === 'function' ? MA.stages : null;
    var steps = null;
    function stageOf(k) {
      if (k === 'appointment_not_updated') return { label: lt('rule_appointment_not_updated'), detail: null };
      var internal = K.lab('operational_status', k, api);
      return ST ? ST.ruleLabel(steps, k, internal) : { label: internal, detail: null };
    }
    function stageText(k) { var x = stageOf(k); return x.detail ? x.label + ' — ' + x.detail : x.label; }
    function load() {
      U.loadingInto(body);
      var setsP = ST && typeof MA.listStageSets === 'function' ? MA.listStageSets({ orgId: api.orgId }).then(function (r) { return r && r.data; }, function () { return null; }) : Promise.resolve(null);
      return Promise.all([U.call(api, 'getStatusAgingRules'), setsP]).then(function (rs) {
        var r = rs[0];
        if (!sc.alive()) return;
        U.doneLoading(body);
        steps = ST ? ST.stepsFor(rs[1] || [], {}, true) : null;
        if (r.error) { body.appendChild(U.errorState(api, r.error, load)); return; }
        draw(r.data || {});
      });
    }
    function errText(e) {
      if (U.errCode(e) === 'MRS_MFA_REQUIRED') return lt('rules_need_mfa');
      return U.errMsg(e, api);
    }
    function draw(d) {
      var rules = d.rules || {}, defs = d.defaults || {}, over = d.overrides || {}, can = !!d.can_edit;
      var inputs = {};
      var trs = KEYS.map(function (k) {
        var has = function (o) { return Object.prototype.hasOwnProperty.call(o, k); };
        var off = (has(over) && over[k] === null) || (has(rules) && rules[k] === null);
        var r = off ? {} : (rules[k] || defs[k] || {}), isOver = !off && !!over[k];
        var stg = stageOf(k), label = stageText(k);
        function cell(name) {
          if (!can) return U.td(off ? '—' : U.ltr(K.fmtNum(r[name], 0)), 'num');
          var dv = off ? (defs[k] || {})[name] : r[name];
          var inp = el('input', { class: 'form-control is-sm lrpt-hours', type: 'text', inputmode: 'numeric', maxlength: 4, dir: 'ltr', name: k + '.' + name,
            'aria-label': lt('rules_aria', { s: label, f: lt(name === 'warning_hours' ? 'rules_warning' : 'rules_critical') }), value: dv != null ? String(dv) : '' });
          inp.disabled = off;
          inputs[k] = inputs[k] || {}; inputs[k][name] = inp;
          return U.td(inp, 'num');
        }
        var def = defs[k] || {};
        var wCell = cell('warning_hours'), cCell = cell('critical_hours');
        var pill = off ? U.pill('warning', lt('rules_off')) : isOver ? U.pill('info', lt('rules_override')) : U.pill('neutral', lt('rules_default'));
        var src = [pill];
        if (can) {
          var offBox = el('input', { type: 'checkbox', name: k + '.off', 'aria-label': lt('rules_off_aria', { s: label }) });
          offBox.checked = off;
          offBox.addEventListener('change', function () { inputs[k].warning_hours.disabled = inputs[k].critical_hours.disabled = offBox.checked; });
          inputs[k].off = offBox;
          src.push(el('label', { class: 'ops-inline-check' }, [offBox, el('span', { text: lt('rules_off_toggle') })]));
        }
        var nameCell = stg.detail ? el('span', null, [el('span', { text: stg.label }), ' ', el('small', { class: 'text-xs text-muted', text: stg.detail })]) : stg.label;
        return el('tr', { 'data-rule': k, 'data-step': stg.step ? stg.step.code : null }, [U.td(nameCell), wCell, cCell,
          U.td(el('span', { class: 'lrpt-rule-src' }, src)),
          U.td(el('span', { class: 'text-xs text-muted', text: lt('rules_default_val', { w: def.warning_hours != null ? def.warning_hours : '—', c: def.critical_hours != null ? def.critical_hours : '—' }) }))]);
      });
      trs.push(el('tr', { class: 'lrpt-rule-fixed' }, [U.td(lt('rule_empty_return_overdue')), U.td('—', 'num'), U.td(lt('rules_always'), 'num'), U.td(U.pill('danger', lt('rules_fixed'))), U.td('')]));
      var tbl = U.table([lt('rules_status'), { label: lt('rules_warning'), num: true }, { label: lt('rules_critical'), num: true }, lt('rules_source'), lt('rules_default_col')], trs, { caption: lt('rules_title') });
      var kids = [el('p', { class: 'text-sm text-muted', text: lt('rules_explain') }), tbl];
      if (can) {
        var reason = el('textarea', { class: 'form-control', id: 'lrpt-rules-reason', rows: 2, maxlength: 500 });
        var err = el('p', { class: 'rpt-form-error', role: 'alert', hidden: true });
        var save = U.btn(lt('rules_save'), 'btn-primary', function () {
          var vals = {};
          KEYS.forEach(function (k) { vals[k] = { warning_hours: inputs[k].warning_hours.value, critical_hours: inputs[k].critical_hours.value, off: !!(inputs[k].off && inputs[k].off.checked) }; });
          var o = overridesFrom(vals, defs);
          var msg = o.error ? lt('rules_bad_row', { s: stageText(o.error), max: MAX_H }) : !String(reason.value || '').trim() ? lt('rules_reason_required') : null;
          err.hidden = !msg; err.textContent = msg || '';
          if (msg) return;
          save.disabled = true;
          U.call(api, 'setStatusAgingRules', o.rules, String(reason.value).trim()).then(function (r) {
            save.disabled = false;
            if (r.error) { err.hidden = false; err.textContent = errText(r.error); return; }
            U.toast(api, lt('rules_saved'), 'success');
            U.clear(body); draw(r.data || {});
          });
        });
        var restore = U.btn(lt('rules_restore'), 'btn-ghost', function () {
          KEYS.forEach(function (k) {
            var dd = defs[k] || {};
            inputs[k].warning_hours.value = dd.warning_hours != null ? String(dd.warning_hours) : ''; inputs[k].critical_hours.value = dd.critical_hours != null ? String(dd.critical_hours) : '';
            if (inputs[k].off) inputs[k].off.checked = false;
            inputs[k].warning_hours.disabled = inputs[k].critical_hours.disabled = false;
          });
        });
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rules-reason', text: lt('rules_reason') }), reason]), err, el('div', { class: 'rpt-form-actions' }, [save, restore]));
      } else kids.push(el('p', { class: 'text-xs text-muted', text: lt('rules_owner_only') }));
      body.appendChild(U.card(lt('rules_card'), kids, null, { cls: 'lrpt-rules-card' }));
      body.appendChild(otpCard(d, can));
      body.appendChild(deviceCard());
      if (K.hasFn(api, 'getEmptyReturnRules')) body.appendChild(rxCard());
    }
    function otpCard(d, can) {
      var cfg = window.MARSA_CONFIG || {}, platform = cfg.emailOtpLogin === true, org = d.email_otp_login === true;
      var kids = [
        el('p', { class: 'text-sm', text: lt('otp_explain') }),
        el('ul', { class: 'kv' }, [
          el('li', null, [el('span', { class: 'k', text: lt('otp_platform') }), el('span', { class: 'v' }, U.pill(platform ? 'success' : 'neutral', lt(platform ? 'otp_on' : 'otp_off')))]),
          el('li', null, [el('span', { class: 'k', text: lt('otp_org') }), el('span', { class: 'v' }, U.pill(org ? 'success' : 'neutral', lt(org ? 'otp_on' : 'otp_off')))])
        ]),
        el('p', { class: 'text-xs text-muted', text: lt('otp_mfa_note') })
      ];
      if (can && K.hasFn(api, 'setEmailOtpLogin')) {
        var reason = el('textarea', { class: 'form-control', id: 'lrpt-otp-reason', rows: 2, maxlength: 500 });
        var err = el('p', { class: 'rpt-form-error', role: 'alert', hidden: true });
        var b = U.btn(lt(org ? 'otp_turn_off' : 'otp_turn_on'), org ? 'btn-secondary' : 'btn-primary', function () {
          if (!String(reason.value || '').trim()) { err.hidden = false; err.textContent = lt('rules_reason_required'); return; }
          b.disabled = true;
          U.call(api, 'setEmailOtpLogin', !org, String(reason.value).trim()).then(function (r) {
            b.disabled = false;
            if (r.error) { err.hidden = false; err.textContent = errText(r.error); return; }
            U.toast(api, lt(!org ? 'otp_now_on' : 'otp_now_off'), 'success');
            U.clear(body); draw(r.data || {});
          });
        }, { 'data-act': 'otp-toggle' });
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-otp-reason', text: lt('rules_reason') }), reason]), err, b);
      }
      return U.card(lt('otp_title'), kids, null, { cls: 'lrpt-otp-card' });
    }
    // 20261128000100: the empty-return lead time + the default extension days + the extension request text
    function rxCard() {
      var holder = el('div', { class: 'lrpt-rx-holder' });
      U.call(api, 'getEmptyReturnRules').then(function (r) {
        if (!sc.alive()) return;
        U.clear(holder);
        if (r.error) { holder.appendChild(U.card(lt('rx_title'), [U.alertBox('warning', errText(r.error))], null, { cls: 'lrpt-rx-card' })); return; }
        holder.appendChild(rxDraw(r.data || {}));
      });
      return holder;
    }
    function rxDraw(d) {
      var rules = d.rules || {}, defs = d.defaults || {}, can = !!d.can_edit, tpl = d.template || {}, builtin = d.builtin || {};
      var kids = [el('p', { class: 'text-sm text-muted', text: lt('rx_explain') })];
      var lead = el('input', { class: 'form-control is-sm lrpt-days', type: 'text', inputmode: 'numeric', maxlength: 2, dir: 'ltr', name: 'rx.lead_days', id: 'lrpt-rx-lead',
        value: rules.lead_days != null ? String(rules.lead_days) : '' });
      var days = el('input', { class: 'form-control is-sm lrpt-days', type: 'text', inputmode: 'numeric', maxlength: 2, dir: 'ltr', name: 'rx.default_request_days', id: 'lrpt-rx-days',
        value: rules.default_request_days != null ? String(rules.default_request_days) : '' });
      lead.disabled = days.disabled = !can;
      kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rx-lead', text: lt('rx_lead') }), lead,
        el('span', { class: 'form-hint', text: lt('rx_lead_hint', { d: defs.lead_days != null ? defs.lead_days : 3 }) })]));
      kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rx-days', text: lt('rx_days') }), days,
        el('span', { class: 'form-hint', text: lt('rx_days_hint', { d: defs.default_request_days != null ? defs.default_request_days : 7 }) })]));
      var subj = el('input', { class: 'form-control', type: 'text', maxlength: 300, dir: 'auto', id: 'lrpt-rx-subject', value: tpl.subject || '' });
      var bodyT = el('textarea', { class: 'form-control', rows: 12, maxlength: 8000, dir: 'auto', id: 'lrpt-rx-body' }); bodyT.value = tpl.body || '';
      subj.disabled = bodyT.disabled = !can;
      kids.push(el('h4', { class: 'ops-sub-title', text: lt('rx_tpl') + ' — ' + lt(tpl.custom ? 'rx_tpl_custom' : 'rx_tpl_builtin') }));
      kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rx-subject', text: lt('rx_tpl_subject') }), subj]));
      kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rx-body', text: lt('rx_tpl_body') }), bodyT,
        el('span', { class: 'form-hint', text: lt('rx_tpl_vars', { v: (d.placeholders || []).map(function (k) { return '{{' + k + '}}'; }).join(' ') }) })]));
      if (can) {
        var reason = el('textarea', { class: 'form-control', id: 'lrpt-rx-reason', rows: 2, maxlength: 500 });
        var err = el('p', { class: 'rpt-form-error', role: 'alert', hidden: true });
        var n30 = function (v) { var x = String(v == null ? '' : v).trim(); return /^\d{1,2}$/.test(x) && +x >= 1 && +x <= 30 ? +x : null; };
        var done = function (r) {
          if (r.error) { err.hidden = false; err.textContent = errText(r.error); return false; }
          var h = card.parentNode;
          if (h) { U.clear(h); h.appendChild(rxDraw(r.data || {})); }
          return true;
        };
        var save = U.btn(lt('rx_save'), 'btn-primary', function () {
          var l = n30(lead.value), dd = n30(days.value);
          var msg = l == null || dd == null ? lt('rx_bad') : !String(reason.value || '').trim() ? lt('rules_reason_required') : null;
          err.hidden = !msg; err.textContent = msg || '';
          if (msg) return;
          var o = {};
          if (l !== +defs.lead_days) o.lead_days = l;
          if (dd !== +defs.default_request_days) o.default_request_days = dd;
          save.disabled = true;
          U.call(api, 'setEmptyReturnRules', o, String(reason.value).trim()).then(function (r) {
            save.disabled = false;
            if (done(r)) U.toast(api, lt('rx_saved'), 'success');
          });
        }, { 'data-act': 'rx-save' });
        var saveT = U.btn(lt('rx_tpl_save'), 'btn-secondary', function () {
          var msg = !String(subj.value || '').trim() || !String(bodyT.value || '').trim() ? lt('rx_tpl_empty') : !String(reason.value || '').trim() ? lt('rules_reason_required') : null;
          err.hidden = !msg; err.textContent = msg || '';
          if (msg) return;
          saveT.disabled = true;
          U.call(api, 'setReturnExtensionTemplate', { subject: subj.value, body: bodyT.value }, String(reason.value).trim()).then(function (r) {
            saveT.disabled = false;
            if (done(r)) U.toast(api, lt('rx_tpl_saved'), 'success');
          });
        }, { 'data-act': 'rx-tpl-save' });
        var resetT = U.btn(lt('rx_tpl_reset'), 'btn-ghost', function () {
          if (!String(reason.value || '').trim()) { err.hidden = false; err.textContent = lt('rules_reason_required'); return; }
          resetT.disabled = true;
          U.call(api, 'setReturnExtensionTemplate', null, String(reason.value).trim()).then(function (r) {
            resetT.disabled = false;
            if (done(r)) U.toast(api, lt('rx_tpl_reset_done'), 'success');
          });
        }, { 'data-act': 'rx-tpl-reset' });
        resetT.disabled = !tpl.custom;
        kids.push(el('div', { class: 'form-group' }, [el('label', { class: 'form-label', for: 'lrpt-rx-reason', text: lt('rules_reason') }), reason]), err,
          el('div', { class: 'rpt-form-actions' }, [save, saveT, resetT]));
        if (builtin.subject && !tpl.custom) kids.push(el('p', { class: 'text-xs text-muted', text: lt('rx_tpl_builtin_note') }));
      } else kids.push(el('p', { class: 'text-xs text-muted', text: lt('rules_owner_only') }));
      var card = U.card(lt('rx_title'), kids, null, { cls: 'lrpt-rx-card' });
      return card;
    }
    function deviceCard() {
      var SH = window.MarsaShell, box = el('input', { type: 'checkbox', id: 'lrpt-rt-badge' });
      box.checked = !!(SH && typeof SH.responseBadge === 'function' && SH.responseBadge());
      box.disabled = !(SH && typeof SH.responseBadge === 'function');
      box.addEventListener('change', function () { if (SH && SH.responseBadge) SH.responseBadge(!!box.checked); });
      return U.card(lt('device_title'), [el('label', { class: 'ops-inline-check', for: 'lrpt-rt-badge' }, [box, el('span', { text: lt('device_rt_badge') })]),
        el('p', { class: 'text-xs text-muted', text: lt('device_rt_note') })], null, { cls: 'lrpt-device-card' });
    }
    return load();
  }

  Ops.views.attention_rules = {
    allow: 'staff', titleKey: 'lrpt.nav_rules', icon: 'clock',
    render: function (root, api) { return render(root, api); },
    _pure: { KEYS: KEYS, overridesFrom: overridesFrom, hours: hours }
  };
})();
