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
test.each(['instance', 'session'] as const)(
  'FIX-1118c %s transfer preserves special numbers in direct, map, object and array members',
  async (call) => {
    const probe = `function inspect(p) {
      var expected=['-Infinity','NaN','Infinity','-Infinity','3','null'];
      function read(v,i){return v===null ? 'null' : String(i===0 ? 1/v : v);}
      var map=p.get('MAP'), array=p.get('ARRAY'), obj=p.get('OBJECT');
      for(var i=0;i<expected.length;i++) {
        var key='v'+i, want=expected[i];
        if(read(p.get(key),i)!==want || read(map.get(key),i)!==want || read(array[i],i)!==want || read(obj[key],i)!==want) throw Error('wrong special value '+key);
      }
      if (obj.literal.$number!=='-0') throw Error('ordinary object was decoded as a private tag');
    }`;
    const f = numericContractModel(
      false,
      `${probe}
      var p=instance.parmMap, factory=instance.returnMap.clone(), a=[-0,0/0,1/0,-1/0,3,null], o={literal:{$number:'-0'}};
      factory.clear(); for(var i=0;i<a.length;i++) {var key='v'+i; factory.put(key,a[i]);o[key]=a[i];p.put(key,a[i]);}
      p.put('MAP',factory);p.put('OBJECT',o);p.put('ARRAY',a);inspect(p);
      var returned=${call === 'session' ? "session.executeFunction('NC_CHILD',p);" : "(instance.callFunction('NC_CHILD'),instance.returnMap);"}
      inspect(returned); if(returned.get('OBJECT')!==o || returned.get('ARRAY')!==a || returned.get('MAP')!==factory) throw Error('lost shared identity');
      instance.returnMap.put('AFTER','yes');`,
      `${probe}
      inspect(instance.parmMap);instance.returnMap.putAll(instance.parmMap);`,
    );
    const path = mkdtempSync(join(tmpdir(), 'fix-1118c-special-'));
    const store = new ProjectStore(path),
      id = store.create({ name: 'Special numbers' }).id;
    try {
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const state = await store.startExecution(
        id,
        'NC_ROOT',
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.AFTER).toBe('yes');
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
);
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
    expect(observationDeltas(normalizeDecimalJson(native, item), recorded, actual)).toEqual(
      deltas[item.case as keyof typeof deltas],
    );
    expect(common(recorded, item)).toEqual(
      common(normalizeDecimalJson({ ...native, before: nativeRecorded }, item).before, item),
    );
    if (actual) {
      expect(
        [...actual.before].sort((a: { key: string }, b: { key: string }) =>
          a.key.localeCompare(b.key),
        ),
      ).toEqual([...recorded].sort((a, b) => a.key.localeCompare(b.key)));
    }
    if (item.family === 'negative-zero') {
      for (const row of recorded) {
        expect(row.value.zero, `${row.key}: direct/pre-vector`).toBe('-Infinity');
        expect(row.copied.zero, `${row.key}: local Map copy`).toBe('-Infinity');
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
      expect(childSigns, 'actual child transfer').toEqual(nativeSigns);
      expect(returnSigns, 'actual returned value').toEqual(nativeSigns);
    }
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(common(actual, item)).toEqual(common(normalizeDecimalJson(native, item), item));
    return { actual, state, recorded, nativeRecorded };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
// JSON numeric tokens may use the Web spelling 0 rather than decimal 0.0.
// String() and all other dimensions are compared independently and exactly.
function normalizeDecimalJson(native: Trace, item: Case): Trace {
  if (item.family !== 'decimal') return native;
  const copy = structuredClone(native);
  for (const phase of ['before', 'child', 'after'] as const)
    for (const row of copy[phase])
      for (const field of ['value', 'copied'] as const) {
        const scalar = row[field] as { json: string } | undefined;
        if (!scalar) continue;
        expect(scalar.json).toBe('0.0');
        scalar.json = '0';
      }
  return copy;
}
function common(value: unknown, item: Case, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => common(v, item, key));
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  key = typeof object.key === 'string' ? object.key : key;
  const excluded =
    item.family === 'long'
      ? ['json']
      : key === 'shadow/array-signed-zero'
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
      .map(([k, v]) => [k, common(v, item, key)]),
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
          : item.family === 'nonfinite'
            ? '46'
            : null;
  if (alarm === '38')
    test.fails.each([false, true])(
      `O09-1113B-38 grouped desired-native Long JSON ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.actual).toEqual(JSON.parse(item.observation));
      },
    );
  if (alarm && alarm !== '38')
    test.each([false, true])(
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
        } else if (alarm === '46') {
          // Only the native array insertion followed by 1/x differs (45).
          expect(common(result.actual, item)).toEqual(common(native, item));
        } else expect(result.actual).toEqual(normalizeDecimalJson(native, item));
      },
    );
  if (item.family === 'numeric-key-identity') {
    const keys = (rows: Trace['before']) =>
      ['size', 'integer', 'double'].map(
        (key) =>
          (
            rows.find((row) => row.key === `shadow/java-numeric-keys-${key}`)!.value as {
              text: string;
            }
          ).text,
      );
    test('O09-1113B-43 both native Drivers retain distinct Integer and Double keys', () => {
      for (const side of [reference.binary, reference.pinned]) {
        const native = JSON.parse(
          side.numericPrograms.find((c) => c.case === item.case)!.observation,
        ) as Trace;
        for (const phase of [native.before, native.child, native.after])
          expect(keys(phase)).toEqual(['2', 'integer', 'double']);
      }
    });
    test.each([false, true])(
      `O09-1113B-43 Web Map unifies numeric keys ${item.case} imported=%s`,
      async (imported) => {
        const { actual, recorded } = await observed(imported, item);
        for (const phase of [recorded, actual.child, actual.after])
          expect(keys(phase)).toEqual(['1', 'double', 'double']);
      },
    );
  }
  if (item.program === 'shadow' && ['ordinary', 'nonfinite'].includes(item.family)) {
    const key =
      item.family === 'ordinary' ? 'shadow/array-signed-zero' : 'shadow/array-signed-reciprocal';
    const sign = (rows: Trace['before']) => {
      const value = rows.find((row) => row.key === key)!.value as { zero: string; number: string };
      return item.family === 'ordinary' ? value.zero : value.number;
    };
    test(`O09-1113B-45 native array insertion loses signed zero ${item.case}`, () => {
      for (const side of [reference.binary, reference.pinned]) {
        const native = JSON.parse(
          side.numericPrograms.find((c) => c.case === item.case)!.observation,
        ) as Trace;
        for (const phase of [native.before, native.child, native.after])
          expect(sign(phase)).toBe('Infinity');
      }
    });
    test.each([false, true])(
      `O09-1113B-45 Web numeric array retains signed zero ${item.case} imported=%s`,
      async (imported) => {
        const { actual, recorded } = await observed(imported, item);
        for (const phase of [recorded, actual.child, actual.after])
          expect(sign(phase)).toBe('-Infinity');
      },
    );
  }
}
