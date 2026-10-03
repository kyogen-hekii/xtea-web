import { expect, test } from 'vitest';
import {
  modelDocumentSchema,
  autoArrangeDiagram,
  diagramRelation,
  diagramMetadataDiagnostics,
  effectiveDiagramTerminals,
  moveDiagramTables,
  nativeDiagramPosition,
  nativeTerminalIndex,
  setDiagramRelation,
  shiftDiagramTables,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

const xml = `<?xml version="1.0"?><System Name="Layout">
<Table ID="T" Name="One"/><Table ID="U" Name="Two"/>
<Relationship ID="R" Table1ID="T" Table2ID="U" Type="FAMILY"/>
<Subsystem ID="A" Name="A" Custom="keep"><SubsystemTable TableID="T" BoxPosition="12,34" ExtDivLoc="610"/><SubsystemTable TableID="U" BoxPosition="45,67" ExtDivLoc="oops"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="23" TerminalIndex2="8" ShowOnModel="false" Extra="keep"/></Subsystem>
<Subsystem ID="B" Name="B"><SubsystemTable TableID="T" BoxPosition="90,20" ExtDivLoc="800"/><SubsystemTable TableID="U" BoxPosition="nope"/><SubsystemRelationship RelationshipID="R" TerminalIndex1="999" TerminalIndex2="-1"/></Subsystem>
<Subsystem ID="EMPTY" Name="Empty"/>
</System>`;
const imported = () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'layout',
    files: [{ name: 'layout.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
};

test('native positions and terminal indices reject malformed values without losing source metadata', () => {
  expect(nativeDiagramPosition('12,34')).toEqual({ x: 18, y: 68 });
  for (const raw of ['abc', '1.5,0', '100000,1', 'NaN,0'])
    expect(nativeDiagramPosition(raw)).toBeUndefined();
  for (const raw of ['41', '1.5', 'abc', '-2']) expect(nativeTerminalIndex(raw)).toBeUndefined();
  const doc = imported();
  expect(doc.diagrams).toHaveLength(3);
  expect(doc.diagrams[2]!.nodes).toHaveLength(0);
  expect(diagramMetadataDiagnostics(doc.diagrams[0]!)).toEqual(['U: ExtDivLoc=oops']);
  expect(diagramMetadataDiagnostics(doc.diagrams[1]!)).toEqual([
    'U: BoxPosition=nope',
    'R: TerminalIndex1=999',
  ]);
  expect(doc.diagrams[1]!.nodes[1]).toMatchObject({
    x: 0,
    y: 0,
    attributes: { BoxPosition: 'nope' },
  });
  expect(diagramRelation(doc.diagrams[0]!, 'R')).toMatchObject({
    visible: false,
    sourceIndex: 23,
    targetIndex: 8,
    attributes: { Extra: 'keep' },
  });
  expect(effectiveDiagramTerminals(doc.diagrams[0]!, 'R', 'T', 'U')).toEqual({
    sourceIndex: 23,
    targetIndex: 8,
  });
  expect(effectiveDiagramTerminals(doc.diagrams[1]!, 'R', 'T', 'U')).toEqual({
    sourceIndex: 20,
    targetIndex: 17,
  });
  expect(diagramRelation(doc.diagrams[1]!, 'R')).toMatchObject({
    sourceIndex: -1,
    targetIndex: -1,
    attributes: { TerminalIndex1: '999' },
  });
  // Native initializes both automatic terminals, then dragging just one leaves the other fixed.
  const edited = setDiagramRelation(doc, 'B', 'R', { sourceIndex: 40 });
  expect(diagramRelation(edited.diagrams[1]!, 'R')).toMatchObject({
    sourceIndex: 40,
    targetIndex: 17,
    attributes: { TerminalIndex1: '40', TerminalIndex2: '17' },
  });
  expect(
    effectiveDiagramTerminals(
      modelDocumentSchema.parse(JSON.parse(JSON.stringify(edited))).diagrams[1]!,
      'R',
      'T',
      'U',
    ),
  ).toEqual({ sourceIndex: 40, targetIndex: 17 });
  expect(diagramRelation(doc.diagrams[1]!, 'R')).toMatchObject({
    sourceIndex: -1,
    targetIndex: -1,
  });
  const auto = setDiagramRelation(edited, 'B', 'R', { sourceIndex: -1 });
  expect(diagramRelation(auto.diagrams[1]!, 'R')).toMatchObject({
    sourceIndex: -1,
    targetIndex: -1,
  });
});

test('diagram transaction, endpoint, hide/restore, align, undo and storage preserve other diagrams and relationship keys', () => {
  const original = imported();
  const moved = moveDiagramTables(
    original,
    'A',
    new Map([
      ['T', { x: 75, y: 84 }],
      ['U', { x: 125, y: 160 }],
    ]),
  );
  expect(moved.diagrams[0]!.nodes.map((n) => [n.x, n.y])).toEqual([
    [75, 84],
    [125, 160],
  ]);
  expect(moved.diagrams[0]!.nodes[0]!.attributes.BoxPosition).toBe('50,42');
  expect(moved.diagrams[1]).toEqual(original.diagrams[1]);
  expect(
    moveDiagramTables(
      moved,
      'A',
      new Map([
        ['T', { x: 6, y: 4 }],
        ['U', { x: Infinity, y: 0 }],
      ]),
    ),
  ).toBe(moved);
  const shifted = shiftDiagramTables(moved, 'A', new Set(['T', 'U']), 24, 0);
  expect(shifted.diagrams[0]!.nodes.map((n) => n.x)).toEqual([99, 149]);
  const placed = setDiagramRelation(shifted, 'A', 'R', {
    sourceIndex: 40,
    targetIndex: 0,
    visible: true,
  });
  expect(diagramRelation(placed.diagrams[0]!, 'R')).toMatchObject({
    sourceIndex: 40,
    targetIndex: 0,
    visible: true,
    attributes: { TerminalIndex1: '40', TerminalIndex2: '0', ShowOnModel: 'true', Extra: 'keep' },
  });
  expect(setDiagramRelation(placed, 'A', 'R', { sourceIndex: 41 })).toBe(placed);
  const hidden = setDiagramRelation(placed, 'A', 'R', { visible: false });
  const saved = modelDocumentSchema.parse(
    JSON.parse(JSON.stringify({ ...hidden, diagrams: hidden.diagrams })),
  );
  expect(diagramRelation(saved.diagrams[0]!, 'R')).toMatchObject({
    visible: false,
    sourceIndex: 40,
    targetIndex: 0,
  });
  expect(
    diagramRelation(setDiagramRelation(saved, 'A', 'R', { visible: true }).diagrams[0]!, 'R')
      ?.sourceIndex,
  ).toBe(40);
  expect(saved.diagrams[1]).toEqual(original.diagrams[1]);
  expect(saved.relationships).toEqual(original.relationships);
  expect(saved.tables).toEqual(original.tables);
  expect(saved.sourceTree).toBe(original.sourceTree);
  expect(original.diagrams[0]!.nodes[0]!.x).toBe(18); // undo snapshot remains intact
  const aligned = autoArrangeDiagram(original, 'A');
  expect(
    aligned.diagrams[0]!.nodes.map((node) => ({
      x: node.x,
      y: node.y,
      width: node.attributes.ExtDivLoc,
      native: node.attributes.BoxPosition,
    })),
  ).toEqual([
    { x: 24, y: 72, width: '220', native: '16,36' },
    { x: 72, y: 136, width: '220', native: '48,68' },
  ]);
  expect(aligned.diagrams[1]).toEqual(original.diagrams[1]);
  expect(autoArrangeDiagram(original, 'EMPTY')).toBe(original);
  const one = {
    ...original,
    diagrams: [{ ...original.diagrams[0]!, nodes: original.diagrams[0]!.nodes.slice(0, 1) }],
  };
  expect(autoArrangeDiagram(one, 'A').diagrams[0]!.nodes).toMatchObject([
    { x: 24, y: 72, attributes: { ExtDivLoc: '220', BoxPosition: '16,36' } },
  ]);
});
