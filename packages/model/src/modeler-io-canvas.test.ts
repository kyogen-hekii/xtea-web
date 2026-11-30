import { expect, test } from 'vitest';
import { newDocument } from './application';
import { rectangleBetween } from './io-canvas-text';
import { saveDesignFunction } from './modeler-design-functions';
import {
  addCanvas,
  canvasFields,
  canvasStyles,
  canvasText,
  copyCanvas,
  copyReportBox,
  cutReportBox,
  pasteReportBox,
  clearReportBox,
  deleteCanvas,
  formatCanvas,
  ioCanvases,
  moveCanvasField,
  moveReportBox,
  positionCanvas,
  saveCanvas,
  saveCanvasField,
} from './modeler-io-canvas';

function design() {
  let doc = newDocument('design', 'D', 'Design');
  for (const ID of ['F', 'G'])
    doc = saveDesignFunction(doc, {
      ID,
      Name: ID,
      FunctionTypeID: '',
      Descriptions: '',
      DocFile: '',
    });
  return doc;
}

test('panel field types and text positions are independent per function and survive a canvas copy', () => {
  let doc = addCanvas(design(), 0, 'IOPanel');
  const id = ioCanvases(doc, 0)[0]!.id;
  for (const IOType of ['INPUT', 'REQUIRED', 'OUTPUT', 'CONTROL'])
    doc = saveCanvasField(doc, 0, id, { IOType, Name: IOType });
  expect(
    canvasFields(doc, id).map((field) => field.kind === 'IOPanelField' && field.attributes.IOType),
  ).toEqual(['INPUT', 'REQUIRED', 'OUTPUT', 'CONTROL']);
  const box = { row: 3, column: 5, height: 1, width: 4 };
  doc = positionCanvas(doc, 0, id, box, '[OK]');
  expect(canvasText(ioCanvases(doc, 0)[0]!)).toBe('\n\n    [OK]');
  expect(() => positionCanvas(doc, 1, id, box, '[OK]')).toThrow('キャンバスが見つかりません');
  expect(() => saveCanvasField(doc, 0, id, { IOType: 'ALIEN' })).toThrow('未対応');
  doc = copyCanvas(doc, 0, id);
  const copy = ioCanvases(doc, 0)[1]!;
  expect(copy.attributes.ID).toBe('2');
  expect(canvasText(copy)).toBe('\n\n    [OK]');
  expect(
    canvasFields(doc, copy.id).every(
      (field) => !canvasFields(doc, id).some((other) => field.id === other.id),
    ),
  ).toBe(true);
  doc = deleteCanvas(doc, 0, id);
  expect(canvasFields(doc, id)).toHaveLength(0);
  expect(canvasFields(doc, copy.id)).toHaveLength(4);
});

test('moves an overlapping styled rectangle in one model transition', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = saveCanvas(doc, 0, id, { Size: '8,3' }, 'ABCD');
  const box = { row: 1, column: 1, width: 2, height: 1 };
  doc = formatCanvas(doc, 0, id, box, { type: 'UL' });
  const next = moveReportBox(doc, 0, id, box, { row: 1, column: 2 });
  expect(canvasText(ioCanvases(next, 0)[0]!)).toBe(' ABD');
  expect(canvasStyles(next, id).map((entry) => entry.attributes.Value)).toEqual(['1,3,UL']);
  expect(() => moveReportBox(doc, 0, id, box, { row: 1, column: 8 })).toThrow();
  expect(canvasText(ioCanvases(doc, 0)[0]!)).toBe('ABCD');
});

test('spool rectangular styling uses disjoint rows, native UTF-16 offsets and overlap order', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = saveCanvas(doc, 0, id, {}, 'A😀xy\nB123');
  doc = formatCanvas(
    doc,
    0,
    id,
    { row: 1, column: 2, width: 2, height: 2 },
    { type: 'FG', color: 'BLUE' },
  );
  doc = formatCanvas(
    doc,
    0,
    id,
    { row: 1, column: 3, width: 1, height: 1 },
    { type: 'FG', color: 'RED' },
  );
  expect(canvasStyles(doc, id).map((entry) => entry.attributes.Value)).toEqual([
    '1,4,FG,BLUE',
    '7,9,FG,BLUE',
    '3,4,FG,RED',
  ]);
  doc = saveCanvas(doc, 0, id, {}, 'A😀-xy\nB123');
  expect(canvasStyles(doc, id).map((entry) => entry.attributes.Value)).toEqual([
    '1,3,FG,BLUE',
    '4,5,FG,BLUE',
    '8,10,FG,BLUE',
    '4,5,FG,RED',
  ]);
  expect(ioCanvases(doc, 0)[0]!.attributes.ImageText).toBe('A😀-xy#EOL#B123');
});

