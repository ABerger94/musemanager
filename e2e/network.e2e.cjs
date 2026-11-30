const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMuse, createAuthProxy } = require('./fake-muse.cjs');
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

test('per-account VPN with password, and team broadcast', async () => {
  const muse = await createFakeMuse(4611);
  const proxy = await createAuthProxy(4612, 4611);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    // muse.test only resolves through the proxy, so only Milk can reach it
    await win.evaluate(() => window.muse.settings.update({ museUrl: 'http://muse.test/' }));
    const milk = await win.evaluate((i) => window.muse.slots.setNetwork(i, { enabled: true, proxy: 'http://agent:s3cret@127.0.0.1:4612' }), id.Milk);
    assert.equal(milk.vpnProxy, 'http://agent@127.0.0.1:4612', 'password is not kept in the address');
    assert.equal(milk.vpnHasPassword, true);

    const team = await win.evaluate(
      (ids) => window.muse.teams.create({ name: 'Builders' }).then((t) => window.muse.teams.update(t.id, { slotIds: ids })),
      [id.Milk, id.Boo],
    );
    assert.equal(team.slotIds.length, 2);

    await win.click('button:text-is("Panes")');
    await win.locator('button[title="Select everyone on Builders"]').click();
    await win.fill('#broadcast-input', 'Builders: ship the landing page');
    await win.click('button:has-text("Send to 2")');
    await waitFor(async () => !(await win.locator('text=Sending…').count()), { timeout: 90000, message: 'broadcast' });

    const chips = await win.locator('[data-testid="targets"]').innerText();
    assert.match(chips, /Milk\s*sent/);
    assert.match(chips, /Boo\s*failed/);
    assert.deepEqual(muse.inboxes(), [['Builders: ship the landing page']]);
    assert.ok(proxy.seen.requests > 0 && proxy.seen.authFailures >= 1, 'proxy challenged and then accepted the saved login');
  } finally {
    await app.close();
    proxy.close();
    muse.close();
  }
});
