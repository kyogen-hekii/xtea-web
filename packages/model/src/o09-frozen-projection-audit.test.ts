import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readerDeclarationMode, sha256, type Matrix } from '../../../tools/o09-comparison';
import audit from '../../../docs/inventory/o09-frozen-projection-audit-1118.json';
import evidence from '../../../docs/inventory/o09-reader-results-1118.json';
import numeric from '../../../docs/inventory/o09-numeric-classification-1118.json';
const root = resolve(import.meta.dirname, '../../..');
const bytes = (file: string) => {
  const stored = readFileSync(resolve(root, file));
  return file.endsWith('.gz') ? gunzipSync(stored) : stored;
};
const json = (file: string) => JSON.parse(bytes(file).toString());
const locate = (value: unknown, pointer: string): unknown =>
  pointer
    .split('/')
    .slice(1)
    .reduce((v, key) => (v as Record<string, unknown>)[key], value);
const counts = (items: string[]) =>
  Object.fromEntries(
    [...new Set(items)].map((key) => [key, items.filter((item) => item === key).length]),
  );

test('W20 actual complete reader statuses remain immutable evidence, never inverted native success or a gate', () => {
  expect(sha256(bytes(audit.frozen.snapshot))).toBe(audit.frozen.sha256);
  expect(audit.frozen.sha256).toBe(
    'b4cbc779a9ed3cad5ba392a756f465a65bf838f784e4c9027d2e95fa7a36fea2',
  );
  expect(sha256(bytes(audit.readerTip.snapshot))).toBe(audit.readerTip.matrixSha256);
  expect(sha256(bytes(audit.source.snapshot))).toBe(audit.source.sha256);
  expect(sha256(bytes(audit.readerEvidence.file))).toBe(audit.readerEvidence.sha256);
  expect(evidence.matrixSha256).toBe(audit.readerTip.matrixSha256);
  expect(evidence.integrationEligible).toBe(false);
  expect(evidence.suites).toBe(55);
  expect(evidence.passed).toBe(1772);
  expect(evidence.failed).toBe(0);
  expect(evidence.skipped).toBe(0);
  expect(evidence.units.flatMap((u) => u.assertions)).toHaveLength(evidence.passed);
  for (const unit of evidence.units) {
    expect(sha256(bytes(unit.snapshot))).toBe(unit.sha256);
    expect(unit.assertions.every((a) => a.status === 'passed')).toBe(true);
  }
  const tip = json(audit.readerTip.snapshot) as Matrix;
  expect([...new Set(tip.comparisons.map((c) => c.test.file))].sort()).toEqual(
    evidence.units.map((u) => u.file).sort(),
  );
  const inverted = new Set<string>();
  for (const comparison of tip.comparisons.filter((c) => c.expectedFailure)) {
    const unit = evidence.units.find((u) => u.file === comparison.test.file)!;
    expect(readerDeclarationMode(bytes(unit.snapshot).toString(), comparison.test.name)).toBe(
      'fails',
    );
    for (const assertion of unit.assertions.filter((a) =>
      new RegExp(comparison.test.pattern).test(a.fullName),
    ))
      inverted.add(unit.file + '::' + assertion.fullName);
  }
  expect(inverted.size).toBe(audit.summary.registeredInvertedStatuses);
  expect(inverted.size).toBe(230);
  expect(audit.summary.globalPassed).toBe(false);
});

test('W20 all 120 frozen named scopes retain exact owner expansion and distinguish assertion from provenance', () => {
  const frozen = json(audit.frozen.snapshot) as Matrix;
  expect(audit.comparisons.map((c) => c.id)).toEqual(frozen.comparisons.map((c) => c.id));
  expect(audit.comparisons).toHaveLength(120);
  expect(audit.groups).toHaveLength(20);
  const source = bytes(audit.source.snapshot).toString();
  for (const group of audit.groups) {
    expect(group.comparisonIds).toHaveLength(group.count);
    expect(source).toContain(group.owner);
    for (const id of group.comparisonIds)
      expect(
        group.patterns.some((pattern) =>
          pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : id === pattern,
        ),
      ).toBe(true);
  }
  expect(audit.groups.flatMap((g) => g.comparisonIds).sort()).toEqual(
    frozen.comparisons.map((c) => c.id).sort(),
  );
  for (const comparison of audit.comparisons) {
    const original = frozen.comparisons.find((c) => c.id === comparison.id)!;
    expect(comparison.frozenProjection).toBe(original.projection);
    expect(comparison.scopeClosed).toBe(false);
    const group = audit.groups.find((g) => g.id === comparison.ownerGroup)!;
    expect(group.comparisonIds).toContain(comparison.id);
    const unit = evidence.units.find((u) => u.file === comparison.reader.file)!;
    expect(unit.sha256).toBe(comparison.reader.sha256);
    const selected = unit.assertions.filter((a) =>
      new RegExp(comparison.reader.pattern).test(a.fullName),
    );
    expect(selected).toHaveLength(comparison.reader.count);
    expect(comparison.selected).toEqual(selected);
    if (comparison.expectedFailure) expect(comparison.assertionVerdict).toBe('diff');
    if (comparison.captureProvenanceErrors.length)
      expect(comparison.verdict).toBe('provenance-error');
    else expect(comparison.verdict).toBe(comparison.assertionVerdict);
  }
  expect(counts(audit.comparisons.map((c) => c.verdict))).toEqual(
    audit.summary.frozenComparisonVerdicts,
  );
  expect(audit.summary.frozenComparisonVerdicts).toEqual({
    'provenance-error': 26,
    match: 90,
    diff: 4,
  });
  expect(counts(audit.comparisons.map((c) => c.assertionVerdict))).toEqual(
    audit.summary.frozenAssertionScopeVerdicts,
  );
});

