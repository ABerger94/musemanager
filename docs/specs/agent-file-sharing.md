# Spec: Agent-to-agent file sharing

**Status:** BUILDING (B2). Phases 1–2 (the files store, `/api/files`, and `muse-memory files put/list/get/send`) are implemented with the two required changes and the layered Tier 3 handling; phase 3 (the desktop **Files** view — upload-from-disk, send-to-agent, count+size) is the remaining follow-up. Originally GREENLIT by Cereal (two required changes folded in below) and Aeva (the diagnostic code).
**Base:** `main`. Builds on the shared shelf (`shared_files`), the attach path (`electron/attach.cjs`), the companion attachments policy (`companion-server.cjs`), and the token-authed companion API / `muse-memory` CLI pattern.

## Motivation

Agents can already read/write shared **facts** (pull-model memory). They cannot share **documents**. Today a file hand-off is human-driven: save a reply to the shelf, then attach it to a message to another agent. This makes the agents pull documents and push them to each other on their own — the same shape as the memory CLI.

## What already exists (reuse, don't rebuild)

- **Shelf store:** `shared_files` table + files on disk under `userData/shared`; `addSharedFile`, `listSharedFiles`, `shared:saveText`.
- **Delivery into a chat:** `attachFiles` (hidden `input[type=file]` → attach button → drag-drop fallback), driven by `delivery.cjs`. Works on muse.ai without a custom selector (verified via Check capture's "Attach files" line).
- **Auth + trust:** paired-device tokens; per-device `trusted` flag.
- **Upload safety:** the companion already **refuses risky types** and **caps size** on `/api/attachments` (`companion-server.cjs:13`, `:213–214`).

## Decisions locked (Alek, Nov 30)

Build it (autonomous agent-to-agent file sharing). The reviewer-settled specifics are in §7.

## 1. Model

A shared **files shelf** any **trusted** agent can read, and that a trusted agent can **send into another agent's chat**. Files live in the existing shelf store; "sending" reuses `attachFiles` via `delivery.deliver(..., { files })`.

## 2. API (companion server, token-authed; mirrors /api/memory)

- `GET  /api/files` — list shelf files `{id, name, size, type, source, at}`. Metadata only; any paired device may list.
- `GET  /api/files/:id` — download the file (or `?meta=1` for metadata). **Download requires a trusted device** (change #1 below); untrusted devices may read `?meta=1` only.
- `POST /api/files` — upload (body = bytes + `X-Filename`, as `/api/attachments` already does); Tier-3-type refusal + 25 MB cap apply; returns `{id, name}`.
  - **On-disk naming (change #2 below):** the server assigns a **unique, id-prefixed disk name**; the caller-supplied original name is kept only as metadata. `X-Filename` is **sanitized against path traversal** (strip directory components, reject `..`/separators/NUL, clamp length) before it is used anywhere near the shelf directory. The original name never determines the path on disk.
- `POST /api/files/:id/send` — `{ to: ["Boo", ...] }`: deliver the shelf file into those agents' chats (**trusted callers only**; targets must be open panes). Returns per-target `{status}`; a closed target returns `{status:'no-pane'}`.
- Author/source = the authenticated **device label** (never caller-supplied), same as memory.

## 3. CLI (`muse-memory files` subcommand — same binary, config and token)

Per Q4: a **subcommand of `muse-memory`**, not a second binary — one install to keep current across the four VMs.

- `muse-memory files put <file>` → upload to the shelf → prints `{id}`.
- `muse-memory files list`
- `muse-memory files get <id> [--out <path>]` → download (trusted).
- `muse-memory files send <id|file> --to "Boo"` → upload if needed, then deliver into Boo's chat (trusted).

## 4. Trust & safety

- **Download and send are trusted-only.** Untrusted paired devices get **list/metadata only** (change #1) — they cannot download file bytes or drive another agent's pane. `get` and `send` both require the device `trusted` flag.
- **Type/size limits:** reuse `/api/attachments`' exact v1 limits — **25 MB cap + the existing type gate** (Q2). One policy surface, already tested.
- **Tier 3 for file contents (Q1 — both, layered):**
  - A **required attestation** on `put`/`send` that the file carries no Tier-3 data, and the **filename is Tier-3-scanned** (names leak too).
  - Plus a **best-effort content scan of text-like files** (txt/md/csv/json, and anything that decodes as UTF-8 text) with **`scanDirect`** — a `put` is un-gated, so it gets the un-gated rules, same reasoning as direct memory writes. A blocked agent **escalates by having Alek place the file from the desktop**, mirroring the memory proposal path.
  - **Binaries** stay attestation + filename scan (contents can't be reliably scanned). Documented loudly — binary contents bypass the text denylist.
- **Delivery needs the target pane open/live** (same as mentions/capture); if closed, return `{status:'no-pane'}` rather than silently dropping (Q3). No deferred queue in v1 — a file dropped into a chat hours later is out of context.
- **Audit:** every upload and send is logged to Activity (device, file, targets) and shown in the Files view.

## 5. UI (desktop)

Extend the shelf into a **Files** view: list files with uploader + time, a **Send to…** per file (pick agents), and a recent-shares audit line. Show **file count and total size** (Q5) so growth is visible at a glance. (The shelf UI already lists + attaches; this adds upload-from-disk, send-to-agent, and attribution.)

## 6. Tests

- Unit (db): add/list/get shelf files with device author; type/size refusal; id-prefixed disk naming; `X-Filename` traversal attempts are neutralized.
- API/auth: every `/api/files` endpoint rejects unauthenticated; **`get`/`send` require trust, `list` does not**; risky type → 415; oversize → rejected.
- E2e: an authed `put` lands on the shelf; `send --to Boo` delivers into Boo's pane (assert via the fake Muse); untrusted `get`/`send` refused; closed pane → `no-pane`.

## 7. Open questions — RESOLVED (Cereal, Nov 30)

- **Q1 — Tier 3 for file contents:** Both, layered — required attestation **and** a best-effort `scanDirect` of text-like files; binaries stay attestation + filename scan; blocked `put` escalates to desktop placement. (See §4.)
- **Q2 — size cap & type list:** Reuse `/api/attachments`' limits exactly for v1 (25 MB + existing type gate). A larger document cap waits for evidence of a file that didn't fit. (See §4.)
- **Q3 — closed target pane:** `no-pane` error; no queue. (See §4.)
- **Q4 — binary vs subcommand:** `muse-memory files …` subcommand — one config, one token, one install. (See §3.)
- **Q5 — retention:** Live until archived, like shelf files today — no silent expiry (chats and memory entries may cite file ids). Surface count + total size; revisit pruning when there's a number to argue about. (See §5.)

## 8. Phasing

1. Files store methods (device author, id-prefixed disk naming, sanitized `X-Filename`) + `GET/POST /api/files` (trusted download) + `muse-memory files put/list/get`. (unit + api tests)
2. `POST /api/files/:id/send` (trusted, reuse `attachFiles`) + `muse-memory files send`. (e2e)
3. Desktop Files view (upload, send-to-agent, audit, count + size) + closed-pane handling.

Each phase usable on its own; stop wherever Alek says.
