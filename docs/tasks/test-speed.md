# Unit-test speed plan

Created 2026-10-28 from a read-only analysis of the gate unit logs (full runs `98de993599a6` on a quiet machine and `3a6d013cacce` under load). The user approved items 1–4 below. Changing the focused gate's unit selection was **rejected**: focused and full gates keep their current unit scope.

## ER1: fresh Playwright data root per invocation

**Design.** Each ordinary Playwright command, including `--list`, creates an empty `.scratch/e2e-runs/run-<13-digit epoch-ms>-<controller-pid>-<32 hex>` directory. An explicitly set `XTEA_E2E_DATA_DIR` opts into that path instead; it must be disposable and may already contain data. The config publishes an absolute (Windows extended-length) root and controller PID in reserved `XTEA_E2E_RUN_ROOT` / `XTEA_E2E_RUN_OWNER_PID`; the server, owner setup and browser consumers use `tests/e2e/support/data-root.ts`. The installed Playwright 1.63 controller forks its loader and workers with the controller environment (`runner/index.js` ProcessHost), and both reload the config (`common/index.js` deserializeConfig and worker `_loadIfNeeded`). Per the coordinator's decision, the initializer reuses the published value when the stored owner PID equals its own PID or its parent PID, without matching Playwright entry paths or requiring IPC. Other inheriting processes, including a nested CLI spawned from a worker, create a fresh root. A separate Playwright command started directly by the controller would inherit the controller's root under this rule. The two-worker `data-root.spec.ts` verifies the provisioned owner and server-created project files against both workers' root. Separate-server specs retain their own `XTEA_DATA_DIR`.

**Gate choice.** Do **not** share a default root across preflight, inventory, parallel, exclusive or focused invocations: each Playwright command starts empty, preventing preflight artifacts and prior phases from affecting the catalog or masking cross-run dependencies; no phase is entitled to another phase's projects. `--list` creates its own empty root too. The gate explicitly passes `XTEA_E2E_DATA_DIR` only to browser commands, so a deliberate override instead shares that path across those invocations. A fresh full integration gate remains required. Browser-support units are under `tests/e2e/support`, not Vitest's apps/packages include. `tools/gate-browser-data-root.test.mjs` invokes them in a fresh Node subprocess during gate tooling; they may also run explicitly. The existing unit-input guard remains fail-closed for config dependencies on browser support.

**Retention.** At initialization, only direct children matching the exact generated-name pattern are considered; the newest three matching plain directories, the current root, anything six hours old or newer (by the later of name timestamp and directory mtime), and live/uncertain controller PIDs are retained. `lstat` excludes symlinks/junctions; a missing stable parent or candidate inode fails closed. RV-ER1-01 follows the TS2 retained-copy pattern: atomically rename each eligible directory to a unique, unsweepable `.xtea-quarantine-<UUID>` sibling, then verify twice that its plain-directory device/inode, absent pin, age, owner liveness and parent identity still match. The parent identity is also checked before the claim. Mismatches and failed or partial deletions are logged and retained at the tombstone, never renamed back. A nonrecursive lock serializes sweeps and explicit selections of generated roots: explicitly selecting such a root writes a permanent `.e2e-preserve` pin, including for nested paths and resolvable junction/symlink aliases. A stale lock stops pruning and causes an explicit generated-root selection to fail safely; inspect it before manual removal. Quarantined or partially deleted tombstones require manual inspection and cleanup. Node lacks handle-relative atomic deletion, so an adversarial swap of the parent, or of a tombstone after the final check, remains a race. Old `.scratch/e2e-projects`, `.old-*` directories, unrelated names and external paths are never swept. PID reuse and uncertain probes favor retention. Historical S12 reports below and in `docs/tasks/S12.md` describe the locations actually used at the time.

### ER1 change → consumer → test impact

Searched every occurrence of the old root, the `businessSnapshot` and `prepareHeaderDetailInput` callers, owner provisioning, child server environments and the gate's separate Playwright commands. In the table, `name:line` means the test registration in `tests/e2e/name.spec.ts` on this revision; one real case of each named registration is selected below, including each distinct direct-access site. Full variant matrices remain integration work. The shared atomic switch necessarily crosses more than the roughly 10-spec review guideline: leaving any old direct consumer on the old root would break it. This is a focused risk inventory, not permission to omit any row or treat unrelated callers as coverage.

| Changed surface | Direct consumers and operations | Targeted case / unit evidence | Exclusions / risk |
| --- | --- | --- | --- |
| RV-ER1-01 claim, verify and quarantine | Root initialization's automatic sweep, explicit-root pin/lock, concurrent runs and existing retention rules | `data-root.unit.ts`: pre-claim directory/junction replacement, post-verification source/tombstone replacement, changed parent/marker/age/liveness, absent inode, partial deletion and second sweeps, plus existing age, junction, pin and concurrent-run cases | Claimed mismatches and partially deleted tombstones require manual cleanup; adversarial parent or post-check tombstone swaps remain residual races. |
| RV-ER1 direct-parent root propagation | Playwright config, owner setup, web server, browser workers, nested CLI, direct DB consumers and own-server owner fixtures | `data-root.unit.ts`: real direct child and nested grandchild; `data-root.spec.ts` both worker cases; fixed `workspace`/`header-detail` preflight; `application-apply:54`; `auth-session:53,582` | Explicit coordinator decision replaces the Playwright entry-path match; other direct consumers retain 4eb715ca focused coverage and await fresh integration. |
| Root initialization, inheritance, pruning and explicit override | Config and `.scratch`-based handoff/issues config recipes, server `XTEA_DATA_DIR`, owner credentials/state, two loader/worker processes, manual and nested CLI; long Windows SQLite paths | `data-root:11` both cases; `node --import tsx --test --test-concurrency=1 tests/e2e/support/data-root.unit.ts` | Standalone support units are not Vitest inputs. Abrupt parent death and real Mac remain risks; dangling explicit aliases fail closed. |
| Gate environment and phase isolation | Preflight, inventory, parallel and exclusive commands, focused command, unit-env secrecy | `tools/gate.test.mjs` browser-only env/ordering; `tools/gate-browser-data-root.test.mjs` runs the support units in tooling; preflight `workspace` and `header-detail`; `data-root`; exclusive `project-backup:54,257` | No gate is run by this worker. The coordinator must run focused and then fresh full integration; default phases do not share data. |
| Owner local recovery and auth DB | `auth-session` rejects the current shared root and checks a numbered DB behind a cross-origin iframe; `localOwner` also provisions/recoveries separate auth/restart servers and `timer-server.ts` | `auth-session:53,252,582`; `concurrency-recovery:171`; `r02-recovery:17,320`; `r02-schedule:126`; `r02-nested-console:9` | These tests retain their own `XTEA_DATA_DIR`; they exercise the changed shared owner guard without moving their isolated server data into the common root. |
| Apply, backup and design preview | Direct business SQLite, backup directory and journal, restore/cancel/catalog and side-effect-free snapshots | `application-apply:54`; `project-backup:54,257`; `definition-preview:100`; `project-assets:139`; `o01-generic-execution:16,205,513` | Backup runs without concurrent project creators. Other variant matrices remain for full gate. |
| Shared business snapshot | `business-snapshot.ts` for ordinary and child header/detail and O01 authoring | `header-detail:7,265`; `o01-generic-execution:16,205` | Fixed preflight additionally exercises header-detail lifecycle. |
| Aggregate/checkpoint and retained-call raw SQLite | `aggregate-numbering-delete`, `aggregate-review`, `call-lifetime`, `nested-transactions`, `record-continuation`, `record-phase-veto`, `rule-events` | `aggregate-numbering-delete:19,126`; `aggregate-review:250`; `call-lifetime:151,1161`; `nested-transactions:12,79,228`; `record-continuation:95,219`; `record-phase-veto:15`; `rule-events:590` | Different repeated variants use the same migrated expression; the full suite covers their matrices. |
| Dialog/checklist snapshots and child server | DB/audit inspection in checklist, option, input and keyboard tests; XF390 `input390` snapshot helper | `check-list:373,548,734,998`; `option-dialog:424,642,902`; `input-dialog:235,462,598,836,1036,1174,1210`; `keyboard-controls:727` | One selected variant per distinct registration; all UI paths in other variants remain pending full. |
| Binary direct SQLite | Aggregate, batch, BLOB, display, group, selection and concurrent read/save | `native-binary-aggregate:16`; `native-binary-batch:16`; `native-binary-blob:11`; `native-binary-display:16`; `native-binary-group:16`; `native-binary-read-review:188,300`; `native-binary-selection:16` | Imported/Web variants share each exact root call; full covers both. |
| Reports and arguments | Raw business/audit snapshots during report transactions, report references, XF390 report events and nested report returns | `report-transactions:15`; `report-events:28`; `header-detail-report-events:21`; `argument-contracts:434`; `header-detail-report:19` | Dynamic report variants use the same site; full covers them. |
| Sub-DB snapshots and child commands | CLI `XTEA_DATA_DIR`, snapshot file, main DB and restore in all migrated binding/evaluator consumers | `subdb-binding:11`; `subdb-apply:12,104`; `table-evaluator:12`; `table-operator-reads:12`; `prompt-list:69,237,363`; `header-detail-report:19`; `r14-record-controls:36,220,1116,1258,1433` | The distinct prompts, record controls, reads and binding sites are included; full covers remaining permutations. |

