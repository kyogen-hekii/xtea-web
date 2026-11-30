import { useMemo, useState } from 'react';
import {
  modelerMatrix,
  modelerMatrixKinds,
  modelerMatrixTitles,
  type ModelDocument,
  type ModelerMatrixKind,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { LiveStatus, Modal, ScrollRegion } from './components';

const pageSize = 25;
export function ModelerMatrices({
  projectId,
  document,
  onClose,
}: {
  projectId: string;
  document: ModelDocument;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<ModelerMatrixKind>('flow-task');
  const [selection, setSelection] = useState<ModelerMatrixKind[]>([]);
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const matrix = useMemo(() => {
    try {
      return modelerMatrix(document, kind);
    } catch (error) {
      return {
        diagnostics: [errorMessage(error)],
        rows: [],
        headers: [],
        title: modelerMatrixTitles[kind],
      };
    }
  }, [document, kind]);
  const current = Math.min(page, Math.max(0, Math.ceil(matrix.rows.length / pageSize) - 1));
  const [downloadStatus, setDownloadStatus] = useState('');
  async function download(selected?: ModelerMatrixKind[]) {
    if (pending) return;
    setPending(true);
    setDownloadError('');
    setDownloadStatus('Excelを出力しています…');
    try {
      const response = await api.api.projects[':id'].modeler['matrix-export'].$post({
        param: { id: projectId },
        json: selected ? { document, kinds: selected } : { document, kind },
      });
      if (!response.ok) {
        await readResponse(response);
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = window.document.createElement('a');
      link.href = url;
      link.download = `${selected ? 'matrices' : kind}.xlsx`;
      try {
        link.click();
        setDownloadStatus('Excelのダウンロードを開始しました。');
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      setDownloadStatus('');
      setDownloadError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Modal title="マトリックスリスト" onClose={onClose}>
      <div className="system-editor">
        <label>
          マトリックスの種類
          <select
            disabled={pending}
            value={kind}
            onChange={(event) => {
              const next = modelerMatrixKinds.find((value) => value === event.target.value);
              if (!next) return;
              setKind(next);
              setPage(0);
              setDownloadError('');
              setDownloadStatus('');
            }}
          >
            {modelerMatrixKinds.map((key) => (
              <option key={key} value={key}>
                {modelerMatrixTitles[key]}
              </option>
            ))}
          </select>
        </label>
        <p className="muted">
          編集中の設計から算出します。○ は関連あり、C/R/U/D はテーブル操作です。
        </p>
        <button
          className="button secondary"
          disabled={!!matrix.diagnostics.length}
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) void download();
          }}
        >
          {pending ? '出力中…' : 'マトリックスをExcel出力'}
        </button>
        <fieldset>
          <legend>まとめてExcel出力するシート</legend>
          {modelerMatrixKinds.map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                disabled={pending}
                checked={selection.includes(key)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelection((old) =>
                    checked ? [...old, key] : old.filter((item) => item !== key),
                  );
                  setDownloadError('');
                }}
              />{' '}
              {modelerMatrixTitles[key]}
            </label>
          ))}
          <button
            type="button"
            className="button secondary"
            disabled={!selection.length}
            aria-disabled={pending || undefined}
            onClick={() => void download(selection)}
          >
            選択シートを1つのExcelに出力
          </button>
        </fieldset>
        <LiveStatus message={downloadStatus} />
        {downloadError && <p role="alert">{downloadError}</p>}
        {matrix.diagnostics.length ? (
          <p role="alert">マトリックスを算出できません: {matrix.diagnostics.join(' / ')}</p>
        ) : (
          <>
            <ScrollRegion label={`${matrix.title}の表をスクロール`}>
              <table aria-label={matrix.title}>
                <thead>
                  <tr>
                    {matrix.headers.map((value, i) => (
                      <th scope="col" key={i}>
                        {value}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.rows.slice(current * pageSize, (current + 1) * pageSize).map((row) => (
                    <tr key={row[0]}>
                      {row.map((value, i) =>
                        i === 0 ? (
                          <th scope="row" key={i}>
                            {value}
                          </th>
                        ) : (
                          <td key={i}>{value}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
            <div className="modeler-tools">
              <button
                className="button secondary small"
                aria-disabled={current === 0}
                onClick={() => {
                  if (current > 0) setPage(current - 1);
                }}
              >
                前の行
              </button>
              <span aria-live="polite" aria-atomic="true">
                {matrix.rows.length
                  ? `${current * pageSize + 1}～${Math.min((current + 1) * pageSize, matrix.rows.length)}`
                  : '0'}{' '}
                / {matrix.rows.length} 行
              </span>
              <button
                className="button secondary small"
                aria-disabled={(current + 1) * pageSize >= matrix.rows.length}
                onClick={() => {
                  if ((current + 1) * pageSize < matrix.rows.length) setPage(current + 1);
                }}
              >
                次の行
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
