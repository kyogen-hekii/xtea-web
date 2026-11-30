import { randomUUID } from 'node:crypto';
import { readSqlContext } from './sql-compatibility-context';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import {
  applicationSchema,
  nativeReferenceOrder,
  hydrateRuntimeKeyIdentities,
  hydrateModelerBookmarkProvenance,
  hydrateSubsystemDocument,
  hydrateMenuDocument,
  tableDependencies,
  tableCompatibilityTextProblems,
  hydrateFieldIdentities,
  hydrateDomainDictionary,
  fieldWriteProblems,
  businessFlowWriteProblems,
  keyDefinitionProblems,
  keyRelationshipProblems,
  modelRelationWriteProblems,
  relationshipWriteProblems,
  validateApplication,
  definitionSqlProblems,
  launchFunction,
  type ApplicationDefinition,
  type ApplicationState,
  type ModelDocument,
  type ModelScript,
  type ModelTable,
} from '@xtea/model';
import { StorageError } from './errors';
import { documentStartIssues } from './application-script-source';
import { transaction, backupCheckpointSync } from './sqlite';
import { externalPublicationToken, publishWithExternal } from './external-publication';
import { sqlitePath } from './sqlite-path';
import { ensureNumberingJournal } from './numbering-journal';
import { dataReport } from './legacy-data';
import {
  applicationPlanToken,
  inspectMigration,
  executeMigration,
  type MigrationChange,
} from './application-migration';
export { applicationPlanToken } from './application-migration';

export const quoteIdentifier = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export const hasTable = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
export const sqlType = (type: string) =>
  ['SMALLINT', 'INTEGER', 'BIGINT'].includes(type.toUpperCase())
    ? 'INTEGER'
    : ['DOUBLE', 'REAL'].includes(type.toUpperCase())
      ? 'REAL'
      : type.includes('BINARY') || type.includes('BIT DATA') || ['BYTEA', 'BLOB'].includes(type)
        ? 'BLOB'
        : 'TEXT';
/** Version-2 read-through migration: old Web detail-BR ran once per query.
 * Imported XEAF scripts carry EventP; new Web drafts explicitly choose ReadScope.
 * The normalized target is returned identically to editor and runtime and is
 * persisted in the next definition revision, leaving historical revisions intact. */
function hydrateRuleReadTargets(
  definition: ApplicationDefinition,
  legacy = true,
): ApplicationDefinition {
  for (const document of definition.documents) {
    const detailTables = new Set(
      document.functions
        .filter((fn) => ['XF300', 'XF310'].includes(fn.type))
        .flatMap((fn) => fn.details.map((detail) => detail.table)),
    );
    const hydrate = (scripts: ModelScript[]) => {
      for (const script of scripts)
        if (
          script.event.split(/[,;]/).some((event) => event.trim() === 'BR') &&
          script.attributes.ReadScope === undefined
        )
          script.attributes.ReadScope =
            legacy && script.attributes.EventP === undefined ? 'QUERY' : 'ROW';
    };
    for (const table of document.tables) if (detailTables.has(table.id)) hydrate(table.scripts);
    for (const fn of document.functions)
      if (['XF300', 'XF310'].includes(fn.type))
        for (const detail of fn.details) hydrate(detail.scripts);
  }
  return definition;
}
/** Read-through migration of pre-E08 stored imports: restore unique key provenance and
 * native reference Order in editor AND active runtime without rewriting historical revisions,
 * data, audit or optimistic tokens. Key recovery also covers previous order-only saves.
 * Provenance selects only this migration, never application-specific runtime behavior. */
function hydrateStoredReferences(definition: ApplicationDefinition): ApplicationDefinition {
  definition.documents = definition.documents
    .map(hydrateRuntimeKeyIdentities)
    .map(hydrateModelerBookmarkProvenance);
  if (definition.referenceOrderVersion !== undefined) return definition;
  for (const document of definition.documents)
    if (document.sourceTree)
      for (const table of document.tables)
        table.references = nativeReferenceOrder(table.references);
  definition.referenceOrderVersion = 1;
  return definition;
}

