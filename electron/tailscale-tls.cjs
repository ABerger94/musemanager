// HTTPS for the phone companion using Tailscale's own certificates (free, issued for this
// machine's tailnet name like asus.tail1234.ts.net). Needs "HTTPS Certificates" turned on in the
// Tailscale admin console (DNS page). Certificates last 90 days; renewed when under 30 are left.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const CANDIDATES = {
  win32: ['C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe'],
  darwin: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale'],
  linux: ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'],
};

function run(cli, args, timeout = 60_000) {
  return new Promise((resolve) => {
    execFile(cli, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || err?.message || '') }),
    );
  });
}

function findCli() {
  if (process.env.MUSEMANAGER_TEST_TAILSCALE_CLI) return process.env.MUSEMANAGER_TEST_TAILSCALE_CLI; // tests only
  for (const p of CANDIDATES[process.platform] ?? []) if (fs.existsSync(p)) return p;
  return 'tailscale'; // on PATH, if anywhere
}

// Friendly reasons for the common failures
function explain(stderr) {
  if (/ENOENT|not found|not recognized/i.test(stderr)) return 'The Tailscale app wasn’t found on this computer.';
  if (/not enabled|HTTPS.*(disabled|not enabled)|enable HTTPS/i.test(stderr))
    return 'HTTPS certificates are off for your tailnet. Turn them on in the Tailscale admin console → DNS → HTTPS Certificates, then try again.';
  if (/MagicDNS/i.test(stderr)) return 'MagicDNS is off for your tailnet. Turn it on in the Tailscale admin console → DNS, then try again.';
  if (/Access is denied|permission|operator/i.test(stderr))
    return 'Tailscale refused to make a certificate for this user. Try running Muse Manager once as the user who set up Tailscale.';
  return `Tailscale couldn’t make a certificate: ${stderr.split('\n').find((l) => l.trim()) ?? 'unknown error'}`;
}

function readCert(certPath, keyPath) {
  try {
    const cert = fs.readFileSync(certPath);
    const key = fs.readFileSync(keyPath);
    const x = new crypto.X509Certificate(cert);
    return { cert, key, validTo: new Date(x.validTo).getTime(), fingerprint: x.fingerprint256 };
  } catch {
    return null;
  }
}

// Returns { ok, cert, key, hostname, validTo, fingerprint } or { ok: false, error }.
async function ensureCertificate(dir, { now = Date.now() } = {}) {
  const cli = findCli();
  const st = await run(cli, ['status', '--json'], 20_000);
  if (!st.ok) return { ok: false, error: explain(st.stderr) };
  let hostname;
  try {
    const j = JSON.parse(st.stdout);
    hostname = String(j.Self?.DNSName || '').replace(/\.$/, '');
    if (j.CertDomains?.length && !j.CertDomains.includes(hostname)) hostname = j.CertDomains[0];
  } catch {
    return { ok: false, error: 'Couldn’t read Tailscale’s status.' };
  }
  if (!hostname || !hostname.endsWith('.ts.net')) return { ok: false, error: explain('MagicDNS') };

  fs.mkdirSync(dir, { recursive: true });
  const certPath = path.join(dir, `${hostname}.crt`);
  const keyPath = path.join(dir, `${hostname}.key`);
  let have = readCert(certPath, keyPath);
  if (!have || have.validTo - now < 30 * 86_400_000) {
    const r = await run(cli, ['cert', '--cert-file', certPath, '--key-file', keyPath, hostname]);
    if (!r.ok) return have && have.validTo > now ? { ok: true, ...have, hostname, warning: explain(r.stderr) } : { ok: false, error: explain(r.stderr) };
    have = readCert(certPath, keyPath);
    if (!have) return { ok: false, error: 'Tailscale made a certificate, but it couldn’t be read.' };
  }
  return { ok: true, ...have, hostname };
}

module.exports = { ensureCertificate, explain, findCli };
