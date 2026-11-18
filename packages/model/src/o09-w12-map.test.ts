import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import map from '../../../docs/inventory/o09-w12-physical-numeric-map-1118.json';
import native from '../../../docs/inventory/driver-physical-columns-1118-reference.json';
import { pointer, sha256 } from '../../../tools/o09-comparison';
const captures = [
  'docs/inventory/driver-button-reference.json',
  'docs/inventory/driver-column-value-reference.json',
  'docs/inventory/driver-header-execution-reference.json',
  'docs/inventory/driver-header-reference.json',
  'docs/inventory/driver-return-routing-reference.json',
  'docs/inventory/driver-selection-exit-reference.json',
];
const numericCaptures = [
  'docs/inventory/number-provenance-reference.json',
  'docs/inventory/number-shadow-oracle.json',
  'docs/inventory/xf300-key-boxing-blocker.json',
];
const raw = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const legacyDocuments = new Map(captures.map((file) => [file, raw(file)]));
const nativeFile = 'docs/inventory/driver-physical-columns-1118-reference.json';
const provenanceFile = 'docs/inventory/number-provenance-reference.json';
const identity = (row: { file: string; pointer: string }) => row.file + ':' + row.pointer;
// These finite products come from the assigned source ranges, not map.rows/counts/links.
const expectedColumns = captures.flatMap((file) =>
  ['binary', 'pinned'].flatMap((side) =>
    Array.from({ length: 8 }, (_, i) => `${file}:/${side}/xf100ColumnValues/${34 + i}`),
  ),
);
const expectedNumeric = [
  ...Array.from({ length: 110 }, (_, i) => `${provenanceFile}:/native/cases/${i}`),
  ...Array.from(
    { length: 79 },
    (_, i) => `docs/inventory/number-shadow-oracle.json:/native/cases/${i}`,
  ),
  ...['binary', 'pinned'].flatMap((side) =>
    Array.from(
      { length: 4 },
      (_, i) => `docs/inventory/xf300-key-boxing-blocker.json:/selectedCases/${side}/${i}`,
    ),
  ),
];
const boundaryContracts = [
  [0, 'jdbc', 'INTEGER', 'read-zero'],
  [1, 'jdbc', 'BIGINT', 'read-zero'],
  [2, 'jdbc', 'BIGINT', 'read-exact-long'],
  [3, 'jdbc', 'DOUBLE', 'read-zero'],
  [5, 'jdbc', 'INTEGER', 'read-null'],
  [6, 'jdbc', 'BIGINT', 'read-null'],
  [7, 'jdbc', 'DOUBLE', 'read-null'],
  [8, 'column', 'INTEGER', 'read-zero'],
  [9, 'column', 'DOUBLE', 'read-zero'],
  [10, 'column', 'DECIMAL', 'read-zero'],
  [11, 'column', 'INTEGER', 'read-null'],
  [12, 'column', 'DOUBLE', 'read-null'],
] as const;
function expectExactSet(actual: string[], expected: string[]) {
  expect(actual).toHaveLength(expected.length);
  expect(new Set(actual).size).toBe(actual.length);
  expect([...actual].sort()).toEqual([...expected].sort());
}
function assertCoverage(candidate: typeof map) {
  expectExactSet(candidate.columns.map(identity), expectedColumns);
  expectExactSet(candidate.numeric.map(identity), expectedNumeric);
  expect(candidate.nativeCapture.file).toBe(nativeFile);
  expect(candidate.counts.physicalPointers).toBe(candidate.columns.length);
  expect(candidate.counts.numericPointers).toBe(candidate.numeric.length);
  const linked = candidate.numeric.filter(
    (row) => row.freshBoundary !== null && row.freshBoundary !== undefined,
  );
  expectExactSet(
    linked.map(identity),
    boundaryContracts.map(([i]) => `${provenanceFile}:/native/cases/${i}`),
  );
  expect(candidate.counts.numericFreshBoundary).toBe(linked.length);
  expect(candidate.counts.numericWithoutFreshBoundary).toBe(
    candidate.numeric.length - linked.length,
  );
  for (const [index, getter, type, mode] of boundaryContracts) {
    const row = candidate.numeric.find(
      (row) => identity(row) === `${provenanceFile}:/native/cases/${index}`,
    )!;
    const link = row.freshBoundary!;
    expect(link.capture).toBe(nativeFile);
    expect(link.getter).toBe(getter);
    const matches = native.binary.physicalColumns.flatMap((value, i) =>
      value.type === type && value.mode === mode ? [i] : [],
    );
    expect(matches).toHaveLength(1);
    expectExactSet(
      link.pointers,
      ['binary', 'pinned'].map((side) => `/${side}/physicalColumns/${matches[0]}`),
    );
    for (const target of link.pointers) {
      expect(target.length).toBeGreaterThan(0);
      expect(pointer(native, target)).toMatchObject({ admitted: true, type, mode });
    }
  }
  for (const row of candidate.columns) {
    const old = pointer(legacyDocuments.get(row.file), row.pointer) as {
      type: string;
      mode: string;
    };
    const mode = old.mode === 'read-empty' ? 'read-null' : old.mode;
    const matches = native.binary.physicalColumns.flatMap((value, i) =>
      value.type === old.type && value.mode === mode ? [i] : [],
    );
    expect(matches).toHaveLength(1);
    const side = row.pointer.split('/')[1];
    expect(['binary', 'pinned']).toContain(side);
    expect(row.freshPointer).toBe(`/${side}/physicalColumns/${matches[0]}`);
  }
}
test('W12 finite pointer products and all twelve boundary targets are independently complete', () => {
  assertCoverage(map);
});
test('RV08 rejects a deleted physical pointer even when declared counts and file set survive', () => {
  const changed = structuredClone(map);
  changed.columns.splice(1, 1);
  expect(() => assertCoverage(changed)).toThrow();
});
test('RV08 rejects a duplicate numeric substitution with valid payload hash and unchanged count', () => {
  const changed = structuredClone(map);
  changed.numeric[1] = structuredClone(changed.numeric[0]!);
  expect(() => assertCoverage(changed)).toThrow();
});
test('RV08 rejects a removed measured link even when the declared twelve and185 remain', () => {
  const changed = structuredClone(map);
  Reflect.deleteProperty(
    changed.numeric.find((row) => row.freshBoundary)!,
    'freshBoundary',
  );
  expect(() => assertCoverage(changed)).toThrow();
});
test.each(['empty', 'duplicate', 'wrong-target', 'wrong-capture', 'wrong-getter'] as const)(
  'RV08 rejects malformed boundary %s',
  (kind) => {
    const changed = structuredClone(map),
      link = changed.numeric.find((row) => row.freshBoundary)!.freshBoundary!;
    if (kind === 'empty') link.pointers = [];
    if (kind === 'duplicate') link.pointers[1] = link.pointers[0]!;
    if (kind === 'wrong-target') link.pointers[0] = '/binary/physicalColumns/0';
    if (kind === 'wrong-capture')
      link.capture = 'docs/inventory/driver-column-value-reference.json';
    if (kind === 'wrong-getter') link.getter = 'column';
    expect(() => assertCoverage(changed)).toThrow();
  },
);
test('W12 all96 frozen physical pointers read actual native column counterparts without repairing legacy provenance', () => {
  assertCoverage(map);
  expect(map.counts.physicalPointers).toBe(96);
  expect([...new Set(map.columns.map((c) => c.file))].sort()).toEqual([...captures].sort());
  expect(sha256(readFileSync(map.nativeCapture.file))).toBe(map.nativeCapture.sha256);
  const legacy = new Map(captures.map((file) => [file, raw(file)]));
  for (const row of map.columns) {
    const old = pointer(legacy.get(row.file), row.pointer) as {
        type: string;
        mode: string;
        valueType: string | null;
        replyText: string | null;
      },
      fresh = pointer(native, row.freshPointer) as {
        admitted: boolean;
        mode: string;
        column: { javaClass: string; text: string };
        jdbc: { javaClass: string; text: string };
        operator: { javaClass: string; text: string };
      };
    expect(sha256(JSON.stringify(old))).toBe(row.payloadSha256);
    expect(fresh.admitted).toBe(true);
    expect(old.type).toBe(row.identity.type);
    expect(old.mode).toBe(row.identity.mode);
    expect(old.valueType).toBe(fresh.column.javaClass === 'null' ? null : fresh.column.javaClass);
    expect(old.replyText).toBe(fresh.column.javaClass === 'null' ? null : fresh.column.text);
    if (old.mode === 'read-empty') {
      expect(fresh.mode).toBe('read-null');
      expect(fresh.jdbc.javaClass).toBe('null');
      expect(fresh.operator).toMatchObject({ javaClass: 'java.lang.String', text: '' });
      expect(
        native.binary.physicalColumns.find((c) => c.type === 'DOUBLE' && c.mode === 'read-empty')!
          .admitted,
      ).toBe(false);
    }
    expect(row.legacyProvenanceRepaired).toBe(false);
    expect(row.scopeClosed).toBe(false);
  }
});
test('W12 all197 numeric identities retain precise remaining contracts with twelve actual typed boundaries, no blanket waiver', () => {
  assertCoverage(map);
  expect(map.numeric).toHaveLength(197);
  expect(map.counts.numericFreshBoundary).toBe(12);
  expect(map.counts.numericWithoutFreshBoundary).toBe(185);
  expect(map.counts.numericFullContractsClosed).toBe(0);
  expect(sha256(readFileSync(map.classification.file))).toBe(map.classification.sha256);
  expect([...new Set(map.numeric.map((r) => r.file))].sort()).toEqual([...numericCaptures].sort());
  const documents = new Map(numericCaptures.map((file) => [file, raw(file)]));
  for (const row of map.numeric) {
    const old = pointer(documents.get(row.file), row.pointer) as {
      javaClass: string;
      javaText: string;
    };
    expect(sha256(JSON.stringify(old))).toBe(row.payloadSha256);
    expect(row.scopeClosed).toBe(false);
    expect(row.remaining.length).toBeGreaterThan(40);
    if (row.freshBoundary)
      for (const at of row.freshBoundary.pointers) {
        const fresh = pointer(native, at) as Record<string, { javaClass: string; text: string }>,
          actual = fresh[row.freshBoundary.getter]!;
        expect(actual.javaClass).toBe(old.javaClass);
        expect(actual.text).toBe(old.javaText);
      }
  }
});
