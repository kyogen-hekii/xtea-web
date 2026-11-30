import {
  nativeDefinitionsOf,
  nativeIOKinds,
  type ModelDocument,
  type ScanAddress,
} from '@xtea/model';

type Target =
  | { kind: 'Role' | 'Task'; id: string; action?: string }
  | { kind: 'Function'; index: number; io?: string; field?: string };

export function modelerScanEditorTarget(
  document: ModelDocument,
  address: ScanAddress,
): Target | undefined {
  if (document.kind !== 'design' || address.collection !== 'nativeDefinitions') return;
  const entries = nativeDefinitionsOf(document).entries;
  const entry = entries.find(({ id }) => id === address.ids[0]);
  if (!entry) return;
  if (entry.kind === 'Role' || entry.kind === 'Task') return { kind: entry.kind, id: entry.id };
  const parent = entries.find(({ id }) => id === entry.parentId);
  const action =
    entry.kind === 'TaskAction' ? entry : parent?.kind === 'TaskAction' ? parent : undefined;
  if (action) return { kind: 'Task', id: action.parentId, action: action.id };
  const isIO = (kind: string) => nativeIOKinds.some((value) => value === kind);
  const io = isIO(entry.kind) ? entry : parent && isIO(parent.kind) ? parent : undefined;
  const anchor = io?.parentId ?? (entry.kind === 'FunctionUsedByThis' ? entry.parentId : undefined);
  if (!anchor) return;
  const indices = document.functions.flatMap((fn, index) =>
    anchor === (fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`)
      ? [index]
      : [],
  );
  if (indices.length === 1)
    return {
      kind: 'Function',
      index: indices[0]!,
      io: io?.id,
      field: entry.kind === 'IOTableField' ? entry.attributes.FieldID : undefined,
    };
}
