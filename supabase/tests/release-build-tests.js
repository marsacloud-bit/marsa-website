#!/usr/bin/env node
/*
  Marsa (مرسى) — production release folder: scripts/build-release.sh (supabase/production/README.md «cutover»).
  LOCAL TESTS ONLY: builds into temporary folders outside the repository with DUMMY production values (never a real
  key), reads the repository through git ls-files / git status only (nothing is written there). No network.

  Covers: --self-test; refusals that write nothing (secret keys, an anon JWT of another project such as the staging ref,
  a key with a quote, the staging URL, the demo slug); a dummy build: config.js, sw.js '-prod', robots.txt Allow: /,
  .htaccess (no Basic Auth, www → apex, the inline-script hashes), every page with data-marsa-env="production", a hidden
  demo banner, data-show-mode flipped, no meta «(بيئة تجريبية)», guides without <!-- env:staging --> blocks, the zip
  holding .htaccess + robots.txt, no staging ref / key anywhere; --in-place (the current project becomes production:
  its URL / key only, only in config.js + .htaccess, = deploy/convert/*); the optional switches PROD_EMAIL_OTP_LOGIN /
  PROD_SESSION_MAX_HOURS (defaults false / 12, refusals, the config.production.example.js shape); the repository unchanged.

  usage:
    node supabase/tests/release-build-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || '/Users/apple/Downloads/marsa-website';
const QUIET = args.includes('--quiet');
const SCRIPT = path.join(ROOT, 'scripts', 'build-release.sh');

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { console.log('\n== ' + t); }
function check(name, fn) {
  try {
    const r = fn();
    if (typeof r === 'string') fail(name, r);
    else if (!r) fail(name, 'assertion false');
    else pass(name);
  } catch (e) { fail(name, 'threw: ' + (e && e.message)); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'marsa-release-'));
const PROD_REF = 'prodtestref000000000';
const PROD = { PROD_SUPABASE_URL: 'https://' + PROD_REF + '.supabase.co', PROD_PUBLISHABLE_KEY: 'sb_publishable_TESTONLY_dummy', PROD_ORG_SLUG: 'real-org' };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (o, sig) => b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(o) + '.' + (sig || 'c2lnbmF0dXJl');
let outSeq = 0;
function build(env, extra) {
  const out = path.join(TMP, 'out' + (++outSeq));
  const r = spawnSync('bash', [SCRIPT, out, '--allow-dirty'].concat(extra || []), {
    encoding: 'utf8', env: Object.assign({ PATH: process.env.PATH, HOME: process.env.HOME }, PROD, env || {}) });
  return { out, code: r.status, text: (r.stdout || '') + (r.stderr || '') };
}
const git = a => execFileSync('git', ['-C', ROOT].concat(a), { encoding: 'utf8' });
const rd = f => fs.readFileSync(f, 'utf8');

function main() {
  const before = git(['status', '--porcelain']);
  const cfg = rd(path.join(ROOT, 'assets', 'js', 'config.js'));
  const STAGING_REF = (cfg.match(/supabaseUrl:\s*'https:\/\/([a-z0-9]+)\.supabase\.co'/) || [])[1] || '';
  const STAGING_KEY = (cfg.match(/supabaseAnonKey:\s*'([^']*)'/) || [])[1] || '';

  section('1. --self-test');
  check('build-release.sh --self-test passes', () => {
    const r = spawnSync('bash', [SCRIPT, '--self-test'], { encoding: 'utf8' });
    return (r.status === 0 && /self-test OK — \d+ checks/.test(r.stdout)) || (r.stdout + r.stderr);
  });

  section('2. refusals (nothing written)');
  const refusals = [
    ['an anon JWT of the STAGING project ref', { PROD_PUBLISHABLE_KEY: jwt({ role: 'anon', ref: STAGING_REF || 'cgzhidyxfpksfckwmauq' }) }, /anon JWT of ANOTHER project/],
    ['an anon JWT without a ref', { PROD_PUBLISHABLE_KEY: jwt({ role: 'anon' }) }, /anon JWT of ANOTHER project/],
    ['an anon JWT of this project with a quote in the signature', { PROD_PUBLISHABLE_KEY: jwt({ role: 'anon', ref: PROD_REF }, "sig'x") }, /neither sb_publishable_/],
    ["a publishable key with a quote (would break config.js)", { PROD_PUBLISHABLE_KEY: "sb_publishable_ab'c" }, /neither sb_publishable_/],
    ['a service_role JWT', { PROD_PUBLISHABLE_KEY: jwt({ role: 'service_role', ref: PROD_REF }) }, /SECRET key/],
    ['an sb_secret_ key', { PROD_PUBLISHABLE_KEY: 'sb_secret_TESTONLY' }, /SECRET key/],
    ['the staging project URL', { PROD_SUPABASE_URL: 'https://' + (STAGING_REF || 'x') + '.supabase.co' }, /STAGING project/],
    ['the staging key', { PROD_PUBLISHABLE_KEY: STAGING_KEY || 'x' }, /STAGING key|neither|SECRET|ANOTHER/],
    ['the demo slug blue-sea', { PROD_ORG_SLUG: 'blue-sea' }, /demo org 'blue-sea'/],
    ['PROD_EMAIL_OTP_LOGIN=true (only 1 / 0)', { PROD_EMAIL_OTP_LOGIN: 'true' }, /PROD_EMAIL_OTP_LOGIN must be 1 \(on\) or 0/],
    ['PROD_EMAIL_OTP_LOGIN=yes', { PROD_EMAIL_OTP_LOGIN: 'yes' }, /PROD_EMAIL_OTP_LOGIN must be/],
    ['PROD_SESSION_MAX_HOURS=169 (over a week)', { PROD_SESSION_MAX_HOURS: '169' }, /PROD_SESSION_MAX_HOURS must be whole hours 0\.\.168/],
    ['PROD_SESSION_MAX_HOURS=-1', { PROD_SESSION_MAX_HOURS: '-1' }, /PROD_SESSION_MAX_HOURS must be/],
    ['PROD_SESSION_MAX_HOURS=1.5', { PROD_SESSION_MAX_HOURS: '1.5' }, /PROD_SESSION_MAX_HOURS must be/],
    ['PROD_SESSION_MAX_HOURS with JS in it', { PROD_SESSION_MAX_HOURS: '12,evil:1' }, /PROD_SESSION_MAX_HOURS must be/]
  ];
  for (const [name, env, re] of refusals) {
    check('refused: ' + name, () => {
      const r = build(env);
      return (r.code === 1 && re.test(r.text) && !fs.existsSync(r.out)) || ('exit ' + r.code + ': ' + r.text.slice(-300));
    });
  }

  section('3. a dummy production build');
  const ok = build({});
  check('builds (dummy publishable key)', () => (ok.code === 0 && /release built from commit/.test(ok.text)) || ok.text.slice(-600));
  const site = path.join(ok.out, 'site');
  if (!fs.existsSync(site)) return finish(before);
  const pages = fs.readdirSync(site).filter(f => f.endsWith('.html'));
  check('config.js: the PROD values, environment production', () => {
    const c = rd(path.join(site, 'assets', 'js', 'config.js'));
    return (c.includes("supabaseUrl: '" + PROD.PROD_SUPABASE_URL + "'") && c.includes("supabaseAnonKey: '" + PROD.PROD_PUBLISHABLE_KEY + "'")
      && c.includes("orgSlug: 'real-org'") && c.includes("environment: 'production',")) || c;
  });
  // the keys of window.MARSA_CONFIG in order (comments dropped)
  const cfgKeys = x => (x.slice(x.indexOf('window.MARSA_CONFIG')).match(/^\s+([A-Za-z]+):/gm) || []).map(l => l.trim().slice(0, -1));
  const runCfg = x => { const w = {}; require('vm').runInNewContext(x, { window: w }); return w.MARSA_CONFIG; };
  check('config.js defaults: sessionMaxHours 12, emailOtpLogin false (the e-mail code login stays OFF); valid JS', () => {
    const c = runCfg(rd(path.join(site, 'assets', 'js', 'config.js')));
    return (c.sessionMaxHours === 12 && c.emailOtpLogin === false && c.environment === 'production') || JSON.stringify(c);
  });
  check('config.js has exactly the keys of assets/js/config.production.example.js, in the same order', () => {
    const a = cfgKeys(rd(path.join(site, 'assets', 'js', 'config.js'))), b = cfgKeys(rd(path.join(ROOT, 'assets', 'js', 'config.production.example.js')));
    return (JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) === JSON.stringify(['supabaseUrl', 'supabaseAnonKey', 'orgSlug', 'environment', 'sessionMaxHours', 'emailOtpLogin']))
      || JSON.stringify({ a, b });
  });
  check('the build summary prints the two switches', () => /config\.js sessionMaxHours 12, emailOtpLogin false\n/.test(ok.text) || ok.text.slice(-600));
  check('assets/js/config.example.js documents sessionMaxHours: 12 and emailOtpLogin: false (+ the runbook)', () => {
    const c = rd(path.join(ROOT, 'assets', 'js', 'config.example.js')), v = runCfg(c);
    return (v.sessionMaxHours === 12 && v.emailOtpLogin === false && /EMAIL_CODE_LOGIN_AR\.md/.test(c) && !/aal2/.test(c)) || 'config.example.js';
  });
  check('sw.js VERSION ends with -prod', () => /^var VERSION = '[^']+-prod';/m.test(rd(path.join(site, 'sw.js'))));
  check('robots.txt: User-agent: * / Allow: /', () => rd(path.join(site, 'robots.txt')) === 'User-agent: *\nAllow: /\n');
  check('.htaccess: no Basic Auth, www → apex before the HTTPS rule, no placeholder, 2+ inline-script hashes', () => {
    const h = rd(path.join(site, '.htaccess'));
    const www = h.indexOf('RewriteCond %{HTTP_HOST} ^www\\.(.+)$ [NC]'), https = h.indexOf('RewriteCond %{HTTPS} off');
    return (!/AuthType|AuthUserFile|Require valid-user/i.test(h) && www > 0 && https > www
      && h.includes('RewriteRule ^ https://%1%{REQUEST_URI} [L,R=301]') && !/__[A-Z_]+__/.test(h)
      && (h.match(/'sha256-[A-Za-z0-9+/=]+'/g) || []).length >= 2) || 'htaccess';
  });
  // owner review 2026-11-26: the custom «page not found» replaces the host default page
  check('404.html is shipped, .htaccess has ErrorDocument 404 /404.html, 404.html uses absolute paths only', () => {
    const h = rd(path.join(site, '.htaccess'));
    if (!/^ErrorDocument 404 \/404\.html$/m.test(h)) return 'no ErrorDocument 404 in .htaccess';
    if (!fs.existsSync(path.join(site, '404.html'))) return '404.html not in the release';
    const p = rd(path.join(site, '404.html'));
    const rel = (p.match(/\s(?:href|src)="(?!\/|https?:|#|mailto:|tel:)[^"]*"/g) || []);
    return (rel.length === 0 && /href="\/office\.html"/.test(p) && /href="\/index\.html"/.test(p)
      && /src="\/assets\/js\/site-profile\.js"/.test(p)) || ('relative refs: ' + rel.join(' '));
  });
  check('every page: <html data-marsa-env="production">; every demo banner hidden', () => {
    const bad = pages.filter(f => { const s = rd(path.join(site, f));
      return !/<html data-marsa-env="production"/.test(s) || /data-demo-banner>/.test(s); });
    return bad.length === 0 || bad.join(', ');
  });
  check('data-show-mode: every "demo" block hidden, no "online" block hidden', () => {
    const bad = [];
    for (const f of pages) {
      for (const t of rd(path.join(site, f)).match(/<[a-z][^<>]*data-show-mode="(?:demo|online)"[^<>]*>/g) || []) {
        const hidden = /\shidden(?=[\s/>])/.test(t);
        if (/"demo"/.test(t) !== hidden) bad.push(f + ': ' + t.slice(0, 80));
      }
    }
    return bad.length === 0 || bad.slice(0, 5).join(' | ');
  });
  check('meta descriptions without «بيئة تجريبية»; manifest description without it', () => {
    const bad = pages.filter(f => /<meta[^>]*content="[^"]*بيئة تجريبية/.test(rd(path.join(site, f))));
    return (bad.length === 0 && !/بيئة تجريبية/.test(rd(path.join(site, 'manifest.json')))) || bad.join(', ');
  });
  check('guides: no <!-- env:staging --> block and no staging wording left; the staging source still has its markers', () => {
    const md = execFileSync('find', [path.join(site, 'docs', 'guide'), '-name', '*.md'], { encoding: 'utf8' }).trim().split('\n');
    const bad = md.filter(f => /<!-- \/?env|staging|test environment|البيئة الحالية تجريبية|البيئة التجريبية/i.test(rd(f)));
    return (md.length >= 12 && bad.length === 0 && /<!-- env:staging -->/.test(rd(path.join(ROOT, 'docs', 'guide', 'en', 'index.md'))))
      || bad.map(f => path.relative(site, f)).join(', ');
  });
  check('login.html: the staging acknowledgement is staging-only and the production one exists', () => {
    const s = rd(path.join(site, 'login.html'));
    return ((s.match(/data-i18n="login\.ack" data-show-env="staging"/g) || []).length === 2
      && (s.match(/data-i18n="login\.ackProd" data-show-env="production"/g) || []).length === 2) || 'login ack';
  });
  check('style.css hides [data-show-env="staging"] under html[data-marsa-env="production"]', () =>
    /html\[data-marsa-env="production"\] \[data-show-env="staging"\],\s*html:not\(\[data-marsa-env="production"\]\) \[data-show-env="production"\] \{ display: none !important; \}/
      .test(rd(path.join(site, 'assets', 'css', 'style.css'))));
  check('no staging ref / key anywhere in site/', () => {
    if (!STAGING_REF) return 'no staging ref in config.js';
    const r = spawnSync('grep', ['-rIlF', '-e', STAGING_REF].concat(STAGING_KEY ? ['-e', STAGING_KEY] : []).concat(['.']), { cwd: site, encoding: 'utf8' });
    return r.status === 1 || r.stdout;
  });
  check('the zip holds .htaccess and robots.txt', () => {
    const zip = fs.readdirSync(ok.out).find(f => /^marsa-release-prod-.*\.zip$/.test(f));
    const l = execFileSync('unzip', ['-l', path.join(ok.out, zip)], { encoding: 'utf8' });
    return (/\s\.htaccess\n/.test(l) && /\srobots\.txt\n/.test(l)) || l.slice(0, 300);
  });

  section('3b. the optional switches: PROD_EMAIL_OTP_LOGIN=1, PROD_SESSION_MAX_HOURS');
  for (const [name, env, want] of [
    ['PROD_EMAIL_OTP_LOGIN=1 → emailOtpLogin true (sessionMaxHours stays 12)', { PROD_EMAIL_OTP_LOGIN: '1' }, { sessionMaxHours: 12, emailOtpLogin: true }],
    ['PROD_EMAIL_OTP_LOGIN=0 + PROD_SESSION_MAX_HOURS=8 → false / 8', { PROD_EMAIL_OTP_LOGIN: '0', PROD_SESSION_MAX_HOURS: '8' }, { sessionMaxHours: 8, emailOtpLogin: false }],
    ['PROD_SESSION_MAX_HOURS=0 → no cap (0), with a NO session cap note', { PROD_SESSION_MAX_HOURS: '0' }, { sessionMaxHours: 0, emailOtpLogin: false, note: /NO session cap/ }],
    ['empty values → the defaults', { PROD_EMAIL_OTP_LOGIN: '', PROD_SESSION_MAX_HOURS: '' }, { sessionMaxHours: 12, emailOtpLogin: false }]
  ]) {
    check(name, () => {
      const r = build(env);
      if (r.code !== 0) return 'exit ' + r.code + ': ' + r.text.slice(-400);
      const c = runCfg(rd(path.join(r.out, 'site', 'assets', 'js', 'config.js')));
      fs.rmSync(r.out, { recursive: true, force: true });
      return (c.sessionMaxHours === want.sessionMaxHours && c.emailOtpLogin === want.emailOtpLogin && (!want.note || want.note.test(r.text))
        && (!want.emailOtpLogin || /EMAIL_CODE_LOGIN_AR\.md/.test(r.text))) || JSON.stringify(c);
    });
  }

  section('4. --in-place (docs/online/CONVERT_IN_PLACE_AR.md): the CURRENT project becomes production');
  const SAME = { PROD_SUPABASE_URL: 'https://' + STAGING_REF + '.supabase.co', PROD_PUBLISHABLE_KEY: STAGING_KEY, PROD_ORG_SLUG: 'real-org' };
  for (const [name, env, re] of [
    ['--in-place with ANOTHER project URL', { PROD_SUPABASE_URL: PROD.PROD_SUPABASE_URL, PROD_PUBLISHABLE_KEY: STAGING_KEY }, /--in-place needs the CURRENT project/],
    ['--in-place with another key of the current project', { PROD_SUPABASE_URL: SAME.PROD_SUPABASE_URL, PROD_PUBLISHABLE_KEY: 'sb_publishable_TESTONLY_other' }, /--in-place needs the CURRENT publishable key/],
    ['--in-place with the demo slug blue-sea', Object.assign({}, SAME, { PROD_ORG_SLUG: 'blue-sea' }), /demo org 'blue-sea'/],
    ['--in-place with a secret key', Object.assign({}, SAME, { PROD_PUBLISHABLE_KEY: 'sb_secret_TESTONLY' }), /SECRET key|CURRENT publishable key/]
  ]) {
    check('refused: ' + name, () => {
      const r = build(env, ['--in-place']);
      return (r.code === 1 && re.test(r.text) && !fs.existsSync(r.out)) || ('exit ' + r.code + ': ' + r.text.slice(-300));
    });
  }
  const ip = build(SAME, ['--in-place']);
  check('--in-place builds with the current URL / key', () => (ip.code === 0 && /IN PLACE \(current project\)/.test(ip.text)) || ip.text.slice(-600));
  const ipSite = path.join(ip.out, 'site');
  if (fs.existsSync(ipSite)) {
    check('in place: config.js = the current URL / key, orgSlug real-org, environment production (deploy/convert/config.js.template shape)', () => {
      const c = rd(path.join(ipSite, 'assets', 'js', 'config.js'));
      const tpl = rd(path.join(ROOT, 'deploy', 'convert', 'config.js.template'));
      const body = x => x.slice(x.indexOf('window.MARSA_CONFIG'));
      // the template holds the 4 identity keys; the build appends the two optional switches (defaults 12 / false)
      const four = x => x.replace("environment: 'production',\n  sessionMaxHours: 12,\n  emailOtpLogin: false\n};", "environment: 'production'\n};");
      return (c.includes("supabaseUrl: '" + SAME.PROD_SUPABASE_URL + "'") && c.includes("supabaseAnonKey: '" + STAGING_KEY + "'")
        && c.includes("orgSlug: 'real-org'") && c.includes("environment: 'production'")
        && four(body(c)) === body(tpl).replace("'<NEW_SLUG>'", "'real-org'")) || c;
    });
    check('in place: the project ref / key appear ONLY in assets/js/config.js and .htaccess', () => {
      const r = spawnSync('grep', ['-rIlF', '-e', STAGING_REF, '-e', STAGING_KEY, '.'], { cwd: ipSite, encoding: 'utf8' });
      return r.stdout.trim().split('\n').sort().join(',') === './.htaccess,./assets/js/config.js' || r.stdout;
    });
    check('in place: .htaccess = deploy/convert/htaccess.production-inplace (rules + headers; the planned copy is current)', () => {
      const strip = x => x.split('\n').filter(l => !/^\s*#/.test(l) && l.trim()).join('\n');
      return strip(rd(path.join(ipSite, '.htaccess'))) === strip(rd(path.join(ROOT, 'deploy', 'convert', 'htaccess.production-inplace'))) || 'differs';
    });
    check('in place: robots.txt = deploy/convert/robots.txt (Allow: /), sw.js VERSION -prod, no Basic Auth, no site-wide noindex', () => {
      const h = rd(path.join(ipSite, '.htaccess'));
      return (rd(path.join(ipSite, 'robots.txt')) === rd(path.join(ROOT, 'deploy', 'convert', 'robots.txt'))
        && /^var VERSION = '[^']+-prod';/m.test(rd(path.join(ipSite, 'sw.js'))) && !/AuthType|Require valid-user/.test(h)
        && (h.match(/X-Robots-Tag/g) || []).length === 1) || 'in-place files';
    });
    check('in place: pages / manifest are the production ones (data-marsa-env, no «(بيئة تجريبية)»)', () => {
      const ps = fs.readdirSync(ipSite).filter(f => f.endsWith('.html'));
      const bad = ps.filter(f => !/<html data-marsa-env="production"/.test(rd(path.join(ipSite, f))) || /<meta[^>]*content="[^"]*بيئة تجريبية/.test(rd(path.join(ipSite, f))));
      return (bad.length === 0 && !/بيئة تجريبية/.test(rd(path.join(ipSite, 'manifest.json')))) || bad.join(', ');
    });
  }
  finish(before);
}
function finish(before) {
  check('the repository is unchanged (git status identical)', () => git(['status', '--porcelain']) === before);
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + '-'.repeat(70));
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((nFail ? 'FAILED' : 'OK') + ` — ${nPass} passed, ${nFail} failed`);
  process.exit(nFail ? 1 : 0);
}
main();
