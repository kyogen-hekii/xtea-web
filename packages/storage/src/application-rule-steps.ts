import type { RecordValues } from '@xtea/model';
import type { RuleExecution } from './application-rule-execution';

/** One event sequence, driven synchronously for queries or asynchronously for retained screens. */
export type RuleSteps<T> = Generator<Parameters<RuleExecution['evaluate']>, T, RecordValues>;

export function runRuleSteps<T>(rules: RuleExecution, steps: RuleSteps<T>): T {
  let current = steps.next();
  try {
    while (!current.done) {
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
): Promise<T> {
  let current = rules.generatedReadPhase(() => steps.next());
  try {
    while (!current.done) {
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
