import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelField } from '@xtea/model';
import {
  parseTypedOperatorTree,
  transformGeneratedOperatorRead,
  transformTypedOperatorSql,
} from './application-operator-typed-sql';
import {
  operatorRefusalKind,
  operatorSqlTokens,
  operatorStatementRefusal,
  type SqlNode,
  type StatementRefusalProof,
} from './application-operator-input';
import {
  compileDefinitionOperatorWrite,
  parseOperatorWrite,
} from './application-operator-write-sql';
import { isTerminalHostError } from './errors';

const document = newDocument('runtime', 'TypedRefusals', 'TypedRefusals');
const table = newTable('T', 'T');
table.attributes.UpdateCounter = '*NONE';
table.fields = (
  Object.entries({
    ID: 'INTEGER',
    N: 'DECIMAL',
    S: 'VARCHAR',
    L: 'LONGVARCHAR',
    CLOBVAL: 'CLOB',
    K: 'VARBINARY',
    H: 'BOOLEAN',
    B: 'BLOB',
  }) as [string, ModelField['type']][]
).map(([id, type]) => ({ ...newField(id, id), type }));
document.tables = [table];
const tables = new Map([['T', table]]);

function compileAdmittedRead(sql: string, tree: ReturnType<typeof parseTypedOperatorTree>) {
  return transformTypedOperatorSql(document, sql, tables, false, undefined, {
    admitted: { tree, tokens: operatorSqlTokens(sql) },
  });
}

function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error('Expected a refusal, not a result/count');
}

