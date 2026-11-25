import {
  operatorDefinitionTables,
  operatorParser as parser,
  operatorLimit,
  operatorRelationKey,
  operatorRefusal,
  operatorSqlTokens,
  operatorStatementRefusal,
  parseOperatorSql,
  withGuestOperatorSql,
  legalUnsupported,
  markOperatorStatementRefusal,
  sourceIllegal,
  undecided,
  type StatementLocation,
  type StatementRefusalProof,
  type SqlInput,
  type SqlNode as Node,
  type SqlToken,
} from './application-operator-input';
import { scanOperatorBinary } from './application-operator-binary-scan';
import { locateWriteExpressions } from './application-operator-write-locations';
import { constants, type DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import { assertGuestOperatorFunctions, bindQueryValue } from './application-sql';
import { assertRuntimeReadFields } from './application-reference-table';
import { credentialSqlColumns, withSqlPolicy } from './connection-sql-policy';
import {
  isLoweredDecimalRealCast,
  transformTypedOperatorSql,
  type DecimalRealAssignment,
} from './application-operator-typed-sql';
import { isTerminalHostError, terminalHostError } from './errors';

// SQLite extended result codes for ordinary business constraints. In
// particular bare 19, trigger abort and STRICT datatype faults aren't proof.
const businessConstraints = new Map([
  [275, 'check'],
  [787, 'foreign-key'],
  [1299, 'not-null'],
  [1555, 'primary-key'],
  [2067, 'unique'],
]);

/** Called only for the actual business RETURNING step; never preparation,
 * history/version DML, or savepoint settlement. Legacy handling is unchanged. */
export function* iterateOperatorWrite(
  statement: StatementSync,
  params: SQLInputValue[],
  location: StatementLocation,
) {
  try {
    yield* statement.iterate(...params);
  } catch (error) {
    if (isTerminalHostError(error)) throw error;
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'ERR_SQLITE_ERROR' &&
      'errcode' in error &&
      typeof error.errcode === 'number'
    ) {
      const reason = businessConstraints.get(error.errcode);
      if (reason)
        markOperatorStatementRefusal(error, { kind: 'business-constraint', reason }, location);
    }
    throw error;
  }
}

function writeRefusal(
  message: string,
  proof: StatementRefusalProof,
  offset: number,
  terminal = false,
): never {
  const error = new Error('TableOperator SQL: ' + message);
  throw markOperatorStatementRefusal(terminal ? terminalHostError(error) : error, proof, {
    source: 'raw-sql',
    offset,
  });
}

const name = operatorRelationKey;
export type OperatorDml = 'insert' | 'update' | 'delete';
export function isOperatorDml(operation: string): operation is OperatorDml {
  return operation === 'insert' || operation === 'update' || operation === 'delete';
}
/** Override retained SQLite constraint policies on the host-lowered DML, not
 * on guest text or the saved/replay plan. DELETE has no conflict modifier. */
export function abortOperatorWriteOnConflict(operation: OperatorDml, sql: string): string {
  if (operation === 'delete') return sql;
  const prefix = operation === 'insert' ? 'INSERT INTO ' : 'UPDATE ';
  if (!sql.startsWith(prefix))
    throw terminalHostError(new Error('TableOperator SQL: 更新文の競合処理を設定できません。'));
  const verb = operation.toUpperCase();
  return verb + ' OR ABORT' + sql.slice(verb.length);
}

/** Retained triggers can execute their own OR REPLACE/IGNORE or UPSERT
 * (notably under DELETE). They have no direct RETURNING proof. Refuse that
 * write program at preparation, while allowing non-writing trigger guards. */
