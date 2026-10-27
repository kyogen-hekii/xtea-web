# M1 decisions and batch rules after 1027b1

## Disposition

Accepted after two review rounds. Process and decision-record change only; no product code, ledger status or decision outcome changed.

- Branch: `task/ops-rebuild-1027`; commits `23c15c0` (M1 decisions), `57c8ce7` (batch rules), `ec299da` (review fixes). Base `b90d79d`.
- Coordinator: Claude Code session at the user's request (2026-10-27).
- Independent reviewer: `01a17d1f-021f-7074-8171-cef74cc84381` (Sol xhigh). Read files, sources and submitted JSON; did not run tests.

## Changes

- [M1 decisions](../../milestones/m1-decisions.md): nine user decisions (D1–D9) and four missing materials or human-run environments (X1–X4). Each entry names the criteria it stops, and the work that does not depend on it.
- `.agents/skills/xtea-orchestrator/SKILL.md`, `AGENTS.md`:
  - Only the criteria named under an entry are parked.
  - A batch takes at most one investigation, and does not start when no work can be finished.
  - Worker turns have a 60-minute budget, which is not a hard wall-clock limit.
  - A review round is limited to about 1,500 lines or about 10 specs. A checkpoint is reviewed and recorded without promotion.
- `docs/gate.md`: the 10-spec limit sets the size of a round; a missing direct risk is still blocking.

## Findings and fixes

- RV-OPS-01: RangeKey was described as effective in 1.3.36. Corrected: the observations show dormant attributes.
- RV-OPS-02: checkpoints had no acceptance or recording path. Added step 3 scope, the step 5 record and resumption order.
- RV-OPS-03: the rules could park engineering work as a decision. Parking is now limited to the named criteria. The R02 precedence entry was removed, and the numeric entry was narrowed to the integer-array `-0` case.
- RV-OPS-04: missing materials read as decided postponement. Added a status column, and postponement is now a recommendation.
- RV-OPS-05: the O09 inputs were missing. Added the matching Modeler distribution and the immutable original copy.

Round 2: all five resolved, no new findings.

## Gate evidence

Docs tier: `ops-rebuild-1027/.scratch/gate/ec299daa0ce7.json` PASS (check only).
