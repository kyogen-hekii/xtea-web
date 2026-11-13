import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  reportEventsFixture,
  numericReportEventsFixture,
  emptyReportEventsFixture,
  type ReportReferenceCase,
} from '../../../tests/fixtures/report-events';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';

function setup(
  reference: ReportReferenceCase = 'found',
  waits = false,
  change?: (f: ReturnType<typeof reportEventsFixture>) => void,
  prefix = 'ReportEvents',
  fixture = reportEventsFixture(prefix, reference, waits),
) {
  const f = fixture;
  change?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's02-report-events-')));
  const id = store.create({ name: prefix }).id;
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
  };
  apply();
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  const start = () => store.startExecution(id, f.root.id, input, 'owner');
  const reply = (state: ExecutionState) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        values: {},
        cancel: false,
        choice: 0,
      },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, f.document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, input, apply, start, reply, raw };
}

for (const prefix of ['ReportEvents', 'DispatchProof'])
  for (const reference of ['found', 'missing', 'nullable'] as const)
    test(`S02 XF290 ${prefix}/${reference}: table/function order, primary/reference binding, Hold, async input/child without replay`, async () => {
      const f = setup(reference, true, undefined, prefix);
      const before = f.raw();
      let state = await f.start();
      expect(await f.start()).toEqual(state);
      for (const title of [
        'Report BR wait',
        'Report reference wait',
        'Report child wait',
        'Report terminal wait',
      ]) {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending!.dialog).toMatchObject({ title });
        expect(state.outputs).toBeUndefined();
        expect(f.raw()).toEqual(before); // No report commit while any event/child is suspended.
        const pending = state;
        state = await f.reply(pending);
        expect(await f.reply(pending)).toEqual(state);
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '00', EVENTS: f.expected });
      expect(state.outputs).toHaveLength(1);
      const output = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner');
      const pdf = await inspectPdf(output.bytes);
      expect(pdf.text.replace(/\s+/g, ' ')).toContain(
        reference === 'found'
          ? 'Report row / First party / Second party / calculated'
          : 'Report row / First party / / calculated',
      );
      expect(f.raw().tables.map((rows) => rows.length)).toEqual([1, 2]);
      expect(f.raw().history.length - before.history.length).toBe(3);
    });

for (const stage of ['BR', 'BR()', 'BR(zed)', 'AR(zed)', 'BR(alpha)', 'AR(alpha)', 'AR()'])
  test(`S02 XF290 exception at ${stage} stops later events and rolls back caller/rule effects`, async () => {
    const f = setup('found', false, (f) => {
      const script = f.table.scripts.find(
        (script) => script.id === (stage === 'BR' ? 'table-BR' : 'table-' + stage),
      )!;
      script.text += `var op=instance.createTableOperator('Insert','${f.lookup.id}');op.setValueOf('CODE','effect');op.execute();throw Error('stop:${stage}');`;
      // Any incorrectly dispatched later function event must not replace the first exception.
      const after = f.report.scripts.find(
        (script) => script.id === (stage === 'BR' ? 'function-BR' : 'function-' + stage),
      )!;
      after.text = "throw Error('continued after exception');";
    });
    const before = f.raw();
    const state = await f.start();
    // XF290:148–161,315–329 returns caught-error99; XF000:471–497 continues.
    expect(state.status).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('99');
    expect(state.logs.join('\n')).toContain('stop:' + stage);
    expect(state.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
  });

test('S02 XF290 BR(alias) key changes affect that lookup, not a cached pre-event key', async () => {
  const f = setup('found', false, (f) => {
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('NEXT','Q')",
      "row.setValueOf('NEXT','absent')",
    );
    f.table.scripts.find((script) => script.phase === 'BR(alpha)')!.text +=
      `${f.table.id}_NEXT.value='Q';`;
  });
  const done = await f.start();
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.EVENTS).toBe(f.expected);
});

test('S02 XF290 terminal exception after all input/child waits rolls back and delivers no PDF', async () => {
  const f = setup('found', true, (f) => {
    f.report.scripts.find((script) => script.phase === 'AR()')!.text +=
      "throw Error('late resumed report event');";
  });
  const before = f.raw();
  let done = await f.start();
  for (let i = 0; i < 4; i++) {
    expect(done.status, done.error).toBe('waiting');
    done = await f.reply(done);
  }
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('99');
  expect(done.logs.join('\n')).toContain('late resumed report event');
  expect(done.outputs ?? []).toEqual([]);
  expect(f.raw()).toEqual(before);
});

test('S02 XF290 missing primary runs BR (including wait) but no AR or reference events', async () => {
  const f = setup('found', true, (f) => {
    f.table.scripts[0]!.text += `${f.table.id}_KEY.value='absent';`;
    f.report.scripts[0]!.text += "instance.returnMap.put('EVENTS',instance.getVariant('log'));";
    for (const script of [...f.table.scripts, ...f.report.scripts])
      if (script.event === 'AR') script.text = "throw Error('AR on missing primary');";
  });
  const before = f.raw();
  const pending = await f.start();
  expect(pending.status, pending.error).toBe('waiting');
  expect(pending.pending!.dialog).toMatchObject({ title: 'Report BR wait' });
  const done = await f.reply(pending);
  // S09 follows native close/01: BR completes, AR is skipped, shared parent writes commit.
  expect(done.status, done.error).toBe('completed');
  expect(done.result).toMatchObject({ RETURN_CODE: '01', EVENTS: 'tBR|fBR|' });
  expect(done.outputs ?? []).toHaveLength(0);
  const after = f.raw();
  expect(after).not.toEqual(before);
  expect(after.tables.flat()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ KEY: 'one', TITLE: 'Report row' }),
      expect.objectContaining({ CODE: 'P', LABEL: 'First party' }),
      expect.objectContaining({ CODE: 'Q', LABEL: 'Second party' }),
    ]),
  );
});

