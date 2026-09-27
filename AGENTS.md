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
- Commit in reviewable increments and proceed through authorized work without asking to continue after each commit. Report platform progress separately from sample compatibility.

These rules reflect the user's corrections on 2026-09-19. Detailed redesign: docs/adr/0003-platform-and-application-definitions.md.

## Review handoffs

- Use [docs/review/README.md](docs/review/README.md) and its request templates when handing work to a separate reviewer. The reusable reviewer role is defined in `.codex/agents/xtea_reviewer.toml` and `docs/review/reviewer.md`.
- Keep implementation self-checks and independent agent review distinct. Do not claim independent review without a separate reviewer's report for the target revision.
- Reviewers return evidence and findings without editing implementation or delegating recursively. The coordinating agent owns fixes, verification records, and final disposition.

## Current pi orchestration (2026-09-27)

- The user-facing interactive pi session is the coordinator. Load `.agents/skills/xtea-orchestrator/SKILL.md` (in pi: `/skill:xtea-orchestrator`); do not start a second coordinator through `node tools/xtea-agents.mjs coordinator`.
- Follow `docs/handoff/orchestration-20260927.md` for worktree and delegation history. A run plan marked `state: completed` is historical; a fresh explicit orchestrator skill invocation starts one new bounded batch from the capability ledger unless the user narrows or stops it.
- Coordinator: `openai-codex/gpt-6-sol` xhigh. At most two implementation workers: `zai/glm-5.3-flash` max (pi maps xhigh to max for this model). Independent reviewer: `openai-codex/gpt-6-astra` low. Exceptional implementation handoff only: `openai-codex/gpt-6-sol` high.
- Keep worktrees under `../../worktrees/xtea-web/`, never directly under `workspace/`. Preserve E09/M09 checkpoints; R17-keys remains parked on U17.
- Use `.agents/skills/delegate-pi/SKILL.md` for explicit persistent child sessions and compact results. `tools/xtea-agents.mjs` is a supporting launcher with limited E09/M09 routes; it is not the user-facing coordinator.
- Allocate fixed-port browser tests to one worker at a time. Keep raw logs and running state outside Git under the worktree root's `.orchestration/`. No deployment is authorized by a worker task.
- Default to a bounded batch. Read `.orchestration/run-plan.json` under the worktree root for an active scope and stopping condition. Continuous operation requires the user's explicit choice.
