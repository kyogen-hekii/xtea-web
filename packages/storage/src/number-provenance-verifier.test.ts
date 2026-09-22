import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  expectedNumberProvenanceCaseIds,
  numberProvenanceFixedExpectations,
  validateNumberProvenanceNativeInventory,
  type NumberProvenanceNativeOutput,
} from '../../../tools/number-provenance-inventory';

const reference = JSON.parse(
  readFileSync(resolve('docs/inventory/number-provenance-reference.json'), 'utf8'),
) as { native: unknown };
const baseline = validateNumberProvenanceNativeInventory(reference.native);
const tsx = fileURLToPath(new URL('../../../node_modules/tsx/dist/cli.mjs', import.meta.url));
const verifier = fileURLToPath(
  new URL('../../../tools/number-provenance-inventory.ts', import.meta.url),
);

function candidate(): NumberProvenanceNativeOutput {
  return structuredClone(baseline);
}

function caseAt(value: NumberProvenanceNativeOutput, family: string, id: string) {
  return value.cases.find((item) => item.family === family && item.id === id)!;
}

const invalidCandidates: Array<[string, () => NumberProvenanceNativeOutput, RegExp]> = [
  [
    '100-case inventory',
    () => {
      const value = candidate();
      value.cases = value.cases.slice(0, 100);
      value.caseCount = value.cases.length;
      return value;
    },
    /Expected exactly 110 pinned native cases; got 100/,
  ],
  [
    '109-case inventory',
    () => {
      const value = candidate();
      value.cases = value.cases.slice(0, 109);
      value.caseCount = value.cases.length;
      return value;
    },
    /Expected exactly 110 pinned native cases; got 109/,
  ],
  [
    'empty inventory',
    () => {
      const value = candidate();
      value.cases = [];
      value.caseCount = 0;
      return value;
    },
    /Expected exactly 110 pinned native cases; got 0/,
  ],
  [
    'missing case',
    () => {
      const value = candidate();
      value.cases = value.cases.filter(
        (item) => item.family !== 'operator' || item.id !== 'add-zero',
      );
      value.caseCount = value.cases.length;
      return value;
    },
    /missing: operator\/add-zero/,
  ],
  [
    'duplicate ID',
    () => {
      const value = candidate();
      value.cases[value.cases.length - 1] = structuredClone(value.cases[0]!);
      return value;
    },
    /Duplicate native case IDs: db-host\/I/,
  ],
  [
    'unexpected ID',
    () => {
      const value = candidate();
      value.cases.push({
        ...structuredClone(value.cases[0]!),
        family: 'unexpected',
        id: 'case',
      });
      value.caseCount = value.cases.length;
      return value;
    },
    /unexpected: unexpected\/case/,
  ],
  [
    'wrong fixed Java class',
    () => {
      const value = candidate();
      caseAt(value, 'literal', 'integer-zero').javaClass = 'java.lang.Double';
      return value;
    },
    /literal\/integer-zero: expected java\.lang\.Integer 0, got java\.lang\.Double 0/,
  ],
  [
    'wrong exact Long fixed value',
    () => {
      const value = candidate();
      caseAt(value, 'host', 'Long-exact-identity').javaText = '9007199254740992';
      return value;
    },
    /host\/Long-exact-identity: expected java\.lang\.Long 9007199254740993, got java\.lang\.Long 9007199254740992/,
  ],
  [
    'wrong signed-zero fixed value',
    () => {
      const value = candidate();
      caseAt(value, 'literal', 'negative-zero').javaText = '0.0';
      return value;
    },
    /literal\/negative-zero: expected java\.lang\.Double -0\.0, got java\.lang\.Double 0\.0/,
  ],
  [
    'malformed case field',
    () => {
      const value = candidate();
      (caseAt(value, 'literal', 'integer-one') as unknown as Record<string, unknown>).scriptType =
        1;
      return value;
    },
    /native\.cases\[17\]\.scriptType must be a string/,
  ],
];

test('the pinned inventory accepts exactly the 110 observations and 39 fixed assertions', () => {
  expect(expectedNumberProvenanceCaseIds).toHaveLength(110);
  expect(new Set(expectedNumberProvenanceCaseIds).size).toBe(110);
  expect(numberProvenanceFixedExpectations).toHaveLength(39);
  expect(validateNumberProvenanceNativeInventory(structuredClone(baseline))).toEqual(baseline);
});

test('the no-Java inventory command accepts the committed positive reference', () => {
  const result = spawnSync(
    process.execPath,
    [tsx, verifier, resolve('docs/inventory/number-provenance-reference.json')],
    {
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({
    nativeCases: 110,
    fixedAssertions: 39,
    inventory: 'exact-94c5fe1-baseline',
  });
});

test.each(invalidCandidates)('the no-Java inventory command rejects %s', (_, build, error) => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-number-provenance-negative-'));
  try {
    const input = build();
    expect(() => validateNumberProvenanceNativeInventory(input)).toThrow(error);
    const candidatePath = join(directory, 'candidate.json');
    writeFileSync(candidatePath, JSON.stringify(input));
    const result = spawnSync(process.execPath, [tsx, verifier, candidatePath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(error);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
