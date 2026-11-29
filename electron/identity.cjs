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

// Should this request / page act as Firefox? (topUrl: the page that made the request)
function actsAsFirefox(mode, url, topUrl) {
  if (mode === 'firefox') return true;
  if (mode === 'chrome') return false;
  // auto: any Google property (so the whole sign-in flow — Gemini's page and the sign-in page — matches)
  return isGoogleHost(hostOf(url)) || isGoogleHost(hostOf(topUrl));
}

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

const MODES = ['auto', 'firefox', 'chrome'];

module.exports = { isGoogleAuthHost, isGoogleHost, firefoxVersion, firefoxProfile, actsAsFirefox, firefoxHeaders, MODES };
