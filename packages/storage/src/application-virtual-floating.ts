import { fieldOptionDefinition, javaNumericInput, type ModelField } from '@xtea/model';
import { FieldValidationError } from './errors';

/** XFUtility:843–856 classifies these as FLOAT; XF100:3734–3770 compares
 * them as Double, not binary32. This is a transient value adapter ONLY.
 * Physical SQL/import/migration support still belongs to sqlValue. */
export const virtualFloatingField = (field: ModelField) =>
  field.virtual && ['FLOAT', 'REAL', 'DOUBLE', 'DOUBLE PRECISION'].includes(field.type);

export function virtualFloatingValue(field: ModelField, input: string): number {
  const choice = fieldOptionDefinition(field);
  if (
    input.length > 0 &&
    !input.trim() &&
    choice?.kind === 'values' &&
    choice.values.includes(input)
  )
    return 0;
  const value = input.trim();
  // XF100:3734–3740 and XFUtility:1005–1045 both pass the ORIGINAL text to
  // getStringNumber (:179–210). trim() above is only the input-validation view:
  // Java's uppercase-E parser rejects Unicode whitespace and falls back to 0,
  // unlike JS trim(). REFLECT's guest setter receives that same original text.
  const number = Number(javaNumericInput.getStringNumber(input));
  if (
    !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(value) ||
    !Number.isFinite(Number(value)) ||
    !Number.isFinite(number)
  )
    throw new FieldValidationError(field.name + ': 数値形式・範囲を確認してください。', field.id);
  return number;
}
