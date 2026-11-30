import { expect, test } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
import { parse } from 'acorn';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Only definition, editor, import/export and scan surfaces may inspect these names.
const allow = new Set([
  'apps/web/src/ReferenceEditor.tsx',
  'apps/web/src/Modeler.tsx',
  'packages/model/src/native-definitions.ts',
  'packages/model/src/definition-scan.ts',
  'packages/legacy-import/src/application.ts',
  'packages/legacy-import/src/function-export.ts',
  'packages/legacy-import/src/native-export.ts',
  // M2-G3XML recognizes these names for import diagnostics only; D3 still keeps them inert.
  'packages/legacy-import/src/native-paths.ts',
  'packages/legacy-import/src/project-export.ts',
]);
const modelFile = 'packages/model/src/application.ts';
const names = /ActiveWhere|RangeKey/;
type Node = { type: string; start: number; end: number; [key: string]: unknown };
const syntax = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && 'type' in value && 'start' in value && 'end' in value;
function constant(node: unknown): string | undefined {
  if (!syntax(node)) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = constant(node.left),
      right = constant(node.right);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  return undefined;
}
function occurrences(file: string, text: string): string[] {
  // Strip TypeScript/JSX syntax without minification or dead-code elimination;
  // Acorn then finds identifiers, strings and constant-composed property keys.
  const code = transformSync(text, {
    loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
    treeShaking: false,
  }).code;
  const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const owners = tree.body.flatMap((statement) => {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : null;
    return declaration?.type === 'FunctionDeclaration' &&
      declaration.id?.name === 'tableCompatibilityTextProblems'
      ? [declaration]
      : [];
  });
  const owner = file === modelFile && owners.length === 1 ? owners[0] : undefined;
  const allowedLists: Node[][] = [];
  const found: { node: Node; location: string }[] = [];
  function visit(node: unknown) {
    if (!syntax(node)) return;
    // Only the two literal names in the save validator's single flatMap list
    // are allowed. The rest of application.ts, including co-located runtime
    // helpers and any additional read in the validator itself, is scanned.
    if (
      owner &&
      node.start >= owner.start &&
      node.end <= owner.end &&
      node.type === 'CallExpression' &&
      syntax(node.callee) &&
      node.callee.type === 'MemberExpression' &&
      node.callee.computed === false &&
      syntax(node.callee.property) &&
      node.callee.property.type === 'Identifier' &&
      node.callee.property.name === 'flatMap' &&
      syntax(node.callee.object) &&
      node.callee.object.type === 'ArrayExpression'
    ) {
      const elements = node.callee.object.elements;
      if (Array.isArray(elements) && elements.length === 2) {
        const [range, active] = elements;
        if (
          syntax(range) &&
          syntax(active) &&
          range.type === 'Literal' &&
          range.value === 'RangeKey' &&
          active.type === 'Literal' &&
          active.value === 'ActiveWhere'
        )
          allowedLists.push([range, active]);
      }
    }
    const value = node.type === 'Identifier' ? String(node.name) : constant(node);
    if (
      (value && names.test(value)) ||
      (node.type === 'Literal' && node.regex && names.test(String(node.raw)))
    )
      found.push({
        node,
        location: `${file}:${String((node.loc as { start: { line: number } }).start.line)}`,
      });
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  }
  visit(tree);
  const allowed = new Set(allowedLists.length === 1 ? allowedLists[0] : []);
  return found.filter(({ node }) => !allowed.has(node)).map(({ location }) => location);
}
function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const path = resolve(dir, item.name);
    if (item.isDirectory()) return productionFiles(path);
    return /\.(?:ts|tsx)$/.test(item.name) && !/\.(?:test|spec|d)\.(?:ts|tsx)$/.test(item.name)
      ? [path]
      : [];
  });
}

test('S08 runtime and storage never inspect dormant table attributes outside the explicit editing allowlist', () => {
  const dirs = [
    'apps/server/src',
    'apps/web/src',
    'packages/model/src',
    'packages/storage/src',
    'packages/legacy-import/src',
  ];
  const violations = dirs
    .flatMap((dir) => productionFiles(resolve(root, dir)))
    .flatMap((file) => {
      const path = relative(root, file).replaceAll('\\', '/');
      return allow.has(path) ? [] : occurrences(path, readFileSync(file, 'utf8'));
    });
  expect(violations).toEqual([]);
});

test('the boundary detector catches dot, bracket, destructuring and constant-composed attribute names', () => {
  for (const code of [
    'table.attributes.ActiveWhere',
    "table.attributes['RangeKey']",
    'const { ActiveWhere } = table.attributes',
    "table.attributes['Range' + 'Key']",
    "const key = 'ActiveWhere'; table.attributes[key]",
  ])
    expect(occurrences('probe.ts', code)).not.toEqual([]);
  expect(occurrences('probe.ts', 'table.attributes.FixedWhere; // RangeKey is metadata')).toEqual(
    [],
  );
});

test('RV-S08-1028-01: co-located runtime helpers remain scanned beside save validation', () => {
  const validator = `
    export function tableCompatibilityTextProblems(previous, next) {
      return ['RangeKey', 'ActiveWhere'].flatMap(key => next.tables.map(table => table.attributes[key]));
    }
  `;
  expect(allow.has(modelFile)).toBe(false);
  expect(occurrences(modelFile, validator)).toEqual([]);
  expect(occurrences('probe.ts', validator)).not.toEqual([]);
  for (const helper of [
    'export function primaryKey(table) { return table.attributes.RangeKey; }',
    "export function detailKeyMapping(table) { return table.attributes['ActiveWhere']; }",
    "export function sourceField(table) { return table.attributes['Range' + 'Key']; }",
  ]) {
    expect(occurrences(modelFile, validator + helper)).not.toEqual([]);
  }
  // A second read in the otherwise allowed function is not covered by the list exception.
  const extraRead = validator.replace(
    "return ['RangeKey', 'ActiveWhere']",
    "previous.attributes.ActiveWhere; return ['RangeKey', 'ActiveWhere']",
  );
  expect(occurrences(modelFile, extraRead)).not.toEqual([]);
  // Duplicate candidate lists fail closed instead of silently widening the allowance.
  const duplicateList = validator.replace(
    "return ['RangeKey', 'ActiveWhere']",
    "['RangeKey', 'ActiveWhere'].flatMap(key => key); return ['RangeKey', 'ActiveWhere']",
  );
  expect(occurrences(modelFile, duplicateList)).not.toEqual([]);
});
