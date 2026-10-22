import { useId, useState } from 'react';
import { promptListSuggestions, type PromptList } from '@xtea/model';
import { ChoiceSelect } from './FieldChoices';
import { acceptsRuntimeKey } from './runtime-controls';

export function PromptListFilter({
  list,
  value,
  caption,
  disabled,
  onChange,
}: {
  list: PromptList;
  value: string | null | undefined;
  caption: string;
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  const popupId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [added, setAdded] = useState<string[]>([]);
  const text = value ?? (list.mode === 'required' ? (list.items[0]?.value ?? '') : '');
  if (list.mode === 'boolean')
    return (
      <ChoiceSelect
        choices={{ kind: 'boolean', items: list.items }}
        value={value ?? null}
        aria-label={'検索条件 ' + caption}
        disabled={disabled}
        emptyLabel="指定なし"
        onChange={onChange}
      />
    );
  if (list.mode !== 'assist') {
    const index = list.items.findIndex((item) => item.value === text);
    const optional = list.mode === 'optional';
    const unknown = text !== '' && index < 0;
    return (
      <select
        aria-label={'検索条件 ' + caption}
        disabled={disabled || (!list.items.length && !optional)}
        value={optional && text === '' ? '' : index >= 0 ? String(index) : 'unknown'}
        onChange={(event) =>
          onChange(event.target.value === '' ? '' : list.items[Number(event.target.value)]!.value)
        }
      >
        {optional && <option value="">指定なし</option>}
        {unknown && (
          <option value="unknown" disabled>
            {text}（未登録）
          </option>
        )}
        {!optional && !list.items.length && <option value="unknown">候補がありません</option>}
        {list.items.map((item, index) => (
          <option key={index} value={String(index)}>
            {item.label || '（空文字）'}
          </option>
        ))}
      </select>
    );
  }
  const items = [
    ...list.items,
    ...added
      .filter((value) => !list.items.some((item) => item.value === value))
      .map((value) => ({ value, label: value })),
  ];
  if (added.length) items.sort((a, b) => (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  const suggestions = promptListSuggestions(items, text);
  const showing = open && suggestions.length > 0;
  const accept = (value: string) => {
    onChange(value);
    setOpen(false);
    setActive(-1);
  };
  return (
    <span className="prompt-list-assist">
      <input
        role="combobox"
        aria-label={'検索条件 ' + caption}
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={popupId}
        aria-activedescendant={showing && active >= 0 ? popupId + '-' + active : undefined}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onBlur={() => {
          setOpen(false);
          setActive(-1);
        }}
        onKeyDown={(event) => {
          if (
            disabled ||
            event.defaultPrevented ||
            !acceptsRuntimeKey(event) ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
            setActive((current) =>
              suggestions.length
                ? (current + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) %
                  suggestions.length
                : -1,
            );
          } else if (event.key === 'ArrowRight' && suggestions[0]) {
            event.preventDefault();
            accept(suggestions[0].value);
          } else if (event.key === 'Escape') {
            if (showing) {
              event.preventDefault();
              event.stopPropagation();
            }
            setOpen(false);
            setActive(-1);
          } else if (event.key === 'Enter') {
            if (showing && active >= 0 && suggestions[active]) {
              event.preventDefault();
              event.stopPropagation();
              accept(suggestions[active].value);
            } else {
              if (text && !items.some((item) => item.value === text))
                setAdded((items) => [...items, text]);
              setOpen(false);
              setActive(-1);
            }
          }
        }}
      />
      {showing && (
        <span id={popupId} role="listbox" aria-label={caption + 'の入力候補'}>
          {suggestions.map((item, index) => (
            <span
              key={index}
              id={popupId + '-' + index}
              role="option"
              aria-selected={active === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => accept(item.value)}
            >
              {item.label}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
