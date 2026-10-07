import { useEffect, useRef, useState } from 'react';
import {
  primaryKey,
  autoNumberId,
  detailKeyMapping,
  sourceField,
  applyFormPrompt,
  buttonDefinitions,
  type AppAggregate,
  type AppRecord,
  type AggregateWrite,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ScreenField,
  type FieldChoiceMap,
} from '@xtea/model';
import { api, readResponse, errorMessage } from './api';
import { Loading, Notice } from './components';
import { PromptButton } from './FunctionPrompt';
import { ChoiceSelect, useFieldChoices } from './FieldChoices';
import { FieldPresentation, fieldColor } from './FieldPresentation';
import { runtimeKeyDown, RuntimeHelp } from './runtime-controls';

type DraftRow = AggregateWrite['rows'][number] & { id: string; original?: AppRecord };
const localValues = (table: ModelTable, record: AppRecord): RecordValues =>
  Object.fromEntries(
    table.fields
      .filter((field) => !field.virtual)
      .map((field) => [field.id, record.values[table.id + '.' + field.id] ?? null]),
  );

export function AggregateEditor({
  id,
  document,
  fn,
  headerKey,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  headerKey: RecordValues;
}) {
  const [snapshot, setSnapshot] = useState<AppAggregate>();
  const [header, setHeader] = useState<RecordValues>({});
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState(0);
  const rowPreviews = useRef(new Map<string, number>());
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const choices = useFieldChoices(id, fn.id, refresh);
  const root = useRef<HTMLDivElement>(null);
  const headerTable = document.tables.find((item) => item.id === fn.table)!;
  const detail = fn.details[0];
  const table = document.tables.find((item) => item.id === detail?.table);
  const route = api.api.projects[':id'].execute[':functionId'].aggregate;
  const previewRoute = route.row;
  const param = { id, functionId: fn.id };
  useEffect(() => {
    if (!table) return;
    let live = true;
    setError('');
    setSnapshot(undefined);
    void route
      .$post(
        { param, json: headerKey },
        { headers: refresh === 0 ? { 'x-xtea-restore': '1' } : {} },
      )
      .then(readResponse)
      .then((value) => {
        if (!live) return;
        setSnapshot(value);
        setHeader(localValues(headerTable, value.header));
        setRows(
          value.rows.map((row) => ({
            id: crypto.randomUUID(),
            operation: 'update',
            values: localValues(table, row),
            key: row.key,
            revision: row.revision,
            original: row,
          })),
        );
        setDirty(false);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, fn.id, headerKey, refresh]);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const navigate = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('a,button') : null;
      if (
        target &&
        !target.closest('dialog')?.querySelector('[data-runtime-prompt]') &&
        !root.current?.contains(target) &&
        !window.confirm('保存していない一括編集があります。破棄して移動しますか？')
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', unload);
    window.document.addEventListener('click', navigate, true);
    return () => {
      window.removeEventListener('beforeunload', unload);
      window.document.removeEventListener('click', navigate, true);
    };
  }, [dirty]);
  if (!table || !detail) return <Notice>一括編集には明細テーブルを1つ定義してください。</Notice>;
  const mapping = detailKeyMapping(headerTable, table, detail);
  const linked = mapping.map((pair) => pair.detail);
  const missingKey = primaryKey(table).filter(
    (key) =>
      !linked.includes(key) &&
      !detail.columns.some((column) => column.source === table.id + '.' + key && column.visible),
  );
  async function save() {
    if (!snapshot) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await readResponse(
        await route.$put({
          param,
          json: {
            definitionRevision: snapshot.definitionRevision,
            key: headerKey,
            revision: snapshot.revision,
            header: Object.fromEntries(
              Object.entries(header).filter(([key]) =>
                headerTable.fields.some((field) => field.id === key),
              ),
            ),
            rows: rows.map(({ id: rowId, operation, values, key, revision }) => ({
              operation,
              values: Object.fromEntries(
                Object.entries(values).filter(([key]) =>
                  table!.fields.some((field) => field.id === key),
                ),
              ),
              ...(key ? { key } : {}),
              ...(revision ? { revision } : {}),
              ...(operation === 'create' ? { rowId } : {}),
            })),
          },
        }),
      );
      setDirty(false);
      setMessage('見出しと明細をまとめて保存しました。');
      setRefresh((value) => value + 1);
    } catch (error) {
      setError(errorMessage(error));
      // The original offer remains immutable; rechecked diagnostics come from the held VM.
      try {
        const updated = await readResponse(
          await route.$post({ param, json: headerKey }, { headers: { 'x-xtea-restore': '1' } }),
        );
        setSnapshot(updated);
        setRows((previous) =>
          previous.map((row) =>
            row.original
              ? {
                  ...row,
                  original:
                    updated.rows.find((item) => item.revision === row.revision) ?? row.original,
                }
              : row,
          ),
        );
      } catch {
        /* Keep the user's input and the original save error. */
      }
    } finally {
      setBusy(false);
    }
  }
  async function previewRow(rowId: string, values: RecordValues) {
    if (!snapshot) return;
    const version = (rowPreviews.current.get(rowId) ?? 0) + 1;
    rowPreviews.current.set(rowId, version);
    setPreviewing((count) => count + 1);
    try {
      const offer = await readResponse(
        await previewRoute.$post({
          param,
          json: { key: headerKey, revision: snapshot.revision, rowId, version, values },
        }),
      );
      if (rowPreviews.current.get(rowId) !== version) return;
      setRows((current) =>
        current.map((row) =>
          row.id === rowId
            ? { ...row, original: offer, values: { ...row.values, ...localValues(table!, offer) } }
            : row,
        ),
      );
    } catch (error) {
      if (rowPreviews.current.get(rowId) === version) setError(errorMessage(error));
    } finally {
      setPreviewing((count) => count - 1);
    }
  }
  function add() {
    if (!snapshot) return;
    const values = Object.fromEntries(
      mapping.map((pair) => [
        pair.detail,
        snapshot.header.values[headerTable.id + '.' + pair.header] ?? null,
      ]),
    );
    const rowId = crypto.randomUUID();
    setRows([...rows, { id: rowId, operation: 'create', values }]);
    void previewRow(rowId, values);
    setDirty(true);
    setMessage('');
  }
  return (
    <div
      ref={root}
      className="aggregate-editor"
      onKeyDown={(event) => runtimeKeyDown(event, {}, busy || !!previewing || !snapshot)}
    >
      <RuntimeHelp />
      {!!fn.buttons.length && (
        <div className="definition-tools" aria-label="未対応のXF310定義操作">
          {buttonDefinitions(document, fn).map((button, index) => (
            <button
              key={index}
              type="button"
              className="button secondary small"
              disabled
              title={
                (/^(ADD_ROW|ADD_SELECTED|CALL_TO_ADD)/.test(button.action)
                  ? 'R21'
                  : button.action === 'DELETE'
                    ? 'R22'
                    : 'R20') + ': XF310保持実行フレームの定義操作・サーバー検査は未実装です。'
              }
            >
              {button.caption || button.action}（未対応）
            </button>
          ))}
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      {choices.error && <Notice>{choices.error}</Notice>}
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      {!snapshot && !error && <Loading />}
      {snapshot && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy || !choices.value} className="aggregate-fieldset">
            <div className="aggregate-heading">
              <h3>{headerTable.name}</h3>
              {dirty && <span className="pill neutral">未保存</span>}
            </div>
            <div className="aggregate-header form-fields">
              <Fields
                choices={choices.value?.header}
                callerFunctionId={fn.id}
                id={id}
                document={document}
                table={headerTable}
                fields={fn.fields}
                values={header}
                original={snapshot.header}
                locked={[...primaryKey(headerTable), ...mapping.map((pair) => pair.header)]}
                onChange={(values) => {
                  setHeader(values);
                  setDirty(true);
                  setMessage('');
                }}
              />
            </div>
            <div className="aggregate-heading">
              <h3>
                {detail.name || table.name}{' '}
                <small>{rows.filter((row) => row.operation !== 'delete').length}行</small>
              </h3>
              <button
                className="button secondary small"
                type="button"
                disabled={rows.length >= 1000 || missingKey.length > 0}
                title={
                  missingKey.length
                    ? '未対応の行番号自動設定があります: ' + missingKey.join(', ')
                    : undefined
                }
                onClick={add}
              >
                行を追加
              </button>
            </div>
            {missingKey.length > 0 && (
              <p className="runtime-scope-note">
                この定義の行番号自動設定は未実装のため、行追加はできません。
              </p>
            )}
            {fn.attributes.AddRowListTable && (
              <p className="runtime-scope-note">
                別テーブルからの候補一覧による行追加は未実装です。
              </p>
            )}
            <div className="aggregate-rows">
              {rows.map((row, index) => (
                <section
                  key={row.id}
                  aria-label={'明細行 ' + (index + 1)}
                  className={
                    'aggregate-row ' + (row.operation === 'delete' ? 'pending-delete' : '')
                  }
                >
                  <div className="aggregate-heading">
                    <strong>
                      行 {index + 1}
                      {row.operation === 'create'
                        ? '・追加'
                        : row.operation === 'delete'
                          ? '・削除予定'
                          : ''}
                    </strong>
                    <button
                      type="button"
                      className="text-button danger"
                      onClick={() => {
                        setRows(
                          row.operation === 'create'
                            ? rows.filter((item) => item.id !== row.id)
                            : rows.map((item) =>
                                item.id === row.id
                                  ? {
                                      ...row,
                                      operation: row.operation === 'delete' ? 'update' : 'delete',
                                    }
                                  : item,
                              ),
                        );
                        setDirty(true);
                      }}
                    >
                      {row.operation === 'delete' ? '削除を取り消す' : '行を削除'}
                    </button>
                  </div>
                  {row.operation !== 'delete' && (
                    <div className="aggregate-row-fields form-fields">
                      <Fields
                        choices={choices.value?.details[detail.id]}
                        callerFunctionId={fn.id}
                        id={id}
                        document={document}
                        table={table!}
                        fields={detail.columns}
                        values={row.values}
                        original={row.original}
                        newRow={row.operation === 'create'}
                        pending={row.operation === 'create' && !row.original}
                        locked={
                          row.operation === 'create' ? linked : [...linked, ...primaryKey(table!)]
                        }
                        onChange={(values) => {
                          setRows((current) =>
                            current.map((item) =>
                              item.id === row.id ? { ...item, values } : item,
                            ),
                          );
                          if (row.operation === 'create') void previewRow(row.id, values);
                          setDirty(true);
                          setMessage('');
                        }}
                      />
                    </div>
                  )}
                </section>
              ))}
            </div>
            {!rows.length && (
              <p className="muted">明細はありません。「行を追加」から登録できます。</p>
            )}
            <div className="aggregate-actions">
              <p>見出しと明細を一度に保存します。</p>
              <button
                className="button secondary"
                type="button"
                onClick={() => {
                  if (!dirty || window.confirm('入力を破棄して最新版を読み込みますか？')) {
                    setDirty(false);
                    setRefresh((value) => value + 1);
                  }
                }}
              >
                最新版を読み込む
              </button>
              <button className="button primary" disabled={!dirty || busy || previewing > 0}>
                {busy ? '保存中…' : 'まとめて保存'}
              </button>
            </div>
            {fn.buttons
              .filter(
                (button) => !['UPDATE', 'ADD_ROW', 'REMOVE_ROW', 'EXIT'].includes(button.action),
              )
              .map((button, index) => (
                <button
                  className="button secondary small"
                  type="button"
                  key={index}
                  disabled
                  title={'未対応: ' + button.action}
                >
                  {button.caption}（未対応）
                </button>
              ))}
          </fieldset>
        </form>
      )}
    </div>
  );
}

