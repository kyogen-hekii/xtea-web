import { primaryKey, sourceField, type ModelDocument, type ModelFunction } from './application';
import { optionTokens } from './application';
import { optionArgument } from './record-controls';
import { reportDefinition } from './report-definition';

const numeric = new Set([
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'FLOAT',
  'DOUBLE',
  'DOUBLE PRECISION',
]);
/** XF390.java:349–397,2556–2800,2870–3016; Function390 help: table/column definitions.
 * Canonical arrays win over imported attribute snapshots, including explicit deletions. */
export function headerDetailReportDefinition(document: ModelDocument, fn: ModelFunction) {
  const definition = reportDefinition(document, fn);
  if (!fn.details.length || fn.details.length > 10)
    throw new Error(
      'XF390の表ブロックは1〜10個です。旧単一表形式はDetailへ変換してください (R24)。',
    );
  if (fn.columns.length) throw new Error('XF390の旧ルートColumnはDetailへ変換してください (R24)。');
  const header = document.tables.find((t) => t.id === fn.table)!;
  const ids = new Set<string>();
  const blocks = fn.details.map((detail) => {
    if (ids.has(detail.id)) throw new Error('PDF表ブロックIDが重複しています: ' + detail.id);
    ids.add(detail.id);
    const table = document.tables.find((t) => t.id === detail.table);
    if (!table) throw new Error('PDF明細テーブルがありません: ' + detail.table);
    if (table.attributes.DB || table.attributes.ActiveWhere || table.attributes.RangeKey)
      throw new Error('PDF明細の外部DB・ActiveWhere・範囲キーは未対応です: ' + table.id);
    if (detail.filters.length || detail.buttons.length)
      throw new Error('PDF明細にFilter/Buttonは定義できません。');
    const headerFields = detail.headerFields.length ? detail.headerFields : primaryKey(header);
    const keyFields = detail.keyFields.length ? detail.keyFields : primaryKey(table);
    if (
      !headerFields.length ||
      keyFields.length < headerFields.length ||
      new Set(headerFields).size !== headerFields.length ||
      new Set(keyFields).size !== keyFields.length ||
      headerFields.some((id) => !header.fields.some((f) => f.id === id && !f.virtual)) ||
      keyFields.some((id) => !table.fields.some((f) => f.id === id && !f.virtual))
    )
      throw new Error('PDF見出し・明細キー対応が不正です: ' + detail.id);
    const a = detail.attributes;
    const size = (key: string, fallback: number) => {
      const value = Number(a[key] || fallback);
      if (!Number.isFinite(value) || value < 8 || value > 40)
        throw new Error('PDF文字サイズは8〜40です: ' + key);
      return value;
    };
    const style = (key: string) => {
      const value = a[key] || 'NORMAL';
      if (!['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'].includes(value))
        throw new Error('PDF字体が不正です: ' + key);
      return value;
    };
    const rowNoWidth = Number(a.RowNoWidth || 0);
    if (!Number.isFinite(rowNoWidth) || rowNoWidth < 0) throw new Error('PDF行番号幅が不正です。');
    const columns = detail.columns
      .filter((c) => c.visible && !optionTokens(c.options).includes('HIDDEN'))
      .map((column) => {
        const resolved = sourceField(document, table, column.source);
        if (!resolved) throw new Error('PDF明細データソースがありません: ' + column.source);
        const width = Number(column.attributes?.Width || 20);
        if (!Number.isFinite(width) || width <= 0)
          throw new Error('PDFカラム幅は正数です: ' + column.source);
        const alignment = column.attributes?.Alignment || 'CENTER';
        if (!['LEFT', 'CENTER', 'RIGHT'].includes(alignment))
          throw new Error('PDFカラム配置が不正です: ' + column.source);
        const tokens = optionTokens(column.options);
        const supported = new Set(['CAPTION', 'EDIT_CODE', 'BARCODE_TYPE', 'WITH_TOTAL', 'HIDDEN']);
        for (const token of tokens) {
          const key = token.split('(')[0]!;
          if (!supported.has(key)) throw new Error('PDFカラムオプションは未対応です: ' + token);
        }
        const barcode = optionArgument(column.options, 'BARCODE_TYPE') || '';
        if (barcode && !['EAN8', 'EAN13', '39', '128', 'NW7', 'PDF417'].includes(barcode))
          throw new Error('PDFバーコード種類が不正です: ' + barcode);
        const total = tokens.includes('WITH_TOTAL');
        if (total && !numeric.has(resolved.field.type))
          throw new Error('PDF合計は数値カラムに指定してください: ' + column.source);
        return {
          ...column,
          // sourceField accepts unqualified primary fields; every downstream report
          // dependency, value lookup and summary uses the same qualified namespace.
          source:
            (resolved.reference
              ? resolved.reference.alias || resolved.reference.target
              : table.id) +
            '.' +
            resolved.field.id,
          field: resolved.field,
          width,
          alignment,
          total,
          barcode,
          image: optionTokens(resolved.field.attributes.TypeOptions || '').includes('IMAGE'),
          format: optionArgument(column.options, 'EDIT_CODE') || '',
          // Import already projects CAPTION into caption. Its retained option is
          // provenance, not an override for a subsequent canonical edit/removal.
          caption:
            column.caption ||
            resolved.field.attributes.ColumnName ||
            resolved.field.name ||
            resolved.field.id,
        };
      });
    if (!columns.length) throw new Error('PDF表ブロックの表示カラムがありません: ' + detail.id);
    const order = (a.OrderBy || keyFields.map((k) => table.id + '.' + k).join(';'))
      .split(';')
      .map((value) => {
        const match = /^([^()]+?)(?:\(([AD])\))?$/.exec(value.trim());
        const source = match?.[1]?.includes('.') ? match[1] : table.id + '.' + (match?.[1] || '');
        if (!match || !sourceField(document, table, source))
          throw new Error('PDF明細一覧順が不正です: ' + value);
        return { source, descending: match[2] === 'D' };
      });
    return {
      detail,
      table,
      headerFields,
      keyFields,
      columns,
      order,
      rowNoWidth,
      caption: detail.name,
      fontId: a.FontID || '',
      fontSize: size('FontSize', 12),
      style: style('FontStyle'),
      captionSize: size('CaptionFontSize', 12),
      captionStyle: style('CaptionFontStyle'),
    };
  });
  return { definition, blocks };
}
export type HeaderDetailReportBlock = ReturnType<
  typeof headerDetailReportDefinition
>['blocks'][number];
