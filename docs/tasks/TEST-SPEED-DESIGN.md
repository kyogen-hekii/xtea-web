# TEST-SPEED-DESIGN — preserve evidence, remove repeated work

Status: **Phase 2 available as an opt-in** on `task/test-speed-1130`; see §7 for Phase 1 measurements and §8 for overlap limits and validation. Historical design below starts at `760efd7e`. No timeouts, workloads, gate selection, or `mise.toml` changed; no browser/full gate executed. The **60-minute Windows full** and **70–75-minute sequential** design targets are still conditional, not validated by this pilot.

## 1. Evidence and reproduction

Historical source directory: `C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/w-stack/.scratch/gate/`.

- Verdict: `2ec2bffca79d.json`, full, clean, passing, Node 24.19.0 / SQLite 3.53.3, Windows. SHA-256: `ec8d7ee7c9d024fdfbe9ac373247750fd0c1ffe9aeda7e54cf303f8da3617f8d`.
- Unique run prefix: `2ec2bffca79d.62d2d365-4b16-44a2-b1f9-c06db4f98500`.
- Read/process the prefix's `unit.log`, `e2e-parallel.json`, `e2e-exclusive.json`, `e2e-plan.json`, `e2e-parallel.log`, `e2e-inventory.log`, and aggregate `log` with the committed read-only analyzer. It emits hashes, **all 662 unit file durations**, all browser case/spec durations, worker timelines, percentiles, and inventory reconciliation; it is not a gate validator.

```powershell
$p = 'C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/w-stack/.scratch/gate/2ec2bffca79d'
# Output directory must exist; analysis never writes into the source worktree.
node tests/speed-analysis/analyze.mjs "$p.json" "$p.62d2d365-4b16-44a2-b1f9-c06db4f98500" > .scratch/speed-analysis/results.json
```

Configuration/source inspection: `docs/gate.md`, `tools/gate*.mjs`, `tools/unit-temp-setup.mjs`, `vite.config.ts`, `playwright.config.ts`, `.github/workflows/gate.yml`, and fixture/consumer files below. Gate/config/browser-support/backup-spec files inspected have no diff between the historical SHA and this task's starting revision. Current local hardware reports Ryzen 5 7640HS, 6 cores / 12 logical CPUs, 28.8 GiB RAM; this is **not historical CPU/RSS telemetry**. Linux runner: separate Hyper-V host, 6 vCPU / 24 GB, not a Windows shard.

### End-to-end accounting

| Stage | Gate seconds | Minutes | Share of summed stages |
| --- | ---: | ---: | ---: |
| Tooling | 43 | 0.72 | 0.9% |
| Check | 7 | 0.12 | 0.1% |
| Build | 10 | 0.17 | 0.2% |
| Browser preflight | 16 | 0.27 | 0.3% |
| Units | 2,584 | 43.07 | 51.4% |
| E2E | 2,372 | 39.53 | 47.1% |
| **Sum** | **5,032** | **83.87** | **100%** |

This reconciles the reported approximately 85 minutes; summed stage seconds are not an independently timestamped total invocation duration. Recorded unit/preflight/E2E slot waits are all **0 s**. Optimizing everything before units can save at most **1.27 min**, not tens of minutes.

## 2. Units: execution dominates, not transforms

One unnamed Vitest project; directories below are attribution groups, **not independently timed projects**. Configuration: default `forks`, `isolate: true`, maximum **4 workers** unless `XTEA_TEST_WORKERS` overrides it; Node environment except file overrides, global temp-root setup, per-file `list-scan-clock.ts` setup. Actual unit worker IDs/override/CPU are not recorded in this historical text log. Four is the configured model, not a measured CPU count.

| Attribution group | Files | Declared cases | Sum of file test seconds | Share |
| --- | ---: | ---: | ---: | ---: |
| `packages/storage` | 396 | 19,322 | 8,029.209 | 83.3% |
| `apps/server` | 71 | 1,048 | 1,421.760 | 14.7% |
| `packages/model` | 83 | 2,452 | 95.115 | 1.0% |
| `apps/web` | 61 | 498 | 88.731 | 0.9% |
| `packages/legacy-import` | 51 | 434 | 5.027 | 0.1% |
| **Total** | **662** | **23,754** | **9,639.842** | **100%** |

Historical result is **23,742 passed + 4 expected failures + 8 skipped**, not 23,754 ordinary passes. Preserve and explicitly inventory those existing statuses; do not introduce new skips/expected failures to improve time. Browser evidence has no such exceptions.

