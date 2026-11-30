import { runInNewContext } from 'node:vm';
import { expect, test, vi } from 'vitest';
import { cooperativeScript } from './cooperative-script';

test('opt-in top-level loops yield without changing computed values, strict mode or line count', () => {
  const source = `// xtea:cooperative
'use strict';
var result = 0;
outer: for (let i=0; i<50000; i++) {
  if (i % 2) continue outer;
  result += i;
}
var strict = (function() {return this === undefined;})();`;
  const compiled = cooperativeScript(source);
  const yieldProgress = vi.fn();
  const context = { session: { yieldProgress }, result: 0, strict: false };
  runInNewContext(compiled, context);
  expect(context.result).toBe(624975000);
  expect(context.strict).toBe(true);
  expect(yieldProgress).toHaveBeenCalledTimes(3);
  expect(compiled.split('\n')).toHaveLength(source.split('\n').length);
});

test('never rewrites unmarked programs, functions, unbraced loops or invalid syntax', () => {
  for (const source of [
    'for(;;) { break; }',
    '// xtea:cooperative\nfunction worker(){while(true){break;}}',
    '// xtea:cooperative\nfor(;;) break;',
    '// xtea:cooperative\nfor (',
  ])
    expect(cooperativeScript(source)).toBe(source);
});
