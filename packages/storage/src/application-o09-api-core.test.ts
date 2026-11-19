import { afterEach, expect, test } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import reference from '../../../docs/inventory/driver-api-core-1113a-reference.json';
import {
  o09ApiCore,
  o09ApiFieldModel,
  type ApiCoreCase,
} from '../../../tests/fixtures/o09-api-core';
import { variantRows, s14BusinessRows } from '../../../tests/fixtures/o09-system-variants';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
const historicalFields = [
  'driver-button-reference.json',
  'driver-checklist-reference.json',
  'driver-column-value-reference.json',
  'driver-field-reference.json',
  'driver-header-execution-reference.json',
  'driver-header-reference.json',
  'driver-multi-row-reference.json',
  'driver-record-reference.json',
  'driver-return-routing-reference.json',
  'driver-selection-exit-reference.json',
].map((file) => JSON.parse(readFileSync('docs/inventory/' + file, 'utf8')));
const stores: ProjectStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) {
    await store.closeExecutions();
    rmSync(store.root, { recursive: true, force: true });
  }
});
function storeFor(definition: Parameters<ProjectStore['saveApplication']>[2], documentId: string) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-api-core-')));
  stores.push(store);
  const id = store.create({ name: 'Native API projection' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, documentId);
  return { store, id };
}
function diagnostic(name: string, value: unknown) {
  const dir = '.scratch/o09-native/web-api-core';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name + '.json'), JSON.stringify(value, null, 2));
}
test('W12 core API input and actual native bodies retain qualified provenance, counts and original-version distinctions', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(
    createHash('sha256').update(readFileSync(reference.o09Provenance.probe.snapshot)).digest('hex'),
  ).toBe(reference.probeSha256);
  expect(reference.binary.coreApiCases).toEqual(reference.pinned.coreApiCases);
  expect(reference.binary.dynamicApi).toEqual(reference.pinned.dynamicApi);
  for (const item of reference.binary.coreApiCases) {
    expect(item.returnMap.Projection).toBeTruthy();
    expect(item.returnMap.Number).toBe('Q001');
    expect(JSON.parse(item.returnMap.Projection).cleared).toBe('notice');
    expect(item.durable).toHaveLength(item.case === 'normal' ? 2 : 0);
  }
  expect(reference.binary.fieldControls.field.oldValue).toBe('');
  expect(reference.pinned.fieldControls.field.oldValue).toBe('before');
  expect(reference.binary.fieldControls.cleared.clearListError).toBe('NullPointerException');
  expect(reference.pinned.fieldControls.cleared.clearListError).toBe('');
});
async function core(imported: boolean, item: ApiCoreCase) {
  const model = o09ApiCore(imported, item),
    { store, id } = storeFor(model.definition, model.document.id);
  for (const seed of model.seeds) {
    const form = model.document.functions.find(
      (f) => f.table === seed.table && f.type === 'XF200',
    )!;
    for (const values of seed.rows)
      store.writeApplicationRecord(id, form.id, 'create', { definitionRevision: 1, values });
  }
  store.activeApplication(id, 'owner');
  const state = await store.startExecution(
    id,
    model.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(['completed', 'failed', 'cancelled']).toContain(state.status);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  let result;
  try {
    const rows = (table: string) =>
      db.prepare('SELECT * FROM ' + q(physicalTable(db, model.document.id, table))).all();
    result = {
      state,
      items: rows(model.roles.Items!),
      variants: rows(model.roles.Variants!),
      numbers: rows(model.roles.Numbers!),
      attributes: store.activeApplication(id, 'owner').session.attributes,
    };
  } finally {
    db.close();
  }
  diagnostic(item.case + '-' + imported, result);
  expect(s14BusinessRows(result.items)).toEqual(s14BusinessRows(item.durable));
  expect(variantRows(result.variants)).toEqual(variantRows(item.variants));
  expect(String(result.numbers[0]!.NRCURRENT)).toBe(item.numbers[0]!.NRCURRENT);
  return result;
}
for (const item of reference.binary.coreApiCases)
  test.each([false, true])(
    `W12 actual core API body ${item.case} data control imported=%s`,
    async (imported) => {
      const observed = await core(imported, item);
      if (item.case === 'normal' || item.case === 'rollback') {
        expect(observed.state.status, observed.state.error).toBe('completed');
        const actual = JSON.parse(String(observed.state.result?.Projection)),
          native = JSON.parse(item.returnMap.Projection);
        const { cleared: _cleared, ...other } = actual,
          { cleared: _nativeCleared, ...expected } = native;
        expect(other).toEqual(expected);
        for (const key of ['Tax', 'Rate', 'Code', 'Day', 'Number'] as const)
          expect(observed.state.result?.[key]).toEqual(item.returnMap[key]);
      }
      if (item.case === 'failure')
        expect(observed.state.logs.join('\n')).toContain(
          'O09 late failure after successful definition operations',
        );
    },
  );
const normal = reference.binary.coreApiCases.find((c) => c.case === 'normal')!;
test.each([false, true])(
  'O09-1113A-12 scripted Evaluator setError false has native warning outcome imported=%s',
  async (imported) => {
    const observed = await core(imported, normal);
    expect(JSON.parse(String(observed.state.result?.Projection)).cleared).toBe(
      JSON.parse(normal.returnMap.Projection).cleared,
    );
  },
);
for (const item of reference.binary.coreApiCases)
  test.each([false, true])(
    `O09-1113A-13 Session attributes retain native CHECK/caller effects ${item.case} imported=%s`,
    async (imported) => {
      const observed = await core(imported, item);
      expect(observed.attributes).toEqual(item.attributes);
    },
  );
function rule(imported: boolean, type: 'XF100' | 'XF200') {
  const model = o09ApiFieldModel(imported, type),
    { store, id } = storeFor(model.definition, model.document.id),
    db = openDatabase(join(store.root, id, 'data.sqlite3'));
  let rules: RuleExecution;
  try {
    bindSession(db, newRuntimeSession(db, model.document, 1), model.document);
    rules = new RuleExecution(db, model.document, model.fn.id);
  } catch (error) {
    db.close();
    throw error;
  }
  const source = model.table.id + '_LABEL',
    scope = { [model.table.id + '.LABEL']: 'after' };
  const run = (text: string, checkErrors = true) => {
    model.fn.scripts = [
      { id: 'api', name: 'api', event: 'AR', phase: 'AR()', text, attributes: {} },
    ];
    return rules.evaluate(
      model.table,
      model.fn,
      { KEY: 'A', LABEL: 'after' },
      'AR',
      'AR()',
      undefined,
      scope,
      undefined,
      checkErrors,
    );
  };
  return {
    ...model,
    db,
    rules,
    source,
    scope,
    run,
    close: () => {
      try {
        rules.close();
      } finally {
        db.close();
      }
    },
  };
}
function fields(imported: boolean) {
  const f = rule(imported, 'XF200');
  try {
    f.run(
      `var field=${f.source};field.setValue('after');field.setOldValue('before');field.setEditable(false);field.setEnabled(false);field.setColor('red');field.setValueList(['after','other']);field.setError('first error');field.setError('second error');field.setError('first error');field.setWarning('first warning');field.setWarning('second warning');field.setWarning('first warning');instance.setVariant('field',field);instance.returnMap.put('FIELD',JSON.stringify({value:field.getValue(),oldValue:field.getOldValue(),changed:field.isValueChanged(),editable:field.isEditable(),enabled:field.isEnabled(),color:field.getColor(),valueList:field.getValueList(),error:field.getError(),warning:field.getWarning()}));`,
      false, // Observe deliberately invalid field presentation, as the native component probe does.
    );
    const field = JSON.parse(String(f.rules.returnMap().FIELD));
    f.run(
      `var field=instance.getVariant('field');field.setError(false);var error='';try{field.setValueList(null);}catch(e){error=e.name;}instance.returnMap.put('CLEARED',JSON.stringify({error:field.getError(),warning:field.getWarning(),valueList:field.getValueList(),clearListError:error}));`,
    );
    return { field, cleared: JSON.parse(String(f.rules.returnMap().CLEARED)) };
  } finally {
    f.close();
  }
}
test.each([false, true])(
  'W12 live field candidate controls match distribution and preserve the measured release delta imported=%s',
  (imported) => {
    const actual = fields(imported);
    for (const capture of [reference, ...historicalFields]) {
      expect(actual.field).toEqual(capture.binary.fieldControls.field);
      expect(actual.cleared).toEqual(capture.binary.fieldControls.cleared);
      expect(capture.pinned.fieldControls.field.oldValue).toBe('before');
      expect(capture.pinned.fieldControls.cleared.clearListError).toBe('');
    }
  },
);
for (const member of ['oldValue', 'valueList'] as const)
  test.each([false, true])(
    `O09-1113A-11 installed field candidate ${member} matches native imported=%s`,
    (imported) => {
      const actual = fields(imported).field[member];
      expect([reference, ...historicalFields].map(() => actual)).toEqual(
        [reference, ...historicalFields].map(
          (capture) => capture.binary.fieldControls.field[member],
        ),
      );
    },
  );
test.each([false, true])(
  'O09-1113A-11 installed field null candidate clearing matches native imported=%s',
  (imported) => {
    const actual = fields(imported).cleared;
    expect([reference, ...historicalFields].map(() => actual)).toEqual(
      [reference, ...historicalFields].map((capture) => capture.binary.fieldControls.cleared),
    );
  },
);
test.each([false, true])(
  'W12 Evaluator clear preserves captured predicate meaning and rows, not SQL spelling imported=%s',
  async (imported) => {
    const model = o09ApiCore(imported, normal),
      table = model.roles.Items!;
    model.root.scripts[0]!.text = `var ev=instance.createTableEvaluator('${table}');ev.addKeyValue('ID','A');ev.clear();ev.addKeyValue('ID','B');instance.returnMap.put('selected',ev.select());`;
    const { store, id } = storeFor(model.definition, model.document.id),
      form = model.document.functions.find((f) => f.table === table && f.type === 'XF200')!;
    for (const [key, label, quantity] of [
      ['A', 'first', 1],
      ['B', 'second', 2],
    ] as const)
      store.writeApplicationRecord(id, form.id, 'create', {
        definitionRevision: 1,
        values: { ID: key, LABEL: label, QUANTITY: String(quantity) },
      });
    const read = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return db
          .prepare(
            'SELECT * FROM ' + q(physicalTable(db, model.document.id, table)) + ' ORDER BY ID',
          )
          .all();
      } finally {
        db.close();
      }
    };
    const before = read(),
      state = await store.startExecution(
        id,
        model.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
    expect(state.status, state.error).toBe('completed');
    expect(read()).toEqual(before);
    for (const capture of [
      reference,
      ...[
        'driver-button-reference.json',
        'driver-checklist-reference.json',
        'driver-column-value-reference.json',
        'driver-db-reference.json',
        'driver-field-reference.json',
        'driver-header-execution-reference.json',
        'driver-header-reference.json',
        'driver-multi-row-reference.json',
        'driver-record-reference.json',
        'driver-return-routing-reference.json',
        'driver-selection-exit-reference.json',
        'driver-core-1111a-reference.json',
      ].map((file) => JSON.parse(readFileSync('docs/inventory/' + file, 'utf8'))),
    ])
      for (const side of ['binary', 'pinned'] as const) {
        const native = capture[side].clear;
        const where = /where\s+ID\s*=\s*'([^']*)'\s+and\s+ID\s*=\s*'([^']*)'$/i.exec(
          native.sqlAfterClear,
        );
        expect(where).not.toBeNull();
        // Historical PROBE_ROWS.ID is CHAR(8); fresh input ID is VARCHAR(20).
        const literal = (value: string) => (capture === reference ? value : value.trimEnd());
        expect(where!.slice(1).map(literal)).toEqual(['A', 'B']);
        expect(state.result?.selected).toBe(native.selected);
      }
  },
);

