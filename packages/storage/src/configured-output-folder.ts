import { webProjectRoot } from './application-system-variants';
import { StorageError } from './errors';
import { putWorkspaceFile, workspaceInventory, workspacePath } from './workspace-files';

/** Automatic publication is opt-in to the shared Web workspace. A native path
 * kept on import is not authorization to publish to that workspace. */
export function routeConfiguredOutput(
  database: string,
  configured: string | undefined,
  run: string,
  output: string,
  name: string,
  bytes: Uint8Array,
) {
  if (!configured) return;
  if (!configured.startsWith(webProjectRoot + '/') || configured.includes('\\'))
    throw new StorageError(
      '自動出力先には xtea://project/ で始まる作業領域を指定してください。',
      422,
    );
  const folder = workspacePath(configured, true);
  const leaf = workspacePath(name);
  if (
    leaf !== name ||
    leaf.includes('/') ||
    !/\.(pdf|xlsx)$/i.test(leaf) ||
    ![run, output].every((id) => /^[a-z0-9-]+$/.test(id))
  )
    throw new StorageError('自動出力のファイル名に対応していません。', 422);
  const destination = [folder, run, output, leaf].filter(Boolean).join('/');
  return putWorkspaceFile(
    database,
    workspaceInventory(database).revision,
    destination,
    Buffer.from(bytes).toString('base64'),
    true,
  );
}
