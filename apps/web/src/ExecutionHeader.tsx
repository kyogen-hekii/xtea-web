import {
  fieldChoiceLabel,
  sourceField,
  definitionButtonKeys,
  buttonDefinitions,
  type ModelDocument,
  type AppRecord,
  type HeaderDialog,
  type ExecuteQuery,
  type RecordValues,
} from '@xtea/model';
import { Modal, Notice } from './components';
import { DetailTable } from './HeaderDetailRunner';
import { FieldPresentation, fieldColor } from './FieldPresentation';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { runtimeTabKeyDown, RuntimeHelp } from './runtime-controls';

export function ExecutionHeader({
  id,
  document,
  dialog,
  busy,
  error,
  onQuery,
  onPrompt,
  onTab,
  onButton,
  onRow,
  onLink,
  onRows,
  onCheck,
  onClose,
}: {
  id: string;
  document: ModelDocument;
  dialog: HeaderDialog;
  busy: boolean;
  error: string;
  onQuery: (query: ExecuteQuery) => void;
  onPrompt: (source: string, values: RecordValues) => void;
  onTab: (tab: string) => void;
  onButton: (button: string) => void;
  onRow: (row: AppRecord) => void;
  onLink: (row: AppRecord, source: string) => void;
  onRows: (rows: AppRecord[]) => void;
  onCheck: (row: AppRecord) => void;
  onClose: () => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const detail = fn.details.find((detail) => detail.id === dialog.tab);
  const container = useRef<HTMLDivElement>(null);
  const queryFocus = useRef<HTMLElement | null>(null);
  const selectable =
    dialog.rowMode === 'return' && dialog.buttons.some((b) => b.action === 'RETURN_ROWS');
  // Checkbox marks are owned by the invocation (like the original per-tab row models) and come
  // back inside the dialog; switching tabs or re-listing updates them without browser state.
  const checked = new Set(dialog.checkedKeys);
  const search = useCallback(
    (query: ExecuteQuery) => {
      const active = window.document.activeElement;
      queryFocus.current =
        active instanceof HTMLElement && container.current?.contains(active) ? active : null;
      onQuery(query);
    },
    [onQuery],
  );
  useLayoutEffect(() => {
    if (!busy && queryFocus.current) {
      queryFocus.current.focus({ preventScroll: true });
      queryFocus.current = null;
    }
  }, [busy]);
  const toggle = (record: AppRecord) => onCheck(record);
  return (
    <Modal
      title={dialog.title}
      focusKey={'header:' + fn.id}
      onClose={onClose}
      busy={busy}
      buttonKeys={definitionButtonKeys(
        detail ? buttonDefinitions(document, fn, fn.details.indexOf(detail)) : [],
      )}
    >
      <div ref={container} className="execution-header">
        <RuntimeHelp />
        {error && <Notice>{error}</Notice>}
        {dialog.message && <p role="status">{dialog.message}</p>}
        <dl className="record-summary">
          {fn.fields
            .filter((field) => field.visible)
            .map((field) => (
              <div key={field.source}>
                <dt>
                  {field.caption ||
                    sourceField(document, table, field.source)?.field.name ||
                    field.source}
                </dt>
                <dd style={{ color: fieldColor(dialog.header.fieldStates?.[field.source]?.color) }}>
                  {fieldChoiceLabel(
                    dialog.header.fieldChoices?.[field.source],
                    dialog.header.values[field.source] ?? null,
                  ) ?? '—'}
                  <FieldPresentation record={dialog.header} source={field.source} />
                </dd>
              </div>
            ))}
        </dl>
        <fieldset className="execution-header-content" disabled={busy}>
          <div
            className="detail-tabs"
            role="tablist"
            aria-label="明細"
            onKeyDown={runtimeTabKeyDown}
          >
            {dialog.tabs.map((tab) => (
              <button
                type="button"
                key={tab.id}
                role="tab"
                aria-selected={dialog.tab === tab.id}
                tabIndex={dialog.tab === tab.id ? 0 : -1}
                disabled={!tab.enabled}
                onClick={() => onTab(tab.id)}
              >
                {tab.name}
              </button>
            ))}
          </div>
          {detail && dialog.tabs.some((tab) => tab.id === detail.id && tab.enabled) ? (
            <div role="tabpanel" aria-label={detail.name || detail.table}>
              <div className="definition-tools">
                {dialog.buttons.map((button) => (
                  <button
                    type="button"
                    key={button.id}
                    data-function-button={button.id}
                    className="button secondary small"
                    disabled={
                      !button.enabled || (button.action === 'RETURN_ROWS' && checked.size === 0)
                    }
                    title={button.reason}
                    onClick={() => {
                      if (button.action === 'RETURN_ROWS') {
                        const rows = (dialog.page?.records ?? []).filter((record) =>
                          checked.has(JSON.stringify(record.key)),
                        );
                        if (rows.length) onRows(rows);
                        return;
                      }
                      onButton(button.id);
                    }}
                  >
                    {button.caption}
                  </button>
                ))}
              </div>
              <DetailTable
                id={id}
                document={document}
                fn={fn}
                detail={detail}
                headerKey={dialog.header.key}
                executionPage={dialog.page}
                onQuery={search}
                onPrompt={onPrompt}
                initialQuery={dialog.query}
                openWhen={dialog.rowMode !== 'none' && !selectable}
                openLabel={dialog.rowMode === 'call' ? '行の処理を開く' : 'この行で閉じて戻る'}
                onOpen={(record) => {
                  if (dialog.rowMode !== 'none') onRow(record);
                }}
                onLink={onLink}
                selectable={selectable}
                checked={checked}
                onToggle={toggle}
              />
            </div>
          ) : (
            <Notice>選択できる明細タブがありません。</Notice>
          )}
        </fieldset>
        <div className="modal-actions">
          <button className="button secondary" disabled={busy} onClick={onClose}>
            閉じて戻る
          </button>
        </div>
      </div>
    </Modal>
  );
}
