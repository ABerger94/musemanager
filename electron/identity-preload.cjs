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

// Same rule as identity.cjs (a sandboxed preload can't load the app's own modules)
const AUTH = /^(accounts\.google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|accounts\.youtube\.com)$/i;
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
  const N = Navigator.prototype;
  def(N, 'userAgent', p.userAgent);
  def(N, 'appVersion', p.appVersion);
  def(N, 'platform', p.platform);
  def(N, 'vendor', '');
  def(N, 'vendorSub', '');
  def(N, 'productSub', '20100101');
  def(N, 'oscpu', p.oscpu);
  def(N, 'buildID', '20181001000000');
  try {
    delete N.userAgentData; // Chrome's client hints: Firefox has none
  } catch {}
  try {
    delete window.chrome; // Chrome-only object
  } catch {}
  if ('chrome' in window) {
    try {
      Object.defineProperty(window, 'chrome', { value: undefined, configurable: true, writable: true });
    } catch {}
  }
}

if (profile && (mode === 'firefox' || (mode === 'auto' && (AUTH.test(location.hostname) || AUTH.test(topHost()))))) {
  try {
    contextBridge.executeInMainWorld({ func: actAsFirefox, args: [profile] });
  } catch {}
}
