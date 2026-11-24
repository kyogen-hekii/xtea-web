import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  inputNumericText,
  newField,
  reportDefinition,
  reportReadTable,
  type ExecutionState,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { reportFieldValuesFixture } from '../../../tests/fixtures/report-field-values';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { fieldOptionsFixture } from '../../../tests/fixtures/field-options';
import { inspectPdf, spacedPdfText } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { reportReadValue } from './application-report-values';
import { defaultReportAdapters, formatReportData } from './application-report-adapters';

function setup(prefix: string, missing = false) {
  const f = reportFieldValuesFixture(prefix, missing);
  const formatted: Record<string, string | null> = {};
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-values-')), undefined, {
    ...defaultReportAdapters,
    format(input) {
      formatted[input.source] = input.value;
      return formatReportData(input);
    },
  });
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const start = () => store.startExecution(id, f.root.id, input, 'owner');
  const reply = (state: ExecutionState) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        choice: 0,
      },
      'owner',
    );
  return { ...f, store, id, input, start, reply, formatted };
}

for (const missing of [false, true])
  test(`RV-INT-01 XF290 ${missing ? 'renamed missing reference' : 'physical/reference read'}: existing key getter ignores unused primary NULL through waits/child/PDF and preserves exact DB values`, async () => {
    const f = setup(missing ? 'RenamedMeasurement' : 'ReportValues', missing);
    let state = await f.start();
    expect(state.status, state.error).toBe('waiting');
    expect((await f.start()).id).toBe(state.id);
    expect(f.store.executionState(f.id, state.id, 'owner').pending).toEqual(state.pending);
    expect(() => f.store.executionState(f.id, state.id, 'foreign')).toThrow();
    state = await f.reply(state);
    expect(state.status, state.error).toBe('waiting');
    state = await f.reply(state);
    expect(state.status, state.error).toBe('completed');
    const bytes = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes;
    const output = await inspectPdf(bytes);
    expect(output.text).toContain('Values survived wait and child / 1,234 /');
    expect(output.text.includes('Reference party')).toBe(!missing);
    expect(output.text).toContain('ZIP=123-4000 DIAL=03-123');
    // Report default editing is one decimal place, independently of component scale.
    expect(spacedPdfText(output)).toContain('H7=1.2 H8=1.2 H9=1.2');
    for (const scale of [7, 8, 9])
      expect(f.formatted[f.table.id + '.P' + scale]).toBe((1.25).toFixed(scale));
    const row = f.store.applicationList(f.id, f.root.id.replace('_Run', '_List'), {}, 'owner')
      .records[0]!;
    expect(row.values[f.table.id + '.COUNT']).toBe('9007199254740993');
    expect(row.values[f.table.id + '.EXACT']).toBe('999999999999999999.99');
    expect(row.values[f.table.id + '.TITLE']).toBe('Uncommitted record');
    expect(row.values[f.table.id + '.ZIP']).toBe('1234');
    expect(row.values[f.table.id + '.DIAL']).toBe('tel:03-123');
    for (const scale of [7, 8, 9])
      expect(row.values[f.table.id + '.P' + scale]).toBe((1.25).toFixed(scale));
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      const stored = db
        .prepare('SELECT UNUSED FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
        .get();
      expect(stored?.UNUSED).toBeNull(); // Component zero must never rewrite SQL NULL.
    } finally {
      db.close();
    }
    // Direct report entry creates a fresh VM even in the same user/session.
    let direct = await f.store.startExecution(
      f.id,
      f.report.id,
      { ...f.input, requestId: randomUUID(), parameters: { KEY: 'one', COUNT: '1,234.0' } },
      'owner',
    );
    expect(direct.status, direct.error).toBe('waiting');
    direct = await f.reply(direct);
    direct = await f.reply(direct);
    expect(direct.status, direct.error).toBe('completed');
  });

