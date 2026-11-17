import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionReply, ExecutionState } from '@xtea/model';
import {
  inputDialogHeaderDetailReportFixture,
  type InputHeaderDetailDesign,
} from '../../../tests/fixtures/input-dialog-header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function harness(design: InputHeaderDetailDesign = 'Web', preview = false) {
  const f = inputDialogHeaderDetailReportFixture(design);
  if (preview) {
    const parameters = Object.entries(f.key)
      .map(
        ([key, value]) => `instance.parmMap.put(${JSON.stringify(key)},${JSON.stringify(value)});`,
      )
      .join('');
    f.document.tables.find((t) => t.id === f.effects.id)!.scripts = [
      {
        id: 'preview',
        name: 'preview',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(${f.effects.id}_ID.value===200){${parameters}session.executeFunction('${f.report.id}',instance.parmMap);}`,
      },
    ];
    f.document.functions.find((fn) => fn.id === f.root.id)!.scripts[0]!.text = `
      var e=instance.createTableEvaluator('${f.effects.id}');e.setValueOf('${f.effects.id}_ID',200);e.setValueOf('${f.effects.id}_TEXT','preview');
      if(e.insert(true)!==0)throw Error('preview count');instance.commit();
    `;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's23-input390-')));
  const id = store.create({ name: design + ' Input390' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [functionId, values] of [
    [f.edit.id, { ...f.key, TITLE: 'Input390 header', LOOKUP: 'P' }],
    [f.partyEdit, { CODE: 'P', LABEL: 'Reference party' }],
    ...[1, 2].map(
      (seq) =>
        [
          f.lineEdit.id,
          { OWNER: 'one', SEQ: String(seq), TITLE: 'Entry ' + seq, LOOKUP: 'P' },
        ] as const,
    ),
  ] as const)
    store.writeApplicationRecord(id, functionId, 'create', { definitionRevision: 1, values });
  const start = (direct = false) =>
    store.startExecution(
      id,
      direct ? f.report.id : f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
  const reply = (s: ExecutionState, patch: Partial<ExecutionReply> = {}, owner = 'owner') =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        values: {},
        cancel: false,
        ...patch,
      },
      owner,
    );
  const accepted = async (s: ExecutionState, patch: Partial<ExecutionReply> = {}) => {
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    const next = await reply(s, patch);
    expect(await reply(s, patch)).toEqual(next);
    expect(() => reply(s, { ...patch, values: { unknown: 'changed replay' } })).toThrow('異なる');
    expect(store.executionState(id, next.id, 'owner')).toEqual(next);
    return next;
  };
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY rowid',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        session: store.activeApplication(id, 'owner').session.attributes,
      };
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, start, reply, accepted, snapshot };
}
type Harness = ReturnType<typeof harness>;
function headerMemory(
  h: Harness,
  index: number,
  { complete = false, preview = false, prompt = false, tail = false } = {},
) {
  const memory: Record<string, string> = preview ? {} : { Input3901: 'parent' };
  for (let i = 0; i <= index; i++) {
    const stage = h.stages[i]!;
    const match = /^(Header|Block([12])) row ([12]) /.exec(stage)!;
    const effect =
      (match[1] === 'Header' ? 5000 : Number(match[2]) * 1000) +
      Number(match[3]) * 100 +
      (i % 5) * 2;
    memory['Input390' + effect] = stage;
    if (i < index || complete) memory['Input390' + (effect + 1)] = 'after ' + stage;
  }
  if (prompt) memory.ReportInput100 = 'prompt';
  if (tail) memory.Input3902 = 'tail';
  return memory;
}
function wait(h: Harness, s: ExecutionState, index: number) {
  expect(s.status, s.error).toBe('waiting');
  expect(s.pending!.dialog).toMatchObject({
    kind: 'input',
    title: h.stages[index],
    width: 700,
    messageHeight: 75,
  });
  expect(s.outputs).toBeUndefined();
}
async function prompt(h: Harness, s: ExecutionState, code = 'draft') {
  s = await h.accepted(s, {
    action: 'inputPrompt',
    source: '0',
    values: { '0': code, '1': '2.25' },
  });
  expect(s.pending!.dialog.title, s.error).toBe('Report input prompt');
  return s;
}
async function exchange(h: Harness, s: ExecutionState) {
  s = await prompt(h, s);
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[0]!.value).toBe('draft');
  s = await prompt(h, s);
  s = await h.accepted(s, { action: 'inputPrompt', source: '0', values: { '0': 'nested draft' } });
  expect(s.pending!.dialog.title).toBe('Report nested input');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[0]!.value).toBe('nested draft');
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  s = await h.accepted(s, { values: { '0': 'chosen' } });
  s = await h.accepted(s);
  expect(s.pending!.dialog.fields.map((field) => field.value)).toEqual([
    'chosen',
    '0.00',
    '2024-02-29',
    { tag: 'original' },
    false,
    '',
    'returned',
    'fixed',
    '12',
    '日本語',
    'line 1\nline 2',
  ]);
  return s;
}

for (const design of ['Web', 'Modern', 'Legacy'] as const)
  for (const direct of [false, true])
    test(`S23 XF390 ${design} ${direct ? 'direct' : 'child'}: typed fields/nested prompts at every header/detail phase, independent rows/blocks, restore/replay/forgery and real output`, async () => {
      const h = harness(design);
      const before = h.snapshot();
      let s = await h.start(direct);
      for (let i = 0; i < h.stages.length; i++) {
        wait(h, s, i);
        expect(h.snapshot()).toEqual(before);
        for (const bad of [
          { values: { '0': 'x'.repeat(41) } },
          { values: { '1': '1.234' } },
          { values: { '1': '123456789.00' } },
          { values: { '2': '2023-02-29' } },
          { values: { '6': 'forged' }, cancel: true },
          { values: { '7': 'forged' } },
          { values: { '3': false }, inputItems: { '3': 0 } },
          { action: 'inputPrompt' as const, source: '6' },
          { values: { unknown: 'forged' } },
          { stepId: randomUUID() },
        ]) {
          expect(() => h.reply(s, bad)).toThrow();
          expect(h.store.executionState(h.id, s.id, 'owner')).toEqual(s);
        }
        expect(() => h.reply(s, {}, 'intruder')).toThrow();
        s = await exchange(h, s);
        expect(h.snapshot()).toEqual(before);
        s = await h.accepted(s, { values: { '1': '2.25' } });
      }
      const checkpoint = h.snapshot();
      const effects = h.stages.length * 2 + (direct ? 0 : 1);
      expect(checkpoint.tables[2]).toHaveLength(effects);
      expect(checkpoint.history.length - before.history.length).toBe(effects);
      expect(checkpoint.versions.length - before.versions.length).toBe(effects);
      expect(checkpoint.tables.filter((_, i) => i !== 2)).toEqual(
        before.tables.filter((_, i) => i !== 2),
      );
      expect(s.commits).toBe(1);
      if (!direct) {
        expect(s.pending!.dialog.title).toBe('Caller after Input390');
        s = await h.accepted(s);
        expect(s.commits).toBe(2);
      }
      expect(s.status, s.error).toBe('completed');
      const result = direct ? s.result! : (s.result!.INPUTS as Record<string, unknown>);
      for (const stage of h.stages)
        expect(result[stage]).toEqual({
          code: 'chosen',
          amount: 2.25,
          date: '2024-02-29',
          flag: false,
          empty: '',
          locked: 'returned',
          padded: '0012',
          kanji: '日本語',
          text: 'line 1\nline 2',
          choice: { tag: 'original' },
          choiceText: 'Original',
        });
      expect(s.outputs).toHaveLength(1);
      const pdf = await inspectPdf(
        h.store.executionOutput(h.id, s.id, s.outputs![0]!.id, 'owner').bytes,
      );
      expect(pdf.text).toContain('Input390 header / Reference party');
      expect(pdf.text).toContain('Entry 1');
      expect(pdf.text).toContain('Entry 2');
    });

for (const index of [0, 5, 15]) {
  for (const failure of ['decline', 'exception', 'abort'] as const)
    test(`S23 XF390 stage ${index} ${failure}: retained header/detail nested cancellation rolls back SQL/audit/version/Session/output without repeated effects`, async () => {
      const h = harness();
      const before = h.snapshot();
      let s = await h.start();
      for (let i = 0; i < index; i++) s = await h.accepted(s);
      wait(h, s, index);
      if (failure === 'abort') {
        s = await prompt(h, s);
        s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
        const prior = s;
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
        expect(() => h.reply(prior)).toThrow();
      } else {
        s = await h.accepted(
          s,
          failure === 'decline' ? { cancel: true } : { values: { '0': 'reject' } },
        );
        expect(s.pending?.dialog.title, s.error).toBe('Caller after Input390');
        expect(s.logs.join('\n')).toContain(
          'Input390 ' + (failure === 'decline' ? 'declined' : 'rejected'),
        );
        expect(h.snapshot()).toEqual(before); // Retained caller wait is not yet published.
        s = await h.store.cancelExecution(h.id, s.id, 'owner');
        expect(s.status).toBe('cancelled');
      }
      expect(h.snapshot()).toEqual({
        ...before,
        session: headerMemory(h, index, { tail: failure !== 'abort' }),
      });
      expect(s.outputs ?? []).toEqual([]);
    });
  for (const operation of ['commit', 'rollback', 'normal99', 'explode'] as const)
    test(`S23 XF390 stage ${index} nested prompt ${operation}: restored parent, shared explicit checkpoint and later decline`, async () => {
      const h = harness();
      const before = h.snapshot();
      let s = await h.start();
      for (let i = 0; i < index; i++) s = await h.accepted(s);
      s = await prompt(h, s, operation);
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s);
      wait(h, s, index);
      expect(s.pending!.dialog.fields[0]!.value).toBe(operation);
      expect(s.pending!.dialog.fields[6]!.value).toBe(
        operation === 'normal99' || operation === 'explode' ? 'trusted' : 'returned',
      );
      // XF000.java:349–357,579–627: returned99 suppresses GET; logs retain diagnosis.
      if (operation === 'explode')
        expect(s.logs.join(' ')).toContain('report input prompt exploded');
      const checkpoint = h.snapshot();
      if (operation === 'commit') {
        expect(checkpoint.tables[2]).toHaveLength(3 + index * 2);
        expect(checkpoint.history.length - before.history.length).toBe(3 + index * 2);
        expect(checkpoint.versions.length - before.versions.length).toBe(3 + index * 2);
        expect(checkpoint.session.ReportInput100).toBe('prompt');
      } else expect(checkpoint).toEqual(before);
      s = await h.accepted(s, { cancel: true });
      expect(s.pending?.dialog.title, s.error).toBe('Caller after Input390');
      expect(s.logs.join('\n')).toContain('Input390 declined');
      expect(h.snapshot()).toEqual(checkpoint);
      s = await h.store.cancelExecution(h.id, s.id, 'owner');
      expect(s.status).toBe('cancelled');
      expect(h.snapshot()).toEqual({
        ...checkpoint,
        session: headerMemory(h, index, { prompt: true, tail: true }),
      });
      expect(s.outputs ?? []).toEqual([]);
    });
}

test('S23 XF390 full empty/zero/date/candidate/boolean semantics in header and both two-row detail bindings', async () => {
  const h = harness();
  let s = await h.start(true);
  for (let index = 0; index < h.stages.length; index++) {
    wait(h, s, index);
    s = await h.accepted(s, {
      values: { '0': '', '1': '', '2': '', '3': false, '4': true, '5': '', '8': '0' },
      inputItems: { '3': 1 },
    });
  }
  expect(s.status, s.error).toBe('completed');
  for (const stage of h.stages)
    expect(s.result![stage]).toMatchObject({
      code: '',
      amount: 0,
      date: null,
      choice: false,
      choiceText: 'False',
      flag: true,
      empty: '',
      padded: '0000',
    });
});

for (const operation of ['commit', 'rollback', 'normal99'] as const)
  test(`S23 XF390 atomic Evaluator CHECK with nested typed ${operation} prompts in header and both blocks cannot leak checkpoints/effects/outputs`, async () => {
    const h = harness('Modern', true);
    const before = h.snapshot();
    let s = await h.start();
    for (let index = 0; index < h.stages.length; index++) {
      wait(h, s, index);
      if ([0, 5, 15].includes(index)) {
        s = await prompt(h, s, operation);
        s = await h.accepted(s);
        wait(h, s, index);
        expect(s.pending!.dialog.fields[0]!.value).toBe(operation);
        expect(s.commits).toBe(0);
        if (operation !== 'normal99')
          expect(s.pending!.dialog.message).toContain(
            'TableEvaluatorの更新ルール内では取引の確定・取消はできません',
          );
      }
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s);
    }
    expect(s.status, s.error).toBe('completed');
    expect(s.commits).toBe(1);
    expect(s.outputs ?? []).toEqual([]);
    expect(h.snapshot()).toEqual({
      ...before,
      session: headerMemory(h, h.stages.length - 1, {
        complete: true,
        preview: true,
        prompt: true,
      }),
    });
  });

test('S23 XF390 child-close checkpoint remains durable after caller cancellation; retained private report output is discarded', async () => {
  const h = harness('Modern');
  const before = h.snapshot();
  let s = await h.start();
  for (let i = 0; i < h.stages.length; i++) s = await h.accepted(s);
  expect(s.pending!.dialog.title, s.error).toBe('Caller after Input390');
  const checkpoint = h.snapshot();
  expect(checkpoint.tables[2]).toHaveLength(51);
  expect(checkpoint.history.length - before.history.length).toBe(51);
  expect(checkpoint.versions.length - before.versions.length).toBe(51);
  expect(s.commits).toBe(1);
  s = await h.store.cancelExecution(h.id, s.id, 'owner');
  expect(s.status).toBe('cancelled');
  expect(h.snapshot()).toEqual({
    ...checkpoint,
    session: { ...checkpoint.session, Input3902: 'tail' },
  });
  expect(s.outputs ?? []).toEqual([]);
});
