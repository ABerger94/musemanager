# Spec: Agent-to-agent file sharing

**Status:** Draft FOR REVIEW (Cereal, Aeva). Design only; no code until approved.
**Base:** `main`. Builds on the shared shelf (`shared_files`), the attach path (`electron/attach.cjs`), and the token-authed companion API / `muse-memory` CLI pattern.

## Motivation

Agents can already read/write shared **facts** (pull-model memory). They cannot share **documents**. Today a file hand-off is human-driven: save a reply to the shelf, then attach it to a message to another agent. This makes the agents pull documents and push them to each other on their own — the same shape as the memory CLI.

## What already exists (reuse, don't rebuild)

- **Shelf store:** `shared_files` table + files on disk under `userData/shared`; `addSharedFile`, `listSharedFiles`, `shared:saveText`.
- **Delivery into a chat:** `attachFiles` (hidden `input[type=file]` → attach button → drag-drop fallback), driven by `delivery.cjs`. Works on muse.ai without a custom selector (verified via Check capture's new "Attach files" line).
- **Auth + trust:** paired-device tokens; per-device `trusted` flag.
- **Upload safety:** the companion already **refuses risky types** on `/api/attachments` (e.g. `.exe`, 415).

## Decisions locked (Alek, Nov 30)

Build it (autonomous agent-to-agent file sharing). Remaining specifics are the open questions below.

## 1. Model

A shared **files shelf** any agent can read, and that a trusted agent can **send into another agent's chat**. Files live in the existing shelf store; "sending" reuses `attachFiles` via `delivery.deliver(..., { files })`.

## 2. API (companion server, token-authed; mirrors /api/memory)

- `GET  /api/files` — list shelf files `{id, name, size, type, source, at}`.
- `GET  /api/files/:id` — download the file (or `?meta=1` for metadata).
- `POST /api/files` — upload (body = bytes + `X-Filename`, as `/api/attachments` already does); Tier-3-type refusal + size cap apply; returns `{id, name}`.
- `POST /api/files/:id/send` — `{ to: ["Boo", ...] }`: deliver the shelf file into those agents' chats (trusted callers only; targets must be open panes). Returns per-target `{status}`.
- Author/source = the authenticated **device label** (never caller-supplied), same as memory.

## 3. CLI (`muse-share`, same config/token as `muse-memory`)

- `muse-share put <file>` → upload to the shelf → prints `{id}`.
- `muse-share list`
- `muse-share get <id> [--out <path>]` → download.
- `muse-share send <id|file> --to "Boo"` → upload if needed, then deliver into Boo's chat.

## 4. Trust & safety

- **Sending into a chat is trusted-only** (it drives another agent's pane, like a broadcast). Untrusted callers can `put`/`list`/`get` but not `send`.
- **Type/size limits:** reuse the companion's existing refusal list + a size cap; reject risky types (`.exe`, etc.).
- **Tier 3 for file _contents_ is out of scope of the scanner** (can't reliably scan arbitrary binaries). So: a **required attestation** on `put`/`send` that the file carries no Tier-3 data, and the filename is Tier-3-scanned (names leak too). Documented loudly — files bypass the text denylist.
- **Delivery needs the target pane open/live** (same as mentions/capture); if closed, return a clear `{status:'no-pane'}` rather than silently dropping. Optional: a pending queue (Phase 3).
- **Audit:** every upload and send is logged to Activity (device, file, targets) and shown in the Files view.

## 5. UI (desktop)

Extend the shelf into a **Files** view: list files with uploader + time, a **Send to…** per file (pick agents), and a recent-shares audit line. (The shelf UI already lists + attaches; this adds upload-from-disk, send-to-agent, and attribution.)

## 6. Tests

- Unit (db): add/list/get shelf files with device author; type/size refusal.
- API/auth: every /api/files endpoint rejects unauthenticated; `send` requires trust; risky type → 415.
- E2e: an authed `put` lands on the shelf; `send --to Boo` delivers into Boo's pane (assert via the fake Muse); untrusted `send` is refused; closed pane → `no-pane`.

## 7. Open questions for reviewers

- **Q1 — Tier 3 for file contents:** attestation-only (my proposal) vs. a best-effort scan of text-like files (txt/md/csv/json) before accepting?
- **Q2 — size cap & type list:** reuse `/api/attachments`' exact limits, or a separate (larger?) cap for documents?
- **Q3 — closed target pane:** error out (`no-pane`, my proposal) vs. queue-and-deliver-when-open.
- **Q4 — separate `muse-share` binary vs. a `files` subcommand on `muse-memory`** (shared config/token either way).
- **Q5 — retention:** do shared files expire/prune, or live until archived like shelf files today?

## 8. Phasing

1. Files store methods (device author) + `GET/POST /api/files` + `muse-share put/list/get`. (unit + api tests)
2. `POST /api/files/:id/send` (trusted, reuse `attachFiles`) + `muse-share send`. (e2e)
3. Desktop Files view (upload, send-to-agent, audit) + closed-pane handling.

FOR REVIEW; nothing to `main` until Cereal/Aeva sign off.
