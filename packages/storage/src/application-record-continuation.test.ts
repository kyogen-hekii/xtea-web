import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  type ExecutionState,
  type RecordDialog,
  type ExecutionReply,
} from '@xtea/model';
import { recordContinuationFixture } from '../../../tests/fixtures/record-continuation';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  prefix = 'Continued',
  configure?: (f: ReturnType<typeof recordContinuationFixture>) => void,
) {
  const f = recordContinuationFixture(prefix);
  configure?.(f);
  // Switching an owning runtime does not make XF200 screen fields valid there.
  if (['XF000', 'XF390'].includes(f.child.type)) f.child.fields = [];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-continue-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.seed.id, 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '9', NRNUMDIGIT: '1', TXPREFIX: 'N', FGWITHCD: 'F' },
  });
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)) + ' ORDER BY ID',
          )
          .all(),
        log: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.log.id)) + ' ORDER BY ID',
          )
          .all(),
        numbers: db
          .prepare('SELECT NRCURRENT FROM ' + quote(physicalTable(db, f.document.id, f.numbers.id)))
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const start = (functionId = f.root.id, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...f, store, id, start, reply, snapshot, source: f.table.id + '.' };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

for (const api of ['direct', 'instance', 'session'] as const)
  for (const edit of ['remove', 'replace'] as const)
    test(`RV-05 XF200 INSERT via ${api} preserves AC ${edit} of the published key`, async () => {
      const f = setup('ACKey', (m) => {
        m.form.attributes.FunctionAfterInsert = m.child.id;
        m.table.scripts.find((rule) => rule.event === 'AC')!.text += `
          if(instance.returnMap.get('ID')!=='N9') throw Error('missing generated key in AC');
          const alias=instance.parmMap.get('ALIAS');
          ${edit === 'remove' ? "instance.returnMap.remove('ID');" : "instance.returnMap.put('ID',alias);"}
          instance.returnMap.put('AC_ALIAS',alias);
          instance.returnMap.put('RETURN_CODE','31');`;
        m.root.scripts[0]!.text = `
          const p=instance.parmMap, alias={tag:'AC replacement'};p.put('ALIAS',alias);
          ${api === 'session' ? `instance.returnMap=session.executeFunction('${m.form.id}',p);` : `instance.callFunction('${m.form.id}');`}
          const r=instance.returnMap;
          if(r.get('RETURN_CODE')!=='10'||r.get('AC_ALIAS')!==alias||${edit === 'remove' ? "r.containsKey('ID')" : "r.get('ID')!==alias"}) throw Error('wrong AC return graph');`;
      });
      try {
        const before = f.snapshot();
        const waiting = await f.start(api === 'direct' ? f.form.id : f.root.id, {
          ALIAS: { tag: 'AC replacement' },
        });
        const input = { action: 'save', values: { [f.source + 'LABEL']: 'saved' } } as const;
        const successor = await f.reply(waiting, input);
        expect(record(successor).values[f.source + 'ID']).toBe('N9');
        expect(successor.commits).toBe(1);
        expect(await f.reply(waiting, input)).toEqual(successor);
        const saved = f.snapshot();
        expect(saved.rows.map((row) => String(row.ID).trim())).toEqual(['N9']);
        expect(saved.log.map((row) => row.ID)).toEqual(['N9']);
        expect(saved.history.slice(before.history.length)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ function_id: f.form.id, operation: 'create' }),
          ]),
        );
        const done = await f.reply(successor, { cancel: true });
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({
          RETURN_CODE: '10',
          AC_ALIAS: { tag: 'AC replacement' },
        });
        if (edit === 'remove') expect(done.result).not.toHaveProperty('ID');
        else expect(done.result?.ID).toEqual({ tag: 'AC replacement' });
        expect(f.snapshot()).toEqual(saved);
      } finally {
        await f.store.closeExecutions();
      }
    });

