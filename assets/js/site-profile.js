/* =====================================================================
   Office website — the office's own identity (owner 2026-11-23, migration 20261211000100)
   Every subscribed office customises its website. Stage A: the pages show what the office keeps in its organisation
   settings («إعدادات المؤسسة»): name, accent colour, phone, e-mail, address, logo.
   Hooks (fixed markup in the site pages):
     [data-site-logo]     <img> of the brand (header / drawer / footer): the office logo, or the office name as text
     [data-site-brand]    the brand link: its aria-label becomes the office name
     [data-site-phone]    tel: link (text in its [dir=ltr] child, else itself)
     [data-site-email]    mailto: link (same)
     [data-site-address]  the address text (ar / en)
   Online: MarsaApi.siteProfile() (anon); the last profile is kept in localStorage so the next page opens with it at
   once. Demo (no config.js) or no data: the page keeps its built-in defaults.
   The footer texts that name the platform (footer.about / footer.rights) name the office instead.
   Data is set with textContent / attributes only. The accent colour is validated (#rrggbb), the text colour on it is
   chosen for contrast, and a colour too light to read on white is darkened.
   ===================================================================== */
(function () {
  'use strict';
  var I18N = window.MarsaI18n || null;
  var API = window.MarsaApi || null;
  var KEY = 'marsa_site_profile';
  var HEX = /^#[0-9a-f]{6}$/i;
  var profile = null;
  var logoUrl = null;

  function lang() { return I18N && I18N.lang() === 'en' ? 'en' : 'ar'; }
  function str(v, max) { return typeof v === 'string' && v.trim() ? v.trim().slice(0, max || 300) : ''; }
  function nameOf(p) { return lang() === 'en' ? (str(p.name_en, 160) || str(p.name_ar, 160)) : str(p.name_ar, 160); }

  /* ---------------- colour ---------------- */
  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function hex(c) { return '#' + c.map(function (v) { var s = Math.max(0, Math.min(255, Math.round(v))).toString(16); return s.length < 2 ? '0' + s : s; }).join(''); }
  function mix(c, to, t) { return c.map(function (v, i) { return v + (to[i] - v) * t; }); }
  function lum(c) {
    var a = c.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  var WHITE = [255, 255, 255], INK = [31, 28, 36];
  function applyColor(c) {
    var body = document.body;
    if (!body || !HEX.test(c || '')) return;
    var base = rgb(c), i = 0;
    while (contrast(base, WHITE) < 3 && i++ < 20) base = mix(base, [0, 0, 0], 0.08);   // readable as text on white
    body.style.setProperty('--accent', hex(base));
    body.style.setProperty('--accent-strong', hex(mix(base, [0, 0, 0], 0.18)));
    body.style.setProperty('--accent-soft', hex(mix(base, WHITE, 0.9)));
    body.style.setProperty('--accent-line', hex(mix(base, WHITE, 0.75)));
    body.style.setProperty('--aqua', hex(mix(base, WHITE, 0.45)));   // the light accent on dark parts (footer lines)
    body.style.setProperty('--on-accent', contrast(base, WHITE) >= 4.5 ? '#ffffff' : hex(INK));
  }

  /* ---------------- text / links ---------------- */
  function textTarget(el) { return el.querySelector('[dir="ltr"]') || el; }
  function setPhone(v) {
    var digits = v.replace(/[^0-9+]/g, '');
    if (!/^\+?[0-9]{6,16}$/.test(digits)) return;
    document.querySelectorAll('[data-site-phone]').forEach(function (a) {
      a.setAttribute('href', 'tel:' + digits);
      textTarget(a).textContent = v;
    });
  }
  function setEmail(v) {
    if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(v)) return;
    document.querySelectorAll('[data-site-email]').forEach(function (a) {
      a.setAttribute('href', 'mailto:' + v);
      textTarget(a).textContent = v;
    });
  }
  function setAddress(p) {
    var v = lang() === 'en' ? (str(p.address_en) || str(p.address_ar)) : str(p.address_ar);
    if (!v) return;
    document.querySelectorAll('[data-site-address]').forEach(function (el) {
      el.removeAttribute('data-i18n');   // the office text, not the built-in translation
      el.textContent = v;
    });
  }
  function setName(name) {
    if (!name) return;
    document.querySelectorAll('[data-site-brand]').forEach(function (a) { a.setAttribute('aria-label', name); a.removeAttribute('data-i18n-attr'); });
    document.title = titled(document.title, name);
  }
  // «مرسى | MARSA — وصف» → «المكتب — وصف»; «من نحن | مرسى MARSA» → «من نحن | المكتب»; «المدونة» → «المدونة | المكتب»
  function titled(t, name) {
    var PLATFORM = /مرسى|MARSA|Marsa/;
    var bar = t.indexOf(' | '), dash = t.indexOf(' — ');
    if (bar > 0) {
      var head = t.slice(0, bar);
      if (PLATFORM.test(head)) return name + (dash > 0 ? t.slice(dash) : '');
      return head + ' | ' + name;
    }
    if (t.indexOf(name) >= 0) return t;
    if (PLATFORM.test(t) && dash > 0) return name + t.slice(dash);
    return t + ' | ' + name;
  }
  // the footer texts that name the platform → the office (footer.officeAbout / officeRights, {name})
  function setFooter(name) {
    if (!name || !I18N || typeof I18N.t !== 'function') return;
    [['footer.about', 'footer.officeAbout'], ['footer.rights', 'footer.officeRights']].forEach(function (k) {
      var tpl = I18N.t(k[1]);
      if (!tpl || tpl === k[1]) return;
      document.querySelectorAll('[data-i18n="' + k[0] + '"], [data-site-text="' + k[0] + '"]').forEach(function (el) {
        el.removeAttribute('data-i18n');
        el.setAttribute('data-site-text', k[0]);
        el.textContent = tpl.split('{name}').join(name);
      });
    });
  }
  function setLogo(name) {
    document.querySelectorAll('img[data-site-logo]').forEach(function (img) {
      var mark = img.parentNode && img.parentNode.querySelector('.site-wordmark');
      img.removeAttribute('data-i18n-attr');
      if (logoUrl) {
        img.src = logoUrl;
        img.alt = name || '';
        img.hidden = false;
        img.classList.add('is-office-logo');
        if (mark) mark.remove();
      } else if (profile && str(profile.logo_path, 200)) {
        return;   // the office has a logo, its link is still loading: keep what is shown (no flicker)
      } else if (name) {
        img.hidden = true;   // no office logo: the office name as a word mark (never the platform logo)
        if (!mark) { mark = document.createElement('span'); mark.className = 'site-wordmark'; img.parentNode.insertBefore(mark, img.nextSibling); }
        mark.textContent = name;
      }
    });
  }

  function apply() {
    var p = profile;
    if (!p || typeof p !== 'object') return;
    var name = nameOf(p);
    applyColor(str(p.brand_color, 7));
    setName(name);
    setLogo(name);
    setFooter(name);
    if (str(p.contact_phone, 40)) setPhone(str(p.contact_phone, 40));
    if (str(p.contact_email, 200)) setEmail(str(p.contact_email, 200));
    setAddress(p);
  }

  function remember(p) { try { if (p) localStorage.setItem(KEY, JSON.stringify(p)); else localStorage.removeItem(KEY); } catch (e) { /* storage off */ } }
  function recalled() { try { var s = localStorage.getItem(KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; } }

  function load() {
    if (!API || typeof API.siteProfile !== 'function' || (API.isOnline && !API.isOnline())) return;
    var cached = recalled();
    if (cached) { profile = cached; logoUrl = null; apply(); }
    API.siteProfile().then(function (r) {
      if (!r || r.error) return;   // keep what is shown
      profile = r.data && typeof r.data === 'object' ? r.data : null;
      remember(profile);
      if (!profile) return;
      var path = str(profile.logo_path, 200);
      if (!path || typeof API.orgLogoUrl !== 'function') { logoUrl = null; apply(); return; }
      API.orgLogoUrl(path, 3600).then(function (u) {
        logoUrl = u && !u.error && typeof u.data === 'string' ? u.data : null;
        apply();
      }, function () { logoUrl = null; apply(); });
    }, function () { /* offline: keep what is shown */ });
  }

  function init() {
    load();
    window.addEventListener('marsa:langchange', function () { apply(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
