import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  headerLinkedCall,
  headerLinkedDefinition,
  safeHeaderColumnUrl,
  headerRowColumnValue,
  headerRowsReturn,
  newField,
  newFunction,
  type ExecutionState,
  type ExecutionReply,
  type RecordValues,
} from '@xtea/model';
import {
  headerCallsFixture,
  importedHeaderCallsXml,
} from '../../../tests/fixtures/r18-header-calls';
import { headerRule } from '../../../tests/fixtures/header-tabs';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function setup(
  change?: (m: ReturnType<typeof headerCallsFixture>) => void,
  prefix = 'CallsStorage',
) {
  const m = headerCallsFixture(prefix);
  change?.(m);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-calls-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  store.writeApplicationRecord(id, m.projectEditId, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
  });
  for (let i = 0; i < 20; i++)
    store.writeApplicationRecord(id, m.editIds[i]!, 'create', {
      definitionRevision: 1,
      values: { KEYA: 'A', KEYB: String(i + 1), LABEL: 'row ' + i },
    });
  const start = (parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      m.headerId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 2026, CODE: 'A', SECRET: 'parent-only', ...parameters },
      },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const snapshot = () =>
    store.applicationRecord(id, m.projectEditId, { TENANT: '2026', CODE: 'A' }, 'owner');
  return { ...m, store, id, start, reply, snapshot };
}
function dialog(s: ExecutionState) {
  expect(s.status, s.error).toBe('waiting');
  if (s.pending?.dialog.kind !== 'header') throw Error('expected header');
  return s.pending.dialog;
}
const selection = (row: { key: RecordValues; revision: string }) => ({
  key: row.key,
  revision: row.revision,
});
const offer = (m: ReturnType<typeof headerCallsFixture>, tab: number) =>
  JSON.stringify([
    m.details[tab]!.id,
    m.details[tab]!.columns.findIndex((c) => c.source.endsWith('.LABEL')),
  ]);

test.each(['AlphaLinks', 'OtherApplication'])(
  'linked mappings preserve qualified, leading-dot aliases and boxed values without parent keys (%s)',
  (prefix) => {
    const m = headerCallsFixture(prefix);
    const d = m.details[0]!;
    const table = m.document.tables.find((t) => t.id === d.table)!;
    d.columns.push({ source: 'header.TITLE', caption: '', visible: false, options: '' });
    const column = d.columns.find((c) => c.source.endsWith('.LABEL'))!;
    column.options = `LINKED_CALL(${m.editIds[0]}),LINKED_CALL_TO_PUT(${table.id}.KEYB;header.TITLE;${table.id}.LABEL),LINKED_CALL_TO_PUT_TO(receiver.NUMBER;TITLE;receiver.TEXT)`;
    expect(
      headerLinkedCall(m.document, table, d, column, {
        [table.id + '.KEYB']: '7',
        'header.TITLE': ' parent ',
        [table.id + '.LABEL']: null,
      }).parameters,
    ).toEqual({
      'receiver.NUMBER': 7,
      '.NUMBER': 7,
      TITLE: 'parent',
      'receiver.TEXT': '',
      '.TEXT': '',
    });
    expect(() =>
      headerLinkedDefinition({
        ...column,
        options: `LINKED_CALL(${m.editIds[0]}),LINKED_CALL_TO_PUT(${table.id}.KEYB)`,
      }),
    ).toThrow('引数対応');
    expect(() =>
      headerLinkedCall(
        m.document,
        table,
        d,
        {
          ...column,
          options: `LINKED_CALL(${m.editIds[0]}),LINKED_CALL_TO_PUT(${table.id}.MISSING),LINKED_CALL_TO_PUT_TO(x)`,
        },
        {},
      ),
    ).toThrow('送信できない');
  },
);

