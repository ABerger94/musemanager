const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse } = require('./fake-muse.cjs');
const { launchApp, slotIds, state, waitFor, pageEval } = require('./helpers.cjs');

const target = async (win, name) => {
  const ids = Object.fromEntries((await state(win)).slots.map((s) => [s.name, s.id]));
  const b = (await win.evaluate(() => window.muse.broadcasts.list({ limit: 1 })))[0];
  return b.targets.find((t) => t.slotId === ids[name]);
};

test('replies are not lost: late replies, thinking pauses, decorated prompts, pop-out windows, Check capture', async () => {
  const muse = await createFakeMuse(4761);
  // Give up waiting after 3 s (instead of minutes) so a 6-second-late reply exercises the late catch
  const { app, win } = await launchApp({ env: { MUSEMANAGER_TEST_REPLY_WAIT_MS: '3000' } });
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(
      ([ids, u]) =>
        Promise.all([
          window.muse.slots.update(ids.Milk, { museUrl: `${u}late` }),
          window.muse.slots.update(ids.Boo, { museUrl: `${u}pausey` }),
          window.muse.slots.update(ids.Aeva, { museUrl: `${u}decorated` }),
        ]),
      [id, muse.url],
    );
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 3, slotIds: ids } }), [id.Milk, id.Boo, id.Aeva]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.filter((s) => s.signedIn).length === 3, { message: 'signed in' });

    await win.evaluate(([m, b, a]) => window.muse.broadcast('Status report please', [m, b, a]), [id.Milk, id.Boo, id.Aeva]);

    // Boo pauses 5 s mid-reply with no "writing" signal: must not be cut off at the pause
    await waitFor(async () => (await target(win, 'Boo')).status === 'replied', { timeout: 40000, message: 'Boo replied' });
    assert.equal((await target(win, 'Boo')).reply, 'Answer #1 to "Status report please"', 'whole reply, not the first part');

    // Aeva's page shows "You · 2:18 AM" above your message and has no reply markers
    await waitFor(async () => (await target(win, 'Aeva')).status === 'replied', { timeout: 40000, message: 'Aeva replied' });
    assert.equal((await target(win, 'Aeva')).reply, 'Answer #1 to "Status report please"');

    // Milk answers after the app stopped waiting: caught late and recorded
    await waitFor(async () => (await target(win, 'Milk')).status === 'replied', { timeout: 40000, message: 'late reply recorded' });
    assert.equal((await target(win, 'Milk')).reply, 'Answer #1 to "Status report please"');
    const milkLog = await win.evaluate((m) => window.muse.panes.diagnose(m), id.Milk);
    assert.ok(milkLog.log.some((e) => e.what === 'late reply recorded'));

    // A prompt typed by hand in a pop-out window is noticed too
    await win.evaluate((c) => window.muse.slots.update(c, { museUrl: '' }), id.Cereal);
    await win.evaluate((c) => window.muse.profile.open(c), id.Cereal);
    await waitFor(async () => (await state(win)).slots.find((s) => s.name === 'Cereal').signedIn, { message: 'Cereal window signed in' });
    await win.waitForTimeout(5000); // let the monitor take its first look at the new window
    await pageEval(
      app,
      muse.url,
      `box.value = 'typed in the window'; box.dispatchEvent(new Event('input')); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); true`,
    );
    await waitFor(async () => (await state(win)).slots.find((s) => s.name === 'Cereal').status.lastReply.includes('typed in the window'), {
      timeout: 30000,
      message: 'reply in pop-out window noticed',
    });

    // Check capture: shows what it sees and suggests a selector that can be applied in one click
    await win.locator('[aria-label="Check capture"]').nth(2).click(); // Aeva
    await win.waitForSelector('[data-testid="capture-check"]');
    const report = await win.locator('[data-testid="capture-check"]').innerText();
    assert.match(report, /Chat box: found/);
    assert.match(report, /Reply: found via the text after your message/);
    assert.match(report, /Answer #1 to "Status report please"/);
    const before = (await state(win)).slots.find((s) => s.name === 'Aeva').selectors.reply;
    assert.equal(before, undefined);
    await win.locator('[data-testid="capture-check"] li:has-text("Answer #1") button:text-is("Use")').first().click();
    await waitFor(async () => !!(await state(win)).slots.find((s) => s.name === 'Aeva').selectors.reply, { message: 'selector applied' });
    await waitFor(async () => /Reply: found via your reply selector/.test(await win.locator('[data-testid="capture-check"]').innerText()), {
      message: 'rechecked with selector',
    });
  } finally {
    await app.close();
    muse.close();
  }
});
