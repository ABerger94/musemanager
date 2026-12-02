const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb, normalizeUrl } = require('./db.cjs');

const fresh = () => {
  let t = 1_000;
  return openDb(':memory:', { now: () => (t += 1000) });
};

test('seeds the four default accounts once', () => {
  const db = fresh();
  assert.deepEqual(
    db.listSlots().map((s) => s.name),
    ['Milk', 'Boo', 'Aeva', 'Cereal'],
  );
  db.deleteSlot(db.listSlots()[0].id);
  assert.equal(db.listSlots().length, 3);
});

test('create/update only touches editable fields', () => {
  const db = fresh();
  const s = db.createSlot({ name: '  Spare ', isBackup: true, login: 'spare@x.com' });
  assert.equal(s.name, 'Spare');
  assert.equal(s.isBackup, true);
  const u = db.updateSlot(s.id, { notes: 'idle', signedIn: true, lastActiveAt: 5, color: 'not-a-color' });
  assert.equal(u.notes, 'idle');
  assert.equal(u.signedIn, false);
  assert.equal(u.lastActiveAt, null);
  assert.equal(u.color, 'violet');
  assert.throws(() => db.updateSlot(s.id, { name: '  ' }), /Name is required/);
});

test('rejects non-http Muse URLs and normalizes bare hosts', () => {
  assert.equal(normalizeUrl('muse.example.com'), 'https://muse.example.com/');
  assert.throws(() => normalizeUrl('javascript:alert(1)'), /URL/);
  assert.throws(() => normalizeUrl('file:///etc/passwd'), /http/);
  const db = fresh();
  assert.equal(db.updateSettings({ museUrl: 'muse.example.com/app' }).museUrl, 'https://muse.example.com/app');
});

test('sign-in changes are logged once per transition', () => {
  const db = fresh();
  const [milk] = db.listSlots();
  assert.equal(db.setSignedIn(milk.id, true), true);
  assert.equal(db.setSignedIn(milk.id, true), false);
  assert.equal(db.setSignedIn(milk.id, false), true);
  const kinds = db.listActivity({ slotId: milk.id }).map((a) => a.kind);
  assert.deepEqual(kinds, ['signed_out', 'signed_in', 'slot_created']);
});

test('reorder and cascade delete of activity', () => {
  const db = fresh();
  const ids = db.listSlots().map((s) => s.id);
  const reversed = db.reorderSlots([...ids].reverse()).map((s) => s.id);
  assert.deepEqual(reversed, [...ids].reverse());
  db.deleteSlot(ids[0]);
  assert.equal(db.listActivity({ slotId: ids[0] }).length, 0);
});

test('pane layout and broadcast settings are validated', () => {
  const db = fresh();
  const [a, b] = db.listSlots().map((s) => s.id);
  const s = db.updateSettings({ panes: { count: 7, slotIds: [a, 'bogus', b] }, composerSelector: '  textarea#msg ' });
  assert.equal(s.panes.count, 2);
  assert.deepEqual(s.panes.slotIds, [a, null, b, null, null, null, null, null, null]);
  assert.equal(db.updateSettings({ panes: { count: 9, slotIds: [] } }).panes.count, 9);
  assert.equal(db.updateSettings({ panes: { count: 5, slotIds: [] } }).panes.count, 2);
  assert.equal(db.updateSettings({ sleepAfterMin: -3 }).sleepAfterMin, 20);
  assert.equal(db.updateSettings({ sleepAfterMin: 0 }).sleepAfterMin, 0);
  // memoryMode: valid values stick; an invalid value falls back to 'off' (never 'always')
  assert.equal(db.updateSettings({ memoryMode: 'new-chat' }).memoryMode, 'new-chat');
  assert.equal(db.updateSettings({ memoryMode: 'bogus' }).memoryMode, 'off');
  assert.equal(s.composerSelector, 'textarea#msg');
  db.logActivity(a, 'prompt_sent', 'hi');
  assert.equal(db.countActivity('prompt_sent', 0), 1);
});

test('teams: create, membership both ways, delete cascades', () => {
  const db = fresh();
  const [milk, boo, aeva] = db.listSlots().map((s) => s.id);
  const builders = db.createTeam({ name: 'Builders' });
  const writers = db.createTeam({ name: 'Writers', color: 'rose' });
  db.updateTeam(builders.id, { slotIds: [milk, boo, 'bogus'] });
  db.setSlotTeams(aeva, [writers.id, builders.id]);
  const byName = Object.fromEntries(db.listTeams().map((t) => [t.name, t]));
  assert.deepEqual(new Set(byName.Builders.slotIds), new Set([milk, boo, aeva]));
  assert.deepEqual(byName.Writers.slotIds, [aeva]);
  db.deleteSlot(aeva);
  assert.equal(db.listTeams().find((t) => t.name === 'Writers').slotIds.length, 0);
  db.deleteTeam(builders.id);
  assert.deepEqual(
    db.listTeams().map((t) => t.name),
    ['Writers'],
  );
});