| Vitest accounting | Seconds | Interpretation |
| --- | ---: | --- |
| Runner elapsed | 2,572.11 | 11.89 s below rounded gate unit stage; not attributable entirely to cleanup |
| Tests | 9,639.84 | Sum across files, including work inside test execution/hooks; not CPU seconds |
| Import/collection bucket | 500.15 | Module evaluation/collection; no separate collect timing in this report |
| Transform | 34.03 | Aggregate, potentially overlapping other work |
| Setup | 7.78 | Not all test fixture setup: fixtures called from tests are in the test bucket |
| Environment | 36.32 | Aggregate environments, including jsdom |
| Global teardown / worker startup / fixture teardown | **Not separately recorded** | Need instrumentation, not subtraction presented as measurement |

At four workers, test-time occupancy is `9639.842 / (4 × 2572.11) = 93.7%`; average **3.75 test-seconds per elapsed second**. This is **not CPU utilization**: SQLite I/O, subprocess waits and async crypto count too. Ideal test-only packing is **2,409.96 s (40.17 min)**. The entire gap to runner elapsed is just **162.15 s (2.70 min)**, encompassing imports/environments/startup/idle. Eliminating isolation overhead cannot explain a 20-minute saving at unchanged test durations. Aggregate timing categories must not be added to wall time.

### Heaviest unit files

Paths are under `packages/storage/src/` unless prefixed otherwise. Durations are cumulative test execution per file, not full process startup.

| File | Cases | Seconds |
| --- | ---: | ---: |
| `application-list-memory.test.ts` | 14 | 433.914 |
| `application-migration-defaults.test.ts` | 3,252 | 337.764 |
| `application-filter-floating.test.ts` | 12 | 262.897 |
| `apps/server/src/runtime-direct-presentation.test.ts` | 131 | 211.672 |
| `application-o09-session-scalars.test.ts` | 343 | 210.880 |
| `application-o09-reference-phase-endings.test.ts` | 822 | 197.824 |
| `apps/server/src/auth-evidence.test.ts` | 96 | 193.276 |
| `sql-s30-context.test.ts` | 220 | 172.711 |
| `application-aggregate-numbering-delete.test.ts` | 184 | 169.547 |
| `application-script-syntax.test.ts` | 216 | 162.705 |

Top ten sum **2,353.190 s**, only **24.4%** of unit work. The memory suite intentionally executes 100,000-row scalar/BYTEA scans and checks heap/root/key preservation: **keep those workloads**. Floating-filter cases perform many ordinary/retained queries within each case. Migration-default fixtures mostly use `:memory:`; a disk-template proposal must not claim its 337.8 s as disk-seeding savings.

### Repeated fixtures: what is established

| Candidate and direct source | Historical exposure / observation | Safe optimization boundary |
| --- | --- | --- |
| `ProjectStore.create/saveApplication/applyApplication`; storage and server fixtures | Repeated fresh projects, migrations, seeds and cleanup inside tests; their individual times are absent from the gate log | Copy a closed, immutable baseline into a **private writable root**; never share a live DB/VM/session. Keep migration/import/recovery-under-test calls fresh |
| `tests/fixtures/o09-session-scalars.ts` and `application-o09-session-scalars.test.ts` | 343 cases, 210.9 s; fixture rereads/hashes XML, parses/imports, optionally exports/reimports, creates/applies DB and seeds rows | Cache only immutable preconditions; the import round trip when it is asserted must still execute |
| `apps/server/src/auth-evidence.test.ts` | 96 cases, 193.3 s; common fixture provisions owner plus three strong user credentials, then logs in | Reuse test-only immutable credential baselines outside credential-generation/rotation tests; fresh auth stores, login, cookies and session lifetimes; **do not weaken scrypt parameters** |
| O09 readers / comparison | Filename cohort: 66 files / 4,120 cases / 1,411.3 s, **mostly runtime acceptance, not JSON parsing**. `o09-comparison.test.ts` 73.3 s, `o09-reader-process.test.ts` 12.6 s | `inspectMatrix` already caches one byte snapshot per document per invocation. Further cache must retain corrupt-input/hash/reader-failure detection |
| PDF/report and Excel | `report` filename cohort: 45 files / 2,047 cases / 1,141.0 s; Excel-output file: 50 / 25.55 s. Cohorts overlap, not additive | `pdf-inspection.ts`, `o09-output-inspection.ts`, `read-xlsx.ts` inspect actual generated bytes. Cache immutable font/oracle parsing by content hash, **not generated output or comparison verdicts**; every generation/output assertion stays fresh |

### Narrow local measurements (not gate evidence)

Node 24.19.0 was invoked explicitly: shell `node` resolves to unsupported 26.10.0. Logs/scripts remain under `.scratch/speed-analysis/`; no browser ran. Six sequential fixture samples (first included) give these medians, with no full-load or CPU/RSS characterization:

