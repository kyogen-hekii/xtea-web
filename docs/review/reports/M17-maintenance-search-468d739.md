# M17 maintenance-history search — integrated

- Scope: read-only search of editable maintenance headings, descriptions and sort keys; internal-identity navigation, UTF-16 selection and pending-save guard. See `docs/tasks/m17-maintenance-search.md`.
- Reviewed SHA: `468d739a3f8288581ba763e3e574580ec3b4ba67`; base `46e09a7c3aa87b495d1430040f5e49f78ddd784e`.
- Integration commit: `d43fad6ac70b` (squash, full gate, ff-only into local main).
- Worktree: `../../worktrees/xtea-web/m17-maintenance-search` (removed after integration; branch retained).
- Worker: `01a0ff24-76f5-7472-9618-f3d22d302ded`, `openai-codex/gpt-6-sol:high`.
- Independent reviewer: `01a0ff2f-b37e-758e-9618-d8630d517040`, `openai-codex/gpt-6-astra:low`; one round, no blocking findings or requested fixes. Reviewed source, code and submitted gate evidence; did not execute tests.
- Evidence under worktree root `.orchestration/batches/batch-6-maintenance-search/`: `review.jsonl`, `468d739a3f82.json` (quick PASS: 366 unit / 8 E2E), `d43fad6ac70b.json` (full PASS: 420 unit / 99 E2E). These JSON verdicts are the test evidence.
- Remaining: source-only/malformed/stale cases chiefly have unit evidence; original GUI/runtime and Mac comparison remain unverified. Replacement, automatic summaries and full-tree search/bookmarks remain open. M17 remains partial; no ledger status raised, sample compatibility or deployment claim.
