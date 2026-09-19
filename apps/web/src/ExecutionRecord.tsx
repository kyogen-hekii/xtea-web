import type { ModelDocument, RecordDialog, RecordValues, ScriptParameters } from '@xtea/model';
import { sourceField } from '@xtea/model';
import { Modal, Notice } from './components';
import { ChoiceSelect } from './FieldChoices';

export function ExecutionRecord({
  dialog,
  document,
  values,
  busy,
  error,
  onChange,
  onAction,
  onClose,
}: {
  dialog: RecordDialog;
  document: ModelDocument;
  values: ScriptParameters;
  busy: boolean;
  error: string;
  onChange: (values: RecordValues) => void;
  onAction: (action: RecordDialog['actions'][number]) => void;
  onClose: () => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const draft = values as RecordValues;
  const captions = {
    edit: '編集する',
    copy: '複写する',
    delete: '削除',
    check: '入力を確認',
    save: '保存する',
  };
  return (
    <Modal title={dialog.title} onClose={onClose} busy={busy}>
      {dialog.message &&
        (dialog.messageKind === 'success' ? (
          <p className="success-notice" role="status">
            {dialog.message}
          </p>
        ) : (
          <Notice>{dialog.message}</Notice>
        ))}
      {error && <Notice>{error}</Notice>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (dialog.actions.includes('save')) onAction('save');
        }}
      >
        <fieldset className="form-fields" disabled={busy}>
          {fn.fields
            .filter((item) => item.visible)
            .map((item) => {
              const resolved = sourceField(document, table, item.source);
              if (!resolved)
                return <Notice key={item.source}>項目がありません: {item.source}</Notice>;
              const field = resolved.field,
                control = dialog.controls[item.source];
              const value = Object.hasOwn(draft, item.source)
                ? draft[item.source]
                : dialog.values[item.source];
              const change = (value: string | null) => onChange({ ...draft, [item.source]: value });
              const props = {
                'aria-label': item.caption || field.name,
                disabled: !control?.editable || !control.enabled,
                'aria-invalid': !!control?.error,
                style: { color: control?.color },
              };
              return (
                <label key={item.source}>
                  {item.caption || field.name}
                  {dialog.choices[item.source] ? (
                    <ChoiceSelect
                      {...props}
                      choices={dialog.choices[item.source]!}
                      value={value}
                      onChange={change}
                    />
                  ) : ['CLOB', 'LONGVARCHAR', 'LONG VARCHAR'].includes(field.type) ||
                    (field.type === 'VARCHAR' && field.size > 150) ? (
                    <textarea
                      {...props}
                      value={value ?? ''}
                      rows={3}
                      onChange={(event) =>
                        change(event.target.value || (field.nullable ? null : ''))
                      }
                    />
                  ) : (
                    <input
                      {...props}
                      type={field.type === 'DATE' ? 'date' : 'text'}
                      value={value ?? ''}
                      inputMode={
                        ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type)
                          ? 'decimal'
                          : undefined
                      }
                      onChange={(event) =>
                        change(event.target.value || (field.nullable ? null : ''))
                      }
                    />
                  )}
                  {control?.warning && <small className="field-warning">{control.warning}</small>}
                  {control?.error && <small className="field-error">{control.error}</small>}
                </label>
              );
            })}
        </fieldset>
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            {dialog.mode === 'DISPLAY' ? '閉じる' : 'キャンセル'}
          </button>
          {dialog.actions.map((action) => (
            <button
              key={action}
              type={action === 'save' ? 'submit' : 'button'}
              disabled={busy}
              className={
                action === 'save'
                  ? 'button primary'
                  : action === 'delete'
                    ? 'text-button danger'
                    : 'button secondary'
              }
              onClick={
                action === 'save'
                  ? undefined
                  : () => {
                      if (action !== 'delete' || window.confirm('このレコードを削除しますか？'))
                        onAction(action);
                    }
              }
            >
              {captions[action]}
            </button>
          ))}
        </div>
      </form>
    </Modal>
  );
}
