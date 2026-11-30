import { modelDocumentSchema, type ModelDocument } from './application';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  projectNativeDefinitions,
  type NativeDefinition,
} from './native-definitions';
import { protocolOf } from './modeler-protocol';
import { ioDescription } from './modeler-io-presentation';
import type { XmlNode } from './legacy';
import { resolveFunctionTarget, type FunctionTarget } from './modeler-function-links';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';

type Association = Extract<NativeDefinition, { kind: 'TaskFunctionIO' }>;
export type ProcedureIO = Extract<
  NativeDefinition,
  { kind: 'IOPanel' | 'IOWebPage' | 'IOSpool' | 'IOTable' }
>;
export type ProcedureTarget = {
  function: FunctionTarget;
  io:
    | { status: 'found'; entry: ProcedureIO }
    | { status: 'missing' | 'ambiguous' }
    | { status: 'function' };
};
const ioKinds = new Set(['IOPanel', 'IOWebPage', 'IOSpool', 'IOTable']);

/** A business IOID resolves within exactly one Function, across all four IO kinds. */
export function procedureIOs(document: ModelDocument, functionIndex: number): ProcedureIO[] {
  const fn = document.functions[functionIndex];
  if (!fn) throw new Error('機能が見つかりません');
  const anchor = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  return nativeDefinitionsOf(document)
    .entries.filter(
      (entry): entry is ProcedureIO => ioKinds.has(entry.kind) && entry.parentId === anchor,
    )
    .sort((a, b) => {
      const left = a.attributes.SortKey ?? '',
        right = b.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
}
/** IO editors must call this before changing an ID or deleting an IO. Task references are business IDs,
 * so a canonical IO node cannot be safely renamed/deleted while one is used. Unknown source references
 * outside projected paths are counted too; never silently retarget imported data. */
export function assertProcedureIOUnreferenced(
  document: ModelDocument,
  functionIndex: number,
  ioEntryId: string,
): void {
  const fn = document.functions[functionIndex];
  const io = procedureIOs(document, functionIndex).find((entry) => entry.id === ioEntryId);
  if (!fn || !io) throw new Error('入出力が見つかりません');
  const id = io.attributes.ID;
  if (
    !fn.id ||
    resolveFunctionTarget(document, fn.id).status !== 'found' ||
    !id ||
    procedureIOs(document, functionIndex).filter((entry) => entry.attributes.ID === id).length !== 1
  )
    throw new Error('入出力の参照先が曖昧です');
  if (
    nativeDefinitionsOf(document).entries.some(
      (entry) =>
        entry.kind === 'TaskFunctionIO' &&
        entry.attributes.FunctionID === fn.id &&
        entry.attributes.IOID === id,
    )
  )
    throw new Error('参照されている入出力IDは変更・削除できません');
  if (document.sourceTree) {
    const tree = JSON.parse(document.sourceTree) as XmlNode;
    const managed = new Set(projectNativeDefinitions(tree).entries.map((entry) => entry.sourceId));
    const walk = (node: XmlNode): boolean =>
      (!managed.has(node.id) &&
        node.attributes.FunctionID === fn.id &&
        node.attributes.IOID === id) ||
      node.children.some(walk);
    if (walk(tree)) throw new Error('参照されている入出力IDは変更・削除できません');
  }
}
export function moveProcedureIO(
  document: ModelDocument,
  functionIndex: number,
  ioId: string,
  delta: -1 | 1,
) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  const siblings = procedureIOs(document, functionIndex);
  const index = siblings.findIndex((item) => item.id === ioId);
  const item = siblings[index];
  const other = siblings[index + delta];
  if (!item || !other) throw new Error('入出力をこれ以上移動できません。');
  const keys = siblings.map(({ attributes }) => attributes.SortKey);
  if (keys.some((key) => !key || !/^\d{1,4}$/.test(key)) || new Set(keys).size !== keys.length)
    throw new Error('順序が空欄・不正・重複しています。各入出力の一覧順を先に修正してください。');
  const order = new Map([
    [item.id, other.attributes.SortKey!],
    [other.id, item.attributes.SortKey!],
  ]);
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: nativeDefinitionsOf(document).entries.map((entry) =>
        order.has(entry.id)
          ? { ...entry, attributes: { ...entry.attributes, SortKey: order.get(entry.id)! } }
          : entry,
      ),
    },
  });
}

