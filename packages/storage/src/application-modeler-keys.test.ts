import { expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  newDocument,
  newField,
  newTable,
  moveKeyComponent,
  type ApplicationDefinition,
} from "@xtea/model";
import { ProjectStore, StorageError } from "./index";
import { openDatabase } from "./sqlite";

function fixture(): ApplicationDefinition {
  const doc = newDocument("design", "D", "Keys");
  doc.domains = {
    format: 1,
    entries: ["a", "b", "c"].map((id) => ({
      id,
      name: id,
      type: "VARCHAR",
      size: 100,
      scale: 0,
      sqlExpression: "",
      attributes: {},
    })),
  };
  const a = newTable("A", "A");
  a.fields = ["a", "b", "c"].map((id) => ({
    ...newField(id, id),
    domainId: id,
  }));
  a.keys = [
    { type: "PK", id: "1", sortKey: "", fields: ["a"] },
    {
      type: "SK",
      id: "2",
      fields: ["a", "b"],
      components: [
        { field: "a", sortKey: "0010", attributes: { X: "a" } },
        { field: "b", sortKey: "0020", ascDesc: "D" },
      ],
    },
  ];
  doc.tables = [a, { ...structuredClone(a), id: "B" }];
  doc.relationships = [
    {
      id: "R",
      type: "SUBTYPE",
      from: "A",
      to: "B",
      attributes: { TableKey1ID: "2", TableKey2ID: "2" },
    },
  ];
  return { formatVersion: 2, documents: [doc], mappings: [] };
}

test("RV-01: repairing an imported duplicate in key #2 cannot exempt a new duplicate in key #3", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-m09-owner-")),
  );
  const id = store.importLegacy({
    name: "Per-key defects",
    files: [
      {
        name: "keys.xead",
        base64: Buffer.from(
          `<System Name="Keys"><DataType ID="D" Name="Text" BasicType="String" Length="005" Decimal="0"/><Table ID="T" Name="T"><TableField ID="a" Name="A" DataTypeID="D" SortKey="0010"/><TableField ID="b" Name="B" DataTypeID="D" SortKey="0020"/><TableKey ID="1" Type="PK" SortKey=""><TableKeyField FieldID="a"/></TableKey><TableKey ID="2" Type="SK" Unknown="old"><TableKeyField FieldID="a" SortKey="0010"/><TableKeyField FieldID="a" SortKey="0020"/></TableKey><TableKey ID="3" Type="SK" Unknown="healthy"><TableKeyField FieldID="b" SortKey="0010"/></TableKey></Table></System>`,
        ).toString("base64"),
      },
    ],
  }).id;
  const before = store.application(id);
  const next = structuredClone(before.definition);
  const keys = next.documents[0]!.tables[0]!.keys;
  keys[1]!.fields = ["a"];
  keys[1]!.components = keys[1]!.components!.slice(0, 1);
  keys[2]!.fields = ["a", "a"];
  keys[2]!.components = [
    { field: "a", sortKey: "0010" },
    { field: "a", sortKey: "0020" },
  ];
  expect(() => store.saveApplication(id, before.revision, next)).toThrow(
    "キーに同じ項目が重複",
  );
  expect(store.application(id)).toEqual(before);
  // A repair on its own remains allowed, retaining the unknown attributes of BOTH keys.
  next.documents[0]!.tables[0]!.keys[2] = structuredClone(
    before.definition.documents[0]!.tables[0]!.keys[2]!,
  );
  expect(
    store.saveApplication(id, before.revision, next).definition.documents[0]!
      .tables[0]!.keys,
  ).toEqual(keys);
});

for (const defect of ["unresolved-member", "component-alignment"] as const)
  test("RV-01: per-key ownership also prevents transfer of " + defect, () => {
    const store = new ProjectStore(
      mkdtempSync(join(tmpdir(), "xtea-m09-owner-")),
    );
    const id = store.create({ name: defect }).id;
    const definition = fixture();
    const doc = definition.documents[0]!;
    doc.relationships = [];
    const table = doc.tables[0]!;
    table.keys = [
      table.keys[0]!,
      { type: "SK", id: "2", fields: ["a"] },
      { type: "SK", id: "3", fields: ["a"] },
    ];
    store.saveApplication(id, 0, definition);
    const breakKey = (key: (typeof table.keys)[number]) => {
      if (defect === "unresolved-member") key.fields = ["ghost"];
      else key.components = [{ field: "b", sortKey: "0010" }];
    };
    const malformed = structuredClone(definition);
    breakKey(malformed.documents[0]!.tables[0]!.keys[1]!);
    // A historical malformed draft (new PUTs correctly reject these defects).
    const db = openDatabase(join(store.root, id, "data.sqlite3"));
    db.prepare(
      "UPDATE xtea_definition_versions SET definition=? WHERE revision=1",
    ).run(JSON.stringify(malformed));
    db.close();
    const before = store.application(id);
    const next = structuredClone(definition);
    breakKey(next.documents[0]!.tables[0]!.keys[2]!);
    expect(() => store.saveApplication(id, before.revision, next)).toThrow(
      StorageError,
    );
    expect(store.application(id)).toEqual(before);
  });

