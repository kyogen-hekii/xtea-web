import {
  modelDomainSchema,
  validateApplication,
  type ModelDocument,
  type ModelDomain,
  type DefinitionIssue,
} from './application';
import { hydrateDomainDictionary } from './modeler-domain-provenance';

/** Shared design data types are keyed by ID, never inferred from their name or physical type. */
export function domainUses(document: ModelDocument, id: string) {
  return document.tables.flatMap((table) =>
    table.fields
      .filter((field) => field.domainId === id)
      .map((field) => ({ table: table.id, field: field.id })),
  );
}

export function previewDomainChange(
  document: ModelDocument,
  input: ModelDomain,
  operation: 'create' | 'edit',
  assignTo?: { table: string; field: string },
): {
  document: ModelDocument;
  uses: ReturnType<typeof domainUses>;
  issues: DefinitionIssue[];
} {
  document = hydrateDomainDictionary(document, true);
  const domain = modelDomainSchema.parse(input);
  const entries = document.domains?.entries ?? [];
  if (document.kind !== 'design') throw new Error('設計モデルのデータタイプだけ編集できます。');
  const matches = entries.filter((item) => item.id === domain.id);
  if (operation === 'create' && matches.length)
    throw new Error('データタイプIDが既に使用されています: ' + domain.id);
  if (operation === 'edit' && matches.length !== 1)
    throw new Error('編集対象のデータタイプIDが一意に見つかりません: ' + domain.id);
  if (assignTo && operation !== 'create')
    throw new Error('項目からの作成は新しいデータタイプに限ります。');
  // Do not silently repair an unresolved reference by creating an ID that happens to match it.
  if (operation === 'create' && domainUses(document, domain.id).length)
    throw new Error(
      '未解決のデータタイプ参照に同じIDがあります。項目の参照を確認してください: ' + domain.id,
    );
  const previous = operation === 'edit' ? matches[0] : undefined;
  const next: ModelDocument = {
    ...document,
    domains: {
      format: 1,
      entries: previous
        ? entries.map((item) => (item.id === domain.id ? domain : item))
        : [...entries, domain],
    },
    tables: document.tables.map((table) => ({
      ...table,
      fields: table.fields.map((field) =>
        field.domainId === domain.id
          ? { ...field, type: domain.type, size: domain.size, scale: domain.scale }
          : field,
      ),
    })),
  };
  // Field-originated creation is one immutable candidate, never an extra mutation at confirm.
  const candidate = assignTo
    ? assignFieldDomain(next, assignTo.table, assignTo.field, domain.id)
    : next;
  return {
    document: candidate,
    uses: domainUses(candidate, domain.id),
    issues: domainChangeIssues(candidate),
  };
}

/** Check physical correspondence even for imported relationships without Web mappings. Never guess
 * which of two same-domain key fields is intended. This is preview-only: source metadata is unchanged. */