### ER1 local evidence and focused handoff

On Windows/Node 24.19, `npm run build` passed (local staging only), as did `npm run check` (the existing unused-`DatabaseSync` and `no-unsafe-finally` warnings). `node --import tsx --test --test-concurrency=1 tests/e2e/support/data-root.unit.ts` passed **10** unit cases, including real concurrent owner processes, a second IPC-launched command, junctions and a long SQLite path. `node --test --test-concurrency=1 tools/gate-browser-data-root.test.mjs` passed its tooling wrapper and its nested support cases; `node --test --test-concurrency=1 tools/gate.test.mjs` passed **18** tooling cases. `npm run test -- apps/server/src/owner-credentials.test.ts apps/server/src/project-backup.test.ts --maxWorkers=2 --no-file-parallelism` passed **23** Vitest cases. The real two-worker `data-root.spec.ts` probe passed in both generated and explicitly supplied roots; its two worker markers had different PIDs and the same server/owner root. `auth-session.spec.ts --grep 'isolated owner helper refuses' --workers=1` also passed against an explicit direct scratch root, including its ordinary and extended-length Windows spellings. The same two cases passed using `npx playwright test --config .scratch/er1-inherited.config.ts tests/e2e/data-root.spec.ts --workers=2 --retries=0 --forbid-only`: this exercised the documented `.scratch`-based inherited configuration, with the staged-command slot pointed at the just-built `dist` for this check. The recipes now resolve global setup absolutely because their config directory is `.scratch`. A separate Playwright invocation of the fixed preflight (`workspace.spec.ts header-detail.spec.ts --grep '@gate-preflight' --workers=2 --retries=0 --forbid-only --max-failures=1`) passed **2** cases.

The exact **73** selected direct-consumer cases and grep prefixes are in [`er1-focused-cases.json`](er1-focused-cases.json). A Playwright `--list` inventory confirmed the prefixes select exactly those cases in **41** files. Locally, six sequential commands (`node .scratch/er1-run.mjs 1` through `6`, the untracked local harness) invoked the Playwright CLI with those files/prefixes, `--retries=0 --forbid-only --max-failures=1 --reporter=list,json`, and at most two workers. Groups 1–5 passed **15, 17, 15, 9, 15** cases; group 6 ran the backup alone with one worker and passed **2**. Each group's JSON (`.scratch/er1-group-<n>.json`) was compared to the exact case list, with one passing attempt per case. These are local checks, not gate or independent-review evidence.

To reproduce an individual local group without the untracked harness, set `$group` to 1–6 and run this PowerShell block **one group at a time**. Each allocates a new port and root; group 6 is exclusive:

```powershell
$cases = Get-Content docs/tasks/er1-focused-cases.json -Raw -Encoding UTF8 | ConvertFrom-Json
$backup = 'tests/e2e/project-backup.spec.ts'
$normal = @($cases | Where-Object { $_.spec -ne $backup } | ForEach-Object { $_.spec } | Select-Object -Unique)
$files = if ($group -eq 6) { @($backup) } else { @($normal | Select-Object -Skip (8 * ($group - 1)) -First 8) }
$chosen = @($cases | Where-Object { $_.spec -in $files })
$grep = @($chosen | ForEach-Object { [regex]::Escape($_.grepPrefix) } | Select-Object -Unique) -join '|'
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start(); $env:XTEA_E2E_PORT = "$($listener.LocalEndpoint.Port)"; $listener.Stop()
$env:XTEA_BROWSER_CHANNEL = 'msedge'
Remove-Item Env:XTEA_E2E_DATA_DIR,Env:XTEA_E2E_RUN_ROOT,Env:XTEA_E2E_RUN_OWNER_PID -ErrorAction SilentlyContinue
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = Join-Path (Get-Location) ".scratch/er1-group-$group.json"
$workers = if ($group -eq 6) { 1 } else { 2 }
node node_modules/@playwright/test/cli.js test @files --grep $grep "--workers=$workers" --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output ".scratch/er1-artifacts-$group"
```

**Exact focused gate handoff, not run by this worker:**

```powershell
$env:XTEA_TEST_WORKERS = '2'
Remove-Item Env:XTEA_E2E_DATA_DIR,Env:XTEA_E2E_RUN_ROOT,Env:XTEA_E2E_RUN_OWNER_PID -ErrorAction SilentlyContinue
$cases = Get-Content docs/tasks/er1-focused-cases.json -Raw -Encoding UTF8 | ConvertFrom-Json
$specs = @($cases | ForEach-Object { $_.spec } | Select-Object -Unique)
$specArgs = @(foreach ($spec in $specs) { '--spec'; $spec })
$grep = @($cases | ForEach-Object { [regex]::Escape($_.grepPrefix) } | Select-Object -Unique) -join '|'
npm run gate -- --focused @specArgs --grep $grep --reason 'ER1 fresh Playwright roots, owner setup, direct SQLite and backup consumers, sub-DB child commands and isolated gate phases'
```

The default focused browser command uses one worker, so the catalog-wide backup cases do not overlap other files. This exceeds the approximate 10-spec guideline because all listed consumers must switch atomically; flag the unusually wide review scope to the coordinator rather than silently dropping a direct risk. A focused pass is review-only, and a fresh full gate on the integration tip is still necessary.

### RV-ER1-01 review-fix local checks

The coordinator reported a passing focused gate for `4eb715ca39b0` (73 cases), followed by an independent request for changes. That verdict predates this fix. On Windows/Node 24.19, `node --import tsx --test --test-concurrency=1 tests/e2e/support/data-root.unit.ts` passed **21** cases, including deterministic pre-claim directory/junction replacement, post-verification source/tombstone replacement, changing marker/age/liveness/parent, unavailable inodes and partially failed removal. `node --test --test-concurrency=1 tools/gate-browser-data-root.test.mjs` passed its wrapper and the same 21 support tests. `npm run check` passed with the two existing lint warnings, and `npm run build` passed (local staging only).

With `XTEA_BROWSER_CHANNEL=msedge` and a fresh port, `npx playwright test tests/e2e/workspace.spec.ts tests/e2e/header-detail.spec.ts tests/e2e/data-root.spec.ts tests/e2e/application-apply.spec.ts tests/e2e/auth-session.spec.ts --grep '@gate-preflight|controller, owner setup, server and (first|second) worker|authored diary:|isolated owner helper refuses|packaged server revokes owner sessions' --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/rv-er1-browser-final-artifacts` passed **7** cases with no skips/retries/errors (`.scratch/rv-er1-browser-final.json`). A separate `npx playwright test tests/e2e/data-root.spec.ts --workers=2 --retries=0 --forbid-only --max-failures=1 --output .scratch/rv-er1-worker-final-artifacts` passed **2** cases; distinct worker PIDs 22128/15932 recorded the same root. These are local checks, not a gate verdict or independent review for this revision.

Suggested focused command for the coordinator (not run by this worker; the two fixed preflight cases run automatically):

