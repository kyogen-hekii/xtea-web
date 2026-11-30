# M2 — GAPAPI follow-up

`task/m2-gapapi`; `integrate/m2a` and `integrate/m2c` already merged at entry. Script-only changes reuse the Editor script field, applied model, Driver launcher and existing Session/retained execution routes. No new dependency. Native X1–X4/D21 and external DB D2 remain pending; no original execution performed here. Driver 1.3.36 `Session.HTML` and `Function000.HTML` were read from the CP932 installer in the shared read-only source cache (ZIP SHA-256 `514e55bb98b1ed06862ce52994e1370a11091c989ee7544488f9b7d9f45aeb66`); public Java source positions use `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34).

## S29 — partial

- `application-session-system.ts`, `application-md2.ts`: implements null/omitted random alphabets, supplementary-unit handling, standard digest aliases and portable MD2. Cites `driver/help/Session.HTML:391–395`, pinned `Session.java:3501–3537,4433–4459`, bundled Commons Lang 2.6 `RandomStringUtils.random` (release provenance: `driver-api-core-1113a-reference.json`) and RFC 1319 §3/§5. Randomness uses OS crypto, not the legacy PRNG sequence; impossible alphabets refuse instead of looping. Omission means null. Charset remains the existing public UTF-8 choice, not the native JVM default. Arbitrary provider installations and host credential/system-property passthrough remain unsupported.
- Unit: `application-session-data.test.ts` checks vectors, named/OID aliases, explicit/null/omitted UTF-16 lengths and well-formedness in LoginScript. Existing `session-m2-apis.spec.ts` covers XF000 random/digest through Editor and Driver (not run here).

## S28 — partial

- `application-session-xml.ts`, `application-session-data-environment.ts`, `legacy-import/src/xml.ts`: parse namespace-aware XML while leaving the import default unchanged. Supports URI/local-name/prefix, live namespace tag queries, namespaced attribute operations, import/clone and namespace fixup on serialization. DTD remains refused. Ambiguous explicit prefix bindings refuse; Attr/NamedNodeMap, fragments and Transformer byte parity remain open.
- Adds JSON `getLong`, optional getters/fallbacks, `remove`, `names`, `putOpt`, `accumulate` and `toString(indent)`; keeps container identity and exact 64-bit carrier. No general Java Map/collection constructors, full org.json surface or byte-for-byte Java ordering/float serialization. Sources: `Session.HTML:403–428`, pinned `Session.java:3389–3499`, W3C DOM Level 2 Core and the bundled `java-json.jar` described in `M2-APIS.md`.
- Unit: `application-session-data.test.ts` exercises namespace round-trip and JSON methods/overloads. Extended `session-m2-apis.spec.ts` for the Editor-authored Driver round trip (not run).

## R01 — partial

- `application-session-data-environment.ts`: reconciles the merged Session Base64 binding so the signed byte carrier is restored exactly once, without coercing wrong-type input. `application-execution.ts` removes a duplicate checkpoint declaration from the inherited merge and retains the combined commit/rollback/copy guard. Sources: `Function000.HTML:16–18,165`, `Session.HTML:85–86`, `Session.java:3486–3499,4077–4079`; absent/null parameters continue to initialize an empty Web Map.
- `application-script-compatibility.test.ts`: both runtime graphs call XF000 children with omitted/null/registered Map arguments, mutate the returned byte[] and encode it again. Extended `execution.spec.ts` to do the same across a retained dialog/reload. Omitted/null/explicit variants with every callee type, direct DOM/JSON external `RESULT` (`Function000.HTML:165,198–200`), uncommon carriers and remaining methods tracked in neighboring ledger items are not exhausted; native and engine-specific behavior remain deferred.

## S20 — partial

- `exchange-xlsx.ts`, `application-file-operators.ts`: a Session-specific profile opens bounded XLSX with ordinary formulas and known error values, reads those as empty like the pinned type dispatch, preserves their raw formula/cache/error content, and requests recalculation on load when another cell changes. It refuses formula/error edits, shared/array formulas and structural changes in a formula-bearing workbook instead of computing or reinterpreting formulas. Maintenance import retains its strict refusal. Existing style indices/parts survive edits. Single-run text may be replaced; multi-run edits preserve original UTF-16 boundaries and formatting, with copy-on-write for shared strings. Calendar-date edits preserve the original fractional day; time-only/elapsed-time cell reads/edits refuse instead of returning a misleading number.
- Sources: original Driver 1.3.36 `Session.HTML:100–129`, pinned `XFExcelFileOperator.java:58–167`, OOXML worksheet/cell/shared-string/number-format representation. Native help specifies date strings, not formula evaluation or an elapsed-time conversion; fractional-day retention is a Web policy. Remaining: `.xls`/BIFF, formula editing/evaluation/structural rewrites, richer XLSX parts including drawings/macros/external references, rich phonetics or ambiguous run redistribution, time-only/custom-locale formatting and exact native/date or Excel recalculation comparisons.
- Unit: `application-file-operators.test.ts` covers staged/atomic effects, strict maintenance read path, shared rich runs and independent references, formula/error and style/fraction preservation. `workspace-files.spec.ts` adds a Driver execution/download scenario, not run.

## S18 — partial

- `application-session-copy.ts` adds bounded DECIMAL/NUMERIC copy when the value survives legacy Double conversion unchanged; all source values are checked before REPLACE can clear the destination. `application-script-environment.ts` validates the three documented call shapes while using the existing XF000 transaction control. Same model metadata, ADD/REPLACE/MERGE, commit-each defaults and explicit Session checkpoint/rollback behavior. Unit: `application-session-copy.test.ts` now exercises nested XF000 in both runtime graphs, default checkpoints, exact decimal copies and refusal before a delete. Existing `session-m2-apis.spec.ts` runs the manual-commit MERGE from an Editor-authored script.
- Source: `Session.HTML:61–91`, pinned `Session.java:3775–3984,4171–4247`, `XFUtility.java:843–929`. Source SELECT has no ORDER BY; choosing an arbitrary truncated prefix remains a visible refusal. Derby per-table compression has no transaction-safe SQLite equivalent (database-wide compaction is not a substitute). Direct LoginScript/table-rule calls, preview/evaluator transactions, external sub-DB behavior (D2), self-copy, physical aliases, precision-changing decimals, binary/LOB and rare SQL-literal behaviors remain refused or unverified as described in `M2-APIS.md`.

## Focused scope and existing consumers

| Change | Direct consumers and risks | Test impact / remaining verification |
| --- | --- | --- |
| XF000 checkpoint dispatch and copy bridge | Standalone and workspace XF000, nested Session calls, existing explicit commit/rollback, timer/evaluator guards | `application-session-copy.test.ts` exercises both graphs, staged MERGE/rollback and nested copy. Existing evaluator/owner/timer sweeps and `session-m2-apis.spec.ts` deferred to integration gate. |
| XLSX cell/style profile | Session file operator through both XF000 graphs; shared codec for Editor maintenance import; S19 workspace revision/commit/download | `application-file-operators.test.ts` covers strict import refusal vs operator behavior, workspace publication/stale revision and both guest paths. `workspace-files.spec.ts` added; `maintenance-exchange.spec.ts` remains integration coverage. R32 writers unchanged. |
| Namespace parser and JSON adapters | Session LoginScript/XF000/borrowed-rule VMs; definition and workbook XML parsers still default to non-namespace profile | `application-session-data.test.ts` checks LoginScript and namespace/JSON results, `application-file-operators.test.ts` exercises default parser, `session-m2-apis.spec.ts` exercises authored Driver path. Full import/borrowed rule regressions deferred. |
| Random, digest and transfer bindings | Shared Session host API, secret-safe property projection, Linux/Windows/Mac providers, standalone and retained execution, signed-byte Map returns | `application-session-data.test.ts` and `application-script-compatibility.test.ts`; existing signed-column carrier unchanged. `execution.spec.ts` extends Browser dialog/reload coverage; no full/browser/provider/native run here. |

## Bulk verification

- Node 24.19.0: `npm run check` passed (0 errors, 20 existing warnings).
- `npx vp test run` selecting only the four changed unit files listed above: 44 passed. No Playwright, full suite or gate run.
