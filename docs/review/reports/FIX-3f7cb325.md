# FIX-1118a — HTTP retries and timer cancellation from original captures; terminal HTTP resource bounds; ADR 0009 for the BatchField DATE and response size (batch 1111a)

## Disposition

Fixes the differences O09 found in its 1113c checkpoint (W17, W19, BatchField). No ledger status changes.

- **Branch:** `task/fix-1118a`, record docs/tasks/FIX-1118a.md, which includes the exhaustive HTTP bound/failure table.
- **Worker:** `01a1eb72-d1e6-70ea-b373-caa37cea69b5`.
- **Independent reviewer:** `01a1d067-6254-7594-9954-57505ba6c0f8`, rounds 1–5 (RV-FIX-1118a-1111A-01..06). **ACCEPT** at `3f7cb325`.
- **Integration:** `597673a6`, `git diff 983756b3 3f7cb325` applied onto the O09 1118a squash `b5477643`. Composition made by the coordinator:
  - application-timer-execution.test.ts keeps FIX-1118a's cancel flow together with FIX-1113b's C5.3 attribute expectation. While the cancelled run is still waiting, the published Session is the last checkpoint.
  - application-zip-terminal.test.ts now expects the parent's executed Session attribute to survive the terminal unwind, per FIX-1113b's contract.
  - Three W19 reader hashes were re-pinned.
- `c49b20ca`, the coordinator's model-settings commit (gpt-6.2-sol, at the user's request), is in the same gated tip.

## What was fixed or recorded

| ID | Disposition |
| --- | --- |
| O09-1113B-30 | A broken-response GET is retried as the original's HttpClient 4.1.2 does (four sends). The rule lives in the shared adapter, and every attempt re-checks the D5(a) allow-list and keeps every bound. |
| -32 | A timer cancellation reaches AFTER and rearms. Explicit commits after a cancel stay durable, and RETURN_MESSAGE is still consumed. |
| -33 | ADR 0009: a NULL BatchField DATE stays empty, with native capture evidence. |
| -31 | ADR 0009, Web resource limits: all 18 Web-imposed HTTP size/count bounds are structured terminal refusals, including DNS answers, headers, trailers, chunks, redirects, outbound size and ZIP XML nodes/depth. Ordinary network, protocol and input failures stay non-throwing. |
| -29 | Untouched; waits on D20. |

## Review findings

| ID | Finding | Fix |
| --- | --- | --- |
| RV-01 | An explicit commit after a cancel was voided. | Real commits stay durable. |
| RV-02 | The HTTP bound relied on a guest throw. | Terminal refusal at the shared boundary. |
| RV-03 | A cancel skipped RETURN_MESSAGE consumption. | The original's consumption order. |
| RV-04 | A header overflow was an ordinary error. | Terminal refusal. |
| RV-05 | A DNS answer-count overflow was an ordinary error. | Terminal refusal, plus the exhaustive bound table. |
| RV-06 | The ZIPADRS button path was untested. | Eight direct tests; the runtime was already terminal. |

## Gate evidence

- Integration full gate `c49b20ca5d4e`, which also covers O09 1118a:
  - tooling, check, build and preflight passed;
  - units: 18,744 passed, 144 expected failures, 4 skipped, 7 failed.
- The 7 failures were load timeouts: script-syntax RV-02 (503 while busy), filter-groups, numbering journal, the O09 producer readiness case and three RV10 PDF byte cases. All five files pass alone (131 tests).
- The coordinator then ran the complete browser suite on the same build (gate-archive/1111b-e2e-c49b20ca.log):
  - 1,578 passed in parallel;
  - the 5 exclusive project-backup cases passed alone;
  - the 3 failures (o01-model-journeys B XF110, o01-generic-execution:208, prompt-list:650) pass alone: 33 cases.
- Integrated without a rerun, following the standing load-flake instruction.
- Two earlier gates are superseded:
  - `b5477643b332` (O09 1118a alone): units passed (18,652); its browser phase stopped at a load timeout in check-list:374, which passes alone.
  - The first composition attempt failed in the timer and ZIP tests before the coordinator's composition fix.
