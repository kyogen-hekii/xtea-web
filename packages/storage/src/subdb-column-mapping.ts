import type { ModelField, ModelTable } from '@xtea/model';

/** SQLite's identifier lookup folds only ASCII case, not Unicode. */
export const sqliteIdentifierKey = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
export const subDbPhysicalColumn = (field: ModelField) => field.attributes.PhysicalID || field.id;

export function mapSubDbColumns(
  table: ModelTable,
  installed: readonly string[],
  fail: (reason: string) => never,
) {
  const physical = new Map(installed.map((name) => [sqliteIdentifierKey(name), name]));
  const byId = new Map<string, string>();
  const ids = new Set<string>();
  const used = new Set<string>();
  for (const field of table.fields.filter((item) => !item.virtual)) {
    const requested = subDbPhysicalColumn(field);
    const column = physical.get(sqliteIdentifierKey(requested));
    if (column === undefined)
      fail(
        '物理項目がありません: ' +
          field.id +
          (requested === field.id ? '' : ' → PhysicalID ' + requested),
      );
    const idKey = sqliteIdentifierKey(field.id);
    if (ids.has(idKey) || used.has(column))
      fail('PhysicalIDの対応が重複しています: ' + field.id + ' → ' + column);
    ids.add(idKey);
    used.add(column);
    byId.set(field.id, column);
  }
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const counterColumn =
    counter === '*NONE' ? undefined : physical.get(sqliteIdentifierKey(counter));
  if (counterColumn !== undefined && !byId.has(counter)) {
    if (ids.has(sqliteIdentifierKey(counter)) || used.has(counterColumn))
      fail('PhysicalIDの対応が更新番号と重複しています: ' + counter);
    byId.set(counter, counterColumn);
  }
  return byId;
}
