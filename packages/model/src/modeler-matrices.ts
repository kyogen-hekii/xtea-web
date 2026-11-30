import type { ModelDocument } from './application';
import { nativeDefinitionsOf, type NativeDefinition } from './native-definitions';
import { tableIOUseIndex } from './modeler-table-io';
import { unionCRUD } from './modeler-crud-trace';

export const modelerMatrixKinds = [
  'flow-task',
  'flow-function',
  'task-function',
  'task-table',
  'table-function',
] as const;
export type ModelerMatrixKind = (typeof modelerMatrixKinds)[number];
export const modelerMatrixTitles: Record<ModelerMatrixKind, string> = {
  'flow-task': '業務フロー＆業務',
  'flow-function': '業務フロー＆機能',
  'task-function': '業務＆機能',
  'task-table': '業務＆テーブル',
  'table-function': 'テーブル＆機能',
};

type Axis = { key: string; id: string; name: string; sort: string; group?: string; type?: string };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const order = (values: Axis[]) => values.sort((a, b) => compare(a.sort, b.sort));
const label = (item: Axis) =>
  `${item.sort ? `${item.sort} ` : ''}${item.name || item.id}${item.id && item.id !== item.name ? ` (${item.id})` : ''}`;
function uniqueIndex(axis: Axis[]) {
  const index = new Map<string, string | undefined>();
  for (const item of axis) {
    if (item.id) index.set(item.id, index.has(item.id) ? undefined : item.key);
  }
  return index;
}
function put<T>(relations: Map<string, Map<string, T>>, row: string, column: string, value: T) {
  const cells = relations.get(row);
  if (cells) cells.set(column, value);
  else relations.set(row, new Map([[column, value]]));
}

/** One derivation for preview and export. Task links identify the Function (even IOID=0),
 * and task/table intentionally uses every IOTable of that function, not just the linked IO. */
