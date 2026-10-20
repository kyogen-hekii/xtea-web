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

const idle = 600_000;
export class BackupUploads {
  private readonly directory: string;
  private readonly transfers = new Map<
    string,
    { file: string; size: number; received: number; touched: number }
  >();
  constructor(
    private readonly store: ProjectStore,
    private readonly now = () => Date.now(),
  ) {
    this.directory = join(store.root, '.backup-uploads');
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.sweep();
  }
  private sweep() {
    for (const [id, transfer] of this.transfers)
      if (this.now() - transfer.touched > idle) this.cancel(id);
    for (const name of readdirSync(this.directory)) {
      if (!/^[a-f\d-]{36}\.json$/.test(name)) continue;
      const file = join(this.directory, name);
      if (this.now() - statSync(file).mtimeMs > idle) rmSync(file, { force: true });
    }
  }
  start(size: number) {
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
    this.transfers.set(id, { file, size, received: 0, touched: this.now() });
    return { id, chunkBytes: BACKUP_CHUNK_BYTES };
  }
  private get(id: string) {
    this.sweep();
    const transfer = this.transfers.get(id);
    if (!transfer) throw new StorageError('転送が見つからないか期限切れです', 404);
    return transfer;
  }
  append(id: string, offset: number, base64: string) {
    const t = this.get(id),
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
  finish(id: string) {
    const t = this.get(id);
    if (t.received !== t.size) throw new StorageError('転送が未完了です', 409);
    try {
      return this.store.previewBackup(readFileSync(t.file));
    } finally {
      this.cancel(id);
    }
  }
  cancel(id: string) {
    const t = this.transfers.get(id);
    if (!t) throw new StorageError('転送が見つかりません', 404);
    rmSync(t.file, { force: true });
    this.transfers.delete(id);
    return { cancelled: true as const };
  }
}
const body = <T extends z.ZodType>(schema: T) =>
  zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: '復元の入力を確認してください' }, 422);
  });
export function projectBackupRoutes(store: ProjectStore) {
  const uploads = new BackupUploads(store);
  return new Hono()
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
      (c) => c.json(uploads.start(c.req.valid('json').size), 201),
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
        return c.json(uploads.append(c.req.param('id'), input.offset, input.base64));
      },
    )
    .delete('/api/restores/uploads/:id', (c) => c.json(uploads.cancel(c.req.param('id'))))
    .post('/api/restores/uploads/:id/preview', (c) => c.json(uploads.finish(c.req.param('id'))))
    .post('/api/restores/:id/confirm', (c) =>
      c.json({ project: store.confirmRestore(c.req.param('id')) }, 201),
    )
    .delete('/api/restores/:id', (c) => c.json(store.cancelRestore(c.req.param('id'))));
}