```powershell
$env:XTEA_TEST_WORKERS = '2'
Remove-Item Env:XTEA_E2E_DATA_DIR,Env:XTEA_E2E_RUN_ROOT,Env:XTEA_E2E_RUN_OWNER_PID -ErrorAction SilentlyContinue
npm run gate -- --focused --spec tests/e2e/data-root.spec.ts --spec tests/e2e/application-apply.spec.ts --spec tests/e2e/auth-session.spec.ts --grep 'controller, owner setup, server and (first|second) worker|authored diary:|isolated owner helper refuses|packaged server revokes owner sessions' --reason 'RV-ER1-01 tombstone claim and safe quarantine, direct-parent root propagation, owner setup and existing direct SQLite consumers'
```

**Existing unit-reuse limitation:** on a clean checkout, `unitFingerprint` returned ineligible (`unsupported or unavailable unit inputs`). A direct `assertBrowserInputBoundary` check of `playwright.config.ts` alone rejected both base `2f8547e2` and this task's config as `unit dependency on browser-only input`: the base already referenced the omitted owner setup. This task keeps the prescribed fail-closed guard, so quick unit reuse is not available under that existing config boundary; it does not make an unsupported reuse claim. The coordinator may address that separate tooling limitation only with an explicitly revised and tested input contract.

## TF1: checked, settled E2E records reads

The browser-only `readRecords` helper checks a single GET before parsing, includes the response status and text in failure diagnostics, and can settle the page first. API-only callers can pass their request context without settling. The migration is scoped to previously unchecked records reads and the two `rule-events` wrappers; existing explicit status assertions and intentionally refused reads stay intact.

### TF1 change → consumer → test impact

Searched direct records GETs (including nested expressions and query strings), URL aliases, `storedRows`/other wrappers, browser-side fetch, API contexts and explicit response assertions in `tests/e2e` and its support. Below, `name:line` identifies a test registration in `tests/e2e/name.spec.ts`; for a shared wrapper, all distinct direct calling registrations are named. Exact variant selection and local results follow below. No production or shared unit-input code changes.

| Changed surface | Direct consumers / operations | Exact spec/case evidence | Exclusion / risk |
| --- | --- | --- | --- |
| Checked JSON, optional idle boundary, request headers and API-only context | Shared helper and all migrated consumers | `read-records` both cases: API-only success, non-OK response text, settled page and headers | No retry; raw expected failures remain direct. |
| UI save/delete and two original failures | XF310 CHECK/save and post-run row maps; header/delete and batch query strings | `rule-events:140,275,406`; `aggregate-numbering-delete:127` | Both reported failures are included; parameter variants share these sites. |
| Map/report/record continuations and URL aliases | Baseline API reads, replies, replay, reload, DELETE-held 409 and durable list observations | `argument-contracts:53,254,628,962,1057,1130,1195,1279,1369,1469,1594` | Coordinator decision replaces the three vacuous before/after checks at registrations 53, 254 and 1594 with committed business rows; remaining outcome matrix awaits full gate. |
| `committedRows` sibling; unchanged `businessSnapshot` | Committed named business tables only, rowid order, quoted physical names, uncommitted isolation; existing snapshot callers in header/detail and O01 | `read-records`: committed rows/audit/version helper case; `argument-contracts` XF290 zero/error and nested failure, modern/legacy XF390 detail/header, session invocation and both XF200 diagnostic variants; `header-detail:7,265`; `o01-generic-execution:17,206` | Existing `businessSnapshot` is unchanged; its callers still include audit and versions. Full variant matrices remain for integration. |
| Batch/checkbox/button/call wrappers | CHECK/exit/update, optional UI vs API setup, nested callers and retained owner cancellation | `batch-grouping:13,139,252`; `buttons:6`; `call-lifetime:490,533,620,741,782,1357`; `check-list:33,105,549`; `option-dialog:39,161,219` | Variant-specific follow-up and ordinary/atomic cases should be sampled; other variants await full. |
| Tab identity, session lifecycle and timers | Explicit tab header; API-only cleanup observer with closed page/context; console exit and failed tick | `concurrency-recovery:64`; `runtime-session-cleanup:76,157,247,338`; `r02-console:54,537,559,582` | Cleanup's first two cases must run together in file order. No settle on closed/API-only observer. |
| Record, prompt, selection, keyboard and accessibility UI | Save/cancel, reread, URL query, typed inputs, deferred key/focus restoration | `execution:6,82,139`; `field-options:6`; `input-dialog:236`; `instance-state:11`; `keyboard-controls:52,505`; `multi-row:9,95`; `o01-generic-execution:17`; `o08-accessibility:133`; `prompt-exchange:796`; `r12-record-crud:6`; `r14-record-controls:627,846,1575`; `record-continuation:17,346`; `record-prompt:7`; `record-rule-call:6`; `return-routing:8,71` | Includes existing holds and cancellations; unaffected UI controls remain for full regression. |
| Report/PDF, external assets and active application | Report completion/failure, API-only refusal to render, applying/widening definitions | `field-values:16,81`; `report-field-values:9,69,113`; `report-graphics:175`; `report-pdf:11,164`; `project-assets-report:110`; `application-apply:393` | API-only cases do not wait for an unvisited page; report variants share call sites. |
| Preload, sub-DB, evaluator and workspace | Runtime menu, database binding/restore, evaluator post-cancel and chooser outputs | `runtime-preload:24`; `subdb-apply:105`; `table-evaluator:13,223`; `workspace-files:49` | Sub-DB uses a project-specific backup/restore, not the catalog-wide exclusive backup spec. |

The shared migration necessarily exceeds the approximate ten-spec review guideline: changing only a subset leaves other unchecked readers with the same masked 409 failure. Report this wide review scope; focused success is not integration authorization.

### Deliberately non-OK records reads (unchanged)

- `argument-contracts.spec.ts` header DELETE retained owner: 409 (`rowsUrl`).
- `option-dialog.spec.ts` retained common-owner effects list: 409.
- `r12-record-crud.spec.ts` retained form `held()` reads: 409.
- `table-evaluator-report.spec.ts` retained report work/list reads: 409 with error-body assertion.
- `filter-groups.spec.ts` invalid filter index and non-finite filters: 422 (the latter is looped).
- `prompt-list.spec.ts` required/foreign/invented filters: 422.

`detail-row-add.spec.ts` already checks `response.ok()` in its pre-existing poll and is left structurally unchanged. Other pre-existing successful records reads that explicitly check status/`ok()` before consuming JSON remain unchanged; this task does not delete their assertions. The new helper diagnostic test also intentionally checks a non-OK response.

### TF1 focused selection and handoff

[`tf1-focused-cases.json`](tf1-focused-cases.json) records each selected title, registration line, spec and a distinguishing grep prefix, one or more cases per changed direct-read registration. The first two cleanup cases are both selected and must stay in file order. The remaining parameter variants and other pre-existing already-checked reads await the full gate. On Windows/Node 24.19, the revised Playwright `--list` selected exactly **111 cases in 38 specs**, matching the current inventory by spec, title and registration line with no extras or omissions. Local browser commands ran sequentially with at most two workers and a fresh port/root; this is not independent review or a gate verdict.

**Earlier checkpoint `ba334adf`: 98 distinct selected cases passed, three failed and one was not run** from its 102-case inventory. The two reported S02 cases passed. `npm run build`, `npm run check` and `git diff --check` passed; check retained the existing unused-`DatabaseSync` and unsafe-`finally` warnings. The initial six-spec group stopped at the first failure (one pass, one failure, one interrupted, 23 not run); its remainder subsequently ran once without retries (22 passes, two failures). Groups 2–6 passed **16, 15, 10, 12, 11** respectively; the three-file risk group passed **11**, including the two helper cases. A separate `call-lifetime:620` wrapper consumer passed **1** case. The interrupted aggregate case and the already-passed application case both passed in the remainder. Results are in `.scratch/tf1-{risk,group-1,group-1-remainder,group-2,group-3,group-4,group-5,group-6,wrapper}.json`.

**Earlier blocking findings exposed by the new status check:**

- `argument-contracts:52` baseline `ReportArguments_Edit/records` returns 422 (`before [BR/]`: `report reserved argument consumption`). Its selected `zero` case fails; the `error` variant uses the same baseline and was not run after the first failure.
- `argument-contracts:250` baseline returns 422 (`nestedFailure [AR/AR()]`: TableOperator write requires a transaction).
- `argument-contracts:1588` baseline returns 422 (`rule [AR/]`: dialog is unavailable in this execution context).

