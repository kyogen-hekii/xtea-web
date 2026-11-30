import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { sessionExcelFixture } from '../../../tests/fixtures/session-excel';
import { sessionXlsFixture } from '../../../tests/fixtures/session-xls';
import { scriptFileOperators } from './application-file-operators';
import { excelWorkbook, workbookZip } from './excel-workbook';
import { openExchangeWorkbook, excelDateSerial } from './exchange-xlsx';
import { decodeExchange, encodeExchange, exchangeCharsets } from './exchange-text';
import { readWorkspaceFile, putWorkspaceFile, workspaceInventory } from './workspace-files';
import { ProjectStore } from './index';

const workbook = () =>
  excelWorkbook({
    name: '帳票',
    widths: [100, 105, 110, 115],
    rows: [
      [
        { value: 17, format: '#,##0.00' },
        { value: excelDateSerial('2024-02-29'), format: 'yyyy-mm-dd' },
        { value: '_x0041_\r\n繰越' },
        { value: true },
      ],
      [{ value: 'remove' }],
      [{ value: 'remain' }],
    ],
    heights: { 1: 55 },
  });

test.each(exchangeCharsets)('strict round trip of Japanese text in %s', (charset) => {
  const word = '日本語\r\n\tあいう, +123';
  expect(decodeExchange(encodeExchange(word, charset), charset)).toBe(word);
  if (charset !== 'UTF-8' && charset !== 'UTF-16')
    expect(() => encodeExchange('😀', charset)).toThrow();
  if (!['Shift_JIS', 'EUC-JP'].includes(charset))
    expect(decodeExchange(encodeExchange(word, charset), '')).toBe(word);
});

test('TextFileOperator follows row/cursor indexes and keeps staged or rejected writes out of the workspace', () => {
  using db = new DatabaseSync(':memory:');
  const call = scriptFileOperators();
  const make = (...args: unknown[]) => call(db, 'createTextFileOperator', args);
  const run = (id: unknown, method: string, ...args: unknown[]) =>
    call(db, '__fileOperatorCall', [id, method, ...args]);
  const write = make('Write', 'text.txt', '\t', 'Shift_JIS');
  expect(run(write, 'addValue', '日本語')).toBe(0);
  expect(run(write, 'addValue', '')).toBe(1);
  expect(run(write, 'addRow')).toBe(0);
  expect(run(write, 'addValue', null)).toBe(0);
  expect(run(write, 'addRow')).toBe(1);
  expect(workspaceInventory(db).files).toHaveLength(0);
  expect(run(write, 'execute')).toBe(2);
  const read = make('Read', 'text.txt', '\t', 'Shift_JIS');
  expect(run(read, 'getRowIndex')).toBe(-1);
  expect(run(read, 'next')).toBe(true);
  expect(run(read, 'getColumnCount')).toBe(2);
  expect(run(read, 'getValueAt', 0)).toBe('日本語');
  expect(run(read, 'getValueAt', 7)).toBe('');
  expect(run(read, 'next')).toBe(true);
  expect(run(read, 'getValueAt', 0)).toBe('null');
  expect(run(read, 'next')).toBe(false);
  expect(run(read, 'previous')).toBe(true);
  expect(run(read, 'getRowIndex')).toBe(1);
  run(read, 'resetCursor');
  expect(run(read, 'getValueAt', 0)).toBe('');
  expect(run(read, 'next')).toBe(true);
  expect(run(read, 'getRowCount')).toBe(2);
  const bad = make('Write', 'text.txt', ',', 'Shift_JIS');
  expect(() => run(bad, 'addValue', 'a,b')).toThrow();
  run(bad, 'addValue', '😀');
  run(bad, 'addRow');
  expect(() => run(bad, 'execute')).toThrow();
  expect(workspaceInventory(db).revision).toBe(1);
  expect(() => make('Write', '../text.txt', ',', '')).toThrow();
  expect(() => scriptFileOperators()(db, '__fileOperatorCall', [read, 'next'])).toThrow();
});