test('proxy parsing and network settings', () => {
  const { parseProxy } = require('./db.cjs');
  assert.deepEqual(parseProxy('10.64.0.1:1080'), { url: 'socks5://10.64.0.1:1080', password: '' });
  assert.deepEqual(parseProxy('http://me:p%40ss@proxy.example.com:8080'), { url: 'http://me@proxy.example.com:8080', password: 'p@ss' });
  assert.throws(() => parseProxy('socks5://host'), /port/);
  assert.throws(() => parseProxy('ftp://host:21'), /socks5/);
  const db = fresh();
  const [milk] = db.listSlots();
  assert.throws(() => db.setSlotNetwork(milk.id, { enabled: true, proxyUrl: '' }), /proxy address/);
  let s = db.setSlotNetwork(milk.id, { enabled: true, proxyUrl: 'http://me@h:1', secret: 'enc' });
  assert.equal(s.vpnEnabled, true);
  assert.equal(s.vpnHasPassword, true);
  s = db.setSlotNetwork(milk.id, { enabled: false, proxyUrl: 'http://me@h:1', secret: null }); // keep secret
  assert.equal(db.getSlotSecret(milk.id), 'enc');
  assert.deepEqual(
    db
      .listActivity({ slotId: milk.id })
      .map((a) => a.kind)
      .slice(0, 2),
    ['vpn_off', 'vpn_on'],
  );
  assert.equal(db.activityCounts(0)[milk.id].vpn_on, 1);
});

test('old activity is pruned', () => {
  const db = fresh(); // clock starts at ~1s and ticks 1s per call
  const before = db.listActivity({ limit: 500 }).length;
  assert.ok(before > 0);
  assert.equal(db.pruneActivity(Number.MAX_SAFE_INTEGER), before);
  assert.equal(db.listActivity().length, 0);
});

test('broadcast history with replies, search, and templates', () => {
  const db = fresh();
  const [milk, boo] = db.listSlots().map((s) => s.id);
  const b = db.createBroadcast('Write a {{name}} haiku');
  db.setTarget(b, milk, { sentPrompt: 'Write a Milk haiku', status: 'sent' });
  db.setTarget(b, boo, { sentPrompt: 'Write a Boo haiku', status: 'failed', error: 'signed out' });
  db.setTargetReply(b, milk, 'Cold milk in moonlight', 'replied');
  const got = db.getBroadcast(b);
  assert.equal(got.targets.length, 2);
  assert.equal(got.targets[0].reply, 'Cold milk in moonlight');
  assert.equal(got.targets[0].status, 'replied');
  assert.equal(got.targets[1].error, 'signed out');
  db.createBroadcast('Unrelated');
  assert.deepEqual(
    db.listBroadcasts({ search: 'moonlight' }).map((x) => x.id),
    [b],
  );
  assert.equal(db.listBroadcasts().length, 2);
  db.deleteSlot(boo);
  assert.equal(db.getBroadcast(b).targets.length, 1);

  const t = db.saveTemplate({ name: 'Haiku', body: 'Write a {{name}} haiku' });
  db.saveTemplate({ id: t.id, name: 'Haiku v2', body: 'x' });
  assert.deepEqual(
    db.listTemplates().map((x) => x.name),
    ['Haiku v2'],
  );
  assert.throws(() => db.saveTemplate({ name: 'Empty', body: ' ' }), /empty/);
});

test('activity search and time filter', () => {
  const db = fresh();
  const [milk, boo] = db.listSlots().map((s) => s.id);
  db.logActivity(milk, 'prompt_sent', 'launch thread');
  db.logActivity(boo, 'prompt_failed', 'Chat box not found');
  assert.deepEqual(
    db.listActivity({ search: 'launch' }).map((a) => a.slotName),
    ['Milk'],
  );
  assert.deepEqual(
    db.listActivity({ search: 'Boo' }).map((a) => a.kind),
    ['prompt_failed', 'slot_created'],
  );
  assert.equal(db.listActivity({ search: 'prompt_failed' }).length, 1);
  const cutoff = db.listActivity({ limit: 1 })[0].at;
  assert.equal(db.listActivity({ since: cutoff }).length, 1);
});

