# E22 — launch, settings and related-design evidence

## Scope and evidence boundary

The five-criterion implementation checklist in [E22.md](E22.md) is preserved below, with review-1/review-2 corrections and remaining compatibility-evidence limits recorded explicitly. Original-GUI/Mac comparison is not an implementation blocker for these corrections. This work does not implement E12's inert layout preview or E13's history, edit ledgers, or assert independent re-review / compatibility verification.

Read [AGENTS.md](../../AGENTS.md), [full-feature-contract.md](../full-feature-contract.md), [the issue source table](../handoff/issues/E22.md), [source manifest](../inventory/sources.json), [attribute inventory](../inventory/details.md), and the existing Editor system/import/runtime adapters. Sources inspected:

| Source | Pin / exact evidence |
| --- | --- |
| `XeadEditor/src/xeadEditor/Editor.java` | `ee19a27609b2749110ec39b62d4540693347fe09` (1.3.34), SHA256 `ac8301ce9092f20c4186ec8578b3769a86fb035e9b595fb7ca66c291053909a4`, matches manifest. Retrieved pinned raw source into ignored `.scratch/Editor.java`. |
| Editor properties loading | L2853–2928: working-directory `xteaedt.properties`, otherwise jar directory; `Properties.load(InputStream)`. Eight properties enumerated below. |
| Editor startup / System fields | L2662–2669, 2722–2730: `SkipModuleCheck` and `AutoConnectToEdit`. L16353–16410: file/launch/date/font/hash/network values; booleans true only for `T`. L19864–20065: persistence. |
| Editor launch | L27772–27853: update fields; prompt save-or-return when dirty; Windows `javaw` vs other `java`; VM options; jar path; XEAF path; optional Editor user/password; optional `SKIP_PRELOAD`; optional `FUNCTION=<id>`; external `Runtime.exec`. |
| Editor related Modeler | L28124–28148: replace extension `xeaf`→`xead`; prompt for a file if missing; desktop-open. This filename heuristic is **not** adopted as a confirmed Web mapping. |
| `XeadDriver/src/xeadDriver/Session.java` | supplied `../.orchestration/sources/XeadDriver`, HEAD `6c077773b74c6d7dbcc253835cf8d347e4ffb1ef` (1.3.34), SHA256 `598412ec8a021a1a90adca6d98839830ca5563ef2e04a8acd9281719e6b56e5d`, matches manifest. |
| Driver argument parsing | L242–262: recognize `SKIP_PRELOAD` and `FUNCTION=` anywhere; other args fill file, user, password. L264–326: require file, parse, authenticate, initialize, show menu or execute specific function then close session/process. L372–397: specific function with empty parameter map. L1217–1229: skip flag bypasses menu function preloading. |
| Distribution `driver/help/Function000.HTML` | Now supplied under `../.orchestration/sources/driver/help`; SHA256 `06430109427d0d28ec0201bd4977f06a93e6727aa077a37098a5ad809f3c633f`, matches the 1.3.36 manifest. CP932 decoded copy read completely. L31–32: Editor button executes in Driver; ordinary/no console executes at startup (timer console is distinct). L42: Editor properties control script fonts/colors. L148–156: explicit commit and cancellation rollback. |

**Compatibility evidence limits (not implementation blockers):** function HTML pages are now supplied and the relevant `Function000.HTML` was checked above. At this correction's source check, the supplied help directory contains Function000/100/110/200/290/300/310/390, FunctionList and XeafFileFormat, but not the task's `System.HTML`, `MainMenu.HTML`, or `Index.html`. Their requested 1.3.36 line references therefore remain unexamined; no guessed contents or hash-match claim is made for those three files. The pinned Editor/Driver Java remains the settings/CLI/related-file evidence. Original-GUI comparison, timer-console compatibility, Mac font availability/native operation and the XF300 missing-key interaction noted below remain outside this correction's compatibility claims.

## Complete settings / launch mapping

### Editor `xteaedt.properties`

All eight properties read by the pinned Editor are accounted for. `Editor表示設定` is browser-local, versioned under `xtea.editor.preferences.v1`, shared across projects in that browser, separate from draft/applied application definitions. Explicit save validates and persists; save errors are visible, not success notices. Corrupt stored settings are reported and not overwritten on load. JSON and native `.properties` import are non-executing adapters; properties use Java input-stream Latin-1 bytes, Unicode escapes, escaped separators, continuations, duplicate-last-wins and native RGB→CSS hex conversion. Unknown properties (including unsupported platform paths) survive import/save/reload; their values are not rendered in the unknown-key summary.

