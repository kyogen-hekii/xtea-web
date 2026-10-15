import { expect, test } from 'vitest';
import {
  importedScanNodes,
  newScanNodes,
  webDuplicateScanNodes,
} from '../../../tests/fixtures/definition-scan-nodes';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  modelDocumentSchema,
  previewDefinitionScan,
  resolveScanHit,
  scanDefinitions,
  optionTokens,
  identifyScanScreenFields,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';

for (const [kind, fixture] of [
  ['native', importedScanNodes],
  ['new', newScanNodes],
] as const) {
  test(`${kind}: every newly canonical E11 target is scanned and editable, atomically replaced and reloaded`, () => {
    const doc = fixture().documents[0]!;
    const source = doc.sourceTree;
    const entries = definitionScanEntries(doc);
    for (const path of [
      ['batchFields', 0, 'caption'],
      ['batchFields', 0, 'options'],
      ['tabs', 0, 'caption'],
      ['fields', kind === 'native' ? 1 : 0, 'options'],
      ['phrases', 0, 'attributes', 'Value'],
      ['details', 0, 'columns', 0, 'caption'],
      ['addRowList', 'columns', 0, 'options'],
      ['addRowList', 'buttons', 0, 'caption'],
    ])
      expect(
        entries.some(
          (row) => JSON.stringify(row.path.slice(-path.length)) === JSON.stringify(path),
        ),
      ).toBe(true);
    expect(entries.some((row) => row.owner === 'group:G' && row.attribute === 'Descriptions')).toBe(
      true,
    );
    expect(scanDefinitions(doc, '東京').length).toBeGreaterThan(12);
    for (const entry of entries.filter(
      (row) => row.scope === 'function' && row.text.includes('東京'),
    )) {
      const preview = previewDefinitionScan(doc, '東京', 'Selected');
      preview.selectedPaths = [JSON.stringify(entry.path)];
      preview.changes = preview.changes.filter(
        (row) => JSON.stringify(row.path) === JSON.stringify(entry.path),
      );
      const selected = applyDefinitionScan(doc, preview)!;
      expect(selected).not.toBeNull();
      expect(
        definitionScanEntries(selected).find(
          (row) => JSON.stringify(row.path) === JSON.stringify(entry.path),
        )!.text,
      ).toBe(entry.text.replaceAll('東京', 'Selected'));
      expect(selected.sourceTree).toBe(source);
      const stale = structuredClone(doc);
      stale.name += ' newer';
      expect(applyDefinitionScan(stale, preview)).toBeNull();
    }
    const replaced = applyDefinitionScan(doc, previewDefinitionScan(doc, '東京', '$&'))!;
    expect(replaced).not.toBeNull();
    expect(scanDefinitions(replaced, '東京')).toHaveLength(0);
    expect(replaced.functions.find((fn) => fn.id === 'B')!.batchFields![0]).toMatchObject({
      caption: '$& batch',
      options: 'CAPTION($& batch),COMMENT($& ' + (kind === 'native' ? 'comment' : 'note') + ')',
    });
    const tab = replaced.functions.find((fn) => fn.id === 'R')!.tabs![0]!;
    expect(tab.caption).toBe('$& tab');
    if (kind === 'native')
      expect(tab.attributes).toMatchObject({ Caption: '$& tab', Future: 'tab' });
    const loaded = modelDocumentSchema.parse(JSON.parse(JSON.stringify(replaced)));
    expect(loaded).toEqual(replaced);
    expect(loaded.sourceTree).toBe(source);
    const entry = definitionScanEntries(loaded).find(
      (row) => row.owner.startsWith('function:B/batchFields:') && row.attribute === 'FieldOptions',
    )!;
    const edited = editDefinitionScanEntry(loaded, entry, 'CAPTION(京都),HIDDEN,COMMENT(keep)')!;
    expect(edited.functions.find((fn) => fn.id === 'B')!.batchFields![0]).toMatchObject({
      caption: '京都',
      visible: false,
    });
    expect(editDefinitionScanEntry(loaded, entry, 'CAPTION(broken(')).toBeNull();
    expect(editDefinitionScanEntry(loaded, entry, '\u0000')).toBeNull();
    expect(applyDefinitionScan(doc, previewDefinitionScan(doc, '東京', '\u0000'))).toBeNull();
    const button = definitionScanEntries(doc).find(
      (row) => row.owner.includes('/addRowList/button:') && row.attribute === 'action',
    )!;
    expect(editDefinitionScanEntry(doc, button, 'CALL(MISSING)')).toBeNull();
    expect(doc.sourceTree).toBe(source);
    expect(scanDefinitions(doc, '東京').length).toBeGreaterThan(12);
  });
  test(`${kind}: new node results fail closed after edit/reorder/deletion; owners remain stable`, () => {
    const doc = fixture().documents[0]!;
    const hit = scanDefinitions(doc, '東京').find((row) =>
      row.owner.startsWith('function:P/phrase:'),
    )!;
    expect(resolveScanHit(doc, hit)).toBe(true);
    const report = doc.functions.find((fn) => fn.id === 'P')!;
    report.phrases!.reverse();
    expect(resolveScanHit(doc, hit)).toBe(false);
    const fresh = scanDefinitions(doc, '東京').find((row) => row.owner === hit.owner)!;
    expect(fresh.path).not.toEqual(hit.path);
    expect(resolveScanHit(doc, fresh)).toBe(true);
    const edited = editDefinitionScanEntry(doc, fresh, '京都 phrase')!;
    expect(resolveScanHit(edited, fresh)).toBe(false);
    report.phrases!.splice(1, 1);
    expect(definitionScanEntries(doc).some((row) => row.owner === hit.owner)).toBe(false);
  });
}