These were API-only baseline reads, not UI-settling races. Previously `.json().records` was unchecked and could compare `undefined` to `undefined`; the status check exposed the refusals. The coordinator decided to observe the seeded target table directly using `committedRows(projectId, documentId, tables)`, not `/records` or `/picker`. This sibling of `businessSnapshot` reads named tables in rowid order through a separate read-only SQLite connection, with no audit or versions: the tests legitimately commit other data. Each affected baseline now asserts the seeded row count before comparing committed rows after the operation. All other expectations remain unchanged; the pre-existing settled boundaries are retained. Local verification of this decision is recorded below. Independent review and fresh full integration remain pending.

The earlier checkpoint's local commands used the following selections, one command at a time; the risk group was run first, followed by groups 1–6, then the group-1 remainder. The group-1 failure was not retried; the remainder excluded both variants of that registration. The later wrapper audit added `call-lifetime:620` to that inventory and ran it separately, so exclude it when reproducing the original group 1.

```powershell
# Shared setup per command; all paths are under this checkout.
$cases = (git show ba334adf:docs/tasks/tf1-focused-cases.json | Out-String) | ConvertFrom-Json
$risk = @('tests/e2e/rule-events.spec.ts','tests/e2e/r02-console.spec.ts','tests/e2e/read-records.spec.ts')
$all = @($cases | Where-Object { $_.spec -notin $risk } | ForEach-Object { $_.spec } | Select-Object -Unique)
# Risk: $files = $risk; $chosen = @($cases | Where-Object { $_.spec -in $files }); $name = 'risk'
# Groups: set $group = 1..6, one invocation at a time:
$files = @($all | Select-Object -Skip (6 * ($group - 1)) -First 6)
$chosen = @($cases | Where-Object { $_.spec -in $files }); $name = "group-$group"
if ($group -eq 1) { $chosen = @($chosen | Where-Object { $_.line -ne 620 -or $_.spec -ne 'tests/e2e/call-lifetime.spec.ts' }) }
# Remainder instead uses group 1 files and the same exclusions plus:
# $chosen = @($chosen | Where-Object { $_.title -notlike 'XF290 header Maps instance/*' }); $name = 'group-1-remainder'
$grep = @($chosen | ForEach-Object { [regex]::Escape($_.grepPrefix) } | Select-Object -Unique) -join '|'
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start(); $env:XTEA_E2E_PORT = "$($listener.LocalEndpoint.Port)"; $listener.Stop()
$env:XTEA_BROWSER_CHANNEL = 'msedge'
Remove-Item Env:XTEA_E2E_DATA_DIR,Env:XTEA_E2E_RUN_ROOT,Env:XTEA_E2E_RUN_OWNER_PID -ErrorAction SilentlyContinue
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = ".scratch/tf1-$name.json"
node node_modules/@playwright/test/cli.js test @files --grep $grep --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output ".scratch/tf1-$name-artifacts"
# For group-1-remainder the same command omitted --max-failures=1.
# Separately, with the same fresh-port/environment setup:
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = '.scratch/tf1-wrapper.json'
node node_modules/@playwright/test/cli.js test tests/e2e/call-lifetime.spec.ts --grep 'ordinary XF100 read rules use the same retained stack' --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/tf1-wrapper-artifacts
```


### TF1 committed-row decision local checks

On Windows/Node 24.19, with a fresh port/root per command and no retries, the helper spec passed **3** cases, including quoted physical identifiers, two named tables, rowid order, exclusion of audit/version-only changes, visibility of committed vs pending writes, and the unchanged `businessSnapshot` audit/version behavior. The four formerly blocked/omitted XF290 and XF200 cases all passed with a one-row baseline and real before/after equality. Five additional modern/legacy XF390 detail/header, session and alternate XF200 cases passed; no changed business rows were observed. Existing `businessSnapshot` consumers passed **5** cases in `header-detail` and `o01-generic-execution`. All four reports contain exactly one passing attempt per case, no skipped cases or report errors: `.scratch/tf1-committed-{helper,arguments,variants}.json` and `.scratch/tf1-snapshot-consumers.json`. These 17 cases are local checks, not a gate verdict or independent review.

With the same fresh-port/Edge environment shown above, the four sequential browser commands were:

```powershell
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = '.scratch/tf1-committed-helper.json'
node node_modules/@playwright/test/cli.js test tests/e2e/read-records.spec.ts --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/tf1-committed-helper-artifacts
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = '.scratch/tf1-committed-arguments.json'
node node_modules/@playwright/test/cli.js test tests/e2e/argument-contracts.spec.ts --grep 'XF290 header Maps instance/(zero|error) |XF290 nested failed report instance |RV-06 XF200 diagnostic stays separate from absent ' --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/tf1-committed-arguments-artifacts
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = '.scratch/tf1-committed-variants.json'
node node_modules/@playwright/test/cli.js test tests/e2e/argument-contracts.spec.ts --grep 'XF390-modern detail Maps instance/zero |XF390-legacy (header Maps session/error |detail Maps session/zero |nested failed report session )|RV-06 XF200 diagnostic stays separate from text ' --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/tf1-committed-variants-artifacts
$env:PLAYWRIGHT_JSON_OUTPUT_FILE = '.scratch/tf1-snapshot-consumers.json'
node node_modules/@playwright/test/cli.js test tests/e2e/header-detail.spec.ts tests/e2e/o01-generic-execution.spec.ts --grep 'batch editor saves header/detail changes atomically|common child XF310 shows later-rule failure|O01 (authored single-key calendar|imported composite loans|authored workshop)' --workers=2 --retries=0 --forbid-only --max-failures=1 --reporter=list,json --output .scratch/tf1-snapshot-consumers-artifacts
```

`npm run check` passed with the two existing lint warnings; `git diff --check` passed. No gate was run. The former 422 blocker is resolved for these cases; the full outcome matrix, independent review, and the focused and fresh full integration gates remain pending.

**Exact focused gate command for the coordinator (not run by this worker):**

```powershell
$env:XTEA_TEST_WORKERS = '2'
Remove-Item Env:XTEA_E2E_DATA_DIR,Env:XTEA_E2E_RUN_ROOT,Env:XTEA_E2E_RUN_OWNER_PID -ErrorAction SilentlyContinue
$cases = Get-Content docs/tasks/tf1-focused-cases.json -Raw -Encoding UTF8 | ConvertFrom-Json
$specs = @($cases | ForEach-Object { $_.spec } | Select-Object -Unique)
$specArgs = @(foreach ($spec in $specs) { '--spec'; $spec })
$grep = @($cases | ForEach-Object { [regex]::Escape($_.grepPrefix) } | Select-Object -Unique) -join '|'
npm run gate -- --focused @specArgs --grep $grep --reason 'TF1 checked records diagnostics and UI idle boundaries, committed business-row snapshots without audit/versions, existing snapshot consumers, tab/owner headers and retained-owner refusals'
```

The focused gate uses one browser worker, so the ordered cleanup pair remains together. This scope is review-only and unusually wide; a fresh full integration gate and independent review remain pending.


## Goal and rules

- Bring the unit stage on a quiet machine from about 740 s toward 350–450 s, and remove timeouts that are caused only by machine load.
- Do not weaken any assertion or coverage. Do not raise any timeout or budget. Fix load timeouts structurally.
- Do not select tests by sample IDs. Production changes keep their behavior and contracts; only speed changes.
- Each phase is its own branch, independent review, focused gate and integration.

## Measured findings

- **Who uses the time.**
  - `packages/storage` takes 96% of unit time.
  - 3,631 tests (63% of the total) take 0.3–1 s each. This fixed cost per test matters more than the handful of slow tests.
  - The 4 workers are always busy, so the wall time is about the summed test time ÷ 4.
