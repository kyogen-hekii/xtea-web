import { z } from 'zod';
import { modelDocumentSchema, newTable, type ModelDocument } from './application';
import {
  addTableField,
  fieldIdentity,
  hydrateFieldIdentities,
  saveTableField,
} from './modeler-fields';
import { saveDesignFunction } from './modeler-design-functions';
import { saveSubsystem } from './modeler-subsystems';
import { classificationEntries } from './modeler-classifications';
import { changeRoleTask, roleTaskEntries } from './modeler-roles';
import { decodeLegacyEol, encodeLegacyEol } from './system-content';
import { isNativeXmlText, nativeDefinitionsOf, newNativeDefinition } from './native-definitions';
import {
  appendImportTables,
  importIds,
  importMessage,
  requireImportGroup,
  visibleFieldId,
  visibleFunctionId,
  visibleGroupId,
  visibleTableId,
  type ModelerImportPreview,
} from './modeler-import-common';

export const modelerBulkListSchema = z
  .object({
    kind: z.enum(['table', 'field', 'function', 'subsystem', 'Role', 'Task', 'SubjectArea']),
    parent: z.string().max(256),
    mode: z.enum(['add', 'update']),
    text: z.string().max(200_000),
  })
  .strict();
export type ModelerBulkList = z.infer<typeof modelerBulkListSchema>;
type Row = { id: string; name: string; description: string };
type Entry = { key: string; row: Row; write: (document: ModelDocument, row: Row) => ModelDocument };

function list(document: ModelDocument, { kind, parent }: ModelerBulkList): Entry[] {
  switch (kind) {
    case 'table':
      return document.tables.flatMap((table, index) =>
        table.group !== parent
          ? []
          : [
              {
                key: String(index),
                row: {
                  id: visibleTableId(table),
                  name: table.name,
                  description: table.description,
                },
                write: (doc, row) => ({
                  ...doc,
                  tables: doc.tables.map((item, i) =>
                    i !== index
                      ? item
                      : {
                          ...item,
                          code: row.id,
                          name: row.name,
                          description: row.description,
                          attributes: {
                            ...item.attributes,
                            SortKey: row.id,
                            Name: row.name,
                            Descriptions: encodeLegacyEol(row.description),
                          },
                        },
                  ),
                }),
              },
            ],
      );
    case 'field': {
      const tables = document.tables.filter((table) => table.id === parent);
      if (tables.length !== 1) throw new Error('テーブルを一意に選択してください。');
      return tables[0]!.fields.map((field) => ({
        key: fieldIdentity(field),
        row: { id: visibleFieldId(field), name: field.name, description: field.description },
        write: (doc, row) =>
          saveTableField(doc, parent, fieldIdentity(field), {
            ...field,
            name: row.name,
            description: row.description,
            attributes: { ...field.attributes, Alias: row.id },
          }),
      }));
    }
    case 'function':
      return document.functions.flatMap((fn, index) =>
        fn.group !== parent
          ? []
          : [
              {
                key: String(index),
                row: {
                  id: visibleFunctionId(fn),
                  name: fn.name,
                  description: decodeLegacyEol(fn.description),
                },
                write: (doc, row) => ({
                  ...doc,
                  functions: doc.functions.map((item, i) =>
                    i !== index
                      ? item
                      : {
                          ...item,
                          name: row.name,
                          description: row.description,
                          attributes: {
                            ...item.attributes,
                            SortKey: row.id,
                            Name: row.name,
                            Descriptions: encodeLegacyEol(row.description),
                          },
                        },
                  ),
                }),
              },
            ],
      );
    case 'subsystem':
      return document.groups.map((group) => ({
        key: group.sourceNodeId ?? group.id,
        row: { id: visibleGroupId(group), name: group.name, description: group.description ?? '' },
        write: (doc, row) =>
          saveSubsystem(
            doc,
            { ...group, sortKey: row.id, name: row.name, description: row.description },
            group.id,
          ),
      }));
    default: {
      const entries =
        kind === 'SubjectArea'
          ? nativeDefinitionsOf(document).entries.filter((entry) => entry.kind === kind)
          : kind === 'Role'
            ? roleTaskEntries(document, 'Role')
            : roleTaskEntries(document, 'Task', parent);
      if (kind === 'Task' && !roleTaskEntries(document, 'Role').some((role) => role.id === parent))
        throw new Error('所属職種を選択してください。');
      return entries.map((entry) => ({
        key: entry.id,
        row: {
          id: entry.attributes.SortKey ?? '',
          name: entry.attributes.Name ?? '',
          description: decodeLegacyEol(entry.attributes.Descriptions ?? ''),
        },
        write: (doc, row) => ({
          ...doc,
          nativeDefinitions: {
            format: 1,
            entries: nativeDefinitionsOf(doc).entries.map((item) =>
              item.id !== entry.id ||
              (item.kind !== 'SubjectArea' && item.kind !== 'Role' && item.kind !== 'Task')
                ? item
                : {
                    ...item,
                    attributes: {
                      ...item.attributes,
                      SortKey: row.id,
                      Name: row.name,
                      Descriptions: encodeLegacyEol(row.description),
                    },
                  },
            ),
          },
        }),
      }));
    }
  }
}

