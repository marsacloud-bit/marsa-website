/* ==========================================================================
   مرسى | MARSA — one-box client picker (window.MarsaClientCombo)
   Owner request 2026-12-13: wherever staff pick a client, ONE typing box that shows the matching
   clients under it while typing (from the first letter), instead of a search box + a separate list.
   * ES5, no innerHTML: every node is built with createElement / textContent; names in <bdi dir="auto">,
     codes in <bdi dir="ltr">.
   * ARIA combobox pattern: input[role=combobox][aria-expanded][aria-controls][aria-activedescendant]
     + ul[role=listbox] > li[role=option][aria-selected]; keyboard (↑ ↓ Home End Enter Escape Tab) and
     touch / mouse (the list keeps the focus on the input with mousedown.preventDefault).
   * The caller supplies search(term, limit) → Promise of rows (or of {data, error}), so each page keeps
     its own org scoping (S.orgId / activeOrg() / orgP() / api.orgId). One debounced call per pause in
     typing (200 ms), a sequence counter drops stale answers, the last answer is reused for the same term.
   * The chosen id is kept in a hidden input (opts.inputName) that fires a bubbling 'change' when it
     changes, so forms (fval / FormData / form.elements) and existing change handlers keep working; an
     outside change of that hidden input (value + 'change') re-syncs the visible text.
   * Typing never changes the chosen client by itself: the choice changes only when a row is picked or
     the box is emptied; leaving the box restores the chosen name. With opts.textName the typed text is
     also kept in a second hidden input (free-text "name contains" filters) and typing clears the choice.
   create(opts) → { node, input, hidden, textInput, getValue, value, getRow, setValue(id, label, row),
                    clear, disable(bool), focus, open, close, refresh, repaint, remember(rows), destroy }
   ========================================================================== */
