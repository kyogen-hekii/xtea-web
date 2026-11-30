import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  maintenanceRangeLimit,
  type MaintenanceBrowse,
  type MaintenanceCommand,
  type MaintenancePlan,
  type MaintenanceTarget,
  type RecordValues,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { downloadRuntimeFile } from './runtime-download';
import { trackedFetch } from './activity';
import { LiveStatus, ScrollRegion } from './components';
import { RecordBinaryInput, useBinaryReadTracker } from './RecordBinaryInput';
import { RecordImageInput } from './RecordImageInput';

const routes = api.api.projects[':id'].maintenance;
const listTables = (id: string) => routes.tables.$get({ param: { id } }).then(readResponse);
const readRows = (id: string, json: MaintenanceBrowse) =>
  routes.browse.$post({ param: { id }, json }).then(readResponse);
const readPlan = (id: string, json: MaintenancePlan) =>
  routes.preview.$post({ param: { id }, json }).then(readResponse);
type Tables = Awaited<ReturnType<typeof listTables>>;
type Browse = Awaited<ReturnType<typeof readRows>>;
type Row = Browse['rows'][number];
const show = (value: string | null) =>
  value === null ? <i>NULL</i> : value === '' ? <i>空文字</i> : value;
const showKey = (key: RecordValues | null) =>
  key === null
    ? '—'
    : Object.entries(key)
        .map(([id, value]) => `${id}=${value ?? 'NULL'}`)
        .join(', ');

