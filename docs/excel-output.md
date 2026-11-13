# R32 — retained-screen Excel OUTPUT

## Source contract

Read-only originals: worktree-root `.orchestration/sources`, pinned Driver source
`6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`. HTML is Shift-JIS; line numbers below
are original file lines, not a rewritten specification.

| Source | Observed behavior |
| --- | --- |
| `driver/help/Function100.HTML:23,124`; `XF100.java:964–967,1316–1318,1373–1375,1649–1908` | Configured OUTPUT is available as function button/key and table popup. A real XSSFWorkbook contains visible columns, sequence numbers, current table-model rows/order, captions/widths, filter remarks, number formats and row colors. It does not rerun a database list query. |
| `driver/help/Function200.HTML:22,81`; `XF200.java:1554–1556,1864–2070` | Export the panel's visible fields/current values. Caption spans A:B, value spans C:I, multiline fields are merged vertically; colors/typed numeric formats are retained. Dates are **text**, using `session.getDateFormat()`, not Excel serial dates. |
| `driver/help/Function300.HTML:20,135`; `XF300.java:1504–1507,1903–1905,2012–2014,2739–2941` | Header caption/value structure (A:B/C:G), spacer, then **selected tab** column headings and its current table-model rows. Popup delegates to the same OUTPUT action. |
| `driver/help/Function310.HTML:88`; `XF310.java:2273–2275,3098–3297` | First 24 header fields, visible fields only; A:B/C:G structure, spacer and current editable detail model. `cellsEditor.stopCellEditing()` captures current input; OUTPUT is not UPDATE. |
| `driver/help/Function110.HTML:145`; `XF110.java:889–916,1295–1297,1489–1693`; `XeadDriver/src/xeadDriver/XF110_SubList.java:1198–1224,1600–1602,2208–2401` | Other valid OUTPUT owners: main XF110 includes sequence + selection marks + current columns + filter remarks. Edit sublist includes first 24 batch fields, spacer, current editable rows. |
| `XeadDriver/src/xeadDriver/XFUtility.java:1733–1797` | Images are workbook pictures anchored to cells; PNG/JPEG/GIF/BMP are recognized. Legacy file-path reads are not suitable for the Web security boundary. |

The native handlers browse the generated XLSX, append `XLSComment1` on success or
`XLSErrorMessage` on generation error, and normally keep the function open without
changing its return map. The Web equivalent downloads the response and presents a
status/error while retaining the same execution step. It intentionally does not
reproduce native null-file exceptions, temp-file paths, or local-file browsing.

## Implemented unblocked criteria

- Generic XF100, XF200, XF300, XF310, and XF110 main/edit projections from the retained
  runtime offer; current form/aggregate/batch drafts are overlaid without CHECK,
  save, rule execution, business-data reread, commit, or reply/step consumption.
  Successful precision-loss diagnostics are retained in the run log as well as the
  download notice, without duplicating the same warning on repeat OUTPUT.
- Definition-resolved OUTPUT slots, restrictions and function keys. XF100/XF300
  table popup offers the same configured OUTPUT actions; ordinary buttons remain
  accessible on narrow screens. Imported and Web definitions share this dispatch.
- Current visible page/order/columns/captions/widths; active XF200/XF300 tab only;
  script visibility/captions/colors and choice labels. XF110 exports selection marks
  and unsaved batch header fields; XF310 omits staged deletions and includes additions.
- Real ECMA-376 XLSX ZIP parts, merged header/detail structure, typed numbers,
  exact text/leading zeros, canonical date text, null cells, multiline text, alignment,
  system font, grouping/scale/percent/NO_EDIT/HH_MM and color styles. Exact numbers
  are converted to numeric doubles at the Excel export boundary, matching native
  `Double.parseDouble` (`XF100.java:1847–1848,1877–1878`). If the serialized numeric
  value differs from the exact input (including percent scaling), the download and
  run messages visibly warn about rounding. DB, retained screens/drafts and PDF
  keep their exact values. Numeric SQL NULL projects to Excel zero with the field's
  numeric format (`XF100.java:5367–5383,1847–1848,1877–1887`; FIX-1112a /
  O09-1111A-12), without replacing retained/DB NULL or nonnumeric blank cells.
  FIX-1113a / O09-1113A-06 projects XF110 **column** NULL DATE to an empty
  **string** cell, not a blank cell (`XF110_SubList.java:6432–6438,2584–2596`); source and Web
  captured selected-row workbooks compare type/value/@ format on both routes.
  DB/draft NULL and pending D18 XF200 export-clock behavior (-07) are untouched.
  XF110 BatchFields use a different internal-DATE conversion writer
  (`XF110_SubList.java:2491–2492`); their NULL clock-date case is also parked for
  D18, and the Web's existing blank-cell behavior is preserved (review RV02).
  Nonfinite results fail explicitly; NO_EDIT/HH_MM remain text.
- PNG/JPEG/GIF/BMP pictures come only from the owning project's asset table, using
  `resolveAsset` path/case/Unicode rules and `ImageFileFolder`; pictures/media are
  embedded, not linked. No filesystem/network fetch or asset migration during OUTPUT.
