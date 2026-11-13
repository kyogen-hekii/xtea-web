import { useEffect, useId, useRef, useState } from 'react';
import { HostChooser, type HostChooserRequest } from './HostChooser';
import './ExecutionInputDialog.css';
import { Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { acceptsRuntimeKey } from './runtime-controls';
import type { ScriptDialog, ScriptParameters } from '@xtea/model';

type Input = Extract<ScriptDialog, { kind: 'input' | 'option' }>;

/** InputDialog areas retain their own field order, independent of addField order. */
export function ExecutionInputDialog({
  dialog,
  values,
  busy,
  error,
  inputItems,
  onChange,
  onReply,
  onPrompt,
  onChooseHost,
}: {
  dialog: Input;
  values: ScriptParameters;
  busy: boolean;
  error: string;
  inputItems: Record<string, number>;
  onChange: (key: string, value: unknown, itemIndex?: number) => void;
  onReply: () => void;
  onPrompt: (key: string) => void;
  onChooseHost?: (key: string) => HostChooserRequest;
}) {
  const id = useId();
  const [choosing, setChoosing] = useState<string>();
  const chooserButton = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!choosing) chooserButton.current?.focus();
  }, [choosing]);
  return (
    <form
      className="input-dialog-form"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (
          !busy &&
          !choosing &&
          acceptsRuntimeKey(event) &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.shiftKey
        )
          onReply();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !choosing) onReply();
      }}
    >
      {error && <Notice id={id + '-error'}>{error}</Notice>}
      {[0, 1].map((area) => {
        const fields = dialog.fields.filter((field) => field.area === area);
        return (
          fields.length > 0 && (
            <div key={area} className="input-dialog-area" data-input-area={area}>
              {fields.map((field) => {
                const value = Object.hasOwn(values, field.key) ? values[field.key] : field.value;
                const controlId = id + '-' + field.key;
                const invalid = !!error && error.includes(field.caption);
                const props = {
                  id: controlId,
                  disabled: busy || !!choosing || !field.editable,
                  'aria-invalid': invalid,
                  'aria-describedby':
                    [
                      invalid ? id + '-error' : '',
                      field.comment || field.promptDiagnostic ? controlId + '-comment' : '',
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined,
                };
                return (
                  <div className="input-dialog-field" key={field.key}>
                    <label htmlFor={controlId}>{field.caption}</label>
                    {field.type === 'CHECKBOX' ? (
                      <input
                        {...props}
                        type="checkbox"
                        checked={value === true}
                        onChange={(event) => onChange(field.key, event.target.checked)}
                      />
                    ) : field.type === 'LISTBOX' ? (
                      <select
                        {...props}
                        value={
                          inputItems[field.key] ??
                          field.itemIndex ??
                          field.items.findIndex(
                            (item) => JSON.stringify(item.value) === JSON.stringify(value),
                          )
                        }
                        onChange={(event) =>
                          onChange(
                            field.key,
                            field.items[Number(event.target.value)]?.value,
                            Number(event.target.value),
                          )
                        }
                      >
                        {!field.items.length && <option value={-1} />}
                        {field.items.map((item, index) => (
                          <option key={index} value={index}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'TEXTAREA' ? (
                      <textarea
                        {...props}
                        rows={3}
                        value={String(value ?? '')}
                        maxLength={field.size}
                        onChange={(event) => onChange(field.key, event.target.value)}
                      />
                    ) : (
                      <input
                        {...props}
                        type={
                          field.type === 'DATE'
                            ? 'date'
                            : field.type === 'PASSWORD'
                              ? 'password'
                              : 'text'
                        }
                        inputMode={field.type === 'NUMERIC' ? 'decimal' : undefined}
                        value={String(value ?? '')}
                        maxLength={
                          field.type === 'DATE'
                            ? undefined
                            : field.type === 'NUMERIC'
                              ? field.size + 3
                              : field.size
                        }
                        style={{
                          width: Math.min(
                            800,
                            Math.max(80, field.size * (field.type === 'KANJI' ? 16 : 9) + 20),
                          ),
                        }}
                        onChange={(event) => onChange(field.key, event.target.value)}
                      />
                    )}
                    {field.chooser && onChooseHost && (
                      <button
                        type="button"
                        className="button secondary small"
                        aria-label={field.caption + 'のホストパスを選択'}
                        disabled={busy || !!choosing || !field.editable}
                        onClick={(event) => {
                          chooserButton.current = event.currentTarget;
                          setChoosing(field.key);
                        }}
                      >
                        ホストから選択
                      </button>
                    )}
                    {field.chooser && choosing === field.key && onChooseHost && (
                      <HostChooser
                        key={field.key}
                        {...field.chooser}
                        size={field.size}
                        request={onChooseHost(field.key)}
                        onSelect={(path) => {
                          onChange(field.key, path);
                          setChoosing(undefined);
                        }}
                        onCancel={() => setChoosing(undefined)}
                      />
                    )}
                    {field.prompt && (
                      <button
                        type="button"
                        className="button secondary small"
                        aria-label={field.caption + 'を検索して選択'}
                        disabled={busy || !!choosing || !field.editable || !!field.promptDiagnostic}
                        title={field.promptDiagnostic}
                        onClick={() => onPrompt(field.key)}
                      >
                        検索して選択
                      </button>
                    )}
                    {(field.comment || field.promptDiagnostic) && (
                      <small
                        id={controlId + '-comment'}
                        className={field.promptDiagnostic ? 'field-error' : 'muted'}
                      >
                        {field.promptDiagnostic || field.comment}
                      </small>
                    )}
                  </div>
                );
              })}
            </div>
          )
        );
      })}
      <div
        className="input-dialog-message"
        style={{ height: dialog.messageHeight ?? 55 }}
        tabIndex={0}
      >
        <ExecutionMessage dialog={dialog} fallback="inline" />
      </div>
      <button className="button primary" disabled={busy || !!choosing} type="submit">
        {busy ? '処理しています…' : '確定'}
      </button>
    </form>
  );
}

export function inputDialogWidth(dialog: Input): number {
  return Math.max(
    300,
    dialog.width ?? 300,
    ...dialog.fields.map((field) => {
      const control =
        field.type === 'TEXTAREA'
          ? 800
          : Math.min(800, Math.max(80, field.size * (field.type === 'KANJI' ? 16 : 9) + 20));
      return control + 190 + (field.prompt ? 26 : 0);
    }),
  );
}