const readCases: [
  sql: string,
  marker: string,
  kind: StatementRefusalProof['kind'],
  reason: string,
  legacy?: 'd16' | 'ordinary',
][] = [
  [
    '  SELECT ROW_NUMBER() OVER (ORDER BY ID) FROM T',
    'OVER',
    'source-illegal',
    'derby-window-form',
  ],
  ['SELECT ABS(N) OVER FROM T', 'OVER', 'undecided', 'window-or-alias'],
  ['SELECT Z FROM (SELECT ID FROM T ) OVER (Z)', 'OVER', 'undecided', 'window-or-alias'],
  ['SELECT ID FROM T -- ROW_NUMBER() OVER (ORDER BY ID)', 'OVER', 'undecided', 'window-or-alias'],
  ['SELECT ROW_NUMBER() FROM T', 'ROW_NUMBER', 'source-illegal', 'derby-window-form'],
  ['SELECT "ROW_NUMBER"() FROM T', '"ROW_NUMBER"', 'undecided', 'window-or-function'],
  [
    'SELECT COUNT(DISTINCT S) OVER (PARTITION BY ID) FROM T',
    'COUNT',
    'source-illegal',
    'derby-window-form',
  ],
  ['SELECT SUM(DISTINCT S) FROM T', 'S) FROM', 'source-illegal', 'numeric-aggregate-type', 'd16'],
  ['SELECT AVG(DISTINCT S) FROM T', 'S) FROM', 'source-illegal', 'numeric-aggregate-type', 'd16'],
  ['SELECT TOTAL(DISTINCT S) FROM T', 'S) FROM', 'undecided', 'aggregate-binding', 'd16'],
  [
    "SELECT (SELECT ('a' || ' ') FROM T) AS V FROM T",
    '||',
    'legal-unsupported',
    'parenthesized-scalar-concat',
  ],
  ['SELECT (SELECT (1 || 2) FROM T) AS V FROM T', '||', 'undecided', 'scalar-concat-binding'],
  [
    'SELECT ID FROM T WHERE (SELECT * FROM (SELECT ID FROM T) Q)=N',
    'SELECT *',
    'source-illegal',
    'subquery-wildcard',
  ],
  [
    'SELECT ID FROM T WHERE (SELECT S,ID FROM T)=S',
    'SELECT S',
    'source-illegal',
    'subquery-column-count',
  ],
  [
    'SELECT ID FROM T WHERE S IN (SELECT S,ID FROM T)',
    'SELECT S',
    'source-illegal',
    'subquery-column-count',
  ],
  ['SELECT ID FROM T ORDER BY L', 'BY L', 'source-illegal', 'noncomparable-type', 'd16'],
  [
    "SELECT ID FROM T WHERE L LIKE 'x'",
    'L LIKE',
    'legal-unsupported',
    'long-character-like',
    'd16',
  ],
  [
    "SELECT ID FROM T WHERE CLOBVAL LIKE 'a%'",
    'CLOBVAL',
    'legal-unsupported',
    'long-character-like',
    'd16',
  ],
  [
    "SELECT ID FROM T WHERE CLOBVAL NOT LIKE 'a%'",
    'CLOBVAL',
    'legal-unsupported',
    'long-character-like',
    'd16',
  ],
  [
    'SELECT ID FROM T WHERE S LIKE CLOBVAL',
    'CLOBVAL',
    'legal-unsupported',
    'long-character-like',
    'd16',
  ],
  [
    "SELECT ID FROM T WHERE CLOBVAL='abc'",
    'CLOBVAL',
    'source-illegal',
    'noncomparable-type',
    'd16',
  ],
  [
    'SELECT ID FROM T WHERE CLOBVAL LIKE MISSING',
    'CLOBVAL',
    'undecided',
    'like-operand-binding',
    'd16',
  ],
  ['SELECT DISTINCT B FROM T', 'B', 'source-illegal', 'noncomparable-type', 'd16'],
  ['SELECT ID FROM T ORDER BY K', 'K', 'd16', 'plain-byte-policy', 'd16'],
  ["SELECT ID FROM T WHERE K LIKE X'01'", 'K LIKE', 'source-illegal', 'byte-predicate-type', 'd16'],
  ['SELECT ID FROM T WHERE K=1', '1', 'source-illegal', 'mixed-byte-comparison'],
  ['SELECT ID FROM T WHERE K < 1', 'K <', 'source-illegal', 'mixed-byte-comparison', 'd16'],
  ['SELECT ID FROM T WHERE 1 < K', 'K', 'source-illegal', 'mixed-byte-comparison', 'd16'],
  ['SELECT ID FROM T WHERE K < MISSING', 'K <', 'undecided', 'mixed-byte-binding', 'd16'],
  ["SELECT ID FROM T WHERE K < X'02'", 'K <', 'd16', 'plain-byte-policy', 'd16'],
  ['SELECT ID FROM T WHERE K IN (1,1)', 'IN', 'undecided', 'mixed-byte-binding'],
  ["SELECT K || X'20' FROM T", 'K ||', 'd16', 'computed-binary', 'd16'],
  ['SELECT ID FROM T ORDER BY MISSING', 'MISSING', 'undecided', 'unresolved-binding'],
  ['SELECT ID FROM T ORDER BY 2', '2', 'source-illegal', 'order-column-position'],
  ['SELECT ID FROM T ORDER BY 2.0', 'ORDER BY', 'undecided', 'order-column-position'],
  ['SELECT ID FROM T ORDER BY 2147483648', 'ORDER BY', 'undecided', 'order-column-position'],
  ['SELECT * FROM T FETCH FIRST 1 ROW ONLY', 'FIRST', 'undecided', 'sqlite-parser-grammar'],
  [
    'SELECT CAST(N AS REAL) FROM T',
    'CAST',
    'legal-unsupported',
    'decimal-numeric-cast',
    'ordinary',
  ],
  ['SELECT CAST(N AS DATE) FROM T', 'CAST', 'source-illegal', 'decimal-cast-type', 'ordinary'],
  [
    'SELECT A.ID FROM T A JOIN (SELECT ID FROM T) Q USING(S)',
    'S)',
    'undecided',
    'using-column-binding',
  ],
  [
    'SELECT * FROM (SELECT S,S FROM T) Q UNION SELECT S,S FROM T',
    '*',
    'undecided',
    'deduplication-wildcard-binding',
  ],
  ['SELECT * FROM (SELECT S,S FROM T) Q GROUP BY 1', '1', 'undecided', 'group-projection-binding'],
  [
    'SELECT * FROM (SELECT S FROM T) Q ORDER BY 1',
    '1',
    'legal-unsupported',
    'order-wildcard-position',
  ],
  ['SELECT S FROM T UNION DISTINCT SELECT S FROM T', 'UNION', 'd16', 'character-set-policy', 'd16'],
  [
    'SELECT S FROM T UNION DISTINCT SELECT ID FROM T',
    'UNION',
    'source-illegal',
    'compound-column-types',
  ],
  [
    'SELECT S FROM T UNION DISTINCT SELECT CAST(S AS DATE) FROM T',
    'UNION',
    'undecided',
    'character-set-binding',
  ],
  ['SELECT S FROM T UNION SELECT ID FROM T', 'UNION', 'source-illegal', 'compound-column-types'],
  [
    'SELECT S,ID FROM T UNION DISTINCT SELECT S,ID FROM T',
    'UNION',
    'd16',
    'character-set-policy',
    'd16',
  ],
  [
    'SELECT S,ID FROM T UNION DISTINCT SELECT S,N FROM T',
    'UNION',
    'd16',
    'character-set-policy',
    'd16',
  ],
  [
    'SELECT S,ID FROM T UNION DISTINCT SELECT S,S FROM T',
    'UNION',
    'source-illegal',
    'compound-column-types',
    'd16',
  ],
  [
    'SELECT S,ID FROM T UNION DISTINCT SELECT S,H FROM T',
    'UNION',
    'source-illegal',
    'compound-column-types',
    'd16',
  ],
  [
    'SELECT S,ID FROM T UNION DISTINCT SELECT S,ABS(ID) FROM T',
    'UNION',
    'undecided',
    'character-set-binding',
    'd16',
  ],
  [
    'SELECT * FROM (SELECT NULL AS V FROM T) Q UNION SELECT S FROM T',
    'UNION',
    'undecided',
    'union-projection-binding',
  ],
  [
    'SELECT S,S FROM T UNION ALL SELECT S,S FROM T ORDER BY 1',
    '1',
    'legal-unsupported',
    'compound-order-projection',
  ],
];

