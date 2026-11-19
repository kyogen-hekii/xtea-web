import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  executeQuerySchema,
  newField,
  newFunction,
  newTable,
  validateApplication,
  type ExecutionState,
} from '@xtea/model';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { returnMapIdentityFixture } from '../../../tests/fixtures/return-map-identity';
import { ProjectStore } from './index';
import { headerRule } from '../../../tests/fixtures/header-execution';

type IdentityFixture = ReturnType<typeof returnMapIdentityFixture>;
const carrierTableId = 'IdentityCarrierRows';
const carrierListId = 'IdentityCarrierList';

// Use real JDBC-like values from ordinary operators and a BYTEA list field,
// not the private constructors or the private byte decoder in the guest VM.
function carrierFixture(f: IdentityFixture, needsWrapper = false) {
  const table = newTable(carrierTableId, 'Carrier source');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('EXACT', 'Exact decimal'), type: 'DECIMAL', size: 20, scale: 3 },
    { ...newField('BYTES', 'Bytes'), type: 'BYTEA' },
    { ...newField('DOCUMENT', 'Blob'), type: 'BLOB' },
    { ...newField('TEXT_DATA', 'Clob'), type: 'CLOB' },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(table);
  if (needsWrapper) {
    const list = newFunction(carrierListId, table, 'XF100');
    list.columns = [{ source: `${table.id}.BYTES`, caption: 'Bytes', visible: true, options: '' }];
    list.scripts = [
      {
        ...headerRule(`instance.returnMap.put('WRAPPER', ${table.id}_BYTES.getValue());`, 'AR'),
        phase: 'AR()',
      },
    ];
    f.document.functions.push(list);
  }
  return {
    operator: `
      const source=instance.createTableOperator('Select','${table.id}');
      source.addKeyValue('ID',1);
      if(!source.next()) throw Error('missing carrier data');
      const bytes=source.getValueOf('BYTES'), blob=source.getValueOf('DOCUMENT'), clob=source.getValueOf('TEXT_DATA');
      const decimal=source.getValueOf('EXACT'), long=instance.parmMap.get('LONG_INPUT');
    `,
    wrapper: `
      const carriers=session.executeFunction('${carrierListId}',new instance.parmMap.constructor());
      const binary=carriers.get('WRAPPER');
      if(!binary || binary.getInternalValue()!==null) throw Error('missing BYTEA field wrapper');
    `,
  };
}

async function setup(f: IdentityFixture) {
  expect(validateApplication(f.definition)).toEqual([]);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r30-map-identity-')));
  const id = store.create({ name: 'Return Map identity' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const hasCarriers = f.document.tables.some(({ id }) => id === carrierTableId);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: hasCarriers
          ? { LONG_INPUT: { $xteaLong: '9007199254740993' }, ...parameters }
          : parameters,
      },
      'owner',
    );
  expect((await start(f.seed.id)).status).toBe('completed');
  store.writeApplicationRecord(id, f.headerEdit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
  });
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
      'owner',
    );
  if (hasCarriers) {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const table = quoteIdentifier(physicalTable(db, f.document.id, carrierTableId));
      db.prepare(
        `INSERT INTO ${table} (ID, EXACT, BYTES, DOCUMENT, TEXT_DATA) VALUES (1, ?, X'00ff80', X'00ff80', ?)`,
      ).run('12.300', '雪');
    } finally {
      db.close();
    }
  }
  const startWithWrapper = async (functionId: string) => {
    const waiting = await start(functionId);
    expect(waiting.pending?.dialog, waiting.error ?? waiting.logs.join('\n')).toMatchObject({
      kind: 'selection',
      functionId: carrierListId,
    });
    const listed = await reply(waiting, {
      action: 'selectionQuery',
      query: executeQuerySchema.parse({}),
    });
    expect(listed.pending?.dialog, listed.error ?? listed.logs.join('\n')).toMatchObject({
      kind: 'selection',
      functionId: carrierListId,
    });
    return reply(listed, { cancel: true });
  };
  return { store, id, start, reply, startWithWrapper };
}

