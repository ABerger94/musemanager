// Web Push (RFC 8030) with message encryption (RFC 8291, aes128gcm per RFC 8188) and
// VAPID sender identification (RFC 8292), using only Node's built-in crypto.
// The push service (Apple's, for an iPhone) only relays an encrypted blob: it can't read it.
const crypto = require('node:crypto');
const https = require('node:https');
const http = require('node:http');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const unb64u = (s) => Buffer.from(String(s), 'base64url');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// Push services a phone or browser can hand us. Anything else is refused, so a paired device can't
// make the laptop send requests to arbitrary addresses.
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
  /^push\.services\.mozilla\.com$/,
];
function pushEndpointAllowed(endpoint, extraHosts = []) {
  try {
    const u = new URL(endpoint);
    if (extraHosts.includes(u.host)) return true; // tests only
    return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

// A P-256 key pair for VAPID, as raw base64url (public: 65-byte uncompressed point; private: 32-byte d).
function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

function vapidPrivateKeyObject({ publicKey, privateKey }) {
  const pub = unb64u(publicKey);
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: b64u(unb64u(privateKey)), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
}

// Authorization header value: "vapid t=<ES256 JWT>, k=<public key>"
function vapidAuthorization(endpoint, keys, { subject, now = Date.now() } = {}) {
  const aud = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: vapidPrivateKeyObject(keys), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${keys.publicKey}`;
}

// RFC 8291 encryption. `p256dh` and `auth` come from the browser's PushSubscription.
// salt / asPrivateKey can be fixed for test vectors; normally they're random per message.
function encrypt(plaintext, { p256dh, auth }, { salt = crypto.randomBytes(16), asPrivateKey = null } = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const as = crypto.createECDH('prime256v1');
  if (asPrivateKey) as.setPrivateKey(unb64u(asPrivateKey));
  else as.generateKeys();
  const asPublic = as.getPublicKey();
  const ecdhSecret = as.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]);
  const ikm = hmac(prkKey, keyInfo);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

// The receiving side (used by tests to prove the round trip).
function decrypt(payload, { privateKey, publicKey, auth }) {
  const salt = payload.subarray(0, 16);
  const idlen = payload[20];
  const asPublic = payload.subarray(21, 21 + idlen);
  const body = payload.subarray(21 + idlen);
  const ua = crypto.createECDH('prime256v1');
  ua.setPrivateKey(unb64u(privateKey));
  const uaPublic = unb64u(publicKey);
  const ecdhSecret = ua.computeSecret(asPublic);
  const prkKey = hmac(unb64u(auth), ecdhSecret);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(body.subarray(body.length - 16));
  const out = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]);
  return out.subarray(0, out.lastIndexOf(2)).toString('utf8');
}

// Send one notification. Resolves { status } (201 = accepted; 404/410 = subscription is gone).
function send(subscription, payload, { vapidKeys, subject, ttl = 86400, urgency = 'normal', topic } = {}) {
  const body = encrypt(JSON.stringify(payload), subscription.keys);
  const u = new URL(subscription.endpoint);
  const headers = {
    Authorization: vapidAuthorization(subscription.endpoint, vapidKeys, { subject }),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    'Content-Length': body.length,
    TTL: String(ttl),
    Urgency: urgency,
  };
  if (topic) headers.Topic = topic;
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve) => {
    const req = lib.request(u, { method: 'POST', headers, timeout: 15000 }, (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.end(body);
  });
}

module.exports = { generateVapidKeys, vapidAuthorization, encrypt, decrypt, send, pushEndpointAllowed, b64u, unb64u };
