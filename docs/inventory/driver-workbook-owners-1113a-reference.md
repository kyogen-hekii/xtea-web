# W07b — original XF110/XF200 workbook owners (1113a)

[Capture](driver-workbook-owners-1113a-reference.json), [procedure](o09-output-capture-procedure.md), [task](../tasks/O09.md).

Producer **ccf5f9fd** committed before final successful `--workbook-owners` run; immutable snapshot `59c812fbf1ff8a1b855138b02ab3cc554881682985c4b610d8bb570c249b0d43.java`. Installed Driver1.3.36 / compiled pinned1.3.34 `6c077773`; approved full-path **Temurin8u512-b09**, actual argv/subprocesses/executable/release/JAR/source hashes and unchanged originals. No PATH/JAVA_HOME change, install/download, desktop, user DB, Java daily dependency or product change.

## Actual path, input and limits

Three actual workbook cases per version; six untouched SHA-addressed XLSX files under tests/fixtures/o09-native-outputs. Synthetic table: IDs001/002/003, Japanese/newline and café text, DECIMAL(12,2) including SQL NULL, DATE2026-03-04/NULL and unconfigured SECRET data. Definition order **TITLE, AMOUNT, DAY, ID**, not table order. Explicit date format en01. All original before/after table values are recorded as JDBC strings/NULL, no double/JSON comparison of SQL decimals.

- **XF110-selected**, `/binary/excelOutputs/0` and pinned: initial main-list selected keys002/001 are injected (the same filtered set Web obtains with search keep, sort ID descending). Actual `XF110_SubList.selectDetailRecordsAndSetupTableRows`, generated selected-key SELECTs, real detail column constructors/hydration and RowNumber storage, original full private `getExcellBookURI` and setupCellAttributesForDetailColumn execute. Sources `XF110_SubList.java:1229–1310,2208–2401,2519–2659,5663–5869,5915–6149`. Native main-list filter construction/GUI admission is **not** measured by injecting its selected keys. Web actually queries→selects→NEXT→edit-stage OUTPUT through ProjectStore; unselected003 remains unchanged.
- **XF200-one/two**, `/excelOutputs/1,2`: real primary-table SQL generator, field constructors, parameter-key fetch/JDBC hydration and full original workbook writer (`XF200.java:1185–1249,1864–2070,4072–4129`). Constructor/login/initial key/EDIT mode and visibility/title/message presentation are injected, not a SQL/key answer override. No original GUI OUTPUT-button or close/caller-transaction claim.
- Headers/editors, temp allocation and date-format context are initialized explicitly. Workbook generation does not change business rows. Web checks all rows through an owned read-only SQLite observer while public unrelated record reads correctly refuse a waiting owner; full pending offer/commits unchanged, no warnings, exact repeat bytes and cancel leaves rows unchanged.

Logical readback validates ZIP CRC, actual cell type/value/format and ordered fields/records. Numeric lexemes compare with exact decimal arithmetic (`0.0` versus `0` is equal numeric value), never JS Number. Shared/inline strings are representations. Native XF110 empty first spacer row and XF200 blank form continuation rows/merged spans are retained in raw bytes/coordinates but not made a physical-layout equality claim; logical nonempty field anchors keep original order. All original/pinned projections agree in this capture.

## Findings

- **O09-1113A-06**, XF110 selected row002 DATE SQL NULL: original actual XLSX D3 is **string-empty**, Web actual D2 is **blank**; both empty value and @ format. External Excel cell type difference, not a silent NULL waiver or the internal draft/component representation14. Two expected-native alarms; scope excludes spacer-row coordinate equality.
- **O09-1113A-07**, XF200 row002 DATE SQL NULL/component null: original full writer passes null to date formatting and exports **the export clock day** (`Fri,11/13/26` in this artifact); Web emits blank. Actual clockDay is recorded before/after every original case, refusing a crossed day. The alarm compares type/format and whether each untouched raw string represents its **own** run day. It does not rewrite native values or pin future tests to a historical wall clock. Ordinary native clock controls validate the original artifact against its recorded context. DB DATE remains NULL on both sides.

Ordinary native assertions independently cover selected set/order, Japanese/newline text, non-NULL DATE en01 value, ID strings, decimal1234.50 and numeric NULL0, nonselected/SECRET row preservation and Web offer/replay effects. Two differences remain explicit test.fails/matrix entries; no fix/waiver or full R32 completion claim.

## FIX-1113a disposition (2026-11-13)

Captured XLSX/JSON/provenance are unchanged. **06 is now an ordinary comparison**
on authored/imported XF110 definitions: NULL DATE exports empty string type/value
and @ format, without mutating the retained offer, rows or replay bytes. The
projection is restricted to XF110. **07 remains unchanged pending D18** (expected
failure and original/Web clock observations retained); its shared reader hash is
refreshed only. See [FIX-1113a](../tasks/FIX-1113a.md).

## Setup triage / remaining scope

Initial fixture put list-only OrderBy on XF200, producing its original order-before-where SQL and a missing-row modal; removed that fixture-only attribute before successful capture. Initial Web wrapper incorrectly supplied a nonexistent second callFunction argument and observed ADD blanks; corrected to actual parmMap.put→single-argument callFunction and added ordinary retained-key controls. An unrelated public record API is not a waiting-frame observer; switched to owned read-only physical rows. None of those setup failures is a compatibility finding.

Other date/edit formats, every field option/row-span/image, all filters, GUI OUTPUT admission/cancel/failure/close and other ExcelFileOperator APIs remain outside this finite projection. W07a's blank-image inline modal and missing-font Session bootstrap continuation are still unverified; this workbook slice does not close them.
