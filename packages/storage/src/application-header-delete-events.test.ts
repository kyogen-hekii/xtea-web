import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { aggregateNumberingDeleteFixture } from '../../../tests/fixtures/aggregate-numbering-delete';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const rule = (id: string, event: string, phase: string, text: string, hold = ''): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: hold ? { Hold: hold } : {},
});
function setup(schedule = false) {
  const f = aggregateNumberingDeleteFixture(schedule);
  f.line.references.push({
    ...structuredClone(f.line.references[0]!),
    id: 'second',
    alias: 'second',
  });
  f.aggregate.details[0]!.columns.push({
    source: 'second.TITLE',
    caption: 'Second',
    visible: true,
    options: '',
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's02-delete-events-')));
  const id = store.create({ name: f.document.id }).id;
  const apply = () => {
    const revision = store.application(id).revision;
    store.saveApplication(id, revision, f.definition);
    store.applyApplication(id, revision + 1, f.document.id);
    return revision + 1;
  };
  apply();
  store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'original' },
  });
  for (const text of ['one', 'two'])
    store.writeApplicationRecord(id, 'LineEdit', 'create', {
      definitionRevision: 1,
      values: { ...f.rowLinks(f.key), TEXT: text },
    });
  const start = () =>
    store.startExecution(
      id,
      f.aggregate.id,
      {
        requestId: randomUUID(),
        definitionRevision: store.application(id).activeRevision!,
        parameters: f.key,
      },
      'owner',
    );
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        values: {},
        cancel: false,
        ...payload,
      },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((table) =>
          db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, apply, start, reply, raw };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(state: ExecutionState): AggregateWrite {
  const snapshot = dialog(state).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: snapshot.definitionRevision,
    offerRevision: snapshot.offerRevision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'delete',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}
const log = (label: string) =>
  `instance.setVariant('log',(instance.getVariant('log')||'')+${label}+'|');`;
const wait = (title: string) =>
  `var option=session.getOptionDialog();option.addOption('Continue');if(option.request(${title})!==0) throw Error('declined');`;

