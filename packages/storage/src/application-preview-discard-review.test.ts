import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { newFunction, type AggregateDialog, type AggregateWrite } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

async function harness(
  configure: (f: ReturnType<typeof rowAdditionFixture>) => void = () => {},
  nested = false,
) {
  const f = rowAdditionFixture('DiscardReview');
  configure(f);
  const parent = newFunction('Parent', f.header, 'XF000');
  parent.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${f.edit.id}');`,
    },
  ];
  f.document.functions.push(parent);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-preview-discard-')));
  const id = store.create({ name: 'Discard review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  let state = await store.startExecution(
    id,
    nested ? parent.id : f.edit.id,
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
        values: {
          ...f.key,
          [f.code]: 'A',
          [f.version]: '1',
          LABEL: 'initial',
          COST: '2.50',
        },
      },
    ],
  };
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
  const raw = () => ({
    header: db.prepare('SELECT * FROM ' + table(f.header.id)).all(),
    detail: db.prepare('SELECT * FROM ' + table(f.detail.id)).all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
  });
  return { f, store, id, reply, dialog, initial, rowId, db, raw };
}

for (const nested of [false, true])
  for (const remove of [false, true])
    test(`INT-RV01 round 2: ${nested ? 'nested' : 'ordinary'} first preview discard retains ${remove ? 'deletion' : 'correctable row identity/offer'} through CHECK/SAVE`, async () => {
      const h = await harness(({ header, detail }) => {
        detail.scripts.push({
          id: 'initial-calculation',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `if(${header.id}_TITLE.value==='before') {${header.id}_TITLE.value='discarded calculation';${header.id}_TITLE.setEditable(false);}`,
        });
      }, nested);
      const { f, initial, rowId, reply, dialog, db, raw } = h;
      try {
        const original = raw();
        const row = { rowId, version: 1, values: initial.rows[0]!.values };
        await reply({ action: 'aggregateRow', aggregate: initial, row });
        expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe(
          'discarded calculation',
        );
        const latest = structuredClone(initial);
        latest.header.TITLE = 'newer header';
        if (remove) latest.rows = [];
        else latest.rows[0]!.values.COST = '3.50';
        await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
        expect(dialog().message).toBe('');
        expect(dialog().input!.header.TITLE).toBe('newer header');
        if (!remove) {
          expect(dialog().input!.rows[0]!.rowId).toBe(rowId);
          expect(dialog().previews[rowId]).toBeDefined();
          expect(dialog().previews[rowId]!.values[f.detail.id + '.LABEL']).toBe('initial');
        }
        expect(dialog().snapshot.header.fieldStates?.[f.header.id + '.TITLE']?.editable).toBe(true);
        expect(raw()).toEqual(original);
        await reply({ action: 'check', aggregate: dialog().input });
        expect(dialog().message).toContain('まだ保存していません');
        expect(raw()).toEqual(original);
        const saved = await reply({ action: 'save', aggregate: dialog().input });
        expect(saved.status, JSON.stringify(saved)).toBe('completed');
        expect(saved.result?.RETURN_CODE).toBe('20');
        expect(raw().header[0]!.TITLE).toBe('newer header');
        expect(raw().detail).toHaveLength(remove ? 0 : 1);
        if (!remove) expect(raw().detail[0]!.COST).toBe('3.50');
      } finally {
        db.close();
      }
    });

for (const discard of [false, true])
  test(`R20/INT-RV01: ${discard ? 'discarded' : 'acknowledged'} first-preview exception has its own variant retry lifetime`, async () => {
    const h = await harness(({ detail }) => {
      detail.scripts.push({
        id: 'reject-once',
        name: '',
        event: 'BC',
        phase: 'AR()',
        attributes: {},
        text: `if(${detail.id}_LABEL.value==='initial' && !instance.getVariant('previewRejected')) {instance.setVariant('previewRejected',true);throw Error('New preview rejected');}`,
      });
    });
    const { reply, initial, rowId, dialog, db, raw } = h;
    try {
      const original = raw();
      const row = { rowId, version: 1, values: initial.rows[0]!.values };
      await reply({ action: 'aggregateRow', aggregate: initial, row });
      expect(dialog().message).toContain('New preview rejected');
      if (discard) {
        const latest = structuredClone(initial);
        latest.rows[0]!.values.COST = '3.50';
        await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
        expect(dialog().message).toBe('');
        await reply({ action: 'check', aggregate: dialog().input });
        expect(dialog().message).toContain('New preview rejected');
      } else {
        await reply({ action: 'check', aggregate: dialog().input });
        expect(dialog().message).toContain('まだ保存していません');
      }
      expect(raw()).toEqual(original);
      const corrected = structuredClone(dialog().input!);
      corrected.rows[0]!.values.LABEL = 'corrected';
      const saved = await reply({ action: 'save', aggregate: corrected });
      expect(saved.result?.RETURN_CODE, JSON.stringify(saved)).toBe('20');
      expect(raw().detail[0]!.LABEL).toBe('corrected');
    } finally {
      db.close();
    }
  });

