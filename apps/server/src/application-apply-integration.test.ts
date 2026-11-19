import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newFunction, newTable, type LegacyDataExport } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import {
  authoredApplyDefinition,
  importedApplyXml,
} from '../../../tests/fixtures/application-apply';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';
import * as syntax from '../../../packages/storage/src/application-script-syntax';

const json = (data: unknown, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(data),
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-o02-integration-'));
  const store = new ProjectStore(root);
  const app = createApp(store, ['http://localhost']);
  const id = store.create({ name: 'Application integration' }).id;
  return { root, store, app, id, base: '/api/projects/' + id };
}
const asset = {
  path: 'files/check.bin',
  name: 'check.bin',
  kind: 'attachment',
  mime: 'application/octet-stream',
  metadata: {},
  base64: Buffer.from([0, 1, 255]).toString('base64'),
};

test('large unselected start-rule drafts are editable without compiling on GET, PUT or automatic plans', async () => {
  const f = fixture();
  const definition = authoredApplyDefinition();
  const unrelated = newDocument('runtime', 'LargeDraft', 'Unselected draft');
  const fn = newFunction('LargeStart', newTable('Unused', 'Unused'), 'XF000');
  fn.table = '';
  fn.fields = [];
  fn.columns = [];
  fn.filters = [];
  fn.scripts = Array.from({ length: 48 }, (_, i) => ({
    id: `rule-${i}`,
    name: '',
    event: 'execute',
    phase: '',
    attributes: {},
    text: '/* ' + 'x'.repeat(8192) + ` */\nvar n${i}=;`,
  }));
  unrelated.functions = [fn];
  definition.documents.push(unrelated);
  const spy = vi.spyOn(syntax, 'compileScriptSyntax');
  try {
    const saved = await f.app.request(
      f.base + '/application',
      json({ revision: 0, definition }, 'PUT'),
    );
    expect(saved.status).toBe(200);
    const state = await saved.json();
    expect(
      state.plans.find((p: { documentId: string }) => p.documentId === 'LargeDraft').planToken,
    ).toBeTruthy();
    const [read, other, selected] = await Promise.all([
      f.app.request(f.base + '/application'),
      f.app.request(f.base + '/assets'),
      f.app.request(f.base + '/application/plan/Journal'),
    ]);
    expect([read.status, other.status, selected.status]).toEqual([200, 200, 200]);
    const readDraft = (await read.json()).definition.documents.find(
      (doc: { id: string }) => doc.id === unrelated.id,
    );
    expect(
      readDraft.functions
        .find((ruleOwner: { id: string }) => ruleOwner.id === fn.id)
        .scripts.map((rule: { text: string }) => rule.text),
    ).toEqual(fn.scripts.map(({ text }) => text));
    expect((await selected.json()).blockingIssues).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(syntax.scriptSyntaxActivity()).toEqual({ active: 0, running: 0 });
    // Fix just one draft source and save again without applying the large document.
    fn.scripts[0]!.text = 'void 0;';
    const edited = await f.app.request(
      f.base + '/application',
      json({ revision: 1, definition }, 'PUT'),
    );
    expect(edited.status).toBe(200);
    expect((await edited.json()).revision).toBe(2);
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test('issued inspections survive application/asset reads, but still reject actual asset changes', async () => {
  const f = fixture();
  const saved = await (
    await f.app.request(
      f.base + '/application',
      json(
        {
          revision: 0,
          definition: authoredApplyDefinition(),
        },
        'PUT',
      ),
    )
  ).json();
  const token = saved.plans[0].planToken;
  expect((await f.app.request(f.base + '/application')).status).toBe(200);
  expect((await f.app.request(f.base + '/assets')).status).toBe(200);
  expect((await f.app.request(f.base + '/assets/portable')).status).toBe(200);
  const inspected = await (await f.app.request(f.base + '/application/plan/Journal')).json();
  expect(inspected.planToken).toBe(token);
  expect(
    (
      await f.app.request(
        f.base + '/application/apply',
        json({
          revision: 1,
          documentId: 'Journal',
          planToken: token,
        }),
      )
    ).status,
  ).toBe(200);
  const before = await (await f.app.request(f.base + '/application/plan/Journal')).json();
  expect(
    (await f.app.request(f.base + '/assets', json({ revision: 0, asset }, 'PUT'))).status,
  ).toBe(200);
  expect(
    (
      await f.app.request(
        f.base + '/application/apply',
        json({
          revision: 1,
          documentId: 'Journal',
          planToken: before.planToken,
        }),
      )
    ).status,
  ).toBe(409);
  expect(f.store.application(f.id).activeRevision).toBe(1);
  expect(f.store.projectAsset(f.id, asset.path)).toEqual(asset);
});

test('portable restoration requires its own explicit inspection, never reuses the prior save-response plan', async () => {
  const f = fixture();
  const definition = authoredApplyDefinition();
  const saved = await (
    await f.app.request(f.base + '/application', json({ revision: 0, definition }, 'PUT'))
  ).json();
  const restored = await f.app.request(
    f.base + '/assets/portable',
    json(
      {
        revision: 0,
        definitionRevision: 1,
        bundle: { format: 'xtea-project-assets', version: 1, definition, assets: [asset] },
      },
      'PUT',
    ),
  );
  expect(restored.status, await restored.text()).toBe(200);
  expect(
    (
      await f.app.request(
        f.base + '/application/apply',
        json({ revision: 2, documentId: 'Journal' }),
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await f.app.request(
        f.base + '/application/apply',
        json({
          revision: 2,
          documentId: 'Journal',
          planToken: saved.plans[0].planToken,
        }),
      )
    ).status,
  ).toBe(409);
  const inspected = await (await f.app.request(f.base + '/application/plan/Journal')).json();
  expect(
    (
      await f.app.request(
        f.base + '/application/apply',
        json({
          revision: 2,
          documentId: 'Journal',
          planToken: inspected.planToken,
        }),
      )
    ).status,
  ).toBe(200);
  expect(f.store.application(f.id).activeRevision).toBe(2);
  expect(f.store.projectAsset(f.id, asset.path)).toEqual(asset);
});

test('first imported publication adopts matching physical tables without needless replacement, preserving all values/rowids/constraints/audit', async () => {
  const f = fixture();
  const imported = await (
    await f.app.request(
      '/api/imports',
      json({
        name: 'Imported stock',
        files: [
          {
            name: 'stock.xeaf',
            base64: Buffer.from(importedApplyXml).toString('base64'),
          },
        ],
      }),
    )
  ).json();
  const base = '/api/projects/' + imported.project.id;
  const data: LegacyDataExport = {
    format: 'xtea-department-data',
    version: 1,
    source: {
      database: 'Apache Derby',
      databaseVersion: '1',
      schema: 'BUSINESS',
      definitionSha256: createHash('sha256').update(importedApplyXml).digest('hex'),
      snapshotSha256: 'a'.repeat(64),
    },
    tables: [
      {
        name: 'STOCK',
        columns: [
          { name: 'SKU', type: 'VARCHAR', size: 16, scale: 0, nullable: false },
          { name: 'QTY', type: 'DECIMAL', size: 20, scale: 2, nullable: false },
          { name: 'PHOTO', type: 'VARCHAR FOR BIT DATA', size: 100, scale: 0, nullable: true },
          { name: 'MEMO', type: 'VARCHAR', size: 100, scale: 0, nullable: true },
          { name: 'UPDCOUNTER', type: 'INTEGER', size: 10, scale: 0, nullable: true },
        ],
        primaryKey: ['SKU'],
        rows: [['stock', '999999999999999999.12', 'AAH/', null, '7']],
      },
    ],
  };
  const loaded = await f.app.request(
    base + '/legacy-data',
    json({ base64: Buffer.from(JSON.stringify(data)).toString('base64') }),
  );
  expect(loaded.status, await loaded.text()).toBe(201);
  const state = await (await f.app.request(base + '/application')).json();
  expect(
    (
      await f.app.request(
        base + '/application',
        json({ revision: 0, definition: state.definition }, 'PUT'),
      )
    ).status,
  ).toBe(200);
  const db = new DatabaseSync(join(f.root, imported.project.id, 'data.sqlite3'));
  try {
    // Matching SQLite affinity never exempts imported rows from declared widths.
    db.prepare('UPDATE legacy_STOCK SET MEMO=?').run('x'.repeat(101));
    const invalid = await (
      await f.app.request(base + '/application/plan/' + state.definition.documents[0].id)
    ).json();
    expect(invalid.changes.flatMap((change: { errors: string[] }) => change.errors).join()).toMatch(
      /桁数/,
    );
    expect(
      (
        await f.app.request(
          base + '/application/apply',
          json({
            revision: 1,
            documentId: state.definition.documents[0].id,
            planToken: invalid.planToken,
          }),
        )
      ).status,
    ).toBe(422);
    expect(f.store.application(imported.project.id).activeRevision).toBeNull();
    expect(db.prepare('SELECT MEMO FROM legacy_STOCK').get()!.MEMO).toBe('x'.repeat(101));
    db.exec('UPDATE legacy_STOCK SET MEMO=NULL');
    db.exec(
      "ALTER TABLE legacy_STOCK ADD COLUMN extension TEXT CHECK(extension IS NULL OR extension='keep'); UPDATE legacy_STOCK SET rowid=20, extension='keep'; CREATE TABLE audit(value TEXT); CREATE TRIGGER stock_audit AFTER UPDATE OF MEMO ON legacy_STOCK BEGIN INSERT INTO audit VALUES(NEW.MEMO); END",
    );
    const physicalSchema = () =>
      db
        .prepare(
          "SELECT * FROM sqlite_schema WHERE tbl_name IN ('legacy_STOCK','audit') AND name NOT LIKE 'xtea_idx_%' ORDER BY type,name",
        )
        .all();
    const schema = physicalSchema();
    const rows = db.prepare('SELECT rowid,* FROM legacy_STOCK').all();
    const doc = state.definition.documents[0].id;
    const inspected = await (await f.app.request(base + '/application/plan/' + doc)).json();
    expect(inspected.changes.flatMap((change: { errors: string[] }) => change.errors)).toEqual([]);
    expect(inspected.changes.some((change: { destructive: boolean }) => change.destructive)).toBe(
      false,
    );
    expect(physicalSchema()).toEqual(schema);
    expect(db.prepare('SELECT rowid,* FROM legacy_STOCK').all()).toEqual(rows); // cancellation
    const applied = await f.app.request(
      base + '/application/apply',
      json({ revision: 1, documentId: doc, planToken: inspected.planToken }),
    );
    expect(applied.status, await applied.text()).toBe(200);
    expect(physicalSchema()).toEqual(schema);
    expect(db.prepare('SELECT rowid,* FROM legacy_STOCK').all()).toEqual(rows);
    expect(db.prepare('SELECT * FROM audit').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM xtea_schema_archives').all()).toEqual([]);
    expect(
      db
        .prepare('PRAGMA index_list(legacy_STOCK)')
        .all()
        .some((index) => String(index.name).startsWith('xtea_idx_')),
    ).toBe(true);
    expect(f.store.application(imported.project.id).definition.documents[0]!.sourceTree).toBe(
      state.definition.documents[0].sourceTree,
    );
    expect(() => db.exec("UPDATE legacy_STOCK SET extension='wrong'")).toThrow(/CHECK/);
    db.exec("UPDATE legacy_STOCK SET MEMO='after'");
    expect(db.prepare('SELECT * FROM audit').all()).toEqual([{ value: 'after' }]);
    expect(db.prepare('SELECT rowid,* FROM legacy_STOCK').all()).toEqual(
      rows.map((row) => ({ ...row, MEMO: 'after' })),
    );
  } finally {
    db.close();
  }
});
