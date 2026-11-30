import { modelDocumentSchema, type ModelDocument } from './application';
import { assertProcedureIOUnreferenced, procedureIOs } from './modeler-procedure-links';
import { resolveFunctionTarget } from './modeler-function-links';
import {
  nativeDefinitionDescriptors,
  nativeDefinitionsOf,
  type NativeDefinition,
} from './native-definitions';
import type { XmlNode } from './legacy';

export const nativeIOKinds = ['IOPanel', 'IOSpool', 'IOWebPage', 'IOTable'] as const;
const isIO = (kind: string) => nativeIOKinds.some((value) => value === kind);
const anchor = (fn: ModelDocument['functions'][number]) =>
  fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
const attrs = (entry: NativeDefinition) => entry.attributes as Record<string, string | undefined>;

export function modelerNativeStructure(
  document: ModelDocument,
  id: string,
  operation: { direction: -1 | 1 } | { functionId: string },
): ModelDocument {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます。');
  const entries = [...nativeDefinitionsOf(document).entries];
  const index = entries.findIndex((item) => item.id === id);
  const entry = entries[index];
  if (!entry) throw new Error('構造編集の対象が見つかりません。');
  if ('functionId' in operation) {
    if (!isIO(entry.kind)) throw new Error('親の変更は機能入出力のみに対応しています。');
    const sourceIndex = document.functions.findIndex((fn) => anchor(fn) === entry.parentId);
    if (document.functions.filter((fn) => anchor(fn) === entry.parentId).length !== 1)
      throw new Error('移動元の機能が存在しないか曖昧です。');
    assertProcedureIOUnreferenced(document, sourceIndex, entry.id);
    const target = resolveFunctionTarget(document, operation.functionId);
    if (target.status !== 'found') throw new Error('移動先の機能が存在しないか曖昧です。');
    const parentId = anchor(document.functions[target.index]!);
    if (document.functions.filter((fn) => anchor(fn) === parentId).length !== 1)
      throw new Error('移動先の機能が曖昧です。');
    if (entry.parentId === parentId) return document;
    const ioId = attrs(entry).ID;
    const siblings = procedureIOs(document, target.index);
    if (!ioId || siblings.some((io) => io.attributes.ID === ioId))
      throw new Error('移動先では入出力IDが重複します。');
    const sortKey = attrs(entry).SortKey;
    if (sortKey && siblings.some((io) => io.attributes.SortKey === sortKey))
      throw new Error('移動先では入出力の順序が重複します。先に順序を変更してください。');
    const claims = (attributes: Record<string, string | undefined>) =>
      attributes.FunctionID === operation.functionId && attributes.IOID === ioId;
    const managed = new Set(entries.flatMap((item) => item.sourceId ?? []));
    const walk = (node: XmlNode): boolean =>
      (!managed.has(node.id) && claims(node.attributes)) || node.children.some(walk);
    if (
      entries.some((item) => item.kind === 'TaskFunctionIO' && claims(item.attributes)) ||
      (document.sourceTree && walk(JSON.parse(document.sourceTree) as XmlNode))
    )
      throw new Error('移動先の未解決の手順参照をこの入出力に割り当てることはできません。');
    entries[index] = { ...entry, parentId };
  } else {
    // Parent-dependent semantics are handled by their specialized editors.
    if (isIO(entry.kind) || ['TaskAction', 'DataflowNode', 'DataflowLine'].includes(entry.kind))
      throw new Error('この要素の順序には専用の設計編集を使用してください。');
    const siblings = entries.filter(
      (item) => item.kind === entry.kind && item.parentId === entry.parentId,
    );
    const bySort = (
      nativeDefinitionDescriptors[entry.kind].attributes as readonly string[]
    ).includes('SortKey');
    if (bySort) {
      const keys = siblings.map((item) => attrs(item).SortKey);
      if (
        keys.some((key) => !key || !/^\d{1,5}$/.test(key) || key.startsWith('999')) ||
        new Set(keys).size !== keys.length
      )
        throw new Error('有効で一意な非予約の順序が必要です。');
      siblings.sort((a, b) => (attrs(a).SortKey! < attrs(b).SortKey! ? -1 : 1));
    }
    const other = siblings[siblings.indexOf(entry) + operation.direction];
    if (!other) throw new Error('これ以上移動できません。');
    const otherIndex = entries.indexOf(other);
    if (bySort) {
      entries[index] = {
        ...entry,
        attributes: { ...entry.attributes, SortKey: attrs(other).SortKey },
      } as NativeDefinition;
      entries[otherIndex] = {
        ...other,
        attributes: { ...other.attributes, SortKey: attrs(entry).SortKey },
      } as NativeDefinition;
    } else [entries[index], entries[otherIndex]] = [other, entry];
  }
  return modelDocumentSchema.parse({ ...document, nativeDefinitions: { format: 1, entries } });
}
