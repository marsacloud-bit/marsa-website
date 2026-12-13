#!/usr/bin/env node
/*
  Marsa (مرسى) — display labels without test wording: migration 20261223000100_remove_test_wording.sql (owner, 2026-12-12:
  «أي حاجة فيها تجريبية شيلها»).
  LOCAL TESTS ONLY. Runs on PGlite (real Postgres 16 in memory). Never point it at Supabase. No network (fetch throws).
  Invented data only.

  Proves:
    file conventions (no BEGIN / COMMIT, no CHECK / constraint / DELETE / function / audit_log statement, the encoding guard,
    the schema_versions row) + all_migrations.sql (verbatim, appended in order, a header paragraph);
    preflight (exact message, nothing changed);
    the result on the full chain: plan 'pilot' named «الباقة الافتراضية (بلا حدود)» / Default (unlimited) with updated_at
    bumped, daftra_mode / msg_channel_mode 'mock' labelled «غير مربوط» / Not linked (the same words as assets/i18n), codes
    unchanged, no other plans / status_labels row touched;
    re-run = no-op (same values, same updated_at, one schema_versions row); a name / label the owner already edited survives
    both the first run and a re-run.

  usage:
    NODE_PATH=/path/to/node_modules node supabase/tests/remove-test-wording-sql-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || '/Users/apple/Downloads/marsa-website';
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const MIG_DIR = path.join(SUPA, 'migrations');
const MIG = '20261223000100_remove_test_wording.sql';
const MIG_FILE = path.join(MIG_DIR, MIG);
const PREV = '20261222000100_tx_email_intake.sql';

let nPass = 0, nFail = 0;
const fails = [];
function pass(name) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
function fail(name, why) { nFail++; fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
function section(t) { if (!QUIET) console.log('\n== ' + t); }

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in remove-test-wording-sql-tests'); };

let db;
async function q(sql, params) { return (await db.query(sql, params || [])).rows; }
const one = async (sql, params) => (await q(sql, params))[0];
const errText = e => (e && (e.message + ' ' + (e.detail || '') + ' ' + (e.hint || ''))) || String(e);
const J = x => JSON.stringify(x);
async function check(name, fn) {
  try {
    const r = await fn();
    if (typeof r === 'string') fail(name, r);
    else if (r === false || r === null || r === 0 || r === undefined) fail(name, 'assertion false');
    else pass(name);
  } catch (e) { fail(name, 'threw: ' + errText(e)); }
}
async function tryErr(fn) { try { await fn(); return 'ok'; } catch (e) { return (e.message || '') + (e.detail ? ' ' + e.detail : ''); } }
const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
const src = fs.readFileSync(MIG_FILE, 'utf8');
// the statements only (comments stripped): what the file actually runs
const code = src.split('\n').filter(l => !/^\s*--/.test(l)).join('\n');

const OLD = { plan_ar: 'تجريبية (بلا حدود)', plan_en: 'Pilot (unlimited)', mock_ar: 'محاكاة تجريبية', mock_en: 'Mock (simulation)' };
const NEW = { plan_ar: 'الباقة الافتراضية (بلا حدود)', plan_en: 'Default (unlimited)', mock_ar: 'غير مربوط', mock_en: 'Not linked' };
const BANNED = /تجريبي|تجريبية|محاكاة|\b(test|trial|demo|mock|simulation|pilot)\b/i;

const snapPlans = async () => J(await q(`SELECT code, name_ar, name_en, updated_at::text u FROM public.plans ORDER BY code`));
const snapLabels = async () => J(await q(`SELECT domain, code, label_ar, label_en FROM public.status_labels ORDER BY domain, code`));
const mockLabels = async () => q(`SELECT domain, label_ar, label_en FROM public.status_labels
                                   WHERE code = 'mock' AND domain IN ('daftra_mode', 'msg_channel_mode') ORDER BY domain`);
const pilot = async () => one(`SELECT code, name_ar, name_en, updated_at FROM public.plans WHERE code = 'pilot'`);

async function secFiles() {
  section('1. file conventions, all_migrations.sql');
  // later phases (each has its own suite) follow it, in order
  const LATER_PHASES = ['20261224000100_creg_free_time.sql', '20261225000100_creg_cannot_return.sql', '20261226000100_creg_custody.sql', '20261227000100_creg_finance.sql'];
  await check('this file is the latest migration (later phases excepted)', () => {
    const later = migFiles().filter(f => f > MIG);
    return (migFiles().includes(MIG) && J(later) === J(LATER_PHASES)) || 'later ' + J(later);
  });
  await check('no BEGIN / COMMIT; encoding guard; one schema_versions row (ON CONFLICT DO NOTHING)', () =>
    (!/^\s*(BEGIN|COMMIT)\s*;/mi.test(code) && code.includes("U&'\\062C\\062F\\064A\\062F'")
      && code.includes("VALUES ('20261223000100', 'remove_test_wording')") && /ON CONFLICT \(version\) DO NOTHING/.test(code)) || 'conventions');
  await check('display only: no CHECK, constraint, DELETE, function, trigger or audit_log statement; only plans + status_labels updated', () => {
    const bad = [/\bCHECK\b/i, /\bCONSTRAINT\b/i, /\bDELETE\b/i, /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i, /\bTRIGGER\b/i, /audit_log/i, /\bALTER\b/i, /\bDROP\b/i]
      .filter(r => r.test(code)).map(String);
    const upd = (code.match(/UPDATE\s+public\.(\w+)/gi) || []).map(s => s.split('.')[1]);
    return (bad.length === 0 && J(upd) === J(['plans', 'status_labels'])) || J({ bad, upd });
  });
  await check('all_migrations.sql holds this file verbatim (appended last, in order) + a header paragraph', () => {
    const all = fs.readFileSync(path.join(SUPA, 'all_migrations.sql'), 'utf8');
    const marker = '-- ===== migrations/' + MIG + ' =====\n';
    const i = all.indexOf(marker);
    const nx = all.indexOf('\n-- ===== migrations/', i + marker.length);
    const body = all.slice(i + marker.length, nx < 0 ? undefined : nx);
    const order = (all.match(/^-- ===== migrations\/(\S+) =====$/gm) || []).map(l => l.split('/')[1].split(' ')[0]);
    return (i > 0 && body.replace(/\n+$/, '') === src.replace(/\n+$/, '') && all.indexOf(marker, i + 1) < 0
      && all.slice(0, i).includes(MIG) && J(order) === J(migFiles())) || 'not appended verbatim / no header / order';
  });
  await check('the new labels match the i18n mock labels (bill.js daftra_mode_mock, msg.js msg_channel_mode_mock)', () => {
    const bill = fs.readFileSync(path.join(ROOT, 'assets', 'i18n', 'bill.js'), 'utf8');
    const msg = fs.readFileSync(path.join(ROOT, 'assets', 'i18n', 'msg.js'), 'utf8');
    const want = (s, k) => s.includes(k + ": '" + NEW.mock_ar + "'") && s.includes(k + ": '" + NEW.mock_en + "'");
    return (want(bill, 'daftra_mode_mock') && want(msg, 'msg_channel_mode_mock')) || 'i18n and migration disagree';
  });
  await check('the new names and labels carry no test / trial / mock wording', () =>
    Object.keys(NEW).every(k => !BANNED.test(NEW[k])) || J(NEW));
}

async function secPreflight() {
  section('2. preflight');
  const main = db;
  db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
    for (const f of migFiles().filter(f => f < PREV)) await db.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
    const before = [await snapPlans(), await snapLabels()];
    const msg = await tryErr(() => db.exec(src));
    await check('without tx_email_intake: exact preflight message', () =>
      msg.startsWith('REMOVE TEST WORDING preflight: apply tx_email_intake (20261222000100) first') || 'got: ' + msg);
    await check('without tx_email_intake: nothing changed (plans, status_labels, no schema_versions row)', async () => {
      const r = await one(`SELECT count(*)::int n FROM public.schema_versions WHERE version = '20261223000100'`);
      return (r.n === 0 && J(before) === J([await snapPlans(), await snapLabels()])) || J(r);
    });
  } finally { await db.close(); db = main; }
}

async function secResult(beforeLabels) {
  section('3. the result on the full chain');
  await check("plan 'pilot': new names, code kept, updated_at bumped by this file", async () => {
    const p = await pilot();
    return (p && p.code === 'pilot' && p.name_ar === NEW.plan_ar && p.name_en === NEW.plan_en
      && new Date(p.updated_at).getTime() >= APPLIED_AT - 1000) || J(p);
  });
  await check("daftra_mode / msg_channel_mode 'mock': «غير مربوط» / Not linked", async () => {
    const r = await mockLabels();
    return (r.length === 2 && r.every(x => x.label_ar === NEW.mock_ar && x.label_en === NEW.mock_en)) || J(r);
  });
  await check('no other status_labels row changed', async () => {
    const after = JSON.parse(await snapLabels()).filter(x => !(x.code === 'mock' && (x.domain === 'daftra_mode' || x.domain === 'msg_channel_mode')));
    const prev = JSON.parse(beforeLabels).filter(x => !(x.code === 'mock' && (x.domain === 'daftra_mode' || x.domain === 'msg_channel_mode')));
    return J(after) === J(prev) || 'other labels changed';
  });
  await check('health_check reports this migration', async () =>
    (await one(`SELECT public.health_check() r`)).r.schema_version === '20261223000100');
}

async function secRerun() {
  section('4. re-run, owner edits');
  const p0 = await snapPlans(), l0 = await snapLabels();
  let ok = true;
  for (let i = 0; i < 2; i++) ok = (await tryErr(() => db.exec(src))) === 'ok' && ok;
  await check('re-applied twice: no change at all (names, labels, updated_at), one schema_versions row', async () => {
    const n = (await one(`SELECT count(*)::int n FROM public.schema_versions WHERE version = '20261223000100'`)).n;
    return (ok && n === 1 && p0 === await snapPlans() && l0 === await snapLabels()) || J({ ok, n });
  });
  // the owner edited the Arabic name and the English mock label; the other two still hold the seeded text
  await q(`UPDATE public.plans SET name_ar = 'باقة المالك', name_en = $1 WHERE code = 'pilot'`, [OLD.plan_en]);
  await q(`UPDATE public.status_labels SET label_ar = $1, label_en = 'Offline (owner)' WHERE code = 'mock' AND domain = 'daftra_mode'`, [OLD.mock_ar]);
  const r = await tryErr(() => db.exec(src));
  await check('an owner-edited value is kept; the still-seeded value next to it is replaced', async () => {
    const p = await pilot();
    const d = await one(`SELECT label_ar, label_en FROM public.status_labels WHERE code = 'mock' AND domain = 'daftra_mode'`);
    return (r === 'ok' && p.name_ar === 'باقة المالك' && p.name_en === NEW.plan_en
      && d.label_ar === NEW.mock_ar && d.label_en === 'Offline (owner)') || J({ r, p, d });
  });
  const p1 = await snapPlans(), l1 = await snapLabels();
  await tryErr(() => db.exec(src));
  await check('re-run after the owner edits: nothing changes', async () => (p1 === await snapPlans() && l1 === await snapLabels()) || 'changed');
}

let APPLIED_AT = 0;
async function main() {
  db = new PGlite();
  section('load shim + every migration up to the previous one + seed, then this file');
  let beforeLabels;
  try {
    await db.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
    for (const f of migFiles().filter(f => f < MIG)) await db.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
    await db.exec(fs.readFileSync(path.join(SUPA, 'seed.sql'), 'utf8'));
    const p = await pilot();
    const m = await mockLabels();
    await check('before: the seeded names / labels hold the old wording', () =>
      (p && p.name_ar === OLD.plan_ar && p.name_en === OLD.plan_en && m.length === 2
        && m.every(x => x.label_ar === OLD.mock_ar && x.label_en === OLD.mock_en)) || J({ p, m }));
    beforeLabels = await snapLabels();
    await q(`UPDATE public.plans SET updated_at = now() - interval '30 days' WHERE code = 'pilot'`);
    APPLIED_AT = Date.now();
    await db.exec(src);
    pass('loaded: shim, ' + migFiles().length + ' migrations, seed');
  } catch (e) { fail('load', errText(e)); return finish(); }
  for (const s of [secFiles, secPreflight, () => secResult(beforeLabels), secRerun]) {
    try { await s(); } catch (e) { fail(s.name || 'section', errText(e)); }
  }
  finish();
}
function finish() {
  console.log('\n' + '-'.repeat(70));
  if (fetchCalls) fail('no network', fetchCalls + ' fetch call(s)');
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((nFail ? 'FAILED' : 'OK') + ` — ${nPass} passed, ${nFail} failed`);
  process.exit(nFail ? 1 : 0);
}
main();