test.each(readCases)('execute origin for %s', (sql, marker, kind, reason, legacy) => {
  const error = thrown(() => transformTypedOperatorSql(document, sql));
  expect(operatorStatementRefusal(error)).toEqual({
    kind,
    reason,
    source: 'raw-sql',
    offset: sql.indexOf(marker) + (marker === 'BY L' ? 3 : 0),
  });
  expect(isTerminalHostError(error)).toBe(legacy !== 'ordinary');
  expect(operatorRefusalKind(error)).toBe(legacy === 'd16' ? 'd16' : undefined);
  const copy = new Error(error.message, { cause: error });
  expect(operatorStatementRefusal(copy)).toBeUndefined();
  expect(isTerminalHostError(copy)).toBe(false);
});

test('saved normalization refusal retains its first reason/position after private parsing', () => {
  const sql = ' SELECT ROW_NUMBER() OVER (ORDER BY ID) FROM T';
  const tree = parseTypedOperatorTree(sql, undefined, undefined, []);
  const error = thrown(() => compileAdmittedRead(sql, tree));
  expect(error.message).toBe(thrown(() => transformTypedOperatorSql(document, sql)).message);
  expect(operatorStatementRefusal(error)).toEqual({
    kind: 'source-illegal',
    reason: 'derby-window-form',
    source: 'raw-sql',
    offset: sql.indexOf('OVER'),
  });
});

test.each([
  ["K || X'20'", 'd16', 'computed-binary'],
  ['CAST(K AS INTEGER)', 'source-illegal', 'binary-cast-type'],
  ["CAST(X'01' AS INTEGER)", 'source-illegal', 'binary-cast-type'],
  ['CAST(B AS INT)', 'source-illegal', 'binary-cast-type'],
  ['CAST(MISSING AS BLOB)', 'undecided', 'computed-binary-binding'],
  ['CAST(K AS BLOB)', 'undecided', 'computed-binary-binding'],
  ['K || S', 'undecided', 'computed-binary-binding'],
  ['K + 1', 'undecided', 'computed-binary-binding'],
])('computed-byte origin at both scan and typed sites: %s', (expr, kind, reason) => {
  const sql = `SELECT ${expr} FROM T`;
  const { ast } = parseTypedOperatorTree(sql);
  for (const error of [
    thrown(() => transformTypedOperatorSql(document, sql)),
    thrown(() =>
      transformTypedOperatorSql(document, sql, tables, false, { query: ast, clause: 'SET' }),
    ),
  ]) {
    expect(operatorStatementRefusal(error)).toEqual({
      kind,
      reason,
      source: 'raw-sql',
      offset: sql.indexOf(expr),
    });
    expect(isTerminalHostError(error)).toBe(true);
    expect(operatorRefusalKind(error)).toBe('d16');
    expect(error.message).toContain('computed binary の生成は許可されません（位置 8）。');
  }
});

