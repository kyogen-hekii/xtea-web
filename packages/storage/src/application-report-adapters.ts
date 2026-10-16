import { optionArgument, formatReportField, isDateEditCode, isNumericEditCode } from '@xtea/model';
import { userVariantChoices } from './application-field-options';
import { renderReportGraphic } from './application-report-graphics';
import type { ReportAdapters, ReportFormatProvider } from './application-report-text';

/** Shared I08 scalar editing plus existing choice metadata, on the CURRENT connection.
 * Never re-read the field: BR/AR's final value is authoritative. */
export const formatReportData: ReportFormatProvider = (input) => {
  if (input.format && !isDateEditCode(input.format) && !isNumericEditCode(input.format))
    throw new Error('PDF編集コードが不正です: ' + input.format);
  // XF290:909–916: only KUBUN (not panel VALUES/BOOLEAN) uses a choice label.
  // Read metadata on this invocation connection; never re-read the scalar value.
  const kubun = optionArgument(input.field.attributes.TypeOptions ?? '', 'KUBUN');
  const externalText = kubun
    ? (userVariantChoices(input.db, input.document, kubun).find(
        (item) => item.value === input.value?.trim(),
      )?.label ??
      input.value ??
      '')
    : undefined;
  return formatReportField(input.field, input.value, {
    context: input.context,
    format: input.format,
    systemDateFormat: input.document.attributes.DateFormat ?? '',
    externalText,
  });
};
export const defaultReportAdapters: ReportAdapters = {
  format: formatReportData,
  graphics: renderReportGraphic,
};
