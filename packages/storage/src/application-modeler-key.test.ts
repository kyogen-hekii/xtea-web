import { test, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  moveKeyComponent,
  validateApplication,
  type ApplicationDefinition,
} from "@xtea/model";
import { ProjectStore, StorageError } from "./index";
import { openDatabase } from "./sqlite";

/** Web作成の実行定義。複合PK・SK・昇降付きXKを持ち、参照で関係使用中のキーを作る。 */
function runnableFixture(prefix: string): ApplicationDefinition {
  const document = newDocument("runtime", prefix + "_APP", prefix + " の業務");
  const parent = newTable(prefix + "_ORG", "組織");
  parent.fields = [
    { ...newField("ID", "識別子"), nullable: false, size: 10 },
    { ...newField("LABEL", "名称"), nullable: false },
  ];
  parent.keys = [{ type: "PK", fields: ["ID"], id: "1", sortKey: "" }];
  const child = newTable(prefix + "_ITEM", "記録");
  child.fields = [
    { ...newField("REF", "所属"), nullable: false, size: 10 },
    { ...newField("SEQ", "番号"), type: "INTEGER", size: 10, nullable: false },
    { ...newField("AMOUNT", "金額"), type: "DECIMAL", size: 20, scale: 2 },
    { ...newField("MEMO", "摘要") },
  ];
  child.keys = [
    {
      type: "PK",
      fields: ["REF", "SEQ"],
      id: "1",
      sortKey: "",
      components: [
        { field: "REF", sortKey: "0010" },
        { field: "SEQ", sortKey: "0020" },
      ],
    },
    { type: "SK", fields: ["MEMO"], id: "2", sortKey: "010" },
    {
      type: "XK",
      fields: ["AMOUNT", "SEQ"],
      id: "3",
      sortKey: "900",
      components: [
        { field: "AMOUNT", sortKey: "0010", ascDesc: "D" },
        { field: "SEQ", sortKey: "0020", ascDesc: "A" },
      ],
    },
  ];
  child.references = [
    {
      id: "owner",
      target: parent.id,
      alias: "",
      fields: ["REF"],
      targetFields: ["ID"],
      displayFields: ["LABEL"],
      enforce: true,
      attributes: {},
    },
  ];
  document.tables = [parent, child];
  document.functions = [
    newFunction(prefix + "_FORM", parent, "XF200"),
    newFunction(prefix + "_ITEM", child, "XF200"),
  ];
  document.relationships = [
    {
      id: "rel-owner",
      type: "FAMILY",
      from: parent.id,
      to: child.id,
      attributes: { TableKey1ID: "1", TableKey2ID: "1" },
    },
  ];
  return { formatVersion: 2, documents: [document], mappings: [] };
}

const designXead = () => ({
  name: "keys.xead",
  base64: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><System Name="キーの設計">
  <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
  <Table ID="10" Name="部門" SortKey="AT010">
    <TableField ID="1" Name="部門コード" Alias="CDBUMON" DataTypeID="01" NotNull="true" SortKey="0010"/>
    <TableField ID="2" Name="年度" Alias="DTNENDO" DataTypeID="01" SortKey="0020"/>
    <TableKey ID="1" SortKey="" Type="PK">
      <TableKeyField FieldID="1" SortKey="0010"/>
    </TableKey>
    <TableKey ID="3" SortKey="900" Type="XK" Custom="キーの痕跡">
      <TableKeyField FieldID="2" SortKey="0010" AscDesc="D" Hint="構成の痕跡"/>
      <TableKeyField FieldID="1" SortKey="0020" AscDesc="A"/>
    </TableKey>
  </Table>
</System>`,
  ).toString("base64"),
});

const runtimeXeaf = () => ({
  name: "keys.xeaf",
  base64: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><System Name="キーの実行">
  <Subsystem ID="A" Name="基本管理"/>
  <Table ID="AT010" Name="部門実行">
    <Field ID="CDBUMON" Name="部門コード" Type="CHAR" Size="5" Nullable="F" Order="0010"/>
    <Field ID="TXBUMON" Name="部門名" Type="VARCHAR" Size="30" Nullable="F" Order="0020"/>
    <Key Type="PK" Fields="CDBUMON"/>
    <Key Type="SK" Fields="TXBUMON"/>
  </Table>
  <Function ID="AF010" Name="部門を編集" Type="XF200" PrimaryTable="AT010">
    <Field DataSource="AT010.CDBUMON"/>
    <Field DataSource="AT010.TXBUMON"/>
  </Function>
</System>`,
  ).toString("base64"),
});

const physicalName = (store: ProjectStore, id: string, table: string) => {
  const db = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    const binding = db
      .prepare("SELECT physical FROM xtea_table_bindings WHERE table_id = ?")
      .get(table) as { physical: string };
    return binding.physical;
  } finally {
    db.close();
  }
};

