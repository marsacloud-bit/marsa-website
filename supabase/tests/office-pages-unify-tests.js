#!/usr/bin/env node
/*
  Office pages in one design (owner review, 26 Nov 2026). LOCAL TESTS ONLY, static + jsdom (no browser, no network).
  Covers:
    (a) services / request / tracking / calculator carry the office-site chrome of about.html: .site-v2, site-v2.css,
        the same header menu / drawer / footer links, the dates strip, the full office profile (no data-site-contact-only),
        no staff tool (bulk upload / OCR / staff panel) in the public menu, no platform name as the office name in the
        page texts or in request.js / tracking.js, and every element id the page JS looks up still in the page;
    (b) services.html follows the site-ports.js contract: [data-site-ports] list, the fixed port names hidden online
        ([data-site-ports-static]), the section hidden when the office chose no port (jsdom run of site-ports.js);
    (c) tracking: the home box no longer promises a search by B/L or container number and offers the client sign-in;
        tracking.html explains where the code comes from, offers the client sign-in, still looks up reference + token;
        the new texts exist in Arabic and English.
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/office-pages-unify-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', '..');
const QUIET = process.argv.includes('--quiet');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let nPass = 0, nFail = 0; const fails = [];
async function check(name, fn) {
  let r; try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.message || e); }
  if (r === true) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
  else { nFail++; fails.push(name + ' — ' + r); console.log('FAIL  ' + name + '\n        ' + r); }
}
function section(t) { console.log('\n== ' + t); }
const J = x => JSON.stringify(x);

const PAGES = ['services', 'request', 'tracking', 'calculator'];
const JS = { services: 'services', request: 'request', tracking: 'tracking', calculator: 'calculator' };
const between = (h, a, b) => { const i = h.indexOf(a), j = h.indexOf(b, i); return i < 0 || j < 0 ? '' : h.slice(i, j); };
const header = h => between(h, '<!-- ============ HEADER ============ -->', '<!-- ============ /HEADER ============ -->');
const footer = h => between(h, '<!-- ============ FOOTER ============ -->', '<!-- ============ /FOOTER ============ -->');
const mainOf = h => between(h, '<main id="main">', '</main>');
const hrefs = s => [...s.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
const STAFF = /bulk-upload\.html|ocr\.html|admin\.html|help\.html/;

function dictOf(file) {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; }, t: k => k }, addEventListener() {} }, document: { title: '' } };
  ctx.window.window = ctx.window;
  vm.runInNewContext(rd(file), ctx);
  return out;
}
// assets/js/i18n.js registers its shared dictionaries itself: run it in jsdom and read the keys back
function sharedI18n() {
  const dom = new JSDOM('<!DOCTYPE html><html data-i18n-page><body></body></html>', { url: 'https://office.test/', runScripts: 'outside-only' });
  dom.window.eval(rd('assets/js/i18n.js'));
  return dom.window;
}

async function secChrome() {
  section('(a) office-site chrome on the four pages');
  const about = rd('about.html');
  for (const p of PAGES) {
    const h = rd(p + '.html');
    await check(p + '.html: .site-v2 body, site-v2.css after the page css, the whole office profile (not contacts only)', () => {
      const body = new RegExp('<body data-page="' + p + '" class="site-v2">').test(h);
      const css = h.indexOf('assets/css/site-v2.css') > h.indexOf('assets/css/pages/' + p + '.css') && h.indexOf('assets/css/pages/' + p + '.css') > 0;
      return (body && css && !/data-site-contact-only/.test(h)) || J({ body, css });
    });
    await check(p + '.html: the header menu, drawer and footer of about.html (same links), with the dates strip', () => {
      const same = J(hrefs(header(h))) === J(hrefs(header(about))) && J(hrefs(footer(h))) === J(hrefs(footer(about)));
      return (same && /data-site-dates/.test(header(h)) && /data-date-hijri/.test(header(h))) || J([hrefs(header(h)), hrefs(footer(h))]);
    });
    await check(p + '.html: no staff tool in the public menu, drawer or footer', () => {
      const bad = hrefs(header(h)).concat(hrefs(footer(h))).filter(u => STAFF.test(u));
      return bad.length === 0 || J(bad);
    });
    await check(p + '.html: no platform name as the office name in the page texts ([data-brand] / «فريق مرساة»)', () =>
      (!/data-brand/.test(mainOf(h)) && !/فريق (مرساة|Marsa|Blue Sea|البحر الأزرق|مرسى)|من (Marsa|Blue Sea)|مرسى/.test(mainOf(h))) || 'platform name in the page');
    await check(p + '.html: every element id ' + JS[p] + '.js looks up is still in the page (or built by the script)', () => {
      const s = rd('assets/js/' + JS[p] + '.js');
      const ids = new Set();
      for (const re of [/getElementById\('([\w-]+)'\)/g, /\$\('([\w-]+)'\)/g, /\(\s*'#([\w-]+)[ '.\[]/g])
        for (const m of s.matchAll(re)) ids.add(m[1]);
      const built = i => s.includes('id="' + i + '"') || s.includes(".id = '" + i + "'");   // created by the script itself
      const miss = [...ids].filter(i => !h.includes('id="' + i + '"') && !built(i));
      return miss.length === 0 || 'missing: ' + miss.join(', ');
    });
    await check(p + '.html: scripts in order (i18n, main, supa, page JS, site-profile last)', () => {
      const at = f => h.indexOf('<script src="assets/js/' + f + '"');
      return (at('i18n.js') > 0 && at('i18n.js') < at('main.js') && at('main.js') < at('supa.js') && at('supa.js') < at(JS[p] + '.js')
        && at(JS[p] + '.js') < at('site-profile.js')) || J([at('i18n.js'), at('main.js'), at('supa.js'), at(JS[p] + '.js'), at('site-profile.js')]);
    });
  }
  await check('request.js / tracking.js: the texts say «فريقنا», no platform name (BRAND) left in the visitor texts', () => {
    const r = rd('assets/js/request.js'), t = rd('assets/js/tracking.js');
    return (!/BRAND/.test(r) && !/BRAND/.test(t) && /يحدده فريقنا/.test(r) && /سيراجع فريقنا طلبك/.test(t)) || 'brand';
  });
  await check('request.html / services.html: the bulk-upload (staff tool) callouts hidden, kept in the markup', () => {
    const rq = rd('request.html'), sv = rd('services.html');
    return (/<div class="alert bulk-callout mb-3" role="note" hidden>/.test(rq) && /id="bulk" aria-labelledby="bulk-title" hidden>/.test(sv)
      && /href="#bulk" hidden/.test(sv)) || 'bulk';
  });
  await check('services.html: the calculator links hidden (sections-decisions #48), kept', () => {
    const sv = rd('services.html');
    const links = [...sv.matchAll(/<a [^>]*href="calculator\.html"[^>]*>/g)].map(m => m[0]);
    return (links.length >= 3 && links.every(a => / hidden/.test(a) || /data-i18n="nav\.calculatorFull"/.test(a))) || J(links);
  });
}

function runPorts(answer, online) {
  const h = rd('services.html');
  const dom = new JSDOM(h, { url: 'https://office.test/services.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.MarsaI18n = { lang: () => 'ar' };
  w.MarsaApi = { isOnline: () => online, siteServedPorts: () => Promise.resolve(answer) };
  w.eval(rd('assets/js/site-ports.js'));
  return new Promise(res => setTimeout(() => res(w.document), 20));
}

async function secPorts() {
  section('(b) services.html: the site-ports.js contract');
  const sv = rd('services.html');
  await check('services.html: a [data-site-ports] list in its own hidden section, site-ports.js after supa.js', () =>
    (/<section class="hm-block hm-alt" id="ports" aria-labelledby="ports-title" hidden>/.test(sv) && /<ul class="hm-ports" data-site-ports /.test(sv)
      && sv.indexOf('<script src="assets/js/supa.js"') < sv.indexOf('<script src="assets/js/site-ports.js"')) || 'markup');
  await check('services.html: every fixed port name in the service cards is a [data-site-ports-static] example', () => {
    const m = mainOf(sv).replace(/<section class="hm-block hm-alt" id="ports"[\s\S]*?<\/section>/, '');
    const NAMES = /ميناء جدة|الدمام|الجبيل|رابغ|الميناء الجاف|مطار الملك|مطاري|مطارا الرياض|البطحاء|سلوى/;
    // drop the static examples, then no named port may be left
    const rest = m.replace(/<(li|span)[^>]*data-site-ports-static[^>]*>[\s\S]*?<\/\1>/g, '');
    const left = rest.split('\n').filter(l => NAMES.test(l));
    return left.length === 0 || J(left.map(l => l.trim().slice(0, 90)));
  });
  await check('online, the office chose two ports: the list shows them, the examples are hidden', async () => {
    const d = await runPorts({ data: [{ code: 'SAJED', kind: 'sea', name_ar: 'ميناء أ' }, { code: 'SARUH', kind: 'air', name_ar: 'مطار ب' }] }, true);
    const items = [...d.querySelectorAll('[data-site-ports] li')].map(li => li.textContent);
    const st = [...d.querySelectorAll('[data-site-ports-static]')];
    return (J(items) === J(['ميناء أ', 'مطار ب']) && !d.getElementById('ports').hidden && st.length >= 6 && st.every(e => e.hidden)) || J({ items, st: st.map(e => e.hidden) });
  });
  await check('online, no port chosen: the ports section stays hidden, the examples too', async () => {
    const d = await runPorts({ data: [] }, true);
    return (d.getElementById('ports').hidden && [...d.querySelectorAll('[data-site-ports-static]')].every(e => e.hidden)) || 'shown';
  });
  await check('demo (no database): the example list and the example port names are shown', async () => {
    const d = await runPorts(null, false);
    return (!d.getElementById('ports').hidden && d.querySelectorAll('[data-site-ports] li').length === 5
      && [...d.querySelectorAll('[data-site-ports-static]')].every(e => !e.hidden)) || 'demo';
  });
}

async function secTracking() {
  section('(c) tracking: an honest promise, the client sign-in, reference + token kept');
  const of = rd('office.html'), tr = rd('tracking.html'), tj = rd('assets/js/tracking.js');
  const idx = dictOf('assets/i18n/index.js').index;
  await check('office.html: the tracking box no longer promises B/L / container search; it offers the client sign-in', () => {
    const box = between(of, '<form class="hm-track"', '</form>');
    return (!/البوليصة|الحاوية|TSTU/.test(box) && /href="login\.html#client"/.test(box) && /data-i18n="index\.v2_track_login"/.test(box)
      && /action="tracking\.html"/.test(box)) || box.slice(0, 200);
  });
  await check('i18n/index.js: the tracking hint (ar + en) names the reference from the office, not B/L / container; the sign-in text', () =>
    (idx && !/البوليصة|الحاوية/.test(idx.ar.v2_track_hint) && !/bill of lading|container/i.test(idx.en.v2_track_hint)
      && /المرجع/.test(idx.ar.v2_track_hint) && !!idx.ar.v2_track_login && !!idx.en.v2_track_login) || J(idx && [idx.ar.v2_track_hint, idx.en.v2_track_hint]));
  await check('tracking.html: online box explains where the code comes from, with the client sign-in; no «64 حرفًا» wording', () => {
    const box = between(tr, '<div class="track-howto"', '<div class="track-samples"');
    return (/data-show-mode="online" hidden/.test(box) && /href="login\.html#client"/.test(box) && /data-i18n="site\.trackHowText"/.test(box)
      && !/64 حرفًا/.test(tr)) || 'box';
  });
  await check('tracking.js: the online lookup is still reference + 64-hex token (publicTrack), the token never from the URL', () =>
    (/API\.publicTrack\(q, tok\)/.test(tj) && /\^\[0-9a-f\]\{64\}\$/.test(tj) && /prefill the reference only/.test(tj)) || 'lookup');
  await check('no public lookup by B/L or container added (supa.js publicTrack takes reference + token only)', () => {
    const s = rd('assets/js/supa.js');
    const m = s.match(/function publicTrack\(([^)]*)\)/);
    return (m && m[1].split(',').length === 2) || (m ? m[1] : 'no publicTrack');
  });
  await check('i18n.js «site» texts in Arabic and English; «site» is a shared namespace (not a page dictionary)', () => {
    const w = sharedI18n(), I = w.MarsaI18n;
    const keys = ['portsTitle', 'portsSub', 'port1', 'port2', 'port3', 'port4', 'port5', 'trackHintOnline', 'trackTokenError',
      'trackHowTitle', 'trackHowText', 'trackLogin', 'trackContact'];
    const miss = keys.filter(k => !I.has('site.' + k));
    const en = keys.filter(k => { I.setLang('en', { persist: false }); const v = I.t('site.' + k); I.setLang('ar', { persist: false }); return v === I.t('site.' + k); });
    return (miss.length === 0 && en.length === 0 && I.hasPageDict() === false && /site: 1, stage: 1 \}/.test(rd('assets/js/i18n.js'))) || J({ miss, en, page: I.hasPageDict() });
  });
}

(async () => {
  await secChrome();
  await secPorts();
  await secTracking();
  console.log('\n' + '-'.repeat(70));
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
