# R31 implementation disposition — batch 1103a

## Current escalation result — RV-R31-1103A-03 development resources

Base `460d0b34`. **RV-R31-1103A-03 (P2) is addressed on implementation self-check evidence**; independent acceptance and coordinator gates remain pending. Cases 1–5 remain implemented within available scope; native ADD_SELECTED remains X1. No gate, delegation, dependency/store modification, ledger/dashboard change, default 4317 access, network fallback or history rewrite occurred.

### Development serving / impact

`distributionResourcePlugin` now runs in serve as well as build. `configureServer` loads the same inventory and exact-byte `dependencyResources` validator as `generateBundle`, then retains only the verified bytes in an in-memory map keyed by their enumerated ship paths. Both documented `tools/dev.ts` modes use this Vite config. GET/HEAD serve those bytes directly from the application origin; MIME lookup/fallback is identical to the production Hono static server, with explicit content length, `no-store` and `nosniff`. Unknown paths in `/assets/vendor/` return empty 404, not redirects or SPA HTML. Raw paths are not decoded/normalized into aliases; POST/PUT/PATCH/DELETE return empty 405. Vite's earlier CORS handler answers OPTIONS with empty 204. Other application paths fall through normally.

There is no request-derived filesystem read, `public/` copy, help-origin selection or external fetch. Missing/tampered installs fail before middleware registration; changes after startup cannot replace verified bytes or expose newly added files. Picking up a newly reviewed resource inventory requires restarting the dev server, consistent with the build snapshot. The 185-file dependency/resource/license record above the historical sections is unchanged.

| Changed surface → existing consumer / direct risk | Exact evidence |
| --- | --- |
| Serve-enabled plugin → both documented Vite development modes; exact resources versus SPA fallback | `tools/gate-distribution.test.mjs`: real Vite GET/HEAD of the pinned Japanese CMap, PFB, TTF and notice verifies digests, sizes, MIME/headers; unlisted/alias/traversal paths 404, mutation methods 405, ordinary SPA route preserved |
| Shared inventory/resource validator → development and existing build/staging consumers | Same suite: snapshot survives later disk mutation without serving unlisted bytes; absent/tampered startup refuses; all existing owner/notice/duplicate/hash/output checks and real Vite emission/staging regression pass |
| Fixed application-origin resource URLs → Japanese and non-embedded Helvetica renderer in development | `help-viewer.spec.ts` new RV03 case starts the actual dev Vite config on an allocated port, imports the actual renderer, proves Unicode text/raster ink and local CMap/standard-font requests; unlisted path 404, zero foreign/API requests. Test explicitly disables the resolved API proxy, never uses the default API instance |
| Original viewer and test-config consumers → avoid replacing build-only success with a dev-only regression | Entire 12-case help spec retains build resources, HTML/PDF navigation, current external-launch authorization, script isolation, folder/grant checks, incomplete-resource refusal and focus; existing `help-pdf.test.ts` plus repo-wide static boundary scanner pass |

Fresh caller/test search and the pre-selection impact table are at the top of `R31.md`. No production file was added. The previous keyboard/menu/S26/scoped-runtime specs remain in the coordinator focused request; no control/auth/navigation implementation changed in this escalation.

### Exact escalation checks (not a gate)

**109 distribution checks**, **11 unit tests / 2 files**, **12 browser cases / 1 spec** passed (Edge port **54712**, zero skips/retries):

```sh
node --test --test-concurrency=1 tools/gate-distribution.test.mjs
npx vitest run apps/web/src/help-pdf.test.ts packages/storage/src/dormant-attributes-boundary.test.ts --maxWorkers=2 --no-file-parallelism
npm run check
npm run build
npm run provenance:check
# XTEA_E2E_PORT=54712 XTEA_BROWSER_CHANNEL=msedge
npx playwright test tests/e2e/help-viewer.spec.ts --workers=2 --max-failures=1 --retries=0 --forbid-only
git diff --check
```

Check passed with only the two pre-existing storage lint warnings; fresh build/staged extraction retained **296 files**, and provenance remains consistent but distribution unapproved (D9). Initial tooling run: 108 passed / 1 failed because the new test expected 405 for OPTIONS, but Vite's earlier CORS middleware returns empty 204. Inspecting middleware order established the cause; assert the empty 204 while keeping mutation-method refusal checks. The corrected full tooling suite passed. An earlier one-case browser probe on port **54711** passed before the explicit proxy-disable hardening; the final whole-spec run above includes that hardening. No retries or assertion weakening of PDF rendering.

### Exact focused gate request (coordinator only; not run here)

```sh
npm run gate -- --focused --spec tests/e2e/help-viewer.spec.ts --spec tests/e2e/keyboard-controls.spec.ts --spec tests/e2e/editor-menus.spec.ts --spec tests/e2e/menu-editor.spec.ts --spec tests/e2e/host-access.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --grep "help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help" --reason "R31 RV03 exact-byte same-origin CMap/font resources in actual Vite development and existing build paths; Japanese Unicode/ink and non-embedded Helvetica rendering, read-only enumerated paths, no SPA/network fallback, and startup/snapshot tamper refusal. Preserve RV01 actual-use authority, HTML/PDF navigation, keyboard/focus/output/report, menu, S26 host and scoped IMAGE/help consumers. Native ADD_SELECTED remains X1."
```

No engineering blocker remains for RV03. Independent re-review, focused/full integration acceptance, actual Mac operation and final D9 distribution approval remain unverified/unchanged; native ADD_SELECTED is still parked on X1.

## Earlier result — bundled Japanese PDF resources

Base `34ad0427`; checklist-first commit `e5a49735`. Coordinator reopened case 1 because refusal alone did not meet expected Japanese help viewing. **Case 1 and the four current resource criteria are now done on worker self-check evidence**; cases 2–5/RV01 remain intact, and native ADD_SELECTED stays blocked after M1 (X1). Independent re-review and coordinator gate remain pending. Previous refusal-only completion claims below are historical/superseded. No gate, delegation, dependency upgrade, external network access, ledger edit, deployment or history rewrite occurred.

### Bundle and licenses

The full [per-file name/size/license inventory](../distribution/pdfjs-resources-4.8.69.md) records all 185 files. `materials.json` → `dependencies["node_modules/pdfjs-dist"].resources` and the staged manifest additionally record every exact upstream source path, ship path, byte count, SHA-256 and applicable notice. Sources are the existing locked `pdfjs-dist@4.8.69` package; no upstream binary is changed.