| Native property | Web equivalent / explicit difference |
| --- | --- |
| `MainFont` | Studio font-family preference; installed browser font/fallback, not Swing font discovery. |
| `MainFontSize` | Studio inherited text size in px; modern headings/control layouts remain responsive. Native accepts integer >=16; Web deliberately bounds both sizes to 10–40px. |
| `ScriptFont` | Script code-input font family. |
| `ScriptFontSize` | Script code-input size (10–40px). |
| `ScriptBackground` | Script input background, native `r,g,b` imported as `#rrggbb`. |
| `ScriptForeground` | Script input text color, same conversion. |
| `ScriptCaret` | Script input caret color, same conversion. |
| `BackupFolder` | Unsupported arbitrary host-folder access; retained as an unknown setting, prominently explained. Existing server backup-before-apply remains in the project backup directory. No imported path is executed or used as a filesystem destination. |

CSS values are validated before application; font names cannot contain CSS declarations/URLs. Imported preferences are not application scripts. The adapter does not change the project's original XML/source tree.

### System launch attributes and Driver arguments

These remain editable/persistent on the common `ModelDocument.attributes` / `EditorSystemInspector` path for new and imported definitions; unknown attributes and `sourceTree` remain intact. Unsupported settings are visible in the settings panel and inspector, not silently treated as working switches.

| Native setting / argument | Web mapping |
| --- | --- |
| XEAF filename (first positional argument) | Project UUID + immutable applied document ID + applied revision; actual returned identity is displayed in Driver, not inferred from a name or current dropdown. Import source identity/tree are retained. |
| `FUNCTION=<id>` | Persistent `WebStartFunction` attribute selected from that document's functions; empty = ordinary launch. Only the **applied** value is used. Exact unique function ID is validated at apply and runtime boundaries before session creation, and diagnosed in drafts. Specific-function startup enters the retained runtime invocation. Unlike native one-shot process exit, Web remains available for results/editing/session-end. |
| `EditorUser`, `EditorUserPassword`; positional user/password | Preserved, but automatic native-login argument forwarding is explicitly unsupported. Never converted to a URL, passed to subprocesses, or used as Web session credentials. S12 owns authentication. |
| `DriverVMOptions`; `java` / `javaw`, `-jar`, jar path | Preserved; external JVM/process/platform switches explicitly unsupported in Java-free Web. No shell-command construction. |
| `SkipPreload` → `SKIP_PRELOAD` | Preserved (`T` boolean); native module preload is not implemented by the Web runtime (E05 dependency). Web does not pretend toggling this changes preload behavior. |
| `AutoConnectToEdit` | Preserved; JDBC auto-connect unsupported. Editor/design-only operation needs no business DB connection; project SQLite is managed by the platform. |
| `SkipModuleCheck` | Preserved; native startup module scan unsupported. It never disables Web validation or allows invalid launch identities. |
| `DateFormat` | Existing shared session date-format adapter consumes the applied value; unrelated to browser-local Editor font preferences. |
| `SystemFont` | Preserved native Driver font setting, not interpreted as browser-local `MainFont`. Native Swing font semantics unsupported. |
| `HashFormat` | Preserved and syntax-checked by the system inspector; native authentication/hash behavior is not implemented by this launch work. |

For completeness, the other existing System settings inventoried by `systemFields` remain on the same Editor path (not newly claimed as runtime support by E22):

- `DatabaseName`, `DatabaseUser`, `DatabasePassword`, `AppServerName`, `DBCP`: retained; native JDBC/DB method/connection-pool settings not used to launch the Web process. Same for SubDB children (`ID`, `Name`, `Description`, `User`, `Password`, `DBCP`).
- `VariantsTable`, `UserTable`, `UserFilterValueTable`, `NumberingTable`, `UserVariantsTable`, `SessionTable`, `SessionDetailTable`, `TaxTable`, `CalendarTable`, `ExchangeRateAnnualTable`, `ExchangeRateMonthlyTable`: existing shared control-table definitions remain editable; this change neither implements missing control-table consumers nor replaces existing consumers. They are not CLI launch switches.
- `ImageFileFolder`, `WelcomePageURL`, `OutputFolder`, `LogFileFolder`, `LoggingSize`: retain native values; existing content/output adapters are separate; arbitrary native folder/log/shell semantics are not activated by launch settings.
- `ProxyIP`, `ProxyPort`, `SmtpHost`, `SmtpPort`, `SmtpUser`, `SmtpPassword`, `SmtpAdminEmail`: retained; this launch adapter does not configure host networking/SMTP.
- PrintFont children (`ID`, `FontName`, `PDFFontName`, `PDFEncoding`), system description/version, LoginScript/ScriptFunctions and subsystem definitions keep the existing shared editing/export path. They are not editor-display preferences. Existing plaintext credential/export warnings remain.

