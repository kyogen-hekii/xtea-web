import { newField, newFunction, newTable } from '@xtea/model';
import { headerExecutionFixture } from './header-execution';

export function headerTreeFixture(prefix = 'Composition') {
  const f = headerExecutionFixture(prefix);
  const edge = newTable(prefix + '_EDGES', '関係');
  const integer = (id: string) => ({ ...newField(id, id), type: 'INTEGER', size: 6 });
  const code = (id: string) => ({ ...newField(id, id), type: 'CHAR', size: 8 });
  edge.fields = [
    integer('SEQ'),
    integer('UY'),
    code('UC'),
    integer('DY'),
    code('DC'),
    newField('NOTE', '関係名'),
  ];
  edge.keys = [{ type: 'PK', fields: ['SEQ'] }];
  const edgeEdit = newFunction(prefix + '_EDGE_EDIT', edge, 'XF200');
  f.document.tables.push(edge);
  f.document.functions.push(edgeEdit);
  Object.assign(f.header.attributes, {
    StructureTable: edge.id,
    StructureUpperKeys: 'UY;UC',
    StructureChildKeys: 'DY;DC',
    StructureViewWidth: '220',
    StructureViewTitle: '部品一覧',
    StructureOrderBy: 'SEQ(D)',
    StructureRootText: "'起点: ';TITLE",
    StructureNodeText: `${f.table.id}.TITLE;': ';${edge.id}.NOTE`,
  });
  const headers = ['A', 'B', 'C', 'D'].map((code) => ({
    TENANT: '2026',
    CODE: code,
    TITLE: '部品' + code,
  }));
  const edges = [
    ['A', 'B', 'AB'],
    ['A', 'C', 'AC'],
    ['A', 'X', 'AX'],
    ['B', 'D', 'BD'],
    ['C', 'D', 'CD'],
    ['D', 'A', 'DA'],
  ].map(([UC, DC, NOTE], i) => ({
    SEQ: String(i + 1),
    UY: '2026',
    DY: '2026',
    UC: UC!,
    DC: DC!,
    NOTE: NOTE!,
  }));
  return { ...f, edge, edgeEdit, headers, edges };
}
