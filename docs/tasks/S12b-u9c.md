# S12b U9c — retained action boundaries

Base `833a5b9a`. All selectors below refer to original CSV physical lines.

| Change | Consumer / invariant | Evidence |
| --- | --- | --- |
| Retained XF310 staged removal and close-only handling | Original row controls, CHECK/SAVE and header DELETE; don't consume a row before the intended gesture; preserve separately registered approval protocol | Browser 40–42, 47–48, 381; retained removal/check unit controls |
| Retained cancel / failure scope | XF200 CALL, XF100/XF300 read close and XF310 CALL_TO_ADD; preserve prior caller changes, receipts, and terminal diagnostics | Browser 309–311, 314–315; retained frame and header tests |
| Port-backed grouped numbering and checkbox admission | XF110 grouping uses the authorized Session borrow, monotonic counter outside pending DML, exact selection versions | Unit 44–49, 246–247; containing grouped/D13 files ON/OFF, workspace port and retained-frame consumers OFF |

## Boundaries

- The switched browser editor uses the existing staged grid and definition-button gestures. CHECK/SAVE and confirmed header DELETE interpret the staged draft under the retained owner. Declined or refused header DELETE restores the submitted draft; the close-only offer retains the marked row and ends on a recognized forbidden action without a second confirmation. The private approval presenter and its negative controls remain.
- An XF200 CALL action opens a coordinator scope around tentative child work and the ensuing reread. Cancel aborts that scope, not the Session transaction. Replacement epochs rebind the scope after real checkpoint/rewind boundaries, so an accepted receipt cannot be rolled back by cancel.
- XF100/XF300 no longer validate a scalar return code merely to display an open read dialog. Actual close still validates it and fails closed. The RV17 fixtures use named UPDATE so native construction does not return null before the original fault is exercised; the heap fixture disables automatic initial listing so the explicit query triggers the fault.
- XF110 grouped UPDATE resolves the group table from the authored definition and uses the registered numbering journal preflight/mirror boundary. It retains the six tests' original persisted business rows, audit and 99 follow-up rollback assertions. CSV 246–247 already pass with the retained checkbox admission on this integration base; no checkbox oracle or dispatch change was needed.

## Evidence

Gate marker verified before testing. Eight targeted ON passed; containing files ON and OFF: 19 each; OFF consumers: 297 across four files. The recorder saw no targeted/containing hits, and eight hits in OFF private negative controls (two `retained CHECK child`, six `Session TableOperator factory`). No ordinary-path or browser hits. Build and `npm run check` passed (17 warnings). Evidence in `.scratch/s12b-u9c/`.

| Inventory | Closed | Remaining |
| --- | --- | --- |
| Unit | 44–49, 246–247 | — |
| Browser | 40–42, 309–311, 315, 381 | 47–48, 314 |

Browser batches: 3 passed / 8 failed, then 5 passed / 3 failed. The remaining exact browser rerun awaited the S12c discovery slot. For 47–48 the first pass failed at the pending-delete mark; the second retained it and failed because the definition button opened the private approval instead of the staged confirmation. The switched dialog now selects the staged presenter. For 314 the original fixture exited early on a native-null SQL constructor, and the named write then reached heap exhaustion too early during automatic listing; the final fixture starts without initial listing to test `/query` as originally asserted. These changes are not counted until the original assertions pass. No reclassifications.