export function withOperatorBusinessWrite<T>(db: DatabaseSync, run: () => T): T {
  let triggerWrite = false;
  try {
    return withSqlPolicy(
      db,
      (code, _table, _column, _schema, trigger) => {
        if (
          trigger !== null &&
          (code === constants.SQLITE_INSERT ||
            code === constants.SQLITE_UPDATE ||
            code === constants.SQLITE_DELETE)
        ) {
          triggerWrite = true;
          return constants.SQLITE_DENY;
        }
        return constants.SQLITE_OK;
      },
      run,
    );
  } catch (error) {
    if (!triggerWrite) throw error;
    throw terminalHostError(
      new Error('TableOperator SQL: トリガーによる更新対象外の変更は実行できません。', {
        cause: error,
      }),
    );
  }
}

/** DELETE cannot specify OR ABORT. Inspect only its prepared write graph,
 * and read row counts only if a reached program could hide a REPLACE delete
 * from total_changes(). Never run a trigger speculatively or alter its SQL. */
export function prepareRuntimeOperatorDelete(db: DatabaseSync, sql: string) {
  const targets = new Map<string, { schema: string; table: string; actions: Set<number> }>();
  const triggers = new Set<string>();
  const statement = withSqlPolicy(
    db,
    (code, table, _column, schema, trigger) => {
      if (
        table &&
        schema &&
        (code === constants.SQLITE_INSERT ||
          code === constants.SQLITE_UPDATE ||
          code === constants.SQLITE_DELETE)
      ) {
        // SQLite reports the direct DELETE first. Keep it in the row snapshot,
        // but exclude it from the set of possible indirect actions.
        const key = JSON.stringify([schema, table]);
        const target = targets.get(key) ?? { schema, table, actions: new Set<number>() };
        if (targets.size || trigger !== null) target.actions.add(code);
        targets.set(key, target);
        if (trigger) triggers.add(trigger);
      }
      return constants.SQLITE_OK;
    },
    () => db.prepare(sql),
  );
  const indirect = [...targets.values()].filter((target) => target.actions.size);
  const mayInsertOrUpdate = indirect.filter(
    ({ actions }) => actions.has(constants.SQLITE_INSERT) || actions.has(constants.SQLITE_UPDATE),
  );
  if (!mayInsertOrUpdate.length) return { statement };
  const mightReplace = (ddl: unknown) => {
    const words = operatorSqlTokens(String(ddl ?? ''))
      .map(({ text }) => text.toUpperCase())
      .filter((word) => !word.startsWith('--') && !word.startsWith('/*'));
    return words.some(
      (word, i) =>
        word === 'REPLACE' &&
        (words[i - 1] === 'OR' || words[i - 1] === 'CONFLICT' || words[i + 1] === 'INTO'),
    );
  };
  const tablePolicy = mayInsertOrUpdate.some(({ schema, table }) =>
    mightReplace(
      db
        .prepare(
          `SELECT sql FROM ${quote(schema)}.sqlite_schema WHERE name=? COLLATE NOCASE AND type='table'`,
        )
        .get(table)?.sql,
    ),
  );
  const triggerPolicy = [...triggers].some((trigger) =>
    ['main', 'temp'].some((schema) =>
      mightReplace(
        db
          .prepare(
            `SELECT sql FROM ${schema}.sqlite_schema WHERE name=? COLLATE NOCASE AND type='trigger'`,
          )
          .get(trigger)?.sql,
      ),
    ),
  );
  if (!tablePolicy && !triggerPolicy) return { statement };
  const sizes = [...targets.values()].map(({ schema, table, actions }, index) => {
    const relation = db.prepare(`PRAGMA ${quote(schema)}.table_list(${quote(table)})`).get();
    if (relation?.type !== 'table') return undefined;
    const count = db.prepare(`SELECT COUNT(*) AS n FROM ${quote(schema)}.${quote(table)}`);
    count.setReadBigInts(true);
    const before = count.get()!.n as bigint;
    return {
      actions,
      delta: (direct: bigint) => (count.get()!.n as bigint) - before + (index === 0 ? direct : 0n),
    };
  });
  return {
    statement,
    check(direct: bigint, changes: bigint) {
      const indirectChanges = changes - direct;
      // If no indirect DML ran, there was no REPLACE insert/update. When
      // there are effects, prove counted appends/deletes by cardinality, or
      // verify that update-only targets did not lose rows. Opaque/mixed
      // programs are not evidence that SQLite counted implicit deletes.
      if (indirectChanges === 0n && sizes.every((size) => !size || size.delta(direct) === 0n))
        return;
      if (
        sizes.every((size) => size !== undefined) &&
        sizes.every(({ actions }) => actions.size <= 1)
      ) {
        let expected = 0n;
        let updated = false;
        let inserted = false;
        let proved = true;
        for (const { actions, delta } of sizes) {
          const growth = delta(direct);
          if (actions.has(constants.SQLITE_INSERT)) {
            inserted = true;
            expected += growth;
            proved &&= growth >= 0n;
          } else if (actions.has(constants.SQLITE_DELETE)) {
            expected -= growth;
            proved &&= growth <= 0n;
          } else {
            updated ||= actions.has(constants.SQLITE_UPDATE);
            proved &&= growth === 0n;
          }
        }
        if (proved && (!inserted || (!updated && expected === indirectChanges))) return;
      }
      throw terminalHostError(
        new Error('TableOperator SQL: トリガーによる更新対象外の変更を確認できません。'),
      );
    },
  };
}

