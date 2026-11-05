import type { ModelField } from '@xtea/model';

const asciiTrim = (value: string) =>
  // eslint-disable-next-line no-control-regex -- Java String.trim is narrower than JS Unicode trim.
  value.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');

/** XF290_Field.setValueOfResultSet:1174–1216. This is a read boundary, not
 * XFUtility's formatted setter. Keep exact DB decimals separate from getters.
 * Native numeric SQL NULL fails at operator.getValueOf(...).toString(). */
export function reportReadValue(field: ModelField, value: string | null): string | null {
  if (field.virtual) return value;
  // XF290/XF390 header intentionally omits BYTEA from SELECT.
  if (field.type === 'BYTEA') return '<null>';
  // These basic types have no result-set assignment branch on the report's
  // text component. Its public setter also has no assignment branch for them.
  if (['CLOB', 'BINARY', 'VARBINARY', 'BLOB'].includes(field.type)) return '';
  if (['INTEGER', 'SMALLINT', 'BIGINT'].includes(field.type)) {
    if (value === null) throw new Error('PDFの数値読取値がNULLです: ' + field.id);
    if (value === '') return '';
    const integer = value.split('.')[0]!;
    if (!/^[-+]?\d+$/.test(integer))
      throw new Error('PDFの整数形式を確認してください: ' + field.id);
    const exact = BigInt(integer);
    if (exact < -9223372036854775808n || exact > 9223372036854775807n)
      throw new Error('PDFの整数範囲を確認してください: ' + field.id);
    return exact.toString();
  }
  if (['DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'DOUBLE', 'DOUBLE PRECISION'].includes(field.type)) {
    if (value === null) throw new Error('PDFの数値読取値がNULLです: ' + field.id);
    if (value !== '' && !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(asciiTrim(value)))
      throw new Error('PDFの小数形式を確認してください: ' + field.id);
    return value;
  }
  if (field.type === 'DATE') return value;
  if (field.type === 'TIMESTAMP') value = value?.replaceAll('-', '/') ?? null;
  return value === null ? '' : asciiTrim(value);
}

/** XF390_DetailColumn:3285–3317 stores NULL/empty numeric reads as string
 * sentinels, unlike a non-NULL Long/Double. Preserve the raw NULL/empty here;
 * ScriptField.columnOrigin='read' supplies the typed sentinel without rewriting
 * persistence data. Detail literals (including DATE/TIMESTAMP) only ASCII-trim:
 * they are not header XFTextField components and must not acquire slash dates. */
export function reportDetailReadValue(field: ModelField, value: string | null): string | null {
  // A physical CLOB reaches the guest as a JDBC object, not trimmed contents.
  // Keep NULL distinct from empty Clob until that object boundary.
  if (field.virtual || field.type === 'BYTEA' || field.type === 'CLOB') return value;
  if (
    [
      'INTEGER',
      'SMALLINT',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'REAL',
      'FLOAT',
      'DOUBLE',
      'DOUBLE PRECISION',
    ].includes(field.type)
  )
    return value === null || value === '' ? value : reportReadValue(field, value);
  return value === null ? '' : asciiTrim(value);
}
