import type { ModelDocument, ModelFunction } from './application';
import { primaryKey } from './application';
import { functionPhrases } from './function-definitions';
import { scriptIdentifiers } from './definition-diagnostics';
import { isDateEditCode } from './edit-codes';

/** iText PageSize constants used by XFUtility.getPageSize; units are PDF points. */
export const reportPageSizes: Readonly<Record<string, readonly [number, number]>> = {
  A2: [1191, 1684],
  A3: [842, 1191],
  A4: [595, 842],
  A5: [420, 595],
  A6: [297, 420],
  B2: [1417, 2004],
  B3: [1000, 1417],
  B4: [708, 1000],
  B5: [498, 708],
  B6: [354, 498],
  LETTER: [612, 792],
};
export type ReportToken = { kind: string; args: string[]; raw: string };
const keywords = new Set([
  'Text',
  'DataSource',
  'SystemVariant',
  'Date',
  'DateTime',
  'Line',
  'Rect',
  'Image',
  'DataSourceImage',
  'Barcode',
]);
/** XF290_Phrase:1404–1422 separates at '&', then each keyword consumes through its last ')'.
 * Reject malformed/unknown tokens rather than silently losing report content. */
export function reportTokens(value: string): ReportToken[] {
  if (!value) return [];
  if (!value.trimStart().startsWith('&'))
    throw new Error('句は &Text(...) 等のキーワードで指定してください。');
  return value
    .split('&')
    .slice(1)
    .map((part) => {
      const raw = '&' + part.trim();
      const match = /^&([A-Za-z]+)\(([\s\S]*)\)$/.exec(raw);
      if (!match || !keywords.has(match[1]!))
        throw new Error('未対応または不正なPDFキーワード: ' + raw);
      return {
        kind: match[1]!,
        args: match[1] === 'Text' ? [match[2]!] : match[2]!.split(';').map((arg) => arg.trim()),
        raw,
      };
    });
}
export function validateReportToken(token: ReportToken) {
  const { kind, args, raw } = token;
  const maximum = {
    Text: 1,
    DataSource: 2,
    SystemVariant: 1,
    Date: 1,
    DateTime: 1,
    Line: 4,
    Rect: 4,
    Image: 5,
    DataSourceImage: 5,
    Barcode: 2,
  }[kind];
  if (!maximum || args.length > maximum || (['Line', 'Rect'].includes(kind) && args.length !== 4))
    throw new Error('PDFキーワードの引数が不正です: ' + raw);
  if (!['Text', 'Date', 'DateTime'].includes(kind) && !args[0])
    throw new Error('PDFキーワードの名前・座標がありません: ' + raw);
  const coordinates = ['Line', 'Rect'].includes(kind)
    ? args
    : ['Image', 'DataSourceImage'].includes(kind)
      ? args.slice(1)
      : [];
  if (
    coordinates.some(
      (arg) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(arg) || !Number.isFinite(Number(arg)),
    )
  )
    throw new Error('PDFキーワードの座標が不正です: ' + raw);
  if (['Date', 'DateTime'].includes(kind) && !isDateEditCode(args[0]))
    throw new Error('PDF日付編集コードが不正です: ' + raw);
  if (
    kind === 'Barcode' &&
    args[1] &&
    !['EAN8', 'EAN13', '39', '128', 'NW7', 'PDF417'].includes(args[1])
  )
    throw new Error('PDFバーコード種類が不正です: ' + raw);
}
/** Non-destructive editor diagnostics. Runtime parsing is strict, but design-only/native
 * opaque drafts must remain copyable/exportable before they become executable. */
