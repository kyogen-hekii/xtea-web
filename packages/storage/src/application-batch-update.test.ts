import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import {
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  executeQuerySchema,
  newField,
  newFunction,
  newTable,
  scriptContext,
  scriptEventPlan,
  functionScriptContexts,
  scriptTargetProblems,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { applicationRecord } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

async function setup(
  prefix: string,
  configure: (f: ReturnType<typeof batchFixture>) => void = () => {},
) {
  const f = batchFixture(prefix);
  f.batch.scripts = [];
  if (prefix.startsWith('UnrelatedUpdate')) {
    f.table.references = [];
    f.batch.columns = f.batch.columns.filter((column) => !column.source.startsWith('category.'));
    f.batch.filters = [];
    f.batch.attributes.InitialListing = 'T';
  }
  configure(f);
  const directory = mkdtempSync(join(tmpdir(), 'xtea-batch-update-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (fn = f.batch.id) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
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
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const button = (s: ExecutionState, action: string, input: Partial<ExecutionReply> = {}) =>
    reply(s, {
      action: 'batchButton',
      source: dialog(s).buttons.find((b) => b.action === action)!.id,
      ...input,
    });
  const enter = async (fn = f.batch.id) => {
    let s = await start(fn);
    s = await reply(s, {
      action: 'batchQuery',
      query: { offset: 0, direction: 'asc', search: '' },
    });
    return button(s, 'NEXT', {
      selections: dialog(s)
        .page!.records.filter((r) => r.key.ID !== '3')
        .map(({ key, revision }) => ({ key, revision })),
    });
  };
  const edits = (s: ExecutionState, counts: string[], notes?: string[]) =>
    dialog(s).rows.map((r, i) => ({
      key: r.key,
      revision: r.revision,
      values: {
        [f.table.id + '.COUNT']: counts[i]!,
        ...(notes ? { [f.table.id + '.NOTE']: notes[i]! } : {}),
      },
    }));
  // Independent read connection observes only committed business/audit revisions while waiting.
  const record = (key = '1') => {
    const db = openDatabase(join(directory, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      return applicationRecord(db, f.edit.id, { TENANT: '2026', ID: key });
    } finally {
      db.close();
    }
  };
  const auditSnapshot = () => {
    const db = openDatabase(join(directory, id, 'data.sqlite3'));
    try {
      return {
        revisions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document, table_id, record_key')
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, start, dialog, reply, button, enter, edits, record, auditSnapshot };
}

test('E10 RV-01: XF110 without BatchTable advertises and runs selected-row BU/AU in planned order', async () => {
  const f = await setup('NoGeneratedBatch', (f) => {
    f.batch.scripts = [
      {
        id: 'entry',
        name: 'entry',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: "instance.setVariant('phaseLog',(instance.getVariant('phaseLog')||'')+'entry|');",
      },
      {
        id: 'after',
        name: 'after',
        event: 'AU',
        phase: '',
        attributes: {},
        text: "instance.setVariant('phaseLog',(instance.getVariant('phaseLog')||'')+'after|');instance.returnMap.put('PHASES',instance.getVariant('phaseLog'));",
      },
    ];
  });
  expect(f.batch.attributes.BatchTable).toBeUndefined();
  for (const script of f.batch.scripts)
    expect(scriptTargetProblems(script, functionScriptContexts(f.batch), f.table)).toEqual([]);
  const planned = scriptEventPlan(
    scriptContext(f.batch.type, true),
    f.table,
    f.batch.scripts,
  ).flatMap((stage) => stage.rules.map((entry) => entry.script.id));
  expect(planned).toEqual(['entry', 'entry', 'after']);
  let s = await f.start();
  s = await f.reply(s, {
    action: 'batchQuery',
    query: { offset: 0, search: '', direction: 'asc' },
  });
  const selected = f.dialog(s).page!.records.find((row) => row.key.ID === '1')!;
  s = await f.button(s, 'NEXT', {
    selections: [{ key: selected.key, revision: selected.revision }],
  });
  const done = await f.button(s, 'UPDATE', { edits: f.edits(s, ['5']) });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.PHASES).toBe(planned.join('|') + '|');
  expect(f.record().values[f.table.id + '.COUNT']).toBe('5');
  expect(f.record('2').values[f.table.id + '.COUNT']).toBe('2');
});

for (const prefix of ['UpdateA', 'UnrelatedUpdate'])
  for (const child of [false, true])
    test(`${prefix}: ${child ? 'child' : 'ordinary'} CHECK preserves draft, checkpoints caller and permits UPDATE/replay`, async () => {
      const f = await setup(prefix, (f) => {
        f.batch.scripts.push({
          id: 'after',
          name: 'after',
          event: 'AU',
          phase: '',
          attributes: {},
          text: `var n=Number(instance.getVariant('updated')||0)+1;instance.setVariant('updated',n);instance.returnMap.put('UPDATED',n);instance.returnMap.put('OLD',String(${f.table.id}_COUNT.oldValue));instance.returnMap.put('CONTEXT_OK',instance.getVariant('owner')||'ordinary');`,
        });
      });
      let s = await f.enter(child ? f.root.id : f.batch.id);
      const original = f.record();
      const journal = f.auditSnapshot();
      const input = {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchCheck' as const,
        edits: f.edits(s, ['12', '11']),
      };
      expect(() => f.store.replyExecution(f.id, s.id, input, 'foreign')).toThrow();
      const checked = await f.store.replyExecution(f.id, s.id, input, 'owner');
      expect(await f.store.replyExecution(f.id, s.id, input, 'owner')).toEqual(checked);
      expect(() => f.store.replyExecution(f.id, s.id, { ...input, edits: [] }, 'owner')).toThrow(
        '同じ入力ID',
      );
      s = checked;
      expect(f.dialog(s).message).toContain('全行');
      if (child) {
        // CHECK commits the caller's earlier COUNT=8, not the offered COUNT=11.
        expect(f.record().values).toEqual({ ...original.values, [f.table.id + '.COUNT']: '8' });
        expect(f.record().revision).not.toBe(original.revision);
        const checkpoint = f.auditSnapshot();
        expect(checkpoint.history.length).toBe(journal.history.length + 1);
        expect(checkpoint.revisions.length).toBe(journal.revisions.length);
        expect(checkpoint.revisions).not.toEqual(journal.revisions);
      } else {
        expect(f.record()).toEqual(original);
        expect(f.auditSnapshot()).toEqual(journal);
      }
      expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
      const update = {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        action: 'batchButton' as const,
        source: f.dialog(s).buttons.find((b) => b.action === 'UPDATE')!.id,
      };
      const done = await f.store.replyExecution(f.id, s.id, update, 'owner');
      expect(await f.store.replyExecution(f.id, s.id, update, 'owner')).toEqual(done);
      expect(done.status, done.error).toBe('completed');
      expect(done.result?.RETURN_CODE).toBe('20');
      expect(done.result?.UPDATED).toBe(2);
      expect(done.result?.OLD).toBe(child ? '8' : '1');
      expect(done.result?.CONTEXT_OK).toBe('ordinary'); // Function-local variants do not leak from a caller.
      if (child) {
        expect(done.result?.OWNER).toBe('retained');
        expect(done.result?.CONTEXT).toEqual({ note: 'same invocation' });
      }
      expect(f.record().values[f.table.id + '.COUNT']).toBe('11');
      expect(f.record('2').values[f.table.id + '.COUNT']).toBe('12');
      expect(f.record('3').values[f.table.id + '.COUNT']).toBe('3');
    });

for (const phase of ['BR()', 'BR(category)', 'AR(category)'])
  test(`R10-RV01: ${phase} failure survives terminal clearing, blocks CHECK/UPDATE and resets on retry`, async () => {
    const f = await setup('StageFailure', (f) => {
      f.batch.scripts = [
        {
          id: 'reject',
          name: 'reject',
          event: 'BU',
          phase,
          attributes: {},
          text: `if(${f.table.id}_COUNT.value===7) ${f.table.id}_COUNT.setError('stage rejection');`,
        },
        {
          id: 'clear',
          name: 'clear',
          event: 'BU',
          phase: 'AR()',
          attributes: {},
          text: `${f.table.id}_COUNT.setError(false);`,
        },
        {
          id: 'au',
          name: 'au',
          event: 'AU',
          phase: '',
          attributes: {},
          text: `var n=Number(instance.getVariant('au')||0)+1;instance.setVariant('au',n);instance.returnMap.put('AU_N',n);`,
        },
      ];
    });
    let s = await f.enter();
    const original = [f.record(), f.record('2')];
    const journal = f.auditSnapshot();
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '6']) });
    expect(f.dialog(s).message).toContain('stage rejection');
    expect(f.dialog(s).rows[0]!.fieldStates?.[f.table.id + '.COUNT']).toMatchObject({
      invalid: true,
      error: 'stage rejection',
    });
    s = await f.button(s, 'UPDATE');
    expect(f.dialog(s).message).toContain('stage rejection');
    expect([f.record(), f.record('2')]).toEqual(original);
    expect(f.auditSnapshot()).toEqual(journal);
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['8', '6']) });
    expect(f.dialog(s).message).toContain('全行');
    expect(f.dialog(s).rows[0]!.fieldStates?.[f.table.id + '.COUNT']?.invalid).toBe(false);
    s = await f.button(s, 'UPDATE');
    expect(s.result?.RETURN_CODE).toBe('20');
    expect(s.result?.AU_N).toBe(2);
  });

