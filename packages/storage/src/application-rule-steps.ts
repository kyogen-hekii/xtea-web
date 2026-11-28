import { setImmediate } from 'node:timers/promises';
import type { RecordValues } from '@xtea/model';
import type { RuleExecution } from './application-rule-execution';

/** One event sequence, driven synchronously for queries or asynchronously for retained screens. */
export const scanSlice = Symbol('cooperative row scan boundary');
const SCAN_SLICE_MS = 40;

/** Use only at a complete row boundary with a detached input source. Cheap
 * boundaries stay in the current synchronous generated-read phase. */
export function scanSlices(cooperative: boolean) {
  let deadline = cooperative ? performance.now() + SCAN_SLICE_MS : Infinity;
  return {
    due: () => cooperative && performance.now() >= deadline,
    reset: () => {
      deadline = performance.now() + SCAN_SLICE_MS;
    },
  };
}
export type RuleSteps<T> = Generator<
  Parameters<RuleExecution['evaluate']> | typeof scanSlice,
  T,
  RecordValues
>;

export function runRuleSteps<T>(rules: RuleExecution, steps: RuleSteps<T>): T {
  let current = steps.next();
  try {
    while (!current.done) {
      if (current.value === scanSlice) throw new Error('Unexpected cooperative synchronous scan.');
      let result: RecordValues;
      try {
        result = rules.evaluate(...current.value);
      } catch (error) {
        current = steps.throw(error);
        continue;
      }
      current = steps.next(result);
    }
    return current.value;
  } finally {
    if (!current.done) steps.return(undefined as T);
  }
}

export async function runRuleStepsAsync<T>(
  rules: RuleExecution,
  steps: RuleSteps<T>,
  onRuleError?: (error: unknown, step: Parameters<RuleExecution['evaluate']>) => void,
  resumeScan?: () => void,
): Promise<T> {
  let current = rules.generatedReadPhase(() => steps.next());
  try {
    while (!current.done) {
      if (current.value === scanSlice) {
        if (!resumeScan) throw new Error('Unregistered cooperative scan.');
        await setImmediate();
        resumeScan();
        current = rules.generatedReadPhase(() => steps.next({}));
        continue;
      }
      let result: RecordValues;
      try {
        result = await rules.evaluateAsync(...current.value);
      } catch (error) {
        onRuleError?.(error, current.value);
        current = rules.generatedReadPhase(() => steps.throw(error));
        continue;
      }
      current = rules.generatedReadPhase(() => steps.next(result));
    }
    return current.value;
  } finally {
    if (!current.done) steps.return(undefined as T);
  }
}