for (const schedule of [false, true])
  for (const missing of [false, true])
    test(`S02 header DELETE ${schedule ? 'date' : 'compound'} keys, ${missing ? 'missing' : 'found'} second reference: ordered table/function targets, Hold and detail/BD/AD continuation once`, async () => {
      const f = setup(schedule);
      const number = f.line.id + '_' + f.number;
      const title = f.header.id + '_TITLE';
      const link = f.line.id + '_' + f.line.references[0]!.fields[0]!;
      const originalLink = JSON.stringify(Object.values(f.rowLinks(f.key))[0]);
      const bound = `if(instance.getFieldObjectByID('${f.line.id}','${f.number}')!==${number} || instance.getFieldObjectByID('${f.header.id}','TITLE')!==${title} || !instance.getFieldObjectByID('parent','TITLE') || instance.getFieldObjectByID('second','TITLE')!==second_TITLE) throw Error('lost binding');if(second_TITLE.value!=='original') throw Error('reference miss lost retained value');`;
      const phases = ['BR()', 'BR(parent)', 'AR(parent)', 'BR(second)', 'AR(second)', 'AR()', ''];
      for (const [i, phase] of phases.entries()) {
        let text = bound + log(`'t${i}:'+${number}.value`);
        if (phase === 'BR(second)') {
          if (missing)
            text += `${link}.value=${JSON.stringify(schedule ? '2026-12-31' : 'missing')};`;
          text += `if(${number}.value===1) { ${wait("'Detail wait: '+instance.getVariant('log')")} }`;
        }
        if (phase === 'AR(parent)')
          text += `if(parent_TITLE.value!=='original') throw Error('wrong parent');`;
        if (phase === 'AR(second)')
          text += `if(second_TITLE.value!=='original') throw Error('wrong second');`;
        if (phase === 'AR()') text += `${link}.value=${originalLink};`;
        f.line.scripts.push(rule('t' + i, 'BD', phase, text));
        f.aggregate.details[0]!.scripts.push(
          rule('f' + i, 'BD', phase, bound + log(`'f${i}:'+${number}.value`)),
        );
      }
      f.line.scripts.push(
        rule('held-detail', 'BD', 'unknown-detail-phase', "throw Error('held detail');", 'T'),
      );
      f.line.scripts.push(
        rule('after-table', 'AD', 'arbitrary-after-phase', bound + log(`'tAD:'+${number}.value`)),
      );
      f.aggregate.details[0]!.scripts.push(
        rule('after-detail', 'AD', '', bound + log(`'fAD:'+${number}.value`)),
      );
      f.header.scripts.push(
        rule('summary-table', 'BD', 'AS()', bound + log(`'tAS:'+${number}.value`)),
        rule('wild-table', 'BD', 'BR(not-a-reference)', bound + log(`'tBD:'+${number}.value`)),
        rule('held-header', 'BD;AD', 'unknown-held-phase', "throw Error('held header');", 'T'),
        rule('after-header-table', 'AD', 'also-wild', bound + log(`'tHAD:'+${number}.value`)),
      );
      f.aggregate.scripts.push(
        rule('summary-function', 'BD', 'AS()', bound + log(`'fAS:'+${number}.value`)),
        rule(
          'wild-function',
          'BD',
          'AR(not-a-reference)',
          bound +
            log(`'fBD:'+${number}.value`) +
            wait("'Header wait: '+instance.getVariant('log')"),
        ),
        rule(
          'after-header-function',
          'AD',
          '',
          bound +
            log(`'fHAD:'+${number}.value`) +
            "session.executeFunction('Child',null);" +
            bound +
            log("'returned'") +
            "instance.returnMap.put('LOG',instance.getVariant('log'));",
        ),
      );
      const child = newFunction('Child', f.header, 'XF000');
      child.scripts = [rule('child-input', 'execute', '', wait("'AD child wait'"))];
      f.document.functions.push(child);
      f.apply();
      let state = await f.start();
      const before = f.raw();
      const request = input(state);
      state = await f.reply(state, { action: 'delete', aggregate: request });
      expect(state.pending!.dialog.title).toBe('見出し削除の確認');
      state = await f.reply(state, { choice: 1 });
      expect(dialog(state).message).toContain('取り消し');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, { action: 'delete', aggregate: request });
      state = await f.reply(state, { choice: 0 });
      expect(state.pending!.dialog.title).toBe('Detail wait: t0:1|f0:1|t1:1|f1:1|t2:1|f2:1|t3:1|');
      const detailWait = state;
      state = await f.reply(state, { choice: 0 });
      const rowLog = (n: number) =>
        phases
          .flatMap((phase, i) =>
            missing && phase === 'AR(second)' ? [] : [`t${i}:${n}`, `f${i}:${n}`],
          )
          .concat([`tAS:${n}`, `fAS:${n}`]);
      const untilHeader =
        [
          ...rowLog(1),
          ...rowLog(2),
          'tAD:1',
          'fAD:1',
          'tAD:2',
          'fAD:2',
          'tAS:2',
          'tBD:2',
          'fAS:2',
          'fBD:2',
        ].join('|') + '|';
      expect(state.pending!.dialog.title, JSON.stringify(state)).toBe(
        'Header wait: ' + untilHeader,
      );
      expect(await f.reply(detailWait, { choice: 0 })).toEqual(state);
      const headerWait = state;
      state = await f.reply(state, { choice: 0 });
      expect(state.pending!.dialog.title, JSON.stringify(state)).toBe('AD child wait');
      expect(await f.reply(headerWait, { choice: 0 })).toEqual(state);
      const childWait = state;
      // Reading/restoring the authoritative pending state must not dispatch an event.
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      state = await f.reply(state, { choice: 0 });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '30',
        LOG: untilHeader + 'tHAD:2|fHAD:2|returned|',
      });
      expect(await f.reply(childWait, { choice: 0 })).toEqual(state);
      expect(f.raw().tables).toEqual([[], []]);
      expect(f.raw().history.length - before.history.length).toBe(3);
    });

