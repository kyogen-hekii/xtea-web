# W18 bounded operational baselines (1113B)

Capture `driver-operational-outcomes-1113b-reference.json`, profile `--operational-outcomes`, producer `603a21fc`. Coordinator-installed **Temurin8u512-b09** only; exact argv/source/JAR/input/runtime hashes and immutable snapshots retained. Installed **Editor1.3.36 on both Driver classpaths**, not pinned Editor execution. Original Session executes against each actual Driver version. No user DB/files/network/desktop, product changes or capability promotion.

## Actual definition-only BackupFolder branch

Six inputs: actual authored/imported E05 before/edited XML × approved, declined, failed destination (owned regular file instead of directory). Original Editor load/parser initializes saved DOM; original `saveFileWithCurrentFileName` executes BackupFolder choice/one-shot flag/order/serialization, with actual old XML backup or no copy, then writes edited XML. Second save observes false backup flag/unchanged backup names. Actual saved XML is reloaded through the original parser prefix.

Original `Editor.java:2809–2810` catches a headless layout-constructor failure, notifies, then exits. A notification acknowledgment would allow real `System.exit(0)` and destroy the research parent. **Do not intercept that business exit or fabricate activation.** Load prefixes therefore execute in separately owned JVMs using the existing **choices-only** JDK presentation mode: notification remains original and yields actual HeadlessException before exit; parsed DOM, system node and saved DOM are captured, activation remains false. Parent save actor uses constructor-supplied DOM reconstructed from that actual saved-DOM prefix and the exact Web edited XML. This is **not same-owner native load→edit→save/GUI admission**. Reload again runs in its own actual parser-prefix JVM. Every child command/Java executable hash/exit/reap is captured.

Only generic named JDK option0/1 and notification overloads are acknowledged for save; no Editor/Driver class/reducer transformation. Approved save creates one old-definition backup. Decline saves edited XML without backup. Failed folder emits original error notification, then saves edited XML; real dismissal/GUI recovery is not certified. All are **definition-only**, not native whole business DB/assets/history backup.

Genuine Web consumers run the same real E05 definitions and edit through ProjectStore. Approved projection additionally takes a real whole-project snapshot **before** the edit and restores into another root; full restored semantic definition equals original old-definition backup, and current saved definition equals original edited/reload XML. This compares **definition meaning**, not native automatic BackupFolder versus Web archive/staging implementation. Decline/failure projections compare saved-definition meaning only; native prompt/failed-folder flags remain original-only context, not Web backup cancellation/failure equality.

## Actual disk Derby abrupt-exit baseline

Three owned JVM cases: normal explicit rollback after committed prefix, abrupt `Runtime.halt(23)` after committed prefix/pending tail, abrupt no-prefix control. Actual **original Session.commit/rollback** run over disk Derby. Parent genuinely reopens after child exit, reads committed-only keys, then writes/reads `after-crash`. Complete native results: normal/abrupt preserve only `committed`; no-prefix preserves none; all accept fresh write. Exact installed-JDK child argv/hash retained; timeout fails closed and forcibly stops only the owned child.

This is **public Session/JDBC durability baseline**, not the whole original XF000/menu/window/process script workload, OS-kill identity, power-loss guarantee or Web session/journal/version protocol. Existing exact Web interrupted-owner and actual process-kill selectors genuinely read native committed-key results, while retaining their independent request/foreign/stale/reopen/fresh-write assertions. Native no-prefix remains an explicitly original-only control, unread as Web parity.

## Verification

Final371passed statuses/20complete relevant suites, no failed/skipped/inverted statuses. `.scratch/o09-native/w18-units-final.json`, `w18-summary.json`:eight scoped projection matches;20 raw pointers16match/4unread, zero fresh provenance errors. Catalog41captures/4,357pointers/global compatibility false. tsc/full vp check pass (six upstream warnings). All11 committed source/input snapshots and capture/agent/reader hashes verified. Not gate or independent review.

## Reconciliation and remaining work

`o09-operational-counterparts.{json,md}` records **all44 W18 NFCK slots** for eleven assigned items, exact frozen selectors, reviewed sources, partial native baselines, stronger/new Web contracts and concrete pending work. Whole-project manifest/staging, publication revisions, owned runner-tree cleanup and distribution-verifier mechanics are not native counterparts. Native binary/list exact workload, semantic key/settings/alert actions and two complete synthetic-app journeys remain engineering; modern UI/X3/X4/D9 do not waive them.

No new finding or ADR0009 proposal: these baselines do not prove original lost/invented business values or JVM resource failure. Existing findings25–28 and FIX-1113c ownership unchanged. Initial duplicate helper compile error and missing-output fatal-Editor-exit runs are unregistered triage, not evidence; qualified capture follows structural child isolation, not a business exit override.
