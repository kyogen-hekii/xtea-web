import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import map from '../../../docs/inventory/o09-numeric-full-contracts-1118.json';
import typed from '../../../docs/inventory/driver-numeric-contracts-1118-reference.json';
import programs from '../../../docs/inventory/driver-numeric-programs-1118-reference.json';
import keys from '../../../docs/inventory/driver-header-key-endings-1118-reference.json';
import { pointer, sha256 } from '../../../tools/o09-comparison';
import deltas from '../../../tests/fixtures/o09-numeric-program-deltas.json';
import {
  observationFindings,
  type Deltas,
} from '../../../tests/fixtures/o09-numeric-observation-deltas';

const inputPath = 'tests/fixtures/o09-numeric-programs-input.json';
const inputAsset = programs.o09Provenance.inputSnapshots.find((asset) => asset.path === inputPath)!;
const inputBytes = readFileSync(inputAsset.snapshot);
const fixedInputs = JSON.parse(inputBytes.toString('utf8')) as {
  groups: {
    id: string;
    program: string;
    family: string;
    legacy: string;
    links: { pointer: string; key: string }[];
  }[];
};
const typedIds = [
  'I',
  'L0',
  'LX',
  'D',
  'N',
  'NI',
  'NL',
  'ND',
  'NATIVE_INTEGER_LONG',
  'NATIVE_DOUBLE',
  'NATIVE_DECIMAL_DOUBLE',
  'NATIVE_NULL_INTEGER',
  'NATIVE_NULL_DOUBLE',
];
const provenance = 'docs/inventory/number-provenance-reference.json',
  shadow = 'docs/inventory/number-shadow-oracle.json';
