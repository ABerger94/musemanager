// The flow engine: runs multi-agent workflows step by step.
//
// Step types
//   ask         send a prompt to one or more agents, wait for their replies
//   loop        writer drafts, critic critiques, writer revises, until the critic approves
//   split       a lead breaks the task into parts, helpers do them, the lead combines
//   roundtable  agents take turns on a discussion, then a moderator sums up
//
// Prompts are templates: {{input}} {{previous}} {{replies}} {{brief}} {{draft}} {{critique}}
// {{part}} {{parts}} {{discussion}} {{round}} {{count}} {{from}} {{message}}, plus each
// account's {{name}} {{role}} {{notes}} {{team}}.
//
// Guardrails on every run: optional approval before each message, a message cap, a stop when
// an agent starts repeating itself, a time limit per reply, and Stop at any moment.
const { fillFlowVars, labelled, similarity, splitParts, wordCount } = require('./text.cjs');
const { renderPrompt } = require('./template.cjs');

const DEFAULTS = {
  approval: 'auto', // 'auto' | 'each'
  maxMessages: 20,
  stopOnRepeat: true,
  replyTimeoutMin: 10,
};

const STEP_DEFAULTS = {
  loop: {
    draftPrompt: '{{input}}',
    critiquePrompt: 'Critique this draft. Be specific about what to fix. If it is ready as is, reply with just the word APPROVED.\n\n{{draft}}',
    revisePrompt: 'Revise your draft using this feedback. Reply with the full revised version.\n\n{{critique}}',
    stopWord: 'APPROVED',
    maxRounds: 3,
  },
  split: {
    planPrompt:
      'Break this task into {{count}} independent parts that different people could do at the same time. Reply with a numbered list, one part per line.\n\n{{input}}',
    helperPrompt: '{{part}}\n\n(This is one part of a bigger task: {{input}})',
    combinePrompt: 'Combine these results into one finished piece for the task "{{input}}":\n\n{{parts}}',
  },
  roundtable: {
    rounds: 2,
    turnPrompt: 'Topic: {{input}}\n\nDiscussion so far:\n\n{{discussion}}\n\nAdd your view in a few sentences, building on or challenging the others.',
    openPrompt: 'Topic: {{input}}\n\nGive your view in a few sentences. Others will respond after you.',
    summaryPrompt: 'Summarize this discussion: where everyone agrees, where they disagree, and your recommendation.\n\n{{discussion}}',
  },
};

class Stopped extends Error {}

