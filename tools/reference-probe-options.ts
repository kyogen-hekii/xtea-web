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
      option === '--record'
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
