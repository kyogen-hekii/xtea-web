# R24 — integration browser synchronization correction

Implementation self-check only. Investigated the full-gate failure at integration squash `23f5448dfdd5` (same tree as task candidate `c4e8bdfb14caba331c2f4d2a8ee4d8078b91377f`). Original evidence remains read-only under `../integration/r24-xf390/.scratch/gate/23f5448dfdd5.log` and its `test-results/header-detail-native-defin-a57ad-d-and-retain-parent-context/` trace/screenshot/context.

## Finding

This is an existing browser-test synchronization race, not an XF390 report regression. `App.tsx` updates the React route on `hashchange`; the link click can finish before that render. `ApplicationStudio.tsx` retains Runner and Editor in separate `hidden` panes, and both render a function button named `プロジェクトの詳細 PLAN_INQUIRY XF300`. An immediate unscoped role locator can therefore acquire the still-visible Runner button; the subsequent route render hides, but does not detach, that node. Playwright then waits on the wrong retained node instead of acquiring the now-visible Editor button.

The original test, fixture and relevant `App.tsx`/`ApplicationStudio.tsx`/`ApplicationRunner.tsx` paths have no diff between main and the candidate. This fixture uses XF100/XF200/XF300/XF310, not XF290/XF390. No baseline execution or unrelated production change is claimed.

## Reproduction and correction

- Repeated the unmodified failing scenario on the task candidate with supported Node 24.19.0, Edge and isolated port **59429**. It reproduced the integration timeout at line220. Evidence: `.orchestration/r24-header-detail-repro.log` and matching trace directories; command: `npm run test:e2e -- tests/e2e/header-detail.spec.ts --grep 'native definitions open header tabs' --repeat-each 10 --trace on --output .orchestration/r24-header-detail-repro`.
- Temporary diagnostic instrumentation on isolated port **49717** confirmed the acquired node belongs to `.runner-layout`, not `.editor-panels`, and remains connected under `[hidden]`. The actual Editor button is visible with a nonzero rectangle. Evidence: `.orchestration/r24-header-detail-identity.log` and matching trace; diagnostics were removed before commit.
- Add an auto-retrying assertion that the navigation link has `aria-current="page"` before locating the function button. That attribute reflects the React mode render, not merely a changed URL. All prior actions and assertions remain unchanged: no forced clicks, fixed sleeps, retries, timeout increases, skipped checks or production workaround.
- Repeated the complete original scenario plus the new assertion on isolated port **49673**. Evidence: `.orchestration/r24-header-detail-green.log` and matching traces, using the same repeated-test command with output under `r24-header-detail-green`.

Authoritative clean-tree gate evidence is `.scratch/gate/<submitted-sha-prefix>.json`, with Node 24.19.0 prepended to PATH and both `tests/e2e/header-detail.spec.ts` and `tests/e2e/header-detail-report.spec.ts` selected. The handoff supplies the SHA/path. Coordinator owns independent review and a fresh full gate on the integration tip. No ledger or whole-R24 checklist changes; no delegation.
