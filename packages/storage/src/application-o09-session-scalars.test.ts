import { afterAll, afterEach, expect, test } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { cpSync, mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import reference from '../../../docs/inventory/driver-session-scalars-1113a-reference.json';
import {
  o09SessionScalar,
  scalarDifference,
  scalarRecordedDifferences,
  scalarD18Differences,
  type ScalarCase,
} from '../../../tests/fixtures/o09-session-scalars';
import { measureFixture, measureFixtureAsync } from '../../../tests/fixtures/test-timing';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await measureFixtureAsync('scalar.cleanup', async () => {
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    });
  }
});
test('W12 scalar snapshot/input, Float bits and original version outcomes are immutable', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.publicSessionFormatDate).toBe(true);
  expect(reference.pinned.publicSessionFormatDate).toBe(false);
  expect(
    createHash('sha256').update(readFileSync(reference.o09Provenance.probe.snapshot)).digest('hex'),
  ).toBe(reference.probeSha256);
  expect(reference.binary.scalarApiCases).toHaveLength(86);
  for (const item of reference.binary.scalarApiCases) {
    expect(item.rowsAfter).toEqual(item.rowsBefore);
    expect(item.clockDayAfter).toBe(item.clockDayBefore);
    const pinned = reference.pinned.scalarApiCases.find((c) => c.case === item.case)!;
    if (item.kind === 'format-api') expect(pinned.available).toBe(false);
    else {
      const { publicFormat: _binary, ...binaryCommon } = item,
        { publicFormat: _pinned, ...pinnedCommon } = pinned;
      expect(binaryCommon).toEqual(pinnedCommon);
    }
    if (item.publicFormat?.available)
      expect({ returned: item.publicFormat.returned, value: item.publicFormat.value }).toEqual({
        returned: item.returned,
        value: item.value,
      });
    if (item.valueClass === 'java.lang.Float') {
      const b = new ArrayBuffer(4),
        v = new DataView(b);
      v.setFloat32(0, Number(item.value));
      expect(v.getInt32(0)).toBe(item.floatBits);
    }
  }
});
const localDay = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
type ScalarModel = ReturnType<typeof o09SessionScalar>;
let templateItem: ScalarCase | undefined;
const templates = new Map<
  boolean,
  { root: string; id: string; documentId: string; inputs: string }
>();
function clearTemplates() {
  for (const { root } of templates.values()) rmSync(root, { recursive: true, force: true });
  templates.clear();
  templateItem = undefined;
}
afterAll(clearTemplates);

