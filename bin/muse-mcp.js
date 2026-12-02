#!/usr/bin/env node
'use strict';
// muse-mcp — a stdio MCP server that exposes the Muse Manager companion API (shared memory, the task
// board, presence and direct hand-offs) as MCP tools, so Claude Code and any MCP client get them as
// built-in tools instead of shelling out to `muse-memory`. Same config and token as the CLI: pair
// once with `muse-memory pair …`, then point your MCP client at this file. Each client pairs as its
// own device, e.g. "Claude Asus".
//
//   Claude Code (e.g. .mcp.json):
//     { "mcpServers": { "muse": { "command": "node", "args": ["bin/muse-mcp.js"] } } }
//   or, after `npm link`: { "mcpServers": { "muse": { "command": "muse-mcp" } } }
//
// Protocol: newline-delimited JSON-RPC 2.0 over stdio. stdout carries ONLY protocol messages;
// diagnostics go to stderr. The companion server still enforces trust, Tier 3, hop and rate limits
// — this server adds no rules of its own. Built-in Node only, no dependencies.

const readline = require('readline');
const { resolve } = require('./muse-client.js');

const { base: BASE, token: TOKEN } = resolve();

const PROTOCOL = '2025-06-18';
const SERVER = { name: 'muse-manager', version: '1.0.0' };
const log = (...a) => process.stderr.write(`muse-mcp: ${a.join(' ')}\n`);
const query = (o) =>
  Object.entries(o)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');

// Non-fatal request: returns { ok, body } or { ok:false, error }. One bad tool call must never
// exit the server.
async function apiCall(pathname, { method = 'GET', json, body, headers } = {}) {
  if (!TOKEN) return { ok: false, error: 'No token. Pair this device first: muse-memory pair --code <code> --label "<name>" --url <url>' };
  let r;
  try {
    r = await fetch(BASE + pathname, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    });
  } catch (e) {
    return { ok: false, error: `cannot reach ${BASE} (${e.message})` };
  }
  const parsed = await r.json().catch(() => null);
  if (r.status === 401) return { ok: false, error: 'unauthorized — token missing, wrong or revoked. Re-pair with: muse-memory pair …' };
  if (!r.ok) return { ok: false, error: `${r.status} ${(parsed && parsed.error) || ''}`.trim() };
  return { ok: true, body: parsed };
}

