# M17-name-replace — bounded Modeler name replacement

- Scope: preview/cancel/atomic confirmation for projected table and field display names; draft only, separate save, no DB apply. Imported and new documents share the helper. M17 remains partial and original compatibility unverified.
- Base: `54ef9a146ff13dd93551bc7ee1faf866af5f7636`; reviewed SHA: `8dba7e597184e75512a50174c22a00608455bf23`; integration: `1ddc73842b78`.
- Worktree: `../../worktrees/xtea-web/m17-name-replace` (removed after integration; task branch retained).
- Worker: `01a0ff5b-5e7b-74dc-887b-41f699b6a6df` (`openai-codex/gpt-6-sol:high`). Independent reviewer: `01a0ff78-196b-702d-afbb-9953e3bf77d9` (`openai-codex/gpt-6-astra:low`), two rounds; final verdict: no findings in scope. Reviewer read code and submitted gate evidence, did not execute tests.
- RV-01 (blocking verification gap): added same-content re-import and delayed same-ID/content project-switch UI regressions rejecting old previews and preserving both definitions; reviewer closed it at the reviewed SHA. Nonblocking source-hash wording was corrected and original source access clarified.
- Worker quick gate: `.scratch/gate/8dba7e597184.json`, pass, 375 unit / 33 E2E. Integration full gate: `.scratch/gate/1ddc73842b78.json`, pass, 429 unit / 105 E2E. Both include check/build. Durable JSON/log copies and independent review reports: `../../worktrees/xtea-web/.orchestration/batches/batch-8-modeler-replace/`.
- Coordinator self-check was separate: inspected helper/UI, clean fixed revision and gate evidence; squash introduced no implementation changes.
- Remaining: broader editable text replacement/search coverage, original distribution behavior comparison and Mac verification. No sample-specific compatibility claim, deployment or remote push.
