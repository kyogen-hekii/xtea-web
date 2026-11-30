import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';
import { StorageError, webLimitRefusal } from './errors';
import {
  decodeExchange,
  encodeExchange,
  exchangeCharset,
  exchangeColumnLimit,
  exchangeLimit,
  exchangeLines,
  exchangeRowLimit,
} from './exchange-text';
import { openExchangeXls } from './exchange-xls';
import { openExchangeWorkbook } from './exchange-xlsx';
import { putWorkspaceFile, withWorkspace, workspacePath } from './workspace-files';

const fail = (detail: string) => new StorageError(detail, 422);
function snapshot(db: DatabaseSync, path: string, read: boolean) {
  return withWorkspace(db, (work) => {
    const row = work
      .prepare(
        `SELECT revision${read ? ', (SELECT bytes FROM workspace_files WHERE path=?) bytes' : ''} FROM workspace_state`,
      )
      .get(...(read ? [path] : []))!;
    return {
      revision: Number(row.revision),
      bytes: row.bytes instanceof Uint8Array ? row.bytes : null,
    };
  });
}
function publish(db: DatabaseSync, path: string, revision: number, bytes: Uint8Array) {
  return putWorkspaceFile(db, revision, path, Buffer.from(bytes).toString('base64')).revision;
}
function textOperator(
  db: DatabaseSync,
  operation: unknown,
  file: unknown,
  separator: unknown,
  encoding: unknown,
) {
  const path = workspacePath(file),
    charset = exchangeCharset(encoding ?? '');
  if (
    (operation !== 'Read' && operation !== 'Write') ||
    (separator !== ',' && separator !== '\t' && separator !== '')
  )
    throw fail('テキスト操作はRead/Write、区切りはコンマ・タブ・なしです。');
  const writing = operation === 'Write';
  const base = writing ? snapshot(db, path, false).revision : 0;
  let rows: string[] = [],
    values: string[] = [],
    cursor = -1,
    executed = false,
    size = 0;
  const execute = (view: DatabaseSync) => {
    if (executed) throw fail('テキスト操作はすでに実行されました。');
    if (writing) {
      if (values.length) throw fail('書き出す列をaddRowで確定してください。');
      publish(view, path, base, encodeExchange(rows.length ? rows.join('\n') + '\n' : '', charset));
    } else {
      const { bytes } = snapshot(view, path, true);
      if (!bytes) throw new StorageError('作業領域のファイルが見つかりません。', 404);
      rows = exchangeLines(decodeExchange(bytes, charset));
      if (
        separator &&
        rows.some(
          (row) => row.split(separator, exchangeColumnLimit + 1).length > exchangeColumnLimit,
        )
      )
        throw fail('テキストは512列以内です。');
    }
    executed = true;
    return rows.length;
  };
  const requireRead = () => {
    if (writing) throw fail('Readモード専用の操作です。');
  };
  const requireWrite = () => {
    if (!writing || executed) throw fail('実行前のWriteモード専用の操作です。');
  };
  const move = (view: DatabaseSync, delta: number) => {
    requireRead();
    if (!executed) execute(view);
    cursor = Math.max(-1, Math.min(rows.length, cursor + delta));
    const row = rows[cursor];
    values = row === undefined ? [] : separator ? row.split(separator) : [row];
    return row !== undefined;
  };
  return {
    execute,
    next: (view) => move(view, 1),
    previous: (view) => move(view, -1),
    resetCursor: () => {
      requireRead();
      cursor = -1;
      values = [];
      return null;
    },
    getRowIndex: () => cursor,
    getRowCount: () => rows.length,
    getColumnCount: () => values.length,
    getValueAt: (_, index) => (Number.isInteger(index) ? (values[index as number] ?? '') : ''),
    addValue: (_, value) => {
      requireWrite();
      if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
        throw fail('テキストにはスカラー値を指定してください。');
      const v = String(value);
      if (/[\r\n]/.test(v) || (separator && v.includes(separator)) || (!separator && values.length))
        throw fail('列に改行や区切り文字を含めることはできません。');
      const added = Buffer.byteLength(v) + 1;
      if (size + added > exchangeLimit || values.length >= exchangeColumnLimit)
        throw fail('テキストのサイズまたは列数の上限です。');
      size += added;
      return values.push(v) - 1;
    },
    addRow: () => {
      requireWrite();
      if (rows.length >= exchangeRowLimit) throw fail('テキストは5万行以内です。');
      const index = rows.push(values.join(separator)) - 1;
      values = [];
      return index;
    },
  } satisfies FileMethods;
}
function index(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : -1;
}
function excelOperator(db: DatabaseSync, file: unknown) {
  const path = workspacePath(file);
  if (!/\.xlsx?$/i.test(path)) throw fail('既存のXLSXまたはXLSを指定してください。');
  const { bytes, revision } = snapshot(db, path, true);
  if (!bytes) throw new StorageError('作業領域のファイルが見つかりません。', 404);
  let version = revision;
  if (/\.xls$/i.test(path)) {
    const book = openExchangeXls(bytes);
    const structural = () => {
      throw fail('XLSのシート・行構造の編集には対応していません。');
    };
    return {
      getLastRowIndex: (_, sheet) => book.lastRow(index(sheet)),
      getValueAt: (_, sheet, row, col) => book.get(index(sheet), index(row), index(col)),
      cloneSheet: structural,
      setSheetNameAt: structural,
      setValueAt: (_, sheet, row, col, value) =>
        book.set(index(sheet), index(row), index(col), value),
      removeRowAt: structural,
      removeRowsBetween: structural,
      commit: (view) => {
        version = publish(view, path, version, book.save());
        return true;
      },
    } satisfies FileMethods;
  }
  const book = openExchangeWorkbook(bytes, 'operator');
  return {
    cloneSheet: (_, sheet) => book.clone(index(sheet)),
    setSheetNameAt: (_, sheet, name) => {
      book.rename(index(sheet), name as string);
      return null;
    },
    getLastRowIndex: (_, sheet) => book.lastRow(index(sheet)),
    getValueAt: (_, sheet, row, col) => book.get(index(sheet), index(row), index(col)),
    setValueAt: (_, sheet, row, col, value) =>
      book.set(index(sheet), index(row), index(col), value),
    removeRowAt: (_, sheet, row) => {
      book.remove(index(sheet), index(row), index(row));
      return null;
    },
    removeRowsBetween: (_, sheet, from, thru) => {
      book.remove(index(sheet), index(from), index(thru));
      return null;
    },
    commit: (view) => {
      version = publish(view, path, version, book.save());
      return true;
    },
  } satisfies FileMethods;
}

