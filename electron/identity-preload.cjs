// Runs in every frame of an account's pages, before the page's own scripts (sandboxed preload).
// On Google's sign-in pages (or everywhere, if the account is set to act as Firefox) it makes what
// the page can read about the browser match the Firefox identity its requests already carry.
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

if (profile && (mode === 'firefox' || (mode === 'auto' && (AUTH.test(location.hostname) || AUTH.test(topHost()))))) {
  try {
    contextBridge.executeInMainWorld({ func: actAsFirefox, args: [profile] });
  } catch {}
}
