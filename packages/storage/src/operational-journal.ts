import { randomUUID } from 'node:crypto';
import {
  closeSync,
  openSync,
  readSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { ActivityRecord, OperationalPolicy, RetainedDownload } from '@xtea/model';
import { StorageError } from './errors';
import type { legacySessionHistory } from './legacy-session-history';
type LegacySnapshot = {
  revision: number;
  document: string;
  /** Exact saved definition bytes at capture, not a claim about the native row's historical version. */
  definitionSha256?: string;
  tables: ReturnType<typeof legacySessionHistory>;
};

const segmentPattern = /^\d{13}-[0-9a-f-]{36}\.jsonl$/;
const day = 86_400_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const output = /^\d{13}-[0-9a-f-]{36}-[0-9a-f-]{36}\.(pdf|xlsx)\.retained$/;
const stagingPattern = /^\.stage-([1-9]\d{0,9})-([0-9a-f-]{36})$/;
const stagingFile = (dir: string) => join(dir, `.stage-${process.pid}-${randomUUID()}`);

export function retainedOutputMime(name: string) {
  return /\.xlsx$/i.test(name)
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'application/pdf';
}

/** Portable segment ceiling: keep a header/line safety floor, but do not round
 * a supported positive byte threshold up to the next whole KiB. No native path. */
export function operationalSegmentKiB(policy: OperationalPolicy, native?: string) {
  const threshold = Number(native);
  return native && /^\d+$/.test(native.trim()) && Number.isSafeInteger(threshold) && threshold > 0
    ? Math.min(policy.segmentKiB, Math.max(8, threshold / 1024))
    : policy.segmentKiB;
}

function writerGone(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
const fileLimit = 8 * 1024 * 1024;
const metadataLimit = 2048;
const defaults: OperationalPolicy = { logDays: 30, segmentKiB: 256, outputSeconds: 600 };
export type RuntimeOutputBinding = { functionId: string; definitionTag: string; revision: number };
export function checkOperationalPolicy(input: unknown): OperationalPolicy {
  const { logDays, segmentKiB, outputSeconds } = (input ?? {}) as Partial<OperationalPolicy>;
  if (
    typeof input !== 'object' ||
    !input ||
    Object.keys(input).length !== 3 ||
    !Number.isInteger(logDays) ||
    logDays! < 1 ||
    logDays! > 365 ||
    !Number.isInteger(segmentKiB) ||
    segmentKiB! < 8 ||
    segmentKiB! > 1024 ||
    !Number.isInteger(outputSeconds) ||
    outputSeconds! < 10 ||
    outputSeconds! > 600
  )
    throw new StorageError('保持設定が不正です。', 422);
  return { logDays: logDays!, segmentKiB: segmentKiB!, outputSeconds: outputSeconds! };
}

function isCanonicalDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) return false;
  const canonical = resolve(realpathSync.native(path));
  return process.platform === 'win32'
    ? canonical.toLowerCase() === path.toLowerCase()
    : canonical === path;
}

