# Driver owner/numbering capture — 1111a checkpoint 2

2026-11-12. [Raw data](driver-owners-1111a-reference.json), [catalog](o09-comparisons.json), [task/impact/cases](../tasks/O09.md). Dedicated temporary definitions/Derby only; product and ordinary tests stay Java-free.

## Provenance and limits

- **Temurin 8u512-b09**, not Oracle1.8.0_45. Exact argv, JVM/compiler argv, release/executable/JAR/source hashes and unchanged-artifact checks are in the capture. Same read-only installer and extraction/lab paths as [checkpoint1](driver-core-1111a-reference.md); no additional installation/download/environment changes.
- Probe revision `d701ef5f47b674411afb780f158d09ef46fd72d5`; immutable [snapshot](../../tests/fixtures/reference-probe/2cfff847041303e1e105c6f4d4be05a92cb69c6e54f05780196252d15554b02e.java). Actual distribution1.3.36 and compiled pinned1.3.34 behavior payloads agree, excluding version labels and normalized function-log clock suffixes. No original application DB or desktop window was opened.
- Replay (actual invocation remains argv JSON, not inferred from this recipe):

```powershell
node --import tsx tools/verify-driver-reference.ts .scratch/o09-native/lab ../.orchestration/sources/XeadDriver .scratch/o09-native/owners-summary-final.json --owners "--java-home=C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/.orchestration/tools/jdk8/jdk8u512-b09"
```

- Screen **close methods**, not complete screen execute/GUI, run natively. Only visibility, message-component routing and close-log publication are replaced. Initial return codes come from actual execute entry: XF100:318/XF300:424 use00; XF110:308/XF200 EDIT:352,385/XF310:354 use21. `error-close` explicitly calls original rollback then original terminal method; modal exception handlers are **not** captured. `cancel` means original `cancelWithMessage('')` followed by close, never browser whole-run abort.
- XF200 uses actual fetch/reference/check/update/insert control flow and native PrimaryTable script matching/evaluation/Hold. Authored primary/reference/write SQL, successful key validation and empty field components are injected. Thus this measures phase/action order and the specified SQL data effects, **not** native SQL generation, field binding or field validation. DELETE confirmation/AD is not captured; Web BD-prefix assertions label AD/DELETE as Web-only.
- XF300 uses the actual detail listing loop and header AR/AS dispatch, including zero rows. Detail/reference SQL, empty column/filter components and presentation row-clear are injected. No header fetch, field values, sorting, tab reentry or GUI equivalence claim.
- Numbering uses actual Session methods and independent JDBC connections. For one deterministic allowed interleaving, a proxy pauses only **after each real SELECT ResultSet closes** and before either original method can attempt UPDATE. SQL, results and the installed numbering algorithm are unchanged. This establishes an allowed race, not its frequency under natural load.

## Projections

Pointers below use `/binary/`; corresponding `/pinned/` pointers are registered separately. Web/imported routes use `tests/fixtures/o09-native-owners.ts` and the native-owner/numbering storage unit files. The old core capture and its snapshot remain unchanged.

| Capture inputs / source | Comparison / disposition |
| --- | --- |
| `/ownerCloses/0–29`, five owners × unconfirmed/commit/rollback/cancel/normal99/error-close; XF100:815–867, XF110:747–800, XF200:876–972, XF300:1148–1257, XF310:1047–1161 | Read-only XF100/XF300 close commits pending caller work unless99. XF110/XF200/XF310 ordinary close does not. Explicit commit preserves its prefix; rollback discards it. Web tests use the same shared transaction, applying explicit pre-child checkpoints in the caller; these do not certify read-script API availability. Twenty-seven case projections match; three differ below. |
| `/recordPhases/0–9`; XF200:1185–1221,1325–1389,4436–4456 | Found/missing optional reference BR/AR and BC/BU/BD prefixes, held rules, successful update→AU and insert→AC order match. Web read uses INQ to avoid EDIT entry's separate BU check. Native field validation remains injected/empty, not certified by a zero error count. |
| `/xf300Summary/0–3`; XF300:1543–1720,7620–7637,8600–8614 | Zero rows emit only header AR/AS; two rows emit per-row BR/AR/ordered reference phases and then one header AR/AS. Missing references omit AR(alias), held rules never run. Actual Web `applicationDetail` row counts and exact traces match. |
| `/numberConcurrency/0,2`; Session:1980–2094 | Serial returns/control counters match. Explicit reset41 survives business rollback; next P41 advances to42 independently. Cancellation here is explicit caller rollback, not a native Cancel button. |

## Differences for coordinator disposition

| Finding / exact pointer | Original / Web / classification |
| --- | --- |
| **O09-1111A-03**, `/numberConcurrency/1` | Two original Sessions read counter7: both return **T007**, final current8/counter1 because the losing guarded UPDATE count is ignored (`Session.java:1995–2003`). Two actual Web fixture-owned Node processes return **T007/T008**, current9/counter2. **ADR0004 atomic-reservation safety adaptation**, not D16 and not a native match. Coordinator disposition (2026-11-12): approved specification difference under ADR0004; preserve Web uniqueness and retain `diff`, never reproduce the original race. |
| **O09-1111A-04**, `/numberConcurrency/3` | Missing ID: native empty string, Web catchable exception; all control rows unchanged. Native attempted message raises HeadlessException inside its own catch, with no window; the default empty API return is observed. **Web return-value bug**, not an error-wording waiver. |
| **O09-1111A-05**, `/ownerCloses/3` (XF100), `/ownerCloses/21` (XF300) | Native empty-message cancel **then close** returns01 and commits row1. Web `cancelWithMessage('')` during BR hits undefined `dispose`: XF100 query throws and leaves the caller waiting; XF300 fails the caller. No normal inside-row return is produced. Forced store cleanup later discards row1; that forced abort is explicitly **not** compared as a normal native close. **Web lifetime/control-flow bug**; no production fix here. |
| **O09-1111A-06**, `/ownerCloses/5` | Native XF100 rollback/error-close returns99 with no pending rows. Web XF100 BR script rejects `instance.rollback()` as unsupported and leaves the caller waiting. Forced cleanup is not successful error-close equivalence. **Web standard API/termination bug**, not D16 engine-internal behavior. |

Every difference remains `diff` even though its unit reproduction passes. Runtime fix workers own the earlier01a/01b/02/negative-check-character findings; they were not repaired here. Fix integration must reconcile affected known-difference assertions/catalog hashes rather than leave an obsolete expected mismatch.

## Evidence / remaining

New capture: **96 raw pointers**, 48 scopes, **86 match / 10 diff / 0 unread** in the narrow fresh-reader aggregation; zero inventory/provenance errors. Counts repeat both versions and do not mean96 unique behaviors or full-case/feature equivalence. There are five differing scopes (two share finding05). `.scratch/o09-native/owners-checkpoint-report.json` is worker evidence, not a gate or independent review; unexecuted unrelated readers remain unread and ledger acceptance stays false.

Still open: full XF100/XF110/XF310 event loops and references, XF300 header read/other tabs, actual exception UI handlers, XF310 CRUD/AS outcomes, remaining malformed numbering returns, XF110 grouping/precision/successors and PDF/graphics/XLSX. X2/X3 remain separate external-copy holds, not reasons to park these dedicated-definition cases.
