import type { DatabaseSync } from 'node:sqlite';
import type {
  ModelDocument,
  ModelTable,
  SqlExpression,
  SqlFrom,
  SqlPredicate,
  SqlSelect,
} from '@xtea/model';
import { assertRuntimeReadFields } from './application-reference-table';
import {
  externalFailure,
  externalTarget,
  pgColumn,
  pgIdentifier,
  type ExternalPredicate,
} from './external-database';

const rootAlias = 'xtea_pg_root';

/** Only EXISTS with structural joins and integer/NULL predicates. The Derby
 * AST owns scope resolution; no authored SQL, identifiers, casts or commands
 * are copied to PG. In particular, never substitute PG collation/CHAR/numeric
 * coercion for Derby semantics in an advanced reference constraint. */
export function compileExternalReferenceExists(
  db: DatabaseSync,
  document: ModelDocument,
  root: ModelTable,
  ast: SqlPredicate,
): ExternalPredicate {
  const rootTarget = externalTarget(db, document, root)!;
  const refuse = (): never =>
    externalFailure(
      root.id +
        ': PostgreSQL参照の副問い合わせは同じ接続の物理表、EXISTS、整数比較およびNULL条件のみ対応しています。',
    );
  const integers = ['SMALLINT', 'INTEGER', 'BIGINT'];
  const alias = (binding?: number) =>
    pgIdentifier(binding === undefined ? rootAlias : 'xtea_pg_' + binding);
  const fields = (node: Extract<SqlExpression, { kind: 'field' }>) => {
    const table = document.tables.find(({ id }) => id === node.table);
    if (!table || node.query) return refuse();
    assertRuntimeReadFields(db, document, table, [node.field]);
    return alias(node.binding) + '.' + pgColumn(table, node.field);
  };
  type Render = ExternalPredicate['sql'];
  function value(node: SqlExpression): Render {
    if (node.kind === 'field' && integers.includes(node.type)) {
      const column = fields(node);
      return () => column;
    }
    const spelling =
      node.kind === 'literal' && node.valueType === 'number'
        ? node.value
        : node.kind === 'computed' &&
            !node.inputs.length &&
            node.expression.kind === 'atom' &&
            node.expression.valueKind === 'number'
          ? node.expression.sql
          : null;
    if (spelling && /^-?\d{1,19}$/.test(spelling)) {
      const number = BigInt(spelling);
      if (number >= -9223372036854775808n && number <= 9223372036854775807n)
        return (bind) => 'CAST(' + bind(number) + ' AS bigint)';
    }
    if (node.kind === 'literal' && node.value === null) return () => 'CAST(NULL AS bigint)';
    return refuse();
  }
  function predicate(node: SqlPredicate): Render {
    switch (node.kind) {
      case 'and':
      case 'or': {
        const parts = node.operands.map(predicate);
        return (bind) =>
          '(' + parts.map((part) => part(bind)).join(node.kind === 'and' ? ' AND ' : ' OR ') + ')';
      }
      case 'not': {
        const operand = predicate(node.operand);
        return (bind) => 'NOT (' + operand(bind) + ')';
      }
      case 'exists': {
        const query = select(node.query);
        return (bind) => 'EXISTS (' + query(bind) + ')';
      }
      case 'comparison': {
        if (!['=', '<>', '!=', '<', '>', '<=', '>='].includes(node.operator)) return refuse();
        const left = value(node.left),
          right = value(node.right);
        return (bind) => '(' + left(bind) + ' ' + node.operator + ' ' + right(bind) + ')';
      }
      case 'null': {
        const left = node.left.kind === 'field' ? fields(node.left) : undefined;
        if (!left) return refuse();
        return () => left + (node.not ? ' IS NOT NULL' : ' IS NULL');
      }
      default:
        return refuse();
    }
  }
  function relation(node: SqlFrom): string {
    if (node.derived || node.groupedFrom) return refuse();
    const table = document.tables.find(({ id }) => id === node.table);
    if (!table || table.attributes.DB !== rootTarget.id) return refuse();
    const target = externalTarget(db, document, table);
    if (!target || target.tx !== rootTarget.tx) return refuse();
    return target.from + ' AS ' + alias(node.binding);
  }
  function select(node: SqlSelect): Render {
    if (
      node.set ||
      node.wrapped ||
      node.values ||
      node.group?.length ||
      node.having ||
      node.order?.length ||
      node.offset ||
      node.fetch
    )
      return refuse();
    // Validate even ignored EXISTS outputs, including credentials and virtuals.
    for (const output of node.outputs?.map(({ value }) => value) ?? [node.value]) {
      if (output.kind === 'field') fields(output);
      else if (
        output.kind !== 'literal' &&
        !(
          output.kind === 'computed' &&
          !output.inputs.length &&
          output.expression.kind === 'atom' &&
          ['number', 'string', 'null', 'boolean'].includes(output.expression.valueKind)
        )
      )
        return refuse();
    }
    const first = relation(node);
    const joins = (node.joins ?? []).map((join) => {
      if (
        !['INNER', 'LEFT', 'RIGHT', 'CROSS'].includes(join.type) ||
        join.joinColumns ||
        (join.type === 'CROSS' ? !!join.on : !join.on)
      )
        return refuse();
      const name = relation(join);
      const on = join.on && predicate(join.on);
      return (bind: Parameters<Render>[0]) =>
        ' ' + join.type + ' JOIN ' + name + (on ? ' ON ' + on(bind) : '');
    });
    const where = node.where && predicate(node.where);
    return (bind) =>
      'SELECT 1 FROM ' +
      first +
      joins.map((join) => join(bind)).join('') +
      (where ? ' WHERE ' + where(bind) : '');
  }
  return { alias: rootAlias, sql: predicate(ast) };
}
