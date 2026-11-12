import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import matrix from '../../../docs/inventory/o01-evidence.json';
import ledger from '../../../docs/inventory/capabilities.json';

// Documentation is executable inventory, not an alternative completion ledger.
// Only read literal, tracked repository paths; browser code is not a unit input.
test('O01 evidence accounts for every capability without turning gaps or refusals into passes', () => {
  expect(matrix.rows).toHaveLength(142);
  expect(matrix.ledgerCount).toBe(142);
  expect(matrix.rows.map((row) => row.id)).toEqual(ledger.items.map((item) => item.id));
  const evidence = new Set(Object.keys(matrix.evidence));
  const blockers = new Set(Object.keys(matrix.blockers));
  for (const [index, row] of matrix.rows.entries()) {
    const item = ledger.items[index]!;
    expect(row.acceptance, row.id).toBe(item.acceptance);
    expect(row.sources, row.id).toEqual(item.sources);
    expect(row.compatibility, row.id).toBe('unverified');
    expect(row.genericity, row.id).toBe(row.evidence.length ? 'partial-exercise' : 'not-exercised');
    expect(row.gap.length, row.id).toBeGreaterThan(30);
    expect(existsSync(resolve(row.ownerContract)), row.id).toBe(true);
    expect(Object.keys(row.evidenceNotes), row.id).toEqual(row.evidence);
    expect(Object.keys(row.dependencyNotes), row.id).toEqual(row.dependencies);
    for (const note of Object.values(row.evidenceNotes))
      expect(String(note).length, row.id).toBeGreaterThan(30);
    for (const id of row.evidence) expect(evidence.has(id), row.id + ':' + id).toBe(true);
    for (const id of row.dependencies) expect(blockers.has(id), row.id + ':' + id).toBe(true);
    expect(new Set(row.evidence), row.id).toEqual(
      new Set(
        Object.entries(matrix.evidence)
          .filter(([, proof]) => new Set<string>(proof.supports).has(row.id))
          .map(([id]) => id),
      ),
    );
    expect(new Set(row.dependencies), row.id).toEqual(
      new Set(
        Object.entries(matrix.blockers)
          .filter(([, blocker]) => new Set<string>(blocker.affected).has(row.id))
          .map(([id]) => id),
      ),
    );
  }
  for (const [id, blocker] of Object.entries(matrix.blockers)) {
    expect(blocker.required.length, id).toBeGreaterThan(50);
    expect(existsSync(resolve(blocker.reference)), id).toBe(true);
    expect(Object.keys(blocker.rowRequirements), id).toEqual(blocker.affected);
    for (const [affected, requirement] of Object.entries(blocker.rowRequirements)) {
      expect(String(requirement).length, affected).toBeGreaterThan(30);
      const row = matrix.rows.find((row) => row.id === affected)!;
      expect(row.dependencies, affected).toContain(id);
      expect(Object.entries(row.dependencyNotes), affected).toContainEqual([id, requirement]);
    }
    expect(blocker.affected, id).toContain('O01');
  }
  expect(Object.keys(matrix.blockers)).toEqual([
    'R21-native',
    'U17',
    'S19-lifetimes',
    'I04-I05-external',
    'S12-grants',
    'R02-timer',
    'native-grammar-SQL',
    'original-environment',
    'Mac-recovery',
    'U04-range-keys',
    'S26-host-path',
    'S27-http-provider',
    'O02-schema-ownership',
  ]);
});