const expressionLimit = 256;
const literalTypes = new Set(['number', 'bigint', 'single_quote_string', 'null']);
export function preflightWriteExpressions(ast: Node) {
  let nodes = 0;
  function count(root: Node) {
    const stack = [root];
    while (stack.length) {
      const expr = stack.pop();
      if (!expr || typeof expr !== 'object') continue;
      if (++nodes > expressionLimit)
        operatorLimit('式がリソース制限を超えました', expr.sourceOffset);
      // Follow the same expression edges as the grammar validator. Walk all
      // write expressions before any of them can reach type conversion.
      switch (expr.type) {
        case 'binary_expr':
          stack.push(expr.right, expr.left);
          break;
        case 'unary_expr':
        case 'cast':
          stack.push(expr.expr);
          break;
        case 'expr_list':
          for (let i = expr.value.length - 1; i >= 0; i--) stack.push(expr.value[i]);
          break;
        case 'case':
          for (let i = expr.args.length - 1; i >= 0; i--)
            stack.push(expr.args[i].result, expr.args[i].cond);
          stack.push(expr.expr);
          break;
        case 'function': {
          const args = expr.args?.value ?? [];
          for (let i = args.length - 1; i >= 0; i--) stack.push(args[i]);
          break;
        }
      }
    }
  }
  if (ast.where) count(ast.where);
  if (Array.isArray(ast.set))
    for (const { value } of ast.set) if (!literalTypes.has(value?.type)) count(value);
  if (ast.values?.type === 'values')
    for (const tuple of ast.values.values ?? [])
      if (tuple.type === 'expr_list')
        for (const value of tuple.value)
          if (
            ['binary_expr', 'unary_expr', 'function', 'case', 'cast'].includes(value.type) &&
            !(
              value.type === 'function' &&
              !value.args &&
              name(value.name?.name?.[0]?.value) === 'CURRENT_TIMESTAMP'
            )
          )
            count(value);
}

/** Shared parse/locations and quota input, with no connection or target access.
 * The public compiler still checks helpers before this and quotas after it. */
