import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  validateApplication,
  type ScreenField,
} from './application';
import {
  recordInput,
  recordDisplayValue,
  recordInternalValue,
  recordInputError,
  recordScalarError,
  recordTabs,
  recordFieldVisible,
  recordFieldRows,
  recordZipPredecessor,
} from './record-controls';

test('ZIP predecessor follows construction order across main/tabs, not array interleaving or rule visibility', () => {
  const fn = newFunction('Form', newTable('Rows', 'Rows'), 'XF200');
  fn.tabs = [
    { id: 'first', caption: 'First', attributes: {} },
    { id: 'second', caption: 'Second', attributes: {} },
  ];
  const field = (source: string, tab?: string): ScreenField => ({
    source,
    caption: source,
    tab,
    visible: true,
    options: '',
  });
  fn.fields = [
    field('A'),
    field('TabAddress', 'first'),
    field('Postal'),
    { ...field('Hidden'), visible: false },
    field('SecondAddress', 'second'),
    field('LastPostal', 'first'),
  ];
  expect(recordZipPredecessor(fn, 'TabAddress')).toBe('Postal');
  expect(recordZipPredecessor(fn, 'SecondAddress')).toBe('LastPostal');
  expect(recordZipPredecessor(fn, 'A')).toBeUndefined();
  expect(recordZipPredecessor(fn, 'Missing')).toBeUndefined();
});

test('record diagnostics advertise implemented numbering and common successor owners, but retain report-owner warnings', () => {
  const document = newDocument('runtime', 'Successors', 'Successors');
  const table = newTable('Lines', 'Lines');
  table.fields = [newField('GROUP', 'Group'), { ...newField('LINE', 'Line'), type: 'INTEGER' }];
  table.keys = [{ type: 'PK', fields: ['GROUP', 'LINE'] }];
  table.attributes.DetailRowNumberAuto = 'T';
  const form = newFunction('Insert', table, 'XF200');
  const child = newFunction('After', table, 'XF000');
  document.tables = [table];
  document.functions = [form, child];
  form.attributes.FunctionAfterInsert = child.id;
  for (const type of ['XF000', 'XF100', 'XF110', 'XF200', 'XF300', 'XF310', 'XF290', 'XF390']) {
    child.type = type;
    const issues = validateApplication({ formatVersion: 2, documents: [document], mappings: [] });
    expect(issues.some((issue) => issue.message.includes('採番アダプター'))).toBe(false);
    expect(issues.some((issue) => issue.message.includes('登録後の呼出で未対応'))).toBe(false);
  }
});

test('BYTEA type companion diagnostics preserve optional, missing, ambiguous and stale imported metadata', () => {
  const document = newDocument('runtime', 'BinaryDefinitions', 'Binary definitions');
  const table = newTable('Rows', 'Rows');
  table.fields = [
    newField('ID', 'ID'),
    { ...newField('CONTENT', 'Content'), type: 'BYTEA', attributes: { ByteaTypeField: 'KIND' } },
    newField('KIND', 'Kind'),
  ];
  document.tables = [table];
  const diagnostics = () =>
    validateApplication({ formatVersion: 2, documents: [document], mappings: [] }).filter((issue) =>
      issue.message.includes('BYTEA型項目'),
    );
  expect(diagnostics()).toEqual([]);
  table.fields[1]!.attributes.ByteaTypeField = 'MISSING';
  expect(diagnostics()).toEqual([
    expect.objectContaining({ severity: 'warning', message: expect.stringContaining('MISSING') }),
  ]);
  expect(table.fields[1]!.attributes.ByteaTypeField).toBe('MISSING');
  table.fields[1]!.attributes.ByteaTypeField = 'KIND';
  table.fields.push(newField('KIND', 'Duplicate'));
  expect(diagnostics()).toEqual([
    expect.objectContaining({ severity: 'warning', message: expect.stringContaining('曖昧') }),
  ]);
  table.fields.pop();
  table.fields[1]!.type = 'BLOB';
  expect(diagnostics()).toEqual([
    expect.objectContaining({ severity: 'warning', message: expect.stringContaining('BYTEA以外') }),
  ]);
  table.fields[1]!.attributes.ByteaTypeField = '';
  expect(diagnostics()).toEqual([]);
});

