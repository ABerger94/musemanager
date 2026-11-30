// Per-slot "VPN": routes one account's profile through its own proxy endpoint
// (SOCKS5 / HTTP), leaving every other profile and the rest of the laptop untouched.
// Many VPN providers hand out SOCKS5/HTTP endpoints for exactly this.
const { app, safeStorage } = require('electron');
const { parseProxy } = require('./db.cjs');

const IP_CHECK_URL = 'https://api.ipify.org?format=json';

function createNetwork({ db, sessionFor, slotForSession }) {
  // Automated tests on machines with no OS keychain only. Never set this for real use.
  if (process.env.MUSEMANAGER_TEST_INSECURE_SECRETS === '1' && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);

  // Chromium refuses to fall back to a direct connection when a proxy is set,
  // so if the proxy is down that account goes offline instead of leaking your real IP.
  async function apply(slotId, ses = sessionFor(slotId)) {
    const slot = db.getSlot(slotId);
    try {
      if (slot?.vpnEnabled && slot.vpnProxy) {
        const u = new URL(parseProxy(slot.vpnProxy).url);
        await ses.setProxy({ proxyRules: `${u.protocol}//${u.host}`, proxyBypassRules: '<local>' });
      } else {
        await ses.setProxy({ mode: 'direct' });
      }
    } catch (e) {
      // Fail closed: an unreadable proxy setting means no network for this slot, not a direct connection.
      await ses.setProxy({ proxyRules: 'socks5://127.0.0.1:9' });
      throw e;
    }
    await ses.closeAllConnections();
  }

  function encrypt(password) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's keychain isn't available, so a proxy password can't be stored safely");
    return safeStorage.encryptString(password).toString('base64');
  }

  function decrypt(secret) {
    if (!secret) return '';
    try {
      return safeStorage.decryptString(Buffer.from(secret, 'base64'));
    } catch {
      return '';
    }
  }

  async function configure(slotId, { enabled, proxy }) {
    const { url, password } = parseProxy(proxy);
    const scheme = url.split(':')[0];
    const hasUser = url.includes('@');
    if (hasUser && scheme.startsWith('socks')) {
      throw new Error(
        "SOCKS proxies with a username/password aren't supported by Chromium. Use the provider's HTTP proxy, or a SOCKS endpoint that doesn't need a login.",
      );
    }
    // No username: forget any old password. Username + password: store it encrypted. Username only: keep the saved one.
    const secret = !hasUser ? '' : password ? encrypt(password) : null;
    db.setSlotNetwork(slotId, { enabled: !!enabled, proxyUrl: url, secret });
    await apply(slotId);
    return db.getSlot(slotId);
  }

  // Proxy logins: answer with the slot's own credentials, never anyone else's.
  app.on('login', (event, webContents, details, authInfo, callback) => {
    if (!authInfo.isProxy || !webContents) return;
    const slotId = slotForSession(webContents.session);
    const slot = slotId && db.getSlot(slotId);
    if (!slot?.vpnEnabled || !slot.vpnProxy) return;
    const u = new URL(slot.vpnProxy);
    if (`${u.hostname}:${u.port}` !== `${authInfo.host}:${authInfo.port}`) return;
    event.preventDefault();
    callback(decodeURIComponent(u.username), decrypt(db.getSlotSecret(slotId)));
  });

  // Asks a public "what's my IP" service through this slot's route, so you can see the endpoint works.
  async function test(slotId, ready) {
    await ready;
    const ses = sessionFor(slotId);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await ses.fetch(IP_CHECK_URL, { signal: ctrl.signal, cache: 'no-store' });
      if (res.status === 407) return { ok: false, error: 'Proxy rejected the username/password' };
      if (!res.ok) return { ok: false, error: `Check failed (HTTP ${res.status})` };
      const { ip } = await res.json();
      return { ok: true, ip, viaProxy: !!db.getSlot(slotId)?.vpnEnabled };
    } catch (e) {
      return { ok: false, error: ctrl.signal.aborted ? 'Timed out — is the proxy reachable?' : e.message };
    } finally {
      clearTimeout(timer);
    }
  }

  return { apply, configure, test };
}

module.exports = { createNetwork, IP_CHECK_URL };
