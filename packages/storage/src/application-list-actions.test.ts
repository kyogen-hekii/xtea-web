import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  listButtons,
  listCallTarget,
  listLinkedCall,
  listLinkedParameters,
  listChildMessage,
  type ModelDocument,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { readXlsx } from '../../../tests/fixtures/read-xlsx';

function setup(
  configure: (doc: ModelDocument) => void = () => {},
  prefix = 'Odd',
  workspaceRoots = false,
) {
  const doc = newDocument('runtime', prefix, 'List actions');
  const table = newTable(prefix + 'Rows', 'rows');
  table.fields = [
    { ...newField('PART', 'Part'), type: 'INTEGER', nullable: false },
    { ...newField('TAG', 'Tag'), type: 'CHAR', size: 8, nullable: false },
    newField('LABEL', 'Label'),
    { ...newField('EXACT', 'Exact'), type: 'BIGINT' },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  table.keys = [{ type: 'PK', fields: ['PART', 'TAG'] }];
  const list = newFunction(prefix + 'List', table, 'XF100');
  list.attributes = {
    DetailFunction: prefix + 'Child',
    InitialListing: 'T',
    ParmAdditional: 'EXTRA:additional',
  };
  list.scripts = [
    {
      id: 'reads',
      name: 'reads',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);${table.id}_LABEL.value='read'+n;`,
    },
  ];
  list.buttons = [
    { caption: 'Exit', action: 'EXIT', number: '2', position: 6 },
    { caption: 'Add', action: 'ADD', number: '6', position: 0 },
    { caption: 'Call', action: `CALL(${prefix}Child,TEXT:explicit)`, number: '8', position: 1 },
    { caption: 'Null', action: 'NULL', number: '3', position: 2 },
    { caption: 'Rows', action: 'RETURN_ROWS', number: '4', position: 3 },
    { caption: 'Output', action: 'OUTPUT', number: '5', position: 4 },
    { caption: 'Unknown', action: 'UNKNOWN', position: 5 },
  ];
  const child = newFunction(prefix + 'Child', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('RETURN_MESSAGE','child:'+instance.parmMap.size());`,
    },
  ];
  const edit = newFunction(prefix + 'Edit', table, 'XF200');
  const wrapper = newFunction(prefix + 'Start', table, 'XF000');
  wrapper.table = '';
  wrapper.scripts = [
    {
      id: 'start',
      name: 'start',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}',instance.parmMap);`,
    },
  ];
  doc.tables = [table];
  doc.functions = [list, child, edit, wrapper];
  configure(doc);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r08-')));
  if (workspaceRoots) store.enableSessionWorkspaceRoots();
  const id = store.create({ name: 'R08' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  for (const tag of ['A', 'B'])
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { PART: '2028', TAG: tag, LABEL: tag, EXACT: '9007199254740993', AMOUNT: '12.50' },
    });
  const start = (parameters: Record<string, unknown> = {}, nested = false) =>
    store.startExecution(
      id,
      nested ? wrapper.id : list.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const query = (state: ExecutionState) =>
    store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
  const button = (state: ExecutionState, source: string) =>
    reply(state, { action: 'selectionButton', source });
  return { doc, table, list, child, edit, store, id, start, reply, query, button };
}

const script = (text: string) => [
  { id: 'child', name: 'child', event: 'execute', phase: '', attributes: {}, text },
];

test('source action inventory, slot resolution, CALL tokenizer and enabled OUTPUT delivery', () => {
  const f = setup();
  expect(listButtons(f.doc, f.list).map((button) => button.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '0',
  ]);
  expect(listButtons(f.doc, f.list).find((button) => button.action === 'OUTPUT')).toMatchObject({
    enabled: true,
  });
  expect(listCallTarget('CALL(Other,,A:one;;A:two;BAD:x:y;EMPTY:;:kept:yes,IGNORED:x)')).toEqual({
    functionId: 'Other',
    parameters: { A: 'two', kept: 'yes' },
  });
  expect(() => listCallTarget('CALL()')).toThrow();
  expect(listChildMessage({ RETURN_CODE: '11' })).toContain('登録処理');
  expect(listChildMessage({ RETURN_CODE: '20', RETURN_MESSAGE: '' })).toBe('');
  f.list.buttons.push({ caption: 'Replacement', action: 'NULL', position: 0 });
  expect(listButtons(f.doc, f.list).some((button) => button.action === 'ADD')).toBe(false);
});

