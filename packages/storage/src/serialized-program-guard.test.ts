import { expect, test } from 'vitest';
import { parse } from 'acorn';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { operatorReadSource, oneShotOperatorSource } from './application-operator-child';
import { consoleStatement } from './sql-console-statement';
import { consoleProcessSource } from './sql-console-process';
import {
  createInputNumericText,
  createInputFieldAdapters,
  createJavaNumericInput,
  javaDoubleString,
  unpadChar,
  isLongTransfer,
  sqlTokensSource,
  sqlConnectionRegister,
} from '@xtea/model';
import { sqlitePathSource } from './sqlite-path';

type Ast = {
  type: string;
  name?: string;
  kind?: string;
  computed?: boolean;
  [key: string]: unknown;
};
type Scope = { parent?: Scope; names: Set<string>; functionScope: boolean };
const node = (value: unknown): value is Ast =>
  !!value && typeof value === 'object' && typeof (value as Ast).type === 'string';
// Deliberate host capabilities, never an import-name/suffix wildcard. Child
// preludes must declare all other names themselves, including their helpers.
const globals = new Set(
  'Object Function Array Boolean Number String BigInt Symbol Math JSON Date RegExp Error TypeError RangeError SyntaxError AggregateError Set Map WeakSet WeakMap DataView ArrayBuffer Uint8Array Buffer TextDecoder TextEncoder Reflect Intl Int32Array SharedArrayBuffer Atomics setTimeout clearTimeout Infinity NaN undefined globalThis parseInt parseFloat isNaN isFinite require process console operatorInput __name'.split(
    ' ',
  ),
);
function freeIdentifiers(source: string) {
  const root: Scope = { names: new Set(), functionScope: true },
    refs: { name: string; scope: Scope }[] = [];
  const child = (parent: Scope, functionScope = false): Scope => ({
    parent,
    names: new Set(),
    functionScope,
  });
  const pattern = (value: Ast, scope: Scope) => {
    if (value.type === 'Identifier') scope.names.add(value.name!);
    else if (value.type === 'AssignmentPattern') {
      pattern(value.left as Ast, scope);
      visit(value.right as Ast, scope);
    } else if (value.type === 'RestElement') pattern(value.argument as Ast, scope);
    else if (value.type === 'ObjectPattern')
      for (const prop of value.properties as Ast[]) {
        if (prop.type === 'RestElement') pattern(prop.argument as Ast, scope);
        else {
          if (prop.computed) visit(prop.key as Ast, scope);
          pattern(prop.value as Ast, scope);
        }
      }
    else if (value.type === 'ArrayPattern')
      for (const element of value.elements as (Ast | null)[]) if (element) pattern(element, scope);
  };
  const visit = (value: Ast, scope: Scope): void => {
    if (value.type === 'Identifier') {
      refs.push({ name: value.name!, scope });
      return;
    }
    if (
      ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(value.type)
    ) {
      if (value.type === 'FunctionDeclaration' && node(value.id)) scope.names.add(value.id.name!);
      // Defaults cannot see var declarations in the function body. Arrows
      // inherit arguments rather than defining an implicit binding themselves.
      const parameters = child(scope);
      if (value.type !== 'ArrowFunctionExpression') parameters.names.add('arguments');
      if (node(value.id)) parameters.names.add(value.id.name!);
      for (const param of value.params as Ast[]) pattern(param, parameters);
      visit(value.body as Ast, child(parameters, true));
      return;
    }
    if (value.type === 'BlockStatement') {
      const inner = child(scope);
      for (const entry of value.body as Ast[]) visit(entry, inner);
      return;
    }
    if (value.type === 'VariableDeclaration') {
      let target = scope;
      if (value.kind === 'var') while (!target.functionScope) target = target.parent!;
      for (const declaration of value.declarations as Ast[]) {
        pattern(declaration.id as Ast, target);
        if (node(declaration.init)) visit(declaration.init, scope);
      }
      return;
    }
    if (value.type === 'CatchClause') {
      const inner = child(scope);
      if (node(value.param)) pattern(value.param, inner);
      visit(value.body as Ast, inner);
      return;
    }
    if (['ForStatement', 'ForOfStatement', 'ForInStatement'].includes(value.type)) {
      const inner = child(scope);
      for (const entry of Object.values(value)) {
        if (node(entry)) visit(entry, inner);
      }
      return;
    }
    if (value.type === 'SwitchStatement') {
      visit(value.discriminant as Ast, scope);
      const inner = child(scope);
      for (const entry of value.cases as Ast[]) visit(entry, inner);
      return;
    }
    if (value.type === 'ClassDeclaration' || value.type === 'ClassExpression') {
      if (value.type === 'ClassDeclaration' && node(value.id)) scope.names.add(value.id.name!);
      const inner = child(scope);
      if (node(value.id)) inner.names.add(value.id.name!);
      if (node(value.superClass)) visit(value.superClass, inner);
      visit(value.body as Ast, inner);
      return;
    }
    if (value.type === 'MemberExpression') {
      visit(value.object as Ast, scope);
      if (value.computed) visit(value.property as Ast, scope);
      return;
    }
    if (
      value.type === 'Property' ||
      value.type === 'MethodDefinition' ||
      value.type === 'PropertyDefinition'
    ) {
      if (value.computed) visit(value.key as Ast, scope);
      if (node(value.value)) visit(value.value, scope);
      return;
    }
    if (value.type === 'LabeledStatement') {
      visit(value.body as Ast, scope);
      return;
    }
    if (value.type === 'BreakStatement' || value.type === 'ContinueStatement') return;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'start' || key === 'end') continue;
      if (node(entry)) visit(entry, scope);
      else if (Array.isArray(entry)) for (const item of entry) if (node(item)) visit(item, scope);
    }
  };
  visit(parse(source, { ecmaVersion: 'latest', sourceType: 'script' }) as unknown as Ast, root);
  return [
    ...new Set(
      refs
        .filter((ref) => {
          let scope: Scope | undefined = ref.scope;
          while (scope) {
            if (scope.names.has(ref.name)) return false;
            scope = scope.parent;
          }
          return !globals.has(ref.name);
        })
        .map((ref) => ref.name),
    ),
  ].sort();
}

