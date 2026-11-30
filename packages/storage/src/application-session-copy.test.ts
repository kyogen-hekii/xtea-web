import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { expect, test } from 'vitest';
import { sessionCopyFixture } from '../../../tests/fixtures/session-copy';
import { ProjectStore } from './index';

async function setup(
  workspace: boolean,
  body: (
    f: ReturnType<typeof sessionCopyFixture> & {
      start: (p?: Record<string, string>) => ReturnType<ProjectStore['startExecution']>;
      label: (id: string, cat?: string) => string | number | boolean | null | undefined;
      extra: () => unknown;
    },
  ) => Promise<void>,
  configure?: (f: ReturnType<typeof sessionCopyFixture>) => void,
) {
  const f = sessionCopyFixture();
  configure?.(f);
  const dir = mkdtempSync(join(tmpdir(), 'xtea-session-copy-'));
  const store = new ProjectStore(dir);
  if (workspace) store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'Session table copy' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    function seed(functionId: string, values: Record<string, string>) {
      store.writeApplicationRecord(id, functionId, 'create', { definitionRevision: 1, values });
    }
    seed(f.input.id, { ID: '1', CAT: 'A', LABEL: 'one' });
    seed(f.input.id, { ID: '2', CAT: 'A', LABEL: "O'Brien" });
    seed(f.input.id, { ID: '3', CAT: 'B', LABEL: 'three' });
    seed(f.output.id, { ID: '2', CAT: 'A', LABEL: 'old', EXTRA: 'preserve on merge' });
    const read = (ID: string, CAT: string) =>
      store.applicationRecord(id, f.output.id, { ID, CAT }, 'reader').values;
    await body({
      ...f,
      start: (parameters = {}) =>
        store.startExecution(
          id,
          f.run.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters },
          'writer',
        ),
      label: (ID, CAT = 'A') => read(ID, CAT)[f.target.id + '.LABEL'],
      extra: () => read('2', 'A')[f.target.id + '.EXTRA'],
    });
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
}

test.each([false, true])(
  'copy uses Session checkpoints, including composite keys and manual rollback (workspace=%s)',
  async (workspace) => {
    await setup(workspace, async ({ start, label, extra }) => {
      const failed = await start({ MODE: 'ADD', EACH: 'T' });
      expect(failed, failed.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COPIED: -1, SIZE: '30' },
      });
      expect(label('1')).toBe('one');
      expect(label('2')).toBe('old');
      expect(() => label('3', 'B')).toThrow();
      const rolledBack = await start({ MODE: 'MERGE', END: 'rollback' });
      expect(rolledBack, rolledBack.error).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { COPIED: 3 },
      });
      expect(label('2')).toBe('old');
      const merged = await start({ MODE: 'MERGE', END: 'commit' });
      expect(merged, merged.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COPIED: 3 },
      });
      expect(label('2')).toBe("O'Brien");
      expect(extra()).toBe('preserve on merge');
      expect(label('3', 'B')).toBe('three');
      const truncated = await start({ MODE: 'REPLACE', EACH: 'T', COUNT: '1' });
      expect(truncated).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringContaining('順序未指定'),
      });
      expect(extra()).toBe('preserve on merge');
      const replaced = await start({ MODE: 'REPLACE', EACH: 'T', COUNT: '3' });
      expect(replaced, replaced.error).toMatchObject({
        status: 'completed',
        commits: 4,
        result: { COPIED: 3 },
      });
      expect(label('1')).toBe('one');
      expect(label('2')).toBe("O'Brien");
      expect(extra()).toBeNull();
    });
  },
);

test('metadata includes virtual fields, keeps native lexical digits, and never queries SQLite columns', () => {
  const f = sessionCopyFixture('META');
  const label = f.source.fields[2]!;
  label.virtual = true;
  Object.assign(label.attributes, { Decimal: '00', Size: '+030', Type: 'VARCHAR' });
  const db = new DatabaseSync(':memory:');
  try {
    bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
    const api = sessionApi(db, f.document);
    expect(api.getTableName!(f.source.id)).toBe('入力');
    expect(api.getFieldName!(f.source.id, label.id)).toBe('名称');
    expect(api.getFieldType!(f.source.id, label.id)).toBe('VARCHAR');
    expect(api.getFieldSize!(f.source.id, label.id)).toBe('+030');
    expect(api.getFieldDecimal!(f.source.id, label.id)).toBe('00');
    expect(api.getFieldName!(f.source.id, 'missing')).toBe('');
    expect(api.getTableName!('missing')).toBe('');
    label.size = 41;
    expect(api.getFieldSize!(f.source.id, label.id)).toBe('41');
  } finally {
    db.close();
  }
});

test('ADD without commit-each rewinds the already copied prefix on failure', async () => {
  await setup(true, async ({ start, label }) => {
    const failed = await start({ MODE: 'ADD', END: 'commit' });
    expect(failed, failed.error).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { COPIED: -1 },
    });
    expect(() => label('1')).toThrow();
    expect(label('2')).toBe('old');
  });
});

test('schema mismatches and Derby compression never clear target data', async () => {
  await setup(
    true,
    async ({ start, label }) => {
      const refused = await start({ MODE: 'REPLACE', EACH: 'T' });
      expect(refused, refused.error).toMatchObject({
        status: 'completed',
        commits: 0,
        result: { COPIED: -1 },
      });
      expect(label('2')).toBe('old');
    },
    (f) => {
      f.target.fields.find((field) => field.id === 'LABEL')!.type = 'CHAR';
    },
  );
  await setup(
    true,
    async ({ start, label }) => {
      const refused = await start();
      expect(refused).toMatchObject({
        status: 'failed',
        commits: 0,
        error: expect.stringMatching(/compressTable.*Derby/),
      });
      expect(label('2')).toBe('old');
    },
    (f) => {
      f.run.scripts[0]!.text = `try { session.compressTable('${f.target.id}'); } catch (e) {}`;
    },
  );
});
