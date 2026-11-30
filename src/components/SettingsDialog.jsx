import { useEffect, useState } from 'react';
import Modal, { Field, inputCls, btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';
import SecuritySection from './SecuritySection.jsx';
import MaintenanceSection from './MaintenanceSection.jsx';
import CompanionSection from './CompanionSection.jsx';

export default function SettingsDialog({ settings, onSave, onClose }) {
  const [museUrl, setMuseUrl] = useState(settings.museUrl);
  const [composerSelector, setComposer] = useState(settings.composerSelector);
  const [sendSelector, setSend] = useState(settings.sendSelector);
  const [micEnabled, setMic] = useState(settings.micEnabled);
  const [popupMode, setPopupMode] = useState(settings.popupMode);
  const [replySelector, setReplySel] = useState(settings.replySelector);
  const [busySelector, setBusySel] = useState(settings.busySelector);
  const [fileInputSelector, setFileSel] = useState(settings.fileInputSelector);
  const [replyWaitMin, setReplyWait] = useState(settings.replyWaitMin);
  const [notifyOnDone, setNotify] = useState(settings.notifyOnDone);
  const [sleepAfterMin, setSleep] = useState(settings.sleepAfterMin);
  const [autoUpdate, setAutoUpdate] = useState(settings.autoUpdate);
  const [roleMode, setRoleMode] = useState(settings.roleMode);
  const [relayMentions, setRelay] = useState(settings.relayMentions);
  const [mentionApproval, setMentionApproval] = useState(settings.mentionApproval);
  const [mentionMaxHops, setHops] = useState(settings.mentionMaxHops);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null);
  useEffect(() => {
    window.muse.app.info().then(setInfo);
  }, []);
  const mod = navigator.platform.toLowerCase().includes('mac') ? '⌘' : 'Ctrl';

  async function save(e) {
    e?.preventDefault();
    try {
      await onSave({
        museUrl,
        composerSelector,
        sendSelector,
        micEnabled,
        popupMode,
        replySelector,
        busySelector,
        fileInputSelector,
        replyWaitMin,
        notifyOnDone,
        sleepAfterMin,
        autoUpdate,
        roleMode,
        relayMentions,
        mentionApproval,
        mentionMaxHops,
      });
      onClose();
    } catch (err) {
      setError(errMsg(err));
    }
  }

  return (
    <Modal
      title="Settings"
      onClose={onClose}
      footer={
        <div className="ml-auto flex gap-2">
          <button className={btn.ghost} onClick={onClose}>
            Cancel
          </button>
          <button className={btn.primary} onClick={save}>
            Save
          </button>
        </div>
      }
    >
      <form onSubmit={save} className="space-y-4">
        <Field label="Muse URL" hint="The page each account's profile opens to. Sign-in status is checked against this site.">
          <input className={inputCls} value={museUrl} onChange={(e) => setMuseUrl(e.target.value)} autoFocus placeholder="https://..." />
        </Field>
        <div className="space-y-3 rounded-md border border-zinc-800 p-3">
          <label className="flex items-start gap-2 text-sm text-zinc-200">
            <input type="checkbox" checked={micEnabled} onChange={(e) => setMic(e.target.checked)} className="mt-0.5 accent-violet-500" />
            <span>
              Microphone for voice chat
              <span className="block text-xs text-zinc-500">
                Only Muse's own site can use it, and never the camera. Sound always plays; mute any pane with 🔊.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-zinc-200">
            <input type="checkbox" checked={notifyOnDone} onChange={(e) => setNotify(e.target.checked)} className="mt-0.5 accent-violet-500" />
            <span>
              Notify me when an agent replies
              <span className="block text-xs text-zinc-500">A desktop notification, only while you're in another app.</span>
            </span>
          </label>
          <details className="rounded-md border border-zinc-800 px-3 py-2">
            <summary className="cursor-pointer text-sm text-zinc-300">Agents working together</summary>
            <div className="mt-3 space-y-3">
              <label className="flex items-start gap-2 text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={roleMode !== 'off'}
                  onChange={(e) => setRoleMode(e.target.checked ? 'new-chat' : 'off')}
                  className="mt-0.5 accent-violet-500"
                />
                <span>
                  Re-introduce each agent’s role in a new chat
                  <span className="block text-xs text-zinc-500">Put in front of the first message of a new conversation (and the first one each session).</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm text-zinc-200">
                <input type="checkbox" checked={relayMentions} onChange={(e) => setRelay(e.target.checked)} className="mt-0.5 accent-violet-500" />
                <span>
                  Let agents hand off with @mentions
                  <span className="block text-xs text-zinc-500">
                    A reply line like “@Boo: check these numbers” is sent to Boo, and Boo’s answer comes back. Shown in Flows.
                  </span>
                </span>
              </label>
              {relayMentions && (
                <div className="ml-6 space-y-2 text-sm text-zinc-300">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={mentionApproval} onChange={(e) => setMentionApproval(e.target.checked)} className="accent-violet-500" />
                    Ask me before each hand-off
                  </label>
                  <label className="flex items-center gap-2">
                    At most
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={mentionMaxHops}
                      onChange={(e) => setHops(Number(e.target.value))}
                      className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5"
                      aria-label="Hand-off limit"
                    />
                    hand-offs in a row
                  </label>
                </div>
              )}
            </div>
          </details>
          <Field
            label="Sleep idle panes after"
            hint="Accounts you aren't looking at are unloaded to save memory (each uses a few hundred MB). Never while working or playing audio; they reload when shown or broadcast to."
          >
            <select className={inputCls} value={sleepAfterMin} onChange={(e) => setSleep(Number(e.target.value))}>
              {[5, 10, 20, 30, 60, 120].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}
                </option>
              ))}
              <option value={0}>Never</option>
            </select>
          </Field>
          <Field
            label="Pop-up windows"
            hint="In your browser, pop-ups aren't signed in as that account, so sign-in pop-ups (like Sign in with Google) need the in-app option."
          >
            <select className={inputCls} value={popupMode} onChange={(e) => setPopupMode(e.target.value)}>
              <option value="app">In the app, as that account (recommended)</option>
              <option value="browser">In my default browser</option>
            </select>
          </Field>
        </div>
        <details className="rounded-md border border-zinc-800 px-3 py-2">
          <summary className="cursor-pointer text-sm text-zinc-300">Broadcast and replies (advanced)</summary>
          <div className="mt-3 space-y-3">
            <Field label="Chat box selector" hint="CSS selector for Muse's message box. Blank = the lowest visible text box on the page.">
              <input className={inputCls} value={composerSelector} onChange={(e) => setComposer(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Send button selector" hint="Blank = press Enter to send.">
              <input className={inputCls} value={sendSelector} onChange={(e) => setSend(e.target.value)} placeholder="press Enter" />
            </Field>
            <Field
              label="Wait for a reply up to"
              hint="How long an agent may think (or run tools) before its reply starts. A reply that comes later is still caught for 30 minutes."
            >
              <select className={inputCls} value={replyWaitMin} onChange={(e) => setReplyWait(Number(e.target.value))} aria-label="Reply wait">
                {[2, 5, 10, 20, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} minutes
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="File input selector"
              hint="Where files you attach go. Blank = the page's own upload input, then its attach button, then dropping onto the chat box."
            >
              <input className={inputCls} value={fileInputSelector} onChange={(e) => setFileSel(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Reply selector" hint="CSS selector for Muse's reply bubbles. Blank = common chat patterns, then whatever appears after your prompt.">
              <input className={inputCls} value={replySelector} onChange={(e) => setReplySel(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="“Working” selector" hint="Something only visible while Muse is generating. Blank = a visible Stop button.">
              <input className={inputCls} value={busySelector} onChange={(e) => setBusySel(e.target.value)} placeholder="auto" />
            </Field>
          </div>
        </details>
        <button type="submit" hidden />
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
      </form>
      <CompanionSection api={window.muse} />
      <SecuritySection api={window.muse} />
      <MaintenanceSection api={window.muse} autoUpdate={autoUpdate} onAutoUpdate={setAutoUpdate} />
      <details className="rounded-md border border-zinc-800 px-3 py-2">
        <summary className="cursor-pointer text-sm text-zinc-300">Keyboard shortcuts</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-zinc-400">
          {[
            ['Shift+D', 'Dashboard'],
            ['Shift+P', 'Panes'],
            ['Shift+B', 'Focus the broadcast box'],
            ['Enter', 'Send broadcast (in the box)'],
            ['Shift+N', 'Add account slot'],
            ['Shift+R', 'Refresh sign-in status'],
            ['Shift+L', 'Lock the app (when a PIN is set)'],
            [',', 'Settings'],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-mono text-zinc-300">
                {mod}+{k}
              </dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </details>
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        <p className="flex-1">
          All data stays on this computer: slot details in a local SQLite file, sign-ins in each slot's own browser profile.
          {info && ` Version ${info.version}.`}
        </p>
        <button className={btn.outline} onClick={() => window.muse.app.openDataFolder()} title={info?.dataPath}>
          Open data folder
        </button>
      </div>
    </Modal>
  );
}