export function applicationState(
  db: DatabaseSync,
  initial: ApplicationDefinition,
): ApplicationState {
  const state = hasTable(db, 'xtea_application')
    ? db.prepare('SELECT * FROM xtea_application WHERE id = 1').get()
    : undefined;
  const revision = Number(state?.draft ?? 0);
  const parsed = state
    ? applicationSchema.parse(
        JSON.parse(
          String(
            db
              .prepare('SELECT definition FROM xtea_definition_versions WHERE revision = ?')
              .get(revision)!.definition,
          ),
        ),
      )
    : initial;
  const definition = hydrateApplicationDefinition(parsed, !!state);
  return {
    revision,
    definition,
    activeRevision: state?.active == null ? null : Number(state.active),
    activeDocument: state?.document == null ? null : String(state.document),
    sqlContext: readSqlContext(db).context,
    issues: validateApplication(definition, readSqlContext(db).context),
  };
}

function hydrateApplicationDefinition(parsed: ApplicationDefinition, stored: boolean) {
  // Legacy revisions stored groups as {id,name}; project source attributes on read,
  // and persist the enriched canonical shape only when the next revision is saved.
  const definition = {
    ...parsed,
    documents: parsed.documents.map((doc) =>
      hydrateDomainDictionary(
        hydrateFieldIdentities(hydrateMenuDocument(hydrateSubsystemDocument(doc))),
      ),
    ),
  };
  if (stored) hydrateRuleReadTargets(hydrateStoredReferences(definition));
  return definition;
}

