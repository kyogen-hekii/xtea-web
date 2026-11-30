import { modelDocumentSchema, type ModelDocument, type ModelFunction } from './application';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  projectNativeDefinitions,
  type NativeDefinition,
} from './native-definitions';
import type { XmlNode } from './legacy';

export type DesignFunctionValues = {
  ID: string;
  Name: string;
  FunctionTypeID: string;
  Descriptions: string;
  DocFile: string;
};

/** One-time migration of pre-provenance saves. Once the version is present, missing
 * sourceNodeId means a Web-created Function, even if its ID reuses a native owner's ID.
 * Native Function identity is its source node, not its mutable business ID. */
export function resolveDesignFunctionProvenance(document: ModelDocument): ModelDocument {
  if (document.kind !== 'design' || document.designFunctionIdentityVersion === 1) return document;
  if (!document.sourceTree) return { ...document, designFunctionIdentityVersion: 1 };
  const tree = JSON.parse(document.sourceTree) as XmlNode;
  const sources = tree.children.filter((node) => node.name === 'Function');
  const functions = document.functions.map((fn) => {
    if (fn.sourceNodeId) {
      if (sources.filter((node) => node.id === fn.sourceNodeId).length !== 1)
        throw new Error('元定義の識別子が見つかりません');
      return fn;
    }
    const matches = sources.filter((node) => node.attributes.ID === fn.id);
    if (
      matches.length > 1 ||
      (matches.length === 1 &&
        (document.functions.filter((candidate) => candidate.id === fn.id).length !== 1 ||
          document.functions.some((candidate) => candidate.sourceNodeId === matches[0]!.id)))
    )
      throw new Error('元定義のIDが曖昧です。元定義を再取り込みしてください');
    return matches[0] ? { ...fn, sourceNodeId: matches[0].id } : fn;
  });
  return { ...document, functions, designFunctionIdentityVersion: 1 };
}

export function designFunctionValues(fn: ModelFunction): DesignFunctionValues {
  return {
    ID: fn.id,
    Name: fn.name,
    FunctionTypeID: fn.attributes.FunctionTypeID ?? '',
    Descriptions:
      fn.description === fn.attributes.Descriptions
        ? fn.description.replaceAll('#EOL#', '\n')
        : fn.description,
    DocFile: fn.attributes.DocFile ?? '',
  };
}

/** Only absolute HTTP(S) documents are navigable until a content-relative attachment adapter exists. */
export function designDocumentUrl(value: string): string | undefined {
  if (value.includes(';') || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) &&
      url.hostname &&
      !url.username &&
      !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** Modeler.java:30841–30859 tokenizes Function@DocFile on semicolons. */
export function designDocumentEntries(value: string): { path: string; url?: string }[] {
  return value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((path) => ({
      path,
      url: designDocumentUrl(path),
    }));
}

function design(document: ModelDocument) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
}
function validate(values: DesignFunctionValues) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(values.ID))
    throw new Error('ID は1～128文字の英数字・_・-で指定してください');
  if (!values.Name.trim() || values.Name.length > 240)
    throw new Error('機能名を1～240文字で入力してください');
  if (
    values.Descriptions.length > 20000 ||
    values.DocFile.length > 20000 ||
    Object.values(values).some((value) => !isNativeXmlText(value))
  )
    throw new Error('文字数またはXMLで使用できない文字です');
}
function position(document: ModelDocument, index: number) {
  const fn = document.functions[index];
  if (!fn) throw new Error('機能が見つかりません');
  if (
    fn.sourceNodeId &&
    document.functions.filter((item) => item.sourceNodeId === fn.sourceNodeId).length !== 1
  )
    throw new Error('元定義の識別子が曖昧です');
  return fn;
}
function appendCopiesInSourceOrder(
  entries: NativeDefinition[],
  copies: NativeDefinition[],
  remap: Map<string, string>,
): NativeDefinition[] {
  // Styles are applied in XML order; the graph traversal itself runs backwards.
  const byId = new Map(copies.map((entry) => [entry.id, entry]));
  return [...entries, ...entries.flatMap((entry) => byId.get(remap.get(entry.id) ?? '') ?? [])];
}
function referenceCount(document: ModelDocument, id: string): number {
  const definitions = nativeDefinitionsOf(document).entries;
  const canonical = definitions.filter(
    (entry) =>
      (entry.kind === 'FunctionUsedByThis' || entry.kind === 'TaskFunctionIO') &&
      entry.attributes.FunctionID === id,
  ).length;
  // source tree may contain references not projected into the current canonical definition set.
  let source = 0;
  if (document.sourceTree) {
    const tree = JSON.parse(document.sourceTree) as XmlNode;
    const managed = new Set(projectNativeDefinitions(tree).entries.map((entry) => entry.sourceId));
    const walk = (node: XmlNode) => {
      if (!managed.has(node.id) && node.name !== 'Function' && node.attributes.FunctionID === id)
        source++;
      for (const child of node.children) walk(child);
    };
    walk(tree);
  }
  return (
    canonical +
    source +
    document.menus.reduce(
      (sum, menu) =>
        sum +
        menu.functions.filter((value) => value === id).length +
        (menu.options ?? []).filter((option) => option.functionId === id).length,
      0,
    )
  );
}
function unique(document: ModelDocument, id: string, except = -1) {
  if (document.functions.some((item, i) => i !== except && item.id === id))
    throw new Error('同じIDの機能が既にあります: ' + id);
}