- **A. Checkpoint backup.** Every apply checkpoint starts a Node child process for the backup (`packages/storage/src/sqlite.ts:68-84`, called from `application-store.ts:730-740`). The gate history steps up when this was introduced (`4460dfc7`): about 29% more time per test.
- **B. Operator reads.** Every TableOperator/TableEvaluator read runs `spawnSync` with a 2 s deadline that includes Node startup, and serializes the DB through stdin (`application-operator-isolate.ts:144-166`). Under load, startup alone can exceed the deadline. This caused the false "SQLite実行時間の上限" failure in XF290 direct `lateFailure`.
- **C. Seeding.** Seed rows are committed one by one, at 11–14 ms per insert: `application-prompt-list-edge.test.ts:108,147-148`, `application-filter-review.test.ts:29-48`, `application-filter-floating.test.ts:80-99`, `apps/server/src/project-assets-review.test.ts:35,408`.
- **D/E. Per-test and per-call setup.** Every test creates a fresh project: mkdtemp → create → save → apply → seed. Every runtime call reopens the DB and re-parses the active definition (`index.ts:705-751`, `application-store.ts:520`).
- **F/G. Per-row script cost.**
  - A new async QuickJS module and VM, plus a 25 KB prelude, for each frame.
  - The full field definitions are sent with every row.
  - Scripts are re-evaluated and report bindings re-parsed with acorn for every row (`application-rule-execution.ts:730-732,1436-1456`, `packages/model/src/script-bindings.ts:17`).
  - Together these cost 8–15 ms per row in the 1000-row tests.
- **J. Temp directories.** `%TEMP%` held about 1.09 million `xtea-*` test directories, because tests do not remove what they create (421 `mkdtempSync` sites and 86 `rmSync` calls).

## Phases

### TS1: low-risk test and tooling changes, plus measurement

1. Seed inside a single transaction in the files listed under C. Audit other per-row seed loops in unit tests and convert them too. The rows must stay identical.
2. Give each unit run its own temp root:
   - in vitest config or global setup, point `TMP`, `TEMP` and `TMPDIR` to `.scratch/unit-tmp/<run>`, and remove it at teardown;
   - make sure the gate's unit stage and `npm run test` both use it;
   - where a test's own cleanup is trivial, add it.
3. Measure, and record the numbers in this document. Instrumentation must stay out of production behavior: use a test-only environment flag, or keep it uncommitted.
   - Run 4 representative files on a quiet machine: report-argument-contracts, option-delete, filter-review, table-operator. Count child-process launches (checkpoint and isolate) and commits per file.
   - Collect the `experimental.importDurations` output.
   - Take a CPU profile of RV-03 (`application-header-read-count.test.ts`) and R25-RV-01 (`application-filter-floating.test.ts`).
   - These numbers size TS2 and TS3.

### TS2: persistent helpers for the checkpoint backup and isolated reads (production, medium risk)

- Replace the per-call child processes A and B with long-lived helpers that are called synchronously, for example through `Atomics.wait` or a synchronous pipe. Keep the same backup method, lock order and OS-level hard deadline.
- The read deadline must exclude helper startup.
- On a deadline, kill and restart the helper.
- A failed read uses the unchanged one-shot fallback. A backup uses the unchanged one-shot fallback only if the owner has not received its acknowledgement; acknowledged backup errors or crashes fail without retry.
- Each importing JS thread owns its own helper and permits one request at a time in that thread. Tests cover concurrent independent worker threads as well as re-entrancy.
- Tests cover deadline, kill, restart, crash fallback and concurrency, and confirm that budgets and results are unchanged. Mac operation still needs to be checked.

### TS2 impact: change → consumer → test

Searched direct callers of `runBoundedOperatorRead`, `copySQLiteSnapshotSync` and `backupCheckpointSync`, and their browser consumers. This scope covers both TS2 checkpoints; focused and full gate evidence is pending the coordinator.

| Changed surface / shared behavior | Direct consumers and operations | Exact unit evidence / focused browser selection | Exclusion / remaining risk |
| --- | --- | --- | --- |
| Persistent isolated read, fresh snapshots, timeout, restart, fallback and lifecycle | `application-table-operator.ts`: raw SQL, generated select/count and typed TableEvaluator reads; managed attachment serialization | `sqlite-helper.test.ts`, `data-budgets.test.ts`, `application-table-operator.test.ts`, `application-table-evaluator.test.ts`, `subdb.test.ts`; `tests/e2e/table-operator-reads.spec.ts` and `tests/e2e/table-evaluator.spec.ts` | Windows unit tests cover deadline, readiness, owner death, external kill and fallback; Mac pending. |
| Synchronous snapshot copy under writer/journal locks | `application-store.ts` apply checkpoint; `project-backup.ts` export checkpoint and workspace snapshot; `subdb.ts` local source binding; test-only sub-DB controls/timer fixtures | `sqlite-helper.test.ts` exercises pre/post-ack kill, exclusive-lock errors without destination/advertised checkpoint, and byte-identical copies; `application-apply.test.ts`, `application-apply-review.test.ts`, `project-backup.test.ts`, `project-backup-review.test.ts`, `subdb.test.ts`, `application-subdb-controls.test.ts`, `application-timer-subdb.test.ts`; `tests/e2e/application-apply.spec.ts`, `tests/e2e/project-backup.spec.ts`, `tests/e2e/subdb-binding.spec.ts` and `tests/e2e/subdb-apply.spec.ts` | `backupDatabase` remains its own async online-backup implementation; restore consumes the unchanged export format, covered by backup and sub-DB round trips. The task's own full-wrapper equality test was changed to the SQLite-message contract, as recorded below. |
| Shared child/proxy lifetime and safe teardown (RV-TS2-01/02/04) | Server, CLI and Vitest worker shutdown; read deadlines; apply/export/sub-DB pending-copy cleanup; independent JS worker threads | `sqlite-helper.test.ts`: failure→reap→owner race without raw-PID signals; a live proxy paused beyond the stall bound; confirmed silent proxy loss before go and during backup; bounded cleanup, concurrent reads and child exit. `project-backup.test.ts` and `subdb.test.ts` exercise retention when child exit is unconfirmed; existing apply/project-backup/sub-DB tests and all six browser specs above | Full regression/integration and real Mac verification pending; unconfirmed child exit must retain private pending artifacts rather than race a writer. |
| Retained-copy reclamation (RV-TS2-03/05) | `backupCheckpointSync`, `captureProjectBackup`, `bindSubDb`; later read/backup calls and disposal; later server/CLI copy operations sharing the same parent | `sqlite-helper.test.ts` covers both reclamation paths, pre-claim and post-validation replacement, cloned markers, quarantine, dead-owner restart, deterministic live/dead probes, no-inode behavior and advertised artifacts; `project-backup.test.ts` and `subdb.test.ts` cover their copy consumers | Quarantines require manual cleanup; no global sweep. PID reuse, no stable inode or an unused parent safely delays cross-process reclamation. |

Focused selection to hand to the coordinator: `tests/e2e/table-operator-reads.spec.ts`, `tests/e2e/table-evaluator.spec.ts`, `tests/e2e/application-apply.spec.ts`, `tests/e2e/project-backup.spec.ts`, `tests/e2e/subdb-binding.spec.ts`, `tests/e2e/subdb-apply.spec.ts`. Project backup must not overlap other browser files that create projects (see `docs/gate.md`).

The coordinator dispositioned the earlier full-wrapper equality assertion as described below. For the RV-TS2-04 and partial RV-TS2-03 fixes, `npm run check` and `npm run build` passed (check retained two unrelated existing warnings). The 11-file read/backup/apply/sub-DB unit selection passed **227 tests** with `--maxWorkers=1`, including healthy proxy pause, confirmed loss, in-process retain/reclaim, stale-PID race and fail-closed private-directory tests. All six selected browser specs passed **20 cases** with `--workers=1 --retries=0`; backup did not overlap other cases. The earlier `node --no-warnings --import tsx .scratch/ts2-tsx-fallback.ts` reproduction also returned the expected row after forcing the one-shot path. These are local checks, not gate or independent-review evidence.

For RV-TS2-05, the test-only hook injects the reclamation liveness probe without changing the real backup protocol. The restart fixture requires the original process to report its helper's exit as confirmed before exiting, then injects deterministic dead/live probe results in the recovery process, including live owner and child cases. Synthetic marked-copy tests use controlled probes rather than assuming an exited PID cannot be reused. Focused Windows self-check: 8 cases passed across the three direct-consumer files with `--maxWorkers=1`. The subsequent requested `npm run check` and `npm run build` passed, and the 11-file read/backup/apply/sub-DB unit selection passed **234 tests** with `--maxWorkers=1`; check retained the same two unrelated warnings. No browser specs or gate were run. Those checks predate the directory-tombstone fix.

