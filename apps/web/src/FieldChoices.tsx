import { useEffect, useState, type SelectHTMLAttributes } from 'react';
import type { FieldChoices, FieldChoiceMap } from '@xtea/model';
import { api, errorMessage, readResponse } from './api';

export function useFieldChoices(id: string, functionId: string, refresh = 0, enabled = true) {
  const [value, setValue] = useState<{
    revision: number;
    header: FieldChoiceMap;
    details: Record<string, FieldChoiceMap>;
  }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setValue(undefined);
    setError('');
    void api.api.projects[':id'].execute[':functionId']['field-options']
      .$get({ param: { id, functionId } })
      .then(readResponse)
      .then((result) => {
        if (live) setValue(result);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, functionId, refresh, enabled]);
  return { value, error };
}

/** Encode option indices so a legitimate empty-string code stays distinct from DB NULL. */
export function ChoiceSelect({
  choices,
  value,
  onChange,
  emptyLabel = '選択してください',
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'children'> & {
  choices: FieldChoices;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  emptyLabel?: string;
}) {
  const index = choices.items.findIndex((item) => item.value === value);
  const unknown = value != null && value !== '' && index < 0;
  return (
    <select
      {...props}
      value={index >= 0 ? 'v:' + index : unknown ? 'unknown' : ''}
      onChange={(event) => {
        const index = /^v:(\d+)$/.exec(event.target.value)?.[1];
        onChange(index === undefined ? null : choices.items[Number(index)]!.value);
      }}
    >
      <option value="">{emptyLabel}</option>
      {unknown && (
        <option value="unknown" disabled>
          {value}（未登録）
        </option>
      )}
      {choices.items.map((item, index) => (
        <option key={index} value={'v:' + index}>
          {item.label || '（空文字）'}
        </option>
      ))}
    </select>
  );
}
