import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  applicationSchema,
  definitionSchema,
  legacyBundleSchema,
  projectBackupSchema,
  projectSchema,
  type ApplicationDefinition,
  type BackupPreview,
  type ProjectBackup,
  type Project,
} from '@xtea/model';
import {
  backupCheckpointSync,
  copySQLiteSnapshotSync,
  openDatabase,
  retainSQLitePending,
  sweepRetainedSQLitePending,
  SQLiteHelperExitUnconfirmed,
} from './sqlite';
import { readAssets, validateAssets } from './project-assets';
import { StorageError } from './errors';
import { validateWorkspaceDatabase } from './workspace-files';
import { validateProjectManagement, validateJournalManagement } from './project-backup-validation';
import { validateBackupLegacyData } from './project-backup-legacy';
import {
  subDbBindings,
  subDbBytes,
  subDbPath,
  validateAppliedSubDbSchemas,
  validateSubDbSQLite,
} from './subdb';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fail = (message: string): never => {
  throw new StorageError('バックアップ: ' + message, 422);
};
const json = (directory: string, file: string): unknown =>
  JSON.parse(readFileSync(join(directory, file), 'utf8'));
const required = ['project.json', 'definition.json', 'initial.json', 'data.sqlite3'];
const safePath = (path: string) =>
  required.includes(path) ||
  path === 'legacy.json' ||
  path === 'data.sqlite3.numbers' ||
  path === 'data.sqlite3.workspace' ||
  /^subdb\/[a-f0-9]{64}\.sqlite3$/.test(path) ||
  /^sources\/[a-f0-9-]{36}\.(json|xead|xeaf)$/.test(path);
