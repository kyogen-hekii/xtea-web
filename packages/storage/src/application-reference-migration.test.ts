import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applicationFromLegacy,
  exportRuntimeReferenceXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { importedReferenceEditorFixture } from '../../../tests/fixtures/reference-editor';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { activeApplication, physicalTable, quoteIdentifier as quote } from './application-store';

test('RV-04: BASE-format stored active/draft imports normalize native Order without rewriting history or business data', () => {
  // Physical XML order differs from native lexical Order; both references are independent.
  const xml = `<System Name="Legacy" Future="system"><Extension>untouched</Extension>
    <Table ID="Rows" Name="Rows"><Field ID="ID" Type="VARCHAR" Size="8" Nullable="F"/><Field ID="A" Type="VARCHAR" Size="8"/><Field ID="B" Type="VARCHAR" Size="8"/><Key Type="PK" Fields="ID" Future="key"><Extension>row key child</Extension></Key>
      <Refer Order="20" ToTable="Catalog" TableAlias="later" WithKeyFields="Rows.B;Rows.A" ToKeyFields="KB;KA" Fields="NAME" Optional="T" Future="later"><Extension>later child</Extension></Refer>
      <Refer Order="100" ToTable="Catalog" TableAlias="first" WithKeyFields="Rows.A;Rows.B" ToKeyFields="KA;KB" Fields="NAME" Optional="T" Future="first"/>
    </Table>
    <Table ID="Catalog" Name="Catalog"><Field ID="KA" Type="VARCHAR" Size="8" Nullable="F"/><Field ID="KB" Type="VARCHAR" Size="8" Nullable="F"/><Field ID="NAME" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="KA;KB" Future="composite"><Extension>composite key child</Extension></Key></Table>
    <Function ID="Edit" Type="XF200" PrimaryTable="Rows"><Field DataSource="Rows.ID"/><Field DataSource="Rows.A"/><Field DataSource="Rows.B"/><Field DataSource="first.NAME"/><Field DataSource="later.NAME"/></Function>
    <Function ID="Browse" Type="XF100" PrimaryTable="Rows"><Column DataSource="Rows.ID"/><Column DataSource="first.NAME"/><Column DataSource="later.NAME"/></Function>
    <Function ID="CatalogEdit" Type="XF200" PrimaryTable="Catalog"><Field DataSource="Catalog.KA"/><Field DataSource="Catalog.KB"/><Field DataSource="Catalog.NAME"/></Function>
  </System>`;
  const imported = importLegacyFiles({
    name: 'Legacy',
    files: [{ name: 'legacy.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-reference-upgrade-')));
  const id = store.create({ name: 'Stored pre-E08' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'CatalogEdit', 'create', {
    definitionRevision: 1,
    values: { KA: 'a', KB: 'b', NAME: 'found' },
  });
  const row = store.writeApplicationRecord(id, 'Edit', 'create', {
    definitionRevision: 1,
    values: { ID: 'one', A: 'a', B: 'b' },
  })!;
  store.saveApplication(id, 1, definition); // distinct draft=2, active=1
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    // Materialize the actual BASE storage contract: no migration marker/key IDs,
    // imported references in XML physical order. No current save path can create this shape.
    transaction(db, () => {
      for (const revision of [1, 2]) {
        const legacy = JSON.parse(
          String(
            db
              .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
              .get(revision)!.definition,
          ),
        );
        delete legacy.referenceOrderVersion;
        for (const table of legacy.documents[0].tables) for (const key of table.keys) delete key.id;
        legacy.documents[0].tables[0].references.reverse();
        db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
          JSON.stringify(legacy),
          revision,
        );
      }
    });
    const history = () =>
      db.prepare('SELECT * FROM xtea_definition_versions ORDER BY revision').all();
    const records = () =>
      db.prepare('SELECT * FROM ' + quote(physicalTable(db, doc.id, 'Rows'))).all();
    const audit = () => db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all();
    const tokens = () =>
      db.prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key').all();
    const bindings = () => db.prepare('SELECT * FROM xtea_table_bindings ORDER BY table_id').all();
    const before = {
      history: history(),
      records: records(),
      audit: audit(),
      tokens: tokens(),
      bindings: bindings(),
    };
    const legacyDoc = JSON.parse(String(before.history[1]!.definition)).documents[0];
    const reopened = new ProjectStore(store.root);
    const state = reopened.application(id);
    expect(state.revision).toBe(2);
    expect(state.activeRevision).toBe(1);
    expect(state.definition.referenceOrderVersion).toBe(1);
    expect(state.definition.documents[0]!.tables[0]!.references.map((ref) => ref.alias)).toEqual([
      'first',
      'later',
    ]);
    expect(state.definition.documents[0]!.tables[0]!.references).toEqual(
      [...legacyDoc.tables[0].references].reverse(),
    );
    expect(state.definition.documents[0]!.sourceTree).toBe(legacyDoc.sourceTree);
    // RV-05: recover key provenance before editor changes, in both draft and active reads.
    expect(state.definition.documents[0]!.tables.map((table) => table.keys)).toEqual(
      doc.tables.map((table) => table.keys),
    );
    expect(activeApplication(db).document.tables.map((table) => table.keys)).toEqual(
      doc.tables.map((table) => table.keys),
    );
    expect(state.issues.some((issue) => issue.message.includes('参照順 Order と定義順'))).toBe(
      false,
    );
    expect(reopened.applicationRecord(id, 'Edit', row.key).values).toMatchObject({
      'first.NAME': 'found',
      'later.NAME': 'found',
    });
    expect(reopened.applicationList(id, 'Browse', {}).records[0]!.values).toMatchObject({
      'first.NAME': 'found',
      'later.NAME': 'found',
    });
    expect(history()).toEqual(before.history);
    expect(records()).toEqual(before.records);
    expect(audit()).toEqual(before.audit);
    expect(tokens()).toEqual(before.tokens);
    expect(bindings()).toEqual(before.bindings);
    // Edit the old composite key only after reload has recovered its stable identity.
    state.definition.documents[0]!.tables[1]!.keys[0]!.fields.reverse();
    reopened.saveApplication(id, 2, state.definition);
    const reloaded = reopened.application(id).definition.documents[0]!;
    expect(reloaded.sourceTree).toBe(legacyDoc.sourceTree);
    expect(reloaded.tables[1]!.keys[0]!.id).toBe(doc.tables[1]!.keys[0]!.id);
    const exported = exportRuntimeReferenceXml(reloaded);
    expect(exported).toContain('row key child');
    expect(exported).toContain('composite key child');
    const roundtrip = importLegacyFiles({
      name: 'Restored keys',
      files: [{ name: 'restored.xeaf', base64: Buffer.from(exported).toString('base64') }],
    });
    const loaded = applicationFromLegacy(
      roundtrip.bundle,
      Object.fromEntries(roundtrip.sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
    expect(loaded.tables[1]!.keys[0]).toMatchObject({
      fields: ['KB', 'KA'],
      attributes: { Future: 'composite' },
    });
    const catalogNode = roundtrip.sources[0]!.tree.children.find(
      (node) => node.name === 'Table' && node.attributes.ID === 'Catalog',
    )!;
    const compositeNode = catalogNode.children.find((node) => node.name === 'Key')!;
    expect(compositeNode.attributes).toMatchObject({ Fields: 'KB;KA', Future: 'composite' });
    expect(compositeNode.children[0]!.text).toBe('composite key child');
    const persisted = JSON.parse(String(history()[2]!.definition));
    expect(persisted.referenceOrderVersion).toBe(1);
    expect(
      persisted.documents[0].tables.map((table: { keys: { id?: string }[] }) =>
        table.keys.map((key) => key.id),
      ),
    ).toEqual(doc.tables.map((table) => table.keys.map((key) => key.id)));
    expect(
      persisted.documents[0].tables[0].references.map((ref: { alias: string }) => ref.alias),
    ).toEqual(['first', 'later']);
    expect(history().slice(0, 2)).toEqual(before.history); // historical bytes untouched
    expect(reopened.applicationRecord(id, 'Edit', row.key).revision).toBe(row.revision);
    // Newly saved explicit Order mistakes remain visible; migration is not runtime sorting.
    state.definition.documents[0]!.tables[0]!.references.reverse();
    reopened.saveApplication(id, 3, state.definition);
    expect(() => reopened.applyApplication(id, 4, doc.id)).toThrow('参照順 Order と定義順');
    expect(reopened.application(id).activeRevision).toBe(1);
    expect(records()).toEqual(before.records);
    expect(audit()).toEqual(before.audit);
    expect(tokens()).toEqual(before.tokens);
  } finally {
    db.close();
  }
});

test('RV-05: earlier order-only migration markers do not prevent key provenance recovery', () => {
  const definition = importedReferenceEditorFixture('AlreadyOrdered');
  const doc = definition.documents[0]!;
  // This import is intentionally incomplete for the reference editor. The key
  // recovery test publishes only its bound columns, not the future alias column.
  const browse = doc.functions.find((fn) => fn.type === 'XF100')!;
  browse.columns = browse.columns.filter((column) => column.source !== 'destination.NAME');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-key-upgrade-')));
  const id = store.create({ name: 'Order-only migration' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    const legacy = JSON.parse(
      String(
        db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
          .definition,
      ),
    );
    expect(legacy.referenceOrderVersion).toBe(1);
    for (const table of legacy.documents[0].tables) for (const key of table.keys) delete key.id;
    const historical = JSON.stringify(legacy);
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(historical);
    const reopened = new ProjectStore(store.root);
    const restored = reopened.application(id).definition.documents[0]!;
    expect(restored.tables.map((table) => table.keys)).toEqual(
      doc.tables.map((table) => table.keys),
    );
    expect(activeApplication(db).document.tables.map((table) => table.keys)).toEqual(
      doc.tables.map((table) => table.keys),
    );
    expect(exportRuntimeReferenceXml(restored).match(/key child/g)).toHaveLength(3);
    expect(
      db.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
        .definition,
    ).toBe(historical);
  } finally {
    db.close();
  }
});
