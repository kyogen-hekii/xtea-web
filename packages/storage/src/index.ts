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
  legacyBundleSchema,
  type Project,
  type ProjectInput,
  type Definition,
  type LegacyImportInput,
  type LegacyBundle,
  type XmlNode,
  type LegacyDataInput,
  type ApplicationDefinition,
  type RecordValues,
  type RecordWrite,
  type AggregateWrite,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import {
  applicationState,
  saveApplication,
  applyApplication,
  planApplication,
  activeApplication,
  migrateDetailDefinitions,
} from './application-store';
import {
  applicationList,
  applicationRecord,
  applicationDetail,
  applicationAggregate,
  writeApplicationAggregate,
  writeApplicationRecord,
  referenceOptions,
} from './application-runtime';
import { openDatabase, transaction } from './sqlite';
import { StorageError } from './errors';
import { importData, dataReport, dataPage, dataOriginal, dataSummary } from './legacy-data';
import { applicationFromV1 } from './application-v1';
import {
  bindSession,
  newRuntimeSession,
  runtimeApplication,
  type RuntimeSession,
} from './application-session';
import { evaluateLoginScript } from './application-rules';

export { backupDatabase } from './sqlite';

export { StorageError } from './errors';

export class ProjectStore {
  private readonly sessions = new Map<string, RuntimeSession>();
  private readonly localClient = randomUUID();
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
      JSON.stringify({ formatVersion: 1, tables: [] }, null, 2) + '\n',
      { flag: 'wx' },
    );
    const db = openDatabase(join(staging, 'data.sqlite3'));
    try {
      transaction(db, () => {
        db.exec('PRAGMA user_version = 1');
      });
    } finally {
      db.close();
    }
    writeExtras?.(staging);
    const destination = this.directory(project.id);
    // Windows scanners may briefly hold a newly written source/SQLite file after close.
    // Retry only transient sharing errors; never replace an existing project.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(staging, destination);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== 'win32' ||
          attempt >= 7 ||
          !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') ||
          existsSync(destination)
        )
          throw error;
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)),
          0,
          0,
          Math.min(25 * 2 ** attempt, 250),
        );
      }
    }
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
    let initial!: ApplicationDefinition;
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
    }
    const db = openDatabase(join(this.directory(id), 'data.sqlite3'));
    if (project.template !== 'legacy')
      initial = applicationFromV1(db, this.definition(id), project);
    try {
      migrateDetailDefinitions(db, initial, this.directory(id));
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
        changes: planApplication(db, document, initial),
        issues: state.issues.filter((issue) => issue.document === documentId),
      };
    });
  }
  applyApplication(id: string, revision: number, document: string) {
    return this.withApplication(id, (db, initial) =>
      applyApplication(db, initial, revision, document, this.directory(id)),
    );
  }
  private withRuntime<T>(
    id: string,
    client: string | undefined,
    action: (db: DatabaseSync, session: RuntimeSession) => T,
  ): T {
    return this.withApplication(id, (db) => {
      const active = activeApplication(db);
      const key = (client ?? this.localClient) + ':' + id;
      const previous = this.sessions.get(key);
      const reusable =
        previous?.document === active.document.id && previous.revision === active.revision;
      if (!previous && this.sessions.size >= 1000)
        throw new StorageError(
          '実行セッション数の上限です。不要なセッションを終了してください。',
          422,
        );
      const session = reusable
        ? structuredClone(previous)
        : newRuntimeSession(db, active.document, active.revision);
      bindSession(db, session, active.document);
      // Publish only after the complete request succeeds. Failed reads/writes also discard attributes.
      if (!reusable) evaluateLoginScript(db, active.document);
      const result = action(db, session);
      this.sessions.set(key, session);
      return result;
    });
  }
  activeApplication(id: string, client?: string) {
    return this.withRuntime(id, client, (db, session) => ({
      ...runtimeApplication(db),
      session: {
        id: session.id,
        startedAt: session.startedAt,
        attributes: { ...session.attributes },
      },
    }));
  }
  endApplicationSession(id: string, client?: string) {
    this.get(id);
    this.sessions.delete((client ?? this.localClient) + ':' + id);
  }
  applicationList(
    id: string,
    functionId: string,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) => applicationList(db, functionId, query));
  }
  applicationRecord(id: string, functionId: string, key: RecordValues, client?: string) {
    return this.withRuntime(id, client, (db) => applicationRecord(db, functionId, key));
  }
  applicationAggregate(id: string, functionId: string, key: RecordValues, client?: string) {
    return this.withRuntime(id, client, (db) => applicationAggregate(db, functionId, key));
  }
  writeApplicationAggregate(
    id: string,
    functionId: string,
    input: AggregateWrite,
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) => writeApplicationAggregate(db, functionId, input));
  }
  applicationDetail(
    id: string,
    functionId: string,
    detailId: string,
    key: RecordValues,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) =>
      applicationDetail(db, functionId, detailId, key, query),
    );
  }
  writeApplicationRecord(
    id: string,
    functionId: string,
    operation: 'create' | 'update' | 'delete',
    input: RecordWrite,
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) =>
      writeApplicationRecord(db, functionId, operation, input),
    );
  }
  applicationReference(
    id: string,
    functionId: string,
    referenceId: string,
    search: string,
    offset: number,
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) =>
      referenceOptions(db, functionId, referenceId, search, offset),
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
}