test('R10-RV01: same-phase scripts are counted after their group, as native runScript does', async () => {
  const f = await setup(
    'SamePhase',
    (f) =>
      (f.batch.scripts = [
        {
          id: 'reject',
          name: 'reject',
          event: 'BU',
          phase: 'BR()',
          attributes: {},
          text: `${f.table.id}_COUNT.setError('temporary');`,
        },
        {
          id: 'clear',
          name: 'clear',
          event: 'BU',
          phase: 'BR()',
          attributes: {},
          text: `${f.table.id}_COUNT.setError(false);`,
        },
      ]),
  );
  let s = await f.enter();
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '6']) });
  expect(f.dialog(s).message).toContain('全行');
  s = await f.button(s, 'UPDATE');
  expect(s.result?.RETURN_CODE).toBe('20');
});

test('R10-RV01: missing-reference failure survives BU/AR() repair until the next attempt', async () => {
  const f = await setup('ReferenceStageFailure', (f) =>
    f.batch.scripts.push({
      id: 'repair',
      name: 'repair',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_GROUP.value==='404') { ${f.table.id}_GROUP.value='1';${f.table.id}_GROUP.setError(false); }`,
    }),
  );
  let s = await f.enter();
  const row = f.dialog(s).rows[0]!;
  const journal = f.auditSnapshot();
  s = await f.button(s, 'UPDATE', {
    edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.GROUP']: '404' } }],
  });
  expect(f.dialog(s).message).toContain('見つかりません');
  expect(f.dialog(s).rows[0]!.fieldStates?.[f.table.id + '.GROUP']?.invalid).toBe(true);
  expect(f.auditSnapshot()).toEqual(journal);
  s = await f.button(s, 'UPDATE');
  expect(s.result?.RETURN_CODE).toBe('20');
});

test('R10-RV02: final BU reference mutation is checked without replaying BU; CHECK/UPDATE keep DB/audit invariant', async () => {
  const f = await setup('FinalReference', (f) =>
    f.batch.scripts.push({
      id: 'change',
      name: 'change',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_COUNT.value===7) {var n=Number(instance.getVariant('bu')||0)+1;instance.setVariant('bu',n);instance.returnMap.put('BU_N',n);${f.table.id}_GROUP.value='404';} else if(${f.table.id}_COUNT.value===8) ${f.table.id}_GROUP.value='1';`,
    }),
  );
  let s = await f.enter();
  const original = [f.record(), f.record('2')];
  const journal = f.auditSnapshot();
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '7']) });
  expect(f.dialog(s).rows.every((row) => row.fieldStates?.[f.table.id + '.GROUP']?.invalid)).toBe(
    true,
  );
  expect(f.dialog(s).message).toContain('見つかりません');
  expect([f.record(), f.record('2')]).toEqual(original);
  expect(f.auditSnapshot()).toEqual(journal);
  // Restore valid keys before the next attempt so the reference-read itself succeeds;
  // the terminal rule must again be caught by final-value validation.
  const rows = f.dialog(s).rows;
  s = await f.button(s, 'UPDATE', {
    edits: rows.map((row) => ({
      key: row.key,
      revision: row.revision,
      values: { [f.table.id + '.GROUP']: '1' },
    })),
  });
  expect(f.dialog(s).message).toContain('見つかりません');
  expect([f.record(), f.record('2')]).toEqual(original);
  expect(f.auditSnapshot()).toEqual(journal);
  // Repair at BR() is not required: repairing the previously invalid draft in the
  // reply gives a clean new attempt, then verifies the existing event count.
  s = await f.button(s, 'UPDATE', {
    edits: f.dialog(s).rows.map((row) => ({
      key: row.key,
      revision: row.revision,
      values: { [f.table.id + '.COUNT']: '8', [f.table.id + '.GROUP']: '1' },
    })),
  });
  expect(s.result?.RETURN_CODE).toBe('20');
  expect(s.result?.BU_N).toBe(4); // Two attempts × two rows; no extra BU replay.
});

