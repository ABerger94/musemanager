// Phone companion: pairing and device tokens.
//
// - Pairing code: single-use, 5 minutes, shown on the desktop as a QR / link. It is only good for
//   one exchange, so a leaked screenshot of the QR is not a standing credential.
// - Device token: long-lived, given to the phone once at pairing. The desktop keeps only its
//   SHA-256 hash (tokens are 256 random bits, so a fast hash is the right tool here).
// - Revocation (one device, or all of them via the kill switch) is stored in SQLite and checked
//   on every request.
const crypto = require('node:crypto');

const PAIRING_TTL_MS = 5 * 60_000;
const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

function createCompanionAuth({ db, now = () => Date.now() }) {
  const pairings = new Map(); // codeHash -> expiresAt (in memory: a restart cancels unused codes)

  return {
    // A new pairing code (cancels any earlier unused one)
    newPairingCode() {
      pairings.clear();
      const code = random(24);
      pairings.set(hash(code), now() + PAIRING_TTL_MS);
      return { code, expiresAt: now() + PAIRING_TTL_MS };
    },

    // Phone exchanges the pairing code for its device token (once).
    pair(code, label) {
      const key = hash(code);
      const expires = pairings.get(key);
      pairings.delete(key); // single use, even when it failed
      if (!expires) return { ok: false, error: 'This pairing link was already used or replaced. Make a new one on the desktop.' };
      if (now() > expires) return { ok: false, error: 'This pairing link has expired (5 minutes). Make a new one on the desktop.' };
      const token = random(32);
      const id = crypto.randomUUID();
      const name =
        String(label || 'Phone')
          .trim()
          .slice(0, 60) || 'Phone';
      db.addDevice({ id, label: name, tokenHash: hash(token) });
      return { ok: true, token, device: { id, label: name } };
    },

    // Authorization: Bearer <token> -> { ok, device } | { ok:false, reason: 'missing'|'unknown'|'revoked' }
    check(authorizationHeader) {
      const m = /^Bearer\s+([\w-]{20,200})$/.exec(String(authorizationHeader || '').trim());
      if (!m) return { ok: false, reason: 'missing' };
      const device = db.deviceByTokenHash(hash(m[1]));
      if (!device) return { ok: false, reason: 'unknown' };
      if (device.revokedAt) return { ok: false, reason: 'revoked', device };
      return { ok: true, device };
    },

    // Short-lived, single-use tickets so the SSE stream (EventSource can't send headers) never
    // carries the device token in its URL.
    tickets: new Map(),
    mintTicket(deviceId) {
      const t = random(24);
      this.tickets.set(hash(t), { deviceId, expires: now() + 60_000 });
      return t;
    },
    redeemTicket(ticket) {
      const key = hash(ticket || '');
      const t = this.tickets.get(key);
      this.tickets.delete(key);
      if (!t || now() > t.expires) return null;
      return t.deviceId;
    },
    // Drop expired tickets and pairing codes so the maps stay bounded in a
    // long-running app. Called on the server's sweep timer.
    sweep() {
      const t = now();
      for (const [k, v] of this.tickets) if (t > v.expires) this.tickets.delete(k);
      for (const [k, e] of pairings) if (t > e) pairings.delete(k);
    },
    hasPendingPairing: () => [...pairings.values()].some((e) => e > now()),
    cancelPairing: () => pairings.clear(),
  };
}

module.exports = { createCompanionAuth, hash, PAIRING_TTL_MS };