export function saveDesignFunction(
  document: ModelDocument,
  values: DesignFunctionValues,
  index?: number,
  group = '',
): ModelDocument {
  design(document);
  document = resolveDesignFunctionProvenance(document);
  validate(values);
  if (index !== undefined) {
    const old = position(document, index);
    if (
      old.id !== values.ID &&
      (document.functions.filter((fn) => fn.id === old.id).length !== 1 ||
        referenceCount(document, old.id))
    )
      throw new Error('参照されている機能、または重複したIDは変更できません');
  }
  unique(document, values.ID, index);
  const previous = index === undefined ? undefined : position(document, index);
  const fn: ModelFunction = {
    ...(previous ?? {
      id: values.ID,
      name: '',
      type: '',
      group,
      table: '',
      headerKeys: [],
      details: [],
      description: '',
      columns: [],
      fields: [],
      filters: [],
      buttons: [],
      scripts: [],
      attributes: {},
    }),
    id: values.ID,
    name: values.Name,
    description: values.Descriptions,
    attributes: {
      ...previous?.attributes,
      ID: values.ID,
      Name: values.Name,
      Descriptions: values.Descriptions,
      FunctionTypeID: values.FunctionTypeID,
      DocFile: values.DocFile,
    },
  };
  const renamedAnchor = previous && !previous.sourceNodeId && previous.id !== values.ID;
  const entries = nativeDefinitionsOf(document).entries.map((entry) =>
    renamedAnchor && entry.parentId === `function:${previous.id}`
      ? ({ ...entry, parentId: `function:${values.ID}` } as NativeDefinition)
      : entry,
  );
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: { format: 1, entries },
    functions:
      index === undefined
        ? [...document.functions, fn]
        : document.functions.map((item, i) => (i === index ? fn : item)),
  });
}

