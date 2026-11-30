const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const wp = require('./webpush.cjs');

test('RFC 8291 Appendix A test vector', () => {
  const out = wp.encrypt(
    'When I grow up, I want to be a watermelon',
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    {
      salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'),
      asPrivateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    },
  );
  assert.equal(
    out.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('round trip and VAPID signature', () => {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const sub = { publicKey: ua.getPublicKey('base64url'), privateKey: ua.getPrivateKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  const blob = wp.encrypt('{"title":"Milk replied"}', { p256dh: sub.publicKey, auth: sub.auth });
  assert.equal(wp.decrypt(blob, sub), '{"title":"Milk replied"}');

  const keys = wp.generateVapidKeys();
  const h = wp.vapidAuthorization('https://web.push.apple.com/QWERTY', keys, { subject: 'mailto:x@example.com', now: 1_000_000_000_000 });
  const [, t, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, keys.publicKey);
  const [hd, cl, sig] = t.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(cl, 'base64url')), { aud: 'https://web.push.apple.com', exp: 1_000_000_000 + 43200, sub: 'mailto:x@example.com' });
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  assert.ok(crypto.verify('sha256', Buffer.from(`${hd}.${cl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('only real push services are allowed as endpoints', () => {
  assert.ok(wp.pushEndpointAllowed('https://web.push.apple.com/abc'));
  assert.ok(wp.pushEndpointAllowed('https://fcm.googleapis.com/fcm/send/abc'));
  for (const bad of [
    'http://web.push.apple.com/x',
    'https://evil.com/x',
    'https://web.push.apple.com.evil.com/x',
    'https://127.0.0.1/x',
    'file:///etc/passwd',
    'nonsense',
  ])
    assert.equal(wp.pushEndpointAllowed(bad), false, bad);
});
