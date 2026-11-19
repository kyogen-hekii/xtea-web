import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  disabledButtonNumbers,
  listChildMessage,
  newField,
  type ExecutionReply,
  type ExecutionState,
  type ScriptParameters,
} from '@xtea/model';
import { argumentContractsFixture } from '../../../tests/fixtures/argument-contracts';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';

function setup(
  change?: (m: ReturnType<typeof argumentContractsFixture>) => void,
  prefix = 'ArgumentUnit',
) {
  const m = argumentContractsFixture(prefix);
  change?.(m);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-arguments-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  store.writeApplicationRecord(id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
  });
  const start = (functionId = m.root.id, parameters: ScriptParameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { ...m, store, id, start, reply };
}

test('source matrix inventories every type and reserved key without erasing unavailable owners', () => {
  const matrix = JSON.parse(
    readFileSync(
      new URL('../../../docs/inventory/driver-argument-contract-reference.json', import.meta.url),
      'utf8',
    ),
  );
  expect(matrix.types.map((row: { type: string }) => row.type).sort()).toEqual([
    'XF000',
    'XF100',
    'XF110',
    'XF200',
    'XF290',
    'XF300',
    'XF310',
    'XF390',
  ]);
  for (const row of matrix.types)
    for (const key of [
      'INSTANCE_MODE',
      'RETURN_CODE',
      'RETURN_TO',
      'INITIAL_MESSAGE',
      'RETURN_MESSAGE',
      'DISABLED_BUTTON_LIST',
      'DISABLED_TAB_LIST',
    ])
      expect(row[key], row.type + ':' + key).toBeTruthy();
  expect(
    matrix.types
      .filter((row: { available: boolean }) => row.available)
      .map((row: { type: string }) => row.type),
  ).toEqual(['XF000', 'XF100', 'XF200', 'XF300', 'XF110', 'XF310', 'XF290', 'XF390']);
});

test('Java Map operations, live views, entries, iteration, shallow copy and serialization', async () => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        `
      var p=instance.parmMap, r=instance.returnMap, held={value:1};
      function check(value) { if(!value) throw Error('Map contract'); }
      check(p===instance.getParmMap() && r===instance.getReturnMap());
      check(p.get('absent')===null && !p.containsKey('absent'));
      check(p.put('null',null)===null && p.containsKey('null'));
      p.put('zero',0);p.put('empty','');p.put('__proto__',held);p.put('object',held);
      check(p.containsValue(held) && !p.containsValue({value:1}));
      check(p.put('zero',2)===0 && p.remove('zero')===2 && p.remove('zero')===null);
      var keys=p.keySet(),values=p.values(),entries=p.entrySet();
      p.put('later',3);check(keys.contains('later') && values.contains(3) && entries.size()===p.size());
      var it=entries.iterator(), found=false;
      while(it.hasNext()) { var e=it.next();if(e.getKey()==='later') { check(e.setValue(4)===3);found=true;it.remove(); } }
      check(found && !keys.contains('later') && !values.contains(4));
      p.put(null,'null-key');p.put('null','string-key');p.put(0,'numeric-key');p.put('0','string-zero');
      check(p.get(null)==='null-key' && p.get('null')==='string-key' && p.get(0)==='numeric-key' && p.get('0')==='string-zero');
      check(p.keySet().remove(null));p.remove(0);p.remove('0');p.remove('null');p.put('null',null);
      var copy=new p.constructor();copy.putAll(p);check(copy.get('object')===held && copy.equals(p) && copy.hashCode()===p.hashCode() && copy.keySet().equals(p.keySet()) && copy.entrySet().equals(p.entrySet()) && copy.clone().get('object')===held);
      copy.get('object').value=2;check(p.get('object').value===2);
      check(copy.keySet().remove('__proto__') && p.containsKey('__proto__'));
      check(values.remove(null) && !p.containsKey('null'));
      check(p.getOrDefault('empty','fallback')==='' && p.getOrDefault('absent','fallback')==='fallback');
      check(p.putIfAbsent('empty','other')==='');p.put('null',null);check(p.putIfAbsent('null',0)===null && p.get('null')===0);
      check(p.replace('null',0,'') && p.remove('null','') && !p.remove('null',''));
      var stale=keys.iterator();p.put('new',5);try { stale.next();throw Error('missing concurrent check'); } catch(e) { check(String(e).includes('ConcurrentModification')); }
      check(p.computeIfAbsent('computed',k=>2)===2 && p.computeIfPresent('computed',(k,v)=>v+1)===3);
      check(p.merge('computed',4,(a,b)=>a+b)===7 && p.compute('computed',(k,v)=>null)===null && !p.containsKey('computed'));
      p.replaceAll((k,v)=>v);check(p.get('object')===held);
      p.clear();check(keys.isEmpty() && values.size()===0 && entries.toArray().length===0);
      p.put('new',0);check(keys.contains('new') && values.toArray()[0]===0);
      r.put('ZERO',0);r.put('EMPTY','');r.put('NULL_VALUE',null);r.put('OBJECT',held);
    `,
        'execute',
      ),
    ];
  });
  const state = await f.start();
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toEqual({
    RETURN_CODE: '00',
    ZERO: 0,
    EMPTY: '',
    NULL_VALUE: null,
    OBJECT: { value: 2 },
  });
});