### Applied launch, mappings and transitions

- Navigation to Driver never saves or applies a draft. Apply is the existing explicit save/plan/backup/apply workflow. Launch validation supplements, rather than replaces, existing schema checks and per-function compatibility diagnostics. Unsupported functions remain visible and fail explicitly at invocation; this is not a claim that every function type is executable.
- No-active state and unavailable launch both offer return to Editor. Actual server-returned document name **and ID and revision** are displayed. Saved draft revision / unsaved changes are distinguished from the active snapshot. Applying only changes active metadata in Studio; it does not create a false dirty draft by replacing equal objects.
- Related designs use `definition.mappings`' document/table identities only. Candidate mappings from legacy import remain unconfirmed until the user explicitly confirms them. Invalid/missing/duplicate endpoints cannot be opened, even if names coincide. Multiple confirmed mappings remain separate explicit choices. Web-created definitions can add an exact ID pair through the same panel. Mapping changes are drafts until saved, and do not apply business data. A design-only document opens without DB application.
- Editor stays mounted across related-design/runtime navigation, preserving pending inspector/script input as well as canonical dirty draft/journal. A table selection invalidated by Modeler edits is repaired without resetting valid selections. Editor controls are inert during apply/route handoff; the runtime remains mounted but hidden when editing, retaining the invocation and unsent input values.
- Native top-layer dialogs need explicit suspension: `RuntimeNavigationContext` closes their modal presentation while hidden **or while identity confirmation is checking, unavailable or changed**, without unmounting inputs or replying/cancelling/committing. Shared modal ancestry restores parents before children, including React portals and simultaneous mounting, and retains each dialog's original opener across suspension. A hidden runtime's dirty-input click guard does not intercept Editor controls; same-project Modeler/Editor/Driver links retain the draft rather than falsely requesting its discard. The before-unload warning remains active. A closed suspended dialog is itself inert; its keyboard/native-cancel handlers also refuse actions. This is necessary because `showModal()` escapes ancestor inertness. The dialog offers `入力を保持して編集へ`. Explicit cancel still uses existing runtime transaction ownership; no new transaction engine is introduced.
- Returning to runtime rechecks applied identity via the read-only application-state endpoint. `有効版を再確認` retries metadata only after a failure, preserving the same invocation, unsent values and uncommitted transaction. Recovery controls are outside the suspended dialog and remain reachable. An actual changed identity instead offers explicit runtime reload. Server revision/transaction guards remain authoritative. Apply during input waiting is refused; the retained execution ID/commit count and pending input remain unchanged.

## Criteria checklist / reproducible tests

| Criterion | Implementation and evidence |
| --- | --- |
| 1. Settings inventory and persistence | Source table and mapping above; `apps/web/src/editor-preferences.ts`, `EditorLaunchTools.tsx`, `editor-launch.css`; preference unit tests cover unknown/path preservation, properties escapes/RGB, invalid CSS/size rejection; E2E new/native-import settings save/reload. |
| 2. Applied-only launch and exact version | `packages/model/src/editor-launch.ts`, `application.ts`, `packages/storage/src/application-store.ts`, `ApplicationRunner.tsx`; model/storage unit tests prove invalid targets rejected and active document/session untouched by saved drafts; E2E first/native/stale cases prove actual identity, function startup, no active, unapplied draft and failure-return paths. |
| 3. Stable related design | `relatedDesigns`, `RelatedDesignPanel`; model tests reject missing/ambiguous endpoints and avoid name fallback; E2E mapping case covers no-match, unconfirmed, missing, multiple, explicit choice and design-only open with `activeRevision=null`. |
| 4. State/transaction safety | `ApplicationStudio.tsx`, `RuntimeNavigationContext.ts`, `components.tsx`; modal unit test proves same input node/value and no cancellation on hide/restore. E2E preserves pending inspector input across related design and runtime; typed runtime input and uncommitted insert survive navigation, refused apply preserves execution ID/zero commits, explicit cancel branch rolls back insert; stale-active E2E requires explicit reload. |
| 5. Acceptance tests / record | `tests/e2e/editor-launch.spec.ts` retains all five original scenarios and adds specified-script/panel startup and delayed/failed modal-verification regressions. `packages/model/src/editor-launch.test.ts`, `packages/storage/src/editor-launch.test.ts`, `apps/web/src/editor-preferences.test.ts`, `apps/web/src/editor-launch.test.tsx`; existing application/import/focus/workspace/system-editor regressions retained. |

