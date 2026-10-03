# E14 — parked, not integrated

- Worktree retained: `../../worktrees/xtea-web/e14-whole`, branch `task/e14-whole`.
- Worker: `01a1000e-8767-70a8-9503-9269dc56b7dc`; reviewer: `01a100b0-25d3-73a2-a99d-8ec5e5bfdf95`.
- Reviewed SHA: `de7bdc35aff354925cc169d2e9914985d6293899`.
- Gate quick PASS: `.scratch/gate/de7bdc35aff3.json`; archived under `../../worktrees/xtea-web/.orchestration/batches/batch-2-whole-items/` (unit 398, E2E 28).
- Independent review: **blocking findings remain after round two**. No integration commit.

## Checklist (`docs/tasks/E14.md`)

1. Canonical scan present; full native projections blocked by E04/E05/E11.
2. Field lookup/live navigation present; same-attribute hit navigation RV-04 resolved in review.
3. Replacement remains blocked: RV-01, RV-05, RV-07 below. Native-dialect/SQL adapters additionally depend on E09/E18.
4. Bookmarks remain blocked: RV-06; shifted keyboard RV-03 resolved. Missing native identities remain a dependency.
5. Candidate unit/browser evidence exists, but counterexamples below are not covered; no acceptance claim.

## Final blocking findings

- **RV-07 (P1):** delimiter splitting treats `VIRTUAL` inside `VALUES(A;VIRTUAL;B)` as a top-level flag, changing a physical field to virtual. Similar false `HIDDEN` detection inside caption arguments. Use the shared nesting-aware option tokenizer and test literal option values versus actual flags.
- **RV-01:** native XF310 columns are projected into root and detail columns; one-sided replacement leaves the other canonical copy stale. Synchronize both directions with native import/save/reload regression.
- **RV-05:** validation requires a changed CALL action to remain CALL, rejecting valid `CALL(CHILD)` → `EXIT`. Separate destination validation from valid action transitions.
- **RV-06:** bookmark identity can switch from action to metadata after a sibling deletion, deleting a bookmark whose target still exists. Resolve identity without switching based on siblings; test shared metadata with distinct actions.

Round-two RV-02 literal replacement, RV-03 shortcut and RV-04 match navigation were resolved. Full reports: `E14-review1.md` / `E14-review2.md` in the external batch evidence directory.

Coordinator disposition: park rather than integrate unsafe partial work. Recommended next step: explicitly resolve all four canonical blockers and regression-test before reselecting; then reassess native projection/parser dependencies. Ledger remains **partial**, compatibility **unverified**; main retains only earlier E14 foundations.