- Strings always use `inlineStr`, never formulas/hyperlinks/external relationships.
  Literal SpreadsheetML `_xHHHH_` sequences are underscore-escaped (including overlaps),
  separately from XML entity escaping, so reading the workbook preserves the original text.
  Unsupported binary values, invalid numeric values/colors/XML scalars/image formats,
  missing/unsafe assets and unsupported formatting markers fail explicitly.
- Owner/project/runtime-user checks precede generation; current waiting step and
  enabled OUTPUT slot are mandatory. Stale/terminal/cancelled operations fail; a
  replay on the same live snapshot is a safe repeat read. Requeries/new dialogs get
  their ordinary runtime step checks. No generated server files or replay URLs exist.
- Strict JSON request, 2 MiB input limit; 100,000 rows / 500,000 cells / 512 columns;
  32,767 UTF-16 units per text cell; 16 MiB text; 2,048 styles; 1,000 picture anchors,
  each image 8 MiB and total media 16 MiB; final ZIP 32 MiB. Limits diagnose, never truncate.
  Projection checks cardinality before constructing row cells; metadata and images
  are cached per output request. File names avoid path separators, control characters,
  Windows device names, trailing dots and split surrogate pairs. Responses are no-store.
- Browser AbortController cancels abandoned delivery; temporary anchor removal and
  blob-URL revocation occur even on click failure. XF310's dirty-navigation guard
  permits blob downloads without discarding its draft or prompting to leave.

Modern pagination is deliberate: export the displayed page for XF100/XF300/XF110
main and the current 50-row edit page for XF110, not unseen pages fetched separately.
XF310 exports its current staged row collection. Header row spans use row height
rather than reproducing Swing's repeated physical worksheet rows; functional text,
merges and header/detail separation are preserved.

## Integration APIs (R15 / I08)

- `ProjectStore.outputExecutionExcel(projectId, executionId, ExcelOutputInput, client)`
  uses the same execution ownership lookup as reply/query/cancel. Returns
  `{ bytes: Buffer, filename: string, warnings: string[] }`.
- `POST /api/projects/:id/execute/runs/:executionId/output/excel` returns XLSX bytes,
  safe UTF-8 Content-Disposition, `Cache-Control: no-store`, `nosniff`, and optional
  percent-encoded `X-Xtea-Output-Warning`. Errors are ordinary JSON. No session or
  frame state is returned/replaced. Sending an OUTPUT button to `/reply` is rejected
  with a diagnostic directing clients to file delivery, before consuming the step.
- `ExcelOutputInput` (`@xtea/model`): `{ stepId, source, values, aggregate?, edits?,
  batchValues?, columns? }`. `source` is the final runtime button ID. `values` and
  XF110 edits/batchValues use scoped sources. Each edit is the shared strict execution
  row contract `{ key, revision, values }`; its key/revision must match the visible offer. `aggregate` is the normal AggregateWrite
  contract with local header/detail field IDs; keys/revision/offerRevision are checked.
  Optional columns must be a complete permutation of the visible source set.
- `applicationExcelOutput(document, dialog, input, selectionPage?, resolveImage?,
  formatDate?)` is a pure screen projection except for the explicitly supplied image
  resolver. `ExcelDateFormatter(value: string, code: string): string` is the I08 hook;
  close over I08's explicit timezone/clock context. Source XLSX date cells remain text.
- `resolveOutputAsset(db, reference, folder)` in `runtime-output-assets.ts` is a shared
  read-only asset seam suitable for PDF too: `{ mime, bytes }`, owning project connection,
  exact path/Unicode/case resolution, 8 MiB per image, no migrations/host/network reads.
- `excelWorkbook(ExcelSheet): Buffer` is independent of runtime/DB; `ExcelCell` supports
  literal scalar, format, color, heading, alignment, and embedded `ExcelImage`.
- `downloadRuntimeFile(url, input, signal?): Promise<string>` in Web is reusable by R15:
  authenticated same-origin POST, browser file download, warning string and cleanup.
  PDF should supply its own response Content-Disposition; no common reply-schema
  expansion or XLSX/PDF format guessing is needed.

Common edits were kept to an adjacent execution output method/store wrapper/server
route, OUTPUT button availability and launcher dispatch. PDF remains owned by R15;
no PDF runtime/layout or ledger state was changed here.

## Concrete dependency blocker / compatibility limits

**Configured native DateFormat still requires I08 integration.** In this revision
there is no shared EditCodes implementation to call. `XF200.java:2055–2058` explicitly
uses `getUserExpressionOfUtilDate(..., session.getDateFormat(), false)`; exporting
raw ISO for a configured Japanese/other native code would silently violate that
contract. Such nonempty DATE values therefore return an explicit I08 diagnostic
until the sixth `applicationExcelOutput` argument is supplied. A unit test covers
both the diagnostic and the typed formatter hook. Recommended option: after I08 is
integrated, wire its deterministic date formatter at `ScriptExecution.outputExcel`
and add cross-owner code/era-boundary cases; do **not** hand-rewrite dates here.

