# R15 — single-record PDF runtime and integration contract

XF390's multi-block extension reuses this infrastructure; see [R23 engine evidence and remaining R24 boundaries](header-detail-report-runtime.md).

Candidate implementation; no capability-ledger promotion or independent-review claim.

## Source contract

Read-only originals under worktree-root `.orchestration/sources/`:

- `driver/help/Function290.HTML` (Shift_JIS, decoded for inspection): lines 23–26 caller processing keys; 40–45 paper/orientation/margins/footer; 51–58 ordered HEADER/PARAGRAPH, one-row border versus two-column multirow header, spacing; 62–90 keywords and PrintFont; 123–183 read algorithm.
- `XeadDriver/src/xeadDriver/XF290.java`: 163–312 ordered phrase/field/script/reference dependency preparation; 321–338 successful close commits, native cancel returns 01; 392–494 PDF page/margins/footer/paragraphs; 496–545 header forms; 547–630 text/data/system/date/graphic keywords; 634–706 primary BR and AR reference phases; 892–954 external field formatting (I08 boundary); 1163–1244 physical loads/internal values; 1286–1345 getter/current-old-value, no-op controls and color; 1368–1402 indents/spacing; 1404–1477 keyword parsing/font/style; 1763–1781 processing keys.
- `XFUtility.java`: 1784–1853 paper selection; 1856 onward graphics (R16); 2567–2587 six field colors; 6908 comment-free script dependency extraction; 6892–6943 event matching.
- `Session.java`: 671–682 PrintFont ID/PDFFontName/PDFEncoding; 1178–1179 resolver.

The help promises LETTER while the pinned `getPageSize` omits it. This candidate follows the explicit task/help LETTER dimensions, not the pinned fallback-to-A4 bug. Help shows a comma for Barcode, while pinned parsing uses semicolons; token arguments use the pinned semicolon form. No live original-Driver or Mac comparison was performed.

## Criteria disposition

1. **Available criteria implemented:** native import/export and Web editing use the existing canonical `ModelFunction.phrases` and attributes; existing source-tree/future metadata survives. The canonical editable array wins after import's native `Order` sort, so moving a phrase changes runtime order without reviving old attribute snapshots. Added paper/direction/margin/key and alignment/style validation; runtime also validates keyword/source/layout/font settings. Unit import-save-export-reimport checks future metadata and both indents.
2. **Available criteria implemented:** XF290 dispatches in `ScriptExecution` on the existing connection. `readReportRecord` runs BR then AR BR(), BR(alias), successful AR(alias), AR(); no native-nonexistent terminal AR/empty replay. It selects phrase/script-used reference definitions and backward key dependencies, clears reference values before lookup, uses retained field/instance state, and sees caller-uncommitted writes. Field controls match XF290's read-only/no-op interface, current-value oldValue and mutable color. Missing key, nonunique record, unsupported phase and rule exceptions are explicit failures without an implicit success checkpoint. S09's 2026-10-16 resumption corrects supplied-key/missing-primary-row to native ordinary close/01: it commits prior shared writes without producing a PDF. Report exceptions/output failure now roll back pending shared caller work before correctable caller recovery; earlier real checkpoints survive. See [S09 evidence](tasks/S09-20261016-evidence.md). Report rendering/return serialization completes before native successful-close commit. As for other common child calls, an enclosing TableEvaluator suppresses that automatic commit and owns the report effects; preview/abort removes its output, including successful nested Evaluators rolled back by their ancestor.
3. **Available criteria implemented, dependency still open:** genuine `pdf-lib` PDFs, ordered text and raw-string data, system variants, Date/DateTime through existing shared Session APIs, one-row bordered/repeating headers, multirow two-column headers, paragraph alignment/indents/spacing, wrapping/page breaks/footer, all requested paper sizes/orientation, PrintFont resolver. Unicode fonts are project assets and embedded/subset with ToUnicode; Japanese fixture proves glyph mapping. Missing glyph/font/unsupported TTC/legacy CJK name/encoding fails explicitly rather than substituting Times-Roman. **I08 DataSource formatting is not duplicated here:** numeric/date/formatted/options-bearing data requires the shared provider below. All geometry/image/barcode tokens fail explicitly until R16 installs its renderer.
4. **Available criteria implemented:** authenticated cookie/project/run/session-scoped route serves bytes; no host paths or temporary files. Return FILE_NAME is an inert generated filename, OUTPUT_ID is opaque. Output is released only on successful top-level completion, not while a caller is still waiting or after its failure/cancellation. Native report close still commits caller/rule writes; a later caller failure does not undo that explicit source checkpoint. Output bytes expire after ten minutes, are bounded to 20 files/32 MiB per run and 16 MiB/100 pages/200k text characters per document. HTTP is `no-store`, attachment, nosniff. Replay returns the same run/output, foreign client/project/session and expired files fail.
5. **Evidence added:** `packages/legacy-import/src/report-pdf.test.ts`, `packages/storage/src/application-report-pdf.test.ts`, `apps/server/src/report-pdf.test.ts`, `tests/e2e/report-pdf.spec.ts`. They inspect real PDF signatures, decoded text/content operators, page dimensions, embedded font/ToUnicode, references/rules/uncommitted reads, cancellation/failure/no-commit boundaries, replay/access/expiry and narrow download UI. Two applications differ structurally: referenced document data versus certificate registry with composite non-PK processing keys/no references/two-column header. The task gate is `npm run gate -- --spec tests/e2e/report-pdf.spec.ts`; the returned revision's `.scratch/gate/<sha-prefix>.json` is authoritative evidence.

