const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveTailscaleIPv4 } = require('./companion-server.cjs');

test('finds the Tailscale address (100.64.0.0/10), never LAN or loopback', () => {
  const ifs = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    'Wi-Fi': [{ address: '192.168.1.20', family: 'IPv4', internal: false }],
    eth9: [{ address: '100.200.1.1', family: 'IPv4', internal: false }], // 100.x but outside the Tailscale range
    Tailscale: [
      { address: 'fd7a:115c:a1e0::1', family: 'IPv6', internal: false },
      { address: '100.101.102.103', family: 'IPv4', internal: false },
    ],
  };
  assert.equal(resolveTailscaleIPv4(ifs), '100.101.102.103');
  assert.equal(resolveTailscaleIPv4({ 'Wi-Fi': ifs['Wi-Fi'], lo: ifs.lo }), null);
  assert.equal(resolveTailscaleIPv4({ utun4: [{ address: '100.64.0.7', family: 4, internal: false }] }), '100.64.0.7');
});
