import {
  optionTokens,
  sourceField,
  type AppRecord,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
} from './application';
import { buttonDefinitions } from './button-definitions';
import { tokenParameters } from './header-controls';
import { isLongTransfer, xf100ReturnColumn, xf100SelectionMode } from './prompt';
import type { HeaderDialog, ScriptParameters } from './execution';

/** XF100.doButtonAction: StringTokenizer ignores empty segments; only the second comma token is a parameter list. */
export function listCallTarget(action: string) {
  const match = /^CALL\(([^()]*)\)$/.exec(action);
  if (!match) throw new Error('CALL の形式を確認してください: ' + action);
  const [functionId = '', additional = ''] = match[1]!.split(',').filter(Boolean);
  if (!functionId) throw new Error('CALL の呼出先がありません。');
  return { functionId, parameters: tokenParameters(additional) };
}

/** Seven Position slots, last definition wins. Number selects F2–F12, not availability.
 * XF100 does NOT consume/enforce DISABLED_BUTTON_LIST (source and distributed comparison). */
export function listButtons(document: ModelDocument, fn: ModelFunction): HeaderDialog['buttons'] {
  const slots = new Map<number, HeaderDialog['buttons'][number]>();
  for (const [i, button] of buttonDefinitions(document, fn).entries()) {
    if ((button.position ?? i) > 6)
      throw new Error('XF100 のボタン配置位置は0〜6です。Editorで位置を設定してください。');
    let reason = '';
    if (button.action === 'ADD' || button.action.startsWith('CALL')) {
      try {
        const target =
          button.action === 'ADD'
            ? fn.attributes.DetailFunction
            : listCallTarget(button.action).functionId;
        const child = document.functions.find((item) => item.id === target);
        if (!child || target === 'NONE') reason = '呼出先の機能がありません。';
        else if (
          !['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(
            child.type,
          )
        )
          reason = '呼出先の機能タイプは未対応です: ' + child.type;
      } catch (error) {
        reason = (error as Error).message;
      }
    } else if (!['EXIT', 'NULL', 'RETURN_ROWS', 'OUTPUT'].includes(button.action))
      reason = '未対応の一覧操作です: ' + button.action;
    if (button.action === 'RETURN_ROWS' && xf100SelectionMode(fn) !== 'multiple')
      reason = 'この一覧ではチェック行の返信が無効です。';
    slots.set(button.position ?? i, {
      id: String(i),
      caption: button.caption || button.action,
      action: button.action,
      number: button.number,
      enabled: !reason,
      ...(reason ? { reason } : {}),
    });
  }
  return [...slots].sort(([a], [b]) => a - b).map(([, button]) => button);
}

/** XF100.setupFunctionKeysAndButtons binds each Number to a Position action.
 * An overwritten slot keeps its earlier key bindings; a repeated Number binds to
 * its last specified slot. Resolve that slot to its final displayed definition. */
export function listButtonKeys(document: ModelDocument, fn: ModelFunction): Record<string, string> {
  const slots = new Map<number, string>();
  const keys = new Map<string, number>();
  for (const [i, button] of buttonDefinitions(document, fn).entries()) {
    const position = button.position ?? i;
    slots.set(position, String(i));
    if (button.number && /^(?:[2-9]|1[0-2])$/.test(button.number))
      keys.set(button.number, position);
  }
  return Object.fromEntries([...keys].map(([number, position]) => [number, slots.get(position)!]));
}

export function listLinkedCall(options: string) {
  const tokens = optionTokens(options);
  const argument = (name: string) => {
    const candidates = tokens.filter((token) => token === name || token.startsWith(name + '('));
    if (!candidates.length) return undefined;
    const match = new RegExp('^' + name + '\\(([^()]*)\\)$').exec(candidates[0]!);
    if (candidates.length !== 1 || !match)
      throw new Error('LINKED_CALL の形式を確認してください: ' + name);
    return match[1]!;
  };
  const functionId = argument('LINKED_CALL');
  if (functionId === undefined) return undefined;
  if (!functionId || /[;,]/.test(functionId)) throw new Error('LINKED_CALL の呼出先がありません。');
  const from = (argument('LINKED_CALL_TO_PUT') ?? '').split(';').filter(Boolean);
  const to = (argument('LINKED_CALL_TO_PUT_TO') ?? '').split(';').filter(Boolean);
  if (from.length !== to.length) throw new Error('LINKED_CALL の送信項目数が一致しません。');
  return { functionId, put: from.map((source, i) => ({ from: source, to: to[i]! })) };
}

/** callLinkedFunction sends only mapped column values, retaining Long/Double/null provenance.
 * The leading-dot alias is intentional: pinned source substring(index), NOT index+1. */
export function listLinkedParameters(
  document: ModelDocument,
  table: ModelTable,
  options: string,
  row: AppRecord,
): ScriptParameters {
  const call = listLinkedCall(options);
  if (!call) throw new Error('リンク呼出が定義されていません。');
  const result: ScriptParameters = Object.create(null);
  const columns = row.replyValues ?? row.values;
  for (const pair of call.put) {
    const field = sourceField(document, table, pair.from)?.field;
    if (!field || !Object.hasOwn(columns, pair.from))
      throw new Error('送信する列がありません: ' + pair.from);
    // Original warns and omits explicit rule-null, rather than leaking the parent map.
    if (columns[pair.from] == null) continue;
    const value = xf100ReturnColumn(
      field.type,
      columns[pair.from]!,
      row.replyReadNulls?.includes(pair.from),
    );
    result[pair.to] = value;
    const index = pair.to.indexOf('.');
    if (index >= 0) result[pair.to.slice(index)] = value;
  }
  return result;
}

/** Display JSON without invoking a returned record's coercion properties. */
function displayMapValue(value: unknown): string {
  if (isLongTransfer(value)) return value.$xteaLong;
  if (Array.isArray(value))
    return value.map((item) => (item == null ? '' : displayMapValue(item))).join(',');
  return value !== null && typeof value === 'object' ? '[object Object]' : String(value);
}

/** Source getMessageOfReturnCode fallback; explicit RETURN_MESSAGE (even empty) wins. */
export function listChildMessage(returned: ScriptParameters) {
  if (returned.RETURN_MESSAGE != null) return displayMapValue(returned.RETURN_MESSAGE);
  const messages: Record<string, string> = {
    '00': '処理は正常に完了しました。',
    '01': '処理は取り消されました。',
    '10': 'データは正常に登録されました。',
    '11': '登録処理は取り消されました。',
    '20': 'データは正常に更新されました。',
    '21': '更新処理は取り消されました。',
    '30': 'データは正常に削除されました。',
    '99': '処理が異常終了しました。セッション情報のエラーログを確認してください。',
  };
  const code = displayMapValue(returned.RETURN_CODE);
  return Object.hasOwn(messages, code) ? messages[code]! : '';
}
