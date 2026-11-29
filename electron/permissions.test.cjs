const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decide, isMuseSite, popupAllowed } = require('./permissions.cjs');

const muse = 'https://muse.example.com/app';

test('microphone only for Muse site; camera only for Google sign-in verification', () => {
  const base = { permission: 'media', museUrl: muse };
  assert.equal(decide({ ...base, requestingUrl: 'https://muse.example.com/chat', mediaTypes: ['audio'] }), true);
  assert.equal(decide({ ...base, requestingUrl: 'https://voice.example.com/', mediaTypes: ['audio'] }), true);
  assert.equal(decide({ ...base, requestingUrl: 'https://muse.example.com/', mediaTypes: ['audio', 'video'] }), false);
  assert.equal(decide({ ...base, requestingUrl: 'https://muse.example.com/', mediaTypes: 'video' }), false);
  assert.equal(decide({ ...base, requestingUrl: 'https://evil.com/', mediaTypes: ['audio'] }), false);
  assert.equal(decide({ ...base, requestingUrl: 'https://example.com.evil.com/', mediaTypes: ['audio'] }), false);
  assert.equal(decide({ ...base, requestingUrl: 'https://muse.example.com/', mediaTypes: ['audio'], micEnabled: false }), false);
});

test('other permissions', () => {
  const r = (permission, url = 'https://muse.example.com/') => decide({ permission, requestingUrl: url, museUrl: muse });
  assert.equal(r('speaker-selection'), true);
  assert.equal(r('speaker-selection', 'https://ads.net/'), false);
  assert.equal(r('fullscreen'), true);
  assert.equal(r('clipboard-sanitized-write'), true);
  for (const p of ['geolocation', 'notifications', 'midi', 'usb', 'hid', 'serial', 'openExternal']) assert.equal(r(p), false, p);
});

test('site matching and popups', () => {
  assert.equal(isMuseSite('http://localhost:4560/x', 'http://localhost:4560/'), true);
  assert.equal(isMuseSite('http://127.0.0.1:4560/', 'http://localhost:4560/'), false);
  assert.equal(isMuseSite('file:///etc/passwd', muse), false);
  for (const u of ['https://accounts.google.com/o/oauth2', 'http://x.test/', 'about:blank', '']) assert.equal(popupAllowed(u), true, u);
  for (const u of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,hi', 'chrome://settings']) assert.equal(popupAllowed(u), false, u);
});

test('camera granted on Google auth hosts only', () => {
  const base = { permission: 'media', museUrl: muse };
  assert.equal(decide({ ...base, requestingUrl: 'https://accounts.google.com/v3/signin', mediaTypes: ['video'] }), true);
  assert.equal(decide({ ...base, requestingUrl: 'https://accounts.youtube.com/', mediaTypes: ['audio', 'video'] }), true);
  assert.equal(decide({ ...base, requestingUrl: 'https://gemini.google.com/', mediaTypes: ['video'] }), false, 'not the auth host itself');
  assert.equal(decide({ ...base, requestingUrl: 'https://accounts.google.com.evil.com/', mediaTypes: ['video'] }), false);
  assert.equal(decide({ ...base, requestingUrl: 'https://evil.com/', mediaTypes: ['video'] }), false);
});