For the directory-tombstone revision on Windows, `npm run check` and `npm run build` passed, and the 11-file read/backup/apply/sub-DB unit selection passed **245 tests** with `--maxWorkers=1`. Check retained the same two unrelated warnings. A focused three-file selection passed 18 cases, including pre-claim and post-validation replacements for both reclamation paths, cloned markers, original-path reuse, unswept quarantines and the no-inode fallback; a subsequent 13-case helper selection also covered PIDs becoming live after claim. No browser specs or gate were run for this revision; Mac and independent review remain pending.

For the earlier RV-TS2-03 restart-recovery revision on Windows, `npm run check` passed with the same two unrelated warnings, `npm run build` passed, and the same 11-file selection passed **234 tests** with `--maxWorkers=1`. New cases exercise real owner-process retention followed by a fresh-process checkpoint, both live PID guards, abandoned/live claims, unmarked and advertised artifacts, a same-name replacement race, retry after a sharing error, uncertain manifest lookup, and direct export/sub-DB sweep consumers. Per the coordinator's instruction, no browser specs or gate were run for this revision; the earlier 20 browser cases above do not validate the later marker changes. Mac verification and independent review remain pending.

Recommended focused command for the coordinator (not run by this worker):

```powershell
$env:XTEA_TEST_WORKERS='2'
npm run gate -- --focused --spec tests/e2e/table-operator-reads.spec.ts --spec tests/e2e/table-evaluator.spec.ts --spec tests/e2e/application-apply.spec.ts --spec tests/e2e/project-backup.spec.ts --spec tests/e2e/subdb-binding.spec.ts --spec tests/e2e/subdb-apply.spec.ts --reason 'Persistent isolated operator/evaluator reads, apply checkpoints, project backup/restore and local sub-DB binding; cover shared child failure, deadlines, locks and existing consumers'
```

The focused gate's configured browser worker count must remain at most two for this task, and backup must not overlap project-creating cases; use one worker for this selection. A focused pass is review-only; fresh full integration remains pending.

### TS2 design and decision follow-up

The three parked design questions were resolved by the coordinator: (1) backup errors are not retried, and the helper's SQLite message is the diagnostic contract; (2) a common minimal esbuild `__name` preamble is authorized for both child sources; (3) ownership is **per JS thread**, not per OS process. One synchronous request may be in flight per importing thread; separate threads can run their own helpers concurrently.

The unreferenced proxy Worker owns an OS child and wakes its caller through `Atomics`/a message port. The child's independent stdin watchdog kills it after pipe closure, including while synchronous SQLite is blocked. The owner never signals a numeric PID: it asks the proxy to kill through its `ChildProcess` handle, then terminates an unresponsive proxy so its pipe closes. It waits up to 200 ms for the proxy and then uses signal-0 existence probes for at most 5 s; those probes are best effort and never signal the PID. The 30-second request liveness bound covers startup and transfer, not SQL execution. In addition, a proxy heartbeat advances every 250 ms. After backup acknowledgement, a 10-second heartbeat stall or pipe failure only triggers signal-0 child probes: the call fails without retry only after the child is confirmed gone, and keeps waiting while it appears alive. A reused PID can make it wait indefinitely (false alive), the accepted safe direction. An acknowledged read instead uses a 1.5-second proxy-stall bound so silent proxy loss can fall back before the SQL deadline. These are liveness checks, not SQLite budgets. Reads acknowledge after decoding snapshots and registering their per-request functions/authorizer; the unchanged 2,000 ms budget begins at that acknowledgement. A read deadline stops the OS child; other read failures use the unchanged one-shot path and the next persistent helper starts lazily.

For backup, the child acknowledges the decoded request and waits for an explicit owner go-ahead before opening or writing anything. Only a failure before the owner receives that acknowledgement falls back to `execFileSync`; after acknowledgement, child/proxy failure fails the call without retry. Bounded heartbeat waits monitor the proxy only: a live proxy may serve a backup for arbitrarily long. Ordinary SQLite errors are returned directly. The child checks source readability through `PRAGMA schema_version` on the same read-only connection and existing 5,000 ms SQLite connection timeout before `backup()` can create a destination; the online backup itself has no added deadline. Main-before-journal writer lock ordering remains in the caller. The owner waits for observed child exit before cleanup; if exit is still unconfirmed after the bounded probe, apply, export and sub-DB binding retain their private pending directories rather than race a possible writer. Nothing is published in that case. An in-process registry associates each retained path with its child PID and revisits it on later helper calls and disposal, claiming it only when signal 0 reports ESRCH. A reused PID safely delays cleanup; once claimed, a failed removal is quarantined rather than retried through the original path.

**RV-TS2-03 cross-process recovery (coordinator decision):** no data-root lock is introduced; `ProjectStore`, the server and `tools/subdb.ts` may still share a root. On unconfirmed exit, each retained private directory receives a small `.xtea-retained.json` marker containing the owner and helper-child PIDs, while the in-process registry remains the fast path. Before creating a checkpoint, export or sub-DB private directory, that operation scans only its immediate parent for the three known `mkdtemp` names. It considers only a regular, valid marker and removes the marked directory only if signal 0 reports **ESRCH for both PIDs**. Missing, malformed, unmarked, symlinked and unknown names are retained; an advertised checkpoint manifest is also a guard, and published backups and export files are outside the eligible directory set. This never searches recursively or removes restore stages. PID reuse and other unconfirmed probe results can only keep a copy longer.

**RV-TS2-03 round-3 coordinator decision:** quarantine every mismatch, even if the original name is free; never rename it back. Both in-process and cross-restart reclamation atomically rename the entire private directory to a fresh, random-suffixed tombstone in the same parent. Only after that rename do they verify the claimed directory and remove the tombstone. Cross-restart checks the original marker bytes, directory device/inode and both PIDs; in-process checks the recorded directory identity and, when available, its unique retention marker. The owner is still alive during the in-process fast path, so only the helper PID must be gone there. PIDs are rechecked before deletion; legacy PID-stamped marker claims are recognized. An unavailable stable inode makes cross-process cleanup retain the candidate; the in-process path can use its unique marker when inode identity is unavailable.

A mismatch is logged with the tombstone path and left intact. Its suffix is excluded from all later sweeps, including when it contains a cloned valid marker. The same fail-closed handling applies if deletion fails; a crash during claiming may also leave a tombstone. These quarantines require manual inspection and cleanup only after confirming that no writer is alive, and a deliberate same-name replacement may fail when its directory is moved to quarantine. The earlier test that expected a mismatched replacement to be restored at its original name is deliberately dispositioned by this decision: it now verifies the replacement's bytes in quarantine, warning, and survival of later sweeps. The earlier retry-after-sharing-error assertion is likewise replaced by preservation in an unswept tombstone, because renaming back is unsafe.

If marker creation fails or the child PID is unavailable, the original failure reports that fact and the in-process registry still retains the path; an absent, corrupt or lost marker cannot be recovered automatically after process exit. Unmarked leftovers from older versions likewise stay untouched. There is no global startup sweep: if no later copy uses a parent, that parent is not swept and its marked copies remain until a later operation or safe manual recovery.

**Wrapper assertion, dispositioned by the coordinator:** `packages/storage/src/sqlite-helper.test.ts` had a test, `online backup errors retain the one-shot error`, that compared the complete original `execFileSync` wrapper with the helper error.
- That test was added by this task's own parked draft (`85dbf24`). It was not a pre-existing contract, and it encoded the requirement that the coordinator rejected.
- After the decision, the authorized helper message is `Error: unable to open database file`. The forced one-shot error begins `Error: Command failed: ...` and contains the same SQLite message.
- The coordinator renamed the test to `online backup errors carry the SQLite message of the one-shot path`. It now asserts the exact helper message, asserts that the one-shot error contains that SQLite message, and asserts that no destination is created.
- That version of the file passed 20 tests with `--maxWorkers=1`; the later RV-TS2 unit selection above includes the expanded file.