test('guard distinguishes lexical scopes, default captures, shorthand and renamed module bindings', () => {
  expect(freeIdentifiers('const constants={}; function closed(){return constants;}')).toEqual([]);
  expect(
    freeIdentifiers(
      'function local(){const constants={};} function leaked(){return constants$2.SQLITE_SELECT;}',
    ),
  ).toEqual(['constants$2']);
  expect(
    freeIdentifiers('function f(){for(let outside=0;outside<1;outside++){}return outside;}'),
  ).toEqual(['outside']);
  expect(freeIdentifiers('function f(x=outer){var outer=1;return x;}')).toEqual(['outer']);
  expect(freeIdentifiers('const f=()=>arguments[0];')).toEqual(['arguments']);
  expect(freeIdentifiers('class X{method(){return X;}} const x=new X();')).toEqual([]);
  expect(freeIdentifiers('function f({x=moduleValue}={}){return {x,other};}')).toEqual([
    'moduleValue',
    'other',
  ]);
});
test('every SQL child and closed console/path boundary has no undeclared module capture', () => {
  for (const source of [
    operatorReadSource,
    oneShotOperatorSource,
    consoleProcessSource(),
    sqlTokensSource(),
    `(${consoleStatement.toString()});`,
    sqlitePathSource(),
  ])
    expect(freeIdentifiers(source)).toEqual([]);
  for (const fn of [
    createInputNumericText,
    createInputFieldAdapters,
    createJavaNumericInput,
    javaDoubleString,
    unpadChar,
    isLongTransfer,
    sqlConnectionRegister,
  ])
    expect(freeIdentifiers('(' + fn.toString() + ');')).toEqual([]);
});

test('tsx keepNames cannot introduce an uninitialized helper into the guest numeric factory', () => {
  const module = pathToFileURL(resolve('packages/model/src/numeric-text.ts')).href;
  const child = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `import {createInputNumericText} from ${JSON.stringify(module)}; const factory=(0,eval)('('+createInputNumericText.toString()+')');console.log(factory({getStringNumber:value=>String(value)})('12',2));`,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  expect(child.status, child.stderr).toBe(0);
  expect(child.stdout.trim()).toBe('12.00');
});

test('bundler-renamed SQL programs remain closed (regression: constants$2 and transitive imports)', async () => {
  const require = createRequire(import.meta.url),
    esbuild = require('esbuild') as typeof import('esbuild');
  mkdirSync(resolve('.scratch'), { recursive: true });
  const directory = mkdtempSync(resolve('.scratch/serialized-'));
  try {
    const file = join(directory, 'renamed.mjs');
    const result = await esbuild.build({
      stdin: {
        contents:
          "export {operatorReadSource,oneShotOperatorSource} from './packages/storage/src/application-operator-child';",
        resolveDir: process.cwd(),
        sourcefile: 'serialized-entry.ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      alias: { '@xtea/model': resolve('packages/model/src/index.ts') },
      minifyIdentifiers: true,
      write: false,
    });
    writeFileSync(file, result.outputFiles![0]!.text);
    const bundled = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
      operatorReadSource: string;
      oneShotOperatorSource: string;
    };
    for (const source of [bundled.operatorReadSource, bundled.oneShotOperatorSource])
      expect(freeIdentifiers(source)).toEqual([]);
    // Execute the renamed program as well: native prepare runs the authorizer,
    // which is where the original packaged server raised ReferenceError.
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE T(V);INSERT INTO T VALUES(1)');
      const read = new Function('require', bundled.operatorReadSource + ';return operatorRead;')(
        require,
      ) as (input: unknown) => { rows: unknown[] };
      expect(
        read({
          snapshot: Buffer.from(
            (db as DatabaseSync & { serialize(): Uint8Array }).serialize(),
          ).toString('base64'),
          attachments: [],
          params: [],
          sql: 'SELECT V FROM T',
        }).rows,
      ).toEqual([{ V: '1' }]);
    } finally {
      db.close();
    }
    // Exact old pattern, bundled with renamed imports: the guard MUST reject it.
    const original = await esbuild.build({
      stdin: {
        contents:
          "import {constants} from 'node:sqlite';function sqlReadLeaseReadOnly(code){return code===constants.SQLITE_SELECT;}export const program='const constants=require(\"node:sqlite\").constants;const test=('+sqlReadLeaseReadOnly.toString()+');';",
        resolveDir: process.cwd(),
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      minifyIdentifiers: true,
      write: false,
    });
    const oldFile = join(directory, 'original.mjs');
    writeFileSync(oldFile, original.outputFiles![0]!.text);
    const old = (await import(/* @vite-ignore */ pathToFileURL(oldFile).href)) as {
      program: string;
    };
    expect(freeIdentifiers(old.program).length).toBeGreaterThan(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
