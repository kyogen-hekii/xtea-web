import { nativeBinaryType } from './native-binary';

/** Runtime physical storage contract. Decimal/native logical values retain exact text;
 * approximate floats use REAL. Modeler SQLite DDL must not define a second mapping. */
export function sqliteRuntimeAffinity(type: string): 'INTEGER' | 'REAL' | 'BLOB' | 'TEXT' {
  return ['SMALLINT', 'INTEGER', 'BIGINT'].includes(type)
    ? 'INTEGER'
    : ['DOUBLE', 'REAL'].includes(type)
      ? 'REAL'
      : type.includes('BIT DATA') || nativeBinaryType(type)
        ? 'BLOB'
        : 'TEXT';
}
