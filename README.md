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

![Panes and broadcast](docs/panes.png)

On first launch, open **Settings** and set your Muse URL. Then click **Sign in** on each card and log in to that account in its pane. You do this once per account; the profile remembers you.

### Panes and broadcast

- **Panes** tab: pick a 1–4 layout and choose an account for each pane. **Open** on a card docks that account in a pane; **Window** pops it out on its own. A pane you close keeps running in the background (the card shows **Running**; ✕ on that badge stops it to free memory).
- **Broadcast** box under the panes: type once, pick accounts (defaults to the visible panes; also *All signed in* / *None*), and press **Send** or Ctrl/⌘+Enter. It goes to each account in turn, the way you would: focus Muse's chat box, type, press Enter. Accounts that aren't in a pane get it too, in the background.
- Each account reports **sent** (the chat box cleared), **unconfirmed** (typed, but the box didn't clear — look at that pane), or **failed** with a reason (e.g. signed out, chat box not found).
- If Muse's page ever confuses the auto-detection, set the chat box / send button CSS selectors under **Settings → Broadcast (advanced)**.

## How it works

| Piece | Where |
|---|---|
| Account slots (name, login label, notes, color, backup flag, order) | `electron/db.cjs`, a SQLite file in the app's user-data folder |
| One browser profile per slot | `electron/profiles.cjs`. Each slot uses its own persistent Electron partition (`persist:muse-<slot id>`), with separate cookies, storage and cache. The partition is keyed by the slot's id, so renaming a slot keeps its sign-in. |
| Signed-in status | A heuristic: the slot counts as signed in if its profile holds an httpOnly cookie for the Muse site. **Refresh status** re-checks every slot. |
| Docked panes | `electron/panes.cjs`. One `WebContentsView` per account, placed over rectangles the dashboard reports. Views stay alive when hidden, so switching panes never reloads a chat. |
| Broadcast | `electron/broadcast.cjs`. Finds the lowest visible text box, types with real input events, then submits and checks that the box cleared. |
| Activity log | `activity` table: slot created, opened, signed in or out, prompt sent or failed, profile cleared. The header shows **sent today**. |
| Dashboard | React + Tailwind in `src/`, which talks to the main process only through `window.muse` (`electron/preload.cjs`) |

The app never sees or stores passwords. **Clear session** wipes a profile's cookies and storage, and deleting a slot does the same.

## Roadmap

1. ✅ Shell, account slots, per-account profiles, backup flag, notes, activity log
2. ✅ Chat panes (1–4 side by side) and broadcast to selected accounts
3. Teams, a stats strip (messages today, per-account log), per-slot VPN/proxy (the schema already has `vpn_enabled` and `vpn_proxy` columns)
4. Polish and packaging