type FileMethods = Record<string, (view: DatabaseSync, ...args: unknown[]) => unknown>;
export const fileOperatorMethods = [
  'createTextFileOperator',
  'createExcelFileOperator',
  '__fileOperatorCall',
];
/** The registry is per VM/host bridge, not per project or process. Handles cannot be used in another execution. */
export function scriptFileOperators() {
  const operators = new Map<string, FileMethods>();
  return (db: DatabaseSync, name: string, args: unknown[]) => {
    assertOfferAllowsIndependentWrite(db, 'workspace.' + name);
    if (name === '__fileOperatorCall') {
      const [id, method, ...rest] = args;
      const operator = typeof id === 'string' ? operators.get(id) : undefined;
      if (!operator || typeof method !== 'string' || !Object.hasOwn(operator, method))
        throw fail('無効なファイル操作です。');
      return operator[method]!(db, ...rest);
    }
    if (operators.size >= 4)
      throw webLimitRefusal('1スクリプト環境でファイル操作は4個までです。', 422);
    const id = randomUUID();
    operators.set(
      id,
      name === 'createExcelFileOperator'
        ? excelOperator(db, args[0])
        : textOperator(db, args[0], args[1], args[2], args[3]),
    );
    return id;
  };
}

export const fileOperatorGuestMethods = {
  createTextFileOperator: [
    'getValueAt',
    'getColumnCount',
    'getRowCount',
    'getRowIndex',
    'next',
    'previous',
    'addValue',
    'addRow',
    'execute',
    'resetCursor',
  ],
  createExcelFileOperator: [
    'cloneSheet',
    'setSheetNameAt',
    'getLastRowIndex',
    'getValueAt',
    'setValueAt',
    'removeRowAt',
    'removeRowsBetween',
    'commit',
  ],
};
