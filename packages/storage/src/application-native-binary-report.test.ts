import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newField, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function importedDefinition(document: ModelDocument) {
  const xml = exportRuntimeFunctionsXml(document);
  const { bundle, sources } = importLegacyFiles({
    name: 'Binary report',
    files: [{ name: 'report.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}

for (const imported of [false, true])
  for (const owner of ['XF290', 'XF390'] as const)
    test(`${imported ? 'imported' : 'Web'} ${owner} binary header text components ignore BINARY and CLOB setters`, async () => {
      const f =
        owner === 'XF290'
          ? reportFixture('BinaryComponent')
          : headerDetailReportFixture('OtherBinaryComponent', false, 0);
      f.table.fields.push(
        { ...newField('RAW', 'Binary'), type: 'BINARY', size: 10 },
        { ...newField('FILE', 'Blob'), type: 'BLOB', size: 0 },
        {
          ...newField('VCLOB', 'Virtual Clob'),
          type: 'CLOB',
          virtual: true,
          attributes: { TypeOptions: 'VIRTUAL' },
        },
      );
      f.edit.fields.push(
        { source: f.table.id + '.RAW', caption: 'Binary', visible: true, options: '' },
        { source: f.table.id + '.FILE', caption: 'Blob', visible: true, options: '' },
      );
      f.report.phrases = [
        {
          id: 'values',
          attributes: {
            Block: 'PARAGRAPH',
            Order: '1',
            FontID: 'BODY',
            FontSize: '12',
            Value: `&Text(BIN=)&DataSource(${f.table.id}.RAW)&Text( BLOB=)&DataSource(${f.table.id}.FILE)&Text( CLOB=)&DataSource(${f.table.id}.VCLOB)`,
          },
        },
      ];
      f.report.scripts = [
        reportRule(
          'before',
          'BR',
          '',
          `
          ${f.table.id}_RAW.setValue('before-read');
          ${f.table.id}_VCLOB.setValue('ignored');
        `,
        ),
        reportRule(
          'after',
          'AR',
          'AR()',
          `
          const binary=${f.table.id}_RAW,blob=${f.table.id}_FILE,clob=${f.table.id}_VCLOB;
          if(binary.getValue()!=='' || blob.getValue()!=='' || clob.getValue()!=='')throw Error('unhandled component read/set branch');
          for(const field of [binary,blob,clob]) {
            field.setOldValue('ignored');
            if(field.getOldValue()!==field.getValue() || field.isValueChanged())throw Error('component old/current');
          }
          const wait=session.getOptionDialog();wait.addOption('OK');wait.request('binary components');
          if(binary.getValue()!=='' || blob.getValue()!=='' || clob.getValue()!=='')throw Error('wait changed component');
        `,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-component-')));
      const id = store.create({ name: 'Binary components' }).id;
      const definition = imported ? importedDefinition(f.document) : f.definition;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, definition.documents[0]!.id);
      store.writeApplicationRecord(id, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { KEY: 'one', TITLE: 'title', LOOKUP: null, RAW: 'AQI=', FILE: 'AwQ=' },
      });
      let state = await store.startExecution(
        id,
        f.report.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { KEY: 'one' },
        },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('option');
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          choice: 0,
        },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      const pdf = await inspectPdf(
        store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
      );
      expect(pdf.text).toMatch(/BIN=\s+BLOB=\s+CLOB=/);
      const raw = store.applicationRecord(id, f.edit.id, { KEY: 'one' }).values;
      expect(raw[f.table.id + '.RAW']).toBe('AQI=');
      expect(raw[f.table.id + '.FILE']).toBe('AwQ=');
    });

for (const imported of [false, true])
  test(`${imported ? 'imported' : 'Web'} XF290 physical BYTEA produces its companion placeholder in a real PDF without replacing stored bytes`, async () => {
    const f = reportFixture('BinaryReport');
    f.table.fields.push(
      {
        ...newField('DATA', 'Data'),
        type: 'BYTEA',
        size: 0,
        attributes: { ByteaTypeField: 'EXT' },
      },
      { ...newField('EXT', 'Extension'), type: 'VARCHAR', size: 20 },
    );
    f.edit.fields.push(
      { source: f.table.id + '.DATA', caption: 'Data', visible: true, options: '' },
      { source: f.table.id + '.EXT', caption: 'Extension', visible: true, options: '' },
    );
    f.report.phrases = [
      {
        id: 'bytes',
        attributes: {
          Block: 'PARAGRAPH',
          Value: `&DataSource(${f.table.id}.DATA)`,
          Order: '1',
          FontID: 'BODY',
          FontSize: '12',
          FontStyle: 'NORMAL',
          Alignment: 'LEFT',
        },
      },
    ];
    f.table.scripts = [
      reportRule(
        'inspect',
        'AR',
        'AR()',
        `
    if(${f.table.id}_DATA.getValue()!=='<null>' || ${f.table.id}_DATA.getOldValue()!=='<null>' || ${f.table.id}_DATA.isValueChanged())throw Error('report placeholder');
  `,
      ),
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-pdf-'))),
      id = store.create({ name: 'Binary PDF' }).id;
    const definition = imported ? importedDefinition(f.document) : f.definition;
    const documentId = definition.documents[0]!.id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, documentId);
    store.writeApplicationRecord(id, f.edit.id, 'create', {
      definitionRevision: 1,
      values: { KEY: 'one', TITLE: 'title', LOOKUP: null, DATA: 'AP+A', EXT: 'png' },
    });
    const state = await store.startExecution(
      id,
      f.report.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: 'one' } },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    const pdf = await inspectPdf(
      store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
    );
    expect(pdf.text).toContain('<png>');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const table = quoteIdentifier(physicalTable(db, documentId, f.table.id));
      expect(db.prepare('SELECT DATA FROM ' + table).get()!.DATA).toEqual(
        new Uint8Array([0, 255, 128]),
      );
    } finally {
      db.close();
    }
  });

for (const imported of [false, true])
  for (const sorted of [false, true])
    test(`${imported ? 'imported' : 'Web'} XF390 ${sorted ? 'reference-sorted' : 'physical-order'} BYTEA detail keeps its placeholder through a wait and renders its source-specific PDF`, async () => {
      const f = headerDetailReportFixture(
        sorted ? 'BinarySortedReport' : 'BinaryPhysicalReport',
        false,
        1,
      );
      f.lines.fields.push(
        {
          ...newField('DATA', 'Data'),
          type: 'BYTEA',
          size: 0,
          attributes: { ByteaTypeField: 'EXT' },
        },
        { ...newField('EXT', 'Extension'), type: 'VARCHAR', size: 20 },
      );
      f.first.columns.push({
        source: f.lines.id + '.DATA',
        caption: 'Attachment',
        visible: true,
        options: '',
        attributes: { Width: '25', Alignment: 'LEFT' },
      });
      if (!sorted) f.first.attributes.OrderBy = f.lines.id + '.SEQ(A)';
      f.lines.scripts.push(
        reportRule(
          'bytes',
          'AR',
          'AR()',
          `
      const field=${f.lines.id}_DATA,value=field.getValue();
      if(!value || value.getInternalValue()!==null || value!==field.getOldValue() || field.isValueChanged())throw Error('XF390 byte placeholder');
      field.setOldValue('ignored');if(field.getOldValue()!==value)throw Error('XF390 old setter');
      const dialog=session.getOptionDialog();dialog.addOption('OK');dialog.request('binary report wait');
      if(field.getValue()!==value || value.getInternalValue()!==null)throw Error('XF390 wait identity');
    `,
        ),
      );
      f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
        "line.setValueOf('ACTIVE',1)",
        "line.setValueOf('DATA','AP+A');line.setValueOf('EXT','png');line.setValueOf('ACTIVE',1)",
      );
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-390-binary-pdf-'))),
        id = store.create({ name: 'Binary detail PDF' }).id;
      const definition = imported ? importedDefinition(f.document) : f.definition;
      const documentId = definition.documents[0]!.id;
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, documentId);
      let state = await store.startExecution(
        id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('option');
      const cancelled = await store.cancelExecution(id, state.id, 'owner');
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.outputs).toBeUndefined();
      const check = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(check, documentId, f.lines.id));
        expect(Number(check.prepare('SELECT COUNT(*) AS n FROM ' + table).get()!.n)).toBe(0);
      } finally {
        check.close();
      }
      state = await store.startExecution(
        id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      expect(state.pending?.dialog.kind, state.error).toBe('option');
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      const pdf = await inspectPdf(
        store.executionOutput(id, state.id, state.outputs![0]!.id, 'owner').bytes,
      );
      // XF390 buffers visible getInternalValue().toString() before sorted replay;
      // setValue of that string creates a fresh XFByteArray with type "null".
      expect(pdf.text).toContain(sorted ? '<null>' : '<png>');
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        const table = quoteIdentifier(physicalTable(db, documentId, f.lines.id));
        const value = db.prepare('SELECT DATA FROM ' + table + ' WHERE SEQ=1').get()!.DATA;
        expect(value).toEqual(new Uint8Array([0, 255, 128]));
      } finally {
        db.close();
      }
    });
