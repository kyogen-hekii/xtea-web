import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addProtocolAction,
  changeRoleTask,
  editProtocolAction,
  nativeDefinitionsOf,
  newDocument,
  pasteProtocolAction,
  protocolOf,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

test('persist/reload full owner protocol, copy identity, condition and descriptions without touching other owner', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-protocol-')));
  const id = store.create({ name: 'protocol' }).id;
  let doc = newDocument('design', 'design', 'protocol');
  doc = changeRoleTask(doc, 'Role', { ID: 'R', Name: 'role', SortKey: '', Descriptions: '' });
  const roleId = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Role')!.id;
  for (const ID of ['ONE', 'TWO'])
    doc = changeRoleTask(doc, 'Task', { ID, Name: ID, SortKey: '', Descriptions: '' }, roleId);
  const tasks = nativeDefinitionsOf(doc).entries.filter((entry) => entry.kind === 'Task');
  const first = tasks[0]!.id,
    second = tasks[1]!.id;
  const ownerAction = protocolOf(doc, first).rows[0]!.action.id;
  const added = addProtocolAction(doc, first, ownerAction);
  doc = editProtocolAction(added.document, first, added.id, {
    Label: 'sub',
    ExecuteIf: 'if ready',
    Descriptions: 'line1\nline2',
  });
  const pasted = pasteProtocolAction(doc, first, ownerAction, second, undefined, true);
  doc = pasted.document;
  const definition: ApplicationDefinition = { formatVersion: 2, documents: [doc], mappings: [] };
  store.saveApplication(id, 0, definition);
  const reloaded = store.application(id).definition.documents[0]!;
  expect(protocolOf(reloaded, first).rows.map((row) => row.level)).toEqual([0, 1]);
  expect(protocolOf(reloaded, second).rows.map((row) => row.level)).toEqual([0, 0, 1]);
  expect(protocolOf(reloaded, second).rows[2]!.action.id).not.toBe(added.id);
  expect(protocolOf(reloaded, first).rows[1]!.action.attributes).toMatchObject({
    ExecuteIf: 'if ready',
    Descriptions: 'line1#EOL#line2',
  });
});

test('copy preserves unknown descendant XML through storage reload, native export and reimport', () => {
  const xml =
    '<System><Task ID="T"><TaskAction SortKey="0010" IndentLevel="0" Label="root"><TaskFunctionIO FunctionID="F" IOID="I" IOIDSeq="1"/><Future><IOPanel><IOPanelField Name="retain"/></IOPanel></Future></TaskAction></Task></System>';
  const { bundle, sources } = importLegacyFiles({
    name: 'nested',
    files: [{ name: 'nested.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const original = definition.documents[0]!;
  const task = nativeDefinitionsOf(original).entries.find((entry) => entry.kind === 'Task')!;
  const root = protocolOf(original, task.id).rows[0]!.action;
  definition.documents[0] = pasteProtocolAction(
    original,
    task.id,
    root.id,
    task.id,
    undefined,
    false,
  ).document;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-protocol-unknown-')));
  const id = store.create({ name: 'nested' }).id;
  store.saveApplication(id, 0, definition);
  const saved = store.application(id).definition.documents[0]!;
  const exported = exportNativeDefinitionsXml(saved);
  expect(exported.match(/<IOPanelField Name="retain"/g)).toHaveLength(2);
  const next = importLegacyFiles({
    name: 'roundtrip',
    files: [{ name: 'roundtrip.xead', base64: Buffer.from(exported).toString('base64') }],
  });
  const reimported = applicationFromLegacy(
    next.bundle,
    Object.fromEntries(next.sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  expect(exportNativeDefinitionsXml(reimported).match(/<IOPanelField Name="retain"/g)).toHaveLength(
    2,
  );
  expect(
    nativeDefinitionsOf(reimported).entries.filter((entry) => entry.kind === 'TaskFunctionIO'),
  ).toHaveLength(2);
});