## Review1 correction record (implementation self-check, not review approval)

Direct regressions in `packages/storage/src/application-report-review.test.ts` and the RV05 case in `tests/e2e/report-pdf.spec.ts` were replayed against unfixed `99febe1e8d4c`: RV01–04/RV06 failed in unit tests; RV05 completed with an output but had no browser download link. Local reproduction logs are `.scratch/r15-review-baseline-{unit,e2e}.log`. The submitted clean revision's gate JSON remains the authoritative final verdict.

| Finding | Correction and direct coverage |
| --- | --- |
| RV01 | Common `commitReturn` honors the connection-scoped atomic owner. Evaluator rollback journals host output removal, propagating nested ownership. Save, checkOnly, late failure and ancestor-preview tests compare SQL rows, audit, versions, Session and outputs. |
| RV02 | Reuse `isLongTransfer`; exact BIGINT selection via direct, common child and XF100 COLUMNS calls. Adjacent rounded-identity row and unchanged stored-value snapshots prevent accidental Number coercion. |
| RV03 | Qualified key presence wins over unqualified fallback even when null. Primary and reference tests cover null, empty string and zero; primary null/empty fails without publishing another row. |
| RV04 | Use shared lexical `scriptIdentifiers`, excluding comments/literals from reference activation. Tests compare event order, reference-rule writes, audit and versions; actual field access still enables the reference. |
| RV05 | Separate completed-output delivery context from return routing so borrowed aggregate children can suppress navigation without losing files. Same-origin attachment downloads bypass the unsaved-navigation guard without discarding the draft. Browser regression recovers a standalone borrowed CALL_TO_ADD, accepts its mapped row and downloads/inspects real PDF bytes. |
| RV06 | Resolve all six native colors, including `Color.green.darker()` and `Color.orange.darker()` RGB values. Tests inspect PDF color operators for each native name. |

No stored-value conversion or additional formatter was introduced. I08/R16 integration and original-runtime/Mac comparisons remain open as below.

## Review2 escalation correction record (implementation self-check)

- **RV07:** XF290.java:384–389 delegates both checkpoints to Session; Session.java:3297–3310 commits/rolls back the shared manual connection. Successful Evaluator release now forwards non-SQL rollback callbacks to that connection's transaction journal, not into an absent ancestor. A successful SQL commit retires them; rollback removes pending PDF bytes. Report bytes enlist before native successful-close commit, and frame output snapshots rebase at the same checkpoint as SQL/Session. Direct and mixed-checkpoint regressions compare rows, audit, versions, Session, surviving committed PDF bytes and denied rolled-back output IDs. SQLite tests also cover connection isolation, reverse recovery order and a real deferred-FK commit failure.
- **RV08:** XF290.java:249–271/277–299 and XFUtility.java:6908 require executable script dependencies to populate reference fields/reads. The shared lexer now enters `${…}` expressions, including nested templates/object braces, while excluding raw/escaped template text, strings and comments. Direct runtime regressions use interpolation-only AR() field access and assert fetched values plus BR/AR order; decoy tests ensure literal/comment mentions still cannot activate reference-rule writes. Shared diagnostics also find real calls inside interpolation without treating template arguments as literal IDs.

