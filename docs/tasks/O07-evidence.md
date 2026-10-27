# O07 — type, text, temporal and capacity evidence

## Current dependency disposition (2026-10-27)

Current ownership: S19 workspace byte/lifetime C1-C6 are integrated. Native binary field/object adapters and the U17 numeric investigation remain distinct; performance-target approval is unchanged. The previous S19 blocker wording below is historical. See [dependency reconciliation](S19-dependency-reconciliation.md).


Scope: [whole-item criteria](O07.md), not just the migration screen. Implementation/self-check record; **not independent review, native comparison, approved sizing, or full integration acceptance**. No ledger changes. O10 owns packaging/provenance tooling; no such tools or original sources were edited here.

## Source-backed contract

Read `AGENTS.md`, `docs/full-feature-contract.md`, `docs/inventory/contracts.md`, U11/U17 and `docs/gate.md`.

Read-only source checkout: `../.orchestration/sources/XeadDriver`, commit `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34). SHA-256 matched `docs/inventory/sources.json`:

- `XFUtility.java`: `4ace0c3b3e3a4e6ff8ad25c7d12fd8833c85dbd0da772c320b9686e2d03767b1`, lines 843–887: INTEGER, FLOAT, STRING, BINARY, CLOB, BYTEA, DATE, TIME, DATETIME families. Unknown names fall back to STRING in this classifier; that is **not** evidence for lossless physical storage of arbitrary names.
- `XFTableOperator.java`: `8620ea73ce7a3d036ef36a5c5801bf3ad7c7f83df7dc34a51c92dae71fa1e18e`, lines 1079–1098: missing/NULL becomes empty string; String results use Java `String.trim()`. Raw DB values must not be overwritten with that getter representation.

All requested 1.3.36 help originals were recovered from the existing read-only `XTeaDriverInstaller230127.zip` into ignored `.scratch/o07-sources/`. Raw bytes matched the manifest **before** Shift-JIS decoding:

| Help | SHA-256 | Relevant meaning |
| --- | --- | --- |
| System.HTML | d7a5cfd4ecf7eb0a91f8f1c0b15abbf5051e28cd6667cada7d599abe8a688440 | 55/56: MySQL zero timestamp connection policy, not permission to rewrite every date; 139: display date format |
| Table.HTML | fa8ae51661695c93d100a051a5c20b6e437792d7994a801a3559fe3d4a71e84c | 60/67: fixed precision vs input lengths; 78: numeric input constraints; 83: screen NULL/sentinel semantics. 77/79: excluded BLOB vs Base64 BYTEA/file-type field |
| EditCodes.HTML | dbe591246e70e1ab54932adbb5bc8f5fd33dfa2036375deaad5e06f938a8cad6 | 16/21 onwards: display/print formats, not timezone conversion of stored business datetime |

No missing-help blocker remains. Source 1.3.34 is older than distribution 1.3.36; original execution comparison remains unverified. U16's approved floating text difference does not excuse numeric precision loss or U17 boxing loss.

## 1. Complete type/path inventory

`packages/model/src/legacy-data.ts::losslessDataTypes` is now the single physical transfer/storage allowlist. `sqlValue` is shared by import, screen writes, evaluator/SQL bindings and schema migration. Invalid decimal precision (including a nullable NULL with impossible precision/scale) now fails consistently at both schema and direct-binding boundaries.

| Family / names | Raw DB, transfer and migration | Runtime current/old, display, arguments/replies and files |
| --- | --- | --- |
| SMALLINT / INTEGER / BIGINT | canonical decimal string -> checked signed 16/32/64-bit BigInt -> SQLite INTEGER; BigInt reads, never Number for persistence | Screen text and exact raw/current baseline remain separate from native numeric getters. `application-field-values*` covers source-specific Long/number/string NULL sentinels, oldValue and assignments; SQL exact expression adapter is independent of JS arithmetic. Unsafe native caller provenance: U17 below |
| DECIMAL / NUMERIC | signed decimal text, exact declared scale, precision >= scale and > 0, SQLite TEXT. Raw `-0.00` is preserved. Transfer rejects exponent/rounding/extra or missing scale; screen normalization may append zeros, never truncate excess fraction | Native scalar arithmetic can expose Double/number while unchanged persistence remains exact; comparison/sort and SQL expression arithmetic use exact decimal adapters. Equality may identify signed zeros without rewriting the stored spelling. Field/current-old tests explicitly cover this distinction |
| CHAR / VARCHAR / LONG VARCHAR | UTF-16-length bounds; CHAR raw padding exact, screen padding applied only at binding; TEXT preserves leading zeros, empty, Japanese, combining/supplementary characters, CR/LF | Raw migration JSON/raw display preserves padding. TableOperator getters now use shared `driverPromptTrim` (only U+0000–U+0020), not JS Unicode trim. NBSP/ideographic space are preserved. Screen/export formatting is a separate view, not mutation |
| DATE / TIME / TIMESTAMP | strict calendar/clock text; timestamp optional 1–9 fractional digits; no offset parsing or `Date` conversion on storage. SQLite TEXT. DATETIME imported definition alias maps to TIMESTAMP | Form/current-old and report date formatting are separate adapters. DST-gap/fold civil times survive UTC/Tokyo/New York fresh-process reads and original JSON output; no claimed equivalence to a timezone-bearing SQL type |
| BOOLEAN | exact `true`/`false` text, distinct from NULL; SQLite TEXT | TypeOptions BOOLEAN code lists are a different screen contract (including possible empty false code), tested by field/options suites; XLSX booleans are typed cells |
| CHAR / VARCHAR / LONG VARCHAR FOR BIT DATA | canonical Base64 transfer, BLOB storage; fixed binary exact byte length, variable binary bounded length; every byte 0–255 roundtrips | Web binary transfer and raw output are tested. These bytes are **not** native Blob/XFByteArray/file objects; S19 lifetime remains blocked |
| NULL | JSON null -> SQL NULL; nullability checked separately from empty | Native getters may expose sentinel strings/numbers; raw persistence never substitutes those sentinels. Missing fields, empty string, numeric zero, decimal signed zero and NULL are independently covered |
| Virtual FLOAT / REAL / DOUBLE / DOUBLE PRECISION | no physical SQL projection; `application-virtual-floating.ts` handles finite transient values | shared native numeric input adapter; retain source text for REFLECT and native old/current behavior. Not a physical lossless migration implementation |
| Virtual TEXT / LONGVARCHAR / CLOB and other scalar virtual declarations | definitions retain declared types; virtual values are not DB columns | `application-field-environment.ts` and field-value tests cover native text-area/current-old behavior. Native CLOB object behavior is not inferred from string equality |
| Physical TEXT, FLOAT, REAL, DOUBLE, DOUBLE PRECISION, BINARY, VARBINARY, BLOB, CLOB, BYTEA; timezone SQL names; arbitrary unknown types | explicitly unsupported by the lossless transfer/storage adapter, even for NULL; never silently coerced to TEXT/BLOB. BLOB's native exclusion and BYTEA's file-type companion remain inventoried | Definition text can remain editable/design-only; physical application/transfer diagnostics remain visible. This is an inventory of unsupported capability, **not a claim those native types have been implemented by aliasing them**. O07 tests the explicit refusal contract, not full S19/SQL-dialect compatibility |
| Modeler SignedNumber / UnsignedNumber / String / Date / Boolean / Object | model-domain BasicType is not a DB datatype; `native-data-types.ts` preserves explicit SQLExpression and diagnoses unsupported conversions | native-data-types tests cover dictionary/field conversion; Object is not a serialized business value adapter |

Public argument/reply maps use `scriptValueSchema` (JSON), `application-map-transfer.ts` and retained map graphs; no BigInt, host/Java date or binary object is smuggled through JSON. Exact input strings stay strings; supplied numeric values retain the existing native coercion contract, **not** a guarantee that a JS Number can carry every signed 64-bit integer or decimal. `application-field-values.test.ts`, `application-field-values-review.test.ts`, `application-field-values-lifetime.test.ts`, `application-map-transfer*`, and frame transaction tests cover raw baselines, current/old, argument/return timing and cancellation. Native numeric boxing specifically remains U17.

## 2–4. Boundary implementation and persistence evidence

New `packages/storage/src/data-boundaries.test.ts` covers:

- Signed min/max for all three integer widths and one-step overflow each direction; rejects noncanonical integer input (`-0`, leading plus/zero, decimal/exponent, empty). Integer signed zero cannot survive SQLite integer storage, so it is explicitly refused in lossless transfer rather than silently changed.
- DECIMAL and NUMERIC with 20 fractional digits, 31 total digits, signed decimal zero, precision=scale, invalid precision, excess integer/fraction, missing scale, empty/nonfinite/exponent values. Exact decimal zero spelling survives persistence/file output.
- Leap years including 1900/2000, invalid dates, hours/minutes/seconds, unsupported timezone/T separators, valid 1/9-digit timestamp fractions and excess fraction rejection. No machine timezone enters business datetime binding.
- Every allowlisted physical type in one synthetic DB transfer, including all binary octets, Japanese + combining + supplementary characters, CRLF/LF and CHAR padding. Reopen via ProjectStore plus **three fresh Node processes** under UTC/Asia-Tokyo/America-New-York; JSON original output compared completely.
- A newly authored, saved/applied XF200 definition: BIGINT max, exact signed-zero decimal, Unicode/padded CHAR, binary and ambiguous-DST civil timestamp. Reopen; invalid decimal/date, actual AU late rule exception and stale revision all preserve raw values, complete audit and version snapshots. Successful update advances revision/history once.

`application-table-operator.test.ts` adds generated **and explicit SQL** getter checks against the pinned Java trim contract: raw padding/newlines remain stored, ordinary native getter trimming is intentional, Unicode spaces are not incorrectly removed. No change to rawRows/evaluator persistence.

Existing broader evidence retained: `legacy-data.test.ts` (all-table late duplicate rollback, idempotence, replacement conflict and NULL/empty), `application-apply.test.ts` (authored/imported migration exact numeric/binary/date/default conversions; inspect/cancel, concurrent token, late publication rollback and pre-apply restoration), field-value suites (native old/current/source-specific NULL and invalid assignment), and report date/value suites. The two fixture names and IDs are test content only; production dispatch is by metadata/type.

## 5. Actual path limits and completeness

These are current safety ceilings, **not approved capacity targets**. Counts/byte measures are not interchangeable.

| Path / enforcement | Actual limits and publication behavior | Regression evidence |
| --- | --- | --- |
| Legacy transfer schema / import | 10 MiB decoded file, 14 MiB HTTP body; 2,000 tables, 100 columns, 10 PK fields, 50,000 rows/table, 1,000,000 UTF-16 units/cell; scale metadata <=31. Canonical Base64/UTF-8/JSON checked before publication. Every table plus manifest/original is one transaction | New boundaries: 1,001 rows, 1M Japanese units, full 21-page equality and complete original output; 1M+1 cell, 50,001 rows and 10MiB+1 refused with no manifest. Existing late-table duplicate rollback checks physical tables too |
| Migration data browser | 50 rows/page, stable PK ordering, explicit total; search <=100 units, offset 0..50,000. Paging isn't truncation/export | New browser case: total 1,001, next page, search finds last row, typed raw Unicode/decimal/timestamp display, reload and byte-identical full download |
| Record/reply / aggregate write schema | record values <=1M units/cell; aggregate edit payload <=1,000 rows. Do not treat this as XF100/XF300 read-block ceiling | New authored atomic-write test; existing aggregate/query and row-add tests |
| XF100 / XF110 / native XF300 read blocks | initial/more block counts are continuation, not global 1,000 cutoff; evaluated rows retained without replay. XF310 editing and other bounded evaluated/detail paths explicitly refuse excess rather than returning a misleading partial aggregate | `application-list-continuation.test.ts`, `application-header-read-count.test.ts`, `application-query.test.ts` (1,002 source rows and XF310 >1,000 refusal) |
| Prompt/candidate/KUBUN/dynamic list | 1,000 candidate safety ceiling (some lists reserve an empty choice); query uses 1,001 sentinel or explicit refusal, not unnoticed truncation. Dynamic lists must be string arrays | `application-prompt-list-edge.test.ts`, `application-field-options*`, `application-record-controls*`; `application-execution.ts` candidate refusal |
| TableOperator reads | 100,000 rows, cumulative 16,000,000 text units; DB snapshot <=128,000,000 bytes; isolated subprocess <=2 seconds, stdout maxBuffer 24,000,000 bytes. Any failure throws; no partial array returned | New `data-budgets.test.ts`: complete 1,001 rows; 100,001 row and >16M transfer refusal followed by successful queries. Existing recursive SQL deadline/recovery test |
| TableOperator writes | input SQL <=1M units, additionalWhere <=100K, <=1,024 keys/values; DB <=128M bytes; pre/postimage <=100K rows / 16M JSON units, individual text <=16M (concatenating preimage 4M), binary <=12M; 5s iterator deadline. Entire statement + audit/version savepoint rolls back | `application-table-operator-write-review.test.ts`: >100K, large cells/bytes, late iterator deadline leave values/history/revisions unchanged |
| XLSX | <=100K rows, <=512 columns, <=500K cells, <=32,767 UTF-16 units/text cell, total text <=16 MiB UTF-8; images <=1,000, each <=8MiB/total16MiB. Build in memory before output handle publication. Offered page/draft scope is explicit, not a whole-DB export | New XLSX boundary test: 1,001 Unicode rows and max cell intact; excess cell/column/count/UTF-8 bytes refused. Existing output tests: offered page/order, unsaved detail snapshot, serializer failure and retry without DB updates |
| PDF | details <=10K rows/table, text <=200K units; graphic command <=2K, barcode rectangles <=200K; asset/image/pixel bounds in report graphics; layout overflow explicitly refuses | `application-header-detail-report*`, `application-report-component-boundaries.test.ts`, `application-report-graphics.test.ts`; not a 1,000-row list export promise |

Definition attributes/script text and generic record JSON have separate schema ceilings (`application.ts`: field size <=1M, scale <=100, script text <=2M); these are not evidence every physical type/DB backend supports those maxima. File-helper/native-object lifetimes are S19, not the JSON-original download tested here. Packaging/backup transport ceilings and provenance are O10 ownership, not altered here.

## 6. Runtime budgets, workload and exhaustion

Production inventory:

- Execution VM and rule VM each: **16 MiB QuickJS heap, 256 KiB stack**; 750ms guest-step deadline by default (`script-budget.ts`); execution API quota 10,000, rule-row evaluation quota 1,000. Human dialog waits are not guest CPU time. Quota resets/row ownership are covered by existing evaluator and listing tests.
- Compile-only syntax VM: 64MiB heap, 256KiB stack, 10s deadline; text <=2M, HTTP 13MiB. It never executes submitted code.
- Native SQL work does not become interruptible merely because QuickJS has a deadline: read subprocess 2s and write iterator 5s have distinct rollback/recovery tests above. Snapshot/transfer ceilings protect the bridge, not global Node RSS.
- Execution input idle timeout 300,000ms; retained output cleanup timer 600,000ms; current-call text helper checks 32MiB (`application-execution.ts`). Session/execution ownership/history quotas are separately exercised by `application-execution-quota.test.ts` / `concurrency-recovery.test.ts`. They are not business-row ceilings.
- No global host RSS or throughput/SLO guarantee is established. Vitest sets `XTEA_SCRIPT_BUDGET_MS=5000` for loaded tests (`vite.config.ts`); **that is not production policy or an acceptance response target**. Browser build uses production defaults unless explicitly configured by the harness.

New exhaustion coverage extends both retained XF310 RuleExecution and nested XF000 Execution VMs with memory and stack exhaustion, alongside API quota and interrupt. Each case checks failed invocation, complete business/history/version rollback, session attribute rollback, and a fresh invocation committing successfully. Escaping engine memory/stack errors previously produced a recoverable rule error; `RuleExecution.unwrap` now retires the owner on an escaping InternalError with the engine resource message. This is **not** a sticky signal that every caught allocation/recursion exception invalidates the VM: see the RV03 evidence-backed rebuttal below. Guest ordinary validation errors retain their existing retry behavior.

Diagnostic measurement (not a capacity target): Windows x64 / Node 24.19.0, serial unit run, 1,001 rows plus one 1M-Japanese-unit cell: **133ms** for import + reopen + all 21 pages + original output/equality. Same run's fresh-process all-types/timezone case took 2,719ms. Raw diagnostic: `.scratch/o07-workload.log`. These are local observations only; gate JSON is the test verdict. Existing >1,000 evaluated list/detail tests and XLSX/SQL budget workloads measure correctness under bounds, not a promise of interactive latency at deployment scale.

## 7. Checklist and acceptance evidence

| Criterion | Disposition / evidence |
| --- | --- |
| 1 all physical/virtual types and paths | Inventoried above, single allowlist shared by transfer/storage; unsupported physical types explicitly tested/refused; no guessed native object aliases |
| 2 limits, precision, signed zero, NULL/empty, atomic assignment | New integer/decimal/schema and authored atomic-write tests; existing native old/current and migration suites; U17 is restricted to boxing provenance |
| 3 Japanese/combining/supplementary/newlines/padding/binary | Full all-type persistence/output tests; Java-vs-JS trim fix and both SQL paths; XLSX readback; migration browser raw display |
| 4 temporal validity/fractions/timezone/restart/output | Calendar tests, DST gap/fold civil times, three actual fresh timezone processes, ProjectStore reopen and complete original JSON; report date formatting remains separately tested |
| 5 actual row/cell/file limits | Path table above; complete >1,000 reads/pages/export or explicit whole-operation refusal; no partial DB/manifest or output publication |
| 6 budgets/measurement/exhaustion | Production/test budgets explicitly separated; API/time/heap/stack exhaustion rollback and fresh recovery in both VM owners; bounded SQL and host transfer failure evidence; approved targets BLOCKED only |
| 7 new/imported/persistence/failure | Authored save/apply/reopen/atomic updates plus imported original definitions/all-type transfers; existing apply/cancel/conflict/late failure and field/frame recovery tests preserve raw values/audit/revisions. Original compatibility remains unverified |

Required focused scope: `tests/e2e/legacy-data.spec.ts`, `tests/e2e/application-apply.spec.ts`, `tests/e2e/record-execution.spec.ts`, `tests/e2e/header-execution.spec.ts`, `tests/e2e/execution.spec.ts`, `tests/e2e/excel-output.spec.ts`. Reason: O07 imported typed raw display/full migration output; shared sqlValue migration and authored writes; retained rule VM failure ownership; shared TableOperator execution callers; bounded XLSX values/output. Affected units are selected by the gate. Every changed behavior also has the specific new unit cases above.

Verification authority: `.scratch/gate/<revision-12>.focused.json` at the reported worker commit. It must pass before review; `scope.integrationEligible=false`. This record does not substitute for the coordinator's fresh full integration gate. Baseline legacy-data tests were checked before editing. No independent-review claim.

## Precisely blocked subcases / recommended decisions

1. **U17 numeric boxing provenance:** native `Integer(0)` vs `Double(0.0)` passed through caller/compiled expression/Map changes key-input behavior. JSON/QuickJS number equality cannot reconstruct it. Keep exact raw persistence and existing native getter tests; decide/implement the Java-free provenance bridge described in `docs/handoff/r17-key-boxing-blocker.md`. Do not infer literal syntax or apply approximate numeric comparisons.
2. **S19 native binary-object/file lifetime:** raw Base64/BLOB and original migration JSON output are covered, but they do not establish Blob/XFByteArray handles, native BYTEA companion typing, temp-file/session deletion, or cross-call lifetime semantics. Decide the portable object/attachment capability and lifecycle/security contract, then compare native behavior. No fake host-object support added here.
3. **Approved capacity/response targets:** U11/product policy must specify representative project sizes, rows/cells/files/concurrency, latency percentiles, memory envelope and supported hardware. Retain current fail-closed ceilings until that decision; measured Windows timings/test budgets are not approval.
No additional external blocker is claimed. All requested hash-pinned sources/help were recovered. Native distribution comparison remains unverified. Unsupported physical types in the inventory are **implementation gaps**, not externally blocked criteria or accepted compatibility: their explicit refusal is tested, not their missing implementation. O07's evidence must not be used to declare those platform capabilities complete. DBMS-specific timezone/zero-date behavior is not silently asserted equivalent; do not generalize MySQL's connection option into a Web date-normalization rule.

## Review round 1 disposition

### RV01 — fixed: distinguish CHAR padding from Unicode text and native getters

Added shared `unpadChar` (only trailing U+0020) to the model/data adapter. Applied it to raw record wiring, guest field load, reference rebinding, evaluator read/write keys, operator write key metadata, ordinary/retained record write assembly and CHAR choice/boolean validation. This is not `driverPromptTrim`: the pinned TableOperator and XF200.java:2902–2912 use Java String.trim for native getters, which does not remove NBSP or U+3000. Table.HTML's fixed-length storage rule does not make either character SQL padding. Removing them with JS trimEnd could both rewrite untouched values and alias distinct keys. Newlines are likewise not SQL CHAR padding.

`data-review.test.ts`: authored and actual imported XEAF definitions with distinct `K+U+3000`, `K+NBSP`, `K+NBSP+U+3000` primary keys. AR guest field checks, read, update a different field, reopen ProjectStore and physical SQL inspection prove exact Unicode suffix/padding preservation and correct key lookup; bare `K` does not match. Browser `record-execution.spec.ts` adds a Unicode-key/CHAR-value form roundtrip, retained reload, other-field save and post-reload lookup. Existing TableOperator tests continue to distinguish raw preservation from intentional native Java trimming.

### RV02 — fixed: validate dimensions even with zero rows

Added `dataTypeProblem({type,size,scale})`, shared by direct `sqlValue` and migration inspection before any staging/DDL. It validates supported type, nonnegative safe integral dimensions, positive decimal precision and scale <= precision. It deliberately does **not** import transfer identifier, file or 31-scale ceilings into application metadata. Empty nullable columns no longer evade validation merely because no row invokes sqlValue.

`data-review.test.ts`: authored and imported original empty tables, both DECIMAL/NUMERIC and (1,2)/(0,0), reject inspect/apply. The complete persisted table snapshot (including prior applied definition, bindings, business data, audit/version and saved invalid draft) stays identical across refusal/reopen. A lowercase field ID and valid (40,35) subsequently apply successfully, proving absence of transfer-only constraints. Existing imported/authored apply regressions remain selected.

### RV03 — evidence-backed rebuttal to unconditional sticky retirement

**Not represented as a sticky-exhaustion implementation.** QuickJS heap/stack limits raise catchable JavaScript InternalErrors. The API exposes an exception only when it escapes evaluation; it has no allocation-denial/stack-overflow host callback or historical exhaustion bit. `quickjs-emscripten-core` runtime API (`setMemoryLimit`, `setMaxStackSize`, `computeMemoryUsage`) provides limits/current usage, not a sticky denial signal. Reading current usage later cannot reconstruct a caught and cleaned-up failure. Native XF200.java:2111–2118 evaluates ordinary script code through ScriptEngine; its host exception handlers only see exceptions escaping that evaluation. No source-backed rule makes a handled guest error an unconditional rollback.

New **12 actual-engine tests**, not synthetic errors: both retained XF310 RuleExecution and nested XF000 execution owners, each heap/stack limit, with guest suppression, original rethrow, and replacement exception. Each first performs nested TableOperator writes and session mutation; catch checks the actual engine message; finally releases the allocated heap. Outcomes:

- Suppressed/handled errors run finally and resume normal APIs/serialization. The explicit normal save/commit succeeds, with exactly the expected rows, audit/version counts and session effects. No partial/unexplained state or lost fields is accepted.
- Original escaped InternalErrors fail/retire the owner and roll back prior nested DB/session changes; a fresh invocation succeeds.
- Replacement ordinary error in XF000 fails/rolls back, then a fresh invocation succeeds. In retained XF310 it is an ordinary recoverable rule failure: all nested writes/session state roll back, and the **same** retained frame can retry successfully without those effects leaking into its commit.

Therefore a successfully handled JS exception is not evidence of a poisoned VM. Universally aborting it would change catch/finally and application transaction semantics, unlike the existing sticky **host** API quota/deadline failures. Escaping engine errors still retire conservatively. `RuleExecution.unwrap` also checks `InternalError`, rather than treating an ordinary `Error` with the same message as engine exhaustion. This rebuttal is submitted for reviewer disposition; no unavailable-engine-hook blocker is added, no catch-source rewriting or sample-specific special case is introduced, and no claim of native heap-limit comparison is made.

Focused scope retains the original six specs and additionally includes `record-prompt.spec.ts` and `r14-record-controls.spec.ts` for the shared CHAR choice/key callers. Canonical result remains `.scratch/gate/<reported-revision-12>.focused.json`; integration still requires the coordinator's fresh full gate.

No original edits, deployment, remote push, recursive delegation or capability-ledger promotion was performed.

## Escalation — RV01 remaining version-key producers

The prior CHAR fix missed two independent version-key producers: `application-system-variants.ts::setSystemVariant` and `application-numbering.ts::target`. Both now call the same model `unpadChar` as runtime/evaluator/operator keys: remove trailing U+0020 only, preserving NBSP/U+3000 and other data. Audited the production `xtea_app_versions` readers/writers: ordinary/retained writes and revision reads in `application-runtime.ts`, evaluator revision reads in `application-table-evaluator.ts`, and SQL writes in `application-table-operator.ts` already use that adapter (directly or through `wire`). `numbering-journal.ts` persists/replays the canonical target produced by `application-numbering.ts`; it does not generate a second normalized identity.

The associated backup journal validator also used JS `trimEnd`. At `bc0376cd8228` it accepted only the raw key or `unpadChar(raw)`. **RV04 below supersedes that refusal for valid old unversioned producer output**; the old encoding is upgrade input, not inherently tamper. No unrelated RV02/RV03 change is included.

Regression evidence added:

- `application-system-variants.test.ts`: simultaneous `K`, `K+U+3000`, `K+NBSP`, `K+NBSP+U+3000`. Both session insert and update publish distinct canonical keys; only the intended token changes. Previously held offers for every other key save successfully (no unrelated 409); an actually stale offer still returns 409. Reopen preserves all keys, values and revisions.
- `application-numbering.test.ts`: the same four keys, runtime-created control records, interleaved get/set reservations on all three Unicode keys, exact target/recordKey inspection of all six durable journal events, main-DB rollback with reservations left pending, close/reopen replay and a second idempotent reopen. Tokens, counters, physical values and full audit are checked. A bare-K offer held before both live reservations and replay still saves without 409; genuinely stale changed-key offers fail with 409. Independent sequences continue correctly after restart.
- `project-backup-review.test.ts`: both Unicode suffixes survive whole-project export/validation/restore and continue independently from bare K. The refusal case now explicitly covers a **declared keyVersion=2** target with a Unicode-stripped mismatch; exact unversioned legacy targets are covered by RV04 upgrade tests. The four original RV01 cases failed when the three old `trimEnd` expressions were temporarily restored (diagnostic `.scratch/o07-rv01-red.log`); production fixes were reinstated before verification.

Focused verification retains all eight previously selected shared-caller specs and adds numbering, system variants and project backup. Canonical verdict: `.scratch/gate/<reported-revision-12>.focused.json` for the returned commit; limited review scope only, not integration acceptance. Exact command:

~~~sh
npm run gate -- --focused --spec tests/e2e/legacy-data.spec.ts --spec tests/e2e/application-apply.spec.ts --spec tests/e2e/record-execution.spec.ts --spec tests/e2e/header-execution.spec.ts --spec tests/e2e/execution.spec.ts --spec tests/e2e/excel-output.spec.ts --spec tests/e2e/record-prompt.spec.ts --spec tests/e2e/r14-record-controls.spec.ts --spec tests/e2e/numbering.spec.ts --spec tests/e2e/system-variants.spec.ts --spec tests/e2e/project-backup.spec.ts --reason "O07 RV01: Unicode CHAR version-key isolation for session variant insert/update and numbering get/set; pending journal replay, restart and held-form conflicts; backup journal validation/restore; retain prior typed migration, authored writes, rule/SQL execution, XLSX and CHAR prompt/control shared callers. New unit cases cover distinct keys, token isolation, legitimate stale 409 and absence of unrelated 409."
~~~

## RV04 — source-preserving v1 key upgrade and recovery

The SQLite journal and backup envelopes remain version 1; new reservation **targets** declare `keyVersion: 2`. Absent `keyVersion` identifies the original key encoding. Shared `numbering-keys.ts` validates event shape, IDs, timestamp, integer state and counter transition, accepting only the exact raw/canonical encoding or original JS `trimEnd` encoding. Before recovery, the bound (or archived) definition narrows this to CHAR's exact canonical/legacy encoding; non-CHAR keys cannot acquire CHAR aliases. New v2 targets never accept Unicode-wide trimming. An unsigned legacy backup cannot distinguish an exact producer-compatible encoding from an attacker reproducing those same bytes; no authenticity claim is made.

Recovery canonicalizes pending version identities from validated raw keys and table metadata, not the stored legacy alias. The original journal events/targets, reservation IDs/times and before/after states are not rewritten. Applied old aliases are repaired transactionally, only after checking their original audit images. An append-only `xtea_numbering_key_migrations` row records migration version 2, journal/checkpoint and the complete original version metadata. Proven polluted alias tokens and affected canonical keys rotate once; a newer genuine bare-key token is untouched. No business values, number positions or existing audit entries are changed by this applied-key repair. A one-time concurrency refresh is intentional: do not guess lost token chronology or restore an old token and risk ABA. After migration, changing either Unicode or bare K does not change the other's revision. Reopen/restore do not repeat the migration or rotate tokens again.

Restore validates legacy input before recovery, retains the exact input in `recovery/original-backup.json`, reports the key migration once, and validates/preserves its inert metadata on subsequent export/restore. Live recovery retains original journal events and the pre-repair version snapshot. A late replay error rolls back every main-DB value/history/version/checkpoint/migration change; the durable source journal remains available for retry. Read-only connections refuse pending upgrade rather than silently exposing uncorrected metadata.

`numbering-key-upgrade.test.ts` exercises actual old-producer shapes (unversioned targets with padded Unicode raw keys and `["K"]`, plus the old aliased version writes): U+3000, NBSP and mixed suffixes; both already-applied and pending journals; live upgrade and old-backup restore; exact original backup/source event preservation; independent keys/tokens; complete original and exactly-once replay audit; get/get/set positions and subsequent numbering; held-form saves across the other key's reservation; repeated reopen and second backup/restore without migration churn. Additional cases preserve later business edits and genuine bare-key tokens, roll back a late replay failure and recover once, and refuse malformed aliases, unknown key versions, invalid transitions and explicit v2 mismatches without publication. The earlier backup test now distinguishes current v2 tamper from legitimate v1 migration input.

Focused verdict remains `.scratch/gate/<returned-revision-12>.focused.json` (review scope, not integration approval). Same eleven specs as the preceding command, plus `tests/e2e/aggregate-numbering-delete.spec.ts` for the aggregate reservation caller, with reason: `O07 RV04: source-preserving legacy v1 numbering-key migration, applied alias repair, canonical pending replay, backup validation/restore, numbering positions, independent revisions/audit and idempotency; retain prior O07 migration/type/CHAR/runtime callers and cover aggregate numbering. New unit evidence covers old producer backups and live pending events, rollback and invalid legacy/v2 refusal.` No ledger edits, delegation, original edits, deployment or push.
