// Runs in every frame of an account's pages, before the page's own scripts (sandboxed preload).
// On Google's sign-in pages (or everywhere, if the account is set to act as Firefox) it makes what
// the page can read about the browser match the identity its requests already carry — Firefox for
// most accounts, genuine Google Chrome for accounts in 'google-chrome' mode.
const { contextBridge } = require('electron');

const arg = (name) => {
  const a = process.argv.find((x) => x.startsWith(`--mm-${name}=`));
  return a ? a.slice(name.length + 6) : '';
};
const mode = arg('identity') || 'auto';
let profile = null;
try {
  profile = JSON.parse(decodeURIComponent(arg('firefox')));
} catch {}
let chromeProf = null;
try {
  chromeProf = JSON.parse(decodeURIComponent(arg('chrome')));
} catch {}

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

// Runs in the page's own world: what real Google Chrome would show. The engine really is Chromium,
// so unlike the Firefox act nothing gets hidden — window.chrome stays, and userAgentData reports
// the same brands and versions the request headers carry.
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
  const uaData = {
    brands: p.brands,
    mobile: false,
    platform: p.uaPlatform,
    getHighEntropyValues: (hints) => {
      const all = {
        architecture: p.architecture,
        bitness: p.bitness,
        brands: p.brands,
        fullVersionList: p.fullVersionList,
        mobile: false,
        model: '',
        platform: p.uaPlatform,
        platformVersion: p.platformVersion,
        uaFullVersion: p.fullVersion,
        wow64: false,
      };
      const out = { brands: all.brands, mobile: all.mobile, platform: all.platform };
      for (const h of hints || []) if (h in all) out[h] = all[h];
      return Promise.resolve(out);
    },
    toJSON: () => ({ brands: p.brands, mobile: false, platform: p.uaPlatform }),
  };
  def(N, 'userAgentData', uaData);
}

if (chromeProf && mode === 'google-chrome' && (AUTH.test(location.hostname) || AUTH.test(topHost()))) {
  try {
    contextBridge.executeInMainWorld({ func: actAsChrome, args: [chromeProf] });
  } catch {}
}

if (profile && (mode === 'firefox' || (mode === 'auto' && (AUTH.test(location.hostname) || AUTH.test(topHost()))))) {
  try {
    contextBridge.executeInMainWorld({ func: actAsFirefox, args: [profile] });
  } catch {}
}
