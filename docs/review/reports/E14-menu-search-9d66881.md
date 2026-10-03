# E14 — editable menu search

- Scope: read-only current-draft menu name/help URL search, stable menu-ID navigation, original Unicode selection spans and busy/stale guards. No URL execution or draft mutation.
- Reviewed SHA: `9d668811460cf479599eb608c0a1d51ecb7a1078`; base `26a95863f8060a5b27c110167fd883bffe6a3457`.
- Worktree: `../../worktrees/xtea-web/e14-menu-search` (removed after integration; branch retained).
- Worker: `01a0ff10-5c4b-7197-b29b-a9dc38ba4b01` (`openai-codex/gpt-6-sol:high`).
- Independent reviewer: `01a0ff18-ccf9-766e-b8f2-466cd0f0e39b` (`openai-codex/gpt-6-astra:low`), one round, no blocking findings or requested fixes. Read-only review covered source, navigation, safety and tests; gate evidence was submitted, not independently executed.
- Integration: `530d4889e50a`, squash followed by full gate and local main fast-forward.
- Gate evidence under `../../worktrees/xtea-web/.orchestration/batches/batch-5-menu-search/`: `9d668811460c.json` (quick pass, 365 unit / 14 browser); `530d4889e50a.json` (full pass, 419 unit / 97 browser). Raw independent report: `independent-review.json` in that directory.
- Source and bounded behavior: [task record](../../tasks/e14-menu-search.md). Integrated is not original-verified; E14 remains partial.
- Remaining: replacement, uneditable/unprojected attributes, native XML search comparison, distribution and Mac verification. Next candidates: source-backed previewed replacement or additional editable Modeler text search.
