const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('./db.cjs');
const { createRunner } = require('./runner.cjs');

// Fake agents: each is a function (prompt, n) -> reply. Records every message sent.
function setup(agents, opts = {}) {
  const db = openDb(':memory:');
  const ids = Object.fromEntries(db.listSlots().map((s) => [s.name, s.id]));
  const sent = [];
  const pending = {};
  const count = {};
  const deliver = async (slotId, text) => {
    const name = db.getSlot(slotId).name;
    sent.push([name, text]);
    count[name] = (count[name] ?? 0) + 1;
    if (opts.fail?.includes(name)) return { status: 'failed', error: 'Chat box not found', sentText: text };
    pending[slotId] = new Promise((r) => setTimeout(() => r(agents[name](text, count[name])), 5));
    return { status: 'sent', sentText: text };
  };
  let changes = 0;
  const runner = createRunner({
    db,
    deliver,
    waitForReply: (id) => pending[id],
    briefText: () => 'BRIEF',
    onChange: () => changes++,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
  });
  const finished = (runId) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const r = db.getRun(runId);
        if (!['running', 'waiting'].includes(r.status)) {
          clearInterval(t);
          resolve(r);
        }
      }, 5);
    });
  return { db, ids, sent, runner, finished };
}

test('relay chain passes each reply to the next agent', async () => {
  const { ids, sent, runner, finished } = setup({
    Milk: (p) => `draft about ${p.split(': ')[1]}`,
    Boo: (p) => p.replace('Edit: draft', 'edited draft'),
    Aeva: (p) => `checked(${p.slice(7)})`,
  });
  const runId = runner.start(
    {
      name: 'Relay',
      steps: [
        { type: 'ask', agents: [ids.Milk], prompt: 'Write about: {{input}}' },
        { type: 'ask', agents: [ids.Boo], prompt: 'Edit: {{previous}}' },
        { type: 'ask', agents: [ids.Aeva], prompt: 'Check: {{previous}} [{{brief}}] {{name}}' },
      ],
    },
    { input: 'cats' },
  );
  const r = await finished(runId);
  assert.equal(r.status, 'done');
  assert.deepEqual(sent, [
    ['Milk', 'Write about: cats'],
    ['Boo', 'Edit: draft about cats'],
    ['Aeva', 'Check: edited draft about cats [BRIEF] Aeva'],
  ]);
  assert.equal(r.events.filter((e) => e.kind === 'reply').at(-1).text, 'checked(edited draft about cats [BRIEF] Aeva)');
  assert.equal(r.messages, 3);
});

test('fan-out then judge sees everyone, labelled', async () => {
  const { ids, sent, runner, finished } = setup({ Milk: () => 'A', Boo: () => 'B', Aeva: (p) => `judged ${p.length}`, Cereal: () => 'C' });
  const runId = runner.start(
    {
      name: 'Judge',
      steps: [
        { type: 'ask', agents: [ids.Milk, ids.Boo, ids.Cereal], prompt: '{{input}}' },
        { type: 'ask', agents: [ids.Aeva], prompt: 'Pick the best:\n{{replies}}' },
      ],
    },
    { input: 'q' },
  );
  assert.equal((await finished(runId)).status, 'done');
  assert.equal(sent[3][1], 'Pick the best:\n### Milk\nA\n\n### Boo\nB\n\n### Cereal\nC');
});

test('critique loop stops when the critic approves', async () => {
  const { ids, sent, runner, finished } = setup({
    Milk: (p, n) => `draft v${n}`,
    Boo: (p, n) => (n < 2 ? 'Tighten the intro.' : 'APPROVED'),
  });
  const runId = runner.start({ name: 'Loop', steps: [{ type: 'loop', writer: ids.Milk, critic: ids.Boo, maxRounds: 5 }] }, { input: 'Write a tagline' });
  const r = await finished(runId);
  assert.equal(r.status, 'done');
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['Milk', 'Boo', 'Milk', 'Boo'],
  );
  assert.match(sent[2][1], /Tighten the intro\./);
  assert.ok(r.events.some((e) => e.kind === 'note' && /Approved after 2 rounds/.test(e.text)));
});

test('critique loop gives up after max rounds; the word inside a sentence is not approval', async () => {
  const { ids, sent, runner, finished } = setup({ Milk: (p, n) => `v${n}`, Boo: () => 'Not APPROVED yet, fix the ending' });
  const runId = runner.start({ name: 'Loop', steps: [{ type: 'loop', writer: ids.Milk, critic: ids.Boo, maxRounds: 2 }] }, { input: 'x' });
  const r = await finished(runId);
  assert.equal(sent.length, 4); // draft, critique, revise, critique
  assert.ok(r.events.some((e) => /Not approved after 2 rounds/.test(e.text)));
});