const newNames: Record<ModelerBulkList['kind'], string> = {
  table: '新しいテーブル',
  field: '新しい項目',
  function: '新しい機能',
  subsystem: '新しいサブシステム',
  Role: '新しい職種',
  Task: '新しい担当業務',
  SubjectArea: '新しい業務フロー',
};
function add(document: ModelDocument, { kind, parent }: ModelerBulkList, row: Row) {
  const classification = (kind: Parameters<typeof classificationEntries>[1]) => {
    const entries = classificationEntries(document, kind);
    const id = entries[0]?.attributes.ID ?? '';
    if (
      entries.length &&
      (!id || entries.filter((entry) => entry.attributes.ID === id).length !== 1)
    )
      throw new Error('既定の分類 ID が未設定または重複しています: ' + kind);
    return id;
  };
  const description = encodeLegacyEol(row.description);
  const meta = { Name: row.name, SortKey: row.id, Descriptions: description };
  switch (kind) {
    case 'table': {
      const id = importIds(document.tables.map((table) => table.id))();
      return appendImportTables(document, [
        {
          ...newTable(id, row.name),
          code: row.id,
          group: parent,
          description: row.description,
          keys: [{ type: 'PK', id: '1', sortKey: '', fields: [] }],
          attributes: {
            ...meta,
            ID: id,
            SubsystemID: parent,
            TableTypeID: classification('TableType'),
          },
        },
      ]);
    }
    case 'field': {
      const ids = document.tables
        .find((table) => table.id === parent)!
        .fields.map((field) => field.id);
      return addTableField(document, parent, { ...row, id: importIds(ids)(), alias: row.id });
    }
    case 'subsystem':
      return saveSubsystem(document, {
        id: importIds([...document.groups, ...document.diagrams].map((item) => item.id))(),
        name: row.name,
        sortKey: row.id,
        description: row.description,
      });
    case 'function': {
      const id = importIds(document.functions.map((fn) => fn.id))();
      const next = saveDesignFunction(
        document,
        {
          ID: id,
          Name: row.name,
          Descriptions: row.description,
          DocFile: '',
          FunctionTypeID: classification('FunctionType'),
        },
        undefined,
        parent,
      );
      return {
        ...next,
        functions: next.functions.map((item) =>
          item.id !== id ? item : { ...item, attributes: { ...item.attributes, SortKey: row.id } },
        ),
      };
    }
    default: {
      const entries = nativeDefinitionsOf(document).entries;
      const id = importIds(
        entries.flatMap((entry) => (entry.kind === kind ? [entry.attributes.ID ?? ''] : [])),
      )();
      if (kind === 'Task')
        return changeRoleTask(
          document,
          kind,
          {
            ...meta,
            ID: id,
            Descriptions: row.description,
            TaskTypeID: classification('TaskType'),
          },
          parent,
        );
      const entry =
        kind === 'Role'
          ? newNativeDefinition('Role', '$system', {
              ...meta,
              ID: id,
              DepartmentID: classification('Department'),
            })
          : newNativeDefinition('SubjectArea', '$system', {
              ...meta,
              ID: id,
              BoundaryPosition: '70,70',
              BoundarySize: '700,500',
            });
      return {
        ...document,
        nativeDefinitions: { format: 1 as const, entries: [...entries, entry] },
      };
    }
  }
}

