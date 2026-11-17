import { expect, test } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import ledger from '../../../docs/inventory/o09-operational-counterparts.json';
import current from '../../../docs/inventory/o09-comparisons.json';
const root = resolve(import.meta.dirname, '../../..');
test('W18 every frozen operational NFCK selector has a bounded counterpart or explicit pending/new contract disposition', () => {
  const bytes = execFileSync(
      'git',
      ['show', ledger.frozen.revision + ':docs/inventory/o09-comparisons.json'],
      { cwd: root, maxBuffer: 33554432 },
    ),
    frozen = JSON.parse(bytes.toString());
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(ledger.frozen.sha256);
  expect(ledger.frozen.sha256).toBe(
    'b4cbc779a9ed3cad5ba392a756f465a65bf838f784e4c9027d2e95fa7a36fea2',
  );
  const ids = ['I05', 'R31', 'E22', 'O01', 'O02', 'O03', 'O05', 'O07', 'O08', 'O09', 'O10'];
  expect(ledger.rows).toHaveLength(44);
  expect(new Set(ledger.rows.map((r) => r.item + ':' + r.outcome)).size).toBe(44);
  for (const item of ids)
    for (const outcome of ['normal', 'failure', 'cancel', 'conflict']) {
      const row = ledger.rows.find((r) => r.item === item && r.outcome === outcome)!;
      expect(row, item + outcome).toBeDefined();
      const slot = frozen.definitionAudits.find((a: { id: string }) => a.id === item).outcomes[
        outcome
      ];
      expect(row.selectorKeys).toEqual(slot.selectors ?? []);
      expect(row.frozenState).toBe(slot.state);
      expect(row.frozenReason).toBe(slot.reason);
      expect(row.originalCompatibilityPassed).toBe(false);
      expect(row.sources.length).toBeGreaterThan(1);
      expect(row.boundary.length).toBeGreaterThan(120);
      expect(row.next.length).toBeGreaterThan(30);
      for (const selector of row.selectors) {
        const baseline = frozen.definitionSelectors[selector.key];
        const { key, ...recorded } = selector;
        expect(recorded).toEqual(baseline);
        const active = current.definitionSelectors[key as keyof typeof current.definitionSelectors];
        expect(active.file).toBe(baseline.file);
        expect(active.name).toBe(baseline.name);
        expect(active.pattern).toBe(baseline.pattern);
        expect(active.count).toBe(baseline.count);
        expect(readFileSync(resolve(root, active.file), 'utf8')).toContain(active.name);
      }
      for (const reference of row.nativeEvidence) {
        if (reference.startsWith('docs/'))
          expect(existsSync(resolve(root, reference.split(':')[0]!)), reference).toBe(true);
        else
          expect(
            current.comparisons.some((c) => c.id === reference),
            reference,
          ).toBe(true);
      }
    }
  expect(
    ledger.rows
      .filter((r) => r.classification === 'source-not-applicable')
      .map((r) => r.item + ':' + r.outcome),
  ).toEqual(['O10:cancel']);
  expect(
    ledger.rows
      .filter((r) => r.item === 'O07')
      .every((r) => r.classification.startsWith('pending-native')),
  ).toBe(true);
  expect(
    ledger.rows.filter((r) => r.item === 'O01').every((r) => r.next.includes('dedicated')),
  ).toBe(true);
  expect(
    ledger.rows
      .filter((r) => r.item === 'O10')
      .every((r) => r.boundary.includes('D9 defers final')),
  ).toBe(true);
});