for (const acrossSelected of [false, true])
  test(`R10-RV02: final BU ${acrossSelected ? 'cross-selected' : 'self'} reference cycles are rejected and a corrected retry succeeds`, async () => {
    const f = await setup('FinalCycle', (f) => {
      f.table.fields.push({ ...newField('PARENT', 'Parent'), type: 'INTEGER', size: 8 });
      f.batch.columns.push({
        source: f.table.id + '.PARENT',
        caption: 'Parent',
        options: '',
        visible: true,
      });
      f.table.references.push({
        id: 'parent',
        alias: 'parent',
        target: f.table.id,
        fields: ['TENANT', 'PARENT'],
        targetFields: ['TENANT', 'ID'],
        displayFields: ['NOTE'],
        enforce: true,
        attributes: { Acyclic: 'true' },
      });
      f.batch.scripts.push({
        id: 'cycle',
        name: 'cycle',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `if(${f.table.id}_COUNT.value===7) ${f.table.id}_PARENT.value=${acrossSelected ? `(${f.table.id}_ID.value===1 ? 2 : 1)` : `${f.table.id}_ID.value`};`,
      });
    });
    let s = await f.enter();
    const original = [f.record(), f.record('2')];
    const journal = f.auditSnapshot();
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '7']) });
    expect(f.dialog(s).message).toContain('循環');
    expect(
      f.dialog(s).rows.every((row) => row.fieldStates?.[f.table.id + '.PARENT']?.invalid),
    ).toBe(true);
    expect([f.record(), f.record('2')]).toEqual(original);
    expect(f.auditSnapshot()).toEqual(journal);
    s = await f.button(s, 'UPDATE');
    expect(f.dialog(s).message).toContain('循環');
    expect([f.record(), f.record('2')]).toEqual(original);
    expect(f.auditSnapshot()).toEqual(journal);
    s = await f.button(s, 'UPDATE', {
      edits: f.dialog(s).rows.map((row) => ({
        key: row.key,
        revision: row.revision,
        values: { [f.table.id + '.COUNT']: '8', [f.table.id + '.PARENT']: null },
      })),
    });
    expect(s.result?.RETURN_CODE).toBe('20');
    expect(f.record().values[f.table.id + '.PARENT']).toBeNull();
  });

