const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Every main-process file must at least parse (the preload can't be loaded outside Electron).
test('all electron/*.cjs files are valid JavaScript', () => {
  for (const f of fs.readdirSync(__dirname).filter((n) => n.endsWith('.cjs'))) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    assert.doesNotThrow(() => new vm.Script(src, { filename: f }), f);
  }
});
