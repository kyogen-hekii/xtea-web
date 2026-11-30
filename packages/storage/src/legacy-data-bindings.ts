import type { LegacyDataExport } from '@xtea/model';
import { StorageError } from './errors';

/** Normalize the transfer once, before definition, PK and relationship checks.
 * Original transfer bytes are stored separately; the import never attaches a source DB. */
export function legacyBoundTables(data: LegacyDataExport) {
  const bindings = new Map<string, NonNullable<LegacyDataExport['bindings']>[number]>();
  const invalid = (name: string): never => {
    throw new StorageError(
      `${name}: 転送データのテーブル・列の対応が存在しないか重複しています。`,
      422,
    );
  };
  for (const binding of data.bindings ?? []) {
    if (
      bindings.has(binding.physicalTable) ||
      !data.tables.some((t) => t.name === binding.physicalTable)
    )
      invalid(binding.physicalTable);
    bindings.set(binding.physicalTable, binding);
  }
  if (new Set(data.tables.map((table) => table.name)).size !== data.tables.length)
    invalid('転送元');
  return data.tables.map((table) => {
    const binding = bindings.get(table.name);
    if (!binding) return table;
    const columns = new Map<string, string>();
    for (const { physical, field } of binding.columns ?? []) {
      if (columns.has(physical) || !table.columns.some((column) => column.name === physical))
        invalid(`${table.name}.${physical}`);
      columns.set(physical, field);
    }
    if (
      new Set(table.columns.map(({ name }) => name)).size !== table.columns.length ||
      table.primaryKey.some((key) => !table.columns.some((col) => col.name === key))
    )
      invalid(table.name);
    const logical = (name: string) => columns.get(name) ?? name;
    return {
      ...table,
      name: binding.table,
      columns: table.columns.map((column) => ({ ...column, name: logical(column.name) })),
      primaryKey: table.primaryKey.map(logical),
    };
  });
}