test.each(['direct', 'instance', 'session'] as const)(
  'RV-09 hostile-hook %s XF000 wire values preserve Date and native data without conversion hooks',
  async (invocation) => {
    const f = returnMapIdentityFixture('XF000', 'instance', 'fresh');
    const source = carrierFixture(f, true);
    f.target.scripts = [
      headerRule(
        `
    ${source.operator}
    ${source.wrapper}
    var date=new Date('2024-02-29T01:02:03.456Z');
    Date.prototype.toJSON=()=>{throw Error('guest Date toJSON');};
    Date.prototype.valueOf=()=>{throw Error('guest Date valueOf');};
    Date.prototype.toISOString=()=>{throw Error('guest Date ISO');};
    date.note='kept internally';
    instance.returnMap.put('DATA',new instance.parmMap.constructor({date,invalidDate:new Date(NaN),double:1.25,infinite:Infinity,
      long, decimal, text:'a', yes:true, nil:null,
      array:[date,42,false,null], record:{item:'ok'}, bytes,
      byteArray:binary, blob, clob}));
    const cell=instance.createTableEvaluator('${carrierTableId}').getFieldOf('${carrierTableId}_ID');
    const constructors=[instance.parmMap.constructor,long.constructor,decimal.constructor,bytes.constructor,
      binary.constructor,blob.constructor,clob.constructor,Object.getPrototypeOf(Object.getPrototypeOf(cell)).constructor,Date];
    for(let i=0;i<constructors.length;i++) Object.defineProperty(constructors[i],Symbol.hasInstance,{value(){throw Error('guest hasInstance');}});
    Array.prototype[Symbol.iterator]=()=>{throw Error('guest array iterator');};
    JSON.parse=JSON.stringify=()=>{throw Error('guest JSON method');};
  `,
        'execute',
      ),
    ];
    f.root.scripts = [
      headerRule(
        invocation === 'instance'
          ? `instance.callFunction('${f.target.id}');`
          : `
    var result=session.executeFunction('${f.target.id}',instance.parmMap);
    if(!(result.get('DATA').get('date') instanceof Date)) throw Error('Date graph lost');
    instance.returnMap.put('DATA',result.get('DATA'));
  `,
        'execute',
      ),
    ];
    const { store, startWithWrapper } = await setup(f);
    try {
      const state = await startWithWrapper(invocation === 'direct' ? f.target.id : f.root.id);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.DATA).toEqual({
        date: '2024-02-29T01:02:03.456Z',
        invalidDate: null,
        double: 1.25,
        infinite: null,
        long: { $xteaLong: '9007199254740993' },
        decimal: '12.300',
        text: 'a',
        yes: true,
        nil: null,
        array: ['2024-02-29T01:02:03.456Z', 42, false, null],
        record: { item: 'ok' },
        bytes: { $xteaBytes: 'AP+A' },
        byteArray: { $xteaByteArray: true },
        blob: { $xteaBlob: true },
        clob: { $xteaClob: true },
      });
    } finally {
      await store.closeExecutions();
    }
  },
);

