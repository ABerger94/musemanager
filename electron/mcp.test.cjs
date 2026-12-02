const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Integration test for bin/muse-mcp.js: stand up a stub companion API, point the MCP server at it
// with a temp config, and drive the stdio JSON-RPC protocol (initialize, tools/list, tools/call).
test('muse-mcp: initialize, tools/list, and tool calls reach the companion API with the token', async () => {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, headers: req.headers, body });
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/api/memory/search')) return res.end(JSON.stringify([{ id: 1, text: 'the API base is /v2', kind: 'fact' }]));
      if (req.url === '/api/send') return res.end(JSON.stringify({ status: 'ok', results: [{ to: 'Boo', status: 'delivered' }] }));
      if (req.url === '/api/files')
        return res.end(JSON.stringify(req.method === 'POST' ? { status: 'ok', id: 9, name: 'note.txt' } : [{ id: 9, name: 'note.txt', size: 4 }]));
      if (req.url === '/api/tasks/3/status') return res.end(JSON.stringify({ status: 'ok', task: { id: 3, status: 'done' } }));
      if (req.url === '/api/tasks/3/update') return res.end(JSON.stringify({ status: 'ok', task: { id: 3, dueAt: 1800000000000, blockedBy: 2 } }));
      if (req.url === '/api/tasks/3/comments' && req.method === 'GET')
        return res.end(JSON.stringify({ status: 'ok', comments: [{ id: 1, taskId: 3, authorLabel: 'Boo VM', text: 'on it', at: 1 }] }));
      if (req.url === '/api/tasks/3/comments' && req.method === 'POST')
        return res.end(JSON.stringify({ status: 'added', comment: { id: 2, taskId: 3, authorLabel: 'Boo VM', text: 'done soon', at: 2 } }));
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'nope' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const cfgPath = path.join(os.tmpdir(), `mcp-${Date.now()}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify({ url, token: 'tok' }));

  const child = spawn('node', [path.join(__dirname, '..', 'bin', 'muse-mcp.js')], {
    env: { ...process.env, MUSE_MEMORY_CONFIG: cfgPath },
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  const waiters = new Map();
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && waiters.has(msg.id)) {
        waiters.get(msg.id)(msg);
        waiters.delete(msg.id);
      }
    }
  });
  const rpc = (id, method, params) =>
    new Promise((resolve) => {
      waiters.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.result.serverInfo.name, 'muse-manager');
    assert.ok(init.result.capabilities.tools);
    assert.equal(init.result.protocolVersion, '2025-06-18');

    const list = await rpc(2, 'tools/list', {});
    const names = list.result.tools.map((t) => t.name);
    for (const n of [
      'memory_search',
      'memory_get',
      'memory_add',
      'memory_supersede',
      'memory_watch',
      'memory_unwatch',
      'memory_watches',
      'send',
      'inbox',
      'tasks_list',
      'task_claim',
      'task_update',
      'task_comments',
      'task_comment',
      'presence',
      'files_list',
      'files_get',
      'files_put',
      'files_send',
    ])
      assert.ok(names.includes(n), `tools/list includes ${n}`);
    // every tool advertises an object input schema
    assert.ok(list.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'));

    const call = await rpc(3, 'tools/call', { name: 'memory_search', arguments: { query: 'api' } });
    assert.equal(call.result.isError, undefined);
    assert.match(call.result.content[0].text, /API base/);
    const searchCall = calls.find((c) => c.url.startsWith('/api/memory/search'));
    assert.ok(searchCall, 'the tool reached the stub');
    assert.equal(searchCall.auth, 'Bearer tok'); // the config token is sent

    const sendCall = await rpc(4, 'tools/call', { name: 'send', arguments: { to: ['Boo'], text: 'hi' } });
    assert.match(sendCall.result.content[0].text, /delivered/);
    assert.equal(JSON.parse(calls.find((c) => c.url === '/api/send').body).to[0], 'Boo');

    // task_update carries dueAt/blockedBy to the update endpoint, status to the status endpoint
    const upd = await rpc(5, 'tools/call', { name: 'task_update', arguments: { id: 3, dueAt: 1800000000000, blockedBy: 2 } });
    assert.equal(upd.result.isError, undefined);
    const updCall = calls.find((c) => c.url === '/api/tasks/3/update');
    assert.ok(updCall, 'the update endpoint was hit');
    assert.deepEqual(JSON.parse(updCall.body), { dueAt: 1800000000000, blockedBy: 2 });
    const st = await rpc(6, 'tools/call', { name: 'task_update', arguments: { id: 3, status: 'done' } });
    assert.equal(st.result.isError, undefined);
    assert.equal(JSON.parse(calls.find((c) => c.url === '/api/tasks/3/status').body).status, 'done');

    // task_comments reads the thread; task_comment posts to it (text only, author is the device)
    const thread = await rpc(7, 'tools/call', { name: 'task_comments', arguments: { id: 3 } });
    assert.equal(thread.result.isError, undefined);
    assert.match(thread.result.content[0].text, /on it/);
    const post = await rpc(8, 'tools/call', { name: 'task_comment', arguments: { id: 3, text: 'done soon' } });
    assert.equal(post.result.isError, undefined);
    assert.match(post.result.content[0].text, /added/);

    // files_put uploads text with the attestation + filename headers; files_list reads the shelf
    const put = await rpc(9, 'tools/call', { name: 'files_put', arguments: { name: 'note.txt', text: 'hello' } });
    assert.equal(put.result.isError, undefined);
    const putCall = calls.find((c) => c.url === '/api/files' && c.method === 'POST');
    assert.ok(putCall && putCall.body === 'hello'); // raw text body
    assert.equal(putCall.headers['x-tier3-attest'], '1');
    assert.equal(decodeURIComponent(putCall.headers['x-filename']), 'note.txt');
    const flist = await rpc(10, 'tools/call', { name: 'files_list', arguments: {} });
    assert.match(flist.result.content[0].text, /note\.txt/);
    const postCall = calls.find((c) => c.url === '/api/tasks/3/comments' && c.method === 'POST');
    assert.ok(postCall, 'the comments endpoint was hit');
    assert.deepEqual(JSON.parse(postCall.body), { text: 'done soon' });

    // an unknown tool is a protocol error, not a crash
    const bad = await rpc(9, 'tools/call', { name: 'nope', arguments: {} });
    assert.ok(bad.error);
  } finally {
    child.stdin.end();
    child.kill();
    await new Promise((r) => server.close(r));
    fs.unlinkSync(cfgPath);
  }
});
