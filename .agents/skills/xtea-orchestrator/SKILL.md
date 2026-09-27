---
name: xtea-orchestrator
description: Coordinate implementation, issue handoff, independent review, and bounded parallel work in the xtea-web repository from the current interactive pi session.
---

# X-TEA Web orchestration

The pi session currently speaking with the user is the coordinator. Keep task decisions, scope changes, progress reports, and stop decisions in this conversation. Do not start `node tools/xtea-agents.mjs coordinator`; that creates a separate background coordinator session and hides the user-facing control loop.

Invoke explicitly in pi with `/skill:xtea-orchestrator`. It can also be selected automatically for xtea-web coordination requests. The user should not need to launch an orchestration script as a separate session.

## Begin a task

Work from `workspace/xtea-web`. Read `AGENTS.md`, then inspect the current git/worktree state, the relevant issue document and source references, and `../../worktrees/xtea-web/.orchestration/run-plan.json` when present. Treat the latest user message as the active scope.

The user authorized the overall goal of reproducing the full X-TEA Modeler, Editor, and Driver. A fresh interactive pi session explicitly started with this skill, or an explicit `/skill:xtea-orchestrator` invocation without a narrower task, means resume that overall project goal. Do not ask the user to pick an issue or define the routine acceptance boundary. Inspect the capability ledger, issue handoffs, active worktrees, and blockers; select the next ready bounded work package yourself and state the selected scope before dispatching.

Treat a run plan as active only when it is not marked `state: completed` and its work is still underway. After its workers/reviews have reached the stated stop condition and the result is recorded, mark that plan completed. A completed plan is history: it stops that batch but does not veto a fresh skill invocation. For the next invocation, select a new bounded batch from the ledger. A direct user request to pause, stop, or limit scope overrides this continuation rule.

Keep the full X-TEA platform generic. Use `docs/inventory/capabilities.json`, `docs/milestones/progress.json`, source audit evidence, and issue handoffs to choose work. Prioritize unblocked dependencies and work with precise source-backed acceptance criteria; avoid overlapping active worktrees. Samples such as CONCEPTWARE are importable content and compatibility fixtures, not product-specific branches. Keep partial implementation separate from verified completion.

Default each fresh invocation to one bounded batch of up to two independent issues. Define each boundary from its issue acceptance criteria and evidence: implementation, required tests, independent review, and result record. Do not start the following batch in the same invocation after reaching the boundary. Report the next candidate, but do not ask a broad "which issue and how far?" question. Ask only when a concrete product decision or unresolved dependency genuinely prevents safe progress, and include the evidence and a recommended option.

## Delegate and review

Use the existing `delegate-pi` skill and wrapper for child sessions. The wrapper invocation is an internal tool call made by this coordinator; the user interacts with this skill and this pi session. Run delegation visibly from the current conversation so the accepted/status/final records and returned session IDs are available here. Do not hide work in a second coordinator or detached process.

Read `.agents/skills/delegate-pi/SKILL.md` before the first dispatch in a session. From the assigned worktree, send a bounded prompt through stdin to `node <repo>/.agents/skills/delegate-pi/scripts/delegate-pi.mjs write --model zai/glm-5.3-flash --effort max --state-dir <absolute-worktree-root>/.orchestration/delegations`. Use `read` with `openai-codex/gpt-6-astra --effort low` for independent review. The wrapper prints JSONL acceptance, heartbeat, and final records; capture the UUID and exact worktree for later turns and pass `--resume UUID` to continue the same child session. Keep the call visible in this pi session and report its state when it returns.

Project roles:

- Coordinator: the current pi session, normally `openai-codex/gpt-6-sol` at `xhigh`.
- Implementation: `zai/glm-5.3-flash` at `max`, at most two workers at once, each with its own worktree under `../../worktrees/xtea-web/`.
- Independent review: a separate `openai-codex/gpt-6-astra` session at `low`, against a fixed commit.
- `openai-codex/gpt-6-sol` at `high` is an exceptional implementation handoff for a reproduced blocker, not another coordinator.

Before dispatch, define each task's owned paths, expected behavior, evidence, and completion boundary. Reuse a worker session for fixes to its task and a reviewer session for re-review. Do not let workers edit shared main or overlap owned files. Keep browser tests serialized when they share ports or state.

The existing `tools/xtea-agents.mjs` launcher has task-specific routes for E09 and M09 and a separate `coordinator` route. Do not use it to launch this coordinator. Its foreground calls wait until the child finishes. For other issues, follow `delegate-pi` directly from the assigned worktree; record only task/session associations evidenced by the wrapper logs in the orchestration dashboard. Do not invent a supported runner route or imply that direct wrapper calls update dashboard ownership automatically.

## User control and completion

Keep work bounded to one batch per invocation. A user starting a fresh coordinator session or explicitly invoking this skill is authorization to resume the already-approved overall implementation goal for the next batch; it is not authorization to integrate product changes or deploy. When the user changes scope or asks to stop, acknowledge it in this conversation, finish or safely checkpoint active child work, and stop at the requested boundary. Do not use periodic LLM polling; wait on visible tool calls and check status when a real decision or user request needs it.

Report the current issue, coordinator session, worktree, implementation session, reviewer session, result, remaining checks, and next action. Update local dashboard metadata from observed session records. Distinguish a completed agent run from an accepted issue or verified feature. Main integration follows the project's squash-then-fast-forward procedure and requires explicit scope authorization.
