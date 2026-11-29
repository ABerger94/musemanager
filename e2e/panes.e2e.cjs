const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');

const slot = async (win, name) => (await state(win)).slots.find((s) => s.name === name);
const docked = (app) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length); // docked Muse views (the dashboard is not a child view)

test('9-pane layout, full-size focus, idle sleep and wake-on-broadcast', async () => {
  const muse = await createFakeMuse(4651);
  const { app, win } = await launchApp({ env: { MUSEMANAGER_SLEEP_CHECK_MS: '500' } });
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u, sleepAfterMin: 0.03 }), muse.url); // ~2 seconds
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 2, slotIds: ids } }), [id.Milk, id.Boo]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await docked(app)) === 2, { message: 'two panes docked' });

    // Full size on Milk: only one view on screen; back restores both
    await win.locator('[aria-label="Full size"]').first().click();
    await waitFor(async () => (await docked(app)) === 1, { message: 'focus mode' });
    await win.click('[aria-label="Back to the grid"]');
    await waitFor(async () => (await docked(app)) === 2, { message: 'back to grid' });

    // 9-pane layout is offered and saved
    await win.click('button.h-7:text-is("9")');
    await waitFor(async () => (await state(win)).settings.panes.count === 9, { message: '9 panes' });
    assert.equal(await win.locator('text=Pick an account above').count(), 7);

    // Boo leaves the screen -> goes to sleep after the idle time; Milk (on screen) never does
    await win.click('button.h-7:text-is("1")');
    await waitFor(async () => (await slot(win, 'Boo')).status.state === 'asleep', { timeout: 15000, message: 'Boo asleep' });
    assert.equal((await slot(win, 'Boo')).paneLive, false);
    assert.notEqual((await slot(win, 'Milk')).status.state, 'asleep');

    // A broadcast wakes it and still delivers
    await win.evaluate(() => window.muse.settings.update({ sleepAfterMin: 0 }));
    const res = await win.evaluate((b) => window.muse.broadcast('wake up, Boo', [b]), id.Boo);
    assert.equal(res.results[0].status, 'sent');
    assert.deepEqual(muse.inboxes(), [['wake up, Boo']]);
  } finally {
    await app.close();
    muse.close();
  }
});
