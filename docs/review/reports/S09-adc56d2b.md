# S09 — XF390 shared transaction resumption

- Reviewed: `adc56d2bc9982b678b0eaa199542f9dfc5610ec7`, base `650cdfc349a592ca90f2c89c193b7c265100328b`.
- Integration: `c6d1c6ca3f9af83a8d8d601d9302a71ae3f2148f`, fast-forwarded to local main.
- Worker: `01a15931-4cda-7325-9f6c-16ec637739f2`; independent reviewer: `01a1593c-d9de-7098-85f4-fa607350277c` (read-only source/code/submitted evidence review; no reviewer test execution).
- Verdict: PASS for available criteria, no blocking findings or fixes required. Existing production transaction glue satisfied the added tests; no production changes.

## Checklist

1. Source-backed lifecycle matrix — implemented: XF390.java:493–565,835–1017 and Session.java:3289–3328; ordinary 01/99 distinguished from errors/cancellation.
2. Shared parent/child boundaries — available criteria implemented; external subDB remains blocked by I04/I05 connection/shared transaction/recovery design.
3. Business/audit/revision/Session consistency — implemented, separate-connection checks before/after commits, output failures, retry and numbering preservation.
4. Ownership/stale replies/concurrency — implemented, project/client/user/run checks and committed concurrent update preservation.
5. Imported/Web composite-key definitions and browser recovery — implemented for modern/legacy XF390, nested SAVE/reload/correction/parent cancellation.
6. Source/test mapping and evidence — implemented in `docs/tasks/S09-20261020-evidence.md`.

## Gate evidence

- Worker `.scratch/gate/adc56d2bc998.json`: quick PASS, 254 units, 13 E2E; both required specs included.
- Integration `.scratch/gate/c6d1c6ca3f9a.json`: full PASS, 4893 unit passed / 1 skipped, 956 E2E passed. Initial invocation rejected Node 26 before tests; rerun used supported Node 24.19.0.

S09 remains **partial**, compatibility **unverified**, solely for I04/I05 implementation dependency. Original GUI/DB-history, Windows/Mac and restart recovery comparisons are not claimed. Recommendation: settle the shared external connection and crash-recovery contract before resuming blocked criteria. Raw independent report retained outside Git in orchestration delegation logs.