Direct red/green logs: `.scratch/r15-review2-{red,green}.log` (red against `83cf911d9a39`, before production edits). Final acceptance evidence is the submitted clean revision's `.scratch/gate/<sha-prefix>.json`, not these focused logs. No ledger edits, original-runtime/Mac evidence or independent approval are claimed. Prior RV01–06 fixes and the I08/R16 boundaries remain intact.

## Review3 RV08 continuation (implementation self-check)

The regex character class in `${/[}]/.test('}') ? party_LABEL.value : ''}` reproduced a missing reference binding on `43c5c17933fd`. The hand-written lexer is now replaced by Acorn's **parser-driven `onToken` stream**, as recommended by its upstream API documentation: standalone tokenization alone cannot always distinguish regex from division. Syntax is inspected, never executed; the shared identifier/usage APIs retain decoded strings/identifiers, exact source offsets and multi-character operators. Incomplete/invalid editor drafts use Acorn's best-effort tokenizer with an explicit limited-analysis diagnostic, not a silent hand-written fallback. Acorn is pinned in the model package and bundled in the server build.

Direct cases cover regex character-class braces, escaped braces/slashes/backslashes, comments, ordinary/compound/chained division, regex after control/function declarations, division after function expressions, nested templates and escaped identifiers. Runtime cases assert reference values and full BR/AR ordering; regex/comment/string decoys cannot trigger reference writes. Shared diagnostics and batch-reference planner regressions remain enabled. This follows the same XF290.java:249–299/XFUtility.java:6908 dependency contract cited above.

Focused evidence: `.scratch/r15-review3-{red,green}.log`; authoritative task evidence is the submitted clean revision's `.scratch/gate/<sha-prefix>.json`. This is not an independent review or original-runtime compatibility claim; I08/R16 and Mac/original validation responsibilities are unchanged.

## I08 integration API (same-batch dependency)

`packages/storage/src/application-report-text.ts` exports `ReportFormatProvider` and `ReportAdapters`. `ProjectStore(root, resolveUser?, reportAdapters?)` passes these to all ordinary and borrowed aggregate child executions.

```ts
const adapters: ReportAdapters = {
  format({ db, document, fn, source, field, value, format }) {
    // Delegate to I08's one shared adapter. db is the CURRENT invocation connection.
    // value is string|null after BR/AR, not a re-read; format includes empty/default.
    // Return source-compatible external text (including KUBUN/date/numeric options).
    return sharedFormatter(/* mapped arguments */);
  },
};
```

No I08 branch is assumed in this commit. Concrete integration blocker: baseline `460f77e` has no shared EditCodes output formatter; importing an uncommitted owner branch would make this candidate unverifiable in isolation. **Recommended integration:** coordinator maps I08's committed public API once at the default storage/server composition, preserving this connection/value boundary, and adds formatted numeric/date/KUBUN PDF assertions. Do not promote all R15 criteria until that connection passes. Raw string rendering and existing Session Date/DateTime tokens work without it. The UI and runtime explicitly advertise the pending adapter, not successful compatibility.

## R16 renderer API

Exports from `@xtea/storage`:

- `renderReportPdf(input: RenderReportInput): Promise<Uint8Array>` — pure rendering boundary, no SQL/HTTP/application-specific selection.
- `resolveReportFont(pdf, document, fontId, style, assets): Promise<PDFFont>` — shared project PrintFont resolver.
- `ReportGraphicRenderer` receives `{pdf, token, phrase, assets, document, fn, values}` and asynchronously prepares a `ReportGraphic {positioning?:'absolute',width,height,draw(page,x,y)}`. It runs before successful runtime commit; an unavailable image returns `undefined` with a `warning(message)` diagnostic. Such chunks are removed before wrapping. XF390 detail cells instead retain their external filename as text in native default Helvetica/12pt/normal/black, independently of the configured cell font (XF390.java:898–908,981–991, `new Cell(filename)`). Ordinary configured-font errors remain explicit failures. Runtime diagnostics identify the originating report definition's ID/name plus numeric phrase/chunk or table/row/column positions, never image reference values (host directories, URL credentials, query and fragment are not published). PDF output metadata retains `reportFunction: {id,name}` from that actual report, not its caller. Both runners group each download, its function label and its warnings together; exact download-link names/URLs are unchanged. Warnings also remain in the run messages, so two child reports with the same structural position remain distinguishable. Drawing uses PDF bottom-left coordinates. Chunk `(x,y)` is the current text baseline; native Image/DataSourceImage offsets apply from there. Line/Rect are non-flow page drawings, not chunks; other absolute elements use `positioning:'absolute'`. Their dimensions are excluded from layout and their callbacks receive `(0,0)` page origin before paragraph admission. Headers are prepared once and drawn on each page. R16 owns header barcode restrictions, image folder/data-source resolution, codec/asset validation and geometry/barcode output.
- `reportDefinition`, `reportTokens`, `reportReadTable` from `@xtea/model` provide validated page/phrase/token/reference plans.

