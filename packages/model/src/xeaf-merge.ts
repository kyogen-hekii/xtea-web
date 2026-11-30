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
import { assertNativeXmlTree } from './native-xml';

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
      .filter(
        ([name]) => !['sourceNodeId', 'templateSourceNodeId', 'editorIdentity'].includes(name),
      )
      .map(([name, entry]) => [
        name,
        name === 'attributes' ? transferableAttributes(entry) : detach(entry),
      ]),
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

// The native reader discovers some owners by descendant name. Never transfer
// such a name as inert residue when it does not have a canonical projection.
const reserved = new Set(
  `System Subsystem SubDB PrintFont MaintenanceLog Menu Option
  Table Field Key Refer Script Function Column Filter BatchField Button Tab TabField
  Phrase HeaderPhrase Detail AddRowListColumn AddRowListFilter AddRowListButton`.split(/\s+/),
);
function donorTree(owner: ModelTable | ModelFunction, root: XmlNode, kind: 'Table' | 'Function') {
  const source = root.children.find((item) => item.id === owner.sourceNodeId && item.name === kind);
  if (!source?.attributes.ID) throw new Error(owner.id + ': 元定義のIDを解決できません。');
  const projected = sourceNodes(owner);
  const refuse = (node: XmlNode): never => {
    throw new Error(owner.id + ': 選択マージ非対応の原本構造: ' + node.path);
  };
  const context = (node: XmlNode) =>
    Object.fromEntries(
      Object.entries(node.attributes).filter(([name]) => name.startsWith('xmlns:')),
    );
  if (root.attributes.xmlns || Object.keys(root.attributes).some((name) => name.startsWith('xml:')))
    refuse(root);
  const ids = new Map<string, string>();
  const residue = new Set<string>();
  function clone(node: XmlNode, inherited: Record<string, string>, inExtension = false): XmlNode {
    const opaque = inExtension || !projected.has(node.id);
    const bindings = { ...inherited, ...context(node) };
    if (opaque && reserved.has(node.name)) refuse(node);
    // The executable format is unqualified. Only opaque subtrees may use
    // qualified names; localize their inherited bindings at the graft boundary.
    const attributes = { ...node.attributes };
    const names = [node.name, ...Object.keys(attributes)];
    if (
      !opaque &&
      (attributes.xmlns || names.some((name) => name.includes(':') && !name.startsWith('xmlns:')))
    )
      refuse(node);
    if (opaque) {
      for (const name of names) {
        const separator = name.indexOf(':');
        const prefix = name.slice(0, separator);
        if (
          separator >= 0 &&
          prefix !== 'xml' &&
          prefix !== 'xmlns' &&
          !bindings['xmlns:' + prefix]
        )
          refuse(node);
      }
      if (!inExtension) Object.assign(attributes, bindings);
    } else {
      delete attributes.xmlns;
      for (const name of Object.keys(context(node))) delete attributes[name];
    }
    const id = 'merge:' + crypto.randomUUID();
    ids.set(node.id, id);
    const children = node.children.map((child) => clone(child, bindings, opaque));
    if (
      opaque ||
      children.some((child) => residue.has(child.id)) ||
      node.text.trim() ||
      node.content?.some((part) => typeof part !== 'string' && !('nodeId' in part))
    )
      residue.add(id);
    return {
      ...node,
      attributes,
      id,
      children,
      content: node.content?.map((part) =>
        typeof part !== 'string' && 'nodeId' in part ? { nodeId: ids.get(part.nodeId)! } : part,
      ),
    };
  }
  const tree = clone(source, context(root));
  return { tree, ids, residue };
}

function remapDonor<T extends ModelTable | ModelFunction>(owner: T, ids: Map<string, string>) {
  const result = structuredClone(owner);
  function remap(value: unknown) {
    if (Array.isArray(value)) value.forEach(remap);
    else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'attributes') {
          Object.assign(value, {
            attributes: transferableAttributes(entry as Record<string, string>),
          });
          continue;
        }
        if (
          ['sourceNodeId', 'id', 'tab'].includes(key) &&
          typeof entry === 'string' &&
          ids.has(entry)
        )
          Object.assign(value, { [key]: ids.get(entry) });
        else if (key === 'editorIdentity') Object.assign(value, { [key]: undefined });
        else remap(entry);
      }
    }
  }
  remap(result);
  result.id = owner.id; // The visible ID is not a native node ID.
  return result;
}

function donorFunction(fn: ModelFunction, root?: XmlNode) {
  if (!root) return { fn: detachFunction(fn) };
  const { tree, ids, residue } = donorTree(fn, root, 'Function');
  return residue.has(tree.id) ? { fn: remapDonor(fn, ids), tree } : { fn: detachFunction(fn) };
}

