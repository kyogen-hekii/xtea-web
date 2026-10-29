import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { BACKUP_CHUNK_BYTES } from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

const idle = 600_000;
export class BackupUploads {
  private readonly directory: string;
  private readonly transfers = new Map<
    string,
    { file: string; size: number; received: number; touched: number; owner?: string }
  >();
  constructor(
    private readonly store: ProjectStore,
    private readonly now = () => Date.now(),
  ) {
    this.directory = join(store.root, '.backup-uploads');
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.sweep();
    } catch (error) {
      // Read-only roots must still permit owner login and read operations.
      if (!['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw error;
    }
  }
  private sweep() {
    for (const [id, transfer] of this.transfers)
      if (this.now() - transfer.touched > idle) this.cancel(id, transfer.owner);
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of names) {
      if (!/^[a-f\d-]{36}\.json$/.test(name)) continue;
      const file = join(this.directory, name);
      if (this.now() - statSync(file).mtimeMs > idle) rmSync(file, { force: true });
    }
  }
  start(size: number, owner?: string) {
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    } catch (error) {
      if (['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? ''))
        throw new StorageError('復元の転送先に書き込めません。保存先を確認してください', 503);
      throw error;
    }
    this.sweep();
    if (this.transfers.size >= 4)
      throw new StorageError('復元の転送を完了または取り消してください', 409);
    const disk = statfsSync(this.directory);
    const reserved = [...this.transfers.values()].reduce((sum, t) => sum + t.size * 4, 0);
    if (size * 4 + reserved > disk.bavail * disk.bsize)
      throw new StorageError('復元用の空き容量がありません', 503);
    const id = randomUUID(),
      file = join(this.directory, id + '.json');
    writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
    this.transfers.set(id, { file, size, received: 0, touched: this.now(), owner });
    return { id, chunkBytes: BACKUP_CHUNK_BYTES };
  }
  private get(id: string, owner?: string) {
    this.sweep();
    const transfer = this.transfers.get(id);
    if (!transfer || transfer.owner !== owner)
      throw new StorageError('転送が見つからないか期限切れです', 404);
    return transfer;
  }
  append(id: string, offset: number, base64: string, owner?: string) {
    const t = this.get(id, owner),
      bytes = Buffer.from(base64, 'base64');
    if (offset !== t.received) throw new StorageError('転送位置が一致しません', 409);
    if (
      !bytes.length ||
      bytes.length > BACKUP_CHUNK_BYTES ||
      bytes.toString('base64') !== base64 ||
      t.received + bytes.length > t.size
    )
      throw new StorageError('転送のサイズ・形式が不正です', 422);
    appendFileSync(t.file, bytes);
    t.received += bytes.length;
    t.touched = this.now();
    return { received: t.received };
  }
  finish(id: string, owner?: string) {
    const t = this.get(id, owner);
    if (t.received !== t.size) throw new StorageError('転送が未完了です', 409);
    try {
      return this.store.previewBackup(readFileSync(t.file), owner);
    } finally {
      this.cancel(id, owner);
    }
  }
  cancel(id: string, owner?: string) {
    const t = this.transfers.get(id);
    if (!t || t.owner !== owner) throw new StorageError('転送が見つかりません', 404);
    rmSync(t.file, { force: true });
    this.transfers.delete(id);
    return { cancelled: true as const };
  }
  revokeOwner(owner: string) {
    for (const [id, transfer] of this.transfers)
      if (transfer.owner === owner) this.cancel(id, owner);
    this.store.revokeRestoreOwner(owner);
  }
}
const body = <T extends z.ZodType>(schema: T) =>
  zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: '復元の入力を確認してください' }, 422);
  });
export function projectBackupRoutes(
  store: ProjectStore,
  sessions: OwnerSessions,
  registerRevoke?: (callback: (owner: string) => void) => void,
) {
  const uploads = new BackupUploads(store);
  registerRevoke?.((owner) => uploads.revokeOwner(owner));
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/backup', (c) => {
      const bundle = store.exportBackup(c.req.param('id'));
      c.header('Content-Disposition', 'attachment; filename="xtea-project-backup.json"');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Security-Policy', "sandbox; default-src 'none'");
      return c.body(JSON.stringify(bundle), 200, { 'Content-Type': 'application/octet-stream' });
    })
    .post(
      '/api/restores/uploads',
      body(z.object({ size: z.number().int().positive().safe() }).strict()),
      (c) => c.json(uploads.start(c.req.valid('json').size, requireCurrentOwner(c, sessions)), 201),
    )
    .put(
      '/api/restores/uploads/:id',
      body(
        z
          .object({
            offset: z.number().int().nonnegative().safe(),
            base64: z.string().max(1_398_104),
          })
          .strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        return c.json(
          uploads.append(
            c.req.param('id'),
            input.offset,
            input.base64,
            requireCurrentOwner(c, sessions),
          ),
        );
      },
    )
    .delete('/api/restores/uploads/:id', (c) =>
      c.json(uploads.cancel(c.req.param('id'), requireCurrentOwner(c, sessions))),
    )
    .post('/api/restores/uploads/:id/preview', (c) =>
      c.json(uploads.finish(c.req.param('id'), requireCurrentOwner(c, sessions))),
    )
    .post('/api/restores/:id/confirm', (c) =>
      c.json(
        { project: store.confirmRestore(c.req.param('id'), requireCurrentOwner(c, sessions)) },
        201,
      ),
    )
    .delete('/api/restores/:id', (c) =>
      c.json(store.cancelRestore(c.req.param('id'), requireCurrentOwner(c, sessions))),
    );
}
