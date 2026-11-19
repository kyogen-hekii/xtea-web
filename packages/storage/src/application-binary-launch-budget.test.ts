import { expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { QuickJSContext } from 'quickjs-emscripten';
import { newDocument, newTable, newField, newFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { RecordInvocation } from './application-runtime';
import { RuleExecution } from './application-rule-execution';
import { ScriptExecution } from './application-execution';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';

function fixture(parentType: 'XF000' | 'XF200', size: number) {
  const document = newDocument('runtime', 'LAUNCH', 'Launch budget');
  const table = newTable('FILES', 'Files');
  table.fields = [
    { ...newField('ID', 'Id'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('DATA', 'Data'), type: 'BYTEA', size: 0, attributes: { ByteaTypeField: 'EXT' } },
    { ...newField('EXT', 'Extension'), type: 'VARCHAR', size: 20 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const parent = newFunction('PARENT', table, parentType),
    edit = newFunction('EDIT', table, 'XF200');
  if (parentType === 'XF000') parent.table = '';
  parent.scripts = [
    {
      id: 'open',
      name: 'open',
      event: parentType === 'XF000' ? 'execute' : 'AR',
      phase: parentType === 'XF000' ? '' : 'AR()',
      attributes: {},
      text: "instance.parmMap.put('ID','2');instance.callFunction('EDIT');",
    },
  ];
  document.tables = [table];
  document.functions = [parent, edit];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-byte-launch-')));
  const id = store.create({ name: 'Byte launch' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 256;
  const wire = Buffer.from(bytes.toString('base64'), 'ascii').toString('base64');
  for (const [key, value] of [
    ['1', null],
    ['2', wire],
  ] as const)
    store.writeApplicationRecord(id, 'EDIT', 'create', {
      definitionRevision: 1,
      values: { ID: key, DATA: value, EXT: 'bin' },
    });
  return { store, id, document, table, parent, wire, physicalBytes: Math.ceil(size / 3) * 4 };
}
function inspect(rules: RuleExecution) {
  rules.run([], 'trusted test inspection');
  const vm = Reflect.get(rules, 'vm') as QuickJSContext;
  // Inspect the existing owner bindings through its host-held command, not
  // through guest globals (which no longer contain the internal cell registry).
  using result = Reflect.get(rules, 'serialize').call(
    rules,
    `JSON.stringify(Object.values(__cells).filter(cell=>cell.definition.id==='DATA').map(cell=>({pending:!!cell.binaryPending,wire:cell.raw?.length??0,materialized:cell.binaryValue instanceof NativeByteArray})))`,
  );
  return JSON.parse(vm.getString(result));
}
for (const parentType of ['XF000', 'XF200'] as const)
  for (const size of [0, 562_500])
    test(`${parentType} OPEN has zero byte-array materialization until an explicit read (${size} file bytes)`, async () => {
      const f = fixture(parentType, size);
      const owners = new Set<RuleExecution>();
      const initialize = RuleExecution.prototype.initialize;
      const watch = vi.spyOn(RuleExecution.prototype, 'initialize').mockImplementation(function (
        this: RuleExecution,
        ...args: Parameters<RuleExecution['initialize']>
      ) {
        owners.add(this);
        return initialize.apply(this, args);
      });
      const dialog = RecordInvocation.prototype.dialog;
      let now = Date.now(),
        hostCost = 0,
        charged = false;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      const host = vi.spyOn(RecordInvocation.prototype, 'dialog').mockImplementation(function (
        this: RecordInvocation,
        ...args: Parameters<RecordInvocation['dialog']>
      ) {
        const result = dialog.apply(this, args);
        if (result.functionId === 'EDIT' && !charged) {
          charged = true;
          hostCost = Math.ceil(f.wire.length / 100);
          now += hostCost;
        }
        return result;
      });
      try {
        const state = await f.store.startExecution(
          f.id,
          'PARENT',
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: parentType === 'XF200' ? { ID: '1' } : {},
          },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending?.dialog.kind).toBe('record');
        if (size) expect(hostCost).toBeGreaterThan(SCRIPT_STEP_BUDGET_MS);
        const rules = [...owners].find((owner) => Reflect.get(owner, 'functionId') === 'EDIT')!;
        expect(inspect(rules)).toEqual([
          { pending: true, wire: f.wire.length, materialized: false },
        ]);
        // The actual user getter, not opening/checking/serializing the form, pays
        // for materialization. Current identity and native old-value cast survive.
        rules.run(
          [
            {
              id: 'read',
              name: 'read',
              event: '',
              phase: '',
              attributes: {},
              text: `
        const bytes=FILES_DATA.getValue();if(!(bytes instanceof Int8Array)||bytes.length!==${f.physicalBytes})throw Error('byte read');
        if(FILES_DATA.getValue()!==bytes)throw Error('identity');
        let cast=false;try{FILES_DATA.getOldValue();}catch(e){cast=true;}if(!cast)throw Error('old cast');`,
            },
          ],
          'explicit byte read',
        );
        expect(inspect(rules)).toEqual([
          { pending: false, wire: f.wire.length, materialized: true },
        ]);
      } finally {
        host.mockRestore();
        clock.mockRestore();
        watch.mockRestore();
        await f.store.closeExecutions();
      }
    });

test('a real XF000 guest loop after a host turn still exhausts the unchanged deadline', async () => {
  const f = fixture('XF000', 0);
  f.parent.scripts[0]!.text = "instance.setStatusMessage('host completed');for(;;){}";
  f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
  f.store.applyApplication(f.id, 2, f.document.id);
  let now = Date.now(),
    tick = false;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (tick ? (now += 1000) : now));
  const prototype = ScriptExecution.prototype as unknown as {
    control: (...args: unknown[]) => Promise<unknown>;
  };
  const original = prototype.control;
  const control = vi.spyOn(prototype, 'control').mockImplementation(async function (
    this: ScriptExecution,
    ...args: unknown[]
  ) {
    const result = await original.apply(this, args);
    if ((args[0] as { action: string }).action === 'status') tick = true;
    return result;
  });
  try {
    const state = await f.store.startExecution(
      f.id,
      'PARENT',
      { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
      'owner',
    );
    expect(state.status).toBe('failed');
    expect(state.error).toMatch(/interrupted|実行時間/);
  } finally {
    control.mockRestore();
    clock.mockRestore();
    await f.store.closeExecutions();
  }
});

test('retained RuleExecution guest work after host return still consumes its unchanged step budget', async () => {
  const f = fixture('XF200', 0);
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, 'PARENT');
  let now = Date.now(),
    tick = false;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (tick ? (now += 1000) : now));
  await rules.enableAsync(async () => {
    now += 100000;
    tick = true;
    return { parameters: {}, returnMap: { RETURN_CODE: '00' } };
  });
  const fn = {
    ...f.parent,
    scripts: [
      {
        id: 'loop',
        name: 'loop',
        event: 'AR',
        phase: '',
        attributes: {},
        text: "instance.callFunction('EDIT');for(;;){}",
      },
    ],
  };
  try {
    await expect(
      rules.evaluateAsync(f.table, fn, { ID: '1', DATA: null, EXT: 'bin' }, 'AR', ''),
    ).rejects.toThrow(/実行時間/);
  } finally {
    clock.mockRestore();
    rules.close();
    db.close();
    await f.store.closeExecutions();
  }
});

test('synchronous recovery getters remain interruptible while a RuleExecution host control is pending', async () => {
  const f = fixture('XF200', 0);
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, 'PARENT');
  let release!: (value: unknown) => void, started!: () => void;
  const ready = new Promise<void>((done) => {
    started = done;
  });
  await rules.enableAsync(() => {
    started();
    return new Promise((done) => {
      release = done;
    });
  });
  const scope = { 'FILES.ID': '1', 'FILES.DATA': null, 'FILES.EXT': 'bin' };
  const fn = {
    ...f.parent,
    scripts: [
      {
        id: 'hold',
        name: 'hold',
        event: 'AR',
        phase: '',
        attributes: {},
        text: `Object.defineProperty(FILES_ID,'color',{get(){for(;;){}}});instance.callFunction('EDIT');`,
      },
    ],
  };
  const pending = rules
    .evaluateAsync(f.table, fn, { ID: '1', DATA: null, EXT: 'bin' }, 'AR', '', undefined, scope)
    .then(
      () => null,
      (error: unknown) => error,
    );
  await ready;
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  try {
    expect(() => rules.states(scope)).toThrow(/実行時間/);
    release({ parameters: {}, returnMap: { RETURN_CODE: '00' } });
    expect(await pending).toBeInstanceOf(Error);
  } finally {
    release?.({ parameters: {}, returnMap: { RETURN_CODE: '00' } });
    await pending;
    clock.mockRestore();
    rules.close();
    db.close();
    await f.store.closeExecutions();
  }
});