test.each(['FirstApp', 'UnrelatedNames'])(
  'nested Map replacement, graph identity and shared header ADD in %s',
  async (prefix) => {
    const f = setup(undefined, prefix);
    let s = await f.start();
    expect(s.pending?.dialog.message).toBe('Argument contract message');
    s = await f.reply(s, { action: 'headerButton', source: '1' });
    expect(s.status, s.error).toBe('waiting');
    const parent = s;
    expect(f.store.activeApplication(f.id, 'owner').execution).toEqual(s);
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toMatchObject({
      RETURN_CODE: '00',
      INITIAL_MESSAGE: 'Argument contract message',
      PARENT_STATE: 'retained',
      ZERO: 0,
      EMPTY: '',
      NULL_VALUE: null,
      RETURN_MESSAGE: 'argument contracts completed',
    });
    expect(await f.reply(parent, { cancel: true })).toEqual(s);
    expect(f.store.executionState(f.id, s.id, 'owner')).toEqual(s);
  },
);

test.each(['HEADER', 'CALL', 'ADD'])(
  '%s copies the Map except ADD, but all share object values',
  async (action) => {
    const f = setup((m) => {
      m.header.attributes.HeaderFunction = m.child.id;
      m.root.scripts = [
        headerRule(
          `
      instance.parmMap.put('TENANT',2026);instance.parmMap.put('CODE','A');instance.parmMap.put('INSTANCE_MODE','INQ');
      var obj={value:1};instance.parmMap.put('OBJECT',obj);instance.parmMap.put('REMOVE_ME','delete');
      instance.callFunction('${m.header.id}');
      if(instance.parmMap.get('OBJECT')!==obj || obj.value!==2) throw Error('object identity lost');
      instance.returnMap.put('MUTATED',instance.parmMap.get('CHILD_CHANGED'));
      instance.returnMap.put('REMOVED',!instance.parmMap.containsKey('REMOVE_ME'));
      instance.returnMap.put('MODE',instance.parmMap.get('INSTANCE_MODE'));
    `,
          'execute',
        ),
      ];
    });
    let s = await f.start();
    s = await f.reply(s, {
      action: 'headerButton',
      source: action === 'HEADER' ? '0' : action === 'ADD' ? '1' : '2',
    });
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toMatchObject({
      MUTATED: action === 'ADD' ? 'yes' : null,
      REMOVED: action === 'ADD',
      MODE: 'INQ',
    });
  },
);

