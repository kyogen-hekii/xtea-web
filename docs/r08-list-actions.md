# R08 — XF100 buttons and detail/link calls

## Source-backed criteria checklist

Implementation evidence, **not independent review or distributed-version verification**.
Source pin: XeadDriver `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34),
`src/xeadDriver/XF100.java`. Help owner: `driver/help/Function100.HTML` in
[inventory/sources.json](inventory/sources.json). The original help distribution is not
present in this worker checkout; no new 1.3.36 comparison was performed.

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
  `tests/e2e/r08-list-actions.spec.ts` covers configured ADD/CALL/LINKED/EXIT, keyboard,
  cancellation, commit/relist, interactive reload, no LINKED reread/message replacement,
  explicit OUTPUT dependency and narrow viewport. Existing R06/R07 selection, filter and
  return-routing regressions are retained.

## Exact output dependency (criterion 1's allowed owning-output dependency)

**R32 — 一覧・単票のExcel出力 (P08)** owns XF100 OUTPUT and output-file return.
No shared output adapter exists in this revision. Source 1373–1375 calls
`getExcellBookURI()` and `session.browseFile(...)`; its workbook generation begins at
`XF100.java:1649` and must preserve selected display columns/order, captions, formats,
listing rows and workbook/file delivery. R08 exposes OUTPUT as a disabled configured
button with an R32 explanation and independently rejects forged OUTPUT requests.
It does not silently drop OUTPUT, substitute an unrelated export, or claim R32 implemented.
A future shared R32 adapter can replace this availability reason at the retained list action
boundary. Spreadsheet scripting (`S20`) is not a prerequisite for implementing R08's other actions.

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

## Verification record

Commit first, then `npm run gate -- --spec tests/e2e/r08-list-actions.spec.ts`.
The verdict is the commit-addressed `.scratch/gate/<sha-prefix>.json`, reported in the worker
handoff. Gate evidence is distinct from source interpretation and from a separate reviewer
report. Coordinator owns ledger promotion/integration; this change does not edit the ledger.
