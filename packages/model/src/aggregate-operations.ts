import type { ModelDocument, ModelFunction, ModelButton } from './application';
import { buttonDefinitions } from './button-definitions';
import { disabledButtonNumbers } from './record-buttons';
import type { HeaderDialog } from './execution';

/** XF310:1408–1472 final Position slots; 1248–1261 exact Number restrictions. */
export function aggregateButtons(
  document: ModelDocument,
  fn: ModelFunction,
  parameters: Record<string, unknown> = {},
): HeaderDialog['buttons'] {
  const disabled = disabledButtonNumbers(parameters.DISABLED_BUTTON_LIST);
  const slots = new Map<number, HeaderDialog['buttons'][number]>();
  for (const [index, button] of buttonDefinitions(document, fn).entries()) {
    const position = button.position ?? index;
    if (position < 0 || position > 6) continue;
    const supported =
      ['UPDATE', 'CHECK', 'ADD_ROW', 'DELETE', 'EXIT'].includes(button.action) ||
      button.action.startsWith('CALL_TO_ADD') ||
      (button.action === 'ADD_SELECTED' && !!fn.addRowList);
    const reason = !supported
      ? button.action === 'OUTPUT'
        ? 'R32: Excel出力は未実装です。'
        : button.action === 'ADD_SELECTED'
          ? 'R21: 行追加候補の定義・実行ownerがありません。'
          : button.action === 'DELETE' || button.action === 'REMOVE_ROW'
            ? 'R22: 定義の削除操作は未実装です。'
            : 'この定義操作の実行アダプターは未実装です。'
      : disabled.has(button.number ?? '')
        ? 'このボタンは呼出元により無効化されています。'
        : '';
    slots.set(position, {
      id: String(index),
      caption: button.caption || button.action,
      action: button.action,
      number: button.number,
      enabled: !reason,
      ...(reason ? { reason } : {}),
    });
  }
  return [...slots].sort(([a], [b]) => a - b).map(([, button]) => button);
}

export type AggregateOperations = {
  save: boolean;
  check: boolean;
  add: boolean;
  remove: boolean;
  delete: boolean;
};

/** XF310 numbered buttons: disabled tokens are exact, like StringTokenizer in the Driver. */
export function aggregateOperations(
  document: ModelDocument,
  fn: ModelFunction,
  parameters: Record<string, unknown> = {},
): AggregateOperations {
  const disabled = disabledButtonNumbers(parameters.DISABLED_BUTTON_LIST);
  const definitions = buttonDefinitions(document, fn);
  const slots = new Map<number, ModelButton>();
  for (const [index, button] of definitions.entries()) {
    const position = button.position ?? index;
    if (position >= 0 && position <= 6) slots.set(position, button);
  }
  const allowed = (action: string) =>
    !definitions.some((button) => button.action === action) ||
    [...slots.values()].some(
      (button) => button.action === action && !disabled.has(button.number ?? ''),
    );
  return {
    save: allowed('UPDATE'),
    check: allowed('CHECK'),
    add: allowed('ADD_ROW'),
    remove: allowed('REMOVE_ROW'),
    delete: definitions.some((button) => button.action === 'DELETE') && allowed('DELETE'),
  };
}
