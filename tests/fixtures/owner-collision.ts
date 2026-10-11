import { newField, newFunction, newTable } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

/** XF310's public header-priority namespace can overlap independently owned row fields. */
export function ownerCollisionFixture(
  kind: 'references' | 'header-primary' | 'detail-primary',
  prefix = 'Collision' + kind.replace('-', ''),
) {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const header = document.tables[0]!;
  const detail = document.tables[1]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const lookup = newTable(prefix + '_LOOKUP', 'Lookup');
  lookup.fields = [
    { ...newField('CODE', 'Code'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('NUMBER', 'Number'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  lookup.keys = [{ type: 'PK', fields: ['CODE'] }];
  document.tables.push(lookup);
  document.functions.push(newFunction(prefix + '_LOOKUP_EDIT', lookup, 'XF200'));
  header.fields.push({ ...newField('REF', 'Header lookup'), type: 'CHAR', size: 8 });
  detail.fields.push({ ...newField('REF', 'Row lookup'), type: 'CHAR', size: 8 });
  const alias =
    kind === 'header-primary' ? header.id : kind === 'detail-primary' ? detail.id : 'lookup';
  if (kind !== 'header-primary')
    header.references.push({
      id: 'headerLookup',
      alias,
      target: lookup.id,
      fields: ['REF'],
      targetFields: ['CODE'],
      displayFields: ['NUMBER'],
      enforce: false,
      attributes: { Optional: 'T' },
    });
  if (kind !== 'detail-primary')
    detail.references.push({
      id: 'detailLookup',
      alias,
      target: kind === 'header-primary' ? header.id : lookup.id,
      fields: ['REF'],
      targetFields: ['CODE'],
      displayFields: ['NUMBER'],
      enforce: false,
      attributes: { Optional: 'T' },
    });
  if (kind === 'header-primary') {
    header.fields.push({ ...newField('NUMBER', 'Header number'), type: 'INTEGER', size: 8 });
    header.keys.push({ type: 'SK', fields: ['CODE'] });
  }
  if (kind === 'detail-primary')
    detail.fields.push({ ...newField('NUMBER', 'Row number'), type: 'INTEGER', size: 8 });
  for (const table of [header, detail]) {
    const edit = document.functions.find((fn) => fn.type === 'XF200' && fn.table === table.id)!;
    for (const id of [
      'REF',
      ...(table.fields.some((field) => field.id === 'NUMBER') ? ['NUMBER'] : []),
    ])
      edit.fields.push({ source: table.id + '.' + id, caption: id, options: '', visible: true });
  }
  fn.fields.push({
    source: alias + '.NUMBER',
    caption: 'Header number',
    options: '',
    visible: true,
  });
  fn.details[0]!.columns.push({
    source: alias + '.NUMBER',
    caption: 'Row number',
    options: '',
    visible: true,
  });
  return { prefix, definition, document, header, detail, fn, lookup, alias };
}
