# Gate execution and unit reuse

`npm run gate -- [--base main] [--spec tests/e2e/example.spec.ts] [--full]` writes the canonical verdict to `.scratch/gate/<12-char-sha>.json`. Keep citing that JSON. Each invocation also keeps uniquely named aggregate/stage logs, including failed runs; `<sha>.log` remains a convenience copy of the latest aggregate log.

## Focused verification before independent review

Workers use an explicit review scope:

~~~sh
npm run gate -- --focused --spec tests/e2e/workspace.spec.ts --reason "Workspace creation, persistence and reload"
~~~

Name every spec needed for the changed acceptance criteria and shared risks. One optional --grep expression can select representative cases; every named spec must still execute at least one passing case. Include an existing caller/compatibility scenario when changing shared runtime or browser setup. Missing reasons/specs, unknown paths, contradictory --full, absent selections, setup errors, skips, retries and unexpected results fail the gate. The reason and explicit coverage are preserved in JSON. This scope does not invoke the LLM selector or expand through the broad infrastructure rule.

Focused order is runtime/tooling/check, fresh build, the fixed two-case preflight, the selected fresh browser cases, then affected units or eligible immutable reuse. A browser-contract failure therefore stops before expensive units. Ordinary quick/full ordering and selection remain conservative; changing browser support also triggers all E2E in ordinary quick.

Evidence is .scratch/gate/<sha>.focused.json with tier=focused, purpose=review and scope.integrationEligible=false. Its logs have the same .focused prefix and do not replace a same-SHA canonical full verdict. A clean focused pass permits independent code review; it does not establish broad regression acceptance. Reviewers check changed criteria and selected shared risks, while omitted regressions remain pending. The coordinator still runs a fresh --full gate on the reviewed integration tip before main. Only a clean passing full verdict is integration-eligible.

### Focused scope and existing consumers

Before dispatch, the coordinator records this table in `docs/tasks/<ID>.md`; the worker updates it for the final diff before committing and running focused verification:

| Changed surface or shared behavior | Affected existing consumers/operations | Exact spec/case or unit evidence | Exclusion reason, if any |
| --- | --- | --- | --- |
| Concrete panel, label/role, control, binding, recovery or helper | Direct callers and existing operations found by search | Selected command/case and later its gate JSON | Why a discovered consumer is unaffected, or what concrete blocker prevents verification |

Search production callers and existing tests using the changed symbols, imports, panel names, labels/roles and affected lifecycle. UI additions must consider existing controls on the same page/panel, including partial-match selectors. Shared control, status, keyboard, recovery or teardown changes must consider their existing direct consumers. Merely selecting a new feature spec plus an unrelated existing caller is insufficient. For example, the S19 workspace panel introduced a label also matched by the existing asset-input regression in `settle.spec.ts`; the affected old operation belonged in focused selection before the expensive full run.

Select tests for every identified affected direct risk, or explain with evidence why a discovered path is unaffected. When that needs more than about 10 specs, the change is too large for one review round: review a smaller checkpoint instead of widening the focused run toward a full one. In batch 1027b1 a focused run of 43 specs (611 browser cases, 1,484 s, `88d8d12cfaf9`) took about as long as the browser stage of the full integration run (1,213 cases, 1,407 s, `0ed666e10294`). A missing direct risk is still blocking; the limit decides the size of the round, not which risks may be skipped. A narrow `--grep` is acceptable when it still covers those risks and every named spec executes passing cases. Unit-only or documentation changes record applicable inventory/contract checks or a reason that no browser behavior changes. A list of test files without a connection to the changed behavior is not an impact table.

The reviewer checks the table against the actual diff, direct callers and focused evidence before accepting the revision. A missing test for an identified changed behavior or affected direct consumer is a coverage finding, not an unspecified future broad regression. Unrelated or undiscovered broad regressions remain pending for integration full; this rule does not require all E2E before review, change focused expansion, or replace fresh full authorization. If integration finds a missed direct consumer, update the impact table and search analogous consumers before rerunning focused verification.

