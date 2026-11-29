// App lock: an optional PIN that hides every account until it's entered.
// The PIN is stored only as a salted scrypt hash. This guards the app's screens;
// it does not encrypt the profiles on disk (Windows' own sign-in protects those).
const crypto = require('node:crypto');

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32).toString('hex');

function validPin(pin) {
  return /^\d{4,12}$/.test(String(pin ?? ''));
}

function createLock({ db, now = () => Date.now() }) {
  let locked = !!db.getSetting('lock', null);
  let failures = 0;
  let blockedUntil = 0;
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn(locked));

  const config = () => db.getSetting('lock', null); // { salt, hash, autoLockMin }

  function verify(pin) {
    const c = config();
    if (!c) return true;
    const a = Buffer.from(hashPin(pin, c.salt), 'hex');
    return crypto.timingSafeEqual(a, Buffer.from(c.hash, 'hex'));
  }

  return {
    isEnabled: () => !!config(),
    isLocked: () => locked,
    autoLockMin: () => config()?.autoLockMin ?? 0,
    onChange: (fn) => listeners.add(fn),

    lock() {
      if (!config() || locked) return;
      locked = true;
      emit();
    },

    // Wrong PINs: after 5 in a row, wait 30 seconds between tries.
    unlock(pin) {
      if (!locked) return { ok: true };
      const wait = blockedUntil - now();
      if (wait > 0) return { ok: false, error: `Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.` };
      if (!verify(pin)) {
        failures++;
        if (failures >= 5) blockedUntil = now() + 30_000;
        return { ok: false, error: 'Wrong PIN' };
      }
      failures = 0;
      blockedUntil = 0;
      locked = false;
      emit();
      return { ok: true };
    },

    // Unlock after the OS confirmed it's you (Touch ID).
    unlockTrusted() {
      locked = false;
      failures = 0;
      emit();
    },

    // Set or change the PIN (the current one is required if there is one).
    setPin({ current, pin, autoLockMin = 0 }) {
      if (config() && !verify(current)) throw new Error('Current PIN is wrong');
      if (!validPin(pin)) throw new Error('PIN must be 4–12 digits');
      const salt = crypto.randomBytes(16).toString('hex');
      db.setSetting('lock', { salt, hash: hashPin(pin, salt), autoLockMin: Math.max(0, Math.min(240, Number(autoLockMin) || 0)) });
    },
    setAutoLock(current, autoLockMin) {
      const c = config();
      if (!c) throw new Error('Set a PIN first');
      if (!verify(current)) throw new Error('Current PIN is wrong');
      db.setSetting('lock', { ...c, autoLockMin: Math.max(0, Math.min(240, Number(autoLockMin) || 0)) });
    },
    removePin(current) {
      if (!config()) return;
      if (!verify(current)) throw new Error('Current PIN is wrong');
      db.setSetting('lock', null);
      locked = false;
      emit();
    },
  };
}

module.exports = { createLock, validPin };
