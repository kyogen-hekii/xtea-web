import {
  modelDocumentSchema,
  validateApplication,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
} from './application';
import { hydrateFieldIdentities } from './modeler-fields';
import {
  hydrateRuntimeKeyIdentities,
  nativeReferenceOrder,
  runtimeKeyFieldTokens,
} from './reference-editing';
import { recordDeletedDefinitionSources } from './definition-source';
import type { SqlCompatibilityContext } from './sql-compatibility-context';
import type { XmlNode } from './legacy';

export type XeafSelection = { tables: string[]; functions: string[]; group: string };
const signature = (value: unknown) => JSON.stringify(value);
const keyName = (key: ModelTable['keys'][number]) =>
  signature([key.type, runtimeKeyFieldTokens(key)]);
const refName = (ref: ModelTable['references'][number]) => signature([ref.target, ref.alias]);
const pk = (table: ModelTable) => table.keys.filter((key) => key.type === 'PK');
const keys = (table: ModelTable) => pk(table).map((key) => key.fields);

function unique<T>(items: readonly T[], id: (item: T) => string, label: string) {
  if (new Set(items.map(id)).size !== items.length)
    throw new Error(label + ': IDまたは照合キーが重複しています。');
}

function merge<T>(before: T[], incoming: T[], key: (item: T) => string, replace = true): T[] {
  const lookup = new Map(incoming.map((item) => [key(item), item]));
  const result = before.map((item) => {
    const replacement = lookup.get(key(item));
    lookup.delete(key(item));
    return replace ? (replacement ?? item) : item;
  });
  return [...result, ...lookup.values()];
}

// Native node IDs are local to an XML file. Do not attach an incoming projected owner to
// the destination's identically numbered node (or import arbitrary engine-internal XML).
function detach<T>(value: T): T {
  if (Array.isArray(value)) return value.map(detach) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([name]) => name !== 'sourceNodeId' && name !== 'editorIdentity')
      .map(([name, entry]) => [name, name === 'attributes' ? entry : detach(entry)]),
  ) as T;
}

function detachFunction(fn: ModelFunction): ModelFunction {
  const result = detach(fn);
  const ids = new Map<string, string>();
  for (const tab of result.tabs ?? []) {
    const id = 'merge:' + crypto.randomUUID();
    ids.set(tab.id, id);
    tab.id = id;
  }
  for (const field of result.fields)
    if (field.tab && ids.has(field.tab)) field.tab = ids.get(field.tab)!;
  for (const item of [
    ...result.scripts,
    ...result.details,
    ...(result.phrases ?? []),
    ...result.details.flatMap((detail) => detail.scripts),
  ])
    item.id = 'merge:' + crypto.randomUUID();
  return result;
}

function sourceNodes(owner: ModelTable | ModelFunction) {
  const ids = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      for (const [name, entry] of Object.entries(value)) {
        if (name === 'sourceNodeId' && typeof entry === 'string') ids.add(entry);
        else if (name !== 'attributes') visit(entry);
      }
    }
  };
  visit(owner);
  const byId =
    'keys' in owner
      ? [...owner.keys, ...owner.references, ...owner.scripts]
      : [...owner.scripts, ...owner.details.flatMap((detail) => detail.scripts)];
  for (const item of byId) if (item.id) ids.add(item.id);
  return ids;
}

function requireProjected(owner: ModelTable | ModelFunction, root?: XmlNode) {
  if (!root) return;
  const node = root.children.find((item) => item.id === owner.sourceNodeId);
  if (!node || !node.attributes.ID) throw new Error(owner.id + ': 元定義のIDを解決できません。');
  const ids = sourceNodes(owner);
  const visit = (child: XmlNode) => {
    if (
      !ids.has(child.id) ||
      (child.text.trim() && (child.name !== 'Script' || child.attributes.Text)) ||
      child.content?.some((part) => typeof part !== 'string' && !('nodeId' in part))
    )
      throw new Error(owner.id + ': 選択マージ非対応の原本構造: ' + child.path);
    child.children.forEach(visit);
  };
  visit(node);
}

