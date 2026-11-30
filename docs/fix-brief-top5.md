# Muse Manager — Top-5 Fix Brief (Alek's order, Nov 30, 2026)

Source: four-agent code review of main @ 263ede8 (Milk, Boo, Cereal, Aeva).
Process: builders build on branches, reviewers review (Cereal: memory; Aeva: flows),
one approval ships, then merge to main. Alek's word started this; no further approval needed per fix.

## Fix 1 — Enforce the proposal gate on the memory API (Cereal #1) — Branch A (Milk)

- companion-server.cjs decide/resolve routes (~268–279) call handlers (main.cjs:328–337)
  that take no device. Any paired token can accept/dismiss any proposal, incl. its own.
- resolve action 'replace' archives whatever matchId arrives (db.cjs:887) without verifying
  it is the surfaced duplicate.
- Fix: pass the authenticated device into both handlers; refuse untrusted devices exactly
  as add/supersede do (main.cjs:344–368). Preserve the desktop IPC path (the human in the
  app is the gate there — no device exists). Verify matchId against the match recorded
  for that proposal before archiving.

## Fix 2 — Make failures loud

- 2a Companion (Boo #2) — Branch B (Boo): api() gets an AbortController timeout;
  loadMore Promise.all → allSettled; failed refresh shows a stale / last-updated marker.
- 2b Flows (Aeva #3, #5) — Branch C (Milk): reply timeout = step failure, not an empty
  reply (runner.cjs:196–198); a trigger is marked "ran" only after a successful start,
  and repeat failures surface (main.cjs:717).

## Fix 3 — Survive restarts

- 3a Companion (Boo #1) — Branch B (Boo): one TTL sweep interval covering the idempotent
  map (companion-server.cjs:59), SSE/pane tickets (companion-auth.cjs:56), and uploads
  (server:220); staged files deleted when their entry expires.
- 3b Flows (Aeva #2, #4) — Branch C (Milk): persist run state (runner.cjs:59 in-memory Map
  → DB) so a restart resumes or closes out in-flight runs instead of orphaning them as
  "running"; routines missed while the app was down surface on next launch (main.cjs:750, 1391).

## Fix 4 — MEM+ retirement + memory search

- 4a DONE Nov 30 (Milk): memoryInvite flipped true→false in the live settings DB
  (verified read-back). MEM+ extraction is off in the running app.
- 4b Keyword search (Cereal #3) — Branch A (Milk): searchMemory (db.cjs:917–920) splits
  the query into terms, escapes LIKE wildcards (% _ \), matches all terms, ranks by
  terms matched then recency. Also align the MemoryView toggle with the backend default
  (checked only when explicitly true).

## Fix 5 — Keep-current path (Milk) — Branch C (Milk)

- The packaged-only updater never fires for the checkout install. Add an in-app check
  (on launch + every 6h): git fetch in the app directory, compare HEAD to origin/main,
  surface "update available" in Activity, one-click pull + relaunch. No silent auto-pull.

## Branch map (merge order A → B → C; rebase before merge if regions collide)

- A `fix/memory-gate-and-search` — Milk builds, Cereal reviews. Files: electron/db.cjs,
  electron/main.cjs (memory handlers), electron/companion-server.cjs (memory routes ONLY),
  src/components/MemoryView.jsx (toggle), tests.
- B `fix/companion-reliability` — Boo builds, Cereal or Aeva reviews. Files:
  companion/app.js, electron/companion-auth.cjs, electron/companion-server.cjs
  (sweep regions ONLY — stay out of the memory routes).
- C `fix/flow-reliability` — Milk builds, Aeva reviews. Files: electron/runner.cjs,
  electron/main.cjs (routines/triggers/updater-check), electron/db.cjs (run state).
