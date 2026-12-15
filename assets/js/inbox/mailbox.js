/* ==========================================================================
   مرسى | MARSA — «إيميل المعاملات» in «الوارد اليوم» (MarsaOps.inboxMailbox, mounted by assets/js/inbox/today.js)
   --------------------------------------------------------------------------
   Migration 20261222000100_tx_email_intake.sql (tx_mail_* staff RPCs through MarsaApi.txMail*, assets/js/supa.js);
   the receive-only worker is supabase/functions/tx-mail-intake (runbook docs/online/TX_MAIL_INTAKE_AR.md).

   Three parts, each only when it has something to say:
   (a) «بريد محجوز (N)» (triage roles): messages from unknown senders. Only the sender, subject, date, file count and
       types are known (no file was fetched, nothing was read, nothing can be opened). «استلام» (txMailRelease: fetched on
       the next tick), «استلام دائمًا من هذا المرسل» (admins only: always_allow adds an allow rule), «تجاهل» (txMailIgnore:
       hidden, never deleted).
   (b) «ملفات لم تُضف (N)» (triage roles): today's parts that were skipped or failed, with the reason in words.
   (c) The card «إيميل المعاملات» (owner message 2026-12-12 (3): while the mailbox is not on — not set up, or off — only a
       small «إيميل المعاملات (متوقف) — الإعدادات» button shows; it opens the same card; closing the card folds it back):
       the status (on / off, last check, last success, the last error code in plain words),
       today's counts, the big «تشغيل الاستلام» (admins) / «إيقاف الاستلام فورًا» (any triage role, a reason required),
       and for admins the settings (address, branch, policy, daily limit) and the allowed / blocked senders.
   There is NO password field: the mailbox password is a Supabase Edge secret only. The system never sends mail.
   Every sender, subject, file name and note is DATA: textContent / value only (MarsaOps.ui.el). Strings: 'inbx.mail_*'
   (assets/i18n/inbx.js). Codes are shown through i18n words (status_labels domains tx_mail_*), never as raw lists. ES5.
   ========================================================================== */
