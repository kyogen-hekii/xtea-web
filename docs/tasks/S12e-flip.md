# S12e — Area C: Flip, startup/U2, discovery

Base: `b35ea779dc2aa3fdd29a459c11efab215a6addba` (`origin/task/s12b-compose`). Branch: `devin/s12e-flip`. Public `sessionWorkspaceRootsEnabled` remains OFF; the force-host override is local-only and must be removed before commit.

## Inventory reconciliation

The S12c CSV has 766 data rows, including 517 `Flip`, 10 `U2`, and one `W7` row (528 target rows). S12d T1 reports **173 closed / 67 remaining or unverified / 288 deferred**, with **46 unobserved Flip** rows. Rejoining its accessible row lists and prior targeted row dispositions to the physical CSV IDs yields **173 closed / 280 explicitly deferred / 75 residual candidates**: 31 rows have prior observed/open evidence and 44 are not named in the accessible observed-row tables. This differs from the T1 summary by **8 residual rows and 2 unobserved rows**. The raw artifacts referenced at `.orchestration/s12d-t1-flip/` are absent from the accessible worktree, so the discrepancy is preserved rather than guessed away.

### Residual candidate ledger (physical CSV row IDs)

| Status in accessible row evidence | Owner | Physical CSV row IDs | Count |
| --- | --- | --- | ---: |
| Previously observed/open; rerun and classify | Flip, except rows 12 and 760 | 6, 151, 152, 155, 218, 219, 232, 238, 282, 283, 405, 406, 407, 408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 419, 553, 554, 555, 562 | 29 |
| Previously observed/open; W7, outside Area C | W7 | 12 | 1 |
| Previously observed/open; explicit U2 contract recheck | U2 | 760 | 1 |
| No observed-row entry in accessible T1 tables; discovery rerun required | Flip | 367, 368, 369, 370, 371, 372, 373, 374, 668, 669, 670, 671, 675, 676, 677, 678, 679, 680, 681, 682, 683, 684, 685, 686, 687, 688, 689, 690, 693, 694, 695, 697, 698, 699, 702, 709, 710, 711, 715, 752, 753, 754, 755, 756 | 44 |

The working Area C set is the 73 Flip candidates above plus the eight explicitly assigned U2 rechecks `449, 716, 719, 720, 721, 759, 760, 761` (**81 rows**). These U2 rows remain assigned even where earlier targeted evidence exists because the handoff requires current rechecks. Row 12 remains W7-owned and is not included in Area C closure counts. Row 232's recorded first failure is missing `X-Xtea-Record-Attempt` on fixture writes; migrate setup and preserve downstream assertions.

| Explicit U2 row | Prior disposition / required evidence |
| ---: | --- |
| 449 | Stale cursor returns 409 after cancel; rerun the post-composition cancel/list journey. |
| 716 | Browser recertification after SQL context refresh; earlier failure was missing SQL dependency preflight. |
| 719 | Read-only CONTROL outcome; earlier managed directory lookup failed. |
| 720 | Applied snapshot outcome; earlier visible-result journey failed and requires recertification. |
| 721 | Read-only history outcome; earlier managed directory lookup failed. |
| 759 | Public construction exception; earlier behavior returned native null. |
| 760 | Source decision below; committed seed and mode-aware fixture are in place. ON's source-specific assertions pass, but the case still fails at the downstream audit-fault control; OFF passes. |
| 761 | Browser retest; earlier run missed the written row. |

### Current per-row disposition