for (const phase of ['AS()', '', 'BR(unknown)'])
  test(`S02 XF290 held ${phase || 'empty'} target bypasses validation; Web release preserves target and refuses before AR`, async () => {
    const f = setup('found', false, (f) => {
      f.root.scripts[0]!.text = `instance.parmMap.put('KEY','before-BR');instance.callFunction('${f.report.id}');`;
    });
    f.store.writeApplicationRecord(f.id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'one', TITLE: 'Report row', LOOKUP: 'P', NEXT: 'Q' },
    });
    for (const [code, label] of [
      ['P', 'First party'],
      ['Q', 'Second party'],
    ] as const)
      f.store.writeApplicationRecord(f.id, 'ReportEvents_PartyEdit', 'create', {
        definitionRevision: 1,
        values: { CODE: code, LABEL: label },
      });
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.EVENTS).toBe(f.expected);
    const stored = f.store.application(f.id).definition!;
    const rules = [
      ...stored.documents[0]!.tables[0]!.scripts,
      ...stored.documents[0]!.functions.find((fn) => fn.id === f.report.id)!.scripts,
    ];
    const held = rules.find((script) => script.event === 'AR' && script.phase === phase)!;
    expect(held.attributes.Hold).toBe('T');
    held.attributes.Hold = 'F';
    f.store.saveApplication(f.id, 1, stored);
    f.store.applyApplication(f.id, 2, f.document.id);
    const before = f.raw();
    const failed = await f.store.startExecution(
      f.id,
      f.root.id,
      {
        ...f.input,
        definitionRevision: 2,
        requestId: randomUUID(),
      },
      'owner',
    );
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('実行段階は未対応');
    expect(failed.error).not.toContain('held report rule');
    expect(failed.outputs).toBeUndefined();
    expect(f.raw()).toEqual(before);
    expect(
      f.store
        .application(f.id)
        .definition!.documents[0]!.tables[0]!.scripts.concat(
          f.store
            .application(f.id)
            .definition!.documents[0]!.functions.find((fn) => fn.id === f.report.id)!.scripts,
        )
        .find((script) => script.id === held.id),
    ).toMatchObject({ event: 'AR', phase, attributes: { Hold: 'F' } });
  });

test('S02 XF290 inactive references dispatch no events; held field mentions do not activate them', async () => {
  const f = setup('found', false, (f) => {
    // Keep only a primary-key literal getter, which must not declare any reference usage.
    for (const script of [...f.table.scripts, ...f.report.scripts])
      script.text = script.text.replace(
        /if\(instance\.getFieldObjectByID[\s\S]*?throw Error\('report target binding'\);/g,
        '',
      );
    f.table.scripts[0]!.text += `if(instance.getFieldObjectByID('${f.table.id}','KEY')!==${f.table.id}_KEY) throw Error('primary getter binding');`;
    f.table.references.push({
      ...structuredClone(f.table.references[0]!),
      id: 'inactive',
      alias: 'unused',
    });
    f.table.scripts.push(
      reportRule(
        'inactive-before',
        'AR',
        'BR(unused)',
        "throw Error('inactive reference executed');",
      ),
    );
    const held = reportRule('held-mention', 'AR', 'AR()', "unused_LABEL.value='activate';");
    held.attributes.Hold = 'T';
    f.table.scripts.push(held);
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.EVENTS).toBe(f.expected);
  expect(f.raw().tables.map((rows) => rows.length)).toEqual([1, 2]);
  expect(f.raw().history).toHaveLength(3);
});

for (const [key, nullable] of [
  ['0', true],
  ['7', true],
  ['0', false],
] as const)
  test(`S02-1016-RV01 numeric key ${key}/nullable=${nullable}: sentinel skips only lookup/AR(alias), not BR/clear/terminal`, async () => {
    const fixture = numericReportEventsFixture(key, nullable);
    const f = setup('found', false, undefined, 'NumericEvents', fixture);
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      EVENTS: f.expected,
      ALIAS: fixture.skip ? '' : 'Second party',
    });
    expect(done.outputs).toHaveLength(1);
    const raw = f.raw();
    expect(raw.tables[2]!.map((row) => row.CODE)).toEqual(fixture.skip ? [0, 7] : [0, 7, 9]);
    expect(raw.history).toHaveLength(fixture.skip ? 5 : 6);
  });

for (const nullable of [false, true])
  test(`S02-1016-RV03 empty VARCHAR key/nullable=${nullable}: BR edit queries only the nonnullable key and preserves AR effects`, async () => {
    const fixture = emptyReportEventsFixture(nullable);
    const f = setup('found', false, undefined, 'EmptyEvents', fixture);
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect.soft(done.result).toMatchObject({
      EVENTS: f.expected,
      ALIAS: fixture.skip ? '' : 'Empty key party',
      ALIAS_VIRTUAL: '',
      REFERENCE_KEY: '',
    });
    expect(done.outputs).toHaveLength(1);
    const raw = f.raw();
    expect(raw.tables[0]![0]!.NEXT).toBe('Q'); // BR edits bind the lookup, not a physical write.
    expect
      .soft(raw.tables[1]!.map((row) => row.CODE))
      .toEqual(fixture.skip ? ['P', 'Q', ''] : ['P', 'Q', '', 'empty-AR-effect']);
    expect.soft(raw.history).toHaveLength(fixture.skip ? 4 : 5);
    const output = f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner');
    const pdf = await inspectPdf(output.bytes);
    expect
      .soft(pdf.text.replace(/\s+/g, ' '))
      .toContain(
        fixture.skip
          ? 'Report row / First party / / calculated'
          : 'Report row / First party / Empty key party / calculated',
      );
  });
