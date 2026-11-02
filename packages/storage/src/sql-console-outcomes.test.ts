import * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { newFunction } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import type { AggregateFrame } from './application-runtime';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { ConsoleProcessError } from './sql-console-process';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
const actualChildProcess =
  await vi.importActual<typeof import('node:child_process')>('node:child_process');

test.each([
  'success',
  'reply-lost',
  'abnormal-after-reply',
  'rolled-back',
  'committed-cleanup-failure',
  'uncertain-cleanup-failure',
] as const)(
  'RV-04 %s reports the transaction truth, refreshes retained consumers and releases locks',
  async (scenario) => {
    const cleanupFailure = scenario.endsWith('cleanup-failure');
    const failure =
      scenario === 'committed-cleanup-failure'
        ? 'success'
        : scenario === 'uncertain-cleanup-failure'
          ? 'reply-lost'
          : scenario;
    const root = mkdtempSync(join(tmpdir(), 'e18-outcome-'));
    const store = new ProjectStore(root);
    const f = rowAdditionFixture('ConsoleOutcome');
    const list = newFunction('ConsoleOutcome_LIST', f.header, 'XF100');
    f.document.functions.push(list);
    const id = store.create({ name: 'Transaction outcomes' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [account, title] of [
      ['A', 'first'],
      ['B', 'second'],
    ])
      store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
        definitionRevision: 1,
        values: { ...f.key, ACCOUNT: account!, TITLE: title! },
      });
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    const table = q(physicalTable(db, f.document.id, f.header.id));
    const before = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
    const otherTables = () =>
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .all()
        .filter((row) => q(String(row.name)) !== table)
        .map((row) => [row.name, db.prepare('SELECT * FROM ' + q(String(row.name))).all()]);
    const protectedBefore = otherTables();
    const query = { refresh: 'same-refresh-token' };
    const titles = () =>
      store
        .applicationList(id, list.id, query)
        .records.map((row) => row.values[f.header.id + '.TITLE']);
    expect(titles()).toEqual(['first', 'second']);
    expect((Reflect.get(store, 'listingCache') as Map<unknown, unknown>).size).toBe(1);
    store.applicationAggregate(id, f.edit.id, f.key);
    const frames = Reflect.get(store, 'aggregateFrames') as Map<string, { frame: AggregateFrame }>;
    const frame = [...frames.values()][0]!.frame;
    expect(frame.db.isOpen).toBe(true);
    const closeRules = frame.rules.close.bind(frame.rules);
    let reservedDuringCleanup = false;
    const cleanup = vi.spyOn(frame.rules, 'close').mockImplementationOnce(() => {
      reservedDuringCleanup = (Reflect.get(store, 'runningProjects') as Set<string>).has(id);
      closeRules();
      if (cleanupFailure) throw new Error('injected aggregate cleanup');
    });

    // Instrument the fixed child program, not production behavior or timing.
    // D is written only after the real COMMIT and connection close. The second
    // fault flushes D before exiting nonzero, proving that the parent received it.
    const original = actualChildProcess.spawn;
    let exitCode: number | null | undefined;
    let output = '';
    const spawn = vi.mocked(childProcess.spawn);
    spawn.mockClear();
    if (failure === 'reply-lost' || failure === 'abnormal-after-reply')
      spawn.mockImplementationOnce((command, args, options) => {
        const inject =
          failure === 'reply-lost'
            ? `const write = process.stdout.write.bind(process.stdout);
             process.stdout.write = (chunk, ...args) => {
               if (typeof chunk === 'string' && chunk.startsWith('D')) {
                 require('node:fs').writeSync(1, 'F\\n');
                 process.kill(process.pid, 'SIGKILL');
               }
               return write(chunk, ...args);
             };`
            : `const exit = process.exit.bind(process);
             process.exit = code => exit(code === 0 ? 86 : code);`;
        const modified = [...args!];
        modified[modified.length - 1] = inject + modified[modified.length - 1];
        const child = original(command, modified, options);
        child.on('close', (code) => {
          exitCode = code;
        });
        child.stdout!.on('data', (chunk: Buffer) => {
          output += chunk.toString('utf8');
        });
        return child;
      });
    try {
      const work = store.consoleSQL(
        id,
        { document: '', id: '' },
        `UPDATE ${table} SET TITLE=TITLE||'+' RETURNING TITLE`,
        true,
        { authorize: () => failure !== 'rolled-back' },
      );
      if (failure === 'reply-lost') {
        const error = await work.catch((error: unknown) => error);
        expect(error).toBeInstanceOf(ConsoleProcessError);
        expect(error).toMatchObject({ status: 503, outcome: 'commit-uncertain' });
        expect((error as Error).message).toContain('変更が確定した可能性');
        expect((error as Error).message).toContain('データを確認してから再実行');
        expect((error as Error).message).not.toContain('取り消されました');
      } else if (failure === 'rolled-back') {
        await expect(work).rejects.toMatchObject({
          status: 422,
          outcome: 'rolled-back',
          message: expect.stringContaining('認証'),
        });
      } else if (cleanupFailure) {
        await expect(work).rejects.toMatchObject({
          status: 503,
          outcome: 'committed',
          message: expect.stringContaining('更新は確定しました'),
        });
      } else {
        // This is also the owner UI's existing successful/committed diagnostic:
        // the update count and RETURNING rows, never a false rollback error.
        expect(await work).toMatchObject({ updateCount: '2', rows: [['first+'], ['second+']] });
      }
      expect(spawn).toHaveBeenCalledTimes(1);
      if (failure === 'reply-lost') {
        expect(output.split('\n')).toContain('F');
        expect(output.split('\n').some((line) => line.startsWith('D'))).toBe(false);
      } else if (failure === 'abnormal-after-reply') {
        expect(exitCode).toBe(86);
        expect(output.split('\n').some((line) => line.startsWith('D'))).toBe(true);
      }
      spawn.mockRestore();
      const changed = failure !== 'rolled-back';
      db.exec('BEGIN IMMEDIATE');
      expect(db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).toEqual(
        before.map((row) => ({ ...row, TITLE: String(row.TITLE) + (changed ? '+' : '') })),
      );
      expect(otherTables()).toEqual(protectedBefore);
      db.exec('COMMIT');
      expect(frame.db.isOpen).toBe(!changed);
      expect(reservedDuringCleanup).toBe(changed);
      expect(frames.size).toBe(changed ? 0 : 1);
      expect(titles()).toEqual(changed ? ['first+', 'second+'] : ['first', 'second']);
      expect(
        store.applicationAggregate(id, f.edit.id, f.key).header.values[f.header.id + '.TITLE'],
      ).toBe(changed ? 'first+' : 'first');
      // Reservation and OS writer locks are both released before a successor.
      expect(await store.consoleSQL(id, { document: '', id: '' }, 'SELECT 1', false)).toMatchObject(
        {
          rows: [['1']],
        },
      );
    } finally {
      spawn.mockRestore();
      cleanup.mockRestore();
      if (db.isTransaction) db.exec('ROLLBACK');
      if (cleanupFailure) await expect(store.closeExecutions()).rejects.toThrow('disposal failed');
      else await store.closeExecutions();
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
