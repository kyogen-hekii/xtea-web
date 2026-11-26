import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';
import { expect, test } from 'vitest';
import { transformSync } from 'esbuild';
import { parse } from 'acorn';
import { sqliteMemoryUri, sqlitePath, sqlitePathSource } from './sqlite-path';

const require = createRequire(import.meta.url);
for (const path of [
  '',
  ':memory:',
  'relative.sqlite3',
  resolve('日本語 % #', 'data.sqlite3'),
  '\\\\?\\C:\\already\\data.sqlite3',
]) {
  test(`host and embedded SQLite adapters agree for ${JSON.stringify(path)}`, () => {
    const embedded = new Function('require', `${sqlitePathSource()} return sqlitePath;`)(
      require,
    ) as typeof sqlitePath;
    const expected = path;
    expect(sqlitePath(path)).toBe(expected);
    expect(embedded(path)).toBe(expected);
    expect(sqlitePath(sqlitePath(path))).toBe(expected);
  });
}

function adapter(platform: string) {
  return new Function('require', 'process', `${sqlitePathSource()} return sqlitePath;`)(
    (name: string) => {
      expect(name).toBe('node:path');
      return win32;
    },
    { platform },
  ) as typeof sqlitePath;
}

test('named in-memory URIs are shared-cache memory databases and refuse unsafe names', () => {
  expect(sqliteMemoryUri('xtea-workspace-1')).toBe(
    'file:xtea-workspace-1?mode=memory&cache=shared',
  );
  for (const name of ['', "a'b", 'a/b', 'a?mode=rwc', 'C:\\data', 'x'.repeat(129)])
    expect(() => sqliteMemoryUri(name)).toThrow('SQLite in-memory database name is invalid.');
});

test('unambiguous ordinary short Windows paths keep their exact spelling without extension', () => {
  const embedded = adapter('win32');
  for (const path of [
    'C:\\data\\db.sqlite3',
    'C:\\folder.with.internal.dots\\db.sqlite3',
    'relative.sqlite3',
    '\\\\server\\share\\日本語.sqlite3',
    '',
    ':memory:',
  ])
    expect(embedded(path)).toBe(path);
});

test.each([251, 252, 253])(
  'Windows suffix-aware boundary for a %i-character absolute filename',
  (length) => {
    const embedded = adapter('win32');
    const path = 'C:\\' + 'p'.repeat(length - 14) + '\\db.sqlite3';
    expect(path).toHaveLength(length);
    expect(embedded(path)).toBe(length + 8 < 260 ? path : win32.toNamespacedPath(path));
  },
);

test('only long unambiguous Windows drive and UNC paths become extended and idempotent', () => {
  const embedded = adapter('win32');
  for (const path of [
    'C:\\' + 'deep\\'.repeat(60) + 'data.sqlite3',
    '\\\\server\\share\\' + 'deep\\'.repeat(60) + 'data.sqlite3',
  ]) {
    expect(embedded(path)).toBe(win32.toNamespacedPath(win32.resolve(path)));
    expect(embedded(embedded(path))).toBe(embedded(path));
  }
});

test.each(['data.', 'data ', 'data. ', 'db.sqlite3.'])(
  'all ordinary and extended Windows paths with ambiguous component %s are refused',
  (component) => {
    const embedded = adapter('win32');
    for (const path of [
      'C:\\' + component + '\\db.sqlite3',
      'C:\\' + 'deep\\'.repeat(60) + component + '\\db.sqlite3',
      '\\\\?\\C:\\' + component + '\\db.sqlite3',
      '\\\\?\\UNC\\server\\share\\' + component + '\\db.sqlite3',
    ]) {
      expect(() => embedded(path)).toThrow(/trailing dot or space/);
      expect(() => embedded(path)).toThrow(JSON.stringify(component));
      expect(() => embedded(path)).toThrow(/Windows file APIs and SQLite.*inconsistently/);
    }
  },
);

test('unambiguous explicit extended Windows input passes through unchanged', () => {
  const embedded = adapter('win32');
  for (const path of [
    '\\\\?\\C:\\data\\db.sqlite3',
    '\\\\?\\UNC\\server\\share\\data\\db.sqlite3',
    '\\\\?\\C:\\' + 'deep\\'.repeat(60) + 'data\\db.sqlite3',
  ])
    expect(embedded(path)).toBe(path);
});

test('Windows inspection resolves dot/dot-dot navigation before checking components', () => {
  const embedded = adapter('win32');
  for (const path of ['C:\\data\\.\\db.sqlite3', 'C:\\discarded.\\..\\data\\db.sqlite3'])
    expect(embedded(path)).toBe(path);
});

test.each(['linux', 'darwin'])(
  'non-Windows %s behavior stays unchanged even for long or ambiguous-looking paths',
  (platform) => {
    const embedded = adapter(platform);
    for (const path of [
      '/data./' + 'deep/'.repeat(60) + 'db.sqlite3 ',
      'relative.sqlite3',
      '',
      ':memory:',
      '\\\\?\\C:\\data.\\db.sqlite3',
    ])
      expect(embedded(path)).toBe(path);
  },
);

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? files(path)
      : /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path)
        ? [path]
        : [];
  });
}

