# S12k — direct record cancellation route inventory

Base: `18c28e1a`. No browser run or gate in this worker.

| Change | Consumer / risk | Unit verification |
| --- | --- | --- |
| Classify switched `POST F/record/cancel` as an exact direct function route | Runtime project allowlist and retained/direct disambiguation; this is not an owner grant | `runtime-route-policy`: switched and legacy registration/method matrices, literal path and project checks |
| Include cancellation in direct admission coverage | Same function authorizer, no storage on missing lifetime/ungranted or granted runtime; handler remains owner-only | `function-authorization`: real Hono registration and HTTP guards |
| Document the switched route separately from historical counts | Stage 12 route registry and owner-close design inventory | `npm run check`; `auth-evidence` includes the route-related owner HEAD inventory control |

The real registration count is 19 direct methods on the switched host and 15 on the legacy host. The method matrix expects the exact cancel POST independently of Hono discovery and exercises both modes. Missing runtime lifetime returns 401 before function authorization; an ungranted runtime function returns 403 after one authorizer call; even a granted runtime caller gets 404 without invoking cancellation storage. A separate owner-side gate probe verifies the shared authorizer precedes project work. No handler permission changed.

Verification: `function-authorization` and `runtime-route-policy` 16/16; `auth-evidence` 96/96; exact `runtime-auth` registered-route admission consumer 1/1. `legacy-auth-compat` does not enumerate routes; explicit legacy-host route coverage is in the policy matrix. `npm run check` passed (20 warnings). No guard events, Playwright, or gate run.
