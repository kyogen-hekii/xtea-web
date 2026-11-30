import { describe, expect, test } from 'vitest';
import {
  checkScriptSyntax,
  prepareNativeScript,
  syntaxSelection,
  type ScriptSyntaxResult,
  scriptSyntaxActivity,
} from './application-script-syntax';
import { nativeGrammarCases } from '../../../tests/fixtures/native-script-grammar';

const validResult = { status: 'valid', line: 1, column: 1, selectionStart: 0, selectionEnd: 0 };
const invalid = (result: ScriptSyntaxResult) => {
  expect(result.status).toBe('invalid');
  return result as Extract<ScriptSyntaxResult, { status: 'invalid' }>;
};

describe('checkScriptSyntax compile-only behavior', () => {
  test('accepts ordinary valid code', async () => {
    expect(await checkScriptSyntax('var x = 1;')).toEqual(validResult);
    expect(await checkScriptSyntax('')).toEqual(validResult);
  });

  test('never executes the submitted text: calls, loops and throws only compile', async () => {
    // If any of these ran, they would throw (undefined host API), hang (infinite loop) or reject.
    expect(await checkScriptSyntax('cancelWithMessage("検査が実行されました");')).toEqual(
      validResult,
    );
    expect(await checkScriptSyntax('session.cancelWithMessage("x"); instance.commit();')).toEqual(
      validResult,
    );
    expect(await checkScriptSyntax('for(;;){}')).toEqual(validResult);
    expect(
      await checkScriptSyntax('while (true) { createTableOperator("UPDATE", "T").execute(); }'),
    ).toEqual(validResult);
    expect(await checkScriptSyntax('throw new Error("never");')).toEqual(validResult);
    expect(await checkScriptSyntax('__control("{}"); __table("{}"); __session("{}");')).toEqual(
      validResult,
    );
  }, 20_000);

  test('is deterministic and does not leak state between checks', async () => {
    const first = await checkScriptSyntax('var a = ;');
    const second = await checkScriptSyntax('var a = ;');
    expect(second).toEqual(first);
    // A fresh VM per call: earlier text cannot define symbols for later text.
    expect(await checkScriptSyntax('var defined = 1;')).toEqual(validResult);
    expect(await checkScriptSyntax('defined;')).toEqual(validResult); // still compile-only
  });
});

