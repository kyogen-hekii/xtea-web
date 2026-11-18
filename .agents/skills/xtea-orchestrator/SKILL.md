---
name: xtea-orchestrator
description: Coordinate implementation, issue handoff, independent review, and parallel work in the xtea-web repository from the current interactive pi session.
---

# X-TEA Web orchestration

The pi session currently speaking with the user is the coordinator. Keep task decisions, scope changes, progress reports, and stop decisions in this conversation. Use `node tools/xtea-agents.mjs` only for its E09/M09 worker routes, never its `coordinator` route.

Invoke explicitly in pi with `/skill:xtea-orchestrator`. It can also be selected automatically for xtea-web coordination requests.

## Run settings

Defaults below. Arguments after the command override them for this invocation only (pi appends them as `User: <args>`), for example `/skill:xtea-orchestrator workers=2 reviewer=openai-codex/gpt-6.2-sol:high`.

| key          | default                          | meaning                                                           |
| ------------ | -------------------------------- | ----------------------------------------------------------------- |
| `worker`     | `openai-codex/gpt-6.2-sol:high`  | implementation model:effort                                       |
| `workers`    | `4`                              | parallel implementation workers, and ledger items per batch (1–4) |
| `reviewer`   | `openai-codex/gpt-6.2-sol:xhigh` | independent review model:effort                                   |
| `escalation` | `openai-codex/gpt-6.2-sol:xhigh` | handoff for a reproduced blocker                                  |

Since 2026-11-18 the user's chosen default is GPT-6.2-sol (previously GPT-6.1-sol). Sessions started on GPT-6.1-sol are resumed with an explicit `--model`/`--effort` from this table. The Terra max trial (2026-10-27 to 2026-10-30) ended at the user's request. Start new worker and escalation sessions on it. When a session from the trial holds context you need, resume it with explicit `--model`/`--effort` from this table instead of its stored Terra setting. History: `docs/orchestration/terra-max-trial.md`.

`tools/orchestrate-batches.mjs` repeats batches by starting a fresh pi session per batch with `unattended=true batch=<n>/<total>`. When unattended, nobody reads questions or queued messages: never ask the user; when a product decision or dependency blocks an issue, park it with the evidence and a recommended option and continue with the rest; run exactly one batch; always leave `run-plan.json` `completed` (also when every issue was parked) and end with the short report. Do not re-select an issue parked in an earlier batch for an external dependency or product decision unless that blocker is resolved; resume items parked for fixable findings (step 3).

