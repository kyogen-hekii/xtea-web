import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { o09CoreOutcomes } from '../../../tests/fixtures/o09-core-outcomes';
import systemVariantReference from '../../../docs/inventory/driver-system-variants-1113a-reference.json';
import {
  systemVariantOutcome,
  variantRows,
  s14BusinessRows,
} from '../../../tests/fixtures/o09-system-variants';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(route: 'Web' | 'imported') {
  const model = o09CoreOutcomes(
    route === 'imported',
    route === 'Web' ? 'AuthoredCore' : 'RenamedCore',
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-core-')));
  const id = store.create({ name: route }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const seed = (table: string, values: Record<string, string>) =>
    store.writeApplicationRecord(
      id,
      model.document.functions.find((fn) => fn.table === table && fn.type === 'XF200')!.id,
      'create',
      { definitionRevision: 1, values },
    );
  seed(model.variants, {
    IDVARIANT: 'MARK',
    TXNAME: 'Marker',
    TXTYPE: 'STRING',
    TXVALUE: 'before',
  });
  seed(model.variants, {
    IDVARIANT: 'SYSTEM_CURRENCY',
    TXNAME: 'Currency',
    TXTYPE: 'STRING',
    TXVALUE: 'JPY',
  });
  seed(model.numbers, {
    IDNUMBER: 'PLAIN',
    NRCURRENT: '1',
    NRNUMDIGIT: '3',
    TXPREFIX: 'Q',
    FGWITHCD: 'F',
  });
  seed(model.tax, { ENTRY: '1', DTSTART: '2028-04-01', KBKAZEI: 'A', VLTAXRATE: '0.08' });
  seed(model.annual, {
    ENTRY: '1',
    KBCURRENCY: 'EUR',
    DTNEND: '2028',
    VLRATEM: '1',
    VLRATEB: '1.5',
    VLRATES: '2',
  });
  seed(model.codes, {
    ENTRY: '1',
    IDUSERKUBUN: 'STATUS',
    KBUSERKUBUN: 'A',
    TXUSERKUBUN: 'Active',
    SQLIST: '1',
  });
  // Establish Session before snapshot; its memory survives SQL failure/cancel (FIX-1113b).
  store.activeApplication(id, 'owner');
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = (table: string) =>
        db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, model.document.id, table)))
          .all();
      return {
        items: rows(model.items),
        variants: rows(model.variants),
        numbers: rows(model.numbers),
        history: db
          .prepare(
            "SELECT * FROM xtea_app_history WHERE operation!='number-reservation' ORDER BY rowid",
          )
          .all(),
        reservations: db
          .prepare(
            "SELECT * FROM xtea_app_history WHERE operation='number-reservation' ORDER BY rowid",
          )
          .all(),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions WHERE table_id!=? ORDER BY rowid')
          .all(model.numbers),
        session: store.activeApplication(id, 'owner').session.attributes,
      };
    } finally {
      db.close();
    }
  };
  const start = (mode: string) =>
    store.startExecution(
      id,
      model.root,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { mode } },
      'owner',
    );
  return { model, store, id, snapshot, start };
}

function compareNativeVariant(
  after: ReturnType<ReturnType<typeof setup>['snapshot']>,
  scenario: string,
) {
  const native = systemVariantReference.binary.systemVariantOutcomes.find(
    (c) => c.case === scenario,
  );
  if (!native) throw Error('Missing native S14 outcome ' + scenario);
  expect(
    variantRows(after.variants.filter((row) => String(row.IDVARIANT).trimEnd() === 'MARK')),
  ).toEqual(variantRows(native.controlDurable));
  if (scenario !== 'conflict')
    expect(s14BusinessRows(after.items)).toEqual(s14BusinessRows(native.callerDurable));
}

function autonomousVariant(
  after: ReturnType<ReturnType<typeof setup>['snapshot']>,
  before: typeof after,
) {
  expect(after.variants[0]).toMatchObject({ TXVALUE: 'changed'.padEnd(200), UPDCOUNTER: 1 });
  expect(after.variants.slice(1)).toEqual(before.variants.slice(1));
  expect(after.history.slice(0, -1)).toEqual(before.history);
  const audit = after.history.at(-1)!;
  expect(audit.operation).toBe('system-variant-update');
  expect(JSON.parse(String(audit.after_json)).rows[0].TXVALUE.trimEnd()).toBe('changed');
  expect(after.versions[0]!.token).toBe(audit.id);
  expect(after.versions[0]!.token).not.toBe(before.versions[0]!.token);
  expect(after.versions.slice(1)).toEqual(before.versions.slice(1));
  // Independent DB controls survive; Session memory is separately asserted by
  // each caller. Normalize only those explicitly checked effects for SQL equality.
  return {
    ...after,
    variants: before.variants,
    history: before.history,
    versions: before.versions,
    session: before.session,
  };
}

