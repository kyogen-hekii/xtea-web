import { newDocument, newField, newFunction, newTable } from '@xtea/model';

export function sessionRatesFixture(prefix = 'Rates') {
  const document = newDocument('runtime', prefix, '為替・税・区分');
  const make = (suffix: string, columns: [string, 'CHAR' | 'INTEGER' | 'DATE' | 'NUMERIC'][]) => {
    const table = newTable(prefix + '_' + suffix, suffix);
    table.fields = [
      {
        ...newField('ENTRY', '行ID'),
        type: 'INTEGER',
        size: 8,
        nullable: false,
      },
      ...columns.map(([id, type]) => ({
        ...newField(id, id),
        type,
        size: type === 'DATE' ? 10 : 32,
        scale: type === 'NUMERIC' ? 8 : 0,
        nullable: false,
      })),
    ];
    table.keys = [{ type: 'PK', fields: ['ENTRY'] }];
    document.tables.push(table);
    document.functions.push(newFunction(table.id + '_edit', table, 'XF200'));
    return table;
  };
  const variants = make('settings', [
    ['IDVARIANT', 'CHAR'],
    ['TXTYPE', 'CHAR'],
    ['TXVALUE', 'CHAR'],
  ]);
  const annual = make('yearly', [
    ['KBCURRENCY', 'CHAR'],
    ['DTNEND', 'INTEGER'],
    ['VLRATEM', 'NUMERIC'],
    ['VLRATEB', 'NUMERIC'],
    ['VLRATES', 'NUMERIC'],
  ]);
  const monthly = make('periods', [
    ['KBCURRENCY', 'CHAR'],
    ['DTNEND', 'INTEGER'],
    ['DTMSEQ', 'INTEGER'],
    ['VLRATEM', 'NUMERIC'],
    ['VLRATEB', 'NUMERIC'],
    ['VLRATES', 'NUMERIC'],
  ]);
  const tax = make('duty', [
    ['DTSTART', 'DATE'],
    ['KBKAZEI', 'CHAR'],
    ['VLTAXRATE', 'NUMERIC'],
  ]);
  const codes = make('codes', [
    ['IDUSERKUBUN', 'CHAR'],
    ['KBUSERKUBUN', 'CHAR'],
    ['TXUSERKUBUN', 'CHAR'],
    ['SQLIST', 'INTEGER'],
  ]);
  Object.assign(document.attributes, {
    VariantsTable: variants.id,
    ExchangeRateAnnualTable: annual.id,
    ExchangeRateMonthlyTable: monthly.id,
    TaxTable: tax.id,
    UserVariantsTable: codes.id,
  });
  return {
    document,
    variants,
    annual,
    monthly,
    tax,
    codes,
    definition: {
      formatVersion: 2 as const,
      documents: [document],
      mappings: [],
    },
  };
}
