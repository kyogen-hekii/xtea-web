/* eslint-disable no-control-regex -- DDL identifiers/fragments must reject control characters. */
import {
  modelFieldSchema,
  type ModelDocument,
  type ModelField,
  type ModelKey,
  type ModelTable,
} from './application';
import { hydrateDomainDictionary } from './modeler-domain-provenance';
import { nativeKeyListOrder } from './modeler-key';
import { relationshipConstraintEligibility } from './modeler-relationship-conditions';
import { sqliteRuntimeAffinity } from './sqlite-affinity';
import { isNativeBasicType } from './native-data-types';
import { z } from 'zod';
import { sqlIdentityDeclaration } from './sql-ddl';

export type SqliteDesignTable = {
  name: string;
  columns: { name: string; type: string; notNull: boolean; pk: number }[];
  uniques: string[][];
  indexes: { name: string; columns: string[]; descending: boolean[] }[];
  foreignKeys: { columns: string[]; target: string; targetColumns: string[] }[];
};
export const modelerDdlSettingsSchema = z
  .object({
    useTableName: z.boolean(),
    convertCamel: z.boolean(),
    ignoreForeignKeys: z.boolean(),
    commentMark: z.string().max(80),
    sectionMark: z.string().max(80),
    fieldComments: z.string().max(80),
    additionalParameters: z.string().max(20000),
  })
  .strict();
export const MODELER_SQLITE_DIALECT = 'SQLite DDL（ランタイム共通型・一時DB照合用）';

/** Source contract and deliberate safety differences: docs/inventory/modeler-ddl-reference.md. */
export type ModelerDdlSettings = {
  useTableName: boolean;
  convertCamel: boolean;
  ignoreForeignKeys: boolean;
  commentMark: string;
  sectionMark: string;
  fieldComments: string;
  additionalParameters: string;
};
export type DdlDiagnostic = {
  severity: 'error' | 'warning' | 'info';
  target: string;
  message: string;
};
export const MODELER_DDL_DIALECT =
  'X-TEA SQL テンプレート（特定DB向けではありません。SQLite実行用ではありません）';