export function reportExpressionProblems(document: ModelDocument, fn: ModelFunction) {
  if (!['XF290', 'XF390'].includes(fn.type)) return [];
  return functionPhrases(document, fn).flatMap((phrase, index) => {
    try {
      reportTokens(phrase.attributes.Value ?? '').forEach(validateReportToken);
      return [];
    } catch (error) {
      return [{ path: `phrases[${index + 1}].Value`, message: String(error) }];
    }
  });
}
export function reportDefinition(document: ModelDocument, fn: ModelFunction) {
  const size = reportPageSizes[fn.attributes.PageSize || 'A4'];
  if (!size) throw new Error('PDF用紙サイズが不正です。');
  const direction = fn.attributes.Direction || 'NORMAL';
  if (!['NORMAL', 'LANDSCAPE'].includes(direction)) throw new Error('PDF用紙方向が不正です。');
  const page: [number, number] = direction === 'LANDSCAPE' ? [size[1], size[0]] : [...size];
  const margins = (fn.attributes.Margins || '50;50;50;50').split(';').map(Number);
  if (
    margins.length !== 4 ||
    margins.some((v) => !Number.isFinite(v) || v < 0) ||
    margins[0]! + margins[1]! >= page[0] ||
    margins[2]! + margins[3]! >= page[1]
  )
    throw new Error('PDFの左右上下マージンを確認してください。');
  const table = document.tables.find((table) => table.id === fn.table);
  if (!table) throw new Error('PDFの一次テーブルがありません。');
  const keys =
    fn.type === 'XF390'
      ? fn.headerKeys.length
        ? fn.headerKeys
        : primaryKey(table)
      : fn.attributes.KeyFields
        ? fn.attributes.KeyFields.split(';').map((key) => key.trim())
        : primaryKey(table);
  if (
    !keys.length ||
    new Set(keys).size !== keys.length ||
    keys.some((id) => !table.fields.some((f) => f.id === id && !f.virtual))
  )
    throw new Error('PDFの処理キーを確認してください。');
  const phrases = functionPhrases(document, fn).map((phrase) => {
    const a = phrase.attributes;
    if (
      !(fn.type === 'XF390' ? ['HEADER', 'PARAGRAPH', 'FOOTER'] : ['HEADER', 'PARAGRAPH']).includes(
        a.Block ?? '',
      )
    )
      throw new Error('PDF句のブロックを指定してください。');
    const alignment = a.Alignment || 'LEFT';
    if (!['LEFT', 'CENTER', 'RIGHT'].includes(alignment))
      throw new Error('PDF句の配置が不正です。');
    const style = a.FontStyle || 'NORMAL';
    if (!['NORMAL', 'BOLD', 'ITALIC', 'BOLDITALIC', 'UNDERLINE'].includes(style))
      throw new Error('PDF字体が不正です。');
    const fontSize = Number(a.FontSize || 12);
    if (!Number.isFinite(fontSize) || fontSize < 8 || fontSize > 40)
      throw new Error('PDF文字サイズは8〜40です。');
    const number = (name: string) => {
      const n = Number(a[name] || 0);
      if (!Number.isFinite(n)) throw new Error('PDF句の数値が不正です: ' + name);
      return n;
    };
    const am = number('AlignmentMargin');
    const left = am > 0 ? (alignment === 'RIGHT' ? 0 : am) : number('MarginLeft');
    const right = am > 0 ? (alignment === 'LEFT' ? 0 : am) : number('MarginRight');
    if (page[0] - margins[0]! - margins[1]! - left - right <= 0)
      throw new Error('PDF句の印字幅がありません。');
    const tokens = reportTokens(a.Value ?? '');
    for (const token of tokens) validateReportToken(token);
    return {
      id: phrase.id,
      block: a.Block,
      alignment,
      style,
      fontSize,
      fontId: a.FontID || '',
      left,
      right,
      spacingAfter: number('SpacingAfter'),
      tokens,
    };
  }); // Import already projects native Order; the editable canonical array wins thereafter.
  return {
    page,
    margins: margins as [number, number, number, number],
    keys,
    phrases,
    pageNumbers: fn.attributes.WithPageNumber === 'T',
  };
}
/** XF290:220–299: only phrase/script-used references and their key dependencies execute. */
export function reportReadTable(
  document: ModelDocument,
  fn: ModelFunction,
  definition: ReportDefinition,
) {
  const table = document.tables.find((table) => table.id === fn.table)!;
  const used = new Set(
    definition.phrases.flatMap((phrase) =>
      phrase.tokens
        .filter((token) => ['DataSource', 'DataSourceImage', 'Barcode'].includes(token.kind))
        .map((token) => token.args[0]!),
    ),
  );
  if (fn.type === 'XF390')
    for (const detail of fn.details)
      for (const field of detail.headerFields.length ? detail.headerFields : primaryKey(table))
        used.add(table.id + '.' + field);
  const scripts = [...table.scripts, ...fn.scripts]
    .filter(
      (script) =>
        script.attributes.Hold !== 'T' &&
        script.event.split(/[,;]/).some((event) => ['BR', 'AR'].includes(event.trim())),
    )
    .map((script) => scriptIdentifiers(script.text));
  for (const ref of table.references) {
    const alias = ref.alias || ref.target;
    const target = document.tables.find((table) => table.id === ref.target);
    // Script reachability is not a local field declaration. XF390:420–448,
    // 2806–2836 (and XF290:240–260,1854–1885) admits reference bindings only
    // from that reference's Fields. Undeclared direct names may resolve to
    // inherited header objects; collecting them here would incorrectly shadow
    // those objects when another declared field activates the local reference.
    for (const field of target?.fields.filter((field) => ref.displayFields.includes(field.id)) ??
      []) {
      const binding = alias + '_' + field.id;
      // Getters only look up already collected fields, never declare them.
      // Preserve every declared display field once a reference is active below.
      if (scripts.some((ids) => ids.has(binding))) used.add(alias + '.' + field.id);
    }
  }
  // XF290:163–253 collects phrase/direct bindings and processing keys. The getter
  // at :794–801 only searches those bindings; it must not materialize unrelated
  // primary fields (in particular, unused nullable numeric result-set values).
  for (const key of definition.keys) used.add(table.id + '.' + key);
  for (const field of table.fields)
    if (scripts.some((ids) => ids.has(table.id + '_' + field.id)))
      used.add(table.id + '.' + field.id);
  const enabled = new Set<string>();
  const requiredAliases = new Set<string>();
  for (const ref of [...table.references].reverse()) {
    const alias = ref.alias || ref.target;
    // XF290:279–299 activates from declared Fields, not the target keys fetched
    // by SELECT (:1542–1558,1583–1590). Canonical hidden-key completion also
    // activates prerequisites, but only for an enabled downstream reference.
    // Keep that requirement separate from phrase/script usage: a lookup-only
    // target key, or a dormant branch's dependency, must not trigger events.
    if (
      ref.displayFields.some((field) => used.has(alias + '.' + field)) ||
      requiredAliases.has(alias)
    ) {
      enabled.add(ref.id);
      for (const source of ref.fields) {
        used.add(source.includes('.') ? source : table.id + '.' + source);
        if (source.includes('.')) requiredAliases.add(source.slice(0, source.indexOf('.')));
      }
    }
  }
  // XF290:266–273 / XF390:305–311,453–459 add a BYTEA type
  // companion as a hidden *primary* field after collecting binary bindings.
  // Active reference Fields are all present, without activating new references.
  let previous = -1;
  while (previous !== used.size) {
    previous = used.size;
    for (const field of table.fields)
      if (
        field.type === 'BYTEA' &&
        used.has(table.id + '.' + field.id) &&
        field.attributes.ByteaTypeField
      )
        used.add(table.id + '.' + field.attributes.ByteaTypeField);
    for (const ref of table.references.filter((item) => enabled.has(item.id))) {
      const target = document.tables.find((item) => item.id === ref.target);
      for (const field of target?.fields ?? [])
        if (
          ref.displayFields.includes(field.id) &&
          field.type === 'BYTEA' &&
          field.attributes.ByteaTypeField
        )
          used.add(table.id + '.' + field.attributes.ByteaTypeField);
    }
  }
  return {
    ...table,
    fields: table.fields.filter((field) => used.has(table.id + '.' + field.id)),
    // XF290:279–299 adds every declared Fields entry AFTER activation. Do not
    // feed these additional fields back into the activation/dependency predicate.
    references: table.references
      .filter((ref) => enabled.has(ref.id))
      .map((ref) =>
        fn.type !== 'XF390'
          ? ref
          : {
              ...ref,
              // XF390 adds declared Fields plus explicit phrase/column/order and
              // downstream-key dependencies, not undeclared script-only bindings.
              displayFields: [
                ...new Set([
                  ...ref.displayFields,
                  ...[...used]
                    .filter((source) => source.startsWith((ref.alias || ref.target) + '.'))
                    .map((source) => source.slice(source.indexOf('.') + 1)),
                ]),
              ],
            },
      ),
  };
}
export type ReportDefinition = ReturnType<typeof reportDefinition>;
export type ReportPhrase = ReportDefinition['phrases'][number];
