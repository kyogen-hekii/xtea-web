import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { newField, type BatchDialog } from '@xtea/model';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

async function setup(configure: (f: ReturnType<typeof batchGroupingFixture>) => void) {
  const f = batchGroupingFixture('IntegrationReview');
  f.batch.scripts = [];
  f.batch.attributes.OrderBy = f.table.id + '.ID';
  f.header.scripts.push({
    id: 'default-comment',
    name: '',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: `${f.header.id}_COMMENT.value='new batch';`,
  });
  configure(f);
  f.seed.scripts[0]!.text += 'instance.commit();';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-integration-review-')));
  const id = store.create({ name: 'Integration review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  const seeded = await start(f.seed.id);
  expect(seeded.status, JSON.stringify(seeded)).toBe('completed');
  expect(seeded.result?.RETURN_CODE, JSON.stringify(seeded)).toBe('00');
  let state = await start(f.batch.id);
  const reply = async (input: object) =>
    (state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    ));
  const dialog = (): BatchDialog => {
    if (state.pending?.dialog.kind !== 'batch') throw Error(JSON.stringify(state));
    return state.pending.dialog;
  };
  await reply({ action: 'batchQuery', query: { offset: 0, direction: 'asc' } });
  const enter = async (all = false) =>
    reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'NEXT')!.id,
      selections: dialog()
        .page!.records.filter((r) => all || r.key.ID !== '3')
        .map(({ key, revision }) => ({ key, revision })),
    });
  const update = (input = {}) =>
    reply({
      action: 'batchButton',
      source: dialog().buttons.find((b) => b.action === 'UPDATE')!.id,
      ...(f.batch.attributes.BatchTable ? { batchFollowUp: false } : {}),
      ...input,
    });
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
  const details = () => db.prepare('SELECT * FROM ' + table(f.table.id) + ' ORDER BY ID').all();
  const batches = () => db.prepare('SELECT * FROM ' + table(f.header.id) + ' ORDER BY ID').all();
  const audit = () => ({
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
  });
  return { ...f, reply, dialog, enter, update, details, batches, audit, db };
}

test('INT-RV02: existing linked batch BU reads/old values/rejection are not deferred with missing generated links', async () => {
  const f = await setup((f) => {
    f.table.fields.find((field) => field.id === 'BATCH_ID')!.nullable = false;
    f.table.references.find((reference) => reference.alias === 'batch')!.attributes = {};
    f.batch.columns.push({
      source: 'batch.COMMENT',
      caption: 'Existing batch',
      options: '',
      visible: true,
    });
    f.seed.scripts[0]!.text =
      f.seed.scripts[0]!.text.replace(
        "op.setValueOf('LOCKED','unchanged');",
        "op.setValueOf('LOCKED','unchanged');op.setValueOf('BATCH_ID',0);",
      ) +
      `var b=instance.createTableOperator('Insert','${f.header.id}');b.setValueOf('ID',41);b.setValueOf('TENANT','2026');b.setValueOf('GROUP','1');b.setValueOf('COMMENT','existing batch');b.execute();var d=instance.createTableOperator('Update','${f.table.id}');d.addKeyValue('ID <',3);d.setValueOf('BATCH_ID',41);d.execute();`;
    const log = (text: string) =>
      `instance.returnMap.put('EVENTS',(instance.returnMap.get('EVENTS')||'')+'${text},');`;
    f.batch.scripts.push(
      { id: 'before', name: '', event: 'BU', phase: 'BR()', attributes: {}, text: log('BR') },
      {
        id: 'before-ref',
        name: '',
        event: 'BU',
        phase: 'BR(batch)',
        attributes: {},
        text: log('refBR'),
      },
      {
        id: 'after-ref',
        name: '',
        event: 'BU',
        phase: 'AR(batch)',
        attributes: {},
        text:
          log('refAR') +
          `if(batch_COMMENT.value!=='existing batch'||batch_COMMENT.oldValue!=='existing batch')throw Error('reference value/old value lost');instance.returnMap.put('OLD_REF',batch_COMMENT.oldValue);if(${f.table.id}_COUNT.value===7) ${f.table.id}_COUNT.setError('existing batch refuses');else ${f.table.id}_NOTE.value=batch_COMMENT.value;`,
      },
      {
        id: 'after',
        name: '',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text:
          log('AR') + `instance.returnMap.put('BU_N',Number(instance.returnMap.get('BU_N')||0)+1);`,
      },
      { id: 'updated', name: '', event: 'AU', phase: '', attributes: {}, text: log('AU') },
    );
  });
  try {
    await f.enter(true);
    const before = f.details(),
      batches = f.batches(),
      audit = f.audit();
    const edits = (count: string) =>
      f.dialog().rows.map(({ key, revision }) => ({
        key,
        revision,
        values: { [f.table.id + '.COUNT']: count },
      }));
    await f.reply({ action: 'batchCheck', edits: edits('7') });
    expect(f.dialog().message).toContain('existing batch refuses');
    expect(
      f
        .dialog()
        .rows.slice(0, 2)
        .every((row) => row.fieldStates?.[f.table.id + '.COUNT']?.invalid),
    ).toBe(true);
    expect(f.dialog().rows[2]!.fieldStates?.[f.table.id + '.BATCH_ID']?.invalid).not.toBe(true);
    expect(f.details()).toEqual(before);
    expect(f.batches()).toEqual(batches);
    expect(f.audit()).toEqual(audit);
    await f.update();
    expect(f.dialog().message).toContain('existing batch refuses');
    expect(f.details()).toEqual(before);
    expect(f.batches()).toEqual(batches);
    expect(f.audit()).toEqual(audit);
    const result = await f.update({ edits: edits('8') });
    expect(result.result?.RETURN_CODE).toBe('20');
    expect(result.result?.OLD_REF).toBe('existing batch');
    expect(result.result?.BU_N).toBe(12); // Entry + three attempts × three rows; no persistence BU replay.
    expect(result.result?.EVENTS).toBe(
      'BR,AR,'.repeat(3) +
        'BR,refBR,refAR,AR,BR,refBR,refAR,AR,BR,refBR,AR,'.repeat(3) +
        'AU,AU,AU,',
    );
    expect(
      f
        .details()
        .slice(0, 2)
        .map((row) => row.NOTE),
    ).toEqual(['existing batch', 'existing batch']);
    expect(f.details().map((row) => String(row.BATCH_ID))).toEqual(['100', '100', '101']);
    expect(f.batches()).toHaveLength(3);
  } finally {
    f.db.close();
  }
});

