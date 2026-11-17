import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type RecordDialog,
  type AggregateDialog,
  type AggregateWrite,
} from '@xtea/model';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { recordExecutionFixture } from '../../../tests/fixtures/record-execution';
import { BatchGrouping } from './application-batch-grouping';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { RuleExecution } from './application-rule-execution';
import { physicalTable } from './application-store';
import { applicationRecord, applicationList, applicationBatchRows } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

async function setup(
  prefix: string,
  configure?: (f: ReturnType<typeof batchGroupingFixture>) => void,
) {
  const f = batchGroupingFixture(prefix);
  delete f.batch.attributes.BatchRecordFunction;
  f.batch.scripts = [];
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-control-state-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (fn = f.batch.id) =>
    store.startExecution(
      id,
      fn,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  await start(f.seed.id);
  const dialog = (s: ExecutionState) => {
    expect(s.status, s.error).toBe('waiting');
    return s.pending!.dialog as BatchDialog;
  };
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
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  return { ...f, store, id, start, dialog, reply, db };
}

for (const prefix of ['ControlA', 'RenamedControl']) {
  test(`${prefix}: XF110 main/sublist/batch API matrix preserves native differences and snapshots`, async () => {
    const f = await setup(prefix);
    const rules = new RuleExecution(f.db, f.document, f.batch.id);
    const source = f.table.id + '_NOTE';
    const values = { [f.table.id + '.NOTE']: 'before' };
    try {
      rules.initialize(f.table, { NOTE: 'before' }, values);
      rules.run(
        [
          {
            id: 'main',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: `
        ${source}.setError('ignored');${source}.setWarning('ignored');${source}.setValueList(['ignored']);
        ${source}.setEditable(true);${source}.setEnabled(false);${source}.setColor('magenta');
        if(${source}.isEditable() || ${source}.getError() || ${source}.getWarning() || ${source}.getValueList().length) throw Error('main no-ops');
      `,
          },
        ],
        'main matrix',
      );
      expect(rules.states(values)[source]).toMatchObject({
        color: 'magenta',
        enabled: false,
        editable: false,
      });
      rules.setBatchEditing(true);
      const detail = { [f.table.id + '.NOTE']: 'before' };
      rules.initialize(f.table, { NOTE: 'before' }, detail);
      rules.run(
        [
          {
            id: 'detail',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: `
        ${source}.setValue('after');${source}.setValueList(['a']);${source}.setValueList(['after','b']);
        ${source}.setError('first error');${source}.setError('second error');${source}.setError('first error');
        if(${source}.isError()) throw Error('native detail String overload flag');
        if(${source}.getError()!=='first error second error') throw Error('detail dedup');
        ${source}.setError(false);${source}.setWarning('one');${source}.setWarning('two');${source}.setWarning('one');
        if(!${source}.isError() || ${source}.getWarning()!=='one two') throw Error('detail warning flag');
        ${source}.setError(false);${source}.setValueList([]);${source}.setColor('GREEN');
      `,
          },
        ],
        'detail matrix',
      );
      expect(rules.states(detail)[source]).toMatchObject({
        value: 'after',
        oldValue: 'before',
        valueList: [],
        invalid: false,
        warning: '',
        error: '',
        color: 'black',
      });
      const batch = { [f.header.id + '.COMMENT']: 'before' };
      rules.setBatchFieldScope(batch);
      rules.initialize(f.header, { COMMENT: 'before' }, batch);
      const field = f.header.id + '_COMMENT';
      rules.run(
        [
          {
            id: 'batch',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: `
        ${field}.setError('first');${field}.setError('second');
        if(${field}.getError()!=='first') throw Error('batch keeps first');
        ${field}.setError(false);${field}.setWarning('first');${field}.setWarning('second');
        if(!${field}.isError() || ${field}.getWarning()!=='(警告)first') throw Error('batch warning');
        if(${field}.toJSON().warning!=='first' || !${field}.toJSON().invalid) throw Error('batch display warning');
        ${field}.setValueList(['before','after']);${field}.setValueList(null);${field}.setError(false);
        if(${field}.getWarning()!=='(警告)' || ${field}.isError()) throw Error('batch clear');
      `,
          },
        ],
        'batch matrix',
      );
      expect(rules.states(batch)[field]).toMatchObject({
        invalid: false,
        warning: '',
        error: '',
        valueList: null,
      });
      // The original main scope and another invocation are not contaminated by sublist controls.
      expect(rules.states(values)[source]!.color).toBe('magenta');
      const independent = new RuleExecution(f.db, f.document, f.batch.id);
      try {
        independent.initialize(f.table, { NOTE: 'before' }, values);
        expect(independent.states(values)[source]).toMatchObject({ color: 'black', enabled: true });
      } finally {
        independent.close();
      }
    } finally {
      rules.close();
      f.db.close();
    }
  });
}

test('XF310 header/detail deduplicate messages, clear warnings/lists and isolate each row', () => {
  const definition = headerDetailFixture('Matrix310');
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  const header = document.tables.find((table) => table.id === fn.table)!;
  const detail = document.tables.find((table) => table.id === fn.details[0]!.table)!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-310-controls-')));
  const id = store.create({ name: 'matrix' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const rules = new RuleExecution(db, document, fn.id);
  const headerScope = { [header.id + '.TITLE']: 'before' };
  const row = { [detail.id + '.LABEL']: 'before' };
  const other = { [detail.id + '.LABEL']: 'other' };
  const run = (field: string) =>
    rules.run(
      [
        {
          id: field,
          name: '',
          event: '',
          phase: '',
          attributes: {},
          text: `
    ['black','red','blue','green','orange','magenta'].forEach(function(color) {
      ${field}.setColor(color); if(${field}.getColor()!==color) throw Error('palette '+color);
    });
    ${field}.setError('first');${field}.setError('second');${field}.setError('first');
    ${field}.setWarning('one');${field}.setWarning('two');${field}.setWarning('one');
    if(${field}.getError()!=='first second' || ${field}.getWarning()!=='one two') throw Error('dedup');
    ${field}.setValueList(['before','after']);${field}.setValueList(['replacement']);
    if(${field}.getValueList().length!==1) throw Error('replace');
    ${field}.setValueList(null);${field}.setError(false);${field}.setEnabled(false);
  `,
        },
      ],
      '310 matrix',
    );
  try {
    rules.initialize(header, { TITLE: 'before' }, headerScope);
    run(header.id + '_TITLE');
    rules.initialize(detail, { LABEL: 'before' }, row);
    run(detail.id + '_LABEL');
    for (const [scope, field] of [
      [headerScope, header.id + '_TITLE'],
      [row, detail.id + '_LABEL'],
    ] as const)
      expect(rules.states(scope)[field]).toMatchObject({
        color: 'magenta',
        error: '',
        warning: '',
        invalid: false,
        enabled: false,
        valueList: null,
        oldValue: 'before',
      });
    rules.initialize(detail, { LABEL: 'other' }, other);
    expect(rules.states(other)[detail.id + '_LABEL']).toMatchObject({
      enabled: true,
      color: 'black',
    });
    expect(rules.states(row)[detail.id + '_LABEL']!.enabled).toBe(false);
  } finally {
    rules.close();
    db.close();
  }
});

test('XF110 retained controls reject forged edits, post-BC choices and warnings; correction and cancel preserve data', async () => {
  const f = await setup('OfferedControls');
  const note = f.table.id + '.NOTE',
    count = f.table.id + '.COUNT',
    comment = f.header.id + '.COMMENT';
  f.batch.scripts = [
    {
      id: 'controls',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
    ${f.table.id}_NOTE.setColor(${f.table.id}_ID.value===1?'orange':'green');
    ${f.table.id}_NOTE.setEnabled(${f.table.id}_ID.value!==1);
    ${f.table.id}_NOTE.setValueList(['row'+${f.table.id}_ID.value,'accepted']);
    if(${f.table.id}_COUNT.value===8) { ${f.table.id}_COUNT.setWarning('review');${f.table.id}_COUNT.setWarning('review'); }
  `,
    },
  ];
  f.header.scripts = [
    {
      id: 'choices',
      name: '',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `
    if(${f.header.id}_COMMENT.value==='') ${f.header.id}_COMMENT.value='old';
    ${f.header.id}_COMMENT.setValueList(${f.header.id}_COMMENT.value==='trigger'?['fresh']:['old','trigger','fresh']);
  `,
    },
  ];
  // Definitions are saved/applied before a run; same generic runtime, no fixture dispatch.
  f.store.saveApplication(f.id, 1, f.definition);
  f.store.applyApplication(f.id, 2, f.document.id);
  const start = () =>
    f.store.startExecution(
      f.id,
      f.batch.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
  try {
    let s = await start();
    s = await f.reply(s, {
      action: 'batchQuery',
      query: { offset: 0, search: '', direction: 'asc' },
    });
    s = await f.reply(s, {
      action: 'batchButton',
      source: f.dialog(s).buttons.find((b) => b.action === 'NEXT')!.id,
      selections: f
        .dialog(s)
        .page!.records.filter((r) => r.key.ID !== '3')
        .map(({ key, revision }) => ({ key, revision })),
    });
    const locked = f.dialog(s).rows.find((r) => r.key.ID === '1')!;
    const edited = f.dialog(s).rows.find((r) => r.key.ID === '2')!;
    const baseline = applicationRecord(f.db, f.edit.id, locked.key);
    expect(edited.fieldStates![note], JSON.stringify(f.dialog(s).rows)).toMatchObject({
      enabled: true,
      editable: true,
    });
    expect(f.dialog(s).editable[f.dialog(s).rows.indexOf(locked)]![note]).toBe(false);
    expect(() =>
      f.reply(s, {
        action: 'batchEdit',
        edits: [{ key: locked.key, revision: locked.revision, values: { [note]: 'forged' } }],
      }),
    ).toThrow('変更できない');
    expect(() =>
      f.reply(s, {
        action: 'batchEdit',
        edits: [{ key: edited.key, revision: edited.revision, values: { [note]: 'not offered' } }],
      }),
    ).toThrow('候補');
    s = await f.reply(s, { action: 'batchCheck', batchValues: { [comment]: 'trigger' } });
    expect(f.dialog(s).message).toContain('候補');
    expect(f.dialog(s).batch!.fieldStates![comment]!.valueList).toEqual(['fresh']);
    expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
    s = await f.reply(s, {
      action: 'batchCheck',
      batchValues: { [comment]: 'fresh' },
      edits: [{ key: edited.key, revision: edited.revision, values: { [count]: '8' } }],
    });
    expect(f.dialog(s).message).toContain('review');
    expect(f.dialog(s).rows.find((r) => r.key.ID === '2')!.fieldStates![count]).toMatchObject({
      invalid: true,
      warning: 'review',
    });
    expect(applicationRecord(f.db, f.edit.id, locked.key)).toEqual(baseline);
    s = await f.reply(s, {
      action: 'batchCheck',
      edits: [
        {
          key: edited.key,
          revision: edited.revision,
          values: { [count]: '10', [note]: 'accepted' },
        },
      ],
    });
    expect(f.dialog(s).message).toContain('全行');
    expect(f.dialog(s).rows.find((r) => r.key.ID === '2')!.fieldStates![count]).toMatchObject({
      invalid: false,
      warning: '',
    });
    expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
    s = await f.reply(s, { cancel: true });
    expect(s.status).toBe('completed');
    expect(applicationRecord(f.db, f.edit.id, locked.key)).toEqual(baseline);
    expect(applicationRecord(f.db, f.edit.id, edited.key).values[note]).toBe('row2');
  } finally {
    f.db.close();
  }
});

for (const protection of ['editable', 'enabled'])
  test(`S04-RV-01: batch reference candidates and prompt mappings respect dynamic ${protection} FK protection`, async () => {
    const f = await setup('ProtectedPick' + protection, (f) => {
      f.header.fields.push({ ...newField('CHOICE', '候補キー'), type: 'CHAR', size: 4 });
      f.header.references.push({
        id: 'pick',
        target: f.groups.id,
        alias: 'pick',
        fields: ['TENANT', 'CHOICE'],
        targetFields: ['TENANT', 'CODE'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: { Optional: 'T' },
      });
      f.batch.batchFields!.push(
        { source: f.header.id + '.CHOICE', caption: '候補キー', options: '', visible: true },
        { source: 'pick.NAME', caption: '候補', options: 'PROMPT_LIST', visible: true },
      );
      f.batch.batchFields!.find((item) => item.source === f.header.id + '.COMMENT')!.options =
        `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.CHOICE)`;
      f.header.scripts = [
        {
          id: 'protect',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `${f.header.id}_CHOICE.value='1';${f.header.id}_CHOICE.set${protection === 'editable' ? 'Editable' : 'Enabled'}(false);${f.header.id}_COMMENT.value='old';`,
        },
      ];
    });
    const rules = new RuleExecution(f.db, f.document, f.batch.id);
    await rules.enableAsync(async () => {
      throw Error('unexpected dialog');
    });
    const grouping = new BatchGrouping(f.db, f.document, f.batch);
    const journal = () => ({
      versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY 1,2,3').all(),
      audit: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
    });
    const baseline = journal();
    try {
      rules.setBatchEditing(true);
      grouping.prepare(rules);
      const rows = await applicationBatchRows(
        f.db,
        f.batch.id,
        applicationList(f.db, f.batch.id, {}).records,
        rules,
      );
      await grouping.initialize(rows, rules);
      const source = f.header.id + '.CHOICE';
      const offer = grouping.input(rules)!;
      expect(offer.editable[source]).toBe(false);
      expect(offer.lists!['pick.NAME']!.map((item) => item.key[source])).not.toContain('2');
      const before = structuredClone(grouping.values);
      const forged = { label: 'Beta', key: { [f.header.id + '.TENANT']: '2026', [source]: '2' } };
      await expect(grouping.applyList('pick.NAME', forged)).rejects.toThrow('候補');
      await expect(
        grouping.applyPrompt(f.header.id + '.COMMENT', { RETURN_CODE: '00', OUTPUT: '2' }),
      ).rejects.toThrow('変更できない');
      expect(grouping.values).toEqual(before);
      expect(journal()).toEqual(baseline);
      expect(
        applicationRecord(f.db, f.edit.id, { TENANT: '2026', ID: '1' }).values[
          f.table.id + '.BATCH_ID'
        ],
      ).toBeNull();
    } finally {
      rules.close();
      f.db.close();
    }
  });

for (const type of ['XF100', 'XF110'] as const)
  test(`S04-RV-03: ${type} resets found reference color on physical read, preserves missing-reference color and allows after-read recolor`, async () => {
    const f = await setup('ReadColor' + type, (f) => {
      f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace(
        "i===3?'2':'1'",
        "i===3?'none':'1'",
      );
      const fn = type === 'XF100' ? f.list : f.batch;
      f.groups.fields.push({ ...newField('VIRTUAL', '仮想表示'), virtual: true });
      fn.columns.push({
        source: 'category.VIRTUAL',
        caption: '仮想表示',
        options: '',
        visible: true,
      });
      fn.scripts = [
        {
          id: 'before',
          name: '',
          event: 'AR',
          phase: 'BR(category)',
          attributes: {},
          text: "category_NAME.setColor('red');category_VIRTUAL.setColor('red');",
        },
        {
          id: 'after',
          name: '',
          event: 'AR',
          phase: 'AR(category)',
          attributes: {},
          text: `if(typeof ${f.table.id}_ID.value!=='number') throw Error('typed column getter');if(${f.table.id}_ID.value===2) { category_NAME.setColor('blue');category_VIRTUAL.setColor('blue'); }`,
        },
        {
          id: 'getter',
          name: '',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `${f.table.id}_NOTE.value=category_NAME.getColor();`,
        },
      ];
    });
    try {
      const page = applicationList(f.db, type === 'XF100' ? f.list.id : f.batch.id, {});
      for (const [id, color] of [
        ['1', 'black'],
        ['2', 'blue'],
        ['3', 'red'],
      ]) {
        const row = page.records.find((row) => row.key.ID === id)!;
        expect(row.values[f.table.id + '.NOTE']).toBe(color);
        expect(row.fieldStates!['category.NAME']!.color).toBe(color);
        // XF100 guards reference readers with hasValueOf; XF110 does not.
        const virtualColor = type === 'XF100' && id !== '2' ? 'red' : color;
        expect(row.fieldStates!['category.VIRTUAL']!.color).toBe(virtualColor);
      }
    } finally {
      f.db.close();
    }
  });

// XF100:1025–1060 / XF110:955–990 initialize values without resetting colors,
// then invoke readers only for primary aliases and found references. XF100
// additionally requires reference result-set membership (1054–1056).
for (const type of ['XF100', 'XF110'] as const)
  test(`S04-RV-03 review2: ${type} BR colors survive unread references, including null keys and same-table aliases`, async () => {
    const f = await setup('BRReadColor' + type, (f) => {
      f.table.fields.find((field) => field.id === 'GROUP')!.nullable = true;
      f.table.fields.push(
        { ...newField('OTHER_CODE', '別分類'), type: 'CHAR', size: 4 },
        { ...newField('VIRTUAL', '主表仮想数値'), type: 'INTEGER', virtual: true },
        { ...newField('READ_TRACE', '読込境界'), virtual: true },
      );
      f.groups.fields.push({
        ...newField('VIRTUAL', '参照仮想数値'),
        type: 'INTEGER',
        virtual: true,
      });
      f.table.references.push({
        ...f.table.references[0]!,
        id: 'other',
        alias: 'otherCategory',
        fields: ['TENANT', 'OTHER_CODE'],
        attributes: { Optional: 'T' },
      });
      f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=4;').replace(
        "i===3?'2':'1'",
        "i===3?'none':i===4?null:'1'",
      );
      const fn = type === 'XF100' ? f.list : f.batch;
      fn.columns.push(
        ...[
          f.table.id + '.VIRTUAL',
          'category.VIRTUAL',
          'otherCategory.NAME',
          'otherCategory.VIRTUAL',
        ].map((source) => ({
          source,
          caption: source,
          options: '',
          visible: true,
        })),
      );
      fn.scripts = [
        {
          id: 'before-primary',
          name: '',
          event: 'BR',
          phase: '',
          attributes: {},
          text: `
          ${f.table.id}_COUNT.setColor('red');${f.table.id}_COUNT.setEnabled(false);
          ${f.table.id}_VIRTUAL.value=7;${f.table.id}_VIRTUAL.setColor('red');
          category_NAME.setColor('red');category_NAME.setEnabled(false);
          category_VIRTUAL.value=9;category_VIRTUAL.setColor('red');
          otherCategory_NAME.setColor('magenta');otherCategory_VIRTUAL.value=11;otherCategory_VIRTUAL.setColor('magenta');`,
        },
        {
          id: 'primary-read',
          name: '',
          event: 'AR',
          phase: 'BR()',
          attributes: {},
          text: `${f.table.id}_READ_TRACE.value=${f.table.id}_COUNT.getColor()+':'+category_NAME.getColor()+':'+otherCategory_NAME.getColor();`,
        },
        {
          id: 'after-reference',
          name: '',
          event: 'AR',
          phase: 'AR(category)',
          attributes: {},
          text: `if(typeof ${f.table.id}_ID.value!=='number') throw Error('typed column getter');if(${f.table.id}_ID.value===2) { category_NAME.setColor('blue');category_VIRTUAL.setColor('blue'); }`,
        },
        {
          id: 'getter',
          name: '',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `${f.table.id}_NOTE.value=category_NAME.getColor();`,
        },
      ];
    });
    const rules = new RuleExecution(f.db, f.document, type === 'XF100' ? f.list.id : f.batch.id);
    try {
      const page = applicationList(f.db, type === 'XF100' ? f.list.id : f.batch.id, {}, rules);
      expect(page.records).toHaveLength(4);
      for (const [id, color] of [
        ['1', 'black'],
        ['2', 'blue'],
        ['3', 'red'],
        ['4', 'red'],
      ]) {
        const row = page.records.find((row) => row.key.ID === id)!;
        expect(row.values[f.table.id + '.NOTE']).toBe(color);
        expect(row.values[f.table.id + '.READ_TRACE']).toBe('black:red:magenta');
        expect(row.fieldStates![f.table.id + '.COUNT']).toMatchObject({
          color: 'black',
          enabled: false,
        });
        expect(row.fieldStates![f.table.id + '.VIRTUAL']!.color).toBe('black');
        expect(row.fieldStates!['category.NAME']).toMatchObject({ color, enabled: false });
        const virtualColor = type === 'XF100' && id !== '2' ? 'red' : color;
        expect(row.fieldStates!['category.VIRTUAL']!.color).toBe(virtualColor);
        expect(row.fieldStates!['otherCategory.NAME']!.color).toBe('magenta');
        expect(row.fieldStates!['otherCategory.VIRTUAL']!.color).toBe('magenta');
        // Virtual color resets must not turn the BR setter into a physical value read.
        const states = rules.states(row.values);
        for (const [source, value] of [
          [f.table.id + '_VIRTUAL', '7'],
          ['category_VIRTUAL', '9'],
          ['otherCategory_VIRTUAL', '11'],
        ] as const)
          expect(states[source]).toMatchObject({ value, oldValue: value, columnOrigin: 'set' });
      }
    } finally {
      rules.close();
      f.db.close();
    }
  });

// XF100:1054–1056,6027–6036 / XFTableOperator:1101–1114 guard reference
// readers by selected column identity (including PhysicalID), not its value.
for (const type of ['XF100', 'XF110'] as const)
  for (const projection of ['declared', 'keysOnly'] as const)
    test(`S04-RV-05: ${type} ${projection} reference projection distinguishes virtual, mapped, absent and NULL columns`, async () => {
      const f = await setup('ReadMembership' + type + projection, (f) => {
        f.table.fields.find((field) => field.id === 'NOTE')!.size = 64;
        f.table.fields.push({ ...newField('VIEW', '主表仮想列'), virtual: true });
        f.groups.fields.push(
          newField('NULL_TEXT', 'NULLの物理列'),
          {
            ...newField('VIEW', '参照仮想列'),
            virtual: true,
            attributes: { TypeOptions: 'VIRTUAL' },
          },
          {
            ...newField('MAPPED', '選択列に対応'),
            virtual: true,
            attributes: { TypeOptions: 'VIRTUAL', PhysicalID: 'NAME' },
          },
          {
            ...newField('KEY_MAPPED', '主キー列に対応'),
            virtual: true,
            attributes: { TypeOptions: 'VIRTUAL', PhysicalID: 'CODE' },
          },
          {
            ...newField('ABSENT', '未選択列に対応'),
            virtual: true,
            attributes: { TypeOptions: 'VIRTUAL', PhysicalID: 'UNSELECTED' },
          },
        );
        f.table.references[0]!.displayFields =
          projection === 'declared'
            ? ['NAME', 'NULL_TEXT', 'VIEW', 'MAPPED', 'KEY_MAPPED', 'ABSENT']
            : ['VIEW', 'MAPPED', 'KEY_MAPPED', 'ABSENT'];
        f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace(
          "i===3?'2':'1'",
          "i===3?'none':'1'",
        );
        const fn = type === 'XF100' ? f.list : f.batch;
        fn.columns.push(
          ...[
            f.table.id + '.VIEW',
            'category.NAME',
            'category.NULL_TEXT',
            'category.VIEW',
            'category.MAPPED',
            'category.KEY_MAPPED',
            'category.ABSENT',
          ].map((source) => ({
            source,
            caption: source,
            options: '',
            visible: true,
          })),
        );
        fn.scripts = [
          {
            id: 'before',
            name: '',
            event: 'BR',
            phase: '',
            attributes: {},
            text: `
          ${f.table.id}_VIEW.value='primary';${f.table.id}_VIEW.setColor('red');
          category_NAME.setColor('red');category_NULL_TEXT.setColor('red');
          [category_VIEW,category_MAPPED,category_KEY_MAPPED,category_ABSENT].forEach(function(field) { field.value='kept';field.setColor('red');field.setEnabled(false); });`,
          },
          {
            id: 'after',
            name: '',
            event: 'AR',
            phase: 'AR(category)',
            attributes: {},
            text: `if(typeof ${f.table.id}_ID.value!=='number') throw Error('typed column getter');if(${f.table.id}_ID.value===2) [category_NAME,category_NULL_TEXT,category_VIEW,category_MAPPED,category_KEY_MAPPED,category_ABSENT].forEach(function(field) { field.setColor('blue'); });`,
          },
          {
            id: 'getter',
            name: '',
            event: 'AR',
            phase: 'AR()',
            attributes: {},
            text: `${f.table.id}_NOTE.value=[category_NAME,category_NULL_TEXT,category_VIEW,category_MAPPED,category_KEY_MAPPED,category_ABSENT].map(function(field) { return field.getColor(); }).join(':');`,
          },
        ];
      });
      // Apply preserves extra storage columns. They must not become native SELECT
      // members when absent from the active definition's nonvirtual projection.
      f.db.exec(
        `ALTER TABLE "${physicalTable(f.db, f.document.id, f.groups.id)}" ADD COLUMN UNSELECTED TEXT`,
      );
      const rules = new RuleExecution(f.db, f.document, type === 'XF100' ? f.list.id : f.batch.id);
      try {
        const page = applicationList(f.db, type === 'XF100' ? f.list.id : f.batch.id, {}, rules);
        expect(page.records).toHaveLength(3);
        for (const row of page.records) {
          const fields = ['NAME', 'NULL_TEXT', 'VIEW', 'MAPPED', 'KEY_MAPPED', 'ABSENT'];
          const colors =
            row.key.ID === '2'
              ? fields.map(() => 'blue')
              : row.key.ID === '3'
                ? fields.map(() => 'red')
                : type !== 'XF100'
                  ? fields.map(() => 'black')
                  : projection === 'declared'
                    ? ['black', 'black', 'red', 'black', 'red', 'red']
                    : ['red', 'red', 'red', 'red', 'black', 'red'];
          expect(row.values[f.table.id + '.NOTE']).toBe(colors.join(':'));
          for (const [index, id] of fields.entries())
            expect(row.fieldStates!['category.' + id]!.color).toBe(colors[index]);
          expect(row.fieldStates![f.table.id + '.VIEW']!.color).toBe('black');
          const states = rules.states(row.values);
          for (const field of ['VIEW', 'MAPPED', 'KEY_MAPPED', 'ABSENT'])
            expect(states['category_' + field]).toMatchObject({
              value: 'kept',
              oldValue: 'kept',
              columnOrigin: 'set',
              enabled: false,
            });
          if (row.key.ID !== '3') {
            // A selected SQL NULL is present (declared projection resets color).
            // The existing Web physical-value snapshot remains independent of
            // color-reader membership, unlike an unread initialized NULL.
            expect(states.category_NULL_TEXT).toMatchObject({
              value: null,
              oldValue: null,
              replyValue: '',
              columnOrigin: 'read',
            });
            expect(row.replyReadNulls).toContain('category.NULL_TEXT');
          }
        }
      } finally {
        rules.close();
        f.db.close();
      }
    });

// Distribution XF200 replaces the text component: UI choices clear for [],
// but its public candidate getter is null (W01/W12; FIX-1113b).
test('S04-RV-02/04: retained XF200 clears empty candidates and offers flag-only errors through rejection/correction', async () => {
  const f = recordExecutionFixture('EmptyAndFlag');
  f.table.scripts = [
    {
      id: 'controls',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_STATE.setValueList([]);${f.table.id}_TITLE.setError(${f.table.id}_TITLE.value==='flag');if(${f.table.id}_STATE.getValueList()!==null) throw Error('getter');`,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-empty-record-')));
  const id = store.create({ name: 'empty record' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'before', STATE: 'old' },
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
  const source = f.table.id + '.TITLE';
  const dialog = () => state.pending!.dialog as RecordDialog;
  const committed = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      return applicationRecord(db, f.form.id, { ID: 'A' });
    } finally {
      db.close();
    }
  };
  const baseline = committed();
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'save',
      values: { [source]: 'flag', [f.table.id + '.STATE']: 'free' },
    },
    'owner',
  );
  expect(state.status).toBe('waiting');
  expect(dialog().controls[source]).toMatchObject({ invalid: true, error: '' });
  expect(dialog().choices[f.table.id + '.STATE']).toBeUndefined();
  expect(committed()).toEqual(baseline);
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'save',
      values: { [source]: 'corrected', [f.table.id + '.STATE']: 'free' },
    },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(store.applicationRecord(id, f.form.id, { ID: 'A' }).values[f.table.id + '.STATE']).toBe(
    'free',
  );
});

