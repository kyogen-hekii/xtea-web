import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, type ApplicationDefinition, type ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFieldValuesFixture } from '../../../tests/fixtures/header-detail-report-field-values';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';
import { reportDetailReadValue, reportReadValue } from './application-report-values';
import { RuleExecution } from './application-rule-execution';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(native = false) {
  const f = headerDetailReportFieldValuesFixture(
    native ? 'RenamedImportedValues' : 'WebValues',
    native,
  );
  let definition: ApplicationDefinition = f.definition;
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported',
      files: [
        {
          name: 'values.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-390-values-')));
  const id = store.create({ name: 'S03' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = (direct = false, fail = false) =>
    store.startExecution(
      id,
      direct ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {
          KEY: 'one',
          ...(native ? { TENANT: 'north' } : {}),
          ...(fail ? { FAIL: true } : {}),
        },
      },
      'owner',
    );
  const reply = (s: ExecutionState) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, choice: 0 },
      'owner',
    );
  const finish = async (s: ExecutionState) => {
    let waits = 0;
    while (s.status === 'waiting' && waits++ < 4) {
      expect(store.executionState(id, s.id, 'owner')).toEqual(s);
      expect(() => store.executionState(id, s.id, 'other-user')).toThrow();
      s = await reply(s);
    }
    return s;
  };
  return { ...f, store, id, start, reply, finish };
}

for (const native of [false, true]) {
  test(`XF390 ${native ? 'imported compound renamed' : 'Web'} scalar types/current-old/noop setters, references, sorted blocks and header/detail identity through input/child waits and real PDF`, async () => {
    const f = setup(native);
    let state = await f.finish(await f.start());
    expect(state.status, state.error).toBe('completed');
    const pdf = await inspectPdf(
      f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    for (const text of [
      'HEADER=1,234',
      '2026/10/20 12:34:56',
      'ROW1 string/string',
      'ROW2 number/number',
      'ROW3 number/number',
      'Separate binding',
      'Selected note',
    ])
      expect(pdf.text).toContain(text);
    expect(pdf.text.indexOf('Row 3')).toBeLessThan(pdf.text.indexOf('Row 1'));
    const rows = f.store.applicationList(
      f.id,
      f.lines.id.replace('_Lines', '_LinesList'),
      {},
      'owner',
    ).records;
    expect(rows[0]!.values[f.lines.id + '.QTY']).toBeNull();
    expect(rows[0]!.values[f.lines.id + '.PRICE']).toBeNull();
    expect(rows[1]!.values[f.lines.id + '.QTY']).toBe('0');
    expect(rows[2]!.values[f.lines.id + '.QTY']).toBe('9007199254740993');
    expect(rows[2]!.values[f.lines.id + '.PRICE']).toBe('999999999.12');
    expect(
      rows.slice(0, 3).every((row) => row.values[f.lines.id + '.STAMP'] === '2026-10-20 12:34:56'),
    ).toBe(true);
    // Direct reentry must not reuse prior invocation objects/variants.
    state = await f.finish(await f.start(true));
    expect(state.status, state.error).toBe('completed');
  });

  test(`XF390 ${native ? 'imported' : 'Web'} cancellation and late failure discard rows/output; retry starts fresh field objects`, async () => {
    const f = setup(native);
    for (const replies of [0, 1, 2]) {
      let waiting = await f.start();
      for (let step = 0; step < replies; step++) waiting = await f.reply(waiting);
      expect(waiting.status, waiting.error).toBe('waiting');
      const cancelled = await f.store.cancelExecution(f.id, waiting.id, 'owner');
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.outputs).toBeUndefined();
      expect(
        f.store.applicationList(f.id, f.root.id.replace('_Run', '_List'), {}, 'owner').total,
      ).toBe(0);
    }
    const failed = await f.finish(await f.start(false, true));
    // XF390:188–201,493–507 returns error99; XF000:471–497 adopts it normally.
    expect(failed.status).toBe('completed');
    expect(failed.result?.RETURN_CODE).toBe('99');
    expect(failed.logs.join('\n')).toContain('S03 late rollback');
    expect(failed.outputs ?? []).toEqual([]);
    expect(failed.commits).toBe(0);
    expect(
      f.store.applicationList(f.id, f.root.id.replace('_Run', '_List'), {}, 'owner').total,
    ).toBe(0);
    const retry = await f.finish(await f.start());
    expect(retry.status, retry.error).toBe('completed');
  });
}