const item: ScreenField = { source: 'Any.VALUE', caption: '', visible: true, options: '' };
test('native special-input dispatch and layout options are generic, with unknown/blocked options visible', () => {
  expect(
    recordInput(
      { ...newField('PHOTO', 'Photo'), type: 'CHAR', attributes: { TypeOptions: 'IMAGE' } },
      item,
    ),
  ).toMatchObject({ kind: 'image', rows: 11, width: 400, blocked: '' });
  for (const [type, options, kind] of [
    ['CHAR', 'URL', 'url'],
    ['CHAR', 'IMAGE', 'image'],
    ['DATE', '', 'date'],
    ['CHAR', 'YMONTH', 'ymonth'],
    ['INTEGER', 'MSEQ', 'mseq'],
    ['CHAR', 'FYEAR', 'fyear'],
    ['BYTEA', '', 'binary'],
    ['BINARY', '', 'binary'],
    ['VARCHAR', 'URL', 'textarea'],
    ['CHAR', 'VALUES(a;b)', 'choice'],
    ['CHAR', 'KUBUN(x)', 'choice'],
    ['CHAR', 'BOOLEAN(Y)', 'boolean'],
  ])
    expect(
      recordInput(
        { ...newField('VALUE', 'Value'), type: type!, attributes: { TypeOptions: options! } },
        item,
      ).kind,
    ).toBe(kind);
  const field = {
    ...newField('VALUE', 'Value'),
    attributes: { TypeOptions: 'KANJI,KATAKANA,ZIPADRS,FUTURE(x)' },
  };
  expect(
    recordInput(field, {
      ...item,
      options: 'ROWS(5),WIDTH(240),HORIZONTAL(12),COMMENT(note),NO_CAPTION,UNKNOWN',
    }),
  ).toMatchObject({
    rows: 5,
    width: 240,
    horizontal: true,
    margin: 12,
    comment: 'note',
    unknown: ['UNKNOWN', 'FUTURE(x)'],
  });
  expect(recordInput(field, item).blocked).toBe('');
  expect(recordInput({ ...newField('VALUE', 'Value'), type: 'BYTEA' }, item).blocked).toBe('');
  expect(recordInput({ ...newField('VALUE', 'Value'), type: 'BLOB' }, item).blocked).toContain(
    '外部アプリ',
  );
  expect(recordInput(field, { ...item, options: 'PROMPT_CALL(OTHER)' }).kind).toBe('prompt');
  expect(recordInput(field, { ...item, options: 'PROMPT_LIST' }).kind).toBe('list');
  expect(recordFieldVisible({ ...item, options: 'HIDDEN' })).toBe(false);
  expect(
    recordInput(field, { ...item, options: 'WIDTH(0),ROWS(no),ALIGNMENT(WRONG),PROMPT_LIST(x)' })
      .unknown,
  ).toEqual(['WIDTH(0)', 'ROWS(no)', 'ALIGNMENT(WRONG)', 'PROMPT_LIST(x)', 'FUTURE(x)']);
  const rows = recordFieldRows([
    { ...item, source: 'A' },
    { ...item, source: 'hidden', options: 'HIDDEN' },
    { ...item, source: 'B', options: 'HORIZONTAL(4)' },
    { ...item, source: 'C', options: 'VERTICAL(3)' },
  ]);
  expect(rows.map((row) => row.map((field) => field.source))).toEqual([['A', 'B'], ['C']]);
});

