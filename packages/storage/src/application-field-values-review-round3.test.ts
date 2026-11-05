import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ExecutionState,
  type ExecutionReply,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function fixture(imported: boolean) {
  let document = newDocument('runtime', 'ImplicitText', 'Implicit BYTEA text');
  const table = newTable('Objects', 'Objects');
  table.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    {
      ...newField('IMPLICIT', 'Implicit bytes'),
      type: 'BYTEA',
      size: 0,
      attributes: { ByteaTypeField: 'EXT' },
    },
    newField('EXT', 'Extension'),
    newField('MODE', 'Mode'),
    newField('STATUS', 'Status'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const probe = newFunction('Probe', table, 'XF200');
  probe.fields = probe.fields.filter((field) => field.source !== 'Objects.IMPLICIT');
  probe.scripts = [
    {
      id: 'readText',
      name: 'AR leaves text',
      event: 'AR',
      phase: '',
      attributes: {},
      text: `
      const field=Objects_IMPLICIT,old=field.getOldValue();
      if(typeof old!=='string' || !old.startsWith('[B@'))throw Error('physical implicit old');
      instance.setVariant('oldText',old);instance.setVariant('heldField',field);
      field.setValue('  changed  ');
      if(field.getValue()!=='changed' || field.getOldValue()!==old || !field.isValueChanged())throw Error('text current before AR collection');
      Objects_STATUS.setValue(field.getValue());
    `,
    },
    {
      id: 'input',
      name: 'BU retained text',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      const field=Objects_IMPLICIT,old=instance.getVariant('oldText');
      if(field!==instance.getVariant('heldField') || field.getOldValue()!==old)throw Error('field/old replaced');
      if(Objects_MODE.getValue()==='repair') {
        const op=instance.createTableOperator('Select','Objects');op.addKeyValue('ID','B');if(!op.next())throw Error('repair bytes');
        const bytes=op.getValueOf('IMPLICIT');field.setValue(bytes);
        if(field.getValue()!==String(bytes) || field.getOldValue()!==old)throw Error('native repair current/old');
        Objects_STATUS.setValue('repaired');
      } else {
        if(field.getValue()!=='changed' || !field.isValueChanged())throw Error('text current lost at collection/retry');
        if(instance.parmMap.get('WAIT')==='T' && !instance.getVariant('waited')) {
          instance.setVariant('waited',true);
          const dialog=session.getOptionDialog();dialog.addOption('OK');dialog.request('Implicit BYTEA retained text');
          if(field!==instance.getVariant('heldField') || field.getValue()!=='changed' || field.getOldValue()!==old)throw Error('text/field/old lost across wait');
        }
        Objects_STATUS.setValue(field.getValue());
      }
    `,
    },
  ];
  const writer = (id: string, event: string, text = '  AQI=  ') => {
    const fn = newFunction(id, table, 'XF200');
    fn.fields = structuredClone(probe.fields);
    fn.scripts = [
      {
        id: 'text',
        name: 'Set pending text',
        event,
        phase: '',
        attributes: {},
        text: `Objects_IMPLICIT.setValue(${JSON.stringify(text)});if(Objects_IMPLICIT.getValue()!==${JSON.stringify(text.trim())})throw Error('text must not be decoded as wire');`,
      },
    ];
    return fn;
  };
  const launch = newFunction('Launch', table, 'XF000');
  launch.table = '';
  launch.scripts = [
    {
      id: 'launch',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.parmMap.put('ID','A');instance.parmMap.put('WAIT','T');instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('Probe');`,
    },
  ];
  document.tables = [table];
  document.functions = [
    newFunction('Seed', table, 'XF200'),
    probe,
    launch,
    writer('Direct', 'BU'),
    writer('CreateText', 'BC'),
    writer('EmptyText', 'BU', '  '),
    writer('DeleteText', 'BD'),
  ];
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Implicit text',
      files: [
        {
          name: 'text.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-implicit-text-'))),
    id = store.create({ name: 'Implicit text' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  for (const [key, bytes] of [
    ['A', 'AwQ='],
    ['B', 'BQY='],
  ])
    store.writeApplicationRecord(id, 'Seed', 'create', {
      definitionRevision: 1,
      values: { ID: key!, IMPLICIT: bytes!, EXT: 'bin', MODE: 'text', STATUS: 'stored' },
    });
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: db
          .prepare(
            'SELECT * FROM ' +
              quoteIdentifier(physicalTable(db, document.id, 'Objects')) +
              ' ORDER BY ID',
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
    } finally {
      db.close();
    }
  };
  return { store, id, snapshot };
}

for (const imported of [false, true]) {
  test(`RV-07 ${imported ? 'imported' : 'Web'} real XF200 AR ends with text: reads/collection succeed, direct create/update refuse only at write, DELETE is not a byte write`, () => {
    const f = fixture(imported),
      before = f.snapshot();
    for (let i = 0; i < 2; i++) {
      const read = f.store.applicationRecord(f.id, 'Probe', { ID: 'A' });
      expect(read.values['Objects.STATUS']).toBe('changed');
      expect(read.values['Objects.IMPLICIT']).toBe('AwQ=');
      expect(f.snapshot()).toEqual(before);
    }
    const existing = f.store.applicationRecord(f.id, 'Seed', { ID: 'A' });
    expect(() =>
      f.store.writeApplicationRecord(f.id, 'Direct', 'update', {
        definitionRevision: 1,
        key: existing.key,
        revision: existing.revision,
        values: { MODE: 'update' },
      }),
    ).toThrow(/BYTEA.*保存できません.*Objects.IMPLICIT/);
    expect(f.snapshot()).toEqual(before);
    expect(() =>
      f.store.writeApplicationRecord(f.id, 'CreateText', 'create', {
        definitionRevision: 1,
        values: { ID: 'NEW', EXT: 'bin', MODE: 'text', STATUS: 'new' },
      }),
    ).toThrow(/BYTEA.*保存できません.*Objects.IMPLICIT/);
    expect(f.snapshot()).toEqual(before);
    f.store.writeApplicationRecord(f.id, 'EmptyText', 'update', {
      definitionRevision: 1,
      key: existing.key,
      revision: existing.revision,
      values: {},
    });
    const empty = f.store.applicationRecord(f.id, 'Seed', { ID: 'A' });
    expect(empty.values['Objects.IMPLICIT']).toBe(''); // Empty bytes, not SQL NULL.
    f.store.writeApplicationRecord(f.id, 'DeleteText', 'delete', {
      definitionRevision: 1,
      key: empty.key,
      revision: empty.revision,
      values: {},
    });
    expect(f.snapshot().rows.map((row) => row.ID)).toEqual(['B']);
  });

  test(`RV-07 ${imported ? 'imported' : 'Web'} AR text survives option wait/recovery and CHECK, rejected save stays recoverable, native repair saves actual bytes`, async () => {
    const f = fixture(imported),
      before = f.snapshot();
    let state = await f.store.startExecution(
      f.id,
      'Launch',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.pending?.dialog.kind, state.error).toBe('option');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(f.snapshot()).toEqual(before);
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
      'owner',
    );
    const record = (state: ExecutionState) => {
      if (state.pending?.dialog.kind !== 'record') throw Error(state.error ?? 'missing record');
      return state.pending.dialog;
    };
    expect(record(state).values['Objects.STATUS']).toBe('changed');
    expect(record(state).values['Objects.IMPLICIT']).toBe('AwQ=');
    const reply = async (action: 'check' | 'save', repair = false) => {
      const input: ExecutionReply = {
        stepId: state.pending!.stepId,
        cancel: false,
        values: repair ? { 'Objects.MODE': 'repair' } : {},
        action,
      };
      state = await f.store.replyExecution(f.id, state.id, input, 'owner');
      return state;
    };
    await reply('check');
    expect(record(state).message).toContain('まだ保存');
    expect(f.snapshot()).toEqual(before);
    await reply('save');
    expect(state.status, state.error).toBe('waiting');
    expect(record(state).message).toMatch(/BYTEA.*保存できません.*Objects.IMPLICIT/);
    expect(f.snapshot()).toEqual(before);
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    await reply('check');
    expect(record(state).message).toContain('まだ保存');
    expect(record(state).values['Objects.STATUS']).toBe('changed');
    expect(f.snapshot()).toEqual(before);
    await reply('save', true);
    expect(state.status, state.error).toBe('completed');
    const stored = f.store.applicationRecord(f.id, 'Seed', { ID: 'A' });
    expect(stored.values['Objects.IMPLICIT']).toBe('BQY=');
    expect(stored.values['Objects.STATUS']).toBe('repaired');
    expect(f.snapshot().history.length).toBe(before.history.length + 1);
  });
}
