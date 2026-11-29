const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('./db.cjs');
const { createCompanionAuth } = require('./companion-auth.cjs');

test('pairing codes are single-use and expire; tokens are stored hashed; revocation survives a restart', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mm-auth-')), 'db.sqlite');
  let t = 1_000_000;
  let db = openDb(file);
  let auth = createCompanionAuth({ db, now: () => t });

  const { code } = auth.newPairingCode();
  const r = auth.pair(code, 'Alek iPhone');
  assert.equal(r.ok, true);
  assert.equal(auth.pair(code, 'again').ok, false, 'single use');
  assert.ok(!JSON.stringify(db.listDevices()).includes(r.token), 'token never stored');

  const late = auth.newPairingCode();
  t += 5 * 60_000 + 1;
  assert.match(auth.pair(late.code, 'x').error, /expired/);
  // a newer code replaces an older unused one
  const a = auth.newPairingCode();
  auth.newPairingCode();
  assert.match(auth.pair(a.code, 'x').error, /already used or replaced/);

  assert.equal(auth.check(`Bearer ${r.token}`).device.label, 'Alek iPhone');
  assert.equal(auth.check('').reason, 'missing');
  assert.equal(auth.check('Bearer not-a-real-token-but-long-enough').reason, 'unknown');

  // restart: pairing survives
  db.close();
  db = openDb(file);
  auth = createCompanionAuth({ db, now: () => t });
  assert.equal(auth.check(`Bearer ${r.token}`).ok, true);
  db.revokeDevice(r.device.id);
  db.close();
  db = openDb(file);
  auth = createCompanionAuth({ db, now: () => t });
  assert.equal(auth.check(`Bearer ${r.token}`).reason, 'revoked', 'revocation survives a restart');

  // tickets for the event stream: single use, one minute
  const tk = auth.mintTicket('dev1');
  assert.equal(auth.redeemTicket(tk), 'dev1');
  assert.equal(auth.redeemTicket(tk), null);
  const tk2 = auth.mintTicket('dev1');
  t += 61_000;
  assert.equal(auth.redeemTicket(tk2), null);

  // kill switch
  const { code: c2 } = auth.newPairingCode();
  const r2 = auth.pair(c2, 'iPad');
  assert.equal(db.revokeAllDevices(), 1);
  assert.equal(auth.check(`Bearer ${r2.token}`).reason, 'revoked');
});
