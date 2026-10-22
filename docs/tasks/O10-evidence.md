# O10 — implementation and bounded evidence

Scope: packaging/provenance tooling and notices only. No capabilities ledger changes, owner license choice, approval of final distribution, deployment, push, original-file edits, business-data edits, recursive delegation or O07 adapter edits.

## Criteria checklist

| O10 criterion | Available implementation / evidence | Blocked scope |
| --- | --- | --- |
| 1. Profiles and boundaries | `docs/distribution/README.md`: current-build-local, source/test fixtures, external prerequisites, future Windows/Mac runtime-inclusive profiles. Staged `STAGING-ONLY.txt` states boundaries | Product owner must select final profiles and project-code distribution permission; none invented |
| 2. Traceable manifest | `tools/distribution.mjs`, reviewed `materials.json` / `originals.json`. All 131 original registry items classified (82 Java pins hash-checked); three repository LICENSE entries; lockfile SHA, all 339 non-workspace dependency identities/integrities, installed production tree hashes, 288 source incorporation/modification mappings, two assets, seven native/WASM payload hashes. Actual hidden source-map contributors and per-shipped-file SHA/length/classification. Input snapshot rejects stale source/config builds | Mappings deliberately conservative at original-repository level; CSS now uses the actual emitted output/chunk/input/import graph (RV02), not the former guessed project/XYFlow set. Neither is byte-level derivative analysis or a signed attestation |
| 3. Preserve originals / recover terms | All 82 pinned Java bytes verified from fixed codeload archives into scratch; 28 distinct original notice texts (headers and repository-license fallback for headerless source) plus full LICENSE for all three repositories retained. Driver distribution license recovered from existing installer and matched exact expected SHA; original CP932 + readable UTF-8 retained. Recovery archive URLs/hashes recorded | Exact Modeler 1.4.50 distribution terms unavailable: expected `e529907263500294ced0c65fe8e89bf6f750b8e8af21bd9c17b4fbe6844b692c`, 1,563 bytes. Only affected original-distribution scope is blocked; older source LICENSE is not substituted |
| 4. Actual dependency/asset texts | Full available installed copyright/license/notice files copied and hashed; secondary BWIPP, CanvasToBlob, FileSaver, Inconsolata, stb, pako-zlib and fontkit embedded Node notices retained. QuickJS engine + wrapper notices. Actual sharp Windows README licensing table, 28 embedded versions and DLL/addon hashes; other targets explicit uninspected external. Noto test font/OFL scope explicit. All dev/type-only packages excluded, not auto-approved | Missing full `@hono/zod-validator@0.9.1` and `@pdf-lib/fontkit@1.1.1` copyright/terms; prebundled fontkit transitives; bwip-js Inconsolata placeholder notice; libvips LGPL/MPL/patent/transitive conditions and uninstalled platform texts remain unresolved |
| 5. Readable notice/stage/archive/extraction | Existing `npm run build` gains pre-build inventory/input capture and post-build local staging; hidden maps enabled for both existing build outputs. ZIP32/store is deterministic for identical built bytes/inventory/runtime. `ATTRIBUTIONS.txt`, `licenses/`, manifest and explicit non-approval file are included. Exact archive and extracted-on-disk coverage verified; envelope hashes archive and manifest | No final installable/runtime-inclusive package, cross-host reproducible-build claim, legal approval or distribution permission |
| 6. Fail-closed negatives / coverage | `tools/gate-distribution.test.mjs` (94 offline tooling cases after RV04 escalation) covers unreviewed dependency/font, changed lock identity/version/integrity/package payload/text/font/source pin, missing terms without declared blocker, missing modification mapping, unexpected bundling, unknown build module/file, missing/stale map/input snapshot, missing attribution/notices, corrupt bytes/directory/traversal, native/WASM hashes/embedded versions, no release command, repeat ZIP identity and independent Windows system-tar extraction. Actual current artifact coverage runs on every fresh build | Declared legal unknowns allow only an explicitly BLOCKED local inspection artifact, never approval. Fresh full integration gate and Mac execution remain coordinator/product work |

## Source and legal findings

See `docs/distribution/README.md` for source-to-obligation details and update workflow. No SPDX field is treated as sufficient acceptance. Exact recoveries:

- Driver `Licence.txt`: 1,634 original bytes, SHA-256 `60b32bc236cf80d69574e5aa7e750fb67f147cb28e5604674b8438acde5d8a79`; 2016 **X-TEA** notice retained separately from older **XEAD** public-source notices.
- Saxes missing npm LICENSE: full upstream text recovered at the npm version's gitHead `211fa0ebec9b628affc09219199639887174bfc3`, including inherited/historical notices.
- Hono package metadata has no gitHead. Release tag `@hono/zod-validator@0.9.1` resolves to `8de0f1ea32b76d40df0ec4a06ed5af2e100ccbfd`; its package version matches, but the recursively inspected tagged tree contains no LICENSE filename. README's MIT link does not supply copyright text. Obtain corrected author-supplied terms rather than fabricating a notice.
- Fontkit npm metadata has no gitHead, and upstream `1.1.1` / `v1.1.1` tag lookups returned 404. Installed README describes prebundled/transformed dependencies. Obtain version-correlated upstream terms and audit those transitives; embedded Joyent/Node notice is retained but not substituted for missing package terms.
- Actual `@img/sharp-win32-x64` README names LGPLv3/later libraries and MPL-1.1/patent/other transitive conditions. Apache wrapper LICENSE does not clear its DLLs. Keep native trees external until full texts, corresponding source/relinking/replacement and platform requirements are resolved.
- Inconsolata OFL supplied by bwip-js contains placeholder copyright/RFN fields. Preserve it as supplied, but confirm actual embedded-font ownership/names before final redistribution.

