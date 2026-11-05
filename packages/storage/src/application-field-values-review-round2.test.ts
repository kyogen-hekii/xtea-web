import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newDocument, newTable, newField, newFunction, type ExecutionState } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reviewContent, s03ReviewFixture, s03ClobReply } from '../../../tests/fixtures/s03-review';
import { ProjectStore } from './index';

for (const imported of [false, true]) {
  for (const type of ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'])
    test(`RV-01 ${imported ? 'imported' : 'Web'} real XF200 declared HIDDEN versus implicit ${type}: reads, current/old/setters and NULL`, () => {
      let doc = newDocument('runtime', 'Construction', 'Construction');
      const table = newTable('Objects', 'Objects');
      table.fields = [
        { ...newField('ID', 'ID'), nullable: false },
        {
          ...newField('DECLARED', 'Declared'),
          type,
          size: 0,
          attributes: type === 'BYTEA' ? { ByteaTypeField: 'EXT' } : {},
        },
        {
          ...newField('IMPLICIT', 'Implicit'),
          type,
          size: 0,
          attributes: type === 'BYTEA' ? { ByteaTypeField: 'EXT' } : {},
        },
        newField('EXT', 'Extension'),
        newField('STATUS', 'Status'),
      ];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      const probe = newFunction('Probe', table, 'XF200');
      probe.fields = probe.fields.filter((field) => field.source !== 'Objects.IMPLICIT');
      const declared = probe.fields.find((field) => field.source === 'Objects.DECLARED')!;
      declared.visible = false;
      declared.options = 'HIDDEN';
      probe.scripts = [
        {
          id: 'observe',
          name: 'Observe constructor',
          event: 'AR',
          phase: '',
          attributes: {},
          text: `
        const declared=Objects_DECLARED, implicit=Objects_IMPLICIT;
        if(Objects_ID.getValue()==='N') {
          if(declared.getValue()!=='' || declared.getOldValue()!=='' || declared.isValueChanged())throw Error('declared NULL');
          if(implicit.getValue()!=='' || implicit.getOldValue()!=='' || implicit.isValueChanged())throw Error('implicit NULL');
        } else {
          const read=instance.createTableOperator('Select','Objects');read.addKeyValue('ID','A');if(!read.next())throw Error('missing data');
          const replacement=read.getValueOf('IMPLICIT');
          ${
            type === 'BYTEA'
              ? `
            const original=declared.getValue(), old=implicit.getOldValue();
            if(!(original instanceof Int8Array))throw Error('declared HIDDEN byte component');
            declared.setOldValue('ignored');
            let failed=false;try{declared.getOldValue();}catch(error){failed=true;}if(!failed)throw Error('declared HIDDEN old cast/no-op setter');
            declared.setValue(null);if(declared.getValue()!==null)throw Error('declared BYTEA NULL setter');
            declared.setValue(original);if(declared.getValue()!==original)throw Error('declared BYTEA native setter');
            if(typeof implicit.getValue()!=='string' || !implicit.getValue().startsWith('[B@') || old!==implicit.getValue() || implicit.isValueChanged())throw Error('implicit physical byte text/old');
            implicit.setOldValue('ignored');if(implicit.getOldValue()!==old)throw Error('implicit BYTEA old setter must be no-op');
            implicit.setValue(null);if(implicit.getValue()!==old)throw Error('implicit text NULL setter must be no-op');
            implicit.setValue('  changed  ');if(implicit.getValue()!=='changed' || implicit.getOldValue()!==old || !implicit.isValueChanged())throw Error('implicit text setter');
            implicit.setValue(replacement);if(implicit.getValue()!==String(replacement) || implicit.getOldValue()!==old || !implicit.isValueChanged())throw Error('implicit byte[] string setter');
            declared.setValue(original);
          `
              : `
            let failed=false;try{declared.getValue();}catch(error){failed=true;}
            if(failed!==${type === 'BLOB'})throw Error('declared HIDDEN Blob/byte[] read cast');
            failed=false;try{declared.getOldValue();}catch(error){failed=true;}
            if(failed!==${type === 'BLOB'})throw Error('declared HIDDEN old Blob/byte[] cast');
            declared.setOldValue('not a Blob');if(declared.getOldValue()!=='')throw Error('declared BINARY old setter rejects text');
            declared.setValue(null);if(declared.getValue()!=='' || declared.isValueChanged())throw Error('declared BINARY NULL setter');
            declared.setValue(replacement);failed=false;try{declared.getValue();}catch(error){failed=true;}
            if(failed!==${type === 'BLOB'})throw Error('declared BINARY native setter');
            if(implicit.getValue()!=='' || implicit.getOldValue()!=='' || implicit.isValueChanged())throw Error('implicit BINARY text');
            implicit.setValue(replacement);if(implicit.getValue()!=='')throw Error('implicit BINARY setter must be no-op');
            implicit.setOldValue(' old ');if(implicit.getOldValue()!==' old ' || !implicit.isValueChanged())throw Error('implicit BINARY old text setter');
            failed=false;try{implicit.setOldValue(null);}catch(error){failed=true;}
            if(!failed || implicit.getOldValue()!==' old ')throw Error('implicit BINARY old NULL atomicity');
            implicit.setOldValue('');if(implicit.isValueChanged())throw Error('implicit old reset');
          `
          }
        }
        Objects_STATUS.setValue('tested');
      `,
        },
      ];
      doc.tables = [table];
      doc.functions = [newFunction('Seed', table, 'XF200'), probe];
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Construction',
          files: [
            {
              name: 'construction.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
            },
          ],
        });
        doc = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        ).documents[0]!;
      }
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-construction-'))),
        id = store.create({ name: 'Construction' }).id;
      store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
      store.applyApplication(id, 1, doc.id);
      for (const key of ['A', 'N'])
        store.writeApplicationRecord(id, 'Seed', 'create', {
          definitionRevision: 1,
          values: {
            ID: key,
            DECLARED: key === 'A' ? 'AQI=' : null,
            IMPLICIT: key === 'A' ? 'AwQ=' : null,
            EXT: 'bin',
            STATUS: 'stored',
          },
        });
      for (const key of ['A', 'N']) {
        const result = store.applicationRecord(id, 'Probe', { ID: key });
        expect(result.values['Objects.STATUS']).toBe('tested');
        expect(result.values['Objects.IMPLICIT']).toBe(key === 'A' ? 'AwQ=' : null);
        const unchanged = store.applicationRecord(id, 'Seed', { ID: key });
        expect(unchanged.values['Objects.STATUS']).toBe('stored');
        expect(unchanged.values['Objects.IMPLICIT']).toBe(key === 'A' ? 'AwQ=' : null);
        expect(unchanged.values['Objects.DECLARED']).toBe(key === 'A' ? 'AQI=' : null);
      }
    });

  for (const echo of ['stale', 'legacy'] as const)
    test(`RV-06 ${imported ? 'imported' : 'Web'} CHECK then ${echo} same-text Clob echo keeps retained NativeClob through CHECK/save`, async () => {
      const f = s03ReviewFixture('XF310', false);
      let doc = f.document;
      doc.tables.find((table) => table.id === 'Rows')!.scripts = [
        {
          id: 'retained',
          name: 'Retained Clob',
          event: 'BU',
          phase: 'BR()',
          attributes: {},
          text: `
        const field=Rows_CONTENT, held=instance.getVariant('retainedClob');
        // XF310 also invokes BU rules during its initial AR,BU read.
        if(!held && Rows_MODE.getValue()==='check') {
          const op=instance.createTableOperator('Select','Rows');op.addKeyValue('ID','A');if(!op.next())throw Error('missing Clob');
          const value=op.getValueOf('CONTENT');field.setValue(value);instance.setVariant('retainedClob',value);
          Rows_MODE.setValue('calculated');
        } else if(held && (field.getValue()!==held || held.getSubString(1,held.length())!==${JSON.stringify(reviewContent)}))throw Error('stale echo replaced retained NativeClob');
      `,
        },
      ];
      if (imported) {
        const { bundle, sources } = importLegacyFiles({
          name: 'Retained',
          files: [
            {
              name: 'retained.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(doc)).toString('base64'),
            },
          ],
        });
        doc = applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        ).documents[0]!;
      }
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-clob-echo-'))),
        id = store.create({ name: 'Clob echo' }).id;
      store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
      store.applyApplication(id, 1, doc.id);
      const start = (functionId: string) =>
        store.startExecution(
          id,
          functionId,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      expect((await start('Seed')).status).toBe('completed');
      let state = await start('Launch');
      const snapshot = (state: ExecutionState) => {
        if (state.pending?.dialog.kind !== 'aggregate')
          throw Error(state.error ?? 'missing aggregate');
        return state.pending.dialog.snapshot;
      };
      const firstOffer = snapshot(state).offerRevision!;
      const first = s03ClobReply(state, reviewContent, 'seed');
      first.aggregate!.rows[0]!.values = { MODE: 'check' };
      state = await store.replyExecution(id, state.id, first, 'owner');
      expect(state.status, state.error).toBe('waiting');
      expect(snapshot(state).offerRevision).not.toBe(firstOffer);
      expect(snapshot(state).rows[0]!.values['Rows.MODE']).toBe('calculated');
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      for (const action of ['check', 'save'] as const) {
        const reply = s03ClobReply(state, reviewContent, 'check');
        reply.action = action;
        reply.aggregate!.offerRevision = echo === 'stale' ? firstOffer : undefined;
        state = await store.replyExecution(id, state.id, reply, 'owner');
        if (action === 'check') {
          expect(state.status, state.error).toBe('waiting');
          if (state.pending?.dialog.kind !== 'aggregate') throw Error('missing CHECK offer');
          expect(state.pending.dialog.message).toContain('まだ保存');
          expect(snapshot(state).rows[0]!.values['Rows.MODE']).toBe('calculated');
        } else expect(state.status, state.error).toBe('completed');
      }
      const persisted = store.applicationRecord(id, 'RowEdit', { ID: 'A' });
      expect(persisted.values['Rows.CONTENT']).toBe(reviewContent);
      expect(persisted.values['Rows.MODE']).toBe('calculated');
    });
}
