import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { runtimeLayoutSchema, type RuntimeDefinition, type RuntimeLayout } from '@xtea/model';
import { StorageError } from './errors';
import { transaction } from './sqlite';
import { ensureHistory, runtimeList } from './runtime';

export function defaultLayout(definition: RuntimeDefinition): RuntimeLayout {
  return {
    revision: 0,
    sourceHash: definition.sourceHash,
    title: definition.title,
    columns: definition.columns,
    sort: definition.sort,
  };
}
export function validateLayout(definition: RuntimeDefinition, input: RuntimeLayout): RuntimeLayout {
  const parsed = runtimeLayoutSchema.safeParse(input);
  if (!parsed.success) throw new StorageError('画面名・見出し・並び順を確認してください。', 422);
  const layout = parsed.data;
  if (layout.sourceHash !== definition.sourceHash)
    throw new StorageError('元の定義が変わっています。最新の画面設定を読み直してください。', 409);
  const sources = new Set(definition.columns.map((column) => column.source));
  if (
    layout.columns.length !== sources.size ||
    new Set(layout.columns.map((column) => column.source)).size !== sources.size ||
    layout.columns.some((column) => !sources.has(column.source)) ||
    !sources.has(layout.sort.source)
  )
    throw new StorageError('表示項目が元の定義と一致しません。', 422);
  if (!layout.columns.some((column) => column.visible))
    throw new StorageError('表示する項目を1つ以上選んでください。', 422);
  return layout;
}
export function loadLayout(db: DatabaseSync, definition: RuntimeDefinition): RuntimeLayout {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'xtea_runtime_layout'")
      .get()
  )
    return defaultLayout(definition);
  const row = db
    .prepare('SELECT json FROM xtea_runtime_layout WHERE id = ?')
    .get(definition.listId);
  return row
    ? validateLayout(definition, JSON.parse(String(row.json)) as RuntimeLayout)
    : defaultLayout(definition);
}
export function applyLayout(
  definition: RuntimeDefinition,
  layout: RuntimeLayout,
): RuntimeDefinition {
  return {
    ...definition,
    title: layout.title,
    columns: layout.columns,
    sort: layout.sort,
    layoutRevision: layout.revision,
  };
}
export function saveLayout(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  input: RuntimeLayout,
): RuntimeLayout {
  const layout = validateLayout(definition, input);
  return transaction(db, () => {
    const current = loadLayout(db, definition);
    if (current.revision !== layout.revision)
      throw new StorageError(
        '別の画面で設定が変更されています。入力内容を控え、最新の設定を読み直してください。',
        409,
      );
    if (current.revision >= 2147483647)
      throw new StorageError('設定の更新回数が上限に達しています。', 422);
    const saved = { ...layout, revision: current.revision + 1 };
    db.exec(
      'CREATE TABLE IF NOT EXISTS xtea_runtime_layout (id TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL) STRICT',
    );
    db.prepare(
      'INSERT INTO xtea_runtime_layout VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json',
    ).run(definition.listId, JSON.stringify(saved));
    ensureHistory(db);
    db.prepare('INSERT INTO xtea_runtime_activity VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      randomUUID(),
      'design',
      definition.listId,
      saved.title,
      new Date().toISOString(),
      JSON.stringify(current),
      JSON.stringify(saved),
    );
    return saved;
  });
}
export function previewLayout(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  input: RuntimeLayout,
) {
  const applied = applyLayout(definition, validateLayout(definition, input));
  const result = runtimeList(db, applied);
  return { definition: applied, records: result.records.slice(0, 5), total: result.total };
}