describe('checkScriptSyntax diagnostics and positions', () => {
  test('reports engine message, line and code-point column', async () => {
    const result = invalid(await checkScriptSyntax('var x = ;'));
    expect(result.message).toContain('unexpected token');
    expect(result.line).toBe(1);
    expect(result.column).toBe(9); // `;` is the 9th code point on the line
    expect(result.selectionStart).toBe(8);
    expect(result.selectionEnd).toBe(9);
  });

  test('counts a surrogate pair as one column and maps it to two UTF-16 units', async () => {
    const result = invalid(await checkScriptSyntax('const 名 = "😀"; const x = ;'));
    expect(result.line).toBe(1);
    expect(result.column).toBe(26); // code points (emoji = 1)
    expect(result.selectionStart).toBe(26); // UTF-16 units (emoji = 2, so the same index here)
    expect(result.selectionEnd).toBe(27);
    // The var variant mirrors the pinned-editor probe case (`surrogate` in verify-editor-syntax):
    // the error lands after the emoji, so the engine column really counts the pair as one.
    const withoutConst = invalid(await checkScriptSyntax('var 名 = "😀"; var x = ;'));
    expect(withoutConst.line).toBe(1);
    expect(withoutConst.column).toBe(22);
    expect(withoutConst.selectionStart).toBe(22);
    expect(withoutConst.selectionEnd).toBe(23);
  });

  test('handles CRLF, tabs and multi-byte characters on earlier lines', async () => {
    const result = invalid(await checkScriptSyntax('//日本語😀\r\n\tvar x = ;'));
    expect(result.line).toBe(2);
    expect(result.column).toBe(10);
    // Line 1 is 7 UTF-16 units + CRLF = 9; the error is at line-local offset 9.
    expect(result.selectionStart).toBe(18);
    expect(result.selectionEnd).toBe(19);
  });

  test('treats a leading BOM as part of line 1', async () => {
    const result = invalid(await checkScriptSyntax('﻿var x = ;'));
    expect(result.line).toBe(1);
    expect(result.column).toBe(10);
    expect(result.selectionStart).toBe(9);
    expect(result.selectionEnd).toBe(10);
  });

  test('maps EOF errors to a caret at the end of the line', async () => {
    const result = invalid(await checkScriptSyntax('var x = ('));
    expect(result.line).toBe(1);
    expect(result.column).toBe(10); // one past the last character
    expect(result.selectionStart).toBe(9);
    expect(result.selectionEnd).toBe(9);
  });

  test('selects the offending code point inside multi-line text', async () => {
    const result = invalid(await checkScriptSyntax('var ok = 1;\nvar bad = "漢字 😀";\nvar y = ;'));
    expect(result.line).toBe(3);
    expect(result.column).toBe(9);
    // Line 1 (11 units) + \n + line 2 (18 UTF-16 units) + \n = line 3 starts at 31;
    // `;` sits at line-local offset 8 (8 code points before it, all single units).
    expect(result.selectionStart).toBe(39);
    expect(result.selectionEnd).toBe(40);
  });

  test('reports repeated tokens without searching for a matching one', async () => {
    const result = invalid(await checkScriptSyntax('var = = ;'));
    expect(result.line).toBe(1);
    expect(result.column).toBe(5); // the first offender, not a later `=`
    expect(result.selectionStart).toBe(4);
    expect(result.selectionEnd).toBe(5);
  });

  test('deep nesting ends as an engine verdict rather than a host crash', async () => {
    const result = await checkScriptSyntax('('.repeat(100_000));
    expect(['invalid', 'unavailable']).toContain(result.status);
    if (result.status === 'invalid') {
      expect(result.message.length).toBeGreaterThan(0);
      expect(result.selectionStart ?? 0).toBeLessThanOrEqual(100_000);
    }
  }, 20_000);
});

describe('original grammar versus Web compile classification', () => {
  test('retained admission refuses a direct eval literal with native-only grammar at the literal', async () => {
    const text = `var held=1;\neval("for each (var item in []) {}");`;
    expect(await checkScriptSyntax(text, { scope: 'start' })).toMatchObject({
      status: 'unsupported',
      message: expect.stringContaining('Nashorn構文を含む eval'),
      selectionStart: text.indexOf('"'),
      line: 2,
    });
    expect(
      await checkScriptSyntax(`var held=2; eval("held++");`, { scope: 'start' }),
    ).toMatchObject({ status: 'valid' });
  });
  test('short grammar preparations are reused; long inputs do not occupy the cache', () => {
    const source = 'function double(x) (x+x);';
    expect(prepareNativeScript(source)).toBe(prepareNativeScript(source));
    const large = ' '.repeat(9000) + source;
    expect(prepareNativeScript(large)).not.toBe(prepareNativeScript(large));
  });
  test('original-valid but Web-unsupported: a script-level yield', async () => {
    const text = 'yield 1;';
    expect(await checkScriptSyntax(text)).toMatchObject({
      status: 'unsupported',
      message: expect.stringContaining('原版Nashornの構文は有効'),
      selectionStart: 0,
      line: 1,
    });
  });
  test.each(['const a=1;', 'let a=1;', 'var f=x=>x;'])(
    'RV-01 Web-only syntax is a positioned compatibility notice: %s',
    async (text) => {
      expect(await checkScriptSyntax(text)).toMatchObject({
        status: 'web-only',
        message: expect.stringContaining('互換性'),
        selectionStart: expect.any(Number),
      });
    },
  );
  test.each(['var x=<a/>;', '# comment', 'for each(var x in y) {} var z=;'])(
    'both parsers reject: %s',
    async (text) => {
      expect(await checkScriptSyntax(text)).toMatchObject({
        status: 'invalid',
        selectionStart: expect.any(Number),
      });
    },
  );
  test('valid in both has an explicit start position', async () => {
    expect(await checkScriptSyntax('var x="😀";')).toEqual(validResult);
  });
  test.each([
    'for each (var x = 1 in (f(), y)) {}',
    'try {} catch(e if ((e, true))) {} catch(e) {}',
    'function() { if (true) yield 1; }',
    'new java.lang.Runnable() {run:function(){}};',
  ])('Editor accepts a lowered extension: %s', async (text) => {
    expect(await checkScriptSyntax(text)).toEqual(validResult);
  });
  test('retained scope diagnostic maps back across inserted syntax', async () => {
    const text = 'for each (var x in y) {} this;';
    expect(await checkScriptSyntax(text, { scope: 'start' })).toMatchObject({
      status: 'unsupported',
      selectionStart: text.indexOf('this'),
    });
  });
  test('Editor accepts expression closures including a parenthesized body', async () => {
    expect(await checkScriptSyntax('function /* () */ square(x) (x*x);')).toEqual(validResult);
  });
});

