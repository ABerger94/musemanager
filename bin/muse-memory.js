#!/usr/bin/env node
'use strict';
// muse-memory — the deliberate read/write path for shared memory, run by a team agent over SSH.
//
// It is a thin client over the Muse Manager companion API (the same token-authed HTTP server the
// phone uses). The agent supplies its paired-device token; the server derives the author from that
// token and enforces Tier 3, trust, collisions and the supersede invariant. This CLI holds no
// policy of its own.
//
//   Env:
//     MUSE_MEMORY_URL    base URL of the companion server (e.g. http://127.0.0.1:3939)
//     MUSE_MEMORY_TOKEN  the paired device's token (from the device-token store; no new credential)
//     MUSE_MEMORY_INSECURE=1  accept the companion's self-signed TLS cert (localhost/Tailscale)
//
//   Usage:
//     muse-memory search "<query>" [--kind fact|decision|open] [--limit N]
//     muse-memory list [--kind ...] [--limit N]
//     muse-memory get <id>
//     muse-memory add --kind <k> "<text>" [--keep-both]
//     muse-memory supersede <id> --kind <k> "<text>"
//     muse-memory propose --kind <k> "<text>"

const BASE = process.env.MUSE_MEMORY_URL || 'http://127.0.0.1:3939';
const TOKEN = process.env.MUSE_MEMORY_TOKEN || '';
if (process.env.MUSE_MEMORY_INSECURE === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

function die(msg) {
  process.stderr.write(`muse-memory: ${msg}\n`);
  process.exit(1);
}

// Pull named --flags out of argv; the rest are positionals.
function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-both') flags.keepBoth = true;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { pos, flags };
}

async function api(path, { method = 'GET', json } = {}) {
  if (!TOKEN) die('MUSE_MEMORY_TOKEN is not set (use a paired device token).');
  let r;
  try {
    r = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
  } catch (e) {
    die(`cannot reach ${BASE} (${e.message}). Set MUSE_MEMORY_URL, and MUSE_MEMORY_INSECURE=1 for a self-signed cert.`);
  }
  const body = await r.json().catch(() => null);
  if (r.status === 401) die('unauthorized — the token is missing, wrong or revoked.');
  if (!r.ok) die(`${r.status} ${(body && body.error) || ''}`.trim());
  return body;
}

const out = (v) => process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`);
const q = (o) =>
  Object.entries(o)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parse(rest);
  switch (cmd) {
    case 'search':
      return out(await api(`/api/memory/search?${q({ q: pos[0] || '', kind: flags.kind, limit: flags.limit })}`));
    case 'list':
      return out(await api(`/api/memory/entries?${q({ kind: flags.kind, limit: flags.limit })}`));
    case 'get':
      if (!pos[0]) die('usage: muse-memory get <id>');
      return out(await api(`/api/memory/${Number(pos[0])}`));
    case 'add':
      if (!pos[0] && !flags.text) die('usage: muse-memory add --kind <k> "<text>" [--keep-both]');
      return out(
        await api('/api/memory/add', { method: 'POST', json: { kind: flags.kind || 'fact', text: flags.text || pos[0], keepBoth: !!flags.keepBoth } }),
      );
    case 'supersede':
      if (!pos[0]) die('usage: muse-memory supersede <id> --kind <k> "<text>"');
      return out(await api('/api/memory/supersede', { method: 'POST', json: { id: Number(pos[0]), kind: flags.kind || 'fact', text: flags.text || pos[1] } }));
    case 'propose':
      if (!pos[0] && !flags.text) die('usage: muse-memory propose --kind <k> "<text>"');
      return out(await api('/api/memory/propose', { method: 'POST', json: { kind: flags.kind || 'fact', text: flags.text || pos[0] } }));
    default:
      die('commands: search | list | get | add | supersede | propose  (run with no args for usage)');
  }
}

main();
