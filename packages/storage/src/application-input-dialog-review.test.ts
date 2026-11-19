import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  ApplicationDefinition,
  BatchDialog,
  ExecutionReply,
  ExecutionState,
} from '@xtea/model';
import {
  inputCancelReviewFixture,
  inputLongReviewFixture,
  inputObjectReviewFixture,
} from '../../../tests/fixtures/input-dialog-review';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(definition: ApplicationDefinition) {
  const doc = definition.documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-input-review-')));
  const id = store.create({ name: 'Dialog review' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const start = (fn: string, parameters = {}) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const restore = (s: ExecutionState) => {
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    return s;
  };
  const accepted = async (s: ExecutionState, input: Partial<ExecutionReply> = {}) => {
    restore(s);
    const next = await reply(s, input);
    expect(await reply(s, input)).toEqual(next);
    return restore(next);
  };
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: doc.tables.map((t) =>
          db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, doc.id, t.id)) + ' ORDER BY rowid')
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
  return { store, id, start, reply, restore, accepted, snapshot };
}

for (const owner of ['atomic', 'preview'] as const)
  for (const menu of [false, true])
    test(`RV-S23-01: ${owner} normal99${menu ? '+MENU' : ''} preserves parent boundary and is not a prompt exception`, async () => {
      const f = inputCancelReviewFixture(owner, 'Normal99_' + owner + '_' + menu);
      const h = setup(f.definition);
      if (owner === 'preview') expect((await h.start(f.batch.seed.id)).status).toBe('completed');
      const before = h.snapshot();
      let s = await h.start(f.startId, { MODE: 'save' });
      if (owner === 'preview') {
        s = await h.reply(s, {
          action: 'batchQuery',
          query: { offset: 0, direction: 'asc', search: '' },
        });
        const d = s.pending!.dialog as BatchDialog;
        const row = d.page!.records.find((r) => r.key.ID === '1')!;
        s = await h.reply(s, {
          action: 'batchButton',
          source: d.buttons.find((b) => b.action === 'NEXT')!.id,
          selections: [{ key: row.key, revision: row.revision }],
        });
        const edit = s.pending!.dialog as BatchDialog;
        s = await h.reply(s, {
          action: 'batchCheck',
          edits: edit.rows.map((r) => ({
            key: r.key,
            revision: r.revision,
            values: { [f.batch.table.id + '.COUNT']: '12' },
          })),
        });
      }
      const title = owner === 'atomic' ? 'Before mutation input' : 'Preview mutation input';
      expect(s.pending?.dialog.title, s.error).toBe(title);
      const message = s.pending!.dialog.message;
      s = await h.accepted(s, {
        action: 'inputPrompt',
        source: '0',
        values: { '0': menu ? 'menu' : 'accepted draft' },
      });
      expect(s.pending?.dialog.title, s.error).toBe('Normal cancel child');
      expect(h.snapshot()).toEqual(before);
      s = await h.accepted(s, { cancel: true });
      expect(s.logs.some((log) => log.includes('候補の呼出を終了しました'))).toBe(false);
      expect(h.snapshot()).toEqual(
        menu
          ? {
              ...before,
              session: {
                ...before.session,
                ...(owner === 'atomic'
                  ? { InputWaitPhase: 'Before' }
                  : { PreviewParent: 'pending' }),
                CancelledPromptEffect: 'discard',
              },
            }
          : before,
      );
      if (!menu) {
        expect(s.pending?.dialog.title, s.error).toBe(title);
        expect(s.pending!.dialog.message).toBe(message);
        expect(s.pending!.dialog.fields[0]!.value).toBe('accepted draft');
        s = await h.accepted(s);
        if (owner === 'atomic') {
          expect(s.pending?.dialog.title, s.error).toBe('After mutation input');
          s = await h.accepted(s);
          expect(s.status, s.error).toBe('completed');
          const after = h.snapshot();
          expect(after.tables.at(-1)).toMatchObject([
            { ID: 1, VALUE: '2.25', TEXT: 'accepted draft' },
          ]);
          expect(after.history.length - before.history.length).toBe(1);
          expect(after.versions.length - before.versions.length).toBe(1);
          expect(after.session.InputWaitPhase).toBe('After');
          expect(after.session.CancelledPromptEffect).toBe('discard');
        }
      } else if (owner === 'atomic') {
        expect(s.status, s.error).toBe('completed');
        expect(s.result?.RETURN_CODE).toBe('99');
        expect(s.logs.join('\n')).toContain('Input declined');
      }
      if (owner === 'preview') {
        expect(s.pending?.dialog.kind, s.error).toBe('batch');
        const previewSnapshot = {
          ...before,
          session: {
            ...before.session,
            PreviewParent: 'pending',
            CancelledPromptEffect: 'discard',
          },
        };
        expect(h.snapshot()).toEqual(previewSnapshot);
        s = await h.accepted(s, { cancel: true });
        expect(s.status, s.error).toBe('completed');
        expect(s.result).toMatchObject({
          REQUEST: menu ? -1 : 0,
          CODE: menu ? 'menu' : 'accepted draft',
        });
        expect(h.snapshot()).toEqual(previewSnapshot);
      }
    });