function absent(error: unknown) {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/** No path in this store comes from a definition or request. Segments are
 * immutable, generated within a private project directory and never reopened
 * for writes. Cleanup does not traverse directories or follow links. */
export class OperationalJournal {
  constructor(
    private readonly projectDirectory: string,
    private readonly project: string,
    private readonly now = Date.now,
  ) {}

  #directory(create: boolean) {
    const input = resolve(this.projectDirectory);
    try {
      // Canonicalize the configured root (including Windows namespace paths)
      // but refuse aliases at the project and history-directory boundaries.
      const parent = join(realpathSync.native(dirname(input)), basename(input));
      const dir = join(parent, '.execution-history');
      if (!isCanonicalDirectory(parent))
        throw new StorageError('履歴の保存先を確認してください。', 409);
      if (create) mkdirSync(dir, { mode: 0o700, recursive: true });
      if (!isCanonicalDirectory(dir))
        throw new StorageError('履歴の保存先を確認してください。', 409);
      return dir;
    } catch (error) {
      if (!create && absent(error)) return undefined;
      throw error;
    }
  }

  legacySnapshot(): LegacySnapshot | undefined {
    const dir = this.#directory(false);
    if (!dir) return;
    try {
      const target = join(dir, 'legacy-history.json');
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024)
        throw new StorageError('移行済み履歴の保存先を確認してください。', 409);
      const { version, project, snapshot } = JSON.parse(readFileSync(target, 'utf8'));
      if (version !== 1 || project !== this.project || !Array.isArray(snapshot?.tables))
        throw new StorageError('移行済み履歴の保存形式が不正です。', 409);
      return snapshot as LegacySnapshot;
    } catch (error) {
      if (!absent(error)) throw error;
    }
  }

  saveLegacySnapshot(snapshot: LegacySnapshot) {
    const previous = this.legacySnapshot();
    if (previous) {
      // Old snapshots lack a fingerprint. Keep them readable/idempotent but
      // do not attach new archive provenance retrospectively.
      const comparable = previous.definitionSha256
        ? snapshot
        : { ...snapshot, definitionSha256: undefined };
      if (JSON.stringify(previous) === JSON.stringify(comparable)) return previous;
      throw new StorageError('移行済み履歴があります。元のスナップショットを保持しました。', 409);
    }
    const text = JSON.stringify({ version: 1, project: this.project, snapshot });
    if (Buffer.byteLength(text) > 512 * 1024)
      throw new StorageError('旧履歴の移行サイズが上限を超えました。', 422);
    const dir = this.#directory(true)!;
    const temp = stagingFile(dir);
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    try {
      // Synchronous under the server's single-owner data-root lane.
      renameSync(temp, join(dir, 'legacy-history.json'));
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
    return snapshot;
  }

  policy(): OperationalPolicy {
    const dir = this.#directory(false);
    if (!dir) return { ...defaults };
    try {
      const file = join(dir, 'policy.json');
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024)
        throw new StorageError('保持設定の保存先を確認してください。', 409);
      return checkOperationalPolicy(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      if (absent(error)) return { ...defaults };
      throw error;
    }
  }

  configure(input: OperationalPolicy) {
    const policy = checkOperationalPolicy(input);
    const dir = this.#directory(true)!;
    // Exclusive temporary name and same-directory atomic replacement. The temp
    // name is never considered history or an output by the retention sweeper.
    const file = join(dir, 'policy.json');
    this.policy();
    const tmp = stagingFile(dir);
    writeFileSync(tmp, JSON.stringify(policy), { flag: 'wx', mode: 0o600 });
    try {
      renameSync(tmp, file);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
    return policy;
  }

  append(row: ActivityRecord, segmentKiB: number, recoverySegment?: string) {
    const dir = this.#directory(true)!;
    const { lines, ...metadata } = row;
    const limit = segmentKiB * 1024;
    let part = 0;
    const encode = (lines?: ActivityRecord['lines']) =>
      JSON.stringify({
        v: 1,
        project: this.project,
        writerPid: process.pid,
        part,
        ...metadata,
        lines,
      }) + '\n';
    const seal = (text: string) => {
      if (Buffer.byteLength(text) > limit)
        throw new StorageError('履歴の分割サイズを超えました。', 422);
      const name =
        recoverySegment ?? `${String(this.now()).padStart(13, '0')}-${randomUUID()}.jsonl`;
      // Staged names are never read as history and carry the writer PID.
      const temp = stagingFile(dir);
      writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
      try {
        renameSync(temp, join(dir, name));
      } catch (error) {
        unlinkSync(temp);
        throw error;
      }
      part++;
    };
    let group: NonNullable<ActivityRecord['lines']> = [];
    for (const line of lines ?? []) {
      if (group.length && Buffer.byteLength(encode([...group, line])) > limit) {
        seal(encode(group));
        group = [];
      }
      group.push(line);
    }
    seal(encode(group.length ? group : undefined));
  }

  #read(dir: string, name: string) {
    const file = join(dir, name);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) return;
      const text = readFileSync(file, 'utf8');
      if (!text.endsWith('\n')) return;
      const row = JSON.parse(text) as ActivityRecord & {
        v?: number;
        project?: string;
        part?: number;
        writerPid?: number;
      };
      if (
        row?.v !== 1 ||
        row.project !== this.project ||
        typeof row.executionId !== 'string' ||
        typeof row.part !== 'number'
      )
        return;
      const { v: _version, project: _project, ...record } = row;
      return { ...record, part: row.part };
    } catch (error) {
      if (!(error instanceof SyntaxError) && !absent(error)) throw error;
    }
  }

  list(before?: string) {
    if (before && !segmentPattern.test(before))
      throw new StorageError('履歴の位置が不正です。', 422);
    const dir = this.#directory(false);
    const names = dir
      ? readdirSync(dir)
          .filter((name) => segmentPattern.test(name) && (!before || name < before))
          .sort()
          .reverse()
      : [];
    const page = names.slice(0, 50);
    return {
      entries: dir
        ? page.flatMap((name) => {
            const record = this.#read(dir, name);
            if (!record) return [];
            const { writerPid: _writer, ...visible } = record;
            return [{ segment: name, record: visible }];
          })
        : [],
      next: names.length > page.length ? page.at(-1) : undefined,
    };
  }

  // Seal one private file containing a bounded metadata header and exact output bytes.
  retainOutput(
    owner: string,
    info: RetainedDownload,
    bytes: Uint8Array,
    binding?: RuntimeOutputBinding,
  ) {
    if (this.downloads(owner, { run: info.run, output: info.output }, !!binding).length) return;
    const extension = /\.xlsx$/i.test(info.name) ? 'xlsx' : 'pdf';
    if (
      !uuid.test(info.run) ||
      !uuid.test(info.output) ||
      bytes.length > fileLimit ||
      !/^[a-zA-Z0-9_.-]{1,160}\.(pdf|xlsx)$/i.test(info.name)
    )
      throw new StorageError('出力を保存できません。', 422);
    const dir = this.#directory(true)!;
    this.sweepDownloads(dir);
    const stats = this.#downloadFiles(dir);
    if (
      stats.length >= 32 ||
      stats.reduce((size, row) => size + row.size, bytes.length) > 32 * 1024 * 1024
    )
      throw new StorageError('ダウンロード保持容量を超えました。', 422);
    const path = join(dir, `${info.expiresAt}-${info.run}-${info.output}.${extension}.retained`);
    const header = JSON.stringify({ ...info, owner, project: this.project, binding }) + '\n';
    if (Buffer.byteLength(header) >= metadataLimit)
      throw new Error('Invalid output metadata length.');
    const staged = stagingFile(dir);
    writeFileSync(staged, Buffer.concat([Buffer.from(header), bytes]), { flag: 'wx', mode: 0o600 });
    try {
      renameSync(staged, path);
    } catch (error) {
      unlinkSync(staged);
      throw error;
    }
  }

  #downloadFiles(dir: string) {
    return readdirSync(dir)
      .filter((name) => output.test(name))
      .flatMap((name) => {
        const path = join(dir, name);
        try {
          const stat = lstatSync(path);
          return stat.isFile() && stat.nlink === 1 && stat.size <= fileLimit + metadataLimit
            ? [{ name, path, size: stat.size, expiresAt: Number(name.slice(0, 13)) }]
            : [];
        } catch (error) {
          if (absent(error)) return [];
          throw error;
        }
      });
  }

  private sweepDownloads(dir: string) {
    for (const file of this.#downloadFiles(dir)) {
      if (file.expiresAt > this.now()) continue;
      try {
        unlinkSync(file.path);
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
  }

  downloads(owner: string, target?: { run: string; output: string }, runtime = false) {
    const dir = this.#directory(false);
    if (!dir) return [];
    this.sweepDownloads(dir);
    const matches = target ? `-${target.run}-${target.output}.` : undefined;
    return this.#downloadFiles(dir)
      .filter(
        (file) =>
          file.expiresAt > this.now() && (!matches || file.name.slice(13).startsWith(matches)),
      )
      .flatMap((file) => {
        try {
          const contents = target
            ? readFileSync(file.path)
            : (() => {
                const fd = openSync(file.path, 'r');
                try {
                  const prefix = Buffer.alloc(metadataLimit);
                  return prefix.subarray(0, readSync(fd, prefix, 0, prefix.length, 0));
                } finally {
                  closeSync(fd);
                }
              })();
          const split = contents.subarray(0, metadataLimit).indexOf(10);
          if (split < 0) return [];
          const meta = JSON.parse(contents.subarray(0, split).toString()) as RetainedDownload & {
            owner: string;
            project: string;
            binding?: RuntimeOutputBinding;
          };
          const { run, output, name, expiresAt, binding } = meta;
          if (
            meta.owner !== owner ||
            meta.project !== this.project ||
            runtime !== (binding !== undefined) ||
            (binding &&
              (typeof binding.functionId !== 'string' ||
                !Number.isSafeInteger(binding.revision) ||
                !/^[0-9a-f]{64}$/.test(binding.definitionTag))) ||
            !uuid.test(run) ||
            !uuid.test(output) ||
            !/^[a-zA-Z0-9_.-]{1,160}\.(pdf|xlsx)$/i.test(name) ||
            file.name !==
              `${expiresAt}-${run}-${output}.${name.split('.').at(-1)!.toLowerCase()}.retained`
          )
            return [];
          return [
            {
              run,
              output,
              name,
              expiresAt,
              binding,
              bytes: target ? contents.subarray(split + 1) : undefined,
            },
          ];
        } catch (error) {
          if (absent(error) || error instanceof SyntaxError) return [];
          throw error;
        }
      });
  }

  /** No replay and no inference of rollback: already committed writes may remain. */
  recoverInterrupted() {
    const dir = this.#directory(false);
    if (!dir) return;
    const starts = new Map<string, { record: ActivityRecord; name: string; writerPid: number }>();
    const finished = new Set<string>();
    for (const name of readdirSync(dir)) {
      if (!segmentPattern.test(name)) continue;
      const record = this.#read(dir, name);
      if (!record || record.frameId) continue;
      const id = record.sessionEvent ? record.sessionId : record.executionId;
      if (!uuid.test(id)) continue;
      if (record.endedAt) finished.add(id);
      else if (record.outcome === 'running' && record.writerPid) {
        const { writerPid, part: _part, ...row } = record;
        starts.set(id, { name, record: row, writerPid });
      }
    }
    const { segmentKiB } = this.policy();
    for (const [id, { record, name, writerPid }] of starts) {
      if (finished.has(id) || !writerGone(writerPid)) continue;
      // Stable segment ID makes reconciliation idempotent even across readers.
      this.append(
        {
          ...record,
          outcome: 'interrupted',
          endedAt: new Date(this.now()).toISOString(),
          ...(record.sessionEvent === 'ACT' && { sessionEvent: 'ERR' as const }),
          error:
            record.sessionEvent === 'ACT'
              ? 'セッションのプロセスが停止しました。終了スクリプトは再実行されません。'
              : '実行プロセスが停止しました。確定済みの変更は保存データで確認してください。',
        },
        segmentKiB,
        `${name.slice(0, 13)}-${id}.jsonl`,
      );
    }
  }

  sweep() {
    const dir = this.#directory(false);
    if (!dir) return;
    this.sweepDownloads(dir);
    const before = this.now() - this.policy().logDays * day;
    for (const name of readdirSync(dir)) {
      const staging = stagingPattern.exec(name);
      if (staging && uuid.test(staging[2]!) && writerGone(Number(staging[1]))) {
        const path = join(dir, name);
        try {
          const stat = lstatSync(path);
          if (stat.isFile() && stat.nlink === 1 && stat.mtimeMs < this.now() - day)
            unlinkSync(path);
        } catch (error) {
          if (!absent(error)) throw error;
        }
        continue;
      }
      if (
        !segmentPattern.test(name) ||
        Number(name.slice(0, 13)) >= before ||
        !this.#read(dir, name)
      )
        continue;
      try {
        unlinkSync(join(dir, name));
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
  }
}
