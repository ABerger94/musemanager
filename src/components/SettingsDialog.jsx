import { useState } from 'react';
import Modal, { Field, inputCls, btn } from './Modal.jsx';
import { errMsg } from '../lib/ui.js';

export default function SettingsDialog({ settings, onSave, onClose }) {
  const [museUrl, setMuseUrl] = useState(settings.museUrl);
  const [error, setError] = useState('');

  async function save(e) {
    e?.preventDefault();
    try {
      await onSave({ museUrl });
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
      <form onSubmit={save}>
        <Field label="Muse URL" hint="The page each account's profile opens to. Sign-in status is checked against this site.">
          <input className={inputCls} value={museUrl} onChange={(e) => setMuseUrl(e.target.value)} autoFocus placeholder="https://..." />
        </Field>
        {error && <p className="mt-3 text-sm text-rose-400">{error}</p>}
      </form>
      <p className="text-xs text-zinc-500">
        All data stays on this computer: slot details in a local SQLite file, sign-ins in each slot's own browser profile.
      </p>
    </Modal>
  );
}