test('O01 semantic audit keeps direct R22/field assertions and concrete owner dependencies', () => {
  const row = (id: string) => matrix.rows.find((item) => item.id === id)!;
  expect(row('R22').evidence).toEqual(['r22Browser', 'r22DeleteOrder']);
  expect(row('R22').evidenceNotes.r22Browser).toContain('AS numeric totals 3/13/3/0');
  expect(row('R22').gap).toContain('not every AS/async/native input combination');
  expect(row('S03').evidence).toEqual(['fieldNulls', 'fieldDraft']);
  const required = {
    S03: ['S19-lifetimes', 'U17'],
    S09: ['I04-I05-external'],
    R30: ['R02-timer'],
    E08: ['I04-I05-external', 'U04-range-keys'],
    R14: ['S19-lifetimes', 'I04-I05-external', 'S27-http-provider'],
    R27: ['I04-I05-external', 'native-grammar-SQL'],
    R31: ['R21-native', 'S26-host-path'],
    S23: ['S26-host-path'],
    O02: ['I04-I05-external', 'U04-range-keys', 'O02-schema-ownership'],
  };
  for (const [id, dependencies] of Object.entries(required))
    expect(row(id).dependencies, id).toEqual(expect.arrayContaining(dependencies));
  // Fixture ingredients alone are not editing evidence. The new model-start
  // browser case actually constructs compound PKs and their domain-based FAMILY.
  expect(row('M09').evidence).toEqual(['modelStart', 'nativeModelJourney']);
  expect(row('M10').evidence).toEqual(['modelStart']);
  expect(matrix.evidence.modelStart.scope).toContain('six explicit SQL domains');
  expect(matrix.evidence.authoredModelJourney.scope).toContain('E02 preview/convert');
  expect(matrix.evidence.authoredModelJourney.scope).toContain('UI A08 input, original unchanged');
  expect(matrix.evidence.authoredModelJourney.scope).toContain(
    'do not exhaust whole O01/native grammar',
  );
  for (const id of [
    'E01',
    'E02',
    'E11',
    'R09',
    'R10',
    'R15',
    'R20',
    'R29',
    'R32',
    'S16',
    'O01',
    'O02',
    'O03',
  ])
    expect(row(id).evidence, id).toContain('authoredModelJourney');
  for (const id of ['R09', 'R10']) expect(row(id).evidence).toContain('nativeModelJourney');
  expect(matrix.evidence.nativeModelJourney.scope).toContain(
    'distinct XF110 selection/edit/update',
  );
  expect(row('R10').evidenceNotes.nativeModelJourney).toContain('after restore');
  expect(matrix.evidence.nativeModelJourney.scope).toContain(
    'readOnly observations bypass initialization/recovery',
  );
  for (const id of ['M07', 'E06', 'E10', 'E19', 'R14', 'O04'])
    expect(row(id).evidence, id).toEqual([]);
  expect(matrix.evidence.r22Browser.origin).toBe('extended-owner');
  expect(matrix.evidence.r22Browser.execution).toBe('focused-browser');
  expect(matrix.evidence.r22DeleteOrder.execution).toBe('fresh-owner-unit');
});

test.each([
  {
    id: 'E14',
    dependency: 'native-grammar-SQL',
    reasons: ['native script grammar', 'E18 parse-only SQL predicate adapter'],
  },
  {
    id: 'S08',
    dependency: 'U04-range-keys',
    reasons: ['U04 RangeKey application/expiry/reference-order contract'],
  },
] as const)(
  'O01 $id retains its concrete $dependency prerequisite',
  ({ id, dependency, reasons }) => {
    const row = matrix.rows.find((item) => item.id === id)!;
    const blocker = matrix.blockers[dependency];
    expect(row.dependencies).toContain(dependency);
    const requirement = row.dependencyNotes[dependency];
    for (const reason of reasons) expect(requirement).toContain(reason);
    expect(blocker.affected).toContain(id);
    expect(blocker.rowRequirements).toHaveProperty(id, requirement);
  },
);

test('O01 evidence selectors have explicit scopes and historical comparisons remain valid JSON', () => {
  for (const [id, evidence] of Object.entries(matrix.evidence)) {
    // Do not read browser specs/support in units: they are excluded gate unit inputs.
    // A selector is a declaration, not execution. Focused browser reports prove runs.
    expect(evidence.file, id).toMatch(/\.(spec|test)\.ts$/);
    expect(evidence.case.length, id).toBeGreaterThan(20);
    expect(evidence.scope.length, id).toBeGreaterThan(50);
    expect(['new-o01', 'extended-owner', 'existing-owner'], id).toContain(evidence.origin);
    expect(evidence.execution, id).toBe(
      evidence.file.endsWith('.spec.ts') ? 'focused-browser' : 'fresh-owner-unit',
    );
  }
  for (const source of matrix.sourceComparisons) {
    expect(existsSync(resolve(source)), source).toBe(true);
    expect(() => JSON.parse(readFileSync(resolve(source), 'utf8')), source).not.toThrow();
  }
});