test.each(['INTEGER', 'BIGINT'])(
  'LINKED %s arguments retain exact Long identity, numeric coercion and Map forwarding across child VMs',
  async (type) => {
    const exactValues = [
      '9007199254740993',
      '-9007199254740993',
      '9223372036854775807',
      '-9223372036854775808',
    ];
    const f = setup((m) => {
      const detail = m.details[0]!;
      const table = m.document.tables.find((t) => t.id === detail.table)!;
      table.fields.push({ ...newField('LARGE', 'Large integer'), type, size: 19 });
      detail.columns.push({
        source: table.id + '.LARGE',
        caption: '',
        options: '',
        visible: false,
      });
      const child = m.document.functions.find((fn) => fn.id === m.document.id + '_CHILD')!;
      const forwarded = newFunction(m.document.id + '_FORWARDED', table, 'XF000');
      forwarded.scripts = [
        headerRule(
          `
        var n=instance.parmMap.get('COPIED');
        if(typeof n!=='object' || String(n)!==instance.parmMap.get('EXACT') ||
           n+0!==Number(instance.parmMap.get('EXACT')) ||
           String(instance.parmMap.get('receiver.N'))!==String(n) ||
           String(instance.parmMap.get('.N'))!==String(n)) throw Error('forwarded Long lost');
        instance.returnMap.put('COPIED',n);
        instance.parmMap.put('MAP_COPY',n);
      `,
          'execute',
        ),
      ];
      m.document.functions.push(forwarded);
      child.scripts = [
        headerRule(
          `
        var n=instance.parmMap.get('N');
        if(typeof n!=='object') throw Error('linked Long became a string/Number');
        instance.parmMap.put('EXACT',String(n));
        instance.parmMap.put('COPIED',n);
        instance.callFunction('${forwarded.id}');
        var returned=instance.returnMap.get('COPIED');
        var copied=instance.parmMap.get('MAP_COPY');
        if(typeof returned!=='object' || typeof copied!=='object' ||
           String(returned)!==String(n) || String(copied)!==String(n) || returned+0!==n+0)
          throw Error('Long lost on Map return');
        instance.setProcessLog(JSON.stringify({exact:String(n),sum:n+0,divided:n/2,
          forwarded:String(returned),mapCopy:String(copied),alias:String(instance.parmMap.get('.N'))}));
      `,
          'execute',
        ),
      ];
      detail.columns.find((c) =>
        c.source.endsWith('.LABEL'),
      )!.options = `LINKED_CALL(${child.id}),LINKED_CALL_TO_PUT(${table.id}.LARGE;${table.id}.LARGE),LINKED_CALL_TO_PUT_TO(N;receiver.N)`;
    }, 'LinkedLong' + type);
    const table = f.document.tables.find((t) => t.id === f.details[0]!.table)!;
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const physical = quoteIdentifier(physicalTable(db, f.document.id, table.id));
    const setValue = db.prepare('UPDATE ' + physical + ' SET LARGE=? WHERE KEYB=1');
    try {
      for (const exact of exactValues) {
        setValue.run(exact);
        let s = await f.start();
        const before = dialog(s);
        const row = before.page!.records[0]!;
        expect(row.values[table.id + '.LARGE']).toBe(exact);
        expect(
          headerLinkedCall(
            f.document,
            table,
            f.details[0]!,
            f.details[0]!.columns.find((c) => c.source.endsWith('.LABEL'))!,
            row.values,
          ).parameters,
        ).toEqual({
          N: { $xteaLong: exact },
          'receiver.N': { $xteaLong: exact },
          '.N': { $xteaLong: exact },
        });
        s = await f.reply(s, {
          action: 'headerLink',
          source: offer(f, 0),
          selection: selection(row),
        });
        expect(dialog(s)).toEqual(before);
        expect(JSON.parse(s.logs.find((log) => log.startsWith('{'))!)).toEqual({
          exact,
          sum: Number(exact),
          divided: Number(exact) / 2,
          forwarded: exact,
          mapCopy: exact,
          alias: exact,
        });
        s = await f.reply(s, { cancel: true });
        expect(s.status, s.error).toBe('completed');
        expect(
          db
            .prepare('SELECT CAST(LARGE AS TEXT) AS exact FROM ' + physical + ' WHERE KEYB=1')
            .get()!.exact,
        ).toBe(exact);
      }
    } finally {
      db.close();
    }
  },
);