const entry = (path: string, bytes: Buffer) => ({
  path,
  size: bytes.length,
  sha256: hash(bytes),
  base64: bytes.toString('base64'),
});
function sources(directory: string) {
  if (!existsSync(join(directory, 'legacy.json'))) return [];
  const bundle = legacyBundleSchema.parse(json(directory, 'legacy.json'));
  return [
    'legacy.json',
    ...bundle.documents.flatMap((doc) => [
      'sources/' + doc.id + '.json',
      'sources/' + doc.id + (doc.kind === 'design' ? '.xead' : '.xeaf'),
    ]),
  ];
}
function validateMetadata(directory: string) {
  const project = projectSchema.parse(json(directory, 'project.json'));
  definitionSchema.parse(json(directory, 'definition.json'));
  applicationSchema.parse(json(directory, 'initial.json'));
  if (project.template === 'legacy') {
    const bundle = legacyBundleSchema.parse(json(directory, 'legacy.json'));
    for (const doc of bundle.documents) {
      const prefix = join(directory, 'sources', doc.id);
      const bytes = readFileSync(prefix + (doc.kind === 'design' ? '.xead' : '.xeaf'));
      if (hash(bytes) !== doc.sha256 || bytes.length !== doc.bytes)
        fail('原本のハッシュが一致しません');
      const tree = JSON.parse(readFileSync(prefix + '.json', 'utf8'));
      if (
        !tree ||
        typeof tree !== 'object' ||
        typeof tree.name !== 'string' ||
        !Array.isArray(tree.children)
      )
        fail('原本ツリーが不正です');
    }
  } else if (existsSync(join(directory, 'legacy.json')))
    fail('原本とプロジェクト属性が一致しません');
  return project;
}
function validateSQLite(file: string) {
  const db = new DatabaseSync(sqlitePath(file), { readOnly: true, timeout: 5000 });
  try {
    if (
      db
        .prepare('PRAGMA integrity_check')
        .all()
        .some((row) => row.integrity_check !== 'ok')
    )
      fail('SQLiteが破損しています');
    if (db.prepare('PRAGMA foreign_key_check').all().length) fail('SQLiteの外部キーが不正です');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
/** Shared read-only validation runs before replay/migration and again before preview publication. */
function validateDefinitions(db: DatabaseSync, directory: string) {
  const revisions = validateProjectManagement(db);
  validateBackupLegacyData(db, directory);
  return revisions;
}
function validateJournal(file: string) {
  const db = validateSQLite(file);
  try {
    return validateJournalManagement(db);
  } finally {
    db.close();
  }
}
function inventory(db: DatabaseSync) {
  const { assets } = readAssets(db);
  validateAssets(assets, { count: Infinity, bytes: Infinity }, true);
  return assets.map((asset) => {
    const bytes = Buffer.from(asset.base64, 'base64');
    return { path: asset.path, size: bytes.length, sha256: hash(bytes) };
  });
}
function flush(directory: string, paths: string[]) {
  for (const path of paths) {
    const fd = openSync(sqlitePath(join(directory, path)), 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

/** Caller owns the main writer lock; shared checkpoint adapter also locks/copies the independent journal. */
export function captureProjectBackup(
  directory: string,
  writer: DatabaseSync,
  initial: ApplicationDefinition,
): ProjectBackup {
  directory = dirname(sqlitePath(join(directory, 'data.sqlite3')));
  sqlitePath(join(directory, '.pending-checkpoint-XXXXXX', 'data.sqlite3.numbers'));
  const exportProbe = sqlitePath(join(directory, '.backup-export-XXXXXX', 'workspace.sqlite3'));
  sweepRetainedSQLitePending(directory);
  // mkdtemp/CreateDirectory has a tighter ordinary-path limit than file opens.
  // Use the parent of the validated eventual SQLite filename, including its
  // extension only when that complete target actually requires it.
  const temporary = mkdtempSync(join(dirname(dirname(exportProbe)), '.backup-export-'));
  let cleanupTemporary = true;
  try {
    const checkpoint = join(temporary, 'checkpoint');
    backupCheckpointSync(writer, checkpoint, (db) => {
      validateDefinitions(db, directory);
      validateAppliedSubDbSchemas(db, directory);
    });
    const files = ['project.json', 'definition.json', ...sources(directory)].map((path) => {
      if (!lstatSync(join(directory, path)).isFile()) fail('通常ファイルではありません');
      return entry(path, readFileSync(join(directory, path)));
    });
    files.push(
      entry(
        'initial.json',
        existsSync(join(directory, 'initial.json'))
          ? readFileSync(join(directory, 'initial.json'))
          : Buffer.from(JSON.stringify(initial)),
      ),
    );
    for (const path of ['data.sqlite3', 'data.sqlite3.numbers']) {
      const file = sqlitePath(join(checkpoint, path));
      if (existsSync(file)) files.push(entry(path, readFileSync(file)));
    }
    const included = new Set<string>();
    for (const binding of subDbBindings(writer)) {
      const path = subDbPath(binding);
      const bytes = subDbBytes(directory, binding);
      if (!included.has(path)) {
        files.push(entry(path, bytes));
        included.add(path);
      }
    }
    const workspaceFile = sqlitePath(join(directory, 'data.sqlite3.workspace'));
    if (existsSync(workspaceFile)) {
      const workspace = new DatabaseSync(sqlitePath(workspaceFile), {
        timeout: 5000,
      });
      try {
        workspace.exec('BEGIN IMMEDIATE');
        validateWorkspaceDatabase(workspace);
        const snapshot = sqlitePath(join(temporary, 'workspace.sqlite3'));
        copySQLiteSnapshotSync(workspaceFile, snapshot);
        files.push(entry('data.sqlite3.workspace', readFileSync(snapshot)));
      } finally {
        if (workspace.isTransaction) workspace.exec('ROLLBACK');
        workspace.close();
      }
    }
    const db = openDatabase(join(checkpoint, 'data.sqlite3'));
    try {
      return {
        format: 'xtea-project-backup',
        version: 1,
        createdAt: new Date().toISOString(),
        files,
        assets: inventory(db),
      };
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof SQLiteHelperExitUnconfirmed) {
      cleanupTemporary = false;
      retainSQLitePending(error, temporary);
    }
    throw error;
  } finally {
    if (cleanupTemporary) rmSync(temporary, { recursive: true, force: true });
  }
}

type Stage = {
  directory: string;
  project: Project;
  preview: BackupPreview;
  touched: number;
  owner?: string;
};
/** Private, expiring validation previews. Publication is a single same-volume rename to a fresh UUID, never replacement. */
export class ProjectRestores {
  private readonly stages = new Map<string, Stage>();
  private readonly parent: string;
  constructor(
    private readonly root: string,
    private readonly initialize: (parent: string, id: string) => void,
    private readonly now = () => Date.now(),
  ) {
    sqlitePath(root); // Refuse a bad configured root before even creating the preview parent.
    this.parent = join(root, '.project-restores');
    mkdirSync(this.parent, { recursive: true, mode: 0o700 });
    this.sweep();
  }
  private sweep() {
    for (const [id, stage] of this.stages)
      if (this.now() - stage.touched > 600_000) this.cancel(id, stage.owner);
    for (const name of readdirSync(this.parent)) {
      if (!/^[a-f\d-]{36}$/.test(name)) continue;
      const path = join(this.parent, name);
      if (!this.stages.has(name) && this.now() - lstatSync(path).mtimeMs > 600_000)
        rmSync(path, { recursive: true, force: true });
    }
  }
  preview(bytes: Buffer, owner?: string): BackupPreview {
    sqlitePath(this.root);
    this.sweep();
    if (this.stages.size >= 4)
      throw new StorageError('復元プレビューを完了または取り消してください', 409);
    let bundle: ProjectBackup;
    try {
      bundle = projectBackupSchema.parse(JSON.parse(bytes.toString('utf8')));
    } catch {
      return fail('未対応の形式・バージョンまたは不正なJSONです');
    }
    const paths = new Set<string>();
    // Validate the closed path vocabulary before using any supplied name on disk.
    for (const file of bundle.files) {
      if (!safePath(file.path) || paths.has(file.path))
        fail('安全でないパスまたは重複ファイルです');
      paths.add(file.path);
      const value = Buffer.from(file.base64, 'base64');
      if (
        value.toString('base64') !== file.base64 ||
        value.length !== file.size ||
        hash(value) !== file.sha256
      )
        fail('ファイルのサイズ・ハッシュが一致しません');
    }
    if (required.some((path) => !paths.has(path))) fail('必須ファイルがありません');
    const token = randomUUID(),
      id = randomUUID();
    const container = join(this.parent, token),
      directory = join(container, id);
    // Validate every extracted pathname before any private stage is created.
    for (const file of bundle.files) sqlitePath(join(directory, file.path));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      for (const file of bundle.files) {
        if (file.path.startsWith('sources/') || file.path.startsWith('subdb/'))
          mkdirSync(join(directory, file.path.split('/')[0]!), { recursive: true, mode: 0o700 });
        writeFileSync(sqlitePath(join(directory, file.path)), Buffer.from(file.base64, 'base64'), {
          flag: 'wx',
          mode: 0o600,
        });
      }
      const original = validateMetadata(directory);
      const expected = [
        ...required,
        ...sources(directory),
        ...(paths.has('data.sqlite3.numbers') ? ['data.sqlite3.numbers'] : []),
        ...(paths.has('data.sqlite3.workspace') ? ['data.sqlite3.workspace'] : []),
        ...[...paths].filter((path) => path.startsWith('subdb/')),
      ];
      if (expected.length !== paths.size || expected.some((path) => !paths.has(path)))
        fail('不足または余分な原本ファイルです');
      if (paths.has('data.sqlite3.workspace')) {
        const workspace = validateSQLite(join(directory, 'data.sqlite3.workspace'));
        try {
          validateWorkspaceDatabase(workspace);
        } finally {
          workspace.close();
        }
      }
      const file = sqlitePath(join(directory, 'data.sqlite3'));
      const inspected = validateSQLite(file);
      const migrations: string[] = [];
      let revisions: number;
      let keyMigrationSequence = 0;
      try {
        const version = Number(inspected.prepare('PRAGMA user_version').get()!.user_version);
        if (![0, 1].includes(version)) fail('未対応のSQLite保存形式です: ' + version);
        if (version === 0) migrations.push('SQLite user_version 0 → 1');
        if (!inspected.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_asset_state'").get())
          migrations.push('旧コンテンツ → assets v1（原本保持）');
        revisions = validateDefinitions(inspected, directory);
        const bindings = subDbBindings(inspected);
        const expectedSubDbs = new Set(bindings.map(subDbPath));
        const actualSubDbs = [...paths].filter((path) => path.startsWith('subdb/'));
        if (
          expectedSubDbs.size !== actualSubDbs.length ||
          actualSubDbs.some((path) => !expectedSubDbs.has(path))
        )
          fail('サブDBのファイル一覧が管理情報と一致しません');
        for (const binding of bindings) {
          subDbBytes(directory, binding);
          validateSubDbSQLite(join(directory, subDbPath(binding)));
        }
        validateAppliedSubDbSchemas(inspected, directory);
        if (
          inspected
            .prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_numbering_key_migrations'")
            .get()
        )
          keyMigrationSequence = Number(
            inspected.prepare('SELECT MAX(sequence) AS n FROM xtea_numbering_key_migrations').get()!
              .n ?? 0,
          );
      } finally {
        inspected.close();
      }
      if (
        paths.has('data.sqlite3.numbers') &&
        validateJournal(file + '.numbers').lastLegacyKey > keyMigrationSequence
      )
        migrations.push('採番レコードキー v1 → v2（原本・旧更新版保持）');
      // Preserve the exact input before any replay/migration. Recovery is inert and never reopened as a project.
      mkdirSync(join(directory, 'recovery'), { mode: 0o700 });
      writeFileSync(join(directory, 'recovery', 'original-backup.json'), bytes, {
        flag: 'wx',
        mode: 0o600,
      });
      const db = openDatabase(file);
      try {
        if (Number(db.prepare('PRAGMA user_version').get()!.user_version) === 0)
          db.exec('PRAGMA user_version=1');
        const actual = inventory(db);
        if (
          JSON.stringify([...actual].sort((a, b) => a.path.localeCompare(b.path))) !==
          JSON.stringify([...bundle.assets].sort((a, b) => a.path.localeCompare(b.path)))
        )
          fail('ファイル一覧がDBと一致しません（欠損・重複）');
      } finally {
        db.close();
      }
      const metadata = json(directory, 'project.json') as Record<string, unknown>;
      writeFileSync(join(directory, 'project.json'), JSON.stringify({ ...metadata, id }) + '\n');
      this.initialize(container, id);
      const checked = validateSQLite(file);
      try {
        const after = validateDefinitions(checked, directory);
        validateAppliedSubDbSchemas(checked, directory);
        if (after !== revisions) migrations.push('旧詳細定義 → 現行定義（全履歴・退避保持）');
        revisions = after;
      } finally {
        checked.close();
      }
      const project = projectSchema.parse(json(directory, 'project.json'));
      const preview: BackupPreview = {
        id: token,
        project: { name: original.name, template: original.template },
        files: paths.size,
        assets: bundle.assets.length,
        revisions,
        numbering: paths.has('data.sqlite3.numbers'),
        migrations,
      };
      writeFileSync(
        join(directory, 'recovery', 'restore.json'),
        JSON.stringify({
          format: 'xtea-restore',
          version: 1,
          sourceProject: original.id,
          project: id,
          migrations,
        }) + '\n',
      );
      flush(directory, [...paths, 'recovery/original-backup.json', 'recovery/restore.json']);
      this.stages.set(token, { directory, project, preview, touched: this.now(), owner });
      return preview;
    } catch (error) {
      rmSync(container, { recursive: true, force: true });
      if (error instanceof StorageError) throw error;
      return fail(
        '検証・移行に失敗しました: ' + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  confirm(id: string, owner?: string) {
    sqlitePath(this.root);
    this.sweep();
    const stage = this.stages.get(id);
    if (!stage || stage.owner !== owner)
      throw new StorageError('復元プレビューが見つからないか期限切れです', 404);
    try {
      const destination = join(this.root, stage.project.id);
      if (existsSync(destination)) throw new StorageError('復元先が既に存在します', 409);
      renameSync(stage.directory, destination);
      return stage.project;
    } finally {
      this.cancel(id, owner);
    }
  }
  cancel(id: string, owner?: string) {
    const stage = this.stages.get(id);
    if (!stage || stage.owner !== owner)
      throw new StorageError('復元プレビューが見つかりません', 404);
    this.stages.delete(id);
    rmSync(join(this.parent, id), { recursive: true, force: true });
    return { cancelled: true as const };
  }
  revokeOwner(owner: string) {
    for (const [id, stage] of this.stages) if (stage.owner === owner) this.cancel(id, owner);
  }
}
