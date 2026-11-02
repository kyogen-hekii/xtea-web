# Java charset encoder observations (S26 / RV02)

These are **observed output bytes**, not copied JDK source or decoder-derived mappings. `HostCharsetOracle.java` is project-authored. Production, build and ordinary tests do not launch or require Java. The production facts and independent expected stream/sample bytes are intentionally separate artifacts.

Oracle: Eclipse Temurin `1.8.0_504-b01`, Windows x64, release `jdk8u504-b01`.

- Package: <https://github.com/adoptium/temurin8-binaries/releases/download/jdk8u504-b01/OpenJDK8U-jdk_x64_windows_hotspot_8u504b01.zip>
- Size: 106457258 bytes
- SHA-256: `ea43d46ede95b51e44a12c66711706cddc762e0a766c54bccea18954e902b2aa`
- License of the **excluded optional oracle runtime**: GPL-2.0 WITH Classpath-exception-2.0. Its actual NOTICE, LICENSE and ASSEMBLY_EXCEPTION are retained in `docs/distribution/licenses/temurin8-charset-oracle.txt` and the reference-only distribution record. No JDK source/binary is shipped and no new runtime dependency is added. This is provenance, not final legal/distribution approval.

One explicit development-only regeneration (after obtaining and checking that package):

```sh
node tools/generate-host-charsets.mjs <Temurin-8u504-b01-home>
```

The probe uses `Charset.newEncoder()` with REPORT for malformed/unmappable input, enumerates BMP scalars (not lone surrogates), and records each encodable character's bytes. Independently, it encodes the entire ordered encodable-BMP string in **one Java call** and records its SHA-256, plus full-sequence samples. This checks Java's duplicate-byte preferences and ISO-2022-JP state transitions, not just isolated round trips. Normal unit tests compare the TypeScript encoder to those Java stream hashes and fixed expected bytes without a JVM.

Important distinctions measured by Java:

- ISO-2022-JP U+301C: `1b244221411b2842`; U+FF5E is unmappable.
- Shift_JIS U+301C/U+2016/U+2212: `8160 8161 817c`; their fullwidth/Windows counterparts are unmappable.
- Windows-31J/MS932 U+FF5E/U+2225/U+FF0D: `8160 8161 817c`; U+301C is unmappable. U+2460 is `8740`, private-use U+E000 is `f040`.
- Java ISO-2022-JP also uses Roman (`ESC ( J`) and halfwidth-kana (`ESC ( I`) states, which the earlier WHATWG inversion omitted.
- EUC-JP includes JIS X 0212 triples; Java Windows-1252 excludes its five undefined control positions.

Strict rejection of unrepresentable text remains the Web safety adaptation rather than silently substituting `?`. Supplementary Unicode remains supported through UTF-8/UTF-16; these legacy Java encoders cannot encode it.
