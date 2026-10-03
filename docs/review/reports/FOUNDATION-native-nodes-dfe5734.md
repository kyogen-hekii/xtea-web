# Foundation: retained-only native definitions

- Scope: typed canonical projection, export round-trip and scan/replace reach for 20 Modeler kinds that were kept only in the source tree. Descriptor table and gaps: [foundation-native-nodes](../../tasks/foundation-native-nodes.md).
- Implementation: Codex `gpt-6-astra` medium, branch `task/foundation-native-nodes` (`f9185d9`, fixes `dfe5734`), squashed into main as `7db317e` (tree identical to `dfe5734`).
- Review (pi `openai-codex/gpt-6-astra` low, session `01a1024f-5c5c-74ca-8e45-b001e4dacfff`): round 1 needs-fixes, round 2 accept.
  1. Missing source identity on an imported entry replaced the node and lost retained data → export now rejects missing provenance.
  2. A canonical ID of `$system` could re-parent child fields to System → anchor IDs reserved.
  3. XML-invalid characters reached export → rejected in native text, scan replacement and export.
- Gate (full, `dfe5734`): check, unit 488 passed / 1 skipped, build, E2E 123 passed. Evidence: `.orchestration/batches/foundation-native-nodes/` under the worktree root.
- Ledger: no item changes status by itself. It removes the projection blocker recorded for M17 and E14; their remaining criteria (UI over these kinds, E14 fixes) are next-batch work.
