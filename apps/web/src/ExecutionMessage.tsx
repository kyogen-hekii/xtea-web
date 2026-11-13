import type { ExecutionMessagePresentation } from '@xtea/model';
import { Notice } from './components';

export function ExecutionLog({
  lines,
  errorIndices,
  diagnostics,
}: {
  lines: string[];
  errorIndices?: number[];
  diagnostics?: string[];
}) {
  // Only classified entries count as already presented. An ordinary identical
  // string must neither inherit severity nor hide an evicted exception.
  const presented = new Set((errorIndices ?? []).map((index) => lines[index]));
  return (
    <>
      {(diagnostics ?? [])
        .filter((message) => !presented.has(message))
        .map((message, index) => (
          <ExecutionMessage
            key={'diagnostic-' + index}
            dialog={{ message, messageSeverity: 'error' }}
          />
        ))}
      {lines.map((message, index) => (
        <ExecutionMessage
          key={index}
          dialog={{ message, messageSeverity: errorIndices?.includes(index) ? 'error' : undefined }}
        />
      ))}
    </>
  );
}

/** One rendering rule for every retained caller and completed execution log.
 * Error severity comes from the host's native catch, never RETURN_CODE/text. */
export function ExecutionMessage({
  dialog,
  fallback = 'plain',
}: {
  dialog: ExecutionMessagePresentation & { message: string };
  fallback?: 'plain' | 'inline' | 'status' | 'success' | 'error';
}) {
  if (!dialog.message) return null;
  if (dialog.messageSeverity === 'error' || fallback === 'error')
    return <Notice>{dialog.message}</Notice>;
  if (fallback === 'inline') return <>{dialog.message}</>;
  return (
    <p
      role={fallback === 'plain' ? undefined : 'status'}
      className={fallback === 'success' ? 'success-notice' : undefined}
      style={{ whiteSpace: 'pre-line' }}
    >
      {dialog.message}
    </p>
  );
}
