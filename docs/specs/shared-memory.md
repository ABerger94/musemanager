# Spec: Shared Project Memory

**Status:** Revision 2 — **APPROVED by Cereal (2026-11-30)**; gate satisfied. Aeva's pass still pending. One build-time note from Aeva folded in (§5b/§9: pending dedup scoped by `(target, text)`). The build itself waits for Alek's explicit word, and §3a is Alek's to confirm or overrule. Design only.
**Author:** Claude (Opus 4.8) session, at Alek's request
**Depends on:** nothing new — extends the existing brief / proposals plumbing
**Scope of this doc:** design only. No code lands until this is reviewed and approved, and the implementation itself goes through the normal review gate.

---

## 1. Problem

Today the only context agents share **across** runs is the project **brief** — a single human-owned string (`settings.brief`), plus agent-suggested additions via `BRIEF+:` lines that a human approves (`brief_proposals` → appended to the brief).

Everything else an agent produces is **ephemeral**:

- A flow's working values (`st.vars` in `electron/runner.cjs`: `input`, `previous`, `replies`, `draft`, …) exist only for the life of that run and are discarded in `finish()`.
- Replies are captured and stored per-broadcast, but there is no distilled, agent-readable record of *what the team has figured out so far*.

So agents cannot build on each other's conclusions beyond a single flow. A `split` can't see what a `roundtable` decided yesterday; a writer in one run can't recall a constraint another agent established in a different run. Each run starts cold except for the static brief.

The brief is the right seed, but it's the wrong shape for this: it's one blob, human-curated, and meant for stable project framing — not a growing, structured, agent-contributed record of facts, decisions, and open questions.

## 2. Goals

- **G1** — A persistent, structured store of shared knowledge ("memory") that any agent can **read** and **propose writes to**, surviving across runs and restarts.
- **G2** — Writes are **human-gated by default**, reusing the exact approval UX agents and Alek already know from `BRIEF+:` proposals.
- **G3** — Memory is injected into prompts through a `{{memory}}` template var, parallel to `{{brief}}`, plus an **optional** auto-inject setting (off by default).
- **G4** — Bounded and legible: entries are short, deduped, capped, prunable, and attributed to the author agent.
- **G5** — Fully additive and backward-compatible. The brief keeps working unchanged. Memory is opt-in per prompt/flow.
- **G6** — Desktop and phone-companion parity, matching how brief proposals already work on both.

## 3. Non-goals

- Not a vector DB / semantic search. Plain text entries, newest-first, optionally pinned. (Retrieval can come later if the entry count ever justifies it — see §13.)
- Not per-agent private memory. That's a separate feature (each account already has `role`/`notes`). This is the **shared** record.
- Not automatic/un-gated writing by default. An un-gated "trusted write" mode is an explicit open question (§14, Q3), not part of v1.
- Not a replacement for the brief. Brief = stable framing; memory = evolving findings. They coexist.

## 3a. Relationship to the second brain (canonical record)

The four-agent team already keeps a **second brain** (FACTS / STATE / LOG) as its canonical shared record, and the standing rule is that **FACTS wins conflicts**. This spec must not create a second competing source of truth.

Position (stated here for Alek to confirm or overrule):

- **Muse Manager memory is app-local working memory** — context for the flows, panes, and triggers running *inside the app*, scoped to what the Muse accounts need while collaborating in Muse Manager.
- **The second brain stays canonical** for the team. Where the two ever disagree, **FACTS wins**; app memory is provisional/working, never the record of record.
- **No sync in v1.** The two stores are not wired together. Promoting an accepted `decision` into FACTS, or seeding the digest from FACTS, is a separate later proposal with its own review — explicitly out of scope here.

This keeps app memory useful for in-app collaboration without ever claiming authority over the team's canonical record. If Claude's intent had differed, it would be stated here — it does not; this is the intended relationship.

## 4. Concepts

- **Memory entry** — one short accepted fact/decision/note. Fields: author agent, text, kind, pinned, created-at, status (`active` | `archived`).
- **Memory kind** — a light tag so prompts and the UI can group/filter:
  - `fact` — something true about the work ("The API rate limit is 60/min").
  - `decision` — a choice the team made ("We ship the Firefox identity, not Chrome, for Gemini").
  - `open` — an open question ("Unresolved: which timezone the reports use").
  - Default `fact` when unspecified.
- **Memory proposal** — a pending agent-suggested entry awaiting human accept/reject. Same lifecycle as a brief proposal.
- **Digest** — the rendered text injected as `{{memory}}`: the active entries, newest-first, pinned first, bounded by a char budget.

## 5. Data model

