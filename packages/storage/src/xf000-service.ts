import type { ModelFunction, ScriptParameters } from '@xtea/model';
import { StorageError, terminalHostError } from './errors';
import { fileOperatorMethods } from './application-file-operators';

export type Xf000ServiceTurn = { readonly functions: ReadonlySet<string> };

export function serviceFunction(fn: ModelFunction) {
  return fn.type === 'XF000' && !fn.attributes.TimerOption?.trim();
}

export function refuseServiceOperation(operation: string): never {
  throw terminalHostError(
    new StorageError(`非対話Webサービスでは ${operation} を実行できません。`, 422),
  );
}

// These Session methods can write outside the business transaction, use a
// host adapter, or depend on a retained interactive client's state.
const unavailableSession = new Set([
  'getNextNumber',
  'setNextNumber',
  'setSystemVariant',
  'getFilterValueMap',
  'getFilterValue',
  'setFilterValue',
  'existsFile',
  'copyFile',
  'renameFile',
  'deleteFile',
  ...fileOperatorMethods,
  'executeProgram',
  'browseFile',
  'editFile',
  'sendMail',
  'requestWebService',
  'createWebServiceRequest',
  'getAddressFromZipNo',
]);
export function assertServiceSessionMethod(method: string) {
  if (unavailableSession.has(method)) refuseServiceOperation('Session.' + method);
}
export function serviceResult(returned: ScriptParameters) {
  if (returned.RETURN_CODE !== '00')
    throw new StorageError('XF000が正常終了コード00を返しませんでした。', 422);
  if (returned.RETURN_TO != null && returned.RETURN_TO !== '') refuseServiceOperation('RETURN_TO');
  const result = returned.RESULT;
  if (
    !Object.hasOwn(returned, 'RESULT') ||
    typeof result !== 'string' ||
    Buffer.byteLength(result) > 256 * 1024
  )
    throw new StorageError('RESULTは256KB以内の文字列で返してください。', 422);
  return result;
}