test('shared header integer transfer keeps NULL sentinels and safe numbers, and RETURN_ROWS uses exact Long text', () => {
  const m = headerCallsFixture('LongReturnText');
  const d = m.details[0]!;
  const table = m.document.tables.find((t) => t.id === d.table)!;
  table.fields.find((f) => f.id === 'KEYB')!.type = 'BIGINT';
  for (const type of ['INTEGER', 'SMALLINT', 'BIGINT']) {
    expect(headerRowColumnValue(type, null)).toBe('0');
    expect(headerRowColumnValue(type, '')).toBe('0');
    expect(headerRowColumnValue(type, '42')).toBe(42);
    expect(headerRowColumnValue(type, '9007199254740991')).toBe(9007199254740991);
    expect(headerRowColumnValue(type, '+09007199254740993')).toEqual({
      $xteaLong: '9007199254740993',
    });
  }
  expect(headerRowColumnValue('DECIMAL', '999999999999999999.99')).toBe(1e18);
  const source = table.id + '.KEYB';
  expect(
    headerRowsReturn(
      m.document,
      table,
      m.header,
      table.id,
      {},
      [source],
      [{ [source]: '9007199254740993' }, { [source]: '-9223372036854775808' }, { [source]: null }],
    )[source],
  ).toBe('9007199254740993<ListSeparator>-9223372036854775808<ListSeparator>0');
});

test('all twenty tabs use their own link, row call, checks and RETURN_ROWS maps; switching retains queries/checks', async () => {
  const f = setup();
  let s = await f.start();
  let previous: ExecutionState | undefined;
  for (let i = 0; i < 20; i++) {
    s = await f.reply(s, { action: 'headerTab', source: f.details[i]!.id });
    s = await f.reply(s, {
      action: 'headerQuery',
      query: { search: 'row ' + i, offset: 0, direction: 'asc', filters: '{}' },
    });
    const before = dialog(s);
    const row = before.page!.records[0]!;
    if (previous)
      expect(() =>
        f.reply(s, { action: 'headerLink', source: offer(f, i - 1), selection: selection(row) }),
      ).toThrow('現在の明細タブ');
    const parent = s;
    s = await f.reply(s, { action: 'headerLink', source: offer(f, i), selection: selection(row) });
    expect(s.pending?.dialog.kind).toBe('record');
    if (s.pending?.dialog.kind !== 'record') throw Error('expected child');
    expect(s.pending.dialog.functionId).toBe(f.editIds[i]);
    expect(s.pending.dialog.values[f.details[i]!.table + '.KEYB']).toBe(String(i + 1));
    expect(() => f.reply(parent, { action: 'headerRow', selection: selection(row) })).toThrow(
      '異なる',
    );
    s = await f.reply(s, { cancel: true });
    expect(dialog(s)).toEqual(before);
    expect(await f.store.awaitExecutionState(f.id, s.id, 'owner')).toEqual(s);
    s = await f.reply(s, { action: 'headerRow', selection: selection(row) });
    expect(s.pending?.dialog.kind).toBe('record');
    s = await f.reply(s, { cancel: true });
    previous = s;
  }
  s = await f.reply(s, { action: 'headerTab', source: f.details[0]!.id });
  expect(dialog(s).query.search).toBe('row 0');
  expect(() => f.store.awaitExecutionState(f.id, s.id, 'intruder')).toThrow();
  await f.reply(s, { cancel: true });

  const checks = setup(
    (m) =>
      m.details.forEach((d) => {
        delete d.attributes.DetailFunction;
        d.buttons = [
          { caption: '返す', action: 'RETURN_ROWS' },
          { caption: '閉じる', action: 'EXIT' },
        ];
      }),
    'TwentyChecks',
  );
  s = await checks.start();
  for (let i = 0; i < 20; i++) {
    s = await checks.reply(s, { action: 'headerTab', source: checks.details[i]!.id });
    const row = dialog(s).page!.records[0]!;
    s = await checks.reply(s, { action: 'headerCheck', selection: selection(row) });
    s = await checks.reply(s, { action: 'headerRows', selections: [selection(row)] });
    expect(dialog(s).checkedKeys).toEqual([JSON.stringify(row.key)]);
  }
  s = await checks.reply(s, { action: 'headerTab', source: checks.details[0]!.id });
  expect(dialog(s).checkedKeys).toHaveLength(1);
  s = await checks.reply(s, {
    action: 'headerQuery',
    // Fresh LIST action, not an identity-free cached-page redraw.
    query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID() },
  });
  expect(dialog(s).checkedKeys).toEqual([]);
  const done = await checks.reply(s, { cancel: true });
  for (let i = 0; i < 20; i++)
    expect(done.result?.[checks.details[i]!.table + '.LABEL']).toBe('row ' + i);
  expect(done.result?.RETURN_CODE).toBe('10');
});