/** Native Modeler.java 32498–32551, 27458–27511. Empty cells preserve existing values;
 * preserve physical TSV columns instead of StringTokenizer's collapsing interior blanks. */
export function previewModelerBulkList(
  document: ModelDocument,
  input: ModelerBulkList,
): ModelerImportPreview {
  const log: ModelerImportPreview['log'] = [];
  let draft = document;
  try {
    if (document.kind !== 'design') throw new Error('設計モデルでのみ利用できます。');
    if (input.kind === 'table' || input.kind === 'function')
      requireImportGroup(document, input.parent);
    if (input.kind === 'field') draft = hydrateFieldIdentities(draft);
    const original = list(draft, input);
    const touched = new Set<string>();
    const lines = input.text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    if (lines.at(-1) === '') lines.pop();
    if (lines.length > 2000) throw new Error('一覧は2000行までです。');
    for (const [index, text] of lines.entries()) {
      const line = index + 1;
      if (!text.trim()) continue;
      try {
        const cells = text.split('\t');
        if (cells.length > 3) throw new Error('列は ID・名称・説明の3列までです。');
        const [id = '', name = '', description = ''] = cells.map((cell) => cell.trim());
        if (!id && !name) {
          log.push({ line, level: 'warning', message: 'ID・名称が空欄のため対象外です。' });
          continue;
        }
        if (
          id.length > (input.kind === 'subsystem' ? 64 : 128) ||
          name.length > 240 ||
          description.length > 20000 ||
          !cells.every(isNativeXmlText)
        )
          throw new Error('入力に無効な文字または長すぎる値があります。');
        if (input.mode === 'add' && !name) {
          log.push({ line, level: 'warning', message: '一覧追加では名称が空欄の行は対象外です。' });
          continue;
        }
        const ids = id ? original.filter(({ row }) => row.id === id) : [];
        const names = name ? original.filter(({ row }) => row.name === name) : [];
        const matches = ids.length ? ids : names;
        if (matches.length > 1)
          throw new Error('照合先が重複しています: ' + (ids.length ? id : name));
        const match = matches[0];
        if (input.mode === 'add' && match)
          throw new Error('既存の ID または名称と重複しています。');
        if (match && touched.has(match.key)) throw new Error('同じ定義を複数行で更新できません。');
        const row = {
          id: id || match?.row.id || '',
          name: name || (match ? match.row.name : newNames[input.kind]),
          description: description || match?.row.description || '',
        };
        const current = list(draft, input);
        const keep = match ? current.find((item) => item.key === match.key) : undefined;
        if (match && (!keep || current.filter((item) => item.key === match.key).length !== 1))
          throw new Error('内部 ID が重複しているか見つかりません。');
        if (
          current.some(
            (item) =>
              item !== keep &&
              ((row.id && item.row.id === row.id) || (name && item.row.name === row.name)),
          )
        )
          throw new Error('更新後の ID または名称が他の定義と重複します。');
        if (keep) {
          draft = keep.write(draft, row);
          touched.add(keep.key);
          if (!ids.length)
            log.push({ line, level: 'warning', message: '名称で照合しました: ' + name });
        } else draft = add(draft, input, row);
        log.push({
          line,
          level: 'change',
          message: `${match ? '更新' : '追加'}: ${row.name}${row.id ? ` (${row.id})` : ''}`,
        });
      } catch (error) {
        log.push({ line, level: 'error', message: importMessage(error) });
      }
    }
    if (
      !log.some((entry) => entry.level === 'change') &&
      !log.some((entry) => entry.level === 'error')
    )
      throw new Error('追加・更新する行がありません。');
    return log.some((entry) => entry.level === 'error')
      ? { log }
      : { log, document: modelDocumentSchema.parse(draft) };
  } catch (error) {
    return { log: [...log, { level: 'error', message: importMessage(error) }] };
  }
}