test('RV-06 prompt KUBUN description dispatch is distinct from direct editability and ordinary static choices', () => {
  const field = { ...newField('CODE', 'Code'), attributes: { TypeOptions: 'KUBUN(Any)' } };
  expect(recordInput(field, { ...item, options: 'PROMPT_CALL(Child)' })).toMatchObject({
    kind: 'prompt',
    promptCodeText: true,
  });
  expect(recordInput(field, item)).toMatchObject({ kind: 'choice', promptCodeText: false });
  expect(recordInput(field, { ...item, options: 'PROMPT_LIST' })).toMatchObject({
    kind: 'list',
    promptCodeText: false,
  });
  expect(
    recordInput(
      { ...field, attributes: { TypeOptions: 'VALUES(A;B)' } },
      { ...item, options: 'PROMPT_CALL(Child)' },
    ),
  ).toMatchObject({ kind: 'prompt', promptCodeText: false });
});

test('supported FOR BIT DATA controls preserve Base64 scalars rather than requiring a file service', () => {
  for (const type of ['CHAR FOR BIT DATA', 'VARCHAR FOR BIT DATA', 'LONG VARCHAR FOR BIT DATA']) {
    const field = {
      ...newField('VALUE', 'Value'),
      type,
      attributes: { TypeOptions: 'DIAL,ZIPNO' },
    };
    expect(recordInput(field, item)).toMatchObject({ kind: 'base64', blocked: '' });
    for (const value of ['AP8=', '/wEC', 'AAECAwQFBgc=', '', null]) {
      expect(recordInternalValue(field, item, value)).toBe(value);
      expect(recordDisplayValue(field, value)).toBe(value ?? '');
    }
    expect(recordInternalValue(field, { ...item, options: 'PROMPT_CALL(OTHER)' }, 'AP8=')).toBe(
      'AP8=',
    );
  }
  for (const type of ['BYTEA', 'BINARY', 'BLOB', 'VARBINARY', 'LONG VARBINARY'])
    expect(recordInput({ ...newField('VALUE', 'Value'), type }, item).kind).toBe('binary');
  expect(
    recordInput({ ...newField('VALUE', 'Value'), type: 'LONG VARBINARY' }, item).blocked,
  ).toContain('対応していません');
});

test('numeric presentation never rounds long/decimal, and internal/null values remain distinct', () => {
  const numeric = {
    ...newField('VALUE', 'Value'),
    type: 'DECIMAL',
    size: 20,
    scale: 2,
    attributes: { TypeOptions: 'PERCENT,ACCEPT_MINUS' },
  };
  expect(recordDisplayValue(numeric, '999999999999999999.99')).toBe('999,999,999,999,999,999.99%');
  expect(recordInternalValue(numeric, item, '999,999,999,999,999,999.99%')).toBe(
    '999999999999999999.99',
  );
  expect(recordDisplayValue(numeric, null)).toBe('');
  expect(recordInternalValue(numeric, item, null)).toBeNull();
  expect(recordInternalValue(numeric, item, '')).toBe('');
  const int = {
    ...numeric,
    type: 'INTEGER',
    size: 4,
    scale: 0,
    attributes: { TypeOptions: 'NO_EDIT' },
  };
  expect(recordDisplayValue(int, '7')).toBe('0007');
  expect(recordInternalValue(int, item, '0007')).toBe('7');
  int.attributes.TypeOptions = 'HH_MM';
  expect(recordDisplayValue(int, '930')).toBe('09:30');
  expect(recordInternalValue(int, item, '09:30')).toBe('930');
  int.attributes.TypeOptions = 'ZERO_SUPPRESS';
  expect(recordDisplayValue(int, '1234')).toBe('1234');
  expect(recordInputError(int, item, '-1')).toContain('ACCEPT_MINUS');
  expect(recordScalarError(int, item, '-1')).toBeUndefined();
  expect(recordInputError(numeric, item, '-999999999999999999.99')).toBeUndefined();
  expect(
    recordInputError({ ...int, attributes: { TypeOptions: 'VALUES(-1;1)' } }, item, '-1'),
  ).toBeUndefined();
  for (const [option, raw, expected] of [
    ['DIAL', '(03) 1234-5678', '031234-5678'],
    ['ZIPNO', '1234567', '123-4567'],
  ]) {
    const text = {
      ...newField('VALUE', 'Value'),
      type: 'CHAR',
      attributes: { TypeOptions: option! },
    };
    expect(recordInternalValue(text, item, raw!)).toBe(expected);
  }
  for (const [option, valid, invalid] of [
    ['YMONTH', '202612', '202613'],
    ['FYEAR', '9999', '20'],
    ['MSEQ', '12', '13'],
  ]) {
    const field = {
      ...newField('VALUE', 'Value'),
      type: option === 'MSEQ' ? 'INTEGER' : 'CHAR',
      attributes: { TypeOptions: option! },
    };
    expect(recordScalarError(field, item, valid!)).toBeUndefined();
    expect(recordScalarError(field, item, invalid!)).toBeTruthy();
  }
});

