// Runs in every frame of an account's pages, before the page's own scripts (sandboxed preload).
// On Google's sign-in pages (or everywhere, if the account is set to act as Firefox) it makes what
// the page can read about the browser match the Firefox identity its requests already carry.
const { contextBridge } = require('electron');

const arg = (name) => {
  const a = process.argv.find((x) => x.startsWith(`--mm-${name}=`));
  return a ? a.slice(name.length + 6) : '';
};
const mode = arg('identity') || 'auto';
const parse = (name) => {
  try {
    return JSON.parse(decodeURIComponent(arg(name)));
  } catch {
    return null;
  }
};
const firefox = parse('firefox');
const chrome = parse('chrome');

// Same rule as identity.cjs isGoogleHost (a sandboxed preload can't load the app's own modules)
const AUTH = /(^|\.)(google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|youtube\.com|google)$/i;
function topHost() {
  try {
    return window.top.location.hostname;
  } catch {
    const o = location.ancestorOrigins;
    try {
      return o && o.length ? new URL(o[o.length - 1]).hostname : '';
    } catch {
      return '';
    }
  }
}

// Runs in the page's own world: what Firefox would show
function actAsFirefox(p) {
  const def = (obj, prop, value) => {
    try {
      Object.defineProperty(obj, prop, { get: () => value, configurable: true, enumerable: true });
    } catch {}
  };
  const undef = (obj, prop) => {
    try {
      Object.defineProperty(obj, prop, { get: () => undefined, configurable: true, enumerable: false });
    } catch {}
    try {
      delete obj[prop];
    } catch {}
  };
  const N = Navigator.prototype;
  def(N, 'userAgent', p.userAgent);
  def(N, 'appVersion', p.appVersion);
  def(N, 'platform', p.platform);
  def(N, 'vendor', '');
  def(N, 'vendorSub', '');
  def(N, 'productSub', '20100101');
  def(N, 'oscpu', p.oscpu);
  def(N, 'buildID', '20181001000000');
  // Chrome-only things that would betray Chromium behind a Firefox user agent. Firefox has none of
  // these, so a "Firefox" that exposes them is an obvious mismatch.
  undef(N, 'userAgentData'); // Chrome client hints
  undef(N, 'deviceMemory');
  undef(N, 'connection'); // NetworkInformation (Chrome-only on desktop)
  undef(N, 'bluetooth');
  undef(N, 'usb');
  undef(N, 'hid');
  undef(N, 'serial');
  undef(N, 'managed');
  for (const prop of ['chrome', 'chromium']) {
    undef(window, prop);
  }
}

// Runs in the page's own world: what real Google Chrome shows. Consistent with the Chrome client
// hints the request headers carry. Unlike the Firefox path, window.chrome is kept (real Chrome has it).
function actAsChrome(p) {
  const def = (obj, prop, value) => {
    try {
      Object.defineProperty(obj, prop, { get: () => value, configurable: true, enumerable: true });
    } catch {}
  };
  const N = Navigator.prototype;
  def(N, 'userAgent', p.userAgent);
  def(N, 'appVersion', p.appVersion);
  def(N, 'platform', p.platform);
  def(N, 'vendor', 'Google Inc.');
  def(N, 'vendorSub', '');
  def(N, 'productSub', '20030107');
  // navigator.userAgentData, matching the Sec-CH-UA headers exactly
  const highEntropy = {
    architecture: 'x86',
    bitness: '64',
    brands: p.brands,
    fullVersionList: p.fullVersionList,
    mobile: false,
    model: '',
    platform: p.uaPlatform,
    platformVersion: p.platformVersion,
    uaFullVersion: p.full,
    wow64: false,
  };
  const uaData = {
    brands: p.brands,
    mobile: false,
    platform: p.uaPlatform,
    getHighEntropyValues: (hints) =>
      Promise.resolve(
        Object.fromEntries(
          (hints || [])
            .map((h) => [h, highEntropy[h]])
            .filter(([, v]) => v !== undefined)
            .concat([
              ['brands', p.brands],
              ['mobile', false],
              ['platform', p.uaPlatform],
            ]),
        ),
      ),
    toJSON: () => ({ brands: p.brands, mobile: false, platform: p.uaPlatform }),
  };
  def(N, 'userAgentData', uaData);
  // window.chrome: real Chrome exposes it on every page; Electron's main world doesn't, so add a stub.
  try {
    if (!window.chrome || typeof window.chrome !== 'object') window.chrome = {};
    const c = window.chrome;
    c.app = c.app || {
      isInstalled: false,
      InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
      RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
    };
    c.runtime = c.runtime || {};
    if (typeof c.csi !== 'function') c.csi = () => ({ onloadT: Date.now(), startE: Date.now(), tran: 15 });
    if (typeof c.loadTimes !== 'function') c.loadTimes = () => ({ requestTime: Date.now() / 1000, finishLoadTime: Date.now() / 1000 });
  } catch {}
}

// Which identity to apply here (same rule as identity.cjs identityFor)
function identityHere() {
  if (mode === 'firefox') return 'firefox';
  if (mode === 'google-chrome') return 'chrome';
  if (mode === 'chrome') return null;
  return AUTH.test(location.hostname) || AUTH.test(topHost()) ? 'firefox' : null;
}

const which = identityHere();
try {
  if (which === 'firefox' && firefox) contextBridge.executeInMainWorld({ func: actAsFirefox, args: [firefox] });
  else if (which === 'chrome' && chrome) contextBridge.executeInMainWorld({ func: actAsChrome, args: [chrome] });
} catch {}
