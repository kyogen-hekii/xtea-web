import {
  modelDocumentSchema,
  type ModelDocument,
  type ModelDomain,
  type ModelField,
  type ModelTable,
} from './application';
import { tableByIdentity } from './modeler-tables';
import type { XmlNode } from './legacy';
import { modelRelationDiagnostics } from './model-relations';
import { fieldDependencies } from './modeler-fields';
import { renumberNativeFieldOrder } from './modeler-field-order';
import { semicolonTokens } from './system-content';
import { mergeIndependentFieldEdits } from './modeler-sync-field-merge';

export function externalModelReferences(value: string) {
  return semicolonTokens(value).filter((path) => path.toUpperCase() !== '*NONE');
}

export type ExternalModelInfo = { path: string; sha256: string; name: string; tableCount: number };
export type ExternalTableSource = ExternalModelInfo & { table: ModelTable; domains: ModelDomain[] };
export type ExternalUsageReport = {
  models: {
    path: string;
    name: string;
    linkage: 'linked' | 'unverified' | 'different' | 'ambiguous';
    uses: { functionId: string; functionName: string; ioId: string; crud: string }[];
  }[];
  diagnostics: string[];
  revision: number;
};

type Key = ModelTable['keys'][number];
const keyShape = (key: Key) => JSON.stringify([key.type, key.fields]);
const semanticJson = (value: unknown) =>
  JSON.stringify(value, (name, item: unknown) => {
    if (name === 'sourceNodeId' || name === 'SortKey') return undefined;
    return item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item;
  });
const same = (a: unknown, b: unknown) => semanticJson(a) === semanticJson(b);
const withoutSource = <T extends { sourceNodeId?: string }>({
  sourceNodeId: _source,
  ...rest
}: T) => rest;
const fieldShape = (field: ModelField) =>
  JSON.stringify([
    field.domainId,
    field.type,
    field.size,
    field.scale,
    field.nullable,
    field.virtual,
  ]);
function unique(values: string[], label: string) {
  if (values.some((id) => !id) || new Set(values).size !== values.length)
    throw new Error(`${label}が空または重複しています。同期できません。`);
}

export type ExternalSyncChoice = 'local' | 'upstream';
export class ExternalSyncConflict extends Error {
  constructor(
    public readonly key: string,
    message: string,
    public readonly local: unknown,
    public readonly upstream: unknown,
  ) {
    super(message);
  }
}

/** Merge definitions, not data. Source node identities must never enter a different XML tree.
 * Local-only fields, keys, references, scripts, ownership and relationships remain local. */