test('internal conversion follows the selected component, preserving multiline text despite text-field flags', () => {
  for (const [option, raw, internal] of [
    ['DIAL', '(03) 1234-5678', '031234-5678'],
    ['ZIPNO', '1234567', '123-4567'],
  ]) {
    const base = { ...newField('VALUE', 'Value'), attributes: { TypeOptions: option! } };
    const text = { ...base, type: 'CHAR' };
    expect(recordInput(text, item).kind).toBe('text');
    expect(recordInternalValue(text, item, raw!)).toBe(internal);
    for (const type of ['VARCHAR', 'LONG VARCHAR']) {
      const textarea = { ...base, type };
      const multiline = '説明: ' + raw + '\n次の行をそのまま残す';
      expect(recordInput(textarea, item).kind).toBe('textarea');
      expect(recordInternalValue(textarea, item, multiline)).toBe(multiline);
      expect(recordInternalValue(textarea, item, null)).toBeNull();
      expect(recordInternalValue(textarea, item, '')).toBe('');
      // PROMPT_CALL takes precedence over VARCHAR: its text field still converts.
      expect(recordInternalValue(textarea, { ...item, options: 'PROMPT_CALL(OTHER)' }, raw!)).toBe(
        internal,
      );
    }
  }
  for (const option of ['YMONTH', 'FYEAR', 'MSEQ']) {
    const textarea = { ...newField('VALUE', 'Value'), attributes: { TypeOptions: option } };
    expect(recordInput(textarea, item).kind).toBe('textarea');
    expect(recordScalarError(textarea, item, '文章\n改行')).toBeUndefined();
  }
});

test('tab restrictions and schema validation reject orphan membership and retain attributes', () => {
  const table = newTable('Any', 'Any');
  const fn = newFunction('Screen', table, 'XF200');
  fn.tabs = [
    { id: 'one', caption: 'One', attributes: { Unknown: 'kept' } },
    { id: 'two', caption: 'Two', attributes: {} },
  ];
  expect(recordTabs(fn, { DISABLED_TAB_LIST: '0', FOCUS_TAB: 0 })).toMatchObject({ tab: 'two' });
  expect(recordTabs(fn, { FOCUS_TAB: '1' })).toMatchObject({ tab: 'two' });
  expect(() => recordTabs(fn, { FOCUS_TAB: '2' })).toThrow('範囲外');
  expect(() => recordTabs(fn, { DISABLED_TAB_LIST: '-1' })).toThrow('範囲外');
  expect(
    validateApplication({
      formatVersion: 2,
      mappings: [],
      documents: [
        {
          id: 'd',
          kind: 'runtime',
          name: 'd',
          sourceHash: '',
          tables: [table],
          functions: [{ ...fn, fields: [{ ...item, tab: 'missing' }] }],
          relationships: [],
          menus: [],
          groups: [],
          scripts: [],
          diagrams: [],
          sourceTree: '',
          attributes: {},
        },
      ],
    }).some((issue) => issue.message.includes('タブがありません')),
  ).toBe(true);
});
