import { optionTokens, type ModelField } from './application';
import { formatEditData, EditCodeError, type EditCodeContext } from './edit-codes';
import { recordDisplayValue } from './record-controls';

export type ReportFieldEditOptions = {
  context: EditCodeContext;
  /** DataSource's semicolon format override; empty date code falls back to systemDateFormat. */
  format?: string;
  systemDateFormat?: string;
  /** Resolve KUBUN / specialized external labels before calling this shared scalar adapter. */
  externalText?: string;
};
/** XF290.getExternalStringValueOfFieldByName scalar hook. Owns no data access or PDF geometry. */
export function formatReportField(
  field: ModelField,
  value: string | null,
  options: ReportFieldEditOptions,
): string {
  if (options.externalText !== undefined) return options.externalText;
  const tokens = optionTokens(field.attributes.TypeOptions ?? '');
  if (tokens.some((token) => ['YMONTH', 'FYEAR', 'MSEQ'].includes(token)))
    throw new EditCodeError(
      'code',
      'Specialized field requires resolved externalText: ' + field.id,
    );
  if (field.type === 'DATE')
    return formatEditData(
      value === null ? null : value.slice(0, 10),
      {
        type: 'date',
        code: options.format || options.systemDateFormat || '',
      },
      options.context,
    );
  const integer = ['INTEGER', 'SMALLINT', 'BIGINT'].includes(field.type);
  if (integer && tokens.some((token) => ['NO_EDIT', 'ZERO_SUPPRESS'].includes(token)))
    return recordDisplayValue(field, value);
  const decimal = ['DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'REAL'].includes(field.type);
  return formatEditData(
    value,
    {
      type: integer ? 'integer' : decimal ? 'decimal' : 'text',
      code: options.format ?? '',
      scale: field.scale,
    },
    options.context,
  );
}
