const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

test('broadcast reaches exactly the chosen accounts, including ones not in a pane', async () => {
  const muse = await createFakeMuse(4601);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(([aid, u]) => window.muse.slots.update(aid, { museUrl: u }), [id.Aeva, `${muse.url}ce`]);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 3, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva]);
    await win.click('button:text-is("Panes")');

    // Multi-line prompt to the three visible panes (Aeva uses a rich-text editor)
    await win.fill('#broadcast-input', 'Draft three hook lines\nfor the launch post');
    await win.click('button:has-text("Send to 3")');
    await waitFor(async () => !(await win.locator('text=Sending…').count()), { timeout: 60000, message: 'broadcast' });
    const chips = await win.locator('[data-testid="targets"]').innerText();
    assert.match(chips, /Milk\s*sent/);
    assert.match(chips, /Boo\s*sent/);
    assert.match(chips, /Aeva\s*sent/);

    // Cereal is in no pane: still delivered, in the background
    await win.click('button:text-is("None")');
    await win.locator('[data-testid="targets"] button:has-text("Cereal")').click();
    await win.fill('#broadcast-input', 'Cereal only');
    await win.click('button:has-text("Send to 1")');
    await waitFor(async () => !(await win.locator('text=Sending…').count()), { timeout: 60000, message: 'background broadcast' });

    const inboxes = muse
      .inboxes()
      .map((m) => m.join('|'))
      .sort();
    assert.deepEqual(inboxes, ['Cereal only', ...Array(3).fill('Draft three hook lines\nfor the launch post')].sort());
  } finally {
    await app.close();
    muse.close();
  }
});
