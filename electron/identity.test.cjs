const { test } = require('node:test');
const assert = require('node:assert/strict');
const id = require('./identity.cjs');

test('Google sign-in hosts, modes, Firefox profile and headers', () => {
  for (const h of ['accounts.google.com', 'accounts.google.co.uk', 'accounts.youtube.com']) assert.ok(id.isGoogleAuthHost(h), h);
  for (const h of ['gemini.google.com', 'google.com', 'accounts.google.com.evil.com', 'chatgpt.com']) assert.equal(id.isGoogleAuthHost(h), false, h);

  assert.equal(id.actsAsFirefox('auto', 'https://accounts.google.com/v3/signin', ''), true);
  assert.equal(id.actsAsFirefox('auto', 'https://gemini.google.com/app', ''), true, 'Gemini itself, so the whole flow matches');
  assert.equal(id.actsAsFirefox('auto', 'https://ssl.gstatic.com/x.js', 'https://accounts.google.com/signin'), true, 'resources of a Google page too');
  assert.equal(
    id.actsAsFirefox('auto', 'https://fonts.googleapis.com/x', 'https://chatgpt.com/'),
    false,
    'Google infra host on a non-Google page is not spoofed',
  );
  assert.equal(id.actsAsFirefox('auto', 'https://chatgpt.com/', 'https://chatgpt.com/'), false);
  assert.ok(id.isGoogleHost('gemini.google.com') && id.isGoogleHost('accounts.google.com') && id.isGoogleHost('www.youtube.com'));
  assert.ok(!id.isGoogleHost('gstatic.com') && !id.isGoogleHost('googleapis.com') && !id.isGoogleHost('google.com.evil.com'));
  assert.equal(id.actsAsFirefox('firefox', 'https://chatgpt.com/', ''), true);
  assert.equal(id.actsAsFirefox('chrome', 'https://accounts.google.com/', ''), false);

  assert.equal(id.firefoxVersion(Date.UTC(2025, 5, 24)), 140);
  assert.equal(id.firefoxVersion(Date.UTC(2026, 10, 29)), 158);
  const win = id.firefoxProfile('win32', Date.UTC(2026, 10, 29));
  assert.equal(win.userAgent, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:158.0) Gecko/20100101 Firefox/158.0');
  assert.equal(win.platform, 'Win32');

  const h = id.firefoxHeaders({ 'User-Agent': 'Chrome', 'sec-ch-ua': '"Chromium"', 'Sec-CH-UA-Platform': '"Windows"', Accept: '*/*' }, win);
  assert.deepEqual(h, { Accept: '*/*', 'User-Agent': win.userAgent });
});

test('genuine Google Chrome identity: version derived from the engine, headers match the preload', () => {
  const p = id.chromeProfile('win32', '156.0.8078.109');
  assert.equal(p.major, '156');
  assert.match(
    p.userAgent,
    /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/156\.0\.8078\.109 Safari\/537\.36$/,
  );
  // UA major version must equal the Chromium major version
  assert.equal(p.userAgent.match(/Chrome\/(\d+)/)[1], p.major);

  // identityFor dispatch
  assert.equal(id.identityFor('google-chrome', 'https://accounts.google.com/', ''), 'chrome');
  assert.equal(id.identityFor('google-chrome', 'https://anything.example/', ''), 'chrome', 'chrome everywhere in that mode');
  assert.equal(id.identityFor('firefox', 'https://x/', ''), 'firefox');
  assert.equal(id.identityFor('chrome', 'https://accounts.google.com/', ''), null, 'no change');
  assert.equal(id.identityFor('auto', 'https://gemini.google.com/', ''), 'firefox');
  assert.equal(id.identityFor('auto', 'https://chatgpt.com/', ''), null);

  // The Sec-CH-UA header brands/versions match what the preload reports (userAgentData.brands)
  const h = id.chromeHeaders({ 'User-Agent': 'old', 'sec-ch-ua': 'junk', Accept: '*/*' }, p);
  assert.equal(h['User-Agent'], p.userAgent);
  assert.equal(h['sec-ch-ua'], '"Google Chrome";v="156", "Chromium";v="156", "Not-A.Brand";v="24"');
  assert.equal(h['sec-ch-ua-mobile'], '?0');
  assert.equal(h['sec-ch-ua-platform'], '"Windows"');
  assert.equal(h.Accept, '*/*');
  assert.equal(id.secChUa(p), h['sec-ch-ua']);
  // brands exposed to JS line up with the header
  assert.deepEqual(p.brands, [
    { brand: 'Google Chrome', version: '156' },
    { brand: 'Chromium', version: '156' },
    { brand: 'Not-A.Brand', version: '24' },
  ]);
  assert.ok(id.MODES.includes('google-chrome'));
});
