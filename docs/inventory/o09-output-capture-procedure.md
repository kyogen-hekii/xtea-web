# O09 / G00.4 — original/Web output capture procedure

Research only under D17. Product and ordinary tests remain Java-free. This procedure is implemented for the isolated XF290/XF100 probes and the [1113a real-field PDF](driver-output-fields-1113a-reference.md) / [XF110-XF200 workbook](driver-workbook-owners-1113a-reference.md) extensions, not a claim that every output owner/type is covered. See [actual capture/boundaries/findings](driver-outputs-1111a-reference.md) and [bounded font/style captures](driver-fonts-1111a-reference.md).

## 1. Pin inputs and producer before execution

Use a clean committed probe, read-only original installer/source, approved full-path JDK and dedicated temporary DBs. Never point at an original/user application DB. Record function/field/phrase/column attributes, input records including NULL/exact decimal strings, order/filters, assets/font origins, injected controls and methods actually reached. Do not silently omit unsupported definitions or outputs. Installed binary and pinned source are separate sides, not substituted versions.

```powershell
node --import tsx tools/verify-driver-reference.ts .scratch/o09-native/lab ../.orchestration/sources/XeadDriver .scratch/o09-native/outputs-hydrated.json --outputs "--java-home=C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/.orchestration/tools/jdk8/jdk8u512-b09"
if ($LASTEXITCODE -ne 0) { throw 'Original capture failed; do not publish/reuse an older result' }
# Independent bounded fonts profile: use --fonts and a new output destination.
# It passes the existing test Noto subset explicitly and hashes it/OFL; no font install.
# --output-fields uses that same explicit font input but original field constructors/hydration.
# --workbook-owners captures actual XF110 sublist / XF200 field-workbook methods.
```

The producer records actual argv/subprocesses, runtime release/executable hashes, original JAR/source hashes before/after, exact probe revision/hash and per-case scope. It never resolves Java through PATH, changes JAVA_HOME or opens a window/browser. Failed/partial captures are not comparison evidence. A changed/missing runtime, artifact or source is a refusal, not a retry until green.

## 2. Preserve original bytes and input snapshot

Immediately stage the **same** probe bytes used by the successful command. The following repeatable staging recipe adds only provenance aliases; it does not edit native result values, PDF creation fields, ZIP timestamps or paths. It validates every artifact before writing the final reference. Use a new destination for a new profile; replace an existing oracle only with an explicitly documented re-capture, as in RV-O09-1111A-01.

```powershell
@'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {extname} from 'node:path';
const hash=b=>createHash('sha256').update(b).digest('hex');
const c=JSON.parse(readFileSync(process.argv[2],'utf8'));
if(!['--outputs','--fonts','--output-fields','--workbook-owners'].includes(c.environment.profile)||!c.originalFilesUnchanged||!c.o09Provenance.probe.revision)throw Error('Unqualified capture');
const probe=readFileSync('tools/reference-probe/DriverProbe.java');
if(hash(probe)!==c.probeSha256)throw Error('Probe changed: retrieve the exact captured revision, never copy today\'s source');
const pending=new Map();
for(const side of ['binary','pinned'])
 for(const a of [...(c[side].imageInput?[c[side].imageInput]:[]),...(c[side].pdfOutputs??[]).map(x=>x.artifact),...(c[side].excelOutputs??[]).map(x=>x.artifact)]) {
  const b=readFileSync(a.file);if(hash(b)!==a.sha256||b.length!==a.bytes)throw Error('Artifact changed/missing: '+a.file);
  pending.set(a.sha256,{bytes:b,file:'tests/fixtures/o09-native-outputs/'+a.sha256+extname(a.file)});
 }
mkdirSync('tests/fixtures/o09-native-outputs',{recursive:true});
for(const p of pending.values())writeFileSync(p.file,p.bytes);
c.o09Provenance.artifacts=[...pending].map(([sha256,p])=>({sha256,file:p.file,bytes:p.bytes.length}));
for(const[file,expected]of Object.entries(c.o09Provenance.inputAssetHashes??{})) {
 const b=readFileSync(file);if(hash(b)!==expected)throw Error('Changed captured input asset: '+file);
 if(expected===c.binary.fontInput?.sha256)c.o09Provenance.artifacts.push({sha256:expected,file,bytes:b.length});
}
c.o09Provenance.probe.snapshot='tests/fixtures/reference-probe/'+c.probeSha256+'.java';
writeFileSync(c.o09Provenance.probe.snapshot,probe);
writeFileSync(process.argv[3],JSON.stringify(c,null,2)+'\n');
'@ | Set-Content -Encoding utf8 .scratch/o09-native/stage-output-reference.mjs
node .scratch/o09-native/stage-output-reference.mjs .scratch/o09-native/outputs-hydrated.json docs/inventory/driver-outputs-1111a-reference.json
if ($LASTEXITCODE -ne 0) { throw 'Staging failed; no acceptance inferred from orphaned files' }
```