export function parseOperatorWrite(
  text: string,
  operation: string | undefined,
  refuse?: (message: string) => never,
): Node {
  const leading = text.length - text.trimStart().length;
  if (/--|\/\*|\*\/|;|[?@:][$\w]*|\$[\w]+/.test(text.replace(/'(?:[^']|'')*'/g, "''"))) {
    const message = 'TableOperator SQL: コメント・複数文・外部パラメータは禁止です。';
    if (refuse) return refuse(message);
    throw new Error(message);
  }
  const ast = parseOperatorSql(text.trimStart(), (error) => {
    if (refuse) return refuse('TableOperator SQL: 更新文を解析できません。');
    const offset = (error as Error & { location?: { start?: { offset?: number } } }).location?.start
      ?.offset;
    return writeRefusal(
      '更新文を解析できません。',
      undecided('sqlite-parser-grammar'),
      leading + (offset ?? 0),
    );
  });
  if (
    Array.isArray(ast) ||
    (operation === undefined ? !isOperatorDml(ast.type) : name(ast.type) !== name(operation))
  ) {
    if (refuse) return refuse('TableOperator SQL: 操作種別と更新文が一致しません。');
    return writeRefusal(
      '操作種別と更新文が一致しません。',
      undecided('jdbc-dispatch-not-checked'),
      leading,
    );
  }
  locateWriteExpressions(ast, text);
  return ast;
}

function scanParsedWrite(document: ModelDocument, text: string, ast: Node, tokens: SqlToken[]) {
  const leading = text.length - text.trimStart().length;
  scanOperatorBinary(
    ast,
    operatorDefinitionTables(document, 'last'),
    tokens,
    (offset) => leading + offset,
  );
}

/** Run the public write checks up to the first refusal, on the already
 * admitted statement. Installed-column order and other physical requirements
 * are execute-time checks; don't invent them from the logical definition. */
export function compileDefinitionOperatorWrite(
  document: ModelDocument,
  text: string,
  operation: string,
  ast: Node,
  tokens: SqlToken[],
) {
  scanParsedWrite(document, text, ast, tokens);
  const table = writeTarget(document, ast);
  if (table.attributes.DB) return;
  compileWriteBody(
    document,
    text,
    operation,
    ast,
    table,
    writeFields(table),
    quote(table.id),
    () => {
      throw new Error('TableOperator SQL: INSERTの列を解決できません。');
    },
  );
}

function parseGuestOperatorWrite(db: DatabaseSync, text: string, operation?: string) {
  assertGuestOperatorFunctions(db, text);
  return parseOperatorWrite(text, operation);
}

/** Private SQL constructor binding only. Quota and helper admission still
 * apply, but target layout, value typing and SQL preparation belong to execute. */
export function resolveOperatorWriteConstruction(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  operation: OperatorDml,
) {
  return withGuestOperatorSql(
    { kind: 'write', text },
    () => parseGuestOperatorWrite(db, text, operation),
    preflightWriteExpressions,
    (ast) => writeTarget(document, ast).id,
  );
}

// Unlike SELECT, a write SQL string is a single-table statement. Parse the entire
// statement before touching the connection: no stacked statements, subqueries,
// attached databases, schema operations, or unbound identifiers can reach SQLite.
export function compileOperatorWrite(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  operation: string | undefined,
  input: SqlInput = { kind: 'write', text },
  lowerDecimalReal = false,
  statementAdmission: boolean | 'runtime' = false,
) {
  let proveInstalled: (() => void) | undefined;
  try {
    return withGuestOperatorSql(
      input,
      () => parseGuestOperatorWrite(db, text, operation),
      (ast, tokens) => {
        preflightWriteExpressions(ast);
        if (statementAdmission)
          proveInstalled = assertStatementWriteColumns(
            db,
            document,
            writeTarget(document, ast),
            ast,
            statementAdmission === 'runtime',
          );
        scanParsedWrite(document, text, ast, tokens);
      },
      (ast) => compileParsedWrite(db, document, text, operation ?? ast.type, ast, lowerDecimalReal),
    );
  } catch (error) {
    if (operatorStatementRefusal(error)?.kind === 'source-illegal') proveInstalled?.();
    throw error;
  }
}

