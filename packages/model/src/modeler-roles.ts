import { modelDocumentSchema, type ModelDocument } from './application';
import { classificationEntries } from './modeler-classifications';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  nativeDefinitionDescriptors,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import type { XmlNode } from './legacy';
import { encodeLegacyEol } from './system-content';

export type RoleTaskKind = 'Role' | 'Task';
type RoleTaskEntry = Extract<NativeDefinition, { kind: RoleTaskKind }>;
function isOwner(entry: NativeDefinition): entry is RoleTaskEntry {
  return entry.kind === 'Role' || entry.kind === 'Task';
}
function ownerId(entry: NativeDefinition): string | undefined {
  return (entry.attributes as Record<string, string | undefined>).ID;
}
export type RoleTaskValues = {
  ID: string;
  Name: string;
  SortKey: string;
  Descriptions: string;
  DepartmentID?: string;
  TaskTypeID?: string;
  Event?: string;
};

function entries(document: ModelDocument) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  return nativeDefinitionsOf(document).entries;
}

export function roleTaskEntries(
  document: ModelDocument,
  kind: 'Role',
  roleId?: string,
): Extract<NativeDefinition, { kind: 'Role' }>[];
export function roleTaskEntries(
  document: ModelDocument,
  kind: 'Task',
  roleId?: string,
): Extract<NativeDefinition, { kind: 'Task' }>[];
export function roleTaskEntries(
  document: ModelDocument,
  kind: RoleTaskKind,
  roleId?: string,
): RoleTaskEntry[] {
  const all = entries(document);
  const role = all.find(
    (entry): entry is Extract<NativeDefinition, { kind: 'Role' }> =>
      entry.kind === 'Role' && entry.id === roleId,
  );
  const unambiguous =
    role &&
    !!role.attributes.ID &&
    all.filter((entry) => entry.kind === 'Role' && entry.attributes.ID === role.attributes.ID)
      .length === 1;
  return all
    .filter(
      (entry): entry is RoleTaskEntry =>
        isOwner(entry) &&
        entry.kind === kind &&
        (kind === 'Role' ||
          (!!unambiguous &&
            entry.kind === 'Task' &&
            entry.attributes.RoleID === role.attributes.ID)),
    )
    .sort((a, b) =>
      (a.attributes.SortKey ?? '') < (b.attributes.SortKey ?? '')
        ? -1
        : (a.attributes.SortKey ?? '') > (b.attributes.SortKey ?? '')
          ? 1
          : 0,
    );
}

/** A business ID is not the canonical identity. Never infer an owner from a duplicated ID. */
function uniqueBusinessId(
  all: NativeDefinition[],
  kind: RoleTaskKind,
  id: string,
  except?: string,
) {
  return all.filter((entry) => entry.kind === kind && entry.id !== except && ownerId(entry) === id);
}

function externalUses(document: ModelDocument, kind: RoleTaskKind, id: string): string[] {
  if (!id) return [];
  const attribute = kind === 'Role' ? 'RoleID' : 'TaskID';
  const uses: string[] = [];
  const projected = new Map(
    entries(document)
      .filter((entry) => entry.sourceId)
      .map((entry) => [entry.sourceId!, entry]),
  );
  for (const entry of entries(document)) {
    if (kind === 'Role' && entry.kind === 'Task') continue; // owned references are rewritten atomically
    if ((entry.attributes as Record<string, string | undefined>)[attribute] === id)
      uses.push(entry.kind);
  }
  if (document.sourceTree) {
    const visit = (node: XmlNode) => {
      const entry = projected.get(node.id);
      // Canonical entries own only descriptor-backed attributes. Unknown attributes
      // on the very same projected source node still require a conservative guard.
      if (
        node.attributes[attribute] === id &&
        (!entry ||
          !(nativeDefinitionDescriptors[entry.kind].attributes as readonly string[]).includes(
            attribute,
          ))
      )
        uses.push(node.name);
      node.children.forEach(visit);
    };
    visit(JSON.parse(document.sourceTree) as XmlNode);
  }
  return uses;
}

function validAssociation(document: ModelDocument, kind: 'Department' | 'TaskType', id: string) {
  if (!id) {
    if (kind === 'Department' && classificationEntries(document, kind).length)
      throw new Error('部門を選択してください');
    return;
  }
  if (
    classificationEntries(document, kind).filter((entry) => entry.attributes.ID === id).length !== 1
  )
    throw new Error(
      `${kind === 'Department' ? '部門' : '業務タイプ'}の参照先が存在しないか曖昧です: ${id}`,
    );
}