async function setupReferenceChain(collision: boolean, aliasNullable = false, composite = false) {
  return setup('AliasedChain' + collision + aliasNullable, (f) => {
    const countries = newTable(f.table.id + '_Countries', 'Country');
    countries.fields = [
      ...(composite
        ? [{ ...newField('TENANT', 'Tenant'), type: 'CHAR', size: 4, nullable: false }]
        : []),
      { ...newField('ID', 'Country'), type: 'CHAR', size: 8, nullable: false },
    ];
    countries.keys = [{ type: 'PK', fields: composite ? ['TENANT', 'ID'] : ['ID'] }];
    f.document.tables.push(countries);
    f.groups.fields.find((field) => field.id === 'CODE')!.nullable = aliasNullable;
    if (collision) {
      // A primary CODE must not supply category.CODE's value, type or nullability.
      f.table.fields.push({
        ...newField('CODE', 'Primary code'),
        size: 20,
        nullable: !aliasNullable,
      });
      f.batch.columns.push({
        source: f.table.id + '.CODE',
        caption: 'Primary code',
        options: '',
        visible: true,
      });
    }
    f.table.references.push({
      id: 'country',
      alias: 'country',
      target: countries.id,
      fields: composite ? ['category.TENANT', 'category.CODE'] : ['category.CODE'],
      targetFields: composite ? ['TENANT', 'ID'] : ['ID'],
      displayFields: [],
      enforce: true,
      attributes: {},
    });
    f.batch.columns.push({
      source: 'category.CODE',
      caption: 'Reference code',
      options: '',
      visible: true,
    });
    f.seed.scripts[0]!.text =
      `for(var code of ['US','CA','ABCDE']) {var c=instance.createTableOperator('Insert','${countries.id}');${composite ? "c.setValueOf('TENANT','2026');" : ''}c.setValueOf('ID',code);c.execute();}\n` +
      f.seed.scripts[0]!.text.replace('String(i)', "i===1?'US':'CA'")
        .replace("i===3?'2':'1'", "i===3?'CA':'US'")
        .replace(
          "op.setValueOf('COUNT',i);",
          "op.setValueOf('COUNT',i);" + (collision ? "op.setValueOf('CODE','XX');" : ''),
        );
    f.batch.scripts.push({
      id: 'finalAlias',
      name: 'finalAlias',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_COUNT.value>=5) {var n=Number(instance.getVariant('bu')||0)+1;instance.setVariant('bu',n);instance.returnMap.put('BU_N',n);} if(${f.table.id}_COUNT.value===7) category_CODE.value='404'; if(${f.table.id}_COUNT.value===9) category_CODE.value=''; if(${f.table.id}_COUNT.value===10) category_CODE.value='ABCDE';`,
    });
  });
}

for (const collision of [true, false])
  test(`R10-RV04: aliased chain ${collision ? 'with' : 'without'} primary name collision validates final scope and corrected retries`, async () => {
    const f = await setupReferenceChain(collision);
    let s = await f.enter();
    const original = [f.record(), f.record('2')];
    const journal = f.auditSnapshot();
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['6', '6']) });
    expect(f.dialog(s).message).toContain('全行');
    expect(f.dialog(s).rows.every((row) => row.values['category.CODE'] === 'US')).toBe(true);
    // Each mutation happens after the successful reference read, so only final
    // scope validation can reject it. ABCDE exists in the wider target key but
    // exceeds category.CODE's own size, not the primary CODE's size.
    for (const [count, message] of [
      ['7', '見つかりません'],
      ['10', '型・桁数'],
    ] as const) {
      s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, [count, count]) });
      expect(f.dialog(s).message).toContain(message);
      expect(f.dialog(s).rows.every((row) => row.fieldStates?.['category.CODE']?.invalid)).toBe(
        true,
      );
      if (collision)
        expect(
          f.dialog(s).rows.every((row) => !row.fieldStates?.[f.table.id + '.CODE']?.invalid),
        ).toBe(true);
      s = await f.button(s, 'UPDATE');
      expect(f.dialog(s).message).toContain(message);
      expect([f.record(), f.record('2')]).toEqual(original);
      expect(f.auditSnapshot()).toEqual(journal);
    }
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['8', '8']) });
    expect(f.dialog(s).message).toContain('全行');
    expect(
      f.dialog(s).rows.every((row) => row.fieldStates?.['category.CODE']?.invalid === false),
    ).toBe(true);
    expect([f.record(), f.record('2')]).toEqual(original);
    expect(f.auditSnapshot()).toEqual(journal);
    s = await f.button(s, 'UPDATE');
    expect(s.result?.RETURN_CODE).toBe('20');
    expect(s.result?.BU_N).toBe(14); // Seven attempts × two rows; no BU replay.
    expect(f.record().values[f.table.id + '.COUNT']).toBe('8');
    expect(f.record('2').values[f.table.id + '.COUNT']).toBe('8');
    expect(f.record('3').values[f.table.id + '.COUNT']).toBe('3');
    if (collision) expect(f.record().values[f.table.id + '.CODE']).toBe('XX');
    // Ordinary writes use the same scope-aware adapter, not an XF110-only fix.
    const before = f.record();
    f.store.writeApplicationRecord(f.id, f.edit.id, 'update', {
      definitionRevision: 1,
      key: before.key,
      revision: before.revision,
      values: { COUNT: '12' },
    });
    expect(f.record().values[f.table.id + '.COUNT']).toBe('12');
  });

for (const aliasNullable of [true, false])
  test(`R10-RV04: composite key uses aliased nullability (${aliasNullable}), not its primary namesake's`, async () => {
    const f = await setupReferenceChain(true, aliasNullable, true);
    let s = await f.enter();
    const original = [f.record(), f.record('2')];
    const journal = f.auditSnapshot();
    s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['9', '9']) });
    expect(f.dialog(s).message).toContain(aliasNullable ? '全行' : '入力してください');
    expect(f.dialog(s).rows.every((row) => row.values['category.CODE'] === '')).toBe(true);
    expect([f.record(), f.record('2')]).toEqual(original);
    expect(f.auditSnapshot()).toEqual(journal);
    s = await f.button(s, 'UPDATE');
    if (!aliasNullable) {
      expect(f.dialog(s).message).toContain('入力してください');
      expect([f.record(), f.record('2')]).toEqual(original);
      expect(f.auditSnapshot()).toEqual(journal);
      s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['8', '8']) });
    }
    expect(s.result?.RETURN_CODE).toBe('20');
    expect(s.result?.BU_N).toBe(aliasNullable ? 4 : 6);
  });