## Review-1 dispositions (implementation self-check)

The external review target was `479a8b37405b88f978cf815a8d05632c3942e666`; report: `../.orchestration/e22-1014b1-review1.md`. These fixes are not a claim of independent re-review.

| Finding | Reproduction against review target | Correction / regression evidence |
| --- | --- | --- |
| RV-E22-01 | Added UI tests failed: configured XF000 never produced its completion/DB effect; configured XF200 never sent `/start`. | Separate startup invocation identity from ordinary menu selection. Configured functions enter shared `ScriptLauncher` with empty parameters and auto-start, including XF000 and panel types; ordinary menu XF000 remains manual. E2E proves exactly one XF000 start, committed insert/session effect, no repeat on Editor roundtrip, and empty-argument XF200/XF300/XF310 dispatch. XF200/XF310 suspend for input. **Existing runtime difference remains explicit:** XF300 without header arguments currently returns its precise missing-key error instead of the native key-input dialog (`XF300.java` L1264–1316); E22 does not fabricate header keys or replace engine validation. Ordinary menu key-picking remains available. |
| RV-E22-02 | New properties unit counterexample returned default `14`, not configured `22`. | Skip standalone physical `#`/`!` comment lines before joining continuations; track continuation independently of prefix length so continued literal comment markers survive. Unit tests cover both comment markers, whitespace, CRLF/LF, known/unknown keys, continued literals and empty prefixes. Existing UI import/save/reload now includes both trailing-backslash comment forms before known/unknown settings. |
| RV-E22-03 | New real-browser test delayed the resume `/application` response; dialog `open` remained `true` instead of `false`. | Propagate identity-check suspension to all runtime modals, not just ancestor inertness. Browser test proves no exposed dialog or mutation during delayed/failed confirmation, reachable safe recheck, same execution ID / zero commits / retained typed input after successful recheck, and explicit cancellation rollback. Unit test also preserves the exact input node/value across version-check suspension and rejects synthetic cancel/Escape while suspended. |

The workspace CRUD regression now waits for the returned runtime identity and completed identity check before selecting a function; retained departing Editor nodes share function labels, so the prior immediate selector could latch onto a node becoming hidden. Its data/edit/reload assertions are unchanged.

## Review-2 disposition (implementation self-check)

The external re-review target was `f6e598f6788f3412423775469484aaa0ffc28c73`; report: `../.orchestration/e22-1014b1-review2.md`. RV-E22-01–03 remain resolved according to that report. This escalation did not delegate or claim independent re-review.

| Finding | Browser reproduction | Correction / regression evidence |
| --- | --- | --- |
| RV-E22-04 | Reproduced in Chromium on the review target: after opening the nested XF310 REMOVE_ROW confirmation, going to Editor and returning, hit-testing the confirmation's delete button instead reached the parent aggregate. The new regression failed before the fix. Ignored development artifacts are retained under `.scratch/rv04-reproduction/`. Adding unsent header input also exposed the retained aggregate's document-level dirty guard blocking return from Editor with a false discard prompt. | `components.tsx` opens the ancestor modal chain before each child, deferring children until initial ancestor refs attach, and preserves the original opener. `AggregateEditor.tsx` exempts retained studio navigation/hidden Editor interaction from its click guard without removing the unload warning. The existing nested REMOVE_ROW browser scenario now proves pointer-frontmost and keyboard-focus ownership after the roundtrip, inert background ADD/SAVE shortcuts, Escape cancelling only confirmation and restoring detail focus, retained unsent header input and both rows, the same waiting execution/step with zero commits, and unchanged physical rows/audit/versions. A parent write made before the child call stays uncommitted throughout and is committed only by the later explicit SAVE. Ordinary REMOVE_ROW, BD veto and DB-effect assertions remain. DOM-nested and portal unit regressions cover simultaneous mount, hide/restore and version-check suspension, same input nodes/values, child-only Escape and original-opener restoration. |

Final verification authority is the committed target's `npm run gate -- --spec tests/e2e/editor-launch.spec.ts --spec tests/e2e/keyboard-controls.spec.ts` verdict at **`.scratch/gate/<target-sha-first-12>.json`** (exact SHA/path returned in worker handoff). Any intermediate test output is development self-check, not independent review or distribution compatibility evidence. Required integration-tip full gate remains the coordinator's responsibility. No production deployment, 4317 access, remote push or ledger change was performed.
