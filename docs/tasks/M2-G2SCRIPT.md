# M2 — Script, Session, and progress follow-up

Worktree `task/m2-g2script`. Bulk-mode worker self-check only. Driver 1.3.36 help positions follow `docs/inventory/details.md` and the issue handoffs; Java source citations are to the pinned 1.3.34 source where available. No original GUI comparison.

## S01 — partial

- `native-script-syntax.ts`, `application-script-{syntax,source}.ts`, and the two execution adapters lower Nashorn expression closures to ordinary function bodies after grammar recognition, without rewriting the saved definition. Ordinary scope/transfer policy still applies. Covers startup, scheduled source, dynamic XF000, and ordinary LoginScript/table rules; retained report/evaluator source uses the shared retained lowering. Source: Nashorn reference grammar (expression closures), Driver `Table.HTML:263–267`, `Function000.HTML:40–57`, ADR 0008.
- `application-java-imports.ts` adds StringBuilder (empty/capacity/string constructor, text append/length/charAt/toString), bounded ASCII `Integer.parseInt`, and catchable Java Throwable/Exception/RuntimeException branches for numeric format, argument and index errors. Adds BigInteger ASCII radix construction, safe integral valueOf, compare/sign and exact bounded arithmetic (+, −, ×, quotient/remainder, abs, negate), with catchable ArithmeticException and exact string output. Tests cover values above 2^53, catch subtype distinctions and HashMap capacity. Java 8 public class contracts; Web guest-only objects have no JVM authority or new transfer rights.
- `application-script-compatibility.test.ts` exercises both graphs, nested closures, dynamic code and typed exceptions; `execution.spec.ts` exercises the Java/closure path across a retained dialog and reload (authored, not run).
- Remaining: other Nashorn extensions (`for each`, guarded catch, anonymous implementation, eval literals containing extensions), Java numeric boxes, BigDecimal, BigInteger beyond the 4,096-bit supported subset, dates/formatting and the broader Java collection/string/arithmetic APIs. StringBuilder non-text numeric append and non-ASCII Integer input refuse, rather than silently apply JS conversion. No general Java exception mapping for host/DB errors, no stack/column projection after generated insertions, aggregate cost sweep, or D22 engine changes.

## R01 — partial

- The shared `application-script-environment.ts` dispatcher validates `Session.executeFunction(String, HashMap)` before child entry: omitted/null still allocate a new registered Map, an explicit registered Map remains aliased, and unsupported IDs/arity are terminal instead of coercing objects/running hooks or silently ignoring extra arguments. `application-script-compatibility.test.ts` exercises returned `RETURN_TO` as data without changing the caller's routing or Map identity, plus terminal bad-argument rollback. Source: `Function000.HTML:16–18,165`, `Instance.HTML:313–329`, `Session.java:4077–4079`, and `docs/inventory/driver-argument-contract-reference.json`.
- Remaining: the parameter/return combinations for all eight callee types, complete overload and public adapter matrix, and Java DOM/JSON Map carrier semantics (D16 transfer restrictions still apply). No new launcher UI; the changed call contract is exercised through the existing launcher/browser interop case.

## R03 — partial

- Shared return-key recognition in `model/src/execution.ts` and `server/src/xf000-service.ts` prevents either authenticated HTTP lane from accidentally treating copied request parameters as `RESULT`, native return status/routing, or a process message. `external-script.test.ts` verifies all four refusals occur before a durable write/replay claim and that the original transaction/checkpoint/cancel tests still pass. Existing I06 published-service close commits the fresh isolated turn only on validated success; the explicit-checkpoint owner integration remains separate. Sources: 1.3.36 `WebService.HTML:40–42,54–63,99–107`, `Function000.HTML:150–165`; `XF000.java:288–292,616–627`.
- Remaining: original servlet form/USER/PASSWORD and raw response/media types, exact close/LoginScript/implicit commit timing, automatic serialization of original XML/JSON RESULT objects (pass encoded strings today), and native/network comparison. The published Web service is not enabled by imported definitions.

## S10 — partial

- `application-session-{metadata,system}.ts` exposes the documented `user.language` example and the equivalent public locale region/script/timezone via `Intl`, plus definition-backed date format and system font properties. An unconfigured AppServerName returns empty; configured native routing is expressly refused, not returned as a usable endpoint. `application-session.ts` now allows a trimmed empty key (native `String.trim()` then `Map.put`), while lookup stays exact and bounds stay in force. Source: Driver `Session.HTML:35–56`, `XeafFileFormat.pdf` p.1, `Session.java:501–506,639–641,3253–3254,3601–3602,4289–4298`. `application-session-metadata.test.ts` checks the host language projection, canonical metadata and the exact empty/space distinction via a real LoginScript/launch.
- Remaining: native locations, DB/host credentials, arbitrary JVM properties and application-server URLs remain intentionally refused or projected. The locale is the server process locale, not the browser or a JVM-global override. Existing tab/lease behavior remains; no host-embedded idle expiry.

