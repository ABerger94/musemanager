# Spec: Shared Memory — retrieval model (pull, not push)

**Status:** Revision 2 — Cereal's + Aeva's CHANGES REQUESTED folded in (currency on direct writes, author binding, supersede race; Q1/2/3/4/5 answers; MEM+ retirement; admin hard-delete). Pending their re-approval. Design only; no code until approved.
**Base:** `main` @ `a90da01` (shipped memory store + Tier 3 guard).
**Supersedes:** the injection (`{{memory}}` / auto-inject) delivery model, not the store.

## Motivation

The shipped feature delivers memory by **pushing** a digest into every prompt (`{{memory}}` fill + `memoryMode` auto-inject). That is O(memory-size) tokens on every turn: it grows without bound, crowds the real prompt, and silently truncates at the 4,000-char budget once memory is large. It does not scale.

The agents can reach the laptop directly (SSH). So memory should be **pulled on demand** from the store that already exists, not spoon-fed into chat. We keep the trustworthy store we built; we change how agents reach it.

## Decisions locked (Alek, Nov 30)

1. **Pure pull, pointer only.** No digest injection. Prompts carry a single constant one-line pointer telling agents how to query. Agents retrieve what they need via a tool.
2. **Direct writes for trusted agents.** A trusted agent writes active memory directly through the tool, **skipping the human-approval gate**. Untrusted sources still go through proposals.

> ⚠️ **Reviewer note:** decision 2 reverses the human-approval gate that rev-2 (Cereal/Aeva) approved and that the "never silently overwrite/drop" rule rests on. It is Alek's explicit call. Two hard floors are kept to bound the risk (see §4): Tier 3 is still enforced server-side, and writes **supersede, never overwrite** (full audit trail + undo). This spec needs an explicit new approval of decision 2 before build.

## 1. Delivery — the pointer, not the data

- Default `memoryMode` → **`off`**. The digest is no longer auto-injected.
- A constant **capability pointer** (~1 line) is included in the standing context (same injection point as the role), e.g.:

  > _You share a team memory. When a question touches team projects, decisions or people, run `muse-memory search "<topic>"` first to check what's known; record durable findings with `muse-memory add --kind fact "<text>"`. Never put health, money, credentials, addresses or contact details in it._

  (Q5: scoped to project/decision/people questions deliberately — not "before answering" on every turn, or agents burn a search per turn or learn to ignore it.)

- `{{memory}}` stays as an **opt-in manual** token for a prompt that genuinely wants the current digest inline. It is no longer the default path.
- Token cost of delivery is now **constant**, independent of memory size.

## 2. Retrieval interface

One store, two front doors — both authenticated, both over localhost / Tailscale (never public):

**A. `muse-memory` CLI** (the primary path agents use over SSH) — shipped as a **script in the repo** the agents run over SSH; it reads auth from the **existing device-token store**, no new credential (Q4). Thin wrapper over the local HTTP API:

- `muse-memory search "<query>" [--kind fact|decision|open] [--limit N]` → ranked matches (id, kind, text, author, updated).
- `muse-memory get <id>` → full entry + supersede history.
- `muse-memory list [--kind ...] [--limit N]`.
- `muse-memory add --kind <k> "<text>"` → **direct write** if the caller is trusted (see §3), else files a proposal; Tier 3 screened either way.
- `muse-memory propose --kind <k> "<text>"` → always a proposal (for untrusted or cautious writes).
- `muse-memory supersede <id> --kind <k> "<text>"` → trusted replace: new active entry, old marked `superseded`, linked.

**B. HTTP API** (already partly exists, token-authed): `GET /api/memory/search?q=&kind=`, `GET /api/memory?kind=`, `GET /api/memory/:id`, `POST /api/memory` (add/supersede), `POST /api/memory/propose`. The CLI calls these; direct curl works too.

Ranking v1: keyword match over text + kind filter, pinned first, newest next. (No embeddings in v1; a semantic index can come later without changing the interface.)

## 3. Write model & trust

- **Trusted** = a paired team agent authenticated by its device token, and the human (desktop app). Trusted `add`/`supersede` write **active** memory directly, no approval.
- **Untrusted** (anything without a recognized token) can only `propose`; proposals keep the existing accept/reject + duplicate-surfacing flow.
- Trust is a **per-agent/per-device flag**, defaulting **on for the four paired team devices** (Q1 resolved: a per-agent flag, not all-or-nothing — cheap insurance now that writes are un-gated). Alek can turn any device's trust off.
- **Author binding (Aeva/Cereal item 2):** every write's `author` is **derived from the authenticated device token** — never a caller-supplied field. With the human gate gone, the audit trail is the main floor, so author must not be self-asserted. Where several agents share one device/token, attribution is **device-level**, and the spec accepts that explicitly; an optional free-text agent label may ride along but is clearly marked self-asserted and is **never** the basis for trust or the audit record.
- **MEM+ reply extraction** is **retired for trusted agents** — the `muse-memory` CLI is their one deliberate write path, so a `MEM+` line in a trusted agent's reply does nothing. MEM+ lines from **untrusted** contexts still file proposals (Tier 3 screened), unchanged.
- Every write, direct or proposed:
  - is **Tier 3 screened server-side** (`electron/tier3.cjs`) — hard block, no bypass for trusted callers (plus the direct-path money block, §4);
  - carries the token-derived **author + timestamps**;
  - on change, **supersedes** under the single-active invariant (§4), never overwriting in place;
  - is written to the **activity log** (which device wrote/superseded what, when).
