/* =====================================================================
   مرسى | MARSA — shared behaviour (main.js)
   Load on every page:  <script src="assets/js/main.js" defer></script>
   then page script:    <script src="assets/js/<page>.js" defer></script>
   Each feature runs only if its elements exist. Works on file://.
   Public API: window.Marsa = { toast, genRef, saveLocal, readLocal, formatSAR, formatNum, qs, qsa, icon,
                                 mode, isOnlineConfigured, isProduction, strings }
   Mode: "online" (STAGING) when window.MARSA_CONFIG (assets/js/config.js, loaded
   before this file) has supabaseUrl + supabaseAnonKey; otherwise "demo"
   (localStorage only). The chrome (demo banner, footer privacy line, clear-data
   confirm, «بوابتي» link) follows the mode. The «بوابتي» link is shown only on
   pages that also load supa.js (window.MarsaApi) and only for a signed-in user.
   Environment: config.js environment 'production' (online only) sets html[data-marsa-env="production"]
   (else "staging"); style.css then hides [data-show-env="staging"] and shows [data-show-env="production"].
   Language (G2.11): strings come from window.MarsaI18n (assets/js/i18n.js, loaded
   before this file). main.js tags the shared chrome outside <header>/<footer>
   (topbar, drawer, skip link, back-to-top) with data-i18n keys, injects the
   [data-lang-toggle] button into .header-actions and re-applies on 'marsa:langchange'.
   ===================================================================== */
