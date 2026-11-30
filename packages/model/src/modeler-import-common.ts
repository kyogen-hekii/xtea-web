import { newTable, type ModelDocument, type ModelTable } from './application';

export type ModelerImportLog = {
  line?: number;
  level: 'change' | 'warning' | 'error';
  message: string;
};
export type ModelerImportPreview = { log: ModelerImportLog[]; document?: ModelDocument };

export const importMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A document-local identity allocator. Never interpret a foreign ID as an identity here. */
export function importIds(ids: readonly string[]) {
  const used = new Set(ids);
  let next = 1;
  return () => {
    while (used.has(String(next))) next++;
    const id = String(next++);
    used.add(id);
    return id;
  };
}

export function requireImportGroup(document: ModelDocument, group: string) {
  if (group && document.groups.filter((entry) => entry.id === group).length !== 1)
    throw new Error('所属サブシステムが見つからないか重複しています: ' + group);
  if (group && document.diagrams.filter((entry) => entry.id === group).length > 1)
    throw new Error('所属サブシステムの図が重複しています: ' + group);
}

/** New design tables are editable immediately, also in their owning subsystem diagram. */
export function appendImportTables(document: ModelDocument, tables: ModelTable[]): ModelDocument {
  const byGroup = new Map<string, ModelTable[]>();
  const added = tables.map((table, index) => {
    const positioned = {
      ...table,
      position: newTable(table.id, '', document.tables.length + index).position,
    };
    if (table.group) byGroup.set(table.group, [...(byGroup.get(table.group) ?? []), positioned]);
    return positioned;
  });
  const diagrams = document.diagrams.map((diagram) => {
    const entries = byGroup.get(diagram.id);
    if (!entries) return diagram;
    byGroup.delete(diagram.id);
    return {
      ...diagram,
      nodes: [
        ...diagram.nodes,
        ...entries.map((table) => ({
          table: table.id,
          ...table.position,
          visible: true,
          instance: '',
          attributes: {},
        })),
      ],
    };
  });
  for (const [id, entries] of byGroup) {
    const group = document.groups.find((entry) => entry.id === id)!;
    diagrams.push({
      id,
      name: group.name,
      attributes: {},
      relations: [],
      nodes: entries.map((table) => ({
        table: table.id,
        ...table.position,
        visible: true,
        instance: '',
        attributes: {},
      })),
    });
  }
  return { ...document, tables: [...document.tables, ...added], diagrams };
}

export const visibleTableId = (table: ModelTable) => table.code;
export const visibleFieldId = (field: ModelTable['fields'][number]) =>
  field.attributes.Alias ?? (field.sourceNodeId ? '' : field.id);
export const visibleFunctionId = (fn: ModelDocument['functions'][number]) =>
  fn.attributes.SortKey ?? (fn.sourceNodeId ? '' : fn.id);
export const visibleGroupId = (group: ModelDocument['groups'][number]) =>
  group.sortKey ?? group.attributes?.SortKey ?? (group.sourceNodeId ? '' : group.id);
