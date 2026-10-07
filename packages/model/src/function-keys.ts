import type { ModelButton, ModelDocument, ModelFunction } from './application';
import { buttonDefinitions } from './button-definitions';
import type { RecordDialog } from './execution';

/** XFUtility.getKeyStroke binds only the exact strings 2..12. Each Number points
 * to a Position, whose final definition wins (including earlier alias keys). */
export function definitionButtonKeys(
  definitions: ModelButton[],
  prefix = '',
  eligible: (button: ModelButton) => boolean = () => true,
): Record<string, string> {
  const slots = new Map<number, string>();
  const keys = new Map<string, number>();
  for (const [index, button] of definitions.entries()) {
    if (!eligible(button)) continue;
    const position = button.position ?? index;
    slots.set(position, prefix + index);
    if (button.number && /^(?:[2-9]|1[0-2])$/.test(button.number))
      keys.set('F' + button.number, position);
  }
  return Object.fromEntries([...keys].map(([key, position]) => [key, slots.get(position)!]));
}

export function recordButtonKeys(
  document: ModelDocument,
  fn: ModelFunction,
  dialog: Pick<RecordDialog, 'mode' | 'buttons' | 'buttonsWritable'>,
) {
  const writable =
    dialog.buttonsWritable ??
    dialog.buttons.some(
      (button) =>
        button.action === 'edit' ||
        button.action === 'save' ||
        button.action === 'copy' ||
        button.action === 'delete' ||
        button.action === 'check',
    );
  return definitionButtonKeys(buttonDefinitions(document, fn), 'definition-', (button) => {
    if (['COPY', 'DELETE'].includes(button.action) && dialog.mode !== 'DISPLAY') return false;
    return writable || !['EDIT', 'COPY', 'DELETE'].includes(button.action);
  });
}
