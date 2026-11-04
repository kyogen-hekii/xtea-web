# Aggregate action / post-cancel readiness race (1104a)

Base: `04acfc9c`. Escalation scope: AggregateEditor row actions and post-child cancellation; no capability promotion.

## Diagnosis

The failing integration trace is under `../.orchestration/1104a-aggadd-failure/trace.zip` (outside Git). In `3-trace.trace`, `call@70950` reports enabled at 1641923.328, but its **action** snapshot at 1641929.080 already has `<fieldset class="aggregate-fieldset" disabled>` and its click at 1641930.995 sends no request. Thus the click was suppressed by the browser, not necessarily an `add()` early return or an overwritten draft.

`AggregateRowAdditions` releases `adding` after finish. `useFieldChoices(..., !adding)` initially exposes its previous value on re-enable, then clears it in a passive effect and starts field-options. The fieldset briefly unlocks, then disables again underneath an already-admitted pointer action. Candidate/external controls outside that fieldset do not include choice readiness at all. The component regression holds finish and then the post-cancel field-options response; it checks all panel actions and attempts add during both holds.

## Impact search / focused selection

| Changed surface or shared behavior | Existing consumers / operations | Exact evidence selected | Exclusions |
| --- | --- | --- | --- |
| Choice readiness before effects, post-cancel unlock | AggregateEditor via RuntimeApplicationRunner / ApplicationRunner restored aggregate owner; candidate and external launches outside fieldset | `AggregateEditor-race.test.tsx`; `FieldChoices.test.tsx`; `runtime-restored-prompts.spec.ts`; `s12-runtime-admission.spec.ts`; `detail-row-add.spec.ts` | Other `useFieldChoices` consumers retain existing value/error behavior; the additional readiness signal is opt-in. |
| Add/delete/preview/search/check/save/reload disable and guards | HeaderDetailRunner compatibility editor; ordinary and child retained editors through ScriptLauncher; staged rows and definition controls | `header-detail.spec.ts`; `aggregate-review.spec.ts`; `detail-row-add.spec.ts`; `prompt-exchange.spec.ts`; new component regression | HeaderDetailRunner has no dedicated unit file; browser header-detail covers the operations. |
| Retained preview prepare versus execution | ScriptLauncher retained prepare/discard/execute, stale intent and changed header/row input | `detail-row-add.spec.ts`; `aggregate-review.spec.ts`; `ScriptLauncher-runtime-scope.test.tsx`; `DefinitionPreview.test.tsx` | Keep editable/deletable draft during non-executing retained prepare; only actions which conflict with that intent stay blocked. |
| Child finish, cancellation, lost-response recovery and lifetime | AggregateRowAdditions; RuntimeApplicationRunner detached/restored paths; ApplicationRunner ordinary path | `AggregateRowAdditions-runtime.test.tsx`; `RuntimeAggregateDetached-real.test.tsx`; `RuntimeAggregateRestore-real.test.tsx`; `RuntimeApplicationRunner*.test.tsx`; `RuntimePrompt-real.test.tsx`; `RuntimeBoundFetch-real.test.tsx`; `AppStartGuard-real.test.tsx`; `OrdinaryStartGuard-real.test.tsx`; `call-lifetime.spec.ts` | No changes to authority, retirement, HTTP payloads or server frame ownership. |
| Binary read guards and row input readiness | AggregateEditor supplied/local BinaryReadTracker; ScriptLauncher retained aggregate | `native-binary-aggregate.spec.ts`; `RecordBinaryInput.test.tsx` (includes tracker coverage) | No file transport or binary encoding changes. |
| RV-AGGADD-1104A-01: choice failure/retry and actions outside the fieldset | Restored AggregateEditor choice-only retry; existing snapshot reload/discard cancellation; same save/CHECK action controls in retained/compatibility editors | `AggregateEditor-race.test.tsx` failed field-options case; `FieldChoices.test.tsx` stale success/failure cases; same eight browser specs below, plus `native-binary-read-review.spec.ts` (pending binary disables reload) and `instance-state.spec.ts` (retained shared-state reload/cancel) | Edits, add/delete, prompts, CHECK/save remain fail-closed without choices. Read-only metadata retry is available; explicit snapshot reload retains its existing confirmation, including cancel-without-data-loss. Other hook callers do not use the added retry method. `o01-generic-execution` and `nested-transactions` also call reload, but use the unchanged snapshot/retained reload callbacks and discard semantics already exercised by header-detail, call-lifetime and instance-state; no additional transaction or application-dispatch behavior changes. |

