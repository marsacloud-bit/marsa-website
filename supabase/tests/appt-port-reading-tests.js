#!/usr/bin/env node
/*
  Marsa (مرسى) — owner phase 6 «كشف حركة النقل» (job B, the reading): the port of an appointment card as its own field of the
  ai-doc-v3 appointment_ticket reading (supabase/functions/ai-extract/extract.js), read by the statement through
  app.tts_card_val (migration 20261219000100_tx_transport.sql).
  LOCAL TESTS ONLY. No network (fetch throws), no AI provider, no Daftra. The SQL part runs on PGlite (Postgres 16 in memory).

  Covers: the card schema (a top-level plain string `port`, required, no new union-typed parameter, no new field key: the
  DB field keys / ALL_KEYS_V3 unchanged), the prompt rule, the request = the request before the feature once the port is
  removed (golden hashes); normPort (labels, bidi marks, Hindi digits, placeholders, digits only, length, one line, fuzz);
  postProcess (appointment.port, never in extracted_fields / fields, raw_text, '' / absent / non-string / unreadable port,
  the port never decides the card structure or a rejection); the EIR and other readings unchanged; other providers' answers
  without the port accepted (no fallback over the port); appt-cards.js keeps the port in the card reading; on PGlite with
  every migration: app.extraction_appt_detail_ok accepts the reading's appointment part, app.appt_review_check accepts a
  port review, app.tts_card_val / app.tts_nums give the statement the card port (review first), the migration before
  20261219000100 refuses the port (deploy order: migration first, then ai-extract).

  usage:
    NODE_PATH=/Users/apple/marsa-test-deps/node_modules node supabase/tests/appt-port-reading-tests.js [/path/to/marsa-website] [--quiet]
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const args = process.argv.slice(2);
const ROOT = args.find(a => !a.startsWith('--')) || path.join(__dirname, '..', '..');
const QUIET = args.includes('--quiet');
const SUPA = path.join(ROOT, 'supabase');
const MIG_DIR = path.join(SUPA, 'migrations');
const MIG = '20261219000100_tx_transport.sql';
const X = require(path.join(SUPA, 'functions', 'ai-extract', 'extract.js'));

let fetchCalls = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error('network forbidden in appt-port-reading-tests'); };

let nPass = 0, nFail = 0;
const fails = [];
const J = x => JSON.stringify(x);
const h16 = s => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
function section(t) { console.log('\n== ' + t); }
async function check(name, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = 'threw: ' + (e && e.stack || e); }
  if (r === true) { nPass++; if (!QUIET) console.log('PASS  ' + name); }
  else { nFail++; const why = typeof r === 'string' ? r : J(r); fails.push(name + ' — ' + why); console.log('FAIL  ' + name + '\n        ' + why); }
}
function unions(s) {
  if (!s || typeof s !== 'object') return 0;
  if (Array.isArray(s)) return s.reduce((n, x) => n + unions(x), 0);
  let n = (Array.isArray(s.type) || s.anyOf || s.oneOf) ? 1 : 0;
  Object.keys(s).forEach(k => { n += unions(s[k]); });
  return n;
}

/* ------------------------------------------------------------------ fixtures (fictitious values only) */
const TX = '0b5e0000-0000-4000-8000-0000000000aa';
const OC1 = 'CSQU3054383';
const bodyOf = o => Object.assign({ org_id: '0b5e0000-0000-4000-8000-000000000001', doc_type: 'appointment_ticket', lang: 'ar', prompt_version: 'ai-doc-v3',
  transaction_id: TX, file: { media_type: 'image/png', data_b64: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64') } }, o || {});
const cardOut = o => Object.assign({ doc_type: 'appointment_ticket', document_title: 'Appointment Confirmation Ticket', invoice_signals: [],
  fields: [{ name: 'appointment_booking_ref', value: 'TAS - 2026 1115 0042', confidence: 0.95, page: null },
    { name: 'appointment_ticket_no', value: 'op 7781', confidence: 0.9, page: null }, { name: 'appointment_operator', value: 'Test Terminal Operator', confidence: 0.9, page: null },
    { name: 'appointment_at', value: '15/11/2026 02:30 PM', confidence: 0.93, page: null }, { name: 'vehicle_plate', value: 'أ ب ج - ١٢٣٤', confidence: 0.8, page: null },
    { name: 'driver_name', value: 'Test Driver', confidence: 0.9, page: null }, { name: 'driver_phone', value: '0500000001', confidence: 0.9, page: null }],
  entry: { location: null, bl_number: null, declaration_number: null, container_number: null, cargo_type: null, purpose: null },
  exit: { location: 'Terminal 1', bl_number: 'TESTBL123456', declaration_number: '3012345', container_number: 'csqu 305438-3', cargo_type: 'FCL', purpose: 'Import' },
  port: 'Jeddah Islamic Port', warnings: [] }, o || {});
const pp = o => X.postProcess(cardOut(o), 'appointment_ticket', 'ai-doc-v3');
const msgOf = data => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: J(data) }] });
const BIDI = /[‎‏‪-‮⁦-⁩؜﻿]/;

