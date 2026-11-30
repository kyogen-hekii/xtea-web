import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  fieldWithDefinitionDimensions,
  newField,
  newFunction,
  setTableFieldOption,
} from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(prefix: string) {
  const f = executionFixture(prefix);
  const directory = mkdtempSync(join(tmpdir(), 'xtea-editor-schema-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: prefix }).id;
  const edit = () => newFunction(prefix + '_Edit', f.table, 'XF200');
  const list = () => newFunction(prefix + '_List', f.table, 'XF100');
  f.document.functions = [];
  f.document.menus = [];
  return {
    ...f,
    id,
    store,
    edit,
    list,
    directory,
    open: () => new DatabaseSync(join(directory, id, 'data.sqlite3')),
  };
}

test('schema authoring preserves exact values and rejects shrinking the active database', () => {
  const f = setup('Precision');
  try {
    f.table.fields[2] = fieldWithDefinitionDimensions(f.table.fields[2]!, {
      type: 'DECIMAL',
      size: 20,
      scale: 2,
      nullable: false,
    });
    f.table.fields[2]!.attributes.NoUpdate = 'T';
    const edit = f.edit();
    f.document.functions = [edit];
    f.store.saveApplication(f.id, 0, f.definition);
    f.store.applyApplication(f.id, 1, f.document.id);
    const created = f.store.writeApplicationRecord(f.id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: '1', COUNT: '5', NOTE: '123456789012345678.91' },
    })!;
    expect(() =>
      f.store.writeApplicationRecord(f.id, edit.id, 'update', {
        definitionRevision: 1,
        key: created.key,
        revision: created.revision,
        values: { NOTE: '2.00' },
      }),
    ).toThrow();
    f.table.fields[2] = fieldWithDefinitionDimensions(f.table.fields[2]!, { size: 6 });
    const unsaved = f.store.inspectUnsavedApplication(f.id, 1, f.definition, f.document.id);
    expect(unsaved).not.toHaveProperty('planToken');
    expect(unsaved.changes.flatMap(({ errors }) => errors).join('\n')).toContain('NOTE');
    expect(f.store.application(f.id)).toMatchObject({ revision: 1, activeRevision: 1 });
    expect(
      f.store.planApplication(f.id, f.document.id).changes.flatMap(({ errors }) => errors),
    ).toEqual([]);
    expect(() => f.store.inspectUnsavedApplication(f.id, 0, f.definition, f.document.id)).toThrow(
      '別の画面',
    );
    f.store.saveApplication(f.id, 1, f.definition);
    const plan = f.store.planApplication(f.id, f.document.id);
    expect(plan.changes.flatMap(({ errors }) => errors).join('\n')).toContain('NOTE');
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: plan.planToken,
        confirmDestructive: true,
      }),
    ).toThrow(/NOTE/);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect(f.store.applicationRecord(f.id, edit.id, created.key).values[f.table.id + '.NOTE']).toBe(
      '123456789012345678.91',
    );
  } finally {
    rmSync(f.directory, { recursive: true, force: true });
  }
});

test('virtual definition stays out of DDL and computes on read; BYTEA preserves NULL versus empty', () => {
  const f = setup('DerivedBytes');
  try {
    f.table.fields.push(
      setTableFieldOption(newField('COMPUTED', 'Computed'), 'VIRTUAL', true),
      setTableFieldOption(
        { ...newField('PICTURE', 'Picture'), type: 'CHAR', size: 32 },
        'IMAGE',
        true,
      ),
      {
        ...newField('DATA', 'File'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXT' },
      },
      { ...newField('EXT', 'Extension'), type: 'CHAR', size: 8 },
    );
    f.table.scripts.push({
      id: 'compute',
      name: 'Compute',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_COMPUTED.value = 'count=' + ${f.table.id}_COUNT.value;`,
    });
    const edit = f.edit(),
      list = f.list();
    f.document.functions = [edit, list];
    f.store.saveApplication(f.id, 0, f.definition);
    expect(f.store.application(f.id).definition.documents[0]!.tables[0]!.fields.slice(-4)).toEqual(
      f.table.fields.slice(-4),
    );
    f.store.applyApplication(f.id, 1, f.document.id);
    for (const [ID, DATA] of [
      ['1', null],
      ['2', ''],
    ] as const)
      f.store.writeApplicationRecord(f.id, edit.id, 'create', {
        definitionRevision: 1,
        values: { ID, COUNT: '7', NOTE: 'test', PICTURE: 'plain.png', DATA, EXT: 'bin' },
      });
    using db = f.open();
    const physical = quoteIdentifier(physicalTable(db, f.document.id, f.table.id));
    expect(
      db
        .prepare(`PRAGMA table_info(${physical})`)
        .all()
        .map(({ name }) => name),
    ).not.toContain('COMPUTED');
    expect(
      db
        .prepare(`SELECT typeof(DATA) AS kind,length(DATA) AS size FROM ${physical} ORDER BY ID`)
        .all(),
    ).toEqual([
      { kind: 'null', size: null },
      { kind: 'blob', size: 0 },
    ]);
    const listed = f.store.applicationList(f.id, list.id, {}).records;
    expect(listed.map((row) => row.values[f.table.id + '.COMPUTED'])).toEqual([
      'count=7',
      'count=7',
    ]);
  } finally {
    rmSync(f.directory, { recursive: true, force: true });
  }
});
