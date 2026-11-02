# S27 — HTTP requests, headers and parameters (batch 1103a)

## Disposition

S27 is `implemented`. It had no implementation before this batch.

- **Branch and worktree:** `task/s27-1103a`, from main `0c5be784`, in worktree `s27-1103a`.
- **Worker:** `01a19d80-0137-735c-9d2d-58e4f7d619a1` (Sol high), 2 turns. **Escalation:** `01a19dd8-ebea-71d0-8c39-eb059b1e6e89` (Sol xhigh), 1 turn.
- **Independent reviewer:** `01a19da6-8539-739e-b575-75f613764c95` (Sol xhigh), 3 rounds. **ACCEPT** at `282edcdd`.
- **Integration:** squash `78effd9d` on `integrate/1103a`, ff-only (main `213368d1`).

## Checklist (docs/tasks/S27.md, "Batch 1103a")

Source: `XeadDriver/src/xeadDriver/Session.java:3359-3390`, `XFHttpRequest.java` (setParameter, setHeader, execute), help `Session.HTML:396-398, 456`. Decision D5(a), reusing the S26 destination allowlist.

1. **Done:** `requestWebService(uri[, encoding])`: response text including HTTP error bodies; failures return null (as the original) with a visible notice.
2. **Done:** `createWebServiceRequest(uri[, encoding])` with ordered parameters, replacing headers and reusable `execute`; form POST; failure value `ERROR: ...` (as the original).
3. **Done:** parameters encoded in the requested charset, declared in Content-Type and kept across redirects; the response charset takes precedence and the argument is the fallback; Java-compatible decoder tables.
4. **Done:** only S26-allowlisted destinations; every DNS answer validated and the connection pinned per hop; internal and loopback addresses need an explicit IP grant; HTTPS verified against the original URL identity (SNI for names, IP SANs for literals); bounded time, body and redirects; header injection and transport-owned headers refused; no X-TEA credentials forwarded.
5. **Done:** Web-created and imported definitions, owner and runtime users, root, nested and rule scripts and standalone failures share the adapter and the S26 feedback journal.
6. **Done:** generic transport for R14 C1.14 (ZIP provider), without application-specific parsing; S26 consumers unchanged.

## Review findings and fixes

- **Round 1:** RV-01 DNS rebinding could reach internal services; RV-02 response charset ignored; RV-03 decoding by reversing encoder tables was wrong (MS932 `8191`, ISO-2022-JP Roman state); RV-04 form charset not declared. Fixed by the worker (`41e17c87`, `ed1ac603`).
- **Round 2:** RV-05 pinning the connection address changed the TLS identity, and no HTTPS tests existed. Fixed by the escalation with 12 local HTTPS cases (`282edcdd`).
- **Round 3:** ACCEPT, no findings.

## Gate evidence

- **Focused at `282edcdd`:** PASS (`.scratch/gate/282edcdd5fba.focused.json`). Browser 15 (host-http, host-access, host-feedback, host-live-feedback); units 5,234 passed, 3 skipped.
- **Integration full:** `.scratch/gate/213368d1d26e.json` on `213368d1`: PASS. Units 6,871 passed, 4 skipped; browser 1,414 passed (parallel 1,409, exclusive 5; no retries or skips).

Comparison with the original Driver and live providers, and Mac operation, remain unverified. Tests used only local HTTP/HTTPS servers. No deployment, remote push or original-source change is claimed.
