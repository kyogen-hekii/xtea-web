import { isLongTransfer, type ScriptParameters } from '@xtea/model';
import { StorageError, terminalHostError } from './errors';

/** Native closeFunction dereferences RETURN_CODE. Do not silently repair deletion/null. */
export function validateReturnMap(values: ScriptParameters, functionId = ''): ScriptParameters {
  const code = values.RETURN_CODE;
  if (
    code == null ||
    (!isLongTransfer(code) && !['string', 'number', 'boolean'].includes(typeof code))
  )
    throw terminalHostError(
      new StorageError(
        `${functionId}: RETURN_CODE must be a non-null scalar (key missing, null or invalid).`,
        422,
      ),
    );
  return values;
}

/** Recoverable XF100 search refusal; neither transport should close the owner. */
export class SelectionInitialMessageError extends StorageError {
  constructor() {
    super('INITIAL_MESSAGE must be a non-null string for XF100.', 422);
  }
}

/** INITIAL_MESSAGE is a String cast, not a generic toString, in the owning runtimes. */
export function consumeInitialMessage(
  parameters: ScriptParameters,
  allowNull = true,
): string | undefined {
  if (!Object.hasOwn(parameters, 'INITIAL_MESSAGE')) return undefined;
  const value = parameters.INITIAL_MESSAGE;
  if ((!allowNull && value === null) || (value !== null && typeof value !== 'string')) {
    if (!allowNull) throw new SelectionInitialMessageError();
    throw new StorageError('INITIAL_MESSAGE must be a string or null.', 422);
  }
  delete parameters.INITIAL_MESSAGE;
  return value ?? '';
}
