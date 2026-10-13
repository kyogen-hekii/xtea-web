import { buttonDefinitions } from './button-definitions';
import { disabledButtonNumbers } from './record-buttons';
import { functionKeyFields, isLongTransfer, xf100ReturnColumn } from './prompt';
import {
  sourceField,
  optionTokens,
  type ScreenField,
  type ModelDetail,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
} from './application';
import type { HeaderDialog, ScriptParameters } from './execution';

/** XF300:869–872 parses a Java int; zero/empty reads without a block dialog. */
export function headerInitialReadCount(detail: ModelDetail): number {
  const raw = detail.attributes.InitialReadCount ?? '';
  if (raw === '') return 0;
  if (!/^\+?\d+$/.test(raw) || Number(raw) > 2147483647)
    throw new Error('InitialReadCountは0以上2147483647以下の整数で指定してください。');
  return Number(raw);
}

/** XF300_DetailColumn LINKED_CALL options. Mapping lists are positional, never inferred
 * from field names. Invalid imported/editor definitions remain visible but cannot execute. */
export function headerLinkedDefinition(column: ScreenField) {
  const tokens = optionTokens(column.options);
  for (const token of tokens) {
    if (
      token.startsWith('LINKED_CALL') &&
      !/^LINKED_CALL(?:_TO_PUT(?:_TO)?)?\([^()]*\)$/.test(token)
    )
      throw new Error('リンク列のオプションが不正です: ' + token);
  }
  const option = (name: string) => {
    const matches = tokens.filter((token) => token.startsWith(name + '('));
    if (matches.length > 1 || matches.some((token) => !token.endsWith(')')))
      throw new Error('リンク列のオプションが不正です: ' + name);
    return matches[0]?.slice(name.length + 1, -1) ?? '';
  };
  const functionId = option('LINKED_CALL');
  if (!functionId) {
    if (tokens.some((token) => token.startsWith('LINKED_CALL')))
      throw new Error('リンク列の呼出先を指定してください。');
    return undefined;
  }
  if (/[(),;\s]/.test(functionId)) throw new Error('リンク列の呼出先が不正です。');
  const from = option('LINKED_CALL_TO_PUT').split(';').filter(Boolean);
  const to = option('LINKED_CALL_TO_PUT_TO').split(';').filter(Boolean);
  if (
    from.length !== to.length ||
    from.some((key) => !/^[^.\s]+\.[^.\s]+$/.test(key)) ||
    to.some((key) => !key || /[\s();,]/.test(key))
  )
    throw new Error('リンク列の引数対応を確認してください。');
  return { functionId, mapping: from.map((source, index) => ({ source, target: to[index]! })) };
}

/** callLinkedFunction passes ONLY mapped row values, without parent parameters. The original
 * substring(index, length) intentionally includes the dot: target.ID also creates `.ID`,
 * not `ID`. Preserve this source-defined alias instead of correcting it by guesswork. */
export function headerLinkedCall(
  document: ModelDocument,
  table: ModelTable,
  detail: ModelDetail,
  column: ScreenField,
  values: RecordValues,
) {
  const link = headerLinkedDefinition(column);
  if (!link || !document.functions.some((fn) => fn.id === link.functionId))
    throw new Error('リンク列の呼出先が見つかりません。');
  const sources = headerRowSources(detail, table);
  const columns = headerRowColumns(document, table, sources, values);
  const parameters: ScriptParameters = {};
  for (const { source, target } of link.mapping) {
    if (!sources.includes(source) || !sourceField(document, table, source))
      throw new Error('リンク列から送信できない項目です: ' + source);
    parameters[target] = columns[source]!;
    const dot = target.indexOf('.');
    if (dot >= 0) parameters[target.slice(dot)] = columns[source]!;
  }
  return { functionId: link.functionId, parameters };
}