test('CHECK collects every typed/required/length field error, rolls back script effects and permits retry', async () => {
  const f = await setup('AllErrors', (f) => {
    f.batch.scripts.push({
      id: 'side',
      name: 'side',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_NOTE.value==='check-side') { var op=instance.createTableOperator('Update','${f.table.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('ID',3);op.setValueOf('NOTE','must rollback');op.execute();session.setAttribute('checkSide','discard'); } instance.returnMap.put('CHECK_SIDE',session.getAttribute('checkSide'));`,
    });
  });
  let s = await f.enter();
  const original = f.record('3');
  s = await f.reply(s, {
    action: 'batchCheck',
    edits: f.edits(s, ['1000', ''], ['x'.repeat(21), 'check-side']),
  });
  const d = f.dialog(s);
  expect(d.rows[0]!.fieldStates?.[f.table.id + '.COUNT']?.invalid).toBe(true);
  expect(d.rows[0]!.fieldStates?.[f.table.id + '.NOTE']?.invalid).toBe(true);
  expect(d.rows[1]!.fieldStates?.[f.table.id + '.COUNT']?.invalid).toBe(true);
  expect(f.record('3')).toEqual(original);
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['5', '6'], ['fixed', 'fixed']) });
  expect(f.dialog(s).message).toContain('全行');
  expect(
    f
      .dialog(s)
      .rows.every((r) => Object.values(r.fieldStates ?? {}).every((state) => !state.invalid)),
  ).toBe(true);
  s = await f.button(s, 'UPDATE');
  expect(s.result?.RETURN_CODE).toBe('20');
  expect(s.result?.CHECK_SIDE).toBe('discard');
});

