import { expect, test } from 'vitest';
import {
  applyScanReplacement,
  canvasStyles,
  hydrateModelerBookmarkProvenance,
  previewScanReplacement,
  scanBookmarkOwners,
  scanHits,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from './index';

function load(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Scan',
    files: [{ name: 'scan.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('extension text edits survive save schema, native exchange and mixed-content order without changing IDs or source', () => {
  const doc = load(
    '<System Name="Scan"><Extra ID="old" Description="old">old <Nested>old</Nested><!--keep--> after</Extra></System>',
  );
  const hits = scanHits(doc, 'old');
  expect(hits).toHaveLength(3);
  const preview = previewScanReplacement(doc, 'old', 'new & safe', hits)!;
  const updated = applyScanReplacement(doc, preview, 'old', 'new & safe')!;
  expect(updated.sourceTree).toBe(doc.sourceTree);
  expect(applyScanReplacement({ ...doc, name: 'Other' }, preview, 'old', 'new & safe')).toBeNull();
  const xml = exportLegacyDocumentXml(updated);
  expect(xml).toContain(
    'ID="old" Description="new &amp; safe">new &amp; safe <Nested>new &amp; safe</Nested><!--keep--> after',
  );
  expect(scanHits(load(xml), 'new & safe')).toHaveLength(3);
});

test('indexes and updates sample rows, nested key components and labeled extension prose independently', () => {
  const doc = load(
    '<System Name="Scan"><Subsystem ID="S"><SubsystemTable TableID="T"><Instance SortKey="1" Text="needle#EOL#second"/></SubsystemTable></Subsystem><Table ID="T" Name="Table" SubsystemID="S"><TableField ID="X"/><TableKey ID="k" Type="XK"><TableKeyField FieldID="X" UserRemarks="needle"/></TableKey></Table><Extra UserLabel="needle" TargetID="needle"/></System>',
  );
  const hits = scanHits(doc, 'needle');
  expect(hits.map(({ address }) => address.collection).sort()).toEqual([
    'erSamples',
    'keyComponents',
    'nativeExtension',
  ]);
  const preview = previewScanReplacement(doc, 'needle', 'changed', hits)!;
  const updated = applyScanReplacement(doc, preview, 'needle', 'changed')!;
  const xml = exportNativeDefinitionsXml(updated);
  expect(xml).toContain('Text="changed#EOL#second"');
  expect(xml).toContain('UserRemarks="changed"');
  expect(xml).toContain('TargetID="needle"');
  expect(scanHits(load(xml), 'changed')).toHaveLength(3);
});

test('duplicate native relationship IDs keep distinct bookmarks and text writeback after reorder', () => {
  const doc = load(
    '<System><Relationship ID="7" ExistWhen1="alpha"/><Relationship ID="7" ExistWhen1="beta"/></System>',
  );
  const [hit] = scanHits(doc, 'beta');
  expect(hit?.address.collection).toBe('relationships');
  expect(
    scanBookmarkOwners(doc).filter(({ collection }) => collection === 'relationships'),
  ).toHaveLength(2);
  doc.relationships.reverse();
  const preview = previewScanReplacement(doc, 'beta', 'replaced', [hit!])!;
  const updated = applyScanReplacement(doc, preview, 'beta', 'replaced')!;
  expect(updated.relationships.map((row) => row.attributes.ExistWhen1)).toEqual([
    'replaced',
    'alpha',
  ]);
});

test('disjoint replacements rebase canvas styles without clearing the styled text between them', () => {
  const xml =
    '<System Name="Scan"><Function ID="F"><IOPanel ID="1" Name="Form" ImageText="x#EOL#KEEP#EOL#x"><IOPanelStyle Value="2,6,UL"/></IOPanel></Function></System>';
  const doc = load(xml);
  const hits = scanHits(doc, 'x', true, ['IOPanel']);
  expect(hits.map((hit) => hit.start)).toEqual([0, 7]);
  const preview = previewScanReplacement(doc, 'x', 'abc', hits, true)!;
  const next = applyScanReplacement(doc, preview, 'x', 'abc', true)!;
  expect(canvasStyles(next, hits[0]!.address.ids[0]!)[0]?.attributes.Value).toBe('4,8,UL');
  expect(exportNativeDefinitionsXml(next)).toContain('ImageText="abc#EOL#KEEP#EOL#abc"');
  const malformed = load(xml.replace('2,6,UL', '2,6,Unsupported'));
  expect(
    previewScanReplacement(malformed, 'x', 'abc', scanHits(malformed, 'x', true), true),
  ).toBeNull();
});

test('scans retained prose on projected owners and independently edits repeated menu options', () => {
  const doc = load(
    '<System><Function ID="2" Name="Open"/><Menu ID="1"><Option Index="1" FunctionID="2" OptionName="Keep"/><Option Index="2" FunctionID="2" OptionName="Find option"/></Menu><Department ID="3" Name="Owner" Descriptions="Find canonical" Review_Remarks="ignored" UserRemarks="Find extension"/></System>',
  );
  expect(
    scanHits(doc, 'Find ')
      .map((hit) => hit.address.collection)
      .sort(),
  ).toEqual(['menuOptions', 'nativeDefinitions', 'nativeExtension']);
  doc.menus[0]!.options!.reverse();
  const hits = scanHits(doc, 'Find ');
  const updated = applyScanReplacement(
    doc,
    previewScanReplacement(doc, 'Find ', 'Fixed ', hits)!,
    'Find ',
    'Fixed ',
  )!;
  const output = exportNativeDefinitionsXml(updated);
  expect(output).toContain('OptionName="Fixed option"');
  expect(output).toContain('OptionName="Keep"');
  expect(output).toContain('UserRemarks="Fixed extension"');
  expect(output).toContain('Descriptions="Fixed canonical"');
  expect(updated.sourceTree).toBe(doc.sourceTree);
});

test('older snapshots recover unique duplicate-key and box signatures; indistinguishable owners still refuse exchange', () => {
  const xml =
    '<System Name="Scan"><Subsystem ID="S"><SubsystemTable TableID="T" Instance="first"/><SubsystemTable TableID="T" Instance="second"/></Subsystem><Table ID="T" Name="Table"><TableField ID="X"/><TableKey ID="1" Type="SK" Hint="first"/><TableKey ID="1" Type="SK" Hint="second"/></Table></System>';
  const old = (doc: ReturnType<typeof load>) => {
    delete doc.modelerBookmarkProvenanceVersion;
    for (const key of doc.tables[0]!.keys) delete key.sourceNodeId;
    for (const box of doc.diagrams[0]!.nodes) delete box.sourceNodeId;
    return doc;
  };
  const doc = old(load(xml));
  doc.tables[0]!.keys.reverse();
  doc.diagrams[0]!.nodes.reverse();
  const hydrated = hydrateModelerBookmarkProvenance(doc);
  expect(
    scanBookmarkOwners(hydrated).filter((address) => address.collection === 'keys'),
  ).toHaveLength(2);
  expect(
    scanHits(hydrated, 'second').some((hit) => hit.address.collection === 'diagramNodes'),
  ).toBe(true);
  expect(exportNativeDefinitionsXml(doc)).toContain('Hint="second"');
  const ambiguous = old(load(xml.replace('Hint="second"', 'Hint="first"')));
  expect(() => exportNativeDefinitionsXml(ambiguous)).toThrow(/ambiguous TableKey source/);
});