`values` is a read-only snapshot of qualified source names and final rule values, for DataSourceImage/Barcode without an independent database read. Keep asset resolution project-relative through existing `resolveAsset`, never host filesystem paths. R32's Excel output is independent; this candidate's ExecutionState.outputs currently permits PDF only, so a shared output union/generalization is a coordinator merge point.

## OUT-1111a pagination correction

The O09 captured XF290 report now matches both original versions: seven pages,
90 ordered markers with membership **14/14/14/14/14/14/6**, repeated header and
numbered footer, and unchanged extracted content. The difference was layout space,
not missing rows, forced page breaks, margins or Helvetica glyph widths:

- `XF290.java:460–482` / `XF390.java:719–741` construct an outer
  `Paragraph(new Phrase(""))`. Its default 12pt font gives **18pt leading**, independent
  of the configured-font chunks added to it. Table cell leading remains separate.
- Native `HeaderFooter` reserves the rendered header, without the old Web extra
  12pt gap. Its page-number footer uses 12pt text/18pt leading and reserves the
  footer line **plus two more leadings (54pt)**, not only 18pt.
- iText's paragraph-entry admission checks an empty line strictly with one spare
  leading; a populated line's failed admission instead flushes that line on the
  **old page**, then opens the next (`PdfDocument.java:509–519,873,962–964,1233–1243,1300–1302`).
  RV-OUT-1111A-02 uses a deferred next-page marker so that the current line is not
  moved early and an empty final page is not emitted.
- Baselines follow each actual line's height, not estimated glyph ascent. The
  paragraph leading remains18pt. `XF290.java:583,625` / `XF390.java:1094,1137` use
  `changeLeading=true`; iText `PdfLine.java:200–204` includes the default Image
  Rectangle's **undefined border width −1** (`Rectangle.java:580–583,646–647`).
  The measured line contribution is `max(18, scaledHeight + offsetY - 1)`, without
  font descent. It is separate from physical image/header/table bounds. Later
  text lines return to18pt. Header/table-cell metrics stay separate.

[Fresh D17 capture](inventory/report-boundary-1111a-reference.md), both original
versions: the40pt image alone starts at753pt for body top792. After Before774,
it starts at735pt. At bottom716, page1 retains Before and Following717; page2
has After774. At bottom717, page1 retains Before/image and page2 has
Following774/After756. These measured values supersede the prior source-only
752/734pt and three-page expectations; actual PDFs and raw readbacks are retained.

Supporting source: published **iText 2.1.7** source archive
`https://repo.maven.apache.org/maven2/com/lowagie/itext/2.1.7/itext-2.1.7-sources.jar`,
SHA-256 `2064c5581d7a3d4ef46bc14a61512b591a4032a7034bb90af5d70899c78d63c9`:
`core/com/lowagie/text/Phrase.java:324–338,445–447`,
`HeaderFooter.java:180–191`, `pdf/PdfDocument.java:509–515,1233–1243,3062–3075,3107–3118`.
This was read as source text only, not installed or executed. No Java product or
test dependency was added. Actual original PDF bytes, not source-derived expected
counts alone, are read by `application-output-1111a.test.ts` on authored/imported
routes; extra source-derived cases cover fonts and header/footer presence. This is
not pixel-identical typography or XF390 original-runtime certification.

## FIX-1113a read and inline-width corrections

`XFTableOperator.java:1079–1098` projects SQL NULL to empty text before
`XF290_Field.setValueOfResultSet:1174–1216`; numeric report components then
supply their existing typed/formatted zero. The shared header/reference reader
no longer invents a numeric-NULL exception. DB values and XF390 detail numeric
sentinels remain unchanged. The large-decimal component bug is separately pending
D18 (O09-1113A-02), not emulated here.

