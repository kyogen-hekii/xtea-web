# Original XF110 BatchField DATE workbook export (1113B continuation)

Capture: `driver-batch-date-export-1118-reference.json`; committed producer **`a7c8d068`**, profile `--batch-date-export`, `BatchDateExportProbe.java`. Actual distribution Driver1.3.36 and pinned source1.3.34, coordinator-installed **Temurin8u512-b09**, not original Oracle Java. Exact argv, runtime/JAR/source/input hashes, immutable compiler snapshots and unchanged originals are in the envelope. Six immutable full XLSX files live under `tests/fixtures/o09-native-outputs/` by SHA-256. No installation, desktop interaction or user database.

## Executed original bodies and boundaries

- Actual selected-detail `XF110_SubList.selectDetailRecordsAndSetupTableRows`, original `XF110_DetailColumn` constructors/JDBC hydration and real row models. Selected main-list IDs `002,001` are supplied explicitly; native main-list selection/filter/OUTPUT-button GUI admission is not certified.
- Actual `XF110_BatchField` constructor and `setBatchFieldValues` BC path run the **same captured table script** on both versions and both saved/applied Web definition routes. Original TableOperator reads physical `DATE_BATCH.BATCH_DAY` from the seeded header. No copied SQL/event/field/date/cell reducer. Initial fixtures are seeded directly through JDBC/SQLite before BC; invoking the self-reading BC rule as a CREATE seed would not be equivalent setup.
- Full original private `getExcellBookURI` executes on the retained owner, rather than a copied writer fragment. The DATE branch is `XF110_SubList.java:2490–2493`; real internal-null to `XFUtility.getUserExpressionOfUtilDate` reaches the original clock-default behavior. `BatchField.getExternalValue` remains empty; detail external DATE uses the separate original empty-string path.
- Unsafe supplies constructor/presentation fields, selected main keys, header/editor presentation and owned temp allocation. It does not replace business methods. No full execute/login/menu/native screen lifecycle, real GUI choice, focus/window or OUTPUT admission claim.
- Native local date before/after export is equal and stored with timezone/date-format `en01`. Readers derive the expected displayed date from **each captured runtime's own day**, not the machine's later clock or a simulated native clock. A cross-midnight capture refuses publication.

## Three complete cases (both original versions)

| Input / genuine BC action | Retained BatchField getters | Original full XLSX C1 | Actual Web C1 |
| --- | --- | --- | --- |
| SQL NULL | internal null, external empty | String containing original export day, text format `@` | Empty string after shared BC; explicit-null draft output is blank, `@` |
| SQL DATE `2026-03-04` | internal date, external `Wed,03/04/26` | Same configured date string, `@` | Same date string, `@` |
| SQL date then rule sets empty string | internal null, external empty | Original export day invented again | Empty string after shared BC; explicit-null draft output is blank, `@` |

In **every** original case, detail SQL NULL D4 exports a string-empty cell with `@`; non-NULL detail D5 exports its configured date, and selected IDs remain ordered. Complete primary/header rowsets before/after are equal. The rule-cleared control retains its actual non-NULL stored source date: the invented export day is not an UPDATE or a changed database value.

The Web consumers save/apply authored and native-export/import definitions, actually query/select/NEXT into retained XF110 edit, execute the identical BC input rule and export full workbook bytes. Independent ordinary controls cover selected rows, complete unchanged primary/header data, valid date, detail NULL/date, exact numeric value/type/data format, label type/text, current step/offer, zero commits, byte-identical replay, explicit-null draft output and cancellation cleanup. Native/pinned parsed cells are independently compared; ZIP timestamp/core metadata bytes are not compared. String label `General` versus `@` styling is appearance-only, **not** claimed as full style equality. Date/data cell types, values and formats remain required.

The exact existing `RV-FIX-1113a-1111A-02` two-route regression now reads this native NULL component/full workbook rather than relying on source alone: native D4 and Web E4 compare the same nullable detail DATE projection; original C1 has an invented date versus the existing Web explicit-null blank. Its historical selector label `pending D18` is left unchanged, but **D18 is decided**. The older fixture has a different non-NULL date-format configuration, so non-NULL formatted strings are compared only in the new shared-definition consumer.

## New finding and proposed disposition

**O09-1113B-33:** SQL NULL and genuinely rule-cleared XF110 BatchField DATE become the original runtime's current export day in XLSX, despite internal null/external empty and unchanged database rows. Web keeps the correct empty value. Four desired-native `test.fails` statuses (two cases × both routes) retain the native expected outcome; independent ordinary setup/data controls pass separately. They are **differences, not native matches**.

**Propose applying already-decided ADR0009 / D18(a)** for proven original business-output value invention. This is an actual complete original-writer observation, upgrading the former source-only BatchField case; not a Java boxing, error-text, SQL-engine-internals or JVM-resource limit exception. Coordinator owns case disposition; this worker makes no product change, alarm removal, self-waiver or capability promotion. Findings25–28/FIX-1113c ownership and all prior alarms are unchanged.

## Qualification and verification

Scratch triage did not become native findings: inspector must compare parsed cells, not ZIP core timestamps; Web authored definition stripping must remove native child identities before fresh native export; setup header rows must precede their self-reading BC rule. General/text string label styles have identical functional text; numeric lexemes compare through exact decimal value, not host Float coercion. The shared BC normalizes Web current emptiness to string empty; **explicit-null** export remains blank, independently checked. No test-fails success from failed setup is accepted.

Final **237 passed statuses/9 complete suites**, zero failed/skipped; four new inverted statuses plus two overlapping earlier workbook alarms, not237 native matches. `.scratch/o09-native/batch-date-units-final.json`, `batch-date-summary.json`: six scopes4match/2diff; eight fresh raw pointers2match/4diff/2unread; zero fresh provenance errors. Catalog42captures/4,365pointers/globalPassed=false. One final tsc and one full vp check pass (seven unrelated warnings); exact suites/logs recorded in `docs/tasks/O09.md`.

Original GUI/full owner admission, all other workbook owners/outcomes and broader O09 engineering remain open. No gate/build/Playwright, independent review, deployment, push, main merge or progress/capability promotion.