export function savedApplicationDefinition(db: DatabaseSync, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 1 || !hasTable(db, 'xtea_definition_versions'))
    return;
  const row = db
    .prepare('SELECT definition FROM xtea_definition_versions WHERE revision = ?')
    .get(revision);
  if (row)
    return hydrateApplicationDefinition(
      applicationSchema.parse(JSON.parse(String(row.definition))),
      true,
    );
}
function initialize(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS xtea_definition_versions (revision INTEGER PRIMARY KEY, definition TEXT NOT NULL, created TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS xtea_application (id INTEGER PRIMARY KEY CHECK(id=1), draft INTEGER NOT NULL, active INTEGER, document TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS xtea_table_bindings (document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT;
    CREATE TABLE IF NOT EXISTS xtea_app_versions (document TEXT NOT NULL, table_id TEXT NOT NULL, record_key TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(document,table_id,record_key)) STRICT;
    CREATE TABLE IF NOT EXISTS xtea_app_history (id TEXT PRIMARY KEY, document TEXT NOT NULL, function_id TEXT NOT NULL, operation TEXT NOT NULL, at TEXT NOT NULL, before_json TEXT, after_json TEXT) STRICT;`);
}
/** Add newly understood detail metadata in new versions; retain old versions, drafts and data. */
export function migrateDetailDefinitions(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  directory: string,
) {
  if (!hasTable(db, 'xtea_application')) return;
  const state = db.prepare('SELECT draft, active FROM xtea_application WHERE id=1').get();
  if (!state) return;
  const revisions = [...new Set([Number(state.active ?? 0), Number(state.draft)].filter(Boolean))];
  const changes = revisions.flatMap((revision) => {
    const raw = JSON.parse(
      String(
        db
          .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
          .get(revision)!.definition,
      ),
    ) as ApplicationDefinition;
    let changed = false;
    for (const document of raw.documents)
      for (const fn of document.functions) {
        if (!['XF300', 'XF310'].includes(fn.type) || fn.details !== undefined) continue;
        const original = initial.documents
          .find((item) => item.id === document.id)
          ?.functions.find((item) => item.id === fn.id);
        fn.details = original?.details ?? [];
        fn.headerKeys ??= original?.headerKeys ?? [];
        changed = true;
      }
    return changed ? [{ revision, definition: applicationSchema.parse(raw) }] : [];
  });
  if (!changes.length) return;
  const backups = join(directory, 'backups');
  mkdirSync(backups, { recursive: true });
  db.prepare('VACUUM INTO ?').run(
    sqlitePath(join(backups, 'before-detail-migration-' + randomUUID() + '.sqlite3')),
  );
  transaction(db, () => {
    let next = Number(
      db.prepare('SELECT MAX(revision) AS n FROM xtea_definition_versions').get()!.n,
    );
    for (const change of changes) {
      next++;
      db.prepare('INSERT INTO xtea_definition_versions VALUES (?, ?, ?)').run(
        next,
        JSON.stringify(change.definition),
        new Date().toISOString(),
      );
      db.prepare(
        'UPDATE xtea_application SET draft=CASE WHEN draft=? THEN ? ELSE draft END, active=CASE WHEN active=? THEN ? ELSE active END WHERE id=1',
      ).run(change.revision, next, change.revision, next);
    }
  });
}
function normalizeDraft(definition: ApplicationDefinition) {
  const validated = applicationSchema.parse(definition);
  return hydrateRuleReadTargets(
    {
      ...validated,
      referenceOrderVersion: 1,
      documents: validated.documents.map((doc) =>
        hydrateDomainDictionary(
          hydrateFieldIdentities(hydrateMenuDocument(hydrateSubsystemDocument(doc))),
        ),
      ),
    },
    false,
  );
}

function assertDraftWrite(
  db: DatabaseSync,
  current: ApplicationState,
  expected: number,
  parsed: ApplicationDefinition,
  options: { restoreNativeOwners?: boolean },
) {
  if (current.revision !== expected)
    throw new StorageError(
      '別の画面で設計が変更されています。入力を保存する前に最新版を確認してください。',
      409,
    );
  // 既知の関係参照（TableKey1ID/TableKey2ID）で結ばれたキーの構成項目を保護する。
  // UIの追加/除去ガード（S5586/S2536）を保存境界でも強制する一方、原典にある
  // 構成順の並替は許す。関係種別の意味判定はM10に譲る。
  const problems = [
    ...referencedKeyCompositionChanges(current.definition, parsed),
    ...keyEditingChanges(current.definition, parsed),
  ];
  for (const document of parsed.documents)
    problems.push(
      ...tableCompatibilityTextProblems(
        current.definition.documents.find((old) => old.id === document.id),
        document,
      ),
      ...fieldWriteProblems(
        current.definition.documents.find((old) => old.id === document.id),
        document,
      ),
      ...businessFlowWriteProblems(
        current.definition.documents.find((old) => old.id === document.id),
        document,
      ),
      ...modelRelationWriteProblems(
        current.definition.documents.find((old) => old.id === document.id),
        document,
        options.restoreNativeOwners === true,
      ),
    );
  for (const oldDocument of current.definition.documents) {
    const nextDocument = parsed.documents.find((item) => item.id === oldDocument.id);
    if (!nextDocument) continue;
    for (const table of oldDocument.tables) {
      const updated = table.sourceNodeId
        ? nextDocument.tables.find((item) => item.sourceNodeId === table.sourceNodeId)
        : nextDocument.tables.find((item) => !item.sourceNodeId && item.id === table.id);
      if (updated && updated.id === table.id) continue;
      // Runtime removals are draft operations executed only by inspected apply.
      // A design model has no apply lifecycle and cannot orphan a manual binding.
      if (
        oldDocument.kind === 'design' &&
        hasTable(db, 'xtea_table_bindings') &&
        db
          .prepare('SELECT 1 FROM xtea_table_bindings WHERE document=? AND table_id=?')
          .get(oldDocument.id, table.id)
      )
        problems.push(
          `テーブル ${table.id} には業務データの割当があります。削除・ID変更はできません。`,
        );
      problems.push(
        ...tableDependencies(nextDocument, table).map(
          (use) =>
            `テーブル ${table.id} は ${use} から参照されています。先に参照を解除してください。`,
        ),
      );
    }
  }
  if (problems.length) throw new StorageError(problems.join('\n'), 422);
}

export function saveApplication(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  expected: number,
  definition: ApplicationDefinition,
  persistRelated?: () => void,
  options: { restoreNativeOwners?: boolean } = {},
): ApplicationState {
  const parsed = normalizeDraft(definition);
  return transaction(db, () => {
    assertDraftWrite(db, applicationState(db, initial), expected, parsed, options);
    initialize(db);
    const revision =
      Number(
        db.prepare('SELECT COALESCE(MAX(revision), 0) AS n FROM xtea_definition_versions').get()!.n,
      ) + 1;
    db.prepare('INSERT INTO xtea_definition_versions VALUES (?, ?, ?)').run(
      revision,
      JSON.stringify(parsed),
      new Date().toISOString(),
    );
    db.prepare(
      'INSERT INTO xtea_application VALUES (1, ?, NULL, NULL) ON CONFLICT(id) DO UPDATE SET draft=excluded.draft',
    ).run(revision);
    persistRelated?.();
    return applicationState(db, initial);
  });
}
/** fieldsを順不同の多重集合として比べる。重複数と要素数は構成項目の所属に含む。 */
function sameKeyFieldMembership(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sortedLeft = [...left].sort(compare);
  const sortedRight = [...right].sort(compare);
  return sortedLeft.every((field, index) => field === sortedRight[index]);
}

/** 配列中でIDが一意に解決できる要素だけを返す。欠落・重複は未知の端点として扱う。 */
function uniqueById<T extends { id?: string }>(items: T[], id: string): T | undefined {
  const matches = items.filter((item) => item.id === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * 関係が参照する既知キーのうち、今回の保存で構成項目の所属または存在が変わるものを
 * 列挙する。`fields`の順序は構成項目の所属ではない。原典には関係使用中でも無条件の
 * ドラッグ並替処理があり、並替後にSortKeyを再採番するため、同じ項目の順序変更は許す。
 *
 * 境界は保存済み文書ID＋関係ID＋各側の（テーブルID, TableKey1ID/TableKey2ID）。同じ
 * 関係IDでも一方の束縛を付け替えた場合、その側の旧キーは最終定義で参照されないため
 * 解放する。関係の削除も同じ。反対側の束縛が残れば、そちらの既知キーは引き続き守る。
 *
 * 「既知」は以前の文書・関係・テーブル・キーIDがそれぞれ一意に解決できる場合だけ。
 * 欠落キーや重複IDなど、以前の端点を一意に解決できない不正下書きには凍結できる既存
 * 構成がないため、キー追加・一意化による修復を許す。一方、以前のキーが一意に解決
 * できたのに次定義で削除・重複ID化された場合は、存在を保てないので拒否する。
 *
 * 構成項目は順不同の多重集合として比べ、A→B、追加/除去、重複数の変更を拒否する。
 * `components`はfieldsと整列する記述なので、並替時のSortKey・昇降・未知属性を含めて
 * guardでは書き換えない。一般の整列診断はvalidateApplicationが担う。WebのJSON定義
 * 取込は既存プロジェクトのPUTなのでこの境界を通る。旧XMLから作る新規プロジェクトや
 * 新規文書には同じIDの保存済み関係がなく、過去文書の構成には束縛されない。
 * 実行文書のreferencesや関係種別の意味判定はM10/適用側の別契約であり、ここでは扱わない。
 */
export function referencedKeyCompositionChanges(
  current: ApplicationDefinition,
  next: ApplicationDefinition,
): string[] {
  const problems: string[] = [];
  for (const nextDocument of next.documents) {
    const currentDocument = uniqueById(current.documents, nextDocument.id);
    if (!currentDocument) continue;
    for (const relation of nextDocument.relationships) {
      const previous = uniqueById(currentDocument.relationships, relation.id);
      if (!previous) continue;
      const pairs = [
        {
          unchanged:
            previous.from === relation.from &&
            String(previous.attributes.TableKey1ID ?? '') ===
              String(relation.attributes.TableKey1ID ?? ''),
          tableId: relation.from,
          keyId: String(relation.attributes.TableKey1ID ?? ''),
        },
        {
          unchanged:
            previous.to === relation.to &&
            String(previous.attributes.TableKey2ID ?? '') ===
              String(relation.attributes.TableKey2ID ?? ''),
          tableId: relation.to,
          keyId: String(relation.attributes.TableKey2ID ?? ''),
        },
      ];
      for (const pair of pairs) {
        if (!pair.unchanged || !pair.keyId) continue;
        const currentTable = uniqueById(currentDocument.tables, pair.tableId);
        const currentKey = currentTable ? uniqueById(currentTable.keys, pair.keyId) : undefined;
        // 保存済み端点が欠落・重複していれば既知の構成はない。修復を凍結しない。
        if (!currentKey) continue;
        const nextTable = uniqueById(nextDocument.tables, pair.tableId);
        const nextKey = nextTable ? uniqueById(nextTable.keys, pair.keyId) : undefined;
        if (!nextKey || !sameKeyFieldMembership(nextKey.fields, currentKey.fields))
          problems.push(
            'テーブル関連（' +
              relation.id +
              '）で使われているキー（' +
              pair.tableId +
              ' #' +
              pair.keyId +
              '）の構成は変更できません。関連を削除してから変更してください。',
          );
      }
    }
  }
  return problems;
}
/** Save is also an editing boundary: immutable types/PK and no newly introduced key defects.
 * An imported broken draft remains saveable, diagnosable and repairable, never normalized.
 * Import creation retains malformed source content through its separate ingestion boundary;
 * normal PUT editing cannot introduce defects, including a document's first save.
 */
export function keyEditingChanges(
  current: ApplicationDefinition,
  next: ApplicationDefinition,
): string[] {
  const problems: string[] = [];
  // Diagnostic exemption is not index identity: key IDs own defects, while unidentified
  // legacy keys can retain only defects of an unchanged full definition. Object-property
  // order is irrelevant; component/field array order is preserved. Never use array position.
  const canonical = (input: unknown) =>
    JSON.stringify(input, (_name, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    );
  const sameProblem = (
    left: ReturnType<typeof keyDefinitionProblems>[number],
    right: ReturnType<typeof keyDefinitionProblems>[number],
  ) => {
    if (left.target !== right.target) return false;
    if (!left.constraint || !right.constraint)
      return (
        !left.constraint &&
        !right.constraint &&
        left.code === right.code &&
        left.message === right.message
      );
    const { key: a, ...constraintA } = left.constraint;
    const { key: b, ...constraintB } = right.constraint;
    if (canonical(constraintA) !== canonical(constraintB)) return false;
    if (!a || !b) return !a && !b;
    if (a.id !== undefined && b.id !== undefined) return a.id === b.id;
    // Resolving a previously ambiguous ID may leave an unrelated defect in the SAME
    // complete key definition. Allow that partial repair, without matching by position,
    // type/fields alone, or another key's unique ID.
    return canonical(a.definition) === canonical(b.definition);
  };
  const introduced = (
    before: ReturnType<typeof keyDefinitionProblems>,
    after: ReturnType<typeof keyDefinitionProblems>,
  ) => {
    const remaining = before.filter((p) => p.severity === 'error');
    for (const p of after.filter((p) => p.severity === 'error')) {
      const index = remaining.findIndex((old) => sameProblem(old, p));
      if (index < 0) problems.push(p.target + ':' + p.message);
      else remaining.splice(index, 1);
    }
  };
  for (const document of next.documents) {
    const previous = uniqueById(current.documents, document.id);
    const before = previous ? keyRelationshipProblems(previous) : [];
    const after = keyRelationshipProblems(document);
    introduced(before, after);
    problems.push(...relationshipWriteProblems(previous, document));
    for (const table of document.tables) {
      const old = previous ? uniqueById(previous.tables, table.id) : undefined;
      introduced(old ? keyDefinitionProblems(old) : [], keyDefinitionProblems(table));
      if (!old) continue;
      const primary = old.keys.filter((key) => key.type === 'PK');
      if (
        document.kind === 'design' &&
        primary.length === 1 &&
        (!table.keys.some((key) => key.type === 'PK') ||
          (primary[0]!.id !== undefined &&
            uniqueById(old.keys, primary[0]!.id) &&
            uniqueById(table.keys, primary[0]!.id)?.type !== 'PK'))
      )
        problems.push(`テーブル ${table.id}: 一次識別子(PK)は削除できません。`);
      for (const key of old.keys) {
        // A missing identity cannot establish continuity across edits. In particular, moving
        // ID-less SK/XK rows (or deleting/adding them) is NOT a change of an existing key type.
        const updated =
          key.id !== undefined && uniqueById(old.keys, key.id)
            ? uniqueById(table.keys, key.id)
            : undefined;
        if (updated && updated.type !== key.type)
          problems.push(`テーブル ${table.id} #${key.id}: 追加後にKEYタイプは変更できません。`);
      }
    }
  }
  return problems;
}
/** Exact equality except for the U+0020 padding semantics of a declared CHAR field. */
export function controlKeyEquals(table: ModelTable, id: string): string {
  const fields = table.fields.filter((field) => field.id === id && !field.virtual);
  if (fields.length !== 1)
    throw new StorageError('制御テーブルの項目を確認してください: ' + id, 422);
  const column = quoteIdentifier(id);
  return fields[0]!.type.toUpperCase() === 'CHAR'
    ? `(typeof(${column}) = 'text' AND rtrim(${column}, ' ') = rtrim(?, ' ') COLLATE BINARY)`
    : `${column} = ? COLLATE BINARY`;
}

