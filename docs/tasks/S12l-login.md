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
