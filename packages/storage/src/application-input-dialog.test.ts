import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  inputDialogFixture,
  inputDialogDecimalFallbackFixture,
} from '../../../tests/fixtures/input-dialog';
import { recordRuleCallFixture } from '../../../tests/fixtures/record-rule-call';
import { nativeInputValues } from '../../../tests/fixtures/o09-interactive';
import interactiveReference from '../../../docs/inventory/driver-interactive-1113a-reference.json';
import { ProjectStore } from './index';

function setup(prefix = 'InputAPI', script?: string) {
  const f = inputDialogFixture(prefix);
  if (script) f.root.scripts[0]!.text = script;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-input-dialog-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = () =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { store, id, start, reply };
}

test('chooser overloads retain title/filter/current value without treating names as browser-local paths', async () => {
  const f = setup(
    'ChooserOverloads',
    `
    var d=session.getInputDialog();
    var a=d.addField('File default','ALPHA'); a.setSize(100); a.setValue('/configured/folder'); a.setFileChooser('Open','txt;csv');
    var b=d.addField('File explicit','ALPHA'); b.setFileChooser('Other','', '/explicit/folder');
    var c=d.addField('Directory default','ALPHA'); c.setSize(100); c.setValue('/current/folder'); c.setDirectoryChooser('Folder');
    var e=d.addField('Directory explicit','ALPHA'); e.setDirectoryChooser('Other folder','/explicit/directory');
    var n=d.addField('Number','NUMERIC'); n.setFileChooser('ignored','txt'); n.setDirectoryChooser('ignored');
    d.request('Configuration');
  `,
  );
  try {
    const state = await f.start();
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.fields.map((field) => field.chooser)).toEqual([
      { kind: 'file', title: 'Open', extensions: 'txt;csv', currentFolder: '/configured/folder' },
      { kind: 'file', title: 'Other', extensions: '', currentFolder: '/explicit/folder' },
      { kind: 'directory', title: 'Folder', extensions: '', currentFolder: '/current/folder' },
      {
        kind: 'directory',
        title: 'Other folder',
        extensions: '',
        currentFolder: '/explicit/directory',
      },
      undefined,
    ]);
    expect((await f.reply(state, { cancel: true })).status).toBe('completed');
  } finally {
    await f.store.closeExecutions();
  }
});

test('RV-S03-09: retained InputDialog Decimal 6/7/8/9 keeps caller empty fallback and formatted setter zero distinct', async () => {
  const fixture = inputDialogDecimalFallbackFixture('RenamedDecimalFallback');
  const f = setup('RenamedDecimalFallback', fixture.root.scripts[0]!.text);
  const state = await f.start();
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.fields.map(({ decimal, value }) => ({ decimal, value }))).toEqual(
    [6, 7, 8, 9].map((decimal) => ({ decimal, value: '0.' + '0'.repeat(decimal) })),
  );
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  const done = await f.reply(state);
  expect(done.status, done.error).toBe('completed');
  expect(done.result!.RETURN_MESSAGE).toBe('Decimal fallback complete');
});

test.each(['InputAPI', 'Unrelated_Ids_29'])(
  'whole API, defaults and field identities survive requests (%s)',
  async (prefix) => {
    const f = setup(prefix);
    let state = await f.start();
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog).toMatchObject({ kind: 'input', width: 920, messageHeight: 90 });
    const fields = state.pending!.dialog.fields;
    expect(fields[1]).toMatchObject({
      parmID: 'code',
      value: 'abcd',
      size: 4,
      comment: 'Four characters',
    });
    // Native decimal setValue(1.375) reached an inline modal: this initial
    // formatted value is Web-only, not a native post-dialog/default claim.
    expect(fields[3]!.value).toBe('1.38');
    expect(
      fields.map((field) => ({
        type: field.type,
        area: field.area,
        size: field.size,
        decimal: field.decimal ?? 0,
      })),
    ).toEqual(
      interactiveReference.binary.inputFlows[0]!.initial.map((field) => ({
        type: field.type,
        area: field.area,
        size: field.size,
        decimal: field.decimal,
      })),
    );
    expect(fields[12]).toMatchObject({ area: 0, size: 10, value: '' });
    expect(fields[8]!.type).toBe('PASSWORD');
    state = await f.reply(state, {
      values: { '1': '', '3': '', '4': '', '5': null, '6': false, '7': 'edited\nnote' },
    });
    expect(state.pending!.dialog.title, state.error).toBe('Repeat input');
    expect(state.pending!.dialog.fields[3]!.value).toBe('0.00');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    state = await f.reply(state, { cancel: true, values: { '1': 'last', '3': '2.25' } });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      REQUEST: 0,
      SECOND: -1,
      FIRST: { code: '', amount: 0, date: null, candidate: null, flag: false },
      VALUES: {
        code: 'last',
        padded: '0012',
        amount: Math.fround(2.25),
        date: null,
        candidate: null,
        flag: false,
        note: 'edited\nnote',
        password: null,
        hidden: 'trusted',
        locked: 'fixed',
        emptyListError: true,
      },
    });
    // Per-getter observations after the same typed inputs; excludes the
    // ignored ZEROFILL setter and empty-list exception (separate native alarms).
    expect(state.result!.FIRST).toMatchObject(nativeInputValues('afterAccept'));
    expect(state.result!.VALUES).toMatchObject(nativeInputValues('afterCancel'));
    expect(state.commits).toBe(1);
  },
);

