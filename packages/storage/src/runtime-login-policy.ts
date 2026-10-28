import type { DatabaseSync } from 'node:sqlite';
import { invalidRetainedNativeSize, type ModelDocument } from '@xtea/model';
import { controlKeyEquals, physicalTable, quoteIdentifier } from './application-store';

/** Login controls are evaluated only for a new project login, never for the owner.
 * KBCALENDAR is a UserVariants category (not CalendarTable's holiday data). */
export function runtimeLoginAllowed(
  db: DatabaseSync,
  document: ModelDocument,
  userId: string,
): boolean {
  const declarations = ['UserTable', 'UserVariantsTable', 'VariantsTable'] as const;
  const ids = declarations.map((key) => document.attributes[key] ?? '');
  if (ids.every((id) => id === '')) return true;
  if (ids.some((id) => !id || id !== id.trim())) return false;
  const fields = [
    ['IDUSER', 'TXPASSWORD', 'DTVALID', 'DTEXPIRE', 'TXNAME', 'NREMPLOYEE', 'TXEMAIL', 'TXMENUS'],
    ['IDUSERKUBUN'],
    ['IDVARIANT', 'TXVALUE'],
  ];
  const textual = [['IDUSER', 'TXPASSWORD'], ['IDUSERKUBUN'], ['IDVARIANT', 'TXVALUE']];
  try {
    const tables = ids.map((id, index) => {
      const matches = document.tables.filter((table) => table.id === id);
      if (matches.length !== 1 || matches[0]!.attributes.DB) throw Error('Invalid control table');
      if (
        fields[index]!.some(
          (field) =>
            matches[0]!.fields.filter((item) => item.id === field && !item.virtual).length !== 1,
        )
      )
        throw Error('Invalid control fields');
      if (index === 0) {
        const userField = matches[0]!.fields.find((field) => field.id === 'IDUSER')!;
        // An invalid native Size can be normalized to 100 by import. That is not
        // evidence of a declared size: refuse rather than authenticate against a guess.
        if (invalidRetainedNativeSize(userField)) throw Error('Invalid native user ID size');
        const size = userField.size;
        if (
          !Number.isSafeInteger(size) ||
          size < 1 ||
          userId.length !== size ||
          !/^[0-9a-zA-Z]+$/.test(userId)
        )
          throw Error('Invalid configured user ID');
      }
      if (
        textual[index]!.some(
          (field) =>
            !['STRING', 'CHAR', 'VARCHAR', 'LONG VARCHAR', 'TEXT', 'CLOB'].includes(
              matches[0]!.fields.find((item) => item.id === field)!.type.toUpperCase(),
            ),
        )
      )
        throw Error('Invalid control field types');
      const physical = quoteIdentifier(physicalTable(db, document.id, id));
      const columns = db.prepare(`PRAGMA table_info(${physical})`).all();
      if (fields[index]!.some((field) => !columns.some((column) => column.name === field)))
        throw Error('Missing control fields');
      return { physical, definition: matches[0]! };
    });
    const calendar = db
      .prepare(
        `SELECT 1 FROM ${tables[1]!.physical} WHERE ${controlKeyEquals(tables[1]!.definition, 'IDUSERKUBUN')} LIMIT 1`,
      )
      .get('KBCALENDAR');
    const permitted = db
      .prepare(
        `SELECT TXVALUE FROM ${tables[2]!.physical} WHERE ${controlKeyEquals(tables[2]!.definition, 'IDVARIANT')} LIMIT 2`,
      )
      .all('LOGIN_PERMITTED');
    if (!calendar || permitted.length !== 1 || typeof permitted[0]?.TXVALUE !== 'string')
      return false;
    const value = permitted[0].TXVALUE.trim();
    return (
      value !== '' &&
      value !== 'F' &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
    );
  } catch {
    // Broken/partially published metadata or physical data never becomes permission.
    return false;
  }
}
