# W10 — independent native system variants (1113a)

[Capture](driver-system-variants-1113a-reference.json), [task](../tasks/O09.md), [existing contract](../session-runtime.md#s14-システム変数の読取更新).

Final producer **40250c55**, snapshot `a2bc66eec67508bf76a2a625bf1e7d7556c5e91efeab86749bcc6f8f1687d3fd.java`, committed before capture. Installed Driver1.3.36 / pinned1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, approved full-path **Temurin8u512-b09**, not Oracle. Exact argv/subprocesses/probe/runtime/JAR/source hashes and unchanged originals retained. Original/pin outcome/boundary payloads agree. No product/user DB, downloads, PATH/JAVA_HOME changes, desktop or daily Java dependency.

## Four existing selectors and explicit projection

`/binary/systemVariantOutcomes/0..4` and pinned are normal, failure, cancel, explicit rollback companion and conflict. Source **Session.java:2095–2174**, setter auto-commit2152–2174; Operator671–680. Configured synthetic CHAR(40/200) VariantsTable has MARK/Marker/STRING/before/counter0. Actual Session read/set/read changes it to changed/counter1, independently of the caller.

Native actual XF000 execute/script/commit/rollback/empty-message cancel/failure close runs. Unsafe bypasses constructors/login; CoreSession log sink and CoreFunction modal exception presentation are injected, preserving the native rollback/error-close sequence. Exact original log publications remain in subprocess stdout; comparison logs normalize only the audited line-end clock suffix. Native script accesses the public Session via `instance.getSession()` because this XF000 binding is not Web's global `session` alias; called methods/values are unchanged.

**Pending-row stage boundary:** native caller SQL stages O/operator/1/counter0 and E/after/2/counter1, the same ordinary post-operation data produced by the existing Web `core-*` selectors. This does not execute or certify their preceding Operator/Evaluator/field/event program; W12 owns those API projections. The native/Web comparison here is narrowly the causal S14 effect on that pending state, control rows and durability. It is not a rewritten production rule or a full G01 oracle.

- Normal: control changed/counter1 and both ordinary rows survive explicit caller commit.
- Failure and cancel: actual native throw or cancel(empty) rolls back ordinary tail; control changed/counter1 survives. Native XF000 code99 versus Web failed/cancelled adapter status is **not** a code-equality claim.
- Explicit rollback companion: control survives while caller rows disappear; Web executes the actual core-selector operation prefix then `instance.rollback()`.
- Conflict: real native Evaluator retains MARK/before/counter0 across independent Session update to winner/counter1. Fixture explicitly releases read locks while retaining that loaded Evaluator, as the record-fetch boundary commits its read. Stale update returns0 and does not overwrite winner. Web retains its real form/revision, independent update wins, stale save is refused, winner/counter remains. This compares refusal/data effects across those source-equivalent loaded-record boundaries, not native0 versus a Web transport exception as identical API signatures.

The four comparisons are asserted **inside the existing exact `core-normal/failure/cancel/conflict` tests on both definition routes**. Existing Web audit/history/session/number journal/recovery/replay checks remain intact and separate: those mechanisms do not have invented Derby counterparts. Fixed-width CHAR padding only is projected away; NULL and meaningful numeric values are not coerced. Numeric counters compare exact integer lexemes.

## Finite getters/insertion/configuration boundaries

`/systemVariantBoundaries/0..8`: typed (string12/integer12/float1.5), missing ID (empty/0/0), long insertion, short insertion, malformed integer, malformed float, wrong type, unknown configured table metadata, and missing physical table with valid metadata. Real getters/setter/JDBC execute; no fallback is hand-returned by the probe.

Long ID ABCDEFGHIJKL inserts TXNAME ABCDEFGHIJ, STRING, created, counter0 on both engines. Short NEW reaches native substring(0,10) failure **before INSERT** and then the real inline modal throws HeadlessException. Malformed/wrong-type and unknown-metadata getters similarly reach real headless modal boundaries. **Their post-dialog default returns/GUI continuation are unverified**, not measured0 and not D16 error-text waivers. Malformed/wrong-type ordinary read-only data effects are compared; the unknown-metadata case remains two raw unread pointers. No missing Java/material hold is alleged.

RV07 corrects the Web malformed-float consumer: its captured `calls.float` now selects `getSystemVariantFloat('COUNT')`, never an implicit Integer default. Ordinary generated-script checks inspect the actual authored and imported definitions; unrecorded getter substitutions fail closed. Fresh runtime controls separately require visible failure and unchanged rows. The earlier Integer execution did not evidence this Float call; no native capture was altered and no post-modal return is inferred.

Missing-physical is different: metadata still names the correct table, but the fixture temporarily renames that physical table away. Real Operator swallows its SQL exception, `next()` is false, and actual getters deliver empty/0/0 without a modal. Each engine's fixture restores the temporarily renamed table after execution so complete preserved rows can be inspected; restoration is setup/cleanup, not an API effect.

### FIX-1113b disposition (after capture)

09 now refuses absent short IDs visibly before independent insertion; existing short IDs remain updateable.10's configured-metadata/missing-physical-table getters now return the captured empty/0/0 defaults without catching unrelated policy or terminal failures. Both routes use ordinary assertions. Original captures/probes/artifacts and the unmeasured metadata/modal continuations are unchanged. [Task/evidence](../tasks/FIX-1113b.md).

### New differences at capture time (historical)

- **O09-1113A-09:** native short-ID NEW creates **no row**, Web safely inserts it. Existing S14 documentation acknowledges this safety extension; it is still an explicit native data-effect difference, not a silently granted D16 waiver. Alarm compares actual rows only, not unmeasured native post-modal continuation.
- **O09-1113A-10:** with valid metadata but absent physical VariantsTable, native String/Integer/Float return actual empty/0/0, whereas Web fails explicitly. Existing documentation describes safer diagnostics; compatibility disposition/fix remains coordinator-owned. These measured returns must not be confused with the unmeasured malformed-value post-modal returns.

Eight desired-native inverted statuses:09×two routes,10×three getters×two routes. Ordinary setup/no-write/native-data controls are separate. Eighteen matrix scopes:14 ordinary data/value scopes and four explicit differences; full capture28 pointers includes two still-unread unknown-metadata continuations. Scope matches are not whole-method completeness.

## Verification and limits

**151 passing statuses /6 complete suites**, zero failed/skipped: new S14 boundary31 (eight inverted), existing core8, matrix57, options21, existing variants11 and recovery23 (`.scratch/o09-native/1113a-w10-verified.json`). `1113a-w10-tsc.log` and `1113a-w10-check.log` exit0; six existing upstream warnings. MaxWorkers2 / no-install. Initial unbound native `session` alias was detected before qualifications, retained scratch-only and replaced with public getSession; intended control/value/counter/caller/return guards now abort capture if the required outcome was not reached. No failed setup is a finding.

This delivers the four S14 outcome projections and explicit rollback/getter/insertion companions, not every malformed GUI continuation, all field/scalar APIs, Windows/Mac crash equivalence, whole G01, W11/W12 or M1 completion. No capability/progress promotion, gate, browser/build, recursive delegation, deployment/push or independent-review claim.
