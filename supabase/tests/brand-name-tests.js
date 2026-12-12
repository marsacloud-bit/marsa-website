#!/usr/bin/env node
/*
  Owner decisions 2026-12-12 (WP-A) — the public name «البحر الأزرق — Blue Sea» and the plans copy. LOCAL TESTS ONLY
  (jsdom + node:vm), no network, no database.
  Covers:
    (a) assets/js/i18n.js: brand() short name by language, brandFull() bilingual, {brandFull} in dictionaries,
        [data-brand] / [data-brand="full"] filled with dir="auto" (an Arabic name must not be forced left-to-right),
        refilled on a language switch;
    (b) the static HTML fallbacks: no English-only platform name left in the pages' text / titles / alts; the bilingual
        name in the home page's title, logo and footer; manifest.json;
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

const AR = 'البحر الأزرق', EN = 'Blue Sea', FULL_AR = 'البحر الأزرق — Blue Sea', FULL_EN = 'Blue Sea (البحر الأزرق)';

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
  await check('brand(): «البحر الأزرق» in Arabic, "Blue Sea" in English; brandFull(): both names; slug still bluesea', () => {
    const a = page().MarsaI18n, e = page(null, 'en').MarsaI18n;
    return (a.brand() === AR && e.brand() === EN && a.brandFull() === FULL_AR && e.brandFull() === FULL_EN
      && a.brand('en') === EN && e.brand('ar') === AR && a.brandSlug() === 'bluesea' && e.brandSlug() === 'bluesea')
      || J([a.brand(), e.brand(), a.brandFull(), e.brandFull()]);
  });
  await check('dictionaries: {brand} → short name, {brandFull} → bilingual name, in the current language', () => {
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
  await check('home.js fills [data-brand="full"] with the bilingual name and the title from metaTitle {brandFull}', () => {
    const js = rd('assets/js/home.js'), H = dictOf('assets/i18n/home.js').home;
    return (/data-brand'\) === 'full' \? full : name/.test(js) && /\{brandFull\}/.test(H.ar.metaTitle) && /\{brandFull\}/.test(H.en.metaTitle)) || 'home.js';
  });
  await check('main.js / site-profile.js do not cache a one-language brand at load time', () => {
    const m = rd('assets/js/main.js'), s = rd('assets/js/site-profile.js');
    return (/I18N\.brand\('ar'\)/.test(m) && !/var BRAND = /.test(s) && /function brandForms\(\)/.test(s)) || 'cached';
  });
  await check('config.js is not edited by this change; the examples document platformNameAr as a comment only', () =>
    (/\/\/ platformNameAr: 'البحر الأزرق'/.test(rd('assets/js/config.example.js')) && /platformNameAr/.test(rd('assets/js/config.production.example.js'))
      && !/^\s*platformNameAr:/m.test(rd('assets/js/config.production.example.js'))) || 'examples');

  section('(b) static fallbacks and manifest');
  await check('no English-only «Blue Sea» left in the ' + PAGES.length + ' pages (outside the bilingual name and script fallbacks)', () => {
    const bad = [];
    PAGES.forEach(f => {
      const h = rd(f).replace(/<script[\s\S]*?<\/script>/g, '').split(FULL_AR).join('');
      if (/Blue Sea/.test(h)) bad.push(f);
    });
    return bad.length === 0 || bad.join(', ');
  });
  await check('no «| Blue Sea</title>», no «>Blue Sea<» and no doubled «البحر الأزرق — البحر الأزرق» in any page', () => {
    const bad = PAGES.filter(f => /\| Blue Sea<\/title>|>Blue Sea<|البحر الأزرق — البحر الأزرق/.test(rd(f)));
    return bad.length === 0 || bad.join(', ');
  });
  await check('index.html: the bilingual name in <title>, og:site_name, og:title, the logo and the footer ©', () => {
    const h = rd('index.html');
    return (h.includes('<title>' + FULL_AR + ' | ') && h.includes('og:site_name" content="' + FULL_AR + '"') && h.includes('og:title" content="' + FULL_AR + ' | ')
      && h.includes('<b data-brand="full">' + FULL_AR + '</b>') && h.includes('<span data-brand="full">' + FULL_AR + '</span> — <span data-i18n="home.footRights">')) || 'index';
  });
  await check('footer.rights uses {brandFull} (ar + en)', () => {
    const js = rd('assets/js/i18n.js');
    return (/rights: '\{brandFull\}\. جميع الحقوق محفوظة\.'/.test(js) && /rights: '\{brandFull\}\. All rights reserved\.'/.test(js)) || 'rights';
  });
  await check('manifest.json: name carries «البحر الأزرق — Blue Sea», short_name «البحر الأزرق», no «بيئة تجريبية»', () => {
    const m = JSON.parse(rd('manifest.json'));
    return (m.name.indexOf(FULL_AR) === 0 && m.short_name === AR && !/تجريبية/.test(m.description) && !/Blue Sea/.test(m.description)) || J(m.name);
  });
  await check('the logo SVG is left as is (a bilingual logo is the owner\'s design decision)', () =>
    fs.existsSync(path.join(ROOT, 'assets/img/logo-bluesea.svg')) || 'logo');

  section('(c) office pages: every form of the platform name becomes the office name');
  await check('site-profile.js: swapped texts and titles with the Arabic, English and bilingual names', () => {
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
    const a = run('من نحن | ' + AR, 'فريق ' + AR + ' جاهز', 'خريطة فروع ' + AR);
    const b = run(AR + ' — تخليص جمركي', 'منصة ' + FULL_AR + ' هنا', 'خريطة ' + EN);
    const c = run(FULL_AR + ' — تخليص جمركي', 'x ' + FULL_EN + ' y', 'z');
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
