import { primaryKey, type ModelDocument, type ModelKey, type ModelTable } from './application';

export type RelationType = 'SUBTYPE' | 'FAMILY' | 'REFFER';
export type RelationPair = { from: string; to: string; domainId: string };
export type RelationResult = { type?: RelationType; pairs: RelationPair[]; diagnostics: string[] };

/** Classify selected existing keys only. Never infer identity from names or physical SQL types. */
export function classifyModelRelation(
  document: ModelDocument,
  fromTableId: string,
  fromKeyId: string,
  toTableId: string,
  toKeyId: string,
): RelationResult {
  const fail = (message: string): RelationResult => ({ pairs: [], diagnostics: [message] });
  if (document.kind !== 'design') return fail('設計モデルの関連だけ作成できます。');
  if (fromTableId === toTableId) return fail('同じテーブルを関連付けることはできません。');
  const sourceTables = document.tables.filter((table) => table.id === fromTableId);
  const targetTables = document.tables.filter((table) => table.id === toTableId);
  if (sourceTables.length !== 1 || targetTables.length !== 1)
    return fail('関連の端点テーブルが見つからないか、一意ではありません。');
  const from = sourceTables[0]!;
  const to = targetTables[0]!;
  const sourceKeys = from.keys.filter((key) => key.id === fromKeyId);
  const targetKeys = to.keys.filter((key) => key.id === toKeyId);
  if (sourceKeys.length !== 1 || targetKeys.length !== 1 || !fromKeyId || !toKeyId)
    return fail('端点キーIDが見つからないか、一意ではありません。');
  const source = sourceKeys[0]!;
  const target = targetKeys[0]!;
  if (!['PK', 'SK'].includes(source.type) || !['PK', 'SK', 'FK'].includes(target.type))
    return fail('起点はPK/SK、関連先はPK/SK/FKを選択してください（XKは不可）。');
  const domains = document.domains?.entries ?? [];
  function mapped(
    table: ModelTable,
    key: ModelKey,
  ): { fields: Map<string, string>; error?: string } {
    const fields = new Map<string, string>();
    if (!key.fields.length || new Set(key.fields).size !== key.fields.length)
      return { fields, error: '空または重複したキー項目があります。' };
    for (const fieldId of key.fields) {
      const matches = table.fields.filter((field) => field.id === fieldId);
      if (matches.length !== 1)
        return { fields, error: 'キー項目が見つからないか重複しています。' };
      const domainId = matches[0]!.domainId;
      if (!domainId || domains.filter((domain) => domain.id === domainId).length !== 1)
        return { fields, error: '項目のデータタイプIDが未設定、欠落、または重複しています。' };
      if (fields.has(domainId))
        return { fields, error: 'キー内のデータタイプIDが重複し、対応が曖昧です。' };
      fields.set(domainId, fieldId);
    }
    return { fields };
  }
  const a = mapped(from, source);
  const b = mapped(to, target);
  if (a.error || b.error) return fail(a.error ?? b.error!);
  if ([...a.fields.keys()].some((domain) => !b.fields.has(domain)))
    return fail('関連先キーに対応するデータタイプがありません。');
  if (target.type === 'FK' && a.fields.size !== b.fields.size)
    return fail('FKは起点キーとデータタイプ構成が完全に一致する必要があります。');
  const type: RelationType =
    target.type === 'FK' ? 'REFFER' : a.fields.size === b.fields.size ? 'SUBTYPE' : 'FAMILY';
  if (
    document.relationships.some(
      (relation) =>
        (relation.from === fromTableId &&
          relation.to === toTableId &&
          relation.attributes.TableKey1ID === fromKeyId &&
          relation.attributes.TableKey2ID === toKeyId) ||
        (relation.to === fromTableId &&
          relation.from === toTableId &&
          relation.attributes.TableKey2ID === fromKeyId &&
          relation.attributes.TableKey1ID === toKeyId),
    )
  )
    return fail('この端点キーの関連は既に存在します。');
  return {
    type,
    pairs: [...a.fields].map(([domainId, field]) => ({
      from: field,
      to: b.fields.get(domainId)!,
      domainId,
    })),
    diagnostics: [],
  };
}

/** Does not change either table, its fields, keys, or existing imported relationships. */
export function addModelRelation(
  document: ModelDocument,
  from: string,
  fromKey: string,
  to: string,
  toKey: string,
  id: string,
): ModelDocument {
  const result = classifyModelRelation(document, from, fromKey, to, toKey);
  if (!result.type) throw new Error(result.diagnostics.join(' '));
  if (document.relationships.some((relation) => relation.id === id))
    throw new Error('関連IDが重複しています。');
  return {
    ...document,
    relationships: [
      ...document.relationships,
      {
        id,
        from,
        to,
        type: result.type,
        attributes: { TableKey1ID: fromKey, TableKey2ID: toKey, ExistWhen1: '', ExistWhen2: '' },
        mapping: { format: 1 as const, pairs: result.pairs },
      },
    ],
  };
}

/** Preserve the pre-M10 runtime Modeler path: copy PK fields and create a runtime reference.
 * Runtime references are not design-model relationships; no FAMILY row is fabricated.
 */
export function addRuntimeModelReference(
  document: ModelDocument,
  parentId: string,
  childId: string,
  id: string,
): ModelDocument {
  if (document.kind !== 'runtime' || parentId === childId)
    throw new Error('異なる実行定義のテーブルを選択してください。');
  const parents = document.tables.filter((table) => table.id === parentId);
  const children = document.tables.filter((table) => table.id === childId);
  if (parents.length !== 1 || children.length !== 1)
    throw new Error('端点テーブルが一意に見つかりません。');
  const parent = parents[0]!;
  const child = children[0]!;
  const keys = primaryKey(parent);
  if (
    !keys.length ||
    new Set(keys).size !== keys.length ||
    keys.some((key) => parent.fields.filter((field) => field.id === key).length !== 1)
  )
    throw new Error('参照元の主キー項目が一意に見つかりません。');
  if (child.references.some((reference) => reference.id === id))
    throw new Error('参照IDが既に存在します。');
  const fields = keys.map((key) => parent.fields.find((field) => field.id === key)!);
  const localIds = fields.map((field) => parent.id + '_' + field.id);
  // Reusing a pre-existing field with the generated ID must not silently change its meaning.
  if (localIds.some((localId) => child.fields.some((field) => field.id === localId)))
    throw new Error('参照先に同名の項目があります。参照項目を確認してください。');
  const next = {
    ...child,
    fields: [
      ...child.fields,
      ...fields.map((field, index) => ({
        ...field,
        id: localIds[index]!,
        name: parent.name + '・' + field.name,
        nullable: true,
        attributes: {},
      })),
    ],
    references: [
      ...child.references,
      {
        id,
        target: parent.id,
        alias: '',
        fields: localIds,
        targetFields: keys,
        displayFields: [],
        enforce: true,
        attributes: {},
      },
    ],
  };
  return {
    ...document,
    tables: document.tables.map((table) => (table.id === childId ? next : table)),
  };
}

export const RELATION_LABELS: Record<RelationType, string> = {
  SUBTYPE: '派生',
  FAMILY: '親子',
  REFFER: '参照',
};
export function relationLabel(type: string): string {
  return RELATION_LABELS[type as RelationType] ?? type;
}
