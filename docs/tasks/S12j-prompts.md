# S12j — prompt exchange on the merged host

Target `aaaec071`, the merge of S12i prompt and records changes. Neither failure group from the old base reproduced on this tip. The merged S12i fix already uses the actual child fault at the prompt boundary, excludes the fault's unreceipted PDF, and preserves only the receipt-backed prefix on shared rewind. No product, test, or oracle changes were needed. This is focused verification, not a gate.

| Concern | Direct consumer and evidence |
| --- | --- |
| Recoverable report fault and enclosing XF200 cancel | RV-R28-06, both report types and receipt variants; switched and legacy rollback cases in `application-report-prompt.test.ts` |
| Recoverable report diagnostics without losing XF110 edit drafts | XF290/XF390 batch-field and cell prompt cases; normal-99 and report argument/error-return units |
| Merged Session setup and ownership behavior | Full `prompt-exchange`, `prompt-list`, `rule-events`, `record-continuation`; sub-DB list, Session workspace and transaction coordinator units |

## Results

Fresh `npm run build` passed with 302 files verified by extraction. Both Edge runs used the configured host on port 4444, `--workers=1 --retries=0`, and an exclusive `pw-slot-1` claim released after each run. No temporary scope guard hits.

| Full Edge spec | Passed |
| --- | ---: |
| `prompt-exchange.spec.ts` | 35/35 |
| `prompt-list.spec.ts` | 7/7 |
| `rule-events.spec.ts` | 7/7 |
| `record-continuation.spec.ts` | 23/23 |

The first run includes all four XF290/XF390 RV-R28-06 receipt variants and all four XF110 report field/cell variants, with no assertion changes. **72/72** Edge cases passed, with no skips or retries.

Direct units: **647/647** across `application-report-prompt` (123), `application-report-argument-contracts` (293), `application-report-error-return` (154), `application-subdb-list` (4), `sqlite-session-workspace` (51), and `application-transaction-coordinator` (22). `npm run check` passed (0 errors, 19 warnings). No full suite or gate ran.

Raw evidence: `.orchestration/s12j-prompts/{build.log,exchange.json,companions.json,units.json,check.log}`.
