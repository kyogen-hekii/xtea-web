import { expect, test } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { newField } from "@xtea/model";
import { promptListFixture } from "../../../tests/fixtures/prompt-list";
import { ProjectStore } from "./index";
import { openDatabase } from "./sqlite";
import { physicalTable, quoteIdentifier as quote } from "./application-store";
import { filterPromptLists } from "./application-prompt-list";

function setup(
  configure: (fixture: ReturnType<typeof promptListFixture>) => void = () => {},
) {
  const f = promptListFixture("Edges");
  // A differently shaped, SQLIST-keyed code table permits repeated codes and SQL NULLs.
  f.codes.keys = [{ type: "PK", fields: ["SQLIST"] }];
  f.codes.fields.find((field) => field.id === "KBUSERKUBUN")!.nullable = true;
  f.codes.fields.find((field) => field.id === "TXUSERKUBUN")!.nullable = true;
  f.rows.fields.push({
    ...newField("AMOUNT", "金額"),
    type: "DECIMAL",
    size: 20,
    scale: 2,
    attributes: { TypeOptions: "VALUES(1.5;999999999999999999.99;1.5)" },
  });
  f.list.filters.push({
    source: f.rows.id + ".AMOUNT",
    caption: "金額",
    options: "PROMPT_LIST2",
    visible: true,
  });
  configure(f);
  const dir = mkdtempSync(join(tmpdir(), "xtea-prompt-edges-"));
  const store = new ProjectStore(dir);
  const id = store.create({ name: "edge cases" }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(dir, id, "data.sqlite3"));
  const physical = (table: string) =>
    quote(physicalTable(db, f.document.id, table));
  const code = db.prepare(
    "INSERT INTO " +
      physical(f.codes.id) +
      " (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)",
  );
  code.run("STATE".padEnd(16), "X".padEnd(8), " first ", 1);
  code.run("STATE".padEnd(16), "X".padEnd(8), " second ", 2);
  code.run("STATE".padEnd(16), null, null, 3);
  return { ...f, db, store, id, physical };
}

test("filter code lists preserve duplicates and SQL NULL blanks; decimal choice codes retain exact precision", () => {
  const f = setup();
  try {
    const lists = f.store.applicationFieldOptions(f.id, f.list.id)
      .filterMetadata!.filterPromptLists!;
    expect(lists["1"]?.items).toEqual([
      { value: "X", label: "first" },
      { value: "X", label: "second" },
      { value: "", label: "" },
    ]);
    expect(lists["4"]?.items).toEqual([
      { value: "1.50", label: "1.5" },
      { value: "999999999999999999.99", label: "999999999999999999.99" },
      { value: "1.50", label: "1.5" },
    ]);
    expect(() =>
      f.store.applicationList(f.id, f.list.id, { filters: '{"4":"1.51"}' }),
    ).toThrow("候補");
    expect(
      f.store.applicationList(f.id, f.list.id, { filters: '{"4":"1.50"}' })
        .total,
    ).toBe(0);
    f.rows.fields.find(
      (field) => field.id === "STATE",
    )!.attributes.TypeOptions = "VALUES(other),KUBUN(STATE),BOOLEAN(Y)";
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(
      f.store.applicationFieldOptions(f.id, f.list.id).filterMetadata
        ?.filterPromptLists?.["1"],
    ).toMatchObject({
      mode: "boolean",
      source: "boolean",
      items: [{ value: "Y" }, { value: "" }],
    });
    expect(() =>
      f.store.applicationList(f.id, f.list.id, { filters: '{"1":"X"}' }),
    ).toThrow("候補");
    expect(
      f.store.applicationList(f.id, f.list.id, { filters: '{"1":""}' }).total,
    ).toBe(0);
  } finally {
    f.db.close();
  }
});

test("assist DISTINCT is before trim; reference duplicates survive, ambiguous aliases and oversized lists fail visibly", () => {
  const f = setup();
  try {
    const row = f.db.prepare(
      "INSERT INTO " +
        f.physical(f.rows.id) +
        " (ID,OWNER,TERM) VALUES (?,?,?)",
    );
    row.run("1".padEnd(8), "H".padEnd(8), " Alpha ");
    row.run("2".padEnd(8), "H".padEnd(8), "Alpha");
    row.run("3".padEnd(8), "H".padEnd(8), "Alpha");
    expect(
      filterPromptLists(f.db, f.document, f.rows, f.list)["0"]?.items.map(
        (item) => item.value,
      ),
    ).toEqual(["Alpha", "Alpha"]);
    f.rows.references.push({ ...f.rows.references[0]!, id: "ambiguous" });
    expect(() => filterPromptLists(f.db, f.document, f.rows, f.list)).toThrow(
      "一意",
    );
    f.rows.references.pop();
    const insert = f.db.prepare(
      "INSERT INTO " + f.physical(f.lookup.id) + " (ID,TITLE) VALUES (?,?)",
    );
    for (let index = 0; index < 1001; index++)
      insert.run(index, "item" + index);
    expect(() => f.store.applicationFieldOptions(f.id, f.list.id)).toThrow(
      "1000",
    );
    f.list.filters[3]!.source = f.rows.id + ".TERM";
    expect(() => filterPromptLists(f.db, f.document, f.rows, f.list)).toThrow(
      "参照項目",
    );
  } finally {
    f.db.close();
  }
});

