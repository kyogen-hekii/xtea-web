import { expect, test } from 'vitest';
import { getQuickJS } from 'quickjs-emscripten';
import { runInNewContext } from 'node:vm';
import { exactLongJsonEnvironment } from './application-json-environment';

async function run(source: string, adapter = exactLongJsonEnvironment()) {
  const engine = await getQuickJS(),
    vm = engine.newContext();
  try {
    const result =
      vm.evalCode(`class LongBox { constructor(text) { return __wrapJsonLong(new.target.prototype,text); } }
      const __encodeLong=(key,value)=>value instanceof LongBox?{$xteaLong:value.text}:value;
      const __jsonCompatibilityRefusal=()=>{};
      ${adapter}
      ${source}`);
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw Error(JSON.stringify(error));
    }
    const value = vm.dump(result.value);
    result.value.dispose();
    return value;
  } finally {
    vm.dispose();
  }
}

test.each([
  `JSON.stringify({a:1,b:'9007199254740993',c:null,d:true,e:undefined,f:()=>0})`,
  `JSON.stringify([NaN,Infinity,-Infinity,-0,undefined,,function(){},Symbol('x')])`,
  `JSON.stringify({a:1,b:{a:2,c:3}},['b','a','a',new String('c'),new Number(1),false])`,
  `JSON.stringify(Object.assign(Object.create({inherited:3}),{own:1}),['inherited','own'])`,
  `(()=>{const a={ignored:1,toJSON(){Array.prototype.join=()=>'';Array.prototype.push=()=>0;return {a:{toJSON(){return [1,2];}}};}};return JSON.stringify(a,['a']);})()`,
  `(()=>{let reads=0;const a={get toJSON(){reads++;return function(){if(this!==a)throw Error('this');return {n:new Number(7)};};}};return [JSON.stringify(a,['n']),reads].join(':');})()`,
  `JSON.stringify({toJSON(){return {toJSON:1,a:2}}},['toJSON','a'])`,
  `JSON.stringify({a:{toJSON(){return new Boolean(true)}}},['a'])`,
  `(()=>{const v={};v.self=v;try{JSON.stringify(v,['self']);}catch(e){return e instanceof TypeError;}})()`,
  `JSON.stringify({a:1,b:[2,3]},null,'012345678901234')`,
  `JSON.stringify([1,{a:2}],null,Infinity)`,
  `JSON.stringify({a:1},null,new Number(2))`,
  `JSON.stringify({a:'\\ud800',b:'\\u0000',c:'quote"\\\\end'},null,new String('--'))`,
  `JSON.stringify({a:1,b:2},function(k,v){return k==='a'?undefined:k==='b'?String(v):v})`,
  `JSON.stringify({toJSON(k){return {key:k,date:new Date('2026-11-18T00:00:00Z')}}})`,
  `JSON.stringify([new Number(3),new String('a'),new Boolean(false)])`,
  `JSON.stringify(Object.defineProperty({a:1},'b',{enumerable:true,get(){this.c=3;return 2}}))`,
  `JSON.stringify({a:1,b:2},function(k,v){if(k==='a'){delete this.b;this.c=3;} return v})`,
  `JSON.stringify(undefined)`,
  `JSON.stringify(function(){})`,
  `JSON.stringify({a:1},function(k,v){if(k==='a')Array.prototype.join=()=>'';return v;})`,
  `JSON.stringify({a:{toJSON(){Array.prototype.push=()=>0;Array.prototype[Symbol.iterator]=function*(){};return [1,2];}}})`,
  `JSON.stringify({a:1},function(k,v){if(k==='a'){String.prototype.indexOf=()=>-1;Reflect.apply=()=>0;Function.prototype.call=()=>null;}return v;})`,
  `(()=>{const f=function(){return 1;};f.call=function(){return 2;};return JSON.stringify({toJSON:f});})()`,
  `(()=>{const f=function(k,v){return k==='a'?this.b:v;};f.call=function(){return 2;};return JSON.stringify({a:1,b:3},f);})()`,
  `(()=>{const keys=['a'];Object.defineProperty(keys,0,{get(){keys.push('b');return 'a';}});return JSON.stringify({a:1,b:2},keys);})()`,
  `JSON.stringify({a:1,b:2},new Proxy(['a','b'],{get(a,k){return k==='length'?1.5:a[k];}}))`,
  `JSON.stringify(Object.assign(function(){},{toJSON(){return {callable:true}}}))`,
  `(()=>{const N=Number;Number=function(){throw Error('replaced Number')};return JSON.stringify(new N(3));})()`,
  `(()=>{Object.keys=()=>[];Array.isArray=()=>false;return JSON.stringify({a:[1]});})()`,
  `JSON.stringify(Object.setPrototypeOf(new Boolean(true),null))`,
  `JSON.stringify({get [Symbol.toStringTag](){throw Error('tag must not be read')}})`,
  `JSON.stringify({a:[1]},function(k,v){return k==='0'?{x:2}:v},2)`,
  `JSON.stringify({a:1},['a',Object.assign(new String('x'),{toString(){return 'a'}})])`,
  `JSON.stringify(Object.assign(new Number(1),{valueOf(){return 7}}))`,
  `JSON.stringify(Object.assign(new String('a'),{toString(){return 'b'}}))`,
  `JSON.stringify(Object.assign(new Boolean(true),{valueOf(){return false}}))`,
])('exact Long extension preserves ordinary JSON behavior: %s', async (source) => {
  expect(await run(source)).toBe(runInNewContext(source));
});