/** Copy both projected native descendants and unprojected children, maintaining new provenance. */
export function copyDesignFunction(
  document: ModelDocument,
  index: number,
  id: string,
): ModelDocument {
  design(document);
  document = resolveDesignFunctionProvenance(document);
  const fn = position(document, index);
  const values = { ...designFunctionValues(fn), ID: id, Name: fn.name + ' コピー' };
  validate(values);
  unique(document, id);
  let sourceTree = document.sourceTree;
  let sourceNodeId: string | undefined;
  let entries = nativeDefinitionsOf(document).entries;
  if (fn.sourceNodeId && sourceTree) {
    const tree = JSON.parse(sourceTree) as XmlNode;
    const source = tree.children.find(
      (node) => node.name === 'Function' && node.id === fn.sourceNodeId,
    );
    if (!source) throw new Error('元定義が見つかりません');
    const remap = new Map<string, string>();
    const clone = (node: XmlNode): XmlNode => {
      const nextId = crypto.randomUUID();
      remap.set(node.id, nextId);
      const children = node.children.map(clone);
      return {
        ...node,
        id: nextId,
        attributes: { ...node.attributes },
        children,
        content: node.content?.map((part) =>
          typeof part !== 'string' && 'nodeId' in part
            ? { nodeId: remap.get(part.nodeId) ?? part.nodeId }
            : part,
        ),
      };
    };
    const copied = clone(source);
    sourceNodeId = copied.id;
    copied.attributes.ID = id;
    copied.attributes.Name = values.Name;
    tree.children.push(copied);
    tree.content?.push({ nodeId: copied.id });
    sourceTree = JSON.stringify(tree);
    // Copy the entire canonical descendant graph, not just source-backed nodes: Web
    // additions can be direct children of this Function or of imported IO nodes.
    const parents = new Map<string, string>([
      [`source-function:${fn.sourceNodeId}`, `source-function:${copied.id}`],
    ]);
    const remaining = [...entries];
    const children: NativeDefinition[] = [];
    let progress = true;
    while (progress) {
      progress = false;
      for (let i = remaining.length - 1; i >= 0; i--) {
        const entry = remaining[i]!;
        const parent = parents.get(entry.parentId);
        if (!parent) continue;
        const newSourceId = entry.sourceId ? remap.get(entry.sourceId) : undefined;
        if (entry.sourceId && !newSourceId) throw new Error('入出力の元定義が見つかりません');
        const nextId = newSourceId ? `native:${newSourceId}` : crypto.randomUUID();
        parents.set(entry.id, nextId);
        children.push({
          ...entry,
          id: nextId,
          parentId: parent,
          ...(newSourceId ? { sourceId: newSourceId } : {}),
          attributes: { ...entry.attributes },
        } as NativeDefinition);
        remaining.splice(i, 1);
        progress = true;
      }
    }
    entries = appendCopiesInSourceOrder(entries, children, parents);
  } else {
    const parents = new Map<string, string>([[`function:${fn.id}`, `function:${id}`]]);
    const remaining = [...entries];
    const children: NativeDefinition[] = [];
    let progress = true;
    while (progress) {
      progress = false;
      for (let i = remaining.length - 1; i >= 0; i--) {
        const entry = remaining[i]!;
        const parent = parents.get(entry.parentId);
        if (!parent) continue;
        const nextId = crypto.randomUUID();
        parents.set(entry.id, nextId);
        children.push({
          ...entry,
          id: nextId,
          parentId: parent,
          attributes: { ...entry.attributes },
        } as NativeDefinition);
        remaining.splice(i, 1);
        progress = true;
      }
    }
    entries = appendCopiesInSourceOrder(entries, children, parents);
  }
  const copied: ModelFunction = structuredClone(fn);
  copied.id = id;
  copied.name = values.Name;
  copied.attributes = { ...copied.attributes, ID: id, Name: values.Name };
  if (sourceNodeId) copied.sourceNodeId = sourceNodeId;
  return modelDocumentSchema.parse({
    ...document,
    sourceTree,
    nativeDefinitions: { format: 1, entries },
    functions: [...document.functions, copied],
  });
}

export function deleteDesignFunction(document: ModelDocument, index: number): ModelDocument {
  design(document);
  document = resolveDesignFunctionProvenance(document);
  const fn = position(document, index);
  if (
    document.functions.filter((item) => item.id === fn.id).length !== 1 ||
    referenceCount(document, fn.id)
  )
    throw new Error('参照されている機能、または重複したIDは削除できません');
  const entries = nativeDefinitionsOf(document).entries;
  const parent = fn.sourceNodeId ? `source-function:${fn.sourceNodeId}` : `function:${fn.id}`;
  const removed = new Set<string>([parent]);
  let size = 0;
  while (removed.size !== size) {
    size = removed.size;
    for (const entry of entries) if (removed.has(entry.parentId)) removed.add(entry.id);
  }
  return modelDocumentSchema.parse({
    ...document,
    functions: document.functions.filter((_, i) => i !== index),
    nativeDefinitions: { format: 1, entries: entries.filter((entry) => !removed.has(entry.id)) },
  });
}
