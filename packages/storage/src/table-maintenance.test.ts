import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newField, type MaintenanceCommand, type RecordValues } from '@xtea/model';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier } from './application-store';
import { maintenanceFixture } from '../../../tests/fixtures/table-maintenance';
import { importedApplyDefinition } from '../../../tests/fixtures/application-apply';

async function withProject(work: (f: ReturnType<typeof setup>) => void, withDefault = false) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-maint-'));
  const store = new ProjectStore(root);
  try {
    const fixture = setup(root, store, withDefault);
    try {
      work(fixture);
    } finally {
      fixture.db.close();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}
function setup(root: string, store: ProjectStore, withDefault: boolean) {
  const project = store.create({ name: 'Maintenance records' }).id;
  const fixture = maintenanceFixture();
  const { definition, document, table } = fixture;
  if (withDefault) table.fields.find((f) => f.id === 'MEMO')!.attributes.Default = "'初期値'";
  store.saveApplication(project, 0, definition);
  store.applyApplication(project, 1, document.id);
  const db = new DatabaseSync(join(root, project, 'data.sqlite3'));
  const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
  const target = { document: document.id, table: table.id, definitionRevision: 1 };
  const query = { ...target, order: [], filter: [], offset: 0 };
  const command = (input: MaintenanceCommand) => store.maintenanceCommand(project, input);
  const create = (values: RecordValues) => command({ ...target, operation: 'create', values });
  const browse = () => store.maintenanceBrowse(project, query);
  return { ...fixture, project, store, db, physical, target, query, command, create, browse };
}
const price = '12345678901234567890.0001';

test('per-field DEFAULT evaluates the physical clause on create and update, separately from NULL', () =>
  withProject((f) => {
    const key = { GROUP_ID: 'A', SEQ: '1' };
    f.command({ ...f.target, operation: 'create', values: key, defaults: ['MEMO'] });
    expect(f.browse().fields.find((item) => item.id === 'MEMO')?.hasDefault).toBe(true);
    const first = f.browse().rows[0]!;
    expect(first.values.MEMO).toBe('初期値');
    const update = { ...f.target, operation: 'update' as const, key, revision: first.revision };
    expect(() => f.command({ ...update, values: { MEMO: null }, defaults: ['MEMO'] })).toThrow(
      '重複',
    );
    f.command({ ...update, values: { MEMO: null } });
    const second = f.browse().rows[0]!;
    expect(second.values.MEMO).toBeNull();
    expect(() => f.command({ ...update, values: {}, defaults: ['MEMO'] })).toThrow('変更');
    f.command({ ...update, revision: second.revision, values: {}, defaults: ['MEMO'] });
    expect(f.browse().rows[0]!.values.MEMO).toBe('初期値');
    const history = f.browse().history;
    expect(history).toHaveLength(3);
    expect(history[0]?.statements).toEqual([
      expect.stringMatching(/^UPDATE OR ABORT .* SET "MEMO"=\?.* WHERE/),
    ]);
    expect(history[0]?.statements.join('')).not.toContain('初期値');
  }, true));

test('modeled defaults refuse malformed stored values rather than silently padding them', () =>
  withProject((f) => {
    f.db.exec(`DROP TABLE ${f.physical}; CREATE TABLE ${f.physical} (
      GROUP_ID TEXT NOT NULL, SEQ INTEGER NOT NULL, PRICE TEXT DEFAULT '5', MEMO TEXT,
      UPDCOUNTER INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (GROUP_ID, SEQ)) STRICT;`);
    const values = { GROUP_ID: 'a', SEQ: '1' };
    for (const defaults of [[], ['PRICE']])
      expect(() => f.command({ ...f.target, operation: 'create', values, defaults })).toThrow(
        'DEFAULTの値',
      );
    expect(f.browse()).toMatchObject({ rows: [], history: [] });
    f.create({ ...values, PRICE: null });
    expect(f.browse().rows[0]?.values.PRICE).toBeNull();
  }));

test('maintenance SQL predicates use typed comparisons and refuse statements and subqueries', async () => {
  await withProject(({ store, project, command, target, query, browse }) => {
    for (const [seq, value] of [
      ['1', '1.0000'],
      ['2', price],
      ['3', null],
    ] as const)
      command({
        ...target,
        operation: 'create',
        values: { GROUP_ID: 'A', SEQ: seq, PRICE: value },
      });
    const select = (whereText: string) => store.maintenanceBrowse(project, { ...query, whereText });
    expect(select('WHERE PRICE > 1.01 OR PRICE IS NULL').rows.map((r) => r.key.SEQ)).toEqual([
      '2',
      '3',
    ]);
    for (const refused of ['SEQ > 0; DELETE FROM anything', 'EXISTS (SELECT 1 FROM missing)'])
      expect(() => select(refused)).toThrow('Select Where');
    expect(browse().rows).toHaveLength(3);
  });
});

test('Order By text shares exact ordering with the range preview', async () => {
  await withProject(({ store, project, create, target, query }) => {
    create({ GROUP_ID: 'A', SEQ: '1', PRICE: '2.0000' });
    create({ GROUP_ID: 'A', SEQ: '2', PRICE: price });
    const orderText = 'ORDER BY "PRICE" DESC, SEQ ASC';
    expect(
      store.maintenanceBrowse(project, { ...query, orderText }).rows.map((r) => r.key.SEQ),
    ).toEqual(['2', '1']);
    expect(
      store.maintenancePreview(project, {
        ...target,
        filter: [],
        order: [],
        orderText,
        range: { offset: 0, count: 1 },
      }).entries[0]?.before.SEQ,
    ).toBe('2');
    const expression = 'COALESCE(PRICE, 0) + 1 DESC, SEQ';
    expect(
      store
        .maintenanceBrowse(project, { ...query, orderText: expression })
        .rows.map((r) => r.key.SEQ),
    ).toEqual(['2', '1']);
    expect(
      store
        .maintenancePreview(project, {
          ...target,
          order: [],
          filter: [],
          orderText: expression,
          range: { offset: 0, count: 2 },
          numbering: { field: 'SEQ', start: '11', step: '-2' },
        })
        .entries.map((row) => row.after.SEQ),
    ).toEqual(['11', '9']);
    for (const orderText of ['(SELECT SEQ FROM nowhere)', 'SEQ; SELECT 1', 'SEQ,'])
      expect(() => store.maintenanceBrowse(project, { ...query, orderText })).toThrow();
  });
});

test('an imported definition uses the same maintenance model for binary values, distinct from NULL and empty', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-maint-import-'));
  const store = new ProjectStore(root);
  try {
    const project = store.create({ name: 'Imported maintenance' }).id;
    const definition = importedApplyDefinition();
    const document = definition.documents.find((d) => d.kind === 'runtime')!;
    const table = document.tables[0]!;
    store.saveApplication(project, 0, definition);
    store.applyApplication(project, 1, document.id);
    const target = { document: document.id, table: table.id, definitionRevision: 1 };
    store.maintenanceCommand(project, {
      ...target,
      operation: 'create',
      values: { SKU: 'xyz', QTY: '2.00' },
    });
    const db = new DatabaseSync(join(root, project, 'data.sqlite3'));
    try {
      const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
      db.exec(`UPDATE ${physical} SET PHOTO=x'FFFF00'`);
      const view = store.maintenanceBrowse(project, {
        ...target,
        order: [],
        filter: [],
        offset: 0,
      });
      const [row] = view.rows;
      expect(view.omitted).not.toContain('PHOTO');
      expect(row!.values.PHOTO).toBe('//8A');
      expect(view.fields.find((field) => field.id === 'PHOTO')?.binary).toBe(true);
      const command = {
        ...target,
        operation: 'update' as const,
        key: row!.key,
        revision: row!.revision,
      };
      expect(() =>
        store.maintenanceCommand(project, { ...command, values: { PHOTO: 'not Base64' } }),
      ).toThrow('Base64');
      store.maintenanceCommand(project, {
        ...target,
        operation: 'update',
        key: row!.key,
        revision: row!.revision,
        values: { MEMO: '保存' },
      });
      expect(db.prepare(`SELECT HEX(PHOTO) AS bytes, MEMO FROM ${physical}`).get()).toEqual({
        bytes: 'FFFF00',
        MEMO: '保存',
      });
      expect(() =>
        store.maintenanceCommand(project, { ...command, values: { PHOTO: '' } }),
      ).toThrow('変更');
      const latest = () =>
        store.maintenanceBrowse(project, { ...target, order: [], filter: [], offset: 0 }).rows[0]!;
      store.maintenanceCommand(project, {
        ...command,
        revision: latest().revision,
        values: { PHOTO: '' },
      });
      expect(latest().values.PHOTO).toBe('');
      store.maintenanceCommand(project, {
        ...command,
        revision: latest().revision,
        values: { PHOTO: null },
      });
      expect(latest().values.PHOTO).toBeNull();
    } finally {
      db.close();
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('typed composite-key CRUD shares row versions with runtime and commits audit atomically', () =>
  withProject((f) => {
    expect(f.store.maintenanceTables(f.project)).toMatchObject({
      revision: 1,
      tables: [{ id: f.table.id }],
    });
    f.create({ GROUP_ID: 'a', SEQ: '9007199254740993', PRICE: price, MEMO: null });
    const [row] = f.browse().rows;
    expect(row).toMatchObject({
      key: { GROUP_ID: 'a', SEQ: '9007199254740993' },
      values: { PRICE: price, MEMO: null },
    });
    expect(() => f.create({ ...row!.key, PRICE: '1.00001' })).toThrow();
    expect(() => f.create({ ...row!.key })).toThrow(/重複/);
    expect(() =>
      f.command({
        ...f.target,
        operation: 'update',
        key: row!.key,
        revision: row!.revision,
        values: { SEQ: '1' },
      }),
    ).toThrow(/項目/);
    expect(f.browse().history).toHaveLength(1);
    const oldRuntime = f.store.applicationRecord(f.project, f.edit.id, row!.key);
    const list = () =>
      f.store.applicationList(f.project, f.list.id, { refresh: 'maintenance-shared' }).records;
    const beforeListing = list();
    expect(beforeListing).toHaveLength(1);
    f.command({
      ...f.target,
      operation: 'update',
      key: row!.key,
      revision: row!.revision,
      values: { MEMO: '' },
    });
    expect(f.browse().rows[0]!.values.MEMO).toBe('');
    expect(list()[0]).toMatchObject({ values: { [f.table.id + '.MEMO']: '' } });
    expect(list()[0]!.revision).not.toBe(beforeListing[0]!.revision);
    expect(() =>
      f.store.writeApplicationRecord(f.project, f.edit.id, 'update', {
        key: oldRuntime.key,
        revision: oldRuntime.revision,
        definitionRevision: 1,
        values: { PRICE: '1.5000' },
      }),
    ).toThrow();
    const offer = f.browse().rows[0]!;
    const runtime = f.store.applicationRecord(f.project, f.edit.id, offer.key);
    f.store.writeApplicationRecord(f.project, f.edit.id, 'update', {
      key: runtime.key,
      revision: runtime.revision,
      definitionRevision: 1,
      values: { PRICE: '2.5000' },
    });
    const remove = {
      ...f.target,
      operation: 'delete' as const,
      key: offer.key,
      revision: offer.revision,
    };
    expect(() => f.command(remove)).toThrow(/変更されました/);
    expect(f.browse().history).toHaveLength(2);
    f.command({ ...remove, revision: f.browse().rows[0]!.revision });
    expect(f.browse().rows).toHaveLength(0);
    expect(f.browse().history.map((row) => row.operation)).toEqual([
      'maintenance-delete',
      'maintenance-update',
      'maintenance-create',
    ]);
  }));

test('exact range order, out-of-range refusal, stale previews, conflicts, and overlapping renumber', () =>
  withProject((f) => {
    f.create({ GROUP_ID: 'a', SEQ: '1', PRICE: price });
    f.create({ GROUP_ID: 'a', SEQ: '2', PRICE: '2.0000' });
    f.create({ GROUP_ID: 'a', SEQ: '3', PRICE: null });
    const plan = {
      ...f.target,
      order: [{ field: 'PRICE', direction: 'asc' as const }],
      filter: [],
      range: { offset: 1, count: 2 },
      numbering: { field: 'SEQ', start: '1', step: '1' },
    };
    const preview = (input = plan) => f.store.maintenancePreview(f.project, input);
    const apply = (token: string, input = plan) =>
      f.command({ ...input, operation: 'renumber', preview: token });
    expect(preview().entries).toEqual([
      {
        position: 2,
        before: { GROUP_ID: 'a', SEQ: '2' },
        after: { GROUP_ID: 'a', SEQ: '1' },
        conflict: false,
        numbering: { field: 'SEQ', before: '2', after: '1' },
      },
      {
        position: 3,
        before: { GROUP_ID: 'a', SEQ: '1' },
        after: { GROUP_ID: 'a', SEQ: '2' },
        conflict: false,
        numbering: { field: 'SEQ', before: '1', after: '2' },
      },
    ]);
    expect(() => preview({ ...plan, range: { offset: 1, count: 3 } })).toThrow(/範囲/);
    expect(() =>
      preview({ ...plan, numbering: { ...plan.numbering, start: '9223372036854775808' } }),
    ).toThrow();
    const collision = { ...plan, numbering: { ...plan.numbering, start: '3' } };
    expect(preview(collision).entries[0]!.conflict).toBe(true);
    expect(() => apply(preview(collision).token, collision)).toThrow(/重複/);
    const old = preview().token;
    // Simulates an independent SQL tool that does not bump application versions.
    f.db.exec(`UPDATE ${f.physical} SET MEMO='outside' WHERE SEQ=1`);
    expect(() => apply(old)).toThrow(/変更されました/);
    expect(f.browse().history).toHaveLength(3);
    expect(apply(preview().token)).toEqual({ changed: 2, reclaimedBytes: null });
    expect(f.browse().rows.map((r) => [r.key.SEQ, r.values.PRICE, r.values.MEMO])).toEqual([
      ['1', '2.0000', null],
      ['2', price, 'outside'],
      ['3', null, null],
    ]);
    expect(
      f.store
        .maintenanceBrowse(f.project, { ...f.query, filter: [{ field: 'PRICE', value: '2' }] })
        .rows.map((r) => r.key.SEQ),
    ).toEqual(['1']);
  }));

test('integer non-key renumber uses in-place updates and rolls back on a late constraint', () =>
  withProject((f) => {
    f.table.fields.push({ ...newField('RANK', 'Rank'), type: 'INTEGER', size: 9 });
    f.store.saveApplication(f.project, 1, f.definition);
    f.store.applyApplication(f.project, 2, f.document.id);
    const target = { ...f.target, definitionRevision: 2 };
    for (const seq of ['1', '2', '3'])
      f.command({ ...target, operation: 'create', values: { GROUP_ID: 'a', SEQ: seq, RANK: seq } });
    f.db.exec(`CREATE UNIQUE INDEX unique_rank ON ${f.physical}(RANK)`);
    const input = {
      ...f.query,
      ...target,
      range: { offset: 0, count: 2 },
      numbering: { field: 'RANK', start: '4', step: '-1' },
    };
    const browse = () => f.store.maintenanceBrowse(f.project, { ...f.query, ...target });
    const before = browse();
    const preview = () => f.store.maintenancePreview(f.project, input);
    const apply = (token: string) => f.command({ ...input, operation: 'renumber', preview: token });
    expect(preview().entries[0]).toMatchObject({
      before: { SEQ: '1' },
      after: { SEQ: '1' },
      numbering: { before: '1', after: '4' },
    });
    expect(() => apply(preview().token)).toThrow(/物理制約/);
    expect(browse()).toEqual(before);
    input.numbering.start = '6';
    expect(apply(preview().token).changed).toBe(2);
    expect(browse().rows.map(({ key, values }) => [key.SEQ, values.RANK])).toEqual([
      ['1', '6'],
      ['2', '5'],
      ['3', '3'],
    ]);
  }));

test('table-local repacking retains rowids, unmanaged indexes and unrelated pages, and refuses a dependent view', () =>
  withProject((f) => {
    f.create({ GROUP_ID: 'a', SEQ: '1', MEMO: 'kept' });
    f.db.exec(`UPDATE ${f.physical} SET rowid=74;
      CREATE INDEX preserve_index ON ${f.physical}(length(MEMO)) WHERE MEMO IS NOT NULL;
      CREATE TABLE unrelated (TXT TEXT); INSERT INTO unrelated(rowid, TXT) VALUES (9,'elsewhere');`);
    const unrelated = () =>
      f.db.prepare("SELECT rootpage,sql FROM sqlite_schema WHERE name='unrelated'").get();
    const expected = unrelated();
    const before = f.browse();
    const compact = () =>
      f.command({ ...f.target, operation: 'compact', confirmed: true, scope: 'table' });
    f.db.exec(`CREATE VIEW watching AS SELECT MEMO FROM ${f.physical}`);
    expect(compact).toThrow('ビュー');
    expect(f.browse()).toEqual(before);
    f.db.exec('DROP VIEW watching');
    expect(compact().reclaimedBytes).toBeGreaterThanOrEqual(0);
    expect(unrelated()).toEqual(expected);
    expect(f.db.prepare('SELECT rowid, TXT FROM unrelated').get()).toMatchObject({
      rowid: 9,
      TXT: 'elsewhere',
    });
    expect(f.db.prepare(`SELECT rowid FROM ${f.physical}`).get()?.rowid).toBe(74);
    expect(
      f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='preserve_index'").get()?.sql,
    ).toContain('WHERE MEMO IS NOT NULL');
    expect(f.browse()).toEqual(before);
  }));

test('late alternate constraint failure rolls back deletes, rows, versions and history; compaction preserves logical values', () =>
  withProject((f) => {
    f.create({ GROUP_ID: 'a', SEQ: '1', PRICE: price });
    f.create({ GROUP_ID: 'a', SEQ: '2', PRICE: '1.0000' });
    f.create({ GROUP_ID: 'a', SEQ: '-11', PRICE: null });
    f.db.exec(`CREATE UNIQUE INDEX check_abs ON ${f.physical}(abs(SEQ));
    CREATE TABLE padding(data BLOB);
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
      INSERT INTO padding SELECT zeroblob(4000) FROM n;
    DELETE FROM padding;`);
    const before = f.browse();
    const input = {
      ...f.target,
      order: [],
      filter: [],
      range: { offset: 1, count: 2 },
      numbering: { field: 'SEQ', start: '10', step: '1' },
    };
    const plan = f.store.maintenancePreview(f.project, input);
    expect(plan.entries.every((entry) => !entry.conflict)).toBe(true);
    expect(() => f.command({ ...input, operation: 'renumber', preview: plan.token })).toThrow(
      /物理制約/,
    );
    expect(f.browse()).toEqual(before);
    const vacuum = f.command({ ...f.target, operation: 'compact', confirmed: true });
    expect(vacuum.reclaimedBytes).toBeGreaterThan(0);
    expect(f.browse()).toEqual(before);
  }));

test('refuses triggers, cascading relationships, stale active revisions and forged read-only targets', () =>
  withProject((f) => {
    f.create({ GROUP_ID: 'a', SEQ: '1' });
    const row = f.browse().rows[0]!;
    const remove = {
      ...f.target,
      operation: 'delete' as const,
      key: row.key,
      revision: row.revision,
    };
    f.db.exec(
      `CREATE TABLE child (G TEXT, N INTEGER, FOREIGN KEY (G,N) REFERENCES ${f.physical}(GROUP_ID,SEQ) ON DELETE CASCADE); INSERT INTO child VALUES ('a   ',1);`,
    );
    expect(() => f.command(remove)).toThrow(/外部キー/);
    f.db.exec(
      `DROP TABLE child; CREATE TRIGGER abandon BEFORE DELETE ON ${f.physical} BEGIN SELECT RAISE(IGNORE); END;`,
    );
    expect(() => f.command(remove)).toThrow(/トリガー/);
    f.db.exec(
      `DROP TRIGGER abandon; CREATE TRIGGER lose_audit BEFORE INSERT ON xtea_app_history BEGIN SELECT RAISE(IGNORE); END;`,
    );
    expect(() => f.command(remove)).toThrow(/保守ログにトリガー/);
    f.db.exec('DROP TRIGGER lose_audit');
    f.db.exec(`INSERT INTO ${f.physical} (GROUP_ID, SEQ) VALUES ('a', 1)`);
    expect(() => f.browse()).toThrow(/一次キーが定義された型/);
    f.db.exec(`DELETE FROM ${f.physical} WHERE GROUP_ID='a'`);
    expect(f.browse().rows).toEqual([row]);
    expect(() => f.command({ ...remove, table: 'xtea_app_history' })).toThrow(/見つかりません/);
    f.store.saveApplication(f.project, 1, f.definition);
    f.store.applyApplication(f.project, 2, f.document.id);
    expect(() => f.command(remove)).toThrow(/変更されました/);
  }));