function Fields({
  callerFunctionId,
  id,
  document,
  table,
  fields,
  values,
  original,
  newRow = false,
  pending = false,
  locked,
  onChange,
  choices,
}: {
  callerFunctionId: string;
  id: string;
  document: ModelDocument;
  table: ModelTable;
  fields: ScreenField[];
  values: RecordValues;
  original?: AppRecord;
  newRow?: boolean;
  pending?: boolean;
  locked: string[];
  onChange: (values: RecordValues) => void;
  choices?: FieldChoiceMap;
}) {
  return fields
    .filter((item) => item.visible)
    .map((item, index) => {
      const resolved = sourceField(document, table, item.source);
      if (!resolved) return <Notice key={index}>項目がありません: {item.source}</Notice>;
      const { field } = resolved;
      const local = !resolved.reference && resolved.table.id === table.id;
      const state = original?.fieldStates?.[item.source];
      const dynamic =
        state?.valueList == null
          ? undefined
          : {
              kind: 'values' as const,
              items: state.valueList.map((value) => ({
                value: field.type === 'CHAR' ? value.trimEnd() : value,
                label: value,
              })),
            };
      const available = dynamic ?? choices?.[item.source];
      const disabled =
        pending ||
        (state != null &&
          (!state.enabled ||
            (!state.editable && !(newRow && local && primaryKey(table).includes(field.id))))) ||
        (!original?.revision && !!autoNumberId(field)) ||
        !local ||
        field.virtual ||
        locked.includes(field.id) ||
        /(?:^|,)NO_EDIT(?:,|$)/.test(item.options);
      const caption = item.caption || field.name;
      const common = {
        'aria-label': caption,
        value:
          (local ? values[field.id] : (values[item.source] ?? original?.values[item.source])) ?? '',
        disabled,
        'aria-invalid': !!state?.invalid,
        style: { color: fieldColor(state?.color) },
        'data-field-color': state?.color && state.color !== 'black' ? '' : undefined,
        placeholder: !original?.revision && autoNumberId(field) ? '保存時に採番' : undefined,
        required: !field.nullable && !disabled,
        onChange: (event: { target: { value: string } }) =>
          onChange({ ...values, [field.id]: event.target.value || (field.nullable ? null : '') }),
      };
      return (
        <label key={index}>
          {caption}
          {!field.nullable && !disabled && <span className="required">必須</span>}
          {available ? (
            <ChoiceSelect
              {...common}
              choices={available}
              value={
                local ? values[field.id] : (values[item.source] ?? original?.values[item.source])
              }
              onChange={(value) => onChange({ ...values, [field.id]: value })}
            />
          ) : field.type === 'LONG VARCHAR' || (field.type === 'VARCHAR' && field.size > 150) ? (
            <textarea {...common} rows={2} maxLength={field.size || undefined} />
          ) : (
            <input
              {...common}
              type={field.type === 'DATE' ? 'date' : 'text'}
              inputMode={
                ['INTEGER', 'SMALLINT', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type)
                  ? 'decimal'
                  : undefined
              }
              maxLength={
                ['CHAR', 'VARCHAR'].includes(field.type) ? field.size || undefined : undefined
              }
            />
          )}
          <PromptButton
            id={id}
            callerFunctionId={callerFunctionId}
            document={document}
            options={item.options}
            caption={caption}
            disabled={
              (disabled &&
                !(
                  resolved.reference &&
                  /(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(item.options) &&
                  state?.enabled !== false &&
                  state?.editable !== false
                )) ||
              /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options)
            }
            read={(source) => {
              const resolved = sourceField(document, table, source);
              return resolved && !resolved.reference
                ? (values[resolved.field.id] ?? '')
                : (values[source] ?? original?.values[source]);
            }}
            onApply={(mapped) => onChange(applyFormPrompt(document, table, values, mapped, locked))}
          />
          {original && <FieldPresentation record={original} source={item.source} />}
        </label>
      );
    });
}
