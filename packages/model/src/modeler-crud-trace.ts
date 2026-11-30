import type { ModelDocument } from './application';
import { nativeDefinitionsOf } from './native-definitions';
import { tableIOUseIndex, tableIOUses, type TableIOUse } from './modeler-table-io';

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

/** Native DB tabs: show all owned tables, and foreign diagram/IO tables used by this subsystem. */
export function subsystemDBTrace(document: ModelDocument, subsystemId: string) {
  if (document.groups.filter((group) => group.id === subsystemId).length !== 1)
    throw new Error('サブシステムの参照が不明・重複しています。');
  const indexes = tableIOUseIndex(document);
  const boxes = new Map(
    document.diagrams
      .filter((diagram) => diagram.id === subsystemId)
      .flatMap((diagram) => diagram.nodes.map((box) => [box.table, box] as const)),
  );
  const belongs = (index: number) => {
    const fn = document.functions[index]!;
    return (fn.group || fn.attributes.SubsystemID || '') === subsystemId;
  };
  const diagnostics: string[] = [];
  for (const [tableId, uses] of indexes)
    for (const use of uses)
      if (use.owners.some(belongs) && (use.targetStatus !== 'found' || use.owners.length !== 1))
        diagnostics.push(
          `IO ${use.io.attributes.ID ?? '—'} → ${tableId || '—'}: 参照が不明・重複しています。`,
        );
  const rows = document.tables
    .flatMap((table, index) => {
      const group = table.group || table.attributes.SubsystemID || '';
      const owned = group === subsystemId;
      const uses = indexes.get(table.id) ?? [];
      const local = uses.filter((use) => use.owners.length === 1 && belongs(use.owners[0]!));
      if (!owned && !boxes.has(table.id) && !local.length) return [];
      const valid =
        !!table.id && document.tables.filter((other) => other.id === table.id).length === 1;
      return [
        {
          table,
          index,
          group,
          owned,
          valid,
          uses: owned ? uses : local,
          local: valid ? unionCRUD(...local.map((use) => use.operations)) : '',
          incoming: valid && owned ? crudByScope(uses).external : '',
        },
      ];
    })
    .sort(
      (a, b) =>
        a.group.localeCompare(b.group) ||
        (a.table.attributes.SortKey ?? '').localeCompare(b.table.attributes.SortKey ?? ''),
    );
  return {
    owned: rows.filter((row) => row.owned),
    foreign: rows.filter((row) => !row.owned),
    diagnostics,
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
