import { expect, test } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  headerRestrictions,
  headerButtons,
  headerCallTarget,
  executeQuerySchema,
  type ExecuteQuery,
  type ExecutionState,
  type ExecutionReply,
} from '@xtea/model';
import { headerExecutionFixture, headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';

function setup(
  change?: (model: ReturnType<typeof headerExecutionFixture>) => void,
  prefix = 'HeaderTest',
) {
  const model = headerExecutionFixture(prefix);
  change?.(model);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const start = (parameters: Record<string, unknown> = {}, functionId = model.header.id) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 2026, CODE: 'A', ...parameters },
      },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery },
  ) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
        query: input.query ? executeQuerySchema.parse(input.query) : undefined,
      },
      'owner',
    );
  const snapshot = () => store.applicationList(id, prefix + '_LIST', {}, 'owner').records;
  return { ...model, store, id, start, reply, snapshot };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header') throw new Error('Expected header');
  return state.pending.dialog;
}
test.each([false, true])(
  '99 close never commits pending read-rule writes (EXIT=%s)',
  async (exit) => {
    const f = setup((m) =>
      m.header.scripts.push(
        headerRule(`
    var op=instance.createTableOperator('UPDATE','${m.table.id}');
    op.addValue('TITLE','pending'); op.addKeyValue('TENANT',2026); op.addKeyValue('CODE','A'); op.execute();
    instance.returnMap.put('RETURN_CODE','99');
  `),
      ),
    );
    const before = f.snapshot();
    const state = await f.start();
    dialog(state);
    const done = await f.reply(
      state,
      exit ? { action: 'headerButton', source: '3' } : { cancel: true },
    );
    expect(done.status).toBe('failed');
    expect(done.commits).toBe(0);
    expect(f.snapshot()).toEqual(before);
  },
);

test('tab consumption and numbered slots match the 45 original control cases', () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-header-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf300Controls).toEqual(original.pinned.xf300Controls);
  const m = headerExecutionFixture();
  m.header.details.push({ ...structuredClone(m.header.details[0]!), id: 'third' });
  for (const detail of m.header.details)
    detail.buttons = [
      { action: 'EXIT', caption: 'Exit', number: '10', position: 6 },
      { action: 'HEADER', caption: 'Header', number: '2', position: 4 },
      { action: 'ADD', caption: 'Add', number: '3', position: 1 },
      { action: 'CALL(CHILD)', caption: 'Other', number: '8', position: 3 },
    ];
  for (const row of original.binary.xf300Controls) {
    const parameters = {
      KEEP: 'context',
      FOCUS_TAB: 2,
      ...(row.disabledTabs == null ? {} : { DISABLED_TAB_LIST: row.disabledTabs }),
      ...(row.disabledButtons == null ? {} : { DISABLED_BUTTON_LIST: row.disabledButtons }),
    };
    if (row.error) {
      expect(() => headerRestrictions(m.header, parameters)).toThrow();
      continue;
    }
    const first = headerRestrictions(m.header, parameters);
    for (const [index, expected] of row.afterFirstRead.entries()) {
      expect(first.tabs.map((tab) => tab.enabled)).toEqual(expected.tabs);
      expect(first.parameters).toEqual(expected.parameters);
      const buttons = headerButtons(
        m.document,
        m.header,
        m.header.details[index]!.id,
        first.disabledButtons,
      );
      expect(buttons.map(({ action, enabled }) => ({ action, enabled }))).toEqual(
        expected.buttons.map(({ action, enabled }: { action: string; enabled: boolean }) => ({
          action,
          enabled,
        })),
      );
    }
    const second = headerRestrictions(m.header, first.parameters);
    expect(second.tabs.map((tab) => tab.enabled)).toEqual(row.afterSecondRead.tabs);
    expect(second.disabledButtons.size).toBe(0);
  }
  expect(
    headerCallTarget('CHILD,EXTRA:yes;EMPTY:;BAD:a:b;;', { INSTANCE_MODE: 'INQ' }, true),
  ).toEqual({ functionId: 'CHILD', parameters: { EXTRA: 'yes' } });
});

