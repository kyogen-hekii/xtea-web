# Original Driver output methods — batch 1111a

[Capture](driver-outputs-1111a-reference.json), [repeatable procedure](o09-output-capture-procedure.md), [task/impact table](../tasks/O09.md).

- Binary Driver **1.3.36**, compiled pinned **1.3.34**, research runtime **Temurin 8u512-b09**. Probe revision `1ea20b84` (full revision in JSON), immutable [snapshot](../../tests/fixtures/reference-probe/e3f4818b0816abd60aa2d25e7b206944a20e725e5a1a17f6a09e26d93affd925.java). Actual argv, every subprocess, release/executable/JAR/source hashes and original-file stability are retained. No PATH/JAVA_HOME change, downloads, user DB, desktop or distribution of Java.
- **21 artifacts:** eighteen PDF files, two XLSX files and one common generated 2×1 PNG. SHA-addressed files under `tests/fixtures/o09-native-outputs/`; original temporary paths remain in the raw payload. PDF/PNG assets are explicitly excluded in `docs/distribution/materials.json`; XLSX inputs remain test-only, outside distribution.
- `comparedBehaviorEqual=false` is expected for raw paths/PDF IDs/creation metadata/ZIP metadata. Bytes are NOT rewritten to manufacture equality. Ordinary unit readers inspect both versions' real artifacts and compare declared semantic projections against real Web outputs.

## Updated readback disposition (round3)

Output worker741ccbf7 resolves08 (seven actual page memberships) and09 (E2 numeric Double value/type/format); both now have ordinary captured-outcome assertions. Original raw bytes remain unchanged. **Finding12** is separate: `/binary/excelOutputs/0` and `/pinned/excelOutputs/0`, artifact cellE3. Native numeric0.0 with#,##0.00 versus the pre-fix Web blank/self-closing with@. The old readback incorrectly coerced the empty lexeme to zero and could consume the next cell. Corrected parser distinguishes blank; empty numeric lexemes are refused. FIX-1112a now projects numeric SQL NULL as zero at the Excel-only boundary, preserving its numeric format. Finding12 is an ordinary captured-outcome assertion on both routes, not a D16/specification waiver; DB NULL, retained drafts and PDF stay unchanged. Historical checkpoint statements below describe the earlier comparisons.

## Method/source boundaries

Native PDF calls actual `XF290_Phrase`, `XF290.createPDFFileAndGetURI`, header and keyword dispatch, `XFUtility.drawLineOrRect`, image loading/scaling and all six original barcode branches (`XF290.java:392–651,1350–1505`, `XFUtility.java:1693–1728,1856–1935`). Swing/login are bypassed. External display strings, Helvetica font resolution and isolated retained temp-file allocation are injected; `browseFile` throws if accidentally reached. No fetch/event/field-formatter/execute-close equivalence is claimed. Numeric PDF values in this capture are **presentation strings**, not a high-precision numeric-field test.

Native Excel calls real fresh Derby SELECT ordered ID DESC, original `XFTableOperator`, `XF100_Column.setValueOfResultSet/getCellObject/getExternalValue`, and full private `getExcellBookURI` (`XF100.java:1649–1908,5186–5304,5353–5404`). Constructor/column metadata/header bounds are injected, but value hydration, formatting and workbook serialization are original. Exact SQL DECIMAL text and NULL are separately retained with `ResultSet.getString`, avoiding JSON/IEEE coercion. No function event/filter/order-construction/OUTPUT-admission/UI-launch claim.

Native byte integrity is checked before copying and on every read. Real Web created/imported definitions pass through save/apply/ProjectStore execution/retained OUTPUT. No fixture-specific production behavior was added.

## Readback projections

- **Text/numbers:** exact `Value: -1,234.50 / 9007199254740993`, header and one page match. Latin/Cp1252 inspection handles native literal Tj/TJ and Web hex Tj without removing spaces/values.
- **Pagination:** all90 ordered markers and repeated headers/footer page numbers survive, but page membership differs (below).
- **Graphics:** absolute Line/Rect bounds are read with q/Q/cm and page rotation applied; original RGB pixels match and both images are actually drawn. One shared Web XObject versus two native XObjects is resource deduplication, not image loss. Image positions/scaling/layout/typography are NOT certified by this pixel/occurrence projection.
- **Barcodes:** native vector Form rectangles are independently rasterized, and native PDF417 CCITT Group4 bytes are wrapped as TIFF and decoded through libtiff; sharp/ZXing decode the actual native and Web output. EAN8, EAN13,39,128,NW7 and PDF417 decoded values match. No re-encoding of input as expected output. Form sizes/label styling are not equality claims.
- **Excel:** independent central-directory ZIP/CRC inspection reads native shared strings and Web inline strings as the same logical string type. Real cell order/values/types, two decimal-format cells, formula-like safe text, Japanese/newline content, hidden exclusion, NULL-as-zero output and preserved SQL NULL match. Numeric XML lexemes stay strings; only tiny sequence indices are compared as exact JS integers. Header/sequence style/layout differences are not certified as equal.

The first harness failed before publication because `tableModelMain` requires original `TableModelReadOnly`, not DefaultTableModel; corrected before this capture. An inspection prototype confused PDF BlackIs1 with TIFF PhotometricInterpretation; corrected using the actual CCITT dictionary and successful independent PDF417 decode. Initial Web fixture checks also used a locked record API while an execution waited and counted image resources instead of draws; those were fixture/inspector mistakes, not product findings. Raw artifacts were never edited.

## New differences — not D16 waivers

- **O09-1111A-08**, `/binary/pdfOutputs/1` and pinned: native marker counts **14/14/14/14/14/14/6** (seven pages), Web **17/17/17/17/17/5** (six pages). Values/order remain, pagination differs. Renderer/layout compatibility finding, pending coordinator disposition/fix.
- **O09-1111A-09**, `/binary/excelOutputs/0` and pinned, first-row PRECISE/E2: SQL stores `999999999999999999.99`; native hydration converts to Double `1.0E18`, formats `1,000,000,000,000,000,000.00` and exports numeric1.0E18. Web exports exact string `999999999999999999.99` with a visible precision warning. This is a real value/type difference; retaining lossless Web output requires an explicit safety disposition, not a D16/rounding waiver. Do not reproduce native loss silently.

New catalog:28 raw pointers,11 scopes;20 match /4 diff /4 unread with all selected readers passing. Unread: original two temporary image paths and two method-only empty pending-table snapshots; no portable host-path/full transaction equality is claimed.

Whole cases11–13 remain partial: XF390, Japanese PDF fonts, actual image placement/wrapping, all styles/formats/types, malformed/failure/cancel paths and GUI/transaction boundaries remain open. The procedure closes the missing **procedure** for G00.4, not all output compatibility or O09. XF110 grouping/other owners and six audits remain separately tracked.
