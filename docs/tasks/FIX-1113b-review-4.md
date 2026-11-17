# FIX-1113b — built-browser Session memory review

Baseline6250480a; test correction17f3384c; coordinator integrated the baseline as298be7e8 on main fd8bcc41. This worker does not merge main. Deadline08:30,2026-11-18. Earlier turns ran no browser suite; those records are not browser evidence. Independent review remains coordinator-owned.

## Source decisions / per-assertion impact

| Failing assertion | Source-backed decision | Required evidence (before edits) |
|---|---|---|
|report-transactions handled99, old line204: public GET /execute has parent=pending while caller is retained and no commit occurred|The live Session must retain parent/beforeReport/reportOnly/report (Session.java:4289–4298). But the independent HTTP observation intentionally reads only published Session state (index.ts:1582–1597), not the suspended VM. With no checkpoint, `{}` is correct publication, not loss. Native has no browser/HTTP equivalent: prove live getter values separately before/after handled wait, then all executed memory at final cancel. Do not fake early publication to satisfy a stale assertion.|Exact no-prior-commit/actual detail-rule handled99 path, private live-vs-public unit check, browser reload/continue/cancel; retain exact SQL/history/version checkpoints and output/ownership checks.|
|RV08 ordinary, old line374: final attrs only keep+after|Old expectation is wrong. RootPending and reportPending executed before ordinary report exception→99; JDBC rollback removes their SQL, not Session.attributeMap. Closing the owner and later explicit commit publishes those executed memory effects as well as keep/after.|Strict final complete attribute map, unchanged kept SQL/history/version and exactly one AFTER write; same browser replay/reload and terminal-origin controls.|
|RV08 missingCode final attrs only keep|Same memory rule: terminal refusal must stop owner/outer continuation and pending SQL/output, but must not undo executed Session memory. Native XF290/XF390 close dereferences missing RETURN_CODE and XF200 CALL catches errors without cloning/clearing Session. Web's trusted terminal refusal is an existing visible/atomic safety boundary, not permission to roll back memory.|Keep final failed/no result/no wait/one commit/exact kept DB/no outputs; strictly include rootPending/reportPending, exclude unexecuted after; replay and reload remain identical.|

Source: Session.java:3297–3328 manages connection commit/rollback only;4289–4298 accesses/mutates attributeMap. XF290.java:145–161,315–369 and XF390.java:188–201,493–542 close on99 without ordinary commit; exception path rolls connections back, not Session attributes. XF200.java:1819–1860 invokes real CALL, adopts a valid return code, and catches exceptions without restoring Session. No new Java/native run or complete native browser claim.

## Selected consumers

User-mandated complete browser specs: report-transactions, nested-transactions, session-rates, session-offset, session-date-formats, system-variants, argument-contracts, r02-console, edit-codes. Real build first (`npx --no-install vp build`), then Playwright `--workers=2` on isolated14631. Runtime tab identity support is unchanged. Prior RTF trusted origin, replay, budgets, output and earlier checkpoint assertions must remain exact.

Unit impact: report transaction handled99 live-vs-published state, actual native-owner terminal cases, existing FIX-1113b regressions and all application-o09 readers; one combined unit invocation after browser cases settle. Static commands once each at the end.

## Build provenance / diagnostics

`vp build` succeeded first as requested, but repository build configuration separates Web `build` from server `pack` (package.json build script calls both). The first worker browser diagnostic inadvertently used a Nov13 stale `dist/server/start-*.mjs` whose source map had no restoreRuntimeSession. It produced broad opposite-direction memory losses and is **not current-source evidence**. Confirmed by extracting the packed Session source (`built-session-before.txt`), stopped only the owned PID14716 tree, and ran `npx --no-install vp pack`. The new server map exactly matches current application-session.ts and contains restoreRuntimeSession (`server-source-attestation.json`). Started the complete nine-spec set anew against that fresh server. No expectations will be changed based on stale-server failures.