test.each(['HeaderTest', 'UnrelatedIds'])(
  'retains tab/search, rejects forged and stale replies, and shares the parent transaction: %s',
  async (prefix) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
      var op=instance.createTableOperator('UPDATE','${m.table.id}');
      op.addValue('TITLE','parent pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      instance.parmMap.put('DISABLED_BUTTON_LIST','3');
      instance.returnMap.putAll(instance.callFunction('${m.header.id}'));
    `,
          'execute',
        ),
      ];
    }, prefix);
    let state = await f.start({}, f.root.id);
    expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('parent pending');
    expect(() => f.reply(state, { action: 'headerButton', source: '1' })).toThrow(
      '実行できない操作',
    );
    expect(() => f.reply(state, { action: 'headerTab', source: 'forged' })).toThrow(
      '選択できません',
    );
    const old = state;
    state = await f.reply(state, { action: 'headerQuery', query: { search: 'memo', offset: 50 } });
    expect(dialog(state).query.search).toBe('memo');
    expect(() => f.reply(old, { cancel: true })).toThrow('異なる');
    state = await f.reply(state, { action: 'headerTab', source: 'notes' });
    expect(dialog(state).tab).toBe('notes');
    state = await f.reply(state, { action: 'headerTab', source: 'tasks' });
    expect(dialog(state).query).toMatchObject({ search: 'memo', offset: 50 });
    state = await f.reply(state, { action: 'headerButton', source: '0' });
    expect(state.pending?.dialog.kind).toBe('record');
    state = await f.reply(state, { action: 'edit' });
    state = await f.reply(state, {
      action: 'save',
      values: { [f.table.id + '.TITLE']: 'child saved' },
    });
    expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('child saved');
    expect(state.commits).toBe(1);
    expect(dialog(state).query.search).toBe('memo');
    const beforeClose = state;
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(await f.reply(beforeClose, { cancel: true })).toEqual(done);
    expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe('child saved');
  },
);

test.each(['HEADER', 'ADD', 'CALL'])(
  'child codes, map isolation and reread timing: %s',
  async (action) => {
    for (const code of ['00', '10', '20', '30', '99']) {
      const f = setup((m) => {
        m.header.attributes.HeaderFunction = m.child.id;
        m.header.scripts.push(
          headerRule(
            `instance.returnMap.put('READS', (instance.getVariant('reads') || 0) + 1); instance.setVariant('reads', instance.returnMap.get('READS'));`,
          ),
        );
        m.header.details[0]!.scripts.push(
          headerRule(
            "instance.returnMap.put('SHARED',instance.parmMap.get('CHILD_CHANGED') || 'absent');",
            'BR',
          ),
        );
      });
      let state = await f.start({ CHILD_CODE: code, INSTANCE_MODE: 'INQ' });
      const source = action === 'HEADER' ? '0' : action === 'ADD' ? '1' : '2';
      state = await f.reply(state, { action: 'headerButton', source });
      if (code === '30' && action !== 'ADD') {
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe('30');
      } else {
        dialog(state);
        state = await f.reply(state, { action: 'headerQuery', query: {} });
        state = await f.reply(state, { cancel: true });
        expect(state.status, state.error).toBe('completed');
        const reread =
          (action === 'HEADER' && code === '20') ||
          (action === 'CALL' && ['10', '20'].includes(code));
        expect(state.result?.READS).toBe(reread ? 2 : 1);
        expect(state.result?.RETURN_CODE).toBe(
          reread || (action === 'ADD' && code === '10') ? code : '00',
        );
        expect(state.result?.SHARED).toBe(action === 'ADD' ? 'yes' : 'absent');
      }
    }
  },
);

test.each([false, true])(
  'child exceptions preserve the parent and only roll back uncommitted child work (commit=%s)',
  async (committed) => {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `
      var op=instance.createTableOperator('UPDATE','${m.table.id}');op.addValue('TITLE','durable');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      ${committed ? 'instance.commit();' : ''}
      op.addValue('TITLE','discarded');op.execute();throw new Error('child failed');
    `,
          'execute',
        ),
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'headerButton', source: '2' });
    expect(dialog(state).message).toContain('child failed');
    expect(state.commits).toBe(committed ? 1 : 0);
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe(committed ? 'durable' : 'before');
  },
);

test('header and detail rules suspend through input and child calls, retaining one VM across queries', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      headerRule(`
      var input=session.getInputDialog();var field=input.addField('名前','KANJI');field.setValue('before');input.request('見出しの入力');
      instance.setVariant('answer',field.getValue());
      instance.callFunction('${m.child.id}');
      ${m.table.id}_TITLE.value=instance.getVariant('answer');
    `),
    );
    m.header.details[0]!.scripts.push(
      headerRule(
        `
      var count=(instance.getVariant('queries') || 0) + 1;instance.setVariant('queries',count);
      session.getInputDialog().request('明細検索 ' + count);
      instance.returnMap.put('READ_COUNT', count);
    `,
        'BR',
      ),
    );
  });
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('見出しの入力');
  state = await f.reply(state, { values: { [state.pending!.dialog.fields[0]!.key]: 'typed' } });
  expect(state.pending?.dialog.title).toBe('明細検索 1');
  state = await f.reply(state, {});
  expect(dialog(state).header.values[f.table.id + '.TITLE']).toBe('typed');
  state = await f.reply(state, { action: 'headerQuery', query: { search: 'different' } });
  expect(state.pending?.dialog.title).toBe('明細検索 2');
  state = await f.reply(state, {});
  expect(dialog(state).query.search).toBe('different');
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.READ_COUNT).toBe(2);
});

test('a failing detail rule aborts the frame and rolls back writes instead of reusing a partially mutated VM', async () => {
  const f = setup((m) =>
    m.header.details[0]!.scripts.push(
      headerRule(
        `
    if(instance.getVariant('read')) {
      var op=instance.createTableOperator('UPDATE','${m.table.id}');op.addValue('TITLE','bad');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();throw new Error('query failed');
    } instance.setVariant('read',true);
  `,
        'BR',
      ),
    ),
  );
  const before = f.snapshot();
  let state = await f.start();
  dialog(state);
  state = await f.reply(state, { action: 'headerQuery', query: {} });
  expect(state.status).toBe('failed');
  expect(state.error).toContain('query failed');
  expect(f.snapshot()).toEqual(before);
  state = await f.start();
  dialog(state);
  await f.reply(state, { cancel: true });
});

test('qualified composite keys, initial message, all tabs disabled and initial listing limits are explicit', async () => {
  const f = setup();
  let state = await f.start({
    TENANT: null,
    CODE: null,
    [f.table.id + '.TENANT']: 2026,
    [f.table.id + '.CODE']: 'A',
    INITIAL_MESSAGE: 'hello',
    DISABLED_TAB_LIST: '0,1',
  });
  expect(dialog(state)).toMatchObject({ tab: '', message: 'hello', buttons: [] });
  expect(() => f.reply(state, { action: 'headerQuery', query: {} })).toThrow('選択できません');
  state = await f.reply(state, { cancel: true });
  expect(state.status).toBe('completed');
  const missing = await f.start({ CODE: null });
  expect(missing.error).toContain('見出しキー');
  const limited = setup((m) => {
    m.header.details[0]!.attributes.InitialReadCount = '10';
  });
  expect((await limited.start()).error).toContain('InitialReadCount');
  const deferred = setup((m) => {
    m.header.details[0]!.filters = [
      { source: m.rows.id + '.LABEL', caption: '作業', options: 'SCAN', visible: true },
    ];
  });
  state = await deferred.start();
  expect(dialog(state).page).toBeUndefined();
  state = await deferred.reply(state, { action: 'headerQuery', query: {} });
  expect(dialog(state).page?.records).toEqual([]);
  await deferred.reply(state, { cancel: true });
});

test('a retained XF200 rule opens XF300 and resumes with its own field object and old value', async () => {
  const f = setup((m) =>
    m.edit.scripts.push(
      headerRule(
        `
    if(!instance.getVariant('opened')) {
      instance.setVariant('opened',true); var held=${m.table.id}_TITLE;
      instance.callFunction('${m.header.id}');
      if(held!==${m.table.id}_TITLE || held.oldValue!=='before') throw new Error('parent field lost');
    }
  `,
        'BU',
        'BR()',
      ),
    ),
  );
  let state = await f.start({}, f.edit.id);
  state = await f.reply(state, { action: 'edit' });
  dialog(state);
  state = await f.reply(state, { cancel: true });
  expect(state.pending?.dialog.kind).toBe('record');
  state = await f.reply(state, { action: 'save', values: { [f.table.id + '.TITLE']: 'resumed' } });
  expect(state.status, state.error).toBe('completed');
  expect(f.snapshot()[0]!.values[f.table.id + '.TITLE']).toBe('resumed');
});

test('physical detail rows keep header bindings and old values across an AR input wait', async () => {
  const f = setup((m) =>
    m.header.details[0]!.scripts.push(
      headerRule(`
    var held=${m.rows.id}_LABEL;
    session.getInputDialog().request('明細行を確認');
    if(held!==${m.rows.id}_LABEL || held.oldValue!=='task' || ${m.table.id}_TITLE.value!=='before') throw new Error('detail scope lost');
    held.value=held.value+' checked';
  `),
    ),
  );
  f.store.writeApplicationRecord(f.id, f.document.id + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task' },
  });
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('明細行を確認');
  state = await f.reply(state, {});
  expect(dialog(state).page?.records[0]?.values[f.rows.id + '.LABEL']).toBe('task checked');
  await f.reply(state, { cancel: true });
});

test.each(['self', 'MENU', 'ancestor'])(
  'child RETURN_TO routing follows original XF300 close semantics: %s',
  async (target) => {
    const f = setup((m) => {
      m.child.scripts = [
        headerRule(
          `instance.returnMap.put('RETURN_TO','${target === 'self' ? m.header.id : target}');`,
          'execute',
        ),
      ];
    });
    let state = await f.start();
    state = await f.reply(state, { action: 'headerButton', source: '2' });
    if (target === 'self') {
      dialog(state);
      state = await f.reply(state, { cancel: true });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_TO).toBe(target === 'MENU' ? 'MENU' : undefined);
  },
);

test('ADD shares insertion/removal in parmMap while HEADER and CALL isolate them, as observed in the original', async () => {
  const original = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-header-execution-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(original.binary.xf300Actions).toEqual(original.pinned.xf300Actions);
  for (const row of original.binary.xf300Actions.filter(
    (row: { mutateParameters?: boolean }) => row.mutateParameters,
  )) {
    const f = setup((m) => {
      m.header.attributes.HeaderFunction = m.child.id;
      m.child.scripts = [
        headerRule(
          "instance.parmMap.put('CHILD_CHANGED','yes');instance.parmMap.remove('REMOVE_ME');",
          'execute',
        ),
      ];
      m.header.details[0]!.scripts.push(
        headerRule("instance.returnMap.put('PARAMETERS',JSON.stringify(instance.parmMap));", 'BR'),
      );
    });
    let state = await f.start({ REMOVE_ME: 'present' });
    state = await f.reply(state, {
      action: 'headerButton',
      source: row.action === 'ADD' ? '1' : row.action === 'HEADER' ? '0' : '2',
    });
    state = await f.reply(state, { action: 'headerQuery', query: {} });
    state = await f.reply(state, { cancel: true });
    const parameters = JSON.parse(String(state.result?.PARAMETERS));
    expect(parameters.CHILD_CHANGED).toBe(row.state.parameters.CHILD_CHANGED);
    expect(parameters.REMOVE_ME).toBe(row.state.parameters.REMOVE_ME);
    expect(state.result?.REMOVE_ME).toBe(row.state.returned.REMOVE_ME);
  }
});
