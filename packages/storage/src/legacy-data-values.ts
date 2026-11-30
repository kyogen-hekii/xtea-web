import {
  parseFiniteFloat32,
  sqlTimestampComparisonKey,
  unpadChar,
  type DataColumn,
  type DataTable,
} from '@xtea/model';

export const legacyInteger = (column: DataColumn) =>
  ['SMALLINT', 'INTEGER', 'BIGINT'].includes(column.type);
export const legacyFloat = (column: DataColumn) =>
  column.type === 'REAL' || column.type === 'DOUBLE';
export function legacyFloatValue(column: DataColumn, value: string) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return NaN;
  const parsed = column.type === 'REAL' ? parseFiniteFloat32(value) : Number(value);
  // SQLite discards the sign bit on zero. Reject that carrier and underflow, not the row.
  return Object.is(parsed, -0) || (parsed === 0 && /[1-9]/.test(value.split(/[eE]/)[0]!))
    ? NaN
    : parsed;
}
export function legacyKeyDomain(column: DataColumn) {
  if (legacyInteger(column) || column.type === 'DECIMAL' || column.type === 'NUMERIC')
    return 'exact';
  if (['CHAR', 'VARCHAR', 'LONG VARCHAR'].includes(column.type)) return 'text';
  // Different fixed binary sizes and mixed binary carriers are not inferred.
  if (column.type === 'CHAR FOR BIT DATA') return `${column.type}(${column.size})`;
  if (column.type === 'BLOB' || column.type === 'CLOB') return undefined;
  return column.type;
}
export const legacyBinary = (column: DataColumn) =>
  column.type.endsWith('FOR BIT DATA') || column.type === 'BLOB';

/** The stored carrier is never canonicalized. A comparison-only key prevents
 * distinct spellings of the same typed key from passing a SQLite TEXT PK. */
export function legacyKeyPart(column: DataColumn, value: string) {
  if (legacyFloat(column)) return String(legacyFloatValue(column, value));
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
      key.map((value, slot) => legacyKeyPart(table.columns[components[slot]!]!, value!)),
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
    case 'FLOAT':
    case 'DOUBLE PRECISION':
      return 'DOUBLE';
    case 'BYTEA':
      return 'BLOB';
    default:
      return type.toUpperCase();
  }
}
