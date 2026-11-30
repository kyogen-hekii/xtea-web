import { useState } from 'react';
import { designOutputLabels, type DesignOutputKind, type ModelDocument } from '@xtea/model';
import { downloadRuntimeFile } from './runtime-download';
import { LiveStatus, Modal } from './components';
import { errorMessage } from './api';

export function ModelerDesignOutput({
  document,
  projectId,
  onClose,
}: {
  document: ModelDocument;
  projectId: string;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<DesignOutputKind>('tasks');
  const [group, setGroup] = useState('');
  const [index, setIndex] = useState('');
  const [folder, setFolder] = useState('');
  const [encoding, setEncoding] = useState<'utf8' | 'cp932'>('utf8');
  const [listLayout, setListLayout] = useState<'extended' | 'native'>('extended');
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState('');
  const design = kind === 'table-design' || kind === 'function-design';
  const rows = kind === 'function-design' ? document.functions : document.tables;
  async function download(format: 'csv' | 'xlsx') {
    if (running) return;
    setRunning(true);
    setMessage('');
    setStatus('ファイルを出力しています…');
    try {
      await downloadRuntimeFile(
        `/api/projects/${encodeURIComponent(projectId)}/modeler/design-output`,
        {
          document,
          kind,
          format,
          folder,
          ...(format === 'csv' && { encoding }),
          ...(!design && { listLayout }),
          ...(group && { group }),
          ...(design && index !== '' && { index: Number(index) }),
        },
      );
      setStatus('設計出力のダウンロードを開始しました。');
    } catch (cause) {
      setStatus('');
      setMessage(errorMessage(cause));
    } finally {
      setRunning(false);
    }
  }
  return (
    <Modal title="一覧・設計書出力" onClose={onClose}>
      <div className="system-editor">
        <p className="muted">
          現在の設計（未保存の変更を含む）を出力します。CSVには画像ファイル名、Excelには画像本体を出力します。
        </p>
        <label>
          出力内容{' '}
          <select
            value={kind}
            disabled={running}
            onChange={(e) => {
              setKind(e.target.value as DesignOutputKind);
              setIndex('');
              setGroup('');
              setMessage('');
              setStatus('');
            }}
          >
            {Object.entries(designOutputLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {![
          'tasks',
          'domains',
          'departments',
          'task-types',
          'table-types',
          'function-types',
        ].includes(kind) && (
          <label>
            対象サブシステム{' '}
            <select
              value={group}
              disabled={running}
              onChange={(e) => {
                setGroup(e.target.value);
                setIndex('');
              }}
            >
              <option value="">すべて</option>
              {document.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name || g.id}
                </option>
              ))}
            </select>
          </label>
        )}
        {design && (
          <label>
            設計書の対象{' '}
            <select value={index} disabled={running} onChange={(e) => setIndex(e.target.value)}>
              <option value="">すべて（Excel）</option>
              {rows.map(
                (r, i) =>
                  (!group || r.group === group) && (
                    <option key={i} value={i}>
                      {r.name || r.id} ({r.id})
                    </option>
                  ),
              )}
            </select>
          </label>
        )}
        {!design && (
          <label>
            一覧の列{' '}
            <select
              value={listLayout}
              disabled={running}
              onChange={(e) => setListLayout(e.target.value === 'native' ? 'native' : 'extended')}
            >
              <option value="extended">Web（説明付き）</option>
              <option value="native">旧Modeler（日本語）</option>
            </select>
          </label>
        )}
        {kind === 'function-design' && (
          <label>
            画像フォルダー{' '}
            <input
              value={folder}
              disabled={running}
              placeholder="<CURRENT>"
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
        )}
        <div className="studio-toolbar">
          <label>
            CSV文字コード{' '}
            <select
              value={encoding}
              disabled={running}
              onChange={(e) => setEncoding(e.target.value === 'cp932' ? 'cp932' : 'utf8')}
            >
              <option value="utf8">UTF-8（BOM付き）</option>
              <option value="cp932">Windows-31J（CP932）</option>
            </select>
          </label>
          <button
            className="button secondary"
            disabled={design && index === ''}
            aria-disabled={running || undefined}
            onClick={() => void download('csv')}
          >
            CSVを出力
          </button>
          <button
            className="button secondary"
            aria-disabled={running || undefined}
            onClick={() => void download('xlsx')}
          >
            Excelを出力
          </button>
        </div>
        <LiveStatus message={status} />
        {message && <p role="alert">{message}</p>}
      </div>
    </Modal>
  );
}
