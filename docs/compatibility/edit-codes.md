# I08 — shared EditCodes / barcode integration

## Source and scope

Read-only source root: worktree-root `.orchestration/sources`.

- `driver/help/EditCodes.HTML.utf8.txt`: all 16 date codes, six numeric print codes, six barcode types.
- `XeadDriver/src/xeadDriver/XFUtility.java:1398–1542`: integer/double edit patterns; integer `size` is unused. Explicit double codes with scale 1–4 select that many places; >=5 caps at five. Empty code **or scale 0 (any code)** keeps the initial one-place/trailing-minus pattern. DecimalFormat's default rounding is HALF_EVEN.
- `XF290.java:933–934`: decimal report values are parsed with `Double.parseDouble` before editing. Report rounding must therefore use the parsed binary64 value, not the original exact decimal digits.
- `XFUtility.java:1544–1680,2418–2481`: explicit date patterns, Thursday `Thur,`, Japanese weekday after the optional time, empty code ISO with seconds and **unpadded millisecond integer** (`S`).
- `XFUtility.java:2483–2558`: string conversion can return null or leniently roll invalid days. A null passed to the formatter means current date/time, not a blank field.
- `XFUtility.java:1892–1937`: iText EAN8/EAN13/39/128/Codabar/PDF417 dispatch; `XF290.java:586–594`: omitted barcode type is NW7.
- `XF290.java:896–953`: DataSource semicolon format override; date falls back to System DateFormat; INTEGER NO_EDIT/ZERO_SUPPRESS bypass numeric edit codes; KUBUN uses its external label.

No original sources changed. No report execution/layout, delivery, spreadsheet OUTPUT, or ledger changes here.

## Exact APIs for R15 / R16

Text/date/data (server **and** browser): import from `@xtea/model`.

```ts
export type EditCodeContext = {
  now: () => Date;
  offsetMinutes: number; // integer minutes EAST of UTC, -840..840
};
formatEditDate(value: string | Date | null, code: unknown,
               context: EditCodeContext, withTime?: boolean): string;
formatEditNumber(value: string | bigint | null, code?: unknown,
                 options?: NumericEditOptions): string;
formatEditData(value: string | null, spec: EditDataSpec,
               context: EditCodeContext): string;
formatReportField(field: ModelField, value: string | null,
                  options: ReportFieldEditOptions): string;
```

- `dateEditCodes`, `numericEditCodes`, their union types, validators, `CivilDateTime`, and `formatCivilDateParts(parts, code, withTime?)` are exported too. Unknown codes throw `EditCodeError` with typed `kind`.
- R15 `&Text(...)`: use the literal text directly (no numeric coercion).
- R15 `&Date(code)` / `&DateTime(code)`: `formatEditDate(null, code, context, withTime)`. Capture the invocation clock once. Resolve the timezone offset for that instant in the caller (including DST); there is **no ambient timezone lookup** in shared editing. Context clock is not read for supplied values.
- Civil ISO strings `YYYY-MM-DD[ HH:mm[:ss[.SSS]]]` do not shift zones. `Date` objects are instants and use the explicit offset. Empty string stays empty; null means now **only in formatEditDate**. Invalid dates/zero dates throw rather than silently becoming today.
- R15 `&DataSource(source;format)`: resolve the metadata/value, then call `formatReportField(field, rawValue, { context, format, systemDateFormat, externalText })`. DATE uses the first ten stored characters, matching XF290. An omitted/empty date override uses `systemDateFormat`. Numeric omitted/empty code retains the initial source pattern (decimal: one place/trailing minus, irrespective of field scale; integer: a0). Explicit numeric/date codes are validated. Null data fields stay blank. KUBUN/other external labels can be supplied with `externalText` (including empty string), which bypasses scalar editing. YMONTH/FYEAR/MSEQ require their already-resolved externalText, otherwise an explicit error; this hook does not invent another specialized field implementation.
- Numeric input is an exact decimal string or bigint, **not JS number**; signs are leading on input. Integer/decimal is explicit (`kind`), no size clipping. Integer presentation stays exact, including full 64-bit values.
- Decimal `scaleMode: 'source-report'` (also the default) parses to binary64 **only for presentation**, then rounds HALF_EVEN through the shared `inputNumericText` adapter. For example `2.675` at scale 2 with a1 prints `2.67`, and `9007199254740993.00` prints `9,007,199,254,740,992.00`. Neither changes the original field/record value. Explicit codes use source scale 1..5; empty code or scale 0 uses the entire initial one-place/trailing-minus pattern, including its separators and sign placement.
- `scaleMode: 'exact-display'` never converts through binary64: exact decimal HALF_EVEN, full supplied panel scale (bounded to 10000), no report cap/fallback. The same two inputs at scale 2 print `2.68` and `9,007,199,254,740,993.00`. PERCENT retains the draft's own fractional scale. Carry and negative rounded zero are retained in both modes. This distinction implements source rounding; [ADR 0006](../adr/0006-java8-floating-point-text.md) is **not** an allowance for a different rounded value or storage precision.
- Null/empty fields are blank; zero is printed. Invalid syntax, codes and scales throw typed errors. Input length/scale limits prevent unbounded allocations; non-finite report Double conversions produce a range diagnostic.