export function modelerDdlSettings(document: ModelDocument): ModelerDdlSettings {
  const a = document.attributes;
  // Native load has a grouped legacy-default branch (Modeler.java:6173–6213).
  const configured = [
    'DDLCommentMark',
    'DDLSectionMark',
    'DDLAdditionalParms',
    'DDLCommentWithAlias',
    'DDLIgnoreFK',
    'DDLConvertCamel',
  ].some((key) => !!a[key]);
  return {
    useTableName: configured && a.UseTableNameToCreateTable !== 'false',
    convertCamel: a.DDLConvertCamel !== 'false',
    ignoreForeignKeys: a.DDLIgnoreFK === 'true',
    commentMark: configured ? (a.DDLCommentMark ?? '') : '--',
    sectionMark: configured ? (a.DDLSectionMark ?? '') : ';',
    fieldComments: configured
      ? ({ true: '1', false: '0' }[a.DDLCommentWithAlias ?? ''] ?? a.DDLCommentWithAlias ?? '')
      : '1',
    additionalParameters: a.DDLAdditionalParms ?? '',
  };
}
export function saveModelerDdlSettings(
  document: ModelDocument,
  settings: ModelerDdlSettings,
): ModelDocument {
  if (document.kind !== 'design') throw new Error('設計モデルでのみDDL設定を保存できます');
  return {
    ...document,
    attributes: {
      ...document.attributes,
      UseTableNameToCreateTable: String(settings.useTableName),
      DDLConvertCamel: String(settings.convertCamel),
      DDLIgnoreFK: String(settings.ignoreForeignKeys),
      DDLCommentMark: settings.commentMark,
      DDLSectionMark: settings.sectionMark,
      DDLCommentWithAlias: settings.fieldComments,
      DDLAdditionalParms: settings.additionalParameters,
    },
  };
}
/** Mirrors the native acronym-aware conversion, including the all-uppercase fast path. */
export function ddlCamelName(text: string, convert: boolean): string {
  if (!convert || text === text.toUpperCase()) return text;
  return [...text]
    .map(
      (char, i, chars) =>
        (i > 0 &&
        char === char.toUpperCase() &&
        (chars[i + 1] ?? '') !== (chars[i + 1] ?? '').toUpperCase()
          ? '_'
          : '') + char.toUpperCase(),
    )
    .join('');
}
/** Shared M11 endpoint semantics govern the actual DDL renderer. */
export function ddlReferenceIsConditional(
  relation: ModelDocument['relationships'][number],
  reverse: boolean,
): boolean {
  const eligibility = relationshipConstraintEligibility(relation);
  return !(reverse ? eligibility.reverse : eligibility.forward);
}
const control = /[\u0000-\u001f\u007f]/;
// Preview receives unsaved UI drafts, not only schema-validated persisted definitions.
const physicalDimensionsSchema = modelFieldSchema.pick({ size: true, scale: true });
function individualType(field: ModelField): string | undefined {
  const type = field.type.toUpperCase();
  if (type === 'LONG VARCHAR FOR BIT DATA') return type;
  if (type === 'CHAR FOR BIT DATA' || type === 'VARCHAR FOR BIT DATA')
    return field.size > 0 ? `${type.split(' ')[0]}(${field.size}) FOR BIT DATA` : undefined;
  if (
    ['STRING', 'VARCHAR', 'CHAR', 'CHARACTER', 'NVARCHAR', 'NCHAR', 'BINARY', 'VARBINARY'].includes(
      type,
    )
  )
    return field.size > 0 ? `${type === 'STRING' ? 'VARCHAR' : type}(${field.size})` : undefined;
  if (['DECIMAL', 'NUMERIC', 'NUMBER'].includes(type))
    return field.size > 0 && field.scale <= field.size
      ? `${type}(${field.size},${field.scale})`
      : undefined;
  if (
    [
      'INTEGER',
      'INT',
      'SMALLINT',
      'BIGINT',
      'REAL',
      'FLOAT',
      'DOUBLE',
      'BOOLEAN',
      'DATE',
      'TIME',
      'TIMESTAMP',
      'TEXT',
      'BLOB',
      'CLOB',
    ].includes(type)
  )
    return type;
  if (type === 'DATETIME') return 'TIMESTAMP';
  return undefined;
}
// SQLExpression is a physical SQL type, NOT BasicType/Length/Decimal interpolation.
const characterUnitType = /^(?:CHAR|VARCHAR2)\s*\(\s*[1-9]\d{0,6}\s+(?:CHAR|BYTE)\s*\)$/i;
function safeType(text: string): boolean {
  if (characterUnitType.test(text)) return true;
  if (
    text.length > 240 ||
    !/^[\p{L}_][\p{L}\p{N}_]*(?:\s+[\p{L}_][\p{L}\p{N}_]*)*(?:\s*\(\s*\d+\s*(?:,\s*\d+\s*)?\))?(?:\s+(?:UNSIGNED|WITH TIME ZONE|WITHOUT TIME ZONE|FOR BIT DATA))?$/iu.test(
      text,
    ) ||
    /\b(?:CREATE|DROP|ALTER|SELECT|INSERT|DELETE|UPDATE|DEFAULT|REFERENCES|CONSTRAINT|NULL|CHECK)\b/i.test(
      text,
    )
  )
    return false;
  const numeric = /^(DECIMAL|NUMERIC|NUMBER)\s*\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)$/i.exec(text);
  if (numeric && (Number(numeric[2]) < 1 || Number(numeric[3] ?? 0) > Number(numeric[2])))
    return false;
  const character =
    /^(?:N?(?:VAR)?CHAR|(?:VAR)?BINARY|CHARACTER)\s*\(\s*(\d+)\s*(?:,\s*\d+\s*)?\)(?:\s+FOR BIT DATA)?$/i.exec(
      text,
    );
  if (character && (Number(character[1]) < 1 || text.includes(','))) return false;
  return true;
}
/** Raw native additions remain a template, but cannot terminate it or inject extra statements. */
function safeFragment(text: string): boolean {
  // Backslash semantics vary with MySQL NO_BACKSLASH_ESCAPES and PostgreSQL string modes.
  // Reject even inside quotes so the scanner and the eventual DB cannot disagree on boundaries.
  if (
    text.length > 20000 ||
    text.includes('\\') ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
  )
    return false;
  let depth = 0;
  let quote = '';
  let tokens = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) {
        if (text[i + 1] === quote) i++;
        else quote = '';
      }
      continue;
    }
    if (c === "'" || c === '"') {
      // Only ordinary SQL quotes (and N'...' strings) are supported. Alternative
      // dialect quoting such as Oracle q'...' must not change the scanner's boundaries.
      const prefix = c === "'" ? /([\p{L}\p{N}_$]+)$/u.exec(text.slice(0, i))?.[1] : undefined;
      if (prefix && prefix.toUpperCase() !== 'N') return false;
      quote = c;
      tokens += ' ';
      continue;
    }
    if (
      c === ';' ||
      c === '#' ||
      // Unsupported dollar/backtick/bracket quoting could conceal quotes from this scanner.
      '$`[]'.includes(c) ||
      (c === '-' && text[i + 1] === '-') ||
      (c === '/' && (text[i + 1] === '*' || text[i + 1] === '/'))
    )
      return false;
    if (c === '(') depth++;
    if (c === ')' && --depth < 0) return false;
    tokens += c;
  }
  return (
    !quote &&
    depth === 0 &&
    !/\b(?:CREATE|DROP|ALTER|INSERT|UPDATE|DELETE|SELECT|PRAGMA|ATTACH|DETACH|EXEC|GRANT|COMMIT|ROLLBACK)\b/i.test(
      tokens,
    )
  );
}

