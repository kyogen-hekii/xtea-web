import { expect, test } from 'vitest';
import { retainedScriptBindings } from './script-bindings';
import { runInNewContext } from 'node:vm';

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