Binary workbook values and unknown EditCode/BARCODE markers remain diagnosed, not
silently dropped. The source's Excel paths do not define a separate barcode renderer;
I08/R16 own barcode/report integration. WebP project assets are not an Excel-supported
picture encoding in this adapter and must be converted to PNG/JPEG explicitly.

This is implementation self-check evidence, not independent review, a ledger
promotion, native-binary compatibility certification, or Windows/Mac completion.

## Review 1 disposition (implementation self-check)

Reviewed report: `.orchestration/1015b4-r32-review1.md`, target `b550c4e`.
All five findings were validated; this table records fixes, not independent re-review.

| Finding | Fix and direct regression evidence |
| --- | --- |
| RV-R32-01 | Reproduced browser edit-stage OUTPUT failure. Reused the strict ordinary execution edit schema (including revision), and checked row key/revision/duplicates against the current visible offer. Browser test now selects XF110 rows, enters edit stage, changes detail and batch inputs, downloads actual XLSX, replays the actual UI payload, rejects missing/forged revisions and unknown attributes, and proves unchanged pending state/commits/stored rows. Store tests now parse the API schema too. |
| RV-R32-02 | Reproduced focused `1,234.50` function-key download failure. The projection uses shared string-only `recordInternalValue`, then existing display/precision handling; no blur, draft write, business update or round-trip through binary64 for exact stored decimals. Unit cases cover grouped decimal, percent, HH_MM, NO_EDIT and >15-digit input; browser F6 is pressed on the focused numeric input and proves its focus/draft and stored exact decimal survive. |
| RV-R32-03 | Reproduced changed values with independent SpreadsheetML string readback. Protected each literal `_xHHHH_` introducer, including overlapping tokens, before XML serialization. Readback tests cover escape-looking text, CR/NUL/surrogate-looking tokens, XML entities, actual Unicode/line breaks and formula-like strings; formulas/links remain absent. This is standards-level readback, not a claim of an Excel desktop run. |
| RV-R32-04 | Reproduced absence of the precision warning inside the active modal. Passed the notice into the current screen/aggregate editor instead of the inert launcher background; removed fixed-position/z-index workaround. Every screen-owner browser test now checks the success/precision warning inside the still-open native `:modal`, including narrow layout/repeat downloads. |
| RV-R32-05 | Reproduced 140px instead of 192px default columns. Workbook widths now use `screenColumnLayout` (including its shared near-edge alignment), resolved before optional column permutation. Regression checks both unspecified 192px and explicit 210px widths in actual workbook bytes. |

No I08/R15 branch code was imported or wired. Configured native DateFormat remains
explicitly diagnosed pending coordinator integration. Use the task gate JSON for the
fix revision; isolated test runs alone are not its acceptance evidence.

## Review 2 disposition (escalation implementation self-check)

Reviewed report: worktree-root `.orchestration/1015b4-r32-review2.md`, target `5d88775`.
RV-R32-06 is fixed without replacing the candidate or the five prior fixes.

- Source: `XF100.java:556–559` constructs every Column separately;
  `XF100.java:1741–1743` uses each corresponding header rectangle's width for XLSX.
  A shared DataSource is not column identity.
- Replaced the source-keyed width map with shared layout cells retained per column
  occurrence. Width, field definition and caption travel together through the existing
  optional source permutation; no application IDs or new dispatch paths are involved.
- Direct red/green: the imported duplicate-DataSource runtime test originally read
  widths `[6, 50, 50, 192/7]` instead of `[6, 30, 50, 192/7]` from real XLSX bytes.
  It now retains 210px/350px independently, with distinct captions and repeated values.
  The original nonduplicate import and 192px/210px regressions remain, with an added
  reversed-column width check. Local reproduction logs: `.scratch/r32-rv06-red.log`
  and `.scratch/r32-rv06-green.log`; acceptance is the fix SHA's task gate JSON.

This is implementation self-check, not a third independent review. I08/R15/R16
integration obligations and the explicit compatibility limits above are unchanged.

## Verification entry points

- `packages/storage/src/application-excel-output.test.ts`: real ZIP central-directory,
  sizes/CRC/worksheet/style/media reads; every screen owner; unrelated imported catalog;
  active visibility, typed/exact/current draft values, colors, selection/batch headers,
  repeat/parent survival, rejected foreign/project/stale/disabled requests, quotas,
  asset isolation and explicit I08 hook/diagnostic.
- `apps/web/src/runtime-download.test.ts`: response/error/cancel handling and cleanup.
- `tests/e2e/excel-output.spec.ts`: actual downloaded XLSX bytes, all five screen types,
  structurally unrelated imported catalog, popup/key/control dispatch, visible order/filter,
  unsaved inputs, repeat/frame survival, failure recovery, ownership/stale API and narrow UI.
- Required gate: `npm run gate -- --spec tests/e2e/excel-output.spec.ts`.
  Revision-specific verdict belongs in `.scratch/gate/<sha-prefix>.json`.
