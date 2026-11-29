const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probeScript } = require('./monitor.cjs');

test('probe script is valid JavaScript for any prompt and selectors', () => {
  for (const opts of [{}, { prompt: 'multi\nline "quoted" `tick` ${x} \\ back' }, { replySelector: '.a[b="c"]', busySelector: "button[aria-label='Stop']" }]) {
    assert.doesNotThrow(() => new Function(probeScript(opts)), JSON.stringify(opts));
  }
  const src = probeScript({ prompt: 'x' });
  assert.match(src, /replace\(\/\\s\+\/g/, 'regex escapes survive the template literal');
});
