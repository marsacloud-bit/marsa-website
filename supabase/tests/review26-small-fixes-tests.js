#!/usr/bin/env node
/*
  Owner review 26 Nov 2026 — small fixes. LOCAL TESTS ONLY (jsdom + PGlite in memory), no network.
  Covers:
    (a) the empty-container return proof wording: a gate-out / delivery EIR is not proof; the proof is the receipt issued
        when the EMPTY container is received at the yard (return EIR) — ar + en, no old contradictory wording left;
    (b) 404.html: office-site chrome, absolute paths only, its dictionary (ar + en), ErrorDocument in both .htaccess files;
    (c) download file names start with MarsaI18n.brandSlug() (one platform-name source); the Daftra subdomain example
        is neutral;
    (d) no old platform name in the staff-visible Edge Function messages; migration 20261216005100 rewrites the stored
        labels (run twice on PGlite: idempotent, a hand-edited label is kept);
    (e) the user guide names the current sign-in tiers and side-menu groups (from the live dictionaries).
  usage: NODE_PATH=<deps>/node_modules node supabase/tests/review26-small-fixes-tests.js [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const { PGlite } = require('@electric-sql/pglite');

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

// the dictionaries as data (each file registers through MarsaI18n.register)
function dictOf(file) {
  const out = {};
  const ctx = { window: { MarsaI18n: { register: (ns, d) => { out[ns] = d; }, t: k => k }, addEventListener() {} }, document: { title: '' } };
  ctx.window.window = ctx.window;
  vm.runInNewContext(rd(file), ctx);
  return out;
}

function page(cfg) {
  const dom = new JSDOM('<!DOCTYPE html><html lang="ar" dir="rtl" data-i18n-page><head></head><body></body></html>',
    { url: 'https://office.test/x/y/missing', runScripts: 'outside-only' });
  const w = dom.window;
  if (cfg) w.MARSA_CONFIG = cfg;
  w.eval(rd('assets/js/i18n.js'));
  return w;
}

(async function main() {
  section('(a) empty-container return proof wording');
  const appt = dictOf('assets/i18n/appt.js'), ops = dictOf('assets/i18n/ops.js');
  const apptNs = Object.keys(appt)[0], opsNs = Object.keys(ops)[0];
  const A = appt[apptNs], O = ops[opsNs];
  await check('appt.js: the proof file is the receipt from the yard (return EIR); the gate-out EIR / «Kindly accept» is not proof (ar + en)', () =>
    (/إيصال استلام الحاوية الفارغة في الساحة \(EIR الإرجاع\)/.test(A.ar.er_file) && /EIR الخروج من الميناء/.test(A.ar.er_file_hint) && /Kindly accept/.test(A.ar.er_file_hint)
      && /\(return EIR\)/.test(A.en.er_file) && /gate-out EIR/.test(A.en.er_file_hint) && /Kindly accept/.test(A.en.er_file_hint)
      && /EIR الإرجاع/.test(A.ar.co_note) && /EIR الخروج من الميناء ليس إثباتًا/.test(A.ar.co_note) && /return EIR/.test(A.en.co_note) && /gate-out EIR/.test(A.en.co_note)
      && /EIR الإرجاع/.test(A.ar.rd_carrier) && /return EIR/.test(A.en.rd_carrier)) || J([A.ar.er_file, A.ar.co_note, A.en.er_file]));
  await check('ops.js: the delivery EIR label says it is not proof; the return receipt label names the return EIR (ar + en)', () =>
    (/ليس إثباتًا/.test(O.ar.doc_container_delivery_eir) && /EIR الإرجاع/.test(O.ar.doc_empty_return_receipt)
      && /not proof/.test(O.en.doc_container_delivery_eir) && /return EIR/.test(O.en.doc_empty_return_receipt)) || J([O.ar.doc_container_delivery_eir, O.en.doc_empty_return_receipt]));
  await check('no contradictory wording left in the screens («إيصال إعادة الفارغ (EIR)», «إيصال التسليم (EIR)», "Empty-return receipt file (EIR)")', () => {
    const files = ['assets/i18n/appt.js', 'assets/i18n/ops.js', 'assets/js/admin.js', 'assets/js/ops/tx-sections.js', 'assets/js/ops/tx-legacy.js',
      'assets/js/i18n.js', 'assets/js/supa.js', 'assets/i18n/portal.js'];
    const bad = /إيصال إعادة الفارغ \(EIR\)|إيصال التسليم \(EIR\)|Empty-return receipt file \(EIR\)|not an empty-return receipt \(EIR\)|إيصال إعادة فارغ \(EIR\)|carrier’s empty-return receipt/;
    const hit = files.filter(f => bad.test(rd(f)));
    return hit.length === 0 || hit.join(', ');
  });

  section('(b) 404.html');
  const nf = rd('404.html');
  await check('404.html: absolute paths only (it is served for any missing path depth)', () => {
    const rel = nf.match(/\s(?:href|src)="(?!\/|https?:|#|mailto:|tel:)[^"]*"/g) || [];
    return rel.length === 0 || rel.join(' ');
  });
  await check('404.html: office-site chrome (site-v2 + site-profile.js), buttons to /office.html and /index.html, noindex, i18n page', () =>
    (/<body data-page="notfound" class="site-v2">/.test(nf) && /src="\/assets\/js\/site-profile\.js"/.test(nf) && /src="\/assets\/i18n\/notfound\.js"/.test(nf)
      && /href="\/office\.html" data-i18n="nf\.officeHome"/.test(nf) && /href="\/index\.html" data-i18n="nf\.platformHome"/.test(nf)
      && /<meta name="robots" content="noindex">/.test(nf) && !/assets\/i18n\/index\.js/.test(nf) && /<html [^>]*data-i18n-page/.test(nf) && /data-site-phone/.test(nf)) || 'markup');
  await check('404.html: script order config → i18n → main → supa → dictionary → site-profile (CONTRIBUTING §4)', () => {
    const order = ['/assets/js/config.js', '/assets/js/i18n.js', '/assets/js/main.js', '/assets/js/supa.js', '/assets/i18n/notfound.js', '/assets/js/site-profile.js'];
    const pos = order.map(s => nf.indexOf('src="' + s + '"'));
    return pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])) || J(pos);
  });
  const NF = dictOf('assets/i18n/notfound.js').nf;
  await check('notfound.js: the same keys in ar and en; the platform name only as {brand}', () => {
    const ka = Object.keys(NF.ar).sort(), ke = Object.keys(NF.en).sort();
    return (J(ka) === J(ke) && /\{brand\}/.test(NF.ar.platformHome) && /\{brand\}/.test(NF.en.platformHome)
      && !/Blue Sea|مرسى|مرساة|\bMarsa\b|MARSA/.test(rd('assets/i18n/notfound.js'))) || J([ka, ke]);
  });
  await check('404.html in English: the dictionary texts, the platform name from MarsaI18n.brand()', () => {
    const dom = new JSDOM(nf, { url: 'https://office.test/a/b/c', runScripts: 'outside-only' });
    const w = dom.window;
    w.localStorage.setItem('marsa_lang', 'en');
    w.eval(rd('assets/js/i18n.js')); w.eval(rd('assets/i18n/notfound.js'));
    w.MarsaI18n.apply(w.document);   // jsdom is still 'loading': the DOMContentLoaded pass, by hand
    const d = w.document;
    return (d.querySelector('h1').textContent === 'Page not found' && d.querySelector('[data-i18n="nf.platformHome"]').textContent === w.MarsaI18n.brand() + ' platform page'
      && d.documentElement.getAttribute('dir') === 'ltr' && d.title === 'Page not found | ' + w.MarsaI18n.brand()
      && d.querySelector('[data-i18n="nf.footClients"]').textContent === 'For clients') || J([d.querySelector('h1').textContent, d.title]);
  });
  await check('ErrorDocument 404 /404.html in deploy/htaccess.production and its in-place copy; 404.html kept out of search engines', () =>
    ['deploy/htaccess.production', 'deploy/convert/htaccess.production-inplace'].every(f => {
      const h = rd(f); return /^ErrorDocument 404 \/404\.html$/m.test(h) && /offline\|404\)\\\.html\$/.test(h);
    }) || 'htaccess');
  await check('sw.js does not precache 404.html (not a cached page)', () => !/'404\.html'/.test(rd('sw.js')));

  section('(c) download file names from the platform-name slug');
  await check('MarsaI18n.brand()/brandFull()/brandSlug(): "Marsa" in ar and en, brandFull() "Marsa" (no «X — X»; owner 2026-12-14, later); marsa slug; MARSA_CONFIG.platformSlug / platformName / platformNameAr win', () => {
    const a = page().MarsaI18n, b = page({ platformSlug: 'Acme-1' }).MarsaI18n, c = page({ platformName: 'Port Ease' }).MarsaI18n, d = page({ platformName: 'مرفأ' }).MarsaI18n;
    const e = page({ platformName: 'Port Ease', platformNameAr: 'الميناء' }).MarsaI18n;
    return (a.brand() === 'Marsa' && a.brand('ar') === 'Marsa' && a.brand('en') === 'Marsa'
      && a.brandFull('ar') === 'Marsa' && a.brandFull('en') === 'Marsa'
      && a.brandSlug() === 'marsa' && b.brandSlug() === 'acme1' && c.brandSlug() === 'portease' && c.brand('en') === 'Port Ease' && d.brandSlug() === 'file'
      && e.brand('ar') === 'الميناء' && e.brandFull('ar') === 'الميناء — Port Ease' && e.brandFull('en') === 'Port Ease (الميناء)' && e.brandSlug() === 'portease'
      && c.brand('ar') === 'Port Ease' && c.brandFull('ar') === 'Port Ease')
      || J([a.brand(), a.brandFull('en'), a.brandSlug(), b.brandSlug(), c.brandSlug(), d.brandSlug(), e.brandFull('ar')]);
  });
  await check('rpt/export.js fileName: marsa-<report>-<stamp>.<ext>', () => {
    const w = page();
    w.eval(rd('assets/js/rpt/export.js'));
    const n = w.MarsaExport.fileName('daily_ops', 'xlsx', new Date('2026-11-26T09:05:00Z'));
    return n === 'marsa-daily_ops-20261126-1205.xlsx' || n;
  });
  await check("no 'marsa-' download name left (export.js, ocr-match.js, bulk-upload.js); they use the slug", () => {
    const files = ['assets/js/rpt/export.js', 'assets/js/ocr-match.js', 'assets/js/bulk-upload.js'];
    const bad = files.filter(f => /'marsa-/.test(rd(f)) || !/brandSlug\(\)/.test(rd(f)));
    return bad.length === 0 || bad.join(', ');
  });
  await check("Daftra subdomain example: 'your-company' (placeholder + hint ar/en), no 'marsa-demo'", () =>
    (/placeholder: 'your-company'/.test(rd('assets/js/bill/daftra.js')) && !/marsa-demo/.test(rd('assets/js/bill/daftra.js') + rd('assets/i18n/bill.js'))
      && (rd('assets/i18n/bill.js').match(/your-company/g) || []).length === 2) || 'daftra');

  section('(d) the old platform name in server-side texts');
  await check('daftra-sync worker / daftra-live / adapter messages and the inbox reply fallback carry no «Marsa» / «مرسى»', () => {
    const files = ['supabase/functions/daftra-sync/worker.js', 'supabase/functions/daftra-sync/daftra-live.js', 'supabase/functions/daftra-sync/adapter.js',
      'supabase/functions/inbox-sync/ai-mock.js'];
    const hits = [];
    files.forEach(f => rd(f).split('\n').forEach((l, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;                       // comments
      const code = l.replace(/\/\/.*$/, '');
      const strs = code.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g) || [];
      strs.forEach(s => { if (/Marsa(?!Inbox|AiExtract|Daftra)|مرسى|مرساة/.test(s) && !/MARSA-REF|MARSA_/.test(s)) hits.push(f + ':' + (i + 1) + ' ' + s.slice(0, 60)); });
    }));
    return hits.length === 0 || hits.join(' | ');
  });
  const MIG = '20261216005100_platform_name_labels.sql';
  const mig = rd('supabase/migrations/' + MIG);
  await check('migration: header, preflight on 20261215000100, schema_versions row, no BEGIN/COMMIT, in all_migrations.sql verbatim', () => {
    const all = rd('supabase/all_migrations.sql'), h = '-- ===== migrations/' + MIG + ' =====\n', i = all.indexOf(h);
    return (/^-- =+\n-- 20261216005100_platform_name_labels/.test(mig) && /version = '20261215000100'/.test(mig)
      && /VALUES \('20261216005100', 'platform_name_labels'\)/.test(mig) && !/^\s*(BEGIN|COMMIT)\s*;/m.test(mig)
      && i > 0 && all.slice(i + h.length, i + h.length + mig.length) === mig && all.slice(0, 40000).includes(MIG)) || 'migration file';
  });
  await check('migration on PGlite: old labels rewritten, a hand-edited label kept, a re-run changes nothing', async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE public.schema_versions (version text PRIMARY KEY, name text);
      INSERT INTO public.schema_versions VALUES ('20261215000100', 'team_tiers');
      CREATE TABLE public.status_labels (domain text NOT NULL, code text NOT NULL, sort int NOT NULL, label_ar text NOT NULL, label_en text NOT NULL,
        client_visible boolean NOT NULL DEFAULT true, PRIMARY KEY (domain, code));`);
    // the seeded rows as the old migrations wrote them
    const seeds = [rd('supabase/migrations/20261031000100_core_tenancy.sql'), rd('supabase/migrations/20261123000100_legacy_daftra.sql'),
      rd('supabase/migrations/20261125000100_legacy_import.sql')].join('\n').split('\n')
      .filter(l => /^\s*\('(document_kind','(container_delivery_eir|empty_return_receipt)|daftra_error|li_message|bill_intent_origin)'/.test(l) && /مرسى|Marsa|EIR|gate-in/.test(l))
      .map(l => l.trim().replace(/,$/, ''));
    await db.exec('INSERT INTO public.status_labels (domain, code, sort, label_ar, label_en, client_visible) VALUES ' + seeds.join(',\n') + ';');
    await db.exec(`UPDATE public.status_labels SET label_ar = 'نص عدّله المالك' WHERE domain = 'li_message' AND code = 'inactive_match'`);
    await db.exec(mig);
    const q = async () => (await db.query(`SELECT domain, code, label_ar, label_en FROM public.status_labels ORDER BY 1, 2`)).rows;
    const r1 = await q();
    await db.exec(mig);
    const r2 = await q();
    const left = r1.filter(r => /مرسى|Marsa/.test(r.label_ar + r.label_en));
    const im = r1.find(r => r.code === 'inactive_match'), eir = r1.find(r => r.code === 'empty_return_receipt'), del = r1.find(r => r.code === 'container_delivery_eir');
    const sv = (await db.query(`SELECT count(*)::int n FROM public.schema_versions WHERE version = '20261216005100'`)).rows[0].n;
    return (seeds.length >= 13 && left.length === 0 && J(r1) === J(r2) && im.label_ar === 'نص عدّله المالك' && /on the platform/.test(im.label_en)
      && /EIR الإرجاع/.test(eir.label_ar) && /return EIR/.test(eir.label_en) && /EIR الخروج من الميناء/.test(del.label_ar) && sv === 1)
      || J({ n: seeds.length, left, im, eir, sv });
  });

  section('(e) the user guide matches the sign-in page and the side menu');
  const login = dictOf('assets/i18n/login.js').login, adm = dictOf('assets/i18n/admin.js');
  const admNs = Object.keys(adm).find(k => adm[k].ar && adm[k].ar.nav_grp_daily);
  await check('docs/guide/*/index.md: the three tiers + the client link of login.html (ar + en)', () => {
    const miss = [];
    ['ar', 'en'].forEach(l => {
      const g = rd('docs/guide/' + l + '/index.md');
      ['tierOrgTab', 'tierMgmtTab', 'tierStaffTab', 'clientLink'].forEach(k => { if (!g.includes(login[l][k])) miss.push(l + ':' + k); });
    });
    return miss.length === 0 || miss.join(', ');
  });
  await check('docs/guide/*/index.md: every side-menu group label of admin.js (ar + en)', () => {
    const miss = [];
    ['ar', 'en'].forEach(l => {
      const g = rd('docs/guide/' + l + '/index.md');
      ['daily', 'ops', 'reports', 'msg', 'finance', 'settings', 'pages', 'portal', 'site'].forEach(id => {
        if (!g.includes(adm[admNs][l]['nav_grp_' + id])) miss.push(l + ':' + id);
      });
    });
    return miss.length === 0 || miss.join(', ');
  });
  await check('docs/guide/*/admin.md: the «الفريق» / "Team" page, not the old «الأعضاء والدعوات»', () =>
    (/«الفريق» \(`admin\.html#team`\)/.test(rd('docs/guide/ar/admin.md')) && !/الأعضاء والدعوات/.test(rd('docs/guide/ar/admin.md'))
      && /"Team" \(`admin\.html#team`\)/.test(rd('docs/guide/en/admin.md')) && !/Members & invitations/.test(rd('docs/guide/en/admin.md'))) || 'admin.md');

  console.log('\n' + (nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