## Fix

- `useFieldChoices` adds an opt-in generation-bound `pending` signal, true on the first re-enable/refresh render, not only after effects clear `value`. Existing value/error behavior stays unchanged for other consumers. Superseded responses cannot unlock a newer request.
- AggregateEditor uses shared draft/action readiness for the fieldset, add/delete, candidate/external launches, preview, prompts, reload, save and CHECK, plus immediate binary/execution guards. No enabled pulse occurs between finish and field-options.
- Additions report pending to their owner before paint and serialize requests. Launch handlers share their disabled predicate. Stable opener focus restoration waits until the owner releases its readiness lock.
- Retained preview **prepare** remains editable/removable; executed preview remains locked. Existing stale-offer/discard, cancellation and lost-response recovery behavior is retained.
- `runtime-restored-prompts.spec.ts` is unchanged. No sleeps or browser synchronization relaxations were added.

## Verification (implementation self-check, not independent review or gate evidence)

Red regression commit: `4716f71d`; product/test fix: `66b893a8`.

- Before product changes, `npm test -- apps/web/src/AggregateEditor-race.test.tsx --maxWorkers=2`: **2 failed / 2**. Held finish admitted a direct add event despite the fieldset lock; held field-options exposed enabled candidate/external controls. The hook tests additionally inspect the first render with old choices, before effects, and a superseded response.
- Final revision `66b893a8`: `npm run check` passes (two existing storage lint warnings); fresh `npm run build` passes. Build log: `.scratch/aggadd-66b893a8-build.log`.
- Final selected units: **118/118, 14 files**, two workers. Log: `.scratch/aggadd-66b893a8-units.log`.
- Final selected browser cases: **155/155, 8 specs**, two workers, no retry/skip/failure. Manual Playwright report: `.scratch/aggadd-66b893a8-browser.json`; log: `.scratch/aggadd-66b893a8-browser.log`. Both imported and Web-created restored prompts pass alongside retained stale-preview, recovery, deletion, save/CHECK and binary regressions.

Exact unit command:

```sh
npm test -- apps/web/src/AggregateEditor-race.test.tsx apps/web/src/FieldChoices.test.tsx apps/web/src/AggregateRowAdditions-runtime.test.tsx apps/web/src/RuntimeAggregateDetached-real.test.tsx apps/web/src/RuntimeAggregateRestore-real.test.tsx apps/web/src/RuntimeApplicationRunner.test.tsx apps/web/src/RuntimeApplicationRunner-real.test.tsx apps/web/src/ScriptLauncher-runtime-scope.test.tsx apps/web/src/DefinitionPreview.test.tsx apps/web/src/AppStartGuard-real.test.tsx apps/web/src/OrdinaryStartGuard-real.test.tsx apps/web/src/RecordBinaryInput.test.tsx apps/web/src/RuntimePrompt-real.test.tsx apps/web/src/RuntimeBoundFetch-real.test.tsx --maxWorkers=2
```

Exact browser command (fresh disposable data root and an allocated `XTEA_E2E_PORT`; final run adds `--reporter=list,json` with `PLAYWRIGHT_JSON_OUTPUT_FILE` above):

