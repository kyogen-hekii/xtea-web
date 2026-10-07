# Batch 3/4 — R28–R31 integration

Accepted code: `aa86d4de8a79f92ba204b984779a7c30a90c1dfc`, base `7e1e9897412d0121669467be1d46da0f5321fbbf`.
Integration worktree: `../../worktrees/xtea-web/integration/1007b3`.

Independent integration reviewer: `01a116ca-08b4-77d8-9cff-52b40ba51fff` (`openai-codex/gpt-6-astra:low`). Verdict: no blocking integration findings. Reviewed fixed code, worker reports, conflict-resolution diff, source and submitted gate; no independent test execution. Coordinator merge self-checks are separate.

Resolutions preserve R28 InputDialog prompts and R29 offer retention; R29 asynchronous query/boundaries and R30 selection contract/Map graph; R29 reviewed XF200 route→code→reread ordering over duplicate methods; both validated request action aliases; additive R31 keyboard/focus controls.

Initial integration gate `.scratch/gate/7a264dbee51e.json` failed: a merged stale `pending.dialog` identifier in the extracted query generator caused check/unit/one browser failure; three new R29 tests expected pre-R30 generic MENU messages; legacy prompt test parsed all logs as JSON despite newly propagated child messages. `aa86d4d` uses `selectionDialog`, asserts source-backed code messages while retaining routing assertions, and checks the child message plus structured log independently. No product requirement/test protection removed. Independent integration review accepted these resolutions.

Final evidence: `.scratch/gate/aa86d4de8a79.json`: clean **full PASS**, check/build successful, unit **1217 passed, 1 skipped**, E2E **255 passed**. Initial failure evidence is retained; this report does not substitute for gate JSON.

All four available implementations are integrated, but whole-item statuses remain **partial** due to enumerated owner/adaptor dependencies in item reports. Compatibility remains **unverified**; no distribution/Mac or sample-wide completion claim. No deployment, 4317 restart, remote push or history rewrite.
