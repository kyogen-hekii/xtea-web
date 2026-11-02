import { randomUUID } from 'node:crypto';
import type { HostPresentation } from './host-access';
import { StorageError } from './errors';

type Entry = { id: string; expires: number; item: HostPresentation };
type Queue = {
  project: string;
  client: string;
  reservedUntil: number;
  entries: Entry[];
  overflow?: Entry;
};
export type HostFeedbackItem = { id: string; expires: number } & (
  | { kind: 'message'; message: string }
  | { kind: 'url'; url: string }
  | { kind: 'file'; name: string; size: number }
);
const missing = () =>
  new StorageError(
    '外部処理の通知・ファイルが見つかりません（期限切れの場合は再実行せず保存済みの結果を確認してください）。',
    404,
  );

/** Ephemeral, non-transactional delivery, owned by the complete host-authenticated
 * client/tab namespace. A failed SQL operation must not erase an external failure
 * notice or replay the operation. No script can list or acknowledge this journal. */
export class HostFeedbackJournal {
  private queues = new Map<string, Queue>();
  constructor(private readonly now: () => number = Date.now) {}
  private key(project: string, client: string) {
    return JSON.stringify([project, client]);
  }
  private prune() {
    const now = this.now();
    for (const [key, queue] of this.queues) {
      queue.entries = queue.entries.filter((entry) => entry.expires > now);
      if (queue.overflow && queue.overflow.expires <= now) delete queue.overflow;
      if (!queue.entries.length && !queue.overflow && queue.reservedUntil <= now)
        this.queues.delete(key);
    }
  }
  private bytes(queue: Queue) {
    return queue.entries.reduce(
      (n, entry) => n + ('bytes' in entry.item ? entry.item.bytes.length : 0),
      0,
    );
  }
  assertAvailable(project: string, client: string) {
    this.prune();
    const key = this.key(project, client);
    const queue = this.queues.get(key);
    if (!queue && this.queues.size >= 1000)
      throw new StorageError('外部処理の通知数が上限です。所有者に連絡してください。', 503);
    // Reserve even an empty namespace: retained connections may produce their
    // first diagnostic only after other clients fill the journal. Recheck/renew
    // before subsequent rule dispatch and each host effect, not just at binding.
    if (queue) queue.reservedUntil = this.now() + 600000;
    else this.queues.set(key, { project, client, reservedUntil: this.now() + 600000, entries: [] });
  }
  add(project: string, client: string, item: HostPresentation) {
    this.assertAvailable(project, client);
    const queue = this.queues.get(this.key(project, client))!;
    const size = 'bytes' in item ? item.bytes.length : 0;
    const full =
      queue.entries.length >= 20 ||
      this.bytes(queue) + size > 32 * 1024 * 1024 ||
      [...this.queues.values()].reduce((n, q) => n + this.bytes(q), size) > 128 * 1024 * 1024;
    if (full) {
      if (!('message' in item))
        throw new StorageError(
          '外部処理の通知・ファイル上限です。既存の通知を確認してください。',
          422,
        );
      queue.overflow ??= {
        id: randomUUID(),
        expires: this.now() + 600000,
        item: {
          message: '外部処理の通知・ファイル上限です。既存の通知と所有者の監査を確認してください。',
        },
      };
      return;
    }
    if ('url' in item && item.url.length > 4096)
      throw new StorageError('外部URLが長すぎます。', 422);
    const stored =
      'message' in item
        ? { message: item.message.slice(0, 2048) }
        : 'bytes' in item
          ? { name: item.name, bytes: new Uint8Array(item.bytes) }
          : { url: item.url };
    queue.entries.push({ id: randomUUID(), expires: this.now() + 600000, item: stored });
  }
  private entries(project: string, client: string) {
    this.prune();
    const queue = this.queues.get(this.key(project, client));
    return queue ? [...queue.entries, ...(queue.overflow ? [queue.overflow] : [])] : [];
  }
  list(project: string, client: string): HostFeedbackItem[] {
    return this.entries(project, client).map(({ id, expires, item }) => ({
      id,
      expires,
      ...('message' in item
        ? { kind: 'message' as const, message: item.message }
        : 'url' in item
          ? { kind: 'url' as const, url: item.url }
          : { kind: 'file' as const, name: item.name, size: item.bytes.length }),
    }));
  }
  file(project: string, client: string, id: string) {
    const entry = this.entries(project, client).find((entry) => entry.id === id);
    if (!entry || !('bytes' in entry.item)) throw missing();
    return { name: entry.item.name, bytes: new Uint8Array(entry.item.bytes) };
  }
  acknowledge(project: string, client: string, id: string) {
    if (!this.entries(project, client).some((entry) => entry.id === id)) throw missing();
    const queue = this.queues.get(this.key(project, client))!;
    queue.entries = queue.entries.filter((entry) => entry.id !== id);
    if (queue.overflow?.id === id) delete queue.overflow;
  }
  clearProject(project: string) {
    for (const [key, queue] of this.queues) if (queue.project === project) this.queues.delete(key);
  }
  clearClient(project: string, client: string) {
    this.queues.delete(this.key(project, client));
  }
  clearAuthentication(prefix: string) {
    for (const [key, queue] of this.queues)
      if (queue.client.startsWith(prefix)) this.queues.delete(key);
  }
  clear() {
    this.queues.clear();
  }
}