test('BU reference stages, original primary values, dynamic constraints and missing references', async () => {
  const f = await setup('Events', (f) => {
    const field = f.table.id + '_COUNT';
    f.batch.scripts = ['BR()', 'BR(category)', 'AR(category)', 'AR()'].map((phase, i) => ({
      id: 'p' + i,
      name: 'p' + i,
      event: 'BU',
      phase,
      attributes: {},
      text: `instance.setVariant('trace',(instance.getVariant('trace')||'')+'${i}');instance.returnMap.put('TRACE',instance.getVariant('trace'));${i === 3 ? `${field}.setValueList(['1','2','7']);if(${field}.value===9) ${field}.setError('nine forbidden');instance.returnMap.put('OLD_COUNT',String(${field}.oldValue));` : ''}`,
    }));
  });
  let s = await f.enter();
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['9', '8']) });
  expect(f.dialog(s).rows.every((r) => r.fieldStates?.[f.table.id + '.COUNT']?.invalid)).toBe(true);
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '7']) });
  expect(f.dialog(s).message).toContain('全行');
  s = await f.button(s, 'UPDATE');
  expect(s.result?.RETURN_CODE).toBe('20');
  // NEXT does BU/BR() and BU/AR(); CHECK/UPDATE run all reference phases.
  expect(s.result?.TRACE).toBe('0303012301230123012301230123');
  expect(s.result?.OLD_COUNT).toBe('1');
  const g = await setup('MissingReference');
  let missing = await g.enter();
  const row = g.dialog(missing).rows[1]!;
  missing = await g.reply(missing, {
    action: 'batchCheck',
    edits: [{ key: row.key, revision: row.revision, values: { [g.table.id + '.GROUP']: '404' } }],
  });
  expect(g.dialog(missing).rows[1]!.fieldStates?.[g.table.id + '.GROUP']?.error).toContain(
    '見つかりません',
  );
  expect(g.record().values[g.table.id + '.GROUP']).toBe('1');
  const targets = g.dialog(missing).rows;
  missing = await g.reply(missing, {
    action: 'batchCheck',
    edits: targets.map((row, index) => ({
      key: row.key,
      revision: row.revision,
      values:
        index === 0
          ? { [g.table.id + '.GROUP']: 'too-long' }
          : { [g.table.id + '.GROUP']: '1', [g.table.id + '.COUNT']: '1000' },
    })),
  });
  expect(g.dialog(missing).rows[0]!.fieldStates?.[g.table.id + '.GROUP']?.invalid).toBe(true);
  expect(g.dialog(missing).rows[1]!.fieldStates?.[g.table.id + '.COUNT']?.invalid).toBe(true);
  missing = await g.reply(missing, { cancel: true });
  expect(missing.result?.RETURN_CODE).toBe('21');
});

