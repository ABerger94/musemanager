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
const replies = (run) => run.events.filter((e) => e.kind === 'reply').map((e) => e.text);

test('agents working together: flows, approvals, mentions, brief, triggers, roles, shelf, judge', async () => {
  const muse = await createFakeMuse(4681);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 4, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva, id.Cereal]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.every((s) => s.signedIn), { message: 'all signed in' });

    // 1. Relay chain: Boo works on Milk's reply
    let runId = await win.evaluate(
      ([m, b]) =>
        window.muse.runs.start({
          flow: {
            name: 'Relay',
            steps: [
              { type: 'ask', agents: [m], prompt: 'Draft: {{input}}' },
              { type: 'ask', agents: [b], prompt: 'Edit this: {{previous}}' },
            ],
          },
          input: 'a tagline',
        }),
      [id.Milk, id.Boo],
    );
    let run = await finished(win, runId);
    assert.equal(run.status, 'done');
    assert.equal(sentTo(run, 'Milk', id)[0], 'Draft: a tagline');
    assert.equal(sentTo(run, 'Boo', id)[0], 'Edit this: Answer #1 to "Draft: a tagline"');
    assert.equal(replies(run).length, 2);

    // 2. Draft -> critique -> revise, approved by the critic on the first round
    runId = await win.evaluate(
      ([m, b]) =>
        window.muse.runs.start({
          flow: { name: 'Critique', steps: [{ type: 'loop', writer: m, critic: b, critiquePrompt: 'Critique:\n{{draft}}\nECHO APPROVED', maxRounds: 3 }] },
          input: 'Write a slogan',
        }),
      [id.Milk, id.Boo],
    );
    run = await finished(win, runId);
    assert.equal(run.status, 'done');
    assert.ok(run.events.some((e) => e.kind === 'note' && /Approved after 1 round/.test(e.text)));

    // 3. Approval in the Flows tab: edit the first message, then stop
    runId = await win.evaluate(
      ([m, b]) =>
        window.muse.runs.start({
          flow: {
            name: 'Careful',
            steps: [
              { type: 'ask', agents: [m], prompt: 'first' },
              { type: 'ask', agents: [b], prompt: 'second {{previous}}' },
            ],
            options: { approval: 'each' },
          },
        }),
      [id.Milk, id.Boo],
    );
    await win.click('button:text-is("Flows")');
    await win.locator('[data-testid="runs"] button', { hasText: 'Careful' }).first().click();
    await win.waitForSelector('[data-testid="approval"]');
    assert.equal(await win.locator('[data-testid="run-status"]').innerText(), 'Needs your OK');
    await win.fill('[aria-label="Message to approve"]', 'first, edited by me');
    await win.click('button:text-is("Send edited")');
    await waitFor(async () => (await getRun(win, runId)).events.some((e) => e.kind === 'reply'), { message: 'first reply' });
    await win.waitForSelector('[data-testid="approval"]');
    await win.click('button:text-is("Stop run")');
    run = await finished(win, runId);
    assert.equal(run.status, 'stopped');
    assert.deepEqual(
      run.events.filter((e) => e.kind === 'sent').map((e) => e.text),
      ['first, edited by me'],
    );

    // 4. Roles: Boo's first message in a new chat carries its role
    await win.evaluate((b) => window.muse.slots.update(b, { role: 'You are the editor.' }), id.Aeva);
    runId = await win.evaluate((a) => window.muse.runs.start({ flow: { name: 'Role', steps: [{ type: 'ask', agents: [a], prompt: 'hello' }] } }), id.Aeva);
    run = await finished(win, runId);
    assert.equal(sentTo(run, 'Aeva', id)[0], 'Your role: You are the editor.\n\nhello');

    // 5. @mention hand-off: Milk's reply mentions Boo -> Boo gets it -> answer back to Milk
    await win.evaluate(() => window.muse.settings.update({ relayMentions: true, mentionApproval: false }));
    await win.evaluate((m) => window.muse.broadcast('Plan the launch\nECHO @Boo: please check the numbers', [m]), id.Milk);
    const mention = await waitFor(async () => (await win.evaluate(() => window.muse.runs.list({}))).find((r) => r.origin === 'mention'), {
      message: 'mention run',
    });
    run = await finished(win, mention.id);
    assert.equal(run.status, 'done');
    assert.equal(run.name, 'Milk → Boo');
    assert.match(sentTo(run, 'Boo', id)[0], /^Message from Milk:\n\nplease check the numbers/);
    assert.match(sentTo(run, 'Milk', id)[0], /^Reply from Boo:\n\nAnswer #\d+ to "Message from Milk/);

    // 6. BRIEF+ suggestion -> approved into the brief from the Brief tab
    await win.evaluate((c) => window.muse.broadcast('Notes\nECHO BRIEF+: Launch is March 3', [c]), id.Cereal);
    await waitFor(async () => (await state(win)).proposals.length === 1, { message: 'proposal' });
    await win.click('button:has-text("Brief")');
    await win.locator('[data-testid="proposals"] button:text-is("Add")').click();
    await waitFor(async () => /- Launch is March 3/.test((await state(win)).settings.brief), { message: 'brief updated' });

    // 7. Trigger: when Cereal replies, Aeva gets it
    await win.evaluate(
      ([c, a]) => window.muse.triggers.save({ kind: 'on_reply', from: c, action: 'send', to: [a], prompt: 'Cereal said: {{input}}', approval: false }),
      [id.Cereal, id.Aeva],
    );
    await win.evaluate((c) => window.muse.broadcast('status?', [c]), id.Cereal);
    const trig = await waitFor(async () => (await win.evaluate(() => window.muse.runs.list({}))).find((r) => r.origin === 'trigger'), {
      timeout: 60000,
      message: 'trigger run',
    });
    run = await finished(win, trig.id);
    assert.match(sentTo(run, 'Aeva', id)[0], /^Cereal said: Answer #\d+ to "status\?"/);

    // 8. Routine (run now)
    const routine = await win.evaluate(
      (m) =>
        window.muse.triggers.save({
          kind: 'schedule',
          time: '09:00',
          days: [1, 2, 3, 4, 5],
          action: 'send',
          to: [m],
          prompt: 'Standup: {{input}}',
          input: 'yesterday/today/blockers',
        }),
      id.Milk,
    );
    const rid = await win.evaluate((t) => window.muse.triggers.runNow(t), routine.id);
    run = await finished(win, rid);
    assert.equal(run.origin, 'routine');
    assert.equal(sentTo(run, 'Milk', id)[0], 'Standup: yesterday/today/blockers');

    // 9. Shared shelf: save a reply, attach it from the Brief tab, send it
    const f = await win.evaluate(() => window.muse.shared.saveText({ name: 'milk-plan', text: 'The plan, in a file', source: 'Milk' }));
    assert.match(f.name, /^milk-plan-.*\.md$/);
    await win.click('button:has-text("Brief")');
    await win.locator('[data-testid="shelf"] button:text-is("Attach")').first().click();
    await waitFor(async () => (await win.locator('[data-testid="attachments"] li').count()) === 1, { message: 'shelf file in broadcast box' });

    // 10. Replies tab: agreement and asking a judge
    await win.evaluate(([b, c]) => window.muse.broadcast('Name our product', [b, c]), [id.Boo, id.Cereal]);
    await waitFor(async () => (await win.evaluate(() => window.muse.broadcasts.list({})))[0].targets.every((t) => t.reply), {
      timeout: 60000,
      message: 'both replied',
    });
    await win.click('button:has-text("Replies")');
    await win.locator('[data-testid="broadcast-list"] button', { hasText: 'Name our product' }).first().click();
    await win.waitForSelector('[data-testid="agreement"]');
    await win.selectOption('[aria-label="Judge"]', { label: 'Aeva' });
    await win.click('button:text-is("Ask a judge")');
    await win.waitForSelector('[data-testid="run"]');
    const judgeRun = (await win.evaluate(() => window.muse.runs.list({})))[0];
    run = await finished(win, judgeRun.id);
    assert.match(sentTo(run, 'Aeva', id)[0], /### Boo\nAnswer #\d+ to "Name our product"[\s\S]*### Cereal/);

    // Every message from flows also shows in the Replies history, linked to its run
    const hist = await win.evaluate(() => window.muse.broadcasts.list({ limit: 100 }));
    assert.ok(hist.some((b) => b.runId === judgeRun.id));
  } finally {
    await app.close();
    muse.close();
  }
});
