import type { AppFieldState, AppRecord } from '@xtea/model';

/** Only the six XFUtility colors are accepted by the rule adapter. Match Java's darker orange. */
export function fieldColor(color?: string) {
  return color === 'orange' ? '#b28c00' : color === 'green' ? '#00b200' : (color ?? 'black');
}

export function FieldPresentation({ record, source }: { record: AppRecord; source: string }) {
  const state: AppFieldState | undefined = record.fieldStates?.[source];
  return <FieldStateMessages state={state} />;
}

export function FieldStateMessages({
  state,
}: {
  state?: Pick<AppFieldState, 'error' | 'warning'> & { invalid?: boolean };
}) {
  if (!state) return null;
  return (
    <>
      {state.warning && (
        <small className="field-warning" role="status">
          {state.warning}
        </small>
      )}
      {(state.error || state.invalid) && (
        <small className="field-error" role="alert">
          {state.error || '入力を確認してください。'}
        </small>
      )}
    </>
  );
}