Absolute drawings are separate from flow chunks (RV-FIX-1113a-1111A-01).
XF290.java:469–480 / XF390.java:728–739 draw Line/Rect outside `Phrase.add`;
iText Phrase.java:386–395 therefore joins the neighboring same-font text.
`ReportGraphic.positioning='absolute'` provides that same non-flow contract for
other adapters. Width/height do not contribute to wrapping or leading, and the
absolute callback receives page coordinates `(0,0)`, not a text baseline. Drawings
run on the current page before paragraph admission (after any logically deferred
native new-page transition), not once per wrapped line. Width zero alone never
implies absolute positioning: inline image chunks still delimit text runs.

Image X offsets affect drawing only. iText 2.1.7 `PdfChunk.width:532–534` and
`PdfDocument.writeLineToContent:1584–1595` advance by scaled image width, not
width plus offset. Mixed positive/negative offsets now match delivered native
image CTMs without altering native vertical leading or OUT-1111a baselines.

RV-FIX-1113a-1111A-03 adds explicit **Phrase chunk assembly before glyph
flattening**. `Phrase.addChunk:380–409` requires a previous Chunk, absent attributes
on BOTH chunks (equal/empty maps still prohibit merging), matching effective Font
(or null incoming Font), and nonblank contents after Java's ASCII/control trim.
Font comparison includes base-font, family, size, style and color; inherited null
color differs from explicit DataSource black. A successful append retains the
previous Font. The assembler caches the trim classification without rewriting
content, assigns mandatory chunk identities and preserves empty/whitespace token
boundaries through wrapping, trailing-space trimming and painting. Absolute
geometry never enters this sequence; inline images/barcodes remain barriers.

Real-PDF cases cover both owners/routes: independent leading/middle spaces versus
single-token spaces, repeated spaces, empty tokens, NBSP, inherited/explicit Font
colors (including equal color values), image attributes and exact lines/baselines/
page membership. Font-family/size/style/null/asymmetry and attribute-map clauses
have source-predicate tests. Current Driver phrases have one configured face/size/
style; text tokens do not expose arbitrary chunk-attribute or hyphenation APIs,
and this correction does not claim to add them.

Line-breaking references in the same pinned iText archive above:
`DefaultSplitCharacter.java:79–94`, `PdfChunk.java:299–489,579–611,814–834`,
`PdfLine.java:155–197`, `PdfDocument.java:442–456`. No iText runtime is added.

## Deliberate safety differences / remaining compatibility evidence

- Image acquisition follows source-backed warn-and-omit (XF290.java:580–632; XFUtility.java:1693–1728): missing/foreign/unsafe references and unavailable/undecodable bytes omit only that chunk, preserving normal transaction/return behavior. The safe project snapshot boundary still forbids host/network reads, even though native permits them. Filename fallback applies only to XF390 detail cells; failed header/body/footer image chunks are omitted. Per-image codec/size/pixel refusals are also named warnings; aggregate report budgets, cancellation and layout bounds remain fatal safety limits. Empty/unreadable migrated bytes are handled without pretending that failed database access is an image error. Existing malformed-definition/font/barcode refusals remain explicit failures before report-close commit; native's wider keyword-error catch is not newly emulated by this image fix. Nonunique processing records remain explicit failures rather than selecting an arbitrary native row. Supplied-key/missing-row now closes 01 and commits the shared transaction without a PDF (S09 resumption); missing/invalid keys still fail. Report failures roll back unpublished shared effects, not already committed ones. Native cancelWithMessage remains 01/no PDF, while browser cancellation rolls back the pending frame.
- FIX-1113a replaces character-only wrapping with iText 2.1.7 chunk split/truncate semantics: whitespace/hyphen/CJK split ranges, consumed break spaces, and whole-chunk deferral before forced long-word truncation on an empty line. Shared XF290/XF390 paragraphs use this layout; OUT-1111a admission/leading/image flush remains unchanged. Captured Latin per-line/per-page and Japanese page membership are compared on both authoring routes. Synthetic bold/italic for embedded custom fonts still preserves style meaning, not every complex-script shaping case or pixel-identical typography. Standard Helvetica/Times/Courier variants use their real standard faces. CJK project font assets are required; proprietary OS/font-name discovery is intentionally not attempted.
- Full original-runtime/Windows-Mac output comparison, bundled sample compatibility and independent review remain unverified. SubDB limitations remain explicit. ActiveWhere/RangeKey are retained as inert metadata under D3(a), not an XF290-specific workaround; the help's older multi-row range behavior is not claimed implemented.

Fixture font: `tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf` is Google's Noto Sans JP text subset for 日本語, fetched from Google Fonts v57; SIL OFL license is adjacent. It is test content, not a production fallback font.