test('Excel edits preserve workbook styles and row addresses; package failures never overwrite bytes', () => {
  using db = new DatabaseSync(':memory:');
  const call = scriptFileOperators();
  const original = workbook();
  putWorkspaceFile(db, 0, 'input.xlsx', original.toString('base64'));
  const id = call(db, 'createExcelFileOperator', ['input.xlsx']);
  const run = (method: string, ...args: unknown[]) =>
    call(db, '__fileOperatorCall', [id, method, ...args]);
  expect(run('getValueAt', 0, 0, 1)).toBe('2024/02/29');
  expect(run('getValueAt', 0, 0, 2)).toBe('_x0041_\r\n繰越');
  expect(run('cloneSheet', 0)).toBe(1);
  expect(() => run('setSheetNameAt', 1, '帳票')).toThrow();
  run('setSheetNameAt', 1, 'コピー');
  expect(run('setValueAt', 1, 0, 1, '2023/02/29')).toBe(false);
  expect(run('setValueAt', 1, 0, 1, '20250228')).toBe(true);
  expect(run('setValueAt', 1, 0, 0, 2.5)).toBe(true);
  expect(run('setValueAt', 1, 0, 3, false)).toBe(true);
  expect(run('setValueAt', 1, 3, 0, 'missing')).toBe(false);
  run('removeRowAt', 1, 1);
  expect(run('getLastRowIndex', 1)).toBe(2);
  expect(run('getLastRowIndex', 2)).toBe(-1);
  expect(Buffer.from(readWorkspaceFile(db, 'input.xlsx').bytes)).toEqual(original);
  expect(run('commit')).toBe(true);
  const saved = readWorkspaceFile(db, 'input.xlsx').bytes;
  const book = openExchangeWorkbook(saved);
  expect(book.count).toBe(2);
  expect(book.get(0, 0, 0)).toBe(17);
  expect(book.get(1, 0, 0)).toBe(2.5);
  expect(book.get(1, 0, 1)).toBe('2025/02/28');
  expect(book.get(1, 0, 3)).toBe(false);
  expect(book.get(1, 1, 0)).toBe('');
  expect(book.get(1, 2, 0)).toBe('remain');
  expect(Buffer.from(saved).includes('#,##0.00')).toBe(true);
  run('removeRowsBetween', 1, 0, 2);
  putWorkspaceFile(db, 2, 'input.xlsx', original.toString('base64'));
  expect(() => run('commit')).toThrow('作業領域を再読込');
  expect(Buffer.from(readWorkspaceFile(db, 'input.xlsx').bytes)).toEqual(original);
  const corrupt = Buffer.from(original);
  corrupt[100] = corrupt[100]! ^ 1;
  expect(() => openExchangeWorkbook(corrupt)).toThrow();
  expect(() => openExchangeWorkbook(workbookZip({ 'xl/vbaProject.bin': 'refuse' }))).toThrow(
    '未対応',
  );
});

test('Excel removes complete merged ranges without shifting and refuses partial removal atomically', () => {
  const bytes = excelWorkbook({
    name: 'Merge',
    widths: [100, 100],
    rows: [[{ value: 'top' }], [{ value: 'merged' }], [{ value: 'covered' }], [{ value: 'last' }]],
    merges: ['A2:B3', 'A4:B4'],
  });
  const book = openExchangeWorkbook(bytes);
  expect(() => book.remove(0, 1, 1)).toThrow('一部');
  expect(book.save()).toEqual(bytes);
  expect(book.clone(0)).toBe(1);
  expect(book.count).toBe(2);
  book.remove(1, 1, 2);
  const saved = openExchangeWorkbook(book.save());
  expect(saved.get(0, 1, 0)).toBe('merged');
  expect(saved.get(1, 1, 0)).toBe('');
  expect(saved.get(1, 3, 0)).toBe('last');
});