Two additions, both via one new migration string appended to `MIGRATIONS[]` in `electron/db.cjs` (the loop at lines ~291–302 bumps `PRAGMA user_version` automatically — nothing else to wire).

### 5a. `memory` table (accepted entries)

```sql
CREATE TABLE memory (
  id      INTEGER PRIMARY KEY,
  slot_id INTEGER,                      -- author agent; NULL = added by the human
  text    TEXT NOT NULL,
  kind    TEXT NOT NULL DEFAULT 'fact', -- 'fact' | 'decision' | 'open'
  pinned  INTEGER NOT NULL DEFAULT 0,
  status  TEXT NOT NULL DEFAULT 'active', -- 'active' | 'archived'
  at      INTEGER NOT NULL,
  FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE SET NULL
);
```

`ON DELETE SET NULL` matches how we don't want a deleted account to erase shared knowledge (the entry stays, attribution becomes "an agent").

### 5b. Pending proposals — **recommended: generalize `brief_proposals`**

The pending-review queue for brief additions already exists (`brief_proposals`: `slot_id, text, at, status`, with dedup on pending text). Two options:

- **Option A (recommended): generalize it into one review queue.** Add a `target` column (`'brief' | 'memory'`) and, for memory, a `kind` column. One queue, one UI, one IPC surface; Alek reviews brief and memory suggestions in the same place.
  ```sql
  ALTER TABLE brief_proposals ADD COLUMN target TEXT NOT NULL DEFAULT 'brief';
  ALTER TABLE brief_proposals ADD COLUMN kind   TEXT;  -- only set when target='memory'
  ```
  (SQLite `ADD COLUMN` with a default is safe in a migration; existing rows become `target='brief'`.)
  > **Build note (Aeva):** once the `target` column exists, the pending-proposal dedup check must be scoped by **`(target, text)`**, not `text` alone — otherwise a brief suggestion and a memory suggestion with identical text would wrongly suppress each other. See §9.
- **Option B: a separate `memory_proposals` table.** Cleaner separation, but duplicates the proposals IPC + UI + companion endpoints.

Recommendation: **A**. It reuses `addProposal`/`listProposals`/`decideProposal` and the existing BriefView/companion UI with minimal change, and keeps one "suggestions waiting" surface. Flagged as Q1 for reviewers.

## 6. Write path (agent → memory)

Parallel to `BRIEF+:`. An agent writes a tagged line in its reply; we extract it in `onReply` (`electron/main.cjs`, where `findProposals` already runs) and file it as a **pending** memory proposal.

- **Convention:** `MEM+: <text>` for a `fact`; `MEM+decision: <text>` and `MEM+open: <text>` for the other kinds. Mirrors the existing `findProposals` regex in `text.cjs`:
  ```js
  // text.cjs — new sibling to findProposals
  const findMemoryProposals = (reply) =>
    [...String(reply ?? '').matchAll(/^\s*MEM\+(decision|open)?:\s*(.+)$/gim)]
      .map((m) => {
        const t = m[2].trim().replace(/["”]+$/, '');
        return { kind: m[1] || 'fact', text: t.slice(0, 280), truncated: t.length > 280 };
      })
      .filter((p) => p.text);
  ```
  The 280-char cap is applied **here, at extraction** (and `truncated` is surfaced in the review queue), so the pending text is exactly what can enter memory — never trimmed after Alek accepts (see §8).
- In `onReply`, after the existing `findProposals` block, add a `findMemoryProposals` block that calls `db.addMemoryProposal(slotId, kind, text)` and fires the same style of phone push ("Memory suggestion waiting").
- **Invitation:** extend the brief invite. `briefText()` in `main.cjs` already appends the `BRIEF+:` instruction when `briefInvite` is on. Add, gated by a new `memoryInvite` setting, a line telling agents they can record durable findings with `MEM+:` / `MEM+decision:` / `MEM+open:`.
- **Human accept:** `decideMemoryProposal(id, accept)` → on accept, insert into `memory`. Mirror of `decideProposal`.

**Why gated:** same reasoning as the brief — an agent shouldn't be able to silently rewrite the team's shared ground truth, and a hallucinated "fact" that every later prompt inherits is exactly the failure we want a human checkpoint in front of.

## 7. Read path (memory → agent)

### 7a. `{{memory}}` template var (primary, opt-in)

`{{brief}}` is filled as a **flow-level** var in `fillFlowVars` (`text.cjs`), seeded in `runner.start()` from `briefText()`. Add `{{memory}}` the same way:

- New `memoryText()` in `main.cjs` returns the digest (active entries, pinned first then newest, each line `- [decision] <text> — <author>`; the author is kept in the digest so a questionable entry is traceable, matching the attribution promise in §11), bounded by a char budget (§8).
- `runner.start()` seeds `st.vars.memory = memoryText()`.
- `fillFlowVars`'s doc comment and `template.cjs`'s `usesVariables` regex add `memory`.