test('storage/server filesystem SQLite opens, online-backup destinations and VACUUM destinations use the shared adapter, including embedded children', () => {
  const violations: string[] = [];
  const counts = { opens: 0, backups: 0, vacuums: 0 };
  function inspect(file: string, text: string, embedded = false) {
    type Node = { type: string; start: number; end: number; [key: string]: unknown };
    const syntax = (value: unknown): value is Node =>
      !!value && typeof value === 'object' && 'type' in value && 'start' in value && 'end' in value;
    const code = embedded
      ? text
      : transformSync(text, {
          loader: file.endsWith('.tsx') ? 'tsx' : 'ts',
          treeShaking: false,
        }).code;
    let source;
    try {
      source = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch (error) {
      throw new Error(
        `Cannot audit ${file}${embedded ? ' (embedded)' : ''}: ${code.slice(0, 500)}`,
        { cause: error },
      );
    }
    const constructors = new Set(['DatabaseSync', 'SQLite']);
    const backups = new Set(['backup']);
    function walk(node: unknown, action: (node: Node) => void) {
      if (!syntax(node)) return;
      action(node);
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) child.forEach((item) => walk(item, action));
        else walk(child, action);
      }
    }
    walk(source, (node) => {
      if (node.type === 'ImportSpecifier' && syntax(node.imported) && syntax(node.local)) {
        if (node.imported.name === 'DatabaseSync') constructors.add(String(node.local.name));
        if (node.imported.name === 'backup') backups.add(String(node.local.name));
      }
      if (
        node.type === 'VariableDeclarator' &&
        syntax(node.id) &&
        node.id.type === 'ObjectPattern' &&
        Array.isArray(node.id.properties)
      ) {
        for (const property of node.id.properties) {
          if (!syntax(property) || !syntax(property.key) || !syntax(property.value)) continue;
          if (property.key.name === 'DatabaseSync') constructors.add(String(property.value.name));
          if (property.key.name === 'backup') backups.add(String(property.value.name));
        }
      }
    });
    const name = (node: unknown) => (syntax(node) ? code.slice(node.start, node.end) : '');
    const member = (node: unknown, property: string): node is Node =>
      syntax(node) &&
      node.type === 'MemberExpression' &&
      syntax(node.property) &&
      node.property.name === property;
    const adapted = (node: unknown) =>
      syntax(node) &&
      node.type === 'CallExpression' &&
      (name(node.callee) === 'sqlitePath' ||
        name(node.callee) === 'sqliteMemoryUri' ||
        (file.endsWith('sql-console-process.ts') && name(node.callee) === 'pathForSQLite'));
    const report = (node: Node) =>
      violations.push(`${file}${embedded ? ' (embedded)' : ''}: ${name(node).slice(0, 180)}`);
    walk(source, (node) => {
      if (
        node.type === 'NewExpression' &&
        (constructors.has(name(node.callee)) || member(node.callee, 'DatabaseSync'))
      ) {
        counts.opens++;
        const path = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
        const memory =
          syntax(path) &&
          path.type === 'Literal' &&
          (path.value === ':memory:' || path.value === '');
        if (!memory && !adapted(path)) report(node);
      }
      if (node.type === 'CallExpression' && Array.isArray(node.arguments)) {
        if (backups.has(name(node.callee)) || member(node.callee, 'backup')) {
          counts.backups++;
          if (!adapted(node.arguments[1])) report(node);
        }
        if (
          member(node.callee, 'run') &&
          syntax(node.callee.object) &&
          node.callee.object.type === 'CallExpression' &&
          Array.isArray(node.callee.object.arguments)
        ) {
          const sql = node.callee.object.arguments[0];
          if (syntax(sql) && sql.type === 'Literal' && /^VACUUM INTO\b/i.test(String(sql.value))) {
            counts.vacuums++;
            if (!adapted(node.arguments[0])) report(node);
          }
        }
      }
      if (!embedded && node.type === 'TemplateLiteral' && Array.isArray(node.quasis)) {
        const program = node.quasis
          .map((part) => (syntax(part) ? String((part.value as { cooked: string }).cooked) : ''))
          .join('__auditInterpolation__');
        if (/\bnew\s+(?:DatabaseSync|SQLite)\s*\(|\bbackup\s*\(/.test(program))
          inspect(file, program, true);
      }
    });
  }
  inspect(
    'probe.ts',
    `import { DatabaseSync as Other, backup as online } from 'node:sqlite';
    new Other(raw); online(db, raw); db.prepare('VACUUM INTO ?').run(raw);
    const child = \`new DatabaseSync(raw); backup(db, raw);\`;`,
  );
  expect(violations).toHaveLength(5);
  violations.length = 0;
  inspect(
    'probe.ts',
    `new DatabaseSync(':memory:'); new SQLite(sqlitePath(file));
    backup(db, sqlitePath(file)); db.prepare('VACUUM INTO ?').run(sqlitePath(file));`,
  );
  expect(violations).toEqual([]);
  // A shared-cache memory URI goes through the shared helper; a raw spelling does not.
  inspect('probe.ts', `new DatabaseSync(sqliteMemoryUri(name)); new DatabaseSync(uri);`);
  expect(violations).toHaveLength(1);
  violations.length = 0;
  counts.opens = counts.backups = counts.vacuums = 0;
  for (const file of [
    ...files(resolve('packages/storage/src')),
    ...files(resolve('apps/server/src')),
  ])
    inspect(file, readFileSync(file, 'utf8'));
  expect(violations).toEqual([]);
  // A missing scan/root must not silently turn this audit into a passing no-op.
  expect(counts.opens).toBeGreaterThan(40);
  expect(counts.backups).toBe(7);
  expect(counts.vacuums).toBe(1);
});