test('backup round-trip keeps ids, teams, templates and history; no secrets', () => {
  const a = fresh();
  const [milk, boo] = a.listSlots().map((s) => s.id);
  a.updateSlot(milk, { notes: 'intro writer', login: 'milk@x.com' });
  a.setSlotNetwork(milk, { enabled: true, proxyUrl: 'http://me@h:8080', secret: 'ENCRYPTED' });
  a.updateTeam(a.createTeam({ name: 'Writers' }).id, { slotIds: [milk, boo] });
  a.saveTemplate({ name: 'Hi', body: 'Hi {{name}}' });
  const b = a.createBroadcast('Plan?');
  a.setTarget(b, milk, { sentPrompt: 'Plan?', status: 'sent' });
  a.setTargetReply(b, milk, 'Here is the plan', 'replied');
  a.updateSettings({ museUrl: 'https://muse.example.com/' });

  const json = JSON.parse(JSON.stringify(a.exportData()));
  assert.ok(!JSON.stringify(json).includes('ENCRYPTED'), 'proxy password is not exported');

  const c = fresh(); // a different computer: its own four default slots get replaced
  const { removed } = c.importData(json);
  assert.equal(removed.length, 4);
  assert.deepEqual(
    c.listSlots().map((s) => s.id),
    a.listSlots().map((s) => s.id),
  );
  assert.equal(c.getSlot(milk).notes, 'intro writer');
  assert.equal(c.getSlot(milk).vpnProxy, 'http://me@h:8080');
  assert.equal(c.getSlot(milk).vpnHasPassword, false);
  assert.deepEqual(c.listTeams()[0].slotIds.sort(), [milk, boo].sort());
  assert.equal(c.listTemplates()[0].body, 'Hi {{name}}');
  assert.equal(c.listBroadcasts()[0].targets[0].reply, 'Here is the plan');
  assert.equal(c.getSettings().museUrl, 'https://muse.example.com/');

  assert.throws(() => c.importData({ format: 'nope' }), /isn't a Muse Manager backup/);
  // Restoring on the same machine keeps the saved proxy password
  a.importData(json);
  assert.equal(a.getSlotSecret(milk), 'ENCRYPTED');
});

test('broadcasts remember which files were sent', () => {
  const db = fresh();
  const b = db.createBroadcast('See attached', [{ name: 'brief.pdf', size: 1234, type: 'application/pdf', path: '/secret/place/brief.pdf' }]);
  const got = db.getBroadcast(b);
  assert.deepEqual(got.attachments, [{ name: 'brief.pdf', size: 1234, type: 'application/pdf' }]);
  assert.ok(!JSON.stringify(got).includes('/secret/place'), 'file paths are not stored');
});

test('flows, runs, triggers, proposals, shared files and roles', () => {
  const db = fresh();
  const [milk, boo] = db.listSlots().map((s) => s.id);
  assert.equal(db.updateSlot(milk, { role: 'You are the editor.' }).role, 'You are the editor.');

  const f = db.saveFlow({ name: 'Relay', steps: [{ type: 'ask', agents: [milk], prompt: '{{input}}' }], options: { maxMessages: 5 } });
  assert.equal(db.getFlow(f.id).options.maxMessages, 5);
  assert.throws(() => db.saveFlow({ name: 'Empty', steps: [] }), /at least one step/);

  const r = db.createRun({ flowId: f.id, name: 'Relay', input: 'go' });
  db.addRunEvent(r, 'sent', milk, 'go');
  db.addRunEvent(r, 'reply', milk, 'done');
  db.updateRun(r, { status: 'running', messages: 1 });
  assert.equal(db.getRun(r).endedAt, null);
  db.updateRun(r, { status: 'done' });
  assert.ok(db.getRun(r).endedAt);
  assert.deepEqual(
    db.getRun(r).events.map((e) => e.kind),
    ['sent', 'reply'],
  );
  const r2 = db.createRun({ name: 'Stuck' });
  db.closeStaleRuns();
  assert.equal(db.getRun(r2).status, 'interrupted');

  const t = db.saveTrigger({ kind: 'schedule', time: '09:00', days: [1, 2, 3, 4, 5], flowId: f.id });
  db.markTriggerRun(t.id, 123);
  assert.equal(db.listTriggers()[0].lastRun, 123);
  assert.throws(() => db.saveTrigger({ kind: 'nope' }), /Unknown/);

  db.addProposal(boo, 'Launch date is March 3');
  db.addProposal(boo, 'Launch date is March 3'); // duplicate ignored
  const [p] = db.listProposals();
  assert.equal(db.listProposals().length, 1);
  db.updateSettings({ brief: 'Product: Muse' });
  assert.equal(db.decideProposal(p.id, true), 'Product: Muse\n- Launch date is March 3');

  db.addSharedFile({ name: 'milk-reply.md', path: '/x/milk-reply.md', source: 'Milk' });
  assert.equal(db.listSharedFiles()[0].name, 'milk-reply.md');

  const json = JSON.parse(JSON.stringify(db.exportData()));
  const c = fresh();
  c.importData(json);
  assert.equal(c.getSlot(milk).role, 'You are the editor.');
  assert.equal(c.listFlows()[0].name, 'Relay');
  assert.equal(c.listTriggers()[0].time, '09:00');
  assert.match(c.getSettings().brief, /March 3/);
});

test('per-account page selectors: only known keys, blanks dropped, kept in backups', () => {
  const db = fresh();
  const [claude] = db.listSlots().map((s) => s.id);
  const s = db.updateSlot(claude, { selectors: { reply: ' .font-claude-response ', busy: '', evil: 'x' } });
  assert.deepEqual(s.selectors, { reply: '.font-claude-response' });
  const c = fresh();
  c.importData(JSON.parse(JSON.stringify(db.exportData())));
  assert.deepEqual(c.getSlot(claude).selectors, { reply: '.font-claude-response' });
});

test('phone push subscriptions: stored per device, dropped on revoke', () => {
  const db = fresh();
  db.addDevice({ id: 'd1', label: 'iPhone', tokenHash: 'h1' });
  db.setDevicePush('d1', { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }, { replies: true });
  assert.equal(db.pushDevices().length, 1);
  assert.deepEqual(db.devicePush('d1'), { on: true, prefs: { replies: true } });
  assert.equal(db.listDevices()[0].push, true);
  db.revokeDevice('d1');
  assert.equal(db.pushDevices().length, 0, 'a revoked phone gets no notifications');
  db.setDevicePush('d1', { endpoint: 'x' }, {});
  assert.equal(db.pushDevices().length, 0, 'and cannot subscribe again');
});

test('browser identity per account', () => {
  const db = fresh();
  const [g] = db.listSlots().map((s) => s.id);
  assert.equal(db.getSlot(g).identity, 'auto');
  assert.equal(db.updateSlot(g, { identity: 'firefox' }).identity, 'firefox');
  assert.equal(db.updateSlot(g, { identity: 'nonsense' }).identity, 'auto');
  const c = fresh();
  c.importData(
    JSON.parse(
      JSON.stringify(
        (() => {
          db.updateSlot(g, { identity: 'firefox' });
          return db.exportData();
        })(),
      ),
    ),
  );
  assert.equal(c.getSlot(g).identity, 'firefox');
});

test('shared memory: proposals, (target,text) dedup, surfaced duplicates, pin/archive, reject', () => {
  const db = fresh();
  const [milk] = db.listSlots();
  // pending dedup is per text, within the memory queue
  db.addMemoryProposal(milk.id, 'decision', 'Ship Firefox for Gemini');
  db.addMemoryProposal(milk.id, 'decision', 'Ship Firefox for Gemini');
  assert.equal(db.listMemoryProposals().length, 1);
  // a brief proposal with identical text is a separate queue — NOT suppressed (Aeva's caveat)
  db.addProposal(milk.id, 'Ship Firefox for Gemini');
  assert.equal(db.listProposals().length, 1);
  // accept inserts one active entry, carrying its kind
  const p = db.listMemoryProposals()[0];
  assert.equal(db.decideMemoryProposal(p.id, true).status, 'accepted');
  assert.equal(db.listMemory().length, 1);
  assert.equal(db.listMemory()[0].kind, 'decision');
  // a verbatim restatement is SURFACED, not silently dropped — nothing added until resolved
  db.addMemoryProposal(milk.id, 'decision', 'Ship Firefox for Gemini');
  const dupProp = db.listMemoryProposals()[0];
  const d = db.decideMemoryProposal(dupProp.id, true);
  assert.equal(d.status, 'duplicate');
  assert.equal(d.match.text, 'Ship Firefox for Gemini');
  assert.equal(db.listMemory().length, 1);
  // resolve → keep both
  assert.equal(db.resolveMemoryProposal(dupProp.id, 'keepBoth').status, 'accepted');
  assert.equal(db.listMemory().length, 2);
  // pin floats to top; archive hides from the active list but survives with includeArchived
  const top = db.listMemory()[0];
  db.setMemoryPinned(top.id, true);
  assert.equal(db.listMemory()[0].pinned, true);
  db.archiveMemory(db.listMemory()[1].id);
  assert.equal(db.listMemory().length, 1);
  assert.equal(db.listMemory({ includeArchived: true }).length, 2);
  // reject clears the proposal without adding
  db.addMemoryProposal(milk.id, 'open', 'which timezone?');
  const op = db.listMemoryProposals()[0];
  assert.equal(db.decideMemoryProposal(op.id, false).status, 'rejected');
  assert.equal(db.listMemoryProposals().length, 0);
  // kinds are validated; unknown kind falls back to 'fact'; a long entry is stored in full
  const id = db.addMemory(null, 'bogus', 'x'.repeat(400));
  const e = db.getMemory(id);
  assert.equal(e.kind, 'fact');
  assert.equal(e.text.length, 400);
  assert.equal(e.slotId, null);
  // the human/accept path keeps a slice backstop at the 2000-char cap
  assert.equal(db.getMemory(db.addMemory(null, 'fact', 'y'.repeat(2500))).text.length, 2000);
});

test('memory entries survive their author being deleted (no FK)', () => {
  const db = fresh();
  const [milk] = db.listSlots();
  const id = db.addMemory(milk.id, 'fact', 'authored by milk');
  db.deleteSlot(milk.id);
  const e = db.getMemory(id);
  assert.ok(e);
  assert.equal(e.text, 'authored by milk');
  assert.equal(e.slotId, milk.id); // dangling id; the UI/digest resolve it to "an agent"
});

test('Tier 3 content never enters shared memory', () => {
  const db = fresh();
  const [milk] = db.listSlots();
  // direct human add / edit are rejected
  assert.throws(() => db.addMemory(null, 'fact', 'password: hunter2plztho'), /sensitive/);
  const id = db.addMemory(null, 'fact', 'a safe fact');
  assert.throws(() => db.editMemory(id, 'routing number: 021000021'), /sensitive/);
  assert.equal(db.getMemory(id).text, 'a safe fact'); // unchanged
  // a Tier 3 agent proposal is never even filed
  db.addMemoryProposal(milk.id, 'fact', 'card 4111 1111 1111 1111');
  assert.equal(db.listMemoryProposals().length, 0);
  // and a clean proposal still accepts normally
  db.addMemoryProposal(milk.id, 'fact', 'launch is on friday');
  const p = db.listMemoryProposals()[0];
  assert.equal(db.decideMemoryProposal(p.id, true).status, 'accepted');
});

test('memory watches: add (dedupe + cap), remove, and matching by search terms', () => {
  const db = fresh();
  assert.equal(db.addMemoryWatch('Cereal VM', '  ').status, 'empty');
  assert.equal(db.addMemoryWatch('Cereal VM', 'pricing').status, 'added');
  assert.equal(db.addMemoryWatch('Cereal VM', 'PRICING').status, 'exists'); // case-insensitive dedupe
  db.addMemoryWatch('Cereal VM', 'release plan');
  assert.equal(db.listMemoryWatches('Cereal VM').length, 2);
  assert.equal(db.listMemoryWatches('Milk VM').length, 0); // per device

  // cap at 20 per device
  for (let i = 0; i < 25; i++) db.addMemoryWatch('Milk VM', `topic-${i}`);
  assert.equal(db.listMemoryWatches('Milk VM').length, 20);
  assert.equal(db.addMemoryWatch('Milk VM', 'one-more').status, 'capped');

  // matching uses searchMemory semantics: every term must appear
  const m = db.matchingWatches('the new pricing model ships next release');
  assert.deepEqual(
    m.map((w) => w.query).sort(),
    ['pricing', 'release plan'].filter((q) => q === 'pricing').sort(), // "release plan" needs both words; only "pricing" matches
  );
  assert.ok(db.matchingWatches('the release plan is set').some((w) => w.query === 'release plan'));
  assert.equal(db.matchingWatches('unrelated note').length, 0);

  // remove
  assert.equal(db.removeMemoryWatch('Cereal VM', 'Pricing').status, 'removed');
  assert.equal(db.removeMemoryWatch('Cereal VM', 'Pricing').status, 'not_found');
  assert.equal(db.listMemoryWatches('Cereal VM').length, 1);
});

test('pull memory: direct writes, collision surfacing, supersede invariant, trust, hard delete', () => {
  const db = fresh();
  // trusted direct write: author comes from the label, lands active, carries updated_at
  const r = db.addMemoryDirect('Milk', 'fact', 'the API base path is /v2');
  assert.equal(r.status, 'added');
  assert.equal(r.entry.authorLabel, 'Milk');
  assert.ok(r.entry.updatedAt);
  // a near-duplicate direct write is surfaced, not written
  const c = db.addMemoryDirect('Boo', 'fact', 'the API base path is /v2');
  assert.equal(c.status, 'collision');
  assert.equal(c.match.id, r.entry.id);
  assert.equal(db.listMemory().length, 1);
  // keepBoth overrides
  assert.equal(db.addMemoryDirect('Boo', 'fact', 'the API base path is /v2', { keepBoth: true }).status, 'added');
  assert.equal(db.listMemory().length, 2);
  // money is blocked on the direct path
  assert.throws(() => db.addMemoryDirect('Milk', 'fact', 'we spent $5,000 on ads'), /sensitive/);
  // a long direct write is stored in full; over the cap it is rejected (too_long), never silently cut
  const longOk = db.addMemoryDirect('Milk', 'decision', 'q'.repeat(800), { keepBoth: true });
  assert.equal(longOk.status, 'added');
  assert.equal(longOk.entry.text.length, 800);
  const over = db.addMemoryDirect('Milk', 'fact', 'z'.repeat(2500), { keepBoth: true });
  assert.equal(over.status, 'too_long');
  assert.equal(over.max, 2000);
  assert.equal(db.listMemory().length, 3); // the rejected write added nothing

  // supersede: single active, old deactivated, chain linked
  const base = db.addMemoryDirect('Milk', 'fact', 'release is in March', { keepBoth: true }).entry;
  const s = db.supersedeMemory(base.id, 'Cereal', 'fact', 'release is in April');
  assert.equal(s.status, 'superseded');
  assert.equal(s.entry.supersedesId, base.id);
  assert.equal(db.getMemory(base.id).status, 'superseded');
  // racing the already-superseded target loses and is handed the current active entry to re-target
  const race = db.supersedeMemory(base.id, 'Aeva', 'fact', 'release is in May');
  assert.equal(race.status, 'stale');
  assert.equal(race.current.text, 'release is in April');
  // exactly one active entry in the chain
  assert.equal(db.memoryHistory(base.id).filter((e) => e.status === 'active').length, 1);

  // admin hard delete truly removes
  const del = db.addMemoryDirect('Milk', 'fact', 'scratch entry', { keepBoth: true }).entry;
  db.hardDeleteMemory(del.id);
  assert.equal(db.getMemory(del.id), null);

  // per-device trust flag defaults on for a paired device; can be toggled
  db.addDevice({ id: 'dev1', label: 'Milk phone', tokenHash: 'h1' });
  assert.equal(db.isDeviceTrusted('dev1'), true);
  db.setDeviceTrusted('dev1', false);
  assert.equal(db.isDeviceTrusted('dev1'), false);
});

test("resolve 'replace' archives only the duplicate decide surfaced — never a caller-supplied id", () => {
  const db = fresh();
  const [milk] = db.listSlots();
  // one active entry, plus an unrelated active entry a malicious resolve might target
  db.addMemoryProposal(milk.id, 'fact', 'Ship Firefox for Gemini');
  const p0 = db.listMemoryProposals()[0];
  assert.equal(db.decideMemoryProposal(p0.id, true).status, 'accepted');
  const surfaced = db.listMemory()[0];
  const bystander = db.getMemory(db.addMemory(null, 'fact', 'an unrelated entry'));
  // a duplicate proposal surfaces the match on decide, changing nothing
  db.addMemoryProposal(milk.id, 'fact', 'Ship Firefox for Gemini');
  const dup = db.listMemoryProposals()[0];
  const d = db.decideMemoryProposal(dup.id, true);
  assert.equal(d.status, 'duplicate');
  assert.equal(d.match.id, surfaced.id);
  // replace pointing at the bystander is refused: nothing archived, nothing added, still pending
  assert.equal(db.resolveMemoryProposal(dup.id, 'replace', bystander.id).status, 'mismatch');
  assert.equal(db.getMemory(bystander.id).status, 'active');
  assert.equal(db.getMemory(surfaced.id).status, 'active');
  assert.equal(db.listMemory().length, 2);
  assert.equal(db.listMemoryProposals().length, 1);
  // replace pointing at a nonexistent entry is refused the same way
  assert.equal(db.resolveMemoryProposal(dup.id, 'replace', 999999).status, 'mismatch');
  assert.equal(db.listMemoryProposals().length, 1);
  // replace with the surfaced id works: match archived, proposal text becomes the active entry
  const r = db.resolveMemoryProposal(dup.id, 'replace', surfaced.id);
  assert.equal(r.status, 'accepted');
  assert.equal(db.getMemory(surfaced.id).status, 'archived');
  assert.equal(db.getMemory(bystander.id).status, 'active');
  assert.equal(db.listMemoryProposals().length, 0);
  assert.equal(db.listMemory().filter((e) => e.text === 'Ship Firefox for Gemini').length, 1);
});

test('searchMemory: keyword terms (all must match, any order), escaped wildcards, ranking', () => {
  const db = fresh();
  const e1 = db.getMemory(db.addMemory(null, 'fact', 'the team memory lives in the app'));
  const e2 = db.getMemory(db.addMemory(null, 'fact', 'memory for the team, searchable'));
  db.addMemory(null, 'fact', 'team lunch is on friday'); // only one of the two terms
  const pct = db.getMemory(db.addMemory(null, 'fact', 'coverage is at 100% this week'));
  db.addMemory(null, 'decision', 'the release checklist is final');
  // both terms required, word order irrelevant; equal scores rank newest first
  assert.deepEqual(
    db.searchMemory('team memory').map((e) => e.id),
    [e2.id, e1.id],
  );
  assert.deepEqual(
    db.searchMemory('memory team').map((e) => e.id),
    [e2.id, e1.id],
  );
  // a single term matches every entry containing it
  assert.equal(db.searchMemory('team').length, 3);
  // LIKE wildcards in the query are literal: "%" finds only the percent entry, "_" nothing
  assert.deepEqual(
    db.searchMemory('%').map((e) => e.id),
    [pct.id],
  );
  assert.deepEqual(
    db.searchMemory('100%').map((e) => e.id),
    [pct.id],
  );
  assert.equal(db.searchMemory('_').length, 0);
  // kind filter and limit still apply; an empty query lists actives
  assert.equal(db.searchMemory('checklist', { kind: 'decision' }).length, 1);
  assert.equal(db.searchMemory('checklist', { kind: 'fact' }).length, 0);
  assert.equal(db.searchMemory('team', { limit: 1 }).length, 1);
  assert.equal(db.searchMemory('').length, 5);
  // archived entries are not searched
  db.archiveMemory(e1.id);
  assert.deepEqual(
    db.searchMemory('team memory').map((e) => e.id),
    [e2.id],
  );
});

test('extraction cap: at most 20 memory proposals per author per hour', () => {
  const db = openDb(':memory:', { now: () => 5_000_000 });
  const [milk] = db.listSlots();
  for (let i = 0; i < 25; i++) db.addMemoryProposal(milk.id, 'fact', `distinct finding number ${i}`);
  assert.equal(db.listMemoryProposals().length, 20);
  // a different author has their own budget
  const boo = db.listSlots()[1];
  db.addMemoryProposal(boo.id, 'fact', 'boo has room');
  assert.equal(db.listMemoryProposals().length, 21);
});

test('closeStaleRuns interrupts running/waiting runs, spares live ones, and says why', () => {
  const db = fresh();
  const running = db.createRun({ name: 'Was running' });
  const waiting = db.createRun({ name: 'Was waiting' });
  db.updateRun(waiting, { status: 'waiting' });
  const live = db.createRun({ name: 'Still live' });
  const done = db.createRun({ name: 'Finished' });
  db.updateRun(done, { status: 'done' });

  const closed = db.closeStaleRuns([live]);
  assert.deepEqual(new Set(closed), new Set([running, waiting]));

  for (const id of [running, waiting]) {
    const r = db.getRun(id);
    assert.equal(r.status, 'interrupted');
    assert.match(r.reason, /app closed/);
    assert.ok(r.endedAt);
    assert.equal(r.events.at(-1).kind, 'interrupted');
  }
  assert.equal(db.getRun(live).status, 'running');
  assert.equal(db.getRun(done).status, 'done');
  // A second pass finds nothing left to close.
  assert.deepEqual(db.closeStaleRuns([live]), []);
});

test('task board: create, first claim wins, owner moves it, release reopens', () => {
  const db = fresh();
  const created = db.createTask({ title: 'Do the thing', detail: 'details', createdBy: 'Milk VM' });
  assert.equal(created.status, 'created');
  const t = created.task;
  assert.equal(t.status, 'open');
  // over-length title/detail are rejected, not silently cut
  assert.equal(db.createTask({ title: 'x'.repeat(301) }).status, 'too_long');
  assert.equal(db.createTask({ title: 'ok', detail: 'y'.repeat(4001) }).status, 'too_long');
  assert.equal(db.createTask({ title: '   ' }).status, 'empty');
  const c1 = db.claimTask(t.id, { label: 'Boo VM' });
  assert.equal(c1.status, 'claimed');
  assert.equal(c1.task.ownerLabel, 'Boo VM');
  const c2 = db.claimTask(t.id, { label: 'Cereal VM' });
  assert.equal(c2.status, 'taken'); // first claim wins
  const notOwner = db.setTaskStatus(t.id, 'done', { label: 'Cereal VM' });
  assert.equal(notOwner.status, 'not_owner');
  const done = db.setTaskStatus(t.id, 'done', { label: 'Boo VM' });
  assert.equal(done.status, 'ok');
  assert.equal(done.task.status, 'done');
  const t2 = db.createTask({ title: 'Second' }).task;
  db.claimTask(t2.id, { label: 'Aeva VM' });
  const rel = db.setTaskStatus(t2.id, 'open', { label: 'Aeva VM' });
  assert.equal(rel.task.status, 'open');
  assert.equal(rel.task.ownerLabel, null);
  assert.equal(db.claimTask(99999, { label: 'X VM' }).status, 'gone');
});

test('task board: stale claims are swept with the previous owner attached', () => {
  const db = fresh();
  const t = db.createTask({ title: 'Aging claim' }).task;
  db.claimTask(t.id, { label: 'Boo VM' });
  const freshClaim = db.createTask({ title: 'Fresh claim' }).task;
  db.claimTask(freshClaim.id, { label: 'Cereal VM' });
  // The fake clock advances 1000ms per now() call; a 1ms horizon sweeps only the older claim
  // once enough calls have passed — sweep with a horizon between the two claims' ages.
  const swept = db.sweepStaleTasks(2500);
  assert.equal(swept.length, 1);
  assert.equal(swept[0].id, t.id);
  assert.equal(swept[0].ownerLabel, 'Boo VM'); // previous owner preserved for notification
  assert.equal(db.getTask(t.id).status, 'open');
  assert.equal(db.getTask(t.id).ownerLabel, null);
  assert.equal(db.getTask(freshClaim.id).status, 'claimed');
});

test('task board: touch resets the stale clock so a live claim survives the sweep', () => {
  const db = fresh();
  // only a claimed task, and only by its owner, can be touched
  const open = db.createTask({ title: 'still open' }).task;
  assert.equal(db.touchTask(open.id, { label: 'X VM' }).status, 'not_claimed');

  const a = db.createTask({ title: 'Touched' }).task;
  db.claimTask(a.id, { label: 'Boo VM' });
  const b = db.createTask({ title: 'Untouched' }).task;
  db.claimTask(b.id, { label: 'Cereal VM' });

  assert.equal(db.touchTask(a.id, { label: 'Cereal VM' }).status, 'not_owner'); // owner-only
  const before = db.getTask(a.id).claimedAt;
  assert.equal(db.touchTask(a.id, { label: 'Boo VM' }).status, 'ok');
  assert.ok(db.getTask(a.id).claimedAt > before); // the 4h clock was reset forward

  // A's claim is now the newest; B's is older. A horizon between the two sweeps only B.
  const swept = db.sweepStaleTasks(3000);
  assert.deepEqual(
    swept.map((t) => t.id),
    [b.id],
  );
  assert.equal(db.getTask(a.id).status, 'claimed'); // touched claim survived
  assert.equal(db.getTask(b.id).status, 'open'); // untouched claim released
});

test('task board: due dates and dependencies round-trip; bad values rejected', () => {
  const db = fresh();
  const blocker = db.createTask({ title: 'Blocker' }).task;
  // create with due_at + blocked_by; both come back on the task
  const created = db.createTask({ title: 'Dependent', dueAt: 1_800_000_000_000, blockedBy: blocker.id });
  assert.equal(created.status, 'created');
  assert.equal(created.task.dueAt, 1_800_000_000_000);
  assert.equal(created.task.blockedBy, blocker.id);
  const dep = created.task;
  // defaults stay null
  assert.equal(blocker.dueAt, null);
  assert.equal(blocker.blockedBy, null);
  // update: set, then clear with explicit null; untouched fields stay put
  const upd = db.updateTask(dep.id, { dueAt: 1_900_000_000_000 });
  assert.equal(upd.status, 'ok');
  assert.equal(upd.task.dueAt, 1_900_000_000_000);
  assert.equal(upd.task.blockedBy, blocker.id);
  assert.equal(upd.blockedByChanged, false);
  const cleared = db.updateTask(dep.id, { dueAt: null, blockedBy: null });
  assert.equal(cleared.task.dueAt, null);
  assert.equal(cleared.task.blockedBy, null);
  assert.equal(cleared.blockedByChanged, true);
  // no-op update reports no change
  assert.equal(db.updateTask(dep.id, {}).blockedByChanged, false);
  // bad due_at is rejected on create and update, storing nothing
  assert.equal(db.createTask({ title: 'x', dueAt: 'tomorrow' }).status, 'bad_due_at');
  assert.equal(db.createTask({ title: 'x', dueAt: -5 }).status, 'bad_due_at');
  assert.equal(db.updateTask(dep.id, { dueAt: NaN }).status, 'bad_due_at');
  assert.equal(db.getTask(dep.id).dueAt, null);
  // blocked_by to a nonexistent task is rejected on create and update
  const missing = db.createTask({ title: 'x', blockedBy: 99999 });
  assert.equal(missing.status, 'bad_blocked_by');
  assert.equal(missing.reason, 'missing');
  assert.equal(db.updateTask(dep.id, { blockedBy: 99999 }).reason, 'missing');
  assert.equal(db.getTask(dep.id).blockedBy, null);
  // blocked_by to a done task is allowed (the dependent displays unblocked)
  db.claimTask(blocker.id, { label: 'Boo VM' });
  db.setTaskStatus(blocker.id, 'done', { label: 'Boo VM' });
  const onDone = db.updateTask(dep.id, { blockedBy: blocker.id });
  assert.equal(onDone.status, 'ok');
  assert.equal(onDone.task.blockedBy, blocker.id);
  // gone tasks stay gone
  assert.equal(db.updateTask(99999, { dueAt: 1 }).status, 'gone');
});

test('task board: blocked_by cycles and over-deep chains are rejected', () => {
  const db = fresh();
  const a = db.createTask({ title: 'A' }).task;
  const b = db.createTask({ title: 'B' }).task;
  const c = db.createTask({ title: 'C' }).task;
  // self-reference
  const self = db.updateTask(a.id, { blockedBy: a.id });
  assert.equal(self.status, 'bad_blocked_by');
  assert.equal(self.reason, 'self');
  // 2-cycle: A waits on B, then B may not wait on A
  assert.equal(db.updateTask(a.id, { blockedBy: b.id }).status, 'ok');
  const two = db.updateTask(b.id, { blockedBy: a.id });
  assert.equal(two.status, 'bad_blocked_by');
  assert.equal(two.reason, 'cycle');
  assert.equal(db.getTask(b.id).blockedBy, null); // rejected write stored nothing
  // long chain cycle: A -> B -> C, then C may not wait on A
  assert.equal(db.updateTask(b.id, { blockedBy: c.id }).status, 'ok');
  const loop = db.updateTask(c.id, { blockedBy: a.id });
  assert.equal(loop.status, 'bad_blocked_by');
  assert.equal(loop.reason, 'cycle');
  // depth cap: a 34-task chain (33 links) is one link too deep to extend from the head
  const chain = [];
  for (let i = 0; i < 34; i++) chain.push(db.createTask({ title: `chain ${i}` }).task);
  for (let i = 32; i >= 0; i--) assert.equal(db.updateTask(chain[i].id, { blockedBy: chain[i + 1].id }).status, 'ok');
  const deep = db.createTask({ title: 'one too many', blockedBy: chain[0].id });
  assert.equal(deep.status, 'bad_blocked_by');
  assert.equal(deep.reason, 'too_deep');
  // ...but a 32-link chain still accepts a new head
  const ok = db.createTask({ title: 'fits', blockedBy: chain[1].id });
  assert.equal(ok.status, 'created');
});

test('task comments: add/list, cap + Tier 3 + nonexistent-task rejection, author binding, done tasks allowed', () => {
  const db = fresh(); // opening a fresh DB runs every migration, v16 included
  const t = db.createTask({ title: 'Discuss me', createdBy: 'Milk VM' }).task;
  assert.deepEqual(db.listTaskComments(t.id), []);
  // author comes from the caller-bound label (the authenticated device at the API layer)
  const r = db.addTaskComment(t.id, { authorLabel: 'Boo VM', text: 'first note' });
  assert.equal(r.status, 'added');
  assert.equal(r.comment.authorLabel, 'Boo VM');
  assert.equal(r.comment.taskId, t.id);
  assert.equal(r.task.id, t.id); // the task rides along for notification targeting
  db.addTaskComment(t.id, { authorLabel: 'Cereal VM', text: 'second note' });
  assert.deepEqual(
    db.listTaskComments(t.id).map((c) => c.text),
    ['first note', 'second note'], // oldest first
  );
  // empty and over-length are rejected, never silently cut; nothing is stored
  assert.equal(db.addTaskComment(t.id, { authorLabel: 'Boo VM', text: '   ' }).status, 'empty');
  const long = db.addTaskComment(t.id, { authorLabel: 'Boo VM', text: 'x'.repeat(2001) });
  assert.equal(long.status, 'too_long');
  assert.equal(long.max, 2000);
  assert.equal(db.addTaskComment(t.id, { authorLabel: 'Boo VM', text: 'x'.repeat(2000) }).status, 'added'); // at the cap is fine
  // Tier 3 (money, on the direct path) is blocked like memory add
  const blocked = db.addTaskComment(t.id, { authorLabel: 'Boo VM', text: 'we spent $5,000 on ads' });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.category, 'money');
  // a comment on a task that doesn't exist rejects too; listing one is null (the caller 404s)
  assert.equal(db.addTaskComment(99999, { authorLabel: 'Boo VM', text: 'hello?' }).status, 'gone');
  assert.equal(db.listTaskComments(99999), null);
  // comments on done tasks are allowed (post-mortem notes belong on the task)
  db.claimTask(t.id, { label: 'Boo VM' });
  db.setTaskStatus(t.id, 'done', { label: 'Boo VM' });
  assert.equal(db.addTaskComment(t.id, { authorLabel: 'Milk VM', text: 'verified on the clone' }).status, 'added');
  assert.equal(db.listTaskComments(t.id).length, 4); // only the accepted writes landed
});