test("web-created keys keep identity and direction through save, apply and reopen", () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), "xtea-key-")));
  const id = store.create({ name: "キーの適用" }).id;
  const definition = runnableFixture("Key");
  const doc = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  // 保存→再読込でキーのメタデータがそのまま残る。
  const reloaded = new ProjectStore(store.root).application(id);
  const child = reloaded.definition.documents[0]!.tables[1]!;
  expect(child.keys.map((key) => [key.type, key.id, key.sortKey])).toEqual([
    ["PK", "1", ""],
    ["SK", "2", "010"],
    ["XK", "3", "900"],
  ]);
  expect(child.keys[2]!.components).toEqual([
    { field: "AMOUNT", sortKey: "0010", ascDesc: "D" },
    { field: "SEQ", sortKey: "0020", ascDesc: "A" },
  ]);
  store.applyApplication(id, 1, doc.id);
  const physical = physicalName(store, id, child.id);
  const db = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    // 原典のCreateTable生成と同じく、XKは降順(D)を含む索引になり、SKは一意索引。
    const ddl = (name: string) =>
      String(
        db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name)
          ?.sql ?? "",
      ).toUpperCase();
    const indexes = db
      .prepare("SELECT name FROM pragma_index_list(?) ORDER BY name")
      .all(physical) as { name: string }[];
    const xkIndex = indexes.find((item) => ddl(item.name).includes("AMOUNT"));
    const skIndex = indexes.find((item) => ddl(item.name).includes("MEMO"));
    expect(xkIndex).toBeDefined();
    expect(/AMOUNT".*DESC/.test(ddl(xkIndex!.name))).toBe(true);
    expect(skIndex).toBeDefined();
    expect(ddl(skIndex!.name)).toContain("UNIQUE");
    expect(ddl(skIndex!.name)).not.toContain("DESC");
  } finally {
    db.close();
  }
  // 昇降をAへ戻す（メタデータだけの変更）。索引名は変わり、データ側には触れない。
  const before = structuredClone(reloaded.definition);
  const flipped = structuredClone(reloaded.definition);
  flipped.documents[0]!.tables[1]!.keys[2]!.components![0]!.ascDesc = "A";
  store.saveApplication(id, 1, flipped);
  store.applyApplication(id, 2, doc.id);
  const physicalAfter = physicalName(store, id, child.id);
  expect(physicalAfter).toBe(physical);
  const db2 = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    const names = (
      db2
        .prepare("SELECT name FROM pragma_index_list(?)")
        .all(physicalAfter) as {
        name: string;
      }[]
    ).map((item) => item.name);
    // 降順署名を含む索引は消え、旧来の昇順索引と同じ名前に戻る。
    const ddl = (name: string) =>
      String(
        db2.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name)
          ?.sql ?? "",
      );
    expect(names.some((name) => /DESC/.test(ddl(name).toUpperCase()))).toBe(
      false,
    );
  } finally {
    db2.close();
  }
  // 再読込後も昇降はAに保たれ、元の定義は書き換わっていない。
  const reopened = new ProjectStore(store.root).application(id);
  expect(
    reopened.definition.documents[0]!.tables[1]!.keys[2]!.components![0]!
      .ascDesc,
  ).toBe("A");
  expect(reopened.revision).toBe(2);
  expect(before.documents[0]!.tables[1]!.keys[2]!.components![0]!.ascDesc).toBe(
    "D",
  );
});

test("imported design keys keep identity, direction and unknown attributes across save and reload", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-design-")),
  );
  const id = store.importLegacy({
    name: "キーの設計取込",
    files: [designXead()],
  }).id;
  const initial = store.application(id);
  const table = initial.definition.documents[0]!.tables[0]!;
  // 取込時点で原典の表現がそのまま残る。構成順はSortKey昇順（物理順ではない）。
  expect(table.keys[1]).toEqual({
    type: "XK",
    fields: ["2", "1"],
    id: "3",
    sortKey: "900",
    components: [
      {
        field: "2",
        sortKey: "0010",
        ascDesc: "D",
        attributes: { Hint: "構成の痕跡" },
      },
      { field: "1", sortKey: "0020", ascDesc: "A" },
    ],
    attributes: { Custom: "キーの痕跡" },
  });
  expect(table.keys[0]).toEqual({
    type: "PK",
    fields: ["1"],
    id: "1",
    sortKey: "",
    components: [{ field: "1", sortKey: "0010" }],
  });
  store.saveApplication(id, 0, initial.definition);
  const reopened = new ProjectStore(store.root).application(id);
  expect(reopened.definition.documents[0]!.tables[0]!.keys).toEqual(table.keys);
  // 原本ツリーのキー要素も保持される。
  expect(initial.definition.documents[0]!.sourceTree).toContain("キーの痕跡");
  // 設計専用モデルはDB適用なしで利用できる。
  expect(initial.activeRevision).toBeNull();
});