export class ReadOnlySubDbWrite extends StorageError {}

/** A DB-tagged table is never a writable destination, even if an older import
 * left a physical main-DB copy. Invoke before rules, numbering or other effects. */
export function assertMainWrite(
  db: DatabaseSync,
  document: string,
  table: ModelTable,
  context = '',
): void {
  const stored = hasTable(db, 'xtea_table_bindings')
    ? db
        .prepare('SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(document, table.id)
    : undefined;
  const definition = stored
    ? (JSON.parse(String(stored.definition)) as { attributes?: { DB?: string } })
    : undefined;
  const subDb = table.attributes.DB || definition?.attributes?.DB;
  if (subDb)
    throw new ReadOnlySubDbWrite(
      (context ? context + ': ' : '') +
        'サブDB ' +
        subDb +
        ' / ' +
        table.id +
        ' への更新はできません。',
      422,
    );
}

export function physicalTable(db: DatabaseSync, document: string, table: string): string {
  const binding = hasTable(db, 'xtea_table_bindings')
    ? db
        .prepare(
          'SELECT physical,definition FROM xtea_table_bindings WHERE document = ? AND table_id = ?',
        )
        .get(document, table)
    : undefined;
  if (!binding) throw new StorageError('データベースに適用されていないテーブルです: ' + table, 422);
  // Permanent main-DB/write backstop: an imported sub-DB table may retain a
  // local shadow. Never read or write it through this resolver; use the
  // read-only referenceTable route for sub-DB reads.
  const definition = JSON.parse(String(binding.definition)) as { attributes?: { DB?: string } };
  if (definition.attributes?.DB)
    throw new StorageError(
      'サブDB ' + definition.attributes.DB + ' / ' + table + ' の実行は未対応です。',
      422,
    );
  return String(binding.physical);
}
export function activeApplication(db: DatabaseSync): {
  document: ModelDocument;
  revision: number;
} {
  const state = hasTable(db, 'xtea_application')
    ? db.prepare('SELECT active, document FROM xtea_application WHERE id = 1').get()
    : undefined;
  if (!state?.active) throw new StorageError('設計を保存し「実行に適用」を選んでください。', 422);
  const definition = applicationSchema.parse(
    JSON.parse(
      String(
        db
          .prepare('SELECT definition FROM xtea_definition_versions WHERE revision = ?')
          .get(state.active)!.definition,
      ),
    ),
  );
  const document = hydrateRuleReadTargets(hydrateStoredReferences(definition)).documents.find(
    (item) => item.id === state.document,
  );
  if (!document) throw new StorageError('実行用の定義が見つかりません。', 500);
  if (definition.documents.filter((item) => item.id === document.id).length !== 1)
    throw new StorageError('文書IDが重複しています。編集に戻って修正・適用してください。', 422);
  const launch = launchFunction(document);
  if (launch.error) throw new StorageError(launch.error, 422);
  return { document, revision: Number(state.active) };
}
export type SchemaChange = MigrationChange;
export function applicationPublicationIssues(
  db: DatabaseSync,
  state: ApplicationState,
  document: ModelDocument,
) {
  const errors = state.issues.filter(
    (issue) => issue.document === document.id && issue.severity === 'error',
  );
  const raw =
    state.activeRevision !== null && state.activeDocument === document.id
      ? db
          .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
          .get(state.activeRevision)
      : undefined;
  const retained = raw
    ? validateApplication(
        hydrateRuleReadTargets(
          hydrateStoredReferences(applicationSchema.parse(JSON.parse(String(raw.definition)))),
        ),
        readSqlContext(db).context,
      ).filter((issue) => issue.document === document.id && issue.severity === 'error')
    : [];
  return errors.filter((issue) => {
    if (issue.code === 'sql-predicate') return true;
    if (document.tables.some((table) => table.id === issue.target)) return true;
    const index = retained.findIndex(
      (old) => old.target === issue.target && old.message === issue.message,
    );
    if (index < 0) return true;
    retained.splice(index, 1); // Retention is a multiset, not permission to add duplicate defects.
    return false;
  });
}
/** Definition inspection accompanies physical differences, including rules and UI
 * attributes which must never be substituted invisibly in an active revision. */
export function applicationDefinitionDifferences(db: DatabaseSync, document: ModelDocument) {
  const state = hasTable(db, 'xtea_application')
    ? db.prepare('SELECT active,document FROM xtea_application WHERE id=1').get()
    : undefined;
  const raw = state?.active
    ? db
        .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
        .get(state.active)
    : undefined;
  const previous =
    raw && state?.document === document.id
      ? hydrateRuleReadTargets(
          hydrateStoredReferences(applicationSchema.parse(JSON.parse(String(raw.definition)))),
        ).documents.find((item) => item.id === document.id)
      : undefined;
  const changes: { path: string; before: string; after: string }[] = [];
  const text = (value: unknown) => (value === undefined ? '（なし）' : JSON.stringify(value));
  const visit = (before: unknown, after: unknown, path: string) => {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    if (
      before &&
      after &&
      typeof before === 'object' &&
      typeof after === 'object' &&
      !Array.isArray(before) &&
      !Array.isArray(after)
    ) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
        visit(
          (before as Record<string, unknown>)[key],
          (after as Record<string, unknown>)[key],
          path + '.' + key,
        );
    } else if (
      Array.isArray(before) &&
      Array.isArray(after) &&
      [...before, ...after].every((item) => item && typeof item.id === 'string') &&
      new Set(before.map((item) => item.id)).size === before.length &&
      new Set(after.map((item) => item.id)).size === after.length
    ) {
      if (
        JSON.stringify(before.map((item) => item.id)) !==
        JSON.stringify(after.map((item) => item.id))
      )
        changes.push({
          path: path + '（順序・所属）',
          before: text(before.map((item) => item.id)),
          after: text(after.map((item) => item.id)),
        });
      for (const id of new Set([...before, ...after].map((item) => item.id)))
        visit(
          before.find((item) => item.id === id),
          after.find((item) => item.id === id),
          path + '[' + id + ']',
        );
    } else changes.push({ path, before: text(before), after: text(after) });
  };
  // For first publication enumerate top-level sections rather than one giant opaque JSON blob.
  visit(previous ?? {}, document, document.id);
  return changes;
}
export function existingTable(
  db: DatabaseSync,
  document: ModelDocument,
  table: string,
  initial?: ApplicationDefinition,
): string {
  const source = dataReport(db);
  if (
    document.sourceHash &&
    source?.source.definitionSha256 === document.sourceHash &&
    source.tables.some((item) => item.name === table) &&
    hasTable(db, 'legacy_' + table)
  )
    return 'legacy_' + table;
  const original = initial?.documents.find((item) => item.id === document.id && !item.sourceHash);
  if (original?.tables.some((item) => item.id === table) && hasTable(db, table)) return table;
  return '';
}
function assertPredicateDefinitions(db: DatabaseSync, document: ModelDocument): void {
  const problems = definitionSqlProblems(document, readSqlContext(db).context);
  if (problems.length)
    throw new StorageError(
      problems.map((problem) => '固定検索条件: ' + problem.message).join('\n'),
      422,
    );
}
export function planApplication(
  db: DatabaseSync,
  document: ModelDocument,
  initial?: ApplicationDefinition,
): SchemaChange[] {
  // Before staging (even on empty tables), without evaluating any attributes/rules.
  assertPredicateDefinitions(db, document);
  return inspectMigration(db, document, (id) => existingTable(db, document, id, initial));
}
/** Reuse the saved-plan inspection without storing the draft or issuing an apply token. */
export function inspectUnsavedApplication(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  expected: number,
  definition: ApplicationDefinition,
  documentId: string,
) {
  return transaction(db, () => {
    const current = applicationState(db, initial);
    const parsed = normalizeDraft(definition);
    assertDraftWrite(db, current, expected, parsed, {});
    const docs = parsed.documents.filter((item) => item.id === documentId);
    const document = docs.length === 1 && docs[0]?.kind === 'runtime' ? docs[0] : undefined;
    if (!document) throw new StorageError('一意な実行用の定義を選択してください。', 422);
    const issues = validateApplication(parsed, readSqlContext(db).context);
    const blockingIssues = applicationPublicationIssues(db, { ...current, issues }, document);
    return {
      revision: current.revision,
      documentId,
      blockingIssues,
      changes: blockingIssues.some((issue) => issue.code === 'sql-predicate')
        ? []
        : planApplication(db, document, initial),
    };
  });
}
export function applyApplication(
  db: DatabaseSync,
  initial: ApplicationDefinition,
  expected: number,
  documentId: string,
  directory: string,
  options: { planToken?: string; confirmDestructive?: boolean } = {},
): ApplicationState {
  const state = applicationState(db, initial);
  if (state.revision !== expected)
    throw new StorageError('設計の版が変わっています。最新の差分を確認してください。', 409);
  if (!expected) throw new StorageError('先に設計を保存してください。', 422);
  const document = state.definition.documents.find((item) => item.id === documentId);
  if (!document || document.kind !== 'runtime')
    throw new StorageError('実行用の定義を選択してください。', 422);
  if (state.definition.documents.filter((item) => item.id === documentId).length !== 1)
    throw new StorageError('文書IDが重複しています。', 422);
  // SQL defects are never grandfathered from an older active revision.
  assertPredicateDefinitions(db, document);
  const launch = launchFunction(document);
  if (launch.error) throw new StorageError(launch.error, 422);
  // Existing imported compatibility defects remain visible/repairable; new
  // structural defects cannot replace an active definition. Schema defects are
  // always blocking, including the first publication.
  const blockingIssues = [
    ...applicationPublicationIssues(db, state, document),
    ...documentStartIssues(document),
  ];
  if (blockingIssues.length)
    throw new StorageError(
      blockingIssues.map((issue) => issue.target + ': ' + issue.message).join('\n'),
      422,
    );
  const { token, publicationToken, plan } = transaction(db, () => {
    if (applicationState(db, initial).revision !== expected)
      throw new StorageError('設計の版が変わっています。最新の差分を確認してください。', 409);
    const token = applicationPlanToken(db, expected, documentId);
    const plan = planApplication(db, document, initial);
    const publicationToken = externalPublicationToken(db, document, token, plan);
    if (options.planToken !== undefined && options.planToken !== publicationToken)
      throw new StorageError(
        '差分確認後に定義・DB構造・データが変更されました。差分を再確認してください。',
        409,
      );
    return { token, publicationToken, plan };
  });
  if (plan.some((change) => change.destructive) && options.confirmDestructive !== true)
    throw new StorageError(
      '変更には既存構造の置換・除去が含まれます。退避内容を確認して明示的に承認してください。',
      422,
    );
  if (plan.some((change) => change.errors.length))
    throw new StorageError(
      plan.flatMap((change) => change.errors.map((error) => change.name + ': ' + error)).join('\n'),
      422,
    );
  return publishWithExternal(db, document, (stageExternal) => {
    if (applicationState(db, initial).revision !== expected)
      throw new StorageError('設計が変更されました。再確認してください。', 409);
    if (applicationPlanToken(db, expected, documentId) !== token) {
      const current = applicationState(db, initial);
      // Trusted in-process bootstrap is idempotent when another process has
      // already published this exact revision. Explicit inspected requests never
      // gain this exemption; they must re-inspect any changed snapshot.
      if (
        options.planToken === undefined &&
        current.activeRevision === expected &&
        current.activeDocument === documentId &&
        !applicationDefinitionDifferences(db, document).length &&
        planApplication(db, document, initial).every(
          (change) => change.action === 'reuse' && !change.errors.length,
        )
      )
        return current;
      throw new StorageError('差分確認後にDBが変更されました。差分を再確認してください。', 409);
    }
    // Capture the committed main DB and journal under the same writer boundary,
    // before provisioning or schema writes. Publish only a complete checkpoint.
    backupCheckpointSync(
      db,
      join(directory, 'backups', 'before-apply-' + randomUUID()),
      (checkpoint) => {
        if (applicationPlanToken(checkpoint, expected, documentId) !== token)
          throw new StorageError(
            'バックアップの状態が差分確認時と一致しません。再確認してください。',
            409,
          );
      },
    );
    const numberJournal =
      document.attributes.NumberingTable || document.attributes.VariantsTable
        ? ensureNumberingJournal(db)
        : null;
    initialize(db);
    if (numberJournal) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS xtea_numbering_identity (id INTEGER PRIMARY KEY CHECK(id=1), journal TEXT NOT NULL) STRICT',
      );
      db.prepare(
        'INSERT INTO xtea_numbering_identity VALUES (1, ?) ON CONFLICT(id) DO NOTHING',
      ).run(numberJournal);
      if (
        db.prepare('SELECT journal FROM xtea_numbering_identity WHERE id=1').get()?.journal !==
        numberJournal
      )
        throw new StorageError('採番記録の識別子がDBと一致しません。', 409);
    }
    stageExternal({
      local: token,
      token: publicationToken,
      confirmDestructive: options.planToken !== undefined && options.confirmDestructive === true,
    });
    executeMigration(db, document, expected, (id) => existingTable(db, document, id, initial));
    db.prepare('UPDATE xtea_application SET active=?, document=? WHERE id=1').run(
      expected,
      documentId,
    );
    return applicationState(db, initial);
  });
}
