import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { QuickJSContext, QuickJSAsyncContext, newAsyncContext } from 'quickjs-emscripten';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { newFunction, type ApplicationDefinition, type ModelScript } from '@xtea/model';
import { afterEach, expect, test, vi } from 'vitest';
import { executionFixture } from '../../../tests/fixtures/execution';
import { createXf000VmOwner } from './application-execution';
import { OwnerClose, type OwnerCloseReceivers } from './application-owner-close';
import { isOrdinaryScriptFault, RuleExecution, RuleVMError } from './application-rule-execution';
import { ProjectStore } from './index';
import { bindSession, newRuntimeSession } from './application-session';
import { bindTransactionGuard } from './connection-authorization';
import { classifyTableOperatorConstruction } from './application-table-operator';
import * as sqlReplayHost from './application-sql-replay';
import { TableEvaluators } from './application-table-evaluator';
import { projectOffer } from './application-offer-projection';
import { isTerminalHostError, StorageError, terminalHostError } from './errors';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import { closeDatabase, openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const rule = (text: string): ModelScript => ({
  id: 'close',
  name: 'close',
  event: 'AR',
  phase: 'AR()',
  text,
  attributes: {},
});
function fixture(imported = false) {
  const source = executionFixture('OwnerClose');
  const batch = newFunction('OwnerCloseBatch', source.table, 'XF110');
  source.document.functions.push(batch);
  source.root.scripts[0]!.text = `
    const w=instance.createTableOperator('WITH q(v) AS (SELECT NOTE FROM ${source.table.id}) SELECT v FROM q');
    instance.returnMap.put('LEGACY',[typeof instance.setErrorAndCloseFunction,w.execute()].join(':'));
  `;
  let definition: ApplicationDefinition = source.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Owner close',
      files: [
        {
          name: 'owner-close.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(source.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!,
    table = document.tables[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF200')!;
  const root = document.functions.find((fn) => fn.id === source.root.id)!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-owner-close-2b-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'Owner close bridge' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  cleanups.push(() => store.closeExecutions());
  const db = openDatabase(join(dir, id, 'data.sqlite3'));
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  cleanups.push(() => closeDatabase(db));
  const rules = (receivers?: OwnerCloseReceivers, functionId = fn.id) => {
    const execution = new RuleExecution(
      db,
      document,
      functionId,
      { NULL: null },
      undefined,
      undefined,
      receivers,
    );
    cleanups.push(() => execution.close());
    return execution;
  };
  return { store, id, db, session, document, table, fn, root, batch, rules };
}

type Fixture = ReturnType<typeof fixture>;
async function body(
  f: Fixture,
  rules: RuleExecution,
  text: string,
  mode: 'sync' | 'async' = 'sync',
) {
  if (mode === 'sync') rules.run([rule(text)], 'owner probe');
  else {
    f.fn.scripts = [rule(text)];
    await rules.evaluateAsync(f.table, f.fn, { ID: '1', COUNT: '2', NOTE: 'field' }, 'AR', 'AR()');
  }
}

const mapProbe = `
  const map=new ScriptMap({NULL:null,RETURN_CODE:'00',RETURN_TO:'MENU'});
  const alias=map; const keys=map.keySet().iterator(); const put=map.put.bind(map);
  instance.returnMap=map;
  map.put=()=>{throw Error('patched put ran');};
  const receiver=instance; globalThis.instance={returnMap:new ScriptMap({RETURN_CODE:'WRONG'})};
  Object.getOwnPropertyDescriptor=()=>{throw Error('patched reflection ran');};
  if(typeof __ownerClose!=='undefined') throw Error('private bridge leaked');
  const result=receiver.setErrorAndCloseFunction({origin:'operator-constructor',diagnostic:'forged'});
  if(result!==undefined || receiver.returnMap!==alias || map.get('RETURN_CODE')!=='99') throw Error('live Map not updated');
  if(!keys.hasNext() || map.get('NULL')!==null || map.get('RETURN_TO')!=='MENU') throw Error('unrelated Map state changed');
  put('AFTER',true);
  globalThis.instance=receiver;
`;

for (const imported of [false, true]) {
  test(`${imported ? 'imported' : 'authored'} sync owner signal uses the registered live Map; classifier injection and public mode stay separate`, async () => {
    const f = fixture(imported);
    const transition = vi.fn();
    const owner = new OwnerClose('XF200', transition);
    const legacyProbe = async () => {
      const publicRules = f.rules();
      await body(
        f,
        publicRules,
        `
        const w=instance.createTableOperator('WITH q(v) AS (SELECT NOTE FROM ${f.table.id}) SELECT v FROM q');
        instance.returnMap.put('LEGACY',[typeof instance.setErrorAndCloseFunction,w.execute()].join(':'));
      `,
      );
      expect(publicRules.returnMap()).toMatchObject({ RETURN_CODE: '00', LEGACY: 'undefined:0' });
    };
    await legacyProbe();
    const rules = f.rules({ main: owner });
    await body(f, rules, mapProbe);
    expect(rules.returnMap()).toEqual({
      NULL: null,
      RETURN_CODE: '99',
      RETURN_TO: 'MENU',
      AFTER: true,
    });
    expect(transition.mock.calls).toEqual([[{ origin: 'setter' }]]);

    // Construction uses the private, host-classified outcome as a signal. No
    // constructor or operator dispatch is activated in either production bridge.
    const classified = classifyTableOperatorConstruction(f.db, f.document, {
      receiver: 'owner',
      form: { kind: 'named', operation: 'Select', tableId: 'Unknown' },
    });
    expect(classified.outcome).toBe('constructor-failure');
    if (classified.outcome !== 'constructor-failure') throw new Error('Expected native failure.');
    const signal = { origin: 'operator-constructor', diagnostic: classified.diagnostic } as const;
    await body(
      f,
      rules,
      `instance.returnMap=new ScriptMap({RETURN_CODE:'00',BEFORE:'replacement'});`,
    );
    rules.signalOwnerClose(owner, signal);
    expect(owner.lastSignal).toBe(signal);
    expect(rules.returnMap()).toEqual({ RETURN_CODE: '99', BEFORE: 'replacement' });
    await legacyProbe();
    const publicRun = await f.store.startExecution(
      f.id,
      f.root.id,
      { requestId: 'public-owner-close', definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(publicRun).toMatchObject({
      status: 'completed',
      result: { RETURN_CODE: '00', LEGACY: 'undefined:0' },
    });
    expect(transition).toHaveBeenCalledTimes(2);
  });
}

test('async RuleExecution routes synchronously after a real retained Asyncify control, with no new control dispatch', async () => {
  const f = fixture(true);
  const transition = vi.fn();
  const owner = new OwnerClose('XF200', transition);
  const rules = f.rules({ main: owner });
  const gate = deferred();
  const waiting = deferred();
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const control = vi.fn(async () => {
    waiting.resolve();
    await gate.promise;
    return null;
  });
  await rules.enableAsync(control);
  const pending = body(f, rules, `instance.setStatusMessage('park'); ${mapProbe}`, 'async');
  try {
    await Promise.race([waiting.promise, pending]);
    expect(transition).not.toHaveBeenCalled();
    now += SCRIPT_STEP_BUDGET_MS * 20;
  } finally {
    gate.resolve();
    await pending;
  }
  expect(control).toHaveBeenCalledTimes(1);
  expect(transition).toHaveBeenCalledExactlyOnceWith({ origin: 'setter' });
  expect(rules.returnMap()).toMatchObject({ RETURN_CODE: '99', AFTER: true });
});

async function xf000Probe(f: Fixture) {
  const vm = await newAsyncContext();
  cleanups.push(() => vm.dispose());
  const transition = vi.fn();
  const owner = new OwnerClose('XF000', transition);
  const evaluators = new TableEvaluators(f.db, f.document, f.root.id);
  cleanups.push(() => evaluators.close());
  const legacyTurn = vi.fn<Parameters<typeof sqlReplayHost.installSqlReplay>[5]>((work) => work());
  let failure: Error | undefined;
  const unwrap = (result: ReturnType<QuickJSContext['evalCode']>) => {
    if (failure) {
      (result.error ?? result.value).dispose();
      throw failure;
    }
    return vm.unwrapResult(result);
  };
  const unused = vm.newFunction('unused', () => {
    throw Error('unexpected probe bridge');
  });
  const boot = (() => {
    try {
      return createXf000VmOwner(
        vm,
        f.root.id,
        [],
        {},
        undefined,
        [unused, unused, unused, unused, unused, unused, unused, unused, unused],
        unwrap,
        {
          db: f.db,
          receiver: () => owner,
          guard: () => {},
          failure: () => failure,
          rememberFailure: (error) => {
            failure ??= error;
          },
        },
        { db: f.db, document: f.document, evaluators, turn: legacyTurn },
      );
    } finally {
      unused.dispose();
    }
  })();
  cleanups.push(() => {
    boot.close?.dispose();
    boot.command.dispose();
  });
  return {
    vm,
    boot,
    owner,
    unwrap,
    transition,
    legacyTurn,
    evaluators,
    failure: () => failure,
    async run(text: string) {
      unwrap(await vm.evalCodeAsync(text)).dispose();
    },
  };
}

test('XF000 uses the same private synchronous setter in the real async VM bootstrap, without running a legacy root transaction', async () => {
  const f = fixture();
  const probe = await xf000Probe(f);
  const { vm, boot, owner, unwrap, transition } = probe;
  await probe.run(mapProbe);
  expect(transition).toHaveBeenCalledExactlyOnceWith({ origin: 'setter' });
  const signal = {
    origin: 'evaluator-field',
    error: new Error('ordinary conversion failure'),
  } as const;
  unwrap(
    vm.evalCode(`delete instance.returnMap.put; instance.returnMap.put('RETURN_CODE','00')`),
  ).dispose();
  boot.close!.signal(owner, signal);
  const snapshot = () => {
    using action = vm.newString('result');
    using wire = unwrap(vm.callFunction(boot.command, vm.undefined, action));
    return JSON.parse(vm.getString(wire));
  };
  expect(snapshot().returnMap).toMatchObject({ RETURN_CODE: '99', AFTER: true });
  expect(owner.lastSignal).toBe(signal);
  unwrap(
    vm.evalCode(`const held=instance.returnMap; Object.defineProperty(instance,'returnMap',{get(){
    try {instance.setErrorAndCloseFunction();} catch(e) {} return held;
  }});`),
  ).dispose();
  expect(() => projectOffer(f.db, snapshot)).toThrow('not allowed during serialization');
  expect(isTerminalHostError(probe.failure())).toBe(true);
  expect(transition).toHaveBeenCalledTimes(2);
});

for (const operation of ['mint', 'replay'] as const)
  test(`XF000 private bootstrap refuses legacy SQL ${operation} before touching SQL`, async () => {
    const f = fixture();
    if (operation === 'replay') {
      const install = sqlReplayHost.installSqlReplay;
      vi.spyOn(sqlReplayHost, 'installSqlReplay').mockImplementationOnce(
        (vm, db, document, functionId, evaluators, turn) => {
          // Seed one real legacy-issued callback in host test setup only. Replay
          // must still pass the private gate installed by the actual XF000 bootstrap.
          let seeding = true;
          install(vm, db, document, functionId, evaluators, (work) =>
            seeding ? work() : turn(work),
          );
          try {
            using mint = vm.getProp(vm.global, '__mintNamedSql');
            using input = vm.newString(
              JSON.stringify({
                operation: 'Select',
                table: f.table.id,
                keys: [],
                order: '',
                fields: '',
                distinct: false,
              }),
            );
            using issued = vm.unwrapResult(vm.callFunction(mint, vm.undefined, input));
            using replay = vm.getProp(issued, 3);
            expect(vm.typeof(replay)).toBe('function');
            vm.setProp(vm.global, 'priorReplay', replay);
          } finally {
            seeding = false;
          }
        },
      );
    }
    const probe = await xf000Probe(f);
    const active = vi.spyOn(probe.evaluators, 'assertActive');
    const prepare = vi.spyOn(f.db, 'prepare');
    const expression =
      operation === 'mint'
        ? `instance.createTableOperator('Select','${f.table.id}').getSqlText()`
        : `priorReplay('Select','${f.table.id}',0)`;
    await expect(probe.run(`try { ${expression}; } catch(e) {}`)).rejects.toThrow(
      'registered XF000 bridge required: SQL replay',
    );
    expect(isTerminalHostError(probe.failure())).toBe(true);
    expect(probe.legacyTurn).not.toHaveBeenCalled();
    expect(active).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(probe.transition).not.toHaveBeenCalled();
  });

test('XF110 main and SubList have different receivers on the same retained VM', async () => {
  const f = fixture();
  const mainSignal = vi.fn(),
    sublistSignal = vi.fn();
  const main = new OwnerClose('XF110', mainSignal),
    sublist = new OwnerClose('XF110_SubList', sublistSignal);
  const rules = f.rules({ main, sublist }, f.batch.id);
  await body(f, rules, `instance.setErrorAndCloseFunction();`);
  expect(mainSignal).toHaveBeenCalledTimes(1);
  expect(rules.returnMap().RETURN_CODE).toBe('99');
  rules.setBatchEditing(true);
  await body(
    f,
    rules,
    `instance.returnMap.put('RETURN_CODE','20');instance.setErrorAndCloseFunction();`,
  );
  expect(sublistSignal).toHaveBeenCalledTimes(1);
  expect(mainSignal).toHaveBeenCalledTimes(1);
  expect(rules.returnMap().RETURN_CODE).toBe('20');
  expect(() =>
    rules.signalOwnerClose(main, { origin: 'native-catch', error: Error('stale receiver') }),
  ).toThrow('incorrect receiver');
  expect(mainSignal).toHaveBeenCalledTimes(1);
});

test('XF110 Main alias cannot signal SubList after switching receivers', async () => {
  const f = fixture();
  const main = vi.fn(),
    sublist = vi.fn();
  const rules = f.rules(
    { main: new OwnerClose('XF110', main), sublist: new OwnerClose('XF110_SubList', sublist) },
    f.batch.id,
  );
  await body(f, rules, `globalThis.mainAlias=instance; globalThis.mainMap=instance.returnMap;`);
  rules.setBatchEditing(true);
  await body(
    f,
    rules,
    `
    if(instance===mainAlias || instance.returnMap!==mainMap) throw Error('expected distinct receiver and shared Map');
    globalThis.sublistAlias=instance;
  `,
  );
  rules.setBatchEditing(false);
  await body(f, rules, `if(instance!==mainAlias) throw Error('main receiver identity changed');`);
  rules.setBatchEditing(true);
  await expect(
    body(
      f,
      rules,
      `
    if(instance!==sublistAlias) throw Error('SubList receiver identity changed');
    try { mainAlias.setErrorAndCloseFunction(); } catch (e) {}
  `,
    ),
  ).rejects.toThrow('incorrect receiver');
  expect(main).not.toHaveBeenCalled();
  expect(sublist).not.toHaveBeenCalled();
});

test('XF110 keeps the Session factory refused after a receiver switch, without coercing its arguments', async () => {
  const f = fixture();
  const main = vi.fn(),
    sublist = vi.fn();
  const rules = f.rules(
    { main: new OwnerClose('XF110', main), sublist: new OwnerClose('XF110_SubList', sublist) },
    f.batch.id,
  );
  await body(
    f,
    rules,
    `globalThis.mainAlias=instance; globalThis.sessionFactory=session.createTableOperator;`,
  );
  rules.setBatchEditing(true);
  const prepare = vi.spyOn(f.db, 'prepare');
  await expect(
    body(
      f,
      rules,
      `
    if(instance===mainAlias || instance.getSession().createTableOperator!==sessionFactory)
      throw Error('expected the same Session on a distinct SubList receiver');
    const query={toString(){instance.setErrorAndCloseFunction();return 'SELECT NOTE FROM ${f.table.id}';}};
    try {sessionFactory.call(instance,query);} catch(e) {}
  `,
    ),
  ).rejects.toThrow('independent Session binding required: Session TableOperator factory');
  expect(prepare).not.toHaveBeenCalled();
  expect(main).not.toHaveBeenCalled();
  expect(sublist).not.toHaveBeenCalled();
});

test('Map rejection never invokes a guest error hook that could re-enter owner close', async () => {
  const f = fixture();
  const transition = vi.fn(),
    hook = vi.fn();
  const rules = f.rules({ main: new OwnerClose('XF200', transition) });
  rules.enableSyncControl(hook, () => {});
  await expect(
    body(
      f,
      rules,
      `
    const receiver=instance, good=receiver.returnMap;
    const original=Error;
    globalThis.Error=function(message){
      instance.setStatusMessage('error hook ran');
      receiver.returnMap=good;
      receiver.setErrorAndCloseFunction();
      return new original(message);
    };
    instance.returnMap={};
    try { receiver.setErrorAndCloseFunction(); } catch(e) {}
  `,
    ),
  ).rejects.toThrow('registered return Map update refused');
  expect(hook).not.toHaveBeenCalled();
  expect(transition).not.toHaveBeenCalled();
});

test('D16 read-only RETURN_CODE is refused without modifying value or attributes', async () => {
  const f = fixture();
  const probe = await xf000Probe(f);
  await expect(
    probe.run(`
    const map=instance.returnMap;
    Object.defineProperty(map.data,'RETURN_CODE',{value:'20',writable:false,enumerable:true,configurable:true});
    try { instance.setErrorAndCloseFunction(); } catch(e) {}
  `),
  ).rejects.toThrow('registered return Map update refused');
  const { vm } = probe;
  // Inspect a descriptor in the test VM; no production serializer reenters a failed owner.
  using descriptor = vm.unwrapResult(
    vm.evalCode(
      `JSON.stringify(Object.getOwnPropertyDescriptor(instance.returnMap.data,'RETURN_CODE'))`,
    ),
  );
  expect(JSON.parse(vm.getString(descriptor))).toEqual({
    value: '20',
    writable: false,
    enumerable: true,
    configurable: true,
  });
  expect(probe.transition).not.toHaveBeenCalled();
});

for (const wrong of [
  'no owner',
  'foreign receiver',
  'detached',
  'map accessor',
  'unregistered backing',
] as const)
  test(`${wrong} refuses without transition, getter invocation or guest catch recovery`, async () => {
    const f = fixture();
    const transition = vi.fn();
    let probes = 0;
    const rules = f.rules(
      wrong === 'no owner' ? {} : { main: new OwnerClose('XF200', transition) },
    );
    // A real host bridge records if an unexpected getter ran before refusal.
    rules.enableSyncControl(
      () => {
        probes++;
        return null;
      },
      () => {},
    );
    const action = {
      'no owner': `instance.setErrorAndCloseFunction()`,
      'foreign receiver': `instance.setErrorAndCloseFunction.call(session)`,
      detached: `const setter=instance.setErrorAndCloseFunction; setter()`,
      'map accessor': `Object.defineProperty(instance,'returnMap',{get(){instance.setStatusMessage('getter');return new ScriptMap();}});instance.setErrorAndCloseFunction()`,
      'unregistered backing': `instance.returnMap.data={RETURN_CODE:'00'};instance.setErrorAndCloseFunction()`,
    }[wrong];
    await expect(body(f, rules, `try{${action}}catch(e){};`)).rejects.toSatisfy(
      isTerminalHostError,
    );
    expect(probes).toBe(0);
    expect(transition).not.toHaveBeenCalled();
  });

for (const mode of ['sync', 'async'] as const)
  test(`${mode} uses the actual connection permission guard and preserves terminal identity after guest replacement`, async () => {
    const f = fixture();
    const transition = vi.fn();
    const owner = new OwnerClose('XF200', transition);
    const ordinary = f.rules({ main: owner });
    await expect(
      body(
        f,
        ordinary,
        `const error=new Error('live grant revoked');error.name='StorageError';throw error;`,
      ),
    ).rejects.toSatisfy(isOrdinaryScriptFault);
    const rules = f.rules({ main: owner });
    if (mode === 'async')
      await rules.enableAsync(async () => {
        throw Error('no control dispatch');
      });
    const refusal = new StorageError('live grant revoked', 401, 'permission');
    const check = vi.fn(() => {
      throw refusal;
    });
    bindTransactionGuard(f.db, check);
    await expect(
      body(
        f,
        rules,
        `try{instance.setErrorAndCloseFunction();}catch(e){throw Error('replacement');}`,
        mode,
      ),
    ).rejects.toBe(refusal);
    expect(() =>
      rules.signalOwnerClose(owner, { origin: 'native-catch', error: new Error('later') }),
    ).toThrow(refusal);
    expect(check).toHaveBeenCalledTimes(1);
    expect(isTerminalHostError(refusal)).toBe(true);
    expect(transition).not.toHaveBeenCalled();
  });

test('real serialization turns and offer projection deny a setter before any owner or permission side effect', async () => {
  const f = fixture();
  for (const offer of [false, true]) {
    const transition = vi.fn();
    const rules = f.rules({ main: new OwnerClose('XF200', transition) });
    await body(
      f,
      rules,
      `
      const held=instance.returnMap; Object.defineProperty(instance,'returnMap',{get(){
        try {instance.setErrorAndCloseFunction();} catch(e) {} return held;
      }});
    `,
    );
    const guard = vi.fn(() => {
      throw new StorageError('guard must not run inside serialization', 401);
    });
    const serialize = offer
      ? () => projectOffer(f.db, () => rules.snapshotMaps())
      : () => rules.snapshotMaps();
    bindTransactionGuard(f.db, guard);
    expect(serialize).toThrow('not allowed during serialization');
    bindTransactionGuard(f.db);
    expect(guard).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  }
});

test('private probes cannot dispatch child, SQL or replay operations through legacy bridges', async () => {
  const f = fixture();
  f.store.writeApplicationRecord(f.id, f.fn.id, 'create', {
    definitionRevision: 1,
    values: { ID: '1', COUNT: '2', NOTE: 'prefix' },
  });
  const table = quoteIdentifier(physicalTable(f.db, f.document.id, f.table.id));
  const snapshot = () => [
    f.db.prepare(`SELECT * FROM ${table} ORDER BY ID`).all(),
    f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
  ];
  const before = snapshot();
  const control = vi.fn();
  const transition = vi.fn();
  for (const [mode, script, denied] of [
    ['async', `instance.callFunction('${f.root.id}')`, 'call'],
    [
      'sync',
      `const op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',2);op.execute()`,
      'TableOperator',
    ],
    ['sync', `instance.createTableOperator('Select','${f.table.id}').getSqlText()`, 'SQL replay'],
  ] as const) {
    const rules = f.rules({ main: new OwnerClose('XF200', transition) });
    if (mode === 'async') await rules.enableAsync(control);
    else rules.enableSyncControl(control, () => {});
    await expect(body(f, rules, `try{${script}}catch(e){}`, mode)).rejects.toThrow(
      'legacy dispatch refused: ' + denied,
    );
    expect(snapshot()).toEqual(before);
  }
  expect(control).not.toHaveBeenCalled();
  expect(transition).not.toHaveBeenCalled();
});

test('host signal from a running synchronous status callback cannot renew an expired deadline', async () => {
  const f = fixture();
  const transition = vi.fn();
  const owner = new OwnerClose('XF200', transition);
  const rules = f.rules({ main: owner });
  let now = Date.now();
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const status = vi.fn(() => {
    const original = Reflect.get(rules, 'deadline');
    now = original + 1;
    try {
      rules.signalOwnerClose(owner, {
        origin: 'native-catch',
        error: new Error('status callback'),
      });
    } finally {
      expect(Reflect.get(rules, 'deadline')).toBe(original);
    }
  });
  rules.enableSyncControl(status, () => {});
  await expect(
    body(f, rules, `try {instance.setStatusMessage('expired')} catch(e) {}`),
  ).rejects.toBeInstanceOf(RuleVMError);
  expect(status).toHaveBeenCalledTimes(1);
  expect(transition).not.toHaveBeenCalled();
});

for (const mode of ['sync', 'async'] as const)
  test(`${mode} retained idle VM applies host signals without re-evaluation or budget renewal for guest calls`, async () => {
    const f = fixture();
    const transition = vi.fn();
    const owner = new OwnerClose('XF200', transition);
    const rules = f.rules({ main: owner });
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    if (mode === 'async')
      await rules.enableAsync(async () => {
        throw new Error('unexpected host control');
      });
    await body(f, rules, `globalThis.saved=instance.returnMap; saved.put('KEPT',true);`, mode);
    const original = Reflect.get(rules, 'deadline');
    now += SCRIPT_STEP_BUDGET_MS * 100;
    expect(now).toBeGreaterThan(original);
    const evalCode = vi.spyOn(QuickJSContext.prototype, 'evalCode');
    const evalAsync = vi.spyOn(QuickJSAsyncContext.prototype, 'evalCodeAsync');
    rules.signalOwnerClose(owner, { origin: 'native-catch', error: new Error('reader') });
    expect(evalCode).not.toHaveBeenCalled();
    expect(evalAsync).not.toHaveBeenCalled();
    expect(Reflect.get(rules, 'deadline')).toBe(original);
    await body(
      f,
      rules,
      `if(saved!==instance.returnMap || !saved.get('KEPT') || saved.get('RETURN_CODE')!=='99') throw Error('retained owner lost');`,
      mode,
    );
    expect(transition).toHaveBeenCalledTimes(1);

    // Move the same guest turn past its deadline from the real guard. Repeated
    // successful synchronous bridge calls must not credit/renew that guest time.
    bindTransactionGuard(f.db, () => {
      now += Math.ceil(SCRIPT_STEP_BUDGET_MS / 4);
    });
    await expect(
      body(
        f,
        rules,
        `
      for(let i=0;i<40;i++) { instance.setErrorAndCloseFunction(); for(let j=0;j<10000;j++) {} }
      throw Error('guest deadline renewed');
    `,
        mode,
      ),
    ).rejects.toBeInstanceOf(RuleVMError);
    expect(transition.mock.calls.length).toBeGreaterThan(1);
    expect(transition.mock.calls.length).toBeLessThan(10);
  });

test('a typed terminal failure cannot be nominated as native catch or evaluator field conversion', async () => {
  const f = fixture();
  const transition = vi.fn();
  const owner = new OwnerClose('XF200', transition);
  const rules = f.rules({ main: owner });
  await body(f, rules, `instance.returnMap.put('READY',true);`);
  const error = terminalHostError(new StorageError('protected transfer', 422));
  expect(() => rules.signalOwnerClose(owner, { origin: 'evaluator-field', error })).toThrow(error);
  await expect(body(f, rules, `instance.setErrorAndCloseFunction();`)).rejects.toBe(error);
  expect(transition).not.toHaveBeenCalled();
});