Retain the original absolute paths as observations, and resolve ordinary test reads through SHA-addressed committed aliases only. Review synthetic asset origins and classify every new PDF/PNG/font in `docs/distribution/materials.json`; these artifacts are **excluded** from product distribution. Do not add original JARs/runtime, unlicensed fonts or user data to fixtures.

## 3. Run the real Web consumer and independently inspect delivered files

```powershell
npx vp test run packages/storage/src/application-o09-native-outputs.test.ts --maxWorkers=1 --reporter=json --outputFile=.scratch/o09-native/outputs-final-readers.json
```

The reader saves/applies authored and exported/imported definitions, executes actual ProjectStore PDF/retained Excel OUTPUT and checks both original sides. Actual Web files, serialized definitions and byte-hash manifests are written to `.scratch/o09-native/web-outputs/<case>-<authored|imported>/`. Readback observations for page membership/cells are separate scratch JSON. These files are diagnostics, **not passing verdicts**. Require fresh unit JSON and gate provenance binding the effective runtime/tooling/environment; a leftover manifest is never acceptance.

Inspect the delivered artifact, not renderer input or a second call to the encoder:

- PDF: parse actual page Contents/resources, literal/hex strings, fonts/encodings, ordered text/numeric presentation, page membership/numbers and physical size/rotation. Account for equivalent MediaBox+Rotate representations; record raw geometry and any declared sub-point paper tolerance. Do not remove spaces, NULL distinctions, values or business numbers as normalization.
- Graphics: apply graphics-state transforms to actual paths; decode embedded image samples. Verify drawing occurrences, size/placement/clipping, colors/styles/fonts and symbol readback as selected. Resource deduplication and creation IDs are representations, not missing data. Unsupported encodings/paths must fail or remain explicitly unread.
- Barcodes: independently rasterize actual vector forms/paths or decode actual embedded image bytes, then decode with independent ZXing. Do not generate a fresh expected symbol from the input. Native CCITT PDF417 uses TIFF/libtiff with PDF color semantics; no desktop/external renderer/network.
- Excel: validate ZIP directory/CRC, sheet/cell order, logical types, exact numeric lexemes, strings/Unicode/newlines, number formats, hidden/merged content, formula/external-link safety and images. Shared versus inline strings are representations of logical strings; never parse unsafe numeric lexemes through JS Number to manufacture equality.
- Effects/lifetime: check original and Web data before/after and actual return/cancel/commit/rollback contexts only where measured. A private renderer capture does not certify execute-close, OUTPUT admission or caller survival. Forced cleanup is not native termination.

## 4. Register finite projections, differences and remaining scope

Add capture/payload hashes, every raw root/case, versions and features to `o09-comparisons.json`; add exactly named, hashed live readers for declared projections and update affected rows. Keep paths/metadata/unmeasured behavior unread rather than expanding a narrow passing assertion into full equivalence. Preserve old unknown argv as unknown. Classify real differences against source/approved ADRs; values/types/NULL/rounding/events/returns/data effects are not D16 error-detail exceptions.

Run matrix/provenance guard and affected existing output consumers as separate single-file/maxWorkers1 commands; do not run a broad gate/build/browser while coordinating workers test. Final type/check and coordinator focused/full gates are separate evidence. For --fonts use a new reference destination and `application-o09-native-fonts.test.ts` (same one-worker flags); diagnostic files use `web-fonts/`. The 1113a extensions use `application-o09-output-fields.test.ts` / `application-o09-workbook-owners.test.ts` and current maxWorkers2/no-install limits; preserve their generated bad-image bytes as a separate synthetic input and record clockDay for NULL-date workbook effects. Current limits include XF390, Japanese beyond the three tested glyphs, unmeasured placement/style/type/failure/cancel paths, inline resource-modal/font-bootstrap continuations and original application X3. Procedure availability is not completion of those comparisons or O09.
