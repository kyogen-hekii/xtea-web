# FLAKE-1118 — structural fixes for load-timeout browser cases (batch 1111a)

## Disposition

Test-only. input-dialog.spec.ts:1085 (S23 XF390 typed bindings with a real PDF) stopped three integration gates on 2026-11-18 by exceeding its unchanged 30 s timeout under load. The journeys are split by binding and the large paging seed is batched, with every criterion of the old journeys still asserted somewhere. No product, timeout or retry changes.

- **Worker:** `01a1ec90-f637-7113-93ed-74854fa8e6cc`. The coordinator made the RV-05 fixes (`11d05898`, `0e976f14`).
- **Independent reviewer:** `01a1d067-6254-7594-9954-57505ba6c0f8`, rounds 1–5 (RV-FLAKE-1118-1111A-01..05). **ACCEPT** at `0e976f14`.
- **Integration:** `cb3f1ec2`, squash of `a6153af4..0e976f14`.

## Criteria kept after the split (review findings)

| ID | Criterion restored |
| --- | --- |
| RV-01 | Multiple rollbacks in the same run, for Web, Modern and Legacy, with the final Map, committed rows, audit and versions. |
| RV-02 | The next detail dialog is shown and focused before each API fast-forward. |
| RV-03 | XF290 first-half replies and replays are continued through the child and parent commits; Preview shows no output and leaves the DB unchanged. |
| RV-04 | Checklist Space goes to focus placed before a settle, without refocusing. |
| RV-05 | The first-half run's committed output is exactly one PDF, and its text is read. |

## Timings

Peak four-worker durations: 16.6 s against a 30 s limit, and 29.5 s against a 60 s limit (XF390 checklist). Before the fix: 31.8 s (timeout) and 37.2 s. filter-history (52.2 s against a 150 s limit) was left unchanged.

## Gate evidence

See docs/review/reports/O09-4902f566.md: integration gate `47b5a0a4040c` plus the coordinator's complete browser run, 1,595 + 5 passed. input-dialog no longer appears among the load failures.