test('a mixed ordering keeps the first byte refusal and its public text', () => {
  const run = (right: string) =>
    thrown(() => transformTypedOperatorSql(document, `SELECT ID FROM T WHERE K < ${right}`));
  const illegal = run('1');
  const legal = run("X'02'");
  expect(illegal.message).toBe(legal.message);
  expect(operatorRefusalKind(illegal)).toBe(operatorRefusalKind(legal));
});

test('a compatible but nonorderable set column also outranks byte policy', () => {
  const error = thrown(() =>
    transformTypedOperatorSql(document, 'SELECT K,B FROM T UNION DISTINCT SELECT K,B FROM T'),
  );
  expect(operatorRefusalKind(error)).toBe('d16');
  expect(operatorStatementRefusal(error)).toMatchObject({
    kind: 'source-illegal',
    reason: 'noncomparable-type',
  });
});

test('a compound type mismatch outranks byte policy without moving the legacy refusal', () => {
  const run = (left: string) =>
    thrown(() =>
      transformTypedOperatorSql(
        document,
        `SELECT S,${left} FROM T UNION DISTINCT SELECT S,K FROM T`,
      ),
    );
  const illegal = run('ID');
  const legal = run('K ');
  expect(illegal.message).toBe(legal.message);
  expect(operatorRefusalKind(illegal)).toBe('d16');
  expect(operatorRefusalKind(legal)).toBe('d16');
  expect(operatorStatementRefusal(illegal)).toMatchObject({
    kind: 'source-illegal',
    reason: 'compound-column-types',
  });
  expect(operatorStatementRefusal(legal)).toMatchObject({
    kind: 'd16',
    reason: 'plain-byte-policy',
  });
});

// These shape checks are defensive contracts for the prepared AST. Break
// the relevant parser invariant without forging an Error or its provenance.
test.each([
  ['SELECT S FROM T', 'projection-query-map', 'SELECT', (tree) => tree.labels!.pop()],
  ['SELECT S FROM T', 'projection-column-map', 'SELECT', (tree) => tree.labels![0]!.parts.pop()],
  [
    'SELECT A.ID FROM T A JOIN T B USING(S)',
    'using-column-map',
    'S)',
    (tree) => {
      tree.ast.from[1].using[0].value = 'L';
    },
  ],
  [
    "SELECT ID FROM T WHERE S IN ('a')",
    'character-in-ast-shape',
    'IN',
    (tree) => {
      tree.ast.where.right = tree.ast.where.right.value[0];
    },
  ],
  [
    "SELECT ID FROM T WHERE S BETWEEN 'a' AND 'b'",
    'character-between-ast-shape',
    'BETWEEN',
    (tree) => {
      tree.ast.where.right.value.push(tree.ast.where.right.value[1]);
    },
  ],
] satisfies [string, string, string, (tree: ReturnType<typeof parseTypedOperatorTree>) => void][])(
  'typed mapping alarm %s · %s',
  (sql, reason, marker, change) => {
    const tree = parseTypedOperatorTree(sql);
    change(tree);
    const error = thrown(() => compileAdmittedRead(sql, tree));
    expect(operatorStatementRefusal(error)).toEqual({
      kind: 'undecided',
      reason,
      source: 'raw-sql',
      offset: sql.indexOf(marker),
    });
    expect(isTerminalHostError(error)).toBe(true);
    expect(operatorRefusalKind(error)).toBeUndefined();
  },
);

