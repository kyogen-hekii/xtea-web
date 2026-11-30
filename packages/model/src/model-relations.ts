import { primaryKey, type ModelDocument, type ModelKey, type ModelTable } from './application';
import type { XmlNode } from './legacy';
import { relationshipExistence } from './modeler-relationship-conditions';

export type RelationType = 'SUBTYPE' | 'FAMILY' | 'REFFER';
export type RelationPair = { from: string; to: string; domainId: string };
export type ModelRelation = ModelDocument['relationships'][number];
export type RelationProblem = {
  rule: string;
  side?: 1 | 2;
  field?: string;
  domain?: string;
  message: string;
};
export type RelationResult = {
  type?: RelationType;
  endpoints?: { from: string; fromKey: string; to: string; toKey: string };
  pairs: RelationPair[];
  diagnostics: string[];
  problems: RelationProblem[];
};

/** Classify selected existing keys only. Never infer identity from names or physical SQL types. */
export function classifyModelRelation(
  document: ModelDocument,
  fromTableId: string,
  fromKeyId: string,
  toTableId: string,
  toKeyId: string,
): RelationResult {
  const rejected = (problems: RelationProblem[]): RelationResult => ({
    pairs: [],
    diagnostics: problems.map((problem) => problem.message),
    problems,
  });
  const fail = (rule: string, message: string): RelationResult => rejected([{ rule, message }]);
  if (document.kind !== 'design')
    return fail('document-kind', '設計モデルの関連だけ作成できます。');
  if (!fromTableId || !toTableId)
    return fail('table-endpoint', '関連の端点テーブルIDが未設定です。');
  if (fromTableId === toTableId)
    return fail('same-table', '同じテーブルを関連付けることはできません。');
  const sourceTables = document.tables.filter((table) => table.id === fromTableId);
  const targetTables = document.tables.filter((table) => table.id === toTableId);
  if (sourceTables.length !== 1 || targetTables.length !== 1)
    return fail('table-endpoint', '関連の端点テーブルが見つからないか、一意ではありません。');
  let from = sourceTables[0]!;
  let to = targetTables[0]!;
  const sourceKeys = from.keys.filter((key) => key.id === fromKeyId);
  const targetKeys = to.keys.filter((key) => key.id === toKeyId);
  if (sourceKeys.length !== 1 || targetKeys.length !== 1 || !fromKeyId || !toKeyId)
    return fail('key-endpoint', '端点キーIDが見つからないか、一意ではありません。');
  let source = sourceKeys[0]!;
  let target = targetKeys[0]!;
  if (
    !['PK', 'SK', 'FK'].includes(source.type) ||
    !['PK', 'SK', 'FK'].includes(target.type) ||
    (source.type === 'FK' && target.type === 'FK')
  )
    return fail('key-kind', 'PK/SK同士、またはPK/SKとFKを選択してください（XK・FK同士は不可）。');
  // Native Table1 is the referenced/less-specific key, regardless of drag direction.
  if (
    source.type === 'FK' ||
    (target.type !== 'FK' && source.fields.length > target.fields.length)
  ) {
    [from, to] = [to, from];
    [source, target] = [target, source];
    [fromTableId, toTableId] = [toTableId, fromTableId];
    [fromKeyId, toKeyId] = [toKeyId, fromKeyId];
  }
  const domains = document.domains?.entries ?? [];
  const problems: RelationProblem[] = [];
  function mapped(table: ModelTable, key: ModelKey, side: 1 | 2): Map<string, string> {
    const fields = new Map<string, string>();
    const issue = (rule: string, message: string, field?: string, domain?: string) =>
      problems.push({ rule, side, field, domain, message });
    if (!key.fields.length) issue('empty-key', '空のキー項目があります。');
    for (const fieldId of new Set(key.fields)) {
      if (key.fields.filter((id) => id === fieldId).length !== 1)
        issue('duplicate-member', '重複したキー項目があります。', fieldId);
      const matches = table.fields.filter((field) => field.id === fieldId);
      if (matches.length !== 1) {
        issue('field-endpoint', 'キー項目が見つからないか重複しています。', fieldId);
        continue;
      }
      const domainId = matches[0]!.domainId;
      if (!domainId || domains.filter((domain) => domain.id === domainId).length !== 1)
        issue(
          'domain-endpoint',
          '項目のデータタイプIDが未設定、欠落、または重複しています。',
          fieldId,
          domainId,
        );
      if (!domainId) continue;
      if (
        key.fields.filter(
          (id) => table.fields.find((field) => field.id === id)?.domainId === domainId,
        ).length !== 1
      )
        issue(
          'duplicate-domain',
          'キー内のデータタイプIDが重複し、対応が曖昧です。',
          fieldId,
          domainId,
        );
      fields.set(domainId, fieldId);
    }
    return fields;
  }
  // Report every independent member defect, not just the first failure or one aggregate
  // binding snapshot. This is also the identity source for incremental import repairs.
  const a = { fields: mapped(from, source, 1) };
  const b = { fields: mapped(to, target, 2) };
  for (const [domain, field] of a.fields)
    if (!b.fields.has(domain))
      problems.push({
        rule: 'missing-domain-match',
        side: 1,
        field,
        domain,
        message: '関連先キーに対応するデータタイプがありません。',
      });
  // FAMILY permits extra target members; exact keys do not. Never pair mismatched
  // members by position or by equal physical SQL type.
  if (target.type === 'FK' || source.fields.length === target.fields.length)
    for (const [domain, field] of b.fields)
      if (!a.fields.has(domain))
        problems.push({
          rule: 'missing-domain-match',
          side: 2,
          field,
          domain,
          message: '起点キーに対応するデータタイプがありません。',
        });
  if (target.type === 'FK' && source.fields.length !== target.fields.length)
    problems.push({
      rule: 'fk-member-count',
      message: 'FKは起点キーとデータタイプ構成が完全に一致する必要があります。',
    });
  if (problems.length) return rejected(problems);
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
    return fail('duplicate-relation', 'この端点キーの関連は既に存在します。');
  return {
    type,
    endpoints: {
      from: fromTableId,
      fromKey: fromKeyId,
      to: toTableId,
      toKey: toKeyId,
    },
    pairs: [...a.fields].map(([domainId, field]) => ({
      from: field,
      to: b.fields.get(domainId)!,
      domainId,
    })),
    diagnostics: [],
    problems: [],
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
  if (!result.type || !result.endpoints) throw new Error(result.diagnostics.join(' '));
  if (!id.trim() || document.relationships.some((relation) => relation.id === id))
    throw new Error('関連IDが重複しています。');
  return {
    ...document,
    relationships: [
      ...document.relationships,
      {
        id,
        from: result.endpoints.from,
        to: result.endpoints.to,
        type: result.type,
        attributes: {
          TableKey1ID: result.endpoints.fromKey,
          TableKey2ID: result.endpoints.toKey,
          ExistWhen1: '',
          ExistWhen2: '',
        },
        mapping: { format: 1 as const, pairs: result.pairs },
      },
    ],
  };
}

export function modelRelationIdentity(relation: ModelRelation): string {
  return relation.sourceNodeId ? `source:${relation.sourceNodeId}` : `web:${relation.id}`;
}

function exactRelation(document: ModelDocument, previous: ModelRelation): ModelRelation {
  const matches = document.relationships.filter(
    (relation) => modelRelationIdentity(relation) === modelRelationIdentity(previous),
  );
  if (
    document.kind !== 'design' ||
    matches.length !== 1 ||
    JSON.stringify(matches[0]) !== JSON.stringify(previous)
  )
    throw new Error('関連が変更済み、欠落、または識別情報が重複しています。選択し直してください。');
  return matches[0]!;
}

/** Reorder root definitions without rewriting their diagram placements or XML owners. */
export function moveModelRelation(
  document: ModelDocument,
  previous: ModelRelation,
  offset: -1 | 1,
): ModelDocument {
  const selected = exactRelation(document, previous);
  const from = document.relationships.indexOf(selected);
  const to = from + offset;
  const neighbor = document.relationships[to];
  if (!neighbor) return document;
  exactRelation(document, neighbor);
  const relationships = [...document.relationships];
  [relationships[to], relationships[from]] = [selected, neighbor];
  return { ...document, relationships };
}

/** Explicit endpoint edits alone may reclassify a relationship. Keep native spelling and all
 * unmanaged attributes on every other path; conditions are owned by the condition editor. */
export function updateModelRelation(
  document: ModelDocument,
  previous: ModelRelation,
  from: string,
  fromKey: string,
  to: string,
  toKey: string,
): ModelDocument {
  const current = exactRelation(document, previous);
  const result = classifyModelRelation(
    {
      ...document,
      relationships: document.relationships.filter((item) => item !== current),
    },
    from,
    fromKey,
    to,
    toKey,
  );
  if (!result.type || !result.endpoints) throw new Error(result.diagnostics.join(' '));
  const endpoints = result.endpoints;
  const reverse = current.from === endpoints.to && current.to === endpoints.from;
  const next: ModelRelation = {
    ...current,
    from: endpoints.from,
    to: endpoints.to,
    type: result.type,
    attributes: {
      ...current.attributes,
      Table1ID: endpoints.from,
      Table2ID: endpoints.to,
      TableKey1ID: endpoints.fromKey,
      TableKey2ID: endpoints.toKey,
      ...(reverse
        ? {
            ExistWhen1: current.attributes.ExistWhen2 ?? '',
            ExistWhen2: current.attributes.ExistWhen1 ?? '',
          }
        : {}),
    },
    mapping: { format: 1, pairs: result.pairs },
  };
  return {
    ...document,
    relationships: document.relationships.map((item) => (item === current ? next : item)),
  };
}

export function removeModelRelation(
  document: ModelDocument,
  previous: ModelRelation,
): ModelDocument {
  const current = exactRelation(document, previous);
  const remaining = document.relationships.filter((item) => item !== current);
  return {
    ...document,
    relationships: remaining,
    // A duplicate imported business ID can still be owned by another native relationship.
    diagrams: remaining.some((item) => item.id === current.id)
      ? document.diagrams
      : document.diagrams.map((diagram) => ({
          ...diagram,
          relations: diagram.relations.filter((item) => item.relationship !== current.id),
        })),
  };
}

/** Read-only semantic/mapping diagnostics. Never normalize or reclassify imported definitions.
 * Physical type checks and condition syntax deliberately remain separate (M11). */
export function modelRelationDiagnostics(
  document: ModelDocument,
  relation: ModelRelation,
): string[] {
  if (document.kind !== 'design') return [];
  const diagnostics: string[] = [];
  if (document.relationships.filter((item) => item.id === relation.id).length !== 1)
    diagnostics.push('関連IDが重複しています。図の関連指定が曖昧です。');
  if (!['SUBTYPE', 'FAMILY', 'REFFER'].includes(relation.type))
    diagnostics.push(`未対応の関連種別を保持中です: ${relation.type}`);
  const owners = document.relationships.filter(
    (item) => modelRelationIdentity(item) === modelRelationIdentity(relation),
  );
  if (owners.length > 1) diagnostics.push('関連の識別情報が重複しています。');
  const result = classifyModelRelation(
    {
      ...document,
      // Exclude exactly one resolved owner, never all aliases of an ambiguous identity.
      relationships:
        owners.length === 1
          ? document.relationships.filter((item) => item !== owners[0])
          : document.relationships,
    },
    relation.from,
    relation.attributes.TableKey1ID ?? '',
    relation.to,
    relation.attributes.TableKey2ID ?? '',
  );
  diagnostics.push(...result.diagnostics);
  if (
    result.type &&
    (result.type !== relation.type ||
      result.endpoints?.from !== relation.from ||
      result.endpoints?.to !== relation.to)
  )
    diagnostics.push(
      '保存された関連種別・方向が端点キーの意味と一致しません。定義を保持しています。',
    );
  if (relation.mapping && result.type) {
    const pairKey = (pair: RelationPair) => JSON.stringify([pair.from, pair.to, pair.domainId]);
    const expected =
      result.endpoints?.from === relation.from
        ? result.pairs
        : result.pairs.map((pair) => ({
            ...pair,
            from: pair.to,
            to: pair.from,
          }));
    const actual = relation.mapping.pairs.map(pairKey).sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected.map(pairKey).sort()))
      diagnostics.push(
        '保存済み項目対応が端点キー・データタイプと一致しません。再選択してください。',
      );
  }
  return diagnostics;
}