for (const grouped of [false, true])
  test(`INT-RV03: ${grouped ? 'grouped' : 'ungrouped'} persistence keeps every BU-final row for an acyclic direction reversal`, async () => {
    const f = await setup((f) => {
      if (!grouped) {
        delete f.batch.attributes.BatchTable;
        f.batch.batchFields = [];
      }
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
      f.seed.scripts[0]!.text += `var d=instance.createTableOperator('Update','${f.table.id}');d.addKeyValue('ID',2);d.setValueOf('PARENT',1);d.setValueOf('GROUP','2');d.execute();`;
      f.batch.scripts.push({
        id: 'reverse',
        name: '',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `instance.returnMap.put('BU_N',Number(instance.returnMap.get('BU_N')||0)+1);${f.table.id}_PARENT.value=${f.table.id}_ID.value===1?2:null;`,
      });
    });
    try {
      await f.enter();
      expect(f.dialog().rows.map((row) => row.key.ID)).toEqual(['1', '2']);
      const before = f.details(),
        audit = f.audit();
      await f.reply({ action: 'batchCheck' });
      expect(f.dialog().message).toContain('全行');
      expect(f.details()).toEqual(before);
      expect(f.audit()).toEqual(audit);
      const result = await f.update();
      expect(result.result?.RETURN_CODE, JSON.stringify(result)).toBe('20');
      expect(result.result?.BU_N).toBe(6); // Entry + CHECK + UPDATE; no extra BU in revalidation.
      expect(
        f
          .details()
          .slice(0, 2)
          .map((row) => row.PARENT),
      ).toEqual([2, null]);
      expect(
        f
          .details()
          .slice(0, 2)
          .map((row) => row.BATCH_ID),
      ).toEqual(grouped ? [100, 101] : [null, null]);
      const written = f
        .audit()
        .history.filter((row) => !audit.history.some((old) => old.id === row.id));
      expect(written.filter((row) => row.operation !== 'number-reservation')).toHaveLength(
        grouped ? 4 : 2,
      );
      expect(written.filter((row) => row.operation === 'number-reservation')).toHaveLength(
        grouped ? 2 : 0,
      );
    } finally {
      f.db.close();
    }
  });