Barcode (separate entry avoids bundling the encoder into every UI):

```ts
import { encodeBarcode, barcodeSvg, eanCheckDigit,
         type BarcodeRenderData } from '@xtea/model/barcode';
const data = encodeBarcode(rawValue, type); // omitted type => NW7
// data = { type, value, width, height, rectangles: [{x,y,width,height}, ...] }
```

- All dimensions are X-module units with top-left origin and included quiet zones. R16/R15 can scale uniformly and paint black rectangles on white; PDF bottom-origin conversion belongs to the renderer (`pageY - (y + height) * scale`). No PDF library, fonts, browser canvas, fetch or filesystem is required. `barcodeSvg(data)` is an optional SVG convenience. Human-readable labels/placement belong to the report renderer, not encoded bars.
- Offline pinned MIT `bwip-js@4.11.4` generic encoder; raw BWIPP widths are transformed to iText's 2:1 Code39/Codabar default. Linear quiet zones are 10 modules; PDF417 quiet zones 2 and row height 3. Different valid Code128 compaction/PDF417 layout choices may produce different bars, but decode to the same data.
- EAN8/EAN13 require **full 8/13 digits including a valid check digit**; no silent length padding or digit replacement. `eanCheckDigit` computes a check digit from 7/12 payload digits. iText helper passes a full field unchanged; this adapter additionally rejects incorrect check digits rather than drawing an invalid symbol.
- 39: uppercase ASCII, digits, space and `-.$/+%`; no `*` sentinel in input; optional checksum off. 128: ASCII 0..127 (including controls), mandatory symbol checksum generated by encoder. NW7: uppercase-normalized A/B/C/D start/stop, interior digits and `-$:/.+`, optional checksum off. PDF417: encoder-generated error correction; ASCII is literal, non-ASCII is explicit UTF-8 ECI 26; malformed Unicode rejected. Literal carets cannot inject encoder instructions.
- `BarcodeError` has typed `kind` (`type`, `value`, `capacity`). Input over 4096 characters is rejected; symbology/encoder capacity limits may be lower (e.g. BWIPP Code39 limit 500, PDF417 finite codeword capacity). Help's “no length limit” is not a physical barcode capacity guarantee.

## Existing consumers wired