## Verification and artifacts

Required focused gate command after committing this implementation:

```sh
npm run gate -- --focused --spec tests/e2e/legacy-data.spec.ts --reason "O10 local packaging/provenance: reviewed dependency/font/source inventory, notice/hash/classification negatives, deterministic archive and extraction coverage; shared fresh build and legacy-data compatibility smoke"
```

The authoritative result is `.scratch/gate/<implementation-HEAD-first-12>.focused.json` and its uniquely named logs. The worker return supplies that exact path/SHA; do not mistake this command description for a passing verdict. This focused scope is review-only (`integrationEligible=false`), not a full regression/integration verdict. Tooling cases execute in the existing gate tooling stage; the fresh build executes actual staging/extraction; shared two-case browser preflight and all selected legacy-data cases execute through the existing gate. No test assertions were weakened or compatibility smoke replaced with license checks.

Self-checks before the required committed gate:

- Existing import regression: `vp test run packages/legacy-import/src/import.test.ts --maxWorkers=1 --testTimeout=30000`: 17 passed before implementation changes.
- Dedicated tooling: `node --test tools/gate-distribution.test.mjs`: 33 passed, including independent Windows system-tar extraction. One initial extractor test exposed a PATH-selected GNU tar's Windows drive-letter handling; fixed by using Windows system tar and relative archive paths, without retries/skip or weakened assertions.
- `npm run check`: passed during implementation; only the pre-existing unused `DatabaseSync` test import warning remains after removing the new intentional control-regex warning.
- `python tools/inventory-xtea-features.py --check`: fails with **`features.md is stale; regenerate`**. No `docs/inventory/*` file was changed by O10; generated ledger documentation is outside this worker's authorized scope and was not rewritten.
- `git diff --check`: passed before commit.

Generated outputs remain outside Git under `.scratch/distribution/`; source-recovery downloads/extractions are under `.scratch/o10-recovered/`. Originals under the shared `.orchestration/sources` were read only. Exact output hashes are in `current.envelope.json`, not copied into this document where they would become stale on the next source change.

## Review1 blocking findings addressed

- **RV01 — optional platform payloads:** installed-tree/DLL/embedded-version validation is conditional on payload presence. An absent **external optional** target package (such as Windows sharp on Mac) is allowed without weakening archived notice checks. Required/bundled packages must be present; bundled packages without reviewed tree evidence fail. Target os/cpu applicability and installed/optional evidence are recorded in `dependencyObservations`. The nested optional tslib belonging to external emnapi is correctly classified external, not bundled. Tests cover Mac target/Windows absence, notice tampering despite absence, absent/unknown included packages, unexpected external bundling and unknown native output. Normal uninspected Mac payloads remain explicitly external and unresolved. This is synthetic cross-platform validation, not a claim of a real Mac run.
- **RV02 — CSS provenance:** `tools/distribution-css.mjs` is a build-only Vite plugin that records actual CSS output names/hashes, referencing chunk hashes, real CSS module paths/importers, and supported literal local/package `@import` edges. Staging checks exact output coverage plus current source/chunk hashes and reviewed source owners, and embeds the graph in the CSS file record. It no longer accepts arbitrary `index-*.css` filenames or attributes unrelated project/XYFlow styles. Unknown/imported-outside-review sources and unsupported remote/escaped/queried imports fail closed. Negatives include injected `index-unreviewed.css`, replaced output/input/chunk, absent provenance, unknown project/dependency imports and forged unknown metadata input. Positive cases cover only actually used CSS and a local transitive `@import`.
- **RV03 — standard-fonts/afm notice:** preserved the installed README's original-fork attribution **Copyright 2015–2018 Christopher Brown**, its afm relationship and linked MIT terms, alongside Andrew Dillon's existing notice. The exact referenced HTML and readable upstream notice are hash-pinned and shipped. The retrieved HTML's default date (2017) and date-fragment behavior are documented rather than silently substituting for the README attribution. `embeddedMaterials` separately identifies available afm-code notices and unresolved standard-14 AFM metric-data source/redistribution conditions. A ZIP extraction test checks Christopher Brown, full permission/notice-retention/disclaimer and Andrew Dillon all survive.