### Browser-only unit input boundary

Committed browser helpers belong under tests/e2e/support. Browser support/specs may be omitted from unit hashes and changed-unit coverage only under the input contract enforced by tools/gate-browser-inputs.mjs. Shared tests/fixtures are still hashed: many actual unit tests import them. Production/unit/shared-fixture/config dependencies on omitted browser code disable reuse/evidence. The conservative guard checks literal module/filesystem paths and tracked dependencies after metadata/secret/link validation. Dynamic/custom source discovery outside that supported contract requires fresh execution and an updated input model; the guard is not a JavaScript sandbox or proof about arbitrary computed filesystem access. Untracked/ignored/linked or otherwise unsupported support inputs fail closed. Schema changes invalidate older cache sources.

## Default quick and full execution order

Non-document gates run in this order, sequentially:

1. supported Node runtime preflight;
2. offline `tools/gate*.test.mjs` infrastructure tests;
3. type/lint/format check;
4. fresh production build;
5. short browser preflight;
6. affected unit tests (or eligible reuse), or fresh full units for `--full`;
7. the existing related-spec selection, or all E2E for `--full`.

The preflight tags the existing workspace create/design/apply/edit/save/reload scenario and header-detail native list/tab/child/edit/navigation scenario. Assertions are unchanged. Its JSON report must contain exactly two passing cases with no skipped tests, retries, unexpected results or report errors. Missing selections are failures, even if the command exits zero. Browser commands use `--max-failures=1 --retries=0 --forbid-only`; full E2E still includes the two scenarios again. The selection policy and machine-wide gate slot limit remain unchanged.

### Parallel browser files and exclusive backup verification

Ordinary quick/full gate E2E first lists the actual selected cases through Playwright. Selected ordinary files run with four workers, preserving the configured order within each file (`fullyParallel: false`). Only after this phase finishes successfully does `tests/e2e/project-backup.spec.ts` run with one worker. The backup cases compare the whole project catalog before/after cancellation or invalid restore, so they must not overlap other tests creating projects. Their existing assertions are preserved.

Both phases use this checkout's data directory. Each command starts and stops its own test server on an allocated port; the phases never overlap. A backup-only selection runs only that phase; an ordinary-only selection omits backup. Bare Playwright invocations retain the configuration's one-worker default. The full unit stage still runs freshly once.

The E2E step holds one existing machine-wide gate slot across inventory and both phases. It uses at most four browser workers internally; other gates continue to respect the slot limit. The slot limit counts gates, not browser workers. Focused verification keeps its explicit spec/grep scope in one strictly validated browser command, before units. The four-worker setting follows the user's 2026-10-21 override; the earlier full timing evidence used two workers and does not establish four-worker full performance or stability.

Every actual phase report must match the selected inventory by case identity exactly once, with one passing attempt, zero skipped/retried/flaky/unexpected results and no report/setup errors. Inventory errors fail the step. A failed ordinary phase skips backup and fails the gate. Individual phase logs and JSON reports, the expected plan and the combined `e2e` step remain in the gate artifacts. The combined pass requires every selected case; it is not partial regression coverage. The list invocation's synthetic skipped statuses are selection metadata, never execution evidence. Browser output uses the list reporter for progress and a separate JSON report file for verification.

Every failed stage, including command start errors, prevents every later stage. Verdicts explicitly list skipped stages. The former unit worker-start retry is removed: a failed unit command is a failed stage, not reusable evidence. Fix the cause and run the gate again.

### Browser synchronization

