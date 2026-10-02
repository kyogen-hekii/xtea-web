import { expect, test } from 'vitest';
import {
  applicationSchema,
  nativeDiagramWidth,
  renderedDiagramWidth,
  setDiagramTableWidth,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

const xml = `<?xml version="1.0"?><System Name="Width">
<Table ID="T" Name="Shared"/><Table ID="U" Name="Other"/>
<Subsystem ID="A" Name="First" Keep="subsystem"><SubsystemTable TableID="T" BoxPosition="12,34" ExtDivLoc="600" IntDivLoc="300" Keep="node"/><SubsystemTable TableID="U" BoxPosition="1,2" ExtDivLoc="nope"/></Subsystem>
<Subsystem ID="B" Name="Second"><SubsystemTable TableID="T" BoxPosition="56,78" ExtDivLoc="850"/><SubsystemTable TableID="U" BoxPosition="0,0" ExtDivLoc="20000"/></Subsystem>
<Subsystem ID="C" Name="Third"><SubsystemTable TableID="T" BoxPosition="0,0"/></Subsystem>
<Relationship ID="R" Table1ID="T" Table2ID="U" Type="FAMILY"/>
</System>`;

test('imported diagram-local native widths survive storage roundtrip and edits preserve other metadata', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'width',
    files: [{ name: 'width.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  );
  const original = definition.documents[0]!;
  const [a, b, c] = original.diagrams;
  expect([
    renderedDiagramWidth(a!.nodes[0]!.attributes),
    renderedDiagramWidth(b!.nodes[0]!.attributes),
  ]).toEqual([600, 850]);
  expect(renderedDiagramWidth(c!.nodes[0]!.attributes)).toBe(420);
  expect(renderedDiagramWidth(a!.nodes[1]!.attributes)).toBe(420);
  expect(renderedDiagramWidth(b!.nodes[1]!.attributes)).toBe(420);
  expect(a!.nodes[1]!.attributes.ExtDivLoc).toBe('nope');
  expect(b!.nodes[1]!.attributes.ExtDivLoc).toBe('20000');
  for (const raw of ['', '-2', '240.5', '20000', '12abc', '0'])
    expect(nativeDiagramWidth(raw)).toBeUndefined();
  const edited = setDiagramTableWidth(original, 'A', 'T', 720);
  expect(setDiagramTableWidth(edited, 'A', 'T', 219)).toBe(edited);
  expect(setDiagramTableWidth(edited, 'A', 'T', NaN)).toBe(edited);
  expect(setDiagramTableWidth(edited, 'absent', 'T', 700)).toBe(edited);
  expect(setDiagramTableWidth(edited, 'A', 'absent', 700)).toBe(edited);
  const stored = applicationSchema.parse(
    JSON.parse(JSON.stringify({ ...definition, documents: [edited] })),
  );
  const recovered = stored.documents[0]!;
  expect(renderedDiagramWidth(recovered.diagrams[0]!.nodes[0]!.attributes)).toBe(720);
  expect(renderedDiagramWidth(recovered.diagrams[1]!.nodes[0]!.attributes)).toBe(850);
  expect(recovered.diagrams[0]!.nodes[0]!.x).toBe(a!.nodes[0]!.x);
  expect(recovered.diagrams[0]!.nodes[0]!.y).toBe(a!.nodes[0]!.y);
  expect(recovered.tables).toEqual(original.tables);
  expect(recovered.relationships).toEqual(original.relationships);
  expect(recovered.sourceTree).toBe(original.sourceTree);
  expect(recovered.diagrams[0]!.nodes[0]!.attributes).toEqual({
    ...a!.nodes[0]!.attributes,
    ExtDivLoc: '720',
  });
  expect(
    setDiagramTableWidth(recovered, 'C', 'T', 350).diagrams[2]!.nodes[0]!.attributes.ExtDivLoc,
  ).toBe('350');
});
