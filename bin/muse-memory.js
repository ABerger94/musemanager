#!/usr/bin/env node
'use strict';
// muse-memory — the deliberate read/write path for shared memory, run by a team agent over SSH.
//
// Thin client over the Muse Manager companion API (the token-authed HTTPS server the phone uses).
// The server derives the author from the token and enforces Tier 3, trust, collisions and the
// supersede invariant; this CLI holds no policy of its own.
//
//   Install it as a command (so you type `muse-memory`, not `node bin/muse-memory.js`):
//     cd musemanager && npm link        # symlinks the `muse-memory` bin onto your PATH
//   (package.json's "bin" maps muse-memory -> this file; `npm link` or a global install exposes it.)
//
//   First time, on each agent's own machine — pair to get and store a token:
//     muse-memory pair --code <PAIRING_CODE> --label "Boo VM" --url https://host.ts.net:3939
//   (Generate the code in the app: Settings → Pair a phone. New devices are trusted by default.)
//
//   After that, calls need no env — url + token are read from the config file:
//     muse-memory search "<query>" [--kind fact|decision|open] [--limit N]
//     muse-memory list [--kind ...] [--limit N]
//     muse-memory get <id>
//     muse-memory add --kind <k> "<text>" [--keep-both]
//     muse-memory supersede <id> --kind <k> "<text>"
//     muse-memory propose --kind <k> "<text>"
//     muse-memory watch "<topic>" | unwatch "<topic>" | watches   # follow memory topics
//     muse-memory send "<Name>[,Name2]" "<text>"   # hand a message to another agent's chat
//     muse-memory inbox                             # read (and clear) messages waiting for you
//     muse-memory files put <file> | list | get <id> [--out <path>] | send <id|file> --to "Boo"
//     muse-memory whoami            # show the configured url + which config file
//
//   Config file: $MUSE_MEMORY_CONFIG, else ~/.muse-memory.json (chmod 600; holds the raw token).
//   Overrides (per call): --url, env MUSE_MEMORY_URL / MUSE_MEMORY_TOKEN, --insecure /
//   MUSE_MEMORY_INSECURE=1 (accept a self-signed cert — only needed when reaching the server by IP).

const fs = require('fs');
const path = require('path');
const { CONFIG, writeCfg, resolve } = require('./muse-client.js');

function die(msg) {
  process.stderr.write(`muse-memory: ${msg}\n`);
  process.exit(1);
}

function parse(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-both') flags.keepBoth = true;
    else if (a === '--insecure') flags.insecure = true;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i];
    else pos.push(a);
  }
  return { pos, flags };
}

const out = (v) => process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`);
// A write result that the server rejected for length is never silently stored — fail loudly.
const writeOut = (r) =>
  r && r.status === 'too_long'
    ? die(`entry too long (${r.length} chars, max ${r.max}). Nothing was recorded — shorten it or split it across entries.`)
    : out(r);
const query = (o) =>
  Object.entries(o)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
// --due accepts epoch ms, an ISO date/time, or "none" (clear). Stored server-side as epoch ms.
const parseDue = (v) => {
  if (v == null) return undefined;
  if (v === 'none') return null;
  if (/^\d+$/.test(v)) return Number(v);
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) die(`--due: cannot parse "${v}" (use epoch ms, an ISO date/time, or "none")`);
  return ms;
};
const parseBlockedBy = (v) => {
  if (v == null) return undefined;
  if (v === 'none') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) die(`--blocked-by: "${v}" is not a task id (use a task id or "none")`);
  return n;
};

async function request(base, token, pathname, { method = 'GET', json, headers = {} } = {}) {
  let r;
  try {
    r = await fetch(base + pathname, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : undefined,
    });
  } catch (e) {
    die(`cannot reach ${base} (${e.message}). Check --url / MUSE_MEMORY_URL; add --insecure if reaching it by IP.`);
  }
  const body = await r.json().catch(() => null);
  if (r.status === 401) die('unauthorized — the token is missing, wrong or revoked. Re-pair with: muse-memory pair …');
  if (!r.ok) die(`${r.status} ${(body && body.error) || ''}`.trim());
  return body;
}

// Upload a local file to the shared shelf (raw bytes + X-Filename, like /api/attachments). The
// X-Tier3-Attest header is the agent's attestation that the file carries no Tier 3 data.
async function uploadFile(base, token, filePath) {
  let bytes;
  try {
    bytes = fs.readFileSync(filePath);
  } catch (e) {
    die(`cannot read ${filePath}: ${e.message}`);
  }
  let r;
  try {
    r = await fetch(`${base}/api/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(path.basename(filePath)),
        'X-Tier3-Attest': '1',
      },
      body: bytes,
    });
  } catch (e) {
    die(`cannot reach ${base} (${e.message})`);
  }
  const body = await r.json().catch(() => null);
  if (r.status === 401) die('unauthorized — re-pair with: muse-memory pair …');
  if (!r.ok) die(`${r.status} ${(body && body.error) || ''}`.trim());
  if (body && body.status === 'blocked') die(`refused — the ${body.where} looks like sensitive (${body.category}) data and can't be shared.`);
  return body; // { status:'ok', id, name }
}

