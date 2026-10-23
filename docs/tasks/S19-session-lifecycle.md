# S19 integration follow-up — runtime test session lifetime

## Diagnosis

- Integration evidence: `../integration/s19-b1/.scratch/gate/d58c612a6581.json` and `d58c612a6581.f13bc2c7-cb07-4f3c-9bdc-ad2d7171f98e.e2e-parallel.json`. The ordinary browser phase executed 1169 cases; its sole failure is the seed request of `XF390 options imported compound rollback common child finish` at `option-dialog.spec.ts:930`. The response is the explicit **1000 runtime sessions** admission error, not a report-rule/SQL/chooser failure.
- Isolated unchanged-case reproduction: `.scratch/gate/1ca73d712b86.focused.json`, base `HEAD`, exact `option-dialog.spec.ts` case selected by `--grep`. It passes against a freshly started gate server. This establishes order/resource dependence; it is not a broad regression verdict.
- `ProjectStore.withRuntime()` publishes one session per cookie/tab/project and rejects a new owner at 1000. `endApplicationSession()` explicitly releases it, after all live invocations in the project have stopped. Closing a browser context does not call Session End. Completed execution history expiry is separate from session lifetime.
- `tests/e2e/support/runtime-test.ts` was unchanged from main before this fix: it allocated a fresh owner for each test and never ended its server session. The accumulating test-owned sessions therefore predate S19. S19's new workspace management requests use `/workspace`, not `withRuntime()`, and its file operations/chooser reuse the existing owner/VM. Its browser cases add ordinary test owners, not a new production session-leak mechanism.

## Responsible boundary and correction

The shared runtime browser fixture owns teardown for **its default browser context and API request fixture**. The browser-only collector records exact project/cookie/tab owners, including Web-Locks-generated secondary tabs and API-only cookies. API responses acquire ownership regardless of status: `runtimeState()` can publish a session before a stale `/start` returns 409. Browser contexts receive an ordinary valid test-owned cookie before dispatch (unless already supplied); each runtime request captures its actual cookie/tab headers, independently of response delivery and the public API transport wrapper. This also covers `route.fetch()` followed by `route.abort()`.

After the browser is quiescent/closed, teardown cancels known live invocations. Only owners with a dispatched request whose reply/body was not observed authorize a recovery GET to the existing `/execute` endpoint. That snapshot exposes the same owner's retained execution; teardown cancels it before Session End. Recovery never enumerates projects, guesses another tab/cookie, or replays `/start`. If the request never reached the server or its session was already ended, recovery may transiently acquire a session for that exact test credential; the same teardown explicitly ends it. Fully observed requests do not trigger recovery GETs.

Teardown does not delete projects, inspect other tests' owners, change assertions, retry failed cancellation, or raise/expire/evict production sessions. All owners still receive their release attempt if observation, cancellation or another owner's release fails; unexpected errors (including recovery/Session End 409) remain test failures. A target-close observation loss is recoverable only with an exact dispatch identity and a successful server recovery/cancel/end sequence, as detailed below. Already-lost owner/project 404s remain harmless. Context closure, observer unregistration, API wrapper restoration and cleanup-context disposal are attempted even on failure.

`tests/e2e/runtime-session-cleanup.spec.ts` deliberately leaves three owner identities (primary page API, separate default API fixture cookie, browser-generated second tab) and an uncommitted waiting invocation at the end of its first test. The next test uses their original credentials and requires cancellation, SQL rollback and fresh session identities. This regression checks the cross-test lifetime boundary rather than adding a permissive production limit.

## RV03 escalation reproduction and regression

Source review session: `01a16683-37c4-7343-82c1-8b5a63071723`; baseline `9ac1c8cbf1ae` (its focused pass did not cover these failure paths). Auxiliary pre-fix evidence: `.scratch/s19-rv03-red.log`, executed on Node 24.19.0 against the existing build. The new API and browser first-start cases each received stale-revision 409 and then proved the session identity survived cleanup. The routed start reached a waiting VM but lost its browser reply; old cleanup failed Session End with 409. Test-finally repair prevents those diagnostic cases leaking owners.

`runtime-session-cleanup.spec.ts` now additionally covers:

- first API and browser starts rejected after session acquisition;
- lost routed waiting replies both with and without a prior session/boot, exact-owner retained cancellation, zero committed SQL rows, fresh session identity and a separate unobserved tab's session left unchanged;
- observer-body, test-body and context-close failure together, followed by restored wrappers/unregistered listeners and retained recovery/release/disposal;
- cancellation 503 plus Session End 409 reported without retry, while another exact owner is still released;
- lost API replies, harmless 404 and failing recovery/Session End 409, with disposal in each path.

Auxiliary green diagnostic: `.scratch/s19-rv03-green.log`. These are implementation self-checks, not a new independent review. No production defect or production change was needed; accepted S19 C1–C6 behavior is unchanged.

## Closed-target integration follow-up

Integration verdict `../integration/s19-b1/.scratch/gate/e225a371eea6.json` rejected the O01 imported composite loans teardown because a late `request.allHeaders()` protocol call outlived its page/context. This is a shared test observer race, not an O01 application failure. The integration verdict also records dirty evidence documentation; that separate coordinator-owned issue is not addressed by changing runtime code here.

Auxiliary reproduction `.scratch/s19-closed-observation-red.log` ran on Node 24.19.0 against baseline `d3757ce`: unchanged isolated O01 imported composite loans passed, while deterministic page-close and context-close cases both failed with the same closed-target header exception. Those cases hold the public header request until the real browser target closes, after a routed start has already reached a waiting VM with uncommitted SQL. They do not rely on sleeps, repeated attempts or full-suite load.

Correction in the browser-only helper:

- Snapshot the synchronous per-request headers (especially the actual tab, not the default fixture tab) before awaiting full headers. The fixture's pre-provisioned valid root cookie can complete this snapshot only while known unchanged. Cookie-jar writes and observed API cookie replacement invalidate that fallback; unsupported/ambiguous credential state and unrelated header errors remain explicit failures.
- On a known closed-target header failure, retain that exact owner with an unresolved request token. On a known closed-target body failure after acquisition, retain the same token. Neither path drops the request or declares the invocation finished: existing recovery must find/cancel any retained run and end that owner successfully. Recovery/cancellation/Session End errors, including 409, are not suppressed.
- Read Content-Type from the already available response headers instead of making another page-bound full-header protocol call. Restore cookie-writer wrappers alongside the existing observer cleanup.

New regressions require real page/context closure, exact nondefault-tab cancellation, SQL rollback and fresh session identity. Additional observer tests cover closed response bodies, unrelated header failures and fail-closed fallback after cookie mutation. Existing rejected-start, lost routed reply, foreign-tab isolation and teardown 409 tests are preserved. Auxiliary self-check log: `.scratch/s19-closed-observation-green.log`; O01 assertions and production sources/limits are unchanged.

Final focused scope includes complete O01 and option-dialog specs (including the original `XF390 options imported compound rollback common child finish` case), this lifecycle regression, and previous workspace/execution/backup/settle and row-add caller scopes. Canonical evidence is `.scratch/gate/<committed-sha>.focused.json`, returned in the worker handoff. Full-suite integration evidence must still be rerun by the coordinator; the focused verdict is not integration authorization.