test('RV-S23-03: exact Long GET preserves cancel, restore/replay, re-PUT and original candidate identity', async () => {
  const f = inputLongReviewFixture('ExactLongTransfer');
  const h = setup(f.definition);
  const before = h.snapshot();
  let s = await h.start(f.root.id, f.parameters);
  expect(s.pending?.dialog.title, s.error).toBe('Long parent');
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  expect(s.pending?.dialog.title, s.error).toBe('Long child');
  expect(s.pending!.dialog.fields[0]!.value).toBe('9007199254740993');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending?.dialog.title, s.error).toBe('Long parent');
  expect(s.pending!.dialog.fields[1]).toMatchObject({
    value: { $xteaLong: '9007199254740993' },
    itemIndex: 0,
  });
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  s = await h.accepted(s);
  expect(s.pending?.dialog.title, s.error).toBe('Long parent');
  expect(s.pending!.dialog.fields[1]).toMatchObject({
    value: { $xteaLong: '9007199254740995' },
    itemIndex: 1,
  });
  expect(s.pending!.dialog.fields[2]).toMatchObject({ value: '9007199254740995', itemIndex: 1 });
  expect(s.pending!.dialog.message).toBe('');
  // Browser values cannot substitute rounded numbers, text, unknown Longs or a forged index.
  for (const input of [
    { values: { '1': 9007199254740996 } },
    { values: { '1': '9007199254740995' } },
    { values: { '1': { $xteaLong: '9007199254740996' } } },
    { inputItems: { '1': 0 }, values: { '1': { $xteaLong: '9007199254740995' } } },
  ]) {
    expect(() => h.reply(s, input)).toThrow();
    h.restore(s);
  }
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  expect(s.pending?.dialog.title, s.error).toBe('Long child');
  expect(s.pending!.dialog.fields[0]!.value).toBe('9007199254740995');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[1]!.itemIndex).toBe(1);
  s = await h.accepted(s);
  expect(s.pending?.dialog.title, s.error).toBe('Long repeat');
  s = await h.accepted(s, { cancel: true });
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toMatchObject({
    LONG: { $xteaLong: '9007199254740995' },
    LABEL: 'Second Long',
    TEXT: '9007199254740995',
  });
  expect(h.snapshot()).toEqual(before);
});

test('RV-S23-02: Object candidate PUT/GET preserves cancellation, restore/replay and original guest candidate identity', async () => {
  const f = inputObjectReviewFixture('ObjectTransfer');
  const h = setup(f.definition);
  const before = h.snapshot();
  let s = await h.start(f.root.id);
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  expect(s.pending?.dialog.title, s.error).toBe('Object child');
  expect(s.pending!.dialog.message).toContain('"code":7');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending?.dialog.title, s.error).toBe('Object parent');
  expect(s.pending!.dialog.fields[1]!.value).toEqual({ code: 7, parts: [false, 0, ''] });
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  s = await h.accepted(s);
  expect(s.pending?.dialog.title, s.error).toBe('Object parent');
  expect(s.pending!.dialog.fields[1]).toMatchObject({
    value: { code: 8, parts: [false, 0, ''] },
    itemIndex: 1,
  });
  expect(() => h.reply(s, { values: { '1': { code: 999 } } })).toThrow();
  h.restore(s);
  s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
  expect(s.pending?.dialog.title, s.error).toBe('Object child');
  expect(s.pending!.dialog.message).toContain('"code":8');
  s = await h.accepted(s, { cancel: true });
  expect(s.pending!.dialog.fields[1]!.itemIndex).toBe(1);
  s = await h.accepted(s);
  expect(s.pending?.dialog.title, s.error).toBe('Object repeat');
  s = await h.accepted(s, { cancel: true });
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toMatchObject({
    OBJECT: { code: 8, parts: [false, 0, ''] },
    LABEL: 'Second object',
  });
  expect(h.snapshot()).toEqual(before);
});

for (const committed of [false, true])
  test(`RV-S23-01: outside atomic/preview owners normal99 still rolls back shared pending work, preserving prior commits (${committed})`, async () => {
    const f = executionFixture('Ordinary99_' + committed);
    f.root.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();
      session.setAttribute('OrdinaryParent','parent');${committed ? 'instance.commit();' : ''}
      var d=session.getInputDialog();var field=d.addField('Code','ALPHA',0,'code');field.setValue('retained');
      field.setPrompter('${f.child.id}','','','CODE','code');d.setMessage('ordinary message');d.request('Ordinary parent');
      instance.returnMap.put('CODE',field.getValue());instance.commit();
    `;
    f.child.scripts[0]!.text = `
      var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',2);op.setValueOf('COUNT',2);op.execute();
      session.setAttribute('OrdinaryChild','discard');var d=session.getInputDialog();d.request('Ordinary child');
      instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('CODE','ignore');
    `;
    const h = setup(f.definition);
    let s = await h.start(f.root.id);
    s = await h.accepted(s, { action: 'inputPrompt', source: '0' });
    expect(s.pending?.dialog.title, s.error).toBe('Ordinary child');
    s = await h.accepted(s, { cancel: true });
    expect(s.pending?.dialog.title, s.error).toBe('Ordinary parent');
    expect(s.pending!.dialog.message).toBe('ordinary message');
    s = await h.accepted(s);
    expect(s.status, s.error).toBe('completed');
    expect(s.result?.CODE).toBe('retained');
    const after = h.snapshot();
    expect(after.tables[0]!.map((r) => r.ID)).toEqual(committed ? [1] : []);
    expect(after.history).toHaveLength(committed ? 1 : 0);
    expect(after.versions).toHaveLength(committed ? 1 : 0);
    expect(after.session.OrdinaryParent).toBe('parent');
    expect(after.session.OrdinaryChild).toBe('discard');
  });
