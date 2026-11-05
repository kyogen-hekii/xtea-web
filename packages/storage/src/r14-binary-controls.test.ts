import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, type ExecutionReply, type ExecutionState, type RecordDialog } from '@xtea/model';
import { recordExecutionFixture } from '../../../tests/fixtures/record-execution';
import { ProjectStore } from './index';

for (const type of ['BYTEA', 'BINARY', 'BLOB']) {
  for (const protection of ['editable', 'readonly', 'disabled']) {
    test(`R14 ${type} ${protection}: native current/old, clear/type link and atomic protected input through CHECK/recovery/cancel`, async () => {
      const f = recordExecutionFixture('BinaryControls');
      f.table.fields.push(
        {
          ...newField('PAYLOAD', 'Payload'),
          type,
          size: type === 'BINARY' ? 2 : 0,
          attributes: type === 'BYTEA' ? { ByteaTypeField: 'EXTENSION' } : {},
        },
        { ...newField('EXTENSION', 'Extension'), size: 20 },
      );
      f.form.fields.push({
        source: f.table.id + '.PAYLOAD',
        caption: 'Payload',
        visible: true,
        options: '',
      });
      const symbol = f.table.id + '_PAYLOAD';
      // XFUtility:6649–6655 rejects JDBC BINARY byte[] at the Blob cast.
      // XF200:2868–2929 then captures component NULL, so :2995–3007 returns
      // empty old text. BYTEA and BLOB retain their non-NULL String-cast failure,
      // even after upload/clear; never fabricate an old-value carrier.
      const oldProbe =
        type === 'BINARY'
          ? `if(${symbol}.getOldValue()!=='')throw Error('BINARY rejected-byte[] old must remain empty');`
          : `var failed=false;try{${symbol}.getOldValue();}catch(e){failed=true;}if(!failed)throw Error('non-null binary old snapshot lost');`;
      f.table.scripts = [
        {
          id: 'retain',
          name: 'retain',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text:
            `instance.setVariant('nativeBefore',${symbol});` +
            oldProbe +
            (protection === 'readonly'
              ? `${symbol}.setEditable(false);`
              : protection === 'disabled'
                ? `${symbol}.setEnabled(false);`
                : ''),
        },
        {
          id: 'old',
          name: 'old',
          event: 'BU',
          phase: 'AR()',
          attributes: {},
          text:
            `if(${symbol}!==instance.getVariant('nativeBefore'))throw Error('binary field replaced');` +
            oldProbe,
        },
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-r14-binary-')));
      const id = store.create({ name: 'Binary controls' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const wire = (bytes: number[]) => {
        const raw = Buffer.from(bytes).toString('base64');
        return type === 'BYTEA' ? Buffer.from(raw).toString('base64') : raw;
      };
      const original = wire([0, 255]);
      store.writeApplicationRecord(id, f.form.id, 'create', {
        definitionRevision: 1,
        values: {
          ID: 'A',
          TITLE: 'before',
          PAYLOAD: original,
          ...(type === 'BYTEA' ? { EXTENSION: 'bin' } : {}),
        },
      });
      const source = f.table.id + '.PAYLOAD',
        extension = f.table.id + '.EXTENSION',
        title = f.table.id + '.TITLE';
      const record = (state: ExecutionState) => {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending?.dialog.kind).toBe('record');
        return state.pending!.dialog as RecordDialog;
      };
      const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
        store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
          'owner',
        );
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
      try {
        expect(record(state).values[source]).toBe(original);
        if (protection === 'editable') {
          state = await reply(state, {
            action: 'check',
            values: {
              [source]: wire([1, 128]),
              ...(type === 'BYTEA' ? { [extension]: 'dat' } : {}),
            },
            binaryInputs: [source],
          });
          expect(record(state).messageKind).toBe('success');
          expect(record(state).values[source]).toBe(wire([1, 128]));
          if (type === 'BYTEA') expect(record(state).values[extension]).toBe('dat');
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          state = await reply(state, {
            action: 'check',
            values: { [source]: null, ...(type === 'BYTEA' ? { [extension]: '' } : {}) },
            binaryInputs: [source],
          });
          expect(record(state).messageKind).toBe('success');
          expect(record(state).values[source]).toBeNull();
          if (type === 'BYTEA') expect(record(state).values[extension]).toBe('');
        } else {
          const control = record(state).controls[source]!;
          expect(protection === 'readonly' ? control.editable : control.enabled).toBe(false);
          for (const value of [wire([1, 128]), null]) {
            await expect(async () =>
              reply(state, {
                action: 'check',
                values: {
                  [source]: value,
                  [title]: 'forged',
                  ...(type === 'BYTEA' ? { [extension]: value === null ? '' : 'dat' } : {}),
                },
                binaryInputs: [source],
              }),
            ).rejects.toThrow('変更できないバイナリ項目');
            expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          }
          state = await reply(state, { action: 'check', values: { [title]: 'unrelated draft' } });
          expect(record(state).messageKind).toBe('success');
          expect(record(state).values[source]).toBe(original);
        }
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      } finally {
        await store.cancelExecution(id, state.id, 'owner');
      }
      const saved = store.applicationRecord(id, f.form.id, { ID: 'A' }, 'owner').values;
      expect(saved[source]).toBe(original);
      if (type === 'BYTEA') expect(saved[extension]).toBe('bin');
      expect(saved[title]).toBe('before');
    });
  }
}
