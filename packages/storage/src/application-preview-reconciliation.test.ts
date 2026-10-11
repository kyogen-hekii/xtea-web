import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { type AggregateDialog, type AggregateWrite } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

for (const remove of [false, true])
  test(`INT-RV01: discard stale preview reconciles all guest constraints/diagnostics with ${remove ? 'removed row' : 'newer row/header input'} before CHECK/SAVE`, async () => {
    const f = rowAdditionFixture('PreviewReconciliation');
    const title = f.header.id + '_TITLE';
    const label = f.detail.id + '_LABEL';
    f.detail.scripts.push({
      id: 'mutate-preview',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(instance.getVariant('title') && instance.getVariant('title')!==${title})throw Error('header identity lost');instance.setVariant('title',${title});if(${title}.oldValue!=='before')throw Error('old value lost');if(${label}.value==='stale') {${title}.value='stale calculation';${title}.setEditable(false);${title}.setEnabled(false);${title}.setColor('red');${title}.setError('stale diagnostic');${title}.setWarning('stale warning');${title}.setValueList(['stale calculation']);${label}.setEditable(false);${label}.setError('stale row diagnostic');session.setAttribute('StalePreview','yes');}`,
    });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-preview-reconcile-')));
    const id = store.create({ name: 'Preview reconciliation' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    let state = await store.startExecution(
      id,
      f.edit.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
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
    const dialog = (): AggregateDialog => {
      if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
      return state.pending.dialog;
    };
    const rowId = randomUUID();
    const initial: AggregateWrite = {
      definitionRevision: 1,
      key: f.key,
      revision: dialog().snapshot.revision,
      offerRevision: dialog().snapshot.offerRevision,
      header: { ...f.key, TITLE: 'before' },
      rows: [
        {
          operation: 'create',
          rowId,
          values: { ...f.key, [f.code]: 'A', [f.version]: '1', LABEL: 'initial', COST: '2.50' },
        },
      ],
    };
    await reply({
      action: 'aggregateRow',
      aggregate: initial,
      row: { rowId, version: 0, values: initial.rows[0]!.values },
    });
    const before = structuredClone(dialog().snapshot);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
    const persisted = () => ({
      header: db.prepare('SELECT * FROM ' + table(f.header.id)).all(),
      detail: db.prepare('SELECT * FROM ' + table(f.detail.id)).all(),
      versions: db
        .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
        .all(),
      history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
    });
    try {
      const original = persisted();
      const stale = structuredClone(dialog().input!);
      stale.rows[0]!.values.LABEL = 'stale';
      const row = { rowId, version: 1, values: stale.rows[0]!.values };
      await reply({ action: 'aggregateRow', aggregate: stale, row });
      const source = f.header.id + '.TITLE';
      expect(dialog().snapshot.header.values[source]).toBe('stale calculation');
      expect(dialog().snapshot.header.fieldStates?.[source]).toMatchObject({
        editable: false,
        enabled: false,
        invalid: true,
        error: 'stale diagnostic',
        warning: 'stale warning',
        color: 'red',
        valueList: ['stale calculation'],
      });
      const latest = structuredClone(stale);
      latest.header.TITLE = 'newer input';
      latest.rows = remove
        ? []
        : [{ ...latest.rows[0]!, values: { ...latest.rows[0]!.values, LABEL: 'newer row' } }];
      await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
      expect(dialog().message).toBe('');
      expect(dialog().input!.header.TITLE).toBe('newer input');
      expect(dialog().input!.rows).toHaveLength(remove ? 0 : 1);
      expect(dialog().snapshot.header.fieldStates).toEqual(before.header.fieldStates);
      expect(dialog().snapshot.previews).toEqual(before.previews);
      expect(persisted()).toEqual(original);
      await reply({ action: 'check', aggregate: dialog().input });
      expect(dialog().message).toContain('まだ保存していません');
      expect(dialog().snapshot.header.values[source]).toBe('newer input');
      expect(dialog().snapshot.header.fieldStates).toEqual(before.header.fieldStates);
      expect(persisted()).toEqual(original);
      await reply({ action: 'save', aggregate: dialog().input });
      expect(state.result?.RETURN_CODE, JSON.stringify(state)).toBe('20');
      expect(db.prepare('SELECT TITLE FROM ' + table(f.header.id)).get()!.TITLE).toBe(
        'newer input',
      );
      const saved = db.prepare('SELECT LABEL FROM ' + table(f.detail.id)).all();
      expect(saved).toEqual(remove ? [] : [{ LABEL: 'newer row' }]);
      expect(store.activeApplication(id, 'owner').session.attributes.StalePreview).toBeUndefined();
    } finally {
      db.close();
    }
  });

for (const preExisting of [true, false])
  test(`INT-RV01: discard cannot relax ${preExisting ? 'pre-existing' : 'already accepted preview'} readonly constraints`, async () => {
    const f = rowAdditionFixture('ReadonlyPreview');
    (preExisting ? f.header : f.detail).scripts.push({
      id: 'readonly',
      name: '',
      event: preExisting ? 'AR' : 'BC',
      phase: preExisting ? 'AR()' : 'BR()',
      attributes: {},
      text: `${f.header.id}_TITLE.setEditable(false);`,
    });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-readonly-preview-')));
    const id = store.create({ name: 'Readonly preview' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    let state = await store.startExecution(
      id,
      f.edit.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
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
    const dialog = (): AggregateDialog => {
      if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
      return state.pending.dialog;
    };
    const row = {
      rowId: randomUUID(),
      version: 0,
      values: { ...f.key, [f.code]: 'A', [f.version]: '1', LABEL: 'initial', COST: '2.50' },
    };
    const input: AggregateWrite = {
      definitionRevision: 1,
      key: f.key,
      revision: dialog().snapshot.revision,
      offerRevision: dialog().snapshot.offerRevision,
      header: { ...f.key, TITLE: 'before' },
      rows: [{ operation: 'create', rowId: row.rowId, values: row.values }],
    };
    await reply({ action: 'aggregateRow', aggregate: input, row });
    if (preExisting)
      await reply({
        action: 'aggregateRowDiscard',
        aggregate: { ...input, header: { ...input.header, TITLE: 'forged' } },
        row,
      });
    expect(dialog().input!.header.TITLE).toBe('before');
    expect(dialog().snapshot.header.fieldStates?.[f.header.id + '.TITLE']?.editable).toBe(false);
    await reply({ action: 'check', aggregate: dialog().input }); // Accept the current constraints.
    await reply({
      action: 'aggregateRowDiscard',
      aggregate: { ...dialog().input!, header: { ...f.key, TITLE: 'forged' } },
      row,
    });
    expect(dialog().message).toContain('最新の応答と一致しません');
    expect(dialog().input!.header.TITLE).toBe('before');
    expect(dialog().snapshot.header.fieldStates?.[f.header.id + '.TITLE']?.editable).toBe(false);
    await reply({ cancel: true });
  });