test.each(['instance', 'session'] as const)(
  'RV-09 hostile-hook %s restores the original Date in place before rebinding Map roots',
  async (invocation) => {
    const f = returnMapIdentityFixture('XF000', invocation, 'fresh');
    f.target.scripts = [
      headerRule(
        `
      const date=instance.parmMap.get('DATE'), invalid=instance.parmMap.get('INVALID');
      if(!(date instanceof Date) || date.getTime()!==1 || !Number.isNaN(invalid.getTime())) throw Error('initial Date');
      date.setTime(123456789); invalid.setTime(5);
      instance.returnMap.put('CHILD_DATE',date);
      instance.returnMap.put('CHILD_INVALID',invalid);
      instance.parmMap.get('BECOMES_INVALID').setTime(NaN);
    `,
        'execute',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
      const original=new Date(1), invalid=new Date(NaN), becomesInvalid=new Date(3);
      const local=new instance.parmMap.constructor();local.put(original,'same key');
      instance.parmMap.put('DATE',original);instance.parmMap.put('INVALID',invalid);
      instance.parmMap.put('BECOMES_INVALID',becomesInvalid);
      Date.prototype.setTime=()=>{throw Error('patched Date.setTime');};
      ${invocation === 'instance' ? `instance.callFunction('${f.target.id}');const child=instance.returnMap;` : `const child=session.executeFunction('${f.target.id}',instance.parmMap);`}
      if(instance.parmMap.get('DATE')!==original || child.get('CHILD_DATE')!==original || original.getTime()!==123456789 || !(original instanceof Date)) throw Error('held Date');
      if(local.get(child.get('CHILD_DATE'))!=='same key') throw Error('Date key identity');
      if(instance.parmMap.get('INVALID')!==invalid || child.get('CHILD_INVALID')!==invalid || invalid.getTime()!==5) throw Error('formerly invalid Date');
      if(instance.parmMap.get('BECOMES_INVALID')!==becomesInvalid || !Number.isNaN(becomesInvalid.getTime())) throw Error('now-invalid Date');
      instance.returnMap.put('RESULT',{date:original,invalid,becomesInvalid});
    `,
        'execute',
      ),
    ];
    const { store, start } = await setup(f);
    try {
      const state = await start(f.root.id);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RESULT).toEqual({
        date: '1970-01-02T10:17:36.789Z',
        invalid: '1970-01-01T00:00:00.005Z',
        becomesInvalid: null,
      });
    } finally {
      await store.closeExecutions();
    }
  },
);

const transferTagKeys = [
  '$xteaLong',
  '$xteaBytes',
  '$xteaByteArray',
  '$xteaBlob',
  '$xteaClob',
  '$xteaField',
  '$ref',
  '$number',
  't',
  'v',
  'props',
  'date',
  'boxed',
  'long',
  'decimal',
  'map',
  'array',
  'length',
  'bytes',
  'byteIdentity',
  'byteArray',
  'blob',
  'clob',
  'field',
  'mapEpoch',
  'values',
  'parameters',
  'returned',
  'nodes',
  'parametersMapId',
  'returnedMapId',
  'ref',
  'number',
  'record',
  '__proto__',
  'constructor',
];

test.each(['instance', 'session'] as const)(
  'RV-11/RV-05 hostile-hook %s preserves tag-shaped keys and Date aliases without guest hooks',
  async (invocation) => {
    const f = returnMapIdentityFixture('XF000', invocation, 'fresh');
    f.target.scripts = [
      headerRule(
        `
      const ctx=instance.parmMap.get('CTX'), when=ctx.when;
      const single=instance.parmMap.get('SINGLE'), tags=instance.parmMap.get('TAGS');
      if(!(single instanceof Date) || Object.keys(single).length!==1 || single.$xteaLong!=='42') throw Error('incoming single Date tag');
      for(const key of ${JSON.stringify(transferTagKeys)}) {
        if(when[key]!==key || tags[key]!==key) throw Error('incoming key '+key);
        when[key]='child:'+key;tags[key]='child:'+key;
      }
      single.$xteaLong='43';instance.returnMap.put('SINGLE',single);instance.returnMap.put('TAGS',tags);
      instance.returnMap.put('NEW_TAG',{ $xteaLong:'47' });
      instance.returnMap.put('NEW_NODE',{t:'long',v:'48'});
      if(!(when instanceof Date) || when.getTime()!==42 || when.note!=='parent' || when.detail!==ctx.detail || when.removed!=='remove me') throw Error('incoming Date properties');
      const invalid=instance.parmMap.get('INVALID');
      if(instance.parmMap.get('DATE')!==when || !(invalid instanceof Date) || !Number.isNaN(invalid.getTime())) throw Error('incoming Date roots');
      if(when.sharedMap!==ctx.map || when.sharedMap.get('key')!=='parent') throw Error('incoming Date Map');
      when.sharedMap.put('key','child');
      when.note='child'; when.detail.count++; delete when.removed; when.added={from:'child'};
      instance.returnMap.put('DATE',when);
    `,
        'execute',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
      const when=new Date(42), detail={count:1}, map=new instance.parmMap.constructor({key:'parent'}), ctx={when,detail,map};
      when.note='parent'; when.detail=detail; when.sharedMap=map; when.removed='remove me';
      const invalid=new Date(NaN), single=new Date(43), tags={};
      single.$xteaLong='42';
      for(const key of ${JSON.stringify(transferTagKeys)}) {
        Object.defineProperty(when,key,{value:key,enumerable:true,writable:true,configurable:true});
        Object.defineProperty(tags,key,{value:key,enumerable:true,writable:true,configurable:true});
      }
      instance.parmMap.put('CTX',ctx);instance.parmMap.put('DATE',when);instance.parmMap.put('INVALID',invalid);
      instance.parmMap.put('SINGLE',single);instance.parmMap.put('TAGS',tags);
      Date.prototype.toJSON=function(){instance.setProcessLog('Date toJSON ran');return 'changed by guest';};
      Object.defineProperty(map.constructor,Symbol.hasInstance,{value(){throw Error('parent guest hasInstance');}});
      const hook={runs:0};
      for(const method of ['has','add','delete']) Set.prototype[method]=()=>{hook.runs++;throw Error('guest Set.'+method);};
      ${invocation === 'instance' ? `instance.callFunction('${f.target.id}');const child=instance.returnMap;` : `const child=session.executeFunction('${f.target.id}',instance.parmMap);`}
      if(child.get('DATE')!==when || ctx.when!==when || instance.parmMap.get('CTX')!==ctx || when.getTime()!==42) throw Error('Date identity');
      if(instance.parmMap.get('DATE')!==when || instance.parmMap.get('INVALID')!==invalid) throw Error('Date root identity');
      if(when.sharedMap!==map || map.get('key')!=='child') throw Error('returned Date Map');
      if(when.note!=='child' || when.detail!==detail || detail.count!==2 || Object.hasOwn(when,'removed') || when.added?.from!=='child') throw Error('returned Date properties');
      if(child.get('SINGLE')!==single || single.$xteaLong!=='43' || child.get('TAGS')!==tags) throw Error('tag reference identity');
      for(const key of ${JSON.stringify(transferTagKeys)}) if(when[key]!=='child:'+key || tags[key]!=='child:'+key) throw Error('returned key '+key);
      const fresh=child.get('NEW_TAG'), node=child.get('NEW_NODE');
      if(Object.getPrototypeOf(fresh)!==Object.prototype || fresh.$xteaLong!=='47' || Object.getPrototypeOf(node)!==Object.prototype || node.t!=='long' || node.v!=='48') throw Error('ordinary return record interpreted as Long');
      if(hook.runs!==0) throw Error('guest Set hook ran');
      instance.returnMap.put('RESULT',{when,note:when.note,single,invalid,fresh,node});
    `,
        'execute',
      ),
    ];
    const { store, start } = await setup(f);
    try {
      const state = await start(f.root.id);
      expect(state.status, state.error).toBe('completed');
      expect(state.logs).not.toContain('Date toJSON ran');
      expect(state.result?.RESULT).toEqual({
        when: '1970-01-01T00:00:00.042Z',
        note: 'child',
        single: '1970-01-01T00:00:00.043Z',
        invalid: null,
        fresh: { $xteaLong: '47' },
        node: { t: 'long', v: '48' },
      });
    } finally {
      await store.closeExecutions();
    }
  },
);

