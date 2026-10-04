import { expect, test } from 'vitest';
import {
  changeClassification,
  changeRoleTask,
  deleteRoleTask,
  decodeLegacyEol,
  moveRoleTask,
  newDocument,
  roleTaskEntries,
  nativeDefinitionsOf,
  modelDocumentSchema,
  type ModelDocument,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy, exportNativeDefinitionsXml } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'roles',
    files: [{ name: 'roles.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const role = (ID: string, DepartmentID = 'D') => ({
  ID,
  Name: ID,
  SortKey: '',
  Descriptions: '',
  DepartmentID,
});
const task = (ID: string, TaskTypeID = 'T') => ({
  ID,
  Name: ID,
  SortKey: '',
  Descriptions: '',
  Event: '通知<EOL>到着',
  TaskTypeID,
});
function blank() {
  let doc = newDocument('design', 'design', 'd');
  doc = changeClassification(doc, 'Department', {
    ID: 'D',
    Name: '部門',
    SortKey: '',
    Descriptions: '',
  });
  doc = changeClassification(doc, 'TaskType', {
    ID: 'T',
    Name: '業務',
    SortKey: '',
    Descriptions: '',
  });
  return doc;
}

test('new design: owner/reference, identity propagation, literal event, order and safe deletion', () => {
  let doc = blank();
  expect(() => changeRoleTask(doc, 'Role', role('R', 'missing'))).toThrow(/部門/);
  doc = changeRoleTask(doc, 'Role', role('R'));
  const firstRole = roleTaskEntries(doc, 'Role')[0]!;
  expect(() => changeRoleTask(doc, 'Task', task('X', 'missing'), firstRole.id)).toThrow(
    /業務タイプ/,
  );
  expect(() => changeRoleTask(doc, 'Task', task('X'), 'missing')).toThrow(/職種/);
  doc = changeRoleTask(doc, 'Task', task('X'), firstRole.id);
  const firstTask = roleTaskEntries(doc, 'Task', firstRole.id)[0]!;
  expect(
    nativeDefinitionsOf(doc).entries.find(
      (entry) => entry.parentId === firstTask.id && entry.kind === 'TaskAction',
    )?.attributes,
  ).toMatchObject({ Label: 'Do something', IndentLevel: '0', SortKey: '0100' });
  doc = changeRoleTask(doc, 'Task', task('Y'), firstRole.id);
  expect(roleTaskEntries(doc, 'Task', firstRole.id).map((entry) => entry.attributes.ID)).toEqual([
    'X',
    'Y',
  ]);
  doc = moveRoleTask(
    doc,
    'Task',
    roleTaskEntries(doc, 'Task', firstRole.id)[1]!.id,
    -1,
    firstRole.id,
  );
  expect(roleTaskEntries(doc, 'Task', firstRole.id).map((entry) => entry.attributes.ID)).toEqual([
    'Y',
    'X',
  ]);
  doc = changeRoleTask(doc, 'Role', role('NEW'), undefined, firstRole.id);
  expect(
    roleTaskEntries(doc, 'Task', firstRole.id).map((entry) => entry.attributes.RoleID),
  ).toEqual(['NEW', 'NEW']);
  expect(() => deleteRoleTask(doc, 'Role', firstRole.id)).toThrow(/担当業務/);
  doc = deleteRoleTask(doc, 'Task', firstTask.id);
  expect(roleTaskEntries(doc, 'Task', firstRole.id)).toHaveLength(1);
  expect(nativeDefinitionsOf(doc).entries.some((entry) => entry.parentId === firstTask.id)).toBe(
    false,
  );
  expect(() => changeRoleTask(doc, 'Role', role('bad id'))).toThrow(/ID/);
  expect(() =>
    changeRoleTask(doc, 'Task', { ...task('Z'), Event: '\u0001' }, firstRole.id),
  ).toThrow(/XML/);
  expect(exportNativeDefinitionsXml(doc)).toContain('Event="通知&lt;EOL&gt;到着"');
  const restored = imported(exportNativeDefinitionsXml(doc));
  expect(
    roleTaskEntries(restored, 'Task', roleTaskEntries(restored, 'Role')[0]!.id)[0]!.attributes
      .Event,
  ).toBe('通知<EOL>到着');
  expect(modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  expect(roleTaskEntries(blank(), 'Role')).toHaveLength(0);
});

test('import parity: unknown attributes, mixed children and protocol/IO survive owner edits and reload', () => {
  const xml =
    '<System Name="s"><Department ID="D"/><TaskType ID="T"/><Role ID="R" Name="initial" DepartmentID="D" Extra="role"/><Task ID="X" Name="task" RoleID="R" TaskTypeID="T" Event="a&lt;EOL&gt;b" Other="task"><TaskAction Label="check" ExecuteIf="yes" IndentLevel="0" SortKey="0100" Unknown="action"><TaskFunctionIO FunctionID="F" IOID="I" IOIDSeq="1" Operations="go" Custom="io"/></TaskAction><Future Value="keep"/></Task></System>';
  let doc = imported(xml);
  const r = roleTaskEntries(doc, 'Role')[0]!;
  const t = roleTaskEntries(doc, 'Task', r.id)[0]!;
  doc = changeRoleTask(doc, 'Role', { ...role('R'), Name: 'changed' }, undefined, r.id);
  doc = changeRoleTask(doc, 'Task', { ...task('X'), Event: 'new<EOL>line' }, r.id, t.id);
  doc = changeClassification(
    doc,
    'Department',
    { ID: 'NEW', Name: 'renamed', SortKey: '', Descriptions: '' },
    nativeDefinitionsOf(doc).entries.find((entry) => entry.kind === 'Department')!.id,
  );
  expect(roleTaskEntries(doc, 'Role')[0]!.attributes.DepartmentID).toBe('NEW');
  expect(doc.sourceTree).toBe(imported(xml).sourceTree);
  const out = exportNativeDefinitionsXml(doc);
  for (const value of [
    'Extra="role"',
    'Other="task"',
    'Unknown="action"',
    'Custom="io"',
    '<Future Value="keep"',
    'TaskTypeID="T"',
    'Event="new&lt;EOL&gt;line"',
  ])
    expect(out).toContain(value);
  const reload = imported(out);
  expect(
    roleTaskEntries(reload, 'Task', roleTaskEntries(reload, 'Role')[0]!.id)[0]!.attributes.Event,
  ).toBe('new<EOL>line');
  expect(
    deleteRoleTask(doc, 'Task', t.id).nativeDefinitions!.entries.some(
      (entry) => entry.kind === 'TaskAction',
    ),
  ).toBe(false);
});

test('Role and Task descriptions decode native #EOL# in the inspector, encode on edit and roundtrip; Event stays literal', () => {
  const xml =
    '<System><Department ID="D"/><TaskType ID="T"/><Role ID="R" DepartmentID="D" Descriptions="first#EOL#second"/><Task ID="X" RoleID="R" TaskTypeID="T" Descriptions="one#EOL#two" Event="a&lt;EOL&gt;b"/></System>';
  let doc = imported(xml);
  const r = roleTaskEntries(doc, 'Role')[0]!;
  const t = roleTaskEntries(doc, 'Task', r.id)[0]!;
  expect(decodeLegacyEol(r.attributes.Descriptions ?? '')).toBe('first\nsecond');
  expect(decodeLegacyEol(t.attributes.Descriptions ?? '')).toBe('one\ntwo');
  // <EOL> is the Event flow marker, not the #EOL# description delimiter.
  expect(decodeLegacyEol('first<EOL>second')).toBe('first<EOL>second');
  doc = changeRoleTask(doc, 'Role', { ...role('R'), Descriptions: 'new\nlast\n' }, undefined, r.id);
  doc = changeRoleTask(
    doc,
    'Task',
    { ...task('X'), Descriptions: 'updated\nline', Event: 'a<EOL>b' },
    r.id,
    t.id,
  );
  expect(roleTaskEntries(doc, 'Role')[0]!.attributes.Descriptions).toBe('new#EOL#last#EOL#');
  expect(roleTaskEntries(doc, 'Task', r.id)[0]!.attributes.Descriptions).toBe('updated#EOL#line');
  const output = exportNativeDefinitionsXml(doc);
  expect(output).toContain('Descriptions="new#EOL#last#EOL#"');
  expect(output).toContain('Descriptions="updated#EOL#line"');
  expect(output).toContain('Event="a&lt;EOL&gt;b"');
  const reopened = imported(output);
  expect(decodeLegacyEol(roleTaskEntries(reopened, 'Role')[0]!.attributes.Descriptions ?? '')).toBe(
    'new\nlast\n',
  );
  expect(
    decodeLegacyEol(
      roleTaskEntries(reopened, 'Task', roleTaskEntries(reopened, 'Role')[0]!.id)[0]!.attributes
        .Descriptions ?? '',
    ),
  ).toBe('updated\nline');
});

test.each([
  {
    kind: 'Role' as const,
    source: '<System><Department ID="D" RoleID="R"/><Role ID="R" DepartmentID="D"/></System>',
    id: 'R',
  },
  {
    kind: 'Task' as const,
    source:
      '<System><Department ID="D" TaskID="X"/><Role ID="R" DepartmentID="D"/><Task ID="X" RoleID="R"/></System>',
    id: 'X',
  },
])(
  '$kind: unknown reference attribute on a projected node blocks rename/delete without changing source',
  ({ kind, source, id }) => {
    const doc = imported(source);
    const before = JSON.stringify(doc);
    const owner =
      kind === 'Role'
        ? roleTaskEntries(doc, 'Role')[0]!
        : roleTaskEntries(doc, 'Task', roleTaskEntries(doc, 'Role')[0]!.id)[0]!;
    const parentId = kind === 'Task' ? roleTaskEntries(doc, 'Role')[0]!.id : undefined;
    const values = kind === 'Role' ? role('NEW') : task('NEW', '');
    expect(() => changeRoleTask(doc, kind, values, parentId, owner.id)).toThrow(/参照/);
    expect(() => deleteRoleTask(doc, kind, owner.id)).toThrow(/参照/);
    expect(JSON.stringify(doc)).toBe(before);
    expect(exportNativeDefinitionsXml(doc)).toContain(`${kind}ID="${id}"`);
  },
);

test('unprojected and dataflow references reject identity changes/deletion; duplicate imported IDs remain readable', () => {
  const xml =
    '<System><Department ID="D"/><Role ID="R" DepartmentID="D"/><Task ID="X" RoleID="R"/><SubjectArea ID="A"><DataflowNode ID="N" RoleID="R" TaskID="X"/></SubjectArea><Container><Other RoleID="R"/></Container></System>';
  const doc = imported(xml);
  const r = roleTaskEntries(doc, 'Role')[0]!;
  const t = roleTaskEntries(doc, 'Task', r.id)[0]!;
  expect(() => changeRoleTask(doc, 'Role', role('NEW'), undefined, r.id)).toThrow(/参照/);
  expect(() => changeRoleTask(doc, 'Task', task('NEW', ''), r.id, t.id)).toThrow(/参照/);
  expect(() => deleteRoleTask(doc, 'Task', t.id)).toThrow(/参照/);
  expect(() => deleteRoleTask(doc, 'Role', r.id)).toThrow(/参照/);
  const duplicated = imported(
    '<System><Department ID="D"/><Role ID="R" DepartmentID="D"/><Role ID="R" DepartmentID="D"/><Task ID="X" RoleID="R"/></System>',
  );
  expect(roleTaskEntries(duplicated, 'Role')).toHaveLength(2);
  expect(
    roleTaskEntries(duplicated, 'Task', roleTaskEntries(duplicated, 'Role')[0]!.id),
  ).toHaveLength(0);
  expect(() =>
    changeRoleTask(
      duplicated,
      'Role',
      role('NEW'),
      undefined,
      roleTaskEntries(duplicated, 'Role')[0]!.id,
    ),
  ).toThrow(/曖昧/);
});
