# WEB — real-runtime UI tests get a load-tolerant wait budget

## Disposition

Integrated in batch 1105a (coordinator fix). Test-only, not a `capabilities.json` item.

- **Branch:** `task/web-real-timeout`, from main `4cf85da3`. Implemented by the coordinator.
- **Independent reviewer:** `01a1a7e9-ccf3-746b-b2ee-f60b04f48a4e` (Sol xhigh), 1 round. **ACCEPT** at `8bbb37d3`, with no findings.
- **Integration:** cherry-picked as `9b040842` on `integrate/1105a`; ff-only.

## Problem and change

The R17 focused gate at `974598d2` failed `apps/web/src/RuntimePrompt-real.test.tsx` under machine load: a prompt button appeared after testing-library's 1 s default wait. The file passes alone (6/6). Seven web tests render against an in-process runtime (ProjectStore, QuickJS, SQLite) with that 1 s default. Each now calls `configure({ asyncUtilTimeout: 15_000 })` once at module level. The reviewer confirmed that no test uses the timeout to prove absence, that no other file has the pattern, and that Vitest's isolation keeps the setting per file.

## Evidence

The seven files pass, 72 tests (`--maxWorkers=2`); `npm run check` passes (2 pre-existing warnings). Integration full gate at `facc8b17ba7c`: PASS (`../.orchestration/gate-archive/1105a/facc8b17ba7c.json`). Units 8,392 passed, 4 skipped; browser 1,451 passed with no retries or skips (1,446 parallel, 5 exclusive; exact inventory). The tip held the web wait fix, O07 interpreter, O02 and R17. S03 workers ran only single-file vitest during the gate. main was fast-forwarded to `facc8b17`.
