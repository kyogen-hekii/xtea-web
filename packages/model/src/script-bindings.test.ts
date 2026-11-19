import { expect, test } from 'vitest';
import { checkRetainedScope, retainedScriptBindings, RetainedScopeError } from './script-bindings';
import { runInNewContext } from 'node:vm';

test('retained scope distinguishes references, property names, bindings and nested function scope', () => {
  expect(() =>
    checkRetainedScope(
      `var arguments; var {arguments: named}={arguments:1}; named.arguments;
    function own(){return (()=>[arguments[0],new.target,this])();}
    class C { [named]() {return arguments;} x=this; static { this.x=1; } }`,
      true,
    ),
  ).not.toThrow();
  expect(() => checkRetainedScope('this.x')).not.toThrow();
  for (const source of [
    '({arguments});',
    'obj[arguments];',
    '(()=>arguments)();',
    'new.target;',
    'eval("new.target");',
  ])
    expect(() => retainedScriptBindings(source), source).toThrow(RetainedScopeError);
  expect(() => checkRetainedScope('\n  (()=>this.x)();', true)).toThrow('2:8: D16(a)');
});

test('retained scope checks direct eval literals recursively and reserves internal names in all scopes', () => {
  for (const source of [
    'eval()',
    'eval(1)',
    'eval(`1`)',
    'eval("1", "2")',
    'eval(...["1"])',
    'function f(code) { eval(code); }',
    'eval("eval(String(1))")',
    'eval("eval(\\"__reportSource\\")")',
    'function f(){ return __bindingTypeof; }',
    'globalThis["__control"]',
    'globalThis[`__reportCompile`]',
    'eval("globalThis[`__evaluator`]")',
    'var {"__cells": cells}=globalThis;',
    'function f(){ eval("new.target; __reportSource"); }',
  ])
    expect(() => checkRetainedScope(source), source).toThrow(RetainedScopeError);
  for (const source of [
    'eval("eval(\\"1\\")")',
    'function f(){ return eval("typeof new.target"); }',
    '(0, eval)(code); globalThis.eval(code); eval?.(code); Function(code);',
    '({__proto__: null}); ({foo:"__reportSource"});',
  ])
    expect(() => checkRetainedScope(source), source).not.toThrow();
});

test('retained binding lowering preserves declarations, closures, hoisting, loops, destructuring and nested function locals', () => {
  const bindings: Record<string, unknown> = {};
  const run = (text: string) => {
    const compiled = retainedScriptBindings(text);
    for (const name of compiled.names)
      if (!Object.hasOwn(bindings, name)) bindings[name] = undefined;
    return runInNewContext('(function(){with(bindings){return eval(__source)}})()', {
      bindings,
      __source: compiled.text,
    });
  };
  run(`var counter=0; var data={value:2}; var text='var decoy=1';
    var regex=/var fake/; var {value:amount}=data;
    function next(){var local=3;return ++counter+local;}
    var first=next(); for(var i=0;i<2;i++) counter++;
    for(var key in data) counter++;
    var never;`);
  expect(bindings).toMatchObject({
    counter: 4,
    amount: 2,
    first: 4,
    i: 2,
    key: 'value',
    text: 'var decoy=1',
    never: undefined,
  });
  expect(bindings).not.toHaveProperty('local');
  const next = bindings.next;
  run('var counter; var result=next();');
  expect(bindings.counter).toBe(5);
  expect(bindings.result).toBe(8);
  expect(bindings.next).toBe(next);
  run('var early=hoisted(); function hoisted(){return data;}');
  expect(bindings.early).toBe(bindings.data);
  expect(() => retainedScriptBindings('var = invalid')).toThrow();
});

test('lowered var initializers preserve parenthesized sequences, including a for header and destructuring', () => {
  const raw = `var n = (1, 2), [value] = ([0], [3]);
    for (var i = (0, 4); i < 5; i++) n += i;`;
  const lowered = retainedScriptBindings(raw);
  const bindings = Object.fromEntries(lowered.names.map((name) => [name, undefined]));
  runInNewContext('(function(){with(bindings){eval(__source)}})()', {
    bindings,
    __source: lowered.text,
  });
  expect(bindings).toEqual(runInNewContext(raw + ';({ n, value, i })'));
  expect(bindings).toEqual({ n: 6, value: 3, i: 5 });
});

test('guarded typeof visits lowered initializers and nested scopes without changing native lexical/TDZ semantics', () => {
  const compiled = retainedScriptBindings(
    `var absent=typeof missing;
     function inspect(value){return [typeof value,typeof missingNested];}
     var nested=inspect(3), arrow=(value=>typeof value)(false);
     var tdz=false;try { typeof later; let later; } catch(error) { tdz=error instanceof ReferenceError; }
     var property=typeof ({value:4}).value, text='typeof decoy';`,
    { guardTypeof: true },
  );
  const bindings = Object.fromEntries(compiled.names.map((name) => [name, undefined]));
  const lookups: string[] = [];
  runInNewContext('(function(){with(bindings){eval(__source)}})()', {
    bindings,
    __source: compiled.text,
    __bindingTypeof: (key: string, read: () => unknown) => {
      lookups.push(key);
      return read();
    },
  });
  expect(bindings).toMatchObject({
    absent: 'undefined',
    nested: ['number', 'undefined'],
    arrow: 'boolean',
    tdz: true,
    property: 'number',
    text: 'typeof decoy',
  });
  expect(lookups).toEqual(['missing', 'value', 'missingNested', 'value', 'later']);
});

test.each([
  'function f(){return f;} var held=f; f=7; var result=held();',
  'function* f(){yield f;} var held=f; f=7; var result=held().next().value;',
])('RV-02: lowered declarations retain mutable outer self-reference: %s', (text) => {
  const native = runInNewContext(text + ';result');
  const lowered = retainedScriptBindings(text);
  const bindings = Object.fromEntries(lowered.names.map((name) => [name, undefined]));
  runInNewContext('(function(){with(bindings){eval(__source)}})()', {
    bindings,
    __source: lowered.text,
  });
  expect(bindings.result).toBe(native);
  expect(bindings.result).toBe(7);
});
