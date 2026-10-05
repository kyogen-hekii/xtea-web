import { modelDocumentSchema, type ModelDocument } from './application';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';

type Call = Extract<NativeDefinition, { kind: 'FunctionUsedByThis' }>;
const editable = (document: ModelDocument) => {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ呼出関係を編集できます');
};
/** Read-only hierarchy and subsystem metrics are also available for runtime definitions. */
const parent = (document: ModelDocument, index: number) => {
  const fn = document.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  if (
    document.functions.filter(
      (item) =>
        (item.sourceNodeId ? `source-function:${item.sourceNodeId}` : `function:${item.id}`) ===
        anchor,
    ).length !== 1
  )
    throw new Error('機能の元定義が曖昧です');
  return anchor;
};
export type FunctionTarget =
  | { status: 'found'; index: number }
  | { status: 'missing' | 'ambiguous' };
export function resolveFunctionTarget(document: ModelDocument, id: string): FunctionTarget {
  const matches = document.functions.flatMap((fn, index) => (fn.id === id ? [index] : []));
  return matches.length === 1
    ? { status: 'found', index: matches[0]! }
    : { status: matches.length ? 'ambiguous' : 'missing' };
}
export function functionCalls(document: ModelDocument, index: number) {
  const anchor = parent(document, index);
  return nativeDefinitionsOf(document)
    .entries.filter(
      (entry): entry is Call => entry.kind === 'FunctionUsedByThis' && entry.parentId === anchor,
    )
    .sort((a, b) => {
      const left = a.attributes.SortKey ?? '',
        right = b.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map((entry) => ({
      entry,
      target: resolveFunctionTarget(document, entry.attributes.FunctionID ?? ''),
    }));
}
/** Reorder only the selected owner's calls; retain identity and unknown source attributes. */
export function changeFunctionCall(
  document: ModelDocument,
  index: number,
  entryId: string | undefined,
  functionId: string,
  launchEvent: string,
): ModelDocument {
  editable(document);
  const anchor = parent(document, index);
  if (!functionId || resolveFunctionTarget(document, functionId).status !== 'found')
    throw new Error('呼出先の機能IDが存在しないか曖昧です');
  if (!isNativeXmlText(launchEvent) || launchEvent.length > 20000)
    throw new Error('起動イベントに無効な文字があります');
  const all = nativeDefinitionsOf(document).entries;
  const old = entryId
    ? all.find(
        (entry): entry is Call =>
          entry.kind === 'FunctionUsedByThis' && entry.id === entryId && entry.parentId === anchor,
      )
    : undefined;
  if (entryId && !old) throw new Error('呼出関係が見つかりません');
  if (
    all.some(
      (entry) =>
        entry.kind === 'FunctionUsedByThis' &&
        entry.parentId === anchor &&
        entry.id !== entryId &&
        entry.attributes.FunctionID === functionId,
    )
  )
    throw new Error('同じ機能への呼出関係が既にあります');
  // Modeler.java:25535–25552 compares every existing SortKey numerically, regardless
  // of the string sort used when displaying the list. Do not infer the maximum from
  // the last visible row (mixed-width imported keys need not sort numerically).
  let maximum = 0;
  if (!old)
    for (const entry of all) {
      if (entry.kind !== 'FunctionUsedByThis' || entry.parentId !== anchor) continue;
      const key = entry.attributes.SortKey ?? '';
      if (!/^[+-]?\d+$/.test(key)) continue; // Preserve malformed imported keys; do not rewrite them.
      const value = Number(key);
      if (!Number.isSafeInteger(value) || value > Number.MAX_SAFE_INTEGER - 10)
        throw new Error('一覧順の値が大きすぎます');
      maximum = Math.max(maximum, value);
    }
  const added = old
    ? undefined
    : newNativeDefinition('FunctionUsedByThis', anchor, {
        FunctionID: functionId,
        LaunchEvent: launchEvent,
        SortKey: String(maximum + 10).padStart(4, '0'),
      });
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: old
        ? all.map((entry) =>
            entry.id === old.id
              ? {
                  ...old,
                  attributes: {
                    ...old.attributes,
                    FunctionID: functionId,
                    LaunchEvent: launchEvent,
                  },
                }
              : entry,
          )
        : [...all, added!],
    },
  });
}
export function removeFunctionCall(
  document: ModelDocument,
  index: number,
  entryId: string,
): ModelDocument {
  editable(document);
  const call = functionCalls(document, index).find(({ entry }) => entry.id === entryId);
  if (!call) throw new Error('呼出関係が見つかりません');
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: nativeDefinitionsOf(document).entries.filter((entry) => entry.id !== entryId),
    },
  });
}
export function moveFunctionCall(
  document: ModelDocument,
  index: number,
  entryId: string,
  delta: -1 | 1,
): ModelDocument {
  editable(document);
  const calls = functionCalls(document, index).map(({ entry }) => entry);
  const position = calls.findIndex((entry) => entry.id === entryId);
  if (position < 0 || position + delta < 0 || position + delta >= calls.length)
    throw new Error('呼出関係を移動できません');
  [calls[position], calls[position + delta]] = [calls[position + delta]!, calls[position]!];
  const keys = new Map(calls.map((entry, i) => [entry.id, String((i + 1) * 10).padStart(4, '0')]));
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: nativeDefinitionsOf(document).entries.map((entry) =>
        keys.has(entry.id)
          ? { ...entry, attributes: { ...entry.attributes, SortKey: keys.get(entry.id)! } }
          : entry,
      ),
    },
  });
}
export function functionCallers(document: ModelDocument, index: number) {
  const target = document.functions[index];
  if (!target) throw new Error('機能が見つかりません');
  return nativeDefinitionsOf(document)
    .entries.filter(
      (entry): entry is Call =>
        entry.kind === 'FunctionUsedByThis' && entry.attributes.FunctionID === target.id,
    )
    .map((entry) => ({
      entry,
      targetStatus: resolveFunctionTarget(document, target.id).status,
      owners: document.functions.flatMap((fn, i) =>
        (fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`) ===
        entry.parentId
          ? [i]
          : [],
      ),
    }));
}
export function functionTaskUses(document: ModelDocument, index: number) {
  const fn = document.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  const all = nativeDefinitionsOf(document).entries;
  const anchor = parent(document, index);
  const io = all.filter(
    (entry) =>
      entry.parentId === anchor &&
      ['IOPanel', 'IOWebPage', 'IOSpool', 'IOTable'].includes(entry.kind),
  );
  return all
    .filter(
      (entry): entry is Extract<NativeDefinition, { kind: 'TaskFunctionIO' }> =>
        entry.kind === 'TaskFunctionIO' && entry.attributes.FunctionID === fn.id,
    )
    .map((entry) => {
      const ioId = entry.attributes.IOID ?? '';
      const matches = io.filter((item) => 'ID' in item.attributes && item.attributes.ID === ioId);
      const association =
        ioId === '0'
          ? '機能定義'
          : matches.length === 1
            ? `${matches[0]!.kind} (${ioId})`
            : matches.length
              ? `曖昧な入出力 (${ioId})`
              : `不明な入出力 (${ioId || 'IDなし'})`;
      const action = all.find((item) => item.id === entry.parentId && item.kind === 'TaskAction');
      const task =
        action && all.find((item) => item.id === action.parentId && item.kind === 'Task');
      const roleMatches = all.filter(
        (item) =>
          item.kind === 'Role' &&
          item.attributes.ID === (task?.kind === 'Task' ? task.attributes.RoleID : ''),
      );
      return {
        entry,
        action,
        targetStatus: resolveFunctionTarget(document, fn.id).status,
        ioStatus:
          ioId === '0'
            ? 'function'
            : matches.length === 1
              ? 'found'
              : matches.length
                ? 'ambiguous'
                : 'missing',
        task: task?.kind === 'Task' ? task : undefined,
        role: roleMatches.length === 1 ? roleMatches[0] : undefined,
        association,
      };
    });
}
export type CallBranch = {
  id: string;
  name: string;
  group: string;
  event: string;
  recursive: boolean;
  truncated?: boolean;
  children: CallBranch[];
  index?: number;
  status?: 'missing' | 'ambiguous';
};
export function functionCallHierarchy(document: ModelDocument): CallBranch[] {
  const edges = document.functions.map((_, index) => functionCalls(document, index));
  const incoming = new Set(
    edges.flat().flatMap(({ target }) => (target.status === 'found' ? [target.index] : [])),
  );
  let budget = 10000;
  const seen = new Set<number>();
  const build = (index: number, event: string, path: Set<number>): CallBranch => {
    const fn = document.functions[index]!;
    const recursive = path.has(index);
    const truncated = !recursive && (budget-- <= 0 || path.size >= 128);
    if (!recursive) seen.add(index);
    return {
      id: fn.id,
      name: fn.name,
      group: fn.group,
      event,
      index,
      recursive,
      truncated,
      children:
        recursive || truncated
          ? []
          : edges[index]!.map(({ entry, target }) =>
              target.status === 'found'
                ? build(target.index, entry.attributes.LaunchEvent ?? '', new Set([...path, index]))
                : {
                    id: entry.attributes.FunctionID ?? '',
                    name: '',
                    group: '',
                    event: entry.attributes.LaunchEvent ?? '',
                    recursive: false,
                    status: target.status,
                    children: [],
                  },
            ),
    };
  };
  const order = document.functions
    .map((_, i) => i)
    .sort((a, b) => {
      const left = document.functions[a]!.attributes.SortKey ?? '',
        right = document.functions[b]!.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : a - b;
    });
  const result = order.filter((i) => !incoming.has(i)).map((i) => build(i, '', new Set()));
  for (const i of order) if (!seen.has(i)) result.push(build(i, '', new Set()));
  return result;
}
export function externalFunctionUses(document: ModelDocument, group: string) {
  return document.functions.flatMap((fn, index) =>
    fn.group === group
      ? functionCalls(document, index)
          .filter(
            ({ target }) =>
              target.status !== 'found' || document.functions[target.index]!.group !== group,
          )
          .map((call) => ({ caller: index, ...call }))
      : [],
  );
}
