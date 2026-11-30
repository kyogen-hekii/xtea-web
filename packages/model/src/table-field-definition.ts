import { optionTokens, type ModelField, type ModelTable } from './application';
import { dataTypeProblem, losslessDataTypes } from './legacy-data';
import { recordInput } from './record-controls';
import { sqlCatalogTypeRefusal } from './sql-ddl';

const extendedTypes = ['TIMETZ', 'TIMESTAMPTZ', 'BYTEA', 'BINARY', 'VARBINARY'] as const;
export const applicationFieldTypes = [...losslessDataTypes, ...extendedTypes];

/** Same definition shape check in the editor, migration and value adapter. */
export function applicationTypeProblem(field: Pick<ModelField, 'type' | 'size' | 'scale'>) {
  if (
    !Number.isSafeInteger(field.size) ||
    field.size < 0 ||
    !Number.isSafeInteger(field.scale) ||
    field.scale < 0
  )
    return '桁数定義が不正です。';
  if ((extendedTypes as readonly string[]).includes(field.type)) return null;
  // O02: uncatalogued Java SQL routine types are refused visibly (D16), not as a shape error.
  const problem = dataTypeProblem(field);
  const refusal = problem ? sqlCatalogTypeRefusal(field.type) : undefined;
  return refusal ? '未対応のデータ型: ' + refusal : problem;
}

/** Explicit field-type conversion, not a SQL declaration parser. Precision and
 * nullable constraints remain the definitions' values and are rehearsed at apply. */
export function sqliteFieldTypeAlias(raw: string): string | undefined {
  switch (raw.trim().toUpperCase().replace(/\s+/g, ' ')) {
    case 'INT':
    case 'INT4':
      return 'INTEGER';
    case 'INT2':
      return 'SMALLINT';
    case 'INT8':
      return 'BIGINT';
    case 'DEC':
      return 'DECIMAL';
    case 'CHARACTER':
      return 'CHAR';
    case 'CHARACTER LARGE OBJECT':
      return 'CLOB';
    case 'CHARACTER VARYING':
    case 'CHAR VARYING':
      return 'VARCHAR';
    case 'BINARY VARYING':
      return 'VARBINARY';
    case 'BINARY LARGE OBJECT':
      return 'BLOB';
    case 'FLOAT4':
      return 'REAL';
    case 'FLOAT8':
    case 'DOUBLE PRECISION':
      return 'DOUBLE';
    default:
      return undefined;
  }
}

/** Preview explicit conversion of a portable length/precision declaration.
 * A second conflicting native Size/Decimal is not resolved by guesswork. */
export function sqliteFieldTypeConversion(field: Pick<ModelField, 'type' | 'size' | 'scale'>) {
  const alias = sqliteFieldTypeAlias(field.type);
  if (alias) return { type: alias };
  const raw = field.type.trim().toUpperCase().replace(/\s+/g, ' ');
  const declaration =
    /^([A-Z]+(?: [A-Z]+)*)\s*\(\s*(\d{1,7})(?:\s*,\s*(\d{1,3}))?\s*\)( FOR BIT DATA)?$/.exec(raw);
  if (!declaration) return;
  const source = declaration[1]!;
  // PostgreSQL reports the fixed-width CHAR family as bpchar. Only accept it
  // with an explicit length; unqualified bpchar is a different declaration.
  let type = source === 'BPCHAR' ? 'CHAR' : (sqliteFieldTypeAlias(source) ?? source);
  if (declaration[4]) {
    if (source === 'BPCHAR' || !['CHAR', 'VARCHAR'].includes(type) || declaration[3] !== undefined)
      return;
    type += declaration[4];
  } else if (source === 'NUMBER') {
    // Only the explicit bounded, nonnegative-scale Oracle decimal shape.
    if (declaration[3] === undefined || Number(declaration[2]) > 38) return;
    type = 'DECIMAL';
  }
  const decimal = type === 'DECIMAL' || type === 'NUMERIC';
  if (
    !decimal &&
    (![
      'CHAR',
      'VARCHAR',
      'CLOB',
      'BINARY',
      'VARBINARY',
      'CHAR FOR BIT DATA',
      'VARCHAR FOR BIT DATA',
    ].includes(type) ||
      declaration[3] !== undefined)
  )
    return;
  const size = Number(declaration[2]);
  const scale = Number(declaration[3] ?? 0);
  if (
    size < 1 ||
    size > 1000000 ||
    scale > 100 ||
    (decimal && scale > size) ||
    (field.size !== 0 && field.size !== size) ||
    (field.scale !== 0 && field.scale !== scale)
  )
    return;
  return { type, size, scale };
}

