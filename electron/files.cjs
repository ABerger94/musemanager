'use strict';
// Pure helpers for the shared files API (B2), kept out of main.cjs so the naming/sniffing rules are
// unit-testable without Electron.
const path = require('node:path');

// A safe on-disk name for an uploaded shelf file: drop any directory part (including backslash
// paths and `..`), strip control and path-significant characters, and clamp the length. The
// original name is kept only as metadata — this never decides the directory.
function sanitizeFilename(name) {
  const base = path.basename(String(name ?? '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001f/\\:*?"<>|]+/g, '_')
    .replace(/^\.+/, '') // no leading dots → never "." or ".."
    .slice(0, 120);
  return cleaned || 'file';
}

// The unique, id-prefixed disk name. The id comes from the server (the DB row), never the caller,
// so two uploads of "report.pdf" never collide and the caller can't steer the path.
const diskName = (id, name) => `${id}-${sanitizeFilename(name)}`;

// Whether to best-effort Tier-3 scan a file's contents as text: text-like extensions, or anything
// that decodes as UTF-8 text (no NUL, no replacement char in the sample). Binaries are not scanned
// — the attestation and the filename scan cover them.
function looksTextual(name, bytes) {
  if (/\.(txt|md|markdown|csv|tsv|json|log|ya?ml|xml|html?|ini|toml|rtf)$/i.test(String(name ?? ''))) return true;
  if (!bytes || !bytes.length) return false;
  const sample = bytes.subarray(0, 8192);
  if (sample.includes(0)) return false;
  return !sample.toString('utf8').includes('�');
}

module.exports = { sanitizeFilename, diskName, looksTextual };
