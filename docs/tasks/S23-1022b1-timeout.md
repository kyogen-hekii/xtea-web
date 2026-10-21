# S23 — integration timeout diagnosis and correction

Implementation self-check only; no integration/main or capability-ledger edits.

## Owning failure

- Full gate: `../integration/1022b1/.scratch/gate/0256e6639f3f.json`.
- Parallel phase artifacts share prefix `0256e6639f3f.1d3a9a6b-ed12-499d-86d3-645d6cb7df9b.e2e-parallel` under that gate directory.
- Failing case: `input-dialog.spec.ts`, **XF290 InputDialog ImportedDate: all native BR/AR phases, typed nested prompts, error/cancel, retained VM, reload and real PDF/checkpoint**.
- Trace: `input-dialog-XF290-InputDi-5ef17-oad-and-real-PDF-checkpoint/trace.zip` in that phase's artifacts directory. `test.trace`, `1-trace.trace` and `1-trace.network` were inspected read-only after extraction into this worker's `.scratch/timeout-trace/`.

Relative to test start, the final reload started at **13.042s** and finished at **13.174s**. The final response wait started at **13.174s**, and Enter at **13.175s**. Browser call `call@14294` resolved the target to `<input disabled ... value="tail" ...>` and nevertheless completed `press("Enter")` at about **13.275s**. No final reply POST followed. The authoritative run GET completed with the unchanged pending caller InputDialog; the error snapshot shows the Editor after the key went to the modal's initially focused navigation control instead of the disabled field. The response wait consumed the remaining approximately **17.5s** until the test's 30s budget expired.

This is **not aggregate workflow budget exhaustion**. `locator.press` does not wait for enabled/editable actionability. A cached field's existence/value is not evidence that authoritative execution restoration has enabled it. The product's busy/restore guard must remain intact; this is test synchronization, not a reason to enable inputs early or extend timeouts.

## Reproduction and correction

- Initial unmodified ImportedDate scope under four workers/four intentional repeats passed: `.scratch/s23-restore-baseline.json`. This alone did not reproduce the intermittent race.
- The same concurrent scope during diagnosis reproduced a second instance at nested Escape: `.scratch/s23-restore-fixed.json` (exploratory failure, before all readiness checks). Its retained trace resolves `call@173` to `<input disabled ... value="nested draft" ...>` before Escape; the parent prompt never returns. This is the same missing enabled-state precondition, earlier in the workflow, not a slow assertion.
- `tests/e2e/input-dialog.spec.ts` now explicitly checks enabled readiness before every direct post-reload InputDialog Enter/Escape path (including the same XF390 caller pattern and other retained nested callers). Existing value, focus, PDF, state, replay, commit/audit/version and cancellation assertions are retained. No timeout settings, per-expect budgets, retries or production code changed.
- The ImportedDate final reload deterministically holds the real run GET. It checks the cached caller field is disabled and the server state/effects remain unchanged while held, releases in `finally`, then checks enabled readiness before Enter. This does not mock a successful reply or skip any workflow stage.
- Corrected four-worker/four-repeat scope, with real trace capture and no retries: `.scratch/s23-restore-ready.json`, `.scratch/s23-restore-ready.log` and `.scratch/s23-restore-ready-artifacts/`. These are diagnostic artifacts, not integration authorization.

Required clean-tree review evidence:

```text
npm run gate -- --focused --spec tests/e2e/input-dialog.spec.ts --reason "S23 restored InputDialog keyboard readiness race; XF290 ImportedDate and XF390 caller compatibility"
.scratch/gate/<submitted-sha-prefix>.focused.json
```

The submitted revision's focused JSON is authoritative. A fresh full integration gate remains the coordinator's responsibility. No new external blocker was found; the separately recorded S26 host chooser authorization dependency is unchanged.
