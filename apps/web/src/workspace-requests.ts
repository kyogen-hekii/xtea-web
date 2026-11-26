export type CheckpointConflict = { checkpointId: string; message: string };
export type CheckpointRetry = { checkpointId: string; retryId: string };

export function checkpointConflict(value: unknown): CheckpointConflict | undefined {
  if (!value || typeof value !== 'object') return;
  const { checkpointId, message, error } = value as Record<string, unknown>;
  const text = typeof message === 'string' ? message : error;
  if (
    typeof checkpointId === 'string' &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(checkpointId) &&
    typeof text === 'string'
  )
    return { checkpointId, message: text };
}

/** A new ID is for a deliberate request to resume a checkpoint, not the original
 * delivery. Keep this pair if the retry's response is lost. The host decides if
 * the exact operation and checkpoint may resume. */
export function checkpointRetry(conflict: CheckpointConflict): CheckpointRetry {
  return { checkpointId: conflict.checkpointId, retryId: crypto.randomUUID() };
}

export function workspaceAttemptHeaders(
  kind: 'Aggregate' | 'Record' | 'List',
  attempt: string,
  retry?: CheckpointRetry,
): Record<string, string> {
  const prefix = `X-Xtea-${kind}`;
  return {
    [`${prefix}-${kind === 'List' ? 'Operation' : 'Attempt'}`]: attempt,
    ...(retry && {
      [`${prefix}-Checkpoint`]: retry.checkpointId,
      [`${prefix}-Retry`]: retry.retryId,
    }),
  };
}

export function aggregateFrameHeaders(frameId?: string): Record<string, string> {
  return frameId ? { 'X-Xtea-Aggregate-Owner': frameId } : {};
}
