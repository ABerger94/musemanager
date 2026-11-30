import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { btn } from './Modal.jsx';
import { errMsg, timeAgo } from '../lib/ui.js';

// A QR code drawn as an SVG path (black on white so phone cameras read it reliably).
function QR({ text }) {
  const { size, d } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let path = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c + 4},${r + 4}h1v1h-1z`;
    return { size: n + 8, d: path };
  }, [text]);
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="h-52 w-52 rounded-lg" shapeRendering="crispEdges" role="img" aria-label="Pairing QR code">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

const STATUS = {
  off: 'Off',
  listening: 'On',
  'no-tailscale': 'Waiting for Tailscale',
  error: 'Problem',
};

// Settings → Phone companion: on/off (the off switch also revokes every phone),
// pairing with a single-use 5-minute code, and the list of paired devices.
export default function CompanionSection({ api }) {
  const [st, setSt] = useState(null);
  const [pairing, setPairing] = useState(null); // { url, expiresAt }
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState('');

  const refresh = () => api.companion.state().then(setSt);
  useEffect(() => {
    refresh();
    const t = setInterval(() => {
      setNow(Date.now());
      refresh();
    }, 1000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A pairing link is gone once used, replaced, cancelled or expired
  useEffect(() => {
    if (pairing && (now > pairing.expiresAt || (st && !st.pairingPending))) setPairing(null);
  }, [now, st?.pairingPending]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = (fn) => async () => {
    try {
      setMsg('');
      await fn();
      await refresh();
    } catch (e) {
      setMsg(errMsg(e));
    }
  };
  if (!st) return null;
  const left = pairing ? Math.max(0, Math.round((pairing.expiresAt - now) / 1000)) : 0;
  const active = st.devices.filter((d) => !d.revokedAt);
  const revoked = st.devices.filter((d) => d.revokedAt);

  return (
    <details className="rounded-md border border-zinc-800 px-3 py-2" open={st.enabled || undefined}>
      <summary className="cursor-pointer text-sm text-zinc-300">
        Phone companion <span className={st.enabled ? 'text-emerald-300' : 'text-zinc-500'}>· {STATUS[st.status.state] ?? st.status.state}</span>
      </summary>
      <div className="mt-3 space-y-3 text-sm">
        <p className="text-xs text-zinc-500">
          Use your phone as a remote: send broadcasts, read replies, run, stop and approve flows. The phone talks to this computer over Tailscale only; your
          Muse sign-ins never leave here.
        </p>
        <label className="flex items-center gap-2 text-zinc-200">
          <input
            type="checkbox"
            checked={st.enabled}
            aria-label="Phone companion"
            onChange={act(async () => {
              if (!(await api.companion.setEnabled(!st.enabled)).enabled) setPairing(null);
            })}
            className="accent-violet-500"
          />
          Phone companion
        </label>
        {st.enabled && (
          <p className="text-xs" data-testid="companion-status">
            {st.status.state === 'listening' && (
              <span className="text-zinc-400">
                Listening on <code className="text-zinc-200">{st.status.url}</code> (Tailscale only)
              </span>
            )}
            {st.status.state === 'no-tailscale' && (
              <span className="text-amber-300">Tailscale isn’t running on this computer. The companion starts by itself when it is.</span>
            )}
            {st.status.state === 'error' && <span className="text-rose-300">{st.status.error}</span>}
          </p>
        )}
        {st.enabled && (
          <div className="space-y-2 rounded-md border border-zinc-800 p-3">
            <label className="flex items-start gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={st.https}
                aria-label="Use HTTPS"
                onChange={act(() => api.companion.setHttps(!st.https))}
                className="mt-0.5 accent-violet-500"
              />
              <span>
                Use HTTPS (Tailscale certificate)
                <span className="block text-xs text-zinc-500">
                  Removes Safari’s “Not Secure”, lets the page open on the phone even when the laptop can’t be reached, and is needed for phone notifications.
                  Needs HTTPS Certificates turned on in the Tailscale admin console (DNS page). Phones paired before switching need pairing again from the new
                  address.
                </span>
              </span>
            </label>
            {st.https && st.status.https && (
              <p className="text-xs text-emerald-300" data-testid="https-status">
                Secure address <code>{st.status.url}</code> · certificate good until {new Date(st.status.validTo).toLocaleDateString()}
                {st.status.warning && <span className="block text-amber-300">{st.status.warning}</span>}
              </p>
            )}
            {st.https && st.status.state === 'listening' && !st.status.https && (
              <p className="text-xs text-amber-300" data-testid="https-status">
                Still using http: {st.status.httpsError || 'no certificate yet'}
              </p>
            )}
            <label className="flex items-start gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={st.pushPreview}
                aria-label="Reply text in notifications"
                onChange={act(() => api.companion.setPreview(!st.pushPreview))}
                className="mt-0.5 accent-violet-500"
              />
              <span>
                Show reply text in phone notifications
                <span className="block text-xs text-zinc-500">
                  Off: notifications only say who replied. Either way they are encrypted end to end; the push service can’t read them.
                </span>
              </span>
            </label>
          </div>
        )}
        {!st.enabled && st.devices.length > 0 && (
          <p className="text-xs text-zinc-500">Turning it off revoked every paired phone; turn it on and pair again to use one.</p>
        )}

        {st.enabled && st.status.state === 'listening' && (
          <div className="rounded-md border border-zinc-800 p-3">
            {pairing ? (
              <div className="flex flex-col items-center gap-2 text-center" data-testid="pairing">
                <QR text={pairing.url} />
                <p className="text-xs text-zinc-400">
                  Scan with your phone’s camera (Tailscale on). Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} more.
                </p>
                <code className="break-all text-[11px] text-zinc-500" data-testid="pair-url">
                  {pairing.url}
                </code>
                <button className={btn.ghost} onClick={act(async () => (await api.companion.cancelPair(), setPairing(null)))}>
                  Cancel
                </button>
              </div>
            ) : (
              <button className={btn.outline} onClick={act(async () => setPairing(await api.companion.pair()))}>
                Pair a phone
              </button>
            )}
          </div>
        )}

        {st.devices.length > 0 && (
          <ul className="space-y-1" data-testid="devices">
            {active.map((d) => (
              <li key={d.id} className="flex items-center gap-2 rounded-md border border-zinc-800 px-3 py-2">
                <span className="min-w-0 flex-1">
                  📱 {d.label} {d.push && <span title="Notifications on">🔔</span>}
                  <span className="block text-xs text-zinc-500">
                    paired {timeAgo(d.createdAt, now)} · last seen {d.lastSeen ? timeAgo(d.lastSeen, now) : 'never'}
                  </span>
                </span>
                <label
                  className="flex items-center gap-1.5 text-xs text-zinc-300"
                  title="Trusted devices write shared memory directly; untrusted ones can only propose."
                >
                  <input
                    type="checkbox"
                    checked={d.trusted !== false}
                    onChange={act(() => api.companion.setTrusted(d.id, d.trusted === false))}
                    className="accent-violet-500"
                  />
                  Memory writes
                </label>
                <button className={btn.danger} onClick={act(() => api.companion.revoke(d.id))}>
                  Revoke
                </button>
              </li>
            ))}
            {revoked.map((d) => (
              <li key={d.id} className="flex items-center gap-2 px-3 py-1 text-xs text-zinc-500">
                <span className="flex-1 line-through">📱 {d.label}</span>
                revoked {timeAgo(d.revokedAt, now)}
              </li>
            ))}
            {revoked.length > 0 && (
              <li>
                <button className="text-xs text-zinc-500 hover:text-zinc-300" onClick={act(() => api.companion.forgetRevoked())}>
                  Clear revoked
                </button>
              </li>
            )}
          </ul>
        )}
        {msg && <p className="text-xs text-rose-300">{msg}</p>}
      </div>
    </details>
  );
}
