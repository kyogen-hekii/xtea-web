import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QuickJSContext } from 'quickjs-emscripten';
import { capacityDefinition, capacityRow } from '../../../tools/capacity-workload';
import { newField, type ModelFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { applicationList } from './application-runtime';

/** Actual engine accounting, not elapsed time, RSS, or estimates from JSON size.
 * Access the owner's private VM only in this test: no product/script debug API. */
function heap(rules: RuleExecution) {
  const vm = Reflect.get(rules, 'vm') as QuickJSContext;
  const usage = vm.runtime.computeMemoryUsage();
  const memory = vm.dump(usage) as {
    memory_used_size: number;
    obj_count: number;
    prop_count: number;
  };
  usage.dispose();
  // The counters are private to the owner command, not guest globals.
  using result = Reflect.get(rules, 'serialize').call(
    rules,
    `JSON.stringify({
    scopes:Object.keys(__scopes).length,
    fields:Object.values(__scopes).reduce((n,scope)=>n+Object.keys(scope).length,0),
    graphObjects:__objects.size,
    transferObjects:__transferObjects.size,
    activeFields:Object.keys(__cells).length,
  })`,
  );
  const roots = JSON.parse(vm.getString(result));
  return { ...memory, ...roots } as typeof memory & {
    scopes: number;
    fields: number;
    graphObjects: number;
    transferObjects: number;
    activeFields: number;
  };
}
function setup(rows: number, binary = false, type: ModelFunction['type'] = 'XF100') {
  const definition = capacityDefinition();
  const document = definition.documents[0]!;
  const table = document.tables[0]!;
  const fn = document.functions.find(
    (f) => f.id === ({ XF110: 'BATCH', XF300: 'INQUIRY', XF310: 'AGGREGATE' }[type] ?? 'LIST'),
  )!;
  fn.type = type;
  fn.attributes.InitialReadCount = '100';
  if (binary) {
    table.fields.push({ ...newField('DATA', 'Bytes'), type: 'BYTEA', size: 0 });
    fn.columns.push({ source: 'ITEMS.DATA', caption: 'Bytes', visible: true, options: '' });
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-list-memory-')));
  const id = store.create({ name: 'Transient list memory' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
  transaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO ${physical} (ID,TITLE,AMOUNT${binary ? ',DATA' : ''}) VALUES (?,?,?${binary ? ',?' : ''})`,
    );
    for (let i = 0; i < rows; i++) {
      const row = capacityRow(i);
      insert.run(
        BigInt(row.ID),
        row.TITLE,
        row.AMOUNT,
        ...(binary ? [Buffer.from([i % 256])] : []),
      );
    }
  });
  return { store, id, db, document, table, fn, rules: new RuleExecution(db, document, fn.id) };
}

for (const binary of [false, true])
  test(`list root/heap probe (${binary ? 'native BYTEA' : 'scalar'})`, () => {
    const f = setup(1000, binary);
    try {
      const samples = [];
      let firstRoots: ReturnType<RuleExecution['nativeColumnObjects']> = {};
      let firstReply: string | null | undefined;
      for (let offset = 0; offset < 1000; offset += 100) {
        const page = applicationList(f.db, f.fn.id, { offset }, f.rules, true);
        expect(page.records).toHaveLength(100);
        if (offset === 0) {
          firstRoots = f.rules.nativeColumnObjects(page.records[0]!.values);
          firstReply = page.records[0]!.replyValues?.['ITEMS.DATA'];
        }
        samples.push({ read: offset + 100, ...heap(f.rules) });
      }
      console.log('O07 VM roots', binary ? 'BYTEA' : 'scalar', JSON.stringify(samples));
      expect(samples.at(-1)!.scopes).toBeLessThanOrEqual(1);
      expect(samples.at(-1)!.transferObjects).toBe(0);
      const graph = f.rules.mapGraph();
      expect(Object.keys(graph.nodes)).toHaveLength(2);
      if (binary) {
        const selected = f.rules.mapGraph(firstRoots);
        const ref = firstRoots['ITEMS.DATA'] as { t: 'ref'; v: string };
        expect(selected.nodes[ref.v]?.t).toBe('byteArray');
        expect('xeadDriver.XFByteArray@' + selected.nodes[ref.v]!.v.values.v.identity_).toBe(
          firstReply,
        );
        expect(Object.keys(selected.nodes)).toHaveLength(3);
        // A removed published entry can still have aliases in a caller VM.
        f.rules.mergeReturnMap(
          { bytes: { $xteaByteArray: true } },
          { t: 'props', v: { bytes: ref } },
        );
        f.rules.removeMapKeys('returnMap', Object.keys(f.rules.returnMap()));
        expect(f.rules.mapGraph().nodes[ref.v]?.t).toBe('byteArray');
      }
    } finally {
      f.rules.close();
      f.db.close();
    }
  });

for (const [type, binary, count] of [
  ['XF100', false, 1000],
  ['XF110', false, 100000],
  ['XF100', true, 100000],
] as const)
  test(`default-all ${type} ${count} ${binary ? 'BYTEA' : 'scalar'} rows fit the unchanged VM heap and preserve every offered key`, () => {
    const f = setup(count, binary, type);
    f.fn.attributes.InitialReadCount = '0';
    try {
      const page = applicationList(f.db, f.fn.id, {}, f.rules, true);
      expect(page.total).toBe(count);
      expect(page.readCount).toBe(count);
      expect(page.records).toHaveLength(count);
      expect(page.records.every((row, i) => row.key.ID === String(i + 1))).toBe(true);
      const snapshot = heap(f.rules);
      console.log(
        'O07 actual row/heap',
        count,
        type,
        binary ? 'BYTEA' : 'scalar',
        JSON.stringify(snapshot),
      );
      expect(snapshot.scopes).toBe(0);
      expect(snapshot.memory_used_size).toBeLessThan(16 * 1024 * 1024);
      expect(snapshot.transferObjects).toBe(0);
      expect(Object.keys(f.rules.mapGraph().nodes)).toHaveLength(2);
      if (binary) {
        const last = f.rules.nativeColumnObjects(page.records.at(-1)!.values);
        const selected = f.rules.mapGraph(last);
        const ref = last['ITEMS.DATA'] as { t: 'ref'; v: string };
        expect(selected.nodes[ref.v]?.t).toBe('byteArray');
        expect(Object.keys(selected.nodes)).toHaveLength(3);
      }
    } finally {
      f.rules.close();
      f.db.close();
    }
  }, 600_000);

for (const type of ['XF100', 'XF110'])
  test(`${type} retirement preserves BR/AR results, held field objects, variants and closures`, () => {
    const f = setup(1000, false, type);
    f.fn.attributes.InitialReadCount = '0';
    f.fn.scripts = [
      {
        id: 'before',
        name: 'before',
        event: 'BR',
        phase: '',
        attributes: {},
        text: `
      if(ITEMS_ID.value!==0)throw Error('BR must precede the physical read');
      globalThis.beforeCount=(globalThis.beforeCount||0)+1;`,
      },
      {
        id: 'after',
        name: 'after',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
      globalThis.afterCount=(globalThis.afterCount||0)+1;
      ITEMS_TITLE.value=ITEMS_TITLE.value+' #'+afterCount;
      if(afterCount===1) {
        globalThis.heldField=ITEMS_TITLE;heldField.marker={kept:true};
        globalThis.heldClosure=()=>heldField.value;instance.setVariant('held',heldField);
      } else if(heldField!==instance.getVariant('held') || !heldField.marker.kept)throw Error('held identity lost');`,
      },
    ];
    try {
      const page = applicationList(f.db, f.fn.id, {}, f.rules, true);
      expect(page.records).toHaveLength(1000);
      expect(page.records[0]!.values['ITEMS.TITLE']).toBe(capacityRow(0).TITLE + ' #1');
      expect(page.records.at(-1)!.values['ITEMS.TITLE']).toBe(capacityRow(999).TITLE + ' #1000');
      f.rules.run(
        [
          {
            id: 'check',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: `
      if(beforeCount!==1000 || afterCount!==1000 || heldClosure()!==${JSON.stringify(capacityRow(0).TITLE + ' #1')})throw Error('read results changed');
      heldField.setValue('held after read');if(heldClosure()!=='held after read')throw Error('closure lost');`,
          },
        ],
        'retained references',
      );
      expect(page.records[0]!.values['ITEMS.TITLE']).toBe(capacityRow(0).TITLE + ' #1');
      expect(heap(f.rules).scopes).toBe(0);
    } finally {
      f.rules.close();
      f.db.close();
    }
  });

test('QUERY BR bindings retire without replay or loss of script-held fields', () => {
  const f = setup(100);
  f.fn.scripts = [
    {
      id: 'query',
      name: '',
      event: 'BR',
      phase: '',
      attributes: { ReadScope: 'QUERY' },
      text: `
    globalThis.queryReads=(globalThis.queryReads||0)+1;
    if(queryReads===1)globalThis.queryField=ITEMS_TITLE;
    queryField.saved='still reachable';`,
    },
  ];
  try {
    for (let i = 0; i < 10; i++) {
      expect(applicationList(f.db, f.fn.id, {}, f.rules, true).records).toHaveLength(100);
      expect(heap(f.rules).scopes).toBe(0);
    }
    f.rules.run(
      [
        {
          id: 'check',
          name: '',
          event: '',
          phase: '',
          attributes: {},
          text: `
      if(queryReads!==10 || queryField.saved!=='still reachable')throw Error('query lifecycle');`,
        },
      ],
      'query binding',
    );
  } finally {
    f.rules.close();
    f.db.close();
  }
});

test('discarded native rows retain neither field indexes nor private offer roots', () => {
  const f = setup(1000, true);
  f.table.fields.push({ ...newField('FLAG', 'Flag'), type: 'INTEGER', size: 1, virtual: true });
  f.fn.columns.push({ source: 'ITEMS.FLAG', caption: 'Flag', visible: true, options: '' });
  f.fn.filters = [{ source: 'ITEMS.FLAG', caption: 'Odd', visible: true, options: 'EQ' }];
  f.fn.attributes.InitialReadCount = '0';
  f.fn.scripts = [
    {
      id: 'filter',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: 'ITEMS_FLAG.value=Number(ITEMS_ID.value)%2;',
    },
  ];
  try {
    const page = applicationList(f.db, f.fn.id, { filters: '{"0":"1"}' }, f.rules, true);
    expect(page.records).toHaveLength(500);
    expect(page.records.every((row) => Number(row.key.ID) % 2 === 1)).toBe(true);
    expect(heap(f.rules)).toMatchObject({ scopes: 0, graphObjects: 500, transferObjects: 0 });
  } finally {
    f.rules.close();
    f.db.close();
  }
});

test('invalidated private row roots retire, while a script-held native object republishes the same identity', () => {
  const f = setup(1000, true);
  f.fn.scripts = [
    {
      id: 'hold',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    if(!instance.getVariant('oldNative'))instance.setVariant('oldNative',ITEMS_DATA.value);`,
    },
  ];
  try {
    const first = applicationList(f.db, f.fn.id, {}, f.rules, true);
    const old = f.rules.nativeColumnObjects(first.records[0]!.values)['ITEMS.DATA'] as {
      t: 'ref';
      v: string;
    };
    expect(heap(f.rules).graphObjects).toBe(100);
    // The selection owner has invalidated these offers before a new search.
    f.rules.releasePrivateListColumns();
    expect(heap(f.rules).graphObjects).toBe(0);
    f.rules.run(
      [
        {
          id: 'publish',
          name: '',
          event: '',
          phase: '',
          attributes: {},
          text: `
      instance.parmMap.put('old',instance.getVariant('oldNative'));`,
        },
      ],
      'published held native',
    );
    const graph = f.rules.mapGraph();
    expect(graph.parameters.v.old).toEqual(old);
    expect(graph.nodes[old.v]?.t).toBe('byteArray');
    const next = applicationList(f.db, f.fn.id, {}, f.rules, true);
    const newer = f.rules.nativeColumnObjects(next.records[0]!.values)['ITEMS.DATA'];
    expect(newer).not.toEqual(old);
    expect(heap(f.rules).graphObjects).toBe(103); // two Maps, the published old value, 100 new offers
    f.rules.releasePrivateListColumns();
    expect(heap(f.rules).graphObjects).toBe(3);
    expect(f.rules.mapGraph().parameters.v.old).toEqual(old);
  } finally {
    f.rules.close();
    f.db.close();
  }
});

for (const type of ['XF100', 'XF110'] as const)
  test(`${type} retired row snapshots retain late state/reply/native display lookup without guest scopes`, () => {
    const f = setup(4, true, type);
    f.table.fields.push({ ...newField('FLAG', 'Virtual'), virtual: true });
    f.fn.columns.push({ source: 'ITEMS.FLAG', caption: 'Virtual', visible: true, options: '' });
    f.fn.scripts = [
      {
        id: 'state',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `
      ITEMS_TITLE.setColor(ITEMS_ID.value===1?'red':'blue');
      ITEMS_TITLE.setEnabled(false);ITEMS_TITLE.setEditable(false);
      ITEMS_TITLE.setValueList(['row'+ITEMS_ID.value,'shared']);
      ITEMS_FLAG.value='set-'+ITEMS_ID.value;ITEMS_FLAG.setColor('magenta');`,
      },
    ];
    try {
      const page = applicationList(f.db, f.fn.id, {}, f.rules, true);
      expect(page.records).toHaveLength(4);
      expect(heap(f.rules).scopes).toBe(0);
      for (const [index, row] of page.records.entries()) {
        const states = f.rules.states(row.values);
        expect(states.ITEMS_TITLE).toMatchObject({
          value: capacityRow(index).TITLE,
          oldValue: capacityRow(index).TITLE,
          color: index === 0 ? 'red' : 'blue',
          enabled: false,
          editable: false,
          valueList: [],
          columnOrigin: 'read',
        });
        expect(states.ITEMS_FLAG).toMatchObject({
          value: 'set-' + (index + 1),
          oldValue: 'set-' + (index + 1),
          columnOrigin: 'set',
          color: 'magenta',
        });
        expect(states.ITEMS_FLAG).not.toHaveProperty('ruleAssigned');
        expect(f.rules.states(row.values, true).ITEMS_FLAG!.ruleAssigned).toBe(true);
        expect(f.rules.assignedSources(row.values)).toContain('ITEMS_FLAG');
        expect(f.rules.assignedSources(row.values)).not.toContain('ITEMS_ID');
        expect(f.rules.columnReplyValues(row.values)).toEqual(row.replyValues);
        expect(f.rules.columnReadNulls(row.values)).toEqual(row.replyReadNulls);
        expect(f.rules.binaryDisplayValues(row.values)).toEqual(row.displayValues ?? {});
        // Every lookup is detached data, not a mutable cache exposed to callers.
        states.ITEMS_TITLE!.color = 'green';
        states.ITEMS_TITLE!.valueList!.push('tampered');
        expect(f.rules.states(row.values).ITEMS_TITLE!.color).not.toBe('green');
        expect(f.rules.states(row.values).ITEMS_TITLE!.valueList).toHaveLength(0);
      }
      const first = page.records[0]!,
        alias = { ...first.values };
      f.rules.transferScope(first.values, alias);
      expect(f.rules.states(alias)).toEqual(f.rules.states(first.values));
      // Reusing a scope for actual rule work invalidates the shared detached
      // slot for BOTH lookup aliases, restoring the live state path.
      f.rules.initialize(f.table, { ID: '1', TITLE: 'revived', AMOUNT: '2.00', DATA: null }, alias);
      f.rules.run(
        [
          {
            id: 'revive',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text: "ITEMS_TITLE.setColor('orange');",
          },
        ],
        'live rebound scope',
      );
      for (const scope of [first.values, alias])
        expect(f.rules.states(scope).ITEMS_TITLE).toMatchObject({
          value: 'revived',
          oldValue: 'revived',
          color: 'orange',
          enabled: true,
          valueList: [],
        });
      // An invalid/closed VM must not become usable through detached snapshots.
      const retired = page.records[1]!.values;
      Reflect.set(f.rules, 'vmFailure', 'retired owner failed');
      expect(() => f.rules.states(retired)).toThrow('retired owner failed');
      expect(() => f.rules.binaryDisplayValues(retired)).toThrow('retired owner failed');
      Reflect.set(f.rules, 'vmFailure', undefined);
      f.rules.close();
      expect(() => f.rules.states(retired)).toThrow('終了したルール実行');
    } finally {
      f.rules.close();
      f.db.close();
    }
  });

for (const type of ['XF300', 'XF310'])
  test(`${type} header picker reads a detached 50-row page without creating guest scopes`, () => {
    const f = setup(1000, false, type);
    try {
      const page = applicationList(f.db, f.fn.id, {}, f.rules);
      expect(page).toMatchObject({ total: 1000, limit: 50 });
      expect(page.records).toHaveLength(50);
      expect(Reflect.get(f.rules, 'vm')).toBeUndefined();
    } finally {
      f.rules.close();
      f.db.close();
    }
  });
