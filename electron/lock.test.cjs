const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('./db.cjs');
const { createLock } = require('./lock.cjs');

test('PIN lock: hashing, wrong tries, throttling, change and remove', () => {
  const db = openDb(':memory:');
  let t = 0;
  const lock = createLock({ db, now: () => t });
  assert.equal(lock.isLocked(), false);
  assert.throws(() => lock.setPin({ pin: '12' }), /4–12 digits/);
  lock.setPin({ pin: '2468', autoLockMin: 10 });
  assert.ok(!JSON.stringify(db.getSetting('lock')).includes('2468'), 'PIN is never stored as typed');
  lock.lock();
  assert.equal(lock.isLocked(), true);
  for (let i = 0; i < 5; i++) assert.equal(lock.unlock('0000').ok, false);
  assert.match(lock.unlock('2468').error, /Wait 30 seconds/, 'right PIN is refused while throttled');
  t += 31_000;
  assert.equal(lock.unlock('2468').ok, true);
  assert.equal(lock.autoLockMin(), 10);
  assert.throws(() => lock.setPin({ current: 'nope', pin: '1357' }), /Current PIN/);
  lock.setPin({ current: '2468', pin: '1357' });
  assert.throws(() => lock.removePin('2468'), /Current PIN/);
  lock.removePin('1357');
  assert.equal(lock.isEnabled(), false);
  // A fresh start with a PIN set begins locked
  lock.setPin({ pin: '9999' });
  assert.equal(createLock({ db }).isLocked(), true);
});