test.each(['00', '10', '20', '30', '99'])(
  'XF200 button CALL adopts only child code %s, cleans mode on a copy, and uses explicit empty message',
  async (code) => {
    const f = setup((m) => {
      m.edit.buttons = [
        {
          caption: 'Call child',
          action: `CALL(${m.child.id},INSTANCE_MODE:EDIT;EMPTY:)`,
          number: '4',
          position: 1,
        },
      ];
      m.child.scripts = [
        headerRule(
          `
      if(instance.parmMap.get('INSTANCE_MODE')!=='EDIT') throw Error('extra mode lost');
      instance.parmMap.remove('REMOVE_ME');instance.parmMap.put('CHILD_ONLY',0);
      instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('RETURN_MESSAGE','');instance.returnMap.put('LEAK','no');
    `,
          'execute',
        ),
      ];
    });
    let s = await f.start(f.edit.id, {
      TENANT: 2026,
      CODE: 'A',
      INSTANCE_MODE: 'INQ',
      REMOVE_ME: 'parent',
      INITIAL_MESSAGE: 'initial',
    });
    const call =
      s.pending!.dialog.kind === 'record'
        ? s.pending!.dialog.buttons.find((b) => b.action === 'call')!
        : undefined;
    expect(call?.enabled).toBe(true);
    s = await f.reply(s, { action: 'call', source: call!.id });
    expect(s.status, s.error).toBe('waiting');
    expect(s.pending!.dialog.message).toBe('');
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toEqual({
      TENANT: 2026,
      CODE: 'A',
      INSTANCE_MODE: 'INQ',
      REMOVE_ME: 'parent',
      INITIAL_MESSAGE: 'initial',
      RETURN_CODE: code,
    });
  },
);

