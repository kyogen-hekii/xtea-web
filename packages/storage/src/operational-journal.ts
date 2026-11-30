import { randomUUID } from 'node:crypto';
import {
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
import type { ActivityRecord, OperationalPolicy } from '@xtea/model';
import { StorageError } from './errors';

const segmentPattern = /^\d{13}-[0-9a-f-]{36}\.jsonl$/;
const day = 86_400_000;
const defaults: OperationalPolicy = { logDays: 30, segmentKiB: 256, outputSeconds: 600 };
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
    const tmp = join(dir, randomUUID() + '.policy.tmp');
    writeFileSync(tmp, JSON.stringify(policy), { flag: 'wx', mode: 0o600 });
    try {
      renameSync(tmp, file);
    } catch (error) {
      unlinkSync(tmp);
      throw error;
    }
    return policy;
  }

  append(row: ActivityRecord, segmentKiB: number) {
    const dir = this.#directory(true)!;
    const { lines, ...metadata } = row;
    const limit = segmentKiB * 1024;
    let part = 0;
    const encode = (lines?: ActivityRecord['lines']) =>
      JSON.stringify({ v: 1, project: this.project, part, ...metadata, lines }) + '\n';
    const seal = (text: string) => {
      if (Buffer.byteLength(text) > limit)
        throw new StorageError('履歴の分割サイズを超えました。', 422);
      const name = `${String(this.now()).padStart(13, '0')}-${randomUUID()}.jsonl`;
      // Publish only sealed segments. A crashed writer's staging file is
      // not eligible for sweeping (another process may still own it).
      const temp = join(dir, name + '.staging');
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
            return record ? [{ segment: name, record }] : [];
          })
        : [],
      next: names.length > page.length ? page.at(-1) : undefined,
    };
  }

  sweep() {
    const dir = this.#directory(false);
    if (!dir) return;
    const before = this.now() - this.policy().logDays * day;
    for (const name of readdirSync(dir)) {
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
