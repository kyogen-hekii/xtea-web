import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  businessFlow,
  businessFlows,
  businessFlowDefaults,
  businessFlowNodeText,
  businessFlowOwner,
  deleteBusinessFlowEntry,
  editScanText,
  flowImage,
  flowNodeKinds,
  flowObjectKinds,
  flowPrintPages,
  flowReferenceChoices,
  flowSlide,
  flowSlideCount,
  nativeDefinitionsOf,
  newDocument,
  saveBusinessFlowEntry,
  type ModelDocument,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

const owners = `<Department ID="10" Name="Front desk"/><Role ID="12" DepartmentID="10" Name="Dispatcher"/><Task ID="13" RoleID="12" Name="Send order" Event="Ready#EOL#today" Descriptions="Dispatch"/>`;
const area = `<SubjectArea ID="20" Name="Dispatch" Descriptions="Notes" BoundarySetting="1" BoundaryPosition="12,34" BoundarySize="500,400" SortKey="0010">
<DataflowNode ID="1" Type="Process" TaskID="13" EventPos="R" Position="10,20" SlideNumber="2" Custom="keep"/>
<DataflowNode ID="2" Type="Subject" RoleID="12" Position="260,20" SlideNumber="3"/>
<DataflowLine ID="3" Name="Order" NameExt="copy" NodeID1="1" NodeID2="2" ShowArrow1="false" ShowArrow2="true" TerminalPosIndex1="3" TerminalPosIndex2="8" ImageType="6" SlideNumber="1"/>
</SubjectArea>`;
function importXml(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Business flow',
    files: [{ name: 'flow.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
function fixture() {
  return importXml(`<System Name="Orders">${owners}${area}</System>`);
}
const dirs: string[] = [];
function storeFor(definition: ReturnType<typeof importXml>) {
  const dir = mkdtempSync(join(tmpdir(), 'xtea-flow-'));
  dirs.push(dir);
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Business flow' }).id;
  return { store, id, saved: store.saveApplication(id, 0, definition) };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});

test('old native projection hydrates title placement, edits it and reloads with stable links and source metadata', () => {
  const definition = fixture();
  let doc = definition.documents[0]!;
  const areaId = businessFlows(doc)[0]!.id;
  delete businessFlows(doc)[0]!.attributes.BoundarySetting; // Early format-1 persistence did not project it.
  expect(businessFlows(doc)[0]?.attributes.BoundarySetting).toBe('1');
  expect(exportLegacyDocumentXml(doc)).toContain('BoundarySetting="1"');
  doc = editScanText(
    doc,
    { collection: 'nativeDefinitions', ids: [areaId], attribute: '@Name', native: 'SubjectArea' },
    'New title',
  )!;
  expect(businessFlows(doc)[0]?.attributes.Name).toBe('New title');
  const before = businessFlow(doc, areaId);
  const [process, subject] = before.nodes;
  expect(businessFlowNodeText(process!, businessFlowOwner(doc, process!))).toEqual({
    name: 'Send order',
    description: 'Dispatch',
    event: 'Ready\ntoday',
  });
  expect(businessFlowOwner(doc, subject!)?.attributes.Name).toBe('Dispatcher');
  const originalSource = doc.sourceTree;
  doc = saveBusinessFlowEntry(doc, {
    ...before.area,
    attributes: {
      ...before.area.attributes,
      BoundarySetting: 'H',
      BoundaryPosition: '44,5',
      BoundarySize: '720,640',
    },
  }).document;
  doc = saveBusinessFlowEntry(doc, {
    ...process!,
    attributes: { ...process!.attributes, Position: '17,60' },
  }).document;
  const line = before.lines[0]!;
  doc = saveBusinessFlowEntry(doc, {
    ...line,
    attributes: { ...line.attributes, ShowArrow1: 'true', TerminalPosIndex2: '9', ImageType: '20' },
  }).document;
  definition.documents[0] = doc;
  const { store, id } = storeFor(definition);
  const stored = store.application(id).definition.documents[0]!;
  expect(stored.sourceTree).toBe(originalSource);
  expect(businessFlow(stored, areaId).nodes[0]?.id).toBe(process!.id);
  const xml = exportLegacyDocumentXml(stored);
  expect(xml).toContain('Custom="keep"');
  const reload = importXml(xml).documents[0]!;
  const flow = businessFlow(reload, businessFlows(reload)[0]!.id);
  expect(flow.area.attributes).toMatchObject({
    Name: 'New title',
    BoundarySetting: 'H',
    BoundaryPosition: '44,5',
    BoundarySize: '720,640',
  });
  expect(flow.nodes[0]?.attributes.Position).toBe('17,60');
  expect(flow.lines[0]?.attributes).toMatchObject({
    ImageType: '20',
    NodeID1: flow.nodes[0]?.attributes.ID,
    NodeID2: flow.nodes[1]?.attributes.ID,
    ShowArrow1: 'true',
    ShowArrow2: 'true',
    TerminalPosIndex2: '9',
  });
  expect(flow.diagnostics.size).toBe(0);
});

test('new canonical diagrams export and reimport every node and object kind', () => {
  const imported = fixture().documents[0]!;
  const blank = newDocument('design', 'web', 'Generic flow');
  let doc: ModelDocument = {
    ...blank,
    nativeDefinitions: {
      format: 1 as const,
      entries: nativeDefinitionsOf(imported)
        .entries.filter((e) => ['Department', 'Role', 'Task'].includes(e.kind))
        .map((entry) => ({ ...entry, sourceId: undefined })),
    },
  };
  const diagram = saveBusinessFlowEntry(doc, {
    kind: 'SubjectArea',
    parentId: '$system',
    attributes: { ...businessFlowDefaults(doc, 'SubjectArea'), Name: 'Order fulfillment' },
  });
  doc = diagram.document;
  const types = Object.keys(flowNodeKinds);
  for (const Type of types)
    doc = saveBusinessFlowEntry(doc, {
      kind: 'DataflowNode',
      parentId: diagram.id,
      attributes: {
        ...businessFlowDefaults(doc, 'DataflowNode', diagram.id),
        Type,
        TaskID: Type === 'Process' ? '13' : undefined,
      },
    }).document;
  const [first, second] = businessFlow(doc, diagram.id).nodes;
  for (const i of flowObjectKinds.keys())
    doc = saveBusinessFlowEntry(doc, {
      kind: 'DataflowLine',
      parentId: diagram.id,
      attributes: {
        ...businessFlowDefaults(doc, 'DataflowLine', diagram.id),
        Name: `Object ${i + 1}`,
        NodeID1: first?.attributes.ID,
        NodeID2: second?.attributes.ID,
        ImageType: String(i + 1),
      },
    }).document;
  const roundTrip = importXml(exportLegacyDocumentXml(doc)).documents[0]!;
  const flow = businessFlow(roundTrip, businessFlows(roundTrip)[0]!.id);
  expect(flow.diagnostics.size).toBe(0);
  expect(flow.nodes.map((node) => node.attributes.Type)).toEqual(types);
  expect(flow.lines.map(flowImage)).toEqual(flowObjectKinds.map((_, i) => String(i + 1)));
});

test('refuses invalid links, types, settings, destructive changes, stale saves and silent rebinding', () => {
  const definition = fixture();
  const { store, id, saved } = storeFor(definition);
  const doc = saved.definition.documents[0]!;
  const flow = businessFlow(doc, businessFlows(doc)[0]!.id);
  const [process, subject] = flow.nodes;
  const line = flow.lines[0]!;
  expect(() =>
    saveBusinessFlowEntry(doc, {
      ...flow.area,
      attributes: { ...flow.area.attributes, BoundarySize: '0,2' },
    }),
  ).toThrow('境界位置');
  expect(() =>
    saveBusinessFlowEntry(doc, {
      ...process!,
      attributes: { ...process!.attributes, EventPos: 'diagonal' },
    }),
  ).toThrow('イベント位置');
  expect(() =>
    saveBusinessFlowEntry(doc, { ...line, attributes: { ...line.attributes, NodeID2: '100' } }),
  ).toThrow('端点');
  expect(() =>
    saveBusinessFlowEntry(doc, { ...line, attributes: { ...line.attributes, ImageType: '21' } }),
  ).toThrow('物の種類');
  expect(() => deleteBusinessFlowEntry(doc, subject!.id)).toThrow('参照されている');
  expect(() => deleteBusinessFlowEntry(doc, process!.id)).toThrow('原本属性');
  expect(() => store.saveApplication(id, 0, saved.definition)).toThrow('別の画面');
  const broken = structuredClone(saved.definition);
  const source = broken.documents[0]!.nativeDefinitions!.entries;
  const peer = source.find((entry) => entry.id === subject!.id)!;
  peer.id = 'replacement-with-same-native-id';
  expect(() => store.saveApplication(id, saved.revision, broken)).toThrow('NodeID2');
  const task = source.find((entry) => entry.kind === 'Task')!;
  source.splice(source.indexOf(task), 1);
  expect(() => store.saveApplication(id, saved.revision, broken)).toThrow('担当業務');
  expect(store.application(id).revision).toBe(saved.revision);
});

test('scopes duplicate IDs to each diagram, preserves unsupported import and keeps unrelated edits valid', () => {
  const definition = importXml(
    `<System>${owners}${area}${area.replace('ID="20"', 'ID="21"').replace('ImageType="6"', 'ImageType="future"')}</System>`,
  );
  const doc = definition.documents[0]!;
  const [first, second] = businessFlows(doc);
  expect(flowReferenceChoices(doc, 'DataflowNode', first!.id).map((entry) => entry.id)).toEqual([
    '1',
    '2',
  ]);
  expect(businessFlow(doc, second!.id).diagnostics.values().next().value).toContain('future');
  const { store, id, saved } = storeFor(definition);
  expect(
    store.saveApplication(id, saved.revision, {
      ...definition,
      documents: [{ ...doc, name: 'Another name' }],
    }).revision,
  ).toBe(saved.revision + 1);
  expect(exportLegacyDocumentXml(doc)).toContain('ImageType="future"');
});

test('cumulative slide numbers support early arrows and sparse steps; print pagination has bounded explicit tiles', () => {
  const doc = fixture().documents[0]!;
  const flow = businessFlow(doc, businessFlows(doc)[0]!.id);
  expect(flowSlideCount(flow)).toBe(3);
  expect(flowSlide(flow, 0)).toEqual({ nodes: [], lines: [] });
  expect(flowSlide(flow, 1)).toEqual({ nodes: [], lines: flow.lines });
  expect(flowSlide(flow, 2).nodes).toEqual([flow.nodes[0]]);
  expect(flowSlide(flow, 3).nodes).toEqual(flow.nodes);
  const line = flow.lines[0]!;
  const shifted = saveBusinessFlowEntry(
    doc,
    { ...line, attributes: { ...line.attributes, SlideNumber: '4' } },
    true,
  ).document;
  expect(
    businessFlow(shifted, flow.area.id).nodes.map((node) => node.attributes.SlideNumber),
  ).toEqual(['5', '6']);
  expect(() =>
    saveBusinessFlowEntry(
      doc,
      { ...line, attributes: { ...line.attributes, SlideNumber: '30' } },
      true,
    ),
  ).toThrow('後続要素');
  expect(businessFlow(doc, flow.area.id).lines[0]?.attributes.SlideNumber).toBe('1');
  const node = flow.nodes[0]!;
  expect(() =>
    saveBusinessFlowEntry(doc, { ...node, attributes: { ...node.attributes, SlideNumber: '31' } }),
  ).toThrow('スライド順序');
  const bounds = { x: -20, y: 15, width: 1300, height: 1000 };
  expect(flowPrintPages(bounds, 'Letter', true, false)).toEqual([bounds]);
  const tiles = flowPrintPages(bounds, 'A4', true, true);
  expect(tiles).toHaveLength(4);
  expect(tiles[1]?.x).toBe(tiles[0]!.x + tiles[0]!.width);
  expect(tiles[2]?.y).toBe(tiles[0]!.y + tiles[0]!.height);
  expect(() => flowPrintPages({ ...bounds, width: 999_999 }, 'A4', true, true)).toThrow(
    '100 ページ',
  );
});
