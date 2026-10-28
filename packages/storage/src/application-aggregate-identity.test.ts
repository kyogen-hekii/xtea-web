import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { aggregateAdditionSchema, type AggregateWrite } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore, type RuntimeUser } from './index';
import type { RuntimeSession } from './application-session';
import { physicalTable, quoteIdentifier } from './application-store';
import { openDatabase } from './sqlite';

test('aggregate restore, row preview, addition and save reject every changed attribute under the same trusted ID', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-aggregate-identity-'));
  const identity: RuntimeUser = {
    ID: 'alice',
    Name: 'Alice',
    EmployeeNo: '007',
    EmailAddress: 'alice@example.test',
  };
  let current = { ...identity };
  const store = new ProjectStore(root, (_project, client) =>
    client === 'owner' ? current : undefined,
  );
  try {
    const model = rowAdditionFixture('Identity');
    const id = store.create({ name: 'Aggregate principal' }).id;
    store.saveApplication(id, 0, model.definition);
    store.applyApplication(id, 1, model.document.id);
    store.writeApplicationRecord(
      id,
      model.header.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { ...model.key, TITLE: 'before' },
      },
      'owner',
    );
    store.writeApplicationRecord(
      id,
      model.dictionary.id + '_CRUD',
      'create',
      {
        definitionRevision: 1,
        values: { STATE: 'Y', DESCRIPTION: 'available' },
      },
      'owner',
    );
    for (const row of model.candidates)
      store.writeApplicationRecord(
        id,
        model.source.id + '_CRUD',
        'create',
        { definitionRevision: 1, values: row },
        'owner',
      );
    const snapshot = store.applicationAggregate(id, model.edit.id, model.key, 'owner');
    const draft: Pick<AggregateWrite, 'header' | 'rows'> = {
      header: { ...model.key, TITLE: 'after' },
      rows: [],
    };
    const write: AggregateWrite = {
      ...draft,
      key: model.key,
      revision: snapshot.revision,
      definitionRevision: 1,
    };
    const rowId = randomUUID();
    const preview = {
      key: model.key,
      revision: snapshot.revision,
      rowId,
      version: 1,
      values: { SKU: 'MANUAL', EDITION: '9', LABEL: 'preview' },
    };
    const list = aggregateAdditionSchema.parse({
      action: 'list',
      key: model.key,
      revision: snapshot.revision,
      draft,
    });
    const sessions = Reflect.get(store, 'sessions') as Map<string, RuntimeSession>;
    const session = () => structuredClone(sessions.get('owner:' + id));
    // Capture local physical names before the deliberate legacy DB-tag test,
    // so the independent observer can verify the guarded shadow stayed intact.
    const initialDb = openDatabase(join(root, id, 'data.sqlite3'), true);
    let physical: string[];
    try {
      physical = model.document.tables.map((table) =>
        physicalTable(initialDb, model.document.id, table.id),
      );
    } finally {
      initialDb.close();
    }
    const database = () => {
      const db = openDatabase(join(root, id, 'data.sqlite3'), true);
      try {
        return {
          rows: physical.map((table) =>
            db.prepare('SELECT * FROM ' + quoteIdentifier(table) + ' ORDER BY rowid').all(),
          ),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          application: db.prepare('SELECT * FROM xtea_application').all(),
        };
      } finally {
        db.close();
      }
    };
    const before = database(),
      beforeSession = session();
    expect(beforeSession?.user).toEqual(identity);
    const unchanged = (label: string) => {
      expect(database(), label).toEqual(before);
      expect(session(), label).toEqual(beforeSession);
    };
    for (const field of ['Name', 'EmployeeNo', 'EmailAddress'] as const) {
      current = { ...identity, [field]: 'changed' };
      expect(
        () => store.applicationAggregate(id, model.edit.id, model.key, 'owner', true),
        field,
      ).toThrow('見つかりません');
      unchanged(field + ':restore');
      expect(
        () => store.applicationAggregate(id, model.edit.id, model.key, 'owner'),
        field,
      ).toThrow('見つかりません');
      unchanged(field + ':open');
      expect(() => store.previewAggregateRow(id, model.edit.id, preview, 'owner'), field).toThrow(
        '見つかりません',
      );
      unchanged(field + ':preview');
      await expect(
        store.aggregateAddition(id, model.edit.id, list, 'owner'),
        field,
      ).rejects.toThrow('見つかりません');
      unchanged(field + ':addition');
      expect(
        () => store.writeApplicationAggregate(id, model.edit.id, write, 'owner', true),
        field,
      ).toThrow('見つかりません');
      unchanged(field + ':check');
      expect(
        () => store.writeApplicationAggregate(id, model.edit.id, write, 'owner'),
        field,
      ).toThrow('見つかりません');
      unchanged(field + ':save');
    }
    current = { ...identity }; // A fresh object with identical attributes is still the same principal.
    expect(store.applicationAggregate(id, model.edit.id, model.key, 'owner', true)).toEqual(
      snapshot,
    );
    const offered = store.previewAggregateRow(id, model.edit.id, preview, 'owner');
    expect(offered.values[model.detail.id + '.SKU']).toBe('MANUAL');
    const candidates = await store.aggregateAddition(id, model.edit.id, list, 'owner');
    expect(candidates.candidates).toHaveLength(3);
    const candidate = candidates.candidates![0]!;
    const selected = await store.aggregateAddition(
      id,
      model.edit.id,
      aggregateAdditionSchema.parse({
        action: 'select',
        key: model.key,
        revision: snapshot.revision,
        offerId: candidates.offerId,
        selections: [{ key: candidate.key, revision: candidate.revision }],
      }),
      'owner',
    );
    expect(selected.added).toHaveLength(1);
    const final = {
      ...selected.draft!,
      key: model.key,
      revision: snapshot.revision,
      definitionRevision: 1,
    };
    // A pre-I04 local shadow tagged as remote must remain unwritable even for
    // the frame's unchanged authenticated principal. A different principal is
    // rejected before the storage write path is reached at all.
    const binding = openDatabase(join(root, id, 'data.sqlite3'));
    try {
      const row = binding
        .prepare('SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(model.document.id, model.detail.id)!;
      const definition = JSON.parse(String(row.definition));
      binding
        .prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?')
        .run(
          JSON.stringify({ ...definition, attributes: { ...definition.attributes, DB: 'READ' } }),
          model.document.id,
          model.detail.id,
        );
      current = { ...identity, Name: 'changed' };
      expect(() => store.writeApplicationAggregate(id, model.edit.id, final, 'owner')).toThrow(
        '見つかりません',
      );
      unchanged('changed principal and remote target');
      current = { ...identity };
      expect(() => store.writeApplicationAggregate(id, model.edit.id, final, 'owner')).toThrow(
        /READ/,
      );
      unchanged('same principal and remote target');
      binding
        .prepare('UPDATE xtea_table_bindings SET definition=? WHERE document=? AND table_id=?')
        .run(row.definition!, model.document.id, model.detail.id);
    } finally {
      binding.close();
    }
    expect(store.writeApplicationAggregate(id, model.edit.id, final, 'owner', true)).toEqual({
      checked: true,
    });
    expect(database()).toEqual(before);
    expect(session()).toEqual(beforeSession);
    expect(store.writeApplicationAggregate(id, model.edit.id, final, 'owner')).toMatchObject({
      updated: true,
    });
    const after = database();
    expect(after.rows[1]).toHaveLength(1);
    expect(after.rows[0]![0]).toMatchObject({ TITLE: 'after' });
    expect(after.audit.length).toBeGreaterThan(before.audit.length);
    expect(after.versions.length).toBeGreaterThan(before.versions.length);
    expect(session()?.user).toEqual(identity);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
