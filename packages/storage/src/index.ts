import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  projectIdSchema,
  projectSchema,
  projectInputSchema,
  definitionSchema,
  initialDefinition,
  departmentSchema,
  departmentInputSchema,
  departmentUpdateSchema,
  legacyBundleSchema,
  type Project,
  type ProjectInput,
  type Definition,
  type Department,
  type DepartmentInput,
  type DepartmentUpdate,
  type LegacyImportInput,
  type LegacyBundle,
  type XmlNode,
  type LegacyDataInput,
  type RuntimeDefinition,
  type RuntimeWorkspace,
  type RuntimeLayout,
  newDocument,
  type ApplicationDefinition,
  type RecordValues,
  type RecordWrite,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import {
  applicationState,
  saveApplication,
  applyApplication,
  planApplication,
  activeApplication,
} from './application-store';
import {
  applicationList,
  applicationRecord,
  writeApplicationRecord,
  referenceOptions,
} from './application-runtime';
import { openDatabase, transaction } from './sqlite';
import { StorageError } from './errors';
import { importData, dataReport, dataPage, dataOriginal, dataSummary } from './legacy-data';
import { compileDepartment } from './runtime-definition';
import {
  loadLayout,
  applyLayout,
  saveLayout,
  previewLayout,
  defaultLayout,
} from './runtime-layout';
import {
  runtimeList,
  runtimeDetail,
  runtimeEmployees,
  runtimeActivity,
  createRuntimeRecord,
  updateRuntimeRecord,
  deleteRuntimeRecord,
} from './runtime';

export { backupDatabase } from './sqlite';

export { StorageError } from './errors';

const rowQuery = 'SELECT code, name, parent_code AS parentCode, notes, revision FROM departments';
function row(db: DatabaseSync, code: string): Department {
  const value = db.prepare(rowQuery + ' WHERE code = ?').get(code);
  if (!value) throw new StorageError('部門が見つかりません。再読み込みしてください。', 404);
  return departmentSchema.parse(value);
}

export class ProjectStore {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  private directory(id: string): string {
    if (!projectIdSchema.safeParse(id).success)
      throw new StorageError('プロジェクトが見つかりません。', 404);
    return join(this.root, id);
  }

  get(id: string): Project {
    const file = join(this.directory(id), 'project.json');
    if (!existsSync(file)) throw new StorageError('プロジェクトが見つかりません。', 404);
    const project = projectSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (project.id !== id) throw new StorageError('プロジェクトの識別子が一致しません。', 500);
    return project;
  }

  definition(id: string): Definition {
    this.get(id);
    return definitionSchema.parse(
      JSON.parse(readFileSync(join(this.directory(id), 'definition.json'), 'utf8')),
    );
  }

