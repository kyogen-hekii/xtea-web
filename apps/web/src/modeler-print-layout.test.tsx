import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { newDocument, newNativeDefinition } from '@xtea/model';
import { erPrintScene, mockupScene } from './ModelerPrintScenes';
import { flowForPrint } from './ModelerDiagramOutput';
import { flowCanvasBounds } from './ModelerFlowCanvas';
import { FlowPrint } from './ModelerFlowPresentation';
import { printBounds, printTiles } from './modeler-print-layout';

test('fixed-scale pages cover a negative-origin scene horizontally and vertically without a gap', () => {
  const bounds = printBounds([
    { x: -100, y: -200, width: 100, height: 100 },
    { x: 1650, y: 1450, width: 300, height: 350 },
  ]);
  const { tiles } = printTiles(bounds, 'A4', false, 100);
  expect(tiles.length).toBe(6);
  expect(tiles[0]).toMatchObject({ x: bounds.x, y: bounds.y });
  expect(tiles[1]!.x).toBeCloseTo(tiles[0]!.x + tiles[0]!.width);
  expect(tiles[3]!.y).toBeCloseTo(tiles[0]!.y + tiles[0]!.height);
  expect(tiles.at(-1)!.x + tiles.at(-1)!.width).toBeGreaterThanOrEqual(bounds.x + bounds.width);
  expect(tiles.at(-1)!.y + tiles.at(-1)!.height).toBeGreaterThanOrEqual(bounds.y + bounds.height);
  const fit = printTiles(bounds, 'A3', true, 'fit');
  expect(fit.tiles).toHaveLength(1);
  expect(fit.tiles[0]!.width).toBeGreaterThanOrEqual(bounds.width);
  expect(() => printTiles(bounds, 'A4', false, NaN)).toThrow(/縮尺/);
  expect(() => printTiles({ ...bounds, width: 1e6 }, 'Letter', true, 300)).toThrow(/200/);
});

test('flow print uses native definition topology, includes off-screen nodes, and refuses missing endpoints', () => {
  const doc = newDocument('design', 'flow', 'Flow');
  const area = newNativeDefinition('SubjectArea', '$system', {
    ID: 'subject',
    Name: 'Operation',
    BoundaryPosition: '-60,-40',
    BoundarySize: '950,800',
    BoundarySetting: '1',
  });
  const a = newNativeDefinition('DataflowNode', area.id, {
    ID: 'from',
    Type: 'Subject',
    Name: 'Start',
    Position: '-120,-150',
  });
  const b = newNativeDefinition('DataflowNode', area.id, {
    ID: 'to',
    Type: 'Folder',
    Name: 'Archive',
    Position: '2200,1700',
  });
  const edge = newNativeDefinition('DataflowLine', area.id, {
    ID: 'link',
    NodeID1: 'from',
    NodeID2: 'to',
    Name: 'Documents',
    ShowArrow2: 'true',
    TerminalPosIndex1: '3',
    TerminalPosIndex2: '6',
  });
  doc.nativeDefinitions = { format: 1, entries: [area, a, b, edge] };
  const flow = flowForPrint(doc, area.id);
  const bounds = flowCanvasBounds(flow);
  expect(bounds.x).toBeLessThan(-120);
  expect(bounds.x + bounds.width).toBeGreaterThan(2200);
  const drawing = renderToStaticMarkup(<FlowPrint document={doc} flow={flow} bounds={bounds} />);
  expect(drawing).toContain('Archive');
  expect(drawing).toContain('Documents');
  expect(drawing).toContain('marker-end');
  expect(drawing).toContain('スライドごとに 1 ページ');
  expect(() =>
    flowForPrint({ ...doc, nativeDefinitions: { format: 1, entries: [area, a, edge] } }, area.id),
  ).toThrow(/未解決/);
  expect(() => erPrintScene(doc, '')).toThrow(/印刷対象/);
});

test('a styled mockup prints every row even if its nominal box is smaller', () => {
  const doc = newDocument('design', 'mockup', 'Mockup');
  const panel = {
    ...newNativeDefinition('IOPanel', 'function:F', {
      ID: '1',
      ImageText: 'ABC#EOL#末尾',
      Size: '2,1',
      Background: 'WHITE',
    }),
    ioCanvasVersion: 1 as const,
    sourceId: 'fixture:panel',
  };
  const blue = newNativeDefinition('IOPanelStyle', panel.id, { Value: '0,2,FG,BLUE' });
  const underline = newNativeDefinition('IOPanelStyle', panel.id, { Value: '1,3,UL' });
  doc.nativeDefinitions = { format: 1, entries: [panel, blue, underline] };
  const drawing = renderToStaticMarkup(<svg>{mockupScene(doc, panel, 'Panel').drawing}</svg>);
  expect(drawing).toContain('fill="#0000ff">A');
  expect(drawing).toContain('text-decoration="underline"');
  expect(drawing).toContain('末尾');
  expect(() =>
    mockupScene(
      {
        ...doc,
        nativeDefinitions: {
          format: 1,
          entries: [panel, { ...blue, attributes: { Value: '0,100,FG,BLUE' } }],
        },
      },
      panel,
      'Panel',
    ),
  ).toThrow(/範囲/);
  doc.sourceTree = JSON.stringify({
    id: panel.sourceId,
    children: [{ name: 'IOPanelStyle', attributes: { Value: blue.attributes.Value } }],
  });
  doc.nativeDefinitions = { format: 1, entries: [panel] };
  expect(renderToStaticMarkup(<svg>{mockupScene(doc, panel, 'Panel').drawing}</svg>)).not.toContain(
    '#0000ff',
  );
});