Review1 self-checks: 51 dedicated tooling tests pass; `npm run build` stages/verifies 101 files with real CSS provenance and the new upstream notices; `npm run check` passes. The required **fresh committed focused gate** remains authoritative at `.scratch/gate/<review1-fix-HEAD-first-12>.focused.json`; the worker return supplies its exact SHA/path rather than promoting the earlier `d7ce3ac2aad5` verdict. No license approval, ledger changes, original edits or application-adapter changes are included.

## RV04 escalation — CSS resource URL bypass closed

Baseline: `79d93b08293bc6081765e1301b1ae9b22a27ee57`. RV01–RV03 were left intact. No ledger edits, dependency/notice reclassification, original edits or delegation.

Fresh reproduction used supported Node **24.19.0** and the actual `npm run build`/ZIP staging path, restoring each modified source byte in `finally`:

- Appending `@font-face{font-family:rv04;src:url("../../../tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf?inline")}` to `apps/web/src/styles.css` succeeded and embedded the exact fixture base64 in shipped CSS. Manifest still classified it `excluded`, with no resource edge in CSS contributors/provenance.
- The same URL to `.scratch/o10-rv04/unknown.ttf?inline` (outside inventoried roots) succeeded and embedded the font without any asset inventory entry.
- Equivalent-path inspection: a direct JS `?inline` import already failed `Unclassified build source`; `new URL("../../../tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf?inline", import.meta.url)` in `main.tsx` **succeeded** without an asset contributor. Real-Vite tests also demonstrate the inline HTML path, which cannot rely on JavaScript maps.

Raw local evidence: `.scratch/o10-rv04/reproduction.json`, `equivalent-paths.json`, `fixed-reproduction.json` and their per-case UTF-8 build logs. The fixed exact repository CSS repros and JS `new URL` repro all fail with their expected resource-provenance diagnostics. No failed build is accepted as a staged artifact.

Implementation chooses the permitted **fail-closed unsupported path**, not an incomplete asset/license inclusion feature:

- `tools/distribution-css.mjs` parses all actual source/imported CSS and emitted CSS. Resource functions (`url`, `src`, `image`, `image-set`, prefixed image-set) fail in declarations, custom properties, nested expressions and at-rule conditions. Comment/escape variants cannot conceal them; comment markers inside strings do not hide adjacent URL tokens. All URL origins/query/inline/emitted modes are unsupported, even for an otherwise reviewed public asset. Staging independently rechecks both source and output, including when metadata hashes have been rewritten to match.
- Literal CSS `@import url("./nested.css")` keeps its existing reviewed transitive graph; positive real-Vite and parser tests preserve it. Non-resource strings/comments/gradients remain accepted.
- `distributionAssetGuardPlugin`, wired before Vite transforms in `vite.config.ts`, uses Vite's JS/TS/JSX parser to reject browser-source `import.meta.url` asset paths; ordinary runtime URLs remain accepted. `tools/distribution.mjs` rejects inline HTML data payloads. Existing unclassified emitted-file/direct-import checks remain active. These are conservative current-build restrictions, not claims to analyze arbitrary authored/encoded payloads or to restrict runtime user project assets.

Acceptance coverage: **94/94** dedicated tooling cases pass, including real Vite builds with the actual Noto fixture bytes, an unreviewed inline font outside inventory roots, automatic/emitted images, quoted image-set, excluded/unreviewed JS URL assets, direct JS imports and inline HTML. Tests also cover local/package CSS imports, transforms introducing resources, escaped/commented/nested resources and rewritten input/output provenance hashes. `npm run check`, the unmodified application build/stage/extraction and `git diff --check` passed in self-checks; only the pre-existing unused `DatabaseSync` warning remains.

Required committed verdict (not these self-checks): `.scratch/gate/<RV04-implementation-HEAD-first-12>.focused.json`, generated with:

```sh
npm run gate -- --focused --spec tests/e2e/legacy-data.spec.ts --reason "O10 RV04 fail-closed CSS URL/font/image provenance, excluded and unreviewed inline assets, equivalent JS URL and HTML paths, real-Vite tooling regressions and legacy-data compatibility smoke"
```

The worker return provides the exact implementation SHA/JSON and result. This is implementation self-verification, not a third independent review or full integration/Mac/legal acceptance. Source-backed whole-item criteria and the existing product/legal blockers above are unchanged.

## Handoff / recommendations

1. Review technical implementation independently using the focused JSON. Coordinator must run the fresh full gate on the integration tip; focused success cannot authorize main integration.
2. O07 can edit existing adapter sources without catalog hash churn: build manifests capture current source bytes. Any new production file must receive an explicit reviewed origin/modification mapping in `materials.json` before the next combined build (fail-closed by design). O10 changed no adapter files.
3. Product/legal owner: decide final profile/project permissions; recover exact Modeler distribution terms only if affected originals will be included; resolve the named missing/embedded/native/font conditions. Do not interpret mechanical passing checks as legal approval.
4. Validate future native profiles and Mac operation on actual target payloads. This worker does not deploy, modify port 4317, select an owner license or approve redistribution.
