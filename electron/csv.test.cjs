const { test } = require('node:test');
const assert = require('node:assert/strict');
const { toCsv } = require('./csv.cjs');

test('quotes, newlines and formula-looking cells', () => {
  const out = toCsv(
    ['a', 'b'],
    [
      ['he said "hi"', 'line1\nline2'],
      ['=SUM(A1)', 3],
    ],
  );
  assert.equal(out, '﻿a,b\r\n"he said ""hi""","line1\nline2"\r\n\'=SUM(A1),3\r\n');
});