/** Web cannot open Driver local files. Only explicit http(s)/mailto navigation is offered. */
export function safeHeaderColumnUrl(value: string | null): string | undefined {
  if (
    !value ||
    value.includes('\\') ||
    [...value].some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127)
  )
    return undefined;
  try {
    const url = new URL(value);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return url.href;
    if (url.protocol === 'mailto:' && url.pathname && !/%0[ad]/i.test(value)) return url.href;
  } catch {
    /* Unsupported local paths and schemes are displayed, never navigated. */
  }
  return undefined;
}

/** XF300 consumes these arguments after each successful header read. Return maps are separate. */
export function headerRestrictions(fn: ModelFunction, parameters: ScriptParameters) {
  const disabled = disabledButtonNumbers(parameters.DISABLED_TAB_LIST);
  const disabledTabs = new Set<number>();
  for (const value of disabled) {
    if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw new Error('DISABLED_TAB_LISTは0から始まるタブ番号を指定してください。');
    const index = Number(value);
    if (index < 0 || index >= fn.details.length)
      throw new Error('DISABLED_TAB_LISTのタブ番号が範囲外です: ' + value);
    disabledTabs.add(index);
  }
  const disabledButtons = disabledButtonNumbers(parameters.DISABLED_BUTTON_LIST);
  const remaining = { ...parameters };
  if (remaining.DISABLED_TAB_LIST != null) delete remaining.DISABLED_TAB_LIST;
  if (remaining.DISABLED_BUTTON_LIST != null) delete remaining.DISABLED_BUTTON_LIST;
  return {
    tabs: fn.details.map((detail, index) => ({
      id: detail.id,
      name: detail.name || detail.table,
      enabled: !disabledTabs.has(index),
    })),
    disabledButtons,
    parameters: remaining,
  };
}

/** Original XF300_Filter: HIDDEN and NON_EDITABLE conditions never become the editable
 * filter that defers a tab's listing. NO_EDIT is the model spelling of NON_EDITABLE. */
export function headerDetailDeferred(detail: ModelDetail): boolean {
  return (
    detail.filters.some((field) => !/(?:HIDDEN|NON_EDITABLE|NO_EDIT)/.test(field.options)) &&
    detail.attributes.InitialListing !== 'T'
  );
}

/** The original lists a non-first tab on entry only while it has no rows and InitialListing is
 * set, so an InitialListing tab whose last listing found nothing lists again on every entry. */
export function headerDetailAutoList(detail: ModelDetail): boolean {
  return detail.attributes.InitialListing === 'T';
}

export function headerButtons(
  document: ModelDocument,
  fn: ModelFunction,
  tab: string,
  disabled: Set<string>,
): HeaderDialog['buttons'] {
  const index = fn.details.findIndex((detail) => detail.id === tab);
  if (index < 0) return [];
  const definitions = buttonDefinitions(document, fn, index);
  if (
    document.sourceTree &&
    disabled.size &&
    definitions.some((b) => !b.attributes && b.number === undefined && b.position === undefined)
  )
    throw new Error('元定義から明細ボタン番号を復元できません。Editorで番号を設定してください。');
  const slots = new Map<number, HeaderDialog['buttons'][number]>();
  for (const [i, button] of definitions.entries()) {
    const supported =
      ['EXIT', 'HEADER', 'ADD', 'RETURN_ROWS'].includes(button.action) ||
      /^CALL\([^()]+\)$/.test(button.action);
    const blocked = disabled.has(button.number ?? '');
    slots.set(button.position ?? i, {
      id: String(i),
      caption: button.caption || button.action,
      action: button.action,
      number: button.number,
      enabled: supported && !blocked,
      ...(!supported
        ? {
            reason:
              button.action === 'OUTPUT'
                ? 'R32: 一覧Excel出力・出力ファイル返却は未対応（共通アダプター未実装）です。'
                : 'この操作は共通実行で未対応です: ' + button.action,
          }
        : blocked
          ? { reason: '呼出元がボタン番号 ' + button.number + ' を無効にしています。' }
          : {}),
    });
  }
  return [...slots].sort(([a], [b]) => a - b).map(([, button]) => button);
}

