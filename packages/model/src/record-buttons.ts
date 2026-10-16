import type { ModelButton, ModelFunction } from './application';
import { isLongTransfer } from './prompt';
import type { RecordDialog, RecordButton, RecordAction, ScriptParameters } from './execution';

const captions: Record<RecordAction | 'close', string> = {
  edit: '編集する',
  copy: '複写する',
  delete: '削除',
  check: '入力を確認',
  save: '保存する',
  close: '閉じる',
  call: '機能を呼び出す',
};

/** Java StringTokenizer skips empty comma tokens, but does not trim them. */
export function disabledButtonNumbers(value: unknown): Set<string> {
  if (value == null) return new Set();
  if (isLongTransfer(value)) return new Set([value.$xteaLong]);
  if (!['string', 'number', 'boolean'].includes(typeof value))
    throw new Error('DISABLED_BUTTON_LISTは番号をカンマで区切って指定してください。');
  return new Set(String(value).split(',').filter(Boolean));
}

/** Web applies the post-setup original number rule deterministically on every invocation. */
export function recordButtons(
  fn: ModelFunction,
  mode: RecordDialog['mode'],
  parameters: ScriptParameters,
  writable = true,
): RecordButton[] {
  const disabled = disabledButtonNumbers(parameters.DISABLED_BUTTON_LIST);
  writable &&= parameters.INSTANCE_MODE !== 'INQ';
  const fallback = (action: RecordAction | 'close'): RecordButton => ({
    id: 'standard-' + action,
    caption: captions[action],
    action,
    enabled: true,
  });
  if (!fn.buttons.length)
    return [
      fallback('close'),
      ...(writable
        ? (mode === 'DISPLAY' ? ['edit', 'copy', 'delete'] : ['check', 'save']).map((action) =>
            fallback(action as RecordAction),
          )
        : []),
    ];
  const slots = new Map<number, { button: ModelButton; index: number }>();
  for (const [index, button] of fn.buttons.entries()) {
    if (['COPY', 'DELETE'].includes(button.action) && mode !== 'DISPLAY') continue;
    if (['EDIT', 'COPY', 'DELETE'].includes(button.action) && !writable) continue;
    slots.set(button.position ?? index, { button, index });
  }
  const buttons = [...slots.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, { button, index }]): RecordButton => {
      const action: RecordButton['action'] =
        button.action === 'EDIT'
          ? mode === 'DISPLAY'
            ? 'edit'
            : 'save'
          : button.action === 'COPY'
            ? 'copy'
            : button.action === 'DELETE'
              ? 'delete'
              : button.action === 'EXIT'
                ? 'close'
                : button.action === 'OUTPUT'
                  ? 'output'
                  : /^CALL\(.+\)$/.test(button.action)
                    ? 'call'
                    : undefined;
      const unavailable = !action;
      const restricted = disabled.has(button.number ?? '');
      return {
        id: 'definition-' + index,
        caption:
          button.action === 'EDIT' && ['ADD', 'COPY'].includes(mode)
            ? '登録する'
            : button.caption ||
              (action && action !== 'call' && action !== 'output'
                ? captions[action]
                : button.action),
        action,
        number: button.number,
        enabled: !unavailable && !restricted,
        ...(unavailable
          ? {
              reason: 'この操作は共通実行で未対応です: ' + button.action,
            }
          : restricted
            ? { reason: '呼び出し元がボタン番号 ' + button.number + ' を無効にしています。' }
            : {}),
      };
    });
  if (!buttons.some((button) => button.action === 'close')) buttons.unshift(fallback('close'));
  // The original CHECK/Enter action is separate from the numbered EDIT/save button.
  if (writable && mode !== 'DISPLAY') buttons.push(fallback('check'));
  return buttons;
}
