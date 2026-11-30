import {
  modelFieldSchema,
  newField,
  type ModelDocument,
  type ModelField,
  type ModelTable,
} from './application';
import { domainChangeIssues } from './modeler-domains';
import { relationshipWriteProblems } from './modeler-relationship-diagnostics';
import { fieldDeleteBlock } from './modeler-key';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  nativeDefinitionHasUnmanagedMetadata,
} from './native-definitions';
import type { XmlNode } from './legacy';

export const fieldAttributeTypes = ['NATIVE', 'INHERITED', 'DERIVABLE'] as const;
/** Native-only properties have exactly one owner: attributes. Typed properties own name,
 * description, nullable and physical type. PK rules are effective values, not destructive writes. */
export function tableFieldProperties(table: ModelTable, field: ModelField) {
  const pk = table.keys.some((key) => key.type === 'PK' && key.fields.includes(field.id));
  return {
    alias: field.attributes.Alias ?? '',
    attributeType: field.attributes.AttributeType ?? (field.sourceNodeId ? '' : 'NATIVE'),
    defaultValue: field.attributes.Default ?? '',
    noUpdate: pk || field.attributes.NoUpdate === 'true',
    configuredShowOnModel:
      field.attributes.ShowOnModel === 'true' ||
      (!field.sourceNodeId && field.attributes.ShowOnModel !== 'false'),
    showOnModel:
      pk ||
      field.attributes.ShowOnModel === 'true' ||
      (!field.sourceNodeId && field.attributes.ShowOnModel !== 'false'),
    pk,
  };
}
export function fieldIdentity(field: ModelField): string {
  return field.sourceNodeId ? `source:${field.sourceNodeId}` : `web:${field.id}`;
}
/** Read-through migration only. Never infer provenance for a versioned Web-created field that
 * reuses a removed business ID. Duplicate source IDs remain visible and cannot be edited by ID. */
