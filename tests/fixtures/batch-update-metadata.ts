import { expect } from 'vitest';
import type { SQLOutputValue } from 'node:sqlite';

type SqlRow = Record<string, SQLOutputValue>;
type Snapshot = { tables: SqlRow[][]; history: SqlRow[]; versions: SqlRow[] };

/** Seeded batch-list fixture: a late BU rollback leaves just one generated detail UPDATE. */
export function expectOnlyBatchDetailUpdate(
  before: Snapshot,
  after: Snapshot,
  batch: { id: string; table: string },
  id: number,
  note: string,
) {
  const old = before.tables[0]!.find((row) => row.ID === id)!;
  const next = { ...old, COUNT: 12, NOTE: note, UPDCOUNTER: Number(old.UPDCOUNTER) + 1 };
  expect(after.tables).toEqual([
    before.tables[0]!.map((row) => (row === old ? next : row)),
    ...before.tables.slice(1),
  ]);
  expect(after.history.slice(0, -1)).toEqual(before.history);
  const audit = after.history.at(-1)!;
  expect(audit).toMatchObject({ operation: 'update', function_id: batch.id });
  const image = (row: SqlRow, json: SQLOutputValue | undefined) => {
    const revision = JSON.parse(String(json)).revision;
    expect(revision).toMatch(/^[a-f0-9]{64}$/);
    const { UPDCOUNTER: _counter, ...fields } = row;
    expect(JSON.parse(String(json))).toEqual({
      key: { TENANT: '2026', ID: String(id) },
      values: Object.fromEntries(
        Object.entries({ ...fields, GROUP: String(fields.GROUP).trimEnd() }).map(([key, value]) => [
          key,
          String(value),
        ]),
      ),
      revision,
    });
    return revision;
  };
  expect(image(next, audit.after_json)).not.toBe(image(old, audit.before_json));
  const selected = (row: SqlRow) =>
    row.table_id === batch.table && row.record_key === JSON.stringify(['2026', String(id)]);
  const oldVersion = before.versions.find(selected);
  const newVersion = after.versions.find(selected);
  expect(oldVersion?.token).toMatch(/^[a-f0-9-]{36}$/);
  expect(newVersion?.token).toMatch(/^[a-f0-9-]{36}$/);
  expect(newVersion?.token).not.toBe(oldVersion?.token);
  expect(after.versions).toEqual(
    before.versions.map((row) => (row === oldVersion ? { ...row, token: newVersion?.token } : row)),
  );
}