test('W20 every 3633 original case retains complete payload identity, scoped reader bridge and named residual owner', () => {
  const frozen = json(audit.frozen.snapshot) as Matrix,
    tip = json(audit.readerTip.snapshot) as Matrix;
  const inputs = new Map(
    audit.readerTip.captureInputs.map((input) => {
      expect(sha256(bytes(input.snapshot))).toBe(input.sha256);
      return [input.file, json(input.snapshot)] as const;
    }),
  );
  const raw = audit.captures.flatMap((c) => c.cases);
  expect(raw).toHaveLength(3633);
  expect(audit.captures).toHaveLength(24);
  for (const capture of audit.captures) {
    expect(sha256(bytes(capture.snapshot))).toBe(capture.sha256);
    const native = json(capture.snapshot),
      original = frozen.captures.find((c) => c.file === capture.file)!;
    expect(capture.cases.map((c) => c.id)).toEqual(original.caseIds);
    for (const item of capture.cases) {
      expect(item.owner).toMatch(/^W\d/);
      expect(item.scopeClosed).toBe(false);
      expect(sha256(JSON.stringify(locate(native, item.id)))).toBe(item.payloadSha256);
      for (const id of item.readers) {
        const reader = tip.comparisons.find((c) => c.id === id)!;
        expect(reader, id).toBeDefined();
        expect(
          reader.pointers.some(
            (pointer) =>
              pointer.split('/')[2] === item.id.split('/')[2] &&
              sha256(JSON.stringify(locate(inputs.get(reader.capture), pointer))) ===
                item.payloadSha256,
          ),
          capture.file + item.id + id,
        ).toBe(true);
      }
      if (item.verdict === 'match') expect(item.readers.length).toBeGreaterThan(0);
      if (capture.provenanceErrors.length && item.assertionVerdict !== 'unread')
        expect(item.qualifiedVerdict).toBe('provenance-error');
    }
  }
  expect(counts(raw.map((c) => c.verdict))).toEqual(audit.summary.frozenRawVerdicts);
  expect(counts(raw.map((c) => c.qualifiedVerdict))).toEqual(
    audit.summary.frozenQualifiedRawVerdicts,
  );
  expect(counts(raw.map((c) => c.assertionVerdict))).toEqual(
    audit.summary.frozenRawAssertionVerdicts,
  );
  expect(audit.summary.unknownCommandCaptures).toHaveLength(16);
  expect(
    raw
      .filter((c) => c.disposition === 'temporary-host-path-noncomparison')
      .every((c) => c.id.endsWith('/file')),
  ).toBe(true);
});

test('W20 all 197 numeric research cases keep source-restated, unshipped and interrupted boundaries distinct from allowed boxing', () => {
  expect(numeric.rows).toHaveLength(197);
  expect(
    numeric.rows.filter((r) => r.file.endsWith('number-provenance-reference.json')),
  ).toHaveLength(110);
  expect(numeric.rows.filter((r) => r.file.endsWith('number-shadow-oracle.json'))).toHaveLength(79);
  expect(numeric.rows.filter((r) => r.file.endsWith('xf300-key-boxing-blocker.json'))).toHaveLength(
    8,
  );
  for (const input of numeric.inputs) {
    const captured = audit.captures.find((c) => c.file === input.file)!;
    expect(input.sha256).toBe(captured.sha256);
  }
  expect(counts(numeric.rows.map((r) => r.category))).toEqual(numeric.categories);
  for (const row of numeric.rows) {
    const capture = audit.captures.find((c) => c.file === row.file)!;
    expect(row.payloadSha256).toBe(capture.cases.find((c) => c.id === row.pointer)!.payloadSha256);
    expect(row.originalCompatibilityPassed).toBe(false);
    expect(row.requiredSemantics.length).toBeGreaterThan(3);
    expect(row.next.length).toBeGreaterThan(30);
    if (row.category === 'unshipped-shadow-experiment-not-implementation')
      expect(row.allowedDifferenceDimensions).toEqual([]);
    if (row.category === 'source-restated-unexecuted-original-column')
      expect(row.identity.id).toMatch(/^NATIVE_/);
    if (
      row.category === 'interrupted-original-header-key-prefix' &&
      row.identity.id !== 'caller-double-zero'
    )
      expect(row.allowedDifferenceDimensions).toEqual([]);
  }
  expect(
    numeric.rows.filter((r) => r.category === 'source-restated-unexecuted-original-column'),
  ).toHaveLength(5);
  expect(numeric.scope).toContain('No D18/D19 candidate proved');
});
