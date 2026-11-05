import { newDocument, newTable, newField, newFunction, newDetail } from '@xtea/model';

/** No randomness, wall clock or application-specific behavior in the workload. */
export function capacityRow(index: number) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 2_000_000_000)
    throw Error('Row index must be a nonnegative bounded integer.');
  return {
    ID: String(index + 1),
    TITLE: '測定 e\u0301\u{2000b} ' + String(index + 1).padStart(6, '0'),
    AMOUNT: String(index % 10000) + '.25',
  };
}

/** Median interpolates the middle pair; p95 uses the conservative nearest rank. */
export function sampleStatistics(samples: readonly number[]) {
  if (!samples.length || samples.some((n) => !Number.isFinite(n) || n < 0))
    throw Error('Expected nonempty finite nonnegative duration samples.');
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    count: sorted.length,
    medianMs: sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1]!,
    minMs: sorted[0]!,
    maxMs: sorted.at(-1)!,
  };
}

export type CapacityListRules = 'none' | 'scripted' | 'filtered';
export function capacityDefinition(unbounded = false, listRules: CapacityListRules = 'none') {
  const document = newDocument('runtime', 'CAPACITY', 'Capacity workload');
  const header = newTable('ITEMS', '測定レコード');
  header.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('TITLE', '名称'), type: 'VARCHAR', size: 80, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 16, scale: 2 },
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  if (listRules !== 'none') {
    document.scripts = [
      {
        id: 'shared-list-state',
        name: 'Shared list state',
        event: 'ScriptFunctions',
        phase: '',
        attributes: {},
        text: "function capacityColor(id) { return Number(id)%2===0 ? 'blue' : 'black'; }",
      },
    ];
    // Function-scoped native export preserves root/field native attributes;
    // supply their documented carriers alongside canonical edited properties.
    document.attributes.ScriptFunctions = document.scripts[0]!.text;
    header.scripts = [
      {
        id: 'read-list-state',
        name: 'Read list state',
        event: 'AR',
        phase: 'BR()',
        attributes: {},
        text:
          'ITEMS_TITLE.setColor(capacityColor(ITEMS_ID.getValue()));' +
          (listRules === 'filtered' ? '\nITEMS_READ_SCORE.setValue(ITEMS_ID.getValue());' : ''),
      },
    ];
    if (listRules === 'filtered')
      header.fields.push({
        ...newField('READ_SCORE', 'Read score'),
        type: 'INTEGER',
        size: 10,
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      });
  }
  const detail = newTable('LINES', '測定明細');
  detail.fields = [
    { ...newField('OWNER', '親番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('SEQ', '行番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('LABEL', '明細名'), type: 'VARCHAR', size: 80 },
  ];
  detail.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  detail.references = [
    {
      id: 'owner',
      target: header.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  const list = newFunction('LIST', header, 'XF100');
  list.name = '測定一覧';
  list.attributes.InitialReadCount = unbounded ? '0' : '50';
  const batch = newFunction('BATCH', header, 'XF110');
  batch.name = '測定一括';
  batch.attributes.InitialReadCount = unbounded ? '0' : '50';
  if (listRules === 'filtered')
    for (const fn of [list, batch]) {
      fn.attributes.InitialListing = 'T';
      fn.filters = [
        {
          source: header.id + '.READ_SCORE',
          caption: 'Read score',
          visible: true,
          options: 'GE,VALUE(1)',
        },
      ];
    }
  const edit = newFunction('EDIT', header, 'XF200');
  edit.name = '測定編集';
  const inquiry = newFunction('INQUIRY', header, 'XF300');
  inquiry.name = '測定照会';
  inquiry.details = [newDetail('lines', header, detail)];
  inquiry.details[0]!.attributes.InitialListing = 'T';
  const aggregate = newFunction('AGGREGATE', header, 'XF310');
  aggregate.name = '測定親子保存';
  aggregate.details = [newDetail('lines', header, detail)];
  aggregate.buttons = [{ action: 'UPDATE', caption: '保存する' }];
  document.tables = [header, detail];
  document.functions = [list, batch, edit, inquiry, aggregate];
  return { formatVersion: 2 as const, documents: [document], mappings: [] };
}