test.each(['XF200', 'XF300'])(
  '%s consumes INITIAL_MESSAGE only from the arguments after rules',
  async (type) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
      var p=instance.parmMap;instance.callFunction('${type === 'XF200' ? m.edit.id : m.header.id}');
      instance.returnMap.put('ARG_HAS_MESSAGE',p.containsKey('INITIAL_MESSAGE'));
      instance.returnMap.put('ARG_HAS_BUTTONS',p.containsKey('DISABLED_BUTTON_LIST'));
    `,
          'execute',
        ),
      ];
    });
    let s = await f.start(f.root.id, {
      TENANT: 2026,
      CODE: 'A',
      INITIAL_MESSAGE: 'hello',
      DISABLED_BUTTON_LIST: '8',
      DISABLED_TAB_LIST: null,
      INSTANCE_MODE: 'INQ',
    });
    expect(s.pending?.dialog.message).toBe('hello');
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toMatchObject({
      INITIAL_MESSAGE: 'hello',
      ARG_HAS_MESSAGE: false,
      ARG_HAS_BUTTONS: type === 'XF200',
      DISABLED_BUTTON_LIST: '8',
      DISABLED_TAB_LIST: null,
    });
  },
);

test.each(['instance', 'session'] as const)(
  'RV11 ordinary-script XF200 inquiry EXIT preserves shared Date and signed zero via %s',
  async (via) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
        var p=instance.parmMap, date=new Date(42), member={negative:-0};date.member=member;date.negative=-0;
        p.put('DATE',date);p.put('MEMBER',member);p.put('NEGATIVE',-0);
        ${via === 'instance' ? `instance.callFunction('${m.edit.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${m.edit.id}',p);`}
        if(instance.parmMap!==p || p.containsKey('INITIAL_MESSAGE') || r.get('INITIAL_MESSAGE')!=='hello' || r.get('RETURN_CODE')!=='00') throw Error('inquiry close keys');
        for(var map of [p,r]) if(map.get('DATE')!==date || map.get('MEMBER')!==member || !Object.is(map.get('NEGATIVE'),-0)) throw Error('inquiry Map identity or signed zero');
        if(date.getTime()!==42 || date.member!==member || !Object.is(date.negative,-0) || !Object.is(member.negative,-0)) throw Error('inquiry Date state');
        instance.returnMap.put('MATCH',true);instance.returnMap.put('ISO',r.get('DATE'));
      `,
          'execute',
        ),
      ];
    });
    try {
      const waiting = await f.start(f.root.id, {
        TENANT: 2026,
        CODE: 'A',
        INSTANCE_MODE: 'INQ',
        INITIAL_MESSAGE: 'hello',
      });
      expect(waiting.pending?.dialog).toMatchObject({
        kind: 'record',
        mode: 'DISPLAY',
        message: 'hello',
      });
      const done = await f.reply(waiting, { cancel: true });
      expect(done.status, done.error ?? done.logs.join('\n')).toBe('completed');
      expect(done.result, done.logs.join('\n')).toMatchObject({
        RETURN_CODE: '00',
        MATCH: true,
        ISO: '1970-01-01T00:00:00.042Z',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['instance', 'session'] as const)(
  'RV11 ordinary-script keyed XF300 EXIT preserves shared Date and signed zero via %s',
  async (via) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
        var p=instance.parmMap, member={n:-0}, date=new Date(42);date.member=member;date.n=-0;
        p.put('DATE',date);p.put('MEMBER',member);p.put('NEGATIVE',-0);
        ${via === 'instance' ? `instance.callFunction('${m.header.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${m.header.id}',p);`}
        if(instance.parmMap!==p || ['INITIAL_MESSAGE','DISABLED_TAB_LIST','DISABLED_BUTTON_LIST'].some(k=>p.containsKey(k) || !r.containsKey(k))) throw Error('owned argument keys');
        for(var map of [p,r]) if(map.get('DATE')!==date || map.get('MEMBER')!==member || !Object.is(map.get('NEGATIVE'),-0)) throw Error('header Map identity or signed zero');
        if(date.getTime()!==42 || date.member!==member || !Object.is(date.n,-0) || !Object.is(member.n,-0)) throw Error('header Date state');
        instance.returnMap.put('MATCH',true);instance.returnMap.put('ISO',r.get('DATE'));
      `,
          'execute',
        ),
      ];
    });
    try {
      const waiting = await f.start(f.root.id, {
        TENANT: 2026,
        CODE: 'A',
        INITIAL_MESSAGE: 'hello',
        DISABLED_TAB_LIST: '',
        DISABLED_BUTTON_LIST: '8',
      });
      expect(waiting.pending?.dialog, waiting.error).toMatchObject({
        kind: 'header',
        message: 'hello',
      });
      const done = await f.reply(waiting, { action: 'headerButton', source: '3' });
      expect(done.status, done.error ?? done.logs.join('\n')).toBe('completed');
      expect(done.result, done.logs.join('\n')).toMatchObject({
        MATCH: true,
        ISO: '1970-01-01T00:00:00.042Z',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each(['instance', 'session'] as const)(
  'RV11 ordinary-script XF100 search and close preserves Date aliases via %s',
  async (via) => {
    const f = setup((m) => {
      m.root.scripts = [
        headerRule(
          `
        var p=instance.parmMap, date=new Date(42), member={n:-0};date.member=member;
        p.put('DATE',date);p.put('MEMBER',member);p.put('ZERO',-0);
        ${via === 'instance' ? `instance.callFunction('${m.list.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${m.list.id}',p);`}
        if(instance.parmMap!==p || p.containsKey('INITIAL_MESSAGE') || r.containsKey('INITIAL_MESSAGE')) throw Error('owned keys');
        for(var map of [p,r]) if(map.get('DATE')!==date || map.get('MEMBER')!==member || !Object.is(map.get('ZERO'),-0)) throw Error('owner Map identity or signed zero');
        if(date.getTime()!==42 || date.member!==member || !Object.is(member.n,-0)) throw Error('owner Date state');
        instance.returnMap.put('MATCH',true);
      `,
          'execute',
        ),
      ];
    });
    try {
      let state = await f.start(f.root.id, { INITIAL_MESSAGE: 'initial' });
      expect(state.pending?.dialog, state.error).toMatchObject({ kind: 'selection' });
      state = await f.reply(state, {
        action: 'selectionQuery',
        query: { search: '', offset: 0, direction: 'asc' },
      });
      expect(state.pending?.dialog, state.error).toMatchObject({
        kind: 'selection',
        message: 'initial',
        page: { records: [expect.any(Object)] },
      });
      const done = await f.reply(state, { cancel: true });
      expect(done.status, done.error ?? done.logs.join('\n')).toBe('completed');
      expect(done.result, done.logs.join('\n')).toMatchObject({ MATCH: true });
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test.each([false, true])(
  'XF100 consumes INITIAL_MESSAGE from both maps only on a nonempty read (%s)',
  async (nonempty) => {
    const f = setup((m) => {
      m.list.scripts = [
        headerRule(
          `
      if(instance.parmMap.get('CUSTOM')!==0) throw Error('missing arguments');
      instance.returnMap.put('SCRIPT_VALUE','retained');
    `,
          'BR',
        ),
      ];
      m.root.scripts = [
        headerRule(
          `
      instance.callFunction('${m.list.id}');
      instance.returnMap.put('ARG_HAS_MESSAGE',instance.parmMap.containsKey('INITIAL_MESSAGE'));
    `,
          'execute',
        ),
      ];
    });
    let s = await f.start(f.root.id, {
      CUSTOM: 0,
      INITIAL_MESSAGE: 'first list',
      DISABLED_BUTTON_LIST: '2',
      INSTANCE_MODE: 'INQ',
    });
    const page = await f.store.queryExecution(
      f.id,
      s.id,
      s.pending!.stepId,
      { search: nonempty ? 'parent' : 'no-such-row' },
      'owner',
    );
    expect(page.records.length).toBe(nonempty ? 1 : 0);
    const recovered = f.store.activeApplication(f.id, 'owner').execution!;
    if (nonempty) expect(recovered.pending?.dialog.message).toBe('first list');
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result).toMatchObject({
      CUSTOM: 0,
      SCRIPT_VALUE: 'retained',
      ARG_HAS_MESSAGE: !nonempty,
      DISABLED_BUTTON_LIST: '2',
      INSTANCE_MODE: 'INQ',
    });
    expect(Object.hasOwn(s.result!, 'INITIAL_MESSAGE')).toBe(!nonempty);
  },
);

test('script child mutation replaces/deletes returnMap and preserves held objects even if removed from arguments', async () => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        `
      var p=instance.parmMap, obj={value:1}, old=instance.returnMap, view=p.keySet();
      p.put('OBJECT',obj);p.put('EMPTY','');p.put('ZERO',0);p.put('NULL_VALUE',null);
      old.put('PARENT_ONLY','delete');instance.callFunction('${m.child.id}');
      if(p!==instance.parmMap || old===instance.returnMap || instance.returnMap.containsKey('PARENT_ONLY') || view.contains('OBJECT') || obj.value!==2) throw Error('shared contract');
      instance.returnMap.put('RESULT',obj.value);
    `,
        'execute',
      ),
    ];
    m.child.scripts = [
      headerRule(
        `
      instance.parmMap.get('OBJECT').value=2;instance.parmMap.remove('OBJECT');
      instance.returnMap.remove('OBJECT');instance.returnMap.put('RETURN_CODE','10');
      instance.returnMap.put('RETURN_MESSAGE','child reply');
    `,
        'execute',
      ),
    ];
  });
  const s = await f.start();
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toEqual({
    RETURN_CODE: '10',
    RETURN_MESSAGE: 'child reply',
    EMPTY: '',
    ZERO: 0,
    NULL_VALUE: null,
    RESULT: 2,
  });
  expect(s.commits).toBe(0);
});

test('nested transfer preserves arrays, aliasing, nested Maps and exact Long identity without metadata leakage', async () => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        `
      var p=instance.parmMap,n=p.get('LONG'),array=[{value:1}],map=new p.constructor({value:1});array.length=3;
      p.put('ARRAY',array);p.put('ALIAS',array);p.put('MAP',map);
      instance.callFunction('${m.child.id}');
      if(p.get('LONG')!==n || p.get('ARRAY')!==array || p.get('ALIAS')!==array || p.get('MAP')!==map || array[0].value!==2 || array.length!==3 || (1 in array) || map.get('value')!==2) throw Error('graph identity');
    `,
        'execute',
      ),
    ];
    m.child.scripts = [
      headerRule(
        `
      var p=instance.parmMap;if(p.get('ARRAY')!==p.get('ALIAS')) throw Error('alias lost');
      p.get('ARRAY')[0].value=2;p.get('MAP').put('value',2);
    `,
        'execute',
      ),
    ];
  });
  const s = await f.start(f.root.id, { LONG: { $xteaLong: '9223372036854775807' } });
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toEqual({
    RETURN_CODE: '00',
    LONG: { $xteaLong: '9223372036854775807' },
    ARRAY: [{ value: 2 }, null, null],
    ALIAS: [{ value: 2 }, null, null],
    MAP: { value: 2 },
  });
});

test.each(['XF200', 'XF300', 'XF100'])(
  'null INITIAL_MESSAGE is type-specific in %s',
  async (type) => {
    const f = setup();
    let s = await f.start(
      type === 'XF200' ? f.edit.id : type === 'XF300' ? f.header.id : f.list.id,
      { TENANT: 2026, CODE: 'A', INITIAL_MESSAGE: null },
    );
    if (type === 'XF100') {
      expect(() => f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner')).toThrow(
        'non-null string for XF100',
      );
    } else expect(s.pending?.dialog.message).toBe('');
    s = await f.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result?.INITIAL_MESSAGE).toBeNull();
  },
);

test.each([null, 0, '', {}, 'UNKNOWN'])(
  'XF200 invalid INSTANCE_MODE %j is diagnosed rather than treated as absent',
  async (mode) => {
    const f = setup();
    const s = await f.start(f.edit.id, { TENANT: 2026, CODE: 'A', INSTANCE_MODE: mode });
    expect(s.status).toBe('failed');
    expect(s.error).toContain('INSTANCE_MODE');
  },
);

test('reserved scalar conversion retains exact Long text and explicit empty messages', () => {
  expect([...disabledButtonNumbers({ $xteaLong: '9223372036854775807' })]).toEqual([
    '9223372036854775807',
  ]);
  expect(
    listChildMessage({ RETURN_CODE: '20', RETURN_MESSAGE: { $xteaLong: '9223372036854775807' } }),
  ).toBe('9223372036854775807');
  expect(listChildMessage({ RETURN_CODE: '20', RETURN_MESSAGE: '' })).toBe('');
  expect(listChildMessage({ RETURN_CODE: '20', RETURN_MESSAGE: null })).toBe(
    'データは正常に更新されました。',
  );
});

test('numeric zero return code is retained, not treated as missing', async () => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        "instance.returnMap.put('RETURN_CODE',0);instance.returnMap.put('RETURN_MESSAGE','');",
        'execute',
      ),
    ];
  });
  const s = await f.start();
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toEqual({ RETURN_CODE: 0, RETURN_MESSAGE: '' });
});

test('Session.executeFunction returns a Map without replacing the caller returnMap or applying instance routing', async () => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        `
      var p=instance.parmMap,r=instance.returnMap,obj={value:1};p.put('OBJECT',obj);
      if(instance.session!==session || instance.getSession()!==session) throw Error('Session identity');
      var child=instance.getSession().executeFunction('${m.child.id}',p);
      if(r!==instance.returnMap || p.get('OBJECT')!==obj || obj.value!==2 || child.get('RETURN_TO')!=='${m.root.id}') throw Error('Session Map contract');
      r.putAll(child);r.put('VALUE',obj.value);
      var empty=new p.constructor();var other=session.executeFunction('${m.child.id}',empty);
      if(other.get('RETURN_CODE')!=='00' || !empty.containsKey('CHANGED')) throw Error('empty Map');
      session.executeFunction('${m.child.id}',null);
    `,
        'execute',
      ),
    ];
    m.child.scripts = [
      headerRule(
        `
      var obj=instance.parmMap.get('OBJECT');if(obj!==null) obj.value=2;
      instance.parmMap.put('CHANGED',0);instance.returnMap.put('RETURN_TO','${m.root.id}');
    `,
        'execute',
      ),
    ];
  });
  const s = await f.start();
  expect(s.status, s.error).toBe('completed');
  expect(s.result).toMatchObject({
    RETURN_CODE: '00',
    RETURN_TO: f.root.id,
    VALUE: 2,
    OBJECT: { value: 2 },
  });
});

test.each([
  "instance.returnMap.remove('RETURN_CODE');",
  "instance.returnMap.put('RETURN_CODE',null);",
  "instance.returnMap.put('RETURN_CODE',{});",
  "instance.returnMap.put('BAD',undefined);",
  'instance.returnMap.putAll(null);',
  "instance.returnMap.put('NESTED',{invalid:undefined});",
  "instance.returnMap.put(null,'bad-key');",
])('invalid Map result is visible and rolls back pending writes: %s', async (script) => {
  const f = setup((m) => {
    m.root.scripts = [
      headerRule(
        `
    var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('TENANT',2026);op.setValueOf('CODE','B');op.setValueOf('TITLE','pending');op.execute();
    ${script}
  `,
        'execute',
      ),
    ];
  });
  const s = await f.start();
  // putAll(null) throws in the body while leaving a valid Map: native XF000
  // catches that ordinary script error. Truly malformed final Maps stay terminal.
  expect(s.status).toBe(script === 'instance.returnMap.putAll(null);' ? 'completed' : 'failed');
  if (script === 'instance.returnMap.putAll(null);') expect(s.result?.RETURN_CODE).toBe('99');
  expect(s.error ?? s.logs.join('\n')).toMatch(/RETURN_CODE|Map value|Map key|Map.putAll/);
  expect(f.store.applicationList(f.id, f.list.id, {}, 'owner').records).toHaveLength(1);
});

test.each(['XF200', 'XF300', 'XF100'])(
  '%s rejects a non-String INITIAL_MESSAGE visibly',
  async (type) => {
    const f = setup();
    let s = await f.start(
      type === 'XF200' ? f.edit.id : type === 'XF300' ? f.header.id : f.list.id,
      { TENANT: 2026, CODE: 'A', INITIAL_MESSAGE: 0 },
    );
    if (type === 'XF100') {
      expect(() => f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner')).toThrow(
        'INITIAL_MESSAGE',
      );
      s = await f.reply(s, { cancel: true });
    } else {
      expect(s.status).toBe('failed');
      expect(s.error).toContain('INITIAL_MESSAGE');
    }
  },
);

test.each([
  ['XF200', 'instance'],
  ['XF200', 'session'],
  ['XF300', 'instance'],
  ['XF300', 'session'],
] as const)(
  'RV-05 %s inquiry opened through %s preserves untouched diagnostic replay',
  async (type, api) => {
    const f = setup((m) => {
      m.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 12, scale: 2 });
      const child = type === 'XF200' ? m.edit : m.header;
      m.root.scripts = [
        headerRule(
          `
      const p=instance.parmMap, ev=instance.createTableEvaluator('${m.table.id}');
      ev.addKeyValue('AMOUNT >','0.1');
      const sql=ev.getSQLToSelect();
      if(!String(sql).includes('xtea_number_key')) throw Error('Missing typed helper in diagnostic fixture');
      p.put('DIAGNOSTIC',sql);
      ${api === 'instance' ? `instance.callFunction('${child.id}');` : `session.executeFunction('${child.id}',p);`}
      if(p.get('DIAGNOSTIC')!==sql) throw Error('Inquiry replaced an untouched Map slot');
      const count=instance.createTableOperator(p.get('DIAGNOSTIC')).execute();
      instance.returnMap.put('READ_COUNT',count);
      instance.returnMap.put('MESSAGE_CONSUMED',!p.containsKey('INITIAL_MESSAGE'));
      instance.returnMap.put('BUTTONS_CONSUMED',!p.containsKey('DISABLED_BUTTON_LIST'));
    `,
          'execute',
        ),
      ];
    });
    try {
      const waiting = await f.start(f.root.id, {
        TENANT: 2026,
        CODE: 'A',
        INSTANCE_MODE: 'INQ',
        INITIAL_MESSAGE: 'Inquiry replay',
        DISABLED_BUTTON_LIST: '8',
      });
      expect(waiting.status, waiting.error).toBe('waiting');
      expect(waiting.pending?.dialog).toMatchObject({
        kind: type === 'XF200' ? 'record' : 'header',
        message: 'Inquiry replay',
      });
      const done = await f.reply(waiting, { cancel: true });
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toMatchObject({
        READ_COUNT: 0,
        MESSAGE_CONSUMED: true,
        BUTTONS_CONSUMED: type === 'XF300',
      });
    } finally {
      await f.store.closeExecutions();
    }
  },
);
