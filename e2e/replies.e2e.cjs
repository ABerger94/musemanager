const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor, pageEval } = require('./helpers.cjs');

const statusMap = async (win) => Object.fromEntries((await state(win)).slots.map((s) => [s.name, s.status.state]));

test('live status, reply capture, comparison, templates and typed-by-hand turns', async () => {
  const muse = await createFakeMuse(4631);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    // Boo's page has no reply markers (tests the "text after your prompt" fallback); Aeva's is rich text
    await win.evaluate(
      ([b, a, u]) => Promise.all([window.muse.slots.update(b, { museUrl: `${u}plain` }), window.muse.slots.update(a, { museUrl: `${u}ce` })]),
      [id.Boo, id.Aeva, muse.url],
    );
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 3, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva]);
    await win.evaluate(() => window.muse.templates.save({ name: 'Greeting', body: 'Hello {{name}}' }));
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await statusMap(win)).Milk === 'idle', { message: 'signed in' });

    await win.selectOption('select[aria-label="Insert a template"]', { label: 'Greeting' });
    assert.equal(await win.inputValue('#broadcast-input'), 'Hello {{name}}');
    await win.click('text=Preview per-account versions');
    assert.match(await win.locator('[data-testid="preview"]').innerText(), /Boo: Hello Boo/);
    await win.click('button:has-text("Send to 3")');

    const seenWorking = await waitFor(async () => Object.values(await statusMap(win)).includes('working'), { message: 'working status' });
    assert.ok(seenWorking);
    await waitFor(
      async () => {
        const m = await statusMap(win);
        return m.Milk === 'ready' && m.Boo === 'ready' && m.Aeva === 'ready';
      },
      { timeout: 45000, message: 'all three ready' },
    );

    // Compare view
    await win.click('text=Compare replies →');

    await waitFor(async () => (await win.locator('[data-testid="compare"] article').count()) === 3, { message: 'compare columns' });
    const reply = (name) => win.locator(`[data-testid="compare"] article[data-slot="${name}"] [data-testid="reply"]`).innerText();
    assert.equal(await reply('Milk'), 'Answer #1 to "Hello Milk"');
    assert.equal(await reply('Aeva'), 'Answer #1 to "Hello Aeva"');
    assert.match(await reply('Boo'), /^Answer #1 to "Hello Boo"/, 'fallback capture');
    // Looking at the comparison clears "waiting for you"
    await waitFor(async () => (await statusMap(win)).Milk === 'idle', { message: 'seen' });

    // A prompt you type yourself in a pane is noticed too
    await pageEval(
      app,
      muse.url,
      `box.value = 'typed by hand'; box.dispatchEvent(new Event('input')); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true`,
    );
    // (Quick replies can finish between two checks, so it may go straight to "waiting for you".)
    await waitFor(async () => (await state(win)).slots.find((s) => s.name === 'Milk').status.lastReply.includes('#2'), {
      timeout: 30000,
      message: 'manual turn noticed',
    });
    assert.equal((await statusMap(win)).Milk, 'ready');
    const milk = (await state(win)).slots.find((s) => s.name === 'Milk');
    assert.equal(milk.status.lastReply, 'Answer #2 to "typed by hand"');
    assert.equal(milk.lastPrompt, 'Hello Milk');

    // History search finds replies
    const found = await win.evaluate(() => window.muse.broadcasts.list({ search: 'Answer #1 to "Hello Aeva"' }));
    assert.equal(found.length, 1);
  } finally {
    await app.close();
    muse.close();
  }
});