test.each([false, true])(
  'direct/nested %s OUTPUT returns the retained workbook, not a child/relist/reply, and preserves checks/message/return routing',
  async (nested) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      doc.functions[0]!.filters = [
        { source: doc.tables[0]!.id + '.TAG', caption: 'Tag filter', options: '', visible: true },
      ];
    });
    let state = await f.start({ KEEP: 'parent', RETURN_TO: 'original' }, nested);
    const page = f.store.queryExecution(
      f.id,
      state.id,
      state.pending!.stepId,
      { sort: f.table.id + '.TAG', direction: 'desc', filters: '{"0":""}' },
      'owner',
    );
    const checks = [{ key: page.records[0]!.key, revision: page.records[0]!.revision }];
    state = await f.reply(state, { action: 'selectionButton', source: '2', selections: checks });
    const before = structuredClone(f.store.executionState(f.id, state.id, 'owner'));
    const input = { stepId: state.pending!.stepId, source: '5', values: {} };
    const output = (overrides = {}, client = 'owner', id = f.id) =>
      f.store.outputExecutionExcel(id, state.id, { ...input, ...overrides }, client);
    const result = output();
    const sheet = readXlsx(result.bytes)['xl/worksheets/sheet1.xml']!;
    expect(result.filename).toBe(f.list.name + '.xlsx');
    expect(sheet).toContain('read1');
    expect(sheet).toContain('read2');
    expect(sheet.indexOf('>B<')).toBeLessThan(sheet.indexOf('>A<'));
    // Native OUTPUT converts numeric values to double (XF100:1847–1848).
    // Only the workbook rounds; the retained list's exact Long stays unchanged.
    expect(sheet).toContain('t="n"><v>9007199254740992</v>');
    expect(result.warnings.join(' ')).toContain('15桁');
    expect(output().bytes).toEqual(result.bytes);
    expect(() => output({}, 'foreign')).toThrow('見つかりません');
    expect(() => output({}, 'owner', f.store.create({ name: 'foreign' }).id)).toThrow(
      '見つかりません',
    );
    expect(() => output({ stepId: randomUUID() })).toThrow('終了');
    expect(() => output({ source: '1' })).toThrow('OUTPUT');
    expect(() => output({ columns: ['not.offered'] })).toThrow();
    expect(() => f.button(state, '5')).toThrow('/output/excel');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual({
      ...before,
      sequence: (before.sequence ?? 0) + result.warnings.length,
      logs: [...before.logs, ...result.warnings],
    });
    expect(before.pending?.dialog.kind === 'selection' && before.pending.dialog.selected).toEqual(
      checks,
    );
    expect(before.pending?.dialog.message).toBe('child:1');
    expect(output().bytes).toEqual(result.bytes);
    const done = await f.button(state, '0');
    expect(done.status, done.error).toBe('completed');
    if (!nested)
      expect(done.result).toMatchObject({
        KEEP: 'parent',
        RETURN_TO: 'original',
        RETURN_CODE: '00',
      });
    expect(() => output()).toThrow('終了');
  },
);

test('OUTPUT cannot replay a parent offer while a child waits or before its refresh is listed', async () => {
  const f = setup((doc) => {
    doc.functions[1]!.scripts = script(
      `session.getInputDialog().request('Output boundary');instance.returnMap.put('RETURN_CODE','20');`,
    );
  });
  let state = await f.start();
  const input = { stepId: state.pending!.stepId, source: '5', values: {} };
  const output = (stepId = input.stepId) =>
    f.store.outputExecutionExcel(f.id, state.id, { ...input, stepId }, 'owner');
  expect(() => output()).toThrow('検索');
  f.query(state);
  const first = output();
  state = await f.button(state, '2');
  expect(state.pending?.dialog.kind).toBe('input');
  expect(() => output()).toThrow('終了');
  expect(() => output(state.pending!.stepId)).toThrow('利用できません');
  state = await f.reply(state, { cancel: true });
  expect(state.pending?.dialog.kind).toBe('selection');
  expect(() => output()).toThrow('終了');
  expect(() => output(state.pending!.stepId)).toThrow('検索');
  f.query(state);
  expect(readXlsx(output(state.pending!.stepId).bytes)['xl/worksheets/sheet1.xml']).toContain(
    'read3',
  );
  expect(output(state.pending!.stepId).bytes).not.toEqual(first.bytes);
  expect((await f.button(state, '0')).status).toBe('completed');
});

test.each([false, true])(
  'direct/nested %s ADD is empty, CALL explicit, EXIT retains parent map; Number restrictions do not apply to XF100',
  async (nested) => {
    const f = setup();
    let state = await f.start(
      { LEAK: 'parent', RETURN_TO: 'stay', DISABLED_BUTTON_LIST: '6,8,2' },
      nested,
    );
    f.query(state);
    state = await f.button(state, '1');
    expect(state.pending?.dialog.message).toBe('child:0');
    state = await f.button(state, '2');
    expect(state.pending?.dialog.message).toBe('child:1');
    const done = await f.button(state, '0');
    expect(done.status, done.error).toBe('completed');
    if (!nested)
      expect(done.result).toMatchObject({ LEAK: 'parent', RETURN_TO: 'stay', RETURN_CODE: '00' });
  },
);