test("imported runtime keys apply without metadata and keep the primary key order", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-runtime-")),
  );
  const id = store.importLegacy({
    name: "キーの実行取込",
    files: [runtimeXeaf()],
  }).id;
  const initial = store.application(id);
  const document = initial.definition.documents[0]!;
  // Native runtime has no component metadata; E08 retains node identity for stable key edits/export.
  expect(
    document.tables[0]!.keys.every((key) => !!key.id && !key.components),
  ).toBe(true);
  expect(
    document.tables[0]!.keys.map(({ type, fields }) => ({ type, fields })),
  ).toEqual([
    { type: "PK", fields: ["CDBUMON"] },
    { type: "SK", fields: ["TXBUMON"] },
  ]);
  store.saveApplication(id, 0, initial.definition);
  store.applyApplication(id, 1, document.id);
  const created = store.writeApplicationRecord(id, "AF010", "create", {
    definitionRevision: 1,
    values: { CDBUMON: "D1", TXBUMON: "開発部" },
  })!;
  expect(created.key).toEqual({ CDBUMON: "D1" });
  // SKの一意制約は取込後も効く。
  expect(() =>
    store.writeApplicationRecord(id, "AF010", "create", {
      definitionRevision: 1,
      values: { CDBUMON: "D2", TXBUMON: "開発部" },
    }),
  ).toThrow();
  const reopened = new ProjectStore(store.root).application(id);
  expect(reopened.definition.documents[0]!.tables[0]!.keys).toEqual(
    document.tables[0]!.keys,
  );
});

/** レビュー（RV-01）の反例に沿った設計定義。関係が子のSK（id=2）を参照している。 */
function designFixture(): ApplicationDefinition {
  const document = newDocument("design", "KEY_DESIGN", "キー境界の設計");
  // Relationship repairs must be semantically valid too, not merely point at existing keys.
  document.domains = {
    format: 1,
    entries: [
      {
        id: "identity",
        name: "Identity",
        type: "VARCHAR",
        size: 10,
        scale: 0,
        sqlExpression: "",
        attributes: {},
      },
      {
        id: "part",
        name: "Part",
        type: "VARCHAR",
        size: 100,
        scale: 0,
        sqlExpression: "",
        attributes: {},
      },
    ],
  };
  const parent = newTable("P", "親");
  parent.fields = [
    {
      ...newField("ID", "識別子"),
      nullable: false,
      size: 10,
      domainId: "identity",
    },
    newField("P1", "親項目"),
  ];
  parent.keys = [{ type: "PK", fields: ["ID"], id: "1", sortKey: "" }];
  const child = newTable("C", "子");
  child.fields = [
    {
      ...newField("ID", "識別子"),
      nullable: false,
      size: 10,
      domainId: "identity",
    },
    { ...newField("C1", "子項目1"), size: 10, domainId: "identity" },
    { ...newField("C2", "子項目2"), domainId: "part" },
  ];
  child.keys = [
    { type: "PK", fields: ["ID"], id: "1", sortKey: "" },
    // id=1との前方一致で誤って解決しないことも検査するため、参照先はid=11にする。
    { type: "SK", fields: ["C1", "C2"], id: "11", sortKey: "010" },
  ];
  document.tables = [parent, child];
  // M11 validates shared domain identity and physical correspondence at save, not just keys.
  document.domains = {
    format: 1,
    entries: [
      {
        id: "D1",
        name: "Identity",
        type: "VARCHAR",
        size: 10,
        scale: 0,
        sqlExpression: "",
        attributes: {},
      },
      {
        id: "D2",
        name: "Extension",
        type: "VARCHAR",
        size: 100,
        scale: 0,
        sqlExpression: "",
        attributes: {},
      },
    ],
  };
  parent.fields[0]!.domainId = "D1";
  child.fields[0]!.domainId = "D1";
  child.fields[1] = { ...child.fields[1]!, domainId: "D1", size: 10 };
  child.fields[2]!.domainId = "D2";
  document.relationships = [
    {
      id: "R1",
      type: "FAMILY",
      from: "P",
      to: "C",
      attributes: { TableKey1ID: "1", TableKey2ID: "11" },
    },
  ];
  return { formatVersion: 2, documents: [document], mappings: [] };
}

const childKeys = (definition: ApplicationDefinition) =>
  definition.documents[0]!.tables[1]!.keys;
const referencedChildKey = (definition: ApplicationDefinition) =>
  childKeys(definition).find((key) => key.id === "11")!;

function saveDesignFixture(name: string) {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-boundary-")),
  );
  const id = store.create({ name }).id;
  const definition = designFixture();
  store.saveApplication(id, 0, definition);
  return { store, id, definition };
}

