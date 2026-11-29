import { useState } from 'react';
import Modal, { Field, inputCls, btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';

export default function SettingsDialog({ settings, onSave, onClose }) {
  const [museUrl, setMuseUrl] = useState(settings.museUrl);
  const [composerSelector, setComposer] = useState(settings.composerSelector);
  const [sendSelector, setSend] = useState(settings.sendSelector);
  const [error, setError] = useState('');

  async function save(e) {
    e?.preventDefault();
    try {
      await onSave({ museUrl, composerSelector, sendSelector });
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
        <details className="rounded-md border border-zinc-800 px-3 py-2">
          <summary className="cursor-pointer text-sm text-zinc-300">Broadcast (advanced)</summary>
          <div className="mt-3 space-y-3">
            <Field label="Chat box selector" hint="CSS selector for Muse's message box. Blank = the lowest visible text box on the page.">
              <input className={inputCls} value={composerSelector} onChange={(e) => setComposer(e.target.value)} placeholder="auto" />
            </Field>
            <Field label="Send button selector" hint="Blank = press Enter to send.">
              <input className={inputCls} value={sendSelector} onChange={(e) => setSend(e.target.value)} placeholder="press Enter" />
            </Field>
          </div>
        </details>
        <button type="submit" hidden />
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
      </form>
      <p className="text-xs text-zinc-500">
        All data stays on this computer: slot details in a local SQLite file, sign-ins in each slot's own browser profile.
      </p>
    </Modal>
  );
}