for (const schedule of [false, true])
  for (const preview of [false, true])
    test(`S02-B34-RV01 ${schedule ? 'date' : 'compound'} ${preview ? 'new preview' : 'initial read'}: a first reference miss retains initialized NULL, not another row's alias`, async () => {
      const f = setup(schedule);
      const link = f.line.id + '_' + f.line.references[0]!.fields[0]!;
      const originalLink = JSON.stringify(Object.values(f.rowLinks(f.key))[0]);
      const missingLink = JSON.stringify(schedule ? '2026-12-31' : 'missing');
      const events = preview ? 'BC' : 'AR,BU';
      // Optional permits preview's miss; required BU/BC refusals have separate controls.
      f.line.references[1]!.attributes.Optional = 'T';
      const blank =
        "if(!second_TITLE.isNull() || second_TITLE.value!=='') throw Error('initial miss imported another row alias');";
      f.aggregate.details[0]!.scripts.push(
        rule('initial-miss', events, 'BR(second)', blank + `${link}.value=${missingLink};`),
        rule('no-after-miss', events, 'AR(second)', "throw Error('miss ran AR(alias)');"),
        rule(
          'initial-repair',
          events,
          'AR()',
          blank +
            `${link}.value=${originalLink};instance.setVariant('misses',(instance.getVariant('misses')||0)+1);`,
        ),
      );
      if (!preview) f.aggregate.scripts.push(rule('initial-summary', 'AR', 'AS()', blank));
      f.apply();
      let state = await f.start();
      const before = f.raw();
      if (preview) {
        // Both current rows have successfully read aliases; a new row must not inherit them.
        expect(dialog(state).snapshot.rows.map((row) => row.values['second.TITLE'])).toEqual([
          'original',
          'original',
        ]);
        const request = input(state);
        request.rows.forEach((row) => (row.operation = 'update'));
        const rowId = randomUUID();
        request.rows.push({ operation: 'create', rowId, values: { TEXT: 'new' } });
        state = await f.reply(state, {
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version: 1, values: { TEXT: 'new' } },
        });
        expect(dialog(state).previews[rowId]!.values['second.TITLE']).toBeNull();
      } else {
        expect(dialog(state).snapshot.rows.map((row) => row.values['second.TITLE'])).toEqual([
          null,
          null,
        ]);
      }
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
    });