test('constraint/type failures do not consume a request; forged/protected cancel writes also fail', async () => {
  const f = setup();
  const state = await f.start();
  for (const values of [
    { '1': 'too long' },
    { '3': '2147483648.999' },
    { '3': {} },
    { '4': '2023-02-29' },
    { '5': 8 },
    { '6': 'false' },
    { '7': null },
    { '9': 'forged' },
    { '10': 'forged' },
    { unknown: 'forged' },
  ]) {
    expect(() => f.reply(state, { values })).toThrow();
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  }
  expect(() => f.reply(state, { cancel: true, values: { '9': 'forged' } })).toThrow('変更できない');
  expect(() => f.reply(state, { cancel: true, values: { '4': '2023-02-29' } })).toThrow('Date');
  const input = { stepId: state.pending!.stepId, cancel: true, values: { '1': 'exit', '3': '' } };
  expect(() => f.store.replyExecution(f.id, state.id, input, 'intruder')).toThrow();
  const completed = await f.reply(state, input);
  expect(completed.status, completed.error).toBe('completed');
  expect(completed.result).toMatchObject({ REQUEST: -1, VALUES: { code: 'exit', amount: 0 } });
  expect(await f.reply(state, input)).toEqual(completed);
  expect(() => f.reply(state, { ...input, values: { '1': 'new' } })).toThrow('異なる');
});

test('candidate index preserves duplicate labels/values and original object identity; forged indexes do not consume a step', async () => {
  const f = setup(
    'DuplicateChoices',
    `
    var d=session.getInputDialog();var list=d.addField('Choice','LISTBOX',0,'choice');
    var first={code:7};var second={code:7};list.addItem('First',first);list.addItem('Second',second);
    d.request('Duplicate choices');
    if(list.getValue()!==second || list.getItem()!=='Second')throw Error('candidate identity/label lost');
    d.request('Duplicate repeat');
    if(list.getValue()!==second || list.getItem()!=='Second')throw Error('repeat candidate identity lost');
    instance.returnMap.put('LABEL',list.getItem());
  `,
  );
  let state = await f.start();
  for (const inputItems of [{ '0': 2 }, { '0': -1 }, { '0': 0.5 }, { missing: 0 }] as Record<
    string,
    number
  >[]) {
    expect(() => f.reply(state, { inputItems })).toThrow();
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  }
  expect(() => f.reply(state, { inputItems: { '0': 1 }, values: { '0': { code: 8 } } })).toThrow(
    '一致',
  );
  state = await f.reply(state, { inputItems: { '0': 1 }, values: { '0': { code: 7 } } });
  expect(state.pending?.dialog.title, state.error).toBe('Duplicate repeat');
  expect(state.pending!.dialog.fields[0]!.itemIndex).toBe(1);
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result!.LABEL).toBe('Second');
});

test('clear resets dimensions/message and field list remains live; every addField overload works', async () => {
  const f = setup(
    'Clear',
    `
    var d=session.getInputDialog();var list=d.getFieldList();
    d.setWidth(900);d.setMessageHeight(200);d.setMessage('discard');d.addField('discard','ALPHA');d.clear();
    if(list.size()!==0)throw Error('clear live list');
    d.addField('Two','ALPHA');d.addField('Three','ALPHA',1);d.addField('Four','ALPHA',-1,'id');
    if(list.size()!==3 || list.get(2).getParmID()!=='id')throw Error('overloads');
    instance.returnMap.put('REQUEST',d.request('Clear defaults'));
  `,
  );
  const state = await f.start();
  expect(state.pending!.dialog).toMatchObject({ width: 300, messageHeight: 55, message: '' });
  expect(state.pending!.dialog.fields.map((field) => field.area)).toEqual([0, 1, -1]);
  expect((await f.reply(state)).status).toBe('completed');
});

