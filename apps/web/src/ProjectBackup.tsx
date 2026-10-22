import { useRef, useState } from 'react';
import { BACKUP_CHUNK_BYTES, type BackupPreview, type Project } from '@xtea/model';
import { Modal, Notice } from './components';
import { trackedFetch } from './activity';
import { errorMessage } from './api';

async function request<T>(path: string, method: string, input: unknown = {}): Promise<T> {
  const response = await trackedFetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '復元に失敗しました');
  return result as T;
}
export function ProjectBackup({ id }: { id: string }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch('/api/projects/' + id + '/backup');
      if (!response.ok) throw new Error((await response.json()).error);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'xtea-project-backup.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="プロジェクト全体のバックアップ">
      <h2>バックアップと復元</h2>
      <p>
        保存済みのモデル・定義と全履歴、業務DB、画像・フォント・添付、採番記録をまとめます。未保存の編集と実行セッションは含みません。処理・入力待ちは完了または中止してください。
      </p>
      {error && <Notice>{error}</Notice>}
      <button className="button secondary" disabled={busy} onClick={() => void download()}>
        プロジェクト全体をバックアップ
      </button>
      <p>復元はプロジェクト一覧の「バックアップから復元」で、新しいプロジェクトとして行います。</p>
    </section>
  );
}
export function RestoreBackup({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [preview, setPreview] = useState<BackupPreview>(),
    [confirmed, setConfirmed] = useState(false);
  const [progress, setProgress] = useState('');
  const transfer = useRef<string | undefined>(undefined),
    staged = useRef<string | undefined>(undefined),
    cancelled = useRef(false);
  async function discard() {
    if (transfer.current) {
      const id = transfer.current;
      transfer.current = undefined;
      await request('/api/restores/uploads/' + id, 'DELETE').catch(() => {});
    }
    if (staged.current) {
      const id = staged.current;
      staged.current = undefined;
      await request('/api/restores/' + id, 'DELETE').catch(() => {});
    }
  }
  async function cancel() {
    cancelled.current = true;
    await discard();
    onClose();
  }
  async function upload(file: File) {
    setBusy(true);
    setError('');
    setPreview(undefined);
    setConfirmed(false);
    try {
      await discard();
      const started = await request<{ id: string }>('/api/restores/uploads', 'POST', {
        size: file.size,
      });
      transfer.current = started.id;
      if (cancelled.current) {
        await discard();
        return;
      }
      for (let offset = 0; offset < file.size; offset += BACKUP_CHUNK_BYTES) {
        const bytes = new Uint8Array(
          await file.slice(offset, offset + BACKUP_CHUNK_BYTES).arrayBuffer(),
        );
        let binary = '';
        for (let index = 0; index < bytes.length; index += 8192)
          binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
        await request('/api/restores/uploads/' + started.id, 'PUT', {
          offset,
          base64: btoa(binary),
        });
        if (cancelled.current) {
          await discard();
          return;
        }
        setProgress(Math.min(file.size, offset + bytes.length) + ' / ' + file.size + ' bytes');
      }
      const result = await request<BackupPreview>(
        '/api/restores/uploads/' + started.id + '/preview',
        'POST',
      );
      transfer.current = undefined;
      staged.current = result.id;
      if (cancelled.current) {
        await discard();
        return;
      }
      setPreview(result);
    } catch (error) {
      if (!cancelled.current) setError(errorMessage(error));
      await discard();
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!preview || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      const result = await request<{ project: Project }>(
        '/api/restores/' + preview.id + '/confirm',
        'POST',
      );
      staged.current = undefined;
      window.location.hash = '/projects/' + result.project.id;
      onClose();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="バックアップから復元"
      onClose={() => {
        void cancel();
      }}
      busy={busy}
    >
      <p>
        検証用の非公開領域へ転送します。確認するまでプロジェクトは作成しません。既存のプロジェクトは変更・置換しません。
      </p>
      {error && <Notice>{error}</Notice>}
      <label className="field">
        プロジェクトバックアップ
        <input
          aria-label="プロジェクトバックアップ"
          type="file"
          accept=".json,application/json"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </label>
      {busy && <p role="status">検証・転送中 {progress}</p>}
      {preview && (
        <section aria-label="復元の検証結果">
          <h3>{preview.project.name}</h3>
          <p>
            形式 v1 / {preview.project.template} / {preview.files} ファイル / {preview.revisions}{' '}
            定義版 / {preview.assets} 資産 / 採番記録 {preview.numbering ? 'あり' : 'なし'}
          </p>
          <p>ハッシュ・SQLite・定義履歴・資産・採番記録の検証済み。</p>
          <p>
            保存形式の移行: {preview.migrations.length ? preview.migrations.join('、') : '不要'}
            。入力原本を復旧資料として保持します。
          </p>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            新しいプロジェクトに復元することを確認しました
          </label>
        </section>
      )}
      <div className="form-actions">
        <button
          className="button secondary"
          disabled={busy && !!preview}
          onClick={() => void cancel()}
        >
          復元を取り消す
        </button>
        <button
          className="button primary"
          disabled={busy || !preview || !confirmed}
          onClick={() => void restore()}
        >
          新しいプロジェクトに復元
        </button>
      </div>
    </Modal>
  );
}
