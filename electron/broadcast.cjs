// Broadcast: type the same prompt into several accounts' Muse chats and submit it.
// It drives each page the way you would: focus the chat box, type, press Enter
// (or click the send button if you've configured one). Nothing here touches Muse's API.

const DEFAULT_COMPOSER = 'textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

// Runs inside the Muse page. Finds the visible composer lowest on screen (chat boxes sit at the bottom).
// mode: 'find' | 'focus' (focus + select existing text so typing replaces it) | 'read' (current text, or null)
function composerScript(selector, mode) {
  return `(() => {
    const sel = ${JSON.stringify(selector || DEFAULT_COMPOSER)};
    let nodes;
    try { nodes = [...document.querySelectorAll(sel)]; } catch { return { error: 'bad-selector' }; }
    const ok = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.disabled && !el.readOnly;
    };
    const el = nodes.filter(ok).sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0];
    if (!el) return { found: false };
    const text = 'value' in el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? el.value : el.innerText;
    if (${JSON.stringify(mode)} === 'focus-end') {
      // Keep what's there (e.g. attachment chips inside a rich editor); just put the cursor at the end
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') { const n = el.value.length; el.setSelectionRange(n, n); }
      else { const range = document.createRange(); range.selectNodeContents(el); range.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
    }
    if (${JSON.stringify(mode)} === 'focus') {
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.select();
      else {
        const range = document.createRange();
        range.selectNodeContents(el);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(range);
      }
    }
    return { found: true, text };
  })()`;
}

function clickScript(selector) {
  return `(() => {
    let nodes;
    try { nodes = [...document.querySelectorAll(${JSON.stringify(selector)})]; } catch { return 'bad-selector'; }
    const el = nodes.find((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !n.disabled; });
    if (!el) return 'not-found';
    el.click();
    return 'clicked';
  })()`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForComposer(wc, selector, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (wc.isDestroyed()) return { found: false };
    if (!wc.isLoading()) {
      const r = await wc.executeJavaScript(composerScript(selector, 'find')).catch(() => null);
      if (r?.error) return r;
      if (r?.found) return r;
    }
    if (Date.now() > deadline) return { found: false };
    await sleep(300);
  }
}

// Sends to one webContents. Returns { status: 'sent' | 'unconfirmed' | 'failed', error? }
async function sendTo(wc, prompt, { composerSelector, sendSelector, timeoutMs = 15000, keepContent = false } = {}) {
  const found = await waitForComposer(wc, composerSelector, timeoutMs);
  if (found.error === 'bad-selector') return { status: 'failed', error: 'Chat box selector in Settings is invalid' };
  if (!found.found) return { status: 'failed', error: 'Chat box not found (signed out, or page still loading?)' };

  const norm = (t) =>
    String(t ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  const hasText = !!prompt.trim();
  wc.focus();
  await wc.executeJavaScript(composerScript(composerSelector, keepContent ? 'focus-end' : 'focus'));
  if (hasText) {
    // insertText produces real input events, so React/ProseMirror-style editors see it.
    await wc.insertText(prompt);
    await sleep(150);
    // Make sure the text really landed before submitting; otherwise an empty box would look "sent".
    const typed = await wc.executeJavaScript(composerScript(composerSelector, 'read')).catch(() => null);
    if (!typed?.found || !norm(typed.text).includes(norm(prompt).slice(0, 200))) {
      return { status: 'failed', error: "Couldn't type into the chat box" };
    }
  }

  if (sendSelector) {
    const r = await wc.executeJavaScript(clickScript(sendSelector)).catch(() => 'error');
    if (r !== 'clicked') return { status: 'failed', error: `Send button ${r === 'bad-selector' ? 'selector is invalid' : 'not found'}` };
  } else {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  }

  if (!hasText) {
    await sleep(1200);
    return { status: 'unconfirmed', error: 'Files sent without a message; check the pane to be sure they went' };
  }
  // A chat box that empties itself means the message went out.
  for (let i = 0; i < 10; i++) {
    await sleep(200);
    const after = await wc.executeJavaScript(composerScript(composerSelector, 'read')).catch(() => null);
    if (!after?.found || !after.text.trim()) return { status: 'sent' };
  }
  return { status: 'unconfirmed', error: 'Typed, but the chat box did not clear — check the pane' };
}

module.exports = { sendTo, composerScript, DEFAULT_COMPOSER };
