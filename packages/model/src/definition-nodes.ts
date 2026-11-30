import {
  modelDocumentSchema,
  screenFieldWithOptions,
  validateApplication,
  type ModelDocument,
  type ScreenField,
} from './application';
import type { XmlNode } from './legacy';
import { assertNativeXmlTree } from './native-xml';
import { liveDefinitionSourceTree, recordDeletedDefinitionSources } from './definition-source';
import { canRemoveSystemChild, editorSystemOf } from './editor-system';
import { moveMenuEntry, orderedMenuEntries, withMenuEntries } from './menu';
import { moveReference } from './reference-editing';

type Path = (string | number)[];
type NodeValue = Record<string, unknown>;
export type DefinitionNode = {
  key: string;
  label: string;
  kind: string;
  path?: Path;
  nativeId?: string;
  value: NodeValue;
};
function tree(document: ModelDocument): XmlNode | undefined {
  if (!document.sourceTree) return;
  let root: XmlNode;
  try {
    root = JSON.parse(document.sourceTree) as XmlNode;
  } catch {
    throw new Error('原本ツリーが不正です。取込元を確認してください。');
  }
  assertNativeXmlTree(root);
  return root;
}
function walk(node: XmlNode, visit: (node: XmlNode) => void) {
  visit(node);
  for (const child of node.children) walk(child, visit);
}
function at(document: ModelDocument, path: Path): unknown {
  return path.reduce<unknown>(
    (value, key) => (value as Record<string | number, unknown>)[key],
    document,
  );
}
// Editor.java:18263–18264 / 19006–19007 uses getSortedListModel(..., "Order").
// Its attribute comparison is lexical; ties/missing values keep native sibling order.
function orderedPhrases(parent: XmlNode, kind: string): XmlNode[] {
  return parent.children
    .filter((child) => child.name === kind)
    .sort((a, b) => {
      const left = a.attributes.Order ?? '',
        right = b.attributes.Order ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
}
/** Canonical owners and their editable children; native print phrases have no lossy projection. */
export function definitionNodes(document: ModelDocument): DefinitionNode[] {
  const result: DefinitionNode[] = [];
  const add = (path: Path, kind: string, parent = '') => {
    const value = at(document, path) as NodeValue;
    const title = String(
      value.name ??
        value.caption ??
        (value.attributes as NodeValue | undefined)?.Value ??
        value.id ??
        value.source ??
        kind,
    );
    const label = `${parent}${kind}: ${title}`;
    result.push({ key: JSON.stringify(path), path, kind, label, value });
    return label + ' / ';
  };
  for (const collection of ['menus', 'tables', 'functions', 'groups'] as const) {
    document[collection].forEach((owner, i) => {
      const path: Path = [collection, i];
      const parent = add(path, collection);
      const collections =
        collection === 'tables'
          ? ['fields', 'keys', 'references', 'scripts']
          : collection === 'functions'
            ? [
                'columns',
                'fields',
                'batchFields',
                'filters',
                'buttons',
                'scripts',
                'details',
                'tabs',
                'phrases',
              ].filter(
                (child) => child !== 'columns' || !('type' in owner) || owner.type !== 'XF310',
              )
            : collection === 'menus'
              ? ['options']
              : [];
      for (const child of collections) {
        const values = (owner as unknown as NodeValue)[child];
        if (!Array.isArray(values)) continue;
        const indices =
          child === 'options' && collection === 'menus'
            ? orderedMenuEntries(document.menus[i]!).map(({ position }) => position)
            : values.map((_value, index) => index);
        indices.forEach((index) => {
          const childPath = [...path, child, index];
          const childParent = add(
            childPath,
            child === 'phrases'
              ? 'type' in owner && owner.type === 'XF390'
                ? 'HeaderPhrase'
                : 'Phrase'
              : child,
            parent,
          );
          if (child === 'details') {
            for (const detailChild of ['columns', 'filters', 'buttons', 'scripts']) {
              const children = (at(document, childPath) as NodeValue)[detailChild];
              if (Array.isArray(children))
                children.forEach((_entry, n) =>
                  add([...childPath, detailChild, n], detailChild, childParent),
                );
            }
          }
        });
      }
      if (collection === 'functions' && 'addRowList' in owner && owner.addRowList) {
        for (const child of ['columns', 'filters', 'buttons'] as const)
          owner.addRowList[child].forEach((_entry, index) =>
            add([...path, 'addRowList', child, index], child, parent),
          );
      }
    });
  }
  for (const collection of ['scripts', 'maintenanceLogs'] as const)
    document[collection]?.forEach((_value, index) => add([collection, index], collection));
  for (const collection of ['subDBs', 'printFonts'] as const)
    document.editorSystem?.[collection].forEach((_value, index) =>
      add(['editorSystem', collection, index], collection),
    );
  const root = tree(document);
  if (root)
    walk(liveDefinitionSourceTree(document, root), (node) => {
      if (node.name === 'Function' && ['XF290', 'XF390'].includes(node.attributes.Type ?? '')) {
        // Projected phrases are canonical, including explicit deletion ([]). Raw
        // native operations are only for older/unprojected owners, never a second editor.
        const projected = document.functions.find((fn) => fn.sourceNodeId === node.id);
        if (projected?.phrases !== undefined) return;
        for (const phrase of [
          ...orderedPhrases(node, 'Phrase'),
          ...orderedPhrases(node, 'HeaderPhrase'),
        ]) {
          result.push({
            key: 'native:' + phrase.id,
            nativeId: phrase.id,
            kind: phrase.name,
            label: `${node.attributes.ID} / ${phrase.name}: ${phrase.attributes.Value ?? phrase.attributes.Order ?? phrase.id}`,
            value: phrase as unknown as NodeValue,
          });
        }
      }
    });
  return result;
}
function check(document: ModelDocument, next: ModelDocument): ModelDocument {
  next = recordDeletedDefinitionSources(document, next);
  for (const fn of next.functions) {
    // XF310's root Column is an import twin, not another editable collection.
    if (fn.type === 'XF310') fn.columns = fn.details[0]?.columns ?? [];
    for (const phrase of fn.phrases ?? [])
      assertNativeXmlTree({
        id: phrase.id,
        name: 'Phrase',
        path: '',
        text: '',
        attributes: phrase.attributes,
        children: [],
      });
  }
  modelDocumentSchema.parse(next);
  // Imported diagnostics remain visible; a bulk operation cannot introduce new errors.
  const errors = (doc: ModelDocument) =>
    validateApplication({ formatVersion: 2, documents: [doc], mappings: [] })
      .filter((issue) => issue.severity === 'error' || issue.message.includes('機能がありません'))
      .map((issue) => issue.target + ': ' + issue.message);
  const previous = new Set(errors(document));
  const added = errors(next).filter((error) => !previous.has(error));
  if (added.length) throw new Error(added.join('\n'));
  const unique = (values: unknown[], label: string) => {
    const ids = values.map((value) => (value as NodeValue).id).filter((id) => id !== undefined);
    if (new Set(ids).size !== ids.length) throw new Error(label + ': IDが重複しています。');
  };
  unique(next.menus, 'メニュー');
  unique(next.functions, '機能');
  unique(next.tables, 'テーブル');
  unique(next.groups, 'サブシステム');
  for (const removed of document.groups.filter(
    (group) => !next.groups.some((item) => item.id === group.id),
  )) {
    if ([...next.tables, ...next.functions].some((owner) => owner.group === removed.id))
      throw new Error('使用中のサブシステムは削除できません。');
  }
  for (const table of next.tables) {
    unique(table.fields, table.id);
    unique(table.scripts, table.id);
    unique(table.references, table.id);
  }
  for (const fn of next.functions) {
    unique(fn.details, fn.id);
    unique(fn.scripts, fn.id);
    unique(fn.tabs ?? [], fn.id);
    for (const detail of fn.details) unique(detail.scripts, detail.id);
  }
  tree(next); // Validate retained native provenance as well as the live dependency view.
  for (const kind of ['subDBs', 'printFonts'] as const) {
    for (const removed of editorSystemOf(document)[kind].filter(
      (entry) => !editorSystemOf(next)[kind].some((item) => item.id === entry.id),
    )) {
      if (!canRemoveSystemChild(next, kind, removed))
        throw new Error(
          '使用中または原本に未知情報のあるシステム項目は削除できません: ' + removed.id,
        );
    }
  }
  return next;
}
function selectedNodes(document: ModelDocument, keys: string[]) {
  const entries = definitionNodes(document);
  const selected = keys.map((key) => {
    const node = entries.find((item) => item.key === key);
    if (!node) throw new Error('選択したノードが変更されています。再選択してください。');
    return node;
  });
  if (!selected.length || new Set(keys).size !== keys.length)
    throw new Error('ノードを選択してください。');
  for (const node of selected) {
    if (
      node.path &&
      selected.some(
        (other) =>
          other !== node &&
          other.path &&
          other.path.length < node.path!.length &&
          other.path.every((part, i) => part === node.path![i]),
      )
    )
      throw new Error('親と子を同時に選択できません。');
  }
  return selected;
}
/** All IDs/provenance in a bulk edit are immutable. Use copy for a new identity. */
function sameIdentity(before: unknown, after: unknown, mixedContent = false): boolean {
  if (!before || typeof before !== 'object') return !after || typeof after !== 'object';
  if (!after || typeof after !== 'object') return false;
  if (Array.isArray(before))
    return (
      Array.isArray(after) &&
      before.length === after.length &&
      before.every((value, i) => sameIdentity(value, after[i], mixedContent))
    );
  if (Array.isArray(after)) return false;
  const a = before as NodeValue,
    b = after as NodeValue;
  if (
    Array.isArray(a.children) &&
    (a.name !== b.name ||
      a.path !== b.path ||
      (a.content === undefined) !== (b.content === undefined))
  )
    return false;
  // Only actual mixed-content parts use these discriminants; unknown XML attributes
  // with the same names are metadata, not child identities.
  if (mixedContent) {
    for (const key of ['nodeId', 'comment', 'instruction'])
      if (Object.hasOwn(a, key) !== Object.hasOwn(b, key)) return false;
    if (a.nodeId !== b.nodeId) return false;
  }
  for (const key of [
    'id',
    'ID',
    'identity',
    'sourceNodeId',
    'sourceId',
    'templateSourceNodeId',
    'templateSourceId',
    'editorIdentity',
    'nativeId',
  ])
    if (a[key] !== b[key]) return false;
  return Object.entries(a).every(
    ([key, value]) =>
      !value ||
      typeof value !== 'object' ||
      sameIdentity(value, b[key], key === 'content' && Array.isArray(a.children)),
  );
}
export function editDefinitionNodes(
  document: ModelDocument,
  keys: string[],
  replacements: unknown[],
): ModelDocument {
  const nodes = selectedNodes(document, keys);
  if (nodes.length !== replacements.length) throw new Error('選択数と編集データ数が一致しません。');
  const next = structuredClone(document);
  const root = tree(next);
  nodes.forEach((node, i) => {
    const value = replacements[i];
    if (!sameIdentity(node.value, value))
      throw new Error('一括編集ではID・構造・原本の識別子を変更できません。');
    if (node.path) {
      const parent = at(next, node.path.slice(0, -1)) as Record<string | number, unknown>;
      parent[node.path.at(-1)!] = structuredClone(value);
    } else if (root) {
      walk(root, (parent) => {
        const index = parent.children.findIndex((child) => child.id === node.nativeId);
        if (index >= 0) parent.children[index] = structuredClone(value) as XmlNode;
      });
    }
  });
  // Bulk-property and JSON edits (including a whole function/detail selection)
  // use the ordinary form's FieldOptions projection. Node edits preserve structure,
  // so these canonical paths identify the same fields before and after the edit.
  // Do not walk unknown native metadata looking for similarly named properties.
  for (const node of definitionNodes(document)) {
    if (
      node.path?.[0] !== 'functions' ||
      !['columns', 'fields', 'batchFields', 'filters'].includes(node.kind)
    )
      continue;
    const field = at(next, node.path) as ScreenField;
    if (field.options === node.value.options) continue;
    const parent = at(next, node.path.slice(0, -1)) as Record<string | number, unknown>;
    parent[node.path.at(-1)!] = screenFieldWithOptions(
      { ...field, options: node.value.options as string },
      field.options,
    );
  }
  if (root) next.sourceTree = JSON.stringify(root);
  return check(document, next);
}
/** Clone all native identities, including mixed-content child links and extension children. */
function cloneNative(source: XmlNode, ids: Map<string, string>): XmlNode {
  const next = structuredClone(source);
  walk(next, (node) => {
    const id = crypto.randomUUID();
    ids.set(node.id, id);
    node.id = id;
    node.path = '';
  });
  walk(next, (node) => {
    node.content = node.content?.map((part) =>
      typeof part !== 'string' && 'nodeId' in part ? { nodeId: ids.get(part.nodeId)! } : part,
    );
  });
  return next;
}
function remapProvenance(value: unknown, ids: Map<string, string>, collection = '') {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) remapProvenance(item, ids, collection);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === 'attributes') continue; // Unknown metadata is not an identity map.
    if (
      typeof item === 'string' &&
      (key === 'sourceNodeId' ||
        key === 'tab' ||
        (key === 'id' &&
          ['scripts', 'references', 'keys', 'details', 'tabs', 'phrases'].includes(collection))) &&
      ids.has(item)
    )
      (value as NodeValue)[key] = ids.get(item)!;
    else if (typeof item === 'object') remapProvenance(item, ids, key);
  }
}
export function canCopyDefinitionNode(node: DefinitionNode): boolean {
  return (
    ['menus', 'tables', 'functions', 'Phrase', 'HeaderPhrase'].includes(node.kind) ||
    (['fields', 'scripts'].includes(node.kind) && node.path?.[0] === 'tables')
  );
}
export function copyDefinitionNode(
  document: ModelDocument,
  key: string,
  newId: string,
): { document: ModelDocument; key: string } {
  const node = selectedNodes(document, [key])[0]!;
  if (!canCopyDefinitionNode(node))
    throw new Error(
      'コピー対象はメニュー・テーブル・機能・テーブル項目・テーブルスクリプト・印刷Phraseです。',
    );
  const next = structuredClone(document);
  const value = structuredClone(node.value);
  const root = tree(next);
  const ids = new Map<string, string>();
  const sourceId =
    node.nativeId ??
    (value.sourceNodeId as string | undefined) ??
    (['scripts', 'keys', 'references'].includes(node.kind) && node.path?.[0] === 'tables' && root
      ? (() => {
          let found: string | undefined;
          walk(root, (entry) => {
            if (entry.id === value.id) found = entry.id;
          });
          return found;
        })()
      : undefined);
  // Canonical field/script copies also retain unprojected native extension children.
  let native: XmlNode | undefined;
  if (root) {
    walk(root, (candidate) => {
      if (candidate.id === sourceId) native = candidate;
    });
    if (!native && node.path?.length === 4 && node.path[0] === 'tables') {
      const owner = next.tables[Number(node.path[1])]!;
      const sourceOwner = root.children.find((entry) => entry.id === owner.sourceNodeId);
      native = sourceOwner?.children.find((entry) =>
        node.kind === 'fields'
          ? entry.name === 'Field' && entry.attributes.ID === value.id
          : node.kind === 'scripts' && entry.name === 'Script' && entry.id === value.id,
      );
    }
  }
  if (sourceId && !native) throw new Error('コピー元の原本ノードが見つかりません。');
  let cloned: XmlNode | undefined;
  if (native && root) {
    cloned = cloneNative(native, ids);
    const insert = (parent: XmlNode) => {
      const index = parent.children.indexOf(native!);
      if (index >= 0) {
        parent.children.splice(index + 1, 0, cloned!);
        const position =
          parent.content?.findIndex(
            (part) => typeof part !== 'string' && 'nodeId' in part && part.nodeId === native!.id,
          ) ?? -1;
        if (position >= 0) parent.content!.splice(position + 1, 0, { nodeId: cloned!.id });
      } else for (const child of parent.children) insert(child);
    };
    insert(root);
  }
  const freshOwned = (owner: NodeValue) => {
    for (const collection of ['scripts', 'references', 'details', 'tabs', 'phrases']) {
      const children = owner[collection];
      if (!Array.isArray(children)) continue;
      for (const child of children as NodeValue[]) {
        if (typeof child.id === 'string' && !ids.has(child.id))
          ids.set(child.id, crypto.randomUUID());
        freshOwned(child);
      }
    }
  };
  if (['tables', 'functions'].includes(node.kind)) freshOwned(value);
  remapProvenance(value, ids, node.path?.at(-2) === 'phrases' ? 'phrases' : node.kind);
  if (node.kind === 'functions') value.editorIdentity = crypto.randomUUID();
  if (
    node.path?.at(-2) === 'phrases' &&
    typeof value.id === 'string' &&
    !ids.has(node.value.id as string)
  )
    value.id = crypto.randomUUID();
  const oldId = String(node.value.id ?? '');
  const hasBusinessId =
    (typeof value.id === 'string' &&
      !node.nativeId &&
      ['menus', 'tables', 'functions', 'groups', 'details', 'tabs'].includes(node.kind)) ||
    (node.kind === 'fields' && node.path?.[0] === 'tables');
  if (hasBusinessId) {
    const limit = node.kind === 'menus' ? 2 : node.kind === 'functions' ? 10 : 40;
    if (!newId || newId.length > limit || [...newId].some((char) => char.charCodeAt(0) < 32))
      throw new Error(`新IDは制御文字を含まない1〜${limit}文字で指定してください。`);
    value.id =
      ['tables', 'fields'].includes(node.kind) && node.path?.[0] === 'tables'
        ? newId.toUpperCase()
        : newId;
    if (value.attributes && Object.hasOwn(value.attributes as object, 'ID'))
      (value.attributes as NodeValue).ID = value.id;
    if (cloned && ['menus', 'tables', 'functions', 'fields'].includes(node.kind))
      cloned.attributes.ID = String(value.id);
  } else if (typeof value.id === 'string' && !node.nativeId && !native)
    value.id = crypto.randomUUID();
  if (typeof value.name === 'string') value.name += ' (コピー)';
  if (cloned && cloned.attributes.Name !== undefined) cloned.attributes.Name += ' (コピー)';
  if (node.kind === 'menus') {
    for (const option of (value.options as NodeValue[] | undefined) ?? [])
      option.identity = crypto.randomUUID();
  }
  if (node.kind === 'tables') {
    // Native Editor rewrites only the copied table's qualified WithKeyFields and script tokens.
    const rewrite = (text: string, separator: string) =>
      text.replaceAll(oldId + separator, String(value.id) + separator);
    for (const ref of value.references as NodeValue[]) {
      // Target tables (even self-targets) stay as in Editor; only owner-side fields change.
      ref.fields = (ref.fields as string[]).map((field) => rewrite(field, '.'));
      const attributes = ref.attributes as Record<string, string>;
      if (attributes.WithKeyFields)
        attributes.WithKeyFields = rewrite(attributes.WithKeyFields, '.');
    }
    for (const script of value.scripts as NodeValue[]) {
      script.text = rewrite(String(script.text), '_');
      const attributes = script.attributes as Record<string, string>;
      if (attributes.Text) attributes.Text = rewrite(attributes.Text, '_');
    }
    if (cloned)
      walk(cloned, (child) => {
        if (child.name === 'Refer' && child.attributes.WithKeyFields)
          child.attributes.WithKeyFields = rewrite(child.attributes.WithKeyFields, '.');
        if (child.name === 'Script' && child.attributes.Text)
          child.attributes.Text = rewrite(child.attributes.Text, '_');
      });
  }
  if (
    cloned &&
    native &&
    (node.nativeId || (node.path?.[0] === 'tables' && node.path.length === 4))
  ) {
    const order = Number(native.attributes.Order ?? 0);
    cloned.attributes.Order = String(Number.isFinite(order) ? order + 1 : 1).padStart(4, '0');
    if (value.attributes && !node.nativeId)
      (value.attributes as Record<string, string>).Order = cloned.attributes.Order;
  }
  if (node.kind === 'scripts' && node.path?.[0] === 'tables') {
    const resetReadPhase = (phase: string) =>
      phase.includes('BR(') ? 'BR()' : phase.includes('AR(') ? 'AR()' : phase;
    value.phase = resetReadPhase(String(value.phase));
    const attrs = value.attributes as Record<string, string>;
    if (attrs.EventR) attrs.EventR = resetReadPhase(attrs.EventR);
    if (cloned && cloned.attributes.EventR)
      cloned.attributes.EventR = resetReadPhase(cloned.attributes.EventR);
  }
  let selected: string;
  if (node.path) {
    const list = at(next, node.path.slice(0, -1)) as NodeValue[];
    if (typeof value.id === 'string' && list.some((entry) => entry.id === value.id))
      throw new Error('IDが重複しています。');
    const index = Number(node.path.at(-1)) + 1;
    list.splice(index, 0, value);
    selected = JSON.stringify([...node.path.slice(0, -1), index]);
  } else {
    if (!cloned) throw new Error('原本をコピーできません。');
    selected = 'native:' + cloned.id;
  }
  if (root) next.sourceTree = JSON.stringify(root);
  return { document: check(document, next), key: selected };
}
export function changeDefinitionNodes(
  document: ModelDocument,
  keys: string[],
  operation: 'delete' | 'up' | 'down',
): ModelDocument {
  const nodes = selectedNodes(document, keys);
  const next = structuredClone(document);
  const root = tree(next);
  if (operation !== 'delete' && nodes.length !== 1)
    throw new Error('並べ替えは1件ずつ選択してください。');
  // Resolve every collection and object before any mutation. Sorting only a path's final
  // index is unsafe when deleting an earlier owner shifts another selected child's path.
  const targets = nodes.map((node) => {
    const list = node.path ? (at(next, node.path.slice(0, -1)) as unknown[]) : undefined;
    return { node, list, value: list?.[Number(node.path?.at(-1))] };
  });
  for (const { node, list, value } of targets) {
    const move = (list: unknown[], index: number) => {
      if (operation === 'delete') list.splice(index, 1);
      else {
        const destination = index + (operation === 'up' ? -1 : 1);
        if (destination < 0 || destination >= list.length)
          throw new Error('これ以上移動できません。');
        [list[index], list[destination]] = [list[destination], list[index]];
      }
    };
    if (node.path && list) {
      const index = list.indexOf(value);
      if (index < 0) throw new Error('選択したノードが変更されています。');
      const direction = operation === 'up' ? -1 : 1;
      if (operation !== 'delete' && node.path[0] === 'menus' && node.kind === 'options') {
        const ownerIndex = Number(node.path[1]);
        const menu = next.menus[ownerIndex]!;
        const position = orderedMenuEntries(menu).findIndex((item) => item.position === index);
        if (position + direction < 0 || position + direction >= list.length)
          throw new Error('これ以上移動できません。');
        next.menus[ownerIndex] = moveMenuEntry(menu, position, direction);
      } else if (
        operation !== 'delete' &&
        node.path[0] === 'tables' &&
        node.kind === 'references'
      ) {
        if (index + direction < 0 || index + direction >= list.length)
          throw new Error('これ以上移動できません。');
        const ownerIndex = Number(node.path[1]);
        next.tables[ownerIndex] = moveReference(next.tables[ownerIndex]!, index, direction);
      } else move(list, index);
    } else if (root)
      walk(root, (parent) => {
        const index = parent.children.findIndex((child) => child.id === node.nativeId);
        if (index < 0) return;
        if (operation === 'delete') {
          parent.children.splice(index, 1);
          parent.content = parent.content?.filter(
            (part) =>
              typeof part === 'string' || !('nodeId' in part) || part.nodeId !== node.nativeId,
          );
        } else {
          const phrases = orderedPhrases(parent, node.kind);
          move(
            phrases,
            phrases.findIndex((child) => child.id === node.nativeId),
          );
          phrases.forEach((child, i) => {
            child.attributes.Order = String(i * 10).padStart(4, '0');
          });
          // Replace only same-kind slots. Scripts, unknown nodes, other phrase kinds,
          // mixed text, comments and processing instructions keep their positions.
          let position = 0;
          parent.children = parent.children.map((child) =>
            child.name === node.kind ? phrases[position++]! : child,
          );
          const phraseIds = new Set(phrases.map((child) => child.id));
          position = 0;
          parent.content = parent.content?.map((part) =>
            typeof part !== 'string' && 'nodeId' in part && phraseIds.has(part.nodeId)
              ? { nodeId: phrases[position++]!.id }
              : part,
          );
        }
      });
  }
  if (operation === 'delete')
    next.menus = next.menus.map((menu) =>
      menu.options &&
      targets.some(
        ({ node, list }) =>
          node.kind === 'options' && node.path?.[0] === 'menus' && list === menu.options,
      )
        ? withMenuEntries(menu, menu.options)
        : menu,
    );
  if (root) next.sourceTree = JSON.stringify(root);
  return check(document, next);
}
