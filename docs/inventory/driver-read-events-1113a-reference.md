# W02 — original XF100/XF110 row/reference/Hold slice (1113a)

[Capture](driver-read-events-1113a-reference.json), [version map](o09-version-closure-map.md), [matrix](o09-comparisons.md), [task](../tasks/O09.md).

Final producer **e98f8eee**, committed before capture; immutable snapshot `35b3d84bef14447fe2da3e42774c684d154c3417eb58ab10a1181b01403b0639.java`. Distribution Driver **1.3.36** and compiled pinned **1.3.34**, `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`, ran under approved full-path **Temurin8u512-b09**. Exact invocation/subprocess argv, executable/release/JAR/source hashes, authored XML and unchanged original files are retained. No user DB, download/install, PATH/JAVA_HOME change, desktop or daily Java dependency.

## Actual original paths and boundaries

- `XF100.selectRowsAndList`, source985–1231: real primary-table SQL and reference SQL, `XF100_Column` constructors/JDBC hydration, actual script selection/evaluation, used optional reference, real RowNumber/column maps. Source row phases1017–1073; constructors4906+; PrimaryTable5492+, scripts5933+; ReferTable5972+.
- `XF110.selectRowsAndList`, source916–1167: same main-row boundaries through actual XF110 classes; row phases948–1001, columns4552+, PrimaryTable5143+, references5644+.
- Nonempty selected XF110 main RowNumbers feed actual `XF110_SubList.selectDetailRecordsAndSetupTableRows`1229–1315 and `fetchDetailReferRecords`1104–1155, real DetailTable/ReferTable/DetailColumn constructors and JDBC hydration, editor row objects and original evalScript. Selected keys come from the just-executed original main list, not an injected query result.
- Native `XFScript`, `XFUtility.java:6892–6943`, selects declared events/phase and excludes `Hold=T`. Releasing the same declaration to `Hold=F` produces the extra marker through the actual selector, not a probe-held branch.

Unsafe bypasses top-level constructors/login; session metadata, empty filters, used-reference activation, initial listing call, Swing table/header/editor state and script bindings are initialized explicitly. Cursor/visibility/messages are presentation-only overrides. Native main/sublist event loops, SQL, JDBC values, field getters/setters, selector/Hold and row-selection answer are **not** overridden or copied. Setup/ScriptException aborts capture, never becomes a compatibility outcome. Original reference activation is an entry precondition for the explicitly used LOOK.LABEL column; it does not prove the full definition-admission dependency analysis.

No GUI filter predicate/read-block dialog, AS, close/cancel policy, mutations, missing primary, reentry, every field type/reference shape or full-owner equivalence is claimed. Empty Web list proves rowset equality only; its internal variant is not independently exposed, so absence of callbacks on an empty Web list is not separately certified.

## Finite inputs and comparisons

Each owner runs five cases: `hit-held`, `miss-held`, `multiple-held` (hit/miss/repeated hit), `empty-held`, `hit-released`. `/binary/rowReferenceLogs/0..4` are XF100, `5..9` XF110; pinned pointers correspond exactly. Ten cases per version /20 raw pointers. READ_ROWS has INTEGER ID/LOOK_ID, VARCHAR LABEL and virtual TRACE; READ_LOOKUP has ID1/reference, missing key99 has no row. Input rows and complete READ_ROWS before/after values are recorded. Trace scripts use the same public `instance.getVariant/setVariant` and bound field APIs in both engines; they read ID and LOOK_LABEL.value at every stage and retain cumulative prefixes in the virtual TRACE column.

Native and pinned payloads agree exactly. Saved/applied authored and imported definitions use the captured XML's same business rule text and metadata; authored definitions remove import source-tree identity and persist the canonical model, imported definitions retain provenance. A separate setup-only XF000 seeds the captured inputs through generic TableOperator. Web APIs actually query XF100, query/select XF110 and press its defined NEXT into selected edit rows; no SQL/rule/phase algorithm is copied into the reader.

Ordinary controls compare main per-row `BR → AR/BR() → AR/BR(LOOK) → AR/AR(LOOK)` on hit only `→ AR/AR()`, initialized BR ID0, optional-reference miss reset, repeated hit after miss, exact bound script values, primary/virtual rows and declared Hold suppression/release. XF110 selected detail adds `BU/BR() → AR/BR() → AR/BR(LOOK) → AR/AR(LOOK)` on hit only `→ AR/AR() → BU/AR()`, sharing the owner's variant prefix. Nonmissing raw aliases and full READ_ROWS data remain unchanged. Declared INTEGER IDs compare exact string lexemes; NULL is never coerced to zero or empty. Empty main rows do not fabricate an empty NEXT/sublist result.

## Finding O09-1113A-08

On missing optional references, native raw RowNumber column maps contain **empty string**, while Web main-row values and selected-detail values contain **null**. Exact script-visible strings, phase order and primary data agree. This is a newly measured XF100/XF110 manifestation related to **O09-1111A-14** (XF200 component/draft encoding), not evidence of a separate script/NULL/data-effect bug or an automatic D16 waiver. Representation/disposition remains pending.

Ordinary controls exclude only raw missing-reference encoding from their match scope and separately assert all nonmissing aliases. Twelve explicit expected-native `test.fails` statuses cover main miss/multi across both owners/routes and detail miss/multi across XF110 routes. Main/detail alarms are separate so a main failure cannot hide an unexecuted detail assertion. Matrix: **16 scopes =10 ordinary matching scopes +6 explicit encoding-difference scopes**, each covering both original versions and both Web routes. Inverted passing statuses remain differences, never parity passes.

## FIX-1113a disposition (2026-11-13)

**08 is representation-only, outside comparison**, matching the coordinator's
1111A-14 disposition. No product values are changed or coerced. The six raw
main/detail encoding scopes are removed from behavioral comparison and recorded
under matrix `nonComparisons`; four two-route non-comparison checks retain full
script-visible main/detail trace, primary/virtual values and DB invariance. Ten
ordinary owner/case comparisons still assert nonmissing aliases and public
behavior. This is not a NULL waiver or a newly claimed raw representation match.
Original JSON/results/provenance remain untouched. See [FIX-1113a](../tasks/FIX-1113a.md).

## Setup triage / continuation

Compilation caught the existing void reflection helper and an unqualified CompiledScript type; switched to real typed row/column getters and qualified the script-map type. Missing native main/sublist referElementList initialization initially prevented alias resolution; initialized actual DOM reference metadata before constructors, without overriding resolution. Added original NEXT metadata to admit the equivalent Web action. The first Web query call used the wrong ProjectStore signature; corrected it before any finding classification. These fixture errors are not compatibility findings. Earlier unpublished attempts remain scratch-only; this published capture and snapshot are unmodified.

This finishes the finite first W02 row/reference/Hold slice, not remaining XF200 DELETE/AD, XF300 header/tab reentry or XF310 mixed owner roles, GUI/filter/AS/close coverage. Those remain explicit in the version map and task record. No product fix, capability promotion, integration gate or independent-review claim.
