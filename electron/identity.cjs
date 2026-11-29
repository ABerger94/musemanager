// Browser identity for account profiles.
//
// Google refuses sign-in from browsers it thinks are embedded ("This browser or app may not be
// secure"). Beyond the user-agent string it looks at Chrome's client hints (Sec-CH-UA headers,
// navigator.userAgentData) and other Chrome-only details, which in an app say "Chromium" rather
// than "Google Chrome". Firefox has none of those, so on Google's sign-in pages a profile presents
// itself consistently as Firefox: request headers, and what the page's scripts can see.
//
// Modes per account: 'auto' (Firefox on Google sign-in pages only; the default),
// 'firefox' (everywhere), 'chrome' (no changes).

const GOOGLE_AUTH_HOST = /^(accounts\.google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|accounts\.youtube\.com)$/i;
const isGoogleAuthHost = (host) => GOOGLE_AUTH_HOST.test(String(host || ''));
// Any Google property that may host or embed a Google sign-in (accounts, Gemini, YouTube, Docs...).
// Infrastructure hosts (gstatic.com, googleapis.com, googleusercontent.com) are deliberately not here.
const GOOGLE_HOST = /(^|\.)(google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|youtube\.com|google)$/i;
const isGoogleHost = (host) => GOOGLE_HOST.test(String(host || ''));
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

// Firefox ships every 4 weeks; 140 came out 2025-06-24. Work the current version out from the date
// so the identity never looks years out of date.
function firefoxVersion(now = Date.now()) {
  const base = Date.UTC(2025, 5, 24);
  return 140 + Math.max(0, Math.floor((now - base) / (28 * 86_400_000)));
}

// What Firefox reports on this computer's platform
function firefoxProfile(platform = process.platform, now = Date.now()) {
  const v = firefoxVersion(now);
  const os =
    platform === 'win32'
      ? { token: 'Windows NT 10.0; Win64; x64', navPlatform: 'Win32', appVersion: '5.0 (Windows)' }
      : platform === 'darwin'
        ? { token: 'Macintosh; Intel Mac OS X 10.15', navPlatform: 'MacIntel', appVersion: '5.0 (Macintosh)', oscpu: 'Intel Mac OS X 10.15' }
        : { token: 'X11; Linux x86_64', navPlatform: 'Linux x86_64', appVersion: '5.0 (X11)', oscpu: 'Linux x86_64' };
  return {
    userAgent: `Mozilla/5.0 (${os.token}; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`,
    platform: os.navPlatform,
    appVersion: os.appVersion,
    oscpu: os.oscpu ?? os.token,
  };
}

// Genuine Google Chrome identity. The engine IS Chromium, so claiming real Chrome is consistent
// at every layer (TLS, HTTP/2, V8, Blink) — unlike the Firefox disguise. The only thing plain
// Electron lacks is the "Google Chrome" brand in the client hints, which this supplies.
// GREASE brand per the design brief; real Chrome rotates it, but a fixed valid value is accepted.
const CHROME_GREASE = 'Not-A.Brand';

function chromeProfile(platform = process.platform, chrome = process.versions.chrome || '120.0.0.0') {
  const full = chrome;
  const major = full.split('.')[0];
  const os =
    platform === 'win32'
      ? { token: 'Windows NT 10.0; Win64; x64', navPlatform: 'Win32', uaPlatform: 'Windows', platformVersion: '15.0.0' }
      : platform === 'darwin'
        ? { token: 'Macintosh; Intel Mac OS X 10_15_7', navPlatform: 'MacIntel', uaPlatform: 'macOS', platformVersion: '14.6.1' }
        : { token: 'X11; Linux x86_64', navPlatform: 'Linux x86_64', uaPlatform: 'Linux', platformVersion: '' };
  const userAgent = `Mozilla/5.0 (${os.token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${full} Safari/537.36`;
  return {
    userAgent,
    appVersion: userAgent.replace('Mozilla/', ''),
    platform: os.navPlatform,
    uaPlatform: os.uaPlatform,
    platformVersion: os.platformVersion,
    full,
    major,
    brands: [
      { brand: 'Google Chrome', version: major },
      { brand: 'Chromium', version: major },
      { brand: CHROME_GREASE, version: '24' },
    ],
    fullVersionList: [
      { brand: 'Google Chrome', version: full },
      { brand: 'Chromium', version: full },
      { brand: CHROME_GREASE, version: '24.0.0.0' },
    ],
  };
}

const secChUa = (p) => `"Google Chrome";v="${p.major}", "Chromium";v="${p.major}", "${CHROME_GREASE}";v="24"`;

// Which identity to present for this request/page: 'firefox' | 'chrome' | null (no change).
function identityFor(mode, url, topUrl) {
  if (mode === 'firefox') return 'firefox';
  if (mode === 'google-chrome') return 'chrome';
  if (mode === 'chrome') return null;
  // auto: Firefox on any Google property (so Gemini's page and the sign-in page both match)
  return isGoogleHost(hostOf(url)) || isGoogleHost(hostOf(topUrl)) ? 'firefox' : null;
}
// Kept for the existing tests
const actsAsFirefox = (mode, url, topUrl) => identityFor(mode, url, topUrl) === 'firefox';

// Request headers rewritten to Firefox's: its user agent, and no Chrome client hints.
function firefoxHeaders(headers, profile) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk.startsWith('sec-ch-ua') || lk === 'user-agent') continue;
    out[k] = v;
  }
  out['User-Agent'] = profile.userAgent;
  return out;
}

// Request headers rewritten to real Chrome's: UA plus the short client-hint set (full versions
// are only exposed via JS). Replaces whatever sec-ch-ua headers were there.
function chromeHeaders(headers, profile) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk.startsWith('sec-ch-ua') || lk === 'user-agent') continue;
    out[k] = v;
  }
  out['User-Agent'] = profile.userAgent;
  out['sec-ch-ua'] = secChUa(profile);
  out['sec-ch-ua-mobile'] = '?0';
  out['sec-ch-ua-platform'] = `"${profile.uaPlatform}"`;
  return out;
}

const MODES = ['auto', 'firefox', 'chrome', 'google-chrome'];

module.exports = {
  isGoogleAuthHost,
  isGoogleHost,
  firefoxVersion,
  firefoxProfile,
  chromeProfile,
  secChUa,
  identityFor,
  actsAsFirefox,
  firefoxHeaders,
  chromeHeaders,
  MODES,
};