for (const failure of [
  'detail-veto',
  'summary-veto',
  'detail-throw',
  'BD-veto',
  'BD-throw',
  'AD-veto',
  'AD-throw',
] as const)
  test(`S02 header DELETE ${failure}${failure === 'detail-throw' ? ' (Web adapter BD)' : ''}: field veto, committed AD diagnostic or exception close`, async () => {
    const f = setup();
    const trace = (event: string) =>
      log(event) + "instance.returnMap.put('LOG',instance.getVariant('log'));";
    const reject = "instance.getVariant('reject')";
    // Initial read resets only this test's switch, not runtime diagnostics or event state.
    f.aggregate.scripts.push(
      rule('initialize', 'AR', 'AS()', "instance.setVariant('reject',true);"),
    );
    f.aggregate.details[0]!.scripts.push(
      rule(
        'bd',
        'BD',
        'BR()',
        trace("'dBD'+Entries_POS.value") +
          (failure.startsWith('detail-')
            ? `if(${reject} && Entries_POS.value===1) { instance.setVariant('reject',false); ${failure === 'detail-throw' ? "throw Error('event exception');" : "Entries_TEXT.setError('event veto');"} }`
            : ''),
      ),
      rule(
        'clear',
        'BD',
        'AR()',
        trace("'clear'+Entries_POS.value") + 'Entries_TEXT.setError(false);',
      ),
      rule('ad', 'AD', '', trace("'dAD'+Entries_POS.value")),
    );
    f.aggregate.scripts.push(
      rule(
        'summary',
        'BD',
        'AS()',
        trace("'AS'+Entries_POS.value") +
          (failure === 'summary-veto'
            ? `if(${reject}) { instance.setVariant('reject',false); Documents_TITLE.setError('event veto'); }`
            : '') +
          'Entries_TEXT.setError(false);',
      ),
      rule(
        'header-before',
        'BD',
        'BR(wild)',
        trace("'hBD'") +
          (failure.startsWith('BD-')
            ? `if(${reject}) { instance.setVariant('reject',false); ${failure === 'BD-throw' ? "throw Error('event exception');" : "Documents_TITLE.setError('event veto');"} }`
            : ''),
      ),
      rule(
        'header-after',
        'AD',
        '',
        trace("'hAD'") +
          (failure.startsWith('AD-')
            ? `if(${reject}) { instance.setVariant('reject',false); ${failure === 'AD-throw' ? "throw Error('event exception');" : "Documents_TITLE.setError('event veto');"} }`
            : '') +
          "instance.returnMap.put('LOG',instance.getVariant('log'));",
      ),
    );
    f.apply();
    let state = await f.start();
    const request = input(state);
    const before = f.raw();
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    if (failure.endsWith('throw')) {
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(0);
      expect(state.logs.join('\n')).toContain('event exception');
      expect(state.result?.LOG).toBe(
        failure === 'detail-throw'
          ? 'dBD1|'
          : 'dBD1|clear1|AS1|dBD2|clear2|AS2|dAD1|dAD2|AS2|hBD|' +
              (failure === 'AD-throw' ? 'hAD|' : ''),
      );
      expect(f.raw()).toEqual(before);
      return;
    }
    if (failure === 'AD-veto') {
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '30',
        LOG: 'dBD1|clear1|AS1|dBD2|clear2|AS2|dAD1|dAD2|AS2|hBD|hAD|',
      });
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(1);
      const after = f.raw();
      expect(after.tables).toEqual([[], []]);
      expect(after.history.slice(0, before.history.length)).toEqual(before.history);
      expect(after.history.slice(before.history.length).map((row) => row.operation)).toEqual([
        'delete',
        'delete',
        'delete',
      ]);
      expect(after.versions.map((row) => row.record_key)).toEqual(
        before.versions.map((row) => row.record_key),
      );
      expect(
        after.versions.every((row) => !before.versions.some((prior) => prior.token === row.token)),
      ).toBe(true);
      return;
    }
    expect(dialog(state).message).toContain('event veto');
    expect(f.raw()).toEqual(before);
    // Retry starts a distinct attempt; the VM retains the log, so forbidden after-events are observable.
    state = await f.reply(state, { action: 'delete', aggregate: request });
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    const failedLog =
      failure === 'detail-veto' || failure === 'summary-veto'
        ? 'dBD1|clear1|AS1|'
        : 'dBD1|clear1|AS1|dBD2|clear2|AS2|dAD1|dAD2|AS2|hBD|';
    expect(state.result!.LOG).toBe(
      failedLog + 'dBD1|clear1|AS1|dBD2|clear2|AS2|dAD1|dAD2|AS2|hBD|hAD|',
    );
    expect(f.raw().tables).toEqual([[], []]);
  });

test('S02 held detail target skips validation; released invalid target refuses CHECK and header DELETE without after-events', async () => {
  const f = setup();
  const held = rule('held', 'BD', 'unknown-phase', "throw Error('must not execute');", 'T');
  f.aggregate.details[0]!.scripts.push(held);
  f.aggregate.scripts.push(rule('after', 'AD', '', "throw Error('after event must not run');"));
  f.apply();
  let state = await f.start();
  const before = f.raw();
  state = await f.reply(state, { action: 'check', aggregate: input(state) });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  await f.reply(state, { cancel: true });
  held.attributes.Hold = 'F';
  f.apply();
  state = await f.start();
  const request = input(state);
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('unknown-phase');
  state = await f.reply(state, { action: 'delete', aggregate: request });
  state = await f.reply(state, { choice: 0 });
  expect(dialog(state).message).toContain('unknown-phase');
  expect(f.raw()).toEqual(before);
  await f.reply(state, { cancel: true });
});

