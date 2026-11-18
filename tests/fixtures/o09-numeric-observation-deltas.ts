import { isDeepStrictEqual } from 'node:util';

export const observationPhases = ['before', 'child', 'after'] as const;
type Observation = { key: string } & Record<string, unknown>;
export type Trace = Record<(typeof observationPhases)[number], Observation[]> & {
  callerAfter: boolean;
};
export type Delta = { path: string; native: unknown; web: unknown };
export type Deltas = Record<string, Delta[]>;

/** Compare individual rows through the committed pre-transfer observer and actual child/return. */
export function observationDeltas(native: Trace, recorded: Observation[], web: Trace | null) {
  const result: Deltas = {};
  for (const phase of observationPhases) {
    const found = phase === 'before' ? recorded : (web?.[phase] ?? []);
    const byKey = new Map(found.map((row) => [row.key, row]));
    const expected = native[phase];
    if (
      byKey.size !== found.length ||
      (web || phase === 'before' ? byKey.size !== expected.length : byKey.size !== 0)
    )
      throw Error(`Unexpected ${phase} observation identities`);
    for (const row of expected) {
      const actual = byKey.get(row.key);
      if (!actual && (web || phase === 'before')) throw Error(`Missing ${phase}/${row.key}`);
      const visit = (a: unknown, b: unknown, path: string) => {
        if (isDeepStrictEqual(a, b)) return;
        if (a && b && typeof a === 'object' && typeof b === 'object') {
          const left = a as Record<string, unknown>,
            right = b as Record<string, unknown>;
          for (const field of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort())
            visit(left[field], right[field], `${path}/${field}`);
        } else {
          (result[row.key] ??= []).push({ path, native: a ?? null, web: b ?? null });
        }
      };
      // A refused vector transfer has no child or returned observation, not a null value.
      if (!actual)
        (result[row.key] ??= []).push({ path: phase, native: 'observed', web: 'not-reached' });
      else visit(row, actual, phase);
    }
  }
  return result;
}

export function observationFindings(family: string, key: string, deltas: Delta[]) {
  const findings = new Set<string>();
  for (const delta of deltas) {
    const field = delta.path.split('/').at(-1);
    let finding: string | undefined;
    if (
      delta.web === 'not-reached' &&
      ['child', 'after'].includes(delta.path) &&
      family === 'nonfinite'
    )
      finding = '46';
    else if (family === 'long' && field === 'json') finding = '38';
    else if (family === 'decimal' && ['type', 'plus', 'json'].includes(field!)) finding = '42';
    else if (
      family === 'numeric-key-identity' &&
      ['shadow/java-numeric-keys-size', 'shadow/java-numeric-keys-integer'].includes(key)
    )
      finding = '43';
    else if (
      family === 'negative-zero' &&
      field === 'zero' &&
      (!delta.path.startsWith('before/') || key === 'map-call/negative-zero')
    )
      finding = '44';
    else if (key === 'shadow/array-signed-zero' && field === 'zero') finding = '45';
    else if (
      key === 'shadow/array-signed-reciprocal' &&
      ['text', 'number', 'plus', 'minus', 'times', 'divide'].includes(field!)
    )
      finding = '45';
    if (!finding) throw Error(`Unclassified observation ${key}/${delta.path}`);
    findings.add(`O09-1113B-${finding}`);
  }
  return [...findings].sort();
}