`page.reload()` resolves at the document load event, before project bootstrap and run recovery, and navigation races pending debounced queries. Under four-worker full-gate load these races surfaced as intermittent failures that isolated reruns did not reproduce. The Web app therefore publishes outstanding asynchronous work on `<html data-xtea-pending>`: the boot render until the root's first effects, every request until its body arrives, query debounces and deferred focus restoration, including focus moved on the next animation frame (`apps/web/src/activity.ts`). User-visible behavior and timing are unchanged; the attribute is only observable state.

`tests/e2e/support/settle.ts` provides `settled(page)`, which waits until that count is present and zero on three consecutive 20 ms polls (so a consumer that starts the next request is not mistaken for idle), and `reloadSettled(page)`, which settles before navigating and after the load event. A test that holds a bootstrap/recovery request itself to observe the pre-recovery state uses `reloadHeld(page)` (settle, then return at the load event) and waits for the recovered state after releasing its hold. `chooseFiles(locator, files)` waits for the file input to be enabled before setting files: `locator.setInputFiles` fires `change` even on an input inside a `<fieldset disabled>` whose panel is still loading. `locator.press`, `pressSequentially` and `focus` do not wait for an enabled target either: `focus()` on a disabled or still-loading control is silently ignored, so the key reaches whatever had focus (in the 10/22 gates, a modal's navigation button). `pressKey(locator, key)`, `typeKeys(locator, text)` and `focusOn(locator)` settle and require an enabled target first; `pressFocused(page, key)` settles before `page.keyboard.press`, which goes to the current focus. `page.waitForTimeout` before a negative check ("focus was not stolen", "no read was scheduled") passes vacuously when the deferred work runs late under load; use `settled(page)`, which waits for that work instead. Specs reload, choose files, send keys and wait only through these helpers; any other raw `reload`, `setInputFiles`, `press`, `pressSequentially`, `focus()`, other `page.keyboard` input or `waitForTimeout` needs a `raw-reload:`, `raw-files:`, `raw-keys:` or `raw-sleep: <reason>` comment on the same or preceding line, and `npm run check` (`tools/check-e2e-sync.mjs`) rejects unmarked ones. Raw keys are for tests that deliberately press while they hold a request (the helpers would wait for it). Use `settled(page)` before non-retrying checks that follow an asynchronous action. Waits are bounded by the test timeout and never retried. A paused page clock must be advanced past a pending debounce before settling. `tests/e2e/settle.spec.ts` injects delayed bootstrap/recovery responses and a pending debounce to show what the helper covers.

### Test HTTP connections

Browser and API test traffic keeps HTTP connections alive, and the server keeps idle connections for 10 minutes (`apps/server/src/start.ts`), longer than any test's contexts and browsers' 5-minute idle sockets, so clients close connections first. Both earlier transport failures came from the server closing first. With Node's 5-second default, Playwright's APIRequestContext pool, which ignores the `Keep-Alive` hint, could reuse a socket the server was closing (`read ECONNRESET`). With `Connection: close` on every request, each connection left TIME_WAIT (120 s on Windows) on the server side. Windows binds a client socket to a port from one machine-wide sequence before it knows the destination and skips ports in client-side TIME_WAIT, but not ports named only by a server-side TIME_WAIT. When the reused tuple's last request uploaded about 16 KB or more, the new SYN is refused and the connection fails `connect ETIMEDOUT` after the 300 ms minimum RTO. Do not add `Connection: close` or shorten the server timeout to work around transport errors; find which side closes first.

## Quick-only reuse

A quick unit request can reuse an **executed**, complete, passing unit stage with identical effective inputs and coverage. Changed-unit coverage includes the base tree and affected non-excluded paths; another changed request must match exactly. A passing full-unit stage can cover a quick request with the same inputs. Full gates always execute units and all E2E freshly. Check, tooling, build and browser preflight are always fresh on non-document gates. Document-tier gates retain their check-only scope (plus runtime validation).

The fingerprint hashes:

- all tracked checkout contents/modes, except browser specs and committed browser support under the boundary contract above, and Markdown under `docs/tasks/` or `docs/review/`;
- all other docs, notably `docs/inventory/details.json`, `number-provenance-reference.json` and historical verifier inputs;
- unit/production sources, tooling, configs, lockfiles and binary/text fixtures;
- installed dependency contents, including native/WASM bytes, transitive files and installed lock identity; worktree third-party junctions are traversed, while `@xtea` workspace links must point into this checkout and other links must stay inside the current/main installed dependency roots;
- effective Node/SQLite/platform/architecture, executable path and binary contents, locale/timezone and the named execution environment.

Installed tool caches `.vite`, `.vite-temp`, `.cache` and `.bin` at the node_modules top level are excluded. Units invoke the hashed `vite-plus/bin/vp` entry through the parent Node executable, not a `.bin` shim. Generated build, E2E and scratch outputs are not source inputs. Only the documented browser/task/review exclusions permit those commits to share a key; other Markdown is deliberately included. New unit reads outside this input contract must update the fingerprint before reuse is supported.

Tracked dirtiness, untracked unknown/relevant files (including an untracked `mise.toml`), ignored files in source/tool/test/docs/example/instruction trees or unknown root inputs (including ignored `.env`/configuration files), unsupported source links/submodules, missing dependencies or unsupported inputs disable reuse and evidence creation. They do not get silently hashed as if committed. Dirty tracked gates also fail the overall verdict. Unknown untracked files are preserved. Externally supplied `XTEA_NATIVE_SAMPLE` runs execute freshly and cannot create reusable evidence; the cache does not read, hash or record that external path/content. Secret-shaped tracked/dependency paths are unsupported rather than opened.

Verification child environments are constructed from named OS execution paths (`PATH`, `SystemRoot`, `ComSpec`, `PATHEXT`, temp/home/app-data and Windows program paths, `WINDIR` and `NUMBER_OF_PROCESSORS`) and supported settings (`TZ`, `LANG`, `LC_ALL`, `XTEA_TEST_WORKERS`, `XTEA_SCRIPT_BUDGET_MS`), with fixed `CI=1`, `FORCE_COLOR=0`. Units additionally receive an explicitly supplied `XTEA_NATIVE_SAMPLE` only for fresh execution. Arbitrary environment variables, `NODE_OPTIONS`, npm configuration environment and credentials are **not inherited by verification children**. Secrets are never enumerated or fingerprinted. Node's directory is prepended to, not substituted for, the caller's PATH; JS tooling is launched directly with `process.execPath`. Browser-specific channel/allocated-port settings are supplied only to browser commands. The auxiliary LLM selector retains its existing caller service context; that context is neither inspected nor part of unit fingerprints.

The npm CLI is resolved from the invoking npm or the Windows/Unix installation layout, then executed with the parent Node binary. Installation layouts follow [npm's folder documentation](https://docs.npmjs.com/cli/v11/configuring-npm/folders/). Synthetic layout tests cover both platforms; a real Mac run remains unverified.

## Durable provenance

Executed evidence and its unit log live outside task/integration checkouts in the project worktree-root `worktrees/xtea-web/.orchestration/gate-unit/` (derived from the main checkout location). Task checkout/scratch cleanup cannot remove them. There is no mutable gate-JSON cache index. Each source has a unique ID plus a SHA-256 content digest in its filename; its unit log is separately hashed. Writes are exclusive. A same-SHA repeat never replaces the source or promotes a reused step into a new source.

A reused step is marked `reused: true` and records the original executed SHA, coverage, command, input fingerprint, immutable evidence path/hash, original result/counts and finish time. Evidence and source-log references are absolute local paths, so copying the verdict to main and deleting the task checkout preserves their meaning. Missing/corrupt/mismatched/failed/incomplete/stale-schema evidence is a miss. Inputs are checked again after fresh units before evidence is saved. Cache evidence is local optimization evidence, not independent review or a substitute for the required fresh full integration gate.
