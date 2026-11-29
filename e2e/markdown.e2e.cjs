// Reply capture keeps structure: runs the real in-page probe in a browser against rich reply HTML.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { probeScript } = require('../electron/monitor.cjs');

const REPLY_HTML = `
  <h2>Plan <span class="icon"></span></h2>
  <p>Here is the <strong>plan</strong> with <em>care</em>, see <a href="https://example.com/doc">the doc</a>.</p>
  <ol>
    <li>Research rivals</li>
    <li><p>Draft copy</p>
      <ul><li>headline</li><li>body with <code>code()</code></li></ul>
    </li>
    <li>Pick images</li>
  </ol>
  <ol start="7"><li>Seventh</li><li>Eighth</li></ol>
  <blockquote><p>Quoted line one</p><p>Quoted line two</p></blockquote>
  <div class="code-block"><div class="hdr">python<button>Copy code</button></div><pre><code class="language-python">def hi():
    return "hi"
</code></pre></div>
  <table><thead><tr><th>Item</th><th>Cost</th></tr></thead><tbody><tr><td>Plan | A</td><td>$12</td></tr></tbody></table>
  <p style="display:none">hidden text</p>
  <span aria-hidden="true">decorative</span>
  <div role="toolbar"><button>Copy</button><span></span></div>
  <time>just now</time>`;

const EXPECTED = [
  '## Plan',
  '',
  'Here is the **plan** with *care*, see [the doc](https://example.com/doc).',
  '',
  '1. Research rivals',
  '2. Draft copy',
  '   - headline',
  '   - body with `code()`',
  '3. Pick images',
  '',
  '7. Seventh',
  '8. Eighth',
  '',
  '> Quoted line one',
  '>',
  '> Quoted line two',
  '',
  'python',
  '',
  '```python',
  'def hi():',
  '    return "hi"',
  '```',
  '',
  '| Item | Cost |',
  '| --- | --- |',
  '| Plan \\| A | $12 |',
].join('\n');

test('replies are captured as Markdown, with reply markers and through the fallback', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    // 1. A page that marks its replies
    await page.setContent(
      `<body><div data-message-author-role="user">Make a plan</div><div data-message-author-role="assistant">${REPLY_HTML}</div><textarea></textarea></body>`,
    );
    let r = await page.evaluate(probeScript({ prompt: 'Make a plan' }));
    assert.equal(r.method, 'auto');
    assert.equal(r.reply, EXPECTED);

    // 2. A page with no reply markers: the fallback reads between your prompt and the chat box,
    //    and ignores the interface after the chat box. Your prompt was a list the site rendered as one.
    await page.setContent(
      `<body><nav>Chats</nav><div class="msg"><ol><li>Make</li><li>a plan</li></ol></div><div class="msg">${REPLY_HTML}</div>` +
        `<form><textarea></textarea><button>Send</button></form><p>Claude can make mistakes.</p></body>`,
    );
    r = await page.evaluate(probeScript({ prompt: '1. Make\n2. a plan' }));
    assert.equal(r.method, 'after-prompt');
    assert.equal(r.reply, EXPECTED);

    // 3. Pages that keep line breaks with CSS (white-space: pre-wrap) keep them in the capture
    await page.setContent(
      `<body><div data-message-author-role="assistant" style="white-space:pre-wrap">Looks good.\nAPPROVED\n@Boo: check the numbers\nBRIEF+: Launch is March 3</div></body>`,
    );
    r = await page.evaluate(probeScript({}));
    assert.equal(r.reply, 'Looks good.\nAPPROVED\n@Boo: check the numbers\nBRIEF+: Launch is March 3');
  } finally {
    await browser.close();
  }
});

test('a relay keeps the numbered list when one agent hands its reply to the next', async () => {
  const { createFakeMuse } = require('./fake-muse.cjs');
  const { launchApp, slotIds, state, waitFor } = require('./helpers.cjs');
  const muse = await createFakeMuse(4751);
  const { app, win } = await launchApp();
  try {
    const id = await slotIds(win);
    await win.evaluate((u) => window.muse.settings.update({ museUrl: u }), muse.url);
    await win.evaluate(([m, u]) => window.muse.slots.update(m, { museUrl: `${u}richlist` }), [id.Milk, muse.url]);
    await win.evaluate((ids) => window.muse.settings.update({ panes: { count: 2, slotIds: ids } }), [id.Milk, id.Boo]);
    await win.click('button:text-is("Panes")');
    await waitFor(async () => (await state(win)).slots.filter((s) => s.signedIn).length === 2, { message: 'signed in' });
    const runId = await win.evaluate(
      ([m, b]) =>
        window.muse.runs.start({
          flow: {
            name: 'Relay',
            steps: [
              { type: 'ask', agents: [m], prompt: 'Plan it' },
              { type: 'ask', agents: [b], prompt: 'Review:\n{{previous}}' },
            ],
          },
        }),
      [id.Milk, id.Boo],
    );
    const run = await waitFor(
      async () => {
        const r = await win.evaluate((i) => window.muse.runs.get(i), runId);
        return r.status === 'done' && r;
      },
      { timeout: 60000, message: 'relay done' },
    );
    const toBoo = run.events.find((e) => e.kind === 'sent' && e.slotId === id.Boo).text;
    assert.equal(toBoo, 'Review:\nAnswer #1 to "Plan it"\n\n1. First **step**\n2. Second step');
  } finally {
    await app.close();
    muse.close();
  }
});
