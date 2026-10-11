import { buttonDefinitions } from './button-definitions';
import { functionKeyFields } from './prompt';
import {
  optionTokens,
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type ScreenField,
} from './application';
import type { HeaderDialog } from './execution';

/** XF110:889–916 and SubList:1198–1224: each screen binds only its own actions. */
export function batchButtons(
  document: ModelDocument,
  fn: ModelFunction,
  stage: 'main' | 'edit',
): HeaderDialog['buttons'] {
  const slots = new Map<number, HeaderDialog['buttons'][number]>();
  for (const [i, button] of buttonDefinitions(document, fn).entries()) {
    const actions =
      stage === 'main' ? ['EXIT', 'NEXT', 'OUTPUT'] : ['EXIT', 'PREV', 'UPDATE', 'OUTPUT'];
    if (!actions.includes(button.action)) continue;
    const position = button.position ?? i;
    if (position > 6) throw new Error('XF110 のボタン配置位置は0〜6です。');
    const reason =
      button.action === 'UPDATE' && fn.attributes.BatchTable
        ? 'R11: バッチレコード作成は未実装です。変更はまだ保存されません。'
        : button.action === 'OUTPUT'
          ? 'R32: Excel出力は未実装です。'
          : '';
    slots.set(position, {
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

/** Like the native Position action arrays, older Number bindings still target the final slot. */
export function batchButtonKeys(
  document: ModelDocument,
  fn: ModelFunction,
  stage: 'main' | 'edit',
): Record<string, string> {
  const actions =
    stage === 'main' ? ['EXIT', 'NEXT', 'OUTPUT'] : ['EXIT', 'PREV', 'UPDATE', 'OUTPUT'];
  const slots = new Map<number, string>(),
    keys = new Map<string, number>();
  for (const [index, button] of buttonDefinitions(document, fn).entries()) {
    if (!actions.includes(button.action)) continue;
    const position = button.position ?? index;
    slots.set(position, String(index));
    if (button.number && /^(?:[2-9]|1[0-2])$/.test(button.number))
      keys.set('F' + button.number, position);
  }
  return Object.fromEntries([...keys].map(([key, position]) => [key, slots.get(position)!]));
}

/** SubListDetailColumn:5926–5989: keys, batch linking fields and NoUpdate are immutable. */
export function batchColumnEditable(
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  column: ScreenField,
): boolean {
  const resolved = sourceField(document, table, column.source);
  if (
    !resolved ||
    (resolved.reference &&
      !optionTokens(column.options).some(
        (token) => token === 'PROMPT_LIST' || token.startsWith('PROMPT_CALL('),
      )) ||
    resolved.field.virtual ||
    !column.visible ||
    optionTokens(column.options).includes('HIDDEN')
  )
    return false;
  if (resolved.reference) return true;
  const id = resolved.field.id;
  return (
    !functionKeyFields(fn, table).includes(id) &&
    !table.references.some(
      (reference) =>
        reference.target === fn.attributes.BatchTable &&
        reference.fields.some(
          (source) => (source.includes('.') ? source : table.id + '.' + source) === column.source,
        ),
    ) &&
    !(fn.attributes.BatchWithKeyFields ?? '')
      .split(';')
      .some((source) => source === id || source === table.id + '.' + id) &&
    resolved.field.attributes.NoUpdate !== 'T'
  );
}

/** XF110.execute:424–447: absent InitialListing defers only when an editable filter exists. */
export function batchListsOnOpen(fn: ModelFunction): boolean {
  return (
    fn.attributes.InitialListing === 'T' ||
    !fn.filters.some(
      (filter) =>
        !optionTokens(filter.options).some((token) =>
          ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
        ),
    )
  );
}