// Download a shelf file's bytes to --out (or stdout). Requires a trusted device.
async function downloadFile(base, token, id, outPath) {
  let r;
  try {
    r = await fetch(`${base}/api/files/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  } catch (e) {
    die(`cannot reach ${base} (${e.message})`);
  }
  if (r.status === 401) die('unauthorized — re-pair with: muse-memory pair …');
  if (r.status === 403) die('downloading a shared file needs a trusted device.');
  if (!r.ok) {
    const b = await r.json().catch(() => null);
    die(`${r.status} ${(b && b.error) || ''}`.trim());
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (outPath) {
    fs.writeFileSync(outPath, buf);
    return out(`Saved ${buf.length} bytes to ${outPath}`);
  }
  process.stdout.write(buf);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = parse(rest);
  const { base, token, insecure } = resolve(flags);

  // Pairing needs no token; it mints and stores one.
  if (cmd === 'pair') {
    if (!flags.code || !flags.label) die('usage: muse-memory pair --code <code> --label <name> [--url <url>] [--insecure]');
    const r = await request(base, null, '/api/pair', { method: 'POST', json: { code: flags.code, label: flags.label } });
    if (!r || !r.token) die('pairing failed — no token returned (code expired or already used?).');
    writeCfg({ url: base, token: r.token, ...(insecure ? { insecure: true } : {}) });
    return out(`Paired as "${flags.label}". Token saved to ${CONFIG}. You can now run: muse-memory search "…"`);
  }
  if (cmd === 'whoami') return out({ url: base, config: CONFIG, hasToken: !!token });

  if (!token) die(`no token. First run: muse-memory pair --code <code> --label "<name>" --url ${base}`);
  const api = (p, opts) => request(base, token, p, opts);

  switch (cmd) {
    case 'search':
      return out(await api(`/api/memory/search?${query({ q: pos[0] || '', kind: flags.kind, limit: flags.limit })}`));
    case 'list':
      return out(await api(`/api/memory/entries?${query({ kind: flags.kind, limit: flags.limit })}`));
    case 'get':
      if (!pos[0]) die('usage: muse-memory get <id>');
      return out(await api(`/api/memory/${Number(pos[0])}`));
    case 'add':
      if (!pos[0] && !flags.text) die('usage: muse-memory add --kind <k> "<text>" [--keep-both]');
      return writeOut(
        await api('/api/memory/add', { method: 'POST', json: { kind: flags.kind || 'fact', text: flags.text || pos[0], keepBoth: !!flags.keepBoth } }),
      );
    case 'supersede':
      if (!pos[0]) die('usage: muse-memory supersede <id> --kind <k> "<text>"');
      return writeOut(
        await api('/api/memory/supersede', { method: 'POST', json: { id: Number(pos[0]), kind: flags.kind || 'fact', text: flags.text || pos[1] } }),
      );
    case 'propose':
      if (!pos[0] && !flags.text) die('usage: muse-memory propose --kind <k> "<text>"');
      return out(await api('/api/memory/propose', { method: 'POST', json: { kind: flags.kind || 'fact', text: flags.text || pos[0] } }));
    // Follow a memory topic: get pinged when a matching entry is added or replaced.
    case 'watch':
      if (!pos[0]) die('usage: muse-memory watch "<topic>"');
      return out(await api('/api/memory/watch', { method: 'POST', json: { query: pos[0] } }));
    case 'unwatch':
      if (!pos[0]) die('usage: muse-memory unwatch "<topic>"');
      return out(await api('/api/memory/unwatch', { method: 'POST', json: { query: pos[0] } }));
    case 'watches':
      return out(await api('/api/memory/watches'));
    // Team task board: claim before work (first claim wins); a claim untouched 4h is released.
    case 'tasks':
      return out(await api(`/api/tasks?${query({ status: flags.status })}`));
    case 'task-add':
      if (!pos[0] && !flags.title)
        die('usage: muse-memory task-add "<title>" [--detail "<detail>"] [--team "<team>"] [--due <epoch-ms|ISO>] [--blocked-by <id>]');
      return writeOut(
        await api('/api/tasks', {
          method: 'POST',
          json: {
            title: flags.title || pos[0],
            detail: flags.detail || pos[1] || '',
            team: flags.team,
            dueAt: parseDue(flags.due),
            blockedBy: parseBlockedBy(flags['blocked-by']),
          },
        }),
      );
    case 'task-set': {
      if (!pos[0]) die('usage: muse-memory task-set <id> [--due <epoch-ms|ISO|none>] [--blocked-by <id|none>]');
      const json = {};
      const dueAt = parseDue(flags.due);
      if (dueAt !== undefined) json.dueAt = dueAt;
      const blockedBy = parseBlockedBy(flags['blocked-by']);
      if (blockedBy !== undefined) json.blockedBy = blockedBy;
      if (!Object.keys(json).length) die('task-set: nothing to set — pass --due and/or --blocked-by');
      return writeOut(await api(`/api/tasks/${Number(pos[0])}/update`, { method: 'POST', json }));
    }
    case 'task-claim':
      if (!pos[0]) die('usage: muse-memory task-claim <id>');
      return out(await api(`/api/tasks/${Number(pos[0])}/claim`, { method: 'POST', json: {} }));
    case 'task-done':
      if (!pos[0]) die('usage: muse-memory task-done <id>');
      return out(await api(`/api/tasks/${Number(pos[0])}/status`, { method: 'POST', json: { status: 'done' } }));
    case 'task-block':
      if (!pos[0]) die('usage: muse-memory task-block <id> [--reason "<why>"]');
      return out(await api(`/api/tasks/${Number(pos[0])}/status`, { method: 'POST', json: { status: 'blocked', reason: flags.reason } }));
    case 'task-release':
      if (!pos[0]) die('usage: muse-memory task-release <id>');
      return out(await api(`/api/tasks/${Number(pos[0])}/status`, { method: 'POST', json: { status: 'open' } }));
    case 'task-touch':
      if (!pos[0]) die('usage: muse-memory task-touch <id>  (owner only; resets the 4h stale-claim clock)');
      return out(await api(`/api/tasks/${Number(pos[0])}/touch`, { method: 'POST', json: {} }));
    case 'task-comments':
      if (!pos[0]) die('usage: muse-memory task-comments <id>');
      return out(await api(`/api/tasks/${Number(pos[0])}/comments`));
    case 'task-comment':
      if (!pos[0] || (!pos[1] && !flags.text)) die('usage: muse-memory task-comment <id> "<text>"');
      return writeOut(await api(`/api/tasks/${Number(pos[0])}/comments`, { method: 'POST', json: { text: flags.text || pos[1] } }));
    case 'presence':
      return out(await api('/api/presence'));
    // Direct hand-offs: deliver a message into another agent's chat (queued if its pane is down).
    case 'send':
      if (!pos[0] || !pos[1]) die('usage: muse-memory send "<Name>[,Name2]" "<text>"');
      return writeOut(
        await api('/api/send', {
          method: 'POST',
          json: {
            to: pos[0]
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            text: pos[1],
          },
        }),
      );
    case 'inbox':
      return out(await api('/api/inbox'));
    // Shared files shelf: put (upload), list, get (download, trusted), send (into a live pane, trusted).
    case 'files': {
      const sub = pos[0];
      if (sub === 'list') return out(await api('/api/files'));
      if (sub === 'put') {
        if (!pos[1]) die('usage: muse-memory files put <file>');
        return out(await uploadFile(base, token, pos[1]));
      }
      if (sub === 'get') {
        if (!pos[1]) die('usage: muse-memory files get <id> [--out <path>]');
        return downloadFile(base, token, Number(pos[1]), flags.out);
      }
      if (sub === 'send') {
        if (!pos[1] || !flags.to) die('usage: muse-memory files send <id|file> --to "<Name>[,Name2]"');
        let id = Number(pos[1]);
        if (!Number.isInteger(id) || id <= 0) id = (await uploadFile(base, token, pos[1])).id; // a path → upload first
        return out(
          await api(`/api/files/${id}/send`, {
            method: 'POST',
            json: {
              to: String(flags.to)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            },
            headers: { 'X-Tier3-Attest': '1' },
          }),
        );
      }
      return die('usage: muse-memory files <put <file> | list | get <id> [--out <path>] | send <id|file> --to "<Name>">');
    }
    default:
      die(
        'commands: pair | whoami | search | list | get | add | supersede | propose | watch | unwatch | watches | send | inbox | files | tasks | task-add | task-set | task-claim | task-touch | task-done | task-block | task-release | task-comments | task-comment | presence',
      );
  }
}

main();