export function hydrateFieldIdentities(document: ModelDocument): ModelDocument {
  if (document.kind !== 'design' || document.fieldIdentityVersion === 1 || !document.sourceTree)
    return document;
  let root: XmlNode | undefined;
  try {
    root = document.sourceTree ? (JSON.parse(document.sourceTree) as XmlNode) : undefined;
  } catch {
    // Older source-only documents without a parsed tree remain usable.
    return document;
  }
  return {
    ...document,
    fieldIdentityVersion: 1,
    tables: document.tables.map((table) => {
      const parents =
        root?.children?.filter(
          (node) =>
            node.name === 'Table' &&
            (table.sourceNodeId || table.templateSourceNodeId
              ? node.id === (table.sourceNodeId ?? table.templateSourceNodeId)
              : node.attributes.ID === table.id),
        ) ?? [];
      if (parents.length !== 1) return table;
      return {
        ...table,
        fields: table.fields.map((field) => {
          if (field.sourceNodeId) return field;
          const matches = parents[0]!.children.filter(
            (node) => node.name === 'TableField' && node.attributes.ID === field.id,
          );
          return matches.length === 1 ? { ...field, sourceNodeId: matches[0]!.id } : field;
        }),
      };
    }),
  };
}
function exact(document: ModelDocument, tableId: string, identity: string) {
  const tables = document.tables.filter((table) => table.id === tableId);
  if (tables.length !== 1) throw new Error('テーブルIDが不明または曖昧です。');
  const table = tables[0]!;
  const fields = table.fields.filter((field) => fieldIdentity(field) === identity);
  if (fields.length !== 1) throw new Error('項目の識別情報が不明または曖昧です。');
  return { table, field: fields[0]! };
}
export function fieldDependencies(
  document: ModelDocument,
  table: ModelTable,
  field: ModelField,
): string[] {
  const result: string[] = [];
  const keyBlock = fieldDeleteBlock(table, field.id);
  if (keyBlock) result.push(keyBlock);
  if (table.fields.filter((other) => other.id === field.id).length > 1)
    result.push('同じ項目IDが複数あり、参照が曖昧です。');
  for (const owner of document.tables)
    for (const ref of owner.references) {
      if (
        (owner.id === table.id && ref.fields.includes(field.id)) ||
        (ref.target === table.id && [...ref.targetFields, ...ref.displayFields].includes(field.id))
      )
        result.push(`参照 ${owner.id}.${ref.id}`);
    }
  // Runtime field DataSources, rules and SQL can address aliases as well as physical IDs.
  // Refuse identity removal while executable consumers exist rather than rewriting script text.
  for (const fn of document.functions) {
    if (
      (fn.table === table.id || fn.details.some((detail) => detail.table === table.id)) &&
      document.kind === 'runtime'
    )
      result.push(`機能 ${fn.id}`);
  }
  if (table.scripts.length) result.push('テーブルのルール');
  const entries = nativeDefinitionsOf(document).entries;
  const ios = entries.filter(
    (entry) => entry.kind === 'IOTable' && entry.attributes.TableID === table.id,
  );
  for (const io of ios)
    for (const entry of entries) {
      if (
        entry.kind === 'IOTableField' &&
        entry.parentId === io.id &&
        entry.attributes.FieldID === field.id &&
        (entry.attributes.Descriptions || nativeDefinitionHasUnmanagedMetadata(document, entry))
      )
        result.push(`機能の IOTableField ${entry.id}（説明・未知属性あり）`);
    }
  if (document.sourceTree && field.sourceNodeId) {
    const visit = (node: XmlNode): XmlNode | undefined =>
      node.id === field.sourceNodeId ? node : node.children.map(visit).find(Boolean);
    try {
      const source = visit(JSON.parse(document.sourceTree));
      if (source?.children.length || source?.text.trim())
        result.push('未知の子定義・テキストがあります。');
    } catch {
      result.push('元定義の識別情報を確認できません。');
    }
  }
  return [...new Set(result)];
}
function validateField(field: ModelField, previous?: ModelField) {
  modelFieldSchema.parse(field);
  if ((!previous || field.type !== previous.type) && !field.type.trim())
    throw new Error('項目の型を入力してください。');
  for (const key of ['NoUpdate', 'ShowOnModel'])
    if (
      field.attributes[key] !== previous?.attributes[key] &&
      field.attributes[key] !== undefined &&
      !['true', 'false'].includes(field.attributes[key]!)
    )
      throw new Error(key + ' は true / false です。');
  if (field.id !== previous?.id && !/^[A-Za-z0-9_-]{1,128}$/.test(field.id))
    throw new Error('項目IDは半角英数字・_・- の1～128文字です。');
  if (
    ((!previous || field.name !== previous.name) &&
      (!field.name.trim() || !isNativeXmlText(field.name))) ||
    ((!previous || field.description !== previous.description) &&
      !isNativeXmlText(field.description)) ||
    Object.entries(field.attributes).some(
      ([name, value]) =>
        ['Alias', 'Default'].includes(name) &&
        value !== previous?.attributes[name] &&
        (value.length > 20000 || !isNativeXmlText(value)),
    )
  )
    throw new Error('項目名・説明・エイリアス・既定値に無効な値があります。');
  if (
    field.attributes.AttributeType !== previous?.attributes.AttributeType &&
    field.attributes.AttributeType !== undefined &&
    !fieldAttributeTypes.includes(
      field.attributes.AttributeType as (typeof fieldAttributeTypes)[number],
    )
  )
    throw new Error('属性区分は NATIVE / INHERITED / DERIVABLE です。');
}
function physicalChanged(a: ModelField, b: ModelField) {
  return a.domainId !== b.domainId || a.type !== b.type || a.size !== b.size || a.scale !== b.scale;
}
/** Applicable field-only write validation. Existing malformed imports may be retained/repaired;
 * newly broken domain/relationship correspondence is rejected as one atomic candidate. */
