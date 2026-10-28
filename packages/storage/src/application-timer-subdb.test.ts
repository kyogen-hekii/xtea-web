import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  newField,
  newFunction,
  newTable,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import { sessionRatesFixture } from '../../../tests/fixtures/session-rates';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { copySQLiteSnapshotSync } from './sqlite';
import { subDbPath } from './subdb';

/** Real apply with main shadows, then a bound snapshot containing different control values. */
function setup(script: string) {
  const root = mkdtempSync(join(tmpdir(), 'r02-i04-'));
  let now = Date.parse('2028-01-15T10:00:00Z');
  const store = new ProjectStore(join(root, 'projects'), undefined, {}, () => now);
  const id = store.create({ name: 'Timer and remote controls' }).id;
  const m = sessionRatesFixture('TimerRemote');
  const calendar = newTable('TimerRemote_calendar', 'Calendar');
  calendar.fields = [
    { ...newField('KBCALENDAR', 'Calendar'), type: 'CHAR', size: 2, nullable: false },
    { ...newField('DTOFF', 'Date'), type: 'DATE', size: 10, nullable: false },
  ];
  calendar.keys = [{ type: 'PK', fields: ['KBCALENDAR', 'DTOFF'] }];
  const work = newTable('TimerRemote_work', 'Main data');
  work.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('COUNT', 'Count'), type: 'INTEGER', size: 8, nullable: false },
  ];
  work.keys = [{ type: 'PK', fields: ['ID'] }];
  const timer = {
    ...newFunction('TimerRemote_timer', work, 'XF000'),
    table: '',
    fields: [],
    columns: [],
    filters: [],
    attributes: { TimerOption: '09:00', TimerMessage: 'remote controls' },
    scripts: [
      {
        id: 'run',
        name: 'run',
        event: 'execute',
        phase: '',
        attributes: {},
        text: script.replaceAll('$WORK', work.id).replaceAll('$VARIANTS', m.variants.id),
      },
    ],
  };
  m.document.tables.push(calendar, work);
  m.document.functions.push(newFunction(calendar.id + '_edit', calendar, 'XF200'), timer);
  m.document.attributes.CalendarTable = calendar.id;
  m.document.editorSystem!.subDBs = [{ id: 'CONTROLS', attributes: { ID: 'CONTROLS' } }];
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  store.writeApplicationRecord(id, m.variants.id + '_edit', 'create', {
    definitionRevision: 1,
    values: { ENTRY: '1', IDVARIANT: 'EDGE', TXTYPE: 'NUMBER', TXVALUE: '3' },
  });
  store.writeApplicationRecord(id, calendar.id + '_edit', 'create', {
    definitionRevision: 1,
    values: { KBCALENDAR: '00', DTOFF: '2028-01-17' },
  });
  const main = join(store.root, id, 'data.sqlite3');
  const db = new DatabaseSync(main);
  const calendarPhysical = physicalTable(db, m.document.id, calendar.id);
  const variantPhysical = physicalTable(db, m.document.id, m.variants.id);
  const workPhysical = physicalTable(db, m.document.id, work.id);
  const shadow = () => ({
    calendar: db.prepare('SELECT * FROM ' + quote(calendarPhysical)).all(),
    variants: db.prepare('SELECT * FROM ' + quote(variantPhysical)).all(),
  });
  const shadows = shadow();
  db.close();
  const source = join(root, 'control-source.sqlite');
  copySQLiteSnapshotSync(main, source);
  const remote = new DatabaseSync(source);
  remote.prepare('UPDATE ' + quote(calendarPhysical) + ' SET DTOFF=?').run('2028-01-16');
  remote
    .prepare('UPDATE ' + quote(variantPhysical) + ' SET TXVALUE=?')
    .run('0x1.00000100000001p0'.padEnd(32));
  remote.close();
  calendar.attributes = { DB: 'CONTROLS', ModuleID: calendarPhysical };
  m.variants.attributes = { DB: 'CONTROLS', ModuleID: variantPhysical };
  store.saveApplication(id, 1, m.definition);
  const binding = store.bindSubDb(id, 'CONTROLS', source, m.document.id);
  const snapshot = join(store.root, id, subDbPath(binding));
  expect(
    store.applyApplication(id, 2, m.document.id, { confirmDestructive: true }).activeRevision,
  ).toBe(2);
  const start = () =>
    store.startExecution(
      id,
      timer.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
  const reply = (state: ExecutionState, choice: number, values: ScriptParameters = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, choice, values },
      'owner',
    );
  const arm = (state: ExecutionState) =>
    reply(state, 0, { time: '09:00', repeat: true, runNow: false, runOnOffDays: false });
  const tick = (state: ExecutionState) => {
    const schedule = state.console!.schedule!;
    now = schedule.target!;
    const result = reply(state, 2, { generation: schedule.generation, target: schedule.target });
    now++;
    return result;
  };
  const inspect = () => {
    const db = new DatabaseSync(main);
    try {
      return {
        shadowCalendar: db.prepare('SELECT * FROM ' + quote(calendarPhysical)).all(),
        shadowVariants: db.prepare('SELECT * FROM ' + quote(variantPhysical)).all(),
        work: db.prepare('SELECT ID, COUNT FROM ' + quote(workPhysical) + ' ORDER BY ID').all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return {
    root,
    store,
    id,
    m,
    timer,
    calendar,
    work,
    snapshot,
    snapshots: readFileSync(snapshot),
    shadows,
    start,
    reply,
    arm,
    tick,
    inspect,
  };
}

test('R02/I04: retained timer uses remote holiday snapshots and exact binary32 variants, never main shadows', async () => {
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  const f = setup(`
    var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
    if(!session.isOffDate('2028-01-16','00') || session.isOffDate('2028-01-17','00'))throw Error('wrong calendar connection');
    var value=session.getSystemVariantFloat('EDGE');if(value!==1+2**-23)throw Error('wrong float or connection: '+value);
    instance.returnMap.put('REMOTE_FLOAT',value);instance.returnMap.put('TICKS',n);instance.setStatusMessage('remote tick '+n);
  `);
  try {
    const start = await f.start();
    expect(start.status, start.error).toBe('waiting');
    const armed = await f.arm(start);
    expect(armed.console!.schedule!.target).toBe(Date.parse('2028-01-17T09:00:00Z'));
    const one = await f.tick(armed);
    expect(one.status, one.error).toBe('waiting');
    expect(one.console!.schedule!.armed).toBe(true);
    expect(one.console!.lines.join('\n')).toContain('remote tick 1');
    const two = await f.tick(one);
    expect(two.status, two.error).toBe('waiting');
    expect(two.console!.lines.join('\n')).toContain('remote tick 2');
    const stopped = await f.store.stopTimer(
      f.id,
      two.id,
      two.console!.schedule!.generation,
      'owner',
    );
    const done = await f.reply(stopped, 1);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ REMOTE_FLOAT: 1 + 2 ** -23, TICKS: 2 });
    const after = f.inspect();
    expect(after.shadowCalendar).toEqual(f.shadows.calendar);
    expect(after.shadowVariants).toEqual(f.shadows.variants);
    expect(readFileSync(f.snapshot)).toEqual(f.snapshots);
    const db = new DatabaseSync(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      expect(() => physicalTable(db, f.m.document.id, f.calendar.id)).toThrow(/CONTROLS/);
      expect(() => physicalTable(db, f.m.document.id, f.m.variants.id)).toThrow(/CONTROLS/);
    } finally {
      db.close();
    }
  } finally {
    await f.store.closeExecutions();
    rmSync(f.root, { recursive: true, force: true });
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});

for (const operation of ['variant', 'operator'] as const) {
  test(`R02/I04: a timer ${operation} write to a sub-DB stops before effects and preserves its prior checkpoint`, async () => {
    const previousZone = process.env.TZ;
    process.env.TZ = 'UTC';
    const f = setup(`
      var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);
      if(n===1){var op=instance.createTableOperator('Insert','$WORK');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();instance.commit();}
      else {${operation === 'variant' ? "session.setSystemVariant('EDGE','unsafe');" : "var bad=instance.createTableOperator('Insert','$VARIANTS');bad.setValueOf('ENTRY',2);bad.setValueOf('IDVARIANT','NEW');bad.setValueOf('TXTYPE','NUMBER');bad.setValueOf('TXVALUE','9');bad.execute();"}}
    `);
    try {
      const first = await f.tick(await f.arm(await f.start()));
      expect(first.status, first.error).toBe('waiting');
      expect(first.commits).toBe(1);
      const before = f.inspect();
      expect(before.work).toEqual([{ ID: 1, COUNT: 1 }]);
      const failed = await f.tick(first);
      expect(failed.status).toBe('failed');
      expect(failed.error).toContain('CONTROLS');
      expect(failed.error).toContain(f.m.variants.id);
      expect(failed.console!.schedule!.armed).toBe(false);
      expect(failed.commits).toBe(1);
      const after = f.inspect();
      expect(after).toEqual(before);
      expect(after.shadowCalendar).toEqual(f.shadows.calendar);
      expect(after.shadowVariants).toEqual(f.shadows.variants);
      expect(readFileSync(f.snapshot)).toEqual(f.snapshots);
    } finally {
      await f.store.closeExecutions();
      rmSync(f.root, { recursive: true, force: true });
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    }
  });
}