test.each(['10', '20', '30', '00', '01', '11', '21', '99'])(
  'CALL code %s refreshes only 10/20/30 in the retained read VM',
  async (code) => {
    const f = setup((doc) => {
      doc.functions[1]!.scripts = script(`instance.returnMap.put('RETURN_CODE','${code}');`);
    });
    let state = await f.start();
    const before = f.query(state);
    state = await f.button(state, '2');
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    if (['10', '20', '30'].includes(code)) {
      expect(state.pending.dialog.page).toBeUndefined();
      const after = f.query(state);
      expect(after.records[0]!.replyValues?.[f.table.id + '.LABEL']).toBe('read3');
    } else expect(state.pending.dialog.page).toEqual(before);
    const done = await f.button(state, '0');
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('00');
  },
);

test.each(['ADD', 'CALL'])(
  '%s XF000 exception returns99, retains the list and rolls back pending child writes',
  async (kind) => {
    const f = setup((doc) => {
      doc.functions[1]!.scripts = script(
        `var op=instance.createTableOperator('Update','${doc.tables[0]!.id}');op.addKeyValue('PART',2028);op.addKeyValue('TAG','A');op.setValueOf('LABEL','uncommitted');op.execute();throw Error('child exception');`,
      );
    });
    let state = await f.start();
    f.query(state);
    state = await f.button(state, kind === 'ADD' ? '1' : '2');
    // XF000.java:349–357,579–627 returns99; XF100.java:1349–1360
    // handles this as a normal child Map, rather than an executeFunction throw.
    expect(state.status).toBe('waiting');
    expect(state.logs.join(' ')).toContain('child exception');
    expect((await f.button(state, '0')).status).toBe('completed');
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'A' }).values[
        f.table.id + '.LABEL'
      ],
    ).toBe('A');
  },
);

test('ADD opens XF200 with empty values, cancellation retains offers, committed create relists and survives outer abort', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.attributes.DetailFunction = doc.functions[2]!.id;
  });
  let state = await f.start({ PART: 'leak', TAG: 'leak' });
  const page = f.query(state);
  state = await f.button(state, '1');
  expect(state.pending?.dialog).toMatchObject({
    kind: 'record',
    mode: 'ADD',
    values: { [f.table.id + '.PART']: null, [f.table.id + '.TAG']: null },
  });
  state = await f.reply(state, { cancel: true });
  expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.page).toEqual(page);
  state = await f.button(state, '1');
  state = await f.reply(state, {
    action: 'save',
    values: {
      [f.table.id + '.PART']: '2028',
      [f.table.id + '.TAG']: 'C',
      [f.table.id + '.LABEL']: 'created',
    },
  });
  expect(state.pending?.dialog.kind).toBe('selection');
  expect(f.query(state).records).toHaveLength(3);
  const done = await f.store.cancelExecution(f.id, state.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'C' }).values[
      f.table.id + '.LABEL'
    ],
  ).toBe('created');
});

test.each(['single', 'detail'] as const)(
  'XF100 %s row selection delivers an own __proto__ slot to the real caller',
  async (mode) => {
    const f = setup((doc) => {
      const [list, child, , caller] = doc.functions;
      const table = doc.tables[0]!;
      table.fields.push(newField('__proto__', 'Own key'));
      list!.attributes.KeyFields = '__proto__';
      if (mode === 'single') {
        list!.attributes.DetailFunction = '';
        list!.buttons = list!.buttons.filter(({ action }) => action !== 'RETURN_ROWS');
      } else {
        list!.attributes.ParmAdditional = '__proto__:fixed';
        child!.scripts = script(`
          var p=instance.parmMap;
          if(!p.containsKey('__proto__') || p.get('__proto__')!=='fixed') throw Error('lost ParmAdditional');
          instance.returnMap.put('RETURN_TO','${caller!.id}');
        `);
      }
      caller!.scripts[0]!.text += `
        var r=instance.returnMap;
        if(!r.containsKey('__proto__') || r.get('__proto__')!==${JSON.stringify(mode === 'single' ? 'row value' : 'fixed')})
          throw Error('caller lost own key');
        r.put('CHECKED',true);
      `;
    });
    try {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        db.prepare(
          'UPDATE ' +
            quoteIdentifier(physicalTable(db, f.doc.id, f.table.id)) +
            ' SET "__proto__" = ?',
        ).run('row value');
      } finally {
        db.close();
      }
      const state = await f.start({}, true);
      const row = f.query(state).records[0]!;
      const done = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
      expect(done.status, done.error).toBe('completed');
      expect(Object.hasOwn(done.result!, '__proto__')).toBe(true);
      expect(done.result).toEqual({
        RETURN_CODE: '00',
        CHECKED: true,
        ['__proto__']: mode === 'single' ? 'row value' : 'fixed',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['Odd', 'DifferentIds'])(
  'LINKED %s sends only typed offered mappings, dot aliases, no relist/message replacement on code20',
  async (prefix) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!,
        table = doc.tables[0]!;
      list.columns.find((column) =>
        column.source.endsWith('.LABEL'),
      )!.options = `LINKED_CALL(${child.id}),LINKED_CALL_TO_PUT(${table.id}.PART;${table.id}.EXACT;${table.id}.AMOUNT;${table.id}.LABEL),LINKED_CALL_TO_PUT_TO(target.P;N;F;TEXT)`;
      child.scripts = script(
        `if(instance.parmMap.size()!==5 || instance.parmMap.get('target.P')!==2028 || instance.parmMap.get('.P')!==2028 || String(instance.parmMap.get('N'))!=='9007199254740993' || typeof instance.parmMap.get('N')!=='object' || instance.parmMap.get('F')!==12.5 || instance.parmMap.get('TEXT')!=='read1') throw Error('mapping lost');instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','must not replace');`,
      );
    }, prefix);
    let state = await f.start({ LEAK: 'parent' });
    const page = f.query(state),
      row = page.records[0]!;
    state = await f.reply(state, {
      action: 'selectionLink',
      source: f.table.id + '.LABEL',
      selection: { key: row.key, revision: row.revision },
      values: {},
    });
    expect(state.status, state.error).toBe('waiting');
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.page).toEqual(page);
    expect(state.pending.dialog.message).toBe('');
    await f.button(state, '0');
  },
);

