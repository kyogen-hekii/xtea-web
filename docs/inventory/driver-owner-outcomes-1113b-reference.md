# W03: root/nested XF000 and original owner handlers

2026-11-13, base `9def6531` (RTF/FIX-1113a integrated). **Bounded W03 checkpoint, not complete W03 or whole-screen/GUI certification.** No product code, capability promotion, gate or independent review.

## Producer / presentation boundary

Final producer `9b8686fd`; prior producer commits record constructor dependency, actual nested dispatch, record BU phase and shared explicit-column SQL triage. Approved **Temurin8u512-b09**, not original Oracle runtime. Driver distribution1.3.36/source1.3.34 JAR/source/runtime hashes, argv, unchanged originals and compiler inputs are in the JSON envelope.

- Primary snapshot `bf116459aa908c29675b6b7ac48fea3331a3a36d6c023e80654987140aea30a4.java`.
- Owner companion `6a7fa373aab76f10780a264cb0ab313e83f6f22c13ae3f8a6dd6b3eed2857b52.java`.
- Notification agent `d079d3f739cd8e464d6191f4c8c3b63f1f8aac59e782931204e0058a13256ca8.java`.
- All snapshots are under `tests/fixtures/reference-probe/`. Unchanged SQL/Interactive compiler companions are also pinned. The actual agent JAR bytes/base64/hash and JVM `-javaagent` argv are retained; ordinary tests remain Java-free.

```text
node --import tsx tools/verify-driver-reference.ts .scratch/o09-native/lab ../.orchestration/sources/XeadDriver .scratch/o09-native/w03-owner-outcomes.json --owner-outcomes --java-home=C:/Users/minnie/Documents/obsidian/jobsidilife/09_Captures/hirokaji/worktrees/xtea-web/.orchestration/tools/jdk8/jdk8u512-b09
```

The research agent transforms **only** `javax.swing.JOptionPane.showMessageDialog(Component,Object,String,int,Icon):void` in memory, counts notifications and retains every calling stack, then acknowledges the notification. It does not transform any Driver class, confirmation/option method, SQL, handler, rollback or close. An ordinary notification control must run. This is a declared presentation surrogate, **not real GUI dismissal/focus/rendering evidence**. It allows the actual installed exception handlers to run to completion, unlike the old CoreFunction handler override or F02's manually invoked close sequence. Original JAR/source/JDK files on disk are unchanged.

## Finite native inputs

- **32 function cases:** root/direct execute versus actual nested XF000 call/child execute, each with pending or explicitly committed prefix, and unresolved / committed / commit-tail / rollback-tail / real script error / real duplicate-key SQL failure / empty cancel / returned99. Complete rows, pending rows, update counter, actual maps and nested `CALLER_AFTER` / `CALLER_INSIDE` are recorded. Root means direct XF000.execute without a function caller; **actual Session/menu admission and desktop root cleanup are not executed**. Source `XF000:280–357,471–505,571–649,744–789` / Session execute dispatch distinguishes this method boundary from any menu policy. Native research cleanup rollback occurs only after the inside observation; it is not an implicit native root discard.
- **20 direct screen-handler cases:** XF100/XF110/XF200/XF300/XF310 × actual Nashorn ScriptException / real Derby duplicate-key SQLException × pending/checkpoint prefix. Original public handlers are invoked, with reflected declaring-class checks and actual notification stacks. They themselves run original rollback/error-close/log methods; the harness never substitutes that reducer. An actual original XF000 caller receives the99 map and executes its next statement. **Supplying the error at the handler entry does not certify automatic upstream read/write catches, event/admission or whole execute paths.**
- **Six actual XF200 entry cases:** real primary/field constructors, bindings and generated SQL; `fetchTableRecord` read-script catch, BU `fetchReferTableRecords` catch reached from `doButtonActionUpdate`, and a real generated UPDATE0 after a same-session counter mutation. Write rules are guarded by submitted `saved`, so initial BU is admissible. Native catches/error branches—not manual close—reach original handlers. Script-write failure also reaches the subsequent original UPDATE0 branch: both notification stacks are retained, not flattened into one. Actual XF000 caller continuation and full checkpoint data are measured.

The single data row begins LABEL=`before`, counter0. Prefix publishes LABEL=`prefix`, counter1 and pendingID7 only when explicitly committed. Tail produces LABEL=`tail`, counter2/pendingID8; late work addsID9/counter increment. Labels and IDs are fixture content, never production dispatch selectors. Integer normalization uses exact BigInt text for declared small integer observations, not lossy Number conversion of decimal data or a D12 value waiver.

## Public Web consumers / findings

`o09-owner-outcomes.ts` consumes captured schema/scripts/guarded rules and runs both authored and imported saved/applied definitions through generic production APIs. Explicit Web-only public observer dialogs prove the same pre-close or pre-dispatch rows/maps, independently of desired-native alarms. They are not native GUI evidence. Final complete physical row/counter/pending snapshots and actual body/error diagnostics guard setup before inverted assertions. Only `RETURN_MESSAGE` diagnostic text is excluded from business-map comparison; codes, continuation, counts and data are not waived.

| Finding | Native observation | Web observation |
| --- | --- | --- |
| **O09-1113B-25** | Direct root execute returns its00/99 result map; normal unresolved writes remain pending until explicit research cleanup | Root unresolved/cancel/exception finalization fails without that native result map; explicit returned99 and committed roots are separate ordinary controls |
| **O09-1113B-26** | Actual TableOperator duplicate-key write returns `-1`; script/caller continue, pending rows/counters remain until caller rollback | SQL error throws/fails or returns99, body-after/result count is lost, pending work is rolled back |
| **O09-1113B-27** | Original non-XF100 handlers and actual XF200 read/write error branches return99; actual caller continues and observes its last checkpoint | Non-XF100 read/SAVE/stale failure aborts the whole caller without that map/continuation; final checkpoint data still agrees |

Separate ordinary controls and desired-native `test.fails` retain these as differences pending coordinator disposition. Stronger Web root/refusal/recovery policy is not automatically a D16 waiver. Actual XF100 read failure/caller99 and nested XF000 cancellation/exception/returned99 controls remain ordinary matches. Root99 produced by a returned map is distinct from a raised exception or cancellation.

## Still unmeasured / not silently removed

- Automatic native XF100/XF110/XF300/XF310 read/write exception/cancel/returned99 admission/catch paths beyond the named direct handlers; XF110_SubList and XF310 writes need their own native entry evidence. Read-only owners have no invented generic save operation.
- Actual XF200 complete execute/modal admission, other cancel/returned99 phases and full GUI event flow, despite the measured real read/BU/update-error entries.
- Actual Session/menu root lifecycle, notification GUI rendering/dismissal/focus, user choices/confirmation and recovery after a real OS-window interaction. Only these named GUI observations require authorized GUI procedure; remaining method/entry work is engineering, not a Java/X3 hold.
- Report owners XF290/XF390, broader W02 events/DELETE/tab reentry, physical numeric W12 residuals and other audit slices are not completed here.

Exact self-check counts and limited verdicts are in `docs/tasks/O09.md` / `.scratch/o09-native/w03-summary.json`. Historical unknown commands remain unknown and global compatibility remains false.
