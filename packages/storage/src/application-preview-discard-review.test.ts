import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { newFunction, type AggregateDialog, type AggregateWrite } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { RuleExecution } from './application-rule-execution';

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
  return { f, store, id, executionId: state.id, reply, dialog, initial, rowId, db, raw };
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
        await reply({ action: 'aggregateRowPrepare', aggregate: initial, row });
        expect(dialog().previewIntent).toEqual({ rowId, version: row.version });
        expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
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

for (const lifetime of ['variant', 'global closure'] as const)
  for (const discard of [false, true])
    test(`R20/INT-RV01: ${discard ? 'discarded intent' : 'acknowledged exception'} preserves ${lifetime} retry lifetime`, async () => {
      const h = await harness(({ header, detail }) => {
        if (lifetime === 'global closure')
          header.scripts.push({
            id: 'retry-state',
            name: '',
            event: 'AR',
            phase: 'AR()',
            attributes: {},
            text: `var rejectOnce=(function(){let used=false;return function(){if(!used){used=true;return true;}return false;};})();`,
          });
        detail.scripts.push({
          id: 'reject-once',
          name: '',
          event: 'BC',
          phase: 'AR()',
          attributes: {},
          text: `if(${detail.id}_LABEL.value==='initial' && ${lifetime === 'variant' ? "!instance.getVariant('previewRejected')" : 'rejectOnce()'}) {${lifetime === 'variant' ? "instance.setVariant('previewRejected',true);" : ''}throw Error('New preview rejected');}`,
        });
      });
      const { reply, initial, rowId, dialog, db, raw } = h;
      try {
        const original = raw();
        const row = { rowId, version: 1, values: initial.rows[0]!.values };
        await reply({
          action: discard ? 'aggregateRowPrepare' : 'aggregateRow',
          aggregate: initial,
          row,
        });
        expect(dialog().message).toBe(
          discard
            ? ''
            : 'ルールの実行を取り消しました: reject-once [BC/AR()]: New preview rejected',
        );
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

for (const kind of ['variant', 'global closure'] as const)
  for (const target of ['header', 'detail'] as const)
    test(`INT-RV01 acknowledged ${kind} exception retains invalid ${target} calculation with consumed flag, never fake retry success`, async () => {
      const h = await harness(({ header, detail }) => {
        const title = header.id + '_TITLE';
        const label = detail.id + '_LABEL';
        const calculation = target === 'header' ? title : label;
        if (target === 'detail')
          detail.fields.find((field) => field.id === 'LABEL')!.nullable = false;
        header.scripts.push({
          id: 'state',
          name: '',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `var retainedTitle=${title};var consumed=(function(){let once=0;return {get:()=>once,put:()=>once++};})();`,
        });
        const get = kind === 'variant' ? "instance.getVariant('invalidOnce')" : 'consumed.get()';
        const put =
          kind === 'variant' ? "instance.setVariant('invalidOnce',1);" : 'consumed.put();';
        detail.scripts.push({
          id: 'invalid-then-error',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `if(retainedTitle!==${title} || ${title}.oldValue!=='before')throw Error('identity lost');if(typeof retainedDetail==='undefined'){var retainedDetail=${label};}else if(retainedDetail!==${label} || ${label}.oldValue!==${label}.getNullValue())throw Error('detail identity/oldValue lost');if(${label}.value==='stale' && !${get}){${calculation}.value='';${calculation}.setEnabled(false);${put}throw Error('acknowledged rejection');}`,
        });
      });
      const { f, reply, initial, rowId, dialog, db, raw } = h;
      const calculated = () =>
        target === 'header'
          ? dialog().snapshot.header.values[f.header.id + '.TITLE']
          : dialog().previews[rowId]!.values[f.detail.id + '.LABEL'];
      try {
        const original = raw();
        initial.rows[0]!.values.LABEL = 'stale';
        await reply({
          action: 'aggregateRow',
          aggregate: initial,
          row: { rowId, version: 1, values: initial.rows[0]!.values },
        });
        expect(dialog().message).toContain('acknowledged rejection');
        expect(calculated()).toBe('');
        for (const action of ['check', 'check', 'save']) {
          await reply({ action, aggregate: dialog().input });
          expect(dialog().message).not.toContain('identity');
          expect(dialog().message).not.toContain('acknowledged rejection');
          expect(dialog().message).toContain('入力');
          expect(calculated()).toBe('');
          expect(raw()).toEqual(original);
        }
        await reply({ cancel: true });
      } finally {
        db.close();
      }
    });

test('INT-RV01 compatibility row exception retains its lexical calculation/flag pair in the same VM', () => {
  const f = rowAdditionFixture('CompatibilityState');
  f.header.scripts.push({
    id: 'state',
    name: '',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `var identity=${f.header.id}_TITLE;var consumed=(function(){let once=0;return {get:()=>once,put:()=>once++};})();`,
  });
  f.detail.scripts.push({
    id: 'invalid-then-error',
    name: '',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: `if(identity!==${f.header.id}_TITLE || ${f.header.id}_TITLE.oldValue!=='before')throw Error('identity lost');if(!consumed.get()){${f.header.id}_TITLE.value='';${f.header.id}_TITLE.setEnabled(false);consumed.put();throw Error('acknowledged rejection');}`,
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-compat-script-state-')));
  const id = store.create({ name: 'Compatibility state' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'before' },
  });
  const snapshot = store.applicationAggregate(id, f.edit.id, f.key, 'owner');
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
  try {
    const original = raw();
    const rowId = randomUUID();
    const values = { ...f.key, [f.code]: 'A', [f.version]: '1', LABEL: 'stale', COST: '2.50' };
    expect(() =>
      store.previewAggregateRow(
        id,
        f.edit.id,
        { key: f.key, revision: snapshot.revision, rowId, version: 1, values },
        'owner',
      ),
    ).toThrow('acknowledged rejection');
    for (const check of [true, true, false]) {
      const current = store.applicationAggregate(id, f.edit.id, f.key, 'owner', true);
      expect(current.header.values[f.header.id + '.TITLE']).toBe('');
      const input: AggregateWrite = {
        definitionRevision: 1,
        key: f.key,
        revision: current.revision,
        offerRevision: current.offerRevision,
        header: { ...f.key, TITLE: '' },
        rows: [{ operation: 'create', rowId, values }],
      };
      expect(() =>
        check
          ? store.writeApplicationAggregate(id, f.edit.id, input, 'owner', true)
          : store.writeApplicationAggregate(id, f.edit.id, input, 'owner'),
      ).toThrow('入力');
      expect(raw()).toEqual(original);
    }
  } finally {
    db.close();
  }
});

test('INT-RV01 intent acceptance is exact and executed calculations cannot be discarded', async () => {
  const h = await harness(({ header, detail }) => {
    header.scripts.push({
      id: 'counter',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `let once=0;var identity=${header.id}_TITLE;var pendingOnce={get:()=>once,consume:()=>once++};`,
    });
    detail.scripts.push({
      id: 'calculate',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(identity!==${header.id}_TITLE || ${header.id}_TITLE.oldValue!=='before')throw Error('identity lost');if(${detail.id}_LABEL.value==='stale' && !pendingOnce.get()){${header.id}_TITLE.value='';pendingOnce.consume();}${header.id}_TITLE.setEnabled(!pendingOnce.get());`,
    });
  });
  const { f, reply, initial, rowId, dialog, raw, db } = h;
  try {
    const original = raw();
    initial.rows[0]!.values.LABEL = 'stale';
    const row = { rowId, version: 1, values: initial.rows[0]!.values };
    await reply({ action: 'aggregateRowPrepare', aggregate: initial, row });
    expect(dialog().previewIntent).toEqual({ rowId, version: 1 });
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
    await reply({
      action: 'aggregateRow',
      aggregate: initial,
      row: { ...row, values: { ...row.values, COST: '9.00' } },
    });
    expect(dialog().message).toContain('最新の準備と一致しません');
    expect(dialog().previewIntent).toEqual({ rowId, version: 1 });
    await reply({ action: 'aggregateRow', aggregate: initial, row });
    expect(dialog().message).toBe('');
    expect(dialog().previewIntent).toBeUndefined();
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
    await reply({ action: 'aggregateRowDiscard', aggregate: initial, row });
    expect(dialog().message).toContain('最新の応答と一致しません');
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
    await reply({ action: 'check', aggregate: dialog().input });
    expect(dialog().message).toContain('入力');
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
    expect(raw()).toEqual(original);
    await reply({ cancel: true });
  } finally {
    db.close();
  }
});

test('INT-RV01 script-free intent does not invoke script-defined global field accessors during binding', async () => {
  const h = await harness(({ header, detail }) => {
    header.scripts.push({
      id: 'accessor',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `var accesses=(function(){let once=0,detail;const title=${header.id}_TITLE;Object.defineProperty(globalThis,${JSON.stringify(detail.id + '_LABEL')},{configurable:true,get:function(){return detail;},set:function(cell){detail=cell;if(!once++){title.value='';title.setEnabled(false);}}});return ()=>once;})();`,
    });
    detail.scripts.push({
      id: 'assert-accessor',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(accesses()!==1 || ${header.id}_TITLE.oldValue!=='before')throw Error('accessor state lost');`,
    });
  });
  const { f, reply, initial, rowId, dialog, raw, db } = h;
  try {
    const original = raw();
    const row = { rowId, version: 1, values: initial.rows[0]!.values };
    await reply({ action: 'aggregateRowPrepare', aggregate: initial, row });
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
    const latest = structuredClone(initial);
    latest.rows[0]!.values.COST = '3.50';
    await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
    expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
    for (const action of ['check', 'check', 'save']) {
      await reply({ action, aggregate: dialog().input });
      expect(dialog().message).not.toContain('accessor state lost');
      expect(dialog().message).toContain('入力');
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
      expect(raw()).toEqual(original);
    }
    await reply({ cancel: true });
  } finally {
    db.close();
  }
});

for (const nested of [false, true])
  test(`INT-RV01 round 4: ${nested ? 'nested' : 'ordinary'} parmMap getter cannot consume an invalid calculation during quantity-only intent discard`, async () => {
    const h = await harness(({ header, detail }) => {
      const title = header.id + '_TITLE';
      header.scripts.push({
        id: 'parm-getter',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `var retainedTitle=${title};var previewOnce=0;var parmReads=0;var probe={};Object.defineProperty(probe,'read',{enumerable:true,get:function(){if(++parmReads===3){retainedTitle.value='';retainedTitle.setEnabled(false);previewOnce=1;}return parmReads;}});instance.parmMap.put('Probe',probe);`,
      });
      detail.scripts.push({
        id: 'once',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(retainedTitle!==${title} || ${title}.oldValue!=='before')throw Error('identity/oldValue lost');if(${detail.id}_LABEL.value==='stale' && !previewOnce){${title}.value='';${title}.setEnabled(false);previewOnce=1;}`,
      });
    }, nested);
    const { f, initial, rowId, reply, dialog, raw, db } = h;
    try {
      const original = raw();
      initial.rows[0]!.values.LABEL = 'stale';
      const row = { rowId, version: 1, values: initial.rows[0]!.values };
      await reply({ action: 'aggregateRowPrepare', aggregate: initial, row });
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
      const latest = structuredClone(initial);
      latest.rows[0]!.values.COST = '3.50';
      await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
      for (const action of ['check', 'check', 'save']) {
        await reply({ action, aggregate: dialog().input });
        expect(dialog().message).toContain('入力');
        expect(dialog().message).not.toContain('identity/oldValue lost');
        expect(dialog().message).not.toContain('まだ保存していません');
        expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
        expect(dialog().snapshot.header.fieldStates![f.header.id + '.TITLE']!.enabled).toBe(false);
        expect(raw()).toEqual(original);
      }
      await reply({ cancel: true });
    } finally {
      db.close();
    }
  });

for (const nested of [false, true])
  test(`INT-RV01 round 4: ${nested ? 'nested' : 'ordinary'} intent success/errors/redraw never enter guest VM; real actions refresh parameter controls`, async () => {
    const h = await harness(({ edit, header, detail }) => {
      edit.buttons = [
        { caption: 'Save', action: 'UPDATE', number: '1', position: 0 },
        { caption: 'Check', action: 'CHECK', number: '2', position: 1 },
        { caption: 'Add', action: 'ADD_ROW', number: '3', position: 2 },
        { caption: 'Remove', action: 'REMOVE_ROW', number: '4', position: 3 },
      ];
      header.scripts.push({
        id: 'controls',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `var retainedTitle=${header.id}_TITLE;var parmReads=0;var probe={};Object.defineProperty(probe,'read',{enumerable:true,get:function(){retainedTitle.setWarning('parameter reads '+(++parmReads));return parmReads;}});instance.parmMap.put('Probe',probe);instance.parmMap.put('DISABLED_BUTTON_LIST','4');`,
      });
      detail.scripts.push({
        id: 'change-controls',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(retainedTitle!==${header.id}_TITLE || retainedTitle.oldValue!=='before' || probe!==instance.parmMap.get('Probe'))throw Error('identity/oldValue lost');if(${detail.id}_LABEL.value==='disable'){instance.parmMap.put('DISABLED_BUTTON_LIST','1,4');throw Error('acknowledged controls change');}if(${detail.id}_LABEL.value==='enable')instance.parmMap.put('DISABLED_BUTTON_LIST','');`,
      });
    }, nested);
    const { f, store, id, executionId, initial, rowId, reply, dialog, raw, db } = h;
    // All synchronous VM entries (including map/field serialization) pass through
    // context(); async rule execution binds through it before evaluating user code.
    const guest = vi.spyOn(RuleExecution.prototype as unknown as { context(): unknown }, 'context');
    try {
      const original = raw();
      const controls = { save: true, check: true, add: true, remove: false, delete: false };
      const warning = () => dialog().snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning;
      expect(dialog().operations).toEqual(controls);
      const initialWarning = 'parameter reads 1 parameter reads 2';
      expect(warning()).toBe(initialWarning);
      const row = { rowId, version: 1, values: initial.rows[0]!.values };
      await reply({ action: 'aggregateRowPrepare', aggregate: initial, row });
      const prepared = structuredClone(dialog());
      const latest = structuredClone(initial);
      latest.rows[0]!.values.COST = '3.50';
      await reply({
        action: 'aggregateRowDiscard',
        aggregate: latest,
        row: { ...row, version: 2 },
      });
      expect(dialog().message).toContain('最新の応答と一致しません');
      expect(dialog().previewIntent).toEqual({ rowId, version: 1 });
      await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
      expect(dialog().message).toBe('');
      await reply({
        action: 'aggregateRowPrepare',
        aggregate: latest,
        row: {
          rowId: randomUUID(),
          version: 1,
          values: { ...row.values, [f.header.keys[0]!.fields[0]!]: '999' },
        },
      });
      expect(dialog().message).toContain('別の見出し');
      expect(dialog().operations).toEqual(controls);
      expect(warning()).toBe(initialWarning);
      const state = store.executionState(id, executionId, 'owner');
      expect(state.pending!.dialog).toEqual(dialog());
      expect(guest).not.toHaveBeenCalled();
      expect(prepared.snapshot.header).toEqual(dialog().snapshot.header);
      expect(raw()).toEqual(original);
      const disabled = structuredClone(dialog().input!);
      disabled.rows[0]!.values.LABEL = 'disable';
      await reply({
        action: 'aggregateRow',
        aggregate: disabled,
        row: { rowId, version: 2, values: disabled.rows[0]!.values },
      });
      expect(dialog().message).toContain('acknowledged controls change');
      expect(dialog().operations).toEqual({ ...controls, save: false });
      const acknowledgedWarning = initialWarning + ' parameter reads 3 parameter reads 4';
      expect(warning()).toBe(acknowledgedWarning);
      expect(guest).toHaveBeenCalled();
      guest.mockClear();
      await expect(reply({ action: 'save', aggregate: dialog().input })).rejects.toThrow('UPDATE');
      const nextRow = { rowId, version: 3, values: dialog().input!.rows[0]!.values };
      await reply({ action: 'aggregateRowPrepare', aggregate: dialog().input, row: nextRow });
      await reply({ action: 'aggregateRowDiscard', aggregate: dialog().input, row: nextRow });
      expect(dialog().operations).toEqual({ ...controls, save: false });
      expect(warning()).toBe(acknowledgedWarning);
      expect(guest).not.toHaveBeenCalled();
      const enabled = structuredClone(dialog().input!);
      enabled.rows[0]!.values.LABEL = 'enable';
      await reply({ action: 'check', aggregate: enabled });
      expect(dialog().message).toContain('まだ保存していません');
      expect(dialog().operations).toEqual({
        save: true,
        check: true,
        add: true,
        remove: true,
        delete: false,
      });
      expect(warning()).toBe('parameter reads 5 parameter reads 6');
      expect(raw()).toEqual(original);
      const saved = await reply({ action: 'save', aggregate: dialog().input });
      expect(saved.result?.RETURN_CODE, JSON.stringify(saved)).toBe('20');
      expect(raw().detail[0]!.LABEL).toBe('enable');
      expect(raw().detail[0]!.COST).toBe('3.50');
    } finally {
      guest.mockRestore();
      db.close();
    }
  });

for (const kind of ['global var', 'closure', 'lexical graph'] as const)
  test(`INT-RV01 round 3: ${kind} one-time invalid calculation cannot become success after quantity-only stale preview discard`, async () => {
    const h = await harness(({ header, detail }) => {
      const title = header.id + '_TITLE';
      const init =
        kind === 'global var'
          ? `var previewOnce=0;var retainedTitle=${title};function consumed(){return previewOnce;}function consume(){previewOnce=1;}`
          : kind === 'closure'
            ? `var retainedTitle=${title};var state=(function(){let once=0;const graph={title:retainedTitle,items:[]};return {consumed:()=>once,consume:()=>{once++;graph.items.push(graph);},identity:()=>graph.title===retainedTitle};})();function consumed(){return state.consumed();}function consume(){state.consume();}`
            : `let previewOnce=0;const graph={title:${title},items:[],map:new Map()};graph.self=graph;var retainedTitle=${title};function consumed(){return previewOnce;}function consume(){previewOnce++;graph.items.push(graph);graph.map.set(graph,previewOnce);}`;
      header.scripts.push({
        id: 'globals',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: init,
      });
      detail.scripts.push({
        id: 'global-once',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `if(retainedTitle!==${title} || ${title}.oldValue!=='before')throw Error('identity/oldValue lost');if(${detail.id}_LABEL.value==='stale' && !consumed()){${title}.value='';consume();}if(consumed()){${title}.setEnabled(false);${title}.setWarning('consumed once');if(consumed()!==1)throw Error('global/calculation incoherent');}`,
      });
    });
    const { f, initial, rowId, reply, dialog, db, raw } = h;
    try {
      await reply({
        action: 'aggregateRow',
        aggregate: initial,
        row: { rowId, version: 1, values: initial.rows[0]!.values },
      });
      const original = raw();
      const stale = structuredClone(dialog().input!);
      stale.rows[0]!.values.LABEL = 'stale';
      const row = { rowId, version: 2, values: stale.rows[0]!.values };
      await reply({ action: 'aggregateRowPrepare', aggregate: stale, row });
      expect(dialog().previewIntent).toEqual({ rowId, version: row.version });
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
      const latest = structuredClone(stale);
      latest.rows[0]!.values.COST = '3.50';
      await reply({ action: 'aggregateRowDiscard', aggregate: latest, row });
      for (const action of ['check', 'check', 'save'] as const) {
        await reply({ action, aggregate: dialog().input });
        expect(dialog().message).not.toContain('global/calculation incoherent');
        expect(dialog().message).toContain('入力');
        expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('');
        expect(raw()).toEqual(original);
      }
      await reply({ cancel: true });
    } finally {
      db.close();
    }
  });

for (const invalid of [false, true])
  test(`INT-RV01: cancelling script-free intent preserves variant graph with ${invalid ? 'invalid' : 'valid'} one-time BC calculation, without replacing VM/field identities`, async () => {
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
      await reply({ action: 'aggregateRowPrepare', aggregate: stale, row });
      expect(dialog().previewIntent).toEqual({ rowId, version: row.version });
      expect(dialog().snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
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