export function TableMaintenance({ project, disabled }: { project: string; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [tables, setTables] = useState<Tables>();
  const [selected, setSelected] = useState('');
  const panelId = useId();
  async function load() {
    setOpen(true);
    setPending(true);
    setError('');
    setTables(undefined);
    try {
      const result = await listTables(project);
      setTables(result);
      setSelected(result.tables.find((table) => !table.readOnly)?.id ?? '');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <section aria-label="テーブルデータ保守">
      <button
        className="button secondary"
        disabled={disabled}
        aria-disabled={pending || undefined}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (pending) return;
          if (open) setOpen(false);
          else void load();
        }}
      >
        テーブルデータ保守{open ? 'を閉じる（未確定の入力を破棄）' : 'を開く'}
      </button>
      <LiveStatus message={pending ? '保守データを処理しています…' : ''} />
      {open && (
        <fieldset id={panelId} disabled={disabled || pending}>
          <legend>適用済みテーブルのデータ保守</legend>
          <p>
            適用済みの主DBを直接更新します。業務ルールや設計上の関連検査は実行されません。設計の保存・取消とは独立しています。
          </p>
          {error && <p role="alert">{error}</p>}
          {tables && (
            <>
              <label>
                保守対象テーブル{' '}
                <select value={selected} onChange={(e) => setSelected(e.target.value)}>
                  <option value="">選択してください</option>
                  {tables.tables.map((table) => (
                    <option key={table.id} value={table.id} disabled={table.readOnly}>
                      {table.name} ({table.id}){table.readOnly ? ' — サブDB（保守未対応）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                使用する適用済み文書: {tables.document}。対象表の切替は未確定の入力を破棄します。
              </p>
              {selected && (
                <MaintenanceRows
                  key={selected}
                  project={project}
                  pending={pending}
                  setPending={setPending}
                  target={{
                    document: tables.document,
                    table: selected,
                    definitionRevision: tables.revision,
                  }}
                />
              )}
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}

type Query = Pick<MaintenanceBrowse, 'filter' | 'order' | 'whereText' | 'orderText'>;
const empty: Query = { filter: [], order: [] };
type Draft = {
  operation: 'create' | 'update' | 'delete';
  row?: Row;
  values: RecordValues;
  defaults: string[];
};
function MaintenanceRows({
  project,
  target,
  pending,
  setPending,
}: {
  project: string;
  target: MaintenanceTarget;
  pending: boolean;
  setPending: (pending: boolean) => void;
}) {
  const [data, setData] = useState<Browse>();
  const [draft, setDraft] = useState<Draft>();
  const [selected, setSelected] = useState<Row>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [offset, setOffset] = useState(0);
  const [applied, setApplied] = useState<Query>(empty);
  const [sortField, setSortField] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [filterField, setFilterField] = useState('');
  const [filterValue, setFilterValue] = useState('');
  const [filterNull, setFilterNull] = useState(false);
  const [whereText, setWhereText] = useState('');
  const [orderText, setOrderText] = useState('');
  const [rangeStart, setRangeStart] = useState('1');
  const [rangeCount, setRangeCount] = useState('1');
  const [numberField, setNumberField] = useState('');
  const [numberStart, setNumberStart] = useState('1');
  const [step, setStep] = useState('1');
  const [plan, setPlan] = useState<{
    input: MaintenancePlan;
    view: Awaited<ReturnType<typeof readPlan>>;
  }>();
  const [compact, setCompact] = useState(false);
  const [ids, setIds] = useState(false);
  const [history, setHistory] = useState(false);
  const [exportCharset, setExportCharset] = useState('UTF-8');
  const [exportDialect, setExportDialect] = useState<'quoted' | 'raw'>('quoted');
  const [excludedExportFields, setExcludedExportFields] = useState<string[]>([]);
  const binaryReads = useBinaryReadTracker();
  const browseButton = useRef<HTMLButtonElement>(null);
  const draftPanel = useRef<HTMLFieldSetElement>(null);
  const compactPanel = useRef<HTMLParagraphElement>(null);
  const opener = useRef<HTMLElement>(null);
  const pendingFocus = useRef<'draft' | 'compact' | 'return' | 'browse' | undefined>(undefined);
  const requestOpener = useRef<HTMLElement>(null);
  const planButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (pending) return;
    const target = pendingFocus.current;
    const request = requestOpener.current;
    pendingFocus.current = undefined;
    requestOpener.current = null;
    if (target === 'draft') draftPanel.current?.focus();
    else if (target === 'compact') compactPanel.current?.focus();
    else if (target === 'return') opener.current?.focus();
    else if (
      window.document.activeElement === window.document.body ||
      window.document.activeElement === request
    ) {
      if (
        target === 'browse' ||
        (request && (!request.isConnected || request.matches(':disabled')))
      )
        browseButton.current?.focus();
      else request?.focus();
    }
  }, [pending, draft, compact]);
  function moveTo(target: 'draft' | 'compact') {
    const active = window.document.activeElement;
    opener.current = active instanceof HTMLElement ? active : null;
    pendingFocus.current = target;
  }
  const query: Query = {
    whereText,
    filter: filterField ? [{ field: filterField, value: filterNull ? null : filterValue }] : [],
    orderText,
    order: sortField && !orderText.trim() ? [{ field: sortField, direction }] : [],
  };
  async function run(work: () => Promise<void>) {
    const active = window.document.activeElement;
    requestOpener.current = active instanceof HTMLElement ? active : null;
    setPending(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  async function browse(next: number, query: Query) {
    setPlan(undefined);
    const result = await readRows(project, { ...target, ...query, offset: next });
    setData(result);
    setApplied(query);
    setOffset(next);
    setSelected(undefined);
  }
  async function commit(input: MaintenanceCommand) {
    const result = await routes.commit
      .$post({ param: { id: project }, json: input })
      .then(readResponse);
    pendingFocus.current = 'browse';
    setDraft(undefined);
    setCompact(false);
    setPlan(undefined);
    setSelected(undefined);
    setNotice(
      result.reclaimedBytes === null
        ? `${result.changed} 件を確定しました。`
        : `圧縮しました。${input.operation === 'compact' && input.scope === 'table' ? '再利用可能ページの増加' : '解放'}: ${result.reclaimedBytes} bytes`,
    );
    try {
      await browse(offset, applied);
    } catch (err) {
      setData(undefined);
      setError('確定後の再一覧に失敗しました: ' + errorMessage(err));
    }
  }
  function save() {
    if (!draft || binaryReads.isPending()) return;
    if (draft.operation === 'create')
      return commit({
        ...target,
        operation: 'create',
        values: draft.values,
        defaults: draft.defaults,
      });
    const { key, revision } = draft.row!;
    return commit(
      draft.operation === 'update'
        ? {
            ...target,
            operation: 'update',
            key,
            revision,
            values: draft.values,
            defaults: draft.defaults,
          }
        : { ...target, operation: 'delete', key, revision },
    );
  }
  async function inspect() {
    setPlan(undefined);
    const input = {
      ...target,
      ...query,
      range: { offset: Number(rangeStart) - 1, count: Number(rangeCount) },
      numbering: numberField ? { field: numberField, start: numberStart, step } : undefined,
    };
    setPlan({ input, view: await readPlan(project, input) });
  }
  const name = (field: Browse['fields'][number]) => (ids ? field.id : field.name || field.id);
  const openDraft = (operation: Draft['operation']) => {
    moveTo('draft');
    setError('');
    setNotice('');
    setPlan(undefined);
    setDraft({
      operation,
      row: selected,
      defaults: [],
      values:
        operation === 'create'
          ? Object.fromEntries(
              (data?.fields ?? [])
                .filter((f) => f.editable)
                .map((f) => [f.id, f.nullable && !f.key ? null : '']),
            )
          : {},
    });
  };
  const comparable =
    data?.fields.filter((f) => !f.binary && !['TIMETZ', 'TIMESTAMPTZ'].includes(f.type)) ?? [];
  const previewKeys = plan?.view.entries ?? [];
  return (
    <fieldset>
      <legend>
        {target.table}（適用版 {target.definitionRevision}）
      </legend>
      <fieldset disabled={!!draft || compact}>
        <legend>絞り込み・一覧</legend>
        <label>
          Select Where（SQL条件）
          <input
            maxLength={4096}
            value={whereText}
            onChange={(e) => {
              setWhereText(e.target.value);
              setPlan(undefined);
            }}
          />
        </label>
        <label>
          Order By（項目と昇順・降順）
          <input
            maxLength={2048}
            value={orderText}
            onChange={(e) => {
              setOrderText(e.target.value);
              setSortField('');
              setPlan(undefined);
            }}
          />
        </label>
        {data && (
          <>
            <label>
              絞り込み項目{' '}
              <select
                value={filterField}
                onChange={(e) => {
                  setFilterField(e.target.value);
                  setPlan(undefined);
                }}
              >
                <option value="">なし</option>
                {comparable.map((f) => (
                  <option key={f.id} value={f.id}>
                    {name(f)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              一致する値{' '}
              <input
                value={filterValue}
                disabled={!filterField || filterNull}
                onChange={(e) => {
                  setFilterValue(e.target.value);
                  setPlan(undefined);
                }}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={filterNull}
                disabled={!filterField}
                onChange={(e) => {
                  setFilterNull(e.target.checked);
                  setPlan(undefined);
                }}
              />{' '}
              NULLに一致
            </label>
          </>
        )}
        <button
          ref={browseButton}
          className="button secondary"
          onClick={() => void run(() => browse(0, query))}
        >
          保守データを一覧
        </button>
        {data && (
          <>
            <button className="button secondary" onClick={() => setIds(!ids)}>
              項目名⇔ID
            </button>
            <label>
              一覧TSVの形式{' '}
              <select
                value={exportDialect}
                onChange={(e) => setExportDialect(e.target.value === 'raw' ? 'raw' : 'quoted')}
              >
                <option value="quoted">引用TSV（NULL・タブ・改行を保持）</option>
                <option value="raw">旧Editor互換（引用なし）</option>
              </select>
            </label>
            <label>
              一覧TSVの文字コード{' '}
              <select value={exportCharset} onChange={(e) => setExportCharset(e.target.value)}>
                {['UTF-8', 'UTF-16', 'EUC-JP', 'Shift_JIS', 'ISO-2022-JP'].map((charset) => (
                  <option key={charset}>{charset}</option>
                ))}
              </select>
            </label>
            <details>
              <summary>一覧出力の項目を選択</summary>
              <p>再取り込みに使うファイルにはすべての主キー項目を含めてください。</p>
              {data.fields
                .filter((f) => !f.binary && f.editable)
                .map((f) => (
                  <label key={f.id}>
                    <input
                      type="checkbox"
                      checked={!excludedExportFields.includes(f.id)}
                      onChange={(e) =>
                        setExcludedExportFields(
                          e.target.checked
                            ? excludedExportFields.filter((id) => id !== f.id)
                            : [...excludedExportFields, f.id],
                        )
                      }
                    />
                    {name(f)}（{f.id}）
                  </label>
                ))}
            </details>
            {(['xlsx', 'tsv'] as const).map((format) => (
              <button
                key={format}
                type="button"
                className="button secondary"
                disabled={
                  !data.fields.some(
                    (f) => !f.binary && f.editable && !excludedExportFields.includes(f.id),
                  )
                }
                onClick={() =>
                  void run(async () => {
                    await downloadRuntimeFile(
                      `/api/projects/${encodeURIComponent(project)}/maintenance/export-list`,
                      {
                        ...target,
                        ...applied,
                        format,
                        charset: format === 'tsv' ? exportCharset : '',
                        dialect: format === 'tsv' ? exportDialect : undefined,
                        headings: ids ? 'id' : 'name',
                        fields: excludedExportFields.length
                          ? data.fields
                              .filter(
                                (f) =>
                                  !f.binary && f.editable && !excludedExportFields.includes(f.id),
                              )
                              .map((f) => f.id)
                          : undefined,
                      },
                      undefined,
                      trackedFetch,
                    );
                    setNotice('保守データのダウンロードを開始しました。');
                  })
                }
              >
                絞り込み結果を{format === 'xlsx' ? 'Excel' : 'TSV'}出力
              </button>
            ))}
            {data.omitted.length > 0 && <p>非表示（仮想項目）: {data.omitted.join(', ')}</p>}
            {data.fields.some((f) => f.binary) && (
              <p>
                バイナリ項目は格納バイトのBase64で編集します。絞り込み・並べ替え・一覧出力には含まれません。
              </p>
            )}
            <ScrollRegion label="保守データ一覧をスクロール">
              <table aria-label="保守データ一覧">
                <thead>
                  <tr>
                    <th>選択</th>
                    {data.fields.map((f) => (
                      <th
                        key={f.id}
                        aria-sort={
                          applied.order[0]?.field === f.id
                            ? applied.order[0].direction === 'asc'
                              ? 'ascending'
                              : 'descending'
                            : undefined
                        }
                      >
                        {comparable.includes(f) ? (
                          <button
                            type="button"
                            onClick={() => {
                              const next =
                                sortField === f.id && direction === 'asc' ? 'desc' : 'asc';
                              setOrderText('');
                              setSortField(f.id);
                              setDirection(next);
                              void run(() =>
                                browse(0, {
                                  ...query,
                                  orderText: '',
                                  order: [{ field: f.id, direction: next }],
                                }),
                              );
                            }}
                          >
                            {name(f)}
                          </button>
                        ) : (
                          name(f)
                        )}{' '}
                        {f.key ? '(PK)' : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row, i) => (
                    <tr key={row.revision}>
                      <td>
                        <button
                          type="button"
                          aria-pressed={row === selected}
                          onClick={() => setSelected(row)}
                        >
                          行 {offset + i + 1} を選択
                        </button>
                      </td>
                      {data.fields.map((f) => (
                        <td key={f.id} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {f.binary && row.values[f.id] != null
                            ? row.values[f.id] === ''
                              ? '空のバイナリ'
                              : 'バイナリあり'
                            : show(row.values[f.id] ?? null)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
            <LiveStatus
              message={
                data.rows.length
                  ? `${offset + 1}～${offset + data.rows.length} 行を表示しています。`
                  : '該当する行がありません。'
              }
            />
            <button
              className="button secondary"
              disabled={offset === 0}
              onClick={() => void run(() => browse(Math.max(0, offset - data.pageSize), applied))}
            >
              前のページ
            </button>
            <button
              className="button secondary"
              disabled={!data.more || offset + data.pageSize > 100000}
              onClick={() => void run(() => browse(offset + data.pageSize, applied))}
            >
              次のページ
            </button>
            <button className="button secondary" onClick={() => openDraft('create')}>
              追加モード
            </button>
            <button
              className="button secondary"
              disabled={!selected}
              onClick={() => openDraft('update')}
            >
              編集モード
            </button>
            <button
              className="button secondary"
              disabled={!selected}
              onClick={() => openDraft('delete')}
            >
              削除モード
            </button>
          </>
        )}
      </fieldset>
      {draft && data && (
        <fieldset ref={draftPanel} tabIndex={-1}>
          <legend>{draft.operation === 'create' ? '新しい行' : showKey(draft.row!.key)}</legend>
          {draft.operation === 'delete' ? (
            <p>この行を削除します。コミット前はデータは変更されません。</p>
          ) : (
            data.fields.map((f) => {
              const value = Object.hasOwn(draft.values, f.id)
                ? draft.values[f.id]!
                : (draft.row?.values[f.id] ?? null);
              const locked = !f.editable || (f.key && draft.operation !== 'create');
              const useDefault = draft.defaults.includes(f.id);
              const change = (next: string | null) =>
                setDraft(
                  (current) =>
                    current && {
                      ...current,
                      defaults: current.defaults.filter((id) => id !== f.id),
                      values: { ...current.values, [f.id]: next },
                    },
                );
              return (
                <div key={f.id}>
                  <label>
                    {name(f)} ({f.type}){' '}
                    {f.imageRows === null && (
                      <textarea
                        aria-label={`入力 ${f.id}`}
                        rows={1}
                        placeholder={f.binary ? '格納バイトのBase64' : undefined}
                        disabled={locked || value === null || useDefault || binaryReads.pending}
                        value={value ?? ''}
                        onChange={(e) => change(e.target.value)}
                      />
                    )}
                  </label>
                  {f.imageRows !== null && !useDefault && (
                    <RecordImageInput
                      projectId={project}
                      folder={data.imageFolder}
                      rows={f.imageRows}
                      value={value}
                      props={{
                        'aria-label': `入力 ${f.id}`,
                        disabled: locked || binaryReads.pending,
                      }}
                      onChange={change}
                    />
                  )}
                  {f.binary && !useDefault && (
                    <RecordBinaryInput
                      storedBytes
                      type={f.type}
                      value={value}
                      props={{ 'aria-label': `${f.id} 格納バイト`, disabled: locked }}
                      binaryReads={binaryReads}
                      onChange={(next) => change(next === null && !f.nullable ? '' : next)}
                    />
                  )}
                  {f.nullable && !f.key && (
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`${f.id} をNULLにする`}
                        checked={value === null && !useDefault}
                        disabled={locked || useDefault || binaryReads.pending}
                        onChange={(e) => change(e.target.checked ? null : '')}
                      />{' '}
                      NULL
                    </label>
                  )}
                  {f.hasDefault && !locked && (
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`${f.id} をDEFAULTにする`}
                        checked={useDefault}
                        disabled={binaryReads.pending}
                        onChange={(e) => {
                          if (!e.target.checked) {
                            if (draft.operation === 'create') change(f.nullable ? null : '');
                            else
                              setDraft({
                                ...draft,
                                defaults: draft.defaults.filter((id) => id !== f.id),
                              });
                            return;
                          }
                          const values = { ...draft.values };
                          delete values[f.id];
                          setDraft({ ...draft, values, defaults: [...draft.defaults, f.id] });
                        }}
                      />{' '}
                      DEFAULT
                    </label>
                  )}
                </div>
              );
            })
          )}
          <button
            className="button primary"
            disabled={
              binaryReads.pending ||
              (draft.operation === 'update' &&
                !Object.keys(draft.values).length &&
                !draft.defaults.length)
            }
            onClick={() =>
              void run(async () => {
                await save();
              })
            }
          >
            保守をコミット
          </button>
          <button
            className="button secondary"
            onClick={() => {
              binaryReads.cancel();
              pendingFocus.current = 'return';
              setDraft(undefined);
              setError('');
            }}
          >
            保守入力を取消
          </button>
        </fieldset>
      )}
      {data && (
        <fieldset disabled={!!draft || compact} onChange={() => setPlan(undefined)}>
          <legend>並べ替え・再採番の範囲確認</legend>
          <label>
            並べ替え項目{' '}
            <select value={sortField} onChange={(e) => setSortField(e.target.value)}>
              <option value="">一次キー順</option>
              {comparable.map((f) => (
                <option key={f.id} value={f.id}>
                  {name(f)}
                </option>
              ))}
            </select>
          </label>
          <label>
            並べ替え方向{' '}
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value === 'desc' ? 'desc' : 'asc')}
            >
              <option value="asc">昇順</option>
              <option value="desc">降順</option>
            </select>
          </label>
          <label>
            開始行{' '}
            <input
              type="number"
              min="1"
              value={rangeStart}
              onChange={(e) => setRangeStart(e.target.value)}
            />
          </label>
          <label>
            行数{' '}
            <input
              type="number"
              min="1"
              max={maintenanceRangeLimit}
              value={rangeCount}
              onChange={(e) => setRangeCount(e.target.value)}
            />
          </label>
          <label>
            再採番項目{' '}
            <select value={numberField} onChange={(e) => setNumberField(e.target.value)}>
              <option value="">なし（表示順のみ）</option>
              {data.fields
                .filter((f) => f.renumberable)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {name(f)}
                  </option>
                ))}
            </select>
          </label>
          {numberField && (
            <>
              <label>
                開始番号{' '}
                <input
                  inputMode="numeric"
                  value={numberStart}
                  onChange={(e) => setNumberStart(e.target.value)}
                />
              </label>
              <label>
                増分{' '}
                <input inputMode="numeric" value={step} onChange={(e) => setStep(e.target.value)} />
              </label>
            </>
          )}
          <button ref={planButton} className="button secondary" onClick={() => void run(inspect)}>
            選択範囲を確認
          </button>
          {plan && (
            <>
              <ScrollRegion label="選択範囲の表をスクロール">
                <table aria-label="選択範囲の確認">
                  <thead>
                    <tr>
                      <th>行番号</th>
                      <th>現在のキー</th>
                      <th>提案キー</th>
                      {plan.input.numbering && <th>現在値 → 提案値</th>}
                      <th>競合</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewKeys.map((entry) => (
                      <tr key={entry.position}>
                        <td>{entry.position}</td>
                        <td>{showKey(entry.before)}</td>
                        <td>{showKey(entry.after)}</td>
                        {entry.numbering && (
                          <td>
                            {show(entry.numbering.before)} → {entry.numbering.after}
                          </td>
                        )}
                        <td>{entry.conflict ? '既存キーと競合' : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollRegion>
              {plan.input.numbering ? (
                <button
                  className="button primary"
                  disabled={previewKeys.some((entry) => entry.conflict)}
                  onClick={() => {
                    const numbering = plan.input.numbering!;
                    void run(() =>
                      commit({
                        ...plan.input,
                        numbering,
                        operation: 'renumber',
                        preview: plan.view.token,
                      }),
                    );
                  }}
                >
                  確認した再採番を確定
                </button>
              ) : (
                <button
                  className="button secondary"
                  onClick={() => void run(() => browse(0, query))}
                >
                  確認した並べ替えで一覧
                </button>
              )}
              <button
                className="button secondary"
                onClick={() => {
                  setPlan(undefined);
                  planButton.current?.focus();
                }}
              >
                範囲確認を取消
              </button>
            </>
          )}
        </fieldset>
      )}
      {data && (
        <>
          <button
            className="button secondary"
            disabled={!!draft || compact}
            onClick={() => {
              moveTo('compact');
              setCompact(true);
              setPlan(undefined);
            }}
          >
            圧縮を確認
          </button>
          {compact && (
            <p ref={compactPanel} tabIndex={-1}>
              選択表を圧縮すると主DB内に再利用可能なページを作ります。ファイルの縮小には主DB全体を圧縮してください（32MiBまで）。{' '}
              <button
                className="button primary"
                onClick={() =>
                  void run(() =>
                    commit({ ...target, operation: 'compact', confirmed: true, scope: 'table' }),
                  )
                }
              >
                選択表を圧縮
              </button>{' '}
              <button
                className="button primary"
                onClick={() =>
                  void run(() => commit({ ...target, operation: 'compact', confirmed: true }))
                }
              >
                主DBを圧縮
              </button>
              <button
                className="button secondary"
                onClick={() => {
                  pendingFocus.current = 'return';
                  setCompact(false);
                }}
              >
                圧縮を取消
              </button>
            </p>
          )}
          <button
            className="button secondary"
            aria-expanded={history}
            onClick={() => setHistory(!history)}
          >
            保守操作ログ{history ? 'を閉じる' : 'を表示'}
          </button>
          {history && (
            <div>
              <p>
                この表の確定済み保守更新（最大20件）。Driverの読取・業務操作ログではありません。
              </p>
              <ul aria-label="保守操作ログ">
                {data.history.map((item, i) => (
                  <li key={i}>
                    {item.at} {item.operation}: {showKey(item.before)} → {showKey(item.after)}
                    {!!item.statements.length && (
                      <details>
                        <summary>実行したSQL（値は非表示）</summary>
                        {item.statements.map((sql, index) => (
                          <p key={index}>
                            <code>{sql}</code>
                          </p>
                        ))}
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  );
}
