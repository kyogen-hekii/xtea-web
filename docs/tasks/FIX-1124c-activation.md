# FIX-1124c — minimal public statement activation

Source: `XFTableOperator.java:628–708`, `XFTableEvaluator.java:546–639,778–812`; scope: user decision of 2026-11-25. Activate the accepted 1b–1c2 statement outcome on existing runtime connections, not the owner-close policy or a new execution route.

| Change | Public consumers | Impact evidence |
| --- | --- | --- |
| Select the typed contract and isolated DECIMAL→REAL lowering; execute replacement SQL by effective DML and count only returned rows | XF000 and RuleExecution raw/verified TableOperator, including retained replies | `application-table-operator{,-write,-origin,-write-review}.test.ts`, `application-operator-refusal.test.ts`, `application-frame-transactions.test.ts`, `application-aggregate-numbering-delete.test.ts`, `table-operator-reads.spec.ts` |
| Existing process log, otherwise a best-effort existing host-feedback message | Retained runs/child logs; direct lists, records, LoginScript and retained direct aggregate frames | `runtime-direct-presentation.test.ts`, `legacy-auth-compat.test.ts`, `host-feedback.test.ts`; retained reply and standalone record HTTP tests in `table-operator-reads.spec.ts` |
| Mapped generated DML returns −1 without an after-event or Evaluator-wide rollback | Scripted Evaluator in either VM; leave checkOnly and normal exception paths unchanged | `application-table-evaluator.test.ts`, `application-subdb-evaluator.test.ts`, `table-evaluator.spec.ts` |

## Changed expectations

- `application-aggregate-numbering-delete.test.ts` (RV-02/RV-03): the proved scalar-cardinality SELECT changes from terminal to −1 with a process-log entry and the prior write committed. The unsupported UPDATE/DELETE forms still fail and roll back.
- `application-table-operator-write.test.ts`: isolated DECIMAL→REAL changes from a caught refusal to count `1` and the binary32-rounded stored value. Registered D16 and quota controls still fail. A proved raw write cast rejection constructs normally and returns −1 only at execute.
- `table-operator-reads.spec.ts`: previously silent business −1 and new Derby-invalid −1 produce sanitized diagnostics. A later tuple rejection rolls back its earlier tuple and statement metadata; A/B commit, a replacement DELETE takes effect on its actual target, and repeated reply does not add a diagnostic. Positive D16, the audit-write fault, malformed construction, plain WITH and authorization are controls.
- `table-evaluator.spec.ts`: a real generated unique-constraint rejection returns −1, skips AC, and lets the caller commit both the before-rule write and a later write. Ordinary validation and rule exceptions keep their prior paths.

## Verification

The 17-file impact run (`--maxWorkers=2`) had 768 passes, two expected failures and the one changed scalar-cardinality expectation. The six-case RV-02/RV-03 group passed after that expectation was updated (769 distinct passes across the two runs). Both changed Playwright specs passed, 10 tests at `--workers=1`. Build, `npm run check` (12 existing warnings), and `git diff --check` passed.

## Not included

The original design's broader early-gate work is deferred: durable paged diagnostic/history and cursor views, scope/Session generation and ack/retirement, storage segment rollover, separate notice capacity and overflow, exhaustive route and cancel/drain coverage, and surviving-effect accounting for CHECK/list publication. Generated Evaluator SELECT/first-fetch is separate from this DML switch. Owner/root/list/Session lifecycle, borrowed owner-close bindings and stage 12 stay private. FIX-1122a turn 5–6 lowering is owned by U6 and plugs into the same positively classified outcome.
