import { z } from 'zod';
import { primaryKey, unpadChar, type ModelTable } from '@xtea/model';

// The SQLite journal envelope remains v1. Only the target's key encoding changes:
// absent keyVersion is the original producer; v2 never accepts Unicode trimming.
const targetSchema = z
  .object({
    physical: z.string().min(1),
    document: z.string().min(1),
    table: z.string().min(1),
    key: z.string().min(1),
    recordKey: z.string(),
    keyVersion: z.literal(2).optional(),
  })
  .strict();
const integer = z
  .string()
  .regex(/^-?\d+$/)
  .refine((value) => Number(value) >= -2147483648 && Number(value) <= 2147483647);
const stateSchema = z
  .object({
    NRCURRENT: integer,
    NRNUMDIGIT: integer.refine((value) => Number(value) >= 0 && Number(value) <= 1000),
    TXPREFIX: z.string(),
    FGWITHCD: z.string(),
    UPDCOUNTER: integer,
  })
  .strict();
export type NumberState = z.infer<typeof stateSchema>;
export type NumberTarget = z.infer<typeof targetSchema>;

export function parseNumberEvent(row: Record<string, unknown>) {
  const sequence = z.number().int().positive().parse(row.sequence);
  const id = z.uuid().parse(row.id);
  const occurredAt = z.iso.datetime().parse(row.occurred_at);
  const target = targetSchema.parse(JSON.parse(z.string().parse(row.target)));
  // Structural validation before metadata is opened. Metadata below narrows this
  // to the ONE applicable encoding, rather than treating arbitrary aliases as v1.
  const keys = [target.key, unpadChar(target.key)];
  if (target.keyVersion === undefined) keys.push(target.key.trimEnd());
  if (!keys.some((key) => target.recordKey === JSON.stringify([key])))
    throw new Error('採番journalのレコードキーが不正です');
  const before = stateSchema.parse(JSON.parse(z.string().parse(row.before_state)));
  const after = stateSchema.parse(JSON.parse(z.string().parse(row.after_state)));
  if (
    ['NRNUMDIGIT', 'TXPREFIX', 'FGWITHCD'].some(
      (key) => before[key as keyof NumberState] !== after[key as keyof NumberState],
    ) ||
    Number(after.UPDCOUNTER) !== ((Number(before.UPDCOUNTER) + 1) | 0)
  )
    throw new Error('採番journalの状態遷移が不正です');
  return { sequence, id, occurredAt, target, before, after };
}
export type NumberEvent = ReturnType<typeof parseNumberEvent>;

export function canonicalNumberTarget(target: NumberTarget, table: ModelTable): NumberTarget {
  const field = table.fields.find((field) => field.id === 'IDNUMBER' && !field.virtual);
  if (table.id !== target.table || primaryKey(table).join(',') !== 'IDNUMBER' || !field)
    throw new Error('採番journalと主キー定義が一致しません');
  const canonical = JSON.stringify([field.type === 'CHAR' ? unpadChar(target.key) : target.key]);
  const legacy = JSON.stringify([field.type === 'CHAR' ? target.key.trimEnd() : target.key]);
  if (
    target.recordKey !== canonical &&
    (target.keyVersion !== undefined || target.recordKey !== legacy)
  )
    throw new Error('採番journalのレコードキーと定義が一致しません');
  return { ...target, recordKey: canonical, keyVersion: 2 };
}

// Append-only provenance for the v1 -> v2 MAIN-DB key repair. Journal events and
// their original targets are never rewritten. Only concurrency metadata changes;
// business values/number positions and audit rows are not migration inputs to edit.
export const numberKeyMigrationDDL = `CREATE TABLE xtea_numbering_key_migrations (journal TEXT NOT NULL, sequence INTEGER NOT NULL, version INTEGER NOT NULL CHECK(version=2), original_versions TEXT NOT NULL, PRIMARY KEY(journal,sequence)) STRICT;`;
