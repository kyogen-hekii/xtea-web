import type { DatabaseSync } from 'node:sqlite';
import { beginNumberingPreview } from './numbering-journal';

/** Shared by every VM borrowing this connection, including synchronous guest
 * getters evaluated while an async frame is reconciling failed work. */
const previews = new WeakMap<DatabaseSync, number>();

export function isTransactionCheckpointProhibited(db: DatabaseSync) {
  return previews.has(db);
}

export function assertTransactionCheckpointAllowed(db: DatabaseSync) {
  if (isTransactionCheckpointProhibited(db))
    throw new Error('入力確認中・失敗回復中は共有取引を確定できません。取消もできません。');
}

/** Checkpoints cannot originate in synchronous host serialization, even when
 * a normal turn permits other getter side effects. This also encloses fatal
 * recovery/map export in record/header frames, not just aggregate retry. */
export function beginCheckpointProhibition(db: DatabaseSync) {
  previews.set(db, (previews.get(db) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const depth = previews.get(db)! - 1;
    if (depth) previews.set(db, depth);
    else previews.delete(db);
  };
}

/** Speculative rule/recovery work owns both dry numbering and checkpoint
 * prohibition. The disposer must enclose serialization as well as rule execution. */
export function beginTransactionPreview(
  db: DatabaseSync,
  numbering: 'mirror' | 'reversible' = 'mirror',
) {
  const endNumbering = beginNumberingPreview(db, numbering);
  const endCheckpoints = beginCheckpointProhibition(db);
  let active = true;
  return (restore?: boolean) => {
    if (!active) return;
    active = false;
    try {
      endNumbering(restore);
    } finally {
      endCheckpoints();
    }
  };
}
