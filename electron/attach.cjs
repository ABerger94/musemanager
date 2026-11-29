// Attaching files to a Muse page, the way you would by hand. Tried in order:
//   1. Hand the files to the page's own file-upload input (most chat apps keep a hidden one).
//   2. Click its attach / paperclip button and answer the file picker it opens.
//   3. Drop the files onto the chat box (small files only, since their bytes travel into the page).
// Uses the Chrome DevTools protocol on that one page to set the files, exactly like a file dialog would.
const fs = require('node:fs');
const path = require('node:path');

const ATTACH_BUTTON = /attach|upload|add (a )?(file|photo|image|document)|paperclip|insert (file|image)/i;
const MAX_DROP_BYTES = 25 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: mark the best <input type=file> (or the attach button) so the protocol can find it.
function markScript(kind, selector) {
  return `(() => {
    document.querySelectorAll('[data-mm-target]').forEach((e) => e.removeAttribute('data-mm-target'));
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const sel = ${JSON.stringify(selector || '')};
    const pick = (list) => { const el = list[0]; if (!el) return null; el.setAttribute('data-mm-target', '1'); return el; };
    if (${JSON.stringify(kind)} === 'input') {
      let inputs;
      try { inputs = [...document.querySelectorAll(sel || 'input[type="file"]')].filter((i) => i.type === 'file' && !i.disabled); } catch { return { error: 'bad-selector' }; }
      // Prefer inputs that take several files, then ones that accept anything.
      inputs.sort((a, b) => (b.multiple - a.multiple) || ((!b.accept) - (!a.accept)));
      const el = pick(inputs);
      return el ? { found: true, multiple: el.multiple, accept: el.accept || '' } : { found: false };
    }
    const re = ${ATTACH_BUTTON};
    const buttons = [...document.querySelectorAll('button,[role="button"],label')].filter((b) => vis(b) && !b.disabled &&
      re.test([b.getAttribute('aria-label'), b.title, b.getAttribute('data-testid'), b.innerText].filter(Boolean).join(' ')));
    return pick(buttons) ? { found: true } : { found: false };
  })()`;
}

// Runs in the page: are the files showing (name chips or image previews), and is anything still uploading?
function checkScript(names) {
  return `(() => {
    const text = document.body.innerText;
    const shown = ${JSON.stringify(names)}.filter((n) => text.includes(n) || [...document.querySelectorAll('[title],[aria-label],img[alt]')].some((e) => (e.title || e.getAttribute('aria-label') || e.alt || '').includes(n)));
    const previews = document.querySelectorAll('img[src^="blob:"],img[src^="data:"]').length;
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const uploading = [...document.querySelectorAll('[role="progressbar"],progress,[aria-busy="true"]')].some(vis) || /\\buploading\\b/i.test(text);
    return { shown, previews, uploading };
  })()`;
}

// Runs in the page: drop real File objects (rebuilt from bytes) onto the chat box.
function dropScript(files, composerSelector) {
  return `(async () => {
    const sel = ${JSON.stringify(composerSelector || 'textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')};
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const target = [...document.querySelectorAll(sel)].filter(vis).sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom)[0] || document.body;
    const dt = new DataTransfer();
    for (const f of ${JSON.stringify(files)}) {
      const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
    }
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
    return true;
  })()`;
}

async function withDebugger(wc, fn) {
  const dbg = wc.debugger;
  const mine = !dbg.isAttached();
  if (mine) dbg.attach('1.3');
  try {
    return await fn(dbg);
  } finally {
    if (mine && dbg.isAttached()) dbg.detach();
  }
}

async function nodeIdOfMarked(dbg) {
  const { root } = await dbg.sendCommand('DOM.getDocument', { depth: 0 });
  const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-mm-target]' });
  return nodeId;
}

