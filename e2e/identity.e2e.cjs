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
      brands: navigator.userAgentData ? JSON.stringify(navigator.userAgentData.brands) : '',
      uaPlatform: navigator.userAgentData ? navigator.userAgentData.platform : '',
      vendor: navigator.vendor,
      platform: navigator.platform,
      hasChrome: typeof window.chrome !== 'undefined' && window.chrome !== undefined,
      hasDeviceMemory: 'deviceMemory' in navigator && navigator.deviceMemory !== undefined,
      hasConnection: 'connection' in navigator && navigator.connection !== undefined,
      oscpu: navigator.oscpu || '',
    };
    if (navigator.userAgentData) navigator.userAgentData.getHighEntropyValues(['fullVersionList', 'platformVersion']).then((v) => { window.__hev = JSON.stringify(v); });
  </script>ok</body>`;
  const srv = https.createServer(TLS, (req, res) => {
    const chHeaders = Object.fromEntries(Object.entries(req.headers).filter(([h]) => h.startsWith('sec-ch-ua')));
    seen.push({ host: req.headers.host, ua: req.headers['user-agent'], chHints: Object.keys(chHeaders).length > 0, chHeaders });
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

    // 4. Aeva (google-chrome) on the Google host -> genuine Chrome: headers and JS agree, window.chrome kept
    await win.evaluate((a) => window.muse.slots.update(a, { identity: 'google-chrome', museUrl: 'https://accounts.google.com/signin' }), id.Aeva);
    await win.evaluate((a) => window.muse.profile.open(a), id.Aeva);
    await waitFor(() => google.seen.length >= 2, { message: 'chrome-mode request' });
    const appChrome = await app.evaluate(() => process.versions.chrome); // the real engine version
    const prof = require('../electron/identity.cjs').chromeProfile(process.platform, appChrome);
    const creq = [...google.seen].reverse().find((x) => (x.host || '').startsWith('accounts.google.com'));
    const major = creq.ua.match(/Chrome\/(\d+)/)[1];
    assert.equal(major, prof.major, 'UA major equals the Chromium major version');
    assert.equal(
      creq.chHeaders['sec-ch-ua'],
      `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not-A.Brand";v="24"`,
      'Google Chrome brand in the client hints',
    );
    assert.equal(creq.chHeaders['sec-ch-ua-mobile'], '?0');
    assert.equal(creq.chHeaders['sec-ch-ua-platform'], `"${prof.uaPlatform}"`);
    const cid = await waitFor(() => idOf(app, 'https://accounts.google.com'), { message: 'chrome page id' });
    assert.match(cid.ua, /Chrome\/\d+/);
    assert.equal(cid.vendor, 'Google Inc.');
    assert.equal(cid.hasChrome, true, 'window.chrome kept in Chrome mode');
    assert.equal(cid.uaPlatform, prof.uaPlatform);
    assert.deepEqual(
      JSON.parse(cid.brands),
      [
        { brand: 'Google Chrome', version: major },
        { brand: 'Chromium', version: major },
        { brand: 'Not-A.Brand', version: '24' },
      ],
      'userAgentData brands match the header',
    );
    const hev = await waitFor(
      () =>
        app.evaluate(({ webContents }) => {
          const w = webContents.getAllWebContents().find((x) => x.getURL().startsWith('https://accounts.google.com'));
          return w ? w.executeJavaScript('window.__hev') : null;
        }),
      { message: 'high entropy values' },
    );
    const hv = JSON.parse(hev);
    assert.equal(hv.platformVersion, prof.platformVersion);
    assert.equal(
      hv.fullVersionList.find((b) => b.brand === 'Google Chrome').version,
      creq.ua.match(/Chrome\/([\d.]+)/)[1],
      'full version in JS matches the UA',
    );
  } finally {
    await app.close();
    google.close();
    other.close();
  }
});
