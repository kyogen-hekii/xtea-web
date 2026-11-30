import type { APIRequestContext } from '@playwright/test';
import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { newFunction } from '@xtea/model';
import { timedBrowserStep } from './timed-step';

type Table = Parameters<typeof newFunction>[1];
type Fn = ReturnType<typeof newFunction>;

/**
 * Rows per XF000 seed step. Each step is one guest script run under the production 750 ms
 * wall-clock step budget (SCRIPT_STEP_BUDGET_MS, not widened in browser runs); 250 rows stays
 * far below it on a loaded machine, where a single 1,203-row loop did not.
 */
export const SEED_STEP_ROWS = 250;

/**
 * Browser-only arrangement: adds XF000 functions that together run `body(from, to)` over
 * first..last, at most SEED_STEP_ROWS rows per function, each step ending with a commit.
 * `prefix` runs once, at the start of the first step. Returns the function IDs in order.
 */
export function addSeedSteps(
  functions: Fn[],
  table: Table,
  first: number,
  last: number,
  body: (from: number, to: number) => string,
  prefix = '',
): string[] {
  const ids: string[] = [];
  for (let from = first; from <= last; from += SEED_STEP_ROWS) {
    const to = Math.min(from + SEED_STEP_ROWS - 1, last),
      id = 'SEED' + ids.length,
      seed = newFunction(id, table, 'XF000');
    seed.table = '';
    seed.scripts = [
      {
        id: 'seed',
        name: 'seed',
        event: 'execute',
        phase: '',
        attributes: {},
        text: (ids.length ? '' : prefix) + body(from, to) + 'instance.commit();',
      },
    ];
    functions.push(seed);
    ids.push(id);
  }
  return ids;
}

/** Runs the seed steps in order through the public execute API; each must complete. */
export async function runSeedSteps(
  request: APIRequestContext,
  base: string,
  ids: string[],
  definitionRevision = 1,
) {
  await timedBrowserStep('incidental seed requests', async () => {
    for (const id of ids) {
      const seeded = await (
        await request.post(base + '/execute/' + id + '/start', {
          data: { requestId: randomUUID(), definitionRevision, parameters: {} },
        })
      ).json();
      expect(seeded.status, id + ': ' + seeded.error).toBe('completed');
    }
  });
}