function appendContent(target: XmlNode, donor: XmlNode, omitted = new Set<string>()) {
  const content = (node: XmlNode) =>
    node.content ?? [node.text, ...node.children.map(({ id }) => ({ nodeId: id }))];
  target.content = [
    ...content(target),
    ...content(donor).filter(
      (part) => typeof part === 'string' || !('nodeId' in part) || !omitted.has(part.nodeId),
    ),
  ];
  target.children.push(...donor.children.filter((node) => !omitted.has(node.id)));
  target.text += donor.text;
}

function transferableAttributes(attributes: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(attributes).filter(([name]) => name !== 'xmlns' && !name.startsWith('xmlns:')),
  );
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
    let provenance: XmlNode | undefined;
    function provenanceRoot() {
      return (provenance ??= next.sourceTree
        ? (JSON.parse(next.sourceTree) as XmlNode)
        : {
            id: 'web-system',
            name: 'System',
            path: '/System',
            attributes: {},
            text: '',
            children: [],
          });
    }
    function assertGraftContext(node: XmlNode) {
      if (
        node.attributes.xmlns ||
        Object.keys(node.attributes).some((name) => name.startsWith('xml:'))
      )
        throw new Error('取込先の名前空間・XML文脈を保持できません: ' + node.path);
    }
    function attachOwner(tree: XmlNode) {
      const parent = provenanceRoot();
      assertGraftContext(parent);
      parent.children.push(tree);
      parent.content?.push({ nodeId: tree.id });
    }
    function attachTable(
      old: ModelTable,
      incoming: ModelTable,
      tree: XmlNode,
      residue: Set<string>,
    ) {
      const parent = provenanceRoot();
      assertGraftContext(parent);
      const identity = old.sourceNodeId ?? `web-table:${old.id}`;
      let target = parent.children.find((node) => node.id === identity);
      if (!target) {
        if (old.sourceNodeId) throw new Error('元定義が見つかりません: ' + old.id);
        target = {
          ...tree,
          id: identity,
          attributes: { ID: old.id },
          children: [],
          text: '',
          content: undefined,
        };
        attachOwner(target);
      }
      assertGraftContext(target);
      const omitted = new Set<string>();
      for (const key of incoming.keys) {
        const existing = old.keys.find((item) => keyName(item) === keyName(key));
        const child = tree.children.find((item) => item.id === key.id);
        if (!existing || !child) continue;
        const retained = target.children.find((item) => item.id === existing.id);
        if (!residue.has(child.id)) omitted.add(child.id);
        else if (retained) {
          assertGraftContext(retained);
          appendContent(retained, child);
          omitted.add(child.id);
        } else {
          // Synthesize a native wrapper for Web-created keys. Never guess an
          // unmatched older native key's identity.
          if (!existing.id && target.children.some((node) => node.name === 'Key'))
            throw new Error('元のキーIDが解決できません: ' + old.id);
          const identity = (existing.id ??= child.id);
          child.id = identity;
          child.attributes = {};
          for (const part of tree.content ?? [])
            if (typeof part !== 'string' && 'nodeId' in part && part.nodeId === key.id)
              part.nodeId = identity;
        }
      }
      appendContent(target, tree, omitted);
    }
    const prospectiveTables = new Set([...next.tables.map((item) => item.id), ...selection.tables]);
    const target = <T extends { id: string }>(items: T[], id: string, required: boolean) => {
      const matches = items.filter((item) => item.id === id);
      if (matches.length > 1 || (required && !matches.length))
        throw new Error(id + ': 選択したIDが見つからないか重複しています。');
      return matches[0];
    };
    function assignGroup<T extends ModelTable | ModelFunction>(incoming: T) {
      return {
        ...incoming,
        group: selection.group,
        attributes: { ...incoming.attributes, SubsystemID: selection.group },
      };
    }
    for (const id of selection.tables) {
      const incoming = target(source.tables, id, true)!;
      const old = target(next.tables, id, false);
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
      const donor = root && donorTree(incoming, root, 'Table');
      const withResidue = donor && donor.residue.has(donor.tree.id) ? donor : undefined;
      const copy = assignGroup(
        withResidue ? remapDonor(incoming, withResidue.ids) : detach(incoming),
      );
      if (!withResidue) {
        for (const child of [...copy.keys, ...copy.references, ...copy.scripts])
          child.id = 'merge:' + crypto.randomUUID();
      } else {
        if (old) attachTable(old, copy, withResidue.tree, withResidue.residue);
        else attachOwner(withResidue.tree);
        addDiff(`Table ${id} / native extensions`, undefined, withResidue.tree);
      }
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
      const donor = donorFunction(incoming, root);
      const fn = assignGroup(donor.fn);
      if (donor.tree) {
        attachOwner(donor.tree);
        changes.push({
          path: `Function ${id} / native extensions`,
          before: '（追加なし）',
          after: JSON.stringify(donor.tree, null, 2),
        });
      }
      addDiff('Function ' + id, old, fn);
      if (old) next.functions[next.functions.indexOf(old)] = fn;
      else next.functions.push(fn);
    }
    if (provenance) {
      assertNativeXmlTree(provenance);
      next.sourceTree = JSON.stringify(provenance);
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