test.each(['row', 'link', 'button'] as const)(
  '%s return routing uses source map adoption differences',
  async (kind) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!;
      list.columns[2]!.options = `LINKED_CALL(${child.id})`;
      child.scripts = script(
        `instance.returnMap.put('CHILD','payload');instance.returnMap.put('RETURN_TO','OTHER');instance.returnMap.put('RETURN_CODE','20');`,
      );
    });
    let state = await f.start({ PARENT: 'kept', RETURN_TO: 'original' });
    const row = f.query(state).records[0]!;
    state =
      kind === 'button'
        ? await f.button(state, '2')
        : await f.reply(state, {
            ...(kind === 'link'
              ? { action: 'selectionLink' as const, source: f.list.columns[2]!.source }
              : {}),
            selection: { key: row.key, revision: row.revision },
          });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      PARENT: 'kept',
      RETURN_TO: kind === 'row' ? 'OTHER' : 'original',
      RETURN_CODE: kind === 'row' ? '20' : '00',
    });
    if (kind === 'row') expect(state.result?.CHILD).toBe('payload');
    else expect(state.result).not.toHaveProperty('CHILD');
  },
);

test('RV-FIX-1106C-02 routed row re-read failure returns 99 and rolls back earlier parent writes and metadata', async () => {
  const f = setup((doc) => {
    const [list, child, , parent] = doc.functions;
    const table = doc.tables[0]!;
    list!.scripts[0]!.text = `var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
      if(n===3) {
        var op=instance.createTableOperator('Update','${table.id}');op.addKeyValue('PART',2028);
        op.addKeyValue('TAG','B');op.setValueOf('LABEL','partial reread write');op.execute();
        throw Error('terminal routed reread');
      }`;
    child!.scripts = script(
      "instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_TO','OTHER');",
    );
    parent!.scripts[0]!.text = `var op=instance.createTableOperator('Update','${table.id}');
      op.addKeyValue('PART',2028);op.addKeyValue('TAG','A');op.setValueOf('LABEL','earlier parent write');op.execute();
      ${parent!.scripts[0]!.text}
      if(instance.returnMap.get('RETURN_CODE')==='99') throw Error('parent received reread 99');`;
  });
  const snapshot = () => {
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    try {
      const rows = db.prepare(
        'SELECT * FROM ' +
          quoteIdentifier(physicalTable(db, f.doc.id, f.table.id)) +
          ' ORDER BY TAG',
      );
      rows.setReadBigInts(true);
      return {
        rows: rows.all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  const before = snapshot();
  const state = await f.start({}, true);
  expect(state.status).toBe('waiting');
  const row = f.query(state).records[0]!;
  const done = await f.reply(state, { selection: { key: row.key, revision: row.revision } });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('99');
  expect(done.logs.join('\n')).toContain('parent received reread 99');
  expect(done.pending).toBeUndefined();
  expect(snapshot()).toEqual(before);
});

const routedRefreshCases = (['ADD', 'CALL', 'row', 'link'] as const).flatMap((kind) =>
  ['00', '10', '20', '30'].flatMap((code) =>
    ['MENU', 'ancestor', 'self'].map((route) => ({ kind, code, route })),
  ),
);
test.each(routedRefreshCases)(
  'RV-R08-04: $kind $code/$route executes refresh effects before routing, except LINKED',
  async ({ kind, code, route }) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!,
        table = doc.tables[0]!;
      list.columns[2]!.options = `LINKED_CALL(${child.id})`;
      list.scripts[0]!.text = `
        var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
        session.setAttribute('RouteTrace',(session.getAttribute('RouteTrace')||'')+'read'+n+',');
        instance.returnMap.put('READS',n);
        if(n===3) {
          instance.returnMap.put('REREAD','yes');
          var op=instance.createTableOperator('Update','${table.id}');
          op.addKeyValue('PART',2028);op.addKeyValue('TAG','B');op.setValueOf('LABEL','reread-effect');op.execute();
        }`;
      child.scripts = script(`
        session.setAttribute('RouteTrace',session.getAttribute('RouteTrace')+'child,');
        instance.returnMap.put('READS','child');instance.returnMap.put('CHILD_ONLY','payload');
        instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('RETURN_TO','${route === 'self' ? list.id : route}');`);
    });
    let state = await f.start({ PARENT: 'kept' });
    const row = f.query(state).records[0]!;
    state =
      kind === 'ADD' || kind === 'CALL'
        ? await f.button(state, kind === 'ADD' ? '1' : '2')
        : await f.reply(state, {
            ...(kind === 'link'
              ? { action: 'selectionLink' as const, source: f.list.columns[2]!.source }
              : {}),
            selection: { key: row.key, revision: row.revision },
          });
    const refreshed = kind !== 'link' && code !== '00';
    if (route === 'self') {
      expect(state.pending?.dialog.kind, state.error).toBe('selection');
      if (refreshed)
        expect(
          state.pending!.dialog.kind === 'selection' && state.pending!.dialog.page?.records,
        ).toHaveLength(2);
      state = await f.button(state, '0');
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      PARENT: 'kept',
      READS: kind === 'row' ? 'child' : refreshed ? 4 : 2,
      RETURN_CODE: kind === 'row' ? code : '00',
    });
    expect(state.result?.RETURN_TO).toBe(
      route === 'MENU' ? 'MENU' : route !== 'self' && kind === 'row' ? route : undefined,
    );
    expect(state.result?.REREAD).toBe(refreshed ? 'yes' : undefined);
    expect(state.result?.CHILD_ONLY).toBe(kind === 'row' ? 'payload' : undefined);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes.RouteTrace).toBe(
      'read1,read2,child,' + (refreshed ? 'read3,read4,' : ''),
    );
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'B' }).values[
        f.table.id + '.LABEL'
      ],
    ).toBe(refreshed ? 'reread-effect' : 'B');
  },
);

