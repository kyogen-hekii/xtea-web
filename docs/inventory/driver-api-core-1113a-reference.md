# W12: original core, live fields and retained dynamic APIs

Research evidence only; no product change or feature promotion. Raw capture: `driver-api-core-1113a-reference.json`. Driver distribution1.3.36 and compiled pin1.3.34 (`6c077773`) use approved **Temurin8u512-b09**, not the original Oracle runtime. Original JAR/source/runtime hashes, argv, exact committed input XML and unchanged-original checks are in the envelope.

Final producer **c36c3d5a** was committed before capture. Immutable probe snapshot: `tests/fixtures/reference-probe/10f943b76f89d42f8b87f9fbdaa8c7abd22d459d8a79a2ebed65f99361f0e466.java`. Earlier setup corrections are committed separately: missing NodeList import, actual nested StackOverflowError outcome handling, Derby precision31 for the declared32 metadata with small exact seeds only, exception qualification, and uppercase Evaluator lookup identifiers. These were fixture triage, not compatibility findings. A superseded capture without the deepest cancellation entry guard stays in ignored scratch.

RV06: the shared provenance guard now verifies every recorded input asset. Captured XML is byte-pinned at `tests/fixtures/reference-probe/8f0f60f68d1281c6bb235fb1041d1ca28d7c67122fd15a9693e4aa40c87166b9.xml`; both Web fixture routes consume and hash-check those captured bytes, not later producer XML. Envelope/catalog hashes changed; original business payload/probe/runtime data did not. Ordinary shared-guard mutation tests cover both XML inputs, missing/stale bytes, malformed/missing/conflicting manifests and snapshots.

## Actual paths and adapters

- Actual full original Operator insert/select/execute/next/reset, Evaluator CHECK/create/read/value/old/change/warning/update, function variant, Session rate/tax/classification/date/numbering and XF000 caller normal/failure/cancel/rollback. This runs the earlier API prefix, unlike W10's explicitly staged post-operation rows.
- Same captured scripts and tables are saved/applied through both Web definition routes. Native requires `var session=instance.getSession();`; Web reserves global session. Only that declared binding prologue is removed by the fixture adapter; no rule/event/count/value/SQL reducer is copied.
- Native schema metadata precision32 is retained; synthetic Derby DDL caps physical DECIMAL precision31 for these small exact values. This does not certify32-digit Derby DDL or arbitrary precision values.
- Actual widget constructors and public getters/setters supply field controls. The Web generic RuleExecution facade operates the same retained field proxy. This is not full screen/GUI admission. Deliberately invalid field presentation is observed with collection validation disabled only for that inspection.
- Actual XF100/XF200 evalScript/executeScript and variants run on retained native owner/engine/bindings. Separate complex-object cases prove getter strict identity with the stored object, later-script mutation/count2 and retained identity, not merely equal serialized values. Web uses the same production RuleExecution consumer as the existing dynamic-state selector. Empty-message cancellation is actual, not a dismissed modal. The deepest `CANCEL_ENTERED` marker must be seen independently of every inverted alarm. Native GUI/close completion is not claimed.
- Actual clear retains A then B predicates. A populated Web A/B dataset selects0 without writes. Historical CHAR8 predicate literals are decoded according to that declared type; fresh VARCHAR20 literals are exact. SQL byte spelling is deliberately not cross-engine equality.

Sources: `XFFieldScriptable.java:47–63`; `XFTableEvaluator.java:441–679,982–1032,1407–1412,1645–1669`; `XFTableOperator.java:630–702,1045–1067`; `XF100.java:2268–2300`; `XF200.java:2101–2145`; configured Session APIs cited in the scalar companion. Original methods, not reimplemented algorithms, are the oracle.

## FIX-1113b disposition (after capture)

11/12/13/15 are repaired with ordinary two-route captured-outcome assertions. Candidate semantics now target distribution1.3.36, not the pinned retention contract (W01 version map).14 is now a deliberate D19(a) product difference under [ADR 0009](../adr/0009-original-defects-and-resource-limits.md): ordinary Web completion/COUNT2/RETRIED assertions retain independent native StackOverflowError checks. It remains matrix `diff`, not a native match. The capture and all provenance/payload bytes remain untouched. Details and regression evidence: [FIX-1113b](../tasks/FIX-1113b.md). The table below records the original finding, not a current product verdict.

## Measured projections and differences

The two native versions agree on core/dynamic results but preserve the real field-candidate release delta. Core projection: inserted1/selected1/reset operator/CHECK0/create1/old before/changed true/warning notice/update1/variant after/system changed; Tax79/Rate1.5/Code Active/leap2028-02-29/numberQ001. Normal durable E/O rows and counters match; failure/cancel/explicit rollback remove ordinary rows while independent controls remain. These are finite method/caller projections, not all application/UI ownership.

| Finding | Exact captured outcome versus Web |
| --- | --- |
| **O09-1113A-11** | Distribution candidate replacement resets oldValue to empty and getter list to null; pin/Web retain before and supplied list. Distribution null-list clear throws NullPointerException while pin/Web complete. Separate oldValue/list/clear alarms, with full pin/value/change/control/message controls. Throw versus normal completion is not merely error wording. |
| **O09-1113A-12** | Actual Nashorn overloaded `field.setError(false)` leaves warning notice; Web Boolean API clears it. Direct Java Boolean overload clears both messages, so this is explicitly a script-binding/overload boundary, not misdescribed Java method logic. Coordinator must disposition it; no automatic D16 waiver. |
| **O09-1113A-13** | Native Session attributes BC2/AC1/BU1/AU1 reflect CHECK plus writes and survive caller failure/cancel/rollback; Web speculative CHECK drops its BC and caller rollback removes later attributes. Full ordinary data/control outcomes are independently compared. |
| **O09-1113A-14** | Native retained XF100 nested Internal Script cache reaches actual StackOverflowError on later cached/retried steps; Web completes. Completion, not stack/error text, differs. Native engine-boundary disposition is coordinator-owned. |
| **O09-1113A-15** | Native empty nested cancel continues the body and leaves three true after markers; Web errors/unwinds and omits them (this branch's empty-message bridge currently exposes undefined dispose). Deepest entry is separately proven. No assumption of successful Web cancellation or post-dialog native completion. |

Readers: `application-o09-api-core.test.ts`, `o09-api-core.ts`. Historical field states are explicitly read, with exact fresh/historical native payload equality; old clear SQL is actually consumed. Historical unknown commands/provenance remain unknown. Passing `test.fails` statuses are differences, never native matches.

42 fresh raw pointers include field/dynamic/core/clear observations and scope annotations. Missing physical DOUBLE/DECIMAL/NULL column and numeric-provenance classifications remain explicit engineering work in `docs/tasks/O09.md`; no blanket boxing/NULL/rounding exemption.
