import type { ModelDocument } from './application';

export type ModelRelationship = ModelDocument['relationships'][number];
const nativeTypes = ['FAMILY', 'REFFER', 'SUBTYPE'];

/** Modeler 1.4.49 (68f1535b), Modeler.java 10388,10485–10486,10591.
 * Forward means Table2's key references Table1; reverse means Table1 references Table2.
 * Native tests exact emptiness, not whitespace, truthiness of an expression, or nullability.
 * Eligibility is NOT proof that endpoints are valid; the renderer must validate separately.
 */
export function relationshipConstraintEligibility(relation: ModelRelationship): {
  forward: boolean;
  reverse: boolean;
} {
  return {
    forward: nativeTypes.includes(relation.type) && (relation.attributes.ExistWhen1 ?? '') === '',
    reverse: relation.type === 'SUBTYPE' && (relation.attributes.ExistWhen2 ?? '') === '',
  };
}

/** Terminal1 optionality comes from ExistWhen1 OR KEY2 nullability (and vice versa).
 * Modeler.java 16503–16529, getNotNullOfTableKey 25409–25431. Missing endpoints are
 * unknown, never silently represented as mandatory. Conditions are opaque documentation.
 */
export function relationshipExistence(document: ModelDocument, relation: ModelRelationship) {
  const keyNullable = (tableId: string, keyId: string | undefined): boolean | undefined => {
    const tables = document.tables.filter((table) => table.id === tableId);
    if (tables.length !== 1 || !keyId) return undefined;
    const table = tables[0]!;
    const keys = table.keys.filter((key) => key.id === keyId);
    if (
      keys.length !== 1 ||
      !keys[0]!.fields.length ||
      new Set(keys[0]!.fields).size !== keys[0]!.fields.length
    )
      return undefined;
    const fields = keys[0]!.fields.map((id) => table.fields.filter((field) => field.id === id));
    if (fields.some((matches) => matches.length !== 1)) return undefined;
    return fields.some((matches) => matches[0]!.nullable);
  };
  const nullable1 = keyNullable(relation.from, relation.attributes.TableKey1ID);
  const nullable2 = keyNullable(relation.to, relation.attributes.TableKey2ID);
  return ([1, 2] as const).map((side) => {
    const condition = relation.attributes[side === 1 ? 'ExistWhen1' : 'ExistWhen2'] ?? '';
    const nullable = side === 1 ? nullable2 : nullable1;
    return {
      side,
      table: side === 1 ? relation.from : relation.to,
      condition,
      oppositeKeyNullable: nullable,
      optional:
        condition !== '' || nullable === true ? true : nullable === false ? false : undefined,
    };
  });
}

export function relationshipExistenceLabel(document: ModelDocument, relation: ModelRelationship) {
  return relationshipExistence(document, relation)
    .map(
      (end) =>
        `${end.table}: ${end.optional === undefined ? '未解決' : end.optional ? '任意' : '必須'}${end.condition !== '' ? '・条件あり' : ''}${end.oppositeKeyNullable === true ? '・相手キーNULL可' : ''}`,
    )
    .join(' / ');
}

/** One immutable edit for both native attributes, preserving all other metadata/provenance.
 * FAMILY and REFFER's second attribute are retained/editable explicitly as native metadata;
 * the original key-page editor only edits REFFER/1 and SUBTYPE/1,2 (28659–28670).
 */
export function setRelationshipConditions(
  document: ModelDocument,
  id: string,
  existWhen1: string,
  existWhen2: string,
): ModelDocument {
  const matches = document.relationships.filter((relation) => relation.id === id);
  if (document.kind !== 'design' || matches.length !== 1 || !nativeTypes.includes(matches[0]!.type))
    throw new Error('設計モデルの関連ID・種別を確認してください。');
  if (
    [existWhen1, existWhen2].some((value) => typeof value !== 'string' || value.length > 2_000_000)
  )
    throw new Error('存在条件は200万文字以内の文字列を指定してください。');
  return {
    ...document,
    relationships: document.relationships.map((relation) =>
      relation !== matches[0]
        ? relation
        : {
            ...relation,
            attributes: { ...relation.attributes, ExistWhen1: existWhen1, ExistWhen2: existWhen2 },
          },
    ),
  };
}
