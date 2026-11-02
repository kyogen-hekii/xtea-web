# S12 binding consumers — 1103 follow-up

Parent record: [S12.md](S12.md), rule-binding regression after accepted `2dac881b`.

## Scope and search

Explicit symbol search in every tracked unit file covered `RuleExecution`, `runtimeDeniedFieldBindings`, `protectedColumns`, `runtimeReadProjection`, `runtimeTableFields`, `referenceScopeFields`, `assertRuntimeReadFields`, `referenceTable`, `runBoundedOperatorRead`, `credentialSqlRules`, `credentialSqlDecision`, `bindCredentialSqlPolicy`, `legacyRuntimeAccount`, `TableEvaluators`, `executeTableOperator`, `scriptHostEnvironment`, `evaluatorDiagnostic` and `recordListCandidates`: 30 direct files, none omitted below.

Conservative reverse static/literal-import closure (including workspace package exports, fixtures and type imports) from all 16 production sources changed in `6c55a573` and `2dac881b` found 290 unit files. Independently, `npx vitest list --changed 2ba057a8 --filesOnly --json=.scratch/s12-binding-vitest-list.json --maxWorkers=2` resolved 276 through Vitest; every one is in the 290-file selection. The 14 conservative extras are retained. This is an affected-consumer selection, not a whole-repository unit run or gate.

### Changed source roots

- `packages/storage/src/application-batch-grouping.ts`
- `packages/storage/src/application-evaluator-diagnostic.ts`
- `packages/storage/src/application-evaluator-environment.ts`
- `packages/storage/src/application-query.ts`
- `packages/storage/src/application-record-controls.ts`
- `packages/storage/src/application-record-values.ts`
- `packages/storage/src/application-reference-table.ts`
- `packages/storage/src/application-row-addition.ts`
- `packages/storage/src/application-rule-execution.ts`
- `packages/storage/src/application-runtime.ts`
- `packages/storage/src/application-script-environment.ts`
- `packages/storage/src/application-system-variants.ts`
- `packages/storage/src/application-table-evaluator.ts`
- `packages/storage/src/application-table-operator.ts`
- `packages/storage/src/connection-sql-policy.ts`
- `packages/storage/src/legacy-runtime-account.ts`

## Command and result

One command at a time; maximum two Vitest workers. The worker launched the local Vitest entry with Node directly (no Windows shell argument-length truncation), passing exactly the 290 paths below:

```sh
node node_modules/vitest/vitest.mjs run <the 290 file paths below> --maxWorkers=2 --reporter=default --reporter=json --outputFile.json=.scratch/s12-binding-consumers.results.json
```

Initial complete sweep: **289 files passed / 1 file failed; 5172 passed, 1 failed, 3 skipped tests**, 1315.79 seconds with two workers. The sole failure was the pre-existing sub-DB Evaluator assertion that an unmodelled physical PRIVATE column must not enter its direct reference reply. The fix preserves all defined safe fields and SQL-level credential exclusion, but restores this public reply's defined-physical-field contract. It is not a credential-value redaction.

Post-fix recheck: **14 files / 440 passed, 0 failed, 0 skipped tests**, 182.17 seconds. This includes every Evaluator-named inventory file, all field-values variants, full filter-review, SQL policy and real Web/imported legacy compatibility. The two new main-DB reply-contract cases add two tests. All 290 files were executed; only these 14 were rerun after the narrowly scoped reply repair. **Do not call this a fresh passing 290-file run on the final source**; the coordinator full gate remains pending.

Exact recheck command:

