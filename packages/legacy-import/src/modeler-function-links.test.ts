import { expect, test } from 'vitest';
import {
  changeFunctionCall,
  deleteDesignFunction,
  designFunctionValues,
  externalFunctionUses,
  functionCallers,
  functionCallHierarchy,
  functionCalls,
  functionTaskUses,
  modelDocumentSchema,
  moveFunctionCall,
  removeFunctionCall,
  saveDesignFunction,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'links',
    files: [{ name: 'links.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const xml = `<System Name="links"><Subsystem ID="S" Name="S"/><Subsystem ID="X" Name="X"/>
<Function ID="A" Name="Root" SubsystemID="S"><IOPanel ID="P"/><FunctionUsedByThis FunctionID="B" LaunchEvent="open" SortKey="0020" Extra="retain"/><FunctionUsedByThis FunctionID="NO" SortKey="0030"/></Function>
<Function ID="B" Name="Child" SubsystemID="X"><FunctionUsedByThis FunctionID="A" LaunchEvent="back" SortKey="0010"/></Function>
<Role ID="R" Name="Role"/><Task ID="T" Name="Task" RoleID="R"><TaskAction Label="start"><TaskFunctionIO FunctionID="A" IOID="0"/><TaskFunctionIO FunctionID="A" IOID="P"/><TaskFunctionIO FunctionID="A" IOID="missing"/></TaskAction></Task></System>`;

test('canonical imported calls and task IO, identity, cycles, missing and external links', () => {
  const doc = imported(xml);
  expect(functionCalls(doc, 0).map(({ target }) => target.status)).toEqual(['found', 'missing']);
  expect(functionCalls(doc, 0).map(({ entry }) => entry.attributes.SortKey)).toEqual([
    '0020',
    '0030',
  ]);
  expect(functionCallers(doc, 1).map(({ owners }) => owners)).toEqual([[0]]);
  expect(functionTaskUses(doc, 0).map((use) => use.association)).toEqual([
    '機能定義',
    'IOPanel (P)',
    '不明な入出力 (missing)',
  ]);
  expect(functionTaskUses(doc, 0)[0]?.task?.attributes.ID).toBe('T');
  expect(functionCallHierarchy(doc)[0]?.children[0]?.children[0]?.recursive).toBe(true);
  expect(functionCallHierarchy(doc)[0]?.children[1]?.status).toBe('missing');
  expect(externalFunctionUses(doc, 'S').map(({ entry }) => entry.attributes.FunctionID)).toEqual([
    'B',
    'NO',
  ]);
  const duplicates = {
    ...doc,
    functions: [...doc.functions, { ...doc.functions[1]!, sourceNodeId: undefined }],
  };
  expect(functionCalls(duplicates, 0)[0]?.target.status).toBe('ambiguous');
  expect(functionCallers(duplicates, 1)[0]?.targetStatus).toBe('ambiguous');
  expect(
    functionTaskUses(
      { ...doc, functions: [...doc.functions, { ...doc.functions[0]!, sourceNodeId: undefined }] },
      0,
    )[0]?.targetStatus,
  ).toBe('ambiguous');
  expect(functionCallHierarchy(duplicates)[0]?.children[0]?.children[0]?.status).toBe('ambiguous');
  expect(() => changeFunctionCall(duplicates, 0, undefined, 'B', 'run')).toThrow(/曖昧/);
  expect(() => deleteDesignFunction(doc, 1)).toThrow(/参照/);
  expect(() =>
    saveDesignFunction(doc, { ...designFunctionValues(doc.functions[1]!), ID: 'Z' }, 1),
  ).toThrow(/参照/);
});

test('source and Web calls edit/reorder/remove transactionally and round-trip unknown XML', () => {
  const original = imported(xml);
  const first = functionCalls(original, 0)[0]!.entry;
  expect(() => changeFunctionCall(original, 0, first.id, 'NO', 'bad')).toThrow(/存在/);
  expect(() => changeFunctionCall(original, 0, undefined, 'B', 'duplicate')).toThrow(/既に/);
  expect(() => changeFunctionCall(original, 0, first.id, 'B', '\u0000')).toThrow(/無効/);
  expect(functionCalls(original, 0)[0]?.entry.attributes.LaunchEvent).toBe('open');
  let doc = changeFunctionCall(original, 0, first.id, 'B', 'launch');
  doc = changeFunctionCall(doc, 0, undefined, 'A', 'self');
  doc = moveFunctionCall(doc, 0, functionCalls(doc, 0)[2]!.entry.id, -1);
  expect(functionCalls(doc, 0).map(({ entry }) => entry.attributes.FunctionID)).toEqual([
    'B',
    'A',
    'NO',
  ]);
  doc = removeFunctionCall(doc, 0, functionCalls(doc, 0)[2]!.entry.id);
  expect(() => removeFunctionCall(doc, 1, first.id)).toThrow();
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  const native = exportNativeDefinitionsXml(saved);
  expect(native).toContain('Extra="retain"');
  const reload = imported(native);
  expect(
    functionCalls(reload, 0).map(({ entry }) => [
      entry.attributes.FunctionID,
      entry.attributes.LaunchEvent,
    ]),
  ).toEqual([
    ['B', 'launch'],
    ['A', 'self'],
  ]);
  expect(functionTaskUses(reload, 0)).toHaveLength(3);
  expect(functionCallHierarchy(reload)[0]?.children[1]?.recursive).toBe(true);
});

test('new call SortKey uses numeric maximum of all existing keys, even when lexical display order differs', () => {
  const original = imported(`<System Name="mixed"><Function ID="F" Name="Caller">
    <FunctionUsedByThis FunctionID="G" SortKey="9" Keep="yes"/>
    <FunctionUsedByThis FunctionID="H" SortKey="20"/>
  </Function><Function ID="G" Name="G"/><Function ID="H" Name="H"/></System>`);
  expect(functionCalls(original, 0).map(({ entry }) => entry.attributes.SortKey)).toEqual([
    '20',
    '9',
  ]);
  const next = changeFunctionCall(original, 0, undefined, 'F', 'self');
  const keyByTarget = (document: typeof next) =>
    Object.fromEntries(
      functionCalls(document, 0).map(({ entry }) => [
        entry.attributes.FunctionID,
        entry.attributes.SortKey,
      ]),
    );
  expect(keyByTarget(next)).toEqual({ F: '0030', G: '9', H: '20' });
  expect(keyByTarget(original)).toEqual({ G: '9', H: '20' });
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(next)));
  expect(keyByTarget(saved)).toEqual(keyByTarget(next));
  const exported = exportNativeDefinitionsXml(saved);
  expect(exported).toContain('Keep="yes"');
  expect(keyByTarget(imported(exported))).toEqual(keyByTarget(next));
});
