const { test } = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// A self-signed cert good for both stand-in hostnames
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-id-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '3',
    '-subj',
    '/CN=accounts.google.com',
    '-addext',
    'subjectAltName=DNS:accounts.google.com,DNS:app.example.com',
    '-keyout',
    path.join(certDir, 'k.pem'),
    '-out',
    path.join(certDir, 'c.pem'),
  ],
  { stdio: 'ignore' },
);
const TLS = { key: fs.readFileSync(path.join(certDir, 'k.pem')), cert: fs.readFileSync(path.join(certDir, 'c.pem')) };
const { launchApp, slotIds, waitFor } = require('./helpers.cjs');

// A stand-in for an account's site. Its pages report what the browser looks like to scripts,
// and each request's User-Agent and whether it carried Chrome client hints (Sec-CH-UA).
function siteServer(port) {
  const seen = [];
  const page = `<!doctype html><title>Sign in</title><body><script>
    window.__id = {
      ua: navigator.userAgent,
      hasUAData: !!navigator.userAgentData,
      vendor: navigator.vendor,
      platform: navigator.platform,
      hasChrome: typeof window.chrome !== 'undefined' && window.chrome !== undefined,
      hasDeviceMemory: 'deviceMemory' in navigator && navigator.deviceMemory !== undefined,
      hasConnection: 'connection' in navigator && navigator.connection !== undefined,
      oscpu: navigator.oscpu || '',
    };
  </script>ok</body>`;
  const srv = https.createServer(TLS, (req, res) => {
    seen.push({ host: req.headers.host, ua: req.headers['user-agent'], chHints: Object.keys(req.headers).some((h) => h.startsWith('sec-ch-ua')) });
    res.setHeader('content-type', 'text/html');
    res.end(page);
  });
  return new Promise((r) =>
    srv.listen(port, '127.0.0.1', () => r({ seen, lastFor: (h) => [...seen].reverse().find((x) => (x.host || '').startsWith(h)), close: () => srv.close() })),
  );
}

const idOf = (app, prefix) =>
  app.evaluate(async ({ webContents }, p) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(p));
    return wc ? wc.executeJavaScript('window.__id') : null;
  }, prefix);

test('accounts look like Firefox on Google sign-in only (auto), and everywhere when set to firefox', async () => {
  const google = await siteServer(4811); // stands in for accounts.google.com
  const other = await siteServer(4812); // stands in for a normal site
  const { app, win } = await launchApp({
    env: { MUSEMANAGER_TEST_HOST_RULES: 'MAP accounts.google.com 127.0.0.1:4811, MAP app.example.com 127.0.0.1:4812' },
  });
  try {
    const id = await slotIds(win);
    // Milk: auto (default). Boo: always Firefox.
    await win.evaluate((b) => window.muse.slots.update(b, { identity: 'firefox' }), id.Boo);

    // 1. Milk opens Google's sign-in page -> Firefox in headers and to scripts
    await win.evaluate((m) => window.muse.slots.update(m, { museUrl: 'https://accounts.google.com/signin' }), id.Milk);
    await win.evaluate((m) => window.muse.profile.open(m), id.Milk);
    await waitFor(() => !!google.lastFor('accounts.google.com'), { message: 'google request' });
    const greq = google.lastFor('accounts.google.com');
    assert.match(greq.ua, /Firefox\/\d+/);
    assert.equal(greq.chHints, false, 'no Chrome client hints');
    const gid = await waitFor(() => idOf(app, 'https://accounts.google.com'), { message: 'google page id' });
    assert.match(gid.ua, /Firefox\/\d+/);
    assert.equal(gid.hasUAData, false, 'no navigator.userAgentData');
    assert.equal(gid.hasChrome, false, 'no window.chrome');
    assert.equal(gid.hasDeviceMemory, false, 'no navigator.deviceMemory');
    assert.equal(gid.hasConnection, false, 'no navigator.connection');
    assert.equal(gid.vendor, '');

    // 2. Milk (auto) on a normal site -> stays Chrome
    await win.evaluate((m) => window.muse.slots.update(m, { museUrl: 'https://app.example.com/' }), id.Milk);
    await win.evaluate((m) => window.muse.profile.close(m), id.Milk);
    await win.evaluate((m) => window.muse.profile.open(m), id.Milk);
    await waitFor(() => !!other.lastFor('app.example.com'), { message: 'other request' });
    assert.match(other.lastFor('app.example.com').ua, /Chrome\/\d+/);
    const oid = await waitFor(() => idOf(app, 'https://app.example.com'), { message: 'other page id' });
    assert.match(oid.ua, /Chrome\/\d+/);
    assert.equal(oid.hasUAData, true, 'Chrome client hints present on a normal site');
    assert.equal(oid.hasDeviceMemory, true, 'Chrome properties intact on a normal site');

    // 3. Boo (firefox) on the same normal site -> Firefox everywhere
    await win.evaluate((b) => window.muse.slots.update(b, { museUrl: 'https://app.example.com/' }), id.Boo);
    await win.evaluate((b) => window.muse.profile.open(b), id.Boo);
    await waitFor(() => other.seen.filter((x) => (x.host || '').startsWith('app.example.com')).length >= 2, { message: 'boo request' });
    assert.match(other.lastFor('app.example.com').ua, /Firefox\/\d+/);
  } finally {
    await app.close();
    google.close();
    other.close();
  }
});
