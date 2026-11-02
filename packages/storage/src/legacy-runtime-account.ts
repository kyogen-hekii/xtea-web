import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { projectUserSchema, type ModelDocument, type ProjectUserInput } from '@xtea/model';
import { controlKeyEquals, physicalTable, quoteIdentifier } from './application-store';
import { StorageError } from './errors';

/** Host authentication adapter ONLY. No runtime route may serialize this shape. */
export type LegacyRuntimeAccount = {
  profile: ProjectUserInput;
  digest: string;
  format?: string;
  source: string;
  tag: string;
};
const trim = (value: unknown) =>
  // eslint-disable-next-line no-control-regex -- Java String.trim removes exactly U+0000–U+0020.
  typeof value === 'string' ? value.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '') : undefined;
function instant(value: unknown, nullable = false): string | null | undefined {
  if (value === null && nullable) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text && nullable) return null;
  // Web validity is explicitly UTC (the same owner-managed account contract).
  const canonical = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text + 'T00:00:00.000Z' : text;
  try {
    return new Date(canonical).toISOString() === canonical ? canonical : undefined;
  } catch {
    return undefined;
  }
}
export function legacyRuntimeAccount(
  db: DatabaseSync,
  document: ModelDocument,
  id: string,
): LegacyRuntimeAccount | undefined {
  const tableId = document.attributes.UserTable;
  if (!tableId) return undefined;
  const tables = document.tables.filter((table) => table.id === tableId);
  const table = tables[0];
  const fields = [
    'IDUSER',
    'TXPASSWORD',
    'DTVALID',
    'DTEXPIRE',
    'TXNAME',
    'NREMPLOYEE',
    'TXEMAIL',
    'TXMENUS',
  ];
  if (
    tables.length !== 1 ||
    !table ||
    table.attributes.DB ||
    fields.some(
      (id) => table.fields.filter((field) => field.id === id && !field.virtual).length !== 1,
    )
  )
    throw new StorageError('旧利用者の定義を確認し、必要なら所有者が再設定してください。', 409);
  const name = physicalTable(db, document.id, table.id);
  const physical = quoteIdentifier(name);
  const relation = db
    .prepare('PRAGMA main.table_list')
    .all()
    .find((row) => String(row.name).toLowerCase() === name.toLowerCase() && row.schema === 'main');
  if (relation?.type !== 'table')
    throw new StorageError(
      '旧利用者の認証元が通常テーブルではありません。所有者が接続先を確認してください。',
      409,
    );
  // This trusted adapter runs before the runtime SQL policy and exposes profile
  // values to identity/session APIs. A generated profile column could therefore
  // copy a digest even when generic reads protect every generated column.
  const columns = db.prepare(`PRAGMA main.table_xinfo(${physical})`).all();
  if (
    fields.some(
      (id) => !columns.some((column) => column.name === id && Number(column.hidden) === 0),
    )
  )
    throw new StorageError(
      '旧利用者の認証・属性に生成列または不明な列があります。所有者が通常の保存列を確認してください。',
      409,
    );
  const rows = db
    .prepare(
      `SELECT ${fields.map(quoteIdentifier).join(',')} FROM ${physical} WHERE ${controlKeyEquals(table, 'IDUSER')} LIMIT 2`,
    )
    .all(id);
  if (!rows.length) return undefined;
  if (rows.length !== 1) throw new StorageError('旧利用者の登録が重複しています。', 409);
  const row = rows[0]!;
  const profile = projectUserSchema.safeParse({
    id: trim(row.IDUSER),
    name: trim(row.TXNAME),
    employeeNumber:
      typeof row.NREMPLOYEE === 'number' ? String(row.NREMPLOYEE) : trim(row.NREMPLOYEE),
    email: trim(row.TXEMAIL),
    validFrom: instant(row.DTVALID),
    validUntil: instant(row.DTEXPIRE, true),
    enabled: true,
    menuGrant: trim(row.TXMENUS),
  });
  if (!profile.success || profile.data.id !== id || typeof row.TXPASSWORD !== 'string')
    throw new StorageError('旧利用者の属性・有効期間・メニュー権限を確認してください。', 409);
  const source = JSON.stringify([document.id, table.id]);
  return {
    profile: profile.data,
    digest: trim(row.TXPASSWORD)!,
    format: document.attributes.HashFormat,
    source,
    tag: createHash('sha256')
      .update(JSON.stringify([source, document.attributes.HashFormat, row]))
      .digest('hex'),
  };
}
export function legacyRuntimeAccountIds(db: DatabaseSync, document: ModelDocument): string[] {
  const id = document.attributes.UserTable;
  if (!id) return [];
  const table = document.tables.find((table) => table.id === id);
  if (!table || table.attributes.DB)
    throw new StorageError('旧利用者の定義を確認してください。', 409);
  const rows = db
    .prepare(`SELECT IDUSER FROM ${quoteIdentifier(physicalTable(db, document.id, id))} LIMIT 1001`)
    .all();
  if (rows.length > 1000) throw new StorageError('旧利用者一覧の上限を超えました。', 409);
  return rows.map((row) => trim(row.IDUSER) ?? '');
}