/** Native and imported definitions share the same canonical transaction; source provenance stays untouched. */
export function changeRoleTask(
  document: ModelDocument,
  kind: RoleTaskKind,
  values: RoleTaskValues,
  parentId?: string,
  entryId?: string,
): ModelDocument {
  const all = entries(document);
  const old = entryId
    ? all.find(
        (entry): entry is RoleTaskEntry =>
          isOwner(entry) && entry.id === entryId && entry.kind === kind,
      )
    : undefined;
  if (entryId && !old) throw new Error('定義が見つかりません');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(values.ID))
    throw new Error('ID は1～128文字の英数字・_・-で指定してください');
  if (
    Object.values(values).some(
      (value) => value !== undefined && (!isNativeXmlText(value) || value.length > 5_000_000),
    )
  )
    throw new Error('XMLで使用できない文字または長すぎる値です');
  const oldId = old?.attributes.ID;
  if (uniqueBusinessId(all, kind, values.ID, entryId).length && values.ID !== oldId)
    throw new Error('同じIDの定義が既にあります: ' + values.ID);
  if (oldId && oldId !== values.ID && uniqueBusinessId(all, kind, oldId, entryId).length)
    throw new Error('参照先が曖昧な重複IDは変更できません');
  if (oldId && oldId !== values.ID && externalUses(document, kind, oldId).length)
    throw new Error('業務フロー等から参照されているためIDを変更できません');
  if (kind === 'Role') validAssociation(document, 'Department', values.DepartmentID ?? '');
  else {
    validAssociation(document, 'TaskType', values.TaskTypeID ?? '');
    const parent = all.find(
      (entry): entry is Extract<NativeDefinition, { kind: 'Role' }> =>
        entry.id === (old?.parentId === '$system' ? parentId : (old?.parentId ?? parentId)) &&
        entry.kind === 'Role',
    );
    if (!parent) throw new Error('職種が見つかりません');
    if (old?.kind === 'Task' && old.attributes.RoleID !== parent.attributes.ID)
      throw new Error('担当業務の所属職種が一致しません');
    if (
      !parent.attributes.ID ||
      uniqueBusinessId(all, 'Role', parent.attributes.ID, parent.id).length
    )
      throw new Error('職種IDが不明または曖昧です');
    parentId = parent.id;
    values = { ...values, RoleID: parent.attributes.ID } as RoleTaskValues;
  }
  const attributes =
    kind === 'Role'
      ? {
          ID: values.ID,
          Name: values.Name,
          SortKey: values.SortKey,
          Descriptions: encodeLegacyEol(values.Descriptions),
          DepartmentID: values.DepartmentID ?? '',
        }
      : {
          ID: values.ID,
          Name: values.Name,
          SortKey: values.SortKey,
          Descriptions: encodeLegacyEol(values.Descriptions),
          Event: values.Event ?? '',
          TaskTypeID: values.TaskTypeID ?? '',
          RoleID: (values as RoleTaskValues & { RoleID: string }).RoleID,
        };
  const changed = old
    ? ({ ...old, attributes: { ...old.attributes, ...attributes } } as NativeDefinition)
    : kind === 'Role'
      ? newNativeDefinition('Role', '$system', attributes)
      : newNativeDefinition('Task', '$system', attributes);
  const next = old
    ? all.map((entry) =>
        entry.id === old.id
          ? changed
          : kind === 'Role' &&
              oldId !== values.ID &&
              entry.kind === 'Task' &&
              entry.attributes.RoleID === oldId
            ? ({
                ...entry,
                attributes: { ...entry.attributes, RoleID: values.ID },
              } as NativeDefinition)
            : entry,
      )
    : kind === 'Task'
      ? [
          ...all,
          changed,
          // Modeler.java 20329–20346 seeds the initial protocol action when a Task is created.
          newNativeDefinition('TaskAction', changed.id, {
            Label: 'Do something', // Res.java S2288 (English fallback)
            IndentLevel: '0',
            SortKey: '0100',
            ExecuteIf: '',
            Descriptions: '',
          }),
        ]
      : [...all, changed];
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: { format: 1, entries: next },
  });
}

export function deleteRoleTask(
  document: ModelDocument,
  kind: RoleTaskKind,
  entryId: string,
): ModelDocument {
  const all = entries(document);
  const old = all.find(
    (entry): entry is RoleTaskEntry =>
      isOwner(entry) && entry.id === entryId && entry.kind === kind,
  );
  if (!old) throw new Error('定義が見つかりません');
  if (
    old.attributes.ID &&
    (externalUses(document, kind, old.attributes.ID).length ||
      uniqueBusinessId(all, kind, old.attributes.ID, entryId).length)
  )
    throw new Error('参照されているかIDが曖昧な定義は削除できません');
  if (kind === 'Role' && roleTaskEntries(document, 'Task', old.id).length)
    throw new Error('担当業務を持つ職種は削除できません');
  if (kind === 'Role' && old.sourceId && document.sourceTree) {
    const visit = (node: XmlNode): XmlNode | undefined =>
      node.id === old.sourceId ? node : node.children.map(visit).find(Boolean);
    if (visit(JSON.parse(document.sourceTree) as XmlNode)?.children.length)
      throw new Error('未知の子要素を持つ職種は削除できません');
  }
  const removed = new Set([entryId]);
  if (kind === 'Task') {
    let previous = -1;
    while (previous !== removed.size) {
      previous = removed.size;
      for (const entry of all) if (removed.has(entry.parentId)) removed.add(entry.id);
    }
  }
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: { format: 1, entries: all.filter((entry) => !removed.has(entry.id)) },
  });
}

export function moveRoleTask(
  document: ModelDocument,
  kind: RoleTaskKind,
  entryId: string,
  delta: -1 | 1,
  parentId?: string,
): ModelDocument {
  const siblings =
    kind === 'Role'
      ? roleTaskEntries(document, 'Role', parentId)
      : roleTaskEntries(document, 'Task', parentId);
  const index = siblings.findIndex((entry) => entry.id === entryId);
  if (index < 0 || index + delta < 0 || index + delta >= siblings.length) return document;
  [siblings[index], siblings[index + delta]] = [siblings[index + delta]!, siblings[index]!];
  const order = new Map(
    siblings.map((entry, i) => [entry.id, String((i + 1) * 10).padStart(8, '0')]),
  );
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: entries(document).map((entry) =>
        order.has(entry.id)
          ? { ...entry, attributes: { ...entry.attributes, SortKey: order.get(entry.id)! } }
          : entry,
      ),
    },
  });
}