export function domainChangeIssues(document: ModelDocument): DefinitionIssue[] {
  const issues = validateApplication({ formatVersion: 2, documents: [document], mappings: [] });
  const issue = (target: string, message: string) =>
    issues.push({ document: document.id, target, severity: 'error', message });
  const physical = (a: ModelDocument['tables'][number]['fields'][number], b: typeof a) =>
    a.type === b.type && a.size === b.size && a.scale === b.scale;
  for (const table of document.tables)
    for (const ref of table.references) {
      const targets = document.tables.filter((t) => t.id === ref.target);
      if (targets.length !== 1) {
        issue(table.id, `参照 ${ref.id}: 参照先テーブルが欠落または重複しています: ${ref.target}`);
        continue;
      }
      const primaryKeys = targets[0]!.keys.filter((k) => k.type === 'PK');
      if (!ref.targetFields.length && primaryKeys.length !== 1) {
        issue(
          table.id,
          `参照 ${ref.id}: 参照先の一次キーが欠落または重複しています。対応項目を指定してください。`,
        );
        continue;
      }
      const ids = ref.targetFields.length ? ref.targetFields : primaryKeys[0]!.fields;
      if (
        !ids.length ||
        ids.length !== ref.fields.length ||
        new Set(ids).size !== ids.length ||
        new Set(ref.fields).size !== ref.fields.length
      ) {
        issue(table.id, `参照 ${ref.id}: 対応項目の数・重複を確認してください。`);
        continue;
      }
      ids.forEach((id, i) => {
        const a = table.fields.filter((f) => f.id === ref.fields[i]);
        const b = targets[0]!.fields.filter((f) => f.id === id);
        if (a.length !== 1 || b.length !== 1)
          issue(
            table.id,
            `参照 ${ref.id}: 項目 ${ref.fields[i]} → ${id} が欠落または重複しています。`,
          );
        else if (!physical(a[0]!, b[0]!))
          issue(
            table.id,
            `参照 ${ref.id}: ${ref.fields[i]} → ${id} の型・桁・小数が一致しません。`,
          );
      });
    }
  for (const relation of document.relationships) {
    const from = document.tables.filter((t) => t.id === relation.from);
    const to = document.tables.filter((t) => t.id === relation.to);
    if (from.length !== 1 || to.length !== 1) {
      issue(relation.id, '関連の端点テーブルが欠落または重複しています。');
      continue;
    }
    const a = from[0]!.keys.filter((k) => k.id === relation.attributes.TableKey1ID);
    const b = to[0]!.keys.filter((k) => k.id === relation.attributes.TableKey2ID);
    if (
      !relation.attributes.TableKey1ID ||
      !relation.attributes.TableKey2ID ||
      a.length !== 1 ||
      b.length !== 1
    ) {
      issue(relation.id, '関連の端点キーIDが欠落または重複しています。キーを確認してください。');
      continue;
    }
    const pairs = relation.mapping?.pairs;
    const sourceFields = a[0]!.fields.map((id) => from[0]!.fields.filter((f) => f.id === id));
    const targetFields = b[0]!.fields.map((id) => to[0]!.fields.filter((f) => f.id === id));
    if (sourceFields.some((m) => m.length !== 1) || targetFields.some((m) => m.length !== 1)) {
      issue(relation.id, '関連キーの項目が欠落または重複しています。');
      continue;
    }
    const source = sourceFields.map((m) => m[0]!);
    const target = targetFields.map((m) => m[0]!);
    // Native dialog: SUBTYPE has equal PK/SK keys; FAMILY has a strict PK/SK superset;
    // REFFER has an exactly matching FK (DialogAddRelationshipOnDatamodel.java 547–560).
    const validShape =
      ['PK', 'SK'].includes(a[0]!.type) &&
      (relation.type === 'REFFER'
        ? b[0]!.type === 'FK' && target.length === source.length
        : relation.type === 'SUBTYPE'
          ? ['PK', 'SK'].includes(b[0]!.type) && target.length === source.length
          : relation.type === 'FAMILY' &&
            ['PK', 'SK'].includes(b[0]!.type) &&
            target.length > source.length);
    if (
      !validShape ||
      !source.length ||
      new Set(source.map((f) => f.id)).size !== source.length ||
      new Set(target.map((f) => f.id)).size !== target.length
    )
      issue(
        relation.id,
        `関連 ${relation.type}: 起点PK/SKと関連先キーの種別・項目数・重複を確認してください（参照FK/派生は完全一致、親子は上位集合）。`,
      );
    const sourceDomains = source.map((f) => f.domainId);
    const targetDomains = target.map((f) => f.domainId);
    if (
      sourceDomains.some((id) => !id) ||
      targetDomains.some((id) => !id) ||
      new Set(sourceDomains).size !== source.length ||
      new Set(targetDomains).size !== target.length
    )
      issue(relation.id, '関連キーのデータタイプIDが未設定または重複しています。対応が曖昧です。');
    if (
      pairs &&
      (pairs.length !== source.length ||
        new Set(pairs.map((p) => p.from)).size !== pairs.length ||
        new Set(pairs.map((p) => p.to)).size !== pairs.length ||
        source.some((f) => !pairs.some((p) => p.from === f.id)) ||
        pairs.some(
          (p) =>
            !source.some((f) => f.id === p.from && f.domainId === p.domainId) ||
            !target.some((f) => f.id === p.to && f.domainId === p.domainId),
        ))
    ) {
      issue(
        relation.id,
        '関連の保存済み項目対応がキー・データタイプと一致しません。手動で確認してください。',
      );
      continue;
    }
    for (const f of source) {
      if (
        !f.domainId ||
        (document.domains?.entries.filter((d) => d.id === f.domainId).length ?? 0) !== 1
      ) {
        issue(relation.id, `関連項目 ${f.id}: データタイプIDが欠落または重複しています。`);
        continue;
      }
      const matches = target.filter((t) => t.domainId === f.domainId);
      if (matches.length !== 1 || source.filter((s) => s.domainId === f.domainId).length !== 1) {
        issue(
          relation.id,
          `関連項目 ${f.id}: データタイプID ${f.domainId} の対応が欠落または曖昧です。`,
        );
      } else if (!physical(f, matches[0]!))
        issue(relation.id, `関連項目 ${f.id} → ${matches[0]!.id}: 型・桁・小数が一致しません。`);
    }
  }
  return issues;
}