  list(): { projects: Project[]; unreadable: string[] } {
    const projects: Project[] = [];
    const unreadable: string[] = [];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !projectIdSchema.safeParse(entry.name).success) continue;
      try {
        projects.push(this.get(entry.name));
      } catch {
        unreadable.push(entry.name);
      }
    }
    projects.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { projects, unreadable };
  }

  create(input: ProjectInput): Project {
    const values = projectInputSchema.parse(input);
    const project = projectSchema.parse({
      ...values,
      id: randomUUID(),
      formatVersion: 1,
      createdAt: new Date().toISOString(),
    });
    return this.publish(project);
  }

  private publish(project: Project, writeExtras?: (directory: string) => void): Project {
    // Publish the directory only after JSON and the SQLite transaction are complete.
    const staging = join(this.root, '.creating-' + project.id);
    mkdirSync(staging);
    writeFileSync(join(staging, 'project.json'), JSON.stringify(project, null, 2) + '\n', {
      flag: 'wx',
    });
    writeFileSync(
      join(staging, 'definition.json'),
      JSON.stringify(initialDefinition(project.template), null, 2) + '\n',
      { flag: 'wx' },
    );
    const db = openDatabase(join(staging, 'data.sqlite3'));
    try {
      transaction(db, () => {
        db.exec('PRAGMA user_version = 1');
        if (project.template === 'department') {
          db.exec(`
            CREATE TABLE departments (
              code TEXT PRIMARY KEY NOT NULL CHECK(length(code) BETWEEN 1 AND 5),
              name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 30),
              parent_code TEXT REFERENCES departments(code) ON DELETE RESTRICT,
              notes TEXT NOT NULL DEFAULT '' CHECK(length(notes) <= 300),
              revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
              CHECK(parent_code IS NULL OR parent_code <> code)
            ) STRICT;
            CREATE INDEX departments_parent ON departments(parent_code);
          `);
          const insert = db.prepare(
            'INSERT INTO departments (code, name, parent_code, notes) VALUES (?, ?, ?, ?)',
          );
          insert.run('HQ', '本社', null, 'サンプルの最上位部門');
          insert.run('SALES', '営業部', 'HQ', 'お客さまへの提案と受注を担当');
          insert.run('DEV', '開発部', 'HQ', '製品・サービスの開発を担当');
        }
      });
    } finally {
      db.close();
    }
    writeExtras?.(staging);
    renameSync(staging, this.directory(project.id));
    return project;
  }

  importLegacy(input: LegacyImportInput): Project {
    // Parse and validate every file before publishing any project or touching existing projects.
    const { bundle, sources } = importLegacyFiles(input);
    const project = projectSchema.parse({
      id: randomUUID(),
      formatVersion: 1,
      name: input.name,
      template: 'legacy',
      description: '旧X-TEAの定義を取り込んだプロジェクト',
      createdAt: new Date().toISOString(),
    });
    return this.publish(project, (directory) => {
      mkdirSync(join(directory, 'sources'));
      writeFileSync(join(directory, 'legacy.json'), JSON.stringify(bundle, null, 2) + '\n', {
        flag: 'wx',
      });
      for (const source of sources) {
        const prefix = join(directory, 'sources', source.document.id);
        writeFileSync(
          prefix + (source.document.kind === 'design' ? '.xead' : '.xeaf'),
          source.bytes,
          { flag: 'wx' },
        );
        writeFileSync(prefix + '.json', JSON.stringify(source.tree), { flag: 'wx' });
      }
    });
  }

  legacy(id: string): LegacyBundle {
    if (this.get(id).template !== 'legacy')
      throw new StorageError('取り込まれた定義はありません。', 404);
    return legacyBundleSchema.parse(
      JSON.parse(readFileSync(join(this.directory(id), 'legacy.json'), 'utf8')),
    );
  }

  private withLegacyData<T>(id: string, action: (db: DatabaseSync, bundle: LegacyBundle) => T): T {
    const bundle = this.legacy(id);
    const file = join(this.directory(id), 'data.sqlite3');
    if (!existsSync(file)) throw new StorageError('データベースが見つかりません。', 500);
    const db = openDatabase(file);
    try {
      return action(db, bundle);
    } finally {
      db.close();
    }
  }

  importLegacyData(id: string, input: LegacyDataInput) {
    return this.withLegacyData(id, (db, bundle) => {
      // Refresh derived metadata from preserved originals, including projects imported by older versions.
      const files = bundle.documents
        .filter((doc) => doc.kind === 'runtime')
        .map((doc) => ({
          name: doc.filename,
          base64: this.legacySource(id, doc.id).bytes.toString('base64'),
        }));
      if (!files.length)
        throw new StorageError('実行仕様（xeaf）のあるプロジェクトへ取り込んでください。', 422);
      return importData(db, importLegacyFiles({ name: 'データ照合', files }).bundle, input);
    });
  }

  legacyDataReport(id: string) {
    return this.withLegacyData(id, (db) => dataReport(db));
  }
  legacyDataSummary(id: string) {
    return this.withLegacyData(id, (db) => dataSummary(db));
  }

  legacyDataPage(id: string, table: string, search = '', offset = 0) {
    return this.withLegacyData(id, (db) => dataPage(db, table, search, offset));
  }

  legacyDataOriginal(id: string) {
    return this.withLegacyData(id, (db) => dataOriginal(db));
  }

  private withApplication<T>(
    id: string,
    action: (db: DatabaseSync, initial: ApplicationDefinition) => T,
  ): T {
    const project = this.get(id);
    let initial: ApplicationDefinition;
    if (project.template === 'legacy') {
      const bundle = this.legacy(id);
      const trees = Object.fromEntries(
        bundle.documents.map((source) => [
          source.id,
          JSON.parse(
            readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
          ) as XmlNode,
        ]),
      );
      initial = applicationFromLegacy(bundle, trees);
    } else
      initial = {
        formatVersion: 2,
        documents: [newDocument('runtime', project.id, project.name)],
        mappings: [],
      };
    const db = openDatabase(join(this.directory(id), 'data.sqlite3'));
    try {
      return action(db, initial);
    } finally {
      db.close();
    }
  }

  application(id: string) {
    return this.withApplication(id, (db, initial) => applicationState(db, initial));
  }
  saveApplication(id: string, revision: number, definition: ApplicationDefinition) {
    return this.withApplication(id, (db, initial) =>
      saveApplication(db, initial, revision, definition),
    );
  }
  planApplication(id: string, documentId: string) {
    return this.withApplication(id, (db, initial) => {
      const state = applicationState(db, initial);
      const document = state.definition.documents.find((item) => item.id === documentId);
      if (!document || document.kind !== 'runtime')
        throw new StorageError('実行用の定義を選択してください。', 422);
      return {
        revision: state.revision,
        changes: planApplication(db, document),
        issues: state.issues.filter((issue) => issue.document === documentId),
      };
    });
  }
  applyApplication(id: string, revision: number, document: string) {
    return this.withApplication(id, (db, initial) =>
      applyApplication(db, initial, revision, document, this.directory(id)),
    );
  }
  activeApplication(id: string) {
    return this.withApplication(id, (db) => activeApplication(db));
  }
  applicationList(
    id: string,
    functionId: string,
    query: { search?: string; offset?: number; sort?: string; direction?: 'asc' | 'desc' },
  ) {
    return this.withApplication(id, (db) => applicationList(db, functionId, query));
  }
  applicationRecord(id: string, functionId: string, key: RecordValues) {
    return this.withApplication(id, (db) => applicationRecord(db, functionId, key));
  }
  writeApplicationRecord(
    id: string,
    functionId: string,
    operation: 'create' | 'update' | 'delete',
    input: RecordWrite,
  ) {
    return this.withApplication(id, (db) =>
      writeApplicationRecord(db, functionId, operation, input),
    );
  }
  applicationReference(
    id: string,
    functionId: string,
    referenceId: string,
    search: string,
    offset: number,
  ) {
    return this.withApplication(id, (db) =>
      referenceOptions(db, functionId, referenceId, search, offset),
    );
  }

  private runtimeDefinition(id: string, db: DatabaseSync, bundle: LegacyBundle) {
    const source = bundle.documents.find((doc) => doc.kind === 'runtime');
    if (!source) throw new StorageError('実行仕様（xeaf）を取り込んでください。', 422);
    const tree = JSON.parse(
      readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
    ) as XmlNode;
    return compileDepartment(source, tree, dataReport(db));
  }

  private withRuntime<T>(
    id: string,
    action: (db: DatabaseSync, definition: RuntimeDefinition) => T,
  ): T {
    return this.withLegacyData(id, (db, bundle) => {
      const definition = this.runtimeDefinition(id, db, bundle);
      return action(db, applyLayout(definition, loadLayout(db, definition)));
    });
  }

  runtimeWorkspace(id: string): RuntimeWorkspace {
    return this.withLegacyData(id, (db, bundle) => {
      let definition: RuntimeDefinition | null = null,
        reason = '';
      try {
        const compiled = this.runtimeDefinition(id, db, bundle);
        definition = applyLayout(compiled, loadLayout(db, compiled));
      } catch (error) {
        if (error instanceof StorageError && error.status === 422) reason = error.message;
        else throw error;
      }
      const count = (table: string) =>
        Number(db.prepare('SELECT COUNT(*) AS total FROM ' + table).get()!.total);
      return {
        definition,
        reason,
        stats: dataReport(db)
          ? {
              departments: count('legacy_AT010'),
              employees: count('legacy_AT020'),
              memberships: count('legacy_AT021'),
            }
          : { departments: 0, employees: 0, memberships: 0 },
        activities: runtimeActivity(db),
        functions: (bundle.documents.find((doc) => doc.kind === 'runtime')?.functions ?? []).map(
          (fn) => ({
            id: fn.id,
            name: fn.name,
            type: fn.type,
            available: !!definition && ['AF010', 'AF012'].includes(fn.id),
          }),
        ),
      };
    });
  }

  runtimeList(id: string, search = '', offset = 0, sort?: string, direction?: 'asc' | 'desc') {
    return this.withRuntime(id, (db, definition) =>
      runtimeList(db, definition, search, offset, sort, direction),
    );
  }

  runtimeLayout(id: string) {
    return this.withLegacyData(id, (db, bundle) => {
      const definition = this.runtimeDefinition(id, db, bundle);
      return { layout: loadLayout(db, definition), defaults: defaultLayout(definition) };
    });
  }

  saveRuntimeLayout(id: string, layout: RuntimeLayout) {
    return this.withLegacyData(id, (db, bundle) =>
      saveLayout(db, this.runtimeDefinition(id, db, bundle), layout),
    );
  }

  previewRuntimeLayout(id: string, layout: RuntimeLayout) {
    return this.withLegacyData(id, (db, bundle) =>
      previewLayout(db, this.runtimeDefinition(id, db, bundle), layout),
    );
  }

  runtimeDetail(id: string, key: string) {
    return this.withRuntime(id, (db, definition) => runtimeDetail(db, definition, key));
  }

  runtimeEmployees(id: string, search = '', offset = 0) {
    return this.withRuntime(id, (db) => runtimeEmployees(db, search, offset));
  }

  createRuntimeRecord(id: string, values: Record<string, string | null>) {
    return this.withRuntime(id, (db, definition) => createRuntimeRecord(db, definition, values));
  }

  updateRuntimeRecord(
    id: string,
    key: string,
    values: Record<string, string | null>,
    revision: string,
  ) {
    return this.withRuntime(id, (db, definition) =>
      updateRuntimeRecord(db, definition, key, values, revision),
    );
  }

  deleteRuntimeRecord(id: string, key: string, revision: string) {
    return this.withRuntime(id, (db, definition) =>
      deleteRuntimeRecord(db, definition, key, revision),
    );
  }

  legacySource(id: string, sourceId: string): { bytes: Buffer; filename: string } {
    const source = this.legacy(id).documents.find((document) => document.id === sourceId);
    if (!source) throw new StorageError('取り込み元ファイルが見つかりません。', 404);
    return {
      bytes: readFileSync(
        join(
          this.directory(id),
          'sources',
          source.id + (source.kind === 'design' ? '.xead' : '.xeaf'),
        ),
      ),
      filename: source.filename,
    };
  }

  legacyNode(id: string, sourceId: string, nodeId: string): XmlNode {
    const source = this.legacy(id).documents.find((document) => document.id === sourceId);
    if (!source || !/^n[1-9][0-9]*$/.test(nodeId))
      throw new StorageError('定義の要素が見つかりません。', 404);
    const tree = JSON.parse(
      readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
    ) as XmlNode;
    const pending = [tree];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.id === nodeId) return node;
      pending.push(...node.children);
    }
    throw new StorageError('定義の要素が見つかりません。', 404);
  }

  private withDepartments<T>(id: string, operation: (db: DatabaseSync) => T): T {
    const project = this.get(id);
    if (project.template !== 'department')
      throw new StorageError('このプロジェクトには部門管理がありません。', 404);
    const file = join(this.directory(id), 'data.sqlite3');
    if (!existsSync(file)) throw new StorageError('保存データが見つかりません。', 500);
    const db = openDatabase(file);
    try {
      const version = db.prepare('PRAGMA user_version').get();
      if (version?.user_version !== 1)
        throw new StorageError('このデータ形式には対応していません。', 409);
      return operation(db);
    } finally {
      db.close();
    }
  }

  departments(id: string): Department[] {
    return this.withDepartments(id, (db) =>
      db
        .prepare(rowQuery + ' ORDER BY code')
        .all()
        .map((value) => departmentSchema.parse(value)),
    );
  }

  private validateParent(db: DatabaseSync, code: string, parentCode: string | null): void {
    const visited = new Set([code]);
    let current = parentCode;
    while (current !== null) {
      if (visited.has(current))
        throw new StorageError(
          '上位部門の関係が循環しています。別の部門を選んでください。',
          422,
          'parentCode',
        );
      visited.add(current);
      const parent = db.prepare('SELECT parent_code FROM departments WHERE code = ?').get(current);
      if (!parent)
        throw new StorageError('上位部門が見つかりません。選び直してください。', 422, 'parentCode');
      current = parent.parent_code as string | null;
    }
  }

  addDepartment(id: string, input: DepartmentInput): Department {
    const data = departmentInputSchema.parse(input);
    return this.withDepartments(id, (db) =>
      transaction(db, () => {
        if (db.prepare('SELECT code FROM departments WHERE code = ?').get(data.code)) {
          throw new StorageError('この部門コードは使われています。', 409, 'code');
        }
        this.validateParent(db, data.code, data.parentCode);
        db.prepare(
          'INSERT INTO departments (code, name, parent_code, notes) VALUES (?, ?, ?, ?)',
        ).run(data.code, data.name, data.parentCode, data.notes);
        return row(db, data.code);
      }),
    );
  }

  updateDepartment(id: string, code: string, input: DepartmentUpdate): Department {
    const data = departmentUpdateSchema.parse(input);
    return this.withDepartments(id, (db) =>
      transaction(db, () => {
        const current = row(db, code);
        if (current.revision !== data.revision)
          throw new StorageError(
            '別の画面で更新されています。一覧を再読み込みしてから編集し直してください。',
            409,
          );
        this.validateParent(db, code, data.parentCode);
        db.prepare(
          'UPDATE departments SET name = ?, parent_code = ?, notes = ?, revision = revision + 1 WHERE code = ?',
        ).run(data.name, data.parentCode, data.notes, code);
        return row(db, code);
      }),
    );
  }

  deleteDepartment(id: string, code: string, revision: number): void {
    this.withDepartments(id, (db) =>
      transaction(db, () => {
        if (row(db, code).revision !== revision)
          throw new StorageError('別の画面で更新されています。一覧を再読み込みしてください。', 409);
        if (db.prepare('SELECT code FROM departments WHERE parent_code = ? LIMIT 1').get(code)) {
          throw new StorageError(
            '下位部門があるため削除できません。下位部門の上位部門を変更してください。',
            409,
            'parentCode',
          );
        }
        db.prepare('DELETE FROM departments WHERE code = ?').run(code);
      }),
    );
  }
}
