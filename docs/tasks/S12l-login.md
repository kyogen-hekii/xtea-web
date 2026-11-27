# S12l — Owner logins under the four-worker browser gate

Base `d26f7b59`. Gate #3 passed 23,713 unit cases, then stopped in the four-worker browser phase after 106 seconds with `Test owner login failed: 429` from the per-test fixture added by `4a644ee0`. `apps/server/src/auth.ts:139–145` limits both simultaneous derivations (2) and attempts in the past minute (60). Reusing a valid login removes the steady stream of scrypt requests; serializing fixture logins before they reach HTTP also avoids an initial four-worker burst. The limiter, credentials, and server auth paths are unchanged. There is no retry on a server error or 429.

| Change | Direct consumer and risk | Selected coverage |
| --- | --- | --- |
| Lazy worker-scoped real login; `GET /api/auth/session` before each owner-backed test initializes its browser/API state | `owner-test` and `runtime-test`: concurrent startup and sustained use on the gate's shared server | `argument-contracts`, `aggregate-key-input`, `batch-grouping`, `batch-list`, four workers on one live server |
| Fresh browser/API contexts and explicit alternate state left unchanged; only an enforced anonymous response triggers a new worker login | Retained Session cleanup, revocation and separate test contexts | `runtime-session-cleanup`, `auth-session`, `option-dialog`; exact worker-cookie reuse across consecutive cleanup tests with distinct runtime Session IDs |
| Explicit test-scoped owner login for intentional logout; other logout/revoke cases already authenticate their own contexts or use isolated servers | The same-test browser and API share the disposable token, not the worker token or suite bootstrap login | Logout regression preserves both other lifetimes, then uses the worker's revalidation helper on the revoked disposable token to prove refresh and reuse |

The initial four-spec run passed 342/342, but the extended isolation regression found that an API context created lazily inside the logout test could inherit that test's default storage state. Both login contexts now explicitly start with empty storage state, so revalidation cannot adopt the test or bootstrap token. Existing explicit storage-state overrides are still passed through unchanged.

## Verification

- Shipped build passed. On port 4441 with both shared slots held, the final four large specs passed **342/342** in 13.1 minutes (`--workers=4`, Edge, no retries).
- The three logout/cleanup specs passed **118/118** in 5.3 minutes with the same settings. Both runs had zero login 429s and zero owner-close guard events. The shared slots were released after each run.
- `npm run check` and `git diff --check` passed. No full gate or independent review was run.

## Gate #4 follow-up (base `a565e7a0`)

Gate #4 (`.scratch/gate/a565e7a005b8.json`) passed 23,713 unit cases. The four-worker browser phase stopped at 31 minutes on one case: `runtime-session-cleanup` "owner fixture logout is isolated…" read the global-setup login file and found it `authenticated: false`. The server's 30-minute idle lifetime (`apps/server/src/auth.ts:19`) explains it. Once owner-backed specs reuse worker logins, nothing touches the global-setup login. That case ran 30 m 49 s after setup, and no spec using the raw bootstrap login had run in that window.

The same cause would have failed the 74 parallel-phase specs that still imported the unaliased `test` from `@playwright/test`. Those use the bootstrap state straight from the config, and none of them had run before the stop.

| Change | Direct consumer and risk | Selected coverage |
| --- | --- | --- |
| The 74 specs import `test` from `./support/owner-test` (re-exports `@playwright/test`), so they use the revalidated worker login. Explicit `storageState` overrides pass through unchanged. | Every converted spec on the shared server. A spec that logs out its default login now revokes the worker token. The next test revalidates and logs in again, with no retry on 429. | All 74 converted specs plus `runtime-session-cleanup`, four workers, one live server |
| The isolation case's peer is an independent fresh owner login instead of the bootstrap file. The title now says "another owner login". | Same assertions: the isolated logout leaves the peer and worker lifetimes intact. | `runtime-session-cleanup` |

No production code, limiter or credential path changed.
