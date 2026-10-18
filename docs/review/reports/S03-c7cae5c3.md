# S03 — XF290 field values and shared numeric input

- Reviewed: `c7cae5c319fc6691777bb890c440b6870345af8e` against `ed9d925`.
- Worktree: `s03-1016b1`; worker `01a1500c-7050-719a-b322-270b253d70ba`; escalation `01a1503d-a408-71fe-a0af-73dac887e001`.
- Independent reviewer: `01a15023-9ef8-77b1-b2a7-64f9198a77bd`, round 5: no findings in available scalar/owner scope. Read-only source/code/submitted-log review; no reviewer test execution.
- Integration: `30ce399`; further reviewed primary-getter correction `728fad10b039`. See [batch report](batch1-728fad10.md).
- Candidate clean quick PASS: `.scratch/gate/c7cae5c319fc.json` (unit 3355 passed/1 skipped; E2E 46 passed).
- Integration clean full PASS: `.scratch/gate/728fad10b039.json` (unit 3541 passed/1 skipped; E2E 693 passed).

## Checklist (docs/tasks/S03.md)
1. Source API/type/lifetime/input grammar matrix: implemented for available scalar owners; `field-values-runtime.md`, `driver-numeric-input-reference.md`.
2. NULL/empty/typed conversion/raw storage separation: implemented and tested; native binary/S19 and numeric provenance/U17 remain blocked.
3. Direct/retained current-only XF290 oldValue, physical/virtual/reference initialization: implemented; XF390 R23 remains absent.
4. Wait/child/reload/cancel/retry and isolation: implemented for available owners.
5. Import/Web/renamed unit/browser/PDF evidence: implemented; report field/component/null-key tests and `report-field-values.spec.ts`, shared numeric/InputDialog regressions.
6. Evidence mapping and clean gate: complete; live-original GUI/Mac comparison unverified.

## Blocking findings resolved
- RV01–02: Decimal 7–9 support and all declared Fields of active references restored; NULL numeric field failure/output/rollback tested.
- RV03–04: component internal strings feed actual PDF; reference guard uses component NULL meaning, with INTEGER/FLOAT/required/composite controls.
- RV05–06: internal strings also feed primary/reference SQL keys; DIAL/ZIPNO exponential strings retain mandatory `.0`.
- RV07–08: separate numeric arguments from literal lowercase-e strings; shared Java numeric grammar handles suffix/hex/sign/ASCII whitespace/invalid/overflow/underflow. Getter, oldValue and PDF tests preserve raw storage.
- RV09: InputDialog's empty fallback limited to Decimal 0–6; 7–9 empty and setter-zero/invalid-uppercase-E behaviors separately tested.
- RV-INT-01: getter must not materialize all primary fields. Final integration removes broad primary activation and tests planner, SQL NULL unused field, actual PDF and browser. Prior fixes preserved.

Disposition: **partial**. Remaining implementation dependencies: XF390 R23; native BYTEA/BINARY/BLOB/object/file lifetime S19; native numeric boxing/provenance U17. I07 and XF290 are no longer blockers. No compatibility promotion. Local raw reports: `.orchestration/1016b1-s03-review{1,2,3,4,5}.md`.