test.each([
  `let a={};a.a=a;JSON.stringify(a)`,
  `JSON.stringify(1n)`,
  `JSON.stringify(Object(1n))`,
  `JSON.stringify({n:1n},['n'])`,
  `JSON.stringify({get n(){throw new TypeError('getter')}},['n'])`,
  `JSON.stringify(Object.setPrototypeOf(new Number(3),null))`,
  `JSON.stringify(Object.setPrototypeOf(new String('a'),null))`,
  `JSON.stringify(Object.assign(new Number(1),{valueOf(){throw new TypeError('conversion')}}))`,
])('ordinary JSON error remains catchable TypeError: %s', async (source) => {
  expect(
    await run(
      `(()=>{try{${source};return 'no error'}catch(e){return e instanceof TypeError?'TypeError':'other'}})()`,
    ),
  ).toBe('TypeError');
});

test('a guest string or property name colliding with the exact private token fails closed', async () => {
  const adapter = exactLongJsonEnvironment();
  const prefix = JSON.parse(/const prefix=(.*);/.exec(adapter)![1]!) as string;
  const collision = JSON.stringify(prefix.slice(1) + '1-1~');
  for (const [value, list] of [
    [`{a:long,b:${collision}}`, `['a','b']`],
    [`{a:long,[${collision}]:2}`, `['a',${collision}]`],
  ])
    for (const replacer of ['undefined', list]) {
      expect(
        await run(
          `(()=>{const long=new LongBox('9007199254740993');try{JSON.stringify(${value},${replacer});return false;}catch(e){return e instanceof TypeError && e.message==='Ambiguous exact Long JSON token';}})()`,
          adapter,
        ),
      ).toBe(true);
    }
});

test('exact Long tokens preserve nested/replacer/indent/wire and reject token injection', async () => {
  expect(
    await run(
      `JSON.stringify({n:new LongBox('9007199254740993'),min:new LongBox('-9223372036854775808'),max:new LongBox('9223372036854775807'),text:'9007199254740993'})`,
    ),
  ).toBe(
    '{"n":9007199254740993,"min":-9223372036854775808,"max":9223372036854775807,"text":"9007199254740993"}',
  );
  expect(await run(`JSON.stringify([new LongBox('9007199254740993')],null,2)`)).toBe(
    '[\n  9007199254740993\n]',
  );
  expect(await run(`JSON.stringify(new LongBox('9007199254740993'),__encodeLong)`)).toBe(
    '{"$xteaLong":"9007199254740993"}',
  );
  expect(await run(`JSON.stringify({a:1},(k,v)=>k==='a'?new LongBox('9007199254740993'):v)`)).toBe(
    '{"a":9007199254740993}',
  );
  expect(
    await run(
      `JSON.stringify(Object.assign(new LongBox('9007199254740993'),{toJSON(){return 'custom'}}))`,
    ),
  ).toBe('"custom"');
  expect(
    await run(
      `JSON.stringify({a:new LongBox('9007199254740993'),b:'~xtea-long-forged-1-1~'},function(k,v){if(k==='a'){Array.prototype.join=()=>'';Array.prototype.push=()=>0;String.prototype.indexOf=()=>-1;String.prototype.slice=()=>'';}return v;})`,
    ),
  ).toBe('{"a":9007199254740993,"b":"~xtea-long-forged-1-1~"}');
  expect(await run(`JSON.stringify({a:new LongBox('9007199254740993'),b:2},['b'])`)).toBe(
    '{"b":2}',
  );
  expect(
    await run(
      `JSON.stringify({a:Object.assign(new LongBox('9007199254740993'),{toJSON(){return 'custom'}})},['a'])`,
    ),
  ).toBe('{"a":"custom"}');
  expect(
    await run(
      `(()=>{const n=new LongBox('9007199254740993');Object.setPrototypeOf(n,null);return JSON.stringify({n},['n']);})()`,
    ),
  ).toBe('{"n":9007199254740993}');
  expect(await run(`JSON.stringify({toJSON(){return new LongBox('9007199254740993')}},[])`)).toBe(
    '9007199254740993',
  );
  expect(
    await run(`(()=>{
    const trace=[]; const exact=new LongBox('9007199254740993');
    const v={get ignore(){throw Error('not selected')},get first(){trace.push('first');return exact;},get second(){trace.push('second');return {toJSON(k){trace.push(k);return exact;}}}};
    return JSON.stringify(v,['second','first','second'])+';'+trace.join(',');
  })()`),
  ).toBe('{"second":9007199254740993,"first":9007199254740993};second,second,first');
  expect(await run(`JSON.stringify([new LongBox('-9223372036854775808')],[],2)`)).toBe(
    '[\n  -9223372036854775808\n]',
  );
  for (const text of ['1,"injected":true', '9223372036854775808', '01', 'NaN'])
    expect(
      await run(
        `(()=>{try{JSON.stringify(new LongBox(${JSON.stringify(text)}));return false}catch(e){return e instanceof TypeError}})()`,
      ),
    ).toBe(true);
});
