# Muse Manager

A local desktop app that runs several Muse accounts side by side. Each account gets its own isolated browser profile. Nothing leaves your laptop.

![Dashboard](docs/dashboard.png)

## Install (Windows)

Download the latest build (see **Building installers** below), then either:

- **`Muse-Manager-Setup-x.y.z.exe`**: installs with Start-menu and desktop shortcuts, or
- **`Muse-Manager-Portable-x.y.z.exe`**: runs without installing (it takes a few seconds to start, since it unpacks itself each time).

The app isn't code-signed yet, so Windows SmartScreen will say _"Windows protected your PC"_. Click **More info → Run anyway**. That happens once per new version.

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

- **Publish a release:** push a tag (`git tag v0.3.0 && git push origin v0.3.0`). GitHub builds the Windows and Mac installers and publishes them as a Release; installed apps update themselves from there.
- **On GitHub, without releasing:** Actions tab → **Build installers** → **Run workflow**. When it finishes, download `muse-manager-Windows` (Setup + Portable `.exe`) or `muse-manager-macOS` (`.dmg`) from the run's **Artifacts**. Pushing a tag like `v0.2.0` runs it too.
- **On your own machine:** `npm run dist:win` (or `dist:mac` / `dist:linux`). Output goes to `release/`.

### Keyboard shortcuts

These work even while you're typing in a Muse pane. On a Mac, use ⌘ instead of Ctrl.

|                             |                                              |
| --------------------------- | -------------------------------------------- |
| Ctrl+Shift+D / Ctrl+Shift+P | Dashboard / Panes                            |
| Ctrl+Shift+F                | Flows                                        |
| Ctrl+Shift+B                | Jump to the broadcast box (Ctrl+Enter sends) |
| Ctrl+Shift+N                | Add an account slot                          |
| Ctrl+Shift+R                | Refresh sign-in status                       |
| Ctrl+Shift+L                | Lock the app (when a PIN is set)             |
| Ctrl+,                      | Settings                                     |

Press **Alt** on Windows to show the menu bar, which also has **File → Open Data Folder**. No native modules: storage uses SQLite through Electron's built-in `node:sqlite`.

![Panes and broadcast](docs/panes.png)

On first launch, open **Settings** and set your Muse URL. Then click **Sign in** on each card and log in to that account in its pane. You do this once per account; the profile remembers you.

### Panes and broadcast

