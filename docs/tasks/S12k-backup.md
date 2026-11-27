# S12k — Isolate project-backup publication assertions

Base `f0115b90`, branch `task/s12k-backup`; archived two-worker run at `18c28e1a`.

| Original case | Archived response evidence | Finding |
| --- | --- | --- |
| Authored restore, `project-backup.spec.ts:54` | The exact project-list delta at the failure (`:104`) was **1160 → 1161**, adding only `Invoices` (`dece9154-08c3-4653-ac8b-415ed645a08d`). Restore preview and cancel returned 200; no confirm was sent. | Shared-catalog interference. No restored copy of `Whole UI source` appeared. |
| Imported restore, `project-backup.spec.ts:206` | The delta at `:227` was **1168 → 1169**, adding only `Calendar` (`deb375b9-3e3c-44bf-a331-718b23588aed`). The corrupt archive's preview returned 422; no confirm was sent. | Same interference. No restored copy of `部門データ検証` appeared. |

The deltas are from the archived Playwright network response bodies, not a serial rerun. `4a644ee0` fixed the numbered backup case but left these two global counts. `ProjectRestores.preview()` in `packages/storage/src/project-backup.ts` rewrites only the ID in the original `project.json`; `confirm()` publishes the staged project under that fresh ID. Therefore use a unique source name and compare exact published IDs for that name. Require only the source before/after cancellation and after each corrupt archive, then exactly source plus the confirmed destination. Create a real unrelated project within each affected test's observation window, so the single-worker tests exercise the interference deterministically. Backup contents, rejection messages, UI and PDF assertions are unchanged. No production behavior changed.

| Change | Direct consumer | Verification |
| --- | --- | --- |
| Compare the archived project's exact published IDs rather than the shared catalog length | Authored preview/cancel and imported corrupt-preview loops | Both original browser cases with real unrelated project creation |
| Extract the same published-ID helper from the numbered backup case | Numbered backup/staging, plus neighboring imported and design-only restore flows | Entire `project-backup.spec.ts` |
| Validate the source-backed preview/cancel/confirm contract | Backup HTTP routes, staging, migration, archive validation and filesystem paths | `apps/server/src/project-backup.test.ts` and three `packages/storage/src/project-backup*.test.ts` files |

Build passed. With port 4441 and one worker, the focused cases passed **2/2**, then the full backup spec passed **5/5**. Four direct unit files passed **92/92** (`--maxWorkers=2`). No owner-close guard events. `npm run check` and `git diff --check` passed. No full suite or gate run.