test.each([false, true])(
  'RV-R08-04: async routed refresh can suspend/replay before direct/nested %s close without repeating effects',
  async (nested) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!,
        table = doc.tables[0]!;
      list.scripts[0]!.text = `
        var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
        if(n===3) {
          var op=instance.createTableOperator('Update','${table.id}');
          op.addKeyValue('PART',2028);op.addKeyValue('TAG','B');op.setValueOf('LABEL','async-reread');op.execute();
          session.getInputDialog().request('Read before route');
        }
        session.setAttribute('AsyncRouteReads',n);instance.returnMap.put('READS',n);`;
      child.scripts = script(
        `instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_TO','MENU');`,
      );
      if (nested)
        doc.functions[3]!.scripts = script(`
        instance.callFunction('${list.id}',instance.parmMap);
        instance.returnMap.put('CHILD_READS',session.getAttribute('AsyncRouteReads'));`);
    });
    let state = await f.start({}, nested);
    state = await f.reply(state, {
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
    });
    const parent = structuredClone(state);
    const input = { action: 'selectionButton' as const, source: '2' };
    state = await f.reply(parent, input);
    expect(state.pending?.dialog.title, state.error).toBe('Read before route');
    expect(state.pending?.dialog.kind).toBe('input');
    expect(await f.reply(parent, input)).toEqual(state);
    expect(() =>
      f.store.outputExecutionExcel(
        f.id,
        state.id,
        { stepId: parent.pending!.stepId, source: '5', values: {} },
        'owner',
      ),
    ).toThrow('終了');
    const done = await f.reply(state, {});
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.[nested ? 'CHILD_READS' : 'READS']).toBe(nested ? '4' : 4);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes.AsyncRouteReads).toBe('4');
    expect(
      f.store.applicationRecord(f.id, f.edit.id, { PART: '2028', TAG: 'B' }).values[
        f.table.id + '.LABEL'
      ],
    ).toBe('async-reread');
    expect(await f.reply(state, {})).toEqual(done);
  },
);

