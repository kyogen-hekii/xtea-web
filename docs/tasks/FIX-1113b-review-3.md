# FIX-1113b — review round3 read-boundary correction

Baseline1fba92fc; implementationc35fb593;2026-11-18 deadline06:30. Review confirmed05/06. This bounded change addresses RV-FIX-1113b-1111A-07 and its requested same-class audit. No main merge, delegation, gate, browser suite, build, downloads, native recapture or budget widening.

## Change → consumer → test impact (before focused selection)

| Change | Direct consumers / risk | Selected evidence |
|---|---|---|
|Restore Java String.trim on stored tax start before int parse|XFTableOperator.java:1079–1097 trims DB Strings at getValueOf; Session.java:2325/2353 then removes hyphens/parses. Input date and parsedJavaInt must remain strict/untrimmed; visited overflow still returns0, target overflow still refuses.|36 new cases: CHAR/VARCHAR × padding/all-ASCII-controls/NBSP × direct/sync/async × both routes. Tax selected rate8, first visited overflow0, argument whitespace/overflow rejection retained.|
|Same-class read audit|Rate M/B/S and tax rate used JS trim (too broad for Unicode); system variant numeric/type/string and system currency likewise; calendar cache stripped only trailing calendar spaces and left date whitespace. Scalar user-description read also used JS trim.|Same cases assert rates, Integer/Float/String variants, system-currency1, holiday/cache/offset behavior and scalar description. ASCII U+0000..0020 is removed only at DB boundaries; NBSP is preserved and never silently parsed. Input calendar/date spellings are not trimmed.|
|Shared parser / credential / previous-review guards|Do not add trimming inside parsedJavaInt, projectionDate or the guest adapter; preserve review2 sign/int32/date behavior, runtime-user projection restrictions, terminal refusal and retained-prompt contracts.|All FIX-1113b suites + every application-o09 reader in one combined invocation, plus related Session, credential, temporal/model guards.|

## Source-backed implementation

Uses existing `driverPromptTrim`, documented as Java String.trim (U+0000–U+0020), at DB-string reads only. The tax input expression and shared signed/int32 parser are unchanged. Calendar original Session.java:784–787 constructs keys from getValueOf strings, so both calendar and date components need the same read conversion. Rate/variant consumers already had trim but are corrected to the exact Java character range rather than JS Unicode trim. Direct scalar user-description now uses that same original read conversion; modern choice-list validation is not changed.

SystemVariant's SQL read projects only TXTYPE/TXVALUE; its Session consumers now apply the DB read conversion. Numbering NRCURRENT/NRNUMDIGIT and journal UPDCOUNTER are enforced numeric control columns, not padded DB-string parser inputs; raw journal images and integer/ownership validation are deliberately not normalized. System-variant setter counters use actual numeric UPDCOUNTER; calendar has explicit columns; tax/rate retain their previous explicit-key and credential-safe projection contracts. Existing TableOperator String reads already use driverPromptTrim. API input conversion, Session attribute setters and validated date arithmetic are not DB reads and are deliberately untouched.

Focused triage:4 files/74 statuses,38 passed/36 setup failures. All36 new cases stopped at strict definition validation because the test's CHAR/VARCHAR conversion used `decimal` instead of the model's `scale` property. Corrected that fixture property only; no production code, validation, assertion, timeout or budget was relaxed. The raw failed report is retained before the targeted rerun.

## Disposition and final verification

**RV-07 fixed.** Stored tax start dates regain original getValueOf Java trimming before int32 parsing. Same-class rates, system variables/type/currency, calendar keys and scalar descriptions use the same exact read conversion. Caller tax whitespace stays rejected; shared integer parser and projection parser remain untrimmed; target/visited overflow behavior remains intact. No known blocker remains in this bounded task.

Evidence: `.scratch/fix-1113b/review3/evidence.json`, raw `combined.{json,log,exit.json}` and `final-{targets,inputs}.json`. Exact arguments/times/exit0, SHA256 and source/capture invariance are recorded.

- Focused repair: complete expanded review2 file **60/60 passed** after fixing only the fixture property (`focused-repair.json`). Initial failed setup diagnostics remain preserved, not concealed or reused as passing evidence.
- **One green combined invocation:47 complete files /1,399 passing statuses**, zero failures/skips. Includes **every28 application-o09 file /940 statuses**, **all four FIX-1113b suites /135 statuses**, including **all36 new07 cases**. Exact selected consumers include field options, Session/offset/date/rates/system variants, credential policy, rule/async execution and model/temporal guards.
- Then **`npx --no-install tsc --noEmit` once: pass**, **`npx --no-install vp check` once: pass**, zero errors/six existing warnings. Logs plus UTF-8 transcriptions in the evidence directory. No runtime/test edits after combined/static verification.
- All34 native capture hashes and complete registry equal1fba92fc; probe/input/artifact bytes and ADR0009 differences remain unchanged. Matrix inspection has no errors. This is unit evidence, not native parity, independent review, full storage/server evidence or integration eligibility.
- No main merge, gate, browser suite, build, download, timeout/budget widening, deployment, push or capability promotion. Coordinator review remains separate; review the final correction commits against1fba92fc.