test('lead splits, helpers work in parallel, lead combines', async () => {
  const { ids, sent, runner, finished } = setup({
    Milk: (p, n) =>
      n === 1 ? 'Plan:\n1. Research rivals\n2. Draft copy\n3. Pick images' : `combined[${p.includes('Research rivals') && p.includes('Pick images')}]`,
    Boo: (p) => `done: ${p.split('\n')[0]}`,
    Aeva: (p) => `done: ${p.split('\n')[0]}`,
  });
  const runId = runner.start({ name: 'Split', steps: [{ type: 'split', lead: ids.Milk, helpers: [ids.Boo, ids.Aeva] }] }, { input: 'Launch page' });
  const r = await finished(runId);
  assert.equal(r.status, 'done');
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['Milk', 'Boo', 'Aeva', 'Boo', 'Milk'],
  );
  assert.match(sent[0][1], /into 2 independent parts/);
  assert.equal(r.events.filter((e) => e.kind === 'reply').at(-1).text, 'combined[true]');
});

test('round table takes turns and the moderator sums up', async () => {
  const { ids, sent, runner, finished } = setup({
    Milk: (p, n) => `M${n}`,
    Boo: (p, n) => `B${n}`,
    Aeva: (p) => `summary of ${(p.match(/###/g) || []).length} turns`,
  });
  const runId = runner.start(
    { name: 'RT', steps: [{ type: 'roundtable', agents: [ids.Milk, ids.Boo], rounds: 2, moderator: ids.Aeva }] },
    { input: 'Pricing' },
  );
  const r = await finished(runId);
  assert.deepEqual(
    sent.map((s) => s[0]),
    ['Milk', 'Boo', 'Milk', 'Boo', 'Aeva'],
  );
  assert.match(sent[0][1], /Others will respond after you/);
  assert.match(sent[3][1], /### Milk \(round 2\)\nM2/);
  assert.equal(r.events.filter((e) => e.kind === 'reply').at(-1).text, 'summary of 4 turns');
});

test('guardrails: message cap, repetition, failures, approvals, stop', async () => {
  // cap
  let s = setup({ Milk: (p, n) => `v${n} ${'x'.repeat(n)}`, Boo: (p, n) => `c${n}` });
  let r = await s.finished(
    s.runner.start(
      { name: 'Cap', steps: [{ type: 'loop', writer: s.ids.Milk, critic: s.ids.Boo, maxRounds: 10 }], options: { maxMessages: 3 } },
      { input: 'x' },
    ),
  );
  assert.equal(r.status, 'stopped');
  assert.match(r.reason, /limit of 3 messages/);
  assert.equal(s.sent.length, 3);

  // repetition
  s = setup({ Milk: () => 'here is the very same long answer that comes back every single time', Boo: () => 'fix it please' });
  r = await s.finished(s.runner.start({ name: 'Rep', steps: [{ type: 'loop', writer: s.ids.Milk, critic: s.ids.Boo, maxRounds: 5 }] }, { input: 'x' }));
  assert.equal(r.status, 'stopped');
  assert.match(r.reason, /Milk is repeating itself/);

  // failure
  s = setup({ Milk: () => 'a' }, { fail: ['Milk'] });
  r = await s.finished(s.runner.start({ name: 'Fail', steps: [{ type: 'ask', agents: [s.ids.Milk], prompt: 'x' }] }));
  assert.equal(r.status, 'failed');
  assert.match(r.reason, /Milk: Chat box not found/);

  // approvals: edit the first message, skip the second, stop at the third
  s = setup({ Milk: (p) => `got ${p}`, Boo: (p) => `got ${p}`, Aeva: (p) => `got ${p}` });
  const runId = s.runner.start(
    {
      name: 'Approve',
      steps: [
        { type: 'ask', agents: [s.ids.Milk], prompt: 'one' },
        { type: 'ask', agents: [s.ids.Boo], prompt: 'two' },
        { type: 'ask', agents: [s.ids.Aeva], prompt: 'three' },
      ],
      options: { approval: 'each' },
    },
    { input: '' },
  );
  const waitPending = async () => {
    for (let i = 0; i < 200; i++) {
      const a = s.runner.active().find((x) => x.runId === runId);
      if (a?.pending) return a.pending;
      await new Promise((res) => setTimeout(res, 5));
    }
    throw new Error('no approval');
  };
  assert.equal((await waitPending()).text, 'one');
  assert.equal(s.db.getRun(runId).status, 'waiting');
  s.runner.decide(runId, { action: 'approve', text: 'one, edited' });
  assert.equal((await waitPending()).text, 'two');
  s.runner.decide(runId, { action: 'skip' });
  await waitPending();
  s.runner.stop(runId);
  r = await s.finished(runId);
  assert.equal(r.status, 'stopped');
  assert.deepEqual(s.sent, [['Milk', 'one, edited']]);
  assert.ok(r.events.some((e) => e.kind === 'skipped'));
});

// A bespoke harness for the cases setup() can't express: a delivery that fails
// only once, and an agent that never replies.
function customRunner({ deliver, waitForReply }) {
  const db = openDb(':memory:');
  const ids = Object.fromEntries(db.listSlots().map((s) => [s.name, s.id]));
  const runner = createRunner({
    db,
    deliver,
    waitForReply,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
  });
  const finished = (runId) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const r = db.getRun(runId);
        if (!['running', 'waiting'].includes(r.status)) {
          clearInterval(t);
          resolve(r);
        }
      }, 5);
    });
  return { db, ids, runner, finished };
}

