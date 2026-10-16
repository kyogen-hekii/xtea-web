import {
  fieldChoiceLabel,
  formatEditDate,
  recordDisplayPresentation,
  type ModelField,
  type FieldChoices,
  type AppFieldState,
  type AppRecord,
} from '@xtea/model';

/** Read-only civil DATE display uses system EditCodes; editable native date inputs keep ISO. */
export function FieldDisplay({
  field,
  value,
  choices,
  dateFormat,
}: {
  field?: ModelField;
  value: string | null;
  choices?: FieldChoices;
  dateFormat?: string;
}) {
  const external = fieldChoiceLabel(choices, value);
  if (choices || !field) return <>{external ?? '—'}</>;
  if (field.type !== 'DATE') {
    const display = recordDisplayPresentation(field, value);
    return (
      <>
        {display.text || '—'}
        {display.error && <small role="alert">{display.error}</small>}
      </>
    );
  }
  try {
    return (
      <>
        {formatEditDate(value ?? '', dateFormat ?? '', {
          offsetMinutes: 0,
          now: () => {
            throw new Error('Civil field display must not read the clock.');
          },
        }) || '—'}
      </>
    );
  } catch (error) {
    return (
      <>
        {value ?? '—'}
        <small role="alert">{String(error)}</small>
      </>
    );
  }
}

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