export function previewExternalTable(
  document: ModelDocument,
  identity: string,
  source: ExternalTableSource,
  choices: ReadonlyMap<string, ExternalSyncChoice> = new Map(),
) {
  const choice = (key: string, message: string, local: unknown, upstream: unknown) => {
    const decision = choices.get(key);
    if (!decision) throw new ExternalSyncConflict(key, message, local, upstream);
    return decision;
  };
  const local = tableByIdentity(document, identity);
  const upstream = source.table;
  if (document.kind !== 'design' || !local || upstream.id !== local.id)
    throw new Error('同じIDの設計テーブルのみ同期できます。');
  if (document.tables.filter((item) => item.id === local.id).length !== 1)
    throw new Error('同期先のテーブルIDが曖昧です。');
  unique(
    local.fields.map((field) => field.id),
    '同期先フィールドID',
  );
  unique(
    upstream.fields.map((field) => field.id),
    '同期元フィールドID',
  );
  for (const table of [local, upstream]) {
    unique(
      table.keys.flatMap((key) => (key.id ? [key.id] : [])),
      'キーID',
    );
    if (table.keys.filter((key) => key.type === 'PK').length > 1)
      throw new Error('一次識別子が複数あります。同期できません。');
  }
  const domainShape = (domain: ModelDomain) =>
    JSON.stringify([domain.type, domain.size, domain.scale, domain.sqlExpression]);
  for (const field of upstream.fields) {
    if (!field.domainId) continue;
    const from = source.domains.filter((domain) => domain.id === field.domainId);
    const to = document.domains?.entries.filter((domain) => domain.id === field.domainId) ?? [];
    if (from.length !== 1 || to.length !== 1 || domainShape(from[0]!) !== domainShape(to[0]!))
      throw new Error(`互換性のあるデータタイプ ${field.domainId} を同期先に定義してください。`);
  }
  const byId = new Map(upstream.fields.map((field) => [field.id, field]));
  const baseline = local.externalSync?.path === source.path ? local.externalSync : undefined;
  const fieldBase = new Map(baseline?.fields?.map((entry) => [entry.local.id, entry]));
  const keyBase = new Map(baseline?.keys?.map((entry) => [entry.local.id, entry]));
  const fieldSnapshots: NonNullable<typeof baseline>['fields'] = [];
  const keySnapshots: NonNullable<typeof baseline>['keys'] = [];
  const addedFields: string[] = [],
    updatedFields: string[] = [],
    deletedFields: string[] = [],
    retainedFields: string[] = [];
  const fields = local.fields.flatMap((field) => {
    const other = byId.get(field.id);
    const base = fieldBase.get(field.id);
    if (!other) {
      if (base) {
        if (
          !same(field, base.local) &&
          choice(
            `field:${field.id}`,
            `同期元は削除しましたが、同期先で項目 ${field.id} が編集されています。`,
            field,
            null,
          ) === 'local'
        ) {
          retainedFields.push(field.id);
          return field;
        }
        if (
          fieldDependencies(document, { ...local, keys: [] }, field).length ||
          local.fields.some((item) => item.attributes.ByteaTypeField === field.id)
        )
          throw new Error(`使用中の項目 ${field.id} を削除できません。`);
        deletedFields.push(field.id);
        return [];
      }
      retainedFields.push(field.id);
      return field;
    }
    const props = withoutSource(other);
    if (base && same(props, base.upstream)) {
      fieldSnapshots.push(base);
      return field;
    }
    // Preserve local ordering and native identity, even for a matched definition.
    const attributes = { ...field.attributes, ...props.attributes };
    if (base)
      for (const name of ['Name', 'Descriptions']) {
        if (base.upstream.attributes[name] !== undefined && props.attributes[name] === undefined)
          delete attributes[name];
      }
    if (field.attributes.SortKey === undefined) delete attributes.SortKey;
    else attributes.SortKey = field.attributes.SortKey;
    if (!other.domainId) delete attributes.DataTypeID;
    let next = { ...field, ...props, attributes };
    if (!other.domainId) delete next.domainId;
    const merged =
      base && mergeIndependentFieldEdits(field, next, props, base.local, base.upstream, same);
    if (merged) next = merged;
    if (
      base &&
      !merged &&
      !same(field, base.local) &&
      !same(field, next) &&
      choice(
        `field:${field.id}`,
        `同期元と同期先が項目 ${field.id} を変更しました。`,
        field,
        next,
      ) === 'local'
    ) {
      fieldSnapshots.push({ local: withoutSource(field), upstream: props });
      return field;
    }
    if (fieldShape(field) !== fieldShape(next) && fieldDependencies(document, local, field).length)
      throw new Error(`使用中の項目 ${field.id} の型または制約が競合しています。同期しません。`);
    if (!same(field, next)) updatedFields.push(field.id);
    fieldSnapshots.push({ local: withoutSource(next), upstream: props });
    return next;
  });
  const localIds = new Set(local.fields.map((field) => field.id));
  for (const { sourceNodeId: _foreign, ...field } of upstream.fields) {
    if (localIds.has(field.id)) continue;
    const prior = fieldBase.get(field.id);
    if (
      prior &&
      (same(field, prior.upstream) ||
        choice(
          `field:${field.id}`,
          `同期先で削除済みの項目 ${field.id} を同期元で変更しました。`,
          null,
          field,
        ) === 'local')
    ) {
      fieldSnapshots.push({ local: prior.local, upstream: field });
      continue;
    }
    addedFields.push(field.id);
    fields.push(field);
    fieldSnapshots.push({ local: field, upstream: field });
  }
  let keys = [...local.keys];
  const addedKeys: string[] = [],
    updatedKeys: string[] = [],
    deletedKeys: string[] = [];
  const root = document.sourceTree ? (JSON.parse(document.sourceTree) as XmlNode) : undefined;
  const owners = root?.children.filter(
    (node) =>
      node.name === 'Table' &&
      (local.sourceNodeId ? node.id === local.sourceNodeId : node.attributes.ID === local.id),
  );
  const keyHasUnmanagedContent = (key: Key) => {
    if (!owners?.length) return false;
    if (owners.length > 1) return true;
    const original = owners[0]!.children.filter(
      (node) =>
        node.name === 'TableKey' &&
        (key.sourceNodeId ? node.id === key.sourceNodeId : node.attributes.ID === key.id),
    );
    return (
      original.length > 1 ||
      original.some(
        (node) =>
          node.text.trim() ||
          node.children.some(
            (part) => part.name !== 'TableKeyField' || part.text.trim() || part.children.length,
          ),
      )
    );
  };
  const keyIsUsed = (key: Key) =>
    keyHasUnmanagedContent(key) ||
    document.relationships.some(
      (relation) =>
        (relation.from === local.id &&
          (!relation.attributes.TableKey1ID || relation.attributes.TableKey1ID === key.id)) ||
        (relation.to === local.id &&
          (!relation.attributes.TableKey2ID || relation.attributes.TableKey2ID === key.id)),
    ) ||
    document.tables.some((table) =>
      table.references.some((ref) => ref.target === local.id && same(ref.targetFields, key.fields)),
    );
  // A single PK is a unique table-level slot. A donor ID rename with identical
  // ordered membership can continue tracking it without breaking local endpoint IDs.
  const renamedPrimary = [...keyBase.values()].find((base) => {
    const incoming = upstream.keys.find((key) => key.type === 'PK');
    return (
      base.upstream.type === 'PK' &&
      incoming?.id &&
      !upstream.keys.some((key) => key.id === base.upstream.id) &&
      ![...keyBase.values()].some((entry) => entry.upstream.id === incoming.id) &&
      keyShape(incoming) === keyShape(base.upstream)
    );
  });
  for (const [id, base] of keyBase) {
    if (base === renamedPrimary || upstream.keys.some((key) => key.id === base.upstream.id))
      continue;
    const key = keys.find((item) => item.id === id);
    if (!key) continue;
    if (
      !same(key, base.local) &&
      choice(
        `key:${id}`,
        `同期元は削除しましたが、同期先でキー ${id} が編集されています。`,
        key,
        null,
      ) === 'local'
    )
      continue;
    if (keyIsUsed(key)) throw new Error(`使用中のキー ${id} を削除できません。`);
    keys = keys.filter((item) => item !== key);
    deletedKeys.push(id!);
  }
  for (const key of upstream.keys) {
    if (
      !['PK', 'SK', 'FK', 'XK'].includes(key.type) ||
      !key.fields.length ||
      key.fields.some((id) => !byId.has(id)) ||
      new Set(key.fields).size !== key.fields.length
    )
      throw new Error(`同期元のキー ${key.id ?? key.type} の形式または項目参照が不正です。`);
    const incoming = withoutSource(key);
    const prior =
      (key.id ? [...keyBase.values()].find((entry) => entry.upstream.id === key.id) : undefined) ??
      (key.type === 'PK' ? renamedPrimary : undefined);
    const collision = keys.find((old) =>
      prior
        ? old.id === prior.local.id
        : (key.id && old.id === key.id) || (old.type === 'PK' && key.type === 'PK'),
    );
    if (prior && !collision) {
      if (
        same({ ...incoming, id: prior.upstream.id }, prior.upstream) ||
        choice(
          `key:${key.id}`,
          `同期先で削除済みのキー ${key.id} を同期元で変更しました。`,
          null,
          incoming,
        ) === 'local'
      ) {
        keySnapshots.push({ local: prior.local, upstream: incoming });
        continue;
      }
      if (
        keys.some(
          (entry) => entry.id === prior.local.id || (entry.type === 'PK' && key.type === 'PK'),
        )
      )
        throw new Error(`キー ${key.id} を復元すると同期先のキーが重複します。`);
      const restored = { ...incoming, id: prior.local.id };
      keys.push(restored);
      addedKeys.push(key.id!);
      keySnapshots.push({ local: restored, upstream: incoming });
      continue;
    }
    if (prior && collision) {
      if (same({ ...incoming, id: prior.upstream.id }, prior.upstream)) {
        keySnapshots.push({ local: prior.local, upstream: incoming });
        continue;
      }
      const next = {
        ...incoming,
        id: collision.id,
        ...(collision.sourceNodeId ? { sourceNodeId: collision.sourceNodeId } : {}),
      };
      if (
        !same(collision, next) &&
        !same(collision, prior.local) &&
        choice(
          `key:${key.id}`,
          `同期元と同期先がキー ${key.id} を変更しました。`,
          collision,
          next,
        ) === 'local'
      ) {
        keySnapshots.push({ local: withoutSource(collision), upstream: incoming });
        continue;
      }
      if (!same(collision, next) && keyIsUsed(collision))
        throw new Error(`使用中のキー ${key.id} を更新できません。`);
      if (!same(collision, next)) {
        keys[keys.indexOf(collision)] = next;
        updatedKeys.push(key.id!);
      }
      keySnapshots.push({ local: withoutSource(next), upstream: incoming });
    } else if (collision && keyShape(collision) !== keyShape(key)) {
      throw new Error(
        `キー ${key.id ?? key.type} が同期先と競合しています。関連を保護するため同期しません。`,
      );
    } else if (collision && key.id && collision.id === key.id && same(collision, incoming)) {
      keySnapshots.push({ local: withoutSource(collision), upstream: incoming });
    } else if (!collision && !keys.some((old) => keyShape(old) === keyShape(key))) {
      keys.push(incoming);
      addedKeys.push(key.id ?? key.type);
      if (key.id) keySnapshots.push({ local: incoming, upstream: incoming });
    }
  }
  const fieldIds = new Set(fields.map((field) => field.id));
  if (keys.some((key) => key.fields.some((id) => !fieldIds.has(id))))
    throw new Error('同期キーで使用中の項目が削除されたか見つかりません。');
  if (keys.filter((key) => key.type === 'PK').length > 1)
    throw new Error('同期結果に複数の一次識別子があります。');
  const updated = modelDocumentSchema.parse({
    ...document,
    tables: document.tables.map((table) =>
      table === local
        ? {
            ...local,
            fields:
              addedFields.length && fields.some((field) => field.attributes.SortKey)
                ? renumberNativeFieldOrder(fields, 'SortKey')
                : fields,
            keys,
            externalSync: {
              path: source.path,
              sha256: source.sha256,
              fields: fieldSnapshots,
              keys: keySnapshots,
            },
          }
        : table,
    ),
  });
  for (const relation of document.relationships.filter(
    (relation) => relation.from === local.id || relation.to === local.id,
  )) {
    const before = modelRelationDiagnostics(document, relation);
    if (
      modelRelationDiagnostics(updated, relation).some((diagnostic) => !before.includes(diagnostic))
    )
      throw new Error(`関連 ${relation.id} の端点と互換性がないため同期しません。`);
  }
  return {
    document: updated,
    addedFields,
    updatedFields,
    retainedFields,
    deletedFields,
    addedKeys,
    updatedKeys,
    deletedKeys,
    renamedPrimary: renamedPrimary
      ? {
          local: renamedPrimary.local.id!,
          before: renamedPrimary.upstream.id!,
          after: upstream.keys.find((key) => key.type === 'PK')!.id!,
        }
      : undefined,
    changedSource:
      local.externalSync?.path !== source.path || local.externalSync?.sha256 !== source.sha256,
    needsBaseline: !baseline?.fields || !baseline.keys,
  };
}