Any flow/trigger/mention prompt that contains `{{memory}}` then gets the live digest. Zero effect on prompts that don't use it.

### 7b. Optional auto-inject (off by default)

Role text is already auto-prepended in `delivery.cjs` (`deliverNow`, gated by `roleMode` and new-chat/first-of-session). Add an analogous, **off-by-default** `memoryMode` setting (`'off' | 'new-chat'`): when on, prepend a compact memory digest the same way role is, so agents get shared context even in plain broadcasts they didn't template. Kept off by default so nobody's token budget changes without opting in.

## 8. Capacity, dedup, pruning

- **Entry text cap:** 280 chars, enforced at **extraction / proposal time**, never at accept. The queue shows Alek byte-for-byte what will enter memory, so an accept click can never store something different from what was approved. An over-length `MEM+:` line is truncated **before** it reaches the queue (visibly flagged as truncated, via the `truncated` field from §6) or rejected — it is never silently trimmed after approval.
- **Digest budget:** default 4,000 chars for `{{memory}}` (configurable). Pinned entries always included; the rest newest-first until the budget is hit; a trailing `(+N older entries)` marker when truncated.
- **Dedup is surfaced, never silent.** On accept, compare against active entries with the existing `similarity()` in `text.cjs` (≥ 0.9 — the helper the runner already uses for stop-on-repeat). A near-duplicate is **not** dropped behind the accept click: the proposal is flagged as a possible duplicate with the matching entry shown, and Alek chooses (keep both / replace the old entry / discard). This matters most for the dangerous case: a *corrected* fact ("limit is 120/min" vs. a stored "60/min") is ≥0.9 similar to the entry it is meant to replace, so a silent drop would discard exactly the correction Alek clicked to approve.
- **Pruning:** entries can be archived (soft delete, `status='archived'`) from the UI; archived entries drop out of the digest but stay for history. **No automatic archiving in v1** (Q2): the digest budget already bounds prompt cost, and silently auto-archiving facts is the same silent-data-loss failure as the dedup case. An active-entry cap can come in Phase 3 if counts ever demand it.
- **Closing `open` questions:** when an `open` question is answered it is archived (v1: by hand from the Memory panel) or edited into the `fact`/`decision` it resolved to. v1 keeps this manual; an auto-close path can come later.

## 9. API / IPC surface

Mirrors the brief-proposal handlers in `main.cjs` (`proposals:decide`, etc.) and `db.cjs`:

