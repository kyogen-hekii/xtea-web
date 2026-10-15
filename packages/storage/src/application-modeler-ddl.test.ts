import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateModelerDdl, modelerDdlSettings, saveModelerDdlSettings } from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'DDL',
    files: [{ name: 'ddl.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const xml = `<System Name="Design only" Custom="keep" DDLCommentMark="--" DDLSectionMark=";" DDLCommentWithAlias="0" DDLConvertCamel="true" UseTableNameToCreateTable="false"><Future Value="system"/><DataType ID="D1" Name="Account" BasicType="INTEGER" Length="8" Decimal="0" SQLExpression="BIGINT" Extra="keep"/><DataType ID="D2" Name="Period" BasicType="String" Length="6" Decimal="0" SQLExpression="CHAR(6)"/><Table ID="A" Name="Logical Parent" SortKey="ParentAccount" Other="keep"><Future Value="table"/><TableField ID="a" Name="Account" Alias="AccountId" DataTypeID="D1" SortKey="0020" NotNull="true"/><TableField ID="b" Name="Period" Alias="YearMonth" DataTypeID="D2" SortKey="0010"/><TableKey ID="p" Type="PK"><TableKeyField FieldID="b" SortKey="0010"/><TableKeyField FieldID="a" SortKey="0020"/></TableKey></Table><Table ID="B" Name="Logical Child" Alias="ChildAccount"><TableField ID="x" Name="My Account" Alias="MyAccount" DataTypeID="D1"/><TableField ID="y" Name="My Period" Alias="MyPeriod" DataTypeID="D2"/><TableKey ID="f" Type="FK"><TableKeyField FieldID="x" SortKey="0010"/><TableKeyField FieldID="y" SortKey="0020"/></TableKey></Table><Relationship ID="R" Type="REFFER" Table1ID="A" Table2ID="B" TableKey1ID="p" TableKey2ID="f" ExistWhen1="" ExistWhen2="opposite" Custom="retain"><Future Value="relation"/></Relationship></System>`;

test('imported/new definitions share pure DDL rendering; settings persist/export without applying or touching business data and metadata', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-ddl-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'DDL design' }).id;
  const doc = imported(xml);
  const expected = generateModelerDdl(doc);
  expect(expected.diagnostics).toEqual([]);
  expect(expected.sql).toContain(
    'FOREIGN KEY ("MY_PERIOD", "MY_ACCOUNT")\n  REFERENCES "PARENT_ACCOUNT" ("YEAR_MONTH", "ACCOUNT_ID")',
  );
  const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
  db.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('keep')");
  const before = store.application(id);
  const businessTables = () =>
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name NOT LIKE 'xtea_%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
  const originalTables = businessTables();
  const edited = saveModelerDdlSettings(doc, {
    ...modelerDdlSettings(doc),
    fieldComments: '2',
    convertCamel: false,
    additionalParameters: 'CHECK (1=1)',
  });
  const saved = store.saveApplication(id, before.revision, {
    formatVersion: 2,
    documents: [edited],
    mappings: [],
  });
  const loaded = new ProjectStore(directory).application(id);
  expect(loaded.activeRevision).toBeNull();
  expect(loaded.revision).toBe(saved.revision);
  const restored = loaded.definition.documents[0]!;
  expect(modelerDdlSettings(restored)).toEqual(modelerDdlSettings(edited));
  expect(generateModelerDdl(restored)).toEqual(generateModelerDdl(edited));
  expect(generateModelerDdl(restored).sql).toContain(
    'COMMENT ON COLUMN "ParentAccount"."AccountId"',
  );
  expect(restored.relationships).toEqual(doc.relationships);
  expect(restored.domains).toEqual(doc.domains);
  expect(restored.sourceTree).toBe(doc.sourceTree);
  const exported = exportNativeDefinitionsXml(restored);
  expect(exported).toContain('Custom="keep"');
  expect(exported).toContain('DDLCommentWithAlias="2"');
  expect(exported).toContain('DDLAdditionalParms="CHECK (1=1)"');
  expect(exported).toContain('Custom="retain"');
  for (const value of ['system', 'table', 'relation'])
    expect(exported).toContain(`<Future Value="${value}"`);
  expect(generateModelerDdl(imported(exported)).sql).toBe(generateModelerDdl(restored).sql);
  expect(db.prepare('SELECT value FROM sentinel').all()).toEqual([{ value: 'keep' }]);
  // Saving definitions adds version records, not any generated application tables.
  expect(businessTables()).toEqual(originalTables);
  expect(() => store.saveApplication(id, before.revision, loaded.definition)).toThrow();
  db.close();
});

test('conditional metadata survives storage and excludes only its corresponding DDL direction', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-ddl-conditional-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Conditional' }).id;
  const doc = imported(xml.replace('ExistWhen1=""', 'ExistWhen1="a != 0"'));
  const saved = store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  const restored = saved.definition.documents[0]!;
  const output = generateModelerDdl(restored);
  expect(output.sql).not.toContain('ALTER TABLE');
  expect(output.diagnostics).toMatchObject([{ severity: 'info', target: 'R' }]);
  const round = imported(exportNativeDefinitionsXml(restored));
  expect(round.relationships[0]!.attributes).toMatchObject({
    ExistWhen1: 'a != 0',
    ExistWhen2: 'opposite',
    Custom: 'retain',
  });
});