/** A Web JSON transfer carries the original tree, not a trusted semantic baseline. Resolve only
 * unique native root owners; canonical IDs/endpoints may have been edited since the XML import. */
function transferredRelationOwners(document: ModelDocument): Set<string> {
  const none = new Set<string>();
  if (!document.sourceTree) return none;
  try {
    const root = JSON.parse(document.sourceTree) as XmlNode | null;
    const pending = [root];
    const ids = new Set<string>();
    const duplicates = new Set<string>();
    while (pending.length) {
      const node = pending.pop();
      if (
        !node ||
        typeof node.id !== 'string' ||
        !node.id ||
        typeof node.name !== 'string' ||
        typeof node.path !== 'string' ||
        typeof node.text !== 'string' ||
        !node.attributes ||
        typeof node.attributes !== 'object' ||
        Array.isArray(node.attributes) ||
        Object.values(node.attributes).some((value) => typeof value !== 'string') ||
        !Array.isArray(node.children)
      )
        return none;
      if (ids.has(node.id)) duplicates.add(node.id);
      ids.add(node.id);
      for (const child of node.children) pending.push(child);
    }
    if (root?.name !== 'System') return none;
    const deleted = new Set(document.deletedDefinitionSources?.ownerIds ?? []);
    return new Set(
      root.children
        .filter(
          (node) =>
            node.name === 'Relationship' && !duplicates.has(node.id) && !deleted.has(node.id),
        )
        .map((node) => node.id),
    );
  } catch {
    return none;
  }
}