function caughtStorageError(action: () => unknown): StorageError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    return error as StorageError;
  }
  throw new Error("StorageErrorが必要な操作が成功しました。");
}

test("referenced-key save guard preserves membership while allowing legacy and metadata-rich reorder", () => {
  const { store, id, definition } = saveDesignFixture("キー順序の保存");

  // componentsの無い旧Web形でも、構成項目が同じなら順序だけの変更を保存できる。
  const legacyOrder = structuredClone(definition);
  referencedChildKey(legacyOrder).fields = ["C2", "C1"];
  expect(validateApplication(legacyOrder)).toEqual([]);
  expect(store.saveApplication(id, 1, legacyOrder).revision).toBe(2);
  expect(referencedChildKey(store.application(id).definition)).toEqual({
    type: "SK",
    fields: ["C2", "C1"],
    id: "11",
    sortKey: "010",
  });

  // 記述メタデータは関係中でも追加でき、構成要素の未知属性は項目IDに結び付いて残る。
  const metadataRich = structuredClone(legacyOrder);
  Object.assign(referencedChildKey(metadataRich), {
    sortKey: "020",
    components: [
      { field: "C2", sortKey: "0010", attributes: { Marker: "C2" } },
      { field: "C1", sortKey: "0020", attributes: { Marker: "C1" } },
    ],
    attributes: { Custom: "保存可" },
  });
  expect(store.saveApplication(id, 2, metadataRich).revision).toBe(3);

  // 原典のドラッグ並替相当。fieldsとcomponentsを一緒に並べ替えた最終形をそのまま保存し、
  // guardが順序を元へ書き戻したり、ID/構成属性/未知属性を落としたりしない。
  const reordered = structuredClone(metadataRich);
  Object.assign(referencedChildKey(reordered), {
    fields: ["C1", "C2"],
    components: [
      { field: "C1", sortKey: "0010", attributes: { Marker: "C1" } },
      { field: "C2", sortKey: "0020", attributes: { Marker: "C2" } },
    ],
  });
  expect(validateApplication(reordered)).toEqual([]);
  expect(store.saveApplication(id, 3, reordered).revision).toBe(4);
  expect(referencedChildKey(store.application(id).definition)).toEqual(
    referencedChildKey(reordered),
  );

  // 同じid="1"でも、関係の子側が参照するid="11"とは別キー。別table/sideのIDとも
  // 前方一致せず、関係に使われていない子PKの構成変更は保存できる。
  const unrelated = structuredClone(reordered);
  childKeys(unrelated)[0]!.fields = ["ID", "C1"];
  expect(store.saveApplication(id, 4, unrelated).revision).toBe(5);
  expect(childKeys(store.application(id).definition)[0]!.fields).toEqual([
    "ID",
    "C1",
  ]);
});

test("saving a membership change or removal of a known relationship-referenced key is rejected atomically (RV-01)", () => {
  const { store, id, definition } = saveDesignFixture("キー境界");
  const before = store.application(id).definition;
  const changed = (fields: string[]) => {
    const next = structuredClone(definition);
    referencedChildKey(next).fields = fields;
    return next;
  };

  // A→B型の置換は拒否する。順序ではなく、保持している構成項目の所属が変わるため。
  const substitution = caughtStorageError(() =>
    store.saveApplication(id, 1, changed(["C1", "ID"])),
  );
  expect(substitution.status).toBe(422);
  expect(substitution.message).toContain(
    "テーブル関連（R1）で使われているキー（C #11）の構成は変更できません",
  );

  // Setだけの比較では見逃す重複追加も、長さ・重複数を含むmembership差として拒否する。
  expect(() =>
    store.saveApplication(id, 1, changed(["C1", "C2", "C2"])),
  ).toThrow("構成は変更できません");

  // 参照を残したまま参照先キー自体を除く保存も拒否される。
  const removed = structuredClone(definition);
  removed.documents[0]!.tables[1]!.keys = childKeys(removed).filter(
    (key) => key.id !== "11",
  );
  expect(() => store.saveApplication(id, 1, removed)).toThrow(
    "構成は変更できません",
  );

  // 次定義で同じIDのキーを複数にして参照先を曖昧にする迂回も、既知キーの保持にならない。
  const ambiguousNext = structuredClone(definition);
  childKeys(ambiguousNext).push({ type: "SK", fields: ["C1", "C2"], id: "11" });
  expect(() => store.saveApplication(id, 1, ambiguousNext)).toThrow(
    "構成は変更できません",
  );

  // 拒否の後、版・下書き定義は一切変わらない（トランザクション全体が無効）。
  const after = store.application(id);
  expect(after.revision).toBe(1);
  expect(after.definition).toEqual(before);
});