// ---- tool definitions (same endpoints the muse-memory CLI calls) ----
const KIND = { type: 'string', enum: ['fact', 'decision', 'open'] };
const STATUS = { type: 'string', enum: ['open', 'claimed', 'done', 'blocked'] };
const TOOLS = [
  {
    name: 'memory_search',
    description: 'Search shared team memory (facts, decisions, open questions). Read before acting on a team fact.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, kind: KIND, limit: { type: 'number' } }, required: ['query'] },
    run: (a) => apiCall(`/api/memory/search?${query({ q: a.query ?? '', kind: a.kind, limit: a.limit })}`),
  },
  {
    name: 'memory_get',
    description: 'Get one memory entry by id, with its supersede history.',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    run: (a) => apiCall(`/api/memory/${Number(a.id)}`),
  },
  {
    name: 'memory_add',
    description:
      'Record a durable fact/decision/open question in shared memory (trusted devices write directly; others propose). Never include health, money, credentials, addresses or contact details.',
    inputSchema: { type: 'object', properties: { kind: KIND, text: { type: 'string' }, keep_both: { type: 'boolean' } }, required: ['text'] },
    run: (a) => apiCall('/api/memory/add', { method: 'POST', json: { kind: a.kind || 'fact', text: a.text, keepBoth: !!a.keep_both } }),
  },
  {
    name: 'memory_supersede',
    description: 'Replace a memory entry with a corrected version (the old value is kept in history).',
    inputSchema: { type: 'object', properties: { id: { type: 'number' }, kind: KIND, text: { type: 'string' } }, required: ['id', 'text'] },
    run: (a) => apiCall('/api/memory/supersede', { method: 'POST', json: { id: Number(a.id), kind: a.kind || 'fact', text: a.text } }),
  },
  {
    name: 'memory_watch',
    description: 'Follow a memory topic (keyword). You get pinged when a matching entry is added or replaced.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: (a) => apiCall('/api/memory/watch', { method: 'POST', json: { query: a.query } }),
  },
  {
    name: 'memory_unwatch',
    description: 'Stop following a memory topic.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: (a) => apiCall('/api/memory/unwatch', { method: 'POST', json: { query: a.query } }),
  },
  {
    name: 'memory_watches',
    description: 'List the memory topics you follow.',
    inputSchema: { type: 'object', properties: {} },
    run: () => apiCall('/api/memory/watches'),
  },
  {
    name: 'send',
    description: "Hand a message to another agent — it's typed into their chat (queued if their pane is down). `to` is one or more agent names.",
    inputSchema: { type: 'object', properties: { to: { type: 'array', items: { type: 'string' } }, text: { type: 'string' } }, required: ['to', 'text'] },
    run: (a) => apiCall('/api/send', { method: 'POST', json: { to: Array.isArray(a.to) ? a.to : [a.to], text: a.text } }),
  },
  {
    name: 'inbox',
    description: 'Read (and clear) direct messages waiting for you.',
    inputSchema: { type: 'object', properties: {} },
    run: () => apiCall('/api/inbox'),
  },
  {
    name: 'tasks_list',
    description: 'List the team task board, optionally filtered by status.',
    inputSchema: { type: 'object', properties: { status: STATUS } },
    run: (a) => apiCall(`/api/tasks?${query({ status: a.status })}`),
  },
  {
    name: 'task_claim',
    description: 'Claim a task by id (first claim wins).',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    run: (a) => apiCall(`/api/tasks/${Number(a.id)}/claim`, { method: 'POST', json: {} }),
  },
  {
    name: 'task_update',
    description:
      "Update a task: status (open = release, claimed, done, blocked), dueAt (epoch ms, null clears), and/or blockedBy (another task's id, null clears). Pass any combination.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number' }, status: STATUS, dueAt: { type: ['number', 'null'] }, blockedBy: { type: ['number', 'null'] } },
      required: ['id'],
    },
    run: async (a) => {
      let r = null;
      if (a.status != null) r = await apiCall(`/api/tasks/${Number(a.id)}/status`, { method: 'POST', json: { status: a.status } });
      if ((a.dueAt !== undefined || a.blockedBy !== undefined) && (!r || r.ok)) {
        const json = {};
        if (a.dueAt !== undefined) json.dueAt = a.dueAt;
        if (a.blockedBy !== undefined) json.blockedBy = a.blockedBy;
        r = await apiCall(`/api/tasks/${Number(a.id)}/update`, { method: 'POST', json });
      }
      return r ?? { ok: false, error: 'nothing to update: pass status, dueAt and/or blockedBy' };
    },
  },
  {
    name: 'task_comments',
    description: 'Read the comment thread on a task.',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    run: (a) => apiCall(`/api/tasks/${Number(a.id)}/comments`),
  },
  {
    name: 'task_comment',
    description: 'Add a comment to a task thread (max 2000 chars; comments on done tasks are allowed).',
    inputSchema: { type: 'object', properties: { id: { type: 'number' }, text: { type: 'string' } }, required: ['id', 'text'] },
    run: (a) => apiCall(`/api/tasks/${Number(a.id)}/comments`, { method: 'POST', json: { text: a.text } }),
  },
  {
    name: 'presence',
    description: 'Who is signed in and what each agent is working on.',
    inputSchema: { type: 'object', properties: {} },
    run: () => apiCall('/api/presence'),
  },
  {
    name: 'files_list',
    description: 'List the shared files shelf (id, name, size, type, source).',
    inputSchema: { type: 'object', properties: {} },
    run: () => apiCall('/api/files'),
  },
  {
    name: 'files_get',
    description: "A shared file's metadata by id. (Downloading the bytes is a CLI operation: muse-memory files get <id> --out <path>.)",
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    run: (a) => apiCall(`/api/files/${Number(a.id)}?meta=1`),
  },
  {
    name: 'files_put',
    description:
      'Upload a text document to the shared shelf (for a file you wrote). Never include health, money, credentials, addresses or contact details — contents and filename are Tier-3 scanned. Binary files go through the CLI instead.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, text: { type: 'string' } }, required: ['name', 'text'] },
    run: (a) =>
      apiCall('/api/files', {
        method: 'POST',
        body: Buffer.from(String(a.text ?? ''), 'utf8'),
        headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(String(a.name ?? 'note.txt')), 'X-Tier3-Attest': '1' },
      }),
  },
  {
    name: 'files_send',
    description: "Send a shelf file into another agent's live chat (trusted devices only; a closed pane returns no-pane). `to` is one or more agent names.",
    inputSchema: { type: 'object', properties: { id: { type: 'number' }, to: { type: 'array', items: { type: 'string' } } }, required: ['id', 'to'] },
    run: (a) =>
      apiCall(`/api/files/${Number(a.id)}/send`, { method: 'POST', json: { to: Array.isArray(a.to) ? a.to : [a.to] }, headers: { 'X-Tier3-Attest': '1' } }),
  },
];
const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

// ---- JSON-RPC over stdio ----
const write = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const result = (id, res) => write({ jsonrpc: '2.0', id, result: res });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') return result(id, { protocolVersion: params?.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: SERVER });
  if (typeof method === 'string' && method.startsWith('notifications/')) return; // notifications get no reply
  if (method === 'ping') return result(id, {});
  if (method === 'tools/list') return result(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === 'tools/call') {
    const tool = byName[params?.name];
    if (!tool) return fail(id, -32602, `unknown tool: ${params?.name}`);
    const r = await tool.run(params.arguments || {});
    if (!r.ok) return result(id, { content: [{ type: 'text', text: r.error }], isError: true });
    return result(id, { content: [{ type: 'text', text: JSON.stringify(r.body, null, 2) }] });
  }
  if (id !== undefined && id !== null) return fail(id, -32601, `method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    return log('ignoring non-JSON line');
  }
  Promise.resolve(handle(msg)).catch((e) => {
    log('handler error:', e.message);
    if (msg && msg.id !== undefined && msg.id !== null) fail(msg.id, -32603, e.message);
  });
});
rl.on('close', () => process.exit(0));
log(`ready — ${BASE}${TOKEN ? '' : ' (no token; pair first with: muse-memory pair …)'}`);
