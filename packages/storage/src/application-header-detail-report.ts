import type { DatabaseSync } from 'node:sqlite';
import type {
  AppRecord,
  HeaderDetailReportBlock,
  ModelDocument,
  ModelFunction,
  RecordValues,
  ReportDefinition,
  ReportPhrase,
} from '@xtea/model';
import { sessionApi } from './application-session';
import { reportTextResolver, type ReportFormatProvider } from './application-report-text';
import type { ReportCellInput, ReportTableInput } from './application-report-pdf';

/** The caption is a separate paragraph in XF390:769–779, before the table read. */
export function headerDetailReportCaption(
  block: HeaderDetailReportBlock,
): ReportCellInput | undefined {
  if (!block.caption) return;
  return {
    phrase: {
      id: block.detail.id,
      block: 'PARAGRAPH',
      style: block.captionStyle,
      alignment: 'LEFT',
      fontSize: block.captionSize,
      fontId: block.fontId,
      left: 0,
      right: 0,
      spacingAfter: 0,
      tokens: [{ kind: 'Text', args: [block.caption], raw: block.caption }],
    },
    text: () => ({ text: block.caption }),
  };
}

/** Table cells use exactly the phrase text/graphic/font adapters, not another formatter. */
export function headerDetailReportTable(
  db: DatabaseSync,
  document: ModelDocument,
  fn: ModelFunction,
  definition: ReportDefinition,
  block: HeaderDetailReportBlock,
  records: AppRecord[],
  provider?: ReportFormatProvider,
): ReportTableInput {
  const scoped = { ...fn, table: block.table.id };
  const phrase = (
    style = block.style,
    alignment = 'LEFT',
    size = block.fontSize,
  ): ReportPhrase => ({
    id: block.detail.id,
    block: 'PARAGRAPH',
    style,
    alignment,
    fontSize: size,
    fontId: block.fontId,
    left: 0,
    right: 0,
    spacingAfter: 0,
    tokens: [],
  });
  const literal = (
    value: string,
    style = block.style,
    alignment = 'LEFT',
    size = block.fontSize,
  ): ReportCellInput => ({
    phrase: {
      ...phrase(style, alignment, size),
      tokens: [{ kind: 'Text', args: [value], raw: value }],
    },
    text: () => ({ text: value }),
  });
  const widths = [
    ...(block.rowNoWidth ? [block.rowNoWidth] : []),
    ...block.columns.map((c) => c.width),
  ];
  const sumWidth = widths.reduce((a, b) => a + b, 0);
  const bodyWidth = definition.page[0] - definition.margins[0] - definition.margins[1];
  const row = (values: RecordValues, colors: Record<string, string>, index?: number) => {
    const text = reportTextResolver(db, document, scoped, values, colors, provider);
    return [
      ...(block.rowNoWidth
        ? [literal(index === undefined ? '' : String(index + 1), 'NORMAL', 'CENTER')]
        : []),
      ...block.columns.map((column): ReportCellInput => {
        const token = column.barcode
          ? { kind: 'Barcode', args: [column.source, column.barcode], raw: column.source }
          : column.image
            ? {
                kind: 'DataSourceImage',
                args: [
                  column.source,
                  '0',
                  '0',
                  String((bodyWidth * column.width) / Math.max(100, sumWidth) - 4),
                  '0',
                ],
                raw: column.source,
              }
            : { kind: 'DataSource', args: [column.source, column.format], raw: column.source };
        // Keep source values/formatting local to each column, including repeated sources with different edit codes.
        return {
          phrase: { ...phrase(block.style, column.alignment), tokens: [token] },
          text,
          values,
          fn: scoped,
          imageFallback: column.image,
          externalValue: (source) => text.externalValue(source, column.format),
        };
      }),
    ];
  };
  const rows = records.map((record, index) =>
    row(
      record.values,
      Object.fromEntries(
        Object.entries(record.fieldStates ?? {}).map(([source, state]) => [
          source,
          state.color || 'black',
        ]),
      ),
      index,
    ),
  );
  let total: ReportCellInput[] | undefined;
  if (block.columns.some((c) => c.total)) {
    const values: RecordValues = {};
    for (const column of block.columns.filter((c) => c.total)) {
      const integers = ['INTEGER', 'SMALLINT', 'BIGINT'].includes(column.field.type);
      values[column.source] = integers
        ? BigInt.asIntN(
            64,
            records.reduce((sum, record) => sum + BigInt(record.values[column.source] || '0'), 0n),
          ).toString()
        : String(
            records.reduce((sum, record) => sum + Number(record.values[column.source] || '0'), 0),
          );
      if (!integers && !Number.isFinite(Number(values[column.source])))
        throw new Error('PDF合計が数値範囲を超えています: ' + column.source);
    }
    const numeric = row(values, {});
    const first = block.columns.findIndex((c) => c.total) + (block.rowNoWidth ? 1 : 0);
    total = numeric.map((cell, index) =>
      index < first
        ? literal(index === first - 1 ? 'Total' : '', 'BOLD', 'RIGHT')
        : block.columns[index - (block.rowNoWidth ? 1 : 0)]?.total
          ? cell
          : literal(''),
    );
  }
  const caption = (value: string) =>
    value.startsWith('SESSION_ATTRIBUTE:')
      ? String(
          sessionApi(db, document).getAttribute!(value.slice('SESSION_ATTRIBUTE:'.length)) ?? '',
        )
      : value;
  return {
    widths,
    rows,
    total,
    caption: headerDetailReportCaption(block),
    headings: [
      ...(block.rowNoWidth ? [literal('No', 'BOLD', 'CENTER')] : []),
      ...block.columns.map((c) => literal(caption(c.caption), 'BOLD', c.alignment)),
    ],
  };
}
