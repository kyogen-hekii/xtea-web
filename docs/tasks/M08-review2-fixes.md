# M08 review 2 — RV-04

Target reviewed: `fa457d5172827892eb61033e1fe74c7e62b12ca2`. Finding: worktree-parent `.orchestration/m08-1015b2-review2.md`. This is implementation self-check evidence, not independent review. RV-01–03, keys/history behavior and ledgers are not reopened.

## Reproduction and correction

The new `RV-04 pre-dictionary export/reimport` regression failed before the fix: a JSON `sourceTree` with DataType `D`, `SQLExpression="VARCHAR(10)"`, unknown attribute/child and two `DataTypeID="D"` fields exported as two new individual domains (`1`, `2`), losing the original metadata and shared identity. The fixture removes the earlier save's unprojected dictionary, field domain IDs and field provenance before export.

`packages/model/src/modeler-domain-provenance.ts` now shares native DataType projection between import and read-through recovery. The existing **`domains.format: 1` is the versioned authoritative projection**, even when empty or a field is deliberately individual. Only an absent dictionary can recover original domain nodes/source IDs, SQL, all attributes and field references from immutable JSON provenance. Recovery requires unambiguous source ownership, matching retained DataTypeID and unchanged physical values; it never infers logical identity from equal physical types, rewrites a field's physical values, or heals unresolved native IDs by inventing domains.

Storage read/save, domain mutation helpers and native export use the same recovery. Ambiguous/missing identity, conflicting references, changed physical types or invalid source trees remain readable as legacy content, but domain mutations/native export fail with an explicit `Cannot recover pre-dictionary DataType provenance` diagnostic rather than silently replacing native definitions. Source-less Web fields retain their ordinary export path. Already-versioned individual fields are never reattached to their original domains.

## Regression evidence

- `packages/legacy-import/src/modeler-fields.test.ts`: native export/reimport retains the single shared `D`, both references, SQLExpression, lexical length, unknown domain attribute/child and field metadata; original input/source is unchanged. Also covers versioned idempotence, explicit individual selection, unresolved references and diagnostics for uncertain provenance.
- `packages/storage/src/application-modeler-domains.test.ts`: seeds an actual pre-dictionary JSON revision in SQLite, reloads with shared provenance, exports/reimports, creates another domain directly from legacy content, saves/reloads, and verifies the historical revision and immutable source are unchanged. Replaces the prior raw-XML-only save test that did not exercise native export.

Required clean-HEAD gate:

```text
npm run gate -- --spec tests/e2e/modeler-fields.spec.ts
```

The worker handoff supplies the exact fix SHA and `.scratch/gate/<sha-first-12>.json` verdict. Original GUI/Mac comparison and integration-tip full gate remain separate/unverified. No deployment, remote state, ledger or independent-review claim is included.
