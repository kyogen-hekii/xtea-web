import {
  sourceField,
  primaryKey,
  type ModelDocument,
  type ModelFunction,
  type ModelButton,
  type RecordValues,
  type AggregateWrite,
  type AppRecord,
  type AppPage,
} from './application';
import type { ExecutionState, ScriptParameters, HeaderDialog } from './execution';
import { definitionButtonKeys } from './function-keys';
import { filterOperandProblem } from './filter-operands';
import { isLongTransfer } from './prompt';

export type AddRowList = NonNullable<ModelFunction['addRowList']>;

/** Web candidate actions use the common seven final Position slots and exact F2–F12
 * Number aliases (XF100.java:930–975). Implicit actions stay unnumbered; an explicitly
 * shadowed action is not resurrected as a fallback. No records or runtime state needed. */
export function additionListControls(buttons: ModelButton[]) {
  const definitions = buttons.map((button, index) => ({
    ...button,
    position: button.position ?? index,
  }));
  const valid = (button: ModelButton) =>
    button.position !== undefined && button.position >= 0 && button.position <= 6;
  const slots = new Map<number, HeaderDialog['buttons'][number] & { position?: number }>();
  for (const [index, button] of definitions.entries()) {
    if (!valid(button)) continue;
    const reason = ['ADD_SELECTED', 'EXIT'].includes(button.action)
      ? ''
      : '未対応の候補操作です: ' + button.action;
    slots.set(button.position, {
      id: String(index),
      caption: button.caption || button.action,
      action: button.action,
      number: button.number,
      position: button.position,
      enabled: !reason,
      ...(reason ? { reason } : {}),
    });
  }
  const actions = [...slots].sort(([a], [b]) => a - b).map(([, button]) => button);
  if (!buttons.some((button) => button.action === 'EXIT'))
    actions.unshift({ id: 'cancel', caption: '追加を取り消す', action: 'EXIT', enabled: true });
  if (!buttons.some((button) => button.action === 'ADD_SELECTED'))
    actions.push({
      id: 'select',
      caption: '選択した行を追加',
      action: 'ADD_SELECTED',
      enabled: true,
    });
  return { buttons: actions, keys: definitionButtonKeys(definitions, '', valid) };
}

export type AggregateAdditionDraft = Pick<AggregateWrite, 'header' | 'rows'>;
export type AggregateAddedRow = {
  rowId: string;
  version: number;
  values: RecordValues;
  offer: AppRecord;
};
export type AggregateAdditionState = {
  draft?: AggregateAdditionDraft;
  offerId?: string;
  candidates?: AppRecord[];
  page?: AppPage;
  added?: AggregateAddedRow[];
  headerOffer?: AppRecord;
  /** Current reflected existing-row cells and staged-row previews, not write values. */
  detailOffers?: AppRecord[];
  previews?: Record<string, AppRecord>;
  /** Candidate search text and filter values last accepted by the owner. */
  candidateSearch?: string;
  filterDraft?: RecordValues;
  /** A prompt's native returnTo closes its owning screen before GET mapping. */
  returnTo?: string;
  child?: ExecutionState;
};

