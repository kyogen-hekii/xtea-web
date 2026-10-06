# S05/S09/R06/R07 integration recovery

Scope: integration glue on top of `468801b44c3f38a78bc3016146b1acc488412aed` (batch base `d197f1f`). No ledger promotion, original-source change, main change or deployment. This is implementation self-check evidence, not independent review or distribution compatibility verification.

## Root XF100 draft retention

`selectionPrompt` now retains its validated live filter input separately from the last executed query (`selection.filterDraft`). Suspending/restoring a nested XF100 saves that input along with the existing parent frame. `FunctionPrompt` initializes the restored editor from the draft, but redraws the retained page without a new query. Cancel, code-10/no-exchange and mapping errors do not discard the draft. An explicit successful search replaces it. Neither the parent's page/offers/read generation nor its retained rule VM is recreated just to restore input.

Pinned `../../.orchestration/sources/XF100.java:4687–4734` retains the original filter objects while executing the prompt and catches exceptions without clearing them. The integration fix preserves that input-lifetime meaning; it does not alter the candidate's return-code exchange, numeric adapters, RETURN_TO routing, transactions or `promptTarget` KEYS/RETURN_ROWS union.

- `application-prompt.test.ts`: cancel/code10/mapping-error regressions assert the unsent draft, unchanged last executed query, **same page object**, and continued dynamic global/variant/field-reference state on a new explicit read. Disabling only draft capture makes all three fail at the draft assertion (`.scratch/root-draft-negative.log`); the probe was reverted before committing.
- `multi-row.spec.ts`: code10 restores the unsearched draft and old page with no parent query. Additional browser coverage checks cancel → reload → mapping error → explicit search, retaining the page and VM through both returns. Clock control exposes the actual debounce boundary instead of increasing timeouts.

## Existing E2E interaction conflicts

| Spec | Source/runtime contract and retained assertions |
| --- | --- |
| `field-options`, `system-variants` | Reload restores the suspended modal; assert its filter/row state rather than clicking a blocked background menu. Close before subsequent navigation. Choice codes, exact saved decimals, false/empty and system-variant persistence assertions remain. |
| `header-detail` | Root list selection opens the shared XF300; its row action opens an XF200 inquiry, followed by its explicit EDIT action. Opt into automatic listing via the definition's `InitialListing`; define BC/BR defaults for differently named child foreign keys. Pinned XF300:1983–2000 ADD forwards parmMap, not inferred aliases. Tabs, child update/create, filters/reset, narrow view and editor save/reload assertions remain; close header and retained root before designer navigation. |
| `workspace`, `modeler-field-order` | Pinned XF100:2084–2113 selects a row when DetailFunction is absent. Use the generated XF200 menu entry for create/update, including after reapply/reload. Original data, key and field-reorder assertions remain; no duplicate XF100 CRUD engine is restored. |
| `session` | Start the retained root invocation before asserting its filters. Close it before ending the session and start the new invocation after reopening. Initial date, reset, new session ID and startup count assertions remain. |
| `prompt` first two | Pinned XF200:3795–3820 supplies RETURN_TO=self and exchanges only code00; XF100:1459–1465 / 2138–2157 closes RETURN_ROWS/detail returns to that caller. Verify the parent resumes immediately, code20 child log/message and no field exchange; reopen for NULL/00. Multiple reply verifies shared commit and unchanged parent fields before NULL. |

## Full-suite integration follow-up

The first committed recovery gate is `.scratch/gate/3c236c5799a4.json` (FAIL). Its later E2E failures share a real admission failure, not missing controls/timeouts: completed invocations across unrelated projects exhaust the old global 100-entry replay quota. `ProjectStore.startExecution` now applies that unchanged history limit to its authenticated project/owner, while retaining a separate global 100-live-run resource cap. It does not evict another owner's replayable result. `application-execution-quota.test.ts` fills one owner's quota, rejects its next new request, checks original/differing replay and cross-owner access, then starts different-owner and different-project invocations without losing the first result.

The same gate exposes a simultaneous-first-apply race in numbering recovery. Identity/checkpoint reads and the active-definition read could straddle an atomic commit. `recoverNumbering` now inspects one main-DB read snapshot; ordinary observers acquire no writer lock. If pending reservations need replay, it releases the read snapshot, acquires BEGIN IMMEDIATE and rechecks all provenance before replaying. Existing caller-owned transactions stay caller-owned. Provisioners use the established main-before-journal lock order. This preserves [ADR 0004](../adr/0004-independent-number-reservations.md), independent reservation durability, corrupt/missing-journal rejection and read-only refusal of pending recovery. `application-numbering.test.ts` adds a snapshot/provenance regression and retains its actual multi-process first-apply, crash/replay and observer checks; the nested-transaction observer tests also remain unchanged.

Final clean-tree verification is the integration SHA's `.scratch/gate/<sha>.json`, produced by `npm run gate -- --full` and cited in the worker handoff. Existing original-GUI, help-copy, unsupported owning-runtime and Mac comparison gaps in the four candidate runtime documents remain; this repair makes no broader compatibility claim.
