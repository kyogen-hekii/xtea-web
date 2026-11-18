import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-numeric-programs-1118-reference.json';
import deltas from '../../../tests/fixtures/o09-numeric-program-deltas.json';
import {
  observationDeltas,
  type Trace,
} from '../../../tests/fixtures/o09-numeric-observation-deltas';
import { numericContractModel } from '../../../tests/fixtures/o09-numeric-contracts';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.numericPrograms)[number];
test('W12 grouped176 numeric programs qualify actual Driver eval Map and child boundaries', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.numericPrograms).toEqual(reference.pinned.numericPrograms);
  expect(reference.binary.numericPrograms).toHaveLength(9);
  expect(
    reference.binary.numericPrograms.reduce(
      (n, c) => n + JSON.parse(c.observation).before.length,
      0,
    ),
  ).toBe(176);
  for (const c of reference.binary.numericPrograms) {
    expect(c.before).toEqual(c.after);
    expect(c.pending).toEqual([{ ID: 1 }]);
    expect(c.returnCode).toBe('00');
    expect(JSON.parse(c.observation).callerAfter).toBe(true);
  }
});
async function observe(imported: boolean, item: Case) {
  const f = numericContractModel(
      imported,
      item.rootScript,
      item.childScript,
      reference.binary.numericProgramDefinitionXml,
    ),
    path = mkdtempSync(join(tmpdir(), 'o09-numeric-program-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Grouped numeric programs' }).id;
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
          observations: db
            .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, 'NC_OBS'))} ORDER BY ID`)
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot(),
      state = await store.startExecution(
        id,
        'NC_ROOT',
        { requestId: randomUUID(), definitionRevision: 1, parameters: item.wireParameters },
        'owner',
      ),
      after = snapshot(),
      actual = state.result?.PROGRAM_OBS ? JSON.parse(String(state.result.PROGRAM_OBS)) : null;
    expect(after.input).toEqual(before.input);
    expect(after.pending).toEqual(item.pending);
    expect(after.observations.map((row) => row.ID)).toEqual(item.observations.map((row) => row.ID));
    const recorded = after.observations.map((row) => JSON.parse(String(row.OBS))),
      nativeRecorded = item.observations.map((row) => JSON.parse(row.OBS));
    const native = JSON.parse(item.observation) as Trace;
    expect(observationDeltas(native, recorded, actual)).toEqual(
      deltas[item.case as keyof typeof deltas],
    );
    expect(common(recorded, item, 'before')).toEqual(common(nativeRecorded, item, 'before'));
    if (actual) {
      expect(
        [...actual.before].sort((a: { key: string }, b: { key: string }) =>
          a.key.localeCompare(b.key),
        ),
      ).toEqual([...recorded].sort((a, b) => a.key.localeCompare(b.key)));
    }
    if (item.family === 'negative-zero') {
      for (const row of recorded) {
        // This observation already follows a real child call; every other
        // negative-zero input is a direct expression before the vector transfer.
        const sign = row.key === 'map-call/negative-zero' ? 'Infinity' : '-Infinity';
        expect(row.value.zero, `${row.key}: direct/pre-vector`).toBe(sign);
        expect(row.copied.zero, `${row.key}: local Map copy`).toBe(sign);
      }
      const childSigns = (actual as Trace).child.map((row) => [
        row.key,
        (row.value as { zero: string }).zero,
      ]);
      const returnSigns = (actual as Trace).after.map((row) => [
        row.key,
        (row.value as { zero: string }).zero,
      ]);
      const nativeSigns = native.child.map((row) => [row.key, '-Infinity']);
      expect(native.child.map((row) => [row.key, (row.value as { zero: string }).zero])).toEqual(
        nativeSigns,
      );
      expect(native.after.map((row) => [row.key, (row.value as { zero: string }).zero])).toEqual(
        nativeSigns,
      );
      expect(childSigns, 'actual child transfer').toEqual(
        nativeSigns.map(([key]) => [key, 'Infinity']),
      );
      expect(returnSigns, 'actual returned value').toEqual(
        nativeSigns.map(([key]) => [key, 'Infinity']),
      );
    }
    if (item.family === 'nonfinite') {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('Map value cannot be serialized:');
      expect(actual).toBeNull();
    } else {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(common(actual, item)).toEqual(common(native, item));
    }
    return { actual, state, recorded, nativeRecorded };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function common(value: unknown, item: Case, phase = '', key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => common(v, item, phase, key));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  key = typeof object.key === 'string' ? object.key : key;
  const excluded =
    item.family === 'long'
      ? ['json']
      : item.family === 'decimal'
        ? ['type', 'plus', 'json']
        : (item.family === 'negative-zero' &&
              (phase !== 'before' || key === 'map-call/negative-zero')) ||
            key === 'shadow/array-signed-zero'
          ? ['zero']
          : key === 'shadow/array-signed-reciprocal'
            ? ['text', 'number', 'plus', 'minus', 'times', 'divide']
            : key === 'shadow/java-numeric-keys-size'
              ? ['text', 'number', 'plus', 'minus', 'times', 'divide', 'json']
              : key === 'shadow/java-numeric-keys-integer'
                ? ['text', 'plus', 'json']
                : [];
  return Object.fromEntries(
    Object.entries(object)
      .filter(([k]) => !excluded.includes(k))
      .map(([k, v]) => [
        k,
        common(v, item, ['before', 'child', 'after'].includes(k) ? k : phase, key),
      ]),
  );
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.numericPrograms) {
  test.each([false, true])(
    `W12 grouped numeric full program controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  const alarm =
    item.family === 'long'
      ? '38'
      : item.family === 'decimal'
        ? '42'
        : item.family === 'negative-zero'
          ? '44'
          : item.family === 'numeric-key-identity'
            ? '43'
            : item.family === 'nonfinite'
              ? '46'
              : null;
  if (alarm)
    test.fails.each([false, true])(
      `O09-1113B-${alarm} grouped desired-native numeric contract ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        const native = JSON.parse(item.observation) as Trace;
        if (alarm === '44') {
          const signs = (trace: Trace, phase: 'child' | 'after') =>
            trace[phase].map((row) => [row.key, (row.value as { zero: string }).zero]);
          expect({
            child: signs(result.actual, 'child'),
            after: signs(result.actual, 'after'),
          }).toEqual({ child: signs(native, 'child'), after: signs(native, 'after') });
        } else expect(result.actual).toEqual(native);
      },
    );
  if (item.program === 'shadow' && ['ordinary', 'nonfinite'].includes(item.family))
    test.fails.each([false, true])(
      `O09-1113B-45 original numeric array loses signed zero ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.recorded).toEqual(result.nativeRecorded);
      },
    );
}