test('report borders preserve interior text and failed operations leave the input unchanged', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = positionCanvas(doc, 0, id, { row: 2, column: 3, width: 4, height: 1 }, 'Data');
  doc = formatCanvas(doc, 0, id, { row: 2, column: 3, width: 4, height: 1 }, { type: 'UL' });
  doc = positionCanvas(doc, 0, id, { row: 1, column: 2, width: 6, height: 3 });
  expect(canvasText(ioCanvases(doc, 0)[0]!)).toBe(' ┌────┐\n │Data│\n └────┘');
  expect(canvasStyles(doc, id)[0]?.attributes.Value).toBe('10,14,UL');
  const before = structuredClone(doc);
  expect(() => positionCanvas(doc, 0, id, { row: 2, column: 3, width: 4, height: 3 })).toThrow(
    '既存の文字',
  );
  expect(() => positionCanvas(doc, 0, id, { row: 30, column: 1, width: 2, height: 2 })).toThrow(
    'キャンバスの外',
  );
  expect(() => saveCanvas(doc, 0, id, { Name: 'Changed' }, '#EOL#')).toThrow('#EOL#');
  expect(doc).toEqual(before);
});

test('formatting an empty rectangle materializes and colors only its cells', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = saveCanvas(doc, 0, id, {}, 'A');
  doc = formatCanvas(
    doc,
    0,
    id,
    { row: 1, column: 3, width: 2, height: 2 },
    { type: 'BG', color: 'YELLOW' },
  );
  expect(canvasText(ioCanvases(doc, 0)[0]!)).toBe('A   \n    ');
  expect(canvasStyles(doc, id).map((entry) => entry.attributes.Value)).toEqual([
    '2,4,BG,YELLOW',
    '7,9,BG,YELLOW',
  ]);
});

test('drag normalization and clipboard use columns, not newline-spanning offsets', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = saveCanvas(doc, 0, id, { Size: '8,4' }, 'A😀xy\nB1');
  const box = rectangleBetween({ row: 2, column: 3 }, { row: 1, column: 2 });
  expect(box).toEqual({ row: 1, column: 2, width: 2, height: 2 });
  doc = formatCanvas(doc, 0, id, { ...box, column: 1, width: 4 }, { type: 'UL' });
  doc = formatCanvas(doc, 0, id, box, { type: 'FG', color: 'RED' });
  const { block, document: cut } = cutReportBox(doc, 0, id, box);
  expect(block).toEqual(copyReportBox(doc, 0, id, box));
  expect(block.rows).toEqual(['😀x', '1 ']);
  expect(canvasText(ioCanvases(cut, 0)[0]!)).toBe('A  y\nB   ');
  const next = pasteReportBox(cut, 0, id, { row: 3, column: 3 }, block);
  expect(canvasText(ioCanvases(next, 0)[0]!)).toBe('A  y\nB   \n  😀x\n  1 ');
  expect(canvasStyles(next, id).map(({ attributes }) => attributes.Value)).toEqual([
    '0,1,UL',
    '3,4,UL',
    '5,6,UL',
    '8,9,UL',
    '12,15,UL',
    '18,20,UL',
    '12,15,FG,RED',
    '18,20,FG,RED',
  ]);
  expect(() => pasteReportBox(cut, 0, id, { row: 4, column: 8 }, block)).toThrow('キャンバスの外');
  expect(canvasText(ioCanvases(cut, 0)[0]!)).toBe('A  y\nB   ');
});

test('clear-format subtracts just the requested cells while preserving text and precedence', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  doc = saveCanvas(doc, 0, id, {}, 'A😀xy\n1234');
  const full = { row: 1, column: 1, width: 4, height: 2 };
  doc = formatCanvas(doc, 0, id, full, { type: 'FG', color: 'BLUE' });
  doc = formatCanvas(doc, 0, id, full, { type: 'FG', color: 'RED' });
  const cleared = clearReportBox(doc, 0, id, { ...full, column: 2, width: 2 });
  expect(canvasText(ioCanvases(cleared, 0)[0]!)).toBe('A😀xy\n1234');
  expect(canvasStyles(cleared, id).map(({ attributes }) => attributes.Value)).toEqual([
    '0,1,FG,BLUE',
    '4,5,FG,BLUE',
    '6,7,FG,BLUE',
    '9,10,FG,BLUE',
    '0,1,FG,RED',
    '4,5,FG,RED',
    '6,7,FG,RED',
    '9,10,FG,RED',
  ]);
  expect(clearReportBox(cleared, 0, id, { ...full, column: 2, width: 2 })).toBe(cleared);
  const unknown = structuredClone(doc);
  const style = unknown.nativeDefinitions!.entries.find((item) => item.kind === 'IOSpoolStyle')!;
  style.attributes.Value = '0,1,UNSUPPORTED';
  expect(() => clearReportBox(unknown, 0, id, full)).toThrow('未対応');
  expect(() => cutReportBox(unknown, 0, id, full)).toThrow('未対応');
  expect(style.attributes.Value).toBe('0,1,UNSUPPORTED');
});

test('field order moves are saved and respect the reserved tail', () => {
  let doc = addCanvas(design(), 0, 'IOSpool');
  const id = ioCanvases(doc, 0)[0]!.id;
  for (const Name of ['one', 'two']) doc = saveCanvasField(doc, 0, id, { Name });
  doc = saveCanvasField(doc, 0, id, { Name: 'tail', SortKey: '9995' });
  const two = canvasFields(doc, id)[1]!;
  expect(() => moveCanvasField(doc, 0, id, two.id, 1)).toThrow('予約済み');
  doc = moveCanvasField(doc, 0, id, two.id, -1);
  expect(
    canvasFields(doc, id).map(({ attributes }) => [attributes.Name, attributes.SortKey]),
  ).toEqual([
    ['two', '0010'],
    ['one', '0020'],
    ['tail', '9995'],
  ]);
});
