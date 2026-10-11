# R29 — retained ordinary invocation lifetimes

Bounded task: [R29 checklist](tasks/R29.md). Implementation self-check, not independent review or full Driver compatibility certification. No ledger edits.

## Source audit

Read-only public Driver 1.3.34 source pin `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, supplied under the sibling `.orchestration/sources` directory:

- `Session.java:4077–4079` dispatches through FunctionLauncher; `Session.java:3293–3357` commits/rolls back the single manual connection shared by parent and child.
- `XF000.java:471–499`, `XF100.java:870–878`, `XF200.java:947–955`, `XF300.java:1207–1215`: synchronous calls retain the caller and assign the child's returned Map. Only XF000 additionally flags a normal child 99 as an error.
- `XF200.java:884–915`: self removes RETURN_TO; MENU sets it; another nonempty destination closes without copying the target. Close adjusts only code 00 for EDIT/ADD/COPY.
- `XF200.java:1818–1862`: numbered CALL copies parent parameters, removes INSTANCE_MODE, adds literal arguments, routes the child destination, copies only its RETURN_CODE/message, and rereads on 10/20. Exceptions leave the parent usable. It does not act like script callFunction or prompt exchange.
- `XF200.java:1185–1227`: a reread uses the current invocation fields and parameters. `XF100.java:870–921` and `XF300.java:1207–1258` retain script instance/transaction APIs for their execute lifetimes.
- Batch 4: `Session.java:2918–2973,3038–3055,3132–3155` allocates/borrows typed instances and restores the caller's last panel after synchronous execution. `XF110.java:756–810,859–864` and `XF310.java:1057–1117,1155–1160` retain the caller, replace its return Map on script CALL, and share Session checkpoints. Close itself is not a commit. XF110 read/script exceptions explicitly roll back (`XF110.java:790–799`).
- `XF110_SubList.java:1428–1453` invokes `BatchRecordFunction` for each generated key, ignores normal returned Maps, and commits after the loop; exceptions roll back. The retained `BatchGrouping.update` uses common `invoke` for that available non-prompt path.
- `XF310.java:2259–2262,2367–2487`: CALL_TO_ADD invokes `returnTo` before accepted 00/10 mapping. Mapping/new-row BC continues even after the screen has closed; self removes the parent's target, MENU copies it, and an ancestor target closes without copying it. Child code/Map is not the parent's return Map.

Existing comparison evidence: [return-routing reference](inventory/driver-return-routing-reference.json) (`returnRouting`, `xf200RuleCalls`), [selection-exit reference](inventory/driver-selection-exit-reference.md), and [header calls](header-calls-runtime.md). The help inputs `driver/help/Instance.HTML` and `driver/help/Function000.HTML` are indexed in [manual coverage](inventory/manual-coverage.json) but are not present in the supplied source copies. No fresh distribution/GUI comparison is claimed. That is **unverified compatibility**, not an implementation blocker.

## Ordinary entry and child-path inventory

| Entry/action | Retained owner |
| --- | --- |
| Ordinary XF000 | ApplicationRunner → ScriptLauncher start/reply/recovery → ScriptExecution |
| Ordinary XF100 | ApplicationRunner → auto-start ScriptLauncher; searches now use replay-guarded `selectionQuery` replies, including BR/AR dialogs and calls |
| Ordinary XF200 new/edit/inquiry/copy | Record picking only → RecordForm → auto-start ScriptLauncher; no stateless write engine |
| Ordinary XF300 | OrdinaryHeaderLauncher key selection → auto-start ScriptLauncher; all subsequent actions use the common engine |
| Ordinary XF110 | ApplicationRunner → auto-start ScriptLauncher → retained BatchNavigation/RuleExecution for main/sublist and grouped update |
| Ordinary XF310 | OrdinaryAggregateLauncher preview key selection → auto-start ScriptLauncher → retained AggregateFrame/RuleExecution; existing compatibility APIs remain adapters |
| Script callFunction in XF000/100/110/200/300/310 | Same `invoke` frames/connection; suspend inside the same QuickJS VM |
| XF110 BatchRecordFunction | BatchGrouping's generated-key loop → common invoke; the batch owner/VM and shared transaction remain suspended |
| XF310 CALL_TO_ADD | AggregateRowAddition prepares header parameters; common invoke and speculative existing BC/staging adapter, then parent resume/close |
| XF100 ADD/CALL/row/LINKED | Existing common invoke; selection offers, checks, read generation, query/page and VM retained |
| XF200 numbered CALL and FunctionAfterInsert | Common invoke; numbered CALL added with authoritative button validation and source-specific refresh/routing; existing post-insert recovery retained |
| XF300 HEADER/ADD/CALL/row/LINKED | Existing common invoke and HeaderInvocation; tab/query/page/VM retained |

XF200's ordinary browsing shell is a **record picker**, not an invocation. The additive read-only `picker` endpoint uses the existing rule-step adapter in preview mode, so browsing cannot execute invocation BR/AR scripts before the retained form opens. Defined buttons remain visible and executable inside that invocation; the picker explains their location instead of launching a separate navigation stack or falsely marking supported CALL buttons unimplemented. Many/long button captions wrap on desktop and narrow screens.

`applicationListSteps` drives both the synchronous compatibility reader and the async retained reader; there is no second listing/rule runtime. ScriptLauncher ordinary XF100 now uses only the async reply route. Legacy query/reference APIs remain, with their existing synchronous contracts; they are not a second ordinary screen invocation. Prompt exchange/parser/guest Map/keyboard behavior is not redesigned (R28/R30/R31 ownership).

## Lifetime and transaction changes

Each invocation has a common boundary, including XF000/XF100 children. A child 99 or exception discards its uncommitted work. Shared commit/rollback rebases **all** suspended boundaries; parent cancellation cannot undo a completed child save or explicit commit. Child selection state is isolated before entering another function, then restored rather than cleared through an aliased offer map. Script input dialogs retain the active selection context. XF100 read failure ends its VM instead of replaying partially executed rules. Normal XF200 99 close remains a completed error-code return without committing, while thrown rule failures remain failures.

XF200 CALL retains accepted draft/mode/tab/field objects/variants for normal no-reread returns; source-required 10/20 rereads update record values using that same VM and mode. Suspended runs recover after browser reload without replaying scripts. Replay, different-content replay, stale step, owner isolation, and forged/disabled button rejection use the shared contracts.

## Numbered checklist disposition

1. **Implemented for available XF000/100/110/200/300/310 paths.** Inventory above; existing retained owners are reused, not replaced. Missing report owners below are dependency-blocked, not emulated by another type.
2. **Implemented for those retained runtimes and supported script dialogs.** VM/field/oldValue/variant, record mode/draft, listing query/page/checks, batch stage/input and header/detail state survive nested waits/recovery. No parent reconstruction or top-of-script replay. Separate frame-retirement work remains owned by the parallel R29 frame-lifetime worker, not this behavior patch.
3. **Implemented for those paths.** Shared explicit commit/rollback, child writes, cancel/99/exception boundaries retain committed effects. Existing history/revision/conflict tests remain intact. XF110 navigation does not manufacture a commit: top-level uncommitted script writes still fail visibly and roll back. Web failure recovery is not a claim of all native JDBC error-history equivalence.
4. **Implemented for those paths.** Existing self/ancestor/MENU routing is reused; numbered XF200 CALL and XF310 CALL_TO_ADD apply their distinct source routing. Replay/owner/stale-step checks apply to ordinary search and button replies. No prompt-exchange or Map-contract redesign.
5. **Implemented.** [Prior storage lifetime tests](../packages/storage/src/application-call-lifetime.test.ts), [new owner lifetime tests](../packages/storage/src/application-call-owner-lifetime.test.ts) and [browser lifetime spec](../tests/e2e/call-lifetime.spec.ts) cover ordinary launch, nested input/child, recovery, state retention, source-required reread versus no reread, 99/exceptions, and committed/uncommitted effects. Existing XF000/list/record/header/batch-grouping/aggregate suites provide the other common-frame evidence. Unrelated composite numeric and DATE/CHAR applications use the same runtime.
6. **Available XF110 R09–R11, XF310 R20 and R21 CALL_TO_ADD paths completed.** The obsolete missing-XF110/XF310 blocker is removed. Only concretely absent owning operations below remain dependencies; full compatibility comparison is unverified, not an implementation blocker.

### Exact dependencies (owner labels from the task)

- **XF290 R15/R16 and XF390 R23/R24:** no report execution/frame owner to retain, suspend, resume or perform shared close/routing. `ScriptExecution.invokeFrame` has no branches for either; `application-call-lifetime.test.ts` checks direct-start and nested explicit rejection. They are not interpreted as XF000.
- **R22 absent XF310 operations:** native parent `DELETE` has no retained reply/operation owner. `AggregateEditor.tsx` still displays that definition action disabled with an R22 reason; `aggregateOperations` exposes only save/check/add/remove, not parent deletion. Native automatic detail row-number assignment **before new-row BC** is also absent. Existing save-time aggregate numbering, record/TableEvaluator numbering and supported AS/removal pipelines are **not** missing owners and are not deferred by this patch.
- **R21 native ADD_SELECTED evidence:** the imported-native exchange-attribute evidence remains absent (visible diagnostic in `rowAdditionProblems`). The available Web candidate and CALL_TO_ADD owners are present; CALL_TO_ADD lifetimes are completed here, not blocked on that comparison.

No absent XF110 or whole-XF310 runtime remains. These dependencies affect only their unavailable operations, not the six available retained types. Older owner labels in the batch-3 report are historical; current labels follow [R29](tasks/R29.md). No ledger files are edited.

## R29-RV-01 — numbered CALL routing order

Independent review of `70ead80c5507737f38225e865688357896811879` found that a non-self destination skipped copying the child's code and the required 10/20 reread. Disposition: **fixed in implementation; independent re-review remains separate**.

Source order is `returnTo` → optional `closeFunction` (normalizing the **old** parent code) → child code/message copy → 10/20 `fetchTableRecord`. Neither `returnTo` nor `closeFunction` exits `doButtonActionCall`. `XF200.java:466–475` returns the Map after the modal ends without calling `closeFunction` again. Thus an EDIT/ADD/COPY parent routed to MENU/ancestor by child code 00 must ultimately return **00**, not 21/11. Self routing keeps the screen open, so a later ordinary EXIT still normalizes 00 by its mode.

`RecordInvocation.afterCall` now explicitly models that earlier close, completes copying/rereading, and returns its terminal Map. The execution engine uses that Map for both the returned code and the 99 rollback decision instead of applying `closed()` a second time. No prompt exchange or generic Map adapter is changed.

Storage combination regressions span DISPLAY/EDIT/ADD/COPY, MENU/ancestor/self, and 00/10/20/30/99. They verify final codes, destination consumption, no child-map merge, retained fields/mode, and a suspendable reread after routing with the copied code already visible to its rule. Browser regressions exercise ordinary MENU/00, MENU/20 (reread dialog before menu return), and MENU/30.

## Batch 4 behavior patch

The prior integrated SHA/report is [R29-4794260a](review/reports/R29-4794260a.md); resumed base `a103adc` supplies XF110/XF310 and S08/S09 atomic suspension/checkpoints. The newly found fixable gap was ordinary XF310 CALL_TO_ADD treating MENU/ancestor targets as a row-mapping error and leaving the parent open. The common execution branch now applies native `returnTo` before mapping, preserves the parent's code, continues supported mapped-row BC/dialog waits, and closes afterward. A missing mapped field cannot reopen a screen already closed by routing. Child commits remain durable; subsequent uncommitted effects are rolled back at parent close. Native malformed-vector handling versus the safer all-or-nothing Web mapping remains the existing R21 adaptation, not a new source-equality claim.

New storage cases cover XF110/XF310 ordinary read → input → saved/cancelled grandchild, identical replay versus altered/stale/foreign requests, retained row fields/oldValue/variants, read failure after a child checkpoint, XF110 UPDATE-mode nested waits, CALL_TO_ADD self/MENU/ancestor × 00/10/99/missing, BC suspension after routing, cancellation/error/explicit commit/rollback, and nested XF000 ancestor continuation. Browser additions use ordinary XF110/XF310 entry and reload during both input and grandchild; CALL_TO_ADD MENU/00 suspends in BC after closing, and MENU/99/missing finish without reopening. A second application shape covers accepted drafts across cancellation/99/committed child failure and parent stop.

This worker changes common CALL_TO_ADD routing, ordinary XF310 recovery before initial key/read completion, and additive evidence only. OrdinaryAggregateLauncher now mounts the retained run even when initial key/read rules have not yet published `aggregateKey`; it does not start another picker or VM. A completed SAVE supplies the resolved key for the next fresh invocation. Browser evidence also covers key-input → initial-read wait → reload → SAVE → fresh owner with that key. R28 prompts, the parallel R29 VM retirement/lifetime patch, R30 Map/reserved arguments and R31 keyboard are separate ownership; existing adapters are reused without modifying their contracts. No delegation, deployment, pushes or original source edits occurred.

## Review-1 fixes — R29-RV-02 / R29-RV-03

Implementation self-check against the separate review of `774fb4b58f166cd8a828735ed76ecd67cb05bb27`; independent re-review is not claimed here.

- **RV-02 fixed:** initial recovery is single-use for every completed/cancelled result, not just code 20. OrdinaryAggregateLauncher advances its generation before either reopening after SAVE or returning to the picker. Reproduction before the fix: three browser cases (recovered key-input cancel, rule-driven parent cancel, and global stop) reselected the same header but never emitted a fresh start POST, because the old run was fetched again. The regressions now assert a different run ID and a usable fresh aggregate without reloading or switching functions.
- **RV-03 fixed:** CALL_TO_ADD's suspendable BC completion checks the owner's `closing` flag as well as routed closure, exporting the current validated return Map and rolling back the parent boundary. `XF310.java:1086–1092` sets 21 at the cancellation API call and shows the diagnostic separately; R30 preserves later Map changes and records the diagnostic in logs, without manufacturing RETURN_MESSAGE. The same cancellation takes precedence over recoverable BC/mapping errors, so invalid post-cancel keys cannot reopen the owner. Reproduction before the fix: ordinary/common-child self-target cases resumed into an aggregate wait instead of completing. Empty targets also failed the staging adapter's unconsumed-target guard before BC; the common owner now passes already-consumed routing to the unchanged staging adapter, including empty/no target. Shared Map and prompt contracts are not redesigned.

Storage regressions cover ordinary/common-child × self/empty target × successful/invalid post-cancel BC. They save an audited grandchild, insert a second uncommitted audited Evaluator row, suspend BC, request parent cancellation, and assert terminal code 21 (the fixture's final code), no RETURN_MESSAGE key, cancellation diagnostic in logs, no pending owner, replay stability, and exactly the committed business rows/history/revisions. Header/staged detail changes and post-checkpoint session effects disappear; the child's committed session attribute persists and the retained common caller resumes once. Browser evidence adds BC cancellation after reload with grandchild durability and three recovery/reselection cases. No fixable review finding is parked; existing report/R22/native ADD_SELECTED dependencies remain limited to the absent operations/evidence above.

The committed clean-tree task gate JSON returned with the fixed SHA is the authoritative verification artifact. Integration/full-tip gating and independent re-review remain the coordinator's responsibility.

## Review-2 fix — R29-RV-04

Implementation self-check against review-2 of `de21abacf1700900b64152e2e70fd003a92eb069`; independent re-review remains separate.

**Reproduced and fixed:** ordinary/common-child ADD_ROW BC resumed from InputDialog or a non-prompt child CALL, requested `cancelWithMessage`, and returned another aggregate wait. The same success-continuation gap was reproduced for reload rules. A cancelled initial BR followed by a correctable/not-found read also reoffered key input. Source `XF310.java:1086–1092,1764–1768,1983–2018` supports cancellation/rollback/close after new-row checking; preventing cancelled-owner retries is the Web retained-owner safety contract, not a fresh native GUI comparison.

`ScriptExecution.aggregate` now checks cancellation at both key-input and aggregate offer boundaries, after each acknowledged action and its reconciliation. Thus successful row previews, reloads and other continuations cannot publish another wait for a cancelled owner. SAVE has the corresponding post-reconciliation guard before releasing its parent boundary or committing. Existing CALL_TO_ADD routing/error precedence and preview checkpoint prohibitions are unchanged. Closure uses the existing return-map export and rollback of the rebased parent boundary, preserving completed child commits without replacing the shared transaction machinery.

Storage evidence in `application-call-owner-lifetime.test.ts` covers ordinary/common-child row BC via input/child, invalid post-cancel keys plus a recoverable script error, reload, CHECK/SAVE, initial-read key retry and global stop during nested BC. Independent observer connections compare full business rows/history/revisions with the saved child's checkpoint; post-checkpoint SQL/session effects disappear, published attributes remain, replies replay identically and common callers resume once. The browser spec adds ordinary row-input/row-CALL/reload suspension, browser recovery, terminal code 21 with the cancellation diagnostic in logs rather than a manufactured RETURN_MESSAGE, child durability, unchanged header/empty details, and fresh-run reselection. Initial focused browser cleanup was corrected to dismiss the new child's modal before using the outside stop button; terminal/data assertions were already satisfied and are unchanged.

Disposition: **RV-04 implemented on the available owner; no bounded implementation blocker.** Criteria 2/3/5/6 gain this cancellation evidence; prior criteria 1/4 and RV-01/02/03 are retained, not reopened or redesigned. Report/R22/native ADD_SELECTED dependencies and original-version/Mac/integration verification gaps above are unchanged. No ledger/source/deployment edits, delegation, push or history rewrite. Verification authority is the clean committed gate JSON returned with the worker SHA, not the exploratory red/green logs.

## Review-3 fix — reopened R29-RV-02

Implementation self-check against review-3 of `c056a843c1c4ef84a0104c388c791e24f5910603`; no independent re-review is claimed.

The exact path was reproduced in the browser: ordinary XF310 → reload/recovery → **見出しを選び直す** → cleanup DELETE confirmed terminal → one header selection. No new start POST occurred because unmount cancellation does not invoke `onFinished`, leaving the initial recovery generation reusable. Reselect now advances that generation before unmounting. The regression checks the first selection's new POST, different run ID and usable aggregate after server cancellation, without a second selection or another reload.

All restore-snapshot consumers were inspected:

- **ApplicationRunner → direct ScriptLauncher** (XF000/100/110 and recovered XF200/300) and **OrdinaryAggregateLauncher** share the shell's launch-time `active.execution`. Switching functions and returning also reused that snapshot: browser reproductions covered cancelled XF310 and closed XF110. Explicit menu/navigation/back departures now clear it; live recovery is not cleared by rerenders. Tests require a fresh run on the first return and prohibit GET of the old run.
- **ScriptLauncher** retains one `started` promise/current run per mounted owner, including StrictMode's effect replay. Its GET recovery and deferred real-unmount DELETE are unchanged; there is no unsafe fallback that reexecutes a failed recovery.
- **AggregateRowAdditions → embedded ScriptLauncher** uses an unconsumed child snapshot from its retained compatibility owner. `finish` acknowledges that child and clears it; a terminal child can deliberately be restored for acknowledgment, not reused as a new invocation. **AggregateEditor** restores its server-owned draft/offer, not an old common-run launch token. Shell departure also invalidates the `aggregateOwner` restore route.
- **OrdinaryHeaderLauncher / RecordForm** have no execution snapshot input. Recovered XF300/XF200 use the direct shell route above. MENU return and session end already discard the shell snapshot; session refresh fetches a fresh server snapshot.

### R30-RV-07 merge interaction (coordinator action, not copied Map edits)

Read sibling `r30-1011b4` commit `528ebf0bba5155cd566ab10eeced23624b7e062f` and its bounded handoff. Keep R30's immediate live-Map mutation and validated final Map: cancellation diagnostics belong in logs, not a manufactured RETURN_MESSAGE, and later writes/deletion/null/replacement/child adoption must not be reset at closure. This branch's historical `closedResult('21', { RETURN_MESSAGE: closeMessage })` sites are therefore **not** the merge resolution for R30 cancellation semantics; adapt `cancelledResult` and cancellation finish branches to R30's final-map export without forcing 21.

Preserve R29's lifetime protections simultaneously: key-retry/next-offer guards, post-reconciliation SAVE guard, and CALL_TO_ADD success/recoverable-error closure (`closing || additionRoute`), with rollback of the rebased parent/attempt boundaries and speculative serialization. A terminal export/RETURN_CODE validation error must escape recovery, never publish another aggregate wait. A post-cancel child 99 can roll back the shared transaction and make the aggregate's immutable offer stale; its resulting 409 must still close the owner with the adopted 99 rather than reopen or commit.

After merging, re-enable R30's explicitly excluded `aggregateWrite` tails **missing / null / child-99** in `application-argument-resume-review.test.ts`: missing/null must fail terminally with RETURN_CODE validation and zero commits; child-99 must complete with final 99, zero commits and unchanged DB/history/revisions/session. Run the complete RV-07 matrix and `argument-contracts.spec.ts` alongside this branch's lifetime spec. Update R29 cancellation-message assertions to check diagnostic logs under R30's separation contract, retaining all terminal/replay/checkpoint/data assertions. No sibling implementation, Map edits, ledger, source or deployment changes were copied here.

Disposition: reopened RV-02 fixed within available restore consumers; no bounded blocker. R30 integration/re-enablement, independent re-review and integration-tip full gate remain coordinator work. Verification authority is the clean committed gate JSON returned with this worker SHA.

## Verification artifact

The initial clean worker gate `.scratch/gate/9d0ecabc1c95.json` exposed obsolete `/query`-only request counters and a real checked-row lifetime regression on async search/pagination. The follow-up migrates counters to identify the actual `selectionQuery` action (without weakening read-count assertions), transports unconfirmed checked offers with that action, validates them on the server, and restores them into the next retained dialog. The storage read-block test and existing imported cross-page browser test cover that fix. This additive FunctionPrompt load adapter change does not alter prompt exchange or keyboard resolution.

Batch-4 first gate `.scratch/gate/10c16c4d8a7c.json` passed check/unit/build; its five new browser failures were incorrect expectations for existing cancellation UI (21 uses the update-cancel message; ordinary aggregate stop returns to its picker and unmounts the status element). The follow-up checks the actual 21 text and the DELETE terminal `cancelled` response plus picker return, retaining all committed/uncommitted DB assertions. The second gate `.scratch/gate/403bcd725c47.json` exposed the initial-read recovery bug: an active aggregate without a published key mounted a picker and hit the execution-lock 409. Fixed in OrdinaryAggregateLauncher and extended to pre-key-input recovery and SAVE reopening with the resolved key. Its other browser failure was an automatically dismissed unsaved-draft confirmation; the test now explicitly accepts discard before asserting the terminal stop response.

The authoritative worker verdict is the clean-commit JSON under `.scratch/gate/<commit-prefix>.json`, produced by `npm run gate -- --spec tests/e2e/call-lifetime.spec.ts` and returned with the worker SHA. The coordinator owns integration/full-tip gate, independent review, and any ledger promotion. No deployment, remote push, source-copy modification or Java daily-use dependency was introduced.