test('S02 releasing a held arbitrary header BD/AD target retains its definition and restores native wildcard dispatch', async () => {
  for (const released of [false, true]) {
    const f = setup();
    const held = rule(
      'header-held',
      'BD;AD',
      'AR(not-a-reference)',
      "instance.setVariant('runs',(instance.getVariant('runs')||0)+1);instance.returnMap.put('RUNS',instance.getVariant('runs'));",
      'T',
    );
    held.attributes.EventP = held.event;
    held.attributes.EventR = held.phase;
    f.aggregate.scripts.push(held);
    f.apply();
    if (released) {
      held.attributes.Hold = 'F';
      f.apply();
    }
    const saved = f.store
      .application(f.id)
      .definition.documents[0]!.functions.find((fn) => fn.id === f.aggregate.id)!
      .scripts.find((script) => script.id === held.id)!;
    expect(saved).toMatchObject({
      event: 'BD;AD',
      phase: 'AR(not-a-reference)',
      attributes: { EventP: 'BD;AD', EventR: 'AR(not-a-reference)', Hold: released ? 'F' : 'T' },
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'delete', aggregate: input(state) });
    state = await f.reply(state, { choice: 0 });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('30');
    expect(state.result!.RUNS).toBe(released ? 2 : undefined);
  }
});

test('S02 pre-BC number and ordered references survive input wait; CHECK has AS but no AC, save has exactly one AC', async () => {
  const f = setup(true);
  for (const [i, phase] of [
    'BR()',
    'BR(parent)',
    'AR(parent)',
    'BR(second)',
    'AR(second)',
    'AR()',
  ].entries()) {
    f.aggregate.details[0]!.scripts.push(
      rule(
        'bc' + i,
        'BC',
        phase,
        "if(Slots_SLOT.value!==3 || Slots_DATE.value!=='2026-10-01') throw Error('pre-BC key lost');" +
          log(`'BC${i}'`) +
          (i === 1
            ? `if(!instance.getVariant('waited')) { instance.setVariant('waited',true); ${wait("'BC number '+Slots_SLOT.value")} }`
            : ''),
      ),
    );
  }
  f.aggregate.details[0]!.scripts.push(
    rule(
      'summary',
      'BC',
      'AS()',
      log("'BCAS'") +
        "if(Slots_SLOT.value!==3 || parent_TITLE.value!=='original' || second_TITLE.value!=='original') throw Error('AS key/aliases lost');",
    ),
    rule(
      'created',
      'AC',
      'wild-after',
      log("'AC'") + "instance.returnMap.put('LOG',instance.getVariant('log'));",
    ),
  );
  f.apply();
  let state = await f.start();
  const request = input(state);
  request.rows.forEach((row) => (row.operation = 'update'));
  const rowId = randomUUID();
  request.rows.push({ operation: 'create', rowId, values: { TEXT: 'three' } });
  const before = f.raw();
  state = await f.reply(state, {
    action: 'aggregateRow',
    aggregate: request,
    row: { rowId, version: 1, values: { TEXT: 'three' } },
  });
  expect(state.pending!.dialog.title).toBe('BC number 3');
  const waiting = state;
  state = await f.reply(state, { choice: 0 });
  expect(dialog(state).previews[rowId]!.values['Slots.SLOT']).toBe('3');
  expect(await f.reply(waiting, { choice: 0 })).toEqual(state);
  expect(f.raw()).toEqual(before);
  request.offerRevision = dialog(state).snapshot.offerRevision;
  request.rows.at(-1)!.values = { TEXT: 'three', SLOT: '3' };
  state = await f.reply(state, { action: 'check', aggregate: request });
  expect(dialog(state).message).toContain('まだ保存');
  expect(f.raw()).toEqual(before);
  state = await f.reply(state, { action: 'save', aggregate: request });
  expect(state.status, state.error).toBe('completed');
  const cycle = 'BC0|BC1|BC2|BC3|BC4|BC5|BCAS|';
  // Row preview fetches BC references only; CHECK/save add AS beyond validation.
  expect(state.result!.LOG).toBe(cycle.replace('BCAS|', '') + cycle.repeat(2) + 'AC|');
});
