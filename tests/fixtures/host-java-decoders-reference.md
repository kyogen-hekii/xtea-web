# Java decoder observations — S27 RV03

Reference only: same pinned Temurin `1.8.0_504-b01`, Windows x64 package and SHA-256 `ea43d46ede95b51e44a12c66711706cddc762e0a766c54bccea18954e902b2aa` as [the S26 encoder oracle](host-java-charsets-reference.md). Its existing GPL-2.0 WITH Classpath-exception-2.0 notice remains in `docs/distribution/licenses/temurin8-charset-oracle.txt`. No Java binary, source implementation or additional dependency is shipped. Normal runtime, build and tests never require Java.

Explicit offline regeneration after obtaining and hash-checking that reference package:

```sh
node tools/generate-host-decoders.mjs <Temurin-8u504-b01-home>
```

`HostDecoderOracle.java` is project-authored observational tooling. It calls `Charset.newDecoder()` with REPORT, independently of the encoder probe. It enumerates all one- and two-byte sequences (one byte only for Windows-1252), plus every EUC-JP `8f a1..fe a1..fe` triple, retaining exactly one decoded BMP scalar. ISO-2022-JP enumerates ASCII, Roman, kana, JIS 1978 and JIS 1983 modes (and probes JIS 0212, which this charset rejects), using explicit shifts/reset around tokens; ESC/SO/SI are parser state operations rather than mapping entries. It additionally decodes complete mixed-state samples and the complete valid-token stream in one Java call. Separate reference JSON retains those expected strings, invalid cases and UTF-8 stream digests; tests derive input streams from byte keys, not expected table values.

Observed decoder distinctions include MS932 `8191` → U+FFE0 (not encoder alias U+00A2), and ISO-2022-JP `1b284a415c1b2842` → `A¥`. Valid Windows-31J duplicate byte spellings are retained directly, not reconstructed by reversing the S26 encoder. Roman ASCII letters, yen/overline, kana, JIS `ESC $ @` and `ESC $ B`, and SO/SI restoration have fixed Java sample evidence. Invalid/unmappable input still fails visibly rather than silently replacing text (the documented Web safety adaptation).

The same probe also records `Charset.aliases()` for the eleven supported charset families. HTTP uses those canonical names before selecting a codec, rather than WHATWG aliases that merge csShiftJIS into Windows-31J or ISO8859_1 into Windows-1252. Unknown families fail visibly. Decoder tests fix these alias choices independently, including Latin-1 C1 control bytes.

S26 encoder data, oracle and implementation are unchanged.