function runtimeKeys(): ApplicationDefinition {
  const doc = newDocument("runtime", "R", "Runtime keys");
  const table = newTable("T", "Runtime table");
  table.fields = ["a", "b", "c"].map((id) => ({
    ...newField(id, id),
    nullable: false,
  }));
  table.keys = [
    { type: "PK", id: "primary", fields: ["a"] },
    { type: "SK", id: "secondary", fields: ["b"] },
    { type: "XK", id: "index", fields: ["c"] },
  ];
  doc.tables = [table];
  return { formatVersion: 2, documents: [doc], mappings: [] };
}

test("RV-02: an independent runtime PK can be deleted and recreated with a fresh Editor identity", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-m09-runtime-")),
  );
  const id = store.create({ name: "Editor PK" }).id;
  const definition = runtimeKeys();
  store.saveApplication(id, 0, definition);
  const table = definition.documents[0]!.tables[0]!;
  table.keys.shift();
  expect(store.saveApplication(id, 1, definition).revision).toBe(2);
  table.keys.push({ type: "PK", id: "recreated", fields: ["a"] });
  expect(store.saveApplication(id, 2, definition).revision).toBe(3);
  // Atomic delete/recreate is also valid, with no native identity fabricated or reassigned.
  table.keys[2]!.id = "recreated-again";
  const saved = store.saveApplication(id, 3, definition);
  expect(saved.definition.documents[0]!.tables[0]!.keys).toEqual(table.keys);
  expect(saved.activeRevision).toBeNull();
});

test("RV-02: Modeler PK identity and runtime relationship dependencies remain protected", () => {
  for (const kind of ["design", "runtime"] as const) {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), "xtea-m09-pk-")));
    const id = store.create({ name: kind }).id;
    const definition = runtimeKeys();
    const doc = definition.documents[0]!;
    doc.kind = kind;
    if (kind === "runtime") {
      doc.tables.push({ ...structuredClone(doc.tables[0]!), id: "U" });
      doc.relationships = [
        {
          id: "R",
          type: "SUBTYPE",
          from: "T",
          to: "U",
          attributes: { TableKey1ID: "primary", TableKey2ID: "primary" },
        },
      ];
    }
    store.saveApplication(id, 0, definition);
    const before = store.application(id);
    doc.tables[0]!.keys[0]!.id = "replacement";
    expect(() => store.saveApplication(id, 1, definition)).toThrow(
      StorageError,
    );
    expect(store.application(id)).toEqual(before);
  }
});

test("RV-03: ID-less legacy Web keys can reorder and delete/add without positional identity or normalization", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-m09-legacy-")),
  );
  const id = store.create({ name: "Legacy key order" }).id;
  const definition = runtimeKeys();
  const table = definition.documents[0]!.tables[0]!;
  table.keys = table.keys.map(({ type, fields }) => ({ type, fields }));
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, "R");
  const schema = () => {
    const db = openDatabase(join(store.root, id, "data.sqlite3"));
    try {
      return db
        .prepare("SELECT name, rootpage, sql FROM sqlite_schema ORDER BY name")
        .all();
    } finally {
      db.close();
    }
  };
  const beforeSchema = schema();
  [table.keys[1], table.keys[2]] = [table.keys[2]!, table.keys[1]!];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, "R");
  expect(schema()).toEqual(beforeSchema); // No false index identity/recreation on a key-list move.
  expect(
    new ProjectStore(store.root).application(id).definition.documents[0]!
      .tables[0]!.keys,
  ).toEqual(table.keys);
  table.keys.splice(1, 1, { type: "SK", fields: ["c"] });
  store.saveApplication(id, 2, definition);
  table.keys.splice(2, 1, { type: "XK", id: "new-editor-key", fields: ["b"] });
  const saved = store.saveApplication(id, 3, definition);
  expect(saved.definition.documents[0]!.tables[0]!.keys).toEqual(table.keys);
  expect(saved.definition.documents[0]!.sourceTree).toBe("");
});