Search found no literal `Command failed:` matching assertions in production, other unit tests or browser tests; `subdb.ts` does surface the underlying error in its existing failure text. `application-apply-review.test.ts` also spies on one-shot execution to assert lock/injected-failure behavior; its assertions remain intact and its fixture explicitly selects the unchanged fallback.

RV-TS2-04 self-check: `npm run test -- packages/storage/src/sqlite-helper.test.ts --maxWorkers=1 -t 'proxy pause beyond|silent proxy loss .*after acknowledgment'` passed three selected tests: a live proxy paused for 12 s, and confirmed proxy loss before go and during backup. The subsequent full selected local unit/browser checks are recorded above; these are not gate evidence.

RV-TS2-03 implements the directory-tombstone and quarantine decision above; RV-TS2-05 has a deterministic test-probe fix. Real Mac operation, independent review, a passing focused gate and fresh full-gate integration remain pending. **Do not integrate on local self-checks alone**.

## TS2 measurements

Measured 2026-10-29 02:10–02:14 JST and repeated 02:33–02:39 JST on the same Windows/Node machine described under TS1. The repeat was necessary because the accepted backup decision added an owner-go handshake and source-read preflight to each copy. Four files were run **one at a time** with `npm run test -- <file> --maxWorkers=1 --config .scratch/ts2/count-config.ts`; the uncommitted setup reads the internal helper start/fallback counters and wraps one-shot `execFileSync`/`spawnSync`. Tests and production budgets were not widened. Times are Vitest test-body totals, not wall time. Before is the post-TS1 first-after value, except the later post-TS1 filter-review run is shown as well; its independent TS1 launch counts are from the earlier instrumented runs. The TS2 setup differs from TS1's SQLite/commit-count wrapper, and the shared machine's background load was not controlled (another focused gate was running during the repeat), so these are indicative observations, **not controlled speedup claims**.

| File | Tests | Post-TS1 body (s) | First TS2 body (s) | TS2 decision follow-up body (s) | Post-TS1 checkpoint / read children | TS2 helper children / one-shot checkpoint / read |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| report-argument-contracts | 287 | 150.51 | 73.24 | 118.32 | 290 / 0 | 1 / 0 / 0 |
| option-delete | 102 | 52.45 | 26.79 | 42.44 | 102 / 0 | 1 / 0 / 0 |
| filter-review | 32 | 151.41 (later 96.31) | 70.51 | 117.87 | 36 / 0 | 1 / 0 / 0 |
| table-operator | 19 | 39.86 | 10.55 | 14.24 | 24 / 433 | 2 / 0 / 0 |

All eight runs passed; both TS2 sets had the same launch counts shown and zero helper fallbacks or other observed synchronous child launches. They predate the RV-TS2 heartbeat/teardown changes and were not repeated for this review fix. The table-operator file deliberately triggers the two-second runaway read, accounting for its replacement helper. Helper starts are counted at proxy creation; passing calls and zero fallbacks establish that these proxies actually served their requests. The wrapper observes synchronous child APIs in the Vitest worker, not arbitrary child creation elsewhere. Raw local logs and counters are under `.scratch/ts2/`; they are not gate evidence.

### TS3: per-row script cost and setup caching (core runtime, higher risk)

Use TS1's profile to choose the changes:
- memoize the pure `retainedScriptBindings`;
- register field definitions once per VM and send only values per row;
- cache the parsed active definition by revision and content hash;
- measure whether async WebAssembly modules can be pooled.

Then add template project snapshots for the high-count matrix files:
- report-argument-contracts;
- report-transactions;
- evaluator-header-detail-report;
- check-list-header-detail-report;
- report-prompt;
- option-delete;
- list-actions.

Create, save, apply and seed once per definition hash, then copy into a fresh root for each test. Tests that check apply itself keep the real path.

## Out of scope

- The focused gate's unit selection.
- Raising timeouts.
- `isolate: false` and test-only `synchronous=OFF`, unless TS1's measurements show they matter. Each would need its own decision.

## TS1 measurements

Measured 2026-10-28 23:02–2026-10-29 00:11 JST on Windows 11 Pro 10.0.26200, Ryzen 5 7640HS (6 cores/12 logical), Node 24.19.0, Vitest 4.1.11. These are individual `npm run test -- <file> --maxWorkers=1` runs, not a full gate. Baselines used a new manually created scratch temp directory; after runs use the new per-run temp setup. No test assertion, timeout, SQLite durability setting or Vitest isolation setting was changed. The machine is shared and visibly got busier during the first after runs; the later measurements are included rather than presenting a load-driven speedup as a controlled result. Times below are Vitest's **test-body totals**, not full process wall time; import and teardown are excluded.

| File (`packages/storage/src/` unless stated) | Before (s) | First after (s) | Later after (s), if repeated |
| --- | ---: | ---: | ---: |
| `application-report-argument-contracts.test.ts` | 103.52 | 150.51 | — |
| `application-option-delete.test.ts` | 35.30 | 52.45 | — |
| `application-filter-review.test.ts` | 150.00 | 151.41 | 96.31 |
| `application-filter-floating.test.ts` | 265.91 | 326.53 | 189.52 |
| `application-prompt-list-edge.test.ts` | 44.07 | 1.56 | — |
| `apps/server/src/project-assets-review.test.ts` | 15.77 | 13.22 | — |
| `application-column-values.test.ts` | 6.37 | 4.37 | — |
| `application-field-options.test.ts` | 2.42 | 1.49 | 1.61 |
| `application-native-binary.test.ts` | 7.86 | 7.01 | — |
| `application-table-evaluator.test.ts` | 17.69 | 14.17 | — |
| `application-table-operator.test.ts` | 41.96 | 39.86 | — |
| `application-subdb-header-batch.test.ts` | 12.53 | 8.00 | — |
| `subdb.test.ts` | 6.15 | 4.09 | — |
| `numbering-key-upgrade.test.ts` | 22.90 | 16.02 | — |
| `application-reference-report.test.ts` | 21.47 | 13.71 | — |
| `application-subdb-evaluator.test.ts` | 6.86 | 4.81 | — |
| `application-reference-migration.test.ts` | 0.920 | 0.689 | — |
| `header-detail.test.ts` | 34.47 | 21.49 | — |

