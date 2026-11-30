import { z } from 'zod';
import {
  modelDocumentSchema,
  type ModelDocument,
  type ModelField,
  type ModelTable,
} from './application';
import { hydrateDomainDictionary } from './modeler-domain-provenance';
import { modelerSqlType } from './modeler-sql-types';
import { addModelRelation } from './model-relations';
import { setDiagramRelation } from './diagram-operations';
import { relationshipWriteProblems } from './modeler-relationship-diagnostics';
import {
  CreateTableSyntaxError,
  parseCreateTable,
  type ParsedSqlForeignKey,
  scanSqlTokens,
  SqlLexicalError,
} from './sql-ddl';
import {
  appendImportTables,
  importIds,
  importMessage,
  requireImportGroup,
  type ModelerImportPreview,
} from './modeler-import-common';

// Modeler 1.4.49 Res.java:411 (English defaults); these are editable filter criteria,
// not reserved field IDs or behavior attached to a particular application.
export const defaultAuditFields =
  'RecordCreateDTTM, RecordUpdateDTTM, RecordCreateUser, RecordUpdateUser, DeleteFlag';
export const modelerSqlImportSchema = z
  .object({
    text: z.string().max(100_000),
    group: z.string().max(128),
    domains: z.boolean(),
    hideFields: z.string().max(8000),
  })
  .strict();
export type ModelerSqlImport = z.infer<typeof modelerSqlImportSchema>;

function expression(field: ModelField) {
  switch (field.type) {
    case 'CHAR FOR BIT DATA':
    case 'VARCHAR FOR BIT DATA':
      return `${field.type.split(' ')[0]}(${field.size}) FOR BIT DATA`;
    case 'CHAR':
    case 'VARCHAR':
    case 'NCHAR':
    case 'NVARCHAR':
    case 'NVARCHAR2':
    case 'VARCHAR2':
    case 'RAW':
    case 'BINARY':
    case 'VARBINARY':
      return `${field.type}(${field.size})`;
    case 'DECIMAL':
    case 'NUMERIC':
    case 'NUMBER':
      return `${field.type}(${field.size},${field.scale})`;
    case 'FLOAT':
      return field.size ? `FLOAT(${field.size})` : 'FLOAT';
    case 'TIME':
    case 'TIMESTAMP':
    case 'DATETIME':
    case 'TIMETZ':
    case 'TIMESTAMPTZ': {
      const zoned = field.type.endsWith('TZ');
      const base = zoned ? field.type.slice(0, -2) : field.type;
      return base + (field.size ? `(${field.size})` : '') + (zoned ? ' WITH TIME ZONE' : '');
    }
    default:
      return field.type;
  }
}

