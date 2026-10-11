import type { ModelDocument, ModelFunction, ModelButton } from './application';
import { buttonDefinitions } from './button-definitions';
import { disabledButtonNumbers } from './record-buttons';

export type AggregateOperations = { save: boolean; check: boolean; add: boolean; remove: boolean };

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
  };
}
