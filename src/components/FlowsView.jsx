import { useEffect, useMemo, useState } from 'react';
import { DOT, errMsg, timeAgo } from '../lib/ui.js';
import { presets, STEP_TYPES, newStep } from '../lib/presets.js';
import AgentPicker from './AgentPicker.jsx';
import Clip from './Clip.jsx';
import { btn, inputCls } from './Modal.jsx';

const ta = `${inputCls} min-h-16 resize-y font-mono text-xs`;
const small = 'rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200';
const VARS = '{{input}} {{previous}} {{replies}} {{brief}} {{name}} {{role}}';

function Label({ children, hint }) {
  return (
    <div className="mb-1 flex items-baseline gap-2 text-xs">
      <span className="font-medium text-zinc-400">{children}</span>
      {hint && <span className="text-zinc-600">{hint}</span>}
    </div>
  );
}

function StepEditor({ step, slots, onChange, onRemove, onMove, index, count }) {
  const set = (patch) => onChange({ ...step, ...patch });
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3" data-testid="step">
      <div className="mb-2 flex items-center gap-2">
        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-400">{index + 1}</span>
        <input
          className="min-w-0 flex-1 bg-transparent text-sm font-medium text-zinc-100 focus:outline-none"
          value={step.label ?? ''}
          placeholder={STEP_TYPES[step.type]}
          onChange={(e) => set({ label: e.target.value })}
        />
        <span className="text-xs text-zinc-500">{STEP_TYPES[step.type]}</span>
        <button className={small} disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move up">
          ↑
        </button>
        <button className={small} disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move down">
          ↓
        </button>
        <button className={small} onClick={onRemove} aria-label="Remove step">
          ✕
        </button>
      </div>
      {step.type === 'ask' && (
        <div className="space-y-2">
          <div>
            <Label hint="several = they all answer, then the next step sees {{replies}}">Agents</Label>
            <AgentPicker slots={slots} value={step.agents} onChange={(agents) => set({ agents })} />
          </div>
          <div>
            <Label hint={VARS}>Prompt</Label>
            <textarea className={ta} value={step.prompt ?? ''} onChange={(e) => set({ prompt: e.target.value })} />
          </div>
        </div>
      )}
      {step.type === 'loop' && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Writer</Label>
              <AgentPicker single slots={slots} value={step.writer} onChange={(writer) => set({ writer })} />
            </div>
            <div>
              <Label>Critic</Label>
              <AgentPicker single slots={slots} value={step.critic} onChange={(critic) => set({ critic })} />
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            Up to
            <input
              type="number"
              min={1}
              max={10}
              value={step.maxRounds ?? 3}
              onChange={(e) => set({ maxRounds: Number(e.target.value) })}
              className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
            />
            rounds, until the critic replies
            <input
              value={step.stopWord ?? 'APPROVED'}
              onChange={(e) => set({ stopWord: e.target.value })}
              className="w-28 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
            />
          </div>
          <details>
            <summary className="cursor-pointer text-xs text-zinc-500">Prompts (optional)</summary>
            <div className="mt-2 space-y-2">
              {[
                ['draftPrompt', 'First draft', '{{input}}'],
                ['critiquePrompt', 'Critique', 'uses {{draft}}'],
                ['revisePrompt', 'Revision', 'uses {{critique}}'],
              ].map(([k, l, h]) => (
                <div key={k}>
                  <Label hint={h}>{l}</Label>
                  <textarea className={ta} value={step[k] ?? ''} placeholder="(default)" onChange={(e) => set({ [k]: e.target.value || undefined })} />
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
      {step.type === 'split' && (
        <div className="space-y-2">
          <div>
            <Label>Lead</Label>
            <AgentPicker single slots={slots} value={step.lead} onChange={(lead) => set({ lead })} />
          </div>
          <div>
            <Label hint="parts are shared out among them">Helpers</Label>
            <AgentPicker slots={slots} value={step.helpers} onChange={(helpers) => set({ helpers })} />
          </div>
          <details>
            <summary className="cursor-pointer text-xs text-zinc-500">Prompts (optional)</summary>
            <div className="mt-2 space-y-2">
              {[
                ['planPrompt', 'Plan', 'uses {{count}} {{input}}'],
                ['helperPrompt', 'Each part', 'uses {{part}}'],
                ['combinePrompt', 'Combine', 'uses {{parts}}'],
              ].map(([k, l, h]) => (
                <div key={k}>
                  <Label hint={h}>{l}</Label>
                  <textarea className={ta} value={step[k] ?? ''} placeholder="(default)" onChange={(e) => set({ [k]: e.target.value || undefined })} />
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
      {step.type === 'roundtable' && (
        <div className="space-y-2">
          <div>
            <Label hint="they speak in this order">Speakers</Label>
            <AgentPicker slots={slots} value={step.agents} onChange={(agents) => set({ agents })} />
          </div>
          <div className="grid grid-cols-[auto_1fr] items-center gap-3">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <input
                type="number"
                min={1}
                max={6}
                value={step.rounds ?? 2}
                onChange={(e) => set({ rounds: Number(e.target.value) })}
                className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
              />
              rounds
            </div>
            <div>
              <Label hint="optional">Moderator sums up</Label>
              <AgentPicker single allowNone slots={slots} value={step.moderator} onChange={(moderator) => set({ moderator })} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function RunPanel({ api, runId, slots, active, version, onUseText, onSelectRun }) {
  const [run, setRun] = useState(null);
  const [runs, setRuns] = useState([]);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState('');
  const byId = useMemo(() => Object.fromEntries(slots.map((s) => [s.id, s])), [slots]);
  const live = active.find((a) => a.runId === run?.id);

  useEffect(() => {
    api.runs.list({ limit: 30 }).then(setRuns);
    if (runId) api.runs.get(runId).then(setRun);
    else setRun(null);
  }, [api, runId, version]);
  useEffect(() => setEdit(null), [live?.pending?.text]);

  const lastReply = run?.events.filter((e) => e.kind === 'reply').at(-1);
  const decide = (decision) => api.runs.decide(run.id, decision).catch((e) => setMsg(errMsg(e)));

  return (
    <aside className="flex w-[400px] shrink-0 flex-col gap-3 overflow-y-auto">
      {run ? (
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/40" data-testid="run">
          <header className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{run.name}</span>
            <span
              data-testid="run-status"
              className={`rounded-full px-2 py-0.5 text-xs ${
                {
                  running: 'bg-sky-500/15 text-sky-300',
                  waiting: 'bg-amber-500/15 text-amber-300',
                  done: 'bg-emerald-500/15 text-emerald-300',
                  stopped: 'bg-zinc-800 text-zinc-300',
                  interrupted: 'bg-amber-500/15 text-amber-300',
                  failed: 'bg-rose-500/15 text-rose-300',
                }[run.status]
              }`}
            >
              {{ running: 'Running', waiting: 'Needs your OK', done: 'Done', stopped: 'Stopped', interrupted: 'Interrupted', failed: 'Failed' }[run.status] ??
                run.status}
            </span>
            {live && (
              <button className={`${btn.danger} py-0.5`} onClick={() => api.runs.stop(run.id)}>
                Stop
              </button>
            )}
          </header>
          <p className="border-b border-zinc-800/60 px-3 py-1.5 text-xs text-zinc-500">
            {run.messages}
            {live ? ` of ${live.maxMessages}` : ''} messages · {run.origin === 'manual' ? 'started by you' : `started by a ${run.origin}`} ·{' '}
            {timeAgo(run.startedAt)}
            {run.reason && <span className="block text-zinc-400">{run.reason}</span>}
          </p>

          {live?.pending && (
            <div className="m-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3" data-testid="approval">
              <p className="mb-2 text-xs text-amber-200">
                Send this to <b>{byId[live.pending.slotId]?.name}</b>?
              </p>
              <textarea className={ta} rows={5} value={edit ?? live.pending.text} onChange={(e) => setEdit(e.target.value)} aria-label="Message to approve" />
              <div className="mt-2 flex gap-1">
                <button className={btn.primary} onClick={() => decide({ action: 'approve', text: edit ?? undefined })}>
                  {edit != null && edit !== live.pending.text ? 'Send edited' : 'Send'}
                </button>
                <button className={btn.ghost} onClick={() => decide({ action: 'skip' })}>
                  Skip
                </button>
                <button className={`${btn.danger} ml-auto`} onClick={() => decide({ action: 'stop' })}>
                  Stop run
                </button>
              </div>
            </div>
          )}

          <ol className="space-y-1 px-3 py-2 text-sm" data-testid="timeline">
            {run.events.map((e) => {
              const s = byId[e.slotId];
              if (e.kind === 'step')
                return (
                  <li key={e.id} className="pt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    {e.text}
                  </li>
                );
              if (e.kind === 'started')
                return e.text ? (
                  <li key={e.id} className="text-xs text-zinc-500">
                    Input: {e.text.slice(0, 200)}
                  </li>
                ) : null;
              if (e.kind === 'approval') return null;
              const who = s ? (
                <span className="inline-flex items-center gap-1 font-medium">
                  <span className={`h-2 w-2 rounded-full ${DOT[s.color]}`} />
                  {s.name}
                </span>
              ) : null;
              const tone =
                {
                  sent: 'text-zinc-400',
                  reply: 'text-zinc-100',
                  failed: 'text-rose-300',
                  no_reply: 'text-amber-300',
                  skipped: 'text-zinc-500',
                  note: 'text-violet-300',
                  done: 'text-emerald-300',
                  stopped: 'text-zinc-300',
                  interrupted: 'text-amber-300',
                  failed_run: 'text-rose-300',
                }[e.kind] ?? 'text-zinc-400';
              const label =
                {
                  sent: '→',
                  reply: '←',
                  failed: 'failed:',
                  no_reply: 'no reply',
                  skipped: 'skipped',
                  note: '',
                  done: 'Done',
                  stopped: 'Stopped',
                  interrupted: 'Interrupted',
                  failed_: '',
                }[e.kind] ?? '';
              return (
                <li key={e.id} className={`rounded-md px-2 py-1 ${e.kind === 'reply' ? 'bg-zinc-800/40' : ''} ${tone}`} data-kind={e.kind}>
                  <div className="flex items-center gap-1.5 text-xs">
                    {who}
                    <span>{label}</span>
                  </div>
                  {e.text && <div className={`whitespace-pre-wrap text-xs ${e.kind === 'reply' ? 'max-h-48 overflow-y-auto' : 'line-clamp-3'}`}>{e.text}</div>}
                </li>
              );
            })}
          </ol>
          {lastReply && !live && (
            <footer className="flex flex-wrap gap-1 border-t border-zinc-800 px-2 py-1.5">
              <button className={btn.ghost} onClick={() => navigator.clipboard.writeText(lastReply.text)}>
                Copy result
              </button>
              <button className={btn.ghost} onClick={() => onUseText(lastReply.text)}>
                Use as prompt
              </button>
              <button
                className={btn.ghost}
                onClick={() =>
                  api.shared
                    .saveText({ name: run.name, text: lastReply.text, source: run.name })
                    .then(() => setMsg('Saved to the shared shelf (Brief tab).'))
                    .catch((e) => setMsg(errMsg(e)))
                }
              >
                Save to shelf
              </button>
            </footer>
          )}
          {msg && <p className="px-3 pb-2 text-xs text-zinc-400">{msg}</p>}
        </section>
      ) : (
        <div className="rounded-xl border border-dashed border-zinc-800 p-4 text-sm text-zinc-500">Run a flow to watch it here, step by step.</div>
      )}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
        <h3 className="border-b border-zinc-800 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Recent runs</h3>
        <ul className="max-h-64 overflow-y-auto" data-testid="runs">
          {runs.map((r) => (
            <li key={r.id}>
              <button
                onClick={() => onSelectRun(r.id)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${r.id === run?.id ? 'bg-violet-500/10' : 'hover:bg-zinc-900'}`}
              >
                <span className="min-w-0 flex-1 truncate text-zinc-200">{r.name}</span>
                <span className="text-zinc-500">{r.status}</span>
                <span className="text-zinc-600">{timeAgo(r.startedAt)}</span>
              </button>
            </li>
          ))}
          {!runs.length && <li className="px-3 py-2 text-xs text-zinc-500">None yet.</li>}
        </ul>
      </section>
    </aside>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function Automations({ api, slots, flows, triggers }) {
  const blank = {
    kind: 'on_reply',
    from: 'any',
    action: 'send',
    to: [],
    prompt: 'Here is the latest reply:\n\n{{input}}',
    time: '09:00',
    days: [1, 2, 3, 4, 5],
    input: '',
    approval: true,
    enabled: true,
    contains: '',
  };
  const [draft, setDraft] = useState(blank);
  const [msg, setMsg] = useState('');
  const set = (p) => setDraft((d) => ({ ...d, ...p }));
  const name = (id) => (id === 'any' ? 'any account' : (slots.find((s) => s.id === id)?.name ?? '?'));
  const describe = (t) =>
    `${t.kind === 'schedule' ? `Every ${t.days?.length === 7 || !t.days?.length ? 'day' : t.days.map((d) => DAYS[d]).join(', ')} at ${t.time}` : `When ${name(t.from)} replies${t.contains ? ` containing “${t.contains}”` : ''}`} → ${
      t.action === 'flow' ? `run “${flows.find((f) => f.id === t.flowId)?.name ?? 'deleted flow'}”` : `send to ${[].concat(t.to).map(name).join(', ')}`
    }${t.approval ? ' (asks first)' : ''}`;

  async function save() {
    try {
      setMsg('');
      await api.triggers.save({ ...draft, name: draft.name || undefined });
      setDraft(blank);
      setMsg('Saved.');
    } catch (e) {
      setMsg(errMsg(e));
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <h2 className="text-sm font-semibold">Triggers and routines</h2>
        <p className="mt-1 text-xs text-zinc-500">
          Triggers react when an agent replies to you (not inside a flow). Routines run on a schedule while the app is open. Both start a run you can watch,
          approve and stop on the right.
        </p>
        <ul className="mt-3 space-y-1.5" data-testid="triggers">
          {triggers.map((t) => (
            <li key={t.id} className="flex items-center gap-2 rounded-md border border-zinc-800 px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={t.enabled}
                onChange={(e) => api.triggers.save({ ...t, enabled: e.target.checked })}
                aria-label="Enabled"
                className="accent-violet-500"
              />
              <span className={`min-w-0 flex-1 ${t.enabled ? 'text-zinc-200' : 'text-zinc-500'}`}>{describe(t)}</span>
              {t.lastRun && <span className="text-xs text-zinc-500">ran {timeAgo(t.lastRun)}</span>}
              <button className={small} onClick={() => api.triggers.runNow(t.id).catch((e) => setMsg(errMsg(e)))}>
                Run now
              </button>
              <button className={small} onClick={() => api.triggers.remove(t.id)} aria-label="Delete trigger">
                ✕
              </button>
            </li>
          ))}
          {!triggers.length && <li className="text-xs text-zinc-500">None yet.</li>}
        </ul>
      </section>

      <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4" data-testid="new-trigger">
        <div className="flex gap-1">
          {[
            ['on_reply', 'When an agent replies'],
            ['schedule', 'On a schedule'],
          ].map(([k, l]) => (
            <button
              key={k}
              className={`rounded-md px-3 py-1.5 text-sm ${draft.kind === k ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'}`}
              onClick={() => set({ kind: k })}
            >
              {l}
            </button>
          ))}
        </div>
        {draft.kind === 'on_reply' ? (
          <div>
            <Label hint="blank = every reply">Only when the reply contains</Label>
            <input
              value={draft.contains ?? ''}
              onChange={(e) => set({ contains: e.target.value })}
              placeholder="e.g. FOR REVIEW"
              className="mb-2 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-sm text-zinc-100"
              aria-label="Only when the reply contains"
            />
            <Label>When this account replies</Label>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                className={`rounded-full border px-2.5 py-0.5 text-xs ${draft.from === 'any' ? 'border-violet-500/60 bg-violet-500/10' : 'border-zinc-800 text-zinc-500'}`}
                onClick={() => set({ from: 'any' })}
              >
                Any
              </button>
              <AgentPicker single slots={slots} value={draft.from === 'any' ? null : draft.from} onChange={(from) => set({ from })} />
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-zinc-400">
              At{' '}
              <input
                type="time"
                value={draft.time}
                onChange={(e) => set({ time: e.target.value })}
                className="ml-1 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-zinc-100"
                aria-label="Time"
              />
            </label>
            <div className="flex gap-1">
              {DAYS.map((d, i) => (
                <button
                  key={d}
                  className={`h-7 w-9 rounded text-xs ${draft.days.includes(i) ? 'bg-violet-600 text-white' : 'bg-zinc-800 text-zinc-400'}`}
                  onClick={() => set({ days: draft.days.includes(i) ? draft.days.filter((x) => x !== i) : [...draft.days, i].sort() })}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex gap-1 text-sm">
          {[
            ['send', 'Send a message'],
            ['flow', 'Run a saved flow'],
          ].map(([k, l]) => (
            <button
              key={k}
              className={`rounded-md px-3 py-1 ${draft.action === k ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400'}`}
              onClick={() => set({ action: k })}
            >
              {l}
            </button>
          ))}
        </div>
        {draft.action === 'flow' ? (
          <select className={inputCls} value={draft.flowId ?? ''} onChange={(e) => set({ flowId: e.target.value })} aria-label="Flow">
            <option value="">Pick a saved flow…</option>
            {flows.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        ) : (
          <>
            <div>
              <Label>Send to</Label>
              <AgentPicker slots={slots} value={draft.to} onChange={(to) => set({ to })} />
            </div>
            <div>
              <Label hint={draft.kind === 'on_reply' ? '{{input}} = the reply' : '{{input}} = the text below'}>Message</Label>
              <textarea className={ta} value={draft.prompt} onChange={(e) => set({ prompt: e.target.value })} />
            </div>
          </>
        )}
        {draft.kind === 'schedule' && (
          <div>
            <Label hint="becomes {{input}}">Input</Label>
            <textarea
              className={ta}
              value={draft.input}
              onChange={(e) => set({ input: e.target.value })}
              placeholder="e.g. Give me a two-line standup: yesterday, today, blockers."
            />
          </div>
        )}
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={draft.approval} onChange={(e) => set({ approval: e.target.checked })} className="accent-violet-500" />
          Ask me before each message
        </label>
        <div className="flex items-center gap-2">
          <button className={btn.primary} onClick={save}>
            Save {draft.kind === 'schedule' ? 'routine' : 'trigger'}
          </button>
          {msg && <span className="text-xs text-zinc-400">{msg}</span>}
        </div>
      </section>
    </div>
  );
}

export default function FlowsView({ api, slots, flows, triggers, activeRuns, version, onUseText, initialRun }) {
  const [mode, setMode] = useState('flow'); // 'flow' | 'automations'
  const [draft, setDraft] = useState(null);
  const [input, setInput] = useState('');
  const [files, setFiles] = useState([]);
  const [runId, setRunId] = useState(initialRun ?? null);
  const [msg, setMsg] = useState('');
  const list = presets(slots);

  useEffect(() => {
    if (initialRun) setRunId(initialRun);
  }, [initialRun]);
  // Follow a run that just started (e.g. from a trigger) if you aren't watching one
  useEffect(() => {
    if (!runId && activeRuns[0]) setRunId(activeRuns[0].runId);
  }, [activeRuns, runId]);

  const open = (f) => {
    setMode('flow');
    setDraft(JSON.parse(JSON.stringify({ id: f.id, name: f.name, steps: f.steps, options: f.options ?? {} })));
    setMsg('');
  };
  const setStep = (i, step) => setDraft((d) => ({ ...d, steps: d.steps.map((s, k) => (k === i ? step : s)) }));
  const opts = draft?.options ?? {};
  const setOpt = (p) => setDraft((d) => ({ ...d, options: { ...d.options, ...p } }));

  async function run() {
    try {
      setMsg('');
      const id = await api.runs.start({ flow: draft, input, files: files.map((f) => f.path) });
      setRunId(id);
    } catch (e) {
      setMsg(errMsg(e));
    }
  }
  async function save() {
    try {
      const saved = await api.flows.save(draft);
      setDraft((d) => ({ ...d, id: saved.id }));
      setMsg('Saved.');
    } catch (e) {
      setMsg(errMsg(e));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 gap-3 p-3">
      <aside className="flex w-64 shrink-0 flex-col gap-3 overflow-y-auto">
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
          <h3 className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Start from</h3>
          <ul className="p-1" data-testid="presets">
            {list.map((p) => (
              <li key={p.key}>
                <button onClick={() => open({ ...p, id: undefined })} className="w-full rounded-md px-2 py-1.5 text-left hover:bg-zinc-800">
                  <span className="block text-sm text-zinc-200">{p.name}</span>
                  <span className="block text-xs text-zinc-500">{p.blurb}</span>
                </button>
              </li>
            ))}
            <li>
              <button
                onClick={() => open({ name: 'New flow', steps: [newStep('ask', slots)], options: {} })}
                className="w-full rounded-md px-2 py-1.5 text-left text-sm text-violet-300 hover:bg-zinc-800"
              >
                + Blank flow
              </button>
            </li>
          </ul>
        </section>
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/40">
          <h3 className="px-3 pt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Your flows</h3>
          <ul className="p-1">
            {flows.map((f) => (
              <li key={f.id}>
                <button
                  onClick={() => open(f)}
                  className={`w-full rounded-md px-2 py-1.5 text-left text-sm ${draft?.id === f.id ? 'bg-violet-500/10 text-zinc-100' : 'text-zinc-300 hover:bg-zinc-800'}`}
                >
                  {f.name}
                </button>
              </li>
            ))}
            {!flows.length && <li className="px-2 py-1 text-xs text-zinc-500">Saved flows appear here.</li>}
          </ul>
        </section>
        <button
          onClick={() => setMode('automations')}
          className={`rounded-xl border px-3 py-2 text-left text-sm ${mode === 'automations' ? 'border-violet-500/50 bg-violet-500/10' : 'border-zinc-800 hover:bg-zinc-900'}`}
        >
          Triggers &amp; routines <span className="text-xs text-zinc-500">({triggers.length})</span>
        </button>
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        {mode === 'automations' ? (
          <Automations api={api} slots={slots} flows={flows} triggers={triggers} />
        ) : !draft ? (
          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-zinc-500">
            Pick a starting point on the left. Flows pass one agent’s reply to the next, so they work as a team instead of side by side.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <input
                className="min-w-0 flex-1 bg-transparent text-lg font-semibold focus:outline-none"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                aria-label="Flow name"
              />
              <button className={btn.outline} onClick={save}>
                {draft.id ? 'Save' : 'Save as new'}
              </button>
              {draft.id && (
                <button className={btn.danger} onClick={() => confirm(`Delete “${draft.name}”?`) && api.flows.remove(draft.id).then(() => setDraft(null))}>
                  Delete
                </button>
              )}
            </div>
            {draft.steps.map((step, i) => (
              <StepEditor
                key={i}
                index={i}
                count={draft.steps.length}
                step={step}
                slots={slots}
                onChange={(s) => setStep(i, s)}
                onRemove={() => setDraft((d) => ({ ...d, steps: d.steps.filter((_, k) => k !== i) }))}
                onMove={(dir) =>
                  setDraft((d) => {
                    const steps = [...d.steps];
                    [steps[i], steps[i + dir]] = [steps[i + dir], steps[i]];
                    return { ...d, steps };
                  })
                }
              />
            ))}
            <div className="flex flex-wrap gap-1 text-xs">
              <span className="py-1 text-zinc-500">Add a step:</span>
              {Object.entries(STEP_TYPES).map(([k, l]) => (
                <button key={k} className={small} onClick={() => setDraft((d) => ({ ...d, steps: [...d.steps, newStep(k, slots)] }))}>
                  + {l}
                </button>
              ))}
            </div>

            <section className="grid grid-cols-2 gap-3 rounded-lg border border-zinc-800 p-3 text-sm" data-testid="guardrails">
              <label className="flex items-center gap-2 text-zinc-300">
                <input
                  type="checkbox"
                  checked={opts.approval === 'each'}
                  onChange={(e) => setOpt({ approval: e.target.checked ? 'each' : 'auto' })}
                  className="accent-violet-500"
                />
                Ask me before each message
              </label>
              <label className="flex items-center gap-2 text-zinc-300">
                <input
                  type="checkbox"
                  checked={opts.stopOnRepeat !== false}
                  onChange={(e) => setOpt({ stopOnRepeat: e.target.checked })}
                  className="accent-violet-500"
                />
                Stop if an agent repeats itself
              </label>
              <label className="flex items-center gap-2 text-zinc-300">
                At most
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={opts.maxMessages ?? 20}
                  onChange={(e) => setOpt({ maxMessages: Number(e.target.value) })}
                  className="w-16 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
                  aria-label="Message limit"
                />
                messages per run
              </label>
              <label className="flex items-center gap-2 text-zinc-300">
                Wait up to
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={opts.replyTimeoutMin ?? 10}
                  onChange={(e) => setOpt({ replyTimeoutMin: Number(e.target.value) })}
                  className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
                />
                min for each reply
              </label>
            </section>

            <section className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
              <Label hint="this becomes {{input}}">What should it work on?</Label>
              <textarea className={`${inputCls} min-h-20 resize-y`} value={input} onChange={(e) => setInput(e.target.value)} aria-label="Flow input" />
              <div className="flex flex-wrap items-center gap-2">
                <button className={small} onClick={() => api.files.pick().then((f) => setFiles((cur) => [...cur, ...f]))}>
                  <Clip /> Attach files
                </button>
                {files.map((f) => (
                  <span key={f.path} className="rounded border border-zinc-700 px-2 py-0.5 text-xs text-zinc-300">
                    {f.name}
                    <button
                      className="ml-1 text-zinc-500"
                      onClick={() => setFiles((cur) => cur.filter((x) => x.path !== f.path))}
                      aria-label={`Remove ${f.name}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
                <button className={`${btn.primary} ml-auto`} onClick={run}>
                  Run flow
                </button>
              </div>
              {files.length > 0 && <p className="text-xs text-zinc-500">Files go with every message in the run.</p>}
              {msg && <p className="text-xs text-zinc-400">{msg}</p>}
            </section>
          </div>
        )}
      </main>

      <RunPanel api={api} runId={runId} slots={slots} active={activeRuns} version={version} onUseText={onUseText} onSelectRun={setRunId} />
    </div>
  );
}