test('S04-RV-02: retained XF310 accepts nonempty header, existing-row and new-row values after []', async () => {
  const prefix = 'Empty310';
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  fn.scripts = [
    {
      id: 'header-clear',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `${prefix}_PROJECT_TITLE.setValueList([]);`,
    },
  ];
  fn.details[0]!.scripts = ['BU', 'BC'].map((event) => ({
    id: event + 'clear',
    name: '',
    event,
    phase: 'AR()',
    attributes: {},
    text: `${prefix}_TASK_LABEL.setValueList([]);if(${prefix}_TASK_LABEL.getValueList().length!==0) throw Error('getter');`,
  }));
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-empty-aggregate-')));
  const id = store.create({ name: 'empty aggregate' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
  });
  let state = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  const dialog = state.pending!.dialog as AggregateDialog;
  expect(dialog.snapshot.header.fieldStates![prefix + '_PROJECT.TITLE']!.valueList).toEqual([]);
  expect(dialog.snapshot.rows[0]!.fieldStates![prefix + '_TASK.LABEL']!.valueList).toEqual([]);
  const input: AggregateWrite = {
    key: dialog.snapshot.header.key,
    revision: dialog.snapshot.revision,
    definitionRevision: 1,
    header: { TITLE: 'free header' },
    rows: [
      {
        operation: 'update' as const,
        key: dialog.snapshot.rows[0]!.key,
        revision: dialog.snapshot.rows[0]!.revision,
        values: { LABEL: 'free existing' },
      },
      { operation: 'create' as const, values: { SEQ: '2', LABEL: 'free new' } },
    ],
  };
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, action: 'save', cancel: false, values: {}, aggregate: input },
    'owner',
  );
  expect(state.status, state.error || (state.pending?.dialog as AggregateDialog)?.message).toBe(
    'completed',
  );
  expect(
    store.applicationRecord(id, prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A' }).values[
      prefix + '_PROJECT.TITLE'
    ],
  ).toBe('free header');
  expect(
    store.applicationRecord(id, prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1' })
      .values[prefix + '_TASK.LABEL'],
  ).toBe('free existing');
  expect(
    store.applicationRecord(id, prefix + '_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '2' })
      .values[prefix + '_TASK.LABEL'],
  ).toBe('free new');
});