/** Save boundary: inherited defects remain visible, but cannot be copied to new/changed relations
 * or introduced by endpoint/domain edits. Runtime references are a different definition model. */
export function modelRelationWriteProblems(
  previous: ModelDocument | undefined,
  next: ModelDocument,
  restoreNativeOwners = false,
): string[] {
  if (next.kind !== 'design') return [];
  // Explicit portable replacement may restore deleted owners from its validated tree.
  // This is not a semantic baseline: every new/restored relation still passes classification.
  const transferredOwners =
    !previous || restoreNativeOwners ? transferredRelationOwners(next) : new Set<string>();
  return next.relationships.flatMap((relation) => {
    // Only the trusted XML import establishes a semantic baseline. New Web JSON documents
    // may bind real native owners, but never skip diagnostics via provenance/missing mappings.
    const candidates =
      previous?.relationships.filter(
        (item) => modelRelationIdentity(item) === modelRelationIdentity(relation),
      ) ?? [];
    const old = candidates.length === 1 ? candidates[0] : undefined;
    const provenanceProblems = [
      ...(next.relationships.filter(
        (item) => modelRelationIdentity(item) === modelRelationIdentity(relation),
      ).length !== 1
        ? ['関連の識別情報が重複しています。']
        : []),
      ...((relation.sourceNodeId && !old && !transferredOwners.has(relation.sourceNodeId)) ||
      (!relation.sourceNodeId &&
        previous?.relationships.some((item) => item.sourceNodeId && item.id === relation.id))
        ? ['元定義の関連識別情報は追加・変更・削除できません。']
        : []),
    ];
    const semantic = (item: ModelRelation) =>
      JSON.stringify([
        item.id,
        item.type,
        item.from,
        item.to,
        item.attributes.TableKey1ID,
        item.attributes.TableKey2ID,
        item.mapping,
      ]);
    const dependency = (doc: ModelDocument, item: ModelRelation) =>
      JSON.stringify(
        [
          [item.from, item.attributes.TableKey1ID],
          [item.to, item.attributes.TableKey2ID],
        ].map(([tableId, keyId]) =>
          doc.tables
            .filter((table) => table.id === tableId)
            .map((table) =>
              table.keys
                .filter((key) => key.id === keyId)
                .map((key) => [
                  key.type,
                  [...key.fields]
                    .sort()
                    .map((id) => [
                      id,
                      table.fields
                        .filter((field) => field.id === id)
                        .map((field) => [
                          field.domainId,
                          doc.domains?.entries.filter((domain) => domain.id === field.domainId)
                            .length,
                        ]),
                    ]),
                ]),
            ),
        ),
      );
    const unchanged =
      old &&
      previous &&
      semantic(old) === semantic(relation) &&
      dependency(previous, old) === dependency(next, relation);
    const before = unchanged ? modelRelationDiagnostics(previous, old) : [];
    // M11 incremental repairs retain individual defects, not an entire dependency snapshot.
    // Only classifier defects with identical structured identities may survive a repair;
    // stale mappings, orientation and provenance remain subject to M10's stricter guard.
    if (!unchanged && old && previous && semantic(old) === semantic(relation)) {
      const classify = (doc: ModelDocument, item: ModelRelation) =>
        classifyModelRelation(
          { ...doc, relationships: [] },
          item.from,
          item.attributes.TableKey1ID ?? '',
          item.to,
          item.attributes.TableKey2ID ?? '',
        ).problems;
      const identity = ({ message: _message, ...problem }: RelationProblem) =>
        JSON.stringify(problem);
      const inherited = classify(previous, old).map(identity);
      for (const problem of classify(next, relation)) {
        const index = inherited.indexOf(identity(problem));
        if (index >= 0) {
          before.push(problem.message);
          inherited.splice(index, 1);
        }
      }
    }
    const removedAttributes = old
      ? Object.keys(old.attributes).filter(
          (key) =>
            !Object.hasOwn(relation.attributes, key) &&
            ![
              'ID',
              'Type',
              'Table1ID',
              'Table2ID',
              'TableKey1ID',
              'TableKey2ID',
              'ExistWhen1',
              'ExistWhen2',
            ].includes(key),
        )
      : [];
    return [
      ...provenanceProblems,
      ...modelRelationDiagnostics(next, relation).filter((message) => !before.includes(message)),
      ...removedAttributes.map((key) => `保持済みの未知属性は削除できません: ${key}`),
    ].map((message) => `関連 ${relation.id}: ${message}`);
  });
}

