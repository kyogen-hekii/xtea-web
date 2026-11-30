import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { sha256 } from '../../../tools/o09-comparison';
import { definitionHistory, recordDefinition, travelDefinition, generateModelerDdl } from './index';
import {
  o09ModelerDefinition,
  editO09Modeler,
  invalidO09Modeler,
  o09ModelerProjection,
  type O09ModelerItem,
} from '../../../tests/fixtures/o09-modeler-outcomes';
import prepared from '../../../docs/inventory/o09-modeler-static-preparation-1118.json';
import audit from '../../../docs/inventory/o09-frozen-projection-audit-1118.json';
const normalize = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (_key, v) =>
      typeof v === 'number' && !Number.isFinite(v) ? { $o09NonFiniteNumber: String(v) } : v,
    ),
  );
// Keep the November 18 evidence frozen. For exact comparisons with today's helpers, add
// only the M2 bookmark marker and the imported fixture's one native box (no sample rows).
function withM2Provenance(
  snapshot: { diagrams: { id: string; nodes: { table: string }[] }[] },
  imported: boolean,
) {
  return {
    ...snapshot,
    modelerBookmarkProvenanceVersion: 1,
    diagrams: snapshot.diagrams.map((diagram) => ({
      ...diagram,
      nodes: diagram.nodes.map((box) =>
        imported && diagram.id === 'A' && box.table === 'P'
          ? { ...box, sourceNodeId: 'n17', samples: [] }
          : box,
      ),
    })),
  };
}

test('W16 exactly nine static Modeler entries retain source pin, NFCK denominator and X2 native release boundary', () => {
  expect(prepared.entries.map((e) => e.item)).toEqual([
    'M04',
    'M07',
    'M08',
    'M09',
    'M10',
    'M11',
    'M12',
    'M16',
    'M35',
  ]);
  const frozen = JSON.parse(
    gunzipSync(
      readFileSync(resolve(import.meta.dirname, '../../..', audit.frozen.snapshot)),
    ).toString('utf8'),
  );
  for (const entry of prepared.entries) {
    expect(entry.nativeExecuted).toBe(false);
    expect(entry.originalCompatibilityPassed).toBe(false);
    expect(entry.sourcePin).toBe('68f1535b1c5dd80a327dfced37be401ecd3093c9');
    expect(entry.sourceFileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256(entry.excerpt)).toBe(entry.excerptSha256);
    expect(entry.nativeVersion).toContain('held X2');
    expect(entry.excerpt.split('\n')).toHaveLength(entry.range[1]! - entry.range[0]! + 1);
    expect(entry.outcomes).toEqual(
      frozen.definitionAudits.find((a: { id: string }) => a.id === entry.item).outcomes,
    );
    expect(entry.prepared).toHaveLength(2);
    expect(entry.meaning.length).toBeGreaterThan(90);
  }
  expect(new Set(prepared.entries.map((e) => e.sourceFileSha256)).size).toBe(1);
});
for (const entry of prepared.entries)
  for (const item of entry.prepared)
    test(`W16 prepared Web-only fixture ${entry.item} imported=${item.imported}`, () => {
      const definition = o09ModelerDefinition(item.imported),
        before = definition.documents[0]!;
      // Import assigns a fresh container UUID; bind only that container, never model identities.
      if (item.imported) before.id = item.before.id;
      expect(normalize(before)).toEqual(withM2Provenance(item.before, item.imported));
      if (entry.item === 'M35') {
        const result = generateModelerDdl(before),
          invalid = structuredClone(before);
        invalid.domains!.entries.push(structuredClone(invalid.domains!.entries[0]!));
        const rejected = generateModelerDdl(invalid);
        expect('sql' in item && item.sql).toBe(result.sql);
        expect('invalidSql' in item && item.invalidSql).toBe(rejected.sql);
        expect(rejected.sql).toBe('');
        expect(rejected.diagnostics.length).toBeGreaterThan(0);
      } else {
        const id = entry.item as O09ModelerItem,
          edited = editO09Modeler(before, id),
          history = recordDefinition(definitionHistory(before), edited),
          undo = travelDefinition(history, 'undo'),
          redo = travelDefinition(undo, 'redo');
        if (!('edited' in item)) throw new Error('Missing archived edit and history fixtures');
        expect(normalize(edited)).toEqual(withM2Provenance(item.edited, item.imported));
        expect('projection' in item && item.projection).toEqual(o09ModelerProjection(edited, id));
        expect(normalize(invalidO09Modeler(edited, id))).toEqual(
          withM2Provenance(item.invalid, item.imported),
        );
        expect(normalize(undo.present)).toEqual(withM2Provenance(item.undo, item.imported));
        expect(normalize(redo.present)).toEqual(withM2Provenance(item.redo, item.imported));
      }
      expect(item.observedSide).toBe('actual-Web-helper-fixture-only-not-original-oracle');
    });
