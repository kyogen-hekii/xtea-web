import { expect, test } from 'vitest';
import {
  importedScanNodes,
  webDuplicateScanNodes,
} from '../../../tests/fixtures/definition-scan-nodes';
import { modelDocumentSchema } from './application';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  identifyScanScreenFields,
  mapScanScreenFields,
  previewDefinitionScan,
  resolveScanHit,
  scanDefinitions,
} from './definition-scan';

test('RV-01: promote Web screen fields once without mutation or fabricated native provenance', () => {
  const original = webDuplicateScanNodes().documents[0]!;
  const snapshot = JSON.stringify(original);
  const doc = identifyScanScreenFields(original);
  const identities: string[] = [];
  mapScanScreenFields(doc, (field) => {
    expect(field.sourceNodeId).toBeUndefined();
    expect(field.editorIdentity).toBeTruthy();
    identities.push(field.editorIdentity!);
    return field;
  });
  expect(new Set(identities).size).toBe(identities.length);
  expect(JSON.stringify(original)).toBe(snapshot);
  expect(doc.sourceTree).toBe(original.sourceTree);
  expect(identifyScanScreenFields(doc)).toBe(doc);
  expect(modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  const native = importedScanNodes().documents[0]!;
  const nativeSnapshot = JSON.stringify(native);
  expect(identifyScanScreenFields(native)).toBe(native);
  expect(JSON.stringify(native)).toBe(nativeSnapshot);
});

for (const [fnId, collection] of [
  ['L', 'filters'],
  ['R', 'fields'],
] as const) {
  test(`RV-01: duplicate Web ${collection} remain distinct through selective replacement, rename/reorder/deletion and reload`, () => {
    const doc = identifyScanScreenFields(webDuplicateScanNodes().documents[0]!);
    const matches = scanDefinitions(doc, 'Needle').filter(
      (row) =>
        row.owner.startsWith(`function:${fnId}/${collection}:`) &&
        row.attribute === 'FieldOptions_CAPTION',
    );
    expect(matches).toHaveLength(2);
    expect(new Set(matches.map((row) => row.owner)).size).toBe(2);
    expect(matches.every((row) => row.owner.includes(':web:'))).toBe(true);
    const second = matches[1]!;
    const preview = previewDefinitionScan(doc, 'Needle', 'Picked');
    preview.selectedPaths = [JSON.stringify(second.path)];
    preview.changes = preview.changes.filter(
      (row) => JSON.stringify(row.path) === JSON.stringify(second.path),
    );
    const replaced = applyDefinitionScan(doc, preview)!;
    const rows = replaced.functions.find((fn) => fn.id === fnId)![collection];
    expect(rows.map((row) => row.caption)).toEqual(['Needle first', 'Picked second']);
    expect(rows[1]!.options).toBe('CAPTION(Picked second)');
    const first = definitionScanEntries(replaced).find(
      (row) => row.owner === matches[0]!.owner && row.attribute === 'FieldOptions_CAPTION',
    )!;
    const renamed = editDefinitionScanEntry(replaced, first, 'Renamed first')!;
    const loaded = modelDocumentSchema.parse(JSON.parse(JSON.stringify(renamed)));
    const live = loaded.functions.find((fn) => fn.id === fnId)![collection];
    expect(live.map((row) => row.editorIdentity)).toEqual(rows.map((row) => row.editorIdentity));
    const hit = scanDefinitions(loaded, 'Renamed').find((row) => row.owner === first.owner)!;
    live.reverse();
    expect(resolveScanHit(loaded, hit)).toBe(false);
    expect(
      scanDefinitions(loaded, 'Renamed').find((row) => row.owner === first.owner)?.path,
    ).not.toEqual(hit.path);
    live[1]!.source = 'T.ID';
    if (collection === 'fields') live[1]!.tab = 'two';
    expect(scanDefinitions(loaded, 'Renamed').some((row) => row.owner === first.owner)).toBe(true);
    expect(
      definitionScanEntries(loaded).find(
        (row) => row.owner === second.owner && row.attribute === 'FieldOptions_CAPTION',
      )?.text,
    ).toBe('Picked second');
    live.splice(1, 1);
    expect(definitionScanEntries(loaded).some((row) => row.owner === first.owner)).toBe(false);
    expect(
      definitionScanEntries(loaded).find(
        (row) => row.owner === second.owner && row.attribute === 'FieldOptions_CAPTION',
      )?.text,
    ).toBe('Picked second');
    expect(live[0]!.editorIdentity).toBe(rows[1]!.editorIdentity);
    expect(live[0]!.sourceNodeId).toBeUndefined();
    if (collection === 'fields') expect(live[0]!.tab).toBe('two');
    expect(
      modelDocumentSchema
        .parse(JSON.parse(JSON.stringify(loaded)))
        .functions.find((fn) => fn.id === fnId)![collection],
    ).toEqual(live);
    expect(
      doc.functions.find((fn) => fn.id === fnId)![collection].map((row) => row.caption),
    ).toEqual(['Needle first', 'Needle second']);
  });
}

test('Web identity distinguishes even equal content; duplicate supplied identities still fail closed', () => {
  const original = webDuplicateScanNodes().documents[0]!;
  const filters = original.functions.find((fn) => fn.id === 'L')!.filters;
  filters[1] = { ...filters[0]! };
  const doc = identifyScanScreenFields(original);
  const rows = doc.functions.find((fn) => fn.id === 'L')!.filters;
  const captions = () =>
    definitionScanEntries(doc).filter(
      (row) =>
        row.owner.startsWith('function:L/filters:') && row.attribute === 'FieldOptions_CAPTION',
    );
  expect(captions()).toHaveLength(2);
  rows[1]!.editorIdentity = rows[0]!.editorIdentity;
  expect(captions()).toHaveLength(0);
});
