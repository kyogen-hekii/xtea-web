# TF1 — checked, settled records reads and real committed-row checks

## Disposition

TF1 is integrated. It is test-only, with no production, gate or Playwright configuration change. It is not a `capabilities.json` item, so the ledger does not change.

- **Branch and worktree:** `task/tf1-records-read`, from `c24f1ce` (main with ER1), in worktree `testspeed-1028`.
- **Worker:** `01a185d2-8ca7-73d7-a119-17352b2ed56a` (Terra max), 2 turns.
- **Independent reviewer:** `01a18318-e986-7027-ab37-3d3538dd6991` (Sol xhigh), 1 round. It returned **Code PASS** at `a25bda9a` with no findings, on the condition of a fresh full gate on the integration tip.
- **Integration:** squash `d39be16` on `integrate/1029e`; ff-only.

## Why

Two full gates stopped on the same pattern: the TS1 gate in `6d85b5a`, and the ER1 gate in `c24f1ce`. In both, a spec parsed `GET /execute/<FN>/records` with `.json()` without checking the response. The read ran right after a UI save, while the completed run's follow-up requests were in flight, and the server refused it with 409. The test then failed as "reading 'map' of undefined", which hid the reason.

## What changed

- **`readRecords`** (`tests/e2e/support/read-records.ts`) takes a page or request context, a path, and `{ settle?, headers? }`.
  - It optionally runs `settled(page)`, asserts `response.ok()` with status and body, and returns the JSON.
  - It does not retry.
- **About 66 unchecked records reads** in 30+ specs now use it, including the two local `storedRows` wrappers in rule-events.
  - Reads after UI actions settle first. API-only reads do not.
  - Reads that deliberately expect a refusal keep their assertions: retained-owner 409s and invalid-filter 422s.
- **Three vacuous checks found and fixed** (coordinator decision).
  - Three "rows unchanged" checks in `argument-contracts.spec.ts` compared `undefined` with `undefined`. Their `/records` reads run the function's AR rules, which those fixtures make fail with 422.
  - They now read the target business tables directly from SQLite with a new `committedRows()` (`tests/e2e/support/business-snapshot.ts`), which excludes audit and versions.
  - Each baseline must first hold its seeded row.
  - With the real observation, all three pass, so no business row changed.
- **Unchanged:** other assertions, expected values and timeouts. `businessSnapshot` is unchanged too.

## Review

There were no findings. The reviewer confirmed:
- the assertions and timeouts;
- settling only after UI actions;
- the deliberate refusals;
- `committedRows` and the non-empty guards are real;
- no further vacuous comparison;
- the impact table and selection.

## Gate evidence

- **Focused at `a25bda9a`:** PASS (`.scratch/gate/a25bda9aa428.focused.json`). Browser: 111 cases in 38 specs (`docs/tasks/tf1-focused-cases.json`); preflight 2.
- **Integration full:** PASS on the integration tip `d39be16154c0` (`.scratch/gate/d39be16154c0.json`). Units: 5923 passed, 1 skipped. Browser: 1322 passed (1317 parallel, 5 exclusive), with no retries or skips; the inventory matched exactly. The full gate started while another worker was running a narrow vitest selection; nothing failed.

No deployment, remote push, original-source change or original-platform verification is claimed.
