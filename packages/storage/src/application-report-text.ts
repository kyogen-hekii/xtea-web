import {
  fieldOptionDefinition,
  formatEditDate,
  sourceField,
  type EditCodeContext,
  type ModelDocument,
  type ModelFunction,
  type ModelField,
  type RecordValues,
  type ReportToken,
} from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';
import { sessionApi } from './application-session';
import type { ReportGraphicRenderer, ReportText } from './application-report-pdf';

/** I08 shared formatter integration boundary. Used by DataSource, Barcode and
 * DataSourceImage, including the empty/default format; value is the final BR/AR
 * component-internal string (XF290:916–919), not persistence raw or a boxed
 * script getter, and never a second independent SQL read. */
export type ReportFormatProvider = (input: {
  db: DatabaseSync;
  document: ModelDocument;
  fn: ModelFunction;
  source: string;
  field: ModelField;
  value: string | null;
  format: string;
  context: EditCodeContext;
}) => string;
export type ReportAdapters = { format?: ReportFormatProvider; graphics?: ReportGraphicRenderer };
export function reportTextResolver(
  db: DatabaseSync,
  document: ModelDocument,
  fn: ModelFunction,
  scope: RecordValues,
  colors: Record<string, string>,
  provider?: ReportFormatProvider,
) {
  const session = sessionApi(db, document);
  // One explicit instant/offset for all Date/DateTime and data edits in this invocation.
  const now = new Date();
  const context: EditCodeContext = { now: () => now, offsetMinutes: -now.getTimezoneOffset() };
  const table = document.tables.find((table) => table.id === fn.table)!;
  // XF290.getExternalStringValueOfFieldByName is shared by all three consumers.
  // Keep text-only blank padding out of image filenames and barcode payloads.
  const externalValue = (source: string, format = ''): string => {
    const resolved = sourceField(document, table, source);
    if (!resolved) return ''; // native unknown-source keyword exclusion
    const field = resolved.field;
    const value = scope[source] ?? null;
    if (provider) return provider({ db, document, fn, source, field, value, format, context });
    if (
      format ||
      !['CHAR', 'VARCHAR', 'LONGVARCHAR', 'LONG VARCHAR', 'TEXT', 'CLOB'].includes(field.type) ||
      fieldOptionDefinition(field) ||
      /(?:^|,)\s*(?:YMONTH|FYEAR|MSEQ|IMAGE|BINARY)(?:,|$)/.test(field.attributes.TypeOptions ?? '')
    )
      throw new Error(
        'PDF共有フォーマッター未接続 (I08): ' + source + (format ? ';' + format : ''),
      );
    return value ?? '';
  };
  const text = (token: ReportToken): ReportText => {
    const arg = token.args[0] ?? '';
    switch (token.kind) {
      case 'Text':
        return { text: arg };
      case 'SystemVariant':
        return { text: String(session.getSystemVariantString!(arg)) };
      // Session.getToday/getTodayTime forward the explicit empty format unchanged.
      // System DateFormat fallback belongs ONLY to DataSource DATE scalar editing.
      case 'Date':
        return { text: formatEditDate(null, arg, context) };
      case 'DateTime':
        return { text: formatEditDate(null, arg, context, true) };
      case 'DataSource':
        if (!sourceField(document, table, arg)) return { text: '' };
        return { text: externalValue(arg, token.args[1] ?? '') || ' ', color: colors[arg] };
      default:
        throw new Error('テキスト以外のPDFキーワードです: ' + token.kind);
    }
  };
  return Object.assign(text, { externalValue });
}
