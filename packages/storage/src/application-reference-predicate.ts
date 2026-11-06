import type { DatabaseSync } from 'node:sqlite';
import type { ModelDocument, ModelReference, ModelTable } from '@xtea/model';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';

/** Publication syntax validation never binds a principal or evaluates a query. */
export function inspectReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
  document?: ModelDocument,
) {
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
