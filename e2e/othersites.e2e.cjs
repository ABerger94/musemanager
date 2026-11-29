const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

const replyOf = async (win, name) => {
  const b = (await win.evaluate(() => window.muse.broadcasts.list({})))[0];
  const ids = Object.fromEntries((await state(win)).slots.map((s) => [s.name, s.id]));
  return b.targets.find((t) => t.slotId === ids[name]);
};

test('a Claude-style page: no icon glyphs or timestamps in replies; per-account selectors; Re-read', async () => {
  const muse = await createFakeMuse(4721);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), `${muse.url}claudeish`);
    // Boo has its own page selectors (as you would set for claude.ai); Milk relies on the fallback
    await win.evaluate((b) => window.muse.slots.update(b, { selectors: { reply: '.font-claude-response', busy: '[data-is-streaming="true"]' } }), id.Boo);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 2, slotIds: ids } }), [id.Milk, id.Boo]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.filter((s) => s.signedIn).length === 2, { message: 'signed in' });

    await win.evaluate(([m, b]) => window.muse.broadcast('Test message.', [m, b]), [id.Milk, id.Boo]);
    // While "thinking", the toolbar junk must not be taken as the reply
    await win.waitForTimeout(3500);
    assert.notEqual((await replyOf(win, 'Milk')).status, 'replied', 'did not settle for the toolbar');
    await waitFor(async () => (await replyOf(win, 'Milk')).status === 'replied' && (await replyOf(win, 'Boo')).status === 'replied', {
      timeout: 40000,
      message: 'both replied',
    });
    const milk = await replyOf(win, 'Milk');
    const boo = await replyOf(win, 'Boo');
    assert.equal(boo.reply, 'Answer #1 to "Test message."');
    assert.equal(milk.reply, 'Answer #1 to "Test message."', `fallback got: ${JSON.stringify(milk.reply)}`);

    // Re-read gives the same clean text from the pane
    const r = await win.evaluate((m) => window.muse.broadcasts.list({}).then((l) => window.muse.broadcasts.reread(l[0].id, m)), id.Milk);
    assert.equal(r.reply, 'Answer #1 to "Test message."');
  } finally {
    await app.close();
    muse.close();
  }
});
