# S12h records

Base `b127d907`. Unit-only verification while the coordinator runs Playwright.

| Failure | Class | Cause and parent evidence | Fix | Tests |
| --- | --- | --- | --- | --- |
| Retained XF100 mapped prompt kept expecting no page | (a) stale oracle | `22b3df0b` passes its original deferred-listing test. S12e added immediate requery in `206d3bc9` (documented in `S12e-flip.md`, “Row 562 root XF100 `selectionPrompt`”); it now applies through the retained dispatcher. The old test first coexists with the immediate behavior in the integrated `d4ba206b` run (fails there and at `153fd473`/`b127d907`; the test is absent at `b35ea779`). | Assert an immediate empty first page under the exact mapped filters, cleared checks, and refusal of the prior offered row without consuming the new step. Legacy expectations elsewhere are unchanged. | Focused regression, full `application-filter-prompt.test.ts`, retained list and prompt consumers. |
| W3 hidden commit after disposal (Web and imported) | (b) runtime regression | Both pass at `408d5903`, `43324d2a`, and `2365acc8`; both fail at `35f432d7` and at `b35ea779`, `153fd473`, and `b127d907`. `35f432d7` started cloning the Session into the store at receipt delivery even when an admitted detached timer was already bound to the live Session. `instance.commit()` returned to the old object, so the guest's post-commit attribute was lost. Waiting for the marker on the unchanged runtime did not recover it. | Do not replace the live Session during a detached timer receipt; keep foreground snapshot publication, receipt accounting, and listing invalidation. The test waits for both the durable receipt and the guest acknowledgement, then still checks exact tick count, committed row, and absence of further effects after cancel. | Focused Web/imported pair, full `application-o09-timer-outcomes.test.ts`, timer console/execution/lifetime/retention, transaction and workspace dialog consumers. |

## Verification

- At `b127d907`, focused reproduction was 0/3; after fixes 3/3.
- Both changed files: 80 passed, 2 expected failures. Direct consumers: 465 passed, 1 failure across nine files (144 timer console/execution/lifetime, 7/8 timer retention, 119 prompt/borrowed-list/workspace-dialog, and 195 frame transactions). The retention failure, `R02 C3.4/C3.12: non-console child messages use the same bounded process log`, also failed on an isolated unchanged `b127d907` checkout with `interrupted` while running the 205-child loop; the full gate log shows it passed there under a faster run. It is outside the assigned cases; no budget or timeout was relaxed.
- Zero ordinary-path guard hits. The changed files recorded two deliberate statement-policy drift probes; completed consumer runs recorded two deliberate retained CHECK child refusals and two Session TableOperator factory probes.
- `npm run check` passed (0 errors, 19 warnings). No Playwright, build or gate was run. Logs: `.scratch/s12h-records/`.
