# R02 — XF000 timer and console (implemented)

## Disposition

**Implemented.** All 71 cases in the [task](../../tasks/R02.md) are done. Compatibility with the original is unverified. This completes the checkpoints [R02-93aa2ef8](R02-93aa2ef8.md) (rounds A and B) and [R02-75243a9b](R02-75243a9b.md) (round C).

- Worktree `r02-1028a`; branches `task/r02-1028a` (rounds A–C) and `task/r02-1028b` (rounds D–E and fixes).
- Worker: `01a17ee6-0315-717e-9e30-1384182c6d10` (Terra max).
- Independent reviewer: `01a17f1f-8cc0-73fb-bb28-cdb2772409d9` (Sol xhigh), static review. Verdict: no blocking findings remain across the 71 cases and the Q1–Q6 scope. R02 can be promoted once the focused and integration full gates pass.
- Reviewed SHA: `4d4ecdc7dad394ee99fd9962538e621422ea21c2`. It was merged with main as `7e5107b`; the only conflict was an import block.
- Integration: squash `63f5b1b`; full-gated tip `c3b94e0987f1` (with S12 CP2A); ff-only.

## Rounds D and E

- **Ownership and output.**
  - Nested and sequential console ownership; consoles can nest inside consoles.
  - Routed child calls from a tick, and private PDF output.
- **Lifetime.**
  - Owner lease and heartbeat; restart without auto-resume.
  - Project isolation; stopping an ancestor from a child.
- **Safety and diagnostics.**
  - Q5 abort, exceptions and quotas, and a fresh per-tick budget.
  - Raw RETURN_CODE validation before a child-99 replacement.
  - Refusal of timer children from a clean CHECK preview, with parent recovery.

Native differences Q1–Q5 are recorded in the task. Durable logs belong to O04 and progress to S25; both are outside M1.

## Findings and fixes (rounds D–E)

- RV-R02-D-01: sequential child consoles kept the previous conditions. Covered by tests, and a stale Stop error on a later sibling was suppressed (`308e7ca`).
- RV-R02-E-01: a child's 99 bypassed raw RETURN_CODE validation (`4d4ecdc`).
- RV-R02-E-02: the refusal at the preview boundary was untested (`4d4ecdc`).

The re-review found all three resolved, with nothing new.

## Gate evidence

- Focused at `4d4ecdc`: PASS. Browser 82 passed; units 5482 passed / 1 skipped.
- Integration full at `c3b94e0987f1`: PASS. Units 5789 passed / 1 skipped; browser 1316 passed (1311 parallel + 5 exclusive, no retries or skips). Archived in `.orchestration/gate-archive/1028a/`.

No deployment, remote push, original-source change or original-platform verification is claimed.
