import { buttonDefinitions } from './button-definitions';
import { disabledButtonNumbers } from './record-buttons';
import type { ModelDocument, ModelFunction } from './application';
import type { HeaderDialog, ScriptParameters } from './execution';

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
      ['EXIT', 'HEADER', 'ADD'].includes(button.action) || /^CALL\([^()]+\)$/.test(button.action);
    const blocked = disabled.has(button.number ?? '');
    slots.set(button.position ?? i, {
      id: String(i),
      caption: button.caption || button.action,
      action: button.action,
      number: button.number,
      enabled: supported && !blocked,
      ...(!supported
        ? { reason: 'この操作は共通実行で未対応です: ' + button.action }
        : blocked
          ? { reason: '呼出元がボタン番号 ' + button.number + ' を無効にしています。' }
          : {}),
    });
  }
  return [...slots].sort(([a], [b]) => a - b).map(([, button]) => button);
}

/** Original StringTokenizer ignores empty fields and applies only name:value pairs. */
export function headerCallTarget(value: string, parameters: ScriptParameters, removeMode: boolean) {
  const [functionId = '', additional = ''] = value.split(',').filter(Boolean);
  const values = { ...parameters };
  if (removeMode) delete values.INSTANCE_MODE;
  for (const token of additional.split(';').filter(Boolean)) {
    const parts = token.split(':').filter(Boolean);
    if (parts.length === 2) values[parts[0]!] = parts[1]!;
  }
  return { functionId, parameters: values };
}
