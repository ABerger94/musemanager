# Muse Manager

A local desktop app that runs several Muse accounts side by side. Each account gets its own isolated browser profile. Nothing leaves your laptop.

![Dashboard](docs/dashboard.png)

## Install (Windows)

Download the latest build (see **Building installers** below), then either:

- **`Muse-Manager-Setup-x.y.z.exe`**: installs with Start-menu and desktop shortcuts, or
- **`Muse-Manager-Portable-x.y.z.exe`**: runs without installing (it takes a few seconds to start, since it unpacks itself each time).

The app isn't code-signed yet, so Windows SmartScreen will say *"Windows protected your PC"*. Click **More info → Run anyway**. That happens once per new version.

Your accounts, sign-ins and settings live in `%APPDATA%\Muse Manager`, separate from the app. Updating or reinstalling keeps them, and they're shared with `npm start` runs.

## Run from source

```bash
npm install
npm run dev      # hot-reloading dashboard + Electron
# or
npm start        # production build, then launch
npm test         # unit tests
npm run e2e      # end-to-end: launches the real app against a fake Muse (on Linux, run under xvfb-run)
```

Requires Node 22+.

### Building installers

- **On GitHub:** Actions tab → **Build installers** → **Run workflow**. When it finishes, download `muse-manager-Windows` (Setup + Portable `.exe`) or `muse-manager-macOS` (`.dmg`) from the run's **Artifacts**. Pushing a tag like `v0.2.0` runs it too.
- **On your own machine:** `npm run dist:win` (or `dist:mac` / `dist:linux`). Output goes to `release/`.

### Keyboard shortcuts

These work even while you're typing in a Muse pane. On a Mac, use ⌘ instead of Ctrl.

| | |
|---|---|
| Ctrl+Shift+D / Ctrl+Shift+P | Dashboard / Panes |
| Ctrl+Shift+B | Jump to the broadcast box (Ctrl+Enter sends) |
| Ctrl+Shift+N | Add an account slot |
| Ctrl+Shift+R | Refresh sign-in status |
| Ctrl+, | Settings |

Press **Alt** on Windows to show the menu bar, which also has **File → Open Data Folder**. No native modules: storage uses SQLite through Electron's built-in `node:sqlite`.

![Panes and broadcast](docs/panes.png)

On first launch, open **Settings** and set your Muse URL. Then click **Sign in** on each card and log in to that account in its pane. You do this once per account; the profile remembers you.

### Panes and broadcast

- **Panes** tab: pick a 1–4 layout and choose an account for each pane. **Open** on a card docks that account in a pane; **Window** pops it out on its own. A pane you close keeps running in the background (the card shows **Running**; ✕ on that badge stops it to free memory).
- **Broadcast** box under the panes: type once, pick accounts (defaults to the visible panes; also *All signed in* / *None*), and press **Send** or Ctrl/⌘+Enter. It goes to each account in turn, the way you would: focus Muse's chat box, type, press Enter. Accounts that aren't in a pane get it too, in the background.
- Each account reports **sent** (the chat box cleared), **unconfirmed** (typed, but the box didn't clear — look at that pane), or **failed** with a reason (e.g. signed out, chat box not found).
- Team buttons in the broadcast box pick everyone on that team in one click.
- If Muse's page ever confuses the auto-detection, set the chat box / send button CSS selectors under **Settings → Broadcast (advanced)**.

### Voice and pop-ups

- **Microphone:** Muse can use the mic for voice chat. Only Muse's own site (and its subdomains) gets it; other sites and embedded frames are refused, and the camera is never granted. The first time an account uses the mic it's noted in the activity log. To turn it off for every account, untick **Settings → Microphone for voice chat**.
  - **Windows:** if voice doesn't work, check *Settings → Privacy & security → Microphone* and make sure **Let desktop apps access your microphone** is on.
  - **macOS:** the system asks once whether Muse Manager may use the microphone.
- **Speakers:** spoken replies play without needing a click first. Each pane has a **🔊** button to mute that account and shows **playing** while it's making sound, which helps when several accounts talk at once.
- **Pop-ups** open as small windows inside the app, signed in as the same account and on the same VPN route. That's what "Sign in with Google"-style pop-ups need. To send pop-ups to your normal browser instead, use **Settings → Pop-up windows** (but pop-ups there won't be signed in to that account).

