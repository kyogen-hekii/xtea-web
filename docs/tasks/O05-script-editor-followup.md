# O05 integration follow-up: script editor caret race

## Finding and classification

The integration gate for squash `0cab1a294c76` failed the unchanged autocomplete assertion in `tests/e2e/script-editor.spec.ts`: instead of replacing the textarea, the new prefix appeared inside the previous source. On candidate `87b556c59658baef38463f2897970f8b4fa6f867`, ten isolated repetitions of the original nine-test spec passed (`.scratch/script-editor-isolated-baseline.log`, port 53977). This alone did not disprove a timing defect.

`ScriptPanel.applyEdit()` queued focus/caret restoration with `requestAnimationFrame`. A newer select-all could occur before that callback without changing the textarea value, so its identity/value guards still passed. The callback then collapsed the new selection. Subsequent paste/Playwright fill inserted rather than replaced; completion correctly replaced only that inserted prefix. The same callback could refocus the textarea after the user moved to search.

This is an existing editor race exposed intermittently, not an O05 runtime ownership regression: `git diff 60ab3ca..87b556c -- apps/web/src/ScriptEditor.tsx tests/e2e/script-editor.spec.ts` was empty.

## Reproduction and correction

- `.scratch/script-editor-selection-unit-baseline.log`: both deterministic regressions failed against the old implementation (new selection collapsed and search focus stolen).
- `.scratch/script-editor-selection-browser-baseline.log`: browser regression failed against the old implementation on isolated port 55357; select-all `[0, 40]` became `[40, 40]` when the queued frame was released.
- The regression controls only animation-frame delivery, uses real toolbar/select-all/paste/completion interactions, and checks exact source persistence. It does not modify production behavior, delay ordinary assertions, or retry failures.
- Toolbar edits now restore selection in a guarded React layout effect, in the same commit as their text change and before a later interaction. Identity, read-only/disabled state and normalized textarea value are still checked; offsets are still clamped.
- The existing autocomplete assertion remains unchanged. `.scratch/script-editor-isolated-fixed.log` records ten repetitions of the expanded ten-test browser spec on port 61559.

Verification uses Node 24.19.0. Ports 4317/4318 were not used. The post-commit gate is incremental against `87b556c`; the coordinator still owns the full integration-tip gate. No capability ledger or O05 completion claim is changed by this follow-up.
