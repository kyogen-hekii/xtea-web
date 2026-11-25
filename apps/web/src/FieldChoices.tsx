import { useCallback, useEffect, useMemo, useState, type SelectHTMLAttributes } from 'react';
import type { FieldChoices, FieldChoiceMap, RecordValues, PromptListMap } from '@xtea/model';
import { useApi, errorMessage, readResponse } from './api';

export function useFieldChoices(
  id: string,
  functionId: string,
  refresh = 0,
  enabled = true,
  parameters?: RecordValues,
) {
  const api = useApi();
  const parameterKey = parameters === undefined ? '' : JSON.stringify(parameters);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  // Re-enabling a request is a new generation even if its parameters match.
  // Consumers must be able to stay locked before the effect clears old choices.
  const request = useMemo(
    () => ({}),
    [id, functionId, refresh, enabled, parameterKey, api, attempt],
  );
  const [completedRequest, setCompletedRequest] = useState<object>();
  const [value, setValue] = useState<{
    revision: number;
    header: FieldChoiceMap;
    details: Record<string, FieldChoiceMap>;
    filterMetadata?: {
      filterDefaults?: RecordValues;
      fieldChoices?: FieldChoiceMap;
      filterPromptLists?: PromptListMap;
      diagnostic?: string;
    };
  }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setValue(undefined);
    setError('');
    void api.api.projects[':id'].execute[':functionId']['field-options']
      .$get({
        param: { id, functionId },
        query: parameterKey ? { parameters: parameterKey } : {},
      })
      .then(readResponse)
      .then((result) => {
        if ('revision' in result && live) setValue(result);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      })
      .finally(() => {
        if (live) setCompletedRequest(request);
      });
    return () => {
      live = false;
    };
  }, [id, functionId, refresh, enabled, parameterKey, api, request]);
  return { value, error, pending: enabled && completedRequest !== request, retry };
}

/** Encode option indices so a legitimate empty-string code stays distinct from DB NULL. */
export function ChoiceSelect({
  choices,
  value,
  itemIndex,
  onItemChange,
  onChange,
  emptyLabel = '選択してください',
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'children'> & {
  choices: FieldChoices;
  value: string | null | undefined;
  itemIndex?: number;
  onItemChange?: (index: number) => void;
  onChange: (value: string | null) => void;
  emptyLabel?: string;
}) {
  const index =
    itemIndex !== undefined && (itemIndex === -1 || choices.items[itemIndex]?.value === value)
      ? itemIndex
      : choices.items.findIndex((item) => item.value === value);
  const unknown = value != null && value !== '' && index < 0;
  return (
    <select
      {...props}
      value={index >= 0 ? 'v:' + index : unknown ? 'unknown' : ''}
      onChange={(event) => {
        const token = /^v:(\d+)$/.exec(event.target.value)?.[1];
        const index = token === undefined ? -1 : Number(token);
        onChange(index === -1 ? null : choices.items[index]!.value);
        onItemChange?.(index);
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
