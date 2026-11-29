const { test } = require('node:test');
const assert = require('node:assert/strict');
const id = require('./identity.cjs');

test('Google sign-in hosts, modes, Firefox profile and headers', () => {
  for (const h of ['accounts.google.com', 'accounts.google.co.uk', 'accounts.youtube.com']) assert.ok(id.isGoogleAuthHost(h), h);
  for (const h of ['gemini.google.com', 'google.com', 'accounts.google.com.evil.com', 'chatgpt.com']) assert.equal(id.isGoogleAuthHost(h), false, h);

  assert.equal(id.actsAsFirefox('auto', 'https://accounts.google.com/v3/signin', ''), true);
  assert.equal(id.actsAsFirefox('auto', 'https://gemini.google.com/app', ''), true, 'Gemini itself, so the whole flow matches');
  assert.equal(id.actsAsFirefox('auto', 'https://ssl.gstatic.com/x.js', 'https://accounts.google.com/signin'), true, 'resources of a Google page too');
  assert.equal(id.actsAsFirefox('auto', 'https://fonts.googleapis.com/x', 'https://chatgpt.com/'), false, 'Google infra host on a non-Google page is not spoofed');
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