| Bundled data | Files | Bytes | Actual package license |
| --- | ---: | ---: | --- |
| Packed `.bcmap` CMaps | 168 | 1,165,667 | Adobe Systems 1990–2009 BSD-style copyright/conditions/disclaimer/no endorsement |
| Foxit/PDFium `.pfb` standard fonts | 10 | 200,615 | PDFium Authors 2014 BSD-style conditions/disclaimer; no Google/contributor endorsement |
| Liberation `.ttf` standard fonts | 4 | 573,724 | Google 2010 / Red Hat 2012 SIL OFL-1.1; RFNs Arimo/Tinos/Cousine/Liberation; no standalone font sale, preserve OFL |
| Raw upstream license texts | 3 | 8,047 | Full corresponding actual texts, also served alongside the data |
| **Total** | **185** | **1,948,053** | Separate from the JavaScript Apache-2.0 license |

Readable notice copies are `docs/distribution/licenses/pdfjs-dist-4.8.69-CMaps-LICENSE.txt`, `...-standard-fonts-LICENSE_FOXIT.txt`, `...-standard-fonts-LICENSE_LIBERATION.txt`; only trailing whitespace is normalized in these readable copies. Exact raw upstream license bytes also ship publicly. No font is renamed, modified or sold separately. D9 final distribution/legal approval and the prior prebuilt-JS provenance limits remain unchanged; current-build-local staging is not approval to release.

### Implementation / impact

- Vite emits only reviewed dependency resources under **`/assets/vendor/pdfjs/4.8.69/`**, the existing application static-assets route. A general exact-byte dependency-resource adapter validates owner scope, output namespace/duplicates, size, digest and owned notice; staging requires every enumerated output, rejects tampering/absence and includes all source files in the build-input snapshot. No third-party font/CMap is mislabeled as project-authored source. Build/staged extraction now contains **296 files**.
- `cMapUrl`, `cMapPacked:true` and `standardFontDataUrl` are fixed to the main application's origin, never a help document/blob/host URL. Main-thread factories use only validated names, same-origin requests, no cookies/referrer, redirect refusal and the active abort signal. Bundled standard data is used rather than standard-system-font dependence. No CDN, help-origin or outside-host request occurs.
- The real Japanese Type0 `/UniJIS-UTF16-H` fixture now renders raster ink **and visible extracted `日本語` text**, with observed local `UniJIS-UTF16-H.bcmap` and `Adobe-Japan1-UCS2.bcmap` loads. Latin rendering also proves actual ink and local standard-font loading. Extracted text is escaped inside the opaque script-free frame; eval/PDF actions remain disabled.
- Missing CMap/font fetches and ErrorFont still refuse the entire document before publication, retaining authorized inert download. Real missing-font-dictionary and missing-bundled-map browser cases prove the failure path; unit cases also reject traversal and HTML static fallbacks without outside requests.
- An existing initial-blob-fragment/layout race surfaced in the broad help case. Controlled fragment navigation now happens on frame load, without guest DOM access, same-origin/script permission or key forwarding. A direct unit checks load/revocation, and the existing strict HTML/PDF anchor/focus assertions remain.

The fresh change→consumer→test table and original Session/help citations are at the top of `R31.md`. Existing whole keyboard, menu workflow, S26 policy/delivery and scoped runtime IMAGE/help consumers remain selected. New browser helper stays in `tests/e2e/support`; static production boundaries remain selected.

### Exact checks (not a gate)

**94 unit tests / 12 files passed**, with two workers maximum:

```sh
npx vitest run apps/web/src/RuntimeMenuHelp.test.tsx apps/web/src/ScopedRuntimeMenuHelp.test.tsx apps/web/src/help-pdf.test.ts apps/web/src/runtime-controls.test.tsx apps/web/src/components-focus.test.tsx apps/server/src/runtime-presentation-service.test.ts apps/server/src/runtime-presentation-endpoints.test.ts apps/server/src/runtime-route-policy.test.ts apps/server/src/host-access.test.ts packages/storage/src/host-access.test.ts packages/model/src/menu.test.ts packages/storage/src/dormant-attributes-boundary.test.ts --maxWorkers=2 --no-file-parallelism
node --test --test-concurrency=1 tools/gate-distribution.test.mjs
```

Distribution tooling: **105 passed**, including complete pinned-resource/actual-license coverage, wrong owner/output/duplicate/notice/size/hash rejection, real Vite emission and missing/tampered output refusal. `npm run check`, fresh `npm run build` (exact staged extraction), `npm run provenance:check` and `git diff --check` pass; only the two existing storage lint warnings remain.

**43 browser cases / 6 specs passed**, Edge port **54694**, zero skips/retries:

```sh
# XTEA_E2E_PORT=54694 XTEA_BROWSER_CHANNEL=msedge
npx playwright test tests/e2e/help-viewer.spec.ts tests/e2e/keyboard-controls.spec.ts tests/e2e/editor-menus.spec.ts tests/e2e/menu-editor.spec.ts tests/e2e/host-access.spec.ts tests/e2e/s12-runtime-admission.spec.ts --grep 'help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help' --workers=2 --max-failures=1 --retries=0 --forbid-only
```

Failure triage: 54691 refused a standard font because the first resource output prefix `/vendor/` was not served by the existing server; trace showed 404. Move resources/factories to the existing `/assets/vendor/` namespace—no new auth/static route. 54692 exposed the existing blob initial-fragment scroll race; apply the controlled hash after load, retain the sandbox and strict scroll assertion. The full help spec then passed **11 cases** on 54693, followed by all 43 on 54694. No sleeps, automatic retries or assertion weakening.

### Coordinator focused gate request for new tip

```sh
npm run gate -- --focused --spec tests/e2e/help-viewer.spec.ts --spec tests/e2e/keyboard-controls.spec.ts --spec tests/e2e/editor-menus.spec.ts --spec tests/e2e/menu-editor.spec.ts --spec tests/e2e/host-access.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --grep "help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help" --reason "R31 Japanese CMap and standard-font resources are exact-byte licensed application assets; real Japanese Unicode/ink and standard-font rendering, no help-origin/external resource fetch, genuine incomplete/missing-resource refusal with download, and controlled opaque fragment load. Preserve RV01 current external-launch authority, all keyboard/focus/output/report, menu, host policy and scoped IMAGE/help consumers. Native ADD_SELECTED stays X1."
```

No engineering blocker remains. Mac operation and independent/full integration acceptance remain unverified. The installed PDF.js package must include its full CMap/font directories when the coordinator builds; resources are emitted from that pinned installation, not downloaded or copied from help content.

## Previous review correction — RV-R31-1103A-01 / -02

Independent review of `1c0972f4` returned CHANGES REQUIRED. Checklist/reopening commit: `8d6af297`. Both findings are now **addressed on worker self-check evidence**, pending independent re-review and coordinator gate. The previous done states/counts below are historical, not independent acceptance. No gate, delegation, external network access, policy-kind change, dependency upgrade, amendment or rebase occurred. Native ADD_SELECTED stays blocked after M1 (X1); available cases 1–5 are done again.

