# S12i browser report and editor failures

Base `103fcaa7`; original browser evidence `e2e-b127d907.json`.

| Area | Direct risk | Evidence |
| --- | --- | --- |
| Report, Excel and nested transaction paths | Output/Map adoption, diagnostics, receipts and replay | `excel-output`, `header-detail-report-events`, `header-detail-report`, `nested-transactions` |
| Packaged timer and editor | Authentication, save/import/apply and authored rule order | `r02-schedule`, `script-events-editor` |
| TableOperator | Read refusal and continuation | `table-operator-reads` |

| Case | Class | Cause and disposition |
| --- | --- | --- |
| XF200 narrow Excel | (b) runtime, intermittent | Reproduced on the second pass. Capturing the exact Escape reply exposed VM time-budget failure after the retained wait. The host-owned terminal transfer introduced with the retained XF200 path (`1cc9abca`) now gets its own bounded serialization turn on the idle VM, not an extension to a guest rule. The browser verifies the completed reply before reading its Map. |
| S02 XF390 late failure | (a) stale oracle | The actual helper catch delivers the PDF assembled from completed blocks even on Map99 (`XF390.java:179–199,493–532,1051–1056`; `XF000.java:481–496`; S12f report follow-up `83f22416`). Require the Map-owned download, parse its bytes, check earlier blocks and absence of the incomplete row, and retain the diagnostic/replay and exact rollback checks. |
| I04 XF390 snapshot read | (b) runtime + (c) setup | The seed first opened a workspace before the legacy binding was installed. Seed afterwards. The verified legacy schema check then reached the workspace PRAGMA allowlist (`19eeb643`): permit read-only `index_xinfo` just as `index_info` is permitted. Keep the real immutable snapshot read, no shadow writes, and PDF content checks. |
| XF310 nested DELETE | (b) runtime | The retained late BD catch preserved the receipt and log, but the `#present` waiting reply projected logs without the accumulated diagnostics; terminal publication already projected them. Include the bounded diagnostic snapshot at the exact modal turn. Existing SQL/Map and diagnostic assertions unchanged. |
| R02 packaged server, four script editor cases, public TableOperator | (c) original auth-cascade candidates | All six passed on two independent fresh-host focused runs at `103fcaa7`. Original failures were at initial authenticated page/project admission, not at the timer, script order, or SQL oracles. No changes to these tests, auth policy or timeouts. |

Focused runs: **11/14** first, **10/14** second (added intermittent XF200 failure), then **14/14** after fixes, including the other four XLSX types. All seven containing browser files passed **61/61** at port 4443 with one worker. Direct consumers passed **606/606** across eight files. No guard events in the passing selections. Build, `npm run check` and `git diff --check` passed. No whole suite or gate run. Evidence: `.orchestration/s12i-reports/`.
