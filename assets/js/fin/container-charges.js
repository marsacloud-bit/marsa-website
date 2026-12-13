/* ==========================================================================
   مرسى | MARSA — owner ج8 phase 5: #container_charges («أجور الحاويات»)
   --------------------------------------------------------------------------
   Migration 20261227000100_creg_finance.sql. Uses MarsaOps.ui + MarsaOps.finUi.
   Not a menu item (nav: false): opened from #demurrage and from a supplier
   invoice (#costs/<id>).
     #container_charges              the charge tiers of each line (finance; seeded empty)
     #container_charges/claims       one claim per wrong deduction («قيد المراجعة» apart
                                     from «تحمّلها المكتب»)
     #container_charges/<invoice id> the line's container-charge invoice checked before
                                     approval: link each line to its container + bucket,
                                     run the check (a WARNING — approval is not blocked)
   Nothing here sends a message, moves a stage or writes to Daftra.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  Ops.views = Ops.views || {};

  var BUCKETS = ['port_storage', 'line_detention', 'temp_yard', 'paid_extension', 'damage', 'extra_trip'];
  var KINDS = ['detention', 'demurrage', 'combined'];
  var CLAIM_STATUSES = ['under_review', 'borne_by_office', 'recovered', 'rejected'];
  var REASONS = ['overcharge', 'cannot_return_days', 'waived', 'free_extension', 'not_ours', 'wrong_rate', 'other'];
  var RESULT_TONE = { match: 'success', over: 'danger', under: 'warning', no_rule: 'warning', incomplete: 'warning', manual: 'neutral', soc: 'neutral' };
  var CLAIM_TONE = { under_review: 'warning', borne_by_office: 'danger', recovered: 'success', rejected: 'neutral' };
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function noKit(root) {
    while (root.firstChild) root.removeChild(root.firstChild);
    var d = document.createElement('div');
    d.className = 'alert alert-danger';
    d.setAttribute('role', 'alert');
    d.textContent = ((window.MarsaOpsDict || {}).ar || {}).kit_missing || 'MarsaOps.ui missing';
    root.appendChild(d);
  }

  function render(root, api, param) {
    var F = Ops.finKit && Ops.finKit();
    if (!F) return noKit(root);
    var U = F.U, el = U.el, t = F.t, sc = U.scope(root);
    var tab = param === 'claims' ? 'claims' : param && UUID_RE.test(param) ? 'invoice' : 'tiers';
    U.clear(root);
    root.classList.add('ops-view', 'fin-view', 'fin-cc');
    root.appendChild(el('p', { class: 'ops-back' }, el('a', { href: '#demurrage' }, [U.icon('chevronStart', 'icon-flip'), el('span', { text: t('cc_back') })])));
    root.appendChild(U.head(t('cc_title'), t('cc_sub'), []));
    var tabs = [['tiers', t('ctier_tab')], ['claims', t('cclaim_tab')]];
    if (tab === 'invoice') tabs.push(['invoice', t('cchk_tab')]);
    root.appendChild(F.tabs(tabs, tab, function (k) { U.go(api, k === 'tiers' ? '#container_charges' : '#container_charges/' + k); }, t('cc_title')));
    var body = el('div', { class: 'app-stack' });
    root.appendChild(body);

    function lab(domain, code) { return F.lab(domain, code, api); }
    function pill(tone, text) { return U.pill(tone || 'neutral', text); }
    function money(v, cur) { return F.money(v, cur || 'SAR', api); }
    function ctr(no) { return no ? el('bdi', { dir: 'ltr', class: 'num mono', text: no }) : U.NONE; }
    function totalsNode(obj) {
      var keys = Object.keys(obj || {});
      if (!keys.length) return el('span', { class: 'ops-muted', text: U.NONE });
      return el('span', null, keys.map(function (c, i) { return el('span', null, [i ? ' · ' : null, money(obj[c], c)]); }));
    }
    function reasonDialog(title, submit, o) {
      o = o || {};
      return F.noteDialog(api, { title: title, intro: o.intro, warn: o.warn, noteLabel: t('reason'), required: true, submitText: o.submitText || t('save'), submit: submit });
    }

    /* ------------------------------------------------------------ tiers */
    function renderTiers() {
      var showAll = false, agentId = '';
      function load() {
        U.loadingInto(body);
        var f = { includeInactive: showAll };
        if (agentId) f.agentPartyId = agentId;
        return U.call(api, 'listLineChargeTiers', f).then(function (r) {
          if (!sc.alive()) return;
          U.doneLoading(body);
          if (r.error) { body.appendChild(U.errorState(api, r.error, load)); return; }
          draw(F.dataOf(r));
        });
      }
      function draw(d) {
        var items = d.items || [], agents = d.agents || [], edit = d.can_edit === true;
        body.appendChild(el('p', { class: 'form-hint fin-card-note', text: t('ctier_rule') }));
        var fl = [
          U.select('agent', t('ctier_agent'), [['', t('ctier_agent') + ': ' + t('all')]].concat(agents.map(function (a) { return [a.id, U.partyName(a)]; })), agentId, function (v) { agentId = v; load(); }),
          U.select('show', t('ctier_show'), [['', t('ctier_active_only')], ['all', t('ctier_with_hidden')]], showAll ? 'all' : '', function (v) { showAll = v === 'all'; load(); })
        ];
        var acts = [U.btn([U.icon('refresh')], 'btn-subtle btn-icon', load, { 'aria-label': t('refresh'), title: t('refresh') })];
        if (edit) acts.unshift(U.btn([U.icon('plus'), el('span', { text: t('ctier_new') })], 'btn-primary', function () { tierDialog(null, agents).then(function (x) { if (x) load(); }); }));
        body.appendChild(U.toolbar(null, fl, acts, t('count_n', { n: items.length })));
        if (!items.length) { body.appendChild(U.card(null, U.emptyState('list', t('ctier_empty_title'), t('ctier_empty_text')))); return; }
        body.appendChild(U.card(null, U.table([t('ctier_agent'), t('ctier_scope'), t('ctier_kind'), t('ctier_days'), { label: t('ctier_rate'), num: true }, t('ctier_source'), t('ctier_valid'), { label: t('actions'), cls: 'ops-col-actions' }],
          items.map(function (x) {
            var acts = el('div', { class: 'ops-row-actions' });
            if (edit) {
              if (x.is_active) acts.appendChild(U.btn(t('edit'), 'btn-secondary', function () { tierDialog(x, agents).then(function (y) { if (y) load(); }); }));
              acts.appendChild(U.btn(x.is_active ? t('ctier_hide') : t('ctier_show_again'), 'btn-subtle', function () {
                reasonDialog(x.is_active ? t('ctier_hide') : t('ctier_show_again'), function (note) { return U.call(api, 'setLineChargeTierActive', x.id, !x.is_active, note); }).then(function (y) { if (y) load(); });
              }));
            }
            var scope = [x.port_code ? el('bdi', { dir: 'ltr', class: 'num', text: x.port_code }) : t('ctier_any_port'), ' · ', x.container_type ? el('bdi', { dir: 'ltr', class: 'num', text: x.container_type }) : t('ctier_any_type')];
            var days = el('bdi', { dir: 'ltr', class: 'num', text: x.from_day + (x.to_day != null ? '–' + x.to_day : '+') });
            var valid = [x.valid_from ? U.fmtDate(x.valid_from) : null, x.valid_to ? U.fmtDate(x.valid_to) : null].filter(Boolean).join(' → ');
            return el('tr', { class: x.is_active ? null : 'is-muted' }, [
              U.td([el('span', { class: 'cell-main', text: (U.lang() === 'en' && x.agent_name_en) || x.agent_name_ar || U.NONE }), x.line_label ? el('span', { class: 'cell-sub', text: x.line_label }) : null]),
              U.td(scope), U.td(lab('free_time_kind', x.kind)), U.td(days), U.td(money(x.rate, x.currency), 'num'),
              U.td([el('span', { class: 'cell-main', text: x.source_text || U.NONE }), el('span', { class: 'cell-sub', text: t('ctier_seen_on', { d: U.fmtDate(x.seen_on) }) })]),
              U.td([valid || t('ctier_open_ended'), x.is_active ? null : el('span', { class: 'cell-sub', text: t('ctier_hidden') })]),
              U.td(acts, 'ops-col-actions')
            ]);
          }), { caption: t('ctier_tab') }), null, { flush: true }));
      }
      return load();
    }
    function tierDialog(x, agents) {
      x = x || {};
      return U.formModal({
        title: x.id ? t('ctier_edit') : t('ctier_new'), intro: t('ctier_intro'), submitText: t('save'),
        fields: [
          { name: 'agent_party_id', label: t('ctier_agent'), type: 'select', required: true, value: x.agent_party_id || '', options: [['', U.NONE]].concat((agents || []).map(function (a) { return [a.id, U.partyName(a)]; })) },
          { name: 'line_label', label: t('ctier_line_label'), value: x.line_label || '', max: 80 },
          { name: 'port_code', label: t('ctier_port'), value: x.port_code || '', max: 5, ltr: true, hint: t('ctier_blank_any') },
          { name: 'container_type', label: t('ctier_type'), value: x.container_type || '', max: 10, ltr: true, hint: t('ctier_blank_any') },
          { name: 'kind', label: t('ctier_kind'), type: 'select', required: true, value: x.kind || 'detention', options: KINDS.map(function (k) { return [k, lab('free_time_kind', k)]; }) },
          { name: 'from_day', label: t('ctier_from_day'), required: true, value: x.from_day != null ? String(x.from_day) : '', ltr: true, inputmode: 'numeric', pattern: /^[0-9]{1,4}$/ },
          { name: 'to_day', label: t('ctier_to_day'), value: x.to_day != null ? String(x.to_day) : '', ltr: true, inputmode: 'numeric', pattern: /^[0-9]{1,4}$/, hint: t('ctier_to_day_hint') },
          { name: 'rate', label: t('ctier_rate'), required: true, value: x.rate != null ? F.amountStr(x.rate) : '', ltr: true, inputmode: 'decimal', pattern: F.MONEY_RE, patternMsg: t('money_invalid') },
          { name: 'currency', label: t('f_currency'), value: x.currency || 'SAR', max: 3, ltr: true, pattern: F.CUR_RE },
          { name: 'source_text', label: t('ctier_source'), required: true, value: x.source_text || '', max: 300, hint: t('ctier_source_hint') },
          { name: 'seen_on', label: t('ctier_seen'), type: 'date', required: true, value: x.seen_on || '' },
          { name: 'valid_from', label: t('ctier_valid_from'), type: 'date', value: x.valid_from || '' },
          { name: 'valid_to', label: t('ctier_valid_to'), type: 'date', value: x.valid_to || '' },
          { name: 'reason', label: t('reason'), type: 'textarea', required: true, rows: 2, max: 500, full: true }
        ],
        validate: function (v) {
          var bad = {};
          if (v.to_day && +F.western(v.to_day) < +F.western(v.from_day)) bad.to_day = t('ctier_to_day_bad');
          if (v.valid_to && v.valid_from && v.valid_to < v.valid_from) bad.valid_to = t('ctier_valid_bad');
          if (v.seen_on && v.seen_on > U.isoDay(new Date())) bad.seen_on = t('date_future');
          return bad;
        },
        submit: function (v) {
          var p = { agent_party_id: v.agent_party_id, line_label: U.nn(v.line_label), port_code: U.nn(v.port_code) ? v.port_code.trim().toUpperCase() : null,
            container_type: U.nn(v.container_type), kind: v.kind, from_day: +F.western(v.from_day), to_day: U.nn(v.to_day) ? +F.western(v.to_day) : null,
            rate: F.r2(F.num(v.rate)), currency: (U.nn(v.currency) || 'SAR').toUpperCase(), source_text: U.nn(v.source_text), seen_on: v.seen_on,
            valid_from: U.nn(v.valid_from), valid_to: U.nn(v.valid_to) };
          if (x.id) p.id = x.id;
          return U.call(api, 'saveLineChargeTier', p, v.reason);
        }
      });
    }

    /* ------------------------------------------------------------ claims */
    function renderClaims() {
      var status = 'under_review';
      function load() {
        U.loadingInto(body);
        var f = { limit: 200 };
        if (status) f.status = status;
        return U.call(api, 'listContainerClaims', f).then(function (r) {
          if (!sc.alive()) return;
          U.doneLoading(body);
          if (r.error) { body.appendChild(U.errorState(api, r.error, load)); return; }
          draw(F.dataOf(r));
        });
      }
      function draw(d) {
        var items = d.items || [], tot = d.totals || {};
        body.appendChild(el('p', { class: 'form-hint fin-card-note', text: t('cclaim_rule') }));
        var kp = el('div', { class: 'adm-tiles ops-kpis fin-kpis' });
        CLAIM_STATUSES.forEach(function (s) {
          var k = U.kpi(lab('container_claim_status', s), '', CLAIM_TONE[s], { active: status === s, onClick: function () { status = status === s ? '' : s; load(); } });
          var v = k.querySelector('.stat-value'); if (v) { U.clear(v); v.appendChild(totalsNode(tot[s])); }
          kp.appendChild(k);
        });
        body.appendChild(kp);
        body.appendChild(U.toolbar(null, [U.select('status', t('f_status'), [['', t('f_status') + ': ' + t('all')]].concat(CLAIM_STATUSES.map(function (s) { return [s, lab('container_claim_status', s)]; })), status, function (v) { status = v; load(); })],
          [U.btn([U.icon('refresh')], 'btn-subtle btn-icon', load, { 'aria-label': t('refresh'), title: t('refresh') })], t('count_n', { n: d.total != null ? d.total : items.length })));
        if (!items.length) { body.appendChild(U.card(null, U.emptyState('inbox', t('cclaim_empty_title'), t('cclaim_empty_text')))); return; }
        body.appendChild(U.card(null, U.table([t('container'), t('cclaim_invoice'), t('cbucket'), t('reason'), { label: t('f_amount'), num: true }, t('f_status'), { label: t('actions'), cls: 'ops-col-actions' }],
          items.map(function (x) { return claimRow(x, d, load); }), { caption: t('cclaim_tab') }), null, { flush: true }));
      }
      return load();
    }
    function claimRow(x, d, reload) {
      var acts = el('div', { class: 'ops-row-actions' });
      if (x.status === 'under_review') {
        if (d.can_write) acts.appendChild(U.btn(t('cclaim_progress'), 'btn-secondary', function () { progressDialog(x).then(function (y) { if (y) reload(); }); }));
        if (d.can_write || d.can_approve) acts.appendChild(U.btn(t('cclaim_decide'), 'btn-primary', function () { decideDialog(x, d.can_approve).then(function (y) { if (y) reload(); }); }));
      }
      var sub = [x.sent_at ? t('cclaim_sent_on', { d: U.fmtDate(x.sent_at) }) : t('cclaim_not_sent'), x.agent_answer ? t('cclaim_answer', { a: x.agent_answer }) : null].filter(Boolean).join(' · ');
      return el('tr', null, [
        U.td([ctr(x.container_no), el('span', { class: 'cell-sub' }, U.txLink(x))]),
        U.td(x.supplier_invoice_id ? F.invLink(x.supplier_invoice_id, x.invoice_number) : U.NONE),
        U.td(lab('container_charge_bucket', x.bucket)),
        U.td([el('span', { class: 'cell-main', text: lab('container_claim_reason', x.reason) }), el('span', { class: 'cell-sub', text: x.note || '' })]),
        U.td(money(x.amount, x.currency), 'num'),
        U.td([pill(CLAIM_TONE[x.status], lab('container_claim_status', x.status)), el('span', { class: 'cell-sub', text: x.status === 'under_review' ? sub : (x.decision_note || '') })]),
        U.td(acts, 'ops-col-actions')
      ]);
    }
    function progressDialog(x) {
      return U.formModal({
        title: t('cclaim_progress'), intro: t('cclaim_progress_intro'), size: 'sm', submitText: t('save'),
        fields: [
          { name: 'sent_at', label: t('cclaim_sent_at'), type: 'date', value: x.sent_at ? String(x.sent_at).slice(0, 10) : '' },
          { name: 'agent_answer', label: t('cclaim_agent_answer'), type: 'textarea', rows: 3, max: 2000, value: x.agent_answer || '', full: true }
        ],
        validate: function (v) { return !U.nn(v.sent_at) && !U.nn(v.agent_answer) ? { sent_at: t('required') } : null; },
        submit: function (v) {
          var p = {};
          if (U.nn(v.sent_at)) p.sent_at = v.sent_at + 'T12:00:00+03:00';
          if (U.nn(v.agent_answer)) p.agent_answer = U.nn(v.agent_answer);
          return U.call(api, 'recordClaimProgress', x.id, p);
        }
      });
    }
    function decideDialog(x, approver) {
      var opts = [['recovered', lab('container_claim_status', 'recovered')], ['rejected', lab('container_claim_status', 'rejected')]];
      if (approver) opts.push(['borne_by_office', lab('container_claim_status', 'borne_by_office')]);
      return U.formModal({
        title: t('cclaim_decide'), size: 'sm', warn: t('cclaim_decide_warn'), submitText: t('cclaim_decide'),
        fields: [
          { name: 'status', label: t('f_status'), type: 'select', required: true, value: 'recovered', options: opts, hint: approver ? t('cclaim_borne_hint') : t('cclaim_borne_approver') },
          { name: 'note', label: t('note'), type: 'textarea', required: true, rows: 3, max: 2000, full: true }
        ],
        submit: function (v) { return U.call(api, 'decideContainerClaim', x.id, { status: v.status, note: U.nn(v.note) }); }
      });
    }

    /* ------------------------------------------------------------ the invoice check */
    function renderInvoice(siId) {
      function load() {
        U.loadingInto(body);
        return U.call(api, 'invoiceChargeCheck', siId).then(function (r) {
          if (!sc.alive()) return;
          U.doneLoading(body);
          if (r.error) { body.appendChild(U.errorState(api, r.error, load)); return; }
          draw(F.dataOf(r));
        });
      }
      function run() {
        return U.call(api, 'checkLineChargeInvoice', siId).then(function (r) {
          if (!sc.alive()) return;
          if (r.error) { F.toastErr(api, r.error); return; }
          U.toast(api, t('cchk_done'), 'success');
          U.clear(body); draw(F.dataOf(r));
        });
      }
      function draw(d) {
        var inv = d.invoice || {}, s = d.summary || {}, w = d.can_write === true;
        var acts = [U.btn(t('cchk_open_invoice'), 'btn-secondary', function () { U.go(api, '#costs/' + inv.id); })];
        if (w && s.n_links > 0) acts.unshift(U.btn([U.icon('check'), el('span', { text: t('cchk_run') })], 'btn-primary', run));
        body.appendChild(U.card(t('cchk_title', { no: inv.invoice_number || '' }), [
          el('p', { class: 'form-hint', text: t('cchk_rule') }),
          el('div', { class: 'fin-cc-summary' }, ['match', 'over', 'under', 'no_rule', 'incomplete', 'manual', 'soc'].filter(function (k) { return s['n_' + k]; })
            .map(function (k) { return pill(RESULT_TONE[k], lab('charge_check_result', k) + ' ' + s['n_' + k]); })
            .concat(s.n_unchecked ? [pill('warning', t('cchk_unchecked', { n: s.n_unchecked }))] : [])
            .concat(s.n_stale ? [pill('warning', t('cchk_stale', { n: s.n_stale }))] : [])),
          s.needs_note ? U.alertBox('warning', t('cchk_needs_note')) : U.alertBox('success', t('cchk_all_ok'))
        ], acts));
        (d.lines || []).forEach(function (l) { body.appendChild(lineCard(l, inv, w, load)); });
      }
      return load();
    }
    function lineCard(l, inv, w, reload) {
      var cur = inv.currency || 'SAR';
      var links = (l.links || []).filter(function (k) { return k.is_active; });
      var rows = links.map(function (k) {
        var a = el('div', { class: 'ops-row-actions' });
        if (w) {
          a.appendChild(U.btn(t('edit'), 'btn-subtle', function () { linkDialog(l, k).then(function (y) { if (y) reload(); }); }));
          a.appendChild(U.btn(t('cchk_unlink'), 'btn-subtle', function () {
            reasonDialog(t('cchk_unlink'), function (note) { return U.call(api, 'setChargeLinkActive', k.id, false, note); }).then(function (y) { if (y) reload(); });
          }));
          if (k.result && ['over', 'under', 'no_rule', 'incomplete', 'manual'].indexOf(k.result) !== -1 && !k.open_claim_id) {
            a.appendChild(U.btn(t('cclaim_open'), 'btn-secondary', function () { openClaimDialog(k, cur).then(function (y) { if (y) reload(); }); }));
          }
        }
        var b = k.basis || {};
        var why = [];
        if (b.lfd) why.push(t('cchk_lfd', { d: U.fmtDate(b.effective_lfd || b.lfd) }));
        if (b.end_day) why.push(t('cchk_end', { d: U.fmtDate(b.end_day) }));
        if (k.excluded_days) why.push(t('cchk_excluded', { n: k.excluded_days }));
        (b.reasons || []).forEach(function (r) { why.push(t('cchk_reason_' + r)); });
        return el('tr', null, [
          U.td([ctr(k.container_no), el('span', { class: 'cell-sub' }, U.txLink(k))]),
          U.td([lab('container_charge_bucket', k.bucket), k.kind ? el('span', { class: 'cell-sub', text: lab('free_time_kind', k.kind) }) : null]),
          U.td(k.expected_days != null ? el('bdi', { dir: 'ltr', class: 'num', text: String(k.expected_days) }) : U.NONE, 'num'),
          U.td(money(k.expected_amount, k.currency || cur), 'num'),
          U.td(money(k.billed_amount != null ? k.billed_amount : (links.length === 1 ? l.net_amount : null), k.currency || cur), 'num'),
          U.td([k.result ? pill(RESULT_TONE[k.result], lab('charge_check_result', k.result)) : pill('warning', t('cchk_not_run')),
            why.length ? el('span', { class: 'cell-sub', text: why.join(' · ') }) : null, k.open_claim_id ? el('span', { class: 'cell-sub', text: t('cclaim_is_open') }) : null]),
          U.td(a, 'ops-col-actions')
        ]);
      });
      var acts = [];
      if (w) acts.push(U.btn([U.icon('plus'), el('span', { text: t('cchk_link') })], 'btn-secondary', function () { linkDialog(l, null).then(function (y) { if (y) reload(); }); }));
      var sug = (l.suggestions || []);
      if (w && sug.length) sug.forEach(function (sx) {
        acts.push(U.btn([el('span', { text: t('cchk_link_suggested') + ' ' }), ctr(sx.container_no)], 'btn-subtle', function () {
          U.call(api, 'linkInvoiceLineContainer', l.id, { container_id: sx.container_id, bucket: 'line_detention' }).then(function (r) { if (r.error) F.toastErr(api, r.error); else reload(); });
        }));
      });
      var title = '#' + l.line_no + ' · ' + (l.description || U.NONE);
      return U.card(title, rows.length ? U.table([t('container'), t('cbucket'), { label: t('cchk_days'), num: true }, { label: t('cchk_expected'), num: true }, { label: t('cchk_billed'), num: true }, t('cchk_result'), { label: t('actions'), cls: 'ops-col-actions' }], rows, { caption: title })
        : el('p', { class: 'ops-muted', text: t('cchk_no_links') }), acts, { sub: t('cchk_line_net', { amt: F.moneyTxt(l.net_amount, cur, api) }) + (l.container_no_hint ? ' · ' + l.container_no_hint : '') });
    }
    function linkDialog(l, k) {
      k = k || {};
      return U.formModal({
        title: t('cchk_link'), intro: t('cchk_link_intro'), submitText: t('save'),
        fields: [
          { name: 'container_no', label: t('container'), required: !k.container_id, value: k.container_no || l.container_no_hint || '', ltr: true, max: 20, placeholder: 'TSTU 1234568' },
          { name: 'bucket', label: t('cbucket'), type: 'select', required: true, value: k.bucket || 'line_detention', options: BUCKETS.map(function (b) { return [b, lab('container_charge_bucket', b)]; }) },
          { name: 'kind', label: t('ctier_kind'), type: 'select', value: k.kind || '', options: [['', t('cchk_kind_auto')]].concat(KINDS.map(function (x) { return [x, lab('free_time_kind', x)]; })) },
          { name: 'billed_days', label: t('cchk_billed_days'), value: k.billed_days != null ? String(k.billed_days) : '', ltr: true, inputmode: 'numeric', pattern: /^[0-9]{1,4}$/ },
          { name: 'billed_from', label: t('cchk_billed_from'), type: 'date', value: k.billed_from || '' },
          { name: 'billed_to', label: t('cchk_billed_to'), type: 'date', value: k.billed_to || '' },
          { name: 'billed_amount', label: t('cchk_billed_amount'), value: k.billed_amount != null ? F.amountStr(k.billed_amount) : '', ltr: true, inputmode: 'decimal', pattern: F.MONEY_RE, patternMsg: t('money_invalid'), hint: t('cchk_billed_amount_hint') },
          { name: 'note', label: t('note'), type: 'textarea', rows: 2, max: 1000, value: k.note || '', full: true }
        ],
        submit: function (v) {
          var p = { bucket: v.bucket, kind: U.nn(v.kind), billed_days: U.nn(v.billed_days) ? +F.western(v.billed_days) : null, billed_from: U.nn(v.billed_from), billed_to: U.nn(v.billed_to),
            billed_amount: U.nn(v.billed_amount) ? F.r2(F.num(v.billed_amount)) : null, note: U.nn(v.note) };
          if (v.bucket !== 'line_detention') delete p.kind;
          if (k.container_id && (!U.nn(v.container_no) || v.container_no === k.container_no)) p.container_id = k.container_id; else p.container_no = U.nn(v.container_no);
          return U.call(api, 'linkInvoiceLineContainer', l.id, p);
        }
      });
    }
    function openClaimDialog(k, cur) {
      var diff = k.expected_amount != null && k.billed_amount != null ? F.r2(F.nz(k.billed_amount) - F.nz(k.expected_amount)) : null;
      return U.formModal({
        title: t('cclaim_open'), intro: t('cclaim_open_intro'), submitText: t('cclaim_open'),
        fields: [
          { name: 'reason', label: t('reason'), type: 'select', required: true, value: k.result === 'over' ? 'overcharge' : 'other', options: REASONS.map(function (r) { return [r, lab('container_claim_reason', r)]; }) },
          { name: 'amount', label: t('f_amount') + ' (' + (k.currency || cur) + ')', value: diff > 0 ? F.amountStr(diff) : '', ltr: true, inputmode: 'decimal', pattern: F.MONEY_RE, patternMsg: t('money_invalid'), hint: t('cclaim_amount_hint') },
          { name: 'note', label: t('note'), type: 'textarea', required: true, rows: 3, max: 1000, full: true }
        ],
        submit: function (v) {
          var p = { check_id: k.id, reason: v.reason, note: U.nn(v.note) };
          if (U.nn(v.amount)) p.amount = F.r2(F.num(v.amount));
          var scope = 'cc-claim-' + k.id, key = U.idemKey(api, scope, p);
          return U.call(api, 'openContainerClaim', p, key).then(function (r) { U.idemSettle(scope, r.error); return r; });
        }
      });
    }

    if (tab === 'claims') return renderClaims();
    if (tab === 'invoice') return renderInvoice(param);
    return renderTiers();
  }

  Ops.views.container_charges = {
    allow: 'finRead', titleKey: 'fin.cc_title', icon: 'receipt', nav: false,
    render: function (root, api, param) { return render(root, api, param); }
  };
})();
