import { useId, useState, type ReactNode } from 'react';
import {
  executeQuerySchema,
  batchButtonKeys,
  batchFields,
  screenDialogSize,
  screenItemLayout,
  screenItemRows,
  optionTokens,
  byteaCompanionSource,
  recordFieldVisible,
  sourceField,
  type BatchDialog,
  type ExecutionReply,
  type ModelDocument,
  type ModelField,
  type RecordValues,
} from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { MetadataFilters } from './MetadataFilters';
import { RecordInput } from './RecordInput';
import { useBinaryReadTracker } from './RecordBinaryInput';
import { ScreenTable } from './ScreenLayout';
import { FieldDisplay, fieldColor, FieldStateMessages } from './FieldPresentation';
import { acceptsRuntimeKey, runtimeRowKeyDown, RuntimeHelp } from './runtime-controls';
import './batch-list.css';

const rowKey = (key: RecordValues) =>
  JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
export function ExecutionBatch({
  id,
  document,
  dialog,
  busy,
  error,
  outputNotice,
  onReply: rawReply,
}: {
  id: string;
  document: ModelDocument;
  dialog: BatchDialog;
  busy: boolean;
  error: string;
  outputNotice?: ReactNode;
  onReply: (reply: Omit<ExecutionReply, 'stepId'>) => void;
}) {
  const fn = document.functions.find((fn) => fn.id === dialog.functionId)!;
  const table = document.tables.find((table) => table.id === fn.table)!;
  const readStateId = useId();
  const binaryReads = useBinaryReadTracker();
  const [filters, setFilters] = useState<RecordValues>({
    ...dialog.metadata.filterDefaults,
    ...JSON.parse(dialog.query?.filters ?? '{}'),
    ...dialog.filters,
  });
  const [selected, setSelected] = useState(dialog.selected);
  const [drafts, setDrafts] = useState(dialog.rows.map((row) => ({ ...row.values })));
  const [batchValues, setBatchValues] = useState<RecordValues>({ ...dialog.batch?.values });
  const [batchBinaryInputs, setBatchBinaryInputs] = useState<string[]>([]);
  const [rowBinaryInputs, setRowBinaryInputs] = useState<Record<string, string[]>>({});
  const [rowClobInputs, setRowClobInputs] = useState<Record<string, string[]>>({});
  const [followUp, setFollowUp] = useState(dialog.batch?.followUp?.selected ?? true);
  const batchTable = document.tables.find((table) => table.id === fn.attributes.BatchTable);
  const batchPatch = (): RecordValues => {
    const patch = Object.fromEntries(
      Object.entries(batchValues).filter(
        ([source, value]) =>
          dialog.batch?.editable[source] && value !== dialog.batch.values[source],
      ),
    );
    for (const source of batchBinaryInputs) patch[source] = batchValues[source] ?? null;
    if (batchTable && dialog.batch)
      for (const item of batchFields(document, fn)) {
        const field: ModelField | undefined = sourceField(document, batchTable, item.source)?.field;
        const companion =
          field?.type === 'BYTEA' && field.attributes.ByteaTypeField
            ? byteaCompanionSource(
                Object.keys(dialog.batch.values),
                field.attributes.ByteaTypeField,
              )
            : undefined;
        if (
          companion &&
          dialog.batch.editable[item.source] &&
          batchValues[companion] !== dialog.batch.values[companion]
        ) {
          patch[item.source] = batchValues[item.source] ?? null;
          patch[companion] = batchValues[companion] ?? null;
        }
      }
    return patch;
  };
  const onReply = (reply: Omit<ExecutionReply, 'stepId'>) => {
    if (binaryReads.isPending()) {
      if (!reply.cancel) return;
      binaryReads.cancel();
    }
    rawReply({
      ...reply,
      ...(dialog.stage === 'edit' && dialog.batch && !reply.cancel
        ? {
            batchValues: batchPatch(),
            ...(batchBinaryInputs.length ? { batchBinaryInputs } : {}),
            ...(dialog.batch.followUp ? { batchFollowUp: followUp } : {}),
          }
        : {}),
    });
  };
  const columns = fn.columns.filter(recordFieldVisible);
  const edit = dialog.stage === 'edit';
  const editOffset = dialog.editOffset;
  const rows = edit ? dialog.rows.slice(editOffset, editOffset + 50) : (dialog.page?.records ?? []);
  const edits = () =>
    dialog.rows
      .slice(editOffset, editOffset + 50)
      .map((row, index) => {
        const draft = drafts[editOffset + index]!;
        const binaryInputs = rowBinaryInputs[rowKey(row.key)] ?? [];
        const patch = Object.fromEntries(
          fn.columns
            .map((column) => [column.source, draft[column.source] ?? null])
            .filter(([source, value]) => value !== (row.values[source!] ?? null)),
        );
        for (const source of binaryInputs) patch[source] = draft[source] ?? null;
        for (const source of rowClobInputs[rowKey(row.key)] ?? [])
          if (dialog.editable[editOffset + index]?.[source]) patch[source] = draft[source] ?? null;
        for (const column of fn.columns) {
          const field = sourceField(document, table, column.source)?.field;
          const companion =
            field?.type === 'BYTEA' && field.attributes.ByteaTypeField
              ? byteaCompanionSource(Object.keys(row.values), field.attributes.ByteaTypeField)
              : undefined;
          if (
            companion &&
            dialog.editable[editOffset + index]?.[column.source] &&
            draft[companion] !== row.values[companion]
          ) {
            patch[column.source] = draft[column.source] ?? null;
            patch[companion] = draft[companion] ?? null;
          }
        }
        return {
          key: row.key,
          revision: row.revision,
          values: patch,
          ...(binaryInputs.length ? { binaryInputs } : {}),
        };
      })
      .filter((edit) => Object.keys(edit.values).length);
  const send = (action: ExecutionReply['action'], source?: string) =>
    onReply({
      action,
      source,
      cancel: false,
      values: edit ? {} : filters,
      ...(edit ? { edits: edits() } : {}),
    });
  const query = (changes: Partial<NonNullable<ExecutionReply['query']>>) =>
    onReply({
      action: 'batchQuery',
      cancel: false,
      values: filters,
      query: executeQuerySchema.parse({
        ...dialog.query,
        // Transport state belongs to one read request, never a new search/page move.
        more: undefined,
        readAll: undefined,
        ...(changes.refresh ? { offset: 0 } : {}),
        filters: changes.refresh ? JSON.stringify(filters) : dialog.query?.filters,
        ...changes,
      }),
    });
  const buttonKeys = batchButtonKeys(document, fn, dialog.stage);
  function toggle(key: RecordValues, revision: string, checked: boolean) {
    const next = selected.filter((selection) => rowKey(selection.key) !== rowKey(key));
    if (checked) next.push({ key, revision });
    setSelected(next);
    onReply({
      action: 'batchSelect',
      cancel: false,
      values: filters,
      selectionDelta: { select: checked, rows: [{ key, revision }] },
    });
  }
  return (
    <Modal
      title={dialog.title}
      width={screenDialogSize(fn).width}
      height={screenDialogSize(fn).height}
      busy={busy}
      buttonKeys={buttonKeys}
      focusKey={dialog.functionId + ':' + dialog.stage}
      onClose={() => onReply({ cancel: true, values: {} })}
      onEscape={() => onReply({ cancel: true, source: 'MENU', values: {} })}
    >
      <div
        className="execution-batch"
        onKeyDownCapture={(event) => {
          if (
            !edit &&
            event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            event.key.toLowerCase() === 'l' &&
            !busy &&
            acceptsRuntimeKey(event)
          ) {
            event.preventDefault();
            event.stopPropagation();
            query({
              offset: 0,
              more: undefined,
              sort: undefined,
              reverseOrder: event.shiftKey,
              refresh: crypto.randomUUID(),
              remember: true,
            });
            return;
          }
          if (
            edit &&
            event.key === 'Enter' &&
            !busy &&
            acceptsRuntimeKey(event) &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey &&
            !event.shiftKey &&
            !['BUTTON', 'TEXTAREA', 'SELECT'].includes((event.target as HTMLElement).tagName)
          ) {
            event.preventDefault();
            event.stopPropagation();
            send('batchCheck');
          }
        }}
      >
        <RuntimeHelp />
        {outputNotice}
        <h3>{edit ? '選択した対象の確認・編集' : '編集する対象を選択'}</h3>
        {(error || dialog.metadata.diagnostic) && (
          <Notice>{error || dialog.metadata.diagnostic}</Notice>
        )}
        <ExecutionMessage dialog={dialog} fallback="status" />
        {!edit && (
          <>
            <MetadataFilters
              id={id}
              document={document}
              table={table}
              fields={fn.filters}
              values={filters}
              defaults={dialog.metadata.filterDefaults}
              choices={dialog.metadata.fieldChoices}
              promptLists={dialog.metadata.filterPromptLists}
              promptsDisabled={busy}
              onChange={setFilters}
              onPrompt={(source, values) =>
                onReply({
                  action: 'batchPrompt',
                  source,
                  values,
                  cancel: false,
                })
              }
            />
            <button
              className="button primary"
              data-runtime-search
              disabled={busy}
              onClick={() =>
                query({ offset: 0, more: undefined, refresh: crypto.randomUUID(), remember: true })
              }
            >
              検索
            </button>
            <p>
              {selected.length}件を選択 /{' '}
              {dialog.page?.pagedRead && dialog.page.hasMore ? '元データ候補' : '対象'}{' '}
              {dialog.page?.total ?? 0}件
            </p>
          </>
        )}
        {edit && batchTable && dialog.batch && (
          <section aria-label="バッチ入力" className="metadata-filters">
            {screenItemRows(batchFields(document, fn), 'fields').map((row, rowIndex) => (
              <div className="record-row" key={rowIndex} style={{ width: '100%' }}>
                {row.map((item) => {
                  const field = sourceField(document, batchTable, item.source)!.field;
                  const companion =
                    field.type === 'BYTEA' && field.attributes.ByteaTypeField
                      ? byteaCompanionSource(
                          Object.keys(dialog.batch!.values),
                          field.attributes.ByteaTypeField,
                        )
                      : undefined;
                  const layout = screenItemLayout(document, batchTable.id, item);
                  return (
                    <label
                      key={item.source}
                      className="record-field"
                      style={{
                        width: layout.width,
                        maxWidth: layout.width ? `min(100%, ${layout.width}px)` : undefined,
                        marginInlineStart: layout.horizontal ? layout.margin : undefined,
                        marginTop: !layout.horizontal ? layout.margin : undefined,
                      }}
                    >
                      {dialog.batch!.captions[item.source]}
                      {dialog.batch!.lists?.[item.source] ? (
                        <select
                          aria-label={'バッチ ' + dialog.batch!.captions[item.source]}
                          disabled={
                            busy || binaryReads.pending || !dialog.batch!.editable[item.source]
                          }
                          aria-invalid={!!dialog.batch!.fieldStates?.[item.source]?.invalid}
                          style={{
                            color: fieldColor(dialog.batch!.fieldStates?.[item.source]?.color),
                          }}
                          value={dialog.batch!.lists![item.source]!.findIndex(
                            (choice) => choice.label === dialog.batch!.values[item.source],
                          )}
                          onChange={(event) =>
                            onReply({
                              action: 'batchFieldList',
                              source: item.source,
                              choice: Number(event.target.value),
                              edits: edits(),
                              values: {},
                              cancel: false,
                            })
                          }
                        >
                          {dialog.batch!.lists![item.source]!.map((choice, index) => (
                            <option key={index} value={index}>
                              {choice.label || '未選択'}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <RecordInput
                          projectId={id}
                          imageFolder={document.attributes.ImageFileFolder ?? ''}
                          field={field}
                          item={item}
                          value={batchValues[item.source] ?? null}
                          binaryTypeValue={companion ? batchValues[companion] : undefined}
                          binaryReads={binaryReads}
                          choices={dialog.batch!.choices[item.source]}
                          props={{
                            'aria-label': 'バッチ ' + dialog.batch!.captions[item.source],
                            'aria-invalid': !!dialog.batch!.fieldStates?.[item.source]?.invalid,
                            style: {
                              color: fieldColor(
                                dialog.batch!.fieldStates?.[item.source]?.color ?? 'black',
                              ),
                            },
                            disabled: busy || !dialog.batch!.editable[item.source],
                            required: !field.nullable,
                          }}
                          onChange={(value) =>
                            setBatchValues((values) => ({ ...values, [item.source]: value }))
                          }
                          onBinaryChange={(value, extension) => {
                            setBatchBinaryInputs((current) =>
                              current.includes(item.source) ? current : [...current, item.source],
                            );
                            setBatchValues((values) => ({
                              ...values,
                              [item.source]: value,
                              ...(companion ? { [companion]: extension } : {}),
                            }));
                          }}
                        />
                      )}
                      {optionTokens(item.options).some((option) =>
                        option.startsWith('PROMPT_CALL('),
                      ) && (
                        <button
                          className="button secondary small"
                          data-prompt-button
                          disabled={
                            busy || binaryReads.pending || !dialog.batch!.editable[item.source]
                          }
                          onClick={() =>
                            onReply({
                              action: 'batchFieldPrompt',
                              source: item.source,
                              edits: edits(),
                              values: {},
                              cancel: false,
                            })
                          }
                        >
                          検索して選択
                        </button>
                      )}
                      <FieldStateMessages state={dialog.batch!.fieldStates?.[item.source]} />
                    </label>
                  );
                })}
              </div>
            ))}
            {dialog.batch.followUp && (
              <label className="check-label">
                <input
                  type="checkbox"
                  aria-label={dialog.batch.followUp.caption}
                  checked={followUp}
                  disabled={busy}
                  onChange={(event) => setFollowUp(event.target.checked)}
                />
                {dialog.batch.followUp.caption}
              </label>
            )}
          </section>
        )}
        <ScreenTable
          document={document}
          table={table.id}
          columns={columns}
          leading={edit ? 1 : 2}
          className="table-scroll batch-table"
        >
          <table
            onKeyDown={runtimeRowKeyDown}
            aria-describedby={!edit && dialog.page?.pagedRead ? readStateId : undefined}
          >
            <thead>
              <tr>
                {!edit && (
                  <th>
                    <input
                      type="checkbox"
                      aria-label="表示中の全行を選択"
                      disabled={busy || !rows.length}
                      checked={
                        !!rows.length &&
                        rows.every((row) =>
                          selected.some((selection) => rowKey(selection.key) === rowKey(row.key)),
                        )
                      }
                      onChange={(event) => {
                        const next = selected.filter(
                          (selection) =>
                            !rows.some((row) => rowKey(row.key) === rowKey(selection.key)),
                        );
                        if (event.target.checked)
                          next.push(...rows.map(({ key, revision }) => ({ key, revision })));
                        setSelected(next);
                        onReply({
                          action: 'batchSelect',
                          cancel: false,
                          values: filters,
                          selectionDelta: {
                            select: event.target.checked,
                            rows: rows.map((row) => ({ key: row.key, revision: row.revision })),
                          },
                        });
                      }}
                    />
                  </th>
                )}
                <th>番号</th>
                {columns.map((column) => {
                  const layout = screenItemLayout(document, table.id, column, 'columns');
                  return (
                    <th
                      key={column.source}
                      style={{ width: layout.width }}
                      aria-sort={
                        !edit && dialog.sort?.source === column.source
                          ? dialog.sort.direction === 'desc'
                            ? 'descending'
                            : 'ascending'
                          : undefined
                      }
                    >
                      {edit ? (
                        layout.caption
                      ) : (
                        <button
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            onReply({
                              action: 'batchSort',
                              values: filters,
                              cancel: false,
                              query: executeQuerySchema.parse({
                                sort: column.source,
                                direction:
                                  dialog.sort?.source === column.source &&
                                  dialog.sort.direction !== 'desc'
                                    ? 'desc'
                                    : 'asc',
                              }),
                            })
                          }
                        >
                          {layout.caption}
                        </button>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => {
                const index = edit ? editOffset + rowIndex : rowIndex;
                return (
                  <tr key={rowKey(row.key)}>
                    {!edit && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`${index + 1}行を選択`}
                          data-row-control
                          disabled={busy}
                          checked={selected.some(
                            (selection) => rowKey(selection.key) === rowKey(row.key),
                          )}
                          onChange={(event) => toggle(row.key, row.revision, event.target.checked)}
                        />
                      </td>
                    )}
                    <th scope="row">{index + 1}</th>
                    {columns.map((column) => {
                      const field = sourceField(document, table, column.source)!.field;
                      const companion =
                        field.type === 'BYTEA' && field.attributes.ByteaTypeField
                          ? byteaCompanionSource(
                              Object.keys(row.values),
                              field.attributes.ByteaTypeField,
                            )
                          : undefined;
                      const caption = screenItemLayout(
                        document,
                        table.id,
                        column,
                        'columns',
                      ).caption;
                      const state = row.fieldStates?.[column.source];
                      return (
                        <td key={column.source} data-prompt-field>
                          {edit && dialog.lists[index]?.[column.source] ? (
                            <select
                              aria-label={`${index + 1}行 ${caption}`}
                              disabled={
                                busy ||
                                binaryReads.pending ||
                                !dialog.editable[index]?.[column.source]
                              }
                              aria-invalid={!!state?.invalid}
                              style={{ color: fieldColor(state?.color) }}
                              value={dialog.lists[index]![column.source]!.findIndex(
                                (candidate) => candidate.label === row.values[column.source],
                              )}
                              onChange={(event) =>
                                onReply({
                                  action: 'batchList',
                                  source: column.source,
                                  selection: { key: row.key, revision: row.revision },
                                  edits: edits(),
                                  choice: Number(event.target.value),
                                  cancel: false,
                                  values: {},
                                })
                              }
                            >
                              {dialog.lists[index]![column.source]!.map((candidate, choice) => (
                                <option key={choice} value={choice}>
                                  {candidate.label || '未選択'}
                                </option>
                              ))}
                            </select>
                          ) : edit ? (
                            <RecordInput
                              projectId={id}
                              imageFolder={document.attributes.ImageFileFolder ?? ''}
                              field={field}
                              item={column}
                              value={drafts[index]![column.source] ?? null}
                              binaryTypeValue={companion ? drafts[index]![companion] : undefined}
                              binaryReads={binaryReads}
                              choices={
                                state?.valueList?.length
                                  ? {
                                      kind: 'values',
                                      items: state.valueList.map((value) => ({
                                        value,
                                        label: value,
                                      })),
                                    }
                                  : dialog.choices[column.source]
                              }
                              props={{
                                'aria-label': `${index + 1}行 ${caption}`,
                                'aria-invalid': !!state?.invalid,
                                disabled: busy || !dialog.editable[index]?.[column.source],
                                required: !field.nullable,
                                style: state?.color
                                  ? { color: fieldColor(state.color) }
                                  : undefined,
                              }}
                              onChange={(value) => {
                                if (field.type === 'CLOB') {
                                  const key = rowKey(row.key);
                                  setRowClobInputs((current) => ({
                                    ...current,
                                    [key]: [...new Set([...(current[key] ?? []), column.source])],
                                  }));
                                }
                                setDrafts((current) =>
                                  current.map((draft, i) =>
                                    i === index ? { ...draft, [column.source]: value } : draft,
                                  ),
                                );
                              }}
                              onBinaryChange={(value, extension) => {
                                const key = rowKey(row.key);
                                setRowBinaryInputs((current) => ({
                                  ...current,
                                  [key]: [...new Set([...(current[key] ?? []), column.source])],
                                }));
                                setDrafts((current) =>
                                  current.map((draft, i) =>
                                    i === index
                                      ? {
                                          ...draft,
                                          [column.source]: value,
                                          ...(companion ? { [companion]: extension } : {}),
                                        }
                                      : draft,
                                  ),
                                );
                              }}
                            />
                          ) : (
                            <>
                              <span
                                style={
                                  state?.color ? { color: fieldColor(state.color) } : undefined
                                }
                              >
                                <FieldDisplay
                                  field={field}
                                  value={
                                    (!edit ? row.displayValues?.[column.source] : undefined) ??
                                    row.values[column.source] ??
                                    row.values[field.id] ??
                                    null
                                  }
                                  choices={dialog.choices[column.source]}
                                  dateFormat={document.attributes.DateFormat}
                                />
                              </span>
                            </>
                          )}
                          {edit &&
                            optionTokens(column.options).some((option) =>
                              option.startsWith('PROMPT_CALL('),
                            ) && (
                              <button
                                className="button secondary small"
                                data-prompt-button
                                disabled={
                                  busy ||
                                  binaryReads.pending ||
                                  !dialog.editable[index]?.[column.source]
                                }
                                aria-label={`${index + 1}行 ${caption}を検索して選択`}
                                onClick={() =>
                                  onReply({
                                    action: 'batchCellPrompt',
                                    source: column.source,
                                    selection: { key: row.key, revision: row.revision },
                                    edits: edits(),
                                    cancel: false,
                                    values: {},
                                  })
                                }
                              >
                                検索して選択
                              </button>
                            )}
                          <FieldStateMessages state={state} />
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScreenTable>
        {edit && (
          <div className="modal-actions">
            <p>
              {editOffset + 1}–{Math.min(editOffset + 50, dialog.rows.length)} / 編集対象{' '}
              {dialog.rows.length}件
            </p>
            <button
              className="button secondary"
              disabled={busy || binaryReads.pending || editOffset === 0}
              onClick={() =>
                onReply({
                  action: 'batchEdit',
                  editOffset: editOffset - 50,
                  edits: edits(),
                  cancel: false,
                  values: {},
                })
              }
            >
              前の編集ページ
            </button>
            <button
              className="button secondary"
              disabled={busy || binaryReads.pending || editOffset + 50 >= dialog.rows.length}
              onClick={() =>
                onReply({
                  action: 'batchEdit',
                  editOffset: editOffset + 50,
                  edits: edits(),
                  cancel: false,
                  values: {},
                })
              }
            >
              次の編集ページ
            </button>
          </div>
        )}
        {!edit && dialog.page && (
          <div className="modal-actions">
            {dialog.page.pagedRead && (
              <p id={readStateId} className="runtime-list-read-state">
                読込済み {dialog.page.loadedCount}件（走査 {dialog.page.readCount}
                行）。全選択は表示中のページ、CHECK・更新は選択済みの行が対象です。
                {dialog.page.hasMore ? ' 未読の行があります。' : ' 読取完了。'}
                {' 初回検索時の対象を読みます。追加行・順序変更は再検索で反映します。'}
                {!!dialog.page.missingCount &&
                  ` 読取時にキーが見つからなかった${dialog.page.missingCount}件を除外しました（削除・キー変更など）。`}
              </p>
            )}
            {dialog.page.pagedRead && dialog.page.hasMore && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  query({ offset: dialog.page!.readCount ?? 0, more: true, readAll: true })
                }
              >
                全件を読む
              </button>
            )}
            {dialog.page.hasMore && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => query({ offset: dialog.page!.readCount ?? 0, more: true })}
              >
                続きを読む
              </button>
            )}
            {(!dialog.page.hasMore || dialog.page.pagedRead) && (
              <>
                <button
                  className="button secondary"
                  disabled={busy || !dialog.page.offset}
                  onClick={() =>
                    query({ offset: Math.max(0, dialog.page!.offset - 50), more: undefined })
                  }
                >
                  前のページ
                </button>
                <button
                  className="button secondary"
                  disabled={
                    busy ||
                    (!dialog.page.hasMore &&
                      dialog.page.offset + rows.length >=
                        (dialog.page.pagedRead
                          ? (dialog.page.loadedCount ?? 0)
                          : dialog.page.total))
                  }
                  onClick={() =>
                    query(
                      dialog.page!.pagedRead &&
                        dialog.page!.hasMore &&
                        dialog.page!.offset + rows.length >= (dialog.page!.loadedCount ?? 0)
                        ? { offset: dialog.page!.readCount ?? 0, more: true }
                        : { offset: dialog.page!.offset + 50, more: undefined },
                    )
                  }
                >
                  次のページ
                </button>
              </>
            )}
          </div>
        )}
        {dialog.dependencies.map((dependency) => (
          <p key={dependency} className="runtime-scope-note">
            {dependency}
          </p>
        ))}
        <div className="modal-actions">
          {edit && (
            <>
              <button
                className="button secondary"
                disabled={busy || binaryReads.pending}
                onClick={() => send('batchEdit')}
              >
                編集値を保持
              </button>
              <button
                className="button secondary"
                disabled={busy || binaryReads.pending}
                onClick={() => send('batchCheck')}
              >
                更新検査（CHECK）
              </button>
            </>
          )}
          {dialog.buttons.map((button) => (
            <span key={button.id}>
              <button
                className="button secondary"
                data-function-button={button.id}
                aria-keyshortcuts={
                  Object.entries(buttonKeys)
                    .filter(([, id]) => id === button.id)
                    .map(([key]) => key)
                    .join(' ') || undefined
                }
                disabled={
                  busy ||
                  binaryReads.pending ||
                  !button.enabled ||
                  (button.action === 'NEXT' && !selected.length)
                }
                title={button.reason}
                onClick={() => send('batchButton', button.id)}
              >
                {button.caption}
              </button>
              {button.reason && <small>{button.reason}</small>}
            </span>
          ))}
        </div>
      </div>
    </Modal>
  );
}
