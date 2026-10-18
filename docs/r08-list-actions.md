# R08 — XF100 buttons and detail/link calls

## Source-backed criteria checklist

Implementation evidence, **not independent review or distributed-version verification**.
Source pin: XeadDriver `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34),
`src/xeadDriver/XF100.java`. Help owner: `driver/help/Function100.HTML` in
[inventory/sources.json](inventory/sources.json). Resumption 1018b2 read the pinned
source and the read-only `driver/help/Function100.HTML` (23, 119–125) under the shared
`.orchestration/sources` checkout. No new distributed 1.3.36 execution comparison was
performed; the earlier comparison below is separate evidence.

- [x] **1: Action inventory/availability.** `doButtonAction` 1339–1477 defines EXIT,
  ADD, OUTPUT, CALL, NULL, RETURN_ROWS. `setupFunctionKeysAndButtons` 940–980 uses
  seven Position slots (0–6), with the later definition winning, and Number-based
  shortcuts; `XFUtility.getKeyStroke` 2680–2715 supports F2–F12. RETURN_ROWS is initially
  disabled until rows are checked. DetailFunction/NONE precedes checkbox mode (548–575).
  [Existing selection/exit comparison](inventory/driver-selection-exit-reference.md)
  establishes that XF100 does **not** enforce DISABLED_BUTTON_LIST in pinned or
  distributed classes; XF200/XF300 restrictions must not be applied to this list.
  Unknown actions, malformed CALL and missing/unsupported targets remain visible with
  reasons and cannot be submitted. Imported Number/Position restoration uses the existing
  `buttonDefinitions` adapter; the same canonical definitions are editable in ButtonEditor.
- [x] **2: ADD/CALL and continuation.** ADD passes a new empty map, not keys or parent
  parameters. CALL's comma/semicolon/colon parsing preserves StringTokenizer semantics:
  empty tokens disappear, exactly two colon tokens make a pair, later duplicate names
  win, only the second comma token supplies pairs. Parent parameters are never overlaid.
  Child 10/20/30 invalidate the retained page and offers, force a first-row relist even
  before a deferred first listing, preserve live filter input and the parent's rule VM,
  and suppress recursive one-row auto-calls. Other codes retain the current page. Explicit
  RETURN_MESSAGE (including empty) wins over the source return-code message fallback.
  ADD/CALL RETURN_TO routes using the **parent** return map; exceptions close the list
  and discard pending child work. Previously committed child changes remain durable.
- [x] **3: Row/LINKED calls.** `processRow` 2084–2175 keeps the R07 key/column,
  ParmAdditional-then-parent overlay contract and copies the child return map only when
  RETURN_TO is present. `callLinkedFunction` 2033–2082 and column construction 5037–5053
  send only definition-mapped offered column values. Numeric Long/Double/read-null
  provenance is retained by the common column adapter, including exact Long envelopes.
  Qualified destinations also receive the source's **leading-dot** alias (`substring(index)`,
  not an invented unqualified field name). Explicit rule-null is omitted with a visible
  warning. LINKED return routing does not adopt the child map, replace the current list
  message or relist on 10/20/30. Row and LINKED exceptions leave the list/offers usable;
  LINKED diagnostics are separate from the retained return message. Direct and nested
  entry share `ScriptExecution.invoke`, not a browser-local child launcher.
- [x] **4: UI/server boundaries.** Configured buttons are Position-resolved, show
  captions/reasons, support F-number and native Enter/Space activation; LINKED cells are
  focusable native buttons. Busy lists disable their controls. Number-disabled hints do
  not incorrectly disable XF100. The authenticated retained run validates owner and step,
  exact retry identity, configured/enabled action, visible linked column, offered row key
  and revision, and live filter constraints independently of the browser. Reply values
  cannot forge child row/column data. A 390px viewport keeps document width bounded and
  configured exit reachable.
- [x] **5: Focused tests/evidence.**
  `packages/storage/src/application-list-actions.test.ts` covers all action availability,
  different IDs/composite keys, parameter isolation, typed LINKED maps, eight child codes,
  cancel, fatal/nonfatal child exceptions, committed create/recovery, return-map adoption,
  owner/step/row forgery and exact retry without repeat writes.
  `application-list-actions-extra.test.ts` covers configured NULL/RETURN_ROWS through the
  established return contract and a pre-first-listing CALL with live filters.
  `tests/e2e/r08-list-actions.spec.ts` covers all six configured actions, keyboard,
  cancellation, commit/relist, interactive reload, no LINKED reread/message replacement,
  real OUTPUT delivery/failure/replay, disabled unknown actions and narrow viewport.
  Existing R06/R07 selection, filter and return-routing regressions are retained.

## Resumption 1018b2 — OUTPUT connected, no R32 blocker

- [x] **1 / 4: File delivery.** Integrated R32 already enables configured XF100 OUTPUT
  in `listButtons`, routes click/F-number/table-popup through `ScriptLauncher.outputExcel`
  and downloads real XLSX from the authenticated `/execute/runs/:id/output/excel` route.
  Reuse that path, not a second exporter or a fake return map. `/reply` explicitly rejects
  OUTPUT before accepting the step and directs API clients to file delivery.
- [x] **1 / 5: Source output mapping.** `XF100.java:1373–1375,1649–1908` uses the
  current table model, visible columns/captions/widths, typed cells/colors and filter remarks,
  then browses a workbook while leaving the list open. `ScriptExecution.outputExcel` →
  `applicationExcelOutput` → `excelWorkbook` projects the retained page without business
  rereads, child invocation, writes, commits, or step consumption. Browser download replaces
  native temp paths/file browsing; repeat output on the same live snapshot is a safe read.
  Modern page scope, supported formatting and explicit failure limits belong to the
  [shared output contract](excel-output.md); this resumption does not certify desktop Excel.
- [x] **2 / 3: Existing callable targets.** Removed the stale XF310 exclusion from the
  XF100 button availability list. It now agrees with `promptTarget` and the common runtime's
  already-implemented XF310 dispatch. ADD still passes no keys (the child asks for them);
  explicit CALL keys open the existing aggregate. Cancellation returns to the unchanged page.
  No XF200/XF300/XF310 editing behavior was changed.
- [x] **4 / 5: Storage evidence.** `application-list-actions.test.ts` now exercises
  direct/nested OUTPUT on composite-key rows after CALL: rule-produced offered values,
  exact integers/precision warning, retained descending order, checks, message, return route,
  byte-identical replay, foreign owner/project, stale step, non-output source, bad columns,
  `/reply` rejection, recovery and terminal rejection. State equality proves no mutation.
  `application-list-actions-extra.test.ts` covers XF310 ADD/explicit CALL/cancel through
  the same continuation. `list-actions.test.ts` checks all currently callable target types.
- [x] **4 / 5: Browser evidence.** R08 downloads and opens actual ZIP worksheet bytes after
  search/sort and LINKED return on a 390px viewport; verifies visible columns/order and no
  hidden exact value; exercises failure recovery, keyboard delivery, waiting-time duplicate
  prevention, authenticated delivery, replay, forged project/owner/step/source/columns,
  `/reply` rejection, unchanged retained state/reads and terminal rejection. Search/sort and
  the preexisting return message survive reload; checked sets survive OUTPUT and reload.
  Configured RETURN_ROWS/F4 and NULL/F3 are also checked end-to-end.

**Concrete implementation blockers: none for the R08 checklist.** R32 is integrated and
is no longer a dependency blocker. Original/distributed GUI comparison, native Excel
application readback and Mac operation remain **unverified**, not silently counted as
compatibility completion. No ledger promotion or independent review is claimed here.

## Review corrections — RV-01 / RV-02

Both blocking findings in `r08-review1.json` are accepted against the pinned source;
these are implementation dispositions, not a second independent review.

- **RV-01 fixed:** CALL/ADD and LINKED submission carries the current unconfirmed
  checkbox set. The retained execution validates every key/revision against offered
  rows and rejects duplicates before consuming the step. It snapshots this set in
  the parent frame, not its RETURN_ROWS payload. Non-refresh return/cancellation and
  recoverable LINKED exceptions restore it; CALL 10/20/30 relists explicitly clear it.
  This follows `XF100.java:1349–1415,2033–2082`, where no relist means unchanged
  rowObjects. Missing sets from older API clients preserve the retained checks;
  explicit empty sets clear them. Fatal CALL exceptions still close the source list.
- **RV-02 fixed:** display Position resolution and Number → Position binding are
  independent. Every Number binds to its last declared Position, whose last button
  action is then resolved. Thus Position 0's ADD/F6 overwritten by CALL/F8 leaves
  both F6 and F8 invoking CALL; a later F8 on another Position redirects only F8.
  The browser uses this common mapping and exposes all effective aria-keyshortcuts.
  Source: `XF100.java:940–980` (inputMap targets `actionButton` + Position).
- Regressions: `packages/model/src/list-actions.test.ts` includes duplicate Position,
  duplicate Number and imported metadata recovery. Storage action tests cover forged,
  stale and duplicate check snapshots, changed-vs-confirmed sets, omission/empty sets,
  cancellation and refresh codes. R08 browser regressions cover CALL 00/cancel,
  LINKED20/exception, checked-state recovery after reload, 10/20/30 reset, fatal CALL
  closure and duplicate Position/Number keyboard dispatch. Synthetic definitions are
  isolated in `tests/fixtures/r08-review.ts`.

## Review 1018b2 disposition — RV-R08-03 / RV-R08-04

Both blocking findings in `.orchestration/r08-1018b2-review1.md` against `5de8cd6`
are accepted. This is implementation self-check, not independent re-review.

- **RV-R08-03 fixed:** source `XF100.java:1777–1795,3458–3492` emits current
  filter-control values. The shared workbook remarks retain the original definition
  index before visibility filtering, including duplicate DataSources. Indexed values
  take precedence over the legacy scoped fallback; explicit empty/null values clear
  previous values. Retained filter drafts overlay query/default values before live
  output inputs. The same fix applies to XF110's shared remarks without touching its
  action dispatch. Real XLSX regressions cover nonempty saved/live conditions, a hidden
  control preceding duplicate visible sources, escaping, explicit clearing and unchanged
  execution state. R08 browser output now asserts the nonempty metadata condition from
  its actual indexed request payload, including reload and authenticated repeat delivery.
- **RV-R08-04 fixed:** source `XF100.java:1349–1368,1400–1418,2146–2163` refreshes
  before message and RETURN_TO/map adoption. A routed ADD/CALL/row-detail 10/20/30
  refresh now executes through the retained reader before routing/committing, even
  when no browser will return to read the page. Self routes retain the already-refreshed
  page; non-routed continuations keep the existing deferred browser read. Synchronous
  `/query` clients keep their original VM rather than incorrectly upgrading/recreating
  it; asynchronous reads may suspend normally. LINKED still neither rereads nor adopts
  the child map/replaces the parent message.
- Red/green regressions: `application-excel-output.test.ts` reproduces the missing
  nonempty remarks; `application-list-actions.test.ts` reproduces skipped read effects.
  The latter covers ADD/CALL/row/LINKED × 00/10/20/30 × MENU/ancestor/self, checks read
  order, durable DB/session effects and parent-vs-child map adoption, plus direct/nested
  async suspension/exact replay/stale OUTPUT rejection. The existing R06 self-route
  regression now expects the source-ordered materialized page and an idempotent redraw;
  stale row protections remain. Local red logs are `.scratch/r08-output-red.log` and
  `.scratch/r08-review-red.log`; acceptance is the fix revision's gate JSON below.

## Escalation 1018b2 disposition — RV-R08-05

Accepted and reproduced against `0668ce15`: adopting a routed row child's old graph
undid mutations performed by the parent's intervening refresh. Source
`XF100.java:2139–2163` uses a shallow `putAll` **after** refresh;
`XF000.java:286–292` likewise initializes a shallow return map, not a deep snapshot.

- **Fixed:** the common rule VM now offers a shallow return-map merge that resolves
  entry identities against its live objects. `invoke` has already applied the child
  graph before refresh; row adoption must not apply that older graph a second time.
  Child keys/scalars still win, parent-only keys remain, and the merged live values
  are serialized for immediate close as well as self-route redraw. ADD/CALL/LINKED
  adoption and refresh differences are unchanged; no other function dispatch changes.
- Storage regressions cover direct/nested × synchronous/asynchronous × self/MENU,
  child-created/parent-only objects, nested arrays/Maps, shared aliases, child scalar
  precedence, a replaced parent return root, subsequent self-route reads, suspension
  and exact replay. All eight cases failed before the fix
  (`.scratch/r08-shared-refresh-red.log`). Browser regressions cover direct/nested
  self/MENU, actual row activation and reload while the refresh is suspended.
- This is implementation disposition/self-check, not independent review. Gate
  evidence remains the commit-addressed JSON below; original/Mac comparison remains
  unverified. No new blocker or ledger change.

## Verification record

Commit first, then `npm run gate -- --spec tests/e2e/r08-list-actions.spec.ts`.
The verdict is the commit-addressed `.scratch/gate/<sha-prefix>.json`, reported in the worker
handoff. Gate evidence is distinct from source interpretation and from a separate reviewer
report. Coordinator owns ledger promotion/integration; this change does not edit the ledger.
