import {
  optionTokens,
  primaryKey,
  sourceField,
  type AppRecord,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
} from './application';
import type { ScriptParameters } from './execution';
import { scriptValueSchema } from './script-json';
import { javaDoubleString } from './header-controls';

export type PromptCall = {
  functionId: string;
  put: { from: string; to: string }[];
  get: { from: string; to: string }[];
};

export type XF100SelectionMode = 'single' | 'multiple' | 'detail' | 'none';

/** XF100.java:548–575,2084–2175: DetailFunction (including NONE) precedes RETURN_ROWS. */
export function xf100SelectionMode(
  fn: Pick<ModelFunction, 'attributes' | 'buttons'>,
): XF100SelectionMode {
  const detail = fn.attributes.DetailFunction ?? '';
  if (detail === 'NONE') return 'none';
  if (detail !== '') return 'detail';
  return fn.buttons.some((button) => button.action === 'RETURN_ROWS') ? 'multiple' : 'single';
}

/** XF100.returnTo (821–831) operates on the caller's map, not the child's map.
 * XF110_SubList:919–929 and XF310:1057–1066 share this prompt routing contract.
 * A field/filter prompt does not putAll(child); XF100.processRow does, before this helper. */
export function xf100ReturnTo(functionId: string, returnMap: ScriptParameters, target: unknown) {
  const route = target == null ? '' : String(target);
  const returned = { ...returnMap };
  if (route === functionId) delete returned.RETURN_TO;
  else if (route === 'MENU') returned.RETURN_TO = 'MENU';
  return { returnMap: returned, close: route !== '' && route !== functionId };
}

/** The four ordered exchange lists are independent of table/reference names. */
export function promptCall(options: string): PromptCall | undefined {
  const tokens = optionTokens(options).filter((token) => token.startsWith('PROMPT_CALL'));
  if (!tokens.length) return undefined;
  const values = new Map<string, string>();
  for (const token of tokens) {
    const match = /^(PROMPT_CALL(?:_TO_(?:PUT|PUT_TO|GET|GET_TO))?)\(([^()]*)\)$/.exec(token);
    if (!match || values.has(match[1]!))
      throw new Error('プロンプトの指定を確認してください: ' + token);
    values.set(match[1]!, match[2]!.trim());
  }
  const functionId = values.get('PROMPT_CALL');
  if (!functionId || /[;,]/.test(functionId))
    throw new Error('プロンプトの呼び出し先を指定してください。');
  function mapping(kind: 'PUT' | 'GET') {
    const list = (key: string) =>
      values
        .get(key)
        ?.split(';')
        .map((value) => value.trim()) ?? [];
    const from = list('PROMPT_CALL_TO_' + kind);
    const to = list('PROMPT_CALL_TO_' + kind + '_TO');
    if (from.length !== to.length || [...from, ...to].some((value) => !value))
      throw new Error('プロンプトの交換項目数が一致しません: ' + kind);
    if (new Set(to).size !== to.length)
      throw new Error('プロンプトの受取先が重複しています: ' + kind);
    return from.map((value, index) => ({ from: value, to: to[index]! }));
  }
  return { functionId, put: mapping('PUT'), get: mapping('GET') };
}

export function promptTarget(document: ModelDocument, call: PromptCall, _allowMultiple = false) {
  const fn = document.functions.find((item) => item.id === call.functionId);
  if (!fn) throw new Error('プロンプトの呼び出し先がありません: ' + call.functionId);
  if (fn.type !== 'XF100') throw new Error('このプロンプトの機能タイプは未対応です: ' + fn.type);
  const table = document.tables.find((item) => item.id === fn.table);
  if (!table) throw new Error('プロンプトの使用テーブルがありません。');
  const returned =
    fn.attributes.ParmType === 'COLUMNS'
      ? [...selectionColumnSources(fn, table)]
      : [
          ...functionKeyFields(fn, table),
          // RETURN_ROWS payload sources are a union even if DetailFunction takes row-mode precedence.
          ...(fn.buttons.some((button) => button.action === 'RETURN_ROWS')
            ? selectionColumnSources(fn, table)
            : []),
        ];
  for (const pair of call.get)
    if (!returned.includes(pair.from) && !call.put.some((put) => put.to === pair.from))
      throw new Error('呼び出し先から返信されない項目です: ' + pair.from);
  for (const pair of call.put)
    if (!fn.filters.some((filter) => filter.source === pair.to))
      throw new Error('検索条件以外への引数の受け渡しは未対応です: ' + pair.to);
  return { fn, table };
}

