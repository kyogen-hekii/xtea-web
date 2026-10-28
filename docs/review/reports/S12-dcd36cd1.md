# S12 — opt-in development login skip

## Disposition

Integrated at the user's request (2026-10-28, recorded under D1 in [M1 decisions](../../milestones/m1-decisions.md)). Development can skip login only when it is explicitly enabled (`--dev-skip-login`, `startServer({ devSkipLogin: true })`, `XTEA_DEV_SKIP_LOGIN=1` or `npm run dev:nologin`), and only on a loopback listener. Requests then run as a synthetic `dev-owner`, without reading or writing the owner credential store. Same-origin, Fetch-Metadata and retained-run ownership checks stay in force. A startup warning and a persistent banner show the mode. The default behavior is unchanged. S12 stays partial.

- Branch `task/s12-devlogin`, created from main `09f117b` in worktree `s12-1028a`.
- Worker: `01a17ee6-0313-73af-9ff4-fb15b74a2890` (Terra max).
- Independent reviewer: `01a17f0c-0b6b-7342-88a0-f98230d5c135` (Sol xhigh), static review.
- Reviewed SHA: `dcd36cd18af2cc29e30cf93add87db5f8a6999e9`. Integration: squash `b71748a`, plus the test-sync commit `83200d4`, ff-only.

## Findings

- RV-S12-DEV-01 (non-blocking): after switching between normal and development mode with a server restart, an already open tab shows the old banner and logout state until it is reloaded. Handled as a README note asking for a page reload after switching.

## Gate evidence

- Focused at `dcd36cd`: `gate-s12/.scratch/gate/dcd36cd18af2.focused.json`, PASS. Browser 43 passed; units 5601 passed / 1 skipped.
- Integration full at `b71748a`: units 5601 passed / 1 skipped. The browser stage stopped at its first failure, `modeler-conditions.spec.ts:100`: after the legacy import click, the project heading did not appear within the 5 s assertion under 4 workers. 606 browser cases passed before the stop and 662 did not run. The case passes alone, three times out of three in about 4 s.
- Structural fix in `83200d4`: 13 specs with the same click-then-heading pattern now wait for the app to settle first. Those 13 specs (65 cases) pass with 4 workers.
- At the user's instruction, the full gate was **not** rerun on the integration tip, so the 662 browser cases that did not run have no fresh result on this tip. The change is limited to opt-in development admission, its banner, the README and test synchronization. The next full gate on main covers the rest.

No deployment, remote push, original-source change or original-platform verification is claimed.
