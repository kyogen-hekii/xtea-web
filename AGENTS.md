# X-TEA Web: project requirements

## Product scope

- Reproduce the full functionality of X-TEA Modeler, Editor and Driver in a modern Web application. The user explicitly requires full functionality, not a small subset of CRUD screens.
- CONCEPTWARE and user-created projects are content loaded into the platform: design models, application definitions, rules, business data and attachments. They are also compatibility test inputs.
- Keep the approved React / TypeScript / Vite+ / Hono / SQLite stack and Windows/Mac, Java-free daily-use target.

## Architecture constraints

- Production code must not select behavior by a sample's name, table/field/function ID, script fingerprint, or known record values. Names like AT010, AF010 and department-specific SQL belong in imported content or test fixtures, not generic platform behavior.
- Dispatch by documented function types and interpret validated definitions. Supporting a new application within implemented capabilities must not require application-specific server/UI code or rebuilding the platform.
- Web-created definitions and imported definitions use the same editing, validation, persistence and runtime model. Design-only models remain usable without business data or executable definitions.
- Implement script/API, SQL and file-format compatibility through shared adapters and general transformations. Rewriting each sample's rules by hand is not an acceptable replacement for platform compatibility.
- The existing department prototype is technical debt, not an approved pattern. Stop extending its special cases, preserve user data, and replace it through versioned migration and regression checks.

## Completion and evidence

- Follow docs/full-feature-contract.md and the source audit it references. Inventory menus, definition attributes, function types, events, public scripting APIs, I/O, and bundled supporting features from original documentation, source and behavior.
- Keep unknown, unsupported and unverified features visible. Do not silently remove a feature because it is difficult, absent from the chosen sample, or incompatible with the current implementation.
- Two different applications working in the same binary is an early genericity check, not full completion. Final completion requires feature-level evidence and compatibility checks, including Windows/Mac operation and recovery.
- Preserve modern UI/UX; match functional meaning, outputs, constraints and data effects. Do not recreate the old appearance unnecessarily.
- User decision D16(a) (2026-11-11, docs/adr/0008-engine-internals-and-rare-features.md): Derby/Nashorn engine-internal behavior, error-detail text and rarely used features are specification differences. Refuse such forms visibly and atomically, keep refused definitions editable, list them in the task record, and never return a silently different result.
- Commit in reviewable increments and proceed through authorized work without asking to continue after each commit. Report platform progress separately from sample compatibility.

These rules reflect the user's corrections on 2026-09-19. Detailed redesign: docs/adr/0003-platform-and-application-definitions.md.

## Review handoffs

- Use [docs/review/README.md](docs/review/README.md) and its request templates when handing work to a separate reviewer. The reusable reviewer role is defined in `.codex/agents/xtea_reviewer.toml` and `docs/review/reviewer.md`.
- Keep implementation self-checks and independent agent review distinct. Do not claim independent review without a separate reviewer's report for the target revision.
- Reviewers return evidence and findings without editing implementation or delegating recursively. The coordinating agent owns fixes, verification records, and final disposition.

## Current pi orchestration (2026-10-01)

