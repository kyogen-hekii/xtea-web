import { expect, test } from 'vitest';
import {
  attachProcedureTool,
  assertProcedureIOUnreferenced,
  detachProcedureTool,
  editProcedureOperations,
  moveProcedureTool,
  nativeDefinitionsOf,
  newDocument,
  procedureAssociations,
  procedureDescription,
  procedureIOs,
  procedureOperations,
  protocolOf,
  resolveProcedureTarget,
  saveDesignFunction,
  changeRoleTask,
  deleteDesignFunction,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'procedure',
    files: [{ name: 'procedure.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const fixture = `<System><Role ID="R"/><Task ID="T" RoleID="R"><TaskAction Label="one" SortKey="0010" IndentLevel="0"><TaskFunctionIO FunctionID="F" IOID="P" SortKey="0030" IOIDSeq="" Operations="first#EOL#next" Custom="keep"><Future Attr="retained"/></TaskFunctionIO><TaskFunctionIO FunctionID="F" IOID="MISSING" SortKey="0040" Operations="lost"/><TaskFunctionIO FunctionID="DUP" IOID="0" SortKey="0050" Operations="ambiguous"/></TaskAction><TaskAction Label="two" SortKey="0020" IndentLevel="0"/></Task>
<Function ID="F" Name="function" Descriptions="function#EOL#note"><IOPanel ID="P" Name="Panel" SortKey="0020" Descriptions="visible#EOL#@@TECHNICAL NOTES#EOL#secret"/><IOSpool ID="S" Name="Spool" SortKey="0010"/><IOWebPage ID="W" Name="Web" FileName="page.html"/><IOTable ID="D" NameExtension="Table" TableID="TBL"/><IOPanel ID="SHARED"/><IOTable ID="SHARED"/></Function><Function ID="DUP"/><Function ID="DUP"/></System>`;
function setup() {
  const doc = imported(fixture);
  const task = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Task')!;
  const actions = protocolOf(doc, task.id).rows.map((row) => row.action.id);
  return { doc, taskId: task.id, actionId: actions[0]!, otherId: actions[1]! };
}
test('ordered canonical links, all kinds, IOIDSeq and replacement independently preserve provenance', () => {
  let { doc, taskId, actionId, otherId } = setup();
  const ioOrder = procedureIOs(doc, 0).map((io) => io.attributes.ID);
  expect(ioOrder.indexOf('S')).toBeLessThan(ioOrder.indexOf('P'));
  const initial = procedureAssociations(doc, taskId, actionId);
  expect(initial.map(({ entry }) => entry.attributes.SortKey)).toEqual(['0030', '0040', '0050']);
  expect(initial[1]!.target.io.status).toBe('missing');
  expect(initial[2]!.target.function.status).toBe('ambiguous');
  expect(resolveProcedureTarget(doc, 'F', 'SHARED').io.status).toBe('ambiguous');
  expect(() => deleteDesignFunction(doc, 0)).toThrow(/参照/);
  expect(() =>
    saveDesignFunction(
      doc,
      { ID: 'RENAMED', Name: 'function', FunctionTypeID: '', Descriptions: '', DocFile: '' },
      0,
    ),
  ).toThrow(/参照/);
  const panel = procedureIOs(doc, 0).find((io) => io.attributes.ID === 'P')!;
  expect(() => assertProcedureIOUnreferenced(doc, 0, panel.id)).toThrow(/参照/);
  expect(() =>
    assertProcedureIOUnreferenced(
      doc,
      0,
      procedureIOs(doc, 0).find((io) => io.attributes.ID === 'SHARED')!.id,
    ),
  ).toThrow(/曖昧/);
  expect(() =>
    assertProcedureIOUnreferenced(
      doc,
      0,
      procedureIOs(doc, 0).find((io) => io.attributes.ID === 'S')!.id,
    ),
  ).not.toThrow();
  expect(procedureDescription(doc, initial[0]!.target)).toBe('visible\n');
  expect(panel.attributes.Descriptions).toContain('secret');
  expect(() => attachProcedureTool(doc, taskId, actionId, 1)).toThrow(/曖昧/);
  expect(() =>
    attachProcedureTool(
      doc,
      taskId,
      actionId,
      0,
      procedureIOs(doc, 0).find((io) => io.attributes.ID === 'SHARED')!.id,
    ),
  ).toThrow(/曖昧/);
  expect(() =>
    attachProcedureTool(doc, taskId, otherId, 0, panel.id, initial[0]!.entry.id),
  ).toThrow(/関連/);
  expect(() =>
    editProcedureOperations(doc, taskId, actionId, initial[0]!.entry.id, '\u0001'),
  ).toThrow();
  const original = doc;
  expect(doc).toBe(original);
  doc = attachProcedureTool(doc, taskId, actionId, 0, panel.id);
  const duplicate = procedureAssociations(doc, taskId, actionId).at(-1)!.entry;
  expect(duplicate.attributes).toMatchObject({ IOIDSeq: '1', SortKey: '0060' });
  doc = attachProcedureTool(doc, taskId, actionId, 0, panel.id);
  expect(procedureAssociations(doc, taskId, actionId).at(-1)!.entry.attributes.IOIDSeq).toBe('2');
  const spool = procedureIOs(doc, 0).find((io) => io.attributes.ID === 'S')!;
  doc = attachProcedureTool(doc, taskId, actionId, 0, spool.id, duplicate.id);
  expect(
    procedureAssociations(doc, taskId, actionId).find(({ entry }) => entry.id === duplicate.id)!
      .entry.attributes.IOIDSeq,
  ).toBe('1');
  doc = attachProcedureTool(doc, taskId, actionId, 0);
  for (const id of ['S', 'W', 'D'])
    doc = attachProcedureTool(
      doc,
      taskId,
      actionId,
      0,
      procedureIOs(doc, 0).find((io) => io.attributes.ID === id)!.id,
    );
  const web = procedureAssociations(doc, taskId, actionId).find(
    ({ entry }) => entry.attributes.IOID === 'W',
  )!.entry;
  doc = attachProcedureTool(
    doc,
    taskId,
    actionId,
    0,
    procedureIOs(doc, 0).find((io) => io.attributes.ID === 'S')!.id,
    initial[0]!.entry.id,
  );
  expect(procedureAssociations(doc, taskId, actionId)[0]!.entry.attributes).toMatchObject({
    IOID: 'S',
    SortKey: '0030',
    Operations: 'first#EOL#next',
  });
  doc = editProcedureOperations(doc, taskId, actionId, initial[0]!.entry.id, 'new\noperation');
  expect(procedureOperations(procedureAssociations(doc, taskId, actionId)[0]!.entry)).toBe(
    'new\noperation',
  );
  const webPosition = procedureAssociations(doc, taskId, actionId).findIndex(
    ({ entry }) => entry.id === web.id,
  );
  doc = moveProcedureTool(doc, taskId, actionId, web.id, -1);
  expect(
    procedureAssociations(doc, taskId, actionId).findIndex(({ entry }) => entry.id === web.id),
  ).toBe(webPosition - 1);
  doc = detachProcedureTool(doc, taskId, actionId, duplicate.id);
  expect(
    procedureAssociations(doc, taskId, actionId).some(({ entry }) => entry.id === duplicate.id),
  ).toBe(false);
  expect(procedureAssociations(doc, taskId, otherId)).toHaveLength(0);
  const exported = exportNativeDefinitionsXml(doc);
  expect(exported).toContain('Custom="keep"');
  expect(exported).toContain('Attr="retained"');
  expect(exported).toContain('secret');
  expect(exported).toContain('Operations="new#EOL#operation"');
  const reloaded = imported(exported);
  const taskReloaded = nativeDefinitionsOf(reloaded).entries.find(
    (entry) => entry.kind === 'Task',
  )!;
  const actionReloaded = protocolOf(reloaded, taskReloaded.id).rows[0]!.action.id;
  expect(
    procedureAssociations(reloaded, taskReloaded.id, actionReloaded).map(({ entry }) => [
      entry.attributes.IOID,
      entry.attributes.IOIDSeq,
      entry.attributes.Operations,
    ]),
  ).toEqual(
    procedureAssociations(doc, taskId, actionId).map(({ entry }) => [
      entry.attributes.IOID,
      entry.attributes.IOIDSeq,
      entry.attributes.Operations,
    ]),
  );
});

test('Web-created Function can attach to a Web-created Task without a second association representation', () => {
  let doc = newDocument('design', 'web', 'web');
  doc = saveDesignFunction(doc, {
    ID: 'F',
    Name: 'web function',
    FunctionTypeID: '',
    Descriptions: 'note',
    DocFile: '',
  });
  doc = changeRoleTask(doc, 'Role', { ID: 'R', Name: 'role', SortKey: '', Descriptions: '' });
  const role = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Role')!;
  doc = changeRoleTask(
    doc,
    'Task',
    { ID: 'T', Name: 'task', SortKey: '', Descriptions: '' },
    role.id,
  );
  const task = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Task')!;
  const action = protocolOf(doc, task.id).rows[0]!.action;
  doc = attachProcedureTool(doc, task.id, action.id, 0);
  expect(procedureAssociations(doc, task.id, action.id)[0]!.entry.attributes).toMatchObject({
    FunctionID: 'F',
    IOID: '0',
    IOIDSeq: '',
    SortKey: '0010',
  });
  expect(exportNativeDefinitionsXml(doc)).toContain('<TaskFunctionIO');
});