test('SQL fragment positions rebase marked refusals without changing their public provenance', () => {
  const prefix = 'SELECT 1 FROM T WHERE (';
  const text = " K || X'20' IS NULL";
  const error = thrown(() =>
    transformTypedOperatorSql(document, prefix + text + ')', tables, false, undefined, {
      input: { kind: 'where', text, statementOffset: prefix.length },
    }),
  );
  expect(error.message).toContain('位置 2）');
  expect(operatorRefusalKind(error)).toBe('d16');
  expect(isTerminalHostError(error)).toBe(true);
  expect(operatorStatementRefusal(error)).toEqual({
    kind: 'd16',
    reason: 'computed-binary',
    source: 'raw-sql',
    offset: 1,
  });
});

test('generated SQL is annotated at compilation, not taken for verified replay or brandable text', () => {
  const sql = 'SELECT ID FROM T ORDER BY L';
  const generated = thrown(() => transformGeneratedOperatorRead(sql, tables));
  const raw = thrown(() => transformTypedOperatorSql(document, String(sql)));
  expect(generated.message).toBe(raw.message);
  expect(operatorStatementRefusal(generated)).toEqual({
    ...operatorStatementRefusal(raw),
    source: 'generated-sql',
  });
});

const writeCases: [string, string, StatementRefusalProof['kind'], string, boolean?][] = [
  [
    '  UPDATE T SET N=CAST(N AS REAL) WHERE ID=1',
    'CAST',
    'legal-unsupported',
    'decimal-numeric-cast',
  ],
  ['UPDATE T SET S=(SELECT S FROM T WHERE ID=1)', '(', 'legal-unsupported', 'write-subquery', true],
  ['INSERT INTO T (ID) SELECT ID FROM T', 'INSERT', 'legal-unsupported', 'insert-query'],
  ['INSERT INTO T (ID,ID) VALUES (2,3)', 'INSERT', 'source-illegal', 'insert-duplicate-column'],
  ["UPDATE T SET S='x', S='y'", 'UPDATE', 'source-illegal', 'update-duplicate-column'],
  ['UPDATE T SET S=UPPER(S)', 'UPPER', 'undecided', 'write-expression-binding'],
  ["INSERT INTO T (ID,K) VALUES (1,X'01')", "X'01'", 'undecided', 'write-values-expression'],
];

test.each(writeCases)('write origin for %s', (sql, marker, kind, reason, terminal) => {
  const operation = sql.trimStart().split(' ')[0]!.toLowerCase();
  const error = thrown(() => {
    const ast = parseOperatorWrite(sql, operation);
    return compileDefinitionOperatorWrite(document, sql, operation, ast, operatorSqlTokens(sql));
  });
  expect(operatorStatementRefusal(error)).toEqual({
    kind,
    reason,
    source: 'raw-sql',
    offset: sql.indexOf(marker),
  });
  expect(isTerminalHostError(error)).toBe(terminal ?? false);
  expect(operatorRefusalKind(error)).toBeUndefined();
});

test('installed INSERT arity and parser ambiguity are separate', () => {
  const text = 'INSERT INTO T (ID) VALUES (1)';
  const ast: SqlNode = parseOperatorWrite(text, 'insert');
  // Explicit arity is usually refused in the PEG itself; simulate the
  // already-parsed tuple/layout mismatch without a connection.
  ast.values.values[0].value.push({ type: 'number', value: '2' });
  const arity = thrown(() =>
    compileDefinitionOperatorWrite(document, text, 'insert', ast, operatorSqlTokens(text)),
  );
  expect(operatorStatementRefusal(arity)).toEqual({
    kind: 'source-illegal',
    reason: 'insert-value-count',
    source: 'raw-sql',
    offset: text.indexOf('1'),
  });
  const mismatch = thrown(() => parseOperatorWrite('  DELETE FROM T', 'update'));
  expect(operatorStatementRefusal(mismatch)).toEqual({
    kind: 'undecided',
    reason: 'jdbc-dispatch-not-checked',
    source: 'raw-sql',
    offset: 2,
  });
  const parser = thrown(() => parseOperatorWrite('  UPDATE T SET )', 'update'));
  expect(operatorStatementRefusal(parser)).toEqual({
    kind: 'undecided',
    reason: 'sqlite-parser-grammar',
    source: 'raw-sql',
    offset: 15,
  });
});
