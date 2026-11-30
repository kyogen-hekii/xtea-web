import type { DatabaseSync } from 'node:sqlite';
import {
  parseSqlPredicate,
  type ModelDocument,
  type ModelReference,
  type ModelTable,
  type SqlExpression,
  type SqlPredicate,
} from '@xtea/model';
import { readSqlContext } from './sql-compatibility-context';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';
import { externalDialect, externalFailure, hasSQLiteSubDbBinding } from './external-database';

function checkExternalPredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
  document?: ModelDocument,
) {
  if (
    ref.attributes.FixedWhere &&
    document &&
    target.attributes.DB &&
    externalDialect(document, target.attributes.DB) === 'postgresql' &&
    !hasSQLiteSubDbBinding(db, document.id, target.attributes.DB)
  ) {
    const expression = (node: SqlExpression): boolean =>
      node.kind !== 'subquery' &&
      node.kind !== 'aggregate' &&
      (node.kind !== 'computed' || node.inputs.every(expression));
    const predicate = (node: SqlPredicate): boolean => {
      switch (node.kind) {
        case 'and':
        case 'or':
          return node.operands.every(predicate);
        case 'not':
          return predicate(node.operand);
        case 'exists':
        case 'quantified':
          return false;
        case 'comparison':
          return expression(node.left) && expression(node.right);
        case 'null':
          return expression(node.left);
        default:
          return expression(node.left) && node.values.every(expression);
      }
    };
    const ast = parseSqlPredicate(ref.attributes.FixedWhere, {
      table: target,
      tables: document.tables,
      sqlContext: readSqlContext(db).context,
    });
    if (ast && !predicate(ast))
      externalFailure(target.id + ': PostgreSQL参照の副問い合わせ・集約条件は未対応です。');
  }
}

/** Publication syntax validation never binds a principal or evaluates a query. */
export function inspectReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
  document?: ModelDocument,
) {
  checkExternalPredicate(db, target, ref, document);
  let dynamic = false;
  if (ref.attributes.FixedWhere)
    compileFixedWhere(
      db,
      target,
      ref.attributes.FixedWhere,
      undefined,
      {
        inspectAttribute: () => {
          dynamic = true;
        },
      },
      document,
    );
  return { dynamic };
}

/** Shared SQLite reference conditions; never substitute native range/remote semantics. */
export function compileReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
  document?: ModelDocument,
  alias = FIXED_WHERE_ALIAS,
) {
  checkExternalPredicate(db, target, ref, document);
  const conditions = [ref.attributes.FixedWhere]
    .filter(Boolean)
    .map((text) => compileFixedWhere(db, target, text!, alias, undefined, document));
  return {
    sql: conditions
      .filter((condition) => condition.sql)
      .map((condition) => '(' + condition.sql + ')')
      .join(' AND '),
    params: conditions.flatMap((condition) => condition.params),
  };
}
