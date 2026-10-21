# XF100 — full4 prompt/debounce race (1022b1)

Implementation self-check only; independent review and full integration acceptance remain coordinator work.

## Original trace diagnosis

Target: `adc28718a7da537ca84d1e7196ec7c2a78015e6e`. Read `.scratch/gate/adc28718a7da.json`, the parallel phase report/log with run ID `e4b4bc67-285f-4c07-a581-fe0b52e8dae7`, and `multi-row-XF100-filter-exc-fadbb--prompt-preserves-its-draft/trace.zip` under that phase's artifacts. Extracted trace inputs are in `.scratch/multi-row-full4-trace/`.

This is a shared browser runtime defect, **not** an initial-read/readiness counting race or two successful code-10 relists. Relevant monotonic trace times (milliseconds):

| Time | Request/action | Result |
| --- | --- | --- |
| 797569.205 | Initial parent `selectionQuery`, empty code filter | 200; parent row visible by 797666.132, before the counter is attached |
| 797789.813 | `selectionPrompt` with unsent code `draft` | 200 after 312.327 ms; claims parent step `86360ba1-15ae-4ab2-b189-6a05ea721434` |
| 798000.744 | Parent's debounced `selectionQuery`, code `draft` | 409, same consumed step; first counted parent request |
| 798351.445 | Child lookup query | 200; nonempty parameters exclude it from the parent counter |
| 798521.599 | Child `returnRows` | 200; returns code-10 exchange to the parent |
| 798738.219 | Parent `selectionQuery`, exchanged code `A` | 200; sole successful relist, second counted parent request |

The test resumed its clock before the prompt reply arrived. That exposed, rather than invented, the runtime bug: `FunctionPrompt`'s existing 180 ms draft debounce outlived prompt invocation while `ScriptLauncher` kept the busy parent mounted waiting for the response. The fieldset's busy guard does not cancel an already scheduled timer. The server correctly rejected the competing query; no server replay or validation behavior should be relaxed.

## Bounded correction and reproduction

`apps/web/src/FunctionPrompt.tsx` now retains its query timer and cancels it synchronously before invoking an owning-frame filter prompt. The server still receives the full unsent draft in `selectionPrompt`. No busy-state dependency/rearming, response retry, timeout change, alternate query counting, sample dispatch or server change was added. The returned parent mounts under its new retained step as before and schedules exactly one exchanged-filter read.

- `apps/web/src/FunctionPrompt.test.tsx`: fake-timer regression keeps the old parent mounted/busy beyond the debounce, checks no draft query, then mounts the returned parent and checks exactly one query with code `A`. Before the fix it fails because `loadPage` receives `draft`: `.scratch/multi-row-unit-red.log`.
- `tests/e2e/multi-row.spec.ts`: the existing code-10 case now holds the **real** `selectionPrompt` response after server acceptance, advances the paused browser clock by 220 ms, then releases in `finally`. This deterministically exposes the stale timer without sleeping or mocking successful runtime state. The original final `parentQueries === 1` assertion is unchanged, as are the aggregate draft/storage assertions.
- Browser red against the unchanged `adc28718a7da` production build plus fault injection: expected 1 / received 2 at the original count assertion. `.scratch/multi-row-red.log` and `.scratch/multi-row-red-artifacts/` preserve the failure; extracted trace again shows the `draft` query receiving 409.
- Browser green after the runtime fix and fresh build, with the same fault injection: `.scratch/multi-row-green.log` and `.scratch/multi-row-green-artifacts/`. The trace has no draft query/409 and exactly one parent relist with code `A`.

Diagnostic command (no retries): `npm run test:e2e -- tests/e2e/multi-row.spec.ts --grep "XF100 filter exchanges code 10 immediately" --max-failures=1 --retries=0 --trace on`. These diagnostics are red/green self-checks, not gate authorization.

## Callers and required review evidence

The only production caller of `FunctionPrompt` and its `onFilterPrompt` callback is the retained selection branch in `apps/web/src/ScriptLauncher.tsx`. The fix is shared across definition-driven XF100 callers and only cancels a pending timer when that callback is invoked; normal typing, initial/recovered reads, list buttons/links, and nested record/header/aggregate callers retain their existing paths.

Required clean-tree focused command:

```text
npm run gate -- --focused --base adc28718a7da537ca84d1e7196ec7c2a78015e6e --spec tests/e2e/multi-row.spec.ts --spec tests/e2e/prompt.spec.ts --spec tests/e2e/initial-read-count.spec.ts --spec tests/e2e/r08-list-actions.spec.ts --reason "XF100 retained filter prompt cancels its pending draft debounce; code10 exactly-one relist, cancel/error draft preservation, record/header/aggregate prompt callers, initial/recovered read counts and ordinary list search/buttons/links"
```

Authoritative verification is `.scratch/gate/<submitted-sha-prefix>.focused.json`, not these diagnostic logs. Broader regressions remain pending the coordinator's fresh full gate. S23/R29 independently reviewed fixes, capability ledgers, original sources, deployment and remote history are untouched. No external blocker was found.
