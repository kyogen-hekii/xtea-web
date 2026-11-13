import { useEffect, useState } from 'react';
import type { AppPage, AppRecord, ExecuteQuery } from '@xtea/model';
import { Loading, Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { errorMessage } from './api';
import { RuntimeHelp } from './runtime-controls';

export function ReferencePicker({
  title,
  loadPage,
  onSelect,
  onClose,
  busy,
  error,
  message,
  messageSeverity,
}: {
  title: string;
  loadPage: (query: ExecuteQuery) => Promise<AppPage>;
  onSelect: (record: AppRecord) => Promise<void>;
  onClose: () => void;
  busy: boolean;
  error: string;
  message?: string;
  messageSeverity?: 'error';
}) {
  const [data, setData] = useState<AppPage>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let live = true;
    setData(undefined);
    setFailure('');
    void loadPage({ search, offset: String(offset) })
      .then((data) => {
        if (live) setData(data);
      })
      .catch((e) => {
        if (live) setFailure(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [loadPage, search, offset]);
  return (
    <Modal title={title} onClose={onClose} busy={busy}>
      <RuntimeHelp />
      <ExecutionMessage dialog={{ message: message ?? '', messageSeverity }} />
      <input
        aria-label="参照先を検索"
        placeholder="検索…"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setOffset(0);
        }}
      />
      {(error || failure) && <Notice>{error || failure}</Notice>}
      {data ? (
        <>
          <div className="reference-results">
            {data.records.map((record) => (
              <button
                className="reference-option"
                key={JSON.stringify(record.key)}
                disabled={busy}
                onClick={() => void onSelect(record)}
              >
                {Object.values(record.values)
                  .filter((value) => value !== null)
                  .slice(0, 5)
                  .join(' / ')}
              </button>
            ))}
          </div>
          <div className="pagination">
            <span>{data.total}件</span>
            <button
              className="button secondary small"
              disabled={!offset || busy}
              onClick={() => setOffset(offset - 50)}
            >
              前へ
            </button>
            <button
              className="button secondary small"
              disabled={offset + 50 >= data.total || busy}
              onClick={() => setOffset(offset + 50)}
            >
              次へ
            </button>
          </div>
        </>
      ) : (
        !failure && <Loading />
      )}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          キャンセル
        </button>
      </div>
    </Modal>
  );
}