| Operation | Median ms | Implication |
| --- | ---: | --- |
| Empty execution fixture create / save / apply | 16.84 / 20.54 / 54.59 | About 92 ms baseline initialization |
| Closed root recursive copy | 6.56 | Approximately **85 ms** per eligible setup saved before validation/copy extras; not a ready-to-use fixture implementation |
| `openDatabase(':memory:')` and close | 0.21 | Do not assume every SQLite open is expensive |
| O09 scalar captured XML read + hash | 0.27 | Hash removal is neither justified nor a substantial win |
| Full scalar fixture construction authored / imported | 3.88 / 9.20 | Parse caching alone cannot explain 210.9 s for this file |
| `createStrongCredential` | 161.10 | Repeated cryptographic setup is worth attributing separately; cold first sample 440.69 ms |
| Delete original and copied root | 2.37 | Small for this fixture only; says nothing about large global temp cleanup |

Pool experiment: five existing files (`packages/model/src/{edit-codes,runtime-preparation}.test.ts`, `packages/legacy-import/src/native-definitions.test.ts`, `packages/storage/src/application-single-selection.test.ts`, `apps/web/src/help-pdf.test.ts`), each command `vp test run <these files> --maxWorkers=4`, sequentially:

| Flags | Elapsed | Test time | Result |
| --- | ---: | ---: | --- |
| `--pool=forks --isolate`, first/cold | 15.86 s | 329 ms | 90 passed, 1 existing skipped |
| `--pool=threads --isolate` | 1.25 s | 251 ms | Same |
| `--pool=forks --no-isolate` | 2.30 s | 284 ms | Same |
| `--pool=forks --isolate`, warm control | 2.31 s | 299 ms | Same |

First-run environment time was 15.54 s versus 0.74 s warm. **Do not advertise a 12× thread speedup from the cold comparison.** Warm thread result is encouraging for startup-heavy small selections; no-isolate showed essentially no gain here. This sample does not cover QuickJS/native SQLite worker behavior, global mutation, or full-load determinism.

## 3. Browser accounting

| Phase | Cases / specs | Workers | Gate wall | Report wall | Sum of case durations |
| --- | --- | ---: | ---: | ---: | ---: |
| Inventory | 1,713 / 193 | list only | 5 s | — | No execution evidence |
| Parallel | 1,708 / 192 | **4 actual concurrent lanes** | 2,342 s | 2,341.019 s | 9,231.080 s |
| Exclusive backup | 5 / 1 | 1 | 25 s | 23.944 s | 19.483 s |

Parallel occupancy: `9231.080 / (4 × 2341.019) = 98.58%`. Total unused lane capacity is **133.0 lane-seconds**, only **33.25 wall-equivalent seconds**. Timeline shows about **2,263.81 s with four cases active**, 51.45 s with three, 8.14 s with two, 5.21 s with one, and 12.41 s with none. A 3 ms apparent five-case overlap is timestamp/duration rounding noise, not a fifth concurrent lane. Seven worker process indices (0–6) appear across four `parallelIndex` lanes; later replacement processes are not extra concurrency or retries. All 1,708 cases have one passing attempt.

First case starts **7.01 s** after parallel report start; last ends **5.39 s** before report finish. Those bounds include server/auth/loader/browser startup and shutdown, not just browser launch. One configured server/root is shared per phase, **not restarted for every case**. Playwright normally shares a browser per worker and creates fresh contexts/pages per case. `owner-test.ts` already shares a real owner login per worker, and `runtime-test.ts` performs per-case session cleanup. Additional servers are intentional in restart/history/timer/auth cases (`support/{history,restart,timer}-server`, `filter-history.spec.ts`, `s12-runtime-admission.spec.ts`, etc.). Do not remove the restart that the case proves.

**Not measurable from these reports:** browser/context launch vs hooks vs request/seed/cleanup cost, per-case server construction time, server event-loop saturation, CPU, RSS, disk latency. JSON contains explicit `test.step` timings, not the complete Playwright fixture/API trace. No passing traces are retained. P0 below fills these gaps before savings are claimed.

### Browser concentration

| Spec (`tests/e2e/`) | Cases | Case-seconds |
| --- | ---: | ---: |
| `argument-contracts.spec.ts` | 288 | 1,421.725 |
| `check-list.spec.ts` | 58 | 788.434 |
| `option-dialog.spec.ts` | 83 | 649.787 |
| `input-dialog.spec.ts` | 56 | 400.849 |
| `call-lifetime.spec.ts` | 49 | 249.119 |
| `prompt-exchange.spec.ts` | 35 | 214.904 |
| `s12-runtime-admission.spec.ts` | 39 | 201.332 |
| `o08-accessibility.spec.ts` | 28 | 166.837 |
| `reference-editor.spec.ts` | 12 | 159.099 |

Top four are **35.3%** of parallel case work. Median / p90 / p95 / p99 case: **4.620 / 8.767 / 12.063 / 21.907 s**. Slowest: filter-history R26 **39.191 s**, batch-list 251-target **34.907 s**, reference-editor XF390 modern/web/legacy **34.316 / 32.557 / 23.644 s**, checklist maximum **27.947 s**. The **28 cases ≥20 s total 697.523 case-seconds**: even deleting their entire execution (forbidden) would save only **2.91 min at four lanes**. Optimize recurring paths, not just the slowest titles.

