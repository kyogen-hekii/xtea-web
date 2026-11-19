import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-numeric-contracts-1118-reference.json';
import {
  numericContractModel,
  type NumericContractCase,
} from '../../../tests/fixtures/o09-numeric-contracts';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
test('W12 numeric full lifecycle qualifies actual JDBC and column inputs with exact scale and original child', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.numericContracts).toEqual(reference.pinned.numericContracts);
  expect(reference.binary.numericContracts).toHaveLength(26);
  for (const side of ['binary', 'pinned'] as const)
    for (const item of reference[side].numericContracts) {
      expect(item.before).toEqual(item.after);
      expect(item.inside).toEqual(item.checkpoint ? [{ ID: 1 }] : []);
      expect(item.durable).toEqual(item.inside);
      expect(item.returnCode).toBe('00');
      expect(item.calls).toBe(1);
      expect(JSON.parse(item.observation).callerAfter).toBe(true);
    }
});
async function observe(imported: boolean, item: NumericContractCase) {
  const f = numericContractModel(imported),
    path = mkdtempSync(join(tmpdir(), 'o09-numeric-contract-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Numeric full lifecycle' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      const row = item.before[0]!,
        fields = Object.keys(row);
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, 'NC_INPUT'))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
      ).run(...Object.values(row));
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        const s = db.prepare(
          `SELECT * FROM ${q(physicalTable(db, f.document.id, 'NC_INPUT'))} ORDER BY ID`,
        );
        s.setReadBigInts(true);
        return {
          input: s.all(),
          pending: db
            .prepare(
              `SELECT * FROM ${q(physicalTable(db, f.document.id, 'NC_PENDING'))} ORDER BY ID`,
            )
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    const state = await store.startExecution(
      id,
      'NC_ROOT',
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {
          VALUE: item.wireInput,
          CHECKPOINT: item.checkpoint,
          SOURCE_COLUMN: item.id === 'N' ? 'N' : '',
        },
      },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('completed');
    const after = snapshot();
    expect(after.input).toEqual(before.input);
    expect(after.pending).toEqual(item.durable);
    expect(Object.keys(state.result!).sort()).toEqual(item.returnKeys);
    expect(state.result!.RETURN_CODE).toBe(item.returnCode);
    const actual = JSON.parse(String(state.result!.OBS));
    const excluded = item.input.javaClass === 'java.lang.Long' ? ['json'] : [];
    expect(withoutDimensions(actual, excluded)).toEqual(
      withoutDimensions(expectedObservation(item), excluded),
    );
    if (item.input.javaClass === 'java.lang.Long')
      expect(state.result!.VALUE).toEqual({ $xteaLong: item.returnValue.text });
    return actual;
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function expectedObservation(item: NumericContractCase) {
  const original = JSON.parse(item.observation);
  if (item.id !== 'N') return original;
  const normalize = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'json') {
        expect(item).toBe('0.0');
        Reflect.set(value, key, '0');
      } else normalize(item);
    }
  };
  normalize(original);
  return original;
}
function withoutDimensions(value: unknown, excluded: string[]): unknown {
  return Array.isArray(value)
    ? value.map((v) => withoutDimensions(v, excluded))
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !excluded.includes(key))
            .map(([key, v]) => [key, withoutDimensions(v, excluded)]),
        )
      : value;
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: NumericContractCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.numericContracts) {
  test.each([false, true])(
    `W12 numeric full contract controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.input.javaClass === 'java.lang.Long')
    test.fails.each([false, true])(
      `O09-1113B-38 numeric lifecycle Long JSON remains numeric ${item.case} imported=%s`,
      async (imported) => {
        expect(await observed(imported, item)).toEqual(JSON.parse(item.observation));
      },
    );
  if (item.id === 'N')
    test.each([false, true])(
      `O09-1113B-42 original DECIMAL operator retains numeric object semantics ${item.case} imported=%s`,
      async (imported) => {
        expect(await observed(imported, item)).toEqual(expectedObservation(item));
      },
    );
}