test.each(['Web', 'imported'] as const)(
  'O09 G01 %s normal definition operations publish exact values and metadata',
  async (route) => {
    const f = setup(route),
      before = f.snapshot();
    const done = await f.start('normal');
    expect(done.status, done.error).toBe('completed');
    expect(JSON.parse(String(done.result?.Projection))).toEqual({
      inserted: 1,
      selected: 1,
      first: 'operator',
      reset: 'operator',
      checked: 0,
      created: 1,
      old: 'before',
      changed: true,
      warning: 'notice',
      cleared: 'notice',
      updated: 1,
      variant: 'after',
      system: 'changed',
    });
    expect(done.result).toMatchObject({
      Tax: 79,
      Rate: 1.5,
      Code: 'Active',
      Day: '2028-02-29',
      Number: 'Q001',
    });
    const after = f.snapshot();
    expect(after.items).toEqual([
      { ID: 'O', LABEL: 'operator', QUANTITY: 1, UPDCOUNTER: 0 },
      { ID: 'E', LABEL: 'after', QUANTITY: 2, UPDCOUNTER: 1 },
    ]);
    expect(after.session).toMatchObject({ BC: '2', AC: '1', BU: '1', AU: '1' });
    expect(after.history.length).toBe(before.history.length + 4);
    expect(after.reservations).toHaveLength(1);
    compareNativeVariant(after, 'normal');
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 G01 %s late failure rolls back completed operations but retains independent numbering',
  async (route) => {
    const f = setup(route),
      before = f.snapshot();
    const done = await f.start('failure');
    expect(done.status).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('99');
    expect(done.logs.join('\n')).toContain(
      'O09 late failure after successful definition operations',
    );
    const after = f.snapshot();
    compareNativeVariant(after, 'failure');
    expect(after.session).toMatchObject({ BC: '2', AC: '1', BU: '1', AU: '1' });
    expect({
      ...autonomousVariant(after, before),
      numbers: before.numbers,
      reservations: before.reservations,
    }).toEqual(before);
    expect(after.numbers[0]).toMatchObject({ NRCURRENT: 2 });
    expect(after.reservations).toHaveLength(1);
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 G01 %s explicit execution cancel discards pending definition state but not numbering',
  async (route) => {
    const f = setup(route),
      before = f.snapshot();
    let pending = await f.start('cancel');
    expect(pending.status, pending.error).toBe('waiting');
    const quantityTab =
      pending.pending?.dialog.kind === 'record'
        ? pending.pending.dialog.tabs?.find((tab) => tab.caption === 'Quantity')?.id
        : undefined;
    expect(quantityTab).toBeDefined();
    pending = await f.store.replyExecution(
      f.id,
      pending.id,
      {
        stepId: pending.pending!.stepId,
        cancel: false,
        action: 'recordTab',
        source: quantityTab!,
        values: { [f.model.items + '.LABEL']: 'unsaved tab draft' },
      },
      'owner',
    );
    expect(pending.pending?.dialog).toMatchObject({
      kind: 'record',
      tab: quantityTab,
      values: { [f.model.items + '.LABEL']: 'unsaved tab draft' },
    });
    const done = await f.store.cancelExecution(f.id, pending.id, 'owner');
    expect(done.status).toBe('cancelled');
    const after = f.snapshot();
    compareNativeVariant(after, 'cancel');
    // The real EDIT child additionally performs its entry-BU (unlike W12's
    // empty-message native XF000 cancel), but neither CHECK nor cancel rewinds it.
    expect(after.session).toMatchObject({ BC: '2', AC: '1', BU: '2', AU: '1' });
    expect({
      ...autonomousVariant(after, before),
      numbers: before.numbers,
      reservations: before.reservations,
    }).toEqual(before);
    expect(after.numbers[0]).toMatchObject({ NRCURRENT: 2 });
    expect(after.reservations).toHaveLength(1);
    expect(await f.store.cancelExecution(f.id, pending.id, 'owner')).toEqual(done);
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 G01 %s stale Evaluator and variant form offers preserve the winning write',
  async (route) => {
    const f = setup(route);
    const fn = f.model.document.functions.find((entry) => entry.id === f.model.root)!;
    const table = f.model.document.tables.find((entry) => entry.id === f.model.items)!;
    for (const script of table.scripts.filter((entry) => ['BU', 'AU'].includes(entry.event)))
      script.text += `
        var events=instance.getVariant('O09UpdateEvents')||[];
        events.push({event:'${script.event}',label:${table.id}_LABEL.getValue(),BU:session.getAttribute('BU'),AU:session.getAttribute('AU')});
        instance.setVariant('O09UpdateEvents',events);`;
    fn.scripts[0]!.text = `
    var first=instance.createTableEvaluator('${f.model.items}');first.setValueOf('${f.model.items}_ID','E');first.setValueOf('${f.model.items}_LABEL','before');first.setValueOf('${f.model.items}_QUANTITY',1);first.insert();
    first.addKeyValue('ID','E');first.next();
    var stale=instance.createTableEvaluator('${f.model.items}');stale.addKeyValue('ID','E');stale.next();
    first.setValueOf('${f.model.items}_LABEL','winner');first.update();
    instance.returnMap.put('WinningEvents',JSON.stringify(instance.getVariant('O09UpdateEvents')));
    instance.returnMap.put('WinningSession',JSON.stringify([session.getAttribute('BU'),session.getAttribute('AU')]));
    instance.setVariant('O09UpdateEvents',[]);
    stale.setValueOf('${f.model.items}_LABEL','loser');var message='',count;try{count=stale.update();}catch(e){message=e.message;}
    instance.returnMap.put('ConflictCount',count);
    instance.returnMap.put('LosingEvents',JSON.stringify(instance.getVariant('O09UpdateEvents')));
    instance.returnMap.put('LosingSession',JSON.stringify([session.getAttribute('BU'),session.getAttribute('AU')]));
    instance.returnMap.put('Conflict',message);session.setSystemVariant('MARK','winner');instance.commit();`;
    f.store.saveApplication(f.id, 1, f.model.definition);
    f.store.applyApplication(f.id, 2, f.model.document.id);
    const variantForm = f.model.document.functions.find(
      (entry) => entry.table === f.model.variants && entry.type === 'XF200',
    )!;
    const held = f.store.applicationRecord(f.id, variantForm.id, { IDVARIANT: 'MARK' }, 'owner');
    const done = await f.store.startExecution(
      f.id,
      f.model.root,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    // XFTableEvaluator:624–630: stale UPDATE returns0 after BU, with no AU/throw.
    expect(done.result?.Conflict).toBe('');
    expect(done.result?.ConflictCount).toBe(0);
    expect(JSON.parse(String(done.result?.WinningEvents))).toEqual([
      { event: 'BU', label: 'winner', BU: '1', AU: null },
      { event: 'AU', label: 'winner', BU: '1', AU: '1' },
    ]);
    expect(JSON.parse(String(done.result?.WinningSession))).toEqual(['1', '1']);
    // VM trace is not rolled back with Session: an erroneous losing AU must be visible.
    expect(JSON.parse(String(done.result?.LosingEvents))).toEqual([
      { event: 'BU', label: 'loser', BU: '2', AU: '1' },
    ]);
    // A normal count0 does not throw/undo BU's Session write; AU never runs.
    expect(JSON.parse(String(done.result?.LosingSession))).toEqual(['2', '1']);
    const winner = f.snapshot();
    expect(winner.session).toEqual({ BC: '1', AC: '1', BU: '2', AU: '1' });
    expect(winner.items).toEqual([{ ID: 'E', LABEL: 'winner', QUANTITY: 1, UPDCOUNTER: 1 }]);
    expect(() =>
      f.store.writeApplicationRecord(
        f.id,
        variantForm.id,
        'update',
        {
          definitionRevision: 2,
          key: held.key,
          revision: held.revision,
          values: { TXVALUE: 'loser' },
        },
        'owner',
      ),
    ).toThrow('別の画面');
    expect(f.snapshot()).toEqual(winner);
    compareNativeVariant(winner, 'conflict');
    expect(String(held.values[f.model.variants + '.TXVALUE']).trimEnd()).toBe(
      systemVariantOutcome('conflict').heldValue,
    );
    expect(systemVariantOutcome('conflict').staleCount).toBe(0);
  },
);