- The user-facing interactive pi session is the coordinator. Load `.agents/skills/xtea-orchestrator/SKILL.md` (in pi: `/skill:xtea-orchestrator`); do not start a second coordinator through `node tools/xtea-agents.mjs coordinator`.
- Coordinator judgment (2026-10-29): where the skill's procedure does not settle a situation, the coordinator follows [docs/orchestration/coordinator-judgment.md](docs/orchestration/coordinator-judgment.md). It covers the decision loop on every notification, keeping work parallel, failure triage before any rerun, fixing the pattern rather than the instance, what to decide versus ask, and worked examples.
- `npm run gate` is the test evidence, with the verdict in `.scratch/gate/<sha>.json`. Its tier follows the diff: `docs` (check, plus unit tests that read a changed document), `quick` (affected unit tests, including tests that read changed files by path, and related E2E specs; an LLM selector, `openai-codex/gpt-6-luna` then `openrouter/typesafe/jev-router`, may only add specs), or `full` (`--full`, required on the integration tip). Non-document gates fail fast through runtime/tooling/check, fresh build and the two-scenario browser preflight before units/remaining E2E. Quick units alone may reuse immutable passing evidence when all effective inputs/coverage match; full units and full E2E always run freshly. See `docs/gate.md` for the conservative input/environment contract and durable provenance. Records cite the JSON instead of restating test runs in prose.
- Before independent review, workers use npm run gate -- --focused --spec <exact spec> --reason <criteria and risks> (optional --grep). This runs fresh build/preflight and explicit browser cases before units; its limited verdict is .scratch/gate/<sha>.focused.json with scope.integrationEligible=false. Every new/changed acceptance behavior needs a selected case or unit evidence; omitted broad regressions remain pending. Existing quick selection stays conservative. Only a clean passing --full verdict with fresh units/all E2E authorizes integration; focused success never does.
- Before selecting focused cases, record a change-to-consumer-to-test impact table in the task document. Search existing tests and direct callers for changed panels, labels/roles, shared controls, lifecycle and helpers; cover affected existing operations alongside the new behavior. An arbitrary existing caller does not satisfy this requirement. Reviewers check the table against the diff and gate evidence; missing coverage of an identified direct risk blocks review. See docs/gate.md, "Focused scope and existing consumers".
- Browser-only helper code belongs under tests/e2e/support; shared tests/fixtures remains unit input. Follow the boundary and fail-closed rules in docs/gate.md.
- A batch ends when its issues are integrated into local main (squash, gate on the integration tip, ff-only) or parked with a reason. The coordinator integrates reviewed, gate-passing work without separate approval; deployment, the 4317 instance, remote pushes and history rewrites still need the user.
- Review findings about record or comment wording are non-blocking follow-ups, not reasons for another review round.
- The unit of work is one whole `capabilities.json` item taken to `implemented` against a source-backed criteria checklist; split only around blocked criteria. The coordinator promotes integrated items to `implemented` (never `verified`) and reports ledger totals after each batch.
- Models and parallelism are the skill's run settings: defaults are four `openai-codex/gpt-6.2-sol` high workers, `openai-codex/gpt-6.2-sol` x-high review and `openai-codex/gpt-6.2-sol` x-high escalation (GPT-6.2-sol since 2026-11-18, at the user's request) (only the openai-codex provider is needed); arguments to `/skill:xtea-orchestrator` override them per invocation (at most four workers). The coordinator is whatever model the pi session was started with; the repeated-batch launcher and recommended new interactive session default to `openai-codex/gpt-6-astra:low`.
- Terra max trial (2026-10-27 to 2026-10-30): ended at the user's request; workers and escalation are back on the defaults above. History: `docs/orchestration/terra-max-trial.md`.
- User priority override (2026-10-19): finish XF390 R23/R24 before ordinary M1 selection, even though they are outside M1. Satisfied: both are implemented on local main, and M1 order applies (see the skill's "Priority: M1 first").
- M1 decisions (2026-10-27): product decisions, external materials and human-run environments that M1 criteria wait on are listed in `docs/milestones/m1-decisions.md`. Only the criteria named under an undecided entry are parked; engineering work around a decision stays selectable. When no M1 work can be finished in a batch, report those entries and stop instead of starting the batch.
- Repeated batches: `node tools/orchestrate-batches.mjs --batches N [-- <skill args>]` runs one fresh unattended pi session per batch; create `.orchestration/STOP` under the worktree root to stop after the current batch.
- Keep worktrees under `../../worktrees/xtea-web/`, never directly under `workspace/`. R17-keys is no longer parked: D12(c) (2026-11-04) made Integer/Double provenance a specification difference; implement it by ADR 0007.
- Use `.agents/skills/delegate-pi/SKILL.md` for explicit persistent child sessions. Keep raw logs and running state outside Git under the worktree root's `.orchestration/`. History: `docs/handoff/orchestration-20260927.md`.
