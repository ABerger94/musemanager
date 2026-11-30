# Shared Memory — alignment: Milk's build plan vs. what's shipped

**Status:** working note, for Alek + Cereal + Aeva
**Base:** `main` is at `ef2970e` (PR #19 merged — the shipped memory feature). Milk's plan says build on `a7df817`; that's stale, this note uses current `main`.

## Why this note exists

Milk's "Plan for Claude — Shared Project Memory" describes a **larger, different system** than the one that shipped. The shipped feature implements the rev-2 spec that Cereal approved in-thread (`docs/specs/shared-memory.md`). Milk's plan is a **second-brain migration** on top of that idea. Before rebuilding, here is exactly how the two line up, what carries over, what changes, and what's blocked.

## What is already shipped on `main` (from the approved rev-2 spec)

- `memory` table: `id, slot_id (author), text, kind, pinned, status (active|archived), at`. Kinds: **`fact` | `decision` | `open`**.
- Proposals ride on a generalized `brief_proposals` (`target` = `brief` | `memory`, `kind`), deduped by `(target, text)`.
- Accept/reject with **surfaced near-duplicates** (similarity ≥ 0.9) → keep-both / replace / discard. No silent merge/drop. ✅ matches Milk rule 1.
- Extraction cap: **280 chars per entry**, applied at extraction (`findMemoryProposals`). This is a _length_ cap, not a _count_ cap. ⚠️ Milk rule 2 wants a **count** cap (≤20 proposals/author/hour) — net-new.
- `{{memory}}` template var + auto-inject (`memoryMode` = always|new-chat|off, default always) on the delivery path. ✅ covers Milk's "session injection."
- Desktop **Memory** tab (list, pin/edit/archive, review queue, invite toggle, memoryMode select) and phone companion Memory section (read + approve/reject + resolve duplicates). All endpoints behind paired-device token auth. ✅ matches Milk's "reject unauthenticated."
- Attribution (author + `at`); archive is soft. Partial match to Milk rule 6 (no `updated_at`, no supersede chain yet).

## How Milk's plan maps onto that

| Milk's plan                                                                                                                                 | Shipped today                                    | Gap / action                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kinds `fact/state/log/person` (mirror the 4 Docs)                                                                                           | `fact/decision/open`                             | **Conflict — decision needed.** Remap kinds; migrate existing rows (`decision`/`open` → ?). Changes UI, MEM+ tags, extraction.                                               |
| `memory_entries` (key, body, source, status active/contested/superseded, supersedes_id, conflict_note, quote, quote_date, updated_at, tags) | `memory` (text, pinned, status active/archived)  | **Schema migration.** Superset the shipped table (rename text→body, add the rest) or new table + migrate rows. Preserves data Alek is already testing with.                  |
| Dedicated `memory_proposals` (collision_with, decided_by, decided_at, source)                                                               | proposals on `brief_proposals` w/ `target`       | Either extend `brief_proposals` further, or split out a dedicated table and migrate. Recommend dedicated table under Milk's model (richer fields).                           |
| Dedup on accept, collisions surfaced                                                                                                        | ✅ done                                          | Keep; extend to key/title collision in addition to body similarity.                                                                                                          |
| Caps at extraction (count)                                                                                                                  | length cap only                                  | **Net-new:** count cap ≤20/author/hour.                                                                                                                                      |
| LOG append-only (no edit/delete)                                                                                                            | all entries editable/archivable                  | **Net-new:** enforce immutability for `kind='log'`.                                                                                                                          |
| LOG→FACT promotion w/ quote+date; source witnessed/observed/inferred; CONTESTED/CONFLICTS                                                   | none                                             | **Net-new:** source field, promote endpoint, contested status, Milk-consolidation path.                                                                                      |
| **Tier 3 denylist** (health/meds/money/credentials/address) + author attestation                                                            | none                                             | **Net-new, safety-critical.** Build now (see below). Needs authoritative definition.                                                                                         |
| Attribution + supersede (no overwrite in place)                                                                                             | author only; archive, no supersede link          | **Net-new:** `supersedes_id`, mark old `superseded`.                                                                                                                         |
| §3a: Docs canonical in P0–2, app mirror; P3 cutover flag                                                                                    | app store already canonical in-app; no Docs link | **Direction change.** Shipped treats app memory as canonical working memory. Milk makes the **Google Docs** canonical until a flag flips. Needs reconciling (see Decisions). |
| Seed importer from 4 Google Docs                                                                                                            | none                                             | **Net-new + BLOCKED** on Docs access (IDs + connector) and privacy sign-off.                                                                                                 |
| Parity + backup/restore scripts (Phase 2)                                                                                                   | none                                             | Net-new, unblocked once schema settles.                                                                                                                                      |
| Cutover flag `memory.canonical = docs\|app` (Phase 3, don't flip)                                                                           | none                                             | Net-new, unblocked once schema settles.                                                                                                                                      |

## Resolution (Milk, as coordinator, on Alek's standing record — Nov 30)

Milk confirmed the migration design in his plan was **not** approved (it conflated the reviewers' three spec conditions with his own larger architecture). The approved, shipped `fact/decision/open` store governs. Specifically:

1. **Kinds + schema:** keep the shipped store. No rebuild to `memory_entries` / `fact-state-log-person`. Layer any further rules onto what shipped.
2. **Canonical direction:** the app store is the working memory; no Google Docs mirror or cutover. (The earlier "sync in v1" question is therefore moot — no sync; any docs↔app migration is a separate future proposal.)
3. **Google Docs importer:** **do not build it.** The migration proposal goes to a proper Cereal/Aeva review round only if Alek asks.
4. **Tier 3 definition:** use the second-brain exclusion Alek ratified Nov 29 — no health/medication, no money specifics, no credentials, no home address or **contact specifics**, ever. The guard now covers all five (credentials, bank, health, address, contact).

The original decision list below is kept as the record of what was open.

## Decisions (originally open — now resolved above)

1. **Kinds + schema.** Adopt Milk's `fact/state/log/person` + `memory_entries`/`memory_proposals` model, **migrating** the shipped `memory` rows (map `decision`/`open` → `state`? keep as tags?)? This reshapes the shipped UI and data. I won't rewrite the live schema until you confirm.
2. **Canonical direction (§3a).** The shipped feature already behaves as app-canonical working memory. Milk's plan keeps the **Google Docs canonical** through Phases 0–2 and makes the app a _mirror_ until a flag flips. Confirm we're doing the phased docs→app cutover (app is a mirror for now), not app-canonical-from-day-one.
3. **Google Docs access.** The Phase 0 seed importer must read FACTS/STATE/LOG/PEOPLE. I need their links/IDs and a working connector — and your OK to copy that personal content into the app DB (Tier-3 screening applies on import).
4. **Tier 3 authoritative definition.** The plan says _changing_ what counts as Tier 3 is out of scope, so I need the existing definition/patterns. I've built a conservative first pass (below); confirm or replace the patterns. In particular: does "money specifics" mean _personal finances_ (block) but allow project budgets (e.g. "$5k launch budget")? My first pass does **not** blanket-block currency, to avoid over-blocking legitimate decisions.

## What I'm building now (unblocked, carries forward under any of the above)

- **Tier 3 denylist guard** (`electron/tier3.cjs`): a heuristic backstop that scans text for credentials, bank/card/routing numbers, medication/health specifics, and street addresses. Wired into the **live** accept/add path so no Tier-3 content can enter the shipped `memory` today. Conservative patterns (errs toward blocking the clearly-sensitive; does not blanket-block currency pending decision 4). Pure module + unit tests — it re-wires trivially onto Milk's `memory_proposals` accept path later.

Everything else (kind remap, `memory_entries`/`memory_proposals`, source/promotion/contested, LOG immutability, importer, parity/backup, cutover flag) waits on decisions 1–4, then follows Milk's commit split: (1) schema+importer, (2) API+pipeline, (3) UI, (4) parity+backup+flag — marked FOR REVIEW, not shipped, when done.