/** XF200's prompt button calls a function, not necessarily a list. Non-list return maps
 * are script-owned; values are still read only from the retained child's server result. */
export function recordPromptFunction(document: ModelDocument, call: PromptCall): ModelFunction {
  const fn = document.functions.find((item) => item.id === call.functionId);
  if (!fn) throw new Error('プロンプトの呼び出し先がありません: ' + call.functionId);
  if (fn.type === 'XF100' && !document.tables.some((table) => table.id === fn.table))
    throw new Error('プロンプトの使用テーブルがありません。');
  if (!['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(fn.type))
    throw new Error('このプロンプトの機能タイプは共通実行への接続待ちです: ' + fn.type);
  return fn;
}

/** RETURN_ROWS always returns qualified columns, including implicit key/order columns. */
export function multipleSelectionReturn(
  fn: ModelFunction,
  table: ModelTable,
  records: AppRecord[],
  document?: ModelDocument,
): RecordValues {
  const sources = selectionColumnSources(fn, table);
  const returned: RecordValues = Object.create(null);
  for (const source of sources) {
    let value = '';
    for (const record of records) {
      const values = record.replyValues ?? record.values;
      if (!Object.hasOwn(values, source)) throw new Error('返信する列がありません: ' + source);
      if (values[source] === null)
        throw new Error('ルールがNULLを設定した列は原版でも複数行返信できません: ' + source);
      const column = xf100ReturnColumn(
        sourceType(document, table, source),
        values[source] ?? null,
        record.replyReadNulls?.includes(source) ?? false,
      );
      value +=
        (value ? '<ListSeparator>' : '') +
        (typeof column === 'number'
          ? javaDoubleStringIfFloat(sourceType(document, table, source), column)
          : typeof column === 'object' && column !== null
            ? column.$xteaLong
            : column);
    }
    returned[source] = value;
  }
  return { ...returned, RETURN_CODE: '10' };
}

function selectionColumnSources(fn: ModelFunction, table: ModelTable) {
  return new Set([
    ...fn.columns.map((column) => column.source),
    ...functionKeyFields(fn, table).map((key) => table.id + '.' + key),
    ...(fn.attributes.OrderBy ?? '')
      .split(';')
      .filter(Boolean)
      .map((entry) => {
        const source = entry.trim().replace(/(?:\([AD]\)|\s+(?:ASC|DESC))$/, '');
        return source.includes('.') ? source : table.id + '.' + source;
      }),
  ]);
}

/** Original NULL button supplies basic-type sentinels and leaves RETURN_CODE unchanged. */
export function nullSelectionReturn(
  document: ModelDocument,
  fn: ModelFunction,
  table: ModelTable,
): ScriptParameters {
  const sources =
    fn.attributes.ParmType === 'COLUMNS'
      ? [...selectionColumnSources(fn, table)]
      : functionKeyFields(fn, table);
  return Object.fromEntries(
    sources.map((source) => {
      const field = sourceField(document, table, source)?.field;
      if (!field) throw new Error('返信する列がありません: ' + source);
      const numeric = [
        'INTEGER',
        'SMALLINT',
        'BIGINT',
        'DOUBLE',
        'DECIMAL',
        'FLOAT',
        'DOUBLE PRECISION',
        'NUMERIC',
        'REAL',
      ].includes(field.type);
      const binary = ['BINARY', 'VARBINARY', 'BLOB', 'CLOB', 'BYTEA'].includes(field.type);
      return [source, numeric ? 0 : binary ? null : ''];
    }),
  );
}

export function functionKeyFields(fn: Pick<ModelFunction, 'attributes'>, table: ModelTable) {
  return fn.attributes.KeyFields
    ? fn.attributes.KeyFields.split(';')
        .map((field) => field.trim())
        .filter(Boolean)
    : primaryKey(table);
}

/** Ordinary screen sources remain scalar. Only explicitly typed JSON candidate sources or
 * destinations opt into the same validated JSON boundary used by retained invocation maps. */
function promptTransferValue(value: unknown, structured: boolean): boolean {
  return structured
    ? scriptValueSchema.safeParse(value).success
    : ['string', 'number', 'boolean'].includes(typeof value) || isLongTransfer(value);
}

export function promptParameters(
  call: PromptCall,
  read: (source: string) => unknown,
  structuredSources?: ReadonlySet<string>,
): ScriptParameters {
  return Object.fromEntries(
    call.put.flatMap(({ from, to }) => {
      const value = read(from);
      if (value === undefined) throw new Error('送信する項目がありません: ' + from);
      // Prompt callers omit Java null, but never collapse numeric zero or empty text.
      if (value === null) return [];
      if (!promptTransferValue(value, structuredSources?.has(from) ?? false))
        throw new Error('送信する項目の値を確認してください: ' + from);
      return [[to, value]];
    }),
  );
}

/** XF100 columnMap holds boxed Long/Double (not decimal SQL text); SQL NULL numeric
 * sentinels and explicit rule-null/empty remain strings. Never rewrite the stored row. */
export function isLongTransfer(value: unknown): value is { $xteaLong: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof (value as { $xteaLong?: unknown }).$xteaLong === 'string' &&
    /^-?(?:0|[1-9]\d*)$/.test((value as { $xteaLong: string }).$xteaLong) &&
    BigInt((value as { $xteaLong: string }).$xteaLong) >= -9223372036854775808n &&
    BigInt((value as { $xteaLong: string }).$xteaLong) <= 9223372036854775807n
  );
}

export function xf100ReturnColumn(
  type: string,
  raw: string | null,
  readNull = false,
): string | number | { $xteaLong: string } | null {
  if (raw === null || raw === '') return raw;
  if (['INTEGER', 'SMALLINT', 'BIGINT'].includes(type)) {
    if (readNull) return raw;
    const number = Number(raw);
    // A JSON number loses Long identity beyond 2^53. Use a reserved, validated transfer
    // envelope at the execution boundary; the guest revives it as an exact bigint.
    return /^[-+]?\d+$/.test(raw) &&
      !Number.isSafeInteger(number) &&
      BigInt(raw) >= -9223372036854775808n &&
      BigInt(raw) <= 9223372036854775807n
      ? { $xteaLong: BigInt(raw).toString() }
      : /^[-+]?\d+$/.test(raw) && Number.isSafeInteger(number)
        ? number
        : raw;
  }
  if (['DOUBLE', 'DECIMAL', 'FLOAT', 'DOUBLE PRECISION', 'NUMERIC', 'REAL'].includes(type)) {
    if (readNull) return raw;
    const number = Number(raw);
    return Number.isFinite(number) ? number : raw;
  }
  return raw;
}

function sourceType(document: ModelDocument | undefined, table: ModelTable, source: string) {
  return document
    ? (sourceField(document, table, source)?.field.type ?? '')
    : (table.fields.find((field) => field.id === source.split('.').at(-1))?.type ?? '');
}

function javaDoubleStringIfFloat(type: string, value: number) {
  // A script wrapper need not have a source table. It still carries Double -0.
  return Object.is(value, -0) ||
    ['DOUBLE', 'DECIMAL', 'FLOAT', 'DOUBLE PRECISION', 'NUMERIC', 'REAL'].includes(type)
    ? javaDoubleString(value)
    : String(value);
}

export function selectionReturn(
  fn: ModelFunction,
  table: ModelTable,
  record: AppRecord,
  parameters: ScriptParameters = {},
  document?: ModelDocument,
): ScriptParameters {
  const entries =
    fn.attributes.ParmType === 'COLUMNS'
      ? [...selectionColumnSources(fn, table)].map((source) => [
          source,
          xf100ReturnColumn(
            sourceType(document, table, source),
            (record.replyValues ?? record.values)[source] ?? null,
            record.replyReadNulls?.includes(source) ?? false,
          ),
        ])
      : functionKeyFields(fn, table).map((key) => [
          key,
          (record.selectionKeys && Object.hasOwn(record.selectionKeys, key)
            ? record.selectionKeys[key]
            : undefined) ??
            (Object.hasOwn(record.key, key) ? record.key[key] : undefined) ??
            record.values[table.id + '.' + key] ??
            null,
        ]);
  return { ...parameters, ...Object.fromEntries(entries), RETURN_CODE: '00' };
}

/** XF100.processRow constructs a fresh row map, applies ParmAdditional, then overlays
 * the caller's parmMap (including RETURN_TO). Unlike the row reply this does not send
 * RETURN_CODE=00 to the child. StringTokenizer discards empty segments. */
export function selectionDetailParameters(
  fn: ModelFunction,
  table: ModelTable,
  record: AppRecord,
  caller: ScriptParameters,
  document?: ModelDocument,
): ScriptParameters {
  const row = selectionReturn(fn, table, record, {}, document);
  delete row.RETURN_CODE;
  const additional: ScriptParameters = Object.create(null);
  for (const token of String(fn.attributes.ParmAdditional ?? '').split(';')) {
    const parts = token.split(':').filter(Boolean);
    if (parts.length === 2) additional[parts[0]!] = parts[1]!;
  }
  return { ...row, ...additional, ...caller };
}

export function promptResult(
  call: PromptCall,
  returned: ScriptParameters,
  document?: ModelDocument,
  fn?: ModelFunction,
  accepted: '00' | 'non99' = '00',
): RecordValues {
  const mapped = promptReturnValues(call, returned, accepted);
  return Object.fromEntries(
    call.get
      .filter(({ to }) => Object.hasOwn(mapped, to))
      .map(({ from, to }) => {
        const value = mapped[to];
        const table = document?.tables.find((item) => item.id === fn?.table);
        const type = table ? sourceType(document, table, from) : '';
        return [
          to,
          isLongTransfer(value)
            ? value.$xteaLong
            : typeof value === 'number'
              ? javaDoubleStringIfFloat(type, value)
              : String(value),
        ];
      }),
  );
}

/** Raw exchange for typed dialog fields. Text screen adapters convert only at their boundary. */
export class PromptValidationError extends Error {}

export function promptReturnValues(
  call: PromptCall,
  returned: ScriptParameters,
  accepted: '00' | 'non99' = '00',
  structuredDestinations?: ReadonlySet<string>,
): ScriptParameters {
  if (accepted === 'non99' && returned.RETURN_CODE == null)
    throw new Error('プロンプトの返信コードがありません。');
  if (accepted === 'non99' ? returned.RETURN_CODE === '99' : returned.RETURN_CODE !== '00')
    return {};
  return Object.fromEntries(
    call.get
      .filter(({ from }) => Object.hasOwn(returned, from) && returned[from] != null)
      .map(({ from, to }) => {
        const value = returned[from];
        if (!promptTransferValue(value, structuredDestinations?.has(to) ?? false))
          throw new PromptValidationError('受け取る項目の値を確認してください: ' + from);
        return [to, value];
      }),
  );
}

/** Qualified reference values are display state; only local fields become write values. */
export function applyFormPrompt(
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  mapped: RecordValues,
  locked: string[],
): RecordValues {
  const result = { ...values };
  for (const [source, value] of Object.entries(mapped)) {
    const resolved = sourceField(document, table, source);
    if (!resolved) throw new Error('受け取る項目がありません: ' + source);
    const key = resolved.reference ? source : resolved.field.id;
    if (!resolved.reference && locked.includes(key) && values[key] !== value)
      throw new PromptValidationError('変更できないキー項目です: ' + source);
    result[key] = value;
  }
  return result;
}