const sharedRefreshCases = [false, true].flatMap((nested) =>
  [false, true].flatMap((asyncRead) =>
    ['MENU', 'self'].map((route) => ({ nested, asyncRead, route })),
  ),
);
test.each(sharedRefreshCases)(
  'RV-R08-05: row refresh keeps live shared values before $route adoption (nested=$nested, async=$asyncRead)',
  async ({ nested, asyncRead, route }) => {
    const f = setup((doc) => {
      const list = doc.functions[0]!,
        child = doc.functions[1]!;
      list.scripts[0]!.text = `
        var n=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',n);
        if(n===1) {
          var heldBox=instance.parmMap.get('BOX'), parentOnly={value:0};
          heldBox.items=[0];heldBox.map=new instance.parmMap.constructor({keep:0});
          instance.returnMap.put('PARENT_ONLY',parentOnly);
        }
        if(n===3) {
          heldBox.value=1;heldBox.childOnly.value=2;parentOnly.value=3;
          heldBox.items.push(1);heldBox.map.put('keep',1);heldBox.map.put('added',2);
          instance.returnMap.put('BOX',{value:99});
          instance.returnMap.put('SCALAR','parent-read');
          instance.returnMap.put('REREAD_ONLY',{value:4});
          ${asyncRead ? "session.getInputDialog().request('Shared refresh');" : ''}
        }
        if(n>=5 && (instance.returnMap.get('BOX')!==heldBox || instance.returnMap.get('CHILD_ONLY')!==heldBox.childOnly)) throw Error('adopted aliases lost');`;
      child.scripts = script(`
        var box=instance.parmMap.get('BOX');box.child=true;box.childOnly={value:0};
        instance.returnMap.put('CHILD_ONLY',box.childOnly);instance.returnMap.put('SCALAR','child');
        instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_TO','${route === 'self' ? list.id : route}');`);
      if (nested)
        doc.functions[3]!.scripts = script(`
          var held=instance.parmMap.get('BOX');instance.callFunction('${list.id}');
          if(instance.parmMap.get('BOX')!==held || instance.returnMap.get('BOX')!==held || instance.returnMap.get('CHILD_ONLY')!==held.childOnly) throw Error('caller aliases lost');
          instance.returnMap.put('ALIASES_OK',true);`);
    });
    let state = await f.start({ BOX: { value: 0 } }, nested);
    if (asyncRead)
      state = await f.reply(state, {
        action: 'selectionQuery',
        query: { search: '', offset: 0, direction: 'asc' },
      });
    const row = asyncRead
      ? state.pending!.dialog.kind === 'selection' && state.pending!.dialog.page!.records[0]!
      : f.query(state).records[0]!;
    if (!row) throw Error('missing offered row');
    const parent = state;
    const input = { selection: { key: row.key, revision: row.revision } };
    state = await f.reply(parent, input);
    if (asyncRead) {
      expect(state.pending?.dialog.title, state.error).toBe('Shared refresh');
      expect(await f.reply(parent, input)).toEqual(state);
      state = await f.reply(state, {});
    }
    if (route === 'self') {
      expect(state.pending?.dialog.kind, state.error).toBe('selection');
      expect(
        state.pending?.dialog.kind === 'selection' && state.pending.dialog.page?.records,
      ).toHaveLength(2);
      if (asyncRead)
        state = await f.reply(state, {
          action: 'selectionQuery',
          query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID() },
        });
      else
        f.store.queryExecution(
          f.id,
          state.id,
          state.pending!.stepId,
          { refresh: randomUUID() },
          'owner',
        );
      state = await f.button(state, '0');
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      BOX: {
        value: 1,
        child: true,
        childOnly: { value: 2 },
        items: [0, 1],
        map: { keep: 1, added: 2 },
      },
      CHILD_ONLY: { value: 2 },
      PARENT_ONLY: { value: 3 },
      REREAD_ONLY: { value: 4 },
      SCALAR: 'child',
      RETURN_CODE: '20',
    });
    expect(state.result?.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : undefined);
    if (nested) expect(state.result?.ALIASES_OK).toBe(true);
  },
);

test.each(['row', 'link'] as const)(
  '%s child exception leaves list/offers usable',
  async (kind) => {
    const f = setup((doc) => {
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
      doc.functions[1]!.scripts = script(`throw Error('recoverable child');`);
    });
    let state = await f.start();
    const page = f.query(state),
      row = page.records[0]!;
    state = await f.reply(state, {
      ...(kind === 'link'
        ? { action: 'selectionLink' as const, source: f.list.columns[2]!.source }
        : {}),
      selection: { key: row.key, revision: row.revision },
    });
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.page).toEqual(page);
    // XF000:349–357,579–627 returns Map99 without RETURN_MESSAGE, but shows
    // its separate native exception popup. XF100:2142–2157 keeps the row code
    // message; LINKED (2070–2081) need not fabricate actionError to preserve the child alert.
    expect(state.logs.join(' ')).toContain('recoverable child');
    if (kind === 'row') expect(state.pending?.dialog.message).toContain('異常終了');
    else if (state.pending?.dialog.kind === 'selection')
      expect(state.pending.dialog.actionError).toBe('');
    if (kind === 'link') expect(state.pending?.dialog.message).toContain('recoverable child');
    expect(state.pending?.dialog.messageSeverity).toBe('error');
    expect((await f.button(state, '0')).status).toBe('completed');
  },
);

