import { optionTokens, type ModelField } from './application';

export type FilterOperand =
  | 'EQ'
  | 'NE'
  | 'GE'
  | 'GT'
  | 'LE'
  | 'LT'
  | 'SCAN'
  | 'GENERIC'
  | 'REFLECT';

/** Pinned XF100:3005–3173 / XF300:5527–5695: REFLECT wins; defaults are
 * applied in this fixed order, not the order of tokens in imported XML. */
export function filterOperand(options: string): FilterOperand {
  const tokens = optionTokens(options);
  if (tokens.includes('REFLECT')) return 'REFLECT';
  let result: FilterOperand = 'EQ';
  for (const operand of ['NE', 'GE', 'GT', 'LE', 'LT', 'SCAN', 'GENERIC'] as const)
    if (tokens.includes(operand)) result = operand;
  return result;
}

export const temporalFilterField = (field: ModelField) =>
  ['DATE', 'TIME', 'TIMESTAMP', 'DATETIME'].includes(field.type);
export const numericFilterField = (field: ModelField) =>
  [
    'SMALLINT',
    'INTEGER',
    'BIGINT',
    'DECIMAL',
    'NUMERIC',
    'FLOAT',
    'DOUBLE',
    'REAL',
    'DOUBLE PRECISION',
  ].includes(field.type);

/** Validate only operand semantics here; defaults/history and candidates have separate owners. */
export function filterOperandProblem(field: ModelField, options: string): string | undefined {
  const operand = filterOperand(options);
  if (
    (operand === 'SCAN' && temporalFilterField(field)) ||
    (['SCAN', 'GENERIC'].includes(operand) && numericFilterField(field))
  )
    return 'この型では検索演算子を使用できません: ' + field.id + ' / ' + operand;
  return undefined;
}