| Finding / cases | Correction and evidence |
| --- | --- |
| RV01, cases 2–5 | Cached external native href/target is removed. Root click/Enter/F1 and viewer launch call the same authenticated current-menu/destination read at activation. Viewer launch retains its originating cursor/link, rather than substituting a root or arbitrary URL. A blank user-gesture window has no opener and gains a destination only after fresh authorization; denial/close/identity retirement closes that exact pending window. Successful launch has a fresh audit; popup refusal is visible/retryable with no raw-link fallback. Browser owner click/F1 deny after preflight, viewer deny after selection, allowed/regranted root and viewer success, runtime menu revoke after preflight/selection; units cover source provenance, duplicate prevention, late bodies and bound-identity replacement. |
| RV02, case 1 | Non-fetching CMap/standard-font factories record required resources even when PDF.js catches their rejection. ErrorFont common objects are checked before/after rendering; no rasterized page is published until the entire document validates. Real Japanese Type0 `/UniJIS-UTF16-H` input shows an explicit missing-CMap reason, no image/frame and inert download, with zero resource/network fallback. The positive Latin fixture now checks actual dark raster pixels, not merely an image element. This exposed another actual issue: outline-only rendering lacked standard-font outlines and also blanked Latin pages. Data-only browser FontFace/system fallback is enabled while eval/actions and resource fetches remain disabled. |

Impact table and original source citations: current correction section in `R31.md`. Direct old assertions in both help unit files and `menu-editor.spec.ts` were updated together. Entire keyboard spec, existing menu workflows, S26 owner/runtime delivery and scoped runtime IMAGE/help were retained. Static source boundary scanner and distribution tooling were run. No new production file or font/CMap payload was added; the browser-only generated Japanese PDF helper is under `tests/e2e/support/help-cmap-pdf.ts`.

### Correction checks (not a gate)

**90 passed / 12 unit files**, at most two workers:

```sh
npx vitest run apps/web/src/RuntimeMenuHelp.test.tsx apps/web/src/ScopedRuntimeMenuHelp.test.tsx apps/web/src/help-pdf.test.ts apps/web/src/runtime-controls.test.tsx apps/web/src/components-focus.test.tsx apps/server/src/runtime-presentation-service.test.ts apps/server/src/runtime-presentation-endpoints.test.ts apps/server/src/runtime-route-policy.test.ts apps/server/src/host-access.test.ts packages/storage/src/host-access.test.ts packages/model/src/menu.test.ts packages/storage/src/dormant-attributes-boundary.test.ts --maxWorkers=2 --no-file-parallelism
```

