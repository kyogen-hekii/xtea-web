import { isAbsolute, join } from 'node:path';

/** Research CLI only. Never resolves Java from PATH or changes the caller's environment. */
export function referenceProbeOptions(options: string[], lab: string) {
  let javaHome = join(lab, 'runtime');
  let profile:
    | '--outcomes'
    | '--core'
    | '--owners'
    | '--outputs'
    | '--groups'
    | '--fonts'
    | '--batch'
    | '--record'
    | '--output-fields'
    | '--workbook-owners'
    | '--read-events'
    | '--system-variants'
    | '--record-call'
    | '--api-core'
    | '--session-scalars'
    | '--sql-connections'
    | '--interactive'
    | '--prompt-calls'
    | '--owner-outcomes'
    | '--batch-dispatch'
    | '--record-delete'
    | '--editor-outcomes'
    | '--external-outcomes'
    | '--timer-outcomes'
    | '--operational-outcomes'
    | '--batch-date-export'
    | '--header-owner-events'
    | '--physical-columns'
    | '--selection-null'
    | '--selection-null-menu'
    | '--numeric-contracts'
    | '--numeric-programs'
    | '--header-key-endings'
    | '--automatic-owner-endings'
    | '--multi-selection'
    | '--mixed-write-endings'
    | '--record-insert-lifecycle'
    | '--later-owner-endings'
    | '--reference-phase-endings'
    | '--jdbc-read-endings'
    | '--single-selection-actions'
    | '--write-summary-endings'
    | '--detail-reference-endings'
    | '--twenty-tab-rows'
    | '--jdbc-write-endings'
    | '--check-summary-endings'
    | '--removal-endings'
    | '--batch-update-endings'
    | undefined;
  let explicitJava = false;
  for (const option of options) {
    if (
      option === '--outcomes' ||
      option === '--core' ||
      option === '--owners' ||
      option === '--outputs' ||
      option === '--groups' ||
      option === '--fonts' ||
      option === '--batch' ||
      option === '--record' ||
      option === '--output-fields' ||
      option === '--workbook-owners' ||
      option === '--read-events' ||
      option === '--system-variants' ||
      option === '--record-call' ||
      option === '--api-core' ||
      option === '--session-scalars' ||
      option === '--sql-connections' ||
      option === '--interactive' ||
      option === '--prompt-calls' ||
      option === '--owner-outcomes' ||
      option === '--batch-dispatch' ||
      option === '--record-delete' ||
      option === '--editor-outcomes' ||
      option === '--external-outcomes' ||
      option === '--timer-outcomes' ||
      option === '--operational-outcomes' ||
      option === '--batch-date-export' ||
      option === '--header-owner-events' ||
      option === '--physical-columns' ||
      option === '--selection-null' ||
      option === '--selection-null-menu' ||
      option === '--numeric-contracts' ||
      option === '--numeric-programs' ||
      option === '--header-key-endings' ||
      option === '--automatic-owner-endings' ||
      option === '--multi-selection' ||
      option === '--mixed-write-endings' ||
      option === '--record-insert-lifecycle' ||
      option === '--later-owner-endings' ||
      option === '--reference-phase-endings' ||
      option === '--jdbc-read-endings' ||
      option === '--single-selection-actions' ||
      option === '--write-summary-endings' ||
      option === '--detail-reference-endings' ||
      option === '--twenty-tab-rows' ||
      option === '--jdbc-write-endings' ||
      option === '--check-summary-endings' ||
      option === '--removal-endings' ||
      option === '--batch-update-endings'
    ) {
      if (profile) throw new Error('Specify exactly one reference profile.');
      profile = option;
    } else if (option.startsWith('--java-home=')) {
      const value = option.slice('--java-home='.length);
      if (explicitJava || !isAbsolute(value))
        throw new Error('--java-home must name one absolute JDK directory.');
      javaHome = value;
      explicitJava = true;
    } else throw new Error('Unknown reference probe option: ' + option);
  }
  return { javaHome, profile, explicitJava };
}