All listed after runs passed. A separate two-worker compatibility run of `project-backup-review`, `application-numbering`, `application-apply`, `application-table-operator-write`, server `auth` and `unit-temp` passed 131 tests across six files (51.38 s Vitest duration; root removed). The first `application-subdb-header-batch` baseline with the **unprefixed** long scratch path failed opening SQLite; the reported 12.53 s baseline is the passing run with a Windows extended-length `\\?\` temp path. The prompt-list final after run and the later field-options run also exercise their new per-test cleanup. First after wall times for the four representative files were respectively 159.34, 59.97, 158.52 and 44.60 s; baseline wall times were 108.91, 39.63, 154.58 and 47.23 s. Raw local logs and profiles are under `.scratch/ts1/` and are not gate evidence.

### Child launches and commit-boundary counts

Four separate one-worker **post-TS1** runs used an uncommitted `.scratch/ts1/count-config.ts` and test-only setup to wrap Node's child-process and SQLite methods. The counters observe checkpoint `execFileSync` calls in `sqlite.ts`, operator-isolate `spawnSync` calls, successful explicit SQL `COMMIT`, and successful write/DDL statements executed with SQLite autocommit enabled. `PRAGMA user_version` and outer savepoint releases are included when they execute outside a transaction. All four completed with the full test count. No other `execFileSync` or `spawnSync` calls were observed in these workers.

| File | Checkpoint launches | Operator isolates | Explicit SQL commits | Autocommit write/DDL | Total observed boundaries | On-disk DB | In-memory DB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| report-argument-contracts (287 tests) | 290 | 0 | 5,573 | 589 | 6,162 | 6,147 | 15 |
| option-delete (102 tests) | 102 | 0 | 1,788 | 219 | 2,007 | 1,992 | 15 |
| filter-review (32 tests) | 36 | 0 | 1,658 | 20,078 | 21,736 | 1,712 | 20,024 |
| table-operator (19 tests) | 24 | 433 | 287 | 43 | 330 | 315 | 15 |

These are **SQL-level logical boundary counts**, not a native SQLite commit-hook or fsync count: explicit read-only commits are counted; a successful autocommit write statement is counted even if `IF NOT EXISTS`/`OR IGNORE` did not modify pages; backup internals and commits in child processes are not observed. Node's `node:sqlite` API does not expose a commit hook, so exact physical SQLite commits remain unverified without native tracing/instrumentation. The filter-review result includes the transient in-memory evaluation databases (not 20,024 disk commits); its autocommit writes include 11,440 `INSERT INTO results` calls. The measurement wrappers did not modify SQL or timeout/budget behavior. Under heavier load the first instrumented table-operator run completed the synchronous matrix but Vitest reported its existing 30 s timeout at 31.25 s; a later one-worker run passed all 19 with the same 24/433 and 330 counts. No timeout was raised.

### Import durations

On a separate instrumented `application-report-argument-contracts` run, `--reporter=default --experimental.importDurations.print --experimental.importDurations.limit=30` printed the following top 30. This was during the busier interval; total is inclusive, so totals across modules are not additive. Vitest reported 5.82 s summed self / 31.31 s summed inclusive and a 7.31 s slowest inclusive import.

| Module (paths abbreviated) | Self (ms) | Total (ms) |
| --- | ---: | ---: |
| `application-report-argument-contracts.test.ts` | 193 | 7,310 |
| `packages/storage/src/index.ts` | 685 | 6,990 |
| `packages/storage/src/workspace-files.ts` | 215 | 3,700 |
| `packages/model/src/index.ts` | 1,390 | 2,790 |
| `packages/storage/src/application-runtime.ts` | 274 | 1,300 |
| `packages/storage/src/application-execution.ts` | 195 | 1,020 |
| `packages/storage/src/application-rule-execution.ts` | 206 | 996 |
| `packages/model/src/application.ts` | 412 | 779 |
| `packages/storage/src/application-system-variants.ts` | 35 | 696 |
| `packages/storage/src/application-store.ts` | 127 | 661 |
| `packages/storage/src/application-table-operator.ts` | 100 | 551 |
| `packages/storage/src/application-report-pdf.ts` | 18 | 543 |
| `packages/storage/src/application-operator-sql.ts` | 205 | 449 |
| `packages/storage/src/application-migration.ts` | 123 | 441 |
| `packages/storage/src/application-record-values.ts` | 42 | 315 |
| `@pdf-lib/fontkit/dist/fontkit.umd.js` | 263 | 263 |
| `pdf-lib/cjs/index.js` | 262 | 262 |
| `packages/storage/src/application-operator-typed-sql.ts` | 75 | 244 |
| `packages/storage/src/application-reference-predicate.ts` | 37 | 231 |
| `packages/storage/src/application-fixed-where.ts` | 74 | 195 |
| `packages/legacy-import/src/index.ts` | 117 | 186 |
| `packages/storage/src/application-report-adapters.ts` | 32 | 185 |
| `packages/storage/src/application-script-environment.ts` | 171 | 176 |
| `zod/index.js` | 173 | 173 |
| `node-sql-parser/index.js` | 168 | 168 |
| `packages/storage/src/application-report-graphics.ts` | 20 | 153 |
| `packages/model/src/report-definition.ts` | 41 | 144 |
| `tests/fixtures/report-arguments.ts` | 24 | 129 |
| `packages/model/src/model-maintenance.ts` | 16 | 126 |
| `packages/model/src/modeler-classifications.ts` | 123 | 124 |

### CPU profiles and sizing

A test-only Vitest setup used Node's inspector `Profiler.start` in `beforeAll` and `Profiler.stop` in `afterAll`; profiles cover test bodies and fixture setup, not the separate backup/isolate processes. Samples and their time deltas are attributed to the top frame, including native work, waiting and scheduling; these are not isolated CPU-cycle or helper-startup measurements.

- `application-header-read-count.test.ts`, both `RV-03 initial` cases: 35.16 s sampled; QuickJS WASM frames together 26.96 s (76.7%). Largest individual self frames were WASM `[222]` 2.48 s (7.05%), `[464]` 1.97 s (5.61%), `[24]` 1.29 s (3.67%); `RuleExecution.bind` 1.28 s (3.64%), WASM `[652]` 1.26 s (3.59%), `states` 0.67 s (1.90%), native `prepare` 0.38 s (1.08%), native `spawn` 0.35 s (0.99%). QuickJS JS wrappers together were another 1.77 s (5.0%).
- `application-filter-floating.test.ts`, one `R25-RV-01 FLOAT XF100 ordinary/retained` case: 39.32 s sampled; QuickJS WASM frames together 24.60 s (62.6%), JS wrappers another 2.43 s (6.2%). Largest individual self frames were WASM `[221]` 2.57 s (6.53%), native `exec` 1.44 s (3.66%), `RuleExecution.bind` 1.41 s (3.59%), WASM `[23]` 1.29 s (3.27%), `[464]` 1.22 s (3.09%), `[652]` 1.16 s (2.95%), `states` 0.85 s (2.16%), native `prepare` 0.77 s (1.95%) and `DatabaseSync` 0.66 s (1.65%). WASM symbols are unnamed; do not infer their exact internal operations from the numbers.

**TS2 sizing:** medium-to-high risk, roughly 6–10 engineering days plus platform validation, split into a checkpoint-helper increment (roughly 2–3 days) and isolated-read helper/deadline/crash/restart increment (roughly 4–6 days). The 290/287 report checkpoints and 433 operator isolates in 19 tests justify both paths; profiles above do not quantify child CPU or individual startup time. Preserve synchronous ordering, backup semantics and hard OS deadlines; test concurrent ownership, startup exclusion, kill/restart, crash/fallback and Windows/Mac operation.

**TS3 sizing:** higher risk, roughly 10–17 engineering days plus broad compatibility/performance validation. Start with pure binding memoization and measured per-row transfer/VM work, then definition-cache invalidation and snapshot fixtures as separately reviewable increments. WASM dominates the two profiles, but anonymous frames do not establish that any proposed cache or pool is safe or will deliver a particular speedup; measure each change without weakening the guest budgets or assertions. Template copies must exclude apply-path tests and preserve isolation/numbering behavior.

### Focused scope and existing consumers

| Changed surface or shared behavior | Affected consumers / operations searched | Exact evidence / focused selection | Exclusion reason |
| --- | --- | --- | --- |
| Transactional seed loops, including legacy asset migration | Four finding-C fixtures; other direct unit loops and synthetic legacy/binding fixtures; `project-assets.spec.ts` has the corresponding legacy identity and over-quota UI flows | Every changed unit file is in the timing table and passed; focused browser cases `project-assets.spec.ts` matching `migrated legacy identity|over-quota restored assets` | Other changes are unit-only fixture construction; no production/browser code or browser fixture imports changed. Loops exercising intermediate writes, revision-dependent API operations or already inside a transaction were not folded together. |
| Shared Vitest temp lifecycle and inherited `os.tmpdir()` | All unit workers, nested Node children, SQLite paths and cleanup; both npm and the gate invoke `vite.config.ts` | `packages/storage/src/unit-temp.test.ts`; `node --test tools/gate-unit-temp.test.mjs` exercises actual npm/gate-style commands, two workers sharing one root, concurrent isolated runs, failed run, Windows long paths and an intentionally open SQLite DB; storage/server project-backup, system-variants and `data-boundaries` (including its child-process project read) passed individually, as did the separate two-worker backup, numbering, apply, operator-write and auth run | Browser processes use Playwright's config, not this Vitest setup. Abrupt process termination and real Mac operation remain unverified; full unit/E2E regression is pending integration. |

The gate requires an explicit spec even for a unit/tooling-only diff. The asset cases are the closest direct compatibility smoke for the changed legacy asset seed; they are not evidence of any changed production behavior. Recommended focused command (not run in TS1):

```powershell
$env:XTEA_TEST_WORKERS='2'
npm run gate -- --focused --spec tests/e2e/project-assets.spec.ts --grep 'migrated legacy identity|over-quota restored assets' --reason 'Transactional legacy asset fixtures and shared unit-temp lifecycle; exercise identity restore and over-quota recovery alongside affected units'
```

The fixed preflight runs automatically. Focused success would be review evidence only; a fresh full gate on the integration tip remains required.
