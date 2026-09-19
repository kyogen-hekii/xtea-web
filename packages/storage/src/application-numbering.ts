import type { DatabaseSync } from 'node:sqlite';
import {
  autoNumberId,
  primaryKey,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { physicalTable } from './application-store';
import { boundValue } from './application-record-values';
import { reserveNumber, type NumberState } from './numbering-journal';
import { StorageError } from './errors';

function integer(value: unknown, name: string) {
  if (
    !/^-?\d+$/.test(String(value)) ||
    !Number.isInteger(Number(value)) ||
    Number(value) < -2147483648 ||
    Number(value) > 2147483647
  )
    throw new StorageError(name + 'は32ビットの整数で指定してください。', 422);
  return Number(value);
}
export function formatNextNumber(state: NumberState) {
  const number = integer(state.NRCURRENT, 'NRCURRENT');
  const width = integer(state.NRNUMDIGIT, 'NRNUMDIGIT');
  if (width < 0 || width > 1000)
    throw new StorageError('採番の桁数は0〜1000で指定してください。', 422);
  const text = (number < 0 ? '-' : '') + String(Math.abs(number)).padStart(width, '0');
  let check = '';
  if (state.FGWITHCD.trim() === 'T') {
    if (number < 0) throw new StorageError('負数には採番のチェック文字を付けられません。', 422);
    const sum = [...text].reduce((sum, char) => {
      const digit = Number(char);
      return sum + (digit % 2 ? digit * 3 : digit);
    }, 0);
    check = String(10 - (sum % 10));
  }
  return state.TXPREFIX.trim() + text + check;
}

function target(db: DatabaseSync, document: ModelDocument, numberId: unknown) {
  const table = document.tables.find((table) => table.id === document.attributes.NumberingTable);
  if (!table || table.attributes.DB)
    throw new StorageError('NumberingTableの定義を確認してください。', 422);
  if (typeof numberId !== 'string' || !numberId.length)
    throw new StorageError('採番IDを指定してください。', 422);
  if (
    primaryKey(table).join(',') !== 'IDNUMBER' ||
    ['IDNUMBER', 'NRCURRENT', 'NRNUMDIGIT', 'TXPREFIX', 'FGWITHCD'].some(
      (id) => !table.fields.some((field) => field.id === id && !field.virtual),
    )
  )
    throw new StorageError('採番制御表の項目と主キーIDNUMBERを確認してください。', 422);
  const key = String(boundValue(table, 'IDNUMBER', numberId));
  return {
    physical: physicalTable(db, document.id, table.id),
    document: document.id,
    table: table.id,
    key,
    recordKey: JSON.stringify([
      table.fields.find((field) => field.id === 'IDNUMBER')!.type === 'CHAR' ? key.trimEnd() : key,
    ]),
  };
}

export function getNextNumber(
  db: DatabaseSync,
  document: ModelDocument,
  numberId: unknown,
): string {
  return reserveNumber(db, target(db, document, numberId), (state) => {
    const result = formatNextNumber(state);
    const width = Number(state.NRNUMDIGIT);
    let current = (integer(state.NRCURRENT, 'NRCURRENT') + 1) | 0;
    if (width >= 1 && width <= 9 && current === 10 ** width) current = 1;
    return {
      state: {
        ...state,
        NRCURRENT: String(current),
        UPDCOUNTER: String((integer(state.UPDCOUNTER, 'UPDCOUNTER') + 1) | 0),
      },
      result,
    };
  });
}
export function setNextNumber(
  db: DatabaseSync,
  document: ModelDocument,
  numberId: unknown,
  value: unknown,
): null {
  const next = integer(value, '次の番号');
  return reserveNumber(db, target(db, document, numberId), (state) => ({
    state: {
      ...state,
      NRCURRENT: String(next),
      UPDCOUNTER: String((integer(state.UPDCOUNTER, 'UPDCOUNTER') + 1) | 0),
    },
    result: null,
  }));
}
export function automaticNumbers(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
): RecordValues {
  const values: RecordValues = {};
  for (const field of table.fields.filter((field) => !field.virtual)) {
    const number = autoNumberId(field);
    if (number) values[field.id] = getNextNumber(db, document, number);
  }
  return values;
}
