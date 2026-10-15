import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import {
  copyTable,
  createTable,
  deleteTable,
  saveTable,
  tableIdentity,
} from "@xtea/model";
import {
  applicationFromLegacy,
  exportNativeDefinitionTree,
  importLegacyFiles,
} from "@xtea/legacy-import";
import { ProjectStore } from "./index";

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: "tables",
    files: [
      { name: "tables.xead", base64: Buffer.from(xml).toString("base64") },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
  ).documents[0]!;
}
test("copies persist independently, export from loaded canonical state, and historical revisions stay immutable", () => {
  const directory = mkdtempSync(join(tmpdir(), "xtea-tables-"));
  const store = new ProjectStore(directory);
  const project = store.create({ name: "tables" });
  const doc = imported(
    '<System Name="Design"><Table ID="T" Name="Original" Extra="retain"><TableField ID="1" Name="ID"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="1"/></TableKey></Table></System>',
  );
  const first = store.saveApplication(project.id, 0, {
    formatVersion: 2,
    mappings: [],
    documents: [doc],
  });
  const { document: copied } = copyTable(
    first.definition.documents[0]!,
    tableIdentity(doc.tables[0]!),
  );
  const next = store.saveApplication(project.id, first.revision, {
    ...first.definition,
    documents: [copied],
  });
  const loaded = new ProjectStore(directory).application(project.id).definition
    .documents[0]!;
  expect(loaded.tables.map((table) => table.name)).toEqual([
    "Original",
    "Original (コピー)",
  ]);
  expect(loaded.tables[1]!.templateSourceNodeId).toBe(
    doc.tables[0]!.sourceNodeId,
  );
  expect(
    exportNativeDefinitionTree(loaded).children.filter(
      (child) => child.name === "Table",
    ),
  ).toHaveLength(2);
  const db = new DatabaseSync(join(directory, project.id, "data.sqlite3"));
  expect(
    JSON.parse(
      String(
        db
          .prepare(
            "SELECT definition FROM xtea_definition_versions WHERE revision=?",
          )
          .get(first.revision)!.definition,
      ),
    ).documents[0].tables,
  ).toHaveLength(1);
  db.close();
  expect(next.revision).toBeGreaterThan(first.revision);
});

test("save boundary refuses direct deletion of referenced or data-bound tables without changing revision", () => {
  const directory = mkdtempSync(join(tmpdir(), "xtea-tables-guard-"));
  const store = new ProjectStore(directory);
  const project = store.create({ name: "guard" });
  const doc = imported(
    '<System Name="Guard"><Table ID="T" Name="Original"/><Function ID="F" Name="Reader"><IOTable ID="1" TableID="T"/></Function></System>',
  );
  const first = store.saveApplication(project.id, 0, {
    formatVersion: 2,
    mappings: [],
    documents: [doc],
  });
  expect(() =>
    store.saveApplication(project.id, first.revision, {
      ...first.definition,
      documents: [{ ...doc, tables: [] }],
    }),
  ).toThrow(/IOTable/);
  expect(store.application(project.id).revision).toBe(first.revision);
  const { document: standalone, table } = createTable(doc);
  const saved = store.saveApplication(project.id, first.revision, {
    ...first.definition,
    documents: [standalone],
  });
  const db = new DatabaseSync(join(directory, project.id, "data.sqlite3"));
  db.prepare(
    "INSERT INTO xtea_table_bindings (document,table_id,physical,definition) VALUES (?,?,?,?)",
  ).run(doc.id, table.id, "business_rows", "{}");
  db.close();
  expect(() =>
    store.saveApplication(project.id, saved.revision, {
      ...saved.definition,
      documents: [
        deleteTable(saved.definition.documents[0]!, tableIdentity(table)),
      ],
    }),
  ).toThrow(/業務データ/);
  expect(store.application(project.id).revision).toBe(saved.revision);
});

test("release native relationship, save, then remove or rename its former table without stale native references", () => {
  const directory = mkdtempSync(join(tmpdir(), "xtea-tables-release-"));
  const store = new ProjectStore(directory);
  // This table-only native relationship is intentionally incomplete. Seed it through
  // lossless ingestion; a new editing PUT correctly rejects missing endpoint keys (M11).
  const project = store.importLegacy({
    name: "released reference",
    files: [
      {
        name: "release.xead",
        base64: Buffer.from(
          '<System Name="Release"><Table ID="A" Name="First"/><Table ID="B" Name="Second"/><Relationship ID="R" Table1ID="A" Table2ID="B" Type="FAMILY"/></System>',
        ).toString("base64"),
      },
    ],
  });
  const first = store.application(project.id);
  const doc = first.definition.documents[0]!;
  expect(() =>
    store.saveApplication(project.id, first.revision, {
      ...first.definition,
      documents: [
        { ...doc, tables: doc.tables.filter((table) => table.id !== "A") },
      ],
    }),
  ).toThrow(/関連/);
  const released = store.saveApplication(project.id, first.revision, {
    ...first.definition,
    documents: [{ ...doc, relationships: [] }],
  });
  const loaded = new ProjectStore(directory).application(project.id).definition
    .documents[0]!;
  expect(loaded.sourceTree).toBe(doc.sourceTree); // immutable original; overlay must reconcile it
  expect(
    exportNativeDefinitionTree(loaded).children.some(
      (node) => node.name === "Relationship",
    ),
  ).toBe(false);
  const removed = store.saveApplication(project.id, released.revision, {
    ...released.definition,
    documents: [deleteTable(loaded, tableIdentity(loaded.tables[0]!))],
  });
  expect(
    exportNativeDefinitionTree(removed.definition.documents[0]!)
      .children.filter((node) => node.name === "Table")
      .map((node) => node.attributes.ID),
  ).toEqual(["B"]);
  // Same release sequence also permits the independent ID correction.
  const renamed = saveTable(loaded, tableIdentity(loaded.tables[0]!), {
    ...loaded.tables[0]!,
    id: "RENAMED",
  });
  expect(
    exportNativeDefinitionTree(renamed).children.some(
      (node) => node.name === "Relationship",
    ),
  ).toBe(false);
});
