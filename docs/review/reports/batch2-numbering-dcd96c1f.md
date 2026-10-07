# Reproduced integration blocker: numbering journal initialization

- Escalation worker: `01a1163f-9548-7265-b9e3-ecba4de63e7d`, `openai-codex/gpt-6.1-sol:xhigh`.
- Independent reviewer: `01a11647-7a20-7178-b053-6f0a32b69df9`, `openai-codex/gpt-6-astra:low`.
- Fixed/reviewed: BASE `05df4b5f0409` → `dcd96c1f26dad28702b83392baa666610ae8784d`.

Repeated worker/full-gate failures exposed readers seeing an initializing journal without committed schema/identity. Deterministic tests reproduced four before-fix failures (`.scratch/numbering-race/red.log`). `numbering-journal.ts` now initializes and closes a private journal, atomically publishes by hard link, and validates the winner without overwriting an existing file. Corruption rejection and reservation transaction order remain intact. Tests cover publication collisions, corruption and failure cleanup.

Independent verdict: **no blocking findings** after inspecting code/source and submitted evidence; reviewer did not run tests. Coordinator confirmed final `.scratch/gate/dcd96c1f26da.json`: **full PASS**, unit 1003 passed/1 skipped, E2E 237 passed, clean tree. Earlier failed records are retained, not replaced with passing provenance.

Unverified: actual process kill during publication, Mac, OS/power-failure durability. Forced termination can leave private `.initializing-*` files, which are not read as published journals. No claim of new original compatibility verification.