test.each(['10', '20', '30', '00'])(
  'linked child %s does not refresh or replace the parent return map/message',
  async (code) => {
    const f = setup((m) => {
      const child = m.document.functions.find((fn) => fn.id === m.document.id + '_CHILD')!;
      child.scripts = [
        headerRule(
          `instance.setProcessLog(JSON.stringify(instance.parmMap));
      var op=instance.createTableOperator('UPDATE','${m.headerTableId}');op.addValue('TITLE','changed');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      instance.returnMap.put('LEAK','no');instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('RETURN_MESSAGE','child message');`,
          'execute',
        ),
      ];
      const c = m.details[0]!.columns.find((c) => c.source.endsWith('.LABEL'))!;
      c.options = c.options.replace(m.editIds[0]!, child.id);
    });
    let s = await f.start({ INITIAL_MESSAGE: 'retain me' });
    const before = dialog(s);
    s = await f.reply(s, {
      action: 'headerLink',
      source: offer(f, 0),
      selection: selection(before.page!.records[0]!),
    });
    expect(dialog(s)).toEqual(before);
    const received = JSON.parse(s.logs.find((log) => log.startsWith('{'))!);
    expect(received).toEqual({
      [f.details[0]!.table + '.KEYA']: 'A',
      '.KEYA': 'A',
      [f.details[0]!.table + '.KEYB']: 1,
      '.KEYB': 1,
    });
    const done = await f.reply(s, { cancel: true });
    expect(done.result?.RETURN_CODE).toBe('00');
    expect(done.result?.LEAK).toBeUndefined();
    expect(f.snapshot().values[f.headerTableId + '.TITLE']).toBe('changed');
  },
);

test.each(['MENU', 'self', 'elsewhere', ''])(
  'linked RETURN_TO %s routes without child map merge',
  async (target) => {
    const f = setup((m) => {
      const child = m.document.functions.find((fn) => fn.id === m.document.id + '_CHILD')!;
      child.scripts = [
        headerRule(
          `instance.returnMap.put('RETURN_TO','${target === 'self' ? m.headerId : target}');instance.returnMap.put('LEAK','no');instance.returnMap.put('RETURN_CODE','30');`,
          'execute',
        ),
      ];
      const c = m.details[19]!.columns.find((c) => c.source.endsWith('.LABEL'))!;
      c.options = c.options.replace(m.editIds[19]!, child.id);
    });
    let s = await f.start({ RETURN_TO: 'self' === target ? f.headerId : '' });
    s = await f.reply(s, { action: 'headerTab', source: f.details[19]!.id });
    s = await f.reply(s, {
      action: 'headerLink',
      source: offer(f, 19),
      selection: selection(dialog(s).page!.records[0]!),
    });
    if (target === 'self' || target === '') {
      dialog(s);
      s = await f.reply(s, { cancel: true });
    }
    expect(s.status).toBe('completed');
    expect(s.result?.LEAK).toBeUndefined();
    expect(s.result?.RETURN_CODE).toBe('00');
    expect(s.result?.RETURN_TO).toBe(
      target === 'MENU' ? 'MENU' : target === 'self' ? undefined : '',
    );
  },
);

