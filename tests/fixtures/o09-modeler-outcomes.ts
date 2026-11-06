import {
  addModelRelation,
  updateModelRelation,
  addTableKey,
  addKeyComponent,
  moveTableField,
  moveDiagramTables,
  newDocument,
  newField,
  newTable,
  previewDomainChange,
  saveTable,
  tableIdentity,
  setRelationshipConditions,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

export const o09ModelerItems = ['M04', 'M07', 'M08', 'M09', 'M10', 'M11', 'M12', 'M16'] as const;
export type O09ModelerItem = (typeof o09ModelerItems)[number];
const xml = `<System Name="Model" Extra="retain"><DataType ID="D" Name="Shared" BasicType="String" Length="10" Decimal="0" SQLExpression="VARCHAR(10)"/><Table ID="P" Name="Parent" Extra="parent"><TableField ID="key" Name="Key" DataTypeID="D" NotNull="true" SortKey="0010"/><TableField ID="spare" Name="Spare" DataTypeID="D" SortKey="0020"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="key"/></TableKey></Table><Table ID="C" Name="Child"><TableField ID="key" Name="Key" DataTypeID="D" NotNull="true"/><TableField ID="spare" Name="Spare" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="key"/></TableKey><TableKey ID="2" Type="FK"><TableKeyField FieldID="key"/></TableKey></Table><Relationship ID="R" Type="SUBTYPE" Table1ID="P" TableKey1ID="1" Table2ID="C" TableKey2ID="1" Extra="relation"/><Subsystem ID="A" Name="Main"><SubsystemTable TableID="P" BoxPosition="12,16"/></Subsystem><Future Flag="keep"/></System>`;

export function o09ModelerDefinition(imported: boolean) {
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Model',
      files: [{ name: 'model.xead', base64: Buffer.from(xml).toString('base64') }],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  let doc = newDocument('design', 'web_model', 'Model');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D',
        name: 'Shared',
        type: 'String',
        size: 10,
        scale: 0,
        sqlExpression: 'VARCHAR(10)',
        attributes: {},
      },
    ],
  };
  doc.tables = ['P', 'C'].map((id) => {
    const table = newTable(id, id);
    table.fields = ['key', 'spare'].map((field) => ({
      ...newField(field, field),
      domainId: 'D',
      type: 'String',
      size: 10,
      nullable: false,
    }));
    table.keys = [{ id: '1', type: 'PK', fields: ['key'] }];
    if (id === 'C') table.keys.push({ id: '2', type: 'FK', fields: ['key'] });
    return table;
  });
  doc = addModelRelation(doc, 'P', '1', 'C', '1', 'R');
  doc.diagrams = [
    {
      id: 'A',
      name: 'Main',
      relations: [],
      nodes: [{ table: 'P', x: 24, y: 32, visible: true, instance: '', attributes: {} }],
      attributes: {},
    },
  ];
  return { formatVersion: 2 as const, documents: [doc], mappings: [] };
}

export function editO09Modeler(doc: ModelDocument, item: O09ModelerItem) {
  if (item === 'M04')
    return previewDomainChange(
      doc,
      { ...doc.domains!.entries[0]!, size: 20, sqlExpression: 'VARCHAR(20)' },
      'edit',
    ).document;
  if (item === 'M07')
    return saveTable(doc, tableIdentity(doc.tables[0]!), {
      ...doc.tables[0]!,
      name: 'Edited parent',
      description: 'Edited description',
    });
  if (item === 'M08')
    return {
      ...doc,
      tables: [moveTableField(doc.tables[0]!, 'spare', 'up', 'SortKey'), doc.tables[1]!],
    };
  if (item === 'M09') {
    let table = addTableKey(doc.tables[0]!, 'SK');
    table = addKeyComponent(doc.relationships, table, table.keys.at(-1)!, 'spare');
    return { ...doc, tables: [table, doc.tables[1]!] };
  }
  if (item === 'M10') return updateModelRelation(doc, doc.relationships[0]!, 'P', '1', 'C', '2');
  if (item === 'M11')
    return setRelationshipConditions(doc, 'R', 'forward condition', 'reverse condition');
  if (item === 'M12') return moveDiagramTables(doc, 'A', new Map([['P', { x: 96, y: 128 }]]));
  return { ...doc, name: 'Edited design' };
}

export function invalidO09Modeler(doc: ModelDocument, item: O09ModelerItem) {
  const next = structuredClone(doc),
    long = 'x'.repeat(241);
  if (item === 'M04') next.domains!.entries[0]!.name = long;
  else if (item === 'M07') next.tables[0]!.name = long;
  else if (item === 'M08') next.tables[0]!.fields[0]!.name = long;
  else if (item === 'M09') next.tables[0]!.keys.at(-1)!.fields = ['missing'];
  else if (item === 'M10') next.relationships[0]!.attributes.TableKey2ID = 'missing';
  else if (item === 'M11') next.relationships[0]!.attributes.ExistWhen1 = 'x'.repeat(2_000_001);
  else if (item === 'M12') next.diagrams[0]!.nodes[0]!.x = Infinity;
  else next.name = long;
  return next;
}

export function o09ModelerProjection(doc: ModelDocument, item: O09ModelerItem): unknown {
  if (item === 'M04')
    return [
      doc.domains!.entries[0]!.size,
      doc.tables.flatMap((table) => table.fields.map((field) => field.size)),
    ];
  if (item === 'M07') return [doc.tables[0]!.name, doc.tables[0]!.description];
  if (item === 'M08') return doc.tables[0]!.fields.map((field) => field.id);
  if (item === 'M09') return doc.tables[0]!.keys.map((key) => [key.type, key.fields]);
  if (item === 'M10') {
    const r = doc.relationships[0]!;
    return [r.type, r.from, r.to, r.attributes.TableKey1ID, r.attributes.TableKey2ID];
  }
  if (item === 'M11')
    return [
      doc.relationships[0]!.attributes.ExistWhen1,
      doc.relationships[0]!.attributes.ExistWhen2,
    ];
  if (item === 'M12') return [doc.diagrams[0]!.nodes[0]!.x, doc.diagrams[0]!.nodes[0]!.y];
  return doc.name;
}

export const o09ExpectedModeler: Record<O09ModelerItem, unknown> = {
  M04: [20, [20, 20, 20, 20]],
  M07: ['Edited parent', 'Edited description'],
  M08: ['spare', 'key'],
  M09: [
    ['PK', ['key']],
    ['SK', ['spare']],
  ],
  M10: ['REFFER', 'P', 'C', '1', '2'],
  M11: ['forward condition', 'reverse condition'],
  M12: [96, 128],
  M16: 'Edited design',
};
