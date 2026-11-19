import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  runAsyncProviderProbe,
  runProviderProbe,
} from '../../../tools/number-provenance-provider-probe';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { physicalTable, quoteIdentifier } from './application-store';

test('private QuickJS storage tags fail the 39 fixed Nashorn assertions without erasing the other 71 observations', async () => {
  const report = await runProviderProbe();
  expect([report.nativeInventory, report.fixedAssertions, report.scriptCases]).toEqual([
    110, 39, 97,
  ]);
  expect(report.status).toBe('rejected');
  expect(report.fixedPassing).toBe(15);
  const fixed = report.cases.filter((item) => item.fixed);
  expect(fixed.filter((item) => item.comparison?.classMatch === true)).toHaveLength(15);
  expect(fixed.filter((item) => item.comparison?.classMatch === false)).toHaveLength(13);
  expect(
    fixed.filter((item) => item.candidate && item.comparison?.classMatch === null),
  ).toHaveLength(4);
  expect(fixed.filter((item) => !item.candidate)).toHaveLength(7);
  expect(report.cases.filter((item) => item.comparison?.valueMatch === false)).toHaveLength(0);
  expect(
    report.cases.filter((item) => item.comparison && !item.comparison.scriptTypeMatch),
  ).toHaveLength(0);
  expect(
    report.cases.filter((item) => item.comparison && !item.comparison.zeroSignMatch),
  ).toHaveLength(0);
  const find = (id: string) => report.cases.find((item) => item.id === id)!;
  // The same opaque VM storage bits correspond to incompatible fixed reference
  // classes, including after a function join, mixed array, and Java-map stand-in.
  for (const id of [
    'literal/integer-zero',
    'literal/decimal-zero',
    'conversion/Number-zero',
    'function/mixed-return-true',
    'function/parameter-subtract-int',
    'storage/mixed-array-integer-slot',
    'map/putAll-double',
    'map-call/literal-double',
  ])
    expect(find(id).candidate?.rawWords).toEqual([0, 0]);
  expect(find('literal/integer-zero').comparison?.classMatch).toBe(true);
  expect(find('literal/decimal-zero').comparison?.classMatch).toBe(false);
  expect(find('literal/negative-zero').candidate?.negativeZero).toBe(true);
  expect(find('map-call/null').candidate?.candidateClass).toBe('null');
  expect(find('map-call/exact-host-Long').comparison?.classMatch).toBeNull();
  expect(find('db-host/LX').candidate).toBeNull();
});

test('candidate CLI returns a failing verdict, not success for executing an incompatible probe', () => {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'tools/number-provenance-provider-probe.ts'],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe('');
  const report = JSON.parse(result.stdout);
  expect(report.status).toBe('rejected');
  expect(report.fixedPassing).toBe(15);
  expect(report.cases).toHaveLength(110);
});

test('the isolated Asyncify provider retains ordinary values, not class provenance, through wait, copy and eval', async () => {
  const report = await runAsyncProviderProbe();
  expect(report.beforeResume).toBe(2);
  const find = (id: string) => report.observations.find((item) => item.id === id)!;
  for (const id of [
    'before-int',
    'before-double',
    'after-int',
    'after-double',
    'dynamic-int',
    'dynamic-double',
    'direct-eval-double',
    'external-json-int',
    'external-json-double',
    'nested',
  ])
    expect(find(id).rawWords).toEqual([0, 0]);
  expect(find('exact-host-operation').value).toBe(9007199254740992);
  expect(report.invariants).toEqual({
    types: ['number', 'number', 'object'],
    arithmetic: 0,
    equal: true,
    strings: ['0', '0'],
    keyIdentity: true,
    negativeZero: true,
    json: ['0', '0'],
    exactHost: '9007199254740993',
    hostArithmetic: 9007199254740992,
  });
});

