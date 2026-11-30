import type { ModelDocument } from './application';
import { nativeDefinitionsOf } from './native-definitions';
import { tableIOUses, type TableIOUse } from './modeler-table-io';

export function unionCRUD(...values: string[]): string {
  return [...'CRUD'].filter((flag) => values.some((value) => value.includes(flag))).join('');
}

/** Field usage follows the table's IO rows even without a field operation. CRUD refers to the
 * enclosing table IO, not an inferred operation on individual cells (Modeler.java 24136–24222). */
export function fieldIOUses(document: ModelDocument, tableId: string, fieldId: string) {
  const tables = document.tables.filter((table) => table.id === tableId);
  const valid =
    !!fieldId &&
    tables.length === 1 &&
    tables[0]!.fields.filter((field) => field.id === fieldId).length === 1;
  const instructions = new Map<string, string[]>();
  for (const entry of nativeDefinitionsOf(document).entries) {
    if (entry.kind !== 'IOTableField' || entry.attributes.FieldID !== fieldId) continue;
    const list = instructions.get(entry.parentId);
    if (list) list.push(entry.attributes.Descriptions ?? '');
    else instructions.set(entry.parentId, [entry.attributes.Descriptions ?? '']);
  }
  return {
    valid,
    rows: valid
      ? tableIOUses(document, tableId).map((use) => {
          const matches = instructions.get(use.io.id) ?? [];
          return {
            ...use,
            instruction: matches.length === 1 ? matches[0] : undefined,
            ambiguousInstruction: matches.length > 1,
          };
        })
      : [],
  };
}

export function crudByScope(uses: readonly TableIOUse[]) {
  return {
    internal: unionCRUD(
      ...uses.filter((use) => use.internal === true).map((use) => use.operations),
    ),
    external: unionCRUD(
      ...uses.filter((use) => use.internal === false).map((use) => use.operations),
    ),
  };
}