export function modelerMatrix(document: ModelDocument, kind: ModelerMatrixKind) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみマトリックスを出力できます。');
  const entries = nativeDefinitionsOf(document).entries;
  type AxisKind = 'Task' | 'SubjectArea' | 'Role' | 'TaskType' | 'FunctionType' | 'TableType';
  const native = (name: AxisKind) =>
    order(
      entries
        .filter(
          (entry): entry is Extract<NativeDefinition, { kind: AxisKind }> => entry.kind === name,
        )
        .map((entry) => ({
          key: entry.id,
          id: entry.attributes.ID ?? '',
          name: entry.attributes.Name ?? '',
          sort: entry.attributes.SortKey ?? '',
          group: entry.kind === 'Task' ? entry.attributes.RoleID : undefined,
          type: entry.kind === 'Task' ? entry.attributes.TaskTypeID : undefined,
        })),
    );
  const tasks = native('Task');
  const flows = native('SubjectArea');
  const functions = order(
    document.functions.map((fn, i) => ({
      key: String(i),
      id: fn.id,
      name: fn.name,
      sort: fn.attributes.SortKey ?? '',
      group: fn.group || fn.attributes.SubsystemID,
      type: fn.attributes.FunctionTypeID,
    })),
  );
  const tables = order(
    document.tables.map((table, i) => ({
      key: String(i),
      id: table.id,
      name: table.name,
      sort: table.attributes.SortKey ?? '',
      group: table.group || table.attributes.SubsystemID,
      type: table.attributes.TableTypeID,
    })),
  );
  const taskKeys = uniqueIndex(tasks);
  const fnKeys = uniqueIndex(functions);
  const headers = {
    'flow-task': ['No', '業務タイプ', '職種', '業務'],
    'flow-function': ['No', 'サブシステム', '機能', '機能タイプ'],
    'task-function': ['No', 'サブシステム', '機能', '機能タイプ'],
    'task-table': ['No', 'サブシステム', 'テーブル', 'テーブルタイプ'],
    'table-function': ['No', 'サブシステム', '機能', '機能タイプ'],
  }[kind];
  const rowAxis = kind === 'flow-task' ? tasks : kind === 'task-table' ? tables : functions;
  const columns = kind === 'table-function' ? tables : kind.startsWith('flow-') ? flows : tasks;
  if (columns.length > 508 || (rowAxis.length + 1) * (columns.length + 4) > 300000)
    throw new Error('マトリックスの上限（508軸列・30万セル）を超えています。');
  const diagnostics = new Set<string>();
  const recordProblem = (message: string) => {
    if (diagnostics.size < 32) diagnostics.add(message);
  };
  const flowTasks = new Map<string, Map<string, boolean>>();
  const taskFunctions = new Map<string, Map<string, boolean>>();
  const functionTables = new Map<string, Map<string, string>>();
  if (kind.startsWith('flow-')) {
    for (const entry of entries) {
      // The flow/task sheet matches TaskID on every node; the flow/function sheet
      // follows only Process nodes (DialogMatrixList.java:500–512 vs :715–720).
      if (
        entry.kind !== 'DataflowNode' ||
        !entry.attributes.TaskID ||
        (kind === 'flow-function' && entry.attributes.Type !== 'Process')
      )
        continue;
      const task = taskKeys.get(entry.attributes.TaskID);
      if (task !== undefined) put(flowTasks, entry.parentId, task, true);
      else recordProblem(`業務フロー: 業務 ${entry.attributes.TaskID} が不明・重複しています。`);
    }
  }
  if (kind === 'flow-function' || kind === 'task-function' || kind === 'task-table') {
    const actions = new Map(
      entries.filter((item) => item.kind === 'TaskAction').map((item) => [item.id, item.parentId]),
    );
    const active = new Set(
      Array.from(flowTasks.values()).flatMap((tasks) => Array.from(tasks.keys())),
    );
    for (const entry of entries) {
      if (entry.kind !== 'TaskFunctionIO') continue;
      const task = actions.get(entry.parentId);
      if (task === undefined || (kind === 'flow-function' && !active.has(task))) continue;
      const fn = fnKeys.get(entry.attributes.FunctionID ?? '');
      if (fn !== undefined) put(taskFunctions, task, fn, true);
      else
        recordProblem(
          `業務手順: 機能 ${entry.attributes.FunctionID || '(空欄)'} が不明・重複しています。`,
        );
    }
  }
  if (kind === 'task-table' || kind === 'table-function') {
    const active = new Set(
      Array.from(taskFunctions.values()).flatMap((fns) => Array.from(fns.keys())),
    );
    for (const uses of tableIOUseIndex(document).values())
      for (const use of uses) {
        const fn = use.owners.length === 1 ? String(use.owners[0]) : undefined;
        if (kind === 'task-table' && fn !== undefined && !active.has(fn)) continue;
        if (fn === undefined || use.tableIndex === undefined) {
          recordProblem(
            `テーブル入出力 ${use.io.attributes.ID || '(空欄)'}: 機能またはテーブル ${use.io.attributes.TableID || '(空欄)'} が不明・重複しています。`,
          );
          continue;
        }
        if (
          (['OpC', 'OpR', 'OpU', 'OpD'] as const).some(
            (key) => use.io.attributes[key] && use.io.attributes[key] !== '+',
          )
        ) {
          recordProblem(
            `テーブル入出力 ${use.io.attributes.ID || '(空欄)'}: 未対応のCRUDフラグがあります。`,
          );
          continue;
        }
        const table = String(use.tableIndex);
        put(
          functionTables,
          fn,
          table,
          unionCRUD(functionTables.get(fn)?.get(table) ?? '', use.operations),
        );
      }
  }
  const cells = new Map<string, Map<string, string>>();
  if (!diagnostics.size) {
    switch (kind) {
      case 'flow-task':
        for (const [flow, tasks] of flowTasks)
          for (const task of tasks.keys()) put(cells, task, flow, '○');
        break;
      case 'flow-function':
        for (const [flow, tasks] of flowTasks)
          for (const task of tasks.keys())
            for (const fn of taskFunctions.get(task)?.keys() ?? []) put(cells, fn, flow, '○');
        break;
      case 'task-function':
        for (const [task, fns] of taskFunctions)
          for (const fn of fns.keys()) put(cells, fn, task, '○');
        break;
      case 'task-table':
        for (const [task, fns] of taskFunctions)
          for (const fn of fns.keys())
            for (const [table, crud] of functionTables.get(fn) ?? [])
              put(cells, table, task, unionCRUD(cells.get(table)?.get(task) ?? '', crud));
        break;
      case 'table-function':
        for (const [fn, tables] of functionTables)
          for (const [table, crud] of tables) put(cells, fn, table, crud);
        break;
    }
  }
  const dictionary = (items: Axis[]) => new Map(items.map((item) => [item.id, label(item)]));
  const groups =
    kind === 'flow-task'
      ? dictionary(native('Role'))
      : dictionary(
          document.groups.map((group) => ({
            key: group.id,
            id: group.id,
            name: group.name,
            sort: group.sortKey ?? '',
          })),
        );
  const types = dictionary(
    native(
      kind === 'flow-task' ? 'TaskType' : kind === 'task-table' ? 'TableType' : 'FunctionType',
    ),
  );
  return {
    title: modelerMatrixTitles[kind],
    headers: [...headers, ...columns.map(label)],
    diagnostics: [...diagnostics],
    rows: diagnostics.size
      ? []
      : rowAxis.map((row, i) => {
          const group = groups.get(row.group ?? '') ?? row.group ?? '';
          const type = types.get(row.type ?? '') ?? row.type ?? '';
          return [
            i + 1,
            ...(kind === 'flow-task' ? [type, group, label(row)] : [group, label(row), type]),
            ...columns.map((column) => cells.get(row.key)?.get(column.key) ?? ''),
          ];
        }),
  };
}
