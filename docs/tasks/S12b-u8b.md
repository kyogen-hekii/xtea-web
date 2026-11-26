# S12b U8b — report and output parity

Base `6917cc7a`; the host switch stays opt-in.

| Change / investigation | Consumer and risk | Evidence |
| --- | --- | --- |
| Report header/detail catches and live Map codes | XF290/XF390 roots and nested calls; preserve native 00/01/99, exact child Map, pending vs committed effects | `argument-contracts.spec.ts` report families; `application-report-error-return.test.ts`, `application-header-detail-report-events.test.ts` |
| Report output publication and replay | Run output metadata plus downloadable bytes after reload/reply; no checkpoint on Map99 | Browser output byte/count/replay oracles; `runtime-presentation-endpoints.test.ts`; `auth-evidence.test.ts` report transport controls |
| Classify first failures at mixed-owner boundaries | Retained record/list/SubList/action or header DELETE remains U9; do not fix or count through that boundary | Exact unresolved selectors from U4b browser results mapped to original CSV physical line numbers |

## Driver parity

- Pinned `XF290.java:139–159,315–352,634–713` and `XF390.java:179–205,493–532,1182–1219` separate `isClosing` from `RETURN_CODE`. A read helper catches the rule fault, rewinds, and returns a live string-99 Map. That setter does not set `isClosing`, so the outer report still emits a renderable PDF and does not commit. Explicit header cancellation sets 01 and `isClosing`, so it emits nothing. Numeric zero and Long 99 are not the string 99. `XF290.java:424` and `XF390.java:596` assign `FILE_NAME`; the Web adds an `OUTPUT_ID` for the actual bytes. Instance adoption and Session no-adoption do not revoke already emitted output.
- `XF390.java:835–1056` catches detail faults per block. The switched oracle checks the surviving header PDF and absence of the faulting block's row text, not absence of the whole PDF. Fatal rendering (the missing-font case) still emits nothing and retains Map99 and a diagnostic. The browser checks the switched `errorDiagnostics` channel, distinct from authored process logs and `RETURN_MESSAGE`.
- `XF000.java:349–357,579–627` and the report catches above distinguish ordinary caught Map99 from a terminal malformed Map. Split the borrowed slot diagnostic by the invalid slot, and preflight the report's owned return Map before inserting `OUTPUT_ID`. Neither path reads a guest accessor or repairs invalid Maps. Existing terminal/no-output/no-extra-commit assertions still apply. RV01 additionally checks SQL receipt while held and Session-attribute publication on retirement, rather than using the older waiting-state snapshot as the post-retirement baseline.

## CSV disposition and verification

- **67/67 report rows verified ON**: 52, 54, 59, 63–64, 69, 74, 78–81, 84, 86, 91, 95–96, 101, 106, 110–111, 114, 125, 129–130, 144, 148–151, 154, 156, 161, 165–166, 171, 176, 180–181, 184, 195, 199–200, 214, 218–241. Row 150 already passed on the U8 composition; the other 66 passed after U8b changes. Physical lines include the CSV header.
- **U9, 67 outside U8b**: 242–285 header DELETE; 307, 309–311, 313–331 retained record/list/SubList/aggregate and their Map actions. None of the 67 selected report rows stopped at a retained action or header DELETE. Do not infer a verdict on U9's rows from this run.
- No assigned unit CSV rows (stages 1–2 not applicable). **Stage 3 OFF:** 596 passed in five files: report-error-return, header-detail-report-events, runtime-presentation-endpoints (208 combined), report-argument-contracts (293), auth-evidence (95). An initial combined command timed out without a verdict; its split runs completed.
- **Stage 4 ON**, build before each run, `--workers=1`: baseline 1 pass / 66 fail, corrected 61 pass / 6 fail, and final RV01/invalid-Map follow-up 16 pass / 0 fail (includes 10 repeated passes). Zero recorded guard hits in the browser runs. Raw results: `.scratch/u8b-{base,fixed,rv01}.json`.
- Legacy OFF browser expectations are unchanged. No public switch, forced override, gate, or whole-suite run.
