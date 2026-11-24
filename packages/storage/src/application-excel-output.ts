import {
  fieldChoiceLabel,
  formatEditDate,
  batchFields,
  optionTokens,
  recordDisplayValue,
  recordInternalValue,
  screenColumnLayout,
  screenItemLayout,
  sourceField,
  type AppPage,
  type AppRecord,
  type ExcelOutputInput,
  type ModelDocument,
  type ModelField,
  type RecordValues,
  type ScreenField,
  type ScriptDialog,
} from '@xtea/model';
import { StorageError } from './errors';
import { excelColumn, excelWorkbook, type ExcelCell, type ExcelSheet } from './excel-workbook';
import type { OutputAsset, OutputAssetResolver } from './runtime-output-assets';

export const excelMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** I08 integration hook: close over its explicit timezone/clock context; dates stay source-backed text. */
export type ExcelDateFormatter = (value: string, code: string) => string;
/** Compare decimal XML values without converting the exact input through binary64.
 * Scale, trailing zeroes and exponent spelling are representations, not value loss. */
function numericIdentity(text: string, shift = 0): string {
  const [mantissa = '', exponent = '0'] = text.toLowerCase().split('e');
  const [whole = '', fraction = ''] = mantissa.replace(/^[+-]/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  const significant = digits.replace(/0+$/, '');
  return significant
    ? (mantissa.startsWith('-') ? '-' : '') +
        significant +
        'e' +
        (Number(exponent) + shift - fraction.length + digits.length - significant.length)
    : '0';
}
/** Pure projection of the live frame; deliberately has no DB/session/file handle. */
export function applicationExcelOutput(
  document: ModelDocument,
  dialog: ScriptDialog,
  input: ExcelOutputInput,
  selectionPage?: AppPage,
  resolveImage?: OutputAssetResolver,
  formatDate: ExcelDateFormatter = (value, code) =>
    formatEditDate(value, code, {
      offsetMinutes: 0,
      now: () => {
        throw new Error('Civil Excel fields must not read the clock.');
      },
    }),
) {
  if (
    !['selection', 'record', 'header', 'aggregate', 'batch'].includes(dialog.kind) ||
    !('functionId' in dialog)
  )
    throw new StorageError('この画面ではExcel出力を利用できません。', 422);
  const fn = document.functions.find((f) => f.id === dialog.functionId);
  if (!fn || !['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].includes(fn.type))
    throw new StorageError('この機能タイプのOUTPUTは未対応です。', 422);
  const buttons = 'buttons' in dialog ? dialog.buttons : undefined;
  const button = buttons?.find((b) => b.id === input.source);
  if (!button || !button.enabled || !['OUTPUT', 'output'].includes(button.action ?? ''))
    throw new StorageError('利用できないOUTPUTボタンです。', 409);
  if (dialog.kind === 'selection' && dialog.referenceId)
    throw new StorageError('参照選択のOUTPUTは未対応です。', 422);
  const warnings = new Set<string>();
  const imageCache = new Map<string, OutputAsset>();
  let imageBytes = 0,
    imageCount = 0;
  const sheet: ExcelSheet = {
    name: fn.name,
    font: document.attributes.SystemFont || undefined,
    widths: [],
    rows: [],
    merges: [],
    heights: {},
  };
  const metadata = new Map<string, { field: ModelField; types: string[]; tokens: string[] }>();
  const record = (values: RecordValues): AppRecord => ({ key: {}, revision: '', values });
  const scoped = (table: string, values: RecordValues) =>
    Object.fromEntries(
      Object.entries(values).map(([source, value]) => [
        source.includes('.') ? source : table + '.' + source,
        value,
      ]),
    );
  const key = (values: RecordValues | undefined) =>
    JSON.stringify(Object.entries(values ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  function filterRemarks(filters: RecordValues) {
    sheet.rows.push([
      {
        value:
          '検索条件: ' +
          fn!.filters
            // Index is filter identity (duplicate sources are valid); do not renumber
            // after hiding controls. Scoped values are only an older-client fallback.
            .flatMap((item, index) =>
              screenItemLayout(document, fn!.table, item).visible
                ? [
                    `${screenItemLayout(document, fn!.table, item).caption}: ${(Object.hasOwn(filters, String(index)) ? filters[String(index)] : filters[item.source]) ?? ''}`,
                  ]
                : [],
            )
            .join('、'),
        // XF100:1784–1786 / XF110:1668–1670: the remarks cell style sets only its
        // font, so its number format stays the default General, not text (@).
        format: 'General',
      },
    ]);
  }
  function cell(
    item: ScreenField,
    tableId: string,
    row: AppRecord,
    writer: 'field' | 'column',
  ): ExcelCell {
    const cacheKey = tableId + '\0' + item.source + '\0' + item.options;
    let meta = metadata.get(cacheKey);
    if (!meta) {
      const table = document.tables.find((t) => t.id === tableId),
        field = table && sourceField(document, table, item.source)?.field;
      if (!field) throw new StorageError('Excel出力項目が見つかりません: ' + item.source, 422);
      const types = optionTokens(field.attributes.TypeOptions ?? '');
      meta = { field, types, tokens: [...types, ...optionTokens(item.options)] };
      metadata.set(cacheKey, meta);
    }
    const { field, types, tokens } = meta;
    if (
      tokens.some((t) => /^(BYTEA|BINARY)(?:\(|$)/.test(t)) ||
      /BLOB|BYTEA|BINARY/.test(field.type)
    )
      throw new StorageError('Excelのバイナリ値出力は未対応です: ' + item.source, 422);
    if (field.attributes.EditCode || tokens.some((t) => /^(EDIT_CODE|BARCODE)(?:\(|$)/.test(t)))
      throw new StorageError(
        'ExcelセルのEditCode・バーコード指定は未対応です: ' + item.source,
        422,
      );
    const numeric =
      /^(?:INTEGER|INT|SMALLINT|BIGINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC)(?:\b|\()/i.test(
        field.type,
      );
    const stored = row.values[item.source] ?? null;
    // XF100:5367–5383 hydrates SQL NULL numerics as 0/0.0 before the
    // Excel writer (:1847–1848,1877–1887) assigns numeric type/format.
    // Project only here: never replace the retained draft or stored SQL NULL.
    const value = stored === null && numeric ? '0' : stored;
    const color = row.fieldStates?.[item.source]?.color;
    // XF110_SubList:6432–6438,2584–2596 writes the DATE external value as text even
    // when empty in the COLUMN writer. BatchFields instead use internal DATE
    // conversion (:2491–2492), including its D18 clock-date case; preserve their
    // existing behavior, like the separately pending XF200 export-clock case.
    if (writer === 'column' && value === null && field.type === 'DATE' && fn!.type === 'XF110')
      return { value: '', color };
    if (value === null || value === '') return { value, color };
    if (field.type === 'DATE')
      return { value: formatDate(String(value), document.attributes.DateFormat ?? ''), color };
    if (types.includes('IMAGE')) {
      if (!resolveImage)
        throw new StorageError('Excel画像のプロジェクトファイル配送がありません。', 422);
      if (++imageCount > 1000) throw new StorageError('Excel画像は1000個以内です。', 422);
      const cacheKey = String(value),
        folder = document.attributes.ImageFileFolder ?? '';
      let asset = imageCache.get(cacheKey);
      if (!asset) {
        asset = resolveImage(cacheKey, folder);
        imageBytes += asset.bytes.length;
        if (
          !asset.bytes.length ||
          asset.bytes.length > 8 * 1024 * 1024 ||
          imageBytes > 16 * 1024 * 1024
        )
          throw new StorageError('Excel画像は各8MiB・合計16MiB以内です。', 422);
        imageCache.set(cacheKey, asset);
      }
      const bytes = asset.bytes;
      const format =
        asset.mime === 'image/png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
          ? 'png'
          : asset.mime === 'image/jpeg' && bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
            ? 'jpeg'
            : asset.mime === 'image/gif' && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
              ? 'gif'
              : asset.mime === 'image/bmp' && bytes.subarray(0, 2).toString() === 'BM'
                ? 'bmp'
                : undefined;
      if (!format)
        throw new StorageError(
          'Excel画像はPNG/JPEG/GIF/BMPのみです（画像署名も確認してください）。',
          422,
        );
      return { value: null, color, image: { bytes, format } };
    }
    const choice = row.fieldChoices?.[item.source];
    if (choice || types.some((t) => ['MSEQ', 'FYEAR'].includes(t)))
      return { value: String(fieldChoiceLabel(choice, value) ?? value), color };
    if (!numeric) return { value, color };
    // A function key does not blur the focused editor. Use its shared string-only
    // conversion without changing the draft, retained offer, or exact stored scalar.
    const raw = recordInternalValue(field, item, String(value)) ?? '';
    if (types.includes('NO_EDIT') || types.includes('HH_MM'))
      return { value: recordDisplayValue(field, raw), color, numeric: true };
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw))
      throw new StorageError('Excel出力の数値を解釈できません: ' + item.source, 422);
    // XF100:1847–1848,1877–1878 writes numeric cells via Double.parseDouble.
    // Convert only at this export boundary; retained values and DB/PDF stay exact.
    const percent = types.includes('PERCENT');
    const written = Number(raw) / (percent ? 100 : 1);
    if (!Number.isFinite(written))
      throw new StorageError(
        'Excel出力の数値が有限のdoubleの範囲を超えています: ' + item.source,
        422,
      );
    if (numericIdentity(raw, percent ? -2 : 0) !== numericIdentity(String(written)))
      warnings.add(
        'Excelの15桁精度（double）への変換で数値を丸めました。元の正確な値は変更していません。',
      );
    const scale = Math.min(field.scale, 100);
    const format = types.includes('PERCENT')
      ? '0%'
      : types.includes('ZERO_SUPPRESS')
        ? 'General'
        : '#,##0' + (scale ? '.' + '0'.repeat(scale) : '');
    return {
      value: written,
      color,
      format,
      numeric: true,
    };
  }
  const alignment = (value?: string): ExcelCell['align'] =>
    value === 'LEFT'
      ? 'left'
      : value === 'RIGHT'
        ? 'right'
        : value === 'CENTER'
          ? 'center'
          : undefined;
  function fields(
    items: ScreenField[],
    table: string,
    row: AppRecord,
    end: number,
    visible?: (item: ScreenField) => boolean,
    captions?: Record<string, string>,
  ) {
    for (const item of items) {
      const layout = screenItemLayout(document, table, item);
      if (!layout.visible || (visible && !visible(item))) continue;
      const start = sheet.rows.length + 1;
      const line: ExcelCell[] = Array.from({ length: end + 1 }, () => ({ value: null }));
      // XF110_SubList:2229–2238, XF200:1881–1890, XF300:2761+, XF310:3119+: every
      // owner's field-label style sets borders/fill/alignment/font only, so label
      // cells keep the default General number format, not text (@).
      line[0] = {
        value: layout.noCaption ? '' : captions?.[item.source] || layout.caption,
        heading: true,
        format: 'General',
      };
      line[1] = { value: null, heading: true, format: 'General' };
      line[2] = cell(item, table, row, 'field');
      line[2].align = alignment(layout.alignment);
      if (line[2].image) {
        line[2].value = row.values[item.source] ?? null;
        line[2].image.columns = end - 1;
      }
      sheet.rows.push(line);
      sheet.heights![start - 1] = Math.min(400, Math.max(20, layout.rows * 20));
      sheet.merges!.push(`A${start}:B${start}`, `C${start}:${excelColumn(end)}${start}`);
      if (!sheet.widths.length) sheet.widths = Array.from({ length: end + 1 }, () => 70);
    }
  }
  function list(
    items: ScreenField[],
    table: string,
    rows: AppRecord[],
    choices?: AppPage['fieldChoices'],
    selected?: RecordValues[],
  ) {
    // Resolve in live definition order and keep each occurrence with its width.
    // A DataSource can back several distinct columns with different presentation.
    let columns = screenColumnLayout(document, table, items).cells;
    if (input.columns) {
      if (
        input.columns.length !== columns.length ||
        new Set(input.columns).size !== columns.length ||
        input.columns.some((source) => !columns.some((c) => c.item.source === source))
      )
        throw new StorageError('表示列の構成が変わりました。', 409);
      columns = input.columns.map((source) => columns.find((c) => c.item.source === source)!);
    }
    const layouts = columns.map(({ item }) => screenItemLayout(document, table, item, true));
    const count = columns.length + 1 + Number(!!selected);
    if (
      rows.length + sheet.rows.length > 100000 ||
      count > 512 ||
      rows.length * count + sheet.rows.reduce((sum, row) => sum + row.length, 0) > 500000
    )
      throw new StorageError('Excel出力の上限（10万行・50万セル・512列）を超えています。', 422);
    sheet.widths = [42, ...(selected ? [42] : []), ...columns.map(({ width }) => width)];
    // Column-heading styles (XF100:1669/1681, XF110:1509/1521/1532 and SubList
    // :2240/:2252, XF300:2772/2784, XF310:3130/3142) set no data format: General.
    sheet.rows.push([
      { value: 'No.', heading: true, format: 'General' },
      ...(selected ? [{ value: '選択', heading: true, format: 'General' }] : []),
      ...columns.map(({ item }, i) => {
        const owner = document.tables.find((t) => t.id === table),
          field = owner && sourceField(document, owner, item.source)?.field;
        const types = optionTokens(field?.attributes.TypeOptions ?? '');
        return {
          value: layouts[i]!.caption,
          heading: true,
          format: 'General',
          numeric:
            !!field &&
            /^(INTEGER|SMALLINT|BIGINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC)$/.test(field.type) &&
            !types.some((t) => ['MSEQ', 'FYEAR'].includes(t)),
          align: alignment(layouts[i]!.alignment),
        };
      }),
    ]);
    // Sequence data cells: XF100:1761 and XF110 main-list :1635 use styleRowNumber
    // (###0); the XF110 SubList edit stage (:2370), XF300 (:2894) and XF310 (:3252)
    // use styleDataInteger (#,##0) for the same cell.
    const rowNumberFormat =
      fn!.type === 'XF100' || (fn!.type === 'XF110' && !!selected) ? '###0' : '#,##0';
    const marks = new Set(selected?.map(key));
    rows.forEach((row, i) => {
      const displayed = { ...row, fieldChoices: { ...choices, ...row.fieldChoices } };
      sheet.rows.push([
        { value: i + 1, format: rowNumberFormat },
        // XF110:1532–1549 styleHeaderSelect/styleDataSelect set no data format, so
        // the check-box marks cell is General, unlike text (@) data cells.
        ...(selected
          ? [{ value: marks.has(key(row.key)) ? 'v' : '', format: 'General' as const }]
          : []),
        ...columns.map(({ item }, i) => ({
          ...cell(item, table, displayed, 'column'),
          align: alignment(layouts[i]!.alignment),
        })),
      ]);
    });
  }
  if (dialog.kind === 'record') {
    const values = { ...dialog.values, ...input.values };
    fields(
      fn.fields,
      fn.table,
      {
        ...record(values),
        fieldChoices: dialog.choices,
        fieldStates: Object.fromEntries(
          Object.entries(dialog.controls).map(([k, v]) => [
            k,
            { ...v, invalid: !!v.invalid, valueList: null },
          ]),
        ),
      },
      8,
      (item) =>
        dialog.controls[item.source]?.visible !== false && (!item.tab || item.tab === dialog.tab),
      dialog.captions,
    );
  } else if (dialog.kind === 'header') {
    const detail = fn.details.find((d) => d.id === dialog.tab);
    if (!detail || !dialog.tabs.some((t) => t.id === detail.id && t.enabled))
      throw new StorageError('出力する明細タブがありません。', 409);
    fields(fn.fields, fn.table, dialog.header, 6);
    sheet.rows.push([]);
    list(detail.columns, detail.table, dialog.page?.records ?? [], dialog.page?.fieldChoices);
  } else if (dialog.kind === 'aggregate') {
    const snapshot = dialog.snapshot,
      draft = input.aggregate ?? dialog.input;
    if (
      draft &&
      (key(draft.key) !== key(snapshot.header.key) ||
        draft.revision !== snapshot.revision ||
        draft.definitionRevision !== snapshot.definitionRevision ||
        (snapshot.offerRevision && draft.offerRevision !== snapshot.offerRevision))
    )
      throw new StorageError('Excel出力対象の入力版が変わりました。', 409);
    const detail = fn.details.find((d) => d.id === snapshot.detailId);
    if (!detail) throw new StorageError('出力する明細がありません。', 409);
    fields(
      fn.fields.slice(0, 24),
      fn.table,
      {
        ...snapshot.header,
        values: { ...snapshot.header.values, ...(draft && scoped(fn.table, draft.header)) },
        fieldChoices: dialog.choices.header,
      },
      6,
    );
    sheet.rows.push([]);
    const rows = draft
      ? draft.rows
          .filter((r) => r.operation !== 'delete')
          .map((r) => {
            const original = snapshot.rows.find((s) => key(s.key) === key(r.key));
            const preview = r.rowId ? dialog.previews[r.rowId] : undefined;
            return {
              ...record(r.values),
              ...original,
              ...preview,
              values: {
                ...original?.values,
                ...preview?.values,
                ...scoped(detail.table, r.values),
              },
            };
          })
      : snapshot.rows;
    list(detail.columns, detail.table, rows, dialog.choices.details[detail.id]);
  } else if (dialog.kind === 'batch') {
    if (dialog.stage === 'edit' && dialog.batch) {
      fields(
        batchFields(document, fn).slice(0, 24),
        fn.attributes.BatchTable ?? '',
        {
          ...record({ ...dialog.batch.values, ...input.batchValues }),
          fieldChoices: dialog.batch.choices,
          fieldStates: dialog.batch.fieldStates,
        },
        6,
        undefined,
        dialog.batch.captions,
      );
      sheet.rows.push([]);
    }
    let rows =
      dialog.stage === 'main'
        ? (dialog.page?.records ?? [])
        : dialog.rows.slice(dialog.editOffset, dialog.editOffset + 50);
    if (dialog.stage === 'edit' && input.edits) {
      if (
        new Set(input.edits.map((e) => key(e.key))).size !== input.edits.length ||
        input.edits.some(
          (e) => !rows.some((r) => key(r.key) === key(e.key) && r.revision === e.revision),
        )
      )
        throw new StorageError('Excel出力対象の行が変わりました。', 409);
      rows = rows.map((r) => ({
        ...r,
        values: {
          ...r.values,
          ...input.edits?.find((e) => key(e.key) === key(r.key))?.values,
        },
      }));
    }
    list(
      fn.columns,
      fn.table,
      rows,
      dialog.choices,
      dialog.stage === 'main' ? dialog.selected.map((s) => s.key) : undefined,
    );
    if (dialog.stage === 'main') filterRemarks({ ...dialog.filters, ...input.values });
  } else if (dialog.kind === 'selection') {
    const page = selectionPage ?? dialog.page;
    if (!page) throw new StorageError('Excel出力の前に一覧を検索してください。', 409);
    list(fn.columns, fn.table, page.records, page.fieldChoices);
    const filters = {
      ...page.filterDefaults,
      ...(dialog.lastQuery?.filters && JSON.parse(dialog.lastQuery.filters)),
      ...dialog.filterDraft,
      ...input.values,
    };
    filterRemarks(filters);
  }
  const bytes = excelWorkbook(sheet);
  // Never reflect a path or a client-controlled filename in Content-Disposition.
  // UTF-8 roundtrip repairs lone UTF-16 surrogates before URI/header encoding.
  // Truncate code points (not surrogate halves), and avoid Windows device names.
  const stem =
    Array.from(
      Buffer.from(fn.name)
        .toString('utf8')
        // eslint-disable-next-line no-control-regex -- filename/path safety
        .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_'),
    )
      .slice(0, 100)
      .join('')
      .replace(/^[. ]+|[. ]+$/g, '') || 'Output';
  const filename =
    (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(stem) ? '_' : '') + stem + '.xlsx';
  return { bytes, filename, warnings: [...warnings] };
}
