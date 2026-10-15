# M11 — relationship existence and diagnostics

## Original evidence and version distinction

Read-only source: `../.orchestration/sources/XeadModeler/Modeler.java`, pinned Modeler **1.4.49**, commit [`68f1535b1c5dd80a327dfced37be401ecd3093c9`](https://github.com/xead/XeadModeler/blob/68f1535b1c5dd80a327dfced37be401ecd3093c9/src/xeadModeler/Modeler.java). The local file's SHA256 was checked against `docs/inventory/sources.json`: `7cbbefe8115b20e2ba13fcfdb21ef9c5ae596debf673b6afaf21ab6b20a3edef`.

| Source lines actually read | Meaning used |
| --- | --- |
| 16503–16529 | `ExistWhen1` describes terminal/Table1 existence, but its nullable-key test is **key2**. `ExistWhen2` describes terminal/Table2 existence, nullable-key test **key1**. Either nonempty text or nullable opposite key makes the terminal optional. |
| 16532–16565 | Native FAMILY tooltips only name keys; REFFER shows condition 1; SUBTYPE shows both. The Web label deliberately makes both terminal states explicit for all three types. |
| 25409–25431 | Key not-null means every member field has `NotNull="true"`; one nullable member suffices to make the opposite terminal optional. Missing/ambiguous endpoints in Web are reported unknown instead of using an arbitrary key. |
| 24382–24451; 28659–28670 | Key-page condition editor writes REFFER/1 and SUBTYPE/1,2. FAMILY displays the noneditable placeholder. Web explicitly exposes both native attributes for all three types as requested, without claiming that FAMILY/REFFER2 editing existed in the native key page. |
| 10376–10398; 10485–10495; 10589–10601 | Forward constraint is on Table2 referencing Table1, eligible only for FAMILY/REFFER/SUBTYPE with exactly empty `ExistWhen1`; reverse is only SUBTYPE and exactly empty `ExistWhen2`. Nullable fields do **not** suppress these candidates. |
| 25860–26035 | Native drag checks key kinds, counts, duplicate relationships; domain mismatch is warning S5704 after creation (including commented-out strict validation). Web reuses M10's shared-domain classifier, surfaces defects, preserves imported invalid content, and rejects newly introduced invalid relationships at save. This stricter editing boundary is intentional, not a claim that native rejected all these cases. |

Distribution baseline is **Modeler 1.4.50**, not the pinned source version. The installed help location documented in `docs/handoff/issues/common.md` and inventory tooling is `%LOCALAPPDATA%/XTeaLab/modeler/help/Table.HTML`; tool defaults also mention `C:/Users/me/AppData/Local/XTeaLab`. Neither installation exists on this worker machine. The shared source cache contains `Modeler.java`, not the HTML. The inventory identifies Table.HTML (CP932, SHA256 `14fdb7aaf9df45d2978a5827a1e5beb07f5ba28ebd015f83888f0d222619f648`), but it was **not re-read here**. Fresh distribution-help/binary comparison remains an external evidence blocker; original comparison remains **unverified**.

## Shared contracts / implementation

- `packages/model/src/modeler-relationship-conditions.ts`: `relationshipConstraintEligibility(relation) -> { forward: boolean, reverse: boolean }` for M35. This is a condition/type eligibility decision, **not** endpoint validation. Missing attributes count as empty; whitespace counts as nonempty. The renderer must separately validate keys, domains and physical types. `relationshipExistence` reports each terminal's own condition and opposite-key nullability independently.
- `setRelationshipConditions` returns one immutable candidate with only the two native attributes changed. It preserves unknown attributes, mappings and source provenance. No parsing, evaluation, interpolation into executable code, or new condition language.
- `modeler-relationship-diagnostics.ts` calls **M10's `classifyModelRelation`**, not another inference algorithm, then checks declared type, stored mapping, and physical type/size/scale correspondence. The classifier exposes structured rule/endpoint/member/domain defects (all independent domain mismatches, not an aggregate binding snapshot); application validation preserves their structured constraint identity. Field-selector and storage write guards compare that identity, never display prose. Existing malformed imports can be repaired one member at a time; a new error cannot borrow another member/domain/relationship's exemption. No import normalization.
- `apps/web/src/ModelerRelationshipConditions.tsx`: relationship picker works without diagram placement; endpoint states, actionable table/key/domain diagnostics, constraint eligibility preview, cancel/apply. Creation uses the same native attributes. Diagram labels distinguish conditions from opposite-key NULL permission. Draft application and project persistence are separate; failed or stale PUTs do not replace saved content.
- `packages/storage/src/application-store.ts`: relationship validation on first Web save and later PUTs. Preexisting M09 storage fixtures were made domain-valid, and storage/browser endpoint-repoint fixtures now explicitly update the resulting relationship kind; their membership protection assertions are retained. An intentionally incomplete native table-only relationship fixture now enters through lossless ingestion, not a new invalid editing PUT. Domain-preview wording assertions follow the reused classifier's ambiguity message.

## Criteria / evidence

| Task criterion | State |
| --- | --- |
| 1: native attributes, all types, imported/new, lossless/cancel/failed-save | Implemented; model/storage/browser fixtures cover both endpoints and unknown XML/attributes. Native editor differences documented above. |
| 2: UI + diagram optionality, nullability, no execution | Implemented; opposite endpoint tests for all types, opaque script-looking text, narrow modal and save/reload. |
| 3: shared actionable validation and persistence protection | Implemented; missing/ambiguous table/key/field/domain, key kinds/declared type, mapping and physical correspondence, imported-invalid retain/repair, first-save and stale/failed-save checks. Unknown relationship kinds stay visible as unsupported, not rewritten. |
| 4: generic constraint eligibility | Helper and endpoint/type/whitespace/nullability unit matrix implemented. **Blocked for final promotion:** the M35 renderer belongs to the parallel worker and is absent in this worktree. Coordinator must wire this exact helper and run actual-renderer integration tests for independent forward/reverse exclusions (including FAMILY/REFFER and whitespace), not just helper tests. No renderer behavior is implemented here. |
| 5: unit/storage/browser coverage and version distinctions | Available coverage implemented. Original distribution comparison remains unverified; installed help/binary unavailable as above. |

## Review corrections (RV-M11-01 / RV-M11-02)

- **RV-M11-01 addressed:** reproduced the pinned review example `P(X:D1,Z:D2) → C(Y:E1,W:E2)`, with equal physical domain shapes. Before the correction, the model/storage regressions rejected `Y → D1`; the browser field selector reverted it to E1. Defects now have independent structural identities from the shared classifier. Both field editing and persistence admit successive Y/D1 then W/D2 repairs while retaining the remaining diagnostic. Unit/storage/browser regressions also reject swapping E1/E2 between still-invalid fields and moving a remaining defect back to an already-repaired field; rejection preserves saved state. Original XML and relationship metadata remain unchanged.
- **RV-M11-02 addressed:** browser-reproduced overflow for both existing editing and new relationship creation with 128-character unbroken ASCII table IDs at 620px. Both form and label grids now use `minmax(0, 1fr)` and all form text inherits anywhere wrapping, including headings/labels. Both browser regressions check dialog scroll width, input bounds, typing and saved condition values.

Formal post-correction evidence remains the clean-HEAD task gate JSON described below; these are implementation dispositions, not a separate independent-review claim.

Tests: `packages/model/src/modeler-relationship-conditions.test.ts`, `packages/storage/src/application-modeler-conditions.test.ts`, `tests/e2e/modeler-conditions.spec.ts`, with existing domain/key/relationship regressions retained. Formal task evidence is the clean-HEAD artifact emitted by `npm run gate -- --spec tests/e2e/modeler-conditions.spec.ts`: `.scratch/gate/<HEAD-first-12>.json` (SHA and verdict in the artifact). No ledger promotion or independent review is claimed by this worker.
