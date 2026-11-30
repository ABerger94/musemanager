import { useEffect, useState } from 'react';
import Modal, { btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';

const METHOD = {
  selector: 'your reply selector',
  site: 'the built-in settings for this site',
  auto: 'common chat-page patterns',
  'after-prompt': 'the text after your message (fallback)',
};

// "Check capture": what the app sees on one account's page, and one-click fixes.
export default function CaptureCheck({ api, slot, onClose }) {
  const [r, setR] = useState(null);
  const [msg, setMsg] = useState('');
  const run = async () => {
    try {
      setMsg('');
      setR(await api.panes.diagnose(slot.id));
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  useEffect(() => {
    run();
  }, [slot.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const applySelector = async (selector) => {
    await api.slots.update(slot.id, { selectors: { ...(slot.selectors ?? {}), reply: selector } });
    setMsg(`Now reading ${slot.name}'s replies with ${selector}.`);
    await run();
  };
  const copy = () => navigator.clipboard.writeText(JSON.stringify(r, null, 2)).then(() => setMsg('Report copied. Paste it to Claude.'));

  const p = r?.probe;
  return (
    <Modal
      title={`Check capture: ${slot.name}`}
      onClose={onClose}
      footer={
        <>
          <button className={btn.ghost} onClick={copy} disabled={!r}>
            Copy report
          </button>
          <button className={btn.outline} onClick={run}>
            Check again
          </button>
          <button className={`${btn.primary} ml-auto`} onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {!r ? (
        <p className="text-sm text-zinc-500">Looking at the page…</p>
      ) : !r.open ? (
        <p className="text-sm text-zinc-400">This account isn’t open in a pane or window. Open it, then check again.</p>
      ) : (
        <div className="space-y-3 text-sm" data-testid="capture-check">
          <ul className="space-y-1">
            <li>Chat box: {r.hints?.chatBox ? <span className="text-emerald-300">found</span> : <span className="text-rose-300">not found</span>}</li>
            <li>
              Attach files:{' '}
              {r.hints?.attach?.fileInputs > 0 ? (
                <span className="text-emerald-300">
                  ready ({r.hints.attach.fileInputs} file input{r.hints.attach.fileInputs > 1 ? 's' : ''})
                </span>
              ) : r.hints?.attach?.button ? (
                <span className="text-emerald-300">ready (button “{r.hints.attach.button}”)</span>
              ) : (
                <span className="text-amber-300">no upload control found — drag-drop only</span>
              )}
            </li>
            <li>
              Reply:{' '}
              {p?.reply ? (
                <span className="text-emerald-300">found via {METHOD[p.method] ?? p.method}</span>
              ) : (
                <span className="text-amber-300">{p?.error ? `can’t read the page (${p.error})` : 'nothing found'}</span>
              )}
              {p?.count > 0 && <span className="text-zinc-500"> · {p.count} reply bubbles on the page</span>}
            </li>
            <li>
              Still writing right now: {p?.busy ? 'yes' : 'no'}{' '}
              <span className="text-zinc-500">({r.selectors.busy ? `using ${r.selectors.busy}` : 'looking for a Stop button'})</span>
            </li>
            <li className="text-zinc-500">
              Status: {r.state}
              {r.watchingLateReply && ' · still watching for a late reply'}
              {r.lastBroadcast && ` · last broadcast: ${r.lastBroadcast.hasReply ? 'reply saved' : r.lastBroadcast.status.replace('_', ' ')}`}
            </li>
          </ul>
          {p?.reply && (
            <div>
              <p className="mb-1 text-xs font-medium text-zinc-400">What would be saved as the reply:</p>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-zinc-800 bg-zinc-950 p-2 text-xs text-zinc-200">
                {p.reply}
              </pre>
            </div>
          )}
          {r.hints?.candidates?.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-zinc-400">
                Repeated, message-like parts of this page. If one of them is {slot.name}’s replies, click Use:
              </p>
              <ul className="space-y-1">
                {r.hints.candidates.map((c) => (
                  <li key={c.selector} className="flex items-start gap-2 rounded-md border border-zinc-800 px-2 py-1.5">
                    <span className="min-w-0 flex-1">
                      <code className="break-all text-xs text-violet-300">{c.selector}</code>
                      <span className="text-xs text-zinc-500"> ×{c.count}</span>
                      <span className="block truncate text-xs text-zinc-400" title={c.sample}>
                        “{c.sample}”
                      </span>
                    </span>
                    <button className={btn.outline} onClick={() => applySelector(c.selector)}>
                      Use
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {r.log?.length > 0 && (
            <details>
              <summary className="cursor-pointer text-xs text-zinc-400">Recent capture events</summary>
              <ul className="mt-1 max-h-32 overflow-auto font-mono text-[11px] text-zinc-500">
                {r.log
                  .slice()
                  .reverse()
                  .map((e, i) => (
                    <li key={i}>
                      {new Date(e.at).toLocaleTimeString()} {e.what}
                      {e.method !== undefined && ` · ${e.method ?? 'no method'}`}
                      {e.replyLength !== undefined && ` · ${e.replyLength} chars`}
                      {e.busy !== undefined && ` · busy ${e.busy}`}
                    </li>
                  ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {msg && <p className="text-xs text-zinc-400">{msg}</p>}
    </Modal>
  );
}
