# O02 — keep unmanaged constraints across schema rebuilds (batch 1104a)

## Disposition

O02 stays `partial`. D7(a) is now implemented, as are the safe subset of dynamic reference publication and shared default parsing. The remaining criteria:
- **Blocked after M1 (D2):** external DB connection and DDL.
- **Needs a policy:** publishing enforced references whose conditions use per-user dynamic values. They stay refused with a visible reason; the options and a recommendation are in the task document.
- **Engineering, open:** richer predicates and default expressions. They wait on E14's shared grammar, integrated in this same batch, so they are selectable again.

- **Branch and worktree:** `task/o02-1104a`, from main `615f0be7`, in worktree `o02-1104a`.
- **Worker:** `01a1a4dc-071a-754f-a498-14c99c60c128` (Sol high), 3 turns. The coordinator sent the first version back before review: it refused every rebuild of a table with an unmanaged table clause, which is not D7(a).
- **Independent reviewer:** `01a1a544-e62c-7720-b291-3c2ecc460f25` (Sol xhigh), 2 rounds. **ACCEPT** at `23edbcd7`.
- **Integration:** squash `04acfc9c` on `integrate/1104a`, ff-only (main `0fa6d980`).

## Checklist (docs/tasks/O02.md, "Batch 1104a")

Sources:
- D7(a) (`docs/milestones/m1-decisions.md`);
- `Modeler.java:10221–10355`, `Editor.java:43541–43595`, `XFUtility.java:777–838`;
- `docs/tasks/S12.md:1827–1829`.

1. **Done:** keep or refuse is decided for every supported change kind:
   - creating, adding, widening and converting columns;
   - type, null, default, key and counter changes;
   - renames and removals;
   - SK, XK and reference changes.

   Each decision covers unmanaged table clauses, foreign keys, generated columns, collations, indexes, triggers and views.
2. **Done:** kept clauses survive real rebuilds with their exact text, and so do kept objects with their exact SQL; behavior is checked after the apply. The stored CREATE TABLE is split with the shared lexer, and dependencies are resolved through SQLite. A change to a referenced column, or a form that is not certain, is refused before any mutation, with the object and the change named. Copies use `INSERT OR ABORT` with row-count checks, so a violating row fails the apply. Rollback keeps the schema, rows, active version and history.
3. **Done:** the inspection shows the decisions before confirmation. Cancel, stale plans, the backup before apply and input waits are unchanged.
4. **Done:** dynamic, non-enforced references with no enforced dependent are published. They are syntax-checked; no identity is resolved and no login script runs during staging.
5. **Blocked (policy):** enforced dynamic publication.
6. **Done:** SQL defaults go through E18's parse-only adapter. Unsupported physical types are inventoried.
7. **Open (engineering):** richer predicates and default expressions, now that E14's grammar is on main.
8. **Blocked after M1 (D2):** external DB.

## Review findings and fixes

- **Coordinator, before review:** the first version refused every rebuild of a table with an unmanaged clause. It was changed to keep clauses whose columns the change does not touch (`eaa07c37`, `d48717f5`).
- **Round 1:** RV-01 (P1). A kept `UNIQUE ... ON CONFLICT IGNORE/REPLACE` let the plain copy skip or replace rows silently. Fixed with `INSERT OR ABORT` and row-count checks on the staged and archive copies (`23edbcd7`).
- **Round 2:** ACCEPT, no findings.

## Gate evidence

- **Focused at `23edbcd7`:** PASS (`.scratch/gate/23edbcd773e6.focused.json`).
  - Browser: 22 cases in application-apply, reference-editor and fixed-where.
  - Units: 5,449 passed, 3 skipped.
- **Integration full:** PASS at `0fa6d980` (`.scratch/gate/0fa6d9806418.json`): units 7,715 passed, 4 skipped; browser 1,427 (1,422 parallel and 5 exclusive). An earlier full gate on `04acfc9c` (R14, E14 and O02 only) failed one load-only case from a pre-existing aggregate race; it was fixed and reviewed separately (`docs/review/reports/S12-62d351a3.md`) and is included in this run.

Comparison with the original GUI, Mac operation and recovery from power loss remain unverified. No deployment, remote push or original-source change is claimed.