test('actual XF000 copy, nested wait, state recovery and rollback retain ordinary values, not numeric provenance', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-number-lifecycle-'));
  const f = executionFixture('NumberLifecycle');
  f.root.scripts[0]!.text = `
    var held=instance.parmMap, copy=held.clone(), key={}, keys=new Map([[key,'value']]);
    held.put('INTEGER',0);held.put('DOUBLE',0.0);held.put('NULL',null);
    instance.executeScript("instance.parmMap.put('DYNAMIC',0.0)");
    var op=instance.createTableOperator('Insert','${f.table.id}');
    op.setValueOf('ID',1);op.setValueOf('COUNT',0);op.execute();
    instance.callFunction('${f.child.id}');
    if(held!==instance.parmMap || keys.get(key)!=='value' || keys.has({}) || copy.get('EXTERNAL')!==0 ||
       String(held.get('LONG'))!=='9007199254740993' || held.get('LONG')+0!==9007199254740992 ||
       held.get('INTEGER')!==held.get('DOUBLE') || held.get('CHILD')!==0 || held.get('DYNAMIC')!==0)
      throw Error('ordinary caller state changed');
    instance.rollback();
    instance.returnMap.put('LONG_COPY',held.get('LONG'));
    instance.returnMap.put('NULL_COPY',held.get('NULL'));
    instance.returnMap.put('VALUE_COPY',held.get('CHILD'));
  `;
  f.child.scripts[0]!.text = `
    var clone=instance.parmMap.clone();
    if(clone.get('INTEGER')!==clone.get('DOUBLE') || clone.get('NULL')!==null ||
       String(clone.get('LONG'))!=='9007199254740993') throw Error('ordinary child state changed');
    var options=session.getOptionDialog();options.addOption('Resume');options.request('Number wait');
    instance.parmMap.put('CHILD',clone.get('DOUBLE'));
  `;
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Number lifecycle' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  try {
    const waiting = await store.startExecution(
      id,
      f.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { EXTERNAL: JSON.parse('0.0'), LONG: { $xteaLong: '9007199254740993' } },
      },
      'owner',
    );
    expect(waiting.status, waiting.error).toBe('waiting');
    expect(waiting.pending?.dialog.title).toBe('Number wait');
    // State lookup is what browser recovery uses; it is not a process restart.
    expect(store.executionState(id, waiting.id, 'owner')).toEqual(waiting);
    const reply = { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} };
    const done = await store.replyExecution(id, waiting.id, reply, 'owner');
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      VALUE_COPY: 0,
      NULL_COPY: null,
      LONG_COPY: { $xteaLong: '9007199254740993' },
    });
    expect(await store.replyExecution(id, waiting.id, reply, 'owner')).toEqual(done);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      expect(
        db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)))
          .all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('actual shared RuleExecution and ScriptMap expose only ordinary values after shared and dynamic scripts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-number-research-'));
  const f = executionFixture('NumberResearch');
  const fn = f.document.functions.find((item) => item.type === 'XF100')!;
  f.document.scripts = [
    {
      id: 'shared',
      name: 'shared',
      event: 'ScriptFunctions',
      phase: '',
      attributes: {},
      text: 'function sharedNumber(){return 0.0;}',
    },
  ];
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'Number research' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, fn.id, { external: JSON.parse('0.0') });
  try {
    rules.run(
      [
        {
          id: 'probe',
          name: 'probe',
          event: 'AR',
          phase: '',
          attributes: {},
          text: `
        instance.parmMap.put('integer',0);
        instance.parmMap.put('decimal',sharedNumber());
        // Dynamic text gets the raw ScriptFunctions suffix appended (XF100.java:2274-2289), whose compile failure is swallowed; end at a statement boundary.
        instance.executeScript("instance.parmMap.put('dynamic',0.0);");
        const copy=instance.parmMap.clone();
        if(typeof copy.get('decimal')!=='number' || copy.get('integer')!==copy.get('decimal') ||
           String(copy.get('dynamic'))!=='0') throw Error('ordinary values changed');
        instance.returnMap.put('copy',copy.get('decimal'));
      `,
        },
      ],
      'research',
    );
    expect(rules.parameterMap()).toEqual({ external: 0, integer: 0, decimal: 0, dynamic: 0 });
    expect(rules.returnMap()).toEqual({ external: 0, RETURN_CODE: '00', copy: 0 });
    const graph = rules.mapGraph();
    expect(graph.parameters).toEqual({
      t: 'props',
      v: { external: 0, integer: 0, decimal: 0, dynamic: 0 },
    });
    rules.reconcileChildParameters(rules.parameterMap(), graph, graph);
    expect(rules.parameterMap()).toEqual({ external: 0, integer: 0, decimal: 0, dynamic: 0 });
  } finally {
    rules.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
