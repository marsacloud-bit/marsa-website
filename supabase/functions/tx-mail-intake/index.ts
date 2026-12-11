// Marsa — «إيميل المعاملات» receive-only intake Edge Function (tx-mail-intake). docs/online/TX_MAIL_INTAKE_AR.md
//
// - Route: POST /run only (anything else 404 / 405). Deployed with "Verify JWT" OFF: the caller (pg_cron job
//   'marsa_tx_mail') sends header x-tx-mail-token, checked by RPC tx_mail_cron_ok against Vault 'tx_mail_cron_token'.
// - Writes go ONLY through the service RPCs tx_mail_* (granted to service_role), with the injected
//   SUPABASE_SERVICE_ROLE_KEY, and one Storage upload per file (bucket 'documents', upsert false, at the exact path SQL
//   returned).
// - IMAP is read-only (imap-read.js: a command allowlist; EXAMINE + BODY.PEEK only). There is no outgoing mail at all.
// - Secrets (owner-entered, read here only, never logged, never returned): MARSA_TX_MAIL_ADDRESS, MARSA_TX_MAIL_PASSWORD,
//   MARSA_TX_MAIL_ORG (the org's slug or id: the mailbox is bound to that org on the server side),
//   MARSA_TX_MAIL_AUTHSERV_ID (DMARC; without it no sender is verified and known senders are held too); optional
//   MARSA_TX_MAIL_MAX_FILE_MB (1..25, default 15).
// - The flow itself is in intake-run.js (tested in node against a loopback fake IMAP server).
// Bundle for the Dashboard: python3 scripts/bundle-edge-function.py tx-mail-intake > /tmp/tx-mail-intake.ts

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import './imap-read.js';
import './mail-parse.js';
import './intake-rules.js';
import './intake-run.js';

// deno-lint-ignore no-explicit-any
const M: any = (globalThis as any).MarsaTxMail;

const CONNECT_MS = 10000;
const IDLE_MS = 60000;

type Sock = { read(): Promise<Uint8Array | null>; write(b: Uint8Array): Promise<void>; close(): void };

// connect(host, port, {timeoutMs}) for imap-read.js: Deno.connectTls (implicit TLS) with a connect timeout and an idle
// timeout per read / write (the socket is closed on expiry). Errors carry fixed messages only.
function denoConnect(host: string, port: number, opts?: { timeoutMs?: number }): Promise<Sock> {
  const connectMs = Math.max(1, Math.min(CONNECT_MS, Number(opts?.timeoutMs) || CONNECT_MS));
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => { settled = true; reject(new Error('tls connect timeout')); }, connectMs);
    Deno.connectTls({ hostname: host, port }).then((conn) => {
      clearTimeout(timer);
      if (settled) { try { conn.close(); } catch { /* already closed */ } return; }
      settled = true;
      let closed = false;
      const close = () => { if (!closed) { closed = true; try { conn.close(); } catch { /* already closed */ } } };
      const idle = <T>(p: Promise<T>): Promise<T> => {
        let t: number | undefined;
        const to = new Promise<T>((_, rej) => { t = setTimeout(() => { close(); rej(new Error('tls idle timeout')); }, IDLE_MS); });
        return Promise.race([p, to]).finally(() => clearTimeout(t));
      };
      const buf = new Uint8Array(65536);
      resolve({
        read: async () => {
          if (closed) return null;
          try {
            const n = await idle(conn.read(buf));
            return n === null ? null : buf.slice(0, n);
          } catch { close(); return null; }
        },
        write: async (b: Uint8Array) => {
          if (closed) throw new Error('tls socket closed');
          let off = 0;
          try {
            while (off < b.length) off += await idle(conn.write(b.subarray(off)));
          } catch { close(); throw new Error('tls write failed'); }
        },
        close,
      });
    }).catch(() => { clearTimeout(timer); if (!settled) { settled = true; reject(new Error('tls connect failed')); } });
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

Deno.serve(async (req: Request): Promise<Response> => {
  const path = new URL(req.url).pathname.replace(/^\/(functions\/v1\/)?tx-mail-intake/, '').replace(/\/+$/, '') || '/';
  if (!M || typeof M.handleRequest !== 'function') return json({ ok: false, code: 'not_loaded' }, 500);
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!url || !key) return json({ ok: false, code: 'not_configured' }, 500);
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await sb.rpc(name, args);
    if (error) {
      const m = /MRS_[A-Z_]+/.exec(String(error.message ?? ''));
      throw new Error(m ? m[0] : 'rpc_failed');
    }
    return data;
  };
  const upload = async (storagePath: string, bytes: Uint8Array, mime: string) => {
    const { error } = await sb.storage.from('documents').upload(storagePath, bytes, { contentType: mime, upsert: false });
    if (!error) return { ok: true };
    // deno-lint-ignore no-explicit-any
    const e = error as any;
    const status = String(e.statusCode ?? e.status ?? '');
    const msg = String(e.message ?? '').toLowerCase();
    return { ok: false, exists: status === '409' || /already exists|duplicate/.test(msg) };
  };

  try {
    const r = await M.handleRequest({
      method: req.method, path, token: req.headers.get('x-tx-mail-token') ?? '',
      env: (k: string) => Deno.env.get(k) ?? '', rpc, upload, connect: denoConnect,
      now: () => Date.now(), log: (code: string) => console.error('tx-mail-intake: ' + code),
    });
    return json(r.body, r.status);
  } catch {
    console.error('tx-mail-intake: internal');
    return json({ ok: false, code: 'internal' }, 500);
  }
});