(function () {
  'use strict';
  // config.js always defines MARSA_CONFIG (empty values = demo). When it is missing the file
  // did not load: e.g. a PWA window opened from an e-mail link fetched it without the staging
  // Basic Auth (401). Reload once so the browser authenticates; the 20 s flag stops a loop.
  if (!window.MARSA_CONFIG && /^https?:$/.test(location.protocol) && document.querySelector('script[src*="assets/js/config.js"]')) {
    var cfgKey = 'marsa_cfg_reload', cfgReload = false;
    try {
      if (Date.now() - (+sessionStorage.getItem(cfgKey) || 0) > 20000) {
        sessionStorage.setItem(cfgKey, String(Date.now()));
        cfgReload = true;
      }
    } catch (e) { /* storage blocked: no flag, so no reload (stays in demo mode) */ }
    if (cfgReload) { location.reload(); return; }
  }
  document.documentElement.classList.remove('no-js');

  // Site root, taken from this script's own URL (…/assets/js/main.js). Pages such as 404.html are served at any
  // depth (Apache ErrorDocument), so links that main.js builds are resolved against the root, not the current path.
  var SITE_ROOT = (function () {
    try {
      var src = (document.currentScript && document.currentScript.src) || '';
      if (src && /\/assets\/js\/main\.js(\?|#|$)/.test(src)) return new URL('../../', src).href;
    } catch (e) { /* no URL support: fall back to relative links */ }
    return '';
  })();
  function siteHref(file) { return SITE_ROOT ? SITE_ROOT + file : file; }

  var qs = function (sel, ctx) { return (ctx || document).querySelector(sel); };
  var qsa = function (sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); };
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var I18N = window.MarsaI18n || null;
  // platform display name: one source (MarsaI18n.brand → MARSA_CONFIG.platformName)
  // These fallback strings are Arabic-only: always the Arabic short name, whatever the current language.
  var BRAND = I18N && typeof I18N.brand === 'function' ? I18N.brand('ar') : 'البحر الأزرق';
  // translate with an Arabic fallback when i18n.js is missing (or the key is unknown)
  function tr(key, fallback, vars) {
    if (!I18N) return fallback;
    var v = I18N.t(key, vars);
    return v === key ? fallback : v;
  }
  function isRtl() { return (document.documentElement.getAttribute('dir') || 'rtl') !== 'ltr'; }

  /* ---- small icon set for JS-generated UI ---- */
  var ICONS = {
    info: '<path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/><path d="M12 16v-4M12 8h.01"/>',
    success: '<path d="M22 11.1V12a10 10 0 1 1-5.9-9.1"/><path d="m22 4-10 10-3-3"/>',
    error: '<path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z"/><path d="m15 9-6 6M9 9l6 6"/>',
    warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>'
  };
  function svgIcon(name) {
    return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || ICONS.info) + '</svg>';
  }

  /* ---- Toast ---- */
  function toast(msg, type) {
    type = type || 'info';
    var stack = qs('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      stack.setAttribute('aria-live', 'polite');
      stack.setAttribute('role', 'status');
      document.body.appendChild(stack);
    }
    var t = document.createElement('div');
    t.className = 'toast toast-' + type;
    t.innerHTML = svgIcon(type) + '<span></span>';
    t.querySelector('span').textContent = msg;
    stack.appendChild(t);
    setTimeout(function () {
      t.classList.add('is-leaving');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 320);
    }, 4200);
    return t;
  }

  /* ---- Reference number: MRS-2026-XXXXXX ---- */
  function genRef(prefix) {
    prefix = prefix || 'MRS';
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = '';
    var arr = null;
    if (window.crypto && window.crypto.getRandomValues) { arr = new Uint32Array(6); window.crypto.getRandomValues(arr); }
    for (var i = 0; i < 6; i++) {
      var r = arr ? arr[i] : Math.floor(Math.random() * 4294967296);
      out += chars.charAt(r % chars.length);
    }
    return prefix + '-' + new Date().getFullYear() + '-' + out;
  }

  /* ---- localStorage helpers (append to an array under key) ---- */
  function saveLocal(key, obj) {
    try {
      var list = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(list)) list = [];
      var entry = Object.assign({ savedAt: new Date().toISOString() }, obj);
      list.push(entry);
      localStorage.setItem(key, JSON.stringify(list));
      return true;
    } catch (e) { return false; }
  }
  function readLocal(key) {
    try { var v = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  }

  /* ---- Number formatting (Western digits, Saudi riyal SAR) ---- */
  function formatNum(n, digits) {
    var num = Number(n) || 0;
    return num.toLocaleString('en-US', { minimumFractionDigits: digits || 0, maximumFractionDigits: digits == null ? 2 : digits });
  }
  function formatSAR(n) {
    return I18N && I18N.lang() === 'en' ? 'SAR ' + formatNum(n, 2) : formatNum(n, 2) + ' ر.س';
  }

  /* ---- Mode + chrome strings: Arabic defaults, refreshed from MarsaI18n by refreshStrings() ---- */
  var STR = {
    banner: {
      demo: 'نسخة عرض تجريبية — البيانات والأرقام توضيحية ولا تُرسل أي بيانات إلى خادم.',
      staging: 'بيئة تجريبية (Staging) — البيانات للاختبار فقط'
    },
    privacy: {
      demo: '<strong>الخصوصية في نسخة العرض:</strong> ما تُدخله في النماذج والحاسبة يبقى في التخزين المحلي (localStorage) لهذا المتصفح فقط، دون تشفير ودون إرسال إلى أي خادم، فلا تُدخل بيانات حقيقية حساسة. خط الموقع ومكتبة الاتصال مستضافان على الموقع نفسه، فلا يتصل متصفحك بخوادم خارجية لتحميلهما.',
      staging: '<strong>الخصوصية في البيئة التجريبية (Staging):</strong> هذه بيئة اختبار ببيانات تجريبية، فلا تُدخل بيانات حقيقية أو حساسة. طلبات التخليص ورسائل التواصل والرفع الجماعي وتسجيل الدخول والمستندات المرفوعة تُرسل عبر اتصال مشفّر (HTTPS) إلى قاعدة بيانات الموقع على خدمة Supabase، ويقتصر الاطلاع عليها على الموظفين المخوَّلين وصاحب الطلب وفق صلاحيات قاعدة البيانات. أما الحاسبة والمسودات وجلسة الدخول فتُحفظ في التخزين المحلي (localStorage) لهذا المتصفح. خط الموقع ومكتبة الاتصال مستضافان على الموقع نفسه، فلا يتصل متصفحك بخوادم خارجية لتحميلهما.',
      production: '<strong>الخصوصية:</strong> طلبات التخليص ورسائل التواصل والرفع الجماعي وتسجيل الدخول والمستندات المرفوعة تُرسل عبر اتصال مشفّر (HTTPS) إلى قاعدة بيانات الموقع على خدمة Supabase، ويقتصر الاطلاع عليها على الموظفين المخوَّلين وصاحب الطلب وفق صلاحيات قاعدة البيانات. أما الحاسبة والمسودات وجلسة الدخول فتُحفظ في التخزين المحلي (localStorage) لهذا المتصفح. خط الموقع ومكتبة الاتصال مستضافان على الموقع نفسه، فلا يتصل متصفحك بخوادم خارجية لتحميلهما.'
    },
    clear: {
      demo: 'سيتم حذف كل ما حفظه موقع ' + BRAND + ' في هذا المتصفح (الطلبات والحسابات والرسائل والمسودات). لا يمكن التراجع عن ذلك. هل تريد المتابعة؟',
      staging: 'سيتم حذف ما حفظه موقع ' + BRAND + ' في هذا المتصفح (الحسابات والمسودات وجلسة الدخول، فستُسجَّل خارج حسابك على هذا الجهاز). البيانات المرسلة إلى الخادم لا تُحذف بهذا الزر؛ لطلب حذفها تواصل معنا. هل تريد المتابعة؟'
    },
    portal: 'بوابتي'   // staff are sent to admin.html, clients to portal.html
  };
  var STR_AR = JSON.parse(JSON.stringify(STR));
  var PRIVACY_PRODUCTION_EN = '<strong>Privacy:</strong> clearance requests, contact messages, bulk uploads, sign-in and uploaded documents are sent over an encrypted connection (HTTPS) to the site database on Supabase, and only authorised staff and the requester can see them, as enforced by database permissions. The calculator, drafts and sign-in session are kept in this browser\'s local storage (localStorage). The site font and the connection library are hosted on this site, so your browser does not contact third-party servers to load them.';
  function refreshStrings() {
    STR.banner.demo = tr('banner.demo', STR_AR.banner.demo);
    STR.banner.staging = tr('banner.staging', STR_AR.banner.staging);
    STR.privacy.demo = tr('footer.privacyDemo', STR_AR.privacy.demo);
    STR.privacy.staging = tr('footer.privacyStaging', STR_AR.privacy.staging);
    // production has no i18n.js key yet: English fallback kept here
    STR.privacy.production = tr('footer.privacyProduction', I18N && I18N.lang() === 'en' ? PRIVACY_PRODUCTION_EN : STR_AR.privacy.production);
    STR.clear.demo = tr('common.clearConfirmDemo', STR_AR.clear.demo);
    STR.clear.staging = tr('common.clearConfirmStaging', STR_AR.clear.staging);
    STR.portal = tr('nav.portal', STR_AR.portal);
  }
  refreshStrings();
  var CFG = window.MARSA_CONFIG || {};
  var MODE = (CFG.supabaseUrl && CFG.supabaseAnonKey) ? 'staging' : 'demo';
  // config.js environment 'production': the same online mode ('staging' above) without the
  // environment banner and with the production privacy line. Any other value = staging chrome.
  var PROD = CFG.environment === 'production';

  window.Marsa = {
    toast: toast, genRef: genRef, saveLocal: saveLocal, readLocal: readLocal,
    formatSAR: formatSAR, formatNum: formatNum, qs: qs, qsa: qsa, icon: svgIcon,
    mode: function () { return MODE; },
    isOnlineConfigured: function () { return MODE === 'staging'; },
    isProduction: function () { return PROD && MODE === 'staging'; },
    setMode: function (m) { MODE = m === 'staging' ? 'staging' : 'demo'; applyModeChrome(); },
    strings: STR
  };

  /* ---- Active nav link (by filename, or <body data-page="services">) ---- */
  function initActiveLink() {
    var page = document.body.getAttribute('data-page');
    var file = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    if (!file || file.indexOf('.html') === -1) file = 'index.html';
    if (page) file = page + '.html';
    qsa('.nav-link, .drawer-nav a').forEach(function (a) {
      var href = (a.getAttribute('href') || '').split('#')[0].split('?')[0].toLowerCase();
      if (href === file) { a.classList.add('is-active'); a.setAttribute('aria-current', 'page'); }
    });
  }

  /* ---- Mobile drawer ---- */
  function initDrawer() {
    var toggle = qs('.nav-toggle');
    var drawer = qs('#mobile-drawer');
    if (!toggle || !drawer) return;
    var backdrop = qs('.drawer-backdrop');
    var closeBtn = qs('.drawer-close', drawer);
    var lastFocus = null;

    function open() {
      lastFocus = document.activeElement;
      drawer.classList.add('is-open');
      if (backdrop) backdrop.classList.add('is-open');
      drawer.setAttribute('aria-hidden', 'false');
      toggle.setAttribute('aria-expanded', 'true');
      document.body.classList.add('drawer-open');
      var first = qs('a, button', drawer);
      if (first) setTimeout(function () { first.focus(); }, 60);
    }
    function close() {
      drawer.classList.remove('is-open');
      if (backdrop) backdrop.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
      toggle.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('drawer-open');
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    toggle.addEventListener('click', function () { drawer.classList.contains('is-open') ? close() : open(); });
    if (closeBtn) closeBtn.addEventListener('click', close);
    if (backdrop) backdrop.addEventListener('click', close);
    qsa('a', drawer).forEach(function (a) { a.addEventListener('click', close); });
    document.addEventListener('keydown', function (e) {
      if (!drawer.classList.contains('is-open')) return;
      if (e.key === 'Escape') { close(); return; }
      if (e.key === 'Tab') { // focus trap
        var f = qsa('a[href], button:not([disabled])', drawer);
        if (!f.length) return;
        var firstEl = f[0], lastEl = f[f.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
      }
    });
    window.addEventListener('resize', function () { if (window.innerWidth > 1080 && drawer.classList.contains('is-open')) close(); });
  }

  /* ---- Header shadow + back-to-top ---- */
  function initScroll() {
    var header = qs('.site-header');
    var toTop = qs('.to-top');
    if (!header && !toTop) return;
    var ticking = false;
    function update() {
      var y = window.pageYOffset || document.documentElement.scrollTop;
      if (header) header.classList.toggle('is-scrolled', y > 10);
      if (toTop) toTop.classList.toggle('is-visible', y > 600);
      ticking = false;
    }
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
    if (toTop) toTop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }); });
  }

  /* ---- Counters: <span data-count="1250" data-suffix="+" data-decimals="0"> ---- */
  function animateCounter(el) {
    var target = parseFloat(el.getAttribute('data-count')) || 0;
    var dec = parseInt(el.getAttribute('data-decimals') || '0', 10);
    var prefix = el.getAttribute('data-prefix') || '';
    var suffix = el.getAttribute('data-suffix') || '';
    if (reduceMotion) { el.textContent = prefix + formatNum(target, dec) + suffix; return; }
    var dur = 1600, start = null;
    function step(ts) {
      if (!start) start = ts;
      var p = Math.min((ts - start) / dur, 1);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = prefix + formatNum(target * eased, dec) + suffix;
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  /* ---- Reveal on scroll + counters + progress bars (data-width="72") ---- */
  function initObservers() {
    var reveals = qsa('.reveal');
    // only numeric counters animate: data-count="tx" etc. are named slots (the client page's tab counts) filled by
    // their own page code, and animating them overwrote the real count with 0
    var counters = qsa('[data-count]').filter(function (el) { return isFinite(parseFloat(el.getAttribute('data-count'))); });
    var bars = qsa('.progress-bar[data-width]');
    var fill = function (b) { b.style.width = (parseFloat(b.getAttribute('data-width')) || 0) + '%'; };
    if (!('IntersectionObserver' in window)) {
      reveals.forEach(function (el) { el.classList.add('is-visible'); });
      counters.forEach(animateCounter);
      bars.forEach(fill);
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        if (el.classList.contains('reveal')) el.classList.add('is-visible');
        if (el.hasAttribute('data-count') && !el.dataset.counted) { el.dataset.counted = '1'; animateCounter(el); }
        if (el.classList.contains('progress-bar')) fill(el);
        io.unobserve(el);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    reveals.concat(counters, bars).forEach(function (el) { io.observe(el); });
  }

  /* ---- Accordion (.acc-trigger[aria-controls]) ; .accordion[data-single] closes siblings ---- */
  function initAccordion() {
    qsa('.acc-trigger').forEach(function (btn) {
      var panel = document.getElementById(btn.getAttribute('aria-controls'));
      if (!panel) return;
      var item = btn.closest('.acc-item');
      if (btn.getAttribute('aria-expanded') === 'true') { panel.hidden = false; if (item) item.classList.add('is-open'); }
      btn.addEventListener('click', function () {
        var expanded = btn.getAttribute('aria-expanded') === 'true';
        var acc = btn.closest('.accordion');
        if (!expanded && acc && acc.hasAttribute('data-single')) {
          qsa('.acc-trigger[aria-expanded="true"]', acc).forEach(function (other) {
            other.setAttribute('aria-expanded', 'false');
            var p = document.getElementById(other.getAttribute('aria-controls'));
            if (p) p.hidden = true;
            var it = other.closest('.acc-item'); if (it) it.classList.remove('is-open');
          });
        }
        btn.setAttribute('aria-expanded', String(!expanded));
        panel.hidden = expanded;
        if (item) item.classList.toggle('is-open', !expanded);
      });
    });
  }

  /* ---- Tabs ([data-tabs] container, role=tab buttons with aria-controls) ---- */
  function initTabs() {
    qsa('[data-tabs]').forEach(function (wrap) {
      var tabs = qsa('[role="tab"]', wrap);
      function select(tab, focus) {
        tabs.forEach(function (t) {
          var on = t === tab;
          t.setAttribute('aria-selected', String(on));
          t.setAttribute('tabindex', on ? '0' : '-1');
          var p = document.getElementById(t.getAttribute('aria-controls'));
          if (p) p.hidden = !on;
        });
        if (focus) tab.focus();
      }
      tabs.forEach(function (t, i) {
        t.addEventListener('click', function () { select(t); });
        t.addEventListener('keydown', function (e) {
          // RTL: ArrowLeft = next, ArrowRight = previous (mirrored in LTR)
          var idx = null;
          var nextKey = isRtl() ? 'ArrowLeft' : 'ArrowRight', prevKey = isRtl() ? 'ArrowRight' : 'ArrowLeft';
          if (e.key === nextKey) idx = (i + 1) % tabs.length;
          if (e.key === prevKey) idx = (i - 1 + tabs.length) % tabs.length;
          if (e.key === 'Home') idx = 0;
          if (e.key === 'End') idx = tabs.length - 1;
          if (idx !== null) { e.preventDefault(); select(tabs[idx], true); }
        });
      });
      var current = tabs.filter(function (t) { return t.getAttribute('aria-selected') === 'true'; })[0] || tabs[0];
      if (current) select(current);
    });
  }

  /* ---- Quick track forms: <form data-track-form> with input[name="id"] → tracking.html?id= ---- */
  function initQuickTrack() {
    qsa('form[data-track-form]').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = qs('input[name="id"]', form);
        var val = input ? input.value.trim().toUpperCase() : '';
        if (!val || val.length < 4) {
          if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
          toast(tr('common.trackInvalid', 'من فضلك أدخل رقم شحنة أو رقم مرجعي صحيح'), 'warning');
          return;
        }
        if (input) input.removeAttribute('aria-invalid');
        window.location.href = siteHref('tracking.html?id=') + encodeURIComponent(val);
      });
    });
  }

  /* ---- Site-wide demo banner: [data-demo-banner]; dismissed for this session only ---- */
  var BANNER_KEY = 'marsa_demo_banner_dismissed';
  function initDemoBanner() {
    var banner = qs('[data-demo-banner]');
    if (!banner) return;
    var dismissed = false;
    try { dismissed = window.sessionStorage.getItem(BANNER_KEY) === '1'; } catch (e) { dismissed = false; }
    if (dismissed) banner.classList.add('is-dismissed');
    var btn = qs('[data-demo-banner-close]', banner);
    if (btn) btn.addEventListener('click', function () {
      banner.classList.add('is-dismissed');
      try { window.sessionStorage.setItem(BANNER_KEY, '1'); } catch (e) { /* storage unavailable: hide for this page view only */ }
    });
  }

  /* ---- Footer "clear my data": removes every localStorage key that starts with "marsa_" ---- */
  function initClearData() {
    qsa('[data-clear-local]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!window.confirm(STR.clear[MODE])) return;
        var removed = 0;
        try {
          var keys = [];
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k && k.indexOf('marsa_') === 0) keys.push(k);
          }
          keys.forEach(function (k) { localStorage.removeItem(k); removed++; });
        } catch (e) {
          toast(tr('common.storageFail', 'تعذّر الوصول إلى التخزين المحلي في هذا المتصفح، فلم يُحذف شيء.'), 'error');
          return;
        }
        toast(removed ? tr('common.clearDone', 'تم مسح بياناتك المحفوظة من هذا الجهاز. أعد تحميل الصفحة لتحديث ما يظهر فيها.')
                      : tr('common.clearNone', 'لا توجد بيانات محفوظة لموقع ' + BRAND + ' على هذا الجهاز.'), removed ? 'success' : 'info');
      });
    });
  }

  /* ---- Mode chrome: banner text + footer privacy line follow demo / staging (production: no banner) ---- */
  function applyModeChrome() {
    document.documentElement.setAttribute('data-marsa-mode', MODE === 'staging' ? 'online' : 'demo');
    var live = PROD && MODE === 'staging';
    document.documentElement.setAttribute('data-marsa-env', live ? 'production' : 'staging');
    qsa('[data-demo-banner]').forEach(function (b) { b.hidden = live; });
    qsa('[data-demo-banner-text]').forEach(function (p) { p.textContent = STR.banner[MODE]; });
    qsa('[data-privacy-text]').forEach(function (el) { el.innerHTML = STR.privacy[live ? 'production' : MODE]; });
    var close = qs('[data-demo-banner-close]');
    if (close) close.setAttribute('aria-label', MODE === 'staging'
      ? tr('banner.closeStaging', 'إخفاء تنبيه البيئة التجريبية لهذه الجلسة')
      : tr('banner.closeDemo', 'إخفاء تنبيه نسخة العرض لهذه الجلسة'));
  }

  /* ---- Shared chrome outside <header>/<footer>: tag with data-i18n keys (pages keep Arabic markup) ---- */
  var HREF_KEYS = {        // href → [main-nav / topbar key, drawer key]
    'index.html': ['nav.home', 'nav.home'], 'office.html': ['nav.home', 'nav.home'], 'services.html': ['nav.services', 'nav.services'],
    'calculator.html': ['nav.calculator', 'nav.calculatorFull'], 'tracking.html': ['nav.tracking', 'nav.tracking'],
    'request.html': ['nav.request', 'nav.request'], 'bulk-upload.html': ['nav.bulk', 'nav.bulkFull'],
    'ocr.html': ['nav.ocr', 'nav.ocrFull'], 'about.html': ['nav.about', 'nav.about'],
    'contact.html': ['nav.contact', 'nav.contact'], 'login.html#client': ['nav.clientLogin', 'nav.clientLogin'],
    'login.html#staff': ['nav.staffLogin', 'nav.staffLogin'], 'portal.html': ['nav.portal', 'nav.portal'],
    'platform.html': ['nav.platform', 'nav.platform']
  };
  function tag(el, key) { if (el && !el.hasAttribute('data-i18n')) el.setAttribute('data-i18n', key); }
  function tagAttr(el, spec) { if (el && !el.hasAttribute('data-i18n-attr')) el.setAttribute('data-i18n-attr', spec); }
  function tagChrome() {
    tag(qs('.skip-link'), 'nav.skip');
    tag(qs('.topbar .container > span'), 'nav.tagline');
    tagAttr(qs('.topbar-auth'), 'aria-label:nav.authNav');
    qsa('.topbar-auth a').forEach(function (a) { var k = HREF_KEYS[a.getAttribute('href')]; if (k) tag(a, k[0]); });
    var drawer = qs('#mobile-drawer');
    if (drawer) {
      tagAttr(drawer, 'aria-label:nav.drawer');
      tagAttr(qs('.drawer-close', drawer), 'aria-label:nav.closeMenu');
      tagAttr(qs('.drawer-head img', drawer), 'alt:nav.logoAltShort');
      qsa('.drawer-nav a', drawer).forEach(function (a) { var k = HREF_KEYS[a.getAttribute('href')]; if (k) tag(a, k[1]); });
      var cta = qs('.drawer-foot .btn', drawer);
      if (cta && cta.getAttribute('href') === 'request.html') tag(cta, 'nav.requestNow');
      // platform admins: supa.js unhides [data-platform-only]
      var list = qs('.drawer-nav', drawer);
      if (list && !qs('[data-platform-only]', list)) {
        var li = document.createElement('li');
        li.setAttribute('data-platform-only', ''); li.hidden = true;
        li.innerHTML = '<a href="' + siteHref('platform.html') + '" data-platform-only hidden data-i18n="nav.platform">لوحة المنصة</a>';
        var acct = qs('[data-account-item]', list);
        list.insertBefore(li, acct ? acct.nextSibling : null);
      }
    }
    tagAttr(qs('.to-top'), 'aria-label:common.toTop');
  }

  /* ---- Language toggle: [data-lang-toggle] injected into the shared header ---- */
  function syncToggle() {
    qsa('[data-lang-toggle]').forEach(function (b) {
      var en = I18N && I18N.lang() === 'en';
      b.textContent = en ? 'العربية' : 'English';
      b.setAttribute('lang', en ? 'ar' : 'en');
      b.setAttribute('aria-label', en ? 'Switch to Arabic' : 'التبديل إلى اللغة الإنجليزية');
    });
  }
  function saveLocale(l) {   // signed-in users: profiles.locale (best effort, errors ignored)
    var api = window.MarsaApi;
    if (!api || typeof api.setMyLocale !== 'function' || !api.getSession) return;
    try {
      api.getSession().then(function (r) {
        if (r && !r.error && r.data) return api.setMyLocale(l);
      }).then(null, function () {});
    } catch (e) { /* ignore */ }
  }
  function initLangToggle() {
    if (!I18N) return;
    // Pages without their own dictionary (assets/i18n/<page>.js, <html data-i18n-page>) are
    // Arabic-only for now: no toggle, and a saved English choice is not applied here (Arabic
    // content under an LTR layout). The choice stays saved for the translated pages.
    if ((typeof I18N.hasPageDict === 'function' && !I18N.hasPageDict())
        || !document.documentElement.hasAttribute('data-i18n-page')) {
      if (I18N.lang() !== 'ar') I18N.setLang('ar', { persist: false });
      return;
    }
    // two placements, CSS shows one: topbar (desktop) and header actions (phones, topbar hidden)
    if (!qs('[data-lang-toggle]')) {
      var mk = function () {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn-lang';
        b.setAttribute('data-lang-toggle', '');
        return b;
      };
      var top = qs('.topbar .topbar-links');
      if (top) top.appendChild(mk());
      var host = qs('.site-header .header-actions');
      if (host) host.insertBefore(mk(), qs('.nav-toggle', host));
    }
    syncToggle();
    qsa('[data-lang-toggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var l = I18N.lang() === 'en' ? 'ar' : 'en';
        I18N.setLang(l);
        saveLocale(l);
      });
    });
    window.addEventListener('marsa:langchange', function () {
      refreshStrings();
      applyModeChrome();
      syncToggle();
    });
  }

  /* ---- «بوابتي» link: shown only for a signed-in user (needs supa.js on the page) ---- */
  function setAccountLink(show, href, label) {
    qsa('[data-account-link]').forEach(function (a) {
      if (href) a.setAttribute('href', href);
      if (label) {
        var last = a.lastChild;
        if (last && last.nodeType === 3) last.nodeValue = label;
      }
      if (!a.closest('[data-account-item]')) a.hidden = !show;
    });
    qsa('[data-account-item]').forEach(function (li) { li.hidden = !show; });
  }
  var accountInitDone = false;
  function initAccountLink() {
    if (accountInitDone) return;
    accountInitDone = true;
    var api = window.MarsaApi;
    if (!api || !api.isOnline || !api.isOnline()) { setAccountLink(false); return; }
    function refresh() {
      api.getSession().then(function (r) {
        var signedIn = !!(r && !r.error && r.data);
        if (!signedIn) { setAccountLink(false); return; }
        setAccountLink(true, siteHref('portal.html'), STR.portal);
        api.isStaff().then(function (s) {
          if (s && !s.error && s.data === true) setAccountLink(true, siteHref('admin.html'), STR.portal);
        }, function () {});
      }, function () { setAccountLink(false); });
    }
    try {
      refresh();
      api.onAuth(function () { refresh(); });
    } catch (e) { setAccountLink(false); }
  }
  // supa.js is a later deferred script: wait until every deferred script ran
  function scheduleAccountLink() {
    if (document.readyState === 'complete') { initAccountLink(); return; }
    document.addEventListener('DOMContentLoaded', function () { setTimeout(initAccountLink, 0); });
    window.addEventListener('load', initAccountLink);
  }

  /* ---- Footer year ---- */
  function initYear() {
    qsa('[data-year], #year').forEach(function (el) { el.textContent = new Date().getFullYear(); });
  }

  /* ---- Office site top strip: today in Gregorian + Hijri (Umm al-Qura), latin digits ---- */
  function renderSiteDates() {
    var box = qs('[data-site-dates]');
    if (!box || typeof Intl === 'undefined') return;
    var en = I18N && I18N.lang() === 'en';
    var base = en ? 'en-GB-u-nu-latn' : 'ar-SA-u-nu-latn';
    var now = new Date();
    function fmt(cal, opts) {
      try { return new Intl.DateTimeFormat(base + '-ca-' + cal, opts).format(now); } catch (e) { return ''; }
    }
    var g = qs('[data-date-greg]', box), h = qs('[data-date-hijri]', box);
    if (g) g.textContent = fmt('gregory', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    if (h) h.textContent = fmt('islamic-umalqura', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function initSiteDates() {
    if (!qs('[data-site-dates]')) return;
    renderSiteDates();
    window.addEventListener('marsa:langchange', renderSiteDates);
  }

  function init() {
    tagChrome();
    if (I18N) I18N.apply(document);
    initLangToggle();
    initActiveLink();
    initDrawer();
    initScroll();
    initObservers();
    initAccordion();
    initTabs();
    initQuickTrack();
    applyModeChrome();
    initDemoBanner();
    initClearData();
    initYear();
    initSiteDates();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  scheduleAccountLink();
})();
