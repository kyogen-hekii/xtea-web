---
name: delegate-pi
description: Delegate a bounded coding implementation, investigation, or independent review to pi CLI, with explicit model selection, persistent sessions, compact completion output, and local execution logs.
---

# Delegate to pi

Use the wrapper for a self-contained worker task. Provide objective, owned paths, constraints, acceptance criteria, and needed context through stdin. Run from the worker's assigned worktree. Normal workers must not delegate recursively. A task expressly assigning coordination may authorize specific child workers. Use at most the coordinator's `workers` setting (default four, never more than four) of parallel workers in distinct worktrees for this project; the coordinator integrates their changes.

Choose `read` for review/investigation or `write` for implementation. Read mode allows only `read,grep,find,ls`; it cannot run tests or shell commands. This is a tool restriction, **not an OS filesystem sandbox**. Write mode additionally allows `powershell` on Windows (`bash` elsewhere), `edit`, and `write`. The wrapper disables extension, skill, template, and theme discovery in both modes; repository context files remain enabled. Ask the coordinator to run checks unavailable to a read reviewer.

New sessions require exact `--model provider/model` (or exact model ID) and `--effort off|minimal|low|medium|high|xhigh|max`. Follow project role assignments. For xtea-web, use the `worker`, `reviewer`, and `escalation` run settings of the xtea-orchestrator skill (defaults GPT-6.1-sol `high` workers, GPT-6.1-sol `x-high` review, GPT-6.1-sol `x-high` escalation). Do not invent provider prefixes or silently substitute models. These roles do not authorize additional workers or recursive delegation.

The user-requested xtea-web trial from 2026-10-27 overrides those normal defaults: worker/escalation use `openai-codex/gpt-6.1-terra` with `--effort max`, while independent review stays Sol xhigh. The active xtea-orchestrator table wins; see `docs/orchestration/terra-max-trial.md` for the local model definition, verification and rollback. Preserve the existing mismatch/clamp checks.

PowerShell example, from the assigned worktree (replace the model ID with its configured exact ID):

```powershell
@'
Implement the assigned task. Own only the specified paths.
Return changes, verification, and remaining blockers.
'@ | node /path/to/delegate-pi/scripts/delegate-pi.mjs write --model provider/model --effort xhigh
```

Resume the returned UUID from the **same canonical working directory** and same state directory. Each invocation starts a fresh pi process with the same persisted conversation; no daemon is required. Omitted model/effort inherit the wrapper's session metadata. Explicit overrides enable a model handoff.

```powershell
'Review the new evidence and continue.' | node /path/to/delegate-pi/scripts/delegate-pi.mjs read --resume SESSION_UUID --state-dir C:/absolute/stable/delegations
```

`--state-dir ABS` defaults to `~/.pi/delegate-pi`, outside worktrees. Keep project state outside disposable worktrees. Never use pi's recent-session selection for delegation. Missing metadata/files, mismatched IDs or cwd, and concurrent access fail closed. The wrapper locks the canonical cwd and resumed UUID globally under `~/.pi/delegate-pi/locks`, even across state directories. A killed wrapper may leave a lock: inspect the recorded PID and log path, confirm both wrapper and child have stopped, then remove only that stale lock. Do not move a worktree while its session is active; existing sessions cannot resume after a cwd move.

Stdout contains JSONL lifecycle records only:

- `accepted`: emitted after pi confirms its session header; contains `session_id`, `session_path`, `log_dir`, `requested`, and `effective` (unknown values are `null` until observable).
- `status`: every 300 seconds by default, with lifecycle state and elapsed/idle seconds. `--heartbeat-seconds 0` disables heartbeats; neither heartbeat nor silence proves completion.
- Exactly one final `result` or `error`: includes session/log paths, actual child `exit_code`/`signal`, requested/effective settings, and invocation usage. `result` contains only the terminal assistant answer. `error` is concise; consult logs for details. A zero process exit without a confirmed terminal answer is failure.

Wait for the final record and wrapper exit. If the caller returns a background session ID, continue polling it; do not mistake acceptance for completion or resume an active worker. The wrapper has no timeout and does not restart a quiet worker. Model identity and observable thinking-level clamps are checked; pi/provider metadata may not expose every internal reasoning mapping.

Each unique `log_dir` retains `request.json`, `prompt.txt`, `invocation.json`, raw `stdout.jsonl`, `stderr.log`, and `result.json`. New sessions also place their persistent session file there. Metadata maps confirmed UUIDs to exact session files. Usage comes from newly appended session entries only, separates assistant/compaction/other totals, and includes cost when pi reports it. On persistence failure, available stream usage is marked `source: stream`; it may omit compaction. Raw logs contain task and model/tool content: keep them local and return only needed evidence to the coordinator.

Treat worker output as evidence, inspect owned diffs, and verify consequential claims. Read reviewers report findings without editing. Offline wrapper checks (no live model calls):

```powershell
node --test .agents/skills/delegate-pi/scripts/*.test.mjs
```