/** Offline JDBC DatabaseMetaData.getColumns profile. Confirm the standardized
 * type code and declaration agree; never treat COLUMN_SIZE as a byte count for
 * text or as decimal precision for approximate-number types. */
export function sqliteJdbcFieldConversion(raw: string, field: Pick<ModelField, 'size' | 'scale'>) {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const { DATA_TYPE, TYPE_NAME, COLUMN_SIZE, DECIMAL_DIGITS, ...extra } = data as Record<
    string,
    unknown
  >;
  if (
    Object.keys(extra).length ||
    typeof TYPE_NAME !== 'string' ||
    typeof COLUMN_SIZE !== 'number' ||
    !Number.isSafeInteger(COLUMN_SIZE) ||
    COLUMN_SIZE < 1 ||
    COLUMN_SIZE > 1_000_000
  )
    return;
  const name = TYPE_NAME.trim().toUpperCase().replace(/\s+/g, ' ');
  const alias = sqliteFieldTypeAlias(name) ?? name;
  let type: string;
  if (DATA_TYPE === 2 || DATA_TYPE === 3) {
    if (
      typeof DECIMAL_DIGITS !== 'number' ||
      !Number.isSafeInteger(DECIMAL_DIGITS) ||
      DECIMAL_DIGITS < 0 ||
      (alias !== (DATA_TYPE === 2 ? 'NUMERIC' : 'DECIMAL') && name !== 'NUMBER')
    )
      return;
    return sqliteFieldTypeConversion({
      ...field,
      type: `${name}(${COLUMN_SIZE},${DECIMAL_DIGITS})`,
    });
  }
  if (DECIMAL_DIGITS != null && DECIMAL_DIGITS !== 0) return;
  if (DATA_TYPE === 1 && (alias === 'CHAR' || name === 'BPCHAR')) type = `${name}(${COLUMN_SIZE})`;
  else if (DATA_TYPE === 12 && alias === 'VARCHAR') type = `VARCHAR(${COLUMN_SIZE})`;
  else if (DATA_TYPE === 2005 && alias === 'CLOB') type = `CLOB(${COLUMN_SIZE})`;
  else if (DATA_TYPE === -2 && name === 'CHAR FOR BIT DATA')
    type = `CHAR(${COLUMN_SIZE}) FOR BIT DATA`;
  else if (DATA_TYPE === -3 && name === 'VARCHAR FOR BIT DATA')
    type = `VARCHAR(${COLUMN_SIZE}) FOR BIT DATA`;
  else if (DATA_TYPE === -3 && alias === 'VARBINARY') type = `VARBINARY(${COLUMN_SIZE})`;
  else return;
  return sqliteFieldTypeConversion({ ...field, type });
}

export const tableFieldOptionFlags = [
  'VIRTUAL',
  'IMAGE',
  'URL',
  'YMONTH',
  'MSEQ',
  'FYEAR',
  'KANJI',
  'KATAKANA',
  'ZIPNO',
  'ZIPADRS',
  'DIAL',
  'ACCEPT_MINUS',
  'NO_EDIT',
  'ZERO_SUPPRESS',
  'HH_MM',
  'PERCENT',
] as const;
export const tableFieldOptionArguments = ['AUTO_NUMBER', 'KUBUN', 'VALUES', 'BOOLEAN'] as const;