(function () {
  'use strict';

  var Ops = window.MarsaOps = window.MarsaOps || { views: {}, txSections: [] };
  var POLICIES = ['hold_unknown', 'accept_all', 'allowlist_only'];
  var EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;
  var DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

  function U() { return Ops.ui || null; }
  function T(k, vars) {
    var I = window.MarsaI18n, key = 'inbx.' + k;
    if (I && typeof I.t === 'function') { var s = I.t(key, vars); if (s != null && s !== key) return s; }
    return k;
  }
  function has(k) { return T(k) !== k; }
  function list(a) { return Array.isArray(a) ? a : []; }
  function num(v) { var n = +v; return isFinite(n) ? n : 0; }
  function digits(n) { return String(Math.round(num(n))); }
  function canTriage(api) { try { return !!(api && typeof api.can === 'function' && api.can('msgTriage')); } catch (e) { return false; } }

  /* ------------------------------------------------------------------ pure helpers (tested) */
  // a code of a status_labels domain in words: the inbx.mail_<prefix>_<code> word, else the server label, else the code
  function codeWord(api, prefix, domain, code) {
    if (code == null || code === '') return '';
    if (has('mail_' + prefix + '_' + code)) return T('mail_' + prefix + '_' + code);
    if (api && typeof api.label === 'function') {
      try { var s = api.label(domain, code); if (s && s !== code && s !== domain + '.' + code) return String(s); } catch (e) { /* fall back */ }
    }
    return String(code);
  }
  // the worker's last error / outcome code (edge response codes) in plain words
  function errorWord(code) {
    if (code == null || code === '') return '';
    return has('mail_code_' + code) ? T('mail_code_' + code) : T('mail_code_unknown', { c: String(code) });
  }
  // an MRS error of a staff RPC in words (the mail words first, then the kit)
  function errText(api, e) {
    var u = U(), c = u ? u.errCode(e) : (e && e.code) || null;
    if (c && has('mail_err_' + c)) return T('mail_err_' + c);
    return u ? u.errMsg(e, api) : String((e && e.message) || e || '');
  }
  function errDetail(e) { return e ? (e.field || (e.raw && (e.raw.details || e.raw.detail)) || null) : null; }
  // the error of «استلام» / «تجاهل» on a held message: MRS_TXMAIL_STATE means the message is no longer held (a colleague
  // already handled it) or its sender was blocked meanwhile ('denied') — never the address wording of the settings
  function heldErr(api, e) {
    var u = U(), c = u ? u.errCode(e) : (e && e.code) || null;
    if (c === 'MRS_TXMAIL_STATE') return { text: T(String(errDetail(e) || '').indexOf('denied') !== -1 ? 'mail_err_msg_denied' : 'mail_err_msg_state'), reload: true };
    return { text: errText(api, e), reload: false };
  }
  // no check reached the server lately while the box is on (a setup mistake: the function, Verify JWT, the secrets, the
  // schedule) → true; 15 minutes = five missed ticks of */3
  var NO_POLL_MS = 15 * 60 * 1000;
  function noPoll(box, nowMs) {
    if (!box || !box.enabled) return false;
    var t = box.last_poll_at ? Date.parse(box.last_poll_at) : NaN;
    var since = box.enabled_at ? Date.parse(box.enabled_at) : NaN;
    var ref = isNaN(t) ? since : t;
    if (isNaN(ref)) return false;
    return (nowMs == null ? Date.now() : nowMs) - ref > NO_POLL_MS;
  }
  // the date + time of a mail (Asia/Riyadh, DD/MM/YYYY HH:MM, digits 0-9); '' when unknown
  function when(iso) {
    var P = Ops.views && Ops.views.inbox_today && Ops.views.inbox_today._pure;
    if (P && typeof P.mailWhen === 'function') return P.mailWhen(iso);
    var d = iso ? new Date(iso) : null;
    return d && !isNaN(d) ? d.toISOString().slice(0, 16).replace('T', ' ') : '';
  }
  // a mime type in one short word (the file types of a held message)
  function typeWord(mime) {
    var m = String(mime || '').toLowerCase();
    if (m === 'application/pdf') return T('mail_type_pdf');
    if (m.indexOf('image/') === 0) return T('mail_type_image');
    if (m === 'text/csv' || m.indexOf('spreadsheet') !== -1 || m.indexOf('excel') !== -1) return T('mail_type_sheet');
    return T('mail_type_other');
  }
  function typesLine(parts) {
    var seen = [];
    list(parts).forEach(function (p) { var w = typeWord(p && p.mime); if (seen.indexOf(w) === -1) seen.push(w); });
    return seen.join(T('mail_sep'));
  }
  // the senders form: '@example.com' / 'example.com' with no '@' → a domain rule; 'a@b.c' → an address rule; else null
  function senderOf(raw) {
    var v = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!v || v.length > 254) return null;
    if (v.charAt(0) === '@') { v = v.slice(1); return DOMAIN_RE.test(v) ? { kind: 'domain', value: v } : null; }
    if (EMAIL_RE.test(v)) return { kind: 'address', value: v };
    return null;
  }
  // the settings payload: only the fields that changed (an unchanged address is never sent: it is locked while on)
  function savePayload(box, form) {
    box = box || {};
    var p = {};
    var addr = String(form.address == null ? '' : form.address).trim().toLowerCase();
    if (addr && addr !== String(box.address || '').toLowerCase()) p.address = addr;
    if (form.branch_id && form.branch_id !== box.branch_id) p.branch_id = form.branch_id;
    if (form.policy && POLICIES.indexOf(form.policy) !== -1 && form.policy !== (box.policy || 'hold_unknown')) p.policy = form.policy;
    var cap = parseInt(form.daily_cap, 10);
    if (isFinite(cap) && cap !== num(box.daily_cap || 300)) p.daily_cap = cap;
    return p;
  }
  function badCap(v) { var n = parseInt(v, 10); return !(isFinite(n) && String(n) === String(v).trim() && n >= 1 && n <= 2000); }
  function emitChange() {
    try {
      var ev = typeof CustomEvent === 'function' ? new CustomEvent('marsa:inboxchange') : { type: 'marsa:inboxchange' };
      if (typeof window.dispatchEvent === 'function') window.dispatchEvent(ev);
    } catch (e) { /* the badge refreshes with its poll */ }
  }
  function branchName(b) { var I = window.MarsaI18n, en = I && typeof I.lang === 'function' && I.lang() === 'en'; return (en && b.name_en) || b.name_ar || b.code || String(b.id).slice(0, 8); }

  /* ------------------------------------------------------------------ the section */
  function mount(host, api, opts) {
    var u = U();
    if (!u || !host) return null;
    opts = opts || {};
    var el = u.el, sc = u.scope(host);
    var orgId = api && api.orgId;
    var triage = canTriage(api);
    var root = el('section', { class: 'inbx-mail', 'aria-label': T('mail_badge') });
    var heldBox = el('div', { class: 'inbx-mail-held' });
    var probBox = el('div', { class: 'inbx-mail-problems' });
    var cardBox = el('div', { class: 'inbx-mail-cardhost' });
    root.appendChild(heldBox); root.appendChild(probBox); root.appendChild(cardBox);
    u.clear(host);
    host.appendChild(root);
    // showOff: the card of a mailbox that is not on was opened by its small button (owner message 2026-12-12 (3))
    var state = { box: null, today: {}, senders: [], can_admin: false, held: [], problems: [], open: false, showOff: false };

    function mono(v) { return el('bdi', { class: 'inbx-mono', dir: 'ltr', text: String(v) }); }
    function changed() { emitChange(); if (typeof opts.onChange === 'function') opts.onChange(); }
    // today.js shows its «من الإيميل» chip only while the mailbox is on (owner 2026-12-15)
    function tellBox() { if (typeof opts.onBox === 'function') opts.onBox(state.box); }

    function load() {
      return u.call(api, 'txMailBoxGet', { orgId: orgId }).then(function (r) {
        if (!sc.alive()) return null;
        // the migration not applied yet / no wrapper / no role: the section stays empty (nothing pretended)
        if (r.error || !r.data) { u.clear(heldBox); u.clear(probBox); u.clear(cardBox); root.hidden = true; return null; }
        var d = r.data;
        state.box = d.box || null; state.today = d.today || {}; state.senders = list(d.senders); state.can_admin = !!d.can_admin;
        root.hidden = !state.box && !state.can_admin;
        drawCard();
        tellBox();
        if (!triage) { u.clear(heldBox); u.clear(probBox); return d; }
        return Promise.all([
          u.call(api, 'txMailList', { orgId: orgId, state: 'held', limit: 50 }),
          u.call(api, 'txMailList', { orgId: orgId, state: 'problems', limit: 100 })
        ]).then(function (x) {
          if (!sc.alive()) return null;
          state.held = x[0].error ? [] : list(x[0].data);
          state.problems = x[1].error ? [] : list(x[1].data);
          drawHeld(); drawProblems();
          return d;
        });
      });
    }

    /* ---------------- (a) held mail */
    function drawHeld() {
      u.clear(heldBox);
      var rows = state.held.filter(function (m) { return m && m.state === 'held'; });
      if (!rows.length) return;
      // the total (the card and the menu badge count every held message; the list shows the latest 50)
      var total = state.today && state.today.held != null && isFinite(+state.today.held) ? Math.max(+state.today.held, rows.length) : rows.length;
      heldBox.appendChild(el('h3', { class: 'inbx-mail-h', text: T('mail_held_title', { n: digits(total) }) }));
      heldBox.appendChild(el('p', { class: 'text-sm text-muted inbx-mail-hint', text: T('mail_held_hint') }));
      if (total > rows.length) heldBox.appendChild(el('p', { class: 'text-xs text-muted inbx-mail-held-shown', text: T('mail_held_shown', { n: digits(rows.length) }) }));
      if (state.box && !state.box.enabled) heldBox.appendChild(el('p', { class: 'text-sm inbx-mail-held-off', text: T('mail_held_off_hint') }));
      heldBox.appendChild(el('ul', { class: 'inbx-mail-list' }, rows.map(heldRow)));
    }
    function heldRow(m) {
      var parts = list(m.parts);
      var acts = el('div', { class: 'inbx-mail-acts' });
      var li = el('li', { class: 'inbx-mail-msg', 'data-msg': m.id }, [
        el('div', { class: 'inbx-mail-meta' }, [
          el('bdi', { class: 'inbx-mail-from', dir: 'ltr', text: m.from || '' }),
          el('bdi', { class: 'inbx-mail-subject', dir: 'auto', text: m.subject ? m.subject : T('mail_no_subject') }),
          m.received_at ? mono(when(m.received_at)) : null,
          el('span', { class: 'text-xs text-muted inbx-mail-files', text: T('mail_files_n', { n: digits(parts.length) }) + (parts.length ? ' — ' + typesLine(parts) : '') }),
          m.dmarc !== 'pass' ? el('span', { class: 'text-xs inbx-mail-unverified', text: T('mail_unverified') }) : null
        ]),
        acts
      ]);
      function busy(on) { acts.querySelectorAll('button').forEach(function (b) { b.disabled = on; }); }
      function release(always) {
        busy(true);
        u.call(api, 'txMailRelease', { orgId: orgId, messageId: m.id, alwaysAllow: !!always }).then(function (r) {
          if (!sc.alive()) return;
          if (r.error) {
            var he = heldErr(api, r.error);
            busy(false); u.toast(api, he.text, he.reload ? 'warning' : 'danger');
            if (he.reload) { changed(); load(); }
            return;
          }
          // the intake is off: the files come only after it is turned back on (run_open answers 'off' meanwhile)
          u.toast(api, T(state.box && !state.box.enabled ? 'mail_released_off' : 'mail_released'), 'success');
          changed(); load();
        });
      }
      acts.appendChild(u.btn(T('mail_release'), 'btn-primary inbx-mail-release', function () { release(false); }));
      if (state.can_admin) acts.appendChild(u.btn(T('mail_release_always'), 'btn-secondary inbx-mail-release-always', function () { release(true); }));
      acts.appendChild(u.btn(T('mail_ignore'), 'btn-ghost inbx-mail-ignore', function () {
        u.confirm(api, { title: T('mail_ignore'), text: T('mail_ignore_confirm') }).then(function (yes) {
          if (!yes || !sc.alive()) return;
          busy(true);
          u.call(api, 'txMailIgnore', { orgId: orgId, messageId: m.id }).then(function (r) {
            if (!sc.alive()) return;
            if (r.error) {
              var he = heldErr(api, r.error);
              busy(false); u.toast(api, he.text, he.reload ? 'warning' : 'danger');
              if (he.reload) { changed(); load(); }
              return;
            }
            u.toast(api, T('mail_ignored'), 'success');
            changed(); load();
          });
        });
      }));
      return li;
    }

    /* ---------------- (b) files not added today */
    function drawProblems() {
      u.clear(probBox);
      var rows = [];
      state.problems.forEach(function (m) {
        list(m && m.parts).forEach(function (p) {
          if (p && (p.state === 'skipped' || p.state === 'failed')) rows.push({ m: m, p: p });
        });
      });
      if (!rows.length) return;
      var det = el('details', { class: 'inbx-mail-prob' });
      det.appendChild(el('summary', { class: 'inbx-mail-h', text: T('mail_problems_title', { n: digits(rows.length) }) }));
      det.appendChild(el('p', { class: 'text-sm text-muted inbx-mail-hint', text: T('mail_problems_hint') }));
      det.appendChild(el('ul', { class: 'inbx-mail-list' }, rows.map(function (x) {
        var why = x.p.state === 'failed' ? T('mail_reason_failed') : codeWord(api, 'skip', 'tx_mail_skip', x.p.skip_reason);
        return el('li', { class: 'inbx-mail-part', 'data-state': x.p.state }, [
          el('bdi', { class: 'inbx-mail-pname', dir: 'auto', text: x.p.name || '' }),
          el('span', { class: 'text-sm inbx-mail-why', text: why }),
          el('bdi', { class: 'text-xs text-muted inbx-mail-from', dir: 'ltr', text: x.m.from || '' })
        ]);
      })));
      probBox.appendChild(det);
    }

    /* ---------------- (c) the card */
    function drawCard() {
      u.clear(cardBox);
      var box = state.box;
      if (!box && !state.can_admin) return;
      var on = !!(box && box.enabled);
      // once on, the small-button state is over: a later stop folds the card back to the button
      if (on) state.showOff = false;
      // owner message 2026-12-12 (3): the feature is postponed → no big card above the work, one small button instead
      if (!on && !state.showOff) {
        cardBox.appendChild(el('div', { class: 'inbx-mail-offline' }, [
          u.btn(T(!box ? 'mail_unset_link' : (state.can_admin ? 'mail_off_link' : 'mail_off_link_view')), 'btn-ghost inbx-mail-open', function () {
            state.showOff = true; state.open = true; drawCard();
            var s0 = cardBox.querySelector('summary'); if (s0 && typeof s0.focus === 'function') s0.focus();
          })
        ]));
        return;
      }
      var det = el('details', { class: 'inbx-mail-card' + (on ? ' is-on' : ' is-off') });
      if (state.open || (!box && state.can_admin)) det.open = true;
      det.addEventListener('toggle', function () {
        state.open = !!det.open;
        // closing the card of a mailbox that is not on folds it back to the small button
        if (!det.open && !(state.box && state.box.enabled)) {
          state.showOff = false; drawCard();
          var b0 = cardBox.querySelector('button.inbx-mail-open'); if (b0 && typeof b0.focus === 'function') b0.focus();
        }
      });
      det.appendChild(el('summary', { class: 'inbx-mail-sum' }, [
        el('span', { class: 'inbx-mail-title', text: T('mail_card_title') }), ' ',
        u.pill(on ? 'success' : 'neutral', box ? (on ? T('mail_on') : T('mail_off')) : T('mail_not_set'))
      ]));
      var body = el('div', { class: 'inbx-mail-body' });
      det.appendChild(body);
      body.appendChild(el('p', { class: 'text-sm text-muted', text: T('mail_card_sub') }));
      if (box) body.appendChild(statusNode(box));
      body.appendChild(switchNode(box));
      body.appendChild(el('p', { class: 'text-xs inbx-mail-note', text: T('mail_note') }));
      if (state.can_admin) { body.appendChild(settingsNode(box)); body.appendChild(sendersNode()); }
      cardBox.appendChild(det);
    }
    function statusNode(box) {
      var s = el('div', { class: 'inbx-mail-status' });
      var lines = [];
      if (box.address) lines.push(el('div', { class: 'inbx-mail-addr' }, [el('bdi', { dir: 'ltr', text: box.address }),
        box.branch_name ? el('span', { class: 'text-sm text-muted', dir: 'auto', text: ' — ' + box.branch_name }) : null]));
      var stale = noPoll(box);
      if (box.enabled && !box.connected && !stale) lines.push(el('div', { class: 'text-sm inbx-mail-wait', text: T('mail_waiting_first') }));
      if (stale) lines.push(el('div', { class: 'text-sm inbx-mail-err inbx-mail-nopoll', role: 'alert', text: T('mail_no_poll', { org: box.org_slug || '—' }) }));
      lines.push(el('div', { class: 'text-sm inbx-mail-poll' }, [T('mail_last_poll') + ' ', box.last_poll_at ? mono(when(box.last_poll_at)) : T('mail_never')]));
      lines.push(el('div', { class: 'text-sm inbx-mail-ok' }, [T('mail_last_ok') + ' ', box.last_ok_at ? mono(when(box.last_ok_at)) : T('mail_never')]));
      if (box.last_error) lines.push(el('div', { class: 'text-sm inbx-mail-err', 'data-code': box.last_error, text: T('mail_last_error', { e: errorWord(box.last_error) }) }));
      var t = state.today || {};
      lines.push(el('div', { class: 'text-sm inbx-mail-today', text: T('mail_today', { received: digits(t.received), stored: digits(t.stored), held: digits(t.held),
        skipped: digits(t.skipped), failed: digits(t.failed) }) }));
      lines.forEach(function (n) { s.appendChild(n); });
      return s;
    }
    // «تشغيل الاستلام» (admins) / «إيقاف الاستلام فورًا» (any triage role, with a reason)
    function switchNode(box) {
      var wrap = el('div', { class: 'inbx-mail-switch' });
      var on = !!(box && box.enabled);
      if (on) {
        if (!triage && !state.can_admin) return wrap;
        var panel = el('div', { class: 'inbx-mail-stop-panel', hidden: true });
        wrap.appendChild(u.btn(T('mail_stop'), 'btn-danger btn-lg inbx-mail-stop', function () { stopPanel(panel); }));
        wrap.appendChild(panel);
        return wrap;
      }
      if (!state.can_admin) return wrap;
      var ready = !!(box && box.address && box.branch_id);
      var go = u.btn(T('mail_start'), 'btn-primary btn-lg inbx-mail-start', function () {
        go.disabled = true;
        u.call(api, 'txMailSetEnabled', { orgId: orgId, on: true }).then(function (r) {
          if (!sc.alive()) return;
          if (r.error) { go.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
          u.toast(api, T('mail_started'), 'success');
          afterBox(r.data);
        });
      });
      go.disabled = !ready;
      wrap.appendChild(go);
      if (!ready) wrap.appendChild(el('p', { class: 'text-xs text-muted inbx-mail-start-need', text: T('mail_start_need') }));
      return wrap;
    }
    function stopPanel(panel) {
      u.clear(panel); panel.hidden = false;
      var ta = el('textarea', { class: 'form-control is-sm inbx-mail-stop-reason', name: 'reason', rows: '2', maxlength: '300', 'aria-label': T('mail_stop_reason'), placeholder: T('mail_stop_reason') });
      var err = el('p', { class: 'text-xs inbx-mail-stop-err', hidden: true, text: T('mail_stop_reason_req') });
      var go = u.btn(T('mail_stop_do'), 'btn-sm btn-danger inbx-mail-stop-do', function () {
        var why = String(ta.value || '').trim();
        if (!why) { err.hidden = false; return; }
        go.disabled = true;
        u.call(api, 'txMailSetEnabled', { orgId: orgId, on: false, reason: why.slice(0, 300) }).then(function (r) {
          if (!sc.alive()) return;
          if (r.error) { go.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
          u.toast(api, T('mail_stopped'), 'success');
          afterBox(r.data);
        });
      });
      panel.appendChild(ta); panel.appendChild(err);
      panel.appendChild(el('div', { class: 'inbx-mail-row' }, [go, u.btn(T('mail_cancel'), 'btn-sm btn-ghost inbx-mail-stop-cancel', function () { u.clear(panel); panel.hidden = true; })]));
    }
    // a box_get shape back from save / set_enabled: redraw from it (else read again)
    function afterBox(d) {
      changed();
      if (d && typeof d === 'object' && 'box' in d) {
        state.box = d.box || null; state.today = d.today || state.today; state.senders = list(d.senders || state.senders);
        if (d.can_admin != null) state.can_admin = !!d.can_admin;
        state.open = true; drawCard(); tellBox(); return;
      }
      load();
    }
    function settingsNode(box) {
      box = box || {};
      var on = !!box.enabled;
      var f = el('div', { class: 'inbx-mail-settings' });
      f.appendChild(el('h4', { class: 'inbx-mail-h4', text: T('mail_settings') }));
      var addr = el('input', { type: 'email', class: 'form-control is-sm inbx-mail-address', name: 'address', dir: 'ltr', autocomplete: 'off', maxlength: '254',
        'aria-label': T('mail_address'), placeholder: 'tx@example.com', value: box.address || '' });
      addr.disabled = on;
      f.appendChild(el('label', { class: 'inbx-mail-field' }, [el('span', { class: 'text-sm', text: T('mail_address') }), addr,
        el('span', { class: 'text-xs text-muted', text: on ? T('mail_address_locked') : T('mail_address_hint') })]));
      var brs = list(api && api.branches).filter(function (b) { return b && b.id && b.is_active !== false; });
      var br = el('select', { class: 'form-control is-sm inbx-mail-branch', name: 'branch_id', 'aria-label': T('mail_branch') },
        [el('option', { value: '', text: T('mail_branch_pick') })].concat(brs.map(function (b) { return el('option', { value: b.id, text: branchName(b) }); })));
      br.value = box.branch_id || '';
      f.appendChild(el('label', { class: 'inbx-mail-field' }, [el('span', { class: 'text-sm', text: T('mail_branch') }), br]));
      var pol = box.policy || 'hold_unknown';
      var chosen = pol;
      var fs = el('fieldset', { class: 'inbx-mail-policy' }, [el('legend', { class: 'text-sm', text: T('mail_policy') })]);
      POLICIES.forEach(function (p) {
        var r = el('input', { type: 'radio', name: 'tx_mail_policy', value: p, class: 'inbx-mail-pol' });
        r.checked = p === pol;
        var pick = function () { if (r.checked) chosen = p; };
        r.addEventListener('change', pick); r.addEventListener('click', pick);
        fs.appendChild(el('label', { class: 'inbx-mail-pol-row' }, [r, el('span', null, [el('strong', { text: T('mail_policy_' + p) }), ' — ',
          el('span', { class: 'text-sm text-muted', text: T('mail_policy_' + p + '_hint') })])]));
      });
      f.appendChild(fs);
      var cap = el('input', { type: 'number', class: 'form-control is-sm inbx-mail-cap', name: 'daily_cap', min: '1', max: '2000', step: '1', dir: 'ltr',
        'aria-label': T('mail_cap'), value: String(box.daily_cap || 300) });
      f.appendChild(el('label', { class: 'inbx-mail-field' }, [el('span', { class: 'text-sm', text: T('mail_cap') }), cap]));
      var save = u.btn(T('mail_save'), 'btn-primary inbx-mail-save', function () {
        if (badCap(cap.value)) { u.toast(api, T('mail_cap_bad'), 'warning'); return; }
        var p = savePayload(box, { address: on ? '' : addr.value, branch_id: br.value, policy: chosen, daily_cap: cap.value });
        if (p.address && !EMAIL_RE.test(p.address)) { u.toast(api, T('mail_address_bad'), 'warning'); return; }
        if (!Object.keys(p).length) { u.toast(api, T('mail_no_change'), 'info'); return; }
        save.disabled = true;
        u.call(api, 'txMailBoxSave', { orgId: orgId, payload: p }).then(function (r) {
          if (!sc.alive()) return;
          save.disabled = false;
          if (r.error) { u.toast(api, errText(api, r.error), 'danger'); return; }
          u.toast(api, T('mail_saved'), 'success');
          afterBox(r.data);
        });
      });
      f.appendChild(el('div', { class: 'inbx-mail-row' }, [save]));
      return f;
    }
    function sendersNode() {
      var s = el('div', { class: 'inbx-mail-senders' });
      s.appendChild(el('h4', { class: 'inbx-mail-h4', text: T('mail_senders') }));
      s.appendChild(el('p', { class: 'text-xs text-muted', text: T('mail_senders_hint') }));
      if (!state.senders.length) s.appendChild(el('p', { class: 'text-sm text-muted inbx-mail-senders-none', text: T('mail_senders_none') }));
      else s.appendChild(el('ul', { class: 'inbx-mail-list' }, state.senders.map(function (x) {
        var shown = x.kind === 'domain' ? '@' + String(x.value || '').replace(/^@/, '') : String(x.value || '');
        var hideB = u.btn(T('mail_sender_hide'), 'btn-sm btn-ghost inbx-mail-sender-hide', function () {
          hideB.disabled = true;
          u.call(api, 'txMailSenderHide', { orgId: orgId, id: x.id }).then(function (r) {
            if (!sc.alive()) return;
            if (r.error) { hideB.disabled = false; u.toast(api, errText(api, r.error), 'danger'); return; }
            u.toast(api, T('mail_sender_hidden'), 'success');
            load();
          });
        });
        return el('li', { class: 'inbx-mail-sender is-' + (x.rule === 'deny' ? 'deny' : 'allow'), 'data-sender': x.id }, [
          u.pill(x.rule === 'deny' ? 'danger' : 'success', codeWord(api, 'rule', 'tx_mail_rule', x.rule)),
          el('bdi', { class: 'inbx-mail-sender-v', dir: 'ltr', text: shown }),
          x.note ? el('span', { class: 'text-xs text-muted', dir: 'auto', text: x.note }) : null, hideB]);
      })));
      var val = el('input', { type: 'text', class: 'form-control is-sm inbx-mail-sender-value', name: 'sender', dir: 'ltr', maxlength: '254', autocomplete: 'off',
        'aria-label': T('mail_sender_value'), placeholder: T('mail_sender_value') });
      var rule = u.select('rule', T('mail_rule'), [['allow', codeWord(api, 'rule', 'tx_mail_rule', 'allow')], ['deny', codeWord(api, 'rule', 'tx_mail_rule', 'deny')]], 'allow');
      rule.classList.add('inbx-mail-sender-rule');
      var note = el('input', { type: 'text', class: 'form-control is-sm inbx-mail-sender-note', name: 'note', maxlength: '200', 'aria-label': T('mail_sender_note'), placeholder: T('mail_sender_note') });
      var add = u.btn(T('mail_sender_add'), 'btn-sm btn-secondary inbx-mail-sender-add', function () {
        var who = senderOf(val.value);
        if (!who) { u.toast(api, T('mail_sender_bad'), 'warning'); return; }
        var p = { kind: who.kind, value: who.value, rule: rule.value === 'deny' ? 'deny' : 'allow' };
        var n = String(note.value || '').trim();
        if (n) p.note = n.slice(0, 200);
        add.disabled = true;
        u.call(api, 'txMailSenderSave', { orgId: orgId, payload: p }).then(function (r) {
          if (!sc.alive()) return;
          add.disabled = false;
          if (r.error) { u.toast(api, errText(api, r.error), 'danger'); return; }
          u.toast(api, T('mail_sender_added'), 'success');
          load();
        });
      });
      s.appendChild(el('div', { class: 'inbx-mail-row inbx-mail-sender-form' }, [val, rule, note, add]));
      return s;
    }

    var first = load();
    return { root: root, reload: load, ready: first };
  }

  Ops.inboxMailbox = {
    mount: mount,
    _pure: { codeWord: codeWord, errorWord: errorWord, typeWord: typeWord, typesLine: typesLine, senderOf: senderOf, savePayload: savePayload, badCap: badCap,
      noPoll: noPoll, heldErr: heldErr, POLICIES: POLICIES }
  };
})();
