# S12f — Model and screen journeys

Base `d4ba206b`; public switch OFF. IDs below use the handoff's physical CSV order (header = 1). The named preview/accessibility/script-events cases next to IDs 162, 435 and 701 were also selected (163, 436, 702). All O01 authored/imported prerequisites ran in journey order.

| Change / risk | Consumer | Tests |
| --- | --- | --- |
| Preserve the accepted-row page and source offset independently on switched retained lists | XF100/XF110 Next, Previous, Read all, checkbox offers, frozen membership | `d13-review`, `d14-sparse`, `default-all-pagination`; `application-borrowed-main-list`, `application-list-lifecycle`, `application-cached-list-owner`, `FunctionPrompt-pagination` |
| Group O01 by first failed prerequisite rather than counting missing backup artifacts as defects | Authored and imported design → applied runtime → save → restore | `o01-model-journeys` ordered groups |
| Admit exact offered detail rows during a displayed paged read, without granting hidden/native pre-display actions | XF100 → XF200; accessible navigation, edit and committed row | `o08-accessibility` at desktop and narrow widths |
| Complete admitted mapped BC before routed exit, then discard the abandoned edit scope | XF310 CALL_TO_ADD (child's earlier checkpoint must survive) | `call-lifetime` MENU/00, `application-row-addition`, `application-frame-transactions` |
| Install retained SubList call on the exact editable receiver, using shared Maps and protected apply | XF110 SubList child, answer/recovery without falling into XF000's unrelated receiver check | `instance-state`, `application-borrowed-main-list` |
| Compare the applied definition pointer and bytes, not irrelevant draft history, in workspace validation | Concurrent draft save then close old retained list; applied changes must still conflict | `sqlite-session-workspace`, desktop/narrow `runtime` |

## Row disposition

| Physical IDs | Result and first baseline failure (if any) |
| --- | --- |
| 420–435 | **Closed.** All 36 O01 executions passed on baseline and post-fix builds. This includes all 16 matching ordered journey rows, prerequisites and start-policy controls. The stopped handoff's missing registration/search/restore prerequisites did not reproduce on `d4ba206b`; no O01 assertion or fixture was changed. |
| 63 | **Closed.** `/reply` returned completed before the expected mapped BC wait. `XF310.java:2368–2424` calls `returnTo` and then still runs mapped-row setup for returned 00/10. Process that on the existing edit borrow before routing the host close. Earlier committed prefix survives; option reply and abandoned draft assertions unchanged. |
| 156, 158–159 | **Closed.** A numbered local page reset the source read (100 scanned→50); the other two incorrectly found key 40 in the frozen payload after AR deleted it. Freeze ordered keys; read their payload on the current admitted view, sharing D13 behavior with the cached list and retaining the native/private Relation fixture. |
| 161 | **Closed.** Sparse XF110 used the source cursor (500) as the visible offset and returned only the last of ten accepted rows. |
| 162 | **Closed.** Next retained offset 0, leaving Previous disabled. Preserve the accepted-row window and navigate cached pages without rescanning. |
| 343 | **Closed.** SubList called the captured XF000 method on its distinct receiver after resuming the input. `XF110_SubList.java:534–541,937–938,969–970` describes the distinct receiver and shared Maps. Install only its correctly bound child call, not an exemption from receiver validation. |
| 437, 441 | **Closed.** Detail pick in a displayed partial XF100 page returned 422 because the host still considered it pre-display. The same current-offer/revision check now admits that row and the transitioned XF200 save. |
| 700–701 | **Closed.** Saving a draft did not change the applied application, but an ordinary XF100 close falsely conflicted with draft metadata and blocked maintenance. Validation still fences actual applied pointer/content, schema and business conflicts. |
| 163, 436, 702 | **Additional named controls passed.** Definition preview, O08 named input/error/status and script-events editor. |

Shared modules touched outside the list region: retained XF310 call handling in `application-execution.ts`, the SubList bootstrap in `application-rule-execution.ts` / `application-script-environment.ts`, and applied metadata validation in `sqlite-workspace-image.ts`. No assertion was changed; no runtime grant, guard or switch-OFF path was removed.

## Verification

Logs and exact JSON under `.orchestration/s12f-journeys/`. **27 assigned physical IDs closed; none remaining or reassigned.** Baseline: 3/14 screens and 36/36 ordered O01. After the fixes: 14/14 screens and 36/36 ordered O01 on port 4441 (`--workers=1`, shared directory claims released after each run). Fresh builds also rechecked the protected SubList call (1/1) and all three CALL_TO_ADD MENU outcomes (3/3). No ordinary-path guard hits in the unit or browser checks; the broad OFF impact experiment recorded four deliberate private negative controls (two retained CHECK-child refusals and two unregistered Session factory refusals).

| Step | Result |
| --- | --- |
| Focused ON | 5 unit cases passed: accepted-row paging with and without a sparse filter, single-row deleted-offer refusal, draft-only edit and changed applied definition. |
| Containing unit files | 111 ON and 111 OFF across list continuation, borrowed main list and SQLite Session workspace. |
| Direct consumers OFF | 95 passed across list lifecycle, cached-list owner, HTTP pagination, row addition and `FunctionPrompt` pagination. Supplemental `application-frame-transactions` exposed 22 failures in the 5a private record matrix; head and `d4ba206b` report the same 22 test names (`r2-impact.log` / `impact-5a-base.log`). They are outside the assigned journeys and unchanged. |
| Static | `npm run check` passed (0 errors, 19 warnings); `git diff --check` passed, local force override removed. |

## Fix round

| Finding | Fix | Tests | Result |
| --- | --- | --- | --- |
| RV-02 | Keep the full loaded list on the exact retained step, separate from its display slice. Clear it on step change; the workbook uses the existing pure projection, not a new read/borrow. | XF100 and XF110 each compare workbook keys in order from page 2 (100 loaded, 50 displayed) and after read-all (120 loaded, 50 displayed); verify no read request, step change, or new commit at export. | Fixed; both passed ON and OFF. |
| Tests P1-4 | With the effective workspace logout protocol, stage a distinct row in a completed execution on another tab of the same login. End settles that pending row; abandoning the waiting root preserves only its committed row 1, not rows 2/3 (`Session.java:2553–2567`). | Grant/logout/reset waiting-run matrix, pre-End physical emptiness of the distinct table and post-End exact row 4; unchanged stale reply/query/start refusals. | Fixed; all three passed ON and OFF. |
| Tests P1-5 | Credit only the successful exact root response if it carries the expected initial selection and keys 1–50. If it does not carry a page, retain the query requirement. The native pre-display read is at `XF100.java:433–469`. | Initial/read-more/refresh request counts, no new start or query on reload, and unchanged final rule-side counters. | Fixed; passed ON and OFF. |

Evidence under `.orchestration/s12f-journeys/review-*`. Focused forced ON: 6/6. Containing browser files: 56/56 OFF; 55/56 initially ON (unrelated XF200 workbook test hit the rule time limit after export), then 3/3 in a scoped ON rerun of that case and the two paged workbook regressions. Direct consumers OFF (`application-excel-output`, `application-list-continuation`, `auth-evidence`): 154 passed, six failed; all six exact failures reproduced on untouched `153fd473` (five auth/checkpoint cases and the existing retained image export case). No ordinary-path guard hits. `npm run check` and `git diff --check` passed with the local override removed.