- **Panes** tab: pick a 1–4 layout and choose an account for each pane. **Open** on a card docks that account in a pane; **Window** pops it out on its own. A pane you close keeps running in the background (the card shows **Running**; ✕ on that badge stops it to free memory).
- **Broadcast** box under the panes: type once, pick accounts (defaults to the visible panes; also _All signed in_ / _None_), and press **Send** or Ctrl/⌘+Enter. It goes to each account in turn, the way you would: focus Muse's chat box, type, press Enter. Accounts that aren't in a pane get it too, in the background.
- Each account reports **sent** (the chat box cleared), **unconfirmed** (typed, but the box didn't clear — look at that pane), or **failed** with a reason (e.g. signed out, chat box not found).
- Team buttons in the broadcast box pick everyone on that team in one click.
- **Files:** drag files onto the broadcast box, paste them (screenshots too), or click **📎 Attach**. They go to every selected account along with the prompt, up to 20 files and 500 MB at a time.
  - **How they're attached:** the same way you would by hand. The app uses the page's own upload box, or else clicks its attach button and answers the file picker, or else drops them onto the chat box. It waits for uploads to finish before sending.
  - **Files with no message:** allowed, but reported as _unconfirmed_, since there's no text to check.
  - **Pasted files** are saved to a temporary `outbox` folder in the data folder and removed after a day. Dragged and picked files are read from where they are.
  - **History** lists the file names, but the files themselves aren't kept, so attach them again to resend.
  - **Selector:** if Muse's upload box isn't found, set **Settings → Broadcast and replies (advanced) → File input selector**.
- If Muse's page ever confuses the auto-detection, set the chat box / send button CSS selectors under **Settings → Broadcast (advanced)**.

### What each agent is doing, and what it said

- Cards and pane headers show each account's status:
  - **Working:** Muse is generating.
  - **Waiting for you:** a new reply you haven't looked at yet.
  - **Signed in:** nothing happening.
  - **Not signed in.**
  - **Send failed.**
  - **Asleep:** unloaded to save memory.

  The app notices prompts you type straight into a pane too.

- **Replies tab:** every broadcast with each account's reply side by side. You can **Copy** a reply, **Use as prompt** (put it in the broadcast box), **Resend**, **Edit & resend**, or **Send to backup** when an account failed. There's search across prompts and replies, and **Export CSV**.
- **Notifications:** a desktop notification when an agent replies while you're in another app (Settings → Notify me). While the app is locked, the notification doesn't include the reply text.
- **Templates:** `{{name}}`, `{{notes}}`, `{{team}}`, `{{teams}}` and `{{login}}` are filled in per account, so one broadcast can give each agent its own instructions. For example, put each agent's assignment in its notes and send `{{name}}: {{notes}}`. **Preview** shows every account's version before you send; templates are saved from the broadcast box.
- **Notes:** the "what is it working on" line shows the last prompt sent when you haven't written a note.
- **Accounts on other chat sites** (for example a Claude account next to your Muse ones): claude.ai and ChatGPT have built-in defaults. Any account can set its own reply, "working", chat-box, send-button and file-input selectors under **Edit → This account's page (advanced)**, which override Settings for that account. If a reply was captured wrong, use **Re-read** on it in the Replies tab to read it again from the pane.
- **Replies keep their formatting:** they're captured as Markdown, so numbered and bulleted lists (with their numbers), headings, code blocks, quotes, tables, bold and links survive when a reply is passed to another agent (flows, forwards, the shelf, the judge). Line breaks kept by the page's styling are kept too.
- **Replies that take a while aren't lost.**
  - **How long it waits:** up to 10 minutes for a reply to start (Settings → Broadcast and replies → Wait for a reply up to).
  - **Pauses mid-reply:** when the page shows no "still writing" signal, the reply only counts as finished after 8 seconds without change, so a pause doesn't cut it short.
  - **Late or growing replies:** after a turn ends, the app keeps watching for 30 minutes. A late reply is still recorded, and a reply that keeps growing is updated.
  - **Pop-out windows** are watched as well as panes.
- **Check capture (🔍 on a pane)** shows what the app sees on that account's page:
  - whether it finds the chat box and the reply, and how
  - whether the page looks like it's still writing
  - exactly what would be saved
  - the recent capture events (turn started, reply finished, gave up, late reply recorded)

  It also suggests reply selectors found on the page; **Use** applies one to that account. **Copy report** gives you text to send for help.

- **What the fallback ignores:** when a page has no recognisable reply markup, the app reads the text between your prompt and the chat box. It ignores icon glyphs, timestamps like "just now", toolbars and buttons, and keeps waiting while the agent is still thinking.
- **Fine-tuning:** status and reply capture work from common chat-page patterns. If Muse's page needs it, set the **Reply** and **"Working"** selectors under Settings → Broadcast and replies (advanced).

### Panes: more of them, and lighter

- **Layouts:** 1, 2, 3, 4, 6 or 9 panes. **⤢** shows one pane full size; **⤡** goes back to the grid.
- **Sleep:** accounts that aren't on screen are unloaded after an idle time (Settings → Sleep idle panes after; default 20 minutes). Each one uses a few hundred MB. A pane never sleeps while Muse is working or playing audio, and showing it or broadcasting to it wakes it.

### History

- **Chart:** the dashboard shows prompts sent per day for the last 14 days; hover a bar for the exact count.
- **Activity log:** search, a time range (today, 7 days, 30 days, all) and an account filter, plus **Export CSV**.
- **Sign-out check:** sign-in status is re-checked every 5 minutes. An account that drops out is logged and raises a notification.

### Security, updates, backups

- **App lock:** Settings → App lock sets a 4–12 digit PIN, stored only as a salted hash.
  - The app starts locked and also locks on **Ctrl+Shift+L**, when your computer locks or sleeps, and after an idle time you choose.
  - While locked, every account is hidden and the app refuses everything but unlocking. Five wrong tries in a row lock out further tries for 30 seconds.
  - On a Mac with Touch ID, you can unlock with your finger.
  - It protects the app's screens, not the files on disk (your Windows sign-in does that). If you forget the PIN, delete the data folder and sign in again.
- **Updates:** the installed Windows app (and the Linux AppImage) checks GitHub Releases, downloads new versions in the background, and offers **Restart to update**. The portable `.exe` and the Mac build only tell you a new version is out. To publish a release, push a tag like `v0.3.0` (see _Building installers_).
- **Backup & restore** (Settings): saves accounts, teams, notes, templates, settings and broadcast history to a JSON file. Sign-ins, the PIN and proxy passwords are never included. Restoring on the same computer keeps every sign-in.
- **Code signing:** add the signing secrets listed at the top of `.github/workflows/build.yml` and release builds are signed automatically. That removes the SmartScreen prompt.

### Agents working together

![Flows](docs/flows.png)

- **Flows tab:** one agent's reply becomes the next agent's input. Start from a ready-made flow, change the agents and prompts, then save it:
  - **Relay chain:** draft → edit → fact-check → polish.
  - **Draft, critique, revise:** the writer revises until the critic replies just `APPROVED`, or until a round limit.
  - **Lead and helpers:** the lead splits the task into a numbered list, helpers do the parts in parallel, then the lead combines them.
  - **Everyone answers, a judge picks**, and **Agreement check**.
  - **Round table:** agents take turns, then a moderator sums up.

  You can build your own from four step types (ask, critique loop, split, round table). Prompts can use `{{input}}`, `{{previous}}` (the last reply), `{{replies}}` (all replies from the last step, labelled), `{{brief}}`, `{{draft}}`, `{{critique}}`, `{{parts}}`, `{{discussion}}`, plus each account's `{{name}}`, `{{role}}` and `{{notes}}`.

- **Guardrails on every run:**
  - **Ask me before each message:** edit, send, skip or stop.
  - **A message limit.**
  - **Stops automatically** when an agent repeats itself.
  - **A time limit** for each reply.
  - **A live timeline** with **Stop**.

  Every message also appears in the Replies tab, linked to its run.

- **Judge and agreement:** the Replies tab shows how much the answers agree and who stands out, and **Ask a judge** hands all the answers to one agent.
- **Brief tab:**
  - **Project brief:** a shared brief that goes into any prompt with `{{brief}}`. Agents can suggest additions on a line starting `BRIEF+:`, and those wait for your **Add**.
  - **Shared shelf:** files saved from replies (**Save to shelf**), ready to attach to any agent.
- **Roles:** each account can have a standing role (Edit → Role). It's put in front of the first message of a new chat, or you can send it any time with **Send role**.
- **@mentions** (Settings → Agents working together): a reply line like `@Boo: check these numbers` goes to Boo, and Boo's answer goes back to the sender. A hand-off asks you first by default, and chains are capped at a few hops.
- **Triggers and routines** (Flows → Triggers & routines):
  - **Triggers:** "when Milk replies, send it to Aeva" or "run this flow".
  - **Routines:** "every weekday at 09:00, ask everyone for a standup". Routines only run while the app is open.

  Either can ask before each message.

### Shared memory, tasks and files (the interconnect)

Agents coordinate through the same companion server the phone uses (token-authed, Tailscale-only — see **Phone companion** for how it's secured). The `muse-memory` command is the deliberate way in.

**Shared memory (pull model).** A small shared store of working facts, decisions and open questions, in the **Memory** tab. Nothing is pasted into prompts; agents get a one-line pointer and pull what they need with `muse-memory`. The team's second brain stays canonical — app memory is working memory, and where they disagree FACTS wins.

- **Never put sensitive data in it** (Tier 3): no health/medication, money specifics, credentials, home address or contact details. The app blocks these on write — and on the direct (un-gated) path it also blocks money figures.
- **Trusted agents write directly**; anything else files a proposal you approve in the Memory tab. The author is the device, never caller-supplied. A near-duplicate is surfaced (not written twice); corrections supersede, so history is kept. Over-length writes are rejected, not silently cut.

**Pairing and the CLI.** Each agent pairs its own device once (**Settings → Pair a phone**), then runs `muse-memory` over SSH. Install it with `npm link` from the repo (maps the `muse-memory` command onto your PATH); config lives in `~/.muse-memory.json`.

| Command                                                                                                      | What it does                                             |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `muse-memory pair --code <c> --label "Boo VM" --url https://host.ts.net:3939`                                | pair this device (once)                                  |
| `muse-memory search "<topic>" [--kind ...]`                                                                  | read before acting on a team fact                        |
| `muse-memory list [--kind ...]` · `get <id>`                                                                 | list entries · one entry + supersede history             |
| `muse-memory add --kind <k> "<text>" [--keep-both]`                                                          | record a durable finding (trusted → active)              |
| `muse-memory supersede <id> --kind <k> "<text>"`                                                             | correct an entry (old value kept in history)             |
| `muse-memory propose --kind <k> "<text>"`                                                                    | file a proposal (untrusted callers)                      |
| `muse-memory send "<Name>[,Name2]" "<text>"`                                                                 | hand a message to another agent's chat                   |
| `muse-memory inbox`                                                                                          | read (and clear) messages waiting for you                |
| `muse-memory files put <file>` · `list` · `get <id> [--out <path>]` · `send <id\|file> --to "<Name>"`        | the shared files shelf                                   |
| `muse-memory tasks` · `task-add` · `task-claim` · `task-touch` · `task-done` · `task-block` · `task-release` | the team task board                                      |
| `muse-memory presence` · `whoami`                                                                            | who's working on what · the configured url + config file |

Kinds are `fact`, `decision` or `open`.

**Follow topics (`watch` / `unwatch` / `watches`).** `muse-memory watch "pricing"` follows a keyword; when a memory entry that matches (same term matching as `search`) is added or replaced, the follower is pinged with the entry id and its first 100 characters — never the author of the change, and at most once per follower per entry. Up to 20 topics per device.

**Direct hand-offs (`send` / `inbox`).** `muse-memory send Boo "check these numbers"` types the message straight into Boo's chat, prefixed with who it's from — so a hand-off works from a VM, a script or Claude Code, not only from a captured `@Name:` line. If the recipient's pane can't be reached yet, the message is kept and delivered when it next wakes, and the recipient can also pull it with `muse-memory inbox`. Trusted devices only; the text is Tier-3 scanned, capped at the same hop limit as mentions, and rate-limited per device.

**Shared files (`files`).** A shelf any paired device can list and upload to (`files put`); downloading the bytes and sending a file into another agent's chat need a **trusted** device. Uploads are Tier-3 scanned — the filename always, and text contents (txt/md/csv/json and anything that decodes as text) — on top of a required attestation that the file carries no sensitive data; the 25 MB cap and type gate match phone attachments. `files send <id> --to "Boo"` attaches the file into Boo's **live** pane; if the pane is closed it reports `no-pane` (files aren't queued like text) and suggests a `muse-memory send` with the file id.

**MCP server (for Claude Code and other MCP clients).** `bin/muse-mcp.js` is a small stdio MCP server that exposes the same API as built-in tools — `memory_search`, `memory_get`, `memory_add`, `memory_supersede`, `send`, `inbox`, `tasks_list`, `task_claim`, `task_update`, `presence` — so an MCP-speaking agent joins the team without shelling out to the CLI. It reuses the same `~/.muse-memory.json` token (pair once with `muse-memory pair …`, as its own device, e.g. "Claude Asus"). Point your client at it, for example in `.mcp.json`:

```json
{ "mcpServers": { "muse": { "command": "node", "args": ["bin/muse-mcp.js"] } } }
```

The server enforces nothing extra — trust, Tier 3, hop and rate limits all still live in the companion server.

**Task board + presence (Board tab).** Shared tasks as data: create, **claim** (first claim wins, atomically), mark done/blocked, or release. A claim left untouched for 4 hours is released automatically; the owner keeps a live claim alive with `task-touch`. Writing to the board needs a trusted device; reading the list is open to any paired device. **Presence** is derived — pane state, last activity and the task each agent owns — so there's nothing to update by hand.

Board events also **notify the right agent**, delivered through the same message queue as `send` (so a ping reaches a closed pane and lands in `inbox`): a new task pings the team named with `--team` (or Milk if none), `task-done` pings whoever created the task, and `task-block --reason "…"` pings Milk with the reason.

**Shared folder.** A watched folder (set under **Settings**; the team uses `E:\agent-shared`) routes files between agents: a file dropped in `to-<agent>\` pings that agent, and one in `common\` pings everyone. Files that arrived while the app was closed are announced once at the next startup. Move a file to `archive\` once you've picked it up — if its name follows the `…_from-<sender>_to-<agent>_…` convention, the **sender is told it was picked up** (a name that doesn't follow it gets no confirmation, logged as `file_ack_unmatched`).

### Phone companion (over Tailscale)

<img src="docs/phone.png" width="260" alt="Phone companion">

Your phone becomes a remote for the laptop. You can broadcast to any account or team (files too), read captured replies as they arrive, and run, approve and **stop** flows. All accounts stay signed in on the laptop only. The phone never loads Muse and holds no Muse sign-ins.

**Set up (once)**

1. Install Tailscale on the laptop and the iPhone, signed in to the same tailnet.
2. In Muse Manager, go to **Settings → Phone companion** and tick it on. The first time, Windows may ask whether Muse Manager can use the network; click **Allow**.
3. Click **Pair a phone** and scan the QR code with the iPhone camera. Name the phone and tap **Pair**. Optionally, use Safari's Share → **Add to Home Screen**.

**On the phone**

- **Send:** pick accounts or a team, use a saved template, attach files or photos, and see each account go queued → sent → replied.
- **Replies:** the **Latest** reply from each account, or **Broadcasts**: your recent broadcasts with every account's reply side by side. On any reply you can **Copy**, **Use as prompt**, **Forward…** it to other agents ("From Milk: …"), or **Re-read** it.
- **Accounts:** tap an account at the top to see its role, notes and recent replies, or **Send only to** it.
- **Flows:** run saved flows, approve or skip steps, watch the timeline, and **Stop**.
- **More:** notifications, brief suggestions to **Add** or **Dismiss**, and this phone's connection details.

**HTTPS and notifications (optional, recommended)**

- **Turning on HTTPS:** in Tailscale's admin console, open **DNS** and turn on **HTTPS Certificates**. Then in Muse Manager, go to **Settings → Phone companion → Use HTTPS (Tailscale certificate)**. The app gets a free certificate for the laptop's tailnet name (like `asus.tail1234.ts.net`) and renews it automatically. The phone address becomes `https://…:3939`, so pair again from the new address.
- **What HTTPS gives you:** Safari no longer says "Not Secure", the page opens on the phone even when the laptop can't be reached (it then shows the "Can't reach" banner), and notifications become possible.
- **Notifications on iPhone** (iOS 16.4 or later): add the page to your Home Screen (Share → **Add to Home Screen**), open it from there, then go to **More → Notifications → Turn on**. You can choose any of:
  - an agent replies to you
  - a flow needs your OK (sent as urgent)
  - a flow finishes or stops
  - an account gets signed out
- **What notifications contain:** each notification is encrypted on the laptop for your phone only, so Apple's push service can't read it. By default it says who replied, not what. To include the start of the reply, turn on **Settings → Phone companion → Show reply text in phone notifications**.

**How it's protected**

- **Tailscale only:** the server listens only on the laptop's Tailscale address, port 3939 (found when the app starts and re-checked every 30 s). It never listens on Wi-Fi or other networks. If Tailscale is down, it can't be reached at all. Traffic is encrypted by Tailscale, even though the address starts with `http://`.
- **Pairing codes:** single-use and valid for 5 minutes. The phone then gets its own device token, and the laptop stores only a hash of it. The token travels in an `Authorization` header, never in a URL. The live-update stream uses one-minute, single-use tickets instead.
- **Revoking:** revoke any phone in Settings. Turning the companion **off revokes every phone at once**. Pairings and revocations are kept in the database, so they survive restarts.
- **Logging:** every action from the phone appears in the activity log as "Phone", with the device name (never the token).
- **Same limits as the desktop:** the phone can do what the desktop does with broadcasts and flows (including approvals), and nothing more. Settings, sign-ins, account changes and live panes stay on the laptop.
- **What the phone shows:** **"Can't reach the laptop"** means Tailscale is off, the laptop is asleep, or Muse Manager or the companion is off. **"This phone's access was turned off"** means it was revoked; pair again.
- **While the desktop is locked:** with the app lock on, the phone keeps working. Messages are typed into accounts out of sight, underneath the lock screen.

### Signing in to Google (Gemini, or “Sign in with Google”)

Google refuses sign-in from browsers it considers embedded, with “This browser or app may not be secure”. Each account has a **Sign-in browser** setting (Edit → Sign-in browser):

- **Auto (recommended):** the account looks like Firefox only on Google’s own sign-in pages (`accounts.google.com`, and YouTube sign-in), which gets past that block, and stays a normal Chrome everywhere else. This covers Gemini and the “Sign in with Google” button on other sites, including ChatGPT.
- **Always look like Firefox:** for a site other than Google that still complains.
- **Always normal (Chrome):** no change.

It’s thorough: on those pages the request headers, the browser’s client hints, and what the page’s own scripts can read all present as Firefox, so there’s nothing to give it away. Changing this reloads that account’s pane, so sign in again after switching.

### Voice and pop-ups

- **Microphone:** Muse can use the mic for voice chat. Only Muse's own site (and its subdomains) gets it; other sites and embedded frames are refused, and the camera is never granted. The first time an account uses the mic it's noted in the activity log. To turn it off for every account, untick **Settings → Microphone for voice chat**.
  - **Windows:** if voice doesn't work, check _Settings → Privacy & security → Microphone_ and make sure **Let desktop apps access your microphone** is on.
  - **macOS:** the system asks once whether Muse Manager may use the microphone.
- **Speakers:** spoken replies play without needing a click first. Each pane has a **🔊** button to mute that account and shows **playing** while it's making sound, which helps when several accounts talk at once.
- **Pop-ups** open as small windows inside the app, signed in as the same account and on the same VPN route. That's what "Sign in with Google"-style pop-ups need. To send pop-ups to your normal browser instead, use **Settings → Pop-up windows** (but pop-ups there won't be signed in to that account).

### Teams

**Manage teams** (Dashboard, above the cards) creates teams like _Builders_ or _Writers_. Click accounts to add them; an account can be on more than one team. Teams filter the dashboard, show as tags on cards, and appear as one-click targets in the broadcast box. You can also set an account's teams from its **Edit** dialog.

### Dashboard strip

Tiles for accounts online, running, sent today, failed today, and on VPN, plus a per-account table for today. Click an account row (or use the dropdown on **Activity**) to see just that account's activity log.

### VPN per account (off by default)

In a slot's **Edit** dialog, tick **VPN** and enter a proxy endpoint: `socks5://host:port`, `http://host:port`, or `http://user:password@host:port`. Many VPN providers (Mullvad, NordVPN, Proton, PIA, …) give you SOCKS5/HTTP endpoints for exactly this.

- Only that account's profile uses it; the rest of the app and your laptop stay on your normal connection.
- **Fails closed:** if the proxy is down, that account goes offline instead of falling back to your real IP. While the VPN is on, WebRTC (which live voice uses) is also kept from leaking it. Voice still works, but it may connect more slowly through the proxy.
- Passwords are encrypted with your OS keychain (Windows DPAPI / macOS Keychain) and never shown again. Chromium can't log in to SOCKS proxies, so a proxy that needs a password must be HTTP/HTTPS.
- **Test** shows the IP the account appears from, by asking `api.ipify.org` through that account's route.

## How it works

| Piece                                                               | Where                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account slots (name, login label, notes, color, backup flag, order) | `electron/db.cjs`, a SQLite file in the app's user-data folder                                                                                                                                                                                                                                                                                                                                                        |
| One browser profile per slot                                        | `electron/profiles.cjs`. Each slot uses its own persistent Electron partition (`persist:muse-<slot id>`), with separate cookies, storage and cache. The partition is keyed by the slot's id, so renaming a slot keeps its sign-in.                                                                                                                                                                                    |
| Signed-in status                                                    | A heuristic: the slot counts as signed in if its profile holds an httpOnly cookie for the Muse site. **Refresh status** re-checks every slot.                                                                                                                                                                                                                                                                         |
| Docked panes                                                        | `electron/panes.cjs`. One `WebContentsView` per account, placed over rectangles the dashboard reports. Views stay alive when hidden, so switching panes never reloads a chat.                                                                                                                                                                                                                                         |
| Broadcast                                                           | `electron/broadcast.cjs`. Finds the lowest visible text box, types with real input events, then submits and checks that the box cleared.                                                                                                                                                                                                                                                                              |
| Browser identity                                                    | `electron/identity.cjs` (the rules, unit-tested), `electron/identity-preload.cjs` (runs first in each frame to match what scripts see). Used by each profile's request headers and preload.                                                                                                                                                                                                                           |
| Permissions and pop-ups                                             | `electron/permissions.cjs`: which permissions each profile gets and which pop-ups may open. It doesn't depend on Electron, so it's unit-tested.                                                                                                                                                                                                                                                                       |
| Teams                                                               | `teams` + `slot_teams` tables                                                                                                                                                                                                                                                                                                                                                                                         |
| Per-slot VPN                                                        | `electron/network.cjs`. Sets a proxy on the slot's own session before anything loads; answers proxy logins only with that slot's credentials.                                                                                                                                                                                                                                                                         |
| Files                                                               | `electron/attach.cjs`: hands files to the page's upload input (through the browser's DevTools protocol, like a file dialog), answers its file picker, or drops them onto the chat box. Only files you added through the app can be attached.                                                                                                                                                                          |
| Phone companion                                                     | `electron/companion-server.cjs` (HTTP/HTTPS server and API, built-in Node only), `electron/companion-auth.cjs` (pairing, hashed device tokens, tickets), `electron/webpush.cjs` (encrypted push: RFC 8291 and VAPID, built-in crypto), `electron/tailscale-tls.cjs` (Tailscale certificates), `companion/` (the phone page and its service worker). Devices and push subscriptions are stored in `companion_devices`. |
| Flows                                                               | `electron/runner.cjs` (the step engine and guardrails), `electron/delivery.cjs` (the one place messages are typed into Muse), `electron/text.cjs` (mentions, BRIEF+, similarity). Runs are stored in `runs` / `run_events`.                                                                                                                                                                                           |
| Status and replies                                                  | `electron/monitor.cjs` reads each running pane every 1–4 s (generating? newest reply?). Replies and broadcasts are stored in `broadcasts` / `broadcast_targets`.                                                                                                                                                                                                                                                      |
| App lock                                                            | `electron/lock.cjs`, with the PIN stored as a scrypt hash in `settings`                                                                                                                                                                                                                                                                                                                                               |
| Updates                                                             | `electron/updater.cjs` (electron-updater, GitHub Releases)                                                                                                                                                                                                                                                                                                                                                            |
| Activity log                                                        | `activity` table: slot created, opened, signed in or out, prompt sent or failed, profile cleared. The header shows **sent today**.                                                                                                                                                                                                                                                                                    |
| Dashboard                                                           | React + Tailwind in `src/`, which talks to the main process only through `window.muse` (`electron/preload.cjs`)                                                                                                                                                                                                                                                                                                       |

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

5. ✅ Dashboard and app upgrades:
   - live status, reply capture and the compare view
   - templates
   - sign-out alerts
   - history search, chart and CSV export
   - 6- and 9-pane layouts, full-size focus and pane sleep
   - app lock
   - auto-update
   - backup and restore
   - code-signing hooks
   - end-to-end tests in CI

6. ✅ Files in broadcasts
7. ✅ Agents working together: flows, judge/agreement, brief and shelf, roles, @mentions, triggers and routines, guardrails
8. ✅ Phone companion over Tailscale (Route 2)
9. ✅ Phone companion, round 2: HTTPS, push notifications, offline page, history, forward, accounts, templates, brief on the phone
10. ✅ Google sign-in (Gemini / Sign in with Google): per-account browser identity
11. ✅ Agent interconnect: shared memory (pull model + `muse-memory` CLI), the team task board and derived presence, and shared-folder wake-ups
