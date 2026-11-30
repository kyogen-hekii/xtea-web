import {
  sourceField,
  screenDialogSize,
  screenItemLayout,
  recordFieldRows,
  definitionButtonKeys,
  buttonDefinitions,
  type ModelDocument,
  type AppRecord,
  type HeaderDialog,
  type HeaderTreeAction,
  type ExecuteQuery,
  type RecordValues,
} from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { DetailTable } from './HeaderDetailRunner';
import { RuntimeOutputMenu } from './RuntimeOutputMenu';
import { ScreenStructure } from './ScreenLayout';
import { ExecutionHeaderTree } from './ExecutionHeaderTree';
import { FieldDisplay, FieldPresentation, fieldColor } from './FieldPresentation';
import { useCallback, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { runtimeTabKeyDown, RuntimeHelp } from './runtime-controls';
import './record-controls.css';

export function ExecutionHeader({
  id,
  document,
  dialog,
  busy,
  error,
  outputNotice,
  onQuery,
  onPrompt,
  onTab,
  onTree,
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
  outputNotice?: ReactNode;
  onQuery: (query: ExecuteQuery) => void;
  onPrompt: (source: string, values: RecordValues) => void;
  onTab: (tab: string) => void;
  onTree?: (action: HeaderTreeAction, source: string) => void;
  onButton: (button: string) => void;
  onRow: (row: AppRecord) => void;
  onLink: (row: AppRecord, source: string) => void;
  onRows: () => void;
  onCheck: (row: AppRecord) => void;
  onClose: () => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const detail = fn.details.find((detail) => detail.id === dialog.tab);
  const readStateId = useId();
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
      width={screenDialogSize(fn).width}
      height={screenDialogSize(fn).height}
      focusKey={'header:' + fn.id}
      onClose={onClose}
      busy={busy}
      buttonKeys={definitionButtonKeys(
        detail ? buttonDefinitions(document, fn, fn.details.indexOf(detail)) : [],
      )}
    >
      <div ref={container} className="execution-header">
        <RuntimeHelp />
        {outputNotice}
        {error && <Notice>{error}</Notice>}
        <ExecutionMessage dialog={dialog} fallback="status" />
        <ScreenStructure
          document={document}
          fn={fn}
          navigation={
            dialog.tree &&
            onTree && (
              <ExecutionHeaderTree
                tree={dialog.tree}
                navigate={onTree}
                busy={busy}
                projectId={id}
                folder={document.attributes.ImageFileFolder ?? ''}
              />
            )
          }
        >
          <dl className="record-summary" style={{ display: 'block' }}>
            {recordFieldRows(fn.fields).map((row, index) => (
              <div className="record-row" key={index}>
                {row.map((field) => {
                  const layout = screenItemLayout(document, table.id, field);
                  return (
                    <div
                      key={field.source}
                      className={`record-field ${layout.horizontal ? 'horizontal' : ''}`}
                      style={{
                        maxWidth: layout.width ? `min(100%, ${layout.width}px)` : undefined,
                        marginInlineStart: layout.horizontal ? layout.margin : undefined,
                        marginTop: !layout.horizontal ? layout.margin : undefined,
                      }}
                    >
                      <dt
                        className={layout.noCaption ? 'sr-only' : undefined}
                        style={{ maxWidth: layout.captionWidth }}
                      >
                        {layout.caption}
                      </dt>
                      <dd
                        style={{
                          color: fieldColor(dialog.header.fieldStates?.[field.source]?.color),
                          whiteSpace: layout.rows > 1 ? 'pre-wrap' : undefined,
                        }}
                      >
                        <FieldDisplay
                          field={sourceField(document, table, field.source)?.field}
                          value={
                            dialog.header.displayValues?.[field.source] ??
                            dialog.header.values[field.source] ??
                            null
                          }
                          choices={dialog.header.fieldChoices?.[field.source]}
                          dateFormat={document.attributes.DateFormat}
                        />
                        <FieldPresentation record={dialog.header} source={field.source} />
                      </dd>
                      {layout.comment && <small>{layout.comment}</small>}
                    </div>
                  );
                })}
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
                          // The execution owns checks over the entire retained listing,
                          // including rows outside this display page.
                          onRows();
                          return;
                        }
                        onButton(button.id);
                      }}
                    >
                      {button.caption}
                    </button>
                  ))}
                </div>
                {dialog.page?.pagedRead && (
                  <p id={readStateId} className="runtime-list-read-state">
                    読込済み {dialog.page.loadedCount}件（走査 {dialog.page.readCount}
                    行）。選択・出力は読込済みの行が対象です。
                    {dialog.page.hasMore
                      ? ' 未読の行があります。見出し集計（AS）は全件読取完了後に実行します。現在の集計値は未完了です。'
                      : ' 読取・見出し集計完了。'}
                    {' 初回検索時の対象を読みます。追加行・順序変更は再検索で反映します。'}
                    {!!dialog.page.missingCount &&
                      ` 読取時にキーが見つからなかった${dialog.page.missingCount}件を除外しました（削除・キー変更など）。`}
                  </p>
                )}
                {dialog.page?.pagedRead && dialog.page.hasMore && (
                  <div className="modal-actions">
                    <button
                      className="button secondary"
                      onClick={() =>
                        search({
                          ...dialog.query,
                          offset: dialog.page!.readCount,
                          more: true,
                          readAll: false,
                        })
                      }
                    >
                      続きを読む
                    </button>
                    <button
                      className="button secondary"
                      onClick={() =>
                        search({
                          ...dialog.query,
                          offset: dialog.page!.readCount,
                          more: true,
                          readAll: true,
                        })
                      }
                    >
                      全件を読む
                    </button>
                  </div>
                )}
                <RuntimeOutputMenu
                  actions={dialog.buttons.filter((button) => button.action === 'OUTPUT')}
                  busy={busy}
                  onOutput={onButton}
                >
                  <DetailTable
                    id={id}
                    document={document}
                    fn={fn}
                    detail={detail}
                    headerKey={dialog.header.key}
                    executionPage={dialog.page}
                    aria-describedby={dialog.page?.pagedRead ? readStateId : undefined}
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
                </RuntimeOutputMenu>
              </div>
            ) : (
              <Notice>選択できる明細タブがありません。</Notice>
            )}
          </fieldset>
        </ScreenStructure>
        <div className="modal-actions">
          <button className="button secondary" disabled={busy} onClick={onClose}>
            閉じて戻る
          </button>
        </div>
      </div>
    </Modal>
  );
}