test('uniqueness across edited rows and stored unselected records prevents any update', async () => {
  const f = await setup('Unique', (f) => f.table.keys.push({ type: 'SK', fields: ['NOTE'] }));
  let s = await f.enter();
  s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['5', '6'], ['same', 'same']) });
  expect(f.dialog(s).rows.every((r) => r.fieldStates?.[f.table.id + '.NOTE']?.invalid)).toBe(true);
  expect(f.record().values[f.table.id + '.COUNT']).toBe('1');
  s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['5', '6'], ['row3', 'good']) });
  expect(f.dialog(s).message).toContain('重複');
  s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['5', '6'], ['two', 'one']) });
  expect(s.result?.RETURN_CODE).toBe('20');
});

for (const explicitCommit of [false, true])
  test(`later AU exception coherently rolls back rows/effects (prior explicit commit=${explicitCommit})`, async () => {
    const f = await setup('AfterFailure' + explicitCommit, (f) => {
      const audit = newTable('Audit', 'Audit');
      audit.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', nullable: false }];
      audit.keys = [{ type: 'PK', fields: ['ID'] }];
      f.document.tables.push(audit);
      f.document.functions.push(newFunction('AuditList', audit, 'XF100'));
      f.batch.scripts.push({
        id: 'au',
        name: 'au',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `var op=instance.createTableOperator('Insert','Audit');op.setValueOf('ID',${f.table.id}_ID.value);op.execute();if(${f.table.id}_ID.value===2) { ${explicitCommit ? 'instance.commit();' : ''} } else throw Error('later failure');`,
      });
    });
    let s = await f.enter();
    const one = f.record(),
      two = f.record('2');
    const journal = f.auditSnapshot();
    s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['5', '6']) });
    expect(s.result?.RETURN_CODE).toBe('99');
    expect(f.record()).toEqual(one);
    if (explicitCommit) {
      expect(f.record('2').values[f.table.id + '.COUNT']).toBe('5');
      expect(f.record('2').revision).not.toBe(two.revision);
    } else {
      expect(f.record('2')).toEqual(two);
      expect(f.auditSnapshot()).toEqual(journal);
    }
    const audit = f.store.applicationList(f.id, 'AuditList', {}, 'owner');
    expect(audit.records.map((r) => r.key.ID)).toEqual(explicitCommit ? ['2'] : []);
  });

for (const operation of ['Update', 'Delete'])
  test(`whole selected set catches ${operation} of untouched later row, rolls back and allows restore/retry`, async () => {
    const f = await setup('Conflict' + operation, (f) =>
      f.batch.scripts.push({
        id: 'au',
        name: 'au',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `if(${f.table.id}_ID.value===2 && ${f.table.id}_COUNT.value===5) {var op=instance.createTableOperator('${operation}','${f.table.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('ID',1);${operation === 'Update' ? "op.setValueOf('NOTE','conflict');" : ''}op.execute();}`,
      }),
    );
    let s = await f.enter();
    const before = f.record();
    const row = f.dialog(s).rows[0]!;
    s = await f.button(s, 'UPDATE', {
      edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.COUNT']: '5' } }],
    });
    expect(f.dialog(s).message).toMatch(/変更|見つかりません/);
    expect(f.record()).toEqual(before);
    expect(f.record('2').values[f.table.id + '.COUNT']).toBe('2');
    expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
    s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['7', '7']) });
    expect(s.result?.RETURN_CODE).toBe('20');
  });