test("save guard permits repair when the prior relationship endpoint has no uniquely resolved key", () => {
  // 欠落キーを追加する修復: 以前には凍結できる構成が存在しないため、同じ関係ID/束縛でも許す。
  const missing = designFixture();
  missing.documents[0]!.tables[1]!.keys = childKeys(missing).filter(
    (key) => key.id !== "11",
  );
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-repair-")),
  );
  const id = store.create({ name: "欠落キーの修復" }).id;
  // Seed a pre-existing malformed revision, not a new invalid editing PUT.
  store.saveApplication(id, 0, designFixture());
  const missingDb = openDatabase(join(store.root, id, "data.sqlite3"));
  missingDb
    .prepare(
      "UPDATE xtea_definition_versions SET definition=? WHERE revision=1",
    )
    .run(JSON.stringify(missing));
  missingDb.close();
  expect(store.saveApplication(id, 1, designFixture()).revision).toBe(2);
  expect(referencedChildKey(store.application(id).definition).fields).toEqual([
    "C1",
    "C2",
  ]);

  // 同じIDのキーが複数ある旧下書きも参照先を一意に解決できない。1つへ修復する保存を許し、
  // 「最初に見つかったキー」を既知の構成と誤認して不正定義を固定しない。
  const ambiguous = designFixture();
  childKeys(ambiguous).push({
    type: "SK",
    fields: ["ID"],
    id: "11",
    sortKey: "020",
  });
  const store2 = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-repair-")),
  );
  const id2 = store2.create({ name: "曖昧キーの修復" }).id;
  store2.saveApplication(id2, 0, designFixture());
  const ambiguousDb = openDatabase(join(store2.root, id2, "data.sqlite3"));
  ambiguousDb
    .prepare(
      "UPDATE xtea_definition_versions SET definition=? WHERE revision=1",
    )
    .run(JSON.stringify(ambiguous));
  ambiguousDb.close();
  expect(store2.saveApplication(id2, 1, designFixture()).revision).toBe(2);
  expect(
    childKeys(store2.application(id2).definition).filter(
      (key) => key.id === "11",
    ),
  ).toHaveLength(1);
});

test("detaching or repointing the retained relationship in the same final definition releases the old key", () => {
  const detachedFixture = saveDesignFixture("キー関係の解除");
  const detached = structuredClone(detachedFixture.definition);
  detached.documents[0]!.relationships = [];
  referencedChildKey(detached).fields = ["ID"];
  expect(
    detachedFixture.store.saveApplication(detachedFixture.id, 1, detached)
      .revision,
  ).toBe(2);

  const repointedFixture = saveDesignFixture("キー関係の付替");
  const repointed = structuredClone(repointedFixture.definition);
  repointed.documents[0]!.relationships[0]!.attributes.TableKey2ID = "1";
  // The new key is equal to the parent, no longer a strict superset.
  repointed.documents[0]!.relationships[0]!.type = "SUBTYPE";
  referencedChildKey(repointed).fields = ["ID"];
  expect(
    repointedFixture.store.saveApplication(repointedFixture.id, 1, repointed)
      .revision,
  ).toBe(2);
  expect(
    repointedFixture.store.application(repointedFixture.id).definition,
  ).toEqual({
    ...repointed,
    referenceOrderVersion: 1,
  });
});

