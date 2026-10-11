# R21 — partial: native AddRowList source contract blocked

- Worktree: `../../worktrees/xtea-web/r21-1008b1`; worker `01a1284f-253c-71b3-8e09-b2f488cd76ac`, escalation `01a12914-e4ff-717e-9b6c-68c0915c6566`.
- Independent reviewer `01a1289c-2d87-7387-9e1f-dc015805b22a`: available implementation clear at `bbfec18575bd19b0a30dc0736712065b57244dbd`; native evidence RV-R21-05 still blocks whole-item acceptance (local `.orchestration/r21-1008b1-review3.jsonl`).
- Squash `fb21b35`; common-runtime integration accepted at `0a2f0d6b97b0bb0ec7933f3ef6028563e96db194`. See [integration report](batch1-0a2f0d6b.md).
- Gate `.scratch/gate/bbfec18575bd.json`: quick PASS, clean; unit 1268 passed/1 skipped, E2E 35 passed. Integration `.scratch/gate/0a2f0d6b97b0.json`: full PASS, clean; unit 1525 passed/1 skipped, E2E 315 passed.

## Checklist disposition

[R21](../../tasks/R21.md):
1. **Partially blocked:** shared web definition/edit/import/export and CALL_TO_ADD implemented; native AddRowList exchange interpretation cannot be established from supplied source.
2. Implemented/tested for explicit Web candidate definitions: conditions, multi-selection, typed mappings, server offers and staged rows. Native mapping is blocked with criterion 1.
3. Implemented/tested: source-backed CALL_TO_ADD, common child and multi-row return mapping, cancel/failure integrity.
4. Implemented/tested: shared VM/transaction/oldValue/current header, owner/replay/restore, staged save and coherent preview intents.
5. Implemented/tested: accessible candidate/external-add UI in normal/common XF310.
6. Available-path unit/API/browser coverage complete; native exchange fixture/round-trip acceptance blocked on criterion 1 evidence.

Evidence: `docs/tasks/R21-result.md`, `application-row-addition.test.ts`, `application-addition-integration.test.ts`, `application-preview-discard-review.test.ts`, `tests/e2e/detail-row-add.spec.ts`. Web extension attributes are not claimed as native compatibility.

RV-R21-01–04 and 06 closed: preview SQL isolation, restored versions, BC header effects, committed session retention and delayed-response safety. INT-RV01/04 closed on integrated shared runtime. No fixable finding parked.

## External blocker and recommendation

Pinned Driver 1.3.34 `XF310.java` contains CALL_TO_ADD but no native AddRowList reader/class or ADD_SELECTED dispatch. Supplied mirror lacks Function310.HTML body. Obtain matching distribution/source AddRowList implementation and help, establish native source/filter/key exchange semantics, then add native fixtures and finish criteria 1/2/6. Until supplied, keep `partial`, `compatibility: unverified`; do not reselect this blocked criterion. Distribution comparison/Mac/restart recovery also unverified.