```sh
npx playwright test tests/e2e/runtime-restored-prompts.spec.ts tests/e2e/s12-runtime-admission.spec.ts tests/e2e/detail-row-add.spec.ts tests/e2e/aggregate-review.spec.ts tests/e2e/header-detail.spec.ts tests/e2e/prompt-exchange.spec.ts tests/e2e/call-lifetime.spec.ts tests/e2e/native-binary-aggregate.spec.ts --workers=2 --max-failures=1 --retries=0 --forbid-only
```

Focused command returned to coordinator; **not executed**, as requested:

```sh
npm run gate -- --base 04acfc9c --focused --spec tests/e2e/runtime-restored-prompts.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --spec tests/e2e/detail-row-add.spec.ts --spec tests/e2e/aggregate-review.spec.ts --spec tests/e2e/header-detail.spec.ts --spec tests/e2e/prompt-exchange.spec.ts --spec tests/e2e/call-lifetime.spec.ts --spec tests/e2e/native-binary-aggregate.spec.ts --reason "Aggregate post-cancel readiness, action guards, retained stale-preview lifecycle, cancellation/recovery and binary inputs"
```

No concrete implementation blocker. Canonical focused/full gates and separate review remain pending; this is Windows-local evidence, not Mac verification. Existing row draft replacement can remount a row prompt opener; the focus regression asserts the stable header opener, not new identity-based row focus recovery (outside this fix).

## Round 1: RV-AGGADD-1104A-01

Independent review of `7e78ccf4` found that settled choice failure left every action locked. Resolution keeps edits/operations fail-closed without choices, but separates recovery readiness from choice availability. The error offers a choices-only retry that does not read/replace the snapshot or clear dirty input. The existing action strip is outside the draft fieldset: reload can run after metadata failure, while save/CHECK still use their explicit action lock. Cancelling reload's discard confirmation sends no snapshot request and preserves input. In-flight replacement/preview/addition, binary reads and pending choices still block recovery controls.

Regression added before the fix: **1 failed / 8**, precisely on disabled 最新版を読み込む after the post-cancel choice failure (`.scratch/aggadd-r1-red.log`). The new case types unsaved header/row values, cancels a child, fails field-options, cancels intentional reload, retries choices, and checks preserved input and enabled actions. Stale-generation tests cover failures both before and after the newer generation succeeds; obsolete errors cannot lock or overwrite it.

Round-1 fix: `9369e172`. Final implementation self-checks on that revision:

- `npm run check`: passes (same two existing storage lint warnings).
- `npm run build`: passes; `.scratch/aggadd-9369e172-build.log`.
- Same exact 14-file unit command above, `--maxWorkers=2`: **121/121**; `.scratch/aggadd-9369e172-units.log`.
- Same exact browser command above **plus** `tests/e2e/native-binary-read-review.spec.ts tests/e2e/instance-state.spec.ts`, `--workers=2 --max-failures=1 --retries=0 --forbid-only --reporter=list,json`: **163/163 across 10 specs**, no skips/retries/unexpected results/report errors. Report `.scratch/aggadd-9369e172-browser.json`; log `.scratch/aggadd-9369e172-browser.log`.

Updated focused command returned, not executed (gate remains coordinator-owned):

```sh
npm run gate -- --base 04acfc9c --focused --spec tests/e2e/runtime-restored-prompts.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --spec tests/e2e/detail-row-add.spec.ts --spec tests/e2e/aggregate-review.spec.ts --spec tests/e2e/header-detail.spec.ts --spec tests/e2e/prompt-exchange.spec.ts --spec tests/e2e/call-lifetime.spec.ts --spec tests/e2e/native-binary-aggregate.spec.ts --spec tests/e2e/native-binary-read-review.spec.ts --spec tests/e2e/instance-state.spec.ts --reason "RV-AGGADD-1104A-01 choice-fetch failure recovery, preserved draft, stale failures, aggregate post-cancel and retained/binary action guards"
```

No concrete blocker; independent re-review and canonical integration/full evidence remain coordinator-owned.