test.each(nativeGrammarCases)('RV-03 shared checker: $name', async ({ text, native, web }) => {
  const status = native ? (web ? 'valid' : 'unsupported') : web ? 'web-only' : 'invalid';
  expect(await checkScriptSyntax(text)).toMatchObject({
    status,
    selectionStart: expect.any(Number),
  });
  expect(await checkScriptSyntax(text + '\nvar tail = ;')).toMatchObject({ status: 'invalid' });
});
test('RV-02 deadline is enforced outside both parsers, reaps the worker and permits a successor', async () => {
  let started = false;
  expect(
    await checkScriptSyntax('function(){}\n'.repeat(150000), {
      budgetMs: 1,
      onStarted: () => {
        started = true;
      },
    }),
  ).toMatchObject({
    status: 'unavailable',
    message: expect.stringContaining('時間上限'),
  });
  expect(started).toBe(true); // Deadline interrupts an admitted parse, not merely worker startup.
  expect(scriptSyntaxActivity()).toEqual({ active: 0, running: 0 });
  expect(await checkScriptSyntax('const successor=1;')).toMatchObject({ status: 'web-only' });
  expect(scriptSyntaxActivity()).toEqual({ active: 0, running: 0 });
});

test('RV-02 two live workers and four bounded waiters support normal parallel checks without an unbounded queue', async () => {
  let peak = 0;
  const jobs = Array.from({ length: 6 }, () =>
    checkScriptSyntax('var value=1;', {
      onStarted: () => {
        peak = Math.max(peak, scriptSyntaxActivity().running);
      },
    }),
  );
  expect(await checkScriptSyntax('var overflow=1;')).toMatchObject({
    status: 'unavailable',
    message: expect.stringContaining('リソース上限'),
  });
  expect((await Promise.all(jobs)).map((result) => result.status)).toEqual(Array(6).fill('valid'));
  expect(peak).toBeLessThanOrEqual(2);
  expect(scriptSyntaxActivity()).toEqual({ active: 0, running: 0 });
});

describe('syntaxSelection mapping', () => {
  const text = 'ab\r\nc😀\nえ';

  test('walks code points of the requested line', () => {
    // Line 2 starts at UTF-16 index 4; `😀` at column 2 is one code point, two units.
    expect(syntaxSelection(text, 2, 2)).toEqual({ selectionStart: 5, selectionEnd: 7 });
    // Line 3 is single-byte; column 1 selects its first unit.
    expect(syntaxSelection(text, 3, 1)).toEqual({ selectionStart: 8, selectionEnd: 9 });
  });

  test('clamps past-the-end positions to carets', () => {
    expect(syntaxSelection(text, 3, 9)).toEqual({ selectionStart: 9, selectionEnd: 9 });
    expect(syntaxSelection(text, 99, 1)).toEqual({ selectionStart: 9, selectionEnd: 9 });
  });

  test('returns null without a usable position', () => {
    expect(syntaxSelection(text, null, 3)).toBeNull();
    expect(syntaxSelection(text, 1, null)).toBeNull();
    expect(syntaxSelection(text, 0, 1)).toBeNull();
    expect(syntaxSelection(text, 1, 0)).toBeNull();
  });
});
