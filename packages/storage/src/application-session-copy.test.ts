import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newField, newFunction } from '@xtea/model';
import { bindSession, newRuntimeSession, sessionApi } from './application-session';
import { expect, test } from 'vitest';
import { sessionCopyFixture } from '../../../tests/fixtures/session-copy';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';

async function setup(
  workspace: boolean,
  body: (
    f: ReturnType<typeof sessionCopyFixture> & {
      start: (p?: Record<string, string>) => ReturnType<ProjectStore['startExecution']>;
      reply: (
        state: Awaited<ReturnType<ProjectStore['startExecution']>>,
      ) => ReturnType<ProjectStore['replyExecution']>;
      label: (id: string, cat?: string) => string | number | boolean | null | undefined;
      extra: () => unknown;
      amount: () => unknown;
    },
  ) => Promise<void>,
  configure?: (f: ReturnType<typeof sessionCopyFixture>) => void,
  firstRow?: Record<string, string>,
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
    seed(f.input.id, { ID: '1', CAT: 'A', LABEL: 'one', ...firstRow });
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
      reply: (state) =>
        store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: true, values: {} },
          'writer',
        ),
      label: (ID, CAT = 'A') => read(ID, CAT)[f.target.id + '.LABEL'],
      extra: () => read('2', 'A')[f.target.id + '.EXTRA'],
      amount: () => read('1', 'A')[f.target.id + '.AMOUNT'],
    });
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
}

test.each([false, true])(
  'interactive XF200 rule can copy through its owning Session (workspace=%s)',
  async (workspace) => {
    await setup(
      workspace,
      async ({ start, reply, label }) => {
        const waiting = await start();
        expect(waiting.pending?.dialog.kind, waiting.error ?? waiting.logs.join('\n')).toBe(
          'record',
        );
        expect(waiting.commits).toBe(3);
        const result = await reply(waiting);
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.COPIED).toBe(3);
        expect(label('3', 'B')).toBe('three');
      },
      (f) => {
        f.input.scripts.push(
          headerRule(
            `
      const p=instance.parmMap;
      if(p.get('FROM_SCRIPT')) {
        const n=session.copyTableRecords('${f.source.id}','${f.target.id}','MERGE',0,true);
        instance.returnMap.put('COPIED',n);
        try {session.executeFunction('UnknownFunction',p);throw Error('not refused');}
        catch(e) { if(!/機能/.test(e.message) || !p.get('FROM_SCRIPT')) throw e; }
      }
    `,
            'AR',
          ),
        );
        f.run.scripts[0]!.text = `
      const p=instance.parmMap;p.put('FROM_SCRIPT',true);p.put('ID','1');p.put('CAT','A');p.put('INSTANCE_MODE','INQ');
      instance.returnMap.put('COPIED',session.executeFunction('${f.input.id}',p).get('COPIED'));
    `;
      },
    );
  },
);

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

test.each([false, true])(
  'nested XF000 copy admits lossless decimals and honors default checkpoints (workspace=%s)',
  async (workspace) => {
    const configure = ({
      document,
      run,
      source,
      target,
      input,
      output,
    }: ReturnType<typeof sessionCopyFixture>) => {
      for (const [table, fn] of [
        [source, input],
        [target, output],
      ] as const) {
        table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 18, scale: 2 });
        fn.fields.push({
          source: table.id + '.AMOUNT',
          caption: 'Amount',
          options: '',
          visible: true,
        });
      }
      const child = newFunction(run.id + '_CHILD', source, 'XF000');
      child.scripts = [
        {
          ...run.scripts[0]!,
          text: `
      instance.returnMap.put('n',session.copyTableRecords('${source.id}','${target.id}','REPLACE'));
    `,
        },
      ];
      run.scripts[0]!.text = `instance.returnMap.put('COPIED',session.executeFunction('${child.id}',null).get('n'));`;
      document.functions.push(child);
    };
    await setup(
      workspace,
      async ({ start, amount }) => {
        const result = await start();
        expect(result, result.error).toMatchObject({
          status: 'completed',
          commits: 4,
          result: { COPIED: 3 },
        });
        expect(amount()).toBe('3.25');
      },
      configure,
      { AMOUNT: '3.25' },
    );
    await setup(
      workspace,
      async ({ start, label }) => {
        const result = await start();
        expect(result).toMatchObject({
          status: 'failed',
          commits: 0,
          error: expect.stringMatching(/DECIMAL.*精度/),
        });
        expect(label('2')).toBe('old');
        expect(() => label('1')).toThrow();
      },
      configure,
      { AMOUNT: '1234567890123456.25' },
    );
  },
);

test.each([false, true])(
  'copy reads an applied SubDB snapshot with a physical table alias (workspace=%s)',
  async (workspace) => {
    const f = sessionCopyFixture('Mapped');
    f.source.attributes = { ...f.source.attributes, DB: 'READ', ModuleID: 'source_rows' };
    f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
    const dir = mkdtempSync(join(tmpdir(), 'xtea-session-copy-snapshot-'));
    const source = join(dir, 'snapshot.sqlite');
    const store = new ProjectStore(join(dir, 'projects'));
    if (workspace) store.enableSessionWorkspaceRoots();
    try {
      const db = new DatabaseSync(source);
      try {
        db.exec(
          "CREATE TABLE source_rows (ID INTEGER NOT NULL, CAT TEXT NOT NULL, LABEL TEXT, PRIMARY KEY(ID,CAT)); INSERT INTO source_rows VALUES(1,'A    ','from snapshot')",
        );
      } finally {
        db.close();
      }
      const before = readFileSync(source);
      const id = store.create({ name: 'Copy snapshot' }).id;
      store.saveApplication(id, 0, f.definition);
      store.bindSubDb(id, 'READ', source, f.document.id);
      store.applyApplication(id, 1, f.document.id);
      const result = await store.startExecution(
        id,
        f.run.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { MODE: 'ADD', END: 'commit' },
        },
        'writer',
      );
      expect(result, result.error).toMatchObject({
        status: 'completed',
        commits: 1,
        result: { COPIED: 1 },
      });
      expect(
        store.applicationRecord(id, f.output.id, { ID: '1', CAT: 'A' }, 'reader').values[
          f.target.id + '.LABEL'
        ],
      ).toBe('from snapshot');
      expect(readFileSync(source)).toEqual(before);
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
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
