#!/usr/bin/env node
/*
  Owner decisions 2026-12-12 (WP-A) — the public platform name and the plans copy; since 2026-12-14 (later the same day) the
  name is "Marsa" ONLY, in English in both the Arabic and the English UI and in the logo (no Arabic «مرساة», no bilingual
  «مرساة — Marsa» / "Marsa (مرساة)"; it replaced «البحر الأزرق — Blue Sea»; the office / organization name did not change). LOCAL TESTS ONLY
  (jsdom + node:vm), no network, no database.
  Covers:
    (a) assets/js/i18n.js: brand() = brandFull() = "Marsa" in ar and en (never «X — X»); MARSA_CONFIG.platformName /
        platformNameAr still override (then brandFull() is bilingual); [data-brand] / [data-brand="full"] filled with
        dir="auto" (a configured Arabic name must not be forced left-to-right), refilled on a language switch;
    (b) the static HTML fallbacks: "Marsa" in the titles, logo and footer; no «مرساة», no «البحر الأزرق — Blue Sea» and
        no doubled «Marsa — Marsa» in any page; manifest.json; the logo carries "Marsa" and no Arabic text;
    (c) assets/js/site-profile.js: an office page still replaces every form of the platform name with the office name;
    (d) the plans copy (decision 2): «السعر عند الطلب» kept, no monthly-price promise in ar / en / the static fallback.
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/brand-name-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const QUIET = process.argv.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let nPass = 0, nFail = 0;
function pass(n) { nPass++; if (!QUIET) console.log('PASS  ' + n); }
function fail(n, why) { nFail++; console.log('FAIL  ' + n + '\n        ' + why); }
async function check(name, fn) {
  try { const r = await fn(); if (typeof r === 'string') fail(name, r); else if (!r) fail(name, 'assertion false'); else pass(name); }
  catch (e) { fail(name, 'threw: ' + (e && e.stack || e)); }
}
function section(t) { console.log('\n== ' + t); }
const J = x => JSON.stringify(x);

const AR = 'Marsa', EN = 'Marsa', FULL_AR = 'Marsa', FULL_EN = 'Marsa';
// the Arabic / bilingual name of 2026-12-14 (morning): no longer shown anywhere on the site
const GONE_AR = 'مرساة', GONE_FULL_AR = 'مرساة — Marsa', GONE_FULL_EN = 'Marsa (مرساة)';
// the platform name of 2026-12-12..14: no longer shown anywhere on the site
const OLD_AR = 'البحر الأزرق', OLD_EN = 'Blue Sea';

function page(html, lang, cfg) {
  const dom = new JSDOM(html || '<!DOCTYPE html><html lang="ar" dir="rtl" data-i18n-page><head></head><body></body></html>',
    { url: 'https://office.test/x', runScripts: 'outside-only' });
  const w = dom.window;
  if (lang) w.localStorage.setItem('marsa_lang', lang);
  if (cfg) w.MARSA_CONFIG = cfg;
  w.eval(rd('assets/js/i18n.js'));
  return w;
}
// dictionaries as data
function dictOf(file) {
  const out = {};
  const ctx = { window: { MarsaI18n: { register(ns, d) { out[ns] = d; }, t: k => k, lang: () => 'ar', brand: () => AR } } };
  vm.runInNewContext(rd(file), ctx);
  return out;
}
const PAGES = fs.readdirSync(ROOT).filter(f => /\.html$/.test(f)).sort();

(async () => {
  section('(a) one brand source, by language');
  await check('brand() / brandFull(): "Marsa" in Arabic and in English (no «X — X»); download slug marsa', () => {
    const a = page().MarsaI18n, e = page(null, 'en').MarsaI18n;
    return (a.brand() === AR && e.brand() === EN && a.brandFull() === FULL_AR && e.brandFull() === FULL_EN
      && a.brand('en') === EN && e.brand('ar') === AR && a.brandSlug() === 'marsa' && e.brandSlug() === 'marsa')
      || J([a.brand(), e.brand(), a.brandFull(), e.brandFull()]);
  });
  await check('MARSA_CONFIG overrides still win: platformName alone in both languages; platformName + platformNameAr → by language, brandFull() bilingual', () => {
    const one = page(null, 'ar', { platformName: 'Port Ease' }).MarsaI18n;
    const two = page(null, 'ar', { platformName: 'Port Ease', platformNameAr: 'الميناء' }).MarsaI18n;
    const ar = page(null, 'en', { platformNameAr: 'الميناء' }).MarsaI18n;
    return (one.brand('ar') === 'Port Ease' && one.brand('en') === 'Port Ease' && one.brandFull('ar') === 'Port Ease' && one.brandSlug() === 'portease'
      && two.brand('ar') === 'الميناء' && two.brand('en') === 'Port Ease' && two.brandFull('ar') === 'الميناء — Port Ease' && two.brandFull('en') === 'Port Ease (الميناء)'
      && ar.brand('ar') === 'الميناء' && ar.brand('en') === 'Marsa' && ar.brandFull('en') === 'Marsa (الميناء)' && ar.brandSlug() === 'marsa')
      || J([one.brandFull('ar'), two.brandFull('ar'), two.brandFull('en'), ar.brandFull('en')]);
  });
  await check('dictionaries: {brand} → short name, {brandFull} → full name ("Marsa" in both), in the current language', () => {
    const w = page(null, 'en'), I = w.MarsaI18n;
    I.register('zz', { ar: { a: '{brand} | x', b: '{brandFull}. y' }, en: { a: '{brand} | x', b: '{brandFull}. y' } });
    const en = [I.t('zz.a'), I.t('zz.b')];
    I.setLang('ar', { persist: false });
    const ar = [I.t('zz.a'), I.t('zz.b')];
    return (en[0] === EN + ' | x' && en[1] === FULL_EN + '. y' && ar[0] === AR + ' | x' && ar[1] === FULL_AR + '. y') || J([en, ar]);
  });
  await check('[data-brand] / [data-brand="full"]: filled by language with dir="auto" (never forced ltr), refilled on setLang', () => {
    const w = page('<!DOCTYPE html><html lang="ar" dir="rtl" data-i18n-page><body><span id="s" data-brand>x</span><b id="f" data-brand="full">x</b></body></html>');
    const I = w.MarsaI18n, d = w.document;
    I.apply(d);
    const ar = [d.getElementById('s').textContent, d.getElementById('f').textContent, d.getElementById('s').getAttribute('dir'), d.getElementById('f').getAttribute('dir')];
    I.setLang('en', { persist: false });
    const en = [d.getElementById('s').textContent, d.getElementById('f').textContent, d.getElementById('s').getAttribute('dir')];
    return (ar[0] === AR && ar[1] === FULL_AR && ar[2] === 'auto' && ar[3] === 'auto' && en[0] === EN && en[1] === FULL_EN && en[2] === 'auto') || J([ar, en]);
  });
  await check("i18n.js no longer sets dir 'ltr' on [data-brand]; home.css no longer forces [data-brand] left-to-right", () => {
    const js = rd('assets/js/i18n.js'), css = rd('assets/css/pages/home.css');
    const rule = (css.match(/\[data-brand\]\s*\{[^}]*\}/g) || []).join(' ');
    return (!/setAttribute\('dir', 'ltr'\)/.test(js) && /setAttribute\('dir', 'auto'\)/.test(js) && !/direction:\s*ltr/.test(rule)) || rule;
  });
  await check('home.js fills [data-brand="full"] with the full name and the title from metaTitle {brandFull}', () => {
    const js = rd('assets/js/home.js'), H = dictOf('assets/i18n/home.js').home;
    return (/data-brand'\) === 'full' \? full : name/.test(js) && /\{brandFull\}/.test(H.ar.metaTitle) && /\{brandFull\}/.test(H.en.metaTitle)) || 'home.js';
  });
  await check('main.js / site-profile.js do not cache a one-language brand at load time', () => {
    const m = rd('assets/js/main.js'), s = rd('assets/js/site-profile.js');
    return (/I18N\.brand\('ar'\)/.test(m) && !/var BRAND = /.test(s) && /function brandForms\(\)/.test(s)) || 'cached';
  });
  await check('config.js is not edited by this change; the examples document platformNameAr as a comment only, default "Marsa", no «مرساة»', () =>
    (/\/\/ platformNameAr: 'Marsa'/.test(rd('assets/js/config.example.js')) && !rd('assets/js/config.example.js').includes(GONE_AR)
      && !rd('assets/js/config.production.example.js').includes(GONE_AR) && /platformNameAr/.test(rd('assets/js/config.production.example.js'))
      && !/^\s*platformNameAr:/m.test(rd('assets/js/config.production.example.js'))) || 'examples');

  section('(b) static fallbacks and manifest');
  await check('no «مرساة» (nor «مرساة — Marsa» / "Marsa (مرساة)") left in the ' + PAGES.length + ' pages, offline.html included', () => {
    const bad = PAGES.filter(f => { const h = rd(f); return h.includes(GONE_AR) || h.includes(GONE_FULL_AR) || h.includes(GONE_FULL_EN); });
    return bad.length === 0 || bad.join(', ');
  });
  await check('no doubled «Marsa — Marsa» / "Marsa (Marsa)" and no «البحر الأزرق — Blue Sea» as the brand in any page', () => {
    const bad = PAGES.filter(f => /Marsa — Marsa|Marsa \(Marsa\)|البحر الأزرق — Blue Sea|Blue Sea \(البحر الأزرق\)/.test(rd(f)));
    return bad.length === 0 || bad.join(', ');
  });
  await check('the page titles that carry the platform name carry "Marsa" («… | Marsa» / «Marsa — …» / «Marsa | …»; office pages: swapped at run time)', () => {
    const titles = PAGES.map(f => [f, (rd(f).match(/<title>([^<]*)<\/title>/) || [])[1] || '']).filter(x => /[|]|Marsa/.test(x[1]));
    const bad = titles.filter(x => !/\| Marsa$|^Marsa (—|\|) /.test(x[1])).map(x => x[0]);
    if (titles.length < 14) return 'only ' + titles.length + ' branded titles';
    return bad.length === 0 || bad.join(', ');
  });
  await check('index.html: "Marsa" in <title>, og:site_name, og:title, the logo and the footer ©', () => {
    const h = rd('index.html');
    return (h.includes('<title>' + FULL_AR + ' | ') && h.includes('og:site_name" content="' + FULL_AR + '"') && h.includes('og:title" content="' + FULL_AR + ' | ')
      && h.includes('<b data-brand="full">' + FULL_AR + '</b>') && h.includes('<span data-brand="full">' + FULL_AR + '</span> — <span data-i18n="home.footRights">')) || 'index';
  });
  await check('footer.rights uses {brandFull} (ar + en)', () => {
    const js = rd('assets/js/i18n.js');
    return (/rights: '\{brandFull\}\. جميع الحقوق محفوظة\.'/.test(js) && /rights: '\{brandFull\}\. All rights reserved\.'/.test(js)) || 'rights';
  });
  await check('manifest.json: name starts with "Marsa", short_name "Marsa", no «مرساة», no «بيئة تجريبية», no old name', () => {
    const m = JSON.parse(rd('manifest.json')), all = JSON.stringify(m);
    return (/^Marsa\b/.test(m.name) && !/^Marsa — Marsa/.test(m.name) && m.short_name === 'Marsa' && !/تجريبية/.test(m.description)
      && !all.includes(GONE_AR) && !all.includes(OLD_AR) && !all.includes(OLD_EN)) || J([m.name, m.short_name]);
  });
  await check('logo: assets/img/logo-marsa.svg (same 174x48 box) used by the pages and precached; logo-bluesea.svg kept, unreferenced', () => {
    const svg = rd('assets/img/logo-marsa.svg'), sw = rd('sw.js');
    const uses = PAGES.filter(f => /logo-bluesea\.svg/.test(rd(f)));
    const marsa = PAGES.filter(f => /logo-marsa\.svg/.test(rd(f)));
    return (fs.existsSync(path.join(ROOT, 'assets/img/logo-bluesea.svg')) && /viewBox="0 0 174 48"/.test(svg) && svg.includes('>' + EN + '<') && !/[\u0600-\u06FF]/.test(svg)
      && uses.length === 0 && marsa.length > 10 && sw.includes("'assets/img/logo-marsa.svg'") && !sw.includes("'assets/img/logo-bluesea.svg'")) || J([uses, marsa.length]);
  });
  await check('the old platform name «البحر الأزرق» / "Blue Sea" is gone from every page, manifest and sw.js (outside the version history)', () => {
    const bad = PAGES.filter(f => rd(f).includes(OLD_AR) || rd(f).includes(OLD_EN));
    const sw = rd('sw.js').split('\n').filter(l => !/^var VERSION = /.test(l)).join('\n');
    if (sw.includes(OLD_AR) || sw.includes(OLD_EN)) bad.push('sw.js');
    return bad.length === 0 || bad.join(', ');
  });

  section('(c) office pages: every form of the platform name becomes the office name');
  await check('site-profile.js: swapped texts and titles with "Marsa" and the earlier Arabic / bilingual forms (cached pages)', () => {
    const js = rd('assets/js/site-profile.js');
    const I = page().MarsaI18n;
    const run = (title, text, aria) => {
      const el = { attrs: { 'data-site-swap': '', 'aria-label': aria }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
        setAttribute(k, v) { this.attrs[k] = String(v); }, hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
        querySelectorAll: () => [], textNode: { nodeValue: text } };
      const doc = { readyState: 'complete', body: { style: { setProperty() {} } }, title,
        querySelectorAll: s => (s === '[data-site-swap]' ? [el] : []),
        createTreeWalker: e => { let done = false; return { nextNode: () => (done ? null : (done = true, e.textNode)) }; } };
      const store = { marsa_site_profile: JSON.stringify({ name_ar: 'مكتب أ' }) };
      const ctx = { document: doc, NodeFilter: { SHOW_TEXT: 4 },
        window: { addEventListener() {}, MarsaI18n: I, MarsaApi: { isOnline: () => true, siteProfile: () => ({ then() {} }) } },
        localStorage: { getItem: k => store[k] || null, setItem() {}, removeItem() {} }, JSON, Math, parseInt };
      ctx.window.document = doc;
      vm.runInNewContext(js, ctx);
      return [doc.title, el.textNode.nodeValue, el.attrs['aria-label']];
    };
    const a = run('من نحن | ' + AR, 'فريق ' + AR + ' جاهز', 'خريطة فروع ' + GONE_AR);
    const b = run(GONE_AR + ' — تخليص جمركي', 'منصة ' + GONE_FULL_AR + ' هنا', 'خريطة ' + EN);
    const c = run(GONE_FULL_AR + ' — تخليص جمركي', 'x ' + GONE_FULL_EN + ' y', 'z');
    return (a[0] === 'من نحن | مكتب أ' && a[1] === 'فريق مكتب أ جاهز' && a[2] === 'خريطة فروع مكتب أ'
      && b[0] === 'مكتب أ — تخليص جمركي' && b[1] === 'منصة مكتب أ هنا' && b[2] === 'خريطة مكتب أ'
      && c[0] === 'مكتب أ — تخليص جمركي' && c[1] === 'x مكتب أ y') || J([a, b, c]);
  });

  section('(d) plans copy: price on request, no monthly-price promise');
  const H = dictOf('assets/i18n/home.js').home;
  await check('home.js dictionary: the same keys in ar and en', () => {
    const ka = Object.keys(H.ar).sort(), ke = Object.keys(H.en).sort();
    return J(ka) === J(ke) || J(ka.filter(k => !ke.includes(k)).concat(ke.filter(k => !ka.includes(k))));
  });
  await check('priceLead / priceNote / metaDesc: no «أسعار شهرية» / «باقات شهرية» / "Monthly prices" / "Monthly plans"', () => {
    const v = [H.ar.priceLead, H.ar.priceNote, H.ar.metaDesc, H.en.priceLead, H.en.priceNote, H.en.metaDesc].join(' | ');
    return !/أسعار شهرية|باقات شهرية|Monthly prices|Monthly plans|Prices exclude|الأسعار غير شاملة/.test(v) || v;
  });
  await check('«السعر عند الطلب» kept (onRequest ar + en) and used by home.js when no price is set', () =>
    (H.ar.onRequest === 'السعر عند الطلب' && H.en.onRequest === 'Price on request' && /onRequest/.test(rd('assets/js/home.js'))) || J([H.ar.onRequest, H.en.onRequest]));
  await check('index.html static fallbacks equal the Arabic dictionary (priceLead, priceNote, navPricing, metaDesc)', () => {
    const h = rd('index.html');
    return (h.includes('data-i18n="home.priceLead">' + H.ar.priceLead + '<') && h.includes('data-i18n="home.priceNote">' + H.ar.priceNote + '<')
      && h.includes('data-i18n="home.navPricing">' + H.ar.navPricing + '<') && h.includes('content="' + H.ar.metaDesc + '"') && H.ar.navPricing === 'الباقات') || 'fallbacks';
  });

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
