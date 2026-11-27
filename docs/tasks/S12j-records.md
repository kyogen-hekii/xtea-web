# S12j records

Base `aaaec071`. Build first, then Playwright port 4442/one worker under slot 2, complete containing specs except the delegated trigger test, then direct unit consumers.

| Change | Direct consumer / invariant | Verification |
| --- | --- | --- |
| Provisional BC admission vs checkpoint authority | Retained XF310 row preparation, borrowed XF200, Evaluator statement scopes and numbering | R22 original cases, `call-lifetime`, `application-call-delete-lifetime`, `workspace-aggregate-addition`, frame transactions |
| Exact cancellation of a parked direct-record turn | XF200 conflict/replay, tab/Session authority, draft vs committed winner | `concurrency-recovery`, direct presentation and auth evidence |
| Native REMOVE_ROW BD before confirmation | Keyboard slot, focus, veto, CHECK/SAVE effects | Both RV-R31-04 cases, `keyboard-controls`, aggregate review consumers |
| Publication control run only | Application Apply; trigger case excluded | `application-apply` excluding external audit trigger |

## Source and boundaries

- `XF310.java:2020–2145` assigns the new row's key before BC and runs its rules before inserting the row into the grid. `XF200.java:895–929` returns a mode-specific Map on passive close; it does not publish just by opening or cancelling. A real child SAVE is a separate path with a checkpoint (`XF200.java:1683–1710`). `XFTableEvaluator.java:506–573` runs BC, inserts and runs AC inside the caller's transaction, without a success checkpoint. The Web row-intent preview is provisional, not native SAVE: admit its retained XF200 read/cancel and real scoped Evaluator operations, not settlement, explicit whole-epoch rollback, generated record SAVE/DELETE, projection-time effects or a nested trial. Keep accepted BC effects private in the parent edit; abandoning the edit drops that SQL/metadata suffix and not the VM or Session attributes. Pre-BC numbering is still provisional.
- `FIX-1124b-owner-close-design.md` §4 distinguishes parked merge, exact retry, scoped cancellation and Session end. `POST F/record/cancel` (extended from owners to granted runtime callers in [S12k](S12k-routes.md)) matches the existing registration, Session, function, original attempt and checkpoint; it retires the parked borrow with abort-on-retire, without running a guest reply, retrying merge, or ending the Session. Explicit checkpoints rebind the savepoint so cancellation cannot reverse their receipts. W6's deliberate busy-release behavior remains on the separate non-discarding close path. The browser test keeps stale PUT/DELETE and winner-reload assertions, adds exact replay and stale/foreign cancel refusals, and explicitly cancels each parked conflict.
- `XF310.java:2161–2198`: run detail BD and header BD/AS before asking; No/Escape leaves the row, Yes removes it and runs CHECK. Use different targets for the veto and cancel, then correct the vetoed target before approving it; untouched durable CHECK and SAVE checks still account for the exact rows, audit entries and version tokens.

The retained editor keys existing rows by record identity. It restores focus only after the approval's replacement grid is installed: back to the initiating control when still present, otherwise to the adjacent remaining row. This keeps keyboard focus tied to the settled owner rather than to an element removed by the reply.

## Verification

- Focused browser: both original R22 cases and the optimistic update/delete case passed in `focus1`; both keyboard variants passed in `key-final` after the focus repair. All five assigned cases passed.
- Full scoped browser: `application-apply` 8/8 (delegated trigger case excluded), `keyboard-controls` 24/24, `concurrency-recovery` 5/5. The first containing run was 85/86: a top-level document reload got 404 during a concurrent rebuild of the local bundle. After freezing the build, the complete `call-lifetime` rerun passed 49/49. Distinct containing cases: 86/86.
- Direct unit consumers: 457/458 across six files; the W2 runtime list `retry-swap` case hit its unchanged 30-second limit during overlapping verification. The exact isolated case passed 1/1 in 19.93 seconds. Four deliberate guard probes (retained CHECK child ×2, Session TableOperator factory ×2); no ordinary guard events in the browser or unit evidence.
- Build and `npm run check` passed (19 existing warnings). Slot 2 released; no full suite or gate. Logs: `.scratch/s12j/`.
