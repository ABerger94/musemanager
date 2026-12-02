const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeFilename, diskName, looksTextual } = require('./files.cjs');

test('sanitizeFilename strips directories, traversal and dangerous characters', () => {
  assert.equal(sanitizeFilename('report.pdf'), 'report.pdf');
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd'); // path components dropped
  assert.equal(sanitizeFilename('..\\..\\windows\\system32\\x.dll'), 'x.dll'); // backslash paths too
  assert.equal(sanitizeFilename('a/b/c.txt'), 'c.txt');
  assert.equal(sanitizeFilename('..'), 'file'); // never "." or ".."
  assert.match(sanitizeFilename('wei:rd*na<me>.txt'), /^wei_rd_na_me_\.txt$/);
  assert.equal(sanitizeFilename(''), 'file');
  assert.equal(sanitizeFilename('x'.repeat(300)).length, 120);
});

test('diskName prefixes the server id so uploads never collide or steer the path', () => {
  assert.equal(diskName(7, 'report.pdf'), '7-report.pdf');
  assert.equal(diskName(42, '../../evil.sh'), '42-evil.sh');
});

test('looksTextual: text extensions and utf-8 content yes, binary no', () => {
  assert.equal(looksTextual('notes.md', Buffer.from('# hi')), true);
  assert.equal(looksTextual('data.json', Buffer.from('{}')), true);
  assert.equal(looksTextual('plain', Buffer.from('just some text')), true); // sniffed as text
  assert.equal(looksTextual('blob.bin', Buffer.from([0x00, 0x01, 0x02, 0xff])), false); // NUL → binary
  assert.equal(looksTextual('image.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00])), false);
  assert.equal(looksTextual('empty', Buffer.alloc(0)), false);
});
