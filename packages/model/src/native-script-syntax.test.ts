import { expect, test } from 'vitest';
import { parseNativeScript, scriptPosition } from './native-script-syntax';
import { nativeGrammarCases } from '../../../tests/fixtures/native-script-grammar';

test.each(nativeGrammarCases)('ES5 source audit: $name ($source)', ({ text, native }) => {
  expect(parseNativeScript(text).status).toBe(native ? 'valid' : 'invalid');
  expect(parseNativeScript(text + '\nvar tail = ;').status).toBe('invalid');
});
test('RV-02 repetitive input within the 2M limit has indexed original positions', () => {
  const text = 'function(){}\n'.repeat(150000);
  expect(text.length).toBe(1950000);
  const parsed = parseNativeScript(text);
  expect(parsed.status).toBe('valid');
  if (parsed.status === 'valid') {
    expect(parsed.extensions).toHaveLength(150000);
    expect(parsed.extensions.at(-1)!.position).toMatchObject({
      line: 150000,
      column: 1,
      selectionStart: 149999 * 13,
    });
  }
}, 15000);
test('RV-02 same-line Unicode extension positions do not rescan prefixes', () => {
  const piece = 'function(){}/*😀*/';
  const parsed = parseNativeScript(piece.repeat(50000));
  expect(parsed.status).toBe('valid');
  if (parsed.status === 'valid')
    expect(parsed.extensions.at(-1)!.position).toMatchObject({
      line: 1,
      column: 49999 * Array.from(piece).length + 1,
      selectionStart: 49999 * piece.length,
    });
}, 15000);

// Source-backed inventory: Adoptium 1358e1b273e2 Parser.java extension gates;
// these tests need neither Java nor a network/parser-source download.
test.each([
  ['for each (var item in list) { use(item); }', 'for each'],
  ['for each (item in list) use(item);', 'for each'],
  ['function square(x) x * x;', 'expression closure'],
  ['var square = function(x) x * x;', 'expression closure'],
  [
    'try {} catch (e if e.kind === 1) {} catch (e if e.kind === 2) {} catch(e) {}',
    'conditional catch',
  ],
  ['try {} catch (e if e) {} finally {}', 'conditional catch'],
  ['function () {}', 'anonymous function statement'],
  [
    'new java.lang.Runnable() { run: function() { print("run"); } };',
    'Java anonymous implementation',
  ],
])('original-valid extension is fully parsed: %s', (text, name) => {
  const result = parseNativeScript(text);
  expect(result.status).toBe('valid');
  if (result.status === 'valid') {
    expect(result.extensions).toContainEqual({ name, position: expect.any(Object) });
    expect(result.extensions[0]!.position.selectionStart).toBeGreaterThanOrEqual(0);
    expect(result.extensions[0]!.position.selectionEnd).toBeLessThanOrEqual(text.length);
  }
});

test.each([
  '',
  'var a=1; function f(x) { return x; } f(a);',
  'var o = { get x() {return 1}, set x(v) {} };',
  'if (x) function f() {}',
  'while (x) function f() {}',
  'for (var x = 0 in y) {}',
  'with (obj) { x = 1; }',
  'var let = 1;',
  'var x = /[a-z]+/g;',
  'var x = [1,,3]; var y = 077;',
  '"use strict"; function f(a) { return a; }',
  'function f(a,a) a;',
  'var f = function(a,a) a;',
  '// for each (var x in y)\nvar text="function(x) x"; var re=/for each/;',
])('ordinary original grammar: %s', (text) =>
  expect(parseNativeScript(text)).toMatchObject({ status: 'valid' }),
);

test.each([
  'for each (var x=0;x<1;x++) {}',
  'for each (var x,y in list) {}',
  'for each (x of list) {}',
  'for each (1 in list) {}',
  'function f(x) x + ;',
  'function f(x) { var y=; }',
  'try {} catch(e if ) {}',
  'try {} catch(e) {} catch(e if e) {}',
  'try {} catch(e if e) { var x=; }',
  'try {} catch() {}',
  'try {} catch(e,f) {}',
  'function() { var x=; }',
  'new C() { run: function( {} };',
  'for each(var x in y) {} var broken = ;', // Never label a broken extension script unsupported/valid.
  'var a = ;',
  'const a=1;',
  'let a=1;',
  'var f=(x)=>x;',
  'var [x]=a;',
  'var {x}=a;',
  'var a=[x for (x in y)];',
  'function* f() { yield 1; }',
  'var x=<a/>;',
  '# shell comment\nvar x=1;',
  'var x=`command`;',
  'var x=<<EOF\ntext\nEOF',
  '<!-- comment\nvar x=1;',
  '--> comment\nvar x=1;',
  '"use strict"; with(x) {}',
  '"use strict"; function f(a,a) a;',
  '"use strict"; try {} catch(eval) {}',
])('original-invalid, not merely Web-unsupported: %s', (text) => {
  const result = parseNativeScript(text);
  expect(result.status).toBe('invalid');
  expect(result.position.selectionStart).toBeGreaterThanOrEqual(0);
  expect(result.position.selectionEnd).toBeLessThanOrEqual(text.length);
});

test('original lexical profile uses Java 8 BMP identifiers, escaped tokens, ES5 whitespace and parse-only regex tokens', () => {
  for (const text of [
    'var €=1;',
    'var a\u200b=1;',
    'var a\u180e=1;',
    String.raw`var \u0069f=1;`,
    String.raw`var \u20ac=1;`,
    'var x=/(/;',
    'var x=/a/1;',
    'var x=/a/gg;',
  ])
    expect(parseNativeScript(text)).toMatchObject({ status: 'valid' });
  for (const text of [
    'var \u20bf=1;',
    'var \u9fcd=1;',
    'var \u08b3=1;',
    'var a𐐀=1;',
    String.raw`var \u{41}=1;`,
    'var x=/[a/;',
    'var x=/a\nb/;',
  ])
    expect(parseNativeScript(text)).toMatchObject({ status: 'invalid' });
});

test('native positions preserve CRLF, code-point columns, UTF-16 selections, BOM and EOF', () => {
  const text = '//日本語😀\r\nvar 名="😀"; var x=;';
  const result = parseNativeScript(text);
  expect(result).toMatchObject({
    status: 'invalid',
    position: {
      line: 2,
      column: 18,
      selectionStart: text.lastIndexOf(';'),
      selectionEnd: text.length,
    },
  });
  expect(parseNativeScript('var x=(')).toMatchObject({
    status: 'invalid',
    position: { selectionStart: 7, selectionEnd: 7 },
  });
  expect(scriptPosition('a\r\nc😀x', 6, 7)).toEqual({
    line: 2,
    column: 3,
    selectionStart: 6,
    selectionEnd: 7,
  });
});