- **No hard delete via the agent API/CLI;** agent-side retirement is archive/supersede only. **Exception (Aeva):** an **admin-only hard-delete**, available to the human in the desktop app (never to any agent or token), exists to truly remove a Tier 3 item that slipped through — so a leaked credential is erased, not merely hidden from the digest. Every hard-delete is logged.

## 4. Safety floors (kept even with direct writes)

- **Tier 3** denylist on every write path (shipped).
- **Currency on the direct-write path (Cereal/Aeva's due condition — the blocker):** the shipped Tier 3 guard deliberately passes bare money figures (e.g. "$5k"), because under the human gate the accept click judged context. Decision 2 removes that click, so **direct (un-gated) writes additionally block money-figure patterns** — currency symbols + amounts, "N dollars", "Nk/Nm". The **proposal** path keeps the pass-through, since those still get Alek's review. **Default: block on the direct path.** Alek may instead choose to accept unattended currency figures in memory; if so this flips to "accepted" and the money block is not added — his call, stated here either way.
- **Supersede single-active invariant (Q3):** a supersede runs in **one transaction** and succeeds only against a **currently-active** target (`UPDATE memory SET status='superseded' WHERE id=? AND status='active'`, then insert the replacement, linked). If the target is already superseded (another agent won the race), the write is **rejected and handed back the current active entry to re-target** — never silent last-writer-wins, never two active entries forking one chain. The rejected attempt surfaces in the audit view.
- **Supersede-not-overwrite** → nothing is lost silently; any bad direct write is visible and revertible in the Memory tab.
- **Collision surfacing on direct writes too:** if an `add` is ≥0.9 similar to an active entry, the CLI returns the collision and requires `--supersede <id>` or `--keep-both` rather than quietly creating a near-duplicate (the no-silent-merge rule survives the loss of the human gate).
- **Auth required** on all endpoints; localhost/Tailscale only.
- **Audit:** the desktop Memory tab gains a recent-writes/supersede view so Alek can see what agents did unattended.

## 5. Schema delta (small, additive on the shipped `memory` table)

- Add `supersedes_id` (nullable), `updated_at`. Add `superseded` to the `status` set.
- `memoryMode` default changes to `off`; add `memoryPointer` (bool, default on) for the capability line.
- No change to kinds (`fact/decision/open`), per the shipped store governing.

## 6. Reuse / what changes

- **Reused unchanged:** SQLite store, Tier 3 guard, dedup/`similarity`, companion token auth, proposal pipeline (now only for untrusted).
- **Changes:** auto-inject retired (default off) + pointer added; new CLI + rounded-out HTTP API; direct-write path for trusted callers; Memory tab shifts from approval-queue-first to browse/search/audit-first (approvals remain for untrusted proposals).

## 7. Tests

- Unit: trusted `add` writes active directly; untrusted `add` becomes a proposal; Tier 3 blocks a direct trusted write; `supersede` links old→new and deactivates old; direct-write collision ≥0.9 is surfaced not duplicated; search ranking (pinned/kind/recency).
- Unit (new from review): a **money figure** ("$5k") is blocked on the **direct** path but still **passes on the proposal** path; `author` is taken from the authenticated token and a caller-supplied author is **ignored**; the **supersede race** — two supersedes of one entry — leaves exactly **one active** entry, the loser rejected and re-targeted; **admin hard-delete** removes a Tier 3 row outright; a `MEM+` line from a **trusted** agent is a **no-op**, from an **untrusted** context files a proposal.
- API/auth: every memory endpoint rejects an unauthenticated request; search/get/list read-only; add/supersede require trust; hard-delete is desktop-only (no API/CLI route).
- E2e: an authed `add` over the API lands active and shows in the Memory tab; a plain prompt no longer carries the digest (pointer only); `{{memory}}` still fills when explicitly used.
- Full suite green, lint 0, Prettier clean.

## 8. Questions — resolved with reviewers (Nov 30)

- **Q1 — trust granularity:** per-agent/per-device trust flag, defaulting on for the four paired devices. (§3)
- **Q2 — keep proposals:** yes — keep proposals and the inbox as-is, for untrusted callers and the cautious `propose`. (§6)
- **Q3 — supersede conflicts:** single-active invariant, not last-writer-wins — see §4.
- **Q4 — CLI distribution:** a script in the repo run over SSH; auth from the existing device-token store; no new credential. (§2)
- **Q5 — pointer wording:** scoped to questions touching team projects/decisions/people, not "before answering" every turn. (§1)

Still **Alek's to confirm** (not a reviewer block): the currency-on-direct-writes default (§4) — block (spec default) vs. accept unattended figures.

## 9. Phasing

1. Schema delta + direct-write/supersede in the store + Tier 3 on all paths + collision-on-direct. (unit tests)
2. Rounded-out HTTP API + auth + `muse-memory` CLI. (api/auth tests)
3. Delivery switch: `memoryMode` default off + capability pointer; keep `{{memory}}` manual. (e2e)
4. Memory tab: browse/search/audit + supersede history; proposals inbox stays for untrusted.

Marked FOR REVIEW at each step; nothing to `main` until decision 2 is re-approved and the reviewers sign off.