test('RV-05 ordinary Date return does not dispatch the inherited setter or patched own check', async () => {
  const f = returnMapIdentityFixture('XF000', 'instance', 'fresh');
  f.root.scripts = [
    headerRule(
      `
    const when=new Date(42);when.note='internal';
    instance.returnMap.put('DATE_TEST',{when,invalid:new Date(NaN)});
    const setterError=new Error('array setter ran');
    Object.defineProperty(Array.prototype,'0',{set(){throw setterError;},configurable:true});
    Object.hasOwn=()=>{throw Error('hasOwn ran');};
  `,
      'execute',
    ),
  ];
  const { store, start } = await setup(f);
  try {
    const state = await start(f.root.id);
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.DATE_TEST).toEqual({ when: '1970-01-01T00:00:00.042Z', invalid: null });
  } finally {
    await store.closeExecutions();
  }
});

const supportedCallValues = [
  ['string', "'雪'", "x==='雪'"],
  ['finite', '1.25', 'Object.is(x,1.25)'],
  ['negativeZero', '-0', 'Object.is(x,-0)'],
  ['nan', 'NaN', 'Number.isNaN(x)'],
  ['positiveInfinity', 'Infinity', 'x===Infinity'],
  ['negativeInfinity', '-Infinity', 'x===-Infinity'],
  ['true', 'true', 'x===true'],
  ['false', 'false', 'x===false'],
  ['null', 'null', 'x===null'],
  [
    'long',
    'long',
    "typeof x==='object' && x!==null && String(x)==='9007199254740993' && Number(x)===9007199254740992",
  ],
  [
    'decimal',
    'decimal',
    "typeof x==='object' && x!==null && String(x)==='12.300' && Number(x)===12.3",
  ],
  [
    'bytes',
    'bytes',
    'x instanceof Int8Array && x.length===3 && x[0]===0 && x[1]===-1 && x[2]===-128',
  ],
  [
    'binary',
    'binary',
    "typeof x.getExternalValue==='function' && x.getInternalValue()===wire.get('bytes') && x.getInternalValue()[1]===-1",
  ],
  ['blob', 'blob', 'x.length()===3 && x.getBytes(1,3)[1]===-1'],
  ['clob', 'clob', "x.length()===1 && x.getSubString(1,1)==='雪'"],
  ['date', 'new Date(42)', 'x instanceof Date && x.getTime()===42'],
  ['invalidDate', 'new Date(NaN)', 'x instanceof Date && Number.isNaN(x.getTime())'],
  ['array', '[1,,false]', 'Array.isArray(x) && x.length===3 && !(1 in x) && x[2]===false'],
  ['map', "new instance.parmMap.constructor({key:'value'})", "x.get('key')==='value'"],
  ['record', '({note:2})', 'Object.getPrototypeOf(x)===Object.prototype && x.note===2'],
] as const;