(async () => {
  section('1. card schema + prompt (no new field key, no new union)');
  const req = l => X.buildRequest(X.validateRequest(bodyOf({ lang: l })));
  await check('card schema: top-level `port` is a required plain string (no anyOf); the union count stays within 16 and is the count without it', () => {
    const sc = X.outputSchema('appointment_ticket', 'ai-doc-v3');
    const p = sc.properties.port;
    const without = JSON.parse(J(sc)); delete without.properties.port; without.required = without.required.filter(k => k !== 'port');
    return (p && p.type === 'string' && !p.anyOf && sc.required.indexOf('port') !== -1 && sc.additionalProperties === false
      && unions(sc) <= 16 && unions(sc) === unions(without)
      && J(sc.required) === J(['doc_type', 'document_title', 'invoice_signals', 'fields', 'entry', 'exit', 'port', 'warnings'])) || J({ req: sc.required, u: unions(sc) });
  });
  await check('no new field key: ALL_KEYS_V3 (= app.extraction_field_keys) has 68 keys (66 + the 2 archive keys of 20261220000100), none about the port of a card; the card fields enum unchanged', () => {
    const k = X.KEYS_FOR_V3.appointment_ticket;
    return (X.ALL_KEYS_V3.length === 68 && X.APPT_KEYS.length === 14 && !X.ALL_KEYS_V3.some(x => /^appointment_port|^card_port|^port$/.test(x))
      && J(X.outputSchema('appointment_ticket', 'ai-doc-v3').properties.fields.items.properties.name.enum) === J(k) && k.indexOf('port') === -1) || 'keys';
  });
  await check('the EIR / payment / fee / shipping schemas carry no port property', () => {
    const bad = ['empty_return_receipt', 'appointment_invoice', 'payment_proof', 'fee_invoice', 'bill_of_lading', 'auto', 'customs_declaration']
      .filter(t => { const sc = X.outputSchema(t, 'ai-doc-v3'); return sc && sc.properties && 'port' in sc.properties; });
    return bad.length === 0 || bad.join(',');
  });
  await check('prompt: the port rule (as printed, "" when not printed, never guessed) in the card request only', () => {
    const t = req('ar').messages[0].content[1].text;
    const eir = X.buildRequest(X.validateRequest(bodyOf({ doc_type: 'empty_return_receipt', transaction_id: undefined }))).messages[0].content[1].text;
    return (/port: the seaport \/ dry port \/ land port of the appointment as printed/.test(t) && /"" when no port is printed/.test(t)
      && /Never guess the port from the container/.test(t) && !/port: the seaport/.test(eir)) || t;
  });
  await check('golden: the card request without the port (schema property + 3 rule lines) = the request before the feature (ar / en)', () => {
    const OLD = { ar: 'fa9649d6f67739e2', en: '253e3431c61553c7' };
    const bad = [];
    ['ar', 'en'].forEach(l => {
      const r = req(l);
      const sc = r.output_config.format.schema; sc.required = sc.required.filter(k => k !== 'port'); delete sc.properties.port;
      r.messages[0].content.forEach(c => { if (c.type === 'text') c.text = c.text.split('\n').filter(x => !/^port: the seaport|^header, the operator line|^Never guess the port/.test(x)).join('\n'); });
      if (h16(J(r)) !== OLD[l]) bad.push(l + ' ' + h16(J(r)));
    });
    return bad.length === 0 || bad.join(' ');
  });

  section('2. normPort');
  const T = [
    ['Jeddah Islamic Port', 'Jeddah Islamic Port'],
    ['  ميناء   جدة\nالإسلامي  ', 'ميناء جدة الإسلامي'],
    ['‏ميناء الملك عبدالعزيز بالدمام‎', 'ميناء الملك عبدالعزيز بالدمام'],
    ['Port: King Abdulaziz Port', 'King Abdulaziz Port'],
    ['PORT NAME - Jeddah', 'Jeddah'],
    ['الميناء: ميناء جدة', 'ميناء جدة'],
    ['المحطة : محطة البوابة ٢', 'محطة البوابة 2'],
    ['Terminal 1 (RSGT)', 'Terminal 1 (RSGT)'],
    ['Riyadh Dry Port.', 'Riyadh Dry Port'],
    ['N/A', ''], ['n/a', ''], ['--', ''], ['-', ''], ['NULL', ''], ['لا يوجد', ''], ['غير محدد', ''],
    ['12345', ''], ['٤٥٦', ''], ['  ', ''], ['', ''], [null, ''], [undefined, ''], [':', '']
  ];
  await check('normPort: ' + T.length + ' cases (labels, bidi marks, Hindi → Western digits, one line, trailing dot, placeholders, digits only)', () => {
    const bad = T.filter(([i, o]) => X.normPort(i) !== o).map(([i, o]) => J(i) + '→' + J(X.normPort(i)) + ' want ' + J(o));
    return bad.length === 0 || bad.join(' | ');
  });
  await check('normPort: at most 120 characters (= app.tts_nums left(port, 120)), trimmed', () => {
    const v = X.normPort('Port ' + 'A'.repeat(300));
    return (v.length <= 120 && v === v.trim() && v.startsWith('Port A')) || v.length;
  });
  await check('normPort fuzz (2000 random strings): always a string ≤ 120, no bidi / control marks, no Hindi digits, never throws', () => {
    let seed = 42;
    const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const pool = 'abcXYZ ٠١٢٣٤٥٦٧٨٩ميناءجدة:-–—|,.;\n\t‏‎‫\u0000\u007f/()0123456789';
    for (let i = 0; i < 2000; i++) {
      let s = ''; const n = rnd(80);
      for (let j = 0; j < n; j++) s += pool[rnd(pool.length)];
      const v = X.normPort(s);
      if (typeof v !== 'string' || v.length > 120 || BIDI.test(v) || /[٠-٩\u0000-\u001f\u007f]/.test(v)) return 'bad ' + J(s) + ' → ' + J(v);
    }
    return true;
  });

  section('3. postProcess of a card');
  await check('a read port → appointment.port (normalised); never in extracted_fields / fields; raw_text shows it; the card is not rejected', () => {
    const r = pp({ port: '‏Port:  Jeddah Islamic Port ' });
    const a = r.appointment;
    return (a.port === 'Jeddah Islamic Port' && r.rejected === null && !Object.keys(r.extracted_fields).some(k => /port/.test(k) && k !== 'appointment_operator')
      && !r.fields.some(f => f.name === 'port') && /\nport: Jeddah Islamic Port\n/.test(r.raw_text)
      && r.ai_detail.appointment.port === 'Jeddah Islamic Port' && !r.warnings.some(w => w.code === 'port_unreadable')) || J({ a, w: r.warnings });
  });
  await check('the extracted_fields / fields / structure of a card with a port = the same card without one (port is additive only)', () => {
    const a = pp({ port: 'Jeddah Islamic Port' }), b = pp({ port: '' });
    const strip = r => { const c = JSON.parse(J(r)); delete c.appointment.port; delete c.ai_detail.appointment.port; c.raw_text = c.raw_text.replace(/\nport: [^\n]*/, ''); return c; };
    return J(strip(a)) === J(strip(b)) || 'differs';
  });
  await check('port "" → null, no warning; port absent (another provider) → null, no warning', () => {
    const e = pp({ port: '' });
    const d = cardOut(); delete d.port;
    const n = X.postProcess(d, 'appointment_ticket', 'ai-doc-v3');
    return (e.appointment.port === null && n.appointment.port === null && 'port' in n.appointment
      && !e.warnings.concat(n.warnings).some(w => w.code === 'port_unreadable') && /\nport: -\n/.test(n.raw_text)) || J([e.appointment.port, n.appointment.port]);
  });
  await check('an unreadable port ("---", digits only) → null + warning port_unreadable; the card stays valid (not rejected)', () => {
    const r1 = pp({ port: '---' }), r2 = pp({ port: '٤٥٦٧' });
    return [r1, r2].every(r => r.appointment.port === null && r.rejected === null && r.appointment.structural.ok
      && r.warnings.some(w => w.code === 'port_unreadable' && w.source === 'server' && w.field === null)) || J([r1.warnings, r2.warnings]);
  });
  await check('a non-string port (another provider answered a number / object): the shape check passes (no fallback), port null + warning', () => {
    const bad = [42, { name: 'Jeddah' }, ['Jeddah'], true].filter(v => {
      const m = X.parseMessage(msgOf(cardOut({ port: v })), 'ai-doc-v3', 'appointment_ticket');
      if (!m.ok) return true;
      const r = X.postProcess(m.data, 'appointment_ticket', 'ai-doc-v3');
      return !(r.appointment.port === null && r.rejected === null && r.warnings.some(w => w.code === 'port_unreadable'));
    });
    return bad.length === 0 || J(bad);
  });
  await check('answers without the port (OpenAI / Gemini through answerOf, Claude through parseMessage) are accepted', () => {
    const d = cardOut(); delete d.port;
    const a = X.answerOf(J(d), 'ai-doc-v3', 'appointment_ticket');
    const m = X.parseMessage(msgOf(d), 'ai-doc-v3', 'appointment_ticket');
    return (a !== null && m.ok === true) || 'refused';
  });
  await check('the port is never an operational signal: time + booking ref + port only → not_ticket_structure (rejected as before)', () => {
    const d = cardOut({ exit: { location: null, bl_number: null, declaration_number: null, container_number: null, cargo_type: null, purpose: null } });
    d.fields = d.fields.filter(f => ['appointment_booking_ref', 'appointment_at', 'appointment_operator'].indexOf(f.name) !== -1);
    const r = X.postProcess(d, 'appointment_ticket', 'ai-doc-v3');
    return (r.rejected && r.rejected.reason === 'not_ticket_structure' && r.appointment.structural.signals === 0 && r.appointment.port === 'Jeddah Islamic Port') || J(r.rejected);
  });
  await check('an appointment INVOICE with a port is still rejected (appointment_invoice); a card without a port is not rejected', () => {
    const inv = pp({ doc_type: 'appointment_invoice', port: 'Jeddah Islamic Port' }), card = pp({ port: '' });
    return (inv.rejected && inv.rejected.reason === 'appointment_invoice' && card.rejected === null && card.appointment.structural.ok) || J([inv.rejected, card.rejected]);
  });
  await check('the EIR reading carries no port (empty_return unchanged)', () => {
    const e = X.postProcess({ doc_type: 'empty_return_receipt', document_title: 'EIR', movement: 'empty_return', time_printed: true, port: 'Jeddah',
      fields: [{ name: 'container_numbers', value: 'CSQU 3054383', confidence: 0.96, page: null }, { name: 'return_delivered_at', value: '2026-11-16 09:15', confidence: 0.8, page: null }],
      warnings: [] }, 'empty_return_receipt', 'ai-doc-v3');
    return (e.empty_return && !('port' in e.empty_return) && !e.appointment && e.empty_return.container_no === OC1) || J(e.empty_return);
  });
  await check('appointment part keys ⊆ the keys app.extraction_appt_detail_ok of ' + MIG + ' accepts (parsed from the migration)', () => {
    const sql = fs.readFileSync(path.join(MIG_DIR, MIG), 'utf8');
    const m = /FUNCTION app\.extraction_appt_detail_ok[\s\S]*?ARRAY\[([\s\S]*?)\]\)\)/.exec(sql);
    if (!m) return 'function not found';
    const keys = (m[1].match(/'([a-z_]+)'/g) || []).map(x => x.slice(1, -1));
    const got = Object.keys(pp().appointment);
    const miss = got.filter(k => keys.indexOf(k) === -1);
    return (miss.length === 0 && keys.indexOf('port') !== -1) || 'missing ' + J(miss);
  });

  section('4. front end: the card reading keeps the port (appt-cards.js readingOf)');
  await check('readingOf(fresh answer) and readingOf(reused answer: ai_detail only) keep appointment.port', () => {
    const win = { MarsaI18n: { register() {}, t: k => k, has: () => false, lang: () => 'ar' } };
    const ctx = { window: win, Intl, Date, Math, String, Object, Array, JSON, Number, parseInt, isFinite, isNaN, Promise, setTimeout, clearTimeout, encodeURIComponent };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets', 'js', 'appt-cards.js'), 'utf8'), ctx, { filename: 'appt-cards.js' });
    const P = win.MarsaApptCards.pure;
    const r = pp();
    const a = P.readingOf(JSON.parse(J(r))), b = P.readingOf({ ai_detail: JSON.parse(J(r.ai_detail)) });
    return (a.appointment.port === 'Jeddah Islamic Port' && b.appointment.port === 'Jeddah Islamic Port' && J(a).length <= 60000) || J([a.appointment.port, b.appointment.port]);
  });
  await check('handler: a reused reading returns ai_detail.appointment as stored (the port survives the no-charge re-read)', () => {
    const src = fs.readFileSync(path.join(SUPA, 'functions', 'ai-extract', 'handler.js'), 'utf8');
    return /appointment: isV3 && det\.appointment && typeof det\.appointment === 'object' \? det\.appointment : null/.test(src) || 'reusedBody changed';
  });

  section('5. PGlite: the statement reads the card port');
  let PGlite;
  try { ({ PGlite } = require('@electric-sql/pglite')); } catch (e) { PGlite = null; }
  if (!PGlite) {
    await check('PGlite available (NODE_PATH)', () => 'cannot load @electric-sql/pglite');
  } else {
    const migFiles = () => fs.readdirSync(MIG_DIR).filter(f => /^\d+_.*\.sql$/.test(f)).sort();
    const boot = async upTo => {
      const d = new PGlite();
      await d.exec(fs.readFileSync(path.join(SUPA, 'tests', 'shim.sql'), 'utf8'));
      for (const f of migFiles().filter(f => f <= upTo && f !== '20261129000100_mfa_off.sql')) await d.exec(fs.readFileSync(path.join(MIG_DIR, f), 'utf8'));
      return d;
    };
    const one = async (d, sql, p) => (await d.query(sql, p || [])).rows[0];
    const db = await boot(MIG);
    const appt = pp().appointment;
    await check('app.extraction_appt_detail_ok(postProcess appointment with a port / with port null) = true; a 301-char port = false', async () => {
      const r = await one(db, `SELECT app.extraction_appt_detail_ok($1::jsonb) a, app.extraction_appt_detail_ok($2::jsonb) b, app.extraction_appt_detail_ok($3::jsonb) c`,
        [J(appt), J(pp({ port: '' }).appointment), J(Object.assign({}, appt, { port: 'x'.repeat(301) }))]);
      return (r.a === true && r.b === true && r.c === false) || J(r);
    });
    await check('the whole ai_detail of the card passes app.extraction_detail_ok (document_extractions CHECK)', async () => {
      const r = await one(db, `SELECT app.extraction_detail_ok($1::jsonb) ok`, [J(pp().ai_detail)]);
      return r.ok === true || J(r);
    });
    await check('app.appt_review_check accepts a port / declaration_no / bl_number review', async () => {
      await db.query(`SELECT app.appt_review_check($1::jsonb)`, [J({ port: 'King Abdulaziz Port', declaration_no: '3012345', bl_number: 'TESTBL1' })]);
      return true;
    });
    const card = (reading, review) => J({ id: '0b5e0000-0000-4000-8000-00000000c001', reading, review: review || {} });
    await check('app.tts_card_val: the card port from the reading; the staff review wins (null = cleared); no reading port → null', async () => {
      const q = `SELECT app.tts_card_val(jsonb_populate_record(NULL::public.appointment_draft_cards, $1::jsonb), 'port', 'port', NULL) v`;
      const a = await one(db, q, [card({ appointment: appt })]);
      const b = await one(db, q, [card({ appointment: appt }, { port: 'ميناء الملك عبدالعزيز بالدمام' })]);
      const c = await one(db, q, [card({ appointment: appt }, { port: null })]);
      const d = await one(db, q, [card({ appointment: pp({ port: '' }).appointment })]);
      return (a.v === 'Jeddah Islamic Port' && b.v === 'ميناء الملك عبدالعزيز بالدمام' && c.v === null && d.v === null) || J([a, b, c, d]);
    });
    await check('app.tts_nums: [declaration, B/L, container, port] of the card reading (the exit section numbers + the port)', async () => {
      const r = await one(db, `SELECT app.tts_nums(jsonb_populate_record(NULL::public.port_appointments, '{}'::jsonb),
                                                   jsonb_populate_record(NULL::public.appointment_draft_cards, $1::jsonb)) n`, [card({ appointment: appt })]);
      return (Array.isArray(r.n) && r.n[3] === 'Jeddah Islamic Port' && r.n[2] === OC1) || J(r);
    });
    await db.close();
    const prev = migFiles().filter(f => f < MIG).pop();
    const old = await boot(prev);
    await check('deploy order: the database before ' + MIG + ' (' + prev + ') refuses appointment.port → apply the migration before redeploying ai-extract', async () => {
      const r = await one(old, `SELECT app.extraction_appt_detail_ok($1::jsonb) a, app.extraction_appt_detail_ok($2::jsonb) b`,
        [J(appt), J((() => { const o = Object.assign({}, appt); delete o.port; return o; })())]);
      return (r.a === false && r.b === true) || J(r);
    });
    await old.close();
  }

  await check('no network call was made', () => fetchCalls === 0 || fetchCalls + ' calls');
  console.log('\n' + '-'.repeat(70));
  if (fails.length) { console.log('FAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
  console.log((nFail ? 'FAILED' : 'OK') + ' — ' + nPass + ' passed, ' + nFail + ' failed');
  process.exit(nFail ? 1 : 0);
})();
