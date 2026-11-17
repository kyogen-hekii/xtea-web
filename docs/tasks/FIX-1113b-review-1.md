# FIX-1113b — review round1 corrections

Target baseline:42d510ce. Implementation:aef2bace. Resumed2026-11-18 after provider limit; worker deadline06:30. Main fd8bcc41 was read only (ADR 0009 copied byte-for-byte); no main merge. Findings RV-FIX-1113b-1111A-01–04. No recursive delegation, worker gate, Java execution/recapture, dependency installation, deployment, push or capability promotion.

## Change → direct consumer → selected evidence (before focused selection)

| Change | Direct consumers / existing operations at risk | Selected tests |
|---|---|---|
|01 Six recorded D16 forms gain host-only terminal provenance | Session annual/monthly/tax and scalar user-description; synchronous RuleExecution and async/dynamic ScriptExecution catch/commit paths, checkpoint/output ownership | new review suite: all six forms × both routes × direct/dynamic catch/commit, actual earlier pending write, unchanged SQL/history/version/output, retained Session memory; existing rule/native-owner/report terminal and O09 scalar suites |
|02 Select actual rate row without requiring unused rate columns | Annual middle first then requested buy/sell, monthly previous-value retention and annual fallback; missing metadata keys versus missing/invalid selected values stay distinct | new review suite: missing S/B/M for annual/monthly on both routes; existing session lookups/rates/scalars and O09 captured readers |
|03 Native same-separator parsing and dash-search precedence | Public Session.formatDate only, not DATE persistence or InputDialog DATE getters; ordinary normalized/compact/trailing-time projections remain valid; ADR 0009 / D18(a) today substitutions now stay empty, not refused | new review suite: both mixed spellings plus slash date with later dash; existing date-format/session scalar and model edit-code guards |
|04 Empty LISTBOX retained prompt PUT | Host inputPromptParameters before child invocation; existing retained input wait/draft/SQL, error publication, identical reply replay, restore, dialog/run cancellation | new review suite: real InputDialog→prompter PUT with empty LISTBOX on both routes, retained owner DB observation, observer SQL/audit/version invariance, child marker absent; model input-field/input-prompt and existing input-dialog/review suites |

## Source and implementation

01 uses `terminalHostError`'s WeakSet marker, not a guest-manufacturable name/message. Existing RuleExecution/ScriptExecution remember/guard/checkpoint machinery owns propagation. No SQL/audit/version/output or Session-memory safeguard is relaxed. 02 follows Session.java:2253–2320: original SELECT * reads M, then the requested B/S only. Missing selected value returns the last assigned M and does not invent a monthly annual fallback. 03 follows XFUtility.java:2483–2529: dash search first, otherwise slash, otherwise eight-digit date; same second separator is required. ADR 0009 / D18(a) now requires an empty result (no guessed today and no refusal) for undefined/year0/unparsed dates. Null's independently captured exception remains distinct. 04 changes no product prompt handling unless the new regression demonstrates a defect; XFInputDialogField.java:428–467 catches getter failure and keeps the input dialog.

## Resume decisions and triage

Read main's complete ADR 0009 (2026-11-18).14/D19(a),21's today substitutions/D18(a),23/ZEROFILL/D18(a) now have ordinary Web-value assertions, independent native-value checks and explicit matrix `difference` strings referencing the ADR; none becomes a native match. Web resource budgets remain unchanged.02/07 belong to other owners and are not reclassified here.

The interrupted initial run's four failures were mid-wait publication expectations, not prompt defects: live execution Session attributes are retained, but a separate activeApplication request does not publish retained-wait memory. Corrected the test to independently check live memory and unchanged public publication; final cancel still publishes the executed memory effects. No product code or assertion on SQL/audit/version/draft/error/child/restore/cancel was relaxed.