export function fieldWriteProblems(
  previous: ModelDocument | undefined,
  next: ModelDocument,
): string[] {
  if (next.kind !== 'design') return [];
  const problems: string[] = [];
  const domainShape = (doc: ModelDocument) =>
    doc.domains?.entries.map((domain) => [domain.id, domain.type, domain.size, domain.scale]);
  let checkDomains =
    !!previous && JSON.stringify(domainShape(previous)) !== JSON.stringify(domainShape(next));
  for (const table of next.tables) {
    const oldTable = previous?.tables.find((old) =>
      table.sourceNodeId
        ? old.sourceNodeId === table.sourceNodeId
        : !old.sourceNodeId && old.id === table.id,
    );
    const identities = new Set<string>();
    for (const field of table.fields) {
      const identity = fieldIdentity(field);
      if (identities.has(identity)) problems.push('項目の識別情報が重複しています: ' + field.id);
      identities.add(identity);
      const old = oldTable?.fields.find((item) => fieldIdentity(item) === identity);
      if (old && JSON.stringify(old) === JSON.stringify(field)) continue;
      if (old && Object.keys(old.attributes).some((key) => !Object.hasOwn(field.attributes, key)))
        problems.push('項目の保持済みメタデータは削除できません: ' + field.id);
      // An imported/copy-template table is content, including unknown or incomplete values.
      if (!oldTable && (table.sourceNodeId || table.templateSourceNodeId)) continue;
      try {
        validateField(field, old);
      } catch (e) {
        problems.push(String(e));
      }
      if (
        table.fields.filter((item) => item.id === field.id).length !== 1 &&
        (!old || old.id !== field.id)
      )
        problems.push('項目IDが重複しています: ' + field.id);
      if (field.sourceNodeId && !old && oldTable)
        problems.push('元定義の項目識別情報は追加・変更できません。');
      if (!old || physicalChanged(old, field)) {
        if (oldTable || field.domainId) checkDomains = true;
        if (field.domainId) {
          const domains =
            next.domains?.entries.filter((domain) => domain.id === field.domainId) ?? [];
          if (
            domains.length !== 1 ||
            domains[0]!.type !== field.type ||
            domains[0]!.size !== field.size ||
            domains[0]!.scale !== field.scale
          )
            problems.push(
              `${table.id}.${field.id}: データタイプ参照・型・桁・小数が一致しません。`,
            );
        }
      }
    }
    for (const old of oldTable?.fields ?? []) {
      const current = table.fields.find((field) => fieldIdentity(field) === fieldIdentity(old));
      if (current && current.id === old.id) continue;
      if (old.sourceNodeId && !current && table.fields.some((field) => field.id === old.id))
        problems.push(`${table.id}.${old.id}: 元定義の項目識別情報は変更できません。`);
      // For Web fields a rename is represented as delete+add; dependencies still protect the old ID.
      const dependencies = fieldDependencies(next, { ...table, fields: oldTable!.fields }, old);
      problems.push(
        ...dependencies.map((use) => `${table.id}.${old.id}: 削除・ID変更できません: ${use}`),
      );
      const entries = nativeDefinitionsOf(next).entries;
      const owners = new Set(
        entries
          .filter((entry) => entry.kind === 'IOTable' && entry.attributes.TableID === table.id)
          .map((entry) => entry.id),
      );
      // Removing the projected row in the same API write must not hide unknown source/template
      // metadata. Explicitly removing its whole I/O owner still releases that dependency.
      if (previous)
        for (const entry of nativeDefinitionsOf(previous).entries) {
          if (
            entry.kind === 'IOTableField' &&
            owners.has(entry.parentId) &&
            entry.attributes.FieldID === old.id &&
            !entries.some((current) => current.id === entry.id) &&
            (entry.attributes.Descriptions || nativeDefinitionHasUnmanagedMetadata(previous, entry))
          )
            problems.push(
              `${table.id}.${old.id}: IOTableField の説明・未知属性は同時削除できません。`,
            );
        }
      if (
        entries.some(
          (entry) =>
            entry.kind === 'IOTableField' &&
            owners.has(entry.parentId) &&
            entry.attributes.FieldID === old.id,
        )
      )
        problems.push(`${table.id}.${old.id}: IOTableField の参照を先に解除してください。`);
    }
  }
  // Relationship-definition validation belongs to its editor. Initial content can contain
  // visible unknown relationships; field edits must not introduce new correspondence errors.
  if (checkDomains && previous) {
    // Relationship repair continuity is structural and per member, not a comparison of
    // aggregate display text. Use exactly the same boundary as project persistence.
    problems.push(...relationshipWriteProblems(previous, next));
    const otherErrors = (doc: ModelDocument) =>
      domainChangeIssues(doc).filter(
        (issue) => issue.severity === 'error' && issue.constraint?.kind !== 'relationship',
      );
    const before = new Set(
      otherErrors(previous).map((issue) => issue.target + ':' + issue.message),
    );
    problems.push(
      ...otherErrors(next)
        .filter((issue) => !before.has(issue.target + ':' + issue.message))
        .map((issue) => issue.target + ': ' + issue.message),
    );
  }
  return [...new Set(problems)];
}
function checked(previous: ModelDocument, next: ModelDocument): ModelDocument {
  const problems = fieldWriteProblems(previous, next);
  if (problems.length) throw new Error(problems.join('\n'));
  return next;
}
export function saveTableField(
  document: ModelDocument,
  tableId: string,
  identity: string,
  draft: ModelField,
): ModelDocument {
  document = hydrateFieldIdentities(document);
  const { table, field } = exact(document, tableId, identity);
  if (draft.sourceNodeId !== field.sourceNodeId)
    throw new Error('元定義の項目識別情報は変更できません。');
  validateField(draft, field);
  if (draft.id !== field.id) {
    const dependencies = fieldDependencies(document, table, field);
    if (dependencies.length) throw new Error('ID変更できません: ' + dependencies.join('、'));
  }
  const next = { ...draft, attributes: { ...field.attributes, ...draft.attributes } };
  let candidate = {
    ...document,
    tables: document.tables.map((item) =>
      item === table
        ? { ...table, fields: table.fields.map((item) => (item === field ? next : item)) }
        : item,
    ),
  };
  if (draft.id !== field.id) {
    const entries = nativeDefinitionsOf(candidate).entries;
    const owners = new Set(
      entries
        .filter((entry) => entry.kind === 'IOTable' && entry.attributes.TableID === tableId)
        .map((entry) => entry.id),
    );
    candidate = {
      ...candidate,
      nativeDefinitions: {
        format: 1,
        entries: entries.map((entry) =>
          entry.kind === 'IOTableField' &&
          owners.has(entry.parentId) &&
          entry.attributes.FieldID === field.id
            ? { ...entry, attributes: { ...entry.attributes, FieldID: draft.id } }
            : entry,
        ),
      },
    };
  }
  return checked(document, candidate);
}
function syncIOFields(
  document: ModelDocument,
  tableId: string,
  fieldId: string,
  operation: 'add' | 'remove',
): ModelDocument {
  if (document.kind !== 'design') return document;
  const entries = nativeDefinitionsOf(document).entries;
  const ios = entries.filter(
    (entry) => entry.kind === 'IOTable' && entry.attributes.TableID === tableId,
  );
  const ids = new Set(ios.map((entry) => entry.id));
  return {
    ...document,
    nativeDefinitions: {
      format: 1,
      entries:
        operation === 'remove'
          ? entries.filter(
              (entry) =>
                !(
                  entry.kind === 'IOTableField' &&
                  ids.has(entry.parentId) &&
                  entry.attributes.FieldID === fieldId
                ),
            )
          : [
              ...entries,
              ...ios.map((io) =>
                newNativeDefinition('IOTableField', io.id, { FieldID: fieldId, Descriptions: '' }),
              ),
            ],
    },
  };
}
function ordered(table: ModelTable): ModelTable {
  const width = Math.max(4, String(table.fields.length * 10).length);
  return {
    ...table,
    fields: table.fields.map((field, index) => ({
      ...field,
      attributes: { ...field.attributes, SortKey: String((index + 1) * 10).padStart(width, '0') },
    })),
  };
}
export function addTableField(
  document: ModelDocument,
  tableId: string,
  initial?: { id: string; name: string; alias: string; description: string },
): ModelDocument {
  document = hydrateFieldIdentities(document);
  const tables = document.tables.filter((table) => table.id === tableId);
  if (tables.length !== 1) throw new Error('テーブルIDが不明または曖昧です。');
  const table = tables[0]!;
  if (table.fields.length >= 2000) throw new Error('項目数の上限（2000）です。');
  let n = table.fields.length + 1;
  while (table.fields.some((field) => field.id === `FIELD_${n}`)) n++;
  // Native default is the first DataType in SortKey string order (Modeler.java 20440–20448).
  const domain = document.domains?.entries.toSorted((a, b) => {
    const left = a.attributes.SortKey ?? '';
    const right = b.attributes.SortKey ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  })[0];
  const field: ModelField = {
    ...newField(initial?.id ?? `FIELD_${n}`, initial?.name ?? '新しい項目'),
    description: initial?.description ?? '',
    nullable: false,
    ...(domain
      ? { domainId: domain.id, type: domain.type, size: domain.size, scale: domain.scale }
      : {}),
    attributes: {
      Alias: initial?.alias ?? '',
      AttributeType: 'NATIVE',
      NoUpdate: 'false',
      ShowOnModel: 'true',
      Default: '',
    },
  };
  return checked(
    document,
    syncIOFields(
      {
        ...document,
        tables: document.tables.map((item) =>
          item === table ? ordered({ ...table, fields: [...table.fields, field] }) : item,
        ),
      },
      tableId,
      field.id,
      'add',
    ),
  );
}
/** Native paste TableField (Modeler.java:21435–21489), extended to an atomic selection.
 * Keys and source identities belong to the original; IO membership belongs to the target. */
