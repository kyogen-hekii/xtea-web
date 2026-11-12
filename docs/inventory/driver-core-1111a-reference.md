# Driver core capture — batch 1111a, checkpoint 1

2026-11-12. [Raw capture](driver-core-1111a-reference.json), [catalog](o09-comparisons.json), [task/checklist](../tasks/O09.md). This is a bounded **method** comparison, not whole-owner GUI compatibility or O09 completion.

## Provenance and isolation

- Authorized D17 research runtime: **Temurin 8u512-b09**, Windows x64, not the original Oracle 1.8.0_45. Actual release contents plus java/javac/release SHA-256 and all compiler/JVM argv are retained in the capture. No PATH/JAVA_HOME/mise changes or installation.
- Installer `XTeaDriverInstaller230127.zip` SHA-256 `514e55bb98b1ed06862ce52994e1370a11091c989ee7544488f9b7d9f45aeb66`, read only. Extracted below `.scratch/o09-native/installer`; JAR copies below `.scratch/o09-native/lab/driver`. Original JAR and pinned Java source hashes were checked before/after capture. No application/user DB was opened.
- Current re-capture probe revision `406261be5d214cffc9074083e4b38bbc6704afcc`; byte-pinned [snapshot](../../tests/fixtures/reference-probe/eb3bd927968d81ec766070edfbd6f28cebbfc6832c3b60143537696d91c93486.java). This replaces the defective current diagnostic-log oracle, not the historical Git record. Actual command is captured as argv JSON, not reconstructed from this recipe:

```powershell
node --import tsx tools/verify-driver-reference.ts .scratch/o09-native/lab ../.orchestration/sources/XeadDriver .scratch/o09-native/core-reviewed-recapture.json --core "--java-home=C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/.orchestration/tools/jdk8/jdk8u512-b09"
```

- Both installed **1.3.36** and compiled pinned **1.3.34** ran on fresh temporary Derby databases. Their captured behavior is equal, excluding the version label. Only XFUtility's two-space line-end function-log clock suffixes are normalized to `<clock>` in comparison projections; exact original publications, including clocks and SQL values, are also retained in `environment.subprocesses[*].stdout`. Values/events/returns/rows are not normalized away.
- GUI construction/login and function-close log publication are bypassed. Evaluator uses an `XFScriptable` proxy with original TableOperator/Session methods. XF000 actually runs installed `execute/runScript/closeFunction`. `CoreFunction` replaces visibility and modal exception handlers; the latter retain the original rollback/error-close sequence. Therefore native exception **modal handlers themselves** are not independently executed. Empty-message `cancelWithMessage` and ordinary `RETURN_CODE99` execute the original methods directly. No windows were opened.
- Only the probe envelope gained an immutable snapshot pointer after capture. Result payload fingerprint is separately pinned. The old sixteen captures and their unknown historical commands were not rewritten.

### RV-O09-1111A-01 — resolved by fresh capture

The earlier capture at `59cfc307` normalized SQL `(1)`/`(2)` as if they were clocks. Producer `406261be` now admits only the exact two-space, line-end `HH:mm:ss.SSS` suffix from `XFUtility.java:158,2665–2675` and records raw function-log publications. A fresh Temurin run of both original versions replaced this JSON oracle and pinned snapshot/provenance/catalog hashes. The committed commit-case log keeps **both** `VALUES (1)` and `VALUES (2)`; the new Java-free regression reads those actual captured logs and exact raw publications. Historical Git data are not silently repaired or reused as the corrected oracle.

Normalization audit: the other DriverProbe replacements construct authored XML/AUTO_NUMBER input; substring/JSON escaping serialize declared inputs/outputs, not rewrite captured values. Producer UTF-8/CP932 normalization applies only to temporary compilation copies after strict decoding, preserves original bytes/hashes, and version elision occurs only in binary/source equality checks (stored versions remain). No other result-value replacement was found. The owner capture's close logs contain checkpoint messages only, so its older snapshot did not lose SQL literals.

## Compared projections and differences

Sources are pinned `XeadDriver/src/xeadDriver/`. Web assertions are in `packages/storage/src/application-o09-native-core.test.ts`, with structurally renamed Web-authored and native-export/import definitions from `tests/fixtures/o09-native-core.ts`.

