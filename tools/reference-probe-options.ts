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
      option === '--record-delete'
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
