// What a Muse profile is allowed to do. Pure logic (no Electron) so it can be unit-tested.
//
// - Microphone: allowed for Muse's own site (and its subdomains), when enabled in Settings.
// - Camera: granted only on Google's sign-in pages, whose verification step asks for it
//   ("use the camera on this device to continue"). Never granted anywhere else.
// - Speaker selection (choosing an output device): allowed for Muse's site.
// - Fullscreen and clipboard writes: allowed anywhere.
// - Everything else (camera, location, notifications, MIDI, USB, ...): denied.

// "muse.example.com" -> "example.com". Good enough to match Muse's own subdomains;
// it deliberately doesn't try to understand every public suffix.
function siteOf(hostname) {
  const parts = String(hostname).toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2 || /^\d+$/.test(parts[parts.length - 1])) return parts.join('.');
  return parts.slice(-2).join('.');
}

function isMuseSite(requestingUrl, museUrl) {
  try {
    const req = new URL(requestingUrl);
    const muse = new URL(museUrl);
    if (!/^https?:$/.test(req.protocol)) return false;
    if (req.hostname === muse.hostname) return true;
    return siteOf(req.hostname) === siteOf(muse.hostname) && req.hostname.endsWith(`.${siteOf(muse.hostname)}`);
  } catch {
    return false;
  }
}

// Same host rule as identity.cjs isGoogleAuthHost (kept local: this file imports nothing).
const GOOGLE_AUTH_HOST = /^(accounts\.google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|accounts\.youtube\.com)$/i;
function isGoogleAuth(requestingUrl) {
  try {
    return GOOGLE_AUTH_HOST.test(new URL(requestingUrl).hostname);
  } catch {
    return false;
  }
}

// mediaTypes: array from a request (['audio'], ['audio','video'], ...) or a single type from a check.
function decide({ permission, requestingUrl, museUrl, mediaTypes = [], micEnabled = true }) {
  switch (permission) {
    case 'clipboard-sanitized-write':
    case 'fullscreen':
      return true;
    case 'media': {
      const types = [].concat(mediaTypes).filter(Boolean);
      if (types.includes('video')) return isGoogleAuth(requestingUrl); // camera: Google sign-in verification only
      return micEnabled && isMuseSite(requestingUrl, museUrl);
    }
    case 'speaker-selection':
      return isMuseSite(requestingUrl, museUrl);
    default:
      return false;
  }
}

// Which window.open() targets may open inside the app (same profile, same protections).
// about:blank matters: many sign-in flows open a blank popup first and then point it somewhere.
function popupAllowed(url) {
  return /^https?:/i.test(url) || /^about:blank(#.*)?$/i.test(url) || url === '';
}

module.exports = { decide, isMuseSite, isGoogleAuth, popupAllowed, siteOf };
