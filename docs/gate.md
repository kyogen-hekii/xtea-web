# Gate execution and unit reuse

`npm run gate -- [--base main] [--spec tests/e2e/example.spec.ts] [--full]` writes the canonical verdict to `.scratch/gate/<12-char-sha>.json`. Keep citing that JSON. Each invocation also keeps uniquely named aggregate/stage logs, including failed runs; `<sha>.log` remains a convenience copy of the latest aggregate log.

## Early failure detection

Non-document gates run in this order, sequentially:

1. supported Node runtime preflight;
2. offline `tools/gate*.test.mjs` infrastructure tests;
3. type/lint/format check;
4. fresh production build;
5. short browser preflight;
6. affected unit tests (or eligible reuse), or fresh full units for `--full`;
7. the existing related-spec selection, or all E2E for `--full`.

The preflight tags the existing workspace create/design/apply/edit/save/reload scenario and header-detail native list/tab/child/edit/navigation scenario. Assertions are unchanged. Its JSON report must contain exactly two passing cases with no skipped tests, retries, unexpected results or report errors. Missing selections are failures, even if the command exits zero. Browser commands use `--max-failures=1 --retries=0 --forbid-only`; full E2E still includes the two scenarios again. No test selection policy, workers or slot concurrency was changed.

Every failed stage, including command start errors, prevents every later stage. Verdicts explicitly list skipped stages. The former unit worker-start retry is removed: a failed unit command is a failed stage, not reusable evidence. Fix the cause and run the gate again.

## Quick-only reuse

A quick unit request can reuse an **executed**, complete, passing unit stage with identical effective inputs and coverage. Changed-unit coverage includes the base tree and affected non-excluded paths; another changed request must match exactly. A passing full-unit stage can cover a quick request with the same inputs. Full gates always execute units and all E2E freshly. Check, tooling, build and browser preflight are always fresh on non-document gates. Document-tier gates retain their check-only scope (plus runtime validation).

The fingerprint hashes:

- all tracked checkout contents/modes, except `tests/e2e/*.spec.ts` and Markdown under `docs/tasks/` or `docs/review/`;
- all other docs, notably `docs/inventory/details.json`, `number-provenance-reference.json` and historical verifier inputs;
- unit/production sources, tooling, configs, lockfiles and binary/text fixtures;
- installed dependency contents, including native/WASM bytes, transitive files and installed lock identity; worktree third-party junctions are traversed, while `@xtea` workspace links must point into this checkout and other links must stay inside the current/main installed dependency roots;
- effective Node/SQLite/platform/architecture, executable path and binary contents, locale/timezone and the named execution environment.

Installed tool caches `.vite`, `.vite-temp`, `.cache` and `.bin` at the node_modules top level are excluded. Units invoke the hashed `vite-plus/bin/vp` entry through the parent Node executable, not a `.bin` shim. Generated build, E2E and scratch outputs are not source inputs. Only the two narrowly listed source exclusions permit browser/task/review-only commits to share a key; other Markdown is deliberately included. New unit reads outside this input contract must update the fingerprint before reuse is supported.

Tracked dirtiness, untracked unknown/relevant files (including an untracked `mise.toml`), ignored files in source/tool/test/docs/example/instruction trees or unknown root inputs (including ignored `.env`/configuration files), unsupported source links/submodules, missing dependencies or unsupported inputs disable reuse and evidence creation. They do not get silently hashed as if committed. Dirty tracked gates also fail the overall verdict. Unknown untracked files are preserved. Externally supplied `XTEA_NATIVE_SAMPLE` runs execute freshly and cannot create reusable evidence; the cache does not read, hash or record that external path/content. Secret-shaped tracked/dependency paths are unsupported rather than opened.

Verification child environments are constructed from named OS execution paths (`PATH`, `SystemRoot`, `ComSpec`, `PATHEXT`, temp/home/app-data and Windows program paths, `WINDIR` and `NUMBER_OF_PROCESSORS`) and supported settings (`TZ`, `LANG`, `LC_ALL`, `XTEA_TEST_WORKERS`, `XTEA_SCRIPT_BUDGET_MS`), with fixed `CI=1`, `FORCE_COLOR=0`. Units additionally receive an explicitly supplied `XTEA_NATIVE_SAMPLE` only for fresh execution. Arbitrary environment variables, `NODE_OPTIONS`, npm configuration environment and credentials are **not inherited by verification children**. Secrets are never enumerated or fingerprinted. Node's directory is prepended to, not substituted for, the caller's PATH; JS tooling is launched directly with `process.execPath`. Browser-specific channel/allocated-port settings are supplied only to browser commands. The auxiliary LLM selector retains its existing caller service context; that context is neither inspected nor part of unit fingerprints.

The npm CLI is resolved from the invoking npm or the Windows/Unix installation layout, then executed with the parent Node binary. Installation layouts follow [npm's folder documentation](https://docs.npmjs.com/cli/v11/configuring-npm/folders/). Synthetic layout tests cover both platforms; a real Mac run remains unverified.

## Durable provenance

Executed evidence and its unit log live outside task/integration checkouts in the project worktree-root `worktrees/xtea-web/.orchestration/gate-unit/` (derived from the main checkout location). Task checkout/scratch cleanup cannot remove them. There is no mutable gate-JSON cache index. Each source has a unique ID plus a SHA-256 content digest in its filename; its unit log is separately hashed. Writes are exclusive. A same-SHA repeat never replaces the source or promotes a reused step into a new source.

A reused step is marked `reused: true` and records the original executed SHA, coverage, command, input fingerprint, immutable evidence path/hash, original result/counts and finish time. Evidence and source-log references are absolute local paths, so copying the verdict to main and deleting the task checkout preserves their meaning. Missing/corrupt/mismatched/failed/incomplete/stale-schema evidence is a miss. Inputs are checked again after fresh units before evidence is saved. Cache evidence is local optimization evidence, not independent review or a substitute for the required fresh full integration gate.
