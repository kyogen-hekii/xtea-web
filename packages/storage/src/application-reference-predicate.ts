import type { DatabaseSync } from 'node:sqlite';
import type { ModelReference, ModelTable } from '@xtea/model';
import { compileFixedWhere } from './application-fixed-where';

/** Publication syntax validation never binds a principal or evaluates a query. */
export function inspectReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
) {
  let dynamic = false;
  if (ref.attributes.FixedWhere)
    compileFixedWhere(db, target, ref.attributes.FixedWhere, undefined, {
      inspectAttribute: () => {
        dynamic = true;
      },
    });
  return { dynamic };
}

/** Shared SQLite reference conditions; never substitute native range/remote semantics. */
export function compileReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
) {
  const conditions = [ref.attributes.FixedWhere]
    .filter(Boolean)
    .map((text) => compileFixedWhere(db, target, text!));
  return {
    sql: conditions
      .filter((condition) => condition.sql)
      .map((condition) => '(' + condition.sql + ')')
      .join(' AND '),
    params: conditions.flatMap((condition) => condition.params),
  };
}
