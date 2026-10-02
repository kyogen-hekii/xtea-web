import {
  modelDomainSchema,
  validateApplication,
  type ModelDocument,
  type ModelDomain,
  type DefinitionIssue,
} from './application';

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
): {
  document: ModelDocument;
  uses: ReturnType<typeof domainUses>;
  issues: DefinitionIssue[];
} {
  const domain = modelDomainSchema.parse(input);
  const entries = document.domains?.entries ?? [];
  if (document.kind !== 'design') throw new Error('設計モデルのデータタイプだけ編集できます。');
  const matches = entries.filter((item) => item.id === domain.id);
  if (operation === 'create' && matches.length)
    throw new Error('データタイプIDが既に使用されています: ' + domain.id);
  if (operation === 'edit' && matches.length !== 1)
    throw new Error('編集対象のデータタイプIDが一意に見つかりません: ' + domain.id);
  const previous = operation === 'edit' ? matches[0] : undefined;
  const uses = domainUses(document, domain.id);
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
  // Re-run the same validator used by draft save/apply, including relationship endpoints.
  return {
    document: next,
    uses,
    issues: validateApplication({ formatVersion: 2, documents: [next], mappings: [] }),
  };
}

export function assignFieldDomain(
  document: ModelDocument,
  tableId: string,
  fieldId: string,
  domainId: string,
): ModelDocument {
  const matches = document.domains?.entries.filter((item) => item.id === domainId) ?? [];
  if (document.kind !== 'design' || matches.length !== 1)
    throw new Error('参照先データタイプがありません。');
  const domain = matches[0]!;
  const table = document.tables.find((item) => item.id === tableId);
  if (!table || !table.fields.some((item) => item.id === fieldId))
    throw new Error('項目がありません。');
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
  if (domainUses(document, id).length) throw new Error('使用中のデータタイプは削除できません。');
  return {
    ...document,
    domains: {
      format: 1,
      entries: (document.domains?.entries ?? []).filter((item) => item.id !== id),
    },
  };
}
