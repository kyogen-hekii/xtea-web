import type { DatabaseSync } from 'node:sqlite';
import {
  autoNumberId,
  driverPromptTrim,
  primaryKey,
  unpadChar,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { assertMainWrite, physicalTable } from './application-store';
import { boundValue } from './application-record-values';
import { reserveNumber, type NumberState } from './numbering-journal';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';

class NegativeCheckCharacter extends Error {}
import { StorageError, webLimitRefusal } from './errors';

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
function validState(state: NumberState) {
  const current = integer(state.NRCURRENT, 'NRCURRENT');
  const width = integer(state.NRNUMDIGIT, 'NRNUMDIGIT');
  integer(state.UPDCOUNTER, 'UPDCOUNTER');
  if (width < 0) throw new StorageError('採番の桁数は0〜1000で指定してください。', 422);
  if (width > 1000) throw webLimitRefusal('採番の桁数は0〜1000で指定してください。', 422);
  return { current, width };
}

export function formatNextNumber(state: NumberState) {
  const { current: number, width } = validState(state);
  const text = (number < 0 ? '-' : '') + String(Math.abs(number)).padStart(width, '0');
  let check = '';
  // XFTableOperator.getValueOf:1095 Java-trims DB String reads (≤ U+0020), so an
  // NBSP-wrapped "T" survives and does not equal "T" (Session.java:1993,2044).
  if (driverPromptTrim(state.FGWITHCD) === 'T') {
    // Session.java:1980–2011,2033–2059: formatting fails before the UPDATE;
    // getNextNumber catches that failure and returns its initial empty string.
    if (number < 0) throw new NegativeCheckCharacter();
    const sum = [...text].reduce((sum, char) => {
      const digit = Number(char);
      return sum + (digit % 2 ? digit * 3 : digit);
    }, 0);
    check = String(10 - (sum % 10));
  }
  return driverPromptTrim(state.TXPREFIX) + text + check;
}

export function automaticNumberTarget(
  db: DatabaseSync,
  document: ModelDocument,
  numberId: unknown,
) {
  const table = document.tables.find((table) => table.id === document.attributes.NumberingTable);
  if (!table) throw new StorageError('NumberingTableの定義を確認してください。', 422);
  assertMainWrite(db, document.id, table, 'NumberingTable');
  if (typeof numberId !== 'string' || !numberId.length)
    throw new StorageError('採番IDを指定してください。', 422);
  if (
    primaryKey(table).join(',') !== 'IDNUMBER' ||
    ['IDNUMBER', 'NRCURRENT', 'NRNUMDIGIT', 'TXPREFIX', 'FGWITHCD'].some(
      (id) => !table.fields.some((field) => field.id === id && !field.virtual),
    ) ||
    !['NRCURRENT', 'NRNUMDIGIT'].every((id) =>
      table.fields.some((field) => field.id === id && field.type === 'INTEGER'),
    )
  )
    throw new StorageError('採番制御表の項目と主キーIDNUMBERを確認してください。', 422);
  const physical = physicalTable(db, document.id, table.id);
  const columns = db.prepare('PRAGMA table_info("' + physical.replaceAll('"', '""') + '")').all();
  if (!columns.some((column) => column.name === 'UPDCOUNTER' && /INT/i.test(String(column.type))))
    throw new StorageError('採番制御表の物理整数列UPDCOUNTERを確認してください。', 422);
  const key = String(boundValue(table, 'IDNUMBER', numberId));
  return {
    physical,
    document: document.id,
    table: table.id,
    key,
    keyVersion: 2 as const,
    recordKey: JSON.stringify([
      table.fields.find((field) => field.id === 'IDNUMBER')!.type === 'CHAR' ? unpadChar(key) : key,
    ]),
  };
}

export function getNextNumber(
  db: DatabaseSync,
  document: ModelDocument,
  numberId: unknown,
): string {
  assertOfferAllowsIndependentWrite(db);
  try {
    return reserveNumber(
      db,
      automaticNumberTarget(db, document, numberId),
      (state) => {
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
      },
      { result: '' },
    );
  } catch (error) {
    if (error instanceof NegativeCheckCharacter) return '';
    throw error;
  }
}
export function setNextNumber(
  db: DatabaseSync,
  document: ModelDocument,
  numberId: unknown,
  value: unknown,
): null {
  assertOfferAllowsIndependentWrite(db);
  const next = integer(value, '次の番号');
  return reserveNumber(db, automaticNumberTarget(db, document, numberId), (state) => {
    validState(state);
    return {
      state: {
        ...state,
        NRCURRENT: String(next),
        UPDCOUNTER: String((integer(state.UPDCOUNTER, 'UPDCOUNTER') + 1) | 0),
      },
      result: null,
    };
  });
}
function* automaticNumberFields(table: ModelTable) {
  for (const field of table.fields) {
    const id = !field.virtual && autoNumberId(field);
    if (id) yield { field: field.id, id };
  }
}

/** Resolve all control rows using the reservation's own physical/key rules. */
export function automaticNumberTargets(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
) {
  return Array.from(automaticNumberFields(table), ({ id }) =>
    automaticNumberTarget(db, document, id),
  );
}

export function automaticNumbers(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
): RecordValues {
  assertMainWrite(db, document.id, table, 'AUTO_NUMBER');
  const values: RecordValues = Object.create(null);
  for (const { field, id } of automaticNumberFields(table))
    values[field] = getNextNumber(db, document, id);
  return values;
}
