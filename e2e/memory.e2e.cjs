const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

const getRun = (win, id) => win.evaluate((i) => window.muse.runs.get(i), id);
const finished = (win, id, timeout = 90000) =>
  waitFor(
    async () => {
      const r = await getRun(win, id);
      return !['running', 'waiting'].includes(r.status) && r;
    },
    { timeout, message: `run ${id} to finish` },
  );
const sentTo = (run, name, ids) => run.events.filter((e) => e.kind === 'sent' && e.slotId === ids[name]).map((e) => e.text);

// Shared project memory: agents suggest entries with MEM+ lines, you approve them, and {{memory}}
// feeds the approved digest back into prompts. Every write is human-gated.
test('shared memory: MEM+ suggestion, gated accept, {{memory}} injection, reject, duplicate surfacing', async () => {
  const muse = await createFakeMuse(4691);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 4, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva, id.Cereal]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.every((s) => s.signedIn), { message: 'all signed in' });
    // MEM+ reply extraction is off by default now (the CLI is the write path); turn it on to test it.
    await win.evaluate(() => window.muse.settings.update({ memoryInvite: true }));

    // 1. An agent suggests a memory entry; it waits as a proposal — nothing is stored yet.
    await win.evaluate((c) => window.muse.broadcast('Decision reached\nECHO MEM+decision: Ship Firefox for Gemini', [c]), id.Cereal);
    await waitFor(async () => (await state(win)).memoryProposals.length === 1, { message: 'memory proposal filed' });
    assert.equal((await state(win)).memory.length, 0);

    // 2. Approve it from the Brief tab -> it becomes an active entry, carrying its kind.
    await win.click('button:text-is("Memory")');
    await win.locator('[data-testid="memory-proposals"] button:text-is("Add")').click();
    await waitFor(async () => (await state(win)).memory.length === 1, { message: 'entry stored' });
    const entry = (await state(win)).memory[0];
    assert.equal(entry.kind, 'decision');
    assert.match(entry.text, /Ship Firefox for Gemini/);

    // 3. A flow prompt with {{memory}} delivers the digest (author kept) to the agent.
    const runId = await win.evaluate(
      (m) => window.muse.runs.start({ flow: { name: 'Ctx', steps: [{ type: 'ask', agents: [m], prompt: 'Context:\n{{memory}}' }] } }),
      id.Milk,
    );
    const run = await finished(win, runId);
    assert.match(sentTo(run, 'Milk', id)[0], /Context:\n- \[decision\] Ship Firefox for Gemini — Cereal/);
    // Milk's first message this session, with memory non-empty, also carries the pull pointer.
    assert.match(sentTo(run, 'Milk', id)[0], /muse-memory search/);

    // 4. Reject path: a dismissed suggestion leaves memory unchanged.
    await win.evaluate((b) => window.muse.broadcast('note\nECHO MEM+: throwaway idea', [b]), id.Boo);
    await waitFor(async () => (await state(win)).memoryProposals.length === 1, { message: 'second proposal' });
    await win.click('button:text-is("Memory")');
    await win.locator('[data-testid="memory-proposals"] button:text-is("Dismiss")').click();
    await waitFor(async () => (await state(win)).memoryProposals.length === 0, { message: 'proposal dismissed' });
    assert.equal((await state(win)).memory.length, 1);

    // 5. Duplicate surfacing: a verbatim restatement is flagged for a decision, never dropped silently.
    await win.evaluate((a) => window.muse.broadcast('again\nECHO MEM+decision: Ship Firefox for Gemini', [a]), id.Aeva);
    await waitFor(async () => (await state(win)).memoryProposals.length === 1, { message: 'duplicate proposal' });
    await win.click('button:text-is("Memory")');
    await win.locator('[data-testid="memory-proposals"] button:text-is("Add")').click();
    await win.waitForSelector('[data-testid="memory-duplicate"]');
    await win.locator('[data-testid="memory-duplicate"] button:text-is("Keep both")').click();
    await waitFor(async () => (await state(win)).memory.length === 2, { message: 'kept both after surfaced duplicate' });

    // 6. Opt-in auto-inject: with memoryMode 'always', a plain prompt with no {{memory}} still
    //    carries the digest. (Default is now 'off' — the pull pointer is the standing path.)
    await win.evaluate(() => window.muse.settings.update({ memoryMode: 'always' }));
    const autoId = await win.evaluate(
      (b) => window.muse.runs.start({ flow: { name: 'Auto', steps: [{ type: 'ask', agents: [b], prompt: 'What is my favorite color?' }] } }),
      id.Boo,
    );
    const autoRun = await finished(win, autoId);
    assert.match(sentTo(autoRun, 'Boo', id)[0], /Shared memory \(what the team has recorded so far\):/);

    // ...and with digest and pointer both off, a plain prompt carries nothing extra.
    await win.evaluate(() => window.muse.settings.update({ memoryMode: 'off', memoryPointer: false }));
    const offId = await win.evaluate(
      (b) => window.muse.runs.start({ flow: { name: 'Off', steps: [{ type: 'ask', agents: [b], prompt: 'Plain question.' }] } }),
      id.Boo,
    );
    const offRun = await finished(win, offId);
    assert.equal(sentTo(offRun, 'Boo', id)[0], 'Plain question.');
  } finally {
    await app.close();
    muse.close();
  }
});