test('XF390 detail TIMESTAMP physical read trims but never uses the header slash component conversion', async () => {
  const f = headerDetailReportFixture('TimestampRead', false, 1);
  f.lines.fields.push({ ...newField('STAMP', 'Timestamp'), type: 'TIMESTAMP' });
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    "line.setValueOf('ACTIVE',1)",
    "line.setValueOf('STAMP','2026-10-20 12:34:56');line.setValueOf('ACTIVE',1)",
  );
  f.lines.scripts.push(
    reportRule(
      'stamp',
      'AR',
      'BR()',
      `if(${f.lines.id}_STAMP.value!=='2026-10-20 12:34:56') throw Error('detail timestamp: '+${f.lines.id}_STAMP.value);`,
    ),
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-390-stamp-')));
  const id = store.create({ name: 'Timestamp' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(id, f.root.id, {
    requestId: randomUUID(),
    definitionRevision: 1,
    parameters: {},
  });
  expect(state.status, state.error).toBe('completed');
});

test('O09-1113A-01 XF390 header numeric physical NULL uses the shared zero component and preserves stored NULL', async () => {
  const f = setup();
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace("row.setValueOf('COUNT',12);", '');
  const header = f.table.scripts.find((s) => s.id === 'header')!;
  header.text = header.text.replace(
    'header.value!==12 || header.oldValue!==12',
    'header.value!==0 || header.oldValue!==0',
  );
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const state = await f.finish(
    await f.store.startExecution(
      f.id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    ),
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('00');
  expect(state.outputs).toHaveLength(1);
  expect(state.commits).toBe(1);
  const rows = f.store.applicationList(
    f.id,
    f.root.id.replace('_Run', '_List'),
    {},
    'owner',
  ).records;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.values[f.table.id + '.COUNT']).toBeNull();
});

test('XF390 invalid reference numeric physical data fails after retained waits without coercing or repairing stored data; retry rereads a fresh scope', async () => {
  const f = setup();
  expect((await f.finish(await f.start())).status).toBe('completed');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const table = quote(physicalTable(db, f.document.id, f.lookup.id));
  try {
    db.prepare('UPDATE ' + table + " SET RATE='bad'").run();
    const failed = await f.finish(await f.start(true));
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('小数形式');
    expect(failed.outputs).toBeUndefined();
    expect(failed.commits).toBe(0);
    expect(db.prepare('SELECT RATE FROM ' + table).get()?.RATE).toBe('bad');
    db.prepare('UPDATE ' + table + ' SET RATE=NULL').run();
    const retry = await f.finish(await f.start(true));
    expect(retry.status, retry.error).toBe('completed');
    expect(db.prepare('SELECT RATE FROM ' + table).get()?.RATE).toBeNull();
  } finally {
    db.close();
  }
});

const integers = ['INTEGER', 'SMALLINT', 'BIGINT'];
const floats = ['DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION'];
const literals = [
  'CHAR',
  'VARCHAR',
  'LONGVARCHAR',
  'LONG VARCHAR',
  'TEXT',
  'CLOB',
  'DATE',
  'TIME',
  'TIMESTAMP',
];

test('XF390 physical scalar conversion: NULL/empty stays raw, exact numerics validate, every literal ASCII-trims without component conversion', () => {
  for (const type of [...integers, ...floats]) {
    const field = { ...newField('V', type), type };
    expect(reportDetailReadValue(field, null)).toBeNull();
    expect(reportDetailReadValue(field, '')).toBe('');
    expect(reportDetailReadValue(field, '0')).toBe('0');
    expect(reportDetailReadValue(field, '9007199254740993')).toBe('9007199254740993');
    expect(() => reportDetailReadValue(field, 'bad')).toThrow();
    expect(() => reportDetailReadValue(field, '1,234')).toThrow();
    if (integers.includes(type)) {
      expect(reportDetailReadValue(field, '123.9')).toBe('123');
      expect(() => reportDetailReadValue(field, '9223372036854775808')).toThrow('範囲');
    } else
      expect(reportDetailReadValue(field, '999999999999999999.99')).toBe('999999999999999999.99');
    expect(reportDetailReadValue({ ...field, virtual: true }, null)).toBeNull();
    expect(reportReadValue(field, null)).toBe(''); // native header numeric component, unlike detail sentinel
  }
  for (const type of literals.filter((type) => type !== 'CLOB')) {
    const field = { ...newField('V', type), type };
    expect(reportDetailReadValue(field, null)).toBe('');
    expect(reportDetailReadValue(field, '')).toBe('');
    expect(reportDetailReadValue(field, '\t 2026-10-20 \r')).toBe('2026-10-20');
    expect(reportDetailReadValue(field, '\u00a0x\u00a0')).toBe('\u00a0x\u00a0');
  }
  const clob = { ...newField('V', 'Clob'), type: 'CLOB' };
  expect(reportDetailReadValue(clob, null)).toBeNull();
  expect(reportDetailReadValue(clob, '')).toBe('');
  expect(reportDetailReadValue(clob, ' x ')).toBe(' x ');
});

for (const type of [...integers, ...floats, ...literals])
  test(`XF390 ${type} actual guest getter, old noop, initialize/read/set origins, invalid assignment atomicity and no-op change`, () => {
    const f = setup();
    const field = f.lines.fields.find((field) => field.id === 'TEXT')!;
    field.type = type;
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const rules = new RuleExecution(db, f.document, f.report.id);
    const numeric = [...integers, ...floats].includes(type);
    const scope: Record<string, string | null> = { [f.lines.id + '.TEXT']: null };
    rules.setReportDetailScope(scope, [], Object.keys(scope));
    const run = (raw: string | null, expected: string | number | null, read: boolean) => {
      const value = read ? reportDetailReadValue(field, raw) : raw;
      scope[f.lines.id + '.TEXT'] = value;
      const values = { TEXT: value };
      rules.initialize(f.lines, values, scope);
      if (read) rules.markColumnRead(scope, Object.keys(scope));
      else rules.initializeReportDetailColumns(scope);
      const text = `
        var cell=${f.lines.id}_TEXT;
        if(${type === 'CLOB' && read && raw !== null ? "typeof cell.value!=='string' || !cell.value.startsWith('xtea.NativeClob@')" : 'cell.value!==' + JSON.stringify(expected)} || cell.oldValue!==cell.value) throw Error('read/initialize type '+typeof cell.value+':'+cell.value);
        cell.setOldValue('invalid ignored');if(cell.oldValue!==cell.value) throw Error('old setter');
        ${expected === null ? "try {cell.isValueChanged();throw Error('initial CLOB NULL comparison accepted');} catch(error) {if(!String(error).includes('NULL値')) throw error;}" : "if(cell.valueChanged) throw Error('read/initialize changed');"}
        ${type === 'CLOB' ? "if(cell.getBasicType()!=='CLOB' || cell.getNullValue()!==null || cell.isNull()) throw Error('distinct CLOB basic type');" : ''}
        ${
          numeric
            ? `
          cell.setValue(null);if(cell.value!=='' || cell.oldValue!=='' || cell.valueChanged) throw Error('NULL setter');
          cell.setValue('');if(cell.value!=='' || cell.oldValue!=='' || cell.valueChanged) throw Error('empty setter');
          cell.setValue(0);if(cell.value!==0 || cell.oldValue!==0 || cell.valueChanged) throw Error('numeric setter');
          cell.setValue('1,234.0');if(cell.value!==1234 || cell.oldValue!==1234 || cell.valueChanged) throw Error('formatted setter');
          try {cell.setValue('1-2');throw Error('invalid accepted');} catch(error) {if(!String(error).includes('数値形式')) throw error;}
          if(cell.value!==1234 || cell.oldValue!==1234 || cell.valueChanged) throw Error('failed assignment changed value');
        `
            : `
          cell.setValue(null);if(cell.value!==${type === 'DATE' ? "''" : 'null'} || cell.oldValue!==cell.value) throw Error('literal NULL setter');
          ${type === 'DATE' ? "if(cell.valueChanged) throw Error('DATE changed');" : "try {cell.isValueChanged();throw Error('NULL comparison accepted');} catch(error) {if(!String(error).includes('NULL値')) throw error;}"}
          cell.setValue('');if(cell.value!=='' || cell.oldValue!=='' || cell.valueChanged) throw Error('literal empty');
          cell.setValue(' 2026-10-20 ');if(cell.value!==${JSON.stringify(type === 'CLOB' ? ' 2026-10-20 ' : '2026-10-20')} || cell.oldValue!==cell.value || cell.valueChanged) throw Error('literal/CLOB setter trim');
          cell.setValue('\u00a0x\u00a0');if(cell.value!=='\u00a0x\u00a0') throw Error('Unicode trimmed');
        `
        }
      `;
      const table = { ...f.lines, scripts: [] };
      rules.evaluate(
        table,
        { ...f.report, table: f.lines.id, scripts: [reportRule('matrix', 'AR', '', text)] },
        values,
        'AR',
        '',
        undefined,
        scope,
      );
    };
    try {
      run(null, numeric ? 0 : type === 'CLOB' ? null : '', false);
      run(null, numeric ? (integers.includes(type) ? '0' : '0.0') : '', true);
      run('', numeric ? (integers.includes(type) ? '0' : '0.0') : '', true);
      run(numeric ? '0' : '\u00a0x\u00a0', numeric ? 0 : '\u00a0x\u00a0', true);
    } finally {
      rules.close();
      db.close();
    }
  });