test('forged actions/offers/owner/step are rejected, exact retries never repeat child writes', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
    doc.functions[1]!.scripts = script(
      `var op=instance.createTableOperator('Update','${doc.tables[0]!.id}');op.addKeyValue('PART',2028);op.addKeyValue('TAG','A');op.setValueOf('LABEL','once');op.execute();instance.commit();`,
    );
  });
  const state = await f.start(),
    row = f.query(state).records[0]!;
  for (const source of ['5', '6', 'missing']) expect(() => f.button(state, source)).toThrow();
  expect(() => f.reply(state, { action: 'save' })).toThrow('操作');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: { key: row.key, revision: row.revision },
      values: { N: 'forged' },
    }),
  ).toThrow('引数が不正');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: { key: row.key, revision: 'forged' },
    }),
  ).toThrow('再検索');
  expect(() =>
    f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[1]!.source,
      selection: { key: row.key, revision: row.revision },
    }),
  ).toThrow('リンク');
  expect(() =>
    f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        action: 'selectionButton',
        source: '2',
        values: {},
        cancel: false,
      },
      'intruder',
    ),
  ).toThrow();
  expect(() =>
    f.reply(state, { stepId: randomUUID(), action: 'selectionButton', source: '2' }),
  ).toThrow('終了');
  const after = await f.button(state, '2');
  const replay = await f.button(state, '2');
  expect(replay).toEqual(after);
  expect(after.commits).toBe(1);
  expect(() => f.button(state, '1')).toThrow('同じ入力ID');
  await f.button(after, '0');
});

test.each(['00', '01', '10', '20', '30'])(
  'CALL code %s retains unconfirmed offered checks unless it relists',
  async (code) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      doc.functions[1]!.scripts = script(`instance.returnMap.put('RETURN_CODE','${code}');`);
    });
    let state = await f.start();
    const row = f.query(state).records[1]!;
    const checks = [{ key: row.key, revision: row.revision }];
    state = await f.reply(state, { action: 'selectionButton', source: '2', selections: checks });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.selected).toEqual(['10', '20', '30'].includes(code) ? [] : checks);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    await f.button(state, '0');
  },
);

test('CALL child cancellation keeps unconfirmed checks without populating the return map', async () => {
  const f = setup((doc) => {
    doc.functions[0]!.attributes.DetailFunction = '';
    doc.functions[1] = newFunction(doc.functions[1]!.id, doc.tables[0]!, 'XF200');
  });
  let state = await f.start();
  const row = f.query(state).records[0]!;
  const checks = [{ key: row.key, revision: row.revision }];
  state = await f.reply(state, { action: 'selectionButton', source: '2', selections: checks });
  expect(state.pending?.dialog.kind).toBe('record');
  state = await f.reply(state, { cancel: true });
  if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
  expect(state.pending.dialog.selected).toEqual(checks);
  const done = await f.button(state, '0');
  expect(done.result).not.toHaveProperty(f.table.id + '.TAG');
});

