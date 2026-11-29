# Muse Manager

A local desktop app that runs several Muse accounts side by side. Each account gets its own isolated browser profile. Nothing leaves your laptop.

![Dashboard](docs/dashboard.png)

## Run it

```bash
npm install
npm run dev      # hot-reloading dashboard + Electron
# or
npm start        # production build, then launch
npm test         # database tests
```

Requires Node 22+. No native modules: storage uses SQLite through Electron's built-in `node:sqlite`.

On first launch, open **Settings** and set your Muse URL. Then click **Sign in** on each card and log in to that account inside its own window. You do this once per account; the profile remembers you.

## How it works

| Piece | Where |
|---|---|
| Account slots (name, login label, notes, color, backup flag, order) | `electron/db.cjs`, a SQLite file in the app's user-data folder |
| One browser profile per slot | `electron/profiles.cjs`. Each slot uses its own persistent Electron partition (`persist:muse-<slot id>`), with separate cookies, storage and cache. The partition is keyed by the slot's id, so renaming a slot keeps its sign-in. |
| Signed-in status | A heuristic: the slot counts as signed in if its profile holds an httpOnly cookie for the Muse site. **Refresh status** re-checks every slot. |
| Activity log | `activity` table: slot created, Muse opened, signed in or out, profile cleared |
| Dashboard | React + Tailwind in `src/`, which talks to the main process only through `window.muse` (`electron/preload.cjs`) |

The app never sees or stores passwords. **Clear session** wipes a profile's cookies and storage, and deleting a slot does the same.

## Roadmap

1. ✅ Shell, account slots, per-account profiles, backup flag, notes, activity log
2. Chat panes: two to four profiles docked side by side in the main window, plus a broadcast box
3. Teams, a stats strip (messages today, per-account log), per-slot VPN/proxy (the schema already has `vpn_enabled` and `vpn_proxy` columns)
4. Polish and packaging