### Teams

**Manage teams** (Dashboard, above the cards) creates teams like *Builders* or *Writers*. Click accounts to add them; an account can be on more than one team. Teams filter the dashboard, show as tags on cards, and appear as one-click targets in the broadcast box. You can also set an account's teams from its **Edit** dialog.

### Dashboard strip

Tiles for accounts online, running, sent today, failed today, and on VPN, plus a per-account table for today. Click an account row (or use the dropdown on **Activity**) to see just that account's activity log.

### VPN per account (off by default)

In a slot's **Edit** dialog, tick **VPN** and enter a proxy endpoint: `socks5://host:port`, `http://host:port`, or `http://user:password@host:port`. Many VPN providers (Mullvad, NordVPN, Proton, PIA, …) give you SOCKS5/HTTP endpoints for exactly this.

- Only that account's profile uses it; the rest of the app and your laptop stay on your normal connection.
- **Fails closed:** if the proxy is down, that account goes offline instead of falling back to your real IP. While the VPN is on, WebRTC (which live voice uses) is also kept from leaking it. Voice still works, but it may connect more slowly through the proxy.
- Passwords are encrypted with your OS keychain (Windows DPAPI / macOS Keychain) and never shown again. Chromium can't log in to SOCKS proxies, so a proxy that needs a password must be HTTP/HTTPS.
- **Test** shows the IP the account appears from, by asking `api.ipify.org` through that account's route.

## How it works

| Piece | Where |
|---|---|
| Account slots (name, login label, notes, color, backup flag, order) | `electron/db.cjs`, a SQLite file in the app's user-data folder |
| One browser profile per slot | `electron/profiles.cjs`. Each slot uses its own persistent Electron partition (`persist:muse-<slot id>`), with separate cookies, storage and cache. The partition is keyed by the slot's id, so renaming a slot keeps its sign-in. |
| Signed-in status | A heuristic: the slot counts as signed in if its profile holds an httpOnly cookie for the Muse site. **Refresh status** re-checks every slot. |
| Docked panes | `electron/panes.cjs`. One `WebContentsView` per account, placed over rectangles the dashboard reports. Views stay alive when hidden, so switching panes never reloads a chat. |
| Broadcast | `electron/broadcast.cjs`. Finds the lowest visible text box, types with real input events, then submits and checks that the box cleared. |
| Permissions and pop-ups | `electron/permissions.cjs`: which permissions each profile gets and which pop-ups may open. It doesn't depend on Electron, so it's unit-tested. |
| Teams | `teams` + `slot_teams` tables |
| Per-slot VPN | `electron/network.cjs`. Sets a proxy on the slot's own session before anything loads; answers proxy logins only with that slot's credentials. |
| Activity log | `activity` table: slot created, opened, signed in or out, prompt sent or failed, profile cleared. The header shows **sent today**. |
| Dashboard | React + Tailwind in `src/`, which talks to the main process only through `window.muse` (`electron/preload.cjs`) |

The app never sees or stores passwords. **Clear session** wipes a profile's cookies and storage, and deleting a slot does the same.

## Roadmap

1. ✅ Shell, account slots, per-account profiles, backup flag, notes, activity log
2. ✅ Chat panes (1–4 side by side) and broadcast to selected accounts
3. ✅ Teams, dashboard strip with per-account activity, per-slot VPN/proxy
4. ✅ Polish and packaging:
   - Windows installer and portable build, plus a Mac build
   - only one copy of the app runs at a time
   - remembers the window size and position
   - reloads a pane automatically if its page crashes
   - keyboard shortcuts
   - keeps six months of activity history
   - app icon

Ideas for later: code signing (removes the SmartScreen prompt), auto-update, and a tray icon.
