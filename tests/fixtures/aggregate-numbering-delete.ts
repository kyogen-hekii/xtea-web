import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ApplicationDefinition,
} from '@xtea/model';

/** Unrelated compound document and date-key schedule definitions; no runtime identity branches. */
export function aggregateNumberingDeleteFixture(schedule = false) {
  const document = newDocument(
    'runtime',
    schedule ? 'Calendar' : 'Invoices',
    schedule ? 'Calendar' : 'Invoices',
  );
  const header = newTable(schedule ? 'Days' : 'Documents', '見出し');
  const parentKeys = schedule ? ['DAY'] : ['REGION', 'DOC'];
  header.fields = [
    ...parentKeys.map((id) => ({
      ...newField(id, id),
      type: schedule ? 'DATE' : 'VARCHAR',
      size: 30,
      nullable: false,
    })),
    { ...newField('TITLE', '見出し名'), nullable: false },
  ];
  header.keys = [{ type: 'PK', fields: parentKeys }];
  const line = newTable(schedule ? 'Slots' : 'Entries', '明細');
  const links = schedule ? ['DATE'] : ['AREA', 'BOOK'];
  const number = schedule ? 'SLOT' : 'POS';
  line.fields = [
    ...links.map((id) => ({
      ...newField(id, id),
      type: schedule ? 'DATE' : 'VARCHAR',
      size: 30,
      nullable: false,
    })),
    { ...newField(number, '行番号'), type: 'INTEGER', size: 6, nullable: false },
    { ...newField('TEXT', '明細名'), nullable: false },
  ];
  line.keys = [{ type: 'PK', fields: [...links, number] }];
  line.attributes = { DetailRowNumberAuto: 'T', RetainedUnknown: 'opaque' };
  line.references = [
    {
      id: 'parent',
      target: header.id,
      alias: 'parent',
      fields: links,
      targetFields: parentKeys,
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
  ];
  const editHeader = newFunction('HeaderEdit', header, 'XF200');
  const editLine = newFunction('LineEdit', line, 'XF200');
  const aggregate = newFunction('Aggregate', header, 'XF310');
  aggregate.name = '採番と見出し削除';
  aggregate.details = [newDetail('lines', header, line)];
  // Number is hidden: automatic row creation must remain possible.
  aggregate.details[0]!.columns = aggregate.details[0]!.columns.filter(
    (item) => item.source !== line.id + '.' + number,
  );
  aggregate.details[0]!.columns.push({
    source: 'parent.TITLE',
    caption: '参照見出し',
    visible: true,
    options: '',
  });
  aggregate.buttons = [
    { action: 'UPDATE', caption: '保存', number: '1', position: 0 },
    { action: 'ADD_ROW', caption: '追加', number: '2', position: 1 },
    { action: 'DELETE', caption: '見出しを削除', number: '3', position: 2 },
  ];
  document.tables = [header, line];
  document.functions = [aggregate, editHeader, editLine];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  const key: Record<string, string> = schedule
    ? { DAY: '2026-10-01' }
    : { REGION: 'north', DOC: 'A' };
  const otherKey: Record<string, string> = schedule
    ? { DAY: '2026-10-02' }
    : { REGION: 'south', DOC: 'A' };
  const rowLinks = (key: Record<string, string>) =>
    Object.fromEntries(links.map((id, i) => [id, key[parentKeys[i]!]!]));
  return { definition, document, header, line, aggregate, number, key, otherKey, rowLinks };
}

export function aggregateNumberingDeleteXml() {
  const f = aggregateNumberingDeleteFixture(true);
  const tables = f.document.tables
    .map(
      (table) =>
        `<Table ID="${table.id}" Name="${table.name}" ${Object.entries(table.attributes)
          .map(([key, value]) => `${key}="${value}"`)
          .join(
            ' ',
          )}>${table.fields.map((field) => `<Field ID="${field.id}" Name="${field.name}" Type="${field.type}" Size="${field.size}" Nullable="${field.nullable ? 'T' : 'F'}"/>`).join('')}<Key Type="PK" Fields="${table.keys[0]!.fields.join(';')}"/>${table.references.map((ref) => `<Refer ToTable="${ref.target}" TableAlias="${ref.alias}" WithKeyFields="${ref.fields.map((id) => table.id + '.' + id).join(';')}" ToKeyFields="${ref.targetFields.join(';')}" Fields="TITLE"/>`).join('')}</Table>`,
    )
    .join('');
  const functions = f.document.functions
    .map(
      (fn) =>
        `<Function ID="${fn.id}" Name="${fn.name}" Type="${fn.type}" ${fn.type === 'XF310' ? `HeaderTable="${f.header.id}" DetailTable="${f.line.id}"` : `PrimaryTable="${fn.table}"`}>${fn.fields.map((field) => `<Field DataSource="${field.source}" Caption="${field.caption}"/>`).join('')}${fn.details
          .flatMap((detail) => detail.columns)
          .map((field) => `<Column DataSource="${field.source}" Caption="${field.caption}"/>`)
          .join(
            '',
          )}${fn.buttons.map((button) => `<Button Action="${button.action}" Caption="${button.caption}" Number="${button.number}" Position="${button.position}"/>`).join('')}</Function>`,
    )
    .join('');
  return `<System Name="Calendar">${tables}${functions}</System>`;
}