The focused exact handled99 unit reached the final cancel boundary with all live/published/SQL checks passing, then correctly failed its uncommitted XF000 LATER tail instead of completing. Corrected the new test's terminal-status expectation to require that existing explicit-commit failure/message, one checkpoint and unchanged SQL; no product behavior or budget change.

## Fresh-source diagnosis and changes

Fresh server exact-source attestation covers220 packed application/package source entries with zero mismatches (`server-attestation-all.json`). The complete fresh diagnostic ran323 browser cases:314 passed/nine failed/no skips or flakes. Failures were exactly three handled99 premature-publication assertions plus three ordinary/three missingCode final-memory maps, matching coordinator review. All other eight browser files passed on current source; the stale-server broad failures above were not used for changes.

**Decisions implemented (test corrections only; no production code change):**

1. Handled99's live map is not lost. New exact-path unit cases cover XF290 and actual XF390 detail AR, no earlier commit, private live map `{parent,beforeReport,reportOnly,report}` versus public `{}`, restore/replay, parent commit and final cancel. Browser content now asserts each live getter before and after the handled wait; `GET /execute` must strictly remain `{}` across reload before any checkpoint. Final browser cancel now checks the exact full executed map including parent, beforeReport and reportOnly, so replacing the premature assertion cannot mask a memory loss. Old mid-wait expectation was wrong; do not publish retained VM memory early.
2. RV08 ordinary must strictly publish `{keep,rootPending,reportPending,after}` after its second commit. Old keep+after-only map was wrong. Existing exact SQL/history/version AFTER-only tail, two commits, replay, owner and output assertions remain unchanged.
3. RV08 missingCode must fail with one checkpoint, no result/wait/output and exact kept DB, but strictly publish `{keep,rootPending,reportPending}` (not unexecuted after). Old keep-only map was wrong. No terminal poisoning, guard, rollback or replay code was relaxed.

## Final verification and disposition

All per-assertion decisions above are confirmed. **Old expectations were wrong in both directions**: handled99 was observed through an unpublished HTTP checkpoint, not a lost live attribute; ordinary/terminal RV08 maps omitted actual executed non-transactional effects. No production fix was needed. The live-memory guards and strict final maps strengthen these checks rather than waive them.

Evidence: `.scratch/fix-1113b/review4/evidence.json`; exact command/exits/times and raw-report SHA256s are retained. `final-inputs.json` / packed-server hashes show no production/test edits after final verification; capture hashes/registry remain equal6250480a. Matrix inspection has no errors.

- Web build `npx --no-install vp build`: pass; server build `npx --no-install vp pack`: pass. Source attestation covers220 application/package entries, zero mismatches. Packed server chunks stayed unchanged through the final browser/unit runs.
- **Fresh final browser run:323/323 passed in all nine complete specs, `--workers=2`, zero failures/skips/flakes/runner errors.** `final-browser.{json,log,exit.json}`, exact case manifest `browser-cases.json`. Counts: argument-contracts277, edit-codes2, nested-transactions4, r02-console21, report-transactions15, session-date-formats1, session-offset1, session-rates1, system-variants1. All15 report-transaction cases pass, including the nine original failures. Fresh initial314/323 and aborted stale-source diagnostics remain separate; they are not promoted into passing evidence.
- **Then one combined unit invocation:53 complete files /1,973 passed**, zero failures/skips. Includes every28 application-o09 reader/940 statuses, existing FIX/Session/credential/temporal/argument/nested/timer/terminal consumers, and all three new exact no-checkpoint handled99 live-versus-published regressions. `combined.{json,log,exit.json}` / `final-targets.json`. No full storage/server invocation claimed; coordinator's integration18,354 is separate evidence.
- **Then tsc once:pass; vp check once:pass**, zero errors/six existing warnings. `tsc.log`, `check.log`, UTF-8 transcriptions. No test/runtime edits afterward.
- No production code change, native recapture, push/deployment, main merge, gate, dependency download, timeout/budget widening or capability promotion. Manual browser/unit evidence is not integration eligibility or independent review. No unresolved blocker in this bounded task; coordinator owns the final review/integration verdict.