test('Excel operator preserves formulas, cached errors and rich-run styles when committing other cells', () => {
  using db = new DatabaseSync(':memory:');
  const call = scriptFileOperators();
  const original = sessionExcelFixture();
  putWorkspaceFile(db, 0, 'rich.xlsx', original.toString('base64'));
  const id = call(db, 'createExcelFileOperator', ['rich.xlsx']);
  const run = (method: string, ...args: unknown[]) =>
    call(db, '__fileOperatorCall', [id, method, ...args]);
  expect(() => openExchangeWorkbook(original)).toThrow(/数式/); // Maintenance must not import them as blanks.
  expect(run('getValueAt', 0, 0, 0)).toBe('');
  expect(run('getValueAt', 0, 0, 1)).toBe('');
  expect(run('getValueAt', 0, 0, 2)).toBe('ABCD');
  expect(run('getValueAt', 0, 0, 3)).toBe('2024/02/29');
  expect(() => run('getValueAt', 0, 0, 4)).toThrow(/時刻/);
  expect(() => run('setValueAt', 0, 0, 0, 9)).toThrow(/数式/);
  expect(() => run('setValueAt', 0, 0, 1, 9)).toThrow(/エラー/);
  expect(() => run('cloneSheet', 0)).toThrow(/数式/);
  expect(() => run('removeRowAt', 0, 1)).toThrow(/数式/);
  expect(() => run('setValueAt', 0, 0, 2, 'longer')).toThrow(/文字数/);
  expect(() => run('setValueAt', 0, 0, 2, 'X😀Y')).toThrow();
  expect(run('getValueAt', 0, 0, 2)).toBe('ABCD');
  expect(run('setValueAt', 0, 0, 2, 'WXYZ')).toBe(true);
  expect(run('setValueAt', 0, 0, 3, '20240301')).toBe(true);
  expect(run('setValueAt', 0, 1, 0, 10)).toBe(true);
  expect(Buffer.from(readWorkspaceFile(db, 'rich.xlsx').bytes)).toEqual(original);
  expect(run('commit')).toBe(true);
  const bytes = Buffer.from(readWorkspaceFile(db, 'rich.xlsx').bytes);
  for (const xml of [
    '<f>SUM(A2,2)</f><v>3</v>',
    '<v>#DIV/0!</v>',
    '<b></b>',
    '<i></i>',
    'fullCalcOnLoad="1"',
    '<v>45352.75</v>',
  ])
    expect(bytes.includes(xml), xml).toBe(true);
  const book = openExchangeWorkbook(bytes, 'operator');
  expect(book.get(0, 0, 2)).toBe('WXYZ');
  expect(book.get(0, 1, 2)).toBe('ABCD');
  expect(book.get(0, 0, 3)).toBe('2024/03/01');
  expect(book.get(0, 1, 0)).toBe(10);
});

test('Excel operator protects shared and array groups without blocking unrelated inputs', () => {
  const bytes = sessionExcelFixture('valid');
  const book = openExchangeWorkbook(bytes, 'operator');
  expect(book.get(0, 1, 0)).toBe('');
  expect(book.get(0, 1, 1)).toBe(3); // Array result written as a plain numeric cell by Excel.
  expect(() => book.set(0, 1, 0, 5)).toThrow(/数式/);
  expect(() => book.set(0, 1, 1, 5)).toThrow(/数式/);
  expect(book.save()).toEqual(bytes);
  expect(book.set(0, 1, 2, 8)).toBe(true);
  const saved = book.save();
  expect(saved.includes('<f t="shared" si="1" ref="A1:A2">C1+2</f><v>3</v>')).toBe(true);
  expect(saved.includes('<f t="array" ref="B1:B2">C1:C2+1</f>')).toBe(true);
  expect(saved.includes('fullCalcOnLoad="1"')).toBe(true);
  expect(openExchangeWorkbook(saved, 'operator').get(0, 1, 2)).toBe(8);
  expect(() => openExchangeWorkbook(saved)).toThrow(/数式/);
  expect(() => openExchangeWorkbook(sessionExcelFixture('orphan'), 'operator')).toThrow(/親/);
});