Additional impact: cached Internal Script ordinary controls plus dedicated14 completion/COUNT2/RETRIED assertions; public formatDate null/undefined/mixed/zero-year/normalized/unsupported-code consumers; initial/accept/Close ZEROFILL getters. Selected direct suites cover these and existing prompt/terminal consumers; every application-o09 reader runs once at the end, followed by tsc and vp check once each. No complete storage/server, browser suite, build or gate is authorized in this resumed turn. Native capture/probe/input bytes stay immutable.

## Disposition

| Finding | Final disposition |
|---|---|
| RV-01 | Fixed: all six recorded D16 forms carry trusted terminal provenance.24 async direct/dynamic +12 synchronous route cases prove no caught refusal/commit can hide the diagnostic or persist earlier SQL/history/version/output; executed Session memory survives. |
| RV-02 | Fixed: original SELECT * and M→requested B/S assignment order. Missing unused S preserves buy rate; missing selected B preserves prior M; missing M stops before the selected column. Six both-route regressions plus existing rate cases pass. |
| RV-03 /21 | Fixed under the new decision: same-separator/dash-first parser; undefined/year0/unparsed dates return empty, not today or refusal. Shared guest adapter normalizes only absent formatDate dates before JSON can collapse undefined to null; actual null remains independently refused.14 date/bridge regressions cover both routes and both runtime adapters. |
| RV-04 | Fixed by real retained-prompt evidence, no product handler change needed. Four both-route/dialog-or-run-cancel cases prove child never starts, visible error, retained draft/wait/pending SQL, unchanged observer SQL/audit/version/output, restore/identical replay/cancel, and live versus published Session-memory distinction. |
|14 / D19(a)| Ordinary Web completion/COUNT2/RETRIED assertions; native StackOverflowError independently checked. Deliberate ADR0009 `diff`, no resource-budget change. |
|23 / D18(a)| Ordinary Web0012 assertions at initial/accept/Close; native0000 independently checked. Deliberate ADR0009 `diff`. |

No unresolved engineering blocker in this bounded task. Broader source/GUI/physical-column compatibility and capability promotion are not claimed.

## Verification (implementation self-checks, not independent review)

Evidence: `.scratch/fix-1113b/review1/evidence.json` (raw report SHA256, exact arguments/exits/times, source/capture invariance and provenance); raw reports share that directory.

- `resume-focused`:10 files/186 passed; includes56 review regressions before explicit bridge additions. `resume-related`:8 files/159 passed. The requested nonexistent `application-session-lookups.test.ts` path was ignored by Vitest and is not counted; actual session/rate/offset consumers are named in the reports.
- **One end invocation** selected every28 `application-o09-*.test.ts` plus the model matrix suite:29 files/998 statuses,996 passed/two failed. Both failures exposed JSON turning undefined dates into null at the guest bridge. Diagnosis preceded the bounded correction/rerun; the original failed report remains intact.
- `bridge-repair`: six complete affected/guard files, **492/492 passed**, including all343 scalar-reader cases, all60 review cases, synchronous RuleExecution and async ScriptExecution, date formats and matrix guards. No second all-O09 invocation was run.
- Case-identity reconciliation: **940 passing statuses /28 O09 files**, **1,303 distinct passing statuses /47 complete files**, zero remaining failed/skipped identities. This is mixed end/repair evidence, **not one green all-O09 invocation**, native parity, full storage/server verification or gate-cache/integration evidence. The shared formatDate adapter is the sole production change after the end-run snapshot; its direct consumers and complete scalar reader were rerun.
- After repair, **`npx --no-install tsc --noEmit` once: pass**; **`npx --no-install vp check` once: pass**, zero errors/six existing warnings. Logs: `tsc.log`, `check.log`, UTF-8 transcriptions. No source/test edits after these checks.
- Matrix inspection: no errors. All34 capture hashes/registry equal42d510ce; probe/input/artifact bytes are unchanged. Seven scoped comparisons now record ordinary ADR0009 deliberate differences. The copied ADR exactly matches main fd8bcc41; no main merge.
- No gate, browser suite, build, download, timeout/budget widening, deployment, push, ledger promotion or independent review performed. Reviewer must inspect the final correction commits against42d510ce.