(function (root) {
  'use strict';
  // the page document (a test window shim may carry it only as a global)
  var doc = root.document || (typeof document !== 'undefined' ? document : null);
  var counter = 0;

  function dict() { return root.MarsaAppDict || null; }
  function t(k, vars) {
    var I = root.MarsaI18n, s = null;
    if (I && typeof I.t === 'function') { s = I.t('app.' + k, vars); if (s === 'app.' + k) s = null; }
    if (s == null) {
      var d = dict(), lang = (I && typeof I.lang === 'function' && I.lang() === 'en') ? 'en' : 'ar';
      s = d && d[lang] && d[lang][k] != null ? String(d[lang][k]) : (d && d.ar && d.ar[k] != null ? String(d.ar[k]) : k);
      if (vars) Object.keys(vars).forEach(function (v) { s = s.split('{' + v + '}').join(String(vars[v])); });
    }
    return s;
  }
  function mk(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function str(v) { return v == null ? '' : String(v); }
  function fire(n, type) {
    try {
      if (typeof n.dispatchEvent === 'function') {
        var E = root.Event, ev;
        if (typeof E === 'function') ev = new E(type, { bubbles: true });
        else { ev = doc.createEvent('Event'); ev.initEvent(type, true, false); }
        n.dispatchEvent(ev);
        return;
      }
    } catch (e) { /* fall through to the test DOM */ }
    if (typeof n.dispatch === 'function') n.dispatch(type);
  }
  function rowsOf(r) {
    if (Array.isArray(r)) return r;
    if (r && Array.isArray(r.data)) return r.data;
    if (r && r.data && Array.isArray(r.data.rows)) return r.data.rows;
    return null;
  }
  function defLabel(r) { return str(r && (r.name_ar || r.name_en || r.name || r.id)); }
  function defSub(r) {
    if (!r) return '';
    var out = [];
    if (r.name_ar && r.name_en) out.push(r.name_en);
    if (r.daftra_client_code) out.push(r.daftra_client_code);
    if (r.cr_number) out.push(t('cc_cr', { v: r.cr_number }));
    if (r.vat_number) out.push(t('cc_vat', { v: r.vat_number }));
    return out;    // each part in its own <bdi> (a Latin code never reorders the Arabic parts)
  }
  // the label with the typed part in <mark> (text nodes only)
  function highlight(parent, text, term) {
    var s = str(text), q = str(term).trim();
    var i = q ? s.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i < 0) { parent.appendChild(doc.createTextNode(s)); return; }
    if (i > 0) parent.appendChild(doc.createTextNode(s.slice(0, i)));
    parent.appendChild(mk('mark', 'mcc-hit', s.slice(i, i + q.length)));
    if (i + q.length < s.length) parent.appendChild(doc.createTextNode(s.slice(i + q.length)));
  }

  function create(opts) {
    var o = opts || {};
    var n = ++counter;
    var baseId = o.id || ('mcc-' + n);
    var listId = baseId + '-list';
    var limit = o.limit > 0 ? o.limit : 20;
    var minChars = o.minChars > 0 ? o.minChars : 0;
    var wait = o.debounce >= 0 && o.debounce != null ? o.debounce : 200;
    var labelOf = typeof o.label === 'function' ? o.label : defLabel;
    var subOf = typeof o.sublabel === 'function' ? o.sublabel : defSub;
    var seen = {};                // id → row (every row shown or given)
    var cur = { id: '', label: '', row: null };
    var items = [];               // rows in the open list ({__empty:true} = the allowEmpty choice)
    var active = -1, isOpen = false, seq = 0, timer = null, blurTimer = null;
    var last = { term: null, rows: null };
    var dead = false, quiet = false;
    var shownTerm = null, pendingTerm = null;   // the term of the rendered list / of the request in flight
    // the term the box stands for: the chosen name shown as is means "no filter"
    function boxTerm() { return cur.id && input.value === cur.label ? '' : str(input.value).trim(); }

    var node = mk('div', 'mcc' + (o.className ? ' ' + o.className : ''));
    var box = mk('div', 'mcc-box');
    var input = mk('input', 'form-control mcc-input' + (o.inputClass ? ' ' + o.inputClass : ''));
    input.setAttribute('id', baseId);
    input.setAttribute('type', 'text');
    try { input.type = 'text'; } catch (e) { /* old engines */ }
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', listId);
    input.setAttribute('aria-haspopup', 'listbox');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('maxlength', String(o.maxLength > 0 ? o.maxLength : 80));
    input.setAttribute('data-mcc', 'input');
    var ph = o.placeholder != null ? o.placeholder : (o.allowEmpty ? o.allowEmpty : t('cc_placeholder'));
    if (ph) input.setAttribute('placeholder', ph);
    if (o.ariaLabel) input.setAttribute('aria-label', o.ariaLabel);
    if (o.required) input.setAttribute('aria-required', 'true');
    if (o.inputAttrs) Object.keys(o.inputAttrs).forEach(function (k) { input.setAttribute(k, o.inputAttrs[k]); });

    var clearBtn = mk('button', 'mcc-clear', '×');
    clearBtn.setAttribute('type', 'button');
    try { clearBtn.type = 'button'; } catch (e) { /* noop */ }
    clearBtn.setAttribute('aria-label', t('cc_clear'));
    clearBtn.setAttribute('title', t('cc_clear'));
    clearBtn.setAttribute('tabindex', '-1');
    clearBtn.setAttribute('data-mcc', 'clear');

    var hidden = mk('input');
    hidden.setAttribute('type', 'hidden');
    try { hidden.type = 'hidden'; } catch (e) { /* noop */ }
    hidden.setAttribute('data-mcc', 'value');
    var hname = o.inputName || o.name;
    if (hname) hidden.setAttribute('name', hname);
    if (o.hiddenId) hidden.setAttribute('id', o.hiddenId);
    if (o.dataName) hidden.setAttribute('data-name', o.dataName);
    hidden.value = '';

    var textInput = null;
    if (o.textName) {
      textInput = mk('input');
      textInput.setAttribute('type', 'hidden');
      try { textInput.type = 'hidden'; } catch (e) { /* noop */ }
      textInput.setAttribute('name', o.textName);
      textInput.setAttribute('data-mcc', 'text');
      textInput.value = '';
    }

    var list = mk('ul', 'mcc-list');
    list.setAttribute('id', listId);
    list.setAttribute('role', 'listbox');
    if (o.ariaLabel) list.setAttribute('aria-label', o.ariaLabel);
    list.hidden = true;
    var status = mk('div', 'mcc-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('data-mcc', 'status');
    status.hidden = true;
    // always-present, visually hidden live region (outside the panel, which is hidden while closed): result counts
    var live = mk('div', 'mcc-live sr-only');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.setAttribute('data-mcc', 'live');

    box.appendChild(input); box.appendChild(clearBtn);
    node.appendChild(box); node.appendChild(hidden);
    if (textInput) node.appendChild(textInput);
    node.appendChild(live);
    var panel = mk('div', 'mcc-panel');
    panel.hidden = true;
    panel.appendChild(list); panel.appendChild(status);
    node.appendChild(panel);

    // an empty box inherits the page direction (RTL placeholder / caret); typed text resolves its own direction
    function syncDir() { if (input.value) input.setAttribute('dir', 'auto'); else input.removeAttribute('dir'); }
    function announce(text) { live.textContent = ''; if (text) setTimeout(function () { if (!dead) live.textContent = text; }, 60); }
    function remember(rows) { (rows || []).forEach(function (r) { if (r && r.id) seen[r.id] = r; }); }
    function syncClear() { clearBtn.hidden = o.clearable === false || input.disabled || (!input.value && !cur.id); }
    function setExpanded(on) {
      isOpen = !!on;
      input.setAttribute('aria-expanded', on ? 'true' : 'false');
      list.hidden = !on || !items.length;
      panel.hidden = !on;
      node.classList.toggle('is-open', !!on);
      if (on) addGlobal(); else removeGlobal();
    }
    function setActive(i) {
      var kids = list.querySelectorAll('[role="option"]');
      active = items.length ? Math.max(-1, Math.min(i, items.length - 1)) : -1;
      for (var k = 0; k < kids.length; k++) kids[k].setAttribute('aria-selected', k === active ? 'true' : 'false');
      if (active >= 0 && kids[active]) {
        input.setAttribute('aria-activedescendant', kids[active].id);
        if (typeof kids[active].scrollIntoView === 'function') { try { kids[active].scrollIntoView({ block: 'nearest' }); } catch (e) { /* noop */ } }
      } else input.removeAttribute('aria-activedescendant');
    }
    function showStatus(text) { status.textContent = text || ''; status.hidden = !text; }
    function render(rows, term) {
      shownTerm = str(term).trim(); pendingTerm = null;
      items = [];
      list.textContent = '';
      if (o.allowEmpty && !str(term).trim()) items.push({ __empty: true });
      var ids = {}, cap;
      var pinned = typeof o.pinned === 'function' ? (o.pinned(term) || []) : (o.pinned || []);
      if (str(term).trim()) pinned = pinned.filter(function (r) { return str(labelOf(r)).toLowerCase().indexOf(str(term).trim().toLowerCase()) >= 0; });
      cap = limit + items.length + pinned.length;
      pinned.concat(rows || []).forEach(function (r) {
        if (!r || !r.id || ids[r.id] || items.length >= cap) return;
        ids[r.id] = 1; items.push(r);
      });
      remember(items.filter(function (r) { return !r.__empty; }));
      items.forEach(function (r, i) {
        var li = mk('li', 'mcc-opt' + (r.__empty ? ' mcc-opt-empty' : ''));
        li.setAttribute('id', baseId + '-opt-' + i);
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        li.setAttribute('data-id', r.__empty ? '' : r.id);
        var main = mk('span', 'mcc-opt-main');
        if (r.__empty) main.textContent = o.allowEmpty;
        else { var b = mk('bdi'); b.setAttribute('dir', 'auto'); highlight(b, labelOf(r), term); main.appendChild(b); }
        li.appendChild(main);
        var sub = r.__empty ? (o.allowEmptyHint || '') : subOf(r);
        var parts = (Array.isArray(sub) ? sub : [sub]).filter(function (x) { return x != null && x !== ''; });
        if (parts.length) {
          var sb = mk('span', 'mcc-opt-sub');
          parts.forEach(function (p, k) {
            if (k) sb.appendChild(doc.createTextNode(' · '));
            var bi = mk('bdi', null, p);
            bi.setAttribute('dir', 'auto');
            sb.appendChild(bi);
          });
          li.appendChild(sb);
        }
        if (!r.__empty && r.id === cur.id) li.classList.add('is-current');
        li.addEventListener('mousedown', function (e) { if (e && e.preventDefault) e.preventDefault(); });
        li.addEventListener('click', function () { choose(i); });
        list.appendChild(li);
      });
      var real = items.filter(function (r) { return !r.__empty; }).length;
      showStatus(real ? '' : t('cc_empty'));
      announce(real ? t('cc_count', { n: real }) : t('cc_empty'));
      setExpanded(true);
      setActive(-1);
    }
    function search(term) {
      var q = str(term).trim();
      if (q.length < minChars) { seq++; items = []; list.textContent = ''; showStatus(t('cc_min', { n: minChars })); setExpanded(true); return; }
      if (last.term === q && last.rows) { seq++; render(last.rows, q); return; }
      var mine = ++seq;
      shownTerm = null; pendingTerm = q;
      showStatus(t('cc_loading'));
      announce(t('cc_loading'));
      setExpanded(true);
      var p, raw;
      try { raw = o.search ? o.search(q, limit) : []; } catch (e) { raw = null; }
      if (raw && typeof raw.then === 'function') p = raw;
      else p = { then: function (f) { f(raw); } };
      p.then(function (r) {
        if (dead || mine !== seq) return;            // a newer search or the box is gone
        var rows = rowsOf(r);
        if (rows == null) { pendingTerm = null; items = []; list.textContent = ''; showStatus(t('cc_failed')); announce(t('cc_failed')); setExpanded(true); return; }
        last = { term: q, rows: rows };
        if (!isOpen) return;
        render(rows, q);
      }, function () {
        if (dead || mine !== seq) return;
        pendingTerm = null; items = []; list.textContent = ''; showStatus(t('cc_failed')); announce(t('cc_failed'));
      });
    }
    function schedule() {
      if (timer) clearTimeout(timer);
      var term = input.value;
      timer = setTimeout(function () {
        timer = null;
        // a value set by a script (form reset) while the box is not focused opens nothing
        if (doc && doc.activeElement && doc.activeElement !== input && doc.activeElement !== doc.body) return;
        search(term);
      }, wait);
    }
    function close(restore) {
      if (timer) { clearTimeout(timer); timer = null; }
      seq++; shownTerm = null; pendingTerm = null;
      items = []; active = -1; list.textContent = ''; showStatus('');
      input.removeAttribute('aria-activedescendant');
      setExpanded(false);
      if (restore !== false && !textInput && input.value !== cur.label) input.value = cur.label;
      syncDir();
      syncClear();
    }
    function commit(id, label, row, silent) {
      var changed = str(id) !== cur.id;
      cur = { id: str(id), label: str(label), row: row || (id ? seen[id] || null : null) };
      if (row) remember([row]);
      input.value = cur.label;
      if (textInput) textInput.value = '';
      hidden.value = cur.id;
      syncDir();
      syncClear();
      if (changed && !silent) {
        fire(hidden, 'change');
        if (typeof o.onChange === 'function') o.onChange(cur.id ? cur.row || { id: cur.id, name_ar: cur.label } : null);
      }
    }
    function choose(i) {
      var r = items[i];
      if (!r || input.disabled) return;
      close(false);
      if (r.__empty) commit('', '', null);
      else commit(r.id, labelOf(r), r);
      syncClear();
    }
    function clear(silent) {
      close(false);
      input.value = '';
      if (textInput) textInput.value = '';
      commit('', '', null, silent);
    }

    // global listeners while the list is open: an outside press closes it; Escape is caught on window in the
    // capture phase so a modal's own Escape handler (formModal / <dialog> cancel) does not close the modal
    var onDocDown = function (e) { if (!node.contains(e.target)) close(); };
    var onWinKey = function (e) {
      if (!isOpen || e.target !== input || e.key !== 'Escape') return;
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      close(false);
    };
    var globalOn = false;
    function addGlobal() {
      if (globalOn) return; globalOn = true;
      if (doc && doc.addEventListener) { doc.addEventListener('mousedown', onDocDown, true); doc.addEventListener('touchstart', onDocDown, true); }
      if (root.addEventListener) root.addEventListener('keydown', onWinKey, true);
    }
    function removeGlobal() {
      if (!globalOn) return; globalOn = false;
      if (doc && doc.removeEventListener) { doc.removeEventListener('mousedown', onDocDown, true); doc.removeEventListener('touchstart', onDocDown, true); }
      if (root.removeEventListener) root.removeEventListener('keydown', onWinKey, true);
    }

    input.addEventListener('input', function () {
      if (textInput) {
        var typed = input.value;
        if (cur.id) commit('', '', null);      // free text replaces the pick
        input.value = typed;
        textInput.value = typed.trim();
      } else if (!input.value && cur.id && !o.keepOnEmpty) {
        commit('', '', null);              // emptying the box removes the choice
      }
      // the open list is from the previous text: no highlighted row may be picked with Enter before the new answer
      if (isOpen) setActive(-1);
      syncDir();
      syncClear();
      schedule();
    });
    input.addEventListener('focus', function () {
      if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
      if (quiet) { quiet = false; return; }
      if (input.disabled || isOpen) return;
      // the chosen client shows the first clients (to change it); otherwise what is typed
      search(cur.id && input.value === cur.label ? '' : input.value);
    });
    input.addEventListener('click', function () { if (!isOpen && !input.disabled) search(cur.id && input.value === cur.label ? '' : input.value); });
    input.addEventListener('blur', function () {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(function () { blurTimer = null; if (isOpen) close(); else if (!textInput && input.value !== cur.label) { input.value = cur.label; syncDir(); syncClear(); } }, 150);
    });
    input.addEventListener('keydown', function (e) {
      var k = e.key;
      if (k === 'ArrowDown' || k === 'Down') {
        if (e.preventDefault) e.preventDefault();
        if (!isOpen || !items.length) { if (!isOpen) search(input.value === cur.label && cur.id ? '' : input.value); return; }
        setActive(active + 1 >= items.length ? 0 : active + 1);
      } else if (k === 'ArrowUp' || k === 'Up') {
        if (e.preventDefault) e.preventDefault();
        if (!isOpen || !items.length) return;
        setActive(active <= 0 ? items.length - 1 : active - 1);
      } else if ((k === 'Home' || k === 'End') && isOpen && items.length && e.ctrlKey) {
        if (e.preventDefault) e.preventDefault();
        setActive(k === 'Home' ? 0 : items.length - 1);
      } else if (k === 'Enter') {
        var typedQ = boxTerm();
        // the shown list answers the text now in the box (no pending search, same term)
        var fresh = isOpen && !timer && shownTerm === typedQ;
        if (isOpen && active >= 0 && fresh) { if (e.preventDefault) e.preventDefault(); choose(active); }
        else if (!textInput && (isOpen || input.value !== cur.label)) {
          // typed text that is not the chosen client never submits the form: search now / pick the single match
          if (e.preventDefault) e.preventDefault();
          var real = items.filter(function (r) { return !r.__empty; });
          if (fresh && real.length === 1 && typedQ) choose(items.indexOf(real[0]));
          else if (!fresh && !(isOpen && !timer && pendingTerm === typedQ)) { if (timer) { clearTimeout(timer); timer = null; } search(typedQ); }
        } else if (isOpen) close();
      } else if (k === 'Escape' || k === 'Esc') {
        // the typed text stays (leaving the box restores the chosen name)
        if (isOpen) { if (e.preventDefault) e.preventDefault(); if (e.stopPropagation) e.stopPropagation(); close(false); }
      } else if (k === 'Tab') {
        if (isOpen) close();
      }
    });
    clearBtn.addEventListener('mousedown', function (e) { if (e && e.preventDefault) e.preventDefault(); });
    clearBtn.addEventListener('click', function () { if (input.disabled) return; clear(); last = { term: null, rows: null }; try { input.focus(); } catch (e) { /* noop */ } });
    // list presses keep the focus in the input (touch included)
    list.addEventListener('mousedown', function (e) { if (e && e.preventDefault) e.preventDefault(); });
    // a change of the hidden value from outside (form reset helpers, pickers that set .value + 'change')
    hidden.addEventListener('change', function () {
      var v = str(hidden.value);
      if (v === cur.id) return;
      var r = seen[v] || null;
      var lbl = r ? labelOf(r) : (v && typeof o.labelFor === 'function' ? str(o.labelFor(v)) : '');
      cur = { id: v, label: lbl || (v ? cur.label : ''), row: r };
      input.value = cur.label;
      syncClear();
      if (typeof o.onChange === 'function') o.onChange(v ? r || { id: v, name_ar: cur.label } : null);
    });

    var api = {
      node: node, input: input, hidden: hidden, textInput: textInput,
      getValue: function () { return cur.id; },
      value: function () { return cur.id; },
      getRow: function () { return cur.row; },
      getText: function () { return textInput ? textInput.value : input.value; },
      setValue: function (id, label, row) {
        if (row) remember([row]);
        var r = row || (id ? seen[id] : null);
        commit(id || '', label != null ? label : (r ? labelOf(r) : ''), r, true);
      },
      // choose a row from outside (match candidates): like a pick in the list ('change' + onChange)
      pick: function (row) { if (!row || !row.id) { clear(); return; } remember([row]); close(false); commit(row.id, labelOf(row), row); },
      setText: function (s) { if (textInput) { textInput.value = str(s).trim(); input.value = str(s); syncClear(); } },
      clear: function (silent) { clear(silent); },
      disable: function (on) { input.disabled = !!on; if (on) { input.setAttribute('aria-disabled', 'true'); close(); } else input.removeAttribute('aria-disabled'); syncClear(); },
      // focus(true): focus without opening the list (focus given back after a page re-render)
      focus: function (silent) {
        quiet = !!silent;
        try { input.focus({ preventScroll: !!silent }); } catch (e) { try { input.focus(); } catch (x) { /* noop */ } }
        quiet = false;
      },
      open: function () { search(input.value === cur.label && cur.id ? '' : input.value); },
      close: function () { close(); },
      isOpen: function () { return isOpen; },
      refresh: function () { last = { term: null, rows: null }; },
      // pinned rows changed (late hint rows): repaint the open list from the last answer, no new request
      repaint: function () { if (isOpen && shownTerm !== null && last.rows && last.term === shownTerm) render(last.rows, shownTerm); },
      remember: remember,
      destroy: function () { dead = true; close(false); if (timer) clearTimeout(timer); if (blurTimer) clearTimeout(blurTimer); if (node.parentNode) node.parentNode.removeChild(node); }
    };
    node.__marsaCombo = api; input.__marsaCombo = api; hidden.__marsaCombo = api;
    if (o.value) api.setValue(o.value, o.valueLabel != null ? o.valueLabel : null, o.valueRow || null);
    if (o.text && textInput && !o.value) api.setText(o.text);
    if (o.disabled) api.disable(true);
    syncClear();
    return api;
  }

  // the combobox behind any of its nodes (input / hidden / wrapper), else null
  function of(n) { var p = n; while (p) { if (p.__marsaCombo) return p.__marsaCombo; p = p.parentNode; } return null; }

  root.MarsaClientCombo = { create: create, of: of, t: t };
})(typeof window !== 'undefined' ? window : this);