Split each `model:effort` at the last colon into the wrapper's `--model` and `--effort`. The coordinator is this pi session's own model, chosen when pi starts (recommended default `pi --model openai-codex/gpt-6-astra:low`, also the repeated-batch launcher's default); the skill cannot change an already-running session. State the effective settings when you announce the batch. `workers` is capped at 4 because every gate runs a build, Vitest forks, and a browser; heavy gate steps also queue for machine-wide slots. The defaults need only the openai-codex provider.

## Begin a batch

Work from `workspace/xtea-web` (main). Read `AGENTS.md`, inspect git/worktree state, the relevant issue documents and source references, and `../../worktrees/xtea-web/.orchestration/run-plan.json` when present. Treat the latest user message as the active scope.

Gates require the Node range in `package.json` `engines` (24.19.x). On this machine the shell default is Node 26, pinned by the user's untracked main `mise.toml`, and the gate rejects it at the runtime step. Prepend the supported Node directory (`mise where node@24.19.0`) to `PATH` before running `npm run gate` or dispatching workers. Never edit, commit or delete that `mise.toml`.

The user authorized the overall goal of reproducing the full X-TEA Modeler, Editor, and Driver. A fresh invocation without a narrower task means: select the next batch yourself from `docs/inventory/capabilities.json`, `docs/milestones/progress.json`, source audit evidence, and issue handoffs, state the selected scope, and dispatch. Select in the order given in "Priority: M1 first"; see "Unit of work". Samples such as CONCEPTWARE are importable content and compatibility fixtures, not product-specific branches. Ask the user only when a concrete product decision or unresolved dependency prevents safe progress, with evidence and a recommended option.

A run plan is active only while not `state: completed`. Mark it completed when its batch reaches the boundary below; a completed plan is history and does not veto the next invocation. A direct user request to pause, stop, or limit scope overrides continuation.

## Priority: M1 first

**User priority override (2026-10-19): finish XF390 first.** R23 and R24 were shared dependencies of unfinished M1 items, so they were selected before any ordinary M1 item although both are outside M1. Both are now `implemented` on local main; the override is satisfied. Its lesson is now part of M1 itself: what M1 items wait for belongs to M1.

Milestone M1 (`docs/milestones/progress.json`) is the current goal. Its groups list the M1 capability items: the 69 of the 2026-09-19 plan plus, since 2026-10-23, the ledger items their blocked criteria depend on (78 in all). Until every M1 item is `implemented` or parked, select only M1 items.

A criterion is parked when it is named under an entry of `docs/milestones/m1-decisions.md` (its "止まる条件" or the materials table) that is undecided, decided as after M1, or still missing. Parked criteria are not selectable. Record them in the item's `remaining` with the entry ID (for example "M1後（D2）"). Only the named criteria are parked: investigating or implementing the engineering route around a decision, and criteria that do not depend on it, stay selectable. Never add an entry for work that code or sources can settle.

Select only work this batch can finish, in this order:

1. **Items that can close.** An item whose remaining criteria can all be finished in this batch, so it reaches `implemented`.
2. **Criteria other M1 items wait for.** An item that another M1 item's `remaining` names as the reason a criterion is blocked, when this batch can finish the criteria they wait for. Name those criteria in the task as its done state. Rank them first by how many M1 items they leave with no blocker, then by how many they unblock at all. After such an item is integrated, the next batch resumes the items it unblocked.
3. **Other items with available criteria.** Finish what is available and record the blocked criteria (see "Unit of work"); the item stays `partial`. An item whose remaining criteria are all blocked or parked is not selectable.

An investigation of an open question in `docs/inventory/open-questions.md` takes at most one worker per batch, and only when its task states the question and the result that ends it. When an investigation ends in a choice that code or sources cannot settle, add it to `docs/milestones/m1-decisions.md` with the options, a recommendation and the items it would unblock, and do not dispatch it again until the user decides.

If nothing qualifies, do not start a batch. Report the open entries of `docs/milestones/m1-decisions.md` with the items each would unblock, and stop.

Within each rule, work through the groups in order: G01 DB API, numbering and rules → G02 calls, input, list and form → G03 batch list and header/detail updates → G04 Editor editing and diagnostics → G05 ER and model editing → G06 form PDF, Excel and assets → G07 backup and restore. G00 (original comparison definitions) and G08 (integrated acceptance) come last, because they verify the others. Fill a batch from the earliest rule and group first.

Keep the M1 set current when recording an item (step 5). If a blocked criterion names a ledger item outside M1, add that item to the earliest group (in the order above) among the M1 items it blocks, in the same record commit, and say so in the batch report. When an item becomes `implemented`, update the `remaining` of every M1 item that named it, so those become selectable again.

Reconcile the dependency registry and dashboard as well as the ledger: resolve a dependency through its current owner, scope and row requirement, never just a historical key prefix. Separate unfinished owning-adapter implementation from external inputs/product decisions. Do not reselect a completed prerequisite for work outside its accepted contract, or promote its dependents automatically. S19 workspace completion versus native field objects and host grants is mapped in `docs/tasks/S19-dependency-reconciliation.md`.

Do not choose an item outside M1 unless the user asks for it. Report M1 progress in every batch report: implemented, parked (with entry IDs) and open, of all M1 items and per group.

The other items outside M1 wait until M1 is done; the user will decide later which of them to keep.

## Unit of work: one whole ledger item

Each worker owns one item of `docs/inventory/capabilities.json` and takes it to `implemented`: every acceptance criterion, not a thin slice. Sub-features of one item (for example search, replace and bookmarks) belong in the same task, not in separate batches.

- Before dispatch, turn the item's `acceptance` and `remaining` into a numbered criteria checklist backed by the original help and source, and write it into `docs/tasks/<ID>.md`. The worker implements and tests every criterion.
- Write each criterion as a finite list of behaviors or cases that tests can check. Each criterion is done, blocked (with the reason or `m1-decisions.md` entry) or open; "substantially covered" is not a state.
- Each worker turn has a 60-minute budget. Put the deadline in local time in the dispatch prompt. After the deadline, at the first point where no gate or test is running, the worker commits a checkpoint and returns the criterion states and what is left. The budget is not a hard wall-clock limit: a running gate finishes first. Review the checkpoint or resume the worker; one long turn must not hold the other workers' reviews for hours.
- Keep one review round to about 1,500 changed lines, not counting generated fixtures. A larger item is reviewed and integrated in checkpoints.
- A checkpoint is not a split and defers nothing: its open criteria stay in the same task. Review it against the criteria it reports done; criteria it reports open are not findings. Integrate it like any accepted revision, never promote the item at a checkpoint, and record it as described in step 5. The next batch resumes the same item before new items of the same priority rule, until its criteria are done or parked.
- Split an item only when a criterion is blocked by a concrete dependency or product decision. Record that criterion as blocked with the reason and finish the rest. Do not defer criteria merely to keep a task small.
- Do not start a sub-feature of an item that is already partly done in a way that leaves it partial again; finish the item's remaining criteria instead.
- Dispatch prompts name the item and its checklist. Avoid "bounded slice" framing and long defer lists; list only the blocked criteria as out of scope.

## Batch boundary

Default batch: `workers` different ledger items. Choose fewer when fewer items are eligible and unblocked under the active priority; items may touch the same shared files, because integration is sequential. Avoid only two items that change the same behavior. The boundary is **every issue in the batch integrated into local main, or parked with a stated reason**. A reviewed candidate left in a worktree is not a finished batch. Stop after the boundary and report the next candidates; start another batch in the same invocation only if the user asked for continuous work.

## The loop for each issue

1. **Dispatch.** Create `../../worktrees/xtea-web/<id>-<slug>` on `task/<id>-<slug>` from current main, then run `node <main>/tools/worktree-deps.mjs` from inside it. Never junction the whole `node_modules` to main: `@xtea/*` would resolve to main's packages, and typecheck, build and E2E would test main instead of the worktree. Define owned paths, expected behavior, source evidence, and acceptance. Send it through `delegate-pi` (below).
2. **Implement and gate for review.** The worker commits and runs npm run gate -- --focused --spec tests/e2e/<its spec>.spec.ts --reason "<criteria and affected risks>" after each round of changes. Name additional specs and, when appropriate, one --grep expression for representative shared-path cases. Cover every new/changed acceptance behavior through selected browser cases or affected unit evidence; include an existing caller/compatibility case when changing shared runtime or test setup. When the impact table needs more than about 10 specs, the round is too large for one review: commit a checkpoint and review that (see "Unit of work"). Browser-only helpers belong under tests/e2e/support; shared fixtures stay under tests/fixtures. Browser tests synchronize on the app, never on elapsed time or cached UI: reload with `reloadSettled(page)`, choose files with `chooseFiles(locator, files)`, send keys with `pressKey`/`typeKeys`/`focusOn`/`pressFocused`, and `await settled(page)` instead of a fixed wait and before non-retrying checks that follow an asynchronous action (docs/gate.md, "Browser synchronization"). A test that holds the recovery request itself uses `reloadHeld(page)`; any other raw reload, `setInputFiles`, key input or `waitForTimeout` (e.g. a key pressed while the test holds a reply) carries a `raw-reload:`, `raw-files:`, `raw-keys:` or `raw-sleep: <reason>` comment, and `npm run check` rejects unmarked ones.
   The focused tier runs runtime/tooling/check, fresh build and fixed preflight, then the explicit browser cases before affected units (or eligible immutable reuse). No LLM selector or infrastructure rule expands this explicit review scope. Each named spec must actually execute passing cases without skips/retries. It writes .scratch/gate/<sha>.focused.json with scope.integrationEligible=false; omitted broad regressions are pending. Return a clean passing focused verdict for review, never a claim of full regression acceptance. Defaults retain docs/quick selection and conservative broad checks. See docs/gate.md; JSON is the evidence.
   Before focused selection, the coordinator and worker maintain a change-to-consumer-to-test impact table in the task document (docs/gate.md, "Focused scope and existing consumers"). Search edited panels/labels/roles, direct callers, shared controls, recovery and teardown; include affected existing operations on the same screen, not merely any existing caller. Record exact specs/cases or units and evidence-based exclusions. Update the table after integration exposes a missed consumer and audit analogous paths before rerunning tests.
3. **Review.** A separate reviewer session reads the diff at that fixed SHA plus the focused gate JSON and the impact table. Check the table against actual direct callers and whether selected cases/unit evidence cover changed criteria and identified affected existing operations. Missing coverage of a direct changed risk is blocking; unrelated broad integration regressions are pending, not claimed completed. Ask it to classify findings:
   - Blocking: a checklist criterion not implemented or not tested (at a checkpoint, only the criteria it reports done), incorrect behavior, data loss, mismatch with source evidence, or an `AGENTS.md` architecture violation.
   - Non-blocking: wording in records or comments, style, nice-to-haves. List these as follow-ups; they do not trigger another fix/re-review round.

   Allow two review rounds with the original worker. If fixable blocking findings remain after round two, do not park: hand the fixes to a fresh `escalation` session (or fix them yourself), then run one more review round. Park only for an external dependency or a product decision that the code cannot settle, never because a bug survived two rounds.

   Items parked earlier for fixable findings are resumed, not restarted: reuse their candidate branch and worktree, fix the recorded findings through an `escalation` session, and review again. As of 2026-10-03 this applies to E09, R05 and E14. R17-keys is no longer parked on U17: D12(c) (2026-11-04) made Integer/Double provenance a specification difference (docs/adr/0007-web-numbers-without-java-boxing.md).

4. **Integrate (no separate user approval needed).** In `../../worktrees/xtea-web/integration/<batch>` on `integrate/<batch>` from current main, `git merge --squash task/<id>-<slug>` for each accepted issue in turn, resolve conflicts, and commit `feat(<area>): <behavior> (<ID>)` with the reviewed SHA and review report path in the body. Run `npm run gate -- --full` once on the integration tip; only a passing `full` verdict allows the fast-forward. A later docs-only record commit needs just the `docs` tier. On pass, `git -C <main> merge --ff-only integrate/<batch>`. On failure, find the culprit by running the failing specs against each squash commit, fix merge-caused breakage yourself, send anything else back to the owning worker with the gate log, and do not fast-forward.
5. **Record.** One short `docs/review/reports/<ID>-<sha>.md`: checklist with each criterion's state, reviewed SHA, integration commit, gate counts from the JSON, and blocking findings and their fixes. Then update the item in `capabilities.json` (the coordinator owns this; workers never edit it):
   - Every criterion integrated and tested: `status: "implemented"`, add the implementation and test paths, keep `compatibility: "unverified"`, and set `remaining` to what is left for comparison with the original (it must not be empty).
   - Some criteria blocked: `status: "partial"` and `remaining` listing exactly the blocked criteria and reasons, with the `m1-decisions.md` entry ID for parked ones.
   - Checkpoint: `status: "partial"`, and `remaining` lists the blocked and parked criteria as above plus each open criterion marked "open (checkpoint, continuing)". Set the dashboard `remaining_phase: "continuing"`.
   - `verified` is reserved for original comparison including failure cases; integration alone never sets it.

   Set `phase: "integrated"` with `decided_at` and `evidence` in `.orchestration/dashboard/assignments.json`; for a parked issue set `phase: "blocked"` with `blocker` (external dependency or product decision only), so later batches skip it until it is resolved.

6. **Clean up.** After the fast-forward, remove the task and integration worktrees only with `node tools/worktree-remove.mjs <path>...` from main, and keep the branches. Never run `git worktree remove` or a recursive delete on a worktree directly: Git for Windows descends into junctions (dependency links, shared caches) and deletes main's files. The script unlinks every link first.

The user's approval is still required for deployment or restarting the 4317 instance, pushing to any remote, rewriting main history, and modifying original X-TEA sources.

## Parallelism

Run up to `workers` implementation workers at once, each in its own worktree; reviews may run alongside them. Within a batch, prefer issues whose owned paths do not overlap. Additive changes to shared large files (`Modeler.tsx`, `studio.css`) are acceptable; they are resolved during sequential integration. E2E runs in parallel because each gate picks a free port (`XTEA_E2E_PORT`) and uses its own worktree's `.scratch`. Never run bare `npm run test:e2e` on 4318 while another worktree might be using it.

## Delegate and review

Read `.agents/skills/delegate-pi/SKILL.md` before the first dispatch in a session. From the assigned worktree, send the item prompt (item, criteria checklist, owned paths, gate command) through stdin to `node <repo>/.agents/skills/delegate-pi/scripts/delegate-pi.mjs write --model <worker model> --effort <worker effort> --state-dir <absolute-worktree-root>/.orchestration/delegations`. Use `read` with the `reviewer` model and effort for review, against a fixed commit. Capture the UUID and exact worktree from the JSONL records, and pass `--resume UUID` to continue the same child session: reuse a worker for fixes to its task and a reviewer for re-review. Keep the calls visible in this pi session; do not use periodic LLM polling.

## Reporting

Report each item as: worktree, worker/reviewer session, gate result, review verdict, integration commit (or park reason), and ledger status after the batch. End with the ledger totals (`implemented`/`partial`/`none` of 142) and the next candidates. Add newly found product decisions, external materials and human-run environments to `docs/milestones/m1-decisions.md`, and list its open entries once, each with the items it would unblock and a recommended option. Keep it short. Distinguish implemented from verified against the original.