test('report cancellation rolls back before close; retry has fresh objects and no cross-function/session leakage', async () => {
  const f = setup('CancelledValues');
  const waiting = await f.start();
  expect(waiting.status, waiting.error).toBe('waiting');
  const stopped = await f.store.cancelExecution(f.id, waiting.id, 'owner');
  expect(stopped.status).toBe('cancelled');
  expect(stopped.outputs).toBeUndefined();
  expect(f.store.applicationList(f.id, 'CancelledValues_List', {}, 'owner').total).toBe(0);
  let retry = await f.store.startExecution(
    f.id,
    f.root.id,
    { ...f.input, requestId: randomUUID() },
    'owner',
  );
  expect(retry.status, retry.error).toBe('waiting');
  retry = await f.reply(retry);
  retry = await f.reply(retry);
  expect(retry.status, retry.error).toBe('completed');
});

test('O09-1113A-01 report numeric physical NULL exposes component zero and delivers PDF without rewriting DB NULL', async () => {
  const f = setup('NullValues');
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "row.setValueOf('COUNT','9007199254740993');",
    '',
  );
  const values = f.report.scripts.find((s) => s.id === 'values')!;
  values.text = values.text.replace('h.n.value!==9007199254740992', 'h.n.value!==0');
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  let state = await f.store.startExecution(
    f.id,
    f.root.id,
    { ...f.input, definitionRevision: 2 },
    'owner',
  );
  while (state.status === 'waiting') state = await f.reply(state);
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('00');
  expect(state.outputs).toHaveLength(1);
  expect(state.commits).toBe(1);
  const rows = f.store.applicationList(f.id, 'NullValues_List', {}, 'owner').records;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.values[f.table.id + '.COUNT']).toBeNull();
});

test.each([7, 8, 9])(
  'RV-S03-01 / O09-1113A-01: Decimal=%i physical NULL exposes zero and preserves SQL NULL',
  async (scale) => {
    const f = setup('HighScaleNull' + scale);
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      `row.setValueOf('P${scale}','${(1.25).toFixed(scale)}');`,
      '',
    );
    const values = f.report.scripts.find((s) => s.id === 'values')!;
    const source = f.table.id + '_P' + scale;
    values.text = values.text.replace(
      `${source}.value!==1.25 || ${source}.oldValue!==1.25`,
      `${source}.value!==0 || ${source}.oldValue!==0`,
    );
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.document.id);
    let state = await f.store.startExecution(
      f.id,
      f.root.id,
      { ...f.input, definitionRevision: 2 },
      'owner',
    );
    while (state.status === 'waiting') state = await f.reply(state);
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('00');
    expect(state.outputs).toHaveLength(1);
    expect(state.commits).toBe(1);
    const rows = f.store.applicationList(
      f.id,
      'HighScaleNull' + scale + '_List',
      {},
      'owner',
    ).records;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.values[f.table.id + '.P' + scale]).toBeNull();
  },
);

test('RV-S03-02: active declared Fields are preserved without activating an unrelated reference or unused primary field', () => {
  const f = reportFieldValuesFixture('ReferenceProjection');
  const declared = [...f.table.references[0]!.displayFields];
  f.table.references.push({
    ...f.table.references[0]!,
    id: 'inactive',
    alias: 'unusedAlias',
    displayFields: ['UNUSED_REF'],
  });
  const table = reportReadTable(f.document, f.report, reportDefinition(f.document, f.report));
  expect(table.references.map((ref) => ref.id)).toEqual([f.table.references[0]!.id]);
  expect(table.references[0]!.displayFields).toEqual(declared);
  expect(table.fields.some((field) => field.id === 'UNUSED')).toBe(false);
});