function writeTarget(document: ModelDocument, ast: Node): ModelTable {
  const relation = ast.table?.[0];
  if (
    ast.table?.length !== 1 ||
    !relation ||
    relation.db ||
    relation.as ||
    ast.returning ||
    ast.orderby ||
    ast.limit ||
    ast.on_duplicate_update ||
    ast.partition
  )
    throw new Error('TableOperator SQL: 単一の定義済みテーブルだけを更新できます。');
  const found = document.tables.find((item) => name(item.id) === name(relation.table));
  if (!found) throw new Error('TableOperator SQL: 定義されていないテーブルです: ' + relation.table);
  return found;
}

/** Walk authored write operands before any typed error could map to −1.
 * Do not traverse nested statements as though they held the target's grant. */
function assertStatementWriteColumns(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  ast: Node,
  runtime: boolean,
) {
  // Do not silently drop SQL that the single-root lowering cannot represent.
  if (
    ast.with?.length ||
    (ast.type === 'delete' &&
      (ast.from?.length !== 1 || ast.from[0].db || name(ast.from[0].table) !== name(table.id)))
  )
    throw terminalHostError(new Error('TableOperator SQL: 更新対象の関係を確認できません。'));
  const columns: string[] = Array.isArray(ast.columns) ? [...ast.columns] : [];
  let opaque = false;
  for (const set of ast.set ?? []) {
    columns.push(set.column);
    if (set.table) opaque = true;
  }
  const stack = [ast.where, ...(ast.set ?? []).map((set: Node) => set.value), ast.values];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (node.ast || node.type === 'select') {
      opaque = true;
      continue; // The write grammar won't execute these.
    }
    if (node.type === 'column_ref') {
      columns.push(String(node.column));
      if ((node.table && name(node.table) !== name(table.id)) || node.collate) opaque = true;
    }
    if (node.type === 'double_quote_string') columns.push(String(node.value));
    stack.push(...Object.values(node));
  }
  if (ast.type !== 'update' && credentialSqlColumns(db, document.id, table.id).length)
    throw terminalHostError(new Error('TableOperator SQL: 保護されたテーブルは更新できません。'));
  assertMainWrite(db, document.id, table, 'TableOperator SQL');
  assertRuntimeReadFields(db, document, table, columns);
  if (!runtime) {
    if (ast.or?.length)
      throw terminalHostError(
        new Error('TableOperator SQL: SQLite固有の競合処理は指定できません。'),
      );
    return;
  }
  // The legacy public parser lowered INSERT OR modifiers to ordinary INSERT.
  // Preserve that syntax; execution supplies ABORT and never grants REPLACE.
  const implicitColumns = ast.type === 'insert' && ast.columns == null;
  return () => {
    if (opaque)
      operatorRefusal('authorization', 'TableOperator SQL: 更新対象の参照を確認できません。');
    const physical = physicalTable(db, document.id, table.id);
    const relation = db.prepare('PRAGMA main.table_list(' + quote(physical) + ')').get();
    const layout = db.prepare('PRAGMA main.table_xinfo(' + quote(physical) + ')').all();
    const installed = new Set(layout.map((column) => name(column.name)));
    const declared = writeFields(table);
    const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
    if (implicitColumns)
      columns.push(
        ...layout.filter((column) => !column.hidden).map((column) => String(column.name)),
      );
    // No first typed error can mask a later unauthorized target or operand.
    if (
      relation?.type !== 'table' ||
      !layout.length ||
      columns.some(
        (id) =>
          !installed.has(name(id)) ||
          !(declared.has(name(id)) || (counter !== '*NONE' && name(id) === name(counter))),
      )
    )
      operatorRefusal('authorization', 'TableOperator SQL: 定義外/未適用の更新項目です。');
  };
}

function writeFields(table: ModelTable) {
  return new Map(table.fields.filter((f) => !f.virtual).map((f) => [name(f.id), f]));
}