const covered = [
  ...Array.from({ length: 110 }, (_, i) => `${provenance}:/native/cases/${i}`),
  ...Array.from({ length: 79 }, (_, i) => `${shadow}:/native/cases/${i}`),
];
const expected = [
  ...covered,
  ...['binary', 'pinned'].flatMap((side) =>
    Array.from(
      { length: 4 },
      (_, i) => `docs/inventory/xf300-key-boxing-blocker.json:/selectedCases/${side}/${i}`,
    ),
  ),
];
const identity = (r: { file: string; pointer: string }) => r.file + ':' + r.pointer;
function exact(a: string[], b: string[]) {
  expect(a).toHaveLength(b.length);
  expect(new Set(a).size).toBe(a.length);
  expect([...a].sort()).toEqual([...b].sort());
}
function check(value: typeof map) {
  exact(value.records.map(identity), expected);
  expect(value.counts.pointers).toBe(value.records.length);
  const complete = value.records.filter((r) => r.evidenceComplete);
  exact(complete.map(identity), expected);
  expect(value.counts.evidenceComplete).toBe(complete.length);
  expect(value.counts.freshNativeTrace).toBe(value.records.filter((r) => r.fresh).length);
  expect(value.counts.withoutFreshTrace).toBe(value.records.filter((r) => !r.fresh).length);
  expect(sha256(inputBytes)).toBe(inputAsset.sha256);
  const fixedLinks = fixedInputs.groups.flatMap((group) =>
    group.links.map((link) => ({ ...link, file: group.legacy, group })),
  );
  exact(fixedLinks.map(identity), covered.slice(13));
  const bySource = new Map(fixedLinks.map((link) => [identity(link), link]));
  exact(
    Object.keys(deltas),
    fixedInputs.groups.map((group) => group.id),
  );
  for (const group of fixedInputs.groups) {
    for (const key of Object.keys(deltas[group.id as keyof typeof deltas]))
      expect(group.links.filter((link) => link.key === key)).toHaveLength(1);
  }
  let differences = 0;
  for (const row of complete) {
    const fresh = row.fresh!,
      link = bySource.get(identity(row));
    let difference: string | null;
    if (row.file === 'docs/inventory/xf300-key-boxing-blocker.json') {
      expect(fresh.capture).toBe(map.keyCapture);
      const [, section, side, index] = row.pointer.split('/');
      expect(section).toBe('selectedCases');
      expect(['binary', 'pinned']).toContain(side);
      const kind = ['integer-zero', 'string-zero', 'double-zero', 'explicit-null'][Number(index)];
      expect(fresh.keyKind).toBe(kind);
      difference =
        kind === 'double-zero' ? 'O09-1113B-47' : kind === 'explicit-null' ? 'O09-1113B-27' : null;
      expect(fresh.side).toBe(side);
      const indexes = keys.binary.headerKeyEndings.flatMap((c, i) => (c.kind === kind ? [i] : []));
      expect(indexes).toHaveLength(2);
      exact(
        fresh.pointers,
        indexes.map((i) => `/${side}/headerKeyEndings/${i}`),
      );
      for (const target of fresh.pointers) {
        const found = pointer(keys, target) as {
          kind: string;
          callerReturn: { CALLER_AFTER: string };
        };
        expect(found.kind).toBe(kind);
        expect(found.callerReturn.CALLER_AFTER).toBe('yes');
      }
    } else if (link) {
      expect(fresh.capture).toBe(map.programCapture);
      expect(fresh.program).toBe(link.group.program);
      expect(fresh.group).toBe(link.group.id);
      expect(fresh.observationKey).toBe(link.key);
      const measured = deltas[link.group.id as keyof typeof deltas] as Deltas;
      difference =
        observationFindings(link.group.family, link.key, measured[link.key] ?? []).join(',') ||
        null;
      const indexes = programs.binary.numericPrograms.flatMap((c, i) =>
        c.case === link.group.id && c.family === link.group.family ? [i] : [],
      );
      expect(indexes).toHaveLength(1);
      exact(
        fresh.pointers,
        ['binary', 'pinned'].map((side) => `/${side}/numericPrograms/${indexes[0]}`),
      );
      for (const at of fresh.pointers) {
        const found = pointer(programs, at) as { observation: string };
        const observations = JSON.parse(found.observation);
        for (const phase of ['before', 'child', 'after'])
          expect(
            observations[phase].filter((v: { key: string }) => v.key === link.key),
          ).toHaveLength(1);
      }
    } else {
      expect(fresh.capture).toBe(map.capture);
      const id = typedIds[Number(row.pointer.split('/').at(-1))];
      expect(row.identity.id).toBe(id);
      const indexes = typed.binary.numericContracts.flatMap((c, i) => (c.id === id ? [i] : []));
      const input = typed.binary.numericContracts[indexes[0]!]!.input;
      // These are per-input alarms exercised by the typed reader in both prefix states.
      difference =
        input.javaClass === 'java.lang.Long' ? 'O09-1113B-38' : id === 'N' ? 'O09-1113B-42' : null;
      expect(indexes).toHaveLength(2);
      exact(
        fresh.pointers,
        ['binary', 'pinned'].flatMap((side) =>
          indexes.map((i) => `/${side}/numericContracts/${i}`),
        ),
      );
      for (const at of fresh.pointers) {
        const found = pointer(typed, at) as { input: unknown; id: string; observation: string };
        expect(found.id).toBe(row.identity.id);
        expect(found.input).toEqual(fresh.input);
        expect(JSON.parse(found.observation).callerAfter).toBe(true);
      }
    }
    expect(fresh.difference, identity(row)).toBe(difference);
    expect(row.compatibilityPassed, identity(row)).toBe(!difference);
    if (difference) differences++;
  }
  expect(value.counts.knownDifference).toBe(differences);
  expect(value.counts.compatible).toBe(complete.length - differences);
}
test('W12 full-contract map binds every197 identity and197 complete grouped counterparts', () => {
  check(map);
  expect(sha256(readFileSync(map.capture))).toBe(map.captureSha256);
  expect(sha256(readFileSync(map.programCapture))).toBe(map.programCaptureSha256);
  expect(sha256(readFileSync(map.keyCapture))).toBe(map.keyCaptureSha256);
  expect(sha256(readFileSync(map.historicalMap))).toBe(map.historicalMapSha256);
  const files = new Map(
    [...new Set(map.records.map((r) => r.file))].map((file) => [
      file,
      JSON.parse(readFileSync(file, 'utf8')),
    ]),
  );
  for (const row of map.records) {
    const old = pointer(files.get(row.file), row.pointer) as {
      javaClass: string;
      javaText: string;
      parameterTypes?: { TENANT: string };
    };
    expect(sha256(JSON.stringify(old))).toBe(row.payloadSha256);
    if (row.fresh?.keyKind) {
      for (const target of row.fresh.pointers) {
        const found = pointer(keys, target) as { input: { javaClass: string } };
        expect(found.input.javaClass).toBe(old.parameterTypes!.TENANT);
      }
    }
    if (row.fresh?.input) {
      expect(row.fresh.input.javaClass).toBe(old.javaClass);
      expect(row.fresh.input.text).toBe(old.javaText);
    }
  }
});
test('W12 full-contract map rejects swapping valid sibling links without changing counts', () => {
  const swapped = structuredClone(map);
  const one = swapped.records.find((row) => row.fresh!.observationKey === 'literal/null')!.fresh!;
  const two = swapped.records.find(
    (row) => row.fresh!.observationKey === 'literal/integer-zero',
  )!.fresh!;
  expect(one.group).toBe(two.group);
  [one.observationKey, two.observationKey] = [two.observationKey, one.observationKey];
  expect(() => check(swapped)).toThrow();
});
test('W12 full-contract map rejects swapping measured individual verdicts within group43', () => {
  const swapped = structuredClone(map);
  const one = swapped.records.find(
    (row) => row.fresh!.observationKey === 'shadow/java-numeric-keys-integer',
  )!;
  const two = swapped.records.find(
    (row) => row.fresh!.observationKey === 'shadow/java-numeric-keys-double',
  )!;
  expect(one.fresh!.group).toBe(two.fresh!.group);
  expect(one.compatibilityPassed).toBe(false);
  expect(two.compatibilityPassed).toBe(true);
  [one.fresh!.difference, two.fresh!.difference] = [two.fresh!.difference, one.fresh!.difference];
  [one.compatibilityPassed, two.compatibilityPassed] = [
    two.compatibilityPassed,
    one.compatibilityPassed,
  ];
  expect(() => check(swapped)).toThrow();
});
test('W12 full-contract map rejects deletion duplicate substitution and lost links', () => {
  const deleted = structuredClone(map);
  deleted.records.splice(1, 1);
  expect(() => check(deleted)).toThrow();
  const duplicate = structuredClone(map);
  duplicate.records[1] = structuredClone(duplicate.records[0]!);
  expect(() => check(duplicate)).toThrow();
  const unlinked = structuredClone(map);
  Reflect.set(unlinked.records[0]!, 'fresh', null);
  expect(() => check(unlinked)).toThrow();
  const target = structuredClone(map);
  target.records[13]!.fresh!.pointers[1] = target.records[13]!.fresh!.pointers[0]!;
  expect(() => check(target)).toThrow();
});
