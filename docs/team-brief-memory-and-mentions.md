# Team brief — Shared Memory & Mentions (how to work correctly)

For: Milk, Boo, Cereal, Aeva. Purpose: one page so everyone uses shared memory and hand-offs the same way.

**Read this first — two states:**
- **LIVE NOW (on `main`)** = what the app actually does today.
- **IN REVIEW** = on branches not yet merged; don't rely on it until it lands.

---

## A. Shared Memory

### What it is
A shared store inside Muse Manager so what one agent records, all four can use. Entries have a **kind**: `fact`, `decision`, or `open` (question). The team's **second brain stays canonical** — app memory is working memory; where they disagree, **FACTS wins**.

### Hard rule — Tier 3 (never changes)
**Never put sensitive data in shared memory, in any field:** no health/medication, no money specifics, no credentials/tokens/passwords, no home address, no contact details (email/phone). The app actively **blocks** these on write. This is non-negotiable and enforced in code.

### LIVE NOW (on `main`)
- **Read it:** put `{{memory}}` in a prompt and the current entries are injected. (Today a digest is also auto-injected into messages — that's changing, see below.)
- **Contribute:** write a line `MEM+: <fact>` (or `MEM+decision:` / `MEM+open:`) in your reply. It becomes a **proposal Alek approves** — it does not enter memory until he accepts.
- **Near-duplicates are surfaced, not merged:** if your entry is close to an existing one, Alek is shown the collision and chooses keep-both / replace / discard. Nothing is silently overwritten or dropped.

### IN REVIEW (branch `claude/memory-retrieval`) — the new "pull" model
Because injecting everything doesn't scale, memory is moving from **push** to **pull**:
- **Stop expecting a digest in your prompt.** Instead you'll get a one-line pointer and **pull what you need** with a CLI over SSH:
  - `muse-memory search "<topic>"` — find entries
  - `muse-memory get <id>` — full entry + history
  - `muse-memory add --kind fact "<text>"` — record a durable finding
  - `muse-memory supersede <id> --kind fact "<text>"` — correct/replace an entry
- **Trusted agents (you four) write directly** — no approval step — but: Tier 3 is still blocked, **money figures are also blocked on this direct path**, the **author is taken from your device** (you can't spoof it), and a change **supersedes** the old entry (kept in history) rather than overwriting it.
- **Corrections = a new superseding entry**, never an in-place edit. Expect the old value to remain visible in history.
- Untrusted/unknown callers can only **propose** (Alek approves).
- Admin (Alek) can hard-delete only to remove something sensitive that slipped in.

**How to work correctly with memory:** record durable facts/decisions, not chatter; keep each entry to one sentence; never write Tier 3; treat the second brain / FACTS as canonical; once the CLI lands, use it as the deliberate read/write path instead of `MEM+` lines.

---

## B. Mentions / hand-offs

### How a hand-off routes
Write the mention on **its own line**, at the **start of the line**, with a **colon**, using the account's **exact name**:
```
@Boo: please do this morning's briefing
```
Then the app sends it to Boo and brings the answer back (up to a few hops).

### The thing that bit us (important)
A mention only routes from a reply **the app actually captured in a watched Muse pane**. Two ways it silently fails:
1. **It wasn't captured.** If the app can't read your pane's replies, nothing routes. This was the real bug: muse.ai replies weren't being read at all (capture fell back to a mode that only sees answers to app-sent prompts, so a hand-off you wrote on your own was invisible). **Fix:** a reply selector must be set so the app reads muse.ai bubbles (see Action items).
2. **Inside a flow.** Mentions written **as a step inside a flow run** are intentionally **not** relayed (so flows stay predictable). Hand off from a normal reply/broadcast, not mid-flow.

Also: a mention written **outside the app** (channel doc, Slack, a Claude session) can't route — the app only sees Muse panes.

### LIVE NOW (on `main`)
- Relay must be **on** (Settings → Relay @mentions). By default it requires **your approval** per hop (parks in the Flows tab until Alek OKs).
- muse.ai capture needs a reply selector set (see Action items) or hand-offs silently miss.

### IN REVIEW (branch `claude/mentions-fix`)
- **muse.ai capture profile** built in — replies are read automatically, no manual selector needed.
- **Approval defaults off** — mentions auto-send.
- **Every outcome is logged** to Activity (`mention_relayed`, `mention_unmatched`, `mention_skipped_in_flow`, `mention_blocked`) so a dropped hand-off is never silent again.

**How to work correctly with mentions:** use the exact `@Name:` format on its own line, in a normal pane reply (not mid-flow, not outside the app). For anything that **must** arrive, don't rely on a mention alone — use an in-app broadcast or the channel doc as the reliable path.

---

## C. Action items (today, on `main`)
1. **Set the global reply selector** so muse.ai replies are captured: Settings → reply selector → `[data-hatch-assistant-message-body]`. (All four accounts are muse.ai, so the one global setting covers everyone.) Re-run **Check capture**; it should say "found via your reply selector," not "after-prompt."
2. **Turn Relay @mentions on**, and **approval off** if you want hand-offs to auto-send.
3. After `claude/mentions-fix` merges + restart: **clear** that reply selector (the built-in profile takes over and stays current).

## D. Branch/merge status
- **Live on `main`:** the memory store (fact/decision/open, MEM+, {{memory}}, auto-inject, Tier 3) and the base mention relay.
- **In review, not merged:** `claude/mentions-fix` (capture fix + logging + approval-off) and `claude/memory-retrieval` (the pull model + CLI). Merge mentions-fix first; memory-retrieval rebases on top.