function compileParsedWrite(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  operation: string,
  ast: Node,
  lowerDecimalReal: boolean,
) {
  const table = writeTarget(document, ast);
  assertMainWrite(db, document.id, table, 'TableOperator SQL');
  const fields = writeFields(table);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    db
      .prepare('PRAGMA table_info(' + quote(physicalTable(db, document.id, table.id)) + ')')
      .all()
      .some((r) => r.name === counter)
  ) {
    const model = table.fields.find((f) => f.id === counter);
    if (model) fields.set(name(counter), model);
    else
      fields.set(name(counter), {
        id: counter,
        type: 'INTEGER',
        size: 10,
        scale: 0,
        nullable: false,
      } as ModelTable['fields'][number]);
  }
  const physical = quote(physicalTable(db, document.id, table.id));
  return compileWriteBody(
    document,
    text,
    operation,
    ast,
    table,
    fields,
    physical,
    () =>
      db
        .prepare('PRAGMA table_info(' + physical + ')')
        .all()
        .map((field) => String(field.name)),
    lowerDecimalReal,
  );
}

function compileWriteBody(
  document: ModelDocument,
  text: string,
  operation: string,
  ast: Node,
  table: ModelTable,
  fields: ReadonlyMap<string, ModelTable['fields'][number]>,
  physical: string,
  installedColumns: () => string[],
  lowerDecimalReal = false,
): {
  table: ModelTable;
  operation: OperatorDml;
  sql: string;
  params: SQLInputValue[];
  where: string;
  whereParams: SQLInputValue[];
  insertRows?: { sql: string; params: SQLInputValue[] }[];
} {
  const column = (id: string) => {
    const field = fields.get(name(id));
    if (!field) throw new Error('TableOperator SQL: 定義外/仮想項目です: ' + id);
    return field;
  };
  // Expression grammar is deliberately narrower than SQLite's: this is the
  // validated write adapter, not an arbitrary SQL execution endpoint.
  const statementOffset = text.length - text.trimStart().length;
  const offsetOf = (expr: Node | undefined) =>
    expr?.sourceOffset ?? statementOffset + (expr?.loc?.start.offset ?? 0);
  const diagnosticOnly: Node[] = [];
  function validate(expr: Node): void {
    if (!expr || typeof expr !== 'object') throw new Error('TableOperator SQL: 不正な式です。');
    if (expr.ast)
      return writeRefusal(
        '更新述語の副問合せは型付き単一表の範囲外です。',
        legalUnsupported('write-subquery'),
        offsetOf(expr),
        true,
      );
    switch (expr.type) {
      case 'double_quote_string':
        // node-sql-parser models quoted identifiers inside expressions as
        // strings; in this validated scope they must resolve to a column.
        expr.column = column(expr.value).id;
        expr.table = null;
        expr.type = 'column_ref';
        return;
      case 'column_ref':
        if (expr.table && name(expr.table) !== name(table.id))
          throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
        if (expr.column === '*' || expr.collate)
          throw new Error('TableOperator SQL: 不正な列参照です。');
        column(expr.column);
        // The logical relation is replaced with a physical table for execution.
        // A single-table write does not need a qualifier after validation.
        expr.table = null;
        return;
      case 'number':
      case 'bigint':
      case 'single_quote_string':
      case 'hex_string':
      case 'null':
      case 'bool':
        return;
      case 'binary_expr':
        if (
          ![
            '=',
            '!=',
            '<>',
            '>',
            '>=',
            '<',
            '<=',
            'AND',
            'OR',
            'LIKE',
            'GLOB',
            'IS',
            'IS NOT',
            'IN',
            'NOT IN',
            'BETWEEN',
            'NOT BETWEEN',
            '+',
            '-',
            '*',
            '/',
            '%',
            '||',
          ].includes(name(expr.operator))
        )
          throw new Error('TableOperator SQL: 未対応の演算子です。');
        validate(expr.left);
        validate(expr.right);
        return;
      case 'unary_expr':
        if (!['NOT', '+', '-'].includes(name(expr.operator)))
          throw new Error('TableOperator SQL: 未対応の単項演算子です。');
        validate(expr.expr);
        return;
      case 'expr_list':
        for (const item of expr.value) validate(item);
        return;
      case 'case':
        if (expr.expr) validate(expr.expr);
        for (const arm of expr.args) {
          if (arm.cond) validate(arm.cond);
          validate(arm.result);
        }
        return;
      case 'cast':
        diagnosticOnly.push(expr);
        validate(expr.expr);
        return;
      case 'function':
        // The parser represents NOT (...) as a function rather than a unary node.
        if (name(expr.name?.name?.[0]?.value) === 'NOT' && expr.args?.value?.length === 1) {
          validate(expr.args.value[0]);
          return;
        }
        if (name(expr.name?.name?.[0]?.value) === 'CURRENT_TIMESTAMP' && !expr.args) return;
        // Resolve operand types for terminal refusals without admitting any
        // new function into the write grammar.
        diagnosticOnly.push(expr);
        for (const arg of expr.args?.value ?? []) validate(arg);
        return;
      default:
        break;
    }
    throw new Error('TableOperator SQL: 副問合せ・関数・未対応の式は禁止です。');
  }
  const params: SQLInputValue[] = [];
  const whereParams: SQLInputValue[] = [];
  function expression(
    expr: Node,
    assignment?: ModelTable['fields'][number],
    clause: 'WHERE' | 'SET' | 'VALUES' = 'SET',
  ): string {
    diagnosticOnly.length = 0;
    validate(expr);
    const decimalAssignment =
      assignment !== undefined && ['DECIMAL', 'NUMERIC'].includes(assignment.type);
    const decimalRealAssignment: DecimalRealAssignment | undefined =
      lowerDecimalReal && assignment
        ? decimalAssignment
          ? { family: 'decimal', precision: assignment.size, scale: assignment.scale }
          : assignment.type === 'REAL'
            ? { family: 'real' }
            : undefined
        : undefined;
    // SELECT's existing type transformer handles decimal comparisons and
    // arithmetic exactly, including large SQL numeric literals.
    const wrapper = parser.astify(`SELECT 1 AS xtea_result FROM ${quote(table.id)}`, {
      database: 'sqlite',
    }) as Node;
    wrapper.columns[0].expr = expr;
    const typed = transformTypedOperatorSql(
      document,
      text,
      new Map([[name(table.id), table]]),
      decimalAssignment,
      { query: wrapper, clause, decimalRealAssignment },
    );
    const diagnostic = diagnosticOnly.find((node) => !isLoweredDecimalRealCast(node));
    if (diagnostic)
      return writeRefusal(
        '副問合せ・関数・未対応の式は禁止です。',
        undecided('write-expression-binding'),
        offsetOf(diagnostic),
      );
    const match = /^SELECT\s+([\s\S]*?)\s+AS\s+[`"[]?xtea_result[`"\]]?\s+FROM\s/i.exec(typed);
    if (!match)
      return writeRefusal(
        '型付き式を変換できません。',
        undecided('write-projection-map'),
        offsetOf(expr),
      );
    return match[1]!;
  }
  const where = ast.where ? ' WHERE ' + expression(ast.where, undefined, 'WHERE') : '';
  if (operation === 'insert') {
    if (ast.values?.type !== 'values' || !ast.values.values?.length)
      return writeRefusal(
        'INSERTにはVALUESを指定してください。',
        ast.values?.type === 'select'
          ? legalUnsupported('insert-query')
          : undecided('insert-source-shape'),
        offsetOf(ast.values),
      );
    // Derby's omitted column list means the installed table's physical order,
    // including its implicit update counter, not only the visible model fields.
    const columns = ast.columns ?? installedColumns();
    if (!Array.isArray(columns) || !columns.length)
      throw new Error('TableOperator SQL: INSERTの列を解決できません。');
    const cols = columns.map((id: string) => column(id));
    if (new Set(cols.map((f: ModelTable['fields'][number]) => name(f.id))).size !== cols.length)
      return writeRefusal(
        '列が重複しています。',
        sourceIllegal('insert-duplicate-column'),
        statementOffset,
      );
    const insertRows: { sql: string; params: SQLInputValue[] }[] = [];
    const tuples = ast.values.values.map((tuple: Node) => {
      const start = params.length;
      if (tuple.type !== 'expr_list' || tuple.value.length !== cols.length)
        return writeRefusal(
          'VALUESの列数が違います。',
          tuple.type === 'expr_list'
            ? sourceIllegal('insert-value-count')
            : undecided('insert-tuple-shape'),
          offsetOf(tuple.value?.[0] ?? tuple),
        );
      const tupleSql =
        '(' +
        tuple.value
          .map((value: Node, i: number) => {
            if (
              value.type === 'function' &&
              name(value.name?.name?.[0]?.value) === 'CURRENT_TIMESTAMP' &&
              !value.args &&
              cols[i]!.type === 'TIMESTAMP'
            )
              return 'CURRENT_TIMESTAMP';
            if (!literalTypes.has(value.type)) {
              if (['binary_expr', 'unary_expr', 'function', 'case', 'cast'].includes(value.type))
                expression(value, undefined, 'VALUES'); // Diagnose computed binary, but never admit expressions here.
              return writeRefusal(
                'VALUESには定数のみ指定してください。',
                undecided('write-values-expression'),
                offsetOf(value),
              );
            }
            params.push(
              value.type === 'null' ||
                (['DATE', 'TIME', 'TIMESTAMP'].includes(cols[i]!.type) && value.value === '')
                ? null
                : bindQueryValue(
                    cols[i]!,
                    value.type === 'single_quote_string'
                      ? String(value.value).replaceAll("''", "'")
                      : String(value.value),
                  ),
            );
            return '?';
          })
          .join(',') +
        ')';
      insertRows.push({
        sql: `INSERT INTO ${physical} (${cols.map((f: ModelTable['fields'][number]) => quote(f.id)).join(',')}) VALUES ${tupleSql}`,
        params: params.slice(start),
      });
      return tupleSql;
    });
    return {
      table,
      operation: 'insert',
      sql: `INSERT INTO ${physical} (${cols.map((f: ModelTable['fields'][number]) => quote(f.id)).join(',')}) VALUES ${tuples.join(',')}`,
      params,
      insertRows,
      where: '',
      whereParams,
    };
  }
  if (operation === 'update') {
    if (!ast.set?.length) throw new Error('TableOperator SQL: 更新列を指定してください。');
    const assignments = ast.set.map((entry: Node) => {
      if (entry.table) throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
      const field = column(entry.column);
      const value = entry.value as Node;
      if (literalTypes.has(value.type)) {
        params.push(
          value.type === 'null' ||
            (['DATE', 'TIME', 'TIMESTAMP'].includes(field.type) && value.value === '')
            ? null
            : bindQueryValue(
                field,
                value.type === 'single_quote_string'
                  ? String(value.value).replaceAll("''", "'")
                  : String(value.value),
              ),
        );
        return quote(field.id) + ' = ?';
      }
      return quote(field.id) + ' = ' + expression(value, field);
    });
    if (new Set(ast.set.map((item: Node) => name(item.column))).size !== ast.set.length)
      return writeRefusal(
        '更新列が重複しています。',
        sourceIllegal('update-duplicate-column'),
        statementOffset,
      );
    return {
      table,
      operation: 'update',
      sql: `UPDATE ${physical} SET ${assignments.join(', ')}${where}`,
      params,
      where,
      whereParams,
    };
  }
  if (ast.from?.length !== 1 || name(ast.from[0].table) !== name(table.id))
    throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
  return {
    table,
    operation: 'delete',
    sql: `DELETE FROM ${physical}${where}`,
    params,
    where,
    whereParams,
  };
}
