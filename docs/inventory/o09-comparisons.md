# O09 comparison matrix and offline runner

`o09-comparisons.json` accounts for all 142 capability IDs and 16 committed original capture documents. It is not another completion ledger. `capabilities.json` remains read-only here.

## Run

```powershell
node --import tsx tools/o09-comparison.ts .scratch/o09/comparison.json
```

No Java, downloads, network or original application copy is needed. The command freshly runs the declared expected-value reader files with at most two Vitest workers, then writes a per-case and per-feature report plus the fresh unit JSON/log. Reports may only be written below `.scratch`, never over captures. A missing/failed/skipped/duplicate reader, missing capture, stale input audit, unread case or provenance error fails closed. This is **not** `npm run gate`, an integration verdict, or whole-feature compatibility certification.

The catalog explicitly pins 3,327 raw result pointers across repeated cumulative sections and both versions, not 3,327 unique behaviors. A case ID is a JSON pointer into a capture (for example `/binary/xf200Actions/0`). The catalog records binary **1.3.36** and fixed-source **1.3.34** separately; the Editor and Nashorn-only probes retain their own version/boundary. `projection` names exactly what the existing Web test reads as expected values. A matching return code does not prove that DB values or events match. `outcomes` only counts these declared original comparisons, never unrelated Web tests in the same file.

The runner reuses existing assertions rather than copying their algorithms. Cumulative captures may reuse another capture's reader **only when the entire case payload is identical**, within the same result section. Projection gaps remain even then. Intentional product differences (negative check-character numbering and inverted native delete checkOnly) report `diff`, not a compatibility pass. `assertionVerdict` is separate from the provenance-qualified verdict. An item with no original capture remains `uncompared` even if its Web tests pass.

## Provenance and known blockers

Every capture now contains an additive `o09Provenance` block. No original result payload was changed: the matrix pins both whole-file hashes and baseline payload fingerprints recovered from `3c2c1049`. Thirteen historical probe sources were recovered byte-for-byte from repository history into `tests/fixtures/reference-probe/<sha256>.java`; the unit guard hashes these tracked inputs, not external Git objects. Two earliest Driver probe hashes and the separate XF300 key-input probe have no recoverable committed bytes and stay unknown.

**All 16 exact historical invocations are unknown.** Historical Markdown records replay recipes, not proof of the actual argv used. It would be dishonest to fill these fields with today's command. The runner therefore currently returns nonzero even when the Web reader suite passes. The numeric-provenance capture also lacks a recorded display-injection fact. Recover original logs or produce new, separately retained captures in an authorized reference environment; never rewrite old expected values from Web results. The updated Driver producer records actual argv, a fixed pre-run probe hash, and rejects probe-source mutation during capture. Its optional `--outcomes` profile adds authored normal/length-rejection/explicit-rollback/stale-Evaluator inputs without changing default/tab consumers; Java compilation and execution of that profile remain blocked here. Other legacy producers still require an explicitly audited provenance envelope for any new capture.

`driver-argument-contract-reference.json` and `modeler-key-reference.json` are static source/help/javap contracts, not measured comparisons. `r17-tabs-verification.json` is an integration record, not raw original case outputs. Numeric shadow experiments and verifier self-tests are listed as non-comparisons to the shipped Web implementation. Original injection limits remain in each capture note and result's `scope`; no native GUI/application-wide claim is made.

## Dedicated-definition audit

The M1 denominator is the **union of progress.json groups: 78 items** (62 currently implemented, 16 partial). Every item has at least an existing owner-definition candidate (shared fixture, dedicated inline definition, or manually located owner fixture). Candidate discovery is not assertion evidence. In particular, empty/stale ledger relatedTests (R02) and local `.fixture.ts` / inline XML definitions (E15/M12) required additional searches.

This batch adds dedicated single/composite-key insert/update definitions and captured code/DB projections for R12/R13/S09, and a retained-condition Evaluator clear comparison for S08. Cancel/conflict snapshots in the new definition tests are **Web-only**. The remaining **75 items** still have an open feature-level four-outcome audit; S08 also retains its non-clear outcomes. No claim is made that an existing fixture exercises every implemented attribute. The exact list and next capture inputs are in `docs/tasks/O09.md`.

Fresh method captures are blocked on **Java runtime for the reference probe**, not X3. Whole-original-application execution is separately M1後 (X3); old Modeler confirmation is unverified (X2). Tooling and definition work are not parked behind those materials.