test.each(['direct', 'instance', 'session'] as const)(
  'XF200 INSERT via %s sends the post-AC field key only to FunctionAfterInsert',
  async (api) => {
    const f = setup('SuccessorKey', (m) => {
      m.form.attributes.KeyFields = 'LABEL';
      m.form.attributes.FunctionAfterInsert = m.child.id;
      m.table.scripts.find((rule) => rule.event === 'AC')!.text += `
        if(instance.returnMap.get('LABEL')!=='A') throw Error('wrong pre-AC return key');
        ${m.table.id}_LABEL.setValue(' B '); // Explicit VARCHAR uses XFTextArea.
        instance.returnMap.put('LABEL','map value');`;
      m.root.scripts[0]!.text =
        api === 'session'
          ? `instance.returnMap=session.executeFunction('${m.form.id}',instance.parmMap);`
          : `instance.callFunction('${m.form.id}');`;
      Object.assign(m.child, {
        type: 'XF000',
        fields: [],
        scripts: [
          {
            ...m.root.scripts[0]!,
            id: 'successor',
            text: `
          instance.setProcessLog('successor LABEL='+instance.parmMap.get('LABEL'));
          if(instance.parmMap.containsKey('ID')) throw Error('unexpected physical key');
          instance.returnMap.put('LABEL','successor result');`,
          },
        ],
      });
    });
    try {
      const waiting = await f.start(api === 'direct' ? f.form.id : f.root.id);
      const input = { action: 'save', values: { [f.source + 'LABEL']: 'A' } } as const;
      const done = await f.reply(waiting, input);
      expect(done.status, done.error).toBe('completed');
      expect(done.commits).toBe(1);
      const saved = f.snapshot();
      expect(saved.rows.map((row) => [String(row.ID).trim(), row.LABEL])).toEqual([['N9', 'A']]);
      expect(done.result).toMatchObject({ RETURN_CODE: '10', LABEL: 'map value' });
      expect(done.result).not.toHaveProperty('ID');
      expect(done.logs).toContain('successor LABEL= B ');
      expect(done.logs.join('\n')).not.toContain('unexpected physical key');
      expect(await f.reply(waiting, input)).toEqual(done);
      expect(f.snapshot()).toEqual(saved);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['direct', 'instance', 'session'] as const)(
  'RV-13 %s successor receives component text, not the row or return Map',
  async (api) => {
    const fields = [
      {
        id: 'HIDDEN_TEXT',
        type: 'VARCHAR',
        initial: 'A',
        set: '\t B \u00a0 ',
        expected: 'B \u00a0',
      },
      { id: 'COUNT_KEY', type: 'INTEGER', initial: '5', set: ' 0012 ', expected: '12' },
      {
        id: 'INT_ZIP',
        type: 'INTEGER',
        options: 'ZIPNO',
        initial: '7654321',
        set: '1234567',
        expected: '123-4567',
      },
      {
        id: 'INT_MASK',
        type: 'INTEGER',
        size: 4,
        options: 'NO_EDIT',
        initial: '8',
        set: '12',
        expected: '0012',
      },
      { id: 'RATE', type: 'DECIMAL', scale: 2, initial: '1.00', set: '1.125', expected: '1.12' },
      {
        id: 'DAY_KEY',
        type: 'DATE',
        initial: '2026-01-01',
        set: '20260202',
        expected: '2026-02-02',
      },
      { id: 'TIME_KEY', type: 'TIME', initial: '09:00:00', set: '10:30:00', expected: '10:30:00' },
      {
        id: 'STAMP',
        type: 'TIMESTAMP',
        initial: '2026-01-01 09:00:00',
        set: '2026-02-02 10:30:00',
        expected: '2026/02/02 10:30:00',
      },
      {
        id: 'CHOICE_KEY',
        type: 'CHAR',
        options: 'VALUES(A;B)',
        initial: 'A',
        set: ' B ',
        expected: 'B',
      },
      {
        id: 'CHECK_KEY',
        type: 'CHAR',
        options: 'BOOLEAN(Y;N)',
        initial: 'Y',
        set: 'N',
        expected: 'N',
      },
      {
        id: 'YM',
        type: 'CHAR',
        options: 'YMONTH',
        initial: '202601',
        set: ' 202602 ',
        expected: '202602',
      },
      { id: 'SEQ', type: 'INTEGER', options: 'MSEQ', initial: '1', set: '02', expected: '2' },
    ];
    const f = setup('ComponentKey', (m) => {
      const defs = fields.map(({ id, type, scale, options, size }) => ({
        ...newField(id, id),
        type,
        scale: scale ?? 0,
        size: size ?? (id === 'YM' ? 6 : type === 'CHAR' ? 1 : 100),
        attributes: { TypeOptions: options ?? '' },
      }));
      m.table.fields.push(...defs);
      m.form.fields.push(
        ...defs.slice(1).map(({ id }) => ({
          source: m.table.id + '.' + id,
          caption: id,
          options: '',
          visible: true,
        })),
      );
      m.form.attributes.KeyFields = fields.map(({ id }) => id).join(';');
      m.form.attributes.FunctionAfterInsert = m.child.id;
      m.table.scripts.find((rule) => rule.event === 'BC')!.text += fields
        .map(({ id, initial }) => `${m.table.id}_${id}.setValue(${JSON.stringify(initial)});`)
        .join('\n');
      m.table.scripts.find((rule) => rule.event === 'AC')!.text += fields
        .map(
          ({ id, set }) =>
            `${m.table.id}_${id}.setValue(${JSON.stringify(set)});instance.returnMap.put('${id}','map ${id}');`,
        )
        .join('\n');
      m.root.scripts[0]!.text =
        api === 'session'
          ? `instance.returnMap=session.executeFunction('${m.form.id}',instance.parmMap);`
          : `instance.callFunction('${m.form.id}');`;
      Object.assign(m.child, {
        type: 'XF000',
        fields: [],
        scripts: [
          {
            ...m.root.scripts[0]!,
            text: fields
              .map(
                ({ id }) =>
                  `instance.setProcessLog(JSON.stringify(['${id}',instance.parmMap.get('${id}')]));`,
              )
              .join('\n'),
          },
        ],
      });
    });
    try {
      const waiting = await f.start(api === 'direct' ? f.form.id : f.root.id);
      const done = await f.reply(waiting, {
        action: 'save',
        values: { [f.source + 'LABEL']: 'row' },
      });
      expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
      expect(done.commits).toBe(1);
      const saved = f.snapshot().rows;
      expect(saved).toHaveLength(1);
      for (const field of fields) {
        expect(done.result?.[field.id]).toBe('map ' + field.id);
        expect(done.logs).toContain(JSON.stringify([field.id, field.expected]));
        expect(saved[0]?.[field.id]).not.toBe('map ' + field.id);
      }
      expect(saved[0]).toMatchObject({
        HIDDEN_TEXT: 'A',
        COUNT_KEY: 5,
        INT_ZIP: 7654321,
        INT_MASK: 8,
        DAY_KEY: '2026-01-01',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([
  ['DATE', '', '2026-01-01', '2026-02-30', 'unsupported calendar date'],
  ['BIGINT', 'NO_EDIT', '5', '2147483648', 'XFTextField integer mask exceeds Java int range'],
])(
  'successor %s conversion refusal is terminal before the automatic SAVE checkpoint',
  async (type, options, inputKey, assigned, error) => {
    const f = setup('RefusedKey', (m) => {
      // Independently durable numbering is not part of the XF200 SAVE checkpoint.
      m.table.fields.find((field) => field.id === 'ID')!.attributes = {};
      m.table.fields.push({
        ...newField('DAY_KEY', 'Successor key'),
        type,
        attributes: { TypeOptions: options },
      });
      m.form.fields.push({
        source: m.table.id + '.DAY_KEY',
        caption: 'Successor key',
        options: '',
        visible: true,
      });
      m.form.attributes.KeyFields = 'DAY_KEY';
      m.form.attributes.FunctionAfterInsert = m.child.id;
      m.table.scripts.find((rule) => rule.event === 'AC')!.text +=
        `${m.table.id}_DAY_KEY.setValue(${JSON.stringify(assigned)});`;
      m.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','earlier');op.execute();instance.commit();
      try {instance.callFunction('${m.form.id}');} catch(e) {instance.commit();}
    `;
    });
    try {
      const waiting = await f.start();
      const checkpoint = f.snapshot();
      expect(checkpoint.log.map((row) => row.ID)).toEqual(['earlier']);
      const input = {
        action: 'save',
        values: {
          [f.source + 'ID']: 'A',
          [f.source + 'DAY_KEY']: inputKey,
          [f.source + 'LABEL']: 'row',
        },
      } as const;
      const failed = await f.reply(waiting, input);
      expect(failed.status, failed.error).toBe('failed');
      expect(failed.error).toContain(error + ' (D16(a))');
      expect(failed.commits).toBe(1);
      expect(failed.result).toBeUndefined();
      expect(f.snapshot()).toEqual(checkpoint);
      expect(await f.reply(waiting, input)).toEqual(failed);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['11', '21'])(
  'ContinueAdd preserves the live ADD/AC code %s through parent-facing cancel',
  async (code) => {
    const f = setup('ContinueCancel', (m) => {
      if (code !== '11')
        m.table.scripts.find((rule) => rule.event === 'AC')!.text +=
          `instance.returnMap.put('RETURN_CODE',${JSON.stringify(code)});`;
      m.root.scripts[0]!.text += `
      if(instance.returnMap.get('RETURN_CODE')!==${JSON.stringify(code)}) throw Error('wrong child cancellation code');`;
    });
    try {
      const before = f.snapshot();
      const waiting = await f.start();
      const choice = await f.reply(waiting, {
        action: 'save',
        values: { [f.source + 'LABEL']: 'first' },
      });
      expect(choice.pending?.dialog.kind).toBe('option');
      expect(choice.commits).toBe(1);
      const saved = f.snapshot();
      expect(saved.rows.map((r) => [String(r.ID).trim(), r.LABEL])).toEqual([['N9', 'first']]);
      expect(saved.history.filter((r) => r.function_id === f.form.id)).toMatchObject([
        { operation: 'create' },
        { operation: 'operator-insert' },
      ]);
      expect(saved.versions.filter((r) => r.table_id === f.table.id)).toMatchObject([
        { record_key: '["N9"]' },
      ]);
      expect(saved.history.length).toBeGreaterThan(before.history.length);
      const next = await f.reply(choice, { choice: 1 });
      expect(record(next).values[f.source + 'ID']).toBeNull();
      const input = { cancel: true, values: { [f.source + 'LABEL']: 'unsaved' } };
      const done = await f.reply(next, input);
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({ RETURN_CODE: code, ID: 'N9' });
      expect(done.commits).toBe(1);
      expect(await f.reply(next, input)).toEqual(done);
      expect(f.snapshot()).toEqual(saved);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('continuous insertion commits before the choice, retains field objects and inputs, and makes replies idempotent', async () => {
  for (const prefix of ['Continued', 'OtherShape']) {
    const f = setup(prefix),
      s = f.source;
    const baseline = f.snapshot();
    let state = await f.start();
    expect(record(state).message).toBe('名称を入力してください。');
    expect(record(state).values[s + 'TRACE']).toBe('1');
    state = await f.reply(state, { action: 'check', values: { [s + 'LABEL']: 'kept' } });
    expect(record(state).values[s + 'TRACE']).toBe('2');
    expect(f.snapshot()).toEqual(baseline);
    const savedInput = state;
    state = await f.reply(state, { action: 'save' });
    expect(state.pending?.dialog.kind).toBe('option');
    expect(state.commits).toBe(1);
    const firstSaved = f.snapshot();
    expect(firstSaved.rows.map((r) => String(r.ID).trim())).toEqual(['N9']);
    expect(firstSaved.log.map((r) => r.ID)).toEqual(['N9', 'PARENT']);
    expect(await f.reply(savedInput, { action: 'save' })).toEqual(state);
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(state);
    const choice = state;
    state = await f.reply(state, { choice: 1 });
    expect(record(state).values).toMatchObject({
      [s + 'LABEL']: 'kept',
      [s + 'ID']: null,
      [s + 'TRACE']: '3',
    });
    expect(await f.reply(choice, { choice: 1 })).toEqual(state);
    expect(() => f.reply(choice, { choice: 0 })).toThrow('同じ入力ID');
    state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'reject' } });
    expect(record(state).message).toContain('登録できません');
    expect(f.snapshot()).toEqual(firstSaved);
    state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'second' } });
    expect(state.commits).toBe(2);
    state = await f.reply(state, { choice: 1 });
    expect(record(state).values[s + 'TRACE']).toBe('5');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '11', ID: 'N1' });
    expect(
      f
        .snapshot()
        .rows.map((r) => r.LABEL)
        .sort(),
    ).toEqual(['kept', 'second']);
    expect(f.snapshot().numbers).toEqual([{ NRCURRENT: 2 }]);
  }
});

test('COPY runs BC against source values before clearing automatic numbers, restores input editability, and cancels with 11', async () => {
  const f = setup('CopyAuto', (m) => {
    m.table.fields.find((field) => field.id === 'LABEL')!.attributes.NoUpdate = 'T';
    m.table.scripts[0]!.text += `${m.table.id}_TRACE.value=${m.table.id}_ID.value;`;
  });
  let state = await f.start();
  state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'source' } });
  state = await f.reply(state, { choice: 0 });
  const baseline = f.snapshot();
  state = await f.start(f.form.id, { ID: 'N9' });
  state = await f.reply(state, { action: 'copy' });
  expect(record(state).values).toMatchObject({
    [f.source + 'ID']: null,
    [f.source + 'LABEL']: 'source',
    [f.source + 'TRACE']: 'N9',
  });
  expect(record(state).controls[f.source + 'LABEL']!.editable).toBe(true);
  expect(record(state).controls[f.source + 'ID']!.editable).toBe(false);
  state = await f.reply(state, { cancel: true });
  expect(state.result?.RETURN_CODE).toBe('11');
  expect(f.snapshot()).toEqual(baseline);
});

for (const type of ['XF000', 'XF100', 'XF110', 'XF200', 'XF300'])
  test(
    'post-insert common dispatch supports ' + type + ' and ignores its returned map',
    async () => {
      const f = setup('Dispatch' + type, (m) => {
        m.form.attributes.FunctionAfterInsert = m.child.id;
        Object.assign(m.child, newFunction(m.child.id, m.table, type));
        if (type === 'XF000')
          m.child.scripts = [
            {
              id: 'run',
              name: '',
              event: 'execute',
              phase: '',
              attributes: {},
              text: `
      if(instance.parmMap.get('ID')!=='N9') throw new Error('missing inserted key');
      if(instance.parmMap.containsKey('LABEL') || instance.parmMap.containsKey('INSTANCE_MODE')) throw new Error('not key-only');
      instance.returnMap.put('ID','child-key');instance.returnMap.put('RETURN_CODE','01');
    `,
            },
          ];
      });
      let state = await f.start();
      state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
      if (type !== 'XF000') {
        expect(state.pending?.dialog.kind).toBe(
          type === 'XF100'
            ? 'selection'
            : type === 'XF110'
              ? 'batch'
              : type === 'XF300'
                ? 'header'
                : 'record',
        );
        if (type === 'XF200') expect(record(state).values[f.source + 'LABEL']).toBe('saved');
        if (type === 'XF300')
          expect((state.pending!.dialog as { header: { key: unknown } }).header.key).toEqual({
            ID: 'N9',
          });
        state = await f.reply(state, { cancel: true });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
      expect(f.snapshot().rows.map((row) => row.LABEL)).toEqual(['saved']);
    },
  );

for (const type of ['XF390'])
  test(
    'malformed post-insert report ' + type + ' diagnoses blocks and preserves the committed parent',
    async () => {
      const f = setup('Unavailable' + type, (m) => {
        m.form.attributes.FunctionAfterInsert = m.child.id;
        m.child.type = type;
      });
      let state = await f.start();
      state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
      expect(state.pending?.dialog.title).toBe('登録後の処理');
      // Setup is caught inside XF390.execute (:147–153,188–201), so its
      // native99 and separate diagnostic must not erase the committed insertion.
      expect(state.pending?.dialog.message).toContain('表ブロックは1〜10');
      expect(state.pending?.dialog.message.split('表ブロックは1〜10')).toHaveLength(2);
      state = await f.reply(state, { choice: 0 });
      expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
      expect(f.snapshot().rows.map((row) => row.LABEL)).toEqual(['saved']);
    },
  );

test('malformed post-insert XF310 reports its aggregate definition error and preserves the already committed parent', async () => {
  const f = setup('MalformedPostInsertAggregate', (m) => {
    m.form.attributes.FunctionAfterInsert = m.child.id;
    m.child.type = 'XF310';
  });
  let state = await f.start();
  state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
  expect(state.pending?.dialog.title).toBe('登録後の処理');
  expect(state.pending?.dialog.message).toContain('1つの明細定義');
  state = await f.reply(state, { choice: 0 });
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
  expect(f.snapshot().rows.map((row) => row.LABEL)).toEqual(['saved']);
});

test('closing the continue choice returns insertion success; stopping the whole run preserves committed insertion', async () => {
  for (const exit of ['choice', 'dismiss', 'stop']) {
    const f = setup('Exit' + exit);
    let state = await f.start();
    state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
    const saved = f.snapshot();
    state =
      exit === 'stop'
        ? await f.store.cancelExecution(f.id, state.id, 'owner')
        : await f.reply(state, exit === 'dismiss' ? { cancel: true } : { choice: 0 });
    expect(state.status, state.error).toBe(exit === 'stop' ? 'cancelled' : 'completed');
    if (exit !== 'stop') expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
    expect(state.commits).toBe(1);
    expect(f.snapshot()).toEqual(saved);
  }
});

test('continuous addition preserves a manually entered key and detects duplicates before another commit', async () => {
  const f = setup('Manual', (m) => {
    m.table.fields[0]!.attributes = {};
  });
  let state = await f.start();
  state = await f.reply(state, {
    action: 'save',
    values: {
      [f.source + 'ID']: 'first',
      [f.source + 'LABEL']: 'kept',
    },
  });
  state = await f.reply(state, { choice: 1 });
  expect(record(state).values[f.source + 'ID']).toBe('first');
  const saved = f.snapshot();
  state = await f.reply(state, { action: 'save' });
  expect(record(state).message).toBeTruthy();
  expect(state.commits).toBe(1);
  expect(f.snapshot()).toEqual(saved);
  state = await f.reply(state, { action: 'save', values: { [f.source + 'ID']: 'second' } });
  state = await f.reply(state, { choice: 0 });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'second' });
  expect(state.commits).toBe(2);
  expect(f.snapshot().rows).toHaveLength(2);
});

test('FunctionAfterInsert takes priority over ContinueAdd, receives saved keys, and child cancellation returns parent success', async () => {
  const f = setup('Child', (m) => {
    m.form.attributes.FunctionAfterInsert = m.child.id;
  });
  let state = await f.start();
  state = await f.reply(state, {
    action: 'save',
    values: { [f.source + 'LABEL']: 'parent saved' },
  });
  expect(record(state).functionId).toBe(f.child.id);
  expect(record(state).mode).toBe('DISPLAY');
  expect(record(state).values[f.source + 'LABEL']).toBe('parent saved');
  expect(state.commits).toBe(1);
  const saved = f.snapshot();
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ID: 'N9' });
  expect(f.snapshot()).toEqual(saved);
});

test.each(['instance', 'session'])(
  'XF200 INSERT via %s exposes only explicit function KeyFields to AC, the caller and the successor',
  async (api) => {
    const f = setup('AlternateKey', (m) => {
      m.form.attributes.KeyFields = 'LABEL';
      m.form.attributes.FunctionAfterInsert = m.child.id;
      m.table.scripts.find((rule) => rule.event === 'AC')!.text += `
        if(instance.returnMap.get('LABEL')!=='saved'||instance.returnMap.containsKey('ID')) throw Error('wrong AC return keys');
        instance.returnMap.put('AC_KEYS_OK',true);`;
      m.root.scripts[0]!.text = `
        ${api === 'instance' ? `instance.callFunction('${m.form.id}');` : `instance.returnMap=session.executeFunction('${m.form.id}',instance.parmMap);`}
        if(instance.returnMap.get('LABEL')!=='saved'||instance.returnMap.containsKey('ID')) throw Error('wrong caller return keys');`;
      m.child.type = 'XF000';
      m.child.scripts = [
        {
          ...m.root.scripts[0]!,
          id: 'successor',
          text: `
        if(instance.parmMap.get('LABEL')!=='saved'||instance.parmMap.containsKey('ID')) throw Error('wrong key arguments');
        instance.setProcessLog('successor keys OK');
        instance.returnMap.put('RETURN_CODE','00');`,
        },
      ];
    });
    try {
      const state = await f.reply(await f.start(), {
        action: 'save',
        values: { [f.source + 'LABEL']: 'saved' },
      });
      expect(state.status, state.error).toBe('completed');
      expect(state.result).toMatchObject({ RETURN_CODE: '10', LABEL: 'saved', AC_KEYS_OK: true });
      expect(state.result).not.toHaveProperty('ID');
      expect(state.logs).toContain('successor keys OK');
      const saved = f.snapshot();
      expect(saved.rows.map((r) => [String(r.ID).trim(), r.LABEL])).toEqual([['N9', 'saved']]);
      expect(saved.versions.filter((r) => r.table_id === f.table.id)).toMatchObject([
        { record_key: '["N9"]' },
      ]);
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('a failing post-insert child loses only pending work and reports the committed parent before returning', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-record-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf200InsertActions).toEqual(original.pinned.xf200InsertActions);
  for (const failure of ['throw', 'code', 'after-commit', 'missing']) {
    const f = setup('Failed', (m) => {
      m.form.attributes.FunctionAfterInsert = failure === 'missing' ? 'Absent' : m.child.id;
      m.child.type = 'XF000';
      m.child.scripts = [
        {
          id: 'run',
          name: 'run',
          event: 'execute',
          phase: '',
          attributes: {},
          text: `
        if(instance.parmMap.get('ID')!=='N9') throw new Error('key missing');
        var op=instance.createTableOperator('Insert','${m.log.id}');op.addValue('ID','CHILD');op.execute();
        ${failure === 'after-commit' ? "instance.commit();op=instance.createTableOperator('Insert','" + m.log.id + "');op.addValue('ID','PENDING');op.execute();" : ''}
        ${failure === 'code' ? "instance.returnMap.put('RETURN_CODE','99');" : "throw new Error('child failed');"}
      `,
        },
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'save', values: { [f.source + 'LABEL']: 'saved' } });
    if (failure === 'code') expect(state.pending).toBeUndefined();
    else {
      expect(state.pending?.dialog.title).toBe('登録後の処理');
      expect(state.pending?.dialog.message).toContain('登録は完了');
      state = await f.reply(state, { choice: 0 });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe(
      original.binary.xf200InsertActions.find(
        (v: { case: string }) => v.case === 'after-failure-code',
      ).returnMap.RETURN_CODE,
    );
    expect(state.commits).toBe(failure === 'after-commit' ? 2 : 1);
    expect(f.snapshot().rows.map((r) => r.LABEL)).toEqual(['saved']);
    expect(f.snapshot().log.map((r) => r.ID)).toEqual(
      failure === 'after-commit' ? ['CHILD', 'N9', 'PARENT'] : ['N9', 'PARENT'],
    );
  }
});
