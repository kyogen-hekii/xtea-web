import { sqlTimestampComparisonKey, unpadChar, type DataColumn, type DataTable } from '@xtea/model';

export const legacyInteger = (column: DataColumn) =>
  ['SMALLINT', 'INTEGER', 'BIGINT'].includes(column.type);
export const legacyBinary = (column: DataColumn) =>
  column.type.endsWith('FOR BIT DATA') || column.type === 'BLOB';

/** The stored carrier is never canonicalized. A comparison-only key prevents
 * distinct spellings of the same typed key from passing a SQLite TEXT PK. */
function keyPart(column: DataColumn, value: string) {
  if (column.type === 'TIMESTAMP') return sqlTimestampComparisonKey(value);
  if (column.type === 'DECIMAL' || column.type === 'NUMERIC') {
    const [whole, fraction] = value.split('.');
    const digits = fraction?.replace(/0+$/, '') ?? '';
    const integer = whole === '-0' && !digits ? '0' : whole;
    return digits ? `${integer}.${digits}` : integer;
  }
  if (column.type === 'CHAR' || column.type === 'VARCHAR' || column.type === 'LONG VARCHAR')
    return unpadChar(value);
  return value;
}

export function legacyKeys(table: DataTable, rows: DataTable['rows']): string[] | undefined {
  const components = table.primaryKey.map((key) =>
    table.columns.findIndex((col) => col.name === key),
  );
  const keys = new Set<string>();
  for (const row of rows) {
    const key = components.map((index) => row[index]);
    if (key.some((value) => value == null)) return undefined;
    const encoded = JSON.stringify(
      key.map((value, slot) => keyPart(table.columns[components[slot]!]!, value!)),
    );
    if (keys.has(encoded)) return undefined;
    keys.add(encoded);
  }
  return [...keys].sort();
}

/** Derby catalog names can differ from the definition's native logical type. */
export function legacyDeclaredType(type: string) {
  switch (type.toUpperCase()) {
    case 'DATETIME':
      return 'TIMESTAMP';
    case 'BINARY':
      return 'CHAR FOR BIT DATA';
    case 'VARBINARY':
      return 'VARCHAR FOR BIT DATA';
    case 'BYTEA':
      return 'BLOB';
    default:
      return type.toUpperCase();
  }
}
