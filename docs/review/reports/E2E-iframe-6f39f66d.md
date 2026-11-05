# E2E — refused cross-port iframe read proven from the server status

## Disposition

Integrated in batch 1105a (coordinator fix, 2026-11-05). It is browser test support, not a `capabilities.json` item, so the ledger does not change.

- **Commit:** `6f39f66d` on `integrate/1105a`, implemented by the coordinator; ff-only with O07 (`d278a132`).
- **Independent reviewer:** `01a1ac6b-1143-72f4-91fe-e9bf5ee22cc1` (Sol xhigh), 1 round. **ACCEPT** at `6f39f66d`, with one non-blocking finding (below).

## Problem

The narrow O07 focused gate on `d9229b858180` stopped in `tests/e2e/auth-session.spec.ts` "RV-S12-CP1C-01: a same-host different-port iframe cannot initialize a numbered runtime": `await denied.request().allHeaders()` waited until the 30 s test timeout ("request.allHeaders: Test ended"). In the trace, the iframe GET `/api/projects/<id>/execute` → 403 held only provisional headers (no Cookie, no Sec-Fetch-*), while the top-level attacker navigation had its full raw headers. The refused frame is not rendered, so its body cannot be read either. Playwright waits for raw request headers (extra-info) that the browser may never deliver for this request; one possible cause is that the browser finishes the navigation in another renderer process.

## What changed

The test no longer reads the refused iframe request's raw headers or its `set-cookie` response header. The evidence is:

- the server host is 127.0.0.1 and the attacker port differs, so the setup is same-site by construction;
- the status is 403: admission (`apps/server/src/auth.ts:345–348`) answers 401 when no valid `xtea-auth` cookie resolves a principal, so 403 shows the cookie was sent and the read was refused by origin;
- the context cookie jar and the numbering DB snapshot are unchanged.

The later same-origin part of the test still checks a top-level request's raw headers. The reviewer confirmed that no other 403 path applies to this owner GET, and that the absence of `Set-Cookie` on this same-site GET is checked directly in `apps/server/src/admission.test.ts:155–172`.

**RV-E2E-IFRAME-1105A-01 (non-blocking, follow-up):** the comment overstates the evidence. A cookie jar comparison cannot detect a `Set-Cookie` that resets the same value or that the browser rejects, and the separate-renderer cause is a possibility, not a confirmed fact. Limit the comment to "the cookie jar did not change", point to the unit test for the header, and state the cause as possible.

## Tests and gate evidence

- `npx playwright test tests/e2e/auth-session.spec.ts --workers=2` at `6f39f66d`: 8 passed; the fixed case with `--repeat-each=8`: 8 passed. No other browser spec uses an iframe.
- **Integration full gate at `d278a1324430`** (this fix and O07 D13): PASS (`../.orchestration/gate-archive/1105a/d278a1324430.json`).
