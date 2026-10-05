import { modelDocumentSchema, type ModelDocument } from './application';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';

type Action = Extract<NativeDefinition, { kind: 'TaskAction' }>;
type IO = Extract<NativeDefinition, { kind: 'TaskFunctionIO' }>;
export type ProtocolRow = {
  action: Action;
  level: number;
  parentId?: string;
  associationCount: number;
};
export type Protocol = { rows: ProtocolRow[]; diagnostics: string[] };
const allOf = (document: ModelDocument) => {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  return nativeDefinitionsOf(document).entries;
};
function taskOf(all: NativeDefinition[], id: string) {
  const task = all.find((entry) => entry.id === id && entry.kind === 'Task');
  if (!task) throw new Error('担当業務が見つかりません');
  return task;
}
/** Source Modeler.java 22851–22904 sorts flat TaskAction by SortKey then builds the tree from IndentLevel. */
export function protocolOf(document: ModelDocument, taskId: string): Protocol {
  const all = allOf(document);
  taskOf(all, taskId);
  const actions = all.filter(
    (entry): entry is Action => entry.kind === 'TaskAction' && entry.parentId === taskId,
  );
  const ordered = [...actions].sort((a, b) => {
    const left = a.attributes.SortKey ?? '';
    const right = b.attributes.SortKey ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const diagnostics: string[] = [];
  const rows: ProtocolRow[] = [];
  const stack: ProtocolRow[] = [];
  for (const [index, action] of ordered.entries()) {
    const { SortKey, IndentLevel } = action.attributes;
    const level =
      IndentLevel !== undefined && /^(0|[1-9]\d*)$/.test(IndentLevel) ? Number(IndentLevel) : NaN;
    if (!SortKey || !/^\d+$/.test(SortKey))
      diagnostics.push(`アクション ${index + 1}: SortKey が不正です`);
    if (index && SortKey === ordered[index - 1]!.attributes.SortKey)
      diagnostics.push(`アクション ${index + 1}: SortKey が重複しています`);
    if (!Number.isSafeInteger(level) || level > 1000)
      diagnostics.push(`アクション ${index + 1}: IndentLevel が不正です`);
    else if (level > (index ? rows[index - 1]!.level + 1 : 0))
      diagnostics.push(`アクション ${index + 1}: 親を飛び越す IndentLevel です`);
    const parentId =
      level > 0 && Number.isSafeInteger(level) ? stack[level - 1]?.action.id : undefined;
    const row = {
      action,
      level,
      parentId,
      associationCount: all.filter(
        (entry) => entry.kind === 'TaskFunctionIO' && entry.parentId === action.id,
      ).length,
    };
    rows.push(row);
    if (Number.isSafeInteger(level) && level <= 1000) {
      stack[level] = row;
      stack.length = level + 1;
    }
  }
  return { rows, diagnostics };
}
function valid(document: ModelDocument, taskId: string) {
  const protocol = protocolOf(document, taskId);
  if (protocol.diagnostics.length)
    throw new Error(`プロトコルの階層が不正です: ${protocol.diagnostics.join('、')}`);
  return protocol.rows;
}
function subtree(rows: ProtocolRow[], index: number) {
  let end = index + 1;
  while (end < rows.length && rows[end]!.level > rows[index]!.level) end++;
  return end;
}
function commit(
  document: ModelDocument,
  replacements: NativeDefinition[],
  removed: Set<string> = new Set(),
) {
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: [...allOf(document).filter((entry) => !removed.has(entry.id)), ...replacements],
    },
  });
}
/** Renumber only this owner's protocol, preserving all other entries and attachments. */
function arrange(
  document: ModelDocument,
  taskId: string,
  rows: ProtocolRow[],
  additions: NativeDefinition[] = [],
  removed: Set<string> = new Set(),
) {
  const ids = new Set(rows.map((row) => row.action.id));
  const next = rows.map((row, index): Action => ({
    ...row.action,
    attributes: {
      ...row.action.attributes,
      IndentLevel: String(row.level),
      SortKey: String((index + 1) * 10).padStart(8, '0'),
    },
  }));
  const base = allOf(document).filter(
    (entry) => entry.kind !== 'TaskAction' || entry.parentId !== taskId || !ids.has(entry.id),
  );
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: [...base.filter((entry) => !removed.has(entry.id)), ...next, ...additions],
    },
  });
}
export function editProtocolAction(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  fields: { Label: string; ExecuteIf: string; Descriptions: string },
) {
  const row = valid(document, taskId).find((item) => item.action.id === actionId);
  if (!row) throw new Error('アクションが見つかりません');
  if (Object.values(fields).some((value) => value.length > 5_000_000 || !isNativeXmlText(value)))
    throw new Error('XMLで使用できない文字または長すぎる値です');
  const changed: Action = {
    ...row.action,
    attributes: {
      ...row.action.attributes,
      ...fields,
      Descriptions: encodeLegacyEol(fields.Descriptions),
    },
  };
  const removed = new Set([actionId]);
  return commit(document, [changed], removed);
}
export function addProtocolAction(document: ModelDocument, taskId: string, parentId?: string) {
  const rows = valid(document, taskId);
  const index = parentId ? rows.findIndex((row) => row.action.id === parentId) : -1;
  if (parentId && index < 0) throw new Error('親アクションが見つかりません');
  const action = newNativeDefinition('TaskAction', taskId, {
    Label: '',
    ExecuteIf: '',
    Descriptions: '',
    IndentLevel: '0',
    SortKey: '0',
  });
  const newRow: ProtocolRow = {
    action,
    level: index < 0 ? 0 : rows[index]!.level + 1,
    parentId,
    associationCount: 0,
  };
  rows.splice(index < 0 ? rows.length : subtree(rows, index), 0, newRow);
  return { document: arrange(document, taskId, rows), id: action.id };
}
export function deleteProtocolAction(document: ModelDocument, taskId: string, actionId: string) {
  const rows = valid(document, taskId);
  const index = rows.findIndex((row) => row.action.id === actionId);
  if (index < 0) throw new Error('アクションが見つかりません');
  const removed = new Set(
    rows.splice(index, subtree(rows, index) - index).map((row) => row.action.id),
  );
  for (const entry of allOf(document))
    if (entry.kind === 'TaskFunctionIO' && removed.has(entry.parentId)) removed.add(entry.id);
  return arrange(document, taskId, rows, [], removed);
}
export type ProtocolMove = 'up' | 'down' | 'indent' | 'outdent';
export function moveProtocolAction(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  direction: ProtocolMove,
) {
  const rows = valid(document, taskId);
  const index = rows.findIndex((row) => row.action.id === actionId);
  if (index < 0) throw new Error('アクションが見つかりません');
  const end = subtree(rows, index);
  const level = rows[index]!.level;
  if (direction === 'indent') {
    const previous = rows
      .slice(0, index)
      .reverse()
      .find((row) => row.level === level);
    if (!previous || (index > 0 && rows[index - 1]!.level < level))
      throw new Error('直前の兄弟が必要です');
    rows.slice(index, end).forEach((row) => row.level++);
  } else if (direction === 'outdent') {
    if (!level) throw new Error('最上位アクションは階層を戻せません');
    const parent = rows
      .slice(0, index)
      .reverse()
      .find((row) => row.level === level - 1)!;
    const parentIndex = rows.indexOf(parent);
    const parentEnd = subtree(rows, parentIndex);
    const moved = rows.splice(index, end - index);
    moved.forEach((row) => row.level--);
    rows.splice(parentEnd - (end - index), 0, ...moved);
  } else {
    const siblings = rows
      .map((row, i) => ({ row, i }))
      .filter(({ row }) => row.level === level && row.parentId === rows[index]!.parentId);
    const siblingIndex = siblings.findIndex(({ i }) => i === index);
    const target = siblings[siblingIndex + (direction === 'up' ? -1 : 1)]?.i;
    if (target === undefined) throw new Error('移動先の兄弟がありません');
    const moved = rows.splice(index, end - index);
    rows.splice(direction === 'up' ? target : subtree(rows, target - moved.length), 0, ...moved);
  }
  // Parent identities follow the resulting levels, not their old positions.
  const stack: ProtocolRow[] = [];
  for (const row of rows) {
    row.parentId = row.level ? stack[row.level - 1]?.action.id : undefined;
    stack[row.level] = row;
    stack.length = row.level + 1;
  }
  return arrange(document, taskId, rows);
}
/** Paste below a destination action as its last child, or at the Task root. */
export function pasteProtocolAction(
  document: ModelDocument,
  sourceTaskId: string,
  actionId: string,
  targetTaskId: string,
  parentId?: string,
  includeSubtree = false,
) {
  const source = valid(document, sourceTaskId);
  const target = valid(document, targetTaskId);
  const index = source.findIndex((row) => row.action.id === actionId);
  const parentIndex = parentId ? target.findIndex((row) => row.action.id === parentId) : -1;
  if (index < 0 || (parentId && parentIndex < 0))
    throw new Error('コピー元または貼り付け先が見つかりません');
  const originals = source.slice(index, includeSubtree ? subtree(source, index) : index + 1);
  const offset = (parentIndex < 0 ? -1 : target[parentIndex]!.level) + 1 - source[index]!.level;
  const associations: IO[] = [];
  const copied = originals.map((row) => {
    const action = newNativeDefinition('TaskAction', targetTaskId, { ...row.action.attributes });
    action.templateSourceId = row.action.sourceId ?? row.action.templateSourceId;
    for (const io of allOf(document))
      if (io.kind === 'TaskFunctionIO' && io.parentId === row.action.id) {
        const clone = newNativeDefinition('TaskFunctionIO', action.id, { ...io.attributes });
        clone.templateSourceId = io.sourceId ?? io.templateSourceId;
        associations.push(clone);
      }
    return { ...row, action, level: row.level + offset };
  });
  target.splice(parentIndex < 0 ? target.length : subtree(target, parentIndex), 0, ...copied);
  return {
    document: arrange(document, targetTaskId, target, associations),
    id: copied[0]!.action.id,
  };
}
export function protocolDescription(action: Action) {
  return decodeLegacyEol(action.attributes.Descriptions ?? '');
}