## S11 — partial

- `System.HTML:94–105` documents `setUserAttribute(String,String)` at ACT, but the symbol is absent from the distribution's `xteadrv.jar!/xeadDriver/Session.class` and pinned `Session.java`. `Session.HTML:44–51` / `Session.java:4273–4298` document distinct identity getters and the actual attribute store. Implemented the help spelling as an alias for supplemental Session attributes in `application-session.ts` / the shared RuleExecution registry. Read them through `getAttribute`; authenticated ID, name, employee number and email remain host-projected, not writable, and identity replacement through this alias refuses even if caught. No additional storage table or authentication mutation.
- `application-session-login-script.test.ts` checks the ACT value across the same retained ERR LoginScript, forced-close policy, and refusal to replace identity. Remaining: distribution help/source discrepancy cannot be verified as a native runtime behavior; arbitrary authentication-owned attribute expansion, hard-kill cleanup and external/embedded retained close parity remain open.

## S25 — partial

- Added a Web-only cooperative `session.yieldProgress()` tick to the common Session adapter, backed by the existing per-frame throttled activity scheduler. Place it between compute batches (e.g. every 1,000 loop iterations); it yields without needing a dialog or altering progress counts or text. Supports Asyncify XF000 (both graphs) and async rule lanes, not synchronous rules/LoginScript or the restricted published service. Unsupported lanes refuse. Native behavior and status/log projection continue through the existing controls; sources: `Session.HTML:236–238`, `Instance.HTML:362–365`, `XF000.java:499–523,546–569`.
- `project-operations.test.ts` observes a running host turn with no meter and the existing intermediate meter with its counters. `operation-history.spec.ts` adds cooperative compute to the existing restore/progress/log UI case (authored, not run).
- Remaining: scripts that never call a host API still cannot yield automatically; safely preempting those scripts needs asynchronous engine execution or source instrumentation with semantic and timing evidence. Sync table rules/LoginScript do not live-publish; comprehensive eight-type coverage and native session-log parity remain open.

## Focused scope and existing consumers

| Change | Direct consumer / risk | Test impact |
| --- | --- | --- |
| Nashorn lowering / class adapters | Editor syntax, applied definitions, XF000 both graphs, NOW/schedule, LoginScript and retained report/evaluator rules | `application-script-syntax.test.ts`: Editor compile-only classification; `application-script-compatibility.test.ts`: startup/dynamic, exact arithmetic, subtype catch, NOW and rollback; `execution.spec.ts`: retained dialog + reload; wider table/report/evaluator coverage pending integration |
| Session call boundary | XF000 parent-child Map transfer, return routing, dialog continuation, signed bytes | `application-script-compatibility.test.ts`: explicit/null/omitted, routing/byte identity, invalid-argument rollback; existing `execution.spec.ts` continuation |
| External reserved keys | Owner explicit checkpoints/replay and published I06 default-deny/automatic close | `external-script.test.ts`: both graphs, retry with same ID and no unauthorized commit; `xf000-service.test.ts` existing published route sweep pending integration |
| Locale/attribute scope | LoginScript, launches, tab replacement and shared Session bean aliases | `application-session-metadata.test.ts`: startup/reapply/lease, property/attribute agreement and terminal credential refusal |
| Login identity | Retained ACT/END/ERR, custom attributes, forced close, authentication revocation | `application-session-login-script.test.ts`: supplemental startup/ERR and protected IDs; existing runtime-auth/UI sweeps pending integration |
| Progress tick | Owner/runtime polling, retained XF000/timers and rule event frames | `project-operations.test.ts`: scheduler visibility and existing tab/runtime scope; `operation-history.spec.ts`: polling + reload/history, not run; all-type/timer coverage pending |

## Bulk verification

- Node 24.19.0, `npm run check`: zero errors, 20 existing warnings.
- `npx vp test run`, limited to six changed unit files, split into three runs: 256 passed (216 Editor/syntax, 5 operations, 35 script/session/external). The arithmetic follow-up reran the 16 script compatibility tests successfully. The combined timeout was the 216-case worker-based syntax suite; it passed alone with enough time.
- No gate, full suite, Playwright, new dependency, deployment or push.