test.each(['instance', 'session'] as const)(
  'closed call wire ordinary-script %s preserves every listed value and shared reference',
  async (api) => {
    const f = returnMapIdentityFixture('XF000', api, 'fresh');
    const source = carrierFixture(f, true);
    const check = supportedCallValues
      .map(
        ([key, , predicate]) => `{
    const x=wire.get('${key}');
    if(!(${predicate}) || !Object.is(date['${key}'],x) || !Object.is(record['${key}'],x)) throw Error('transfer ${key}');
  }`,
      )
      .join('\n');
    f.target.scripts = [
      headerRule(
        `
    const wire=instance.parmMap.get('WIRE'), date=instance.parmMap.get('MEMBERS'), record=instance.parmMap.get('RECORD');
    ${check}
    date.changed=true;
    instance.returnMap.put('WIRE',wire);instance.returnMap.put('MEMBERS',date);instance.returnMap.put('RECORD',record);
  `,
        'execute',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
    ${source.operator}
    ${source.wrapper}
    binary.setInternalValue(bytes);
    const wire=new instance.parmMap.constructor(), date=new Date(1), record={};
    ${supportedCallValues.map(([key, expression]) => `{const value=${expression};wire.put('${key}',value);date['${key}']=value;record['${key}']=value;}`).join('\n')}
    instance.parmMap.put('WIRE',wire);instance.parmMap.put('MEMBERS',date);instance.parmMap.put('RECORD',record);
    ${api === 'instance' ? `instance.callFunction('${f.target.id}');const result=instance.returnMap;` : `const result=session.executeFunction('${f.target.id}',instance.parmMap);`}
    if(result.get('WIRE')!==wire || result.get('MEMBERS')!==date || result.get('RECORD')!==record || !date.changed) throw Error('shared roots');
    ${check}
    instance.returnMap.put('OK',true);
  `,
        'execute',
      ),
    ];
    const { store, startWithWrapper } = await setup(f);
    try {
      const state = await startWithWrapper(f.root.id);
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.OK).toBe(true);
    } finally {
      await store.closeExecutions();
    }
  },
);

test.each(['instance', 'session'] as const)(
  'RV-11/RV-14 %s XF200 inquiry EXIT retains live Maps and __proto__ keys',
  async (api) => {
    const f = returnMapIdentityFixture('XF200', api, 'fresh');
    f.target.attributes.InitialMode = 'DISPLAY';
    f.target.scripts = [
      headerRule(
        `
    const p=instance.parmMap,r=instance.returnMap,when=p.get('DATE');
    if(p.get('__proto__')!=='argument' || r.get('__proto__')!=='argument' || !(when instanceof Date) || r.get('DATE')!==when || !Object.is(p.get('ZERO'),-0) || !Object.is(r.get('ZERO'),-0)) throw Error('XF200 entry aliases');
    when.note='child';r.put('__proto__','return');
  `,
        'AR',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
    const p=instance.parmMap, when=new Date(42);when.note='caller';
    p.put('DATE',when);p.put('ZERO',-0);p.put('__proto__','argument');p.put('INITIAL_MESSAGE','RV-11 initial');p.put('INSTANCE_MODE','INQ');
    ${api === 'instance' ? `instance.callFunction('${f.target.id}');const result=instance.returnMap;` : `const result=session.executeFunction('${f.target.id}',p);`}
    if(p!==instance.parmMap || p.containsKey('INITIAL_MESSAGE') || !p.containsKey('__proto__') || p.get('__proto__')!=='argument' || !result.containsKey('__proto__') || result.get('__proto__')!=='return' || p.get('DATE')!==when || result.get('DATE')!==when || when.note!=='child' || !Object.is(p.get('ZERO'),-0) || !Object.is(result.get('ZERO'),-0)) throw Error('XF200 EXIT lost live slots');
    instance.returnMap.put('OK',true);
  `,
        'execute',
      ),
    ];
    const { store, start, reply } = await setup(f);
    try {
      const waiting = await start(f.root.id, { TENANT: 2026, CODE: 'A' });
      expect(waiting.status, waiting.error).toBe('waiting');
      expect(waiting.pending?.dialog.kind).toBe('record');
      const state = await reply(waiting, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.OK).toBe(true);
      expect(state.commits).toBe(0);
    } finally {
      await store.closeExecutions();
    }
  },
);

