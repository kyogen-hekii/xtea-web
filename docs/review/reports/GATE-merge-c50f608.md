# Gate optimization integration

## Scope and fixed revisions

- Base local main: `8c5ba6804c52d9b23cb45b03a1ef6da83a04447e`.
- Sources: `task/gate-focused-review@a90c67620eecd8a6e4d7cd536de91801a5bc6e2c` and `task/gate-e2e-parallel@8807fdb6a58077fd4c9dccdc9a920544172ad2e0`.
- Clean combined implementation: `e1b8cf676046`; final reviewed code: `c50f608b708f6da41297cd83dde6549a9e58d373`.
- The benchmark-only `test/gate-focused-support-reuse-1020` branch was not integrated.
- This is tooling integration with two generic UI fixes discovered during verification. Capability ledgers, original-comparison status and batch run plans are not promoted by this change.

## Result and evidence

The [fresh full gate](../../../.scratch/gate/c50f608b708f.json) passed at the clean code revision above (`tier=full`, `scope.integrationEligible=true`, finished `2026-10-21T19:45:17.521Z`).

| Evidence | Result |
| --- | --- |
| Runtime / tooling / check / fresh build | PASS |
| Fixed browser preflight | 2 passed |
| Fresh full units | 4,897 passed, 1 existing skip; 651 seconds; no reuse |
| Ordinary browser phase | 951 passed at 4 configured and actual workers; 1,211 seconds |
| Backup browser phase | 5 passed at 1 configured and actual worker; 67 seconds |
| Combined browser evidence | 956 passed; 1,281 seconds including phase overhead; no reuse, retries or skips |

The coordinator independently re-applied the strict phase validator to the final execution reports and checked the 956-ID disjoint union, actual worker indices `[0,1,2,3]` then `[0]`, and phase chronology: ordinary ended at `19:44:10.860Z`, backup began at `19:44:11.331Z`. The full gate is the integration evidence; later record-only commits use the docs tier.

The final [focused verdict](../../../.scratch/gate/c50f608b708f.focused.json) covers 35 browser cases across keyboard-controls, excel-output and project-backup, plus 19 freshly executed affected unit cases. Focused/diagnostic evidence alone is never integration approval.

The separate reviewer's [fixed-revision reports](GATE-merge-c50f608-review.md) cover the combined tooling, subsequent generic UI changes, browser connection policy and final test synchronization. Reviewers read code and submitted evidence; the coordinator executed verification. RV-01 (input dependency extension resolution, closed before integration), RV-02 (unsupported Testing Library options) and RV-03 (unsynchronized keyboard test preconditions) are closed.

## Integrated behavior

- Explicit focused review runs selected browser cases before affected units, refuses missing named specs and keeps `scope.integrationEligible=false`.
- Browser-only helpers live under `tests/e2e/support`. Shared fixtures remain unit inputs. Only eligible quick units can reuse immutable passing evidence; full units and E2E remain fresh.
- Full/ordinary quick browser execution uses actual Playwright inventory identities: ordinary specs at four workers, then `project-backup.spec.ts` alone at one worker. A single machine gate slot spans both phases. Execution reports must exactly match the inventory without skips, retries, duplicates or omissions.
- Main's existing runtime helper was moved byte-for-byte. All 132 existing browser spec files remain; 129 preserve their bodies after normalizing the helper import. Intentional body changes are header-prompt clock synchronization, stronger prompt-list response assertions and keyboard readiness assertions.
- `FunctionPrompt` blocks actions during the initial retained-query debounce/load interval, releasing them on success or failure. It also omits only an empty placeholder for a required candidate filter with zero candidates. Raw drafts and explicit-value validation remain intact. No server validation was weakened.
- Browser downloads stage under the short worktree-local `.scratch/e2e-downloads` path, independently of long per-run trace/artifact paths. Four workers retain GUID-based naming and context-specific cleanup; no shared recursive deletion is added. A long-artifact-path stress after this change passed 120 cases / 240 downloads at four workers. The original cancellation cause remains unconfirmed.
- Test HTTP contexts use `Connection: close` consistently; runtime tab headers/ownership remain unchanged. No transport or suite retries were added.

## Failure disposition

All unsuccessful runs remain evidence of failure, not passing gates. Unique logs and artifacts are retained outside Git under `../../worktrees/xtea-web/.orchestration/gate-optimizations-1022`.

| Observation | Disposition |
| --- | --- |
| Initial focused selection omitted a named script-editor case | Operator grep error; strict selection correctly failed before units. Corrected selection passed. |
| SQLite temporary file path reached the Windows journal path boundary in the long integration checkout | Reproduced with an isolated path probe; used the shorter `integration/g22` checkout. Long-path SQLite operation remains a limitation, not a product fix. |
| Editor child close click was lost while its initial retained list query began | Reproduced generic readiness bug; two new unit regressions failed before the fix and passed after it. Shared-path focused cases and eight four-worker repetitions passed. |
| Frozen header-prompt clock prevented the initial query timer | Test now advances the frozen clock through the real debounce; draft, rows and zero-parent-query assertions remain. |
| Empty required candidate UI sent an invalid explicit blank | Generic UI serialization fix with red/green unit evidence. Server rejection tests remain unchanged; E2E waits for a real waiting/selection response with zero results and retains forged-value rejection. |
| XLSX cancellations (XF110 output and XF310 keyboard output) `download.path: canceled` | Original cause remains unconfirmed. The long-artifact-path stress reproduced cancellation after 31 passes; a short-path control passed 120 cases / 240 downloads, and a second long-path diagnostic also passed 120. The bounded download-staging-path change subsequently passed the original long-artifact-path stress (120 cases / 240 downloads), without output-code changes or retries. These successes do not establish the original cause. |
| One API `read ECONNRESET` during polling | A deterministic local HTTP model demonstrated pooled-socket reuse failure and 100 successful requests on 100 closed connections. Shared test connection policy mitigates that condition; the original reset cause was not directly established. |
| Keyboard return-focus assertion failed after a tab reply | Diagnostic failure had no focus event on the still-disabled caller. Test now waits for tab readiness before checking disabled F3, and confirms the caller is enabled and actually focused before F2. Existing return-focus assertions remain; two-line fix passed 24 four-worker repetitions, final three-line version passed 21 focused cases. |
| An intermediate 357fc5c full run was started before the final RV-03 precondition was added | Intentionally stopped; its owned process tree was terminated. Not counted as completed evidence. Final fresh full targets 941065c. |

The complete 0136f23 browser diagnostic passed 951 ordinary cases at four workers and five backup cases at one worker (956 total), with strict inventory checking. It is marked diagnostic/`integrationEligible=false`; the final full verdict above is the integration evidence. Historical two-worker timing used a different revision and inventory, so it is not a controlled speed comparison.

Verification here is Windows with Edge. It does not establish original X-TEA equivalence or Mac behavior. No remote push, deployment, 4317 instance change, or edit to user `mise.toml` is part of this integration.