test.each(['99', 'exception', 'committed-exception'])(
  'linked failure %s rolls back only uncommitted child writes and retains parent offers',
  async (failure) => {
    const f = setup((m) => {
      const child = m.document.functions.find((fn) => fn.id === m.document.id + '_CHILD')!;
      child.scripts = [
        headerRule(
          `var op=instance.createTableOperator('UPDATE','${m.headerTableId}');op.addValue('TITLE','child');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      ${failure.startsWith('committed') ? 'instance.commit();' : ''}
      ${failure === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : "throw Error('child failure');"}`,
          'execute',
        ),
      ];
      const c = m.details[0]!.columns.find((c) => c.source.endsWith('.LABEL'))!;
      c.options = c.options.replace(m.editIds[0]!, child.id);
    });
    let s = await f.start();
    const before = dialog(s);
    const row = before.page!.records[0]!;
    expect(() =>
      f.reply(s, {
        action: 'headerLink',
        source: offer(f, 0),
        selection: { key: row.key, revision: 'forged' },
      }),
    ).toThrow('選び直');
    expect(() =>
      f.reply(s, {
        action: 'headerLink',
        source: JSON.stringify([f.details[0]!.id, 999]),
        selection: selection(row),
      }),
    ).toThrow('リンク列');
    s = await f.reply(s, { action: 'headerLink', source: offer(f, 0), selection: selection(row) });
    expect(dialog(s).page).toEqual(before.page);
    expect(dialog(s).message).toContain('終了しました');
    expect(s.commits).toBe(failure.startsWith('committed') ? 1 : 0);
    await f.reply(s, { cancel: true });
    expect(f.snapshot().values[f.headerTableId + '.TITLE']).toBe(
      failure.startsWith('committed') ? 'child' : 'parent',
    );
  },
);

test('native imported link options and button mappings survive definition editing, storage reload, apply and runtime', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-imported-links-')));
  const id = store.importLegacy({
    name: 'Native links',
    files: [{ name: 'links.xeaf', base64: Buffer.from(importedHeaderCallsXml).toString('base64') }],
  }).id;
  const app = store.application(id);
  const doc = app.definition.documents[0]!;
  const source = doc.sourceTree;
  const header = doc.functions.find((fn) => fn.id === 'VIEW')!;
  const column = header.details[1]!.columns[0]!;
  column.caption = 'Edited link caption';
  const options = column.options;
  store.saveApplication(id, app.revision, app.definition);
  const saved = store.application(id);
  expect(saved.definition.documents[0]!.sourceTree).toEqual(source);
  expect(
    saved.definition.documents[0]!.functions.find((fn) => fn.id === 'VIEW')!.details[1]!.columns[0],
  ).toMatchObject({ options, caption: 'Edited link caption' });
  store.applyApplication(id, saved.revision, doc.id);
  store.writeApplicationRecord(id, 'ROOT_EDIT', 'create', {
    definitionRevision: saved.revision,
    values: { PERIOD: '2026', ID: 'Q', TITLE: 'native' },
  });
  store.writeApplicationRecord(id, 'LINE_EDIT', 'create', {
    definitionRevision: saved.revision,
    values: { YEAR: '2026', OWNER: 'Q', SEQ: '3', TEXT: 'linked' },
  });
  let s = await store.startExecution(
    id,
    'VIEW',
    {
      requestId: randomUUID(),
      definitionRevision: saved.revision,
      parameters: { PERIOD: 2026, ID: 'Q' },
    },
    'owner',
  );
  const reply = (input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  s = await reply({ action: 'headerTab', source: header.details[1]!.id });
  const row = dialog(s).page!.records[0]!;
  expect(dialog(s).rowMode).toBe('none');
  s = await reply({
    action: 'headerLink',
    source: JSON.stringify([header.details[1]!.id, 0]),
    selection: selection(row),
  });
  expect(s.pending?.dialog.kind).toBe('record');
  if (s.pending?.dialog.kind !== 'record') throw Error('expected child');
  expect(s.pending.dialog.values['LINES.SEQ']).toBe('3');
  s = await reply({ cancel: true });
  expect(dialog(s).tab).toBe(header.details[1]!.id);
  await reply({ cancel: true });
});

test('URL navigation accepts safe Web/mail links only; local and executable schemes are explicit unsupported', () => {
  expect(safeHeaderColumnUrl('https://example.com/a')).toBe('https://example.com/a');
  expect(safeHeaderColumnUrl('mailto:test@example.com')).toBe('mailto:test@example.com');
  for (const value of [
    'file:///C:/secret',
    'C:\\secret',
    'javascript:alert(1)',
    'data:text/html,x',
    '//example.com',
    'https://a:b@example.com',
    'mailto:test@example.com?body=%0aheader',
  ])
    expect(safeHeaderColumnUrl(value)).toBeUndefined();
});
