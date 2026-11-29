// Minimal CSV writer (RFC 4180 quoting). A leading BOM makes Excel read UTF-8 correctly.
const cell = (v) => {
  const s = v == null ? '' : String(v);
  // Cells starting with = + - @ would run as formulas in Excel; prefix them so they stay text.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

function toCsv(header, rows) {
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

module.exports = { toCsv };
