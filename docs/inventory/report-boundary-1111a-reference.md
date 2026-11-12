# Original XF290 image boundary — OUT-1111a review 2

- [Raw capture and provenance](report-boundary-1111a-reference.json)
- [Raw page Contents/readback](report-boundary-1111a-readback.json)
- [Task, impact and verification](../tasks/OUT-1111a.md)

D17 manual research capture, **Temurin 8u512-b09**, installed Driver **1.3.36** and
compiled pinned source **1.3.34**. Both sides agree on the projections below.
Producer/probe revision **`c14264cb`** was committed before execution. The JSON
retains full revision/argv, all four full-path Java/Javac subprocesses and stdout,
JDK release/executable hashes, every original JAR/source hash, strict UTF-8/CP932
compile-copy encodings, input source hashes and original-file stability checks.
Original JAR/source hashes also equal the existing O09 output capture's hashes.

The existing O09 probe's `pdfArtifact` hardcodes A5/margins and accepts no external
function definition. The small `ReportBoundaryProbe` input wrapper therefore
reuses its byte-pinned OutputSession/OutputReport, reflection, phrase and artifact
helpers. The producer follows O09's G00.4 binary/source capture procedure. It does
**not** copy a pagination algorithm: actual `XF290_Phrase`, private
`XF290.createPDFFileAndGetURI`, keyword/image dispatch and original iText execute.
Swing/login constructors are bypassed; Helvetica/Cp1252 and isolated temp-file
allocation are injected. Browsing throws. No DB, user application, events,
execute-close or transaction behavior is measured. No PATH/JAVA_HOME changes,
installation/download or product/ordinary-test Java dependency was introduced.

```powershell
node --import tsx tools/capture-report-boundary.ts ../o09-1111a/.scratch/o09-native/lab ../.orchestration/sources/XeadDriver .scratch/out/native-boundary.json "C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/.orchestration/tools/jdk8/jdk8u512-b09"
```

Synthetic input: A4 portrait, Helvetica12, margins left/right/top50, no header or
page-number footer, 4×4 red PNG drawn at40×40, offset0. Main paragraph is
`Before\n` → image → `\nFollowing`, then a separate `After` paragraph. The baseline
case omits `Before` and uses bottom50. The four definitions and exact input PNG
are retained; nine SHA-addressed artifacts (eight PDFs/one PNG) are excluded from
product distribution. Bytes/creation fields/paths are not normalized. Readback
keeps native standalone image-placeholder spaces; the narrow business-text
comparison excludes only those image-only runs, never spaces in business values.

| Case | Actual image bottom on page1 | Actual business text, page1 | Page2 |
| --- | ---: | --- | --- |
| Baseline, bottom50 | **753** | Following735, After717 | none |
| Before/image, bottom715 | **735** | Before774, Following717 | After774 |
| Before/image, bottom716 | **735** | Before774, Following717 | After774 |
| Before/image, bottom717 | **735** | Before774 | Following774, After756 |

This corrects two source-only assumptions from review1/2, rather than relabeling
those expectations as original captures:

1. The default image line contribution is **39pt**, not40. `XFUtility.java:1693–1728`
   leaves the image's Rectangle border undefined. iText2.1.7
   `Rectangle.java:76,117–132,580–583,646–647` returns default border width **−1**;
   `pdf/PdfLine.java:200–204` includes it in `scaledHeight + offsetY + borderTop`.
   Thus the actual first image baseline is753, and after Before it is735.
2. On failed line admission, `pdf/PdfDocument.java:1233–1243` invokes `newPage`,
   which first flushes the not-yet-registered populated current line to the **old**
   page (`:873,1300–1302,962–964`). Paragraph entry's empty-line check is different
   (`:509–519`). At bottom716 it is Following that triggers the old-page flush;
   at717 it is the image. Both produce two pages, not the previous Web three.

Published iText source archive URL/SHA is recorded in the task/runtime document.
Java-free tests read and hash the actual artifacts, inspect absolute image
matrices/text positions/page membership on both authored/imported Web routes,
and retain the earlier O09 seven-page comparison. This is bounded renderer
comparison, not full PDF/XF390/application/platform certification.
