# S12i records

Base `103fcaa7`; public workspace host. Port 4442, one browser worker, only slot 2.

| Area | Consumers | Verification |
| --- | --- | --- |
| Applied definitions and setup | Application publication, editor CRUD/import and fixture seeding | application-apply, function-definition-editor, field-state |
| Listing, grouping and filters | XF100/XF110/XF300 retained pages, mapped filters and exact row offers | batch-grouping, d14-sparse, default-all-pagination, filter-history, initial-listing, header-key-input |
| Session lifetimes and concurrent updates | Tab ownership, record and aggregate writes, retained children/checkpoints | call-lifetime, concurrency-recovery, keyboard-controls, o01-generic-execution |
| Restored prompt exchanges and outputs | Aggregate field/selection prompts and XF110/XF290 | prompt-exchange, runtime-restored-prompts |

## Classification and evidence

- **XF110 precision refusal:** the switched Main presents the positioned D16(a) refusal as a validation alert (`ExecutionBatch.tsx`, `application-workspace-execution.ts`), not the pre-flip status. Both variants still require the exact position, refusal, selectable Main and unchanged records. `focus-4`: both passed.
- **Copied tabs and filter history:** FIX-1124b owner-close design §4 (Session-scoped workspace and borrow/wait) replaces the project-wide busy gate with independent tab Sessions. The copied-tab cases retain non-adoption, changed tab identity, expiry and foreign GET/reply/DELETE checks. The filter test now also proves that simultaneous lists preserve their independent A/B state. `focus-1`: all three passed.
- **XF100 initial listing:** `XF100.java:433–469` reads before display. Verify the exact inline three-key initial page and absence of an extra query, without changing the deferred/search/reload assertions. `focus-1`: passed.
- **D14:** `base-b` failed in XF100's seed script (`SEED0` interrupted) and XF300's test budget after its setup and two 500-row windows. Use a committed fixture transaction before creating any runtime Session; leave 1,203 scanned rows, all partial-window, accessibility, continuation and completion checks intact. `focus-4`: full containing D14 spec 3/3.
- **XF310 scalar values:** a Save can open a fresh aggregate in the original Session. Verify the saved rows from a separate committed observer (owner-close design §4). `focus-4`: passed. The forged-write case must send the real frame, attempt and offer revision so its 422 checks row controls rather than missing credentials.
- **XF390 editor fixture:** `focus-4` trace bodies show native Map99, zero commits, the malformed phrase diagnostic and no outputs on both variants. `S12f-reports.md` and `XF390.java:179–199,520–531` distinguish a caught native report error from transport failure. Require the exact diagnostic and no output.
- **R29 caller99:** `S12f-reports.md` preserves report artifacts published at a prior receipt. The new assertion requires exactly the committed report's PDF, matches its link and inspects its contents, alongside the unchanged caller-tail, two receipt and durable image assertions.
- **Header key retry:** the gate snapshot shows a still-active reply, not a wrong error. Wait for the reply to settle before asserting the retry diagnostic; keep the same key, reload, VM/Map and return checks.

- **Ordered O01 (four):** run the whole ordered spec so the actual UI/import and numbered seed prerequisites are present. The XF110 selected-set conflict closes the editor with a run-level alert after rollback (`XF110_SubList.java:1398–1410,1449–1459`). Require the closed editor and unchanged durable snapshot before explicitly starting again for CHECK and the remaining steps. The XF310 post-SAVE committed read uses an independent observer because SAVE reopens the aggregate in its original Session; PDF and Excel still use that same original runner. `o01-containing` 15/17 isolated the remaining presentation mismatch; final `o01-final` 17/17.

## Open cases

- **Application publication:** with a valid direct record attempt, the post-widening PUT raises SQLite authorization denied in `dispatchGeneratedWrite`. `FIX-1124d.md` explicitly disallows writes to tables with untracked trigger programs. The publication test expects that same PUT to fire the external audit trigger, so changing its positive oracle or broadening the workspace authorizer needs a decision. No trigger or audit assertion changed.
- **R22 (two):** pre-BC preview rejects the XF200 child at `#record`'s checkpoint admission. A local experiment moved that guard to write dispatch and proved a simple child cancel, but both original cases then failed in the parent continuation. The coordinated Evaluator's entry guard in `application-rule-execution.ts` still rejects the fixture's post-child `insert(false)` in the provisional BC scope. The experiment was reverted; keep receipts/rewind prohibition until this scope is resolved.
- **Optimistic direct update/delete:** fresh attempt IDs get past the original 422. The stale PUT then parks a real pending checkpoint. Reload is busy; explicit exact owner Session discard also returns 409 while the direct turn is parked. Need a supported settlement/discard flow or a coordinator-approved oracle. No change to this test.
- **Keyboard REMOVE_ROW (two):** the tests try to confirm a protected row before BD validation. The switched native action validates before confirmation (`XF310.java:2161–2198`, `S12d-t3.md`). Remaining interaction/focus and exact CHECK/SAVE audit expectations still need verification with separate veto and successful targets.
- **Prompt exchange:** `base-c` reproduced excess artifacts after the XF200 cancel in the RV-R28-06 variants and missing recoverable diagnostic in XF290 XF110 batch-field and cell variants. Not changed here.

## Runs

Fresh workspace builds passed. `base-a` 2 passed / 8 failed, `base-b` 3 / 9, `base-c` 0 / 12 (ordered O01 prerequisites not selected). `focus-1` 6 / 2; both restored prompt variants passed unchanged in `base-a`, `focus-1` and the containing run. `focus-4` 8 / 6 with the subsequently reverted R22 experiment present. `focused-final2` 4 / 1: R29, the two XF390 editor variants and header-key retry passed; fixture disposal in the forged-write case then needed an empty JSON body. `default-all-pagination` passed unchanged in `base-b`, `focus-4` and the containing run; the original gate had no settled list but no new product defect was reproduced.

`containing-final`: 76 passed / 1 failed across ten complete specs: batch grouping 15/15, concurrency recovery 4/5, D14 sparse 3/3, default-all pagination 1/1, field state 8/8, filter history 3/3, function definition editor 10/10, header key input 26/26, initial listing 2/2, restored prompts 4/4. The single failure is the unchanged optimistic direct-write case. With `o01-final`, full containing runs total 93/94 across eleven specs. The R29 targeted case also passed; full `call-lifetime`, `application-apply`, `keyboard-controls` and `prompt-exchange` were not completed. Direct consumers: 634/634 across six Vitest files, with four deliberate frame probes (retained CHECK child ×2, Session TableOperator factory ×2). No ordinary guard hits in completed browser runs. `npm run check` passed with 19 warnings. No whole suite, push or gate.