/** Explicit supported defaults, not arbitrary field/constraint SQL smuggled into a column. */
function safeDefault(text: string): boolean {
  if (!safeFragment(text)) return false;
  let value = text.trim();
  // Native expressions may be parenthesized. Strip only enclosing pairs for these atoms.
  while (value.startsWith('(') && value.endsWith(')')) value = value.slice(1, -1).trim();
  return /^(?:NULL|TRUE|FALSE|CURRENT_DATE|CURRENT_TIME(?:STAMP)?(?:\(\d+\))?|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?|(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'(?:[^']|'')*')$/i.test(
    value,
  );
}

/** Pure preview/download renderer. Never opens a DB, applies a definition, or changes its input.
 * Any error suppresses the entire SQL artifact, rather than leaving native '(?)' placeholders. */
export function generateModelerDdl(
  input: ModelDocument,
  settings: ModelerDdlSettings = modelerDdlSettings(input),
  selectedIndexes: readonly number[] = input.tables.map((_, index) => index),
) {
  return renderModelerDdl(input, settings, selectedIndexes, false);
}

export function generateModelerSqliteDdl(
  input: ModelDocument,
  settings: ModelerDdlSettings = modelerDdlSettings(input),
  selectedIndexes: readonly number[] = input.tables.map((_, index) => index),
  defaultSql?: (field: ModelField) => string | undefined,
) {
  return renderModelerDdl(input, settings, selectedIndexes, true, defaultSql);
}
function renderModelerDdl(
  input: ModelDocument,
  settings: ModelerDdlSettings,
  selectedIndexes: readonly number[],
  sqlite: boolean,
  defaultSql?: (field: ModelField) => string | undefined,
) {
  const structure: SqliteDesignTable[] = [];
  const diagnostics: DdlDiagnostic[] = [];
  const report = (severity: DdlDiagnostic['severity'], target: string, message: string) => {
    diagnostics.push({ severity, target, message });
  };
  const error = (target: string, message: string) => report('error', target, message);
  const literal = (text: string, target: string) => {
    // Quote doubling is portable only without mode-dependent backslash escapes. Do not guess
    // the consumer's SQL mode or silently change the logical comment text by removing characters.
    if (text.includes('\\'))
      error(target, 'SQL注釈にバックスラッシュは使用できません（SQLモードにより解釈が異なります）');
    return "'" + text.replaceAll("'", "''") + "'";
  };
  const finish = (sql = '') => ({
    sql: diagnostics.some((d) => d.severity === 'error') ? '' : sql,
    diagnostics,
    dialect: sqlite ? MODELER_SQLITE_DIALECT : MODELER_DDL_DIALECT,
    structure,
  });
  if (input.kind !== 'design') {
    error(input.id, '設計モデルを選択してください');
    return finish();
  }
  let document: ModelDocument;
  try {
    document = hydrateDomainDictionary(input, true);
  } catch (e) {
    error(input.id, String(e));
    return finish();
  }
  if (
    selectedIndexes.length === 0 ||
    new Set(selectedIndexes).size !== selectedIndexes.length ||
    selectedIndexes.some((i) => !Number.isInteger(i) || !document.tables[i])
  ) {
    error(input.id, '出力テーブルの選択が空、重複、または不正です');
    return finish();
  }
  if (sqlite && settings.additionalParameters)
    error(input.id, 'SQLiteではテーブル内追加パラメータは未対応です。定義は保持されます');
  if (!sqlite && !['', '0', '1', '2'].includes(settings.fieldComments))
    error(input.id, '未対応のフィールド注釈方式です');
  if (!sqlite && !['', '--', '#', '//'].includes(settings.commentMark))
    error(input.id, '未対応のコメント開始記号です（空欄 / -- / # / //）');
  if (!sqlite && !['', ';', '/', 'GO'].includes(settings.sectionMark))
    error(input.id, '未対応のステートメント区切りです（空欄 / ; / / / GO）');
  if (!safeFragment(settings.additionalParameters))
    error(input.id, '追加パラメータに未対応または安全でないSQLがあります');
  if (sqlIdentityDeclaration(settings.additionalParameters))
    error(input.id, 'IDENTITY生成列の宣言は未対応です。追加パラメータでも通常列へ暗黙変換しません');
  if (settings.additionalParameters)
    report('warning', input.id, '追加パラメータはDB固有のSQL断片です。対象DBで確認してください');
  const terminator = sqlite
    ? ';'
    : settings.sectionMark === '/' || settings.sectionMark === 'GO'
      ? '\n' + settings.sectionMark
      : settings.sectionMark;
  const end = (sql: string) => sql + terminator + '\n';
  const identifier = (text: string, target: string): string => {
    const converted = ddlCamelName(text, settings.convertCamel);
    if (!converted.trim() || converted.length > 240 || control.test(converted))
      error(target, 'SQL識別子が空、長すぎる、または制御文字を含みます');
    return '"' + converted.replaceAll('"', '""') + '"';
  };
  const tableName = (t: ModelTable) =>
    settings.useTableName
      ? t.name
      : t.attributes.Alias || (t.attributes.SortKey ?? t.code) || t.name;
  const fieldName = (f: ModelField) => f.attributes.Alias || f.name;
  const tn = (t: ModelTable) => identifier(tableName(t), t.id);
  const fn = (t: ModelTable, f: ModelField) => identifier(fieldName(f), `${t.id}.${f.id}`);
  const collision = (names: string[], target: string) => {
    if (
      new Set(names.map((n) => ddlCamelName(n, settings.convertCamel).toUpperCase())).size !==
      names.length
    )
      error(target, 'SQL識別子が変換後に重複します');
  };
  const tables = document.tables.filter((_, i) => selectedIndexes.includes(i));
  collision(document.tables.map(tableName), document.id);
  if (new Set(document.relationships.map((r) => r.id)).size !== document.relationships.length)
    error(document.id, '関連IDが重複しています');
  const selected = new Set(tables);
  const keyFields = (table: ModelTable, key: ModelKey): ModelField[] => {
    if (!key.fields.length || new Set(key.fields).size !== key.fields.length)
      error(table.id, `キー ${key.id ?? key.type} の項目が空または重複しています`);
    if (
      key.components &&
      (key.components.length !== key.fields.length ||
        key.components.some((c, i) => c.field !== key.fields[i]))
    )
      error(table.id, 'キー構成メタデータの項目順が不一致です');
    // fields[] is the canonical ordered projection; SortKey is retained metadata, not a second order.
    return key.fields.flatMap((id) => {
      const matches = table.fields.filter((f) => f.id === id);
      if (matches.length !== 1) {
        error(table.id, `キー項目 ${id} が欠落または曖昧です`);
        return [];
      }
      return matches;
    });
  };
  const physical = (table: ModelTable, field: ModelField): string => {
    if (!physicalDimensionsSchema.safeParse({ size: field.size, scale: field.scale }).success) {
      error(
        `${table.id}.${field.id}`,
        '桁・小数は整数で指定してください（桁: 0～1000000、小数: 0～100）',
      );
      return '';
    }
    if (field.domainId) {
      const domains = document.domains?.entries.filter((d) => d.id === field.domainId) ?? [];
      if (domains.length !== 1) {
        error(`${table.id}.${field.id}`, 'データタイプが欠落または曖昧です');
        return '';
      }
      const domain = domains[0]!;
      if (domain.type !== field.type || domain.size !== field.size || domain.scale !== field.scale)
        error(`${table.id}.${field.id}`, '共有データタイプと物理型・桁・小数が不一致です');
      if (sqlIdentityDeclaration(domain.sqlExpression)) {
        error(
          `${table.id}.${field.id}`,
          'IDENTITY生成列の宣言は未対応です。通常列へ暗黙変換しません',
        );
        return '';
      }
      if (sqlite && characterUnitType.test(domain.sqlExpression)) {
        error(`${table.id}.${field.id}`, '文字・バイト単位の指定はSQLiteで再現できません');
        return '';
      }
      if (!sqlite) {
        if (!safeType(domain.sqlExpression))
          error(`${table.id}.${field.id}`, 'データタイプのSQL表現が空または未対応です');
        return domain.sqlExpression;
      }
    }
    if (field.attributes.DataTypeID && !field.domainId)
      error(`${table.id}.${field.id}`, '未解決のデータタイプ参照です');
    if (sqlite) {
      const type = field.type.toUpperCase();
      if (
        !isNativeBasicType(field.type) &&
        ![
          'STRING',
          'VARCHAR',
          'CHAR',
          'LONG VARCHAR',
          'TEXT',
          'CLOB',
          'DECIMAL',
          'NUMERIC',
          'SMALLINT',
          'INTEGER',
          'BIGINT',
          'DOUBLE',
          'REAL',
          'FLOAT',
          'BOOLEAN',
          'DATE',
          'TIME',
          'TIMESTAMP',
          'DATETIME',
          'BINARY',
          'VARBINARY',
          'BLOB',
          'BYTEA',
          'CHAR FOR BIT DATA',
          'VARCHAR FOR BIT DATA',
          'LONG VARCHAR FOR BIT DATA',
        ].includes(type)
      )
        error(`${table.id}.${field.id}`, `SQLiteで未対応の型です: ${field.type}`);
      if (['DECIMAL', 'NUMERIC'].includes(type) && (field.size < 1 || field.scale > field.size))
        error(`${table.id}.${field.id}`, '精度・小数桁が不正です');
      return sqliteRuntimeAffinity(field.type);
    }
    const type = individualType(field);
    if (!type)
      error(`${table.id}.${field.id}`, `未対応の個別物理型または桁・小数です: ${field.type}`);
    return type ?? '';
  };
  const creates: string[] = [];
  const foreign: string[] = [];
  const symbols = new Set<string>();
  const symbol = (name: string, target: string) => {
    const key = ddlCamelName(name, settings.convertCamel).toUpperCase();
    if (symbols.has(key)) error(target, '制約・インデックス名が重複します');
    symbols.add(key);
    return identifier(name, target);
  };
  const sqliteColumns = new Map<ModelTable, string[]>();
  const sqliteIndexes: string[] = [];
  const sqlComments: string[] = [];
  const physicalName = (name: string) => ddlCamelName(name, settings.convertCamel);
  for (const table of tables) {
    const shape: SqliteDesignTable = {
      name: physicalName(tableName(table)),
      columns: [],
      uniques: [],
      indexes: [],
      foreignKeys: [],
    };
    structure.push(shape);
    if (document.tables.filter((t) => t.id === table.id).length !== 1)
      error(table.id, 'テーブルIDが曖昧です');
    if (!table.fields.length) error(table.id, 'フィールドのないテーブルは出力できません');
    if (new Set(table.fields.map((f) => f.id)).size !== table.fields.length)
      error(table.id, '項目IDが重複しています');
    collision(table.fields.map(fieldName), table.id);
    if (control.test(table.name) || table.fields.some((f) => control.test(f.name)))
      error(table.id, '論理名称にSQL注釈で使用できない制御文字があります');
    const keyIds = table.keys.flatMap((k) => (k.id === undefined ? [] : [k.id]));
    if (new Set(keyIds).size !== keyIds.length) error(table.id, 'キーIDが重複しています');
    if (table.references.length)
      error(table.id, '設計DDLではテーブル関連のキー端点を指定してください（実行用参照は未対応）');
    const columns = table.fields.map((field) => {
      const type = physical(table, field);
      const pk = table.keys.find((key) => key.type === 'PK')?.fields.indexOf(field.id) ?? -1;
      const notNull = !field.nullable || (sqlite && pk >= 0);
      shape.columns.push({ name: physicalName(fieldName(field)), type, notNull, pk: pk + 1 });
      let line = `  ${fn(table, field)} ${type}`;
      if (sqlite && (field.attributes.Default || field.attributes.WebDefault !== undefined)) {
        try {
          if (!defaultSql)
            throw new Error('既定値にはランタイム共通adapterでのプレビューが必要です');
          const value = defaultSql(field);
          if (value !== undefined) line += ' DEFAULT ' + value;
        } catch (cause) {
          error(`${table.id}.${field.id}`, String(cause));
        }
      } else if (field.attributes.Default) {
        if (!safeDefault(field.attributes.Default))
          error(`${table.id}.${field.id}`, '既定値に未対応または安全でないSQLがあります');
        line += ' DEFAULT ' + field.attributes.Default;
      }
      if (notNull) line += ' NOT NULL';
      if (
        !sqlite &&
        settings.fieldComments === '1' &&
        field.attributes.Alias &&
        field.attributes.Alias !== field.name
      )
        line += ' COMMENT ' + literal(field.name, `${table.id}.${field.id}`);
      return line;
    });
    if (table.keys.filter((k) => k.type === 'PK').length > 1)
      error(table.id, '一次キーが重複しています');
    let sk = 0;
    let xk = 0;
    const indexes: string[] = [];
    for (const key of nativeKeyListOrder(table)) {
      if (!['PK', 'SK', 'FK', 'XK'].includes(key.type)) {
        error(table.id, `未対応のキー種別: ${key.type}`);
        continue;
      }
      // Empty PK/SK have no native constraint; unconnected FK definitions emit nothing too.
      // An endpoint using an empty key is still rejected below when rendering its relationship.
      if (key.type !== 'XK' && !key.fields.length && !key.components?.length) {
        report('info', table.id, `空のキー ${key.type}（*none）は出力しません`);
        continue;
      }
      const fields = keyFields(table, key);
      if (key.type !== 'XK' && key.components?.some((c) => c.ascDesc))
        error(table.id, 'XK以外の昇降指定は未対応です');
      const names = fields
        .map((field, i) => {
          const direction = key.components?.[i]?.ascDesc ?? '';
          if (key.type === 'XK' && !['', 'A', 'D'].includes(direction))
            error(table.id, 'インデックスの昇降指定が不正です');
          return (
            fn(table, field) + (key.type === 'XK' ? (direction === 'D' ? ' DESC' : ' ASC') : '')
          );
        })
        .join(', ');
      if (key.type === 'SK')
        shape.uniques.push(fields.map((field) => physicalName(fieldName(field))));
      if (key.type === 'XK')
        shape.indexes.push({
          name: physicalName(tableName(table) + '_XK' + (xk + 1)),
          columns: fields.map((field) => physicalName(fieldName(field))),
          descending: fields.map((_, i) => key.components?.[i]?.ascDesc === 'D'),
        });
      if (key.type === 'PK' || key.type === 'SK')
        columns.push(
          `  CONSTRAINT ${symbol(tableName(table) + (key.type === 'PK' ? '_PK' : '_SK' + ++sk), table.id)} ${key.type === 'PK' ? 'PRIMARY KEY' : 'UNIQUE'} (${names})`,
        );
      if (key.type === 'XK')
        indexes.push(
          end(
            `CREATE INDEX ${symbol(tableName(table) + '_XK' + ++xk, table.id)} ON ${tn(table)} (${names})`,
          ),
        );
    }
    if (settings.additionalParameters) columns.push(settings.additionalParameters);
    let sql = settings.commentMark
      ? `${settings.commentMark} ${table.name.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ')}\n`
      : '';
    sql += end(`CREATE TABLE ${tn(table)} (\n${columns.join(',\n')}\n)`);
    sql += indexes.join('');
    if (!sqlite && settings.fieldComments === '2') {
      sql += end(`COMMENT ON TABLE ${tn(table)} IS ${literal(table.name, table.id)}`);
      for (const field of table.fields)
        sql += end(
          `COMMENT ON COLUMN ${tn(table)}.${fn(table, field)} IS ${literal(field.name, `${table.id}.${field.id}`)}`,
        );
    }
    creates.push(sql);
    sqliteColumns.set(table, columns);
    sqliteIndexes.push(...indexes);
  }
  if (!settings.ignoreForeignKeys) {
    const counters = new Map<ModelTable, number>();
    for (const relation of document.relationships) {
      if (!tables.some((t) => t.id === relation.from || t.id === relation.to)) continue;
      if (!['FAMILY', 'REFFER', 'SUBTYPE'].includes(relation.type)) {
        error(relation.id, `未対応の関連種別: ${relation.type}`);
        continue;
      }
      for (const reverse of relation.type === 'SUBTYPE' ? [false, true] : [false]) {
        const childId = reverse ? relation.from : relation.to;
        if (!tables.some((t) => t.id === childId)) continue;
        if (ddlReferenceIsConditional(relation, reverse)) {
          sqlComments.push(
            `-- ${relation.id.replace(/[\r\n]/g, ' ')}: ${reverse ? 'ExistWhen2' : 'ExistWhen1'} により参照制約を除外\n`,
          );
          report(
            'info',
            relation.id,
            `${reverse ? 'ExistWhen2' : 'ExistWhen1'} により参照制約を除外しました`,
          );
          continue;
        }
        const parentId = reverse ? relation.to : relation.from;
        const children = document.tables.filter((t) => t.id === childId);
        const parents = document.tables.filter((t) => t.id === parentId);
        if (children.length !== 1 || parents.length !== 1) {
          error(relation.id, '関連端点テーブルが欠落または曖昧です');
          continue;
        }
        const child = children[0]!;
        const parent = parents[0]!;
        const ck = child.keys.filter(
          (k) =>
            k.id !== undefined &&
            k.id === relation.attributes[reverse ? 'TableKey1ID' : 'TableKey2ID'],
        );
        const pk = parent.keys.filter(
          (k) =>
            k.id !== undefined &&
            k.id === relation.attributes[reverse ? 'TableKey2ID' : 'TableKey1ID'],
        );
        if (ck.length !== 1 || pk.length !== 1) {
          error(relation.id, '関連端点キーが欠落または曖昧です');
          continue;
        }
        const cf = keyFields(child, ck[0]!);
        const pf = keyFields(parent, pk[0]!);
        if (
          !['PK', 'SK'].includes(pk[0]!.type) ||
          (relation.type === 'REFFER'
            ? ck[0]!.type !== 'FK'
            : !['PK', 'SK'].includes(ck[0]!.type)) ||
          (relation.type === 'FAMILY' ? cf.length <= pf.length : cf.length !== pf.length)
        ) {
          error(relation.id, '関連のキー種別・項目数が不正です');
          continue;
        }
        collision(parent.fields.map(fieldName), parent.id);
        if (
          relation.mapping &&
          (relation.mapping.pairs.length !== pf.length ||
            new Set(relation.mapping.pairs.map((p) => p.from)).size !== pf.length ||
            new Set(relation.mapping.pairs.map((p) => p.to)).size !== pf.length ||
            new Set(relation.mapping.pairs.map((p) => p.domainId)).size !== pf.length)
        )
          error(relation.id, '保存済みの関連項目対応が重複または過不足です');
        const corresponding: ModelField[] = [];
        for (const field of pf) {
          const matches = cf.filter((f) => f.domainId && f.domainId === field.domainId);
          if (
            !field.domainId ||
            pf.filter((f) => f.domainId === field.domainId).length !== 1 ||
            matches.length !== 1
          ) {
            error(relation.id, `データタイプ対応が欠落または曖昧です: ${field.id}`);
            continue;
          }
          const match = matches[0]!;
          // Validate both physical declarations, even when one table was not selected.
          if (physical(parent, field) !== physical(child, match))
            error(relation.id, '関連項目の物理SQL型が不一致です');
          if (
            relation.mapping &&
            !relation.mapping.pairs.some(
              (pair) =>
                pair.domainId === field.domainId &&
                pair.from === (reverse ? match.id : field.id) &&
                pair.to === (reverse ? field.id : match.id),
            )
          )
            error(relation.id, '保存済みの関連項目対応がデータタイプと不一致です');
          corresponding.push(match);
        }
        if (corresponding.length !== pf.length) continue;
        if (sqlite && !selected.has(parent))
          error(relation.id, `SQLite一時DB照合には参照先 ${parent.id} も選択してください`);
        if (!selected.has(parent))
          report(
            'warning',
            relation.id,
            `参照先 ${parent.id} はCREATE対象外です。既存テーブルが必要です`,
          );
        const count = (counters.get(child) ?? 0) + 1;
        counters.set(child, count);
        const clause = relation.attributes.WebForeignKeyClause ?? '';
        const validClause =
          /^(?:MATCH (?:SIMPLE|FULL)\b)?(?: ?ON (?:UPDATE|DELETE) (?:NO ACTION|RESTRICT|CASCADE|SET NULL|SET DEFAULT)\b){0,2}(?: ?(?:NOT )?DEFERRABLE\b)?(?: ?INITIALLY (?:IMMEDIATE|DEFERRED))?$/;
        if (
          (clause && !validClause.test(clause)) ||
          /\bON (DELETE|UPDATE)\b.*\bON \1\b/.test(clause) ||
          (clause.endsWith('INITIALLY DEFERRED') &&
            !/(?<!NOT )\bDEFERRABLE INITIALLY DEFERRED$/.test(clause)) ||
          (relation.type !== 'REFFER' && (clause || relation.attributes.WebForeignKeyName))
        ) {
          error(relation.id, '保存済みの外部キー修飾が不正です');
          continue;
        }
        if (
          sqlite &&
          /MATCH FULL|CASCADE|RESTRICT|SET (?:NULL|DEFAULT)|(?<!NOT )\bDEFERRABLE\b/.test(clause)
        ) {
          error(relation.id, '非既定の外部キー修飾は SQLite 構造照合で再現できません');
          continue;
        }
        const name = symbol(
          relation.attributes.WebForeignKeyName || tableName(child) + '_FK' + count,
          relation.id,
        );
        const reference = `REFERENCES ${tn(parent)} (${pf.map((f) => fn(parent, f)).join(', ')})`;
        const fields = corresponding.map((f) => fn(child, f)).join(', ');
        if (sqlite) {
          sqliteColumns
            .get(child)!
            .push(`  CONSTRAINT ${name} FOREIGN KEY (${fields})\n  ${reference}`);
          structure
            .find((table) => table.name === physicalName(tableName(child)))!
            .foreignKeys.push({
              columns: corresponding.map((f) => physicalName(fieldName(f))),
              target: physicalName(tableName(parent)),
              targetColumns: pf.map((f) => physicalName(fieldName(f))),
            });
          continue;
        }
        foreign.push(
          end(
            `ALTER TABLE ${tn(child)} ADD CONSTRAINT ${name}\n  FOREIGN KEY (${fields})\n  ${reference}${clause ? ' ' + clause : ''}`,
          ),
        );
      }
    }
  } else report('info', document.id, '設定によりすべての外部キー制約を除外しました');
  if (sqlite)
    return finish(
      '-- SQLite DDL: 他DB方言のDDLは未提供（D2 / M1後）。SQLExpressionではなくランタイム共通型を使用。\n' +
        sqlComments.join('') +
        tables
          .map((table) =>
            end(`CREATE TABLE ${tn(table)} (\n${sqliteColumns.get(table)!.join(',\n')}\n) STRICT`),
          )
          .join('\n') +
        sqliteIndexes.join(''),
    );
  return finish(creates.join('\n') + (foreign.length ? '\n' + foreign.join('\n') : ''));
}