Measured top-level steps: **3,590 reload-and-settle calls / 1,895.305 s**, **2,024 standalone settle calls / 316.808 s**, **268 start-retained-and-settle calls / 204.028 s**. Reloads alone represent **7.90 wall-equivalent minutes**. These are partial step timings, not all fixture costs; nested step totals must not be added again. Preserve recovery checkpoints and pending-work synchronization. Investigate faster bootstrap/response processing, not removal of reloads or shortening stability polls to force a win.

### Why the exclusive phase exists (all five cases)

`tools/gate-browser-phases.mjs` classifies the **whole backup file**, not individual case tags. The historical policy protects catalog-before/after assertions against unrelated project creation. At this revision `publishedCopies` already uses unique-name scoping and injects unrelated creation in key cases; `docs/gate.md` still describes the older whole-catalog rationale. That discrepancy needs review, not silent weakening of assertions.

| Case | Seconds | Exclusivity rationale at selection boundary |
| --- | ---: | --- |
| Whole authored download/cancel/restore/edit/PDF | 7.001 | Restore publication/cancellation; file-wide historical catalog guard |
| Imported backup | 2.325 | Inherits file guard; no independent whole-catalog assertion found |
| Design-only backup | 2.170 | Inherits file guard; no independent whole-catalog assertion found |
| RV-O03-02 imported business data/corrupt management JSON | 3.447 | Invalid preview must not publish a copy; file guard |
| Busy input/corruption/staged failure/numbering | 4.540 | Refusal/failure publication and isolation; file guard |

Even eliminating the separate phase entirely saves at most **25 s (0.42 min)**. Prefer keeping it until a private-catalog fixture or independent assertion audit establishes safe overlap. Never replace a whole-catalog invariant with a weaker count merely to parallelize.

## 4. Prioritized options and savings model

All estimates below are **wall minutes**, relative to this baseline, not additive promises. Fixture eligibility counts and contention factors are explicit hypotheses to measure. S/M/L = roughly ≤2 / 3–5 / >5 engineering days including tests/review. Coverage-preserving validations apply in §6.

| Priority / option | Saving and calculation | Risk / effort | Validation / decision |
| --- | --- | --- | --- |
| **P0: timing and resource attribution** | 0 directly; prevents pursuing the wrong 40 minutes | Low / S | Instrument a few representative files/cases; report nested-exclusive fixture timings, worker process trees and CPU/RSS/I/O; inventory same cases |
| **P1: immutable setup templates + credentials** | Planning **4–6 min**, conditional: 5,000–10,000 eligible DB setups × 0.085 s / 4 / 60 = **1.8–3.5 min**; 1,000 eligible setups avoiding three 0.161 s credential generations adds **2.0 min**. Counts are not yet measured; zero credit for setup-under-test | Medium-high / M–L | Attribute calls first; private clone parity, mutation isolation, crash/lock/sidecar tests; retain real creation/import/credential tests. Do not count overlapping savings twice |
| **P1: incidental UI/API seed batching** | Planning **2–4 min** if e.g. 800 eligible cases save 0.6–1.2 s: `800 × (0.6–1.2) / 240`. Existing specs already heavily use API/SQLite setup; no blanket “replace UI with API” saving | Medium / M | Start with top four specs; distinguish asserted editor/import journeys from incidental setup; preserve every UI assertion, row count and runtime write under test; seed equivalent validated state |
| **P1: optimize repeated reload/bootstrap work** | Conditional **1.0–1.6 min**: 13–20% of 1,895.305 s / 240. May overlap seed/server improvements | Medium-high / M–L | Instrument same reload checkpoints, network and server queue; keep all 3,590 reloads and synchronization semantics. Shared-server bottleneck is a hypothesis; trial private worker servers only if telemetry supports it |
| **P1 experiment: threads, keep isolation** | Planning **0–1.5 min**; all non-test headroom is only **2.70 min**. Small warm selection improved 2.31→1.25 s, not a full-suite prediction | Medium / S–M | Test pure/model, jsdom and native/QuickJS/SQLite cohorts separately at 2/3/4 workers; check process-exit, temp cleanup, globals and memory. Keep forks for incompatible files |
| **Do not globally disable isolation** | Tiny sample 2.31→2.30 s: **no demonstrated gain**. At most the same overhead budget above | High / M | Only audited pure projects might qualify; order permutations and mutation sentinels required. `listReadScanClock`, mocks, env/clock changes and module caches make blanket reuse unsafe |
| **P2: concurrent unit + E2E stages, one gate** | At 4+4, no-slowdown ceiling `43.07+39.53−max(...)` = **39.53 min**. Safer 3+3 model: `max(43.07×4/3,39.53×4/3)=57.42 min`; with 15% contention + 1.27 overhead, **67.3 min total**, saving **16.6 min**. Splitting the existing four slots 2+2 gives ≥87.4 min total: **no win** | High / L | Only after bounded resource experiment and contract review; see below. Do not run two overlapping gates to simulate this |
| **P3: longest-first scheduling / split giant files** | Browser ideal whole-spec case-time LPT = **2,309.10 s** vs 2,341.02 s observed: only **0.53 min headroom**. Units already pack well: budget **0–0.5 min**, not 433 s just because one file is large | Low-medium / S–M | Existing Vitest sequencer uses duration history; measure before replacing. Playwright has multiple fixture groups and explicitly parallel specs: file span is not one indivisible job. Split only independent cases, retain stable evidence mapping |
| **P3: remove backup serialization** | **0–0.42 min**, ceiling is whole 25 s phase | Medium / M | Keep private-catalog assertions; same five cases and attempts. Low return compared with fixture work |
| **P3: content-hash cache legacy/O09/font readers** | Planning **0–0.5 min**. O09 comparison+reader files total 85.94 s / 240 = **0.36 min**, only part cacheable. Scalar read/hash is 0.27 ms; 343 such calls save **<0.001 min** at four workers | Medium-high / M | Cache decoded immutable inputs keyed by bytes + parser/schema/options/version; clone/freeze consumers, invalidate changed/corrupt bytes. Never cache generated outputs, comparison verdicts, or an import being tested |
| **Process: focused/quick before integration** | **0 per mandatory full**; each avoided unnecessary worker full saves ~**84 min**. Eligible exact-input quick reuse can avoid up to **43.07 min**, less for affected-only units | Low-medium / S | Keep consumer impact table, path-reader graph and add-only browser selection. Last full's unit cache was **ineligible: untracked/ignored unit/unknown inputs**; diagnose paths, do not relax hashing or delete user data. One fresh full per actual integration tip remains mandatory |
| **Windows + Linux sharding** | **0 authoritative saving under today's contract**. If policy changed and speeds equal, ideal ~43 min total; with Linux 1.3× slower and weighted shards, ~48 min (`82.6/(1+1/1.3)+1.27`), before dispatch/transfer overhead | High / L + user decision | Requires distributed verdict/OS evidence policy, calibration and parity; not an immediate recommendation |

