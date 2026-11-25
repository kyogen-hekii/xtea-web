import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { PORTABLE_CHUNK_BYTES, portableAssetsSchema } from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';

const IDLE_MS = 10 * 60 * 1000;
type Transfer = {
  id: string;
  project: string;
  owner?: string;
  file: string;
  size: number;
  received: number;
  revision: number;
  definitionRevision: number;
  touched: number;
};

/** An ordered, bounded-request transport for the exact same versioned JSON package.
 * Bytes are staged outside the live DB. Final validation/CAS/atomic import is shared
 * with the small-package endpoint; no partial definition or asset is ever published. */
export class PortableAssetTransfers {
  private readonly transfers = new Map<string, Transfer>();
  private readonly directory: string;
  constructor(
    private readonly store: ProjectStore,
    private readonly now = () => Date.now(),
  ) {
    this.directory = join(store.root, '.asset-imports');
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.sweep();
    } catch (error) {
      // A read-only data root must still serve the owner. Staging is checked
      // again when an import is actually requested.
      if (!['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
    }
  }
  private discard(transfer: Transfer) {
    this.transfers.delete(transfer.id);
    rmSync(transfer.file, { force: true });
  }
  private sweep() {
    for (const transfer of this.transfers.values())
      if (this.now() - transfer.touched > IDLE_MS) this.discard(transfer);
    // Interrupted/restarted imports have no resumable identity. Reclaim their
    // expired staging files too; filenames can only be generated UUIDs.
    let files: string[];
    try {
      files = readdirSync(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const file of files) {
      if (!/^[a-f\d-]{36}\.json$/.test(file)) continue;
      const path = join(this.directory, file);
      if (this.now() - statSync(path).mtimeMs > IDLE_MS) rmSync(path, { force: true });
    }
  }
  start(
    project: string,
    input: { size: number; revision: number; definitionRevision: number },
    owner?: string,
  ) {
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    } catch (error) {
      if (['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw new StorageError('ファイル取込先に書き込めません。保存先を確認してください', 503);
      throw error;
    }
    this.sweep();
    const state = this.store.assets(project);
    if (input.revision !== state.revision || input.definitionRevision !== state.definitionRevision)
      throw new StorageError('定義またはファイルが変更されています。再読込してください', 409);
    if (
      this.transfers.size >= 4 ||
      [...this.transfers.values()].some((entry) => entry.project === project)
    )
      throw new StorageError(
        'ファイル取込が既に進行中です。完了・取消または期限切れを待ってください',
        409,
      );
    const disk = statfsSync(this.directory);
    const reserved = [...this.transfers.values()].reduce((size, entry) => size + entry.size * 2, 0);
    if (input.size * 2 + reserved > disk.bavail * disk.bsize)
      throw new StorageError('パッケージを取り込むための空き容量がありません', 503);
    const id = randomUUID(),
      file = join(this.directory, id + '.json');
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    this.transfers.set(id, {
      ...input,
      id,
      project,
      owner,
      file,
      received: 0,
      touched: this.now(),
    });
    return { id, chunkBytes: PORTABLE_CHUNK_BYTES, idleMilliseconds: IDLE_MS };
  }
  private get(project: string, id: string, owner?: string) {
    this.sweep();
    const transfer = this.transfers.get(id);
    if (!transfer || transfer.project !== project || transfer.owner !== owner)
      throw new StorageError('取込が見つからないか期限切れです', 404);
    return transfer;
  }
  append(project: string, id: string, input: { offset: number; base64: string }, owner?: string) {
    const transfer = this.get(project, id, owner);
    if (input.offset !== transfer.received) throw new StorageError('取込位置が一致しません', 409);
    const bytes = Buffer.from(input.base64, 'base64');
    if (
      !bytes.length ||
      bytes.length > PORTABLE_CHUNK_BYTES ||
      bytes.toString('base64') !== input.base64 ||
      transfer.received + bytes.length > transfer.size
    )
      throw new StorageError('取込チャンクのサイズまたは形式が不正です', 422);
    appendFileSync(transfer.file, bytes);
    transfer.received += bytes.length;
    transfer.touched = this.now();
    return { received: transfer.received };
  }
  finish(project: string, id: string, owner?: string) {
    const transfer = this.get(project, id, owner);
    if (transfer.received !== transfer.size)
      throw new StorageError('パッケージの転送が未完了です', 409);
    // A switched maintenance refusal is not a failed publication attempt.
    this.store.assertAssetMaintenance(project);
    try {
      let input: unknown;
      try {
        input = JSON.parse(readFileSync(transfer.file, 'utf8'));
      } catch {
        throw new StorageError('パッケージのJSON形式が不正です', 422);
      }
      const parsed = portableAssetsSchema.safeParse(input);
      if (!parsed.success) throw new StorageError('対応していない可搬パッケージです', 422);
      return this.store.importAssets(
        project,
        transfer.revision,
        transfer.definitionRevision,
        parsed.data,
      );
    } finally {
      this.discard(transfer);
    }
  }
  cancel(project: string, id: string, owner?: string) {
    this.discard(this.get(project, id, owner));
    return { cancelled: true as const };
  }
  revokeOwner(owner: string) {
    for (const transfer of this.transfers.values())
      if (transfer.owner === owner) this.discard(transfer);
  }
}
