# S19 — workspace file API implementation

## Source contract and scope

Read-only source: sibling `.orchestration/sources/XeadDriver/src/xeadDriver/Session.java`.
Inventory cross-reference: `docs/inventory/details.json`, Session help rows 94–99 and public source signatures.

| Source | Meaning | Web contract |
|---|---|---|
| 1258–1265 | chooser overloads (1/2/3 strings) delegate to the three-argument call | Same shared retained-VM API for imported and authored definitions |
| 1268–1282, 449–473 | empty directory uses definition/current folder; `<CURRENT>` substitution; Mac default suffix | Definition folder is logical `xtea://project`; relative paths and both separators are accepted; default filename is shown in its starting folder |
| 1285–1346, 1349–1365 | chooser approval/cancel, extension checks, no-extension search, lowercase extracted suffix | Existing workspace selection, extension list/default filename, ordered suffix lookup; cancellation returns `''`, not invocation cancellation |
| 3686–3693 | exists and delete return booleans | Actual byte-store existence/deletion, missing file false |
| 3696–3739 | rename returns filesystem boolean; copy replaces destination using byte streams, substitutes CURRENT | Atomic byte-preserving copy/rename/delete with boolean failure; copy overwrites, rename uses portable no-clobber policy |
| 3668–3683 | `createTempFile(functionID, extension)` returns Java File; PDF/XLS/LOG prefixes; delete-on-exit only without output folder | Inventoried, not a fabricated Java File/string. Owned by S10/I09 output/text-file adapters, not required to select/copy/rename/delete existing workspace files |
| 3664–3666, 4257–4271 | image folder / definition filename / definition folder / output folder | `getFileFolder()` is the shared virtual root. Native image/output directory and application filename identity remain their content/output adapter contracts (I09/S10); no unrestricted directory permission is granted |

## Persistence and safety decisions

- Storage is a versioned `data.sqlite3.workspace` sidecar inside the owning project directory. Only trusted project/database metadata constructs that host filename; guest paths are keys in SQLite, never host paths. In-memory test DBs have connection-owned in-memory workspaces.
- Workspace files are separate from definition assets (images/fonts/attachments), reuse their safe logical path conventions, and have a project management upload/list/download/delete panel and API. Empty files are valid. Limits: 8MB/file, 32MB total, 1000 files. Assets are not silently copied or removed.
- `xtea://project/...` is a context-relative project URI, not an identifier that can select a different project. Other URI authorities/schemes, native absolute/UNC/drive paths, traversal, encoded separators, device names and case/normalization ambiguity fail closed. NFC names and case-collision rejection are portable Windows/Mac policies. Current folder is fixed to the definition root, as in the source; chooser navigation does not mutate it. Folders are logical path prefixes, not independently mutable directory objects.
- File effects commit independently and immediately, even inside a business savepoint, preview, failed invocation, rollback, cancellation or graceful shutdown. SQL commit does not create/promote files. Completed mutations survive restart; incomplete mutations roll back atomically. The full-project backup includes a validated SQLite snapshot of the sidecar and restores it into the new project namespace; old backups without a workspace remain valid. Definition/asset-only export is not a workspace export.
- Chooser requests retain an immutable offer (paths and byte hashes); replies validate ownership, step, payload, offered file, extension and current hash before consuming the step. Identical replies replay cached results without re-executing VM code; changed replays and stale/forged replies fail. Browser reload restores the same server-owned continuation. Server restart does **not** serialize VMs: pending execution is lost, uncommitted SQL recovers, committed workspace files remain; clients must start a new invocation, never replay a lost step.
- Cross-connection mutations are SQLite-serialized. Copy replacement is atomic, never partially truncated; quota, lock, missing-source and collision failures return false without destroying source/destination. Management writes/deletes additionally require an inventory revision. Chooser cancellation still works after an offered file is changed/deleted.

## Explicit native compatibility limits (not S23 permission claims)