const edits: [string, (d: ApplicationDefinition) => void][] = [
  [
    "immutable type",
    (d) => {
      d.documents[0]!.tables[0]!.keys[1]!.type = "FK";
    },
  ],
  [
    "PK deletion",
    (d) => {
      d.documents[0]!.tables[0]!.keys.shift();
    },
  ],
  [
    "unknown member",
    (d) => {
      d.documents[0]!.tables[0]!.keys[0]!.fields.push("missing");
    },
  ],
  [
    "duplicate member",
    (d) => {
      d.documents[0]!.tables[0]!.keys[0]!.fields.push("a");
    },
  ],
  [
    "field removal bypass",
    (d) => {
      d.documents[0]!.tables[0]!.fields.shift();
    },
  ],
  [
    "misaligned metadata",
    (d) => {
      d.documents[0]!.tables[0]!.keys[1]!.components!.reverse();
    },
  ],
  [
    "ambiguous endpoint",
    (d) => {
      d.documents[0]!.tables[0]!.keys.push({
        type: "SK",
        id: "2",
        fields: ["c"],
      });
    },
  ],
  [
    "XK relationship",
    (d) => {
      const doc = d.documents[0]!;
      doc.tables[0]!.keys.push({ type: "XK", id: "3", fields: ["a", "b"] });
      doc.relationships[0]!.attributes.TableKey1ID = "3";
    },
  ],
  [
    "dangling endpoint repair",
    (d) => {
      d.documents[0]!.relationships[0]!.attributes.TableKey1ID = "missing";
    },
  ],
];

test("the first editing save cannot introduce malformed keys or an XK relationship", () => {
  for (const [label, edit] of edits.filter(
    ([label]) => label !== "PK deletion" && label !== "immutable type",
  )) {
    const store = new ProjectStore(
      mkdtempSync(join(tmpdir(), "xtea-m09-first-")),
    );
    const id = store.create({ name: label }).id;
    const definition = fixture();
    edit(definition);
    expect(() => store.saveApplication(id, 0, definition), label).toThrow(
      StorageError,
    );
    expect(store.application(id).revision).toBe(0);
  }
});

test("imported malformed keys remain visible and saveable, and can be repaired without normalization", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-m09-import-")),
  );
  const id = store.importLegacy({
    name: "Broken native keys",
    files: [
      {
        name: "keys.xead",
        base64: Buffer.from(
          `<System Name="Keys"><DataType ID="D" Name="Text" BasicType="String" Length="005" Decimal="0"/><Table ID="A" Name="A"><TableField ID="a" Name="A" DataTypeID="D" SortKey="0010"/><TableKey ID="1" Type="PK" SortKey=""><TableKeyField FieldID="a"/></TableKey><TableKey ID="2" Type="XK" Unknown="keep"><TableKeyField FieldID="ghost" AscDesc="Z" Unknown="keep"/></TableKey><TableKey ID="2" Type="SK"><TableKeyField FieldID="a"/></TableKey></Table></System>`,
        ).toString("base64"),
      },
    ],
  }).id;
  const initial = store.application(id);
  const definition = structuredClone(initial.definition);
  definition.documents[0]!.name = "Renamed draft";
  store.saveApplication(id, initial.revision, definition);
  expect(
    store.application(id).definition.documents[0]!.tables[0]!.keys,
  ).toEqual(initial.definition.documents[0]!.tables[0]!.keys);
  const table = definition.documents[0]!.tables[0]!;
  table.keys.splice(2, 1);
  // Resolve the ambiguous key ID first, retaining the identical unknown/missing member.
  // No position/partial-match identity is needed to allow this independent partial repair.
  store.saveApplication(id, initial.revision + 1, definition);
  table.keys[1]!.fields = ["a"];
  table.keys[1]!.components![0]!.field = "a";
  const repaired = store.saveApplication(id, initial.revision + 2, definition);
  expect(repaired.definition.documents[0]!.tables[0]!.keys[1]).toMatchObject({
    id: "2",
    attributes: { Unknown: "keep" },
    components: [{ field: "a", ascDesc: "Z", attributes: { Unknown: "keep" } }],
  });
});

for (const [label, edit] of edits)
  test("save atomically rejects " + label, () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), "xtea-m09-")));
    const id = store.create({ name: label }).id;
    const definition = fixture();
    store.saveApplication(id, 0, definition);
    const before = store.application(id);
    const changed = structuredClone(definition);
    edit(changed);
    try {
      store.saveApplication(id, 1, changed);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(StorageError);
      expect((error as StorageError).status).toBe(422);
    }
    expect(store.application(id)).toEqual(before);
  });

test("relationship-used reorder persists without metadata loss and valid endpoint repair releases membership", () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), "xtea-m09-")));
  const id = store.create({ name: "Reorder/repair" }).id;
  const definition = fixture();
  store.saveApplication(id, 0, definition);
  const doc = definition.documents[0]!;
  doc.tables[0] = moveKeyComponent(
    doc.tables[0]!,
    doc.tables[0]!.keys[1]!,
    1,
    0,
  );
  store.saveApplication(id, 1, definition);
  expect(
    new ProjectStore(store.root).application(id).definition.documents[0]!
      .tables[0]!.keys,
  ).toEqual(doc.tables[0]!.keys);
  doc.relationships[0]!.attributes.TableKey1ID = "1";
  // Repointing to the smaller PK requires the explicit FAMILY meaning as well.
  doc.relationships[0]!.type = "FAMILY";
  doc.tables[0]!.keys = doc.tables[0]!.keys.filter((key) => key.id !== "2");
  expect(store.saveApplication(id, 2, definition).revision).toBe(3);
});
