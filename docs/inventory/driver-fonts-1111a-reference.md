# Original Driver PDF fonts/styles — batch1111a

Capture: `driver-fonts-1111a-reference.json`. Producer committed **3cc36bd6** before capture; immutable probe `tests/fixtures/reference-probe/5d023166e346d02cd64f18702221a97e4f033ad972090ed1e005930185c20619.java`. Exact Node/JVM argv, runtime/JAR/source hashes, input asset hashes and untouched original outputs are recorded in JSON.

Runtime is the authorized **Temurin8u512-b09**, not original Oracle Java. Installed Driver1.3.36 and pinned source1.3.34 generate their real XF290 PDFs on isolated synthetic input. No product Java dependency, desktop, installed/downloaded font or user DB.

## Admission/injection boundary

Unsafe bypasses constructors/login and injects function metadata/display strings. The original private PDF generator, phrase parser, font-style handling and delivered file writer execute. BODY resolves explicitly to Helvetica/Cp1252; JP resolves to the existing OFL `tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf`/Identity-H passed by absolute JVM argument. Font and OFL bytes are hashed before and after capture. This is not a metadata-to-display fetch, event/transaction/screen execution or OS font installation test.

## Actual output readback

- Five Latin cases: NORMAL, BOLD, ITALIC, BOLDITALIC, UNDERLINE. Native uses fill-and-stroke (`2 Tr`), shear text matrices and underline paths; Web can use explicit bold/oblique faces. Assert actual semantic style effects, exact text and page count, not identical Latin outlines/weight/coordinates.
- Japanese: exact delivered text through actual native literal CID and Web hex glyph codes and each PDF's ToUnicode CMap. Reader accepts bfchar/bfrange rather than treating glyph IDs as Unicode. It resolves actual CIDToGIDMap and reads actual embedded font bytes with fontkit; all three delivered Japanese glyph outlines/units match. This does not certify untested glyphs, metrics/wrapping/fallback/all fonts/XF390.
- Actual saved/applied authored/imported definitions emit Web PDF bytes. Assert no warning and unchanged business row. Diagnostic Web bytes, definition/hash and observed projections are retained under `.scratch/o09-native/web-fonts/`; those manifests are not test verdicts.
- Twelve native PDFs are retained at SHA-addressed paths under `tests/fixtures/o09-native-outputs/`, explicitly excluded in distribution inventory. Japanese outputs embed the existing three-glyph OFL subset; retain `tests/fixtures/fonts/OFL.txt`. No ownership conclusion is inferred from the generator's license.

`application-o09-native-fonts.test.ts` executes12 cases. Both original versions agree on measured semantics. Raw bytes deliberately differ (creation/ID/font-subset/container metadata retained), so `comparedBehaviorEqual=false` is not rewritten. Catalog:18 raw pointers, seven bounded comparison scopes;16 read/match and two original host-path pointers unread. No new style/font difference was measured in this bounded set.
