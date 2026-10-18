import { primaryKey, type ModelTable } from '@xtea/model';

/** XFTableEvaluator:103–113 picks the last INTEGER-basic PK field;
 * XFUtility:843–849 includes SMALLINT/BIGINT, not just physical INTEGER.
 * One decision feeds guest metadata/public API, persistence and diagnostic SQL. */
export function evaluatorDetailRowNoID(table: ModelTable): string | undefined {
  if (table.attributes.DetailRowNumberAuto !== 'T') return undefined;
  return primaryKey(table)
    .filter((id) =>
      table.fields.some(
        (field) => field.id === id && ['INTEGER', 'SMALLINT', 'BIGINT'].includes(field.type),
      ),
    )
    .at(-1);
}
