import {
  fieldChoiceLabel,
  sourceField,
  type ModelDocument,
  type HeaderDialog,
  type ExecuteQuery,
} from '@xtea/model';
import { Modal, Notice } from './components';
import { DetailTable } from './HeaderDetailRunner';
import { useCallback, useLayoutEffect, useRef } from 'react';

export function ExecutionHeader({
  id,
  document,
  dialog,
  busy,
  error,
  onQuery,
  onTab,
  onButton,
  onClose,
}: {
  id: string;
  document: ModelDocument;
  dialog: HeaderDialog;
  busy: boolean;
  error: string;
  onQuery: (query: ExecuteQuery) => void;
  onTab: (tab: string) => void;
  onButton: (button: string) => void;
  onClose: () => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const detail = fn.details.find((detail) => detail.id === dialog.tab);
  const container = useRef<HTMLDivElement>(null);
  const queryFocus = useRef<HTMLElement | null>(null);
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
  return (
    <Modal title={dialog.title} onClose={onClose} busy={busy}>
      <div
        ref={container}
        className="execution-header"
        onKeyDown={(event) => {
          if (event.ctrlKey && event.key.toLowerCase() === 't') {
            event.preventDefault();
            event.currentTarget
              .querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
              ?.focus();
          }
        }}
      >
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
                <dd>
                  {fieldChoiceLabel(
                    dialog.header.fieldChoices?.[field.source],
                    dialog.header.values[field.source] ?? null,
                  ) ?? '—'}
                </dd>
              </div>
            ))}
        </dl>
        <fieldset className="execution-header-content" disabled={busy}>
          <div className="detail-tabs" role="tablist" aria-label="明細">
            {dialog.tabs.map((tab) => (
              <button
                type="button"
                key={tab.id}
                role="tab"
                aria-selected={dialog.tab === tab.id}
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
                    className="button secondary small"
                    disabled={!button.enabled}
                    title={button.reason}
                    onClick={() => onButton(button.id)}
                  >
                    {button.caption}
                  </button>
                ))}
              </div>
              <p className="muted">明細行からの呼出・行返信は、この呼出経路では未対応です。</p>
              <DetailTable
                id={id}
                document={document}
                fn={fn}
                detail={detail}
                headerKey={dialog.header.key}
                executionPage={dialog.page}
                onQuery={search}
                initialQuery={dialog.query}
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