test('RV-01: Web duplicate identities persist in JSON but never pretend to be native provenance or leak into XML', () => {
  const original = importedScanNodes().documents[0]!;
  const web = webDuplicateScanNodes().documents[0]!;
  const record = original.functions.find((fn) => fn.id === 'R')!;
  const nativeFields = structuredClone(record.fields);
  record.filters = structuredClone(web.functions.find((fn) => fn.id === 'L')!.filters);
  record.fields.push(
    ...web.functions
      .find((fn) => fn.id === 'R')!
      .fields.map((field, index) => ({ ...field, tab: record.tabs![index]!.id })),
  );
  const source = original.sourceTree;
  const doc = identifyScanScreenFields(original);
  const loaded = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  const after = loaded.functions.find((fn) => fn.id === 'R')!;
  expect(after.fields.slice(0, nativeFields.length)).toEqual(nativeFields);
  const webFields = [...after.filters, ...after.fields.slice(nativeFields.length)];
  expect(webFields.every((field) => field.editorIdentity && field.sourceNodeId === undefined)).toBe(
    true,
  );
  const xml = exportRuntimeFunctionsXml(loaded);
  expect(xml).not.toContain('editorIdentity');
  for (const field of webFields) expect(xml).not.toContain(field.editorIdentity!);
  const { bundle, sources } = importLegacyFiles({
    name: 'identity export',
    files: [{ name: 'identities.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const again = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const imported = again.functions.find((fn) => fn.id === 'R')!;
  expect(imported.filters.map((field) => field.caption)).toEqual(['Needle first', 'Needle second']);
  expect(
    imported.fields
      .filter((field) => field.caption.startsWith('Needle'))
      .map((field) => field.caption),
  ).toEqual(['Needle first', 'Needle second']);
  expect(loaded.sourceTree).toBe(source);
  expect(original.sourceTree).toBe(source);
});

test('native scanned projections export/reimport without stale aliases, unknown loss or source mutations', () => {
  const doc = importedScanNodes().documents[0]!;
  const original = structuredClone(doc);
  const changed = applyDefinitionScan(doc, previewDefinitionScan(doc, '東京', '京都'))!;
  const xml = exportRuntimeFunctionsXml(
    modelDocumentSchema.parse(JSON.parse(JSON.stringify(changed))),
  );
  const { bundle, sources } = importLegacyFiles({
    name: 'again',
    files: [{ name: 'again.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const again = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  expect(scanDefinitions(again, '東京', 'function')).toHaveLength(0);
  for (const fn of changed.functions) {
    const after = again.functions.find((row) => row.id === fn.id)!;
    expect(after.batchFields?.map((row) => optionTokens(row.options).sort())).toEqual(
      fn.batchFields?.map((row) => optionTokens(row.options).sort()),
    );
    expect(after.tabs?.map((row) => row.caption)).toEqual(fn.tabs?.map((row) => row.caption));
    expect(after.phrases?.map((row) => row.attributes.Value)).toEqual(
      fn.phrases?.map((row) => row.attributes.Value),
    );
    expect(after.details.map((row) => row.name)).toEqual(fn.details.map((row) => row.name));
  }
  expect(xml).toContain('token="batch"');
  expect(xml).toContain('Future="tabfield"');
  expect(xml).toContain('token="phrase"');
  expect(doc).toEqual(original);
  expect(changed.sourceTree).toBe(doc.sourceTree);
  expect(changed.groups[0]!.attributes).toMatchObject({
    Descriptions: '京都 description',
    Remarks: '京都 remarks',
    Future: 'group',
  });
});
