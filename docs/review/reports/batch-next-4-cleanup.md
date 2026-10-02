# batch-next-4 — cleanup incident and recovery

- Product slices integrated at `ba8de3b`; full gate at `c178c13` passed check/build, 398 unit and 69 E2E cases. Cleanup happened afterwards; product code and package lock did not change.
- `git worktree remove --force` on Windows followed shared junction contents before reporting `Directory not empty`. This removed the shared `.scratch/inventory-sources` cache and parts of main `node_modules` (including command shims). The coordinator created the inventory junctions; they were not safe for this cleanup path.
- Recovered the three public source archives from their exact pinned commits in `docs/inventory/sources.json`. All 82 manifest-listed source file SHA-256 values matched. The installed distribution under `%LOCALAPPDATA%/XTeaLab` was not the deleted cache and was not modified.
- Restored main dependencies with `npm ci --no-audit --no-fund`; lockfile and tracked source remained unchanged. `npm run check` passed afterwards (three pre-existing lint warnings). This recovery check is not a new full runtime gate.
- Removed leftover directories with `cmd /d /c rd /s /q "\\?\<absolute-path>"`; when invoking via Node, use `windowsVerbatimArguments: true` to preserve command quoting. Task branches and persistent delegation/gate evidence are retained; only main and parked R17 remain registered.
- Follow-up: before future Git worktree removal, unlink **all** shared junctions in that worktree without traversing their targets. Do not create a shared inventory-sources junction; copy needed read-only sources instead. The same precaution applies to per-package dependency junctions created by `tools/worktree-deps.mjs`.
- No deployment, 4317 restart, remote push or production-data operation was performed.