test("metadata-only key edits leave schema, rows, audit and row versions untouched; only the intended XK DESC changes", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-index-")),
  );
  const id = store.create({ name: "キー索引の不変" }).id;
  const definition = runnableFixture("Idx");
  const doc = definition.documents[0]!;
  const child = doc.tables[1]!;
  // XKは昇順のまま出発させる（意図したDESC変更だけを観測するため）。
  child.keys[2]!.components = [
    { field: "AMOUNT", sortKey: "0010", ascDesc: "A" },
    { field: "SEQ", sortKey: "0020", ascDesc: "A" },
  ];
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, "Idx_FORM", "create", {
    definitionRevision: 1,
    values: { ID: "S1", LABEL: "営業部" },
  });
  store.writeApplicationRecord(id, "Idx_ITEM", "create", {
    definitionRevision: 1,
    values: { REF: "S1", SEQ: "1", AMOUNT: "1200.50", MEMO: "最初の記録" },
  });
  const second = store.writeApplicationRecord(id, "Idx_ITEM", "create", {
    definitionRevision: 1,
    values: { REF: "S1", SEQ: "2", AMOUNT: "900", MEMO: "二番目" },
  })!;
  store.writeApplicationRecord(id, "Idx_ITEM", "update", {
    definitionRevision: 1,
    key: second.key,
    revision: second.revision,
    values: { AMOUNT: "950" },
  });
  const physical = physicalName(store, id, child.id);
  const parentPhysical = physicalName(store, id, doc.tables[0]!.id);
  const schemaOf = (db: ReturnType<typeof openDatabase>) =>
    (
      db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all() as {
        name: string;
        sql: string;
      }[]
    ).map((row) => row.name + "::" + (row.sql ?? ""));
  const rowsOf = (db: ReturnType<typeof openDatabase>) => ({
    parent: db.prepare('SELECT * FROM "' + parentPhysical + '"').all(),
    child: db
      .prepare('SELECT * FROM "' + physical + '" ORDER BY REF, SEQ')
      .all(),
    history: db.prepare("SELECT * FROM xtea_app_history ORDER BY at, id").all(),
    versions: db
      .prepare(
        "SELECT * FROM xtea_app_versions ORDER BY document, table_id, record_key",
      )
      .all(),
    // バインドのdefinition列は表定義そのもの（記述メタデータの変更が正しく反映される）
    // ため、比較は物理対応（document, table_id, physical）に限る。
    bindings: db
      .prepare(
        "SELECT document, table_id, physical FROM xtea_table_bindings ORDER BY document, table_id",
      )
      .all(),
  });
  const dbBefore = openDatabase(join(store.root, id, "data.sqlite3"));
  const before = { schema: schemaOf(dbBefore), data: rowsOf(dbBefore) };
  dbBefore.close();

  // 同じrelation/key IDを残した構成項目の除去は、適用済み実行定義でも保存境界で拒否する。
  // 競合版の409を先に判定し、現行版の422拒否では下書き/有効版/業務値/監査/行版を変えない。
  const membershipViolation = structuredClone(definition);
  const violatedPk = membershipViolation.documents[0]!.tables[1]!.keys[0]!;
  violatedPk.fields = ["REF"];
  violatedPk.components = [{ field: "REF", sortKey: "0010" }];
  const stale = caughtStorageError(() =>
    store.saveApplication(id, 0, membershipViolation),
  );
  expect(stale.status).toBe(409);
  const rejected = caughtStorageError(() =>
    store.saveApplication(id, 1, membershipViolation),
  );
  expect(rejected.status).toBe(422);
  expect(store.application(id)).toMatchObject({
    revision: 1,
    activeRevision: 1,
    activeDocument: doc.id,
    definition,
  });
  const activeAfterReject = store.activeApplication(id);
  expect(activeAfterReject.revision).toBe(1);
  expect(activeAfterReject.document).toEqual(doc);
  const dbAfterReject = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    expect({
      schema: schemaOf(dbAfterReject),
      data: rowsOf(dbAfterReject),
    }).toEqual(before);
  } finally {
    dbAfterReject.close();
  }

  // 純粋な記述メタデータ変更を先に実測する。applyは既存索引へCREATE ... IF NOT EXISTSを
  // 発行するが、DROPや別名索引の作成はなく、sqlite_schema/行/監査/行版は変わらない。
  const metadataOnly = structuredClone(definition);
  const metadataChild = metadataOnly.documents[0]!.tables[1]!;
  metadataChild.keys[2]!.sortKey = "950";
  metadataChild.keys[2]!.id = "replacement-web-identity"; // Identity metadata must NOT change SQLite index identity.
  metadataChild.keys[2]!.attributes = { Custom: "索引外の記述" };
  metadataChild.keys[2]!.components![0]!.attributes = { Hint: "構成の記述" };
  const originalExec = DatabaseSync.prototype.exec;
  const metadataExecuted: string[] = [];
  DatabaseSync.prototype.exec = function (sql: string) {
    metadataExecuted.push(sql);
    return originalExec.call(this, sql);
  };
  try {
    store.saveApplication(id, 1, metadataOnly);
    store.applyApplication(id, 2, doc.id);
  } finally {
    DatabaseSync.prototype.exec = originalExec;
  }
  const metadataIndexDdl = metadataExecuted.filter((sql) =>
    /CREATE (UNIQUE )?INDEX|DROP INDEX/i.test(sql),
  );
  expect(metadataIndexDdl.filter((sql) => /DROP INDEX/i.test(sql))).toEqual([]);
  expect(metadataIndexDdl).toHaveLength(2);
  expect(
    metadataIndexDdl.every((sql) =>
      /CREATE (UNIQUE )?INDEX IF NOT EXISTS/i.test(sql),
    ),
  ).toBe(true);
  const dbAfterMetadata = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    expect(schemaOf(dbAfterMetadata)).toEqual(before.schema);
    expect(rowsOf(dbAfterMetadata)).toEqual(before.data);
  } finally {
    dbAfterMetadata.close();
  }

  // 続いてXKの意図した昇降変更だけを加え、全接続の索引DDL文を記録する。
  const executed: string[] = [];
  DatabaseSync.prototype.exec = function (sql: string) {
    executed.push(sql);
    return originalExec.call(this, sql);
  };
  try {
    const edited = structuredClone(metadataOnly);
    edited.documents[0]!.tables[1]!.keys[2]!.components![0]!.ascDesc = "D";
    store.saveApplication(id, 2, edited);
    store.applyApplication(id, 3, doc.id);
  } finally {
    DatabaseSync.prototype.exec = originalExec;
  }
  const indexDdl = executed.filter((sql) =>
    /CREATE (UNIQUE )?INDEX|DROP INDEX/i.test(sql),
  );
  const dbAfter = openDatabase(join(store.root, id, "data.sqlite3"));
  const afterSchema = schemaOf(dbAfter);
  const afterData = rowsOf(dbAfter);
  dbAfter.close();
  // 変わったスキーマ要素はXKの索引だけ（旧索引が消え、DESC付きの別名索引が現れる）。
  // 索引名はハッシュのため、消えた/現れた実体（SQL）で対象を確認する。
  const removed = before.schema.filter((entry) => !afterSchema.includes(entry));
  const added = afterSchema.filter((entry) => !before.schema.includes(entry));
  expect(removed).toHaveLength(1);
  expect(added).toHaveLength(1);
  expect(removed[0]!.split("::")[0]).toMatch(/^xtea_idx_/);
  expect(added[0]!.split("::")[0]).toMatch(/^xtea_idx_/);
  expect(added[0]!).toContain("AMOUNT");
  expect(added[0]!).toContain(physical);
  expect(added[0]!.toUpperCase()).toContain("DESC");
  expect(removed[0]!.toUpperCase()).not.toContain("DESC");
  // 実行された索引DDL: 旧XK索引のDROPが1回。CREATEは新XK索引と、同一性情が不変で
  // 無No-opのSK索引のIF NOT EXISTS（索引の作り直しではない）の計2回。PKには触れない。
  const drops = indexDdl.filter((sql) => /DROP INDEX/i.test(sql));
  const plainCreates = indexDdl.filter((sql) => /CREATE INDEX/i.test(sql));
  const uniqueCreates = indexDdl.filter((sql) =>
    /CREATE UNIQUE INDEX/i.test(sql),
  );
  expect(drops).toHaveLength(1);
  expect(drops[0]!).toContain(removed[0]!.split("::")[0]);
  // 非ユニークのCREATEは新XK索引（DESC付き）だけ。SKの一意索引は同一性情が不変のため
  // IF NOT EXISTSのNo-opとして実行されるだけで、DESCに変わらない。PK（親表）は対象外。
  expect(plainCreates).toHaveLength(1);
  expect(plainCreates[0]!).toContain("DESC");
  expect(plainCreates[0]!).toContain(added[0]!.split("::")[0]);
  const skName = before.schema
    .find((entry) => entry.includes("MEMO"))!
    .split("::")[0]!;
  expect(uniqueCreates).toHaveLength(1);
  expect(uniqueCreates[0]!).toContain(skName);
  expect(uniqueCreates[0]!.toUpperCase()).not.toContain("DESC");
  expect(indexDdl.some((sql) => sql.includes(parentPhysical))).toBe(false);
  // 行・監査・行版・バインドは1つも変わらない。
  expect(afterData).toEqual(before.data);
  // 昇降を戻すと、索引名・DDLは最初の適用と完全一致へ戻り、索引のDROPは走らない。
  const executed2: string[] = [];
  DatabaseSync.prototype.exec = function (sql: string) {
    executed2.push(sql);
    return originalExec.call(this, sql);
  };
  try {
    store.saveApplication(id, 3, structuredClone(metadataOnly));
    store.applyApplication(id, 4, doc.id);
  } finally {
    DatabaseSync.prototype.exec = originalExec;
  }
  // 昇降を戻すと、DESC付きで作ったv3索引は要らなくなりDROPされる（意図したXKの後始末）。
  // v1と同じ名前・DDLの索引はIF NOT EXISTSのNo-opで生き続け、スキーマは元へ完全一致する。
  const drops2 = executed2.filter((sql) => /DROP INDEX/i.test(sql));
  expect(drops2).toHaveLength(1);
  expect(drops2[0]!).toContain(added[0]!.split("::")[0]);
  const dbReverted = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    expect(schemaOf(dbReverted)).toEqual(before.schema);
    expect(rowsOf(dbReverted)).toEqual(before.data);
  } finally {
    dbReverted.close();
  }
  // SKの構成に昇降Dが残っても、PK/SKの索引の意味は変わらない（原典DDLはXKの降順だけ）。
  const skWithDirection = structuredClone(metadataOnly);
  const skChild = skWithDirection.documents[0]!.tables[1]!;
  skChild.keys[1]!.components = [
    { field: "MEMO", sortKey: "0010", ascDesc: "D" },
  ];
  store.saveApplication(id, 4, skWithDirection);
  store.applyApplication(id, 5, doc.id);
  const dbSk = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    expect(schemaOf(dbSk)).toEqual(before.schema);
    expect(rowsOf(dbSk)).toEqual(before.data);
  } finally {
    dbSk.close();
  }
});