/** Original StringTokenizer ignores empty fields and applies only name:value pairs. */
export function tokenParameters(value: string): ScriptParameters {
  const values: ScriptParameters = {};
  for (const token of value.split(';').filter(Boolean)) {
    const parts = token.split(':').filter(Boolean);
    if (parts.length === 2) values[parts[0]!] = parts[1]!;
  }
  return values;
}

/** Original StringTokenizer ignores empty fields and applies only name:value pairs. */
export function headerCallTarget(value: string, parameters: ScriptParameters, removeMode: boolean) {
  const [functionId = '', additional = ''] = value.split(',').filter(Boolean);
  // Original removes INSTANCE_MODE from the copied frame map BEFORE applying extra parms,
  // so CALL(CHILD,INSTANCE_MODE:EDIT) reaches the child with the explicit mode.
  const values = { ...parameters };
  if (removeMode) delete values.INSTANCE_MODE;
  return { functionId, parameters: { ...values, ...tokenParameters(additional) } };
}

/** XF300 detail row behavior: DetailFunction gives a child call, NONE disables selection, empty returns the row. */
export function headerRowMode(detail: ModelDetail): 'none' | 'return' | 'call' {
  const target = String(detail.attributes.DetailFunction ?? '');
  if (target === 'NONE') return 'none';
  return target ? 'call' : 'return';
}

/** A RETURN_ROWS button turns the tab into checkbox selection; checkbox needs no DetailFunction. */
export function headerRowCheckbox(detail: ModelDetail): boolean {
  return (
    headerRowMode(detail) === 'return' &&
    detail.buttons.some((button) => button.action === 'RETURN_ROWS')
  );
}

/** The original adds missing detail key fields as hidden columns, so they belong to every row map. */
export function headerRowSources(detail: ModelDetail, table: ModelTable): string[] {
  const sources = new Set(detail.columns.map((column) => column.source));
  for (const field of functionKeyFields({ attributes: detail.attributes }, table))
    sources.add(table.id + '.' + field);
  return [...sources];
}

/** Java Double.toString: plain decimal with at least one fraction digit between 1e-3 and 1e7,
 * computerized scientific notation otherwise, so boxed row values stringify like the original. */
export function javaDoubleString(value: number): string {
  if (!Number.isFinite(value))
    return Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (value === 0) return 1 / value < 0 ? '-0.0' : '0.0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e7) {
    const text = String(value);
    return text.includes('.') ? text : text + '.0';
  }
  // JavaScript only uses E-notation from 1e21 on, so normalize through toExponential().
  const [mantissa = '', exponent = ''] = value.toExponential().split('e');
  const power = Number(exponent);
  return (mantissa.includes('.') ? mantissa : mantissa + '.0') + 'E' + power;
}

/** Original detail columns hold boxed Long/Double for numeric fields and trimmed strings otherwise.
 * NULL numerics become the strings "0"/"0.0". Floating point values are boxed through
 * Double.parseDouble on both sides, so JS Number() reproduces the exact original value.
 * Share the validated Long transfer with other execution paths: beyond 2^53 the guest
 * revives a LongBox with exact text/Map identity and source-compatible Number arithmetic. */
export function headerRowColumnValue(
  fieldType: string,
  value: string | null,
): string | number | { $xteaLong: string } {
  if (fieldType === 'INTEGER' || fieldType === 'SMALLINT' || fieldType === 'BIGINT') {
    if (value == null || value === '') return '0';
    return xf100ReturnColumn(fieldType, value) ?? '0';
  }
  if (['DOUBLE', 'DECIMAL', 'FLOAT', 'NUMERIC', 'REAL'].includes(fieldType)) {
    if (value == null || value === '') return '0.0';
    const number = Number(value);
    return Number.isFinite(number) ? number : value;
  }
  if (['CHAR', 'TEXT', 'VARCHAR'].includes(fieldType))
    return value == null ? '' : String(value).trim();
  return value == null ? '' : String(value);
}

/** jTextField text: a NULL column is returned as an empty string for STRING fields. */
export function headerRowColumns(
  document: ModelDocument,
  table: ModelTable,
  sources: string[],
  values: RecordValues,
): ScriptParameters {
  return Object.fromEntries(
    sources.map((source) => [
      source,
      headerRowColumnValue(
        sourceField(document, table, source)?.field.type ?? '',
        values[source] ?? null,
      ),
    ]),
  );
}

