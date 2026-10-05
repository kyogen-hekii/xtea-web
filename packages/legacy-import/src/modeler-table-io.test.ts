import { expect, test } from 'vitest';
import {
  assignToSubsystem,
  externalTableIOWriteWarning,
  tableIOPositions,
  tableIOValues,
  copyTableIO,
  deleteTableIO,
  functionTableIO,
  newTableIOValues,
  resolveIOTable,
  saveTableIO,
  setTableIOField,
  tableIOFields,
  tableIOUses,
  nativeDefinitionsOf,
  modelDocumentSchema,
  newField,
  saveDesignFunction,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

const source = `<System Name="IO"><Subsystem ID="A" Name="Alpha"/><Subsystem ID="B" Name="Beta"/><Table ID="T" Name="Table" SubsystemID="A"><TableField ID="1" Name="First"/><TableField ID="2" Name="Second"/><TableKey ID="PK" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table><Function ID="F" Name="First" SubsystemID="A"><IOTable ID="1" TableID="T" Position="PRIMARY" SortKey="0010" OpR="+" Mystery="yes"><IOTableField FieldID="1" Descriptions="read" Custom="retain"/><Future Value="nested"/></IOTable></Function><Function ID="G" Name="Second" SubsystemID="B"><IOTable ID="1" TableID="T" OpU="+"/></Function></System>`;
function imported(xml = source) {
  const { bundle, sources } = importLegacyFiles({
    name: 'io',
    files: [{ name: 'io.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
test('native CRUD, positions, field synchronization, independent copy and unknown provenance survive export', () => {
  let doc = imported();
  const originalTree = doc.sourceTree;
  const io = functionTableIO(doc, 0)[0]!;
  expect(tableIOFields(doc, io).rows.map((row) => row.field.id)).toEqual(['1', '2']);
  expect(tableIOFields(doc, io).rows[1]!.matches).toHaveLength(0);
  expect(tableIOUses(doc, 'T').map((use) => [use.internal, use.operations])).toEqual([
    [true, 'R'],
    [false, 'U'],
  ]);
  const next = newTableIOValues(doc, 0, 'T');
  expect(next).toMatchObject({ ID: '2', SortKey: '0020', OpR: '+' });
  expect(() => saveTableIO(doc, 0, { ...next, Position: 'WRONG' })).toThrow(/ポジション/);
  expect(() => saveTableIO(doc, 0, { ...next, OpD: 'yes' })).toThrow(/操作区分/);
  expect(() => saveTableIO(doc, 0, { ...next, ID: '1' })).toThrow(/重複/);
  doc = saveTableIO(doc, 0, {
    ...next,
    Position: 'DETAIL',
    OpC: '+',
    OpR: '',
    OpU: '+',
    OpD: '+',
    NameExtension: 'backup',
  });
  const added = functionTableIO(doc, 0).find((item) => item.attributes.ID === '2')!;
  expect(tableIOFields(doc, added).rows.every((row) => row.matches.length === 1)).toBe(true);
  expect(tableIOUses(doc, 'T').map((use) => use.operations)).toEqual(['R', 'U', 'CUD']);
  doc = setTableIOField(doc, 0, io.id, '2', 'new instruction');
  doc = setTableIOField(doc, 0, io.id, '1', '');
  doc = copyTableIO(doc, 0, io.id);
  const copied = functionTableIO(doc, 0).find((item) => item.attributes.ID === '3')!;
  doc = setTableIOField(doc, 0, copied.id, '2', 'copy only');
  expect(tableIOFields(doc, io).rows[1]!.matches[0]!.attributes.Descriptions).toBe(
    'new instruction',
  );
  expect(() => saveTableIO(doc, 0, { ...next, TableID: 'X' }, io.id)).toThrow();
  doc = deleteTableIO(doc, 0, added.id);
  expect(doc.sourceTree).toBe(originalTree);
  const roundtrip = imported(exportNativeDefinitionsXml(modelDocumentSchema.parse(doc)));
  expect(functionTableIO(roundtrip, 0).map((item) => item.attributes.ID)).toEqual(['1', '3']);
  const reIO = functionTableIO(roundtrip, 0)[0]!;
  expect(tableIOFields(roundtrip, reIO).rows[1]!.matches[0]!.attributes.Descriptions).toBe(
    'new instruction',
  );
  expect(roundtrip.sourceTree).toContain('Mystery');
  expect(roundtrip.sourceTree).toContain('Future');
  expect(roundtrip.sourceTree).toContain('Custom');
  const copiedExport = roundtrip.sourceTree
    ? (JSON.parse(roundtrip.sourceTree) as {
        children: {
          name: string;
          children: {
            name: string;
            attributes: Record<string, string>;
            children: { name: string; attributes: Record<string, string> }[];
          }[];
        }[];
      })
    : undefined;
  const sourceIOs = copiedExport?.children
    .filter((item) => item.name === 'Function')[0]
    ?.children.filter((item) => item.name === 'IOTable');
  expect(sourceIOs?.find((item) => item.attributes.ID === '3')?.children).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'Future', attributes: { Value: 'nested' } }),
    ]),
  );
  expect(tableIOUses(roundtrip, 'T').map((use) => use.operations)).toEqual(['R', 'R', 'U']);
});
test('duplicate/dangling table and field references remain diagnosable and untouched', () => {
  let doc = imported(
    source.replace('<Function ID="G"', '<Table ID="T" Name="Duplicate"/><Function ID="G"'),
  );
  expect(resolveIOTable(doc, 'T').status).toBe('ambiguous');
  expect(() => newTableIOValues(doc, 0, 'T')).toThrow(/曖昧/);
  doc = imported(
    source
      .replace('TableID="T" Position', 'TableID="MISSING" Position')
      .replace('FieldID="1" Descriptions="read"', 'FieldID="MISSING" Descriptions="read"'),
  );
  expect(tableIOFields(doc, functionTableIO(doc, 0)[0]!).target.status).toBe('missing');
  expect(tableIOFields(doc, functionTableIO(doc, 0)[0]!).orphaned).toHaveLength(1);
  const io = functionTableIO(doc, 1)[0]!;
  const withDuplicate = modelDocumentSchema.parse({
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        {
          id: crypto.randomUUID(),
          kind: 'IOTableField',
          parentId: io.id,
          attributes: { FieldID: '1', Descriptions: 'duplicate' },
        },
        {
          id: crypto.randomUUID(),
          kind: 'IOTableField',
          parentId: io.id,
          attributes: { FieldID: '1', Descriptions: 'duplicate2' },
        },
      ],
    },
  });
  expect(tableIOFields(withDuplicate, io).rows[0]!.matches).toHaveLength(2);
  expect(() => setTableIOField(withDuplicate, 1, io.id, '1', 'changed')).toThrow(/曖昧/);
  const duplicateField = modelDocumentSchema.parse({
    ...doc,
    tables: doc.tables.map((table) =>
      table.id === 'T' ? { ...table, fields: [...table.fields, { ...table.fields[0]! }] } : table,
    ),
  });
  expect(tableIOFields(duplicateField, io).rows[0]!.ambiguous).toBe(true);
  expect(() => setTableIOField(duplicateField, 1, io.id, '1', 'changed')).toThrow(/曖昧/);
  expect(() =>
    deleteTableIO(withDuplicate, 0, functionTableIO(withDuplicate, 0)[0]!.id),
  ).not.toThrow();
});
test('Web-created Function IO uses the same canonical model and export/reimport, fields follow live table', () => {
  let doc = saveDesignFunction(imported(), {
    ID: 'WEB',
    Name: 'Web function',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
  doc = saveTableIO(doc, 2, newTableIOValues(doc, 2, 'T'));
  const io = functionTableIO(doc, 2)[0]!;
  doc = setTableIOField(doc, 2, io.id, '1', 'use');
  doc = {
    ...doc,
    tables: doc.tables.map((table) =>
      table.id === 'T' ? { ...table, fields: [...table.fields, newField('3', 'New')] } : table,
    ),
  };
  expect(tableIOFields(doc, io).rows.map((row) => row.field.id)).toEqual(['1', '2', '3']);
  expect(tableIOFields(doc, io).rows[0]!.matches[0]!.attributes.Descriptions).toBe('use');
  doc = setTableIOField(doc, 2, io.id, '2', 'new');
  const reloaded = imported(exportNativeDefinitionsXml(modelDocumentSchema.parse(doc)));
  const webIO = functionTableIO(reloaded, 2)[0]!;
  expect(webIO.attributes).toMatchObject({ TableID: 'T', OpR: '+' });
  expect(
    tableIOFields(reloaded, webIO)
      .rows.slice(0, 2)
      .map((row) => row.matches[0]?.attributes.Descriptions),
  ).toEqual(['use', 'new']);
});
test('native table IO multiline description uses #EOL#; field instruction remains raw; all five positions roundtrip', () => {
  let doc = imported(
    source
      .replace('OpR="+" Mystery', 'OpR="+" Descriptions="前段#EOL#後段" Mystery')
      .replace('Descriptions="read" Custom', 'Descriptions="raw#EOL#instruction" Custom'),
  );
  const io = functionTableIO(doc, 0)[0]!;
  expect(tableIOValues(io).Descriptions).toBe('前段\n後段');
  expect(tableIOFields(doc, io).rows[0]!.matches[0]!.attributes.Descriptions).toBe(
    'raw#EOL#instruction',
  );
  for (const position of tableIOPositions) {
    doc = saveTableIO(
      doc,
      0,
      {
        ...tableIOValues(functionTableIO(doc, 0)[0]!),
        Position: position,
        Descriptions: '新規\n複数行',
      },
      io.id,
    );
    expect(functionTableIO(doc, 0)[0]!.attributes).toMatchObject({
      Position: position,
      Descriptions: '新規#EOL#複数行',
    });
    const reloaded = imported(exportNativeDefinitionsXml(doc));
    expect(tableIOValues(functionTableIO(reloaded, 0)[0]!)).toMatchObject({
      Position: position,
      Descriptions: '新規\n複数行',
    });
    expect(
      tableIOFields(reloaded, functionTableIO(reloaded, 0)[0]!).rows[0]!.matches[0]!.attributes
        .Descriptions,
    ).toBe('raw#EOL#instruction');
  }
  expect(() =>
    saveTableIO(
      doc,
      0,
      { ...tableIOValues(functionTableIO(doc, 0)[0]!), Position: 'UNSUPPORTED' },
      io.id,
    ),
  ).toThrow(/ポジション/);
});
test('external C/U/D warnings are derived from live subsystem ownership, not R or stored flags', () => {
  let doc = imported();
  const ownerIO = functionTableIO(doc, 0)[0]!;
  const externalIO = functionTableIO(doc, 1)[0]!;
  const readOnly = { ...tableIOValues(externalIO), OpU: '', OpR: '+' };
  expect(externalTableIOWriteWarning(doc, 1, readOnly, externalIO)).toBe(false);
  expect(
    externalTableIOWriteWarning(doc, 0, { ...tableIOValues(ownerIO), OpD: '+' }, ownerIO),
  ).toBe(false);
  expect(externalTableIOWriteWarning(doc, 1, tableIOValues(externalIO), externalIO)).toBe(false);
  for (const op of ['OpC', 'OpU', 'OpD'] as const) {
    const proposed = { ...readOnly, [op]: '+' };
    expect(externalTableIOWriteWarning(doc, 1, proposed, externalIO)).toBe(op !== 'OpU');
    expect(externalTableIOWriteWarning(doc, 1, proposed)).toBe(true);
  }
  expect(
    externalTableIOWriteWarning(doc, 1, { ...tableIOValues(externalIO), OpC: '+' }, externalIO),
  ).toBe(true);
  doc = assignToSubsystem(doc, 'functions', 'G', 'A');
  expect(tableIOUses(doc, 'T').map((use) => use.internal)).toEqual([true, true]);
  expect(
    externalTableIOWriteWarning(doc, 1, { ...tableIOValues(externalIO), OpC: '+' }, externalIO),
  ).toBe(false);
  doc = assignToSubsystem(doc, 'tables', 'T', 'B');
  expect(tableIOUses(doc, 'T').map((use) => [use.internal, use.operations])).toEqual([
    [false, 'R'],
    [false, 'U'],
  ]);
  expect(
    externalTableIOWriteWarning(doc, 0, { ...tableIOValues(ownerIO), OpC: '+' }, ownerIO),
  ).toBe(true);
});
test('task IO links block unsafe identity changes and removal', () => {
  const doc = imported(
    source.replace(
      '</System>',
      '<Task ID="TASK"><TaskAction><TaskFunctionIO FunctionID="F" IOID="1"/></TaskAction></Task></System>',
    ),
  );
  const io = functionTableIO(doc, 0)[0]!;
  expect(() => deleteTableIO(doc, 0, io.id)).toThrow(/参照/);
  expect(() => saveTableIO(doc, 0, { ...newTableIOValues(doc, 0, 'T'), ID: '5' }, io.id)).toThrow(
    /参照/,
  );
});