```sh
node node_modules/vitest/vitest.mjs run apps/server/src/legacy-auth-compat.test.ts packages/storage/src/application-evaluator-bindings.test.ts packages/storage/src/application-evaluator-boundaries.test.ts packages/storage/src/application-evaluator-callers.test.ts packages/storage/src/application-evaluator-cleanup.test.ts packages/storage/src/application-evaluator-header-detail-report.test.ts packages/storage/src/application-evaluator-report.test.ts packages/storage/src/application-field-values-lifetime.test.ts packages/storage/src/application-field-values-review.test.ts packages/storage/src/application-field-values.test.ts packages/storage/src/application-filter-review.test.ts packages/storage/src/application-subdb-evaluator.test.ts packages/storage/src/application-table-evaluator.test.ts packages/storage/src/connection-sql-policy.test.ts --maxWorkers=2 --reporter=default --reporter=json --outputFile.json=.scratch/s12-binding-recheck.results.json
```

Latest per-file evidence below merges the two executed reports and labels its phase. Three existing POSIX-only cases are skipped on Windows: two runtime-host-lock permission cases and the unlinked-live-POSIX-host recovery case. JSDOM also logged existing HTMLAnchorElement stderr in RuntimeAggregateRestore-real despite its cases passing; no warning or skip was suppressed. Worker JSON/logs are scratch self-checks, not canonical gate JSON or independent review.

## Complete file inventory

