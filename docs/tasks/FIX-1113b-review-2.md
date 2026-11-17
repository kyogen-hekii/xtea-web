# FIX-1113b — review round2 corrections

Baseline dd6e052b; implementation8427971d;2026-11-18 worker deadline06:30. No main merge, recursive delegation, gate, browser suite, build, downloads, native recapture or budget widening. Review round2 accepted01–04 and the ADR0009 conversions; this record addresses05/06 and the requested same-class search.

## Change → consumer → test impact (before focused selection)

| Change | Direct consumers / existing risk | Selected evidence |
|---|---|---|
|05 credential-safe rate projection|Yearly/monthly controls may also be UserTable. Preserve explicit authorization of M + requested B/S and predicate keys; unrelated credentials/generated secrets must not block ordinary rates. Missing selected/unused columns must still preserve prior-value behavior.|New review2 suite: both routes × direct/RuleExecution/ScriptExecution under actual runtime principal/SQLite authorizer; shared yearly/monthly user table; password read remains denied; generated unused S excluded, explicitly selected S denied. Prior missing M/B/S and terminal-refusal review regressions stay selected.|
|06 original integer date parsing|Public formatDate direct and both guest adapters; sign, int range, Java8 BMP digits, same separator/dash-first order, fixed two-character day substring and slash Calendar.set correction; ADR0009 applies only to actual today substitutions, not valid signed input.|New review2 vectors through all three adapters/both routes, existing date formats and model temporal bootstrap tests. Unsupported short-day substring remains visible, valid signed/Unicode dates retained, integer parse failure empty.|
|Same-class integer parse audit|Session numeric variants and tax target/visited-row date reads also model Integer.parseInt; regex/Number accepted out-of-int-range row dates and could visit a later row instead of retaining native initialized0.|Reuse the exact signed/int32/BMP digit parser; target overflow remains visible, visited overflow returns0; plus-sign target retains8. Both routes/adapters; existing scalar reader included in final combined run.|

## Same-class source search

- `application-session.ts` had the only production Session `SELECT *`. Calendar startup selects KBCALENDAR/DTOFF explicitly, tax selects DTSTART/VLTAXRATE, scalar user-description/choices use explicit fields, and systemVariant reads TXTYPE/TXVALUE. The system-variant setter's implicit row already uses runtimeReadProjection; no credential-policy bypass is introduced. Runtime/evaluator/reference implicit readers already use the same shared projection and remain outside this bounded change.
- Audited Integer.parseInt replacements in Session and formatter adapters against XFUtility.java:2483–2529 and Session.java:2315–2370. NumericVariant already enforced ASCII sign/range, now shares the pinned Java8 Character-digit normalizer with the corrected parser. Tax target and visited date parsing needed the same int-range correction. The other date arithmetic entry points retain their existing validated civil-date contract, not this projection parser's lenient/today semantics. The SQL temporal parser already has pinned Java8 BMP decimal digit normalization and standard grammar widths; reused/exported that existing closure-free normalizer without changing its serialized implementation.
- SQL authorizer, needed-field assertions, missing-column outcomes, null-date refusal, ADR0009 no-today/no-refusal outcomes and native evidence remain enforced. No arbitrary table/record/script fingerprint dispatch.

## Verification plan

Focused triage: five files/205 statuses,199 passed/six failed. All six failures were the generated-column test fixture using `NUMERIC` in a STRICT SQLite table, rejected before runtime. Corrected its generated column to supported TEXT storage; no production code, credential assertion or runtime budget was changed in response. Other18 new direct/guest regressions, prior review cases, date/model/credential guards passed. This concrete setup error was diagnosed before rerunning.

## Disposition

- **RV-05 fixed:** rate reads use runtimeReadProjection with explicit needed M/selected-rate/key authorization. Runtime credentials and generated credential derivatives remain protected; an unused generated S does not block M/B reads, but explicitly requesting S is still refused.12 new both-route/direct/synchronous/asynchronous principal-policy cases pass; prior missing M/B/S cases remain green.
- **RV-06 fixed:** parse actual components using signed Java int range and pinned Java8 BMP Character digits. Valid +2028 and Unicode spellings retain their dates;2147483648 year/month failures take the empty ADR0009 path. Same-separator/dash-first and fixed-day substring/exception order are preserved. Slash Calendar.set corrects zero month/day where the original does; valid input is not misclassified as today. Six both-route/direct/guest vector cases pass.
- **Same-class audit fixed:** six tax parser cases cover signed targets, target overflow exceptions and visited stored-date overflow returning initialized0 without advancing. Numeric variants reuse the shared signed/int-range parser. Other read/parser findings are enumerated above; no blanket parser/policy waiver.

## Verification — one green combined invocation

Evidence: `.scratch/fix-1113b/review2/evidence.json`; raw `combined.{json,log,exit.json}` and `final-{targets,inputs}.json`. Exact selection, argument list, times, exit0, report SHA256 and immutable-input checks are retained.

- **44 complete files /1,345 passing statuses**, zero failures/skips, in **one invocation** (`npx --no-install vitest run <exact44 targets> --maxWorkers=2 --reporter=json --outputFile=...`). Includes **every28 application-o09 file /940 statuses** and **all four FIX-1113b regression files /99 statuses** (60 prior review,24 new review2,15 earlier controls). This is a fresh single green combined run, not a mixed reconciliation. Unit statuses still are not native parity.
- After that run, **`npx --no-install tsc --noEmit` once: pass**; **`npx --no-install vp check` once: pass**, zero errors/six existing warnings. Logs and UTF-8 transcriptions in the same evidence directory. No runtime/test edits afterward.
- All34 native capture hashes and complete registry equal dd6e052b. Probe/input/artifact bytes and ADR0009 differences are unchanged. Matrix inspection has no errors. Runtime budgets, credential authorizer and row/write/output safeguards are unchanged.
- No main merge, gate, browser suite, build, full storage/server invocation, download, deployment, push, capability promotion or independent review performed. Focused setup failures above remain visible diagnostics, not a substitute for the green combined verdict.

No unresolved blocker in this bounded task. Review the final correction commits against dd6e052b; independent review/integration eligibility remain coordinator-owned.