test('a reply timeout fails the step instead of finishing done with empty content', async () => {
  const { ids, runner, finished } = customRunner({
    deliver: async () => ({ status: 'sent', sentText: 'hi' }),
    waitForReply: () => new Promise(() => {}), // never replies
  });
  const runId = runner.start(
    { name: 'Timeout', steps: [{ type: 'ask', agents: [ids.Milk], prompt: 'hello?' }], options: { replyTimeoutMin: 10 } },
    { input: '' },
  );
  const r = await finished(runId);
  assert.equal(r.status, 'failed');
  assert.match(r.reason, /Milk didn't reply within 10 minutes/);
  assert.ok(r.events.some((e) => e.kind === 'no_reply' && /didn't reply/.test(e.text)));
});

test('a failed delivery is retried once and the run can still finish', async () => {
  let attempts = 0;
  const { ids, runner, finished } = customRunner({
    deliver: async (slotId, text) => {
      attempts++;
      return attempts === 1 ? { status: 'failed', error: 'Chat box not found', sentText: text } : { status: 'sent', sentText: text };
    },
    waitForReply: async () => 'all good',
  });
  const runId = runner.start({ name: 'Retry', steps: [{ type: 'ask', agents: [ids.Milk], prompt: 'go' }] }, { input: '' });
  const r = await finished(runId);
  assert.equal(r.status, 'done');
  assert.equal(attempts, 2);
  assert.ok(r.events.some((e) => e.kind === 'note' && /retrying once/.test(e.text)));
});

test('a delivery that fails twice fails the step, after exactly one retry', async () => {
  let attempts = 0;
  const { ids, runner, finished } = customRunner({
    deliver: async (slotId, text) => {
      attempts++;
      return { status: 'failed', error: 'Chat box not found', sentText: text };
    },
    waitForReply: async () => 'unused',
  });
  const runId = runner.start({ name: 'RetryFail', steps: [{ type: 'ask', agents: [ids.Milk], prompt: 'go' }] }, { input: '' });
  const r = await finished(runId);
  assert.equal(r.status, 'failed');
  assert.match(r.reason, /Milk: Chat box not found/);
  assert.equal(attempts, 2);
});

test('reconcile closes orphaned runs as interrupted but spares live ones', async () => {
  const { db, ids, runner } = customRunner({
    deliver: async () => ({ status: 'sent', sentText: 'x' }),
    waitForReply: async () => 'x',
  });
  const orphan = db.createRun({ name: 'Orphaned by a restart' });
  // A live run parked at an approval prompt is in the engine's map: not an orphan.
  const liveId = runner.start({ name: 'Live', steps: [{ type: 'ask', agents: [ids.Milk], prompt: 'one' }], options: { approval: 'each' } }, { input: '' });
  for (let i = 0; i < 200 && !runner.active().find((a) => a.runId === liveId)?.pending; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(db.getRun(liveId).status, 'waiting');

  const closed = runner.reconcile();
  assert.deepEqual(closed, [orphan]);
  assert.equal(db.getRun(orphan).status, 'interrupted');
  assert.equal(db.getRun(liveId).status, 'waiting');

  runner.stop(liveId);
});