- Storage's existing `formatCivilDate` is now only a session boundary adapter to shared `formatCivilDateParts`; all `session.formatDate/getToday/getTodayTime/getTimeStamp` paths share the formatter. Existing session behavior intentionally captures **server-local current clock** at that boundary, while civil arithmetic remains UTC. Report callers must supply their own explicit context instead of using that session boundary for instants.
- Existing PERCENT field presentation uses the shared exact numeric editor, preserving the panel's full fractional string and raw values on focus. `recordDisplayPresentation(field, raw)` returns `{ text, error? }`; presentation failures retain **the original raw text**, with an associated local alert/`aria-invalid` in `RecordInput` and a local alert in read-only `FieldDisplay`. The string-only `recordDisplayValue` wrapper also retains raw text instead of throwing. A display error never truncates/replaces the draft or validates/saves it. NO_EDIT, ZERO_SUPPRESS and HH_MM retain their existing control behavior.
- Read-only ordinary lists, selection/prompt lists, headers, detail tables and batch lists use `FieldDisplay`: DATE follows System DateFormat through the shared adapter, choice labels bypass it, invalid/unknown formats stay visible with an alert and retained raw value. Native editable date inputs remain ISO, not a locale-formatted string in `input[type=date]`.
- Editor's System DateFormat selector is generated from shared codes and shows deterministic source-correct examples. Imported unknown codes remain visible; applying an inspector edit with an invalid format produces a diagnostic, not silent replacement.
- **Integration handoff:** R15 must invoke the documented text/date/data hooks; R16 must paint the returned barcode rectangles in its graphic consumer. Their branches are not assumed present here. Report runtime integration must be checked on the integration candidate, not inferred from helper tests.
- **Absent consumer:** no XF390 executable consumer is supplied by this item. It remains unsupported and owned by R23/R24; reuse these adapters when that consumer exists. No sample-specific dispatch has been added.

## Discrepancies / compatibility limits kept visible

1. Help examples mix 2010/2001/01 and use 水 on 2010-06-17, which is 木. Help spells Thursday `Thr`; source uses `Thur`. Shared examples/tests use the actual date/weekday and source spelling.
2. Help omits month zero-padding in jp20/40/50 examples, but source uses `MM` and `dd`. All source-pattern padding is retained; era year 1 is `01`, not 元.
3. g0/g1 source uses Java DecimalFormat pattern syntax as though grouping/decimal symbols were localized, and a1/j1 >=5 negative patterns contain an internal sign (`#,-##0` / `#,▲##0`). Those malformed/inconsistent patterns are not reproduced as exceptions or misplaced signs: the six documented print meanings take precedence for these cases. HALF_EVEN, report scale cap/default, default a0 and integer size behavior follow source. This is an explicit correction, not a claim of bug-for-bug compatibility.
4. Source conversion is lenient and a null formatter argument can accidentally print today's date for invalid data. Web civil validation remains strict (including all-zero dates); null-now and null-field are separate typed APIs. The generic nullable formatter remains separate from owner components. FIX-1113a follows actual XF290/XF390 header hydration: XFTableOperator converts SQL NULL to empty text and numeric components expose zero without rewriting DB NULL. XF200 empty-DATE export-clock behavior remains pending D18 (O09-1113A-07).
5. Modern era boundaries are deterministic (Taisho, Showa, Heisei, Reiwa). The preexisting Web Meiji lower bound 1868-09-08 is retained; earlier Japanese-era formatting explicitly errors. Exact historical Japanese-calendar behavior depends on the old JDK and is **not verified**; proleptic Gregorian non-era output supports years 0001..9999. Do not label historical era equivalence verified without a distribution/JDK probe.
6. FIX-1113a resolves the PDF417 charset through the locally cached, hash-pinned iText 2.1.7 source archive (provenance in [report-pdf-runtime.md](../report-pdf-runtime.md)). XFUtility.java:1928–1933 calls BarcodePDF417.setText(String):1028–1034, which explicitly uses CP437; PdfEncodings.Cp437Conversion:608–677 retains ASCII, maps its high-byte table and drops unmappable characters, without ECI. The shared Web adapter now matches that output-only conversion, independent of OS defaults, while leaving stored/input metadata intact. O09-1113A-05 compares actual native/Web decoded bytes `2063616682` and Plain text for `日本語 café` on authored/imported routes. Other symbologies and ASCII retain independent decode evidence; this is not every-symbol geometry or every-character native certification.
7. Original GUI/distribution behavior, Windows/Mac printing and recovery are not claimed verified by these self-checks. Review 1 covers the prior `4fc7984d19e5` revision; the fixes below are implementation self-checks, not an independent re-review of the new revision.

