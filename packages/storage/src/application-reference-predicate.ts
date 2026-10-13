import type { DatabaseSync } from 'node:sqlite';
import type { ModelReference, ModelTable } from '@xtea/model';
import { compileFixedWhere } from './application-fixed-where';
import { StorageError } from './errors';

/** Shared SQLite reference conditions; never substitute native range/remote semantics. */
export function compileReferencePredicate(
  db: DatabaseSync,
  target: ModelTable,
  ref: ModelReference,
) {
  if (target.attributes.DB) throw new StorageError('参照先の外部DBは未対応です: ' + target.id, 422);
  if (target.attributes.RangeKey)
    throw new StorageError(
      '参照先範囲キー RangeKey の開始・期限値導出は未対応です: ' + target.id,
      422,
    );
  const conditions = [target.attributes.ActiveWhere, ref.attributes.FixedWhere]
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
