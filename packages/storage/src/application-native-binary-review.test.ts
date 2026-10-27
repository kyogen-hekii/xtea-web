import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newDocument, newField, newFunction, newTable, newDetail } from '@xtea/model';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  guardDelete,
  validateReferences,
  validateStoredReferenceGraph,
} from './application-record-values';

function binaryReferences(type: 'BYTEA' | 'BINARY' | 'VARBINARY' | 'BLOB' = 'VARBINARY') {
  const document = newDocument('runtime', 'BinaryReferenceReview', 'Binary reference review');
  const parent = newTable('Objects', 'Objects');
  parent.fields = [
    { ...newField('ID', 'Id'), type, size: 8, nullable: false },
    { ...newField('NAME', 'Name'), type: 'VARCHAR', size: 20 },
  ];
  parent.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newTable('Uses', 'Uses');
  child.fields = [
    { ...newField('ID', 'Id'), type: 'VARCHAR', size: 8, nullable: false },
    { ...newField('OBJECT', 'Object'), type, size: 8, nullable: false },
  ];
  child.keys = [{ type: 'PK', fields: ['ID'] }];
  child.references = [
    {
      id: 'objects',
      target: parent.id,
      alias: 'owner',
      fields: ['OBJECT'],
      targetFields: ['ID'],
      displayFields: ['NAME'],
      enforce: true,
      attributes: {},
    },
  ];
  const parentEdit = newFunction('ObjectEdit', parent, 'XF200'),
    childEdit = newFunction('UseEdit', child, 'XF200');
  childEdit.fields.push({ source: 'owner.NAME', caption: 'Owner', visible: true, options: '' });
  document.tables = [parent, child];
  document.functions = [parentEdit, childEdit];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-reference-review-'))),
    id = store.create({ name: 'Binary reference' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const physical = (table: typeof parent) => quote(physicalTable(db, document.id, table.id));
  return { document, parent, child, parentEdit, childEdit, store, id, db, physical };
}

for (const type of ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'] as const)
  test(`RV-S03-1027-01 empty ${type} references are checked on write, read, delete and staged graph validation`, () => {
    const f = binaryReferences(type);
    try {
      expect(() => validateReferences(f.db, f.document, f.child, { ID: 'C', OBJECT: '' })).toThrow(
        '参照先',
      );
      expect(() =>
        f.store.writeApplicationRecord(f.id, f.childEdit.id, 'create', {
          definitionRevision: 1,
          values: { ID: 'C', OBJECT: '' },
        }),
      ).toThrow('参照先');
      f.db
        .prepare('INSERT INTO ' + f.physical(f.child) + ' (ID,OBJECT) VALUES (?,?)')
        .run('C', Buffer.alloc(0));
      expect(() => validateStoredReferenceGraph(f.db, f.document)).toThrow('参照先');
      const changed = structuredClone(f.document);
      changed.tables
        .find((table) => table.id === f.parent.id)!
        .fields.push(newField('ADDED', 'Added'));
      f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [changed], mappings: [] });
      expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow('参照先');
      expect(f.store.application(f.id).activeRevision).toBe(1);
      expect(
        f.db
          .prepare(
            'SELECT typeof(OBJECT) AS kind,length(OBJECT) AS size FROM ' + f.physical(f.child),
          )
          .get(),
      ).toMatchObject({ kind: 'blob', size: 0 });
      f.db
        .prepare('INSERT INTO ' + f.physical(f.parent) + ' (ID,NAME) VALUES (?,?)')
        .run(Buffer.alloc(0), 'empty key');
      expect(() => validateStoredReferenceGraph(f.db, f.document)).not.toThrow();
      const record = f.store.applicationRecord(f.id, f.childEdit.id, { ID: 'C' });
      expect(record.values['owner.NAME']).toBe('empty key');
      expect(() => guardDelete(f.db, f.document, f.parent, { ID: '', NAME: 'empty key' })).toThrow(
        '参照',
      );
      const parent = f.store.applicationRecord(f.id, f.parentEdit.id, { ID: '' });
      expect(() =>
        f.store.writeApplicationRecord(f.id, f.parentEdit.id, 'delete', {
          definitionRevision: 1,
          key: parent.key,
          revision: parent.revision,
          values: {},
        }),
      ).toThrow('参照');
      expect(
        f.db
          .prepare('SELECT typeof(ID) AS kind,length(ID) AS size FROM ' + f.physical(f.parent))
          .get(),
      ).toMatchObject({ kind: 'blob', size: 0 });
    } finally {
      f.db.close();
    }
  });

test('RV-S03-1027-01 XF310 accepts an explicitly supplied empty binary header key', async () => {
  const document = newDocument('runtime', 'BinaryHeaderKey', 'Binary header key');
  const header = newTable('Headers', 'Headers');
  header.fields = [
    { ...newField('ID', 'Id'), type: 'VARBINARY', size: 8, nullable: false },
    newField('TITLE', 'Title'),
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const detail = newTable('Lines', 'Lines');
  detail.fields = [
    { ...newField('ID', 'Header'), type: 'VARBINARY', size: 8, nullable: false },
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', size: 4, nullable: false },
    newField('TEXT', 'Text'),
  ];
  detail.keys = [{ type: 'PK', fields: ['ID', 'SEQ'] }];
  const hEdit = newFunction('HeaderEdit', header, 'XF200'),
    dEdit = newFunction('LineEdit', detail, 'XF200'),
    aggregate = newFunction('Aggregate', header, 'XF310');
  aggregate.details = [newDetail('lines', header, detail)];
  document.tables = [header, detail];
  document.functions = [hEdit, dEdit, aggregate];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-header-key-'))),
    id = store.create({ name: 'Binary header key' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, hEdit.id, 'create', {
    definitionRevision: 1,
    values: { ID: '', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, dEdit.id, 'create', {
    definitionRevision: 1,
    values: { ID: '', SEQ: '1', TEXT: 'row' },
  });
  const state = await store.startExecution(
    id,
    aggregate.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { ID: '' } },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('aggregate');
  if (state.pending?.dialog.kind !== 'aggregate') throw Error('missing aggregate');
  expect(state.pending.dialog.snapshot.header.key.ID).toBe('');
  expect(state.pending.dialog.snapshot.rows).toHaveLength(1);
  await store.cancelExecution(id, state.id, 'owner');
});

test('RV-S03-1027-01 XF290 reads a report with a zero-length binary processing key', async () => {
  const f = reportFixture('BinaryReportKey');
  Object.assign(
    f.table.fields.find((field) => field.id === 'KEY')!,
    { type: 'VARBINARY', size: 8 },
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-binary-report-key-'))),
    id = store.create({ name: 'Binary report key' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.edit.id, 'create', {
    definitionRevision: 1,
    values: { KEY: '', TITLE: 'empty key', LOOKUP: null },
  });
  const state = await store.startExecution(
    id,
    f.report.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { KEY: '' } },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(state.outputs).toHaveLength(1);
});

test('RV-S03-1027-01 empty binary self-reference participates in cycle detection', () => {
  const f = binaryReferences();
  try {
    f.parent.fields.push({ ...newField('NEXT', 'Next'), type: 'VARBINARY', size: 8 });
    f.parent.references = [
      {
        id: 'next',
        target: f.parent.id,
        alias: 'next',
        fields: ['NEXT'],
        targetFields: ['ID'],
        displayFields: [],
        enforce: true,
        attributes: { Acyclic: 'true' },
      },
    ];
    expect(() => validateReferences(f.db, f.document, f.parent, { ID: '', NEXT: '' })).toThrow(
      '循環',
    );
  } finally {
    f.db.close();
  }
});

for (const type of ['XF100', 'XF110'] as const)
  test(`RV-S03-1027-02 ${type} BR sees initialized BYTEA NULL and virtual BYTEA assignment survives the physical read`, () => {
    const f = binaryReferences();
    try {
      const binary = { ...newField('RAW', 'Raw'), type: 'BYTEA', size: 0 };
      const virtual = {
        ...newField('VIRTUAL', 'Virtual'),
        type: 'BYTEA',
        size: 0,
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      };
      const rawBlob = { ...newField('RAW_BLOB', 'Raw blob'), type: 'BLOB', size: 0 };
      const virtualBlob = {
        ...newField('VIRTUAL_BLOB', 'Virtual blob'),
        type: 'BLOB',
        size: 0,
        virtual: true,
        attributes: { TypeOptions: 'VIRTUAL' },
      };
      f.parent.fields.push(binary, virtual, rawBlob, virtualBlob);
      f.parentEdit.fields.push(
        { source: 'Objects.RAW', caption: 'Raw', visible: true, options: '' },
        { source: 'Objects.RAW_BLOB', caption: 'Raw blob', visible: true, options: '' },
      );
      const list = newFunction('BinaryList', f.parent, type);
      list.columns.find((item) => item.source === 'Objects.VIRTUAL')!.visible = false;
      list.columns.find((item) => item.source === 'Objects.VIRTUAL_BLOB')!.visible = false;
      list.scripts = [
        {
          id: 'before',
          name: 'before',
          event: 'BR',
          phase: '',
          attributes: {},
          text: `
        if(Objects_RAW.getValue()!==null || !Objects_RAW.isNull() || Objects_VIRTUAL.getValue()!==null || Objects_RAW_BLOB.getValue()!==null || Objects_VIRTUAL_BLOB.getValue()!==null)throw Error('BR must see initialized NULL');
        Objects_VIRTUAL_BLOB.setValue({kind:'virtual blob'});instance.setVariant('blobBefore',Objects_VIRTUAL_BLOB.getValue());
        Objects_VIRTUAL.setValue('virtual object');
        if(Objects_VIRTUAL.getValue()===instance.getVariant('previousVirtual'))throw Error('virtual object leaked between rows');
        instance.setVariant('virtualBefore',Objects_VIRTUAL.getValue());instance.setVariant('previousVirtual',Objects_VIRTUAL.getValue());
      `,
        },
        {
          id: 'after',
          name: 'after',
          event: 'AR',
          phase: 'BR()',
          attributes: {},
          text: `
        if(Objects_RAW.getValue().getInternalValue()!==null)throw Error('physical placeholder missing');
        if(Objects_VIRTUAL.getValue()!==instance.getVariant('virtualBefore') || Objects_VIRTUAL.getValue().getInternalValue()!=='virtual object')throw Error('virtual assignment lost');
        if(Objects_VIRTUAL_BLOB.getValue()!==instance.getVariant('blobBefore') || Objects_VIRTUAL_BLOB.getValue().kind!=='virtual blob')throw Error('virtual BLOB assignment lost');
      `,
        },
      ];
      f.document.functions.push(list);
      f.db.close();
      f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
      f.store.applyApplication(f.id, 2, f.document.id);
      for (const [id, raw] of [
        ['AQ==', null],
        ['Ag==', 'AQ=='],
      ] as const)
        f.store.writeApplicationRecord(f.id, f.parentEdit.id, 'create', {
          definitionRevision: 2,
          values: { ID: id, NAME: 'one', RAW: raw, RAW_BLOB: raw },
        });
      expect(f.store.applicationList(f.id, list.id, {}).records).toHaveLength(2);
    } finally {
      if (f.db.isOpen) f.db.close();
    }
  });

test('RV-S03-1027-04 XFByteArray nullable type writes through both links and survives child transfer', async () => {
  const f = binaryReferences();
  try {
    f.parent.fields.push(
      { ...newField('RAW', 'Raw'), type: 'BYTEA', size: 0 },
      newField('OTHER', 'Other'),
    );
    f.parentEdit.fields.push(
      { source: 'Objects.RAW', caption: 'Raw', visible: true, options: '' },
      { source: 'Objects.OTHER', caption: 'Other', visible: true, options: '' },
    );
    const list = newFunction('BinaryList', f.parent, 'XF100');
    list.attributes.InitialListing = 'T';
    const child = newFunction('Child', f.parent, 'XF000');
    child.table = '';
    list.scripts = [
      {
        id: 'call',
        name: 'call',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
      const value=Objects_RAW.getValue(),column=Objects_NAME,field=Objects_OTHER;
      value.setTypeColumn(column);value.setTypeField(field);
      instance.parmMap.put('BYTEA',value);instance.parmMap.put('COLUMN',column);instance.parmMap.put('FIELD',field);instance.callFunction('Child');
      if(value!==instance.parmMap.get('BYTEA') || value.getType()!==null || value.getExternalValue()!=='<null>' || value.getTypeColumn()!==column || value.getTypeField()!==field || column.getValue()!==null || field.getValue()!==null)throw Error('nullable type link lost');
    `,
      },
    ];
    child.scripts = [
      {
        id: 'mutate',
        name: 'mutate',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      const value=instance.parmMap.get('BYTEA'),column=instance.parmMap.get('COLUMN'),field=instance.parmMap.get('FIELD');
      value.setType(null);if(value.getType()!==null || value.getTypeColumn()!==column || value.getTypeField()!==field || column.getValue()!==null || field.getValue()!==null)throw Error('nullable type coerced');
    `,
      },
    ];
    f.document.functions.push(list, child);
    f.db.close();
    f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
    f.store.applyApplication(f.id, 2, f.document.id);
    f.store.writeApplicationRecord(f.id, f.parentEdit.id, 'create', {
      definitionRevision: 2,
      values: { ID: 'AQ==', NAME: 'png', OTHER: 'gif', RAW: 'AQ==' },
    });
    let state = await f.store.startExecution(
      f.id,
      list.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    state = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'selectionQuery',
        query: { search: '', offset: 0, direction: 'asc' },
      },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('selection');
    if (state.pending?.dialog.kind !== 'selection') throw Error('missing selection');
    expect(state.pending.dialog.page?.records).toHaveLength(1);
    await f.store.cancelExecution(f.id, state.id, 'owner');
  } finally {
    if (f.db.isOpen) f.db.close();
  }
});