// 1. The page's own file input
async function viaInput(wc, paths, { fileInputSelector }) {
  const m = await wc.executeJavaScript(markScript('input', fileInputSelector));
  if (m.error) throw new Error('File input selector in Settings is invalid');
  if (!m.found) return false;
  await withDebugger(wc, async (dbg) => {
    const nodeId = await nodeIdOfMarked(dbg);
    if (!nodeId) throw new Error('lost');
    if (m.multiple || paths.length === 1) {
      await dbg.sendCommand('DOM.setFileInputFiles', { nodeId, files: paths });
    } else {
      // Single-file input: one file at a time, letting the page take each before the next
      for (const p of paths) {
        await wc.executeJavaScript(markScript('input', fileInputSelector));
        await dbg.sendCommand('DOM.setFileInputFiles', { nodeId: await nodeIdOfMarked(dbg), files: [p] });
        await sleep(600);
      }
    }
  });
  return true;
}

// 2. Click the attach button and answer the file picker it opens
async function viaChooser(wc, paths) {
  const m = await wc.executeJavaScript(markScript('button'));
  if (!m.found) return false;
  return withDebugger(wc, async (dbg) => {
    await dbg.sendCommand('Page.enable');
    await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
    try {
      const opened = new Promise((resolve) => {
        const onMsg = (_e, method, params) => {
          if (method === 'Page.fileChooserOpened') {
            dbg.removeListener('message', onMsg);
            resolve(params);
          }
        };
        dbg.on('message', onMsg);
        setTimeout(() => {
          dbg.removeListener('message', onMsg);
          resolve(null);
        }, 3000);
      });
      // A real click, so the page treats it as a user gesture
      await wc.executeJavaScript(`document.querySelector('[data-mm-target]').click()`, true);
      const chooser = await opened;
      if (!chooser?.backendNodeId) return false;
      const files = chooser.mode === 'selectMultiple' ? paths : paths.slice(0, 1);
      await dbg.sendCommand('DOM.setFileInputFiles', { backendNodeId: chooser.backendNodeId, files });
      return files.length === paths.length ? true : 'partial';
    } finally {
      await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    }
  });
}

// 3. Drop onto the chat box
async function viaDrop(wc, files, { composerSelector }) {
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_DROP_BYTES) return false;
  const payload = files.map((f) => ({ name: f.name, type: f.type, b64: fs.readFileSync(f.path).toString('base64') }));
  await wc.executeJavaScript(dropScript(payload, composerSelector));
  return true;
}

// Attach files to one page. Returns { ok, method, confirmed, error }.
async function attachFiles(wc, files, settings = {}) {
  if (!files.length) return { ok: true, method: null, confirmed: true };
  const paths = files.map((f) => f.path);
  const names = files.map((f) => f.name);
  const before = await wc.executeJavaScript(checkScript(names)).catch(() => ({ shown: [], previews: 0 }));

  let method = null;
  let partial = false;
  try {
    if (await viaInput(wc, paths, settings)) method = 'input';
    else {
      const r = await viaChooser(wc, paths);
      if (r) {
        method = 'picker';
        partial = r === 'partial';
      } else if (await viaDrop(wc, files, settings)) method = 'drop';
    }
  } catch (e) {
    return { ok: false, error: `Couldn't attach files: ${e.message}` };
  }
  if (!method) return { ok: false, error: "Couldn't find where to attach files on this page (set the file input selector in Settings)" };

  // Give the page time to show and upload them (up to a minute for big files).
  let after = before;
  const deadline = Date.now() + 60_000;
  await sleep(700);
  for (;;) {
    after = await wc.executeJavaScript(checkScript(names)).catch(() => after);
    if (!after.uploading || Date.now() > deadline) break;
    await sleep(500);
  }
  await sleep(300);
  const confirmed = after.shown.length > before.shown.length || after.previews > before.previews;
  return { ok: true, method, confirmed, partial };
}

// What the app knows about a file it's allowed to send.
function describe(p) {
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error(`${path.basename(p)} isn't a file`);
  return { path: p, name: path.basename(p), size: st.size, type: guessType(p) };
}

const TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  zip: 'application/zip',
};
const guessType = (p) => TYPES[path.extname(p).slice(1).toLowerCase()] ?? 'application/octet-stream';

module.exports = { attachFiles, describe, markScript, checkScript, dropScript, MAX_DROP_BYTES };