| Disposition | Rows | Count |
| --- | --- | ---: |
| Closed in this handoff | None | 0 |
| Still failing; Area C owns the switch-specific browser failure | U2 760: `hostFault` expected `audit unavailable` but received `not authorized` after the row's primary-key/replay/reply assertions; final physical-data assertions are not reached in ON mode. The same failure occurred with the earlier direct-read fixture variant; root cause is unverified. | 1 |
| Pending current rerun | Flip 6, 151, 152, 155, 218, 219, 232, 238, 282, 283, 405–419, 553–555, 562, 367–374, 668–671, 675–690, 693–695, 697–699, 702, 709–711, 715, 752–756; U2 449, 716, 719, 720, 721, 759, 761 | 80 |
| Outside Area C (W7-owned) | 12 (not part of this area's 81-row set) | 0 |

Row 232 remains pending; its previously recorded first fixture failure was missing `X-Xtea-Record-Attempt` on fixture writes. No row besides 760 was rerun in this handoff.

## Row 760 source decision

The pinned original Driver source settles the oracle: Session SQL uses a separate auto-commit connection and must not rely on the owner's uncommitted row. In `Session.java`, lines 695–704 describe/create the manual-commit and separate auto-commit connections; lines 3759–3772 pass `true` in both Session `createTableOperator` overloads. In `XFTableOperator.java`, lines 669–696 select the auto-commit Session connection for the main database and execute SQL on that selected connection. JavaDB's default isolation is documented as `TRANSACTION_READ_COMMITTED` at `Session.java:695–697`.

Pinned source: [Session.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/Session.java) and [XFTableOperator.java](https://github.com/xead/XeadDriver/blob/6c077773b74c6d7dbcc253835cf8d347e4ffb1ef/src/xeadDriver/XFTableOperator.java). This is not an open source question. Row 760 now seeds ID 1 through a separate committed XF000 run before the scenario, so its Session SQL duplicate rejection no longer depends on seeing an owner's uncommitted row. In ON mode, the independent Session write follows the owner commit to preserve its receipt without invalidating the waiting owner's checkpoint; OFF mode preserves the legacy write-before-commit order.

## Change → consumer → test

| Change | Consumer / invariant | Test |
| --- | --- | --- |
| Row 760: seed ID 1 in a separate committed XF000 run before the reply scenario; in ON mode commit owner work before the independent Session write, while OFF keeps its original order | `ApplicationSessionWorkspaces.register` supplies `createIndependentOperators`; the Session lane reads committed state and publishes its own receipt without relying on visibility of an owner's uncommitted row | `tests/e2e/table-operator-reads.spec.ts`, `public TableOperator continues after raw and replay rejections across start and reply`; existing W4 coverage in `packages/storage/src/application-table-operator.test.ts` |

## Staged evidence

| Step | Required scope | Result |
| --- | --- | --- |
| 1 | Focused failing case, switch ON | Final committed-seed variant: 0/1 passed; row-specific wait, duplicate/replay, and reply assertions passed before the existing `hostFault` assertion failed (`audit unavailable` expected, `not authorized` received), with 0 guard events. |
| 2 | Containing test file, ON and OFF | Final committed-seed ON: 3/4 passed; the row 760 case reaches the later `hostFault` failure (`audit unavailable` expected, `not authorized` received), 0 guard events. Final OFF: 4/4 passed, 0 guard events. The test fixture preserves the legacy Session-write-before-commit order with the override absent. |
| 3 | Directly affected consumers, OFF | `npx vitest run packages/storage/src/application-table-operator.test.ts packages/storage/src/sqlite-session-workspace.test.ts`: 2 files / 65 tests passed; 0 guard events. |
| 4 | `npm run build`, then selected Playwright cases with `--workers=1` | `npm run build` passed before test-only edits; build inputs did not change afterward. The containing Playwright file (workers=1) is the selected browser case: ON 3/4 with the row 760 `hostFault` failure, OFF 4/4; 0 guard events in both. These runs were reused from Step 2 because no effective browser/build input changed afterward. |
| Final | `npm run check` | Passed, exit 0: `Found 0 errors and 17 warnings in 1566 files (306ms, 8 threads)`. |

Ordinary-path guard hits: 0 across all runs. Per-row dispositions above distinguish the one still-failing row from the 80 pending rows; no row is closed from aggregate totals alone.

Initial baseline run after the user restored the lockfile-aligned dependency tree: `npm run build` passed on Node `v24.22.2`. The first focused ON Playwright attempt could not launch because Chromium was absent; after installing the Playwright Chromium browser, the original row 760 case reached the switched host and failed at `waiting.logs`: expected `primary-key`, received `[]`. A committed-seed attempt with the independent Session write before owner commit returned 409 `Not committed; pending work retained`; the final fixture puts that write after the owner commit only in ON mode and preserves the original write-before-commit ordering in OFF mode. The direct-read and committed-seed variants both reached the downstream host-fault control in ON mode but returned `not authorized` instead of the expected `audit unavailable`; that failure's cause is not established. The Playwright recorder showed no guard events.

## First group status

The committed-seed fixture's ON-mode primary-key/replay, result, and reply assertions pass, but the case then fails at the later audit-fault control with `not authorized` before reaching its final physical-data assertions. The full containing file passes 4/4 with the switch OFF, including final data and audit-fault checks. Direct consumers pass 65/65 OFF. `npm run check` passes with 0 errors and 17 warnings. The temporary mode-aware test ordering preserves OFF behavior. This checkpoint preserves the row as open for follow-up diagnosis.