Earlier help-only selection: 36 passed / 5 files (same command's five web files). `help-pdf.test.ts` has five focused cases: swallowed CMap/font rejection, early/late ErrorFont, and valid object/raster/cleanup. **96 tooling checks passed**:

```sh
node --test --test-concurrency=1 tools/gate-distribution.test.mjs
npm run check
npm run build
npm run provenance:check
git diff --check
```

Fresh check/build/staged extraction pass; only the two pre-existing storage lint warnings remain. Provenance remains consistent and final distribution remains blocked/unapproved (D9), not newly authorized. **41 browser cases / 6 specs passed** on Edge port **54684**, with zero skipped/retried cases:

```sh
# XTEA_E2E_PORT=54684 XTEA_BROWSER_CHANNEL=msedge
npx playwright test tests/e2e/help-viewer.spec.ts tests/e2e/keyboard-controls.spec.ts tests/e2e/editor-menus.spec.ts tests/e2e/menu-editor.spec.ts tests/e2e/host-access.spec.ts tests/e2e/s12-runtime-admission.spec.ts --grep 'help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help' --workers=2 --max-failures=1 --retries=0 --forbid-only
```

All external launch browser fixtures are intercepted static pages on the local allocated server origin; none reaches an external host. Denied attempts create no destination request. Required CMap/font resources are not fetched. Failure triage before reruns: 54681's new actual-ink assertion found real blank Latin rendering; enable browser data-only font rendering, do not weaken the assertion. On 54682 four cases passed and a runtime case expected the owner-login heading incorrectly; snapshot showed the existing runtime-login shell after the asserted 401. Correct only that selector. The runtime preflight/selection and real Japanese refusal cases then passed on 54683 (3 cases). Final 54684 passed all 41, including allowed viewer regrant/launch and existing regressions.

Dependency record: retain `pdfjs-dist@4.8.69`, Apache-2.0, its existing LICENSE/Mozilla headers and payload hashes. `materials.json` now records explicit required-resource refusal and data-only browser font rendering; no additional font/CMap/native/WASM payload, notice obligation or redistribution clearance is asserted. Named CMap-dependent PDFs remain visibly unsupported unless their required resources are available within the implemented renderer; this result claims refusal, not Japanese glyph rendering. Mac remains unverified. No engineering blocker remains for the two findings; independent re-review/full integration acceptance remain pending.

### Focused gate for corrected tip (coordinator only)

```sh
npm run gate -- --focused --spec tests/e2e/help-viewer.spec.ts --spec tests/e2e/keyboard-controls.spec.ts --spec tests/e2e/editor-menus.spec.ts --spec tests/e2e/menu-editor.spec.ts --spec tests/e2e/host-access.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --grep "help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help" --reason "R31 RV01 actual root/F1/viewer external launch rechecks menu/auth/destination and audit, closes denied/retired blank windows and preserves source scope; RV02 missing CMap/font/ErrorFont refuses incomplete PDFs without network fallback, with real Japanese refusal and Latin raster ink. Preserve all keyboard/focus/output/report, menu, host-policy and scoped IMAGE/help consumers. Native ADD_SELECTED stays X1."
```

## Previous worker result (before independent review)

Base `0c5be784`; checklist-first commit `3817a30e`. Reviewable checkpoints: `ec934180` (server, +308/-5), `f15485e6` (PDF/dependencies/build, +1311/-83), followed by the final viewer/browser checkpoint supplied in the handoff. No ledger/dashboard, original-source, mise, deployment, remote or authentication-protocol changes. No delegation, gate run or independent-review claim.

| Batch case | State / evidence |
| --- | --- |
| 1 | **done:** HTML and PDF project/host help in an opaque empty-sandbox frame. HTML uses a passive structure and separately authorized raster images; PDF.js rasterizes pages without executing PDF actions/scripts/eval. Inert downloads remain available, including unsupported/render-refused inputs. Browser cases prove HTML script and PDF OpenAction non-execution. |
| 2 | **done:** current-document-relative paths, same-document HTML anchors and PDF `#page=1`, PDF relative URI annotations, allowed `..` inside the initial project help tree, visible outside/missing/unsafe denial. Opaque cursors bind project, principal/tab, menu, source and definition, expire after ten minutes and retain no bytes. Host reads recheck canonical folders each time. |
| 3 | **done:** absolute and native imported file: HelpURL use the same S26 folder reader as browse/edit; HTTP(S) requires the existing destination origin grant, preserves explicit native external links, and is never fetched by the server. Allow/deny host reads are audited. Default deny and revoked-folder/destination cases pass. No S26 policy kinds/semantics changed. |
| 4 | **done:** pointer, menu F1 and existing function F1 open the same viewer. Existing Modal owns focus/close/restoration and active-dialog guards. Sidebar-only F1 cannot catch ignored function events. Held old menu/project/bound-identity responses cannot publish or strand a new viewer busy. Full keyboard spec preserves previous control/tab/output/report cases. |
| 5 | **done:** real owner and admitted runtime browser roles, Web-authored absolute path and native-imported file URL; runtime OTHER menu and owner policy routes are refused. Existing current-menu/grant/credential scanning and lifetime/read-proof guards are retained. Runtime never sends an owner reference/inventory selector. |
| 6 | **blocked:** native R21 ADD_SELECTED is after M1 (X1); source/manual unavailable. No available control path is parked. |

Sources: pinned `Session.java:1219,1392–1408,3633–3662`, distribution Shift_JIS `Files/help/Menu.HTML:19,35`, existing R31 key citations, D1/D5(a). Former S26 blockers in historical sections below are now superseded; **only native R21 / X1 remains parked**. Mac and original GUI/distribution comparison remain unverified evidence, not new implementation blockers.

### Safety and UX boundaries

- Untrusted HTML links are numbered viewer navigation controls, not executable frame navigation. Each link/image reauthorizes before bytes are read. Authored CSS/forms/scripts/SVG/active resources are not copied into the frame.
- Script-free opaque frames cannot forward keys into the application. After clicking a document, Escape is inert and cannot close a caller; native Tab returns to viewer controls, where Escape/close restores the opener. The UI explains this; browser evidence explicitly exercises it. No same-origin/script exception or global key forwarding was added.
- Source-relative HTML fragments use a short-lived sandboxed blob URL with native anchor positioning; URLs are revoked on navigation/close. PDF page fragments address raster page anchors. Unknown anchors give a visible reason.
- PDF bounds: 100 pages, 1600 px longest rendered side, existing 8 MiB asset/host limit; unsupported/over-limit rendering remains visible with inert download. Full imported CSS/pixel matching is not claimed.
- New dependency `pdfjs-dist@4.8.69`, Apache-2.0. Actual license and Mozilla copyright headers are preserved; optional Node/native/font/WASM/CMap payloads are excluded. A fail-closed build-only resolver substitutes a throwing project module for PDF.js's optional Node transports. Final distribution/legal approval remains D9. The coordinator must install/extract this locked dependency in its checkout before gating; only this worktree has the exact local npm archive installed. npm arborist could not reify the existing junction-based installation, so installation used lock-only + exact archive extraction, without altering shared dependencies.
- Vite's final dynamic-import rewrite exposed stale CSS importer hashes. The collector now uses the final post hook, with unchanged exact source/chunk validation and a mutation-rejection regression. No provenance exemptions were added.

### Exact worker checks (not a gate)

Final broad applicable unit selection — **167 passed / 21 files**:

```sh
npx vitest run apps/web/src/RuntimeMenuHelp.test.tsx apps/web/src/ScopedRuntimeMenuHelp.test.tsx apps/web/src/runtime-controls.test.tsx apps/server/src/runtime-presentation-service.test.ts apps/server/src/runtime-presentation-endpoints.test.ts apps/server/src/runtime-route-policy.test.ts packages/storage/src/host-access.test.ts apps/server/src/host-access.test.ts packages/model/src/menu.test.ts packages/storage/src/dormant-attributes-boundary.test.ts packages/model/src/definition-node-options.test.ts packages/model/src/definition-source.test.ts packages/model/src/system-content.test.ts packages/storage/src/application-report-component-boundaries.test.ts apps/server/src/admission.test.ts apps/server/src/runtime-presentation.test.ts apps/web/src/RuntimeApplicationRunner.test.tsx apps/web/src/RuntimeApplicationRunner-real.test.tsx apps/web/src/AppStartGuard-real.test.tsx apps/web/src/OrdinaryStartGuard-real.test.tsx apps/web/src/components-focus.test.tsx --maxWorkers=2 --no-file-parallelism
```

Additional discovered runner import consumers — **45 passed / 8 files**:

```sh
npx vitest run apps/web/src/RuntimeAggregateDetached-real.test.tsx apps/web/src/RuntimeAggregateRestore-real.test.tsx apps/web/src/RuntimeBoundFetch-real.test.tsx apps/web/src/RuntimePrompt-real.test.tsx apps/web/src/RuntimeExecutionProvider.test.tsx apps/web/src/AppRuntimeLifetime.test.tsx apps/web/src/AppOwnerRecovery.test.tsx apps/web/src/ApplicationStudio-history.test.tsx --maxWorkers=2 --no-file-parallelism
```

Final help/focus follow-up — **26 passed / 4 files**:

```sh
npx vitest run apps/web/src/RuntimeMenuHelp.test.tsx apps/web/src/ScopedRuntimeMenuHelp.test.tsx apps/web/src/runtime-controls.test.tsx apps/web/src/components-focus.test.tsx --maxWorkers=2 --no-file-parallelism
node --test --test-concurrency=1 tools/gate-distribution.test.mjs
```

Distribution command: **96 passed**. Earlier unit checkpoints were 64 passed + 1 route-inventory failure (the new GET was missing from the test's expected inventory), then 65 passed after fixing that inventory; the complementary 12-file static/runner selection passed 101. All repo-wide static production scanning (`dormant-attributes-boundary`) and identified direct callers are included, not merely an arbitrary caller.

Fresh build/check and final browser selection (Edge, port **54676**) — **35 passed / 6 specs**, zero skips/retries:

```sh
npm run check
npm run build
# XTEA_E2E_PORT=54676 XTEA_BROWSER_CHANNEL=msedge
npx playwright test tests/e2e/help-viewer.spec.ts tests/e2e/keyboard-controls.spec.ts tests/e2e/editor-menus.spec.ts tests/e2e/menu-editor.spec.ts tests/e2e/host-access.spec.ts tests/e2e/s12-runtime-admission.spec.ts --grep 'help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help' --workers=2 --max-failures=1 --retries=0 --forbid-only
```

All applicable static/type/lint/sync checks pass; only the two existing storage lint warnings remain. Build staging/extraction succeeds as current-build-local, not distribution approval. `git diff --check` passes.

Failure triage before reruns: initial four-case browser scope falsely classified its own first navigation as remote while page.url was about:blank (one failure, one interrupted, two unrun); use the configured server origin, then all four passed. The 35-case scope subsequently passed on 54673 and 54674. A deliberately stronger single-case iframe-Escape probe on 54675 established that opaque-frame keys do not reach the parent; do not weaken the sandbox. The explicit native Tab→viewer Escape route is now explained and tested on the final 54676 run. Build investigation rejected PDF.js 5.4.624's unsupported import.meta.url rather than adding an exception, pinned 4.8.69, moved CSS collection to the final hook, mapped Node transports to an actual reviewed throwing source, and corrected the lock's package location to match this install. Each failure had a concrete cause before rerunning.

### Coordinator focused gate request

```sh
npm run gate -- --focused --spec tests/e2e/help-viewer.spec.ts --spec tests/e2e/keyboard-controls.spec.ts --spec tests/e2e/editor-menus.spec.ts --spec tests/e2e/menu-editor.spec.ts --spec tests/e2e/host-access.spec.ts --spec tests/e2e/s12-runtime-admission.spec.ts --grep "help-viewer.spec.ts|keyboard-controls.spec.ts|editor-menus.spec.ts|menu-editor.spec.ts|S26|runtime IMAGE and help" --reason "R31 cases 1-5: script-free HTML/PDF isolation, document-relative links/anchors and resources, S26 current folder/destination authorization and revocation, owner/runtime granted menus, imported/authored parity, menu/function F1 and opener focus; preserve all keyboard/output/report controls, menu editing, existing host policy/delivery and scoped IMAGE/help. Static boundary, identity/recovery and exact build-provenance risks have unit/tooling evidence. Native ADD_SELECTED remains after M1 X1."
```

Broad regression, coordinator gate and independent review remain pending. No engineering criterion remains open within available M1 scope.

## Historical batch 1022b1

## Current resumption: XF390 applicability and control evidence

Base `b740a06`. Read AGENTS.md, docs/gate.md, the task, prior R31 result/review, button/header references and ADR0005. Pinned read-only Driver source is `../.orchestration/sources/XeadDriver`, HEAD **1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`**. This resumption changes only keyboard/control acceptance evidence, not frame lifetime, record controls, typed dialogs, original source or the ledger. No delegation, deployment, push or independent-review claim.

### Source applicability

- **XF390 is headless in both definition forms.** The complete 3,541-line `XF390.java` contains no JButton, JTabbedPane, key listener, InputMap/ActionMap, KeyStroke, function-key setup or DISABLED_BUTTON_LIST/DISABLED_TAB_LIST reader. It extends `Component` (`:58`), prepares parameters/VMs, fetches the header and browses the generated PDF (`:120–199`). `:493–541` closes/commits, supports script cancellation and calls children; none creates an interactive report screen. Internal `evaluatingScriptTabIndex` selects a script/output block, not a user tab.
- `:345–359` reads ordered modern Detail definitions or clones the legacy root into one output block. This changes report content, not keyboard applicability. The legacy browser case imports actual single-detail XML, then authors independently scoped wait probes in the common canonical model: legacy root Script children otherwise belong to both readers. It does **not** claim native legacy per-owner script encoding.
- Caller Number/Position keys remain source-backed by `XF100:923–983`, `XF200:1085–1166`, `XF300:1460–1533`, `XF310:1408–1472` and the prior XF110 trace. XF200 `:1071–1083,1229–1245` and ADR0005 govern sensible focus and invocation-local restrictions; a BU edit of the parameter Map is not invented as a new XF200 dynamic-button API. Existing XF310 dynamic restrictions remain covered.
- No XF390-native Escape/F1/button/tab/navigation bindings are added. Escape and choices belong to the **active script dialog or child**; the headless report decides how that answer affects cancellation. Shared PDF links retain native Enter activation after the caller completes; bytes remain private while it waits.

### Whole-item criterion mapping

| # | Disposition and evidence |
|---|---|
| 1 | Complete on available owners. New Web ordinary, modern-imported retained and legacy-imported ordinary XF200 → XF390 browser cases prove F3/F6 final-Position aliases and pointer CALL parity; no report panel is invented. Prior XF100/110/200/300/310 keys and OUTPUT cases remain selected. |
| 2 | Complete on available owners. New storage test rejects disabled, overwritten and unknown report CALL slots without consuming state; restrictions survive CHECK/child return/reload. It also rejects parent CALL sources in an active report wait and stale changed requests. Browser assertions prove disabled F8, final source IDs and no duplicate output. Existing type-valid tab restrictions, aggregate dynamic restrictions and forged-operation regressions remain. |
| 3 | Complete on available owners. New browser cases prove header Escape, child cancel click, nested header/detail choice navigation/Enter, restored launch-button focus, sensible caller-field focus after child reload, accepted draft preservation, caller reload and final Escape. Keyboard/pointer report content and page operators match; completed PDFs support native link Enter without losing focus. Prior search/tab/prompt/validation/XF290 tests remain. |
| 4 | Complete. New cases cover modifier/repeat/composition/keyCode-229 guards, no caller F2/F3/F6/F8/F10 leakage through waits, deterministic held launch **and nested-choice** requests, duplicate/Escape suppression while pending, held recovery and active-child-only keys. Exactly two successful outputs emerge from four accepted launches (two cancelled), not from ignored keys. |
| 5 | Complete on available paths. `application-keyboard-controls.test.ts` adds report-specific retained state/server enforcement. `keyboard-controls.spec.ts` adds three source-form/caller combinations with scope, focus, stale, held pending/recovery, output parity and narrow layout assertions. Browser-only fixture lives at `tests/e2e/support/report-keyboard.ts`; no production/unit code imports it. The exact clean focused gate runs the **entire** keyboard spec, including existing caller/XF290/OUTPUT compatibility, then affected units. The final handoff supplies its SHA and `.scratch/gate/<sha>.focused.json`. |
| 6 | Available resumption complete. R23/R24 are integrated and no longer dependencies. Prior XF110, retained XF310, available R21 CALL_TO_ADD, R22 operations, XF290 and R32 OUTPUT evidence is preserved. The existing shared control engine already enforces the new report paths; no report-specific production shortcut or native control is necessary. |

### Remaining external blockers and evidence limits

1. **R21 native ADD_SELECTED source/compatibility evidence** for the native selection-definition/dialog path. The available generic AddRowList and CALL_TO_ADD paths remain enforced and tested; this does not defer them.
2. **S26 active-help browsing policy**: approved sandboxed HTML/PDF viewer, relative-link navigation and explicit host-filesystem authorization for absolute/file: HelpURL. Authorized relative downloads via I07 already work and are not blocked.

No R23/R24, R22, XF290 or OUTPUT owner remains blocked for R31. Distribution 1.3.36 interactive-keyboard comparison and Mac operation remain unverified evidence, not new implementation blockers. Focused verification is not full regression/integration authorization; fresh full gate and independent review remain the coordinator's responsibility. Earlier sections below are historical, including their superseded XF390 dependency.

## Historical batch 1018b3

### Historical resumption

Base `747a265`. Read task checklist, prior R31 evidence/reviews, button/header-execution references and ADR0005. Original sources are read-only at `../.orchestration/sources/`; `XeadDriver` HEAD is pinned **1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef`**. No ledger, frame-lifetime, Map-conversion, dialog-owner, source or deployment edits; no delegation or independent-review claim.

| # | Disposition on available capabilities |
| --- | --- |
| 1 | Complete. Existing final Number/Position dispatch is reused for newly integrated OUTPUT on XF100/110/200/300/310, including overwritten EXIT-to-OUTPUT aliases. XF110 main/edit stages remain distinct. XF290 is noninteractive, not an absent control engine (see source trace below). |
| 2 | Complete. Storage tests reject overwritten, disabled and unknown OUTPUT slots even when another OUTPUT is enabled, without consuming the offered step or committing. XF310 CHECK-derived dynamic restrictions reject both aliases and forged output requests. Existing disabled tabs/buttons and aggregate operation enforcement is preserved; no DISABLED contract is invented for XF100/110/290. |
| 3 | Complete on available paths. Click and key OUTPUT produce identical XLSX bytes/current drafts; pending completion restores the triggering control/input. Keyboard context-menu Escape restores the table opener without closing the parent. F1 and menu clicks deliver authorized local help downloads. Existing search/tab/reload/child-close/validation regressions remain. |
| 4 | Complete. Output popup now shares active-dialog/repeat/IME/keyCode-229 guards, rejects inappropriate modifiers and preserves Shift+F10/native context activation. Pending OUTPUT ignores repeat actions and Escape. Help resolutions are project/reference keyed and aborted on replacement: a late response cannot enable another menu/project. |
| 5 | Complete on available paths. `application-excel-output.test.ts`, `RuntimeMenuHelp.test.tsx`, `runtime-controls.test.tsx` and `tests/e2e/keyboard-controls.spec.ts` extend existing evidence with all-five-screen OUTPUT aliases, disabled/forged/dynamic/stale/pending requests, click/key byte parity, focused draft retention, popup focus, narrow layout, authorized help, missing/unsafe help and native PDF link Enter. The final clean-tree gate JSON supplied with the worker SHA is authoritative. |
| 6 | Available resumption complete. XF290 R15/R16, R32 OUTPUT and I07 resolver are no longer blockers. XF110 R09–R11, retained XF310 R20, available R21 CALL_TO_ADD and integrated R22 DELETE/numbering/removal remain covered. Only the concrete dependencies below remain. |

### Newly traced pinned source

- `XFUtility:2680 onward`: exact strings 2–12 bind function keys. `XF100:923–983`, `XF110:867–916`, `XF200:1085 onward`, `XF300:1460–1533`, `XF310:1408–1472` bind Number to the final Position action. Existing eligibility/disabled behavior is unchanged.
- OUTPUT actions: `XF100:1373–1375`, `XF110:1295–1297`, `XF110_SubList:1200–1204,1600–1602`, `XF200:1554–1556`, `XF300:2012–2014`, `XF310:2273–2275` browse the Excel result without closing the screen. XF100/300 also expose table popups (`XF100:964–967,1316–1318`; `XF300:1504–1507,1903–1905`). Web keys and popup/clicks use the same offered OUTPUT source; output does not advance the retained reply step.
- **XF290 has no key listeners, InputMap, KeyStroke, function-key setup or interactive function panel anywhere in its 1,899-line source.** It extends `Component`, executes `fetchTableRecord`, calls `session_.browseFile(createPDFFileAndGetURI())` (`:136–146`) then closes (`:157–160`). Thus no XF290 Escape/F1/definition keys are invented; any script child dialog retains its own existing owner. The download link uses accessible native Enter activation. R15/R16 are integrated, not blocked.
- `Session:1219,1392–1408`: help is selected-menu HelpURL, not function-derived. I07 `/assets/resolve` and `/assets/download` now authorize relative/`<CURRENT>` menu references; missing/ambiguous/unsafe references stay diagnostic. Downloads stay octet-stream + attachment + CSP sandbox + nosniff. Uploaded HTML is never rendered in the application origin. Safe HTTP(S) help remains unchanged.
- Supplied Function100/300/310.HTML key/restriction sections are retained in `manual-coverage.json`; these source-backed controls do not claim new distribution 1.3.36 GUI or Mac verification.

### Current concrete external dependencies

1. **R23/R24 XF390**: its report owner/selection UI is not integrated. No guessed function-screen keys are added for an absent owner.
2. **R21 native ADD_SELECTED evidence**: generic AddRowList controls are enforced, but native selection-definition/dialog compatibility evidence remains an owning-capability dependency. Available CALL_TO_ADD is complete.
3. **S26 help browsing policy, narrowly**: project-relative help is now authorized and downloadable. There is no approved sandboxed HTML/PDF help viewer/relative-link policy, nor explicit host-filesystem authorization for absolute/file: HelpURL. These remain visible blocked references or inert downloads, not silently opened documents. This is NOT an absent I07 resolver or a blocker to available help delivery.

No remaining concrete R22 operation is deferred by this resumption. Distribution 1.3.36 interactive keyboard comparison and Mac operation remain **unverified evidence**, not implementation claims.

## Integration regression follow-up

Integration full gate `../integration/1018b3/.scratch/gate/44608f90b0d4.json` exposed the missed `editor-menus.spec.ts:44` warning assertion. Reproduced on clean candidate `3e5d965` with `npm run gate -- --spec tests/e2e/editor-menus.spec.ts`; its local gate JSON records the failure. The Editor and canonical validation now share `menuHelpReferenceNotice`: retain the safe-HTTP(S) warning while explaining authorized relative downloads and blocked absolute/parent/non-HTTP(S) URL navigation. This also resolves nonblocking wording finding **NB-R31-01** without granting any new access. The browser assertion remains and now additionally checks the authorization policy, no unsafe links, and warning removal for safe HTTPS; model tests retain relative and unsafe references without promising access. Final clean-tree gate runs explicitly include both `editor-menus.spec.ts` and `keyboard-controls.spec.ts`; the handoff supplies the final SHA/JSON.

## Historical batch 1013b4 disposition

Resumed R22 integration `60d6376` from task clarification `75fd161`. Read the [previous accepted review](../review/reports/R31-476b56f8.md), [earlier review](../review/reports/R31-f77f25b3.md), [R22 evidence](R22-evidence.md) and pinned read-only Driver 1.3.34 `6c077773` source. No ledger, original-source, deployment, argument-conversion, prompt-exchange or invocation-lifetime redesign changes; no delegation or independent-review claim.

## Historical 1013b4 numbered criterion disposition

| # | State | 1013b4 evidence |
|---|---|---|
| 1 | Implemented on available owners | Existing Number/Position dispatch covers header DELETE, pre-BC ADD_ROW and selected-row REMOVE_ROW. Ordinary composite-key and nested date-key browser cases prove final Position aliases for DELETE (F2/F9) and REMOVE_ROW (F5/F6), not visual positions. REMOVE_ROW clicks and keys use the same focused/selected detail and staged-removal helper. |
| 2 | Implemented on available owners | DELETE preflight rejects explicit disabled, overwritten, unknown and non-DELETE slots even if another DELETE is enabled. REMOVE_ROW publishes enabled final slots; controls and per-row staging share the same aggregate removal permission. Storage/browser tests prove static/dynamic/overwritten-slot refusal of forged CHECK/save/DELETE removals before consuming the reply step, plus BD/AS veto and DB/audit/revision invariance. No XF310 disabled-tab contract is invented. |
| 3 | Implemented on available owners | Existing focus hooks restore ADD_ROW/DELETE triggers after waits/cancel and prioritize invalid header fields after BD wait cancellation. REMOVE_ROW remembers row identity independently of definition-button focus, confirms the selected target, restores the opener on cancel, and focuses the row's undo control after staging or BD veto. Reload recovers DELETE confirmation; nested DELETE/SAVE return 30/20. Existing search/tab/prompt/child-close regressions remain. |
| 4 | Implemented | New DELETE/numbering tests prove modifier/repeat/IME guards, child-only keys, pending duplicate suppression, independent Escape, confirmation/BD wait cancellation, stale reply refusal and narrow-layout usability. No other dialog's keyboard behavior changed. |
| 5 | Implemented on available owners | `aggregate-operations.test.ts`, `application-keyboard-controls.test.ts` and `keyboard-controls.spec.ts` cover final REMOVE_ROW slots, ordinary/retained controls, selected targets, cancellation/focus, pending-new-row discard, existing BD/AS veto and successful single-row deletion in unrelated composite/date-key definitions. Previous DELETE/numbering regressions remain. The task gate JSON is the authoritative clean-tree test verdict (supplied with the worker SHA). |
| 6 | Available resumption complete; named external dependencies retained | Header DELETE, pre-BC numbering and their nested waits are no longer blocked. XF110 R09–R11, XF310 R20 and available R21 CALL_TO_ADD remain implemented. Only the concrete external owners/adapters listed below remain unavailable. |

Source anchors re-read for this resumption: `XF310:1248–1261` Number restrictions; `:1408–1472` Enter/F1/Escape and final Position dispatch; `:1876–1952` DELETE confirmation, detail queue then header BD/AD and commit; `:2020–2145` pre-BC numbering/addition; `:2161–2225` native selected-row REMOVE_ROW validation/confirmation; `:2240–2278` action dispatch. The Function310 help body remains absent from supplied source copies; its inventory entry is retained. Distribution GUI/keyboard comparison and Mac operation remain unverified, not implementation blockers.

## Prior batch 4/4 evidence

Resumed integrated work from `a103adc` (task clarification `26bdaca`). This earlier resumption completed available XF110 R09–R11, retained XF310 R20 and available R21 CALL_TO_ADD control paths; the evidence below remains applicable except for the superseded DELETE/numbering dependency.

## Source-backed criteria

Read-only pinned Driver 1.3.34 `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` copies at `../.orchestration/sources/` (the shared source directory, not this worker's local `.orchestration/`):

- `XFUtility.getKeyStroke`, `XF100:923–983`, `XF200:1085–1144`, `XF300:1460–1533`, `XF310:1408–1472`: exact Number strings 2–12 bind Position actions. Overwritten positions retain earlier key aliases; repeated Numbers use the last binding. Existing record mode eligibility is preserved.
- `XF110:867–916`: main stage binds EXIT/NEXT/OUTPUT only; edit-stage owner already supplies EXIT/PREV/UPDATE/OUTPUT. `XF110:1809–1886`: Ctrl+L normal listing, Ctrl+Shift+L reversed definition ordering, first-row Up to filters/search and Enter/Space row selection. Native accessible Tab/Shift+Tab and Space behavior is retained.
- `XF200:1071–1083,1230 onward`, `XF300:1359–1380`, `XF310:1248–1261`: first editable component and type-specific restrictions. No disabled-tab contract is invented for XF110/XF310, nor disabled-button contract for XF100/XF110. Existing [button reference](../inventory/driver-button-reference.md), [header reference](../inventory/driver-header-reference.md) and [ADR0005](../adr/0005-deterministic-button-restrictions.md) remain authoritative.
- XF110 prompt field listeners (`4374 onward`), XF200 PromptCallField (`3828 onward`), XF310 PromptCallField (`5545 onward`): Shift+Enter prompt activation. Web also accepts it on the associated input/textarea/cell.
- `XF310:157–161,1408 onward`: independent Escape/menu return, Enter CHECK in editable single-line fields, definition actions in both header/detail areas. Editable textarea newline and caret/selection behavior remain native.
- `Session:1392 onward`: F1 uses selected-menu help, not an inferred function URL. Safe HTTP(S) help and visible diagnostics are preserved.

Manual coverage remains indexed in `docs/inventory/manual-coverage.json`. Driver 1.3.36 GUI comparison and Mac operation are unverified; this work does not claim independent review or compatibility verification.

| # | State | Implementation/evidence |
|---|---|---|
| 1 | Complete on all available owners | Prior XF100/XF200/XF300 controls preserved. XF110 uses stage-specific `batchButtonKeys`; retained ordinary/nested XF310 binds `definitionButtonKeys` to authoritative final-slot controls, including CALL_TO_ADD and EXIT. No Number inferred from visual position or Web fallback. Unsupported actions stay visible/disabled. |
| 2 | Complete on all available owners | `aggregateButtons` publishes exact final-slot restrictions alongside existing operation restrictions. Disabled/overwritten CALL_TO_ADD and disabled ADD_SELECTED entry are rejected before consuming the retained reply step. Dynamic controls reconcile on acknowledged turns using the existing captured parameter map; preflight does not execute guest getters. Disabled ADD_ROW still rejects forged new rows, but does not forbid editing/CHECK of rows already authorized by CALL_TO_ADD. Existing record/header forged-operation enforcement is preserved. |
| 3 | Complete on all available owners | XF110 checkbox Enter/row arrows, prompt Shift+Enter for batch inputs/cells and Ctrl+L/Ctrl+Shift+L are wired. Reversal applies to the whole definition ordering and key tie-breakers, not a guessed first column. XF310 single-line Enter CHECK and independent Escape/menu return work. Shared launcher-local focus memory covers inline/modal XF310 and identifies distinct detail regions. Restoring/search/stage/child-close/validation focus preserves editable-input behavior. |
| 4 | Complete | Shortcuts use the same enabled DOM controls as clicks, scope to the active dialog, and reject modifiers/repeat/IME and pending/recovery turns. Aggregate Modal receives busy state. Input Enter cannot fall through to implicit SAVE for ignored keys. Editable-cell arrows and textarea newline remain native. |
| 5 | Complete on available paths | `application-keyboard-controls.test.ts`: forged disabled/overwritten ordinary and nested aggregate calls without advancing step, fresh restriction reset, dynamic CHECK restrictions, authorized CALL rows versus forged ADD_ROW, Escape MENU result and complete-order reversal. `function-keys.test.ts`/`runtime-controls.test.tsx`: final slots, exact tokens, visible dependencies, cell prompt guards and caret preservation. `tests/e2e/keyboard-controls.spec.ts` preserves previous tests and adds XF110 stage/alias/row/prompt/search/reload/narrow tests plus ordinary/nested XF310 disabled keys, child boundaries/focus, CHECK, reload and stale replies. |
| 6 | Complete dependency inventory; available resumption finished | XF110 and retained XF310 are no longer reported absent. CALL_TO_ADD controls use the integrated retained owner. The existing AddRowList browser path is enforced but is not claimed as native R21 ADD_SELECTED compatibility evidence. Remaining dependencies are listed below. |

## Historical dependencies (superseded by 1018b3)

Prior batches listed XF290 R15/R16, R32 OUTPUT and S26/I07 local/relative delivery as absent. Those owners/adapters are now integrated and the available control paths are complete. The current dependency list at the top replaces that earlier inventory; it does not defer any available R22 operation.

## Review 1 corrections (RV-R31-01–03)

All blocking review findings are fixed, not parked. Implementation self-check first reproduced four browser failures against `ac84bc4`: candidate Enter left all three rows unchanged; the second enabled ADD_SELECTED slot was missing; ownerless imported ADD_SELECTED disappeared; and read-only ordinary XF310 lacked in-screen focus.

- **RV-R31-01:** AggregateEditor checks DOM ownership before either shortcut dispatch or ignored-input Enter suppression. Portalled child forms keep their native Enter submit, while parent modifier/repeat/IME Enter still cannot submit SAVE. Focus memory also ignores portalled child targets.
- **RV-R31-02:** Available candidate owners render every final ADD_SELECTED slot, including separate IDs, disabled reasons and overwritten-position key aliases. Initial list operations carry an optional definition button ID; retained preflight rejects disabled/overwritten slots without consuming the step. The old unnumbered Web fallback/re-search requests remain compatible. Ownerless imported actions remain visible/disabled with an R21 dependency reason. This fixes the available Web path, independently of native ADD_SELECTED evidence.
- **RV-R31-03:** Inline focus restoration falls back from editable fields to enabled operations, then an in-screen focus target. AggregateEditor is focusable even without eligible descendants. Read-only opening/reload can receive its shortcuts.

`tests/e2e/keyboard-controls.spec.ts` now includes the four baseline counterexamples; storage regression covers all-disabled, overwritten and individually disabled initial list operations plus enabled final-slot success. Model regression retains the ownerless slot and dependency reason. These are implementation self-checks, not a new independent review verdict.

## RV-R31-04 remediation

Independent review `../.orchestration/r31-1013b4-review1.md` targeted `d1677289e64cd565769846e486ba1b5bfecd262e`. It correctly rejected treating REMOVE_ROW control wiring as an external dependency. The former always-disabled expectation and blocker are removed; this is an implementation fix, not a relabeling. This section is the worker's self-check, not an independent re-review verdict.

- Source `../.orchestration/sources/XF310.java:2161–2225,2265` uses the active detail row, detail BD and header BD/AS, confirmation/cancel, then a removed-row queue (current rows) or discard (pending rows). `aggregateButtons` now exposes supported final REMOVE_ROW slots with exact restrictions. `AggregateEditor` tracks the focused/selected row by stable key/new-row ID, keeping the selection when the user focuses a definition control. Keyboard aliases and clicks open a shared Modal confirmation for that target and call the same draft mutation as the per-row Web removal/undo controls. Focusable row sections also permit selecting read-only rows.
- Confirmation cancellation changes neither draft membership nor DB effects and returns focus to the opener. Confirmed staging focuses the selected row's undo control; newly created rows are discarded and focus falls back to the nearest remaining row. A refused deleted row exposes an invalid undo control so the existing focus hooks lead the user back to the recoverable row rather than an unrelated header field. Shared shortcut guards exclude modifiers/repeat/IME and child/background dispatch.
- Persistence is unchanged: `application-runtime.ts`'s common aggregate write steps retain detail BD and header BD/AS validation, veto accumulation and CHECK/save/DELETE ownership. Web removal remains staged/deferred, as documented in [R22 evidence](R22-evidence.md): it does not claim native Swing's immediate pre-confirmation script timing. The confirmation explicitly explains the deferred validation. This timing adaptation remains visible compatibility debt, not an excuse to disable the available definition control or a new implementation blocker.
- `RV-R31-04` browser cases prove ordinary and nested Number/Position aliases, click/key success, row-1 versus row-2 selection, exact disabled slots, dynamic restrictions, guarded forged CHECK, cancel/opener focus, confirmation scope, BD refusal and correctable undo, new-row discard and successful single-row DB deletion without affecting the other parent. Storage cases additionally prove overwritten-slot restrictions, step-preserving CHECK/save/DELETE refusal, detail BD and selected-row header BD/AS vetoes, raw DB/audit/revision invariance and SAVE return 20. No alternate save engine, ledger edits, delegation or changes to other dialogs' keyboard behavior were introduced.

## Verification record

Run the task-prescribed clean-tree `npm run gate -- --spec tests/e2e/keyboard-controls.spec.ts` on the final implementation commit. The worker handoff supplies its fixed SHA and `.scratch/gate/<sha-prefix>.json`; that JSON is the authoritative verdict. Gate evidence is separate from independent review and ledger promotion. No deployment or push is performed.