function createRunner({
  db,
  deliver,
  waitForReply,
  isBusy = () => false,
  briefText = () => '',
  memoryText = () => '',
  onChange = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const active = new Map(); // runId -> state

  const slotName = (id) => db.getSlot(id)?.name ?? 'Deleted account';
  const teamNames = (id) =>
    db
      .listTeams()
      .filter((t) => t.slotIds.includes(id))
      .map((t) => t.name);

  function start(flow, { input = '', files = [], origin = 'manual', meta = {} } = {}) {
    const steps = Array.isArray(flow?.steps) ? flow.steps : [];
    if (!steps.length) throw new Error('This flow has no steps');
    const options = { ...DEFAULTS, ...(flow.options ?? {}) };
    options.maxMessages = Math.max(1, Math.min(200, Number(options.maxMessages) || DEFAULTS.maxMessages));
    const runId = db.createRun({ flowId: flow.id ?? null, name: flow.name || 'Flow', origin, input });
    const st = {
      runId,
      options,
      files,
      meta: { ...meta, runId },
      messages: 0,
      stop: false,
      stopReason: '',
      pending: null,
      lastByAgent: {},
      vars: { input, previous: input, replies: '', brief: briefText(), memory: memoryText() },
      wake: null,
    };
    active.set(runId, st);
    db.addRunEvent(runId, 'started', null, input);
    onChange();
    execute(st, steps).catch(() => {});
    return runId;
  }

  async function execute(st, steps) {
    try {
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        db.addRunEvent(st.runId, 'step', null, step.label || `Step ${i + 1}: ${step.type}`);
        if (step.type === 'ask') await stepAsk(st, step);
        else if (step.type === 'loop') await stepLoop(st, { ...STEP_DEFAULTS.loop, ...step });
        else if (step.type === 'split') await stepSplit(st, { ...STEP_DEFAULTS.split, ...step });
        else if (step.type === 'roundtable') await stepRoundtable(st, { ...STEP_DEFAULTS.roundtable, ...step });
        else throw new Error(`Unknown step type "${step.type}"`);
        onChange();
      }
      finish(st, 'done', '');
    } catch (e) {
      if (e instanceof Stopped) finish(st, 'stopped', st.stopReason || e.message);
      else finish(st, 'failed', e.message);
    }
  }

  function finish(st, status, reason) {
    st.pending = null;
    db.addRunEvent(st.runId, status === 'done' ? 'done' : status, null, reason);
    db.updateRun(st.runId, { status, reason, messages: st.messages });
    active.delete(st.runId);
    onChange();
  }

  const checkStop = (st) => {
    if (st.stop) throw new Stopped(st.stopReason || 'Stopped');
  };

  // Wait for a promise, but give up immediately if the run is stopped.
  function raceStop(st, promise) {
    return new Promise((resolve, reject) => {
      st.wake = () => reject(new Stopped(st.stopReason || 'Stopped'));
      promise.then(resolve, reject).finally(() => (st.wake = null));
    });
  }

  // Send one message to one agent (after approval, if required). Returns false if skipped.
  async function send(st, slotId, template, extra = {}) {
    checkStop(st);
    if (!db.getSlot(slotId)) throw new Error('An agent in this flow no longer exists');
    if (st.messages >= st.options.maxMessages) {
      st.stop = true;
      st.stopReason = `Reached the limit of ${st.options.maxMessages} messages for this run`;
      checkStop(st);
    }
    const vars = { ...st.vars, ...extra };
    let text = renderPrompt(fillFlowVars(template, vars), db.getSlot(slotId), teamNames(slotId));
    if (st.options.approval === 'each') {
      db.addRunEvent(st.runId, 'approval', slotId, text);
      db.updateRun(st.runId, { status: 'waiting' });
      const decision = await raceStop(
        st,
        new Promise((resolve) => {
          st.pending = { slotId, text, resolve };
          onChange();
        }),
      );
      st.pending = null;
      db.updateRun(st.runId, { status: 'running' });
      if (decision.action === 'stop') {
        st.stop = true;
        st.stopReason = 'Stopped by you';
        checkStop(st);
      }
      if (decision.action === 'skip') {
        db.addRunEvent(st.runId, 'skipped', slotId, text);
        onChange();
        return false;
      }
      if (typeof decision.text === 'string' && decision.text.trim()) text = decision.text;
    }
    // Don't talk over an agent that's still busy with something else. Say so in the
    // timeline: a silent wait here once made a healthy run look dead (2026-11-29).
    let waited = false;
    if (isBusy(slotId)) {
      waited = true;
      db.addRunEvent(st.runId, 'note', slotId, `Waiting for ${slotName(slotId)} to finish before sending…`);
      onChange();
    }
    for (let i = 0; i < 300 && isBusy(slotId); i++) {
      checkStop(st);
      await sleep(1000);
    }
    if (waited && isBusy(slotId)) {
      db.addRunEvent(st.runId, 'note', slotId, `${slotName(slotId)} is still busy after 5 minutes; sending anyway`);
      onChange();
    }
    st.messages++;
    db.updateRun(st.runId, { messages: st.messages });
    const broadcastId = db.createBroadcast(text, st.files, st.runId);
    db.setTarget(broadcastId, slotId, { sentPrompt: '', status: 'pending' });
    let r = await deliver(slotId, text, { files: st.files, broadcastId, meta: st.meta });
    if (r.status === 'failed') {
      // One retry: a momentary hiccup (pane reloading, chat box not ready) shouldn't
      // kill a run that has already done several steps. A second failure fails the
      // step exactly as before.
      db.addRunEvent(st.runId, 'note', slotId, `Delivery failed (${r.error}); retrying once`);
      onChange();
      r = await deliver(slotId, text, { files: st.files, broadcastId, meta: st.meta });
    }
    db.addRunEvent(st.runId, r.status === 'failed' ? 'failed' : 'sent', slotId, r.status === 'failed' ? r.error : (r.sentText ?? text));
    onChange();
    if (r.status === 'failed') throw new Error(`${slotName(slotId)}: ${r.error}`);
    return true;
  }

  async function reply(st, slotId) {
    const timeout = sleep(st.options.replyTimeoutMin * 60_000).then(() => '__timeout__');
    let text = await raceStop(st, Promise.race([waitForReply(slotId), timeout]));
    if (text === '__timeout__') {
      // A timeout is a failed step, not an empty reply: continuing with '' used to
      // let a run finish "done" with hollow content downstream.
      const reason = `${slotName(slotId)} didn't reply within ${st.options.replyTimeoutMin} minutes`;
      db.addRunEvent(st.runId, 'no_reply', slotId, reason);
      onChange();
      throw new Error(reason);
    }
    if (text == null) text = '';
    db.addRunEvent(st.runId, text ? 'reply' : 'no_reply', slotId, text);
    onChange();
    // Repeating itself: a substantial reply (8+ distinct words) that's nearly the same as its last one
    const prev = st.lastByAgent[slotId];
    if (st.options.stopOnRepeat && text && prev && wordCount(text) >= 8 && similarity(prev, text) >= 0.9) {
      st.stop = true;
      st.stopReason = `${slotName(slotId)} is repeating itself`;
      checkStop(st);
    }
    if (text) st.lastByAgent[slotId] = text;
    return text;
  }

  // Send to each agent, then wait for their replies together. An agent with several messages
  // gets them in waves (it must answer one before the next), so results never get mixed up.
  async function askMany(st, sends) {
    const results = new Array(sends.length);
    const waves = [];
    const seen = {};
    sends.forEach((s, i) => {
      const k = (seen[s.slotId] = (seen[s.slotId] ?? -1) + 1);
      (waves[k] ??= []).push(i);
    });
    for (const wave of waves) {
      const sent = [];
      for (const i of wave) if (await send(st, sends[i].slotId, sends[i].template, sends[i].extra)) sent.push(i);
      const texts = await Promise.all(sent.map((i) => reply(st, sends[i].slotId)));
      sent.forEach((i, k) => (results[i] = { index: i, slotId: sends[i].slotId, name: slotName(sends[i].slotId), text: texts[k] }));
    }
    return results.filter(Boolean);
  }

  async function ask(st, slotId, template, extra) {
    const [r] = await askMany(st, [{ slotId, template, extra }]);
    return r?.text ?? '';
  }

  async function stepAsk(st, step) {
    const agents = (step.agents ?? []).filter(Boolean);
    if (!agents.length) throw new Error('A step has no agent picked');
    const out = await askMany(
      st,
      agents.map((slotId) => ({ slotId, template: step.prompt || '{{previous}}' })),
    );
    st.vars.replies = labelled(out);
    st.vars.previous = out.length === 1 ? out[0].text : st.vars.replies;
  }

  async function stepLoop(st, step) {
    if (!step.writer || !step.critic) throw new Error('Pick a writer and a critic');
    const stopRe = new RegExp(`^\\W*${String(step.stopWord || 'APPROVED').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\W*$`, 'mi');
    let draft = await ask(st, step.writer, step.draftPrompt);
    const rounds = Math.max(1, Math.min(10, Number(step.maxRounds) || 3));
    for (let round = 1; round <= rounds; round++) {
      st.vars.round = round;
      const critique = await ask(st, step.critic, step.critiquePrompt, { draft, round });
      if (stopRe.test(critique)) {
        db.addRunEvent(st.runId, 'note', step.critic, `Approved after ${round} round${round > 1 ? 's' : ''}`);
        break;
      }
      if (round === rounds) {
        db.addRunEvent(st.runId, 'note', null, `Not approved after ${rounds} rounds; keeping the last draft`);
        break;
      }
      draft = await ask(st, step.writer, step.revisePrompt, { critique, draft, round });
    }
    st.vars.draft = draft;
    st.vars.previous = draft;
  }

  async function stepSplit(st, step) {
    const helpers = (step.helpers ?? []).filter(Boolean);
    if (!step.lead || !helpers.length) throw new Error('Pick a lead and at least one helper');
    const plan = await ask(st, step.lead, step.planPrompt, { count: helpers.length });
    const parts = splitParts(plan, Math.max(1, Math.min(12, Number(step.maxParts) || 8)));
    if (!parts.length) throw new Error("The lead's plan didn't contain a list of parts");
    db.addRunEvent(st.runId, 'note', step.lead, `Split into ${parts.length} part${parts.length > 1 ? 's' : ''}`);
    const jobs = parts.map((part, i) => ({ slotId: helpers[i % helpers.length], template: step.helperPrompt, extra: { part } }));
    const out = (await askMany(st, jobs)).map((o) => ({ ...o, part: jobs[o.index].extra.part }));
    st.vars.parts = labelled(out.map((o) => ({ name: `${o.name}: ${o.part}`, text: o.text })));
    st.vars.replies = st.vars.parts;
    st.vars.previous = await ask(st, step.lead, step.combinePrompt, { parts: st.vars.parts });
  }

  async function stepRoundtable(st, step) {
    const agents = (step.agents ?? []).filter(Boolean);
    if (agents.length < 2) throw new Error('A round table needs at least two agents');
    const rounds = Math.max(1, Math.min(6, Number(step.rounds) || 2));
    const said = [];
    for (let round = 1; round <= rounds; round++) {
      for (const id of agents) {
        const discussion = labelled(said);
        const text = await ask(st, id, said.length ? step.turnPrompt : step.openPrompt, { discussion, round });
        said.push({ name: `${slotName(id)} (round ${round})`, text });
      }
    }
    st.vars.discussion = labelled(said);
    st.vars.replies = st.vars.discussion;
    st.vars.previous = step.moderator ? await ask(st, step.moderator, step.summaryPrompt, { discussion: st.vars.discussion }) : st.vars.discussion;
  }

  return {
    start,
    // Startup reconciliation: run records live in the DB, but the engines behind
    // them lived in this map — a restart orphans them. Close out any run still
    // marked running/waiting that this runner isn't driving, as interrupted.
    // Returns the ids it closed.
    reconcile() {
      return db.closeStaleRuns([...active.keys()]);
    },
    stop(runId) {
      const st = active.get(runId);
      if (!st) return;
      st.stop = true;
      st.stopReason = 'Stopped by you';
      st.wake?.();
    },
    // Your answer to "approve this message?": { action: 'approve' | 'skip' | 'stop', text? }
    decide(runId, decision) {
      const st = active.get(runId);
      if (!st?.pending) throw new Error('Nothing is waiting for approval');
      const p = st.pending;
      st.pending = null;
      p.resolve(decision ?? { action: 'approve' });
    },
    active: () =>
      [...active.values()].map((st) => ({
        runId: st.runId,
        messages: st.messages,
        maxMessages: st.options.maxMessages,
        pending: st.pending ? { slotId: st.pending.slotId, text: st.pending.text } : null,
      })),
    STEP_DEFAULTS,
  };
}

module.exports = { createRunner, STEP_DEFAULTS, DEFAULTS };