External `e2e-inc/e2e` runner remains rejected (reported **19% slower**). No retries, timeout increases, reduced row counts, omitted parameter variants, skipped PDF/Excel generation or fewer assertions are speed options.

### Concurrency and sharding conditions

**Local overlap:** maintain fail-fast runtime/tooling/check/build/two-case preflight first. Then a single parent gate owns the machine-wide heavy-work reservation and supervises both fresh child stages, preserving separate artifacts and exact unit/E2E completion checks. On either failure, cancel/drain the sibling and mark incomplete work failed/skipped; never publish partial success or promote cancelled work into reusable evidence. Exclusive backup still follows its ordinary browser phase. Different temp/data roots and allocated ports; no shared writable fixtures or auth state between commands. Review canonical ordering changes in `docs/gate.md` and gate tooling tests.

Start profiling with **3 unit + 3 browser workers** (a proposed reviewed change from today's four-browser setting), aggregate process-tree RSS budget **18 GiB**, no sustained paging, no worker reaping, and per-case p95 no more than **15%** above comparable solo runs. Include server, SQLite helpers, Chromium descendants and crypto threads in the budget, not just worker PIDs. Compare solo and overlap at identical budgets; only then try 4+4. The 4+4 theoretical gain is not the recommended commitment. Keep full gates alone on the machine, even if one gate eventually overlaps its own stages.

**Reservation discrepancy:** user operational policy says one shared slot, but `gate.mjs` falls back to `XTEA_GATE_SLOTS || 2`, and the current analysis shell has no override. Historical wait=0 does not establish effective slot count. Make the one-gate policy explicit/fail-closed before overlap experiments. `createSlots` has one mutable `held` variable: do **not** call its current `withSlot` twice concurrently; reserve once for the supervised stage group.

**Cross-OS:** current Windows-all authority means Linux can supply supplemental compatibility evidence, not substitute for missing Windows cases. To count distributed execution would require an explicit policy decision and: same source SHA/clean tree; pinned runtime/browser/dependency manifests per OS; OS-aware test eligibility including native SQLite/WASM/paths/locks/permissions/PDF/font/TZ behavior; calibrated Windows/Linux timings; a complete planned case manifest and exact disjoint shard union; zero missing/duplicate/retried/skipped browser attempts; all shard failures/timeouts failing the parent; authenticated durable reports tied to run/shard IDs; fresh builds/preflight and all required fresh units; both platforms' mandatory compatibility cases retained. Installed dependency hashes differ across OS and cannot masquerade as same-environment cached evidence. No push or CI dispatch is authorized by this design.

## 5. Recommended rollout and targets

| Phase | Work, in order | Exit condition and cumulative full target |
| --- | --- | --- |
| **0 — measure** | Keep analyzer; add a timing reporter in a later implementation. Measure DB initialization/seed/copy, crypto, legacy import, O09 readers, generation/inspection, global cleanup; browser launch/context/seed/bootstrap/reload/cleanup; sample process-tree CPU/RSS/disk at 1 s. Select representative heavy and cheap cases; include both authored/imported and restart/recovery | Exact case reconciliation and attribution covering proposed savings; **84 min baseline**, no claimed speedup |
| **1 — structural quick wins** | Audited immutable test baselines/credential setup, API seed batching only outside acceptance actions; trial isolated threads; optimize repeated bootstrap work if measured. Keep fresh runtime/generation and current sequential stage order | Aim units **38 min**, E2E **34 min**, fixed overhead **1.3 min** → **73.3 min** (70–75 range). Targets need about 5.1 + 5.5 min savings; option rows overlap, so measure rather than sum them |
| **2 — bounded overlap** | Fix reservation contract; controlled 3+3 experiment and supervision/failure tests; retain sequential fallback | With phase-1 U=38/E=34: `1.3 + max(38×4/3,34×4/3)×1.15 = 59.6 min`. **Commitment target ≤60 min** only if ≤15% contention and resource/coverage conditions hold |
| **3 — optional follow-up** | Measured long-first scheduling, reader caching, backup isolation; consider 4+4 only with headroom | Stretch **45–50 min**, not promised: phase-1 4+4 at 20% slowdown gives `1.3+38×1.2=46.9 min`. Otherwise retain ~60 or sequential ~73. Cross-OS sharding is a separate policy project |

If Phase 0 cannot substantiate eligible fixture/setup time, revise the 60-minute target rather than hiding tests. Optimizing real runtime CPU paths may then be required; the preserved workloads remain the performance workload, not something to reduce.

## 6. Evidence, failure detection and handoff

Before changing any shared fixture/helper, record a change→consumer→test table per `docs/gate.md`. Suggested first impact scope:

| Changed surface proposed | Direct consumers / exact validation | Exclusions |
| --- | --- | --- |
| Immutable setup roots and credentials | `application-o09-session-scalars.test.ts`, `auth-evidence.test.ts`, `runtime-direct-presentation.test.ts`; add template-vs-fresh state/hash, private mutation, lock/sidecar/cleanup cases | Do not bypass migration/import/credential/restore steps asserted by a case; `application-migration-defaults.test.ts` is not a disk-seed win |
| Browser setup / runtime cleanup / reload | `argument-contracts.spec.ts`, `check-list.spec.ts`, `option-dialog.spec.ts`, `input-dialog.spec.ts`; existing `settle.spec.ts`, `runtime-session-cleanup.spec.ts`, affected restart/auth consumers discovered by search | Editor/reference/import journeys retain actual UI setup when it is acceptance behavior; keep pending-work/recovery checkpoints |
| Pool / scheduler / gate overlap | Native SQLite helper, QuickJS/report, model/jsdom cohorts; `tools/gate*.test.mjs`; unit-temp cleanup and browser exact-inventory negative tests | Small pure-file success is not proof of native/full-load safety |

Validation protocol for later implementation:

1. Capture the same revision's complete case manifest before/after; compare titles, parameters, status classes and assertions, not just counts. Preserve all current ledger links. File splits change Playwright IDs/locations: explicitly map old→new identities and update evidence references, with a newly generated exact inventory. No omitted/retried browser cases; no newly skipped/expected-fail units.
2. Pair baseline/candidate **narrow** runs in a planned order, including warm controls; report cold/warm separately and record machine load. Do not turn a failure into a timing sample by retrying it. Stop, retain artifacts, fix the failure pattern; never re-roll a full gate after a load flake.
3. Seed equivalence: schema, rows, rowids, constraints, revisions, assets, source metadata, numbering/backup sidecars and absence of sessions/leases must match fresh setup. Fully close/checkpoint before template creation, copy rather than hardlink, open independent writable copies, verify template immutability afterward. Cache keys include input bytes, factory/adapter/schema version and relevant runtime/platform configuration. Cache corruption/misses fail safely or rebuild preconditions, never reuse an acceptance result.
4. Comparable failure detection: inject a wrong seed, alter a captured byte, corrupt PDF/XLSX structure/value, leak a session/lock, and force a child/shard failure. Demonstrate the **same owning assertions/gate failures** with optimization enabled. Readers and production generation must not share a cached result that makes a bug self-confirming. Exercise order permutations and parallel mutation isolation.
5. Follow focused review scope (roughly ≤10 connected specs per checkpoint), fresh build/preflight, and affected units; broader regressions remain pending. Once reviewed, coordinator runs **one fresh Windows full gate alone** on the actual integration tip. Cite its canonical JSON; analyzer/narrow timings/focused evidence do not authorize integration. Retain sequential execution if overlap fails the budget.

### Design-turn verification and limits

- Analyzer executed successfully against all listed historical artifacts; asserts 662 file rows / 23,754 declared unit cases and inventory/plan/report identity equality for 1,713 browser cases, all with passed retry-0 results. Complete output/hashes: `.scratch/speed-analysis/results.json`.
- Four bounded five-file unit measurements passed with identical 90-pass/1-existing-skip outcomes; logs `pool-{forks,threads,no-isolate,forks-warm}.log`. Fixture microprobe completed six iterations, only its disposable roots were created/deleted; `fixture-probe.{ts,json,stderr}` retained locally.
- `node --check tests/speed-analysis/analyze.mjs`, explicit Node 24.19.0 `npm run check` (exit 0; existing repository warnings), and `git diff --check` passed. Check output: `.scratch/speed-analysis/check.log`. No canonical gate verdict is claimed for this design-only change.
- Product/tests unchanged. No full/focused/browser gate, deployment, remote push, CI invocation, or edits to other worktrees. This is an implementation self-check, not independent review.
- Remaining evidence gaps are explicit: historical per-fixture/hook/CPU/RSS/launch/context attribution, counts of safely templateable setups, concurrent slowdown/resource stability, and Linux/Windows timing and semantic equivalence. They block claiming the projected savings, **not delivery of this design**.

## 7. Phase 1 implementation pilot

The implementation optimizes two measured unit fixtures and one shared bootstrap path; it does **not** yet demonstrate several minutes of full-gate savings. It makes no concurrency, pool/isolation, Playwright scheduling, selection, assertion, timeout, or workload changes.

| Step | Commit | Changes and coverage boundary |
| --- | --- | --- |
| Opt-in timing | `4b6e514a`, `d5f02e7d` | Structured unit spans for O09 capture/import, seed/apply, copy, execution and cleanup, plus auth provisioning/derivation and point-in-time worker RSS. Optional browser reporter aggregates fixture/hook/test steps; explicit nested spans separate pre-reload wait, navigation through load, post-load recovery, and staged API seeds. No timing artifacts can authorize integration |
| Immutable setup | `a2ed9871`, `4371d91b` | Two bounded, file-local O09 templates for the current captured item (authored/imported). Every case still reads/verifies/imports its input, copies a closed project into a private writable root, applies row changes/padding, checks the original snapshots and runs a fresh VM. Cache equality ignores only the single document's freshly generated UUID; queries use the persisted UUID. Copies reject live SQLite sidecars. Auth fixture reuses one independently salted baseline per role with copied buffers; owner provisioning, real logins, credential mutations and the stores themselves remain fresh |
| Batch incidental seed writes | `4371d91b` | One SQLite transaction per unpublished scalar template seed and prepared statements reused per table/column shape. Same captured rows, raw values, and insertion order. No UI acceptance or API seed assertion replaced |
| Bootstrap/recovery response tracking | `e6738542` | Drain the tracking clone to EOF instead of buffering a second `ArrayBuffer`. Caller retains its branch; pending/async-error behavior, reload events, and all three 20 ms settle polls stay intact |
| Longest-first unit scheduling | `071eafad` | Vitest duration history wins; a cold worktree uses historical weights for 19 long files before the stock size fallback. Failed-first and project/isolation groups are retained; only order changes. Config provenance includes the sequencer. Browser ordering stays unchanged: the supported Playwright selection API does not set dispatch order, and changing groups/servers was not justified here |

### Observed effects (Windows, Node 24.19.0)

Times below are **not** a paired full-stage benchmark. The initial same-checkout baseline's fork workers exited unexpectedly after 53.28 s (91 completed cases); no whole-run timing is inferred and the baseline was not retried. Negative results are kept in `.scratch/speed-analysis/phase1-before.{log,err}`.

| Scope | Before | After | Interpretation |
| --- | ---: | ---: | --- |
| O09 scalars — same 74 completed case names | 41.905 test-s | 39.155 test-s | −6.6% in this diagnostic subset; solo corrected run vs partial two-file baseline, so load is not controlled |
| Auth evidence — same 17 completed case names | 40.698 test-s | 28.770 test-s | −29.3% in this diagnostic subset; mixed file loads, not a whole-file attribution |
| O09 template creation/seed calls (342 scalar executions) | 342 fresh setups before sharing; first instrumented candidate also built 342 | 172 builds, 342 private copies, **170 hits** | First instrumented candidate exposed fresh import UUID churn. Normalizing only the UUID enabled hits; final build+seed spent 30.03 s, all copies 4.73 s, all imports still ran (3.93 s) |
| Fixture user credential derivations | 3 per fixture (288 expected at 96 fixtures) | 3 actual, 0.596 s | 96 actual owner provisionings still ran (20.94 s); login/route derivations remain in test bodies |
| Synthetic 64-row on-disk SQLite setup (6 runs/arm) | 692.69 ms | 10.04 ms | Median autocommit + prepare per row vs transaction + reuse; both returned the same ordered rows. Not an extrapolation to actual scalar seeds |
| Synthetic 4 MiB tracked response (12 runs/arm) | 3.61 ms | 2.13 ms | Median Node stream microprobe including caller-body consumption. Pending released after body completion; same bytes delivered. Removes an extra contiguous 4 MiB allocation in this probe, **not measured Chromium/reload latency** |
| Cold scheduler replay, 662 historical files, four lanes | 2,411.19 s | 2,411.28 s | No modeled makespan gain. Same files; four heaviest start immediately rather than relying on source size. Peak resource effect under a full gate remains unknown |

Run unit profiling with `XTEA_TEST_TIMINGS=1` on direct `vp test run` commands. For a later **authorized** browser measurement use that opt-in plus `--reporter=list,./tests/e2e/support/timing-reporter.ts`; keep exactly one browser run. Reporter startup/finish gaps are inclusive, not isolated server durations; fixture/hook/step entries can nest and are not additive. CPU, total process-tree peak RSS, per-case server start/stop, PDF/Excel profiles and user-visible reload latency still need dedicated measurements.

### Verification and review scope

| Surface | Direct evidence here | Pending |
| --- | --- | --- |
| Scalar setup + auth credential fixtures | Corrected scalar run: **343/343** (153.30 test-s, 162.46 wall-s). Auth: **96/96** (151.39 test-s) in the three-file run. The original assertions and test/parameter declarations are unchanged by diff | Full-load effect, cross-platform behavior, broader eligible setup cohorts |
| Tracked responses and browser timing | `activity.test.ts` **7/7**, including delayed body, untouched caller response, and failed/bodiless requests. `npm run check` passed. No `.spec.ts` changed | Browser coverage specifically pending for `settle.spec.ts` (delayed recovery/debounce), `batch-list.spec.ts` (real restore checkpoints), `check-list.spec.ts` (retained reload), and shared setup consumers. User excluded all Playwright runs in this turn |
| Vitest sequencing / distribution inputs | Three-file candidate run **446/446**; corrected scalar run under the final sequencer; `node --test tools/gate-distribution.test.mjs` **109/109**. Cold replay preserved the identical set; `npm run check` (0 errors, 20 warnings) and `git diff --check` passed | Authoritative full performance and cold-start resource headroom; no claim that long-first reduced elapsed time |

Artifacts: `.scratch/speed-analysis/phase1-{after,template,distribution,check}.log`, `phase1-summary.json`, and disposable `phase1-micro.{ts,json}`. Checks here are self-verification only, not independent review or a gate verdict. No full, focused, or Playwright run and no push. Before a broader rollout, profile the eligible setup count and verify browser timing on an authorized integration checkpoint; do not extrapolate these deltas to the 60-minute target.

## 8. Phase 2 implementation and validation

`--full --overlap` is Windows-only and opt-in. `--full` alone stays sequential. The policy and operator checklist are in [docs/gate.md](../gate.md#experimental-windows-full-gate-overlap). No full-load timings, default adoption, or achieved 60-minute gate are claimed.

| Changed surface | Existing consumer / evidence | Pending |
| --- | --- | --- |
| Shared heavy slot (`50411685`, wired in `7157ec7a`) | All tiers use the same slot. `tools/gate-slots.test.mjs` checks wait/release, stale-lock refusal and rejection of nested ownership; the real Windows grandchild test checks drain before unlock | Older checkouts may still use a second slot; keep all other gates idle |
| Full scheduling and Windows supervisor (`7157ec7a`) | `tools/gate-overlap.test.mjs`: unchanged preflight barrier, canonical stage order, fail-closed result accounting, unit/exclusive barrier, cancellation, native process-tree/argv/commit-limit checks. `tools/gate-browser-phases.test.mjs`: only ordinary worker count changes; inventory and one-worker backup remain exact. `tools/gate.test.mjs`: sequential/quick/docs behavior and unit evidence checks | Actual Chromium/server behavior inside Windows Jobs, 3+3 worker contention and host paging |

Self-verification: **263/263** `tools/gate*.test.mjs` checks on Windows Node 24.19.0; `npm run check` passed (zero errors; 20 existing warnings). Logs: `.scratch/speed-analysis/phase2-{tooling,check}.log`. No browser or full gate was run. This is not independent review or integration evidence. Run one authorized full on the clean Windows integration tip, inspect the exact reports and resource/timing logs, and keep opt-in until both safety and elapsed-time benefit are established.
