import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-physical-columns-1118-reference.json';
import {
  physicalColumnModel,
  type PhysicalColumnCase,
} from '../../../tests/fixtures/o09-physical-columns';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { exactDecimalOperation } from './application-decimal';
const admitted = reference.binary.physicalColumns.filter((item) => item.admitted);
const longKind = (item: PhysicalColumnCase) =>
  item.selected?.javaClass === 'java.lang.Long' && item.mode !== 'read-exact-long';
const precision = (item: PhysicalColumnCase) =>
  item.type === 'DECIMAL' && ['read-value', 'set-value'].includes(item.mode);
const doubleText = (item: PhysicalColumnCase) =>
  item.type === 'DOUBLE' && item.mode === 'set-value';
test('W12 actual typed JDBC original columns and actual caller qualify including refused empty physical values', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.physicalColumns).toEqual(reference.pinned.physicalColumns);
  expect(reference.binary.physicalColumns).toHaveLength(68);
  expect(admitted).toHaveLength(61);
  for (const side of ['binary', 'pinned'] as const)
    for (const item of reference[side].physicalColumns) {
      expect(item.before).toEqual(item.after);
      if (item.admitted) {
        expect(item.column).toEqual(item.selected);
        expect(item.returnCode).toBe('00');
        expect(item.caller!.type).toBeDefined();
        if (item.mode === 'read-exact-long') {
          expect(item.jdbc!.text).toBe('9007199254740993');
          expect(item.selected!.text).toBe('9007199254740993');
          expect(item.caller!.number).toBe('9007199254740992');
          expect(item.caller!.json).toBe('9007199254740993');
        }
        if (precision(item) && item.mode === 'read-value') {
          expect(item.jdbc!.javaClass).toBe('java.math.BigDecimal');
          expect(item.jdbc!.text).toBe('999999999999999999.99');
          expect(item.column!.text).toBe('1.0E18');
        }
      } else {
        expect(item.mode).toBe('read-empty');
        expect(item.before).toEqual([]);
        expect(item.sqlState).toMatch(/^22/);
      }
    }
});
async function observe(imported: boolean, item: PhysicalColumnCase) {
  const f = physicalColumnModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-physical-column-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Physical typed column' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      const fields = f.table.fields.filter((field) => !field.virtual).map((field) => field.id),
        row = item.before[0]!;
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, f.table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
      ).run(...fields.map((field) => row[field as keyof typeof row]));
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        const statement = db.prepare(
          `SELECT * FROM ${q(physicalTable(db, f.document.id, f.table.id))} ORDER BY ID`,
        );
        statement.setReadBigInts(true);
        return statement.all();
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      f.caller,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('selection');
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    expect(page.records).toHaveLength(1);
    const row = page.records[0]!;
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        selection: { key: row.key, revision: row.revision },
      },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(snapshot()).toEqual(before);
    const caller = {
        type: state.result?.OBS_TYPE,
        text: state.result?.OBS_TEXT,
        number: state.result?.OBS_NUMBER,
        zero: state.result?.OBS_ZERO,
        json: state.result?.OBS_JSON,
      },
      actual = {
        caller,
        replyText: row.replyValues?.[f.table.id + '.VAL'],
        values: row.values[f.table.id + '.VAL'],
        selected: state.result?.[f.table.id + '.VAL'],
      };
    const native = item.caller!;
    expect(caller.text).toBe(native.text);
    expect(caller.number).toBe(native.number);
    if (!longKind(item)) {
      expect(caller.type).toBe(native.type);
      expect(caller.zero).toBe(native.zero);
    }
    if (item.mode !== 'read-exact-long') expect(caller.json).toBe(native.json);
    if (!precision(item) && !doubleText(item)) {
      if (item.column!.javaClass === 'null') expect(actual.replyText).toBeNull();
      else if (
        ['INTEGER', 'BIGINT', 'DECIMAL', 'DOUBLE'].includes(item.type) &&
        item.column!.text !== ''
      )
        expect(exactDecimalOperation('cmp', String(actual.replyText), item.column!.text)).toBe(0); // Same integral numeric text only; no type/NULL/-0 waiver.
      else expect(actual.replyText).toBe(item.column!.text);
    }
    return actual;
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: PhysicalColumnCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of admitted)
  test.each([false, true])(
    `W12 physical column controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
for (const item of admitted.filter(longKind))
  test.each([false, true])(
    `O09-1113B-37 original Long column typeof and strict-zero ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      // D12(c): Web safe integers are numbers, not Java Long host objects.
      // Independently pin the original object's actual strict-zero result.
      expect(item.caller!.type).toBe('object');
      expect(item.caller!.zero).toBe('not-zero');
      expect({ type: result.caller.type, zero: result.caller.zero }).toEqual({
        type: 'number',
        zero: Number(item.caller!.text) === 0 ? 'Infinity' : 'not-zero',
      });
    },
  );
for (const item of admitted.filter((item) => item.mode === 'read-exact-long'))
  test.each([false, true])(
    `O09-1113B-38 original exact Long JSON is numeric ${item.case} imported=%s`,
    async (imported) => {
      expect((await observed(imported, item)).caller.json).toBe(item.caller!.json);
    },
  );
for (const item of admitted.filter(precision))
  test.each([false, true])(
    `O09-1113B-39 original DECIMAL column loses precision ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      // D18(a): native column loses an exact JDBC/setter decimal; preserve it.
      expect(item.column!.text).toBe('1.0E18');
      expect(item.caller!.number).toBe('1000000000000000000');
      expect(String(result.replyText)).toBe('999999999999999999.99');
    },
  );
for (const item of admitted.filter(doubleText))
  test.each([false, true])(
    `O09-1113B-40 original DOUBLE setter displays coerced value ${item.case} imported=%s`,
    async (imported) => {
      const result = await observed(imported, item);
      expect(exactDecimalOperation('cmp', String(result.replyText), item.column!.text)).toBe(0);
    },
  );
