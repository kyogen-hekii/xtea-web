import { useLayoutEffect, useRef, useState } from 'react';
import {
  modelDocumentSchema,
  validateApplication,
  type ModelDocument,
  type SqlCompatibilityContext,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { LiveStatus, Modal, Notice } from './components';

const application = api.api.projects[':id'].application;
// Infer the wire shape from the project-owned route, not from native SQL strings.
type Comparison = Awaited<ReturnType<typeof compare>>;
function compare(id: string, documentId: string, revision: number) {
  return application['schema-comparison']
    .$post({ param: { id }, json: { documentId, revision } })
    .then(readResponse);
}

export function EditorSchemaComparison({
  project,
  document,
  revision,
  activeDocument,
  context,
  disabled,
  dirty,
  onChange,
  onDeactivate,
}: {
  project: string;
  document: ModelDocument;
  revision: number;
  activeDocument: string | null;
  context: SqlCompatibilityContext | null;
  disabled: boolean;
  dirty: boolean;
  onChange: (next: ModelDocument) => void;
  onDeactivate: () => void;
}) {
  const [opened, setOpened] = useState(false);
  const [snapshot, setSnapshot] = useState<
    Pick<Comparison, 'revision'> & { document: ModelDocument }
  >();
  const [data, setData] = useState<Comparison>();
  const [selected, setSelected] = useState<string[]>([]);
  const [archive, setArchive] = useState<{
    token: string;
    table: string;
    physical: string;
    deactivates: boolean;
    mode: 'archive' | 'drop';
    count: number | null;
  }>();
  const [deactivate, setDeactivate] = useState(false);
  const [archivedAction, setArchivedAction] = useState<{
    id: string;
    action: 'restore' | 'drop';
    token: string;
    count: number;
    physical: string;
  }>();
  const [creation, setCreation] = useState<{
    token: string;
    table: string;
    physical: string;
    differences: string[];
    mode: 'create' | 'alter';
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const confirmationOpener = useRef<HTMLElement>(null);
  const [returning, setReturning] = useState(false);
  useLayoutEffect(() => {
    if (returning) {
      setReturning(false);
      confirmationOpener.current?.focus();
    }
  }, [returning]);
  function preview(work: () => Promise<void>) {
    const active = window.document.activeElement;
    confirmationOpener.current = active instanceof HTMLElement ? active : null;
    request(work);
  }
  function cancelPreview() {
    setCreation(undefined);
    setArchive(undefined);
    setArchivedAction(undefined);
    setReturning(true);
  }
  const stale =
    !!snapshot &&
    (snapshot.revision !== revision || snapshot.document !== document || dirty || disabled);
  const current = useRef<{ document: ModelDocument; revision: number } | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = opened && !stale ? { document, revision } : undefined;
    return () => {
      current.current = undefined;
    };
  }, [opened, stale, document, revision]);
  function request(work: () => Promise<void>, refresh = false) {
    if (busy || disabled || dirty || (stale && !refresh)) return;
    setBusy(true);
    setError('');
    void work()
      .catch((cause) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  }
  function start() {
    if (busy || disabled || dirty) return;
    setOpened(true);
    setArchive(undefined);
    setArchivedAction(undefined);
    setCreation(undefined);
    setDeactivate(false);
    setSelected([]);
    setData(undefined);
    setMessage('');
    setSnapshot({ document, revision });
    request(async () => setData(await compare(project, document.id, revision)), true);
  }
  const key = (table: string, field: string | null) => JSON.stringify([table, field]);
  const indexKey = (table: string, name: string) => JSON.stringify([table, 'index', name]);
  const shape = (field: ModelDocument['tables'][number]['fields'][number]) =>
    `${field.type}(${field.size},${field.scale}) ${field.nullable ? 'NULL可' : '必須'}` +
    (field.attributes.WebDefault !== undefined
      ? ` / Web初期値 ${JSON.stringify(field.attributes.WebDefault)}`
      : field.attributes.Default
        ? ` / DEFAULT ${field.attributes.Default}`
        : '');
  function selectedCorrection(data: Comparison) {
    return data.tables
      .map((item) => ({
        table: item.table,
        physical: item.physical,
        additions: item.suggestions.filter((field) => selected.includes(key(item.table, field.id))),
        updates:
          item.fieldCorrections?.filter((field) => selected.includes(key(item.table, field.id))) ??
          [],
        primary: selected.includes(key(item.table, null)) ? item.primaryCorrection : undefined,
        indexes: (item.indexCorrections ?? []).filter((index) =>
          selected.includes(indexKey(item.table, index.name)),
        ),
      }))
      .filter(
        ({ additions, updates, primary, indexes }) =>
          additions.length || updates.length || primary || indexes.length,
      );
  }
  function correct() {
    if (stale || !data || !selected.length || busy) return;
    request(async () => {
      const fresh = await compare(project, document.id, revision);
      if (current.current?.document !== document || current.current.revision !== revision) return;
      if (JSON.stringify(selectedCorrection(fresh)) !== JSON.stringify(selectedCorrection(data))) {
        setData(fresh);
        setSelected([]);
        throw new Error('DBの項目または値が変わりました。照合結果からもう一度選択してください。');
      }
      applyCorrection(fresh);
    });
  }
  function applyCorrection(data: Comparison) {
    const corrections = selectedCorrection(data);
    const next = {
      ...document,
      tables: document.tables.map((table) => {
        const correction = corrections.find((item) => item.table === table.id);
        if (!correction) return table;
        let keys = table.keys;
        const primary = correction.primary;
        if (primary) {
          const previous = keys.find((item) => item.type === 'PK');
          keys = previous
            ? keys.map((item) =>
                item !== previous
                  ? item
                  : {
                      ...item,
                      fields: primary,
                      components: item.components?.length
                        ? primary.map(
                            (field) =>
                              item.components!.find((entry) => entry.field === field) ?? { field },
                          )
                        : undefined,
                    },
              )
            : [{ type: 'PK', fields: primary, id: 'physical-' + crypto.randomUUID() }, ...keys];
        }
        const fields = table.fields.map(
          (field) => correction.updates.find((entry) => entry.id === field.id) ?? field,
        );
        keys = [
          ...keys,
          ...correction.indexes.map((index) => ({
            id: 'physical-' + crypto.randomUUID(),
            type: index.type,
            fields: index.fields,
            ...(index.type === 'XK'
              ? {
                  components: index.fields.map((field, i) => ({
                    field,
                    ascDesc: index.descending[i] ? ('D' as const) : ('A' as const),
                  })),
                }
              : {}),
          })),
        ];
        return { ...table, keys, fields: [...fields, ...correction.additions] };
      }),
    };
    if (!modelDocumentSchema.safeParse(next).success) {
      setError('補完後の定義が項目数または定義形式の検査に通りません。');
      return;
    }
    const issues = (doc: ModelDocument) =>
      validateApplication({ formatVersion: 2, documents: [doc], mappings: [] }, context)
        .filter((item) => item.severity === 'error')
        .map((item) => JSON.stringify([item.target, item.code, item.message]));
    const before = issues(document);
    for (const issue of issues(next)) {
      const index = before.indexOf(issue);
      if (index < 0) {
        setError('定義検査で補完を取り消しました: ' + issue);
        return;
      }
      before.splice(index, 1);
    }
    onChange(next);
    setOpened(false);
  }
  async function requestArchive(
    table: string,
    token?: string,
    mode: 'archive' | 'drop' = 'archive',
  ) {
    const result = await readResponse(
      await application['module-archive'].$post({
        param: { id: project },
        json: {
          documentId: document.id,
          table,
          revision,
          token,
          deactivate: !!token && deactivate,
          mode,
        },
      }),
    );
    if (!token) {
      setArchive(result);
      setDeactivate(false);
      return;
    }
    if (result.deactivates) onDeactivate();
    setArchive(undefined);
    setSelected([]);
    setData(undefined);
    setMessage(
      result.mode === 'drop'
        ? `${result.table} の物理表を削除しました。定義は保持しました。`
        : `${result.table} の割当を除去しました。定義と物理データは保持しました。`,
    );
    setData(await compare(project, document.id, revision));
  }
  async function requestArchived(id: string, action: 'restore' | 'drop', token?: string) {
    const result = await application['archived-module']
      .$post({
        param: { id: project },
        json: {
          documentId: document.id,
          revision,
          archive: id,
          action,
          token,
        },
      })
      .then(readResponse);
    if (!token) {
      setArchivedAction({ ...result, action });
      return;
    }
    setArchivedAction(undefined);
    setSelected([]);
    setMessage(
      `${result.tableId}: ${action === 'restore' ? '割当を復元' : '物理表を削除'}しました。有効版は変更していません。`,
    );
    setData(await compare(project, document.id, revision));
  }
  async function requestCreation(
    table: string,
    token?: string,
    mode: 'create' | 'alter' = 'create',
  ) {
    const result = await readResponse(
      await application['module-create'].$post({
        param: { id: project },
        json: { documentId: document.id, table, revision, token, mode },
      }),
    );
    if (!token) {
      setCreation({ ...result, mode });
      return;
    }
    setCreation(undefined);
    setData(undefined);
    setMessage(
      `${result.table} のモジュールを${mode === 'alter' ? '変更' : '作成'}しました。有効版は変更していません。`,
    );
    setData(await compare(project, document.id, revision));
  }
  return (
    <>
      <button
        type="button"
        className="text-button"
        disabled={disabled || dirty}
        aria-disabled={busy || undefined}
        title="保存版とプロジェクトのSQLiteを比較します"
        onClick={start}
      >
        DB構造を照合
      </button>
      {opened && (
        <Modal
          title="保存版とSQLiteの照合"
          busy={busy}
          onClose={() => setOpened(false)}
          onEscape={archive || creation || archivedAction ? cancelPreview : undefined}
        >
          <p>
            保存版 {revision}{' '}
            を読み取り専用で照合します。補完は下書きのみです。実行に適用する前に変更計画を確認してください。
          </p>
          {stale && <Notice>定義が変更されました。閉じて再照合してください。</Notice>}
          {error && <Notice>{error}</Notice>}
          {message && !busy && <p role="status">{message}</p>}
          <LiveStatus
            message={
              busy
                ? 'DBを確認しています…'
                : data && !message
                  ? `照合結果: ${data.tables.length} 表。`
                  : ''
            }
          />
          {!creation && !archive && !archivedAction && (
            <p tabIndex={-1} data-modal-initial-focus>
              照合結果{data ? `（${data.tables.length} 表）` : ''}
            </p>
          )}
          {!!data?.archives.length && (
            <fieldset disabled={stale || busy || !!archive || !!creation || !!archivedAction}>
              <legend>退避済みの物理表</legend>
              {data.archives.map((row) => (
                <div key={row.id}>
                  {row.tableId} / {row.physical} / 保存版 {row.revision}{' '}
                  {(!row.restorable || activeDocument === document.id) && (
                    <span>復元には同じIDの未割当の主DB定義と停止済みのDriverが必要です。 </span>
                  )}
                  <button
                    type="button"
                    className="button secondary"
                    disabled={!row.restorable || activeDocument === document.id}
                    onClick={() => preview(() => requestArchived(row.id, 'restore'))}
                  >
                    割当復元を確認
                  </button>{' '}
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => preview(() => requestArchived(row.id, 'drop'))}
                  >
                    物理削除を確認
                  </button>
                </div>
              ))}
            </fieldset>
          )}
          {archivedAction && (
            <fieldset disabled={stale || busy}>
              <legend>退避表の操作確認</legend>
              <p tabIndex={-1} data-modal-initial-focus>
                {archivedAction.physical}（{archivedAction.count} 行）:{' '}
                {archivedAction.action === 'restore'
                  ? '退避時の割当を復元します。適用は別操作です。'
                  : 'バックアップ後に物理表と全行を削除します。'}
              </p>
              <button type="button" className="button secondary" onClick={cancelPreview}>
                退避表の操作を取消
              </button>{' '}
              <button
                type="button"
                className="button primary"
                onClick={() =>
                  request(() =>
                    requestArchived(archivedAction.id, archivedAction.action, archivedAction.token),
                  )
                }
              >
                退避表の操作を確定
              </button>
            </fieldset>
          )}
          {data?.tables.map((table, index) => (
            <details key={index} open={table.differences.length > 0 || !!table.error}>
              <summary>
                {table.table} / {table.connection} /{' '}
                {table.error ? '接続・読取エラー' : `${table.differences.length} 件の構造差`}
              </summary>
              {table.error && <p className="field-error">{table.error}</p>}
              {table.physical && (
                <p>
                  物理名: <code>{table.physical}</code>
                </p>
              )}
              <ul>
                {table.differences.map((item, position) => (
                  <li key={position}>
                    {item.kind} {item.field}: 定義 {item.expected} / DB {item.actual}
                  </li>
                ))}
              </ul>
              {document.tables.filter((item) => item.id === table.table).length === 1 &&
                table.suggestions.map((field) => {
                  const id = key(table.table, field.id);
                  return (
                    <label key={id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(id)}
                        disabled={stale || busy || !!archive || !!creation}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, id]
                              : selected.filter((item) => item !== id),
                          )
                        }
                      />
                      {table.table}.{field.id} を補完 ({field.type}
                      {field.size ? `(${field.size})` : ''})
                    </label>
                  );
                })}
              {document.tables.filter((item) => item.id === table.table).length === 1 &&
                [
                  ...(table.fieldCorrections ?? []).map((field) => {
                    const previous = document.tables
                      .find((item) => item.id === table.table)
                      ?.fields.find((item) => item.id === field.id);
                    return [
                      key(table.table, field.id),
                      `${table.table}.${field.id}: ${previous ? shape(previous) : '（なし）'} → ${shape(field)}`,
                    ];
                  }),
                  ...(table.indexCorrections ?? []).map((index) => [
                    indexKey(table.table, index.name),
                    `${table.table} 索引 ${index.name} を補完 (${index.type} ${index.fields.map((field, i) => field + (index.descending[i] ? '(D)' : '')).join(';')})`,
                  ]),
                  ...(table.primaryCorrection
                    ? [
                        [
                          key(table.table, null),
                          `${table.table} 主キー: ${
                            document.tables
                              .find((item) => item.id === table.table)
                              ?.keys.find((item) => item.type === 'PK')
                              ?.fields.join(';') || '（なし）'
                          } → ${table.primaryCorrection.join(';')}`,
                        ],
                      ]
                    : []),
                ].map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={selected.includes(id!)}
                      disabled={stale || busy || !!archive || !!creation}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selected, id!]
                            : selected.filter((item) => item !== id),
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
              {revision > 0 && activeDocument !== document.id && table.creatable && (
                <button
                  type="button"
                  className="text-button"
                  disabled={stale || busy || !!creation || !!archive}
                  onClick={() => preview(() => requestCreation(table.table))}
                >
                  モジュール単独作成を確認: {table.table}
                </button>
              )}
              {revision > 0 && activeDocument !== document.id && table.alterable && (
                <button
                  type="button"
                  className="text-button"
                  disabled={stale || busy || !!creation || !!archive || !!archivedAction}
                  onClick={() => preview(() => requestCreation(table.table, undefined, 'alter'))}
                >
                  モジュール単独変更を確認: {table.table}
                </button>
              )}
              {revision > 0 && table.archivable && (
                <button
                  type="button"
                  className="text-button"
                  disabled={stale || busy || !!archive || !!creation}
                  onClick={() => preview(() => requestArchive(table.table))}
                >
                  モジュール除去を確認: {table.table}
                </button>
              )}
              {revision > 0 && activeDocument !== document.id && table.archivable && (
                <button
                  type="button"
                  className="text-button"
                  disabled={stale || busy || !!archive || !!creation || !!archivedAction}
                  onClick={() => preview(() => requestArchive(table.table, undefined, 'drop'))}
                >
                  モジュール物理削除を確認: {table.table}
                </button>
              )}
            </details>
          ))}
          {creation && (
            <section
              aria-label={
                creation.mode === 'alter' ? 'モジュール変更の差分' : 'モジュール作成の差分'
              }
              tabIndex={-1}
              data-modal-initial-focus
            >
              <p>
                {creation.table} の物理表 {creation.physical} を単独
                {creation.mode === 'alter' ? '変更' : '作成'}
                します。他の割当と有効版は変更しません。
              </p>
              <ul>
                {creation.differences.map((difference, index) => (
                  <li key={index}>{difference}</li>
                ))}
              </ul>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={cancelPreview}
              >
                {creation.mode === 'alter' ? '変更' : '作成'}を取消
              </button>
              <button
                type="button"
                className="button"
                disabled={stale || busy}
                onClick={() =>
                  request(() => requestCreation(creation.table, creation.token, creation.mode))
                }
              >
                バックアップしてモジュール{creation.mode === 'alter' ? '変更' : '作成'}
              </button>
            </section>
          )}
          {archive && (
            <section aria-label="モジュール除去の差分" tabIndex={-1} data-modal-initial-focus>
              <p>
                {archive.mode === 'drop'
                  ? `${archive.table} の物理表 ${archive.physical} と全 ${archive.count} 行を削除します。定義は残ります。`
                  : `${archive.table} の割当だけを除去します。定義、物理表 ${archive.physical}、制約・関連オブジェクトと全データは残します。`}
                先に復旧用バックアップを作成します。
              </p>
              {archive.deactivates && (
                <label>
                  <input
                    type="checkbox"
                    checked={deactivate}
                    disabled={busy}
                    onChange={(event) => setDeactivate(event.target.checked)}
                  />
                  Driverの有効版を停止します（すべてのセッションを先に終了してください）
                </label>
              )}
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={cancelPreview}
              >
                除去を取消
              </button>
              <button
                type="button"
                className="button"
                disabled={stale || busy || (archive.deactivates && !deactivate)}
                onClick={() =>
                  request(() => requestArchive(archive.table, archive.token, archive.mode))
                }
              >
                バックアップしてモジュール{archive.mode === 'drop' ? '物理削除' : '除去'}
              </button>
            </section>
          )}
          <div className="modal-actions">
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => setOpened(false)}
            >
              照合を閉じる
            </button>
            <button
              type="button"
              className="button primary"
              disabled={!selected.length || stale || busy || !!archive || !!creation}
              onClick={correct}
            >
              選んだ物理項目を下書きに補完
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
