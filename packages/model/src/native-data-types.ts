/** Modeler 68f1535b Modeler.java 2673–2678 defines exactly these BasicTypes.
 * Numeric Length/Decimal are used at 24010 and 24106; nonnumeric Decimal=0 and
 * Boolean Length=1 at 33782–33803. DDL consumes SQLExpression, NOT BasicType (10242–10245).
 * Keep this adapter shared by individual-field and dictionary-domain export. */
export const nativeBasicTypes = [
  'SignedNumber',
  'UnsignedNumber',
  'String',
  'Date',
  'Boolean',
  'Object',
] as const;
export type NativeBasicType = (typeof nativeBasicTypes)[number];
export function isNativeBasicType(type: string): type is NativeBasicType {
  return (nativeBasicTypes as readonly string[]).includes(type);
}
const webPhysicalTypes = [
  'VARCHAR',
  'CHAR',
  'LONG VARCHAR',
  'TEXT',
  'DECIMAL',
  'NUMERIC',
  'INTEGER',
  'INT',
  'SMALLINT',
  'BIGINT',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'BOOLEAN',
];
export function isNativeConvertiblePhysicalType(type: string): boolean {
  return !isNativeBasicType(type) && webPhysicalTypes.includes(type.toUpperCase());
}
export type NativeDataType = {
  basicType: NativeBasicType;
  size: number;
  scale: number;
  /** Suggested SQL only when converting a Web physical type. Explicit domain SQL wins. */
  sqlExpression?: string;
};
/** No SQL-expression parsing or name-based type inference. Date classifies the temporal family;
 * the separate SQLExpression retains DATE/TIME/TIMESTAMP. Approximate floats, timezone-specific
 * names and binary/object serialization have no established conversion here: diagnose rather
 * than passing a foreign word through as a native BasicType. */
export function toNativeDataType(input: {
  type: string;
  size: number;
  scale: number;
}): NativeDataType {
  const { type, size, scale } = input;
  const fail = (reason: string): never => {
    throw new Error(`Native DataType conversion: ${type}(${size},${scale}): ${reason}`);
  };
  if (!Number.isInteger(size) || size < 0 || !Number.isInteger(scale) || scale < 0)
    return fail('invalid length/decimal');
  if (isNativeBasicType(type)) {
    if (!['SignedNumber', 'UnsignedNumber'].includes(type) && scale !== 0)
      return fail('native nonnumeric Decimal must be 0');
    if (type === 'Boolean' && size !== 1) return fail('native Boolean Length must be 1');
    return { basicType: type, size, scale };
  }
  const physical = type.toUpperCase();
  if (!isNativeConvertiblePhysicalType(type))
    return fail(
      'unsupported physical type; select a documented native BasicType and explicit SQLExpression',
    );
  if (['DECIMAL', 'NUMERIC'].includes(physical)) {
    if (size < 1 || scale > size)
      return fail('numeric precision must be positive and at least Decimal');
    return {
      basicType: 'SignedNumber',
      size,
      scale,
      sqlExpression: `${physical}(${size},${scale})`,
    };
  }
  if (scale !== 0) return fail('nonnumeric/integer Decimal must be 0');
  if (['INTEGER', 'INT', 'SMALLINT', 'BIGINT'].includes(physical)) {
    if (size < 1) return fail('numeric Length must be positive');
    return { basicType: 'SignedNumber', size, scale: 0, sqlExpression: physical };
  }
  if (physical === 'BOOLEAN')
    return { basicType: 'Boolean', size: 1, scale: 0, sqlExpression: 'BOOLEAN' };
  if (['DATE', 'TIME', 'TIMESTAMP'].includes(physical))
    return { basicType: 'Date', size, scale: 0, sqlExpression: physical };
  if (['VARCHAR', 'CHAR'].includes(physical) && size < 1)
    return fail('character Length must be positive');
  return {
    basicType: 'String',
    size,
    scale: 0,
    sqlExpression: ['VARCHAR', 'CHAR'].includes(physical) ? `${physical}(${size})` : physical,
  };
}
