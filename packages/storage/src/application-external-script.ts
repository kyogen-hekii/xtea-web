import type { ModelFunction } from '@xtea/model';
import { StorageError, terminalHostError } from './errors';

export function isExternalScriptInteraction(action: string, args: unknown[]) {
  return (
    action === 'dialog' ||
    action === 'workspaceFile' ||
    (action === 'checklist' && args[0] === 'request')
  );
}

export function externalScriptInteraction() {
  return terminalHostError(new StorageError('外部実行では画面や対話を使用できません。', 422));
}

/** Apply before a child starts, so an interactive child cannot even run its
 * initialization rules in this lane. No behavior is selected by function ID. */
export function assertExternalScriptFunction(fn: ModelFunction) {
  if (fn.type !== 'XF000' || fn.attributes.TimerOption) throw externalScriptInteraction();
}
