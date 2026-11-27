# S12k — direct record cancellation route inventory

Base: `18c28e1a`. No browser run or gate in this worker.

| Change | Consumer / risk | Unit verification |
| --- | --- | --- |
| Classify switched `POST F/record/cancel` as an exact direct function route | Runtime project allowlist and retained/direct disambiguation; classification is not a function grant | `runtime-route-policy`: switched and legacy registration/method matrices, literal path and project checks |
| Include cancellation in direct admission coverage | Same function and logout guards as direct writes; never look up another client's parked turn | `function-authorization` and `runtime-direct-presentation`: real authorization, stale PUT/DELETE, cancellation, and continued same-Session work |
| Document the switched route separately from historical counts | Stage 12 route registry and owner-close design inventory | `npm run check`; `auth-evidence` includes the route-related owner HEAD inventory control |

The real registration count is 19 direct methods on the switched host and 15 on the legacy host. The method matrix expects the exact cancel POST independently of Hono discovery and exercises both modes. Missing runtime lifetime returns 401 before function authorization; an ungranted runtime function returns 403 after one authorizer call; a granted runtime caller reaches cancellation storage with its authenticated client and receives 404 unless that exact turn is its own. A separate owner-side gate probe verifies the shared authorizer precedes project work.

Follow-up verification: both new authenticated PUT/DELETE conflict-cancel cases passed in isolation and in the five-file run: 251/251 across `function-authorization`, `runtime-route-policy`, `runtime-auth`, `auth-evidence`, and `runtime-direct-presentation`. Cancel rejects a different tab and wrong checkpoint, releases the original Session for another execution, preserves the committed winner and receipt count, and does not redispatch the original attempt. `legacy-auth-compat` does not enumerate routes; explicit legacy-host coverage remains in the policy matrix. `npm run check` passed (20 warnings). No guard events, Playwright, or gate run.
