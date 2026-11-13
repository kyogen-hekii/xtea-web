# W07a — actual XF290 fields and output boundaries (1113a)

[Capture](driver-output-fields-1113a-reference.json), [procedure](o09-output-capture-procedure.md), [task](../tasks/O09.md). Producer committed **d5409390** before execution; exact revision/snapshot/argv/JAR/source/runtime/font hashes are in JSON. Installed Driver1.3.36 versus compiled1.3.34 `6c077773`, **Temurin8u512-b09**, not Oracle. Full-path approved research JDK only, no PATH/JAVA_HOME changes, installs/downloads, desktop, user DB or Java product dependency.

## Actual methods and finite inputs

New `--output-fields` profile uses actual **XF290_Field constructors → fresh Derby/XFTableOperator hydration → getExternalStringValueOfFieldByName → original private createPDFFileAndGetURI**. It does **not** override external display strings. SQL NULL and exact DECIMAL/BIGINT lexemes, component internal/display values, before/after rows and actual PDFs are retained. Actual Session font-map lookup consumes explicitly preloaded Helvetica/Cp1252 and existing OFL Noto three-glyph/Identity-H bytes. Font-map bootstrap, isolated temp/image folder, login/Swing construction are injected; no fetch/events/full execute/close/GUI transaction claim.

Relevant pinned source: `XF290.java:392–710` generator/chunks; `:897–954` field external formatting; `:970–1302` field constructor/hydration/component values; `XFUtility.java:1693–1728` image loading/scaling, `:1856–1935` barcode; `Session.java:676–682,1178–1180` font bootstrap/fallback and map lookup. PDF geometry uses displayed page coordinates (native portrait MediaBox+Rotate90 versus Web landscape MediaBox), actual q/Q/cm/Do matrices, 0.01pt rounding tolerance. Font CMap/CID readback comes from delivered bytes. Latin wrapping is compared without discarding business spaces; actual line runs are retained in diagnostic PDF contents.

Nine original cases per version, eighteen byte-preserved PDFs, generated two-pixel PNG, exact undecodable `not an image` bytes and the existing Japanese font input. SHA aliases under tests/fixtures/o09-native-outputs are excluded from distribution with explicit OFL obligations where embedded. Every field case has identical original before/after business rows; actual Web save/apply/record/start/output on authored and imported routes checks the complete retained row unchanged.

## New measured differences — no product changes or D16 waivers

| Finding | Original versus Web / exact capture pointers (both binary/pinned) |
|---|---|
| **O09-1113A-01** | `/pdfOutputs/0`: original nullable numeric fields hydrate to amount internal0.00/display0.0, BIG0 and produce PDF. Web fails before delivery with numeric NULL read error. Native input SQL NULL remains NULL; this is not an Excel boundary or permission to alter stored values. |
| **O09-1113A-02** | `/pdfOutputs/1`: SQL amount999999999999999999.99 survives; original XF290 component becomes0.00 and formats0.0, Web prints1,000,000,000,000,000,000.0. Original/Web BIG9007199254740993 grouped text independently agrees. This now measures the real field path, unlike old injected numeric display strings. |
| **O09-1113A-03** | `/pdfOutputs/2`: both four pages, but original breaks Latin words at spaces/hyphens; Web cuts inside words. Original first line ends `...abcdefghijklmnopqrstuvwxyz`, Web extends to `...012345`; subsequent line/page membership differs. RV05 now compares exact per-page **line arrays reconstructed from delivered text matrices/CTM/baselines**, not flattened page text. Tj/TJ splitting on the same baseline is not a line break; literal business whitespace is retained. An ordinary equal-page/equal-flat-text ab/cd versus a/bcd PDF counterexample prevents vacuity. No recapture or artifact changes. |
| **O09-1113A-04** | `/pdfOutputs/4`: natural/width-only/height-only/fit-box mixed images preserve pixels, count, sizes and y; later absolute x native75.34/84.01/98.01 versus Web79.344/88.008/100.012. Not the already-fixed bottom-boundary flush case. |
| **O09-1113A-05** | `/pdfOutputs/5`: input CODE `日本語 café`; native actual CCITT PDF417 independently decodes raw bytes **2063616682** (unlabelled legacy codepage, Plain text ` caf`+U0082), Web actual vector symbol decodes `日本語 café`. Business payload conversion difference, not font/engine-error-text parity. |

Each is an explicit expected-native test.fails alarm on both routes and a catalog `expectedFailure`/difference entry. Ordinary setup/data/terminal controls are separate; passing alarms remain differences. No policy decision, fix or ledger promotion is made here.

## FIX-1113a disposition (2026-11-13)

The capture bytes/inputs/provenance above are unchanged. Findings **01/03/04/05**
now use ordinary native assertions on both routes: numeric-NULL completion and
unchanged rows, exact per-page line arrays, mixed-image CTMs, and independently
decoded barcode bytes/Plain text. Original iText 2.1.7 explicitly uses CP437
(`BarcodePDF417:1028–1034`, `PdfEncodings.Cp437Conversion:608–677`), not a host
charset; native `日本語 café` payload is `2063616682`. **02 remains an expected
failure pending D18**, with only its shared reader hash refreshed. See
[FIX-1113a](../tasks/FIX-1113a.md) for implementation/evidence; no ledger promotion
or full XF390/native-resource certification is implied.

## Matching projections and honest limits

- `/pdfOutputs/3`: actual repeated 日本語 field wraps onto **four pages**, exact per-page text membership agrees for the three supplied glyphs. Not all Japanese fonts/metrics/glyphs.
- `/pdfOutputs/6`: genuinely missing image is omitted, before/after text remains, zero images/one page and rows agree. Web emits one safe warning; original missing-path ImageIO helper returns null without reaching a modal.
- `/pdfOutputs/8`: original unrecognized file bytes are omitted and text/rows survive. Web public image validation rejects those bytes as image, so the identical bytes are retained as **attachment**, then safely omitted by the real report with a warning. The comparison is delivered omission/text/rows only, **not Web decoder or asset-admission equivalence**. Existing R16 source-backed corrupt-image snapshot tests remain separate.
- `/pdfOutputs/7` blank datasource: original image folder itself is passed to ImageIO; its inline modal throws HeadlessException, stopping the private generator with only `before-resource`. Web safely omits and continues. The partial native bytes/stderr are preserved but **GUI continuation is unread**, not a new product mismatch alarm or a silently matched omission. No attended GUI was used.
- `/resourceBoundaries/0`: actual iText missing registered-file loader throws IOException. Session bootstrap's inline modal then Times-Roman fallback (`676–682`) is source-backed, **not executed** by the constructor-bypassed harness. Actual Web missing registered JP asset outcome is recorded separately, not compared to a fabricated native fallback PDF. This native initialization continuation remains open engineering/authorized-GUI scope, not an absent-JDK or X2/X3 hold.
- Font/image host paths and private generator success do not certify original full-function resource admission, caller commits/cancellation, every image codec or XF390. All such projections stay visible/unread.