export function procedureIOFields(document: ModelDocument, io: ProcedureIO): NativeDefinition[] {
  const kind = `${io.kind}Field`;
  return nativeDefinitionsOf(document)
    .entries.filter((entry) => entry.kind === kind && entry.parentId === io.id)
    .sort((a, b) => {
      const left = 'SortKey' in a.attributes ? (a.attributes.SortKey ?? '') : '';
      const right = 'SortKey' in b.attributes ? (b.attributes.SortKey ?? '') : '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
}
export function procedureIOName(entry: ProcedureIO): string {
  return (
    (entry.kind === 'IOTable' ? entry.attributes.NameExtension : entry.attributes.Name) ||
    entry.attributes.ID ||
    '名称なし'
  );
}
export function resolveProcedureTarget(
  document: ModelDocument,
  functionId: string,
  ioId: string,
): ProcedureTarget {
  const fn = functionId
    ? resolveFunctionTarget(document, functionId)
    : { status: 'missing' as const };
  if (ioId === '0') return { function: fn, io: { status: 'function' } };
  if (fn.status !== 'found') return { function: fn, io: { status: 'missing' } };
  const matches = ioId
    ? procedureIOs(document, fn.index).filter((entry) => entry.attributes.ID === ioId)
    : [];
  return {
    function: fn,
    io:
      matches.length === 1
        ? { status: 'found', entry: matches[0]! }
        : { status: matches.length ? 'ambiguous' : 'missing' },
  };
}
export function procedureAssociations(document: ModelDocument, taskId: string, actionId: string) {
  if (!protocolOf(document, taskId).rows.some((row) => row.action.id === actionId))
    throw new Error('アクションが見つかりません');
  return nativeDefinitionsOf(document)
    .entries.filter(
      (entry): entry is Association =>
        entry.kind === 'TaskFunctionIO' && entry.parentId === actionId,
    )
    .sort((a, b) => {
      const left = a.attributes.SortKey ?? '',
        right = b.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map((entry) => ({
      entry,
      target: resolveProcedureTarget(
        document,
        entry.attributes.FunctionID ?? '',
        entry.attributes.IOID ?? '',
      ),
    }));
}
function owner(document: ModelDocument, taskId: string, actionId: string) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  const protocol = protocolOf(document, taskId);
  if (!protocol.rows.some((row) => row.action.id === actionId))
    throw new Error('アクションが見つかりません');
  return protocol;
}
function save(document: ModelDocument, entries: NativeDefinition[]): ModelDocument {
  return modelDocumentSchema.parse({ ...document, nativeDefinitions: { format: 1, entries } });
}
function selected(document: ModelDocument, taskId: string, actionId: string, id: string) {
  const association = procedureAssociations(document, taskId, actionId).find(
    ({ entry }) => entry.id === id,
  )?.entry;
  if (!association) throw new Error('関連が見つかりません');
  return association;
}
function sequence(others: Association[], functionId: string, ioId: string) {
  const duplicates = others.filter(
    (entry) => entry.attributes.FunctionID === functionId && entry.attributes.IOID === ioId,
  );
  if (!duplicates.length) return '';
  let max = 0;
  for (const item of duplicates) {
    const seq = item.attributes.IOIDSeq ?? '';
    if (!seq) continue;
    if (
      !/^\d+$/.test(seq) ||
      !Number.isSafeInteger(Number(seq)) ||
      Number(seq) >= Number.MAX_SAFE_INTEGER
    )
      throw new Error('IOIDSeq が不正または大きすぎます');
    max = Math.max(max, Number(seq));
  }
  return String(max + 1);
}
function reference(document: ModelDocument, functionIndex: number, ioEntryId?: string) {
  const fn = document.functions[functionIndex];
  if (!fn || !fn.id || resolveFunctionTarget(document, fn.id).status !== 'found')
    throw new Error('機能IDが存在しないか曖昧です');
  if (!ioEntryId) return { functionId: fn.id, ioId: '0' };
  const io = procedureIOs(document, functionIndex).find((entry) => entry.id === ioEntryId);
  if (
    !io ||
    !io.attributes.ID ||
    io.attributes.ID === '0' ||
    resolveProcedureTarget(document, fn.id, io.attributes.ID).io.status !== 'found'
  )
    throw new Error('入出力IDが存在しないか曖昧です');
  return { functionId: fn.id, ioId: io.attributes.ID };
}
function maximumSortKey(entries: Association[]) {
  let maximum = 0;
  for (const entry of entries) {
    const key = entry.attributes.SortKey ?? '';
    if (!/^[+-]?\d+$/.test(key)) continue;
    const number = Number(key);
    if (!Number.isSafeInteger(number) || number > Number.MAX_SAFE_INTEGER - 10)
      throw new Error('一覧順の値が大きすぎます');
    maximum = Math.max(maximum, number);
  }
  return String(maximum + 10).padStart(4, '0');
}
/** Append or replace an association by canonical identity. Replacing keeps its instructions and unknown provenance. */
export function attachProcedureTool(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  functionIndex: number,
  ioEntryId?: string,
  replaceId?: string,
): ModelDocument {
  owner(document, taskId, actionId);
  const { functionId, ioId } = reference(document, functionIndex, ioEntryId);
  const all = nativeDefinitionsOf(document).entries;
  const entries = procedureAssociations(document, taskId, actionId).map(({ entry }) => entry);
  const old = replaceId ? selected(document, taskId, actionId, replaceId) : undefined;
  // Modeler.java 26065–26137: Shift-replace updates FunctionID/IOID in place, leaving
  // IOIDSeq (even a malformed imported value), SortKey and Operations untouched.
  if (old)
    return save(
      document,
      all.map((entry) =>
        entry.id === old.id
          ? { ...old, attributes: { ...old.attributes, FunctionID: functionId, IOID: ioId } }
          : entry,
      ),
    );
  return save(document, [
    ...all,
    newNativeDefinition('TaskFunctionIO', actionId, {
      FunctionID: functionId,
      IOID: ioId,
      IOIDSeq: sequence(entries, functionId, ioId),
      SortKey: maximumSortKey(entries),
      Operations: '',
    }),
  ]);
}
export function editProcedureOperations(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  id: string,
  operations: string,
): ModelDocument {
  owner(document, taskId, actionId);
  const old = selected(document, taskId, actionId, id);
  if (operations.length > 5_000_000 || !isNativeXmlText(operations))
    throw new Error('XMLで使用できない文字または長すぎる値です');
  return save(
    document,
    nativeDefinitionsOf(document).entries.map((entry) =>
      entry.id === old.id
        ? { ...old, attributes: { ...old.attributes, Operations: encodeLegacyEol(operations) } }
        : entry,
    ),
  );
}
export function detachProcedureTool(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  id: string,
): ModelDocument {
  owner(document, taskId, actionId);
  selected(document, taskId, actionId, id);
  return save(
    document,
    nativeDefinitionsOf(document).entries.filter((entry) => entry.id !== id),
  );
}
export function moveProcedureTool(
  document: ModelDocument,
  taskId: string,
  actionId: string,
  id: string,
  delta: -1 | 1,
): ModelDocument {
  owner(document, taskId, actionId);
  const entries = procedureAssociations(document, taskId, actionId).map(({ entry }) => entry);
  const position = entries.findIndex((entry) => entry.id === id);
  if (position < 0 || position + delta < 0 || position + delta >= entries.length)
    throw new Error('関連を移動できません');
  [entries[position], entries[position + delta]] = [entries[position + delta]!, entries[position]!];
  const keys = new Map(
    entries.map((entry, index) => [entry.id, String((index + 1) * 10).padStart(4, '0')]),
  );
  return save(
    document,
    nativeDefinitionsOf(document).entries.map((entry) =>
      keys.has(entry.id)
        ? ({
            ...entry,
            attributes: { ...entry.attributes, SortKey: keys.get(entry.id)! },
          } as NativeDefinition)
        : entry,
    ),
  );
}
export const procedureOperations = (entry: Association) =>
  decodeLegacyEol(entry.attributes.Operations ?? '');
export function procedureDescription(document: ModelDocument, target: ProcedureTarget): string {
  if (target.function.status !== 'found') return '';
  if (target.io.status === 'function')
    return decodeLegacyEol(document.functions[target.function.index]!.description);
  if (target.io.status !== 'found') return '';
  return ioDescription(target.io.entry.attributes.Descriptions ?? '').description;
}
