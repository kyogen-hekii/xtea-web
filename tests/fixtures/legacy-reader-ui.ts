import {
  newDocument,
  addSubsystem,
  createTable,
  changeClassification,
  assignClassification,
  previewDomainChange,
  assignFieldDomain,
  addTableField,
  addTableKey,
  addKeyComponent,
  type ModelDocument,
} from '@xtea/model';

/** Unit-only setup through the same transactions used by the design UI. No exporter repair. */
export function nativeRelationUiFixture() {
  let document = addSubsystem(
    newDocument('design', 'ui-design', 'UI design'),
    'UI',
    'Application',
  )!;
  document = changeClassification(document, 'TableType', {
    ID: 'entity',
    Name: 'Entity',
    SortKey: '0010',
    Descriptions: '',
  });
  for (let index = 0; index < 2; index++) {
    document = createTable(document, 'UI').document;
    const table = document.tables[index]!;
    document = assignClassification(
      document,
      'TableType',
      {
        owner: 'table',
        id: table.id,
        name: table.name,
      },
      'entity',
    );
  }
  for (const id of ['identity', 'part']) {
    document = previewDomainChange(
      document,
      {
        id,
        name: id,
        type: 'String',
        size: 20,
        scale: 0,
        sqlExpression: 'VARCHAR(20)',
        attributes: {},
      },
      'create',
    ).document;
  }
  const parentId = document.tables[0]!.id,
    childId = document.tables[1]!.id;
  document = assignFieldDomain(document, parentId, 'ID', 'identity');
  document = assignFieldDomain(document, childId, 'ID', 'identity');
  document = addTableField(document, childId);
  const partId = document.tables[1]!.fields[1]!.id;
  document = assignFieldDomain(document, childId, partId, 'part');
  let child = document.tables[1]!;
  child = addKeyComponent([], child, child.keys[0]!, partId);
  child = addTableKey(child, 'SK');
  child = addKeyComponent([], child, child.keys.at(-1)!, 'ID');
  child = addTableKey(child, 'FK');
  child = addKeyComponent([], child, child.keys.at(-1)!, 'ID');
  document = { ...document, tables: [document.tables[0]!, child] };
  return {
    document,
    parentId,
    childId,
    parentKey: document.tables[0]!.keys[0]!.id!,
    keys: {
      SUBTYPE: child.keys.find((key) => key.type === 'SK')!.id!,
      FAMILY: child.keys.find((key) => key.type === 'PK')!.id!,
      REFFER: child.keys.find((key) => key.type === 'FK')!.id!,
    },
  };
}

export function replaceUiTable(document: ModelDocument, table: ModelDocument['tables'][number]) {
  return {
    ...document,
    tables: document.tables.map((item) => (item.id === table.id ? table : item)),
  };
}