export function previewModelerSqlImport(
  document: ModelDocument,
  input: ModelerSqlImport,
): ModelerImportPreview {
  const log: ModelerImportPreview['log'] = [];
  const lineAt = (offset: number) => input.text.slice(0, offset).split(/\r\n|\n|\r/).length;
  try {
    if (document.kind !== 'design') throw new Error('設計モデルでのみ利用できます。');
    if (!input.group) throw new Error('作成先サブシステムを選択してください。');
    requireImportGroup(document, input.group);
    document = hydrateDomainDictionary(document, true);
    const tokens = scanSqlTokens(input.text);
    const tables: ModelTable[] = [];
    const foreign: { tableId: string; key: ParsedSqlForeignKey; line: number }[] = [];
    const ids = new Set(
      document.tables.flatMap((table) => [table.id.toLowerCase(), table.code.toLowerCase()]),
    );
    const domains = [...(document.domains?.entries ?? [])];
    const allocateDomain = importIds([
      ...domains.map((domain) => domain.id),
      ...document.tables.flatMap((table) =>
        table.fields.flatMap((field) => (field.domainId ? [field.domainId] : [])),
      ),
    ]);
    const hide = new Set(
      input.hideFields
        .split(/[,\r\n]/)
        .map((name) => name.trim().toLowerCase())
        .filter(Boolean),
    );
    for (let start = 0, end = 0; end <= tokens.length; end++) {
      if (end < tokens.length && tokens[end]!.text !== ';') continue;
      const statement = tokens.slice(start, end);
      start = end + 1;
      if (!statement.length) continue;
      const first = statement[0]!;
      const last = statement.at(-1)!;
      const line = lineAt(first.start);
      try {
        const keys: ParsedSqlForeignKey[] = [];
        const alter = first.text.toUpperCase() === 'ALTER';
        const { table } = parseCreateTable(
          input.text.slice(first.start, last.end),
          (key) => keys.push(key),
          modelerSqlType,
          alter,
        );
        for (const key of keys)
          foreign.push({
            tableId: table.id,
            key,
            line: lineAt(statement[key.token]?.start ?? first.start),
          });
        if (alter) continue;
        const invalid = [table.id, ...table.fields.map((field) => field.id)].find(
          (id) => !/^[A-Za-z0-9_-]{1,128}$/.test(id),
        );
        if (invalid !== undefined)
          throw new Error('設計 ID に変換できない SQL 識別子です: ' + invalid);
        if (ids.has(table.id.toLowerCase()))
          throw new Error('テーブル ID が重複しています: ' + table.id);
        ids.add(table.id.toLowerCase());
        table.group = input.group;
        table.attributes = {
          ID: table.id,
          Name: table.name,
          SortKey: table.code,
          Alias: table.id,
          SubsystemID: input.group,
        };
        table.keys = table.keys.map((key, index) => ({
          ...key,
          id: String(index + 1),
          sortKey: key.type === 'PK' ? '' : '010',
        }));
        for (const [index, field] of table.fields.entries()) {
          field.attributes = {
            ...field.attributes,
            ID: field.id,
            Alias: field.id,
            SortKey: String((index + 1) * 10).padStart(5, '0'),
            ShowOnModel: String(!hide.has(field.id.toLowerCase())),
          };
          const explicit = field.attributes.SQLExpression;
          delete field.attributes.SQLExpression;
          if (!input.domains) {
            if (explicit)
              throw new Error(
                '文字単位付きの型を保持するにはデータタイプ生成を有効にしてください: ' + field.id,
              );
            continue;
          }
          const sqlExpression = explicit ?? expression(field);
          const matches = domains.filter(
            (entry) =>
              entry.sqlExpression === sqlExpression &&
              entry.type === field.type &&
              entry.size === field.size &&
              entry.scale === field.scale,
          );
          if (matches.length > 1)
            throw new Error('同じ SQL 型の共有データタイプが重複しています: ' + sqlExpression);
          if (!matches.length) {
            const id = allocateDomain();
            domains.push({
              id,
              name: field.type,
              type: field.type,
              size: field.size,
              scale: field.scale,
              sqlExpression,
              attributes: { SortKey: sqlExpression },
            });
            log.push({
              line,
              level: 'change',
              message: '共有データタイプを追加: ' + sqlExpression,
            });
          }
          field.domainId = (matches[0] ?? domains.at(-1))!.id;
          field.attributes.DataTypeID = field.domainId;
        }
        tables.push(table);
        log.push({ line, level: 'change', message: 'テーブルを追加: ' + table.id });
      } catch (error) {
        const position =
          error instanceof CreateTableSyntaxError ? (statement[error.token] ?? last) : first;
        log.push({ line: lineAt(position.start), level: 'error', message: importMessage(error) });
      }
    }
    if (log.some((item) => item.level === 'error')) return { log };
    if (!tables.length) throw new Error('CREATE TABLE 文がありません。');
    if (input.domains) document = { ...document, domains: { format: 1, entries: domains } };
    const allocateRelation = importIds(document.relationships.map((item) => item.id));
    // Preflight against the completed batch so forward and backward references behave alike.
    let related = { ...document, tables: [...document.tables, ...tables] };
    const same = (a: string[], b: string[]) =>
      a.length === b.length &&
      a.every((value, index) => value.toLowerCase() === b[index]!.toLowerCase());
    for (const { tableId, key, line } of foreign) {
      try {
        const table = tables.find((item) => item.id.toLowerCase() === tableId.toLowerCase());
        if (!table)
          throw new Error('ALTER TABLE の対象は同じ入力内で作成するテーブルに限ります: ' + tableId);
        if (/^MATCH PARTIAL\b/.test(key.clause))
          throw new Error('MATCH PARTIAL の外部キーは未対応です。');
        const matches = related.tables.filter((item) =>
          [item.id, item.code, item.attributes.Alias].some(
            (id) => id?.toLowerCase() === key.target.toLowerCase(),
          ),
        );
        if (matches.length !== 1)
          throw new Error('外部キーの参照先テーブルが不明または重複しています: ' + key.target);
        const target = matches[0]!;
        const candidates = target.keys.filter((item) =>
          key.targetFields
            ? ['PK', 'SK'].includes(item.type) &&
              same(
                item.fields.map(
                  (id) => target.fields.find((field) => field.id === id)?.attributes.Alias || id,
                ),
                key.targetFields,
              )
            : item.type === 'PK',
        );
        const parent = candidates[0];
        if (candidates.length !== 1 || !parent?.id)
          throw new Error('外部キーの参照先に一意なPK/SKがありません: ' + key.target);
        const fields = key.fields.map((id) => {
          const local = table.fields.find((item) => item.id.toLowerCase() === id.toLowerCase());
          if (!local) throw new Error('外部キーの項目がありません: ' + id);
          return local.id;
        });
        if (
          fields.length !== parent.fields.length ||
          table.keys.some((item) => item.type === 'FK' && same(item.fields, fields))
        )
          throw new Error('外部キーの項目数または重複を確認してください。');
        const childId = String(table.keys.length + 1);
        table.keys.push({ id: childId, type: 'FK', sortKey: '010', fields });
        try {
          const candidate = addModelRelation(
            related,
            target.id,
            parent.id,
            table.id,
            childId,
            allocateRelation(),
          );
          const relation = candidate.relationships.at(-1)!;
          if (key.clause) relation.attributes.WebForeignKeyClause = key.clause;
          if (key.name) relation.attributes.WebForeignKeyName = key.name;
          const pairs = relation.mapping!.pairs;
          if (
            parent.fields.some(
              (from, index) =>
                !pairs.some((pair) => pair.from === from && pair.to === fields[index]),
            )
          )
            throw new Error('外部キーの項目対応を共有データタイプで再現できません。');
          const errors = relationshipWriteProblems(related, candidate);
          if (errors.length) throw new Error(errors[0]);
          related = candidate;
          log.push({
            line,
            level: 'change',
            message: `関連を追加: ${target.code} → ${table.code}`,
          });
        } catch (error) {
          table.keys.pop();
          throw error;
        }
      } catch (error) {
        log.push({ line, level: 'error', message: importMessage(error) });
      }
    }
    if (log.some((item) => item.level === 'error')) return { log };
    let draft = { ...appendImportTables(document, tables), relationships: related.relationships };
    for (const relation of related.relationships.slice(document.relationships.length))
      draft = setDiagramRelation(draft, input.group, relation.id, { visible: true });
    return { log, document: modelDocumentSchema.parse(draft) };
  } catch (error) {
    return {
      log: [
        ...log,
        {
          line: error instanceof SqlLexicalError ? lineAt(error.offset) : undefined,
          level: 'error',
          message: importMessage(error),
        },
      ],
    };
  }
}