test.each(['20', 'exception'])(
  'LINKED %s retains changed checks rather than restoring the last RETURN_ROWS set',
  async (outcome) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      const linked = newFunction('CheckedLinkChild', doc.tables[0]!, 'XF000');
      linked.table = '';
      linked.scripts = script(
        outcome === 'exception'
          ? "throw Error('linked failure');"
          : "instance.returnMap.put('RETURN_CODE','20');",
      );
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${linked.id})`;
      doc.functions.push(linked);
    });
    let state = await f.start();
    const rows = f.query(state).records;
    const check = (index: number) => ({ key: rows[index]!.key, revision: rows[index]!.revision });
    state = await f.reply(state, { action: 'returnRows', selections: [check(0)] });
    state = await f.reply(state, {
      action: 'selectionLink',
      source: f.list.columns[2]!.source,
      selection: check(0),
      selections: [check(1)],
    });
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.selected).toEqual([check(1)]);
    expect(state.pending.dialog.page?.records).toEqual(rows);
    // Omission preserves the retained set; an explicit empty set clears it.
    state = await f.button(state, '2');
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.selected).toEqual([
      check(1),
    ]);
    state = await f.reply(state, { action: 'selectionButton', source: '2', selections: [] });
    expect(state.pending?.dialog.kind === 'selection' && state.pending.dialog.selected).toEqual([]);
    const done = await f.button(state, '0');
    expect(done.result?.[f.table.id + '.TAG']).toBe('A');
  },
);

test.each(['selectionButton', 'selectionLink'] as const)(
  '%s rejects forged, duplicate and stale checked rows before accepting the child step',
  async (action) => {
    const f = setup((doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
      doc.functions[0]!.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
    });
    const state = await f.start();
    const row = f.query(state).records[0]!;
    const check = { key: row.key, revision: row.revision };
    const input = {
      action,
      source: action === 'selectionButton' ? '2' : f.list.columns[2]!.source,
      selection: check,
    };
    const before = f.store.executionState(f.id, state.id, 'owner');
    expect(() =>
      f.reply(state, {
        ...input,
        selections: [{ ...check, key: { PART: '2028', TAG: 'not offered' } }],
      }),
    ).toThrow('再検索');
    expect(() =>
      f.reply(state, { ...input, selections: [{ ...check, revision: 'stale' }] }),
    ).toThrow('再検索');
    expect(() => f.reply(state, { ...input, selections: [check, check] })).toThrow('重複');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(before);
    await f.button(state, '0');
  },
);

test('retained CALL rejects duplicate, stale and foreign checked rows without consuming its wait', async () => {
  const f = setup(
    (doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
    },
    'Odd',
    true,
  );
  const state = await f.start();
  const page = state.pending?.dialog.kind === 'selection' ? state.pending.dialog.page : undefined;
  if (!page) throw Error(state.error);
  const row = page.records[0]!;
  const check = { key: row.key, revision: row.revision };
  const before = f.store.executionState(f.id, state.id, 'owner');
  const invalid = [
    [check, check],
    [{ ...check, revision: 'stale' }],
    [{ ...check, key: { ...check.key, TAG: 'foreign' } }],
  ];
  for (const selections of invalid) {
    expect(() => f.reply(state, { action: 'selectionButton', source: '2', selections })).toThrow(
      '候補を再検索',
    );
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(before);
  }
  await f.button(state, '0');
});

test.each(['button', 'link'] as const)(
  'retained selection %s keeps an unsent filter draft after its child returns',
  async (kind) => {
    const f = setup(
      (doc) => {
        const list = doc.functions[0]!;
        list.filters = [
          { source: doc.tables[0]!.id + '.TAG', caption: 'Tag filter', options: '', visible: true },
        ];
        doc.functions[1]!.scripts = script(
          "if(instance.parmMap.get('0')!=null)throw Error('filter draft leaked');",
        );
        if (kind === 'link') list.columns[2]!.options = `LINKED_CALL(${doc.functions[1]!.id})`;
      },
      'DraftFilters',
      true,
    );
    const first = await f.start();
    if (first.pending?.dialog.kind !== 'selection' || !first.pending.dialog.page)
      throw Error(first.error);
    const page = first.pending.dialog.page;
    const selected = page.records[0]!;
    const state = await f.reply(
      first,
      kind === 'button'
        ? { action: 'selectionButton', source: '2', values: { '0': 'B' } }
        : {
            action: 'selectionLink',
            source: f.list.columns[2]!.source,
            selection: { key: selected.key, revision: selected.revision },
            values: { '0': 'B' },
          },
    );
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.message).not.toContain('filter draft leaked');
    expect(state.pending.dialog.lastQuery).toMatchObject({ filters: '{"0":"B"}', offset: 0 });
    await f.button(state, '0');
  },
);

test('retained OUTPUT uses the active selection offer and leaves its wait pending', async () => {
  const f = setup(
    (doc) => {
      doc.functions[0]!.attributes.DetailFunction = '';
    },
    'Odd',
    true,
  );
  const state = await f.start({ KEEP: 'parent', RETURN_TO: 'original' });
  if (state.pending?.dialog.kind !== 'selection' || !state.pending.dialog.page)
    throw Error(state.error);
  const before = f.store.executionState(f.id, state.id, 'owner');
  const input = { stepId: state.pending!.stepId, source: '5', values: {} };
  const output = (overrides = {}, client = 'owner') =>
    f.store.outputExecutionExcel(f.id, state.id, { ...input, ...overrides }, client);
  const result = output();
  const sheet = readXlsx(result.bytes)['xl/worksheets/sheet1.xml']!;
  expect(result.filename).toBe(f.list.name + '.xlsx');
  expect(sheet).toContain('read1');
  expect(sheet).toContain('read2');
  expect(result.warnings.join(' ')).toContain('15桁');
  expect(() => output({ stepId: randomUUID() })).toThrow('終了');
  expect(() => output({ source: '1' })).toThrow('OUTPUT');
  expect(() => output({}, 'foreign')).toThrow('見つかりません');
  expect(result.warnings.join(' ')).toContain('15桁');
  const after = f.store.executionState(f.id, state.id, 'owner');
  const warning =
    'Excelの15桁精度（double）への変換で数値を丸めました。元の正確な値は変更していません。';
  expect(before.sequence).toBeDefined();
  expect(before.logs).not.toContain(warning);
  expect(after).toEqual({
    ...before,
    sequence: before.sequence! + 1,
    logs: [...before.logs, warning],
  });
  expect(after.pending).toEqual(before.pending);
  expect(after.commits).toBe(before.commits);
  await f.button(state, '0');
});

test('LINKED validates lengths, preserves read-null strings and omits explicit null, never shares parent parameters', () => {
  const f = setup();
  const options = `LINKED_CALL(${f.child.id}),LINKED_CALL_TO_PUT(${f.table.id}.AMOUNT;${f.table.id}.LABEL),LINKED_CALL_TO_PUT_TO(A;B)`;
  expect(
    listLinkedParameters(f.doc, f.table, options, {
      key: {},
      revision: 'x',
      values: {},
      replyValues: { [f.table.id + '.AMOUNT']: '0.0', [f.table.id + '.LABEL']: null },
      replyReadNulls: [f.table.id + '.AMOUNT'],
    }),
  ).toEqual({ A: '0.0' });
  expect(() =>
    listLinkedCall('LINKED_CALL(X),LINKED_CALL_TO_PUT(A;B),LINKED_CALL_TO_PUT_TO(C)'),
  ).toThrow('一致');
});
