# R29 — retained ordinary invocation lifetimes

Bounded task: [R29 checklist](tasks/R29.md). Implementation self-check, not independent review or full Driver compatibility certification. No ledger edits.

## Source audit

Read-only public Driver 1.3.34 source pin `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, supplied under the sibling `.orchestration/sources` directory:

- `Session.java:4077–4079` dispatches through FunctionLauncher; `Session.java:3293–3357` commits/rolls back the single manual connection shared by parent and child.
- `XF000.java:471–499`, `XF100.java:870–878`, `XF200.java:947–955`, `XF300.java:1207–1215`: synchronous calls retain the caller and assign the child's returned Map. Only XF000 additionally flags a normal child 99 as an error.
- `XF200.java:884–915`: self removes RETURN_TO; MENU sets it; another nonempty destination closes without copying the target. Close adjusts only code 00 for EDIT/ADD/COPY.
- `XF200.java:1818–1862`: numbered CALL copies parent parameters, removes INSTANCE_MODE, adds literal arguments, routes the child destination, copies only its RETURN_CODE/message, and rereads on 10/20. Exceptions leave the parent usable. It does not act like script callFunction or prompt exchange.
- `XF200.java:1185–1227`: a reread uses the current invocation fields and parameters. `XF100.java:870–921` and `XF300.java:1207–1258` retain script instance/transaction APIs for their execute lifetimes.

Existing comparison evidence: [return-routing reference](inventory/driver-return-routing-reference.json) (`returnRouting`, `xf200RuleCalls`), [selection-exit reference](inventory/driver-selection-exit-reference.md), and [header calls](header-calls-runtime.md). The help inputs `driver/help/Instance.HTML` and `driver/help/Function000.HTML` are indexed in [manual coverage](inventory/manual-coverage.json) but are not present in the supplied source copies. No fresh distribution/GUI comparison is claimed. That is **unverified compatibility**, not an implementation blocker.

## Ordinary entry and child-path inventory

| Entry/action | Retained owner |
| --- | --- |
| Ordinary XF000 | ApplicationRunner → ScriptLauncher start/reply/recovery → ScriptExecution |
| Ordinary XF100 | ApplicationRunner → auto-start ScriptLauncher; searches now use replay-guarded `selectionQuery` replies, including BR/AR dialogs and calls |
| Ordinary XF200 new/edit/inquiry/copy | Record picking only → RecordForm → auto-start ScriptLauncher; no stateless write engine |
| Ordinary XF300 | OrdinaryHeaderLauncher key selection → auto-start ScriptLauncher; all subsequent actions use the common engine |
| Script callFunction in XF000/100/200/300 | Same `invoke` frames/connection; suspend inside the same QuickJS VM |
| XF100 ADD/CALL/row/LINKED | Existing common invoke; selection offers, checks, read generation, query/page and VM retained |
| XF200 numbered CALL and FunctionAfterInsert | Common invoke; numbered CALL added with authoritative button validation and source-specific refresh/routing; existing post-insert recovery retained |
| XF300 HEADER/ADD/CALL/row/LINKED | Existing common invoke and HeaderInvocation; tab/query/page/VM retained |

XF200's ordinary browsing shell is a **record picker**, not an invocation. The additive read-only `picker` endpoint uses the existing rule-step adapter in preview mode, so browsing cannot execute invocation BR/AR scripts before the retained form opens. Defined buttons remain visible and executable inside that invocation; the picker explains their location instead of launching a separate navigation stack or falsely marking supported CALL buttons unimplemented. Many/long button captions wrap on desktop and narrow screens.

`applicationListSteps` drives both the synchronous compatibility reader and the async retained reader; there is no second listing/rule runtime. ScriptLauncher ordinary XF100 now uses only the async reply route. Legacy query/reference APIs remain, with their existing synchronous contracts; they are not a second ordinary screen invocation. Prompt exchange/parser/guest Map/keyboard behavior is not redesigned (R28/R30/R31 ownership).

## Lifetime and transaction changes

Each invocation has a common boundary, including XF000/XF100 children. A child 99 or exception discards its uncommitted work. Shared commit/rollback rebases **all** suspended boundaries; parent cancellation cannot undo a completed child save or explicit commit. Child selection state is isolated before entering another function, then restored rather than cleared through an aliased offer map. Script input dialogs retain the active selection context. XF100 read failure ends its VM instead of replaying partially executed rules. Normal XF200 99 close remains a completed error-code return without committing, while thrown rule failures remain failures.

XF200 CALL retains accepted draft/mode/tab/field objects/variants for normal no-reread returns; source-required 10/20 rereads update record values using that same VM and mode. Suspended runs recover after browser reload without replaying scripts. Replay, different-content replay, stale step, owner isolation, and forged/disabled button rejection use the shared contracts.

## Numbered checklist disposition

1. **Implemented for available XF000/100/200/300 paths.** Inventory above; the prior XF200 button and XF100 synchronous-read gaps are closed. Missing owning types below are dependency-blocked, not emulated by another type.
2. **Implemented for those retained runtimes and supported script dialogs.** VM/field/oldValue/variant, record mode/draft, listing query/page/checks, and header tab state survive nested waits/recovery. No parent reconstruction or top-of-script replay.
3. **Implemented for those paths.** Shared explicit commit/rollback, child writes, cancel/99/exception boundaries retain committed effects. Existing history/revision/conflict tests remain intact. Web failure recovery is not a claim of all native JDBC error-history equivalence.
4. **Implemented for those paths.** Existing self/ancestor/MENU routing is reused; numbered XF200 CALL now applies its distinct source routing. Replay/owner/stale-step checks apply to ordinary search and button replies. No prompt-exchange redesign.
5. **Implemented.** [Storage lifetime tests](../packages/storage/src/application-call-lifetime.test.ts) and [browser lifetime spec](../tests/e2e/call-lifetime.spec.ts) cover ordinary record/list launch, nested input/child, recovery, state retention, source-required reread versus no reread, 99/exceptions, and committed/uncommitted effects. Existing XF000, list action/continuation, record-rule and header execution suites provide the other ordinary/common-frame evidence. Two differently named applications use the same runtime.
6. **Dependency blockers recorded with executable evidence.** No other owning-runtime/product blocker for the bounded available paths was found.

### Exact dependencies (owner labels from the task)

- **R20 / XF110:** no retained XF110 invocation/frame in `ScriptExecution.invokeFrame`, no ordinary Driver UI runtime; ordinary start rejects it before invocation, and nested calls reject its documented type explicitly.
- **R21 / XF290 and XF390:** no report execution/frame owner to retain, suspend, resume or perform shared close/routing. The common engine refuses both types; it does not reinterpret them as XF000.
- **R22 / retained XF310:** ordinary AggregateEditor/AggregateFrame supports aggregate editing, but there is no XF310 branch in common `invokeFrame` and no async rule/dialog/child continuation for it. The existing editor is preserved; nesting or retaining XF310 cannot be supplied by R29 without implementing the owning runtime.

The final storage test checks all four direct-start and nested rejections. These blockers affect criteria 1–4 only for those missing types and prevent a six-type completion claim. They do **not** block the implemented XF000/100/200/300 paths. Task owner labels are used here; older handoff/ledger titles must not be silently rewritten by this worker.

## R29-RV-01 — numbered CALL routing order

Independent review of `70ead80c5507737f38225e865688357896811879` found that a non-self destination skipped copying the child's code and the required 10/20 reread. Disposition: **fixed in implementation; independent re-review remains separate**.

Source order is `returnTo` → optional `closeFunction` (normalizing the **old** parent code) → child code/message copy → 10/20 `fetchTableRecord`. Neither `returnTo` nor `closeFunction` exits `doButtonActionCall`. `XF200.java:466–475` returns the Map after the modal ends without calling `closeFunction` again. Thus an EDIT/ADD/COPY parent routed to MENU/ancestor by child code 00 must ultimately return **00**, not 21/11. Self routing keeps the screen open, so a later ordinary EXIT still normalizes 00 by its mode.

`RecordInvocation.afterCall` now explicitly models that earlier close, completes copying/rereading, and returns its terminal Map. The execution engine uses that Map for both the returned code and the 99 rollback decision instead of applying `closed()` a second time. No prompt exchange or generic Map adapter is changed.

Storage combination regressions span DISPLAY/EDIT/ADD/COPY, MENU/ancestor/self, and 00/10/20/30/99. They verify final codes, destination consumption, no child-map merge, retained fields/mode, and a suspendable reread after routing with the copied code already visible to its rule. Browser regressions exercise ordinary MENU/00, MENU/20 (reread dialog before menu return), and MENU/30.

## Verification artifact

The initial clean worker gate `.scratch/gate/9d0ecabc1c95.json` exposed obsolete `/query`-only request counters and a real checked-row lifetime regression on async search/pagination. The follow-up migrates counters to identify the actual `selectionQuery` action (without weakening read-count assertions), transports unconfirmed checked offers with that action, validates them on the server, and restores them into the next retained dialog. The storage read-block test and existing imported cross-page browser test cover that fix. This additive FunctionPrompt load adapter change does not alter prompt exchange or keyboard resolution.

The authoritative worker verdict is the clean-commit JSON under `.scratch/gate/<commit-prefix>.json`, produced by `npm run gate -- --spec tests/e2e/call-lifetime.spec.ts` and returned with the worker SHA. The coordinator owns integration/full-tip gate, independent review, and any ledger promotion. No deployment, remote push, source-copy modification or Java daily-use dependency was introduced.
