# M08 — implemented, original compatibility unverified

- Reviewed SHA `ffe5fe73936cd2ed3f669f5ee440dac155ee7f46`; squash `eb9707f`, reviewed locator correction `3a43a23`; accepted integration tip `8db0657e7407`.
- Worktree `m08-1015b2`; worker `01a13fe0-945c-730e-8fa1-ccabac43ea20`; escalation `01a14031-eda9-700c-860e-7b10f88ad8a7`; reviewer `01a1400d-28d2-77c0-a922-bff170ca9138`.
- Independent reports: worktree-root `.orchestration/m08-1015b2-review1.md` through `review4.md` (same prefix). Final verdict: no blocking findings.

| Checklist (`docs/tasks/M08.md`)                      | State                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| 1 field CRUD/order/attributes and identity           | Integrated/tested                                                        |
| 2 native origin and PK effective rules               | Integrated/tested; NotNull remains independent                           |
| 3 common domains and native roundtrip                | Integrated/tested, shared type adapter and versioned provenance recovery |
| 4 dependency/persistence/data protections            | Integrated/tested                                                        |
| 5 unit/import/storage/browser failures and narrow UI | Integrated/tested                                                        |

Evidence details: `docs/tasks/M08-evidence.md`, `M08-review1-fixes.md`, `M08-review2-fixes.md`.

Blocking findings fixed: RV-01 unknown source/template I/O metadata deletion; RV-02 deleted domain provenance reuse; RV-03 invalid native BasicType vocabulary; RV-04 legacy pre-dictionary shared domain loss on export. Regression cases cover each; uncertain recovery now reports diagnostics. Integration full gate found an ambiguous old description locator, isolated on the worker branch and corrected without changing assertions; independently reviewed at final SHA.

Gate JSON `.scratch/gate/ffe5fe73936c.json`: quick PASS, 2839 unit passed/1 skipped, 31 E2E passed. Integration `.scratch/gate/8db0657e7407.json`: full PASS, 2931 unit passed/1 skipped, 631 E2E passed. External archive `.orchestration/gate-archive/1015b2/`. Original GUI, distribution and Windows/Mac comparison remain unverified; no deployment claim.
