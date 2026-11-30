import { expect, test } from 'vitest';
import {
  addCanvas,
  canvasFields,
  canvasStyles,
  canvasText,
  copyCanvas,
  copyDesignFunction,
  deleteCanvas,
  editScanText,
  ioCanvases,
  modelDocumentSchema,
  nativeDefinitionsOf,
  removeCanvasStyle,
  saveCanvas,
  saveCanvasField,
  scanHits,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Test',
    files: [{ name: 'canvas.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const xml =
  '<System Name="Test"><Function ID="F" Name="Function"><IOPanel ID="31" FormID="sheet-A" Name="Panel" Size="100,30" ImageText="abc#EOL#def" Mystery="keep"><IOPanelStyle Value="0,3,FG,RED"/><IOPanelField Name="A" IOType="INPUT"/><Future Flag="keep"/><IOPanelStyle Value="1,3,FG,BLUE" Meta="stay"><Extension/></IOPanelStyle></IOPanel><IOSpool ID="32" Name="Spool" Size="200,30" ImageText="ABC"><IOSpoolField Name="Title"/></IOSpool></Function></System>';

test('old saved canonical documents hydrate missing styles once; deletes stay deleted', () => {
  const old = imported(xml);
  old.nativeDefinitions!.entries = old
    .nativeDefinitions!.entries.filter((entry) => !entry.kind.endsWith('Style'))
    .map((entry) => {
      if (entry.kind === 'IOSpool' || entry.kind === 'IOPanel') {
        delete entry.ioCanvasVersion;
        delete entry.attributes.FormID;
      }
      return entry;
    });
  expect(exportNativeDefinitionsXml(old)).toBe(exportNativeDefinitionsXml(imported(xml)));
  const panel = ioCanvases(old, 0)[0]!;
  expect(panel.attributes.FormID).toBe('sheet-A');
  const original = canvasStyles(old, panel.id);
  expect(original.map((entry) => entry.attributes.Value)).toEqual(['0,3,FG,RED', '1,3,FG,BLUE']);
  const edited = removeCanvasStyle(old, 0, panel.id, original[0]!.id);
  const reloaded = modelDocumentSchema.parse(JSON.parse(JSON.stringify(edited)));
  expect(canvasStyles(reloaded, panel.id).map((entry) => entry.attributes.Value)).toEqual([
    '1,3,FG,BLUE',
  ]);
  expect(exportNativeDefinitionsXml(reloaded)).toContain('Meta="stay"><Extension');
  expect(canvasStyles(imported(exportNativeDefinitionsXml(reloaded)), panel.id)).toHaveLength(1);
});

test('style precedence and source extensions survive canvas and function copy and native reimport', () => {
  let doc = imported(xml);
  const panel = ioCanvases(doc, 0)[0]!;
  doc = copyCanvas(doc, 0, panel.id);
  doc = copyDesignFunction(doc, 0, 'G');
  const expected = ['0,3,FG,RED', '1,3,FG,BLUE'];
  for (const index of [0, 1])
    for (const copy of ioCanvases(doc, index).filter((item) => item.kind === 'IOPanel')) {
      expect(canvasStyles(doc, copy.id).map((entry) => entry.attributes.Value)).toEqual(expected);
    }
  const output = exportNativeDefinitionsXml(doc);
  expect(output.match(/Meta="stay"/g)).toHaveLength(4);
  expect(output.match(/Mystery="keep"/g)).toHaveLength(4);
  const reopened = imported(output);
  for (const index of [0, 1])
    for (const copy of ioCanvases(reopened, index).filter((item) => item.kind === 'IOPanel')) {
      expect(canvasText(copy)).toBe('abc\ndef');
      expect(canvasStyles(reopened, copy.id).map((entry) => entry.attributes.Value)).toEqual(
        expected,
      );
    }
});

test('legacy field order stays intact and canvas IDs do not capture dangling references', () => {
  let doc = imported(
    xml
      .replace('Name="A" IOType', 'Name="A" SortKey="010" IOType')
      .replace(
        '</System>',
        '<Task ID="T"><TaskAction><TaskFunctionIO FunctionID="F" IOID="1"/></TaskAction></Task></System>',
      ),
  );
  const panel = ioCanvases(doc, 0)[0]!;
  expect(() => saveCanvas(doc, 0, panel.id, { ID: '1' })).toThrow('参照済み');
  doc = addCanvas(doc, 0, 'IOSpool');
  expect(ioCanvases(doc, 0).at(-1)!.attributes.ID).toBe('2');
  doc = saveCanvasField(doc, 0, panel.id, { Name: 'Next' });
  expect(
    canvasFields(doc, panel.id).map((entry) => [entry.attributes.Name, entry.attributes.SortKey]),
  ).toEqual([
    ['A', '0010'],
    ['Next', '0020'],
  ]);
});

test('unknown runs, managed references and styled whole-document replacement fail closed', () => {
  const doc = imported(
    xml
      .replace('1,3,FG,BLUE', '1,3,FUTURE')
      .replace(
        '</System>',
        '<Task ID="T"><TaskAction><TaskFunctionIO FunctionID="F" IOID="31"/></TaskAction></Task></System>',
      ),
  );
  const panel = ioCanvases(doc, 0)[0]!;
  const before = structuredClone(doc);
  expect(() => saveCanvas(doc, 0, panel.id, {}, 'Zabc\ndef')).toThrow('未対応の書式');
  expect(() => saveCanvas(doc, 0, panel.id, { ID: '99' })).toThrow('参照されている');
  expect(() => deleteCanvas(doc, 0, panel.id)).toThrow('参照されている');
  expect(editScanText(doc, scanHits(doc, 'abc')[0]!.address, 'different')).toBeNull();
  const edit = saveCanvas(doc, 0, panel.id, { Name: 'Still editable' });
  expect(exportNativeDefinitionsXml(edit)).toContain('1,3,FUTURE');
  expect(nativeDefinitionsOf(edit).entries.some((entry) => entry.kind === 'IOSpool')).toBe(true);
  expect(doc).toEqual(before);
});