test("reordering an XK applies column order and aligned DESC without changing business rows", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-reorder-")),
  );
  const id = store.create({ name: "Composite index order" }).id;
  const definition = runnableFixture("Move");
  const doc = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, "Move_FORM", "create", {
    definitionRevision: 1,
    values: { ID: "P", LABEL: "Parent" },
  });
  store.writeApplicationRecord(id, "Move_ITEM", "create", {
    definitionRevision: 1,
    values: { REF: "P", SEQ: "1", AMOUNT: "42", MEMO: "Row" },
  });
  const physical = physicalName(store, id, doc.tables[1]!.id);
  const db = openDatabase(join(store.root, id, "data.sqlite3"));
  const rows = db.prepare('SELECT * FROM "' + physical + '"').all();
  const history = db
    .prepare("SELECT * FROM xtea_app_history ORDER BY id")
    .all();
  db.close();
  const child = doc.tables[1]!;
  doc.tables[1] = moveKeyComponent(child, child.keys[2]!, 1, 0);
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, doc.id);
  const after = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    const indexes = after
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type='index' AND tbl_name=?",
      )
      .all(physical);
    const index = indexes.find((row) => String(row.sql).includes("AMOUNT"))!;
    const columns = after
      .prepare('PRAGMA index_xinfo("' + index.name + '")')
      .all()
      .filter((column) => column.key === 1);
    expect(columns.map((column) => [column.name, column.desc])).toEqual([
      ["SEQ", 0],
      ["AMOUNT", 1],
    ]);
    expect(after.prepare('SELECT * FROM "' + physical + '"').all()).toEqual(
      rows,
    );
    expect(
      after.prepare("SELECT * FROM xtea_app_history ORDER BY id").all(),
    ).toEqual(history);
  } finally {
    after.close();
  }
});