/** Names are presentation only. Resolve scoped IDs before composing the native key tooltip. */
export function modelRelationEndpointLabel(
  document: ModelDocument,
  relation: ModelRelation,
  side: 'source' | 'target',
): string {
  const tableId = side === 'source' ? relation.from : relation.to;
  const keyId = relation.attributes[side === 'source' ? 'TableKey1ID' : 'TableKey2ID'];
  const tables = document.tables.filter((item) => item.id === tableId);
  const table = tables.length === 1 ? tables[0] : undefined;
  const keys = table?.keys.filter((item) => item.id === keyId && !!keyId) ?? [];
  const key = keys.length === 1 ? keys[0] : undefined;
  const fields =
    key?.fields
      .map((id) => {
        const matches = table!.fields.filter((field) => field.id === id);
        return matches.length === 1 ? matches[0]!.name || id : `${id} (?)`;
      })
      .join(', ') ?? '?';
  const condition = relation.attributes[side === 'source' ? 'ExistWhen1' : 'ExistWhen2'];
  return `${table?.name || tableId || '?'} [${key?.type ?? '?'}] #${keyId || '?'} (${fields})${condition ? ` ; ${condition}` : ''}`;
}

export type RelationTerminal = {
  shape: 'one' | 'many' | 'broken' | 'unknown';
  cardinality: string;
};
/** Modeler 1.4.49 Modeler.java 16504–16530, 16717–16930. Conditions affect the opposite
 * key's terminal; FAMILY target is identifying-many, REFFER target is broken/non-identifying. */
export function modelRelationTerminals(
  document: ModelDocument,
  relation: ModelRelation,
): { source: RelationTerminal; target: RelationTerminal } {
  if (modelRelationDiagnostics(document, relation).length)
    return {
      source: { shape: 'unknown', cardinality: '?' },
      target: { shape: 'unknown', cardinality: '?' },
    };
  const existence = relationshipExistence(document, relation);
  return {
    source: {
      shape: 'one',
      cardinality: existence[0]!.optional ? '0..1' : '1',
    },
    target:
      relation.type === 'SUBTYPE'
        ? {
            shape: 'one',
            cardinality: existence[1]!.optional ? '0..1' : '1',
          }
        : {
            shape: relation.type === 'FAMILY' ? 'many' : 'broken',
            cardinality: '多',
          },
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