test('RV-S03-02 / O09-1113A-01: active references read unused numeric NULL through the native component and complete', async () => {
  const f = reportFixture('DeclaredReferenceNull');
  f.lookup.fields.push({ ...newField('UNUSED_REF', 'Declared unused number'), type: 'INTEGER' });
  f.table.references[0]!.displayFields.push('UNUSED_REF');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-declared-reference-')));
  const id = store.create({ name: 'Declared reference NULL' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('00');
  expect(state.outputs).toHaveLength(1);
  expect(state.commits).toBe(1);
  expect(store.applicationList(id, 'DeclaredReferenceNull_List', {}, 'owner').total).toBe(1);
});

test('imported XF290 uses the same typed/current-old/lifetime contract as Web definitions', async () => {
  const xml = `<System ID="ImportedValues" Name="ImportedValues"><PrintFont ID="B" PDFFontName="Helvetica" PDFEncoding="Cp1252"/>
    <Table ID="Measurements" Name="Measurements"><Field ID="ID" Name="ID" Type="VARCHAR" Size="20" Nullable="F"/><Field ID="N" Name="N" Type="INTEGER" Size="10"/><Field ID="V" Name="V" Type="VARCHAR" Size="100" TypeOptions="VIRTUAL"/><Field ID="ZIP" Name="Zip" Type="VARCHAR" Size="20" TypeOptions="VIRTUAL,ZIPNO"/><Field ID="DIAL" Name="Dial" Type="VARCHAR" Size="20" TypeOptions="VIRTUAL,DIAL"/><Key Type="PK" Fields="ID"/>
      <Script ID="before" Name="before" EventP="BR" EventR=""><![CDATA[globalThis.held=Measurements_N;Measurements_V.setValue('virtual from BR');Measurements_ZIP.setValue('1234');Measurements_DIAL.setValue('tel:03-123');]]></Script>
      <Script ID="after" Name="after" EventP="AR" EventR="AR()"><![CDATA[
        if(held!==Measurements_N || held.value!==12 || held.oldValue!==12 || held.valueChanged || Measurements_V.value!=='virtual from BR') throw Error('imported physical load');
        if(Measurements_ZIP.value!=='123-4000' || Measurements_DIAL.value!=='03-123') throw Error('report component type-option internal values: '+Measurements_ZIP.value+' / '+Measurements_DIAL.value);
        Measurements_DIAL.setValue('TEL:03-123');if(Measurements_DIAL.value!=='0') throw Error('DIAL upper-case E parser branch');Measurements_DIAL.setValue('tel:03-123');
        held.setValue('2,345.0');held.setOldValue(9);
        var o=session.getOptionDialog();o.addOption('Continue');o.request('Imported value wait');
        if(held!==Measurements_N || held.value!==2345 || held.oldValue!==2345 || held.valueChanged) throw Error('imported wait');
        Measurements_V.setValue('Imported values survived');
      ]]></Script>
    </Table><Function ID="Edit" Name="Edit" Type="XF200" PrimaryTable="Measurements"><Field DataSource="Measurements.ID"/><Field DataSource="Measurements.N"/></Function>
    <Function ID="Print" Name="Print" Type="XF290" PrimaryTable="Measurements" KeyFields="ID" PageSize="A4" Margins="24;24;24;24"><Phrase Block="PARAGRAPH" Value="&amp;DataSource(Measurements.V)&amp;Text( ZIP=)&amp;DataSource(Measurements.ZIP)&amp;Text( DIAL=)&amp;DataSource(Measurements.DIAL)" FontID="B" FontSize="12" Alignment="LEFT"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Imported values',
    files: [{ name: 'values.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-report-values-')));
  const id = store.create({ name: 'Imported values' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  store.writeApplicationRecord(id, 'Edit', 'create', {
    definitionRevision: 1,
    values: { ID: 'one', N: '12' },
  });
  const state = await store.startExecution(id, 'Print', {
    definitionRevision: 1,
    requestId: randomUUID(),
    parameters: { ID: 'one' },
  });
  expect(state.status, state.error).toBe('waiting');
  const done = await store.replyExecution(id, state.id, {
    stepId: state.pending!.stepId,
    cancel: false,
    values: {},
    choice: 0,
  });
  expect(done.status, done.error).toBe('completed');
  const pdf = await inspectPdf(store.executionOutput(id, done.id, done.outputs![0]!.id).bytes);
  expect(pdf.text).toContain('Imported values survived ZIP=123-4000 DIAL=03-123');
});

test('report FLOAT component uses shared binary64 HALF_EVEN even at scale zero; integer input formatting is unchanged', () => {
  expect(inputNumericText(1.9, 0)).toBe('1');
  for (const [value, expected] of [
    [1.5, '2'],
    [2.5, '2'],
    [-1.5, '-2'],
    [-2.5, '-2'],
  ] as const)
    expect(inputNumericText(value, 0, true)).toBe(expected);
  expect(inputNumericText('1.125', 2, true)).toBe('1.12');
  expect(inputNumericText('1.375', 2, true)).toBe('1.38');
  expect(inputNumericText('-0.0', 2, true)).toBe('-0.00');
});

test('RV-KUBUN-02 report KUBUN labels resolve NBSP-wrapped codes with the original Java trim (XF290:1267)', () => {
  // XF290:1261–1273: getExternalValue Java-trims (≤ U+0020) the field value before
  // comparing it with the getValueOf-trimmed kubun list (XF290:1068); NBSPs survive
  // both trims, so an NBSP-wrapped code keeps its own label and an unmatched code
  // keeps the raw value. Under the old JavaScript trim the candidates collapsed
  // onto the plain code and the lookup resolved the wrong label (or refused).
  const root = mkdtempSync(join(tmpdir(), 'xtea-report-kubun-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Report KUBUN' }).id;
  const model = fieldOptionsFixture('ReportKubun');
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  try {
    const codes = quote(physicalTable(db, model.document.id, model.variants.id));
    const insert = db.prepare(
      `INSERT INTO ${codes} (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)`,
    );
    insert.run('STATUS', 'A', 'Alpha', 10);
    insert.run('STATUS', ' \t\u00a0A\u00a0 ', 'Nbsp Alpha', 20);
    const state = model.table.fields.find((field) => field.id === 'STATE')!;
    const label = (value: string | null) =>
      formatReportData({
        db,
        document: model.document,
        fn: model.edit,
        source: model.table.id + '.STATE',
        field: state,
        value,
        format: '',
        context: { now: () => new Date(0), offsetMinutes: 0 },
      });
    expect(label('A')).toBe('Alpha');
    expect(label('\u00a0A\u00a0')).toBe('Nbsp Alpha');
    // No kubun match keeps the original internal value (XF290:1267–1273).
    expect(label('B')).toBe('B');
  } finally {
    db.close();
  }
});

test('XF290 result-set conversion distinguishes setters, virtuals, NULL, empty and ASCII trim for all supported scalar types', () => {
  for (const type of ['INTEGER', 'SMALLINT', 'BIGINT']) {
    const field = { ...newField('VALUE', type), type };
    expect(reportReadValue(field, '123.9')).toBe('123');
    expect(reportReadValue(field, '')).toBe('');
    expect(reportReadValue(field, '9007199254740993')).toBe('9007199254740993');
    expect(reportReadValue(field, null)).toBe('');
    expect(() => reportReadValue(field, 'bad')).toThrow('整数形式');
    expect(() => reportReadValue(field, '9223372036854775808')).toThrow('整数範囲');
  }
  for (const type of ['DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION']) {
    const field = { ...newField('VALUE', type), type };
    expect(reportReadValue(field, '999999999999999999.99')).toBe('999999999999999999.99');
    expect(reportReadValue(field, '')).toBe('');
    expect(reportReadValue(field, null)).toBe('');
    expect(() => reportReadValue(field, '1,234')).toThrow('小数形式');
  }
  for (const type of ['CHAR', 'VARCHAR', 'TEXT', 'TIME', 'TIMESTAMP']) {
    const field = { ...newField('VALUE', type), type };
    expect(reportReadValue(field, '\t hello \r')).toBe('hello');
    expect(reportReadValue(field, '\u00a0hello\u00a0')).toBe('\u00a0hello\u00a0');
    expect(reportReadValue(field, null)).toBe('');
    expect(reportReadValue(field, '')).toBe('');
  }
  for (const type of ['CLOB', 'BINARY', 'VARBINARY', 'BLOB']) {
    const field = { ...newField('VALUE', type), type };
    expect(reportReadValue(field, 'not a component read')).toBe('');
    expect(reportReadValue(field, null)).toBe('');
  }
  expect(reportReadValue({ ...newField('DAY', 'Date'), type: 'DATE' }, null)).toBeNull();
  expect(
    reportReadValue({ ...newField('V', 'Virtual'), type: 'INTEGER', virtual: true }, null),
  ).toBeNull();
});