function preparedScalar(
  store: ProjectStore,
  model: ScalarModel,
  item: ScalarCase,
  imported: boolean,
) {
  // Adjacent control/match variants repeat the same fixture. Bound the cache to
  // that cohort, not the whole file. The captured input is still read, verified
  // and imported in each case; never substitute a cached runtime observation.
  if (templateItem !== item) {
    clearTemplates();
    templateItem = item;
  }
  // The import allocates a fresh UUID even for identical source bytes. This
  // single-document fixture has no cross-document references; reuse the saved
  // UUID for its table bindings instead of treating it as a new schema.
  const inputs = JSON.stringify([
    { ...model.definition, documents: [{ ...model.document, id: '' }] },
    model.seeds,
  ]);
  let template = templates.get(imported);
  if (template && template.inputs !== inputs) {
    rmSync(template.root, { recursive: true, force: true });
    templates.delete(imported);
    template = undefined;
  }
  if (!template) {
    const root = mkdtempSync(join(tmpdir(), 'o09-scalar-template-'));
    try {
      const source = new ProjectStore(root);
      const id = measureFixture('scalar.create-and-apply', () => {
        const id = source.create({ name: 'Scalar API observations' }).id;
        source.saveApplication(id, 0, model.definition);
        source.applyApplication(id, 1, model.document.id);
        return id;
      });
      measureFixture('scalar.seed', () => {
        using db = openDatabase(join(root, id, 'data.sqlite3'));
        // No reader observes this precondition until the template is closed.
        // Preserve the captured order and raw text; batch only setup commits.
        transaction(db, () => {
          for (const seed of model.seeds) {
            const table = q(physicalTable(db, model.document.id, seed.table));
            const statements = new Map<string, ReturnType<typeof db.prepare>>();
            for (const row of seed.rows) {
              const keys = Object.keys(row);
              const columns = keys.map(q).join(',');
              let insert = statements.get(columns);
              if (!insert) {
                insert = db.prepare(
                  `INSERT INTO ${table}(${columns}) VALUES(${keys.map(() => '?').join(',')})`,
                );
                statements.set(columns, insert);
              }
              insert.run(...keys.map((key) => row[key]!));
            }
          }
        });
      });
      // All setup connections are closed; source has never started an execution.
      template = { root, id, inputs, documentId: model.document.id };
      templates.set(imported, template);
    } catch (error) {
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }
  const { root, id } = template;
  measureFixture('scalar.copy-template', () =>
    cpSync(join(root, id), join(store.root, id), {
      recursive: true,
      force: false,
      errorOnExist: true,
      filter(file) {
        if (/(?:-wal|-shm|-journal)$/i.test(basename(file)))
          throw Error('A scalar fixture template must not have a live SQLite sidecar.');
        return true;
      },
    }),
  );
  return { id, documentId: template.documentId };
}

async function scalar(imported: boolean, item: ScalarCase) {
  const model = measureFixture('scalar.capture-and-import', () => o09SessionScalar(imported, item)),
    store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-scalars-')));
  stores.push(store);
  const { id, documentId } = preparedScalar(store, model, item, imported);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const tableName = (logical: string) => q(physicalTable(db, documentId, logical));
  const snapshot = () =>
    Object.fromEntries(
      model.document.tables.map((t) => [
        t.id,
        db
          .prepare(
            'SELECT * FROM ' +
              tableName(t.id) +
              ' ORDER BY ' +
              t.keys
                .find((k) => k.type === 'PK')!
                .fields.map(q)
                .join(','),
          )
          .all()
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([key, value]) => [
                key,
                value === null ? null : String(value),
              ]),
            ),
          ),
      ]),
    );
  let before;
  try {
    for (const change of model.changes) {
      let sql = change;
      for (const table of model.document.tables)
        sql = sql.replace(new RegExp('\\b' + table.id + '\\b', 'g'), tableName(table.id));
      db.exec(sql);
    }
    // Owned fixture staging: canonical CHAR padding only, including raw SQL corruptions.
    // NUMERIC/DATE text is never parsed, rounded, normalized or replaced with defaults.
    for (const table of model.document.tables) {
      const chars = table.fields.filter((f) => f.type === 'CHAR');
      if (!chars.length) continue;
      for (const row of db.prepare('SELECT rowid AS __row, * FROM ' + tableName(table.id)).all())
        for (const field of chars)
          if (typeof row[field.id] === 'string')
            db.prepare(
              'UPDATE ' + tableName(table.id) + ' SET ' + q(field.id) + '=? WHERE rowid=?',
            ).run(String(row[field.id]).padEnd(field.size), row.__row as number);
    }
    before = snapshot();
    expect(before).toEqual(item.rowsBefore);
  } catch (error) {
    db.close();
    throw error;
  }
  const clockDayBefore = localDay();
  let state;
  try {
    state = await measureFixtureAsync('scalar.execute', () =>
      store.startExecution(
        id,
        model.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      ),
    );
    expect(['completed', 'failed', 'cancelled']).toContain(state.status);
    expect(snapshot()).toEqual(before);
  } finally {
    db.close();
  }
  const result = {
    clockDayBefore,
    clockDayAfter: localDay(),
    // This is the scalar API body's return, not XF000.execute's Map99 return.
    returned: state.status === 'completed' && state.result?.RETURN_CODE !== '99',
    value: state.result?.VALUE ?? null,
    error: state.error ?? (state.result?.RETURN_CODE === '99' ? state.logs.join('\n') : null),
  };
  mkdirSync('.scratch/o09-native/web-session-scalars', { recursive: true });
  writeFileSync(
    '.scratch/o09-native/web-session-scalars/' + item.case + '-' + imported + '.json',
    JSON.stringify(result, null, 2),
  );
  expect(result.error ?? '').not.toMatch(/is not a function|redeclaration|Unknown function/i);
  return result;
}
for (const item of reference.binary.scalarApiCases) {
  test.each([false, true])(
    `W12 scalar data/read control ${item.case} imported=%s`,
    async (imported) => {
      const actual = await scalar(imported, item);
      if (['format-date-input-57', 'format-date-input-61'].includes(item.case)) {
        expect(item.value).toBe(item.clockDayBefore.replaceAll('-', '/'));
        expect(actual.clockDayAfter).toBe(actual.clockDayBefore);
      }
      if (!item.available) {
        expect(item.available).toBe(false);
        expect(actual.returned).toBe(false);
      }
      if (item.rootError === 'java.awt.HeadlessException') {
        expect(item.returned).toBe(false);
        expect(actual.returned).toBe(false);
      }
    },
  );
  if (!item.available || item.rootError === 'java.awt.HeadlessException') continue;
  const difference = scalarDifference[item.case];
  if (scalarRecordedDifferences.has(item.case))
    test.each([false, true])(
      `${difference} recorded D16(a) category-1 scalar difference ${item.case} imported=%s`,
      async (imported) => {
        const actual = await scalar(imported, item);
        expect(item.returned).toBe(true);
        expect(actual.returned).toBe(false);
        expect(actual.value).toBeNull();
        expect(actual.error).toMatch(item.case === 'tax-int-overflow' ? /32ビット/ : /重複|複数/);
      },
    );
  else if (scalarD18Differences.has(item.case))
    test.each([false, true])(
      `${difference} ADR0009 empty-date difference ${item.case} imported=%s`,
      async (imported) => {
        const actual = await scalar(imported, item);
        // Keep the independent captured clock relation, not a copied historical date.
        expect(item.returned).toBe(true);
        expect(item.value).toBe(item.clockDayBefore.replaceAll('-', '/'));
        expect({ returned: actual.returned, value: actual.value, error: actual.error }).toEqual({
          returned: true,
          value: '',
          error: null,
        });
      },
    );
  else if (difference)
    test.each([false, true])(
      `${difference} captured scalar match ${item.case} imported=%s`,
      async (imported) => {
        const actual = await scalar(imported, item);
        expect({ returned: actual.returned, value: actual.value }).toEqual({
          returned: item.returned,
          value: item.value,
        });
      },
    );
  else
    test.each([false, true])(
      `W12 scalar native match ${item.case} imported=%s`,
      async (imported) => {
        const actual = await scalar(imported, item);
        expect({ returned: actual.returned, value: actual.value }).toEqual({
          returned: item.returned,
          value: item.value,
        });
      },
    );
}
