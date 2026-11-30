import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// Cold-worktree hints (seconds from full 2ec2bffca79d, rounded). Local Vitest
// history supersedes these weights. They are scheduling input, never evidence.
const storage = 'packages/storage/src/';
const server = 'apps/server/src/';
const seconds = new Map<string, number>([
  [storage + 'application-list-memory.test.ts', 434],
  [storage + 'application-migration-defaults.test.ts', 338],
  [storage + 'application-filter-floating.test.ts', 263],
  [server + 'runtime-direct-presentation.test.ts', 212],
  [storage + 'application-o09-session-scalars.test.ts', 211],
  [storage + 'application-o09-reference-phase-endings.test.ts', 198],
  [server + 'auth-evidence.test.ts', 193],
  [storage + 'sql-s30-context.test.ts', 173],
  [storage + 'application-aggregate-numbering-delete.test.ts', 170],
  [storage + 'application-script-syntax.test.ts', 163],
  [server + 'runtime-session-recovery.test.ts', 156],
  [server + 'legacy-auth-compat.test.ts', 153],
  [storage + 'application-report-argument-contracts.test.ts', 150],
  [storage + 'application-fix-1113c-review.test.ts', 147],
  [storage + 'application-o09-mixed-write-endings.test.ts', 145],
  [storage + 'application-evaluator-header-detail-report.test.ts', 128],
  [storage + 'application-record-insert-keys.test.ts', 110],
  [storage + 'application-report-transactions.test.ts', 110],
  [storage + 'sqlite-helper.test.ts', 108],
]);

export class UnitSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    // Keep Vitest fallback/tie order and preserve its project/isolation groups.
    const ordered = await super.sort(files);
    const weights = new Map(
      ordered.map((spec) => {
        const file = relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/');
        const cached = this.ctx.cache.getFileTestResults(`${spec.project.name}:${file}`);
        const ms = cached?.duration || (seconds.get(file) ?? 0) * 1000;
        return [spec, { failed: Number(cached?.failed === true), ms }];
      }),
    );
    return ordered.sort((a, b) => {
      const ap = a.project,
        bp = b.project;
      const group = ap.config.sequence.groupOrder - bp.config.sequence.groupOrder;
      if (group) return group;
      if (ap.name !== bp.name) return ap.name < bp.name ? -1 : 1;
      if (ap.config.isolate !== bp.config.isolate) return ap.config.isolate ? -1 : 1;
      const aw = weights.get(a)!,
        bw = weights.get(b)!;
      return bw.failed - aw.failed || bw.ms - aw.ms;
    });
  }
}