test('CHECK rejects explicit commit without leaking business changes; cancel remains 21', async () => {
  const f = await setup('CheckCommit', (f) =>
    f.batch.scripts.push({
      id: 'commit',
      name: 'commit',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_COUNT.value===7) instance.commit();`,
    }),
  );
  let s = await f.enter();
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '7']) });
  expect(s.result?.RETURN_CODE).toBe('99');
  expect(s.result).not.toHaveProperty('RETURN_MESSAGE');
  expect(s.logs.join('\n')).toContain('確定できません');
  expect(f.record().values[f.table.id + '.COUNT']).toBe('1');
  s = await f.enter();
  s = await f.reply(s, { cancel: true });
  expect(s.result?.RETURN_CODE).toBe('21');
});

test('validation reference reads snapshot their own old values and retain row-scoped primary old values', async () => {
  const f = await setup('ReferenceOld', (f) => {
    f.batch.scripts = [
      {
        id: 'key',
        name: 'key',
        event: 'BU',
        phase: 'BR(category)',
        attributes: {},
        text: `if(${f.table.id}_COUNT.value===7) ${f.table.id}_GROUP.value='2';`,
      },
      {
        id: 'ref',
        name: 'ref',
        event: 'BU',
        phase: 'AR(category)',
        attributes: {},
        text: `if(${f.table.id}_COUNT.value===7) {if(category_NAME.oldValue!=='Beta'||category_NAME.isValueChanged()) throw Error('reference old missing');category_NAME.value='calculated';if(!category_NAME.isValueChanged()) throw Error('reference change missing');}`,
      },
      {
        id: 'au',
        name: 'au',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `instance.returnMap.put('OLD_PRIMARY',String(${f.table.id}_COUNT.oldValue));`,
      },
    ];
  });
  let s = await f.enter();
  s = await f.reply(s, { action: 'batchCheck', edits: f.edits(s, ['7', '7']) });
  expect(f.dialog(s).message).toContain('全行');
  s = await f.button(s, 'UPDATE');
  expect(s.result?.RETURN_CODE).toBe('20');
  expect(s.result?.OLD_PRIMARY).toBe('1');
  expect(f.record().values[f.table.id + '.GROUP']).toBe('2');
});

test('251 retained targets are one UPDATE set, including untouched/off-page rows', async () => {
  const f = await setup('LargeUpdate', (f) => {
    f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=251;');
    f.batch.scripts.push({
      id: 'au',
      name: 'au',
      event: 'AU',
      phase: '',
      attributes: {},
      text: "var n=Number(instance.getVariant('n')||0)+1;instance.setVariant('n',n);instance.returnMap.put('N',n);",
    });
  });
  let s = await f.start();
  s = await f.reply(s, {
    action: 'batchQuery',
    query: { offset: 0, search: '', direction: 'asc' },
  });
  s = await f.reply(s, {
    action: 'batchQuery',
    query: executeQuerySchema.parse({ ...f.dialog(s).query, readAll: true }),
  });
  const page = f.dialog(s).page!;
  // The explicitly completed retained read list is offered; main visible pages do not constrain this set.
  const all = [...page.records];
  for (let offset = 50; offset < 251; offset += 50) {
    s = await f.reply(s, { action: 'batchQuery', query: { offset, search: '', direction: 'asc' } });
    all.push(...f.dialog(s).page!.records);
  }
  s = await f.button(s, 'NEXT', {
    selections: all.map(({ key, revision }) => ({ key, revision })),
  });
  expect(f.dialog(s).rows).toHaveLength(251);
  const last = f.dialog(s).rows[250]!;
  expect(() =>
    f.reply(s, {
      action: 'batchCheck',
      edits: [{ key: { TENANT: '2026', ID: '999' }, revision: last.revision, values: {} }],
    }),
  ).toThrow('編集対象');
  expect(() =>
    f.reply(s, {
      action: 'batchCheck',
      edits: [{ key: last.key, revision: 'forged', values: {} }],
    }),
  ).toThrow('編集対象');
  s = await f.button(s, 'UPDATE', {
    edits: [
      {
        key: last.key,
        revision: last.revision,
        values: { [f.table.id + '.NOTE']: 'off-page update' },
      },
    ],
  });
  expect(s.result?.RETURN_CODE).toBe('20');
  expect(s.result?.N).toBe(251);
  expect(f.record('1').values[f.table.id + '.NOTE']).toBe('off-page update');
});

test('BU detects a changed untouched target before any detail writes and rolls back its side effect', async () => {
  const f = await setup('BeforeConflict', (f) =>
    f.batch.scripts.push({
      id: 'bu',
      name: 'bu',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `if(${f.table.id}_COUNT.value===7 && ${f.table.id}_ID.value===2) {var op=instance.createTableOperator('Update','${f.table.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('ID',1);op.setValueOf('NOTE','changed by BU');op.execute();}`,
    }),
  );
  let s = await f.enter();
  const journal = f.auditSnapshot();
  const row = f.dialog(s).rows[0]!;
  s = await f.button(s, 'UPDATE', {
    edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.COUNT']: '7' } }],
  });
  expect(f.dialog(s).message).toContain('再検索');
  expect(f.auditSnapshot()).toEqual(journal);
  s = await f.button(s, 'UPDATE', { edits: f.edits(s, ['6', '6']) });
  expect(s.result?.RETURN_CODE).toBe('20');
});
