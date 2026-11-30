import {
  modelDocumentSchema,
  newTable,
  newField,
  type ModelDocument,
  type ModelTable,
} from './application';
import { isNativeXmlText, nativeDefinitionsOf } from './native-definitions';
import type { XmlNode } from './legacy';

export function tableIdentity(table: ModelTable): string {
  return table.sourceNodeId ? `source:${table.sourceNodeId}` : `web:${table.id}`;
}
export function tableByIdentity(document: ModelDocument, identity: string): ModelTable | undefined {
  return document.tables.find((table) => tableIdentity(table) === identity);
}
function source(document: ModelDocument, table: ModelTable): XmlNode | undefined {
  if (!document.sourceTree || !table.sourceNodeId) return undefined;
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const matches = root.children.filter(
    (node) => node.name === 'Table' && node.id === table.sourceNodeId,
  );
  if (matches.length !== 1)
    throw new Error('元定義のテーブルを一意に特定できません。再取り込みしてください。');
  return matches[0];
}
function validate(document: ModelDocument, table: ModelTable, previous?: ModelTable) {
  if (
    !/^[A-Za-z0-9_-]{1,128}$/.test(table.id) &&
    !(previous?.sourceNodeId && table.id === `native:${previous.sourceNodeId}`)
  )
    throw new Error('テーブルIDは半角英数字・_・- の1～128文字で入力してください。');
  if (
    table.id !== previous?.id &&
    document.tables.some((other) => other !== previous && other.id === table.id)
  )
    throw new Error('同じテーブルIDが存在します。');
  if (!table.name.trim() || table.name.length > 240 || !isNativeXmlText(table.name))
    throw new Error('テーブル名を入力してください（240文字以内）。');
  if (
    table.description.length > 20000 ||
    !isNativeXmlText(table.description) ||
    Object.entries(table.attributes).some(
      ([key, value]) =>
        ['Alias', 'SortKey', 'SynchFile', 'TableTypeID'].includes(key) &&
        (value.length > 20000 || !isNativeXmlText(value)),
    )
  )
    throw new Error('テーブル属性に無効な文字または長すぎる値があります。');
  if (table.group && !document.groups.some((group) => group.id === table.group))
    throw new Error('所属サブシステムが存在しません。');
}
/** Source-backed consumers plus projected runtime references. Never guess which duplicate ID a reference means. */
export function tableDependencies(document: ModelDocument, table: ModelTable): string[] {
  const id = table.sourceNodeId && table.id === `native:${table.sourceNodeId}` ? '' : table.id;
  const result: string[] = [];
  if (id && document.tables.filter((other) => other.id === id).length > 1)
    result.push('同じIDのテーブルが複数あり、参照先が曖昧です');
  if (id) {
    for (const relation of document.relationships)
      if (relation.from === id || relation.to === id) result.push(`関連 ${relation.id}`);
    for (const owner of document.tables)
      if (owner !== table && owner.references.some((ref) => ref.target === id))
        result.push(`テーブル ${owner.id} の参照`);
    for (const fn of document.functions) {
      if (fn.table === id || fn.details.some((detail) => detail.table === id))
        result.push(`機能 ${fn.id}`);
    }
    for (const entry of nativeDefinitionsOf(document).entries)
      if (entry.kind === 'IOTable' && entry.attributes.TableID === id)
        result.push(`機能の IOTable ${entry.id}`);
    for (const diagram of document.diagrams)
      if (diagram.nodes.some((node) => node.table === id) && diagram.id !== table.group)
        result.push(`サブシステム ${diagram.id} の表示`);
  }
  return [...new Set(result)];
}
function requireIndependent(document: ModelDocument, table: ModelTable, operation: string) {
  const dependencies = tableDependencies(document, table);
  if (dependencies.length)
    throw new Error(
      `${operation}できません。先に参照を解除してください: ${dependencies.join('、')}`,
    );
}
export function saveTable(
  document: ModelDocument,
  identity: string,
  draft: ModelTable,
): ModelDocument {
  const previous = tableByIdentity(document, identity);
  if (!previous) throw new Error('テーブルが見つかりません。');
  source(document, previous);
  if (
    draft.sourceNodeId !== previous.sourceNodeId ||
    draft.templateSourceNodeId !== previous.templateSourceNodeId
  )
    throw new Error('元定義の識別情報は変更できません。');
  // Native updateFieldsForTable records only a real edit (Modeler.java 28423–28488).
  // In particular, confirming an untouched import must not materialize omitted empty
  // attributes, create a history entry or invalidate a pending redo branch.
  if (JSON.stringify(draft) === JSON.stringify(previous)) return document;
  validate(document, draft, previous);
  if (draft.id !== previous.id) requireIndependent(document, previous, 'ID変更');
  // Leave fields, keys and unknown attributes unchanged on metadata edits.
  const next = {
    ...draft,
    references:
      draft.id === previous.id
        ? draft.references
        : draft.references.map((ref) =>
            ref.target === previous.id
              ? { ...ref, target: draft.id, attributes: { ...ref.attributes, ToTable: draft.id } }
              : ref,
          ),
    attributes: {
      ...draft.attributes,
      ID: draft.id,
      Name: draft.name,
      SubsystemID: draft.group,
      Descriptions: draft.description.replaceAll('\n', '#EOL#'),
    },
  };
  return modelDocumentSchema.parse({
    ...document,
    tables: document.tables.map((table) => (table === previous ? next : table)),
    diagrams: document.diagrams.map((diagram) => ({
      ...diagram,
      nodes: diagram.nodes.map((node) =>
        node.table === previous.id ? { ...node, table: next.id } : node,
      ),
    })),
  });
}
export function createTable(
  document: ModelDocument,
  group = '',
): { document: ModelDocument; table: ModelTable } {
  let index = document.tables.length + 1;
  while (document.tables.some((table) => table.id === `TABLE_${index}`)) index++;
  const table = newTable(`TABLE_${index}`, '新しいテーブル', document.tables.length);
  table.group = group;
  table.attributes = {
    ID: table.id,
    Name: table.name,
    SubsystemID: group,
    Descriptions: '',
    SortKey: '',
    Alias: '',
    SynchFile: '',
    TableTypeID: '',
  };
  table.fields = [{ ...newField('ID', '識別子'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'], id: '1', sortKey: '' }];
  return {
    table,
    document: {
      ...document,
      tables: [...document.tables, table],
      diagrams: document.diagrams.map((diagram) =>
        diagram.id === group
          ? {
              ...diagram,
              nodes: [
                ...diagram.nodes,
                { table: table.id, ...table.position, visible: true, instance: '', attributes: {} },
              ],
            }
          : diagram,
      ),
    },
  };
}
export function copyTable(
  document: ModelDocument,
  identity: string,
): { document: ModelDocument; table: ModelTable } {
  const original = tableByIdentity(document, identity);
  if (!original) throw new Error('コピー元が見つかりません。');
  source(document, original);
  let number = 1;
  while (document.tables.some((table) => table.id === `${original.id}_COPY_${number}`)) number++;
  const id = `${original.id}_COPY_${number}`;
  if (id.length > 128) throw new Error('コピー先IDが長すぎます。先にIDを短くしてください。');
  const table: ModelTable = structuredClone(original);
  table.id = id;
  table.name += ' (コピー)';
  table.code = id;
  delete table.sourceNodeId;
  delete table.externalSync;
  if (original.sourceNodeId) table.templateSourceNodeId = original.sourceNodeId;
  table.position = { x: original.position.x + 40, y: original.position.y + 40 };
  table.attributes = { ...table.attributes, ID: id, Name: table.name, SubsystemID: table.group };
  // Field/key IDs are local to each Table. Cross-table Refer targets stay outbound; self targets rebind.
  table.references = table.references.map((ref) => ({
    ...ref,
    id: crypto.randomUUID(),
    target: ref.target === original.id ? id : ref.target,
    attributes: { ...ref.attributes, ...(ref.target === original.id ? { ToTable: id } : {}) },
  }));
  table.scripts = table.scripts.map((script) => ({ ...script, id: crypto.randomUUID() }));
  return {
    table,
    document: {
      ...document,
      tables: [...document.tables, table],
      diagrams: document.diagrams.map((diagram) =>
        diagram.id === table.group
          ? {
              ...diagram,
              nodes: [
                ...diagram.nodes,
                { table: id, ...table.position, visible: true, instance: '', attributes: {} },
              ],
            }
          : diagram,
      ),
    },
  };
}
export function deleteTable(document: ModelDocument, identity: string): ModelDocument {
  const table = tableByIdentity(document, identity);
  if (!table) throw new Error('テーブルが見つかりません。');
  const native = source(document, table);
  if (
    native?.children.some(
      (node) =>
        !['TableField', 'TableKey', 'Refer', 'Script'].includes(node.name) ||
        (node.name === 'TableKey'
          ? node.children.some(
              (child) => child.name !== 'TableKeyField' || child.children.length > 0,
            )
          : node.children.length > 0),
    )
  )
    throw new Error('未知の子定義があります。削除すると失われるため削除できません。');
  requireIndependent(document, table, '削除');
  return {
    ...document,
    tables: document.tables.filter((item) => item !== table),
    diagrams: document.diagrams.map((diagram) => ({
      ...diagram,
      nodes: diagram.nodes.filter((node) => node.table !== table.id),
    })),
  };
}
