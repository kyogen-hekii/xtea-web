import { useEffect, useState, type FormEvent } from 'react';
import {
  LEGACY_DATA_FILE_LIMIT,
  type LegacyDocument,
  type LegacyDataReport,
  type LegacyDataPage,
} from '@xtea/model';
import { activityTimeout } from './activity';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Modal, Notice } from './components';
import { encodeFile } from './ImportProject';

const endpoint = api.api.projects[':id']['legacy-data'];

export function LegacyRecords({ id, document }: { id: string; document: LegacyDocument }) {
  const [report, setReport] = useState<LegacyDataReport | null>();
  const [currentCounts, setCurrentCounts] = useState<Record<string, number>>({});
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const [table, setTable] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [raw, setRaw] = useState(false);
  const [page, setPage] = useState<LegacyDataPage>();
  const [pageError, setPageError] = useState('');
  useEffect(() => {
    let active = true;
    void endpoint
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) {
          setReport(data.report);
          setTable((current) =>
            data.report?.tables.some((table) => table.name === current)
              ? current
              : (data.report?.tables[0]?.name ?? ''),
          );
          setCurrentCounts(data.currentCounts ?? {});
        }
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id, endpoint, refresh]);
  useEffect(() => {
    if (!report || !table) return;
    let active = true;
    setPage(undefined);
    setPageError('');
    const cancel = activityTimeout(() => {
      void endpoint.tables[':table']
        .$get({ param: { id, table }, query: { search, offset: String(offset) } })
        .then(readResponse)
        .then((data) => {
          if (active) setPage(data);
        })
        .catch((error) => {
          if (active) setPageError(errorMessage(error));
        });
    }, 150);
    return () => {
      active = false;
      cancel();
    };
  }, [id, endpoint, report, table, search, offset]);
  const definition = document.tables.find((item) => item.id === table);
  const name = (tableId: string) =>
    document.tables.find((item) => item.id === tableId)?.name || tableId;
  if (error) return <Notice>{error}</Notice>;
  if (report === undefined) return <Loading />;
  return (
    <section className="records-workspace" aria-label="業務データ">
      <div className="records-heading">
        <div>
          <span className="eyebrow">BUSINESS DATA</span>
          <h2>業務データ</h2>
          <p className="muted">取り込んだデータを、テーブルごとに確認できます。</p>
        </div>
        <button className="button secondary" onClick={() => setImporting(true)}>
          <Icon name="plus" />
          データを取り込む
        </button>
      </div>
      {!report ? (
        <div className="records-empty">
          <Icon name="table" size={34} />
          <h3>定義に、実際のデータをつなげる</h3>
          <p>
            旧DBから取り出した移行用JSONを選んでください。
            <br />
            実行定義に対応するテーブルを取り込めます。
          </p>
          <button className="button primary" onClick={() => setImporting(true)}>
            移行用JSONを選ぶ
            <Icon name="arrow" />
          </button>
        </div>
      ) : (
        <>
          <div className="records-status">
            <Icon name="check" size={18} />
            <strong>移行時の件数・主キー・全項目の値を照合済み</strong>
            <span>
              {report.tables.length} テーブル ·{' '}
              {report.tables.reduce((sum, item) => sum + item.rowCount, 0)} 件
            </span>
          </div>
          <div className="record-tables" aria-label="データテーブルの選択">
            {report.tables.map((item) => (
              <button
                key={item.name}
                aria-pressed={table === item.name}
                onClick={() => {
                  setTable(item.name);
                  setSearch('');
                  setOffset(0);
                }}
              >
                <span>
                  <strong>{name(item.name)}</strong>
                  <code>{item.name}</code>
                </span>
                <b>
                  {currentCounts[item.name] ?? item.rowCount}
                  <small> 件</small>
                </b>
              </button>
            ))}
          </div>
          <div className="records-panel">
            <div className="records-toolbar">
              <h3>{name(table)}</h3>
              <label className="search-box">
                <Icon name="search" size={16} />
                <input
                  aria-label="業務データを検索"
                  placeholder="すべての項目から検索"
                  maxLength={100}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setOffset(0);
                  }}
                />
              </label>
              <label className="raw-toggle">
                <input
                  type="checkbox"
                  checked={raw}
                  onChange={(event) => setRaw(event.target.checked)}
                />
                元の値を表示
              </label>
            </div>
            {pageError ? (
              <Notice>{pageError}</Notice>
            ) : !page ? (
              <Loading />
            ) : (
              <>
                <div
                  className="records-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={name(table) + 'のデータ一覧'}
                >
                  <table className="records-table">
                    <thead>
                      <tr>
                        {page.table.columns.map((column) => (
                          <th key={column.name} scope="col">
                            <span>
                              {definition?.fields.find((field) => field.id === column.name)?.name ||
                                (column.name === 'UPDCOUNTER' ? '更新回数' : column.name)}
                            </span>
                            <code>
                              {column.name}
                              {page.table.primaryKey.includes(column.name) ? ' · PK' : ''}
                            </code>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {page.rows.map((row, index) => (
                        <tr key={offset + index}>
                          {row.map((value, cell) => (
                            <td key={cell} title={JSON.stringify(value)}>
                              {raw ? (
                                <code>{JSON.stringify(value)}</code>
                              ) : value === null ? (
                                <span className="null-value">NULL</span>
                              ) : value === '' ? (
                                <span className="null-value">空文字</span>
                              ) : (
                                value
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {page.total === 0 && (
                  <p className="entity-empty">
                    {search ? '一致するデータがありません。' : 'このテーブルのデータは0件です。'}
                  </p>
                )}
                <div className="records-pagination">
                  <span>
                    {page.total
                      ? `${offset + 1}–${Math.min(offset + page.limit, page.total)} / ${page.total} 件`
                      : '0 件'}
                  </span>
                  <div>
                    <button
                      className="button secondary"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - page.limit))}
                    >
                      前へ
                    </button>
                    <button
                      className="button secondary"
                      disabled={offset + page.limit >= page.total}
                      onClick={() => setOffset(offset + page.limit)}
                    >
                      次へ
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
          <details className="data-verification">
            <summary>移行結果・元のデータを確認</summary>
            <p>
              固定長文字列の末尾空白・先頭ゼロ・NULLを含めて保存しています。「元の値を表示」で空文字や空白も区別できます。
            </p>
            <ul>
              {report.tables.map((item) => (
                <li key={item.name}>
                  <strong>{name(item.name)}</strong>：{item.rowCount}件を照合。
                  {item.extraColumns.length > 0 &&
                    `実DBの追加列 ${item.extraColumns.join('、')} も保存。`}
                  {item.virtualFields.length > 0 &&
                    `計算用の仮想項目 ${item.virtualFields.join('、')} は保存対象外。`}
                </li>
              ))}
            </ul>
            <h3>参照関係の確認</h3>
            <ul>
              {report.references.map((item) => (
                <li key={item.name}>
                  {item.name}：
                  {item.missing === 0 ? '参照先あり' : `参照先が見つからない行 ${item.missing} 件`}
                </li>
              ))}
            </ul>
            {Boolean(report.unverifiedReferences?.length) && (
              <ul aria-label="未照合の参照関係">
                {report.unverifiedReferences?.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            )}
            {report.references.length === 0 && !report.unverifiedReferences?.length && (
              <p>この定義に対応する参照関係の検査はありません。</p>
            )}
            <p>取り込み日時：{new Date(report.importedAt).toLocaleString('ja-JP')}</p>
            {!!report.bindings?.length && (
              <ul aria-label="転送元の物理名と定義ID">
                {report.bindings.map(({ physicalTable, table, columns }) => (
                  <li key={physicalTable}>
                    <code>{physicalTable}</code> → <code>{table}</code>
                    {columns?.map(({ physical, field }) => (
                      <span key={physical}>
                        {' '}
                        · {physical} → {field}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {!!report.assets?.length && (
              <ul aria-label="移行した添付ファイル">
                {report.assets.map(({ path, size, sha256 }) => (
                  <li key={path}>
                    {path}（{size} バイト） SHA-256: <code>{sha256}</code>
                  </li>
                ))}
              </ul>
            )}
            <p className="data-hash">
              データファイル SHA-256：<code>{report.fileSha256}</code>
            </p>
            <a className="button secondary" href={`/api/projects/${id}/legacy-data/original`}>
              移行用JSONをダウンロード
            </a>
          </details>
        </>
      )}
      {importing && (
        <DataImport
          id={id}
          onClose={() => setImporting(false)}
          onImported={(next) => {
            setReport(next);
            setRefresh((value) => value + 1);
            setImporting(false);
            setOffset(0);
            setSearch('');
          }}
        />
      )}
    </section>
  );
}

function DataImport({
  id,
  onClose,
  onImported,
}: {
  id: string;
  onClose: () => void;
  onImported: (report: LegacyDataReport) => void;
}) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    if (file.size > LEGACY_DATA_FILE_LIMIT) {
      setError('10MB以内のファイルを選んでください。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await api.api.projects[':id']['legacy-data'].$post({
          param: { id },
          json: { base64: await encodeFile(file) },
        }),
      );
      onImported(result.report);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="業務データを取り込む" onClose={onClose} busy={busy}>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="form-intro">
          定義に含まれるテーブルとJSON内で指定した添付ファイルを取り込み、保存後に値を照合します。
        </p>
        {error && <Notice>{error}</Notice>}
        <label className="file-picker">
          <Icon name="folder" size={26} />
          <strong>移行用JSONを選択</strong>
          <span>取り出しツールで作成した .json · 10MBまで</span>
          <input
            type="file"
            accept=".json,application/json"
            aria-label="移行用JSON"
            disabled={busy}
            onChange={(event) => {
              setFile(event.target.files?.[0]);
              setError('');
            }}
          />
        </label>
        <p className="form-intro">
          すでに取り込んだデータは上書きしません。同じファイルは再確認できます。
        </p>
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button className="button primary" disabled={busy || !file}>
            {busy ? '照合しています…' : '取り込んで照合する'}
            <Icon name="arrow" />
          </button>
        </div>
      </form>
    </Modal>
  );
}