export function tableFieldOptionsBalanced(value: string) {
  let depth = 0;
  for (const char of value) {
    if (char === '(') depth++;
    else if (char === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

export function fieldWithTypeOptions(field: ModelField, value: string): ModelField {
  return {
    ...field,
    virtual: tableFieldOptionsBalanced(value)
      ? optionTokens(value).includes('VIRTUAL')
      : field.virtual,
    attributes: { ...field.attributes, TypeOptions: value },
  };
}

/** Edit just the named, valid option; keep unknown or malformed tokens editable in the raw field. */
export function setTableFieldOption(field: ModelField, name: string, value: boolean | string) {
  const raw = field.attributes.TypeOptions ?? '';
  if (!tableFieldOptionsBalanced(raw)) return field;
  const tokens = optionTokens(raw);
  // Older canonical Web drafts could have virtual=true independently of TypeOptions.
  if (field.virtual && !tokens.includes('VIRTUAL')) tokens.push('VIRTUAL');
  const matches = (token: string) =>
    typeof value === 'boolean'
      ? token === name
      : token.startsWith(name + '(') && token.endsWith(')');
  const next: string[] = [];
  const token = value ? (typeof value === 'boolean' ? name : `${name}(${value})`) : '';
  let replaced = false;
  for (const current of tokens) {
    if (!matches(current)) next.push(current);
    else if (!replaced && token) {
      next.push(token);
      replaced = true;
    }
  }
  if (token && !replaced) next.push(token);
  return fieldWithTypeOptions(field, next.join(','));
}

export function byteaTypeFields(table: ModelTable, field: ModelField) {
  return table.fields.filter(
    (candidate) =>
      candidate.id !== field.id &&
      (!candidate.virtual || field.virtual) &&
      ['CHAR', 'VARCHAR', 'LONG VARCHAR', 'CLOB'].includes(candidate.type) &&
      table.fields.filter((item) => item.id === candidate.id).length === 1,
  );
}

export function byteaCompanionProblem(table: ModelTable, field: ModelField): string | undefined {
  const companion = field.attributes.ByteaTypeField;
  if (field.type !== 'BYTEA' || !companion) return undefined;
  // Missing or ambiguous imported references stay warnings (see byteaCompanionWarning).
  if (table.fields.filter((candidate) => candidate.id === companion).length !== 1) return undefined;
  if (!byteaTypeFields(table, field).some((candidate) => candidate.id === companion))
    return 'BYTEA型項目には同じテーブルの別の文字項目を指定してください: ' + companion;
  return undefined;
}

export function tableFieldOptionWarnings(table: ModelTable, field: ModelField): string[] {
  const warnings: string[] = [];
  const raw = field.attributes.TypeOptions ?? '';
  if (!tableFieldOptionsBalanced(raw))
    warnings.push('型オプションの括弧が対応していません。原文を修正してください。');
  const tokens = optionTokens(raw);
  for (const token of tokens) {
    if (
      !(tableFieldOptionFlags as readonly string[]).includes(token) &&
      !tableFieldOptionArguments.some((name) => token.startsWith(name + '(') && token.endsWith(')'))
    )
      warnings.push('未認識の型オプション（保持）: ' + token);
  }
  if (tokens.includes('IMAGE')) {
    const input = recordInput(field, { source: field.id, caption: '', options: '', visible: true });
    if (input.kind !== 'image')
      warnings.push(
        'IMAGE は単票の既定入力では使われません。型・URL・候補指定の優先順を確認してください。',
      );
  }
  const companion = field.attributes.ByteaTypeField;
  if (companion && field.type !== 'BYTEA')
    warnings.push('BYTEA型項目はBYTEA以外では参照されません: ' + companion);
  if (field.type === 'BYTEA' && companion) {
    const matches = table.fields.filter((candidate) => candidate.id === companion).length;
    if (matches > 1) warnings.push('BYTEA型項目の参照先が曖昧です: ' + companion);
    else if (matches === 0) warnings.push('BYTEA型項目が見つかりません: ' + companion);
  }
  const companionProblem = byteaCompanionProblem(table, field);
  if (companionProblem) warnings.push(companionProblem);
  return warnings;
}

export function fieldWithDefinitionDimensions(
  field: ModelField,
  dimensions: Partial<Pick<ModelField, 'type' | 'size' | 'scale' | 'nullable'>>,
): ModelField {
  const { type, size, scale, nullable } = dimensions;
  return {
    ...field,
    ...dimensions,
    attributes: {
      ...field.attributes,
      ...(type === undefined ? {} : { Type: type === 'TIMESTAMP' ? 'DATETIME' : type }),
      ...(size === undefined ? {} : { Size: String(size) }),
      ...(scale === undefined ? {} : { Decimal: String(scale) }),
      ...(nullable === undefined ? {} : { Nullable: nullable ? 'T' : 'F' }),
    },
  };
}
