# S12b U6a — flip fixture preparation

Base `e5754942`; production default unchanged. CSV references use physical lines including the header.

| Change | Consumer | Verify ON and OFF |
|---|---|---|
| Explicit legacy/private or workspace fixture mode | Injected record, list and aggregate resolvers; legacy Session End and route controls | `runtime-direct-presentation`, `aggregate`, `aggregate-review`, `auth-evidence`, `record-controls`, `record-images`, `runtime-route-policy`, `admission` |
| Exact logout lifetime from the same authenticated cookie | Revocation, in-flight requests, restart, console and HTTPS auth | `admission`, `auth`, `auth-evidence`, `host-access`, `owner-auth-fixture`, `project-users`, `runtime-auth`, `runtime-session-recovery`, `sql-console`, `start`, `transport` |
| Drain project execution before removing SQLite roots | Admission, identity and preparation fixtures | `admission`, `runtime-identity-binding`, `runtime-preparation`, `user-identity` |
| Distinguish actual workspace routes and direct aggregate frame/attempt selectors | Route inventories and direct CHECK/SAVE, retaining validation and conflict oracles | `function-authorization`, `runtime-route-policy`, `aggregate`, `legacy-auth-compat` (storage oracle changes already owned by U2) |

When a helper is shared, verify its direct fixture contract and any affected explicit-mode consumers. No browser step for this unit.

## Disposition

- The four `legacy-auth-compat` aggregate rows (74–75, 78–79) are **already included** in the 143 class-a rows, not four extra. They now bind the exact current frame and attempt, reacquire the post-CHECK offer and preserve the credential/row-save oracle. The ten storage-oracle rows (102, 104, 107–110, 112, 114, 137–138) were closed by U2 (`7eb71554`); do not duplicate that patch or count those rows as U6a closures. This branch intentionally does not include U2 production changes.
- Keep injected legacy record/aggregate/list controls and explicit unswitched Session End OFF. `tests/fixtures/legacy-host.ts` suspends the experiment variable only during synchronous host construction and verifies the store actually stayed OFF. U6b must keep the ability to construct an explicit legacy test host; the flip must not silently change that control lane.
- The ordinary direct XF310 CHECK test now exercises both wire contracts. On the switched host it checks exact frame/attempt/approval tokens, committed row/audit/version invariance (independent of retained draft values), and explicit close before definition apply. It still rejects the other Session and an expired frame.
- Logout tests fetch the selector from the same cookie, with no synthetic principal or identity. Control-plane denial still asserts no cookie and no project state effects.

| Remaining assigned CSV line(s) | Owner | Concrete blocker |
|---|---|---|
| 54–55 | U3 / W1 host admission | The switched inventory mounts `POST aggregate/close`; the authority rejects it with 404, but it emits a fresh `xtea-runtime` cookie before the rejection. Neither negative test relaxes the no-allocation oracle. |
| 222 | U3 / Session bridge | Teardown now drains the host, but ON nested/rule identity does not return the authenticated root/child user projection. The expected fields are retained. |
| 243 | U3 / Session bridge | Teardown now drains the host; ON `session.getUserID()` in the switched XF000 does not return the authenticated owner. The original owner oracle remains. |

Other whole-file ON failures are not U6a class-a changes: U2 operator/startup/storage on the unintegrated base; U1 retained XF000 dialog/XF100 selection; U3 host and Session compatibility (`host-access`, `runtime-session-recovery`); and `public LoginScript, cached list and retained direct XF310 preview deliver SQL notices` (the switched route does not deliver the second notice, U3/W1c). They were left visible, not put behind OFF-only fixtures.

## Verification

- **129/133 unique U6a rows closed**, four remaining with U3 as above. No rows reclassified; ten already closed by U2 are excluded. Both authored/imported aggregate matrices (four rows) passed ON and OFF.
- **Step 2:** 22 whole files, latest results combined with the final targeted retest of aggregate cleanup: ON 452 passed, 80 failed (four assigned; the others are containing-file failures), one platform skip; OFF 532 passed, one platform skip. The initial final aggregate run hit a fixture-only missing cleanup identifier; the corrected test passed in both modes. SQL console final whole-file rerun: 6/6 in each mode.
- **Guard recorder:** 11 event records across ON batches and reruns, all ordinary borrowed XF000 `dialog` hits outside the assigned fixtures (U1); no U6a ordinary hits observed. No guard removed.
- **Step 3:** OFF shared owner-fixture consumers `app`, `application-apply-integration`, `project-content`: 9 passed. Steps 1 and 4 not assigned. `npm run check` and `git diff --check` passed; the local override was removed.