/** Qualified header field values; the original returns only non-empty ones for row returns. */
export function headerFieldEntries(
  fn: ModelFunction,
  values: RecordValues,
): [source: string, value: string][] {
  return fn.fields.map((field) => [
    field.source,
    values[field.source] == null ? '' : String(values[field.source]),
  ]);
}

/** processRow without DetailFunction: header fields, then the whole row map, with code 00. */
export function headerRowReturn(
  fn: ModelFunction,
  detailTableId: string,
  headerValues: RecordValues,
  columns: ScriptParameters,
): ScriptParameters {
  const returned: ScriptParameters = {};
  if (detailTableId !== fn.table)
    for (const [source, value] of headerFieldEntries(fn, headerValues))
      if (value !== '') returned[source] = value;
  return { ...returned, ...columns, RETURN_CODE: '00' };
}

/** RETURN_ROWS: every column starts empty, selected rows join with <ListSeparator>, code 10.
 * Rows are raw record values; numeric columns stringify like the boxed original values. */
export function headerRowsReturn(
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  detailTableId: string,
  headerValues: RecordValues,
  sources: string[],
  rows: RecordValues[],
): ScriptParameters {
  const returned: ScriptParameters = {};
  if (detailTableId !== fn.table)
    for (const [source, value] of headerFieldEntries(fn, headerValues))
      if (value !== '') returned[source] = value;
  for (const source of sources) returned[source] = '';
  for (const row of rows)
    for (const source of sources) {
      const type = sourceField(document, table, source)?.field.type ?? '';
      const value = headerRowColumnValue(type, row[source] ?? null);
      // Long columns stringify plainly; Double columns keep the E-notation fraction rules.
      const float = ['DOUBLE', 'DECIMAL', 'FLOAT', 'NUMERIC', 'REAL'].includes(type);
      const text =
        typeof value === 'number'
          ? float
            ? javaDoubleString(value)
            : String(value)
          : isLongTransfer(value)
            ? value.$xteaLong
            : String(value);
      const current = String(returned[source] ?? '');
      returned[source] = current ? current + '<ListSeparator>' + text : text;
    }
  return { ...returned, RETURN_CODE: '10' };
}

/** 明細選択時: KEYS passes row keys over a copy of the frame parameters; COLUMNS passes row columns
 * plus header fields (row values win). Both add the ParmAdditional name:value pairs afterwards. */
export function headerRowCall(
  detail: ModelDetail,
  document: ModelDocument,
  table: ModelTable,
  row: { key: RecordValues; values: RecordValues },
  fn: ModelFunction,
  frameParameters: ScriptParameters,
  headerValues: RecordValues,
): { functionId: string; parameters: ScriptParameters } {
  const functionId = String(detail.attributes.DetailFunction ?? '').split(',')[0]!;
  let parameters: ScriptParameters;
  if (String(detail.attributes.ParmType ?? '') === 'COLUMNS') {
    parameters = headerRowColumns(document, table, headerRowSources(detail, table), row.values);
    if (table.id !== fn.table)
      // Original checks and adds with getDataSourceID(): table alias and field joined by an underscore.
      for (const [source, value] of headerFieldEntries(fn, headerValues)) {
        const key = source.replace('.', '_');
        if (!Object.hasOwn(parameters, key)) parameters[key] = value;
      }
  } else {
    const keys = functionKeyFields({ attributes: detail.attributes }, table);
    parameters = {
      ...frameParameters,
      ...Object.fromEntries(
        keys.map((key) => {
          const value = row.values[table.id + '.' + key] ?? row.key[key] ?? '';
          const type = table.fields.find((field) => field.id === key)?.type ?? '';
          return [key, headerRowColumnValue(type, value)];
        }),
      ),
    };
  }
  return {
    functionId,
    parameters: {
      ...parameters,
      ...tokenParameters(String(detail.attributes.ParmAdditional ?? '')),
    },
  };
}
