import { expect, test } from 'vitest';
import {
  addProtocolAction,
  changeRoleTask,
  deleteProtocolAction,
  editProtocolAction,
  moveProtocolAction,
  nativeDefinitionsOf,
  newDocument,
  pasteProtocolAction,
  protocolOf,
  roleTaskEntries,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'protocol',
    files: [{ name: 'protocol.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const fixture = `<System><Role ID="R"/><Task ID="T" RoleID="R">
<TaskAction SortKey="0030" IndentLevel="1" Label="sub" Descriptions="a#EOL#b" Unknown="child"><TaskFunctionIO FunctionID="F" IOID="X" IOIDSeq="1" Operations="go" Custom="io"/></TaskAction>
<TaskAction SortKey="0010" IndentLevel="0" Label="root" Unknown="parent"><Future Value="retained"/></TaskAction>
<TaskAction SortKey="0040" IndentLevel="0" Label="next"/>
<TaskAction SortKey="0020" IndentLevel="1" Label="first"/>
</Task><Task ID="OTHER" RoleID="R"><TaskAction SortKey="0100" IndentLevel="0" Label="untouched"/></Task></System>`;
function setup() {
  const document = imported(fixture);
  const task = nativeDefinitionsOf(document).entries.find(
    (entry) => entry.kind === 'Task' && entry.attributes.ID === 'T',
  )!;
  const other = nativeDefinitionsOf(document).entries.find(
    (entry) => entry.kind === 'Task' && entry.attributes.ID === 'OTHER',
  )!;
  return { document, taskId: task.id, otherId: other.id };
}
const labels = (document: ModelDocument, taskId: string) =>
  protocolOf(document, taskId).rows.map((row) => `${row.level}:${row.action.attributes.Label}`);

test('sort order, all roots, nesting, editing, subtree moves and invalid operations are atomic', () => {
  let { document: doc, taskId, otherId } = setup();
  expect(labels(doc, taskId)).toEqual(['0:root', '1:first', '1:sub', '0:next']);
  const original = doc;
  const rows = protocolOf(doc, taskId).rows;
  expect(() => moveProtocolAction(doc, taskId, rows[0]!.action.id, 'up')).toThrow();
  expect(() => moveProtocolAction(doc, taskId, rows[0]!.action.id, 'indent')).toThrow();
  expect(() =>
    editProtocolAction(doc, otherId, rows[0]!.action.id, {
      Label: 'x',
      ExecuteIf: '',
      Descriptions: '',
    }),
  ).toThrow();
  expect(() =>
    editProtocolAction(doc, taskId, rows[0]!.action.id, {
      Label: '\u0001',
      ExecuteIf: '',
      Descriptions: '',
    }),
  ).toThrow();
  expect(doc).toBe(original);
  doc = moveProtocolAction(doc, taskId, rows[2]!.action.id, 'up');
  expect(labels(doc, taskId)).toEqual(['0:root', '1:sub', '1:first', '0:next']);
  doc = moveProtocolAction(doc, taskId, rows[2]!.action.id, 'outdent');
  expect(labels(doc, taskId)).toEqual(['0:root', '1:first', '0:sub', '0:next']);
  doc = moveProtocolAction(doc, taskId, rows[2]!.action.id, 'indent');
  expect(labels(doc, taskId)).toEqual(['0:root', '1:first', '1:sub', '0:next']);
  doc = moveProtocolAction(doc, taskId, rows[0]!.action.id, 'down');
  expect(labels(doc, taskId)).toEqual(['0:next', '0:root', '1:first', '1:sub']);
  doc = moveProtocolAction(doc, taskId, rows[0]!.action.id, 'up');
  expect(labels(doc, taskId)).toEqual(['0:root', '1:first', '1:sub', '0:next']);
  doc = editProtocolAction(doc, taskId, rows[2]!.action.id, {
    Label: 'edited',
    ExecuteIf: 'if',
    Descriptions: 'new\nline',
  });
  expect(exportNativeDefinitionsXml(doc)).toContain('ExecuteIf="if"');
  expect(exportNativeDefinitionsXml(doc)).toContain('Descriptions="new#EOL#line"');
  expect(
    labels(
      imported(exportNativeDefinitionsXml(doc)),
      nativeDefinitionsOf(imported(exportNativeDefinitionsXml(doc))).entries.find(
        (entry) => entry.kind === 'Task' && entry.attributes.ID === 'T',
      )!.id,
    ),
  ).toEqual(labels(doc, taskId));
  expect(labels(doc, otherId)).toEqual(['0:untouched']);
});

test('copy >9 descendants, fresh canonical identities, IO and unknown metadata, separate edits and deletion', () => {
  let { document: doc, taskId, otherId } = setup();
  const source = protocolOf(doc, taskId).rows[0]!.action.id;
  for (let i = 0; i < 12; i++) doc = addProtocolAction(doc, taskId, source).document;
  expect(protocolOf(doc, taskId).rows).toHaveLength(16);
  const result = pasteProtocolAction(doc, taskId, source, otherId, undefined, true);
  doc = result.document;
  expect(protocolOf(doc, otherId).rows).toHaveLength(16);
  expect(protocolOf(doc, otherId).rows[1]!.action.id).not.toBe(
    protocolOf(doc, taskId).rows[1]!.action.id,
  );
  const output = exportNativeDefinitionsXml(doc);
  expect(output).toContain('Unknown="parent"');
  expect(output).toContain('Unknown="child"');
  expect(output).toContain('Custom="io"');
  expect(output.match(/<Future Value="retained"/g)).toHaveLength(2);
  expect(
    protocolOf(doc, otherId).rows.find((row) => row.action.attributes.Label === 'sub')!
      .associationCount,
  ).toBe(1);
  doc = editProtocolAction(doc, otherId, result.id, {
    Label: 'copy only',
    ExecuteIf: '',
    Descriptions: '',
  });
  expect(labels(doc, taskId)[0]).toBe('0:root');
  doc = deleteProtocolAction(doc, otherId, result.id);
  expect(labels(doc, otherId)).toEqual(['0:untouched']);
  expect(labels(doc, taskId)).toHaveLength(16);
});

test('single-action copy excludes descendants but retains its IO, unknown attributes and fresh identity', () => {
  let { document: doc, taskId } = setup();
  const sub = protocolOf(doc, taskId).rows.find(
    (row) => row.action.attributes.Label === 'sub',
  )!.action;
  const originalChild = addProtocolAction(doc, taskId, sub.id);
  doc = editProtocolAction(originalChild.document, taskId, originalChild.id, {
    Label: 'grandchild',
    ExecuteIf: '',
    Descriptions: '',
  });
  const next = protocolOf(doc, taskId).rows.find(
    (row) => row.action.attributes.Label === 'next',
  )!.action;
  const originalIO = nativeDefinitionsOf(doc).entries.find(
    (entry) => entry.kind === 'TaskFunctionIO' && entry.parentId === sub.id,
  )!;
  const copied = pasteProtocolAction(doc, taskId, sub.id, taskId, next.id, false);
  doc = copied.document;
  const rows = protocolOf(doc, taskId).rows;
  expect(
    rows.map((row) => row.action.attributes.Label).filter((label) => label === 'grandchild'),
  ).toHaveLength(1);
  expect(rows.at(-1)).toMatchObject({ level: 1, associationCount: 1 });
  expect(rows.at(-1)!.action.id).toBe(copied.id);
  expect(rows.at(-1)!.action.id).not.toBe(sub.id);
  const copiedIO = nativeDefinitionsOf(doc).entries.find(
    (entry) => entry.kind === 'TaskFunctionIO' && entry.parentId === copied.id,
  )!;
  expect(copiedIO.id).not.toBe(originalIO.id);
  expect(copiedIO.attributes).toEqual(originalIO.attributes);
  const output = exportNativeDefinitionsXml(doc);
  expect(output.match(/Unknown="child"/g)).toHaveLength(2);
  expect(output.match(/Custom="io"/g)).toHaveLength(2);
  doc = editProtocolAction(doc, taskId, copied.id, {
    Label: 'copy only',
    ExecuteIf: 'yes',
    Descriptions: 'copy',
  });
  expect(
    protocolOf(doc, taskId).rows.find((row) => row.action.id === sub.id)!.action.attributes.Label,
  ).toBe('sub');
  const reloaded = imported(exportNativeDefinitionsXml(doc));
  const task = nativeDefinitionsOf(reloaded).entries.find(
    (entry) => entry.kind === 'Task' && entry.attributes.ID === 'T',
  )!;
  expect(
    protocolOf(reloaded, task.id).rows.find((row) => row.action.attributes.Label === 'copy only')!
      .associationCount,
  ).toBe(1);
});

test('copied unknown subtree retains familiar descriptor names outside canonical paths across reimport', () => {
  const xml =
    '<System><Task ID="T"><TaskAction SortKey="0010" IndentLevel="0" Label="original"><TaskFunctionIO FunctionID="F" IOID="I" IOIDSeq="1"/><Future><IOPanel><IOPanelField Name="retain"/></IOPanel></Future></TaskAction></Task></System>';
  let doc = imported(xml);
  const task = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Task')!;
  const action = protocolOf(doc, task.id).rows[0]!.action;
  doc = pasteProtocolAction(doc, task.id, action.id, task.id, undefined, false).document;
  for (const model of [doc, imported(exportNativeDefinitionsXml(doc))]) {
    const output = exportNativeDefinitionsXml(model);
    expect(output.match(/<IOPanelField Name="retain"/g)).toHaveLength(2);
    const source = imported(output);
    const root = JSON.parse(source.sourceTree);
    const actions = root.children
      .find((node: { name: string }) => node.name === 'Task')
      .children.filter((node: { name: string }) => node.name === 'TaskAction');
    expect(actions).toHaveLength(2);
    for (const item of actions)
      expect(
        item.children.find((node: { name: string }) => node.name === 'Future')?.children[0]
          ?.children[0]?.attributes.Name,
      ).toBe('retain');
    const ids = actions.map((item: { id: string }) => item.id);
    expect(new Set(ids).size).toBe(2);
  }
});

test('malformed sort and indentation remain visible but cannot be mutated', () => {
  for (const malformed of [
    'IndentLevel="3"',
    'IndentLevel="bad"',
    'SortKey="0010"',
    'SortKey=""',
  ]) {
    const replacement = malformed.startsWith('SortKey')
      ? `${malformed} IndentLevel="1"`
      : `SortKey="0020" ${malformed}`;
    const broken = imported(fixture.replace('SortKey="0020" IndentLevel="1"', replacement));
    const taskId = nativeDefinitionsOf(broken).entries.find(
      (entry) => entry.kind === 'Task' && entry.attributes.ID === 'T',
    )!.id;
    expect(protocolOf(broken, taskId).diagnostics.length).toBeGreaterThan(0);
    const id = nativeDefinitionsOf(broken).entries.find((entry) => entry.kind === 'TaskAction')!.id;
    expect(() => addProtocolAction(broken, taskId, id)).toThrow(/階層/);
  }
});

test('ID-less and duplicate source action attributes use canonical source identity, not a business key', () => {
  const doc = imported(
    '<System><Task ID="D"><TaskAction Label="same" SortKey="0010" IndentLevel="0" Unknown="one"/><TaskAction Label="same" SortKey="0020" IndentLevel="0" Unknown="two"/></Task><Task ID="D"><TaskAction Label="same" SortKey="0010" IndentLevel="0" Unknown="third"/></Task></System>',
  );
  const tasks = nativeDefinitionsOf(doc).entries.filter((entry) => entry.kind === 'Task');
  const rows = protocolOf(doc, tasks[0]!.id).rows;
  expect(rows[0]!.action.id).not.toBe(rows[1]!.action.id);
  const edited = editProtocolAction(doc, tasks[0]!.id, rows[1]!.action.id, {
    Label: 'changed',
    ExecuteIf: '',
    Descriptions: '',
  });
  const output = exportNativeDefinitionsXml(edited);
  expect(output).toContain('Label="changed"');
  expect(output).toContain('Unknown="one"');
  expect(output).toContain('Unknown="third"');
  expect(protocolOf(edited, tasks[1]!.id).rows[0]!.action.attributes.Label).toBe('same');
  expect(() => deleteProtocolAction(edited, tasks[1]!.id, rows[1]!.action.id)).toThrow();
});

test('absent owner IDs never imply a Task belongs to an ID-less Role', () => {
  const doc = imported(
    '<System><Role Name="ID-less"/><Task ID="T"><TaskAction SortKey="0010" IndentLevel="0" Label="root"/></Task></System>',
  );
  const role = roleTaskEntries(doc, 'Role')[0]!;
  expect(roleTaskEntries(doc, 'Task', role.id)).toEqual([]);
  const task = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Task')!;
  expect(protocolOf(doc, task.id).rows[0]!.action.attributes.Label).toBe('root');
});

test('browser design protocol roundtrips through native export', () => {
  let doc = newDocument('design', 'web', 'web');
  doc = changeRoleTask(doc, 'Role', { ID: 'R', Name: 'role', SortKey: '', Descriptions: '' });
  const role = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Role')!;
  doc = changeRoleTask(
    doc,
    'Task',
    { ID: 'T', Name: 'task', SortKey: '', Descriptions: '' },
    role.id,
  );
  const task = nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Task')!;
  const child = addProtocolAction(doc, task.id, protocolOf(doc, task.id).rows[0]!.action.id);
  doc = editProtocolAction(child.document, task.id, child.id, {
    Label: 'child',
    ExecuteIf: 'when',
    Descriptions: 'one\ntwo',
  });
  const reloaded = imported(exportNativeDefinitionsXml(doc));
  const taskReload = nativeDefinitionsOf(reloaded).entries.find((entry) => entry.kind === 'Task')!;
  expect(labels(reloaded, taskReload.id)).toEqual(['0:Do something', '1:child']);
  expect(exportNativeDefinitionsXml(doc)).toContain('one#EOL#two');
});
