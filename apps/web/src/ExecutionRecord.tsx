import type { ModelDocument, RecordDialog, RecordValues, ScriptParameters } from '@xtea/model';
import type { ReactNode } from 'react';
import {
  sourceField,
  autoNumberId,
  recordInput,
  nativeBinaryType,
  byteaCompanionSource,
  recordFieldRows,
  recordZipPredecessor,
  recordButtonKeys,
  screenDialogSize,
  screenItemLayout,
} from '@xtea/model';
import {
  acceptsRuntimeKey,
  runtimeKeyDown,
  runtimeTabKeyDown,
  RuntimeHelp,
} from './runtime-controls';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { RecordInput } from './RecordInput';
import type { BinaryReadTracker } from './RecordBinaryInput';
import { fieldColor, FieldStateMessages } from './FieldPresentation';
import './record-controls.css';

export function recordByteaCompanionSource(
  formSources: readonly string[],
  tableId: string,
  tableFieldIds: readonly string[],
  fieldId: string,
) {
  return byteaCompanionSource(
    [...formSources, ...tableFieldIds.map((id) => tableId + '.' + id)],
    fieldId,
  );
}

export function ExecutionRecord({
  projectId,
  dialog,
  title,
  document,
  values,
  busy,
  error,
  outputNotice,
  onChange,
  choiceItems,
  onChoice,
  onBinaryEdit,
  binaryReads,
  onAction,
  onSelect,
  onControl,
  onClose,
}: {
  projectId: string;
  dialog: RecordDialog;
  title?: string;
  document: ModelDocument;
  values: ScriptParameters;
  busy: boolean;
  error: string;
  outputNotice?: ReactNode;
  onChange: (update: (values: RecordValues) => RecordValues) => void;
  choiceItems: Record<string, number>;
  onChoice: (source: string, index: number) => void;
  onBinaryEdit: (source: string, companion?: string) => void;
  binaryReads: BinaryReadTracker;
  onAction: (action: RecordDialog['actions'][number], source?: string) => void;
  onSelect: (action: 'prompt' | 'reference', source: string) => void;
  onControl: (
    action: 'recordTab' | 'recordList' | 'recordButton' | 'recordZip',
    source: string,
    choice?: number,
  ) => void;
  onClose: () => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const draft = values as RecordValues;
  return (
    <Modal
      title={title ?? dialog.title}
      width={screenDialogSize(fn).width}
      height={screenDialogSize(fn).height}
      onClose={onClose}
      busy={busy}
      focusResetKey={dialog.mode}
      focusKey={'record:' + fn.id}
      buttonKeys={recordButtonKeys(document, fn, dialog)}
    >
      <RuntimeHelp />
      {outputNotice}
      <ExecutionMessage dialog={dialog} fallback={dialog.messageKind} />
      {error && <Notice>{error}</Notice>}
      <form
        // Validation belongs to the retained execution, which can reveal an inactive error tab.
        noValidate
        onKeyDown={(event) => {
          runtimeKeyDown(event, {}, busy);
          if (
            !event.defaultPrevented &&
            event.key === 'Enter' &&
            event.target instanceof HTMLInputElement &&
            !event.nativeEvent.isComposing
          ) {
            // Even an ignored repeat/modifier must not fall through to implicit save.
            event.preventDefault();
            if (
              acceptsRuntimeKey(event) &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !busy &&
              !binaryReads.isPending() &&
              dialog.actions.includes('check')
            )
              onAction('check');
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && !binaryReads.isPending() && dialog.actions.includes('save'))
            onAction('save');
        }}
      >
        {!!dialog.tabs?.length && (
          <div
            role="tablist"
            aria-label="入力タブ"
            className="record-tabs"
            onKeyDown={runtimeTabKeyDown}
          >
            {dialog.tabs.map((tab, index) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={'record-tab-' + tab.id}
                aria-controls={'record-panel-' + tab.id}
                aria-selected={dialog.tab === tab.id}
                disabled={busy || binaryReads.pending || !tab.enabled}
                tabIndex={dialog.tab === tab.id ? 0 : -1}
                onClick={() => onControl('recordTab', tab.id)}
              >
                {tab.caption || 'タブ ' + (index + 1)}
              </button>
            ))}
          </div>
        )}
        <fieldset className="form-fields record-layout" disabled={busy}>
          {[undefined, ...(fn.tabs ?? []).map((tab) => tab.id)].map((tab) => (
            <div
              key={tab ?? 'main'}
              className="record-panel"
              role={tab ? 'tabpanel' : 'group'}
              aria-label={tab ? undefined : '基本項目'}
              id={tab ? 'record-panel-' + tab : undefined}
              aria-labelledby={tab ? 'record-tab-' + tab : undefined}
              hidden={!!tab && tab !== dialog.tab}
            >
              {recordFieldRows(
                fn.fields.filter(
                  (item) => item.tab === tab && dialog.controls[item.source]?.visible !== false,
                ),
              ).map((row, index) => (
                <div className="record-row" key={index}>
                  {row.map((item) => {
                    const resolved = sourceField(document, table, item.source);
                    if (!resolved)
                      return <Notice key={item.source}>項目がありません: {item.source}</Notice>;
                    const field = resolved.field,
                      control = dialog.controls[item.source];
                    const layout = screenItemLayout(document, table.id, item);
                    const caption = dialog.captions?.[item.source] || layout.caption;
                    const input = recordInput(field, item);
                    const list = dialog.recordLists?.[item.source];
                    const auto = ['ADD', 'COPY'].includes(dialog.mode) && !!autoNumberId(field);
                    const reference =
                      !resolved.reference &&
                      table.references.some((ref) =>
                        ref.fields.some(
                          (source) =>
                            (source.includes('.') ? source : table.id + '.' + source) ===
                            item.source,
                        ),
                      );
                    const prompt = item.options.includes('PROMPT_CALL(');
                    const value = Object.hasOwn(draft, item.source)
                      ? draft[item.source]
                      : dialog.values[item.source];
                    const binaryTypeSource =
                      field.type === 'BYTEA' && field.attributes.ByteaTypeField
                        ? recordByteaCompanionSource(
                            fn.fields.map((field) => field.source),
                            table.id,
                            table.fields.map((field) => field.id),
                            field.attributes.ByteaTypeField,
                          )
                        : undefined;
                    const binaryTypeValue = binaryTypeSource
                      ? Object.hasOwn(draft, binaryTypeSource)
                        ? draft[binaryTypeSource]
                        : dialog.values[binaryTypeSource]
                      : undefined;
                    const change = (value: string | null) =>
                      onChange((current) => ({ ...current, [item.source]: value }));
                    const props = {
                      'aria-label': caption,
                      disabled: !control?.editable || !control.enabled,
                      'aria-invalid': !!(control?.invalid || control?.error),
                      'aria-describedby':
                        control?.invalid || control?.error || control?.warning
                          ? 'field-status-' + item.source
                          : undefined,
                      style: {
                        color: fieldColor(control?.color),
                        textAlign:
                          input.alignment === 'RIGHT'
                            ? ('right' as const)
                            : input.alignment === 'CENTER'
                              ? ('center' as const)
                              : undefined,
                      },
                      title: field.description || undefined,
                      'data-field-color':
                        control?.color && control.color !== 'black' ? '' : undefined,
                      required: !field.nullable && !!control?.editable && control.enabled,
                    };
                    return (
                      <label
                        key={item.source}
                        className={input.horizontal ? 'record-field horizontal' : 'record-field'}
                        style={{
                          marginTop: !input.horizontal
                            ? Math.max(0, Math.min(input.margin, 100))
                            : undefined,
                          marginInlineStart: input.horizontal
                            ? Math.max(0, Math.min(input.margin, 100))
                            : undefined,
                          maxWidth: input.width ? 'min(100%, ' + input.width + 'px)' : undefined,
                        }}
                      >
                        <span
                          className={input.options.includes('NO_CAPTION') ? 'sr-only' : undefined}
                          style={{ maxWidth: input.captionWidth ? input.captionWidth : undefined }}
                        >
                          {caption}
                        </span>
                        {auto && <span className="muted"> 保存時に採番</span>}
                        <div className="reference-input">
                          {input.types.includes('ZIPADRS') && (
                            <button
                              type="button"
                              className="button secondary small"
                              aria-label={caption + 'を郵便番号から検索'}
                              disabled={
                                busy ||
                                binaryReads.pending ||
                                props.disabled ||
                                !recordZipPredecessor(fn, item.source)
                              }
                              onClick={() => onControl('recordZip', item.source)}
                              onKeyDown={(event) => {
                                if (
                                  event.key === 'Enter' &&
                                  event.shiftKey &&
                                  acceptsRuntimeKey(event) &&
                                  !event.ctrlKey &&
                                  !event.altKey &&
                                  !event.metaKey
                                ) {
                                  event.preventDefault();
                                  event.currentTarget.click();
                                }
                              }}
                            >
                              住所を検索
                            </button>
                          )}
                          {list ? (
                            <>
                              <select
                                {...props}
                                disabled={busy || binaryReads.pending || !control?.selectable}
                                value={String(
                                  list.findIndex(
                                    (candidate) =>
                                      candidate.label === (value ?? '') &&
                                      Object.entries(candidate.key).every(
                                        ([name, expected]) =>
                                          (Object.hasOwn(draft, name)
                                            ? draft[name]
                                            : dialog.values[name]) === expected,
                                      ),
                                  ),
                                )}
                                onChange={(event) =>
                                  onControl('recordList', item.source, Number(event.target.value))
                                }
                              >
                                <option value="-1" disabled>
                                  {value ?? '選択してください'}
                                </option>
                                {list.map((candidate, index) => (
                                  <option key={index} value={index}>
                                    {candidate.label || '指定なし'}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="button secondary small"
                                disabled={busy || binaryReads.pending || !control?.selectable}
                                aria-label={caption + 'の候補を更新'}
                                onClick={() => onControl('recordList', item.source)}
                              >
                                候補を更新
                              </button>
                            </>
                          ) : (
                            <RecordInput
                              projectId={projectId}
                              imageFolder={document.attributes.ImageFileFolder ?? ''}
                              field={field}
                              item={item}
                              value={value ?? null}
                              choices={dialog.choices[item.source]}
                              choiceIndex={
                                choiceItems[item.source] ?? dialog.choiceItems?.[item.source]
                              }
                              onChoice={(index) => {
                                if (dialog.choiceItems?.[item.source] !== undefined)
                                  onChoice(item.source, index);
                              }}
                              binaryTypeValue={binaryTypeValue}
                              binaryReads={binaryReads}
                              props={{
                                ...props,
                                placeholder: auto ? '保存時に採番' : undefined,
                                disabled:
                                  props.disabled ||
                                  (input.kind === 'binary' && !nativeBinaryType(field.type)),
                              }}
                              onChange={change}
                              onBinaryChange={(value, extension) => {
                                onBinaryEdit(item.source, binaryTypeSource);
                                onChange((current) => ({
                                  ...current,
                                  [item.source]: value,
                                  ...(binaryTypeSource ? { [binaryTypeSource]: extension } : {}),
                                }));
                              }}
                            />
                          )}
                          {prompt ? (
                            <button
                              type="button"
                              className="button secondary small"
                              data-prompt-button
                              aria-label={caption + 'を検索して選択'}
                              disabled={busy || binaryReads.pending || !control?.selectable}
                              onClick={() => onSelect('prompt', item.source)}
                            >
                              検索して選択
                            </button>
                          ) : (
                            reference && (
                              <button
                                type="button"
                                className="button secondary small"
                                disabled={busy || binaryReads.pending || props.disabled}
                                onClick={() => onSelect('reference', item.source)}
                              >
                                選択
                              </button>
                            )
                          )}
                        </div>
                        {input.comment && <small className="muted">{input.comment}</small>}
                        {input.blocked && (
                          <small role="status" className="field-warning">
                            {input.blocked}
                          </small>
                        )}
                        {!!input.unknown.length && (
                          <small role="status" className="field-warning">
                            未対応のオプション: {input.unknown.join(', ')}
                          </small>
                        )}
                        {(control?.invalid || control?.warning || control?.error) && (
                          <span id={'field-status-' + item.source}>
                            <FieldStateMessages state={control} />
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </fieldset>
        <div className="modal-actions record-actions">
          {dialog.buttons.map((button) => (
            <button
              key={button.id}
              data-function-button={button.id}
              type={button.action === 'save' ? 'submit' : 'button'}
              disabled={
                busy || !button.enabled || (binaryReads.pending && button.action !== 'close')
              }
              title={button.reason || (button.number ? 'ボタン番号 ' + button.number : undefined)}
              className={
                button.action === 'save'
                  ? 'button primary'
                  : button.action === 'delete'
                    ? 'text-button danger'
                    : 'button secondary'
              }
              onClick={
                button.action === 'save'
                  ? undefined
                  : () => {
                      if (button.action === 'close') onClose();
                      else if (button.action === 'output') onControl('recordButton', button.id);
                      else if (button.action) onAction(button.action, button.id);
                    }
              }
            >
              {button.id === 'standard-close' && dialog.mode !== 'DISPLAY'
                ? 'キャンセル'
                : button.caption}
              {!button.action ? '（未対応）' : ''}
            </button>
          ))}
        </div>
      </form>
    </Modal>
  );
}
