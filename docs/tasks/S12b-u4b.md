# S12b U4b — switched aggregate editor and recovery

Base `2f68b392`; host switch stays opt-in. U4 baseline: 19 closed / 328 remaining of 347 assigned browser rows. No assigned unit CSV rows.

| Change | Consumer / risk | Evidence selection |
| --- | --- | --- |
| Enable W1f row additions and prompts only for a real switched offer; retain legacy and injected modes | Direct AggregateEditor / AggregateRowAdditions; exact frame, one attempt per action, unchanged detached intent and offer draft | C6 restored aggregate, held child-start switch, existing AggregateEditor race and runtime runner tests; new direct wire unit |
| Restore the owned child from the projected aggregate state without starting it | Runtime runner's existing presentation selection, aggregate renderer, detached recovery/confirmation, scoped read-only child metadata | C6 restart before and after restart; existing detached/launcher controls OFF |
| Rebaseline U4 rows on composed tip | Original browser fixtures and unchanged data/authority assertions | Exact remaining U4 CSV selectors; separate passes, host blockers and unrun rows |

## Wire and recovery

- Distinguish the switched standalone offer (`directWrite` plus an offered frame ID) from the injected OFF adapter (`directWrite` with no frame) and the retained parent. Only the switched offer sends the real frame and a separate aggregate attempt on `/aggregate/add`. A runtime child still uses the original detached intent/confirm admission. A projected child conflict remains a child checkpoint, not an unconfirmed dispatch requiring a new start.
- Render the existing projected `rowAddition.child`, refreshing its run-scoped metadata before displaying it. No start or prompt replay on mount. Preserve the original finish behavior for terminal recovery and read-only verification, and keep editing held while preview or finish fetches the latest offer revision. The Web client checks that this is still the same offered frame; revision refresh does not replace its local draft.

## Target browser findings

| Browser CSV title | Disposition |
| --- | --- |
| `restored runtime aggregate child start is guarded through switch` | Passed original held child-start, switch and retirement assertions. |
| `C6 restored aggregate and search-condition prompts use scoped frames (Web-created)` | The direct editor now reaches all 6 prompts, reload without replay, candidate cancellation and durable-count checks. The later **ordinary retained** candidate list still fails with `このワークスペース実行では使用できない操作です。`: `application-workspace-execution.ts` retained aggregate reply dispatcher lacks `aggregateAddition`. Owner U3 / retained host compatibility; do not reroute it to a standalone editor. |
| `C6 real server restart never replays a restored prompt (Web-created)` | The waiting child is visible on restore. Restart checks reach persisted count `1`, stale child 404, fresh frame and second child reply. The fixture's subsequent raw `finish` at `runtime-restored-prompts.spec.ts:501–505` lacks the exact frame/attempt pair, as do the later `list` and filter `finish`. Owner U6a / test-side flip: adapt those explicit requests in the spec (outside this unit's allowed files), not the API's authorization or a global test interceptor. |

## Verification

- Stage 1: no assigned unit CSV rows; 2 new targeted Web tests passed (3 not selected). Stage 2: containing file 5 ON / 5 OFF. Stage 3: 63 OFF / 4 consumer files. `--maxWorkers=2`; test transport simulates the server reply. Guard recorder reported 0 unit events.
- Stage 4: built before browser tests. Initial 3 focused: 1 pass / 2 follow-on failures. After fixing offer-revision refresh, a focused rerun completed the direct C6 sequence; the retained list remained unsupported. Full **assigned subset only**: **154 passed, 174 failed (6 timeouts), 0 skipped**, 328 exact selectors across 7 files, `--workers=1`. `npm run check` passed (17 warnings); no override or server change remains.
- Browser guard recorder: **10 ordinary-path hits**, none in the three primary targets: 3 `list dialog`, 2 `XF200 dialog`, 5 `XF310 dialog`. These belong to host bridges (U3); explicit unsupported replies can fail without emitting a guard event. Raw results: `.scratch/s12b-u4b/browser-remaining-results.json` and `browser-remaining.jsonl`.

## CSV disposition on composed tip

**154 newly closed; 0 reclassified; 174 remain.** Including U4's earlier 19: **173 / 347 closed**. Row numbers below are physical lines of the original `browser-classification.csv` (header = line 1), not spec source lines. Closure means the exact original title passed with its existing business and authority checks.

| Spec | Newly closed CSV lines | Remaining and next owner |
| --- | --- | --- |
| `aggregate-key-input` | 14, 16, 29, 31–33 | 16: U3 retained key/open/return, BR diagnostics, and retained ADD/CALL_TO_ADD. |
| `aggregate-numbering-delete` | — | 7: U3 retained candidate display, numbered CHECK and close-only DELETE veto. |
| `aggregate-review` | — | 7: U3 retained BC previews, BD veto and numbered UPDATE control. |
| `argument-contracts` | 50–51, 53, 55–58, 60–62, 65–68, 70–73, 75–77, 82–83, 85, 87–90, 92–94, 97–100, 102–105, 107–109, 112–113, 115–124, 126–128, 131–143, 145–147, 152–153, 155, 157–160, 162–164, 167–170, 172–175, 177–179, 182–183, 185–194, 196–198, 201–213, 215–217, 287–291, 305–306, 308 | 134: report/output/return-code parity (U3 / W1 report compatibility; public-flip oracle review only where already established by U1); 44 header DELETE rows stop before confirmation (U3 / retained-host and U6a wire triage); remaining retained record/list/SubList/aggregate actions and Map outcomes are U3. |
| `r12-record-crud` | — | 1: U3 retained record action refuses before field diagnostic. |
| `runtime-restored-prompts` | — | 4 (336–339): U3 retained candidate addition for both definition sources; U6a raw restart finish/list selectors for both. |
| `s12-runtime-admission` | 348–349, 351–363 | 5 (350, 373, 380–382): late logout does not return to runtime login (W6/U6a lifetime triage); image/help, nested child, DELETE veto and ordinary navigation need U3 host/retained compatibility triage. |