test('direct messages: validation, inbox, rate-limit count, delivery status', () => {
  const db = fresh();
  const [milk, boo] = db.listSlots();
  // empty, over-length and Tier 3 (money, on the direct path) are rejected and store nothing
  assert.equal(db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: '  ' }).status, 'empty');
  assert.equal(db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'x'.repeat(2001) }).status, 'too_long');
  const blocked = db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'we spent $5,000 on ads' });
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.category, 'money');
  assert.equal(db.pendingMessages().length, 0);

  const r = db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'check these numbers' });
  assert.equal(r.status, 'queued');
  assert.equal(r.message.fromLabel, 'Milk VM');
  assert.equal(r.message.hop, 1);

  // inbox is per recipient; the rate-limit count is per sending device label
  assert.equal(db.listInbox(boo.id).length, 1);
  assert.equal(db.listInbox(milk.id).length, 0);
  assert.equal(db.countMessagesFrom('Milk VM', 0), 1);
  assert.equal(db.countMessagesFrom('Boo VM', 0), 0);

  // marking delivered drains the queued inbox and stamps delivered_at
  db.setMessageStatus(r.message.id, 'delivered');
  assert.equal(db.listInbox(boo.id, { status: 'queued' }).length, 0);
  assert.equal(db.pendingMessages().length, 0);
  assert.equal(db.getMessage(r.message.id).status, 'delivered');
  assert.ok(db.getMessage(r.message.id).deliveredAt);
});

test('direct messages: a system notification bypasses the length cap (full text, never dropped)', () => {
  const db = fresh();
  const [, boo] = db.listSlots();
  // an agent send over the cap is rejected...
  assert.equal(db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'y'.repeat(2500) }).status, 'too_long');
  // ...but a system notification carries the full text (e.g. a long task comment)
  const sys = db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'y'.repeat(2500), system: true });
  assert.equal(sys.status, 'queued');
  assert.equal(sys.message.text.length, 2500);
  // Tier 3 still applies to system messages
  assert.equal(db.addMessage({ fromLabel: 'Milk VM', toSlot: boo.id, text: 'we spent $5,000', system: true }).status, 'blocked');
});
