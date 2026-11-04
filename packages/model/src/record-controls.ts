import {
  optionTokens,
  primaryKey,
  type ModelTable,
  type ModelField,
  type ScreenField,
  type ModelFunction,
} from './application';
import type { ScriptParameters } from './execution';
import { formatEditNumber } from './edit-codes';
import { nativeBinaryType } from './native-binary';

// These SQL types already use the shared Base64 scalar ↔ BLOB adapter, not file services.
const base64ScalarTypes = new Set([
  'CHAR FOR BIT DATA',
  'VARCHAR FOR BIT DATA',
  'LONG VARCHAR FOR BIT DATA',
]);

export function optionArgument(options: string, name: string): string | undefined {
  return optionTokens(options)
    .find((token) => token.startsWith(name + '(') && token.endsWith(')'))
    ?.slice(name.length + 1, -1);
}
export function recordFieldVisible(item: ScreenField) {
  return item.visible && !optionTokens(item.options).includes('HIDDEN');
}
/** XF200.java:553–653: main visible components, then each tab's components.
 * Rule visibility and the currently selected tab do not change the original predecessor. */
export function recordZipPredecessor(fn: ModelFunction, source: string): string | undefined {
  const fields = [
    ...fn.fields.filter((item) => !item.tab && recordFieldVisible(item)),
    ...(fn.tabs ?? []).flatMap((tab) => fn.fields.filter((item) => item.tab === tab.id)),
  ];
  const index = fields.findIndex((item) => item.source === source);
  return index > 0 ? fields[index - 1]!.source : undefined;
}
/** XF200_PrimaryTable / XF310_DetailTable: final integer compound-PK field. */
export function recordAutoDetailField(table: ModelTable): string | undefined {
  const keys = primaryKey(table),
    last = keys.at(-1);
  return table.attributes.DetailRowNumberAuto === 'T' &&
    keys.length > 1 &&
    table.fields.some(
      (field) =>
        field.id === last &&
        !field.virtual &&
        ['INTEGER', 'SMALLINT', 'BIGINT'].includes(field.type),
    )
    ? last
    : undefined;
}
/** HORIZONTAL joins the preceding visible field's row; VERTICAL starts a new row. */
export function recordFieldRows(fields: ScreenField[]): ScreenField[][] {
  const rows: ScreenField[][] = [];
  for (const item of fields.filter(recordFieldVisible)) {
    const horizontal =
      optionTokens(item.options).includes('HORIZONTAL') ||
      optionArgument(item.options, 'HORIZONTAL') !== undefined;
    if (horizontal && rows.length) rows[rows.length - 1]!.push(item);
    else rows.push([item]);
  }
  return rows;
}
/** XFUtility component dispatch, not table/field/sample identity. */
export function recordInput(field: ModelField, item: ScreenField) {
  const types = optionTokens(field.attributes.TypeOptions ?? '');
  const options = optionTokens(item.options);
  const has = (name: string) => types.includes(name);
  const component = options.includes('PROMPT_LIST')
    ? 'list'
    : optionArgument(item.options, 'PROMPT_CALL')
      ? 'prompt'
      : optionArgument(field.attributes.TypeOptions ?? '', 'VALUES') ||
          optionArgument(field.attributes.TypeOptions ?? '', 'KUBUN')
        ? 'choice'
        : optionArgument(field.attributes.TypeOptions ?? '', 'BOOLEAN') || field.type === 'BOOLEAN'
          ? 'boolean'
          : ['VARCHAR', 'LONG VARCHAR', 'LONGVARCHAR', 'CLOB'].includes(field.type)
            ? 'textarea'
            : has('URL')
              ? 'url'
              : has('IMAGE')
                ? 'image'
                : field.type === 'DATE'
                  ? 'date'
                  : has('YMONTH')
                    ? 'ymonth'
                    : has('MSEQ')
                      ? 'mseq'
                      : has('FYEAR')
                        ? 'fyear'
                        : ['BYTEA', 'BINARY', 'BLOB', 'VARBINARY', 'LONG VARBINARY'].includes(
                              field.type,
                            )
                          ? 'binary'
                          : 'text';
  const kind =
    base64ScalarTypes.has(field.type) && component !== 'list' && component !== 'prompt'
      ? 'base64'
      : component;
  const positive = (name: string, fallback: number) => {
    const value = Number(optionArgument(item.options, name));
    return Number.isInteger(value) && value > 0 ? Math.min(value, 10000) : fallback;
  };
  const knownFields = new Set([
    'HIDDEN',
    'NO_EDIT',
    'NON_EDITABLE',
    'HORIZONTAL',
    'VERTICAL',
    'CAPTION',
    'CAPTION_WIDTH',
    'CAPTION_LENGTH_VARIABLE',
    'NO_CAPTION',
    'COMMENT',
    'WIDTH',
    'ROWS',
    'ALIGNMENT',
    'PROMPT_LIST',
    'PROMPT_CALL',
    'PROMPT_CALL_TO_PUT',
    'PROMPT_CALL_TO_PUT_TO',
    'PROMPT_CALL_TO_GET',
    'PROMPT_CALL_TO_GET_TO',
  ]);
  const knownTypes = new Set([
    'VALUES',
    'KUBUN',
    'BOOLEAN',
    'URL',
    'IMAGE',
    'YMONTH',
    'MSEQ',
    'FYEAR',
    'KANJI',
    'KATAKANA',
    'ZIPNO',
    'ZIPADRS',
    'DIAL',
    'ACCEPT_MINUS',
    'NO_EDIT',
    'ZERO_SUPPRESS',
    'HH_MM',
    'PERCENT',
    'AUTO_NUMBER',
    'VIRTUAL',
  ]);
  const fieldArguments = new Set([
    'CAPTION',
    'CAPTION_WIDTH',
    'COMMENT',
    'WIDTH',
    'ROWS',
    'ALIGNMENT',
    'PROMPT_CALL',
    'PROMPT_CALL_TO_PUT',
    'PROMPT_CALL_TO_PUT_TO',
    'PROMPT_CALL_TO_GET',
    'PROMPT_CALL_TO_GET_TO',
  ]);
  const typeArguments = new Set(['VALUES', 'KUBUN', 'BOOLEAN', 'AUTO_NUMBER']);
  const invalid = (token: string, known: Set<string>, args: Set<string>, layout = false) => {
    const name = token.split('(')[0]!;
    if (!known.has(name)) return true;
    const argument = optionArgument(token, name);
    if (args.has(name) && argument === undefined) return true;
    if (
      !args.has(name) &&
      !(layout && ['HORIZONTAL', 'VERTICAL'].includes(name)) &&
      argument !== undefined
    )
      return true;
    if (['WIDTH', 'ROWS', 'CAPTION_WIDTH'].includes(name))
      return (
        !argument || !/^\d+$/.test(argument) || Number(argument) < 1 || Number(argument) > 10000
      );
    if (['HORIZONTAL', 'VERTICAL'].includes(name) && argument !== undefined)
      return !/^[+-]?\d+$/.test(argument);
    if (name === 'ALIGNMENT') return !['LEFT', 'CENTER', 'RIGHT'].includes(argument ?? '');
    return token.includes('(') && !token.endsWith(')');
  };
  const unknown = [
    ...options.filter((token) => invalid(token, knownFields, fieldArguments, true)),
    ...types.filter((token) => invalid(token, knownTypes, typeArguments)),
  ];
  const blocked =
    kind === 'binary' && !nativeBinaryType(field.type)
      ? 'このバイナリ型はまだ対応していません。'
      : kind === 'binary' && field.type !== 'BYTEA'
        ? '外部アプリによるバイナリ編集はまだ対応していません。'
        : '';
  return {
    kind,
    // XF200_PromptCallField keeps the code but displays its KUBUN description;
    // the prompt remains selectable even though direct text input is readonly.
    promptCodeText:
      kind === 'prompt' && !!optionArgument(field.attributes.TypeOptions ?? '', 'KUBUN'),
    types,
    options,
    rows: positive('ROWS', kind === 'image' ? 11 : 2),
    width: positive('WIDTH', kind === 'image' ? 400 : 0),
    captionWidth: options.includes('CAPTION_LENGTH_VARIABLE') ? 0 : positive('CAPTION_WIDTH', 0),
    horizontal:
      options.includes('HORIZONTAL') || optionArgument(item.options, 'HORIZONTAL') !== undefined,
    margin:
      Number(
        optionArgument(item.options, 'HORIZONTAL') ?? optionArgument(item.options, 'VERTICAL') ?? 0,
      ) || 0,
    comment: optionArgument(item.options, 'COMMENT') ?? '',
    alignment: optionArgument(item.options, 'ALIGNMENT'),
    unknown,
    blocked,
  };
}