Native Session accepts unrestricted filesystem paths; this item intentionally does not. Native relative `exists/delete/rename` use process working directory, whereas copy and chooser handle `<CURRENT>` explicitly. Web resolves all file APIs consistently inside the project root, including CURRENT, rather than probing the server process working directory. Only logical files are manipulated; native directory existence/delete/rename behavior is outside the file-only workspace model.

Native `File.renameTo` collision/cross-volume/case-only behavior depends on OS. Web rename is no-clobber on every OS; an existing same-file source is a successful non-destructive no-op. Native copy-to-self can truncate the file; Web deliberately returns true without truncation. Native copy can leave partial bytes on error; Web never does. These are explicit portable safety differences.

Mac single-extension native dialogs and Windows/multi-extension Swing dialogs differ in default suffix, accepted filtering and empty-extension behavior. The Web chooser uses one deterministic policy on both platforms: literal comma-separated extensions (no wildcard), lowercase extracted file suffix, ordered suffix lookup when absent, and empty extension meaning all files. It shows the literal default filename instead of manufacturing a Mac-specific filename. Selection is always an existing workspace file. File paths in replies are logical URIs, never browser upload filenames masquerading as native paths. InputDialog native file/directory chooser and host authorization remain S23, visibly unsupported by the existing adapter; S19 does not change that boundary. Native Java File identity, temp-file API and host permissions are not claimed implemented here. Actual Mac execution remains unverified.

## C1–C6 acceptance mapping

- **C1:** `application-session.ts`, `application-script-dialogs.ts`, `application-execution.ts` share file operations/chooser dispatch. Storage tests execute authored + native-XML-round-tripped, renamed definitions and an asynchronous XF100 rule owner.
- **C2:** `workspace-files.ts` namespace validation, root/folder/default logic; storage/API negative tests cover native, foreign, traversal and ambiguous paths and Windows separators.
- **C3:** `ExecutionWorkspaceFile.tsx` and shared retained execution replies. Browser tests cover all overloads, real selection, nested calls, empty-string cancel, reload, ownership, changed files, malformed/stale steps and replay.
- **C4:** storage tests cover arbitrary binary/empty bytes, overwrite, missing source, same-file, no-clobber collision, quota/lock failure, atomicity and cross-connection contention. API tests submit competing revisioned writes.
- **C5:** independent sidecar transactions, rollback/cancel/failure/shutdown/restart coverage and whole-project recovery tests. Temp/folder helper inventory and native limitations are explicit above.
- **C6:** `tests/e2e/workspace-files.spec.ts`, storage and server `workspace-files.test.ts`; browser upload/download and project isolation, authored/imported/renamed flow, caller field identity and replay/recovery checks. No application-specific production dispatch.

## Round 1 corrections

Reviewer session `01a16683-37c4-7343-82c1-8b5a63071723`:

- **RV-01:** chooser listing and server validation now share the basename-extension classifier. Browser regression excludes `bin` and `.bin` from the `bin` listing, selects the exact valid `bin.bin`, and preserves typed suffix lookup for `bin` and `.bin` across reload. Unit cases also cover dotted directories and uppercase extensions.
- **RV-02:** absolute native roots are rejected before directory trailing-separator trimming. Directory and chooser negatives cover `/` and `\\`, with drive/UNC negatives and positive logical-root/default-directory cases retained.
- **RV-03 integration follow-up:** shared test-session ownership now includes rejected starts and dispatched browser requests with lost replies; retained cancellation precedes Session End and rolls back pending SQL. Teardown failure paths remain failures rather than ignoring 409. Reproduction, exact-owner boundaries and regressions: [session lifecycle evidence](S19-session-lifecycle.md). No production limit/runtime changes; accepted C1–C6 behavior is unchanged.

## Verification

The worker's focused gate JSON is `.scratch/gate/<committed-sha>.focused.json` (returned in the handoff). Selected browser scopes: `tests/e2e/workspace-files.spec.ts` and existing caller compatibility `tests/e2e/execution.spec.ts`; backup browser compatibility is also selected because sidecar inclusion changes full-project recovery. This is implementation self-check evidence, not independent review or integration authorization. Broad/full regression and Mac evidence remain coordinator obligations.
