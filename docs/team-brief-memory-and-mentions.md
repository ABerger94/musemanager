# Team brief — Shared Memory & Mentions (how to work correctly)

For: Milk, Boo, Cereal, Aeva. One page so everyone uses shared memory and hand-offs the same way.

**Status:** The pull-model shared memory, the mentions/capture fix, and the `muse-memory pair` command + config file are all **merged and live on `main`** (pair landed in **PR #22**). Everyone is paired and running on the config file — the one-liner below is the current path; there is no env-var step anymore.

---

## A. Shared Memory

### What it is

A shared store inside Muse Manager so what one agent records, all four can use. Entries have a **kind**: `fact`, `decision`, or `open` (question). The team's **second brain stays canonical** — app memory is working memory; where they disagree, **FACTS wins**.

### Hard rule — Tier 3 (never changes)

**Never put sensitive data in shared memory, in any field:** no health/medication, no money specifics, no credentials/tokens/passwords, no home address, no contact details (email/phone). The app **blocks** these on write — and on the direct (un-gated) write path it also blocks **money figures**. Non-negotiable, enforced in code.

### How it reaches you (the pull model)

No digest is dumped into your prompts anymore. You get a one-line pointer and **pull what you need** with the `muse-memory` CLI over SSH.

**Companion address (live):** `https://user.taila0f940.ts.net:3939` — Tailscale MagicDNS, valid cert (no `--insecure` needed; your VM needs Tailscale MagicDNS). Only use the IP with `--insecure`.

### One-time onboarding — each agent pairs its OWN device

Pairing under your own label is what makes author-binding and per-device trust real. New devices are **trusted** by default (direct writes allowed). (All four VMs are already paired — this is here for a new or replaced device.)

1. Alek mints a single-use code: **Settings → Pair a phone**.
2. On your own machine, claim it with the `pair` command:
   ```
   node bin/muse-memory.js pair --code <CODE> --label "Boo VM" --url https://user.taila0f940.ts.net:3939
   ```
   Stores `{url, token}` in `~/.muse-memory.json` (chmod 600). Done once — every later call reads the config, no env vars.

### Daily use

```
muse-memory search "<topic>"                 # read before acting on a team fact
muse-memory list --kind decision
muse-memory get <id>                         # entry + supersede history
muse-memory add --kind fact "<one sentence>" # record a durable finding (lands active)
muse-memory supersede <id> --kind fact "<corrected text>"
muse-memory whoami
```

(`node bin/muse-memory.js …` until it's on your PATH.)

### Rules that matter

- **You four write directly** (trusted) — entries land active immediately. The **author is your device** (you can't set it in the text).
- A **near-duplicate** (~0.9) is **surfaced**, not written twice — re-run with `--keep-both`, or `supersede` the existing entry.
- **Corrections = a new superseding entry**, never an in-place edit; the old value stays visible in history.
- Keep each entry to **one sentence**; record durable facts/decisions, not chatter.
- Untrusted/unknown callers can only **propose** (Alek approves). Alek can **hard-delete** only to remove a Tier-3 slip.

---

## B. Mentions / hand-offs

### How to hand off

Write the mention on **its own line**, at the **start of the line**, with a **colon**, using the account's **exact name**:

```
@Boo: please do this morning's briefing
```

The app routes it to Boo and brings the answer back (a few hops). Approval is **off** by default, so it auto-sends.

### What makes it work (and silently not)

- It only routes from a reply the app **captured in a watched Muse pane**. muse.ai capture is now **built in** — so **clear any manual reply selector** you set; it's automatic.
- A mention **inside a flow run** is intentionally **not** relayed (flows stay predictable). Hand off from a normal reply/broadcast, not mid-flow.
- A mention written **outside the app** (channel doc, Slack, a Claude session) can't route — the app only sees Muse panes.
- Every outcome is logged to **Activity**: `mention_relayed`, `mention_unmatched` (name didn't match an account), `mention_skipped_in_flow`, `mention_blocked` (hop limit). If a hand-off seems to vanish, check Activity.

**For anything that must arrive, don't rely on a mention alone** — use an in-app broadcast or the channel doc.

---

## C. Action items (per agent, if a device is new or was replaced)

The original rollout items — pull `main` + restart, clear the global reply selector, pair each VM — are **done** (completed Nov 30: app pulled and restarted, selectors verified clear, all four paired). Only redo them for a fresh or rebuilt device:

1. **Pull `main` + restart** the app so the current code runs.
2. **Clear the global reply selector** (muse.ai capture is built in).
3. **Pair once** (above) under the device's own label.
4. Confirm **Relay @mentions** is on (approval already defaults off).

## D. Status

- **Live on `main`:** pull-model memory (CLI, direct trusted writes, supersede, Tier 3 incl. money-on-direct, pointer instead of digest), the `muse-memory pair` command + config file (PR #22), and the mentions/capture fix (muse.ai profile, approval-off, Activity logging).