## Criteria / evidence

| Task criterion | Implementation and checks |
| --- | --- |
| 1. All 16 date codes, clock/time, weekday and boundaries | `packages/model/src/edit-codes.ts`, `edit-codes.test.ts`; existing storage session date tests; strict zero/invalid/null cases and multiple host TZs |
| 2. Six numeric codes and source-report/exact-display rounding | Same shared module/tests plus `edit-codes-review.test.ts`: every code, exact long extremes, Double/exact decimal boundaries, HALF_EVEN ties, negative zero, empty code across scales, scale 0 across codes, cap >=5, null and invalid cases |
| 3. Six reusable genuine barcodes | `barcode.ts`, `barcode.test.ts`: independent pinned `zxing-wasm@3.1.5` / ZXing-C++ decoding of rasterized **public rectangles**, native CP437 PDF417 (including unmappable Japanese), controls, all alphabets, checksum/length errors and EAN structure |
| 4. Display wiring and report interfaces | Shared storage boundary, `FieldDisplay`, PERCENT display, `report-edit-value.ts` and tests; R15/R16 hook contract above; XF390 absent owner visible |
| 5. Editor/API/UI regression | `tests/e2e/edit-codes.spec.ts`: normal display, exact raw API values, editable ISO/focus values, every selector code, imported invalid-code diagnostic, save/reload/apply, script date display; oversized PERCENT blur/rejection/reload retains that draft and other unsaved fields, explicit cancel proves unchanged storage, corrected exact values save successfully with no page errors |

### Review 1 dispositions (implementation self-checks)

The direct `edit-codes-review.test.ts` regressions initially reproduced **18 failures out of 25 cases** on `4fc7984d19e5`, before production changes. The pinned sources above were re-read; no original source, review report, ADR, or ledger was changed.

- **I08-RV-01 fixed:** source-report pattern selection now preserves the complete initial pattern for empty code and scale 0. Table-driven tests exercise eight scales for empty code and all six codes/empty code at scale 0, through both numeric and report-field hooks.
- **I08-RV-02 fixed:** report decimal rounding reuses the existing binary64 HALF_EVEN adapter, moved unchanged into dependency-free `numeric-text.ts` and re-exported at the existing API. This avoids importing application schemas into the shared edit-code module. Direct tests separate report from exact-display outcomes for `2.675`, both tie directions, negative values/zero, carry boundaries and values beyond binary64's exact integer range. Exact integer/display/storage expectations remain; the old decimal-string tests explicitly exercise exact-display, with source-report fallback/cap checked separately.
- **I08-RV-03 fixed:** shared safe presentation retains raw over-limit drafts and returns local diagnostics; editable/read-only React consumers expose them without unmounting. Unit tests exercise recovery, diagnostic association, and preservation of an explicit caller `aria-invalid=false` after correction. Existing schema-history/native-import and batch CHECK regressions also cover dependency initialization and the existing accessibility contract. The E2E covers a 10,001-digit draft in a retained generic form, another unsaved Japanese text field, exact large decimal values, rejected save, reload, explicit cancellation/storage checks, and correction/save. Stateless raw-record reads remain blocked during retained execution as required by their existing contract.

Gate evidence is `.scratch/gate/<committed-sha-prefix>.json` from `npm run gate -- --spec tests/e2e/edit-codes.spec.ts`; consult that verdict, not this document, for check/test/build/E2E outcome.