/** Native XF310.java 2285-2385: action contains four ordered semicolon mapping lists. */
export function callToAdd(action: string) {
  const terms = [...action.matchAll(/([A-Z_]+)\(([^()]*)\)/g)];
  if (
    !terms.length ||
    terms[0]![1] !== 'CALL_TO_ADD' ||
    !terms[0]![2]?.trim() ||
    action.replace(/([A-Z_]+)\(([^()]*)\)/g, '').replace(/[\s,;]/g, '')
  )
    throw new Error('CALL_TO_ADD の形式を確認してください。');
  const names = new Set<string>();
  for (const term of terms) {
    if (
      !['CALL_TO_ADD', 'PUT_FROM', 'PUT_TO', 'GET_FROM', 'GET_TO'].includes(term[1]!) ||
      names.has(term[1]!)
    )
      throw new Error('行追加の交換指定が不正です。');
    names.add(term[1]!);
  }
  const list = (name: string) =>
    (terms.find((term) => term[1] === name)?.[2] ?? '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
  const pairs = (from: string, to: string) => {
    const a = list(from),
      b = list(to);
    if (a.length !== b.length || new Set(b).size !== b.length)
      throw new Error('行追加の交換項目数・対応先を確認してください。');
    return a.map((source, index) => ({ from: source, to: b[index]! }));
  };
  const functionId = terms[0]![2]!.trim();
  if (/[\s;,]/.test(functionId)) throw new Error('行追加の呼び出し先を確認してください。');
  const get = pairs('GET_FROM', 'GET_TO');
  return { functionId, put: pairs('PUT_FROM', 'PUT_TO'), get };
}

/** Literal delimiters, equal vector lengths, scalar broadcast; never Java StringTokenizer's character-set split. */
export function externalAdditionRows(
  action: string,
  returned: ScriptParameters,
  caller: string,
): RecordValues[] {
  const call = callToAdd(action);
  if (returned.RETURN_TO != null && returned.RETURN_TO !== '' && returned.RETURN_TO !== caller)
    throw new Error('行追加の戻り先が異なります。');
  // XF310 dereferences RETURN_CODE before looking at the mapped fields. A
  // missing/null status is a failed exchange, not a successful empty batch.
  if (returned.RETURN_CODE == null) throw new Error('行追加の返信にRETURN_CODEがありません。');
  // Native compares the returned object to String codes, without numeric coercion.
  if (returned.RETURN_CODE !== '00' && returned.RETURN_CODE !== '10') return [];
  if (!call.get.length) return [];
  const vectors = call.get.map(({ from }) => {
    const value = returned[from];
    if (value == null) throw new Error('行追加の返信項目がありません: ' + from);
    if (!isLongTransfer(value) && !['string', 'number', 'boolean'].includes(typeof value))
      throw new Error('行追加の返信値が不正です: ' + from);
    const text = isLongTransfer(value) ? value.$xteaLong : String(value);
    return text.includes('<ListSeparator>')
      ? text.split('<ListSeparator>')
      : text.includes(';')
        ? text.split(';')
        : [text];
  });
  const count = Math.max(...vectors.map((v) => v.length));
  if (
    count > 200 ||
    vectors.some(
      (v) => (v.length !== 1 && v.length !== count) || (v.length > 1 && v.some((s) => !s.length)),
    )
  )
    throw new Error('行追加の返信行数・空値を確認してください。');
  return Array.from({ length: count }, (_, index) =>
    Object.fromEntries(
      call.get.flatMap(({ to }, i) => {
        const value = vectors[i]![vectors[i]!.length === 1 ? 0 : index]!;
        // XF310:2416–2460 omits empty scalar outputs (new-row defaults apply).
        return value === '' ? [] : [[to, value]];
      }),
    ),
  ).filter((row) => Object.keys(row).length > 0);
}

export function rowAdditionProblems(
  document: ModelDocument,
  fn: ModelFunction,
  scope: 'list' | 'call' | 'all' = 'all',
): string[] {
  if (fn.type !== 'XF310') return fn.addRowList ? ['行追加候補はXF310で使用してください。'] : [];
  const errors: string[] = [];
  const header = document.tables.find((t) => t.id === fn.table);
  const detail = document.tables.find((t) => t.id === fn.details[0]?.table);
  const target = (source: string) => detail && sourceField(document, detail, source);
  const checkGet = (mapping: { from: string; to: string }[]) => {
    const destinations = new Set<string>();
    if (!mapping.length) errors.push('行追加の対応先が空または重複しています。');
    for (const pair of mapping) {
      const field = target(pair.to);
      if (!field) {
        errors.push('行追加の対応先項目がありません: ' + pair.to);
        continue;
      }
      const id = JSON.stringify([field.reference?.alias || field.table.id, field.field.id]);
      if (destinations.has(id)) errors.push('行追加の対応先が空または重複しています。');
      destinations.add(id);
    }
  };
  if (
    scope !== 'call' &&
    !fn.addRowList &&
    fn.buttons.some((button) => button.action === 'ADD_SELECTED')
  )
    errors.push('ADD_SELECTEDには行追加候補のWeb対応が必要です（原典交換属性は未照合）。');
  if (fn.addRowList && scope !== 'call') {
    const list = fn.addRowList;
    const table = document.tables.find((t) => t.id === list.table);
    if (!list.table) errors.push('行追加候補テーブルを明示してください（原典交換属性は未照合）。');
    else if (!table) errors.push('行追加候補テーブルがありません: ' + list.table);
    else {
      const keys = primaryKey(table);
      if (
        !keys.length ||
        new Set(keys).size !== keys.length ||
        keys.some((key) => !table.fields.some((field) => field.id === key && !field.virtual))
      )
        errors.push('行追加候補テーブルには物理主キーが必要です: ' + table.id);
    }
    for (const source of [...list.columns, ...list.filters]
      .map((f) => f.source)
      .concat(
        list.mapping.map((p) => p.from),
        list.headerMapping.map((p) => p.to),
      ))
      if (!table || !sourceField(document, table, source))
        errors.push('行追加候補項目がありません: ' + source);
    for (const { from } of list.headerMapping)
      if (!header || !sourceField(document, header, from))
        errors.push('行追加の見出し項目がありません: ' + from);
    for (const filter of list.filters) {
      const field = table && sourceField(document, table, filter.source)?.field;
      const problem = field && filterOperandProblem(field, filter.options);
      if (problem) errors.push(problem);
    }
    checkGet(list.mapping);
    for (const button of list.buttons)
      if (!['ADD_SELECTED', 'EXIT'].includes(button.action))
        errors.push('未対応の候補操作を保持しています: ' + button.action);
  }
  for (const button of fn.buttons.filter(
    (b) => scope !== 'list' && b.action.startsWith('CALL_TO_ADD'),
  )) {
    try {
      const call = callToAdd(button.action);
      if (!document.functions.some((f) => f.id === call.functionId))
        errors.push('行追加の呼出先がありません: ' + call.functionId);
      for (const { from } of call.put)
        if (!header || !sourceField(document, header, from))
          errors.push('行追加の送信項目がありません: ' + from);
      if (call.get.length) checkGet(call.get);
    } catch (error) {
      errors.push((error as Error).message);
    }
  }
  return errors;
}
