import { expect, test } from 'vitest';
import { editERSample, newDocument, newTable, sampleAt, sampleTimeline } from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from './index';

const xml = `<System Name="Samples"><Subsystem ID="D"><SubsystemTable TableID="P" BoxPosition="10,10"><Instance SortKey="0" Text="1|parent#EOL#2|parent" Custom="stay"><Future Value="keep"/></Instance><Other/><Instance SortKey="3" Text=""/></SubsystemTable><SubsystemTable TableID="C" BoxPosition="100,10"><Instance SortKey="1" Text="1|child"/></SubsystemTable></Subsystem><Subsystem ID="E"><SubsystemTable TableID="P" ShowInstance="true" Instance="legacy"/></Subsystem><Table ID="P"/><Table ID="C"/></System>`;
function imported(text = xml) {
  const { bundle, sources } = importLegacyFiles({
    name: 'ER',
    files: [{ name: 'er.xead', base64: Buffer.from(text).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('diagram-local snapshots play synchronously, carry forward and allow clearing', () => {
  const doc = imported();
  const first = sampleTimeline(doc, doc.diagrams[0]!);
  const other = sampleTimeline(doc, doc.diagrams[1]!);
  expect(first.problems).toEqual([]);
  expect(first.last).toBe(3);
  expect(sampleAt(first.tracks.get('P'), 1)).toBe('1|parent\n2|parent');
  expect(sampleAt(first.tracks.get('C'), 0)).toBeUndefined();
  expect(sampleAt(first.tracks.get('C'), 3)).toBe('1|child');
  expect(sampleAt(first.tracks.get('P'), 3)).toBe('');
  expect(sampleAt(other.tracks.get('P'), 0)).toBe('legacy');
});

test('old projections, edits, unknown metadata, delete and every native sample round-trip', () => {
  const original = imported();
  const old = {
    ...original,
    diagrams: original.diagrams.map((diagram) => ({
      ...diagram,
      nodes: diagram.nodes.map((node) => ({
        ...node,
        sourceNodeId: undefined,
        samples: undefined,
      })),
    })),
  };
  expect(sampleTimeline(old, old.diagrams[0]!).last).toBe(3);
  let doc = editERSample(old, 'D', 'P', 0, { sortKey: '1', text: '田中\n鈴木' });
  doc = editERSample(doc, 'D', 'C', undefined, { sortKey: '2', text: 'second' });
  doc = editERSample(doc, 'D', 'C', 0, undefined);
  doc = editERSample(doc, 'E', 'P', 0, undefined);
  expect(doc.sourceTree).toBe(original.sourceTree);
  const exported = exportNativeDefinitionsXml(doc);
  expect(exported).toContain(
    'Custom="stay"><Future Value="keep"></Future></Instance><Other></Other>',
  );
  const loaded = imported(exported);
  const timeline = sampleTimeline(loaded, loaded.diagrams[0]!);
  expect(sampleAt(timeline.tracks.get('P'), 1)).toBe('田中\n鈴木');
  expect(sampleAt(timeline.tracks.get('C'), 1)).toBeUndefined();
  expect(sampleAt(timeline.tracks.get('C'), 2)).toBe('second');
  expect(sampleTimeline(loaded, loaded.diagrams[1]!).tracks.size).toBe(0);
});

test('reject duplicate/malformed frame edits without mutating the document; retain malformed import for repair', () => {
  const doc = imported(xml.replace('SortKey="3"', 'SortKey="bad"'));
  expect(sampleTimeline(doc, doc.diagrams[0]!).problems).toHaveLength(1);
  expect(() => editERSample(doc, 'D', 'P', 1, { sortKey: '00', text: 'dup' })).toThrow(/重複/);
  expect(() => editERSample(doc, 'D', 'P', 1, { sortKey: '3', text: '#EOL#' })).toThrow(/予約語/);
  expect(doc.diagrams[0]!.nodes[0]!.samples![1]!.sortKey).toBe('bad');
  const repaired = editERSample(doc, 'D', 'P', 1, { sortKey: '3', text: '' });
  expect(sampleTimeline(repaired, repaired.diagrams[0]!).problems).toEqual([]);
});

test('the public xead exporter emits edited snapshots in a native-readable model', () => {
  const native = imported(
    `<System Name="Native export"><Subsystem ID="1"><SubsystemTable TableID="3" BoxPosition="10,10" ExtDivLoc="600"><Instance SortKey="0" Text="old"/></SubsystemTable></Subsystem><TableType ID="2"/><DataType ID="6" BasicType="String" Length="20" Decimal="0"/><Table ID="3" SubsystemID="1" TableTypeID="2"><TableField ID="5" DataTypeID="6" SortKey="0010"/><TableKey ID="4" Type="PK"><TableKeyField FieldID="5" SortKey="0010"/></TableKey></Table></System>`,
  );
  const edited = editERSample(native, '1', '3', 0, { sortKey: '2', text: 'new\nexample' });
  const loaded = imported(exportLegacyDocumentXml(edited));
  expect(sampleTimeline(loaded, loaded.diagrams[0]!).tracks.get('3')?.get(2)).toBe('new\nexample');
});

test('a Web-created box exports samples using the same native representation', () => {
  let doc = newDocument('design', 'W', 'Web');
  doc.groups = [{ id: 'A', name: 'Area' }];
  doc.tables = [{ ...newTable('T', 'Table'), group: 'A' }];
  doc.diagrams = [
    {
      id: 'A',
      name: 'Area',
      attributes: {},
      relations: [],
      nodes: [{ table: 'T', attributes: {}, instance: '', visible: true, x: 0, y: 0 }],
    },
  ];
  doc = editERSample(doc, 'A', 'T', undefined, { sortKey: '2', text: 'new example' });
  const loaded = imported(exportNativeDefinitionsXml(doc));
  expect(sampleAt(sampleTimeline(loaded, loaded.diagrams[0]!).tracks.get('T'), 2)).toBe(
    'new example',
  );
});