test.each([false, true])(
  'legacy BIFF8 fixed-width edits preserve CFB, formulas and styles (mini stream=%s)',
  (mini) => {
    using db = new DatabaseSync(':memory:');
    const call = scriptFileOperators();
    const bytes = sessionXlsFixture(mini);
    putWorkspaceFile(db, 0, 'input.xls', bytes.toString('base64'));
    const id = call(db, 'createExcelFileOperator', ['input.xls']);
    const run = (method: string, ...args: unknown[]) =>
      call(db, '__fileOperatorCall', [id, method, ...args]);
    expect(run('getLastRowIndex', 0)).toBe(4);
    expect(run('getLastRowIndex', 1)).toBe(-1);
    expect([0, 1, 2, 3, 4, 5].map((column) => run('getValueAt', 0, 0, column))).toEqual([
      '日本',
      12.5,
      true,
      '2024/02/29',
      '',
      '',
    ]);
    for (const method of ['cloneSheet', 'setSheetNameAt', 'removeRowAt', 'removeRowsBetween'])
      expect(() => run(method, 0, 0, 0, 'new')).toThrow(/構造/);
    expect(() => run('setValueAt', 0, 0, 4, 55)).toThrow(/セル形式/);
    expect(() => run('setValueAt', 0, 0, 0, 'text')).toThrow(/セル形式/);
    expect(run('setValueAt', 0, 0, 1, 'not a number')).toBe(false);
    expect(run('setValueAt', 0, 0, 1, 99.25)).toBe(true);
    expect(run('setValueAt', 0, 0, 2, false)).toBe(true);
    expect(run('getValueAt', 0, 0, 1)).toBe(99.25);
    expect(Buffer.from(readWorkspaceFile(db, 'input.xls').bytes)).toEqual(bytes);
    expect(run('commit')).toBe(true);
    const saved = Buffer.from(readWorkspaceFile(db, 'input.xls').bytes);
    expect(saved.subarray(0, 1536)).toEqual(bytes.subarray(0, 1536));
    const formulaRecord = Buffer.from(
      '06001900000004000000000000000000294000000000000003001e0c00',
      'hex',
    );
    const offset = bytes.indexOf(formulaRecord);
    expect(offset).toBeGreaterThan(1536);
    formulaRecord[4 + 14] = 2; // the only change to cache, flags and token stream
    expect(saved.subarray(offset, offset + formulaRecord.length)).toEqual(formulaRecord);
    const changed = saved.reduce((n, byte, i) => n + Number(byte !== bytes[i]), 0);
    expect(changed).toBeGreaterThan(2);
    expect(changed).toBeLessThan(7);
    const file = call(db, 'createExcelFileOperator', ['input.xls']);
    expect(
      [0, 1, 2, 3, 4].map((column) =>
        call(db, '__fileOperatorCall', [file, 'getValueAt', 0, 0, column]),
      ),
    ).toEqual(['日本', 99.25, false, '2024/02/29', '']);
    expect(run('getValueAt', 0, 1, 0)).toBe(7);
    expect(() => run('setValueAt', 0, 1, 0, Math.PI)).toThrow(/精度/);
    expect(run('getValueAt', 0, 1, 0)).toBe(7);
    expect(run('setValueAt', 0, 1, 0, 12.25)).toBe(true);
    expect(run('setValueAt', 0, 0, 3, '2025/02/29')).toBe(false);
    expect(run('setValueAt', 0, 0, 3, '2025-03-01')).toBe(true);
    expect(run('commit')).toBe(true);
    const read = call(db, 'createExcelFileOperator', ['input.xls']);
    expect(call(db, '__fileOperatorCall', [read, 'getValueAt', 0, 1, 0])).toBe(12.25);
    expect(call(db, '__fileOperatorCall', [read, 'getValueAt', 0, 0, 3])).toBe('2025/03/01');
    expect(() => call(db, '__fileOperatorCall', [file, 'commit'])).toThrow();
  },
);

test.each(['cycle', 'encrypted'] as const)(
  'unsupported XLS refuses before assigning a handle: %s',
  (format) => {
    using db = new DatabaseSync(':memory:');
    const call = scriptFileOperators();
    const bytes = sessionXlsFixture(false, format);
    putWorkspaceFile(db, 0, 'input.xls', bytes.toString('base64'));
    expect(() => call(db, 'createExcelFileOperator', ['input.xls'])).toThrow(/BIFF8/);
    expect(Buffer.from(readWorkspaceFile(db, 'input.xls').bytes)).toEqual(bytes);
  },
);

test.each([false, true])(
  'Session file operators cross the XF000 guest bridge (workspace roots: %s)',
  async (workspace) => {
    const dir = mkdtempSync(join(tmpdir(), 'xtea-exchange-'));
    const store = new ProjectStore(dir);
    if (workspace) store.enableSessionWorkspaceRoots();
    try {
      const project = store.create({ name: 'Exchange' }).id;
      const f = executionFixture('FileOps');
      f.root.scripts[0]!.text = `
      var t=session.createTextFileOperator('Write','result.txt',',','UTF-8');
      t.addValue('first'); t.addValue(42); t.addRow(); if(t.execute()!==1) throw Error('text write');
      var r=session.createTextFileOperator('Read','result.txt',',','');
      if(!r.next()||r.getValueAt(1)!=='42') throw Error('text read');
      var x=session.createExcelFileOperator('template.xlsx');
      x.cloneSheet(0); x.setSheetNameAt(1,'Guest result');
      if(!x.setValueAt(1,0,0,99)||!x.commit()) throw Error('workbook write');
      instance.returnMap.put('CELL',x.getValueAt(1,0,0));
    `;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      store.putWorkspaceFile(project, 0, 'template.xlsx', workbook().toString('base64'));
      const state = await store.startExecution(
        project,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.result, state.logs.join('\n')).toMatchObject({ CELL: 99 });
      expect(Buffer.from(store.readWorkspaceFile(project, 'result.txt').bytes).toString()).toBe(
        'first,42\n',
      );
      expect(
        openExchangeWorkbook(store.readWorkspaceFile(project, 'template.xlsx').bytes).get(1, 0, 0),
      ).toBe(99);
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
