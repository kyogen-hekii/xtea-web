import {
  fieldOptionDefinition,
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ModelField,
  type RecordValues,
  type ReportToken,
} from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';
import { sessionApi } from './application-session';
import type { ReportGraphicRenderer, ReportText } from './application-report-pdf';

/** I08 shared formatter integration boundary. No report-local EditCodes implementation.
 * Called for every DataSource token, including the empty/default format; value is
 * the final BR/AR field value, not a second independent SQL read. */
export type ReportFormatProvider = (input: {
  db: DatabaseSync;
  document: ModelDocument;
  fn: ModelFunction;
  source: string;
  field: ModelField;
  value: string | null;
  format: string;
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
  const table = document.tables.find((table) => table.id === fn.table)!;
  return (token: ReportToken): ReportText => {
    const arg = token.args[0] ?? '';
    switch (token.kind) {
      case 'Text':
        return { text: arg };
      case 'SystemVariant':
        return { text: String(session.getSystemVariantString!(arg)) };
      case 'Date':
        return { text: String(session.getToday!(arg)) };
      case 'DateTime':
        return { text: String(session.getTodayTime!(arg)) };
      case 'DataSource': {
        const resolved = sourceField(document, table, arg);
        if (!resolved) throw new Error('PDFのデータソースがありません: ' + arg);
        const field = resolved.field;
        const value = scope[arg] ?? null;
        const format = token.args[1] ?? '';
        let text: string;
        if (provider) text = provider({ db, document, fn, source: arg, field, value, format });
        else {
          if (
            format ||
            !['CHAR', 'VARCHAR', 'LONGVARCHAR', 'LONG VARCHAR', 'TEXT', 'CLOB'].includes(
              field.type,
            ) ||
            fieldOptionDefinition(field) ||
            /(?:^|,)\s*(?:YMONTH|FYEAR|MSEQ|IMAGE|BINARY)(?:,|$)/.test(
              field.attributes.TypeOptions ?? '',
            )
          )
            throw new Error(
              'PDF共有フォーマッター未接続 (I08): ' + arg + (format ? ';' + format : ''),
            );
          text = value ?? '';
        }
        return { text: text || ' ', color: colors[arg] };
      }
      default:
        throw new Error('テキスト以外のPDFキーワードです: ' + token.kind);
    }
  };
}