for (const invalid of [false, true])
  test(`INT-RV01 round 2: discard restores variant graph with ${invalid ? 'invalid' : 'valid'} one-time BC calculation, without replacing VM/field identities`, async () => {
    const h = await harness(({ header, detail }) => {
      header.scripts.push({
        id: 'retained-identities',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `var saved={title:${header.id}_TITLE,once:0,items:[0],map:instance.parmMap.clone()};saved.self=saved;saved.view=saved.map.keySet();saved.map.put(saved,0);instance.setVariant('saved',saved);instance.setVariant('map',saved.map);instance.setVariant('header',${header.id}_TITLE);`,
      });
      detail.scripts.push({
        id: 'once',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `var saved=instance.getVariant('saved');if(saved.title!==${header.id}_TITLE || saved.self!==saved || instance.getVariant('header')!==${header.id}_TITLE || instance.getVariant('map')!==saved.map)throw Error('VM identity lost');if(${header.id}_TITLE.oldValue!=='before')throw Error('old header lost');
        if(${detail.id}_LABEL.value==='stale' && !instance.getVariant('once') && !saved.once) {
          ${header.id}_TITLE.value=${JSON.stringify(invalid ? '' : 'computed header')};
          instance.setVariant('once',1);saved.once=1;saved.items[0]=1;saved.items.push(2);saved.map.put(saved,saved.map.get(saved)+1);saved.map.put('extra',1);
        }
        if(instance.getVariant('once')) {${header.id}_TITLE.setEnabled(false);${header.id}_TITLE.setWarning('computed once');}
        if(${detail.id}_LABEL.value==='stale' && (instance.getVariant('once') || saved.once) && (${header.id}_TITLE.value!==${JSON.stringify(invalid ? '' : 'computed header')} || saved.items.length!==2 || saved.map.get(saved)!==1 || !saved.view.contains('extra')))throw Error('variant/calculation incoherent');`,
      });
    });
    const { f, initial, rowId, reply, dialog, db, raw } = h;
    try {
      await reply({
        action: 'aggregateRow',
        aggregate: initial,
        row: {
          rowId,
          version: 1,
          values: initial.rows[0]!.values,
        },
      });
      const original = raw();
      const stale = structuredClone(dialog().input!);
      stale.rows[0]!.values.LABEL = 'stale';
      const row = { rowId, version: 2, values: stale.rows[0]!.values };
      await reply({ action: 'aggregateRow', aggregate: stale, row });
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe(
        invalid ? '' : 'computed header',
      );
      const latest = structuredClone(stale);
      latest.rows[0]!.values.COST = '3.50'; // Keep LABEL unchanged: the condition still applies.
      await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
      expect(dialog().message).toBe('');
      expect(dialog().input!.rows[0]!.values.LABEL).toBe('stale');
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
      for (const action of ['check', 'check', 'save'] as const) {
        const result = await reply({ action, aggregate: dialog().input });
        if (!invalid && action === 'save') {
          expect(result.result?.RETURN_CODE, JSON.stringify(result)).toBe('20');
          expect(raw().header[0]!.TITLE).toBe('computed header');
          expect(raw().detail[0]!.COST).toBe('3.50');
        } else {
          expect(dialog().message).not.toContain('variant/calculation incoherent');
          expect(dialog().message).toContain(invalid ? '入力' : 'まだ保存していません');
          expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe(
            invalid ? '' : 'computed header',
          );
          expect(dialog().snapshot.header.fieldStates?.[f.header.id + '.TITLE']).toMatchObject({
            enabled: false,
            warning: 'computed once',
          });
          expect(raw()).toEqual(original);
        }
      }
      if (invalid) await reply({ cancel: true });
    } finally {
      db.close();
    }
  });
