import type { ModelDocument } from './application';
import { businessFlowWriteProblems, flowPair } from './modeler-business-flow';
import { importIds } from './modeler-import-common';
import { repeatsFlowBlock } from './modeler-merge-flow-repeat';
import {
  nativeDefinitionDescriptors,
  type NativeDefinition,
  type NativeDefinitionKind,
} from './native-definitions';

export const mergeBusinessKinds = {
  department: 'Department',
  'task-type': 'TaskType',
  role: 'Role',
  task: 'Task',
  flow: 'SubjectArea',
} as const;
export type MergeBusinessKind = keyof typeof mergeBusinessKinds;
type Attr = Record<string, string | undefined>;
const attrs = (entry: NativeDefinition): Attr => entry.attributes;
const visible = (entry: NativeDefinition) =>
  attrs(entry).SortKey ?? (entry.sourceId ? '' : (attrs(entry).ID ?? ''));
export function businessMergeOptions(entries: NativeDefinition[]) {
  return (
    Object.entries(mergeBusinessKinds) as [MergeBusinessKind, NativeDefinitionKind][]
  ).flatMap(([kind, native]) =>
    entries
      .filter((entry) => entry.kind === native)
      .map((entry, index) => ({
        kind,
        index,
        code: visible(entry),
        name: attrs(entry).Name ?? '',
      })),
  );
}
function unique<T>(matches: T[], label: string) {
  if (matches.length > 1) throw new Error(`照合先が重複しています: ${label}`);
  return matches[0];
}
function required<T>(value: T | undefined, label: string) {
  if (value === undefined || value === '') throw new Error(`照合先がありません: ${label}`);
  return value;
}

/** Flow node and line IDs have no cross-document meaning. Append mapped topology
 * rather than guessing matches or replacing destination-only content. */
