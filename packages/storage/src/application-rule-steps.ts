import type { RecordValues } from '@xtea/model';
import type { RuleExecution } from './application-rule-execution';

/** One event sequence, driven synchronously for queries or asynchronously for retained screens. */
export type RuleSteps<T> = Generator<Parameters<RuleExecution['evaluate']>, T, RecordValues>;

export function runRuleSteps<T>(rules: RuleExecution, steps: RuleSteps<T>): T {
  let current = steps.next();
  try {
    while (!current.done) current = steps.next(rules.evaluate(...current.value));
    return current.value;
  } finally {
    if (!current.done) steps.return(undefined as T);
  }
}

export async function runRuleStepsAsync<T>(rules: RuleExecution, steps: RuleSteps<T>): Promise<T> {
  let current = steps.next();
  try {
    while (!current.done) current = steps.next(await rules.evaluateAsync(...current.value));
    return current.value;
  } finally {
    if (!current.done) steps.return(undefined as T);
  }
}