export function previewXeafMerge(
  destination: ModelDocument,
  source: ModelDocument,
  selection: XeafSelection,
  context?: SqlCompatibilityContext | null,
) {
  const diagnostics: string[] = [];
  const changes: { path: string; before: string; after: string }[] = [];
  const addDiff = (path: string, before: unknown, after: unknown) => {
    if (signature(before) !== signature(after))
      changes.push({
        path,
        before: JSON.stringify(before, null, 2) ?? '（なし）',
        after: JSON.stringify(after, null, 2) ?? '（なし）',
      });
  };
  try {
    if (destination.kind !== 'runtime' || source.kind !== 'runtime')
      throw new Error('実行定義を選択してください。');
    if (
      (selection.group || destination.groups.length) &&
      destination.groups.filter((group) => group.id === selection.group).length !== 1
    )
      throw new Error('取込先のサブシステムが見つからないか重複しています。');
    if (!selection.tables.length && !selection.functions.length)
      throw new Error('取り込む定義を選択してください。');
    unique(selection.tables, (id) => id, '選択テーブル');
    unique(selection.functions, (id) => id, '選択機能');
    const root = source.sourceTree ? (JSON.parse(source.sourceTree) as XmlNode) : undefined;
    const next = structuredClone(hydrateRuntimeKeyIdentities(hydrateFieldIdentities(destination)));
    const prospectiveTables = new Set([...next.tables.map((item) => item.id), ...selection.tables]);
    const target = <T extends { id: string }>(items: T[], id: string, required: boolean) => {
      const matches = items.filter((item) => item.id === id);
      if (matches.length > 1 || (required && !matches.length))
        throw new Error(id + ': 選択したIDが見つからないか重複しています。');
      return matches[0];
    };
    function assignGroup<T extends ModelTable | ModelFunction>(incoming: T) {
      return {
        ...detach(incoming),
        group: selection.group,
        attributes: { ...incoming.attributes, SubsystemID: selection.group },
      };
    }
    for (const id of selection.tables) {
      const incoming = target(source.tables, id, true)!;
      const old = target(next.tables, id, false);
      requireProjected(incoming, root);
      if (
        pk(incoming).length !== 1 ||
        (old && signature(keys(old)) !== signature(keys(incoming)))
      ) {
        diagnostics.push(
          id +
            ': PK不一致（' +
            (old ? signature(keys(old)) : 'なし') +
            ' → ' +
            signature(keys(incoming)) +
            '）',
        );
        continue;
      }
      for (const owner of old ? [old, incoming] : [incoming]) {
        unique(owner.fields, (field) => field.id, id + '/Field');
        unique(owner.keys, keyName, id + '/Key');
        unique(owner.references, refName, id + '/Refer');
        unique(owner.scripts, (script) => script.name, id + '/Script');
      }
      for (const ref of incoming.references)
        if (!prospectiveTables.has(ref.target)) diagnostics.push(id + ': NO_JOINNED ' + ref.target);
      const copy = assignGroup(incoming);
      // New child IDs must not resolve to a native owner already in the destination.
      copy.keys.forEach((key) => {
        key.id = 'merge:' + crypto.randomUUID();
      });
      for (const child of [...copy.references, ...copy.scripts])
        child.id = 'merge:' + crypto.randomUUID();
      const mergedReferences = old
        ? merge(nativeReferenceOrder(old.references), copy.references, refName)
        : copy.references;
      // Refer.Order is consumed directly, unlike script order. With mixed owners,
      // donor Order numbers are not a position in the destination's sequence.
      const references =
        old && copy.references.length
          ? mergedReferences.map((ref, index) => ({
              ...ref,
              attributes: { ...ref.attributes, Order: String(index).padStart(4, '0') },
            }))
          : mergedReferences;
      const table = old
        ? {
            ...copy,
            sourceNodeId: old.sourceNodeId,
            templateSourceNodeId: old.templateSourceNodeId,
            fields: merge(old.fields, copy.fields, (field) => field.id),
            keys: merge(old.keys, copy.keys, keyName, false),
            references,
            scripts: merge(old.scripts, copy.scripts, (script) => script.name),
          }
        : { ...copy, references };
      addDiff('Table ' + id, old, table);
      if (old) next.tables[next.tables.indexOf(old)] = table;
      else next.tables.push(table);
    }
    for (const id of selection.functions) {
      const incoming = target(source.functions, id, true)!;
      const old = target(next.functions, id, false);
      requireProjected(incoming, root);
      const fn = {
        ...detachFunction(incoming),
        group: selection.group,
        attributes: { ...incoming.attributes, SubsystemID: selection.group },
      };
      addDiff('Function ' + id, old, fn);
      if (old) next.functions[next.functions.indexOf(old)] = fn;
      else next.functions.push(fn);
    }
    const candidate = recordDeletedDefinitionSources(destination, modelDocumentSchema.parse(next));
    const errors = (doc: ModelDocument) =>
      validateApplication({ formatVersion: 2, documents: [doc], mappings: [] }, context).filter(
        (issue) => issue.severity === 'error',
      );
    const previous = errors(destination).map(({ target, code, message }) =>
      signature([target, code, message]),
    );
    for (const issue of errors(candidate)) {
      const index = previous.indexOf(signature([issue.target, issue.code, issue.message]));
      if (index >= 0) previous.splice(index, 1);
      else diagnostics.push(issue.target + ': ' + issue.message);
    }
    return { changes, diagnostics, document: diagnostics.length ? undefined : candidate };
  } catch (error) {
    diagnostics.push(error instanceof Error ? error.message : String(error));
    return { changes, diagnostics, document: undefined };
  }
}