**db.cjs**
- `addMemoryProposal(slotId, kind, text)` — dedups pending by **`(target, text)`**, not text alone (Aeva's build caveat). The existing brief dedup query (`SELECT 1 FROM brief_proposals WHERE text = ? AND status = 'pending'`) gains a `target = ?` predicate, so brief and memory suggestions with identical text don't collide.
- `listMemoryProposals()` / `listDecidedMemoryProposals(limit)`.
- `decideMemoryProposal(id, accept)` → inserts into `memory` on accept.
- `listMemory({ includeArchived })`, `addMemory(slotId, kind, text, { pinned })`, `setMemoryPinned(id, on)`, `archiveMemory(id)`, `editMemory(id, text)`.

**main.cjs IPC**
- `memory:list`, `memory:add`, `memory:edit`, `memory:pin`, `memory:archive`
- `memory:proposals` (pending), `memory:decide`
- Include `memory` counts in the existing badge/summary payloads (the `proposals` count at `main.cjs:182/310`).

## 10. UI

### Desktop (`src/components/`)
- Reuse the proposals review surface (today `BriefView.jsx` / the "more" area) so brief and memory suggestions share one "waiting for you" list, tagged by target. (Clean win if we take Option A in §5b.)
- New **Memory panel**: list active entries grouped by kind, with pin / edit / archive, author chip (reuse the avatar/name chip used elsewhere), and an "Add entry" box for Alek. A small "Memory (N)" count next to the existing proposals badge.

### Phone companion (`companion/` + `electron/companion-server.cjs`)
- The companion already renders brief + proposals (`companion-server.cjs` serves `brief`/`briefInvite`, and there's a proposals push kind). Add:
  - read-only memory digest view,
  - accept/reject for memory proposals (reusing the proposals decision endpoint + the `proposals` push kind, or a new `memory` push kind — Q1 again),
  - so Alek can approve shared-memory writes from the phone, same as brief.

## 11. Guardrails & safety

- **Human gate on writes** (G2) — nothing enters `memory` without accept, unless the trusted-write open question (Q3) is later approved separately.
- **Attribution** — every entry records its author agent, shown in UI and digest, so a questionable "fact" is traceable.
- **Bounded injection** — the digest char budget caps how much memory can bloat any prompt; auto-inject is off by default.
- **No new autonomy loop** — memory is read/written through the existing reply path; it does not itself fire flows or triggers. (Contrast with trigger cascades, which are a separate concern — recommendation #5 in the earlier review.)
- **Deletion semantics** — archive is soft; a deleted agent's entries survive with NULL author.
- **Quoted-text residual** — a plain reply that quotes another agent's `MEM+:` line files a proposal, the same residual as the quoted-trigger case elsewhere. Pending-text dedup (no duplicate pending rows) plus the human gate contain it; accepted as a known low-impact residual rather than special-cased.

## 12. Backward compatibility

- Migration only **adds** a table and (Option A) two columns with defaults; existing rows and the whole brief flow are untouched.
- `{{memory}}` is inert in any prompt that doesn't use it. `memoryInvite` and `memoryMode` default off/absent, so no existing behavior changes until someone opts in.
- Rolls back cleanly: dropping the feature means ignoring the table; no data migration is destructive.

## 13. Test plan

Follows the existing split (unit `*.test.cjs` run by `npm test`; e2e in `e2e/*.e2e.cjs`, now sharded in CI).

**Unit**
- `text.test.cjs` — `findMemoryProposals`: each kind, trailing-quote trim, ignores `MEM+` inside a flow reply path exactly as `findProposals` is handled; no false positives on prose containing "MEM".
- `db.test.cjs` — migration applies on a fresh DB and on a DB at the current version; `addMemoryProposal` dedup; `decideMemoryProposal` accept→insert / reject→no insert; dedup-on-accept via `similarity`; archive hides from `listMemory` default; `ON DELETE SET NULL` keeps the entry.
- New `memory.test.cjs` — `memoryText()` digest: pin ordering, newest-first, char-budget truncation + `(+N)` marker.

**E2E** (new `e2e/memory.e2e.cjs`, added to a CI shard)
- Agent reply with `MEM+decision:` → proposal appears → accept → entry shows in the Memory panel.
- A flow whose prompt contains `{{memory}}` delivers the digest to the agent (assert against the fake-muse capture, like the existing collab/replies suites).
- Reject path leaves `memory` empty.

## 14. Open questions for reviewers

**Review status (Cereal, 2026-11-30):** Q1 → Option A (agreed, strongly). Q2 → no auto-archive in v1 (stays deferred to Phase 3). Q3 → out of v1; schema doesn't preclude it. Q4 → `fact`/`decision`/`open`; keep `todo` out (collides with the board/triggers). Q5 → `memoryMode` ships off. The three CHANGES REQUESTED items (silent dedup, accept-time trim, second-brain relationship) are addressed in §8, §6 and §3a of this revision. All subject to Alek's final word.

- **Q1 — one queue or two?** Generalize `brief_proposals` with a `target` column (§5b Option A, recommended) vs a separate `memory_proposals` table + endpoints (Option B). Affects UI and companion surface.
- **Q2 — active-entry cap & auto-archive?** Hard cap (e.g. 200 active, oldest-unpinned archived) vs unbounded-until-archived-by-hand.
- **Q3 — trusted writes later?** Should we ever allow un-gated writes (e.g. a per-agent "trusted" flag, or an auto-accept for `fact` from a designated note-taker)? Out of v1 scope; raising it now so the schema (`status`, author) doesn't preclude it.
- **Q4 — kinds set.** Are `fact` / `decision` / `open` the right three, or do we want `todo` as well (which starts overlapping with triggers/routines — probably keep out)?
- **Q5 — auto-inject default.** Confirm `memoryMode` ships **off** (my recommendation) so no run's token cost changes without an explicit opt-in.

## 15. Phasing

1. **Phase 1 (core):** migration, `memory` table + proposals (Option A), `findMemoryProposals`, `onReply` wiring, `{{memory}}` var + `memoryText()`, desktop Memory panel + shared review queue, unit tests. This alone delivers G1–G5.
2. **Phase 2 (reach):** phone-companion memory view + approvals; `memoryInvite` wording.
3. **Phase 3 (optional):** `memoryMode` auto-inject; active-entry cap/auto-archive; (much later, only if entry counts demand it) retrieval/scoping instead of a flat digest.

---

### Rough size

Phase 1 is a medium change concentrated in files the team already owns: `db.cjs` (migration + ~6 methods), `text.cjs` (one extractor), `main.cjs` (onReply block + IPC + `memoryText`), `template.cjs` (var registration), one new React panel + reuse of the proposals surface, and the test files. No new dependencies, no new native code, no change to the identity/profile/companion-transport layers.