export function mergeBusinessDefinitions(input: {
  source: NativeDefinition[];
  draft: ModelDocument;
  selected: ReadonlySet<string>;
  nextId: () => string;
  checkSource: (entry: NativeDefinition, allowed: readonly string[]) => void;
  functionIO: (functionId: string, ioId: string) => string;
  change: (kind: string, code: string, id: string, old?: unknown) => void;
  warn: (message: string) => void;
}) {
  const { source, draft, selected, nextId, checkSource, functionIO, change, warn } = input;
  let entries = [...(draft.nativeDefinitions?.entries ?? [])];
  const allocate = (kind: NativeDefinitionKind) =>
    importIds(entries.filter((e) => e.kind === kind).flatMap((e) => attrs(e).ID ?? []));
  const lookup = (
    pool: NativeDefinition[],
    kind: NativeDefinitionKind,
    attr: (item: NativeDefinition) => string | undefined,
    value: string,
  ) =>
    unique(
      pool.filter((e) => e.kind === kind && e.parentId === '$system' && attr(e) === value),
      `${kind} ${value}`,
    );
  const visibleMatch = (entry: NativeDefinition) => {
    const code = required(visible(entry), entry.kind + ' 可視 ID');
    lookup(source, entry.kind, visible, code);
    return lookup(entries, entry.kind, visible, code);
  };
  const idOf = (entry: NativeDefinition, pool: NativeDefinition[]) => {
    const id = required(attrs(entry).ID, entry.kind + ' 内部 ID');
    lookup(pool, entry.kind, (item) => attrs(item).ID, id);
    return id;
  };
  const mapped = (kind: NativeDefinitionKind, id?: string) =>
    !id
      ? ''
      : idOf(
          required(
            visibleMatch(
              required(
                lookup(source, kind, (item) => attrs(item).ID, id),
                `${kind} 元 ${id}`,
              ),
            ),
            `${kind} 宛先 ${id}`,
          ),
          entries,
        );
  const put = (entry: NativeDefinition, parentId: string, patch: Attr, old?: NativeDefinition) => {
    checkSource(entry, nativeDefinitionDescriptors[entry.kind].children);
    if (entry.templateSourceId) throw new Error('テンプレート付き定義は未対応です: ' + entry.kind);
    const value = {
      kind: entry.kind,
      id: old?.id ?? nextId(),
      parentId,
      ...(old?.sourceId ? { sourceId: old.sourceId } : {}),
      attributes: { ...old?.attributes, ...entry.attributes, ...patch },
    } as NativeDefinition;
    entries = old ? entries.map((item) => (item === old ? value : item)) : [...entries, value];
    return value;
  };
  const children = (pool: NativeDefinition[], parent: string) =>
    pool.filter((e) => e.parentId === parent);
  const matchChild = (
    parent: string,
    kind: NativeDefinitionKind,
    key: (e: NativeDefinition) => string,
    value: string,
  ) =>
    unique(
      children(entries, parent).filter((e) => e.kind === kind && key(e) === value),
      `${kind} ${value}`,
    );
  for (const [kind, type] of Object.entries(mergeBusinessKinds)) {
    const next = allocate(type);
    for (const [index, entry] of source.filter((e) => e.kind === type).entries()) {
      if (!selected.has(`${kind}:${index}`)) continue;
      idOf(entry, source);
      const old = visibleMatch(entry);
      const id = old ? idOf(old, entries) : next();
      const code = visible(entry);
      const patch: Attr = { ID: id, SortKey: code };
      if (entry.kind === 'Role')
        patch.DepartmentID = mapped('Department', entry.attributes.DepartmentID);
      if (entry.kind === 'Task') {
        patch.RoleID = mapped('Role', entry.attributes.RoleID);
        patch.TaskTypeID = mapped('TaskType', entry.attributes.TaskTypeID);
        if (old && (attrs(old).RoleID || '') !== patch.RoleID)
          throw new Error('同じ業務 ID が別の職種にあります: ' + code);
      }
      const localParts = entry.kind === 'SubjectArea' && old ? children(entries, old.id) : [];
      if (localParts.length && old) {
        for (const name of ['BoundaryPosition', 'BoundarySize', 'BoundarySetting'] as const)
          patch[name] = attrs(old)[name] ?? '';
      }
      const owner = put(entry, '$system', patch, old);
      const parts = children(source, entry.id);
      if (entry.kind === 'Task') {
        const sort = (e: NativeDefinition) => attrs(e).SortKey ?? '';
        for (const action of parts) {
          if (action.kind !== 'TaskAction') throw new Error('未対応の業務手順: ' + action.kind);
          unique(
            parts.filter((e) => sort(e) === sort(action)),
            '業務手順の順序 ' + sort(action),
          );
          const out = put(
            action,
            owner.id,
            {},
            matchChild(owner.id, 'TaskAction', sort, sort(action)),
          );
          const seen = new Set<string>();
          for (const link of children(source, action.id)) {
            if (link.kind !== 'TaskFunctionIO') throw new Error('未対応の手順入出力: ' + link.kind);
            const IOID = link.attributes.IOID ?? '';
            const FunctionID = functionIO(link.attributes.FunctionID ?? '', IOID);
            const key = (e: NativeDefinition) =>
              JSON.stringify([attrs(e).FunctionID, attrs(e).IOID, attrs(e).IOIDSeq ?? '']);
            const bind = { ...link, attributes: { ...link.attributes, FunctionID, IOID } };
            const code = key(bind);
            if (seen.has(code)) throw new Error('業務手順の機能入出力が重複しています: ' + code);
            seen.add(code);
            put(
              link,
              out.id,
              { FunctionID, IOID },
              matchChild(out.id, 'TaskFunctionIO', key, code),
            );
          }
        }
      }
      if (entry.kind === 'SubjectArea') {
        const appendAt = entries.length;
        const nodeId = allocate('DataflowNode');
        const lineId = allocate('DataflowLine');
        const nodes = new Map<string, string>();
        const donorNodes = parts.filter((e) => e.kind === 'DataflowNode');
        let offset = 0;
        if (localParts.length && donorNodes.length) {
          const localNodes = localParts.filter((e) => e.kind === 'DataflowNode');
          const right = localNodes.reduce((max, node) => {
            const position = required(flowPair(node.attributes.Position), '宛先ノードの位置');
            return Math.max(max, position[0] + 320);
          }, 0);
          const boundary = flowPair(old && attrs(old).BoundaryPosition);
          const size = flowPair(old && attrs(old).BoundarySize);
          const left = donorNodes.reduce(
            (min, node) =>
              Math.min(
                min,
                required(flowPair(node.attributes.Position), '取り込むノードの位置')[0],
              ),
            Infinity,
          );
          offset = Math.max(
            0,
            Math.max(right, boundary && size ? boundary[0] + size[0] + 40 : 0) - left,
          );
        }
        for (const node of donorNodes) {
          const sourceId = required(node.attributes.ID, '業務フロー ノード ID');
          if (nodes.has(sourceId)) throw new Error('重複したノード ID: ' + sourceId);
          const ID = nodeId();
          nodes.set(sourceId, ID);
          put(node, owner.id, {
            ID,
            // Native implicit first slide must be explicit for newly authored entries.
            SlideNumber: node.attributes.SlideNumber ?? '1',
            ...(offset
              ? {
                  Position: (() => {
                    const [x, y] = required(
                      flowPair(node.attributes.Position),
                      '取り込むノードの位置',
                    );
                    return `${x + offset},${y}`;
                  })(),
                }
              : {}),
            RoleID: mapped('Role', node.attributes.RoleID),
            TaskID: mapped('Task', node.attributes.TaskID),
          });
        }
        const lines = new Set<string>();
        for (const line of parts.filter((e) => e.kind === 'DataflowLine')) {
          const sourceId = required(line.attributes.ID, '業務フロー 矢印 ID');
          if (lines.has(sourceId)) throw new Error('重複した矢印 ID: ' + sourceId);
          lines.add(sourceId);
          put(line, owner.id, {
            ID: lineId(),
            SlideNumber: line.attributes.SlideNumber ?? '1',
            NodeID1: required(nodes.get(line.attributes.NodeID1 ?? ''), '矢印の始点'),
            NodeID2: required(nodes.get(line.attributes.NodeID2 ?? ''), '矢印の終点'),
          });
        }
        const appended = entries.slice(appendAt);
        if (repeatsFlowBlock(localParts, appended)) {
          entries = entries.slice(0, appendAt);
          warn(`業務フロー ${code}: 直前の取り込みと同じ図形・矢印は追記しません。`);
        } else if (appended.length) {
          const flowMergeBatch = { id: appended[0]!.id, size: appended.length };
          entries = [
            ...entries.slice(0, appendAt),
            ...appended.map((part) => ({ ...part, flowMergeBatch })),
          ];
          if (localParts.length)
            warn(
              `業務フロー ${code}: 宛先の境界と図形を保持し、元のスライド順のまま右側に追記します。長いラベルなどの重なりは編集してください。`,
            );
        }
      }
      change(type, code, id, old);
    }
  }
  const result: ModelDocument = { ...draft, nativeDefinitions: { format: 1, entries } };
  const issues = businessFlowWriteProblems(draft, result);
  if (issues.length) throw new Error('業務フロー: ' + issues.join(' / '));
  return result;
}
