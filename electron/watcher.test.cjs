const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseInboxDir, parsePickup, scanNewFiles, buildFileMessage, buildCatchupMessage, createFileWatcher } = require('./watcher.cjs');

test('parseInboxDir classifies inbox, common and archive folders', () => {
  assert.deepEqual(parseInboxDir('to-boo'), { kind: 'inbox', agent: 'boo' });
  assert.deepEqual(parseInboxDir('to-Aeva'), { kind: 'inbox', agent: 'aeva' });
  assert.deepEqual(parseInboxDir('common'), { kind: 'common' });
  assert.deepEqual(parseInboxDir('archive'), { kind: 'archive' });
  assert.equal(parseInboxDir('random'), null);
});

test('parsePickup reads the sender and recipient from the filename convention', () => {
  assert.deepEqual(parsePickup('2026-12-01_brief_from-Milk_to-Boo_v2.md'), { sender: 'milk', agent: 'boo' });
  assert.deepEqual(parsePickup('from-aeva_to-cereal.pdf'), { sender: 'aeva', agent: 'cereal' });
  assert.equal(parsePickup('just-a-file.md'), null); // no confirmation for off-convention names
  assert.equal(parsePickup('from-milk-only.md'), null);
});

test('scanNewFiles reports new inbox, common and archive files, once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-'));
  fs.mkdirSync(path.join(dir, 'to-boo'));
  fs.mkdirSync(path.join(dir, 'common'));
  fs.mkdirSync(path.join(dir, 'archive'));
  fs.writeFileSync(path.join(dir, 'to-boo', 'a.txt'), 'x');
  const known = new Set();
  const first = scanNewFiles(dir, known);
  assert.equal(first.length, 1);
  assert.equal(first[0].fileName, 'a.txt');
  assert.equal(first[0].agent, 'boo');
  assert.equal(scanNewFiles(dir, known).length, 0); // already known
  // a file picked up into archive\ is reported with kind 'archive'
  fs.writeFileSync(path.join(dir, 'archive', 'brief_from-milk_to-boo.md'), 'y');
  const arch = scanNewFiles(dir, known);
  assert.equal(arch.length, 1);
  assert.equal(arch[0].kind, 'archive');
  assert.equal(arch[0].fileName, 'brief_from-milk_to-boo.md');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createFileWatcher reports pre-existing inbox files as startup catch-up, excluding common', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-start-'));
  fs.mkdirSync(path.join(dir, 'to-boo'));
  fs.mkdirSync(path.join(dir, 'common'));
  fs.writeFileSync(path.join(dir, 'to-boo', 'brief.md'), 'x');
  fs.writeFileSync(path.join(dir, 'common', 'shared.md'), 'y'); // common is not a catch-up
  const w = createFileWatcher({ dir, onEvent() {} });
  assert.equal(w.startup.length, 1);
  assert.equal(w.startup[0].agent, 'boo');
  assert.equal(w.startup[0].fileName, 'brief.md');
  w.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildCatchupMessage summarizes the unread inbox', () => {
  const m = buildCatchupMessage({ agentName: 'Boo', files: ['a.md', 'b.md'] });
  assert.match(m, /2 files/);
  assert.match(m, /a\.md, b\.md/);
  assert.match(m, /archive/);
  const one = buildCatchupMessage({ agentName: 'Boo', files: ['solo.md'] });
  assert.match(one, /1 file arrived/);
  assert.match(one, /Pick it up/);
  // honors the configured shared folder, like buildFileMessage
  const custom = buildCatchupMessage({ agentName: 'Boo', files: ['x.md'], folder: 'D:\\team\\shared\\' });
  assert.match(custom, /D:\\team\\shared\\to-boo\\/);
  assert.doesNotMatch(custom, /E:\\agent-shared/);
});

test('buildFileMessage names the file and the pickup rule', () => {
  const inbox = buildFileMessage({ fileName: 'x.txt', kind: 'inbox', agentName: 'Boo' });
  assert.match(inbox, /x\.txt/);
  assert.match(inbox, /archive/);
  const common = buildFileMessage({ fileName: 'y.txt', kind: 'common' });
  assert.match(common, /y\.txt/);
  assert.match(common, /common/);
});

test('buildFileMessage uses the configured shared folder, not a hardcoded path', () => {
  const m = buildFileMessage({ fileName: 'z.txt', kind: 'inbox', agentName: 'Boo', folder: 'D:\\team\\shared\\' });
  assert.match(m, /D:\\team\\shared\\to-boo\\/);
  assert.doesNotMatch(m, /E:\\agent-shared/); // no written-in default when a folder is given
});