test('XF200 table-rule caller retains fields, VM variants and transaction across repeated typed requests', async () => {
  const f = recordRuleCallFixture('InputRules');
  f.form.scripts = [
    f.script(
      'BU',
      'BR()',
      `
    var n=(instance.getVariant('read')||0)+1;instance.setVariant('read',n);
    if(n===2 && !instance.getVariant('done')) {
      var held=${f.table.id}_LABEL;instance.setVariant('held',held);
      var d=session.getInputDialog();var text=d.addField('Rule text','ALPHA',0,'text');text.setSize(40);text.setValue(held.value);
      if(d.request('Rule input')!==0)throw Error('unexpected cancel');
      if(d.getFieldList().get(0)!==text || instance.getVariant('held')!==held)throw Error('identity lost');
      d.request('Rule repeat');held.value=text.getValue();instance.setVariant('done',true);
    }
  `,
    ),
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-input-rule-')));
  const id = store.create({ name: 'Input rule' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', LABEL: 'before' },
  });
  let state = await store.startExecution(
    id,
    f.form.id,
    {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: { ID: 'A', INSTANCE_MODE: 'EDIT' },
    },
    'owner',
  );
  const reply = (input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  expect(state.pending?.dialog.kind, state.error).toBe('record');
  state = await reply({ action: 'save', values: { [f.table.id + '.LABEL']: 'draft' } });
  expect(state.pending?.dialog.title, state.error).toBe('Rule input');
  state = await reply({ values: { '0': 'first input' } });
  expect(state.pending?.dialog.title, state.error).toBe('Rule repeat');
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  state = await reply({ cancel: true, values: { '0': 'cancelled but retained' } });
  expect(state.status, state.error).toBe('completed');
  expect(state.commits).toBe(1);
  expect(
    store.applicationRecord(id, f.form.id, { ID: 'A' }, 'owner').values[f.table.id + '.LABEL'],
  ).toBe('cancelled but retained');
});

test.each([
  ['f.setSize(-1)', '入力項目の桁数'],
  ['f.setDecimal(21)', '入力数値の小数桁'],
  ['d.setWidth(0)', '入力ダイアログの幅'],
  ['d.setMessageHeight(-1)', '入力メッセージの高さ'],
  ["d.addField('x','FILE_CHOOSER')", '未対応のInputDialog入力タイプ'],
  ['f.jFileChooser_actionPerformed(null)', 'authorized host filesystem adapter'],
  ["d.request('x'.repeat(1001))", '未対応または不正なダイアログ定義です。'],
  ["d.setMessage('x'.repeat(10001));d.request('Input')", '未対応または不正なダイアログ定義です。'],
  [
    "var opts=session.getOptionDialog();for(var i=0;i<201;i++)opts.addOption('x');opts.request('Options')",
    '未対応または不正なダイアログ定義です。',
  ],
  [
    "session.getCheckListDialog().addRow('key','x'.repeat(1001))",
    'チェックリストの文字列・長さを確認してください。',
  ],
  [
    "session.getCheckListDialog().request('x'.repeat(1001))",
    'チェックリストのタイトルを確認してください。',
  ],
  [
    'session.getCheckListDialog().setWidth(2147483648)',
    'チェックリストの幅は正の整数で指定してください。',
  ],
  ["session.showDialogToChooseFile('txt', '../outside')", '作業領域外または安全でないパスです。'],
  [
    "var op=instance.createTableOperator('Update','Explicit_items');op.addWhere(' '.repeat(100001));op.execute()",
    'TableOperatorの更新定義がリソース制限を超えました。',
  ],
])('Web adapter refusal stays terminal after catch: %s', async (call, diagnostic) => {
  const f = setup(
    'Explicit',
    `var d=session.getInputDialog();var f=d.addField('File','ALPHA');f.setValue('initial');
    try { ${call}; throw Error('API silently succeeded'); }
    catch(error){if(String(error).includes('silently'))throw error;instance.returnMap.put('ERROR',String(error));}
    instance.commit();`,
  );
  const state = await f.start();
  expect(state.status, state.error).toBe('failed');
  expect(state.commits).toBe(0);
  expect(state.result).toBeUndefined();
  expect(state.error).toContain(diagnostic);
});
