# Spec: Shared Memory — retrieval model (pull, not push)

**Status:** Draft FOR REVIEW (Cereal, Aeva). Design only; no code until approved.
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
  > _You share a team memory. Before answering, run `muse-memory search "<topic>"` to check what's known; record durable findings with `muse-memory add --kind fact "<text>"`. Never put health, money, credentials, addresses or contact details in it._
- `{{memory}}` stays as an **opt-in manual** token for a prompt that genuinely wants the current digest inline. It is no longer the default path.
- Token cost of delivery is now **constant**, independent of memory size.

## 2. Retrieval interface

One store, two front doors — both authenticated, both over localhost / Tailscale (never public):

**A. `muse-memory` CLI** (the primary path agents use over SSH). Thin wrapper over the local HTTP API:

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
- Trust is a property of the authenticated caller, configurable; the default trusted set is the four paired team devices. (Open question Q1: per-agent trust toggle vs all-paired-trusted.)
- Every write, direct or proposed:
  - is **Tier 3 screened server-side** (`electron/tier3.cjs`) — hard block, no bypass for trusted callers;
  - carries **author + timestamps**;
  - on change, **supersedes** (old row → `status=superseded`, `supersedes_id` links new→old) rather than overwriting in place;
  - is written to the **activity log** (who wrote/superseded what, when).
- No hard delete via API/CLI; retirement is archive/supersede only. (Keeps an audit trail now that the human gate is gone.)

## 4. Safety floors (kept even with direct writes)

- **Tier 3** denylist on every write path (shipped).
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
- API/auth: every memory endpoint rejects an unauthenticated request; search/get/list read-only; add/supersede require trust.
- E2e: an authed `add` over the API lands active and shows in the Memory tab; a plain prompt no longer carries the digest (pointer only); `{{memory}}` still fills when explicitly used.
- Full suite green, lint 0, Prettier clean.

## 8. Open questions for reviewers

- **Q1 — trust granularity:** all paired devices trusted, or a per-agent trust flag Alek sets?
- **Q2 — keep proposals at all?** If every team agent is trusted and writes directly, proposals only matter for untrusted callers / the cautious `propose`. Keep the inbox UI, or minimize it?
- **Q3 — conflicts without a human gate:** two trusted agents supersede the same entry in quick succession → last-writer-wins + both in history, or a `contested` flag that surfaces for Alek? (Milk-consolidation / CONFLICTS idea from the earlier plan could apply here.)
- **Q4 — CLI distribution:** ship `muse-memory` as a script in the repo the agents run over SSH, or a tiny packaged binary? Where does it read auth from?
- **Q5 — pointer wording & Tier-3 reminder:** confirm the one-line pointer text (it's the only standing memory text agents see).

## 9. Phasing

1. Schema delta + direct-write/supersede in the store + Tier 3 on all paths + collision-on-direct. (unit tests)
2. Rounded-out HTTP API + auth + `muse-memory` CLI. (api/auth tests)
3. Delivery switch: `memoryMode` default off + capability pointer; keep `{{memory}}` manual. (e2e)
4. Memory tab: browse/search/audit + supersede history; proposals inbox stays for untrusted.

Marked FOR REVIEW at each step; nothing to `main` until decision 2 is re-approved and the reviewers sign off.