/** Selected uses only; never alter source-tree, other fields or domain attributes. */
export function previewBulkDomainAssignment(
  document: ModelDocument,
  fromId: string,
  toId: string,
  selected: { table: string; field: string }[],
) {
  document = hydrateDomainDictionary(document, true);
  if (document.kind !== 'design' || fromId === toId)
    throw new Error('異なるデータタイプを選択してください。');
  const entries = document.domains?.entries ?? [];
  if (
    entries.filter((d) => d.id === fromId).length !== 1 ||
    entries.filter((d) => d.id === toId).length !== 1
  )
    throw new Error('移動元・移動先のデータタイプIDが一意に見つかりません。');
  const uses = domainUses(document, fromId);
  if (
    !selected.length ||
    new Set(selected.map((s) => `${s.table}\u0000${s.field}`)).size !== selected.length ||
    selected.some(
      (s) =>
        !uses.some((u) => u.table === s.table && u.field === s.field) ||
        document.tables.filter((t) => t.id === s.table).length !== 1 ||
        document.tables.find((t) => t.id === s.table)!.fields.filter((f) => f.id === s.field)
          .length !== 1,
    )
  )
    throw new Error('選択項目が空、重複、または移動元に一意に見つかりません。');
  let next = document;
  for (const use of selected) next = assignFieldDomain(next, use.table, use.field, toId);
  return { document: next, uses: selected, issues: domainChangeIssues(next) };
}

export function assignFieldDomain(
  document: ModelDocument,
  tableId: string,
  fieldId: string,
  domainId: string,
): ModelDocument {
  document = hydrateDomainDictionary(document, true);
  const matches = document.domains?.entries.filter((item) => item.id === domainId) ?? [];
  if (document.kind !== 'design' || matches.length !== 1)
    throw new Error('参照先データタイプがありません。');
  const domain = matches[0]!;
  const tables = document.tables.filter((item) => item.id === tableId);
  if (tables.length !== 1 || tables[0]!.fields.filter((item) => item.id === fieldId).length !== 1)
    throw new Error('割当対象のテーブル・項目が一意に見つかりません: ' + tableId + '.' + fieldId);
  return {
    ...document,
    tables: document.tables.map((item) =>
      item.id !== tableId
        ? item
        : {
            ...item,
            fields: item.fields.map((field) =>
              field.id !== fieldId
                ? field
                : {
                    ...field,
                    domainId,
                    type: domain.type,
                    size: domain.size,
                    scale: domain.scale,
                  },
            ),
          },
    ),
  };
}

export function deleteDomain(document: ModelDocument, id: string): ModelDocument {
  document = hydrateDomainDictionary(document, true);
  if (
    document.kind !== 'design' ||
    document.domains?.entries.filter((item) => item.id === id).length !== 1
  )
    throw new Error('削除対象のデータタイプが一意に見つかりません。');
  if (domainUses(document, id).length) throw new Error('使用中のデータタイプは削除できません。');
  return {
    ...document,
    domains: {
      format: 1,
      entries: (document.domains?.entries ?? []).filter((item) => item.id !== id),
    },
  };
}