type Dynamic = (typeof reference.binary.dynamicApi)[number];
function dynamic(imported: boolean, item: Dynamic) {
  const f = rule(imported, item.owner as 'XF100' | 'XF200');
  const steps: { returned: boolean; returnMap: Record<string, unknown>; error: string | null }[] =
    [];
  try {
    for (const step of item.steps) {
      let error: string | null = null;
      try {
        f.run(step.script);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      steps.push({
        returned: error == null,
        returnMap: structuredClone(f.rules.returnMap()),
        error,
      });
    }
    diagnostic('dynamic-' + item.owner + '-' + item.case + '-' + imported, steps);
    return steps;
  } finally {
    f.close();
  }
}
for (const item of reference.binary.dynamicApi)
  test.each([false, true])(
    `W12 dynamic API ordinary control ${item.owner}/${item.case} imported=%s`,
    (imported) => {
      const actual = dynamic(imported, item);
      expect(actual).toHaveLength(item.steps.length);
      if (item.case === 'identity')
        expect(item.returnMap).toMatchObject({ IDENTICAL: true, IDENTITY: true, COUNT: 2 });
      if (item.owner === 'XF100' && ['cache', 'first-failure'].includes(item.case)) {
        expect(item.steps.at(-1)!.error).toBe('java.lang.StackOverflowError');
        expect(item.steps.at(-1)!.returned).toBe(false);
      }
      if (item.case === 'cancel')
        expect(JSON.parse(String((item.returnMap as Record<string, unknown>).AFTER))).toEqual([
          true,
          true,
          true,
        ]);
      if (item.case !== 'cancel') expect(actual[0]!.returned).toBe(true);
      else {
        expect((item.steps[0]!.returnMap as Record<string, unknown>).CANCEL_ENTERED).toBe(true);
        expect(actual[0]!.returnMap.CANCEL_ENTERED).toBe(true);
      }
      if ((item.owner === 'XF200' && item.case !== 'cancel') || item.case === 'identity')
        item.steps.forEach((step, index) => {
          const { RETURN_CODE: _code, ...expected } = step.returnMap;
          expect(actual[index]!.returnMap).toMatchObject(expected);
        });
    },
  );
for (const item of reference.binary.dynamicApi.filter(
  (c) => c.owner === 'XF100' && ['cache', 'first-failure'].includes(c.case),
))
  test.each([false, true])(
    `O09-1113A-14 XF100 nested Internal Script ${item.case} ADR0009 Web completion imported=%s`,
    (imported) => {
      const actual = dynamic(imported, item);
      expect(item.steps.at(-1)!.error).toBe('java.lang.StackOverflowError');
      expect(item.steps.at(-1)!.returned).toBe(false);
      expect(actual.map((step) => ({ returned: step.returned, error: step.error }))).toEqual(
        item.steps.map(() => ({ returned: true, error: null })),
      );
      expect(actual.at(-1)!.returnMap).toMatchObject(
        item.case === 'cache' ? { COUNT: 2 } : { RETRIED: 'yes' },
      );
    },
  );
for (const item of reference.binary.dynamicApi.filter((c) => c.case === 'cancel')) {
  test.each([false, true])(
    `O09-1113A-15 ${item.owner} nested cancel returns through native body imported=%s`,
    (imported) => {
      expect(dynamic(imported, item)[0]!.returned).toBe(item.steps[0]!.returned);
    },
  );
  test.each([false, true])(
    `O09-1113A-15 ${item.owner} nested cancel retains native after markers imported=%s`,
    (imported) => {
      const actual = dynamic(imported, item);
      expect(actual.at(-1)!.returnMap.AFTER).toBe(item.returnMap.AFTER);
    },
  );
}