export function copyTableFields(
  document: ModelDocument,
  sourceTableId: string,
  identities: readonly string[],
  targetTableId = sourceTableId,
  position?: number,
): ModelDocument {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ項目をコピーできます。');
  document = hydrateFieldIdentities(document);
  if (!identities.length || new Set(identities).size !== identities.length)
    throw new Error('コピーする項目を重複なく選択してください。');
  const sources = identities.map((identity) => exact(document, sourceTableId, identity).field);
  const targets = document.tables.filter((table) => table.id === targetTableId);
  if (targets.length !== 1) throw new Error('コピー先テーブルが不明または曖昧です。');
  const target = targets[0]!;
  const source = document.tables.find((table) => table.id === sourceTableId)!;
  const selected = source.fields.filter((field) => sources.includes(field));
  const at =
    position ??
    (source === target
      ? Math.max(...selected.map((field) => source.fields.indexOf(field))) + 1
      : target.fields.length);
  if (!Number.isInteger(at) || at < 0 || at > target.fields.length)
    throw new Error('コピー先の位置が不正です。');
  if (target.fields.length + selected.length > 2000) throw new Error('項目数の上限（2000）です。');
  const used = new Set(target.fields.map((field) => field.id));
  const copies = selected.map((field) => {
    let n = 1;
    while (used.has(`FIELD_${n}`)) n++;
    const id = `FIELD_${n}`;
    used.add(id);
    const copy = structuredClone(field);
    delete copy.sourceNodeId;
    copy.id = id;
    copy.name += ' のコピー';
    return copy;
  });
  let next = {
    ...document,
    tables: document.tables.map((table) =>
      table === target
        ? ordered({
            ...target,
            fields: [...target.fields.slice(0, at), ...copies, ...target.fields.slice(at)],
          })
        : table,
    ),
  };
  for (const copy of copies) next = syncIOFields(next, targetTableId, copy.id, 'add');
  return checked(document, next);
}
export function deleteTableField(
  document: ModelDocument,
  tableId: string,
  identity: string,
): ModelDocument {
  document = hydrateFieldIdentities(document);
  const { table, field } = exact(document, tableId, identity);
  const block = fieldDependencies(document, table, field);
  if (block.length) throw new Error('削除できません: ' + block.join('、'));
  return checked(
    document,
    syncIOFields(
      {
        ...document,
        tables: document.tables.map((item) =>
          item === table
            ? ordered({ ...table, fields: table.fields.filter((item) => item !== field) })
            : item,
        ),
      },
      tableId,
      field.id,
      'remove',
    ),
  );
}