// XF100 3225–3335 / XF300 5753–5890: unselected sources must not be fetched.
// The same TypeOptions still apply normally when this field is used as a display/edit control.
test.each(["boolean", "assist"] as const)(
  "%s prompt-only filters ignore failing lower-priority KUBUN in public list, retained and tab paths",
  async (mode) => {
    const f = setup((fixture) => {
      fixture.rows.fields.find(
        (field) => field.id === "STATE",
      )!.attributes.TypeOptions =
        mode === "boolean" ? "BOOLEAN(Y;N),KUBUN(STATE)" : "KUBUN(STATE)";
      fixture.list.columns = fixture.list.columns.filter(
        (field) => !field.source.endsWith(".STATE"),
      );
      fixture.list.filters = [
        {
          source: fixture.rows.id + ".STATE",
          caption: "Filter only",
          visible: true,
          options: mode === "boolean" ? "PROMPT_LIST1" : "PROMPT_LIST0",
        },
      ];
      for (const detail of fixture.inquiry.details) {
        detail.columns = detail.columns.filter(
          (field) => !field.source.endsWith(".STATE"),
        );
        detail.filters = structuredClone(fixture.list.filters);
      }
    });
    try {
      const addCode = f.db.prepare(
        "INSERT INTO " +
          f.physical(f.codes.id) +
          " (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)",
      );
      for (let index = 4; index <= 1004; index++)
        addCode.run(
          "STATE".padEnd(16),
          String(index).padEnd(8),
          "unused",
          index,
        );
      f.db
        .prepare("INSERT INTO " + f.physical(f.header.id) + " (ID) VALUES (?)")
        .run("H".padEnd(8));
      const addRow = f.db.prepare(
        "INSERT INTO " +
          f.physical(f.rows.id) +
          " (ID,OWNER,TERM,STATE,CHANNEL,AMOUNT) VALUES (?,?,?,?,?,?)",
      );
      addRow.run(
        "1".padEnd(8),
        "H".padEnd(8),
        "Alpha",
        "Y".padEnd(8),
        "beta",
        "1.50",
      );
      addRow.run(
        "2".padEnd(8),
        "H".padEnd(8),
        "Alpine",
        "N".padEnd(8),
        "alpha",
        "1.50",
      );
      const expected =
        mode === "boolean"
          ? {
              mode: "boolean",
              source: "boolean",
              items: [
                { value: "Y", label: "はい" },
                { value: "N", label: "いいえ" },
              ],
            }
          : {
              mode: "assist",
              source: "records",
              items: [
                { value: "N", label: "N" },
                { value: "Y", label: "Y" },
              ],
            };
      const metadata = f.store.applicationFieldOptions(
        f.id,
        f.list.id,
      ).filterMetadata!;
      expect(metadata.filterPromptLists?.["0"]).toEqual(expected);
      expect(metadata.fieldChoices[f.rows.id + ".STATE"]).toBeUndefined();
      // The independent, visible VALUES column still uses the ordinary display choices.
      expect(
        metadata.fieldChoices[f.rows.id + ".CHANNEL"]?.items.map(
          (item) => item.value,
        ),
      ).toEqual(["beta", "alpha", "beta"]);
      expect(metadata.filterDefaults?.["0"]).toBe(
        mode === "boolean" ? "N" : "",
      );
      const initialPage = f.store.applicationList(f.id, f.list.id, {});
      expect(initialPage.total).toBe(mode === "boolean" ? 1 : 2);
      if (mode === "boolean")
        expect(initialPage.records.map((row) => row.key)).toEqual([
          { ID: "2" },
        ]);
      const query = { filters: '{"0":"Y"}' };
      const direct = f.store.applicationList(f.id, f.list.id, query);
      expect(direct.filterPromptLists?.["0"]).toEqual(expected);
      expect(direct.records.map((row) => row.key)).toEqual([{ ID: "1" }]);
      expect(() => f.store.applicationFieldOptions(f.id, "Edges_Edit")).toThrow(
        "1000",
      );
      const details = f.store.applicationFieldOptions(
        f.id,
        f.inquiry.id,
      ).details;
      expect(
        details.items?.[f.rows.id + ".CHANNEL"]?.items.map(
          (item) => item.value,
        ),
      ).toEqual(["beta", "alpha", "beta"]);
      for (const tab of ["items", "other"]) {
        const initial = f.store.applicationDetail(
          f.id,
          f.inquiry.id,
          tab,
          { ID: "H" },
          {},
        );
        expect(initial.filterDefaults?.["0"]).toBe(
          mode === "boolean" ? "N" : "",
        );
        expect(initial.total).toBe(mode === "boolean" ? 1 : 2);
        const page = f.store.applicationDetail(
          f.id,
          f.inquiry.id,
          tab,
          { ID: "H" },
          query,
        );
        expect(page.filterPromptLists?.["0"]).toEqual(expected);
        expect(page.records.map((row) => row.key)).toEqual([{ ID: "1" }]);
      }
      const state = await f.store.startExecution(
        f.id,
        f.start.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        "owner",
      );
      if (state.pending?.dialog.kind !== "selection") throw Error(state.error);
      expect(state.pending.dialog.metadata?.filterPromptLists?.["0"]).toEqual(
        expected,
      );
      expect(state.pending.dialog.metadata?.filterDefaults?.["0"]).toBe(
        mode === "boolean" ? "N" : "",
      );
      expect(
        f.store.queryExecution(
          f.id,
          state.id,
          state.pending.stepId,
          {},
          "owner",
        ).total,
      ).toBe(mode === "boolean" ? 1 : 2);
      expect(
        f.store
          .queryExecution(f.id, state.id, state.pending.stepId, query, "owner")
          .records.map((row) => row.key),
      ).toEqual([{ ID: "1" }]);
      await f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending.stepId,
          cancel: true,
          values: {},
        },
        "owner",
      );
    } finally {
      f.db.close();
    }
  },
);
