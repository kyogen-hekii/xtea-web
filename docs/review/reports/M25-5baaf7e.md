# M25 — integrated, partial (attachment dependency)

- Reviewed SHA: `5baaf7e766aa5eb834cfe1ec8a7710dc7b72c675`; integration: `b28720a95807845927f002e2666655ee6ea41aba`; full tip: `15136a43c177` (local main).
- Worktree: `../../worktrees/xtea-web/m25-whole` (removed after integration; branch retained).
- Worker: `01a10880-598d-73f6-b940-a067224bec61`; fresh escalation: `01a108ac-8252-7031-b532-505ffbe8400f` (Sol high); independent reviewer: `01a10898-71f6-77d1-9eb8-eae63528f43f`. Final verdict: no blocking findings in the unblocked implementation. Source/code/submitted evidence inspection, not independent test execution.

| [Criterion](../../tasks/M25.md) | Integrated state |
| --- | --- |
| 1 Design Function inspector and safe CRUD/copy | Implemented/tested |
| 2 M03 FunctionType classification | Implemented/tested |
| 3 External documents | Metadata and safe individual HTTP(S) links implemented/tested; relative/`<CURRENT>` access blocked |
| 4 IO/call/unknown-data preservation and identity | Implemented/tested |
| 5 Native/import/browser/unit evidence | Implemented/tested for available behavior |

Dependency: server original-XML/node APIs are not a scoped content attachment resolver. Relative and `<CURRENT>` references remain visible metadata, not unsafe/dead clickable links. Recommended next prerequisite: common authorized project-content API with traversal protection; do not expose arbitrary server files. See task source/API evidence. This blocked criterion keeps the ledger partial even though the reviewed unblocked candidate is accepted.

Fixed RV-01 pre-provenance migration data loss; RV-02 Web-owner IO anchors on rename; RV-03 mixed imported/Web descendants on copy; RV-04 semicolon document splitting; RV-05 multiline descriptions. Fresh escalation fixed RV-06 with versioned owner identity, preventing old-ID reuse from binding/resurrecting stale native children. All fixes have counterexample tests.

Gate archive (relative to repository root): `../../worktrees/xtea-web/.orchestration/batches/batch-20261004-structure/`:
- `5baaf7e766aa.json`: clean quick PASS; unit `519 passed | 1 skipped (520)`, E2E `55 passed`.
- `15136a43c177.json`: clean full PASS; unit `581 passed | 1 skipped (582)`, E2E `168 passed`.
- Independent reports: `M25-review1.md` through `M25-review3.md`.

Ledger: partial; compatibility unverified. Distribution behavior, Windows/Mac and recovery comparisons remain unverified separately from the concrete attachment dependency.
