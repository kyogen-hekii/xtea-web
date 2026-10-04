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

export type PromptCall = {
  functionId: string;
  put: { from: string; to: string }[];
  get: { from: string; to: string }[];
};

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

export function promptTarget(document: ModelDocument, call: PromptCall, allowMultiple = false) {
  const fn = document.functions.find((item) => item.id === call.functionId);
  if (!fn) throw new Error('プロンプトの呼び出し先がありません: ' + call.functionId);
  if (fn.type !== 'XF100') throw new Error('このプロンプトの機能タイプは未対応です: ' + fn.type);
  if (
    !allowMultiple &&
    (fn.attributes.DetailFunction || fn.buttons.some((button) => button.action === 'RETURN_ROWS'))
  )
    throw new Error('詳細呼び出し・複数行返信を含むプロンプトは未対応です。');
  const table = document.tables.find((item) => item.id === fn.table);
  if (!table) throw new Error('プロンプトの使用テーブルがありません。');
  const returned =
    fn.attributes.ParmType === 'COLUMNS'
      ? [...selectionColumnSources(fn, table)]
      : functionKeyFields(fn, table);
  for (const pair of call.get)
    if (!returned.includes(pair.from) && !call.put.some((put) => put.to === pair.from))
      throw new Error('呼び出し先から返信されない項目です: ' + pair.from);
  for (const pair of call.put)
    if (!fn.filters.some((filter) => filter.source === pair.to))
      throw new Error('検索条件以外への引数の受け渡しは未対応です: ' + pair.to);
  return { fn, table };
}

/** RETURN_ROWS always returns qualified columns, including implicit key/order columns. */
export function multipleSelectionReturn(
  fn: ModelFunction,
  table: ModelTable,
  records: AppRecord[],
): RecordValues {
  const sources = selectionColumnSources(fn, table);
  const returned: RecordValues = {};
  for (const source of sources) {
    let value = '';
    for (const record of records) {
      const values = record.replyValues ?? record.values;
      if (!Object.hasOwn(values, source)) throw new Error('返信する列がありません: ' + source);
      if (values[source] === null)
        throw new Error('ルールがNULLを設定した列は原版でも複数行返信できません: ' + source);
      value += (value ? '<ListSeparator>' : '') + values[source];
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

export function promptParameters(
  call: PromptCall,
  read: (source: string) => string | null | undefined,
): RecordValues {
  return Object.fromEntries(
    call.put.map(({ from, to }) => {
      const value = read(from);
      if (value === undefined) throw new Error('送信する項目がありません: ' + from);
      return [to, value];
    }),
  );
}

export function selectionReturn(
  fn: ModelFunction,
  table: ModelTable,
  record: AppRecord,
  parameters: RecordValues = {},
): RecordValues {
  const entries =
    fn.attributes.ParmType === 'COLUMNS'
      ? [...selectionColumnSources(fn, table)].map((source) => [
          source,
          (record.replyValues ?? record.values)[source] ?? null,
        ])
      : functionKeyFields(fn, table).map((key) => [
          key,
          record.selectionKeys?.[key] ??
            record.key[key] ??
            record.values[table.id + '.' + key] ??
            null,
        ]);
  return { ...parameters, ...Object.fromEntries(entries), RETURN_CODE: '00' };
}

export function promptResult(call: PromptCall, returned: ScriptParameters): RecordValues {
  if (returned.RETURN_CODE !== '00') return {};
  return Object.fromEntries(
    call.get
      .filter(({ from }) => returned[from] != null)
      .map(({ from, to }) => {
        const value = returned[from];
        if (!['string', 'number', 'boolean'].includes(typeof value))
          throw new Error('受け取る項目の値を確認してください: ' + from);
        return [to, String(value)];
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
      throw new Error('変更できないキー項目です: ' + source);
    result[key] = value;
  }
  return result;
}