/** String-only formatting: never round a decimal/long through Number. TypeOptions.NO_EDIT
 * means zero-filled numeric presentation, NOT a write protection (unlike FieldOptions.NO_EDIT). */
function formatRecordDisplayValue(field: ModelField, value: string | null): string {
  if (value == null || value === '') return value ?? '';
  const tokens = optionTokens(field.attributes.TypeOptions ?? '');
  if (
    !['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'REAL'].includes(
      field.type,
    )
  )
    return value;
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return value;
  const minus = value.startsWith('-') ? '-' : '';
  const [whole = '', fraction] = value.replace(/^-/, '').split('.');
  if (tokens.includes('NO_EDIT'))
    return minus + whole.padStart(field.size, '0') + (fraction === undefined ? '' : '.' + fraction);
  if (tokens.includes('ZERO_SUPPRESS')) return value;
  if (tokens.includes('HH_MM'))
    return minus + whole.padStart(4, '0').slice(0, -2) + ':' + whole.padStart(2, '0').slice(-2);
  return tokens.includes('PERCENT')
    ? formatEditNumber(value, 'a1', {
        kind: fraction === undefined ? 'integer' : 'decimal',
        scale: fraction?.length,
        scaleMode: 'exact-display',
      }) + '%'
    : value;
}
export type RecordDisplayPresentation = { text: string; error?: string };
/** Rendering is not validation: an invalid/oversized draft must remain editable.
 * Never let a presentation limit throw through React or replace the retained raw value. */