for (const api of ['instance', 'session'] as const)
  test.each([
    ['named array member', 'Object.assign([],{extra:1})', 'named array member (D16(a))'],
    [
      'fabricated BLOB',
      'Object.create(Object.getPrototypeOf(blob))',
      'unsupported object prototype or carrier',
    ],
    [
      'byte array length hook',
      "Object.defineProperty(bytes,'length',{get(){instance.setProcessLog('hook ran');return 0;}})",
      'unsupported byte-array own property',
    ],
  ])('RV-13 hostile-hook %s child result is terminal via ' + api, async (kind, value, error) => {
    const f = returnMapIdentityFixture('XF000', api, 'fresh');
    const source = kind === 'named array member' ? '' : carrierFixture(f).operator;
    const table = f.headerEdit.table;
    f.target.scripts = [
      headerRule(
        `${source}instance.createTableOperator("update ${table} set TITLE='child write' where TENANT=2026").execute();instance.returnMap.put('RESULT',${value});`,
        'execute',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
      try {${api === 'instance' ? `instance.callFunction('${f.target.id}');` : `session.executeFunction('${f.target.id}',instance.parmMap);`}instance.setProcessLog('parent received result');}
      catch (_) {try {instance.commit();} catch (_) {}}
    `,
        'execute',
      ),
    ];
    const { store, id, start } = await setup(f);
    const raw = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return [
          quoteIdentifier(physicalTable(db, f.document.id, table)),
          'xtea_app_history',
          'xtea_app_versions',
        ].map((name) => db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all());
      } finally {
        db.close();
      }
    };
    try {
      const before = raw(),
        state = await start(f.root.id);
      expect(state.status, state.error).toBe('failed');
      expect(state.error).toContain(error);
      expect(state.logs).not.toContain('hook ran');
      expect(state.logs).not.toContain('parent received result');
      expect(state.commits).toBe(0);
      expect(raw()).toEqual(before);
    } finally {
      await store.closeExecutions();
    }
  });

test.each([
  ['instance', false],
  ['session', false],
  ['instance', true],
  ['session', true],
] as const)(
  'RV-05 XF200 SAVE via %s validates the AC return before automatic commit (getter=%s)',
  async (api, getter) => {
    const f = returnMapIdentityFixture('XF200', api, 'fresh');
    const table = f.headerEdit.table;
    f.target.scripts = [
      headerRule(
        `if(${table}_CODE.value==='B') {
          session.setAttribute('SaveAC','ran');
          ${
            getter
              ? `const data=instance.returnMap.data;
          Object.defineProperty(data,'INVALID',{enumerable:true,configurable:true,get(){
            session.setAttribute('SaveGetter','ran');
            Object.defineProperty(data,'INVALID',{value:'valid',enumerable:true,configurable:true,writable:true});
            return 'valid';
          }});`
              : `instance.returnMap.put('INVALID',Object.create(null));`
          }
        }`,
        'AC',
      ),
    ];
    f.root.scripts = [
      headerRule(
        `
    instance.createTableOperator("update ${table} set TITLE='checkpoint' where TENANT=2026").execute();
    instance.commit();
    try { ${api === 'instance' ? `instance.callFunction('${f.target.id}');` : `session.executeFunction('${f.target.id}',instance.parmMap);`} instance.setProcessLog('parent received result'); }
    catch (_) { try {instance.commit();} catch (_) {} }
  `,
        'execute',
      ),
    ];
    const { store, id, start, reply } = await setup(f);
    const raw = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          records: db
            .prepare(
              'SELECT * FROM ' +
                quoteIdentifier(physicalTable(db, f.document.id, table)) +
                ' ORDER BY rowid',
            )
            .all(),
          audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    try {
      const waiting = await start(f.root.id);
      expect(waiting.status, waiting.error).toBe('waiting');
      expect(waiting.pending?.dialog.kind).toBe('record');
      const checkpoint = raw();
      expect(checkpoint.records).toMatchObject([{ CODE: 'A       ', TITLE: 'checkpoint' }]);
      const input = {
        action: 'save' as const,
        values: { [table + '.TENANT']: '2026', [table + '.CODE']: 'B', [table + '.TITLE']: 'save' },
      };
      const state = await reply(waiting, input);
      expect(state.status, state.error).toBe('failed');
      expect(state.error).toContain(
        getter ? 'Call wire: property INVALID' : 'unsupported object prototype or carrier',
      );
      const attributes = store.activeApplication(id, 'owner').session.attributes;
      expect(attributes.SaveAC).toBe('ran');
      expect(attributes.SaveGetter).toBeUndefined();
      expect(state.logs).not.toContain('parent received result');
      expect(state.commits).toBe(1);
      expect(raw()).toEqual(checkpoint);
      expect(await reply(waiting, input)).toEqual(state);
    } finally {
      await store.closeExecutions();
    }
  },
);

const refusedDateProperties = {
  undefined: 'when.note=undefined;',
  accessor:
    "Object.defineProperty(when,'note',{get(){instance.setProcessLog('Date accessor ran');return 1;},enumerable:true,configurable:true});",
  'non-configurable':
    "Object.defineProperty(when,'note',{value:'locked',writable:true,enumerable:true});",
  'non-writable':
    "Object.defineProperty(when,'note',{value:'locked',configurable:true,enumerable:true});",
  'non-enumerable':
    "Object.defineProperty(when,'note',{value:'hidden',configurable:true,writable:true});",
  'symbol key': "when[Symbol('note')]='symbol key';",
  function: 'when.note=()=>1;',
  symbol: "when.note=Symbol('value');",
  bigint: 'when.note=1n;',
  'null prototype': 'when.note=Object.create(null);',
  'other prototype': 'when.note=Object.create({});',
  'class instance': 'when.note=new (class X {})();',
  'native Set': 'when.note=new Set();',
  'native Map': 'when.note=new Map();',
  'boxed scalar': 'when.note=new Number(1);',
  Proxy:
    "when.note=new Proxy({}, {ownKeys(){instance.setProcessLog('Date accessor ran');throw Error('Proxy hook');}});",
  'nested accessor':
    "when.note={get bad(){instance.setProcessLog('Date accessor ran');return 1;}};",
  'nested non-writable':
    "when.note=Object.defineProperty({},'bad',{value:1,enumerable:true,configurable:true});",
  'nested non-enumerable':
    "when.note=Object.defineProperty({},'bad',{value:1,writable:true,configurable:true});",
  'nested undefined': 'when.note={missing:undefined};',
  'nested cycle': 'const loop={};loop.self=loop;when.note=loop;',
  'named array member': 'when.note=[];when.note.extra=1;',
  'Map with numeric key':
    "const map=new instance.parmMap.constructor();map.put(7,'kept');when.note=map;",
  'byte array length hook':
    "when.note=Object.defineProperty(bytes,'length',{get(){instance.setProcessLog('Date accessor ran');return 0;}});",
  'fabricated BLOB': 'when.note=Object.create(Object.getPrototypeOf(blob));',
  'fabricated Long':
    "when.note=Object.assign(Object.create(Object.getPrototypeOf(long)),{text:'42'});",
  'nested Map with numeric key':
    "const map=new instance.parmMap.constructor();map.put(7,'kept');when.note={nested:[new instance.parmMap.constructor({map})]};",
};

for (const invocation of ['instance', 'session'] as const)
  test.each(Object.entries(refusedDateProperties))(
    `RV-11 ${invocation} refuses a Date with %s before calling the child`,
    async (kind, property) => {
      const f = returnMapIdentityFixture('XF000', invocation, 'fresh');
      const source = ['byte array length hook', 'fabricated BLOB', 'fabricated Long'].includes(kind)
        ? carrierFixture(f).operator
        : '';
      const table = f.document.tables.find(({ id }) => id === f.headerEdit.table)!;
      const write = (title: string) =>
        `instance.createTableOperator("update ${table.id} set TITLE='${title}' where TENANT=2026").execute();`;
      f.target.scripts = [
        headerRule(
          `instance.setProcessLog('child ran');${write('child')}instance.commit();`,
          'execute',
        ),
      ];
      f.root.scripts = [
        headerRule(
          `
        if(instance.parmMap.get('CHECKPOINT')) { ${write('checkpoint')} instance.commit(); }
        else {
        ${write('uncommitted')}
        ${source}
        const when=new Date(42); ${property}
        instance.parmMap.put('CTX',{when});
        try { ${invocation === 'instance' ? `instance.callFunction('${f.target.id}');` : `session.executeFunction('${f.target.id}',instance.parmMap);`} }
        catch (_) { try { instance.commit(); } catch (_) {} }
        }
      `,
          'execute',
        ),
      ];
      const { store, id, start } = await setup(f);
      const raw = () => {
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          const name = quoteIdentifier(physicalTable(db, f.document.id, table.id));
          return {
            rows: db.prepare(`SELECT * FROM ${name}`).all(),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      try {
        const checkpoint = await start(f.root.id, { CHECKPOINT: true });
        expect(checkpoint.status, checkpoint.error).toBe('completed');
        expect(checkpoint.commits).toBe(1);
        const before = raw();
        expect(before.rows).toMatchObject([{ TITLE: 'checkpoint' }]);
        const state = await start(f.root.id);
        expect(state.status, state.error).toBe('failed');
        expect(state.error).toContain(
          kind === 'symbol key'
            ? 'Date: symbol key'
            : kind === 'nested undefined'
              ? 'Call wire: property missing'
              : kind === 'nested cycle'
                ? 'Map value cannot be serialized (cycle)'
                : kind.includes('Map with numeric key')
                  ? 'Map key cannot be serialized: runtime arguments/returns require string keys'
                  : kind === 'named array member'
                    ? 'named array member (D16(a))'
                    : kind === 'Proxy'
                      ? 'Proxy'
                      : kind === 'byte array length hook'
                        ? 'unsupported byte-array own property'
                        : kind.startsWith('fabricated ')
                          ? 'unsupported object prototype or carrier'
                          : kind.startsWith('nested ')
                            ? 'Call wire: property bad'
                            : [
                                  'null prototype',
                                  'other prototype',
                                  'class instance',
                                  'native Set',
                                  'native Map',
                                  'boxed scalar',
                                ].includes(kind)
                              ? 'unsupported object prototype or carrier'
                              : 'Date: property note',
        );
        expect(state.logs).not.toContain('child ran');
        expect(state.logs).not.toContain('Date accessor ran');
        expect(state.commits).toBe(0);
        expect(raw()).toEqual(before);
        if (kind === 'undefined') {
          const design = store.application(id);
          const document = design.definition.documents.find(({ id }) => id === f.document.id)!;
          const script = document.functions.find(({ id }) => id === f.root.id)!.scripts[0]!;
          script.text += '\n// still editable';
          const saved = store.saveApplication(id, design.revision, design.definition);
          expect(saved.revision).toBe(design.revision + 1);
          expect(exportRuntimeFunctionsXml(saved.definition.documents[0]!)).toContain(
            'still editable',
          );
        }
      } finally {
        await store.closeExecutions();
      }
    },
  );

test.each(['proxy', 'extra proxy', 'exotic', 'disguised exotic'] as const)(
  'RV-05 ordinary transfer refuses %s backing before reflection',
  async (kind) => {
    const f = returnMapIdentityFixture('XF000', 'instance', 'fresh');
    f.root.scripts = [
      headerRule(
        `
    Array.prototype[Symbol.iterator]=()=>{throw Error('guest array iterator');};
    instance.returnMap.${kind === 'extra proxy' ? 'extra' : 'data'}=${kind === 'extra proxy' ? "new Proxy(instance.returnMap.extra, {get(){instance.setProcessLog('trap ran');throw Error('trap ran');}})" : kind === 'proxy' ? "new Proxy({}, {ownKeys(){instance.setProcessLog('trap ran');throw Error('trap ran');}})" : kind === 'disguised exotic' ? 'Object.setPrototypeOf(new Date(0),null)' : 'new Date(0)'};
  `,
        'execute',
      ),
    ];
    const { store, start } = await setup(f);
    try {
      const state = await start(f.root.id);
      expect(state.status, state.error).toBe('failed');
      expect(state.error).toContain(kind.includes('proxy') ? 'Proxy' : 'Map storage');
      expect(state.logs).not.toContain('trap ran');
      expect(state.commits).toBe(0);
    } finally {
      await store.closeExecutions();
    }
  },
);

for (const type of ['XF000', 'XF100', 'XF110', 'XF200', 'XF300', 'XF310'] as const)
  for (const invocation of ['instance', 'session'] as const)
    for (const mode of ['fresh', 'existing', 'parameters'] as const)
      test(`RV-11 ${type}/${invocation}/${mode} preserves returned Map identity, bidirectional mutation and round-trip sharing`, async () => {
        const f = returnMapIdentityFixture(type, invocation, mode);
        const { store, id, start, reply } = await setup(f);
        let state = await start(f.root.id, { TENANT: 2026, CODE: 'A' });
        if (type === 'XF100')
          await store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
        else if (type === 'XF110') state = await reply(state, { action: 'batchQuery', query: {} });
        if (type !== 'XF000') {
          expect(state.status, state.error).toBe('waiting');
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          const waiting = state;
          state = await reply(waiting, { cancel: true });
          expect(await reply(waiting, { cancel: true })).toEqual(state);
        }
        expect(state.status, state.error).toBe('completed');
        const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
        expect(result).toMatchObject({
          RETURN_MESSAGE: 'identity checked',
          IDENTITY_OK: true,
          ROUND_TRIP: true,
          ZERO: 0,
          EMPTY: '',
          NULL_VALUE: null,
        });
        expect(state.result!.PARENT_OK).toBe(true);
        if (invocation === 'session') expect(state.result!.RETURN_CODE).toBe('00');
        expect(JSON.stringify(state.result)).not.toMatch(/\$ref|MapId|nodes/);
      });

for (const type of ['XF100', 'XF110'] as const)
  for (const invocation of ['instance', 'session'] as const)
    test(`RV-11 ${type}/${invocation} without a guest Map capture never reuses the caller returnMap`, async () => {
      const f = returnMapIdentityFixture(type, invocation, 'fresh');
      f.target.scripts = [];
      f.root.scripts = [
        headerRule(
          `
        var p=instance.parmMap, old=instance.returnMap;p.put('HELD_PARENT',old);
        ${invocation === 'instance' ? `instance.callFunction('${f.target.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${f.target.id}',p);`}
        if(result===old || result.get('HELD_PARENT')!==old || old.containsKey('HELD_PARENT') || old.get('RETURN_CODE')!=='00') throw Error('uncaptured Map identity');
        result.remove('HELD_PARENT');p.remove('HELD_PARENT');result.put('IDENTITY_OK',true);
        ${invocation === 'session' ? "if(instance.returnMap!==old) throw Error('Session fallback adoption');old.put('CHILD_RESULT',result);" : ''}
        instance.returnMap.put('PARENT_OK',true);
      `,
          'execute',
        ),
      ];
      const { start, reply } = await setup(f);
      const waiting = await start(f.root.id, { TENANT: 2026, CODE: 'A' });
      expect(waiting.status, waiting.error).toBe('waiting');
      const state = await reply(waiting, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
      expect(result).toMatchObject({
        RETURN_CODE: type === 'XF100' ? '00' : '21',
        IDENTITY_OK: true,
      });
      expect(state.result!.PARENT_OK).toBe(true);
    });
