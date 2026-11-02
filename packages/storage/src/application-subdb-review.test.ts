import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { newDocument, newField, newFunction, newTable, type ModelTable } from '@xtea/model';
import { ProjectStore } from './index';
import { activeApplication, physicalTable, quoteIdentifier as quote } from './application-store';
import { executeTableOperator } from './application-table-operator';
import { subDbPath } from './subdb';

function viewFixture(
  kind: string,
  duplicatePrimary = false,
  duplicateSecondary = true,
  keyFields = ['LABEL'],
) {
  const root = mkdtempSync(join(tmpdir(), 'i04-review-view-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'View key semantics' }).id;
  const document = newDocument('runtime', 'ViewKeys', 'View keys');
  document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const base = newTable('Base', 'Base');
  base.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    newField('LABEL', 'Label'),
  ];
  base.keys = [{ type: 'PK', fields: ['ID'] }];
  base.attributes = { DB: 'READ', ModuleID: 'base_rows', UpdateCounter: '*NONE' };
  const view = structuredClone(base);
  view.id = 'View';
  view.attributes.ModuleID = 'view_rows';
  view.keys.push({ type: kind, fields: keyFields });
  document.tables = [base, view];
  const list = newFunction('Browse', view, 'XF100');
  document.functions = [list];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  store.saveApplication(id, 0, definition);
  const source = join(root, 'source.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(`CREATE TABLE base_rows(ID INTEGER PRIMARY KEY,LABEL TEXT);
    INSERT INTO base_rows VALUES(1,'same'),(2,'${duplicateSecondary ? 'same' : 'different'}'),(3,NULL),(4,NULL);
    CREATE VIEW view_rows AS SELECT ID,LABEL FROM base_rows${duplicatePrimary ? ' UNION ALL SELECT ID,LABEL FROM base_rows' : ''}`);
  writer.close();
  const binding = store.bindSubDb(id, 'READ', source, document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'));
  const read = () =>
    executeTableOperator(
      db,
      document,
      { operation: 'select', table: view.id, keys: [], fields: '', order: 'ID', distinct: false },
      '',
      { rawRows: true },
    ) as Record<string, unknown>[];
  return {
    root,
    store,
    id,
    document,
    list,
    db,
    snapshot,
    read,
    close: () => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('RV-I04-1102A-01: duplicate and NULL XK values allow both view reads and genuine apply', () => {
  const f = viewFixture('XK');
  try {
    const before = readFileSync(f.snapshot);
    // No installed marker yet: this read exercises the legacy/read schema validator.
    expect(f.read().map((row) => row.LABEL)).toEqual(['same', 'same', null, null]);
    f.store.applyApplication(f.id, 1, f.document.id);
    expect(f.store.applicationList(f.id, f.list.id, {}).records).toHaveLength(4);
    expect(readFileSync(f.snapshot)).toEqual(before);
  } finally {
    f.close();
  }
});

test('RV-I04-1102A-01: SK is unique but nullable, unlike a required PK', () => {
  const f = viewFixture('SK', false, false);
  try {
    expect(f.read().map((row) => row.LABEL)).toEqual(['same', 'different', null, null]);
    f.store.applyApplication(f.id, 1, f.document.id);
    expect(f.store.applicationList(f.id, f.list.id, {}).records).toHaveLength(4);
  } finally {
    f.close();
  }
});

test('RV-I04-1102A-03: an SK without fields imposes no view constraint', () => {
  const f = viewFixture('SK', false, true, []);
  try {
    expect(f.read().map((row) => row.LABEL)).toEqual(['same', 'same', null, null]);
    f.store.applyApplication(f.id, 1, f.document.id);
    expect(f.store.applicationList(f.id, f.list.id, {}).records).toHaveLength(4);
  } finally {
    f.close();
  }
});

for (const kind of ['PK', 'SK'])
  test(`RV-I04-1102A-01: duplicate ${kind} still refuses view reads and apply`, () => {
    const f = viewFixture(kind === 'PK' ? 'XK' : 'SK', kind === 'PK');
    try {
      const before = readFileSync(f.snapshot);
      expect(() => f.read()).toThrow(/ビュー/);
      expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow(/ビュー/);
      expect(f.store.application(f.id).activeRevision).toBeNull();
      expect(readFileSync(f.snapshot)).toEqual(before);
    } finally {
      f.close();
    }
  });

function legacyAliasFixture(bridgeValue: number) {
  const root = mkdtempSync(join(tmpdir(), 'i04-review-alias-'));
  const store = new ProjectStore(join(root, 'projects'));
  const id = store.create({ name: 'Legacy alias graph' }).id;
  // Physical XML order is leaf -> bridge; native Order is bridge -> leaf.
  const xml = `<System Name="LegacyAlias">
    <Table ID="Rows" Name="Rows"><Field ID="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="REF" Type="INTEGER" Size="8"/>
      <Key Type="PK" Fields="ID"/>
      <Refer Order="20" ToTable="Leaf" TableAlias="leaf" WithKeyFields="bridge.REF" ToKeyFields="ID" Fields="LABEL" Optional="F"/>
      <Refer Order="10" ToTable="Bridge" TableAlias="bridge" WithKeyFields="Rows.REF" ToKeyFields="ID" Fields="REF" Optional="F"/>
    </Table>
    <Table ID="Bridge" Name="Bridge"><Field ID="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="REF" Type="INTEGER" Size="8"/><Key Type="PK" Fields="ID"/></Table>
    <Table ID="Leaf" Name="Leaf"><Field ID="ID" Type="INTEGER" Size="8" Nullable="F"/><Field ID="LABEL" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="Browse" Type="XF100" PrimaryTable="Rows"><Column DataSource="Rows.ID"/><Column DataSource="bridge.REF"/><Column DataSource="leaf.LABEL"/></Function>
  </System>`;
  const imported = importLegacyFiles({
    name: 'Legacy alias',
    files: [{ name: 'alias.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const document = definition.documents[0]!;
  document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const rows = document.tables.find((table) => table.id === 'Rows')!;
  const bridge = document.tables.find((table) => table.id === 'Bridge')!;
  const leaf = document.tables.find((table) => table.id === 'Leaf')!;
  for (const reference of rows.references) reference.enforce = true;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const path = join(store.root, id, 'data.sqlite3');
  const db = new DatabaseSync(path);
  db.exec(`INSERT INTO ${quote(physicalTable(db, document.id, rows.id))}(ID,REF) VALUES(1,1);
    INSERT INTO ${quote(physicalTable(db, document.id, bridge.id))}(ID,REF) VALUES(1,1);
    INSERT INTO ${quote(physicalTable(db, document.id, leaf.id))}(ID,LABEL) VALUES(1,'old leaf')`);
  bridge.attributes = { DB: 'READ', ModuleID: 'bridge_rows' };
  leaf.attributes = { DB: 'READ', ModuleID: 'leaf_rows' };
  store.saveApplication(id, 1, definition);
  const legacy = JSON.parse(
    String(
      db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=2').get()!
        .definition,
    ),
  );
  delete legacy.referenceOrderVersion;
  legacy.documents[0].tables.find((table: ModelTable) => table.id === rows.id).references.reverse();
  const historical = JSON.stringify(legacy);
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=2').run(historical);
  const source = join(root, 'source.sqlite');
  const writer = new DatabaseSync(source);
  writer.exec(`CREATE TABLE bridge_rows(ID INTEGER PRIMARY KEY,REF INTEGER); INSERT INTO bridge_rows VALUES(1,${bridgeValue});
    CREATE TABLE leaf_rows(ID INTEGER PRIMARY KEY,LABEL TEXT); INSERT INTO leaf_rows VALUES(1,'snapshot leaf')`);
  writer.close();
  const binding = store.bindSubDb(id, 'READ', source, document.id);
  return {
    root,
    store,
    id,
    document,
    rows,
    db,
    source,
    binding,
    historical,
    close: () => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('RV-I04-1102A-02: rebind normalizes legacy alias order exactly as active runtime and preserves old files on refusal', () => {
  const f = legacyAliasFixture(1);
  try {
    f.store.applyApplication(f.id, 2, f.document.id, { confirmDestructive: true });
    const active = activeApplication(f.db).document;
    expect(
      active.tables.find((table) => table.id === f.rows.id)!.references.map((ref) => ref.alias),
    ).toEqual(['bridge', 'leaf']);
    expect(f.store.applicationList(f.id, 'Browse', {}).records[0]!.values['leaf.LABEL']).toBe(
      'snapshot leaf',
    );
    const directory = join(f.store.root, f.id),
      snapshot = join(directory, subDbPath(f.binding));
    const before = {
      bytes: readFileSync(snapshot),
      files: readdirSync(join(directory, 'subdb')).sort(),
      bindings: f.db.prepare('SELECT * FROM xtea_subdb_bindings').all(),
    };
    const writer = new DatabaseSync(f.source);
    writer.exec('UPDATE bridge_rows SET REF=2');
    writer.close();
    expect(() => f.store.bindSubDb(f.id, 'READ', f.source, f.document.id)).toThrow(/参照先/);
    expect(f.db.prepare('SELECT * FROM xtea_subdb_bindings').all()).toEqual(before.bindings);
    expect(readdirSync(join(directory, 'subdb')).sort()).toEqual(before.files);
    expect(readFileSync(snapshot)).toEqual(before.bytes);
    expect(
      f.db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=2').get()!
        .definition,
    ).toBe(f.historical);
    expect(f.store.applicationList(f.id, 'Browse', {}).records[0]!.values['leaf.LABEL']).toBe(
      'snapshot leaf',
    );
  } finally {
    f.close();
  }
});

test('RV-I04-1102A-02: apply already normalizes old draft alias order and refuses the broken leaf without publication', () => {
  const f = legacyAliasFixture(2);
  try {
    expect(
      f.store
        .application(f.id)
        .definition.documents[0]!.tables.find((table) => table.id === f.rows.id)!
        .references.map((ref) => ref.alias),
    ).toEqual(['bridge', 'leaf']);
    expect(() =>
      f.store.applyApplication(f.id, 2, f.document.id, { confirmDestructive: true }),
    ).toThrow(/参照先/);
    expect(f.store.application(f.id).activeRevision).toBe(1);
    expect(
      f.db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=2').get()!
        .definition,
    ).toBe(f.historical);
    expect(f.store.applicationList(f.id, 'Browse', {}).records[0]!.values['leaf.LABEL']).toBe(
      'old leaf',
    );
  } finally {
    f.close();
  }
});