export function recordDisplayPresentation(
  field: ModelField,
  value: string | null,
): RecordDisplayPresentation {
  try {
    return { text: formatRecordDisplayValue(field, value) };
  } catch (error) {
    return { text: value ?? '', error: error instanceof Error ? error.message : String(error) };
  }
}
/** String-only legacy callers also retain raw drafts; UIs use recordDisplayPresentation for diagnostics. */
export function recordDisplayValue(field: ModelField, value: string | null): string {
  return recordDisplayPresentation(field, value).text;
}
/** Native dial/zip/numeric components expose their internal (unformatted) value. */
export function recordInternalValue(
  field: ModelField,
  item: ScreenField,
  value: string | null,
): string | null {
  if (value == null || value === '' || base64ScalarTypes.has(field.type)) return value;
  // XFTextArea and other specialized components do not use XFTextField's conversion.
  const kind = recordInput(field, item).kind;
  if (kind !== 'text' && kind !== 'prompt') return value;
  const tokens = optionTokens(field.attributes.TypeOptions ?? '');
  if (tokens.includes('ZIPNO')) {
    const digits = value
      .replace(/[^0-9]/g, '')
      .padEnd(7, '0')
      .slice(0, 7);
    return digits.slice(0, 3) + '-' + digits.slice(3);
  }
  if (tokens.includes('DIAL')) return value.replace(/[^0-9.-]/g, '');
  if (
    ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'REAL'].includes(
      field.type,
    )
  ) {
    let text = value.replace(/[,%:]/g, '');
    if (tokens.includes('NO_EDIT') || tokens.includes('HH_MM'))
      text = text.replace(/^(-?)0+(?=\d)/, '$1');
    return text;
  }
  return value;
}
/** ACCEPT_MINUS constrains interactive text edits, not retained or rule-owned stored values. */
export function recordInputError(
  field: ModelField,
  item: ScreenField,
  value: string | null,
): string | undefined {
  const kind = recordInput(field, item).kind;
  const tokens = optionTokens(field.attributes.TypeOptions ?? '');
  if (
    (kind === 'text' || kind === 'prompt') &&
    field.attributes.TypeOptions !== undefined &&
    ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC', 'FLOAT', 'DOUBLE', 'REAL'].includes(
      field.type,
    ) &&
    value?.startsWith('-') &&
    !tokens.includes('ACCEPT_MINUS')
  )
    return '負数の入力にはACCEPT_MINUSを指定してください。';
  return undefined;
}
export function recordScalarError(
  field: ModelField,
  item: ScreenField,
  value: string | null,
): string | undefined {
  if (value == null || value === '') return undefined;
  const kind = recordInput(field, item).kind;
  if (kind === 'ymonth' && !/^\d{4}(?:0[1-9]|1[0-2])$/.test(value))
    return '年月はYYYYMMで指定してください。';
  if (kind === 'fyear' && !/^\d{4}$/.test(value)) return '年度は4桁で指定してください。';
  if (kind === 'mseq' && !/^(?:[0-9]|1[0-2])$/.test(value))
    return '月度は0から12で指定してください。';
  return undefined;
}
export function recordTabs(fn: ModelFunction, parameters: ScriptParameters) {
  const tabs = fn.tabs ?? [];
  const disabled = new Set<number>();
  if (parameters.DISABLED_TAB_LIST != null)
    for (const value of String(parameters.DISABLED_TAB_LIST).split(',').filter(Boolean)) {
      if (!/^\d+$/.test(value) || Number(value) >= tabs.length)
        throw new Error('DISABLED_TAB_LISTのタブ番号が範囲外です: ' + value);
      disabled.add(Number(value));
    }
  const offered = tabs.map((tab, index) => ({
    id: tab.id,
    caption: tab.caption,
    enabled: !disabled.has(index),
  }));
  let selected = offered.find((tab) => tab.enabled)?.id ?? '';
  if (parameters.FOCUS_TAB != null) {
    const value = String(parameters.FOCUS_TAB);
    if (!/^\d+$/.test(value) || Number(value) >= tabs.length)
      throw new Error('FOCUS_TABのタブ番号が範囲外です: ' + value);
    if (offered[Number(value)]?.enabled) selected = offered[Number(value)]!.id;
  }
  return { tabs: offered, tab: selected };
}
