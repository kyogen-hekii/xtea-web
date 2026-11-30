import {
  modelDocumentSchema,
  type ModelDocument,
  type ModelDomain,
  type ModelField,
  type ModelTable,
} from './application';
import { tableByIdentity } from './modeler-tables';
import { modelRelationDiagnostics } from './model-relations';
import { fieldDependencies } from './modeler-fields';
import { renumberNativeFieldOrder } from './modeler-field-order';
import { semicolonTokens } from './system-content';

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

/** Merge definitions, not data. Source node identities must never enter a different XML tree.
 * Local-only fields, keys, references, scripts, ownership and relationships remain local. */
export function previewExternalTable(
  document: ModelDocument,
  identity: string,
  source: ExternalTableSource,
) {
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
  const addedFields: string[] = [],
    updatedFields: string[] = [],
    retainedFields: string[] = [];
  const fields = local.fields.map((field) => {
    const other = byId.get(field.id);
    if (!other) {
      retainedFields.push(field.id);
      return field;
    }
    const { sourceNodeId: _foreign, ...props } = other;
    // Preserve local ordering and native identity, even for a matched definition.
    const attributes = { ...field.attributes, ...props.attributes };
    if (field.attributes.SortKey === undefined) delete attributes.SortKey;
    else attributes.SortKey = field.attributes.SortKey;
    if (!other.domainId) delete attributes.DataTypeID;
    const next = { ...field, ...props, attributes };
    if (!other.domainId) delete next.domainId;
    if (fieldShape(field) !== fieldShape(next) && fieldDependencies(document, local, field).length)
      throw new Error(`使用中の項目 ${field.id} の型または制約が競合しています。同期しません。`);
    if (JSON.stringify(field) !== JSON.stringify(next)) updatedFields.push(field.id);
    return next;
  });
  const localIds = new Set(local.fields.map((field) => field.id));
  for (const { sourceNodeId: _foreign, ...field } of upstream.fields) {
    if (localIds.has(field.id)) continue;
    addedFields.push(field.id);
    fields.push(field);
  }
  const keys = [...local.keys],
    addedKeys: string[] = [];
  for (const key of upstream.keys) {
    if (
      !['PK', 'SK', 'FK', 'XK'].includes(key.type) ||
      !key.fields.length ||
      key.fields.some((id) => !byId.has(id)) ||
      new Set(key.fields).size !== key.fields.length
    )
      throw new Error(`同期元のキー ${key.id ?? key.type} の形式または項目参照が不正です。`);
    const collision = keys.find(
      (old) => (key.id && old.id === key.id) || (old.type === 'PK' && key.type === 'PK'),
    );
    if (collision && keyShape(collision) !== keyShape(key))
      throw new Error(
        `キー ${key.id ?? key.type} が同期先と競合しています。関連を保護するため同期しません。`,
      );
    if (!collision && !keys.some((old) => keyShape(old) === keyShape(key))) {
      keys.push(key);
      addedKeys.push(key.id ?? key.type);
    }
  }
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
            externalSync: { path: source.path, sha256: source.sha256 },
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
    addedKeys,
    changedSource:
      local.externalSync?.path !== source.path || local.externalSync?.sha256 !== source.sha256,
  };
}