| Input / original source | Captured and Web projection | Disposition |
| --- | --- | --- |
| Evaluator references, `XFTableEvaluator.java:441–633` | Insert CHECK/create, select/next, update CHECK/update: primary BR/AR and BC/BU reference-before/after order, actual reference value and all rows at each step; held primary/reference scripts never run | Match on both definition routes and both original versions |
| Native reference DELETE, `:640–679` | Native `delete(false)` checks, `delete(true)` deletes. Web does the opposite, with identical ordered reference phases when comparing opposite flags | Existing recorded specification difference: M1 CHECK never changes business rows; not a compatibility pass |
| Evaluator normal/rollback, `:580–633`; `Session.java:3289–3328` | Updated count, BU/AU order, field error, inside rows, commit/explicit-caller-rollback rows | Match. `cancel` here means **explicit transaction rollback**, not native window cancellation |
| Evaluator VARCHAR(60) overflow, `:1616–1625`; `XFTableOperator.java:630–648` | Native returns **-1** and empty field error; Web validates length and returns **0** with a field error. Both preserve rows and emit BU without AU | **Web bug O09-1111A-01a**, not D16 error wording |
| Loaded-counter conflict, `XFTableEvaluator.java:580–633` | Native stale update returns **0**; Web throws a catchable conflict exception. Both preserve the winning row/counter and BU-without-AU. Native retains a stale Evaluator across a second connection commit; Web retains a stale Evaluator across a second actual Evaluator write on the shared connection | **Web bug O09-1111A-01b**. Different competing-writer setup is explicit; no native process-race claim |
| XF000 unconfirmed/commit/rollback/normal99, `XF000.java:280–356,538–543,742–772,616–649` | Original close leaves ordinary pending rows to its caller; explicit commit retains the committed prefix after caller rollback; explicit rollback discards the prefix; script-written99 error-closes and rolls back. Web caller observes the same rows/code before its own explicit rollback, then the same durable rows | Match in the **nested caller context**. Web unresolved-root policy is not certified here |
| XF000 empty-message cancel and exception, `:571–624` | Original returns99; Web fails the enclosing caller without resuming it with a return map. Final DB rows and an earlier explicit commit agree | **Web bug O09-1111A-02**. Native modal presentation is injected as stated above; cancel and return-map observations are not waived by D16 |
| Numbering/control-counter modes, `Session.java:1980–2094`, `XFTableEvaluator.java:546–552,1631–1640` | Fresh replay of width/cycle/reset/rollback, signed overflow/check-character edges, AUTO_NUMBER CHECK/create/rollback, and Evaluator counters omitted/VERSION/*NONE. Complete case payloads equal historical cases, so existing actual expected-value readers are reused by the equality bridge | Existing matches/differences retained. **Negative check-character empty native return versus Web throw remains a Web return-value gap**, not D16. Native concurrency/missing-ID/malformed-control runs remain open |

No new production refusal or dependency was added. D16 allows clock/error-detail differences but does not authorize the return/control-flow differences above. No D12/D13/D14/ADR0006 waiver is needed for the matching projections.

## Evidence and remaining scope

The catalog now has **17 captures**, including **112 new raw pointers** (56 per original version, not 112 unique behaviors). Narrow worker aggregation of freshly executed reader files reports the new capture as **82 matching / 28 differing / 2 unread**, with **zero provenance errors**. The two unread pointers are `/binary/clear/sqlAfterClear` and `/pinned/clear/sqlAfterClear`: existing clear comparison asserts the retained-condition selected count, not exact generated SQL. No raw field is hidden to obtain a green report.

The six new reader scopes are three `match` and three `diff`; passing unit reproductions of differences remain `diff` in the catalog. Existing numbering/delete differences contribute to the raw differing count. `.scratch/o09-native/checkpoint-report.json` is only a narrow worker report: other catalog readers remain unread in this run, and `ledgerAcceptanceComplete=false`. It is not a gate or independent review.

G00.2 still needs the remaining screen owners/references/AS; G00.3 still needs their outcomes and root-policy disposition. Native numbering concurrency, grouped XF110, PDF/graphics/XLSX and the six pending definition audits remain explicit in the task. X2/X3 are not used to park dedicated-definition engineering. Product execution and all ordinary tests remain Java-free.