test("a failed apply with a duplicate SK leaves values, audit, versions and schema exactly as before", () => {
  const store = new ProjectStore(
    mkdtempSync(join(tmpdir(), "xtea-key-rollback-")),
  );
  const id = store.create({ name: "キー適用の取消" }).id;
  const definition = runnableFixture("Rb");
  const doc = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, "Rb_FORM", "create", {
    definitionRevision: 1,
    values: { ID: "S1", LABEL: "営業部" },
  });
  store.writeApplicationRecord(id, "Rb_ITEM", "create", {
    definitionRevision: 1,
    values: { REF: "S1", SEQ: "1", AMOUNT: "1200.50", MEMO: "最初の記録" },
  });
  // 同じREFを持つ2行目を作る（SKをREFへ変えたときに重複検査が効く行を作る）。
  store.writeApplicationRecord(id, "Rb_ITEM", "create", {
    definitionRevision: 1,
    values: { REF: "S1", SEQ: "2", AMOUNT: "900", MEMO: "二番目" },
  });
  const physical = physicalName(store, id, doc.tables[1]!.id);
  const schemaOf = (db: ReturnType<typeof openDatabase>) =>
    (
      db.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all() as {
        name: string;
        sql: string;
      }[]
    ).map((row) => row.name + "::" + (row.sql ?? ""));
  const rowsOf = (db: ReturnType<typeof openDatabase>) => ({
    child: db
      .prepare('SELECT * FROM "' + physical + '" ORDER BY REF, SEQ')
      .all(),
    history: db.prepare("SELECT * FROM xtea_app_history ORDER BY at, id").all(),
    versions: db
      .prepare(
        "SELECT * FROM xtea_app_versions ORDER BY document, table_id, record_key",
      )
      .all(),
  });
  const dbBefore = openDatabase(join(store.root, id, "data.sqlite3"));
  const before = { schema: schemaOf(dbBefore), data: rowsOf(dbBefore) };
  dbBefore.close();
  // SKの構成を、既存行が重複する列へ変えて適用すると拒否され、何も変わらない。
  const duplicateSk = structuredClone(definition);
  duplicateSk.documents[0]!.tables[1]!.keys[1]!.fields = ["REF"];
  store.saveApplication(id, 1, duplicateSk);
  expect(() => store.applyApplication(id, 2, doc.id)).toThrow(
    /ユニークキーの重複/,
  );
  const dbAfter = openDatabase(join(store.root, id, "data.sqlite3"));
  try {
    expect(schemaOf(dbAfter)).toEqual(before.schema);
    expect(rowsOf(dbAfter)).toEqual(before.data);
  } finally {
    dbAfter.close();
  }
});