| Unit file | Tests | Passed | Failed | Skipped | File status | Evidence phase |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| `apps/server/src/admission.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/aggregate-review.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/aggregate.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/app.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/application-apply-integration.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/application-apply.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/auth-evidence.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/auth.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/batch-grouped-update.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/concurrency-recovery.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/dev-login.test.ts` | 9 | 9 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/filter-history-auth.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/function-authorization-lifecycle.test.ts` | 17 | 17 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/function-authorization.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/header-detail-report.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/legacy-auth-compat.test.ts` | 24 | 24 | 0 | 0 | passed | post-fix recheck |
| `apps/server/src/legacy-auth.test.ts` | 15 | 15 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/legacy-data.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/legacy.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/owner-auth-fixture.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/owner-cache.test.ts` | 14 | 14 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/owner-cli.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-assets-relations.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-assets-review.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-assets.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-backup.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-content.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/project-users.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/record-controls.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/record-images.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/report-pdf.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-admission-http.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-admission-race.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-auth.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-direct-presentation.test.ts` | 17 | 17 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-execution-projection.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-execution-real.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-host-lock.test.ts` | 19 | 17 | 0 | 2 | passed | initial complete sweep |
| `apps/server/src/runtime-identity-binding.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-image-scope.test.ts` | 22 | 22 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-preparation.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-presentation-endpoints.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-presentation-service.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-presentation.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-revocation.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-route-policy.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/runtime-session-recovery.test.ts` | 49 | 48 | 0 | 1 | passed | initial complete sweep |
| `apps/server/src/script-syntax.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/shutdown-recovery.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/start.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/subdb-auth.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/transport.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/user-identity.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/server/src/workspace-files.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/AggregateRowAdditions-runtime.test.tsx` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/AppOwnerRecovery.test.tsx` | 14 | 14 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/AppRuntimeLifetime.test.tsx` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/AppStartGuard-real.test.tsx` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/ApplicationStudio-history.test.tsx` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/DefinitionPreview.test.tsx` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/FunctionPrompt.test.tsx` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/OrdinaryStartGuard-real.test.tsx` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RecordImageInput.test.tsx` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RecordInput.test.tsx` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeAggregateDetached-real.test.tsx` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeAggregateRestore-real.test.tsx` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeApplicationRunner-real.test.tsx` | 33 | 33 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeApplicationRunner.test.tsx` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeBoundFetch-real.test.tsx` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeExecutionProvider.test.tsx` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimePrompt-real.test.tsx` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/RuntimeRetirement-real.test.tsx` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/ScopedRecordImageInput.test.tsx` | 9 | 9 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/ScriptLauncher-runtime-scope.test.tsx` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/input-dialog-draft.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `apps/web/src/runtime-view.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-addition-integration.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-candidate-delete.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-execution.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-identity.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-numbering-delete.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-prompt-integration.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-review.test.ts` | 51 | 51 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-aggregate-route-close.test.ts` | 63 | 63 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-apply-review.test.ts` | 24 | 24 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-apply-review2.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-apply.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-argument-contracts.test.ts` | 39 | 39 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-argument-resume-review.test.ts` | 61 | 61 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-argument-review.test.ts` | 54 | 54 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-async-reconciliation-numbering.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-authorization-preparation.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-batch-grouping.test.ts` | 50 | 50 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-batch-navigation.test.ts` | 23 | 23 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-batch-update.test.ts` | 28 | 28 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-buttons.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-call-delete-lifetime.test.ts` | 75 | 75 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-call-lifetime.test.ts` | 71 | 71 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-call-owner-lifetime.test.ts` | 51 | 51 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-call-report-lifetime.test.ts` | 72 | 72 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-callers.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-delete.test.ts` | 27 | 27 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-grouped.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-header-detail-report.test.ts` | 123 | 123 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-report.test.ts` | 51 | 51 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list-retained.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-check-list.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-classifications.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-column-values.test.ts` | 15 | 15 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-controls-boundary.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-delete-argument-contracts.test.ts` | 58 | 58 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-delete-transactions.test.ts` | 30 | 30 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-dormant-metadata.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-dynamic-reference-validation.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-evaluator-bindings.test.ts` | 3 | 3 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-evaluator-boundaries.test.ts` | 7 | 7 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-evaluator-callers.test.ts` | 34 | 34 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-evaluator-cleanup.test.ts` | 4 | 4 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-evaluator-header-detail-report.test.ts` | 136 | 136 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-evaluator-report.test.ts` | 24 | 24 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-excel-output.test.ts` | 31 | 31 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-execution-authorization.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-execution-quota.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-execution.test.ts` | 14 | 14 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-field-options.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-field-state.test.ts` | 16 | 16 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-field-values-lifetime.test.ts` | 4 | 4 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-field-values-review.test.ts` | 53 | 53 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-field-values.test.ts` | 54 | 54 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-filter-floating.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-filter-groups.test.ts` | 34 | 34 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-filter-history.test.ts` | 20 | 20 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-filter-import.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-filter-prompt.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-filter-review.test.ts` | 32 | 32 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-fixed-where.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-frame-transactions.test.ts` | 17 | 17 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-grouped-lifetime.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-calls.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-delete-events.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-references.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report-events.test.ts` | 42 | 42 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report-field-values-review.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report-field-values.test.ts` | 26 | 26 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report-r24.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report-review.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-detail-report.test.ts` | 24 | 24 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-execution.test.ts` | 43 | 43 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-read-count.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-header-tabs.test.ts` | 22 | 22 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-initial-listing.test.ts` | 13 | 13 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog-callers.test.ts` | 25 | 25 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog-delete.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog-header-detail-report.test.ts` | 32 | 32 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog-report.test.ts` | 48 | 48 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog-review.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-dialog.test.ts` | 17 | 17 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-input-prompt.test.ts` | 14 | 14 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-instance-state.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-integration-review.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-keyboard-controls.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-list-actions-extra.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-list-actions.test.ts` | 94 | 94 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-list-continuation.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-long-transfer.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-map-iteration-epoch.test.ts` | 53 | 53 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-conditions.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-ddl.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-domains.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-field-order.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-fields.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-key.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-keys.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-maintenance.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-procedure-links.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-protocol.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-subsystems.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-table-io.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-modeler-tables.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-multi-row.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-native-binary-report.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-native-binary-review.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-native-binary.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-native-definitions.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-nested-transactions.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-numbering.test.ts` | 36 | 36 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-delete.test.ts` | 102 | 102 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-dialog.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-header-detail-report.test.ts` | 68 | 68 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-owners.test.ts` | 24 | 24 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-report.test.ts` | 38 | 38 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-option-rule.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-preparation-owners.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-preparation-versions.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-preparation.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-preview-discard-review.test.ts` | 24 | 24 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-preview-reconciliation.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-prompt-exchange.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-prompt-list-edge.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-prompt-list.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-prompt-review.test.ts` | 25 | 25 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-prompt.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-query.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-r12-crud.test.ts` | 25 | 25 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-continuation.test.ts` | 14 | 14 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-controls.test.ts` | 51 | 51 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-detail-numbering.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-execution.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-phase-veto.test.ts` | 54 | 54 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-prompt.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-rule-call.test.ts` | 15 | 15 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-record-successor.test.ts` | 43 | 43 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-reference-check-events.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-reference-editor.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-reference-migration.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-reference-report.test.ts` | 16 | 16 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-argument-contracts.test.ts` | 287 | 287 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-component-boundaries.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-events.test.ts` | 25 | 25 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-field-values.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-filter-conditions.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-graphics-review.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-graphics.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-null-keys.test.ts` | 9 | 9 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-pdf.test.ts` | 27 | 27 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-prompt.test.ts` | 119 | 119 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-review.test.ts` | 44 | 44 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-report-transactions.test.ts` | 157 | 157 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-retained-argument-contracts.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-retained-prompt.test.ts` | 22 | 22 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-return-map-identity.test.ts` | 40 | 40 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-return-routing.test.ts` | 21 | 21 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-row-addition.test.ts` | 28 | 28 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-rule-events-review.test.ts` | 68 | 68 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-rule-events.test.ts` | 15 | 15 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-rule-execution.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-runtime-integration.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-runtime-owner-collision.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-script-editor.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-selection-exit.test.ts` | 18 | 18 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-session-date-formats.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-session-offset.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-session-rates-review.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-session-rates.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-session.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-controls.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-evaluator.test.ts` | 10 | 10 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-subdb-header-batch.test.ts` | 13 | 13 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-list.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-migration.test.ts` | 34 | 34 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-reference.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-review.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-subdb-sql.test.ts` | 6 | 6 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-system-variants.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-table-evaluator.test.ts` | 39 | 39 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/application-table-operator-import.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-table-operator-write-review.test.ts` | 9 | 9 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-table-operator-write.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-table-operator.test.ts` | 19 | 19 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-timer-console.test.ts` | 24 | 24 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-timer-execution.test.ts` | 50 | 50 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-timer-lifetime.test.ts` | 40 | 40 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-timer-retention.test.ts` | 8 | 8 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-timer-subdb.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application-user-identity.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/application.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/concurrency-recovery.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/connection-failure-review.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/connection-lifecycle.test.ts` | 30 | 30 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/connection-sql-policy.test.ts` | 16 | 16 | 0 | 0 | passed | post-fix recheck |
| `packages/storage/src/data-boundaries.test.ts` | 10 | 10 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/data-budgets.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/data-review.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/editor-launch.test.ts` | 1 | 1 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/header-detail.test.ts` | 28 | 28 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/legacy-data.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/menu.test.ts` | 2 | 2 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/model-relations.test.ts` | 9 | 9 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/number-provenance-provider-probe.test.ts` | 5 | 5 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/numbering-key-upgrade.test.ts` | 16 | 16 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/project-assets-report.test.ts` | 17 | 17 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/project-assets.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/project-backup-review.test.ts` | 71 | 71 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/project-backup.test.ts` | 15 | 15 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/runtime-login-policy.test.ts` | 4 | 4 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/runtime.test.ts` | 7 | 7 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/sqlite-helper.test.ts` | 45 | 45 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/storage.test.ts` | 3 | 3 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/subdb.test.ts` | 12 | 12 | 0 | 0 | passed | initial complete sweep |
| `packages/storage/src/workspace-files.test.ts` | 11 | 11 | 0 | 0 | passed | initial complete sweep |

## Boundary

No gate was run. The cumulative ten-spec focused command stays in S12.md; new acceptance is covered by the real field-binding and credential-policy unit paths. Existing CP3 accepted review and earlier browser evidence remain distinct from this follow-up. Any unexecuted/failed/skipped file stays visible above and is not a passing consumer claim.
